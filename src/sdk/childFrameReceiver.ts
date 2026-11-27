import { applyWorkspaceTheme, normalizeThemeMode } from "../docspace/aiAgentAndThemeExt";
import type { DocSpaceApiClient } from "../docspace/apiClient";
import type { BootstrapStatus, EditorOpenConfig, RoomType } from "../docspace/types";
import { SUPPORTED_LOCALES, setLocale, type LocaleCode } from "../i18n";

export interface DocSpaceSdkWindowHooks {
  openFile?: (fileId: string, mode?: string) => Promise<unknown> | unknown;
  setConfig?: (patch: Record<string, unknown>) => Promise<unknown> | unknown;
}

interface WindowWithSdkHooks extends Window {
  __DOCSPACE_SDK_HOST_HOOKS__?: DocSpaceSdkWindowHooks;
}

interface IncomingSdkMessage {
  type?: string;
  frameId?: string;
  reqId?: string;
  method?: string;
  accessToken?: string;
  args?: Record<string, unknown>;
}

const MAX_EARLY_PARENT_MESSAGE_BUFFER = 32;

let activeSelectionProvider: (() => unknown[]) | null = null;
let currentCspAllowedOrigins: string[] = [];
let lastVerifiedParentOrigin = "";
let activeEarlyBufferFlushHook: (() => void) | null = null;

export function registerSdkSelectionProvider(provider: () => unknown[]): void {
  activeSelectionProvider = provider;
}

export function setSdkCspAllowedOrigins(origins: readonly string[] | undefined): void {
  currentCspAllowedOrigins = Array.isArray(origins)
    ? origins.map((item) => item.trim()).filter(Boolean)
    : [];
  if (currentCspAllowedOrigins.length > 0) {
    activeEarlyBufferFlushHook?.();
  }
}

function parseValidHttpOrigin(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed === "null") return "";
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.origin;
    }
  } catch (parseErr: unknown) {
    if (parseErr instanceof Error && parseErr.message.length < 0) return "";
  }
  return "";
}

function matchesWildcardSubdomainOrigin(candidateOrigin: string, rawPattern: string): boolean {
  const wildcardMatch = rawPattern.match(/^(?:(https?:)\/\/)?\*\.([^/:]+)(?::(\d+))?$/i);
  if (!wildcardMatch) return false;
  try {
    const parsed = new URL(candidateOrigin);
    const reqProto = wildcardMatch[1]?.toLowerCase() ?? "";
    const baseDomain = (wildcardMatch[2] ?? "").toLowerCase();
    const reqPort = wildcardMatch[3] ?? "";
    if (!baseDomain) return false;
    if (reqProto && parsed.protocol.toLowerCase() !== reqProto) return false;
    if (reqPort && parsed.port !== reqPort) return false;
    if (!reqPort && parsed.port) return false;
    const hostLower = parsed.hostname.toLowerCase();
    return hostLower.length > baseDomain.length + 1 && hostLower.endsWith(`.${baseDomain}`);
  } catch (urlErr: unknown) {
    return urlErr instanceof Error ? false : false;
  }
}

function isHttpOriginBlockedOnHttpsHost(cleanOrigin: string, trimmedPattern: string): boolean {
  if (typeof window === "undefined" || window.location?.protocol !== "https:") return false;
  if (!cleanOrigin.toLowerCase().startsWith("http://")) return false;
  return !/^http:\/\//i.test(trimmedPattern);
}

function matchesSingleCspPattern(cleanOrigin: string, rawPattern: string): boolean {
  const trimmed = rawPattern.trim();
  if (!trimmed) return false;
  if (isHttpOriginBlockedOnHttpsHost(cleanOrigin, trimmed)) return false;
  if (trimmed === "*") return true;
  if (trimmed.includes("*.")) {
    return matchesWildcardSubdomainOrigin(cleanOrigin, trimmed);
  }
  const exactOrigin = parseValidHttpOrigin(trimmed);
  if (exactOrigin) return cleanOrigin === exactOrigin;
  try {
    return new URL(cleanOrigin).host.toLowerCase() === trimmed.toLowerCase();
  } catch (hostErr: unknown) {
    return hostErr instanceof Error ? false : false;
  }
}

