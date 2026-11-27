package vfs

import (
	"context"
	"errors"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/db"
)

func queryBunchFolderID(ctx context.Context, querier db.Querier, rightNode string) (string, error) {
	var folderID string
	if err := querier.QueryRow(ctx, "SELECT folder_id::text FROM bunch_roots WHERE right_node = $1", rightNode).Scan(&folderID); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return "", apperr.NotFound("system or personal root folder not initialized: " + rightNode)
		}
		return "", apperr.Internal("vfs.queryBunchFolderID scan", err)
	}
	return folderID, nil
}

func loadFolderByID(ctx context.Context, querier db.Querier, folderID string, viewerUserID string) (FolderEntry, error) {
	const sqlText = `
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
FROM folders f WHERE f.id = $1::uuid`
	var folder FolderEntry
	err := querier.QueryRow(ctx, sqlText, folderID, viewerUserID).Scan(
		&folder.ID, &folder.ParentID, &folder.FolderType, &folder.RootFolderType,
		&folder.RootRoomID, &folder.RootRoomType, &folder.OwnerID, &folder.Title, &folder.Description,
		&folder.FoldersCount, &folder.FilesCount, &folder.UsedBytes,
		&folder.IsFavorite, &folder.IsPinned, &folder.LogoColor, &folder.CoverImageURL, &folder.CreatedAt, &folder.UpdatedAt,
	)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return FolderEntry{}, apperr.NotFound("folder not found")
		}
		return FolderEntry{}, apperr.Internal("vfs.loadFolderByID scan", err)
	}
	return folder, nil
}

const MAX_FILE_VERSIONS_LIST = 500

func loadFolderForUpdateInTx(ctx context.Context, tx pgx.Tx, folderID string, viewerUserID string) (FolderEntry, error) {
	var lockedID string
	if err := tx.QueryRow(ctx, "SELECT id::text FROM folders WHERE id = $1::uuid FOR UPDATE", folderID).Scan(&lockedID); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return FolderEntry{}, apperr.NotFound("folder not found")
		}
		return FolderEntry{}, apperr.Internal("vfs.loadFolderForUpdateInTx lock", err)
	}
	return loadFolderByID(ctx, tx, folderID, viewerUserID)
}

func lockAndLoadFileInTx(ctx context.Context, tx pgx.Tx, fileID string, viewerUserID string) (FileEntry, string, error) {
	var lockedID string
	if err := tx.QueryRow(ctx, "SELECT id::text FROM files WHERE id = $1::uuid FOR UPDATE", fileID).Scan(&lockedID); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return FileEntry{}, "", apperr.NotFound("file not found")
		}
		return FileEntry{}, "", apperr.Internal("vfs.lockAndLoadFileInTx lock", err)
	}
	return loadFileWithBlobKey(ctx, tx, fileID, viewerUserID)
}

func loadFileByID(ctx context.Context, querier db.Querier, fileID string, viewerUserID string) (FileEntry, error) {
	entry, _, err := loadFileWithBlobKey(ctx, querier, fileID, viewerUserID)
	return entry, err
}

const loadFileWithBlobSQL = `
SELECT fl.id::text, fl.folder_id::text, fl.root_folder_type, COALESCE(fl.root_room_id::text, ''),
       COALESCE((SELECT rm.folder_type FROM folders rm WHERE rm.id = fl.root_room_id), ''),
       COALESCE(fl.form_template_file_id::text, ''),
       fl.owner_id::text, COALESCE(fl.updated_by::text, ''), fl.title, fl.ext, fl.mime_type, fl.component_kind,
       fl.current_version, fl.version_group, fl.size_bytes, fl.blob_key, fl.blob_sha256,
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
           SELECT t.name FROM tag_links tl JOIN tags t ON t.id = tl.tag_id
           WHERE t.owner_id IS NULL AND t.tag_type = 'locked'
             AND tl.entry_type = 'file' AND tl.entry_id = fl.id
           ORDER BY CASE WHEN t.name = 'system' THEN 0 ELSE 1 END ASC, tl.created_at ASC, t.id ASC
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
FROM files fl WHERE fl.id = $1::uuid`

