package auth

import (
	"context"
	"encoding/json"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/db"
	"weboffice/docspace-server/internal/security"
)

// TOTPSetupResponse 返回开启 TOTP 第一步所需的扫码参数与一次性恢复码明文。
type TOTPSetupResponse struct {
	SecretBase32 string   `json:"secretBase32"`
	OtpAuthURI   string   `json:"otpAuthUri"`
	BackupCodes  []string `json:"backupCodes"`
}

// ChangePasswordInput 定义本人修改密码请求体。
type ChangePasswordInput struct {
	OldPassword string `json:"oldPassword"`
	NewPassword string `json:"newPassword"`
}

// ListMySessions 返回当前登录用户的全部未吊销且未过期活跃会话。
func (svc *Service) ListMySessions(ctx context.Context, caller Principal) ([]SessionRecord, error) {
	const sqlText = `
SELECT id::text, client_ip, user_agent, last_seen_at, expires_at, created_at
FROM auth_sessions
WHERE user_id = $1::uuid AND revoked_at IS NULL AND expires_at > NOW()
ORDER BY last_seen_at DESC`
	rows, err := svc.pool.Query(ctx, sqlText, caller.UserID)
	if err != nil {
		return nil, apperr.Internal("auth.ListMySessions query", err)
	}
	defer rows.Close()

	sessions := make([]SessionRecord, 0)
	for rows.Next() {
		var item SessionRecord
		if err := rows.Scan(&item.ID, &item.ClientIP, &item.UserAgent, &item.LastSeenAt, &item.ExpiresAt, &item.CreatedAt); err != nil {
			return nil, apperr.Internal("auth.ListMySessions scan", err)
		}
		item.IsCurrent = item.ID == caller.SessionID
		sessions = append(sessions, item)
	}
	if err := rows.Err(); err != nil {
		return nil, apperr.Internal("auth.ListMySessions rows err", err)
	}
	return sessions, nil
}

// LogoutCurrentSession 主动吊销当前会话并记录登出事件。
func (svc *Service) LogoutCurrentSession(ctx context.Context, caller Principal, clientIP string, userAgent string) error {
	if caller.SessionID == "" {
		return nil
	}
	if _, err := svc.pool.Exec(ctx,
		"UPDATE auth_sessions SET revoked_at = NOW() WHERE id = $1::uuid AND user_id = $2::uuid AND revoked_at IS NULL",
		caller.SessionID, caller.UserID,
	); err != nil {
		return apperr.Internal("auth.LogoutCurrentSession revoke", err)
	}
	if err := recordLoginEvent(ctx, svc.pool, caller.UserID, caller.Email, "auth.logout", true, clientIP, userAgent, caller.SessionID); err != nil {
		return apperr.Internal("auth.LogoutCurrentSession log event", err)
	}
	return nil
}

// RevokeMySession 单踢本人名下的指定设备会话。
func (svc *Service) RevokeMySession(ctx context.Context, caller Principal, targetSessionID string) error {
	if caller.IsAPIKeyAuth {
		return apperr.Forbidden("API keys are not allowed to manage active sessions")
	}
	cmdTag, err := svc.pool.Exec(ctx,
		"UPDATE auth_sessions SET revoked_at = NOW() WHERE id = $1::uuid AND user_id = $2::uuid AND revoked_at IS NULL",
		targetSessionID, caller.UserID,
	)
	if err != nil {
		return apperr.Internal("auth.RevokeMySession exec", err)
	}
	if cmdTag.RowsAffected() == 0 {
		return apperr.NotFound("active session not found")
	}
	return nil
}

// RevokeOtherSessions 吊销本人除当前会话外的全部其他设备活跃会话。
func (svc *Service) RevokeOtherSessions(ctx context.Context, caller Principal) (int64, error) {
	if caller.IsAPIKeyAuth {
		return 0, apperr.Forbidden("API keys are not allowed to manage active sessions")
	}
	cmdTag, err := svc.pool.Exec(ctx,
		"UPDATE auth_sessions SET revoked_at = NOW() WHERE user_id = $1::uuid AND ($2 = '' OR id <> $2::uuid) AND revoked_at IS NULL",
		caller.UserID, caller.SessionID,
	)
	if err != nil {
		return 0, apperr.Internal("auth.RevokeOtherSessions exec", err)
	}
	return cmdTag.RowsAffected(), nil
}

