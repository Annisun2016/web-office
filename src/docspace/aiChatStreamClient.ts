import type { ChatMessage } from "../ai/ModelGateway";
import { getLocale, t } from "../i18n/core";
import type { DocSpaceApiClient } from "./apiClient";

function resolveStreamErrorText(key: string, zhText: string, enText: string): string {
  const val = t(key);
  if (val !== key) return val;
  return getLocale() === "en-US" ? enText : zhText;
}

export interface McpToolCallTraceDto {
  serverName: string;
  toolName: string;
  arguments: string;
  resultPreview: string;
  isError: boolean;
}

export interface AiChatServerRespDto {
  reply: string;
  model: string;
  usedDocCount: number;
  usedDocTitles: string[];
  toolCallsTrace: McpToolCallTraceDto[];
}

export interface AiChatStreamReqPayload {
  fileId: string;
  roomId: string;
  folderId: string;
  messages: ChatMessage[];
}

interface SseWireFrame {
  type?: string;
  text?: string;
  message?: string;
  error?: string;
  model?: string;
  usedDocCount?: number;
  usedDocTitles?: string[];
  toolCallsTrace?: McpToolCallTraceDto[];
}

export async function requestAiChatStreamOrJson(
  api: DocSpaceApiClient,
  payload: AiChatStreamReqPayload,
  signal: AbortSignal,
  onDelta: (accumulatedText: string) => void
): Promise<AiChatServerRespDto> {
  const headers = buildAuthHeaders(api);
  const resp = await fetch("/api/v1/ai/chat", {
    method: "POST",
    headers,
    credentials: "same-origin",
    body: JSON.stringify({ ...payload, stream: true }),
    signal
  });
  if (!resp.ok) {
    throw new Error(await extractHttpErrorMessage(resp));
  }
  const contentType = resp.headers.get("Content-Type") ?? "";
  if (contentType.includes("text/event-stream") && resp.body) {
    return consumeAiSseStream(resp.body, onDelta, signal);
  }
  const jsonWrap = (await resp.json()) as { success?: boolean; data?: AiChatServerRespDto; error?: { message?: string } };
  if (!jsonWrap.success || !jsonWrap.data) {
    throw new Error(
      jsonWrap.error?.message ??
        resolveStreamErrorText("docspace.r8.aiStreamInvalidError", "AI 服务返回了无效响应", "AI response invalid")
    );
  }
  throwIfSignalAborted(signal);
  onDelta(jsonWrap.data.reply);
  return jsonWrap.data;
}

function throwIfSignalAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  if (typeof DOMException === "function") {
    throw new DOMException("The operation was aborted.", "AbortError");
  }
  const abortErr = new Error("The operation was aborted.");
  abortErr.name = "AbortError";
  throw abortErr;
}

function buildAuthHeaders(api: DocSpaceApiClient): Record<string, string> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const token = api.getAccessToken();
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }
  const ext = api.getExternalLinkCredentials();
  if (ext.linkToken) {
    headers["X-DocSpace-Link-Token"] = ext.linkToken;
  }
  if (ext.linkPasswordToken) {
    headers["X-DocSpace-Link-Password-Token"] = ext.linkPasswordToken;
  }
  return headers;
}

async function extractHttpErrorMessage(resp: Response): Promise<string> {
  try {
    const parsed = (await resp.json()) as { error?: { message?: string } };
    if (parsed.error?.message) return parsed.error.message;
  } catch (err: unknown) {
    console.warn("parse AI error response failed:", err);
  }
  return `HTTP ${resp.status}`;
}

export async function consumeAiSseStream(
  stream: ReadableStream<Uint8Array>,
  onDelta: (accumulatedText: string) => void,
  signal?: AbortSignal
): Promise<AiChatServerRespDto> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  const state: AiChatServerRespDto = { reply: "", model: "", usedDocCount: 0, usedDocTitles: [], toolCallsTrace: [] };
  let buffer = "";
  let isCompleted = false;
  try {
    while (true) {
      throwIfSignalAborted(signal);
      const { value, done } = await reader.read();
      throwIfSignalAborted(signal);
      if (done) {
        isCompleted = true;
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      buffer = drainSseLines(buffer, state, onDelta, signal);
    }
    if (buffer.trim() && !signal?.aborted) {
      drainSseLines(`${buffer}\n`, state, onDelta, signal);
    }
  } finally {
    if (!isCompleted) {
      await reader.cancel().catch(() => undefined);
    }
    reader.releaseLock();
  }
  return state;
}

function drainSseLines(
  buffer: string,
  state: AiChatServerRespDto,
  onDelta: (accumulatedText: string) => void,
  signal?: AbortSignal
): string {
  let newlineIdx = buffer.indexOf("\n");
  while (newlineIdx >= 0) {
    throwIfSignalAborted(signal);
    const line = buffer.slice(0, newlineIdx).trim();
    buffer = buffer.slice(newlineIdx + 1);
    if (line.startsWith("data:")) {
      applySseDataLine(line.slice(5).trim(), state, onDelta, signal);
    }
    newlineIdx = buffer.indexOf("\n");
  }
  return buffer;
}

function applySseDataLine(
  rawJson: string,
  state: AiChatServerRespDto,
  onDelta: (accumulatedText: string) => void,
  signal?: AbortSignal
): void {
  if (!rawJson || rawJson === "[DONE]" || signal?.aborted) return;
  let frame: SseWireFrame;
  try {
    frame = JSON.parse(rawJson) as SseWireFrame;
  } catch (err: unknown) {
    console.warn("malformed AI SSE frame:", err);
    return;
  }
  if (frame.type === "error") {
    throw new Error(
      frame.message ||
        frame.error ||
        resolveStreamErrorText("docspace.r8.aiStreamRequestFailed", "AI 流式请求失败", "AI streaming request failed")
    );
  }
  if (frame.type === "meta") {
    state.model = frame.model ?? state.model;
    state.usedDocCount = frame.usedDocCount ?? 0;
    state.usedDocTitles = frame.usedDocTitles ?? [];
    if (Array.isArray(frame.toolCallsTrace)) {
      state.toolCallsTrace = frame.toolCallsTrace;
    }
  } else if (frame.type === "delta" && frame.text && !signal?.aborted) {
    state.reply += frame.text;
    onDelta(state.reply);
  }
}
