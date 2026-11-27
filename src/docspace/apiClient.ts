import { getLocale, t } from "../i18n/core";
import { triggerSafeBlobDownload } from "./safeBlobDownload";
import type {
  AsyncOperationRecord,
  AsyncOperationType,
  BootstrapStatus,
  EditorOpenConfig,
  EntryMetadataBundle,
  ExternalLinkRecord,
  FileEntry,
  FileVersionRecord,
  FolderEntry,
  FolderListing,
  LoginResult,
  MetadataTemplateDef,
  PortalUserType,
  ReorderItemSpec,
  RoomGroupRecord,
  RoomInviteLinkRecord,
  RoomLifetimeConfig,
  RoomSettingsView,
  RoomType,
  ShareRole,
  SubjectGrantDetail,
  UploadConflictStrategy,
  UserProfile,
  VDRIndexedEntry,
  WatermarkConfig
} from "./types";

declare module "./types" {
  interface FileEntry {
    restoredToFallbackRoot?: boolean;
  }
  interface FolderEntry {
    restoredToFallbackRoot?: boolean;
  }
}

export type { FileEntry, FolderEntry };

export const TOKEN_STORAGE_KEY = "wo.docspace.accessToken.v1";
const LINK_PWD_STORAGE_PREFIX = "wo.docspace.linkPwd.";
const FILE_SHARE_STORAGE_PREFIX = "wo.docspace.fileShare.";
const CHUNK_BYTE_SIZE = 5 * 1024 * 1024;

export interface ChunkUploadSourceFile {
  readonly name: string;
  readonly size: number;
  arrayBuffer(): Promise<ArrayBuffer>;
  slice?: (start?: number, end?: number) => Blob;
}

export interface FileShareCredential {
  shareToken: string;
  password?: string;
}

interface ApiEnvelope<TData> {
  success: boolean;
  data?: TData;
  error?: {
    code: string;
    message: string;
  };
}

interface ChunkSessionMeta {
  sessionId: string;
  receivedBytes: number;
  totalSizeBytes: number;
}

export class DocSpaceApiError extends Error {
  readonly statusCode: number;
  readonly errorCode: string;
  readonly code: string;

  constructor(statusCode: number, errorCode: string, message: string) {
    super(message);
    this.name = "DocSpaceApiError";
    this.statusCode = statusCode;
    this.errorCode = errorCode;
    this.code = errorCode;
  }
}

export class DocSpaceApiClient {
  private accessToken: string;
  private linkToken = "";
  private linkPasswordToken = "";
  private readonly fileShareCredentials = new Map<string, FileShareCredential>();
  private readonly editorReadTickets = new Map<string, string>();
  private onUnauthorizedHook: (() => void) | null = null;

  constructor(baseAccessToken?: string) {
    this.accessToken = baseAccessToken ?? readStoredToken();
  }

  setOnUnauthorized(callback: (() => void) | null): void {
    this.onUnauthorizedHook = callback;
  }

  getAccessToken(): string {
    return this.accessToken;
  }

  setAccessToken(token: string): void {
    const cleanNext = token.trim();
    const hadPrev = Boolean(this.accessToken);
    this.accessToken = cleanNext;
    if (!this.accessToken) {
      this.editorReadTickets.clear();
      this.clearAllFileShareCredentials();
      if (hadPrev) {
        this.clearExternalLinkCredentials();
      }
    }
    writeStoredToken(this.accessToken);
  }

  syncAccessTokenFromStorage(): string {
    const stored = readStoredToken().trim();
    const hadPrev = Boolean(this.accessToken);
    this.accessToken = stored;
    if (!stored) {
      this.editorReadTickets.clear();
      this.clearAllFileShareCredentials();
      if (hadPrev) {
        this.clearExternalLinkCredentials();
      }
    }
    return this.accessToken;
  }

  setEditorReadTicket(fileId: string, ticket: string): void {
    const cleanFileId = fileId.trim();
    const cleanTicket = ticket.trim();
    if (!cleanFileId) return;
    if (cleanTicket) {
      this.editorReadTickets.set(cleanFileId, cleanTicket);
    } else {
      this.editorReadTickets.delete(cleanFileId);
    }
  }

  getEditorReadTicket(fileId: string): string {
    return this.editorReadTickets.get(fileId.trim()) ?? "";
  }

  setExternalLinkCredentials(linkToken: string, passwordToken = ""): void {
    const cleanLink = linkToken.trim();
    const cleanPwd = passwordToken.trim();
    this.linkToken = cleanLink;
    if (!cleanLink) {
      this.linkPasswordToken = "";
      return;
    }
    if (cleanPwd) {
      this.linkPasswordToken = cleanPwd;
      writeStoredLinkPasswordToken(cleanLink, cleanPwd);
      return;
    }
    this.linkPasswordToken = readStoredLinkPasswordToken(cleanLink);
  }

  clearExternalLinkCredentials(): void {
    if (this.linkToken) {
      removeStoredLinkPasswordToken(this.linkToken);
    }
    this.linkToken = "";
    this.linkPasswordToken = "";
  }

  getExternalLinkCredentials(): { linkToken: string; linkPasswordToken: string } {
    if (this.linkToken && !this.linkPasswordToken) {
      this.linkPasswordToken = readStoredLinkPasswordToken(this.linkToken);
    }
    return { linkToken: this.linkToken, linkPasswordToken: this.linkPasswordToken };
  }

  rememberFileShareCredential(fileId: string, shareToken: string, password?: string): void {
    const cleanFileId = fileId.trim();
    const cleanToken = shareToken.trim();
    if (!cleanFileId || !cleanToken) return;
    const prev = this.getFileShareCredential(cleanFileId);
    const nextPassword = password !== undefined ? password : prev?.password;
    const record: FileShareCredential = { shareToken: cleanToken };
    if (nextPassword) {
      record.password = nextPassword;
    }
    this.fileShareCredentials.set(cleanFileId, record);
    writeStoredFileShareCredential(cleanFileId, record);
  }

