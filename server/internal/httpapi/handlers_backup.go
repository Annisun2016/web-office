package httpapi

import (
	"archive/tar"
	"compress/gzip"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/auth"
)

type backupRecordView struct {
	ID          string         `json:"id"`
	FileName    string         `json:"fileName"`
	SizeBytes   int64          `json:"sizeBytes"`
	TableCounts map[string]int `json:"tableCounts"`
	Status      string         `json:"status"`
	CreatedAt   time.Time      `json:"createdAt"`
}

type backupScheduleView struct {
	IsEnabled     bool   `json:"isEnabled"`
	IntervalHours int    `json:"intervalHours"`
	KeepCount     int    `json:"keepCount"`
	UpdatedAt     string `json:"updatedAt"`
}

func ensureBackupAdminSessionOrWildcardKey(caller auth.Principal, forbiddenMsg string) error {
	if !access.ResolvePortalCapabilities(caller.PortalType).CanManagePortal {
		return apperr.Forbidden(forbiddenMsg)
	}
	if caller.IsAPIKeyAuth && !access.HasExplicitWildcardScope(caller.APIKeyScopes) {
		return apperr.Forbidden("整库备份与恢复仅允许交互式管理员会话或显式持有 * 通配权限的管理员密钥操作")
	}
	return nil
}

func (srv *Server) handleListBackups(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	if err := ensureBackupAdminSessionOrWildcardKey(caller, "only portal owner or admin can view backups"); err != nil {
		writeAppError(writer, err)
		return
	}
	schedule, err := srv.loadBackupSchedule(req.Context())
	if err != nil {
		writeAppError(writer, err)
		return
	}
	rows, err := srv.pool.Query(req.Context(), `
SELECT id::text, file_name, size_bytes, table_counts_json, status, created_at
FROM portal_backups ORDER BY created_at DESC LIMIT 50`)
	if err != nil {
		writeAppError(writer, apperr.Internal("httpapi.handleListBackups query", err))
		return
	}
	defer rows.Close()
	items := make([]backupRecordView, 0)
	for rows.Next() {
		var rec backupRecordView
		var countsRaw []byte
		if scanErr := rows.Scan(&rec.ID, &rec.FileName, &rec.SizeBytes, &countsRaw, &rec.Status, &rec.CreatedAt); scanErr != nil {
			writeAppError(writer, apperr.Internal("httpapi.handleListBackups scan", scanErr))
			return
		}
		rec.TableCounts = map[string]int{}
		if err := json.Unmarshal(countsRaw, &rec.TableCounts); err != nil {
			rec.TableCounts = map[string]int{}
		}
		items = append(items, rec)
	}
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"schedule": schedule, "backups": items})
}

func (srv *Server) handleUpdateBackupSchedule(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	if err := ensureBackupAdminSessionOrWildcardKey(caller, "only portal owner or admin can update backup schedule"); err != nil {
		writeAppError(writer, err)
		return
	}
	var input struct {
		IsEnabled     bool `json:"isEnabled"`
		IntervalHours int  `json:"intervalHours"`
		KeepCount     int  `json:"keepCount"`
	}
	if err := decodeJSONBody(writer, req, &input); err != nil {
		writeAppError(writer, err)
		return
	}
	if input.IntervalHours < 1 {
		input.IntervalHours = 24
	}
	if input.KeepCount < 1 {
		input.KeepCount = 7
	}
	if _, err := srv.pool.Exec(req.Context(), `
UPDATE backup_schedule_settings
SET is_enabled = $1, interval_hours = $2, keep_count = $3, updated_at = NOW()
WHERE singleton_id = 1`, input.IsEnabled, input.IntervalHours, input.KeepCount); err != nil {
		writeAppError(writer, apperr.Internal("httpapi.handleUpdateBackupSchedule update", err))
		return
	}
	schedule, err := srv.loadBackupSchedule(req.Context())
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, schedule)
}

func (srv *Server) handleCreateBackup(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	if err := ensureBackupAdminSessionOrWildcardKey(caller, "only portal owner or admin can create backups"); err != nil {
		writeAppError(writer, err)
		return
	}
	extendStreamWriteDeadline(writer, LONG_STREAM_IO_TIMEOUT)
	srv.backupMu.Lock()
	defer srv.backupMu.Unlock()

	backupDir := filepath.Join(srv.cfg.StorageRootDir, "backups")
	if err := os.MkdirAll(backupDir, 0o750); err != nil {
		writeAppError(writer, apperr.Internal("httpapi.handleCreateBackup mkdir", err))
		return
	}
	fileName := buildUniqueBackupFileName("docspace_backup")
	archivePath := filepath.Join(backupDir, fileName)
	counts, sizeBytes, err := srv.buildBackupTarGzArchive(req.Context(), archivePath)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	rec, insErr := srv.insertManualBackupRecord(req.Context(), fileName, archivePath, sizeBytes, counts, caller.UserID)
	if insErr != nil {
		removeFileQuietly(archivePath)
		writeAppError(writer, insErr)
		return
	}
	srv.recordBackupAuditImmutable(req.Context(), caller, "backup.create", rec.ID, extractClientIP(req), map[string]any{
		"fileName": rec.FileName, "sizeBytes": rec.SizeBytes,
	})
	writeJSONSuccess(writer, http.StatusCreated, rec)
}