export function isOriginInCspAllowlist(
  candidateOrigin: string,
  allowedPatterns: readonly string[] = currentCspAllowedOrigins
): boolean {
  const cleanOrigin = candidateOrigin !== "null" ? parseValidHttpOrigin(candidateOrigin) : "";
  if (!cleanOrigin) return false;
  const selfOrigin = typeof window !== "undefined" ? parseValidHttpOrigin(window.location.origin) : "";
  if (selfOrigin && cleanOrigin === selfOrigin) return true;
  for (const pattern of allowedPatterns) {
    if (matchesSingleCspPattern(cleanOrigin, pattern)) return true;
  }
  return false;
}

export function resolveTrustedParentOrigin(eventOrigin = ""): string {
  if (typeof window === "undefined") return "";
  const selfOrigin = parseValidHttpOrigin(window.location.origin);
  const verifiedEvent = eventOrigin !== "null" ? parseValidHttpOrigin(eventOrigin) : "";
  const searchParams = new URLSearchParams(window.location.search);
  const explicitParent = parseValidHttpOrigin(searchParams.get("parentOrigin") ?? "");
  if (explicitParent) {
    if (verifiedEvent && verifiedEvent !== explicitParent && verifiedEvent !== selfOrigin) return "";
    return isOriginInCspAllowlist(explicitParent) ? explicitParent : "";
  }
  const referrerOrigin = typeof document !== "undefined" ? parseValidHttpOrigin(document.referrer || "") : "";
  if (referrerOrigin) {
    if (verifiedEvent && verifiedEvent !== referrerOrigin && verifiedEvent !== selfOrigin) return "";
    return isOriginInCspAllowlist(referrerOrigin) ? referrerOrigin : "";
  }
  if (verifiedEvent) {
    return isOriginInCspAllowlist(verifiedEvent) ? verifiedEvent : "";
  }
  if (lastVerifiedParentOrigin && isOriginInCspAllowlist(lastVerifiedParentOrigin)) {
    return lastVerifiedParentOrigin;
  }
  return selfOrigin;
}

export function isAllowedMessageOrigin(incomingOrigin: string): boolean {
  if (typeof window === "undefined") return false;
  const cleanIncoming = incomingOrigin !== "null" ? parseValidHttpOrigin(incomingOrigin) : "";
  if (!cleanIncoming) return false;
  const selfOrigin = parseValidHttpOrigin(window.location.origin);
  if (selfOrigin && cleanIncoming === selfOrigin) return true;

  const searchParams = new URLSearchParams(window.location.search);
  const pinnedOrigin = parseValidHttpOrigin(searchParams.get("parentOrigin") ?? "");
  if (pinnedOrigin && cleanIncoming !== pinnedOrigin) return false;
  const referrerOrigin = typeof document !== "undefined" ? parseValidHttpOrigin(document.referrer || "") : "";
  if (!pinnedOrigin && referrerOrigin && cleanIncoming !== referrerOrigin) return false;
  return isOriginInCspAllowlist(cleanIncoming);
}

function postStrictMessageToWindow(targetWin: Window | null | undefined, payload: unknown, targetOrigin: string): boolean {
  const safeOrigin = parseValidHttpOrigin(targetOrigin);
  if (!targetWin || !safeOrigin || safeOrigin === "*") return false;
  targetWin.postMessage(payload, safeOrigin);
  return true;
}

export function emitSdkSelectionToParent(frameId: string, items: unknown[]): void {
  if (typeof window === "undefined" || !window.parent || window.parent === window) return;
  const targetOrigin = resolveTrustedParentOrigin();
  if (!targetOrigin) return;
  postStrictMessageToWindow(window.parent, { type: "docspace:selection", frameId, items }, targetOrigin);
}

interface ChildReceiverRuntimeState {
  isDisposed: boolean;
  isAwaitingBootstrap: boolean;
  earlyQueue: MessageEvent[];
}

function canBufferEarlyParentCandidate(ev: MessageEvent, frameId: string): boolean {
  if (!isTrustedIncomingMessageSource(ev)) return false;
  if (!ev.data || typeof ev.data !== "object") return false;
  const msg = ev.data as IncomingSdkMessage;
  if (msg.type !== "docspace:oauth-token" && msg.type !== "docspace:rpc") return false;
  if (msg.frameId && frameId && msg.frameId !== frameId) return false;
  const cleanOrigin = ev.origin !== "null" ? parseValidHttpOrigin(ev.origin) : "";
  if (!cleanOrigin) return false;
  const searchParams = new URLSearchParams(window.location.search);
  const pinnedOrigin = parseValidHttpOrigin(searchParams.get("parentOrigin") ?? "");
  if (pinnedOrigin && cleanOrigin !== pinnedOrigin) return false;
  const referrerOrigin = typeof document !== "undefined" ? parseValidHttpOrigin(document.referrer || "") : "";
  if (!pinnedOrigin && referrerOrigin && cleanOrigin !== referrerOrigin) return false;
  return true;
}