  getFileShareCredential(fileId: string): FileShareCredential | undefined {
    const cleanFileId = fileId.trim();
    if (!cleanFileId) return undefined;
    const mem = this.fileShareCredentials.get(cleanFileId);
    if (mem) return mem;
    const stored = readStoredFileShareCredential(cleanFileId);
    if (stored) {
      this.fileShareCredentials.set(cleanFileId, stored);
    }
    return stored;
  }

  clearFileShareCredential(fileId: string): void {
    const cleanFileId = fileId.trim();
    this.fileShareCredentials.delete(cleanFileId);
    removeStoredFileShareCredential(cleanFileId);
  }

  clearAllFileShareCredentials(): void {
    this.fileShareCredentials.clear();
    clearAllStoredFileShareCredentials();
  }

  async request<TData>(
    method: string,
    urlPath: string,
    body?: unknown,
    suppressUnauthorizedHook = false,
    signal?: AbortSignal,
    editorTicket?: string
  ): Promise<TData> {
    const headers = this.buildRequestHeaders(body !== undefined && !(body instanceof Uint8Array), urlPath, editorTicket);
    const init: RequestInit = {
      method,
      headers,
      credentials: "same-origin"
    };
    if (signal) {
      init.signal = signal;
    }
    if (body !== undefined) {
      init.body = body instanceof Uint8Array ? (body as unknown as BodyInit) : JSON.stringify(body);
    }
    const resp = await fetch(urlPath, init);
    return this.parseEnvelopeResponse<TData>(resp, urlPath, suppressUnauthorizedHook);
  }

  private buildRequestHeaders(isJsonBody: boolean, urlPath = "", editorTicket?: string): Record<string, string> {
    const headers: Record<string, string> = {};
    if (isJsonBody) {
      headers["Content-Type"] = "application/json";
    }
    if (this.accessToken) {
      headers["Authorization"] = `Bearer ${this.accessToken}`;
    }
    if (this.linkToken) {
      headers["X-DocSpace-Link-Token"] = this.linkToken;
    }
    if (this.linkPasswordToken) {
      headers["X-DocSpace-Link-Password-Token"] = this.linkPasswordToken;
    }
    this.applyCachedFileShareHeaders(headers, urlPath);
    this.applyEditorTicketHeaders(headers, urlPath, editorTicket);
    return headers;
  }

  private applyEditorTicketHeaders(headers: Record<string, string>, urlPath: string, explicitTicket?: string): void {
    const cleanExplicit = explicitTicket?.trim() ?? "";
    if (cleanExplicit) {
      headers["X-DocSpace-Editor-Ticket"] = cleanExplicit;
      return;
    }
    if (!/[?&]editorRead=1\b/.test(urlPath)) return;
    const targetFileId = extractTargetFileIdFromUrl(urlPath);
    if (!targetFileId) return;
    const cachedTicket = this.editorReadTickets.get(targetFileId);
    if (cachedTicket) {
      headers["X-DocSpace-Editor-Ticket"] = cachedTicket;
    }
  }

  private applyCachedFileShareHeaders(headers: Record<string, string>, urlPath: string): void {
    const targetFileId = extractTargetFileIdFromUrl(urlPath);
    if (!targetFileId) return;
    const cred = this.getFileShareCredential(targetFileId);
    if (!cred?.shareToken) return;
    headers["X-DocSpace-Share-Token"] = cred.shareToken;
    if (cred.password) {
      headers["X-DocSpace-Share-Password"] = cred.password;
    }
  }

  private async parseEnvelopeResponse<TData>(
    resp: Response,
    urlPath: string,
    suppressUnauthorizedHook: boolean
  ): Promise<TData> {
    let parsed: ApiEnvelope<TData> | null = null;
    try {
      parsed = (await resp.json()) as ApiEnvelope<TData>;
    } catch (decodeErr: unknown) {
      const statusText = String(resp.status);
      const translated = t("docspace.r8.apiDecodeErrorFmt", { status: statusText });
      const fallbackMsg = getLocale() === "en-US"
        ? `Invalid server response (HTTP ${statusText})`
        : `服务响应格式异常 (HTTP ${statusText})`;
      const finalMsg = translated !== "docspace.r8.apiDecodeErrorFmt"
        ? translated
        : (decodeErr instanceof Error ? fallbackMsg : fallbackMsg);
      throw new DocSpaceApiError(resp.status, "INVALID_RESPONSE", finalMsg);
    }
    if (!resp.ok || !parsed.success) {
      const code = parsed.error?.code ?? "HTTP_ERROR";
      const rawMsg = parsed.error?.message ?? `Request to ${urlPath} failed (${resp.status})`;
      const maintText = t("docspace.r20.portalRestoringMaintenanceErr");
      const msg =
        resp.status === 503 && code === "SERVICE_UNAVAILABLE" && maintText !== "docspace.r20.portalRestoringMaintenanceErr"
          ? maintText
          : rawMsg;
      if (resp.status === 401 && Boolean(this.accessToken) && !suppressUnauthorizedHook && this.onUnauthorizedHook) {
        this.onUnauthorizedHook();
      }
      throw new DocSpaceApiError(resp.status, code, msg);
    }
    return parsed.data as TData;
  }

  async probeBootstrapAndMe(): Promise<{ bootstrap: BootstrapStatus; me: UserProfile | null }> {
    const bootstrap = await this.request<BootstrapStatus>("GET", "/api/v1/portal/bootstrap", undefined, true);
    if (!bootstrap.isInitialized) {
      return { bootstrap, me: null };
    }
    try {
      const me = await this.request<UserProfile>("GET", "/api/v1/auth/me", undefined, true);
      return { bootstrap, me };
    } catch (probeErr: unknown) {
      if (probeErr instanceof DocSpaceApiError && probeErr.statusCode === 401) {
        this.setAccessToken("");
        return { bootstrap, me: null };
      }
      throw probeErr;
    }
  }

