package vfs

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/db"
	"weboffice/docspace-server/internal/storage"
)

// RoomGroupRecord 表示用户个人维度的普通房间分组或表单房间分组。
type RoomGroupRecord struct {
	ID          string    `json:"id"`
	Name        string    `json:"name"`
	Icon        string    `json:"icon"`
	SectionKind string    `json:"sectionKind"`
	RoomIDs     []string  `json:"roomIds"`
	CreatedAt   time.Time `json:"createdAt"`
}

// RoomInviteLinkOptions 保存在 access_grants.options_json 中的房间计数邀请链接配置。
type RoomInviteLinkOptions struct {
	MaxUseCount     int        `json:"maxUseCount"`
	CurrentUseCount int        `json:"currentUseCount"`
	ExpiresAt       *time.Time `json:"expiresAt,omitempty"`
}

// RoomInviteLinkRecord 描述房间成员邀请链接状态。
type RoomInviteLinkRecord struct {
	RoomID          string                `json:"roomId"`
	LinkToken       string                `json:"linkToken"`
	ShareRole       access.ShareRole      `json:"shareRole"`
	Options         RoomInviteLinkOptions `json:"options"`
}

// ReassignExecutionSummary 汇总离职数据重分配实际迁转的房间与共享文件数量。
type ReassignExecutionSummary struct {
	ReassignedRoomsCount int    `json:"reassignedRoomsCount"`
	ReassignedFilesCount int    `json:"reassignedFilesCount"`
	TargetFolderID       string `json:"targetFolderId,omitempty"`
}

// SetRoomPinned 为当前用户置顶或取消置顶房间（普通房间与 AI 房间独立校验 max_pinned_rooms 上限）。
func (svc *Service) SetRoomPinned(ctx context.Context, actor AccessContext, roomID string, shouldPin bool) error {
	if !actor.IsAuthenticated {
		return apperr.Unauthorized("authentication required")
	}
	return db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		room, err := loadFolderByID(ctx, tx, roomID, actor.UserID)
		if err != nil || !isRoomFolderType(room.FolderType) {
			return apperr.NotFound("room not found")
		}
		if !shouldPin {
			return detachSystemTagInTx(ctx, tx, actor.UserID, "pin", "folder", roomID)
		}
		_, caps, err := svc.ResolveFolderAccess(ctx, tx, room, actor)
		if err != nil || !caps.CanRead {
			return apperr.Forbidden("insufficient permissions to pin room")
		}
		if err := verifyPinQuotaInTx(ctx, tx, actor.UserID, room.FolderType == string(access.ROOM_AI)); err != nil {
			return err
		}
		return attachSystemTagInTx(ctx, tx, actor.UserID, "pin", "pinned", "folder", roomID, actor.UserID)
	})
}

func verifyPinQuotaInTx(ctx context.Context, tx pgx.Tx, userID string, isAIRoom bool) error {
	var maxPinned, currentPinned int
	if err := tx.QueryRow(ctx, "SELECT max_pinned_rooms FROM portal_settings WHERE singleton_id = 1").Scan(&maxPinned); err != nil {
		return apperr.Internal("vfs.verifyPinQuotaInTx max_pinned", err)
	}
	const countSQL = `
SELECT COUNT(*) FROM tag_links tl
JOIN tags tg ON tg.id = tl.tag_id
JOIN folders f ON f.id = tl.entry_id
WHERE tg.owner_id = $1::uuid AND tg.tag_type = 'pin' AND tl.entry_type = 'folder'
  AND (($2 = TRUE AND f.folder_type = 'ai_room') OR ($2 = FALSE AND f.folder_type <> 'ai_room'))`
	if err := tx.QueryRow(ctx, countSQL, userID, isAIRoom).Scan(&currentPinned); err != nil {
		return apperr.Internal("vfs.verifyPinQuotaInTx count", err)
	}
	if currentPinned >= maxPinned {
		return apperr.Conflict("maximum pinned rooms limit reached for this partition")
	}
	return nil
}

// CreateRoomGroup 创建用户个人的房间分组（拒绝无个人空间的 guest，sectionKind = 'rooms' 或 'forms'）。
func (svc *Service) CreateRoomGroup(ctx context.Context, actor AccessContext, name string, icon string, sectionKind string) (RoomGroupRecord, error) {
	if !actor.IsAuthenticated || strings.TrimSpace(actor.UserID) == "" {
		return RoomGroupRecord{}, apperr.Unauthorized("authentication required")
	}
	if !access.ResolvePortalCapabilities(actor.PortalType).HasPersonalSpace {
		return RoomGroupRecord{}, apperr.Forbidden("guest accounts cannot create personal room groups")
	}
	cleanName := strings.TrimSpace(name)
	kind := strings.ToLower(strings.TrimSpace(sectionKind))
	if cleanName == "" || (kind != "rooms" && kind != "forms") {
		return RoomGroupRecord{}, apperr.BadRequest("valid group name and sectionKind ('rooms' or 'forms') are required")
	}
	rec := RoomGroupRecord{Name: cleanName, Icon: strings.TrimSpace(icon), SectionKind: kind, RoomIDs: []string{}}
	const sqlText = `INSERT INTO room_groups (user_id, name, icon, section_kind) VALUES ($1::uuid, $2, $3, $4) RETURNING id::text, created_at`
	if err := svc.pool.QueryRow(ctx, sqlText, actor.UserID, rec.Name, rec.Icon, rec.SectionKind).Scan(&rec.ID, &rec.CreatedAt); err != nil {
		return RoomGroupRecord{}, apperr.Internal("vfs.CreateRoomGroup insert", err)
	}
	return rec, nil
}

// AssignRoomToGroup 将指定房间加入用户个人的某个房间分组（拒绝 guest 并校验目标房间 CanRead）。
func (svc *Service) AssignRoomToGroup(ctx context.Context, actor AccessContext, groupID string, roomID string) error {
	if !actor.IsAuthenticated || strings.TrimSpace(actor.UserID) == "" {
		return apperr.Unauthorized("authentication required")
	}
	if !access.ResolvePortalCapabilities(actor.PortalType).HasPersonalSpace {
		return apperr.Forbidden("guest accounts cannot manage personal room groups")
	}
	var ownerID string
	if err := svc.pool.QueryRow(ctx, "SELECT user_id::text FROM room_groups WHERE id = $1::uuid", groupID).Scan(&ownerID); err != nil {
		return apperr.NotFound("room group not found")
	}
	if ownerID != actor.UserID {
		return apperr.Forbidden("room group belongs to another user")
	}
	room, err := loadFolderByID(ctx, svc.pool, strings.TrimSpace(roomID), actor.UserID)
	if err != nil || !isRoomFolderType(room.FolderType) || room.RootFolderType == "trash_root" {
		return apperr.NotFound("room not found")
	}
	_, caps, accErr := svc.ResolveFolderAccess(ctx, svc.pool, room, actor)
	if accErr != nil || !caps.CanRead {
		return apperr.Forbidden("insufficient permissions to assign room to group")
	}
	if _, err := svc.pool.Exec(ctx,
		"INSERT INTO room_group_items (group_id, room_id) VALUES ($1::uuid, $2::uuid) ON CONFLICT DO NOTHING",
		groupID, room.ID,
	); err != nil {
		return apperr.Internal("vfs.AssignRoomToGroup insert", err)
	}
	return nil
}

// ListRoomGroups 查询当前用户在指定 sectionKind 下的全部房间分组及绑定的 roomIds。
func (svc *Service) ListRoomGroups(ctx context.Context, actor AccessContext, sectionKind string) ([]RoomGroupRecord, error) {
	rows, err := svc.pool.Query(ctx,
		"SELECT id::text, name, icon, section_kind, created_at FROM room_groups WHERE user_id = $1::uuid AND ($2 = '' OR section_kind = $2) ORDER BY created_at ASC",
		actor.UserID, strings.TrimSpace(sectionKind),
	)
	if err != nil {
		return nil, apperr.Internal("vfs.ListRoomGroups query", err)
	}
	defer rows.Close()

	groups := make([]RoomGroupRecord, 0)
	groupIDs := make([]string, 0)
	for rows.Next() {
		var grp RoomGroupRecord
		if err := rows.Scan(&grp.ID, &grp.Name, &grp.Icon, &grp.SectionKind, &grp.CreatedAt); err != nil {
			return nil, apperr.Internal("vfs.ListRoomGroups scan", err)
		}
		grp.RoomIDs = []string{}
		groups = append(groups, grp)
		groupIDs = append(groupIDs, grp.ID)
	}
	if err := rows.Err(); err != nil {
		return nil, apperr.Internal("vfs.ListRoomGroups rows", err)
	}
	if len(groupIDs) == 0 {
		return groups, nil
	}
	roomsByGroup, err := loadBatchRoomGroupItemsMap(ctx, svc.pool, groupIDs)
	if err != nil {
		return nil, err
	}
	for idx := range groups {
		if assignedIDs, hasItems := roomsByGroup[groups[idx].ID]; hasItems {
			groups[idx].RoomIDs = assignedIDs
		}
	}
	return groups, nil
}

func loadBatchRoomGroupItemsMap(ctx context.Context, querier db.Querier, groupIDs []string) (map[string][]string, error) {
	const itemSQL = `
SELECT rgi.group_id::text, rgi.room_id::text
FROM room_group_items rgi
JOIN folders f ON f.id = rgi.room_id
WHERE rgi.group_id = ANY($1::uuid[])
  AND f.root_folder_type <> 'archive_root'
ORDER BY rgi.created_at ASC`
	rows, err := querier.Query(ctx, itemSQL, groupIDs)
	if err != nil {
		return nil, apperr.Internal("vfs.loadBatchRoomGroupItemsMap query", err)
	}
	defer rows.Close()

	grouped := make(map[string][]string, len(groupIDs))
	for rows.Next() {
		var groupID, roomID string
		if scanErr := rows.Scan(&groupID, &roomID); scanErr != nil {
			return nil, apperr.Internal("vfs.loadBatchRoomGroupItemsMap scan", scanErr)
		}
		grouped[groupID] = append(grouped[groupID], roomID)
	}
	return grouped, rows.Err()
}