function flushBufferedEarlyMessages(state: ChildReceiverRuntimeState, api: DocSpaceApiClient, frameId: string): void {
  if (state.isDisposed || state.earlyQueue.length === 0) return;
  const queued = state.earlyQueue.splice(0, state.earlyQueue.length);
  for (const bufferedEv of queued) {
    processIncomingParentMessage(bufferedEv, api, frameId);
  }
}

export function installSdkChildFrameReceiver(
  api: DocSpaceApiClient,
  frameId: string,
  initialAllowedOrigins?: readonly string[]
): () => void {
  if (typeof window === "undefined") return () => undefined;
  lastVerifiedParentOrigin = "";
  const state: ChildReceiverRuntimeState = {
    isDisposed: false,
    isAwaitingBootstrap: initialAllowedOrigins === undefined,
    earlyQueue: []
  };
  if (initialAllowedOrigins !== undefined) {
    setSdkCspAllowedOrigins(initialAllowedOrigins);
  }
  const flushHook = (): void => {
    state.isAwaitingBootstrap = false;
    flushBufferedEarlyMessages(state, api, frameId);
  };
  activeEarlyBufferFlushHook = flushHook;
  const onMessage = (ev: MessageEvent): void => {
    if (isAllowedMessageOrigin(ev.origin)) {
      processIncomingParentMessage(ev, api, frameId);
      return;
    }
    if (state.isAwaitingBootstrap && canBufferEarlyParentCandidate(ev, frameId)) {
      if (state.earlyQueue.length < MAX_EARLY_PARENT_MESSAGE_BUFFER) {
        state.earlyQueue.push(ev);
      }
    }
  };
  window.addEventListener("message", onMessage);
  emitReadyWithLazyBootstrapAllowlist(api, frameId, state);
  return () => {
    state.isDisposed = true;
    state.isAwaitingBootstrap = false;
    state.earlyQueue.length = 0;
    if (activeEarlyBufferFlushHook === flushHook) activeEarlyBufferFlushHook = null;
    activeSelectionProvider = null;
    lastVerifiedParentOrigin = "";
    window.removeEventListener("message", onMessage);
  };
}

function emitReadyWithLazyBootstrapAllowlist(
  api: DocSpaceApiClient,
  frameId: string,
  state: ChildReceiverRuntimeState
): void {
  if (typeof window === "undefined" || !window.parent || window.parent === window) {
    state.isAwaitingBootstrap = false;
    return;
  }
  const immediateOrigin = resolveTrustedParentOrigin();
  if (immediateOrigin) {
    state.isAwaitingBootstrap = false;
    flushBufferedEarlyMessages(state, api, frameId);
    postStrictMessageToWindow(window.parent, { type: "docspace:ready", frameId }, immediateOrigin);
    return;
  }
  void api
    .request<BootstrapStatus>("GET", "/api/v1/portal/bootstrap", undefined, true)
    .then((bootstrap) => {
      if (state.isDisposed) return;
      state.isAwaitingBootstrap = false;
      if (Array.isArray(bootstrap?.cspAllowedOrigins)) {
        setSdkCspAllowedOrigins(bootstrap.cspAllowedOrigins);
      }
      flushBufferedEarlyMessages(state, api, frameId);
      const hydratedOrigin = resolveTrustedParentOrigin();
      if (hydratedOrigin && window.parent && window.parent !== window) {
        postStrictMessageToWindow(window.parent, { type: "docspace:ready", frameId }, hydratedOrigin);
      }
    })
    .catch((bootErr: unknown) => {
      state.isAwaitingBootstrap = false;
      state.earlyQueue.length = 0;
      if (bootErr instanceof Error && bootErr.message.length < 0) return;
    });
}

