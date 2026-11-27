package auth

import (
	"context"
	"errors"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/db"
)

const (
	DEFAULT_DIRECTORY_PAGE_LIMIT = 500
	MAX_DIRECTORY_PAGE_LIMIT     = 1000
	MAX_DIRECTORY_PAGE_OFFSET    = 50000
	MAX_SEARCH_QUERY_CHARS       = 256
)

// ListPageFilter 定义通讯录、群组及成员列表的可选关键字搜索与安全分页参数。
type ListPageFilter struct {
	Query  string
	Limit  int
	Offset int
}

// NormalizeDirectoryListFilter 校验并归一化列表搜索词（<=256 字符）与安全分页窗口（默认 500，最大 1000，offset <= 50000）。
func NormalizeDirectoryListFilter(defaultLimit int, filters ...ListPageFilter) (string, int, int, error) {
	limitVal := defaultLimit
	if limitVal <= 0 {
		limitVal = DEFAULT_DIRECTORY_PAGE_LIMIT
	}
	offsetVal := 0
	likeQuery := ""
	if len(filters) > 0 {
		rawFilter := filters[0]
		if rawFilter.Limit < 0 {
			return "", 0, 0, apperr.BadRequest("limit must be a positive integer")
		}
		if rawFilter.Limit > 0 {
			limitVal = rawFilter.Limit
		}
		if rawFilter.Offset < 0 || rawFilter.Offset > MAX_DIRECTORY_PAGE_OFFSET {
			return "", 0, 0, apperr.BadRequest("offset must be between 0 and 50000")
		}
		offsetVal = rawFilter.Offset
		cleanQuery := strings.TrimSpace(rawFilter.Query)
		if utf8.RuneCountInString(cleanQuery) > MAX_SEARCH_QUERY_CHARS {
			return "", 0, 0, apperr.BadRequest("search query must not exceed 256 characters")
		}
		if cleanQuery != "" {
			escaped := strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(cleanQuery)
			likeQuery = "%" + escaped + "%"
		}
	}
	if limitVal > MAX_DIRECTORY_PAGE_LIMIT {
		limitVal = MAX_DIRECTORY_PAGE_LIMIT
	}
	return likeQuery, limitVal, offsetVal, nil
}

// CreateGroupInput 定义创建或更新组织部门群组入参。
type CreateGroupInput struct {
	Name        string   `json:"name"`
	Description string   `json:"description"`
	ManagerID   string   `json:"managerId"`
	MemberIDs   []string `json:"memberIds"`
}

// CreateGroup 创建组织部门群组并批量挂载初始成员（服务层 + PostgreSQL 触发器双重强约束禁止 Guest 入组）。
func (svc *Service) CreateGroup(
	ctx context.Context,
	caller Principal,
	input CreateGroupInput,
	clientIP string,
) (GroupRecord, error) {
	if !access.ResolvePortalCapabilities(caller.PortalType).CanManageGroups {
		return GroupRecord{}, apperr.Forbidden("only owner or admin can create organization groups")
	}
	cleanName := strings.TrimSpace(input.Name)
	if cleanName == "" {
		return GroupRecord{}, apperr.BadRequest("group name must not be empty")
	}
	var created GroupRecord
	err := db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		if input.ManagerID != "" {
			if err := verifyUserNotGuest(ctx, tx, input.ManagerID); err != nil {
				return err
			}
		}
		const insertSQL = `
INSERT INTO groups (name, description, manager_id, created_by)
VALUES ($1, $2, NULLIF($3, '')::uuid, $4::uuid)
RETURNING id::text, created_at, updated_at`
		created = GroupRecord{
			Name:        cleanName,
			Description: strings.TrimSpace(input.Description),
			ManagerID:   strings.TrimSpace(input.ManagerID),
		}
		if err := tx.QueryRow(ctx, insertSQL, created.Name, created.Description, created.ManagerID, caller.UserID).Scan(
			&created.ID, &created.CreatedAt, &created.UpdatedAt,
		); err != nil {
			return apperr.Conflict("group name already exists")
		}
		if err := addMembersToGroupInTx(ctx, tx, created.ID, input.MemberIDs, caller.UserID); err != nil {
			return err
		}
		if err := recordAuditEvent(ctx, tx, caller.UserID, caller.DisplayName, "group.create", "", "", "", clientIP, nil); err != nil {
			return err
		}
		var detailErr error
		created, detailErr = loadGroupDetailInTx(ctx, tx, created.ID)
		return detailErr
	})
	return created, err
}

