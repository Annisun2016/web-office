package httpapi

import (
	"archive/zip"
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/auth"
	"weboffice/docspace-server/internal/storage"
	"weboffice/docspace-server/internal/vfs"
)

const (
	FILE_CONTENT_SANDBOX_CSP  = "sandbox; default-src 'none'; script-src 'none'"
	SVG_SANDBOX_CSP_HEADER    = FILE_CONTENT_SANDBOX_CSP
	MAX_PUT_FILE_CONTENT_SIZE = 64 * 1024 * 1024
	MAX_CHUNK_PATCH_BODY_SIZE = 64 * 1024 * 1024
	MAX_FOLDER_ZIP_STREAM_LEN = 2 * 1024 * 1024 * 1024
	LONG_STREAM_IO_TIMEOUT    = 15 * time.Minute
	MEDIUM_STREAM_IO_TIMEOUT  = 5 * time.Minute
	AI_STREAM_WRITE_TIMEOUT   = 5 * time.Minute
)

func extendStreamWriteDeadline(writer http.ResponseWriter, timeout time.Duration) {
	rc := http.NewResponseController(writer)
	if err := rc.SetWriteDeadline(time.Now().Add(timeout)); err != nil && !errors.Is(err, http.ErrNotSupported) {
		slog.Debug("extend stream write deadline skipped", "err", err)
	}
}

func extendStreamReadWriteDeadlines(writer http.ResponseWriter, readTimeout time.Duration, writeTimeout time.Duration) {
	rc := http.NewResponseController(writer)
	now := time.Now()
	if err := rc.SetReadDeadline(now.Add(readTimeout)); err != nil && !errors.Is(err, http.ErrNotSupported) {
		slog.Debug("extend stream read deadline skipped", "err", err)
	}
	if err := rc.SetWriteDeadline(now.Add(writeTimeout)); err != nil && !errors.Is(err, http.ErrNotSupported) {
		slog.Debug("extend stream write deadline skipped", "err", err)
	}
}

func isRequestBodyTooLargeError(err error) bool {
	if err == nil {
		return false
	}
	var maxBytesErr *http.MaxBytesError
	if errors.As(err, &maxBytesErr) {
		return true
	}
	return strings.Contains(strings.ToLower(err.Error()), "http: request body too large")
}

type createFolderPayload struct {
	Title       string `json:"title"`
	Description string `json:"description"`
}

type createBlankDocPayload struct {
	FileName         string                         `json:"fileName"`
	ConflictStrategy storage.UploadConflictStrategy `json:"conflictStrategy"`
}

type initChunkUploadPayload struct {
	FileName         string                         `json:"fileName"`
	TotalSizeBytes   int64                          `json:"totalSizeBytes"`
	ConflictStrategy storage.UploadConflictStrategy `json:"conflictStrategy"`
}

type toggleFlagPayload struct {
	Enabled bool `json:"enabled"`
}

func (srv *Server) handleQuerySection(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	sectionName := req.PathValue("section")
	actor := srv.buildVFSAccessContext(req, &caller)
	listing, err := srv.vfsSvc.QuerySection(req.Context(), actor, sectionName)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, listing)
}

func (srv *Server) handleSearchEntries(writer http.ResponseWriter, req *http.Request, actor vfs.AccessContext) {
	queryText := req.URL.Query().Get("q")
	folderID := req.URL.Query().Get("folderId")
	sectionName := req.URL.Query().Get("section")
	listing, err := srv.vfsSvc.SearchEntries(req.Context(), actor, queryText, folderID, sectionName)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, listing)
}

func (srv *Server) handleListFolderContents(writer http.ResponseWriter, req *http.Request, actor vfs.AccessContext) {
	folderID := req.PathValue("folderId")
	listing, err := srv.vfsSvc.ListFolderContents(req.Context(), actor, folderID)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, listing)
}

type downloadFolderZipPayload struct {
	FileIDs []string `json:"fileIds"`
}

