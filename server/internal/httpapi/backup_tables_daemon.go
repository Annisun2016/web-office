package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/db"
)

const AUTO_BACKUP_CHECK_INTERVAL = 15 * time.Minute

var backupOrderedTables = []string{
	"portal_settings", "ai_gateway_settings", "backup_schedule_settings",
	"users", "user_relations", "groups", "group_members", "api_keys",
	"portal_invitation_links", "user_read_markers", "ai_prompt_templates",
	"mcp_servers", "external_storages", "auth_providers", "data_import_jobs",
	"workspace_plugins", "webhooks", "webhook_deliveries", "tags",
	"metadata_templates", "metadata_fields",
	"folders", "folder_tree", "bunch_roots", "room_settings",
	"room_groups", "room_group_items", "room_custom_tags",
	"files", "file_versions", "files_order", "access_grants", "tag_links",
	"form_properties", "file_links", "form_role_mappings", "form_submissions",
	"metadata_links", "metadata_values", "ai_chat_threads",
	"login_events", "audit_events",
}

func isSingletonBackupTable(tableName string) bool {
	return tableName == "portal_settings" || tableName == "ai_gateway_settings" || tableName == "backup_schedule_settings"
}

func (srv *Server) exportConsistentBackupSnapshot(ctx context.Context) (map[string]int, map[string]json.RawMessage, error) {
	tx, err := srv.pool.BeginTx(ctx, pgx.TxOptions{
		IsoLevel:   pgx.RepeatableRead,
		AccessMode: pgx.ReadOnly,
	})
	if err != nil {
		return nil, nil, apperr.Internal("backup.exportConsistentBackupSnapshot begin", err)
	}
	defer func() {
		if rbErr := tx.Rollback(ctx); rbErr != nil && rbErr != pgx.ErrTxClosed {
			slog.Warn("rollback readonly backup snapshot tx failed", "err", rbErr)
		}
	}()
	counts := make(map[string]int, len(backupOrderedTables))
	dump := make(map[string]json.RawMessage, len(backupOrderedTables))
	for _, tbl := range backupOrderedTables {
		var rowCount int
		if err := tx.QueryRow(ctx, "SELECT COUNT(*) FROM "+tbl).Scan(&rowCount); err != nil {
			return nil, nil, apperr.Internal("backup.exportConsistentBackupSnapshot count "+tbl, err)
		}
		counts[tbl] = rowCount
		var rawJSON string
		sqlText := fmt.Sprintf("SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb)::text FROM %s t", tbl)
		if err := tx.QueryRow(ctx, sqlText).Scan(&rawJSON); err != nil {
			return nil, nil, apperr.Internal("backup.exportConsistentBackupSnapshot rows "+tbl, err)
		}
		dump[tbl] = json.RawMessage(rawJSON)
	}
	if commitErr := tx.Commit(ctx); commitErr != nil {
		return nil, nil, apperr.Internal("backup.exportConsistentBackupSnapshot commit", commitErr)
	}
	return counts, dump, nil
}

func (srv *Server) restoreDatabaseTablesFromSnapshot(
	ctx context.Context,
	snapshotRaw []byte,
	stagingDir string,
	beforeCommit func() error,
) (int, error) {
	var parsed struct {
		Tables map[string]json.RawMessage `json:"tables"`
	}
	if err := json.Unmarshal(snapshotRaw, &parsed); err != nil || len(parsed.Tables) == 0 {
		return 0, apperr.BadRequest("invalid or empty metadata_snapshot.json tables payload")
	}
	restoredTotal := 0
	txErr := db.WithTx(ctx, srv.pool, func(tx pgx.Tx) error {
		if err := clearBusinessTablesBeforeRestoreInTx(ctx, tx); err != nil {
			return err
		}
		for _, tbl := range backupOrderedTables {
			rowsBytes, exists := parsed.Tables[tbl]
			if !exists || len(rowsBytes) <= 2 || string(rowsBytes) == "null" {
				continue
			}
			added, insErr := restoreSingleTableRowsInTx(ctx, tx, tbl, string(rowsBytes))
			if insErr != nil {
				return insErr
			}
			restoredTotal += added
		}
		if err := finalizePostRestoreStateInTx(ctx, tx); err != nil {
			return err
		}
		if err := verifyRestoredBlobsIntegrityInTx(ctx, tx, stagingDir); err != nil {
			return err
		}
		if beforeCommit != nil {
			return beforeCommit()
		}
		return nil
	})
	if txErr != nil {
		return 0, txErr
	}
	return restoredTotal, nil
}

