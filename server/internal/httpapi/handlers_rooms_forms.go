package httpapi

import (
	"encoding/base64"
	"fmt"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/auth"
	"weboffice/docspace-server/internal/security"
	"weboffice/docspace-server/internal/vfs"
)

const (
	FORM_SUBMIT_MAX_PER_MINUTE = 20
	FORM_SUBMIT_RATE_WINDOW    = time.Minute
	FORM_SUBMIT_BLOCK_DURATION = time.Minute
)

var (
	formSubmitLimitersMu sync.Mutex
	formSubmitLimiters   = make(map[*Server]*security.BruteForceLimiter)
)

func (srv *Server) formSubmitLimiter() *security.BruteForceLimiter {
	formSubmitLimitersMu.Lock()
	defer formSubmitLimitersMu.Unlock()
	limiter, exists := formSubmitLimiters[srv]
	if !exists {
		limiter = security.NewBruteForceLimiter()
		formSubmitLimiters[srv] = limiter
	}
	return limiter
}

func (srv *Server) checkFormSubmitRateLimit(fileID string, clientIP string) error {
	cleanIP := strings.TrimSpace(clientIP)
	if cleanIP == "" {
		cleanIP = "unknown"
	}
	rateKey := "form_submit:" + strings.TrimSpace(fileID) + ":" + cleanIP
	limiter := srv.formSubmitLimiter()
	now := time.Now().UTC()
	if allowed, _ := limiter.CheckAllowed(rateKey, "", now); !allowed {
		return apperr.TooManyRequests("too many form submissions from this client; please try again later")
	}
	if limiter.RecordFailure(rateKey, "", FORM_SUBMIT_MAX_PER_MINUTE+1, FORM_SUBMIT_RATE_WINDOW, FORM_SUBMIT_BLOCK_DURATION, now) {
		return apperr.TooManyRequests("too many form submissions from this client; please try again later")
	}
	return nil
}

type cloneRoomPayload struct {
	Title          string `json:"title"`
	SaveAsTemplate bool   `json:"saveAsTemplate"`
}

type roomGroupPayload struct {
	Name        string `json:"name"`
	Icon        string `json:"icon"`
	SectionKind string `json:"sectionKind"`
}

type roomGroupAssignPayload struct {
	RoomID string `json:"roomId"`
}

type roomInvitePayload struct {
	ShareRole   access.ShareRole `json:"shareRole"`
	MaxUseCount int              `json:"maxUseCount"`
	ExpiresAt   *time.Time       `json:"expiresAt"`
}

type acceptRoomInvitePayload struct {
	Token string `json:"token"`
}

type reassignDataPayload struct {
	TargetAdminUserID string `json:"targetAdminUserId"`
}

type reorderVDRPayload struct {
	Items []vfs.ReorderItemSpec `json:"items"`
}

type startFormFillingPayload struct {
	Enabled    bool     `json:"enabled"`
	FieldOrder []string `json:"fieldOrder,omitempty"`
}

type submitFormPayload struct {
	Fields         map[string]string `json:"fields"`
	FieldOrder     []string          `json:"fieldOrder,omitempty"`
	SubmitterLabel string            `json:"submitterLabel"`
	ContentBase64  string            `json:"contentBase64"`
}

type assignVDRRolesPayload struct {
	Assignments []vfs.VDRRoleAssignmentInput `json:"assignments"`
	FieldOrder  []string                     `json:"fieldOrder,omitempty"`
}

type advanceRoleActionPayload struct {
	Action     string            `json:"action"`
	Fields     map[string]string `json:"fields,omitempty"`
	FieldOrder []string          `json:"fieldOrder,omitempty"`
}

func (srv *Server) handleSetRoomPinned(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	roomID := req.PathValue("roomId")
	var payload toggleFlagPayload
	if err := decodeJSONBody(writer, req, &payload); err != nil {
		writeAppError(writer, err)
		return
	}
	actor := srv.buildVFSAccessContext(req, &caller)
	if err := srv.vfsSvc.SetRoomPinned(req.Context(), actor, roomID, payload.Enabled); err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"pinned": payload.Enabled})
}

