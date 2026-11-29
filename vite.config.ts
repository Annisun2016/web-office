import { defineConfig, type Rollup } from "vite";
import fs from "node:fs";
import path from "node:path";

const WORKSPACE_ROOT = path.resolve(__dirname);
const HTTP_STATUS_OK = 200;
const HTTP_STATUS_NOT_FOUND = 404;

function resolveMimeType(filePath: string): string {
  if (filePath.endsWith(".svg")) {
    return "image/svg+xml";
  }
  if (filePath.endsWith(".json")) {
    return "application/json; charset=utf-8";
  }
  if (filePath.endsWith(".png")) {
    return "image/png";
  }
  if (filePath.toLowerCase().endsWith(".ttf")) {
    return "font/ttf";
  }
  if (filePath.toLowerCase().endsWith(".ttc")) {
    return "font/collection";
  }
  return "text/plain; charset=utf-8";
}

/**
 * 本机授权字体 (项目根目录 Fonts/，从 Windows 拷贝的 SimSun / Calibri 等)。
 * 只在开发服务器上以 /local-fonts/ 提供；不在 public/ 中，不会进入 vite build 与 Docker 镜像。
 */
const LOCAL_FONTS_URL_PREFIX = "/local-fonts/";
const LOCAL_FONTS_DIR = path.join(WORKSPACE_ROOT, "Fonts");

function resolveLocalFontPath(reqUrl: string): string | null {
  const fileName = path.basename(decodeURIComponent(reqUrl.slice(LOCAL_FONTS_URL_PREFIX.length)));
  if (!/\.(ttf|ttc|otf)$/i.test(fileName)) return null;
  const absPath = path.join(LOCAL_FONTS_DIR, fileName);
  return fs.existsSync(absPath) && fs.statSync(absPath).isFile() ? absPath : null;
}

/**
 * 用户自配模型的开发代理 (见 docs/08 第 8 节)。
 * 密钥只在服务端读取：优先环境变量 DASHSCOPE_API_KEY，其次项目根目录 key.txt (已加入 .gitignore)。
 * 浏览器只能拿到“是否已配置”与模型名，拿不到密钥。只在开发服务器上提供，不进入 build 产物。
 */
const LLM_STATUS_PATH = "/api/llm/status";
const LLM_CHAT_PATH = "/api/llm/chat";
const LLM_VISION_PATH = "/api/llm/vision";
const LLM_IMAGE_PATH = "/api/llm/image";
const LLM_AUDIO_PATH = "/api/llm/audio";
const LLM_KEY_FILE = path.join(WORKSPACE_ROOT, "key.txt");
const LLM_DEFAULT_BASE_URL = "https://dashscope.aliyuncs.com/compatible-mode/v1";
const LLM_DEFAULT_MULTIMODAL_URL =
  "https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation";
const LLM_DEFAULT_MODEL = "qwen-plus";
const LLM_DEFAULT_VISION_MODEL = "qwen3-vl-plus";
const LLM_DEFAULT_IMAGE_MODEL = "qwen-image-2.0";
const LLM_DEFAULT_AUDIO_MODEL = "qwen3.8-omni-flash";
const LLM_MAX_BODY_BYTES = 16 * 1024 * 1024;
const LLM_TIMEOUT_MS = 60_000;
const LLM_IMAGE_TIMEOUT_MS = 120_000;
const HTTP_STATUS_BAD_REQUEST = 400;
const HTTP_STATUS_METHOD_NOT_ALLOWED = 405;
const HTTP_STATUS_PAYLOAD_TOO_LARGE = 413;
const HTTP_STATUS_SERVICE_UNAVAILABLE = 503;
const HTTP_STATUS_GATEWAY_TIMEOUT = 504;
const HTTP_STATUS_BAD_GATEWAY = 502;

function readLlmApiKey(): string | null {
  const fromEnv = process.env.DASHSCOPE_API_KEY?.trim();
  if (fromEnv) return fromEnv;
  if (!fs.existsSync(LLM_KEY_FILE)) return null;
  const firstLine = fs.readFileSync(LLM_KEY_FILE, "utf8").split(/\r?\n/).find((line) => line.trim()) ?? "";
  // 允许 “KEY=sk-...” 形式
  const value = firstLine.trim().replace(/^[A-Za-z_]+\s*=\s*/, "").trim();
  return value || null;
}

interface LlmEndpointSettings {
  baseUrl: string;
  multimodalUrl: string;
  model: string;
  visionModel: string;
  imageModel: string;
  audioModel: string;
}

