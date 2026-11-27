import type { EditorPermissions } from "./types";

export interface WorkspaceSocketEvent {
  event: string;
  entryType?: string;
  entryId?: string;
  roomId?: string;
  reason?: string;
  data?: Record<string, unknown>;
}

export interface CollabPeerInfo {
  userId: string;
  label: string;
  canWrite: boolean;
}

export type CollabConnectionState = "connected" | "reconnecting" | "offline";

export interface CollabAuthCredentials {
  accessToken: string;
  linkToken: string;
  linkPasswordToken?: string;
  shareToken?: string;
  sharePassword?: string;
}

export interface CollabSocketAuthHooks {
  probeAuthValidity?: () => Promise<number | boolean>;
  onAuthInvalidated?: (statusCode: number, reason: string) => void;
}

export interface CollabSocketMessage {
  type: string;
  seqNum?: number;
  afterSeq?: number;
  version?: number;
  currentVersion?: number;
  versionGroup?: number;
  clientBaseVersion?: number;
  previousBaseVersion?: number;
  hadPendingOutbox?: boolean;
  tabClientId?: string;
  actorId?: string;
  actorLabel?: string;
  opKind?: string;
  payload?: Record<string, unknown>;
  statusCode?: number;
  reason?: string;
  downgradeToReadOnly?: boolean;
  mode?: "edit" | "view";
  watermarkText?: string;
  isCustomFilterMode?: boolean;
  permissions?: EditorPermissions;
  collaborators?: CollabPeerInfo[];
}

interface PendingCollabOutboxEntry {
  opKind: string;
  payload: Record<string, unknown>;
}

export const MAX_UNCONFIRMED_ABNORMAL_CLOSES = 3;

const MAX_PENDING_OUTBOX_SIZE = 32;
const MAX_RECONNECT_BACKOFF_MS = 30000;
const BASE_RECONNECT_BACKOFF_MS = 1000;
const RECONNECT_JITTER_MS = 500;
const MAX_BACKOFF_EXPONENT = 10;
const HTTP_STATUS_UNAUTHORIZED = 401;
const HTTP_STATUS_OK = 200;
const AUTH_REJECT_CLOSE_CODES = new Set([4001, 4003]);
const ABNORMAL_HANDSHAKE_CLOSE_CODES = new Set([1006, 4401, 4403]);
const TERMINAL_AUTH_HTTP_STATUSES = new Set([401, 403, 404, 410]);
const SNAPSHOT_OP_KINDS = new Set(["writer.html", "et.sheets", "wpp.slides", "pdf.strokes"]);

function computeExponentialBackoffMs(attempt: number): number {
  const cappedExp = Math.min(attempt, MAX_BACKOFF_EXPONENT);
  const expDelay = Math.min(MAX_RECONNECT_BACKOFF_MS, BASE_RECONNECT_BACKOFF_MS * Math.pow(2, cappedExp));
  const jitter = Math.floor(Math.random() * RECONNECT_JITTER_MS);
  return expDelay + jitter;
}

function detachAndCloseSocket(existing: WebSocket | null): void {
  if (!existing) return;
  existing.onopen = null;
  existing.onmessage = null;
  existing.onclose = null;
  existing.onerror = null;
  if (existing.readyState === WebSocket.OPEN || existing.readyState === WebSocket.CONNECTING) {
    existing.close();
  }
}

function createUniqueTabClientId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `tab-${crypto.randomUUID()}`;
  }
  const stamp = Date.now().toString(36);
  const randPart = Math.floor(Math.random() * 0xffffffff).toString(36);
  return `tab-${stamp}-${randPart}`;
}

function appendAuthSearchParams(params: URLSearchParams, creds: CollabAuthCredentials): void {
  if (creds.accessToken) params.set("accessToken", creds.accessToken);
  const effectiveLink = creds.linkToken || creds.shareToken || "";
  if (effectiveLink) params.set("linkToken", effectiveLink);
  if (creds.shareToken) params.set("shareToken", creds.shareToken);
  if (creds.linkPasswordToken) params.set("linkPasswordToken", creds.linkPasswordToken);
  if (creds.sharePassword) params.set("sharePassword", creds.sharePassword);
}

