package vfs

import (
	"archive/zip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"path/filepath"
	"strings"

	"github.com/jackc/pgx/v5"
	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/db"
)

func (runner *AsyncTaskRunner) filterRedundantDescendantIDs(ctx context.Context, rawIDs []string) []string {
	deduped, validUUIDs := deduplicateAndPartitionUUIDs(rawIDs)
	if len(validUUIDs) == 0 {
		return deduped
	}
	batchFolderIDs, err := queryUUIDStringList(ctx, runner.vfsSvc.pool,
		"SELECT id::text FROM folders WHERE id = ANY($1::uuid[])",
		validUUIDs,
	)
	if err != nil || len(batchFolderIDs) == 0 {
		return deduped
	}
	coveredSet := runner.collectCoveredDescendantIDSet(ctx, validUUIDs, batchFolderIDs)
	filtered := make([]string, 0, len(deduped))
	for _, itemID := range deduped {
		if !coveredSet[itemID] {
			filtered = append(filtered, itemID)
		}
	}
	return filtered
}

func deduplicateAndPartitionUUIDs(rawIDs []string) ([]string, []string) {
	deduped := make([]string, 0, len(rawIDs))
	validUUIDs := make([]string, 0, len(rawIDs))
	seen := make(map[string]bool, len(rawIDs))
	for _, rawID := range rawIDs {
		cleanID := strings.TrimSpace(rawID)
		if cleanID == "" || seen[cleanID] {
			continue
		}
		seen[cleanID] = true
		deduped = append(deduped, cleanID)
		if isSyntacticUUID(cleanID) {
			validUUIDs = append(validUUIDs, cleanID)
		}
	}
	return deduped, validUUIDs
}

func (runner *AsyncTaskRunner) collectCoveredDescendantIDSet(
	ctx context.Context,
	candidateIDs []string,
	batchFolderIDs []string,
) map[string]bool {
	covered := make(map[string]bool)
	nestedFolders, err := queryFoldersWithAncestorInSet(ctx, runner.vfsSvc.pool, candidateIDs, batchFolderIDs, true)
	if err == nil {
		for folderID := range nestedFolders {
			covered[folderID] = true
		}
	}
	const nestedFilesSQL = `
SELECT DISTINCT fl.id::text
FROM files fl
JOIN folder_tree ft ON ft.folder_id = fl.folder_id
WHERE fl.id = ANY($1::uuid[])
  AND ft.parent_id = ANY($2::uuid[])`
	nestedFileIDs, fileErr := queryUUIDStringList(ctx, runner.vfsSvc.pool, nestedFilesSQL, candidateIDs, batchFolderIDs)
	if fileErr == nil {
		for _, fileID := range nestedFileIDs {
			covered[fileID] = true
		}
	}
	return covered
}

func (runner *AsyncTaskRunner) moveSingleEntryToFolder(
	ctx context.Context,
	actor AccessContext,
	entryID string,
	targetFolderID string,
	conflictStrategy string,
) error {
	var gcCandidates []string
	var movedKind string
	txErr := db.WithTx(ctx, runner.vfsSvc.pool, func(tx pgx.Tx) error {
		hashes, kind, err := runner.dispatchSingleEntryMoveInTx(ctx, tx, actor, entryID, targetFolderID, conflictStrategy)
		gcCandidates = hashes
		movedKind = kind
		return err
	})
	if txErr == nil {
		runner.vfsSvc.collectBlobsSafely(ctx, gcCandidates)
		runner.notifyMovedEntrySessions(ctx, movedKind, entryID, targetFolderID)
	}
	return txErr
}

func (runner *AsyncTaskRunner) dispatchSingleEntryMoveInTx(
	ctx context.Context,
	tx pgx.Tx,
	actor AccessContext,
	entryID string,
	targetFolderID string,
	conflictStrategy string,
) ([]string, string, error) {
	destFolder, err := runner.loadWritableDestFolderInTx(ctx, tx, actor, targetFolderID)
	if err != nil {
		return nil, "", err
	}
	if srcFile, fileErr := loadFileByID(ctx, tx, entryID, actor.UserID); fileErr == nil {
		hashes, moveErr := runner.moveFileEntryInTx(ctx, tx, actor, srcFile, destFolder, conflictStrategy)
		return hashes, "file", moveErr
	}
	if srcFolder, folderErr := loadFolderByID(ctx, tx, entryID, actor.UserID); folderErr == nil {
		hashes, moveErr := runner.moveFolderEntryInTx(ctx, tx, actor, srcFolder, destFolder, conflictStrategy)
		return hashes, "folder", moveErr
	}
	return nil, "", apperr.NotFound("entry not found: " + entryID)
}

func (runner *AsyncTaskRunner) notifyMovedEntrySessions(ctx context.Context, movedKind string, entryID string, targetFolderID string) {
	if movedKind == "file" {
		runner.vfsSvc.notifyReevaluateEntrySessions(ctx, "file", entryID, "entry_moved")
		runner.vfsSvc.notifyReevaluateEntrySessions(ctx, "folder", targetFolderID, "entry_moved")
		return
	}
	if movedKind == "folder" {
		runner.vfsSvc.notifyReevaluateEntrySessions(ctx, "folder", entryID, "folder_moved")
		runner.vfsSvc.notifyReevaluateEntrySessions(ctx, "folder", targetFolderID, "folder_moved")
	}
}

func (runner *AsyncTaskRunner) loadWritableDestFolderInTx(
	ctx context.Context,
	tx pgx.Tx,
	actor AccessContext,
	targetFolderID string,
) (FolderEntry, error) {
	destFolder, err := loadFolderByID(ctx, tx, targetFolderID, actor.UserID)
	if err != nil {
		return FolderEntry{}, err
	}
	if err := verifyWritableTargetFolderInTx(ctx, tx, destFolder); err != nil {
		return FolderEntry{}, err
	}
	_, destCaps, err := runner.vfsSvc.ResolveFolderAccess(ctx, tx, destFolder, actor)
	if err != nil || !destCaps.CanCreateContent {
		return FolderEntry{}, apperr.Forbidden("insufficient permissions on target folder")
	}
	return destFolder, nil
}

func canActorDeleteSourceEntry(caps access.EntryCapabilities, actorUserID string, ownerID string, rootRoomID string, rootFolderType string) bool {
	if rootFolderType == "archive_root" {
		return false
	}
	if rootRoomID != "" {
		return caps.CanDeleteContent
	}
	return caps.CanDeleteContent || actorUserID == ownerID
}