func (srv *Server) handleCreateRoomGroup(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	var payload roomGroupPayload
	if err := decodeJSONBody(writer, req, &payload); err != nil {
		writeAppError(writer, err)
		return
	}
	actor := srv.buildVFSAccessContext(req, &caller)
	grp, err := srv.vfsSvc.CreateRoomGroup(req.Context(), actor, payload.Name, payload.Icon, payload.SectionKind)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusCreated, grp)
}

func (srv *Server) handleListRoomGroups(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	actor := srv.buildVFSAccessContext(req, &caller)
	kind := req.URL.Query().Get("sectionKind")
	groups, err := srv.vfsSvc.ListRoomGroups(req.Context(), actor, kind)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, groups)
}

func (srv *Server) handleAssignRoomToGroup(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	groupID := req.PathValue("groupId")
	var payload roomGroupAssignPayload
	if err := decodeJSONBody(writer, req, &payload); err != nil {
		writeAppError(writer, err)
		return
	}
	actor := srv.buildVFSAccessContext(req, &caller)
	if err := srv.vfsSvc.AssignRoomToGroup(req.Context(), actor, groupID, payload.RoomID); err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"assigned": true})
}

func (srv *Server) handleArchiveRoom(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	roomID := req.PathValue("roomId")
	actor := srv.buildVFSAccessContext(req, &caller)
	archived, err := srv.vfsSvc.ArchiveRoom(req.Context(), actor, roomID)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	if srv.collabHub != nil {
		srv.collabHub.ReevaluateEntrySessions(req.Context(), "folder", roomID, "room_archived")
	}
	srv.recordAuditSafe(req.Context(), caller, "room.archive", "folder", roomID, "", extractClientIP(req), map[string]any{"title": archived.Title})
	srv.emitWebhookEvent("room.archived", map[string]any{"roomId": roomID, "title": archived.Title, "actorId": caller.UserID})
	writeJSONSuccess(writer, http.StatusOK, archived)
}

func (srv *Server) handleUnarchiveRoom(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	roomID := req.PathValue("roomId")
	actor := srv.buildVFSAccessContext(req, &caller)
	restored, err := srv.vfsSvc.UnarchiveRoom(req.Context(), actor, roomID)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	if srv.collabHub != nil {
		srv.collabHub.ReevaluateEntrySessions(req.Context(), "folder", roomID, "room_unarchived")
	}
	srv.recordAuditSafe(req.Context(), caller, "room.unarchive", "folder", roomID, "", extractClientIP(req), map[string]any{"title": restored.Title})
	writeJSONSuccess(writer, http.StatusOK, restored)
}

func (srv *Server) handleCloneRoomOrTemplate(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	roomID := req.PathValue("roomId")
	var payload cloneRoomPayload
	if err := decodeJSONBody(writer, req, &payload); err != nil {
		writeAppError(writer, err)
		return
	}
	actor := srv.buildVFSAccessContext(req, &caller)
	cloned, err := srv.vfsSvc.CloneRoomOrSaveTemplate(req.Context(), actor, roomID, payload.Title, payload.SaveAsTemplate)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusCreated, cloned)
}

func (srv *Server) handleRemoveRoomMember(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	roomID := req.PathValue("roomId")
	userID := req.PathValue("userId")
	actor := srv.buildVFSAccessContext(req, &caller)
	if err := srv.vfsSvc.RemoveRoomMember(req.Context(), actor, roomID, userID, extractClientIP(req)); err != nil {
		writeAppError(writer, err)
		return
	}
	if srv.collabHub != nil {
		srv.collabHub.ReevaluateEntrySessions(req.Context(), "folder", roomID, "member_removed_from_room")
	}
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"removed": true})
}

