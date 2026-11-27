package vfs

import (
	"context"
	"errors"
	"io"
	"sync"

	"github.com/jackc/pgx/v5"
	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/db"
)

var entrySessionReevaluators sync.Map

const (
	FOLDER_TREE_TOPOLOGY_LOCK_KEY  = "vfs:folder_tree_topology"
	MAX_DIRECT_UPLOAD_STREAM_BYTES = 512 * 1024 * 1024
)

const recomputeTrashRootAccountingSQL = `
UPDATE folders
SET files_count = (SELECT COUNT(*) FROM files WHERE folder_id = $1::uuid),
    folders_count = (SELECT COUNT(*) FROM folders WHERE parent_id = $1::uuid),
    used_bytes = COALESCE((
        SELECT SUM(fv.size_bytes)
        FROM file_versions fv
        JOIN files fl ON fl.id = fv.file_id
        JOIN folder_tree ft ON ft.folder_id = fl.folder_id
        WHERE ft.parent_id = $1::uuid
    ), 0),
    updated_at = NOW()
WHERE id = $1::uuid`

const solidifySubtreeFolderCascadeSQL = `
UPDATE metadata_links ml
SET is_cascade = FALSE, source_folder_id = NULL
WHERE ml.entry_type = 'folder'
  AND ml.entry_id IN (SELECT folder_id FROM folder_tree WHERE parent_id = $1::uuid)
  AND ml.source_folder_id IS NOT NULL
  AND ml.entry_id <> ml.source_folder_id
  AND NOT EXISTS (
      SELECT 1 FROM folder_tree ft
      WHERE ft.parent_id = ml.source_folder_id AND ft.folder_id = ml.entry_id
  )`

const solidifySubtreeFileCascadeSQL = `
UPDATE metadata_links ml
SET is_cascade = FALSE, source_folder_id = NULL
WHERE ml.entry_type = 'file'
  AND ml.source_folder_id IS NOT NULL
  AND EXISTS (
      SELECT 1 FROM files fl
      JOIN folder_tree sub ON sub.folder_id = fl.folder_id
      WHERE sub.parent_id = $1::uuid AND fl.id = ml.entry_id
        AND NOT EXISTS (
            SELECT 1 FROM folder_tree anc
            WHERE anc.parent_id = ml.source_folder_id AND anc.folder_id = fl.folder_id
        )
  )`

const stripRoomSubtreeSubjectGrantsSQL = `
DELETE FROM access_grants
WHERE subject_type IN ('user', 'group')
  AND (
      (entry_type = 'folder' AND entry_id <> $2::uuid AND entry_id IN (
          SELECT folder_id FROM folder_tree WHERE parent_id = $1::uuid
      ))
      OR (entry_type = 'file' AND entry_id IN (
          SELECT fl.id FROM files fl
          JOIN folder_tree ft ON ft.folder_id = fl.folder_id
          WHERE ft.parent_id = $1::uuid
      ))
  )`

const checkFileActiveFormWorkflowSQL = `
SELECT EXISTS (
    SELECT 1 FROM file_links flk
    JOIN files df ON df.id = flk.linked_file_id
    WHERE flk.source_file_id = $1::uuid OR flk.linked_file_id = $1::uuid
) OR EXISTS (
    SELECT 1 FROM files df
    JOIN folders fd ON fd.id = df.folder_id
    WHERE (df.form_template_file_id = $1::uuid OR df.id = $1::uuid)
      AND fd.folder_type = 'in_process_form_folder'
) OR EXISTS (
    SELECT 1 FROM form_role_mappings frm
    WHERE frm.form_file_id = $1::uuid AND frm.is_submitted = FALSE
)`

const checkSubtreeActiveFormWorkflowSQL = `
SELECT EXISTS (
    SELECT 1 FROM files fl
    JOIN folder_tree ft ON ft.folder_id = fl.folder_id
    WHERE ft.parent_id = $1::uuid
      AND (
          EXISTS (SELECT 1 FROM file_links flk JOIN files df ON df.id = flk.linked_file_id WHERE flk.source_file_id = fl.id)
          OR EXISTS (
              SELECT 1 FROM files df JOIN folders fd ON fd.id = df.folder_id
              WHERE df.form_template_file_id = fl.id AND fd.folder_type = 'in_process_form_folder'
          )
          OR EXISTS (
              SELECT 1 FROM form_role_mappings frm
              WHERE frm.form_file_id = fl.id AND frm.is_submitted = FALSE
          )
      )
)`

