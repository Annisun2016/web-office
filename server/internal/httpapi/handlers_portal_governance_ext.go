package httpapi

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/auth"
	"weboffice/docspace-server/internal/security"
	"weboffice/docspace-server/internal/webhooks"
)

const SSO_ASSERTION_MAX_SKEW_SEC = 300

type portalGovernanceView struct {
	LogoURL                string   `json:"logoUrl"`
	TimezoneName           string   `json:"timezoneName"`
	AdminMessage           string   `json:"adminMessage"`
	AIServicesEnabled      bool     `json:"aiServicesEnabled"`
	LimitDevtoolsToAdmins  bool     `json:"limitDevtoolsToAdmins"`
	AllowExternalShare     bool     `json:"allowExternalShare"`
	AllowMemberInvitations bool     `json:"allowMemberInvitations"`
	TrustedMailDomains     []string `json:"trustedMailDomains"`
	AuditRetentionDays     int      `json:"auditRetentionDays"`
}

type portalGovernanceUpdateInput struct {
	LogoURL                string   `json:"logoUrl"`
	TimezoneName           string   `json:"timezoneName"`
	AdminMessage           string   `json:"adminMessage"`
	AIServicesEnabled      bool     `json:"aiServicesEnabled"`
	LimitDevtoolsToAdmins  bool     `json:"limitDevtoolsToAdmins"`
	AllowExternalShare     *bool    `json:"allowExternalShare"`
	AllowMemberInvitations bool     `json:"allowMemberInvitations"`
	TrustedMailDomains     []string `json:"trustedMailDomains"`
}

type smtpConfigView struct {
	Host      string `json:"host"`
	Port      int    `json:"port"`
	Username  string `json:"username"`
	Password  string `json:"password,omitempty"`
	FromEmail string `json:"fromEmail"`
	UseTLS    bool   `json:"useTls"`
}

func (srv *Server) handleGetPublicGovernance(writer http.ResponseWriter, req *http.Request) {
	out := portalGovernanceView{
		TimezoneName:           "Asia/Shanghai",
		AIServicesEnabled:      true,
		AllowExternalShare:     true,
		AllowMemberInvitations: true,
		TrustedMailDomains:     []string{},
		AuditRetentionDays:     90,
	}
	const sqlText = `
SELECT logo_url, timezone_name, COALESCE(admin_message, ''), COALESCE(ai_services_enabled, TRUE),
       limit_devtools_to_admins, allow_external_share, allow_member_invitations,
       COALESCE(trusted_mail_domains, ARRAY[]::TEXT[]), COALESCE(audit_retention_days, 90)
FROM portal_settings WHERE singleton_id = 1`
	if err := srv.pool.QueryRow(req.Context(), sqlText).Scan(
		&out.LogoURL, &out.TimezoneName, &out.AdminMessage, &out.AIServicesEnabled,
		&out.LimitDevtoolsToAdmins, &out.AllowExternalShare, &out.AllowMemberInvitations,
		&out.TrustedMailDomains, &out.AuditRetentionDays,
	); err != nil {
		out.TrustedMailDomains = []string{}
	}
	writeJSONSuccess(writer, http.StatusOK, out)
}

func (srv *Server) handleUpdatePortalGovernance(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	if !access.ResolvePortalCapabilities(caller.PortalType).CanManagePortal {
		writeAppError(writer, apperr.Forbidden("only portal owner or admin can update governance settings"))
		return
	}
	var input portalGovernanceUpdateInput
	if err := decodeJSONBody(writer, req, &input); err != nil {
		writeAppError(writer, err)
		return
	}
	if err := validateAndNormalizeGovernanceInput(&input); err != nil {
		writeAppError(writer, err)
		return
	}
	view, err := srv.persistGovernanceUpdate(req, input)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	if srv.collabHub != nil {
		srv.collabHub.ReevaluateAllSessionsForUser(req.Context(), "", "portal_governance_updated")
	}
	writeJSONSuccess(writer, http.StatusOK, view)
}

func validateAndNormalizeGovernanceInput(input *portalGovernanceUpdateInput) error {
	cleanLogo, logoErr := auth.ValidateAndNormalizePortalLogoURL(input.LogoURL)
	if logoErr != nil {
		return logoErr
	}
	input.LogoURL = cleanLogo
	rawTZ := strings.TrimSpace(input.TimezoneName)
	if rawTZ == "" {
		rawTZ = "Asia/Shanghai"
	}
	cleanTZ, tzErr := auth.ValidatePortalTimezoneName(rawTZ)
	if tzErr != nil {
		return tzErr
	}
	input.TimezoneName = cleanTZ
	input.AdminMessage = strings.TrimSpace(input.AdminMessage)
	if input.TrustedMailDomains == nil {
		input.TrustedMailDomains = []string{}
	}
	return nil
}