func (runner *AsyncTaskRunner) moveFileEntryInTx(
	ctx context.Context,
	tx pgx.Tx,
	actor AccessContext,
	file FileEntry,
	destFolder FolderEntry,
	conflictStrategy string,
) ([]string, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	lockedFile, _, err := lockAndLoadFileInTx(ctx, tx, file.ID, actor.UserID)
	if err != nil {
		return nil, err
	}
	if lockedFile.RootFolderType == "trash_root" {
		return nil, apperr.NotFound("source file is in trash")
	}
	_, srcCaps, err := runner.vfsSvc.ResolveFileAccess(ctx, tx, lockedFile, actor)
	if err != nil || !canActorDeleteSourceEntry(srcCaps, actor.UserID, lockedFile.OwnerID, lockedFile.RootRoomID, lockedFile.RootFolderType) {
		return nil, apperr.Forbidden("insufficient permissions on source file")
	}
	if err := verifyNotLockedByOtherInTx(ctx, tx, lockedFile.ID, actor.UserID, srcCaps.CanManageRoom); err != nil {
		return nil, err
	}
	if runner.vfsSvc.isFileActivelyCollaborated(lockedFile.ID) {
		return nil, apperr.Conflict("cannot move file while active collaborative editing session is open")
	}
	if lockedFile.FolderID == destFolder.ID {
		return nil, nil
	}
	if err := rejectActiveFormWorkflowCrossMoveFileInTx(ctx, tx, lockedFile, resolveTargetRootRoomID(destFolder)); err != nil {
		return nil, err
	}
	existing, hasDup, dupErr := findFileInFolderByTitle(ctx, tx, destFolder.ID, lockedFile.Title, actor.UserID)
	if dupErr != nil {
		return nil, dupErr
	}
	if hasDup && existing.ID != lockedFile.ID {
		if conflictStrategy == "skip" {
			return nil, nil
		}
		if conflictStrategy == "overwrite" {
			return runner.moveFileOverwriteExistingInTx(ctx, tx, actor, lockedFile, existing, destFolder)
		}
	}
	return nil, runner.executeFileMoveAndAccountingInTx(ctx, tx, lockedFile, destFolder, actor.UserID)
}

func (runner *AsyncTaskRunner) moveFileOverwriteExistingInTx(
	ctx context.Context,
	tx pgx.Tx,
	actor AccessContext,
	srcFile FileEntry,
	existing FileEntry,
	destFolder FolderEntry,
) ([]string, error) {
	_, existingCaps, accErr := runner.vfsSvc.ResolveFileAccess(ctx, tx, existing, actor)
	if accErr != nil || !existingCaps.CanEditExisting {
		return nil, apperr.Forbidden("insufficient permissions to overwrite target file")
	}
	if runner.vfsSvc.isFileActivelyCollaborated(existing.ID) || runner.vfsSvc.isFileActivelyCollaborated(srcFile.ID) {
		return nil, apperr.Conflict("cannot overwrite file while active collaborative editing session is open")
	}
	if err := verifyNotLockedByOtherInTx(ctx, tx, existing.ID, actor.UserID, existingCaps.CanManageRoom); err != nil {
		return nil, err
	}
	fullSrc, srcBlobKey, err := loadFileWithBlobKey(ctx, tx, srcFile.ID, actor.UserID)
	if err != nil {
		return nil, err
	}
	if err := verifyAndLockBlobForWriteInTx(ctx, tx, runner.vfsSvc.blobStore, fullSrc.BlobSHA256); err != nil {
		return nil, err
	}
	return runner.executeMoveOverwriteSwapInTx(ctx, tx, actor.UserID, fullSrc, srcBlobKey, existing, destFolder)
}

func (runner *AsyncTaskRunner) executeMoveOverwriteSwapInTx(
	ctx context.Context,
	tx pgx.Tx,
	actorUserID string,
	fullSrc FileEntry,
	srcBlobKey string,
	existing FileEntry,
	destFolder FolderEntry,
) ([]string, error) {
	srcHashes, hashErr := collectFileBlobHashesInTx(ctx, tx, fullSrc.ID)
	if hashErr != nil {
		srcHashes = nil
	}
	srcTotalVerBytes, err := sumAllVersionBytesForFile(ctx, tx, fullSrc.ID)
	if err != nil {
		return nil, err
	}
	if err := purgePolymorphicEntryMetadataAndGrantsInTx(ctx, tx, nil, []string{fullSrc.ID}); err != nil {
		return nil, err
	}
	if _, err := tx.Exec(ctx, "DELETE FROM files WHERE id = $1::uuid", fullSrc.ID); err != nil {
		return nil, apperr.Internal("vfs.moveFileOverwriteExistingInTx delete src", err)
	}
	if err := propagateFolderUsageDelta(ctx, tx, fullSrc.FolderID, -1, 0, -srcTotalVerBytes); err != nil {
		return nil, err
	}
	if err := runner.vfsSvc.checkStorageQuotaBeforeWriteWithReserved(ctx, tx, destFolder, fullSrc.SizeBytes); err != nil {
		return nil, err
	}
	blobRef := buildStoredBlobRef(srcBlobKey, fullSrc.BlobSHA256, fullSrc.SizeBytes)
	_, err = runner.vfsSvc.overwriteExistingFileVersionInTx(ctx, tx, existing, actorUserID, blobRef)
	return srcHashes, err
}

const updateMovedSingleFileSQL = `
UPDATE files SET folder_id = $1::uuid, title = $2, root_folder_type = $3,
                 root_room_id = NULLIF($4, '')::uuid, owner_id = $5::uuid, updated_at = NOW()
WHERE id = $6::uuid`

func (runner *AsyncTaskRunner) executeFileMoveAndAccountingInTx(ctx context.Context, tx pgx.Tx, file FileEntry, destFolder FolderEntry, actorUserID string) error {
	crossedBoundary := hasCrossedSpaceOrOwnerBoundary(file.RootRoomID, file.OwnerID, destFolder)
	totalVerBytes, err := sumAllVersionBytesForFile(ctx, tx, file.ID)
	if err != nil {
		return err
	}
	if err := propagateFolderUsageDelta(ctx, tx, file.FolderID, -1, 0, -totalVerBytes); err != nil {
		return err
	}
	if err := runner.vfsSvc.checkRestoredEntryQuotaInTx(ctx, tx, destFolder, totalVerBytes); err != nil {
		return err
	}
	finalTitle := file.Title
	if _, hasDup, dupErr := findFileInFolderByTitle(ctx, tx, destFolder.ID, finalTitle, actorUserID); dupErr == nil && hasDup {
		finalTitle, err = allocateDuplicateFileName(ctx, tx, destFolder.ID, file.Title, file.Ext)
		if err != nil {
			return err
		}
	}
	targetRoomID := resolveTargetRootRoomID(destFolder)
	if _, err := tx.Exec(ctx, updateMovedSingleFileSQL, destFolder.ID, finalTitle, destFolder.RootFolderType, targetRoomID, destFolder.OwnerID, file.ID); err != nil {
		return apperr.Internal("vfs.moveSingleFile update", err)
	}
	if err := propagateFolderUsageDelta(ctx, tx, destFolder.ID, 1, 0, totalVerBytes); err != nil {
		return err
	}
	if crossedBoundary {
		if err := stripCrossBoundaryFileGrantsInTx(ctx, tx, file.ID); err != nil {
			return err
		}
	} else if err := stripPersonalSubjectGrantsForRoomFileInTx(ctx, tx, file.ID, targetRoomID); err != nil {
		return err
	}
	if err := SolidifyCascadeMetadataOnMoveOutInTx(ctx, tx, destFolder.ID, "file", file.ID); err != nil {
		return err
	}
	return inheritCascadeMetadataToEntryInTx(ctx, tx, destFolder.ID, "file", file.ID, resolveActorOrOwnerUUID(actorUserID, destFolder.OwnerID))
}