func (srv *Server) handleDownloadFolderZip(writer http.ResponseWriter, req *http.Request, actor vfs.AccessContext) {
	folderID := req.PathValue("folderId")
	var payload downloadFolderZipPayload
	if err := decodeOptionalJSONBody(writer, req, &payload); err != nil {
		writeAppError(writer, err)
		return
	}
	rootFolder, selectedIDs, err := srv.precheckFolderOrSelectionZip(req.Context(), actor, folderID, payload.FileIDs)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	extendStreamWriteDeadline(writer, LONG_STREAM_IO_TIMEOUT)
	zipFileName := sanitizeDownloadZipSegment(rootFolder.Title) + ".zip"
	writer.Header().Set("Content-Type", "application/zip")
	writer.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename*=UTF-8''%s", url.PathEscape(zipFileName)))
	writer.WriteHeader(http.StatusOK)

	zipWriter := zip.NewWriter(writer)
	if streamErr := srv.writeValidatedZipEntries(req.Context(), zipWriter, actor, rootFolder.ID, selectedIDs); streamErr != nil {
		slog.Warn("stream folder zip aborted without EOCD", "folderId", folderID, "err", streamErr)
		return
	}
	if closeErr := zipWriter.Close(); closeErr != nil {
		slog.Warn("close streamed folder zip writer failed", "folderId", folderID, "err", closeErr)
	}
}

func (srv *Server) precheckFolderOrSelectionZip(
	ctx context.Context,
	actor vfs.AccessContext,
	folderID string,
	rawFileIDs []string,
) (vfs.FolderEntry, []string, error) {
	rootFolder, err := srv.vfsSvc.InspectFolderForDownload(ctx, actor, folderID)
	if err != nil {
		return vfs.FolderEntry{}, nil, err
	}
	selected := make([]string, 0, len(rawFileIDs))
	seen := make(map[string]bool, len(rawFileIDs))
	var precheckedBytes int64
	for _, rawID := range rawFileIDs {
		cleanID := strings.TrimSpace(rawID)
		if cleanID == "" || seen[cleanID] {
			continue
		}
		seen[cleanID] = true
		itemBytes, checkErr := srv.verifySingleZipSelectionDownloadable(ctx, actor, cleanID)
		if checkErr != nil {
			return vfs.FolderEntry{}, nil, checkErr
		}
		precheckedBytes += itemBytes
		if precheckedBytes > MAX_FOLDER_ZIP_STREAM_LEN {
			return vfs.FolderEntry{}, nil, apperr.Forbidden("folder zip stream exceeds maximum 2GB size limit")
		}
		selected = append(selected, cleanID)
	}
	return rootFolder, selected, nil
}

func (srv *Server) verifySingleZipSelectionDownloadable(ctx context.Context, actor vfs.AccessContext, entryID string) (int64, error) {
	meta, handle, fileErr := srv.vfsSvc.OpenFileForDownload(ctx, actor, entryID)
	if fileErr == nil {
		if closeErr := handle.Close(); closeErr != nil {
			slog.Warn("close prechecked zip selection handle failed", "err", closeErr)
		}
		if meta.SizeBytes > MAX_FOLDER_ZIP_STREAM_LEN {
			return 0, apperr.Forbidden("folder zip stream exceeds maximum 2GB size limit")
		}
		return meta.SizeBytes, nil
	}
	if _, folderErr := srv.vfsSvc.InspectFolderForDownload(ctx, actor, entryID); folderErr == nil {
		return 0, nil
	}
	return 0, fileErr
}

func (srv *Server) writeValidatedZipEntries(
	ctx context.Context,
	zipWriter *zip.Writer,
	actor vfs.AccessContext,
	rootFolderID string,
	selectedIDs []string,
) error {
	usedPaths := make(map[string]bool)
	var writtenBytes int64
	if len(selectedIDs) == 0 {
		return srv.streamFolderSubtreeIntoZip(ctx, zipWriter, actor, rootFolderID, "", usedPaths, &writtenBytes)
	}
	for _, entryID := range selectedIDs {
		if err := ctx.Err(); err != nil {
			return err
		}
		if subFolder, folderErr := srv.vfsSvc.InspectFolderForDownload(ctx, actor, entryID); folderErr == nil {
			rawPrefix := sanitizeDownloadZipSegment(subFolder.Title)
			subPrefix := allocateUniqueStreamZipDirPath(rawPrefix, usedPaths)
			if err := srv.streamFolderSubtreeIntoZip(ctx, zipWriter, actor, subFolder.ID, subPrefix, usedPaths, &writtenBytes); err != nil {
				return err
			}
			continue
		}
		if err := srv.streamSingleFileIntoZip(ctx, zipWriter, actor, entryID, "", usedPaths, &writtenBytes); err != nil {
			return err
		}
	}
	return nil
}