// RevokeAllUserSessionsByAdmin 由 Owner 或 Admin 强制递增目标用户世代号并踢下线其全部设备会话（禁止同级管理员横向踢断）。
func (svc *Service) RevokeAllUserSessionsByAdmin(ctx context.Context, caller Principal, targetUserID string, clientIP string) error {
	if caller.IsAPIKeyAuth {
		return apperr.Forbidden("API keys are not allowed to manage active sessions")
	}
	if !access.ResolvePortalCapabilities(caller.PortalType).CanManageAllUsers {
		return apperr.Forbidden("only portal owner or admin can revoke another user's sessions")
	}
	return db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		targetRow, err := queryUserByIDForAuthForUpdate(ctx, tx, targetUserID)
		if err != nil {
			return err
		}
		if err := ensureAdminCredentialResetAllowed(caller, targetUserID, targetRow.Profile); err != nil {
			return err
		}
		if err := bumpUserGenerationAndRevokeSessions(ctx, tx, targetUserID, ""); err != nil {
			return err
		}
		return recordAuditEvent(ctx, tx, caller.UserID, caller.DisplayName, "security.sessions.revoke_user", "", "", targetUserID, clientIP, nil)
	})
}

// ChangeMyPassword 校验原密码与密码策略，更新密码并递增 user_cookie_gen（顺便为当前会话刷新世代快照）。
func (svc *Service) ChangeMyPassword(ctx context.Context, caller Principal, input ChangePasswordInput, clientIP string) error {
	if caller.IsAPIKeyAuth {
		return apperr.Forbidden("API keys are not allowed to change account password")
	}
	scopeKey := "pwd_change:" + caller.UserID
	if err := svc.CheckSensitiveActionAllowed(ctx, scopeKey, clientIP); err != nil {
		return err
	}
	return db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		userRow, err := queryUserByIDForAuth(ctx, tx, caller.UserID)
		if err != nil {
			return err
		}
		if !security.IsPasswordMatch(userRow.PasswordHash, input.OldPassword) {
			if svc.RecordSensitiveActionFailure(ctx, scopeKey, clientIP) {
				return apperr.TooManyRequests("too many failed password verification attempts, retry later")
			}
			return apperr.Unauthorized("old password does not match")
		}
		if err := svc.applyNewPasswordInTx(ctx, tx, caller, input.NewPassword, clientIP); err != nil {
			return err
		}
		svc.ResetSensitiveActionFailures(scopeKey, clientIP)
		return nil
	})
}

func (svc *Service) applyNewPasswordInTx(ctx context.Context, tx pgx.Tx, caller Principal, newPassword string, clientIP string) error {
	settings, err := loadPortalSettings(ctx, tx)
	if err != nil {
		return err
	}
	if err := validatePasswordAgainstPolicy(newPassword, settings); err != nil {
		return err
	}
	newHash, err := security.HashPassword(newPassword)
	if err != nil {
		return apperr.Internal("auth.ChangeMyPassword hash", err)
	}
	if _, err := tx.Exec(ctx, "UPDATE users SET password_hash = $1, updated_at = NOW() WHERE id = $2::uuid", newHash, caller.UserID); err != nil {
		return apperr.Internal("auth.ChangeMyPassword update password", err)
	}
	if err := bumpUserGenerationAndRevokeSessions(ctx, tx, caller.UserID, caller.SessionID); err != nil {
		return err
	}
	return recordAuditEvent(ctx, tx, caller.UserID, caller.DisplayName, "security.password.change", "", "", caller.UserID, clientIP, nil)
}