func clearBusinessTablesBeforeRestoreInTx(ctx context.Context, tx pgx.Tx) error {
	transientTables := []string{"collab_ops_log", "async_operations", "auth_sessions"}
	for _, tbl := range transientTables {
		if _, err := tx.Exec(ctx, "DELETE FROM "+tbl); err != nil {
			return apperr.Internal("backup.clearTransient "+tbl, err)
		}
	}
	if _, err := tx.Exec(ctx, "UPDATE files SET form_template_file_id = NULL"); err != nil {
		return apperr.Internal("backup.detachFileSelfRefs", err)
	}
	if _, err := tx.Exec(ctx, "UPDATE folders SET parent_id = NULL, root_room_id = NULL"); err != nil {
		return apperr.Internal("backup.detachFolderSelfRefs", err)
	}
	if _, err := tx.Exec(ctx, "UPDATE users SET invited_by = NULL"); err != nil {
		return apperr.Internal("backup.detachUserSelfRefs", err)
	}
	for i := len(backupOrderedTables) - 1; i >= 0; i-- {
		tbl := backupOrderedTables[i]
		if isSingletonBackupTable(tbl) {
			continue
		}
		if _, err := tx.Exec(ctx, "DELETE FROM "+tbl); err != nil {
			return apperr.Internal("backup.clearTable "+tbl, err)
		}
	}
	return nil
}

func restoreSingleTableRowsInTx(ctx context.Context, tx pgx.Tx, tbl string, rowsJSON string) (int, error) {
	if isSingletonBackupTable(tbl) {
		if _, err := tx.Exec(ctx, "DELETE FROM "+tbl); err != nil {
			return 0, apperr.Internal("backup.clearSingleton "+tbl, err)
		}
	}
	switch tbl {
	case "users":
		return restoreUsersWithSelfRefInTx(ctx, tx, rowsJSON)
	case "folders":
		return restoreFoldersWithSelfRefInTx(ctx, tx, rowsJSON)
	case "files":
		return restoreFilesWithSelfRefInTx(ctx, tx, rowsJSON)
	case "form_properties":
		return restoreFormPropertiesInTx(ctx, tx, rowsJSON)
	default:
		return restoreStandardTableInTx(ctx, tx, tbl, rowsJSON)
	}
}

func restoreUsersWithSelfRefInTx(ctx context.Context, tx pgx.Tx, rowsJSON string) (int, error) {
	const insertSQL = `
INSERT INTO users
SELECT * FROM jsonb_populate_recordset(
    NULL::users,
    COALESCE((SELECT jsonb_agg(jsonb_set(elem, '{invited_by}', 'null'::jsonb)) FROM jsonb_array_elements($1::jsonb) elem), '[]'::jsonb)
)`
	tag, err := tx.Exec(ctx, insertSQL, rowsJSON)
	if err != nil {
		return 0, apperr.BadRequest("restore table users failed: " + err.Error())
	}
	const linkSQL = `
UPDATE users dst SET invited_by = src.invited_by
FROM jsonb_populate_recordset(NULL::users, $1::jsonb) src
WHERE dst.id = src.id AND src.invited_by IS NOT NULL`
	if _, err := tx.Exec(ctx, linkSQL, rowsJSON); err != nil {
		return 0, apperr.BadRequest("restore users.invited_by failed: " + err.Error())
	}
	return int(tag.RowsAffected()), nil
}

func restoreFoldersWithSelfRefInTx(ctx context.Context, tx pgx.Tx, rowsJSON string) (int, error) {
	const insertSQL = `
INSERT INTO folders
SELECT * FROM jsonb_populate_recordset(
    NULL::folders,
    COALESCE((
        SELECT jsonb_agg(jsonb_set(jsonb_set(elem, '{parent_id}', 'null'::jsonb), '{root_room_id}', 'null'::jsonb))
        FROM jsonb_array_elements($1::jsonb) elem
    ), '[]'::jsonb)
)`
	tag, err := tx.Exec(ctx, insertSQL, rowsJSON)
	if err != nil {
		return 0, apperr.BadRequest("restore table folders failed: " + err.Error())
	}
	const linkSQL = `
UPDATE folders dst SET parent_id = src.parent_id, root_room_id = src.root_room_id
FROM jsonb_populate_recordset(NULL::folders, $1::jsonb) src
WHERE dst.id = src.id`
	if _, err := tx.Exec(ctx, linkSQL, rowsJSON); err != nil {
		return 0, apperr.BadRequest("restore folders hierarchy refs failed: " + err.Error())
	}
	return int(tag.RowsAffected()), nil
}

