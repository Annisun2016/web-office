package httpapi

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"sort"
	"strings"
	"time"

	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/security"
)

const (
	TOOL_LOOP_STREAM_TIMEOUT       = 180 * time.Second
	STREAM_RESPONSE_HEADER_TIMEOUT = 30 * time.Second
	NON_STREAM_GATEWAY_TIMEOUT     = 60 * time.Second
	MAX_UPSTREAM_SSE_STREAM_BYTES  = 4 * 1024 * 1024
	MAX_STREAM_TEXT_BUF_BYTES      = 256 * 1024
	MAX_STREAM_TOOL_ARGS_BYTES     = 64 * 1024
)

type streamToolCallPartial struct {
	Index    int
	ID       string
	FuncName string
	ArgsBuf  strings.Builder
}

type sseStreamSession struct {
	writer         http.ResponseWriter
	flusher        http.Flusher
	headersSent    bool
	metaSent       bool
	sentTraceCount int
}

func (sess *sseStreamSession) ensureMetaReady(model string, usedTitles []string, trace []mcpToolCallLog) bool {
	if !sess.headersSent {
		flusher, ok := prepareSSEResponseHeaders(sess.writer)
		if !ok {
			return false
		}
		sess.flusher = flusher
		sess.headersSent = true
	}
	if !sess.metaSent || len(trace) != sess.sentTraceCount {
		writeSSEFrame(sess.writer, sess.flusher, buildSSEMetaPayload(model, usedTitles, trace))
		sess.metaSent = true
		sess.sentTraceCount = len(trace)
	}
	return sess.flusher != nil
}

func (sess *sseStreamSession) emitDelta(model string, usedTitles []string, trace []mcpToolCallLog, delta string) {
	if delta == "" || !sess.ensureMetaReady(model, usedTitles, trace) {
		return
	}
	writeSSEFrame(sess.writer, sess.flusher, map[string]any{"type": "delta", "text": delta})
}

func (sess *sseStreamSession) emitDone(model string, usedTitles []string, trace []mcpToolCallLog) {
	if !sess.ensureMetaReady(model, usedTitles, trace) {
		return
	}
	writeSSEFrame(sess.writer, sess.flusher, map[string]any{"type": "done"})
}

func (sess *sseStreamSession) emitError(model string, usedTitles []string, trace []mcpToolCallLog, errMsg string) {
	if !sess.ensureMetaReady(model, usedTitles, trace) {
		return
	}
	writeSSEFrame(sess.writer, sess.flusher, map[string]any{"type": "error", "message": errMsg})
}

func (sess *sseStreamSession) failWithUpstreamError(model string, usedTitles []string, trace []mcpToolCallLog, err error) {
	if !sess.headersSent {
		writeAppError(sess.writer, err)
		return
	}
	sess.emitError(model, usedTitles, trace, err.Error())
}

func (srv *Server) streamAIChatWithToolLoop(
	writer http.ResponseWriter,
	ctx context.Context,
	cfg runtimeAIGatewayConfig,
	messages []map[string]any,
	bindings []activeMCPToolBinding,
	usedTitles []string,
) {
	extendStreamWriteDeadline(writer, AI_STREAM_WRITE_TIMEOUT)
	loopCtx, cancel := context.WithTimeout(ctx, TOOL_LOOP_STREAM_TIMEOUT)
	defer cancel()
	openAITools, bindingMap := buildOpenAIToolSpecs(bindings)
	trace := make([]mcpToolCallLog, 0)
	sess := &sseStreamSession{writer: writer}
	for round := 0; round < MAX_MCP_TOOL_ROUNDS; round++ {
		done, nextCfg, nextMsgs, nextTrace := executeSingleStreamToolRound(loopCtx, sess, cfg, messages, openAITools, bindingMap, usedTitles, trace)
		cfg, messages, trace = nextCfg, nextMsgs, nextTrace
		if done {
			return
		}
		if sess.headersSent && len(trace) != sess.sentTraceCount {
			sess.ensureMetaReady(cfg.chatModel, usedTitles, trace)
		}
	}
	srv.streamOpenAIChatWithSession(sess, loopCtx, cfg, messages, usedTitles, trace)
}