func (srv *Server) persistGovernanceUpdate(req *http.Request, input portalGovernanceUpdateInput) (portalGovernanceView, error) {
	var effAllowExt bool
	var retentionDays int
	const updSQL = `
UPDATE portal_settings
SET logo_url = $1, timezone_name = $2, admin_message = $3, ai_services_enabled = $4,
    limit_devtools_to_admins = $5, allow_external_share = COALESCE($6, allow_external_share),
    allow_member_invitations = $7, trusted_mail_domains = $8, updated_at = NOW()
WHERE singleton_id = 1
RETURNING allow_external_share, COALESCE(audit_retention_days, 90)`
	if err := srv.pool.QueryRow(req.Context(), updSQL,
		input.LogoURL, input.TimezoneName, input.AdminMessage, input.AIServicesEnabled,
		input.LimitDevtoolsToAdmins, input.AllowExternalShare, input.AllowMemberInvitations, input.TrustedMailDomains,
	).Scan(&effAllowExt, &retentionDays); err != nil {
		return portalGovernanceView{}, apperr.Internal("httpapi.handleUpdatePortalGovernance update", err)
	}
	return portalGovernanceView{
		LogoURL: input.LogoURL, TimezoneName: input.TimezoneName, AdminMessage: input.AdminMessage,
		AIServicesEnabled: input.AIServicesEnabled, LimitDevtoolsToAdmins: input.LimitDevtoolsToAdmins,
		AllowExternalShare: effAllowExt, AllowMemberInvitations: input.AllowMemberInvitations,
		TrustedMailDomains: input.TrustedMailDomains, AuditRetentionDays: retentionDays,
	}, nil
}

func (srv *Server) handleGetStorageUsageStats(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	if !access.ResolvePortalCapabilities(caller.PortalType).CanManagePortal {
		writeAppError(writer, apperr.Forbidden("only portal owner or admin can view storage usage breakdown"))
		return
	}
	rooms := srv.queryTopStorageEntities(req, `
SELECT rm.title, COALESCE(SUM(fv.size_bytes), 0)::bigint AS total_bytes
FROM folders rm
LEFT JOIN files fl ON fl.root_room_id = rm.id
LEFT JOIN file_versions fv ON fv.file_id = fl.id
WHERE rm.root_room_id = rm.id
GROUP BY rm.id, rm.title ORDER BY total_bytes DESC LIMIT 12`)
	users := srv.queryTopStorageEntities(req, `
SELECT u.display_name, COALESCE(SUM(fv.size_bytes), 0)::bigint AS total_bytes
FROM users u
LEFT JOIN files fl ON fl.owner_id = u.id AND fl.root_folder_type IN ('user_root', 'trash_root')
LEFT JOIN file_versions fv ON fv.file_id = fl.id
WHERE u.status <> 'deleted'
GROUP BY u.id, u.display_name ORDER BY total_bytes DESC LIMIT 12`)
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"rooms": rooms, "users": users})
}

func (srv *Server) queryTopStorageEntities(req *http.Request, sqlText string) []map[string]any {
	rows, err := srv.pool.Query(req.Context(), sqlText)
	if err != nil {
		return []map[string]any{}
	}
	defer rows.Close()
	out := make([]map[string]any, 0)
	for rows.Next() {
		var name string
		var usedBytes int64
		if rows.Scan(&name, &usedBytes) == nil {
			out = append(out, map[string]any{"name": name, "usedBytes": usedBytes})
		}
	}
	return out
}

func (srv *Server) handleUpdateAuditRetention(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	if !access.ResolvePortalCapabilities(caller.PortalType).CanManagePortal {
		writeAppError(writer, apperr.Forbidden("only owner or admin can configure audit retention"))
		return
	}
	var input struct {
		RetentionDays int `json:"retentionDays"`
	}
	if err := decodeJSONBody(writer, req, &input); err != nil {
		writeAppError(writer, err)
		return
	}
	days := input.RetentionDays
	if days < 7 {
		days = 7
	}
	if _, err := srv.pool.Exec(req.Context(), "UPDATE portal_settings SET audit_retention_days = $1, updated_at = NOW() WHERE singleton_id = 1", days); err != nil {
		writeAppError(writer, apperr.Internal("httpapi.handleUpdateAuditRetention update", err))
		return
	}
	cutoff := time.Now().UTC().AddDate(0, 0, -days)
	purged := srv.purgeRetentionCutoffTables(req, cutoff)
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"retentionDays": days, "purgedEvents": purged})
}

