package httpapi

import (
	"fmt"
	"net/http"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/auth"
	"weboffice/docspace-server/internal/vfs"
)

func (srv *Server) handleUpdateVersionComment(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	fileID := req.PathValue("fileId")
	verNum, err := strconv.Atoi(req.PathValue("version"))
	if err != nil || verNum <= 0 {
		writeAppError(writer, apperr.BadRequest("invalid version number"))
		return
	}
	var input struct {
		Comment string `json:"comment"`
	}
	if err := decodeJSONBody(writer, req, &input); err != nil {
		writeAppError(writer, err)
		return
	}
	updatedComment, updateErr := srv.executeUpdateVersionComment(req, caller, fileID, verNum, input.Comment)
	if updateErr != nil {
		writeAppError(writer, updateErr)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"updated": true, "comment": updatedComment})
}

func (srv *Server) executeUpdateVersionComment(
	req *http.Request,
	caller auth.Principal,
	fileID string,
	verNum int,
	rawComment string,
) (string, error) {
	if srv.vfsSvc != nil {
		return srv.vfsSvc.UpdateFileVersionComment(req.Context(), srv.buildVFSAccessContext(req, &caller), fileID, verNum, rawComment)
	}
	cleanComment := strings.TrimSpace(rawComment)
	tag, execErr := srv.pool.Exec(req.Context(),
		"UPDATE file_versions SET comment = $1 WHERE file_id = $2::uuid AND version = $3",
		cleanComment, fileID, verNum,
	)
	if execErr != nil || tag.RowsAffected() == 0 {
		return "", apperr.NotFound("file version not found")
	}
	return cleanComment, nil
}

func (srv *Server) ensureCallerCanEditFile(req *http.Request, caller auth.Principal, fileID string) error {
	if srv.vfsSvc == nil {
		return nil
	}
	return srv.vfsSvc.VerifyCallerCanEditUnlockedFile(req.Context(), srv.buildVFSAccessContext(req, &caller), fileID)
}

func (srv *Server) ensureCallerCanEditFolder(req *http.Request, caller auth.Principal, folderID string) error {
	if caller.PortalType == access.PORTAL_GUEST {
		return apperr.Forbidden("guest accounts cannot modify folder metadata bindings")
	}
	if srv.vfsSvc == nil {
		return nil
	}
	var fd vfs.FolderEntry
	const sqlText = `SELECT id::text, root_folder_type, COALESCE(root_room_id::text, ''), folder_type, owner_id::text FROM folders WHERE id = $1::uuid AND root_folder_type <> 'trash_root'`
	if err := srv.pool.QueryRow(req.Context(), sqlText, folderID).Scan(&fd.ID, &fd.RootFolderType, &fd.RootRoomID, &fd.FolderType, &fd.OwnerID); err != nil {
		return apperr.NotFound("folder not found")
	}
	if fd.RootFolderType == "archive_root" {
		return apperr.Forbidden("cannot modify metadata inside an archived room")
	}
	_, caps, err := srv.vfsSvc.ResolveFolderAccess(req.Context(), srv.pool, fd, srv.buildVFSAccessContext(req, &caller))
	if err != nil {
		return err
	}
	if !caps.CanEditExisting && !caps.CanCreateContent {
		return apperr.Forbidden("insufficient write permission on target folder")
	}
	return nil
}

func (srv *Server) handleDownloadSpecificVersion(writer http.ResponseWriter, req *http.Request, actor vfs.AccessContext) {
	fileID := req.PathValue("fileId")
	verNum, err := strconv.Atoi(req.PathValue("version"))
	if err != nil || verNum <= 0 {
		writeAppError(writer, apperr.BadRequest("invalid version number"))
		return
	}
	if accessErr := srv.verifyVersionStreamAccess(req, actor, fileID); accessErr != nil {
		writeAppError(writer, accessErr)
		return
	}
	var title, mimeType, rootFolderType, blobKey, sha256Hex string
	var createdAt time.Time
	const sqlText = `
SELECT f.title, f.mime_type, f.root_folder_type, fv.blob_key, fv.blob_sha256, fv.created_at
FROM file_versions fv
JOIN files f ON f.id = fv.file_id
WHERE fv.file_id = $1::uuid AND fv.version = $2`
	if err := srv.pool.QueryRow(req.Context(), sqlText, fileID, verNum).Scan(&title, &mimeType, &rootFolderType, &blobKey, &sha256Hex, &createdAt); err != nil {
		writeAppError(writer, apperr.NotFound("file version not found"))
		return
	}
	if rootFolderType == "trash_root" {
		writeAppError(writer, apperr.Forbidden("cannot download file version in trash; restore it from trash first"))
		return
	}
	streamBlobVersionToResponse(writer, req, srv, title, mimeType, blobKey, sha256Hex, verNum, createdAt)
}

func (srv *Server) verifyVersionStreamAccess(req *http.Request, actor vfs.AccessContext, fileID string) error {
	if srv.vfsSvc == nil {
		return nil
	}
	if req.URL.Query().Get("editorRead") == "1" {
		fileMeta, rawHandle, openErr := srv.vfsSvc.OpenFileForEditorRead(req.Context(), actor, fileID)
		if openErr != nil {
			return openErr
		}
		if closeErr := rawHandle.Close(); closeErr != nil {
			return apperr.Internal("httpapi.verifyVersionStreamAccess close editor handle", closeErr)
		}
		return srv.verifyRestrictedEditorReadBypass(req, actor, fileMeta)
	}
	_, rawHandle, openErr := srv.vfsSvc.OpenFileForDownload(req.Context(), actor, fileID)
	if openErr != nil {
		return openErr
	}
	if closeErr := rawHandle.Close(); closeErr != nil {
		return apperr.Internal("httpapi.verifyVersionStreamAccess close download handle", closeErr)
	}
	return nil
}