// ArchiveRoom 对标 DocSpace 归档法则：迁入 files/archive/，自动清空保留期策略并拔除全员置顶标签。
func (svc *Service) ArchiveRoom(ctx context.Context, actor AccessContext, roomID string) (FolderEntry, error) {
	var out FolderEntry
	err := db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		if _, err := acquireRoomTopologyAndQuotaLocksInTx(ctx, tx, roomID, actor.UserID); err != nil {
			return err
		}
		if err := svc.verifyRoomManagerInTx(ctx, tx, actor, roomID, false); err != nil {
			return err
		}
		archiveRootID, err := queryBunchFolderID(ctx, tx, "files/archive/")
		if err != nil {
			return err
		}
		if err := reparentRoomRootInTx(ctx, tx, roomID, archiveRootID, "archive_root"); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, "UPDATE room_settings SET lifetime_json = NULL, updated_at = NOW() WHERE room_id = $1::uuid", roomID); err != nil {
			return apperr.Internal("vfs.ArchiveRoom clear lifetime", err)
		}
		const clearPinsSQL = `
DELETE FROM tag_links tl USING tags tg
WHERE tl.tag_id = tg.id AND tg.tag_type = 'pin' AND tl.entry_type = 'folder' AND tl.entry_id = $1::uuid`
		if _, err := tx.Exec(ctx, clearPinsSQL, roomID); err != nil {
			return apperr.Internal("vfs.ArchiveRoom clear pins", err)
		}
		out, err = loadFolderByID(ctx, tx, roomID, actor.UserID)
		return err
	})
	return out, err
}

// UnarchiveRoom 将归档房间恢复回活跃房间分区。
func (svc *Service) UnarchiveRoom(ctx context.Context, actor AccessContext, roomID string) (FolderEntry, error) {
	var out FolderEntry
	err := db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		room, err := acquireRoomTopologyAndQuotaLocksInTx(ctx, tx, roomID, actor.UserID)
		if err != nil {
			return err
		}
		if err := verifyRoomUnarchivePermissionInTx(ctx, tx, actor, room); err != nil {
			return err
		}
		bunchKey := resolveRoomParentBunchKey(access.RoomType(room.FolderType))
		destRootID, err := queryBunchFolderID(ctx, tx, bunchKey)
		if err != nil {
			return err
		}
		restoredRootType := resolveRoomRootFolderType(access.RoomType(room.FolderType))
		if err := reparentRoomRootInTx(ctx, tx, roomID, destRootID, restoredRootType); err != nil {
			return err
		}
		out, err = loadFolderByID(ctx, tx, roomID, actor.UserID)
		return err
	})
	return out, err
}

func verifyRoomUnarchivePermissionInTx(ctx context.Context, tx pgx.Tx, actor AccessContext, room FolderEntry) error {
	if !isRoomFolderType(room.FolderType) {
		return apperr.BadRequest("target folder is not a collaboration room")
	}
	memberRole, err := evaluateRoomMemberRole(ctx, tx, room.ID, room.OwnerID, actor)
	if err != nil {
		return err
	}
	if memberRole == access.ROLE_NONE || memberRole == access.ROLE_RESTRICT {
		return apperr.Forbidden("only room owner, room manager, or portal admin can unarchive room")
	}
	normalized := access.NormalizeRoleForUserAndRoom(actor.PortalType, access.RoomType(room.FolderType), memberRole)
	caps := access.EvaluateEntryCapabilities(actor.PortalType, access.RoomType(room.FolderType), normalized, false, false)
	if !caps.CanManageRoom {
		return apperr.Forbidden("only room owner, room manager, or portal admin can unarchive room")
	}
	return nil
}

func acquireRoomTopologyAndQuotaLocksInTx(
	ctx context.Context,
	tx pgx.Tx,
	roomID string,
	viewerUserID string,
) (FolderEntry, error) {
	if err := acquireRoomLifecycleLockInTx(ctx, tx, roomID, true); err != nil {
		return FolderEntry{}, err
	}
	if err := acquireFolderTreeTopologyLockInTx(ctx, tx); err != nil {
		return FolderEntry{}, err
	}
	if err := acquireQuotaAdvisoryLockIfTx(ctx, tx, "room:"+roomID); err != nil {
		return FolderEntry{}, err
	}
	room, err := loadFolderForUpdateInTx(ctx, tx, roomID, viewerUserID)
	if err != nil || !isRoomFolderType(room.FolderType) {
		if err != nil {
			return FolderEntry{}, err
		}
		return FolderEntry{}, apperr.NotFound("room not found")
	}
	return room, nil
}

func reparentRoomRootInTx(ctx context.Context, tx pgx.Tx, roomID string, newParentRootID string, newRootType string) error {
	cmdTag, err := tx.Exec(ctx,
		"UPDATE folders SET parent_id = $1::uuid, root_folder_type = $2, updated_at = NOW() WHERE id = $3::uuid",
		newParentRootID, newRootType, roomID,
	)
	if err != nil {
		return apperr.Internal("vfs.reparentRoomRootInTx update room", err)
	}
	if cmdTag.RowsAffected() != 1 {
		return apperr.NotFound("room not found")
	}
	if _, err := tx.Exec(ctx,
		"UPDATE folders SET root_folder_type = $1 WHERE root_room_id = $2::uuid",
		newRootType, roomID,
	); err != nil {
		return apperr.Internal("vfs.reparentRoomRootInTx update subtree", err)
	}
	if _, err := tx.Exec(ctx,
		"UPDATE files SET root_folder_type = $1 WHERE root_room_id = $2::uuid",
		newRootType, roomID,
	); err != nil {
		return apperr.Internal("vfs.reparentRoomRootInTx update files", err)
	}
	const rebuildSQL = `
DELETE FROM folder_tree
WHERE folder_id IN (SELECT folder_id FROM folder_tree WHERE parent_id = $1::uuid)
  AND parent_id NOT IN (SELECT folder_id FROM folder_tree WHERE parent_id = $1::uuid)`
	if _, err := tx.Exec(ctx, rebuildSQL, roomID); err != nil {
		return apperr.Internal("vfs.reparentRoomRootInTx prune old root closure", err)
	}
	const attachSQL = `
INSERT INTO folder_tree (parent_id, folder_id, level)
SELECT anc.parent_id, sub.folder_id, anc.level + sub.level + 1
FROM folder_tree anc CROSS JOIN folder_tree sub
WHERE anc.folder_id = $1::uuid AND sub.parent_id = $2::uuid`
	if _, err := tx.Exec(ctx, attachSQL, newParentRootID, roomID); err != nil {
		return apperr.Internal("vfs.reparentRoomRootInTx attach new root closure", err)
	}
	return nil
}

// CloneRoomOrSaveTemplate 复制房间、存为房间模板（saveAsTemplate=true）或从模板创建新房间，自动跳过表单草稿/结果目录并按权限脱敏 AI 配置。
func (svc *Service) CloneRoomOrSaveTemplate(
	ctx context.Context,
	actor AccessContext,
	sourceRoomID string,
	newTitle string,
	saveAsTemplate bool,
) (FolderEntry, error) {
	portalCaps := access.ResolvePortalCapabilities(actor.PortalType)
	if !portalCaps.CanCreateRooms {
		return FolderEntry{}, apperr.Forbidden("insufficient permissions to clone rooms or templates")
	}
	var cloned FolderEntry
	err := db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		srcRoom, canManageSrc, err := svc.loadAndVerifyClonableSourceRoomInTx(ctx, tx, actor, sourceRoomID, saveAsTemplate, portalCaps.CanManagePortal)
		if err != nil {
			return err
		}
		cloneBytes, defRoomQuota, err := svc.verifyCloneTenantQuotaInTx(ctx, tx, srcRoom.ID)
		if err != nil {
			return err
		}
		destRoom, err := svc.createClonedRoomShellInTx(ctx, tx, srcRoom, actor.UserID, newTitle, saveAsTemplate)
		if err != nil {
			return err
		}
		if err := copyClonedRoomSettingsAndAgentInTx(ctx, tx, srcRoom, destRoom, canManageSrc, saveAsTemplate); err != nil {
			return err
		}
		if err := verifyClonedRoomQuotaInTx(ctx, tx, actor, destRoom.ID, defRoomQuota, cloneBytes, saveAsTemplate); err != nil {
			return err
		}
		if err := svc.cloneRoomTreeAndAIKnowledgeInTx(ctx, tx, srcRoom, destRoom, actor.UserID); err != nil {
			return err
		}
		cloned, err = loadFolderByID(ctx, tx, destRoom.ID, actor.UserID)
		return err
	})
	return cloned, err
}

func (svc *Service) loadAndVerifyClonableSourceRoomInTx(
	ctx context.Context,
	tx pgx.Tx,
	actor AccessContext,
	sourceRoomID string,
	saveAsTemplate bool,
	isPortalAdmin bool,
) (FolderEntry, bool, error) {
	srcRoom, err := loadFolderByID(ctx, tx, sourceRoomID, actor.UserID)
	if err != nil || !isRoomFolderType(srcRoom.FolderType) {
		return FolderEntry{}, false, apperr.NotFound("source room or template not found")
	}
	_, caps, err := svc.ResolveFolderAccess(ctx, tx, srcRoom, actor)
	if err != nil || !caps.CanRead || (!caps.CanManageRoom && !caps.CanDownload) {
		return FolderEntry{}, false, apperr.Forbidden("insufficient permissions to clone room when download is restricted or watermarked")
	}
	if saveAsTemplate && !caps.CanManageRoom && !isPortalAdmin {
		return FolderEntry{}, false, apperr.Forbidden("only room manager or portal admin can save room as template")
	}
	return srcRoom, caps.CanManageRoom, nil
}

