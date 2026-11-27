package vfs

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/db"
)

// SubjectGrantDetail 描述目录、房间或文件上已授权成员或部门群组的可视化权限明细。
type SubjectGrantDetail struct {
	ID          string           `json:"id"`
	SubjectType string           `json:"subjectType"`
	SubjectID   string           `json:"subjectId"`
	DisplayName string           `json:"displayName"`
	Account     string           `json:"account"`
	AvatarColor string           `json:"avatarColor"`
	ShareRole   access.ShareRole `json:"shareRole"`
	UpdatedAt   time.Time        `json:"updatedAt"`
}

// RenameFile 重命名文件并校验同目录重名冲突与扩展名变更约束。
func (svc *Service) RenameFile(ctx context.Context, actor AccessContext, fileID string, rawTitle string) (FileEntry, error) {
	cleanName, ext, mimeType, compKind, err := parseAndClassifyFileName(rawTitle)
	if err != nil {
		return FileEntry{}, err
	}
	var updated FileEntry
	txErr := db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		file, err := svc.lockFileAndFolderForRenameInTx(ctx, tx, actor, fileID)
		if err != nil {
			return err
		}
		finalName, finalExt, finalMime, finalKind := preserveExtIfOmitted(rawTitle, file.Ext, cleanName, ext, mimeType, compKind)
		if svc.isFileActivelyCollaborated(fileID) && !strings.EqualFold(finalExt, file.Ext) {
			return apperr.Conflict("cannot change file extension while active collaborative session is open")
		}
		if existing, hasDup, dupErr := findFileInFolderByTitle(ctx, tx, file.FolderID, finalName, actor.UserID); dupErr != nil {
			return dupErr
		} else if hasDup && existing.ID != file.ID {
			return apperr.Conflict("a file with this name already exists in the folder")
		}
		effUpdaterID := resolveActorOrOwnerUUID(actor.UserID, file.OwnerID)
		const sqlText = `UPDATE files SET title = $1, ext = $2, mime_type = $3, component_kind = $4, updated_by = $5::uuid, updated_at = NOW() WHERE id = $6::uuid`
		if _, err := tx.Exec(ctx, sqlText, finalName, finalExt, finalMime, finalKind, effUpdaterID, file.ID); err != nil {
			if isUniqueConstraintViolation(err) {
				return apperr.Conflict("a file with this name already exists in the folder")
			}
			return apperr.Internal("vfs.RenameFile update", err)
		}
		updated, err = loadHydratedFileInTx(ctx, tx, svc, file.ID, actor)
		return err
	})
	return updated, txErr
}

func (svc *Service) lockFileAndFolderForRenameInTx(ctx context.Context, tx pgx.Tx, actor AccessContext, fileID string) (FileEntry, error) {
	var hintFolderID string
	if scanErr := tx.QueryRow(ctx, "SELECT folder_id::text FROM files WHERE id = $1::uuid", fileID).Scan(&hintFolderID); scanErr == nil && hintFolderID != "" {
		if lockErr := acquireFolderNamingLockInTx(ctx, tx, hintFolderID); lockErr != nil {
			return FileEntry{}, lockErr
		}
	}
	file, err := svc.loadEditableUnlockedFileInTx(ctx, tx, actor, fileID)
	if err != nil {
		return FileEntry{}, err
	}
	if file.FolderID != hintFolderID {
		if lockErr := acquireFolderNamingLockInTx(ctx, tx, file.FolderID); lockErr != nil {
			return FileEntry{}, lockErr
		}
	}
	return file, nil
}

func (svc *Service) loadEditableUnlockedFileInTx(ctx context.Context, tx pgx.Tx, actor AccessContext, fileID string) (FileEntry, error) {
	file, _, err := lockAndLoadFileInTx(ctx, tx, fileID, actor.UserID)
	if err != nil {
		return FileEntry{}, err
	}
	if err := acquireRoomLifecycleLockInTx(ctx, tx, file.RootRoomID, false); err != nil {
		return FileEntry{}, err
	}
	_, caps, err := svc.ResolveFileAccess(ctx, tx, file, actor)
	if err != nil || !caps.CanEditExisting {
		return FileEntry{}, apperr.Forbidden("insufficient permissions to rename file")
	}
	if err := verifyNotLockedByOtherInTx(ctx, tx, file.ID, actor.UserID, caps.CanManageRoom); err != nil {
		return FileEntry{}, err
	}
	return file, nil
}

func preserveExtIfOmitted(rawTitle string, oldExt string, cleanName string, ext string, mimeType string, compKind string) (string, string, string, string) {
	trimmed := strings.TrimSpace(filepath.Base(rawTitle))
	if filepath.Ext(trimmed) == "" && oldExt != "" {
		nextTitle := trimmed + oldExt
		nextMime, nextKind := classifyExtension(oldExt)
		return nextTitle, oldExt, nextMime, nextKind
	}
	return cleanName, ext, mimeType, compKind
}

