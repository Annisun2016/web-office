package httpapi

import (
	"context"
	"crypto/tls"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"

	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/auth"
	"weboffice/docspace-server/internal/security"
)

type authProviderView struct {
	ID                string    `json:"id"`
	Protocol          string    `json:"protocol"`
	DisplayName       string    `json:"displayName"`
	IssuerOrHost      string    `json:"issuerOrHost"`
	ClientIDOrBindDN  string    `json:"clientIdOrBindDn"`
	HasSecret         bool      `json:"hasSecret"`
	CallbackOrBaseDN  string    `json:"callbackOrBaseDn"`
	IsEnabled         bool      `json:"isEnabled"`
	LastStatus        string    `json:"lastStatus"`
	CreatedAt         time.Time `json:"createdAt"`
}

type upsertAuthProviderInput struct {
	Protocol         string `json:"protocol"`
	DisplayName      string `json:"displayName"`
	IssuerOrHost     string `json:"issuerOrHost"`
	ClientIDOrBindDN string `json:"clientIdOrBindDn"`
	ClientSecret     string `json:"clientSecret"`
	CallbackOrBaseDN string `json:"callbackOrBaseDn"`
	IsEnabled        *bool  `json:"isEnabled"`
}

type dataImportJobView struct {
	ID            string    `json:"id"`
	SourceType    string    `json:"sourceType"`
	FileName      string    `json:"fileName"`
	ImportedUsers int       `json:"importedUsers"`
	ImportedFiles int       `json:"importedFiles"`
	SkippedCount  int       `json:"skippedCount"`
	Status        string    `json:"status"`
	SummaryText   string    `json:"summaryText"`
	CreatedAt     time.Time `json:"createdAt"`
}

type workspacePluginView struct {
	ID          string    `json:"id"`
	PluginKey   string    `json:"pluginKey"`
	Name        string    `json:"name"`
	Version     string    `json:"version"`
	Description string    `json:"description"`
	EntryURL    string    `json:"entryUrl"`
	MountPoint  string    `json:"mountPoint"`
	IsEnabled   bool      `json:"isEnabled"`
	CreatedAt   time.Time `json:"createdAt"`
}

type upsertPluginInput struct {
	PluginKey   string `json:"pluginKey"`
	Name        string `json:"name"`
	Version     string `json:"version"`
	Description string `json:"description"`
	EntryURL    string `json:"entryUrl"`
	MountPoint  string `json:"mountPoint"`
	IsEnabled   *bool  `json:"isEnabled"`
}

func (srv *Server) handleListPublicSSOProviders(writer http.ResponseWriter, req *http.Request) {
	rows, err := srv.pool.Query(req.Context(), `
SELECT id::text, protocol, display_name, issuer_or_host
FROM auth_providers
WHERE is_enabled = TRUE AND protocol IN ('oidc', 'saml')
ORDER BY created_at ASC`)
	if err != nil {
		writeAppError(writer, apperr.Internal("httpapi.handleListPublicSSOProviders query", err))
		return
	}
	defer rows.Close()
	out := make([]map[string]string, 0)
	for rows.Next() {
		var id, proto, name, issuer string
		if rows.Scan(&id, &proto, &name, &issuer) == nil {
			out = append(out, map[string]string{
				"id": id, "protocol": proto, "displayName": name, "issuerOrHost": issuer,
			})
		}
	}
	writeJSONSuccess(writer, http.StatusOK, out)
}

func (srv *Server) handleListAdminAuthProviders(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	if !access.ResolvePortalCapabilities(caller.PortalType).CanManagePortal {
		writeAppError(writer, apperr.Forbidden("only portal owner or admin can view auth providers"))
		return
	}
	rows, err := srv.pool.Query(req.Context(), `
SELECT id::text, protocol, display_name, issuer_or_host, client_id_or_bind_dn, client_secret, callback_or_base_dn, is_enabled, last_status, created_at
FROM auth_providers ORDER BY created_at DESC`)
	if err != nil {
		writeAppError(writer, apperr.Internal("httpapi.handleListAdminAuthProviders query", err))
		return
	}
	defer rows.Close()
	out := make([]authProviderView, 0)
	for rows.Next() {
		var item authProviderView
		var secret string
		if scanErr := rows.Scan(&item.ID, &item.Protocol, &item.DisplayName, &item.IssuerOrHost, &item.ClientIDOrBindDN, &secret, &item.CallbackOrBaseDN, &item.IsEnabled, &item.LastStatus, &item.CreatedAt); scanErr != nil {
			writeAppError(writer, apperr.Internal("httpapi.handleListAdminAuthProviders scan", scanErr))
			return
		}
		item.HasSecret = strings.TrimSpace(secret) != ""
		out = append(out, item)
	}
	writeJSONSuccess(writer, http.StatusOK, out)
}