func restoreFilesWithSelfRefInTx(ctx context.Context, tx pgx.Tx, rowsJSON string) (int, error) {
	const insertSQL = `
INSERT INTO files
SELECT * FROM jsonb_populate_recordset(
    NULL::files,
    COALESCE((
        SELECT jsonb_agg(jsonb_set(elem, '{form_template_file_id}', 'null'::jsonb, true))
        FROM jsonb_array_elements($1::jsonb) elem
    ), '[]'::jsonb)
)`
	tag, err := tx.Exec(ctx, insertSQL, rowsJSON)
	if err != nil {
		return 0, apperr.BadRequest("restore table files failed: " + err.Error())
	}
	const linkSQL = `
UPDATE files dst SET form_template_file_id = src.form_template_file_id
FROM jsonb_populate_recordset(NULL::files, $1::jsonb) src
WHERE dst.id = src.id AND src.form_template_file_id IS NOT NULL`
	if _, err := tx.Exec(ctx, linkSQL, rowsJSON); err != nil {
		return 0, apperr.BadRequest("restore files.form_template_file_id refs failed: " + err.Error())
	}
	return int(tag.RowsAffected()), nil
}

func restoreFormPropertiesInTx(ctx context.Context, tx pgx.Tx, rowsJSON string) (int, error) {
	const sqlText = `
INSERT INTO form_properties (file_id, data_json, updated_at)
SELECT file_id, data_json, updated_at
FROM jsonb_populate_recordset(NULL::form_properties, $1::jsonb)`
	tag, err := tx.Exec(ctx, sqlText, rowsJSON)
	if err != nil {
		return 0, apperr.BadRequest("restore table form_properties failed: " + err.Error())
	}
	return int(tag.RowsAffected()), nil
}

func restoreStandardTableInTx(ctx context.Context, tx pgx.Tx, tbl string, rowsJSON string) (int, error) {
	sqlText := fmt.Sprintf("INSERT INTO %s SELECT * FROM jsonb_populate_recordset(NULL::%s, $1::jsonb)", tbl, tbl)
	tag, err := tx.Exec(ctx, sqlText, rowsJSON)
	if err != nil {
		return 0, apperr.BadRequest(fmt.Sprintf("restore table %s failed: %v", tbl, err))
	}
	if tbl == "webhook_deliveries" {
		const seqSQL = `SELECT setval(pg_get_serial_sequence('webhook_deliveries', 'id'), COALESCE((SELECT MAX(id) FROM webhook_deliveries), 1), true)`
		if _, seqErr := tx.Exec(ctx, seqSQL); seqErr != nil {
			return 0, apperr.Internal("backup.syncWebhookDeliveriesSeq", seqErr)
		}
	}
	return int(tag.RowsAffected()), nil
}

func finalizePostRestoreStateInTx(ctx context.Context, tx pgx.Tx) error {
	if err := ensureSingletonTablesSeededInTx(ctx, tx); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, "DELETE FROM auth_sessions"); err != nil {
		return apperr.Internal("backup.clearAuthSessions", err)
	}
	if _, err := tx.Exec(ctx, "UPDATE portal_settings SET tenant_cookie_gen = tenant_cookie_gen + 1, updated_at = NOW() WHERE singleton_id = 1"); err != nil {
		return apperr.Internal("backup.bumpTenantCookieGen", err)
	}
	const recalcSQL = `
UPDATE folders f
SET files_count = COALESCE((SELECT COUNT(*) FROM files fl WHERE fl.folder_id = f.id), 0),
    folders_count = COALESCE((SELECT COUNT(*) FROM folders ch WHERE ch.parent_id = f.id), 0),
    used_bytes = COALESCE((
        SELECT SUM(fv.size_bytes)
        FROM folder_tree ft
        JOIN files fl ON fl.folder_id = ft.folder_id
        JOIN file_versions fv ON fv.file_id = fl.id
        WHERE ft.parent_id = f.id
    ), 0)`
	if _, err := tx.Exec(ctx, recalcSQL); err != nil {
		return apperr.Internal("backup.recalculateFolderCounters", err)
	}
	if err := pruneMissingBackupRecordsInTx(ctx, tx); err != nil {
		return err
	}
	return resetAllSerialSequencesInTx(ctx, tx)
}

