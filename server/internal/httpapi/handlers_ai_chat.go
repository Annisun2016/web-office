package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/auth"
	"weboffice/docspace-server/internal/security"
	"weboffice/docspace-server/internal/vfs"
)

const (
	MAX_AI_KB_FILES             = 8
	MAX_AI_KB_SCAN_FILES        = 40
	MAX_AI_DOC_READ_BYTES       = 1024 * 1024
	MAX_AI_DOC_RUNES            = 2000
	MAX_AI_TOTAL_KB_RUNES       = 8000
	KB_CHUNK_TARGET_RUNES       = 600
	KB_SINGLE_DOC_MAX_RUNES     = 48000
	MAX_MCP_TOOL_ROUNDS         = 4
	MAX_TOOL_CALLS_PER_ROUND    = 8
	MAX_AI_INPUT_MESSAGES       = 64
	MAX_AI_INPUT_TOTAL_CHARS    = 128000
	MAX_ROOM_AGENT_PROMPT_RUNES = 8000
)

type aiChatInputMessage struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}

type aiChatRequest struct {
	FileID   string               `json:"fileId"`
	FolderID string               `json:"folderId"`
	RoomID   string               `json:"roomId"`
	Stream   bool                 `json:"stream"`
	Messages []aiChatInputMessage `json:"messages"`
}

type mcpToolCallLog struct {
	ServerName    string `json:"serverName"`
	ToolName      string `json:"toolName"`
	Arguments     string `json:"arguments"`
	ResultPreview string `json:"resultPreview"`
	IsError       bool   `json:"isError"`
}

type aiChatResponse struct {
	Reply          string           `json:"reply"`
	Model          string           `json:"model"`
	UsedDocCount   int              `json:"usedDocCount"`
	UsedDocTitles  []string         `json:"usedDocTitles"`
	ToolCallsTrace []mcpToolCallLog `json:"toolCallsTrace"`
}

type activeMCPToolBinding struct {
	Alias              string
	ServerName         string
	Transport          string
	ServerURL          string
	AuthHeader         string
	ToolName           string
	Description        string
	InputSchema        map[string]any
	IsBuiltinWebSearch bool
}

type openAIChatToolCall struct {
	ID       string `json:"id"`
	Type     string `json:"type"`
	Function struct {
		Name      string `json:"name"`
		Arguments string `json:"arguments"`
	} `json:"function"`
}

type openAIChatResp struct {
	Choices []struct {
		Message struct {
			Role      string               `json:"role"`
			Content   string               `json:"content"`
			ToolCalls []openAIChatToolCall `json:"tool_calls"`
		} `json:"message"`
	} `json:"choices"`
}

func (srv *Server) ensurePortalAIServicesEnabled(ctx context.Context) error {
	var portalAIEnabled bool
	const sqlText = `SELECT COALESCE(ai_services_enabled, TRUE) FROM portal_settings WHERE singleton_id = 1`
	if err := srv.pool.QueryRow(ctx, sqlText).Scan(&portalAIEnabled); err == nil && !portalAIEnabled {
		return apperr.Forbidden("门户管理员已在系统设置中全局关闭 AI 服务")
	}
	return nil
}

func (srv *Server) handleAIChat(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	if err := srv.ensurePortalAIServicesEnabled(req.Context()); err != nil {
		writeAppError(writer, err)
		return
	}
	var input aiChatRequest
	if err := decodeJSONBody(writer, req, &input); err != nil {
		writeAppError(writer, err)
		return
	}
	if err := validateAIChatInputMessages(input.Messages); err != nil {
		writeAppError(writer, err)
		return
	}
	cfg, wireMessages, bindings, usedTitles, err := srv.prepareAIChatExecution(req, caller, input)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	if input.Stream {
		if len(bindings) == 0 {
			srv.streamOpenAIChat(writer, req.Context(), cfg, wireMessages, usedTitles, nil)
			return
		}
		srv.streamAIChatWithToolLoop(writer, req.Context(), cfg, wireMessages, bindings, usedTitles)
		return
	}
	reply, trace, usedModel, err := executeLLMWithMCPToolLoop(req.Context(), cfg, wireMessages, bindings)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, aiChatResponse{
		Reply: reply, Model: usedModel, UsedDocCount: len(usedTitles), UsedDocTitles: usedTitles, ToolCallsTrace: trace,
	})
}

func validateAIChatInputMessages(messages []aiChatInputMessage) error {
	if len(messages) == 0 {
		return apperr.BadRequest("messages are required")
	}
	if len(messages) > MAX_AI_INPUT_MESSAGES {
		return apperr.BadRequest("messages count exceeds maximum limit of 64")
	}
	totalChars := 0
	for _, msg := range messages {
		if len(msg.Content) > MAX_AI_INPUT_TOTAL_CHARS*4 {
			return apperr.BadRequest("messages total length exceeds 128000 characters limit")
		}
		totalChars += utf8.RuneCountInString(msg.Content)
		if totalChars > MAX_AI_INPUT_TOTAL_CHARS {
			return apperr.BadRequest("messages total length exceeds 128000 characters limit")
		}
	}
	return nil
}

func (srv *Server) prepareAIChatExecution(
	req *http.Request,
	caller auth.Principal,
	input aiChatRequest,
) (runtimeAIGatewayConfig, []map[string]any, []activeMCPToolBinding, []string, error) {
	if err := verifyAIChatAPIKeyContextScopes(caller, input); err != nil {
		return runtimeAIGatewayConfig{}, nil, nil, nil, err
	}
	actor := srv.buildVFSAccessContext(req, &caller)
	effectiveRoomID, err := srv.verifyAIChatScopeTargets(req.Context(), caller, actor, input)
	if err != nil {
		return runtimeAIGatewayConfig{}, nil, nil, nil, err
	}
	cfg, err := srv.loadRuntimeAIGateway(req.Context())
	if err != nil {
		return runtimeAIGatewayConfig{}, nil, nil, nil, err
	}
	userQuery := extractLatestUserPrompt(input.Messages)
	kbText, usedTitles := srv.extractKnowledgeBaseContext(req.Context(), actor, input.FileID, effectiveRoomID, input.FolderID, userQuery)
	agentCfg := srv.loadRoomAgentConfig(req.Context(), effectiveRoomID)
	applyAgentOverrides(&cfg, agentCfg)
	if strings.TrimSpace(agentCfg.ModelOverride) == "" {
		srv.applyTaskModelRoutingIfMatched(req.Context(), &cfg, input.Messages)
	}
	bindings := srv.resolveCallerMCPToolBindings(req.Context(), caller.PortalType, effectiveRoomID, agentCfg.EnabledMcpIDs)
	wireMessages := buildInitialChatWireMessages(input.Messages, kbText)
	if cleanPrompt := truncateRunesRaw(strings.TrimSpace(agentCfg.SystemPrompt), MAX_ROOM_AGENT_PROMPT_RUNES); cleanPrompt != "" {
		wireMessages = append([]map[string]any{{"role": "system", "content": cleanPrompt}}, wireMessages...)
	}
	return cfg, wireMessages, bindings, usedTitles, nil
}

