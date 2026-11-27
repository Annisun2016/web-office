package vfs

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/db"
	"weboffice/docspace-server/internal/xlsxgen"
)

const VDR_LIFETIME_GRACE_DELAY = 6 * time.Hour

// WatermarkConfig 定义 VDR 高敏房间的动态防泄密斜向水印配置。
type WatermarkConfig struct {
	IsEnabled bool     `json:"enabled"`
	Text      string   `json:"text"`
	Additions []string `json:"additions"`
}

// RoomLifetimeConfig 定义 VDR 自动数据保留期清理策略（实际执行强制叠加 6 小时安全缓冲期）。
type RoomLifetimeConfig struct {
	IsEnabled  bool `json:"enabled"`
	PeriodDays int  `json:"periodDays"`
}

// VDRIndexedEntry 描述带多级连续点号索引（如 1.2.3）的 VDR 目录或文件条目。
type VDRIndexedEntry struct {
	IndexNumber string `json:"indexNumber"`
	EntryType   string `json:"entryType"`
	EntryID     string `json:"entryId"`
	Title       string `json:"title"`
	SizeBytes   int64  `json:"sizeBytes"`
}

// ReorderItemSpec 定义同父目录下自定义序号重排项。
type ReorderItemSpec struct {
	EntryType string `json:"entryType"`
	EntryID   string `json:"entryId"`
	SortOrder int    `json:"sortOrder"`
}

func validateSubfolderAllowedInParent(parent FolderEntry) error {
	if parent.FolderType == "ai_knowledge" {
		return apperr.BadRequest("AI Room 'Knowledge' folder enforces a strict single-layer structure; subfolders are forbidden")
	}
	return nil
}

func initSpecialRoomSubfoldersInTx(ctx context.Context, tx pgx.Tx, room FolderEntry, creatorUserID string) error {
	switch access.RoomType(room.FolderType) {
	case access.ROOM_FILLING_FORMS:
		if _, err := insertTypedSystemSubfolderInTx(ctx, tx, room, "in_process_form_folder", "InProcess", creatorUserID); err != nil {
			return err
		}
		_, err := insertTypedSystemSubfolderInTx(ctx, tx, room, "form_done_folder", "Done", creatorUserID)
		return err
	case access.ROOM_AI:
		if _, err := insertTypedSystemSubfolderInTx(ctx, tx, room, "ai_knowledge", "Knowledge", creatorUserID); err != nil {
			return err
		}
		_, err := insertTypedSystemSubfolderInTx(ctx, tx, room, "ai_chat_outputs", "ChatOutputs", creatorUserID)
		return err
	default:
		return nil
	}
}

func insertTypedSystemSubfolderInTx(
	ctx context.Context,
	tx pgx.Tx,
	parent FolderEntry,
	specialType string,
	title string,
	creatorUserID string,
) (FolderEntry, error) {
	const insertSQL = `
INSERT INTO folders (parent_id, folder_type, root_folder_type, root_room_id, owner_id, title, created_by, updated_by)
VALUES ($1::uuid, $2, $3, $4::uuid, $5::uuid, $6, $7::uuid, $7::uuid)
RETURNING id::text, created_at, updated_at`
	sub := FolderEntry{
		ParentID: parent.ID, FolderType: specialType, RootFolderType: parent.RootFolderType,
		RootRoomID: parent.ID, OwnerID: parent.OwnerID, Title: title,
	}
	if err := tx.QueryRow(ctx, insertSQL, parent.ID, specialType, parent.RootFolderType, parent.ID, parent.OwnerID, title, creatorUserID).Scan(
		&sub.ID, &sub.CreatedAt, &sub.UpdatedAt,
	); err != nil {
		return FolderEntry{}, apperr.Internal("vfs.insertTypedSystemSubfolderInTx insert "+specialType, err)
	}
	const closureSQL = `
INSERT INTO folder_tree (parent_id, folder_id, level)
SELECT parent_id, $1::uuid, level + 1 FROM folder_tree WHERE folder_id = $2::uuid
UNION ALL SELECT $1::uuid, $1::uuid, 0`
	if _, err := tx.Exec(ctx, closureSQL, sub.ID, parent.ID); err != nil {
		return FolderEntry{}, apperr.Internal("vfs.insertTypedSystemSubfolderInTx closure", err)
	}
	if err := propagateFolderUsageDelta(ctx, tx, parent.ID, 0, 1, 0); err != nil {
		return FolderEntry{}, err
	}
	return sub, nil
}

