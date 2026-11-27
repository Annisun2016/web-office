package auth

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/db"
)

const (
	DEFAULT_INVITE_EXPIRY_HOURS        = 168
	PUBLIC_INVITE_INSPECT_MAX_PER_MIN  = 30
	PUBLIC_INVITE_ACCEPT_MAX_PER_MIN   = 15
	PUBLIC_INVITE_RATE_WINDOW          = time.Minute
	PUBLIC_INVITE_BLOCK_DURATION       = time.Minute
)

// CreateInviteLinkInput 定义生成门户通用注册邀请链接入参（含可选预设部门群组与房间授权）。
type CreateInviteLinkInput struct {
	TargetPortalType access.PortalUserType `json:"targetPortalType"`
	MaxUseCount      int                   `json:"maxUseCount"`
	ExpiresInHours   int                   `json:"expiresInHours"`
	PresetGroupIDs   []string              `json:"presetGroupIds"`
	PresetRoomIDs    []string              `json:"presetRoomIds"`
	PresetRoomRole   access.ShareRole      `json:"presetRoomRole"`
}

// AcceptInviteInput 定义通过门户邀请链接注册新账号入参（支持用户名、手机号或邮箱）。
type AcceptInviteInput struct {
	Token       string `json:"token"`
	Account     string `json:"account"`
	Email       string `json:"email"`
	Phone       string `json:"phone"`
	DisplayName string `json:"displayName"`
	Password    string `json:"password"`
}

// CreateMemberInput 定义管理员直接创建成员或访客账号入参（支持用户名、手机号或邮箱）。
type CreateMemberInput struct {
	Account     string                `json:"account"`
	Email       string                `json:"email"`
	Phone       string                `json:"phone"`
	DisplayName string                `json:"displayName"`
	Password    string                `json:"password"`
	PortalType  access.PortalUserType `json:"portalType"`
}

// GetMyProfile 查询当前请求主体的完整个人档案与全局能力集合。
func (svc *Service) GetMyProfile(ctx context.Context, caller Principal) (UserProfile, error) {
	row, err := queryUserByIDForAuth(ctx, svc.pool, caller.UserID)
	if err != nil {
		return UserProfile{}, err
	}
	return row.Profile, nil
}

// CreatePortalInviteLink 创建带目标身份、最大使用配额与过期时间的门户通用注册邀请链接（严格校验预置角色白名单、群组管理员权限与预置房间实时管理权）。
func (svc *Service) CreatePortalInviteLink(
	ctx context.Context,
	caller Principal,
	input CreateInviteLinkInput,
	clientIP string,
) (PortalInvitationLink, error) {
	settings, err := loadPortalSettings(ctx, svc.pool)
	if err != nil {
		return PortalInvitationLink{}, err
	}
	if err := checkInviteCreationPermission(caller.PortalType, input.TargetPortalType, settings.IsMemberInvitationAllowed); err != nil {
		return PortalInvitationLink{}, err
	}
	cleanGroups, cleanRooms, presetRole, wasRoleExplicit, err := normalizeAndValidateInvitePresets(
		input.TargetPortalType, input.PresetGroupIDs, input.PresetRoomIDs, input.PresetRoomRole,
	)
	if err != nil {
		return PortalInvitationLink{}, err
	}
	if len(cleanGroups) > 0 && !access.ResolvePortalCapabilities(caller.PortalType).CanManageGroups {
		return PortalInvitationLink{}, apperr.Forbidden("only portal owner or admin with group management permission can preset groups")
	}
	maxUse, expiresAt := normalizeInviteBounds(input.MaxUseCount, input.ExpiresInHours)
	tokenHex, err := randomHexString(INVITE_TOKEN_RANDOM_BYTES)
	if err != nil {
		return PortalInvitationLink{}, apperr.Internal("auth.CreatePortalInviteLink token", err)
	}
	var link PortalInvitationLink
	err = db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		if err := validateInvitePresetsInTx(
			ctx, tx, caller, input.TargetPortalType, settings.IsMemberInvitationAllowed,
			cleanGroups, cleanRooms, presetRole, wasRoleExplicit,
		); err != nil {
			return err
		}
		inserted, insErr := insertPortalInviteLinkRowInTx(ctx, tx, caller, input.TargetPortalType, tokenHex, maxUse, expiresAt, cleanGroups, cleanRooms, presetRole)
		if insErr != nil {
			return insErr
		}
		link = inserted
		return recordAuditEvent(ctx, tx, caller.UserID, caller.DisplayName, "invitation.link.create", "invitation_link", link.ID, "", clientIP, nil)
	})
	return link, err
}

func insertPortalInviteLinkRowInTx(
	ctx context.Context,
	tx pgx.Tx,
	caller Principal,
	targetType access.PortalUserType,
	tokenHex string,
	maxUse int,
	expiresAt time.Time,
	cleanGroups []string,
	cleanRooms []string,
	presetRole access.ShareRole,
) (PortalInvitationLink, error) {
	groupsJSON, err := json.Marshal(cleanGroups)
	if err != nil {
		return PortalInvitationLink{}, apperr.Internal("auth.CreatePortalInviteLink marshal groups", err)
	}
	roomsJSON, err := json.Marshal(cleanRooms)
	if err != nil {
		return PortalInvitationLink{}, apperr.Internal("auth.CreatePortalInviteLink marshal rooms", err)
	}
	const sqlText = `
INSERT INTO portal_invitation_links (
    token, target_portal_type, max_use_count, expires_at, created_by,
    preset_group_ids_json, preset_room_ids_json, preset_room_role
) VALUES ($1, $2, $3, $4, $5::uuid, $6::jsonb, $7::jsonb, $8)
RETURNING id::text, created_at`
	link := PortalInvitationLink{
		Token: tokenHex, TargetPortalType: targetType,
		MaxUseCount: maxUse, PresetGroupIDs: cleanGroups, PresetRoomIDs: cleanRooms,
		PresetRoomRole: presetRole, ExpiresAt: expiresAt, CreatedBy: caller.UserID,
	}
	if err := tx.QueryRow(ctx, sqlText, tokenHex, string(targetType), maxUse, expiresAt, caller.UserID, string(groupsJSON), string(roomsJSON), string(presetRole)).Scan(&link.ID, &link.CreatedAt); err != nil {
		return PortalInvitationLink{}, apperr.Internal("auth.CreatePortalInviteLink insert", err)
	}
	return link, nil
}

func normalizeAndValidateInvitePresets(
	targetType access.PortalUserType,
	groupIDs []string,
	roomIDs []string,
	rawRole access.ShareRole,
) ([]string, []string, access.ShareRole, bool, error) {
	cleanGroups := cleanUUIDInputSlice(groupIDs)
	cleanRooms := cleanUUIDInputSlice(roomIDs)
	trimmedRole := strings.TrimSpace(string(rawRole))
	if trimmedRole == "" {
		return cleanGroups, cleanRooms, access.ROLE_EDITING, false, nil
	}
	role := access.ShareRole(trimmedRole)
	if !access.IsAllowedRoomInviteShareRole(role) {
		return nil, nil, "", false, apperr.BadRequest("invalid or forbidden presetRoomRole; room_owner, restrict, and none are prohibited")
	}
	if !access.IsPaidPortalType(targetType) {
		if role == access.ROLE_ROOM_MANAGER || (targetType == access.PORTAL_GUEST && role == access.ROLE_CONTENT_CREATOR) {
			return nil, nil, "", false, apperr.BadRequest("presetRoomRole exceeds allowed role ceiling for free targetPortalType")
		}
	}
	return cleanGroups, cleanRooms, role, true, nil
}

func validateInvitePresetsInTx(
	ctx context.Context,
	tx pgx.Tx,
	caller Principal,
	targetType access.PortalUserType,
	isMemberInviteAllowed bool,
	cleanGroups []string,
	cleanRooms []string,
	presetRole access.ShareRole,
	wasRoleExplicit bool,
) error {
	callerRow, err := queryUserByIDForAuth(ctx, tx, caller.UserID)
	if err != nil || callerRow.Profile.Status != "active" || callerRow.Profile.PortalType == access.PORTAL_GUEST {
		return apperr.Forbidden("caller account is not active or is a guest")
	}
	liveIssuerType := callerRow.Profile.PortalType
	if err := checkInviteCreationPermission(liveIssuerType, targetType, isMemberInviteAllowed); err != nil {
		return err
	}
	if len(cleanGroups) > 0 {
		if !access.ResolvePortalCapabilities(liveIssuerType).CanManageGroups || !access.ResolvePortalCapabilities(caller.PortalType).CanManageGroups {
			return apperr.Forbidden("only portal owner or admin with group management permission can preset groups")
		}
		if err := verifyPresetGroupsExistInTx(ctx, tx, cleanGroups); err != nil {
			return err
		}
	}
	if presetRole == access.ROLE_ROOM_MANAGER && len(cleanRooms) == 0 && !access.ResolvePortalCapabilities(liveIssuerType).CanManagePortal {
		return apperr.Forbidden("only portal admin or room owner can preset room_manager role")
	}
	for _, roomID := range cleanRooms {
		if err := validateSinglePresetRoomInTx(ctx, tx, roomID, caller.UserID, liveIssuerType, targetType, presetRole, wasRoleExplicit); err != nil {
			return err
		}
	}
	return nil
}