func verifyAIChatAPIKeyContextScopes(caller auth.Principal, input aiChatRequest) error {
	if !caller.IsAPIKeyAuth {
		return nil
	}
	hasFileCtx := strings.TrimSpace(input.FileID) != "" || strings.TrimSpace(input.FolderID) != "" || strings.TrimSpace(input.RoomID) != ""
	if hasFileCtx && !access.HasScope(caller.APIKeyScopes, "files", false) {
		return apperr.Forbidden("API key lacks required scope: files:read")
	}
	if strings.TrimSpace(input.RoomID) != "" && !access.HasScope(caller.APIKeyScopes, "rooms", false) {
		return apperr.Forbidden("API key lacks required scope: rooms:read")
	}
	return nil
}

func extractLatestUserPrompt(messages []aiChatInputMessage) string {
	for idx := len(messages) - 1; idx >= 0; idx-- {
		if strings.EqualFold(strings.TrimSpace(messages[idx].Role), "user") {
			if txt := strings.TrimSpace(messages[idx].Content); txt != "" {
				return txt
			}
		}
	}
	if len(messages) > 0 {
		return strings.TrimSpace(messages[len(messages)-1].Content)
	}
	return ""
}

func (srv *Server) verifyAIChatScopeTargets(
	ctx context.Context,
	caller auth.Principal,
	actor vfs.AccessContext,
	input aiChatRequest,
) (string, error) {
	effectiveRoomID := strings.TrimSpace(input.RoomID)
	if srv.vfsSvc == nil {
		return effectiveRoomID, nil
	}
	if effectiveRoomID != "" {
		if _, err := srv.vfsSvc.GetReadableFolderEntry(ctx, actor, effectiveRoomID); err != nil {
			return "", err
		}
	}
	if cleanFolderID := strings.TrimSpace(input.FolderID); cleanFolderID != "" {
		folderRoomID, err := srv.verifyAIChatFolderTarget(ctx, caller, actor, cleanFolderID, effectiveRoomID)
		if err != nil {
			return "", err
		}
		if effectiveRoomID == "" {
			effectiveRoomID = folderRoomID
		}
	}
	if cleanFileID := strings.TrimSpace(input.FileID); cleanFileID != "" {
		fileRoomID, err := srv.verifyAIChatFileTarget(ctx, caller, actor, cleanFileID, effectiveRoomID)
		if err != nil {
			return "", err
		}
		if effectiveRoomID == "" {
			effectiveRoomID = fileRoomID
		}
	}
	return effectiveRoomID, nil
}

func (srv *Server) verifyAIChatFolderTarget(
	ctx context.Context,
	caller auth.Principal,
	actor vfs.AccessContext,
	cleanFolderID string,
	explicitRoomID string,
) (string, error) {
	folderEntry, err := srv.vfsSvc.GetReadableFolderEntry(ctx, actor, cleanFolderID)
	if err != nil {
		return "", err
	}
	rootRoomID := strings.TrimSpace(folderEntry.RootRoomID)
	if caller.IsAPIKeyAuth && rootRoomID != "" && !access.HasScope(caller.APIKeyScopes, "rooms", false) {
		return "", apperr.Forbidden("API key lacks required scope: rooms:read")
	}
	if explicitRoomID != "" && rootRoomID != explicitRoomID {
		return "", apperr.Forbidden("folder does not belong to specified room")
	}
	return rootRoomID, nil
}

func (srv *Server) verifyAIChatFileTarget(
	ctx context.Context,
	caller auth.Principal,
	actor vfs.AccessContext,
	cleanFileID string,
	explicitRoomID string,
) (string, error) {
	meta, handle, err := srv.vfsSvc.OpenFileForEditorRead(ctx, actor, cleanFileID)
	if err != nil {
		return "", err
	}
	if closeErr := handle.Close(); closeErr != nil {
		return "", apperr.Internal("httpapi.verifyAIChatScopeTargets close file", closeErr)
	}
	if isUnstartedFormHiddenFromFiller(meta) {
		return "", apperr.Forbidden("form template has not started collecting responses yet")
	}
	rootRoomID := strings.TrimSpace(meta.RootRoomID)
	if caller.IsAPIKeyAuth && rootRoomID != "" && !access.HasScope(caller.APIKeyScopes, "rooms", false) {
		return "", apperr.Forbidden("API key lacks required scope: rooms:read")
	}
	if explicitRoomID != "" && rootRoomID != explicitRoomID {
		return "", apperr.Forbidden("file does not belong to specified room")
	}
	return rootRoomID, nil
}

func (srv *Server) resolveCallerMCPToolBindings(
	ctx context.Context,
	portalType access.PortalUserType,
	cleanRoomID string,
	enabledMcpIDs []string,
) []activeMCPToolBinding {
	if portalType == access.PORTAL_GUEST {
		return nil
	}
	var bindings []activeMCPToolBinding
	if cleanRoomID != "" {
		bindings = srv.loadEnabledMCPToolBindings(ctx, enabledMcpIDs)
	} else if access.ResolvePortalCapabilities(portalType).CanManagePortal {
		bindings = srv.loadAllEnabledMCPToolBindings(ctx)
	}
	if wsBinding, hasWS := srv.loadRuntimeWebSearchBinding(ctx); hasWS {
		bindings = append(bindings, wsBinding)
	}
	return bindings
}

func (srv *Server) streamOpenAIChat(
	writer http.ResponseWriter,
	ctx context.Context,
	cfg runtimeAIGatewayConfig,
	messages []map[string]any,
	usedTitles []string,
	trace []mcpToolCallLog,
) {
	reqCtx, cancel := context.WithTimeout(ctx, TOOL_LOOP_STREAM_TIMEOUT)
	defer cancel()
	sess := &sseStreamSession{writer: writer}
	srv.streamOpenAIChatWithSession(sess, reqCtx, cfg, messages, usedTitles, trace)
}

func extractStreamDeltaText(rawJSON string) string {
	var chunk struct {
		Choices []struct {
			Delta struct {
				Content string `json:"content"`
			} `json:"delta"`
		} `json:"choices"`
	}
	if json.Unmarshal([]byte(rawJSON), &chunk) != nil || len(chunk.Choices) == 0 {
		return ""
	}
	return chunk.Choices[0].Delta.Content
}

func writeSSEFrame(writer http.ResponseWriter, flusher http.Flusher, payload map[string]any) {
	encoded, err := json.Marshal(payload)
	if err != nil {
		return
	}
	if _, err := writer.Write([]byte("data: ")); err != nil {
		return
	}
	if _, err := writer.Write(encoded); err != nil {
		return
	}
	if _, err := writer.Write([]byte("\n\n")); err != nil {
		return
	}
	flusher.Flush()
}