func (svc *Service) verifyCloneTenantQuotaInTx(ctx context.Context, tx pgx.Tx, srcRoomID string) (int64, int64, error) {
	tenantQuota, defRoomQuota, err := queryPortalStorageLimits(ctx, tx)
	if err != nil {
		return 0, 0, err
	}
	if tenantQuota >= 0 {
		if err := acquireQuotaAdvisoryLockIfTx(ctx, tx, "tenant:global"); err != nil {
			return 0, 0, err
		}
	}
	var cloneBytes int64
	const sumSQL = `
SELECT COALESCE(SUM(fl.size_bytes), 0)
FROM files fl
JOIN folders fd ON fd.id = fl.folder_id
WHERE (fd.id = $1::uuid OR (fd.root_room_id = $1::uuid AND fd.folder_type IN ('default', 'ai_knowledge')))`
	if err := tx.QueryRow(ctx, sumSQL, srcRoomID).Scan(&cloneBytes); err != nil {
		return 0, 0, apperr.Internal("vfs.verifyCloneTenantQuotaInTx sum", err)
	}
	var reservedBytes int64
	if svc != nil && svc.chunkMgr != nil {
		reservedBytes = svc.chunkMgr.ActiveReservedBytesTotal()
	}
	if tenantQuota == 0 || cloneBytes+reservedBytes > 0 {
		if err := checkTenantTotalQuota(ctx, tx, tenantQuota, cloneBytes+reservedBytes); err != nil {
			return 0, 0, err
		}
	}
	return cloneBytes, defRoomQuota, nil
}

func verifyClonedRoomQuotaInTx(
	ctx context.Context,
	tx pgx.Tx,
	actor AccessContext,
	destRoomID string,
	defRoomQuota int64,
	cloneBytes int64,
	saveAsTemplate bool,
) error {
	isPortalAdmin := access.ResolvePortalCapabilities(actor.PortalType).CanManagePortal
	if saveAsTemplate && isPortalAdmin {
		return nil
	}
	if err := acquireQuotaAdvisoryLockIfTx(ctx, tx, "room:"+destRoomID); err != nil {
		return err
	}
	if !isPortalAdmin && defRoomQuota >= 0 {
		if _, err := tx.Exec(ctx,
			"UPDATE room_settings SET quota_bytes = $1, updated_at = NOW() WHERE room_id = $2::uuid AND quota_bytes > $1",
			defRoomQuota, destRoomID,
		); err != nil {
			return apperr.Internal("vfs.verifyClonedRoomQuotaInTx clamp quota", err)
		}
		if defRoomQuota == 0 || cloneBytes > defRoomQuota {
			return apperr.Forbidden("room storage quota exceeded")
		}
	}
	return checkRoomQuota(ctx, tx, destRoomID, defRoomQuota, cloneBytes)
}

func copyClonedRoomSettingsAndAgentInTx(
	ctx context.Context,
	tx pgx.Tx,
	srcRoom FolderEntry,
	destRoom FolderEntry,
	canManageSrcRoom bool,
	saveAsTemplate bool,
) error {
	const copySettingsSQL = `
UPDATE room_settings dst
SET logo_color = src.logo_color, cover_url = src.cover_url, cover_image_url = src.cover_image_url,
    is_indexing = src.is_indexing, quota_bytes = src.quota_bytes, is_deny_download = src.is_deny_download,
    watermark_json = src.watermark_json, lifetime_json = NULL,
    save_form_as_xlsx = src.save_form_as_xlsx, chat_settings_json = src.chat_settings_json, updated_at = NOW()
FROM room_settings src
WHERE dst.room_id = $1::uuid AND src.room_id = $2::uuid`
	if _, err := tx.Exec(ctx, copySettingsSQL, destRoom.ID, srcRoom.ID); err != nil {
		return apperr.Internal("vfs.copyClonedRoomSettingsAndAgentInTx settings", err)
	}
	var coverImgURL *string
	var rawAgentJSON []byte
	if err := tx.QueryRow(ctx, "SELECT cover_image_url, agent_config_json FROM folders WHERE id = $1::uuid", srcRoom.ID).Scan(&coverImgURL, &rawAgentJSON); err != nil {
		return apperr.Internal("vfs.copyClonedRoomSettingsAndAgentInTx query folder meta", err)
	}
	sanitizedAgentStr, err := sanitizeClonedAgentConfigJSON(rawAgentJSON, canManageSrcRoom, saveAsTemplate)
	if err != nil {
		return err
	}
	const updFolderMetaSQL = `UPDATE folders SET cover_image_url = $1, agent_config_json = $2::jsonb, updated_at = NOW() WHERE id = $3::uuid`
	if _, err := tx.Exec(ctx, updFolderMetaSQL, coverImgURL, sanitizedAgentStr, destRoom.ID); err != nil {
		return apperr.Internal("vfs.copyClonedRoomSettingsAndAgentInTx folder meta", err)
	}
	return nil
}

func sanitizeClonedAgentConfigJSON(rawAgentJSON []byte, canManageSrcRoom bool, saveAsTemplate bool) (*string, error) {
	if len(rawAgentJSON) == 0 || strings.TrimSpace(string(rawAgentJSON)) == "null" {
		return nil, nil
	}
	if canManageSrcRoom && !saveAsTemplate {
		rawStr := string(rawAgentJSON)
		return &rawStr, nil
	}
	var cfgMap map[string]any
	if err := json.Unmarshal(rawAgentJSON, &cfgMap); err != nil || cfgMap == nil {
		return nil, nil
	}
	if !canManageSrcRoom || saveAsTemplate {
		cfgMap["enabledMcpIds"] = []string{}
	}
	if !canManageSrcRoom {
		cfgMap["systemPrompt"] = ""
	}
	encoded, err := json.Marshal(cfgMap)
	if err != nil {
		return nil, apperr.Internal("vfs.sanitizeClonedAgentConfigJSON marshal", err)
	}
	encodedStr := string(encoded)
	return &encodedStr, nil
}

func (svc *Service) cloneRoomTreeAndAIKnowledgeInTx(ctx context.Context, tx pgx.Tx, srcRoom FolderEntry, destRoom FolderEntry, actorUserID string) error {
	if err := copyClonedFolderMetadataAndOrderInTx(ctx, tx, srcRoom.ID, destRoom.ID, "", actorUserID); err != nil {
		return err
	}
	if err := svc.cloneRoomTreeSkippingWorkflowFolders(ctx, tx, srcRoom.ID, destRoom, actorUserID); err != nil {
		return err
	}
	if srcRoom.FolderType != string(access.ROOM_AI) {
		return nil
	}
	srcKb, srcErr := loadRoomSpecialSubfolderInTx(ctx, tx, srcRoom.ID, "ai_knowledge", actorUserID)
	destKb, dstErr := loadRoomSpecialSubfolderInTx(ctx, tx, destRoom.ID, "ai_knowledge", actorUserID)
	if srcErr != nil || dstErr != nil {
		return nil
	}
	return svc.cloneDirectFilesInFolderInTx(ctx, tx, srcKb.ID, destKb, actorUserID)
}

func (svc *Service) createClonedRoomShellInTx(
	ctx context.Context,
	tx pgx.Tx,
	srcRoom FolderEntry,
	actorUserID string,
	newTitle string,
	saveAsTemplate bool,
) (FolderEntry, error) {
	roomType := access.RoomType(srcRoom.FolderType)
	targetBunch := resolveRoomParentBunchKey(roomType)
	rootType := resolveRoomRootFolderType(roomType)
	if saveAsTemplate {
		targetBunch = "files/roomtemplates/"
		rootType = "room_templates_root"
	}
	parentRootID, err := queryBunchFolderID(ctx, tx, targetBunch)
	if err != nil {
		return FolderEntry{}, err
	}
	title := strings.TrimSpace(newTitle)
	if title == "" {
		title = srcRoom.Title + " (Copy)"
	}
	destRoom, err := insertRoomFolderAndSettingsInTx(ctx, tx, parentRootID, actorUserID, title, srcRoom.Description, roomType, UNLIMITED_OR_DEFAULT_QUOTA)
	if err != nil {
		return FolderEntry{}, err
	}
	return svc.finalizeClonedRoomShellGrantsInTx(ctx, tx, destRoom, parentRootID, rootType, roomType, actorUserID, saveAsTemplate)
}

func (svc *Service) finalizeClonedRoomShellGrantsInTx(
	ctx context.Context,
	tx pgx.Tx,
	destRoom FolderEntry,
	parentRootID string,
	rootType string,
	roomType access.RoomType,
	actorUserID string,
	saveAsTemplate bool,
) (FolderEntry, error) {
	if saveAsTemplate {
		if err := reparentRoomRootInTx(ctx, tx, destRoom.ID, parentRootID, rootType); err != nil {
			return FolderEntry{}, err
		}
		destRoom.RootFolderType = rootType
	}
	if _, err := upsertSubjectGrantInTx(ctx, tx, "folder", destRoom.ID, "user", actorUserID, access.ROLE_ROOM_OWNER, actorUserID); err != nil {
		return FolderEntry{}, err
	}
	if err := initSpecialRoomSubfoldersInTx(ctx, tx, destRoom, actorUserID); err != nil {
		return FolderEntry{}, err
	}
	if !saveAsTemplate && (roomType == access.ROOM_PUBLIC || roomType == access.ROOM_FILLING_FORMS) {
		if _, err := handlePrimaryLinkRevocation(ctx, tx, "folder", destRoom.ID, string(roomType), actorUserID); err != nil {
			return FolderEntry{}, err
		}
	}
	return destRoom, nil
}