func (runner *AsyncTaskRunner) moveFolderEntryInTx(
	ctx context.Context,
	tx pgx.Tx,
	actor AccessContext,
	srcFolder FolderEntry,
	destFolder FolderEntry,
	conflictStrategy string,
) ([]string, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if err := acquireFolderTreeTopologyLockInTx(ctx, tx); err != nil {
		return nil, err
	}
	lockedSrc, lockedDest, err := runner.lockAndValidateFolderMoveInTx(ctx, tx, actor, srcFolder.ID, destFolder.ID)
	if err != nil {
		return nil, err
	}
	if err := rejectFolderCycleInTx(ctx, tx, lockedSrc.ID, lockedDest.ID); err != nil {
		return nil, err
	}
	if lockedSrc.ParentID == lockedDest.ID {
		return nil, nil
	}
	if err := rejectActiveFormWorkflowCrossMoveSubtreeInTx(ctx, tx, lockedSrc, resolveTargetRootRoomID(lockedDest)); err != nil {
		return nil, err
	}
	if conflictStrategy == "overwrite" {
		existingSub, hasDup, dupErr := findChildFolderByTitleInTx(ctx, tx, lockedDest.ID, lockedSrc.Title, lockedSrc.ID)
		if dupErr != nil {
			return nil, dupErr
		}
		if hasDup {
			if existingSub.FolderType != "default" {
				return nil, apperr.Conflict("cannot overwrite special system folder: " + existingSub.Title)
			}
			return runner.mergeMoveFolderIntoExistingInTx(ctx, tx, actor, lockedSrc, existingSub)
		}
	}
	return nil, runner.applyFolderMoveAndAccountingInTx(ctx, tx, lockedSrc, lockedDest, conflictStrategy, actor.UserID)
}

func (runner *AsyncTaskRunner) lockAndValidateFolderMoveInTx(
	ctx context.Context,
	tx pgx.Tx,
	actor AccessContext,
	srcFolderID string,
	destFolderID string,
) (FolderEntry, FolderEntry, error) {
	lockedSrc, err := loadFolderForUpdateInTx(ctx, tx, srcFolderID, actor.UserID)
	if err != nil {
		return FolderEntry{}, FolderEntry{}, err
	}
	if lockedSrc.RootFolderType == "trash_root" {
		return FolderEntry{}, FolderEntry{}, apperr.NotFound("source folder is in trash")
	}
	if lockedSrc.ParentID == "" || lockedSrc.FolderType != "default" {
		return FolderEntry{}, FolderEntry{}, apperr.BadRequest("system roots, virtual rooms, or special system folders cannot be moved as subfolders")
	}
	lockedDest, err := runner.loadWritableDestFolderInTx(ctx, tx, actor, destFolderID)
	if err != nil {
		return FolderEntry{}, FolderEntry{}, err
	}
	if err := validateSubfolderAllowedInParent(lockedDest); err != nil {
		return FolderEntry{}, FolderEntry{}, err
	}
	_, srcCaps, err := runner.vfsSvc.ResolveFolderAccess(ctx, tx, lockedSrc, actor)
	if err != nil || !canActorDeleteSourceEntry(srcCaps, actor.UserID, lockedSrc.OwnerID, lockedSrc.RootRoomID, lockedSrc.RootFolderType) {
		return FolderEntry{}, FolderEntry{}, apperr.Forbidden("insufficient permissions on source folder")
	}
	if err := runner.vfsSvc.verifySubtreeUnlockedAndIdleInTx(ctx, tx, lockedSrc.ID, actor.UserID, srcCaps.CanManageRoom); err != nil {
		return FolderEntry{}, FolderEntry{}, err
	}
	return lockedSrc, lockedDest, nil
}

func (runner *AsyncTaskRunner) mergeMoveFolderIntoExistingInTx(
	ctx context.Context,
	tx pgx.Tx,
	actor AccessContext,
	srcFolder FolderEntry,
	existingDest FolderEntry,
) ([]string, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if err := rejectFolderCycleInTx(ctx, tx, srcFolder.ID, existingDest.ID); err != nil {
		return nil, err
	}
	var allHashes []string
	fileIDs, err := queryUUIDStringList(ctx, tx, "SELECT id::text FROM files WHERE folder_id = $1::uuid ORDER BY created_at ASC", srcFolder.ID)
	if err != nil {
		return nil, err
	}
	for _, fileID := range fileIDs {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		childFile, loadErr := loadFileByID(ctx, tx, fileID, actor.UserID)
		if loadErr != nil {
			return nil, loadErr
		}
		hashes, moveErr := runner.moveFileEntryInTx(ctx, tx, actor, childFile, existingDest, "overwrite")
		if moveErr != nil {
			return nil, moveErr
		}
		allHashes = append(allHashes, hashes...)
	}
	subHashes, err := runner.mergeMoveChildSubfoldersInTx(ctx, tx, actor, srcFolder.ID, existingDest)
	if err != nil {
		return nil, err
	}
	allHashes = append(allHashes, subHashes...)
	return allHashes, pruneEmptyMergedSourceFolderInTx(ctx, tx, srcFolder)
}

func (runner *AsyncTaskRunner) mergeMoveChildSubfoldersInTx(
	ctx context.Context,
	tx pgx.Tx,
	actor AccessContext,
	srcFolderID string,
	existingDest FolderEntry,
) ([]string, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	var hashes []string
	subIDs, err := queryUUIDStringList(ctx, tx, "SELECT id::text FROM folders WHERE parent_id = $1::uuid AND folder_type = 'default' ORDER BY created_at ASC", srcFolderID)
	if err != nil {
		return nil, err
	}
	for _, subID := range subIDs {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		childSub, loadErr := loadFolderByID(ctx, tx, subID, actor.UserID)
		if loadErr != nil {
			return nil, loadErr
		}
		subH, moveErr := runner.moveFolderEntryInTx(ctx, tx, actor, childSub, existingDest, "overwrite")
		if moveErr != nil {
			return nil, moveErr
		}
		hashes = append(hashes, subH...)
	}
	return hashes, nil
}