// ListGroups 列出门户组织群组与成员数量汇总（Guest 不可枚举组织架构，带安全分页上限与搜索词长限制）。
func (svc *Service) ListGroups(ctx context.Context, caller Principal, filters ...ListPageFilter) ([]GroupRecord, error) {
	if caller.PortalType == access.PORTAL_GUEST {
		return nil, apperr.Forbidden("guest cannot browse organization groups")
	}
	likeQuery, limitVal, offsetVal, filterErr := NormalizeDirectoryListFilter(DEFAULT_DIRECTORY_PAGE_LIMIT, filters...)
	if filterErr != nil {
		return nil, filterErr
	}
	const sqlText = `
SELECT g.id::text, g.name, g.description, COALESCE(g.manager_id::text, ''),
       COALESCE(mgr.display_name, ''),
       (SELECT COUNT(*) FROM group_members gm JOIN users usr ON usr.id = gm.user_id WHERE gm.group_id = g.id AND usr.status <> 'deleted') AS member_count,
       g.created_at, g.updated_at
FROM groups g
LEFT JOIN users mgr ON mgr.id = g.manager_id
WHERE ($1 = '' OR g.name ILIKE $1 ESCAPE '\' OR g.description ILIKE $1 ESCAPE '\')
ORDER BY LOWER(g.name) ASC
LIMIT $2 OFFSET $3`
	rows, err := svc.pool.Query(ctx, sqlText, likeQuery, limitVal, offsetVal)
	if err != nil {
		return nil, apperr.Internal("auth.ListGroups query", err)
	}
	defer rows.Close()

	groups := make([]GroupRecord, 0)
	for rows.Next() {
		var grp GroupRecord
		if err := rows.Scan(&grp.ID, &grp.Name, &grp.Description, &grp.ManagerID, &grp.ManagerName, &grp.MemberCount, &grp.CreatedAt, &grp.UpdatedAt); err != nil {
			return nil, apperr.Internal("auth.ListGroups scan", err)
		}
		groups = append(groups, grp)
	}
	if err := rows.Err(); err != nil {
		return nil, apperr.Internal("auth.ListGroups rows err", err)
	}
	return groups, nil
}

// GetGroupDetail 查询单个组织群组及受安全分页约束的成员列表详情。
func (svc *Service) GetGroupDetail(ctx context.Context, caller Principal, groupID string, filters ...ListPageFilter) (GroupRecord, error) {
	if caller.PortalType == access.PORTAL_GUEST {
		return GroupRecord{}, apperr.Forbidden("guest cannot view organization group details")
	}
	return loadGroupDetailInTx(ctx, svc.pool, groupID, filters...)
}

// AddGroupMembers 向指定群组追加成员（显式阻断 Guest 身份）。
func (svc *Service) AddGroupMembers(
	ctx context.Context,
	caller Principal,
	groupID string,
	memberIDs []string,
	clientIP string,
) (GroupRecord, error) {
	if !access.ResolvePortalCapabilities(caller.PortalType).CanManageGroups {
		return GroupRecord{}, apperr.Forbidden("only owner or admin can manage group members")
	}
	var detail GroupRecord
	err := db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		if err := addMembersToGroupInTx(ctx, tx, groupID, memberIDs, caller.UserID); err != nil {
			return err
		}
		if err := recordAuditEvent(ctx, tx, caller.UserID, caller.DisplayName, "group.members.add", "", "", "", clientIP, nil); err != nil {
			return err
		}
		var loadErr error
		detail, loadErr = loadGroupDetailInTx(ctx, tx, groupID)
		return loadErr
	})
	return detail, err
}

