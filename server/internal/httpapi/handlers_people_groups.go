package httpapi

import (
	"net/http"
	"strconv"
	"strings"

	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/auth"
)

func parseDirectoryPageFilterFromRequest(req *http.Request) (auth.ListPageFilter, error) {
	queryParams := req.URL.Query()
	searchWord := strings.TrimSpace(queryParams.Get("q"))
	if searchWord == "" {
		searchWord = strings.TrimSpace(queryParams.Get("query"))
	}
	if searchWord == "" {
		searchWord = strings.TrimSpace(queryParams.Get("search"))
	}
	limitVal := 0
	if rawLimit := strings.TrimSpace(queryParams.Get("limit")); rawLimit != "" {
		parsedLimit, err := strconv.Atoi(rawLimit)
		if err != nil || parsedLimit <= 0 {
			return auth.ListPageFilter{}, apperr.BadRequest("query parameter 'limit' must be a positive integer")
		}
		limitVal = parsedLimit
	}
	offsetVal := 0
	if rawOffset := strings.TrimSpace(queryParams.Get("offset")); rawOffset != "" {
		parsedOffset, err := strconv.Atoi(rawOffset)
		if err != nil || parsedOffset < 0 {
			return auth.ListPageFilter{}, apperr.BadRequest("query parameter 'offset' must be a non-negative integer")
		}
		offsetVal = parsedOffset
	}
	return auth.ListPageFilter{Query: searchWord, Limit: limitVal, Offset: offsetVal}, nil
}

type updateRolePayload struct {
	PortalType access.PortalUserType `json:"portalType"`
}

type approveGuestSharePayload struct {
	Token string `json:"token"`
}

type addGroupMembersPayload struct {
	UserIDs   []string `json:"userIds"`
	MemberIDs []string `json:"memberIds"`
}

func collectGroupTargetUserIDs(payload addGroupMembersPayload) []string {
	merged := make([]string, 0, len(payload.UserIDs)+len(payload.MemberIDs))
	seen := make(map[string]bool, len(payload.UserIDs)+len(payload.MemberIDs))
	for _, rawID := range append(payload.UserIDs, payload.MemberIDs...) {
		cleanID := strings.TrimSpace(rawID)
		if cleanID != "" && !seen[cleanID] {
			seen[cleanID] = true
			merged = append(merged, cleanID)
		}
	}
	return merged
}

func (srv *Server) handleCreateInviteLink(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	var input auth.CreateInviteLinkInput
	if err := decodeJSONBody(writer, req, &input); err != nil {
		writeAppError(writer, err)
		return
	}
	link, err := srv.authSvc.CreatePortalInviteLink(req.Context(), caller, input, extractClientIP(req))
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusCreated, link)
}

func (srv *Server) handleInspectInviteLink(writer http.ResponseWriter, req *http.Request) {
	rawToken := req.URL.Query().Get("token")
	link, err := srv.authSvc.InspectPortalInviteLink(req.Context(), rawToken, extractClientIP(req))
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, link)
}

func (srv *Server) handleRevokeInviteLink(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	linkID := req.PathValue("linkId")
	if err := srv.authSvc.RevokePortalInviteLink(req.Context(), caller, linkID); err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"revoked": true})
}

func (srv *Server) handleAcceptInviteLink(writer http.ResponseWriter, req *http.Request) {
	clientIP := extractClientIP(req)
	if rateErr := srv.authSvc.CheckPublicInviteAllowed("public_invite_accept", clientIP); rateErr != nil {
		writeAppError(writer, rateErr)
		return
	}
	var input auth.AcceptInviteInput
	if err := decodeJSONBody(writer, req, &input); err != nil {
		writeAppError(writer, err)
		return
	}
	loginRes, err := srv.authSvc.RegisterViaInviteLink(req.Context(), input, clientIP, req.UserAgent())
	if err != nil {
		writeAppError(writer, err)
		return
	}
	if !loginRes.RequiresTfaSetup && !loginRes.ShouldRequireTFA {
		setSessionCookie(writer, srv.cfg.CookieName, srv.cfg.IsSecureCookie, loginRes)
	}
	if loginRes.User != nil {
		srv.emitWebhookEvent("user.invited_registered", map[string]any{
			"userId": loginRes.User.ID, "displayName": loginRes.User.DisplayName, "portalType": string(loginRes.User.PortalType),
		})
	}
	writeJSONSuccess(writer, http.StatusCreated, loginRes)
}

func (srv *Server) handleListPeople(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	filter, filterErr := parseDirectoryPageFilterFromRequest(req)
	if filterErr != nil {
		writeAppError(writer, filterErr)
		return
	}
	people, err := srv.authSvc.ListVisiblePeople(req.Context(), caller, filter)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, people)
}

func (srv *Server) handleCreateMember(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	var input auth.CreateMemberInput
	if err := decodeJSONBody(writer, req, &input); err != nil {
		writeAppError(writer, err)
		return
	}
	created, err := srv.authSvc.CreateMemberByAdmin(req.Context(), caller, input, extractClientIP(req))
	if err != nil {
		writeAppError(writer, err)
		return
	}
	srv.emitWebhookEvent("user.created", map[string]any{
		"userId": created.ID, "displayName": created.DisplayName, "portalType": string(created.PortalType), "createdBy": caller.UserID,
	})
	srv.sendPortalMailAsync(created.Email, "欢迎加入企业协作空间", "您的协作空间账号已开通，显示名称："+created.DisplayName)
	writeJSONSuccess(writer, http.StatusCreated, created)
}

