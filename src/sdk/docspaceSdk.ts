export type DocSpaceEmbedMode =
  | "manager"
  | "room-selector"
  | "file-selector"
  | "public-room"
  | "editor"
  | "viewer"
  | "uploader"
  | "forms"
  | "personal"
  | "system";

export const ALL_TEN_SDK_MODES: readonly DocSpaceEmbedMode[] = [
  "manager",
  "room-selector",
  "file-selector",
  "public-room",
  "editor",
  "viewer",
  "uploader",
  "forms",
  "personal",
  "system"
];

export const OAUTH_TOKEN_REFRESH_LEAD_SEC = 60;
export const SDK_RPC_DEFAULT_TIMEOUT_MS = 30_000;
export const SDK_RPC_UPLOAD_TIMEOUT_MS = 120_000;

export interface DocSpaceEmbedConfig {
  frameId: string;
  src: string;
  mode?: DocSpaceEmbedMode;
  id?: string;
  folderId?: string;
  theme?: "light" | "dark" | "high-contrast" | "system" | string;
  viewMode?: "list" | "grid" | string;
  requestToken?: string;
  accessToken?: string;
  tokenExpiresInSec?: number;
  rpcTimeoutMs?: number;
  uploadTimeoutMs?: number;
  locale?: string;
  width?: string;
  height?: string;
  parentOrigin?: string;
  checkCsp?: boolean;
  onTokenRefreshRequired?: () => Promise<{ accessToken: string; expiresInSec: number }> | void;
  onPreflightWarning?: (err: unknown) => void;
  onReady?: () => void;
  onSelect?: (items: unknown[]) => void;
  onError?: (err: Error) => void;
}

const SAFE_SET_CONFIG_KEYS = ["locale", "theme", "folderId", "viewMode"] as const;
type SafeSetConfigKey = (typeof SAFE_SET_CONFIG_KEYS)[number];

export function sanitizeSdkConfigPatch(
  rawPatch: Partial<DocSpaceEmbedConfig> | Record<string, unknown>
): Partial<Pick<DocSpaceEmbedConfig, SafeSetConfigKey>> {
  const safePatch: Partial<Pick<DocSpaceEmbedConfig, SafeSetConfigKey>> = {};
  if (!rawPatch || typeof rawPatch !== "object") return safePatch;
  const record = rawPatch as Record<string, unknown>;
  for (const key of SAFE_SET_CONFIG_KEYS) {
    const val = record[key];
    if (typeof val === "string") {
      safePatch[key] = val;
    }
  }
  return safePatch;
}

interface RpcPendingRequest {
  resolve: (val: unknown) => void;
  reject: (err: Error) => void;
  timerId: ReturnType<typeof setTimeout>;
}

interface StructuredSdkRpcError extends Error {
  statusCode?: number;
  errorCode?: string;
}

const activeSlotInstances = new WeakMap<HTMLElement, DocSpaceSdkFrameInstance>();

function buildStructuredRpcError(message: string, statusCode?: number, errorCode?: string): StructuredSdkRpcError {
  const errObj: StructuredSdkRpcError = new Error(message);
  if (typeof statusCode === "number" && statusCode > 0) errObj.statusCode = statusCode;
  if (typeof errorCode === "string" && errorCode) errObj.errorCode = errorCode;
  return errObj;
}

export class DocSpaceSdkFrameInstance {
  private iframeEl: HTMLIFrameElement | null = null;
  private readonly targetOrigin: string;
  private rpcSeq = 0;
  private readonly pendingMap = new Map<string, RpcPendingRequest>();
  private refreshTimerId: number | null = null;
  private isDestroyed = false;
  private readonly msgListener: (ev: MessageEvent) => void;

  constructor(private config: DocSpaceEmbedConfig) {
    this.targetOrigin = new URL(config.src, typeof window !== "undefined" ? window.location.origin : "http://localhost").origin;
    this.msgListener = (ev: MessageEvent): void => this.handleIncomingMessage(ev);
  }