func ensureSingletonTablesSeededInTx(ctx context.Context, tx pgx.Tx) error {
	singletonTables := []string{"portal_settings", "ai_gateway_settings", "backup_schedule_settings"}
	for _, tbl := range singletonTables {
		seedSQL := fmt.Sprintf("INSERT INTO %s (singleton_id) VALUES (1) ON CONFLICT (singleton_id) DO NOTHING", tbl)
		if _, err := tx.Exec(ctx, seedSQL); err != nil {
			return apperr.Internal("backup.ensureSingleton "+tbl, err)
		}
	}
	return nil
}

func pruneMissingBackupRecordsInTx(ctx context.Context, tx pgx.Tx) error {
	rows, err := tx.Query(ctx, "SELECT id::text, archive_path FROM portal_backups")
	if err != nil {
		return apperr.Internal("backup.pruneMissingBackupRecordsInTx query", err)
	}
	var missingIDs []string
	for rows.Next() {
		var recID, archivePath string
		if scanErr := rows.Scan(&recID, &archivePath); scanErr != nil {
			rows.Close()
			return apperr.Internal("backup.pruneMissingBackupRecordsInTx scan", scanErr)
		}
		if info, statErr := os.Stat(archivePath); statErr != nil || info.IsDir() {
			missingIDs = append(missingIDs, recID)
		}
	}
	rows.Close()
	if len(missingIDs) > 0 {
		if _, delErr := tx.Exec(ctx, "DELETE FROM portal_backups WHERE id = ANY($1::uuid[])", missingIDs); delErr != nil {
			return apperr.Internal("backup.pruneMissingBackupRecordsInTx delete", delErr)
		}
	}
	return nil
}

func verifyRestoredBlobsIntegrityInTx(ctx context.Context, tx pgx.Tx, stagingDir string) error {
	cleanStaging := strings.TrimSpace(stagingDir)
	if cleanStaging == "" {
		return apperr.BadRequest("missing staging directory for CAS blob verification")
	}
	rows, err := tx.Query(ctx, "SELECT blob_sha256, MAX(size_bytes) FROM file_versions GROUP BY blob_sha256")
	if err != nil {
		return apperr.Internal("backup.verifyRestoredBlobsIntegrityInTx query", err)
	}
	defer rows.Close()
	for rows.Next() {
		var blobSha string
		var expectedBytes int64
		if scanErr := rows.Scan(&blobSha, &expectedBytes); scanErr != nil {
			return apperr.Internal("backup.verifyRestoredBlobsIntegrityInTx scan", scanErr)
		}
		if verifyErr := checkSingleStagedBlobFile(cleanStaging, blobSha, expectedBytes); verifyErr != nil {
			return verifyErr
		}
	}
	return rows.Err()
}

func checkSingleStagedBlobFile(stagingDir string, blobSha string, expectedBytes int64) error {
	cleanSha := strings.ToLower(strings.TrimSpace(blobSha))
	if len(cleanSha) != 64 || !isLowercaseHexString(cleanSha) {
		return apperr.BadRequest(fmt.Sprintf("invalid file_versions blob_sha256 %q in backup snapshot", blobSha))
	}
	blobPath := filepath.Join(stagingDir, cleanSha[:2], cleanSha[2:4], cleanSha)
	info, statErr := os.Stat(blobPath)
	if statErr != nil || info.IsDir() {
		return apperr.BadRequest(fmt.Sprintf("backup archive missing required CAS blob %s referenced by file_versions", cleanSha))
	}
	if expectedBytes >= 0 && info.Size() != expectedBytes {
		return apperr.BadRequest(fmt.Sprintf("CAS blob %s size mismatch: metadata=%d disk=%d", cleanSha, expectedBytes, info.Size()))
	}
	return nil
}