func (srv *Server) handleUpsertRoomInviteLink(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	roomID := req.PathValue("roomId")
	var payload roomInvitePayload
	if err := decodeJSONBody(writer, req, &payload); err != nil {
		writeAppError(writer, err)
		return
	}
	if !access.IsValidShareRole(payload.ShareRole) || !access.IsAllowedRoomInviteShareRole(payload.ShareRole) {
		writeAppError(writer, apperr.BadRequest("invalid or forbidden shareRole for room invitation link"))
		return
	}
	actor := srv.buildVFSAccessContext(req, &caller)
	rec, err := srv.vfsSvc.UpsertRoomInvitationLink(req.Context(), actor, roomID, payload.ShareRole, payload.MaxUseCount, payload.ExpiresAt)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, rec)
}

func (srv *Server) handleAcceptRoomInviteLink(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	var payload acceptRoomInvitePayload
	if err := decodeJSONBody(writer, req, &payload); err != nil {
		writeAppError(writer, err)
		return
	}
	actor := srv.buildVFSAccessContext(req, &caller)
	grant, err := srv.vfsSvc.AcceptRoomInvitationLink(req.Context(), actor, payload.Token)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	if srv.collabHub != nil && strings.TrimSpace(grant.EntryID) != "" {
		entryType := strings.TrimSpace(grant.EntryType)
		if entryType == "" {
			entryType = "folder"
		}
		srv.collabHub.ReevaluateEntrySessions(req.Context(), entryType, grant.EntryID, "room_invite_accepted")
	}
	writeJSONSuccess(writer, http.StatusOK, grant)
}

func (srv *Server) handleReassignUserData(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	sourceUserID := req.PathValue("userId")
	var payload reassignDataPayload
	if err := decodeJSONBody(writer, req, &payload); err != nil {
		writeAppError(writer, err)
		return
	}
	actor := srv.buildVFSAccessContext(req, &caller)
	summary, err := srv.vfsSvc.ReassignUserData(req.Context(), actor, sourceUserID, payload.TargetAdminUserID)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	if srv.collabHub != nil {
		srv.collabHub.ReevaluateAllSessionsForUser(req.Context(), "", "user_data_reassigned")
	}
	srv.recordAuditSafe(req.Context(), caller, "people.member.reassign_data", "user", sourceUserID, payload.TargetAdminUserID, extractClientIP(req), map[string]any{
		"reassignedRoomsCount": summary.ReassignedRoomsCount,
		"reassignedFilesCount": summary.ReassignedFilesCount,
		"targetFolderId":       summary.TargetFolderID,
	})
	writeJSONSuccess(writer, http.StatusOK, summary)
}

func (srv *Server) handleConfigureVDRWatermark(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	roomID := req.PathValue("roomId")
	var cfg vfs.WatermarkConfig
	if err := decodeJSONBody(writer, req, &cfg); err != nil {
		writeAppError(writer, err)
		return
	}
	actor := srv.buildVFSAccessContext(req, &caller)
	if err := srv.vfsSvc.ConfigureVDRWatermark(req.Context(), actor, roomID, cfg); err != nil {
		writeAppError(writer, err)
		return
	}
	if srv.collabHub != nil {
		srv.collabHub.ReevaluateEntrySessions(req.Context(), "folder", roomID, "vdr_watermark_updated")
	}
	srv.recordAuditSafe(req.Context(), caller, "room.vdr_watermark.update", "folder", roomID, "", extractClientIP(req), map[string]any{
		"enabled": cfg.IsEnabled, "text": cfg.Text,
	})
	writeJSONSuccess(writer, http.StatusOK, cfg)
}

func (srv *Server) handleRenderVDRWatermark(writer http.ResponseWriter, req *http.Request, actor vfs.AccessContext) {
	roomID := req.PathValue("roomId")
	fileID := strings.TrimSpace(req.URL.Query().Get("fileId"))
	viewerName, viewerEmail := resolveWatermarkIdentity(req, actor)
	rendered, isEnabled, err := srv.vfsSvc.RenderDynamicWatermark(
		req.Context(),
		actor,
		roomID,
		viewerName,
		viewerEmail,
		extractClientIP(req),
		fileID,
	)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, map[string]any{
		"isEnabled": isEnabled,
		"watermark": rendered,
	})
}