function hasAnyUsableCredential(creds: CollabAuthCredentials): boolean {
  return Boolean(creds.accessToken || creds.linkToken || creds.shareToken);
}

function buildProbeAuthHeaders(creds: CollabAuthCredentials): Record<string, string> {
  const headers: Record<string, string> = {};
  if (creds.accessToken) headers.Authorization = `Bearer ${creds.accessToken}`;
  if (creds.linkToken) headers["X-DocSpace-Link-Token"] = creds.linkToken;
  if (creds.linkPasswordToken) headers["X-DocSpace-Link-Password-Token"] = creds.linkPasswordToken;
  if (creds.shareToken) headers["X-DocSpace-Share-Token"] = creds.shareToken;
  if (creds.sharePassword) headers["X-DocSpace-Share-Password"] = creds.sharePassword;
  return headers;
}

async function probeCollabEndpointHttpStatus(fileId: string, creds: CollabAuthCredentials): Promise<number> {
  if (typeof fetch !== "function") return HTTP_STATUS_OK;
  try {
    const resp = await fetch(`/api/v1/editor/${encodeURIComponent(fileId)}/open-config`, {
      method: "GET",
      headers: buildProbeAuthHeaders(creds),
      credentials: "same-origin"
    });
    return resp.status;
  } catch (networkErr: unknown) {
    return networkErr instanceof Error ? 0 : 0;
  }
}

function extractIncomingServerVersion(msg: CollabSocketMessage): number {
  if (typeof msg.currentVersion === "number" && msg.currentVersion > 0) {
    return Math.floor(msg.currentVersion);
  }
  if (typeof msg.version === "number" && msg.version > 0) {
    return Math.floor(msg.version);
  }
  return 0;
}

export class DocSpaceWorkspaceSocket {
  private socket: WebSocket | null = null;
  private isDisposed = false;
  private isAuthInvalidated = false;
  private reconnectTimer: number | null = null;
  private reconnectAttempt = 0;
  private isLifecycleListenerBound = false;
  private hasReceivedFirstFrame = false;
  private unconfirmedAbnormalCloses = 0;
  private readonly handleOnlineResume = (): void => {
    this.resumeOrProbeOnWakeup();
  };
  private readonly handleVisibilityChange = (): void => {
    if (typeof document !== "undefined" && document.visibilityState === "visible") {
      this.resumeOrProbeOnWakeup();
    }
  };

  constructor(
    private readonly getQueryParams: () => CollabAuthCredentials,
    private readonly onEvent: (evt: WorkspaceSocketEvent) => void,
    private readonly onForceLogout: (reason: string) => void
  ) {}

  connect(): void {
    this.isDisposed = false;
    this.isAuthInvalidated = false;
    this.reconnectAttempt = 0;
    this.unconfirmedAbnormalCloses = 0;
    this.bindLifecycleListeners();
    this.openSocketNow();
  }

  dispose(): void {
    this.isDisposed = true;
    this.clearReconnectTimer();
    this.unbindLifecycleListeners();
    detachAndCloseSocket(this.socket);
    this.socket = null;
  }

  disconnect(): void {
    this.dispose();
  }

  close(): void {
    this.dispose();
  }