func applyAgentOverrides(cfg *runtimeAIGatewayConfig, agentCfg roomAgentConfigView) {
	if strings.TrimSpace(agentCfg.ModelOverride) != "" {
		cfg.chatModel = strings.TrimSpace(agentCfg.ModelOverride)
	}
	if agentCfg.Temperature > 0 && agentCfg.Temperature <= 2 {
		cfg.temperature = agentCfg.Temperature
	}
}

func (srv *Server) applyTaskModelRoutingIfMatched(ctx context.Context, cfg *runtimeAIGatewayConfig, msgs []aiChatInputMessage) {
	if len(msgs) == 0 {
		return
	}
	lastPrompt := strings.ToLower(strings.TrimSpace(msgs[len(msgs)-1].Content))
	var rawTasks []byte
	if err := srv.pool.QueryRow(ctx, "SELECT COALESCE(task_models_json, '{}'::jsonb) FROM ai_gateway_settings WHERE singleton_id = 1").Scan(&rawTasks); err != nil {
		return
	}
	taskMap := map[string]string{}
	if json.Unmarshal(rawTasks, &taskMap) != nil {
		return
	}
	if (strings.Contains(lastPrompt, "翻译") || strings.Contains(lastPrompt, "translate")) && strings.TrimSpace(taskMap["translate"]) != "" {
		targetModel := strings.TrimSpace(taskMap["translate"])
		cfg.isTaskRouted = targetModel != cfg.primaryChatModel
		cfg.chatModel = targetModel
		return
	}
	if (strings.Contains(lastPrompt, "总结") || strings.Contains(lastPrompt, "摘要") || strings.Contains(lastPrompt, "summarize")) && strings.TrimSpace(taskMap["summary"]) != "" {
		targetModel := strings.TrimSpace(taskMap["summary"])
		cfg.isTaskRouted = targetModel != cfg.primaryChatModel
		cfg.chatModel = targetModel
	}
}

type runtimeAIGatewayConfig struct {
	baseURL          string
	apiKey           string
	chatModel        string
	primaryChatModel string
	isTaskRouted     bool
	temperature      float64
}

func (srv *Server) loadRuntimeAIGateway(ctx context.Context) (runtimeAIGatewayConfig, error) {
	if err := srv.ensurePortalAIServicesEnabled(ctx); err != nil {
		return runtimeAIGatewayConfig{}, err
	}
	var isEnabled bool
	var cfg runtimeAIGatewayConfig
	const sqlText = `SELECT is_enabled, base_url, api_key, chat_model FROM ai_gateway_settings WHERE singleton_id = 1`
	if err := srv.pool.QueryRow(ctx, sqlText).Scan(&isEnabled, &cfg.baseURL, &cfg.apiKey, &cfg.chatModel); err != nil {
		return runtimeAIGatewayConfig{}, apperr.Internal("httpapi.loadRuntimeAIGateway scan", err)
	}
	cfg.primaryChatModel = strings.TrimSpace(cfg.chatModel)
	if strings.TrimSpace(cfg.apiKey) == "" {
		cfg.apiKey = auth.ResolveFallbackAIAPIKey()
	}
	if !isEnabled || strings.TrimSpace(cfg.apiKey) == "" || strings.TrimSpace(cfg.baseURL) == "" {
		return runtimeAIGatewayConfig{}, apperr.BadRequest("AI 模型网关尚未启用或未配置 API Key，请前往「系统设置 → 集成与 AI」完成配置")
	}
	return cfg, nil
}

func isUnstartedFormHiddenFromFiller(entry vfs.FileEntry) bool {
	return entry.RootRoomType == string(access.ROOM_FILLING_FORMS) &&
		!entry.IsFormFillingStarted &&
		!entry.Capabilities.CanManageRoom &&
		!entry.Capabilities.CanCreateContent
}

func (srv *Server) extractKnowledgeBaseContext(
	ctx context.Context,
	actor vfs.AccessContext,
	fileID string,
	roomID string,
	folderID string,
	userQuery string,
) (string, []string) {
	if srv.blobStore == nil || srv.ensurePortalAIServicesEnabled(ctx) != nil {
		return "", []string{}
	}
	if cleanFileID := strings.TrimSpace(fileID); cleanFileID != "" {
		if text, title := srv.extractSingleFileExcerpt(ctx, actor, cleanFileID, userQuery); text != "" {
			return text, []string{title}
		}
	}
	cleanRoomID := strings.TrimSpace(roomID)
	cleanFolderID := strings.TrimSpace(folderID)
	targetID := cleanRoomID
	if targetID == "" {
		targetID = cleanFolderID
	}
	if targetID == "" {
		return "", []string{}
	}
	allowFormDone := true
	if srv.vfsSvc != nil {
		folderEntry, err := srv.vfsSvc.GetReadableFolderEntry(ctx, actor, targetID)
		if err != nil {
			return "", []string{}
		}
		allowFormDone = folderEntry.Capabilities.CanManageRoom
	}
	return srv.collectKnowledgeBaseExcerpts(ctx, actor, targetID, cleanFolderID, allowFormDone, userQuery)
}

func (srv *Server) extractSingleFileExcerpt(
	ctx context.Context,
	actor vfs.AccessContext,
	fileID string,
	userQuery string,
) (string, string) {
	if srv.vfsSvc == nil {
		return "", ""
	}
	meta, handle, err := srv.vfsSvc.OpenFileForEditorRead(ctx, actor, fileID)
	if err != nil {
		return "", ""
	}
	defer handle.Close()
	if isUnstartedFormHiddenFromFiller(meta) {
		return "", ""
	}
	fullText := truncateRunesRaw(extractPlainTextFromOpenFile(handle, meta.Ext, MAX_AI_DOC_READ_BYTES), KB_SINGLE_DOC_MAX_RUNES)
	if strings.TrimSpace(fullText) == "" {
		return "", ""
	}
	if len([]rune(fullText)) <= MAX_AI_TOTAL_KB_RUNES {
		return "\n--- 文档：《" + meta.Title + "》 ---\n" + fullText + "\n", meta.Title
	}
	docs := []kbDocCandidate{{OrderIdx: 0, Title: meta.Title, FullText: fullText}}
	assembled, _ := rankAndAssembleKBContext(docs, userQuery)
	if assembled != "" {
		return assembled, meta.Title
	}
	return "\n--- 文档：《" + meta.Title + "》 ---\n" + truncateRunes(fullText, MAX_AI_TOTAL_KB_RUNES) + "\n", meta.Title
}