func (svc *Service) cloneRoomTreeSkippingWorkflowFolders(ctx context.Context, tx pgx.Tx, srcFolderID string, destFolder FolderEntry, actorUserID string) error {
	if err := svc.cloneDirectFilesInFolderInTx(ctx, tx, srcFolderID, destFolder, actorUserID); err != nil {
		return err
	}
	subIDs, err := queryUUIDStringList(ctx, tx,
		"SELECT id::text FROM folders WHERE parent_id = $1::uuid AND folder_type = 'default' ORDER BY created_at ASC",
		srcFolderID,
	)
	if err != nil {
		return err
	}
	for _, subID := range subIDs {
		srcSub, err := loadFolderByID(ctx, tx, subID, actorUserID)
		if err != nil {
			return err
		}
		destSub, err := insertSubfolderAndClosureInTx(ctx, tx, destFolder, srcSub.Title, srcSub.Description, actorUserID)
		if err != nil {
			return err
		}
		if err := copyClonedFolderMetadataAndOrderInTx(ctx, tx, srcSub.ID, destSub.ID, destFolder.ID, actorUserID); err != nil {
			return err
		}
		if err := svc.cloneRoomTreeSkippingWorkflowFolders(ctx, tx, srcSub.ID, destSub, actorUserID); err != nil {
			return err
		}
	}
	return nil
}

func (svc *Service) cloneDirectFilesInFolderInTx(ctx context.Context, tx pgx.Tx, srcFolderID string, destFolder FolderEntry, actorUserID string) error {
	fileIDs, err := queryUUIDStringList(ctx, tx, "SELECT id::text FROM files WHERE folder_id = $1::uuid ORDER BY created_at ASC", srcFolderID)
	if err != nil {
		return err
	}
	for _, fid := range fileIDs {
		srcFile, blobKey, err := loadFileWithBlobKey(ctx, tx, fid, actorUserID)
		if err != nil {
			return err
		}
		if err := verifyAndLockBlobForWriteInTx(ctx, tx, svc.blobStore, srcFile.BlobSHA256); err != nil {
			return err
		}
		blobRef := buildStoredBlobRef(blobKey, srcFile.BlobSHA256, srcFile.SizeBytes)
		clonedFile, err := svc.insertFreshFileAndFirstVersionInTx(ctx, tx, destFolder, actorUserID, srcFile.Title, srcFile.Ext, srcFile.MimeType, srcFile.ComponentKind, blobRef)
		if err != nil {
			return err
		}
		if err := copyClonedFileAttributesInTx(ctx, tx, srcFile.ID, clonedFile.ID, destFolder.ID, actorUserID, true); err != nil {
			return err
		}
	}
	return nil
}

func buildStoredBlobRef(blobKey string, sha256Hex string, sizeBytes int64) storage.StoredBlob {
	return storage.StoredBlob{
		BlobKey:   blobKey,
		SHA256Hex: sha256Hex,
		SizeBytes: sizeBytes,
	}
}

const checkActiveMemberPendingFormRoleSQL = `
SELECT EXISTS (
    SELECT 1 FROM form_role_mappings frm
    JOIN files fl ON fl.id = frm.form_file_id
    WHERE (frm.room_id = $1::uuid OR fl.root_room_id = $1::uuid)
      AND frm.user_id = $2::uuid
      AND frm.is_submitted = FALSE
      AND fl.root_folder_type <> 'trash_root'
)`

const deleteRemovedMemberPendingFormRolesSQL = `
DELETE FROM form_role_mappings
WHERE user_id = $2::uuid
  AND is_submitted = FALSE
  AND (room_id = $1::uuid OR form_file_id IN (SELECT id FROM files WHERE root_room_id = $1::uuid))`

const insertRemoveRoomMemberAuditSQL = `
INSERT INTO audit_events (actor_id, actor_name, action, entry_type, entry_id, room_id, target_user_id, client_ip)
VALUES ($1::uuid, COALESCE((SELECT display_name FROM users WHERE id = $1::uuid), ''), 'room.remove_user', 'folder', $2::uuid, $2::uuid, $3::uuid, $4)`

const releaseMemberRoomFileLocksSQL = `
DELETE FROM tag_links tl
USING tags tg, files fl
WHERE tl.tag_id = tg.id
  AND tl.entry_type = 'file'
  AND tl.entry_id = fl.id
  AND fl.root_room_id = $1::uuid
  AND tg.owner_id IS NULL
  AND tg.tag_type = 'locked'
  AND tg.name <> 'system'
  AND (tg.name = $2 OR tl.created_by = $2::uuid)`

func releaseMemberRoomFileLocksInTx(ctx context.Context, tx pgx.Tx, roomID string, memberUserID string) error {
	if _, err := tx.Exec(ctx, releaseMemberRoomFileLocksSQL, roomID, memberUserID); err != nil {
		return apperr.Internal("vfs.releaseMemberRoomFileLocksInTx delete locks", err)
	}
	return nil
}

// RemoveRoomMember 移除房间成员：遵守房主与自身保护，拦截未完结 VDR 表单角色，对群组继承成员写入 restrict 直授封禁，释放文件锁并重算协同。
func (svc *Service) RemoveRoomMember(ctx context.Context, actor AccessContext, roomID string, targetUserID string, clientIP string) error {
	cleanTargetID := strings.TrimSpace(targetUserID)
	if cleanTargetID == "" {
		return apperr.BadRequest("target userId is required")
	}
	err := db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		if err := svc.verifyRoomManagerInTx(ctx, tx, actor, roomID, false); err != nil {
			return err
		}
		room, err := loadFolderByID(ctx, tx, roomID, actor.UserID)
		if err != nil {
			return err
		}
		if err := validateRemoveRoomMemberTargetInTx(ctx, tx, room, actor, cleanTargetID); err != nil {
			return err
		}
		if err := releaseMemberRoomFileLocksInTx(ctx, tx, room.ID, cleanTargetID); err != nil {
			return err
		}
		if err := evictRoomMemberGrantsInTx(ctx, tx, room.ID, cleanTargetID, actor.UserID); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, insertRemoveRoomMemberAuditSQL, actor.UserID, room.ID, cleanTargetID, clientIP); err != nil {
			return apperr.Internal("vfs.RemoveRoomMember write audit", err)
		}
		return nil
	})
	if err == nil {
		svc.notifyReevaluateEntrySessions(ctx, "folder", roomID, "member_removed_from_room")
	}
	return err
}

func validateRemoveRoomMemberTargetInTx(
	ctx context.Context,
	tx pgx.Tx,
	room FolderEntry,
	actor AccessContext,
	cleanTargetID string,
) error {
	if cleanTargetID == room.OwnerID {
		return apperr.Forbidden("cannot remove the room owner; transfer ownership first")
	}
	if cleanTargetID == actor.UserID {
		return apperr.Forbidden("cannot remove yourself via member removal; use leave room instead")
	}
	if err := verifyRoomOwnerGrantProtectionInTx(ctx, tx, room, actor, "user", cleanTargetID, access.ROLE_NONE); err != nil {
		return err
	}
	return verifyAndCleanMemberFormRolesInTx(ctx, tx, room.ID, cleanTargetID)
}

const checkMemberAnyRoomGroupGrantSQL = `
SELECT EXISTS (
    SELECT 1 FROM access_grants ag
    JOIN group_members gm ON gm.group_id = ag.subject_id
    WHERE ag.subject_type = 'group'
      AND gm.user_id = $2::uuid
      AND ag.share_role NOT IN ('none', 'restrict')
      AND (
          (ag.entry_type = 'folder' AND (ag.entry_id = $1::uuid OR ag.entry_id IN (SELECT id FROM folders WHERE root_room_id = $1::uuid)))
          OR (ag.entry_type = 'file' AND ag.entry_id IN (SELECT id FROM files WHERE root_room_id = $1::uuid))
      )
)`

func hasAnyRoomOrSubtreeGroupGrantInTx(ctx context.Context, tx pgx.Tx, roomID string, userID string) (bool, error) {
	var hasGroupGrant bool
	if err := tx.QueryRow(ctx, checkMemberAnyRoomGroupGrantSQL, roomID, userID).Scan(&hasGroupGrant); err != nil {
		return false, apperr.Internal("vfs.hasAnyRoomOrSubtreeGroupGrantInTx scan", err)
	}
	return hasGroupGrant, nil
}

func evictRoomMemberGrantsInTx(ctx context.Context, tx pgx.Tx, roomID string, targetUserID string, actorUserID string) error {
	if _, err := tx.Exec(ctx,
		"DELETE FROM access_grants WHERE entry_type = 'folder' AND entry_id = $1::uuid AND subject_type = 'user' AND subject_id = $2::uuid",
		roomID, targetUserID,
	); err != nil {
		return apperr.Internal("vfs.evictRoomMemberGrantsInTx delete grant", err)
	}
	hasGroupGrant, err := hasAnyRoomOrSubtreeGroupGrantInTx(ctx, tx, roomID, targetUserID)
	if err != nil {
		return err
	}
	if hasGroupGrant {
		if _, err := upsertSubjectGrantInTx(ctx, tx, "folder", roomID, "user", targetUserID, access.ROLE_RESTRICT, actorUserID); err != nil {
			return err
		}
	}
	return nil
}

func verifyAndCleanMemberFormRolesInTx(ctx context.Context, tx pgx.Tx, roomID string, targetUserID string) error {
	var targetStatus string
	if err := tx.QueryRow(ctx, "SELECT status FROM users WHERE id = $1::uuid", targetUserID).Scan(&targetStatus); err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return apperr.Internal("vfs.RemoveRoomMember query target status", err)
	}
	if targetStatus == "active" {
		var hasPendingFormRole bool
		if err := tx.QueryRow(ctx, checkActiveMemberPendingFormRoleSQL, roomID, targetUserID).Scan(&hasPendingFormRole); err != nil {
			return apperr.Internal("vfs.RemoveRoomMember check form roles", err)
		}
		if hasPendingFormRole {
			return apperr.Conflict("cannot remove member who is assigned to an unfinished VDR form role")
		}
	}
	if _, err := tx.Exec(ctx, deleteRemovedMemberPendingFormRolesSQL, roomID, targetUserID); err != nil {
		return apperr.Internal("vfs.RemoveRoomMember cleanup form role mappings", err)
	}
	return nil
}

