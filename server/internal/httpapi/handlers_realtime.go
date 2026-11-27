package httpapi

import (
	"encoding/base64"
	"net/http"
	"strings"

	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/auth"
	"weboffice/docspace-server/internal/realtime"
	"weboffice/docspace-server/internal/vfs"
)

type editorCallbackPayload struct {
	Status        int    `json:"status"`
	ForcesaveType int    `json:"forcesaveType"`
	Comment       string `json:"comment"`
	ContentBase64 string `json:"contentBase64"`
	ContentText   string `json:"contentText"`
}

func (srv *Server) handleWorkspaceWebSocket(writer http.ResponseWriter, req *http.Request) {
	if srv.workspaceHub == nil {
		writeAppError(writer, apperr.NotFound("workspace realtime hub disabled"))
		return
	}
	if originErr := srv.verifyWebSocketHandshakeOrigin(req); originErr != nil {
		writeAppError(writer, originErr)
		return
	}
	actor, sessionID, _, authErr := srv.resolveRealtimeHandshakeActor(req, "workspace")
	if authErr != nil {
		writeAppError(writer, authErr)
		return
	}
	if !actor.IsAuthenticated && strings.TrimSpace(actor.LinkToken) == "" {
		writeAppError(writer, apperr.Unauthorized("workspace websocket requires login session or valid linkToken"))
		return
	}
	releaseSlot, quotaErr := srv.workspaceHub.AcquireConnSlot(actor, extractClientIP(req))
	if quotaErr != nil {
		writeAppError(writer, quotaErr)
		return
	}
	defer releaseSlot()
	wsConn, err := realtime.UpgradeHTTPToWebSocketWithOriginCheck(writer, req, allowPreverifiedOrigin)
	if err != nil {
		writeAppError(writer, apperr.BadRequest(err.Error()))
		return
	}
	srv.workspaceHub.ServeSubscriber(req.Context(), wsConn, actor, sessionID)
}

func (srv *Server) handleCollabWebSocket(writer http.ResponseWriter, req *http.Request) {
	if srv.collabHub == nil {
		writeAppError(writer, apperr.NotFound("collab realtime hub disabled"))
		return
	}
	if originErr := srv.verifyWebSocketHandshakeOrigin(req); originErr != nil {
		writeAppError(writer, originErr)
		return
	}
	fileID := req.PathValue("fileId")
	actor, _, displayName, authErr := srv.resolveRealtimeHandshakeActor(req, "collab")
	if authErr != nil {
		writeAppError(writer, authErr)
		return
	}
	clientIP := extractClientIP(req)
	releaseSlot, quotaErr := srv.collabHub.AcquireConnSlot(actor, clientIP)
	if quotaErr != nil {
		writeAppError(writer, quotaErr)
		return
	}
	defer releaseSlot()
	label := resolveCollabHandshakeLabel(req.URL.Query().Get("label"), displayName)
	wsConn, err := realtime.UpgradeHTTPToWebSocketWithOriginCheck(writer, req, allowPreverifiedOrigin)
	if err != nil {
		writeAppError(writer, apperr.BadRequest(err.Error()))
		return
	}
	srv.collabHub.ServeCollaborator(req.Context(), wsConn, fileID, actor, label, clientIP)
}

func resolveCollabHandshakeLabel(rawQueryLabel string, displayName string) string {
	label := strings.TrimSpace(rawQueryLabel)
	if label != "" {
		return label
	}
	if strings.TrimSpace(displayName) != "" {
		return strings.TrimSpace(displayName)
	}
	return "Guest"
}

func (srv *Server) verifyWebSocketHandshakeOrigin(req *http.Request) error {
	rawOrigin := strings.TrimSpace(req.Header.Get("Origin"))
	if rawOrigin == "" || realtime.IsWebSocketRequestSameOrigin(req) {
		return nil
	}
	if srv.authSvc != nil {
		selfOrigin := resolveRequestSelfOrigin(req)
		isAllowed, _, err := srv.authSvc.CheckCSPEmbedOrigin(req.Context(), rawOrigin, selfOrigin)
		if err == nil && isAllowed {
			return nil
		}
	}
	return apperr.Forbidden("cross-origin websocket handshake rejected")
}

func allowPreverifiedOrigin(origin string) bool {
	return strings.TrimSpace(origin) != ""
}