const purgeAuditEventsBeforeCutoffSQL = `
DELETE FROM audit_events
WHERE created_at < $1
  AND NOT (
      action = 'room.remove_user'
      AND EXISTS (
          SELECT 1 FROM folders rm
          WHERE rm.id = COALESCE(audit_events.room_id, audit_events.entry_id)
      )
  )`

func (srv *Server) purgeRetentionCutoffTables(req *http.Request, cutoff time.Time) int64 {
	queries := []string{
		purgeAuditEventsBeforeCutoffSQL,
		"DELETE FROM login_events WHERE created_at < $1",
		"DELETE FROM webhook_deliveries WHERE created_at < $1",
	}
	purged := int64(0)
	for _, queryText := range queries {
		if tag, err := srv.pool.Exec(req.Context(), queryText, cutoff); err == nil {
			purged += tag.RowsAffected()
		}
	}
	return purged
}

func (srv *Server) handleGetSmtpSettings(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	if !access.ResolvePortalCapabilities(caller.PortalType).CanManagePortal {
		writeAppError(writer, apperr.Forbidden("only owner or admin can view SMTP settings"))
		return
	}
	out := srv.loadStoredSmtpConfig(req)
	out.Password = ""
	writeJSONSuccess(writer, http.StatusOK, out)
}

func (srv *Server) loadStoredSmtpConfig(req *http.Request) smtpConfigView {
	out := smtpConfigView{Port: 587, UseTLS: true}
	var raw []byte
	if srv.pool.QueryRow(req.Context(), "SELECT COALESCE(smtp_config_json, '{}'::jsonb) FROM portal_settings WHERE singleton_id = 1").Scan(&raw) == nil {
		if json.Unmarshal(raw, &out) != nil {
			out = smtpConfigView{Port: 587, UseTLS: true}
		}
	}
	return out
}

func validateAndNormalizeSMTPSettings(cfg *smtpConfigView) error {
	cleanHost := strings.TrimSpace(cfg.Host)
	if cleanHost == "" {
		return apperr.BadRequest("SMTP 主机地址不能为空")
	}
	if err := rejectSMTPControlChars("Host", cleanHost); err != nil {
		return err
	}
	if err := security.ValidateSafeOutboundHost(cleanHost); err != nil {
		return err
	}
	if cfg.Port == 0 {
		cfg.Port = 587
	}
	if !isAllowedSubmissionSMTPPort(cfg.Port) {
		return apperr.BadRequest("SMTP 端口仅支持标准邮件提交端口（25, 465, 587, 2525）")
	}
	pureFrom, err := parseStrictSMTPEnvelopeEmail("FromEmail", cfg.FromEmail)
	if err != nil {
		return err
	}
	if err := rejectSMTPControlChars("Username", cfg.Username); err != nil {
		return err
	}
	cfg.Host = cleanHost
	cfg.FromEmail = pureFrom
	cfg.Username = strings.TrimSpace(cfg.Username)
	return nil
}

func (srv *Server) handleUpdateSmtpSettings(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	if !access.ResolvePortalCapabilities(caller.PortalType).CanManagePortal {
		writeAppError(writer, apperr.Forbidden("only owner or admin can update SMTP settings"))
		return
	}
	var input smtpConfigView
	if err := decodeJSONBody(writer, req, &input); err != nil {
		writeAppError(writer, err)
		return
	}
	if err := validateAndNormalizeSMTPSettings(&input); err != nil {
		writeAppError(writer, err)
		return
	}
	existing := srv.loadStoredSmtpConfig(req)
	cleanPass := auth.SanitizeSecretUpdateValue(input.Password, auth.MaskSecretTail(existing.Password))
	if cleanPass == "" {
		input.Password = existing.Password
	} else {
		input.Password = cleanPass
	}
	raw, err := json.Marshal(input)
	if err != nil {
		writeAppError(writer, apperr.BadRequest("invalid SMTP payload"))
		return
	}
	if _, execErr := srv.pool.Exec(req.Context(), "UPDATE portal_settings SET smtp_config_json = $1::jsonb, updated_at = NOW() WHERE singleton_id = 1", string(raw)); execErr != nil {
		writeAppError(writer, apperr.Internal("httpapi.handleUpdateSmtpSettings save", execErr))
		return
	}
	srv.recordAuditSafe(req.Context(), caller, "portal.smtp.update", "portal", "", "", extractClientIP(req), map[string]any{
		"host": input.Host, "port": input.Port, "useTls": input.UseTLS, "fromEmail": input.FromEmail,
	})
	input.Password = ""
	writeJSONSuccess(writer, http.StatusOK, input)
}