// RemoveGroupMember 从指定群组移除单个成员。
func (svc *Service) RemoveGroupMember(
	ctx context.Context,
	caller Principal,
	groupID string,
	userID string,
	clientIP string,
) error {
	if !access.ResolvePortalCapabilities(caller.PortalType).CanManageGroups {
		return apperr.Forbidden("only owner or admin can remove group members")
	}
	return db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		cmdTag, err := tx.Exec(ctx, "DELETE FROM group_members WHERE group_id = $1::uuid AND user_id = $2::uuid", groupID, userID)
		if err != nil {
			return apperr.Internal("auth.RemoveGroupMember delete", err)
		}
		if cmdTag.RowsAffected() == 0 {
			return apperr.NotFound("group member not found")
		}
		return recordAuditEvent(ctx, tx, caller.UserID, caller.DisplayName, "group.members.remove", "", "", userID, clientIP, nil)
	})
}

// DeleteGroup 删除指定组织群组并在同一事务内级联清理该群组关联的 access_grants 授权项。
func (svc *Service) DeleteGroup(ctx context.Context, caller Principal, groupID string, clientIP string) error {
	if !access.ResolvePortalCapabilities(caller.PortalType).CanManageGroups {
		return apperr.Forbidden("only owner or admin can delete groups")
	}
	return db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		cmdTag, err := tx.Exec(ctx, "DELETE FROM groups WHERE id = $1::uuid", groupID)
		if err != nil {
			return apperr.Internal("auth.DeleteGroup delete", err)
		}
		if cmdTag.RowsAffected() == 0 {
			return apperr.NotFound("group not found")
		}
		if _, grantErr := tx.Exec(ctx, "DELETE FROM access_grants WHERE subject_type = 'group' AND subject_id = $1::uuid", groupID); grantErr != nil {
			return apperr.Internal("auth.DeleteGroup cleanup access_grants", grantErr)
		}
		return recordAuditEvent(ctx, tx, caller.UserID, caller.DisplayName, "group.delete", "group", groupID, "", clientIP, nil)
	})
}

func addMembersToGroupInTx(ctx context.Context, tx pgx.Tx, groupID string, memberIDs []string, addedBy string) error {
	for _, rawUID := range memberIDs {
		uid := strings.TrimSpace(rawUID)
		if uid == "" {
			continue
		}
		if err := verifyUserNotGuest(ctx, tx, uid); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx,
			"INSERT INTO group_members (group_id, user_id, added_by) VALUES ($1::uuid, $2::uuid, $3::uuid) ON CONFLICT DO NOTHING",
			groupID, uid, addedBy,
		); err != nil {
			return apperr.BadRequest("failed to add member to group: guest accounts are strictly forbidden")
		}
	}
	return nil
}

func verifyUserNotGuest(ctx context.Context, querier db.Querier, userID string) error {
	cleanID := strings.TrimSpace(userID)
	if cleanID == "" {
		return apperr.BadRequest("userId is required")
	}
	var statusStr, portalTypeStr string
	const checkSQL = `SELECT status, portal_type FROM users WHERE id = $1::uuid AND status <> 'deleted' FOR SHARE`
	if err := querier.QueryRow(ctx, checkSQL, cleanID).Scan(&statusStr, &portalTypeStr); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return apperr.NotFound("user not found")
		}
		return apperr.BadRequest("invalid userId format")
	}
	if statusStr != "active" {
		return apperr.BadRequest("inactive or terminated users cannot be added to or manage organization groups")
	}
	if access.PortalUserType(strings.TrimSpace(portalTypeStr)) == access.PORTAL_GUEST {
		return apperr.BadRequest("guest users cannot be added to or manage organization groups")
	}
	return nil
}

