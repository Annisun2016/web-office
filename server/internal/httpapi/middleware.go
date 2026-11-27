package httpapi

import (
	"context"
	"net/http"
	"strings"

	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/auth"
	"weboffice/docspace-server/internal/vfs"
)

type principalContextKey struct{}

func withPrincipal(ctx context.Context, principal auth.Principal) context.Context {
	return context.WithValue(ctx, principalContextKey{}, principal)
}

func getPrincipalFromContext(ctx context.Context) (auth.Principal, bool) {
	val := ctx.Value(principalContextKey{})
	principal, isOk := val.(auth.Principal)
	return principal, isOk
}

const (
	DEFAULT_PERMISSIONS_POLICY     = "camera=(), microphone=(), geolocation=(), payment=(), usb=()"
	STRICT_TRANSPORT_SECURITY_HEAD = "max-age=31536000; includeSubDomains"
)

// securityHeadersMiddleware 注入防嗅探、权限策略、HSTS 与基于门户配置的动态 CSP frame-ancestors 嵌入防护头。
func (srv *Server) securityHeadersMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(writer http.ResponseWriter, req *http.Request) {
		headers := writer.Header()
		headers.Set("X-Content-Type-Options", "nosniff")
		headers.Set("Referrer-Policy", "strict-origin-when-cross-origin")
		headers.Set("Permissions-Policy", DEFAULT_PERMISSIONS_POLICY)
		headers.Set("X-Permitted-Cross-Domain-Policies", "none")
		if srv.cfg.IsSecureCookie {
			headers.Set("Strict-Transport-Security", STRICT_TRANSPORT_SECURITY_HEAD)
		}
		if !strings.HasPrefix(req.URL.Path, "/api/") && !strings.HasPrefix(req.URL.Path, "/ws/") {
			headers.Set("Content-Security-Policy", srv.resolveFrameAncestorsCSP(req.Context()))
		}
		next.ServeHTTP(writer, req)
	})
}

func (srv *Server) resolveFrameAncestorsCSP(ctx context.Context) string {
	srv.cspCacheMu.RLock()
	cached := srv.cachedCSPHeader
	srv.cspCacheMu.RUnlock()
	if cached != "" {
		return cached
	}
	return srv.refreshFrameAncestorsCSPCache(ctx)
}

func (srv *Server) refreshFrameAncestorsCSPCache(ctx context.Context) string {
	if srv.authSvc != nil && srv.pool != nil {
		directive, err := srv.authSvc.LoadFrameAncestorsDirective(ctx)
		if err == nil && directive != "" {
			srv.cspCacheMu.Lock()
			srv.cachedCSPHeader = directive
			srv.cspCacheMu.Unlock()
			return directive
		}
	}
	if srv.pool == nil {
		return "frame-ancestors 'self'"
	}
	var origins []string
	if err := srv.pool.QueryRow(ctx, "SELECT COALESCE(csp_allowed_origins, ARRAY[]::TEXT[]) FROM portal_settings WHERE singleton_id = 1").Scan(&origins); err != nil {
		return "frame-ancestors 'self'"
	}
	directive := auth.BuildFrameAncestorsDirective(origins)
	srv.cspCacheMu.Lock()
	srv.cachedCSPHeader = directive
	srv.cspCacheMu.Unlock()
	return directive
}

// restoreMaintenanceMiddleware 在整库灾备恢复期间通过 restoreGate 阻断新写请求并排空在途 HTTP 写流。
func (srv *Server) restoreMaintenanceMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(writer http.ResponseWriter, req *http.Request) {
		if !requiresRestoreReadGate(req.Method, req.URL.Path) {
			next.ServeHTTP(writer, req)
			return
		}
		if srv.restoringFlag.Load() || !srv.restoreGate.TryRLock() {
			writeAppError(writer, apperr.New("SERVICE_UNAVAILABLE", http.StatusServiceUnavailable, "portal is restoring from backup; please retry shortly"))
			return
		}
		if srv.restoringFlag.Load() {
			srv.restoreGate.RUnlock()
			writeAppError(writer, apperr.New("SERVICE_UNAVAILABLE", http.StatusServiceUnavailable, "portal is restoring from backup; please retry shortly"))
			return
		}
		defer srv.restoreGate.RUnlock()
		next.ServeHTTP(writer, req)
	})
}

func requiresRestoreReadGate(method string, urlPath string) bool {
	if urlPath == "/api/v1/health" || urlPath == "/api/v1/ready" {
		return false
	}
	if method == http.MethodPost && urlPath == "/api/v1/admin/backups/restore" {
		return false
	}
	if strings.HasPrefix(urlPath, "/api/") || strings.HasPrefix(urlPath, "/ws/") {
		return true
	}
	switch method {
	case http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete:
		return true
	default:
		return false
	}
}