func (srv *Server) streamFolderSubtreeIntoZip(
	ctx context.Context,
	zipWriter *zip.Writer,
	actor vfs.AccessContext,
	folderID string,
	prefix string,
	usedPaths map[string]bool,
	writtenBytes *int64,
) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	listing, err := srv.vfsSvc.ListFolderContents(ctx, actor, folderID)
	if err != nil {
		return err
	}
	if listing.CurrentFolder == nil || !listing.CurrentFolder.Capabilities.CanRead || !listing.CurrentFolder.Capabilities.CanDownload {
		return nil
	}
	for _, fileItem := range listing.Files {
		if !fileItem.Capabilities.CanRead || !fileItem.Capabilities.CanDownload {
			continue
		}
		if err := srv.streamSingleFileIntoZip(ctx, zipWriter, actor, fileItem.ID, prefix, usedPaths, writtenBytes); err != nil {
			return err
		}
	}
	for _, subFolder := range listing.Folders {
		if !subFolder.Capabilities.CanRead || !subFolder.Capabilities.CanDownload {
			continue
		}
		subSeg := sanitizeDownloadZipSegment(subFolder.Title)
		rawNextPrefix := subSeg
		if prefix != "" {
			rawNextPrefix = prefix + "/" + subSeg
		}
		nextPrefix := allocateUniqueStreamZipDirPath(rawNextPrefix, usedPaths)
		if err := srv.streamFolderSubtreeIntoZip(ctx, zipWriter, actor, subFolder.ID, nextPrefix, usedPaths, writtenBytes); err != nil {
			return err
		}
	}
	return nil
}

func (srv *Server) streamSingleFileIntoZip(
	ctx context.Context,
	zipWriter *zip.Writer,
	actor vfs.AccessContext,
	fileID string,
	prefix string,
	usedPaths map[string]bool,
	writtenBytes *int64,
) error {
	remaining := int64(MAX_FOLDER_ZIP_STREAM_LEN) - *writtenBytes
	if remaining < 0 {
		return apperr.Forbidden("folder zip stream exceeds maximum 2GB size limit")
	}
	meta, handle, err := srv.vfsSvc.OpenFileForDownload(ctx, actor, fileID)
	if err != nil {
		return err
	}
	defer func() {
		if closeErr := handle.Close(); closeErr != nil {
			slog.Warn("close zip stream source handle failed", "err", closeErr)
		}
	}()
	if meta.SizeBytes > remaining {
		return apperr.Forbidden("folder zip stream exceeds maximum 2GB size limit")
	}
	relName := sanitizeDownloadZipSegment(meta.Title)
	if prefix != "" {
		relName = prefix + "/" + relName
	}
	zipEntryName := allocateUniqueStreamZipPath(relName, usedPaths)
	entryWriter, createErr := zipWriter.CreateHeader(&zip.FileHeader{
		Name:     zipEntryName,
		Method:   vfs.ResolveZipCompressionMethod(meta.Title),
		Modified: meta.UpdatedAt.UTC(),
	})
	if createErr != nil {
		return createErr
	}
	copied, copyErr := io.Copy(entryWriter, io.LimitReader(handle, remaining+1))
	*writtenBytes += copied
	if copyErr != nil {
		return copyErr
	}
	if copied > remaining || *writtenBytes > MAX_FOLDER_ZIP_STREAM_LEN {
		return apperr.Forbidden("folder zip stream exceeds maximum 2GB size limit")
	}
	return nil
}

func sanitizeDownloadZipSegment(rawTitle string) string {
	cleaned := strings.TrimSpace(strings.NewReplacer("/", "_", "\\", "_").Replace(rawTitle))
	if cleaned == "" || cleaned == "." || cleaned == ".." {
		return "folder"
	}
	return cleaned
}

func allocateUniqueStreamZipDirPath(rawDirPath string, usedPaths map[string]bool) string {
	return allocateUniqueStreamZipEntry(rawDirPath, "", rawDirPath, usedPaths)
}

func allocateUniqueStreamZipPath(rawPath string, usedPaths map[string]bool) string {
	baseName := filepath.Base(rawPath)
	ext := filepath.Ext(baseName)
	if ext == baseName {
		ext = ""
	}
	stem := strings.TrimSuffix(rawPath, ext)
	return allocateUniqueStreamZipEntry(stem, ext, rawPath, usedPaths)
}

