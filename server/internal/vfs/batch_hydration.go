package vfs

import (
	"context"
	"errors"
	"io"
	"net/http"
	"strings"

	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/db"
)

const loadFoldersByIDsOrderedSQL = `
SELECT f.id::text, COALESCE(f.parent_id::text, ''), f.folder_type, f.root_folder_type,
       COALESCE(f.root_room_id::text, ''),
       COALESCE((SELECT rm.folder_type FROM folders rm WHERE rm.id = f.root_room_id), ''),
       f.owner_id::text, f.title, f.description,
       f.folders_count, f.files_count, f.used_bytes,
       CASE WHEN $2 = '' THEN FALSE ELSE EXISTS (
           SELECT 1 FROM tag_links tl JOIN tags tg ON tg.id = tl.tag_id
           WHERE tg.owner_id = $2::uuid AND tg.tag_type = 'favorite'
             AND tl.entry_type = 'folder' AND tl.entry_id = f.id
       ) END AS is_fav,
       CASE WHEN $2 = '' THEN FALSE ELSE EXISTS (
           SELECT 1 FROM tag_links tl JOIN tags tg ON tg.id = tl.tag_id
           WHERE tg.owner_id = $2::uuid AND tg.tag_type = 'pin'
             AND tl.entry_type = 'folder' AND tl.entry_id = f.id
       ) END AS is_pin,
       COALESCE((SELECT rs.logo_color FROM room_settings rs WHERE rs.room_id = f.id), '') AS logo_color,
       COALESCE(f.cover_image_url, '') AS cover_image_url,
       f.created_at, f.updated_at
FROM unnest($1::uuid[]) WITH ORDINALITY AS ord(id, seq)
JOIN folders f ON f.id = ord.id
ORDER BY ord.seq ASC`

const loadFilesByIDsOrderedSQL = `
SELECT fl.id::text, fl.folder_id::text, fl.root_folder_type, COALESCE(fl.root_room_id::text, ''),
       COALESCE((SELECT rm.folder_type FROM folders rm WHERE rm.id = fl.root_room_id), ''),
       COALESCE(fl.form_template_file_id::text, ''),
       fl.owner_id::text, COALESCE(fl.updated_by::text, ''), fl.title, fl.ext, fl.mime_type, fl.component_kind,
       fl.current_version, fl.version_group, fl.size_bytes, fl.blob_sha256,
       CASE WHEN $2 = '' THEN FALSE ELSE EXISTS (
           SELECT 1 FROM tag_links tl JOIN tags tg ON tg.id = tl.tag_id
           WHERE tg.owner_id = $2::uuid AND tg.tag_type = 'favorite'
             AND tl.entry_type = 'file' AND tl.entry_id = fl.id
       ) END AS is_fav,
       CASE WHEN $2 = '' THEN FALSE ELSE EXISTS (
           SELECT 1 FROM tag_links tl JOIN tags tg ON tg.id = tl.tag_id
           WHERE tg.owner_id = $2::uuid AND tg.tag_type = 'template'
             AND tl.entry_type = 'file' AND tl.entry_id = fl.id
       ) END AS is_tpl,
       COALESCE((
           SELECT tg.name FROM tag_links tl JOIN tags tg ON tg.id = tl.tag_id
           WHERE tg.owner_id IS NULL AND tg.tag_type = 'locked'
             AND tl.entry_type = 'file' AND tl.entry_id = fl.id
           ORDER BY CASE WHEN tg.name = 'system' THEN 0 ELSE 1 END ASC, tl.created_at ASC, tg.id ASC
           LIMIT 1
       ), '') AS locked_by,
       EXISTS (
           SELECT 1 FROM tag_links tl JOIN tags tg ON tg.id = tl.tag_id
           WHERE tg.owner_id IS NULL AND tg.tag_type = 'custom_filter'
             AND tl.entry_type = 'file' AND tl.entry_id = fl.id
       ) AS is_custom_filter,
       EXISTS (
           SELECT 1 FROM form_properties fp
           WHERE fp.file_id = fl.id AND fp.start_filling = TRUE
       ) AS is_form_filling_started,
       fl.created_at, fl.updated_at
FROM unnest($1::uuid[]) WITH ORDINALITY AS ord(id, seq)
JOIN files fl ON fl.id = ord.id
ORDER BY ord.seq ASC`

func filterSyntacticUUIDSlice(rawIDs []string) []string {
	valid := make([]string, 0, len(rawIDs))
	for _, rawID := range rawIDs {
		trimmed := strings.TrimSpace(rawID)
		if isSyntacticUUID(trimmed) {
			valid = append(valid, trimmed)
		}
	}
	return valid
}