func (srv *Server) handleUpdateMemberRole(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	userID := req.PathValue("userId")
	var payload updateRolePayload
	if err := decodeJSONBody(writer, req, &payload); err != nil {
		writeAppError(writer, err)
		return
	}
	updated, err := srv.authSvc.UpdateMemberRole(req.Context(), caller, userID, payload.PortalType, extractClientIP(req))
	if err != nil {
		writeAppError(writer, err)
		return
	}
	if !access.IsPaidPortalType(payload.PortalType) && srv.opRunner != nil {
		srv.opRunner.CancelUserOperations(userID)
	}
	if srv.collabHub != nil {
		srv.collabHub.ReevaluateAllSessionsForUser(req.Context(), userID, "member_role_changed")
	}
	if srv.workspaceHub != nil {
		srv.workspaceHub.BroadcastLogoutForUser(userID, "", "member_role_changed")
	}
	writeJSONSuccess(writer, http.StatusOK, updated)
}

func (srv *Server) handleTerminateMember(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	userID := req.PathValue("userId")
	updated, err := srv.authSvc.TerminateMember(req.Context(), caller, userID, extractClientIP(req))
	if err != nil {
		writeAppError(writer, err)
		return
	}
	if srv.opRunner != nil {
		srv.opRunner.CancelUserOperations(userID)
	}
	if srv.collabHub != nil {
		srv.collabHub.DisconnectUserSessions(userID, "account_terminated")
	}
	if srv.workspaceHub != nil {
		srv.workspaceHub.BroadcastLogoutForUser(userID, "", "account_terminated")
	}
	writeJSONSuccess(writer, http.StatusOK, updated)
}

func (srv *Server) handleRestoreMember(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	userID := req.PathValue("userId")
	updated, err := srv.authSvc.RestoreMember(req.Context(), caller, userID, extractClientIP(req))
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, updated)
}

func (srv *Server) handleReassignCheck(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	userID := req.PathValue("userId")
	checkRes, err := srv.authSvc.CheckReassignNecessary(req.Context(), caller, userID)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, checkRes)
}

func (srv *Server) handleCreateGuestShareToken(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	guestID := req.PathValue("guestId")
	shareToken, err := srv.authSvc.CreateGuestShareToken(req.Context(), caller, guestID)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"shareToken": shareToken})
}

func (srv *Server) handleApproveGuestShare(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	var payload approveGuestSharePayload
	if err := decodeJSONBody(writer, req, &payload); err != nil {
		writeAppError(writer, err)
		return
	}
	guestProfile, err := srv.authSvc.ApproveGuestShareToken(req.Context(), caller, payload.Token, extractClientIP(req))
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, guestProfile)
}

func (srv *Server) handleListGroups(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	filter, filterErr := parseDirectoryPageFilterFromRequest(req)
	if filterErr != nil {
		writeAppError(writer, filterErr)
		return
	}
	groups, err := srv.authSvc.ListGroups(req.Context(), caller, filter)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, groups)
}

func (srv *Server) handleCreateGroup(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	var input auth.CreateGroupInput
	if err := decodeJSONBody(writer, req, &input); err != nil {
		writeAppError(writer, err)
		return
	}
	created, err := srv.authSvc.CreateGroup(req.Context(), caller, input, extractClientIP(req))
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusCreated, created)
}

func (srv *Server) handleGetGroupDetail(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	filter, filterErr := parseDirectoryPageFilterFromRequest(req)
	if filterErr != nil {
		writeAppError(writer, filterErr)
		return
	}
	groupID := req.PathValue("groupId")
	detail, err := srv.authSvc.GetGroupDetail(req.Context(), caller, groupID, filter)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, detail)
}

func (srv *Server) handleAddGroupMembers(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	groupID := req.PathValue("groupId")
	var payload addGroupMembersPayload
	if err := decodeJSONBody(writer, req, &payload); err != nil {
		writeAppError(writer, err)
		return
	}
	targetUserIDs := collectGroupTargetUserIDs(payload)
	detail, err := srv.authSvc.AddGroupMembers(req.Context(), caller, groupID, targetUserIDs, extractClientIP(req))
	if err != nil {
		writeAppError(writer, err)
		return
	}
	if srv.collabHub != nil {
		for _, memberUserID := range targetUserIDs {
			srv.collabHub.ReevaluateAllSessionsForUser(req.Context(), memberUserID, "group_member_added")
		}
	}
	writeJSONSuccess(writer, http.StatusOK, detail)
}

func (srv *Server) handleRemoveGroupMember(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	groupID := req.PathValue("groupId")
	userID := req.PathValue("userId")
	if err := srv.authSvc.RemoveGroupMember(req.Context(), caller, groupID, userID, extractClientIP(req)); err != nil {
		writeAppError(writer, err)
		return
	}
	if srv.collabHub != nil {
		srv.collabHub.ReevaluateAllSessionsForUser(req.Context(), userID, "group_member_removed")
	}
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"removed": true})
}

func (srv *Server) handleDeleteGroup(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	groupID := req.PathValue("groupId")
	if err := srv.authSvc.DeleteGroup(req.Context(), caller, groupID, extractClientIP(req)); err != nil {
		writeAppError(writer, err)
		return
	}
	if srv.collabHub != nil {
		srv.collabHub.ReevaluateAllSessionsForUser(req.Context(), "", "group_deleted")
	}
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"deleted": true})
}
