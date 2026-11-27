package vfs

import (
	"archive/zip"
	"context"
	"encoding/json"
	"log/slog"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/db"
)

const (
	PROGRESS_THROTTLE_INTERVAL  = 300 * time.Millisecond
	MAX_ACTIVE_ZIP_OPS_PER_USER = 3
	MAX_ACTIVE_OPS_PER_USER     = 6
	MAX_GLOBAL_ASYNC_WORKERS    = 16
	MAX_ARCHIVE_SOURCE_BYTES    = 2 * 1024 * 1024 * 1024
)

// AsyncOperationRecord 表示批量异步文件操作状态与实时进度。
type AsyncOperationRecord struct {
	ID         string    `json:"id"`
	OpType     string    `json:"opType"`
	Status     string    `json:"status"`
	Progress   int       `json:"progress"`
	ResultURL  string    `json:"resultUrl"`
	ErrorText  string    `json:"errorText"`
	IsConsumed bool      `json:"isConsumed"`
	CreatedAt  time.Time `json:"createdAt"`
	UpdatedAt  time.Time `json:"updatedAt"`
}

// SubmitBulkOpInput 定义提交批量移动、复制、删除、还原、彻底删除、清空回收站或 ZIP 打包下载的入参。
type SubmitBulkOpInput struct {
	OpType           string   `json:"opType"`
	FileIDs          []string `json:"fileIds"`
	TargetFolderID   string   `json:"targetFolderId"`
	ConflictStrategy string   `json:"conflictStrategy"`
}

// AsyncTaskRunner 使用受控协程与可取消上下文执行批量文件操作，避免僵尸协程与竞态。
type AsyncTaskRunner struct {
	vfsSvc          *Service
	workerSem       chan struct{}
	cancelMu        sync.Mutex
	cancels         map[string]context.CancelFunc
	gateMu          sync.RWMutex
	maintenanceGate func() (func(), bool)
	tasksWg         sync.WaitGroup
	baseCtx         context.Context
	stopAllFn       context.CancelFunc
}

// SetMaintenanceGate 注册整库恢复互斥门禁钩子，使周期异步维护巡检在恢复窗口跳过本轮并与恢复写锁互斥。
func (runner *AsyncTaskRunner) SetMaintenanceGate(gateFn func() (func(), bool)) {
	if runner == nil {
		return
	}
	runner.gateMu.Lock()
	runner.maintenanceGate = gateFn
	runner.gateMu.Unlock()
}

func (runner *AsyncTaskRunner) tryEnterMaintenanceGate() (func(), bool) {
	if runner == nil {
		return func() {}, true
	}
	runner.gateMu.RLock()
	gateFn := runner.maintenanceGate
	runner.gateMu.RUnlock()
	if gateFn == nil {
		return func() {}, true
	}
	return gateFn()
}

// NewAsyncTaskRunner 创建绑定生命周期的批量文件操作运行器，启动时自动回收崩溃遗留任务并拉起定期巡检守护。
func NewAsyncTaskRunner(parentCtx context.Context, vfsSvc *Service) *AsyncTaskRunner {
	derivedCtx, cancel := context.WithCancel(parentCtx)
	runner := &AsyncTaskRunner{
		vfsSvc:    vfsSvc,
		workerSem: make(chan struct{}, MAX_GLOBAL_ASYNC_WORKERS),
		cancels:   make(map[string]context.CancelFunc),
		baseCtx:   derivedCtx,
		stopAllFn: cancel,
	}
	if vfsSvc != nil && vfsSvc.pool != nil {
		if _, err := runner.RecoverInterruptedOperations(derivedCtx); err != nil {
			slog.Warn("recover interrupted async operations on startup failed", "err", err)
		}
		runner.tasksWg.Add(1)
		go runner.runMaintenanceLoop(derivedCtx, ASYNC_OP_SWEEP_INTERVAL)
	}
	return runner
}

// Shutdown 取消所有运行中异步任务并等待全部 worker 确定性退出。
func (runner *AsyncTaskRunner) Shutdown() {
	runner.stopAllFn()
	runner.tasksWg.Wait()
}