func streamBlobVersionToResponse(
	writer http.ResponseWriter,
	req *http.Request,
	srv *Server,
	title string,
	mimeType string,
	blobKey string,
	sha256Hex string,
	verNum int,
	createdAt time.Time,
) {
	if srv.blobStore == nil {
		writeAppError(writer, apperr.BadRequest("blob storage unavailable"))
		return
	}
	handle, _, err := srv.blobStore.OpenBlobReader(sha256Hex)
	if err != nil {
		handle, err = srv.blobStore.OpenStream(blobKey)
		if err != nil {
			writeAppError(writer, apperr.NotFound("version blob missing on disk"))
			return
		}
	}
	defer handle.Close()
	ext := filepath.Ext(title)
	dlName := fmt.Sprintf("%s_v%d%s", strings.TrimSuffix(title, ext), verNum, ext)
	serveBlobFileWithRangeAndCSP(writer, req, handle, dlName, mimeType, createdAt)
}

func (srv *Server) handleDeleteMetadataTemplate(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	if !access.ResolvePortalCapabilities(caller.PortalType).CanManagePortal {
		writeAppError(writer, apperr.Forbidden("only portal owner or admin can delete metadata templates"))
		return
	}
	tplID := req.PathValue("templateId")
	tag, err := srv.pool.Exec(req.Context(), "DELETE FROM metadata_templates WHERE id = $1::uuid AND is_system = FALSE", tplID)
	if err != nil {
		writeAppError(writer, apperr.Internal("httpapi.handleDeleteMetadataTemplate delete", err))
		return
	}
	if tag.RowsAffected() == 0 {
		writeAppError(writer, apperr.NotFound("metadata template not found"))
		return
	}
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"deleted": true})
}

func (srv *Server) handleUnbindMetadataTemplate(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	entryType, entryID, tplID := req.PathValue("entryType"), req.PathValue("entryId"), req.PathValue("templateId")
	if srv.vfsSvc != nil {
		if err := srv.vfsSvc.UnbindMetadataTemplate(
			req.Context(),
			srv.buildVFSAccessContext(req, &caller),
			entryType,
			entryID,
			tplID,
		); err != nil {
			writeAppError(writer, err)
			return
		}
		writeJSONSuccess(writer, http.StatusOK, map[string]any{"unbound": true})
		return
	}
	if entryType == "file" {
		if err := srv.ensureCallerCanEditFile(req, caller, entryID); err != nil {
			writeAppError(writer, err)
			return
		}
	} else if entryType == "folder" {
		if err := srv.ensureCallerCanEditFolder(req, caller, entryID); err != nil {
			writeAppError(writer, err)
			return
		}
	} else {
		writeAppError(writer, apperr.BadRequest("entryType must be file or folder"))
		return
	}
	if _, err := srv.pool.Exec(req.Context(),
		"DELETE FROM metadata_links WHERE template_id = $1::uuid AND entry_type = $2 AND entry_id = $3::uuid",
		tplID, entryType, entryID,
	); err != nil {
		writeAppError(writer, apperr.Internal("httpapi.handleUnbindMetadataTemplate delete", err))
		return
	}
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"unbound": true})
}

func (srv *Server) handleCreateFromTemplateFile(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	templateFileID := req.PathValue("fileId")
	var input struct {
		TargetFolderID string `json:"targetFolderId"`
		Title          string `json:"title"`
	}
	if err := decodeJSONBody(writer, req, &input); err != nil {
		writeAppError(writer, err)
		return
	}
	if srv.vfsSvc == nil || srv.blobStore == nil {
		writeAppError(writer, apperr.BadRequest("VFS service unavailable"))
		return
	}
	vfsActor := srv.buildVFSAccessContext(req, &caller)
	copied, err := srv.vfsSvc.CreateFileFromTemplate(
		req.Context(),
		vfsActor,
		templateFileID,
		strings.TrimSpace(input.TargetFolderID),
		strings.TrimSpace(input.Title),
	)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	srv.publishTemplateCreatedEvents(req, caller, templateFileID, copied)
	writeJSONSuccess(writer, http.StatusCreated, copied)
}

func (srv *Server) publishTemplateCreatedEvents(
	req *http.Request,
	caller auth.Principal,
	templateFileID string,
	created vfs.FileEntry,
) {
	if srv.workspaceHub != nil {
		srv.workspaceHub.PublishEntryNudge(req.Context(), "folder:content_created", "folder", created.FolderID, map[string]any{
			"fileId": created.ID, "title": created.Title,
		})
	}
	srv.emitWebhookEvent("file.created", map[string]any{
		"fileId": created.ID, "folderId": created.FolderID, "title": created.Title, "actorId": caller.UserID, "templateFileId": templateFileID,
	})
	srv.recordAuditSafe(req.Context(), caller, "file.create_from_template", "file", created.ID, "", extractClientIP(req), map[string]any{
		"templateFileId": templateFileID, "folderId": created.FolderID, "title": created.Title,
	})
}