func resolveWatermarkIdentity(req *http.Request, actor vfs.AccessContext) (string, string) {
	if principal, hasPrincipal := getPrincipalFromContext(req.Context()); hasPrincipal {
		return principal.DisplayName, principal.Email
	}
	if actor.IsAuthenticated {
		return actor.UserID, ""
	}
	return "External Visitor", ""
}

func (srv *Server) handleConfigureRoomLifetime(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	roomID := req.PathValue("roomId")
	var cfg vfs.RoomLifetimeConfig
	if err := decodeJSONBody(writer, req, &cfg); err != nil {
		writeAppError(writer, err)
		return
	}
	actor := srv.buildVFSAccessContext(req, &caller)
	if err := srv.vfsSvc.ConfigureRoomLifetime(req.Context(), actor, roomID, cfg); err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, cfg)
}

func (srv *Server) handleReorderVDREntries(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	folderID := req.PathValue("folderId")
	var payload reorderVDRPayload
	if err := decodeJSONBody(writer, req, &payload); err != nil {
		writeAppError(writer, err)
		return
	}
	actor := srv.buildVFSAccessContext(req, &caller)
	if err := srv.vfsSvc.ReorderVDREntries(req.Context(), actor, folderID, payload.Items); err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"reordered": true})
}

func (srv *Server) handleGetVDRIndexTree(writer http.ResponseWriter, req *http.Request, actor vfs.AccessContext) {
	roomID := req.PathValue("roomId")
	items, _, err := srv.vfsSvc.BuildVDRIndexTree(req.Context(), actor, roomID)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, items)
}

func (srv *Server) handleExportVDRIndexWorkbook(writer http.ResponseWriter, req *http.Request, actor vfs.AccessContext) {
	roomID := req.PathValue("roomId")
	fileName, xlsxBytes, err := srv.vfsSvc.ExportVDRIndexWorkbook(req.Context(), actor, roomID)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writer.Header().Set("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
	writer.Header().Set("Content-Length", strconv.Itoa(len(xlsxBytes)))
	writer.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=%q", fileName))
	writer.WriteHeader(http.StatusOK)
	if _, writeErr := writer.Write(xlsxBytes); writeErr != nil {
		slog.Warn("write VDR index xlsx stream failed", "err", writeErr)
	}
}

func (srv *Server) handleEnsureRegularRoomAIFolder(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	roomID := req.PathValue("roomId")
	actor := srv.buildVFSAccessContext(req, &caller)
	aiFolder, err := srv.vfsSvc.EnsureRegularRoomHiddenAIFolder(req.Context(), actor, roomID)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, aiFolder)
}

func (srv *Server) handleSetFormStartFilling(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	fileID := req.PathValue("fileId")
	var payload startFormFillingPayload
	if err := decodeJSONBody(writer, req, &payload); err != nil {
		writeAppError(writer, err)
		return
	}
	actor := srv.buildVFSAccessContext(req, &caller)
	if err := srv.vfsSvc.SetFormStartFilling(req.Context(), actor, fileID, payload.Enabled, payload.FieldOrder); err != nil {
		writeAppError(writer, err)
		return
	}
	if srv.collabHub != nil {
		srv.collabHub.ReevaluateEntrySessions(req.Context(), "file", fileID, "form_filling_state_changed")
	}
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"startFilling": payload.Enabled})
}

func (srv *Server) handleOpenFormForFilling(writer http.ResponseWriter, req *http.Request, actor vfs.AccessContext) {
	fileID := req.PathValue("fileId")
	openSess, err := srv.vfsSvc.OpenFormForFilling(req.Context(), actor, fileID)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, openSess)
}

