package vfs

import (
	"context"
	"encoding/json"
	"errors"
	"strings"

	"github.com/jackc/pgx/v5"
	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/db"
)

// RoomSettingsView 聚合房间的完整元信息、封面色、配额、禁下载开关与 VDR 水印/保留期配置。
type RoomSettingsView struct {
	RoomID         string              `json:"roomId"`
	Title          string              `json:"title"`
	Description    string              `json:"description"`
	RoomType       string              `json:"roomType"`
	OwnerID        string              `json:"ownerId"`
	LogoColor      string              `json:"logoColor"`
	CoverImageURL  string              `json:"coverImageUrl,omitempty"`
	QuotaBytes     int64               `json:"quotaBytes"`
	IsDenyDownload bool                `json:"isDenyDownload"`
	IsPinned       bool                `json:"isPinned"`
	Watermark      *WatermarkConfig    `json:"watermark,omitempty"`
	Lifetime       *RoomLifetimeConfig `json:"lifetime,omitempty"`
}

// UpdateRoomInput 定义编辑房间名称、描述、封面色、配额与禁下载策略的可选字段。
type UpdateRoomInput struct {
	Title          string  `json:"title"`
	Description    string  `json:"description"`
	LogoColor      string  `json:"logoColor"`
	CoverImageURL  *string `json:"coverImageUrl,omitempty"`
	QuotaBytes     *int64  `json:"quotaBytes"`
	IsDenyDownload *bool   `json:"isDenyDownload"`
}

// GetRoomSettings 读取指定房间的完整配置详情。
func (svc *Service) GetRoomSettings(ctx context.Context, actor AccessContext, roomID string) (RoomSettingsView, error) {
	room, err := loadFolderByID(ctx, svc.pool, roomID, actor.UserID)
	if err != nil || !isRoomFolderType(room.FolderType) {
		return RoomSettingsView{}, apperr.NotFound("room not found")
	}
	_, caps, err := svc.ResolveFolderAccess(ctx, svc.pool, room, actor)
	if err != nil || !caps.CanRead {
		return RoomSettingsView{}, apperr.Forbidden("insufficient permissions to read room settings")
	}
	view := RoomSettingsView{
		RoomID: room.ID, Title: room.Title, Description: room.Description,
		RoomType: room.FolderType, OwnerID: room.OwnerID, IsPinned: room.IsPinned,
		LogoColor: room.LogoColor, QuotaBytes: UNLIMITED_OR_DEFAULT_QUOTA,
	}
	var wmRaw, ltRaw []byte
	const sqlText = `
SELECT logo_color, cover_image_url, quota_bytes, is_deny_download, watermark_json, lifetime_json
FROM room_settings WHERE room_id = $1::uuid`
	if scanErr := svc.pool.QueryRow(ctx, sqlText, roomID).Scan(
		&view.LogoColor, &view.CoverImageURL, &view.QuotaBytes, &view.IsDenyDownload, &wmRaw, &ltRaw,
	); scanErr == nil {
		decodeRoomJSONConfigs(&view, wmRaw, ltRaw)
	}
	return view, nil
}

func decodeRoomJSONConfigs(view *RoomSettingsView, wmRaw []byte, ltRaw []byte) {
	if len(wmRaw) > 0 {
		var wm WatermarkConfig
		if json.Unmarshal(wmRaw, &wm) == nil {
			view.Watermark = &wm
		}
	}
	if len(ltRaw) > 0 {
		var lt RoomLifetimeConfig
		if json.Unmarshal(ltRaw, &lt) == nil {
			view.Lifetime = &lt
		}
	}
}

