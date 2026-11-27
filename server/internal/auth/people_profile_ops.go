package auth

import (
	"context"
	"errors"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/db"
	"weboffice/docspace-server/internal/security"
)

// UpdateProfileInput 定义个人资料编辑或管理员修改成员资料的入参（支持显式空串清空联系邮箱或手机）。
type UpdateProfileInput struct {
	DisplayName   string  `json:"displayName"`
	Email         *string `json:"email,omitempty"`
	Phone         *string `json:"phone,omitempty"`
	AvatarDataURL *string `json:"avatarDataUrl,omitempty"`
	QuotaBytes    *int64  `json:"quotaBytes,omitempty"`
}

// UpdateGroupInput 定义编辑群组名称、描述与指派部门主管的入参。
type UpdateGroupInput struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	ManagerID   string `json:"managerId"`
}

// UpdateMyProfile 允许当前登录用户更新本人的显示姓名、邮箱、手机号与裁剪头像（登录标识变更禁止 API Key 操作并轮换会话世代）。
func (svc *Service) UpdateMyProfile(ctx context.Context, caller Principal, input UpdateProfileInput) (UserProfile, error) {
	profile, _, err := svc.UpdateMyProfileWithRevokeFlag(ctx, caller, input)
	return profile, err
}

// UpdateMyProfileWithRevokeFlag 更新当前用户资料并返回是否因变更登录邮箱/手机号而吊销了其他设备会话。
func (svc *Service) UpdateMyProfileWithRevokeFlag(
	ctx context.Context,
	caller Principal,
	input UpdateProfileInput,
) (UserProfile, bool, error) {
	revokedOtherSessions := false
	err := db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		userRow, loadErr := lockAndLoadUserForProfileUpdateInTx(ctx, tx, caller.UserID)
		if loadErr != nil {
			return loadErr
		}
		if userRow.Profile.PortalType == access.PORTAL_OWNER && caller.IsAPIKeyAuth {
			return apperr.Forbidden("API keys are not allowed to modify portal owner profile")
		}
		cleanName := strings.TrimSpace(input.DisplayName)
		if cleanName == "" {
			cleanName = userRow.Profile.DisplayName
		}
		nextEmail, nextPhone, validErr := resolveAndValidateContactPatchInTx(ctx, tx, userRow.Profile, input.Email, input.Phone)
		if validErr != nil {
			return validErr
		}
		didContactChange := nextEmail != userRow.Profile.Email || nextPhone != userRow.Profile.Phone
		if didContactChange && caller.IsAPIKeyAuth {
			return apperr.Forbidden("API keys are not allowed to modify login email or phone")
		}
		const sqlText = `UPDATE users SET display_name = $1, email = $2, phone = $3, updated_at = NOW() WHERE id = $4::uuid`
		if _, execErr := tx.Exec(ctx, sqlText, cleanName, nextEmail, nextPhone, caller.UserID); execErr != nil {
			return mapProfileUniqueConflictErr("auth.UpdateMyProfile update", execErr)
		}
		if err := applyAvatarPatchIfPresentInTx(ctx, tx, caller.UserID, input.AvatarDataURL); err != nil {
			return err
		}
		if didContactChange {
			revokedOtherSessions = true
			return rotateSessionGenOnContactChangeInTx(ctx, tx, caller.UserID, caller.SessionID)
		}
		return nil
	})
	if err != nil {
		return UserProfile{}, false, err
	}
	profile, getErr := svc.GetMyProfile(ctx, caller)
	return profile, revokedOtherSessions, getErr
}

func resolveAndValidateContactPatchInTx(
	ctx context.Context,
	tx pgx.Tx,
	current UserProfile,
	emailPatch *string,
	phonePatch *string,
) (string, string, error) {
	nextEmail := current.Email
	if emailPatch != nil {
		trimmedEmail := strings.TrimSpace(*emailPatch)
		if trimmedEmail == "" {
			nextEmail = ""
		} else {
			parsedEmail, err := normalizeAndValidateEmail(trimmedEmail)
			if err != nil {
				return "", "", err
			}
			if err := ensureTrustedMailDomainAllowed(ctx, tx, parsedEmail); err != nil {
				return "", "", err
			}
			nextEmail = parsedEmail
		}
	}
	nextPhone := current.Phone
	if phonePatch != nil {
		trimmedPhone := strings.TrimSpace(*phonePatch)
		if trimmedPhone == "" {
			nextPhone = ""
		} else {
			if !isMainlandMobilePhone(trimmedPhone) {
				return "", "", apperr.BadRequest("手机号格式不正确，请输入 11 位手机号码")
			}
			nextPhone = trimmedPhone
		}
	}
	if strings.TrimSpace(current.Username) == "" && nextEmail == "" && nextPhone == "" {
		return "", "", apperr.BadRequest("账号名、联系邮箱与手机号不能同时为空，请至少保留一项登录标识")
	}
	return nextEmail, nextPhone, nil
}