function llmSettings(): LlmEndpointSettings {
  return {
    baseUrl: (process.env.DASHSCOPE_BASE_URL?.trim() || LLM_DEFAULT_BASE_URL).replace(/\/+$/, ""),
    multimodalUrl: process.env.DASHSCOPE_MULTIMODAL_URL?.trim() || LLM_DEFAULT_MULTIMODAL_URL,
    model: process.env.DASHSCOPE_MODEL?.trim() || LLM_DEFAULT_MODEL,
    visionModel: process.env.DASHSCOPE_VISION_MODEL?.trim() || LLM_DEFAULT_VISION_MODEL,
    imageModel: process.env.DASHSCOPE_IMAGE_MODEL?.trim() || LLM_DEFAULT_IMAGE_MODEL,
    audioModel: process.env.DASHSCOPE_AUDIO_MODEL?.trim() || LLM_DEFAULT_AUDIO_MODEL
  };
}

function sendJson(res: import("node:http").ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(body));
}

function readRequestBody(req: import("node:http").IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > LLM_MAX_BODY_BYTES) {
        reject(Object.assign(new Error("请求体过大"), { status: HTTP_STATUS_PAYLOAD_TOO_LARGE }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

interface ChatRequestBody {
  messages: Array<{ role: string; content: string }>;
  temperature?: number;
}

function parseChatBody(raw: string): ChatRequestBody {
  const parsed = JSON.parse(raw) as Partial<ChatRequestBody>;
  if (!Array.isArray(parsed.messages) || parsed.messages.length === 0) throw new Error("messages 不能为空");
  for (const msg of parsed.messages) {
    if (!msg || !["system", "user", "assistant"].includes(msg.role) || typeof msg.content !== "string") {
      throw new Error("messages 中的 role 或 content 不合法");
    }
  }
  const temperature = typeof parsed.temperature === "number" && parsed.temperature >= 0 && parsed.temperature <= 2 ? parsed.temperature : undefined;
  return { messages: parsed.messages, temperature };
}

async function forwardOpenAiCompatiblePayload(
  url: string,
  payloadObj: Record<string, unknown>,
  apiKey: string,
  modelName: string,
  timeoutMs: number
): Promise<{ status: number; payload: unknown }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(payloadObj),
      signal: controller.signal
    });
    const text = await resp.text();
    let json: unknown = null;
    try {
      json = JSON.parse(text);
    } catch (parseErr: unknown) {
      json = parseErr instanceof Error ? null : null;
    }
    if (!resp.ok) {
      const message = (json as { error?: { message?: string } } | null)?.error?.message ?? `端点返回 ${resp.status}`;
      return { status: resp.status === 401 || resp.status === 403 ? resp.status : HTTP_STATUS_BAD_GATEWAY, payload: { error: { kind: "endpoint", upstreamStatus: resp.status, message } } };
    }
    const content = (json as { choices?: Array<{ message?: { content?: unknown } }> } | null)?.choices?.[0]?.message?.content;
    if (typeof content !== "string") {
      return { status: HTTP_STATUS_BAD_GATEWAY, payload: { error: { kind: "format", message: "响应中没有文本内容" } } };
    }
    return { status: 200, payload: { content, model: modelName } };
  } catch (err) {
    if ((err as Error).name === "AbortError") {
      return { status: HTTP_STATUS_GATEWAY_TIMEOUT, payload: { error: { kind: "timeout", message: "端点超时" } } };
    }
    return { status: HTTP_STATUS_BAD_GATEWAY, payload: { error: { kind: "network", message: (err as Error).message } } };
  } finally {
    clearTimeout(timer);
  }
}

async function forwardChat(body: ChatRequestBody, apiKey: string): Promise<{ status: number; payload: unknown }> {
  const { baseUrl, model } = llmSettings();
  return forwardOpenAiCompatiblePayload(
    `${baseUrl}/chat/completions`,
    { model, messages: body.messages, ...(body.temperature !== undefined ? { temperature: body.temperature } : {}) },
    apiKey,
    model,
    LLM_TIMEOUT_MS
  );
}

async function forwardVision(rawBody: string, apiKey: string): Promise<{ status: number; payload: unknown }> {
  const parsed = JSON.parse(rawBody) as { imageDataUrl?: unknown; prompt?: unknown; systemPrompt?: unknown };
  if (typeof parsed.imageDataUrl !== "string" || !parsed.imageDataUrl.startsWith("data:image/")) {
    return { status: HTTP_STATUS_BAD_REQUEST, payload: { error: { kind: "bad-request", message: "imageDataUrl 不合法" } } };
  }
  if (typeof parsed.prompt !== "string" || !parsed.prompt.trim()) {
    return { status: HTTP_STATUS_BAD_REQUEST, payload: { error: { kind: "bad-request", message: "prompt 不能为空" } } };
  }
  const { baseUrl, visionModel } = llmSettings();
  const messages: Array<Record<string, unknown>> = [];
  if (typeof parsed.systemPrompt === "string" && parsed.systemPrompt.trim()) {
    messages.push({ role: "system", content: parsed.systemPrompt.trim() });
  }
  messages.push({
    role: "user",
    content: [
      { type: "image_url", image_url: { url: parsed.imageDataUrl } },
      { type: "text", text: parsed.prompt.trim() }
    ]
  });
  return forwardOpenAiCompatiblePayload(`${baseUrl}/chat/completions`, { model: visionModel, messages }, apiKey, visionModel, LLM_TIMEOUT_MS);
}

