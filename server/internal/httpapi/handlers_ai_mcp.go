package httpapi

import (
	"net/http"

	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/auth"
)

func (srv *Server) handleGetAISettings(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	view, err := srv.authSvc.GetAIGatewaySettings(req.Context())
	if err != nil {
		writeAppError(writer, err)
		return
	}
	if !access.ResolvePortalCapabilities(caller.PortalType).CanManagePortal {
		view.BaseURL = ""
		view.APIKeyMask = ""
	}
	writeJSONSuccess(writer, http.StatusOK, view)
}

func (srv *Server) handleUpdateAISettings(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	var input auth.UpdateAIGatewayInput
	if err := decodeJSONBody(writer, req, &input); err != nil {
		writeAppError(writer, err)
		return
	}
	view, err := srv.authSvc.UpdateAIGatewaySettings(req.Context(), caller, input)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, view)
}

func (srv *Server) handleTestAIConnection(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	detail, err := srv.authSvc.TestAIGatewayConnection(req.Context(), caller)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"ok": true, "detail": detail})
}

func (srv *Server) handleListMCPServers(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	list, err := srv.authSvc.ListMCPServers(req.Context(), caller)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, list)
}

func (srv *Server) handleCreateMCPServer(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	var input auth.UpsertMCPServerInput
	if err := decodeJSONBody(writer, req, &input); err != nil {
		writeAppError(writer, err)
		return
	}
	rec, err := srv.authSvc.CreateMCPServer(req.Context(), caller, input)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusCreated, rec)
}

func (srv *Server) handleUpdateMCPServer(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	serverID := req.PathValue("serverId")
	var input auth.UpsertMCPServerInput
	if err := decodeJSONBody(writer, req, &input); err != nil {
		writeAppError(writer, err)
		return
	}
	rec, err := srv.authSvc.UpdateMCPServer(req.Context(), caller, serverID, input)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, rec)
}

func (srv *Server) handleDeleteMCPServer(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	serverID := req.PathValue("serverId")
	if err := srv.authSvc.DeleteMCPServer(req.Context(), caller, serverID); err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"deleted": true})
}

func (srv *Server) handleProbeMCPServer(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	serverID := req.PathValue("serverId")
	rec, err := srv.authSvc.ProbeMCPServerTools(req.Context(), caller, serverID)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, rec)
}