const kbExcerptsRecursiveSQL = `
WITH RECURSIVE sub AS (
  SELECT id, folder_type, (id::text = $2 OR folder_type = 'ai_chat_outputs') AS allow_chat_outputs
  FROM folders
  WHERE id = $1::uuid AND root_folder_type <> 'trash_root'
    AND (folder_type <> 'form_done_folder' OR $4 = TRUE)
  UNION ALL
  SELECT f.id, f.folder_type, (sub.allow_chat_outputs OR f.id::text = $2)
  FROM folders f JOIN sub ON f.parent_id = sub.id
  WHERE f.root_folder_type <> 'trash_root'
    AND f.folder_type NOT IN ('in_process_form_folder', 'ai_hidden')
    AND (f.folder_type <> 'form_done_folder' OR $4 = TRUE)
    AND (f.folder_type <> 'ai_chat_outputs' OR sub.allow_chat_outputs OR f.id::text = $2)
)
SELECT fl.id::text, fl.folder_id::text, fl.root_folder_type, COALESCE(fl.root_room_id::text, ''),
       COALESCE((SELECT rm.folder_type FROM folders rm WHERE rm.id = fl.root_room_id), ''),
       EXISTS (SELECT 1 FROM form_properties fp WHERE fp.file_id = fl.id AND fp.start_filling = TRUE),
       fl.owner_id::text, fl.title, COALESCE(fl.ext, ''), COALESCE(fl.blob_key, ''), sub.folder_type
FROM files fl JOIN sub ON fl.folder_id = sub.id
WHERE fl.root_folder_type <> 'trash_root' AND COALESCE(fl.blob_key, '') <> ''
ORDER BY (CASE WHEN sub.folder_type = 'ai_knowledge' THEN 0 ELSE 1 END) ASC, fl.updated_at DESC
LIMIT $3`

type kbDocCandidate struct {
	OrderIdx   int
	Title      string
	FolderType string
	FullText   string
}

type kbScoredChunk struct {
	DocIdx   int
	ChunkIdx int
	Text     string
	RuneLen  int
	Score    float64
}

type kbQueryFeatures struct {
	keywords []string
	bigrams  []string
	hanChars []rune
}

func (srv *Server) collectKnowledgeBaseExcerpts(
	ctx context.Context,
	actor vfs.AccessContext,
	targetID string,
	explicitFolderID string,
	allowFormDone bool,
	userQuery string,
) (string, []string) {
	rows, err := srv.pool.Query(ctx, kbExcerptsRecursiveSQL, targetID, explicitFolderID, MAX_AI_KB_SCAN_FILES, allowFormDone)
	if err != nil {
		return "", []string{}
	}
	defer rows.Close()
	candidates := srv.scanReadableKBCandidates(ctx, actor, rows)
	if len(candidates) == 0 {
		return "", []string{}
	}
	return rankAndAssembleKBContext(candidates, userQuery)
}

func (srv *Server) scanReadableKBCandidates(
	ctx context.Context,
	actor vfs.AccessContext,
	rows interface {
		Next() bool
		Scan(dest ...any) error
	},
) []kbDocCandidate {
	candidates := make([]kbDocCandidate, 0, MAX_AI_KB_FILES)
	for rows.Next() {
		var cand vfs.FileEntry
		var blobKey, folderType string
		if rows.Scan(&cand.ID, &cand.FolderID, &cand.RootFolderType, &cand.RootRoomID, &cand.RootRoomType, &cand.IsFormFillingStarted, &cand.OwnerID, &cand.Title, &cand.Ext, &blobKey, &folderType) != nil {
			continue
		}
		if !srv.canActorReadCandidateFile(ctx, actor, cand) {
			continue
		}
		if fullText := srv.readBlobPlainTextRawWithLimit(blobKey, cand.Ext, KB_SINGLE_DOC_MAX_RUNES); strings.TrimSpace(fullText) != "" {
			candidates = append(candidates, kbDocCandidate{OrderIdx: len(candidates), Title: cand.Title, FolderType: folderType, FullText: fullText})
		}
	}
	return candidates
}

func rankAndAssembleKBContext(docs []kbDocCandidate, userQuery string) (string, []string) {
	features := buildKBQueryFeatures(userQuery)
	allChunks, maxScore := scoreAllCandidateChunks(docs, features)
	if maxScore <= 0 || len(allChunks) == 0 {
		return buildFallbackHeadExcerpts(docs)
	}
	selected := selectTopScoredKBChunks(allChunks)
	if len(selected) == 0 {
		return buildFallbackHeadExcerpts(docs)
	}
	return formatSelectedKBChunksByDoc(docs, selected)
}

func buildKBQueryFeatures(query string) kbQueryFeatures {
	lower := strings.ToLower(strings.TrimSpace(query))
	if lower == "" {
		return kbQueryFeatures{}
	}
	kwSet, bgSet, hanSet := scanKBQueryRuns(lower)
	return finalizeKBQueryFeatures(kwSet, bgSet, hanSet)
}

func scanKBQueryRuns(lower string) (map[string]bool, map[string]bool, map[rune]bool) {
	kwSet := map[string]bool{}
	bgSet := map[string]bool{}
	hanSet := map[rune]bool{}
	var asciiBuf, hanBuf []rune
	for _, ch := range lower + " " {
		if unicode.Is(unicode.Han, ch) {
			recordASCIIRun(kwSet, &asciiBuf)
			hanBuf = append(hanBuf, ch)
		} else if (ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9') || ch == '_' || ch == '-' {
			recordHanBigrams(bgSet, hanSet, &hanBuf)
			asciiBuf = append(asciiBuf, ch)
		} else {
			recordASCIIRun(kwSet, &asciiBuf)
			recordHanBigrams(bgSet, hanSet, &hanBuf)
		}
	}
	return kwSet, bgSet, hanSet
}

func recordASCIIRun(kwSet map[string]bool, buf *[]rune) {
	if len(*buf) >= 2 {
		kwSet[string(*buf)] = true
	}
	*buf = (*buf)[:0]
}

func recordHanBigrams(bgSet map[string]bool, hanSet map[rune]bool, buf *[]rune) {
	runes := *buf
	for i := 0; i+1 < len(runes); i++ {
		bgSet[string(runes[i:i+2])] = true
	}
	for _, r := range runes {
		hanSet[r] = true
	}
	*buf = runes[:0]
}

func finalizeKBQueryFeatures(kwSet map[string]bool, bgSet map[string]bool, hanSet map[rune]bool) kbQueryFeatures {
	stopBigrams := map[string]bool{
		"请问": true, "什么": true, "怎么": true, "如何": true, "一下": true, "帮我": true, "根据": true, "文档": true,
	}
	var out kbQueryFeatures
	for kw := range kwSet {
		out.keywords = append(out.keywords, kw)
	}
	for bg := range bgSet {
		if !stopBigrams[bg] {
			out.bigrams = append(out.bigrams, bg)
		}
	}
	if len(out.bigrams) == 0 && len(out.keywords) == 0 {
		for ch := range hanSet {
			out.hanChars = append(out.hanChars, ch)
		}
	}
	return out
}

