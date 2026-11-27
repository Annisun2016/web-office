package auth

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
	"weboffice/docspace-server/internal/security"
)

const WIZARD_ADVISORY_LOCK_KEY int64 = 2026112202

// WizardSetupInput 定义首次启动创建门户超级管理员（Owner）的入参。
type WizardSetupInput struct {
	Account     string `json:"account"`
	Email       string `json:"email"`
	Phone       string `json:"phone"`
	DisplayName string `json:"displayName"`
	Password    string `json:"password"`
	PortalTitle string `json:"portalTitle"`
}

// LoginInput 定义账密登录入参（支持账号名、手机号或邮箱统一登录）。
type LoginInput struct {
	Account  string `json:"account"`
	Email    string `json:"email"`
	Password string `json:"password"`
}

// TFALoginInput 定义两阶段动态口令或恢复码登录入参。
type TFALoginInput struct {
	ChallengeToken string `json:"challengeToken"`
	Code           string `json:"code"`
}

// TFAEnrollCompleteInput 定义强制 2FA 场景下登录引导扫码确认入参。
type TFAEnrollCompleteInput struct {
	TFASetupToken string `json:"tfaSetupToken"`
	Code          string `json:"code"`
}

type storedUserAuthRow struct {
	Profile          UserProfile
	PasswordHash     string
	UserCookieGen    int64
	TOTPSecret       string
	BackupCodeHashes []string
}

// SetupWizardOwner 在空门户首次启动时原子创建唯一 Owner、系统虚拟根、个人根目录并签发会话。
func (svc *Service) SetupWizardOwner(
	ctx context.Context,
	input WizardSetupInput,
	clientIP string,
	userAgent string,
) (LoginResult, error) {
	ident, err := normalizeAccountCredentials(input.Account, input.Email, input.Phone)
	if err != nil {
		return LoginResult{}, err
	}
	displayName := strings.TrimSpace(input.DisplayName)
	if displayName == "" {
		displayName = "系统管理员"
	}
	var result LoginResult
	err = db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		if _, lockErr := tx.Exec(ctx, "SELECT pg_advisory_xact_lock($1)", WIZARD_ADVISORY_LOCK_KEY); lockErr != nil {
			return apperr.Internal("auth.SetupWizardOwner lock", lockErr)
		}
		settings, loadErr := ensurePortalUninitialized(ctx, tx, input.PortalTitle)
		if loadErr != nil {
			return loadErr
		}
		if err := validatePasswordAgainstPolicy(input.Password, settings); err != nil {
			return err
		}
		profile, genErr := insertNewUserWithRoots(ctx, tx, ident, displayName, input.Password, access.PORTAL_OWNER, "", settings.DefaultUserQuotaBytes)
		if genErr != nil {
			return genErr
		}
		if err := db.EnsurePortalSystemRoots(ctx, tx, profile.ID); err != nil {
			return apperr.Internal("auth.SetupWizardOwner init system roots", err)
		}
		loginRes, sessErr := svc.createSessionAndLoginResult(ctx, tx, profile, 1, settings, clientIP, userAgent, "wizard.owner.setup")
		if sessErr != nil {
			return sessErr
		}
		result = loginRes
		return nil
	})
	return result, err
}

func ensurePortalUninitialized(ctx context.Context, tx pgx.Tx, customTitle string) (PortalSettings, error) {
	var existingOwners int
	if err := tx.QueryRow(ctx, "SELECT COUNT(*) FROM users WHERE portal_type = 'owner' AND status <> 'deleted'").Scan(&existingOwners); err != nil {
		return PortalSettings{}, apperr.Internal("auth.ensurePortalUninitialized count", err)
	}
	if existingOwners > 0 {
		return PortalSettings{}, apperr.Conflict("portal owner is already initialized")
	}
	if trimmedTitle := strings.TrimSpace(customTitle); trimmedTitle != "" {
		if _, err := tx.Exec(ctx, "UPDATE portal_settings SET portal_title = $1, updated_at = NOW() WHERE singleton_id = 1", trimmedTitle); err != nil {
			return PortalSettings{}, apperr.Internal("auth.ensurePortalUninitialized update title", err)
		}
	}
	return loadPortalSettings(ctx, tx)
}

func insertNewUserWithRoots(
	ctx context.Context,
	tx pgx.Tx,
	ident normalizedIdentity,
	displayName string,
	plainPassword string,
	userType access.PortalUserType,
	invitedBy string,
	quotaBytes int64,
) (UserProfile, error) {
	pwHash, err := security.HashPassword(plainPassword)
	if err != nil {
		return UserProfile{}, apperr.Internal("auth.insertNewUserWithRoots hash password", err)
	}
	effectiveQuota := quotaBytes
	if !access.HasPersonalStorage(userType) {
		effectiveQuota = 0
	}
	const insertSQL = `
INSERT INTO users (username, phone, email, display_name, password_hash, portal_type, status, activation_status, quota_bytes, invited_by)
VALUES ($1, $2, $3, $4, $5, $6, 'active', 'activated', $7, NULLIF($8, '')::uuid)
RETURNING id::text, created_at, updated_at`
	profile := buildInitialUserProfile(ident, displayName, userType, effectiveQuota, invitedBy)
	if err := tx.QueryRow(ctx, insertSQL, ident.Username, ident.Phone, ident.Email, displayName, pwHash, string(userType), effectiveQuota, invitedBy).Scan(
		&profile.ID, &profile.CreatedAt, &profile.UpdatedAt,
	); err != nil {
		return UserProfile{}, apperr.Conflict("该登录账号、手机号或邮箱已被占用")
	}
	if access.HasPersonalStorage(userType) {
		if err := db.EnsurePersonalRoots(ctx, tx, profile.ID); err != nil {
			return UserProfile{}, apperr.Internal("auth.insertNewUserWithRoots create personal roots", err)
		}
	}
	return profile, nil
}