// EnsureRegularRoomHiddenAIFolder 为常规房间幂等确保唯一隐藏目录 .ai（ai_hidden）。
func (svc *Service) EnsureRegularRoomHiddenAIFolder(ctx context.Context, actor AccessContext, roomID string) (FolderEntry, error) {
	var out FolderEntry
	err := db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		if err := acquireRoomLifecycleLockInTx(ctx, tx, roomID, false); err != nil {
			return err
		}
		room, err := loadFolderByID(ctx, tx, roomID, actor.UserID)
		if err != nil {
			return err
		}
		if !isRoomFolderType(room.FolderType) || room.FolderType == string(access.ROOM_AI) {
			return apperr.BadRequest("target folder is not a regular non-AI room")
		}
		if room.RootFolderType == "archive_root" {
			return apperr.Conflict("cannot modify an archived room; unarchive it first")
		}
		_, caps, err := svc.ResolveFolderAccess(ctx, tx, room, actor)
		if err != nil || !caps.CanCreateContent {
			return apperr.Forbidden("insufficient permissions in room")
		}
		var existingID string
		findErr := tx.QueryRow(ctx, "SELECT id::text FROM folders WHERE parent_id = $1::uuid AND folder_type = 'ai_hidden' LIMIT 1", roomID).Scan(&existingID)
		if findErr == nil {
			out, err = loadFolderByID(ctx, tx, existingID, actor.UserID)
			return err
		}
		out, err = insertTypedSystemSubfolderInTx(ctx, tx, room, "ai_hidden", ".ai", actor.UserID)
		return err
	})
	return out, err
}

// ConfigureVDRWatermark 更新 VDR 房间动态水印配置（一旦启用水印，编辑器与列表下载权限立即自动归零）。
func (svc *Service) ConfigureVDRWatermark(ctx context.Context, actor AccessContext, roomID string, cfg WatermarkConfig) error {
	return db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		if err := svc.verifyRoomManagerInTx(ctx, tx, actor, roomID, true); err != nil {
			return err
		}
		rawBytes, err := json.Marshal(cfg)
		if err != nil {
			return apperr.Internal("vfs.ConfigureVDRWatermark marshal", err)
		}
		if _, err := tx.Exec(ctx,
			"UPDATE room_settings SET watermark_json = $1::jsonb, updated_at = NOW() WHERE room_id = $2::uuid",
			string(rawBytes), roomID,
		); err != nil {
			return apperr.Internal("vfs.ConfigureVDRWatermark update", err)
		}
		return nil
	})
}

// RenderDynamicWatermark 校验房间或单文件读取权后，根据房间水印模板与当前访问者姓名、邮箱、IP、日期实时合成斜向防泄密水印文案。
func (svc *Service) RenderDynamicWatermark(
	ctx context.Context,
	actor AccessContext,
	roomID string,
	viewerName string,
	viewerEmail string,
	clientIP string,
	optionalFileIDs ...string,
) (string, bool, error) {
	room, err := loadFolderByID(ctx, svc.pool, roomID, actor.UserID)
	if err != nil || !isRoomFolderType(room.FolderType) || room.RootFolderType == "trash_root" {
		return "", false, apperr.NotFound("room not found")
	}
	if accessErr := svc.verifyCanRenderRoomWatermark(ctx, actor, room, optionalFileIDs); accessErr != nil {
		return "", false, accessErr
	}
	var wmRaw []byte
	if err := svc.pool.QueryRow(ctx, "SELECT watermark_json FROM room_settings WHERE room_id = $1::uuid", room.ID).Scan(&wmRaw); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return "", false, nil
		}
		return "", false, apperr.Internal("vfs.RenderDynamicWatermark query watermark", err)
	}
	if len(wmRaw) == 0 {
		return "", false, nil
	}
	var cfg WatermarkConfig
	if err := json.Unmarshal(wmRaw, &cfg); err != nil || !cfg.IsEnabled {
		return "", false, nil
	}
	parts := collectWatermarkParts(cfg, room.Title, viewerName, viewerEmail, clientIP, time.Now().UTC())
	return strings.Join(parts, " | "), true, nil
}

