package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"unicode/utf8"

	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/auth"
	"weboffice/docspace-server/internal/security"
)

type roomAgentConfigView struct {
	SystemPrompt  string   `json:"systemPrompt"`
	ModelOverride string   `json:"modelOverride"`
	Temperature   float64  `json:"temperature"`
	EnabledMcpIDs []string `json:"enabledMcpIds"`
}

type aiTaskAndSearchSettingsView struct {
	TaskModels map[string]string `json:"taskModels"`
	WebSearch  struct {
		Enabled     bool   `json:"enabled"`
		Provider    string `json:"provider"`
		EndpointURL string `json:"endpointUrl"`
	} `json:"webSearch"`
}

func (srv *Server) handleGetRoomAgentConfig(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	roomID := req.PathValue("roomId")
	actor := srv.buildVFSAccessContext(req, &caller)
	if srv.vfsSvc != nil {
		if _, err := srv.vfsSvc.ListFolderContents(req.Context(), actor, roomID); err != nil {
			writeAppError(writer, err)
			return
		}
	}
	cfg := srv.loadRoomAgentConfig(req.Context(), roomID)
	if srv.vfsSvc != nil && srv.vfsSvc.VerifyRoomManagerAccess(req.Context(), actor, roomID) != nil {
		cfg.SystemPrompt = ""
		cfg.EnabledMcpIDs = []string{}
	}
	writeJSONSuccess(writer, http.StatusOK, cfg)
}

const MAX_ROOM_AGENT_MCP_IDS = 32

func (srv *Server) handleUpdateRoomAgentConfig(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	roomID := req.PathValue("roomId")
	if err := srv.verifyAIRoomAgentConfigMutable(req, caller, roomID); err != nil {
		writeAppError(writer, err)
		return
	}
	var input roomAgentConfigView
	if err := decodeJSONBody(writer, req, &input); err != nil {
		writeAppError(writer, err)
		return
	}
	if err := srv.validateAndNormalizeRoomAgentConfig(req.Context(), caller, &input); err != nil {
		writeAppError(writer, err)
		return
	}
	rawJSON, err := json.Marshal(input)
	if err != nil {
		writeAppError(writer, apperr.BadRequest("invalid agent config"))
		return
	}
	if _, execErr := srv.pool.Exec(req.Context(), "UPDATE folders SET agent_config_json = $1::jsonb, updated_at = NOW() WHERE id = $2::uuid", string(rawJSON), roomID); execErr != nil {
		writeAppError(writer, apperr.Internal("httpapi.handleUpdateRoomAgentConfig update", execErr))
		return
	}
	srv.recordAuditSafe(req.Context(), caller, "room.agent_config.update", "folder", roomID, "", extractClientIP(req), map[string]any{
		"modelOverride": input.ModelOverride, "mcpCount": len(input.EnabledMcpIDs),
	})
	writeJSONSuccess(writer, http.StatusOK, input)
}

func (srv *Server) verifyAIRoomAgentConfigMutable(req *http.Request, caller auth.Principal, roomID string) error {
	var folderType, rootFolderType string
	const checkSQL = `SELECT folder_type, root_folder_type FROM folders WHERE id = $1::uuid`
	if err := srv.pool.QueryRow(req.Context(), checkSQL, roomID).Scan(&folderType, &rootFolderType); err != nil || rootFolderType == "trash_root" {
		return apperr.NotFound("room not found")
	}
	if rootFolderType == "archive_root" {
		return apperr.Conflict("cannot modify agent config of an archived room; unarchive it first")
	}
	if folderType != string(access.ROOM_AI) {
		return apperr.BadRequest("agent configuration is restricted to AI agent rooms")
	}
	if srv.vfsSvc == nil {
		return nil
	}
	return srv.vfsSvc.VerifyRoomManagerAccess(req.Context(), srv.buildVFSAccessContext(req, &caller), roomID)
}

func (srv *Server) validateAndNormalizeRoomAgentConfig(
	ctx context.Context,
	caller auth.Principal,
	input *roomAgentConfigView,
) error {
	input.SystemPrompt = strings.TrimSpace(input.SystemPrompt)
	if utf8.RuneCountInString(input.SystemPrompt) > MAX_ROOM_AGENT_PROMPT_RUNES {
		return apperr.BadRequest("systemPrompt exceeds maximum length of 8000 characters")
	}
	input.ModelOverride = strings.TrimSpace(input.ModelOverride)
	if input.ModelOverride != "" && !access.ResolvePortalCapabilities(caller.PortalType).CanManagePortal {
		trustedSet, err := srv.loadTrustedPortalAIModels(ctx)
		if err != nil {
			return err
		}
		if !trustedSet[input.ModelOverride] {
			return apperr.Forbidden("modelOverride must match one of the portal-approved AI models")
		}
	}
	if input.Temperature <= 0 || input.Temperature > 2 {
		input.Temperature = 0.7
	}
	normalizedIDs, mcpErr := normalizeBoundedAgentMCPIDs(input.EnabledMcpIDs)
	if mcpErr != nil {
		return mcpErr
	}
	input.EnabledMcpIDs = normalizedIDs
	return nil
}

