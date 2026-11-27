import { getLocale, t } from "../i18n/core";
import { createStandardModalShell } from "./adminModals";
import type { DocSpaceApiClient } from "./apiClient";
import { notifyRequestError, showDocSpaceToast } from "./floatingProgress";
import type { FileEntry } from "./types";

export interface MountedPluginDto {
  id: string;
  pluginKey: string;
  name: string;
  version: string;
  description: string;
  entryUrl: string;
  mountPoint: string;
  isEnabled: boolean;
}

export interface MountedExternalStorageDto {
  id: string;
  provider: string;
  name: string;
  endpointUrl: string;
  bucketOrPath: string;
  isEnabled: boolean;
  lastStatus: string;
}

interface BrowseStorageEntryDto {
  name: string;
  path: string;
  isDirectory: boolean;
  sizeBytes: number;
}

interface BrowseStorageRespDto {
  provider: string;
  path: string;
  status: string;
  entries: BrowseStorageEntryDto[];
}

interface ExternalBrowserContext {
  api: DocSpaceApiClient;
  storageId: string;
  currentWritableFolderId: string;
  requestSeq: number;
  onImportedFile?: (file: FileEntry) => void;
}

const activePluginDisposers = new Map<string, () => void>();
const activeExternalExportLocks = new Set<string>();

