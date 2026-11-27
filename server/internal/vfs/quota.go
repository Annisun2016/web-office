package vfs

import (
	"context"
	"crypto/sha256"
	"encoding/binary"
	"errors"

	"github.com/jackc/pgx/v5"
	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/db"
)

const UNLIMITED_OR_DEFAULT_QUOTA int64 = -2

func validateQuotaValueAllowed(quotaVal int64) error {
	if quotaVal == UNLIMITED_OR_DEFAULT_QUOTA || quotaVal >= 0 {
		return nil
	}
	return apperr.BadRequest("quotaBytes must be -2 or a non-negative integer")
}

func resolveQuotaScopeKey(targetFolder FolderEntry) string {
	if targetRoomID := resolveTargetRootRoomID(targetFolder); targetRoomID != "" {
		return "room:" + targetRoomID
	}
	if targetFolder.RootFolderType == "user_root" && targetFolder.OwnerID != "" {
		return "user:" + targetFolder.OwnerID
	}
	return ""
}

func deriveQuotaAdvisoryLockKey(scope string) int64 {
	digest := sha256.Sum256([]byte("docspace.quota.lock:" + scope))
	rawKey := binary.BigEndian.Uint64(digest[0:8]) & 0x7fffffffffffffff
	return int64(rawKey)
}

func acquireQuotaAdvisoryLockIfTx(ctx context.Context, querier db.Querier, scope string) error {
	tx, isTx := querier.(pgx.Tx)
	if !isTx || scope == "" {
		return nil
	}
	lockKey := deriveQuotaAdvisoryLockKey(scope)
	if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock($1)", lockKey); err != nil {
		return apperr.Internal("vfs.acquireQuotaAdvisoryLockIfTx lock", err)
	}
	return nil
}

func acquireFolderQuotaLocksIfTx(ctx context.Context, querier db.Querier, targetFolder FolderEntry, tenantQuota int64) error {
	if tenantQuota >= 0 {
		if err := acquireQuotaAdvisoryLockIfTx(ctx, querier, "tenant:global"); err != nil {
			return err
		}
	}
	return acquireQuotaAdvisoryLockIfTx(ctx, querier, resolveQuotaScopeKey(targetFolder))
}

// ActiveReservedQuotaBytes 返回当前全门户在途分片上传预留总字节数及目标目录所属房间/个人作用域在途预留字节数。
func (svc *Service) ActiveReservedQuotaBytes(targetFolder FolderEntry) (int64, int64) {
	if svc == nil || svc.chunkMgr == nil {
		return 0, 0
	}
	tenantReserved := svc.chunkMgr.ActiveReservedBytesTotal()
	scopeReserved := svc.chunkMgr.ActiveReservedBytesForScope(resolveQuotaScopeKey(targetFolder), targetFolder.ID)
	return tenantReserved, scopeReserved
}

func (svc *Service) resolveDirectUploadStreamLimitWithReserved(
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
	tenantReserved, scopeReserved := svc.ActiveReservedQuotaBytes(targetFolder)
	if tenantQuota >= 0 {
		remTenant, qErr := queryRemainingTenantBytes(ctx, querier, tenantQuota)
		if qErr != nil {
			return 0, nil, qErr
		}
		availTenant := subtractReservedFloorZero(remTenant, tenantReserved)
		if availTenant < maxAllowed {
			maxAllowed = availTenant
			exceedErr = apperr.Forbidden("portal storage quota exceeded")
		}
	}
	return narrowUploadLimitWithScopeReserved(ctx, querier, targetFolder, defRoomQuota, scopeReserved, maxAllowed, exceedErr)
}

func subtractReservedFloorZero(remainingBytes int64, reservedBytes int64) int64 {
	if reservedBytes <= 0 {
		return remainingBytes
	}
	if remainingBytes <= reservedBytes {
		return 0
	}
	return remainingBytes - reservedBytes
}