function isTrustedIncomingMessageSource(ev: MessageEvent): boolean {
  if (typeof window === "undefined") return false;
  if (window.parent && window.parent !== window) {
    return !ev.source || ev.source === window.parent;
  }
  return !ev.source || ev.source === window;
}

function resolveCurrentSdkModeFromUrl(): string {
  if (typeof window === "undefined") return "";
  return (new URLSearchParams(window.location.search).get("sdkMode") ?? "").trim().toLowerCase();
}

const ALL_MANAGER_RPC_METHODS: ReadonlySet<string> = new Set([
  "getUserInfo",
  "getRooms",
  "getFolderInfo",
  "getFiles",
  "getSelection",
  "createFolder",
  "createFile",
  "createRoom",
  "openFile",
  "setConfig",
  "uploadArrayBuffer"
]);

export const SDK_MODE_ALLOWED_RPC_MAP: Readonly<Record<string, ReadonlySet<string>>> = {
  manager: ALL_MANAGER_RPC_METHODS,
  "room-selector": new Set(["getUserInfo", "getRooms", "getFolderInfo", "getSelection", "setConfig"]),
  "file-selector": new Set(["getUserInfo", "getRooms", "getFolderInfo", "getFiles", "getSelection", "setConfig"]),
  "public-room": new Set(["getUserInfo", "getFolderInfo", "getFiles", "getSelection", "openFile", "setConfig"]),
  editor: new Set(["getUserInfo", "getFolderInfo", "openFile", "setConfig"]),
  viewer: new Set(["getUserInfo", "openFile", "setConfig"]),
  uploader: new Set(["uploadArrayBuffer", "createFolder", "getFolderInfo", "setConfig"]),
  forms: new Set(["getUserInfo", "getSelection", "openFile", "setConfig"]),
  personal: new Set([
    "getUserInfo",
    "getFolderInfo",
    "getFiles",
    "getSelection",
    "createFolder",
    "createFile",
    "openFile",
    "setConfig",
    "uploadArrayBuffer"
  ]),
  system: new Set(["getUserInfo", "setConfig"])
};

export function isSdkRpcMethodAllowedForMode(sdkMode: string, method: string): boolean {
  const normalizedMode = sdkMode.trim().toLowerCase();
  if (!normalizedMode) return true;
  const allowSet = SDK_MODE_ALLOWED_RPC_MAP[normalizedMode];
  return allowSet ? allowSet.has(method) : false;
}

function processIncomingParentMessage(ev: MessageEvent, api: DocSpaceApiClient, frameId: string): void {
  if (!isTrustedIncomingMessageSource(ev)) return;
  if (!isAllowedMessageOrigin(ev.origin)) return;
  if (!ev.data || typeof ev.data !== "object") return;
  const msg = ev.data as IncomingSdkMessage;
  if (msg.frameId && frameId && msg.frameId !== frameId) return;

  const cleanEvOrigin = parseValidHttpOrigin(ev.origin);
  if (cleanEvOrigin) lastVerifiedParentOrigin = cleanEvOrigin;

  if (msg.type === "docspace:oauth-token" && typeof msg.accessToken === "string") {
    const cleanToken = msg.accessToken.trim();
    api.setAccessToken(cleanToken);
    if (cleanToken) {
      window.dispatchEvent(new CustomEvent("docspace:sdk-oauth-token", { detail: { token: cleanToken } }));
    } else {
      window.dispatchEvent(new CustomEvent("docspace:sdk-oauth-clear"));
    }
    return;
  }
  if (msg.type === "docspace:rpc" && msg.reqId && msg.method) {
    handleIncomingRpcMessage(ev, api, frameId, msg.reqId, msg.method, msg.args ?? {});
  }
}

interface ErrorWithStatusAndCode {
  message?: string;
  statusCode?: number;
  errorCode?: string;
}

function handleIncomingRpcMessage(
  ev: MessageEvent,
  api: DocSpaceApiClient,
  frameId: string,
  reqId: string,
  method: string,
  args: Record<string, unknown>
): void {
  void dispatchSdkRpcMethod(api, method, args)
    .then((result) => replyToParent(ev, frameId, reqId, result, ""))
    .catch((err: unknown) => {
      const errMsg = err instanceof Error ? err.message : "RPC execution error";
      const typedErr = (err && typeof err === "object" ? err : {}) as ErrorWithStatusAndCode;
      replyToParent(ev, frameId, reqId, null, errMsg, typedErr.statusCode, typedErr.errorCode);
    });
}