async function fetchImageUrlAsDataUrl(imageUrl: string, signal: AbortSignal): Promise<string> {
  if (imageUrl.startsWith("data:image/")) return imageUrl;
  const imgResp = await fetch(imageUrl, { signal });
  if (!imgResp.ok) {
    throw new Error(`下载生成图片失败（${imgResp.status}）`);
  }
  const mime = imgResp.headers.get("content-type") || "image/png";
  const arrBuf = await imgResp.arrayBuffer();
  return `data:${mime};base64,${Buffer.from(arrBuf).toString("base64")}`;
}

function buildImagePromptParts(rawBody: string): { promptText: string; parts: Array<Record<string, string>> } | null {
  const parsed = JSON.parse(rawBody) as { prompt?: unknown; sourceImageDataUrl?: unknown };
  if (typeof parsed.prompt !== "string" || !parsed.prompt.trim()) {
    return null;
  }
  const parts: Array<Record<string, string>> = [];
  if (typeof parsed.sourceImageDataUrl === "string" && parsed.sourceImageDataUrl.startsWith("data:image/")) {
    parts.push({ image: parsed.sourceImageDataUrl });
  }
  parts.push({ text: parsed.prompt.trim() });
  return { promptText: parsed.prompt.trim(), parts };
}

async function forwardImage(rawBody: string, apiKey: string): Promise<{ status: number; payload: unknown }> {
  const promptSpec = buildImagePromptParts(rawBody);
  if (!promptSpec) {
    return { status: HTTP_STATUS_BAD_REQUEST, payload: { error: { kind: "bad-request", message: "prompt 不能为空" } } };
  }
  const { multimodalUrl, imageModel } = llmSettings();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LLM_IMAGE_TIMEOUT_MS);
  try {
    const resp = await fetch(multimodalUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ model: imageModel, input: { messages: [{ role: "user", content: promptSpec.parts }] } }),
      signal: controller.signal
    });
    const json = (await resp.json().catch(() => null)) as {
      message?: string;
      output?: { choices?: Array<{ message?: { content?: Array<{ image?: string }> } }> };
    } | null;
    if (!resp.ok) {
      return { status: HTTP_STATUS_BAD_GATEWAY, payload: { error: { kind: "endpoint", upstreamStatus: resp.status, message: json?.message ?? `端点返回 ${resp.status}` } } };
    }
    const rawImgUrl = json?.output?.choices?.[0]?.message?.content?.find((part) => typeof part.image === "string")?.image;
    if (!rawImgUrl) {
      return { status: HTTP_STATUS_BAD_GATEWAY, payload: { error: { kind: "format", message: "响应中没有图片结果" } } };
    }
    const imageDataUrl = await fetchImageUrlAsDataUrl(rawImgUrl, controller.signal);
    return { status: 200, payload: { imageDataUrl, model: imageModel } };
  } catch (err) {
    if ((err as Error).name === "AbortError") {
      return { status: HTTP_STATUS_GATEWAY_TIMEOUT, payload: { error: { kind: "timeout", message: "图像端点超时" } } };
    }
    return { status: HTTP_STATUS_BAD_GATEWAY, payload: { error: { kind: "network", message: (err as Error).message } } };
  } finally {
    clearTimeout(timer);
  }
}

async function forwardAudio(rawBody: string, apiKey: string): Promise<{ status: number; payload: unknown }> {
  const parsed = JSON.parse(rawBody) as { audioDataUrl?: unknown; format?: unknown; prompt?: unknown };
  if (typeof parsed.audioDataUrl !== "string" || !parsed.audioDataUrl.startsWith("data:")) {
    return { status: HTTP_STATUS_BAD_REQUEST, payload: { error: { kind: "bad-request", message: "audioDataUrl 不合法" } } };
  }
  const format = typeof parsed.format === "string" && parsed.format.trim() ? parsed.format.trim() : "wav";
  const prompt = typeof parsed.prompt === "string" && parsed.prompt.trim() ? parsed.prompt.trim() : "请转写音频内容并提炼要点";
  const { baseUrl, audioModel } = llmSettings();
  const messages = [
    {
      role: "user",
      content: [
        { type: "input_audio", input_audio: { data: parsed.audioDataUrl, format } },
        { type: "text", text: prompt }
      ]
    }
  ];
  return forwardOpenAiCompatiblePayload(`${baseUrl}/chat/completions`, { model: audioModel, messages }, apiKey, audioModel, LLM_IMAGE_TIMEOUT_MS);
}

