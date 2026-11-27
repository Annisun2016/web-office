package httpapi

import (
	"context"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"time"

	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/auth"
)

const HEALTH_PING_TIMEOUT = 3 * time.Second

func (srv *Server) handleHealthCheck(writer http.ResponseWriter, req *http.Request) {
	if !srv.probeDatabaseHealthy(req.Context()) {
		writeProbeUnavailable(writer, req.Method, "database connectivity check failed")
		return
	}
	writeProbeOK(writer, req.Method, "ok")
}

func (srv *Server) handleReadinessCheck(writer http.ResponseWriter, req *http.Request) {
	if srv.restoringFlag.Load() {
		writeProbeUnavailable(writer, req.Method, "portal is restoring from backup")
		return
	}
	if !srv.probeDatabaseHealthy(req.Context()) {
		writeProbeUnavailable(writer, req.Method, "database connectivity check failed")
		return
	}
	writeProbeOK(writer, req.Method, "ready")
}

func (srv *Server) probeDatabaseHealthy(parentCtx context.Context) bool {
	if srv.pool == nil {
		return false
	}
	pingCtx, cancel := context.WithTimeout(parentCtx, HEALTH_PING_TIMEOUT)
	defer cancel()
	if err := srv.pool.Ping(pingCtx); err != nil {
		slog.Warn("health probe database ping failed", "err", err)
		return false
	}
	return true
}

func writeProbeOK(writer http.ResponseWriter, method string, statusLabel string) {
	if method == http.MethodHead {
		writer.Header().Set("Content-Type", "application/json; charset=utf-8")
		writer.WriteHeader(http.StatusOK)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, map[string]any{
		"status": statusLabel,
		"db":     "healthy",
	})
}

func writeProbeUnavailable(writer http.ResponseWriter, method string, message string) {
	if method == http.MethodHead {
		writer.Header().Set("Content-Type", "application/json; charset=utf-8")
		writer.WriteHeader(http.StatusServiceUnavailable)
		return
	}
	writeAppError(writer, apperr.New("SERVICE_UNAVAILABLE", http.StatusServiceUnavailable, message))
}

func (srv *Server) handleBootstrapStatus(writer http.ResponseWriter, req *http.Request) {
	status, err := srv.authSvc.GetBootstrapPublicView(req.Context())
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, status)
}

func (srv *Server) handleWizardSetup(writer http.ResponseWriter, req *http.Request) {
	var input auth.WizardSetupInput
	if err := decodeJSONBody(writer, req, &input); err != nil {
		writeAppError(writer, err)
		return
	}
	loginRes, err := srv.authSvc.SetupWizardOwner(req.Context(), input, extractClientIP(req), req.UserAgent())
	if err != nil {
		writeAppError(writer, err)
		return
	}
	srv.InvalidateIPWhitelistCache()
	srv.refreshFrameAncestorsCSPCache(req.Context())
	setSessionCookie(writer, srv.cfg.CookieName, srv.cfg.IsSecureCookie, loginRes)
	writeJSONSuccess(writer, http.StatusCreated, loginRes)
}

func (srv *Server) handleGetPortalSettings(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	settings, err := srv.authSvc.GetPortalSettings(req.Context(), caller)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, settings)
}

func (srv *Server) handleUpdatePortalSettings(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	var patch auth.PortalSettingsPatch
	if err := decodeJSONBody(writer, req, &patch); err != nil {
		writeAppError(writer, err)
		return
	}
	updated, revokedUserIDs, err := srv.authSvc.UpdatePortalSettingsWithRevokedUsers(req.Context(), caller, patch, extractClientIP(req))
	if err != nil {
		writeAppError(writer, err)
		return
	}
	for i := 0; i < len(revokedUserIDs); i++ {
		srv.disconnectAllUserSessionsRealtime(revokedUserIDs[i], "portal_force_tfa_enabled")
	}
	srv.InvalidateIPWhitelistCache()
	srv.refreshFrameAncestorsCSPCache(req.Context())
	writeJSONSuccess(writer, http.StatusOK, updated)
}