func narrowUploadLimitWithScopeReserved(
	ctx context.Context,
	querier db.Querier,
	targetFolder FolderEntry,
	defRoomQuota int64,
	scopeReserved int64,
	maxAllowed int64,
	exceedErr error,
) (int64, error, error) {
	if targetRoomID := resolveTargetRootRoomID(targetFolder); targetRoomID != "" {
		hasLimit, remRoom, err := queryRemainingRoomBytes(ctx, querier, targetRoomID, defRoomQuota)
		if err != nil {
			return 0, nil, err
		}
		availRoom := subtractReservedFloorZero(remRoom, scopeReserved)
		if hasLimit && availRoom < maxAllowed {
			return availRoom, apperr.Forbidden("room storage quota exceeded"), nil
		}
		return maxAllowed, exceedErr, nil
	}
	if targetFolder.RootFolderType == "user_root" {
		hasLimit, remUser, err := queryRemainingPersonalBytes(ctx, querier, targetFolder.OwnerID)
		if err != nil {
			return 0, nil, err
		}
		availUser := subtractReservedFloorZero(remUser, scopeReserved)
		if hasLimit && availUser < maxAllowed {
			return availUser, apperr.Forbidden("personal storage quota exceeded"), nil
		}
	}
	return maxAllowed, exceedErr, nil
}

func (svc *Service) checkStorageQuotaBeforeWriteWithReserved(
	ctx context.Context,
	querier db.Querier,
	targetFolder FolderEntry,
	deltaBytes int64,
) error {
	if deltaBytes < 0 {
		return nil
	}
	tenantReserved, scopeReserved := svc.ActiveReservedQuotaBytes(targetFolder)
	return checkStorageQuotaWithReservedAmounts(ctx, querier, targetFolder, deltaBytes, tenantReserved, scopeReserved)
}

// checkStorageQuotaBeforeWrite 按「门户总配额 -> 房间配额 -> 个人配额」三级防线串行预检新增字节数。
func checkStorageQuotaBeforeWrite(
	ctx context.Context,
	querier db.Querier,
	targetFolder FolderEntry,
	deltaBytes int64,
) error {
	return checkStorageQuotaWithReservedAmounts(ctx, querier, targetFolder, deltaBytes, 0, 0)
}

func checkStorageQuotaWithReservedAmounts(
	ctx context.Context,
	querier db.Querier,
	targetFolder FolderEntry,
	deltaBytes int64,
	tenantReserved int64,
	scopeReserved int64,
) error {
	if deltaBytes < 0 {
		return nil
	}
	tenantQuota, defRoomQuota, err := queryPortalStorageLimits(ctx, querier)
	if err != nil {
		return err
	}
	if err := acquireFolderQuotaLocksIfTx(ctx, querier, targetFolder, tenantQuota); err != nil {
		return err
	}
	if err := checkTenantTotalQuota(ctx, querier, tenantQuota, deltaBytes+tenantReserved); err != nil {
		return err
	}
	if targetRoomID := resolveTargetRootRoomID(targetFolder); targetRoomID != "" {
		return checkRoomQuota(ctx, querier, targetRoomID, defRoomQuota, deltaBytes+scopeReserved)
	}
	if targetFolder.RootFolderType == "user_root" {
		return checkPersonalUserQuota(ctx, querier, targetFolder.OwnerID, deltaBytes+scopeReserved)
	}
	return nil
}

func queryPortalStorageLimits(ctx context.Context, querier db.Querier) (int64, int64, error) {
	var tenantQuota, defaultRoomQuota int64
	const sqlText = `
SELECT tenant_quota_bytes, default_room_quota_bytes
FROM portal_settings WHERE singleton_id = 1`
	if err := querier.QueryRow(ctx, sqlText).Scan(&tenantQuota, &defaultRoomQuota); err != nil {
		return 0, 0, apperr.Internal("vfs.queryPortalStorageLimits scan", err)
	}
	return tenantQuota, defaultRoomQuota, nil
}

const queryTenantRootQuotaSumSQL = `SELECT COALESCE(SUM(used_bytes), 0) FROM folders WHERE parent_id IS NULL`

func queryTenantTotalUsedBytes(ctx context.Context, querier db.Querier) (int64, error) {
	var currentTotal int64
	if err := querier.QueryRow(ctx, queryTenantRootQuotaSumSQL).Scan(&currentTotal); err != nil {
		return 0, apperr.Internal("vfs.queryTenantTotalUsedBytes sum", err)
	}
	return currentTotal, nil
}