func validateSinglePresetRoomInTx(
	ctx context.Context,
	tx pgx.Tx,
	roomID string,
	issuerUserID string,
	liveIssuerType access.PortalUserType,
	targetType access.PortalUserType,
	presetRole access.ShareRole,
	wasRoleExplicit bool,
) error {
	if !isStandardUUIDString(roomID) {
		return apperr.BadRequest("invalid preset room id format")
	}
	if err := acquireInviteRoomSharedLockInTx(ctx, tx, roomID); err != nil {
		return err
	}
	roomType, roomOwnerID, err := verifyPresetRoomManageableWithOwnerInTx(ctx, tx, roomID, issuerUserID, liveIssuerType)
	if err != nil {
		return err
	}
	if presetRole == access.ROLE_ROOM_MANAGER {
		canGrantMgr, mgrErr := canIssuerGrantRoomManagerInTx(ctx, tx, roomID, roomOwnerID, issuerUserID, liveIssuerType)
		if mgrErr != nil {
			return mgrErr
		}
		if !canGrantMgr {
			return apperr.Forbidden("only room owner or portal admin can preset room_manager role")
		}
	}
	if wasRoleExplicit && !access.IsPaidPortalType(targetType) {
		if access.NormalizeRoleForUserAndRoom(targetType, roomType, presetRole) != presetRole {
			return apperr.BadRequest("presetRoomRole exceeds allowed role ceiling for target room type")
		}
	}
	return nil
}

func verifyPresetGroupsExistInTx(ctx context.Context, tx pgx.Tx, groupIDs []string) error {
	for _, grpID := range groupIDs {
		if !isStandardUUIDString(grpID) {
			return apperr.BadRequest("invalid preset group id format")
		}
		var exists bool
		if err := tx.QueryRow(ctx, "SELECT EXISTS (SELECT 1 FROM groups WHERE id = $1::uuid)", grpID).Scan(&exists); err != nil {
			return apperr.Internal("auth.verifyPresetGroupsExistInTx query", err)
		}
		if !exists {
			return apperr.NotFound("preset group not found")
		}
	}
	return nil
}

func acquireInviteRoomSharedLockInTx(ctx context.Context, tx pgx.Tx, roomID string) error {
	if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock_shared(hashtext($1))", "room_lifecycle:"+roomID); err != nil {
		return apperr.Internal("auth.acquireInviteRoomSharedLockInTx lock", err)
	}
	return nil
}

func verifyPresetRoomManageableWithOwnerInTx(
	ctx context.Context,
	tx pgx.Tx,
	roomID string,
	issuerUserID string,
	issuerPortalType access.PortalUserType,
) (access.RoomType, string, error) {
	var ownerID, folderType, rootFolderType, rootRoomID string
	const sqlText = `SELECT owner_id::text, folder_type, root_folder_type, COALESCE(root_room_id::text, '') FROM folders WHERE id = $1::uuid`
	if err := tx.QueryRow(ctx, sqlText, roomID).Scan(&ownerID, &folderType, &rootFolderType, &rootRoomID); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return "", "", apperr.NotFound("preset room not found")
		}
		return "", "", apperr.Internal("auth.verifyPresetRoomManageableWithOwnerInTx query room", err)
	}
	if rootFolderType == "archive_root" {
		return "", "", apperr.Forbidden("cannot preset an archived room")
	}
	if rootFolderType == "room_templates_root" || rootFolderType == "user_root" || rootFolderType == "trash_root" ||
		rootRoomID != roomID || !strings.HasSuffix(folderType, "_room") || !isActiveRoomPartitionRootType(rootFolderType) {
		return "", "", apperr.BadRequest("preset target must be an active collaboration room")
	}
	roomType := access.RoomType(folderType)
	canManage, err := canIssuerManageRoomInTx(ctx, tx, roomID, ownerID, roomType, issuerUserID, issuerPortalType)
	if err != nil {
		return "", "", err
	}
	if !canManage {
		return "", "", apperr.Forbidden("issuer does not have real-time management permissions on preset room")
	}
	return roomType, ownerID, nil
}

func canIssuerGrantRoomManagerInTx(
	ctx context.Context,
	tx pgx.Tx,
	roomID string,
	roomOwnerID string,
	issuerUserID string,
	issuerPortalType access.PortalUserType,
) (bool, error) {
	if issuerPortalType == access.PORTAL_OWNER || issuerPortalType == access.PORTAL_ADMIN {
		return true, nil
	}
	if !access.IsPaidPortalType(issuerPortalType) {
		return false, nil
	}
	if issuerUserID != "" && issuerUserID == roomOwnerID {
		return true, nil
	}
	effRole, err := queryEffectiveUserRoomGrantInTx(ctx, tx, roomID, issuerUserID)
	if err != nil {
		return false, err
	}
	return effRole == access.ROLE_ROOM_OWNER, nil
}

func isActiveRoomPartitionRootType(rootFolderType string) bool {
	switch rootFolderType {
	case "virtual_rooms_root", "forms_root", "ai_agents_root":
		return true
	default:
		return false
	}
}

func canIssuerManageRoomInTx(
	ctx context.Context,
	tx pgx.Tx,
	roomID string,
	roomOwnerID string,
	roomType access.RoomType,
	issuerUserID string,
	issuerPortalType access.PortalUserType,
) (bool, error) {
	if issuerPortalType == access.PORTAL_OWNER || issuerPortalType == access.PORTAL_ADMIN {
		return true, nil
	}
	if !access.IsPaidPortalType(issuerPortalType) {
		return false, nil
	}
	if issuerUserID != "" && issuerUserID == roomOwnerID {
		return true, nil
	}
	effRole, err := queryEffectiveUserRoomGrantInTx(ctx, tx, roomID, issuerUserID)
	if err != nil {
		return false, err
	}
	normalized := access.NormalizeRoleForUserAndRoom(issuerPortalType, roomType, effRole)
	return normalized == access.ROLE_ROOM_OWNER || normalized == access.ROLE_ROOM_MANAGER, nil
}

func queryEffectiveUserRoomGrantInTx(ctx context.Context, tx pgx.Tx, roomID string, userID string) (access.ShareRole, error) {
	var userRoleStr string
	userRole := access.ROLE_NONE
	const userSQL = `SELECT share_role FROM access_grants WHERE entry_type = 'folder' AND entry_id = $1::uuid AND subject_type = 'user' AND subject_id = $2::uuid`
	if err := tx.QueryRow(ctx, userSQL, roomID, userID).Scan(&userRoleStr); err == nil {
		userRole = access.ShareRole(userRoleStr)
	} else if !errors.Is(err, pgx.ErrNoRows) {
		return access.ROLE_NONE, apperr.Internal("auth.queryEffectiveUserRoomGrantInTx user grant", err)
	}
	if userRole == access.ROLE_RESTRICT {
		return access.ROLE_RESTRICT, nil
	}
	grpRole, err := queryBestGroupRoomGrantInTx(ctx, tx, roomID, userID)
	if err != nil {
		return access.ROLE_NONE, err
	}
	if grpRole == access.ROLE_RESTRICT {
		return access.ROLE_RESTRICT, nil
	}
	if userRole != access.ROLE_NONE {
		return userRole, nil
	}
	return grpRole, nil
}

func queryBestGroupRoomGrantInTx(ctx context.Context, tx pgx.Tx, roomID string, userID string) (access.ShareRole, error) {
	const grpSQL = `
SELECT ag.share_role FROM access_grants ag
JOIN group_members gm ON gm.group_id = ag.subject_id
WHERE ag.entry_type = 'folder' AND ag.entry_id = $1::uuid AND ag.subject_type = 'group' AND gm.user_id = $2::uuid`
	rows, err := tx.Query(ctx, grpSQL, roomID, userID)
	if err != nil {
		return access.ROLE_NONE, apperr.Internal("auth.queryBestGroupRoomGrantInTx query", err)
	}
	defer rows.Close()
	bestRole := access.ROLE_NONE
	for rows.Next() {
		var roleStr string
		if scanErr := rows.Scan(&roleStr); scanErr != nil {
			return access.ROLE_NONE, apperr.Internal("auth.queryBestGroupRoomGrantInTx scan", scanErr)
		}
		candidate := access.ShareRole(roleStr)
		if candidate == access.ROLE_RESTRICT {
			return access.ROLE_RESTRICT, nil
		}
		if portalRoleRank(candidate) > portalRoleRank(bestRole) {
			bestRole = candidate
		}
	}
	return bestRole, rows.Err()
}

func portalRoleRank(role access.ShareRole) int {
	switch role {
	case access.ROLE_ROOM_OWNER:
		return 90
	case access.ROLE_ROOM_MANAGER:
		return 80
	case access.ROLE_CONTENT_CREATOR:
		return 70
	case access.ROLE_EDITING:
		return 60
	case access.ROLE_REVIEW:
		return 50
	case access.ROLE_FILL_FORMS:
		return 40
	case access.ROLE_COMMENT:
		return 30
	case access.ROLE_CUSTOM_FILTER:
		return 20
	case access.ROLE_READ:
		return 10
	default:
		return 0
	}
}