function handlePostProxyRoute(
  req: import("node:http").IncomingMessage,
  res: import("node:http").ServerResponse,
  handler: (rawBody: string, apiKey: string) => Promise<{ status: number; payload: unknown }>
): void {
  if (req.method !== "POST") {
    sendJson(res, HTTP_STATUS_METHOD_NOT_ALLOWED, { error: { kind: "bad-request", message: "只接受 POST" } });
    return;
  }
  const apiKey = readLlmApiKey();
  if (!apiKey) {
    sendJson(res, HTTP_STATUS_SERVICE_UNAVAILABLE, { error: { kind: "not-configured", message: "未配置模型密钥（key.txt 或 DASHSCOPE_API_KEY）" } });
    return;
  }
  void (async () => {
    let rawBody: string;
    try {
      rawBody = await readRequestBody(req);
    } catch (err) {
      const status = (err as { status?: number }).status ?? HTTP_STATUS_BAD_REQUEST;
      sendJson(res, status, { error: { kind: "bad-request", message: (err as Error).message } });
      return;
    }
    try {
      const result = await handler(rawBody, apiKey);
      sendJson(res, result.status, result.payload);
    } catch (err) {
      sendJson(res, HTTP_STATUS_BAD_REQUEST, { error: { kind: "bad-request", message: (err as Error).message } });
    }
  })();
}

function tryHandleLlmMiddleware(
  reqUrl: string,
  req: import("node:http").IncomingMessage,
  res: import("node:http").ServerResponse
): boolean {
  if (reqUrl === LLM_STATUS_PATH) {
    const settings = llmSettings();
    sendJson(res, HTTP_STATUS_OK, {
      configured: readLlmApiKey() !== null,
      model: settings.model,
      visionModel: settings.visionModel,
      imageModel: settings.imageModel,
      audioModel: settings.audioModel,
      baseUrl: settings.baseUrl
    });
    return true;
  }
  if (reqUrl === LLM_CHAT_PATH) {
    handlePostProxyRoute(req, res, (raw, key) => forwardChat(parseChatBody(raw), key));
    return true;
  }
  if (reqUrl === LLM_VISION_PATH) { handlePostProxyRoute(req, res, forwardVision); return true; }
  if (reqUrl === LLM_IMAGE_PATH) { handlePostProxyRoute(req, res, forwardImage); return true; }
  if (reqUrl === LLM_AUDIO_PATH) { handlePostProxyRoute(req, res, forwardAudio); return true; }
  return false;
}

function tryHandleLocalAssetMiddleware(
  reqUrl: string,
  res: import("node:http").ServerResponse
): boolean {
  if (reqUrl.startsWith(LOCAL_FONTS_URL_PREFIX)) {
    const fontPath = resolveLocalFontPath(reqUrl);
    res.statusCode = fontPath ? HTTP_STATUS_OK : HTTP_STATUS_NOT_FOUND;
    if (!fontPath) { res.end("Local font not found"); return true; }
    res.setHeader("Content-Type", resolveMimeType(fontPath));
    fs.createReadStream(fontPath).pipe(res);
    return true;
  }
  if (reqUrl === "/shell_bundle.json") {
    const bundlePath = path.join(WORKSPACE_ROOT, "dist", "shell_bundle.json");
    if (fs.existsSync(bundlePath)) {
      res.statusCode = HTTP_STATUS_OK;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      fs.createReadStream(bundlePath).pipe(res);
      return true;
    }
  }
  if (reqUrl.startsWith("/reverse/")) {
    const safeRel = path.normalize(decodeURIComponent(reqUrl)).replace(/^(\.\.(\/|\\|$))+/, "");
    const absPath = path.join(WORKSPACE_ROOT, safeRel);
    if (fs.existsSync(absPath) && fs.statSync(absPath).isFile()) {
      res.statusCode = HTTP_STATUS_OK;
      res.setHeader("Content-Type", resolveMimeType(absPath));
      fs.createReadStream(absPath).pipe(res);
      return true;
    }
    res.statusCode = HTTP_STATUS_NOT_FOUND;
    res.end("Asset not found");
    return true;
  }
  return false;
}

function resolvePureI18nChunkName(normId: string): string | undefined {
  if (!normId.includes("/src/i18n/")) return undefined;
  if (
    normId.endsWith("/src/i18n/core.ts") ||
    normId.endsWith("/shell.json") ||
    normId.endsWith("/docspace.json")
  ) {
    return "i18n-docspace";
  }
  if (normId.endsWith("/ribbon.json")) {
    return "i18n-ribbon";
  }
  return "i18n-office";
}