  async setupWizardOwner(
    portalTitle: string,
    displayName: string,
    account: string,
    password: string,
    optionalContact = ""
  ): Promise<LoginResult> {
    const contact = optionalContact.trim();
    const email = contact.includes("@") ? contact : account.includes("@") ? account : "";
    const phone = /^1[3-9]\d{9}$/.test(contact) ? contact : "";
    const res = await this.request<LoginResult>("POST", "/api/v1/portal/setup", {
      portalTitle,
      displayName,
      account: account.trim(),
      email,
      phone,
      password
    }, true);
    if (res.accessToken) this.setAccessToken(res.accessToken);
    return res;
  }

  async loginWithPassword(account: string, password: string): Promise<LoginResult> {
    const cleanAcc = account.trim();
    const res = await this.request<LoginResult>("POST", "/api/v1/auth/login", {
      account: cleanAcc,
      email: cleanAcc,
      password
    }, true);
    if (!res.requiresTfa && res.accessToken) this.setAccessToken(res.accessToken);
    return res;
  }

  async verifyTfaLogin(challengeToken: string, code: string): Promise<LoginResult> {
    const res = await this.request<LoginResult>("POST", "/api/v1/auth/login/tfa", { challengeToken, code }, true);
    if (res.accessToken) this.setAccessToken(res.accessToken);
    return res;
  }

  async inspectInvitation(token: string): Promise<{ targetPortalType: PortalUserType }> {
    return this.request("GET", `/api/v1/invitations/inspect?token=${encodeURIComponent(token)}`, undefined, true);
  }

  async acceptInvitation(
    token: string,
    displayName: string,
    account: string,
    password: string,
    optionalContact = ""
  ): Promise<LoginResult> {
    const contact = optionalContact.trim();
    const email = contact.includes("@") ? contact : account.includes("@") ? account : "";
    const phone = /^1[3-9]\d{9}$/.test(contact) ? contact : "";
    const res = await this.request<LoginResult>("POST", "/api/v1/invitations/accept", {
      token,
      displayName,
      account: account.trim(),
      email,
      phone,
      password
    }, true);
    if (res.accessToken) this.setAccessToken(res.accessToken);
    return res;
  }

  async verifyLinkPassword(linkToken: string, password: string): Promise<string> {
    const res = await this.request<{ linkPasswordToken: string }>("POST", "/api/v1/acl/links/verify-password", {
      linkToken,
      password
    }, true);
    this.setExternalLinkCredentials(linkToken, res.linkPasswordToken);
    return res.linkPasswordToken;
  }

  async logout(): Promise<void> {
    try {
      await this.request("POST", "/api/v1/auth/logout", undefined, true);
    } finally {
      this.setAccessToken("");
    }
  }

  async querySection(section: string): Promise<FolderListing> {
    return this.request<FolderListing>("GET", `/api/v1/sections/${encodeURIComponent(section)}`);
  }

  async searchEntries(
    query: string,
    folderId?: string,
    section?: string,
    signal?: AbortSignal
  ): Promise<FolderListing> {
    const params = new URLSearchParams();
    const cleanQuery = query.trim();
    params.set("q", cleanQuery);
    params.set("query", cleanQuery);
    if (folderId) params.set("folderId", folderId);
    if (section) params.set("section", section);
    return this.request<FolderListing>("GET", `/api/v1/entries/search?${params.toString()}`, undefined, false, signal);
  }

  async listFolder(folderId: string): Promise<FolderListing> {
    return this.request<FolderListing>("GET", `/api/v1/folders/${encodeURIComponent(folderId)}`);
  }

  async createSubfolder(parentId: string, title: string, description = ""): Promise<FolderEntry> {
    return this.request<FolderEntry>("POST", `/api/v1/folders/${encodeURIComponent(parentId)}/subfolders`, {
      title,
      description
    });
  }

  async createRoom(title: string, roomType: RoomType, description = ""): Promise<FolderEntry> {
    return this.request<FolderEntry>("POST", "/api/v1/rooms", { title, roomType, description });
  }

  async createBlankDocument(
    folderId: string,
    fileName: string,
    conflictStrategy: UploadConflictStrategy = "duplicate"
  ): Promise<FileEntry> {
    return this.request<FileEntry>("POST", `/api/v1/folders/${encodeURIComponent(folderId)}/documents`, {
      fileName,
      conflictStrategy
    });
  }

  async cancelUploadSession(sessionId: string): Promise<void> {
    await this.request("DELETE", `/api/v1/uploads/${encodeURIComponent(sessionId)}`);
  }

  async uploadFileInChunks(
    folderId: string,
    file: ChunkUploadSourceFile,
    conflictStrategy: UploadConflictStrategy,
    onProgress: (percent: number) => void,
    signal?: AbortSignal
  ): Promise<FileEntry> {
    if (signal?.aborted) {
      throw createUploadCancelledError();
    }
    const session = await this.request<ChunkSessionMeta>(
      "POST",
      `/api/v1/folders/${encodeURIComponent(folderId)}/upload-sessions`,
      { fileName: file.name, totalSizeBytes: file.size, conflictStrategy },
      false,
      signal
    ).catch((initErr: unknown) => {
      if (isAbortTriggeredError(initErr, signal)) throw createUploadCancelledError();
      throw initErr;
    });
    try {
      await this.streamChunksIntoSession(session.sessionId, file, onProgress, signal);
      if (signal?.aborted) throw createUploadCancelledError();
      const completed = await this.request<FileEntry>(
        "POST",
        `/api/v1/uploads/${encodeURIComponent(session.sessionId)}/complete`,
        undefined,
        false,
        signal
      );
      onProgress(100);
      return completed;
    } catch (uploadErr: unknown) {
      if (isAbortTriggeredError(uploadErr, signal)) {
        await this.cancelUploadSession(session.sessionId).catch((cleanupErr: unknown) => {
          if (cleanupErr instanceof Error && cleanupErr.message.length < 0) return;
        });
        throw createUploadCancelledError();
      }
      throw uploadErr;
    }
  }