func (srv *Server) handleSubmitFillingForm(writer http.ResponseWriter, req *http.Request, actor vfs.AccessContext) {
	fileID := req.PathValue("fileId")
	if rateErr := srv.checkFormSubmitRateLimit(fileID, extractClientIP(req)); rateErr != nil {
		writeAppError(writer, rateErr)
		return
	}
	var payload submitFormPayload
	if err := decodeJSONBody(writer, req, &payload); err != nil {
		writeAppError(writer, err)
		return
	}
	var submittedBytes []byte
	if rawB64 := strings.TrimSpace(payload.ContentBase64); rawB64 != "" {
		decoded, b64Err := base64.StdEncoding.DecodeString(rawB64)
		if b64Err != nil {
			writeAppError(writer, apperr.BadRequest("invalid base64 in contentBase64"))
			return
		}
		submittedBytes = decoded
	}
	receipt, err := srv.vfsSvc.SubmitFillingForm(req.Context(), actor, fileID, payload.Fields, payload.SubmitterLabel, submittedBytes, payload.FieldOrder)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	srv.notifySummaryWorkbookUpdated(req, receipt.SummaryXlsxFileID, receipt.SummaryXlsxVersion)
	writeJSONSuccess(writer, http.StatusCreated, receipt)
}

func (srv *Server) notifySummaryWorkbookUpdated(req *http.Request, xlsxFileID string, xlsxVersion int) {
	if xlsxFileID == "" || xlsxVersion <= 0 {
		return
	}
	if srv.collabHub != nil {
		srv.collabHub.AdvanceRoomBaseVersion(xlsxFileID, xlsxVersion)
		srv.collabHub.BroadcastReloadVersion(xlsxFileID, xlsxVersion)
	}
	if srv.workspaceHub != nil {
		srv.workspaceHub.PublishEntryNudge(req.Context(), "file:version_updated", "file", xlsxFileID, map[string]any{
			"version": xlsxVersion,
		})
	}
}

func (srv *Server) handleAssignVDRFormRoles(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	fileID := req.PathValue("fileId")
	var payload assignVDRRolesPayload
	if err := decodeJSONBody(writer, req, &payload); err != nil {
		writeAppError(writer, err)
		return
	}
	actor := srv.buildVFSAccessContext(req, &caller)
	states, err := srv.vfsSvc.AssignVDRFormRoles(req.Context(), actor, fileID, payload.Assignments, payload.FieldOrder)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	if srv.collabHub != nil {
		srv.collabHub.ReevaluateEntrySessions(req.Context(), "file", fileID, "vdr_role_turn_changed")
	}
	writeJSONSuccess(writer, http.StatusOK, states)
}

func (srv *Server) handleGetVDRFormRoles(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	fileID := req.PathValue("fileId")
	actor := srv.buildVFSAccessContext(req, &caller)
	states, err := srv.vfsSvc.GetVDRFormRoleStates(req.Context(), actor, fileID)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, states)
}

func (srv *Server) handleAdvanceVDRFormRole(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	fileID := req.PathValue("fileId")
	roleName := req.PathValue("roleName")
	var payload advanceRoleActionPayload
	if err := decodeJSONBody(writer, req, &payload); err != nil {
		writeAppError(writer, err)
		return
	}
	actor := srv.buildVFSAccessContext(req, &caller)
	var summaryID string
	var summaryVer int
	states, err := srv.vfsSvc.AdvanceVDRFormRoleStep(req.Context(), actor, fileID, roleName, payload.Action, vfs.VDRRoleStepAdvanceOptions{
		Fields:             payload.Fields,
		FieldOrder:         payload.FieldOrder,
		SummaryXlsxFileID:  &summaryID,
		SummaryXlsxVersion: &summaryVer,
	})
	if err != nil {
		writeAppError(writer, err)
		return
	}
	if srv.collabHub != nil {
		srv.collabHub.ReevaluateEntrySessions(req.Context(), "file", fileID, "vdr_role_turn_changed")
	}
	if len(states) > 0 && areAllVDRRoleStepsComplete(states) {
		srv.recordAuditSafe(req.Context(), caller, "file.vdr_seal", "file", fileID, "", extractClientIP(req), map[string]any{
			"roleName": roleName, "summaryXlsxFileId": summaryID,
		})
	}
	srv.notifySummaryWorkbookUpdated(req, summaryID, summaryVer)
	writeJSONSuccess(writer, http.StatusOK, states)
}

func areAllVDRRoleStepsComplete(states []vfs.VDRRoleStepStatus) bool {
	for _, st := range states {
		if st.State != "Complete" {
			return false
		}
	}
	return len(states) > 0
}