func bumpUserGenerationAndRevokeSessions(ctx context.Context, tx pgx.Tx, userID string, keepSessionID string) error {
	var nextGen int64
	if err := tx.QueryRow(ctx,
		"UPDATE users SET user_cookie_gen = user_cookie_gen + 1, updated_at = NOW() WHERE id = $1::uuid RETURNING user_cookie_gen",
		userID,
	).Scan(&nextGen); err != nil {
		return apperr.Internal("auth.bumpUserGenerationAndRevokeSessions bump gen", err)
	}
	if _, err := tx.Exec(ctx,
		"UPDATE auth_sessions SET revoked_at = NOW() WHERE user_id = $1::uuid AND ($2 = '' OR id <> $2::uuid) AND revoked_at IS NULL",
		userID, keepSessionID,
	); err != nil {
		return apperr.Internal("auth.bumpUserGenerationAndRevokeSessions revoke sessions", err)
	}
	if keepSessionID != "" {
		if _, err := tx.Exec(ctx,
			"UPDATE auth_sessions SET user_gen_snapshot = $1 WHERE id = $2::uuid AND user_id = $3::uuid",
			nextGen, keepSessionID, userID,
		); err != nil {
			return apperr.Internal("auth.bumpUserGenerationAndRevokeSessions refresh kept session", err)
		}
	}
	return nil
}

// BeginTOTPSetup 为当前用户生成待激活 TOTP 暂存密钥、扫码 URI 与恢复码（重绑已启用 2FA 时需通过 BeginTOTPSetupWithAuth 核验原密码）。
func (svc *Service) BeginTOTPSetup(ctx context.Context, caller Principal) (TOTPSetupResponse, error) {
	return svc.BeginTOTPSetupWithAuth(ctx, caller, "", "")
}

// BeginTOTPSetupWithAuth 生成待激活 TOTP 暂存密钥；若当前账号已开启 TOTP（重绑两步验证器），强制校验当前登录密码并执行防爆破限流。
func (svc *Service) BeginTOTPSetupWithAuth(
	ctx context.Context,
	caller Principal,
	currentPassword string,
	clientIP string,
) (TOTPSetupResponse, error) {
	if caller.IsAPIKeyAuth {
		return TOTPSetupResponse{}, apperr.Forbidden("API keys are not allowed to configure 2FA")
	}
	userRow, err := queryUserByIDForAuth(ctx, svc.pool, caller.UserID)
	if err != nil {
		return TOTPSetupResponse{}, err
	}
	if userRow.Profile.IsTOTPEnabled {
		if err := svc.verifyPasswordForTOTPRebind(ctx, caller.UserID, userRow.PasswordHash, currentPassword, clientIP, "tfa_setup:"); err != nil {
			return TOTPSetupResponse{}, err
		}
	}
	settings, err := loadPortalSettings(ctx, svc.pool)
	if err != nil {
		return TOTPSetupResponse{}, err
	}
	accountLabel := caller.Email
	if accountLabel == "" {
		accountLabel = caller.Username
	}
	return storePendingTOTPBundle(ctx, svc.pool, settings.PortalTitle, accountLabel, caller.UserID)
}

func (svc *Service) verifyPasswordForTOTPRebind(
	ctx context.Context,
	userID string,
	passwordHash string,
	submittedPassword string,
	clientIP string,
	scopePrefix string,
) error {
	scopeKey := scopePrefix + userID
	if err := svc.CheckSensitiveActionAllowed(ctx, scopeKey, clientIP); err != nil {
		return err
	}
	if strings.TrimSpace(submittedPassword) == "" {
		return apperr.BadRequest("current password is required when rebinding an active 2FA authenticator")
	}
	if !security.IsPasswordMatch(passwordHash, submittedPassword) {
		if svc.RecordSensitiveActionFailure(ctx, scopeKey, clientIP) {
			return apperr.TooManyRequests("too many failed password verification attempts, retry later")
		}
		return apperr.Unauthorized("current password verification failed")
	}
	svc.ResetSensitiveActionFailures(scopeKey, clientIP)
	return nil
}