const SDK_LOCKED_SUBTREE_MODES: ReadonlySet<string> = new Set([
  "public-room",
  "uploader",
  "file-selector",
  "personal"
]);

export function resolveLockedSdkRootFolderId(sdkMode = resolveCurrentSdkModeFromUrl()): string {
  if (typeof window === "undefined") return "";
  const normalizedMode = sdkMode.trim().toLowerCase();
  if (!SDK_LOCKED_SUBTREE_MODES.has(normalizedMode)) return "";
  const params = new URLSearchParams(window.location.search);
  return (params.get("rootFolderId") || params.get("folderId") || "").trim();
}

async function verifyTargetFolderInLockedSubtree(
  api: DocSpaceApiClient,
  targetFolderId: string,
  lockedRootId: string
): Promise<unknown> {
  const cleanTarget = targetFolderId.trim();
  if (!cleanTarget) {
    throw new Error(`Target folderId is required under locked SDK root "${lockedRootId}"`);
  }
  if (cleanTarget === lockedRootId) return null;
  if (typeof api.listFolder !== "function") {
    throw new Error(`Target folderId "${cleanTarget}" is outside locked SDK root "${lockedRootId}"`);
  }
  const listing = await api.listFolder(cleanTarget);
  const cur = listing?.currentFolder;
  const inSubtree =
    cur?.id === lockedRootId ||
    cur?.parentId === lockedRootId ||
    cur?.rootRoomId === lockedRootId ||
    (Array.isArray(listing?.breadcrumbs) && listing.breadcrumbs.some((crumb) => crumb.id === lockedRootId));
  if (!inSubtree) {
    throw new Error(`Target folderId "${cleanTarget}" is outside locked SDK root "${lockedRootId}"`);
  }
  return listing;
}

async function executeListingRpcForMode(
  api: DocSpaceApiClient,
  sdkMode: string,
  args: Record<string, unknown>
): Promise<unknown> {
  const cleanFolderId = typeof args.folderId === "string" ? args.folderId.trim() : "";
  if (!cleanFolderId && (sdkMode === "public-room" || sdkMode === "room-selector")) {
    throw new Error(`folderId is required in ${sdkMode} SDK mode`);
  }
  const lockedRootId = resolveLockedSdkRootFolderId(sdkMode);
  if (lockedRootId) {
    const effectiveFolderId = cleanFolderId || lockedRootId;
    const verifiedListing = await verifyTargetFolderInLockedSubtree(api, effectiveFolderId, lockedRootId);
    return verifiedListing ?? api.listFolder(effectiveFolderId);
  }
  if (!cleanFolderId && sdkMode === "uploader") {
    throw new Error("folderId is required in uploader SDK mode");
  }
  return cleanFolderId ? api.listFolder(cleanFolderId) : api.querySection("@my");
}

async function executeSdkCreateFolderRpc(
  api: DocSpaceApiClient,
  sdkMode: string,
  args: Record<string, unknown>
): Promise<unknown> {
  const parentId = String(args.parentId ?? "").trim();
  const lockedRootId = resolveLockedSdkRootFolderId(sdkMode);
  if (lockedRootId) {
    await verifyTargetFolderInLockedSubtree(api, parentId, lockedRootId);
  }
  return api.createSubfolder(parentId, String(args.title ?? "New Folder"));
}

async function executeSdkCreateFileRpc(
  api: DocSpaceApiClient,
  sdkMode: string,
  args: Record<string, unknown>
): Promise<unknown> {
  const folderId = String(args.folderId ?? "").trim();
  const lockedRootId = resolveLockedSdkRootFolderId(sdkMode);
  if (lockedRootId) {
    await verifyTargetFolderInLockedSubtree(api, folderId, lockedRootId);
  }
  return api.createBlankDocument(folderId, String(args.fileName ?? "Untitled.docx"));
}

