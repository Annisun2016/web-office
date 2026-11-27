package auth

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/db"
)

const MAX_PORTAL_LOGO_URL_LEN = 320 * 1024

// IsValidStorageQuotaBytes 判定配额字节数是否合法（仅允许 -2 表示不限额或 >= 0）。
func IsValidStorageQuotaBytes(quotaBytes int64) bool {
	return quotaBytes == -2 || quotaBytes >= 0
}

// ValidateAndNormalizePortalLogoURL 严格校验门户 Logo 地址（仅允许空串、站内 /...、https:// 或白名单栅格位图 base64 Data URL）。
func ValidateAndNormalizePortalLogoURL(rawLogo string) (string, error) {
	trimmed := strings.TrimSpace(rawLogo)
	if trimmed == "" {
		return "", nil
	}
	if len(trimmed) > MAX_PORTAL_LOGO_URL_LEN {
		return "", apperr.BadRequest("logo image is too large")
	}
	if containsASCIIControlChar(trimmed) {
		return "", apperr.BadRequest("logoUrl must not contain control characters")
	}
	if strings.HasPrefix(trimmed, "/") {
		if strings.HasPrefix(trimmed, "//") || strings.Contains(trimmed, "\\") {
			return "", apperr.BadRequest("logoUrl relative path must not start with '//' or contain backslashes")
		}
		return trimmed, nil
	}
	lower := strings.ToLower(trimmed)
	if strings.HasPrefix(lower, "https://") {
		parsedURL, err := url.Parse(trimmed)
		if err != nil || !strings.EqualFold(parsedURL.Scheme, "https") || parsedURL.Hostname() == "" || parsedURL.User != nil || strings.ContainsAny(trimmed, " \t") {
			return "", apperr.BadRequest("invalid https logoUrl")
		}
		return trimmed, nil
	}
	if isValidSafeBitmapDataURL(trimmed, lower) {
		return trimmed, nil
	}
	return "", apperr.BadRequest("logoUrl must be empty, an internal /path, https:// URL, or base64 data:image/(png|jpeg|webp|gif)")
}

func isValidSafeBitmapDataURL(trimmed string, lower string) bool {
	allowedPrefixes := []string{
		"data:image/png;base64,",
		"data:image/jpeg;base64,",
		"data:image/webp;base64,",
		"data:image/gif;base64,",
	}
	for _, prefix := range allowedPrefixes {
		if strings.HasPrefix(lower, prefix) {
			b64Part := strings.TrimSpace(trimmed[len(prefix):])
			if b64Part == "" || strings.ContainsAny(b64Part, " \t\r\n<>\"'") {
				return false
			}
			decoded, err := base64.StdEncoding.DecodeString(b64Part)
			return err == nil && len(decoded) > 0
		}
	}
	return false
}

// ValidatePortalTimezoneName 使用标准库 time.LoadLocation 严格核验 IANA 时区标识符并阻断路径穿越。
func ValidatePortalTimezoneName(rawTimezone string) (string, error) {
	trimmed := strings.TrimSpace(rawTimezone)
	if trimmed == "" || len(trimmed) > 128 || containsASCIIControlChar(trimmed) {
		return "", apperr.BadRequest("timezoneName is required and must be valid")
	}
	if strings.HasPrefix(trimmed, "/") || strings.HasPrefix(trimmed, ".") || strings.Contains(trimmed, "..") || strings.Contains(trimmed, "\\") {
		return "", apperr.BadRequest("invalid timezoneName format")
	}
	if _, err := time.LoadLocation(trimmed); err != nil {
		return "", apperr.BadRequest("invalid IANA timezoneName: " + trimmed)
	}
	return trimmed, nil
}

func containsASCIIControlChar(val string) bool {
	for i := 0; i < len(val); i++ {
		if val[i] < 0x20 || val[i] == 0x7f {
			return true
		}
	}
	return false
}