function resolveDocSpaceChunkName(normId: string): string | undefined {
  if (normId.endsWith("/src/engines/HtmlSanitizer.ts")) return "docspace-foundation";
  if (normId.includes("/src/sdk/")) return "docspace-foundation";
  if (!normId.includes("/src/docspace/")) return undefined;
  const baseName = path.posix.basename(normId);
  if (baseName === "editorMainWiring.ts") return "office-entry-shell";
  if (
    /^(adminSettingsAndDevTools|adminAccountsView|adminTypesAndApi|enterpriseExtViews|backupAndStorageViews|devToolsViews)\.ts$/.test(
      baseName
    )
  ) {
    return "docspace-admin";
  }
  if (
    /^(apiClient|wsClient|uiIcons|floatingProgress|contextMenuEngine|safeBlobDownload|focusTrapHelper|clipboardFallback|sdkUploaderPanel|sidebarNav|dashboardView|editorWatermarkAndGuards|aiChatStreamClient|aiMarkdownRenderer)\.ts$/.test(
      baseName
    )
  ) {
    return "docspace-foundation";
  }
  return "docspace-workspace";
}

function resolveEtOrWppOrPdfChunkName(baseName: string): string | undefined {
  if (/^Pdf/.test(baseName)) return "pdf-engine";
  if (/^Wpp/.test(baseName)) return "wpp-engine";
  if (/^Et/.test(baseName)) return "et-engine";
  return undefined;
}

function resolveEngineChunkName(normId: string): string | undefined {
  if (!normId.includes("/src/engines/")) return undefined;
  const baseName = path.posix.basename(normId);
  if (
    normId.includes("/src/engines/typo/") ||
    /^(FieldNumberFormat|LineNumbering|PageNumberFormat)\.ts$/.test(baseName)
  ) {
    return "typo-layout";
  }
  if (normId.includes("/src/engines/docx/") || baseName === "DocxCodec.ts") return "docx-codec";
  if (baseName === "LegacyOfficeBinaryCodecs.ts") return "legacy-codecs";
  if (normId.includes("/src/engines/et-functions/")) return "et-functions";
  if (/^(XlsxCodec|PptxCodec|ZipArchiveCodec|WoContentRecognizeAndPdfStream)\.ts$/.test(baseName)) {
    return "office-codecs";
  }
  const suiteChunk = resolveEtOrWppOrPdfChunkName(baseName);
  if (suiteChunk) return suiteChunk;
  if (/^(WoWriterCanvas|WriterTypoPageView|DocumentPersistence)\.ts$/.test(baseName)) {
    return "writer-core";
  }
  if (/^(WoAi|AiAssistant|Macro)/.test(baseName)) return "writer-wo-ai";
  if (/(Dialog|Modal|Popup|Gallery|Wizard)/.test(baseName)) return "writer-dialogs";
  if (/^Writer[A-N]/.test(baseName)) return "writer-tools-a";
  return "writer-tools-b";
}

function resolveDeterministicManualChunk(moduleId: string): string | undefined {
  if (moduleId.startsWith("\0")) return undefined;
  const normId = moduleId.replace(/\\/g, "/");
  if (normId.endsWith("/src/bootstrap.ts")) return undefined;
  if (normId.includes("/node_modules/")) return "vendor";
  const i18nChunk = resolvePureI18nChunkName(normId);
  if (i18nChunk) return i18nChunk;
  const docSpaceChunk = resolveDocSpaceChunkName(normId);
  if (docSpaceChunk) return docSpaceChunk;
  const engineChunk = resolveEngineChunkName(normId);
  if (engineChunk) return engineChunk;
  if (normId.endsWith("/src/main.ts")) return "office-entry-shell";
  if (normId.includes("/src/")) return "office-ui-shared";
  return undefined;
}

/**
 * SCC 感知的 manualChunks：
 * 1. 先按文件名规则给每个模块一个“期望分块族”；
 * 2. 在静态导入图上求强连通分量（Tarjan，迭代实现），同一 SCC 的模块强制归入同一分块；
 * 3. 按逆拓扑序把 SCC 装箱到同族分块（带体积预算），保证分块间静态依赖为 DAG，
 *    从根上消除 Circular chunk 与跨分块 TDZ（Cannot access 'xx' before initialization）。
 */
type StaticImportGraph = Map<string, string[]>;

interface TarjanSearchState {
  readonly graph: StaticImportGraph;
  readonly visitIndex: Map<string, number>;
  readonly lowLink: Map<string, number>;
  readonly onStack: Set<string>;
  readonly pendingStack: string[];
  readonly components: string[][];
  nextVisitIndex: number;
}