func applyAvatarPatchIfPresentInTx(ctx context.Context, tx pgx.Tx, userID string, avatarPatch *string) error {
	if avatarPatch == nil {
		return nil
	}
	avatarVal := strings.TrimSpace(*avatarPatch)
	if avatarVal != "" && (!strings.HasPrefix(avatarVal, "data:image/") || len(avatarVal) > 220*1024) {
		return apperr.BadRequest("invalid or oversized avatar image")
	}
	if _, err := tx.Exec(ctx, "UPDATE users SET avatar_data_url = $1, updated_at = NOW() WHERE id = $2::uuid", avatarVal, userID); err != nil {
		return apperr.Internal("auth.UpdateMyProfile avatar", err)
	}
	return nil
}

func mapProfileUniqueConflictErr(opLabel string, rawErr error) error {
	var pgErr *pgconn.PgError
	if errors.As(rawErr, &pgErr) && pgErr.Code == "23505" {
		return apperr.Conflict("该联系邮箱或手机号已被其他账号占用")
	}
	if strings.Contains(rawErr.Error(), "23505") || strings.Contains(strings.ToLower(rawErr.Error()), "duplicate key") {
		return apperr.Conflict("该联系邮箱或手机号已被其他账号占用")
	}
	return apperr.Internal(opLabel, rawErr)
}

// AdminUpdatePerson 允许门户管理员修改指定成员的姓名、邮箱、手机号与个人存储配额（严禁非门户主或 API Key 篡改门户主资料）。
func (svc *Service) AdminUpdatePerson(
	ctx context.Context,
	caller Principal,
	targetUserID string,
	input UpdateProfileInput,
	clientIP string,
) (UserProfile, error) {
	profile, _, err := svc.AdminUpdatePersonWithRevokeFlag(ctx, caller, targetUserID, input, clientIP)
	return profile, err
}

// AdminUpdatePersonWithRevokeFlag 修改指定成员资料并返回是否因变更登录标识而吊销了会话。
func (svc *Service) AdminUpdatePersonWithRevokeFlag(
	ctx context.Context,
	caller Principal,
	targetUserID string,
	input UpdateProfileInput,
	clientIP string,
) (UserProfile, bool, error) {
	if !access.ResolvePortalCapabilities(caller.PortalType).CanManageAllUsers {
		return UserProfile{}, false, apperr.Forbidden("only portal owner or admin can edit member profile")
	}
	revokedSessions := false
	err := db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		targetRow, loadErr := lockAndLoadUserForProfileUpdateInTx(ctx, tx, targetUserID)
		if loadErr != nil {
			return loadErr
		}
		if targetRow.Profile.PortalType == access.PORTAL_OWNER && (caller.PortalType != access.PORTAL_OWNER || caller.IsAPIKeyAuth) {
			return apperr.Forbidden("only interactive portal owner can modify portal owner profile")
		}
		didContactChange, err := applyAdminPersonFieldsInTx(ctx, tx, caller, targetRow.Profile, input)
		if err != nil {
			return err
		}
		if didContactChange {
			revokedSessions = true
			keepSessionID := ""
			if targetUserID == caller.UserID {
				keepSessionID = caller.SessionID
			}
			if rotErr := rotateSessionGenOnContactChangeInTx(ctx, tx, targetUserID, keepSessionID); rotErr != nil {
				return rotErr
			}
		}
		return recordAuditEvent(ctx, tx, caller.UserID, caller.DisplayName, "user.update", "user", targetUserID, targetUserID, clientIP, nil)
	})
	if err != nil {
		return UserProfile{}, false, err
	}
	profile, getErr := svc.GetMyProfile(ctx, Principal{UserID: targetUserID})
	return profile, revokedSessions, getErr
}

func lockAndLoadUserForProfileUpdateInTx(ctx context.Context, tx pgx.Tx, userID string) (storedUserAuthRow, error) {
	var lockedID string
	const lockSQL = `SELECT id::text FROM users WHERE id = $1::uuid AND status <> 'deleted' FOR UPDATE`
	if err := tx.QueryRow(ctx, lockSQL, userID).Scan(&lockedID); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return storedUserAuthRow{}, apperr.NotFound("user not found")
		}
		return storedUserAuthRow{}, apperr.Internal("auth.lockAndLoadUserForProfileUpdateInTx lock", err)
	}
	return queryUserByIDForAuth(ctx, tx, userID)
}