// CancelUserOperations 取消指定用户所有运行中及排队中的非 chunk_upload 异步任务并收敛为 failed。
func (runner *AsyncTaskRunner) CancelUserOperations(userID string) {
	if runner == nil {
		return
	}
	cancelCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	runner.CancelActiveOperationsForUser(cancelCtx, userID, "cancelled due to account termination")
}

// CancelAllOperations 取消全局所有在途非 chunk_upload 异步任务并收敛为 failed（供整库恢复等全局重置场景复用）。
func (runner *AsyncTaskRunner) CancelAllOperations() {
	if runner == nil || runner.vfsSvc == nil || runner.vfsSvc.pool == nil {
		return
	}
	cancelCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	const cancelAllSQL = `
UPDATE async_operations
SET status = 'failed',
    progress = 0,
    result_url = '',
    error_text = 'cancelled globally',
    updated_at = NOW()
WHERE op_type <> 'chunk_upload'
  AND status IN ('created', 'pending', 'running')
RETURNING id::text`
	if _, err := runner.queryAndRemoveArchives(cancelCtx, cancelAllSQL); err != nil {
		slog.Warn("cancel all async operations db update warning", "err", err)
	}
	runner.cancelAllInMemoryContexts()
}

func (runner *AsyncTaskRunner) cancelAllInMemoryContexts() {
	runner.cancelMu.Lock()
	activeFns := make([]context.CancelFunc, 0, len(runner.cancels))
	for _, cancelFn := range runner.cancels {
		if cancelFn != nil {
			activeFns = append(activeFns, cancelFn)
		}
	}
	runner.cancels = make(map[string]context.CancelFunc)
	runner.cancelMu.Unlock()
	for _, fn := range activeFns {
		fn()
	}
}

// SubmitOperation 创建 async_operations 记录（实施单用户全类型活跃任务与全局 worker 并发上限控制）并投递至受控后台协程执行。
func (runner *AsyncTaskRunner) SubmitOperation(ctx context.Context, actor AccessContext, input SubmitBulkOpInput) (AsyncOperationRecord, error) {
	if !actor.IsAuthenticated {
		return AsyncOperationRecord{}, apperr.Unauthorized("authentication required")
	}
	if !isAllowedBulkOpType(input.OpType) {
		return AsyncOperationRecord{}, apperr.BadRequest("unsupported async opType: " + input.OpType)
	}
	opCtx, opCancel := context.WithCancel(runner.baseCtx)
	rec, err := runner.insertBulkOperationRow(ctx, actor.UserID, input, opCancel)
	if err != nil {
		opCancel()
		if rec.ID != "" {
			runner.unregisterCancel(rec.ID)
		}
		return AsyncOperationRecord{}, err
	}
	runner.tasksWg.Add(1)
	go runner.executeOperationWorker(opCtx, rec.ID, actor, input)
	return rec, nil
}

func (runner *AsyncTaskRunner) insertBulkOperationRow(
	ctx context.Context,
	ownerUserID string,
	input SubmitBulkOpInput,
	opCancel context.CancelFunc,
) (AsyncOperationRecord, error) {
	payloadBytes, err := json.Marshal(input)
	if err != nil {
		return AsyncOperationRecord{}, apperr.Internal("vfs.SubmitOperation marshal", err)
	}
	rec := AsyncOperationRecord{OpType: input.OpType, Status: "created", Progress: 0}
	txErr := db.WithTx(ctx, runner.vfsSvc.pool, func(tx pgx.Tx) error {
		if err := verifyActiveUserOpsQuotaInTx(ctx, tx, ownerUserID, input.OpType); err != nil {
			return err
		}
		const insertSQL = `
INSERT INTO async_operations (owner_id, op_type, status, progress, payload_json)
VALUES ($1::uuid, $2, 'created', 0, $3::jsonb)
RETURNING id::text, created_at, updated_at`
		if err := tx.QueryRow(ctx, insertSQL, ownerUserID, input.OpType, string(payloadBytes)).Scan(
			&rec.ID, &rec.CreatedAt, &rec.UpdatedAt,
		); err != nil {
			return apperr.Internal("vfs.SubmitOperation insert", err)
		}
		runner.registerCancel(rec.ID, opCancel)
		return nil
	})
	return rec, txErr
}