async function dispatchSdkRpcMethod(
  api: DocSpaceApiClient,
  method: string,
  args: Record<string, unknown>
): Promise<unknown> {
  const sdkMode = resolveCurrentSdkModeFromUrl();
  if (!isSdkRpcMethodAllowedForMode(sdkMode, method)) {
    throw new Error(`SDK RPC method "${method}" is forbidden in "${sdkMode}" mode`);
  }
  switch (method) {
    case "getUserInfo":
      return api.request("GET", "/api/v1/auth/me");
    case "getRooms":
      return api.querySection("rooms");
    case "getFiles":
    case "getFolderInfo":
      return executeListingRpcForMode(api, sdkMode, args);
    case "getSelection":
      return activeSelectionProvider ? activeSelectionProvider() : [];
    case "createFolder":
      return executeSdkCreateFolderRpc(api, sdkMode, args);
    case "createFile":
      return executeSdkCreateFileRpc(api, sdkMode, args);
    case "createRoom":
      return api.createRoom(String(args.title ?? "SDK Room"), (args.roomType as RoomType) || "editing_room");
    case "openFile":
      return executeSdkOpenFileRpc(api, args, sdkMode);
    case "setConfig":
      return executeSdkSetConfigRpc(api, args, sdkMode);
    case "uploadArrayBuffer":
      return uploadTransferredBuffer(
        api,
        sdkMode,
        String(args.folderId ?? ""),
        String(args.fileName ?? "Upload.bin"),
        args.buffer
      );
    default:
      throw new Error(`Unsupported SDK RPC method: ${method}`);
  }
}

export const SDK_FORBID_FOLDER_SWITCH_MODES: ReadonlySet<string> = new Set([
  "room-selector",
  "system",
  "viewer",
  "forms"
]);

export function applySdkModeSessionConstraints<TConfig extends Partial<EditorOpenConfig>>(
  sessionConfig: TConfig,
  sdkMode: string,
  rawModeHint = ""
): TConfig {
  if (!sessionConfig || typeof sessionConfig !== "object") return sessionConfig;
  const normalizedSdk = sdkMode.trim().toLowerCase();
  const cleanHint = rawModeHint.trim().toLowerCase();
  const forceReadOnly =
    normalizedSdk === "viewer" ||
    normalizedSdk === "public-room" ||
    cleanHint === "view" ||
    cleanHint === "viewer";
  if (forceReadOnly) {
    sessionConfig.mode = "view";
    if (sessionConfig.permissions) {
      sessionConfig.permissions = { ...sessionConfig.permissions, edit: false };
    }
    return sessionConfig;
  }
  if (normalizedSdk === "forms") {
    sessionConfig.mode = "edit";
    if (sessionConfig.permissions) {
      sessionConfig.permissions = {
        ...sessionConfig.permissions,
        edit: false,
        fillForms: true,
        review: false
      };
    }
  }
  return sessionConfig;
}

async function executeSdkOpenFileRpc(
  api: DocSpaceApiClient,
  args: Record<string, unknown>,
  sdkMode: string
): Promise<unknown> {
  const cleanFileId = String(args.fileId ?? "").trim();
  if (!cleanFileId) {
    throw new Error("openFile requires a non-empty fileId");
  }
  const rawMode = typeof args.mode === "string" ? args.mode.trim().toLowerCase() : "";
  const forceReadOnly =
    sdkMode === "viewer" ||
    sdkMode === "public-room" ||
    rawMode === "view" ||
    rawMode === "viewer";
  const effectiveModeHint = forceReadOnly
    ? "view"
    : sdkMode === "forms"
      ? "forms"
      : (typeof args.mode === "string" ? args.mode : undefined);
  const hooks = typeof window !== "undefined" ? (window as WindowWithSdkHooks).__DOCSPACE_SDK_HOST_HOOKS__ : undefined;
  let sessionConfig: EditorOpenConfig | null = null;
  if (hooks?.openFile) {
    const hookResult = await hooks.openFile(cleanFileId, effectiveModeHint);
    if (hookResult && typeof hookResult === "object") {
      sessionConfig = hookResult as EditorOpenConfig;
    }
  }
  if (!sessionConfig) {
    sessionConfig = await api.openEditorSession(cleanFileId);
  }
  const constrained = applySdkModeSessionConstraints(sessionConfig, sdkMode, rawMode);
  if (typeof window !== "undefined") {
    window.dispatchEvent(
      new CustomEvent("docspace:sdk-open-file", {
        detail: { fileId: cleanFileId, mode: effectiveModeHint, sessionConfig: constrained }
      })
    );
  }
  return constrained;
}

