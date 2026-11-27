package httpapi

import (
	"net/http"
	"strings"

	"weboffice/docspace-server/internal/auth"
	"weboffice/docspace-server/internal/vfs"
)

type changeRoomOwnerPayload struct {
	NewOwnerUserID string `json:"newOwnerUserId"`
}

type updateRoomGroupPayload struct {
	Name string `json:"name"`
}

func (srv *Server) handleGetRoomSettings(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	roomID := req.PathValue("roomId")
	actor := srv.buildVFSAccessContext(req, &caller)
	view, err := srv.vfsSvc.GetRoomSettings(req.Context(), actor, roomID)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, view)
}

func (srv *Server) handleUpdateRoomSettings(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	roomID := req.PathValue("roomId")
	var payload vfs.UpdateRoomInput
	if err := decodeJSONBody(writer, req, &payload); err != nil {
		writeAppError(writer, err)
		return
	}
	actor := srv.buildVFSAccessContext(req, &caller)
	view, err := srv.vfsSvc.UpdateRoomSettings(req.Context(), actor, roomID, payload)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	if srv.collabHub != nil {
		srv.collabHub.ReevaluateEntrySessions(req.Context(), "folder", roomID, "room_settings_updated")
	}
	srv.recordAuditSafe(req.Context(), caller, "room.settings.update", "folder", roomID, "", extractClientIP(req), map[string]any{
		"isDenyDownload": view.IsDenyDownload, "quotaBytes": view.QuotaBytes,
	})
	writeJSONSuccess(writer, http.StatusOK, view)
}

func (srv *Server) handleDeleteRoom(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	roomID := req.PathValue("roomId")
	actor := srv.buildVFSAccessContext(req, &caller)
	if err := srv.vfsSvc.DeleteRoom(req.Context(), actor, roomID); err != nil {
		writeAppError(writer, err)
		return
	}
	if srv.collabHub != nil {
		srv.collabHub.ReevaluateEntrySessions(req.Context(), "folder", roomID, "room_deleted")
	}
	srv.recordAuditSafe(req.Context(), caller, "room.delete", "folder", roomID, "", extractClientIP(req), nil)
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"deleted": true})
}

func (srv *Server) handleLeaveRoom(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	roomID := req.PathValue("roomId")
	actor := srv.buildVFSAccessContext(req, &caller)
	if err := srv.vfsSvc.LeaveRoom(req.Context(), actor, roomID); err != nil {
		writeAppError(writer, err)
		return
	}
	if srv.collabHub != nil {
		srv.collabHub.ReevaluateEntrySessions(req.Context(), "folder", roomID, "member_left_room")
	}
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"left": true})
}

func (srv *Server) handleChangeRoomOwner(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	roomID := req.PathValue("roomId")
	var payload changeRoomOwnerPayload
	if err := decodeJSONBody(writer, req, &payload); err != nil {
		writeAppError(writer, err)
		return
	}
	cleanNewOwnerID := strings.TrimSpace(payload.NewOwnerUserID)
	actor := srv.buildVFSAccessContext(req, &caller)
	clientIP := extractClientIP(req)
	ctxWithIP := vfs.WithClientIP(req.Context(), clientIP)
	if err := srv.vfsSvc.ChangeRoomOwner(ctxWithIP, actor, roomID, cleanNewOwnerID); err != nil {
		writeAppError(writer, err)
		return
	}
	if srv.collabHub != nil {
		srv.collabHub.ReevaluateEntrySessions(req.Context(), "folder", roomID, "room_owner_changed")
	}
	srv.recordAuditSafe(req.Context(), caller, "room.change_owner", "folder", roomID, cleanNewOwnerID, clientIP, map[string]any{
		"newOwnerUserId": cleanNewOwnerID,
	})
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"ownerChanged": true})
}

func (srv *Server) handleUpdateRoomGroup(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	groupID := req.PathValue("groupId")
	var payload updateRoomGroupPayload
	if err := decodeJSONBody(writer, req, &payload); err != nil {
		writeAppError(writer, err)
		return
	}
	actor := srv.buildVFSAccessContext(req, &caller)
	grp, err := srv.vfsSvc.UpdateRoomGroup(req.Context(), actor, groupID, payload.Name)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, grp)
}

func (srv *Server) handleDeleteRoomGroup(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	groupID := req.PathValue("groupId")
	actor := srv.buildVFSAccessContext(req, &caller)
	if err := srv.vfsSvc.DeleteRoomGroup(req.Context(), actor, groupID); err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"deleted": true})
}

func (srv *Server) handleRemoveRoomFromGroup(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	groupID := req.PathValue("groupId")
	roomID := req.PathValue("roomId")
	actor := srv.buildVFSAccessContext(req, &caller)
	if err := srv.vfsSvc.RemoveRoomFromGroup(req.Context(), actor, groupID, roomID); err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"removed": true})
}