// PortalSettingsPatch 描述管理员更新门户安全与配额策略的请求载荷。
type PortalSettingsPatch struct {
	PortalTitle               *string   `json:"portalTitle,omitempty"`
	BrandName                 *string   `json:"brandName,omitempty"`
	LogoURL                   *string   `json:"logoUrl,omitempty"`
	DefaultLocale             *string   `json:"defaultLocale,omitempty"`
	TimezoneName              *string   `json:"timezoneName,omitempty"`
	TenantQuotaBytes          *int64    `json:"tenantQuotaBytes,omitempty"`
	DefaultRoomQuotaBytes     *int64    `json:"defaultRoomQuotaBytes,omitempty"`
	DefaultUserQuotaBytes     *int64    `json:"defaultUserQuotaBytes,omitempty"`
	MaxPaidSeats              *int      `json:"maxPaidSeats,omitempty"`
	IsExternalShareAllowed    *bool     `json:"allowExternalShare,omitempty"`
	IsMemberInvitationAllowed *bool     `json:"allowMemberInvitations,omitempty"`
	IsDevToolsLimitedToAdmins *bool     `json:"limitDevtoolsToAdmins,omitempty"`
	TFAMode                   *string   `json:"tfaMode,omitempty"`
	ForceTFA                  *bool     `json:"forceTfa,omitempty"`
	PasswordMinLen            *int      `json:"passwordMinLen,omitempty"`
	ShouldRequireUpper        *bool     `json:"passwordRequireUpper,omitempty"`
	ShouldRequireDigit        *bool     `json:"passwordRequireDigit,omitempty"`
	ShouldRequireSymbol       *bool     `json:"passwordRequireSymbol,omitempty"`
	BruteForceMaxAttempts     *int      `json:"bruteForceMaxAttempts,omitempty"`
	BruteForceWindowSec       *int      `json:"bruteForceWindowSec,omitempty"`
	BruteForceBlockSec        *int      `json:"bruteForceBlockSec,omitempty"`
	SessionTTLHours           *int      `json:"sessionTtlHours,omitempty"`
	CSPAllowedOrigins         *[]string `json:"cspAllowedOrigins,omitempty"`
	IPWhitelistCIDRs          *[]string `json:"ipWhitelistCidrs,omitempty"`
}

// BootstrapPublicView 扩展门户公开启动契约，附带 CSP 嵌入白名单列表。
type BootstrapPublicView struct {
	BootstrapStatus
	CSPAllowedOrigins []string `json:"cspAllowedOrigins"`
}

// GetBootstrapStatus 查询门户是否已完成首个 Owner 初始化及公开门户品牌信息。
func (svc *Service) GetBootstrapStatus(ctx context.Context) (BootstrapStatus, error) {
	view, err := svc.GetBootstrapPublicView(ctx)
	if err != nil {
		return BootstrapStatus{}, err
	}
	return view.BootstrapStatus, nil
}

// GetBootstrapPublicView 查询门户初始化状态、公开品牌信息及当前生效的 CSP 嵌入源白名单。
func (svc *Service) GetBootstrapPublicView(ctx context.Context) (BootstrapPublicView, error) {
	settings, err := loadPortalSettings(ctx, svc.pool)
	if err != nil {
		return BootstrapPublicView{}, err
	}
	var ownerCount int
	if err := svc.pool.QueryRow(ctx,
		"SELECT COUNT(*) FROM users WHERE portal_type = 'owner' AND status <> 'deleted'",
	).Scan(&ownerCount); err != nil {
		return BootstrapPublicView{}, apperr.Internal("auth.GetBootstrapPublicView count owners", err)
	}
	origins := settings.CSPAllowedOrigins
	if origins == nil {
		origins = []string{}
	}
	return BootstrapPublicView{
		BootstrapStatus: BootstrapStatus{
			IsInitialized: ownerCount > 0,
			PortalTitle:   settings.PortalTitle,
			BrandName:     settings.BrandName,
			LogoURL:       settings.LogoURL,
			TimezoneName:  settings.TimezoneName,
			DefaultLocale: settings.DefaultLocale,
			TFAMode:       settings.TFAMode,
		},
		CSPAllowedOrigins: origins,
	}, nil
}

// GetPortalSettings 读取完整门户安全与配额设置（仅 Owner / Admin 可访问）。
func (svc *Service) GetPortalSettings(ctx context.Context, caller Principal) (PortalSettings, error) {
	if !access.ResolvePortalCapabilities(caller.PortalType).CanManagePortal {
		return PortalSettings{}, apperr.Forbidden("only portal owner or admin can view portal settings")
	}
	return loadPortalSettings(ctx, svc.pool)
}

// UpdatePortalSettings 更新门户策略；开启强制全局 2FA 时自动递增未启用 2FA 用户的会话世代并吊销其旧会话。
func (svc *Service) UpdatePortalSettings(
	ctx context.Context,
	caller Principal,
	patch PortalSettingsPatch,
	clientIP string,
) (PortalSettings, error) {
	updated, _, err := svc.UpdatePortalSettingsWithRevokedUsers(ctx, caller, patch, clientIP)
	return updated, err
}

// UpdatePortalSettingsWithRevokedUsers 更新门户安全与配额策略，并返回因开启全员强制 2FA 而被吊销会话的用户 ID 列表。
func (svc *Service) UpdatePortalSettingsWithRevokedUsers(
	ctx context.Context,
	caller Principal,
	patch PortalSettingsPatch,
	clientIP string,
) (PortalSettings, []string, error) {
	if !access.ResolvePortalCapabilities(caller.PortalType).CanManagePortal {
		return PortalSettings{}, nil, apperr.Forbidden("only portal owner or admin can update portal settings")
	}
	var updated PortalSettings
	var affectedUserIDs []string
	err := db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		current, err := loadPortalSettings(ctx, tx)
		if err != nil {
			return err
		}
		merged, shouldRevokeNonTFA, err := applySettingsPatch(current, patch)
		if err != nil {
			return err
		}
		if shouldRevokeNonTFA {
			revokedIDs, revErr := enforceForceTFAOnNonEnrolledUsersInTx(ctx, tx, caller.UserID)
			if revErr != nil {
				return revErr
			}
			affectedUserIDs = revokedIDs
		}
		if err := persistPortalSettings(ctx, tx, merged); err != nil {
			return err
		}
		if err := recordAuditEvent(ctx, tx, caller.UserID, caller.DisplayName, "portal.settings.update", "", "", "", clientIP, nil); err != nil {
			return err
		}
		updated, err = loadPortalSettings(ctx, tx)
		return err
	})
	return updated, affectedUserIDs, err
}