func (srv *Server) handleTestSmtpConnection(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	if !access.ResolvePortalCapabilities(caller.PortalType).CanManagePortal {
		writeAppError(writer, apperr.Forbidden("only owner or admin can test SMTP"))
		return
	}
	var body struct {
		TestRecipient string `json:"testRecipient"`
	}
	if err := decodeOptionalJSONBody(writer, req, &body); err != nil {
		writeAppError(writer, err)
		return
	}
	cfg := srv.loadStoredSmtpConfig(req)
	if err := validateStoredSmtpBeforeProbe(&cfg); err != nil {
		writeAppError(writer, err)
		return
	}
	recipient := strings.TrimSpace(body.TestRecipient)
	if recipient != "" {
		pureTo, toErr := parseStrictSMTPEnvelopeEmail("testRecipient", recipient)
		if toErr != nil {
			writeAppError(writer, toErr)
			return
		}
		if err := deliverSMTPMessage(req.Context(), cfg, pureTo, "DocSpace SMTP 测试邮件", "您的企业协作空间 SMTP 发信服务连通性验证成功。"); err != nil {
			writeAppError(writer, err)
			return
		}
		writeJSONSuccess(writer, http.StatusOK, map[string]any{"status": "sent", "recipient": pureTo})
		return
	}
	if err := probeSMTPHandshake(req.Context(), cfg); err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"status": "connected"})
}

func validateStoredSmtpBeforeProbe(cfg *smtpConfigView) error {
	cleanHost := strings.TrimSpace(cfg.Host)
	if cleanHost == "" {
		return apperr.BadRequest("请先保存有效的 SMTP 主机地址")
	}
	if err := security.ValidateSafeOutboundHost(cleanHost); err != nil {
		return err
	}
	if cfg.Port == 0 {
		cfg.Port = 587
	}
	if !isAllowedSubmissionSMTPPort(cfg.Port) {
		return apperr.BadRequest("SMTP 端口仅支持标准邮件提交端口（25, 465, 587, 2525）")
	}
	if strings.TrimSpace(cfg.FromEmail) != "" {
		pureFrom, err := parseStrictSMTPEnvelopeEmail("FromEmail", cfg.FromEmail)
		if err != nil {
			return err
		}
		cfg.FromEmail = pureFrom
	}
	cfg.Host = cleanHost
	return nil
}

func (srv *Server) handleSsoExchangeLogin(writer http.ResponseWriter, req *http.Request) {
	var input struct {
		ProviderID string `json:"providerId"`
		Account    string `json:"account"`
		Timestamp  int64  `json:"timestamp"`
		Signature  string `json:"signature"`
	}
	if err := decodeJSONBody(writer, req, &input); err != nil {
		writeAppError(writer, err)
		return
	}
	if err := srv.verifySignedSsoAssertion(req, strings.TrimSpace(input.ProviderID), strings.TrimSpace(input.Account), input.Timestamp, strings.TrimSpace(input.Signature)); err != nil {
		writeAppError(writer, err)
		return
	}
	loginRes, err := srv.authSvc.LoginViaTrustedSSO(req.Context(), input.Account, extractClientIP(req), req.UserAgent())
	if err != nil {
		writeAppError(writer, err)
		return
	}
	setSessionCookie(writer, srv.cfg.CookieName, srv.cfg.IsSecureCookie, loginRes)
	writeJSONSuccess(writer, http.StatusOK, loginRes)
}