func loadFileWithBlobKey(ctx context.Context, querier db.Querier, fileID string, viewerUserID string) (FileEntry, string, error) {
	var entry FileEntry
	var blobKey string
	err := querier.QueryRow(ctx, loadFileWithBlobSQL, fileID, viewerUserID).Scan(
		&entry.ID, &entry.FolderID, &entry.RootFolderType, &entry.RootRoomID, &entry.RootRoomType,
		&entry.FormTemplateFileID, &entry.OwnerID, &entry.UpdatedBy, &entry.Title, &entry.Ext, &entry.MimeType, &entry.ComponentKind,
		&entry.CurrentVersion, &entry.VersionGroup, &entry.SizeBytes, &blobKey, &entry.BlobSHA256,
		&entry.IsFavorite, &entry.IsTemplate, &entry.LockedBy, &entry.IsCustomFilter, &entry.IsFormFillingStarted,
		&entry.CreatedAt, &entry.UpdatedAt,
	)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return FileEntry{}, "", apperr.NotFound("file not found")
		}
		return FileEntry{}, "", apperr.Internal("vfs.loadFileWithBlobKey scan", err)
	}
	entry.IsLocked = strings.TrimSpace(entry.LockedBy) != ""
	return entry, blobKey, nil
}

func findFileInFolderByTitle(
	ctx context.Context,
	querier db.Querier,
	folderID string,
	title string,
	viewerUserID string,
) (FileEntry, bool, error) {
	var fileID string
	const sqlText = `SELECT id::text FROM files WHERE folder_id = $1::uuid AND LOWER(title) = LOWER($2) LIMIT 1`
	err := querier.QueryRow(ctx, sqlText, folderID, title).Scan(&fileID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return FileEntry{}, false, nil
		}
		return FileEntry{}, false, apperr.Internal("vfs.findFileInFolderByTitle scan", err)
	}
	loaded, loadErr := loadFileByID(ctx, querier, fileID, viewerUserID)
	if loadErr != nil {
		return FileEntry{}, false, loadErr
	}
	return loaded, true, nil
}

func queryBreadcrumbs(ctx context.Context, querier db.Querier, folderID string) ([]BreadcrumbNode, error) {
	const sqlText = `
SELECT f.id::text, f.title, f.folder_type, ft.level
FROM folder_tree ft
JOIN folders f ON f.id = ft.parent_id
WHERE ft.folder_id = $1::uuid
ORDER BY ft.level DESC`
	rows, err := querier.Query(ctx, sqlText, folderID)
	if err != nil {
		return nil, apperr.Internal("vfs.queryBreadcrumbs query", err)
	}
	defer rows.Close()

	crumbs := make([]BreadcrumbNode, 0)
	for rows.Next() {
		var node BreadcrumbNode
		if err := rows.Scan(&node.ID, &node.Title, &node.FolderType, &node.Level); err != nil {
			return nil, apperr.Internal("vfs.queryBreadcrumbs scan", err)
		}
		crumbs = append(crumbs, node)
	}
	return crumbs, rows.Err()
}

// ListFileVersions 查询文件的全部历史版本与修订组时间轴（支持外链与无密码 recent_by_link 回退访问）。
func (svc *Service) ListFileVersions(ctx context.Context, actor AccessContext, fileID string) ([]FileVersionRecord, error) {
	file, err := loadFileByID(ctx, svc.pool, fileID, actor.UserID)
	if err != nil {
		return nil, err
	}
	_, _, caps, err := svc.resolveFileAccessWithRecentFallback(ctx, file, actor)
	if err != nil || !caps.CanRead {
		var appErr *apperr.AppError
		if err != nil && errors.As(err, &appErr) {
			return nil, err
		}
		return nil, apperr.Forbidden("insufficient permissions to view file versions")
	}
	const sqlText = `
SELECT file_id::text, version, version_group, is_current, size_bytes, blob_sha256, comment, created_by::text, created_at
FROM file_versions WHERE file_id = $1::uuid ORDER BY version DESC LIMIT $2`
	rows, err := svc.pool.Query(ctx, sqlText, fileID, MAX_FILE_VERSIONS_LIST)
	if err != nil {
		return nil, apperr.Internal("vfs.ListFileVersions query", err)
	}
	defer rows.Close()

	versions := make([]FileVersionRecord, 0)
	for rows.Next() {
		var ver FileVersionRecord
		if err := rows.Scan(
			&ver.FileID, &ver.Version, &ver.VersionGroup, &ver.IsCurrent,
			&ver.SizeBytes, &ver.BlobSHA256, &ver.Comment, &ver.CreatedBy, &ver.CreatedAt,
		); err != nil {
			return nil, apperr.Internal("vfs.ListFileVersions scan", err)
		}
		versions = append(versions, ver)
	}
	return versions, rows.Err()
}