// UpsertRoomInvitationLink 为房间创建或更新带名额上限与到期日的计数成员邀请链接（严格校验角色并限制 room_manager 仅房主或门户管理员可签发）。
func (svc *Service) UpsertRoomInvitationLink(
	ctx context.Context,
	actor AccessContext,
	roomID string,
	role access.ShareRole,
	maxUseCount int,
	expiresAt *time.Time,
) (RoomInviteLinkRecord, error) {
	if !access.IsValidShareRole(role) || !access.IsAllowedRoomInviteShareRole(role) {
		return RoomInviteLinkRecord{}, apperr.BadRequest("invalid or forbidden shareRole for room invitation link")
	}
	if maxUseCount <= 0 {
		maxUseCount = 50
	}
	var out RoomInviteLinkRecord
	err := db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		if err := verifyMemberInvitationPolicyInTx(ctx, tx, actor.PortalType); err != nil {
			return err
		}
		if err := svc.verifyRoomManagerInTx(ctx, tx, actor, roomID, false); err != nil {
			return err
		}
		if err := verifyRoomInviteRoleIssuerInTx(ctx, tx, actor, roomID, role); err != nil {
			return err
		}
		rec, saveErr := persistRoomInvitationLinkInTx(ctx, tx, roomID, actor.UserID, role, maxUseCount, expiresAt)
		out = rec
		return saveErr
	})
	return out, err
}

func verifyRoomInviteRoleIssuerInTx(ctx context.Context, tx pgx.Tx, actor AccessContext, roomID string, role access.ShareRole) error {
	room, err := loadFolderByID(ctx, tx, roomID, actor.UserID)
	if err != nil {
		return err
	}
	allowedForRoom := access.NormalizeRoleForUserAndRoom(access.PORTAL_ADMIN, access.RoomType(room.FolderType), role)
	if allowedForRoom != role {
		return apperr.BadRequest("shareRole is not permitted for this room type")
	}
	if role != access.ROLE_ROOM_MANAGER {
		return nil
	}
	isPortalAdmin := access.ResolvePortalCapabilities(actor.PortalType).CanManagePortal
	if room.OwnerID != actor.UserID && !isPortalAdmin {
		return apperr.Forbidden("only room owner or portal admin can issue room_manager invitation links")
	}
	return nil
}

func persistRoomInvitationLinkInTx(
	ctx context.Context,
	tx pgx.Tx,
	roomID string,
	issuerUserID string,
	role access.ShareRole,
	maxUseCount int,
	expiresAt *time.Time,
) (RoomInviteLinkRecord, error) {
	tok, err := generateRandomLinkToken()
	if err != nil {
		return RoomInviteLinkRecord{}, err
	}
	opts := RoomInviteLinkOptions{MaxUseCount: maxUseCount, CurrentUseCount: 0, ExpiresAt: expiresAt}
	optsBytes, err := json.Marshal(opts)
	if err != nil {
		return RoomInviteLinkRecord{}, apperr.Internal("vfs.UpsertRoomInvitationLink marshal", err)
	}
	const sqlText = `
INSERT INTO access_grants (entry_type, entry_id, subject_type, subject_id, link_token, share_role, granted_by, options_json)
VALUES ('folder', $1::uuid, 'invitation_link', $1::uuid, $2, $3, $4::uuid, $5::jsonb)
ON CONFLICT (entry_type, entry_id, subject_type, subject_id)
DO UPDATE SET link_token = EXCLUDED.link_token, share_role = EXCLUDED.share_role, granted_by = EXCLUDED.granted_by, options_json = EXCLUDED.options_json, updated_at = NOW()
RETURNING link_token`
	out := RoomInviteLinkRecord{RoomID: roomID, ShareRole: role, Options: opts}
	if err := tx.QueryRow(ctx, sqlText, roomID, tok, string(role), issuerUserID, string(optsBytes)).Scan(&out.LinkToken); err != nil {
		return RoomInviteLinkRecord{}, apperr.Internal("vfs.UpsertRoomInvitationLink upsert", err)
	}
	return out, nil
}

func verifyMemberInvitationPolicyInTx(ctx context.Context, tx pgx.Tx, issuerPortalType access.PortalUserType) error {
	if access.ResolvePortalCapabilities(issuerPortalType).CanManagePortal {
		return nil
	}
	var isAllowed bool
	if err := tx.QueryRow(ctx, "SELECT allow_member_invitations FROM portal_settings WHERE singleton_id = 1").Scan(&isAllowed); err != nil {
		return apperr.Internal("vfs.verifyMemberInvitationPolicyInTx query", err)
	}
	if !isAllowed {
		return apperr.Forbidden("member invitations are disabled by portal administrator")
	}
	return nil
}

type loadedRoomInviteLink struct {
	grantID          string
	roomID           string
	linkRole         access.ShareRole
	issuerID         string
	issuerPortalType access.PortalUserType
	issuerStatus     string
	options          RoomInviteLinkOptions
}

// AcceptRoomInvitationLink 接受房间计数邀请链接：拒绝归档房间，复核签发人实时房间管理权限并对角色封顶，拦截曾被踢用户且对高权成员幂等返回。
func (svc *Service) AcceptRoomInvitationLink(ctx context.Context, actor AccessContext, rawToken string) (AccessGrantRecord, error) {
	if !actor.IsAuthenticated {
		return AccessGrantRecord{}, apperr.Unauthorized("authentication required to join room")
	}
	var out AccessGrantRecord
	err := db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		linkInfo, err := loadRoomInviteLinkForUpdate(ctx, tx, strings.TrimSpace(rawToken))
		if err != nil {
			return err
		}
		room, cappedRole, err := svc.validateRoomInviteAcceptanceInTx(ctx, tx, actor, linkInfo)
		if err != nil {
			return err
		}
		normalized := access.NormalizeRoleForUserAndRoom(actor.PortalType, access.RoomType(room.FolderType), cappedRole)
		existingRec, isIdempotent, err := findIdempotentRoomMemberGrantInTx(ctx, tx, room, actor.UserID, normalized)
		if err != nil {
			return err
		}
		if isIdempotent {
			out = existingRec
			return nil
		}
		rec, err := consumeRoomInviteAndUpsertGrantInTx(ctx, tx, room, linkInfo.grantID, actor.UserID, linkInfo.issuerID, normalized, linkInfo.options)
		if err != nil {
			return err
		}
		out = rec
		return nil
	})
	return out, err
}

func (svc *Service) validateRoomInviteAcceptanceInTx(
	ctx context.Context,
	tx pgx.Tx,
	actor AccessContext,
	linkInfo loadedRoomInviteLink,
) (FolderEntry, access.ShareRole, error) {
	if err := acquireRoomLifecycleLockInTx(ctx, tx, linkInfo.roomID, false); err != nil {
		return FolderEntry{}, "", err
	}
	room, err := loadFolderByID(ctx, tx, linkInfo.roomID, actor.UserID)
	if err != nil || !isRoomFolderType(room.FolderType) {
		return FolderEntry{}, "", apperr.NotFound("room not found")
	}
	if room.RootFolderType == "archive_root" {
		return FolderEntry{}, "", apperr.Conflict("cannot join an archived room; unarchive it first")
	}
	if !access.ResolvePortalCapabilities(actor.PortalType).CanManagePortal {
		if err := verifyMemberInvitationPolicyInTx(ctx, tx, linkInfo.issuerPortalType); err != nil {
			return FolderEntry{}, "", err
		}
	}
	if err := verifyRoomInviteNotExpiredOrKickedInTx(ctx, tx, linkInfo.roomID, actor.UserID, linkInfo.options); err != nil {
		return FolderEntry{}, "", err
	}
	cappedRole, err := svc.resolveIssuerCappedInviteRoleInTx(ctx, tx, room, linkInfo)
	if err != nil {
		return FolderEntry{}, "", err
	}
	return room, cappedRole, nil
}

func (svc *Service) resolveIssuerCappedInviteRoleInTx(
	ctx context.Context,
	tx pgx.Tx,
	room FolderEntry,
	linkInfo loadedRoomInviteLink,
) (access.ShareRole, error) {
	if !access.IsValidShareRole(linkInfo.linkRole) || !access.IsAllowedRoomInviteShareRole(linkInfo.linkRole) {
		return "", apperr.Forbidden("room invitation link carries a forbidden or invalid share role")
	}
	allowedForRoom := access.NormalizeRoleForUserAndRoom(access.PORTAL_ADMIN, access.RoomType(room.FolderType), linkInfo.linkRole)
	if allowedForRoom != linkInfo.linkRole {
		return "", apperr.Forbidden("room invitation link share role is not valid for this room type")
	}
	if linkInfo.issuerID == "" || linkInfo.issuerStatus != "active" {
		return "", apperr.Forbidden("invitation link issuer is no longer active")
	}
	issuerActor := AccessContext{IsAuthenticated: true, UserID: linkInfo.issuerID, PortalType: linkInfo.issuerPortalType}
	issuerEffRole, issuerCaps, err := svc.ResolveFolderAccess(ctx, tx, room, issuerActor)
	if err != nil || !issuerCaps.CanManageRoom {
		return "", apperr.Forbidden("invitation link issuer no longer holds management permissions on this room")
	}
	maxAllowed := access.ROLE_CONTENT_CREATOR
	isIssuerOwnerOrPortalAdmin := linkInfo.issuerID == room.OwnerID || access.ResolvePortalCapabilities(linkInfo.issuerPortalType).CanManagePortal
	if isIssuerOwnerOrPortalAdmin && issuerEffRole == access.ROLE_ROOM_OWNER {
		maxAllowed = access.ROLE_ROOM_MANAGER
	}
	if isStrongerRole(linkInfo.linkRole, maxAllowed) {
		return maxAllowed, nil
	}
	return linkInfo.linkRole, nil
}