// RenameFolder 重命名普通文件夹或协作房间（拦截系统根分区、归档房间及同级重名冲突）。
func (svc *Service) RenameFolder(ctx context.Context, actor AccessContext, folderID string, rawTitle string) (FolderEntry, error) {
	cleanTitle := strings.TrimSpace(rawTitle)
	if cleanTitle == "" {
		return FolderEntry{}, apperr.BadRequest("folder title must not be empty")
	}
	var updated FolderEntry
	txErr := db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		var hintParentID string
		if scanErr := tx.QueryRow(ctx, "SELECT COALESCE(parent_id::text, '') FROM folders WHERE id = $1::uuid", folderID).Scan(&hintParentID); scanErr == nil && hintParentID != "" {
			if lockErr := acquireFolderNamingLockInTx(ctx, tx, hintParentID); lockErr != nil {
				return lockErr
			}
		}
		folder, err := loadFolderForUpdateInTx(ctx, tx, folderID, actor.UserID)
		if err != nil {
			return err
		}
		if folder.ParentID != "" && folder.ParentID != hintParentID {
			if lockErr := acquireFolderNamingLockInTx(ctx, tx, folder.ParentID); lockErr != nil {
				return lockErr
			}
		}
		targetRoomID := resolveTargetRootRoomID(folder)
		if err := acquireRoomLifecycleLockInTx(ctx, tx, targetRoomID, false); err != nil {
			return err
		}
		if err := svc.validateFolderRenamePermissionInTx(ctx, tx, actor, folder, cleanTitle); err != nil {
			return err
		}
		effUpdaterID := resolveActorOrOwnerUUID(actor.UserID, folder.OwnerID)
		if _, err := tx.Exec(ctx, "UPDATE folders SET title = $1, updated_by = $2::uuid, updated_at = NOW() WHERE id = $3::uuid", cleanTitle, effUpdaterID, folder.ID); err != nil {
			if isUniqueConstraintViolation(err) {
				return apperr.Conflict("a folder with this name already exists in the parent directory")
			}
			return apperr.Internal("vfs.RenameFolder update", err)
		}
		updated, err = loadHydratedFolderInTx(ctx, tx, svc, folder.ID, actor)
		return err
	})
	return updated, txErr
}

func (svc *Service) validateFolderRenamePermissionInTx(
	ctx context.Context,
	tx pgx.Tx,
	actor AccessContext,
	folder FolderEntry,
	cleanTitle string,
) error {
	if folder.ParentID == "" {
		return apperr.Forbidden("system root folders cannot be renamed")
	}
	if folder.RootFolderType == "archive_root" {
		return apperr.Forbidden("archived rooms and folders cannot be renamed")
	}
	_, caps, err := svc.ResolveFolderAccess(ctx, tx, folder, actor)
	if err != nil {
		return apperr.Forbidden("insufficient permissions to rename folder")
	}
	if isRoomFolderType(folder.FolderType) {
		if !caps.CanManageRoom {
			return apperr.Forbidden("only room manager or owner can rename a collaboration room")
		}
		return nil
	}
	if !caps.CanCreateContent && !caps.CanEditExisting && !caps.CanManageRoom {
		return apperr.Forbidden("insufficient permissions to rename folder")
	}
	hasDup, dupErr := hasChildFolderWithTitleInTx(ctx, tx, folder.ParentID, cleanTitle, folder.ID)
	if dupErr != nil {
		return dupErr
	}
	if hasDup {
		return apperr.Conflict("a folder with this name already exists in the parent directory")
	}
	return nil
}

// DuplicateFile 在原目录原地创建文件副本（自动编号 Name (2).ext 并继承配额与级联属性）。
func (svc *Service) DuplicateFile(ctx context.Context, actor AccessContext, fileID string) (FileEntry, error) {
	var created FileEntry
	txErr := db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		srcFile, blobKey, err := svc.loadDuplicableSourceFileInTx(ctx, tx, actor, fileID)
		if err != nil {
			return err
		}
		if err := acquireFolderNamingLockInTx(ctx, tx, srcFile.FolderID); err != nil {
			return err
		}
		if err := verifyAndLockBlobForWriteInTx(ctx, tx, svc.blobStore, srcFile.BlobSHA256); err != nil {
			return err
		}
		folder, err := loadFolderByID(ctx, tx, srcFile.FolderID, actor.UserID)
		if err != nil {
			return err
		}
		if err := verifyWritableTargetFolderInTx(ctx, tx, folder); err != nil {
			return err
		}
		_, caps, err := svc.ResolveFolderAccess(ctx, tx, folder, actor)
		if err != nil || !caps.CanCreateContent {
			return apperr.Forbidden("insufficient permissions to duplicate file in folder")
		}
		created, err = svc.insertDuplicatedFileInFolderInTx(ctx, tx, folder, srcFile, blobKey, actor.UserID)
		return err
	})
	return created, txErr
}