// ToggleFavorite 为当前登录用户切换文件或目录的收藏（favorite）标签（校验 entryType、非回收站且具备 CanRead）。
func (svc *Service) ToggleFavorite(ctx context.Context, actor AccessContext, entryType string, entryID string, shouldSet bool) error {
	if !actor.IsAuthenticated || strings.TrimSpace(actor.UserID) == "" {
		return apperr.Unauthorized("authentication required to favorite items")
	}
	cleanType := strings.TrimSpace(entryType)
	if cleanType != "file" && cleanType != "folder" {
		return apperr.BadRequest("entryType must be 'file' or 'folder'")
	}
	return db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		if !shouldSet {
			return detachSystemTagInTx(ctx, tx, actor.UserID, "favorite", cleanType, entryID)
		}
		if err := svc.verifyCanFavoriteEntryInTx(ctx, tx, actor, cleanType, entryID); err != nil {
			return err
		}
		return attachSystemTagInTx(ctx, tx, actor.UserID, "favorite", "favorite", cleanType, entryID, actor.UserID)
	})
}

func (svc *Service) verifyCanFavoriteEntryInTx(ctx context.Context, tx pgx.Tx, actor AccessContext, entryType string, entryID string) error {
	if entryType == "file" {
		file, err := loadFileByID(ctx, tx, entryID, actor.UserID)
		if err != nil {
			return err
		}
		if file.RootFolderType == "trash_root" {
			return apperr.Forbidden("cannot favorite file in trash")
		}
		_, _, caps, accErr := svc.resolveFileAccessWithRecentFallbackUsingQuerier(ctx, tx, file, actor, false)
		if accErr != nil || !caps.CanRead {
			return apperr.Forbidden("insufficient permissions to favorite file")
		}
		return nil
	}
	folder, err := loadFolderByID(ctx, tx, entryID, actor.UserID)
	if err != nil {
		return err
	}
	if folder.RootFolderType == "trash_root" {
		return apperr.Forbidden("cannot favorite folder in trash")
	}
	_, caps, accErr := svc.ResolveFolderAccess(ctx, tx, folder, actor)
	if accErr != nil || !caps.CanRead {
		return apperr.Forbidden("insufficient permissions to favorite folder")
	}
	return nil
}

// TogglePersonalTemplate 为当前登录用户切换文件的个人模板（template）标签（拒绝 guest，开启时要求非回收站且 CanRead && CanDownload）。
func (svc *Service) TogglePersonalTemplate(ctx context.Context, actor AccessContext, fileID string, shouldSet bool) error {
	if !actor.IsAuthenticated || strings.TrimSpace(actor.UserID) == "" {
		return apperr.Unauthorized("authentication required to mark personal templates")
	}
	return db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		if !shouldSet {
			return detachSystemTagInTx(ctx, tx, actor.UserID, "template", "file", fileID)
		}
		if !access.HasPersonalStorage(actor.PortalType) {
			return apperr.Forbidden("guest accounts do not have personal templates")
		}
		file, err := loadFileByID(ctx, tx, fileID, actor.UserID)
		if err != nil {
			return err
		}
		if file.RootFolderType == "trash_root" {
			return apperr.Forbidden("cannot mark trashed file as personal template")
		}
		_, _, caps, accErr := svc.resolveFileAccessWithRecentFallbackUsingQuerier(ctx, tx, file, actor, false)
		if accErr != nil || !caps.CanRead || !caps.CanDownload {
			return apperr.Forbidden("insufficient read or download permissions to mark personal template")
		}
		return attachSystemTagInTx(ctx, tx, actor.UserID, "template", "template", "file", fileID, actor.UserID)
	})
}

// RecordRecentOpen 记录用户直接打开文件（recent）或通过外链打开文件（recent_by_link），支撑 @recent 合并分区。
func (svc *Service) RecordRecentOpen(ctx context.Context, actor AccessContext, fileID string) error {
	if !actor.IsAuthenticated {
		return nil
	}
	tagType := "recent"
	tagName := "direct"
	if strings.TrimSpace(actor.LinkToken) != "" {
		tagType = "recent_by_link"
		tagName = strings.TrimSpace(actor.LinkToken)
	}
	return db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		return attachSystemTagInTx(ctx, tx, actor.UserID, tagType, tagName, "file", fileID, actor.UserID)
	})
}