func loadFoldersByIDsOrdered(ctx context.Context, querier db.Querier, ids []string, viewerUserID string) ([]FolderEntry, error) {
	validIDs := filterSyntacticUUIDSlice(ids)
	if len(validIDs) == 0 {
		return []FolderEntry{}, nil
	}
	rows, err := querier.Query(ctx, loadFoldersByIDsOrderedSQL, validIDs, viewerUserID)
	if err != nil {
		return nil, apperr.Internal("vfs.loadFoldersByIDsOrdered query", err)
	}
	defer rows.Close()

	folders := make([]FolderEntry, 0, len(validIDs))
	for rows.Next() {
		var folder FolderEntry
		if scanErr := rows.Scan(
			&folder.ID, &folder.ParentID, &folder.FolderType, &folder.RootFolderType,
			&folder.RootRoomID, &folder.RootRoomType, &folder.OwnerID, &folder.Title, &folder.Description,
			&folder.FoldersCount, &folder.FilesCount, &folder.UsedBytes,
			&folder.IsFavorite, &folder.IsPinned, &folder.LogoColor, &folder.CoverImageURL,
			&folder.CreatedAt, &folder.UpdatedAt,
		); scanErr != nil {
			return nil, apperr.Internal("vfs.loadFoldersByIDsOrdered scan", scanErr)
		}
		folders = append(folders, folder)
	}
	return folders, rows.Err()
}

func loadFilesByIDsOrdered(ctx context.Context, querier db.Querier, ids []string, viewerUserID string) ([]FileEntry, error) {
	validIDs := filterSyntacticUUIDSlice(ids)
	if len(validIDs) == 0 {
		return []FileEntry{}, nil
	}
	rows, err := querier.Query(ctx, loadFilesByIDsOrderedSQL, validIDs, viewerUserID)
	if err != nil {
		return nil, apperr.Internal("vfs.loadFilesByIDsOrdered query", err)
	}
	defer rows.Close()

	files := make([]FileEntry, 0, len(validIDs))
	for rows.Next() {
		var entry FileEntry
		if scanErr := rows.Scan(
			&entry.ID, &entry.FolderID, &entry.RootFolderType, &entry.RootRoomID, &entry.RootRoomType,
			&entry.FormTemplateFileID, &entry.OwnerID, &entry.UpdatedBy, &entry.Title, &entry.Ext, &entry.MimeType, &entry.ComponentKind,
			&entry.CurrentVersion, &entry.VersionGroup, &entry.SizeBytes, &entry.BlobSHA256,
			&entry.IsFavorite, &entry.IsTemplate, &entry.LockedBy, &entry.IsCustomFilter, &entry.IsFormFillingStarted,
			&entry.CreatedAt, &entry.UpdatedAt,
		); scanErr != nil {
			return nil, apperr.Internal("vfs.loadFilesByIDsOrdered scan", scanErr)
		}
		entry.IsLocked = strings.TrimSpace(entry.LockedBy) != ""
		files = append(files, entry)
	}
	return files, rows.Err()
}

// GetReadableFolderEntry 轻量级加载单行目录并校验 CanRead 权限（不查询面包屑或水合子目录/子文件列表）。
func (svc *Service) GetReadableFolderEntry(ctx context.Context, actor AccessContext, folderID string) (FolderEntry, error) {
	folder, err := loadFolderByID(ctx, svc.pool, strings.TrimSpace(folderID), actor.UserID)
	if err != nil {
		return FolderEntry{}, err
	}
	role, caps, accErr := svc.ResolveFolderAccess(ctx, svc.pool, folder, actor)
	if accErr != nil || !caps.CanRead {
		var appErr *apperr.AppError
		if accErr != nil && errors.As(accErr, &appErr) {
			return FolderEntry{}, accErr
		}
		return FolderEntry{}, apperr.Forbidden("insufficient permissions to open folder")
	}
	folder.EffectiveRole = role
	folder.Capabilities = caps
	return folder, nil
}

// InspectWritableFolderForUpload 轻量级校验调用者对目标目录具备 CanCreateContent 权限且非归档/回收站/受限工作流目录。
func (svc *Service) InspectWritableFolderForUpload(ctx context.Context, actor AccessContext, folderID string) (FolderEntry, error) {
	folder, err := loadFolderByID(ctx, svc.pool, strings.TrimSpace(folderID), actor.UserID)
	if err != nil {
		return FolderEntry{}, err
	}
	if folder.RootFolderType == "archive_root" || folder.RootFolderType == "trash_root" {
		return FolderEntry{}, apperr.Forbidden("cannot import external files into archived room or trash")
	}
	role, caps, accErr := svc.ResolveFolderAccess(ctx, svc.pool, folder, actor)
	if accErr != nil || !caps.CanRead || !caps.CanCreateContent {
		return FolderEntry{}, apperr.Forbidden("insufficient permissions to write file in target folder")
	}
	if err := verifyWritableTargetFolderPrecheck(ctx, svc.pool, folder); err != nil {
		return FolderEntry{}, err
	}
	folder.EffectiveRole = role
	folder.Capabilities = caps
	return folder, nil
}