func scoreAllCandidateChunks(docs []kbDocCandidate, features kbQueryFeatures) ([]kbScoredChunk, float64) {
	var chunks []kbScoredChunk
	maxScore := 0.0
	for docIdx, doc := range docs {
		titleBonus := computeTitleMatchScore(doc.Title, features)
		rawParts := splitTextIntoParagraphChunks(doc.FullText, KB_CHUNK_TARGET_RUNES)
		for chunkIdx, part := range rawParts {
			contentScore := computeChunkOverlapScore(part, features)
			score := titleBonus + contentScore
			if score > 0 && doc.FolderType == "ai_knowledge" {
				score += 0.5
			}
			if score > maxScore {
				maxScore = score
			}
			chunks = append(chunks, kbScoredChunk{
				DocIdx:   docIdx,
				ChunkIdx: chunkIdx,
				Text:     part,
				RuneLen:  len([]rune(part)),
				Score:    score,
			})
		}
	}
	return chunks, maxScore
}

func computeTitleMatchScore(title string, features kbQueryFeatures) float64 {
	lowerTitle := strings.ToLower(title)
	score := 0.0
	for _, kw := range features.keywords {
		if strings.Contains(lowerTitle, kw) {
			score += 8.0
		}
	}
	for _, bg := range features.bigrams {
		if strings.Contains(lowerTitle, bg) {
			score += 6.0
		}
	}
	for _, ch := range features.hanChars {
		if strings.ContainsRune(lowerTitle, ch) {
			score += 2.0
		}
	}
	return score
}

func computeChunkOverlapScore(chunk string, features kbQueryFeatures) float64 {
	lowerChunk := strings.ToLower(chunk)
	score := 0.0
	for _, kw := range features.keywords {
		cnt := strings.Count(lowerChunk, kw)
		if cnt > 0 {
			score += 4.0 + float64(minIntVal(cnt-1, 3))*0.8
		}
	}
	for _, bg := range features.bigrams {
		cnt := strings.Count(lowerChunk, bg)
		if cnt > 0 {
			score += 3.0 + float64(minIntVal(cnt-1, 3))*0.5
		}
	}
	for _, ch := range features.hanChars {
		if strings.ContainsRune(lowerChunk, ch) {
			score += 1.0
		}
	}
	return score
}

func splitTextIntoParagraphChunks(text string, targetRunes int) []string {
	lines := strings.Split(text, "\n")
	var chunks []string
	var cur strings.Builder
	curRunes := 0
	flush := func() {
		if trimmed := strings.TrimSpace(cur.String()); trimmed != "" {
			chunks = append(chunks, trimmed)
		}
		cur.Reset()
		curRunes = 0
	}
	for _, line := range lines {
		lineRunes := []rune(strings.TrimRight(line, "\r"))
		if len(lineRunes) == 0 {
			continue
		}
		if len(lineRunes) > targetRunes {
			flush()
			chunks = append(chunks, sliceLongLineIntoChunks(lineRunes, targetRunes)...)
			continue
		}
		if curRunes > 0 && curRunes+1+len(lineRunes) > targetRunes {
			flush()
		}
		if curRunes > 0 {
			cur.WriteByte('\n')
			curRunes++
		}
		cur.WriteString(string(lineRunes))
		curRunes += len(lineRunes)
	}
	flush()
	return chunks
}

func sliceLongLineIntoChunks(runes []rune, targetRunes int) []string {
	var out []string
	step := targetRunes - 60
	if step < 100 {
		step = targetRunes
	}
	for start := 0; start < len(runes); start += step {
		end := start + targetRunes
		if end > len(runes) {
			end = len(runes)
		}
		if piece := strings.TrimSpace(string(runes[start:end])); piece != "" {
			out = append(out, piece)
		}
		if end == len(runes) {
			break
		}
	}
	return out
}

func selectTopScoredKBChunks(allChunks []kbScoredChunk) []kbScoredChunk {
	sorted := make([]kbScoredChunk, 0, len(allChunks))
	for _, item := range allChunks {
		if item.Score > 0 {
			sorted = append(sorted, item)
		}
	}
	sort.SliceStable(sorted, func(i int, j int) bool {
		if sorted[i].Score != sorted[j].Score {
			return sorted[i].Score > sorted[j].Score
		}
		if sorted[i].DocIdx != sorted[j].DocIdx {
			return sorted[i].DocIdx < sorted[j].DocIdx
		}
		return sorted[i].ChunkIdx < sorted[j].ChunkIdx
	})
	selected := make([]kbScoredChunk, 0, 16)
	docSet := map[int]bool{}
	budget := MAX_AI_TOTAL_KB_RUNES
	for _, cand := range sorted {
		if !docSet[cand.DocIdx] && len(docSet) >= MAX_AI_KB_FILES {
			continue
		}
		if budget <= 0 {
			break
		}
		if cand.RuneLen > budget {
			cand.Text = truncateRunes(cand.Text, budget)
			cand.RuneLen = len([]rune(cand.Text))
		}
		selected = append(selected, cand)
		docSet[cand.DocIdx] = true
		budget -= cand.RuneLen
	}
	return selected
}

func formatSelectedKBChunksByDoc(docs []kbDocCandidate, selected []kbScoredChunk) (string, []string) {
	byDoc := map[int][]kbScoredChunk{}
	docBest := map[int]float64{}
	docOrder := make([]int, 0, MAX_AI_KB_FILES)
	for _, ch := range selected {
		if _, exists := byDoc[ch.DocIdx]; !exists {
			docOrder = append(docOrder, ch.DocIdx)
		}
		byDoc[ch.DocIdx] = append(byDoc[ch.DocIdx], ch)
		if ch.Score > docBest[ch.DocIdx] {
			docBest[ch.DocIdx] = ch.Score
		}
	}
	sort.SliceStable(docOrder, func(i int, j int) bool {
		if docBest[docOrder[i]] != docBest[docOrder[j]] {
			return docBest[docOrder[i]] > docBest[docOrder[j]]
		}
		return docOrder[i] < docOrder[j]
	})
	var sb strings.Builder
	usedTitles := make([]string, 0, len(docOrder))
	for _, docIdx := range docOrder {
		docChunks := byDoc[docIdx]
		sort.Slice(docChunks, func(i int, j int) bool { return docChunks[i].ChunkIdx < docChunks[j].ChunkIdx })
		parts := make([]string, 0, len(docChunks))
		for _, item := range docChunks {
			parts = append(parts, item.Text)
		}
		sb.WriteString("\n--- 文档：《" + docs[docIdx].Title + "》 ---\n" + strings.Join(parts, "\n...\n") + "\n")
		usedTitles = append(usedTitles, docs[docIdx].Title)
	}
	return sb.String(), usedTitles
}

