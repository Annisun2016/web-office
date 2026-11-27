package auth

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/security"
)

var envPrefixAssignRegexp = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*\s*=\s*`)

// ResolveFallbackAIAPIKey 从环境变量或工作区 key.txt 读取默认大模型密钥（仅在数据库未配置密钥时兜底）。
func ResolveFallbackAIAPIKey() string {
	for _, envName := range []string{"DASHSCOPE_API_KEY", "OPENAI_API_KEY"} {
		if val := strings.TrimSpace(os.Getenv(envName)); val != "" {
			return val
		}
	}
	for _, relPath := range []string{"key.txt", filepath.Join("..", "key.txt")} {
		rawBytes, err := os.ReadFile(relPath)
		if err != nil {
			continue
		}
		for _, line := range strings.Split(string(rawBytes), "\n") {
			trimmed := strings.TrimSpace(strings.TrimSuffix(line, "\r"))
			if trimmed == "" || strings.HasPrefix(trimmed, "#") {
				continue
			}
			cleaned := strings.TrimSpace(envPrefixAssignRegexp.ReplaceAllString(trimmed, ""))
			if cleaned != "" {
				return cleaned
			}
		}
	}
	return ""
}

// AIGatewaySettingsView 对外返回脱敏后的门户 AI 模型网关配置。
type AIGatewaySettingsView struct {
	IsEnabled    bool   `json:"isEnabled"`
	ProviderName string `json:"providerName"`
	BaseURL      string `json:"baseUrl"`
	HasAPIKey    bool   `json:"hasApiKey"`
	APIKeyMask   string `json:"apiKeyMask"`
	ChatModel    string `json:"chatModel"`
	VisionModel  string `json:"visionModel"`
	ImageModel   string `json:"imageModel"`
	AudioModel   string `json:"audioModel"`
	UpdatedAt    string `json:"updatedAt"`
}

// UpdateAIGatewayInput 定义管理员更新门户 AI 网关与模型配置的入参。
type UpdateAIGatewayInput struct {
	IsEnabled    *bool  `json:"isEnabled"`
	ProviderName string `json:"providerName"`
	BaseURL      string `json:"baseUrl"`
	APIKey       string `json:"apiKey"`
	ChatModel    string `json:"chatModel"`
	VisionModel  string `json:"visionModel"`
	ImageModel   string `json:"imageModel"`
	AudioModel   string `json:"audioModel"`
}

// MCPToolSummary 描述从 MCP 服务器探测发现的单个工具摘要与 JSON Schema 参数定义。
type MCPToolSummary struct {
	Name        string         `json:"name"`
	Description string         `json:"description"`
	InputSchema map[string]any `json:"inputSchema,omitempty"`
}

// MCPServerView 描述脱敏后的 MCP 服务器配置及最近探测状态。
type MCPServerView struct {
	ID            string           `json:"id"`
	Name          string           `json:"name"`
	Transport     string           `json:"transport"`
	ServerURL     string           `json:"serverUrl"`
	HasAuthHeader bool             `json:"hasAuthHeader"`
	Description   string           `json:"description"`
	IsEnabled     bool             `json:"isEnabled"`
	Tools         []MCPToolSummary `json:"tools"`
	LastStatus    string           `json:"lastStatus"`
	CreatedAt     time.Time        `json:"createdAt"`
}

// UpsertMCPServerInput 定义新增或编辑 MCP 服务器的入参。
type UpsertMCPServerInput struct {
	Name        string `json:"name"`
	Transport   string `json:"transport"`
	ServerURL   string `json:"serverUrl"`
	AuthHeader  string `json:"authHeader"`
	Description string `json:"description"`
	IsEnabled   *bool  `json:"isEnabled"`
}

// GetAIGatewaySettings 读取协作空间全局 AI 模型网关配置（密钥严格脱敏）。
func (svc *Service) GetAIGatewaySettings(ctx context.Context) (AIGatewaySettingsView, error) {
	var view AIGatewaySettingsView
	var rawKey string
	var updatedAt time.Time
	const sqlText = `