// UpdateRoomSettings 更新房间名称、描述、封面色、存储配额与禁下载策略（拦截归档房间并获取房间生命周期锁）。
func (svc *Service) UpdateRoomSettings(ctx context.Context, actor AccessContext, roomID string, input UpdateRoomInput) (RoomSettingsView, error) {
	err := db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		if err := acquireRoomLifecycleLockInTx(ctx, tx, roomID, false); err != nil {
			return err
		}
		if err := svc.verifyRoomManagerInTx(ctx, tx, actor, roomID, false); err != nil {
			return err
		}
		if err := validateRoomQuotaMutationInTx(ctx, tx, actor, roomID, input.QuotaBytes); err != nil {
			return err
		}
		if err := applyRoomFolderUpdatesInTx(ctx, tx, roomID, actor.UserID, input); err != nil {
			return err
		}
		return applyRoomSettingsUpdatesInTx(ctx, tx, roomID, input)
	})
	if err != nil {
		return RoomSettingsView{}, err
	}
	return svc.GetRoomSettings(ctx, actor, roomID)
}

func validateRoomQuotaMutationInTx(
	ctx context.Context,
	tx pgx.Tx,
	actor AccessContext,
	roomID string,
	quotaPtr *int64,
) error {
	if quotaPtr == nil {
		return nil
	}
	reqQuota := *quotaPtr
	if err := validateQuotaValueAllowed(reqQuota); err != nil {
		return err
	}
	if access.ResolvePortalCapabilities(actor.PortalType).CanManagePortal {
		return nil
	}
	_, defRoomQuota, err := queryPortalStorageLimits(ctx, tx)
	if err != nil {
		return err
	}
	if defRoomQuota >= 0 && (reqQuota == UNLIMITED_OR_DEFAULT_QUOTA || reqQuota > defRoomQuota) {
		return apperr.Forbidden("only portal administrators can set room quota unlimited or above portal default limit")
	}
	var currentQuota int64
	if scanErr := tx.QueryRow(ctx, "SELECT COALESCE(quota_bytes, -2) FROM room_settings WHERE room_id = $1::uuid", roomID).Scan(&currentQuota); scanErr != nil {
		return apperr.Internal("vfs.validateRoomQuotaMutationInTx query current quota", scanErr)
	}
	if currentQuota >= 0 && (reqQuota == UNLIMITED_OR_DEFAULT_QUOTA || reqQuota > currentQuota) {
		return apperr.Forbidden("only portal administrators can increase or remove explicit room quota")
	}
	return nil
}

func applyRoomFolderUpdatesInTx(ctx context.Context, tx pgx.Tx, roomID string, actorID string, input UpdateRoomInput) error {
	cleanTitle := strings.TrimSpace(input.Title)
	if cleanTitle != "" {
		if _, err := tx.Exec(ctx,
			"UPDATE folders SET title = $1, description = $2, updated_by = $3::uuid, updated_at = NOW() WHERE id = $4::uuid",
			cleanTitle, strings.TrimSpace(input.Description), actorID, roomID,
		); err != nil {
			return apperr.Internal("vfs.applyRoomFolderUpdatesInTx update", err)
		}
		return nil
	}
	if _, err := tx.Exec(ctx,
		"UPDATE folders SET description = $1, updated_by = $2::uuid, updated_at = NOW() WHERE id = $3::uuid",
		strings.TrimSpace(input.Description), actorID, roomID,
	); err != nil {
		return apperr.Internal("vfs.applyRoomFolderUpdatesInTx update desc", err)
	}
	return nil
}