func (srv *Server) handleCreateAuthProvider(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	if !access.ResolvePortalCapabilities(caller.PortalType).CanManagePortal {
		writeAppError(writer, apperr.Forbidden("only portal owner or admin can create auth providers"))
		return
	}
	var input upsertAuthProviderInput
	if err := decodeJSONBody(writer, req, &input); err != nil {
		writeAppError(writer, err)
		return
	}
	proto, validErr := validateAuthProviderInput(input)
	if validErr != nil {
		writeAppError(writer, validErr)
		return
	}
	if strings.TrimSpace(input.ClientSecret) != "" && auth.IsMaskedSecretPlaceholder(input.ClientSecret) {
		writeAppError(writer, apperr.BadRequest("clientSecret must not be a masked placeholder"))
		return
	}
	enabled := input.IsEnabled == nil || *input.IsEnabled
	var rec authProviderView
	const sqlText = `
INSERT INTO auth_providers (protocol, display_name, issuer_or_host, client_id_or_bind_dn, client_secret, callback_or_base_dn, is_enabled, created_by)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8::uuid)
RETURNING id::text, protocol, display_name, issuer_or_host, client_id_or_bind_dn, callback_or_base_dn, is_enabled, last_status, created_at`
	if err := srv.pool.QueryRow(req.Context(), sqlText,
		proto, strings.TrimSpace(input.DisplayName), strings.TrimSpace(input.IssuerOrHost),
		strings.TrimSpace(input.ClientIDOrBindDN), strings.TrimSpace(input.ClientSecret),
		strings.TrimSpace(input.CallbackOrBaseDN), enabled, caller.UserID,
	).Scan(&rec.ID, &rec.Protocol, &rec.DisplayName, &rec.IssuerOrHost, &rec.ClientIDOrBindDN, &rec.CallbackOrBaseDN, &rec.IsEnabled, &rec.LastStatus, &rec.CreatedAt); err != nil {
		writeAppError(writer, apperr.Internal("httpapi.handleCreateAuthProvider insert", err))
		return
	}
	rec.HasSecret = strings.TrimSpace(input.ClientSecret) != ""
	writeJSONSuccess(writer, http.StatusCreated, rec)
}

func validateAuthProviderInput(input upsertAuthProviderInput) (string, error) {
	proto := strings.ToLower(strings.TrimSpace(input.Protocol))
	if proto != "oidc" && proto != "saml" && proto != "ldap" {
		return "", apperr.BadRequest("protocol must be oidc, saml, or ldap")
	}
	if strings.TrimSpace(input.DisplayName) == "" || strings.TrimSpace(input.IssuerOrHost) == "" {
		return "", apperr.BadRequest("displayName and issuerOrHost are required")
	}
	if err := validateAuthProviderEndpointByProtocol(proto, input.IssuerOrHost, input.CallbackOrBaseDN); err != nil {
		return "", err
	}
	return proto, nil
}

func validateAuthProviderEndpointByProtocol(proto string, issuerOrHost string, callbackOrBaseDN string) error {
	cleanProto := strings.ToLower(strings.TrimSpace(proto))
	cleanTarget := strings.TrimSpace(issuerOrHost)
	if cleanTarget != "" {
		if cleanProto == "ldap" {
			if _, _, _, err := security.ParseAndValidateSafeLDAPEndpoint(cleanTarget); err != nil {
				return err
			}
		} else {
			if err := security.ValidateSafeHTTPSOutboundURL(cleanTarget); err != nil {
				return err
			}
		}
	}
	cleanCallback := strings.TrimSpace(callbackOrBaseDN)
	if cleanProto != "ldap" && cleanCallback != "" {
		if strings.HasPrefix(cleanCallback, "/") {
			if _, relErr := sanitizeRelativeSSOCallbackPath(cleanCallback); relErr != nil {
				return relErr
			}
			return nil
		}
		if containsControlChars(cleanCallback) {
			return apperr.BadRequest("OIDC/SAML callback URL contains forbidden control characters")
		}
		parsedCB, parseErr := url.Parse(cleanCallback)
		if parseErr != nil || !strings.EqualFold(parsedCB.Scheme, "https") || parsedCB.Hostname() == "" || parsedCB.User != nil {
			return apperr.BadRequest("OIDC/SAML callback URL must use https:// scheme")
		}
	}
	return nil
}

