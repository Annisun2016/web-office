/**
 * 用户自配模型的统一接入层 (docs/08 第 8.3 节)：唯一发起模型请求的模块。
 * 请求发往本机开发服务器的 /api/llm/chat，由服务端附加密钥并转发到配置的端点；浏览器不接触密钥。
 */
import { t } from "../i18n";

export type ChatRole = "system" | "user" | "assistant";

export interface ChatMessage {
  role: ChatRole;
  content: string;
}

export type ModelErrorKind = "not-configured" | "network" | "endpoint" | "format" | "timeout" | "bad-request";

export class ModelGatewayError extends Error {
  readonly kind: ModelErrorKind;
  readonly upstreamStatus?: number;

  constructor(kind: ModelErrorKind, message: string, upstreamStatus?: number) {
    super(message);
    this.name = "ModelGatewayError";
    this.kind = kind;
    this.upstreamStatus = upstreamStatus;
  }
}

export interface ModelStatus {
  configured: boolean;
  model: string;
  visionModel?: string;
  imageModel?: string;
  audioModel?: string;
  baseUrl: string;
}

const STATUS_PATH = "/api/llm/status";
const CHAT_PATH = "/api/llm/chat";
const VISION_PATH = "/api/llm/vision";
const IMAGE_PATH = "/api/llm/image";
const AUDIO_PATH = "/api/llm/audio";
const DEFAULT_TIMEOUT_MS = 60_000;
const IMAGE_TIMEOUT_MS = 120_000;
const MAX_ATTEMPTS = 2;

/** 只有网络失败、超时与端点 5xx 值得重试；配置缺失、请求不合法、鉴权失败不重试。 */
function isRetryable(err: ModelGatewayError): boolean {
  if (err.kind === "network" || err.kind === "timeout") return true;
  return err.kind === "endpoint" && (err.upstreamStatus ?? 0) >= 500;
}

async function readErrorPayload(
  resp: Response
): Promise<{ kind?: string; message?: string; upstreamStatus?: number } | null> {
  try {
    const body = (await resp.json()) as { error?: { kind?: string; message?: string; upstreamStatus?: number } };
    return body.error ?? null;
  } catch {
    return null;
  }
}

async function throwHttpGatewayError(resp: Response): Promise<never> {
  const errPayload = await readErrorPayload(resp);
  if (errPayload?.kind === "not-configured" || resp.status === 503) {
    throw new ModelGatewayError("not-configured", errPayload?.message ?? t("ai.gateway.notConfigured"));
  }
  if (errPayload?.kind === "bad-request" || resp.status === 400 || resp.status === 413 || resp.status === 405) {
    throw new ModelGatewayError("bad-request", errPayload?.message ?? t("ai.gateway.badRequest"));
  }
  if (errPayload?.kind === "timeout" || resp.status === 504) {
    throw new ModelGatewayError("timeout", errPayload?.message ?? t("ai.gateway.timeout"));
  }
  const upstreamStatus = errPayload?.upstreamStatus ?? resp.status;
  throw new ModelGatewayError(
    "endpoint",
    t("ai.gateway.endpointError", {
      status: upstreamStatus,
      detail: errPayload?.message ?? t("ai.gateway.noDetails")
    }),
    upstreamStatus
  );
}

async function postGatewayJson<TResponse>(pathUrl: string, payloadObj: unknown, timeoutMs: number): Promise<TResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let resp: Response;
  try {
    resp = await fetch(pathUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payloadObj),
      signal: controller.signal
    });
  } catch (err) {
    if ((err as Error).name === "AbortError") throw new ModelGatewayError("timeout", t("ai.gateway.timeout"));
    throw new ModelGatewayError("network", t("ai.gateway.networkError", { detail: (err as Error).message }));
  } finally {
    clearTimeout(timer);
  }
  if (!resp.ok) {
    await throwHttpGatewayError(resp);
  }
  const parsed = (await resp.json().catch(() => null)) as TResponse | null;
  if (!parsed || typeof parsed !== "object") {
    throw new ModelGatewayError("format", t("ai.gateway.invalidFormat"));
  }
  return parsed;
}

