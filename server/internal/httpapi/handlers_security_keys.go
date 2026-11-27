package httpapi

import (
	"net/http"
	"strings"

	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/auth"
)

type tfaSetupPayload struct {
	Password        string `json:"password"`
	CurrentPassword string `json:"currentPassword"`
	OldPassword     string `json:"oldPassword"`
}

type tfaConfirmPayload struct {
	Code            string `json:"code"`
	Password        string `json:"password"`
	CurrentPassword string `json:"currentPassword"`
	OldPassword     string `json:"oldPassword"`
}

type tfaDisablePayload struct {
	TargetUserID string `json:"targetUserId"`
	Password     string `json:"password"`
	Code         string `json:"code"`
}

func rejectAPIKeySecurityManagement(writer http.ResponseWriter, caller auth.Principal) bool {
	if caller.IsAPIKeyAuth {
		writeAppError(writer, apperr.Forbidden("API keys are not allowed to manage account security settings, 2FA, or active sessions"))
		return true
	}
	return false
}

func firstNonEmptyPasswordField(values ...string) string {
	for i := 0; i < len(values); i++ {
		if strings.TrimSpace(values[i]) != "" {
			return values[i]
		}
	}
	return ""
}

func (srv *Server) handleListMySessions(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	sessions, err := srv.authSvc.ListMySessions(req.Context(), caller)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, sessions)
}

func (srv *Server) handleRevokeMySession(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	if rejectAPIKeySecurityManagement(writer, caller) {
		return
	}
	sessionID := req.PathValue("sessionId")
	if err := srv.authSvc.RevokeMySession(req.Context(), caller, sessionID); err != nil {
		writeAppError(writer, err)
		return
	}
	if srv.collabHub != nil {
		srv.collabHub.DisconnectBySessionID(sessionID, "session_revoked")
	}
	if srv.workspaceHub != nil {
		srv.workspaceHub.BroadcastLogoutBySessionID(sessionID, "session_revoked")
	}
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"revoked": true})
}

func (srv *Server) handleRevokeOtherSessions(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	if rejectAPIKeySecurityManagement(writer, caller) {
		return
	}
	revokedCount, err := srv.authSvc.RevokeOtherSessions(req.Context(), caller)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	if revokedCount > 0 {
		srv.disconnectOtherSessionsRealtime(caller.UserID, caller.SessionID, "session_revoked")
	}
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"revokedCount": revokedCount})
}

func (srv *Server) handleAdminRevokeUserSessions(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	if rejectAPIKeySecurityManagement(writer, caller) {
		return
	}
	targetUserID := req.PathValue("userId")
	if err := srv.authSvc.RevokeAllUserSessionsByAdmin(req.Context(), caller, targetUserID, extractClientIP(req)); err != nil {
		writeAppError(writer, err)
		return
	}
	srv.disconnectAllUserSessionsRealtime(targetUserID, "session_revoked")
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"revoked": true})
}

func (srv *Server) handleChangeMyPassword(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	if rejectAPIKeySecurityManagement(writer, caller) {
		return
	}
	var input auth.ChangePasswordInput
	if err := decodeJSONBody(writer, req, &input); err != nil {
		writeAppError(writer, err)
		return
	}
	if err := srv.authSvc.ChangeMyPassword(req.Context(), caller, input, extractClientIP(req)); err != nil {
		writeAppError(writer, err)
		return
	}
	srv.disconnectOtherSessionsRealtime(caller.UserID, caller.SessionID, "password_changed")
	srv.sendPortalMailAsync(caller.Email, "安全通知：账号密码已修改", "您的企业协作空间登录密码已成功修改。")
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"changed": true})
}

func (srv *Server) handleBeginTOTPSetup(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	if rejectAPIKeySecurityManagement(writer, caller) {
		return
	}
	var payload tfaSetupPayload
	if err := decodeOptionalJSONBody(writer, req, &payload); err != nil {
		writeAppError(writer, err)
		return
	}
	rebindPwd := firstNonEmptyPasswordField(payload.Password, payload.CurrentPassword, payload.OldPassword)
	setupRes, err := srv.authSvc.BeginTOTPSetupWithAuth(req.Context(), caller, rebindPwd, extractClientIP(req))
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, setupRes)
}

func (srv *Server) handleConfirmTOTPSetup(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	if rejectAPIKeySecurityManagement(writer, caller) {
		return
	}
	var payload tfaConfirmPayload
	if err := decodeJSONBody(writer, req, &payload); err != nil {
		writeAppError(writer, err)
		return
	}
	rebindPwd := firstNonEmptyPasswordField(payload.Password, payload.CurrentPassword, payload.OldPassword)
	if err := srv.authSvc.ConfirmTOTPSetup(req.Context(), caller, payload.Code, extractClientIP(req), rebindPwd); err != nil {
		writeAppError(writer, err)
		return
	}
	srv.disconnectOtherSessionsRealtime(caller.UserID, caller.SessionID, "tfa_updated")
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"isTotpEnabled": true})
}