func enforceForceTFAOnNonEnrolledUsersInTx(ctx context.Context, tx pgx.Tx, callerUserID string) ([]string, error) {
	var callerTOTP bool
	if err := tx.QueryRow(ctx, "SELECT is_totp_enabled FROM users WHERE id = $1::uuid", callerUserID).Scan(&callerTOTP); err != nil || !callerTOTP {
		return nil, apperr.BadRequest("开启全员强制两步验证前，请先在「个人资料」中为当前管理员账号绑定两步验证 (2FA)")
	}
	const bumpSQL = `
UPDATE users
SET user_cookie_gen = user_cookie_gen + 1, updated_at = NOW()
WHERE is_totp_enabled = FALSE AND status <> 'deleted'
RETURNING id::text`
	rows, err := tx.Query(ctx, bumpSQL)
	if err != nil {
		return nil, apperr.Internal("auth.UpdatePortalSettings bump non-tfa user generations", err)
	}
	defer rows.Close()

	affectedIDs := make([]string, 0)
	for rows.Next() {
		var uid string
		if scanErr := rows.Scan(&uid); scanErr != nil {
			return nil, apperr.Internal("auth.UpdatePortalSettings scan non-tfa user id", scanErr)
		}
		affectedIDs = append(affectedIDs, uid)
	}
	if err := rows.Err(); err != nil {
		return nil, apperr.Internal("auth.UpdatePortalSettings iterate non-tfa users", err)
	}
	if _, err := tx.Exec(ctx, "UPDATE auth_sessions SET revoked_at = NOW() WHERE revoked_at IS NULL AND user_id IN (SELECT id FROM users WHERE is_totp_enabled = FALSE)"); err != nil {
		return nil, apperr.Internal("auth.UpdatePortalSettings revoke non-tfa sessions", err)
	}
	return affectedIDs, nil
}

func applySettingsPatch(current PortalSettings, patch PortalSettingsPatch) (PortalSettings, bool, error) {
	next := current
	shouldBumpTenantGen := false
	if err := applyBasicStringPatches(&next, patch); err != nil {
		return PortalSettings{}, false, err
	}
	applyBooleanPatches(&next, patch)
	if err := applyNumericAndSecurityPatches(&next, patch, &shouldBumpTenantGen); err != nil {
		return PortalSettings{}, false, err
	}
	return next, shouldBumpTenantGen, nil
}

func applyBasicStringPatches(next *PortalSettings, patch PortalSettingsPatch) error {
	if patch.PortalTitle != nil && strings.TrimSpace(*patch.PortalTitle) != "" {
		next.PortalTitle = strings.TrimSpace(*patch.PortalTitle)
	}
	if patch.BrandName != nil {
		next.BrandName = strings.TrimSpace(*patch.BrandName)
	}
	if patch.LogoURL != nil {
		cleanLogo, err := ValidateAndNormalizePortalLogoURL(*patch.LogoURL)
		if err != nil {
			return err
		}
		next.LogoURL = cleanLogo
	}
	if patch.DefaultLocale != nil && strings.TrimSpace(*patch.DefaultLocale) != "" {
		next.DefaultLocale = strings.TrimSpace(*patch.DefaultLocale)
	}
	if patch.TimezoneName != nil && strings.TrimSpace(*patch.TimezoneName) != "" {
		cleanTZ, err := ValidatePortalTimezoneName(*patch.TimezoneName)
		if err != nil {
			return err
		}
		next.TimezoneName = cleanTZ
	}
	return nil
}

func applyBooleanPatches(next *PortalSettings, patch PortalSettingsPatch) {
	if patch.IsExternalShareAllowed != nil {
		next.IsExternalShareAllowed = *patch.IsExternalShareAllowed
	}
	if patch.IsMemberInvitationAllowed != nil {
		next.IsMemberInvitationAllowed = *patch.IsMemberInvitationAllowed
	}
	if patch.IsDevToolsLimitedToAdmins != nil {
		next.IsDevToolsLimitedToAdmins = *patch.IsDevToolsLimitedToAdmins
	}
	if patch.ShouldRequireUpper != nil {
		next.ShouldRequireUpper = *patch.ShouldRequireUpper
	}
	if patch.ShouldRequireDigit != nil {
		next.ShouldRequireDigit = *patch.ShouldRequireDigit
	}
	if patch.ShouldRequireSymbol != nil {
		next.ShouldRequireSymbol = *patch.ShouldRequireSymbol
	}
}