func (svc *Service) verifyCanRenderRoomWatermark(
	ctx context.Context,
	actor AccessContext,
	room FolderEntry,
	optionalFileIDs []string,
) error {
	_, roomCaps, err := svc.ResolveFolderAccess(ctx, svc.pool, room, actor)
	if err == nil && roomCaps.CanRead {
		return nil
	}
	if len(optionalFileIDs) > 0 {
		cleanFileID := strings.TrimSpace(optionalFileIDs[0])
		if cleanFileID != "" {
			file, loadErr := loadFileByID(ctx, svc.pool, cleanFileID, actor.UserID)
			if loadErr == nil && file.RootRoomID == room.ID && file.RootFolderType != "trash_root" {
				_, _, fileCaps, fileAccErr := svc.resolveFileAccessWithRecentFallback(ctx, file, actor)
				if fileAccErr == nil && fileCaps.CanRead {
					return nil
				}
			}
		}
	}
	return apperr.Forbidden("insufficient permissions to access room watermark")
}

func collectWatermarkParts(
	cfg WatermarkConfig,
	roomTitle string,
	viewerName string,
	viewerEmail string,
	clientIP string,
	now time.Time,
) []string {
	parts := make([]string, 0, len(cfg.Additions)+1)
	if strings.TrimSpace(cfg.Text) != "" {
		parts = append(parts, strings.TrimSpace(cfg.Text))
	}
	for _, add := range cfg.Additions {
		switch strings.ToLower(strings.TrimSpace(add)) {
		case "username":
			parts = append(parts, fallbackLabel(viewerName, "Anonymous"))
		case "useremail":
			if viewerEmail != "" {
				parts = append(parts, viewerEmail)
			}
		case "userip":
			if clientIP != "" {
				parts = append(parts, clientIP)
			}
		case "currentdate":
			parts = append(parts, now.Format("2006-01-02"))
		case "roomtitle":
			parts = append(parts, roomTitle)
		}
	}
	return parts
}

func fallbackLabel(val string, fallback string) string {
	if strings.TrimSpace(val) == "" {
		return fallback
	}
	return strings.TrimSpace(val)
}

// ConfigureRoomLifetime 设置 VDR 自动保留期清理策略（实际扫描清理强制附加 6 小时安全缓冲期防误删）。
func (svc *Service) ConfigureRoomLifetime(ctx context.Context, actor AccessContext, roomID string, cfg RoomLifetimeConfig) error {
	if cfg.IsEnabled && cfg.PeriodDays < 1 {
		return apperr.BadRequest("periodDays must be >= 1 when room lifetime is enabled")
	}
	return db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		if err := svc.verifyRoomManagerInTx(ctx, tx, actor, roomID, true); err != nil {
			return err
		}
		rawBytes, err := json.Marshal(cfg)
		if err != nil {
			return apperr.Internal("vfs.ConfigureRoomLifetime marshal", err)
		}
		if _, err := tx.Exec(ctx,
			"UPDATE room_settings SET lifetime_json = $1::jsonb, updated_at = NOW() WHERE room_id = $2::uuid",
			string(rawBytes), roomID,
		); err != nil {
			return apperr.Internal("vfs.ConfigureRoomLifetime update", err)
		}
		return nil
	})
}