func acquireFolderTreeTopologyLockInTx(ctx context.Context, tx pgx.Tx) error {
	if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(hashtext($1))", FOLDER_TREE_TOPOLOGY_LOCK_KEY); err != nil {
		return apperr.Internal("vfs.acquireFolderTreeTopologyLockInTx lock", err)
	}
	return nil
}

func lockTrashRootFolderInTx(ctx context.Context, tx pgx.Tx, trashFolderID string) error {
	var lockedID string
	if err := tx.QueryRow(ctx, "SELECT id::text FROM folders WHERE id = $1::uuid FOR UPDATE", trashFolderID).Scan(&lockedID); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return apperr.NotFound("trash root folder not found")
		}
		return apperr.Internal("vfs.lockTrashRootFolderInTx lock", err)
	}
	return nil
}

func recomputeTrashRootAccountingInTx(ctx context.Context, tx pgx.Tx, trashFolderID string) error {
	if _, err := tx.Exec(ctx, recomputeTrashRootAccountingSQL, trashFolderID); err != nil {
		return apperr.Internal("vfs.recomputeTrashRootAccountingInTx exec", err)
	}
	return nil
}

func purgePolymorphicEntryMetadataAndGrantsInTx(
	ctx context.Context,
	tx pgx.Tx,
	folderIDs []string,
	fileIDs []string,
) error {
	if err := purgePolymorphicForTypeInTx(ctx, tx, "folder", folderIDs); err != nil {
		return err
	}
	return purgePolymorphicForTypeInTx(ctx, tx, "file", fileIDs)
}

func purgePolymorphicForTypeInTx(ctx context.Context, tx pgx.Tx, entryType string, entryIDs []string) error {
	if len(entryIDs) == 0 {
		return nil
	}
	queries := []string{
		"DELETE FROM access_grants WHERE entry_type = $1 AND entry_id = ANY($2::uuid[])",
		"DELETE FROM tag_links WHERE entry_type = $1 AND entry_id = ANY($2::uuid[])",
		"DELETE FROM metadata_links WHERE entry_type = $1 AND entry_id = ANY($2::uuid[])",
		"DELETE FROM metadata_values WHERE entry_type = $1 AND entry_id = ANY($2::uuid[])",
		"DELETE FROM files_order WHERE entry_type = $1 AND entry_id = ANY($2::uuid[])",
	}
	for _, sqlStmt := range queries {
		if _, err := tx.Exec(ctx, sqlStmt, entryType, entryIDs); err != nil {
			return apperr.Internal("vfs.purgePolymorphicForTypeInTx "+entryType, err)
		}
	}
	return nil
}

func purgeSubtreePolymorphicRecordsInTx(
	ctx context.Context,
	tx pgx.Tx,
	rootFolderID string,
	excludeRoot bool,
) error {
	minLevel := 0
	if excludeRoot {
		minLevel = 1
	}
	folderIDs, err := queryUUIDStringList(ctx, tx,
		"SELECT folder_id::text FROM folder_tree WHERE parent_id = $1::uuid AND level >= $2",
		rootFolderID, minLevel,
	)
	if err != nil {
		return err
	}
	fileIDs, err := queryUUIDStringList(ctx, tx,
		"SELECT fl.id::text FROM files fl JOIN folder_tree ft ON ft.folder_id = fl.folder_id WHERE ft.parent_id = $1::uuid",
		rootFolderID,
	)
	if err != nil {
		return err
	}
	return purgePolymorphicEntryMetadataAndGrantsInTx(ctx, tx, folderIDs, fileIDs)
}

func syncSubtreeCascadeMetadataAfterMoveInTx(
	ctx context.Context,
	tx pgx.Tx,
	movedFolderID string,
	destParentID string,
	actorUserID string,
) error {
	if _, err := tx.Exec(ctx, solidifySubtreeFolderCascadeSQL, movedFolderID); err != nil {
		return apperr.Internal("vfs.syncSubtreeCascadeMetadataAfterMoveInTx solidify folders", err)
	}
	if _, err := tx.Exec(ctx, solidifySubtreeFileCascadeSQL, movedFolderID); err != nil {
		return apperr.Internal("vfs.syncSubtreeCascadeMetadataAfterMoveInTx solidify files", err)
	}
	return inheritParentCascadeToMovedSubtreeInTx(ctx, tx, movedFolderID, destParentID, actorUserID)
}