func applyNumericAndSecurityPatches(next *PortalSettings, patch PortalSettingsPatch, shouldBump *bool) error {
	if err := applyQuotaPatches(next, patch); err != nil {
		return err
	}
	if patch.MaxPaidSeats != nil {
		if *patch.MaxPaidSeats < 1 {
			return apperr.BadRequest("maxPaidSeats must be >= 1")
		}
		next.MaxPaidSeats = *patch.MaxPaidSeats
	}
	if patch.PasswordMinLen != nil {
		if *patch.PasswordMinLen < 8 || *patch.PasswordMinLen > 30 {
			return apperr.BadRequest("passwordMinLen must be between 8 and 30")
		}
		next.PasswordMinLen = *patch.PasswordMinLen
	}
	effectiveTFAMode := patch.TFAMode
	if effectiveTFAMode == nil && patch.ForceTFA != nil {
		mapped := "none"
		if *patch.ForceTFA {
			mapped = "totp"
		}
		effectiveTFAMode = &mapped
	}
	if effectiveTFAMode != nil {
		mode := strings.ToLower(strings.TrimSpace(*effectiveTFAMode))
		if mode != "none" && mode != "totp" {
			return apperr.BadRequest("tfaMode must be 'none' or 'totp'")
		}
		if next.TFAMode != mode && mode == "totp" {
			*shouldBump = true
		}
		next.TFAMode = mode
	}
	return applyBruteForceAndNetworkPatches(next, patch)
}

func applyQuotaPatches(next *PortalSettings, patch PortalSettingsPatch) error {
	if patch.TenantQuotaBytes != nil {
		if !IsValidStorageQuotaBytes(*patch.TenantQuotaBytes) {
			return apperr.BadRequest("tenantQuotaBytes must be -2 (unlimited) or >= 0")
		}
		next.TenantQuotaBytes = *patch.TenantQuotaBytes
	}
	if patch.DefaultRoomQuotaBytes != nil {
		if !IsValidStorageQuotaBytes(*patch.DefaultRoomQuotaBytes) {
			return apperr.BadRequest("defaultRoomQuotaBytes must be -2 (unlimited) or >= 0")
		}
		next.DefaultRoomQuotaBytes = *patch.DefaultRoomQuotaBytes
	}
	if patch.DefaultUserQuotaBytes != nil {
		if !IsValidStorageQuotaBytes(*patch.DefaultUserQuotaBytes) {
			return apperr.BadRequest("defaultUserQuotaBytes must be -2 (unlimited) or >= 0")
		}
		next.DefaultUserQuotaBytes = *patch.DefaultUserQuotaBytes
	}
	return nil
}

func applyBruteForceAndNetworkPatches(next *PortalSettings, patch PortalSettingsPatch) error {
	if patch.BruteForceMaxAttempts != nil && *patch.BruteForceMaxAttempts >= 2 {
		next.BruteForceMaxAttempts = *patch.BruteForceMaxAttempts
	}
	if patch.BruteForceWindowSec != nil && *patch.BruteForceWindowSec >= 10 {
		next.BruteForceWindowSec = *patch.BruteForceWindowSec
	}
	if patch.BruteForceBlockSec != nil && *patch.BruteForceBlockSec >= 10 {
		next.BruteForceBlockSec = *patch.BruteForceBlockSec
	}
	if patch.SessionTTLHours != nil && *patch.SessionTTLHours >= 1 {
		next.SessionTTLHours = *patch.SessionTTLHours
	}
	if patch.CSPAllowedOrigins != nil {
		origins, err := SanitizeCSPAllowedOrigins(*patch.CSPAllowedOrigins)
		if err != nil {
			return err
		}
		next.CSPAllowedOrigins = origins
	}
	if patch.IPWhitelistCIDRs != nil {
		cidrs, err := access.ValidateCIDRList(*patch.IPWhitelistCIDRs)
		if err != nil {
			return apperr.BadRequest(err.Error())
		}
		next.IPWhitelistCIDRs = cidrs
	}
	return nil
}