export function formatExternalStorageByteSize(rawBytes: number): string {
  const safeBytes = Number.isFinite(rawBytes) ? Math.max(0, rawBytes) : 0;
  if (safeBytes < 1024) return `${Math.round(safeBytes)} B`;
  if (safeBytes < 1024 * 1024) return `${(safeBytes / 1024).toFixed(1)} KB`;
  if (safeBytes < 1024 * 1024 * 1024) return `${(safeBytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(safeBytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function buildStorageBreadcrumbSegments(subPath: string): Array<{ label: string; targetPath: string }> {
  const segments: Array<{ label: string; targetPath: string }> = [
    { label: t("docspace.r13.storageRootCrumb"), targetPath: "" }
  ];
  const parts = subPath.split("/").map((part) => part.trim()).filter(Boolean);
  let accumPath = "";
  for (const part of parts) {
    accumPath = accumPath ? `${accumPath}/${part}` : part;
    segments.push({ label: part, targetPath: accumPath });
  }
  return segments;
}

function trStorageText(key: string, zhText: string, enText: string, params?: Readonly<Record<string, string | number>>): string {
  const val = t(key, params);
  if (val !== key) return val;
  const raw = getLocale() === "en-US" ? enText : zhText;
  return params ? raw.replace(/\{([A-Za-z0-9_]+)\}/g, (full, tok: string) => (tok in params ? String(params[tok]) : full)) : raw;
}

export function parsePluginOrigin(entryUrl: string): string {
  try {
    const parsed = new URL(entryUrl.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
    return parsed.origin;
  } catch (urlErr: unknown) {
    return urlErr instanceof Error ? "" : "";
  }
}

function hasOpaquePluginSandbox(iframe: HTMLIFrameElement): boolean {
  const sandboxAttr = iframe.getAttribute("sandbox");
  if (sandboxAttr === null) return false;
  return !/\ballow-same-origin\b/i.test(sandboxAttr);
}

export function resolvePluginPostMessageTargetOrigin(
  expectedOrigin: string,
  msgOrigin: string,
  iframe: HTMLIFrameElement
): string {
  if (!expectedOrigin) return "";
  if (msgOrigin === expectedOrigin) return expectedOrigin;
  if (msgOrigin === "null" && hasOpaquePluginSandbox(iframe)) return "*";
  return "";
}

export function disposePluginModalByElement(backdropEl: HTMLElement): boolean {
  const pluginId = backdropEl.dataset.pluginId || backdropEl.dataset.dsPluginId || "";
  const dispose = pluginId ? activePluginDisposers.get(pluginId) : undefined;
  if (dispose) {
    dispose();
    return true;
  }
  const cleanupModal = (backdropEl as HTMLElement & { __dsCleanupModal?: () => void }).__dsCleanupModal;
  if (typeof cleanupModal === "function") {
    cleanupModal();
    backdropEl.remove();
    return true;
  }
  if (!pluginId) return false;
  backdropEl.remove();
  return true;
}

export function closePluginModalsIfDisabled(activePluginIds?: Iterable<string>): void {
  const allowedIds = activePluginIds ? new Set(activePluginIds) : new Set<string>();
  for (const [pluginId, dispose] of [...activePluginDisposers.entries()]) {
    if (!allowedIds.has(pluginId)) {
      dispose();
    }
  }
  if (typeof document === "undefined") return;
  document.querySelectorAll<HTMLElement>(".ds-modal-backdrop[data-plugin-id], .ds-modal-backdrop[data-ds-plugin-id]").forEach((el) => {
    const pid = el.dataset.pluginId || el.dataset.dsPluginId || "";
    if (!allowedIds.has(pid)) {
      disposePluginModalByElement(el);
    }
  });
}

export function openPluginSandboxModal(plugin: MountedPluginDto, contextId = ""): void {
  const cleanUrl = plugin.entryUrl.trim();
  if (!parsePluginOrigin(cleanUrl)) return;
  const existingDispose = activePluginDisposers.get(plugin.id);
  if (existingDispose) existingDispose();

  const { backdrop, modal, closeBtn } = createStandardModalShell(`${plugin.name} (v${plugin.version})`, {
    widthPx: 820,
    closeOnBackdrop: false
  });
  backdrop.dataset.pluginId = plugin.id;
  backdrop.dataset.dsPluginId = plugin.id;
  backdrop.dataset.dsPluginEntryUrl = cleanUrl;
  modal.dataset.pluginId = plugin.id;
  const iframe = buildSandboxedPluginIframe(cleanUrl, contextId);
  const disposeModal = registerPluginMessageBridge(plugin, contextId, iframe, backdrop);
  (backdrop as HTMLElement & { __dsCleanupModal?: () => void }).__dsCleanupModal = disposeModal;
  closeBtn.addEventListener("click", disposeModal);
  backdrop.addEventListener("click", (ev) => {
    if (ev.target === backdrop) disposeModal();
  });
  modal.appendChild(iframe);
  queueMicrotask(() => closeBtn.focus());
}

function buildSandboxedPluginIframe(entryUrl: string, contextId: string): HTMLIFrameElement {
  const iframe = document.createElement("iframe");
  const sep = entryUrl.includes("?") ? "&" : "?";
  iframe.src = `${entryUrl}${sep}locale=${encodeURIComponent(getLocale())}&contextId=${encodeURIComponent(contextId)}`;
  iframe.setAttribute("sandbox", "allow-scripts allow-forms allow-popups");
  iframe.referrerPolicy = "no-referrer";
  iframe.style.cssText = "width:100%;height:68vh;border:1px solid var(--ds-rule);border-radius:6px;background:var(--ds-paper);";
  return iframe;
}

function registerPluginMessageBridge(
  plugin: MountedPluginDto,
  contextId: string,
  iframe: HTMLIFrameElement,
  backdrop: HTMLElement
): () => void {
  const expectedOrigin = parsePluginOrigin(plugin.entryUrl);
  let isDisposed = false;
  const onEscKey = (ev: KeyboardEvent): void => {
    if (ev.key !== "Escape") return;
    ev.preventDefault();
    ev.stopPropagation();
    dispose();
  };
  const messageHandler = (msgEv: MessageEvent<unknown>): void => {
    if (!iframe.contentWindow || msgEv.source !== iframe.contentWindow) return;
    const targetOrigin = resolvePluginPostMessageTargetOrigin(expectedOrigin, msgEv.origin, iframe);
    if (!targetOrigin) return;
    const msgType = extractPluginMessageType(msgEv.data);
    if (msgType === "plugin:ready") {
      iframe.contentWindow.postMessage(
        { type: "docspace:plugin-context", pluginId: plugin.id, pluginKey: plugin.pluginKey, locale: getLocale(), contextId },
        targetOrigin
      );
    } else if (msgType === "plugin:close") {
      dispose();
    }
  };
  function dispose(): void {
    if (isDisposed) return;
    isDisposed = true;
    activePluginDisposers.delete(plugin.id);
    window.removeEventListener("message", messageHandler);
    document.removeEventListener("keydown", onEscKey, true);
    iframe.src = "about:blank";
    backdrop.remove();
  }
  window.addEventListener("message", messageHandler);
  document.addEventListener("keydown", onEscKey, true);
  activePluginDisposers.set(plugin.id, dispose);
  return dispose;
}

function extractPluginMessageType(rawData: unknown): string {
  if (!rawData || typeof rawData !== "object") return "";
  const rec = rawData as Record<string, unknown>;
  if (typeof rec.type === "string") return rec.type;
  if (typeof rec.action === "string") return rec.action;
  return "";
}

export function buildMountedExternalStoragesStrip(
  api: DocSpaceApiClient,
  storages: readonly MountedExternalStorageDto[],
  currentWritableFolderId = "",
  onImportedFile?: (file: FileEntry) => void
): HTMLElement | null {
  const enabled = storages.filter((st) => st.isEnabled);
  if (enabled.length === 0) return null;
  const bar = document.createElement("div");
  bar.className = "ds-room-groups-bar";
  for (const st of enabled) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "ds-filter-pill";
    btn.textContent = `☁ ${st.name} (${st.provider.toUpperCase()})`;
    btn.addEventListener("click", () => {
      void openExternalStorageBrowserModal(api, st, currentWritableFolderId, onImportedFile);
    });
    bar.appendChild(btn);
  }
  return bar;
}

export async function openExternalStorageBrowserModal(
  api: DocSpaceApiClient,
  storage: MountedExternalStorageDto,
  currentWritableFolderId = "",
  onImportedFile?: (file: FileEntry) => void
): Promise<void> {
  const titleText = `☁ ${storage.name} (${storage.provider.toUpperCase()})`;
  const { backdrop, modal, closeBtn } = createStandardModalShell(titleText, { widthPx: 640, closeOnBackdrop: true });
  const cleanWritableId = currentWritableFolderId.trim();
  if (!cleanWritableId) {
    const roBanner = Object.assign(document.createElement("div"), {
      className: "ds-muted-hint ds-storage-readonly-hint",
      textContent: t("docspace.r9.storageReadonlyHint")
    });
    modal.appendChild(roBanner);
  }
  const body = Object.assign(document.createElement("div"), { className: "ds-list-stack" });
  const footer = Object.assign(document.createElement("div"), { className: "ds-modal-actions" });
  const footerCloseBtn = Object.assign(document.createElement("button"), {
    type: "button" as const,
    className: "ds-btn ds-btn-ghost",
    textContent: t("docspace.r7.previewClose")
  });
  footerCloseBtn.addEventListener("click", () => backdrop.remove());
  footer.appendChild(footerCloseBtn);
  modal.append(body, footer);
  queueMicrotask(() => closeBtn.focus());
  const ctx: ExternalBrowserContext = {
    api,
    storageId: storage.id,
    currentWritableFolderId: cleanWritableId,
    requestSeq: 0,
    onImportedFile
  };
  await loadExternalStorageDirectory(ctx, "", body);
}

async function hasRemoteSameNameConflict(api: DocSpaceApiClient, storageId: string, fileTitle: string): Promise<boolean> {
  const cleanTitle = fileTitle.trim();
  if (!cleanTitle) return false;
  const browseUrl = `/api/v1/storages/external/${encodeURIComponent(storageId)}/browse?path=`;
  const resp = await api.request<BrowseStorageRespDto>("GET", browseUrl).catch(() => null);
  if (!resp || !Array.isArray(resp.entries)) return false;
  return resp.entries.some((entry) => !entry.isDirectory && entry.name === cleanTitle);
}

function confirmExternalExportOverwriteModal(storageName: string, fileTitle: string): Promise<boolean> {
  if (typeof document === "undefined") return Promise.resolve(true);
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (confirmed: boolean): void => {
      if (settled) return;
      settled = true;
      document.removeEventListener("keydown", onEsc, true);
      backdrop.remove();
      resolve(confirmed);
    };
    const onEsc = (ev: KeyboardEvent): void => {
      if (ev.key === "Escape") finish(false);
    };
    const { backdrop, modal, closeBtn } = createStandardModalShell(t("docspace.r13.exportConflictTitle"), {
      widthPx: 440,
      closeOnBackdrop: false
    });
    const desc = Object.assign(document.createElement("p"), {
      className: "ds-acl-sub",
      textContent: t("docspace.r13.exportConflictDesc", { storage: storageName, title: fileTitle })
    });
    const actions = Object.assign(document.createElement("div"), { className: "ds-modal-actions" });
    const cancelBtn = Object.assign(document.createElement("button"), {
      type: "button" as const,
      className: "ds-btn ds-btn-ghost",
      textContent: t("docspace.actions.cancel")
    });
    const confirmBtn = Object.assign(document.createElement("button"), {
      type: "button" as const,
      className: "ds-btn ds-btn-danger",
      textContent: t("docspace.r13.exportConflictConfirmBtn")
    });
    closeBtn.addEventListener("click", () => finish(false));
    cancelBtn.addEventListener("click", () => finish(false));
    confirmBtn.addEventListener("click", () => finish(true));
    document.addEventListener("keydown", onEsc, true);
    actions.append(cancelBtn, confirmBtn);
    modal.append(desc, actions);
    queueMicrotask(() => confirmBtn.focus());
  });
}

export async function exportFileToExternalStorage(
  api: DocSpaceApiClient,
  file: FileEntry,
  storage: MountedExternalStorageDto
): Promise<void> {
  const lockKey = `${storage.id}:${file.id}`;
  if (activeExternalExportLocks.has(lockKey)) {
    showDocSpaceToast(t("docspace.r13.exportStorageBusyHint"), false);
    return;
  }
  activeExternalExportLocks.add(lockKey);
  try {
    const hasConflict = await hasRemoteSameNameConflict(api, storage.id, file.title);
    if (hasConflict) {
      const confirmed = await confirmExternalExportOverwriteModal(storage.name, file.title);
      if (!confirmed) return;
    }
    showDocSpaceToast(t("docspace.r13.exportStorageProgressToast", { title: file.title, storage: storage.name }), false);
    await api.exportToExternalStorage(storage.id, file.id, file.title);
    showDocSpaceToast(
      trStorageText(
        "docspace.r6.exportToStorageSuccess",
        "已同步「{title}」至外部存储 {storage}",
        "Synced \"{title}\" to {storage}",
        { title: file.title, storage: storage.name }
      ),
      false
    );
  } finally {
    activeExternalExportLocks.delete(lockKey);
  }
}

async function loadExternalStorageDirectory(
  ctx: ExternalBrowserContext,
  subPath: string,
  body: HTMLElement
): Promise<void> {
  const currentSeq = ++ctx.requestSeq;
  body.innerHTML = "";
  const loadingEl = Object.assign(document.createElement("div"), {
    className: "ds-stage-loading",
    textContent: t("docspace.admin.loadingSectionHint")
  });
  body.appendChild(loadingEl);

  const url = `/api/v1/storages/external/${encodeURIComponent(ctx.storageId)}/browse?path=${encodeURIComponent(subPath)}`;
  try {
    const resp = await ctx.api.request<BrowseStorageRespDto>("GET", url);
    if (currentSeq !== ctx.requestSeq || !body.isConnected) return;
    body.innerHTML = "";
    appendStorageBreadcrumbRow(ctx, subPath, resp.status, body);
    if (resp.entries.length === 0) {
      const empty = Object.assign(document.createElement("div"), {
        className: "ds-section-empty-box",
        textContent: `${t("docspace.actions.emptyFolderTitle")} (${resp.status})`
      });
      body.appendChild(empty);
      return;
    }
    for (const item of resp.entries) {
      body.appendChild(buildExternalStorageEntryRow(ctx, item, body));
    }
  } catch (err: unknown) {
    if (currentSeq !== ctx.requestSeq || !body.isConnected) return;
    notifyRequestError(err);
    renderExternalStorageErrorCard(ctx, subPath, body, err);
  }
}

function renderExternalStorageErrorCard(
  ctx: ExternalBrowserContext,
  subPath: string,
  body: HTMLElement,
  err: unknown
): void {
  body.innerHTML = "";
  const card = Object.assign(document.createElement("div"), {
    className: "ds-section-empty-box ds-storage-error-card"
  });
  const errMsg = err instanceof Error && err.message ? err.message : t("docspace.admin.operationFailed");
  const msgEl = Object.assign(document.createElement("p"), {
    className: "ds-auth-error",
    textContent: errMsg
  });
  const retryBtn = Object.assign(document.createElement("button"), {
    type: "button" as const,
    className: "ds-btn ds-btn-secondary ds-btn-xs",
    textContent: t("docspace.r9.storageRetryBtn")
  });
  retryBtn.dataset.storageRetry = "1";
  retryBtn.addEventListener("click", () => {
    void loadExternalStorageDirectory(ctx, subPath, body);
  });
  card.append(msgEl, retryBtn);
  body.appendChild(card);
}

function bindExternalDirectoryRowEvents(
  row: HTMLElement,
  ctx: ExternalBrowserContext,
  targetPath: string,
  body: HTMLElement
): void {
  row.style.cursor = "pointer";
  row.tabIndex = 0;
  row.setAttribute("role", "button");
  row.setAttribute("aria-selected", "false");
  const enterDir = (): void => {
    row.setAttribute("aria-selected", "true");
    void loadExternalStorageDirectory(ctx, targetPath, body);
  };
  row.addEventListener("click", enterDir);
  row.addEventListener("keydown", (ev: KeyboardEvent) => {
    if (ev.target !== row) return;
    if (ev.key === "Enter" || ev.key === " ") {
      ev.preventDefault();
      enterDir();
    }
  });
}

function buildExternalStorageDownloadButton(ctx: ExternalBrowserContext, item: BrowseStorageEntryDto): HTMLButtonElement {
  const dlBtn = Object.assign(document.createElement("button"), {
    type: "button" as const,
    className: "ds-btn ds-btn-ghost ds-btn-xs",
    textContent: t("docspace.actions.download")
  });
  dlBtn.addEventListener("click", () => {
    if (dlBtn.disabled) return;
    dlBtn.disabled = true;
    const dlUrl = `/api/v1/storages/external/${encodeURIComponent(ctx.storageId)}/browse?path=${encodeURIComponent(item.path)}&download=1`;
    void ctx.api.downloadAuthenticatedFile(dlUrl, item.name).catch(notifyRequestError).finally(() => { dlBtn.disabled = false; });
  });
  return dlBtn;
}

function buildExternalStorageEntryRow(
  ctx: ExternalBrowserContext,
  item: BrowseStorageEntryDto,
  body: HTMLElement
): HTMLElement {
  const row = Object.assign(document.createElement("div"), { className: "ds-kv-row" });
  const label = document.createElement("span");
  label.textContent = item.isDirectory
    ? `📁 ${item.name}`
    : `📄 ${item.name} (${formatExternalStorageByteSize(item.sizeBytes)})`;
  row.appendChild(label);
  if (item.isDirectory) {
    bindExternalDirectoryRowEvents(row, ctx, item.path, body);
    return row;
  }
  const actions = Object.assign(document.createElement("div"), { className: "ds-toolbar-group" });
  if (ctx.currentWritableFolderId) {
    actions.appendChild(buildImportExternalFileButton(ctx, item));
  }
  actions.appendChild(buildExternalStorageDownloadButton(ctx, item));
  row.appendChild(actions);
  return row;
}

function buildImportExternalFileButton(ctx: ExternalBrowserContext, item: BrowseStorageEntryDto): HTMLButtonElement {
  const impBtn = Object.assign(document.createElement("button"), {
    type: "button" as const,
    className: "ds-btn ds-btn-secondary ds-btn-xs",
    textContent: trStorageText("docspace.r6.importToCurrentFolder", "导入当前目录", "Import Here")
  });
  impBtn.addEventListener("click", () => {
    impBtn.disabled = true;
    void ctx.api
      .importFromExternalStorage(ctx.storageId, item.path, ctx.currentWritableFolderId)
      .then((created) => {
        showDocSpaceToast(
          trStorageText("docspace.r6.importFromStorageSuccess", "已导入「{title}」", "Imported \"{title}\"", { title: created.title || item.name }),
          false
        );
        ctx.onImportedFile?.(created);
      })
      .catch(notifyRequestError)
      .finally(() => {
        impBtn.disabled = false;
      });
  });
  return impBtn;
}

function appendStorageBreadcrumbRow(
  ctx: ExternalBrowserContext,
  subPath: string,
  status: string,
  body: HTMLElement
): void {
  const nav = document.createElement("div");
  nav.className = "ds-kv-row";
  const crumbsWrap = document.createElement("div");
  crumbsWrap.className = "ds-storage-breadcrumbs";
  const segments = buildStorageBreadcrumbSegments(subPath);
  segments.forEach((segment, idx) => {
    if (idx > 0) {
      const sep = Object.assign(document.createElement("span"), { className: "ds-storage-crumb-sep", textContent: "/" });
      crumbsWrap.appendChild(sep);
    }
    const isLast = idx === segments.length - 1;
    const crumbBtn = Object.assign(document.createElement("button"), {
      type: "button" as const,
      className: `ds-storage-crumb-btn${isLast ? " is-current" : ""}`,
      textContent: segment.label,
      disabled: isLast
    });
    crumbBtn.dataset.storagePath = segment.targetPath;
    if (!isLast) {
      crumbBtn.addEventListener("click", () => void loadExternalStorageDirectory(ctx, segment.targetPath, body));
    }
    crumbsWrap.appendChild(crumbBtn);
  });
  const rightMeta = Object.assign(document.createElement("div"), { className: "ds-toolbar-group" });
  rightMeta.appendChild(Object.assign(document.createElement("span"), { className: "ds-acl-sub", textContent: `[${status}]` }));
  if (subPath) {
    const parent = subPath.includes("/") ? subPath.slice(0, subPath.lastIndexOf("/")) : "";
    const upBtn = Object.assign(document.createElement("button"), {
      type: "button" as const,
      className: "ds-btn ds-btn-ghost ds-btn-xs",
      textContent: "↑"
    });
    upBtn.addEventListener("click", () => void loadExternalStorageDirectory(ctx, parent, body));
    rightMeta.appendChild(upBtn);
  }
  nav.append(crumbsWrap, rightMeta);
  body.appendChild(nav);
}