func (svc *Service) insertDuplicatedFileInFolderInTx(
	ctx context.Context,
	tx pgx.Tx,
	folder FolderEntry,
	srcFile FileEntry,
	blobKey string,
	actorUserID string,
) (FileEntry, error) {
	if err := svc.checkStorageQuotaBeforeWriteWithReserved(ctx, tx, folder, srcFile.SizeBytes); err != nil {
		return FileEntry{}, err
	}
	dupTitle, err := allocateDuplicateFileName(ctx, tx, folder.ID, srcFile.Title, srcFile.Ext)
	if err != nil {
		return FileEntry{}, err
	}
	blobRef := buildStoredBlobRef(blobKey, srcFile.BlobSHA256, srcFile.SizeBytes)
	effActorID := resolveActorOrOwnerUUID(actorUserID, folder.OwnerID)
	created, err := svc.insertFreshFileAndFirstVersionInTx(ctx, tx, folder, effActorID, dupTitle, srcFile.Ext, srcFile.MimeType, srcFile.ComponentKind, blobRef)
	if err != nil {
		return FileEntry{}, err
	}
	if err := copyClonedFileAttributesInTx(ctx, tx, srcFile.ID, created.ID, folder.ID, effActorID, false); err != nil {
		return FileEntry{}, err
	}
	return created, nil
}

func (svc *Service) loadDuplicableSourceFileInTx(
	ctx context.Context,
	tx pgx.Tx,
	actor AccessContext,
	fileID string,
) (FileEntry, string, error) {
	srcFile, blobKey, err := loadFileWithBlobKey(ctx, tx, fileID, actor.UserID)
	if err != nil {
		return FileEntry{}, "", err
	}
	if srcFile.RootFolderType == "trash_root" {
		return FileEntry{}, "", apperr.Forbidden("cannot duplicate file inside trash")
	}
	_, srcCaps, accErr := svc.ResolveFileAccess(ctx, tx, srcFile, actor)
	if accErr != nil || !srcCaps.CanRead || !srcCaps.CanDownload {
		return FileEntry{}, "", apperr.Forbidden("insufficient permissions to duplicate source file")
	}
	return srcFile, blobKey, nil
}

// DeleteFolder 执行文件夹双轨删除：个人分区子目录移入回收站并记录 origin；房间子目录直删并安全回收零引用 Blob。
func (svc *Service) DeleteFolder(ctx context.Context, actor AccessContext, folderID string) error {
	var hardDeletedHashes []string
	txErr := db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		hashes, err := svc.deleteFolderLockedInTx(ctx, tx, actor, folderID)
		hardDeletedHashes = hashes
		return err
	})
	if txErr == nil {
		svc.collectBlobsSafely(ctx, hardDeletedHashes)
		svc.notifyReevaluateEntrySessions(ctx, "folder", folderID, "folder_deleted")
	}
	return txErr
}

func (svc *Service) deleteFolderLockedInTx(ctx context.Context, tx pgx.Tx, actor AccessContext, folderID string) ([]string, error) {
	if err := acquireFolderTreeTopologyLockInTx(ctx, tx); err != nil {
		return nil, err
	}
	folder, err := loadFolderForUpdateInTx(ctx, tx, folderID, actor.UserID)
	if err != nil || folder.RootFolderType == "trash_root" {
		return nil, err
	}
	if folder.ParentID == "" || folder.FolderType != "default" {
		return nil, apperr.BadRequest("system roots, virtual rooms, or special system folders must use dedicated lifecycle endpoints")
	}
	if err := acquireRoomLifecycleLockInTx(ctx, tx, folder.RootRoomID, false); err != nil {
		return nil, err
	}
	_, caps, err := svc.ResolveFolderAccess(ctx, tx, folder, actor)
	if err != nil || !canActorDeleteSourceEntry(caps, actor.UserID, folder.OwnerID, folder.RootRoomID, folder.RootFolderType) {
		return nil, apperr.Forbidden("insufficient permissions to delete folder")
	}
	if err := svc.verifySubtreeUnlockedAndIdleInTx(ctx, tx, folder.ID, actor.UserID, folder.RootRoomID != "" && caps.CanManageRoom); err != nil {
		return nil, err
	}
	if folder.RootFolderType == "user_root" {
		return nil, movePersonalFolderToTrashInTx(ctx, tx, folder, resolveActorOrOwnerUUID(actor.UserID, folder.OwnerID))
	}
	var deletedHashes []string
	if collected, colErr := collectSubtreeBlobHashesInTx(ctx, tx, folder.ID); colErr == nil {
		deletedHashes = collected
	}
	if err := purgeSubtreePolymorphicRecordsInTx(ctx, tx, folder.ID, false); err != nil {
		return nil, err
	}
	cmdTag, err := tx.Exec(ctx, "DELETE FROM folders WHERE id = $1::uuid AND root_folder_type <> 'trash_root'", folder.ID)
	if err != nil {
		return nil, apperr.Internal("vfs.DeleteFolder hard delete", err)
	}
	if cmdTag.RowsAffected() != 1 {
		return nil, apperr.NotFound("folder not found")
	}
	return deletedHashes, propagateFolderUsageDelta(ctx, tx, folder.ParentID, 0, -1, -folder.UsedBytes)
}

const querySubtreeFileLocksSQL = `
SELECT fl.id::text, COALESCE((
    SELECT t.name FROM tag_links tl JOIN tags t ON t.id = tl.tag_id
    WHERE t.owner_id IS NULL AND t.tag_type = 'locked'
      AND tl.entry_type = 'file' AND tl.entry_id = fl.id
    ORDER BY CASE WHEN t.name = 'system' THEN 0 ELSE 1 END ASC, tl.created_at ASC, t.id ASC
    LIMIT 1
), '')
FROM files fl
JOIN folder_tree ft ON ft.folder_id = fl.folder_id
WHERE ft.parent_id = $1::uuid`