  private resolveHostSlotElement(): HTMLElement | null {
    if (typeof document === "undefined") return null;
    return document.getElementById(this.config.frameId);
  }

  private claimSlotBeforePreflight(): HTMLElement | null {
    const slot = this.resolveHostSlotElement();
    if (!slot) return null;
    const prevInstance = activeSlotInstances.get(slot);
    if (prevInstance && prevInstance !== this) {
      prevInstance.destroyFrame();
    }
    activeSlotInstances.set(slot, this);
    return slot;
  }

  async mount(): Promise<this> {
    if (this.isDestroyed) return this;
    const claimedSlot = this.claimSlotBeforePreflight();
    try {
      await this.verifyCspAllowed();
    } catch (preflightErr: unknown) {
      if (claimedSlot && activeSlotInstances.get(claimedSlot) === this) {
        activeSlotInstances.delete(claimedSlot);
      }
      throw preflightErr;
    }
    const currentSlot = this.resolveHostSlotElement();
    if (this.isDestroyed || (currentSlot !== null && activeSlotInstances.has(currentSlot) && activeSlotInstances.get(currentSlot) !== this)) {
      this.destroyFrame();
      return this;
    }
    this.createAndAttachIframe();
    if (typeof window !== "undefined") {
      window.addEventListener("message", this.msgListener);
    }
    if (this.config.accessToken) {
      this.setAccessToken(this.config.accessToken, this.config.tokenExpiresInSec ?? 3600);
    }
    return this;
  }

  private async verifyCspAllowed(): Promise<void> {
    const cleanSrc = this.config.src.trim();
    const isLoopbackHttp = /^http:\/\/(?:localhost|127\.0\.0\.1)(?::|\/|$)/i.test(cleanSrc);
    if (typeof window !== "undefined" && window.location?.protocol === "https:" && /^http:\/\//i.test(cleanSrc) && !isLoopbackHttp) {
      const downgradeErr = new Error(`Blocked insecure plain-HTTP SDK embed src on HTTPS host: ${this.config.src}`);
      this.config.onError?.(downgradeErr);
      throw downgradeErr;
    }
    if (this.config.checkCsp === false || typeof fetch === "undefined" || typeof window === "undefined") return;
    const hostOrigin = this.config.parentOrigin || window.location.origin;
    if (!hostOrigin || hostOrigin === "null") return;
    const checkUrl = `${this.config.src.replace(/\/+$/, "")}/api/v1/portal/csp-check?origin=${encodeURIComponent(hostOrigin)}`;
    let status = 0;
    let isAllowedFlag: boolean | undefined;
    try {
      const resp = await fetch(checkUrl, { method: "GET" });
      status = resp.status;
      if (status !== 403 && resp.ok) {
        const parsed = (await resp.json()) as { data?: { isAllowed?: boolean } };
        isAllowedFlag = parsed?.data?.isAllowed;
      }
    } catch (preflightErr: unknown) {
      this.config.onPreflightWarning?.(preflightErr);
      return;
    }
    if (status === 403 || isAllowedFlag === false) {
      const blockedErr = new Error(`CSP frame-ancestors blocked host origin: ${hostOrigin}`);
      this.config.onError?.(blockedErr);
      throw blockedErr;
    }
  }

  private createAndAttachIframe(): void {
    if (typeof document === "undefined") return;
    const slot = document.getElementById(this.config.frameId);
    if (!slot) throw new Error(`Container element #${this.config.frameId} not found`);
    const prevInstance = activeSlotInstances.get(slot);
    if (prevInstance && prevInstance !== this) {
      prevInstance.destroyFrame();
    }
    const iframe = document.createElement("iframe");
    iframe.style.width = this.config.width || "100%";
    iframe.style.height = this.config.height || "640px";
    iframe.style.border = "0";
    iframe.src = buildIframeEmbedUrl(this.config);
    slot.innerHTML = "";
    slot.appendChild(iframe);
    this.iframeEl = iframe;
    activeSlotInstances.set(slot, this);
  }