func (srv *Server) verifySignedSsoAssertion(req *http.Request, providerID string, account string, ts int64, signatureRaw string) error {
	if providerID == "" || account == "" || signatureRaw == "" || ts <= 0 {
		return apperr.Unauthorized("缺少受信任的 SSO 回调签名票据")
	}
	skew := time.Now().UTC().Unix() - ts
	if skew < -SSO_ASSERTION_MAX_SKEW_SEC || skew > SSO_ASSERTION_MAX_SKEW_SEC {
		return apperr.Unauthorized("SSO 回调签名票据已过期")
	}
	var isEnabled bool
	var clientSecret string
	const sqlText = `SELECT is_enabled, COALESCE(client_secret, '') FROM auth_providers WHERE id = $1::uuid`
	if err := srv.pool.QueryRow(req.Context(), sqlText, providerID).Scan(&isEnabled, &clientSecret); err != nil || !isEnabled {
		return apperr.Forbidden("指定的企业 SSO 身份源未启用")
	}
	cleanSecret := strings.TrimSpace(clientSecret)
	if cleanSecret == "" || auth.IsMaskedSecretPlaceholder(cleanSecret) {
		return apperr.Forbidden("企业 SSO 身份源尚未配置有效的回调签名密钥")
	}
	if !isMatchingSSOAssertionSignature(cleanSecret, providerID, account, ts, signatureRaw) {
		return apperr.Unauthorized("SSO 回调签名校验不通过")
	}
	replayKey := fmt.Sprintf("assert:%s|%s|%d|%s", providerID, strings.ToLower(account), ts, strings.ToLower(signatureRaw))
	if !srv.consumeSSOAssertionOnce(replayKey, SSO_ASSERTION_MAX_SKEW_SEC*2+60) {
		return apperr.Unauthorized("SSO 回调授权票据已使用，拒绝二次重放")
	}
	return nil
}

func isMatchingSSOAssertionSignature(secret string, providerID string, account string, ts int64, signatureRaw string) bool {
	if dotIdx := strings.IndexByte(signatureRaw, '.'); dotIdx > 0 {
		noncePart := signatureRaw[:dotIdx]
		sigPart := strings.ToLower(signatureRaw[dotIdx+1:])
		expected := computeSSOAssertionSignatureWithNonce(secret, providerID, account, ts, noncePart)
		return hmac.Equal([]byte(sigPart), []byte(expected))
	}
	expectedLegacy := computeSSOAssertionSignature(secret, providerID, account, ts)
	return hmac.Equal([]byte(strings.ToLower(signatureRaw)), []byte(expectedLegacy))
}

const (
	SSO_SWEEP_COOLDOWN_SEC   = 30
	SSO_CLEANUP_THRESHOLD    = 2048
	MAX_SSO_CONSUMED_ENTRIES = 16384
)

func (srv *Server) consumeSSOAssertionOnce(rawKey string, ttlSec int64) bool {
	digest := sha256.Sum256([]byte(rawKey))
	keyHex := hex.EncodeToString(digest[:])
	nowUnix := time.Now().UTC().Unix()

	srv.ssoReplayMu.Lock()
	defer srv.ssoReplayMu.Unlock()
	if srv.consumedSSO == nil {
		srv.consumedSSO = make(map[string]int64)
	}
	if existingExp, exists := srv.consumedSSO[keyHex]; exists && existingExp > nowUnix {
		return false
	}
	srv.maybeSweepConsumedSSOLocked(nowUnix)
	srv.consumedSSO[keyHex] = nowUnix + ttlSec
	return true
}

func (srv *Server) maybeSweepConsumedSSOLocked(nowUnix int64) {
	curLen := len(srv.consumedSSO)
	canSweepByCooldown := nowUnix-srv.ssoLastSweepUnix >= SSO_SWEEP_COOLDOWN_SEC
	if (curLen >= SSO_CLEANUP_THRESHOLD && canSweepByCooldown) || curLen >= MAX_SSO_CONSUMED_ENTRIES {
		for key, expAt := range srv.consumedSSO {
			if expAt <= nowUnix {
				delete(srv.consumedSSO, key)
			}
		}
		srv.ssoLastSweepUnix = nowUnix
	}
	for len(srv.consumedSSO) >= MAX_SSO_CONSUMED_ENTRIES {
		evictEarliestSSOEntryLocked(srv.consumedSSO)
	}
}

func evictEarliestSSOEntryLocked(entries map[string]int64) {
	victimKey := ""
	var earliestExp int64
	for key, expAt := range entries {
		if victimKey == "" || expAt < earliestExp {
			victimKey = key
			earliestExp = expAt
		}
	}
	if victimKey != "" {
		delete(entries, victimKey)
	}
}