func rotateSessionGenOnContactChangeInTx(ctx context.Context, tx pgx.Tx, userID string, keepSessionID string) error {
	var nextGen int64
	if err := tx.QueryRow(ctx,
		"UPDATE users SET user_cookie_gen = user_cookie_gen + 1, updated_at = NOW() WHERE id = $1::uuid RETURNING user_cookie_gen",
		userID,
	).Scan(&nextGen); err != nil {
		return apperr.Internal("auth.rotateSessionGenOnContactChangeInTx bump gen", err)
	}
	cleanKeep := strings.TrimSpace(keepSessionID)
	if _, err := tx.Exec(ctx,
		"DELETE FROM auth_sessions WHERE user_id = $1::uuid AND ($2 = '' OR id <> $2::uuid)",
		userID, cleanKeep,
	); err != nil {
		return apperr.Internal("auth.rotateSessionGenOnContactChangeInTx delete other sessions", err)
	}
	if cleanKeep != "" {
		if _, err := tx.Exec(ctx,
			"UPDATE auth_sessions SET user_gen_snapshot = $1 WHERE id = $2::uuid AND user_id = $3::uuid",
			nextGen, cleanKeep, userID,
		); err != nil {
			return apperr.Internal("auth.rotateSessionGenOnContactChangeInTx sync kept session", err)
		}
	}
	return nil
}

func applyAdminPersonFieldsInTx(
	ctx context.Context,
	tx pgx.Tx,
	caller Principal,
	current UserProfile,
	input UpdateProfileInput,
) (bool, error) {
	nextName := current.DisplayName
	if cleanName := strings.TrimSpace(input.DisplayName); cleanName != "" {
		nextName = cleanName
	}
	nextEmail, nextPhone, validErr := resolveAndValidateContactPatchInTx(ctx, tx, current, input.Email, input.Phone)
	if validErr != nil {
		return false, validErr
	}
	didContactChange := nextEmail != current.Email || nextPhone != current.Phone
	if didContactChange && caller.IsAPIKeyAuth {
		return false, apperr.Forbidden("API keys are not allowed to modify login email or phone")
	}
	nextQuota := current.QuotaBytes
	if input.QuotaBytes != nil {
		if !IsValidStorageQuotaBytes(*input.QuotaBytes) {
			return false, apperr.BadRequest("quotaBytes must be -2 (unlimited) or >= 0")
		}
		nextQuota = *input.QuotaBytes
	}
	const updSQL = `
UPDATE users
SET display_name = $1, email = $2, phone = $3, quota_bytes = $4, updated_at = NOW()
WHERE id = $5::uuid`
	if _, err := tx.Exec(ctx, updSQL, nextName, nextEmail, nextPhone, nextQuota, current.ID); err != nil {
		return false, mapProfileUniqueConflictErr("auth.AdminUpdatePerson update", err)
	}
	return didContactChange, nil
}

// AdminResetUserPassword 允许交互式门户管理员为指定成员重置登录密码（禁止 API Key 与同级管理员横向重置，强制校验密码策略并吊销全部会话）。
func (svc *Service) AdminResetUserPassword(
	ctx context.Context,
	caller Principal,
	targetUserID string,
	newPassword string,
	clientIP string,
) error {
	if caller.IsAPIKeyAuth {
		return apperr.Forbidden("API keys are not allowed to reset member password")
	}
	if !access.ResolvePortalCapabilities(caller.PortalType).CanManageAllUsers {
		return apperr.Forbidden("only portal owner or admin can reset member password")
	}
	return db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		targetRow, err := queryUserByIDForAuthForUpdate(ctx, tx, targetUserID)
		if err != nil {
			return err
		}
		if err := ensureAdminCredentialResetAllowed(caller, targetUserID, targetRow.Profile); err != nil {
			return err
		}
		settings, err := loadPortalSettings(ctx, tx)
		if err != nil {
			return err
		}
		if err := validatePasswordAgainstPolicy(newPassword, settings); err != nil {
			return err
		}
		newHash, err := security.HashPassword(newPassword)
		if err != nil {
			return apperr.Internal("auth.AdminResetUserPassword hash", err)
		}
		if _, err := tx.Exec(ctx, "UPDATE users SET password_hash = $1, updated_at = NOW() WHERE id = $2::uuid", newHash, targetUserID); err != nil {
			return apperr.Internal("auth.AdminResetUserPassword update", err)
		}
		if err := bumpUserGenerationAndRevokeSessions(ctx, tx, targetUserID, ""); err != nil {
			return err
		}
		return recordAuditEvent(ctx, tx, caller.UserID, caller.DisplayName, "user.reset_password", "user", targetUserID, targetUserID, clientIP, nil)
	})
}