func isStandardUUIDString(rawVal string) bool {
	if len(rawVal) != 36 {
		return false
	}
	for i := 0; i < len(rawVal); i++ {
		ch := rawVal[i]
		if i == 8 || i == 13 || i == 18 || i == 23 {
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

func cleanUUIDInputSlice(rawList []string) []string {
	out := make([]string, 0, len(rawList))
	seen := make(map[string]bool, len(rawList))
	for _, rawVal := range rawList {
		trimmed := strings.TrimSpace(rawVal)
		if trimmed != "" && !seen[trimmed] {
			seen[trimmed] = true
			out = append(out, trimmed)
		}
	}
	return out
}

func normalizeInviteBounds(rawMaxUse int, rawExpiresInHours int) (int, time.Time) {
	maxUse := rawMaxUse
	if maxUse <= 0 {
		maxUse = 100
	}
	expHours := rawExpiresInHours
	if expHours <= 0 {
		expHours = DEFAULT_INVITE_EXPIRY_HOURS
	}
	return maxUse, time.Now().UTC().Add(time.Duration(expHours) * time.Hour)
}

func checkInviteCreationPermission(
	callerType access.PortalUserType,
	targetType access.PortalUserType,
	isMemberInviteAllowed bool,
) error {
	if targetType != access.PORTAL_ADMIN && targetType != access.PORTAL_ROOM_ADMIN &&
		targetType != access.PORTAL_USER && targetType != access.PORTAL_GUEST {
		return apperr.BadRequest("targetPortalType must be admin, room_admin, user, or guest")
	}
	if callerType == access.PORTAL_OWNER || callerType == access.PORTAL_ADMIN {
		return nil
	}
	if callerType == access.PORTAL_ROOM_ADMIN && isMemberInviteAllowed {
		if targetType == access.PORTAL_USER || targetType == access.PORTAL_GUEST {
			return nil
		}
		return apperr.Forbidden("room_admin can only invite user or guest")
	}
	return apperr.Forbidden("insufficient permissions to create portal invitation links")
}

// CheckPublicInviteAllowed 只读判断客户端 IP 当前是否处于公开邀请防刷封禁期内。
func (svc *Service) CheckPublicInviteAllowed(actionScope string, clientIP string) error {
	cleanIP := strings.TrimSpace(clientIP)
	if svc == nil || svc.limiter == nil || cleanIP == "" {
		return nil
	}
	if allowed, _ := svc.limiter.CheckAllowed(actionScope, cleanIP, time.Now().UTC()); !allowed {
		return apperr.TooManyRequests("请求过于频繁，请稍后再试")
	}
	return nil
}

func (svc *Service) consumePublicInviteRateQuota(actionScope string, clientIP string, maxPerMinute int) error {
	cleanIP := strings.TrimSpace(clientIP)
	if svc == nil || svc.limiter == nil || cleanIP == "" {
		return nil
	}
	now := time.Now().UTC()
	if allowed, _ := svc.limiter.CheckAllowed(actionScope, cleanIP, now); !allowed {
		return apperr.TooManyRequests("请求过于频繁，请稍后再试")
	}
	if svc.limiter.RecordFailure(actionScope, cleanIP, maxPerMinute+1, PUBLIC_INVITE_RATE_WINDOW, PUBLIC_INVITE_BLOCK_DURATION, now) {
		return apperr.TooManyRequests("请求过于频繁，请稍后再试")
	}
	return nil
}

// InspectPortalInviteLink 公开校验邀请链接是否有效（按客户端 IP 实施防枚举速率限制）。
func (svc *Service) InspectPortalInviteLink(ctx context.Context, rawToken string, clientIPs ...string) (PortalInvitationLink, error) {
	clientIP := ""
	if len(clientIPs) > 0 {
		clientIP = clientIPs[0]
	}
	if err := svc.consumePublicInviteRateQuota("public_invite_inspect", clientIP, PUBLIC_INVITE_INSPECT_MAX_PER_MIN); err != nil {
		return PortalInvitationLink{}, err
	}
	cleanTok := strings.TrimSpace(rawToken)
	if cleanTok == "" {
		return PortalInvitationLink{}, apperr.BadRequest("invitation token is required")
	}
	link, err := loadInviteLinkForUpdateOrRead(ctx, svc.pool, cleanTok, false)
	if err != nil {
		return PortalInvitationLink{}, err
	}
	if err := validateInviteLinkUsable(link); err != nil {
		return PortalInvitationLink{}, err
	}
	settings, err := loadPortalSettings(ctx, svc.pool)
	if err != nil {
		return PortalInvitationLink{}, err
	}
	if err := verifyInviteLinkCreatorPolicy(ctx, svc.pool, link.CreatedBy, link.TargetPortalType, settings.IsMemberInvitationAllowed); err != nil {
		return PortalInvitationLink{}, err
	}
	return link, nil
}

func verifyInviteLinkCreatorPolicy(
	ctx context.Context,
	querier db.Querier,
	creatorUserID string,
	targetType access.PortalUserType,
	isMemberInviteAllowed bool,
) error {
	var creatorStatus, creatorTypeStr string
	const sqlText = `SELECT status, portal_type FROM users WHERE id = $1::uuid`
	if err := querier.QueryRow(ctx, sqlText, creatorUserID).Scan(&creatorStatus, &creatorTypeStr); err != nil {
		return apperr.Forbidden("invitation link issuer account is no longer active")
	}
	creatorType := access.PortalUserType(strings.TrimSpace(creatorTypeStr))
	if strings.TrimSpace(creatorStatus) != "active" || creatorType == access.PORTAL_GUEST {
		return apperr.Forbidden("invitation link issuer account is inactive or ineligible")
	}
	if err := checkInviteCreationPermission(creatorType, targetType, isMemberInviteAllowed); err != nil {
		return apperr.Forbidden("invitation link issuer no longer holds invitation privileges")
	}
	return nil
}

// RevokePortalInviteLink 吊销指定的门户注册邀请链接。
func (svc *Service) RevokePortalInviteLink(ctx context.Context, caller Principal, linkID string) error {
	if !access.ResolvePortalCapabilities(caller.PortalType).CanCreatePortalLinks {
		return apperr.Forbidden("insufficient permissions to revoke invitation links")
	}
	cmdTag, err := svc.pool.Exec(ctx,
		"UPDATE portal_invitation_links SET is_revoked = TRUE WHERE id = $1::uuid AND ($2 OR created_by = $3::uuid)",
		linkID, caller.PortalType == access.PORTAL_OWNER || caller.PortalType == access.PORTAL_ADMIN, caller.UserID,
	)
	if err != nil {
		return apperr.Internal("auth.RevokePortalInviteLink exec", err)
	}
	if cmdTag.RowsAffected() == 0 {
		return apperr.NotFound("invitation link not found")
	}
	return nil
}

// RegisterViaInviteLink 通过门户邀请链接注册账号；按 clientIP 防刷限流，若付费席位已满则对标 DocSpace 自动柔性降级创建为免费 User。
func (svc *Service) RegisterViaInviteLink(
	ctx context.Context,
	input AcceptInviteInput,
	clientIP string,
	userAgent string,
) (LoginResult, error) {
	if err := svc.consumePublicInviteRateQuota("public_invite_accept", clientIP, PUBLIC_INVITE_ACCEPT_MAX_PER_MIN); err != nil {
		return LoginResult{}, err
	}
	ident, err := normalizeAccountCredentials(input.Account, input.Email, input.Phone)
	if err != nil {
		return LoginResult{}, err
	}
	displayName := strings.TrimSpace(input.DisplayName)
	if displayName == "" {
		return LoginResult{}, apperr.BadRequest("请输入成员姓名")
	}
	var result LoginResult
	err = db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		loginRes, txErr := svc.executeInviteRegistrationInTx(ctx, tx, strings.TrimSpace(input.Token), ident, displayName, input.Password, clientIP, userAgent)
		if txErr != nil {
			return txErr
		}
		result = loginRes
		return nil
	})
	return result, err
}

func (svc *Service) executeInviteRegistrationInTx(
	ctx context.Context,
	tx pgx.Tx,
	token string,
	ident normalizedIdentity,
	displayName string,
	plainPassword string,
	clientIP string,
	userAgent string,
) (LoginResult, error) {
	link, loadErr := loadInviteLinkForUpdateOrRead(ctx, tx, token, true)
	if loadErr != nil {
		return LoginResult{}, loadErr
	}
	if err := validateInviteLinkUsable(link); err != nil {
		return LoginResult{}, err
	}
	settings, err := loadPortalSettings(ctx, tx)
	if err != nil {
		return LoginResult{}, err
	}
	if err := verifyInviteLinkCreatorPolicy(ctx, tx, link.CreatedBy, link.TargetPortalType, settings.IsMemberInvitationAllowed); err != nil {
		return LoginResult{}, err
	}
	if !access.IsClientIPAllowedByCIDRs(clientIP, settings.IPWhitelistCIDRs) {
		return LoginResult{}, apperr.Forbidden("当前客户端 IP 不在系统安全白名单内")
	}
	if err := validatePasswordAgainstPolicy(plainPassword, settings); err != nil {
		return LoginResult{}, err
	}
	if err := ensureTrustedMailDomainAllowed(ctx, tx, ident.Email); err != nil {
		return LoginResult{}, err
	}
	effectiveType, isDowngraded, seatErr := resolveInviteTargetTypeWithQuotaFallback(ctx, tx, link.TargetPortalType, settings.MaxPaidSeats)
	if seatErr != nil {
		return LoginResult{}, seatErr
	}
	profile, createErr := insertInvitedOrManagedAccount(ctx, tx, ident, displayName, plainPassword, effectiveType, link.CreatedBy, settings.DefaultUserQuotaBytes)
	if createErr != nil {
		return LoginResult{}, createErr
	}
	if err := applyInvitePresetsInTx(ctx, tx, link, profile, clientIP); err != nil {
		return LoginResult{}, err
	}
	if _, err := tx.Exec(ctx, "UPDATE portal_invitation_links SET current_use_count = current_use_count + 1 WHERE id = $1::uuid", link.ID); err != nil {
		return LoginResult{}, apperr.Internal("auth.executeInviteRegistrationInTx bump use count", err)
	}
	return svc.finalizeInvitedAccountLoginInTx(ctx, tx, profile, isDowngraded, settings, clientIP, userAgent)
}

func (svc *Service) finalizeInvitedAccountLoginInTx(
	ctx context.Context,
	tx pgx.Tx,
	profile UserProfile,
	isDowngraded bool,
	settings PortalSettings,
	clientIP string,
	userAgent string,
) (LoginResult, error) {
	if settings.TFAMode == "totp" && !profile.IsTOTPEnabled {
		enrollRes, err := svc.issueTFAEnrollmentResult(ctx, tx, profile, settings)
		if err != nil {
			return LoginResult{}, err
		}
		enrollRes.IsDowngradedToUsr = isDowngraded
		enrollRes.User = &profile
		return enrollRes, nil
	}
	loginRes, sessErr := svc.createSessionAndLoginResult(ctx, tx, profile, 1, settings, clientIP, userAgent, "auth.register.invite")
	if sessErr != nil {
		return LoginResult{}, sessErr
	}
	loginRes.IsDowngradedToUsr = isDowngraded
	return loginRes, nil
}

func applyInvitePresetsInTx(
	ctx context.Context,
	tx pgx.Tx,
	link PortalInvitationLink,
	profile UserProfile,
	clientIP string,
) error {
	issuerRow, issuerErr := queryUserByIDForAuth(ctx, tx, link.CreatedBy)
	isIssuerActive := issuerErr == nil && issuerRow.Profile.Status == "active"
	issuerType := issuerRow.Profile.PortalType
	issuerName := issuerRow.Profile.DisplayName
	if profile.PortalType != access.PORTAL_GUEST && len(link.PresetGroupIDs) > 0 {
		if err := applyInviteGroupPresetsInTx(ctx, tx, link, profile, isIssuerActive, issuerType, issuerName, clientIP); err != nil {
			return err
		}
	}
	for _, roomID := range link.PresetRoomIDs {
		if err := applySingleInviteRoomPresetInTx(ctx, tx, roomID, link, profile, isIssuerActive, issuerType, issuerName, clientIP); err != nil {
			return err
		}
	}
	return nil
}

func applyInviteGroupPresetsInTx(
	ctx context.Context,
	tx pgx.Tx,
	link PortalInvitationLink,
	profile UserProfile,
	isIssuerActive bool,
	issuerType access.PortalUserType,
	issuerName string,
	clientIP string,
) error {
	if !isIssuerActive || issuerType == access.PORTAL_GUEST || !access.ResolvePortalCapabilities(issuerType).CanManageGroups {
		return recordAuditEvent(ctx, tx, link.CreatedBy, issuerName, "invitation.preset_group.skipped", "invitation_link", link.ID, profile.ID, clientIP, map[string]any{
			"reason": "issuer_lost_group_management_privilege",
		})
	}
	for _, grpID := range link.PresetGroupIDs {
		if !isStandardUUIDString(grpID) {
			continue
		}
		var grpExists bool
		if tx.QueryRow(ctx, "SELECT EXISTS (SELECT 1 FROM groups WHERE id = $1::uuid)", grpID).Scan(&grpExists) == nil && grpExists {
			if _, err := tx.Exec(ctx,
				"INSERT INTO group_members (group_id, user_id, added_by) VALUES ($1::uuid, $2::uuid, $3::uuid) ON CONFLICT DO NOTHING",
				grpID, profile.ID, link.CreatedBy,
			); err != nil {
				return apperr.Internal("auth.applyInvitePresetsInTx add group member", err)
			}
		}
	}
	return nil
}

func applySingleInviteRoomPresetInTx(
	ctx context.Context,
	tx pgx.Tx,
	roomID string,
	link PortalInvitationLink,
	profile UserProfile,
	isIssuerActive bool,
	issuerType access.PortalUserType,
	issuerName string,
	clientIP string,
) error {
	presetRole := link.PresetRoomRole
	if strings.TrimSpace(string(presetRole)) == "" {
		presetRole = access.ROLE_EDITING
	}
	auditRoomID := ""
	if isStandardUUIDString(roomID) {
		auditRoomID = roomID
	}
	if !isIssuerActive || issuerType == access.PORTAL_GUEST || !isStandardUUIDString(roomID) || !access.IsAllowedRoomInviteShareRole(presetRole) {
		return recordSkippedInviteRoomPresetAuditInTx(ctx, tx, link, auditRoomID, profile.ID, issuerName, clientIP, "issuer_inactive_or_invalid_preset")
	}
	if err := acquireInviteRoomSharedLockInTx(ctx, tx, roomID); err != nil {
		return err
	}
	roomType, roomOwnerID, checkErr := verifyPresetRoomManageableWithOwnerInTx(ctx, tx, roomID, link.CreatedBy, issuerType)
	if checkErr != nil {
		return recordSkippedInviteRoomPresetAuditInTx(ctx, tx, link, auditRoomID, profile.ID, issuerName, clientIP, checkErr.Error())
	}
	if presetRole == access.ROLE_ROOM_MANAGER {
		canGrantMgr, mgrErr := canIssuerGrantRoomManagerInTx(ctx, tx, roomID, roomOwnerID, link.CreatedBy, issuerType)
		if mgrErr != nil {
			return mgrErr
		}
		if !canGrantMgr {
			presetRole = access.ROLE_CONTENT_CREATOR
		}
	}
	return grantInvitedUserRoomAccessInTx(ctx, tx, roomID, roomType, profile, presetRole, link.CreatedBy)
}

func recordSkippedInviteRoomPresetAuditInTx(
	ctx context.Context,
	tx pgx.Tx,
	link PortalInvitationLink,
	validRoomUUID string,
	newUserID string,
	issuerName string,
	clientIP string,
	reason string,
) error {
	entryType := ""
	if validRoomUUID != "" {
		entryType = "folder"
	}
	return recordAuditEvent(ctx, tx, link.CreatedBy, issuerName, "invitation.preset_room.skipped", entryType, validRoomUUID, newUserID, clientIP, map[string]any{
		"linkId": link.ID,
		"reason": reason,
	})
}

func grantInvitedUserRoomAccessInTx(
	ctx context.Context,
	tx pgx.Tx,
	roomID string,
	roomType access.RoomType,
	profile UserProfile,
	rawRole access.ShareRole,
	grantedBy string,
) error {
	normRole := access.NormalizeRoleForUserAndRoom(profile.PortalType, roomType, rawRole)
	if normRole == access.ROLE_NONE {
		normRole = access.NormalizeRoleForUserAndRoom(profile.PortalType, roomType, access.ROLE_READ)
	}
	if normRole == access.ROLE_NONE {
		return nil
	}
	const grantSQL = `
INSERT INTO access_grants (entry_type, entry_id, subject_type, subject_id, share_role, granted_by)
VALUES ('folder', $1::uuid, 'user', $2::uuid, $3, $4::uuid)
ON CONFLICT (entry_type, entry_id, subject_type, subject_id)
DO UPDATE SET share_role = EXCLUDED.share_role, updated_at = NOW()`
	if _, err := tx.Exec(ctx, grantSQL, roomID, profile.ID, string(normRole), grantedBy); err != nil {
		return apperr.Internal("auth.grantInvitedUserRoomAccessInTx insert grant", err)
	}
	return nil
}

func loadInviteLinkForUpdateOrRead(ctx context.Context, querier db.Querier, token string, shouldLock bool) (PortalInvitationLink, error) {
	sqlText := `
SELECT id::text, token, target_portal_type, max_use_count, current_use_count,
       COALESCE(preset_group_ids_json, '[]'::jsonb), COALESCE(preset_room_ids_json, '[]'::jsonb),
       COALESCE(preset_room_role, 'editing'), expires_at, is_revoked, created_by::text, created_at
FROM portal_invitation_links WHERE token = $1`
	if shouldLock {
		sqlText += " FOR UPDATE"
	}
	var link PortalInvitationLink
	var targetTypeStr, roomRoleStr string
	var grpRaw, roomRaw []byte
	err := querier.QueryRow(ctx, sqlText, token).Scan(
		&link.ID, &link.Token, &targetTypeStr, &link.MaxUseCount, &link.CurrentUseCount,
		&grpRaw, &roomRaw, &roomRoleStr, &link.ExpiresAt, &link.IsRevoked, &link.CreatedBy, &link.CreatedAt,
	)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return PortalInvitationLink{}, apperr.NotFound("invitation link not found")
		}
		return PortalInvitationLink{}, apperr.Internal("auth.loadInviteLink scan", err)
	}
	link.TargetPortalType = access.PortalUserType(targetTypeStr)
	link.PresetRoomRole = access.ShareRole(roomRoleStr)
	link.PresetGroupIDs = decodeJSONStringArray(grpRaw)
	link.PresetRoomIDs = decodeJSONStringArray(roomRaw)
	return link, nil
}