func (srv *Server) handleUpdateAuthProvider(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	if !access.ResolvePortalCapabilities(caller.PortalType).CanManagePortal {
		writeAppError(writer, apperr.Forbidden("only portal owner or admin can update auth providers"))
		return
	}
	providerID := req.PathValue("providerId")
	var input upsertAuthProviderInput
	if err := decodeJSONBody(writer, req, &input); err != nil {
		writeAppError(writer, err)
		return
	}
	var existingProto, existingSecret string
	const selSQL = "SELECT protocol, COALESCE(client_secret, '') FROM auth_providers WHERE id = $1::uuid"
	if err := srv.pool.QueryRow(req.Context(), selSQL, providerID).Scan(&existingProto, &existingSecret); err != nil {
		writeAppError(writer, apperr.NotFound("auth provider not found"))
		return
	}
	if err := validateAuthProviderEndpointByProtocol(existingProto, input.IssuerOrHost, input.CallbackOrBaseDN); err != nil {
		writeAppError(writer, err)
		return
	}
	input.ClientSecret = auth.SanitizeSecretUpdateValue(input.ClientSecret, auth.MaskSecretTail(existingSecret))
	srv.persistAuthProviderPatch(writer, req, providerID, input)
}

func (srv *Server) persistAuthProviderPatch(writer http.ResponseWriter, req *http.Request, providerID string, input upsertAuthProviderInput) {
	var rec authProviderView
	var secret string
	const sqlText = `
UPDATE auth_providers
SET display_name = COALESCE(NULLIF($1, ''), display_name),
    issuer_or_host = COALESCE(NULLIF($2, ''), issuer_or_host),
    client_id_or_bind_dn = CASE WHEN $3 <> '' THEN $3 ELSE client_id_or_bind_dn END,
    client_secret = CASE WHEN $4 <> '' THEN $4 ELSE client_secret END,
    callback_or_base_dn = CASE WHEN $5 <> '' THEN $5 ELSE callback_or_base_dn END,
    is_enabled = COALESCE($6, is_enabled),
    updated_at = NOW()
WHERE id = $7::uuid
RETURNING id::text, protocol, display_name, issuer_or_host, client_id_or_bind_dn, client_secret, callback_or_base_dn, is_enabled, last_status, created_at`
	if err := srv.pool.QueryRow(req.Context(), sqlText,
		strings.TrimSpace(input.DisplayName), strings.TrimSpace(input.IssuerOrHost),
		strings.TrimSpace(input.ClientIDOrBindDN), strings.TrimSpace(input.ClientSecret),
		strings.TrimSpace(input.CallbackOrBaseDN), input.IsEnabled, providerID,
	).Scan(&rec.ID, &rec.Protocol, &rec.DisplayName, &rec.IssuerOrHost, &rec.ClientIDOrBindDN, &secret, &rec.CallbackOrBaseDN, &rec.IsEnabled, &rec.LastStatus, &rec.CreatedAt); err != nil {
		writeAppError(writer, apperr.NotFound("auth provider not found"))
		return
	}
	rec.HasSecret = strings.TrimSpace(secret) != ""
	writeJSONSuccess(writer, http.StatusOK, rec)
}

func (srv *Server) handleDeleteAuthProvider(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	if !access.ResolvePortalCapabilities(caller.PortalType).CanManagePortal {
		writeAppError(writer, apperr.Forbidden("only portal owner or admin can delete auth providers"))
		return
	}
	tag, err := srv.pool.Exec(req.Context(), "DELETE FROM auth_providers WHERE id = $1::uuid", req.PathValue("providerId"))
	if err != nil {
		writeAppError(writer, apperr.Internal("httpapi.handleDeleteAuthProvider delete", err))
		return
	}
	if tag.RowsAffected() == 0 {
		writeAppError(writer, apperr.NotFound("auth provider not found"))
		return
	}
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"deleted": true})
}

