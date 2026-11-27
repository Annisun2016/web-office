package vfs

import (
	"context"
	"log/slog"
	"os"
	"strings"
	"time"

	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/db"
)

const (
	ASYNC_OP_SWEEP_INTERVAL    = 2 * time.Minute
	STALE_ASYNC_OP_TIMEOUT     = 30 * time.Minute
	FINISHED_ASYNC_OP_MAX_AGE  = 24 * time.Hour
	ORPHAN_ARCHIVE_ZIP_MAX_AGE = 6 * time.Hour
)

// RecoverInterruptedOperations 在服务启动时回收进程异常退出遗留的未终结任务并清理孤儿临时归档包。
func (runner *AsyncTaskRunner) RecoverInterruptedOperations(ctx context.Context) (int, error) {
	if runner == nil || runner.vfsSvc == nil || runner.vfsSvc.pool == nil {
		return 0, nil
	}
	recoverCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()

	const reclaimSQL = `
UPDATE async_operations
SET status = 'failed',
    progress = 0,
    result_url = '',
    error_text = 'interrupted by server restart',
    updated_at = NOW()
WHERE op_type <> 'chunk_upload'
  AND status IN ('created', 'pending', 'running')
RETURNING id::text`
	reclaimedIDs, err := runner.queryAndRemoveArchives(recoverCtx, reclaimSQL)
	if err != nil {
		return 0, apperr.Internal("vfs.RecoverInterruptedOperations update", err)
	}
	runner.cleanupFailedArchiveResidues(recoverCtx)
	runner.cleanupUnreferencedTempArchives(recoverCtx)
	runner.cleanupExpiredTempArchives(ORPHAN_ARCHIVE_ZIP_MAX_AGE)
	return len(reclaimedIDs), nil
}

func (runner *AsyncTaskRunner) cleanupUnreferencedTempArchives(ctx context.Context) {
	if runner == nil || runner.vfsSvc == nil || runner.vfsSvc.blobStore == nil || runner.vfsSvc.pool == nil {
		return
	}
	entries, err := os.ReadDir(runner.vfsSvc.blobStore.ArchivesDir())
	if err != nil {
		return
	}
	uuidCandidates, nonUUIDNames := classifyTempArchiveFileNames(entries)
	for _, invalidOpID := range nonUUIDNames {
		runner.removeTempArchiveIfPresent(invalidOpID)
	}
	if len(uuidCandidates) == 0 {
		return
	}
	aliveSet, queryErr := queryReferencedArchiveOpIDs(ctx, runner.vfsSvc.pool, uuidCandidates)
	if queryErr != nil {
		return
	}
	for _, opID := range uuidCandidates {
		if !aliveSet[strings.ToLower(opID)] {
			runner.removeTempArchiveIfPresent(opID)
		}
	}
}

func classifyTempArchiveFileNames(entries []os.DirEntry) ([]string, []string) {
	uuidCandidates := make([]string, 0, len(entries))
	nonUUIDNames := make([]string, 0)
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".zip") {
			continue
		}
		opID := strings.TrimSuffix(entry.Name(), ".zip")
		if isSyntacticUUID(opID) {
			uuidCandidates = append(uuidCandidates, opID)
		} else {
			nonUUIDNames = append(nonUUIDNames, opID)
		}
	}
	return uuidCandidates, nonUUIDNames
}

func queryReferencedArchiveOpIDs(ctx context.Context, querier db.Querier, candidateIDs []string) (map[string]bool, error) {
	const batchCheckSQL = `
SELECT LOWER(id::text)
FROM async_operations
WHERE id = ANY($1::uuid[])
  AND op_type IN ('archive_zip', 'bulk_download')
  AND status IN ('created', 'pending', 'running', 'completed')`
	aliveIDs, err := queryUUIDStringList(ctx, querier, batchCheckSQL, candidateIDs)
	if err != nil {
		return nil, err
	}
	aliveSet := make(map[string]bool, len(aliveIDs))
	for _, item := range aliveIDs {
		aliveSet[strings.ToLower(item)] = true
	}
	return aliveSet, nil
}