func pruneEmptyMergedSourceFolderInTx(ctx context.Context, tx pgx.Tx, srcFolder FolderEntry) error {
	var remFiles, remFolders int
	const countSQL = `
SELECT
    (SELECT COUNT(*) FROM files WHERE folder_id = $1::uuid),
    (SELECT COUNT(*) FROM folders WHERE parent_id = $1::uuid)`
	if err := tx.QueryRow(ctx, countSQL, srcFolder.ID).Scan(&remFiles, &remFolders); err != nil {
		return apperr.Internal("vfs.pruneEmptyMergedSourceFolderInTx count", err)
	}
	if remFiles > 0 || remFolders > 0 {
		return nil
	}
	if err := purgePolymorphicEntryMetadataAndGrantsInTx(ctx, tx, []string{srcFolder.ID}, nil); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, "DELETE FROM folders WHERE id = $1::uuid", srcFolder.ID); err != nil {
		return apperr.Internal("vfs.pruneEmptyMergedSourceFolderInTx delete", err)
	}
	return propagateFolderUsageDelta(ctx, tx, srcFolder.ParentID, 0, -1, 0)
}

func (runner *AsyncTaskRunner) applyFolderMoveAndAccountingInTx(
	ctx context.Context,
	tx pgx.Tx,
	srcFolder FolderEntry,
	destFolder FolderEntry,
	conflictStrategy string,
	actorUserID string,
) error {
	hasDup, err := hasChildFolderWithTitleInTx(ctx, tx, destFolder.ID, srcFolder.Title, srcFolder.ID)
	if err != nil {
		return err
	}
	if hasDup && conflictStrategy == "skip" {
		return nil
	}
	crossedBoundary := hasCrossedSpaceOrOwnerBoundary(srcFolder.RootRoomID, srcFolder.OwnerID, destFolder)
	finalTitle, err := resolveMovedSubfolderTitleInTx(ctx, tx, destFolder.ID, srcFolder.Title, srcFolder.ID, hasDup)
	if err != nil {
		return err
	}
	if err := propagateFolderUsageDelta(ctx, tx, srcFolder.ParentID, 0, -1, -srcFolder.UsedBytes); err != nil {
		return err
	}
	if err := runner.vfsSvc.checkRestoredEntryQuotaInTx(ctx, tx, destFolder, srcFolder.UsedBytes); err != nil {
		return err
	}
	if finalTitle != srcFolder.Title {
		if _, err := tx.Exec(ctx, "UPDATE folders SET title = $1 WHERE id = $2::uuid", finalTitle, srcFolder.ID); err != nil {
			return apperr.Internal("vfs.applyFolderMoveAndAccountingInTx rename", err)
		}
	}
	return finalizeReparentedFolderSubtreeInTx(ctx, tx, srcFolder.ID, srcFolder.UsedBytes, destFolder, actorUserID, crossedBoundary)
}

func resolveMovedSubfolderTitleInTx(
	ctx context.Context,
	tx pgx.Tx,
	destFolderID string,
	baseTitle string,
	excludeID string,
	hasDup bool,
) (string, error) {
	if !hasDup {
		return baseTitle, nil
	}
	return ensureUniqueSubfolderTitleInTx(ctx, tx, destFolderID, baseTitle, excludeID)
}

func finalizeReparentedFolderSubtreeInTx(
	ctx context.Context,
	tx pgx.Tx,
	folderID string,
	usedBytes int64,
	destFolder FolderEntry,
	actorUserID string,
	crossedBoundary bool,
) error {
	targetRoomID := resolveTargetRootRoomID(destFolder)
	if err := reparentSubfolderTreeWithOwnerInTx(ctx, tx, folderID, destFolder.ID, destFolder.RootFolderType, targetRoomID, destFolder.OwnerID); err != nil {
		return err
	}
	if err := propagateFolderUsageDelta(ctx, tx, destFolder.ID, 0, 1, usedBytes); err != nil {
		return err
	}
	if crossedBoundary {
		if err := stripCrossBoundarySubtreeGrantsInTx(ctx, tx, folderID, targetRoomID); err != nil {
			return err
		}
	} else if err := stripPersonalSubjectGrantsForRoomSubtreeInTx(ctx, tx, folderID, targetRoomID); err != nil {
		return err
	}
	effActorID := resolveActorOrOwnerUUID(actorUserID, destFolder.OwnerID)
	return syncSubtreeCascadeMetadataAfterMoveInTx(ctx, tx, folderID, destFolder.ID, effActorID)
}

func (runner *AsyncTaskRunner) copySingleFileToFolder(
	ctx context.Context,
	actor AccessContext,
	entryID string,
	targetFolderID string,
	conflictStrategy string,
) error {
	return db.WithTx(ctx, runner.vfsSvc.pool, func(tx pgx.Tx) error {
		destFolder, err := runner.loadWritableDestFolderInTx(ctx, tx, actor, targetFolderID)
		if err != nil {
			return err
		}
		if srcFolder, folderErr := loadFolderByID(ctx, tx, entryID, actor.UserID); folderErr == nil {
			return runner.copyFolderTreeToDestInTx(ctx, tx, actor, srcFolder, destFolder, conflictStrategy)
		}
		return runner.copyFileEntryToDestInTx(ctx, tx, actor, entryID, destFolder, conflictStrategy)
	})
}

func (runner *AsyncTaskRunner) copyFileEntryToDestInTx(
	ctx context.Context,
	tx pgx.Tx,
	actor AccessContext,
	fileID string,
	destFolder FolderEntry,
	conflictStrategy string,
) error {
	srcFile, blobKey, err := loadFileWithBlobKey(ctx, tx, fileID, actor.UserID)
	if err != nil {
		return err
	}
	_, srcCaps, err := runner.vfsSvc.ResolveFileAccess(ctx, tx, srcFile, actor)
	if err != nil || !srcCaps.CanRead || !srcCaps.CanDownload {
		return apperr.Forbidden("insufficient permissions to copy source file")
	}
	handled, err := runner.tryHandleCopyDuplicateConflictInTx(ctx, tx, actor, destFolder, srcFile, blobKey, conflictStrategy)
	if err != nil || handled {
		return err
	}
	return runner.insertCopiedFileWithVersionInTx(ctx, tx, actor, destFolder, srcFile, blobKey)
}