func (srv *Server) handleTestAuthProvider(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	if !access.ResolvePortalCapabilities(caller.PortalType).CanManagePortal {
		writeAppError(writer, apperr.Forbidden("only portal owner or admin can test auth providers"))
		return
	}
	providerID := req.PathValue("providerId")
	var proto, issuerOrHost string
	if err := srv.pool.QueryRow(req.Context(), "SELECT protocol, issuer_or_host FROM auth_providers WHERE id = $1::uuid", providerID).Scan(&proto, &issuerOrHost); err != nil {
		writeAppError(writer, apperr.NotFound("auth provider not found"))
		return
	}
	if err := validateAuthProviderEndpointByProtocol(proto, issuerOrHost, ""); err != nil {
		writeAppError(writer, err)
		return
	}
	statusLabel := probeEnterpriseAuthEndpoint(req.Context(), proto, issuerOrHost)
	if _, updErr := srv.pool.Exec(req.Context(), "UPDATE auth_providers SET last_status = $1, updated_at = NOW() WHERE id = $2::uuid", statusLabel, providerID); updErr != nil {
		writeAppError(writer, apperr.Internal("httpapi.handleTestAuthProvider update status", updErr))
		return
	}
	srv.recordAuditSafe(req.Context(), caller, "enterprise.auth_provider.test", "auth_provider", providerID, "", extractClientIP(req), map[string]any{
		"protocol": proto, "status": statusLabel,
	})
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"status": statusLabel})
}

func (srv *Server) handleSyncLdapProvider(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	if !access.ResolvePortalCapabilities(caller.PortalType).CanManagePortal {
		writeAppError(writer, apperr.Forbidden("only owner or admin can probe LDAP directory"))
		return
	}
	providerID := req.PathValue("providerId")
	var proto, rawTarget string
	if err := srv.pool.QueryRow(req.Context(), "SELECT protocol, issuer_or_host FROM auth_providers WHERE id = $1::uuid", providerID).Scan(&proto, &rawTarget); err != nil {
		writeAppError(writer, apperr.NotFound("LDAP provider not found"))
		return
	}
	if strings.ToLower(strings.TrimSpace(proto)) != "ldap" {
		writeAppError(writer, apperr.BadRequest("target auth provider protocol is not ldap"))
		return
	}
	hostOnly, portNum, useTLS, validErr := security.ParseAndValidateSafeLDAPEndpoint(rawTarget)
	if validErr != nil {
		srv.recordAuditSafe(req.Context(), caller, "enterprise.ldap.sync_blocked", "auth_provider", providerID, "", extractClientIP(req), map[string]any{
			"target": rawTarget, "reason": validErr.Error(),
		})
		writeAppError(writer, validErr)
		return
	}
	status := probeValidatedLDAPHost(req.Context(), hostOnly, portNum, useTLS)
	if _, updErr := srv.pool.Exec(req.Context(), "UPDATE auth_providers SET last_status = $1, updated_at = NOW() WHERE id = $2::uuid", status, providerID); updErr != nil {
		writeAppError(writer, apperr.Internal("httpapi.handleSyncLdapProvider update status", updErr))
		return
	}
	srv.recordAuditSafe(req.Context(), caller, "enterprise.ldap.sync", "auth_provider", providerID, "", extractClientIP(req), map[string]any{
		"host": hostOnly, "port": portNum, "useTls": useTLS, "status": status,
	})
	writeJSONSuccess(writer, http.StatusOK, map[string]any{
		"status":      status,
		"syncedUsers": 0,
		"message":     fmt.Sprintf("已完成目录源 %s:%d 端点连通性探测（状态：%s）；当前仅执行网络连通性检测，批量导入成员请使用 CSV 导入功能。", hostOnly, portNum, status),
	})
}

func probeValidatedLDAPHost(ctx context.Context, hostOnly string, portNum int, useTLS bool) string {
	conn, err := security.DialSafeOutboundTCP(ctx, hostOnly, portNum, 5*time.Second)
	if err != nil {
		return "unreachable"
	}
	if useTLS {
		tlsConn := tls.Client(conn, &tls.Config{ServerName: hostOnly, MinVersion: tls.VersionTLS12})
		if hsErr := tlsConn.HandshakeContext(ctx); hsErr != nil {
			if closeErr := conn.Close(); closeErr != nil {
				return "tls_failed"
			}
			return "tls_failed"
		}
		if closeErr := tlsConn.Close(); closeErr != nil {
			return "connected"
		}
		return "connected"
	}
	if closeErr := conn.Close(); closeErr != nil {
		return "connected"
	}
	return "connected"
}