func (srv *Server) insertManualBackupRecord(
	ctx context.Context,
	fileName string,
	archivePath string,
	sizeBytes int64,
	counts map[string]int,
	creatorID string,
) (backupRecordView, error) {
	countsJSON, marshalErr := json.Marshal(counts)
	if marshalErr != nil {
		countsJSON = []byte("{}")
	}
	var rec backupRecordView
	const insertSQL = `
INSERT INTO portal_backups (file_name, archive_path, size_bytes, table_counts_json, status, created_by)
VALUES ($1, $2, $3, $4::jsonb, 'completed', $5::uuid)
RETURNING id::text, file_name, size_bytes, status, created_at`
	if err := srv.pool.QueryRow(ctx, insertSQL, fileName, archivePath, sizeBytes, string(countsJSON), creatorID).Scan(
		&rec.ID, &rec.FileName, &rec.SizeBytes, &rec.Status, &rec.CreatedAt,
	); err != nil {
		return backupRecordView{}, apperr.Internal("httpapi.handleCreateBackup insert", err)
	}
	rec.TableCounts = counts
	return rec, nil
}

func (srv *Server) handleDownloadBackup(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	if err := ensureBackupAdminSessionOrWildcardKey(caller, "only portal owner or admin can download backups"); err != nil {
		writeAppError(writer, err)
		return
	}
	backupID := req.PathValue("backupId")
	var fileName, archivePath string
	if err := srv.pool.QueryRow(req.Context(), "SELECT file_name, archive_path FROM portal_backups WHERE id = $1::uuid", backupID).Scan(&fileName, &archivePath); err != nil {
		writeAppError(writer, apperr.NotFound("backup archive not found"))
		return
	}
	handle, err := os.Open(archivePath)
	if err != nil {
		writeAppError(writer, apperr.NotFound("backup file missing on disk"))
		return
	}
	defer handle.Close()
	extendStreamWriteDeadline(writer, LONG_STREAM_IO_TIMEOUT)
	writer.Header().Set("Content-Type", "application/gzip")
	writer.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=%q", fileName))
	writer.WriteHeader(http.StatusOK)
	if _, copyErr := io.Copy(writer, handle); copyErr != nil {
		slog.Debug("backup download stream interrupted", "err", copyErr)
	}
}

func (srv *Server) handleDeleteBackup(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	if err := ensureBackupAdminSessionOrWildcardKey(caller, "only portal owner or admin can delete backups"); err != nil {
		writeAppError(writer, err)
		return
	}
	srv.backupMu.Lock()
	defer srv.backupMu.Unlock()

	backupID := req.PathValue("backupId")
	var fileName, archivePath string
	const delSQL = "DELETE FROM portal_backups WHERE id = $1::uuid RETURNING file_name, archive_path"
	if err := srv.pool.QueryRow(req.Context(), delSQL, backupID).Scan(&fileName, &archivePath); err != nil {
		writeAppError(writer, apperr.NotFound("backup record not found"))
		return
	}
	if removeErr := os.Remove(archivePath); removeErr != nil && !os.IsNotExist(removeErr) {
		writeAppError(writer, apperr.Internal("httpapi.handleDeleteBackup remove file", removeErr))
		return
	}
	srv.recordBackupAuditImmutable(req.Context(), caller, "backup.delete", backupID, extractClientIP(req), map[string]any{
		"fileName": fileName,
	})
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"deleted": true})
}