// apiKeyScopesGuardMiddleware 对标 DocSpace ApiKeyScopesHandler：
// 一旦请求通过 Header、Cookie 或 URL Query 携带 sk-... 个人密钥，即使访问公开匿名端点也强制认证并核验路由 Scope 与只读边界；
// 且非 /ws/ 路由在校验 Scope 后禁止以 URL Query 凭证完成 REST 鉴权。
func (srv *Server) apiKeyScopesGuardMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(writer http.ResponseWriter, req *http.Request) {
		rawAPIKey, fromQuery := srv.extractIncomingAPIKeyCandidate(req)
		if rawAPIKey == "" {
			next.ServeHTTP(writer, req)
			return
		}
		principal, err := srv.authSvc.AuthenticateAPIKey(req.Context(), rawAPIKey, extractClientIP(req))
		if err != nil {
			writeAppError(writer, err)
			return
		}
		if guardErr := enforceAPIKeyRouteAndReadOnlyGuard(principal, req.Method, req.URL.Path); guardErr != nil {
			writeAppError(writer, guardErr)
			return
		}
		if fromQuery && !strings.HasPrefix(req.URL.Path, "/ws/") {
			writeAppError(writer, apperr.Unauthorized("query parameter authentication is only allowed for WebSocket handshakes"))
			return
		}
		enrichedReq := req.WithContext(withPrincipal(req.Context(), principal))
		next.ServeHTTP(writer, enrichedReq)
	})
}

func enforceAPIKeyRouteAndReadOnlyGuard(principal auth.Principal, method string, urlPath string) error {
	if !principal.IsAPIKeyAuth {
		return nil
	}
	if access.IsStrictlyReadOnlyAPIKey(principal.APIKeyScopes) && !access.IsReadOnlyEndpoint(method, urlPath) {
		return apperr.Forbidden("read-only API key cannot invoke mutating HTTP method")
	}
	if missingScope, isAllowed := access.VerifyRequestScopes(principal.APIKeyScopes, method, urlPath); !isAllowed {
		return apperr.Forbidden("API key lacks required scope: " + missingScope)
	}
	return nil
}

func (srv *Server) requireAuth(handler func(writer http.ResponseWriter, req *http.Request, caller auth.Principal)) http.HandlerFunc {
	return func(writer http.ResponseWriter, req *http.Request) {
		if existing, hasPrincipal := getPrincipalFromContext(req.Context()); hasPrincipal {
			if guardErr := enforceAPIKeyRouteAndReadOnlyGuard(existing, req.Method, req.URL.Path); guardErr != nil {
				writeAppError(writer, guardErr)
				return
			}
			handler(writer, req, existing)
			return
		}
		rawToken := srv.extractSessionOrBearerToken(req)
		if rawToken == "" {
			writeAppError(writer, apperr.Unauthorized("authentication required"))
			return
		}
		principal, err := srv.authSvc.AuthenticateToken(req.Context(), rawToken, extractClientIP(req))
		if err != nil {
			writeAppError(writer, err)
			return
		}
		if guardErr := enforceAPIKeyRouteAndReadOnlyGuard(principal, req.Method, req.URL.Path); guardErr != nil {
			writeAppError(writer, guardErr)
			return
		}
		enrichedReq := req.WithContext(withPrincipal(req.Context(), principal))
		handler(writer, enrichedReq, principal)
	}
}

func extractBearerToken(req *http.Request) string {
	authHeader := strings.TrimSpace(req.Header.Get("Authorization"))
	if len(authHeader) > 7 && strings.EqualFold(authHeader[:7], "Bearer ") {
		return strings.TrimSpace(authHeader[7:])
	}
	return ""
}

func (srv *Server) extractIncomingAPIKeyCandidate(req *http.Request) (string, bool) {
	if bearer := extractBearerToken(req); strings.HasPrefix(bearer, auth.API_KEY_PREFIX) {
		return bearer, false
	}
	if cookieItem, err := req.Cookie(srv.cfg.CookieName); err == nil {
		cookieVal := strings.TrimSpace(cookieItem.Value)
		if strings.HasPrefix(cookieVal, auth.API_KEY_PREFIX) {
			return cookieVal, false
		}
	}
	query := req.URL.Query()
	for _, key := range []string{"accessToken", "token", "api_key", "apiKey"} {
		if queryVal := strings.TrimSpace(query.Get(key)); strings.HasPrefix(queryVal, auth.API_KEY_PREFIX) {
			return queryVal, true
		}
	}
	return "", false
}