func findIdempotentRoomMemberGrantInTx(
	ctx context.Context,
	tx pgx.Tx,
	room FolderEntry,
	userID string,
	normalizedRole access.ShareRole,
) (AccessGrantRecord, bool, error) {
	var rec AccessGrantRecord
	var roleStr string
	const sqlText = `
SELECT id::text, share_role, COALESCE(granted_by::text, ''), updated_at
FROM access_grants
WHERE entry_type = 'folder' AND entry_id = $1::uuid AND subject_type = 'user' AND subject_id = $2::uuid
FOR UPDATE`
	err := tx.QueryRow(ctx, sqlText, room.ID, userID).Scan(&rec.ID, &roleStr, &rec.GrantedBy, &rec.UpdatedAt)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return AccessGrantRecord{}, false, apperr.Internal("vfs.findIdempotentRoomMemberGrantInTx query", err)
	}
	hasDirectGrant := err == nil
	if hasDirectGrant {
		rec.EntryType = "folder"
		rec.EntryID = room.ID
		rec.SubjectType = "user"
		rec.SubjectID = userID
		rec.ShareRole = access.ShareRole(roleStr)
	}
	if userID == room.OwnerID {
		if hasDirectGrant && rec.ShareRole != access.ROLE_NONE && rec.ShareRole != access.ROLE_RESTRICT {
			return rec, true, nil
		}
		return AccessGrantRecord{
			EntryType: "folder", EntryID: room.ID, SubjectType: "user",
			SubjectID: userID, ShareRole: access.ROLE_ROOM_OWNER, GrantedBy: room.OwnerID,
		}, true, nil
	}
	if hasDirectGrant && rec.ShareRole != access.ROLE_NONE && rec.ShareRole != access.ROLE_RESTRICT &&
		isAtLeastAsStrongRole(rec.ShareRole, normalizedRole) {
		return rec, true, nil
	}
	if !hasDirectGrant || rec.ShareRole == access.ROLE_NONE {
		return findIdempotentGroupMemberGrantInTx(ctx, tx, room, userID, normalizedRole)
	}
	return AccessGrantRecord{}, false, nil
}

func findIdempotentGroupMemberGrantInTx(
	ctx context.Context,
	tx pgx.Tx,
	room FolderEntry,
	userID string,
	normalizedRole access.ShareRole,
) (AccessGrantRecord, bool, error) {
	grpRole, grpErr := queryBestGroupGrantOnEntry(ctx, tx, "folder", room.ID, userID)
	if grpErr != nil {
		return AccessGrantRecord{}, false, grpErr
	}
	if grpRole != access.ROLE_NONE && grpRole != access.ROLE_RESTRICT && isAtLeastAsStrongRole(grpRole, normalizedRole) {
		return AccessGrantRecord{
			EntryType: "folder", EntryID: room.ID, SubjectType: "user",
			SubjectID: userID, ShareRole: grpRole, GrantedBy: room.OwnerID,
		}, true, nil
	}
	return AccessGrantRecord{}, false, nil
}

func consumeRoomInviteAndUpsertGrantInTx(
	ctx context.Context,
	tx pgx.Tx,
	room FolderEntry,
	inviteGrantID string,
	userID string,
	issuerID string,
	normalizedRole access.ShareRole,
	opts RoomInviteLinkOptions,
) (AccessGrantRecord, error) {
	if opts.MaxUseCount > 0 && opts.CurrentUseCount >= opts.MaxUseCount {
		return AccessGrantRecord{}, apperr.Forbidden("room invitation link usage limit reached")
	}
	granterUUID := resolveActorOrOwnerUUID(issuerID, room.OwnerID)
	rec, err := upsertSubjectGrantInTx(ctx, tx, "folder", room.ID, "user", userID, normalizedRole, granterUUID)
	if err != nil {
		return AccessGrantRecord{}, err
	}
	opts.CurrentUseCount++
	optsBytes, marshalErr := json.Marshal(opts)
	if marshalErr != nil {
		return AccessGrantRecord{}, apperr.Internal("vfs.AcceptRoomInvitationLink marshal", marshalErr)
	}
	if _, err := tx.Exec(ctx, "UPDATE access_grants SET options_json = $1::jsonb WHERE id = $2::uuid", string(optsBytes), inviteGrantID); err != nil {
		return AccessGrantRecord{}, apperr.Internal("vfs.AcceptRoomInvitationLink bump count", err)
	}
	return rec, nil
}

func loadRoomInviteLinkForUpdate(
	ctx context.Context,
	tx pgx.Tx,
	token string,
) (loadedRoomInviteLink, error) {
	var info loadedRoomInviteLink
	var roleStr, issuerTypeStr string
	var optsRaw []byte
	const sqlText = `
SELECT ag.id::text, ag.entry_id::text, ag.share_role,
       COALESCE(ag.granted_by::text, ''), COALESCE(u.portal_type, 'user'), COALESCE(u.status, ''), ag.options_json
FROM access_grants ag
LEFT JOIN users u ON u.id = ag.granted_by AND u.status = 'active'
WHERE ag.link_token = $1 AND ag.subject_type = 'invitation_link' FOR UPDATE OF ag`
	if err := tx.QueryRow(ctx, sqlText, token).Scan(
		&info.grantID, &info.roomID, &roleStr, &info.issuerID, &issuerTypeStr, &info.issuerStatus, &optsRaw,
	); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return loadedRoomInviteLink{}, apperr.NotFound("room invitation link not found")
		}
		return loadedRoomInviteLink{}, apperr.Internal("vfs.loadRoomInviteLinkForUpdate scan", err)
	}
	if err := json.Unmarshal(optsRaw, &info.options); err != nil {
		return loadedRoomInviteLink{}, apperr.Internal("vfs.loadRoomInviteLinkForUpdate unmarshal", err)
	}
	info.linkRole = access.ShareRole(roleStr)
	info.issuerPortalType = access.PortalUserType(strings.TrimSpace(issuerTypeStr))
	return info, nil
}

func verifyRoomInviteNotExpiredOrKickedInTx(ctx context.Context, tx pgx.Tx, roomID string, userID string, opts RoomInviteLinkOptions) error {
	if opts.ExpiresAt != nil && time.Now().UTC().After(*opts.ExpiresAt) {
		return apperr.Forbidden("room invitation link has expired")
	}
	var wasKicked bool
	const auditCheckSQL = `
SELECT EXISTS (
    SELECT 1 FROM audit_events
    WHERE room_id = $1::uuid AND target_user_id = $2::uuid AND action = 'room.remove_user'
)`
	if err := tx.QueryRow(ctx, auditCheckSQL, roomID, userID).Scan(&wasKicked); err != nil {
		return apperr.Internal("vfs.verifyRoomInviteNotExpiredOrKickedInTx check audit", err)
	}
	if wasKicked {
		return apperr.Forbidden("you were previously removed from this room and cannot rejoin via invitation link")
	}
	return nil
}

// ReassignUserData 对标 DocSpace 离职数据重分配：将已停用源用户名下房间过户给目标管理员，并将其已共享的个人文档迁入目标管理员 "Reassigned data ({姓名})" 目录。
func (svc *Service) ReassignUserData(
	ctx context.Context,
	actor AccessContext,
	sourceUserID string,
	targetAdminUserID string,
) (ReassignExecutionSummary, error) {
	if !access.ResolvePortalCapabilities(actor.PortalType).CanManageAllUsers {
		return ReassignExecutionSummary{}, apperr.Forbidden("only portal owner or admin can reassign user data")
	}
	var summary ReassignExecutionSummary
	err := db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		srcName, err := validateReassignParticipantsInTx(ctx, tx, actor.PortalType, sourceUserID, targetAdminUserID)
		if err != nil {
			return err
		}
		movedRoomIDs, err := transferOwnedRoomsInTx(ctx, tx, sourceUserID, targetAdminUserID)
		if err != nil {
			return err
		}
		filesMoved, folderID, err := svc.migrateSharedPersonalFilesInTx(ctx, tx, sourceUserID, srcName, targetAdminUserID)
		if err != nil {
			return err
		}
		if err := cleanupSourceUserReassignResidualsInTx(ctx, tx, sourceUserID, movedRoomIDs); err != nil {
			return err
		}
		summary = ReassignExecutionSummary{
			ReassignedRoomsCount: len(movedRoomIDs),
			ReassignedFilesCount: filesMoved,
			TargetFolderID:       folderID,
		}
		return nil
	})
	return summary, err
}

func cleanupSourceUserReassignResidualsInTx(ctx context.Context, tx pgx.Tx, sourceUserID string, movedRoomIDs []string) error {
	const releaseLocksSQL = `
DELETE FROM tag_links tl USING tags tg
WHERE tl.tag_id = tg.id
  AND tg.owner_id IS NULL AND tg.tag_type = 'locked' AND tg.name <> 'system'
  AND (tg.name = $1 OR tl.created_by = $1::uuid)`
	if _, err := tx.Exec(ctx, releaseLocksSQL, sourceUserID); err != nil {
		return apperr.Internal("vfs.cleanupSourceUserReassignResidualsInTx release locks", err)
	}
	roomArg := movedRoomIDs
	if roomArg == nil {
		roomArg = []string{}
	}
	const purgeInvitesSQL = `
DELETE FROM access_grants
WHERE subject_type = 'invitation_link'
  AND (granted_by = $1::uuid OR entry_id = ANY($2::uuid[]))`
	if _, err := tx.Exec(ctx, purgeInvitesSQL, sourceUserID, roomArg); err != nil {
		return apperr.Internal("vfs.cleanupSourceUserReassignResidualsInTx purge room invites", err)
	}
	return nil
}