func probeEnterpriseAuthEndpoint(ctx context.Context, proto string, target string) string {
	cleanProto := strings.ToLower(strings.TrimSpace(proto))
	if cleanProto == "ldap" {
		hostOnly, portNum, useTLS, err := security.ParseAndValidateSafeLDAPEndpoint(target)
		if err != nil {
			return "invalid_addr"
		}
		return probeValidatedLDAPHost(ctx, hostOnly, portNum, useTLS)
	}
	if err := security.ValidateSafeHTTPSOutboundURL(target); err != nil {
		return "invalid_url"
	}
	probeURL := strings.TrimRight(strings.TrimSpace(target), "/")
	if cleanProto == "oidc" && !strings.Contains(probeURL, ".well-known") {
		probeURL += "/.well-known/openid-configuration"
	}
	reqCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	httpReq, err := http.NewRequestWithContext(reqCtx, http.MethodGet, probeURL, nil)
	if err != nil {
		return "invalid_url"
	}
	resp, err := security.NewSafeOutboundHTTPClient(8 * time.Second).Do(httpReq)
	if err != nil {
		return "unreachable"
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 200 && resp.StatusCode < 400 {
		return "connected"
	}
	return "http_" + resp.Status
}

func (srv *Server) handleListDataImports(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	if !access.ResolvePortalCapabilities(caller.PortalType).CanManagePortal {
		writeAppError(writer, apperr.Forbidden("only portal owner or admin can view data imports"))
		return
	}
	rows, err := srv.pool.Query(req.Context(), `
SELECT id::text, source_type, file_name, imported_users, imported_files, skipped_count, status, summary_text, created_at
FROM data_import_jobs ORDER BY created_at DESC LIMIT 30`)
	if err != nil {
		writeAppError(writer, apperr.Internal("httpapi.handleListDataImports query", err))
		return
	}
	defer rows.Close()
	items := make([]dataImportJobView, 0)
	for rows.Next() {
		var rec dataImportJobView
		if scanErr := rows.Scan(&rec.ID, &rec.SourceType, &rec.FileName, &rec.ImportedUsers, &rec.ImportedFiles, &rec.SkippedCount, &rec.Status, &rec.SummaryText, &rec.CreatedAt); scanErr != nil {
			writeAppError(writer, apperr.Internal("httpapi.handleListDataImports scan", scanErr))
			return
		}
		items = append(items, rec)
	}
	writeJSONSuccess(writer, http.StatusOK, items)
}

func (srv *Server) handleImportCSVUsers(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	if !access.ResolvePortalCapabilities(caller.PortalType).CanManagePortal {
		writeAppError(writer, apperr.Forbidden("only portal owner or admin can import data"))
		return
	}
	var input struct {
		FileName string `json:"fileName"`
		CSVText  string `json:"csvText"`
	}
	if err := decodeJSONBody(writer, req, &input); err != nil {
		writeAppError(writer, err)
		return
	}
	imported, skipped, creds, rowErrs, batchErr := srv.executeCSVUserBatchImport(req.Context(), caller, input.CSVText, extractClientIP(req))
	if batchErr != nil {
		writeAppError(writer, batchErr)
		return
	}
	fileName := strings.TrimSpace(input.FileName)
	if fileName == "" {
		fileName = "users_import.csv"
	}
	summary := fmt.Sprintf("Imported %d, skipped %d", imported, skipped)
	res := csvImportExecutionResult{Credentials: creds, Errors: rowErrs, ImportedCount: imported}
	const insertSQL = `
INSERT INTO data_import_jobs (source_type, file_name, imported_users, imported_files, skipped_count, status, summary_text, created_by)
VALUES ('csv_users', $1, $2, 0, $3, 'completed', $4, $5::uuid)
RETURNING id::text, source_type, file_name, imported_users, imported_files, skipped_count, status, summary_text, created_at`
	if err := srv.pool.QueryRow(req.Context(), insertSQL, fileName, imported, skipped, summary, caller.UserID).Scan(
		&res.ID, &res.SourceType, &res.FileName, &res.ImportedUsers, &res.ImportedFiles, &res.SkippedCount, &res.Status, &res.SummaryText, &res.CreatedAt,
	); err != nil {
		writeAppError(writer, apperr.Internal("httpapi.handleImportCSVUsers insert", err))
		return
	}
	writeJSONSuccess(writer, http.StatusCreated, res)
}

func (srv *Server) handleListPlugins(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	if caller.PortalType == access.PORTAL_GUEST {
		writeJSONSuccess(writer, http.StatusOK, []workspacePluginView{})
		return
	}
	isAdmin := access.ResolvePortalCapabilities(caller.PortalType).CanManagePortal
	rows, err := srv.pool.Query(req.Context(), `
SELECT id::text, plugin_key, name, version, description, entry_url, mount_point, is_enabled, created_at
FROM workspace_plugins
WHERE ($1 = TRUE OR is_enabled = TRUE)
ORDER BY created_at DESC`, isAdmin)
	if err != nil {
		writeAppError(writer, apperr.Internal("httpapi.handleListPlugins query", err))
		return
	}
	defer rows.Close()
	out := make([]workspacePluginView, 0)
	for rows.Next() {
		var item workspacePluginView
		if scanErr := rows.Scan(&item.ID, &item.PluginKey, &item.Name, &item.Version, &item.Description, &item.EntryURL, &item.MountPoint, &item.IsEnabled, &item.CreatedAt); scanErr != nil {
			writeAppError(writer, apperr.Internal("httpapi.handleListPlugins scan", scanErr))
			return
		}
		out = append(out, item)
	}
	writeJSONSuccess(writer, http.StatusOK, out)
}

func (srv *Server) handleCreatePlugin(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	if !access.ResolvePortalCapabilities(caller.PortalType).CanManagePortal {
		writeAppError(writer, apperr.Forbidden("only portal owner or admin can install plugins"))
		return
	}
	var input upsertPluginInput
	if err := decodeJSONBody(writer, req, &input); err != nil {
		writeAppError(writer, err)
		return
	}
	key, name, entryURL, mount, ver, validErr := normalizePluginCreateInput(input)
	if validErr != nil {
		writeAppError(writer, validErr)
		return
	}
	enabled := input.IsEnabled == nil || *input.IsEnabled
	var rec workspacePluginView
	const sqlText = `
INSERT INTO workspace_plugins (plugin_key, name, version, description, entry_url, mount_point, is_enabled, created_by)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8::uuid)
RETURNING id::text, plugin_key, name, version, description, entry_url, mount_point, is_enabled, created_at`
	if err := srv.pool.QueryRow(req.Context(), sqlText,
		key, name, ver, strings.TrimSpace(input.Description), entryURL, mount, enabled, caller.UserID,
	).Scan(&rec.ID, &rec.PluginKey, &rec.Name, &rec.Version, &rec.Description, &rec.EntryURL, &rec.MountPoint, &rec.IsEnabled, &rec.CreatedAt); err != nil {
		writeAppError(writer, apperr.Conflict("plugin key already exists or invalid payload"))
		return
	}
	writeJSONSuccess(writer, http.StatusCreated, rec)
}

func normalizePluginCreateInput(input upsertPluginInput) (string, string, string, string, string, error) {
	key, name, rawEntry := strings.TrimSpace(input.PluginKey), strings.TrimSpace(input.Name), strings.TrimSpace(input.EntryURL)
	if key == "" || name == "" || rawEntry == "" {
		return "", "", "", "", "", apperr.BadRequest("pluginKey, name, and entryUrl are required")
	}
	entryURL, urlErr := validateSafePluginEntryURL(rawEntry)
	if urlErr != nil {
		return "", "", "", "", "", urlErr
	}
	mount := strings.TrimSpace(input.MountPoint)
	if mount != "sidebar" && mount != "toolbar" && mount != "context_menu" && mount != "editor" {
		mount = "sidebar"
	}
	ver := strings.TrimSpace(input.Version)
	if ver == "" {
		ver = "1.0.0"
	}
	return key, name, entryURL, mount, ver, nil
}

func (srv *Server) handleUpdatePlugin(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	if !access.ResolvePortalCapabilities(caller.PortalType).CanManagePortal {
		writeAppError(writer, apperr.Forbidden("only portal owner or admin can update plugins"))
		return
	}
	var input upsertPluginInput
	if err := decodeJSONBody(writer, req, &input); err != nil {
		writeAppError(writer, err)
		return
	}
	cleanEntry := strings.TrimSpace(input.EntryURL)
	if cleanEntry != "" {
		validatedEntry, urlErr := validateSafePluginEntryURL(cleanEntry)
		if urlErr != nil {
			writeAppError(writer, urlErr)
			return
		}
		cleanEntry = validatedEntry
	}
	cleanMount, mountErr := validateOptionalPluginMountPoint(input.MountPoint)
	if mountErr != nil {
		writeAppError(writer, mountErr)
		return
	}
	srv.persistPluginUpdateRow(writer, req, req.PathValue("pluginId"), input, cleanEntry, cleanMount)
}

func (srv *Server) persistPluginUpdateRow(
	writer http.ResponseWriter,
	req *http.Request,
	pluginID string,
	input upsertPluginInput,
	cleanEntry string,
	cleanMount string,
) {
	var rec workspacePluginView
	const sqlText = `
UPDATE workspace_plugins
SET name = COALESCE(NULLIF($1, ''), name),
    version = COALESCE(NULLIF($2, ''), version),
    description = CASE WHEN $3 <> '' THEN $3 ELSE description END,
    entry_url = COALESCE(NULLIF($4, ''), entry_url),
    mount_point = COALESCE(NULLIF($5, ''), mount_point),
    is_enabled = COALESCE($6, is_enabled),
    updated_at = NOW()
WHERE id = $7::uuid
RETURNING id::text, plugin_key, name, version, description, entry_url, mount_point, is_enabled, created_at`
	if err := srv.pool.QueryRow(req.Context(), sqlText,
		strings.TrimSpace(input.Name), strings.TrimSpace(input.Version), strings.TrimSpace(input.Description),
		cleanEntry, cleanMount, input.IsEnabled, pluginID,
	).Scan(&rec.ID, &rec.PluginKey, &rec.Name, &rec.Version, &rec.Description, &rec.EntryURL, &rec.MountPoint, &rec.IsEnabled, &rec.CreatedAt); err != nil {
		writeAppError(writer, apperr.NotFound("plugin not found"))
		return
	}
	writeJSONSuccess(writer, http.StatusOK, rec)
}

func validateOptionalPluginMountPoint(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", nil
	}
	switch trimmed {
	case "sidebar", "toolbar", "context_menu", "editor":
		return trimmed, nil
	default:
		return "", apperr.BadRequest("mountPoint must be sidebar, toolbar, context_menu, or editor")
	}
}