func allocateUniqueStreamZipEntry(stem string, ext string, rawPath string, usedPaths map[string]bool) string {
	lowerRaw := strings.ToLower(rawPath)
	if !usedPaths[lowerRaw] {
		usedPaths[lowerRaw] = true
		return rawPath
	}
	for suffixIdx := 2; suffixIdx <= 1000; suffixIdx++ {
		candidate := fmt.Sprintf("%s (%d)%s", stem, suffixIdx, ext)
		lowerCand := strings.ToLower(candidate)
		if !usedPaths[lowerCand] {
			usedPaths[lowerCand] = true
			return candidate
		}
	}
	startSeq := 1001
	if cand1001 := strings.ToLower(fmt.Sprintf("%s (1001)%s", stem, ext)); usedPaths[cand1001] && len(usedPaths)+2 > startSeq {
		startSeq = len(usedPaths) + 2
	}
	for suffixIdx := startSeq; ; suffixIdx++ {
		candidate := fmt.Sprintf("%s (%d)%s", stem, suffixIdx, ext)
		lowerCand := strings.ToLower(candidate)
		if !usedPaths[lowerCand] {
			usedPaths[lowerCand] = true
			return candidate
		}
	}
}

func (srv *Server) handleCreateSubfolder(writer http.ResponseWriter, req *http.Request, actor vfs.AccessContext) {
	if err := vfs.EnsureWritableActor(actor); err != nil {
		writeAppError(writer, err)
		return
	}
	parentID := req.PathValue("folderId")
	var payload createFolderPayload
	if err := decodeJSONBody(writer, req, &payload); err != nil {
		writeAppError(writer, err)
		return
	}
	created, err := srv.vfsSvc.CreateSubfolder(req.Context(), actor, parentID, payload.Title, payload.Description)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusCreated, created)
}

func (srv *Server) handleCreateRoom(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	if caller.IsAPIKeyAuth && !access.HasScope(caller.APIKeyScopes, "rooms", true) {
		writeAppError(writer, apperr.Forbidden("API key lacks required scope: rooms:write"))
		return
	}
	var input vfs.CreateRoomBasicInput
	if err := decodeJSONBody(writer, req, &input); err != nil {
		writeAppError(writer, err)
		return
	}
	actor := srv.buildVFSAccessContext(req, &caller)
	room, err := srv.vfsSvc.CreateRoom(req.Context(), actor, input)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	srv.recordAuditSafe(req.Context(), caller, "room.create", "folder", room.ID, "", extractClientIP(req), map[string]any{
		"title": room.Title, "roomType": room.FolderType,
	})
	srv.emitWebhookEvent("room.created", map[string]any{
		"roomId": room.ID, "title": room.Title, "roomType": room.FolderType, "ownerId": caller.UserID,
	})
	writeJSONSuccess(writer, http.StatusCreated, room)
}

func (srv *Server) handleCreateBlankDocument(writer http.ResponseWriter, req *http.Request, actor vfs.AccessContext) {
	if err := vfs.EnsureWritableActor(actor); err != nil {
		writeAppError(writer, err)
		return
	}
	folderID := req.PathValue("folderId")
	var payload createBlankDocPayload
	if err := decodeJSONBody(writer, req, &payload); err != nil {
		writeAppError(writer, err)
		return
	}
	fileEntry, err := srv.vfsSvc.CreateBlankDocument(req.Context(), actor, folderID, payload.FileName, payload.ConflictStrategy)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	if srv.workspaceHub != nil {
		srv.workspaceHub.PublishEntryNudge(req.Context(), "folder:content_created", "folder", folderID, map[string]any{
			"fileId": fileEntry.ID, "title": fileEntry.Title,
		})
	}
	srv.emitWebhookEvent("file.created", map[string]any{
		"fileId": fileEntry.ID, "folderId": folderID, "title": fileEntry.Title, "actorId": actor.UserID,
	})
	writeJSONSuccess(writer, http.StatusCreated, fileEntry)
}