interface TarjanFrame {
  readonly node: string;
  nextEdgeIndex: number;
}

const UNNAMED_GROUP_PREFIX = "\u0001unnamed:";

function enterTarjanNode(state: TarjanSearchState, node: string, workStack: TarjanFrame[]): void {
  state.visitIndex.set(node, state.nextVisitIndex);
  state.lowLink.set(node, state.nextVisitIndex);
  state.nextVisitIndex += 1;
  state.pendingStack.push(node);
  state.onStack.add(node);
  workStack.push({ node, nextEdgeIndex: 0 });
}

function lowerTarjanLink(state: TarjanSearchState, node: string, candidate: number): void {
  const current = state.lowLink.get(node) ?? candidate;
  state.lowLink.set(node, Math.min(current, candidate));
}

function popTarjanComponent(state: TarjanSearchState, rootNode: string): void {
  const component: string[] = [];
  let poppedNode: string | undefined;
  do {
    poppedNode = state.pendingStack.pop();
    if (poppedNode === undefined) break;
    state.onStack.delete(poppedNode);
    component.push(poppedNode);
  } while (poppedNode !== rootNode);
  state.components.push(component);
}

function finishTarjanFrame(state: TarjanSearchState, frame: TarjanFrame, workStack: TarjanFrame[]): void {
  workStack.pop();
  const parentFrame = workStack[workStack.length - 1];
  const frameLow = state.lowLink.get(frame.node) ?? 0;
  if (parentFrame) lowerTarjanLink(state, parentFrame.node, frameLow);
  if (frameLow === state.visitIndex.get(frame.node)) popTarjanComponent(state, frame.node);
}

function runTarjanFrom(state: TarjanSearchState, rootNode: string): void {
  const workStack: TarjanFrame[] = [];
  enterTarjanNode(state, rootNode, workStack);
  while (workStack.length > 0) {
    const frame = workStack[workStack.length - 1]!;
    const outgoing = state.graph.get(frame.node) ?? [];
    if (frame.nextEdgeIndex >= outgoing.length) {
      finishTarjanFrame(state, frame, workStack);
      continue;
    }
    const targetNode = outgoing[frame.nextEdgeIndex]!;
    frame.nextEdgeIndex += 1;
    if (!state.visitIndex.has(targetNode)) {
      enterTarjanNode(state, targetNode, workStack);
    } else if (state.onStack.has(targetNode)) {
      lowerTarjanLink(state, frame.node, state.visitIndex.get(targetNode) ?? 0);
    }
  }
}

export function computeStronglyConnectedComponents(graph: StaticImportGraph): string[][] {
  const state: TarjanSearchState = {
    graph,
    visitIndex: new Map(),
    lowLink: new Map(),
    onStack: new Set(),
    pendingStack: [],
    components: [],
    nextVisitIndex: 0
  };
  const sortedNodes = [...graph.keys()].sort();
  for (const node of sortedNodes) {
    if (!state.visitIndex.has(node)) runTarjanFrom(state, node);
  }
  return state.components;
}

function resolvePreferredChunkName(moduleId: string): string | undefined {
  if (moduleId.startsWith("\0")) return "vendor";
  return resolveDeterministicManualChunk(moduleId);
}

function collectStaticImportGraph(getModuleInfo: Rollup.GetModuleInfo, moduleIds: readonly string[]): StaticImportGraph {
  const internalIds = new Set(moduleIds.filter((moduleId) => getModuleInfo(moduleId)?.isExternal === false));
  const graph: StaticImportGraph = new Map();
  for (const moduleId of [...internalIds].sort()) {
    const importedIds = getModuleInfo(moduleId)?.importedIds ?? [];
    graph.set(moduleId, importedIds.filter((importedId) => internalIds.has(importedId)));
  }
  return graph;
}

function measureModuleWeight(getModuleInfo: Rollup.GetModuleInfo, moduleId: string): number {
  return getModuleInfo(moduleId)?.code?.length ?? 0;
}

function pickHeaviestGroupName(weightByGroup: Map<string, number>): string | undefined {
  let bestName: string | undefined;
  let bestWeight = -1;
  for (const [groupName, groupWeight] of [...weightByGroup.entries()].sort(([leftName], [rightName]) => leftName.localeCompare(rightName))) {
    if (groupName.startsWith(UNNAMED_GROUP_PREFIX)) continue;
    if (groupWeight > bestWeight) {
      bestName = groupName;
      bestWeight = groupWeight;
    }
  }
  return bestName;
}

interface ComponentNode {
  readonly members: readonly string[];
  readonly family: string;
  readonly weight: number;
}

interface PackedChunkBin {
  readonly chunkName: string;
  readonly orderIndex: number;
  weight: number;
}