func storePendingTOTPBundle(
	ctx context.Context,
	querier db.Querier,
	portalTitle string,
	accountLabel string,
	userID string,
) (TOTPSetupResponse, error) {
	bundle, err := security.GenerateTOTPSetupBundle(portalTitle, accountLabel)
	if err != nil {
		return TOTPSetupResponse{}, apperr.Internal("auth.BeginTOTPSetup generate bundle", err)
	}
	hashesJSON, err := json.Marshal(bundle.BackupCodeHashes)
	if err != nil {
		return TOTPSetupResponse{}, apperr.Internal("auth.BeginTOTPSetup marshal backup hashes", err)
	}
	const updateSQL = `
UPDATE users SET totp_pending_secret = $1, totp_pending_backup_hashes = $2::jsonb, updated_at = NOW()
WHERE id = $3::uuid`
	if _, err := querier.Exec(ctx, updateSQL, bundle.SecretBase32, string(hashesJSON), userID); err != nil {
		return TOTPSetupResponse{}, apperr.Internal("auth.BeginTOTPSetup store pending secret", err)
	}
	return TOTPSetupResponse{
		SecretBase32: bundle.SecretBase32,
		OtpAuthURI:   bundle.OtpAuthURI,
		BackupCodes:  bundle.PlainBackupCodes,
	}, nil
}

// ConfirmTOTPSetup 校验动态码并原子启用/重绑 TOTP；若为重绑强制核验原密码，成功后递增世代并吊销其他设备会话。
func (svc *Service) ConfirmTOTPSetup(
	ctx context.Context,
	caller Principal,
	code string,
	clientIP string,
	passwords ...string,
) error {
	if caller.IsAPIKeyAuth {
		return apperr.Forbidden("API keys are not allowed to confirm 2FA")
	}
	scopeKey := "tfa_confirm:" + caller.UserID
	if err := svc.CheckSensitiveActionAllowed(ctx, scopeKey, clientIP); err != nil {
		return err
	}
	submittedPwd := ""
	if len(passwords) > 0 {
		submittedPwd = passwords[0]
	}
	return db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		if err := svc.confirmTOTPSetupInTx(ctx, tx, caller, code, submittedPwd, clientIP, scopeKey); err != nil {
			return err
		}
		svc.ResetSensitiveActionFailures(scopeKey, clientIP)
		return nil
	})
}

func (svc *Service) confirmTOTPSetupInTx(
	ctx context.Context,
	tx pgx.Tx,
	caller Principal,
	code string,
	submittedPwd string,
	clientIP string,
	scopeKey string,
) error {
	var isAlreadyEnabled bool
	var pwdHash string
	const checkSQL = `SELECT is_totp_enabled, password_hash FROM users WHERE id = $1::uuid AND status <> 'deleted' FOR UPDATE`
	if err := tx.QueryRow(ctx, checkSQL, caller.UserID).Scan(&isAlreadyEnabled, &pwdHash); err != nil {
		return apperr.NotFound("user not found")
	}
	if isAlreadyEnabled {
		if strings.TrimSpace(submittedPwd) == "" {
			return apperr.BadRequest("current password is required when rebinding 2FA")
		}
		if !security.IsPasswordMatch(pwdHash, submittedPwd) {
			if svc.RecordSensitiveActionFailure(ctx, scopeKey, clientIP) {
				return apperr.TooManyRequests("too many failed 2FA confirmation attempts, retry later")
			}
			return apperr.Unauthorized("current password verification failed")
		}
	}
	if err := svc.promotePendingOrVerifyTOTPInTx(ctx, tx, caller.UserID, code, time.Now().UTC()); err != nil {
		if svc.RecordSensitiveActionFailure(ctx, scopeKey, clientIP) {
			return apperr.TooManyRequests("too many failed 2FA confirmation attempts, retry later")
		}
		return err
	}
	if err := bumpUserGenerationAndRevokeSessions(ctx, tx, caller.UserID, caller.SessionID); err != nil {
		return err
	}
	return recordAuditEvent(ctx, tx, caller.UserID, caller.DisplayName, "security.tfa.enable", "", "", caller.UserID, clientIP, nil)
}

