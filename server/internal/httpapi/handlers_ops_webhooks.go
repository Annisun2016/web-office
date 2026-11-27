package httpapi

import (
	"context"
	"log/slog"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/auth"
	"weboffice/docspace-server/internal/vfs"
	"weboffice/docspace-server/internal/webhooks"
)

const AUDIT_RETENTION_SWEEP_INTERVAL = 6 * time.Hour

func (srv *Server) dispatchWebhookBounded(trigger string, payload map[string]any) {
	if srv.webhookSvc == nil {
		return
	}
	srv.webhookSvc.EnqueueEvent(trigger, payload)
}

// RunAuditRetentionDaemon 启动后立即清理一次，并每 6 小时按 portal_settings.audit_retention_days 清理超期审计、登录与 Webhook 投递流水。
func (srv *Server) RunAuditRetentionDaemon(ctx context.Context) error {
	srv.SweepExpiredAuditAndLoginEvents(ctx)
	ticker := time.NewTicker(AUDIT_RETENTION_SWEEP_INTERVAL)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return nil
		case <-ticker.C:
			srv.SweepExpiredAuditAndLoginEvents(ctx)
		}
	}
}

// RunGuardedVDRLifetimeSweep 在 restoreGate 读锁保护下执行单轮 VDR 到期销毁巡检（恢复期间安全跳过并返回 skipped=true）。
func (srv *Server) RunGuardedVDRLifetimeSweep(ctx context.Context, now time.Time) (bool, error) {
	if srv == nil || srv.vfsSvc == nil {
		return true, nil
	}
	releaseGate, ok := srv.TryEnterBackgroundTask()
	if !ok {
		return true, nil
	}
	defer releaseGate()
	_, err := srv.vfsSvc.SweepExpiredVDRFiles(ctx, now)
	return false, err
}

// RunGuardedStorageAndGovernanceSweep 在 restoreGate 读锁保护下执行单轮孤儿分片/归档清理与治理记录清理（恢复期间安全跳过并返回 skipped=true）。
func (srv *Server) RunGuardedStorageAndGovernanceSweep(
	ctx context.Context,
	now time.Time,
	uploadPartMaxAge time.Duration,
	tempArchiveMaxAge time.Duration,
) (bool, error) {
	if srv == nil || srv.vfsSvc == nil {
		return true, nil
	}
	releaseGate, ok := srv.TryEnterBackgroundTask()
	if !ok {
		return true, nil
	}
	defer releaseGate()
	if _, _, err := srv.vfsSvc.CleanupExpiredStorageArtifacts(ctx, uploadPartMaxAge, tempArchiveMaxAge); err != nil {
		return false, err
	}
	_, err := srv.vfsSvc.SweepExpiredGovernanceData(ctx, now)
	return false, err
}

const sweepExpiredAuditEventsSQL = `
DELETE FROM audit_events
WHERE created_at < NOW() - make_interval(days => $1)
  AND NOT (
      action = 'room.remove_user'
      AND EXISTS (
          SELECT 1 FROM folders rm
          WHERE rm.id = COALESCE(audit_events.room_id, audit_events.entry_id)
      )
  )`

// SweepExpiredAuditAndLoginEvents 读取 audit_retention_days（>0 时生效）并删除超期的 audit_events（永久豁免存活房间踢人黑名单）、login_events 与 webhook_deliveries。
func (srv *Server) SweepExpiredAuditAndLoginEvents(ctx context.Context) {
	if srv == nil || srv.pool == nil {
		return
	}
	releaseGate, ok := srv.TryEnterBackgroundTask()
	if !ok {
		return
	}
	defer releaseGate()
	var retentionDays int
	if err := srv.pool.QueryRow(ctx, "SELECT COALESCE(audit_retention_days, 0) FROM portal_settings WHERE singleton_id = 1").Scan(&retentionDays); err != nil || retentionDays <= 0 {
		return
	}
	if _, err := srv.pool.Exec(ctx, sweepExpiredAuditEventsSQL, retentionDays); err != nil {
		slog.Warn("sweep expired audit_events warning", "err", err)
	}
	const loginDelSQL = `DELETE FROM login_events WHERE created_at < NOW() - make_interval(days => $1)`
	if _, err := srv.pool.Exec(ctx, loginDelSQL, retentionDays); err != nil {
		slog.Warn("sweep expired login_events warning", "err", err)
	}
	const webhookDelSQL = `DELETE FROM webhook_deliveries WHERE created_at < NOW() - make_interval(days => $1)`
	if _, err := srv.pool.Exec(ctx, webhookDelSQL, retentionDays); err != nil {
		slog.Warn("sweep expired webhook_deliveries warning", "err", err)
	}
}

func (srv *Server) handleSubmitAsyncOp(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	if srv.opRunner == nil {
		writeAppError(writer, apperr.Internal("async runner not initialized", nil))
		return
	}
	var input vfs.SubmitBulkOpInput
	if err := decodeJSONBody(writer, req, &input); err != nil {
		writeAppError(writer, err)
		return
	}
	actor := srv.buildVFSAccessContext(req, &caller)
	rec, err := srv.opRunner.SubmitOperation(req.Context(), actor, input)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusAccepted, rec)
}

func (srv *Server) handleListAsyncOps(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	if srv.opRunner == nil {
		writeJSONSuccess(writer, http.StatusOK, []vfs.AsyncOperationRecord{})
		return
	}
	actor := srv.buildVFSAccessContext(req, &caller)
	ops, err := srv.opRunner.ListOperations(req.Context(), actor)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, ops)
}

func (srv *Server) handleCancelAsyncOp(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	if srv.opRunner == nil {
		writeAppError(writer, apperr.NotFound("async runner unavailable"))
		return
	}
	opID := req.PathValue("opId")
	actor := srv.buildVFSAccessContext(req, &caller)
	if err := srv.opRunner.CancelOperation(req.Context(), actor, opID); err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"cancelled": true})
}