func (srv *Server) resolveRealtimeHandshakeActor(req *http.Request, targetKind string) (vfs.AccessContext, string, string, error) {
	if existing, hasPrincipal := getPrincipalFromContext(req.Context()); hasPrincipal {
		redactWebSocketQueryAccessToken(req)
		if err := verifyRealtimeAPIKeyScopes(existing, targetKind); err != nil {
			return vfs.AccessContext{}, "", "", err
		}
		return srv.buildVFSAccessContext(req, &existing), existing.SessionID, existing.DisplayName, nil
	}
	rawTok := srv.extractSessionOrBearerToken(req)
	if rawTok == "" {
		rawTok = extractAndRedactWSQueryAccessToken(req)
	} else {
		redactWebSocketQueryAccessToken(req)
	}
	if rawTok == "" {
		return srv.buildVFSAccessContext(req, nil), "", "", nil
	}
	principal, err := srv.authSvc.AuthenticateToken(req.Context(), rawTok, extractClientIP(req))
	if err != nil {
		return vfs.AccessContext{}, "", "", err
	}
	if err := verifyRealtimeAPIKeyScopes(principal, targetKind); err != nil {
		return vfs.AccessContext{}, "", "", err
	}
	return srv.buildVFSAccessContext(req, &principal), principal.SessionID, principal.DisplayName, nil
}

func extractAndRedactWSQueryAccessToken(req *http.Request) string {
	if req == nil || req.URL == nil || req.URL.RawQuery == "" {
		return ""
	}
	queryVals := req.URL.Query()
	rawTok := strings.TrimSpace(queryVals.Get("accessToken"))
	if rawTok != "" {
		queryVals.Set("accessToken", "[REDACTED]")
		req.URL.RawQuery = queryVals.Encode()
	}
	return rawTok
}

func redactWebSocketQueryAccessToken(req *http.Request) {
	if req == nil || req.URL == nil || req.URL.RawQuery == "" {
		return
	}
	queryVals := req.URL.Query()
	if queryVals.Has("accessToken") {
		queryVals.Set("accessToken", "[REDACTED]")
		req.URL.RawQuery = queryVals.Encode()
	}
}

func verifyRealtimeAPIKeyScopes(principal auth.Principal, targetKind string) error {
	if !principal.IsAPIKeyAuth {
		return nil
	}
	hasFilesRead := access.HasMatchingScope(principal.APIKeyScopes, access.SCOPE_FILES_READ)
	if targetKind == "workspace" {
		hasRoomsRead := access.HasMatchingScope(principal.APIKeyScopes, access.SCOPE_ROOMS_READ)
		if !hasFilesRead && !hasRoomsRead {
			return apperr.Forbidden("API key lacks files:read or rooms:read scope for workspace websocket")
		}
		return nil
	}
	if !hasFilesRead {
		return apperr.Forbidden("API key lacks required scope: files:read")
	}
	return nil
}

type editorOpenSessionResponse struct {
	realtime.EditorOpenConfig
	EditorReadTicket string `json:"editorReadTicket"`
}

func (srv *Server) handleOpenEditorSession(writer http.ResponseWriter, req *http.Request, actor vfs.AccessContext) {
	fileID := req.PathValue("fileId")
	viewerName, viewerEmail := resolveWatermarkIdentity(req, actor)
	cfg, err := realtime.BuildEditorOpenConfig(req.Context(), srv.vfsSvc, actor, fileID, viewerName, viewerEmail, extractClientIP(req))
	if err != nil {
		writeAppError(writer, err)
		return
	}
	ticket := issueEditorReadTicket(srv.cfg.JWTSecret, cfg.FileID, buildEditorTicketSubjectKey(actor), DEFAULT_EDITOR_READ_TICKET_TTL)
	writeJSONSuccess(writer, http.StatusOK, editorOpenSessionResponse{
		EditorOpenConfig: cfg,
		EditorReadTicket: ticket,
	})
}