func (srv *Server) handleLoginPassword(writer http.ResponseWriter, req *http.Request) {
	var input auth.LoginInput
	if err := decodeJSONBody(writer, req, &input); err != nil {
		writeAppError(writer, err)
		return
	}
	loginRes, err := srv.authSvc.LoginWithPassword(req.Context(), input, extractClientIP(req), req.UserAgent())
	if err != nil {
		writeAppError(writer, err)
		return
	}
	if !loginRes.ShouldRequireTFA {
		setSessionCookie(writer, srv.cfg.CookieName, srv.cfg.IsSecureCookie, loginRes)
	}
	writeJSONSuccess(writer, http.StatusOK, loginRes)
}

func (srv *Server) handleLoginTFA(writer http.ResponseWriter, req *http.Request) {
	var input auth.TFALoginInput
	if err := decodeJSONBody(writer, req, &input); err != nil {
		writeAppError(writer, err)
		return
	}
	loginRes, err := srv.authSvc.VerifyTFALogin(req.Context(), input, extractClientIP(req), req.UserAgent())
	if err != nil {
		writeAppError(writer, err)
		return
	}
	setSessionCookie(writer, srv.cfg.CookieName, srv.cfg.IsSecureCookie, loginRes)
	writeJSONSuccess(writer, http.StatusOK, loginRes)
}

func (srv *Server) handleCompleteTFAEnrollment(writer http.ResponseWriter, req *http.Request) {
	var input auth.TFAEnrollCompleteInput
	if err := decodeJSONBody(writer, req, &input); err != nil {
		writeAppError(writer, err)
		return
	}
	loginRes, err := srv.authSvc.CompleteTFAEnrollmentLogin(req.Context(), input, extractClientIP(req), req.UserAgent())
	if err != nil {
		writeAppError(writer, err)
		return
	}
	setSessionCookie(writer, srv.cfg.CookieName, srv.cfg.IsSecureCookie, loginRes)
	writeJSONSuccess(writer, http.StatusOK, loginRes)
}

func (srv *Server) handleLogout(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	if err := srv.authSvc.LogoutCurrentSession(req.Context(), caller, extractClientIP(req), req.UserAgent()); err != nil {
		writeAppError(writer, err)
		return
	}
	if caller.SessionID != "" {
		if srv.collabHub != nil {
			srv.collabHub.DisconnectBySessionID(caller.SessionID, "session_logged_out")
		}
		if srv.workspaceHub != nil {
			srv.workspaceHub.BroadcastLogoutBySessionID(caller.SessionID, "session_logged_out")
		}
	}
	clearSessionCookie(writer, srv.cfg.CookieName, srv.cfg.IsSecureCookie)
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"loggedOut": true})
}

func (srv *Server) handleGetMe(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	profile, err := srv.authSvc.GetMyProfile(req.Context(), caller)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, profile)
}

func (srv *Server) handleListLoginEvents(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	events, err := srv.authSvc.ListLoginEvents(req.Context(), caller)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, events)
}

func (srv *Server) handleListAuditEvents(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	limitVal := 200
	if rawLimit := req.URL.Query().Get("limit"); rawLimit != "" {
		if parsed, err := strconv.Atoi(rawLimit); err == nil && parsed > 0 {
			limitVal = parsed
		}
	}
	filter := auth.AuditQueryFilter{
		Query: req.URL.Query().Get("q"),
		Limit: limitVal,
	}
	events, err := srv.authSvc.ListAuditEvents(req.Context(), caller, filter)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, events)
}

func (srv *Server) handleCSPOriginCheck(writer http.ResponseWriter, req *http.Request) {
	origin := req.URL.Query().Get("origin")
	selfOrigin := resolveRequestSelfOrigin(req)
	isAllowed, frameAncestors, err := srv.authSvc.CheckCSPEmbedOrigin(req.Context(), origin, selfOrigin)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writer.Header().Set("Content-Security-Policy", "frame-ancestors "+frameAncestors)
	writeJSONSuccess(writer, http.StatusOK, map[string]any{
		"isAllowed":      isAllowed,
		"frameAncestors": frameAncestors,
	})
}

func resolveRequestSelfOrigin(req *http.Request) string {
	host := strings.TrimSpace(req.Host)
	if host == "" {
		return ""
	}
	scheme := "http"
	if req.TLS != nil || strings.EqualFold(strings.TrimSpace(req.Header.Get("X-Forwarded-Proto")), "https") {
		scheme = "https"
	}
	return scheme + "://" + host
}