  private handleIncomingMessage(ev: MessageEvent): void {
    if (!this.iframeEl?.contentWindow || ev.source !== this.iframeEl.contentWindow) return;
    if (ev.origin !== this.targetOrigin || !ev.data || typeof ev.data !== "object") return;
    const payload = ev.data as {
      type?: string;
      reqId?: string;
      result?: unknown;
      error?: string;
      statusCode?: number;
      errorCode?: string;
      frameId?: string;
      items?: unknown[];
    };
    if (payload.frameId && payload.frameId !== this.config.frameId) return;

    if (payload.type === "docspace:ready") {
      if (this.config.accessToken) {
        this.setAccessToken(this.config.accessToken, this.config.tokenExpiresInSec ?? 3600);
      }
      this.config.onReady?.();
      return;
    }
    if (payload.type === "docspace:selection" && Array.isArray(payload.items)) {
      this.config.onSelect?.(payload.items);
      return;
    }
    if (payload.type === "docspace:rpc-result" && payload.reqId) {
      const pending = this.pendingMap.get(payload.reqId);
      if (!pending) return;
      this.pendingMap.delete(payload.reqId);
      clearTimeout(pending.timerId);
      if (payload.error) {
        pending.reject(buildStructuredRpcError(payload.error, payload.statusCode, payload.errorCode));
      } else {
        pending.resolve(payload.result);
      }
    }
  }

  private resolveRpcTimeoutMs(method: string): number {
    if (method === "uploadArrayBuffer") {
      return this.config.uploadTimeoutMs ?? SDK_RPC_UPLOAD_TIMEOUT_MS;
    }
    return this.config.rpcTimeoutMs ?? SDK_RPC_DEFAULT_TIMEOUT_MS;
  }

  private invokeRpc<TResult>(method: string, args: Record<string, unknown> = {}, transfer?: Transferable[]): Promise<TResult> {
    return new Promise<TResult>((resolve, reject) => {
      const win = this.iframeEl?.contentWindow;
      if (!win) {
        reject(new Error("SDK iframe contentWindow is not mounted"));
        return;
      }
      this.rpcSeq += 1;
      const reqId = `${this.config.frameId}-rpc-${this.rpcSeq}`;
      const timeoutMs = this.resolveRpcTimeoutMs(method);
      const timerId = setTimeout(() => {
        if (!this.pendingMap.has(reqId)) return;
        this.pendingMap.delete(reqId);
        reject(new Error(`DocSpace SDK RPC timeout (${method})`));
      }, timeoutMs);
      this.pendingMap.set(reqId, { resolve: resolve as (val: unknown) => void, reject, timerId });
      const msg = { type: "docspace:rpc", frameId: this.config.frameId, reqId, method, args };
      try {
        if (transfer && transfer.length > 0) {
          win.postMessage(msg, this.targetOrigin, transfer);
        } else {
          win.postMessage(msg, this.targetOrigin);
        }
      } catch (postErr: unknown) {
        clearTimeout(timerId);
        this.pendingMap.delete(reqId);
        reject(postErr instanceof Error ? postErr : new Error(String(postErr)));
      }
    });
  }

  setAccessToken(accessToken: string, expiresInSec = 3600): void {
    if (this.isDestroyed) return;
    const cleanToken = (accessToken ?? "").trim();
    const safeSec = typeof expiresInSec === "number" && Number.isFinite(expiresInSec) && expiresInSec > 0
      ? Math.floor(expiresInSec)
      : 3600;
    this.config.accessToken = cleanToken;
    this.config.tokenExpiresInSec = safeSec;
    this.iframeEl?.contentWindow?.postMessage(
      { type: "docspace:oauth-token", frameId: this.config.frameId, accessToken: cleanToken, expiresInSec: safeSec },
      this.targetOrigin
    );
    if (!cleanToken) {
      if (typeof window !== "undefined" && this.refreshTimerId !== null) {
        window.clearTimeout(this.refreshTimerId);
        this.refreshTimerId = null;
      }
      return;
    }
    this.scheduleEarlyTokenRefresh(safeSec);
  }