func decodeJSONStringArray(raw []byte) []string {
	var list []string
	if len(raw) > 0 && json.Unmarshal(raw, &list) == nil && list != nil {
		return list
	}
	return []string{}
}

func validateInviteLinkUsable(link PortalInvitationLink) error {
	if link.IsRevoked {
		return apperr.Forbidden("invitation link has been revoked")
	}
	if time.Now().UTC().After(link.ExpiresAt) {
		return apperr.Forbidden("invitation link has expired")
	}
	if link.CurrentUseCount >= link.MaxUseCount {
		return apperr.Forbidden("invitation link usage limit exceeded")
	}
	return nil
}

func resolveInviteTargetTypeWithQuotaFallback(
	ctx context.Context,
	tx pgx.Tx,
	requestedType access.PortalUserType,
	_ int,
) (access.PortalUserType, bool, error) {
	if !access.IsPaidPortalType(requestedType) {
		return requestedType, false, nil
	}
	lockedMaxPaidSeats, err := lockPortalMaxPaidSeatsInTx(ctx, tx)
	if err != nil {
		return "", false, err
	}
	activePaid, err := countActivePaidSeats(ctx, tx)
	if err != nil {
		return "", false, err
	}
	if activePaid >= lockedMaxPaidSeats {
		return access.PORTAL_USER, true, nil
	}
	return requestedType, false, nil
}