func (svc *Service) verifySubtreeUnlockedAndIdleInTx(
	ctx context.Context,
	tx pgx.Tx,
	folderID string,
	actorUserID string,
	canManageRoom ...bool,
) error {
	allowOverride := len(canManageRoom) > 0 && canManageRoom[0]
	rows, err := tx.Query(ctx, querySubtreeFileLocksSQL, folderID)
	if err != nil {
		return apperr.Internal("vfs.verifySubtreeUnlockedAndIdleInTx query", err)
	}
	defer rows.Close()
	for rows.Next() {
		var childFileID, lockerID string
		if scanErr := rows.Scan(&childFileID, &lockerID); scanErr != nil {
			return apperr.Internal("vfs.verifySubtreeUnlockedAndIdleInTx scan", scanErr)
		}
		if svc.isFileActivelyCollaborated(childFileID) {
			return apperr.Conflict("cannot modify folder while a descendant file has active collaborative writers")
		}
		cleanLocker := strings.TrimSpace(lockerID)
		if cleanLocker == "system" {
			return apperr.Forbidden("cannot modify folder containing files permanently sealed by system compliance lock")
		}
		if cleanLocker != "" && cleanLocker != actorUserID && !allowOverride {
			return apperr.Conflict("cannot modify folder containing files locked by another user")
		}
	}
	return rows.Err()
}

func movePersonalFolderToTrashInTx(ctx context.Context, tx pgx.Tx, folder FolderEntry, actorUserID string) error {
	trashRootID, err := queryBunchFolderID(ctx, tx, "files/trash/"+folder.OwnerID)
	if err != nil {
		return err
	}
	if err := lockTrashRootFolderInTx(ctx, tx, trashRootID); err != nil {
		return err
	}
	if err := reparentSubfolderTreeInTx(ctx, tx, folder.ID, trashRootID, "trash_root", ""); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, "UPDATE files SET root_folder_type = 'trash_root', root_room_id = NULL, updated_at = NOW() WHERE folder_id IN (SELECT folder_id FROM folder_tree WHERE parent_id = $1::uuid)", folder.ID); err != nil {
		return apperr.Internal("vfs.movePersonalFolderToTrashInTx update files", err)
	}
	if err := propagateFolderUsageDelta(ctx, tx, folder.ParentID, 0, -1, -folder.UsedBytes); err != nil {
		return err
	}
	if err := propagateFolderUsageDelta(ctx, tx, trashRootID, 0, 1, folder.UsedBytes); err != nil {
		return err
	}
	return attachSystemTagInTx(ctx, tx, folder.OwnerID, "origin", folder.ParentID, "folder", folder.ID, actorUserID)
}

// RestoreFolderFromTrash 将个人回收站中的文件夹原位还原（或还原至指定目标目录），返回权威 restoredToFallbackRoot 标记。
func (svc *Service) RestoreFolderFromTrash(ctx context.Context, actor AccessContext, folderID string, explicitTargetID string) (FolderEntry, error) {
	var restored FolderEntry
	var crossedBoundary bool
	txErr := db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		if err := acquireFolderTreeTopologyLockInTx(ctx, tx); err != nil {
			return err
		}
		folder, err := loadFolderForUpdateInTx(ctx, tx, folderID, actor.UserID)
		if err != nil {
			return err
		}
		destFolder, usedFallback, err := svc.validateAndLockFolderRestoreInTx(ctx, tx, actor, folder, explicitTargetID)
		if err != nil {
			return err
		}
		crossedBoundary = hasCrossedSpaceOrOwnerBoundary("", folder.OwnerID, destFolder)
		if err := svc.applyRestoredFolderSubtreeInTx(ctx, tx, folder, destFolder, crossedBoundary); err != nil {
			return err
		}
		restored, err = loadHydratedFolderInTx(ctx, tx, svc, folder.ID, actor)
		if err != nil {
			return err
		}
		restored.RestoredToFallbackRoot = usedFallback
		return nil
	})
	if txErr == nil && crossedBoundary {
		svc.notifyReevaluateEntrySessions(ctx, "folder", restored.ID, "folder_restored_cross_boundary")
	}
	return restored, txErr
}

func (svc *Service) validateAndLockFolderRestoreInTx(
	ctx context.Context,
	tx pgx.Tx,
	actor AccessContext,
	folder FolderEntry,
	explicitTargetID string,
) (FolderEntry, bool, error) {
	if folder.RootFolderType != "trash_root" || folder.OwnerID != actor.UserID {
		return FolderEntry{}, false, apperr.Forbidden("only owner can restore folders from personal trash")
	}
	destID, usedFallback, err := resolveFolderRestoreDestInTx(ctx, tx, folder, explicitTargetID)
	if err != nil {
		return FolderEntry{}, false, err
	}
	destFolder, err := loadFolderByID(ctx, tx, destID, actor.UserID)
	if err != nil {
		return FolderEntry{}, false, err
	}
	if destFolder.RootFolderType == "trash_root" {
		return FolderEntry{}, false, apperr.BadRequest("cannot restore folder into trash")
	}
	if err := verifyWritableTargetFolderInTx(ctx, tx, destFolder); err != nil {
		return FolderEntry{}, false, err
	}
	_, caps, err := svc.ResolveFolderAccess(ctx, tx, destFolder, actor)
	if err != nil || !caps.CanCreateContent {
		return FolderEntry{}, false, apperr.Forbidden("insufficient permissions on target restore folder")
	}
	if err := validateSubfolderAllowedInParent(destFolder); err != nil {
		return FolderEntry{}, false, err
	}
	if err := rejectFolderCycleInTx(ctx, tx, folder.ID, destFolder.ID); err != nil {
		return FolderEntry{}, false, err
	}
	if err := lockTrashRootFolderInTx(ctx, tx, folder.ParentID); err != nil {
		return FolderEntry{}, false, err
	}
	return destFolder, usedFallback, nil
}