func (srv *Server) handleDeletePlugin(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	if !access.ResolvePortalCapabilities(caller.PortalType).CanManagePortal {
		writeAppError(writer, apperr.Forbidden("only portal owner or admin can uninstall plugins"))
		return
	}
	tag, err := srv.pool.Exec(req.Context(), "DELETE FROM workspace_plugins WHERE id = $1::uuid", req.PathValue("pluginId"))
	if err != nil {
		writeAppError(writer, apperr.Internal("httpapi.handleDeletePlugin delete", err))
		return
	}
	if tag.RowsAffected() == 0 {
		writeAppError(writer, apperr.NotFound("plugin not found"))
		return
	}
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"deleted": true})
}

func validateSafePluginEntryURL(rawURL string) (string, error) {
	trimmed := strings.TrimSpace(rawURL)
	if trimmed == "" || containsControlChars(trimmed) || strings.ContainsAny(trimmed, " \t") {
		return "", apperr.BadRequest("invalid plugin entryUrl: control characters or spaces are forbidden")
	}
	parsedURL, err := url.Parse(trimmed)
	if err != nil {
		return "", apperr.BadRequest("malformed plugin entryUrl")
	}
	if !strings.EqualFold(parsedURL.Scheme, "http") && !strings.EqualFold(parsedURL.Scheme, "https") {
		return "", apperr.BadRequest("plugin entryUrl must use http:// or https:// scheme")
	}
	if parsedURL.User != nil || strings.Contains(parsedURL.Host, "@") {
		return "", apperr.BadRequest("plugin entryUrl must not contain embedded user credentials")
	}
	hostName := parsedURL.Hostname()
	if !isStrictValidHostIdentifier(hostName) {
		return "", apperr.BadRequest("plugin entryUrl must contain a valid hostname")
	}
	if _, hostErr := sanitizeStrictSSORequestHost(parsedURL.Host); hostErr != nil {
		return "", apperr.BadRequest("plugin entryUrl contains invalid host or port")
	}
	return parsedURL.String(), nil
}