SELECT is_enabled, provider_name, base_url, api_key, chat_model, vision_model, image_model, audio_model, updated_at
FROM ai_gateway_settings WHERE singleton_id = 1`
	if err := svc.pool.QueryRow(ctx, sqlText).Scan(
		&view.IsEnabled, &view.ProviderName, &view.BaseURL, &rawKey,
		&view.ChatModel, &view.VisionModel, &view.ImageModel, &view.AudioModel, &updatedAt,
	); err != nil {
		return AIGatewaySettingsView{}, apperr.Internal("auth.GetAIGatewaySettings scan", err)
	}
	effectiveKey := strings.TrimSpace(rawKey)
	if effectiveKey == "" {
		effectiveKey = ResolveFallbackAIAPIKey()
	}
	view.HasAPIKey = effectiveKey != ""
	view.APIKeyMask = maskSecretTail(effectiveKey)
	view.UpdatedAt = updatedAt.UTC().Format(time.RFC3339)
	return view, nil
}

// UpdateAIGatewaySettings 由门户管理员更新全局 AI 网关地址、密钥（留空或掩码占位符保留原值）与四类模型名。
func (svc *Service) UpdateAIGatewaySettings(ctx context.Context, caller Principal, input UpdateAIGatewayInput) (AIGatewaySettingsView, error) {
	if !access.ResolvePortalCapabilities(caller.PortalType).CanManagePortal {
		return AIGatewaySettingsView{}, apperr.Forbidden("only portal owner or admin can update AI settings")
	}
	cur, err := svc.GetAIGatewaySettings(ctx)
	if err != nil {
		return AIGatewaySettingsView{}, err
	}
	var rawStoredKey string
	if scanErr := svc.pool.QueryRow(ctx, "SELECT COALESCE(api_key, '') FROM ai_gateway_settings WHERE singleton_id = 1").Scan(&rawStoredKey); scanErr != nil {
		return AIGatewaySettingsView{}, apperr.Internal("auth.UpdateAIGatewaySettings load key", scanErr)
	}
	cleanBaseURL := strings.TrimRight(strings.TrimSpace(input.BaseURL), "/")
	if cleanBaseURL != "" {
		if err := security.ValidateSafeOutboundURL(cleanBaseURL); err != nil {
			return AIGatewaySettingsView{}, err
		}
	}
	isEnabled := cur.IsEnabled
	if input.IsEnabled != nil {
		isEnabled = *input.IsEnabled
	}
	cleanKey := SanitizeSecretUpdateValue(input.APIKey, cur.APIKeyMask, MaskSecretTail(rawStoredKey))
	input.APIKey = cleanKey
	if err := svc.persistAIGatewayPatch(ctx, isEnabled, cleanBaseURL, input); err != nil {
		return AIGatewaySettingsView{}, err
	}
	return svc.GetAIGatewaySettings(ctx)
}

func (svc *Service) persistAIGatewayPatch(ctx context.Context, isEnabled bool, cleanBaseURL string, input UpdateAIGatewayInput) error {
	const sqlText = `
UPDATE ai_gateway_settings
SET is_enabled = $1,
    provider_name = COALESCE(NULLIF($2, ''), provider_name),
    base_url = COALESCE(NULLIF($3, ''), base_url),
    api_key = CASE WHEN $4 <> '' THEN $4 ELSE api_key END,
    chat_model = COALESCE(NULLIF($5, ''), chat_model),
    vision_model = COALESCE(NULLIF($6, ''), vision_model),
    image_model = COALESCE(NULLIF($7, ''), image_model),
    audio_model = COALESCE(NULLIF($8, ''), audio_model),
    updated_at = NOW()