func verifyActiveUserOpsQuotaInTx(ctx context.Context, tx pgx.Tx, ownerUserID string, opType string) error {
	if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(hashtext($1))", "async_op:"+ownerUserID); err != nil {
		return apperr.Internal("vfs.verifyActiveUserOpsQuotaInTx lock", err)
	}
	var activeTotal int
	const totalSQL = `
SELECT COUNT(*) FROM async_operations
WHERE owner_id = $1::uuid
  AND op_type <> 'chunk_upload'
  AND status IN ('created', 'pending', 'running')`
	if err := tx.QueryRow(ctx, totalSQL, ownerUserID).Scan(&activeTotal); err != nil {
		return apperr.Internal("vfs.verifyActiveUserOpsQuotaInTx count", err)
	}
	if activeTotal >= MAX_ACTIVE_OPS_PER_USER {
		return apperr.TooManyRequests("too many concurrent async tasks; please wait for active operations to finish")
	}
	if opType == "archive_zip" || opType == "bulk_download" {
		return verifyActiveZipQuotaInTx(ctx, tx, ownerUserID)
	}
	return nil
}

func verifyActiveZipQuotaInTx(ctx context.Context, tx pgx.Tx, ownerUserID string) error {
	if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(hashtext($1))", "zip_op:"+ownerUserID); err != nil {
		return apperr.Internal("vfs.verifyActiveZipQuotaInTx lock", err)
	}
	var activeCount int
	const countSQL = `
SELECT COUNT(*) FROM async_operations
WHERE owner_id = $1::uuid
  AND op_type IN ('archive_zip', 'bulk_download')
  AND status IN ('created', 'pending', 'running')`
	if err := tx.QueryRow(ctx, countSQL, ownerUserID).Scan(&activeCount); err != nil {
		return apperr.Internal("vfs.verifyActiveZipQuotaInTx count", err)
	}
	if activeCount >= MAX_ACTIVE_ZIP_OPS_PER_USER {
		return apperr.TooManyRequests("too many concurrent archive packaging tasks; please wait for active bundles to finish")
	}
	return nil
}

func isAllowedBulkOpType(opType string) bool {
	switch opType {
	case "move", "copy", "delete", "empty_trash", "bulk_download", "archive_zip", "restore", "purge":
		return true
	default:
		return false
	}
}

// CancelOperation 实时触发指定异步任务的取消信号并更新状态为 cancelled（临时文件交由 worker 关闭句柄后 defer 安全清理）。
func (runner *AsyncTaskRunner) CancelOperation(ctx context.Context, actor AccessContext, opID string) error {
	var ownerID string
	if err := runner.vfsSvc.pool.QueryRow(ctx, "SELECT COALESCE(owner_id::text, '') FROM async_operations WHERE id = $1::uuid", opID).Scan(&ownerID); err != nil {
		return apperr.NotFound("async operation not found")
	}
	if ownerID != actor.UserID {
		return apperr.Forbidden("cannot cancel another user's async operation")
	}
	if _, err := runner.vfsSvc.pool.Exec(ctx,
		"UPDATE async_operations SET status = 'cancelled', result_url = '', error_text = 'operation cancelled', updated_at = NOW() WHERE id = $1::uuid AND status IN ('created', 'pending', 'running')",
		opID,
	); err != nil {
		return apperr.Internal("vfs.CancelOperation update status", err)
	}
	runner.cancelMu.Lock()
	cancelFn, hasCancel := runner.cancels[opID]
	runner.cancelMu.Unlock()
	if hasCancel {
		cancelFn()
		return nil
	}
	runner.removeTempArchiveIfPresent(opID)
	return nil
}