func isSyntacticUUID(raw string) bool {
	if len(raw) != 36 {
		return false
	}
	for idx := 0; idx < len(raw); idx++ {
		ch := raw[idx]
		if idx == 8 || idx == 13 || idx == 18 || idx == 23 {
			if ch != '-' {
				return false
			}
			continue
		}
		isHex := (ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'f') || (ch >= 'A' && ch <= 'F')
		if !isHex {
			return false
		}
	}
	return true
}

func (runner *AsyncTaskRunner) cleanupFailedArchiveResidues(ctx context.Context) {
	const residueSQL = `
SELECT id::text FROM async_operations
WHERE op_type IN ('archive_zip', 'bulk_download')
  AND status IN ('failed', 'cancelled')`
	rows, err := runner.vfsSvc.pool.Query(ctx, residueSQL)
	if err != nil {
		return
	}
	defer rows.Close()
	for rows.Next() {
		var opID string
		if rows.Scan(&opID) == nil {
			runner.removeTempArchiveIfPresent(opID)
		}
	}
}

func (runner *AsyncTaskRunner) cleanupExpiredTempArchives(maxAge time.Duration) {
	if maxAge < 0 || runner == nil || runner.vfsSvc == nil || runner.vfsSvc.blobStore == nil {
		return
	}
	if _, err := runner.vfsSvc.blobStore.CleanupExpiredTempArchives(maxAge); err != nil {
		slog.Warn("cleanup expired temp archives warning", "err", err)
	}
}

func (runner *AsyncTaskRunner) runMaintenanceLoop(ctx context.Context, sweepInterval time.Duration) {
	defer runner.tasksWg.Done()
	ticker := time.NewTicker(sweepInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			runner.runGuardedMaintenanceTick(ctx)
		}
	}
}

func (runner *AsyncTaskRunner) runGuardedMaintenanceTick(ctx context.Context) {
	releaseGate, ok := runner.tryEnterMaintenanceGate()
	if !ok {
		return
	}
	defer releaseGate()
	if _, _, err := runner.SweepOperations(ctx, STALE_ASYNC_OP_TIMEOUT, FINISHED_ASYNC_OP_MAX_AGE, ORPHAN_ARCHIVE_ZIP_MAX_AGE); err != nil {
		slog.Warn("async operations maintenance sweep warning", "err", err)
	}
}

// SweepOperations 回收超时卡死的进行中任务、物理删除过期已终结任务记录并清理超龄孤儿临时归档文件。
func (runner *AsyncTaskRunner) SweepOperations(
	ctx context.Context,
	staleRunningTimeout time.Duration,
	terminalRetention time.Duration,
	orphanArchiveMaxAge time.Duration,
) (int, int, error) {
	if runner == nil || runner.vfsSvc == nil || runner.vfsSvc.pool == nil {
		return 0, 0, nil
	}
	reclaimedCount, err := runner.reclaimTimedOutOperations(ctx, staleRunningTimeout)
	if err != nil {
		return 0, 0, err
	}
	purgedCount, err := runner.purgeExpiredTerminalOperations(ctx, terminalRetention)
	if err != nil {
		return reclaimedCount, 0, err
	}
	runner.cleanupUnreferencedTempArchives(ctx)
	runner.cleanupExpiredTempArchives(orphanArchiveMaxAge)
	return reclaimedCount, purgedCount, nil
}