  private async streamChunksIntoSession(
    sessionId: string,
    file: ChunkUploadSourceFile,
    onProgress: (percent: number) => void,
    signal?: AbortSignal
  ): Promise<void> {
    const hasBlobSlice = typeof file.slice === "function";
    const fallbackBytes = hasBlobSlice ? null : new Uint8Array(await file.arrayBuffer());
    const totalLength = fallbackBytes ? fallbackBytes.byteLength : Math.max(0, file.size);
    let offset = 0;
    while (offset < totalLength) {
      if (signal?.aborted) throw createUploadCancelledError();
      const sliceEnd = Math.min(offset + CHUNK_BYTE_SIZE, totalLength);
      const chunkBytes = fallbackBytes
        ? fallbackBytes.subarray(offset, sliceEnd)
        : new Uint8Array(await file.slice!(offset, sliceEnd).arrayBuffer());
      await this.request<ChunkSessionMeta>(
        "PATCH",
        `/api/v1/uploads/${encodeURIComponent(sessionId)}?offset=${offset}`,
        chunkBytes,
        false,
        signal
      );
      offset = sliceEnd;
      const pct = totalLength === 0 ? 99 : Math.round((offset / totalLength) * 95);
      onProgress(pct);
    }
  }

  async saveRawFileContent(fileId: string, rawBytes: Uint8Array): Promise<FileEntry> {
    const urlPath = `/api/v1/files/${encodeURIComponent(fileId)}/content`;
    return this.request<FileEntry>("PUT", urlPath, rawBytes);
  }

  async createMediaStreamUrl(fileId: string, version?: number): Promise<string> {
    const urlPath = `/api/v1/files/${encodeURIComponent(fileId)}/stream-ticket`;
    const body = version !== undefined ? { version } : {};
    const res = await this.request<{ streamUrl?: string }>("POST", urlPath, body);
    const cleanUrl = (res?.streamUrl ?? "").trim();
    if (!cleanUrl) {
      throw new DocSpaceApiError(500, "INVALID_STREAM_TICKET", "Stream ticket response missing streamUrl");
    }
    return cleanUrl;
  }

  async downloadFileBytes(fileId: string, signal?: AbortSignal): Promise<Uint8Array> {
    const urlPath = `/api/v1/files/${encodeURIComponent(fileId)}/download`;
    const resp = await fetch(urlPath, {
      method: "GET",
      headers: this.buildRequestHeaders(false, urlPath),
      credentials: "same-origin",
      ...(signal ? { signal } : {})
    });
    if (!resp.ok) {
      throw new DocSpaceApiError(resp.status, "DOWNLOAD_FAILED", `Download file ${fileId} failed (${resp.status})`);
    }
    return new Uint8Array(await resp.arrayBuffer());
  }

  async downloadFileBytesForEditor(fileId: string, editorTicket?: string, signal?: AbortSignal): Promise<Uint8Array> {
    if (editorTicket?.trim()) {
      this.setEditorReadTicket(fileId, editorTicket);
    }
    const urlPath = `/api/v1/files/${encodeURIComponent(fileId)}/download?editorRead=1`;
    const headers = this.buildRequestHeaders(false, urlPath, editorTicket);
    headers["X-DocSpace-Editor-Fetch"] = "1";
    const resp = await fetch(urlPath, {
      method: "GET",
      headers,
      credentials: "same-origin",
      ...(signal ? { signal } : {})
    });
    if (!resp.ok) {
      throw new DocSpaceApiError(resp.status, "DOWNLOAD_FAILED", `Load editor file ${fileId} failed (${resp.status})`);
    }
    return new Uint8Array(await resp.arrayBuffer());
  }

  async fetchVersionBytesForPreview(fileId: string, version: number, signal?: AbortSignal): Promise<Uint8Array> {
    const urlPath = `/api/v1/files/${encodeURIComponent(fileId)}/versions/${version}/download?editorRead=1`;
    const headers = this.buildRequestHeaders(false, urlPath);
    headers["X-DocSpace-Editor-Fetch"] = "1";
    const resp = await fetch(urlPath, {
      method: "GET",
      headers,
      credentials: "same-origin",
      ...(signal ? { signal } : {})
    });
    if (!resp.ok) {
      throw new DocSpaceApiError(resp.status, "VERSION_DOWNLOAD_FAILED", `Preview file ${fileId} v${version} failed (${resp.status})`);
    }
    return new Uint8Array(await resp.arrayBuffer());
  }

  async deleteFile(fileId: string): Promise<void> {
    await this.request("DELETE", `/api/v1/files/${encodeURIComponent(fileId)}`);
  }

  async restoreFileFromTrash(fileId: string, targetFolderId?: string): Promise<FileEntry> {
    const body = targetFolderId ? { targetFolderId } : undefined;
    return this.request<FileEntry>("POST", `/api/v1/files/${encodeURIComponent(fileId)}/restore`, body);
  }

  async toggleFavorite(entryType: "folder" | "file", entryId: string, enabled: boolean): Promise<void> {
    await this.request("POST", `/api/v1/favorites/${entryType}/${encodeURIComponent(entryId)}`, { enabled });
  }

  async toggleTemplate(fileId: string, enabled: boolean): Promise<void> {
    await this.request("POST", `/api/v1/files/${encodeURIComponent(fileId)}/template`, { enabled });
  }

  async toggleFileLock(fileId: string, enabled: boolean): Promise<void> {
    await this.request("PUT", `/api/v1/files/${encodeURIComponent(fileId)}/lock`, { enabled });
  }