func buildFallbackHeadExcerpts(docs []kbDocCandidate) (string, []string) {
	var sb strings.Builder
	usedTitles := make([]string, 0, MAX_AI_KB_FILES)
	totalRunes := 0
	for _, doc := range docs {
		rem := MAX_AI_TOTAL_KB_RUNES - totalRunes
		if rem <= 0 || len(usedTitles) >= MAX_AI_KB_FILES {
			break
		}
		perDocLimit := minIntVal(MAX_AI_DOC_RUNES, rem)
		excerpt := truncateRunes(doc.FullText, perDocLimit)
		if excerpt == "" {
			continue
		}
		sb.WriteString("\n--- 文档：《" + doc.Title + "》 ---\n" + excerpt + "\n")
		usedTitles = append(usedTitles, doc.Title)
		totalRunes += len([]rune(excerpt))
	}
	return sb.String(), usedTitles
}

func minIntVal(left int, right int) int {
	if left < right {
		return left
	}
	return right
}

func (srv *Server) canActorReadCandidateFile(ctx context.Context, actor vfs.AccessContext, cand vfs.FileEntry) bool {
	if srv.vfsSvc == nil {
		return true
	}
	_, caps, err := srv.vfsSvc.ResolveFileAccess(ctx, srv.pool, cand, actor)
	if err != nil || !caps.CanRead {
		return false
	}
	cand.Capabilities = caps
	return !isUnstartedFormHiddenFromFiller(cand)
}

func (srv *Server) readBlobPlainTextExcerpt(blobKey string, ext string) string {
	return srv.readBlobPlainTextExcerptWithLimit(blobKey, ext, MAX_AI_DOC_RUNES)
}

func (srv *Server) readBlobPlainTextExcerptWithLimit(blobKey string, ext string, maxRunes int) string {
	extracted := srv.readBlobPlainTextRawWithLimit(blobKey, ext, maxRunes+16)
	return truncateRunes(extracted, maxRunes)
}

func (srv *Server) readBlobPlainTextRawWithLimit(blobKey string, ext string, maxRunes int) string {
	handle, err := srv.blobStore.OpenStream(blobKey)
	if err != nil {
		return ""
	}
	defer handle.Close()
	extracted := extractPlainTextFromOpenFile(handle, ext, MAX_AI_DOC_READ_BYTES)
	return truncateRunesRaw(extracted, maxRunes)
}

func truncateRunesRaw(text string, limit int) string {
	if limit <= 0 {
		return ""
	}
	runes := []rune(text)
	if len(runes) <= limit {
		return text
	}
	return string(runes[:limit])
}

func (srv *Server) loadEnabledMCPToolBindings(ctx context.Context, allowedIDs []string) []activeMCPToolBinding {
	if len(allowedIDs) == 0 {
		return nil
	}
	allowedSet := make(map[string]bool, len(allowedIDs))
	for _, id := range allowedIDs {
		clean := strings.TrimSpace(id)
		if clean == "__none__" {
			return nil
		}
		if clean != "" {
			allowedSet[clean] = true
		}
	}
	if len(allowedSet) == 0 {
		return nil
	}
	return srv.queryMCPToolBindingsWithFilter(ctx, func(srvID string) bool {
		return allowedSet[srvID]
	})
}

func (srv *Server) loadAllEnabledMCPToolBindings(ctx context.Context) []activeMCPToolBinding {
	return srv.queryMCPToolBindingsWithFilter(ctx, func(_ string) bool {
		return true
	})
}

func (srv *Server) queryMCPToolBindingsWithFilter(ctx context.Context, allowFn func(srvID string) bool) []activeMCPToolBinding {
	const sqlText = `SELECT id::text, name, transport, server_url, auth_header, tools_json FROM mcp_servers WHERE is_enabled = TRUE ORDER BY created_at ASC`
	rows, err := srv.pool.Query(ctx, sqlText)
	if err != nil {
		return nil
	}
	defer rows.Close()
	bindings := make([]activeMCPToolBinding, 0)
	idx := 0
	for rows.Next() {
		var srvID, srvName, transport, srvURL, authHeader string
		var toolsRaw []byte
		if rows.Scan(&srvID, &srvName, &transport, &srvURL, &authHeader, &toolsRaw) != nil || !allowFn(srvID) {
			continue
		}
		bindings = appendServerToolsToBindings(bindings, srvName, transport, srvURL, authHeader, toolsRaw, &idx)
	}
	return bindings
}

func appendServerToolsToBindings(
	bindings []activeMCPToolBinding,
	srvName string,
	transport string,
	srvURL string,
	authHeader string,
	toolsRaw []byte,
	idx *int,
) []activeMCPToolBinding {
	var tools []auth.MCPToolSummary
	if json.Unmarshal(toolsRaw, &tools) != nil {
		return bindings
	}
	for _, tool := range tools {
		*idx++
		bindings = append(bindings, activeMCPToolBinding{
			Alias:       fmt.Sprintf("mcp_%d_%s", *idx, sanitizeToolAlias(tool.Name)),
			ServerName:  srvName,
			Transport:   transport,
			ServerURL:   srvURL,
			AuthHeader:  authHeader,
			ToolName:    tool.Name,
			Description: fmt.Sprintf("[%s] %s", srvName, tool.Description),
			InputSchema: tool.InputSchema,
		})
	}
	return bindings
}

func (srv *Server) loadRuntimeWebSearchBinding(ctx context.Context) (activeMCPToolBinding, bool) {
	var rawSearch []byte
	if err := srv.pool.QueryRow(ctx, "SELECT COALESCE(web_search_json, '{}'::jsonb) FROM ai_gateway_settings WHERE singleton_id = 1").Scan(&rawSearch); err != nil {
		return activeMCPToolBinding{}, false
	}
	var wsCfg struct {
		Enabled     bool   `json:"enabled"`
		Provider    string `json:"provider"`
		EndpointURL string `json:"endpointUrl"`
	}
	if json.Unmarshal(rawSearch, &wsCfg) != nil || !wsCfg.Enabled {
		return activeMCPToolBinding{}, false
	}
	cleanEndpoint := strings.TrimSpace(wsCfg.EndpointURL)
	probeURL := strings.ReplaceAll(cleanEndpoint, "{query}", "probe")
	if cleanEndpoint == "" || security.ValidateSafeOutboundURL(probeURL) != nil {
		return activeMCPToolBinding{}, false
	}
	return activeMCPToolBinding{
		Alias:              "web_search",
		ServerName:         "web_search",
		ServerURL:          cleanEndpoint,
		ToolName:           "web_search",
		Description:        "Search the web for real-time information and return concise summaries",
		IsBuiltinWebSearch: true,
		InputSchema: map[string]any{
			"type": "object",
			"properties": map[string]any{
				"query": map[string]any{"type": "string", "description": "Search keywords"},
			},
			"required": []string{"query"},
		},
	}, true
}