WHERE singleton_id = 1`
	if _, execErr := svc.pool.Exec(ctx, sqlText,
		isEnabled, strings.TrimSpace(input.ProviderName), cleanBaseURL, strings.TrimSpace(input.APIKey),
		strings.TrimSpace(input.ChatModel), strings.TrimSpace(input.VisionModel),
		strings.TrimSpace(input.ImageModel), strings.TrimSpace(input.AudioModel),
	); execErr != nil {
		return apperr.Internal("auth.UpdateAIGatewaySettings update", execErr)
	}
	return nil
}

// TestAIGatewayConnection 使用当前持久化的 AI 网关配置发起一次最小 chat/completions 连通性探测。
func (svc *Service) TestAIGatewayConnection(ctx context.Context, caller Principal) (string, error) {
	if !access.ResolvePortalCapabilities(caller.PortalType).CanManagePortal {
		return "", apperr.Forbidden("only portal owner or admin can test AI connection")
	}
	var baseURL, apiKey, chatModel string
	if err := svc.pool.QueryRow(ctx, "SELECT base_url, api_key, chat_model FROM ai_gateway_settings WHERE singleton_id = 1").Scan(&baseURL, &apiKey, &chatModel); err != nil {
		return "", apperr.Internal("auth.TestAIGatewayConnection load", err)
	}
	effectiveKey := strings.TrimSpace(apiKey)
	if effectiveKey == "" {
		effectiveKey = ResolveFallbackAIAPIKey()
	}
	if effectiveKey == "" {
		return "", apperr.BadRequest("API Key is not configured yet")
	}
	return probeOpenAICompatibleChat(ctx, baseURL, effectiveKey, chatModel)
}

func probeOpenAICompatibleChat(ctx context.Context, baseURL string, apiKey string, model string) (string, error) {
	payload, err := json.Marshal(map[string]any{
		"model":      model,
		"max_tokens": 16,
		"messages":   []map[string]string{{"role": "user", "content": "Reply OK"}},
	})
	if err != nil {
		return "", apperr.Internal("auth.probeOpenAICompatibleChat marshal", err)
	}
	if err := security.ValidateSafeOutboundURL(baseURL); err != nil {
		return "", err
	}
	reqCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodPost, strings.TrimRight(baseURL, "/")+"/chat/completions", bytes.NewReader(payload))
	if err != nil {
		return "", apperr.BadRequest("invalid AI base URL: " + err.Error())
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+strings.TrimSpace(apiKey))
	resp, err := security.NewSafeOutboundHTTPClient(15 * time.Second).Do(req)
	if err != nil {
		return "", apperr.BadRequest("AI gateway unreachable: " + err.Error())
	}
	defer resp.Body.Close()
	bodyBytes, readErr := io.ReadAll(io.LimitReader(resp.Body, 4096))
	if readErr != nil {
		return "", apperr.BadRequest("failed to read AI gateway response: " + readErr.Error())
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", apperr.BadRequest("AI gateway returned HTTP " + resp.Status + ": " + string(bodyBytes))
	}
	return "connected:" + model, nil
}

// ListMCPServers 列出门户已注册的 MCP 服务器（访客不可见，普通成员可见已启用且脱敏 serverUrl，管理员可见全部）。
func (svc *Service) ListMCPServers(ctx context.Context, caller Principal) ([]MCPServerView, error) {
	if caller.PortalType == access.PORTAL_GUEST {
		return []MCPServerView{}, nil
	}
	isAdmin := access.ResolvePortalCapabilities(caller.PortalType).CanManagePortal
	sqlText := `
SELECT id::text, name, transport, server_url, auth_header, description, is_enabled, tools_json, last_status, created_at
FROM mcp_servers
WHERE ($1 = TRUE OR is_enabled = TRUE)
ORDER BY created_at DESC`
	rows, err := svc.pool.Query(ctx, sqlText, isAdmin)
	if err != nil {
		return nil, apperr.Internal("auth.ListMCPServers query", err)
	}
	defer rows.Close()
	out := make([]MCPServerView, 0)
	for rows.Next() {
		var item MCPServerView
		var rawAuth string
		var toolsRaw []byte
		if scanErr := rows.Scan(&item.ID, &item.Name, &item.Transport, &item.ServerURL, &rawAuth, &item.Description, &item.IsEnabled, &toolsRaw, &item.LastStatus, &item.CreatedAt); scanErr != nil {
			return nil, apperr.Internal("auth.ListMCPServers scan", scanErr)
		}
		if !isAdmin {
			item.ServerURL = ""
		}
		item.HasAuthHeader = isAdmin && strings.TrimSpace(rawAuth) != ""
		item.Tools = decodeMCPTools(toolsRaw)
		out = append(out, item)
	}
	return out, rows.Err()
}

// CreateMCPServer 由管理员注册新的 MCP 服务器。
func (svc *Service) CreateMCPServer(ctx context.Context, caller Principal, input UpsertMCPServerInput) (MCPServerView, error) {
	if !access.ResolvePortalCapabilities(caller.PortalType).CanManagePortal {
		return MCPServerView{}, apperr.Forbidden("only portal owner or admin can manage MCP servers")
	}
	name := strings.TrimSpace(input.Name)
	rawURL := strings.TrimSpace(input.ServerURL)
	if name == "" || rawURL == "" {
		return MCPServerView{}, apperr.BadRequest("MCP server name and serverUrl are required")
	}
	if err := security.ValidateSafeOutboundURL(rawURL); err != nil {
		return MCPServerView{}, err
	}
	transport := normalizeMCPTransport(input.Transport)
	enabled := true
	if input.IsEnabled != nil {
		enabled = *input.IsEnabled
	}
	cleanAuth := SanitizeSecretUpdateValue(input.AuthHeader)
	var rec MCPServerView
	const sqlText = `