async function executeSdkSetConfigRpc(
  api: DocSpaceApiClient,
  args: Record<string, unknown>,
  sdkMode = ""
): Promise<unknown> {
  const rawPatch = args.patch && typeof args.patch === "object" ? (args.patch as Record<string, unknown>) : args;
  const normalizedMode = sdkMode.trim().toLowerCase();
  if (typeof rawPatch.folderId === "string") {
    if (SDK_FORBID_FOLDER_SWITCH_MODES.has(normalizedMode)) {
      throw new Error(`Switching folderId via setConfig is forbidden in "${normalizedMode}" SDK mode`);
    }
    const cleanTargetId = rawPatch.folderId.trim();
    if ((normalizedMode === "public-room" || normalizedMode === "uploader") && !cleanTargetId) {
      throw new Error(`Clearing folderId to top-level section is forbidden in ${normalizedMode} SDK mode`);
    }
    const lockedRootId = resolveLockedSdkRootFolderId(normalizedMode);
    if (lockedRootId) {
      await verifyTargetFolderInLockedSubtree(api, cleanTargetId, lockedRootId);
    }
  }
  let appliedLocale = "";
  let appliedTheme = "";

  if (typeof rawPatch.locale === "string") {
    const matched = SUPPORTED_LOCALES.find((item) => item.code === rawPatch.locale);
    if (matched) {
      setLocale(matched.code as LocaleCode);
      appliedLocale = matched.code;
    }
  }
  const normalizedTheme = normalizeThemeMode(
    typeof rawPatch.theme === "string" ? rawPatch.theme : rawPatch.themeMode
  );
  if (normalizedTheme) {
    applyWorkspaceTheme(normalizedTheme, { lockForSession: true });
    appliedTheme = normalizedTheme;
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("docspace:sdk-set-config", { detail: { patch: rawPatch } }));
    const hooks = (window as WindowWithSdkHooks).__DOCSPACE_SDK_HOST_HOOKS__;
    if (hooks?.setConfig) {
      await hooks.setConfig(rawPatch);
    }
  }
  return { updated: true, appliedLocale, appliedTheme };
}

function normalizeTransferredArrayBuffer(rawBuffer: unknown): ArrayBuffer {
  if (rawBuffer instanceof ArrayBuffer) {
    return rawBuffer;
  }
  if (ArrayBuffer.isView(rawBuffer)) {
    const viewBytes = new Uint8Array(rawBuffer.buffer, rawBuffer.byteOffset, rawBuffer.byteLength);
    const copiedBytes = new Uint8Array(viewBytes.byteLength);
    copiedBytes.set(viewBytes);
    return copiedBytes.buffer;
  }
  throw new Error("uploadArrayBuffer requires a valid ArrayBuffer or ArrayBufferView");
}

async function uploadTransferredBuffer(
  api: DocSpaceApiClient,
  sdkMode: string,
  folderId: string,
  fileName: string,
  rawBuffer: unknown
): Promise<unknown> {
  const cleanFolderId = folderId.trim();
  if (!cleanFolderId) {
    throw new Error("uploadArrayBuffer requires a non-empty folderId");
  }
  const safeBuffer = normalizeTransferredArrayBuffer(rawBuffer);
  const lockedRootId = resolveLockedSdkRootFolderId(sdkMode);
  if (lockedRootId) {
    await verifyTargetFolderInLockedSubtree(api, cleanFolderId, lockedRootId);
  }
  const virtualFile = {
    name: fileName.trim() || "Upload.bin",
    size: safeBuffer.byteLength,
    arrayBuffer: async (): Promise<ArrayBuffer> => safeBuffer
  };
  return api.uploadFileInChunks(cleanFolderId, virtualFile, "duplicate", () => undefined);
}

function replyToParent(
  ev: MessageEvent,
  frameId: string,
  reqId: string,
  result: unknown,
  errorText: string,
  statusCode?: number,
  errorCode?: string
): void {
  const targetWin = (ev.source as Window | null) ?? window.parent;
  const origin = resolveTrustedParentOrigin(ev.origin);
  if (!origin) return;
  postStrictMessageToWindow(
    targetWin,
    {
      type: "docspace:rpc-result",
      frameId,
      reqId,
      result,
      ...(errorText ? { error: errorText } : {}),
      ...(typeof statusCode === "number" && statusCode > 0 ? { statusCode } : {}),
      ...(typeof errorCode === "string" && errorCode ? { errorCode } : {})
    },
    origin
  );
}