  private bindLifecycleListeners(): void {
    if (this.isLifecycleListenerBound) return;
    this.isLifecycleListenerBound = true;
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("online", this.handleOnlineResume);
    }
    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      document.addEventListener("visibilitychange", this.handleVisibilityChange);
    }
  }

  private unbindLifecycleListeners(): void {
    if (!this.isLifecycleListenerBound) return;
    this.isLifecycleListenerBound = false;
    if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
      window.removeEventListener("online", this.handleOnlineResume);
    }
    if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
      document.removeEventListener("visibilitychange", this.handleVisibilityChange);
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null && typeof window !== "undefined") {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private sendWorkspaceKeepalive(activeSocket: WebSocket): void {
    try {
      activeSocket.send(JSON.stringify({ type: "ping" }));
    } catch (sendErr: unknown) {
      if (sendErr instanceof Error || sendErr !== null) {
        this.reconnectAttempt = 0;
        this.openSocketNow();
      }
    }
  }

  private resumeOrProbeOnWakeup(): void {
    if (this.isDisposed || this.isAuthInvalidated) return;
    const isClosedOrClosing =
      !this.socket ||
      this.socket.readyState === WebSocket.CLOSED ||
      this.socket.readyState === WebSocket.CLOSING;
    if (this.reconnectTimer !== null || isClosedOrClosing) {
      this.clearReconnectTimer();
      this.reconnectAttempt = 0;
      this.unconfirmedAbnormalCloses = 0;
      this.openSocketNow();
      return;
    }
    if (this.socket && this.socket.readyState === WebSocket.OPEN) {
      this.sendWorkspaceKeepalive(this.socket);
    }
  }

  private async probeWorkspaceAuthOnRepeatedFailure(): Promise<void> {
    if (this.isDisposed || this.isAuthInvalidated || typeof fetch !== "function") return;
    const creds = this.getQueryParams();
    const probePath = creds.accessToken ? "/api/v1/auth/me" : "/api/v1/portal/public-governance";
    try {
      const resp = await fetch(probePath, {
        method: "GET",
        headers: buildProbeAuthHeaders(creds),
        credentials: "same-origin"
      });
      if (TERMINAL_AUTH_HTTP_STATUSES.has(resp.status)) {
        this.isAuthInvalidated = true;
        this.dispose();
        this.onForceLogout("session_expired");
        return;
      }
    } catch (probeErr: unknown) {
      if (probeErr instanceof Error && probeErr.message.length < 0) return;
    }
    this.unconfirmedAbnormalCloses = 0;
    this.scheduleDelayedWorkspaceReconnect();
  }

  private scheduleDelayedWorkspaceReconnect(): void {
    if (this.isDisposed || this.isAuthInvalidated || typeof window === "undefined") return;
    this.clearReconnectTimer();
    const delayMs = computeExponentialBackoffMs(this.reconnectAttempt);
    this.reconnectAttempt += 1;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.openSocketNow();
    }, delayMs);
  }

  private scheduleNextReconnect(closeCode?: number): void {
    if (this.isDisposed || this.isAuthInvalidated || typeof window === "undefined") return;
    if (closeCode !== undefined && AUTH_REJECT_CLOSE_CODES.has(closeCode)) {
      this.isAuthInvalidated = true;
      return;
    }
    const creds = this.getQueryParams();
    if (!hasAnyUsableCredential(creds)) return;
    this.clearReconnectTimer();
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      return;
    }
    if (!this.hasReceivedFirstFrame && (closeCode === undefined || ABNORMAL_HANDSHAKE_CLOSE_CODES.has(closeCode))) {
      this.unconfirmedAbnormalCloses += 1;
      if (this.unconfirmedAbnormalCloses >= MAX_UNCONFIRMED_ABNORMAL_CLOSES) {
        void this.probeWorkspaceAuthOnRepeatedFailure();
        return;
      }
    }
    this.scheduleDelayedWorkspaceReconnect();
  }

  private openSocketNow(): void {
    if (this.isDisposed || this.isAuthInvalidated || typeof window === "undefined" || typeof WebSocket === "undefined") {
      return;
    }
    this.clearReconnectTimer();
    detachAndCloseSocket(this.socket);
    this.socket = null;
    const creds = this.getQueryParams();
    if (!hasAnyUsableCredential(creds)) return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      this.scheduleNextReconnect();
      return;
    }
    this.hasReceivedFirstFrame = false;
    const ws = new WebSocket(this.buildWorkspaceWsUrl(creds));
    this.socket = ws;
    ws.onopen = (): void => {
      this.reconnectAttempt = 0;
    };
    ws.onmessage = (msgEvt: MessageEvent<string>): void => {
      this.handleRawMessage(msgEvt.data);
    };
    ws.onclose = (closeEvt: CloseEvent): void => {
      if (this.socket === ws) this.socket = null;
      this.scheduleNextReconnect(closeEvt.code);
    };
  }

  private buildWorkspaceWsUrl(creds: CollabAuthCredentials): string {
    const wsProto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const params = new URLSearchParams();
    appendAuthSearchParams(params, creds);
    return `${wsProto}//${window.location.host}/ws/workspace?${params.toString()}`;
  }

  private handleRawMessage(rawText: string): void {
    try {
      const parsed = JSON.parse(rawText) as WorkspaceSocketEvent & { type?: string };
      this.hasReceivedFirstFrame = true;
      this.unconfirmedAbnormalCloses = 0;
      if (parsed.event === "s:connected" || parsed.event === "pong" || parsed.event === "s:pong" || parsed.type === "pong") {
        return;
      }
      if (parsed.event === "s:logout-session") {
        this.dispose();
        this.onForceLogout(parsed.reason ?? "session_revoked");
        return;
      }
      this.onEvent(parsed);
    } catch (parseErr: unknown) {
      if (parseErr instanceof Error && parseErr.message.length < 0) return;
    }
  }
}