func (srv *Server) handleEditorSaveCallback(writer http.ResponseWriter, req *http.Request, actor vfs.AccessContext) {
	fileID := req.PathValue("fileId")
	var payload editorCallbackPayload
	if err := decodeJSONBody(writer, req, &payload); err != nil {
		writeAppError(writer, err)
		return
	}
	rawContent := []byte(payload.ContentText)
	if strings.TrimSpace(payload.ContentBase64) != "" {
		decoded, decErr := base64.StdEncoding.DecodeString(payload.ContentBase64)
		if decErr != nil {
			writeAppError(writer, apperr.BadRequest("invalid contentBase64"))
			return
		}
		rawContent = decoded
	}
	saved, err := srv.vfsSvc.CommitEditorCallbackSave(req.Context(), actor, fileID, vfs.EditorSaveInput{
		CallbackStatus: payload.Status,
		ForcesaveType:  payload.ForcesaveType,
		Comment:        payload.Comment,
		ContentBytes:   rawContent,
	})
	if err != nil {
		writeAppError(writer, err)
		return
	}
	if srv.collabHub != nil {
		srv.collabHub.AdvanceRoomBaseVersion(fileID, saved.CurrentVersion)
	}
	if srv.workspaceHub != nil {
		srv.workspaceHub.PublishEntryNudge(req.Context(), "file:version_updated", "file", fileID, map[string]any{
			"version":      saved.CurrentVersion,
			"versionGroup": saved.VersionGroup,
		})
	}
	srv.emitWebhookEvent("file.updated", map[string]any{
		"fileId": fileID, "title": saved.Title, "version": saved.CurrentVersion, "versionGroup": saved.VersionGroup, "actorId": actor.UserID,
	})
	writeJSONSuccess(writer, http.StatusOK, saved)
}

func (srv *Server) handleSealVersionGroup(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	fileID := req.PathValue("fileId")
	actor := srv.buildVFSAccessContext(req, &caller)
	updated, err := srv.vfsSvc.SealFileVersionGroup(req.Context(), actor, fileID)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	srv.recordAuditSafe(req.Context(), caller, "file.version_group.seal", "file", fileID, "", extractClientIP(req), map[string]any{
		"versionGroup": updated.VersionGroup,
	})
	writeJSONSuccess(writer, http.StatusOK, updated)
}

func (srv *Server) handleSealVDRFile(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	fileID := req.PathValue("fileId")
	actor := srv.buildVFSAccessContext(req, &caller)
	sealed, err := srv.vfsSvc.SealVDRFile(req.Context(), actor, fileID)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	if srv.collabHub != nil {
		srv.collabHub.ReevaluateEntrySessions(req.Context(), "file", fileID, "vdr_file_sealed")
	}
	if srv.workspaceHub != nil {
		srv.workspaceHub.PublishEntryNudge(req.Context(), "file:lock_changed", "file", fileID, map[string]any{
			"locked": true, "lockedBy": "system",
		})
	}
	srv.recordAuditSafe(req.Context(), caller, "file.vdr_seal", "file", fileID, "", extractClientIP(req), map[string]any{
		"roomId": sealed.RootRoomID, "versionGroup": sealed.VersionGroup,
	})
	writeJSONSuccess(writer, http.StatusOK, sealed)
}

func (srv *Server) handleSetFileLock(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	fileID := req.PathValue("fileId")
	var payload toggleFlagPayload
	if err := decodeJSONBody(writer, req, &payload); err != nil {
		writeAppError(writer, err)
		return
	}
	actor := srv.buildVFSAccessContext(req, &caller)
	holderID, err := srv.vfsSvc.SetFileLock(req.Context(), actor, fileID, payload.Enabled)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	if srv.collabHub != nil {
		lockReason := "unlocked"
		if payload.Enabled {
			lockReason = "locked"
		}
		srv.collabHub.ReevaluateEntrySessions(req.Context(), "file", fileID, lockReason)
	}
	if srv.workspaceHub != nil {
		srv.workspaceHub.PublishEntryNudge(req.Context(), "file:lock_changed", "file", fileID, map[string]any{
			"locked": payload.Enabled, "lockedBy": holderID,
		})
	}
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"locked": payload.Enabled, "lockedBy": holderID})
}

func (srv *Server) handleSetCustomFilterLock(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	fileID := req.PathValue("fileId")
	var payload toggleFlagPayload
	if err := decodeJSONBody(writer, req, &payload); err != nil {
		writeAppError(writer, err)
		return
	}
	actor := srv.buildVFSAccessContext(req, &caller)
	if err := srv.vfsSvc.SetCustomFilterLock(req.Context(), actor, fileID, payload.Enabled); err != nil {
		writeAppError(writer, err)
		return
	}
	if srv.collabHub != nil {
		srv.collabHub.ReevaluateEntrySessions(req.Context(), "file", fileID, "custom_filter_changed")
	}
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"customFilter": payload.Enabled})
}