func normalizeBoundedAgentMCPIDs(rawIDs []string) ([]string, error) {
	if len(rawIDs) == 0 {
		return []string{}, nil
	}
	deduped := make([]string, 0, len(rawIDs))
	seen := make(map[string]struct{}, len(rawIDs))
	for _, item := range rawIDs {
		trimmed := strings.TrimSpace(item)
		if trimmed == "" {
			continue
		}
		if _, exists := seen[trimmed]; !exists {
			seen[trimmed] = struct{}{}
			deduped = append(deduped, trimmed)
		}
	}
	if len(deduped) > MAX_ROOM_AGENT_MCP_IDS {
		return nil, apperr.BadRequest("enabledMcpIds must not exceed 32 servers")
	}
	return deduped, nil
}

func (srv *Server) loadTrustedPortalAIModels(ctx context.Context) (map[string]bool, error) {
	var chatModel, visionModel, imageModel, audioModel string
	var rawTasks []byte
	const sqlText = `
SELECT COALESCE(chat_model, ''), COALESCE(vision_model, ''), COALESCE(image_model, ''),
       COALESCE(audio_model, ''), COALESCE(task_models_json, '{}'::jsonb)
FROM ai_gateway_settings WHERE singleton_id = 1`
	if err := srv.pool.QueryRow(ctx, sqlText).Scan(&chatModel, &visionModel, &imageModel, &audioModel, &rawTasks); err != nil {
		return nil, apperr.Internal("httpapi.loadTrustedPortalAIModels query", err)
	}
	trusted := make(map[string]bool, 8)
	for _, modelName := range []string{chatModel, visionModel, imageModel, audioModel} {
		if trimmed := strings.TrimSpace(modelName); trimmed != "" {
			trusted[trimmed] = true
		}
	}
	taskMap := map[string]string{}
	if json.Unmarshal(rawTasks, &taskMap) == nil {
		for _, modelName := range taskMap {
			if trimmed := strings.TrimSpace(modelName); trimmed != "" {
				trusted[trimmed] = true
			}
		}
	}
	return trusted, nil
}

func (srv *Server) loadRoomAgentConfig(ctx context.Context, roomID string) roomAgentConfigView {
	out := roomAgentConfigView{Temperature: 0.7, EnabledMcpIDs: []string{}}
	cleanID := strings.TrimSpace(roomID)
	if cleanID == "" {
		return out
	}
	var raw []byte
	if err := srv.pool.QueryRow(ctx, "SELECT COALESCE(agent_config_json, '{}'::jsonb) FROM folders WHERE id = $1::uuid", cleanID).Scan(&raw); err != nil {
		return out
	}
	if json.Unmarshal(raw, &out) != nil {
		return roomAgentConfigView{Temperature: 0.7, EnabledMcpIDs: []string{}}
	}
	if out.EnabledMcpIDs == nil {
		out.EnabledMcpIDs = []string{}
	}
	return out
}

func (srv *Server) handleGetAITaskSettings(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	var rawTasks, rawSearch []byte
	const sqlText = `SELECT COALESCE(task_models_json, '{}'::jsonb), COALESCE(web_search_json, '{}'::jsonb) FROM ai_gateway_settings WHERE singleton_id = 1`
	out := aiTaskAndSearchSettingsView{TaskModels: map[string]string{}}
	if err := srv.pool.QueryRow(req.Context(), sqlText).Scan(&rawTasks, &rawSearch); err == nil {
		if json.Unmarshal(rawTasks, &out.TaskModels) != nil {
			out.TaskModels = map[string]string{}
		}
		if json.Unmarshal(rawSearch, &out.WebSearch) != nil {
			out.WebSearch.Enabled = false
		}
	}
	if !access.ResolvePortalCapabilities(caller.PortalType).CanManagePortal {
		out.WebSearch.EndpointURL = ""
	}
	writeJSONSuccess(writer, http.StatusOK, out)
}

func (srv *Server) handleUpdateAITaskSettings(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	if !access.ResolvePortalCapabilities(caller.PortalType).CanManagePortal {
		writeAppError(writer, apperr.Forbidden("only portal owner or admin can update AI task settings"))
		return
	}
	var input aiTaskAndSearchSettingsView
	if err := decodeJSONBody(writer, req, &input); err != nil {
		writeAppError(writer, err)
		return
	}
	if input.TaskModels == nil {
		input.TaskModels = map[string]string{}
	}
	if cleanSearchURL := strings.TrimSpace(input.WebSearch.EndpointURL); cleanSearchURL != "" {
		if err := security.ValidateSafeOutboundURL(cleanSearchURL); err != nil {
			writeAppError(writer, err)
			return
		}
		input.WebSearch.EndpointURL = cleanSearchURL
	}
	tasksJSON, err1 := json.Marshal(input.TaskModels)
	searchJSON, err2 := json.Marshal(input.WebSearch)
	if err1 != nil || err2 != nil {
		writeAppError(writer, apperr.BadRequest("invalid AI task settings"))
		return
	}
	const updSQL = `UPDATE ai_gateway_settings SET task_models_json = $1::jsonb, web_search_json = $2::jsonb, updated_at = NOW() WHERE singleton_id = 1`
	if _, err := srv.pool.Exec(req.Context(), updSQL, string(tasksJSON), string(searchJSON)); err != nil {
		writeAppError(writer, apperr.Internal("httpapi.handleUpdateAITaskSettings update", err))
		return
	}
	writeJSONSuccess(writer, http.StatusOK, input)
}