// ListOperations 查询当前用户的活跃与未消费异步任务，并将已完成任务执行 Read-Once 消费标记。
func (runner *AsyncTaskRunner) ListOperations(ctx context.Context, actor AccessContext) ([]AsyncOperationRecord, error) {
	rows, err := runner.vfsSvc.pool.Query(ctx, `
SELECT id::text, op_type, status, progress, result_url, error_text, is_consumed, created_at, updated_at
FROM async_operations
WHERE owner_id = $1::uuid AND op_type <> 'chunk_upload'
  AND (is_consumed = FALSE OR status IN ('created', 'running'))
ORDER BY created_at DESC LIMIT 30`, actor.UserID)
	if err != nil {
		return nil, apperr.Internal("vfs.ListOperations query", err)
	}
	defer rows.Close()

	list := make([]AsyncOperationRecord, 0)
	var finishedIDs []string
	for rows.Next() {
		var rec AsyncOperationRecord
		if err := rows.Scan(
			&rec.ID, &rec.OpType, &rec.Status, &rec.Progress, &rec.ResultURL,
			&rec.ErrorText, &rec.IsConsumed, &rec.CreatedAt, &rec.UpdatedAt,
		); err != nil {
			return nil, apperr.Internal("vfs.ListOperations scan", err)
		}
		if rec.Status == "completed" || rec.Status == "failed" || rec.Status == "cancelled" {
			finishedIDs = append(finishedIDs, rec.ID)
		}
		list = append(list, rec)
	}
	for _, doneID := range finishedIDs {
		if _, markErr := runner.vfsSvc.pool.Exec(ctx, "UPDATE async_operations SET is_consumed = TRUE WHERE id = $1::uuid", doneID); markErr != nil {
			slog.Warn("mark async op consumed failed", "opId", doneID, "err", markErr)
		}
	}
	return list, rows.Err()
}

func (runner *AsyncTaskRunner) executeOperationWorker(
	opCtx context.Context,
	opID string,
	actor AccessContext,
	input SubmitBulkOpInput,
) {
	defer runner.tasksWg.Done()
	defer runner.unregisterCancel(opID)
	defer runner.cleanupCancelledArchiveOnExit(opCtx, opID)

	if !runner.acquireWorkerSlot(opCtx) {
		runner.markOperationCancelled(opID)
		return
	}
	defer runner.releaseWorkerSlot()

	if opCtx.Err() != nil || !runner.claimOperationRunning(opID) {
		return
	}
	liveActor, authErr := runner.revalidateOperationActor(opCtx, actor, input.OpType)
	if authErr != nil {
		if opCtx.Err() != nil {
			runner.markOperationCancelled(opID)
			return
		}
		runner.updateOpState(opID, "failed", 0, "", authErr.Error())
		return
	}
	resultURL, execErr := runner.dispatchTaskByType(opCtx, opID, liveActor, input)
	if opCtx.Err() != nil {
		runner.markOperationCancelled(opID)
		return
	}
	if execErr != nil {
		runner.updateOpState(opID, "failed", 0, "", execErr.Error())
		return
	}
	runner.updateOpState(opID, "completed", 100, resultURL, "")
}

func (runner *AsyncTaskRunner) acquireWorkerSlot(opCtx context.Context) bool {
	if runner.workerSem == nil {
		return opCtx.Err() == nil
	}
	select {
	case runner.workerSem <- struct{}{}:
		return true
	case <-opCtx.Done():
		return false
	}
}

func (runner *AsyncTaskRunner) releaseWorkerSlot() {
	if runner.workerSem != nil {
		<-runner.workerSem
	}
}

func (runner *AsyncTaskRunner) claimOperationRunning(opID string) bool {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	cmdTag, err := runner.vfsSvc.pool.Exec(ctx,
		"UPDATE async_operations SET status = 'running', progress = 5, updated_at = NOW() WHERE id = $1::uuid AND status IN ('created', 'pending')",
		opID,
	)
	if err != nil {
		slog.Warn("claim async_operations running failed", "opId", opID, "err", err)
		return false
	}
	return cmdTag.RowsAffected() == 1
}

func (runner *AsyncTaskRunner) cleanupCancelledArchiveOnExit(opCtx context.Context, opID string) {
	if opCtx.Err() != nil || runner.isOperationCancelledInDB(opID) {
		runner.removeTempArchiveIfPresent(opID)
	}
}