func (runner *AsyncTaskRunner) insertCopiedFileWithVersionInTx(
	ctx context.Context,
	tx pgx.Tx,
	actor AccessContext,
	destFolder FolderEntry,
	srcFile FileEntry,
	blobKey string,
) error {
	if err := verifyAndLockBlobForWriteInTx(ctx, tx, runner.vfsSvc.blobStore, srcFile.BlobSHA256); err != nil {
		return err
	}
	if err := runner.vfsSvc.checkStorageQuotaBeforeWriteWithReserved(ctx, tx, destFolder, srcFile.SizeBytes); err != nil {
		return err
	}
	finalTitle := srcFile.Title
	if _, hasDup, dupErr := findFileInFolderByTitle(ctx, tx, destFolder.ID, srcFile.Title, actor.UserID); dupErr != nil {
		return dupErr
	} else if hasDup {
		allocatedTitle, allocErr := allocateDuplicateFileName(ctx, tx, destFolder.ID, srcFile.Title, srcFile.Ext)
		if allocErr != nil {
			return allocErr
		}
		finalTitle = allocatedTitle
	}
	effActorID := resolveActorOrOwnerUUID(actor.UserID, destFolder.OwnerID)
	blobRef := buildStoredBlobRef(blobKey, srcFile.BlobSHA256, srcFile.SizeBytes)
	created, err := runner.vfsSvc.insertFreshFileAndFirstVersionInTx(ctx, tx, destFolder, effActorID, finalTitle, srcFile.Ext, srcFile.MimeType, srcFile.ComponentKind, blobRef)
	if err != nil {
		return err
	}
	includeOrder := srcFile.FolderID != destFolder.ID
	return copyClonedFileAttributesInTx(ctx, tx, srcFile.ID, created.ID, destFolder.ID, effActorID, includeOrder)
}

func (runner *AsyncTaskRunner) tryHandleCopyDuplicateConflictInTx(
	ctx context.Context,
	tx pgx.Tx,
	actor AccessContext,
	destFolder FolderEntry,
	srcFile FileEntry,
	blobKey string,
	conflictStrategy string,
) (bool, error) {
	existing, hasDup, dupErr := findFileInFolderByTitle(ctx, tx, destFolder.ID, srcFile.Title, actor.UserID)
	if dupErr != nil || !hasDup {
		return false, dupErr
	}
	if conflictStrategy == "skip" {
		return true, nil
	}
	if conflictStrategy != "overwrite" || existing.ID == srcFile.ID {
		return false, nil
	}
	return true, runner.overwriteCopyExistingFileInTx(ctx, tx, actor, destFolder, srcFile, existing, blobKey)
}

func (runner *AsyncTaskRunner) overwriteCopyExistingFileInTx(
	ctx context.Context,
	tx pgx.Tx,
	actor AccessContext,
	destFolder FolderEntry,
	srcFile FileEntry,
	existing FileEntry,
	blobKey string,
) error {
	_, existingCaps, accErr := runner.vfsSvc.ResolveFileAccess(ctx, tx, existing, actor)
	if accErr != nil || !existingCaps.CanEditExisting {
		return apperr.Forbidden("insufficient permissions to overwrite target file")
	}
	if runner.vfsSvc.isFileActivelyCollaborated(existing.ID) {
		return apperr.Conflict("cannot overwrite file while active collaborative editing session is open")
	}
	if err := verifyNotLockedByOtherInTx(ctx, tx, existing.ID, actor.UserID, existingCaps.CanManageRoom); err != nil {
		return err
	}
	if err := verifyAndLockBlobForWriteInTx(ctx, tx, runner.vfsSvc.blobStore, srcFile.BlobSHA256); err != nil {
		return err
	}
	if err := runner.vfsSvc.checkStorageQuotaBeforeWriteWithReserved(ctx, tx, destFolder, srcFile.SizeBytes); err != nil {
		return err
	}
	blobRef := buildStoredBlobRef(blobKey, srcFile.BlobSHA256, srcFile.SizeBytes)
	if _, err := runner.vfsSvc.overwriteExistingFileVersionInTx(ctx, tx, existing, actor.UserID, blobRef); err != nil {
		return err
	}
	effActorID := resolveActorOrOwnerUUID(actor.UserID, destFolder.OwnerID)
	return copyClonedFileAttributesInTx(ctx, tx, srcFile.ID, existing.ID, destFolder.ID, effActorID, true)
}

func (runner *AsyncTaskRunner) copyFolderTreeToDestInTx(
	ctx context.Context,
	tx pgx.Tx,
	actor AccessContext,
	srcFolder FolderEntry,
	destFolder FolderEntry,
	conflictStrategy string,
) error {
	if err := runner.verifyCanCopyFolderToDestInTx(ctx, tx, actor, srcFolder, destFolder); err != nil {
		return err
	}
	existingSub, hasDup, err := findChildFolderByTitleInTx(ctx, tx, destFolder.ID, srcFolder.Title, "")
	if err != nil {
		return err
	}
	if hasDup && conflictStrategy == "skip" {
		return nil
	}
	effActorID := resolveActorOrOwnerUUID(actor.UserID, destFolder.OwnerID)
	if hasDup && conflictStrategy == "overwrite" {
		if existingSub.FolderType != "default" {
			return apperr.Conflict("cannot overwrite special system folder: " + existingSub.Title)
		}
		if err := rejectFolderCycleInTx(ctx, tx, srcFolder.ID, existingSub.ID); err != nil {
			return err
		}
		if err := copyClonedFolderMetadataAndOrderInTx(ctx, tx, srcFolder.ID, existingSub.ID, destFolder.ID, effActorID); err != nil {
			return err
		}
		return runner.copyFolderContentsFilteredInTx(ctx, tx, actor, srcFolder.ID, existingSub, "overwrite")
	}
	finalTitle, err := ensureUniqueSubfolderTitleInTx(ctx, tx, destFolder.ID, srcFolder.Title, "")
	if err != nil {
		return err
	}
	createdSub, err := insertSubfolderAndClosureInTx(ctx, tx, destFolder, finalTitle, srcFolder.Description, effActorID)
	if err != nil {
		return err
	}
	if err := copyClonedFolderMetadataAndOrderInTx(ctx, tx, srcFolder.ID, createdSub.ID, destFolder.ID, effActorID); err != nil {
		return err
	}
	return runner.copyFolderContentsFilteredInTx(ctx, tx, actor, srcFolder.ID, createdSub, conflictStrategy)
}

func (runner *AsyncTaskRunner) verifyCanCopyFolderToDestInTx(
	ctx context.Context,
	tx pgx.Tx,
	actor AccessContext,
	srcFolder FolderEntry,
	destFolder FolderEntry,
) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	role, srcCaps, err := runner.vfsSvc.ResolveFolderAccess(ctx, tx, srcFolder, actor)
	if err != nil || role == access.ROLE_NONE || role == access.ROLE_RESTRICT || !srcCaps.CanRead || !srcCaps.CanDownload {
		return apperr.Forbidden("insufficient permissions to copy source folder")
	}
	if srcFolder.ParentID == "" || srcFolder.FolderType != "default" {
		return apperr.Forbidden("special system folders or virtual rooms cannot be copied directly as ordinary folders")
	}
	if err := validateSubfolderAllowedInParent(destFolder); err != nil {
		return err
	}
	return rejectFolderCycleInTx(ctx, tx, srcFolder.ID, destFolder.ID)
}