func (srv *Server) handleDownloadAsyncZipResult(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	extendStreamWriteDeadline(writer, LONG_STREAM_IO_TIMEOUT)
	opID := req.PathValue("opId")
	queryBlob := strings.TrimSpace(req.URL.Query().Get("blob"))
	var ownerID, opStatus, resultURL string
	var payloadRaw []byte
	const sqlText = `SELECT COALESCE(owner_id::text, ''), status, COALESCE(result_url, ''), payload_json FROM async_operations WHERE id = $1::uuid`
	if err := srv.pool.QueryRow(req.Context(), sqlText, opID).Scan(&ownerID, &opStatus, &resultURL, &payloadRaw); err != nil {
		writeAppError(writer, apperr.NotFound("async operation not found"))
		return
	}
	if ownerID != caller.UserID {
		writeAppError(writer, apperr.Forbidden("cannot download another user's archive"))
		return
	}
	boundBlobKey := extractBoundBlobKeyFromResultURL(resultURL)
	if queryBlob != "" && queryBlob != boundBlobKey {
		writeAppError(writer, apperr.Forbidden("blob parameter does not match operation archive result"))
		return
	}
	if opStatus != "completed" || strings.TrimSpace(resultURL) == "" {
		writeAppError(writer, apperr.Forbidden("archive operation is not completed or has no downloadable bundle"))
		return
	}
	if srv.vfsSvc != nil {
		actor := srv.buildVFSAccessContext(req, &caller)
		if accessErr := srv.vfsSvc.VerifyBulkArchiveDownloadAccess(req.Context(), actor, payloadRaw); accessErr != nil {
			if srv.blobStore != nil {
				srv.blobStore.RemoveTempArchive(opID)
			}
			writeAppError(writer, accessErr)
			return
		}
	}
	streamVerifiedZipArchive(writer, req, srv, opID, boundBlobKey)
}

func extractBoundBlobKeyFromResultURL(resultURL string) string {
	trimmed := strings.TrimSpace(resultURL)
	if trimmed == "" {
		return ""
	}
	parsed, err := url.Parse(trimmed)
	if err != nil {
		return ""
	}
	return strings.TrimSpace(parsed.Query().Get("blob"))
}

func streamVerifiedZipArchive(writer http.ResponseWriter, req *http.Request, srv *Server, opID string, legacyBlobKey string) {
	if srv.blobStore == nil {
		writeAppError(writer, apperr.NotFound("archive storage unavailable"))
		return
	}
	if handle, info, err := srv.blobStore.OpenTempArchive(opID); err == nil {
		defer func() {
			if closeErr := handle.Close(); closeErr != nil {
				slog.Warn("close temp zip stream failed", "err", closeErr)
			}
		}()
		writer.Header().Set("Content-Type", "application/zip")
		writer.Header().Set("Content-Disposition", `attachment; filename="docspace_bundle.zip"`)
		http.ServeContent(writer, req, "docspace_bundle.zip", info.ModTime(), handle)
		return
	}
	if legacyBlobKey == "" {
		writeAppError(writer, apperr.NotFound("temporary archive bundle not found or expired"))
		return
	}
	handle, info, err := srv.blobStore.OpenStreamWithInfo(legacyBlobKey)
	if err != nil {
		writeAppError(writer, apperr.NotFound("archive blob not found"))
		return
	}
	defer func() {
		if closeErr := handle.Close(); closeErr != nil {
			slog.Warn("close legacy zip stream failed", "err", closeErr)
		}
	}()
	writer.Header().Set("Content-Type", "application/zip")
	writer.Header().Set("Content-Disposition", `attachment; filename="docspace_bundle.zip"`)
	http.ServeContent(writer, req, "docspace_bundle.zip", info.ModTime(), handle)
}

func (srv *Server) handleCreateWebhook(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	var input webhooks.CreateWebhookInput
	if err := decodeJSONBody(writer, req, &input); err != nil {
		writeAppError(writer, err)
		return
	}
	hook, err := srv.webhookSvc.CreateWebhook(req.Context(), caller.UserID, caller.PortalType, input)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusCreated, hook)
}

func (srv *Server) handleListWebhooks(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	hooks, err := srv.webhookSvc.ListWebhooks(req.Context(), caller.PortalType)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, hooks)
}

func (srv *Server) handleDeleteWebhook(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	webhookID := req.PathValue("webhookId")
	if err := srv.webhookSvc.DeleteWebhook(req.Context(), caller.PortalType, webhookID); err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"deleted": true})
}

func (srv *Server) handlePingWebhook(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	if srv.webhookSvc == nil {
		writeAppError(writer, apperr.NotFound("webhook service unavailable"))
		return
	}
	webhookID := req.PathValue("webhookId")
	rec, err := srv.webhookSvc.PingWebhook(req.Context(), caller.PortalType, webhookID)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, rec)
}

func (srv *Server) handleListWebhookDeliveries(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	webhookID := req.PathValue("webhookId")
	list, err := srv.webhookSvc.ListDeliveries(req.Context(), caller.PortalType, webhookID)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, list)
}

func (srv *Server) handleReplayWebhookDelivery(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	rawID := req.PathValue("deliveryId")
	deliveryID, err := strconv.ParseInt(rawID, 10, 64)
	if err != nil {
		writeAppError(writer, apperr.BadRequest("invalid deliveryId"))
		return
	}
	rec, replayErr := srv.webhookSvc.ReplayDelivery(req.Context(), caller.PortalType, deliveryID)
	if replayErr != nil {
		writeAppError(writer, replayErr)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, rec)
}