INSERT INTO mcp_servers (name, transport, server_url, auth_header, description, is_enabled, created_by)
VALUES ($1, $2, $3, $4, $5, $6, $7::uuid)
RETURNING id::text, name, transport, server_url, description, is_enabled, last_status, created_at`
	if err := svc.pool.QueryRow(ctx, sqlText, name, transport, rawURL, cleanAuth, strings.TrimSpace(input.Description), enabled, caller.UserID).Scan(
		&rec.ID, &rec.Name, &rec.Transport, &rec.ServerURL, &rec.Description, &rec.IsEnabled, &rec.LastStatus, &rec.CreatedAt,
	); err != nil {
		return MCPServerView{}, apperr.Internal("auth.CreateMCPServer insert", err)
	}
	rec.HasAuthHeader = cleanAuth != ""
	rec.Tools = []MCPToolSummary{}
	return rec, nil
}

// UpdateMCPServer 由管理员更新 MCP 服务器配置或启停状态。
func (svc *Service) UpdateMCPServer(ctx context.Context, caller Principal, serverID string, input UpsertMCPServerInput) (MCPServerView, error) {
	if !access.ResolvePortalCapabilities(caller.PortalType).CanManagePortal {
		return MCPServerView{}, apperr.Forbidden("only portal owner or admin can update MCP servers")
	}
	cleanURL := strings.TrimSpace(input.ServerURL)
	if cleanURL != "" {
		if err := security.ValidateSafeOutboundURL(cleanURL); err != nil {
			return MCPServerView{}, err
		}
	}
	var existingAuth string
	if err := svc.pool.QueryRow(ctx, "SELECT COALESCE(auth_header, '') FROM mcp_servers WHERE id = $1::uuid", serverID).Scan(&existingAuth); err != nil {
		return MCPServerView{}, apperr.NotFound("MCP server not found")
	}
	cleanAuth := SanitizeSecretUpdateValue(
		input.AuthHeader,
		MaskSecretTail(existingAuth),
		MaskSecretTail(stripAuthSchemePrefix(existingAuth)),
	)
	return svc.persistMCPServerUpdate(ctx, serverID, cleanURL, cleanAuth, input)
}

func (svc *Service) persistMCPServerUpdate(
	ctx context.Context,
	serverID string,
	cleanURL string,
	cleanAuth string,
	input UpsertMCPServerInput,
) (MCPServerView, error) {
	const sqlText = `
UPDATE mcp_servers
SET name = COALESCE(NULLIF($1, ''), name),
    transport = CASE WHEN $2 IN ('streamable_http', 'sse') THEN $2 ELSE transport END,
    server_url = COALESCE(NULLIF($3, ''), server_url),
    auth_header = CASE WHEN $4 <> '' THEN $4 ELSE auth_header END,
    description = CASE WHEN $5 <> '' THEN $5 ELSE description END,
    is_enabled = COALESCE($6, is_enabled),
    updated_at = NOW()