export class DocSpaceCollabSocket {
  private socket: WebSocket | null = null;
  private isDisposed = false;
  private isAuthInvalidated = false;
  private isProbingAuth = false;
  private reconnectTimer: number | null = null;
  private reconnectAttempt = 0;
  private lastSeqNum = 0;
  private syncRequestAfterSeq = 0;
  private receivedRemoteOpDuringSync = false;
  private clientBaseVersion = 0;
  private hasDisconnectedOnce = false;
  private isAwaitingSyncVersionAck = false;
  private hasReceivedFirstServerFrame = false;
  private consecutiveUnconfirmedAbnormalCloses = 0;
  private credentialsGetter: () => CollabAuthCredentials;
  private authHooks: CollabSocketAuthHooks | undefined;
  private connectionStateListener: ((state: CollabConnectionState) => void) | undefined;
  private readonly tabClientId: string = createUniqueTabClientId();
  private readonly pendingOutbox: PendingCollabOutboxEntry[] = [];
  private readonly handleWindowOnline = (): void => this.onBrowserNetworkChange(true);
  private readonly handleWindowOffline = (): void => this.onBrowserNetworkChange(false);
  private readonly handleVisibilityChange = (): void => {
    if (typeof document !== "undefined" && document.visibilityState === "visible") {
      this.resumeOrKeepaliveNow();
    }
  };
  private isNetworkListenerBound = false;

  constructor(
    private readonly fileId: string,
    accessTokenOrGetter: string | (() => CollabAuthCredentials),
    linkToken = "",
    private readonly label = "",
    private readonly onMessage: (msg: CollabSocketMessage) => void = () => undefined,
    linkPasswordToken = "",
    onConnectionStateChange?: (state: CollabConnectionState) => void,
    sharePassword = "",
    authHooks?: CollabSocketAuthHooks
  ) {
    this.credentialsGetter =
      typeof accessTokenOrGetter === "function"
        ? accessTokenOrGetter
        : (): CollabAuthCredentials => ({
            accessToken: accessTokenOrGetter,
            linkToken,
            linkPasswordToken,
            sharePassword
          });
    this.connectionStateListener = onConnectionStateChange;
    this.authHooks = authHooks;
  }

  getTabClientId(): string {
    return this.tabClientId;
  }

  getBaseVersion(): number {
    return this.clientBaseVersion;
  }

  setBaseVersion(ver: number): void {
    if (Number.isFinite(ver) && ver > 0) {
      this.clientBaseVersion = Math.floor(ver);
    }
  }

  setCredentialsGetter(getter: () => CollabAuthCredentials): void {
    this.credentialsGetter = getter;
  }

  setAuthHooks(hooks: CollabSocketAuthHooks | undefined): void {
    this.authHooks = hooks;
  }

  setOnConnectionStateChange(listener: ((state: CollabConnectionState) => void) | undefined): void {
    this.connectionStateListener = listener;
  }

  hasPendingOutbox(): boolean {
    return this.pendingOutbox.length > 0;
  }

  getPendingOutboxCount(): number {
    return this.pendingOutbox.length;
  }

  isWaitingVersionSyncAck(): boolean {
    return this.isAwaitingSyncVersionAck;
  }

  clearPendingOutbox(): number {
    const removedCount = this.pendingOutbox.length;
    this.pendingOutbox.length = 0;
    return removedCount;
  }

  connect(): void {
    this.isDisposed = false;
    this.isAuthInvalidated = false;
    this.consecutiveUnconfirmedAbnormalCloses = 0;
    this.bindNetworkListeners();
    this.openSocketNow();
  }