func (runner *AsyncTaskRunner) isOperationCancelledInDB(opID string) bool {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	var currentStatus string
	if err := runner.vfsSvc.pool.QueryRow(ctx, "SELECT status FROM async_operations WHERE id = $1::uuid", opID).Scan(&currentStatus); err != nil {
		return false
	}
	return currentStatus == "cancelled" || currentStatus == "failed"
}

func (runner *AsyncTaskRunner) removeTempArchiveIfPresent(opID string) {
	if runner.vfsSvc != nil && runner.vfsSvc.blobStore != nil {
		runner.vfsSvc.blobStore.RemoveTempArchive(opID)
	}
}

func (runner *AsyncTaskRunner) markOperationCancelled(opID string) {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if _, err := runner.vfsSvc.pool.Exec(ctx,
		"UPDATE async_operations SET status = 'cancelled', progress = 0, result_url = '', error_text = 'operation cancelled', updated_at = NOW() WHERE id = $1::uuid AND status IN ('created', 'pending', 'running')",
		opID,
	); err != nil {
		slog.Warn("mark async_operations cancelled failed", "opId", opID, "err", err)
	}
}

func (runner *AsyncTaskRunner) dispatchTaskByType(
	opCtx context.Context,
	opID string,
	actor AccessContext,
	input SubmitBulkOpInput,
) (string, error) {
	strategy := normalizeBulkConflictStrategy(input.ConflictStrategy)
	switch input.OpType {
	case "delete":
		return "", runner.runBatchDelete(opCtx, opID, actor, input.FileIDs)
	case "move":
		return "", runner.runBatchMove(opCtx, opID, actor, input.FileIDs, input.TargetFolderID, strategy)
	case "copy":
		return "", runner.runBatchCopy(opCtx, opID, actor, input.FileIDs, input.TargetFolderID, strategy)
	case "restore":
		return "", runner.runBatchRestore(opCtx, opID, actor, input.FileIDs, input.TargetFolderID)
	case "purge":
		return "", runner.runBatchPurge(opCtx, opID, actor, input.FileIDs)
	case "empty_trash":
		return "", runner.runEmptyTrash(opCtx, actor)
	case "bulk_download", "archive_zip":
		return runner.runBulkZipArchive(opCtx, opID, actor, input.FileIDs)
	default:
		return "", apperr.BadRequest("unsupported opType")
	}
}

func normalizeBulkConflictStrategy(rawStrategy string) string {
	switch strings.ToLower(strings.TrimSpace(rawStrategy)) {
	case "overwrite":
		return "overwrite"
	case "skip":
		return "skip"
	default:
		return "duplicate"
	}
}

func (runner *AsyncTaskRunner) runBatchDelete(opCtx context.Context, opID string, actor AccessContext, entryIDs []string) error {
	filteredIDs := runner.filterRedundantDescendantIDs(opCtx, entryIDs)
	lastFlush := time.Now()
	total := len(filteredIDs)
	for idx, entryID := range filteredIDs {
		liveActor, authErr := runner.revalidateOperationActor(opCtx, actor, "delete")
		if authErr != nil {
			return authErr
		}
		if err := runner.deleteSingleEntryByID(opCtx, liveActor, entryID); err != nil {
			return err
		}
		runner.throttledProgress(opID, idx+1, total, &lastFlush)
	}
	return nil
}

func (runner *AsyncTaskRunner) deleteSingleEntryByID(ctx context.Context, actor AccessContext, entryID string) error {
	if _, err := loadFileByID(ctx, runner.vfsSvc.pool, entryID, actor.UserID); err == nil {
		return runner.vfsSvc.DeleteFile(ctx, actor, entryID)
	}
	if _, err := loadFolderByID(ctx, runner.vfsSvc.pool, entryID, actor.UserID); err == nil {
		return runner.vfsSvc.DeleteFolder(ctx, actor, entryID)
	}
	return apperr.NotFound("entry not found: " + entryID)
}