WHERE id = $7::uuid
RETURNING id::text, name, transport, server_url, auth_header, description, is_enabled, tools_json, last_status, created_at`
	var rec MCPServerView
	var rawAuth string
	var toolsRaw []byte
	if err := svc.pool.QueryRow(ctx, sqlText,
		strings.TrimSpace(input.Name), strings.TrimSpace(input.Transport), cleanURL,
		cleanAuth, strings.TrimSpace(input.Description), input.IsEnabled, serverID,
	).Scan(&rec.ID, &rec.Name, &rec.Transport, &rec.ServerURL, &rawAuth, &rec.Description, &rec.IsEnabled, &toolsRaw, &rec.LastStatus, &rec.CreatedAt); err != nil {
		return MCPServerView{}, apperr.NotFound("MCP server not found")
	}
	rec.HasAuthHeader = strings.TrimSpace(rawAuth) != ""
	rec.Tools = decodeMCPTools(toolsRaw)
	return rec, nil
}

// DeleteMCPServer 由管理员删除已注册的 MCP 服务器。
func (svc *Service) DeleteMCPServer(ctx context.Context, caller Principal, serverID string) error {
	if !access.ResolvePortalCapabilities(caller.PortalType).CanManagePortal {
		return apperr.Forbidden("only portal owner or admin can delete MCP servers")
	}
	tag, err := svc.pool.Exec(ctx, "DELETE FROM mcp_servers WHERE id = $1::uuid", serverID)
	if err != nil {
		return apperr.Internal("auth.DeleteMCPServer delete", err)
	}
	if tag.RowsAffected() == 0 {
		return apperr.NotFound("MCP server not found")
	}
	return nil
}

// ProbeMCPServerTools 向目标 MCP 服务器发送标准 JSON-RPC 2.0 `tools/list` 探测（支持 streamable_http 与 sse 握手）并更新缓存。
func (svc *Service) ProbeMCPServerTools(ctx context.Context, caller Principal, serverID string) (MCPServerView, error) {
	if !access.ResolvePortalCapabilities(caller.PortalType).CanManagePortal {
		return MCPServerView{}, apperr.Forbidden("only portal owner or admin can probe MCP servers")
	}
	var transport, serverURL, authHeader string
	const selSQL = "SELECT transport, server_url, auth_header FROM mcp_servers WHERE id = $1::uuid"
	if err := svc.pool.QueryRow(ctx, selSQL, serverID).Scan(&transport, &serverURL, &authHeader); err != nil {
		return MCPServerView{}, apperr.NotFound("MCP server not found")
	}
	tools, statusLabel := probeRemoteMCPToolsList(ctx, transport, serverURL, authHeader)
	toolsBytes, marshalErr := json.Marshal(tools)
	if marshalErr != nil {
		toolsBytes = []byte("[]")
	}
	const updSQL = "UPDATE mcp_servers SET tools_json = $1::jsonb, last_status = $2, updated_at = NOW() WHERE id = $3::uuid"
	if _, err := svc.pool.Exec(ctx, updSQL, string(toolsBytes), statusLabel, serverID); err != nil {
		return MCPServerView{}, apperr.Internal("auth.ProbeMCPServerTools update", err)
	}
	return svc.UpdateMCPServer(ctx, caller, serverID, UpsertMCPServerInput{})
}

func probeRemoteMCPToolsList(ctx context.Context, transport string, serverURL string, authHeader string) ([]MCPToolSummary, string) {
	rpcBody := []byte(`{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}`)
	rpcBytes, statusLabel, err := ExecuteMCPJSONRPCRequest(ctx, transport, serverURL, authHeader, rpcBody, 12*time.Second)
	if err != nil {
		return []MCPToolSummary{}, statusLabel
	}
	return decodeProbedMCPToolsPayload(rpcBytes)
}

func decodeProbedMCPToolsPayload(rpcBytes []byte) ([]MCPToolSummary, string) {
	var parsed struct {
		JSONRPC string          `json:"jsonrpc"`
		Error   json.RawMessage `json:"error"`
		Result  *struct {
			Tools []MCPToolSummary `json:"tools"`
		} `json:"result"`
	}
	if json.Unmarshal(rpcBytes, &parsed) != nil || (len(parsed.Error) > 0 && string(parsed.Error) != "null") || parsed.Result == nil {
		return []MCPToolSummary{}, "protocol_error"
	}
	if parsed.Result.Tools == nil {
		return []MCPToolSummary{}, "online"
	}
	return parsed.Result.Tools, "online"
}

// ExecuteMCPJSONRPCRequest 统一执行 MCP streamable_http 或 sse 握手协议并返回解码后的 JSON-RPC 2.0 响应字节。
func ExecuteMCPJSONRPCRequest(
	ctx context.Context,
	transport string,
	serverURL string,
	authHeader string,
	rpcPayload []byte,
	timeout time.Duration,
) ([]byte, string, error) {
	if err := security.ValidateSafeOutboundURL(serverURL); err != nil {
		return nil, "ssrf_blocked", err
	}
	reqCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	if normalizeMCPTransport(transport) == "sse" {
		return executeMCPSSETransportRPC(reqCtx, serverURL, authHeader, rpcPayload, timeout)
	}
	return executeMCPDirectPostRPC(reqCtx, serverURL, authHeader, true, rpcPayload, timeout)
}

func executeMCPSSETransportRPC(
	ctx context.Context,
	serverURL string,
	authHeader string,
	rpcPayload []byte,
	timeout time.Duration,
) ([]byte, string, error) {
	configuredURL, parseErr := url.Parse(strings.TrimSpace(serverURL))
	if parseErr != nil {
		return nil, "invalid_url", parseErr
	}
	getResp, doErr := openMCPSSEHandshakeStream(ctx, serverURL, authHeader, timeout)
	if doErr != nil {
		return nil, "unreachable", doErr
	}
	defer getResp.Body.Close()
	effectiveGetURL, wasCrossRedirect, originErr := inspectMCPSSEGetResponseOrigin(configuredURL, getResp)
	if originErr != nil {
		return nil, "ssrf_blocked", originErr
	}
	fallbackURL, fallbackAllowAuth := resolveMCPSSEFallbackTarget(serverURL, effectiveGetURL, wasCrossRedirect)
	if getResp.StatusCode == http.StatusMethodNotAllowed {
		return executeMCPDirectPostRPC(ctx, fallbackURL, authHeader, fallbackAllowAuth, rpcPayload, timeout)
	}
	if getResp.StatusCode < 200 || getResp.StatusCode >= 300 {
		return nil, "http_" + getResp.Status, fmt.Errorf("MCP SSE HTTP %s", getResp.Status)
	}
	scanner := bufio.NewScanner(io.LimitReader(getResp.Body, 512*1024))
	scanner.Buffer(make([]byte, 0, 64*1024), 256*1024)
	endpointRaw, hasEndpoint := readMCPSSEEndpointHandshake(scanner)
	if !hasEndpoint {
		return executeMCPDirectPostRPC(ctx, fallbackURL, authHeader, fallbackAllowAuth, rpcPayload, timeout)
	}
	postURL, allowAuth, resolveErr := resolveSafeMCPSSEEndpointURLWithOrigin(configuredURL, effectiveGetURL, wasCrossRedirect, endpointRaw)
	if resolveErr != nil {
		return nil, "ssrf_blocked", resolveErr
	}
	return postMCPSSEMessageAndAwaitReply(ctx, postURL, authHeader, allowAuth, rpcPayload, scanner, timeout)
}

func openMCPSSEHandshakeStream(ctx context.Context, serverURL string, authHeader string, timeout time.Duration) (*http.Response, error) {
	getReq, err := http.NewRequestWithContext(ctx, http.MethodGet, serverURL, nil)
	if err != nil {
		return nil, err
	}
	getReq.Header.Set("Accept", "text/event-stream")
	getReq.Header.Set("Cache-Control", "no-cache")
	if strings.TrimSpace(authHeader) != "" {
		getReq.Header.Set("Authorization", strings.TrimSpace(authHeader))
	}
	return security.NewSafeOutboundStreamHTTPClient(timeout).Do(getReq)
}

func inspectMCPSSEGetResponseOrigin(configuredURL *url.URL, getResp *http.Response) (*url.URL, bool, error) {
	effectiveURL := configuredURL
	if getResp != nil && getResp.Request != nil && getResp.Request.URL != nil {
		effectiveURL = getResp.Request.URL
	}
	if strings.EqualFold(configuredURL.Scheme, "https") && !strings.EqualFold(effectiveURL.Scheme, "https") {
		return nil, false, apperr.Forbidden("MCP SSE stream downgraded from https to non-https scheme")
	}
	wasCrossOrigin := !isSameMCPOrigin(configuredURL, effectiveURL)
	return effectiveURL, wasCrossOrigin, nil
}

func resolveMCPSSEFallbackTarget(configuredServerURL string, effectiveGetURL *url.URL, wasCrossRedirect bool) (string, bool) {
	if wasCrossRedirect && effectiveGetURL != nil {
		return effectiveGetURL.String(), false
	}
	return configuredServerURL, true
}

func readMCPSSEEndpointHandshake(scanner *bufio.Scanner) (string, bool) {
	currentEvent := ""
	linesRead := 0
	for scanner.Scan() {
		linesRead++
		line := strings.TrimSpace(strings.TrimSuffix(scanner.Text(), "\r"))
		if line == "" {
			currentEvent = ""
			if linesRead > 16 {
				break
			}
			continue
		}
		if strings.HasPrefix(line, "event:") {
			currentEvent = strings.ToLower(strings.TrimSpace(strings.TrimPrefix(line, "event:")))
			continue
		}
		if strings.HasPrefix(line, "data:") {
			dataVal := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
			if currentEvent == "endpoint" && dataVal != "" {
				return strings.Trim(dataVal, `"`), true
			}
			if strings.HasPrefix(dataVal, "{") && strings.Contains(dataVal, `"jsonrpc"`) {
				return "", false
			}
		}
		if linesRead > 32 {
			break
		}
	}
	return "", false
}