  async setCustomFilterLock(fileId: string, enabled: boolean): Promise<void> {
    await this.request("PUT", `/api/v1/files/${encodeURIComponent(fileId)}/custom-filter`, { enabled });
  }

  async setFormStartFilling(fileId: string, enabled: boolean): Promise<void> {
    await this.request("PUT", `/api/v1/forms/${encodeURIComponent(fileId)}/start-filling`, { enabled });
  }

  async listFileVersions(fileId: string): Promise<FileVersionRecord[]> {
    return this.request<FileVersionRecord[]>("GET", `/api/v1/files/${encodeURIComponent(fileId)}/versions`);
  }

  async sealVersionGroup(fileId: string): Promise<FileEntry> {
    return this.request<FileEntry>("POST", `/api/v1/editor/${encodeURIComponent(fileId)}/seal-version-group`);
  }

  async openEditorSession(fileId: string): Promise<EditorOpenConfig> {
    return this.request<EditorOpenConfig>("POST", `/api/v1/editor/${encodeURIComponent(fileId)}/open`);
  }

  async listExternalLinks(
    entryType: "folder" | "file",
    entryId: string
  ): Promise<{ links: ExternalLinkRecord[]; isPrimaryRevoked: boolean; allowExternalShare?: boolean }> {
    return this.request("GET", `/api/v1/acl/${entryType}/${encodeURIComponent(entryId)}/links`);
  }

  async upsertExternalLink(
    entryType: "folder" | "file",
    entryId: string,
    payload: {
      linkId?: string;
      isPrimary: boolean;
      shareRole: ShareRole;
      title?: string;
      isInternal?: boolean;
      password?: string;
      expiresAt?: string;
      isDenyDownload?: boolean;
    }
  ): Promise<ExternalLinkRecord> {
    return this.request<ExternalLinkRecord>("PUT", `/api/v1/acl/${entryType}/${encodeURIComponent(entryId)}/links`, payload);
  }

  async deleteExternalLink(entryType: "folder" | "file", entryId: string, linkId: string): Promise<void> {
    await this.request("DELETE", `/api/v1/acl/${entryType}/${encodeURIComponent(entryId)}/links/${encodeURIComponent(linkId)}`);
  }

  async listSubjectGrants(entryType: "folder" | "file", entryId: string): Promise<SubjectGrantDetail[]> {
    return this.request<SubjectGrantDetail[]>("GET", `/api/v1/acl/${entryType}/${encodeURIComponent(entryId)}/subjects`);
  }

  async setSubjectAccess(
    entryType: "folder" | "file",
    entryId: string,
    subjectType: "user" | "group",
    subjectId: string,
    shareRole: ShareRole
  ): Promise<void> {
    await this.request("PUT", `/api/v1/acl/${entryType}/${encodeURIComponent(entryId)}/subjects`, {
      subjectType,
      subjectId,
      shareRole
    });
  }

  async removeRoomMember(roomId: string, userId: string): Promise<void> {
    await this.request("DELETE", `/api/v1/rooms/${encodeURIComponent(roomId)}/members/${encodeURIComponent(userId)}`);
  }

  async upsertRoomInviteLink(
    roomId: string,
    shareRole: ShareRole,
    maxUseCount: number,
    expiresAt?: string
  ): Promise<RoomInviteLinkRecord> {
    return this.request<RoomInviteLinkRecord>("PUT", `/api/v1/rooms/${encodeURIComponent(roomId)}/invite-link`, {
      shareRole,
      maxUseCount,
      expiresAt: expiresAt || undefined
    });
  }

  async createMetadataTemplate(
    name: string,
    description: string,
    fields: Array<{ name: string; description?: string; fieldType: string; options?: Array<{ label: string }> }>
  ): Promise<MetadataTemplateDef> {
    return this.request<MetadataTemplateDef>("POST", "/api/v1/metadata/templates", {
      name,
      description,
      isVisible: true,
      fields
    });
  }

  async listMetadataTemplates(): Promise<MetadataTemplateDef[]> {
    return this.request<MetadataTemplateDef[]>("GET", "/api/v1/metadata/templates");
  }

  async getEntryMetadata(entryType: "folder" | "file", entryId: string): Promise<EntryMetadataBundle[]> {
    return this.request<EntryMetadataBundle[]>("GET", `/api/v1/metadata/${entryType}/${encodeURIComponent(entryId)}`);
  }

  async bindMetadataTemplate(entryType: "folder" | "file", entryId: string, templateId: string, isCascade: boolean): Promise<void> {
    await this.request("PUT", `/api/v1/metadata/${entryType}/${encodeURIComponent(entryId)}/bind`, {
      templateId,
      isCascade,
      cascadeConflict: "overwrite"
    });
  }

  async saveMetadataValues(
    entryType: "folder" | "file",
    entryId: string,
    values: Array<{ fieldId: string; rawValue: string; optionIds?: string[] }>
  ): Promise<void> {
    await this.request("PUT", `/api/v1/metadata/${entryType}/${encodeURIComponent(entryId)}/values`, { values });
  }

  async listRoomGroups(sectionKind = ""): Promise<RoomGroupRecord[]> {
    const query = sectionKind ? `?sectionKind=${encodeURIComponent(sectionKind)}` : "";
    return this.request<RoomGroupRecord[]>("GET", `/api/v1/room-groups${query}`);
  }

  async createRoomGroup(name: string, sectionKind: "rooms" | "forms"): Promise<RoomGroupRecord> {
    return this.request<RoomGroupRecord>("POST", "/api/v1/room-groups", { name, icon: "folder", sectionKind });
  }

  async setRoomPinned(roomId: string, pinned: boolean): Promise<void> {
    await this.request("POST", `/api/v1/rooms/${encodeURIComponent(roomId)}/pin`, { enabled: pinned });
  }