func (svc *Service) applyRestoredFolderSubtreeInTx(ctx context.Context, tx pgx.Tx, folder FolderEntry, destFolder FolderEntry, crossedBoundary bool) error {
	if err := acquireFolderNamingLockInTx(ctx, tx, destFolder.ID); err != nil {
		return err
	}
	finalTitle, err := ensureUniqueSubfolderTitleInTx(ctx, tx, destFolder.ID, folder.Title, folder.ID)
	if err != nil {
		return err
	}
	if finalTitle != folder.Title {
		if _, err := tx.Exec(ctx, "UPDATE folders SET title = $1 WHERE id = $2::uuid", finalTitle, folder.ID); err != nil {
			return apperr.Internal("vfs.RestoreFolderFromTrash rename duplicate", err)
		}
	}
	targetRoomID := resolveTargetRootRoomID(destFolder)
	if err := reparentSubfolderTreeWithOwnerInTx(ctx, tx, folder.ID, destFolder.ID, destFolder.RootFolderType, targetRoomID, destFolder.OwnerID); err != nil {
		return err
	}
	if err := propagateFolderUsageDelta(ctx, tx, folder.ParentID, 0, -1, -folder.UsedBytes); err != nil {
		return err
	}
	if err := svc.checkRestoredEntryQuotaInTx(ctx, tx, destFolder, folder.UsedBytes); err != nil {
		return err
	}
	if err := propagateFolderUsageDelta(ctx, tx, destFolder.ID, 0, 1, folder.UsedBytes); err != nil {
		return err
	}
	if crossedBoundary {
		if err := stripCrossBoundarySubtreeGrantsInTx(ctx, tx, folder.ID, targetRoomID); err != nil {
			return err
		}
	} else if err := stripPersonalSubjectGrantsForRoomSubtreeInTx(ctx, tx, folder.ID, targetRoomID); err != nil {
		return err
	}
	effActorID := resolveActorOrOwnerUUID(folder.OwnerID, destFolder.OwnerID)
	if err := syncSubtreeCascadeMetadataAfterMoveInTx(ctx, tx, folder.ID, destFolder.ID, effActorID); err != nil {
		return err
	}
	return detachSystemTagInTx(ctx, tx, folder.OwnerID, "origin", "folder", folder.ID)
}

func resolveFolderRestoreDestInTx(ctx context.Context, tx pgx.Tx, folder FolderEntry, explicitTargetID string) (string, bool, error) {
	if strings.TrimSpace(explicitTargetID) != "" {
		return strings.TrimSpace(explicitTargetID), false, nil
	}
	originID, err := querySystemTagNameValue(ctx, tx, folder.OwnerID, "origin", "folder", folder.ID)
	if err == nil && originID != "" {
		var isValid bool
		if scanErr := tx.QueryRow(ctx, "SELECT EXISTS (SELECT 1 FROM folders WHERE id = $1::uuid AND root_folder_type <> 'trash_root')", originID).Scan(&isValid); scanErr == nil && isValid {
			return originID, false, nil
		}
	}
	fallbackRootID, err := queryBunchFolderID(ctx, tx, "files/my/"+folder.OwnerID)
	if err != nil {
		return "", false, err
	}
	return fallbackRootID, true, nil
}

func reparentSubfolderTreeInTx(ctx context.Context, tx pgx.Tx, folderID string, newParentID string, newRootType string, newRootRoomID string) error {
	var ownerID string
	if err := tx.QueryRow(ctx, "SELECT owner_id::text FROM folders WHERE id = $1::uuid", newParentID).Scan(&ownerID); err != nil {
		return apperr.Internal("vfs.reparentSubfolderTreeInTx query owner", err)
	}
	return reparentSubfolderTreeWithOwnerInTx(ctx, tx, folderID, newParentID, newRootType, newRootRoomID, ownerID)
}