interface BinPackingState {
  readonly bins: PackedChunkBin[];
  readonly binsByFamily: Map<string, PackedChunkBin[]>;
  readonly binIndexByModule: Map<string, number>;
  readonly chunkByModule: Map<string, string>;
}

/** 单个分块的打包预算（按转换后未压缩代码长度计；压缩后约为其 0.55~0.75，均衡首屏与缓存命中率）。 */
const CHUNK_PACKING_BUDGET_BYTES = 680 * 1024;

function describeComponentNode(component: readonly string[], getModuleInfo: Rollup.GetModuleInfo): ComponentNode {
  const weightByGroup = new Map<string, number>();
  let totalWeight = 0;
  for (const moduleId of component) {
    const preferred = resolvePreferredChunkName(moduleId) ?? `${UNNAMED_GROUP_PREFIX}${moduleId}`;
    const moduleWeight = measureModuleWeight(getModuleInfo, moduleId);
    weightByGroup.set(preferred, (weightByGroup.get(preferred) ?? 0) + moduleWeight);
    totalWeight += moduleWeight;
  }
  const family = pickHeaviestGroupName(weightByGroup) ?? `${UNNAMED_GROUP_PREFIX}${component[0] ?? ""}`;
  return { members: component, family, weight: totalWeight };
}

function computeMinimumBinIndex(node: ComponentNode, graph: StaticImportGraph, state: BinPackingState): number {
  let minimumIndex = 0;
  for (const moduleId of node.members) {
    for (const importedId of graph.get(moduleId) ?? []) {
      minimumIndex = Math.max(minimumIndex, state.binIndexByModule.get(importedId) ?? 0);
    }
  }
  return minimumIndex;
}

function findFittingFamilyBin(node: ComponentNode, minimumIndex: number, state: BinPackingState): PackedChunkBin | undefined {
  const familyBins = state.binsByFamily.get(node.family) ?? [];
  return familyBins.find(
    (candidateBin) =>
      candidateBin.orderIndex >= minimumIndex && candidateBin.weight + node.weight <= CHUNK_PACKING_BUDGET_BYTES
  );
}

function openFamilyBin(family: string, state: BinPackingState): PackedChunkBin {
  const familyBins = state.binsByFamily.get(family) ?? [];
  const chunkName = familyBins.length === 0 ? family : `${family}-${familyBins.length + 1}`;
  const openedBin: PackedChunkBin = { chunkName, orderIndex: state.bins.length, weight: 0 };
  state.bins.push(openedBin);
  familyBins.push(openedBin);
  state.binsByFamily.set(family, familyBins);
  return openedBin;
}

function placeComponentNode(node: ComponentNode, graph: StaticImportGraph, state: BinPackingState): void {
  if (node.family.startsWith(UNNAMED_GROUP_PREFIX)) {
    for (const moduleId of node.members) state.chunkByModule.set(moduleId, node.family);
    return;
  }
  const minimumIndex = computeMinimumBinIndex(node, graph, state);
  const targetBin = findFittingFamilyBin(node, minimumIndex, state) ?? openFamilyBin(node.family, state);
  targetBin.weight += node.weight;
  for (const moduleId of node.members) {
    state.binIndexByModule.set(moduleId, targetBin.orderIndex);
    state.chunkByModule.set(moduleId, targetBin.chunkName);
  }
}

/**
 * Tarjan 按“依赖在前”的逆拓扑序输出 SCC；按此顺序逐个放入同族分块，
 * 且只允许放入序号 ≥ 其全部依赖所在分块序号的分块，于是分块间静态边只会指向序号不大于自身的分块，
 * 分块依赖图必为 DAG（零 Circular chunk），同时按预算切分保证单块体积受控。
 */
export function planAcyclicManualChunks(
  getModuleInfo: Rollup.GetModuleInfo,
  moduleIds: readonly string[]
): Map<string, string> {
  const graph = collectStaticImportGraph(getModuleInfo, moduleIds);
  const state: BinPackingState = {
    bins: [],
    binsByFamily: new Map(),
    binIndexByModule: new Map(),
    chunkByModule: new Map()
  };
  for (const component of computeStronglyConnectedComponents(graph)) {
    placeComponentNode(describeComponentNode(component, getModuleInfo), graph, state);
  }
  return state.chunkByModule;
}

function createSccAwareManualChunkResolver(): Rollup.GetManualChunk {
  let cachedLookup: Rollup.GetModuleInfo | null = null;
  let cachedPlan = new Map<string, string>();
  return (moduleId, meta) => {
    if (cachedLookup !== meta.getModuleInfo) {
      cachedLookup = meta.getModuleInfo;
      cachedPlan = planAcyclicManualChunks(meta.getModuleInfo, [...meta.getModuleIds()]);
    }
    const plannedName = cachedPlan.get(moduleId);
    if (plannedName === undefined || plannedName.startsWith(UNNAMED_GROUP_PREFIX)) return undefined;
    return plannedName;
  };
}