func lockPortalMaxPaidSeatsInTx(ctx context.Context, tx pgx.Tx) (int, error) {
	var maxPaidSeats int
	const sqlText = `SELECT max_paid_seats FROM portal_settings WHERE singleton_id = 1 FOR UPDATE`
	if err := tx.QueryRow(ctx, sqlText).Scan(&maxPaidSeats); err != nil {
		return 0, apperr.Internal("auth.lockPortalMaxPaidSeatsInTx query", err)
	}
	return maxPaidSeats, nil
}

func verifyPaidSeatAvailableInTx(ctx context.Context, tx pgx.Tx, conflictMsg string) error {
	lockedMaxSeats, err := lockPortalMaxPaidSeatsInTx(ctx, tx)
	if err != nil {
		return err
	}
	paidSeats, err := countActivePaidSeats(ctx, tx)
	if err != nil {
		return err
	}
	if paidSeats >= lockedMaxSeats {
		return apperr.Conflict(conflictMsg)
	}
	return nil
}

func countActivePaidSeats(ctx context.Context, querier db.Querier) (int, error) {
	var paidCount int
	const sqlText = `
SELECT COUNT(*) FROM users
WHERE portal_type IN ('owner', 'admin', 'room_admin') AND status IN ('active', 'pending')`
	if err := querier.QueryRow(ctx, sqlText).Scan(&paidCount); err != nil {
		return 0, apperr.Internal("auth.countActivePaidSeats query", err)
	}
	return paidCount, nil
}

func insertInvitedOrManagedAccount(
	ctx context.Context,
	tx pgx.Tx,
	ident normalizedIdentity,
	displayName string,
	plainPassword string,
	userType access.PortalUserType,
	inviterID string,
	defaultQuotaBytes int64,
) (UserProfile, error) {
	profile, err := insertNewUserWithRoots(ctx, tx, ident, displayName, plainPassword, userType, inviterID, defaultQuotaBytes)
	if err != nil {
		return UserProfile{}, err
	}
	if userType == access.PORTAL_GUEST && inviterID != "" {
		if _, relErr := tx.Exec(ctx,
			"INSERT INTO user_relations (manager_id, guest_id) VALUES ($1::uuid, $2::uuid) ON CONFLICT DO NOTHING",
			inviterID, profile.ID,
		); relErr != nil {
			return UserProfile{}, apperr.Internal("auth.insertInvitedOrManagedAccount bind guest relation", relErr)
		}
	}
	return profile, nil
}

// CreateMemberByAdmin 由管理员直接创建门户成员或访客（付费席位超限时显式报错拦截）。
func (svc *Service) CreateMemberByAdmin(
	ctx context.Context,
	caller Principal,
	input CreateMemberInput,
	clientIP string,
) (UserProfile, error) {
	ident, err := normalizeAccountCredentials(input.Account, input.Email, input.Phone)
	if err != nil {
		return UserProfile{}, err
	}
	displayName := strings.TrimSpace(input.DisplayName)
	if displayName == "" {
		return UserProfile{}, apperr.BadRequest("请输入成员姓名")
	}
	var created UserProfile
	err = db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		settings, err := loadPortalSettings(ctx, tx)
		if err != nil {
			return err
		}
		if err := checkInviteCreationPermission(caller.PortalType, input.PortalType, settings.IsMemberInvitationAllowed); err != nil {
			return err
		}
		if err := validatePasswordAgainstPolicy(input.Password, settings); err != nil {
			return err
		}
		if err := ensureTrustedMailDomainAllowed(ctx, tx, ident.Email); err != nil {
			return err
		}
		if access.IsPaidPortalType(input.PortalType) {
			if err := verifyPaidSeatAvailableInTx(ctx, tx, "管理员席位已达上限"); err != nil {
				return err
			}
		}
		profile, err := insertInvitedOrManagedAccount(ctx, tx, ident, displayName, input.Password, input.PortalType, caller.UserID, settings.DefaultUserQuotaBytes)
		if err != nil {
			return err
		}
		created = profile
		return recordAuditEvent(ctx, tx, caller.UserID, caller.DisplayName, "people.member.create", "", "", profile.ID, clientIP, nil)
	})
	return created, err
}

// ListVisiblePeople 对标 DocSpace 通讯录可见性规则并返回受安全分页（默认 500，上限 1000）及搜索词长度限制的成员切片。
func (svc *Service) ListVisiblePeople(ctx context.Context, caller Principal, filters ...ListPageFilter) ([]UserProfile, error) {
	caps := access.ResolvePortalCapabilities(caller.PortalType)
	if !caps.CanManageAllUsers && !caps.CanManageOwnGuests {
		return nil, apperr.Forbidden("insufficient permissions to list portal accounts")
	}
	likeQuery, limitVal, offsetVal, filterErr := NormalizeDirectoryListFilter(DEFAULT_DIRECTORY_PAGE_LIMIT, filters...)
	if filterErr != nil {
		return nil, filterErr
	}
	const sqlText = `
SELECT u.id::text, u.username, u.phone, u.email, u.display_name, u.portal_type, u.status, u.activation_status,
       u.quota_bytes, u.avatar_color, COALESCE(u.avatar_data_url, ''), u.is_totp_enabled, COALESCE(u.invited_by::text, ''), u.created_at, u.updated_at
FROM users u
WHERE u.status <> 'deleted'
  AND (
      $1 = TRUE
      OR u.portal_type <> 'guest'
      OR EXISTS (
          SELECT 1 FROM user_relations ur
          WHERE ur.manager_id = $2::uuid AND ur.guest_id = u.id
      )
  )
  AND ($3 = '' OR u.display_name ILIKE $3 ESCAPE '\' OR u.username ILIKE $3 ESCAPE '\' OR u.email ILIKE $3 ESCAPE '\' OR u.phone ILIKE $3 ESCAPE '\')
ORDER BY u.created_at ASC
LIMIT $4 OFFSET $5`
	rows, err := svc.pool.Query(ctx, sqlText, caps.CanManageAllUsers, caller.UserID, likeQuery, limitVal, offsetVal)
	if err != nil {
		return nil, apperr.Internal("auth.ListVisiblePeople query", err)
	}
	defer rows.Close()
	return scanUserProfilesRows(rows)
}

func scanUserProfilesRows(rows pgx.Rows) ([]UserProfile, error) {
	people := make([]UserProfile, 0)
	for rows.Next() {
		var profile UserProfile
		var pType string
		if err := rows.Scan(
			&profile.ID, &profile.Username, &profile.Phone, &profile.Email,
			&profile.DisplayName, &pType, &profile.Status, &profile.ActivationStatus,
			&profile.QuotaBytes, &profile.AvatarColor, &profile.AvatarDataURL, &profile.IsTOTPEnabled,
			&profile.InvitedBy, &profile.CreatedAt, &profile.UpdatedAt,
		); err != nil {
			return nil, apperr.Internal("auth.scanUserProfilesRows scan", err)
		}
		profile.PortalType = access.PortalUserType(pType)
		profile.Capabilities = access.ResolvePortalCapabilities(profile.PortalType)
		people = append(people, profile)
	}
	if err := rows.Err(); err != nil {
		return nil, apperr.Internal("auth.scanUserProfilesRows rows err", err)
	}
	return people, nil
}

// CreateGuestShareToken 为某个处于激活态的可见访客生成跨 RoomAdmin 共享接管的短链签名令牌（拒绝 API Key 并校验门户邀请策略）。
func (svc *Service) CreateGuestShareToken(ctx context.Context, caller Principal, guestID string) (string, error) {
	if caller.IsAPIKeyAuth {
		return "", apperr.Forbidden("API keys are not allowed to create guest share tokens")
	}
	callerCaps := access.ResolvePortalCapabilities(caller.PortalType)
	if !callerCaps.CanManageOwnGuests {
		return "", apperr.Forbidden("insufficient permissions to share guest")
	}
	canShare, err := svc.canManageGuestRelation(ctx, caller, guestID)
	if err != nil {
		return "", err
	}
	if !canShare {
		return "", apperr.Forbidden("you do not have visibility over this guest")
	}
	token, err := svc.issueGuestShareToken(guestID, caller.UserID)
	if err != nil {
		return "", apperr.Internal("auth.CreateGuestShareToken sign", err)
	}
	return token, nil
}