func (svc *Service) promotePendingOrVerifyTOTPInTx(ctx context.Context, tx pgx.Tx, userID string, code string, now time.Time) error {
	var pendingSecret, activeSecret string
	var pendingBackups []byte
	const loadSQL = `
SELECT totp_pending_secret, totp_pending_backup_hashes, totp_secret
FROM users WHERE id = $1::uuid AND status <> 'deleted' FOR UPDATE`
	if err := tx.QueryRow(ctx, loadSQL, userID).Scan(&pendingSecret, &pendingBackups, &activeSecret); err != nil {
		return apperr.NotFound("user not found")
	}
	if pendingSecret != "" {
		return svc.verifyAndPromotePendingSecretInTx(ctx, tx, userID, pendingSecret, pendingBackups, code, now)
	}
	if activeSecret == "" {
		return apperr.BadRequest("TOTP setup has not been initiated")
	}
	isValid, isReplay := svc.replayGuard().VerifyAndClaimTOTP(userID, activeSecret, code, now)
	if isReplay {
		return apperr.Unauthorized("TOTP code has already been used in this time window")
	}
	if !isValid {
		return apperr.BadRequest("invalid TOTP verification code")
	}
	if _, err := tx.Exec(ctx, "UPDATE users SET is_totp_enabled = TRUE, updated_at = NOW() WHERE id = $1::uuid", userID); err != nil {
		return apperr.Internal("auth.ConfirmTOTPSetup activate", err)
	}
	return nil
}

func (svc *Service) verifyAndPromotePendingSecretInTx(
	ctx context.Context,
	tx pgx.Tx,
	userID string,
	pendingSecret string,
	pendingBackups []byte,
	code string,
	now time.Time,
) error {
	isValid, isReplay := svc.replayGuard().VerifyAndClaimTOTP(userID, pendingSecret, code, now)
	if isReplay {
		return apperr.Unauthorized("TOTP code has already been used in this time window")
	}
	if !isValid {
		return apperr.BadRequest("invalid TOTP verification code")
	}
	const promoteSQL = `
UPDATE users
SET totp_secret = $1, totp_backup_hashes = $2::jsonb,
    totp_pending_secret = '', totp_pending_backup_hashes = '[]'::jsonb,
    is_totp_enabled = TRUE, updated_at = NOW()
WHERE id = $3::uuid`
	if _, err := tx.Exec(ctx, promoteSQL, pendingSecret, string(pendingBackups), userID); err != nil {
		return apperr.Internal("auth.ConfirmTOTPSetup promote pending", err)
	}
	return nil
}

// DisableTOTP 关闭本人或由管理员重置指定用户的 TOTP（严禁 API Key 或同级管理员横向关闭，企业开启强制 2FA 时禁止本人自行关闭）。
func (svc *Service) DisableTOTP(
	ctx context.Context,
	caller Principal,
	targetUserID string,
	password string,
	clientIP string,
	totpCodes ...string,
) error {
	if caller.IsAPIKeyAuth {
		return apperr.Forbidden("API keys are not allowed to disable 2FA")
	}
	effectiveTarget := strings.TrimSpace(targetUserID)
	if effectiveTarget == "" {
		effectiveTarget = caller.UserID
	}
	isSelf := strings.EqualFold(effectiveTarget, strings.TrimSpace(caller.UserID))
	if !isSelf && !access.ResolvePortalCapabilities(caller.PortalType).CanManageAllUsers {
		return apperr.Forbidden("only portal owner or admin can reset another user's 2FA")
	}
	scopeKey := "tfa_disable:" + caller.UserID
	if isSelf {
		if err := svc.CheckSensitiveActionAllowed(ctx, scopeKey, clientIP); err != nil {
			return err
		}
	}
	submittedCode := ""
	if len(totpCodes) > 0 {
		submittedCode = strings.TrimSpace(totpCodes[0])
	}
	return db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		return svc.disableTOTPInTx(ctx, tx, caller, effectiveTarget, isSelf, password, submittedCode, clientIP, scopeKey)
	})
}