func loadPortalSettings(ctx context.Context, querier db.Querier) (PortalSettings, error) {
	const query = `
SELECT portal_title, brand_name, logo_url, default_locale, timezone_name,
       tenant_quota_bytes, default_room_quota_bytes, default_user_quota_bytes,
       max_paid_seats, max_pinned_rooms, allow_external_share, block_existing_links_on_restrict,
       allow_member_invitations, limit_devtools_to_admins, tfa_mode,
       password_min_len, password_require_upper, password_require_digit, password_require_symbol,
       brute_force_max_attempts, brute_force_window_sec, brute_force_block_sec, session_ttl_hours,
       csp_allowed_origins, ip_whitelist_cidrs, tenant_cookie_gen, updated_at
FROM portal_settings WHERE singleton_id = 1`
	var ps PortalSettings
	err := querier.QueryRow(ctx, query).Scan(
		&ps.PortalTitle, &ps.BrandName, &ps.LogoURL, &ps.DefaultLocale, &ps.TimezoneName,
		&ps.TenantQuotaBytes, &ps.DefaultRoomQuotaBytes, &ps.DefaultUserQuotaBytes,
		&ps.MaxPaidSeats, &ps.MaxPinnedRooms, &ps.IsExternalShareAllowed, &ps.ShouldBlockExistingLinks,
		&ps.IsMemberInvitationAllowed, &ps.IsDevToolsLimitedToAdmins, &ps.TFAMode,
		&ps.PasswordMinLen, &ps.ShouldRequireUpper, &ps.ShouldRequireDigit, &ps.ShouldRequireSymbol,
		&ps.BruteForceMaxAttempts, &ps.BruteForceWindowSec, &ps.BruteForceBlockSec, &ps.SessionTTLHours,
		&ps.CSPAllowedOrigins, &ps.IPWhitelistCIDRs, &ps.TenantCookieGen, &ps.UpdatedAt,
	)
	if err != nil {
		return PortalSettings{}, apperr.Internal("auth.loadPortalSettings scan", err)
	}
	return ps, nil
}

func persistPortalSettings(ctx context.Context, querier db.Querier, ps PortalSettings) error {
	const updateSQL = `
UPDATE portal_settings SET
    portal_title = $1, brand_name = $2, logo_url = $3, default_locale = $4, timezone_name = $5,
    tenant_quota_bytes = $6, default_room_quota_bytes = $7, default_user_quota_bytes = $8,
    max_paid_seats = $9, allow_external_share = $10, allow_member_invitations = $11,
    limit_devtools_to_admins = $12, tfa_mode = $13, password_min_len = $14,
    password_require_upper = $15, password_require_digit = $16, password_require_symbol = $17,
    brute_force_max_attempts = $18, brute_force_window_sec = $19, brute_force_block_sec = $20,
    session_ttl_hours = $21, csp_allowed_origins = $22, ip_whitelist_cidrs = $23,
    tenant_cookie_gen = $24, updated_at = NOW()
WHERE singleton_id = 1`
	_, err := querier.Exec(ctx, updateSQL,
		ps.PortalTitle, ps.BrandName, ps.LogoURL, ps.DefaultLocale, ps.TimezoneName,
		ps.TenantQuotaBytes, ps.DefaultRoomQuotaBytes, ps.DefaultUserQuotaBytes,
		ps.MaxPaidSeats, ps.IsExternalShareAllowed, ps.IsMemberInvitationAllowed,
		ps.IsDevToolsLimitedToAdmins, ps.TFAMode, ps.PasswordMinLen,
		ps.ShouldRequireUpper, ps.ShouldRequireDigit, ps.ShouldRequireSymbol,
		ps.BruteForceMaxAttempts, ps.BruteForceWindowSec, ps.BruteForceBlockSec,
		ps.SessionTTLHours, ps.CSPAllowedOrigins, ps.IPWhitelistCIDRs, ps.TenantCookieGen,
	)
	if err != nil {
		return apperr.Internal("auth.persistPortalSettings exec", err)
	}
	return nil
}

func recordLoginEvent(
	ctx context.Context,
	querier db.Querier,
	userID string,
	emailAttempted string,
	action string,
	isSuccess bool,
	clientIP string,
	userAgent string,
	sessionID string,
) error {
	const sqlText = `
INSERT INTO login_events (user_id, email_attempted, action, is_success, client_ip, user_agent, session_id)
VALUES (NULLIF($1, '')::uuid, $2, $3, $4, $5, $6, NULLIF($7, '')::uuid)`
	if _, err := querier.Exec(ctx, sqlText, userID, emailAttempted, action, isSuccess, clientIP, userAgent, sessionID); err != nil {
		return fmt.Errorf("auth.recordLoginEvent insert %s: %w", action, err)
	}
	return nil
}

func recordAuditEvent(
	ctx context.Context,
	querier db.Querier,
	actorID string,
	actorName string,
	action string,
	entryType string,
	entryID string,
	targetUserID string,
	clientIP string,
	metadata map[string]any,
) error {
	metaBytes := []byte("{}")
	if len(metadata) > 0 {
		encoded, err := json.Marshal(metadata)
		if err != nil {
			return fmt.Errorf("auth.recordAuditEvent marshal metadata: %w", err)
		}
		metaBytes = encoded
	}
	const sqlText = `
INSERT INTO audit_events (actor_id, actor_name, action, entry_type, entry_id, target_user_id, client_ip, metadata_json)
VALUES (NULLIF($1, '')::uuid, $2, $3, $4, NULLIF($5, '')::uuid, NULLIF($6, '')::uuid, $7, $8::jsonb)`
	if _, err := querier.Exec(ctx, sqlText, actorID, actorName, action, entryType, entryID, targetUserID, clientIP, string(metaBytes)); err != nil {
		return fmt.Errorf("auth.recordAuditEvent insert %s: %w", action, err)
	}
	return nil
}