func executeSingleStreamToolRound(
	ctx context.Context,
	sess *sseStreamSession,
	cfg runtimeAIGatewayConfig,
	messages []map[string]any,
	openAITools []map[string]any,
	bindingMap map[string]activeMCPToolBinding,
	usedTitles []string,
	trace []mcpToolCallLog,
) (bool, runtimeAIGatewayConfig, []map[string]any, []mcpToolCallLog) {
	resp, usedCfg, err := openUpstreamChatHTTPResponse(ctx, cfg, messages, openAITools, true)
	if err != nil {
		sess.failWithUpstreamError(cfg.chatModel, usedTitles, trace, err)
		return true, cfg, messages, trace
	}
	cfg = usedCfg
	ctHeader := strings.ToLower(resp.Header.Get("Content-Type"))
	if !strings.Contains(ctHeader, "text/event-stream") {
		done, nextMsgs, nextTrace, handleErr := handleJSONToolRoundInStreamMode(ctx, sess, resp, cfg.chatModel, usedTitles, messages, trace, bindingMap)
		if handleErr != nil {
			sess.failWithUpstreamError(cfg.chatModel, usedTitles, trace, handleErr)
			return true, cfg, messages, trace
		}
		return done, cfg, nextMsgs, nextTrace
	}
	done, nextMsgs, nextTrace := consumeSSEToolOrAnswerRound(ctx, sess, resp, cfg.chatModel, usedTitles, messages, trace, bindingMap)
	return done, cfg, nextMsgs, nextTrace
}

func (srv *Server) streamOpenAIChatWithSession(
	sess *sseStreamSession,
	ctx context.Context,
	cfg runtimeAIGatewayConfig,
	messages []map[string]any,
	usedTitles []string,
	trace []mcpToolCallLog,
) {
	resp, usedCfg, err := openUpstreamChatHTTPResponse(ctx, cfg, messages, nil, true)
	if err != nil {
		sess.failWithUpstreamError(cfg.chatModel, usedTitles, trace, err)
		return
	}
	defer resp.Body.Close()
	limitedStream := io.LimitReader(resp.Body, MAX_UPSTREAM_SSE_STREAM_BYTES)
	pipeUpstreamSSEStreamWithSession(sess, limitedStream, usedCfg.chatModel, usedTitles, trace)
}

func pipeUpstreamSSEStreamWithSession(
	sess *sseStreamSession,
	body io.Reader,
	model string,
	usedTitles []string,
	trace []mcpToolCallLog,
) {
	if !sess.ensureMetaReady(model, usedTitles, trace) {
		return
	}
	emittedBytes := 0
	scanner := bufio.NewScanner(body)
	scanner.Buffer(make([]byte, 0, 64*1024), 512*1024)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		rawData := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		if rawData == "[DONE]" {
			break
		}
		if errText := extractStreamErrorText(rawData); errText != "" {
			sess.emitError(model, usedTitles, trace, errText)
			return
		}
		if delta := extractStreamDeltaText(rawData); delta != "" {
			emittedBytes += len(delta)
			if emittedBytes > MAX_STREAM_TEXT_BUF_BYTES {
				sess.emitError(model, usedTitles, trace, "AI stream text exceeds 256KB limit")
				return
			}
			sess.emitDelta(model, usedTitles, trace, delta)
		}
	}
	if scanErr := scanner.Err(); scanErr != nil {
		sess.emitError(model, usedTitles, trace, scanErr.Error())
		return
	}
	sess.emitDone(model, usedTitles, trace)
}