async function chatOnce(messages: ChatMessage[], timeoutMs: number): Promise<string> {
  const body = await postGatewayJson<{ content?: unknown }>(CHAT_PATH, { messages }, timeoutMs);
  if (typeof body.content !== "string") {
    throw new ModelGatewayError("format", t("ai.gateway.invalidFormat"));
  }
  return body.content;
}

/** 发送对话并返回模型文本。失败时抛出 ModelGatewayError，并按 kind 区分原因。 */
export async function chatCompletion(
  messages: ChatMessage[],
  options: { timeoutMs?: number } = {}
): Promise<string> {
  if (messages.length === 0) throw new ModelGatewayError("bad-request", t("ai.gateway.emptyMessages"));
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let lastError: ModelGatewayError | null = null;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    try {
      return await chatOnce(messages, timeoutMs);
    } catch (err) {
      if (!(err instanceof ModelGatewayError)) throw err;
      lastError = err;
      if (attempt >= MAX_ATTEMPTS || !isRetryable(err)) break;
    }
  }
  throw lastError ?? new ModelGatewayError("network", t("ai.gateway.unknownError"));
}

/** 当前是否已配置密钥、使用的模型与端点。不返回密钥。 */
export async function getModelStatus(): Promise<ModelStatus> {
  const resp = await fetch(STATUS_PATH);
  if (!resp.ok) throw new ModelGatewayError("network", t("ai.gateway.statusFailed", { status: resp.status }));
  return (await resp.json()) as ModelStatus;
}

/** 测试连接：发送固定的短消息，返回模型回复。 */
export async function testModelConnection(): Promise<string> {
  return chatCompletion([{ role: "user", content: t("ai.gateway.testConnectionPrompt") }], { timeoutMs: 30_000 });
}

/** 视觉理解：发送图像 DataURL 与提示词，返回模型识别文本。 */
export async function visionCompletion(params: {
  imageDataUrl: string;
  prompt: string;
  systemPrompt?: string;
  timeoutMs?: number;
}): Promise<string> {
  const body = await postGatewayJson<{ content?: unknown }>(
    VISION_PATH,
    { imageDataUrl: params.imageDataUrl, prompt: params.prompt, systemPrompt: params.systemPrompt },
    params.timeoutMs ?? DEFAULT_TIMEOUT_MS
  );
  if (typeof body.content !== "string") {
    throw new ModelGatewayError("format", t("ai.gateway.invalidVisionFormat"));
  }
  return body.content;
}

/** 图像生成与编辑：无原图时文生图，传入 sourceImageDataUrl 时按指令编辑原图，返回结果图片 DataURL。 */
export async function imageGeneration(params: {
  prompt: string;
  sourceImageDataUrl?: string;
  timeoutMs?: number;
}): Promise<string> {
  const body = await postGatewayJson<{ imageDataUrl?: unknown }>(
    IMAGE_PATH,
    { prompt: params.prompt, sourceImageDataUrl: params.sourceImageDataUrl },
    params.timeoutMs ?? IMAGE_TIMEOUT_MS
  );
  if (typeof body.imageDataUrl !== "string" || !body.imageDataUrl.startsWith("data:image/")) {
    throw new ModelGatewayError("format", t("ai.gateway.invalidImageFormat"));
  }
  return body.imageDataUrl;
}

/** 语音理解与转写：发送音频 DataURL 与任务提示词，返回模型转写或纪要文本。 */
export async function audioCompletion(params: {
  audioDataUrl: string;
  format: string;
  prompt: string;
  timeoutMs?: number;
}): Promise<string> {
  const body = await postGatewayJson<{ content?: unknown }>(
    AUDIO_PATH,
    { audioDataUrl: params.audioDataUrl, format: params.format, prompt: params.prompt },
    params.timeoutMs ?? IMAGE_TIMEOUT_MS
  );
  if (typeof body.content !== "string") {
    throw new ModelGatewayError("format", t("ai.gateway.invalidAudioFormat"));
  }
  return body.content;
}