func (srv *Server) handleDisableTOTP(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	if rejectAPIKeySecurityManagement(writer, caller) {
		return
	}
	var payload tfaDisablePayload
	if err := decodeJSONBody(writer, req, &payload); err != nil {
		writeAppError(writer, err)
		return
	}
	if err := srv.authSvc.DisableTOTP(req.Context(), caller, payload.TargetUserID, payload.Password, extractClientIP(req), payload.Code); err != nil {
		writeAppError(writer, err)
		return
	}
	effectiveTarget := strings.TrimSpace(payload.TargetUserID)
	if effectiveTarget == "" || effectiveTarget == caller.UserID {
		srv.disconnectOtherSessionsRealtime(caller.UserID, caller.SessionID, "tfa_disabled")
	} else {
		srv.disconnectAllUserSessionsRealtime(effectiveTarget, "tfa_disabled")
	}
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"isTotpEnabled": false})
}

func (srv *Server) disconnectOtherSessionsRealtime(userID string, keepSessionID string, reason string) {
	if srv.collabHub != nil {
		srv.collabHub.DisconnectOtherUserSessions(userID, keepSessionID, reason)
	}
	if srv.workspaceHub != nil {
		srv.workspaceHub.BroadcastLogoutForUser(userID, keepSessionID, reason)
	}
}

func (srv *Server) disconnectAllUserSessionsRealtime(userID string, reason string) {
	if srv.collabHub != nil {
		srv.collabHub.DisconnectUserSessions(userID, reason)
	}
	if srv.workspaceHub != nil {
		srv.workspaceHub.BroadcastLogoutForUser(userID, "", reason)
	}
}

func (srv *Server) handleListMyAPIKeys(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	keys, err := srv.authSvc.ListMyAPIKeys(req.Context(), caller)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, keys)
}

func (srv *Server) handleCreateAPIKey(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	var input auth.CreateAPIKeyInput
	if err := decodeJSONBody(writer, req, &input); err != nil {
		writeAppError(writer, err)
		return
	}
	created, err := srv.authSvc.CreateAPIKey(req.Context(), caller, input, extractClientIP(req))
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusCreated, created)
}

func (srv *Server) handleGetCurrentAPIKeySelf(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	rec, err := srv.authSvc.GetCurrentAPIKeySelf(req.Context(), caller)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, rec)
}

func (srv *Server) handleUpdateAPIKey(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	keyID := req.PathValue("keyId")
	var input auth.UpdateAPIKeyInput
	if err := decodeJSONBody(writer, req, &input); err != nil {
		writeAppError(writer, err)
		return
	}
	updated, err := srv.authSvc.UpdateAPIKey(req.Context(), caller, keyID, input, extractClientIP(req))
	if err != nil {
		writeAppError(writer, err)
		return
	}
	srv.syncRealtimeAfterAPIKeyMutation(req, caller.UserID, keyID, updated)
	writeJSONSuccess(writer, http.StatusOK, updated)
}

func (srv *Server) handleDeleteAPIKey(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	keyID := req.PathValue("keyId")
	if err := srv.authSvc.DeleteAPIKey(req.Context(), caller, keyID, extractClientIP(req)); err != nil {
		writeAppError(writer, err)
		return
	}
	if srv.collabHub != nil {
		srv.collabHub.DisconnectByAPIKeyID(keyID, "api_key_deleted")
	}
	if srv.workspaceHub != nil {
		srv.workspaceHub.DisconnectByAPIKeyID(keyID, "api_key_deleted")
	}
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"deleted": true})
}

func (srv *Server) syncRealtimeAfterAPIKeyMutation(req *http.Request, userID string, keyID string, updated auth.APIKeyRecord) {
	hasFilesRead := access.HasMatchingScope(updated.Scopes, access.SCOPE_FILES_READ)
	hasRoomsRead := access.HasMatchingScope(updated.Scopes, access.SCOPE_ROOMS_READ)
	if !updated.IsActive {
		if srv.collabHub != nil {
			srv.collabHub.DisconnectByAPIKeyID(keyID, "api_key_revoked")
		}
		if srv.workspaceHub != nil {
			srv.workspaceHub.DisconnectByAPIKeyID(keyID, "api_key_revoked")
		}
		return
	}
	if !hasFilesRead && srv.collabHub != nil {
		srv.collabHub.DisconnectByAPIKeyID(keyID, "api_key_scope_revoked")
	} else if srv.collabHub != nil {
		srv.collabHub.ReevaluateAllSessionsForUser(req.Context(), userID, "api_key_updated")
	}
	if !hasFilesRead && !hasRoomsRead && srv.workspaceHub != nil {
		srv.workspaceHub.DisconnectByAPIKeyID(keyID, "api_key_scope_revoked")
	}
}