// OverwriteFileContentStream 以流式计数限流直传方式将请求体写入内容寻址存储并推进新版本，消除 64MB 堆内存缓冲。
func (svc *Service) OverwriteFileContentStream(
	ctx context.Context,
	actor AccessContext,
	fileID string,
	comment string,
	contentReader io.Reader,
	maxBytes int64,
) (FileEntry, error) {
	streamLimit, limitExceedErr, preErr := svc.precheckStreamOverwriteLimits(ctx, actor, fileID, maxBytes)
	if preErr != nil {
		return FileEntry{}, preErr
	}
	boundedReader := newQuotaBoundedReader(contentReader, streamLimit, limitExceedErr)
	stored, unpinBlob, writeErr := svc.blobStore.WriteStreamPinned(boundedReader)
	if writeErr != nil {
		return FileEntry{}, classifyStreamOverwriteWriteError(writeErr)
	}
	saveInput := EditorSaveInput{
		CallbackStatus: CALLBACK_STATUS_MUST_SAVE,
		Comment:        strings.TrimSpace(comment),
	}
	saved, replacedSHA, didCoalesce, txErr := svc.executeEditorSaveTx(ctx, actor, fileID, saveInput, stored)
	if txErr != nil {
		svc.saveStreamCrashIfServerError(fileID, stored.BlobKey, txErr)
		unpinBlob()
		svc.collectBlobsSafely(ctx, []string{stored.SHA256Hex})
		return FileEntry{}, txErr
	}
	unpinBlob()
	if replacedSHA != "" && replacedSHA != stored.SHA256Hex {
		svc.collectBlobsSafely(ctx, []string{replacedSHA})
	}
	if didCoalesce && svc.onAutosaveCoalescedFn != nil {
		svc.onAutosaveCoalescedFn(fileID, saved.CurrentVersion)
	}
	return saved, nil
}

func (svc *Service) precheckStreamOverwriteLimits(
	ctx context.Context,
	actor AccessContext,
	fileID string,
	maxBytes int64,
) (int64, error, error) {
	file, err := loadFileByID(ctx, svc.pool, strings.TrimSpace(fileID), actor.UserID)
	if err != nil {
		return 0, nil, err
	}
	if file.RootFolderType == "trash_root" {
		return 0, nil, apperr.NotFound("file not found")
	}
	effActor, _, caps, accErr := svc.resolveFileAccessWithRecentFallback(ctx, file, actor)
	if accErr != nil || (!caps.CanEditExisting && !caps.CanReview && !caps.CanFillForms && !caps.CanComment) {
		return 0, nil, apperr.Forbidden("insufficient permissions to save collaborative changes")
	}
	folder, folderErr := loadFolderByID(ctx, svc.pool, file.FolderID, effActor.UserID)
	if folderErr != nil {
		return 0, nil, folderErr
	}
	quotaLimit, quotaErr, limErr := svc.resolveDirectUploadStreamLimitWithReserved(ctx, svc.pool, folder)
	if limErr != nil {
		return 0, nil, limErr
	}
	effectiveLimit := maxBytes
	exceedErr := error(apperr.PayloadTooLarge("file content exceeds maximum 64MB PUT limit"))
	if effectiveLimit <= 0 || quotaLimit < effectiveLimit {
		effectiveLimit = quotaLimit
		exceedErr = quotaErr
	}
	return effectiveLimit, exceedErr, nil
}

func classifyStreamOverwriteWriteError(writeErr error) error {
	var appErr *apperr.AppError
	if errors.As(writeErr, &appErr) {
		return appErr
	}
	var maxBytesErr *http.MaxBytesError
	if errors.As(writeErr, &maxBytesErr) || strings.Contains(strings.ToLower(writeErr.Error()), "http: request body too large") {
		return apperr.PayloadTooLarge("file content exceeds maximum 64MB PUT limit")
	}
	return apperr.BadRequest("failed to stream file content body")
}

func (svc *Service) saveStreamCrashIfServerError(fileID string, blobKey string, txErr error) {
	var appErr *apperr.AppError
	if !errors.As(txErr, &appErr) || appErr.StatusCode >= http.StatusInternalServerError {
		if _, crashErr := svc.blobStore.SaveCrashSnapshotFromBlob(fileID, blobKey); crashErr != nil {
			return
		}
	}
}