func buildInitialUserProfile(
	ident normalizedIdentity,
	displayName string,
	userType access.PortalUserType,
	effectiveQuota int64,
	invitedBy string,
) UserProfile {
	return UserProfile{
		Username:         ident.Username,
		Phone:            ident.Phone,
		Email:            ident.Email,
		DisplayName:      displayName,
		PortalType:       userType,
		Status:           "active",
		ActivationStatus: "activated",
		QuotaBytes:       effectiveQuota,
		AvatarColor:      "#2563eb",
		InvitedBy:        invitedBy,
		Capabilities:     access.ResolvePortalCapabilities(userType),
	}
}

// LoginWithPassword 执行第一阶段账密登录（支持用户名/手机号/邮箱），联动防爆破封禁、IP 白名单与 TOTP 二次挑战分流。
func (svc *Service) LoginWithPassword(
	ctx context.Context,
	input LoginInput,
	clientIP string,
	userAgent string,
) (LoginResult, error) {
	identifier, err := normalizeLoginIdentifier(input.Account, input.Email)
	if err != nil {
		return LoginResult{}, err
	}
	now := time.Now().UTC()
	if isBlocked, retryAfter := svc.limiter.CheckBlocked(identifier, clientIP, now); isBlocked {
		return LoginResult{}, apperr.TooManyRequests(fmt.Sprintf("登录尝试过于频繁，请 %d 秒后再试", int(retryAfter.Seconds())+1))
	}
	settings, err := loadPortalSettings(ctx, svc.pool)
	if err != nil {
		return LoginResult{}, err
	}
	if !access.IsClientIPAllowedByCIDRs(clientIP, settings.IPWhitelistCIDRs) {
		return LoginResult{}, apperr.Forbidden("当前客户端 IP 不在系统安全白名单内")
	}
	userRow, findErr := queryUserByIdentifierForAuth(ctx, svc.pool, identifier)
	if findErr != nil || !security.IsPasswordMatch(userRow.PasswordHash, input.Password) {
		return svc.handlePasswordAuthFailure(ctx, userRow.Profile.ID, identifier, settings, clientIP, userAgent, now)
	}
	if userRow.Profile.Status != "active" {
		return LoginResult{}, apperr.Forbidden("该账号已被禁用或停用")
	}
	svc.limiter.Reset(identifier, clientIP)
	if userRow.Profile.IsTOTPEnabled {
		return svc.issueTFAChallengeResult(userRow.Profile.ID, identifier, userRow.UserCookieGen)
	}
	if settings.TFAMode == "totp" {
		return svc.issueTFAEnrollmentResult(ctx, svc.pool, userRow.Profile, settings)
	}
	return svc.finalizeSessionLogin(ctx, userRow, settings, clientIP, userAgent, "auth.login.password")
}

func (svc *Service) issueTFAEnrollmentResult(
	ctx context.Context,
	querier db.Querier,
	profile UserProfile,
	settings PortalSettings,
) (LoginResult, error) {
	acctLabel := fallbackAccountLabel(profile)
	setupBundle, err := storePendingTOTPBundle(ctx, querier, settings.PortalTitle, acctLabel, profile.ID)
	if err != nil {
		return LoginResult{}, err
	}
	var sessionGen int64 = 1
	if scanErr := querier.QueryRow(ctx, "SELECT user_cookie_gen FROM users WHERE id = $1::uuid", profile.ID).Scan(&sessionGen); scanErr != nil || sessionGen <= 0 {
		sessionGen = 1
	}
	enrollToken, err := svc.issueTFAEnrollToken(profile.ID, acctLabel, sessionGen)
	if err != nil {
		return LoginResult{}, apperr.Internal("auth.issueTFAEnrollmentResult sign token", err)
	}
	return LoginResult{
		RequiresTfaSetup: true,
		TfaSetupToken:    enrollToken,
		OtpAuthURI:       setupBundle.OtpAuthURI,
		SecretBase32:     setupBundle.SecretBase32,
		BackupCodes:      setupBundle.BackupCodes,
	}, nil
}