func (srv *Server) handleRestoreBackupUpload(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	if err := ensureBackupAdminSessionOrWildcardKey(caller, "only portal owner or admin can restore backups"); err != nil {
		writeAppError(writer, err)
		return
	}
	extendStreamReadWriteDeadlines(writer, LONG_STREAM_IO_TIMEOUT, LONG_STREAM_IO_TIMEOUT)
	srv.backupMu.Lock()
	defer srv.backupMu.Unlock()

	req.Body = http.MaxBytesReader(writer, req.Body, MAX_BACKUP_UPLOAD_STREAM_BYTES)
	defer closeRequestBody(req.Body)

	snapshotRaw, restoredBlobs, stagingDir, prepErr := srv.unpackRestoreUploadToStaging(req.Body)
	if stagingDir != "" {
		defer removeAllQuietly(stagingDir)
	}
	if prepErr != nil {
		writeAppError(writer, prepErr)
		return
	}
	if err := validateRestoreSnapshotTablesJSON(snapshotRaw); err != nil {
		writeAppError(writer, err)
		return
	}
	restoredRows, restoreErr := srv.executeGatedSnapshotRestore(req.Context(), snapshotRaw, stagingDir)
	if restoreErr != nil {
		writeAppError(writer, restoreErr)
		return
	}
	srv.recordBackupAuditImmutable(req.Context(), caller, "backup.restore", "", extractClientIP(req), map[string]any{
		"restoredBlobs": restoredBlobs, "restoredRows": restoredRows,
		"operatorUserId": caller.UserID, "operatorEmail": caller.Email,
	})
	writeJSONSuccess(writer, http.StatusOK, map[string]any{
		"restored": true, "restoredBlobs": restoredBlobs, "restoredRows": restoredRows,
		"verifiedAt": time.Now().UTC().Format(time.RFC3339),
	})
}

func validateRestoreSnapshotTablesJSON(snapshotRaw []byte) error {
	var preview struct {
		Tables map[string]json.RawMessage `json:"tables"`
	}
	if err := json.Unmarshal(snapshotRaw, &preview); err != nil || len(preview.Tables) == 0 {
		return apperr.BadRequest("invalid or empty metadata_snapshot.json tables payload")
	}
	var portalRows []json.RawMessage
	if err := json.Unmarshal(preview.Tables["portal_settings"], &portalRows); err != nil || len(portalRows) == 0 {
		return apperr.BadRequest("backup snapshot missing valid portal_settings singleton row")
	}
	var userRows []struct {
		PortalType string `json:"portal_type"`
		Status     string `json:"status"`
	}
	if err := json.Unmarshal(preview.Tables["users"], &userRows); err != nil || len(userRows) == 0 {
		return apperr.BadRequest("backup snapshot missing valid users records")
	}
	for _, item := range userRows {
		if strings.EqualFold(item.PortalType, "owner") && !strings.EqualFold(item.Status, "deleted") {
			return nil
		}
	}
	return apperr.BadRequest("backup snapshot must contain at least one active portal owner")
}

func (srv *Server) executeGatedSnapshotRestore(ctx context.Context, snapshotRaw []byte, stagingDir string) (int, error) {
	leaveGate := srv.enterRestoreMaintenanceWindow()
	defer leaveGate()

	swap := newStagedObjectsSwap(stagingDir, filepath.Join(srv.cfg.StorageRootDir, "objects"))
	restoredRows, restoreErr := srv.restoreDatabaseTablesFromSnapshot(ctx, snapshotRaw, stagingDir, swap.promoteRestoredStagingObjects)
	if restoreErr != nil {
		swap.rollbackOnCommitFailure()
		return 0, restoreErr
	}
	swap.cleanupPreviousObjects()
	srv.resetInMemoryStateAfterRestore()
	return restoredRows, nil
}

// TryEnterBackgroundTask 在非整库恢复期间获取维护读锁，恢复期间返回 ok=false 使常驻守护协程跳过本轮巡检并与恢复写锁严格互斥。
func (srv *Server) TryEnterBackgroundTask() (func(), bool) {
	if srv == nil {
		return func() {}, true
	}
	if srv.restoringFlag.Load() || !srv.restoreGate.TryRLock() {
		return nil, false
	}
	if srv.restoringFlag.Load() {
		srv.restoreGate.RUnlock()
		return nil, false
	}
	var releaseOnce sync.Once
	return func() {
		releaseOnce.Do(func() {
			srv.restoreGate.RUnlock()
		})
	}, true
}

func (srv *Server) enterRestoreMaintenanceWindow() func() {
	srv.restoringFlag.Store(true)
	if srv.opRunner != nil {
		srv.opRunner.CancelAllOperations()
	}
	if srv.webhookSvc != nil {
		srv.webhookSvc.DrainAndResetOnRestore()
	}
	if srv.collabHub != nil {
		srv.collabHub.Shutdown()
	}
	if srv.workspaceHub != nil {
		srv.workspaceHub.Shutdown()
	}
	srv.restoreGate.Lock()
	return func() {
		srv.restoringFlag.Store(false)
		srv.restoreGate.Unlock()
	}
}