// SweepExpiredVDRFiles 执行一次 VDR RoomDataLifetime 扫描：仅物理清理超过 (periodDays*24h + 6h Grace Delay) 的过期文件。
func (svc *Service) SweepExpiredVDRFiles(ctx context.Context, now time.Time) (int, error) {
	rows, err := svc.pool.Query(ctx, `
SELECT rs.room_id::text, rs.lifetime_json
FROM room_settings rs JOIN folders f ON f.id = rs.room_id
WHERE f.folder_type = 'virtual_data_room' AND rs.lifetime_json IS NOT NULL`)
	if err != nil {
		return 0, apperr.Internal("vfs.SweepExpiredVDRFiles query rooms", err)
	}
	defer rows.Close()

	type sweepTarget struct {
		roomID string
		cutoff time.Time
	}
	var targets []sweepTarget
	for rows.Next() {
		var roomID string
		var rawBytes []byte
		if err := rows.Scan(&roomID, &rawBytes); err != nil {
			return 0, apperr.Internal("vfs.SweepExpiredVDRFiles scan", err)
		}
		var cfg RoomLifetimeConfig
		if json.Unmarshal(rawBytes, &cfg) == nil && cfg.IsEnabled && cfg.PeriodDays >= 1 {
			retention := time.Duration(cfg.PeriodDays)*24*time.Hour + VDR_LIFETIME_GRACE_DELAY
			targets = append(targets, sweepTarget{roomID: roomID, cutoff: now.Add(-retention)})
		}
	}
	removedCount := 0
	for _, tgt := range targets {
		deletedInRoom, delErr := svc.deleteRoomFilesOlderThan(ctx, tgt.roomID, tgt.cutoff)
		if delErr != nil {
			return removedCount, delErr
		}
		removedCount += deletedInRoom
	}
	return removedCount, nil
}

func (svc *Service) deleteRoomFilesOlderThan(ctx context.Context, roomID string, cutoff time.Time) (int, error) {
	candidateIDs, err := queryUUIDStringList(ctx, svc.pool,
		"SELECT id::text FROM files WHERE root_room_id = $1::uuid AND updated_at < $2",
		roomID, cutoff,
	)
	if err != nil {
		return 0, err
	}
	deletedCount := 0
	for _, fileID := range candidateIDs {
		if svc.isFileActivelyCollaborated(fileID) {
			continue
		}
		hashes, didDelete, delErr := svc.tryDeleteSingleStaleVDRFile(ctx, roomID, fileID, cutoff)
		if delErr != nil {
			return deletedCount, delErr
		}
		if didDelete {
			deletedCount++
			svc.collectBlobsSafely(ctx, hashes)
			svc.notifyReevaluateEntrySessions(ctx, "file", fileID, "vdr_lifetime_expired")
		}
	}
	return deletedCount, nil
}

func (svc *Service) tryDeleteSingleStaleVDRFile(
	ctx context.Context,
	roomID string,
	fileID string,
	cutoff time.Time,
) ([]string, bool, error) {
	var hashes []string
	didDelete := false
	txErr := db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		latestFolderID, isEligible, eligErr := svc.lockAndCheckVDRSweepEligibleInTx(ctx, tx, roomID, fileID, cutoff)
		if eligErr != nil || !isEligible {
			return eligErr
		}
		collected, hashErr := collectFileBlobHashesInTx(ctx, tx, fileID)
		if hashErr == nil {
			hashes = collected
		}
		totalBytes, err := sumAllVersionBytesForFile(ctx, tx, fileID)
		if err != nil {
			return err
		}
		if err := purgePolymorphicEntryMetadataAndGrantsInTx(ctx, tx, nil, []string{fileID}); err != nil {
			return err
		}
		cmdTag, err := tx.Exec(ctx, "DELETE FROM files WHERE id = $1::uuid", fileID)
		if err != nil {
			return apperr.Internal("vfs.tryDeleteSingleStaleVDRFile delete", err)
		}
		if cmdTag.RowsAffected() == 0 {
			return nil
		}
		didDelete = true
		return propagateFolderUsageDelta(ctx, tx, latestFolderID, -1, 0, -totalBytes)
	})
	return hashes, didDelete, txErr
}