func (svc *Service) disableTOTPInTx(
	ctx context.Context,
	tx pgx.Tx,
	caller Principal,
	effectiveTarget string,
	isSelf bool,
	password string,
	submittedCode string,
	clientIP string,
	scopeKey string,
) error {
	settings, err := loadPortalSettings(ctx, tx)
	if err != nil {
		return err
	}
	if isSelf && settings.TFAMode == "totp" {
		return apperr.Forbidden("门户已开启全员强制两步验证 (2FA)，无法自行关闭")
	}
	targetRow, err := queryUserByIDForAuthForUpdate(ctx, tx, effectiveTarget)
	if err != nil {
		return err
	}
	if !isSelf {
		if err := verifyAdminDisableTargetTOTPInTx(ctx, tx, caller, effectiveTarget, targetRow.Profile); err != nil {
			return err
		}
	} else {
		if err := svc.verifySelfDisableTOTPAuth(ctx, targetRow, password, submittedCode, clientIP, scopeKey); err != nil {
			return err
		}
	}
	const clearSQL = `
UPDATE users
SET totp_secret = '', is_totp_enabled = FALSE, totp_backup_hashes = '[]'::jsonb,
    totp_pending_secret = '', totp_pending_backup_hashes = '[]'::jsonb, updated_at = NOW()
WHERE id = $1::uuid`
	if _, err := tx.Exec(ctx, clearSQL, effectiveTarget); err != nil {
		return apperr.Internal("auth.DisableTOTP clear", err)
	}
	keepSess := ""
	if isSelf {
		keepSess = caller.SessionID
	}
	if err := bumpUserGenerationAndRevokeSessions(ctx, tx, effectiveTarget, keepSess); err != nil {
		return err
	}
	return recordAuditEvent(ctx, tx, caller.UserID, caller.DisplayName, "security.tfa.disable", "", "", effectiveTarget, clientIP, nil)
}

func verifyAdminDisableTargetTOTPInTx(
	ctx context.Context,
	tx pgx.Tx,
	caller Principal,
	targetUserID string,
	targetProfile UserProfile,
) error {
	callerRow, err := queryUserByIDForAuth(ctx, tx, caller.UserID)
	if err != nil || callerRow.Profile.Status != "active" {
		return apperr.Forbidden("caller account is not active")
	}
	liveCaller := caller
	if caller.PortalType != access.PORTAL_OWNER || callerRow.Profile.PortalType != access.PORTAL_OWNER {
		liveCaller.PortalType = callerRow.Profile.PortalType
	}
	if !access.ResolvePortalCapabilities(liveCaller.PortalType).CanManageAllUsers {
		return apperr.Forbidden("only portal owner or admin can reset another user's 2FA")
	}
	return ensureAdminCredentialResetAllowed(liveCaller, targetUserID, targetProfile)
}

func (svc *Service) verifySelfDisableTOTPAuth(
	ctx context.Context,
	targetRow storedUserAuthRow,
	password string,
	submittedCode string,
	clientIP string,
	scopeKey string,
) error {
	if !security.IsPasswordMatch(targetRow.PasswordHash, password) {
		if svc.RecordSensitiveActionFailure(ctx, scopeKey, clientIP) {
			return apperr.TooManyRequests("too many failed password verification attempts, retry later")
		}
		return apperr.Unauthorized("password verification failed")
	}
	if submittedCode != "" && targetRow.TOTPSecret != "" {
		isValid, isReplay := svc.replayGuard().VerifyAndClaimTOTP(targetRow.Profile.ID, targetRow.TOTPSecret, submittedCode, time.Now().UTC())
		if isReplay {
			if svc.RecordSensitiveActionFailure(ctx, scopeKey, clientIP) {
				return apperr.TooManyRequests("too many failed 2FA disable attempts, retry later")
			}
			return apperr.Unauthorized("TOTP code has already been used in this time window")
		}
		if !isValid {
			if svc.RecordSensitiveActionFailure(ctx, scopeKey, clientIP) {
				return apperr.TooManyRequests("too many failed 2FA disable attempts, retry later")
			}
			return apperr.Unauthorized("invalid TOTP verification code")
		}
	}
	svc.ResetSensitiveActionFailures(scopeKey, clientIP)
	return nil
}