func (srv *Server) handleDirectStreamUpload(writer http.ResponseWriter, req *http.Request, actor vfs.AccessContext) {
	extendStreamReadWriteDeadlines(writer, LONG_STREAM_IO_TIMEOUT, LONG_STREAM_IO_TIMEOUT)
	req.Body = http.MaxBytesReader(writer, req.Body, vfs.MAX_DIRECT_UPLOAD_STREAM_BYTES)
	defer closeRequestBody(req.Body)
	if err := vfs.EnsureWritableActor(actor); err != nil {
		writeAppError(writer, err)
		return
	}
	folderID := req.PathValue("folderId")
	fileName := req.URL.Query().Get("fileName")
	strategy := storage.UploadConflictStrategy(req.URL.Query().Get("conflictStrategy"))
	if req.ContentLength > vfs.MAX_DIRECT_UPLOAD_STREAM_BYTES && strategy != storage.CONFLICT_SKIP {
		writeAppError(writer, apperr.Forbidden("direct stream upload exceeds maximum 512MB single-request limit; please use chunked upload"))
		return
	}
	fileEntry, err := srv.vfsSvc.UploadOrCreateFile(req.Context(), actor, folderID, fileName, strategy, req.Body)
	if err != nil {
		if isRequestBodyTooLargeError(err) {
			writeAppError(writer, apperr.New(apperr.CODE_BAD_REQUEST, http.StatusRequestEntityTooLarge, "direct stream upload exceeds maximum 512MB single-request limit"))
			return
		}
		writeAppError(writer, err)
		return
	}
	srv.notifyUploadedFileIfOverwritten(req, fileEntry)
	srv.emitWebhookEvent("file.uploaded", map[string]any{
		"fileId": fileEntry.ID, "folderId": folderID, "title": fileEntry.Title, "sizeBytes": fileEntry.SizeBytes, "actorId": actor.UserID,
	})
	writeJSONSuccess(writer, http.StatusCreated, fileEntry)
}

func (srv *Server) handleStartChunkUpload(writer http.ResponseWriter, req *http.Request, actor vfs.AccessContext) {
	if err := vfs.EnsureWritableActor(actor); err != nil {
		writeAppError(writer, err)
		return
	}
	folderID := req.PathValue("folderId")
	var payload initChunkUploadPayload
	if err := decodeJSONBody(writer, req, &payload); err != nil {
		writeAppError(writer, err)
		return
	}
	meta, err := srv.vfsSvc.StartChunkUpload(req.Context(), actor, folderID, payload.FileName, payload.TotalSizeBytes, payload.ConflictStrategy)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusCreated, meta)
}

func (srv *Server) handleAppendUploadChunk(writer http.ResponseWriter, req *http.Request, actor vfs.AccessContext) {
	extendStreamReadWriteDeadlines(writer, LONG_STREAM_IO_TIMEOUT, LONG_STREAM_IO_TIMEOUT)
	req.Body = http.MaxBytesReader(writer, req.Body, MAX_CHUNK_PATCH_BODY_SIZE)
	defer closeRequestBody(req.Body)
	if err := vfs.EnsureWritableActor(actor); err != nil {
		writeAppError(writer, err)
		return
	}
	if req.ContentLength > MAX_CHUNK_PATCH_BODY_SIZE {
		writeAppError(writer, apperr.New(apperr.CODE_BAD_REQUEST, http.StatusRequestEntityTooLarge, "upload chunk exceeds maximum 64MB body limit"))
		return
	}
	sessionID := req.PathValue("sessionId")
	offsetStr := req.URL.Query().Get("offset")
	offsetVal, err := strconv.ParseInt(offsetStr, 10, 64)
	if err != nil || offsetVal < 0 {
		writeAppError(writer, apperr.BadRequest("query parameter 'offset' must be a non-negative integer"))
		return
	}
	meta, appendErr := srv.vfsSvc.AppendUploadChunk(req.Context(), actor, sessionID, offsetVal, req.Body)
	if appendErr != nil {
		if isRequestBodyTooLargeError(appendErr) {
			writeAppError(writer, apperr.New(apperr.CODE_BAD_REQUEST, http.StatusRequestEntityTooLarge, "upload chunk exceeds maximum 64MB body limit"))
			return
		}
		writeAppError(writer, appendErr)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, meta)
}

func (srv *Server) handleCompleteChunkUpload(writer http.ResponseWriter, req *http.Request, actor vfs.AccessContext) {
	extendStreamWriteDeadline(writer, LONG_STREAM_IO_TIMEOUT)
	if err := vfs.EnsureWritableActor(actor); err != nil {
		writeAppError(writer, err)
		return
	}
	sessionID := req.PathValue("sessionId")
	fileEntry, err := srv.vfsSvc.CompleteChunkUpload(req.Context(), actor, sessionID)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	srv.notifyUploadedFileIfOverwritten(req, fileEntry)
	srv.emitWebhookEvent("file.uploaded", map[string]any{
		"fileId": fileEntry.ID, "folderId": fileEntry.FolderID, "title": fileEntry.Title, "sizeBytes": fileEntry.SizeBytes, "actorId": actor.UserID,
	})
	writeJSONSuccess(writer, http.StatusCreated, fileEntry)
}