func (runner *AsyncTaskRunner) copyFolderContentsFilteredInTx(
	ctx context.Context,
	tx pgx.Tx,
	actor AccessContext,
	srcFolderID string,
	destFolder FolderEntry,
	conflictStrategy string,
) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	fileIDs, err := queryUUIDStringList(ctx, tx, "SELECT id::text FROM files WHERE folder_id = $1::uuid ORDER BY created_at ASC", srcFolderID)
	if err != nil {
		return err
	}
	for _, fileID := range fileIDs {
		if err := ctx.Err(); err != nil {
			return err
		}
		srcFile, _, loadErr := loadFileWithBlobKey(ctx, tx, fileID, actor.UserID)
		if loadErr != nil {
			continue
		}
		role, caps, accErr := runner.vfsSvc.ResolveFileAccess(ctx, tx, srcFile, actor)
		if accErr != nil || role == access.ROLE_RESTRICT || !caps.CanRead || !caps.CanDownload {
			continue
		}
		if copyErr := runner.copyFileEntryToDestInTx(ctx, tx, actor, fileID, destFolder, conflictStrategy); copyErr != nil {
			return copyErr
		}
	}
	return runner.copyAllowedChildFoldersInTx(ctx, tx, actor, srcFolderID, destFolder, conflictStrategy)
}

func (runner *AsyncTaskRunner) copyAllowedChildFoldersInTx(
	ctx context.Context,
	tx pgx.Tx,
	actor AccessContext,
	srcFolderID string,
	destFolder FolderEntry,
	conflictStrategy string,
) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	const subSQL = `
SELECT id::text FROM folders
WHERE parent_id = $1::uuid AND folder_type = 'default'
ORDER BY created_at ASC`
	subIDs, err := queryUUIDStringList(ctx, tx, subSQL, srcFolderID)
	if err != nil {
		return err
	}
	for _, subID := range subIDs {
		if err := ctx.Err(); err != nil {
			return err
		}
		srcSub, loadErr := loadFolderByID(ctx, tx, subID, actor.UserID)
		if loadErr != nil {
			continue
		}
		role, caps, accErr := runner.vfsSvc.ResolveFolderAccess(ctx, tx, srcSub, actor)
		if accErr != nil || role == access.ROLE_RESTRICT || !caps.CanRead || !caps.CanDownload {
			continue
		}
		if copyErr := runner.copyFolderTreeToDestInTx(ctx, tx, actor, srcSub, destFolder, conflictStrategy); copyErr != nil {
			return copyErr
		}
	}
	return nil
}

func findChildFolderByTitleInTx(ctx context.Context, tx pgx.Tx, parentID string, title string, excludeID string) (FolderEntry, bool, error) {
	var matchedID string
	const sqlText = `
SELECT id::text FROM folders
WHERE parent_id = $1::uuid AND LOWER(title) = LOWER($2)
  AND ($3 = '' OR id <> $3::uuid)
LIMIT 1`
	err := tx.QueryRow(ctx, sqlText, parentID, title, excludeID).Scan(&matchedID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return FolderEntry{}, false, nil
		}
		return FolderEntry{}, false, apperr.Internal("vfs.findChildFolderByTitleInTx scan", err)
	}
	loaded, loadErr := loadFolderByID(ctx, tx, matchedID, "")
	if loadErr != nil {
		return FolderEntry{}, false, loadErr
	}
	return loaded, true, nil
}

func (runner *AsyncTaskRunner) runEmptyTrash(ctx context.Context, actor AccessContext) error {
	liveActor, authErr := runner.revalidateOperationActor(ctx, actor, "empty_trash")
	if authErr != nil {
		return authErr
	}
	var gcCandidates []string
	txErr := db.WithTx(ctx, runner.vfsSvc.pool, func(tx pgx.Tx) error {
		trashRootID, err := queryBunchFolderID(ctx, tx, "files/trash/"+liveActor.UserID)
		if err != nil {
			return err
		}
		if err := acquireFolderTreeTopologyLockInTx(ctx, tx); err != nil {
			return err
		}
		hashes, err := purgeSinglePersonalRootInTx(ctx, tx, trashRootID)
		if err != nil {
			return err
		}
		gcCandidates = hashes
		return nil
	})
	if txErr == nil {
		runner.vfsSvc.collectBlobsSafely(ctx, gcCandidates)
	}
	return txErr
}

func (runner *AsyncTaskRunner) appendEntryToZip(
	ctx context.Context,
	zipWriter *zip.Writer,
	actor AccessContext,
	entryID string,
	prefix string,
	usedPaths map[string]bool,
	writtenBytes *int64,
) error {
	if _, err := loadFileByID(ctx, runner.vfsSvc.pool, entryID, actor.UserID); err == nil {
		return runner.appendSingleFileToZip(ctx, zipWriter, actor, entryID, prefix, usedPaths, writtenBytes)
	}
	folder, err := loadFolderByID(ctx, runner.vfsSvc.pool, entryID, actor.UserID)
	if err != nil {
		return apperr.NotFound("archive source entry not found: " + entryID)
	}
	return runner.appendFolderTreeToZip(ctx, zipWriter, actor, folder, prefix, usedPaths, writtenBytes)
}

func (runner *AsyncTaskRunner) appendSingleFileToZip(
	ctx context.Context,
	zipWriter *zip.Writer,
	actor AccessContext,
	fileID string,
	prefix string,
	usedPaths map[string]bool,
	writtenBytes *int64,
) error {
	meta, handle, err := runner.vfsSvc.OpenFileForDownload(ctx, actor, fileID)
	if err != nil {
		return err
	}
	defer func() {
		if closeErr := handle.Close(); closeErr != nil {
			slog.Warn("close zip source file failed", "err", closeErr)
		}
	}()
	remaining := MAX_ARCHIVE_SOURCE_BYTES - *writtenBytes
	if remaining < 0 || meta.SizeBytes > remaining {
		return apperr.Forbidden("archive source files exceed maximum 2GB bundle limit")
	}
	rawRelPath := sanitizeZipSegment(meta.Title)
	if prefix != "" {
		rawRelPath = prefix + "/" + rawRelPath
	}
	zipEntryPath := allocateUniqueZipPath(rawRelPath, usedPaths)
	entryWriter, err := zipWriter.CreateHeader(&zip.FileHeader{
		Name:     zipEntryPath,
		Method:   ResolveZipCompressionMethod(meta.Title),
		Modified: meta.UpdatedAt.UTC(),
	})
	if err != nil {
		return err
	}
	copied, copyErr := io.Copy(entryWriter, io.LimitReader(handle, remaining+1))
	*writtenBytes += copied
	if copyErr != nil {
		return copyErr
	}
	if copied > remaining || *writtenBytes > MAX_ARCHIVE_SOURCE_BYTES {
		return apperr.Forbidden("archive source files exceed maximum 2GB bundle limit")
	}
	return nil
}