// LoginEventItem 表示单条门户登录审计流水。
type LoginEventItem struct {
	ID             int64     `json:"id"`
	UserID         string    `json:"userId,omitempty"`
	EmailAttempted string    `json:"emailAttempted"`
	Action         string    `json:"action"`
	IsSuccess      bool      `json:"isSuccess"`
	ClientIP       string    `json:"clientIp"`
	CreatedAt      time.Time `json:"createdAt"`
}

// RecordAuditEvent 向 audit_events 写入单条业务操作审计日志。
func (svc *Service) RecordAuditEvent(
	ctx context.Context,
	caller Principal,
	action string,
	entryType string,
	entryID string,
	targetUserID string,
	clientIP string,
	metadata map[string]any,
) error {
	return recordAuditEvent(ctx, svc.pool, caller.UserID, caller.DisplayName, action, entryType, entryID, targetUserID, clientIP, metadata)
}

// AuditQueryFilter 定义审计流水列表的可选检索与分页参数。
type AuditQueryFilter struct {
	Query  string
	Limit  int
	Offset int
}

// AuditEventItem 表示单条门户业务操作审计流水。
type AuditEventItem struct {
	ID           int64          `json:"id"`
	ActorID      string         `json:"actorId,omitempty"`
	ActorName    string         `json:"actorName"`
	Action       string         `json:"action"`
	EntryType    string         `json:"entryType"`
	EntryID      string         `json:"entryId,omitempty"`
	RoomID       string         `json:"roomId,omitempty"`
	TargetUserID string         `json:"targetUserId,omitempty"`
	ClientIP     string         `json:"clientIp"`
	Metadata     map[string]any `json:"metadata,omitempty"`
	CreatedAt    time.Time      `json:"createdAt"`
}

// ListLoginEvents 查询最近 100 条登录安全审计记录（仅 Owner / Admin）。
func (svc *Service) ListLoginEvents(ctx context.Context, caller Principal) ([]LoginEventItem, error) {
	if !access.ResolvePortalCapabilities(caller.PortalType).CanManagePortal {
		return nil, apperr.Forbidden("only owner or admin can view login events")
	}
	rows, err := svc.pool.Query(ctx, `
SELECT id, COALESCE(user_id::text, ''), email_attempted, action, is_success, client_ip, created_at
FROM login_events ORDER BY created_at DESC LIMIT 100`)
	if err != nil {
		return nil, apperr.Internal("auth.ListLoginEvents query", err)
	}
	defer rows.Close()

	list := make([]LoginEventItem, 0)
	for rows.Next() {
		var item LoginEventItem
		if scanErr := rows.Scan(&item.ID, &item.UserID, &item.EmailAttempted, &item.Action, &item.IsSuccess, &item.ClientIP, &item.CreatedAt); scanErr != nil {
			return nil, apperr.Internal("auth.ListLoginEvents scan", scanErr)
		}
		list = append(list, item)
	}
	return list, rows.Err()
}

// ListAuditEvents 查询门户操作审计记录（仅 Owner / Admin，支持关键字长度限制 <=256 与默认 200 / 上限 1000 分页）。
func (svc *Service) ListAuditEvents(ctx context.Context, caller Principal, filters ...AuditQueryFilter) ([]AuditEventItem, error) {
	if !access.ResolvePortalCapabilities(caller.PortalType).CanManagePortal {
		return nil, apperr.Forbidden("only owner or admin can view audit events")
	}
	limitVal := 200
	offsetVal := 0
	likeQuery := ""
	if len(filters) > 0 {
		rawFilter := filters[0]
		if rawFilter.Limit < 0 {
			return nil, apperr.BadRequest("limit must be a positive integer")
		}
		if rawFilter.Limit > 0 {
			limitVal = rawFilter.Limit
		}
		if limitVal > MAX_DIRECTORY_PAGE_LIMIT {
			limitVal = MAX_DIRECTORY_PAGE_LIMIT
		}
		if rawFilter.Offset < 0 || rawFilter.Offset > MAX_DIRECTORY_PAGE_OFFSET {
			return nil, apperr.BadRequest("offset must be between 0 and 50000")
		}
		offsetVal = rawFilter.Offset
		cleanQ := strings.TrimSpace(rawFilter.Query)
		if utf8.RuneCountInString(cleanQ) > MAX_SEARCH_QUERY_CHARS {
			return nil, apperr.BadRequest("search query must not exceed 256 characters")
		}
		if cleanQ != "" {
			escaped := strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(cleanQ)
			likeQuery = "%" + escaped + "%"
		}
	}
	return svc.queryAuditEventRows(ctx, likeQuery, limitVal, offsetVal)
}