func (svc *Service) lockAndCheckVDRSweepEligibleInTx(
	ctx context.Context,
	tx pgx.Tx,
	roomID string,
	fileID string,
	cutoff time.Time,
) (string, bool, error) {
	var latestFolderID, latestRoomID string
	var updatedAt time.Time
	const lockSQL = `SELECT folder_id::text, COALESCE(root_room_id::text, ''), updated_at FROM files WHERE id = $1::uuid FOR UPDATE`
	if err := tx.QueryRow(ctx, lockSQL, fileID).Scan(&latestFolderID, &latestRoomID, &updatedAt); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return "", false, nil
		}
		return "", false, apperr.Internal("vfs.lockAndCheckVDRSweepEligibleInTx lock", err)
	}
	if latestRoomID != roomID || !updatedAt.Before(cutoff) || svc.isFileActivelyCollaborated(fileID) {
		return "", false, nil
	}
	lockerID, err := queryFileLockerUserID(ctx, tx, fileID)
	if err != nil || lockerID == "system" {
		return "", false, err
	}
	var hasPendingRoles bool
	const roleSQL = `SELECT EXISTS (SELECT 1 FROM form_role_mappings WHERE form_file_id = $1::uuid AND is_submitted = FALSE)`
	if err := tx.QueryRow(ctx, roleSQL, fileID).Scan(&hasPendingRoles); err != nil {
		return "", false, apperr.Internal("vfs.lockAndCheckVDRSweepEligibleInTx check roles", err)
	}
	if hasPendingRoles {
		return "", false, nil
	}
	return latestFolderID, true, nil
}

// ReorderVDREntries 更新 VDR 指定父目录下的连续自定义排序序号 files_order（强制逐项校验真实归属父目录防跨房间索引篡改）。
func (svc *Service) ReorderVDREntries(
	ctx context.Context,
	actor AccessContext,
	parentFolderID string,
	items []ReorderItemSpec,
) error {
	return db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		folder, err := loadFolderByID(ctx, tx, parentFolderID, actor.UserID)
		if err != nil {
			return err
		}
		_, caps, err := svc.ResolveFolderAccess(ctx, tx, folder, actor)
		if err != nil || !caps.CanEditExisting {
			return apperr.Forbidden("insufficient permissions to reorder VDR items")
		}
		for idx, spec := range items {
			if err := verifyReorderItemBelongsToParentInTx(ctx, tx, parentFolderID, spec); err != nil {
				return err
			}
			orderVal := spec.SortOrder
			if orderVal <= 0 {
				orderVal = idx + 1
			}
			const upsertSQL = `
INSERT INTO files_order (entry_type, entry_id, parent_folder_id, sort_order)
VALUES ($1, $2::uuid, $3::uuid, $4)
ON CONFLICT (entry_type, entry_id) DO UPDATE SET parent_folder_id = EXCLUDED.parent_folder_id, sort_order = EXCLUDED.sort_order`
			if _, err := tx.Exec(ctx, upsertSQL, spec.EntryType, strings.TrimSpace(spec.EntryID), parentFolderID, orderVal); err != nil {
				return apperr.Internal("vfs.ReorderVDREntries upsert", err)
			}
		}
		return nil
	})
}