func resolveSafeMCPSSEEndpointURL(baseServerURL string, endpointRaw string) (string, bool, error) {
	baseParsed, err := url.Parse(strings.TrimSpace(baseServerURL))
	if err != nil {
		return "", false, fmt.Errorf("invalid base MCP URL: %w", err)
	}
	return resolveSafeMCPSSEEndpointURLWithOrigin(baseParsed, baseParsed, false, endpointRaw)
}

func resolveSafeMCPSSEEndpointURLWithOrigin(
	configuredURL *url.URL,
	effectiveGetURL *url.URL,
	wasCrossRedirect bool,
	endpointRaw string,
) (string, bool, error) {
	if configuredURL == nil {
		return "", false, fmt.Errorf("missing configured MCP base URL")
	}
	resolveBase := configuredURL
	if effectiveGetURL != nil {
		resolveBase = effectiveGetURL
	}
	refParsed, err := url.Parse(strings.TrimSpace(endpointRaw))
	if err != nil {
		return "", false, fmt.Errorf("invalid MCP SSE endpoint %q: %w", endpointRaw, err)
	}
	resolved := resolveBase.ResolveReference(refParsed)
	if (strings.EqualFold(configuredURL.Scheme, "https") || strings.EqualFold(resolveBase.Scheme, "https")) && !strings.EqualFold(resolved.Scheme, "https") {
		return "", false, apperr.Forbidden("MCP SSE endpoint downgrade from https to cleartext http is forbidden")
	}
	resolvedStr := resolved.String()
	if err := security.ValidateSafeOutboundURL(resolvedStr); err != nil {
		return "", false, fmt.Errorf("MCP SSE endpoint blocked by SSRF policy: %w", err)
	}
	allowAuth := !wasCrossRedirect && isSameMCPOrigin(configuredURL, resolved) && isSameMCPOrigin(resolveBase, resolved)
	return resolvedStr, allowAuth, nil
}