func loadGroupDetailInTx(ctx context.Context, querier db.Querier, groupID string, filters ...ListPageFilter) (GroupRecord, error) {
	var grp GroupRecord
	const headerSQL = `
SELECT g.id::text, g.name, g.description, COALESCE(g.manager_id::text, ''), COALESCE(mgr.display_name, ''),
       (SELECT COUNT(*) FROM group_members gm JOIN users usr ON usr.id = gm.user_id WHERE gm.group_id = g.id AND usr.status <> 'deleted') AS member_count,
       g.created_at, g.updated_at
FROM groups g LEFT JOIN users mgr ON mgr.id = g.manager_id WHERE g.id = $1::uuid`
	if err := querier.QueryRow(ctx, headerSQL, groupID).Scan(
		&grp.ID, &grp.Name, &grp.Description, &grp.ManagerID, &grp.ManagerName, &grp.MemberCount, &grp.CreatedAt, &grp.UpdatedAt,
	); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return GroupRecord{}, apperr.NotFound("group not found")
		}
		return GroupRecord{}, apperr.Internal("auth.loadGroupDetailInTx header", err)
	}
	members, err := queryGroupMembers(ctx, querier, groupID, filters...)
	if err != nil {
		return GroupRecord{}, err
	}
	grp.Members = members
	return grp, nil
}

func queryGroupMembers(ctx context.Context, querier db.Querier, groupID string, filters ...ListPageFilter) ([]UserProfile, error) {
	likeQuery, limitVal, offsetVal, filterErr := NormalizeDirectoryListFilter(DEFAULT_DIRECTORY_PAGE_LIMIT, filters...)
	if filterErr != nil {
		return nil, filterErr
	}
	const sqlText = `
SELECT u.id::text, u.username, u.email, u.display_name, u.portal_type, u.status, u.activation_status,
       u.quota_bytes, u.avatar_color, COALESCE(u.avatar_data_url, ''), u.is_totp_enabled, COALESCE(u.invited_by::text, ''), u.created_at, u.updated_at
FROM group_members gm
JOIN users u ON u.id = gm.user_id
WHERE gm.group_id = $1::uuid AND u.status <> 'deleted'
  AND ($2 = '' OR u.display_name ILIKE $2 ESCAPE '\' OR u.username ILIKE $2 ESCAPE '\' OR u.email ILIKE $2 ESCAPE '\')
ORDER BY LOWER(u.display_name) ASC
LIMIT $3 OFFSET $4`
	rows, err := querier.Query(ctx, sqlText, groupID, likeQuery, limitVal, offsetVal)
	if err != nil {
		return nil, apperr.Internal("auth.queryGroupMembers query", err)
	}
	defer rows.Close()
	return scanGroupMemberRows(rows)
}

func scanGroupMemberRows(rows pgx.Rows) ([]UserProfile, error) {
	members := make([]UserProfile, 0)
	for rows.Next() {
		var profile UserProfile
		var pType string
		if err := rows.Scan(
			&profile.ID, &profile.Username, &profile.Email, &profile.DisplayName, &pType, &profile.Status, &profile.ActivationStatus,
			&profile.QuotaBytes, &profile.AvatarColor, &profile.AvatarDataURL, &profile.IsTOTPEnabled, &profile.InvitedBy, &profile.CreatedAt, &profile.UpdatedAt,
		); err != nil {
			return nil, apperr.Internal("auth.queryGroupMembers scan", err)
		}
		profile.PortalType = access.PortalUserType(pType)
		profile.Capabilities = access.ResolvePortalCapabilities(profile.PortalType)
		members = append(members, profile)
	}
	if err := rows.Err(); err != nil {
		return nil, apperr.Internal("auth.queryGroupMembers rows err", err)
	}
	return members, nil
}