export function extractReverseSvgRelativePaths(rawText: string): string[] {
  const uniqueRelPaths = new Set<string>();
  const svgRefRegex = /\/reverse\/[A-Za-z0-9_./%+-]+\.svg/gi;
  for (const matchItem of rawText.matchAll(svgRefRegex)) {
    const decodedUrl = decodeURIComponent(matchItem[0]);
    const normalizedRel = path.posix.normalize(decodedUrl).replace(/^\/+/, "");
    if (normalizedRel.startsWith("reverse/") && !normalizedRel.includes("..")) {
      uniqueRelPaths.add(normalizedRel);
    }
  }
  return Array.from(uniqueRelPaths);
}

export function bundleReferencedReverseSvgIcons(workspaceRoot: string, outWebDir: string): number {
  if (!fs.existsSync(outWebDir)) return 0;
  const manifestCandidates = [
    path.join(workspaceRoot, "dist", "shell_bundle.json"),
    path.join(workspaceRoot, "public", "wo_entries_context_menus.json"),
    path.join(workspaceRoot, "public", "wo_omath_gallery.json")
  ];
  const allSvgRelPaths = new Set<string>();
  for (const manifestPath of manifestCandidates) {
    if (!fs.existsSync(manifestPath) || !fs.statSync(manifestPath).isFile()) continue;
    const rawJson = fs.readFileSync(manifestPath, "utf8");
    for (const relSvg of extractReverseSvgRelativePaths(rawJson)) {
      allSvgRelPaths.add(relSvg);
    }
  }
  let copiedCount = 0;
  for (const relSvg of allSvgRelPaths) {
    const srcSvgPath = path.join(workspaceRoot, relSvg);
    if (!fs.existsSync(srcSvgPath) || !fs.statSync(srcSvgPath).isFile()) continue;
    const dstSvgPath = path.join(outWebDir, relSvg);
    fs.mkdirSync(path.dirname(dstSvgPath), { recursive: true });
    fs.copyFileSync(srcSvgPath, dstSvgPath);
    copiedCount += 1;
  }
  return copiedCount;
}

export default defineConfig({
  base: process.env.VITE_BASE_URL || "./",
  publicDir: "public",
  server: {
    proxy: {
      "/api/v1": {
        target: process.env.DOCSPACE_BACKEND_URL || "http://127.0.0.1:8090",
        changeOrigin: true
      },
      "/ws": {
        target: process.env.DOCSPACE_BACKEND_URL || "http://127.0.0.1:8090",
        changeOrigin: false,
        ws: true
      }
    }
  },
  preview: {
    proxy: {
      "/api/v1": {
        target: process.env.DOCSPACE_BACKEND_URL || "http://127.0.0.1:8090",
        changeOrigin: true
      },
      "/ws": {
        target: process.env.DOCSPACE_BACKEND_URL || "http://127.0.0.1:8090",
        changeOrigin: false,
        ws: true
      }
    }
  },
  build: {
    outDir: "dist/web",
    emptyOutDir: true,
    chunkSizeWarningLimit: 800,
    rollupOptions: {
      output: {
        manualChunks: createSccAwareManualChunkResolver()
      }
    }
  },
  plugins: [
    {
      name: "serve-reverse-assets",
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          const reqUrl = req.url?.split("?")[0] ?? "";
          if (tryHandleLlmMiddleware(reqUrl, req, res)) return;
          if (tryHandleLocalAssetMiddleware(reqUrl, res)) return;
          next();
        });
      },
      configurePreviewServer(server) {
        server.middlewares.use((req, res, next) => {
          const reqUrl = req.url?.split("?")[0] ?? "";
          if (tryHandleLlmMiddleware(reqUrl, req, res)) return;
          if (tryHandleLocalAssetMiddleware(reqUrl, res)) return;
          next();
        });
      },
      closeBundle() {
        const outWebDir = path.join(WORKSPACE_ROOT, "dist", "web");
        const srcBundle = path.join(WORKSPACE_ROOT, "dist", "shell_bundle.json");
        const dstBundle = path.join(outWebDir, "shell_bundle.json");
        const hasLocalReverseDir = fs.existsSync(path.join(WORKSPACE_ROOT, "reverse"));
        if (hasLocalReverseDir && !process.env.CI && fs.existsSync(srcBundle) && fs.existsSync(outWebDir)) {
          fs.copyFileSync(srcBundle, dstBundle);
        }
        bundleReferencedReverseSvgIcons(WORKSPACE_ROOT, outWebDir);
      }
    }
  ],
  optimizeDeps: {
    entries: ["index.html"]
  }
});