func (runner *AsyncTaskRunner) reclaimTimedOutOperations(ctx context.Context, staleTimeout time.Duration) (int, error) {
	if staleTimeout <= 0 {
		return 0, nil
	}
	const staleSQL = `
UPDATE async_operations
SET status = 'failed',
    progress = 0,
    result_url = '',
    error_text = 'operation timed out',
    updated_at = NOW()
WHERE op_type <> 'chunk_upload'
  AND status IN ('created', 'pending', 'running')
  AND updated_at < NOW() - ($1::bigint * INTERVAL '1 millisecond')
RETURNING id::text`
	ids, err := runner.queryAndRemoveArchives(ctx, staleSQL, staleTimeout.Milliseconds())
	if err != nil {
		return 0, apperr.Internal("vfs.reclaimTimedOutOperations exec", err)
	}
	for _, opID := range ids {
		runner.triggerInMemoryCancel(opID)
	}
	return len(ids), nil
}

func (runner *AsyncTaskRunner) purgeExpiredTerminalOperations(ctx context.Context, retention time.Duration) (int, error) {
	if retention <= 0 {
		return 0, nil
	}
	const purgeSQL = `
DELETE FROM async_operations
WHERE op_type <> 'chunk_upload'
  AND status IN ('completed', 'failed', 'cancelled')
  AND updated_at < NOW() - ($1::bigint * INTERVAL '1 millisecond')
RETURNING id::text`
	ids, err := runner.queryAndRemoveArchives(ctx, purgeSQL, retention.Milliseconds())
	if err != nil {
		return 0, apperr.Internal("vfs.purgeExpiredTerminalOperations exec", err)
	}
	return len(ids), nil
}