func (srv *Server) unpackRestoreUploadToStaging(limitedBody io.Reader) ([]byte, int, string, error) {
	gzReader, err := gzip.NewReader(limitedBody)
	if err != nil {
		if isRequestBodyTooLargeError(err) {
			return nil, 0, "", apperr.New(apperr.CODE_BAD_REQUEST, http.StatusRequestEntityTooLarge, "backup upload exceeds maximum stream limit")
		}
		return nil, 0, "", apperr.BadRequest("invalid .tar.gz backup archive: " + err.Error())
	}
	defer func() {
		if closeErr := gzReader.Close(); closeErr != nil {
			slog.Warn("close restore gzip reader failed", "err", closeErr)
		}
	}()
	stagingDir, err := createRestoreStagingDir(srv.cfg.StorageRootDir)
	if err != nil {
		return nil, 0, "", err
	}
	boundedUncompressed := newHardLimitStreamReader(gzReader, MAX_BACKUP_UNCOMPRESSED_BYTES, "backup archive uncompressed stream exceeds safety limit")
	snapshotRaw, restoredBlobs, extractErr := extractBackupTarStream(tar.NewReader(boundedUncompressed), stagingDir)
	if extractErr != nil {
		if isRequestBodyTooLargeError(extractErr) {
			return nil, 0, stagingDir, apperr.New(apperr.CODE_BAD_REQUEST, http.StatusRequestEntityTooLarge, "backup upload exceeds maximum stream limit")
		}
		return nil, 0, stagingDir, apperr.BadRequest("corrupted or oversized backup archive: " + extractErr.Error())
	}
	if len(snapshotRaw) == 0 {
		return nil, 0, stagingDir, apperr.BadRequest("backup archive missing metadata_snapshot.json")
	}
	return snapshotRaw, restoredBlobs, stagingDir, nil
}

func (srv *Server) recordBackupAuditImmutable(
	ctx context.Context,
	caller auth.Principal,
	action string,
	entryUUID string,
	clientIP string,
	metadata map[string]any,
) {
	metaBytes, err := json.Marshal(metadata)
	if err != nil {
		metaBytes = []byte("{}")
	}
	actorName := strings.TrimSpace(caller.DisplayName)
	if actorName == "" {
		actorName = strings.TrimSpace(caller.Email)
	}
	const auditSQL = `
INSERT INTO audit_events (actor_id, actor_name, action, entry_type, entry_id, target_user_id, client_ip, metadata_json)
VALUES ((SELECT id FROM users WHERE id = NULLIF($1, '')::uuid), $2, $3, 'backup', NULLIF($4, '')::uuid, NULL, $5, $6::jsonb)`
	if _, execErr := srv.pool.Exec(ctx, auditSQL, caller.UserID, actorName, action, entryUUID, clientIP, string(metaBytes)); execErr != nil {
		slog.Warn("record immutable backup audit event failed", "action", action, "err", execErr)
	}
}

func (srv *Server) resetInMemoryStateAfterRestore() {
	srv.InvalidateIPWhitelistCache()
	srv.refreshFrameAncestorsCSPCache(context.Background())
	srv.ssoReplayMu.Lock()
	srv.consumedSSO = make(map[string]int64)
	srv.ssoLastSweepUnix = 0
	srv.ssoReplayMu.Unlock()
	if srv.authSvc != nil {
		srv.authSvc.ResetTransientSecurityGuards()
	}
	if srv.vfsSvc != nil {
		srv.vfsSvc.ResetUploadSessionsAfterRestore()
	}
	if srv.webhookSvc != nil {
		srv.webhookSvc.DrainAndResetOnRestore()
	}
	if srv.workspaceHub != nil {
		srv.workspaceHub.Shutdown()
	}
	if srv.collabHub != nil {
		srv.collabHub.Shutdown()
	}
}

func buildUniqueBackupFileName(prefix string) string {
	suffix := make([]byte, 4)
	if _, err := rand.Read(suffix); err != nil {
		return fmt.Sprintf("%s_%s.tar.gz", prefix, time.Now().UTC().Format("20060102_150405.000"))
	}
	stamp := strings.ReplaceAll(time.Now().UTC().Format("20060102_150405.000"), ".", "_")
	return fmt.Sprintf("%s_%s_%s.tar.gz", prefix, stamp, hex.EncodeToString(suffix))
}

func createRestoreStagingDir(storageRoot string) (string, error) {
	nonce := make([]byte, 12)
	if _, err := rand.Read(nonce); err != nil {
		return "", apperr.Internal("httpapi.createRestoreStagingDir rand", err)
	}
	cleanRoot := filepath.Clean(storageRoot)
	stagingDir := filepath.Join(cleanRoot, ".restore-staging-"+hex.EncodeToString(nonce))
	if err := os.MkdirAll(stagingDir, 0o750); err != nil {
		return "", apperr.Internal("httpapi.createRestoreStagingDir mkdir", err)
	}
	return stagingDir, nil
}

type stagedObjectsSwap struct {
	stagingDir  string
	objectsDir  string
	backupPrev  string
	hadExisting bool
	swapped     bool
}