func (svc *Service) queryAuditEventRows(ctx context.Context, likeQuery string, limitVal int, offsetVal int) ([]AuditEventItem, error) {
	const sqlText = `
SELECT id, COALESCE(actor_id::text, ''), actor_name, action, entry_type,
       COALESCE(entry_id::text, ''), COALESCE(room_id::text, ''),
       COALESCE(target_user_id::text, ''), client_ip, COALESCE(metadata_json, '{}'::jsonb), created_at
FROM audit_events
WHERE ($1 = '' OR action ILIKE $1 ESCAPE '\' OR actor_name ILIKE $1 ESCAPE '\'
       OR entry_type ILIKE $1 ESCAPE '\' OR COALESCE(entry_id::text, '') ILIKE $1 ESCAPE '\'
       OR client_ip ILIKE $1 ESCAPE '\')
ORDER BY created_at DESC LIMIT $2 OFFSET $3`
	rows, err := svc.pool.Query(ctx, sqlText, likeQuery, limitVal, offsetVal)
	if err != nil {
		return nil, apperr.Internal("auth.ListAuditEvents query", err)
	}
	defer rows.Close()

	list := make([]AuditEventItem, 0)
	for rows.Next() {
		var item AuditEventItem
		var metaRaw []byte
		if scanErr := rows.Scan(
			&item.ID, &item.ActorID, &item.ActorName, &item.Action, &item.EntryType,
			&item.EntryID, &item.RoomID, &item.TargetUserID, &item.ClientIP, &metaRaw, &item.CreatedAt,
		); scanErr != nil {
			return nil, apperr.Internal("auth.ListAuditEvents scan", scanErr)
		}
		if len(metaRaw) > 2 {
			var parsedMeta map[string]any
			if json.Unmarshal(metaRaw, &parsedMeta) == nil && len(parsedMeta) > 0 {
				item.Metadata = parsedMeta
			}
		}
		list = append(list, item)
	}
	return list, rows.Err()
}

// SanitizeCSPAllowedOrigins 净化并严格校验门户 CSP frame-ancestors 白名单项。
func SanitizeCSPAllowedOrigins(raw []string) ([]string, error) {
	cleaned := make([]string, 0, len(raw))
	seen := make(map[string]bool, len(raw))
	for _, item := range raw {
		if item == "" {
			continue
		}
		norm, err := sanitizeSingleCSPOrigin(item)
		if err != nil {
			return nil, err
		}
		if !seen[norm] {
			seen[norm] = true
			cleaned = append(cleaned, norm)
		}
	}
	return cleaned, nil
}

func sanitizeSingleCSPOrigin(rawItem string) (string, error) {
	if strings.ContainsAny(rawItem, "; \t\r\n\"'\\") {
		return "", apperr.BadRequest("invalid CSP origin: semicolon, whitespace, or newline is forbidden")
	}
	trimmed := strings.TrimRight(rawItem, "/")
	if trimmed == "" {
		return "", apperr.BadRequest("invalid empty CSP origin")
	}
	if trimmed == "*" {
		return "*", nil
	}
	lower := strings.ToLower(trimmed)
	scheme := ""
	rest := ""
	if strings.HasPrefix(lower, "https://") {
		scheme, rest = "https", trimmed[8:]
	} else if strings.HasPrefix(lower, "http://") {
		scheme, rest = "http", trimmed[7:]
	} else {
		return "", apperr.BadRequest("CSP origin must be '*' or use http:// or https:// scheme")
	}
	hostPart, portPart, err := validateCSPHostAndPort(rest)
	if err != nil {
		return "", err
	}
	if portPart != "" {
		return scheme + "://" + hostPart + ":" + portPart, nil
	}
	return scheme + "://" + hostPart, nil
}

func validateCSPHostAndPort(rest string) (string, string, error) {
	if rest == "" || strings.ContainsAny(rest, "/?#@") {
		return "", "", apperr.BadRequest("CSP origin must not contain path, query, or fragment")
	}
	if strings.Count(rest, ":") > 1 {
		return "", "", apperr.BadRequest("invalid CSP origin host:port format")
	}
	hostRaw, portStr := rest, ""
	if colonIdx := strings.IndexByte(rest, ':'); colonIdx >= 0 {
		hostRaw = rest[:colonIdx]
		portStr = rest[colonIdx+1:]
		portNum, err := strconv.Atoi(portStr)
		if err != nil || portNum < 1 || portNum > 65535 || strconv.Itoa(portNum) != portStr {
			return "", "", apperr.BadRequest("invalid CSP origin port number")
		}
	}
	hostLower := strings.ToLower(hostRaw)
	if strings.HasPrefix(hostLower, "*.") {
		baseDomain := hostLower[2:]
		if !strings.Contains(baseDomain, ".") || !isValidCSPHostLabelList(baseDomain) {
			return "", "", apperr.BadRequest("invalid CSP wildcard domain origin")
		}
		return hostLower, portStr, nil
	}
	if !isValidCSPHostLabelList(hostLower) {
		return "", "", apperr.BadRequest("invalid CSP origin host name")
	}
	return hostLower, portStr, nil
}