func (runner *AsyncTaskRunner) runBatchMove(
	opCtx context.Context,
	opID string,
	actor AccessContext,
	entryIDs []string,
	targetFolderID string,
	conflictStrategy string,
) error {
	filteredIDs := runner.filterRedundantDescendantIDs(opCtx, entryIDs)
	lastFlush := time.Now()
	total := len(filteredIDs)
	for idx, entryID := range filteredIDs {
		liveActor, authErr := runner.revalidateOperationActor(opCtx, actor, "move")
		if authErr != nil {
			return authErr
		}
		if err := runner.moveSingleEntryToFolder(opCtx, liveActor, entryID, targetFolderID, conflictStrategy); err != nil {
			return err
		}
		runner.throttledProgress(opID, idx+1, total, &lastFlush)
	}
	return nil
}

func (runner *AsyncTaskRunner) runBatchCopy(
	opCtx context.Context,
	opID string,
	actor AccessContext,
	entryIDs []string,
	targetFolderID string,
	conflictStrategy string,
) error {
	filteredIDs := runner.filterRedundantDescendantIDs(opCtx, entryIDs)
	lastFlush := time.Now()
	total := len(filteredIDs)
	for idx, entryID := range filteredIDs {
		liveActor, authErr := runner.revalidateOperationActor(opCtx, actor, "copy")
		if authErr != nil {
			return authErr
		}
		if err := runner.copySingleFileToFolder(opCtx, liveActor, entryID, targetFolderID, conflictStrategy); err != nil {
			return err
		}
		runner.throttledProgress(opID, idx+1, total, &lastFlush)
	}
	return nil
}

func (runner *AsyncTaskRunner) runBatchRestore(
	opCtx context.Context,
	opID string,
	actor AccessContext,
	entryIDs []string,
	targetFolderID string,
) error {
	filteredIDs := runner.filterRedundantDescendantIDs(opCtx, entryIDs)
	lastFlush := time.Now()
	total := len(filteredIDs)
	for idx, entryID := range filteredIDs {
		liveActor, authErr := runner.revalidateOperationActor(opCtx, actor, "restore")
		if authErr != nil {
			return authErr
		}
		if err := runner.restoreSingleTrashEntry(opCtx, liveActor, entryID, targetFolderID, idx > 0); err != nil {
			return err
		}
		runner.throttledProgress(opID, idx+1, total, &lastFlush)
	}
	return nil
}

func (runner *AsyncTaskRunner) restoreSingleTrashEntry(
	ctx context.Context,
	actor AccessContext,
	entryID string,
	targetFolderID string,
	allowCascadeSkip bool,
) error {
	if file, err := loadFileByID(ctx, runner.vfsSvc.pool, entryID, actor.UserID); err == nil {
		if file.RootFolderType != "trash_root" && file.OwnerID == actor.UserID {
			return nil
		}
		_, restoreErr := runner.vfsSvc.RestoreFileFromTrash(ctx, actor, entryID, targetFolderID)
		return restoreErr
	}
	if folder, err := loadFolderByID(ctx, runner.vfsSvc.pool, entryID, actor.UserID); err == nil {
		if folder.RootFolderType != "trash_root" && folder.OwnerID == actor.UserID {
			return nil
		}
		_, restoreErr := runner.vfsSvc.RestoreFolderFromTrash(ctx, actor, entryID, targetFolderID)
		return restoreErr
	}
	if allowCascadeSkip {
		return nil
	}
	return apperr.NotFound("trash entry not found: " + entryID)
}

func (runner *AsyncTaskRunner) runBatchPurge(opCtx context.Context, opID string, actor AccessContext, entryIDs []string) error {
	filteredIDs := runner.filterRedundantDescendantIDs(opCtx, entryIDs)
	lastFlush := time.Now()
	total := len(filteredIDs)
	for idx, entryID := range filteredIDs {
		liveActor, authErr := runner.revalidateOperationActor(opCtx, actor, "purge")
		if authErr != nil {
			return authErr
		}
		if err := runner.purgeSingleTrashEntry(opCtx, liveActor, entryID, idx > 0); err != nil {
			return err
		}
		runner.throttledProgress(opID, idx+1, total, &lastFlush)
	}
	return nil
}