func (svc *Service) canManageGuestRelation(ctx context.Context, caller Principal, guestID string) (bool, error) {
	callerRow, callerErr := queryUserByIDForAuth(ctx, svc.pool, caller.UserID)
	if callerErr != nil || callerRow.Profile.Status != "active" {
		return false, apperr.Forbidden("caller account is not active")
	}
	callerCaps := access.ResolvePortalCapabilities(callerRow.Profile.PortalType)
	if !callerCaps.CanManageOwnGuests {
		return false, nil
	}
	if !callerCaps.CanManagePortal {
		settings, setErr := loadPortalSettings(ctx, svc.pool)
		if setErr != nil {
			return false, setErr
		}
		if !settings.IsMemberInvitationAllowed {
			return false, apperr.Forbidden("member invitations are disabled by portal administrator")
		}
	}
	guestRow, err := queryUserByIDForAuth(ctx, svc.pool, guestID)
	if err != nil {
		return false, err
	}
	if guestRow.Profile.PortalType != access.PORTAL_GUEST {
		return false, apperr.BadRequest("target account is not a guest")
	}
	if guestRow.Profile.Status != "active" {
		return false, apperr.Forbidden("target guest account is not active")
	}
	if callerCaps.CanManagePortal {
		return true, nil
	}
	return hasManagerGuestRelation(ctx, svc.pool, caller.UserID, guestID)
}

func hasManagerGuestRelation(ctx context.Context, querier db.Querier, managerID string, guestID string) (bool, error) {
	var hasRel bool
	if err := querier.QueryRow(ctx,
		"SELECT EXISTS (SELECT 1 FROM user_relations WHERE manager_id = $1::uuid AND guest_id = $2::uuid)",
		managerID, guestID,
	).Scan(&hasRel); err != nil {
		return false, apperr.Internal("auth.hasManagerGuestRelation query", err)
	}
	return hasRel, nil
}

// ApproveGuestShareToken 由另一位交互式 RoomAdmin / Admin 核验访客共享短链并将其挂载至本人 user_relations 可见列表。
func (svc *Service) ApproveGuestShareToken(ctx context.Context, caller Principal, rawToken string, clientIP string) (UserProfile, error) {
	if caller.IsAPIKeyAuth {
		return UserProfile{}, apperr.Forbidden("API keys are not allowed to approve shared guests")
	}
	caps := access.ResolvePortalCapabilities(caller.PortalType)
	if !caps.CanManageOwnGuests {
		return UserProfile{}, apperr.Forbidden("only room_admin, admin, or owner can approve shared guests")
	}
	claims, err := svc.parseGuestShareToken(strings.TrimSpace(rawToken))
	if err != nil {
		return UserProfile{}, err
	}
	var guestProfile UserProfile
	err = db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		profile, txErr := svc.approveGuestShareInTx(ctx, tx, caller, claims, clientIP)
		if txErr != nil {
			return txErr
		}
		guestProfile = profile
		return nil
	})
	return guestProfile, err
}

func (svc *Service) approveGuestShareInTx(
	ctx context.Context,
	tx pgx.Tx,
	caller Principal,
	claims guestShareClaims,
	clientIP string,
) (UserProfile, error) {
	callerRow, callerErr := queryUserByIDForAuth(ctx, tx, caller.UserID)
	if callerErr != nil || callerRow.Profile.Status != "active" || !access.ResolvePortalCapabilities(callerRow.Profile.PortalType).CanManageOwnGuests {
		return UserProfile{}, apperr.Forbidden("approver account is no longer permitted to manage guests")
	}
	guestRow, loadErr := queryUserByIDForAuthForUpdate(ctx, tx, claims.GuestID)
	if loadErr != nil {
		return UserProfile{}, loadErr
	}
	if guestRow.Profile.PortalType != access.PORTAL_GUEST {
		return UserProfile{}, apperr.BadRequest("target user is no longer a guest")
	}
	if guestRow.Profile.Status != "active" {
		return UserProfile{}, apperr.Forbidden("target guest account is not active")
	}
	if err := verifyGuestShareIssuerInTx(ctx, tx, claims.SharedBy, claims.GuestID); err != nil {
		return UserProfile{}, err
	}
	if _, err := tx.Exec(ctx,
		"INSERT INTO user_relations (manager_id, guest_id) VALUES ($1::uuid, $2::uuid) ON CONFLICT DO NOTHING",
		caller.UserID, claims.GuestID,
	); err != nil {
		return UserProfile{}, apperr.Internal("auth.ApproveGuestShareToken insert relation", err)
	}
	if err := recordAuditEvent(ctx, tx, caller.UserID, caller.DisplayName, "people.guest.approve_share", "", "", claims.GuestID, clientIP, nil); err != nil {
		return UserProfile{}, err
	}
	return guestRow.Profile, nil
}

func verifyGuestShareIssuerInTx(ctx context.Context, tx pgx.Tx, sharedByID string, guestID string) error {
	cleanIssuerID := strings.TrimSpace(sharedByID)
	if cleanIssuerID == "" {
		return apperr.Forbidden("guest share issuer is missing")
	}
	issuerRow, err := queryUserByIDForAuth(ctx, tx, cleanIssuerID)
	if err != nil || issuerRow.Profile.Status != "active" {
		return apperr.Forbidden("guest share issuer account is no longer active")
	}
	issuerCaps := access.ResolvePortalCapabilities(issuerRow.Profile.PortalType)
	if !issuerCaps.CanManageOwnGuests {
		return apperr.Forbidden("guest share issuer no longer has guest management privileges")
	}
	if issuerCaps.CanManagePortal {
		return nil
	}
	settings, setErr := loadPortalSettings(ctx, tx)
	if setErr != nil {
		return setErr
	}
	if !settings.IsMemberInvitationAllowed {
		return apperr.Forbidden("member invitations are disabled by portal administrator")
	}
	hasRel, relErr := hasManagerGuestRelation(ctx, tx, cleanIssuerID, guestID)
	if relErr != nil {
		return relErr
	}
	if !hasRel {
		return apperr.Forbidden("guest share issuer no longer holds visibility over this guest")
	}
	return nil
}

// UpdateMemberRole 升降级成员门户身份（目标行加锁、保护 Owner 与同级 Admin、降级为非付费身份前拦截名下房间、校验席位与根目录）。
func (svc *Service) UpdateMemberRole(
	ctx context.Context,
	caller Principal,
	targetUserID string,
	newType access.PortalUserType,
	clientIP string,
) (UserProfile, error) {
	if !access.ResolvePortalCapabilities(caller.PortalType).CanManageAllUsers {
		return UserProfile{}, apperr.Forbidden("only owner or admin can change member portal roles")
	}
	if newType == access.PORTAL_OWNER || !access.IsValidPortalUserType(newType) {
		return UserProfile{}, apperr.BadRequest("new portalType must be admin, room_admin, user, or guest")
	}
	var updated UserProfile
	err := db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		targetRow, err := queryUserByIDForAuthForUpdate(ctx, tx, targetUserID)
		if err != nil {
			return err
		}
		if err := verifyCallerCanModifyTargetAdminInTx(ctx, tx, caller, targetRow.Profile, newType, false); err != nil {
			return err
		}
		settings, err := loadPortalSettings(ctx, tx)
		if err != nil {
			return err
		}
		if err := ensureRoleTransitionAllowed(ctx, tx, targetRow.Profile, newType, settings); err != nil {
			return err
		}
		updated, err = applyRoleUpdateInTx(ctx, tx, targetRow.Profile, newType, settings)
		if err != nil {
			return err
		}
		return recordAuditEvent(ctx, tx, caller.UserID, caller.DisplayName, "people.member.role_change", "", "", targetUserID, clientIP, nil)
	})
	return updated, err
}

func verifyCallerCanModifyTargetAdminInTx(
	ctx context.Context,
	tx pgx.Tx,
	caller Principal,
	targetProfile UserProfile,
	newType access.PortalUserType,
	isTermination bool,
) error {
	if targetProfile.PortalType == access.PORTAL_OWNER {
		if isTermination {
			return apperr.Forbidden("portal owner cannot be terminated")
		}
		return apperr.Forbidden("portal owner role cannot be downgraded directly")
	}
	callerRow, err := queryUserByIDForAuth(ctx, tx, caller.UserID)
	if err != nil || callerRow.Profile.Status != "active" {
		return apperr.Forbidden("caller account is not active")
	}
	liveCallerType := callerRow.Profile.PortalType
	if !access.ResolvePortalCapabilities(liveCallerType).CanManageAllUsers {
		return apperr.Forbidden("only owner or admin can manage portal accounts")
	}
	isCallerPortalOwner := caller.PortalType == access.PORTAL_OWNER && liveCallerType == access.PORTAL_OWNER
	if targetProfile.PortalType == access.PORTAL_ADMIN && !isCallerPortalOwner {
		if isTermination || targetProfile.ID != caller.UserID || newType != access.PORTAL_ADMIN {
			return apperr.Forbidden("only portal owner can downgrade or terminate an administrator")
		}
	}
	return nil
}