func applyRoomSettingsUpdatesInTx(ctx context.Context, tx pgx.Tx, roomID string, input UpdateRoomInput) error {
	cleanColor := strings.TrimPrefix(strings.TrimSpace(input.LogoColor), "#")
	if cleanColor != "" {
		if _, err := tx.Exec(ctx, "UPDATE room_settings SET logo_color = $1, updated_at = NOW() WHERE room_id = $2::uuid", cleanColor, roomID); err != nil {
			return apperr.Internal("vfs.applyRoomSettingsUpdatesInTx color", err)
		}
	}
	if input.QuotaBytes != nil {
		if _, err := tx.Exec(ctx, "UPDATE room_settings SET quota_bytes = $1, updated_at = NOW() WHERE room_id = $2::uuid", *input.QuotaBytes, roomID); err != nil {
			return apperr.Internal("vfs.applyRoomSettingsUpdatesInTx quota", err)
		}
	}
	if input.CoverImageURL != nil {
		coverVal := strings.TrimSpace(*input.CoverImageURL)
		if coverVal != "" && (!strings.HasPrefix(coverVal, "data:image/") || len(coverVal) > 320*1024) {
			return apperr.BadRequest("invalid or oversized room cover image")
		}
		if _, err := tx.Exec(ctx, "UPDATE room_settings SET cover_image_url = $1, updated_at = NOW() WHERE room_id = $2::uuid", coverVal, roomID); err != nil {
			return apperr.Internal("vfs.applyRoomSettingsUpdatesInTx cover", err)
		}
		if _, err := tx.Exec(ctx, "UPDATE folders SET cover_image_url = $1, updated_at = NOW() WHERE id = $2::uuid", coverVal, roomID); err != nil {
			return apperr.Internal("vfs.applyRoomSettingsUpdatesInTx folder cover", err)
		}
	}
	if input.IsDenyDownload != nil {
		if _, err := tx.Exec(ctx, "UPDATE room_settings SET is_deny_download = $1, updated_at = NOW() WHERE room_id = $2::uuid", *input.IsDenyDownload, roomID); err != nil {
			return apperr.Internal("vfs.applyRoomSettingsUpdatesInTx deny download", err)
		}
	}
	return nil
}

// DeleteRoom 彻底删除指定协作房间（获取拓扑锁与房间咨询锁，拦截活跃锁/协同及未完结 VDR 表单角色）并安全回收零引用 Blob。
func (svc *Service) DeleteRoom(ctx context.Context, actor AccessContext, roomID string) error {
	var gcCandidates []string
	txErr := db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		hashes, err := svc.deleteRoomLockedInTx(ctx, tx, actor, roomID)
		gcCandidates = hashes
		return err
	})
	if txErr == nil {
		svc.collectBlobsSafely(ctx, gcCandidates)
	}
	return txErr
}

func verifyCallerPaidRoomGovernanceInTx(ctx context.Context, tx pgx.Tx, actor AccessContext) (bool, error) {
	if !actor.IsAuthenticated || strings.TrimSpace(actor.UserID) == "" {
		return false, apperr.Unauthorized("authentication required")
	}
	actorCaps := access.ResolvePortalCapabilities(actor.PortalType)
	if !actorCaps.CanCreateRooms && !actorCaps.CanManagePortal {
		return false, apperr.Forbidden("current portal role is not eligible to delete or transfer rooms")
	}
	var liveTypeStr, liveStatus string
	const sqlText = `SELECT portal_type, status FROM users WHERE id = $1::uuid AND status <> 'deleted'`
	if err := tx.QueryRow(ctx, sqlText, actor.UserID).Scan(&liveTypeStr, &liveStatus); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return false, apperr.Forbidden("caller account not found")
		}
		return false, apperr.Internal("vfs.verifyCallerPaidRoomGovernanceInTx query caller", err)
	}
	if liveStatus != "active" {
		return false, apperr.Forbidden("caller account is not active")
	}
	liveCaps := access.ResolvePortalCapabilities(access.PortalUserType(strings.TrimSpace(liveTypeStr)))
	if !liveCaps.CanCreateRooms && !liveCaps.CanManagePortal {
		return false, apperr.Forbidden("current portal role is not eligible to delete or transfer rooms")
	}
	return actorCaps.CanManagePortal && liveCaps.CanManagePortal, nil
}