func newStagedObjectsSwap(stagingDir string, objectsDir string) *stagedObjectsSwap {
	cleanObjects := filepath.Clean(objectsDir)
	cleanStaging := filepath.Clean(stagingDir)
	prevName := ".objects-prev-" + strings.TrimPrefix(filepath.Base(cleanStaging), ".restore-staging-")
	return &stagedObjectsSwap{
		stagingDir: cleanStaging,
		objectsDir: cleanObjects,
		backupPrev: filepath.Join(filepath.Dir(cleanObjects), prevName),
	}
}

func (swap *stagedObjectsSwap) promoteRestoredStagingObjects() error {
	if _, statErr := os.Stat(swap.objectsDir); statErr == nil {
		if err := os.Rename(swap.objectsDir, swap.backupPrev); err != nil {
			return apperr.Internal("httpapi.promoteRestoredStagingObjects backup old objects", err)
		}
		swap.hadExisting = true
	} else if !os.IsNotExist(statErr) {
		return apperr.Internal("httpapi.promoteRestoredStagingObjects stat old objects", statErr)
	}
	if err := os.Rename(swap.stagingDir, swap.objectsDir); err != nil {
		if swap.hadExisting {
			if rbErr := os.Rename(swap.backupPrev, swap.objectsDir); rbErr != nil {
				slog.Error("rollback old objects directory after staging rename failure", "err", rbErr)
			}
		}
		return apperr.Internal("httpapi.promoteRestoredStagingObjects activate staging", err)
	}
	swap.swapped = true
	return nil
}

func (swap *stagedObjectsSwap) rollbackOnCommitFailure() {
	if !swap.swapped {
		return
	}
	if err := os.Rename(swap.objectsDir, swap.stagingDir); err != nil {
		removeAllQuietly(swap.objectsDir)
	}
	if swap.hadExisting {
		if rbErr := os.Rename(swap.backupPrev, swap.objectsDir); rbErr != nil {
			slog.Error("restore previous objects directory after DB commit failure failed", "err", rbErr)
		}
	}
	swap.swapped = false
}

func (swap *stagedObjectsSwap) cleanupPreviousObjects() {
	if swap.hadExisting {
		removeAllQuietly(swap.backupPrev)
	}
}

func removeAllQuietly(targetDir string) {
	if err := os.RemoveAll(targetDir); err != nil && !os.IsNotExist(err) {
		slog.Warn("remove temporary restore directory failed", "dir", targetDir, "err", err)
	}
}

const (
	MAX_BACKUP_UPLOAD_STREAM_BYTES = 1024 * 1024 * 1024
	MAX_BACKUP_UNCOMPRESSED_BYTES  = 2 * 1024 * 1024 * 1024
	MAX_BACKUP_RESTORE_ENTRIES     = 20000
	MAX_SINGLE_BLOB_RESTORE_BYTES  = 512 * 1024 * 1024
	MAX_METADATA_SNAPSHOT_BYTES    = 32 * 1024 * 1024
)

type hardLimitStreamReader struct {
	limited   io.Reader
	maxBytes  int64
	readBytes int64
	exceedMsg string
}

func newHardLimitStreamReader(src io.Reader, maxBytes int64, exceedMsg string) *hardLimitStreamReader {
	return &hardLimitStreamReader{
		limited:   io.LimitReader(src, maxBytes+1),
		maxBytes:  maxBytes,
		exceedMsg: exceedMsg,
	}
}

func (reader *hardLimitStreamReader) Read(buf []byte) (int, error) {
	numRead, err := reader.limited.Read(buf)
	reader.readBytes += int64(numRead)
	if reader.readBytes > reader.maxBytes {
		return 0, fmt.Errorf("%s (exceeded %d bytes)", reader.exceedMsg, reader.maxBytes)
	}
	return numRead, err
}

func extractBackupTarStream(tr *tar.Reader, objectsDir string) ([]byte, int, error) {
	var snapshotRaw []byte
	restoredBlobs := 0
	totalBytes := int64(0)
	entriesSeen := 0
	for {
		hdr, nextErr := tr.Next()
		if nextErr == io.EOF {
			return snapshotRaw, restoredBlobs, nil
		}
		if nextErr != nil {
			return nil, restoredBlobs, nextErr
		}
		entriesSeen++
		if err := validateBackupTarHeader(hdr, entriesSeen, totalBytes); err != nil {
			return nil, restoredBlobs, err
		}
		addedBytes, addedBlob, snapData, stepErr := processSingleBackupTarEntry(tr, hdr, objectsDir, len(snapshotRaw) > 0)
		if stepErr != nil {
			return nil, restoredBlobs, stepErr
		}
		totalBytes += addedBytes
		if snapData != nil {
			snapshotRaw = snapData
		}
		if addedBlob {
			restoredBlobs++
		}
	}
}