func reparentSubfolderTreeWithOwnerInTx(
	ctx context.Context,
	tx pgx.Tx,
	folderID string,
	newParentID string,
	newRootType string,
	newRootRoomID string,
	newOwnerID string,
) error {
	cmdTag, err := tx.Exec(ctx,
		"UPDATE folders SET parent_id = $1::uuid, root_folder_type = $2, root_room_id = NULLIF($3, '')::uuid, owner_id = $4::uuid, updated_at = NOW() WHERE id = $5::uuid",
		newParentID, newRootType, newRootRoomID, newOwnerID, folderID,
	)
	if err != nil {
		return apperr.Internal("vfs.reparentSubfolderTreeWithOwnerInTx update root", err)
	}
	if cmdTag.RowsAffected() != 1 {
		return apperr.NotFound("folder not found during reparent")
	}
	if _, err := tx.Exec(ctx,
		"UPDATE folders SET root_folder_type = $1, root_room_id = NULLIF($2, '')::uuid, owner_id = $3::uuid WHERE id IN (SELECT folder_id FROM folder_tree WHERE parent_id = $4::uuid)",
		newRootType, newRootRoomID, newOwnerID, folderID,
	); err != nil {
		return apperr.Internal("vfs.reparentSubfolderTreeWithOwnerInTx update subtree", err)
	}
	if _, err := tx.Exec(ctx,
		"UPDATE files SET root_folder_type = $1, root_room_id = NULLIF($2, '')::uuid, owner_id = $3::uuid, updated_at = NOW() WHERE folder_id IN (SELECT folder_id FROM folder_tree WHERE parent_id = $4::uuid)",
		newRootType, newRootRoomID, newOwnerID, folderID,
	); err != nil {
		return apperr.Internal("vfs.reparentSubfolderTreeWithOwnerInTx update files", err)
	}
	const pruneSQL = `DELETE FROM folder_tree WHERE folder_id IN (SELECT folder_id FROM folder_tree WHERE parent_id = $1::uuid) AND parent_id NOT IN (SELECT folder_id FROM folder_tree WHERE parent_id = $1::uuid)`
	if _, err := tx.Exec(ctx, pruneSQL, folderID); err != nil {
		return apperr.Internal("vfs.reparentSubfolderTreeWithOwnerInTx prune", err)
	}
	const attachSQL = `INSERT INTO folder_tree (parent_id, folder_id, level) SELECT anc.parent_id, sub.folder_id, anc.level + sub.level + 1 FROM folder_tree anc CROSS JOIN folder_tree sub WHERE anc.folder_id = $1::uuid AND sub.parent_id = $2::uuid`
	if _, err := tx.Exec(ctx, attachSQL, newParentID, folderID); err != nil {
		return apperr.Internal("vfs.reparentSubfolderTreeWithOwnerInTx attach", err)
	}
	return nil
}

// PurgeTrashEntry 彻底永久删除回收站中的单条文件或文件夹，并安全回收零引用物理 Blob。
func (svc *Service) PurgeTrashEntry(ctx context.Context, actor AccessContext, entryType string, entryID string) error {
	var gcCandidates []string
	txErr := db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		if entryType == "file" {
			hashes, err := purgeTrashFileInTx(ctx, tx, actor.UserID, entryID)
			gcCandidates = hashes
			return err
		}
		if entryType == "folder" {
			hashes, err := purgeTrashFolderInTx(ctx, tx, actor.UserID, entryID)
			gcCandidates = hashes
			return err
		}
		return apperr.BadRequest("entryType must be 'file' or 'folder'")
	})
	if txErr == nil {
		svc.collectBlobsSafely(ctx, gcCandidates)
	}
	return txErr
}

func purgeTrashFileInTx(ctx context.Context, tx pgx.Tx, actorUserID string, entryID string) ([]string, error) {
	file, _, err := lockAndLoadFileInTx(ctx, tx, entryID, actorUserID)
	if err != nil {
		return nil, err
	}
	if file.RootFolderType != "trash_root" || file.OwnerID != actorUserID {
		return nil, apperr.Forbidden("only owner can permanently delete items in personal trash")
	}
	if err := lockTrashRootFolderInTx(ctx, tx, file.FolderID); err != nil {
		return nil, err
	}
	hashes, hashErr := collectFileBlobHashesInTx(ctx, tx, file.ID)
	if hashErr != nil {
		hashes = nil
	}
	totalBytes, err := sumAllVersionBytesForFile(ctx, tx, file.ID)
	if err != nil {
		return nil, err
	}
	if err := purgePolymorphicEntryMetadataAndGrantsInTx(ctx, tx, nil, []string{file.ID}); err != nil {
		return nil, err
	}
	cmdTag, err := tx.Exec(ctx, "DELETE FROM files WHERE id = $1::uuid AND root_folder_type = 'trash_root'", file.ID)
	if err != nil {
		return nil, apperr.Internal("vfs.PurgeTrashEntry delete file", err)
	}
	if cmdTag.RowsAffected() != 1 {
		return nil, apperr.NotFound("trash file not found")
	}
	return hashes, propagateFolderUsageDelta(ctx, tx, file.FolderID, -1, 0, -totalBytes)
}