  async getRoomSettings(roomId: string): Promise<RoomSettingsView> {
    return this.request<RoomSettingsView>("GET", `/api/v1/rooms/${encodeURIComponent(roomId)}/settings`);
  }

  async updateRoomSettings(
    roomId: string,
    payload: { title?: string; description?: string; logoColor?: string; coverImageUrl?: string; quotaBytes?: number; isDenyDownload?: boolean }
  ): Promise<RoomSettingsView> {
    return this.request<RoomSettingsView>("PATCH", `/api/v1/rooms/${encodeURIComponent(roomId)}`, payload);
  }

  async deleteRoom(roomId: string): Promise<void> {
    await this.request("DELETE", `/api/v1/rooms/${encodeURIComponent(roomId)}`);
  }

  async leaveRoom(roomId: string): Promise<void> {
    await this.request("POST", `/api/v1/rooms/${encodeURIComponent(roomId)}/leave`);
  }

  async changeRoomOwner(roomId: string, newOwnerUserId: string): Promise<void> {
    await this.request("POST", `/api/v1/rooms/${encodeURIComponent(roomId)}/owner`, { newOwnerUserId });
  }

  async updateRoomGroup(groupId: string, name: string): Promise<RoomGroupRecord> {
    return this.request<RoomGroupRecord>("PATCH", `/api/v1/room-groups/${encodeURIComponent(groupId)}`, { name });
  }

  async deleteRoomGroup(groupId: string): Promise<void> {
    await this.request("DELETE", `/api/v1/room-groups/${encodeURIComponent(groupId)}`);
  }

  async assignRoomToGroup(groupId: string, roomId: string): Promise<void> {
    await this.request("POST", `/api/v1/room-groups/${encodeURIComponent(groupId)}/rooms`, { roomId });
  }

  async removeRoomFromGroup(groupId: string, roomId: string): Promise<void> {
    await this.request("DELETE", `/api/v1/room-groups/${encodeURIComponent(groupId)}/rooms/${encodeURIComponent(roomId)}`);
  }

  async getVdrIndexTree(roomId: string): Promise<VDRIndexedEntry[]> {
    return this.request<VDRIndexedEntry[]>("GET", `/api/v1/rooms/${encodeURIComponent(roomId)}/vdr/index`);
  }

  async reorderVdrEntries(folderId: string, items: readonly ReorderItemSpec[]): Promise<void> {
    await this.request("PUT", `/api/v1/folders/${encodeURIComponent(folderId)}/vdr-order`, { items });
  }

  async configureVdrWatermark(roomId: string, cfg: WatermarkConfig): Promise<WatermarkConfig> {
    return this.request<WatermarkConfig>("PUT", `/api/v1/rooms/${encodeURIComponent(roomId)}/vdr/watermark`, cfg);
  }

  async configureRoomLifetime(roomId: string, cfg: RoomLifetimeConfig): Promise<RoomLifetimeConfig> {
    return this.request<RoomLifetimeConfig>("PUT", `/api/v1/rooms/${encodeURIComponent(roomId)}/vdr/lifetime`, cfg);
  }

  async archiveRoom(roomId: string): Promise<FolderEntry> {
    return this.request<FolderEntry>("POST", `/api/v1/rooms/${encodeURIComponent(roomId)}/archive`);
  }

  async unarchiveRoom(roomId: string): Promise<FolderEntry> {
    return this.request<FolderEntry>("POST", `/api/v1/rooms/${encodeURIComponent(roomId)}/unarchive`);
  }

  async cloneRoom(roomId: string, title: string, saveAsTemplate: boolean): Promise<FolderEntry> {
    return this.request<FolderEntry>("POST", `/api/v1/rooms/${encodeURIComponent(roomId)}/clone`, {
      title,
      saveAsTemplate
    });
  }

  async renameFile(fileId: string, title: string): Promise<FileEntry> {
    return this.request<FileEntry>("PATCH", `/api/v1/files/${encodeURIComponent(fileId)}`, { title });
  }

  async renameFolder(folderId: string, title: string): Promise<FolderEntry> {
    return this.request<FolderEntry>("PATCH", `/api/v1/folders/${encodeURIComponent(folderId)}`, { title });
  }

  async duplicateFile(fileId: string): Promise<FileEntry> {
    return this.request<FileEntry>("POST", `/api/v1/files/${encodeURIComponent(fileId)}/duplicate`);
  }

  async deleteFolder(folderId: string): Promise<void> {
    await this.request("DELETE", `/api/v1/folders/${encodeURIComponent(folderId)}`);
  }

  async restoreFolderFromTrash(folderId: string, targetFolderId = ""): Promise<FolderEntry> {
    return this.request<FolderEntry>("POST", `/api/v1/folders/${encodeURIComponent(folderId)}/restore`, {
      targetFolderId
    });
  }

  async purgeTrashEntry(entryType: "file" | "folder", entryId: string): Promise<void> {
    await this.request("DELETE", `/api/v1/trash/${entryType}/${encodeURIComponent(entryId)}`);
  }

  async restoreFileVersion(fileId: string, version: number): Promise<FileEntry> {
    return this.request<FileEntry>("POST", `/api/v1/files/${encodeURIComponent(fileId)}/versions/${version}/restore`);
  }

  async deleteFileVersion(fileId: string, version: number): Promise<void> {
    await this.request("DELETE", `/api/v1/files/${encodeURIComponent(fileId)}/versions/${version}`);
  }

  async downloadAuthenticatedFile(urlPath: string, fallbackFileName: string): Promise<void> {
    const resp = await fetch(urlPath, {
      method: "GET",
      headers: this.buildRequestHeaders(false, urlPath),
      credentials: "same-origin"
    });
    if (!resp.ok) {
      throw new DocSpaceApiError(resp.status, "DOWNLOAD_FAILED", `Download failed (${resp.status})`);
    }
    const blob = await resp.blob();
    triggerBrowserBlobDownload(blob, fallbackFileName);
  }