  private scheduleEarlyTokenRefresh(expiresInSec: number): void {
    if (typeof window === "undefined" || this.isDestroyed) return;
    if (this.refreshTimerId !== null) {
      window.clearTimeout(this.refreshTimerId);
      this.refreshTimerId = null;
    }
    const waitSec = Math.max(1, expiresInSec - OAUTH_TOKEN_REFRESH_LEAD_SEC);
    this.refreshTimerId = window.setTimeout(() => {
      void (async (): Promise<void> => {
        try {
          if (this.isDestroyed) return;
          const refreshed = await this.config.onTokenRefreshRequired?.();
          if (!this.isDestroyed && this.iframeEl && refreshed && refreshed.accessToken) {
            this.setAccessToken(refreshed.accessToken, refreshed.expiresInSec);
          }
        } catch (refreshErr: unknown) {
          this.config.onError?.(refreshErr instanceof Error ? refreshErr : new Error(String(refreshErr)));
        }
      })();
    }, waitSec * 1000);
  }

  getFolderInfo(folderId?: string): Promise<unknown> {
    return this.invokeRpc("getFolderInfo", folderId ? { folderId } : {});
  }
  getSelection(): Promise<unknown> { return this.invokeRpc("getSelection"); }
  getRooms(): Promise<unknown> { return this.invokeRpc("getRooms"); }
  getFiles(folderId?: string): Promise<unknown> {
    return this.invokeRpc("getFiles", folderId ? { folderId } : {});
  }
  getUserInfo(): Promise<unknown> { return this.invokeRpc("getUserInfo"); }
  createFolder(parentId: string, title: string): Promise<unknown> { return this.invokeRpc("createFolder", { parentId, title }); }
  createFile(folderId: string, fileName: string): Promise<unknown> { return this.invokeRpc("createFile", { folderId, fileName }); }
  createRoom(title: string, roomType: string): Promise<unknown> { return this.invokeRpc("createRoom", { title, roomType }); }
  openFile(fileId: string, mode?: "view" | "edit" | string): Promise<unknown> {
    return this.invokeRpc("openFile", mode !== undefined ? { fileId, mode } : { fileId });
  }
  async setConfig(patch: Partial<DocSpaceEmbedConfig>): Promise<unknown> {
    const safePatch = sanitizeSdkConfigPatch(patch);
    const result = await this.invokeRpc("setConfig", { patch: safePatch });
    this.config = { ...this.config, ...safePatch };
    return result;
  }
  uploadArrayBuffer(folderId: string, fileName: string, buffer: ArrayBuffer): Promise<unknown> {
    return this.invokeRpc("uploadArrayBuffer", { folderId, fileName, buffer }, [buffer]);
  }

  destroyFrame(): void {
    this.isDestroyed = true;
    const slot = this.resolveHostSlotElement();
    if (slot && activeSlotInstances.get(slot) === this) {
      activeSlotInstances.delete(slot);
    }
    if (typeof window !== "undefined") {
      window.removeEventListener("message", this.msgListener);
      if (this.refreshTimerId !== null) {
        window.clearTimeout(this.refreshTimerId);
        this.refreshTimerId = null;
      }
    }
    this.iframeEl?.remove();
    this.iframeEl = null;
    const pendingEntries = [...this.pendingMap.values()];
    this.pendingMap.clear();
    for (const pending of pendingEntries) {
      clearTimeout(pending.timerId);
      pending.reject(new Error("DocSpace SDK frame destroyed"));
    }
  }
}