func (svc *Service) handlePasswordAuthFailure(
	ctx context.Context,
	userID string,
	email string,
	settings PortalSettings,
	clientIP string,
	userAgent string,
	now time.Time,
) (LoginResult, error) {
	isNowBlocked := svc.limiter.RecordFailure(
		email, clientIP,
		settings.BruteForceMaxAttempts,
		time.Duration(settings.BruteForceWindowSec)*time.Second,
		time.Duration(settings.BruteForceBlockSec)*time.Second,
		now,
	)
	if err := recordLoginEvent(ctx, svc.pool, userID, email, "auth.login.failed", false, clientIP, userAgent, ""); err != nil {
		return LoginResult{}, apperr.Internal("auth.handlePasswordAuthFailure log event", err)
	}
	if isNowBlocked {
		return LoginResult{}, apperr.TooManyRequests("登录失败次数过多，账号已暂时锁定，请稍后再试")
	}
	return LoginResult{}, apperr.Unauthorized("账号或密码错误")
}

func (svc *Service) issueTFAChallengeResult(userID string, email string, sessionGen int64) (LoginResult, error) {
	if sessionGen <= 0 {
		sessionGen = 1
	}
	challenge, err := svc.issueTFAChallengeToken(userID, email, sessionGen)
	if err != nil {
		return LoginResult{}, apperr.Internal("auth.issueTFAChallengeResult sign token", err)
	}
	return LoginResult{
		ShouldRequireTFA:  true,
		TFAChallengeToken: challenge,
	}, nil
}

// VerifyTFALogin 执行第二阶段 TOTP 动态码或一次性恢复码校验，核验挑战世代与单次 JTI 后签发正式会话。
func (svc *Service) VerifyTFALogin(
	ctx context.Context,
	input TFALoginInput,
	clientIP string,
	userAgent string,
) (LoginResult, error) {
	claims, err := svc.parseTFAChallengeToken(strings.TrimSpace(input.ChallengeToken))
	if err != nil {
		return LoginResult{}, err
	}
	now := time.Now().UTC()
	if svc.replayGuard().IsJTIConsumedOrRevoked(claims.JTI, now) {
		return LoginResult{}, apperr.Unauthorized("2FA challenge token has already been used or invalidated")
	}
	if err := svc.checkTFAChallengeRateAllowed(claims, clientIP, now); err != nil {
		return LoginResult{}, err
	}
	settings, err := loadPortalSettings(ctx, svc.pool)
	if err != nil {
		return LoginResult{}, err
	}
	if !access.IsClientIPAllowedByCIDRs(clientIP, settings.IPWhitelistCIDRs) {
		return LoginResult{}, apperr.Forbidden("当前客户端 IP 不在系统安全白名单内")
	}
	var result LoginResult
	err = db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		loginRes, txErr := svc.verifyTFAChallengeInTx(ctx, tx, claims, input.Code, settings, clientIP, userAgent, now)
		if txErr != nil {
			return txErr
		}
		result = loginRes
		return nil
	})
	return result, err
}

// CompleteTFAEnrollmentLogin 校验强制 2FA 登录引导短效令牌与首个 6 位动态码，确认绑定后直接签发正式会话。
func (svc *Service) CompleteTFAEnrollmentLogin(
	ctx context.Context,
	input TFAEnrollCompleteInput,
	clientIP string,
	userAgent string,
) (LoginResult, error) {
	claims, err := svc.parseTFAEnrollToken(strings.TrimSpace(input.TFASetupToken))
	if err != nil {
		return LoginResult{}, err
	}
	now := time.Now().UTC()
	if svc.replayGuard().IsJTIConsumedOrRevoked(claims.JTI, now) {
		return LoginResult{}, apperr.Unauthorized("2FA enrollment token has already been used or invalidated")
	}
	if err := svc.checkTFAChallengeRateAllowed(claims, clientIP, now); err != nil {
		return LoginResult{}, err
	}
	settings, err := loadPortalSettings(ctx, svc.pool)
	if err != nil {
		return LoginResult{}, err
	}
	if !access.IsClientIPAllowedByCIDRs(clientIP, settings.IPWhitelistCIDRs) {
		return LoginResult{}, apperr.Forbidden("当前客户端 IP 不在系统安全白名单内")
	}
	var result LoginResult
	err = db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		res, txErr := svc.completeTFAEnrollInTx(ctx, tx, claims, input.Code, settings, clientIP, userAgent, now)
		if txErr != nil {
			return txErr
		}
		result = res
		return nil
	})
	return result, err
}

func (svc *Service) checkTFAChallengeRateAllowed(claims tfaChallengeClaims, clientIP string, now time.Time) error {
	userKey := "tfa_user:" + claims.Subject
	if isAllowed, _ := svc.limiter.CheckAllowed(claims.Email, clientIP, now); !isAllowed {
		return apperr.TooManyRequests("too many failed 2FA attempts, retry later")
	}
	if isAllowed, _ := svc.limiter.CheckAllowed(userKey, clientIP, now); !isAllowed {
		return apperr.TooManyRequests("too many failed 2FA attempts, retry later")
	}
	if isAllowed, _ := svc.limiter.CheckAllowed(userKey+"|global", "global", now); !isAllowed {
		return apperr.TooManyRequests("too many failed 2FA attempts, retry later")
	}
	return nil
}