func purgeTrashFolderInTx(ctx context.Context, tx pgx.Tx, actorUserID string, entryID string) ([]string, error) {
	if err := acquireFolderTreeTopologyLockInTx(ctx, tx); err != nil {
		return nil, err
	}
	folder, err := loadFolderForUpdateInTx(ctx, tx, entryID, actorUserID)
	if err != nil {
		return nil, err
	}
	if folder.RootFolderType != "trash_root" || folder.OwnerID != actorUserID {
		return nil, apperr.Forbidden("only owner can permanently delete folders in personal trash")
	}
	if err := lockTrashRootFolderInTx(ctx, tx, folder.ParentID); err != nil {
		return nil, err
	}
	hashes, hashErr := collectSubtreeBlobHashesInTx(ctx, tx, folder.ID)
	if hashErr != nil {
		hashes = nil
	}
	if err := purgeSubtreePolymorphicRecordsInTx(ctx, tx, folder.ID, false); err != nil {
		return nil, err
	}
	cmdTag, err := tx.Exec(ctx, "DELETE FROM folders WHERE id = $1::uuid AND root_folder_type = 'trash_root'", folder.ID)
	if err != nil {
		return nil, apperr.Internal("vfs.PurgeTrashEntry delete folder", err)
	}
	if cmdTag.RowsAffected() != 1 {
		return nil, apperr.NotFound("trash folder not found")
	}
	return hashes, propagateFolderUsageDelta(ctx, tx, folder.ParentID, 0, -1, -folder.UsedBytes)
}

// RestoreFileVersion 回滚恢复文件至指定历史版本号（拦截在线协同、生成全新递增版本并清理旧协同日志）。
func (svc *Service) RestoreFileVersion(ctx context.Context, actor AccessContext, fileID string, targetVersion int) (FileEntry, error) {
	if targetVersion <= 0 {
		return FileEntry{}, apperr.BadRequest("targetVersion must be positive")
	}
	var updated FileEntry
	txErr := db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		file, err := svc.loadAndVerifyEditableVersionTargetInTx(ctx, tx, actor, fileID, "insufficient permissions to restore file version")
		if err != nil {
			return err
		}
		if svc.isFileActivelyCollaborated(file.ID) {
			return apperr.Conflict("cannot restore file version while active collaborative editing session is open")
		}
		blobKey, shaHex, sizeBytes, err := loadTargetFileVersionBlobInTx(ctx, tx, file.ID, targetVersion)
		if err != nil {
			return err
		}
		if err := verifyAndLockBlobForWriteInTx(ctx, tx, svc.blobStore, shaHex); err != nil {
			return err
		}
		folder, err := loadFolderByID(ctx, tx, file.FolderID, actor.UserID)
		if err != nil {
			return err
		}
		if err := svc.checkStorageQuotaBeforeWriteWithReserved(ctx, tx, folder, sizeBytes); err != nil {
			return err
		}
		comment := fmt.Sprintf("Restored from v%d", targetVersion)
		updated, err = svc.appendCallbackVersionInTx(ctx, tx, file, actor.UserID, EditorSaveInput{
			CallbackStatus: CALLBACK_STATUS_MUST_SAVE,
			Comment:        comment,
		}, blobKey, shaHex, sizeBytes)
		if err != nil {
			return err
		}
		return purgeCollabOpsBeforeVersionInTx(ctx, tx, file.ID, updated.CurrentVersion)
	})
	return updated, txErr
}

func loadTargetFileVersionBlobInTx(ctx context.Context, tx pgx.Tx, fileID string, targetVersion int) (string, string, int64, error) {
	var blobKey, shaHex string
	var sizeBytes int64
	const loadVerSQL = `SELECT blob_key, blob_sha256, size_bytes FROM file_versions WHERE file_id = $1::uuid AND version = $2`
	if err := tx.QueryRow(ctx, loadVerSQL, fileID, targetVersion).Scan(&blobKey, &shaHex, &sizeBytes); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return "", "", 0, apperr.NotFound("target file version not found")
		}
		return "", "", 0, apperr.Internal("vfs.RestoreFileVersion load version", err)
	}
	return blobKey, shaHex, sizeBytes, nil
}

// UpdateFileVersionComment 修改历史版本备注信息，强制校验写权限、他人文件锁与系统永久封存锁，且不刷新文件 updated_at。
func (svc *Service) UpdateFileVersionComment(
	ctx context.Context,
	actor AccessContext,
	fileID string,
	targetVersion int,
	rawComment string,
) (string, error) {
	if targetVersion <= 0 {
		return "", apperr.BadRequest("invalid version number")
	}
	cleanComment := strings.TrimSpace(rawComment)
	err := db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		file, err := svc.loadAndVerifyEditableVersionTargetInTx(ctx, tx, actor, fileID, "insufficient write permission on target file")
		if err != nil {
			return err
		}
		cmdTag, execErr := tx.Exec(ctx,
			"UPDATE file_versions SET comment = $1 WHERE file_id = $2::uuid AND version = $3",
			cleanComment, file.ID, targetVersion,
		)
		if execErr != nil {
			return apperr.Internal("vfs.UpdateFileVersionComment update", execErr)
		}
		if cmdTag.RowsAffected() == 0 {
			return apperr.NotFound("file version not found")
		}
		return nil
	})
	if err != nil {
		return "", err
	}
	return cleanComment, nil
}

// VerifyCallerCanEditUnlockedFile 事务化校验调用者具备目标文件写权限且未被他人锁或系统合规封存锁锁定。
func (svc *Service) VerifyCallerCanEditUnlockedFile(ctx context.Context, actor AccessContext, fileID string) error {
	return db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		_, err := svc.loadAndVerifyEditableVersionTargetInTx(ctx, tx, actor, fileID, "insufficient write permission on target file")
		return err
	})
}