func buildInitialChatWireMessages(input []aiChatInputMessage, kbText string) []map[string]any {
	msgs := make([]map[string]any, 0, len(input)+1)
	injected := false
	for _, item := range input {
		content := item.Content
		if item.Role == "system" && !injected && kbText != "" {
			content += "\n\n【当前空间知识库文档摘录（请优先结合以下真实文档内容作答）】\n" + kbText
			injected = true
		}
		msgs = append(msgs, map[string]any{"role": item.Role, "content": content})
	}
	if !injected && kbText != "" {
		sys := map[string]any{
			"role":    "system",
			"content": "【当前空间知识库文档摘录（请优先结合以下真实文档内容作答）】\n" + kbText,
		}
		msgs = append([]map[string]any{sys}, msgs...)
	}
	return msgs
}

func executeLLMWithMCPToolLoop(
	ctx context.Context,
	cfg runtimeAIGatewayConfig,
	messages []map[string]any,
	bindings []activeMCPToolBinding,
) (string, []mcpToolCallLog, string, error) {
	openAITools, bindingMap := buildOpenAIToolSpecs(bindings)
	trace := make([]mcpToolCallLog, 0)
	for round := 0; round < MAX_MCP_TOOL_ROUNDS; round++ {
		resp, usedCfg, err := invokeOpenAIChatCompletion(ctx, cfg, messages, openAITools)
		if err != nil {
			return "", trace, cfg.chatModel, err
		}
		cfg = usedCfg
		if len(resp.Choices) == 0 {
			return "", trace, cfg.chatModel, apperr.BadRequest("AI 网关未返回有效回复内容")
		}
		msg := resp.Choices[0].Message
		if len(msg.ToolCalls) == 0 {
			return msg.Content, trace, cfg.chatModel, nil
		}
		messages, trace = dispatchMCPToolCallsRound(ctx, messages, trace, msg.Content, msg.ToolCalls, bindingMap)
	}
	finalResp, usedCfg, err := invokeOpenAIChatCompletion(ctx, cfg, messages, nil)
	if err != nil {
		return "", trace, cfg.chatModel, err
	}
	if len(finalResp.Choices) == 0 {
		return "", trace, usedCfg.chatModel, apperr.BadRequest("AI 网关未返回最终回复")
	}
	return finalResp.Choices[0].Message.Content, trace, usedCfg.chatModel, nil
}

func buildOpenAIToolSpecs(bindings []activeMCPToolBinding) ([]map[string]any, map[string]activeMCPToolBinding) {
	openAITools := make([]map[string]any, 0, len(bindings))
	bindingMap := make(map[string]activeMCPToolBinding, len(bindings))
	for _, binding := range bindings {
		bindingMap[binding.Alias] = binding
		params := map[string]any{"type": "object", "properties": map[string]any{}}
		if len(binding.InputSchema) > 0 {
			params = binding.InputSchema
		}
		openAITools = append(openAITools, map[string]any{
			"type": "function",
			"function": map[string]any{
				"name":        binding.Alias,
				"description": binding.Description,
				"parameters":  params,
			},
		})
	}
	return openAITools, bindingMap
}

func dispatchMCPToolCallsRound(
	ctx context.Context,
	messages []map[string]any,
	trace []mcpToolCallLog,
	assistantContent string,
	toolCalls []openAIChatToolCall,
	bindingMap map[string]activeMCPToolBinding,
) ([]map[string]any, []mcpToolCallLog) {
	if len(toolCalls) > MAX_TOOL_CALLS_PER_ROUND {
		toolCalls = toolCalls[:MAX_TOOL_CALLS_PER_ROUND]
	}
	messages = append(messages, map[string]any{
		"role":       "assistant",
		"content":    assistantContent,
		"tool_calls": toolCalls,
	})
	for _, tc := range toolCalls {
		binding, ok := bindingMap[tc.Function.Name]
		if !ok {
			messages = append(messages, map[string]any{"role": "tool", "tool_call_id": tc.ID, "content": "Error: unknown tool"})
			continue
		}
		if len(tc.Function.Arguments) > MAX_STREAM_TOOL_ARGS_BYTES {
			messages = append(messages, map[string]any{"role": "tool", "tool_call_id": tc.ID, "content": "Error: tool arguments exceed 64KB limit"})
			continue
		}
		resultText, isErr := executeSingleBoundToolCall(ctx, binding, tc.Function.Arguments)
		trace = append(trace, mcpToolCallLog{
			ServerName:    binding.ServerName,
			ToolName:      binding.ToolName,
			Arguments:     tc.Function.Arguments,
			ResultPreview: truncateRunes(resultText, 240),
			IsError:       isErr,
		})
		messages = append(messages, map[string]any{
			"role":         "tool",
			"tool_call_id": tc.ID,
			"content":      truncateRunes(resultText, 3000),
		})
	}
	return messages, trace
}

func executeSingleBoundToolCall(ctx context.Context, binding activeMCPToolBinding, rawArgs string) (string, bool) {
	if binding.IsBuiltinWebSearch {
		return executeBuiltinWebSearch(ctx, binding.ServerURL, rawArgs)
	}
	return callRemoteMCPTool(ctx, binding, rawArgs)
}

func executeBuiltinWebSearch(ctx context.Context, endpointURL string, rawArgs string) (string, bool) {
	var parsedArgs struct {
		Query string `json:"query"`
	}
	if json.Unmarshal([]byte(rawArgs), &parsedArgs) != nil || strings.TrimSpace(parsedArgs.Query) == "" {
		parsedArgs.Query = strings.TrimSpace(rawArgs)
	}
	targetURL, baseURL, valErr := buildAndValidateWebSearchURL(endpointURL, parsedArgs.Query)
	if valErr != nil {
		return "联网搜索端点被安全策略拦截: " + valErr.Error(), true
	}
	reqCtx, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	httpReq, err := http.NewRequestWithContext(reqCtx, http.MethodGet, targetURL, nil)
	if err != nil {
		return "无效的联网搜索地址: " + err.Error(), true
	}
	httpReq.Header.Set("Accept", "application/json, text/plain")
	client := security.NewSafeOutboundHTTPClient(12 * time.Second)
	resp, err := client.Do(httpReq)
	if err != nil {
		return "联网搜索请求失败: " + err.Error(), true
	}
	defer resp.Body.Close()
	rawBytes, _ := io.ReadAll(io.LimitReader(resp.Body, 64*1024))
	if resp.StatusCode == http.StatusMethodNotAllowed {
		return postBuiltinWebSearchJSON(reqCtx, client, baseURL, parsedArgs.Query)
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Sprintf("联网搜索 HTTP %s: %s", resp.Status, truncateRunes(string(rawBytes), 240)), true
	}
	return strings.TrimSpace(string(rawBytes)), false
}