func isSameMCPOrigin(firstURL *url.URL, secondURL *url.URL) bool {
	if firstURL == nil || secondURL == nil {
		return false
	}
	if !strings.EqualFold(firstURL.Scheme, secondURL.Scheme) {
		return false
	}
	if !strings.EqualFold(firstURL.Hostname(), secondURL.Hostname()) {
		return false
	}
	return effectiveMCPPort(firstURL) == effectiveMCPPort(secondURL)
}

func effectiveMCPPort(parsedURL *url.URL) string {
	if portStr := parsedURL.Port(); portStr != "" {
		return portStr
	}
	if strings.EqualFold(parsedURL.Scheme, "https") {
		return "443"
	}
	if strings.EqualFold(parsedURL.Scheme, "http") {
		return "80"
	}
	return ""
}

func postMCPSSEMessageAndAwaitReply(
	ctx context.Context,
	postURL string,
	authHeader string,
	allowAuth bool,
	rpcPayload []byte,
	sseScanner *bufio.Scanner,
	timeout time.Duration,
) ([]byte, string, error) {
	rpcBytes, statusLabel, err := executeMCPDirectPostRPC(ctx, postURL, authHeader, allowAuth, rpcPayload, timeout)
	if err == nil {
		return rpcBytes, statusLabel, nil
	}
	if statusLabel != "accepted_pending_sse" {
		return nil, statusLabel, err
	}
	if sseRPC, ok := awaitJSONRPCFromOpenSSEScanner(sseScanner); ok {
		return sseRPC, "online", nil
	}
	return nil, "protocol_error", fmt.Errorf("MCP SSE stream closed without JSON-RPC response")
}

func executeMCPDirectPostRPC(
	ctx context.Context,
	targetURL string,
	authHeader string,
	allowAuth bool,
	rpcPayload []byte,
	timeout time.Duration,
) ([]byte, string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, targetURL, bytes.NewReader(rpcPayload))
	if err != nil {
		return nil, "invalid_url", err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	if allowAuth && strings.TrimSpace(authHeader) != "" {
		req.Header.Set("Authorization", strings.TrimSpace(authHeader))
	}
	resp, doErr := security.NewSafeOutboundHTTPClient(timeout).Do(req)
	if doErr != nil {
		return nil, "unreachable", doErr
	}
	defer resp.Body.Close()
	raw, readErr := io.ReadAll(io.LimitReader(resp.Body, 256*1024))
	if readErr != nil {
		return nil, "protocol_error", readErr
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, "http_" + resp.Status, fmt.Errorf("MCP HTTP %s: %s", resp.Status, strings.TrimSpace(string(raw)))
	}
	if rpcBytes, ok := ExtractMCPJSONRPCPayload(resp.Header.Get("Content-Type"), raw); ok {
		return rpcBytes, "online", nil
	}
	if resp.StatusCode == http.StatusAccepted || len(bytes.TrimSpace(raw)) == 0 || strings.EqualFold(strings.TrimSpace(string(raw)), "accepted") {
		return nil, "accepted_pending_sse", fmt.Errorf("awaiting response on SSE stream")
	}
	return nil, "protocol_error", fmt.Errorf("invalid MCP JSON-RPC response frame")
}