func handleJSONToolRoundInStreamMode(
	ctx context.Context,
	sess *sseStreamSession,
	resp *http.Response,
	model string,
	usedTitles []string,
	messages []map[string]any,
	trace []mcpToolCallLog,
	bindingMap map[string]activeMCPToolBinding,
) (bool, []map[string]any, []mcpToolCallLog, error) {
	raw, readErr := io.ReadAll(io.LimitReader(resp.Body, 512*1024))
	closeErr := resp.Body.Close()
	if readErr != nil || closeErr != nil {
		return true, messages, trace, apperr.BadRequest("failed to read AI gateway response")
	}
	var parsed openAIChatResp
	if err := json.Unmarshal(raw, &parsed); err != nil || len(parsed.Choices) == 0 {
		return true, messages, trace, apperr.BadRequest("invalid AI gateway tool planning response")
	}
	msg := parsed.Choices[0].Message
	if len(msg.ToolCalls) == 0 {
		sess.ensureMetaReady(model, usedTitles, trace)
		sess.emitDelta(model, usedTitles, trace, msg.Content)
		sess.emitDone(model, usedTitles, trace)
		return true, messages, trace, nil
	}
	nextMsgs, nextTrace := dispatchMCPToolCallsRound(ctx, messages, trace, msg.Content, msg.ToolCalls, bindingMap)
	return false, nextMsgs, nextTrace, nil
}

type sseRoundState struct {
	partials      map[int]*streamToolCallPartial
	textBuf       strings.Builder
	emittedInLoop bool
	hadError      bool
}

func consumeSSEToolOrAnswerRound(
	ctx context.Context,
	sess *sseStreamSession,
	resp *http.Response,
	model string,
	usedTitles []string,
	messages []map[string]any,
	trace []mcpToolCallLog,
	bindingMap map[string]activeMCPToolBinding,
) (bool, []map[string]any, []mcpToolCallLog) {
	defer resp.Body.Close()
	state := &sseRoundState{partials: make(map[int]*streamToolCallPartial)}
	limitedStream := io.LimitReader(resp.Body, MAX_UPSTREAM_SSE_STREAM_BYTES)
	scanUpstreamSSERoundLines(sess, limitedStream, model, usedTitles, trace, state)
	if state.hadError {
		return true, messages, trace
	}
	if len(state.partials) > 0 {
		calls := finalizeStreamToolCalls(state.partials)
		nextMsgs, nextTrace := dispatchMCPToolCallsRound(ctx, messages, trace, state.textBuf.String(), calls, bindingMap)
		return false, nextMsgs, nextTrace
	}
	if !state.emittedInLoop && state.textBuf.Len() > 0 {
		sess.emitDelta(model, usedTitles, trace, state.textBuf.String())
	}
	sess.emitDone(model, usedTitles, trace)
	return true, messages, trace
}

func scanUpstreamSSERoundLines(
	sess *sseStreamSession,
	body io.Reader,
	model string,
	usedTitles []string,
	trace []mcpToolCallLog,
	state *sseRoundState,
) {
	scanner := bufio.NewScanner(body)
	scanner.Buffer(make([]byte, 0, 64*1024), 512*1024)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		rawData := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		if rawData == "[DONE]" {
			break
		}
		if !processSingleSSERoundFrame(sess, rawData, model, usedTitles, trace, state) {
			return
		}
	}
	if scanErr := scanner.Err(); scanErr != nil {
		sess.emitError(model, usedTitles, trace, scanErr.Error())
		state.hadError = true
	}
}

func processSingleSSERoundFrame(
	sess *sseStreamSession,
	rawData string,
	model string,
	usedTitles []string,
	trace []mcpToolCallLog,
	state *sseRoundState,
) bool {
	if errText := extractStreamErrorText(rawData); errText != "" {
		sess.emitError(model, usedTitles, trace, errText)
		state.hadError = true
		return false
	}
	if toolErr := collectStreamToolDeltas(rawData, state.partials); toolErr != "" {
		sess.emitError(model, usedTitles, trace, toolErr)
		state.hadError = true
		return false
	}
	if delta := extractStreamDeltaText(rawData); delta != "" {
		if state.textBuf.Len()+len(delta) > MAX_STREAM_TEXT_BUF_BYTES {
			sess.emitError(model, usedTitles, trace, "AI stream text buffer exceeds 256KB limit")
			state.hadError = true
			return false
		}
		state.textBuf.WriteString(delta)
		if len(state.partials) == 0 {
			sess.emitDelta(model, usedTitles, trace, delta)
			state.emittedInLoop = true
		}
	}
	return true
}