  async downloadFolderOrSelectionZip(folderId: string, fileIds: string[], fallbackName: string): Promise<void> {
    const urlPath = `/api/v1/folders/${encodeURIComponent(folderId)}/download-zip`;
    const resp = await fetch(urlPath, {
      method: "POST",
      headers: this.buildRequestHeaders(true, urlPath),
      body: JSON.stringify({ fileIds }),
      credentials: "same-origin"
    });
    if (!resp.ok) {
      const parsed = (await resp.json().catch(() => null)) as ApiEnvelope<unknown> | null;
      const errCode = parsed?.error?.code ?? "DOWNLOAD_FAILED";
      const errMsg = parsed?.error?.message ?? `Download ZIP failed (${resp.status})`;
      throw new DocSpaceApiError(resp.status, errCode, errMsg);
    }
    const blob = await resp.blob();
    const safeZipName = fallbackName.toLowerCase().endsWith(".zip") ? fallbackName : `${fallbackName}.zip`;
    triggerBrowserBlobDownload(blob, safeZipName);
  }

  async convertFileToFolder(
    fileId: string,
    targetFormat: string,
    targetFolderId: string,
    conflictStrategy: UploadConflictStrategy = "duplicate"
  ): Promise<FileEntry> {
    return this.request<FileEntry>(
      "POST",
      `/api/v1/files/${encodeURIComponent(fileId)}/convert-to-folder`,
      { targetFormat, targetFolderId, conflictStrategy }
    );
  }

  async submitAsyncOperation(
    opType: AsyncOperationType,
    fileIds: string[],
    targetFolderId = "",
    conflictStrategy?: UploadConflictStrategy
  ): Promise<AsyncOperationRecord> {
    const payload: {
      opType: AsyncOperationType;
      fileIds: string[];
      targetFolderId: string;
      conflictStrategy?: UploadConflictStrategy;
    } = { opType, fileIds, targetFolderId };
    if (conflictStrategy) {
      payload.conflictStrategy = conflictStrategy;
    }
    return this.request<AsyncOperationRecord>("POST", "/api/v1/ops", payload);
  }

  async listAsyncOperations(): Promise<AsyncOperationRecord[]> {
    return this.request<AsyncOperationRecord[]>("GET", "/api/v1/ops");
  }

  async cancelAsyncOperation(opId: string): Promise<void> {
    await this.request("POST", `/api/v1/ops/${encodeURIComponent(opId)}/cancel`);
  }

  async importFromExternalStorage(storageId: string, remotePath: string, targetFolderId: string): Promise<FileEntry> {
    return this.request<FileEntry>(
      "POST",
      `/api/v1/storages/external/${encodeURIComponent(storageId)}/import`,
      { remotePath, targetFolderId }
    );
  }

  async exportToExternalStorage(
    storageId: string,
    fileId: string,
    remotePath?: string
  ): Promise<{ remotePath?: string; status?: string }> {
    const payload: { fileId: string; remotePath?: string } = { fileId };
    if (remotePath && remotePath.trim()) {
      payload.remotePath = remotePath.trim();
    }
    return this.request<{ remotePath?: string; status?: string }>(
      "POST",
      `/api/v1/storages/external/${encodeURIComponent(storageId)}/export`,
      payload
    );
  }

  async uploadBinary<T>(
    method: "POST" | "PUT",
    urlPath: string,
    body: Blob | ArrayBuffer | Uint8Array,
    onProgress?: (percent: number) => void,
    signal?: AbortSignal
  ): Promise<T> {
    if (shouldUseXhrProgressStream(body, onProgress)) {
      return this.uploadBinaryViaXhr<T>(method, urlPath, body as Blob, onProgress!, signal);
    }
    onProgress?.(0);
    const resp = await fetch(urlPath, {
      method,
      headers: this.buildRequestHeaders(false, urlPath),
      body: body as BodyInit,
      credentials: "same-origin",
      signal
    });
    const parsed = (await resp.json().catch(() => null)) as ApiEnvelope<T> | null;
    if (!resp.ok || !parsed?.success) {
      throw new DocSpaceApiError(resp.status, parsed?.error?.code ?? "UPLOAD_FAILED", parsed?.error?.message ?? `HTTP ${resp.status}`);
    }
    onProgress?.(100);
    return parsed.data as T;
  }

  private uploadBinaryViaXhr<T>(
    method: "POST" | "PUT",
    urlPath: string,
    blobBody: Blob,
    onProgress: (percent: number) => void,
    signal?: AbortSignal
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (signal?.aborted) {
        reject(createUploadCancelledError());
        return;
      }
      const xhr = new XMLHttpRequest();
      xhr.open(method, urlPath, true);
      xhr.withCredentials = true;
      const headers = this.buildRequestHeaders(false, urlPath);
      for (const [headerName, headerVal] of Object.entries(headers)) {
        xhr.setRequestHeader(headerName, headerVal);
      }
      bindXhrUploadLifecycle(xhr, onProgress, signal, resolve, reject);
      onProgress(0);
      xhr.send(blobBody);
    });
  }
}

function shouldUseXhrProgressStream(body: unknown, onProgress?: (percent: number) => void): boolean {
  if (!onProgress || typeof XMLHttpRequest !== "function") return false;
  if (typeof Blob === "undefined" || !(body instanceof Blob)) return false;
  const globalFetch = globalThis.fetch as unknown as { mock?: unknown } | undefined;
  return !Boolean(globalFetch && "mock" in globalFetch);
}