func verifyReorderItemBelongsToParentInTx(ctx context.Context, tx pgx.Tx, parentFolderID string, spec ReorderItemSpec) error {
	cleanID := strings.TrimSpace(spec.EntryID)
	if cleanID == "" {
		return apperr.BadRequest("reorder item entryId is required")
	}
	var belongs bool
	switch spec.EntryType {
	case "file":
		if err := tx.QueryRow(ctx, "SELECT EXISTS (SELECT 1 FROM files WHERE id::text = $1 AND folder_id = $2::uuid)", cleanID, parentFolderID).Scan(&belongs); err != nil {
			return apperr.Internal("vfs.verifyReorderItemBelongsToParentInTx check file", err)
		}
	case "folder":
		if err := tx.QueryRow(ctx, "SELECT EXISTS (SELECT 1 FROM folders WHERE id::text = $1 AND parent_id = $2::uuid)", cleanID, parentFolderID).Scan(&belongs); err != nil {
			return apperr.Internal("vfs.verifyReorderItemBelongsToParentInTx check folder", err)
		}
	default:
		return apperr.BadRequest("reorder item entryType must be 'file' or 'folder'")
	}
	if !belongs {
		return apperr.BadRequest("reorder entry does not belong to target parent folder")
	}
	return nil
}

// BuildVDRIndexTree 递归遍历 VDR 房间目录树并拼接多级点号索引（如 1, 1.1, 1.2, 2）。
func (svc *Service) BuildVDRIndexTree(ctx context.Context, actor AccessContext, roomID string) ([]VDRIndexedEntry, string, error) {
	room, err := loadFolderByID(ctx, svc.pool, roomID, actor.UserID)
	if err != nil {
		return nil, "", err
	}
	if room.FolderType != string(access.ROOM_VDR) {
		return nil, "", apperr.BadRequest("index numbering is only supported for Virtual Data Rooms")
	}
	_, caps, err := svc.ResolveFolderAccess(ctx, svc.pool, room, actor)
	if err != nil || !caps.CanRead {
		return nil, "", apperr.Forbidden("insufficient permissions to read VDR index")
	}
	var flat []VDRIndexedEntry
	if err := svc.walkVDRIndexRecursive(ctx, roomID, "", &flat); err != nil {
		return nil, "", err
	}
	return flat, room.Title, nil
}

func (svc *Service) walkVDRIndexRecursive(ctx context.Context, parentID string, prefix string, out *[]VDRIndexedEntry) error {
	currentLevel, err := queryOrderedVDRChildren(ctx, svc.pool, parentID)
	if err != nil {
		return err
	}
	for idx, entry := range currentLevel {
		numStr := strconv.Itoa(idx + 1)
		if prefix != "" {
			numStr = prefix + "." + numStr
		}
		entry.IndexNumber = numStr
		*out = append(*out, entry)
		if entry.EntryType == "folder" {
			if err := svc.walkVDRIndexRecursive(ctx, entry.EntryID, numStr, out); err != nil {
				return err
			}
		}
	}
	return nil
}

func queryOrderedVDRChildren(ctx context.Context, querier db.Querier, parentID string) ([]VDRIndexedEntry, error) {
	const sqlText = `
SELECT item.entry_type, item.entry_id, item.title, item.size_bytes
FROM (
    SELECT 'folder' AS entry_type, f.id::text AS entry_id, f.title, f.used_bytes AS size_bytes,
           COALESCE(fo.sort_order, 999999) AS ord, f.created_at
    FROM folders f LEFT JOIN files_order fo ON fo.entry_type = 'folder' AND fo.entry_id = f.id
    WHERE f.parent_id = $1::uuid AND f.folder_type NOT IN ('ai_hidden', 'in_process_form_folder', 'form_done_folder')
    UNION ALL
    SELECT 'file' AS entry_type, fl.id::text AS entry_id, fl.title, fl.size_bytes,
           COALESCE(fo.sort_order, 999999) AS ord, fl.created_at
    FROM files fl LEFT JOIN files_order fo ON fo.entry_type = 'file' AND fo.entry_id = fl.id
    WHERE fl.folder_id = $1::uuid
) item
ORDER BY item.ord ASC, LOWER(item.title) ASC`
	rows, err := querier.Query(ctx, sqlText, parentID)
	if err != nil {
		return nil, apperr.Internal("vfs.queryOrderedVDRChildren query", err)
	}
	defer rows.Close()

	var list []VDRIndexedEntry
	for rows.Next() {
		var rowItem VDRIndexedEntry
		if scanErr := rows.Scan(&rowItem.EntryType, &rowItem.EntryID, &rowItem.Title, &rowItem.SizeBytes); scanErr != nil {
			return nil, apperr.Internal("vfs.queryOrderedVDRChildren scan", scanErr)
		}
		list = append(list, rowItem)
	}
	return list, rows.Err()
}