func (svc *Service) recordTFAChallengeFailure(
	claims tfaChallengeClaims,
	settings PortalSettings,
	clientIP string,
	now time.Time,
) (bool, bool) {
	windowDur := time.Duration(settings.BruteForceWindowSec) * time.Second
	blockDur := time.Duration(settings.BruteForceBlockSec) * time.Second
	maxAtt := settings.BruteForceMaxAttempts
	if maxAtt < 2 {
		maxAtt = DEFAULT_BF_MAX_ATTEMPTS
	}
	userKey := "tfa_user:" + claims.Subject
	b1 := svc.limiter.RecordFailure(claims.Email, clientIP, maxAtt, windowDur, blockDur, now)
	b2 := svc.limiter.RecordFailure(userKey, clientIP, maxAtt, windowDur, blockDur, now)
	b3 := svc.limiter.RecordFailure(userKey+"|global", "global", maxAtt*2, windowDur, blockDur, now)
	jtiRevoked := svc.replayGuard().RecordJTIFailure(claims.JTI, extractClaimExpiry(claims, now), now)
	return jtiRevoked, (b1 || b2 || b3)
}

func (svc *Service) resetTFAChallengeFailures(claims tfaChallengeClaims, clientIP string) {
	svc.limiter.Reset(claims.Email, clientIP)
	svc.limiter.Reset("tfa_user:"+claims.Subject, clientIP)
}

func extractClaimExpiry(claims tfaChallengeClaims, now time.Time) time.Time {
	if claims.ExpiresAt != nil {
		return claims.ExpiresAt.Time
	}
	return now.Add(TFA_CHALLENGE_TTL)
}

func (svc *Service) completeTFAEnrollInTx(
	ctx context.Context,
	tx pgx.Tx,
	claims tfaChallengeClaims,
	code string,
	settings PortalSettings,
	clientIP string,
	userAgent string,
	now time.Time,
) (LoginResult, error) {
	userRow, err := queryUserByIDForAuthForUpdate(ctx, tx, claims.Subject)
	if err != nil {
		return LoginResult{}, err
	}
	if svc.replayGuard().IsJTIConsumedOrRevoked(claims.JTI, now) {
		return LoginResult{}, apperr.Unauthorized("2FA enrollment token has already been used or invalidated")
	}
	if userRow.Profile.Status != "active" {
		return LoginResult{}, apperr.Forbidden("account is inactive")
	}
	if claims.SessionGen != userRow.UserCookieGen {
		return LoginResult{}, apperr.Unauthorized("2FA enrollment invalidated by session generation change")
	}
	if err := svc.promotePendingOrVerifyTOTPInTx(ctx, tx, userRow.Profile.ID, code, now); err != nil {
		jtiRevoked, isBlocked := svc.recordTFAChallengeFailure(claims, settings, clientIP, now)
		if jtiRevoked {
			return LoginResult{}, apperr.Unauthorized("too many failed 2FA attempts, enrollment token invalidated")
		}
		if isBlocked {
			return LoginResult{}, apperr.TooManyRequests("too many failed 2FA enrollment attempts, retry later")
		}
		return LoginResult{}, err
	}
	if !svc.replayGuard().ConsumeJTIAtomically(claims.JTI, extractClaimExpiry(claims, now), now) {
		return LoginResult{}, apperr.Unauthorized("2FA enrollment token has already been used")
	}
	svc.resetTFAChallengeFailures(claims, clientIP)
	userRow.Profile.IsTOTPEnabled = true
	if err := recordAuditEvent(ctx, tx, userRow.Profile.ID, userRow.Profile.DisplayName, "security.tfa.enable", "", "", userRow.Profile.ID, clientIP, nil); err != nil {
		return LoginResult{}, err
	}
	return svc.createSessionAndLoginResult(ctx, tx, userRow.Profile, userRow.UserCookieGen, settings, clientIP, userAgent, "auth.login.tfa_enroll")
}

func (svc *Service) verifyTFAChallengeInTx(
	ctx context.Context,
	tx pgx.Tx,
	claims tfaChallengeClaims,
	submittedCode string,
	settings PortalSettings,
	clientIP string,
	userAgent string,
	now time.Time,
) (LoginResult, error) {
	userRow, loadErr := queryUserByIDForAuthForUpdate(ctx, tx, claims.Subject)
	if loadErr != nil {
		return LoginResult{}, loadErr
	}
	if svc.replayGuard().IsJTIConsumedOrRevoked(claims.JTI, now) {
		return LoginResult{}, apperr.Unauthorized("2FA challenge token has already been used or invalidated")
	}
	if userRow.Profile.Status != "active" || !userRow.Profile.IsTOTPEnabled {
		return LoginResult{}, apperr.Forbidden("2FA verification unavailable for this account")
	}
	if claims.SessionGen != userRow.UserCookieGen {
		return LoginResult{}, apperr.Unauthorized("2FA challenge invalidated by session generation change")
	}
	isPassed, isReplay, consumeErr := svc.verifyAndConsumeSecondFactor(ctx, tx, userRow, submittedCode, now)
	if consumeErr != nil {
		return LoginResult{}, consumeErr
	}
	if !isPassed {
		return svc.buildTFAChallengeFailureResult(claims, settings, clientIP, now, isReplay)
	}
	if !svc.replayGuard().ConsumeJTIAtomically(claims.JTI, extractClaimExpiry(claims, now), now) {
		return LoginResult{}, apperr.Unauthorized("2FA challenge token has already been used")
	}
	svc.resetTFAChallengeFailures(claims, clientIP)
	return svc.createSessionAndLoginResult(ctx, tx, userRow.Profile, userRow.UserCookieGen, settings, clientIP, userAgent, "auth.login.tfa")
}