func validateReassignParticipantsInTx(
	ctx context.Context,
	tx pgx.Tx,
	actorPortalType access.PortalUserType,
	sourceUserID string,
	targetUserID string,
) (string, error) {
	if sourceUserID == targetUserID {
		return "", apperr.BadRequest("sourceUserId and targetAdminUserId must be different")
	}
	var srcName, srcPortalTypeStr, srcStatus, targetTypeStr string
	const lockSourceSQL = `SELECT display_name, portal_type, status FROM users WHERE id = $1::uuid FOR UPDATE`
	if err := tx.QueryRow(ctx, lockSourceSQL, sourceUserID).Scan(&srcName, &srcPortalTypeStr, &srcStatus); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return "", apperr.NotFound("source user not found")
		}
		return "", apperr.Internal("vfs.validateReassignParticipantsInTx lock source user", err)
	}
	if access.PortalUserType(srcPortalTypeStr) == access.PORTAL_OWNER && actorPortalType != access.PORTAL_OWNER {
		return "", apperr.Forbidden("only portal owner can reassign data of portal owner")
	}
	if srcStatus != "terminated" {
		return "", apperr.Conflict("source user must be terminated before reassigning data")
	}
	if err := tx.QueryRow(ctx, "SELECT portal_type FROM users WHERE id = $1::uuid AND status = 'active'", targetUserID).Scan(&targetTypeStr); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return "", apperr.NotFound("active target administrator not found")
		}
		return "", apperr.Internal("vfs.validateReassignParticipantsInTx query target admin", err)
	}
	if !access.IsPaidPortalType(access.PortalUserType(targetTypeStr)) {
		return "", apperr.BadRequest("target user for data reassignment must be owner, admin, or room_admin")
	}
	return srcName, nil
}

func transferOwnedRoomsInTx(ctx context.Context, tx pgx.Tx, sourceUserID string, targetAdminID string) ([]string, error) {
	roomIDs, err := queryUUIDStringList(ctx, tx, `
SELECT id::text FROM folders WHERE owner_id = $1::uuid AND folder_type IN (
    'editing_room', 'custom_room', 'filling_forms_room', 'public_room', 'virtual_data_room', 'ai_room'
) FOR UPDATE`, sourceUserID)
	if err != nil {
		return nil, err
	}
	for _, rid := range roomIDs {
		if err := transferSingleOwnedRoomInTx(ctx, tx, rid, sourceUserID, targetAdminID); err != nil {
			return nil, err
		}
	}
	return roomIDs, nil
}

func transferSingleOwnedRoomInTx(ctx context.Context, tx pgx.Tx, roomID string, fromUserID string, toUserID string) error {
	if err := acquireRoomLifecycleLockInTx(ctx, tx, roomID, true); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, "UPDATE folders SET owner_id = $1::uuid, updated_at = NOW() WHERE root_room_id = $2::uuid OR id = $2::uuid", toUserID, roomID); err != nil {
		return apperr.Internal("vfs.transferOwnedRoomsInTx update room owner", err)
	}
	if _, err := tx.Exec(ctx, "UPDATE files SET owner_id = $1::uuid, updated_at = NOW() WHERE root_room_id = $2::uuid", toUserID, roomID); err != nil {
		return apperr.Internal("vfs.transferOwnedRoomsInTx update room files owner", err)
	}
	const clearOldOwnerGrantSQL = `
DELETE FROM access_grants
WHERE entry_type = 'folder' AND entry_id = $1::uuid
  AND subject_type = 'user' AND subject_id = $2::uuid AND share_role = 'room_owner'`
	if _, err := tx.Exec(ctx, clearOldOwnerGrantSQL, roomID, fromUserID); err != nil {
		return apperr.Internal("vfs.transferOwnedRoomsInTx clear old room_owner grant", err)
	}
	const demoteOtherCoOwnersSQL = `
UPDATE access_grants SET share_role = 'room_manager', updated_at = NOW()
WHERE entry_type = 'folder' AND entry_id = $1::uuid
  AND share_role = 'room_owner' AND NOT (subject_type = 'user' AND subject_id = $2::uuid)`
	if _, err := tx.Exec(ctx, demoteOtherCoOwnersSQL, roomID, toUserID); err != nil {
		return apperr.Internal("vfs.transferOwnedRoomsInTx demote stale co-owner grants", err)
	}
	_, err := upsertSubjectGrantInTx(ctx, tx, "folder", roomID, "user", toUserID, access.ROLE_ROOM_OWNER, toUserID)
	return err
}

const querySharedPersonalFolderIDsSQL = `
SELECT DISTINCT fd.id::text FROM folders fd
JOIN access_grants ag ON ag.entry_type = 'folder' AND ag.entry_id = fd.id
WHERE fd.owner_id = $1::uuid AND fd.root_folder_type = 'user_root'
  AND fd.parent_id IS NOT NULL AND fd.folder_type = 'default' AND ag.share_role <> 'none'
ORDER BY fd.id::text ASC`

const querySharedPersonalFileIDsSQL = `
SELECT DISTINCT fl.id::text FROM files fl
JOIN access_grants ag ON ag.entry_type = 'file' AND ag.entry_id = fl.id
WHERE fl.owner_id = $1::uuid AND fl.root_folder_type = 'user_root' AND ag.share_role <> 'none'
ORDER BY fl.id::text ASC`

func (svc *Service) migrateSharedPersonalFilesInTx(
	ctx context.Context,
	tx pgx.Tx,
	sourceUserID string,
	sourceName string,
	targetAdminID string,
) (int, string, error) {
	if err := acquireFolderTreeTopologyLockInTx(ctx, tx); err != nil {
		return 0, "", err
	}
	topFolderIDs, err := findTopLevelSharedPersonalFolderIDsInTx(ctx, tx, sourceUserID)
	if err != nil {
		return 0, "", err
	}
	initialFileIDs, err := queryUUIDStringList(ctx, tx, querySharedPersonalFileIDsSQL, sourceUserID)
	if err != nil || (len(topFolderIDs) == 0 && len(initialFileIDs) == 0) {
		return 0, "", err
	}
	if err := svc.verifyTargetAdminReassignQuotaInTx(ctx, tx, targetAdminID, topFolderIDs, initialFileIDs); err != nil {
		return 0, "", err
	}
	destBox, err := ensureOrReuseReassignBoxInTx(ctx, tx, sourceName, targetAdminID)
	if err != nil {
		return 0, "", err
	}
	movedCount, err := executeSharedPersonalMigrationMovesInTx(ctx, tx, sourceUserID, topFolderIDs, destBox, targetAdminID)
	if err != nil {
		return 0, "", err
	}
	return movedCount, destBox.ID, nil
}

func (svc *Service) verifyTargetAdminReassignQuotaInTx(
	ctx context.Context,
	tx pgx.Tx,
	targetAdminID string,
	topFolderIDs []string,
	initialFileIDs []string,
) error {
	tenantReserved, scopeReserved, err := svc.resolveTargetAdminReassignReservedInTx(ctx, tx, targetAdminID)
	if err != nil {
		return err
	}
	if err := checkReassignTenantReservedInTx(ctx, tx, tenantReserved); err != nil {
		return err
	}
	hasLimit, remBytes, err := queryRemainingPersonalBytes(ctx, tx, targetAdminID)
	if err != nil || !hasLimit {
		return err
	}
	migratingBytes, err := sumMigratingPersonalVersionBytesInTx(ctx, tx, topFolderIDs, initialFileIDs)
	if err != nil {
		return err
	}
	if migratingBytes+scopeReserved > remBytes {
		return apperr.New(apperr.CODE_BAD_REQUEST, 413, "target administrator personal storage quota exceeded for data reassignment")
	}
	return nil
}

func (svc *Service) resolveTargetAdminReassignReservedInTx(ctx context.Context, tx pgx.Tx, targetAdminID string) (int64, int64, error) {
	if err := acquireQuotaAdvisoryLockIfTx(ctx, tx, "user:"+targetAdminID); err != nil {
		return 0, 0, err
	}
	if svc == nil || svc.chunkMgr == nil {
		return 0, 0, nil
	}
	tenantReserved := svc.chunkMgr.ActiveReservedBytesTotal()
	targetMyRootID, err := queryBunchFolderID(ctx, tx, "files/my/"+targetAdminID)
	if err != nil {
		return tenantReserved, 0, nil
	}
	scopeReserved := svc.chunkMgr.ActiveReservedBytesForScope("user:"+targetAdminID, targetMyRootID)
	return tenantReserved, scopeReserved, nil
}

func checkReassignTenantReservedInTx(ctx context.Context, tx pgx.Tx, tenantReserved int64) error {
	tenantQuota, _, err := queryPortalStorageLimits(ctx, tx)
	if err != nil || tenantQuota < 0 {
		return err
	}
	if err := acquireQuotaAdvisoryLockIfTx(ctx, tx, "tenant:global"); err != nil {
		return err
	}
	return checkTenantTotalQuota(ctx, tx, tenantQuota, tenantReserved)
}

func sumMigratingPersonalVersionBytesInTx(
	ctx context.Context,
	tx pgx.Tx,
	topFolderIDs []string,
	initialFileIDs []string,
) (int64, error) {
	folderArg := topFolderIDs
	if folderArg == nil {
		folderArg = []string{}
	}
	fileArg := initialFileIDs
	if fileArg == nil {
		fileArg = []string{}
	}
	var migratingBytes int64
	const sumSQL = `
SELECT COALESCE(SUM(fv.size_bytes), 0)
FROM file_versions fv
WHERE fv.file_id IN (
    SELECT fl.id FROM files fl
    JOIN folder_tree ft ON ft.folder_id = fl.folder_id
    WHERE ft.parent_id = ANY($1::uuid[])
    UNION
    SELECT id FROM files WHERE id = ANY($2::uuid[])
)`
	if err := tx.QueryRow(ctx, sumSQL, folderArg, fileArg).Scan(&migratingBytes); err != nil {
		return 0, apperr.Internal("vfs.verifyTargetAdminReassignQuotaInTx sum", err)
	}
	return migratingBytes, nil
}