func (runner *AsyncTaskRunner) appendFolderTreeToZip(
	ctx context.Context,
	zipWriter *zip.Writer,
	actor AccessContext,
	folder FolderEntry,
	prefix string,
	usedPaths map[string]bool,
	writtenBytes *int64,
) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if *writtenBytes > MAX_ARCHIVE_SOURCE_BYTES {
		return apperr.Forbidden("archive source files exceed maximum 2GB bundle limit")
	}
	_, caps, err := runner.vfsSvc.ResolveFolderAccess(ctx, runner.vfsSvc.pool, folder, actor)
	if err != nil || !caps.CanRead || !caps.CanDownload {
		return apperr.Forbidden("insufficient permissions to download folder: " + folder.Title)
	}
	rawFolderPath := sanitizeZipSegment(folder.Title)
	if prefix != "" {
		rawFolderPath = prefix + "/" + rawFolderPath
	}
	folderPath := allocateUniqueZipDirPath(rawFolderPath, usedPaths)
	return runner.appendFolderChildrenToZip(ctx, zipWriter, actor, folder.ID, folderPath, usedPaths, writtenBytes)
}

func (runner *AsyncTaskRunner) appendFolderChildrenToZip(
	ctx context.Context,
	zipWriter *zip.Writer,
	actor AccessContext,
	folderID string,
	folderPath string,
	usedPaths map[string]bool,
	writtenBytes *int64,
) error {
	childFiles, err := runner.vfsSvc.loadReadableChildFiles(ctx, runner.vfsSvc.pool, folderID, actor)
	if err != nil {
		return err
	}
	for _, childFile := range childFiles {
		liveActor, authErr := runner.revalidateOperationActor(ctx, actor, "archive_zip")
		if authErr != nil {
			return authErr
		}
		if !childFile.Capabilities.CanDownload {
			continue
		}
		if err := runner.appendSingleFileToZip(ctx, zipWriter, liveActor, childFile.ID, folderPath, usedPaths, writtenBytes); err != nil {
			return err
		}
	}
	childFolders, err := runner.vfsSvc.loadReadableChildFolders(ctx, runner.vfsSvc.pool, folderID, actor)
	if err != nil {
		return err
	}
	for _, childSub := range childFolders {
		liveActor, authErr := runner.revalidateOperationActor(ctx, actor, "archive_zip")
		if authErr != nil {
			return authErr
		}
		if err := runner.appendFolderTreeToZip(ctx, zipWriter, liveActor, childSub, folderPath, usedPaths, writtenBytes); err != nil {
			return err
		}
	}
	return nil
}

const checkFolderOriginTrashedChildSQL = `
SELECT EXISTS (
    SELECT 1 FROM tag_links tl
    JOIN tags tg ON tg.id = tl.tag_id
    LEFT JOIN files fl ON tl.entry_type = 'file' AND fl.id = tl.entry_id
    LEFT JOIN folders fd ON tl.entry_type = 'folder' AND fd.id = tl.entry_id
    WHERE tg.tag_type = 'origin'
      AND tg.name = $1
      AND (fl.root_folder_type = 'trash_root' OR fd.root_folder_type = 'trash_root')
)`

// VerifyBulkArchiveDownloadAccess 在下载已打包 ZIP 归档前，递归校验调用者对源条目及全部子目录/子文件仍具备未进回收站且 CanRead && CanDownload 权限。
func (svc *Service) VerifyBulkArchiveDownloadAccess(ctx context.Context, actor AccessContext, payloadRaw []byte) error {
	var input SubmitBulkOpInput
	if err := json.Unmarshal(payloadRaw, &input); err != nil || len(input.FileIDs) == 0 {
		return apperr.Forbidden("archive operation source entries cannot be verified")
	}
	checkedCount := 0
	for _, rawID := range input.FileIDs {
		cleanID := strings.TrimSpace(rawID)
		if cleanID == "" {
			continue
		}
		if err := svc.verifySingleArchiveSourceAccess(ctx, actor, cleanID); err != nil {
			return err
		}
		checkedCount++
	}
	if checkedCount == 0 {
		return apperr.Forbidden("archive operation has no valid source entries")
	}
	return nil
}

func (svc *Service) verifySingleArchiveSourceAccess(ctx context.Context, actor AccessContext, entryID string) error {
	if file, err := loadFileByID(ctx, svc.pool, entryID, actor.UserID); err == nil {
		return svc.verifyArchiveFileItemAccess(ctx, actor, file)
	}
	folder, err := loadFolderByID(ctx, svc.pool, entryID, actor.UserID)
	if err != nil || folder.RootFolderType == "trash_root" {
		return apperr.Forbidden("source entry no longer exists or is in trash")
	}
	return svc.verifyArchiveFolderSubtreeAccess(ctx, actor, folder)
}

func (svc *Service) verifyArchiveFileItemAccess(ctx context.Context, actor AccessContext, file FileEntry) error {
	if file.RootFolderType == "trash_root" {
		return apperr.Forbidden("source file has been moved to trash")
	}
	_, role, caps, accErr := svc.resolveFileAccessWithRecentFallback(ctx, file, actor)
	if accErr != nil || role == access.ROLE_RESTRICT || !caps.CanRead || !caps.CanDownload {
		return apperr.Forbidden("download permission on source file has been revoked or restricted")
	}
	return nil
}

func (svc *Service) verifyArchiveFolderSubtreeAccess(ctx context.Context, actor AccessContext, folder FolderEntry) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if folder.RootFolderType == "trash_root" {
		return apperr.Forbidden("source folder has been moved to trash")
	}
	role, caps, accErr := svc.ResolveFolderAccess(ctx, svc.pool, folder, actor)
	if accErr != nil || role == access.ROLE_RESTRICT || !caps.CanRead || !caps.CanDownload {
		return apperr.Forbidden("download permission on folder has been revoked or restricted")
	}
	var hasTrashedChild bool
	if scanErr := svc.pool.QueryRow(ctx, checkFolderOriginTrashedChildSQL, folder.ID).Scan(&hasTrashedChild); scanErr == nil && hasTrashedChild {
		return apperr.Forbidden("an entry from archived folder has been moved to trash")
	}
	if err := svc.verifyArchiveDirectFilesInFolder(ctx, actor, folder.ID); err != nil {
		return err
	}
	return svc.verifyArchiveDirectSubfolders(ctx, actor, folder.ID, caps.CanManageRoom)
}

func (svc *Service) verifyArchiveDirectFilesInFolder(ctx context.Context, actor AccessContext, folderID string) error {
	fileIDs, err := queryUUIDStringList(ctx, svc.pool, "SELECT id::text FROM files WHERE folder_id = $1::uuid", folderID)
	if err != nil {
		return err
	}
	for _, fileID := range fileIDs {
		childFile, loadErr := loadFileByID(ctx, svc.pool, fileID, actor.UserID)
		if loadErr != nil {
			return apperr.Forbidden("archived child file is no longer accessible")
		}
		if err := svc.verifyArchiveFileItemAccess(ctx, actor, childFile); err != nil {
			return err
		}
	}
	return nil
}