  private bindNetworkListeners(): void {
    if (this.isNetworkListenerBound) return;
    this.isNetworkListenerBound = true;
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("online", this.handleWindowOnline);
      window.addEventListener("offline", this.handleWindowOffline);
    }
    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      document.addEventListener("visibilitychange", this.handleVisibilityChange);
    }
  }

  private unbindNetworkListeners(): void {
    if (!this.isNetworkListenerBound) return;
    this.isNetworkListenerBound = false;
    if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
      window.removeEventListener("online", this.handleWindowOnline);
      window.removeEventListener("offline", this.handleWindowOffline);
    }
    if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
      document.removeEventListener("visibilitychange", this.handleVisibilityChange);
    }
  }

  private sendCollabKeepalive(activeSocket: WebSocket): void {
    try {
      activeSocket.send(JSON.stringify({ type: "collab:ping", tabClientId: this.tabClientId }));
    } catch (sendErr: unknown) {
      if (sendErr instanceof Error || sendErr !== null) {
        this.reconnectAttempt = 0;
        this.connectionStateListener?.("reconnecting");
        this.openSocketNow();
      }
    }
  }

  resumeOrKeepaliveNow(): void {
    if (this.isDisposed || this.isAuthInvalidated) return;
    const isClosedOrClosing =
      !this.socket ||
      this.socket.readyState === WebSocket.CLOSED ||
      this.socket.readyState === WebSocket.CLOSING;
    if (this.reconnectTimer !== null || isClosedOrClosing) {
      this.clearReconnectTimer();
      this.reconnectAttempt = 0;
      this.consecutiveUnconfirmedAbnormalCloses = 0;
      this.connectionStateListener?.("reconnecting");
      this.openSocketNow();
      return;
    }
    if (this.socket && this.socket.readyState === WebSocket.OPEN) {
      this.sendCollabKeepalive(this.socket);
    }
  }

  private onBrowserNetworkChange(isOnline: boolean): void {
    if (this.isDisposed || this.isAuthInvalidated) return;
    if (!isOnline) {
      this.connectionStateListener?.("offline");
      return;
    }
    this.resumeOrKeepaliveNow();
  }

  private buildHandshakeUrl(creds: CollabAuthCredentials): string {
    const wsProto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const params = new URLSearchParams();
    appendAuthSearchParams(params, creds);
    if (this.label) params.set("label", this.label);
    params.set("tabClientId", this.tabClientId);
    return `${wsProto}//${window.location.host}/ws/collab/${encodeURIComponent(this.fileId)}?${params.toString()}`;
  }

  private openSocketNow(): void {
    if (this.isDisposed || this.isAuthInvalidated || typeof window === "undefined" || typeof WebSocket === "undefined") {
      return;
    }
    this.clearReconnectTimer();
    detachAndCloseSocket(this.socket);
    this.socket = null;
    const creds = this.credentialsGetter();
    if (!hasAnyUsableCredential(creds)) {
      this.connectionStateListener?.("offline");
      return;
    }
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      this.connectionStateListener?.("offline");
      return;
    }
    this.hasReceivedFirstServerFrame = false;
    const ws = new WebSocket(this.buildHandshakeUrl(creds));
    this.socket = ws;
    ws.onopen = (): void => {
      this.handleSocketOpened(ws);
    };
    ws.onmessage = (evt: MessageEvent<string>): void => {
      this.parseIncomingFrame(evt.data);
    };
    ws.onclose = (closeEvt: CloseEvent): void => {
      if (this.socket === ws) this.socket = null;
      this.handleSocketClosed(closeEvt.code);
    };
  }

  private handleSocketOpened(ws: WebSocket): void {
    this.syncRequestAfterSeq = this.lastSeqNum;
    this.receivedRemoteOpDuringSync = false;
    this.isAwaitingSyncVersionAck = this.hasDisconnectedOnce || this.pendingOutbox.length > 0;
    this.connectionStateListener?.("connected");
    ws.send(
      JSON.stringify({
        type: "collab:sync",
        afterSeq: this.lastSeqNum,
        tabClientId: this.tabClientId,
        clientBaseVersion: this.clientBaseVersion
      })
    );
  }

  private stopReconnectOnInvalidAuth(statusCode: number, reason = "auth_invalidated"): void {
    this.isAuthInvalidated = true;
    this.clearReconnectTimer();
    detachAndCloseSocket(this.socket);
    this.socket = null;
    this.connectionStateListener?.("offline");
    if (this.authHooks?.onAuthInvalidated) {
      this.authHooks.onAuthInvalidated(statusCode, reason);
    } else {
      this.onMessage({ type: "collab:error", statusCode, reason });
    }
  }

  private async verifyAuthLivenessAfterAbnormalCloses(): Promise<void> {
    if (this.isDisposed || this.isAuthInvalidated || this.isProbingAuth) return;
    this.isProbingAuth = true;
    try {
      const creds = this.credentialsGetter();
      const rawResult = this.authHooks?.probeAuthValidity
        ? await this.authHooks.probeAuthValidity()
        : await probeCollabEndpointHttpStatus(this.fileId, creds);
      if (this.isDisposed) return;
      const statusCode = typeof rawResult === "boolean" ? (rawResult ? HTTP_STATUS_OK : HTTP_STATUS_UNAUTHORIZED) : rawResult;
      if (TERMINAL_AUTH_HTTP_STATUSES.has(statusCode)) {
        this.stopReconnectOnInvalidAuth(statusCode, "auth_invalidated");
        return;
      }
      this.consecutiveUnconfirmedAbnormalCloses = 0;
      this.scheduleBackoffReconnect();
    } finally {
      this.isProbingAuth = false;
    }
  }

  private scheduleBackoffReconnect(): void {
    if (this.isDisposed || this.isAuthInvalidated || typeof window === "undefined") return;
    this.clearReconnectTimer();
    const delayMs = computeExponentialBackoffMs(this.reconnectAttempt);
    this.reconnectAttempt += 1;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.openSocketNow();
    }, delayMs);
  }

  private handleSocketClosed(closeCode?: number): void {
    if (this.isDisposed || this.isAuthInvalidated) return;
    this.hasDisconnectedOnce = true;
    this.isAwaitingSyncVersionAck = false;
    if (closeCode !== undefined && AUTH_REJECT_CLOSE_CODES.has(closeCode)) {
      this.isAuthInvalidated = true;
      this.connectionStateListener?.("offline");
      return;
    }
    const creds = this.credentialsGetter();
    if (!hasAnyUsableCredential(creds)) {
      this.connectionStateListener?.("offline");
      return;
    }
    const isOffline = typeof navigator !== "undefined" && navigator.onLine === false;
    this.connectionStateListener?.(isOffline ? "offline" : "reconnecting");
    this.clearReconnectTimer();
    if (isOffline) return;
    if (
      !this.hasReceivedFirstServerFrame &&
      (closeCode === undefined || ABNORMAL_HANDSHAKE_CLOSE_CODES.has(closeCode))
    ) {
      this.consecutiveUnconfirmedAbnormalCloses += 1;
      if (this.consecutiveUnconfirmedAbnormalCloses >= MAX_UNCONFIRMED_ABNORMAL_CLOSES) {
        void this.verifyAuthLivenessAfterAbnormalCloses();
        return;
      }
    }
    this.scheduleBackoffReconnect();
  }

  private flushPendingOutbox(ws: WebSocket, dropStaleSnapshots = false): void {
    if (this.pendingOutbox.length === 0 || ws.readyState !== WebSocket.OPEN) return;
    const queued = this.pendingOutbox.splice(0, this.pendingOutbox.length);
    for (const item of queued) {
      if (dropStaleSnapshots && SNAPSHOT_OP_KINDS.has(item.opKind)) {
        continue;
      }
      ws.send(
        JSON.stringify({
          type: "collab:op",
          opKind: item.opKind,
          payload: item.payload,
          tabClientId: this.tabClientId,
          clientBaseVersion: this.clientBaseVersion
        })
      );
    }
  }

  resetSeqNum(): void {
    this.lastSeqNum = 0;
  }

  getLastSeqNum(): number {
    return this.lastSeqNum;
  }

  private reconcileVersionFrameAndOutbox(parsed: CollabSocketMessage): CollabSocketMessage {
    const incomingVer = extractIncomingServerVersion(parsed);
    const frameSeq = typeof parsed.seqNum === "number" && parsed.seqNum > 0 ? Math.floor(parsed.seqNum) : 0;
    const prevBaseVer = this.clientBaseVersion;
    if (parsed.type === "collab:reload_version" || (prevBaseVer > 0 && incomingVer > prevBaseVer)) {
      const hadPending = this.pendingOutbox.length > 0;
      this.lastSeqNum = frameSeq;
      if (incomingVer > prevBaseVer) {
        this.clientBaseVersion = incomingVer;
      }
      this.clearPendingOutbox();
      this.isAwaitingSyncVersionAck = false;
      this.receivedRemoteOpDuringSync = false;
      return { ...parsed, hadPendingOutbox: hadPending, previousBaseVersion: prevBaseVer };
    }
    if (prevBaseVer === 0 && incomingVer > 0) {
      this.clientBaseVersion = incomingVer;
    }
    this.lastSeqNum = Math.max(this.lastSeqNum, frameSeq);
    const hasRemoteAdvanced =
      this.receivedRemoteOpDuringSync ||
      (this.hasDisconnectedOnce && this.lastSeqNum > this.syncRequestAfterSeq);
    this.isAwaitingSyncVersionAck = false;
    this.receivedRemoteOpDuringSync = false;
    if (this.socket && this.socket.readyState === WebSocket.OPEN) {
      this.flushPendingOutbox(this.socket, hasRemoteAdvanced);
    }
    return { ...parsed, hadPendingOutbox: false, previousBaseVersion: prevBaseVer };
  }

  private parseIncomingFrame(raw: string): void {
    try {
      const parsed = JSON.parse(raw) as CollabSocketMessage & { event?: string };
      if (parsed.type !== "collab:error") {
        this.hasReceivedFirstServerFrame = true;
        this.consecutiveUnconfirmedAbnormalCloses = 0;
        this.reconnectAttempt = 0;
      }
      if (parsed.type === "pong" || parsed.type === "collab:pong" || parsed.event === "pong") {
        return;
      }
      if (parsed.type === "collab:base_version" || parsed.type === "collab:reload_version") {
        const enriched = this.reconcileVersionFrameAndOutbox(parsed);
        this.onMessage(enriched);
        return;
      }
      if (parsed.seqNum && parsed.seqNum > this.lastSeqNum) {
        if (this.isAwaitingSyncVersionAck) {
          this.receivedRemoteOpDuringSync = true;
        }
        this.lastSeqNum = parsed.seqNum;
      }
      this.onMessage(parsed);
    } catch (parseErr: unknown) {
      if (parseErr instanceof Error && parseErr.message.length < 0) return;
    }
  }

  sendOperation(opKind: string, payload: Record<string, unknown>): void {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN || this.isAwaitingSyncVersionAck) {
      this.enqueueOfflineOperation(opKind, payload);
      return;
    }
    this.socket.send(
      JSON.stringify({
        type: "collab:op",
        opKind,
        payload,
        tabClientId: this.tabClientId,
        clientBaseVersion: this.clientBaseVersion
      })
    );
  }

  private enqueueOfflineOperation(opKind: string, payload: Record<string, unknown>): void {
    if (SNAPSHOT_OP_KINDS.has(opKind)) {
      const existingIdx = this.pendingOutbox.findIndex((entry) => entry.opKind === opKind);
      if (existingIdx >= 0) {
        this.pendingOutbox[existingIdx] = { opKind, payload };
        return;
      }
    }
    if (this.pendingOutbox.length >= MAX_PENDING_OUTBOX_SIZE) {
      this.pendingOutbox.shift();
    }
    this.pendingOutbox.push({ opKind, payload });
  }

  sendCursorSelection(payload: Record<string, unknown>): void {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return;
    this.socket.send(JSON.stringify({ type: "collab:cursor", payload, tabClientId: this.tabClientId }));
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null && typeof window !== "undefined") {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  disconnect(): void {
    this.isDisposed = true;
    this.isAwaitingSyncVersionAck = false;
    this.unbindNetworkListeners();
    this.clearReconnectTimer();
    this.pendingOutbox.length = 0;
    detachAndCloseSocket(this.socket);
    this.socket = null;
  }

  close(): void {
    this.disconnect();
  }
}