func (svc *Service) buildTFAChallengeFailureResult(
	claims tfaChallengeClaims,
	settings PortalSettings,
	clientIP string,
	now time.Time,
	isReplay bool,
) (LoginResult, error) {
	jtiRevoked, isBlocked := svc.recordTFAChallengeFailure(claims, settings, clientIP, now)
	if jtiRevoked {
		return LoginResult{}, apperr.Unauthorized("too many failed 2FA attempts, challenge token invalidated")
	}
	if isBlocked {
		return LoginResult{}, apperr.TooManyRequests("too many failed 2FA attempts, retry later")
	}
	if isReplay {
		return LoginResult{}, apperr.Unauthorized("TOTP code has already been used in this time window")
	}
	return LoginResult{}, apperr.Unauthorized("invalid 2FA code or backup recovery code")
}

func (svc *Service) verifyAndConsumeSecondFactor(
	ctx context.Context,
	tx pgx.Tx,
	userRow storedUserAuthRow,
	submittedCode string,
	now time.Time,
) (bool, bool, error) {
	isValidTOTP, isReplay := svc.replayGuard().VerifyAndClaimTOTP(userRow.Profile.ID, userRow.TOTPSecret, submittedCode, now)
	if isReplay {
		return false, true, nil
	}
	if isValidTOTP {
		return true, false, nil
	}
	remainingHashes, isConsumed := security.ConsumeBackupCode(userRow.BackupCodeHashes, submittedCode)
	if !isConsumed {
		return false, false, nil
	}
	hashesJSON, err := json.Marshal(remainingHashes)
	if err != nil {
		return false, false, apperr.Internal("auth.verifyAndConsumeSecondFactor marshal backup hashes", err)
	}
	if _, err := tx.Exec(ctx,
		"UPDATE users SET totp_backup_hashes = $1::jsonb, updated_at = NOW() WHERE id = $2::uuid",
		string(hashesJSON), userRow.Profile.ID,
	); err != nil {
		return false, false, apperr.Internal("auth.verifyAndConsumeSecondFactor update backup hashes", err)
	}
	return true, false, nil
}

func (svc *Service) finalizeSessionLogin(
	ctx context.Context,
	userRow storedUserAuthRow,
	settings PortalSettings,
	clientIP string,
	userAgent string,
	eventAction string,
) (LoginResult, error) {
	var result LoginResult
	err := db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		res, sessErr := svc.createSessionAndLoginResult(ctx, tx, userRow.Profile, userRow.UserCookieGen, settings, clientIP, userAgent, eventAction)
		if sessErr != nil {
			return sessErr
		}
		result = res
		return nil
	})
	return result, err
}

// LoginViaTrustedSSO 为通过已启用企业 SSO 身份源校验的已验证邮箱签发正式门户会话（严禁裸用户名接管账号）。
func (svc *Service) LoginViaTrustedSSO(ctx context.Context, account string, clientIP string, userAgent string) (LoginResult, error) {
	cleanEmail, emailErr := validateVerifiedSSOEmail(account)
	if emailErr != nil {
		return LoginResult{}, emailErr
	}
	settings, err := loadPortalSettings(ctx, svc.pool)
	if err != nil {
		return LoginResult{}, err
	}
	if !access.IsClientIPAllowedByCIDRs(clientIP, settings.IPWhitelistCIDRs) {
		return LoginResult{}, apperr.Forbidden("当前客户端 IP 不在系统安全白名单内")
	}
	userRow, err := queryUserByVerifiedEmailForSSO(ctx, svc.pool, cleanEmail)
	if err != nil {
		if _, jitErr := svc.EnsureJITSSOUser(ctx, cleanEmail, clientIP); jitErr != nil {
			return LoginResult{}, jitErr
		}
		userRow, err = queryUserByVerifiedEmailForSSO(ctx, svc.pool, cleanEmail)
		if err != nil {
			return LoginResult{}, apperr.Unauthorized("未找到绑定该企业邮箱的激活成员账号")
		}
	}
	if userRow.Profile.Status != "active" {
		return LoginResult{}, apperr.Forbidden("该账号已被停用，无法通过 SSO 登录")
	}
	if userRow.Profile.IsTOTPEnabled {
		return svc.issueTFAChallengeResult(userRow.Profile.ID, cleanEmail, userRow.UserCookieGen)
	}
	if settings.TFAMode == "totp" {
		return svc.issueTFAEnrollmentResult(ctx, svc.pool, userRow.Profile, settings)
	}
	return svc.finalizeSessionLogin(ctx, userRow, settings, clientIP, userAgent, "auth.login.sso")
}