func (srv *Server) notifyUploadedFileIfOverwritten(req *http.Request, fileEntry vfs.FileEntry) {
	if fileEntry.IsSkipped || fileEntry.CurrentVersion <= 1 {
		return
	}
	if srv.collabHub != nil {
		srv.collabHub.AdvanceRoomBaseVersion(fileEntry.ID, fileEntry.CurrentVersion)
		srv.collabHub.BroadcastReloadVersion(fileEntry.ID, fileEntry.CurrentVersion)
	}
	if srv.workspaceHub != nil {
		srv.workspaceHub.PublishEntryNudge(req.Context(), "file:version_updated", "file", fileEntry.ID, map[string]any{
			"version":      fileEntry.CurrentVersion,
			"versionGroup": fileEntry.VersionGroup,
		})
	}
}

func (srv *Server) handleCancelUploadSession(writer http.ResponseWriter, req *http.Request, actor vfs.AccessContext) {
	if err := vfs.EnsureWritableActor(actor); err != nil {
		writeAppError(writer, err)
		return
	}
	sessionID := req.PathValue("sessionId")
	if err := srv.vfsSvc.CancelChunkUpload(req.Context(), actor, sessionID); err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"cancelled": true})
}

func (srv *Server) handleSaveFileContent(writer http.ResponseWriter, req *http.Request, actor vfs.AccessContext) {
	extendStreamReadWriteDeadlines(writer, MEDIUM_STREAM_IO_TIMEOUT, MEDIUM_STREAM_IO_TIMEOUT)
	req.Body = http.MaxBytesReader(writer, req.Body, MAX_PUT_FILE_CONTENT_SIZE)
	defer closeRequestBody(req.Body)
	if err := vfs.EnsureWritableActor(actor); err != nil {
		writeAppError(writer, err)
		return
	}
	if req.ContentLength > MAX_PUT_FILE_CONTENT_SIZE {
		writeAppError(writer, apperr.PayloadTooLarge("file content exceeds maximum 64MB PUT limit"))
		return
	}
	fileID := req.PathValue("fileId")
	comment := strings.TrimSpace(req.URL.Query().Get("comment"))
	saved, saveErr := srv.vfsSvc.OverwriteFileContentStream(
		req.Context(),
		actor,
		fileID,
		comment,
		req.Body,
		MAX_PUT_FILE_CONTENT_SIZE,
	)
	if saveErr != nil {
		if isRequestBodyTooLargeError(saveErr) {
			writeAppError(writer, apperr.PayloadTooLarge("file content exceeds maximum 64MB PUT limit"))
			return
		}
		writeAppError(writer, saveErr)
		return
	}
	srv.notifyFileVersionSaved(req, actor, fileID, saved)
	writeJSONSuccess(writer, http.StatusOK, saved)
}

func (srv *Server) notifyFileVersionSaved(req *http.Request, actor vfs.AccessContext, fileID string, saved vfs.FileEntry) {
	if srv.collabHub != nil {
		srv.collabHub.AdvanceRoomBaseVersion(fileID, saved.CurrentVersion)
		srv.collabHub.BroadcastReloadVersion(fileID, saved.CurrentVersion)
	}
	if srv.workspaceHub != nil {
		srv.workspaceHub.PublishEntryNudge(req.Context(), "file:version_updated", "file", fileID, map[string]any{
			"version":      saved.CurrentVersion,
			"versionGroup": saved.VersionGroup,
		})
	}
	srv.emitWebhookEvent("file.updated", map[string]any{
		"fileId": fileID, "title": saved.Title, "version": saved.CurrentVersion, "versionGroup": saved.VersionGroup, "actorId": actor.UserID,
	})
}

func (srv *Server) handleDownloadFile(writer http.ResponseWriter, req *http.Request, actor vfs.AccessContext) {
	fileID := req.PathValue("fileId")
	var (
		fileMeta   vfs.FileEntry
		fileHandle *os.File
		err        error
	)
	if req.URL.Query().Get("editorRead") == "1" {
		fileMeta, fileHandle, err = srv.openVerifiedEditorReadStream(req, actor, fileID)
	} else {
		fileMeta, fileHandle, err = srv.vfsSvc.OpenFileForDownload(req.Context(), actor, fileID)
	}
	if err != nil {
		writeAppError(writer, err)
		return
	}
	defer func() {
		if closeErr := fileHandle.Close(); closeErr != nil {
			slog.Warn("close downloaded blob file failed", "err", closeErr)
		}
	}()
	if recErr := srv.vfsSvc.RecordRecentOpen(req.Context(), actor, fileID); recErr != nil {
		slog.Warn("record recent file open failed", "err", recErr)
	}
	isInline := req.URL.Query().Get("inline") == "1"
	serveVersionedBlobFile(writer, req, fileHandle, fileMeta.Title, fileMeta.MimeType, fileMeta.UpdatedAt, isInline, fileMeta.BlobSHA256, fileMeta.CurrentVersion)
}