func ensureRoleTransitionAllowed(
	ctx context.Context,
	tx pgx.Tx,
	current UserProfile,
	newType access.PortalUserType,
	_ PortalSettings,
) error {
	if access.IsPaidPortalType(current.PortalType) && !access.IsPaidPortalType(newType) {
		if err := ensureNoOwnedRoomsBeforeDowngradeInTx(ctx, tx, current.ID); err != nil {
			return err
		}
	}
	if !access.IsPaidPortalType(current.PortalType) && access.IsPaidPortalType(newType) {
		if err := verifyPaidSeatAvailableInTx(ctx, tx, "paid administrator seats quota reached"); err != nil {
			return err
		}
	}
	if newType == access.PORTAL_GUEST {
		if _, err := tx.Exec(ctx, "DELETE FROM group_members WHERE user_id = $1::uuid", current.ID); err != nil {
			return apperr.Internal("auth.ensureRoleTransitionAllowed remove guest from groups", err)
		}
	}
	return nil
}

func ensureNoOwnedRoomsBeforeDowngradeInTx(ctx context.Context, tx pgx.Tx, targetUserID string) error {
	var hasOwnedRooms bool
	const checkRoomsSQL = `
SELECT EXISTS (
    SELECT 1 FROM folders
    WHERE owner_id = $1::uuid
      AND root_room_id = id
      AND folder_type LIKE '%_room'
      AND root_folder_type <> 'trash_root'
)`
	if err := tx.QueryRow(ctx, checkRoomsSQL, targetUserID).Scan(&hasOwnedRooms); err != nil {
		return apperr.Internal("auth.ensureNoOwnedRoomsBeforeDowngradeInTx query", err)
	}
	if hasOwnedRooms {
		return apperr.Conflict("cannot downgrade member to free role while they still own active or archived rooms; transfer room ownership first")
	}
	return nil
}

func applyRoleUpdateInTx(
	ctx context.Context,
	tx pgx.Tx,
	current UserProfile,
	newType access.PortalUserType,
	settings PortalSettings,
) (UserProfile, error) {
	nextQuota := current.QuotaBytes
	if access.HasPersonalStorage(newType) && nextQuota == 0 {
		nextQuota = settings.DefaultUserQuotaBytes
	}
	if !access.HasPersonalStorage(newType) {
		nextQuota = 0
	}
	if _, err := tx.Exec(ctx,
		"UPDATE users SET portal_type = $1, quota_bytes = $2, user_cookie_gen = user_cookie_gen + 1, updated_at = NOW() WHERE id = $3::uuid",
		string(newType), nextQuota, current.ID,
	); err != nil {
		return UserProfile{}, apperr.Internal("auth.applyRoleUpdateInTx update user", err)
	}
	if !access.IsPaidPortalType(newType) {
		if err := sanitizeResidualGrantsAfterDowngradeInTx(ctx, tx, current.ID, newType, settings); err != nil {
			return UserProfile{}, err
		}
	}
	if access.HasPersonalStorage(newType) {
		if err := db.EnsurePersonalRoots(ctx, tx, current.ID); err != nil {
			return UserProfile{}, apperr.Internal("auth.applyRoleUpdateInTx ensure personal roots", err)
		}
	}
	refreshed, err := queryUserByIDForAuth(ctx, tx, current.ID)
	if err != nil {
		return UserProfile{}, err
	}
	return refreshed.Profile, nil
}

const clampGuestResidualGrantsSQL = `
UPDATE access_grants
SET share_role = 'read', updated_at = NOW()
WHERE subject_type = 'user'
  AND subject_id = $1::uuid
  AND share_role IN ('room_owner', 'room_manager', 'content_creator', 'editing', 'review', 'fill_forms', 'comment', 'custom_filter')`

const clampUserResidualRoomGrantsSQL = `
UPDATE access_grants ag
SET share_role = 'content_creator', updated_at = NOW()
FROM folders fl
WHERE ag.entry_type = 'folder'
  AND ag.entry_id = fl.id
  AND ag.subject_type = 'user'
  AND ag.subject_id = $1::uuid
  AND (ag.share_role = 'room_manager' OR (ag.share_role = 'room_owner' AND fl.owner_id IS DISTINCT FROM $1::uuid))`

const clampUserResidualFileGrantsSQL = `
UPDATE access_grants
SET share_role = 'content_creator', updated_at = NOW()
WHERE entry_type = 'file'
  AND subject_type = 'user'
  AND subject_id = $1::uuid
  AND share_role IN ('room_owner', 'room_manager')`

const deleteGuestPersonalFolderGrantsSQL = `
DELETE FROM access_grants
WHERE entry_type = 'folder'
  AND entry_id IN (
      SELECT ft.folder_id
      FROM bunch_roots br
      JOIN folder_tree ft ON ft.parent_id = br.folder_id
      WHERE br.right_node IN ('files/my/' || $1, 'files/trash/' || $1)
  )`

const deleteGuestPersonalFileGrantsSQL = `
DELETE FROM access_grants
WHERE entry_type = 'file'
  AND entry_id IN (
      SELECT fl.id FROM files fl
      WHERE (fl.owner_id = $1::uuid AND fl.root_folder_type IN ('user_root', 'trash_root'))
         OR fl.folder_id IN (
             SELECT ft.folder_id
             FROM bunch_roots br
             JOIN folder_tree ft ON ft.parent_id = br.folder_id
             WHERE br.right_node IN ('files/my/' || $1, 'files/trash/' || $1)
         )
  )`

const releaseLostWriteRoomLocksForUserSQL = `
DELETE FROM tag_links tl
USING tags tg, files fl, folders rm
WHERE tl.tag_id = tg.id
  AND tg.owner_id IS NULL AND tg.tag_type = 'locked' AND tg.name <> 'system'
  AND (tg.name = $1 OR tl.created_by = $1::uuid)
  AND tl.entry_type = 'file' AND tl.entry_id = fl.id
  AND fl.root_room_id IS NOT NULL AND rm.id = fl.root_room_id
  AND (
      rm.folder_type IN ('public_room', 'filling_forms_room')
      OR NOT EXISTS (
          SELECT 1 FROM access_grants ag
          WHERE ag.entry_type = 'folder' AND ag.entry_id = rm.id
            AND ag.share_role IN ('room_owner', 'room_manager', 'content_creator', 'editing')
            AND (
                (ag.subject_type = 'user' AND ag.subject_id = $1::uuid)
                OR (ag.subject_type = 'group' AND EXISTS (
                    SELECT 1 FROM group_members gm WHERE gm.group_id = ag.subject_id AND gm.user_id = $1::uuid
                ))
            )
      )
  )`

const pruneLostFillPermVDRRolesForUserSQL = `
DELETE FROM form_role_mappings frm
USING files fl, folders rm
WHERE frm.user_id = $1::uuid AND frm.is_submitted = FALSE
  AND fl.id = frm.form_file_id AND rm.id = frm.room_id
  AND (
      rm.folder_type = 'public_room'
      OR NOT EXISTS (
          SELECT 1 FROM access_grants ag
          WHERE ag.entry_type = 'folder' AND ag.entry_id = rm.id
            AND ag.share_role IN ('room_owner', 'room_manager', 'content_creator', 'editing', 'fill_forms')
            AND (
                (ag.subject_type = 'user' AND ag.subject_id = $1::uuid)
                OR (ag.subject_type = 'group' AND EXISTS (
                    SELECT 1 FROM group_members gm WHERE gm.group_id = ag.subject_id AND gm.user_id = $1::uuid
                ))
            )
      )
  )`

func sanitizeResidualGrantsAfterDowngradeInTx(
	ctx context.Context,
	tx pgx.Tx,
	userID string,
	newType access.PortalUserType,
	settings PortalSettings,
) error {
	if newType == access.PORTAL_GUEST {
		return purgeGuestDemotionArtifactsInTx(ctx, tx, userID)
	}
	stmts := []string{
		clampUserResidualRoomGrantsSQL,
		clampUserResidualFileGrantsSQL,
		"UPDATE groups SET manager_id = NULL, updated_at = NOW() WHERE manager_id = $1::uuid",
		"UPDATE portal_invitation_links SET is_revoked = TRUE WHERE created_by = $1::uuid AND is_revoked = FALSE",
		"DELETE FROM access_grants WHERE subject_type = 'invitation_link' AND granted_by = $1::uuid",
		releaseLostWriteRoomLocksForUserSQL,
		pruneLostFillPermVDRRolesForUserSQL,
	}
	for _, stmt := range stmts {
		if _, err := tx.Exec(ctx, stmt, userID); err != nil {
			return apperr.Internal("auth.sanitizeResidualGrantsAfterDowngradeInTx exec", err)
		}
	}
	if !access.CanUserCreateAPIKey(newType, settings.IsDevToolsLimitedToAdmins) {
		if _, err := tx.Exec(ctx, "UPDATE api_keys SET is_active = FALSE WHERE user_id = $1::uuid", userID); err != nil {
			return apperr.Internal("auth.sanitizeResidualGrantsAfterDowngradeInTx disable restricted api keys", err)
		}
	}
	return nil
}