type cascadeInheritedBinding struct {
	templateID   string
	sourceID     string
	conflictMode string
}

func inheritParentCascadeToMovedSubtreeInTx(
	ctx context.Context,
	tx pgx.Tx,
	movedFolderID string,
	destParentID string,
	actorUserID string,
) error {
	bindings, err := loadParentCascadeBindingsInTx(ctx, tx, destParentID)
	if err != nil || len(bindings) == 0 {
		return err
	}
	folderIDs, err := queryUUIDStringList(ctx, tx, "SELECT folder_id::text FROM folder_tree WHERE parent_id = $1::uuid", movedFolderID)
	if err != nil {
		return err
	}
	fileIDs, err := queryUUIDStringList(ctx, tx,
		"SELECT fl.id::text FROM files fl JOIN folder_tree ft ON ft.folder_id = fl.folder_id WHERE ft.parent_id = $1::uuid",
		movedFolderID,
	)
	if err != nil {
		return err
	}
	for _, spec := range bindings {
		if err := applyCascadeSpecToMovedEntriesInTx(ctx, tx, spec, folderIDs, fileIDs, actorUserID); err != nil {
			return err
		}
	}
	return nil
}

func loadParentCascadeBindingsInTx(ctx context.Context, tx pgx.Tx, parentFolderID string) ([]cascadeInheritedBinding, error) {
	rows, err := tx.Query(ctx, `
SELECT template_id::text, COALESCE(source_folder_id::text, $1), cascade_conflict
FROM metadata_links
WHERE entry_type = 'folder' AND entry_id = $1::uuid AND is_cascade = TRUE`, parentFolderID)
	if err != nil {
		return nil, apperr.Internal("vfs.loadParentCascadeBindingsInTx query", err)
	}
	defer rows.Close()
	var list []cascadeInheritedBinding
	for rows.Next() {
		var item cascadeInheritedBinding
		if scanErr := rows.Scan(&item.templateID, &item.sourceID, &item.conflictMode); scanErr != nil {
			return nil, apperr.Internal("vfs.loadParentCascadeBindingsInTx scan", scanErr)
		}
		list = append(list, item)
	}
	return list, rows.Err()
}

func applyCascadeSpecToMovedEntriesInTx(
	ctx context.Context,
	tx pgx.Tx,
	spec cascadeInheritedBinding,
	folderIDs []string,
	fileIDs []string,
	actorUserID string,
) error {
	shouldOverwrite := spec.conflictMode == "overwrite"
	for _, folderID := range folderIDs {
		if err := upsertSingleMetadataLinkInTx(ctx, tx, spec.templateID, "folder", folderID, true, spec.sourceID, spec.conflictMode, actorUserID, shouldOverwrite); err != nil {
			return err
		}
	}
	for _, fileID := range fileIDs {
		if err := upsertSingleMetadataLinkInTx(ctx, tx, spec.templateID, "file", fileID, true, spec.sourceID, spec.conflictMode, actorUserID, shouldOverwrite); err != nil {
			return err
		}
	}
	return nil
}

const stripCrossBoundaryFileGrantsSQL = `
DELETE FROM access_grants
WHERE entry_type = 'file'
  AND entry_id = $1::uuid
  AND subject_type IN ('primary_external_link', 'external_link', 'user', 'group')`

const stripCrossBoundarySubtreeGrantsSQL = `
DELETE FROM access_grants
WHERE subject_type IN ('primary_external_link', 'external_link', 'user', 'group')
  AND (
      (entry_type = 'folder' AND ($2 = '' OR entry_id <> NULLIF($2, '')::uuid) AND entry_id IN (
          SELECT folder_id FROM folder_tree WHERE parent_id = $1::uuid
      ))
      OR (entry_type = 'file' AND entry_id IN (
          SELECT fl.id FROM files fl
          JOIN folder_tree ft ON ft.folder_id = fl.folder_id
          WHERE ft.parent_id = $1::uuid
      ))
  )`