func (srv *Server) handleUpdateWebhookState(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	if !access.ResolvePortalCapabilities(caller.PortalType).CanManagePortal {
		writeAppError(writer, apperr.Forbidden("only owner or admin can update webhooks"))
		return
	}
	hookID := req.PathValue("webhookId")
	var input webhooks.UpdateWebhookInput
	if err := decodeJSONBody(writer, req, &input); err != nil {
		writeAppError(writer, err)
		return
	}
	if srv.webhookSvc != nil {
		updatedRec, err := srv.webhookSvc.UpdateWebhook(req.Context(), caller.PortalType, hookID, input)
		if err != nil {
			writeAppError(writer, err)
			return
		}
		writeJSONSuccess(writer, http.StatusOK, updatedRec)
		return
	}
	updatedRec, err := srv.updateWebhookRowFallback(req, hookID, input)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, updatedRec)
}

func (srv *Server) updateWebhookRowFallback(
	req *http.Request,
	hookID string,
	input webhooks.UpdateWebhookInput,
) (webhooks.WebhookRecord, error) {
	cleanURL := strings.TrimSpace(input.PayloadURL)
	if cleanURL != "" {
		if ssrfErr := security.ValidateSafeOutboundURL(cleanURL); ssrfErr != nil {
			return webhooks.WebhookRecord{}, ssrfErr
		}
	}
	var existingSecret string
	if err := srv.pool.QueryRow(req.Context(), "SELECT COALESCE(secret_key, '') FROM webhooks WHERE id = $1::uuid", hookID).Scan(&existingSecret); err != nil {
		return webhooks.WebhookRecord{}, apperr.NotFound("webhook not found")
	}
	cleanName := strings.TrimSpace(input.Name)
	if cleanName == "" {
		cleanName = strings.TrimSpace(input.Title)
	}
	cleanSecret := auth.SanitizeSecretUpdateValue(input.SecretKey, auth.MaskSecretTail(existingSecret))
	const sqlText = `
UPDATE webhooks
SET name = COALESCE(NULLIF($1, ''), name),
    payload_url = COALESCE(NULLIF($2, ''), payload_url),
    secret_key = CASE WHEN $3 <> '' THEN $3 ELSE secret_key END,
    is_ssl_verify = COALESCE($4, is_ssl_verify),
    is_enabled = COALESCE($5, is_enabled),
    triggers = CASE WHEN array_length($6::text[], 1) > 0 THEN $6::text[] ELSE triggers END,
    updated_at = NOW()
WHERE id = $7::uuid
RETURNING id::text, name, payload_url, secret_key <> '', is_ssl_verify, is_enabled, triggers, created_by::text, created_at, updated_at`
	var rec webhooks.WebhookRecord
	if err := srv.pool.QueryRow(req.Context(), sqlText,
		cleanName, cleanURL, cleanSecret, input.IsSSLVerify, input.IsEnabled, input.Triggers, hookID,
	).Scan(
		&rec.ID, &rec.Name, &rec.PayloadURL, &rec.HasSecret, &rec.IsSSLVerify,
		&rec.IsEnabled, &rec.Triggers, &rec.CreatedBy, &rec.CreatedAt, &rec.UpdatedAt,
	); err != nil {
		return webhooks.WebhookRecord{}, apperr.NotFound("webhook not found")
	}
	return rec, nil
}

func (srv *Server) handleGetWebhookDeliveryDetail(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	if !access.ResolvePortalCapabilities(caller.PortalType).CanManagePortal {
		writeAppError(writer, apperr.Forbidden("only owner or admin can inspect webhook deliveries"))
		return
	}
	delivID, err := strconv.ParseInt(req.PathValue("deliveryId"), 10, 64)
	if err != nil {
		writeAppError(writer, apperr.BadRequest("invalid deliveryId"))
		return
	}
	var triggerName, respBody string
	var status, durationMs int
	var reqHeaders, reqBody []byte
	const sqlText = `SELECT trigger_name, request_headers, request_body, response_status, response_body, duration_ms FROM webhook_deliveries WHERE id = $1`
	if err := srv.pool.QueryRow(req.Context(), sqlText, delivID).Scan(&triggerName, &reqHeaders, &reqBody, &status, &respBody, &durationMs); err != nil {
		writeAppError(writer, apperr.NotFound("delivery record not found"))
		return
	}
	writeJSONSuccess(writer, http.StatusOK, map[string]any{
		"id":             delivID,
		"triggerName":    triggerName,
		"requestHeaders": webhooks.RedactWebhookHeadersJSON(reqHeaders),
		"requestBody":    string(reqBody),
		"responseStatus": status,
		"responseBody":   respBody,
		"durationMs":     durationMs,
	})
}