func (svc *Service) deleteRoomLockedInTx(ctx context.Context, tx pgx.Tx, actor AccessContext, roomID string) ([]string, error) {
	room, err := acquireRoomTopologyAndQuotaLocksInTx(ctx, tx, roomID, actor.UserID)
	if err != nil {
		return nil, err
	}
	isPortalAdmin, eligErr := verifyCallerPaidRoomGovernanceInTx(ctx, tx, actor)
	if eligErr != nil {
		return nil, eligErr
	}
	if room.OwnerID != actor.UserID && !isPortalAdmin {
		return nil, apperr.Forbidden("only room owner or portal admin can delete this room")
	}
	if err := svc.verifySubtreeUnlockedAndIdleInTx(ctx, tx, roomID, actor.UserID); err != nil {
		return nil, err
	}
	var hasPending bool
	if err := tx.QueryRow(ctx, "SELECT EXISTS (SELECT 1 FROM form_role_mappings WHERE room_id = $1::uuid AND is_submitted = FALSE)", roomID).Scan(&hasPending); err != nil {
		return nil, apperr.Internal("vfs.DeleteRoom check pending roles", err)
	}
	if hasPending {
		return nil, apperr.Conflict("cannot delete room with unfinished VDR form role assignments")
	}
	var gcHashes []string
	if collected, colErr := collectSubtreeBlobHashesInTx(ctx, tx, roomID); colErr == nil {
		gcHashes = collected
	}
	if err := purgeSubtreePolymorphicRecordsInTx(ctx, tx, roomID, false); err != nil {
		return nil, err
	}
	if _, err := tx.Exec(ctx, "DELETE FROM room_group_items WHERE room_id = $1::uuid", roomID); err != nil {
		return nil, apperr.Internal("vfs.DeleteRoom detach room groups", err)
	}
	cmdTag, err := tx.Exec(ctx, "DELETE FROM folders WHERE id = $1::uuid", roomID)
	if err != nil {
		return nil, apperr.Internal("vfs.DeleteRoom delete folder", err)
	}
	if cmdTag.RowsAffected() != 1 {
		return nil, apperr.NotFound("room not found")
	}
	return gcHashes, nil
}

// LeaveRoom 允许非房间所有者的直授成员主动退出协作房间（拦截归档房间、未完结签批步骤及群组继承假退房，并同步释放其个人文件锁）。
func (svc *Service) LeaveRoom(ctx context.Context, actor AccessContext, roomID string) error {
	if !actor.IsAuthenticated {
		return apperr.Unauthorized("authentication required")
	}
	err := db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		room, err := validateMemberLeaveRoomInTx(ctx, tx, actor, roomID)
		if err != nil {
			return err
		}
		if err := releaseMemberRoomFileLocksInTx(ctx, tx, room.ID, actor.UserID); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx,
			"DELETE FROM access_grants WHERE entry_type = 'folder' AND entry_id = $1::uuid AND subject_type = 'user' AND subject_id = $2::uuid",
			room.ID, actor.UserID,
		); err != nil {
			return apperr.Internal("vfs.LeaveRoom delete grant", err)
		}
		return detachSystemTagInTx(ctx, tx, actor.UserID, "pin", "folder", room.ID)
	})
	if err == nil {
		svc.notifyReevaluateEntrySessions(ctx, "folder", roomID, "member_left_room")
	}
	return err
}

func validateMemberLeaveRoomInTx(ctx context.Context, tx pgx.Tx, actor AccessContext, roomID string) (FolderEntry, error) {
	if err := acquireRoomLifecycleLockInTx(ctx, tx, roomID, false); err != nil {
		return FolderEntry{}, err
	}
	room, err := loadFolderByID(ctx, tx, roomID, actor.UserID)
	if err != nil || !isRoomFolderType(room.FolderType) {
		return FolderEntry{}, apperr.NotFound("room not found")
	}
	if room.RootFolderType == "archive_root" {
		return FolderEntry{}, apperr.Conflict("cannot leave an archived room; unarchive it first")
	}
	if room.OwnerID == actor.UserID {
		return FolderEntry{}, apperr.Conflict("room owner cannot leave; transfer ownership or delete the room first")
	}
	var hasPendingFormRole bool
	if err := tx.QueryRow(ctx, checkActiveMemberPendingFormRoleSQL, room.ID, actor.UserID).Scan(&hasPendingFormRole); err != nil {
		return FolderEntry{}, apperr.Internal("vfs.LeaveRoom check pending form roles", err)
	}
	if hasPendingFormRole {
		return FolderEntry{}, apperr.Conflict("cannot leave room while assigned to an unfinished VDR form role")
	}
	hasGroupGrant, err := hasAnyRoomOrSubtreeGroupGrantInTx(ctx, tx, room.ID, actor.UserID)
	if err != nil {
		return FolderEntry{}, err
	}
	if hasGroupGrant {
		return FolderEntry{}, apperr.Conflict("room access is inherited from a department group and cannot be left individually")
	}
	return room, nil
}