func processSingleBackupTarEntry(
	tr *tar.Reader,
	hdr *tar.Header,
	objectsDir string,
	alreadyHasSnapshot bool,
) (int64, bool, []byte, error) {
	if hdr.Typeflag == tar.TypeXHeader || hdr.Typeflag == tar.TypeXGlobalHeader {
		return hdr.Size, false, nil, nil
	}
	cleanName, pathErr := normalizeBackupTarEntryName(hdr.Name)
	if pathErr != nil {
		return 0, false, nil, pathErr
	}
	if hdr.Typeflag == tar.TypeDir {
		if cleanName == "." || cleanName == "blobs" || strings.HasPrefix(cleanName, "blobs/") {
			return 0, false, nil, nil
		}
		return 0, false, nil, fmt.Errorf("unexpected directory %q in backup archive", hdr.Name)
	}
	if cleanName == "metadata_snapshot.json" {
		if alreadyHasSnapshot {
			return 0, false, nil, fmt.Errorf("duplicate metadata_snapshot.json in backup archive")
		}
		data, snapErr := readMetadataSnapshotBounded(tr, hdr.Size)
		return int64(len(data)), false, data, snapErr
	}
	if strings.HasPrefix(cleanName, "blobs/") {
		written, blobErr := writeRestoredBlobEntry(tr, objectsDir, strings.TrimPrefix(cleanName, "blobs/"), hdr.Size)
		return written, blobErr == nil, nil, blobErr
	}
	return 0, false, nil, fmt.Errorf("unexpected entry %q in backup archive", hdr.Name)
}

func normalizeBackupTarEntryName(rawName string) (string, error) {
	trimmed := strings.TrimSpace(rawName)
	if trimmed == "" || strings.ContainsRune(rawName, '\\') || strings.ContainsRune(rawName, '\x00') {
		return "", fmt.Errorf("invalid backup tar entry path %q", rawName)
	}
	cleaned := strings.TrimPrefix(filepath.ToSlash(filepath.Clean(trimmed)), "./")
	if cleaned == ".." || strings.HasPrefix(cleaned, "../") || strings.HasPrefix(cleaned, "/") {
		return "", fmt.Errorf("path traversal rejected in backup archive: %q", rawName)
	}
	return cleaned, nil
}

func isAllowedBackupTarTypeflag(typeFlag byte) bool {
	switch typeFlag {
	case tar.TypeReg, tar.TypeRegA, tar.TypeDir, tar.TypeXHeader, tar.TypeXGlobalHeader:
		return true
	default:
		return false
	}
}

func validateBackupTarHeader(hdr *tar.Header, entriesSeen int, totalBytes int64) error {
	if entriesSeen > MAX_BACKUP_RESTORE_ENTRIES || totalBytes > MAX_BACKUP_UNCOMPRESSED_BYTES {
		return fmt.Errorf("backup archive exceeds safety decompression bounds")
	}
	if !isAllowedBackupTarTypeflag(hdr.Typeflag) || hdr.Linkname != "" {
		return fmt.Errorf("forbidden tar entry type %d or link in backup archive: %q", hdr.Typeflag, hdr.Name)
	}
	if strings.ContainsRune(hdr.Name, '\\') || strings.ContainsRune(hdr.Name, '\x00') {
		return fmt.Errorf("illegal characters in backup archive entry path: %q", hdr.Name)
	}
	if hdr.Size < 0 || hdr.Size > MAX_BACKUP_UNCOMPRESSED_BYTES || totalBytes+hdr.Size > MAX_BACKUP_UNCOMPRESSED_BYTES {
		return fmt.Errorf("backup archive entry %q size %d exceeds safety bounds", hdr.Name, hdr.Size)
	}
	return nil
}

func readMetadataSnapshotBounded(tr *tar.Reader, declaredSize int64) ([]byte, error) {
	if declaredSize < 0 || declaredSize > MAX_METADATA_SNAPSHOT_BYTES {
		return nil, fmt.Errorf("metadata_snapshot.json size %d exceeds %d bytes limit", declaredSize, MAX_METADATA_SNAPSHOT_BYTES)
	}
	data, err := io.ReadAll(io.LimitReader(tr, MAX_METADATA_SNAPSHOT_BYTES+1))
	if err != nil {
		return nil, fmt.Errorf("read metadata_snapshot.json failed: %w", err)
	}
	if int64(len(data)) > MAX_METADATA_SNAPSHOT_BYTES {
		return nil, fmt.Errorf("metadata_snapshot.json exceeds %d bytes hard limit", MAX_METADATA_SNAPSHOT_BYTES)
	}
	return data, nil
}