func executeSharedPersonalMigrationMovesInTx(
	ctx context.Context,
	tx pgx.Tx,
	sourceUserID string,
	topFolderIDs []string,
	destBox FolderEntry,
	targetAdminID string,
) (int, error) {
	movedCount := 0
	for _, folderID := range topFolderIDs {
		cnt, moveErr := migrateSinglePersonalFolderSubtreeInTx(ctx, tx, folderID, destBox, targetAdminID)
		if moveErr != nil {
			return 0, moveErr
		}
		movedCount += cnt
	}
	remFileIDs, err := queryUUIDStringList(ctx, tx, querySharedPersonalFileIDsSQL, sourceUserID)
	if err != nil {
		return 0, err
	}
	for _, fid := range remFileIDs {
		if err := migrateSinglePersonalFileInTx(ctx, tx, fid, destBox.ID, targetAdminID); err != nil {
			return 0, err
		}
		movedCount++
	}
	return movedCount, nil
}

func findTopLevelSharedPersonalFolderIDsInTx(ctx context.Context, tx pgx.Tx, sourceUserID string) ([]string, error) {
	rawIDs, err := queryUUIDStringList(ctx, tx, querySharedPersonalFolderIDsSQL, sourceUserID)
	if err != nil || len(rawIDs) == 0 {
		return rawIDs, err
	}
	nestedSet, ancErr := queryFoldersWithAncestorInSet(ctx, tx, rawIDs, rawIDs, true)
	if ancErr != nil {
		return nil, ancErr
	}
	topIDs := make([]string, 0, len(rawIDs))
	for _, idVal := range rawIDs {
		if !nestedSet[idVal] {
			topIDs = append(topIDs, idVal)
		}
	}
	return topIDs, nil
}

func ensureOrReuseReassignBoxInTx(ctx context.Context, tx pgx.Tx, sourceName string, targetAdminID string) (FolderEntry, error) {
	targetMyRootID, err := queryBunchFolderID(ctx, tx, "files/my/"+targetAdminID)
	if err != nil {
		return FolderEntry{}, err
	}
	targetMyFolder, err := loadFolderByID(ctx, tx, targetMyRootID, targetAdminID)
	if err != nil {
		return FolderEntry{}, err
	}
	boxTitle := fmt.Sprintf("Reassigned data (%s)", sourceName)
	existingBox, hasBox, err := findChildFolderByTitleInTx(ctx, tx, targetMyFolder.ID, boxTitle, "")
	if err != nil {
		return FolderEntry{}, err
	}
	if hasBox {
		return existingBox, nil
	}
	createdBox, err := insertSubfolderAndClosureInTx(ctx, tx, targetMyFolder, boxTitle, "Migrated shared personal files", targetAdminID)
	if err != nil {
		return FolderEntry{}, err
	}
	if err := inheritCascadeMetadataToEntryInTx(ctx, tx, targetMyFolder.ID, "folder", createdBox.ID, targetAdminID); err != nil {
		return FolderEntry{}, err
	}
	return createdBox, nil
}

func migrateSinglePersonalFolderSubtreeInTx(
	ctx context.Context,
	tx pgx.Tx,
	folderID string,
	destBox FolderEntry,
	targetAdminID string,
) (int, error) {
	srcFolder, err := loadFolderForUpdateInTx(ctx, tx, folderID, targetAdminID)
	if err != nil {
		return 0, err
	}
	var subFileCount int
	const countFilesSQL = `SELECT COUNT(*) FROM files fl JOIN folder_tree ft ON ft.folder_id = fl.folder_id WHERE ft.parent_id = $1::uuid`
	if err := tx.QueryRow(ctx, countFilesSQL, srcFolder.ID).Scan(&subFileCount); err != nil {
		return 0, apperr.Internal("vfs.migrateSinglePersonalFolderSubtreeInTx count files", err)
	}
	finalTitle, err := ensureUniqueSubfolderTitleInTx(ctx, tx, destBox.ID, srcFolder.Title, srcFolder.ID)
	if err != nil {
		return 0, err
	}
	if err := propagateFolderUsageDelta(ctx, tx, srcFolder.ParentID, 0, -1, -srcFolder.UsedBytes); err != nil {
		return 0, err
	}
	if finalTitle != srcFolder.Title {
		if _, err := tx.Exec(ctx, "UPDATE folders SET title = $1 WHERE id = $2::uuid", finalTitle, srcFolder.ID); err != nil {
			return 0, apperr.Internal("vfs.migrateSinglePersonalFolderSubtreeInTx rename", err)
		}
	}
	if err := reparentSubfolderTreeWithOwnerInTx(ctx, tx, srcFolder.ID, destBox.ID, "user_root", "", targetAdminID); err != nil {
		return 0, err
	}
	if err := propagateFolderUsageDelta(ctx, tx, destBox.ID, 0, 1, srcFolder.UsedBytes); err != nil {
		return 0, err
	}
	if err := stripReassignedPersonalSubtreeGrantsInTx(ctx, tx, srcFolder.ID, targetAdminID); err != nil {
		return 0, err
	}
	if err := syncSubtreeCascadeMetadataAfterMoveInTx(ctx, tx, srcFolder.ID, destBox.ID, targetAdminID); err != nil {
		return 0, err
	}
	if subFileCount == 0 {
		return 1, nil
	}
	return subFileCount, nil
}

func migrateSinglePersonalFileInTx(ctx context.Context, tx pgx.Tx, fileID string, destFolderID string, targetOwnerID string) error {
	srcFile, _, err := lockAndLoadFileInTx(ctx, tx, fileID, targetOwnerID)
	if err != nil {
		return err
	}
	finalTitle := srcFile.Title
	if _, hasDup, dupErr := findFileInFolderByTitle(ctx, tx, destFolderID, finalTitle, targetOwnerID); dupErr == nil && hasDup {
		finalTitle, err = allocateDuplicateFileName(ctx, tx, destFolderID, srcFile.Title, srcFile.Ext)
		if err != nil {
			return err
		}
	}
	totalBytes, err := sumAllVersionBytesForFile(ctx, tx, fileID)
	if err != nil {
		return err
	}
	cmdTag, err := tx.Exec(ctx,
		"UPDATE files SET folder_id = $1::uuid, title = $2, owner_id = $3::uuid, updated_at = NOW() WHERE id = $4::uuid",
		destFolderID, finalTitle, targetOwnerID, fileID,
	)
	if err != nil {
		return apperr.Internal("vfs.migrateSinglePersonalFileInTx move file", err)
	}
	if cmdTag.RowsAffected() != 1 {
		return apperr.NotFound("personal file not found during reassignment")
	}
	if err := propagateFolderUsageDelta(ctx, tx, srcFile.FolderID, -1, 0, -totalBytes); err != nil {
		return err
	}
	if err := propagateFolderUsageDelta(ctx, tx, destFolderID, 1, 0, totalBytes); err != nil {
		return err
	}
	if err := stripReassignedPersonalFileGrantsInTx(ctx, tx, fileID, targetOwnerID); err != nil {
		return err
	}
	if err := SolidifyCascadeMetadataOnMoveOutInTx(ctx, tx, destFolderID, "file", fileID); err != nil {
		return err
	}
	return inheritCascadeMetadataToEntryInTx(ctx, tx, destFolderID, "file", fileID, targetOwnerID)
}

func stripReassignedPersonalSubtreeGrantsInTx(ctx context.Context, tx pgx.Tx, rootSubfolderID string, targetOwnerID string) error {
	const stripFolderSQL = `
DELETE FROM access_grants
WHERE entry_type = 'folder'
  AND entry_id IN (SELECT folder_id FROM folder_tree WHERE parent_id = $1::uuid)
  AND (
      subject_type IN ('primary_external_link', 'external_link')
      OR (subject_type = 'user' AND subject_id = $2::uuid)
  )`
	if _, err := tx.Exec(ctx, stripFolderSQL, rootSubfolderID, targetOwnerID); err != nil {
		return apperr.Internal("vfs.stripReassignedPersonalSubtreeGrantsInTx folder grants", err)
	}
	const stripFileSQL = `
DELETE FROM access_grants
WHERE entry_type = 'file'
  AND entry_id IN (
      SELECT fl.id FROM files fl
      JOIN folder_tree ft ON ft.folder_id = fl.folder_id
      WHERE ft.parent_id = $1::uuid
  )
  AND (
      subject_type IN ('primary_external_link', 'external_link')
      OR (subject_type = 'user' AND subject_id = $2::uuid)
  )`
	if _, err := tx.Exec(ctx, stripFileSQL, rootSubfolderID, targetOwnerID); err != nil {
		return apperr.Internal("vfs.stripReassignedPersonalSubtreeGrantsInTx file grants", err)
	}
	return nil
}

func stripReassignedPersonalFileGrantsInTx(ctx context.Context, tx pgx.Tx, fileID string, targetOwnerID string) error {
	const stripSQL = `
DELETE FROM access_grants
WHERE entry_type = 'file' AND entry_id = $1::uuid
  AND (
      subject_type IN ('primary_external_link', 'external_link')
      OR (subject_type = 'user' AND subject_id = $2::uuid)
  )`
	if _, err := tx.Exec(ctx, stripSQL, fileID, targetOwnerID); err != nil {
		return apperr.Internal("vfs.stripReassignedPersonalFileGrantsInTx exec", err)
	}
	return nil
}