func purgeGuestDemotionArtifactsInTx(ctx context.Context, tx pgx.Tx, userID string) error {
	stmts := []string{
		clampGuestResidualGrantsSQL,
		"UPDATE groups SET manager_id = NULL, updated_at = NOW() WHERE manager_id = $1::uuid",
		"DELETE FROM user_relations WHERE manager_id = $1::uuid OR guest_id = $1::uuid",
		"UPDATE api_keys SET is_active = FALSE WHERE user_id = $1::uuid",
		"UPDATE portal_invitation_links SET is_revoked = TRUE WHERE created_by = $1::uuid AND is_revoked = FALSE",
		"DELETE FROM access_grants WHERE subject_type = 'invitation_link' AND granted_by = $1::uuid",
		deleteGuestPersonalFolderGrantsSQL,
		deleteGuestPersonalFileGrantsSQL,
		releaseUserFileLocksSQL,
		"DELETE FROM form_role_mappings WHERE user_id = $1::uuid AND is_submitted = FALSE",
	}
	for _, stmt := range stmts {
		if _, err := tx.Exec(ctx, stmt, userID); err != nil {
			return apperr.Internal("auth.purgeGuestDemotionArtifactsInTx exec", err)
		}
	}
	return nil
}

// TerminateMember 禁用目标账号（目标行加锁、保护 Owner 与同级 Admin，递增 user_cookie_gen 并吊销全部会话、API Keys、邀请链接与文件锁）。
func (svc *Service) TerminateMember(ctx context.Context, caller Principal, targetUserID string, clientIP string) (UserProfile, error) {
	if !access.ResolvePortalCapabilities(caller.PortalType).CanManageAllUsers {
		return UserProfile{}, apperr.Forbidden("only owner or admin can terminate accounts")
	}
	if caller.UserID == targetUserID {
		return UserProfile{}, apperr.BadRequest("cannot terminate your own active account")
	}
	var updated UserProfile
	err := db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		targetRow, err := queryUserByIDForAuthForUpdate(ctx, tx, targetUserID)
		if err != nil {
			return err
		}
		if err := verifyCallerCanModifyTargetAdminInTx(ctx, tx, caller, targetRow.Profile, "", true); err != nil {
			return err
		}
		if err := revokeTerminatedAccountArtifactsInTx(ctx, tx, targetUserID); err != nil {
			return err
		}
		refreshed, err := queryUserByIDForAuth(ctx, tx, targetUserID)
		if err != nil {
			return err
		}
		updated = refreshed.Profile
		return recordAuditEvent(ctx, tx, caller.UserID, caller.DisplayName, "people.member.terminate", "", "", targetUserID, clientIP, nil)
	})
	return updated, err
}

const releaseUserFileLocksSQL = `
DELETE FROM tag_links tl
USING tags tg
WHERE tl.tag_id = tg.id
  AND tg.owner_id IS NULL
  AND tg.tag_type = 'locked'
  AND (tg.name = $1 OR tl.created_by = $1::uuid)
  AND tg.name <> 'system'`

func revokeTerminatedAccountArtifactsInTx(ctx context.Context, tx pgx.Tx, targetUserID string) error {
	const statusSQL = `
UPDATE users SET status = 'terminated', terminated_at = NOW(), user_cookie_gen = user_cookie_gen + 1, updated_at = NOW()
WHERE id = $1::uuid`
	stmts := []string{
		statusSQL,
		"UPDATE groups SET manager_id = NULL, updated_at = NOW() WHERE manager_id = $1::uuid",
		"DELETE FROM form_role_mappings WHERE user_id = $1::uuid AND is_submitted = FALSE",
		"UPDATE auth_sessions SET revoked_at = NOW() WHERE user_id = $1::uuid AND revoked_at IS NULL",
		"UPDATE api_keys SET is_active = FALSE WHERE user_id = $1::uuid",
		"UPDATE portal_invitation_links SET is_revoked = TRUE WHERE created_by = $1::uuid AND is_revoked = FALSE",
		releaseUserFileLocksSQL,
	}
	for _, stmt := range stmts {
		if _, err := tx.Exec(ctx, stmt, targetUserID); err != nil {
			return apperr.Internal("auth.TerminateMember revoke artifacts", err)
		}
	}
	return nil
}

// RestoreMember 恢复已禁用（terminated）账号为 active（付费角色需重新校验付费席位上限）。
func (svc *Service) RestoreMember(ctx context.Context, caller Principal, targetUserID string, clientIP string) (UserProfile, error) {
	if !access.ResolvePortalCapabilities(caller.PortalType).CanManageAllUsers {
		return UserProfile{}, apperr.Forbidden("only owner or admin can restore terminated accounts")
	}
	var updated UserProfile
	err := db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		targetRow, err := queryUserByIDForAuth(ctx, tx, targetUserID)
		if err != nil {
			return err
		}
		if targetRow.Profile.Status != "terminated" {
			return apperr.BadRequest("only terminated accounts can be restored")
		}
		if access.IsPaidPortalType(targetRow.Profile.PortalType) {
			if err := verifyPaidSeatAvailableInTx(ctx, tx, "paid administrator seats quota reached"); err != nil {
				return err
			}
		}
		if _, err := tx.Exec(ctx,
			"UPDATE users SET status = 'active', terminated_at = NULL, updated_at = NOW() WHERE id = $1::uuid",
			targetUserID,
		); err != nil {
			return apperr.Internal("auth.RestoreMember update status", err)
		}
		refreshed, err := queryUserByIDForAuth(ctx, tx, targetUserID)
		if err != nil {
			return err
		}
		updated = refreshed.Profile
		return recordAuditEvent(ctx, tx, caller.UserID, caller.DisplayName, "people.member.restore", "", "", targetUserID, clientIP, nil)
	})
	return updated, err
}

const countSharedPersonalItemsForReassignSQL = `
SELECT (
    SELECT COUNT(DISTINCT fd.id)
    FROM folders fd
    JOIN access_grants ag ON ag.entry_type = 'folder' AND ag.entry_id = fd.id
    WHERE fd.owner_id = $1::uuid
      AND fd.root_folder_type = 'user_root'
      AND fd.parent_id IS NOT NULL
      AND fd.folder_type = 'default'
      AND ag.share_role <> 'none'
) + (
    SELECT COUNT(DISTINCT fl.id)
    FROM files fl
    WHERE fl.owner_id = $1::uuid
      AND fl.root_folder_type = 'user_root'
      AND (
          EXISTS (
              SELECT 1 FROM access_grants ag
              WHERE ag.entry_type = 'file' AND ag.entry_id = fl.id AND ag.share_role <> 'none'
          )
          OR EXISTS (
              SELECT 1 FROM folder_tree ft
              JOIN folders pfd ON pfd.id = ft.parent_id
              JOIN access_grants ag ON ag.entry_type = 'folder' AND ag.entry_id = pfd.id
              WHERE ft.folder_id = fl.folder_id
                AND pfd.owner_id = $1::uuid
                AND pfd.root_folder_type = 'user_root'
                AND pfd.parent_id IS NOT NULL
                AND ag.share_role <> 'none'
          )
      )
)`

// CheckReassignNecessary 离职/删除前预检目标用户名下是否持有活动房间或已对外共享的个人目录/文档。
func (svc *Service) CheckReassignNecessary(ctx context.Context, caller Principal, targetUserID string) (ReassignCheckResult, error) {
	if !access.ResolvePortalCapabilities(caller.PortalType).CanManageAllUsers {
		return ReassignCheckResult{}, apperr.Forbidden("only owner or admin can inspect reassign requirements")
	}
	var res ReassignCheckResult
	const roomCountSQL = `
SELECT COUNT(*) FROM folders
WHERE owner_id = $1::uuid AND folder_type IN (
    'editing_room', 'custom_room', 'filling_forms_room', 'public_room', 'virtual_data_room', 'ai_room'
)`
	if err := svc.pool.QueryRow(ctx, roomCountSQL, targetUserID).Scan(&res.OwnedRoomsCount); err != nil {
		return ReassignCheckResult{}, apperr.Internal("auth.CheckReassignNecessary count rooms", err)
	}
	if err := svc.pool.QueryRow(ctx, countSharedPersonalItemsForReassignSQL, targetUserID).Scan(&res.SharedMyItemCount); err != nil {
		return ReassignCheckResult{}, apperr.Internal("auth.CheckReassignNecessary count shared items", err)
	}
	res.HasOwnedRooms = res.OwnedRoomsCount > 0
	res.HasSharedMyFiles = res.SharedMyItemCount > 0
	res.IsReassignNeeded = res.HasOwnedRooms || res.HasSharedMyFiles
	return res, nil
}

func ensureTrustedMailDomainAllowed(ctx context.Context, querier db.Querier, rawEmail string) error {
	cleanEmail := strings.ToLower(strings.TrimSpace(rawEmail))
	if cleanEmail == "" || !strings.Contains(cleanEmail, "@") {
		return nil
	}
	var domains []string
	const sqlText = `SELECT COALESCE(trusted_mail_domains, ARRAY[]::TEXT[]) FROM portal_settings WHERE singleton_id = 1`
	if err := querier.QueryRow(ctx, sqlText).Scan(&domains); err != nil || len(domains) == 0 {
		return nil
	}
	parts := strings.Split(cleanEmail, "@")
	emailDomain := parts[len(parts)-1]
	allowedCount := 0
	for _, dom := range domains {
		norm := strings.TrimPrefix(strings.ToLower(strings.TrimSpace(dom)), "@")
		if norm == "" {
			continue
		}
		allowedCount++
		if emailDomain == norm {
			return nil
		}
	}
	if allowedCount == 0 {
		return nil
	}
	return apperr.Forbidden("该邮箱域名不在门户受信任邮箱白名单内")
}