// SetEntrySessionsReevaluator 注册在线协同会话实时权限重算钩子，用于在跨空间移动或剥离外链后踢断失效连接。
func (svc *Service) SetEntrySessionsReevaluator(hook func(ctx context.Context, entryType string, entryID string, reason string)) {
	if svc == nil {
		return
	}
	if hook == nil {
		entrySessionReevaluators.Delete(svc)
		return
	}
	entrySessionReevaluators.Store(svc, hook)
}

func (svc *Service) notifyReevaluateEntrySessions(ctx context.Context, entryType string, entryID string, reason string) {
	if svc == nil || entryID == "" {
		return
	}
	rawHook, exists := entrySessionReevaluators.Load(svc)
	if !exists {
		return
	}
	if hookFn, isFn := rawHook.(func(context.Context, string, string, string)); isFn && hookFn != nil {
		hookFn(ctx, entryType, entryID, reason)
	}
}

func hasCrossedSpaceOrOwnerBoundary(srcRootRoomID string, srcOwnerID string, destFolder FolderEntry) bool {
	targetRoomID := resolveTargetRootRoomID(destFolder)
	if srcRootRoomID != targetRoomID {
		return true
	}
	return targetRoomID == "" && srcOwnerID != destFolder.OwnerID
}

func stripCrossBoundaryFileGrantsInTx(ctx context.Context, tx pgx.Tx, fileID string) error {
	if _, err := tx.Exec(ctx, stripCrossBoundaryFileGrantsSQL, fileID); err != nil {
		return apperr.Internal("vfs.stripCrossBoundaryFileGrantsInTx exec", err)
	}
	return nil
}

func stripCrossBoundarySubtreeGrantsInTx(ctx context.Context, tx pgx.Tx, movedFolderID string, targetRoomID string) error {
	if _, err := tx.Exec(ctx, stripCrossBoundarySubtreeGrantsSQL, movedFolderID, targetRoomID); err != nil {
		return apperr.Internal("vfs.stripCrossBoundarySubtreeGrantsInTx exec", err)
	}
	return nil
}

func stripPersonalSubjectGrantsForRoomFileInTx(ctx context.Context, tx pgx.Tx, fileID string, targetRoomID string) error {
	if targetRoomID == "" {
		return nil
	}
	const sqlText = `DELETE FROM access_grants WHERE entry_type = 'file' AND entry_id = $1::uuid AND subject_type IN ('user', 'group')`
	if _, err := tx.Exec(ctx, sqlText, fileID); err != nil {
		return apperr.Internal("vfs.stripPersonalSubjectGrantsForRoomFileInTx exec", err)
	}
	return nil
}

func stripPersonalSubjectGrantsForRoomSubtreeInTx(ctx context.Context, tx pgx.Tx, movedFolderID string, targetRoomID string) error {
	if targetRoomID == "" {
		return nil
	}
	if _, err := tx.Exec(ctx, stripRoomSubtreeSubjectGrantsSQL, movedFolderID, targetRoomID); err != nil {
		return apperr.Internal("vfs.stripPersonalSubjectGrantsForRoomSubtreeInTx exec", err)
	}
	return nil
}

func rejectActiveFormWorkflowCrossMoveFileInTx(ctx context.Context, tx pgx.Tx, file FileEntry, destRoomID string) error {
	if file.RootRoomID == "" || file.RootRoomID == destRoomID {
		return nil
	}
	var hasActiveWorkflow bool
	if err := tx.QueryRow(ctx, checkFileActiveFormWorkflowSQL, file.ID).Scan(&hasActiveWorkflow); err != nil {
		return apperr.Internal("vfs.rejectActiveFormWorkflowCrossMoveFileInTx check", err)
	}
	if hasActiveWorkflow {
		return apperr.Conflict("cannot move form template with active InProcess drafts or unfinished form role assignments across rooms or to personal space")
	}
	return nil
}

func rejectActiveFormWorkflowCrossMoveSubtreeInTx(ctx context.Context, tx pgx.Tx, srcFolder FolderEntry, destRoomID string) error {
	if srcFolder.RootRoomID == "" || srcFolder.RootRoomID == destRoomID {
		return nil
	}
	var hasActiveWorkflow bool
	if err := tx.QueryRow(ctx, checkSubtreeActiveFormWorkflowSQL, srcFolder.ID).Scan(&hasActiveWorkflow); err != nil {
		return apperr.Internal("vfs.rejectActiveFormWorkflowCrossMoveSubtreeInTx check", err)
	}
	if hasActiveWorkflow {
		return apperr.Conflict("cannot move folder containing form templates with active InProcess drafts or unfinished form role assignments across rooms or to personal space")
	}
	return nil
}