func buildAndValidateWebSearchURL(endpointURL string, query string) (string, string, error) {
	cleanEndpoint := strings.TrimSpace(endpointURL)
	probeEndpoint := strings.ReplaceAll(cleanEndpoint, "{query}", "probe")
	if err := security.ValidateSafeOutboundURL(probeEndpoint); err != nil {
		return "", "", err
	}
	baseParsed, err := url.Parse(probeEndpoint)
	if err != nil || baseParsed.Host == "" {
		return "", "", fmt.Errorf("invalid search endpoint URL")
	}
	targetURL := buildWebSearchTargetURL(cleanEndpoint, query)
	if err := security.ValidateSafeOutboundURL(targetURL); err != nil {
		return "", "", err
	}
	targetParsed, err := url.Parse(targetURL)
	if err != nil || targetParsed.User != nil || !strings.EqualFold(targetParsed.Host, baseParsed.Host) || !strings.EqualFold(targetParsed.Scheme, baseParsed.Scheme) {
		return "", "", fmt.Errorf("search URL host mutation blocked")
	}
	return targetURL, probeEndpoint, nil
}

func buildWebSearchTargetURL(endpointURL string, query string) string {
	escaped := url.QueryEscape(strings.TrimSpace(query))
	if strings.Contains(endpointURL, "{query}") {
		return strings.ReplaceAll(endpointURL, "{query}", escaped)
	}
	sep := "?"
	if strings.Contains(endpointURL, "?") {
		sep = "&"
	}
	return endpointURL + sep + "q=" + escaped
}

func postBuiltinWebSearchJSON(ctx context.Context, client *http.Client, endpointURL string, query string) (string, bool) {
	if err := security.ValidateSafeOutboundURL(endpointURL); err != nil {
		return "联网搜索 POST 端点被拦截: " + err.Error(), true
	}
	bodyBytes, err := json.Marshal(map[string]string{"query": query})
	if err != nil {
		return "序列化搜索请求失败", true
	}
	postReq, err := http.NewRequestWithContext(ctx, http.MethodPost, endpointURL, bytes.NewReader(bodyBytes))
	if err != nil {
		return "构建搜索 POST 请求失败: " + err.Error(), true
	}
	postReq.Header.Set("Content-Type", "application/json")
	resp, err := client.Do(postReq)
	if err != nil {
		return "联网搜索 POST 失败: " + err.Error(), true
	}
	defer resp.Body.Close()
	rawBytes, _ := io.ReadAll(io.LimitReader(resp.Body, 64*1024))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Sprintf("联网搜索 HTTP %s: %s", resp.Status, truncateRunes(string(rawBytes), 240)), true
	}
	return strings.TrimSpace(string(rawBytes)), false
}

func invokeOpenAIChatCompletion(
	ctx context.Context,
	cfg runtimeAIGatewayConfig,
	messages []map[string]any,
	tools []map[string]any,
) (openAIChatResp, runtimeAIGatewayConfig, error) {
	reqCtx, cancel := context.WithTimeout(ctx, 60*time.Second)
	defer cancel()
	resp, usedCfg, err := openUpstreamChatHTTPResponse(reqCtx, cfg, messages, tools, false)
	if err != nil {
		return openAIChatResp{}, cfg, err
	}
	defer resp.Body.Close()
	raw, readErr := io.ReadAll(io.LimitReader(resp.Body, 512*1024))
	if readErr != nil {
		return openAIChatResp{}, usedCfg, apperr.BadRequest("failed to read AI gateway body: " + readErr.Error())
	}
	var parsed openAIChatResp
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return openAIChatResp{}, usedCfg, apperr.BadRequest("failed to parse AI gateway JSON: " + err.Error())
	}
	return parsed, usedCfg, nil
}

func callRemoteMCPTool(ctx context.Context, binding activeMCPToolBinding, rawArgs string) (string, bool) {
	argsObj := map[string]any{}
	if strings.TrimSpace(rawArgs) != "" {
		if err := json.Unmarshal([]byte(rawArgs), &argsObj); err != nil {
			argsObj = map[string]any{}
		}
	}
	rpcPayload, marshalErr := json.Marshal(map[string]any{
		"jsonrpc": "2.0", "id": 1, "method": "tools/call",
		"params": map[string]any{"name": binding.ToolName, "arguments": argsObj},
	})
	if marshalErr != nil {
		return "MCP request serialization failed", true
	}
	rpcBytes, _, err := auth.ExecuteMCPJSONRPCRequest(ctx, binding.Transport, binding.ServerURL, binding.AuthHeader, rpcPayload, 15*time.Second)
	if err != nil {
		return "MCP connection failed: " + err.Error(), true
	}
	return decodeMCPToolCallResult(rpcBytes)
}

func decodeMCPToolCallResult(rpcBytes []byte) (string, bool) {
	var rpcEnvelope struct {
		Error  json.RawMessage `json:"error"`
		Result json.RawMessage `json:"result"`
	}
	if json.Unmarshal(rpcBytes, &rpcEnvelope) != nil {
		return "MCP protocol_error: malformed JSON-RPC envelope", true
	}
	if len(rpcEnvelope.Error) > 0 && string(rpcEnvelope.Error) != "null" {
		return "MCP RPC error: " + string(rpcEnvelope.Error), true
	}
	var toolRes struct {
		IsError bool `json:"isError"`
		Content []struct {
			Type string `json:"type"`
			Text string `json:"text"`
		} `json:"content"`
	}
	if len(rpcEnvelope.Result) > 0 && json.Unmarshal(rpcEnvelope.Result, &toolRes) == nil {
		var textParts []string
		for _, item := range toolRes.Content {
			if strings.TrimSpace(item.Text) != "" {
				textParts = append(textParts, strings.TrimSpace(item.Text))
			}
		}
		summaryText := strings.Join(textParts, "\n")
		if summaryText == "" {
			summaryText = string(rpcEnvelope.Result)
		}
		if toolRes.IsError {
			return "MCP tool error: " + summaryText, true
		}
		if len(textParts) > 0 {
			return summaryText, false
		}
	}
	return string(rpcBytes), false
}

func sanitizeToolAlias(name string) string {
	var sb strings.Builder
	for _, ch := range name {
		if (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9') || ch == '_' {
			sb.WriteRune(ch)
		} else {
			sb.WriteRune('_')
		}
	}
	if sb.Len() == 0 {
		return "tool"
	}
	return sb.String()
}

func truncateRunes(text string, limit int) string {
	if limit <= 0 {
		return ""
	}
	runes := []rune(text)
	if len(runes) <= limit {
		return text
	}
	return string(runes[:limit]) + "…"
}