export function buildIframeEmbedUrl(cfg: DocSpaceEmbedConfig): string {
  const mode = cfg.mode ?? "manager";
  const params = new URLSearchParams({
    app: "docspace",
    sdkMode: mode,
    frameId: cfg.frameId,
    lang: cfg.locale || "zh-CN"
  });
  const hostOrigin =
    cfg.parentOrigin ||
    (typeof window !== "undefined" && window.location?.origin && window.location.origin !== "null"
      ? window.location.origin
      : "");
  if (hostOrigin) {
    params.set("parentOrigin", hostOrigin);
  }
  const isFileMode = mode === "editor" || mode === "viewer" || mode === "forms";
  if (cfg.id) {
    params.set(isFileMode ? "fileId" : "folderId", cfg.id);
  }
  if (cfg.folderId && !params.has("folderId")) {
    params.set("folderId", cfg.folderId);
  }
  if (cfg.theme) params.set("theme", cfg.theme);
  if (cfg.viewMode) params.set("viewMode", cfg.viewMode);
  if (cfg.requestToken) {
    params.set("linkToken", cfg.requestToken);
  }
  return `${cfg.src.replace(/\/+$/, "")}/?${params.toString()}`;
}

function initWithPreset(mode: DocSpaceEmbedMode, cfg: DocSpaceEmbedConfig): Promise<DocSpaceSdkFrameInstance> {
  return new DocSpaceSdkFrameInstance({ ...cfg, mode }).mount();
}

export const DocSpaceSDK = {
  initFrame: (cfg: DocSpaceEmbedConfig): Promise<DocSpaceSdkFrameInstance> => initWithPreset(cfg.mode ?? "manager", cfg),
  initManager: (cfg: DocSpaceEmbedConfig): Promise<DocSpaceSdkFrameInstance> => initWithPreset("manager", cfg),
  initRoomSelector: (cfg: DocSpaceEmbedConfig): Promise<DocSpaceSdkFrameInstance> => initWithPreset("room-selector", cfg),
  initFileSelector: (cfg: DocSpaceEmbedConfig): Promise<DocSpaceSdkFrameInstance> => initWithPreset("file-selector", cfg),
  initPublicRoom: (cfg: DocSpaceEmbedConfig): Promise<DocSpaceSdkFrameInstance> => initWithPreset("public-room", cfg),
  initEditor: (cfg: DocSpaceEmbedConfig): Promise<DocSpaceSdkFrameInstance> => initWithPreset("editor", cfg),
  initViewer: (cfg: DocSpaceEmbedConfig): Promise<DocSpaceSdkFrameInstance> => initWithPreset("viewer", cfg),
  initUploader: (cfg: DocSpaceEmbedConfig): Promise<DocSpaceSdkFrameInstance> => initWithPreset("uploader", cfg),
  initForms: (cfg: DocSpaceEmbedConfig): Promise<DocSpaceSdkFrameInstance> => initWithPreset("forms", cfg),
  initPersonal: (cfg: DocSpaceEmbedConfig): Promise<DocSpaceSdkFrameInstance> => initWithPreset("personal", cfg),
  initSystem: (cfg: DocSpaceEmbedConfig): Promise<DocSpaceSdkFrameInstance> => initWithPreset("system", cfg)
};

export const SDK_RPC_METHOD_CATALOG: readonly string[] = [
  "initFrame",
  "initManager",
  "initRoomSelector",
  "initFileSelector",
  "initPublicRoom",
  "initEditor",
  "initViewer",
  "initUploader",
  "initForms",
  "initPersonal",
  "initSystem",
  "getFolderInfo",
  "getSelection",
  "getRooms",
  "getFiles",
  "getUserInfo",
  "createFolder",
  "createFile",
  "createRoom",
  "openFile",
  "setConfig",
  "setAccessToken",
  "uploadArrayBuffer",
  "destroyFrame"
];