func (runner *AsyncTaskRunner) queryAndRemoveArchives(ctx context.Context, sqlText string, args ...any) ([]string, error) {
	rows, err := runner.vfsSvc.pool.Query(ctx, sqlText, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	ids := make([]string, 0)
	for rows.Next() {
		var opID string
		if scanErr := rows.Scan(&opID); scanErr != nil {
			return nil, scanErr
		}
		ids = append(ids, opID)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for _, opID := range ids {
		runner.removeTempArchiveIfPresent(opID)
	}
	return ids, nil
}

// CancelActiveOperationsForUser 在账号停用、角色撤销或会话全部吊销时立即中止该用户所有在途异步任务并标为 failed。
func (runner *AsyncTaskRunner) CancelActiveOperationsForUser(ctx context.Context, userID string, reason string) int {
	if runner == nil || runner.vfsSvc == nil || runner.vfsSvc.pool == nil {
		return 0
	}
	cleanUID := strings.TrimSpace(userID)
	if cleanUID == "" {
		return 0
	}
	errMsg := strings.TrimSpace(reason)
	if errMsg == "" {
		errMsg = "cancelled due to account or session revocation"
	}
	const cancelUserSQL = `
UPDATE async_operations
SET status = 'failed',
    progress = 0,
    result_url = '',
    error_text = $2,
    updated_at = NOW()
WHERE owner_id = $1::uuid
  AND op_type <> 'chunk_upload'
  AND status IN ('created', 'pending', 'running')
RETURNING id::text`
	ids, err := runner.queryAndRemoveArchives(ctx, cancelUserSQL, cleanUID, errMsg)
	if err != nil {
		slog.Warn("cancel active async ops for user failed", "userId", cleanUID, "err", err)
		return 0
	}
	for _, opID := range ids {
		runner.triggerInMemoryCancel(opID)
	}
	return len(ids)
}

func (runner *AsyncTaskRunner) triggerInMemoryCancel(opID string) {
	runner.cancelMu.Lock()
	cancelFn, exists := runner.cancels[opID]
	runner.cancelMu.Unlock()
	if exists && cancelFn != nil {
		cancelFn()
	}
}

func (runner *AsyncTaskRunner) revalidateOperationActor(
	ctx context.Context,
	actor AccessContext,
	opType string,
) (AccessContext, error) {
	return runner.revalidateOperationActorUsingQuerier(ctx, runner.vfsSvc.pool, actor, opType)
}

func (runner *AsyncTaskRunner) revalidateOperationActorUsingQuerier(
	ctx context.Context,
	querier db.Querier,
	actor AccessContext,
	opType string,
) (AccessContext, error) {
	if err := ctx.Err(); err != nil {
		return actor, err
	}
	if !actor.IsAuthenticated || strings.TrimSpace(actor.UserID) == "" {
		return actor, apperr.Unauthorized("async operation actor is unauthenticated")
	}
	var portalTypeStr, userStatus string
	var currentUserGen, currentTenantGen int64
	var isDevToolsLimited bool
	const userSQL = `
SELECT u.portal_type, u.status, u.user_cookie_gen, ps.tenant_cookie_gen, ps.limit_devtools_to_admins
FROM users u
JOIN portal_settings ps ON ps.singleton_id = 1
WHERE u.id = $1::uuid`
	if err := querier.QueryRow(ctx, userSQL, actor.UserID).Scan(
		&portalTypeStr, &userStatus, &currentUserGen, &currentTenantGen, &isDevToolsLimited,
	); err != nil || userStatus != "active" {
		return actor, apperr.Unauthorized("submitter account has been deactivated or terminated")
	}
	refreshed := actor
	refreshed.PortalType = access.PortalUserType(portalTypeStr)
	if err := verifyLiveActorCredentialState(ctx, querier, &refreshed, opType, currentUserGen, currentTenantGen, isDevToolsLimited); err != nil {
		return refreshed, err
	}
	return refreshed, nil
}

func verifyLiveActorCredentialState(
	ctx context.Context,
	querier db.Querier,
	actor *AccessContext,
	opType string,
	currentUserGen int64,
	currentTenantGen int64,
	isDevToolsLimited bool,
) error {
	if actor.SessionID != "" {
		var isSessionAlive bool
		const sessSQL = `
SELECT EXISTS (
    SELECT 1 FROM auth_sessions s
    WHERE s.id = $1::uuid AND s.user_id = $2::uuid
      AND s.revoked_at IS NULL AND s.expires_at > NOW()
      AND s.tenant_gen_snapshot = $3 AND s.user_gen_snapshot = $4
)`
		if err := querier.QueryRow(ctx, sessSQL, actor.SessionID, actor.UserID, currentTenantGen, currentUserGen).Scan(&isSessionAlive); err != nil || !isSessionAlive {
			return apperr.Unauthorized("submitter login session has been revoked or expired")
		}
	}
	if actor.APIKeyID != "" {
		return verifyLiveActorAPIKeyState(ctx, querier, actor, opType, isDevToolsLimited)
	}
	return nil
}

func verifyLiveActorAPIKeyState(
	ctx context.Context,
	querier db.Querier,
	actor *AccessContext,
	opType string,
	isDevToolsLimited bool,
) error {
	var scopes []string
	var isKeyActive bool
	const keySQL = `
SELECT scopes, (is_active AND (expires_at IS NULL OR expires_at > NOW()))
FROM api_keys WHERE id = $1::uuid AND user_id = $2::uuid`
	if err := querier.QueryRow(ctx, keySQL, actor.APIKeyID, actor.UserID).Scan(&scopes, &isKeyActive); err != nil || !isKeyActive {
		return apperr.Unauthorized("submitter API key has been disabled, revoked, or expired")
	}
	if !access.CanUserCreateAPIKey(actor.PortalType, isDevToolsLimited) {
		return apperr.Forbidden("API key access disabled for current portal role")
	}
	if !access.HasMatchingScope(scopes, access.SCOPE_FILES_READ) {
		return apperr.Forbidden("API key lacks required scope: files:read")
	}
	isReadOnlyOp := opType == "archive_zip" || opType == "bulk_download"
	hasWriteScope := access.HasMatchingScope(scopes, access.SCOPE_FILES_WRITE) && !access.IsStrictlyReadOnlyAPIKey(scopes)
	actor.IsAPIKeyReadOnly = !hasWriteScope
	if !isReadOnlyOp && !hasWriteScope {
		return apperr.Forbidden("API key write scope has been revoked")
	}
	return nil
}