func attachSystemTagInTx(
	ctx context.Context,
	tx pgx.Tx,
	ownerUserID string,
	tagType string,
	tagName string,
	entryType string,
	entryID string,
	createdByUserID string,
) error {
	if ownerUserID == "" && tagType == "locked" && entryType == "file" && tagName != "system" {
		existingLocker, err := queryFileLockerUserID(ctx, tx, entryID)
		if err != nil {
			return err
		}
		if existingLocker == "system" {
			return apperr.Forbidden("completed VDR compliance form is permanently sealed by system")
		}
	}
	if err := detachSystemTagInTx(ctx, tx, ownerUserID, tagType, entryType, entryID); err != nil {
		return err
	}
	tagID, err := ensureTagDefinitionInTx(ctx, tx, ownerUserID, tagType, tagName)
	if err != nil {
		return err
	}
	const linkSQL = `
INSERT INTO tag_links (tag_id, entry_type, entry_id, created_by, created_at)
VALUES ($1::uuid, $2, $3::uuid, NULLIF($4, '')::uuid, NOW())
ON CONFLICT (tag_id, entry_type, entry_id) DO UPDATE SET created_at = NOW()`
	if _, err := tx.Exec(ctx, linkSQL, tagID, entryType, entryID, createdByUserID); err != nil {
		if isSingleFileLockUniqueConflict(err) {
			return apperr.Conflict("file is already locked by another user")
		}
		return apperr.Internal("vfs.attachSystemTagInTx insert link", err)
	}
	return nil
}

func isSingleFileLockUniqueConflict(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "23505"
}

func ensureTagDefinitionInTx(ctx context.Context, tx pgx.Tx, ownerUserID string, tagType string, tagName string) (string, error) {
	var tagID string
	const findSQL = `
SELECT id::text FROM tags
WHERE (($1 = '' AND owner_id IS NULL) OR owner_id = NULLIF($1, '')::uuid)
  AND tag_type = $2 AND name = $3 LIMIT 1`
	err := tx.QueryRow(ctx, findSQL, ownerUserID, tagType, tagName).Scan(&tagID)
	if err == nil {
		return tagID, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return "", apperr.Internal("vfs.ensureTagDefinitionInTx find", err)
	}
	const createSQL = `INSERT INTO tags (owner_id, name, tag_type) VALUES (NULLIF($1, '')::uuid, $2, $3) RETURNING id::text`
	if err := tx.QueryRow(ctx, createSQL, ownerUserID, tagName, tagType).Scan(&tagID); err != nil {
		return "", apperr.Internal("vfs.ensureTagDefinitionInTx insert", err)
	}
	return tagID, nil
}

func detachSystemTagInTx(ctx context.Context, tx pgx.Tx, ownerUserID string, tagType string, entryType string, entryID string) error {
	const delSQL = `
DELETE FROM tag_links tl USING tags tg
WHERE tl.tag_id = tg.id
  AND (($1 = '' AND tg.owner_id IS NULL) OR tg.owner_id = NULLIF($1, '')::uuid)
  AND tg.tag_type = $2 AND tl.entry_type = $3 AND tl.entry_id = $4::uuid`
	if _, err := tx.Exec(ctx, delSQL, ownerUserID, tagType, entryType, entryID); err != nil {
		return apperr.Internal("vfs.detachSystemTagInTx exec", err)
	}
	return nil
}

func hasSystemTag(ctx context.Context, querier db.Querier, ownerUserID string, tagType string, entryType string, entryID string) (bool, error) {
	var isFound bool
	const sqlText = `
SELECT EXISTS (
    SELECT 1 FROM tag_links tl JOIN tags tg ON tg.id = tl.tag_id
    WHERE (($1 = '' AND tg.owner_id IS NULL) OR tg.owner_id = NULLIF($1, '')::uuid)
      AND tg.tag_type = $2 AND tl.entry_type = $3 AND tl.entry_id = $4::uuid
)`
	if err := querier.QueryRow(ctx, sqlText, ownerUserID, tagType, entryType, entryID).Scan(&isFound); err != nil {
		return false, apperr.Internal("vfs.hasSystemTag scan", err)
	}
	return isFound, nil
}

func querySystemTagNameValue(ctx context.Context, querier db.Querier, ownerUserID string, tagType string, entryType string, entryID string) (string, error) {
	var tagName string
	const sqlText = `
SELECT t.name FROM tag_links tl JOIN tags t ON t.id = tl.tag_id
WHERE (($1 = '' AND t.owner_id IS NULL) OR t.owner_id = NULLIF($1, '')::uuid)
  AND t.tag_type = $2 AND tl.entry_type = $3 AND tl.entry_id = $4::uuid
ORDER BY CASE WHEN t.tag_type = 'locked' AND t.name = 'system' THEN 0 ELSE 1 END ASC,
         tl.created_at ASC, t.id ASC
LIMIT 1`
	err := querier.QueryRow(ctx, sqlText, ownerUserID, tagType, entryType, entryID).Scan(&tagName)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return "", nil
		}
		return "", apperr.Internal("vfs.querySystemTagNameValue scan", err)
	}
	return tagName, nil
}
