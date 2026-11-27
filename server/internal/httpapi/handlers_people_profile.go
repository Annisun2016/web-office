package httpapi

import (
	"net/http"

	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/auth"
)

type adminResetPasswordPayload struct {
	NewPassword string `json:"newPassword"`
}

func (srv *Server) handleUpdateMe(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	var input auth.UpdateProfileInput
	if err := decodeJSONBody(writer, req, &input); err != nil {
		writeAppError(writer, err)
		return
	}
	profile, revokedOthers, err := srv.authSvc.UpdateMyProfileWithRevokeFlag(req.Context(), caller, input)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	if revokedOthers {
		srv.disconnectOtherSessionsRealtime(caller.UserID, caller.SessionID, "contact_changed")
	}
	writeJSONSuccess(writer, http.StatusOK, profile)
}

func (srv *Server) handleAdminUpdatePerson(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	userID := req.PathValue("userId")
	var input auth.UpdateProfileInput
	if err := decodeJSONBody(writer, req, &input); err != nil {
		writeAppError(writer, err)
		return
	}
	profile, revokedSessions, err := srv.authSvc.AdminUpdatePersonWithRevokeFlag(req.Context(), caller, userID, input, extractClientIP(req))
	if err != nil {
		writeAppError(writer, err)
		return
	}
	if revokedSessions {
		if userID == caller.UserID {
			srv.disconnectOtherSessionsRealtime(caller.UserID, caller.SessionID, "contact_changed")
		} else {
			srv.disconnectAllUserSessionsRealtime(userID, "contact_changed")
		}
	}
	writeJSONSuccess(writer, http.StatusOK, profile)
}

func (srv *Server) handleAdminResetUserPassword(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	if caller.IsAPIKeyAuth {
		writeAppError(writer, apperr.Forbidden("API keys are not allowed to reset member password"))
		return
	}
	userID := req.PathValue("userId")
	var payload adminResetPasswordPayload
	if err := decodeJSONBody(writer, req, &payload); err != nil {
		writeAppError(writer, err)
		return
	}
	if err := srv.authSvc.AdminResetUserPassword(req.Context(), caller, userID, payload.NewPassword, extractClientIP(req)); err != nil {
		writeAppError(writer, err)
		return
	}
	if srv.collabHub != nil {
		srv.collabHub.DisconnectUserSessions(userID, "password_reset")
	}
	if srv.workspaceHub != nil {
		srv.workspaceHub.BroadcastLogoutForUser(userID, "", "password_reset")
	}
	if targetProf, profErr := srv.authSvc.GetMyProfile(req.Context(), auth.Principal{UserID: userID}); profErr == nil {
		srv.sendPortalMailAsync(targetProf.Email, "安全通知：账号密码已由管理员重置", "您的企业协作空间登录密码已被管理员重置，其余在线设备会话已下线。")
	}
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"reset": true})
}

func (srv *Server) handleAdminResetUserTFA(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	if caller.IsAPIKeyAuth {
		writeAppError(writer, apperr.Forbidden("API keys are not allowed to reset member 2FA"))
		return
	}
	userID := req.PathValue("userId")
	if err := srv.authSvc.AdminResetUserTFA(req.Context(), caller, userID, extractClientIP(req)); err != nil {
		writeAppError(writer, err)
		return
	}
	if srv.collabHub != nil {
		srv.collabHub.DisconnectUserSessions(userID, "tfa_reset")
	}
	if srv.workspaceHub != nil {
		srv.workspaceHub.BroadcastLogoutForUser(userID, "", "tfa_reset")
	}
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"resetTfa": true})
}

func (srv *Server) handleUpdateGroup(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	groupID := req.PathValue("groupId")
	var input auth.UpdateGroupInput
	if err := decodeJSONBody(writer, req, &input); err != nil {
		writeAppError(writer, err)
		return
	}
	grp, err := srv.authSvc.UpdateGroup(req.Context(), caller, groupID, input, extractClientIP(req))
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, grp)
}