func checkTenantTotalQuota(ctx context.Context, querier db.Querier, tenantQuota int64, deltaBytes int64) error {
	if tenantQuota < 0 {
		return nil
	}
	if tenantQuota == 0 {
		return apperr.Forbidden("portal storage quota exceeded")
	}
	currentTotal, err := queryTenantTotalUsedBytes(ctx, querier)
	if err != nil {
		return err
	}
	if currentTotal+deltaBytes > tenantQuota {
		return apperr.Forbidden("portal storage quota exceeded")
	}
	return nil
}

func checkRoomQuota(ctx context.Context, querier db.Querier, rootRoomID string, defaultRoomQuota int64, deltaBytes int64) error {
	var roomUsed int64
	var roomQuotaSetting int64
	const sqlText = `
SELECT f.used_bytes, COALESCE(rs.quota_bytes, -2)
FROM folders f
LEFT JOIN room_settings rs ON rs.room_id = f.id
WHERE f.id = $1::uuid`
	if err := querier.QueryRow(ctx, sqlText, rootRoomID).Scan(&roomUsed, &roomQuotaSetting); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return apperr.NotFound("root room not found")
		}
		return apperr.Internal("vfs.checkRoomQuota query", err)
	}
	effectiveLimit := roomQuotaSetting
	if effectiveLimit < 0 {
		effectiveLimit = defaultRoomQuota
	}
	if effectiveLimit < 0 {
		return nil
	}
	if effectiveLimit == 0 || roomUsed+deltaBytes > effectiveLimit {
		return apperr.Forbidden("room storage quota exceeded")
	}
	return nil
}

func checkPersonalUserQuota(ctx context.Context, querier db.Querier, ownerUserID string, deltaBytes int64) error {
	var userQuota, usedInMy, usedInTrash int64
	if err := querier.QueryRow(ctx, "SELECT quota_bytes FROM users WHERE id = $1::uuid", ownerUserID).Scan(&userQuota); err != nil {
		return apperr.Internal("vfs.checkPersonalUserQuota user quota", err)
	}
	if userQuota < 0 {
		return nil
	}
	if userQuota == 0 {
		return apperr.Forbidden("personal storage quota exceeded")
	}
	const usedSQL = `
SELECT
    COALESCE((SELECT used_bytes FROM folders WHERE id = (SELECT folder_id FROM bunch_roots WHERE right_node = 'files/my/' || $1)), 0),
    COALESCE((SELECT used_bytes FROM folders WHERE id = (SELECT folder_id FROM bunch_roots WHERE right_node = 'files/trash/' || $1)), 0)`
	if err := querier.QueryRow(ctx, usedSQL, ownerUserID).Scan(&usedInMy, &usedInTrash); err != nil {
		return apperr.Internal("vfs.checkPersonalUserQuota personal roots usage", err)
	}
	if usedInMy+usedInTrash+deltaBytes > userQuota {
		return apperr.Forbidden("personal storage quota exceeded")
	}
	return nil
}

// propagateFolderUsageDelta 沿 folder_tree 闭包树向全部上级祖先目录原子增减 used_bytes，并更新直属父目录文件/子目录计数。
func propagateFolderUsageDelta(
	ctx context.Context,
	querier db.Querier,
	directFolderID string,
	filesCountDelta int,
	foldersCountDelta int,
	bytesDelta int64,
) error {
	if filesCountDelta != 0 || foldersCountDelta != 0 {
		const countSQL = `
UPDATE folders
SET files_count = GREATEST(0, files_count + $1),
    folders_count = GREATEST(0, folders_count + $2),
    updated_at = NOW()
WHERE id = $3::uuid`
		if _, err := querier.Exec(ctx, countSQL, filesCountDelta, foldersCountDelta, directFolderID); err != nil {
			return apperr.Internal("vfs.propagateFolderUsageDelta update direct counts", err)
		}
	}
	if bytesDelta != 0 {
		const bytesSQL = `
UPDATE folders
SET used_bytes = GREATEST(0, used_bytes + $1),
    updated_at = NOW()
WHERE id IN (SELECT parent_id FROM folder_tree WHERE folder_id = $2::uuid)`
		if _, err := querier.Exec(ctx, bytesSQL, bytesDelta, directFolderID); err != nil {
			return apperr.Internal("vfs.propagateFolderUsageDelta update ancestor bytes", err)
		}
	}
	return nil
}