// EnsureJITSSOUser 在企业 SSO 身份源核验通过后，仅基于有效已验证邮箱校验授信域名并幂等开通普通成员账号。
func (svc *Service) EnsureJITSSOUser(ctx context.Context, rawAccount string, clientIP string) (UserProfile, error) {
	cleanEmail, emailErr := validateVerifiedSSOEmail(rawAccount)
	if emailErr != nil {
		return UserProfile{}, emailErr
	}
	if existingRow, findErr := queryUserByVerifiedEmailForSSO(ctx, svc.pool, cleanEmail); findErr == nil {
		if existingRow.Profile.Status != "active" {
			return UserProfile{}, apperr.Forbidden("SSO target account is disabled or terminated")
		}
		return existingRow.Profile, nil
	}
	defaultQuota, err := svc.verifySSOJITDomainPolicy(ctx, cleanEmail)
	if err != nil {
		return UserProfile{}, err
	}
	return svc.provisionNewJITSSOUser(ctx, cleanEmail, defaultQuota, clientIP)
}

func validateVerifiedSSOEmail(rawAccount string) (string, error) {
	cleanEmail := strings.ToLower(strings.TrimSpace(rawAccount))
	atIdx := strings.Index(cleanEmail, "@")
	if cleanEmail == "" || atIdx <= 0 || atIdx != strings.LastIndex(cleanEmail, "@") || atIdx == len(cleanEmail)-1 || strings.ContainsAny(cleanEmail, " \t\r\n") {
		return "", apperr.Unauthorized("SSO authentication requires a verified email address and rejects bare usernames")
	}
	domainPart := cleanEmail[atIdx+1:]
	if !strings.Contains(domainPart, ".") && !strings.HasSuffix(domainPart, ".local") && len(domainPart) < 2 {
		return "", apperr.Unauthorized("invalid SSO email domain")
	}
	return cleanEmail, nil
}

func queryUserByVerifiedEmailForSSO(ctx context.Context, querier db.Querier, cleanEmail string) (storedUserAuthRow, error) {
	const sqlText = `
SELECT id::text, username, phone, email, display_name, password_hash, portal_type, status, activation_status,
       quota_bytes, avatar_color, avatar_data_url, user_cookie_gen, totp_secret, is_totp_enabled, totp_backup_hashes,
       COALESCE(invited_by::text, ''), created_at, updated_at
FROM users
WHERE status <> 'deleted' AND email <> '' AND LOWER(email) = LOWER($1)
ORDER BY created_at ASC
LIMIT 1`
	return scanStoredUserAuthRow(querier.QueryRow(ctx, sqlText, cleanEmail))
}

func (svc *Service) verifySSOJITDomainPolicy(ctx context.Context, cleanAcct string) (int64, error) {
	var trustedDomains []string
	var defaultQuota int64
	const sqlText = `
SELECT COALESCE(trusted_mail_domains, ARRAY[]::TEXT[]), default_user_quota_bytes
FROM portal_settings WHERE singleton_id = 1`
	if err := svc.pool.QueryRow(ctx, sqlText).Scan(&trustedDomains, &defaultQuota); err != nil {
		return 0, apperr.Internal("auth.verifySSOJITDomainPolicy query", err)
	}
	activeDomains := filterNonEmptyStrings(trustedDomains)
	if len(activeDomains) == 0 {
		return defaultQuota, nil
	}
	atIdx := strings.LastIndex(cleanAcct, "@")
	if atIdx <= 0 || atIdx == len(cleanAcct)-1 {
		return 0, apperr.Forbidden("SSO JIT provisioning requires an email matching trusted domains")
	}
	emailDomain := strings.ToLower(strings.TrimSpace(cleanAcct[atIdx+1:]))
	for _, allowed := range activeDomains {
		cleanAllowed := strings.TrimPrefix(strings.ToLower(strings.TrimSpace(allowed)), "@")
		if cleanAllowed == emailDomain {
			return defaultQuota, nil
		}
	}
	return 0, apperr.Forbidden("SSO email domain is not allowed by portal trusted domains policy")
}

func filterNonEmptyStrings(items []string) []string {
	out := make([]string, 0, len(items))
	for _, item := range items {
		if trimmed := strings.TrimSpace(item); trimmed != "" {
			out = append(out, trimmed)
		}
	}
	return out
}

func (svc *Service) provisionNewJITSSOUser(
	ctx context.Context,
	cleanAcct string,
	defaultQuota int64,
	clientIP string,
) (UserProfile, error) {
	ident, displayName, err := buildJITIdentityFromAccount(cleanAcct)
	if err != nil {
		return UserProfile{}, err
	}
	randHex, err := randomHexString(20)
	if err != nil {
		return UserProfile{}, apperr.Internal("auth.provisionNewJITSSOUser random secret", err)
	}
	randomPassword := "SsoJit#" + randHex + "9A"
	var created UserProfile
	txErr := db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		profile, insErr := insertNewUserWithRoots(ctx, tx, ident, displayName, randomPassword, access.PORTAL_USER, "", defaultQuota)
		if insErr != nil {
			return insErr
		}
		if audErr := recordAuditEvent(ctx, tx, profile.ID, profile.DisplayName, "auth.sso.jit_provision", "user", profile.ID, profile.ID, clientIP, nil); audErr != nil {
			return audErr
		}
		created = profile
		return nil
	})
	if txErr != nil {
		if existingRow, retryErr := queryUserByVerifiedEmailForSSO(ctx, svc.pool, cleanAcct); retryErr == nil {
			return existingRow.Profile, nil
		}
		return UserProfile{}, txErr
	}
	return created, nil
}