func writeRestoredBlobEntry(tr *tar.Reader, objectsDir string, rel string, declaredSize int64) (int64, error) {
	if declaredSize < 0 || declaredSize > MAX_SINGLE_BLOB_RESTORE_BYTES {
		return 0, fmt.Errorf("blob %q size %d exceeds single blob limit", rel, declaredSize)
	}
	expectedSha, casErr := parseAndValidateCASBlobRelPath(rel)
	if casErr != nil {
		return 0, casErr
	}
	cleanBase := filepath.Clean(objectsDir)
	cleanRel := filepath.Clean(filepath.FromSlash(rel))
	destPath := filepath.Join(cleanBase, cleanRel)
	if !strings.HasPrefix(destPath, cleanBase+string(filepath.Separator)) {
		return 0, fmt.Errorf("blob path %q escapes staging directory", rel)
	}
	if err := os.MkdirAll(filepath.Dir(destPath), 0o750); err != nil {
		return 0, fmt.Errorf("mkdir for restored blob failed: %w", err)
	}
	return streamSingleRestoredBlobToDisk(tr, destPath, rel, declaredSize, expectedSha)
}

func parseAndValidateCASBlobRelPath(rel string) (string, error) {
	if strings.ContainsRune(rel, '\\') || strings.ContainsRune(rel, '\x00') {
		return "", fmt.Errorf("invalid CAS blob path %q", rel)
	}
	parts := strings.Split(rel, "/")
	if len(parts) != 3 || len(parts[0]) != 2 || len(parts[1]) != 2 || len(parts[2]) != 64 {
		return "", fmt.Errorf("blob path %q violates CAS layout <2hex>/<2hex>/<64hex>", rel)
	}
	shaHex := parts[2]
	if !isLowercaseHexString(shaHex) || parts[0] != shaHex[:2] || parts[1] != shaHex[2:4] {
		return "", fmt.Errorf("blob path %q prefix does not match lowercase SHA-256 digest", rel)
	}
	return shaHex, nil
}

func isLowercaseHexString(val string) bool {
	for i := 0; i < len(val); i++ {
		ch := val[i]
		if !((ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'f')) {
			return false
		}
	}
	return len(val) > 0
}

func streamSingleRestoredBlobToDisk(
	tr *tar.Reader,
	destPath string,
	rel string,
	declaredSize int64,
	expectedSha string,
) (int64, error) {
	outFile, err := os.Create(destPath)
	if err != nil {
		return 0, fmt.Errorf("create restored blob %q failed: %w", rel, err)
	}
	hasher := sha256.New()
	written, copyErr := io.Copy(io.MultiWriter(outFile, hasher), io.LimitReader(tr, MAX_SINGLE_BLOB_RESTORE_BYTES+1))
	closeErr := outFile.Close()
	if copyErr != nil || closeErr != nil {
		removeFileQuietly(destPath)
		return 0, fmt.Errorf("write/close restored blob %q failed: copy=%v close=%v", rel, copyErr, closeErr)
	}
	if written > MAX_SINGLE_BLOB_RESTORE_BYTES || written != declaredSize {
		removeFileQuietly(destPath)
		return 0, fmt.Errorf("blob %q stream size %d invalid (declared %d)", rel, written, declaredSize)
	}
	actualHex := hex.EncodeToString(hasher.Sum(nil))
	if actualHex != expectedSha {
		removeFileQuietly(destPath)
		return 0, fmt.Errorf("CAS SHA-256 verification failed for %q: expected %s, got %s", rel, expectedSha, actualHex)
	}
	return written, nil
}

func removeFileQuietly(filePath string) {
	if err := os.Remove(filePath); err != nil && !os.IsNotExist(err) {
		slog.Warn("remove partial restored blob failed", "path", filePath, "err", err)
	}
}

func (srv *Server) loadBackupSchedule(ctx context.Context) (backupScheduleView, error) {
	var out backupScheduleView
	var updatedAt time.Time
	const sqlText = `SELECT is_enabled, interval_hours, keep_count, updated_at FROM backup_schedule_settings WHERE singleton_id = 1`
	if err := srv.pool.QueryRow(ctx, sqlText).Scan(&out.IsEnabled, &out.IntervalHours, &out.KeepCount, &updatedAt); err != nil {
		return backupScheduleView{}, apperr.Internal("httpapi.loadBackupSchedule scan", err)
	}
	out.UpdatedAt = updatedAt.UTC().Format(time.RFC3339)
	return out, nil
}