// ChangeRoomOwner 将房间所有权转让给指定活跃付费管理员成员（对房间行 FOR UPDATE + 生命周期排他锁，自转幂等防自降级，清理其余房主直授并重算协同）。
func (svc *Service) ChangeRoomOwner(ctx context.Context, actor AccessContext, roomID string, newOwnerID string) error {
	cleanNewOwnerID := strings.TrimSpace(newOwnerID)
	if cleanNewOwnerID == "" {
		return apperr.BadRequest("newOwnerUserId is required")
	}
	didMutate := false
	err := db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		room, isNoop, err := svc.lockAndValidateRoomOwnerTransferInTx(ctx, tx, actor, roomID, cleanNewOwnerID)
		if err != nil || isNoop {
			return err
		}
		didMutate = true
		return applyRoomOwnerTransferMutationsInTx(ctx, tx, room.ID, room.OwnerID, cleanNewOwnerID, actor.UserID)
	})
	if err == nil && didMutate {
		svc.notifyReevaluateEntrySessions(ctx, "folder", roomID, "room_owner_changed")
	}
	return err
}

func (svc *Service) lockAndValidateRoomOwnerTransferInTx(
	ctx context.Context,
	tx pgx.Tx,
	actor AccessContext,
	roomID string,
	newOwnerID string,
) (FolderEntry, bool, error) {
	if err := acquireRoomLifecycleLockInTx(ctx, tx, roomID, true); err != nil {
		return FolderEntry{}, false, err
	}
	room, err := acquireRoomTopologyAndQuotaLocksInTx(ctx, tx, roomID, actor.UserID)
	if err != nil {
		return FolderEntry{}, false, err
	}
	isPortalAdmin, eligErr := verifyCallerPaidRoomGovernanceInTx(ctx, tx, actor)
	if eligErr != nil {
		return FolderEntry{}, false, eligErr
	}
	if room.OwnerID != actor.UserID && !isPortalAdmin {
		return FolderEntry{}, false, apperr.Forbidden("only room owner or portal admin can transfer ownership")
	}
	if room.RootFolderType == "archive_root" {
		return FolderEntry{}, false, apperr.Conflict("cannot transfer ownership of an archived room; unarchive it first")
	}
	if newOwnerID == room.OwnerID {
		return room, true, ensureSingleRoomOwnerGrantInTx(ctx, tx, room.ID, room.OwnerID, actor.UserID)
	}
	var targetPortalType string
	if err := tx.QueryRow(ctx, "SELECT portal_type FROM users WHERE id = $1::uuid AND status = 'active' FOR UPDATE", newOwnerID).Scan(&targetPortalType); err != nil {
		return FolderEntry{}, false, apperr.NotFound("target user not found or inactive")
	}
	if !access.IsPaidPortalType(access.PortalUserType(strings.TrimSpace(targetPortalType))) {
		return FolderEntry{}, false, apperr.BadRequest("new room owner must be an admin or room_admin")
	}
	return room, false, nil
}

func ensureSingleRoomOwnerGrantInTx(ctx context.Context, tx pgx.Tx, roomID string, ownerUserID string, actorUserID string) error {
	const demoteOtherOwnersSQL = `
UPDATE access_grants
SET share_role = 'room_manager', updated_at = NOW()
WHERE entry_type = 'folder'
  AND entry_id = $1::uuid
  AND share_role = 'room_owner'
  AND NOT (subject_type = 'user' AND subject_id = $2::uuid)`
	if _, err := tx.Exec(ctx, demoteOtherOwnersSQL, roomID, ownerUserID); err != nil {
		return apperr.Internal("vfs.ChangeRoomOwner demote stale room_owner grants", err)
	}
	_, err := upsertSubjectGrantInTx(ctx, tx, "folder", roomID, "user", ownerUserID, access.ROLE_ROOM_OWNER, actorUserID)
	return err
}