// PurgeUserPersonalStorageInTx 物理删除已停用账号的个人空间与回收站子树文件及多态元数据，返回待 GC 的 Blob 指纹列表。
func (svc *Service) PurgeUserPersonalStorageInTx(ctx context.Context, tx pgx.Tx, userID string) ([]string, error) {
	rootIDs, err := queryUUIDStringList(ctx, tx,
		"SELECT folder_id::text FROM bunch_roots WHERE right_node IN ('files/my/' || $1, 'files/trash/' || $1) ORDER BY right_node ASC",
		userID,
	)
	if err != nil || len(rootIDs) == 0 {
		return nil, err
	}
	if err := acquireFolderTreeTopologyLockInTx(ctx, tx); err != nil {
		return nil, err
	}
	var allHashes []string
	for _, rootID := range rootIDs {
		hashes, purgeErr := purgeSinglePersonalRootInTx(ctx, tx, rootID)
		if purgeErr != nil {
			return nil, purgeErr
		}
		allHashes = append(allHashes, hashes...)
	}
	return allHashes, nil
}

func purgeSinglePersonalRootInTx(ctx context.Context, tx pgx.Tx, rootFolderID string) ([]string, error) {
	if err := lockTrashRootFolderInTx(ctx, tx, rootFolderID); err != nil {
		return nil, err
	}
	hashes, err := collectSubtreeBlobHashesInTx(ctx, tx, rootFolderID)
	if err != nil {
		hashes = nil
	}
	if err := purgeSubtreePolymorphicRecordsInTx(ctx, tx, rootFolderID, true); err != nil {
		return nil, err
	}
	if _, err := tx.Exec(ctx,
		"DELETE FROM files WHERE folder_id IN (SELECT folder_id FROM folder_tree WHERE parent_id = $1::uuid)",
		rootFolderID,
	); err != nil {
		return nil, apperr.Internal("vfs.purgeSinglePersonalRootInTx delete files", err)
	}
	if _, err := tx.Exec(ctx, "DELETE FROM folders WHERE parent_id = $1::uuid", rootFolderID); err != nil {
		return nil, apperr.Internal("vfs.purgeSinglePersonalRootInTx delete folders", err)
	}
	if err := recomputeTrashRootAccountingInTx(ctx, tx, rootFolderID); err != nil {
		return nil, err
	}
	return hashes, nil
}

// CollectUnreferencedBlobs 安全回收已无数据库文件或版本引用的物理磁盘 Blob 对象。
func (svc *Service) CollectUnreferencedBlobs(ctx context.Context, candidates []string) {
	svc.collectBlobsSafely(ctx, candidates)
}

func resolveDirectUploadStreamLimit(
	ctx context.Context,
	querier db.Querier,
	targetFolder FolderEntry,
) (int64, error, error) {
	maxAllowed := int64(MAX_DIRECT_UPLOAD_STREAM_BYTES)
	exceedErr := error(apperr.Forbidden("direct stream upload exceeds maximum 512MB single-request limit; please use chunked upload"))
	tenantQuota, defRoomQuota, err := queryPortalStorageLimits(ctx, querier)
	if err != nil {
		return 0, nil, err
	}
	if tenantQuota >= 0 {
		remTenant, qErr := queryRemainingTenantBytes(ctx, querier, tenantQuota)
		if qErr != nil {
			return 0, nil, qErr
		}
		if remTenant < maxAllowed {
			maxAllowed = remTenant
			exceedErr = apperr.Forbidden("portal storage quota exceeded")
		}
	}
	return narrowUploadLimitByPartition(ctx, querier, targetFolder, defRoomQuota, maxAllowed, exceedErr)
}

func queryRemainingTenantBytes(ctx context.Context, querier db.Querier, tenantQuota int64) (int64, error) {
	if tenantQuota == 0 {
		return 0, nil
	}
	usedBytes, err := queryTenantTotalUsedBytes(ctx, querier)
	if err != nil {
		return 0, err
	}
	if tenantQuota <= usedBytes {
		return 0, nil
	}
	return tenantQuota - usedBytes, nil
}