func (srv *Server) extractSessionOrBearerToken(req *http.Request) string {
	if bearer := extractBearerToken(req); bearer != "" {
		return bearer
	}
	cookieItem, err := req.Cookie(srv.cfg.CookieName)
	if err == nil {
		if trimmed := strings.TrimSpace(cookieItem.Value); trimmed != "" {
			return trimmed
		}
	}
	return ""
}

func (srv *Server) buildVFSAccessContext(req *http.Request, caller *auth.Principal) vfs.AccessContext {
	linkTok := firstNonEmptyHeaderOrQuery(
		req,
		[]string{"X-DocSpace-Link-Token", "X-DocSpace-Share-Token"},
		[]string{"linkToken", "shareToken"},
	)
	passTok := firstNonEmptyHeaderOrQuery(
		req,
		[]string{"X-DocSpace-Link-Password-Token"},
		[]string{"linkPasswordToken"},
	)
	plainPass := firstNonEmptyHeaderOrQuery(
		req,
		[]string{"X-DocSpace-Share-Password", "X-DocSpace-Link-Password"},
		[]string{"sharePassword", "linkPassword"},
	)
	if caller == nil {
		return vfs.AccessContext{
			IsAuthenticated:   false,
			LinkToken:         linkTok,
			LinkPasswordToken: passTok,
			LinkPlainPassword: plainPass,
		}
	}
	isAPIKeyRO := caller.IsAPIKeyAuth && !access.HasMatchingScope(caller.APIKeyScopes, access.SCOPE_FILES_WRITE)
	return vfs.AccessContext{
		UserID:            caller.UserID,
		PortalType:        caller.PortalType,
		IsAuthenticated:   true,
		SessionID:         caller.SessionID,
		APIKeyID:          caller.APIKeyID,
		IsAPIKeyReadOnly:  isAPIKeyRO,
		LinkToken:         linkTok,
		LinkPasswordToken: passTok,
		LinkPlainPassword: plainPass,
	}
}

func firstNonEmptyHeaderOrQuery(req *http.Request, headers []string, queryKeys []string) string {
	for _, hdr := range headers {
		if val := strings.TrimSpace(req.Header.Get(hdr)); val != "" {
			return val
		}
	}
	query := req.URL.Query()
	for _, key := range queryKeys {
		if val := strings.TrimSpace(query.Get(key)); val != "" {
			return val
		}
	}
	return ""
}

func (srv *Server) optionalVFSAuth(handler func(writer http.ResponseWriter, req *http.Request, actor vfs.AccessContext)) http.HandlerFunc {
	return func(writer http.ResponseWriter, req *http.Request) {
		if existing, hasPrincipal := getPrincipalFromContext(req.Context()); hasPrincipal {
			if guardErr := enforceAPIKeyRouteAndReadOnlyGuard(existing, req.Method, req.URL.Path); guardErr != nil {
				writeAppError(writer, guardErr)
				return
			}
			handler(writer, req, srv.buildVFSAccessContext(req, &existing))
			return
		}
		rawToken := srv.extractSessionOrBearerToken(req)
		if rawToken == "" {
			handler(writer, req, srv.buildVFSAccessContext(req, nil))
			return
		}
		principal, err := srv.authSvc.AuthenticateToken(req.Context(), rawToken, extractClientIP(req))
		if err != nil {
			writeAppError(writer, err)
			return
		}
		if guardErr := enforceAPIKeyRouteAndReadOnlyGuard(principal, req.Method, req.URL.Path); guardErr != nil {
			writeAppError(writer, guardErr)
			return
		}
		enrichedReq := req.WithContext(withPrincipal(req.Context(), principal))
		handler(writer, enrichedReq, srv.buildVFSAccessContext(enrichedReq, &principal))
	}
}

func (srv *Server) resolveAuditCaller(req *http.Request, actor vfs.AccessContext) auth.Principal {
	if existing, hasPrincipal := getPrincipalFromContext(req.Context()); hasPrincipal {
		return existing
	}
	if !actor.IsAuthenticated || actor.UserID == "" {
		return auth.Principal{}
	}
	var displayName string
	if srv.pool != nil {
		if err := srv.pool.QueryRow(req.Context(), "SELECT display_name FROM users WHERE id = $1::uuid", actor.UserID).Scan(&displayName); err != nil {
			displayName = ""
		}
	}
	return auth.Principal{UserID: actor.UserID, DisplayName: displayName, PortalType: actor.PortalType}
}