func applyRoomOwnerTransferMutationsInTx(
	ctx context.Context,
	tx pgx.Tx,
	roomID string,
	prevOwnerID string,
	newOwnerID string,
	actorUserID string,
) error {
	if _, err := tx.Exec(ctx, "UPDATE folders SET owner_id = $1::uuid, updated_at = NOW() WHERE id = $2::uuid OR root_room_id = $2::uuid", newOwnerID, roomID); err != nil {
		return apperr.Internal("vfs.ChangeRoomOwner update owner", err)
	}
	if _, err := tx.Exec(ctx, "UPDATE files SET owner_id = $1::uuid, updated_at = NOW() WHERE root_room_id = $2::uuid", newOwnerID, roomID); err != nil {
		return apperr.Internal("vfs.ChangeRoomOwner update room files owner", err)
	}
	if prevOwnerID != newOwnerID {
		if _, err := upsertSubjectGrantInTx(ctx, tx, "folder", roomID, "user", prevOwnerID, access.ROLE_ROOM_MANAGER, actorUserID); err != nil {
			return err
		}
	}
	return ensureSingleRoomOwnerGrantInTx(ctx, tx, roomID, newOwnerID, actorUserID)
}

// UpdateRoomGroup 重命名用户个人的房间分组。
func (svc *Service) UpdateRoomGroup(ctx context.Context, actor AccessContext, groupID string, newName string) (RoomGroupRecord, error) {
	cleanName := strings.TrimSpace(newName)
	if cleanName == "" {
		return RoomGroupRecord{}, apperr.BadRequest("group name must not be empty")
	}
	var rec RoomGroupRecord
	const sqlText = `
UPDATE room_groups SET name = $1
WHERE id = $2::uuid AND user_id = $3::uuid
RETURNING id::text, name, icon, section_kind, created_at`
	if err := svc.pool.QueryRow(ctx, sqlText, cleanName, groupID, actor.UserID).Scan(
		&rec.ID, &rec.Name, &rec.Icon, &rec.SectionKind, &rec.CreatedAt,
	); err != nil {
		return RoomGroupRecord{}, apperr.NotFound("room group not found")
	}
	ids, err := queryUUIDStringList(ctx, svc.pool, "SELECT room_id::text FROM room_group_items WHERE group_id = $1::uuid", rec.ID)
	if err != nil {
		return RoomGroupRecord{}, err
	}
	rec.RoomIDs = ids
	return rec, nil
}

// DeleteRoomGroup 删除用户个人的房间分组（不影响组内房间本身）。
func (svc *Service) DeleteRoomGroup(ctx context.Context, actor AccessContext, groupID string) error {
	tag, err := svc.pool.Exec(ctx, "DELETE FROM room_groups WHERE id = $1::uuid AND user_id = $2::uuid", groupID, actor.UserID)
	if err != nil {
		return apperr.Internal("vfs.DeleteRoomGroup delete", err)
	}
	if tag.RowsAffected() == 0 {
		return apperr.NotFound("room group not found")
	}
	return nil
}

// RemoveRoomFromGroup 将指定房间移出用户个人的房间分组。
func (svc *Service) RemoveRoomFromGroup(ctx context.Context, actor AccessContext, groupID string, roomID string) error {
	var ownerID string
	if err := svc.pool.QueryRow(ctx, "SELECT user_id::text FROM room_groups WHERE id = $1::uuid", groupID).Scan(&ownerID); err != nil {
		return apperr.NotFound("room group not found")
	}
	if ownerID != actor.UserID {
		return apperr.Forbidden("room group belongs to another user")
	}
	if _, err := svc.pool.Exec(ctx, "DELETE FROM room_group_items WHERE group_id = $1::uuid AND room_id = $2::uuid", groupID, roomID); err != nil {
		return apperr.Internal("vfs.RemoveRoomFromGroup delete", err)
	}
	return nil
}