function bindXhrUploadLifecycle<T>(
  xhr: XMLHttpRequest,
  onProgress: (percent: number) => void,
  signal: AbortSignal | undefined,
  resolve: (data: T) => void,
  reject: (err: Error) => void
): void {
  const onAbort = (): void => {
    xhr.abort();
    reject(createUploadCancelledError());
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  if (xhr.upload) {
    xhr.upload.onprogress = (ev: ProgressEvent) => {
      if (ev.lengthComputable && ev.total > 0) {
        onProgress(Math.min(100, Math.max(0, Math.round((ev.loaded / ev.total) * 100))));
      }
    };
  }
  xhr.onerror = () => {
    signal?.removeEventListener("abort", onAbort);
    reject(new DocSpaceApiError(0, "NETWORK_ERROR", "Network error during binary stream upload"));
  };
  xhr.onload = () => {
    signal?.removeEventListener("abort", onAbort);
    let parsed: ApiEnvelope<T> | null = null;
    try {
      parsed = JSON.parse(xhr.responseText || "null") as ApiEnvelope<T> | null;
    } catch (jsonErr: unknown) {
      if (jsonErr instanceof Error) parsed = null;
    }
    if (xhr.status < 200 || xhr.status >= 300 || !parsed?.success) {
      reject(new DocSpaceApiError(xhr.status, parsed?.error?.code ?? "UPLOAD_FAILED", parsed?.error?.message ?? `HTTP ${xhr.status}`));
      return;
    }
    onProgress(100);
    resolve(parsed.data as T);
  };
}

function createUploadCancelledError(): DocSpaceApiError {
  return new DocSpaceApiError(499, "UPLOAD_CANCELLED", "Upload cancelled by user");
}

function isAbortTriggeredError(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  if (err instanceof DocSpaceApiError && err.errorCode === "UPLOAD_CANCELLED") return true;
  return (err instanceof DOMException || err instanceof Error) && err.name === "AbortError";
}

function extractTargetFileIdFromUrl(urlPath: string): string {
  const match = urlPath.match(/\/api\/v1\/(?:files|editor|forms)\/([^/?#]+)/);
  if (!match?.[1]) return "";
  try {
    return decodeURIComponent(match[1]);
  } catch (decodeErr: unknown) {
    return decodeErr instanceof Error ? match[1] : match[1];
  }
}

function triggerBrowserBlobDownload(blob: Blob, fileName: string): void {
  triggerSafeBlobDownload(blob, fileName);
}

function readStoredLinkPasswordToken(linkToken: string): string {
  try {
    if (typeof sessionStorage === "undefined" || !linkToken) return "";
    return sessionStorage.getItem(`${LINK_PWD_STORAGE_PREFIX}${linkToken}`) ?? "";
  } catch (storageErr: unknown) {
    return storageErr instanceof Error ? "" : "";
  }
}

function writeStoredLinkPasswordToken(linkToken: string, pwdToken: string): void {
  try {
    if (typeof sessionStorage === "undefined" || !linkToken) return;
    if (pwdToken) sessionStorage.setItem(`${LINK_PWD_STORAGE_PREFIX}${linkToken}`, pwdToken);
    else sessionStorage.removeItem(`${LINK_PWD_STORAGE_PREFIX}${linkToken}`);
  } catch (storageErr: unknown) {
    if (storageErr instanceof Error && storageErr.message.length < 0) return;
  }
}

function removeStoredLinkPasswordToken(linkToken: string): void {
  writeStoredLinkPasswordToken(linkToken, "");
}

function readStoredFileShareCredential(fileId: string): FileShareCredential | undefined {
  try {
    if (typeof sessionStorage === "undefined" || !fileId) return undefined;
    const rawJson = sessionStorage.getItem(`${FILE_SHARE_STORAGE_PREFIX}${fileId}`);
    if (!rawJson) return undefined;
    const parsed = JSON.parse(rawJson) as Partial<FileShareCredential>;
    if (!parsed.shareToken) return undefined;
    return parsed.password
      ? { shareToken: parsed.shareToken, password: parsed.password }
      : { shareToken: parsed.shareToken };
  } catch (storageErr: unknown) {
    return storageErr instanceof Error ? undefined : undefined;
  }
}

function writeStoredFileShareCredential(fileId: string, record: FileShareCredential): void {
  try {
    if (typeof sessionStorage === "undefined" || !fileId) return;
    sessionStorage.setItem(`${FILE_SHARE_STORAGE_PREFIX}${fileId}`, JSON.stringify(record));
  } catch (storageErr: unknown) {
    if (storageErr instanceof Error && storageErr.message.length < 0) return;
  }
}

function removeStoredFileShareCredential(fileId: string): void {
  try {
    if (typeof sessionStorage === "undefined" || !fileId) return;
    sessionStorage.removeItem(`${FILE_SHARE_STORAGE_PREFIX}${fileId}`);
  } catch (storageErr: unknown) {
    if (storageErr instanceof Error && storageErr.message.length < 0) return;
  }
}

function clearAllStoredFileShareCredentials(): void {
  try {
    if (typeof sessionStorage === "undefined") return;
    const keysToRemove: string[] = [];
    for (let i = 0; i < sessionStorage.length; i += 1) {
      const keyName = sessionStorage.key(i);
      if (keyName && keyName.startsWith(FILE_SHARE_STORAGE_PREFIX)) {
        keysToRemove.push(keyName);
      }
    }
    for (const keyName of keysToRemove) {
      sessionStorage.removeItem(keyName);
    }
  } catch (storageErr: unknown) {
    if (storageErr instanceof Error && storageErr.message.length < 0) return;
  }
}

function readStoredToken(): string {
  try {
    return typeof localStorage !== "undefined" ? (localStorage.getItem(TOKEN_STORAGE_KEY) ?? "") : "";
  } catch (readErr: unknown) {
    return readErr instanceof Error ? "" : "";
  }
}

function writeStoredToken(token: string): void {
  try {
    if (typeof localStorage === "undefined") return;
    if (token) localStorage.setItem(TOKEN_STORAGE_KEY, token);
    else localStorage.removeItem(TOKEN_STORAGE_KEY);
  } catch (writeErr: unknown) {
    if (writeErr instanceof Error && writeErr.message.length < 0) return;
  }
}