func collectStreamToolDeltas(rawJSON string, partials map[int]*streamToolCallPartial) string {
	var chunk struct {
		Choices []struct {
			Delta struct {
				ToolCalls []struct {
					Index    int    `json:"index"`
					ID       string `json:"id"`
					Function struct {
						Name      string `json:"name"`
						Arguments string `json:"arguments"`
					} `json:"function"`
				} `json:"tool_calls"`
			} `json:"delta"`
		} `json:"choices"`
	}
	if json.Unmarshal([]byte(rawJSON), &chunk) != nil || len(chunk.Choices) == 0 {
		return ""
	}
	for _, tcDelta := range chunk.Choices[0].Delta.ToolCalls {
		entry, exists := partials[tcDelta.Index]
		if !exists {
			if len(partials) >= MAX_TOOL_CALLS_PER_ROUND {
				continue
			}
			entry = &streamToolCallPartial{Index: tcDelta.Index}
			partials[tcDelta.Index] = entry
		}
		if tcDelta.ID != "" {
			entry.ID = tcDelta.ID
		}
		if len(entry.FuncName)+len(tcDelta.Function.Name) <= 256 {
			entry.FuncName += tcDelta.Function.Name
		}
		if entry.ArgsBuf.Len()+len(tcDelta.Function.Arguments) > MAX_STREAM_TOOL_ARGS_BYTES {
			return "AI tool call arguments exceed 64KB limit"
		}
		entry.ArgsBuf.WriteString(tcDelta.Function.Arguments)
	}
	return ""
}

func finalizeStreamToolCalls(partials map[int]*streamToolCallPartial) []openAIChatToolCall {
	indices := make([]int, 0, len(partials))
	for idx := range partials {
		indices = append(indices, idx)
	}
	sort.Ints(indices)
	out := make([]openAIChatToolCall, 0, len(indices))
	for _, idx := range indices {
		part := partials[idx]
		callID := part.ID
		if callID == "" {
			callID = "call_stream"
		}
		var item openAIChatToolCall
		item.ID = callID
		item.Type = "function"
		item.Function.Name = part.FuncName
		item.Function.Arguments = part.ArgsBuf.String()
		out = append(out, item)
	}
	return out
}

func openUpstreamChatHTTPResponse(
	ctx context.Context,
	cfg runtimeAIGatewayConfig,
	messages []map[string]any,
	tools []map[string]any,
	stream bool,
) (*http.Response, runtimeAIGatewayConfig, error) {
	resp, statusCode, rawErrBody, err := sendSingleOpenAIHTTPAttempt(ctx, cfg, messages, tools, stream)
	if err != nil {
		return nil, cfg, err
	}
	if statusCode >= 200 && statusCode < 300 {
		return resp, cfg, nil
	}
	if shouldFallbackToPrimaryModel(statusCode, cfg) {
		cfg.chatModel = cfg.primaryChatModel
		cfg.isTaskRouted = false
		retryResp, retryCode, retryErrBody, retryErr := sendSingleOpenAIHTTPAttempt(ctx, cfg, messages, tools, stream)
		if retryErr != nil {
			return nil, cfg, retryErr
		}
		if retryCode >= 200 && retryCode < 300 {
			return retryResp, cfg, nil
		}
		return nil, cfg, apperr.BadRequest("AI gateway HTTP " + http.StatusText(retryCode) + ": " + truncateRunes(retryErrBody, 300))
	}
	return nil, cfg, apperr.BadRequest("AI gateway HTTP " + http.StatusText(statusCode) + ": " + truncateRunes(rawErrBody, 300))
}

func shouldFallbackToPrimaryModel(statusCode int, cfg runtimeAIGatewayConfig) bool {
	if statusCode != http.StatusBadRequest && statusCode != http.StatusNotFound {
		return false
	}
	return cfg.isTaskRouted && cfg.primaryChatModel != "" && cfg.chatModel != cfg.primaryChatModel
}