func (srv *Server) buildBackupTarGzArchive(ctx context.Context, archivePath string) (map[string]int, int64, error) {
	counts, tableDump, snapErr := srv.exportConsistentBackupSnapshot(ctx)
	if snapErr != nil {
		return nil, 0, snapErr
	}
	snapshotBytes, err := json.MarshalIndent(map[string]any{
		"generatedAt": time.Now().UTC().Format(time.RFC3339),
		"tableCounts": counts,
		"tables":      tableDump,
	}, "", "  ")
	if err != nil {
		return nil, 0, apperr.Internal("httpapi.buildBackupTarGzArchive marshal", err)
	}
	if err := writeBackupArchiveFile(archivePath, filepath.Join(srv.cfg.StorageRootDir, "objects"), snapshotBytes); err != nil {
		return nil, 0, err
	}
	stat, err := os.Stat(archivePath)
	if err != nil {
		return nil, 0, apperr.Internal("httpapi.buildBackupTarGzArchive stat", err)
	}
	return counts, stat.Size(), nil
}

func writeBackupArchiveFile(archivePath string, objectsDir string, snapshotBytes []byte) error {
	tmpPath := archivePath + ".tmp"
	if err := writeBackupArchiveToTemp(tmpPath, objectsDir, snapshotBytes); err != nil {
		removeFileQuietly(tmpPath)
		return err
	}
	if renameErr := os.Rename(tmpPath, archivePath); renameErr != nil {
		removeFileQuietly(tmpPath)
		return apperr.Internal("httpapi.writeBackupArchiveFile rename", renameErr)
	}
	return nil
}

func writeBackupArchiveToTemp(tmpPath string, objectsDir string, snapshotBytes []byte) error {
	outFile, err := os.Create(tmpPath)
	if err != nil {
		return apperr.Internal("httpapi.writeBackupArchiveFile create", err)
	}
	gzWriter := gzip.NewWriter(outFile)
	tarWriter := tar.NewWriter(gzWriter)
	if err := writeTarBytesEntry(tarWriter, "metadata_snapshot.json", snapshotBytes); err != nil {
		if closeErr := closeArchiveWriters(tarWriter, gzWriter, outFile); closeErr != nil {
			return apperr.Internal("httpapi.writeBackupArchiveFile snapshot close", closeErr)
		}
		return apperr.Internal("httpapi.writeBackupArchiveFile snapshot", err)
	}
	if walkErr := packObjectsIntoTar(tarWriter, objectsDir); walkErr != nil {
		if closeErr := closeArchiveWriters(tarWriter, gzWriter, outFile); closeErr != nil {
			return apperr.Internal("httpapi.writeBackupArchiveFile walk close", closeErr)
		}
		return apperr.Internal("httpapi.writeBackupArchiveFile walk", walkErr)
	}
	if err := closeArchiveWriters(tarWriter, gzWriter, outFile); err != nil {
		return apperr.Internal("httpapi.writeBackupArchiveFile close", err)
	}
	return nil
}

func packObjectsIntoTar(tarWriter *tar.Writer, objectsDir string) error {
	if _, statErr := os.Stat(objectsDir); os.IsNotExist(statErr) {
		return nil
	}
	return filepath.Walk(objectsDir, func(path string, info os.FileInfo, walkErr error) error {
		if walkErr != nil || info == nil || info.IsDir() {
			return nil
		}
		rel, relErr := filepath.Rel(objectsDir, path)
		if relErr != nil {
			return nil
		}
		return streamFileIntoTar(tarWriter, path, "blobs/"+filepath.ToSlash(rel), info)
	})
}

func streamFileIntoTar(tarWriter *tar.Writer, fullPath string, entryName string, info os.FileInfo) error {
	srcFile, err := os.Open(fullPath)
	if err != nil {
		return err
	}
	hdr := &tar.Header{
		Name:    entryName,
		Mode:    0o640,
		Size:    info.Size(),
		ModTime: info.ModTime().UTC(),
	}
	if err := tarWriter.WriteHeader(hdr); err != nil {
		if closeErr := srcFile.Close(); closeErr != nil {
			return closeErr
		}
		return err
	}
	_, copyErr := io.Copy(tarWriter, io.LimitReader(srcFile, info.Size()))
	closeErr := srcFile.Close()
	if copyErr != nil {
		return copyErr
	}
	return closeErr
}

func closeArchiveWriters(tw *tar.Writer, gw *gzip.Writer, outFile *os.File) error {
	err1 := tw.Close()
	err2 := gw.Close()
	err3 := outFile.Close()
	if err1 != nil {
		return err1
	}
	if err2 != nil {
		return err2
	}
	return err3
}

func writeTarBytesEntry(tw *tar.Writer, name string, payload []byte) error {
	hdr := &tar.Header{
		Name:    name,
		Mode:    0o640,
		Size:    int64(len(payload)),
		ModTime: time.Now().UTC(),
	}
	if err := tw.WriteHeader(hdr); err != nil {
		return err
	}
	_, err := tw.Write(payload)
	return err
}