func awaitJSONRPCFromOpenSSEScanner(scanner *bufio.Scanner) ([]byte, bool) {
	for scanner.Scan() {
		line := strings.TrimSpace(strings.TrimSuffix(scanner.Text(), "\r"))
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		candidate := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		if candidate == "" || candidate == "[DONE]" || candidate[0] != '{' {
			continue
		}
		candBytes := []byte(candidate)
		if json.Valid(candBytes) && (strings.Contains(candidate, `"result"`) || strings.Contains(candidate, `"error"`)) {
			return candBytes, true
		}
	}
	return nil, false
}

// ExtractMCPJSONRPCPayload 兼容从标准 JSON 或 text/event-stream 的 data: 帧中提取 JSON-RPC 2.0 响应体。
func ExtractMCPJSONRPCPayload(contentType string, raw []byte) ([]byte, bool) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		return nil, false
	}
	lowerCT := strings.ToLower(contentType)
	isSSE := strings.Contains(lowerCT, "text/event-stream") ||
		bytes.HasPrefix(trimmed, []byte("event:")) ||
		bytes.HasPrefix(trimmed, []byte("data:"))
	if !isSSE {
		if trimmed[0] == '{' && json.Valid(trimmed) {
			return trimmed, true
		}
		return nil, false
	}
	return scanSSEForJSONRPCFrame(trimmed)
}

func scanSSEForJSONRPCFrame(raw []byte) ([]byte, bool) {
	var lastValid []byte
	for _, line := range strings.Split(string(raw), "\n") {
		cleanLine := strings.TrimSpace(strings.TrimSuffix(line, "\r"))
		if !strings.HasPrefix(cleanLine, "data:") {
			continue
		}
		candidate := strings.TrimSpace(strings.TrimPrefix(cleanLine, "data:"))
		if candidate == "" || candidate == "[DONE]" || candidate[0] != '{' {
			continue
		}
		candBytes := []byte(candidate)
		if json.Valid(candBytes) && (strings.Contains(candidate, `"result"`) || strings.Contains(candidate, `"error"`)) {
			lastValid = candBytes
		}
	}
	return lastValid, len(lastValid) > 0
}

func normalizeMCPTransport(raw string) string {
	if strings.ToLower(strings.TrimSpace(raw)) == "sse" {
		return "sse"
	}
	return "streamable_http"
}

func decodeMCPTools(raw []byte) []MCPToolSummary {
	var list []MCPToolSummary
	if len(raw) > 0 && json.Unmarshal(raw, &list) == nil && list != nil {
		return list
	}
	return []MCPToolSummary{}
}

// MaskSecretTail 生成用于前端展示的脱敏密钥掩码。
func MaskSecretTail(secret string) string {
	return maskSecretTail(secret)
}

// SanitizeSecretUpdateValue 拦截空值与脱敏掩码占位符，命中时返回空字符串以保留数据库原密钥。
func SanitizeSecretUpdateValue(rawInput string, currentMasks ...string) string {
	trimmed := strings.TrimSpace(rawInput)
	if trimmed == "" || IsMaskedSecretPlaceholder(trimmed, currentMasks...) {
		return ""
	}
	return trimmed
}

// IsMaskedSecretPlaceholder 判定候选密钥是否属于脱敏掩码占位符（全 *、全 •、含 •••• 或等于当前脱敏掩码）。
func IsMaskedSecretPlaceholder(raw string, currentMasks ...string) bool {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return false
	}
	if strings.Contains(trimmed, "••••") {
		return true
	}
	stripped := stripAuthSchemePrefix(trimmed)
	if isUniformMaskRunes(trimmed) || (stripped != "" && isUniformMaskRunes(stripped)) {
		return true
	}
	for _, mask := range currentMasks {
		cleanMask := strings.TrimSpace(mask)
		if cleanMask != "" && (trimmed == cleanMask || stripped == cleanMask) {
			return true
		}
	}
	return false
}

func stripAuthSchemePrefix(raw string) string {
	trimmed := strings.TrimSpace(raw)
	lower := strings.ToLower(trimmed)
	for _, prefix := range []string{"bearer ", "basic "} {
		if strings.HasPrefix(lower, prefix) {
			return strings.TrimSpace(trimmed[len(prefix):])
		}
	}
	return trimmed
}

func isUniformMaskRunes(val string) bool {
	if val == "" {
		return false
	}
	allStars := true
	allBullets := true
	for _, ch := range val {
		if ch != '*' {
			allStars = false
		}
		if ch != '•' && ch != '·' {
			allBullets = false
		}
	}
	return allStars || allBullets
}

func maskSecretTail(secret string) string {
	clean := strings.TrimSpace(secret)
	if len(clean) <= 6 {
		if clean == "" {
			return ""
		}
		return "••••"
	}
	return clean[:3] + "••••" + clean[len(clean)-4:]
}