func isValidCSPHostLabelList(domain string) bool {
	if domain == "" || len(domain) > 253 {
		return false
	}
	for _, label := range strings.Split(domain, ".") {
		if label == "" || label[0] == '-' || label[len(label)-1] == '-' {
			return false
		}
		for idx := 0; idx < len(label); idx++ {
			ch := label[idx]
			isAlphaNum := (ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9') || ch == '-'
			if !isAlphaNum {
				return false
			}
		}
	}
	return true
}

// BuildFrameAncestorsDirective 根据白名单构造完整 Content-Security-Policy frame-ancestors 指令。
func BuildFrameAncestorsDirective(origins []string) string {
	return "frame-ancestors " + buildFrameAncestorsValueTokens(origins)
}

func buildFrameAncestorsValueTokens(origins []string) string {
	tokens := make([]string, 0, len(origins)+1)
	tokens = append(tokens, "'self'")
	for _, item := range origins {
		if norm, err := sanitizeSingleCSPOrigin(strings.TrimSpace(item)); err == nil {
			tokens = append(tokens, norm)
		}
	}
	return strings.Join(tokens, " ")
}

// LoadFrameAncestorsDirective 从数据库加载当前门户配置的完整 frame-ancestors 指令串。
func (svc *Service) LoadFrameAncestorsDirective(ctx context.Context) (string, error) {
	settings, err := loadPortalSettings(ctx, svc.pool)
	if err != nil {
		return "frame-ancestors 'self'", err
	}
	return BuildFrameAncestorsDirective(settings.CSPAllowedOrigins), nil
}

// CheckCSPEmbedOrigin 校验外部宿主 origin 是否允许通过 JS SDK iframe 嵌入门户，并返回 frame-ancestors 策略值。
func (svc *Service) CheckCSPEmbedOrigin(ctx context.Context, rawOrigin string, selfOrigins ...string) (bool, string, error) {
	settings, err := loadPortalSettings(ctx, svc.pool)
	if err != nil {
		return false, "", err
	}
	ancestors := buildFrameAncestorsValueTokens(settings.CSPAllowedOrigins)
	cleanOrigin := strings.TrimRight(strings.TrimSpace(rawOrigin), "/")
	if cleanOrigin == "" {
		return true, ancestors, nil
	}
	if _, _, _, isValid := parseOriginComponents(cleanOrigin, false); !isValid {
		return false, ancestors, nil
	}
	for _, selfOrig := range selfOrigins {
		if cleanSelf := strings.TrimRight(strings.TrimSpace(selfOrig), "/"); cleanSelf != "" && MatchCSPOriginRule(cleanSelf, cleanOrigin) {
			return true, ancestors, nil
		}
	}
	if len(settings.CSPAllowedOrigins) == 0 {
		return false, ancestors, nil
	}
	for _, allowed := range settings.CSPAllowedOrigins {
		if MatchCSPOriginRule(allowed, cleanOrigin) {
			return true, ancestors, nil
		}
	}
	return false, ancestors, nil
}

// MatchCSPOriginRule 判断候选 Origin 是否匹配单条 CSP 源表达式（支持 *、精确匹配及 http(s)://*.domain 子域通配）。
func MatchCSPOriginRule(pattern string, candidateOrigin string) bool {
	cleanPat := strings.TrimRight(strings.TrimSpace(pattern), "/")
	cleanCand := strings.TrimRight(strings.TrimSpace(candidateOrigin), "/")
	if cleanCand == "" {
		return false
	}
	candScheme, candHost, candPort, candOK := parseOriginComponents(cleanCand, false)
	if !candOK {
		return false
	}
	if cleanPat == "*" {
		return true
	}
	patScheme, patHost, patPort, patOK := parseOriginComponents(cleanPat, true)
	if !patOK || patScheme != candScheme || patPort != candPort {
		return false
	}
	if strings.HasPrefix(patHost, "*.") {
		suffix := patHost[1:]
		return strings.HasSuffix(candHost, suffix) && len(candHost) > len(suffix)
	}
	return patHost == candHost
}

func parseOriginComponents(raw string, allowWildcardSubdomain bool) (string, string, string, bool) {
	norm, err := sanitizeSingleCSPOrigin(raw)
	if err != nil || norm == "*" {
		return "", "", "", false
	}
	sepIdx := strings.Index(norm, "://")
	scheme, hostPort := norm[:sepIdx], norm[sepIdx+3:]
	host, port := hostPort, defaultPortForScheme(scheme)
	if colonIdx := strings.IndexByte(hostPort, ':'); colonIdx >= 0 {
		host, port = hostPort[:colonIdx], hostPort[colonIdx+1:]
	}
	if !allowWildcardSubdomain && strings.HasPrefix(host, "*.") {
		return "", "", "", false
	}
	return scheme, host, port, true
}

func defaultPortForScheme(scheme string) string {
	if scheme == "https" {
		return "443"
	}
	return "80"
}