func (srv *Server) openVerifiedEditorReadStream(
	req *http.Request,
	actor vfs.AccessContext,
	fileID string,
) (vfs.FileEntry, *os.File, error) {
	fileMeta, fileHandle, err := srv.vfsSvc.OpenFileForEditorRead(req.Context(), actor, fileID)
	if err != nil {
		return vfs.FileEntry{}, nil, err
	}
	if bypassErr := srv.verifyRestrictedEditorReadBypass(req, actor, fileMeta); bypassErr != nil {
		if closeErr := fileHandle.Close(); closeErr != nil {
			slog.Warn("close rejected editor read handle failed", "err", closeErr)
		}
		return vfs.FileEntry{}, nil, bypassErr
	}
	return fileMeta, fileHandle, nil
}

func serveVersionedBlobFile(
	writer http.ResponseWriter,
	req *http.Request,
	fileHandle *os.File,
	fileName string,
	mimeType string,
	logicalModTime time.Time,
	forceInline bool,
	shaHex string,
	version int,
) {
	writer.Header().Set("ETag", buildStrongBlobETag(shaHex, version, fileHandle, logicalModTime))
	serveBlobFileWithDisposition(writer, req, fileHandle, fileName, mimeType, logicalModTime, forceInline)
}

func serveBlobFileWithRangeAndCSP(
	writer http.ResponseWriter,
	req *http.Request,
	fileHandle *os.File,
	fileName string,
	mimeType string,
	fallbackModTime time.Time,
) {
	isInline := req.URL.Query().Get("inline") == "1"
	serveBlobFileWithDisposition(writer, req, fileHandle, fileName, mimeType, fallbackModTime, isInline)
}

func serveBlobFileWithDisposition(
	writer http.ResponseWriter,
	req *http.Request,
	fileHandle *os.File,
	fileName string,
	mimeType string,
	fallbackModTime time.Time,
	forceInline bool,
) {
	extendStreamWriteDeadline(writer, LONG_STREAM_IO_TIMEOUT)
	effMime := strings.TrimSpace(mimeType)
	if effMime == "" {
		effMime = "application/octet-stream"
	}
	sniffedMime := sniffActiveFileMime(fileHandle)
	disposition := "attachment"
	if forceInline && !isDangerousScriptableContent(fileName, effMime, sniffedMime) {
		disposition = "inline"
	}
	writer.Header().Set("Content-Security-Policy", FILE_CONTENT_SANDBOX_CSP)
	writer.Header().Set("X-Content-Type-Options", "nosniff")
	writer.Header().Set("Content-Type", effMime)
	writer.Header().Set("Content-Disposition", fmt.Sprintf("%s; filename*=UTF-8''%s", disposition, url.PathEscape(fileName)))
	if writer.Header().Get("ETag") == "" {
		writer.Header().Set("ETag", buildStrongBlobETag("", 0, fileHandle, fallbackModTime))
	}
	http.ServeContent(writer, req, fileName, fallbackModTime, fileHandle)
}

func buildStrongBlobETag(shaHex string, version int, fileHandle *os.File, modTime time.Time) string {
	cleanSHA := strings.ToLower(strings.TrimSpace(shaHex))
	if cleanSHA == "" && fileHandle != nil {
		baseName := strings.ToLower(strings.TrimSpace(filepath.Base(fileHandle.Name())))
		if len(baseName) == 64 && isHexDigestString(baseName) {
			cleanSHA = baseName
		}
	}
	if cleanSHA != "" && version > 0 {
		return fmt.Sprintf("\"%s-v%d\"", cleanSHA, version)
	}
	if cleanSHA != "" {
		return fmt.Sprintf("\"%s-%x\"", cleanSHA, modTime.UTC().UnixNano())
	}
	var sizeBytes int64
	if fileHandle != nil {
		if info, statErr := fileHandle.Stat(); statErr == nil {
			sizeBytes = info.Size()
		}
	}
	return fmt.Sprintf("\"%x-%x\"", sizeBytes, modTime.UTC().UnixNano())
}

func isHexDigestString(raw string) bool {
	for i := 0; i < len(raw); i++ {
		ch := raw[i]
		if !((ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'f')) {
			return false
		}
	}
	return len(raw) > 0
}