func sendSingleOpenAIHTTPAttempt(
	ctx context.Context,
	cfg runtimeAIGatewayConfig,
	messages []map[string]any,
	tools []map[string]any,
	stream bool,
) (*http.Response, int, string, error) {
	payload, err := marshalOpenAIChatRequestBody(cfg, messages, tools, stream)
	if err != nil {
		return nil, 0, "", err
	}
	endpoint := strings.TrimRight(cfg.baseURL, "/") + "/chat/completions"
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(payload))
	if err != nil {
		return nil, 0, "", apperr.BadRequest("invalid AI gateway URL: " + err.Error())
	}
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("Authorization", "Bearer "+strings.TrimSpace(cfg.apiKey))
	httpClient := security.NewSafeOutboundHTTPClient(NON_STREAM_GATEWAY_TIMEOUT)
	if stream {
		httpClient = security.NewSafeOutboundStreamHTTPClient(STREAM_RESPONSE_HEADER_TIMEOUT)
	}
	resp, err := httpClient.Do(httpReq)
	if err != nil {
		return nil, 0, "", apperr.BadRequest("AI gateway request failed: " + err.Error())
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		rawBytes, readErr := io.ReadAll(io.LimitReader(resp.Body, 4096))
		if closeErr := resp.Body.Close(); closeErr != nil && readErr != nil {
			return nil, resp.StatusCode, "", nil
		}
		return nil, resp.StatusCode, string(rawBytes), nil
	}
	return resp, resp.StatusCode, "", nil
}

func marshalOpenAIChatRequestBody(
	cfg runtimeAIGatewayConfig,
	messages []map[string]any,
	tools []map[string]any,
	stream bool,
) ([]byte, error) {
	bodyMap := map[string]any{"model": cfg.chatModel, "messages": messages}
	if stream {
		bodyMap["stream"] = true
	}
	if cfg.temperature > 0 {
		bodyMap["temperature"] = cfg.temperature
	}
	if len(tools) > 0 {
		bodyMap["tools"] = tools
	}
	payload, err := json.Marshal(bodyMap)
	if err != nil {
		return nil, apperr.Internal("httpapi.marshalOpenAIChatRequestBody marshal", err)
	}
	return payload, nil
}

func extractStreamErrorText(rawJSON string) string {
	var errFrame struct {
		Type    string          `json:"type"`
		Message string          `json:"message"`
		Error   json.RawMessage `json:"error"`
	}
	if json.Unmarshal([]byte(rawJSON), &errFrame) != nil {
		return ""
	}
	if strings.EqualFold(errFrame.Type, "error") && strings.TrimSpace(errFrame.Message) != "" {
		return strings.TrimSpace(errFrame.Message)
	}
	if len(errFrame.Error) == 0 || string(errFrame.Error) == "null" {
		return ""
	}
	var errStr string
	if json.Unmarshal(errFrame.Error, &errStr) == nil && strings.TrimSpace(errStr) != "" {
		return strings.TrimSpace(errStr)
	}
	var errObj struct {
		Message string `json:"message"`
		Code    string `json:"code"`
	}
	if json.Unmarshal(errFrame.Error, &errObj) == nil && strings.TrimSpace(errObj.Message) != "" {
		return strings.TrimSpace(errObj.Message)
	}
	return strings.TrimSpace(string(errFrame.Error))
}

func prepareSSEResponseHeaders(writer http.ResponseWriter) (http.Flusher, bool) {
	flusher, ok := writer.(http.Flusher)
	if !ok {
		writeAppError(writer, apperr.Internal("streaming unsupported", nil))
		return nil, false
	}
	extendStreamWriteDeadline(writer, AI_STREAM_WRITE_TIMEOUT)
	writer.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	writer.Header().Set("Cache-Control", "no-cache")
	writer.Header().Set("X-Accel-Buffering", "no")
	writer.WriteHeader(http.StatusOK)
	return flusher, true
}

func buildSSEMetaPayload(model string, usedTitles []string, trace []mcpToolCallLog) map[string]any {
	meta := map[string]any{
		"type":          "meta",
		"model":         model,
		"usedDocCount":  len(usedTitles),
		"usedDocTitles": usedTitles,
	}
	if len(trace) > 0 {
		meta["toolCallsTrace"] = trace
	}
	return meta
}