func narrowUploadLimitByPartition(
	ctx context.Context,
	querier db.Querier,
	targetFolder FolderEntry,
	defRoomQuota int64,
	maxAllowed int64,
	exceedErr error,
) (int64, error, error) {
	targetRoomID := resolveTargetRootRoomID(targetFolder)
	if targetRoomID != "" {
		hasLimit, remRoom, err := queryRemainingRoomBytes(ctx, querier, targetRoomID, defRoomQuota)
		if err != nil {
			return 0, nil, err
		}
		if hasLimit && remRoom < maxAllowed {
			return remRoom, apperr.Forbidden("room storage quota exceeded"), nil
		}
		return maxAllowed, exceedErr, nil
	}
	if targetFolder.RootFolderType == "user_root" {
		hasLimit, remUser, err := queryRemainingPersonalBytes(ctx, querier, targetFolder.OwnerID)
		if err != nil {
			return 0, nil, err
		}
		if hasLimit && remUser < maxAllowed {
			return remUser, apperr.Forbidden("personal storage quota exceeded"), nil
		}
	}
	return maxAllowed, exceedErr, nil
}

func queryRemainingRoomBytes(ctx context.Context, querier db.Querier, roomID string, defRoomQuota int64) (bool, int64, error) {
	var roomUsed, roomQuotaSetting int64
	const sqlText = `SELECT f.used_bytes, COALESCE(rs.quota_bytes, -2) FROM folders f LEFT JOIN room_settings rs ON rs.room_id = f.id WHERE f.id = $1::uuid`
	if err := querier.QueryRow(ctx, sqlText, roomID).Scan(&roomUsed, &roomQuotaSetting); err != nil {
		return false, 0, apperr.Internal("vfs.queryRemainingRoomBytes scan", err)
	}
	effLimit := roomQuotaSetting
	if effLimit < 0 {
		effLimit = defRoomQuota
	}
	if effLimit < 0 {
		return false, 0, nil
	}
	if effLimit <= roomUsed {
		return true, 0, nil
	}
	return true, effLimit - roomUsed, nil
}

func queryRemainingPersonalBytes(ctx context.Context, querier db.Querier, ownerUserID string) (bool, int64, error) {
	var userQuota, usedInMy, usedInTrash int64
	if err := querier.QueryRow(ctx, "SELECT quota_bytes FROM users WHERE id = $1::uuid", ownerUserID).Scan(&userQuota); err != nil {
		return false, 0, apperr.Internal("vfs.queryRemainingPersonalBytes quota", err)
	}
	if userQuota < 0 {
		return false, 0, nil
	}
	if userQuota == 0 {
		return true, 0, nil
	}
	const usedSQL = `
SELECT
    COALESCE((SELECT used_bytes FROM folders WHERE id = (SELECT folder_id FROM bunch_roots WHERE right_node = 'files/my/' || $1)), 0),
    COALESCE((SELECT used_bytes FROM folders WHERE id = (SELECT folder_id FROM bunch_roots WHERE right_node = 'files/trash/' || $1)), 0)`
	if err := querier.QueryRow(ctx, usedSQL, ownerUserID).Scan(&usedInMy, &usedInTrash); err != nil {
		return false, 0, apperr.Internal("vfs.queryRemainingPersonalBytes used", err)
	}
	if userQuota <= usedInMy+usedInTrash {
		return true, 0, nil
	}
	return true, userQuota - (usedInMy + usedInTrash), nil
}

type quotaBoundedReader struct {
	limited   io.Reader
	maxBytes  int64
	readTotal int64
	exceedErr error
}

func newQuotaBoundedReader(source io.Reader, maxAllowed int64, exceedErr error) io.Reader {
	return &quotaBoundedReader{
		limited:   io.LimitReader(source, maxAllowed+1),
		maxBytes:  maxAllowed,
		exceedErr: exceedErr,
	}
}

func (reader *quotaBoundedReader) Read(buf []byte) (int, error) {
	bytesRead, err := reader.limited.Read(buf)
	reader.readTotal += int64(bytesRead)
	if reader.readTotal > reader.maxBytes {
		return bytesRead, reader.exceedErr
	}
	return bytesRead, err
}