// AdminResetUserTFA 允许交互式门户管理员重置指定成员的 2FA TOTP 绑定状态并吊销会话（禁止 API Key 与同级管理员横向重置）。
func (svc *Service) AdminResetUserTFA(
	ctx context.Context,
	caller Principal,
	targetUserID string,
	clientIP string,
) error {
	if caller.IsAPIKeyAuth {
		return apperr.Forbidden("API keys are not allowed to reset member 2FA")
	}
	if !access.ResolvePortalCapabilities(caller.PortalType).CanManageAllUsers {
		return apperr.Forbidden("only portal owner or admin can reset member 2FA")
	}
	return db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		targetRow, err := queryUserByIDForAuthForUpdate(ctx, tx, targetUserID)
		if err != nil {
			return err
		}
		if err := ensureAdminCredentialResetAllowed(caller, targetUserID, targetRow.Profile); err != nil {
			return err
		}
		const clearSQL = `
UPDATE users
SET totp_secret = '', is_totp_enabled = FALSE, totp_backup_hashes = '[]'::jsonb,
    totp_pending_secret = '', totp_pending_backup_hashes = '[]'::jsonb, updated_at = NOW()
WHERE id = $1::uuid`
		if _, err := tx.Exec(ctx, clearSQL, targetUserID); err != nil {
			return apperr.Internal("auth.AdminResetUserTFA update", err)
		}
		if err := bumpUserGenerationAndRevokeSessions(ctx, tx, targetUserID, ""); err != nil {
			return err
		}
		return recordAuditEvent(ctx, tx, caller.UserID, caller.DisplayName, "user.reset_tfa", "user", targetUserID, targetUserID, clientIP, nil)
	})
}

func ensureAdminCredentialResetAllowed(caller Principal, targetUserID string, targetProfile UserProfile) error {
	if targetProfile.PortalType == access.PORTAL_OWNER && caller.PortalType != access.PORTAL_OWNER {
		return apperr.Forbidden("admin cannot reset portal owner credentials")
	}
	isSelfTarget := strings.EqualFold(strings.TrimSpace(caller.UserID), strings.TrimSpace(targetUserID)) ||
		strings.EqualFold(strings.TrimSpace(caller.UserID), strings.TrimSpace(targetProfile.ID))
	if targetProfile.PortalType == access.PORTAL_ADMIN && !isSelfTarget && caller.PortalType != access.PORTAL_OWNER {
		return apperr.Forbidden("only portal owner can reset another admin's credentials")
	}
	return nil
}

// UpdateGroup 允许管理员更新群组名称、描述与指派部门主管。
func (svc *Service) UpdateGroup(
	ctx context.Context,
	caller Principal,
	groupID string,
	input UpdateGroupInput,
	clientIP string,
) (GroupRecord, error) {
	if !access.ResolvePortalCapabilities(caller.PortalType).CanManageGroups {
		return GroupRecord{}, apperr.Forbidden("only owner or admin can edit organization groups")
	}
	var updated GroupRecord
	err := db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		mgrTrimmed := strings.TrimSpace(input.ManagerID)
		if mgrTrimmed != "" && mgrTrimmed != "__clear__" {
			if err := verifyUserNotGuest(ctx, tx, mgrTrimmed); err != nil {
				return err
			}
		}
		const sqlText = `
UPDATE groups
SET name = COALESCE(NULLIF($1, ''), name),
    description = $2,
    manager_id = CASE WHEN $3 = '__clear__' THEN NULL WHEN $3 <> '' THEN $3::uuid ELSE manager_id END,
    updated_at = NOW()
WHERE id = $4::uuid`
		if _, err := tx.Exec(ctx, sqlText, strings.TrimSpace(input.Name), strings.TrimSpace(input.Description), mgrTrimmed, groupID); err != nil {
			return apperr.Conflict("group update failed or name conflict")
		}
		if err := recordAuditEvent(ctx, tx, caller.UserID, caller.DisplayName, "group.update", "group", groupID, "", clientIP, nil); err != nil {
			return err
		}
		var loadErr error
		updated, loadErr = loadGroupDetailInTx(ctx, tx, groupID)
		return loadErr
	})
	return updated, err
}