func (svc *Service) loadAndVerifyEditableVersionTargetInTx(
	ctx context.Context,
	tx pgx.Tx,
	actor AccessContext,
	fileID string,
	forbiddenMsg string,
) (FileEntry, error) {
	file, _, err := lockAndLoadFileInTx(ctx, tx, fileID, actor.UserID)
	if err != nil {
		return FileEntry{}, err
	}
	if file.RootFolderType == "trash_root" {
		return FileEntry{}, apperr.NotFound("file not found")
	}
	if err := acquireRoomLifecycleLockInTx(ctx, tx, file.RootRoomID, false); err != nil {
		return FileEntry{}, err
	}
	_, caps, err := svc.ResolveFileAccess(ctx, tx, file, actor)
	if err != nil || !caps.CanEditExisting {
		return FileEntry{}, apperr.Forbidden(forbiddenMsg)
	}
	if err := verifyNotLockedByOtherInTx(ctx, tx, file.ID, actor.UserID, caps.CanManageRoom); err != nil {
		return FileEntry{}, err
	}
	return file, nil
}

// DeleteFileVersion 删除指定的非当前历史版本，保护当前激活版本不被误删，并回收零引用 Blob。
func (svc *Service) DeleteFileVersion(ctx context.Context, actor AccessContext, fileID string, targetVersion int) error {
	if targetVersion <= 0 {
		return apperr.BadRequest("targetVersion must be positive")
	}
	var deletedBlobSHA string
	txErr := db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		file, err := svc.loadAndVerifyEditableVersionTargetInTx(ctx, tx, actor, fileID, "insufficient permissions to delete file version")
		if err != nil {
			return err
		}
		if targetVersion == file.CurrentVersion {
			return apperr.BadRequest("cannot delete the current active version")
		}
		var verBytes int64
		const delSQL = `
DELETE FROM file_versions
WHERE file_id = $1::uuid AND version = $2 AND is_current = FALSE
RETURNING size_bytes, blob_sha256`
		if err := tx.QueryRow(ctx, delSQL, file.ID, targetVersion).Scan(&verBytes, &deletedBlobSHA); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return apperr.NotFound("target file version not found")
			}
			return apperr.Internal("vfs.DeleteFileVersion delete", err)
		}
		return propagateFolderUsageDelta(ctx, tx, file.FolderID, 0, 0, -verBytes)
	})
	if txErr == nil && deletedBlobSHA != "" {
		svc.collectBlobsSafely(ctx, []string{deletedBlobSHA})
	}
	return txErr
}

// ListEntrySubjectGrants 查询条目已授权的全部成员与部门群组 ACL 明细。
func (svc *Service) ListEntrySubjectGrants(ctx context.Context, actor AccessContext, entryType string, entryID string) ([]SubjectGrantDetail, error) {
	if err := svc.verifyCanReadEntry(ctx, actor, entryType, entryID); err != nil {
		return nil, err
	}
	const sqlText = `
SELECT ag.id::text, ag.subject_type, ag.subject_id::text,
       COALESCE(u.display_name, g.name, ag.subject_id::text),
       COALESCE(NULLIF(u.username, ''), u.email, ''),
       COALESCE(u.avatar_color, '#4F46E5'),
       ag.share_role, ag.updated_at
FROM access_grants ag
LEFT JOIN users u ON ag.subject_type = 'user' AND u.id = ag.subject_id
LEFT JOIN groups g ON ag.subject_type = 'group' AND g.id = ag.subject_id
WHERE ag.entry_type = $1 AND ag.entry_id = $2::uuid AND ag.subject_type IN ('user', 'group')
ORDER BY ag.subject_type ASC, ag.updated_at DESC`
	rows, err := svc.pool.Query(ctx, sqlText, entryType, entryID)
	if err != nil {
		return nil, apperr.Internal("vfs.ListEntrySubjectGrants query", err)
	}
	defer rows.Close()
	list := make([]SubjectGrantDetail, 0)
	for rows.Next() {
		var rec SubjectGrantDetail
		var roleStr string
		if err := rows.Scan(&rec.ID, &rec.SubjectType, &rec.SubjectID, &rec.DisplayName, &rec.Account, &rec.AvatarColor, &roleStr, &rec.UpdatedAt); err != nil {
			return nil, apperr.Internal("vfs.ListEntrySubjectGrants scan", err)
		}
		rec.ShareRole = access.ShareRole(roleStr)
		list = append(list, rec)
	}
	return list, rows.Err()
}

func (svc *Service) verifyCanReadEntry(ctx context.Context, actor AccessContext, entryType string, entryID string) error {
	if entryType == "file" {
		file, err := loadFileByID(ctx, svc.pool, entryID, actor.UserID)
		if err != nil {
			return err
		}
		_, caps, err := svc.ResolveFileAccess(ctx, svc.pool, file, actor)
		if err != nil || !caps.CanRead {
			return apperr.Forbidden("insufficient permissions to inspect file access grants")
		}
		return nil
	}
	folder, err := loadFolderByID(ctx, svc.pool, entryID, actor.UserID)
	if err != nil {
		return err
	}
	_, caps, err := svc.ResolveFolderAccess(ctx, svc.pool, folder, actor)
	if err != nil || !caps.CanRead {
		return apperr.Forbidden("insufficient permissions to inspect folder access grants")
	}
	return nil
}