func resetAllSerialSequencesInTx(ctx context.Context, tx pgx.Tx) error {
	serialCandidates := []string{
		"audit_events",
		"login_events",
		"webhook_deliveries",
		"collab_ops_log",
		"data_import_jobs",
	}
	for _, tbl := range serialCandidates {
		var seqName string
		if err := tx.QueryRow(ctx, "SELECT COALESCE(pg_get_serial_sequence($1, 'id'), '')", tbl).Scan(&seqName); err != nil || seqName == "" {
			continue
		}
		syncSQL := fmt.Sprintf(
			"SELECT setval($1, COALESCE((SELECT MAX(id) FROM %s), 1), (SELECT COUNT(*) > 0 FROM %s))",
			tbl, tbl,
		)
		if _, seqErr := tx.Exec(ctx, syncSQL, seqName); seqErr != nil {
			return apperr.Internal("backup.resetAllSerialSequencesInTx "+tbl, seqErr)
		}
	}
	return nil
}

// RunAutoBackupDaemon 按系统配置的间隔周期自动生成全量备份，并按 keep_count 轮转清理超期归档。
func (srv *Server) RunAutoBackupDaemon(ctx context.Context) error {
	ticker := time.NewTicker(AUTO_BACKUP_CHECK_INTERVAL)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return nil
		case <-ticker.C:
			srv.checkAndRunScheduledBackup(ctx)
		}
	}
}

func (srv *Server) checkAndRunScheduledBackup(ctx context.Context) {
	if srv.restoringFlag.Load() {
		return
	}
	srv.backupMu.Lock()
	defer srv.backupMu.Unlock()
	if srv.restoringFlag.Load() {
		return
	}

	sched, err := srv.loadBackupSchedule(ctx)
	if err != nil || !sched.IsEnabled || sched.IntervalHours < 1 {
		return
	}
	var lastCreated time.Time
	err = srv.pool.QueryRow(ctx, "SELECT COALESCE(MAX(created_at), TIMESTAMPTZ '1970-01-01') FROM portal_backups").Scan(&lastCreated)
	if err != nil || time.Since(lastCreated) < time.Duration(sched.IntervalHours)*time.Hour {
		return
	}
	backupDir := filepath.Join(srv.cfg.StorageRootDir, "backups")
	if os.MkdirAll(backupDir, 0o750) != nil {
		return
	}
	fileName := buildUniqueBackupFileName("docspace_autobackup")
	archivePath := filepath.Join(backupDir, fileName)
	counts, sizeBytes, buildErr := srv.buildBackupTarGzArchive(ctx, archivePath)
	if buildErr != nil {
		slog.Warn("scheduled backup failed", "err", buildErr)
		return
	}
	countsJSON, marshalErr := json.Marshal(counts)
	if marshalErr != nil {
		countsJSON = []byte("{}")
	}
	if _, execErr := srv.pool.Exec(ctx,
		"INSERT INTO portal_backups (file_name, archive_path, size_bytes, table_counts_json, status) VALUES ($1, $2, $3, $4::jsonb, 'completed')",
		fileName, archivePath, sizeBytes, string(countsJSON),
	); execErr != nil {
		removeFileQuietly(archivePath)
		slog.Warn("insert scheduled backup record failed", "err", execErr)
	}
	srv.pruneExcessBackups(ctx, sched.KeepCount)
}

func (srv *Server) pruneExcessBackups(ctx context.Context, keepCount int) {
	if keepCount < 1 {
		return
	}
	rows, err := srv.pool.Query(ctx,
		"SELECT id::text, archive_path FROM portal_backups ORDER BY created_at DESC OFFSET $1",
		keepCount,
	)
	if err != nil {
		return
	}
	defer rows.Close()
	type oldItem struct {
		id   string
		path string
	}
	var stale []oldItem
	for rows.Next() {
		var item oldItem
		if rows.Scan(&item.id, &item.path) == nil {
			stale = append(stale, item)
		}
	}
	for _, item := range stale {
		if _, delErr := srv.pool.Exec(ctx, "DELETE FROM portal_backups WHERE id = $1::uuid", item.id); delErr != nil {
			slog.Debug("delete stale backup row failed", "err", delErr)
		}
		if rmErr := os.Remove(item.path); rmErr != nil && !os.IsNotExist(rmErr) {
			slog.Debug("remove stale backup archive failed", "err", rmErr)
		}
	}
}