func (svc *Service) verifyArchiveDirectSubfolders(ctx context.Context, actor AccessContext, parentID string, parentCanManageRoom bool) error {
	subIDs, err := queryUUIDStringList(ctx, svc.pool, "SELECT id::text FROM folders WHERE parent_id = $1::uuid", parentID)
	if err != nil {
		return err
	}
	for _, subID := range subIDs {
		childSub, loadErr := loadFolderByID(ctx, svc.pool, subID, actor.UserID)
		if loadErr != nil {
			return apperr.Forbidden("archived child folder is no longer accessible")
		}
		isRestrictedWorkflowFolder := childSub.FolderType == "in_process_form_folder" ||
			childSub.FolderType == "form_done_folder" ||
			childSub.FolderType == "ai_hidden"
		if isRestrictedWorkflowFolder && !parentCanManageRoom {
			continue
		}
		if err := svc.verifyArchiveFolderSubtreeAccess(ctx, actor, childSub); err != nil {
			return err
		}
	}
	return nil
}

func sanitizeZipSegment(rawTitle string) string {
	cleaned := strings.TrimSpace(strings.NewReplacer("/", "_", "\\", "_").Replace(rawTitle))
	if cleaned == "" || cleaned == "." || cleaned == ".." {
		return "item"
	}
	return cleaned
}

func allocateUniqueZipDirPath(rawDirPath string, usedPaths map[string]bool) string {
	return allocateUniqueZipEntryName(rawDirPath, "", rawDirPath, usedPaths)
}

func allocateUniqueZipPath(rawPath string, usedPaths map[string]bool) string {
	baseName := filepath.Base(rawPath)
	ext := filepath.Ext(baseName)
	if ext == baseName {
		ext = ""
	}
	stem := strings.TrimSuffix(rawPath, ext)
	return allocateUniqueZipEntryName(stem, ext, rawPath, usedPaths)
}

func allocateUniqueZipEntryName(stem string, ext string, rawPath string, usedPaths map[string]bool) string {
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
	if candidate1001 := strings.ToLower(fmt.Sprintf("%s (1001)%s", stem, ext)); usedPaths[candidate1001] && len(usedPaths)+2 > startSeq {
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

func rejectFolderCycleInTx(ctx context.Context, tx pgx.Tx, srcFolderID string, destFolderID string) error {
	var isCycle bool
	const sqlText = `SELECT EXISTS (SELECT 1 FROM folder_tree WHERE parent_id = $1::uuid AND folder_id = $2::uuid)`
	if err := tx.QueryRow(ctx, sqlText, srcFolderID, destFolderID).Scan(&isCycle); err != nil {
		return apperr.Internal("vfs.rejectFolderCycleInTx check", err)
	}
	if isCycle {
		return apperr.BadRequest("cannot move or copy folder into itself or its descendant directory")
	}
	return nil
}

func hasChildFolderWithTitleInTx(ctx context.Context, tx pgx.Tx, parentID string, title string, excludeID string) (bool, error) {
	var exists bool
	const sqlText = `
SELECT EXISTS (
    SELECT 1 FROM folders
    WHERE parent_id = $1::uuid AND LOWER(title) = LOWER($2)
      AND ($3 = '' OR id <> $3::uuid)
)`
	if err := tx.QueryRow(ctx, sqlText, parentID, title, excludeID).Scan(&exists); err != nil {
		return false, apperr.Internal("vfs.hasChildFolderWithTitleInTx check", err)
	}
	return exists, nil
}

func ensureUniqueSubfolderTitleInTx(ctx context.Context, tx pgx.Tx, parentID string, baseTitle string, excludeID string) (string, error) {
	hasDup, err := hasChildFolderWithTitleInTx(ctx, tx, parentID, baseTitle, excludeID)
	if err != nil || !hasDup {
		return baseTitle, err
	}
	for suffixIdx := 2; suffixIdx <= 500; suffixIdx++ {
		candidate := fmt.Sprintf("%s (%d)", baseTitle, suffixIdx)
		dupNow, checkErr := hasChildFolderWithTitleInTx(ctx, tx, parentID, candidate, excludeID)
		if checkErr != nil {
			return "", checkErr
		}
		if !dupNow {
			return candidate, nil
		}
	}
	return "", apperr.Conflict("too many duplicate folder names in target directory")
}

func resolveTargetRootRoomID(destFolder FolderEntry) string {
	if destFolder.RootRoomID != "" {
		return destFolder.RootRoomID
	}
	if isRoomFolderType(destFolder.FolderType) {
		return destFolder.ID
	}
	return ""
}

func (svc *Service) checkRestoredEntryQuotaInTx(
	ctx context.Context,
	tx pgx.Tx,
	destFolder FolderEntry,
	deltaBytes int64,
) error {
	if deltaBytes < 0 {
		return nil
	}
	tenantQuota, defRoomQuota, err := queryPortalStorageLimits(ctx, tx)
	if err != nil {
		return err
	}
	if err := acquireFolderQuotaLocksIfTx(ctx, tx, destFolder, tenantQuota); err != nil {
		return err
	}
	tenantReserved, scopeReserved := svc.ActiveReservedQuotaBytes(destFolder)
	if tenantQuota >= 0 {
		if err := checkTenantTotalQuota(ctx, tx, tenantQuota, tenantReserved); err != nil {
			return err
		}
	}
	if targetRoomID := resolveTargetRootRoomID(destFolder); targetRoomID != "" {
		return checkRoomQuota(ctx, tx, targetRoomID, defRoomQuota, deltaBytes+scopeReserved)
	}
	if destFolder.RootFolderType == "user_root" {
		return checkPersonalUserQuota(ctx, tx, destFolder.OwnerID, deltaBytes+scopeReserved)
	}
	return nil
}

func loadHydratedFileInTx(ctx context.Context, tx pgx.Tx, svc *Service, fileID string, actor AccessContext) (FileEntry, error) {
	loaded, err := loadFileByID(ctx, tx, fileID, actor.UserID)
	if err != nil {
		return FileEntry{}, err
	}
	if role, caps, accErr := svc.ResolveFileAccess(ctx, tx, loaded, actor); accErr == nil {
		loaded.EffectiveRole = role
		loaded.Capabilities = caps
	}
	return loaded, nil
}

func loadHydratedFolderInTx(ctx context.Context, tx pgx.Tx, svc *Service, folderID string, actor AccessContext) (FolderEntry, error) {
	loaded, err := loadFolderByID(ctx, tx, folderID, actor.UserID)
	if err != nil {
		return FolderEntry{}, err
	}
	if role, caps, accErr := svc.ResolveFolderAccess(ctx, tx, loaded, actor); accErr == nil {
		loaded.EffectiveRole = role
		loaded.Capabilities = caps
	}
	return loaded, nil
}