// ExportVDRIndexWorkbook 导出 VDR 房间的 {房间名}_index.xlsx 标准工作簿字节流与文件名（受房间 CanDownload 禁下载与水印策略约束）。
func (svc *Service) ExportVDRIndexWorkbook(ctx context.Context, actor AccessContext, roomID string) (string, []byte, error) {
	room, err := loadFolderByID(ctx, svc.pool, roomID, actor.UserID)
	if err != nil {
		return "", nil, err
	}
	if room.FolderType != string(access.ROOM_VDR) {
		return "", nil, apperr.BadRequest("index numbering is only supported for Virtual Data Rooms")
	}
	_, roomCaps, err := svc.ResolveFolderAccess(ctx, svc.pool, room, actor)
	if err != nil || !roomCaps.CanRead {
		return "", nil, apperr.Forbidden("insufficient permissions to read VDR index")
	}
	if !roomCaps.CanDownload {
		return "", nil, apperr.Forbidden("downloading VDR index workbook is forbidden by room security policy")
	}
	var items []VDRIndexedEntry
	if err := svc.walkVDRIndexRecursive(ctx, roomID, "", &items); err != nil {
		return "", nil, err
	}
	rows := make([][]string, 0, len(items)+1)
	rows = append(rows, []string{"Index", "Type", "Title", "Size (Bytes)"})
	for _, entryItem := range items {
		rows = append(rows, []string{entryItem.IndexNumber, entryItem.EntryType, entryItem.Title, fmt.Sprintf("%d", entryItem.SizeBytes)})
	}
	xlsxBytes, err := xlsxgen.BuildSimpleWorkbook("VDR Index", rows)
	if err != nil {
		return "", nil, apperr.Internal("vfs.ExportVDRIndexWorkbook build xlsx", err)
	}
	fileName := strings.TrimSpace(room.Title) + "_index.xlsx"
	return fileName, xlsxBytes, nil
}

// VerifyRoomManagerAccess 校验调用者对目标协作房间具备 CanManageRoom 管理权限。
func (svc *Service) VerifyRoomManagerAccess(ctx context.Context, actor AccessContext, roomID string) error {
	return db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		return svc.verifyRoomManagerInTx(ctx, tx, actor, roomID, false)
	})
}

func (svc *Service) verifyRoomManagerInTx(ctx context.Context, tx pgx.Tx, actor AccessContext, roomID string, requireVDR bool) error {
	if err := acquireRoomLifecycleLockInTx(ctx, tx, roomID, false); err != nil {
		return err
	}
	room, err := loadFolderByID(ctx, tx, roomID, actor.UserID)
	if err != nil {
		return err
	}
	if !isRoomFolderType(room.FolderType) {
		return apperr.BadRequest("target folder is not a collaboration room")
	}
	if err := acquireRoomLifecycleLockInTx(ctx, tx, room.ID, false); err != nil {
		return err
	}
	if room.RootFolderType == "archive_root" {
		return apperr.Conflict("cannot modify settings or members of an archived room; unarchive it first")
	}
	if requireVDR && room.FolderType != string(access.ROOM_VDR) {
		return apperr.BadRequest("feature is restricted to Virtual Data Rooms")
	}
	_, caps, err := svc.ResolveFolderAccess(ctx, tx, room, actor)
	if err != nil || !caps.CanManageRoom {
		return apperr.Forbidden("only room manager or owner can update room settings")
	}
	return nil
}