func (runner *AsyncTaskRunner) purgeSingleTrashEntry(ctx context.Context, actor AccessContext, entryID string, allowCascadeSkip bool) error {
	if _, err := loadFileByID(ctx, runner.vfsSvc.pool, entryID, actor.UserID); err == nil {
		return runner.vfsSvc.PurgeTrashEntry(ctx, actor, "file", entryID)
	}
	if _, err := loadFolderByID(ctx, runner.vfsSvc.pool, entryID, actor.UserID); err == nil {
		return runner.vfsSvc.PurgeTrashEntry(ctx, actor, "folder", entryID)
	}
	if allowCascadeSkip {
		return nil
	}
	return apperr.NotFound("trash entry not found: " + entryID)
}

// runBulkZipArchive 在 tmp/archives/{opId}.zip 流式写入打包归档，不驻留内存或污染永久 objects/。
func (runner *AsyncTaskRunner) runBulkZipArchive(
	opCtx context.Context,
	opID string,
	actor AccessContext,
	entryIDs []string,
) (string, error) {
	filteredIDs := runner.filterRedundantDescendantIDs(opCtx, entryIDs)
	archivePath, outFile, err := runner.vfsSvc.blobStore.CreateTempArchiveFile(opID)
	if err != nil {
		return "", apperr.Internal("vfs.runBulkZipArchive create temp zip", err)
	}
	if err := runner.streamEntriesIntoZipFile(opCtx, opID, outFile, actor, filteredIDs); err != nil {
		if closeErr := outFile.Close(); closeErr != nil {
			slog.Warn("close failed temp zip", "err", closeErr)
		}
		if rmErr := os.Remove(archivePath); rmErr != nil && !os.IsNotExist(rmErr) {
			slog.Warn("remove failed temp zip", "err", rmErr)
		}
		return "", err
	}
	if closeErr := outFile.Close(); closeErr != nil {
		return "", apperr.Internal("vfs.runBulkZipArchive close zip file", closeErr)
	}
	return "/api/v1/ops/" + opID + "/download", nil
}

func (runner *AsyncTaskRunner) streamEntriesIntoZipFile(
	opCtx context.Context,
	opID string,
	outFile *os.File,
	actor AccessContext,
	filteredIDs []string,
) error {
	zipWriter := zip.NewWriter(outFile)
	lastFlush := time.Now()
	usedPaths := make(map[string]bool)
	writtenBytes := int64(0)
	for idx, entryID := range filteredIDs {
		if opCtx.Err() != nil {
			return opCtx.Err()
		}
		liveActor, authErr := runner.revalidateOperationActor(opCtx, actor, "archive_zip")
		if authErr != nil {
			return authErr
		}
		if err := runner.appendEntryToZip(opCtx, zipWriter, liveActor, entryID, "", usedPaths, &writtenBytes); err != nil {
			return err
		}
		runner.throttledProgress(opID, idx+1, len(filteredIDs), &lastFlush)
	}
	if err := zipWriter.Close(); err != nil {
		return apperr.Internal("vfs.streamEntriesIntoZipFile finalize zip", err)
	}
	return nil
}

func (runner *AsyncTaskRunner) throttledProgress(opID string, done int, total int, lastFlush *time.Time) {
	if total <= 0 || time.Since(*lastFlush) < PROGRESS_THROTTLE_INTERVAL {
		return
	}
	*lastFlush = time.Now()
	pct := (done * 95) / total
	runner.updateOpState(opID, "running", pct, "", "")
}

func (runner *AsyncTaskRunner) updateOpState(opID string, status string, progress int, resultURL string, errText string) {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if _, err := runner.vfsSvc.pool.Exec(ctx, `
UPDATE async_operations
SET status = $1, progress = $2, result_url = $3, error_text = $4, updated_at = NOW()
WHERE id = $5::uuid AND status <> 'cancelled'`, status, progress, resultURL, errText, opID); err != nil {
		slog.Warn("update async_operations failed", "opId", opID, "err", err)
	}
}

func (runner *AsyncTaskRunner) registerCancel(opID string, cancelFn context.CancelFunc) {
	runner.cancelMu.Lock()
	defer runner.cancelMu.Unlock()
	runner.cancels[opID] = cancelFn
}

func (runner *AsyncTaskRunner) unregisterCancel(opID string) {
	runner.cancelMu.Lock()
	defer runner.cancelMu.Unlock()
	delete(runner.cancels, opID)
}