func sniffActiveFileMime(fileHandle *os.File) string {
	if fileHandle == nil {
		return ""
	}
	headBuf := make([]byte, 512)
	numRead, readErr := fileHandle.Read(headBuf)
	if _, seekErr := fileHandle.Seek(0, io.SeekStart); seekErr != nil {
		slog.Warn("reset file handle after mime sniff failed", "err", seekErr)
	}
	if readErr != nil || numRead <= 0 {
		return ""
	}
	return strings.ToLower(http.DetectContentType(headBuf[:numRead]))
}

func isDangerousScriptableContent(fileName string, declaredMime string, sniffedMime string) bool {
	ext := strings.ToLower(strings.TrimSpace(filepath.Ext(fileName)))
	switch ext {
	case ".html", ".htm", ".xhtml", ".xml", ".svg", ".svgz", ".mhtml", ".mht", ".xsl", ".xslt":
		return true
	}
	for _, rawMime := range []string{declaredMime, sniffedMime} {
		lowerMime := strings.ToLower(strings.TrimSpace(rawMime))
		if strings.Contains(lowerMime, "text/html") ||
			strings.Contains(lowerMime, "application/xhtml+xml") ||
			strings.Contains(lowerMime, "text/xml") ||
			strings.Contains(lowerMime, "application/xml") ||
			strings.Contains(lowerMime, "image/svg+xml") ||
			strings.Contains(lowerMime, "multipart/related") ||
			strings.Contains(lowerMime, "message/rfc822") {
			return true
		}
	}
	return false
}

func (srv *Server) handleListFileVersions(writer http.ResponseWriter, req *http.Request, actor vfs.AccessContext) {
	fileID := req.PathValue("fileId")
	versions, err := srv.vfsSvc.ListFileVersions(req.Context(), actor, fileID)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, versions)
}

func (srv *Server) handleDeleteFile(writer http.ResponseWriter, req *http.Request, actor vfs.AccessContext) {
	if err := vfs.EnsureWritableActor(actor); err != nil {
		writeAppError(writer, err)
		return
	}
	fileID := req.PathValue("fileId")
	if err := srv.vfsSvc.DeleteFile(req.Context(), actor, fileID); err != nil {
		writeAppError(writer, err)
		return
	}
	if srv.collabHub != nil {
		srv.collabHub.ReevaluateEntrySessions(req.Context(), "file", fileID, "file_deleted")
	}
	srv.recordAuditSafe(req.Context(), srv.resolveAuditCaller(req, actor), "file.delete", "file", fileID, "", extractClientIP(req), nil)
	srv.emitWebhookEvent("file.deleted", map[string]any{"fileId": fileID, "actorId": actor.UserID})
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"deleted": true})
}

func (srv *Server) handleRestoreFileFromTrash(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	fileID := req.PathValue("fileId")
	actor := srv.buildVFSAccessContext(req, &caller)
	if err := vfs.EnsureWritableActor(actor); err != nil {
		writeAppError(writer, err)
		return
	}
	var payload restoreFolderPayload
	if err := decodeOptionalJSONBody(writer, req, &payload); err != nil {
		writeAppError(writer, err)
		return
	}
	restored, err := srv.vfsSvc.RestoreFileFromTrash(req.Context(), actor, fileID, payload.TargetFolderID)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, restored)
}

func (srv *Server) handleToggleFavorite(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	entryType := req.PathValue("entryType")
	entryID := req.PathValue("entryId")
	actor := srv.buildVFSAccessContext(req, &caller)
	if err := vfs.EnsureWritableActor(actor); err != nil {
		writeAppError(writer, err)
		return
	}
	var payload toggleFlagPayload
	if err := decodeJSONBody(writer, req, &payload); err != nil {
		writeAppError(writer, err)
		return
	}
	if err := srv.vfsSvc.ToggleFavorite(req.Context(), actor, entryType, entryID, payload.Enabled); err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"isFavorite": payload.Enabled})
}

func (srv *Server) handleTogglePersonalTemplate(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	fileID := req.PathValue("fileId")
	actor := srv.buildVFSAccessContext(req, &caller)
	if err := vfs.EnsureWritableActor(actor); err != nil {
		writeAppError(writer, err)
		return
	}
	var payload toggleFlagPayload
	if err := decodeJSONBody(writer, req, &payload); err != nil {
		writeAppError(writer, err)
		return
	}
	if err := srv.vfsSvc.TogglePersonalTemplate(req.Context(), actor, fileID, payload.Enabled); err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"isTemplate": payload.Enabled})
}