func buildJITIdentityFromAccount(cleanAcct string) (normalizedIdentity, string, error) {
	if strings.Contains(cleanAcct, "@") {
		ident, err := normalizeAccountCredentials("", cleanAcct, "")
		if err != nil {
			return normalizedIdentity{}, "", err
		}
		prefix := strings.Split(cleanAcct, "@")[0]
		if strings.TrimSpace(prefix) == "" {
			prefix = "SSO User"
		}
		return ident, prefix, nil
	}
	ident, err := normalizeAccountCredentials(cleanAcct, "", "")
	if err != nil {
		return normalizedIdentity{}, "", err
	}
	return ident, cleanAcct, nil
}

func (svc *Service) createSessionAndLoginResult(
	ctx context.Context,
	tx pgx.Tx,
	profile UserProfile,
	userGen int64,
	settings PortalSettings,
	clientIP string,
	userAgent string,
	eventAction string,
) (LoginResult, error) {
	nonceHex, err := randomHexString(16)
	if err != nil {
		return LoginResult{}, apperr.Internal("auth.createSessionAndLoginResult nonce", err)
	}
	expiresAt := time.Now().UTC().Add(time.Duration(settings.SessionTTLHours) * time.Hour)
	placeholderHash := sha256Hex("pending:" + nonceHex)

	var sessionID string
	const insertSessSQL = `
INSERT INTO auth_sessions (user_id, token_sha256, tenant_gen_snapshot, user_gen_snapshot, client_ip, user_agent, expires_at)
VALUES ($1::uuid, $2, $3, $4, $5, $6, $7)
RETURNING id::text`
	if err := tx.QueryRow(ctx, insertSessSQL,
		profile.ID, placeholderHash, settings.TenantCookieGen, userGen, clientIP, userAgent, expiresAt,
	).Scan(&sessionID); err != nil {
		return LoginResult{}, apperr.Internal("auth.createSessionAndLoginResult insert session", err)
	}
	accessToken, err := svc.issueSessionJWT(profile.ID, sessionID, settings.TenantCookieGen, userGen, expiresAt)
	if err != nil {
		return LoginResult{}, apperr.Internal("auth.createSessionAndLoginResult sign jwt", err)
	}
	if _, err := tx.Exec(ctx, "UPDATE auth_sessions SET token_sha256 = $1 WHERE id = $2::uuid", sha256Hex(accessToken), sessionID); err != nil {
		return LoginResult{}, apperr.Internal("auth.createSessionAndLoginResult bind token hash", err)
	}
	if err := recordLoginEvent(ctx, tx, profile.ID, fallbackAccountLabel(profile), eventAction, true, clientIP, userAgent, sessionID); err != nil {
		return LoginResult{}, apperr.Internal("auth.createSessionAndLoginResult log event", err)
	}
	userCopy := profile
	return LoginResult{
		AccessToken: accessToken,
		SessionID:   sessionID,
		ExpiresAt:   &expiresAt,
		User:        &userCopy,
	}, nil
}

func fallbackAccountLabel(profile UserProfile) string {
	if profile.Username != "" {
		return profile.Username
	}
	if profile.Email != "" {
		return profile.Email
	}
	return profile.Phone
}

// AuthenticateToken 统一校验 sk- API Key 或三级世代号会话 JWT，返回当前请求主体。
func (svc *Service) AuthenticateToken(ctx context.Context, rawToken string, clientIP string) (Principal, error) {
	trimmed := strings.TrimSpace(rawToken)
	if trimmed == "" {
		return Principal{}, apperr.Unauthorized("missing authentication credentials")
	}
	if strings.HasPrefix(trimmed, API_KEY_PREFIX) {
		return svc.AuthenticateAPIKey(ctx, trimmed, clientIP)
	}
	claims, err := svc.parseSessionJWT(trimmed)
	if err != nil {
		return Principal{}, err
	}
	return svc.verifyActiveSessionState(ctx, claims, trimmed, clientIP)
}

func (svc *Service) verifyActiveSessionState(
	ctx context.Context,
	claims sessionJWTClaims,
	rawToken string,
	clientIP string,
) (Principal, error) {
	const checkSQL = `
SELECT u.id::text, u.username, u.email, u.display_name, u.portal_type, u.status, u.user_cookie_gen,
       s.tenant_gen_snapshot, s.user_gen_snapshot, s.token_sha256,
       ps.tenant_cookie_gen, ps.ip_whitelist_cidrs
FROM auth_sessions s
JOIN users u ON u.id = s.user_id
JOIN portal_settings ps ON ps.singleton_id = 1
WHERE s.id = $1::uuid AND s.user_id = $2::uuid
  AND s.revoked_at IS NULL AND s.expires_at > NOW()`
	var principal Principal
	var portalTypeStr, userStatus, storedTokenHash string
	var currentUserGen, sessTenantGen, sessUserGen, currentTenantGen int64
	var portalCIDRs []string

	err := svc.pool.QueryRow(ctx, checkSQL, claims.SessionID, claims.Subject).Scan(
		&principal.UserID, &principal.Username, &principal.Email, &principal.DisplayName, &portalTypeStr,
		&userStatus, &currentUserGen, &sessTenantGen, &sessUserGen, &storedTokenHash,
		&currentTenantGen, &portalCIDRs,
	)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return Principal{}, apperr.Unauthorized("session expired or revoked")
		}
		return Principal{}, apperr.Internal("auth.verifyActiveSessionState query", err)
	}
	if userStatus != "active" || storedTokenHash != sha256Hex(rawToken) {
		return Principal{}, apperr.Unauthorized("account inactive or session token mismatch")
	}
	if sessTenantGen != currentTenantGen || sessUserGen != currentUserGen || claims.TenantGen > currentTenantGen || claims.UserGen > currentUserGen {
		return Principal{}, apperr.Unauthorized("session invalidated by security generation bump")
	}
	if !access.IsClientIPAllowedByCIDRs(clientIP, portalCIDRs) {
		return Principal{}, apperr.Forbidden("client IP is blocked by portal IP whitelist")
	}
	if _, err := svc.pool.Exec(ctx, "UPDATE auth_sessions SET last_seen_at = NOW() WHERE id = $1::uuid", claims.SessionID); err != nil {
		return Principal{}, apperr.Internal("auth.verifyActiveSessionState touch session", err)
	}
	principal.PortalType = access.PortalUserType(portalTypeStr)
	principal.SessionID = claims.SessionID
	return principal, nil
}

func queryUserByIdentifierForAuth(ctx context.Context, querier db.Querier, identifier string) (storedUserAuthRow, error) {
	const sqlText = `
SELECT id::text, username, phone, email, display_name, password_hash, portal_type, status, activation_status,
       quota_bytes, avatar_color, avatar_data_url, user_cookie_gen, totp_secret, is_totp_enabled, totp_backup_hashes,
       COALESCE(invited_by::text, ''), created_at, updated_at
FROM users
WHERE status <> 'deleted'
  AND (
      (username <> '' AND LOWER(username) = LOWER($1))
      OR (email <> '' AND LOWER(email) = LOWER($1))
      OR (phone <> '' AND phone = $1)
  )
ORDER BY created_at ASC
LIMIT 1`
	return scanStoredUserAuthRow(querier.QueryRow(ctx, sqlText, identifier))
}

func queryUserByIDForAuth(ctx context.Context, querier db.Querier, userID string) (storedUserAuthRow, error) {
	const sqlText = `
SELECT id::text, username, phone, email, display_name, password_hash, portal_type, status, activation_status,
       quota_bytes, avatar_color, avatar_data_url, user_cookie_gen, totp_secret, is_totp_enabled, totp_backup_hashes,
       COALESCE(invited_by::text, ''), created_at, updated_at
FROM users WHERE id = $1::uuid AND status <> 'deleted'`
	return scanStoredUserAuthRow(querier.QueryRow(ctx, sqlText, userID))
}

func queryUserByIDForAuthForUpdate(ctx context.Context, querier db.Querier, userID string) (storedUserAuthRow, error) {
	const sqlText = `
SELECT id::text, username, phone, email, display_name, password_hash, portal_type, status, activation_status,
       quota_bytes, avatar_color, avatar_data_url, user_cookie_gen, totp_secret, is_totp_enabled, totp_backup_hashes,
       COALESCE(invited_by::text, ''), created_at, updated_at
FROM users WHERE id = $1::uuid AND status <> 'deleted'
FOR UPDATE`
	return scanStoredUserAuthRow(querier.QueryRow(ctx, sqlText, userID))
}

func scanStoredUserAuthRow(row pgx.Row) (storedUserAuthRow, error) {
	var out storedUserAuthRow
	var portalTypeStr string
	var backupRaw []byte
	err := row.Scan(
		&out.Profile.ID, &out.Profile.Username, &out.Profile.Phone, &out.Profile.Email,
		&out.Profile.DisplayName, &out.PasswordHash, &portalTypeStr, &out.Profile.Status,
		&out.Profile.ActivationStatus, &out.Profile.QuotaBytes, &out.Profile.AvatarColor, &out.Profile.AvatarDataURL,
		&out.UserCookieGen, &out.TOTPSecret, &out.Profile.IsTOTPEnabled, &backupRaw,
		&out.Profile.InvitedBy, &out.Profile.CreatedAt, &out.Profile.UpdatedAt,
	)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return storedUserAuthRow{}, apperr.NotFound("user not found")
		}
		return storedUserAuthRow{}, apperr.Internal("auth.scanStoredUserAuthRow scan", err)
	}
	if len(backupRaw) > 0 {
		if unmarshalErr := json.Unmarshal(backupRaw, &out.BackupCodeHashes); unmarshalErr != nil {
			return storedUserAuthRow{}, apperr.Internal("auth.scanStoredUserAuthRow parse backup hashes", unmarshalErr)
		}
	}
	out.Profile.PortalType = access.PortalUserType(portalTypeStr)
	out.Profile.Capabilities = access.ResolvePortalCapabilities(out.Profile.PortalType)
	return out, nil
}
