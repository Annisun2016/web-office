import { t } from "../i18n/core";
import { getResolvedWorkspaceTheme } from "./aiAgentAndThemeExt";
import type { DocSpaceApiClient } from "./apiClient";
import { buildWatermarkSvgDataUri } from "./editorWatermarkAndGuards";
import { notifyRequestError } from "./floatingProgress";
import { installModalFocusTrap } from "./focusTrapHelper";
import { isFileWriteBlockedByLock } from "./inspectorDrawer";
import {
  TEXT_PREVIEW_OVERSIZE_BYTES,
  classifyFilePreviewCategory,
  isMarkdownPreviewFile,
  isNonOfficePreviewFile,
  mountTextAndCodePreviewView,
  renderSafeAiMarkdown,
  resolveNormalizedFileExtension,
  type MediaPreviewCategory
} from "./mediaTextAndCodeView";
import type { FileEntry, UserProfile } from "./types";
import { createFileVisualBadge, formatShortRelativeTime } from "./uiIcons";

export {
  TEXT_PREVIEW_OVERSIZE_BYTES,
  classifyFilePreviewCategory,
  isMarkdownPreviewFile,
  isNonOfficePreviewFile,
  renderSafeAiMarkdown,
  resolveNormalizedFileExtension,
  type MediaPreviewCategory
};

export interface MediaPreviewModalOptions {
  api: DocSpaceApiClient;
  file: FileEntry;
  siblingFiles?: readonly FileEntry[];
  isRoomDenyDownload?: boolean;
  watermarkLabel?: string;
  currentUserId?: string;
  historicalVersion?: number;
  preloadedBytes?: Uint8Array;
  forceReadOnly?: boolean;
  onMutated?: () => void;
}

interface PreviewLightboxSession {
  api: DocSpaceApiClient;
  currentFile: FileEntry;
  initialFileId: string;
  initialDenyDownloadOption: boolean;
  initialWatermarkOption: string;
  imageSiblings: FileEntry[];
  isRoomDenyDownload: boolean;
  hasMandatoryWatermark: boolean;
  watermarkLabel: string;
  currentUserId: string;
  isRemoteReadOnlySession: boolean;
  titleId: string;
  historicalVersion?: number;
  preloadedBytes?: Uint8Array;
  forceReadOnly: boolean;
  onMutated?: () => void;
  backdrop: HTMLElement;
  modal: HTMLElement;
  titleTextEl: HTMLElement;
  toolbarSlot: HTMLElement;
  downloadSlot: HTMLElement;
  stageEl: HTMLElement;
  objectUrls: string[];
  activeMediaElements: HTMLMediaElement[];
  renderSeq: number;
  activeRenderAbortCtrl: AbortController | null;
  imageScale: number;
  imageRotationDeg: number;
  panX: number;
  panY: number;
  isDisposed: boolean;
  previousFocusedElement: HTMLElement | null;
  hasUnsavedTextChanges: (() => boolean) | null;
  confirmDiscardTextChanges: (() => Promise<boolean>) | null;
}

const MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  bmp: "image/bmp",
  ico: "image/x-icon",
  mp4: "video/mp4",
  webm: "video/webm",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  m4a: "audio/mp4"
};

const MIN_IMAGE_SCALE = 0.25;
const MAX_IMAGE_SCALE = 5;
const WHEEL_ZOOM_STEP = 0.15;
const BUTTON_ZOOM_STEP = 0.25;
export const MAX_MEDIA_MEMORY_FALLBACK_BYTES = 64 * 1024 * 1024;

let activePreviewCleanup: (() => void) | null = null;
let previewLightboxTitleSeq = 1;

export function closeActiveMediaPreviewModal(): void {
  if (activePreviewCleanup) {
    activePreviewCleanup();
  }
}

export async function openMediaOrCodePreviewModal(options: MediaPreviewModalOptions): Promise<void> {
  if (activePreviewCleanup) {
    activePreviewCleanup();
  }
  const previousFocusedElement =
    typeof document !== "undefined" && document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
  const imageSiblings = collectImageSiblings(options.file, options.siblingFiles, options.historicalVersion);
  const dom = createLightboxDomShell(options.file.title);
  const session = createInitialPreviewSession(options, dom, imageSiblings, previousFocusedElement);
  document.body.appendChild(dom.backdrop);
  const releaseFocusTrap = installModalFocusTrap(dom.backdrop, dom.modal);
  bindPreviewLifecycle(session, dom.closeBtn, releaseFocusTrap);
  dom.closeBtn.focus({ preventScroll: true });
  await renderCurrentPreviewItem(session);
}

function createInitialPreviewSession(
  options: MediaPreviewModalOptions,
  dom: ReturnType<typeof createLightboxDomShell>,
  imageSiblings: FileEntry[],
  previousFocusedElement: HTMLElement | null
): PreviewLightboxSession {
  const initialDeny = Boolean(options.isRoomDenyDownload);
  const initialWatermark = (options.watermarkLabel ?? "").trim();
  return {
    api: options.api,
    currentFile: options.file,
    initialFileId: options.file.id,
    initialDenyDownloadOption: initialDeny,
    initialWatermarkOption: initialWatermark,
    imageSiblings,
    isRoomDenyDownload: initialDeny,
    hasMandatoryWatermark: Boolean(initialWatermark),
    watermarkLabel: initialWatermark,
    currentUserId: (options.currentUserId ?? "").trim(),
    isRemoteReadOnlySession: false,
    titleId: dom.titleId,
    historicalVersion: options.historicalVersion,
    preloadedBytes: options.preloadedBytes,
    forceReadOnly: Boolean(options.forceReadOnly),
    onMutated: options.onMutated,
    backdrop: dom.backdrop,
    modal: dom.modal,
    titleTextEl: dom.titleTextEl,
    toolbarSlot: dom.toolbarSlot,
    downloadSlot: dom.downloadSlot,
    stageEl: dom.stageEl,
    objectUrls: [],
    activeMediaElements: [],
    renderSeq: 0,
    activeRenderAbortCtrl: null,
    imageScale: 1,
    imageRotationDeg: 0,
    panX: 0,
    panY: 0,
    isDisposed: false,
    previousFocusedElement,
    hasUnsavedTextChanges: null,
    confirmDiscardTextChanges: null
  };
}

function collectImageSiblings(
  initialFile: FileEntry,
  siblingFiles?: readonly FileEntry[],
  historicalVersion?: number
): FileEntry[] {
  if (historicalVersion !== undefined || classifyFilePreviewCategory(initialFile) !== "image") {
    return [initialFile];
  }
  const candidates = (siblingFiles ?? []).filter((entry) => classifyFilePreviewCategory(entry) === "image");
  if (!candidates.some((entry) => entry.id === initialFile.id)) {
    return [initialFile, ...candidates];
  }
  return candidates;
}

function createLightboxDomShell(initialTitle: string): {
  backdrop: HTMLElement;
  modal: HTMLElement;
  titleId: string;
  titleTextEl: HTMLElement;
  toolbarSlot: HTMLElement;
  downloadSlot: HTMLElement;
  closeBtn: HTMLButtonElement;
  stageEl: HTMLElement;
} {
  const backdrop = Object.assign(document.createElement("div"), {
    className: "ds-modal-backdrop ds-media-lightbox-backdrop"
  });
  const modal = Object.assign(document.createElement("div"), {
    className: "ds-modal ds-media-lightbox"
  });
  const titleId = `ds-media-lightbox-title-${previewLightboxTitleSeq++}`;
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");
  modal.setAttribute("aria-labelledby", titleId);
  modal.style.cssText = "width:min(940px,96vw);max-height:90vh;display:flex;flex-direction:column;gap:12px;";

  const header = Object.assign(document.createElement("div"), { className: "ds-modal-header" });
  const titleTextEl = Object.assign(document.createElement("div"), { className: "ds-entry-meta" });
  titleTextEl.style.minWidth = "0";
  titleTextEl.style.flex = "1 1 auto";
  titleTextEl.appendChild(Object.assign(document.createElement("strong"), { id: titleId, className: "ds-media-title", textContent: initialTitle }));
  const rightActions = Object.assign(document.createElement("div"), { className: "ds-toolbar-group" });
  rightActions.style.flexShrink = "0";
  const toolbarSlot = Object.assign(document.createElement("div"), { className: "ds-toolbar-group" });
  const downloadSlot = Object.assign(document.createElement("div"), { className: "ds-toolbar-group" });
  const closeBtn = makePreviewBtn(t("docspace.r7.previewClose"), "ds-btn-ghost", "close", () => undefined);
  closeBtn.dataset.modalClose = "1";
  rightActions.append(toolbarSlot, downloadSlot, closeBtn);
  header.append(titleTextEl, rightActions);

  const stageEl = Object.assign(document.createElement("div"), { className: "ds-media-preview-stage" });
  stageEl.style.cssText = "position:relative;min-height:280px;max-height:72vh;overflow:auto;";
  modal.append(header, stageEl);
  backdrop.appendChild(modal);
  return { backdrop, modal, titleId, titleTextEl, toolbarSlot, downloadSlot, closeBtn, stageEl };
}

function bindPreviewLifecycle(
  session: PreviewLightboxSession,
  closeBtn: HTMLButtonElement,
  releaseFocusTrap: () => void
): void {
  const unregisterWindowSync = bindLightboxThemeAndPrintSync(session, () => forceDispose());
  const forceDispose = (): void => {
    if (session.isDisposed) return;
    session.isDisposed = true;
    session.renderSeq += 1;
    session.activeRenderAbortCtrl?.abort();
    session.activeRenderAbortCtrl = null;
    if (activePreviewCleanup === forceDispose) activePreviewCleanup = null;
    document.removeEventListener("keydown", onKeyDown, true);
    unregisterWindowSync();
    releaseSessionMediaResources(session);
    releaseFocusTrap();
    session.backdrop.remove();
    if (session.previousFocusedElement && session.previousFocusedElement.isConnected) {
      session.previousFocusedElement.focus({ preventScroll: true });
    }
  };
  const requestClose = (): void => {
    if (session.isDisposed) return;
    if (!session.hasUnsavedTextChanges?.() || !session.confirmDiscardTextChanges) {
      forceDispose();
      return;
    }
    void session.confirmDiscardTextChanges().then((confirmed) => {
      if (confirmed) forceDispose();
    });
  };
  const onKeyDown = (keyEv: KeyboardEvent): void => {
    handleLightboxKeyDown(keyEv, session, requestClose);
  };
  closeBtn.addEventListener("click", requestClose);
  (session.backdrop as HTMLElement & { __dsRequestClose?: () => void }).__dsRequestClose = requestClose;
  session.backdrop.addEventListener("click", (mouseEv) => {
    if (mouseEv.target === session.backdrop) requestClose();
  });
  document.addEventListener("keydown", onKeyDown, true);
  activePreviewCleanup = forceDispose;
}

function bindLightboxThemeAndPrintSync(
  session: PreviewLightboxSession,
  onSessionExpired: () => void
): () => void {
  if (typeof window === "undefined") return () => undefined;
  const onThemeChanged = (): void => refreshPreviewWatermarkOverlay(session, false);
  const onBeforePrint = (): void => refreshPreviewWatermarkOverlay(session, true);
  const onAfterPrint = (): void => refreshPreviewWatermarkOverlay(session, false);
  window.addEventListener("docspace:session-expired", onSessionExpired);
  window.addEventListener("docspace:theme-changed", onThemeChanged);
  window.addEventListener("beforeprint", onBeforePrint);
  window.addEventListener("afterprint", onAfterPrint);
  return () => {
    window.removeEventListener("docspace:session-expired", onSessionExpired);
    window.removeEventListener("docspace:theme-changed", onThemeChanged);
    window.removeEventListener("beforeprint", onBeforePrint);
    window.removeEventListener("afterprint", onAfterPrint);
  };
}

function handleLightboxKeyDown(
  keyEv: KeyboardEvent,
  session: PreviewLightboxSession,
  requestClose: () => void
): void {
  const backdrops = document.querySelectorAll(".ds-modal-backdrop");
  if (backdrops.length > 0 && backdrops[backdrops.length - 1] !== session.backdrop) {
    return;
  }
  if (keyEv.key === "Escape") {
    keyEv.preventDefault();
    keyEv.stopPropagation();
    requestClose();
    return;
  }
  const targetTag = (keyEv.target as HTMLElement | null)?.tagName ?? "";
  if (targetTag === "TEXTAREA" || targetTag === "INPUT") return;
  if (keyEv.key === "ArrowLeft" && session.imageSiblings.length > 1) {
    keyEv.preventDefault();
    keyEv.stopPropagation();
    void navigateSiblingImage(session, -1);
  } else if (keyEv.key === "ArrowRight" && session.imageSiblings.length > 1) {
    keyEv.preventDefault();
    keyEv.stopPropagation();
    void navigateSiblingImage(session, 1);
  }
}

function releaseSessionMediaResources(session: PreviewLightboxSession): void {
  for (const mediaEl of session.activeMediaElements.splice(0, session.activeMediaElements.length)) {
    try {
      mediaEl.pause();
      mediaEl.removeAttribute("src");
      mediaEl.load();
    } catch (mediaErr: unknown) {
      if (mediaErr instanceof Error && mediaErr.message.length < 0) return;
    }
  }
  for (const blobUrl of session.objectUrls.splice(0, session.objectUrls.length)) {
    URL.revokeObjectURL(blobUrl);
  }
}

async function navigateSiblingImage(session: PreviewLightboxSession, stepDelta: -1 | 1): Promise<void> {
  const count = session.imageSiblings.length;
  if (count <= 1) return;
  const curIdx = session.imageSiblings.findIndex((entry) => entry.id === session.currentFile.id);
  const nextIdx = ((curIdx < 0 ? 0 : curIdx) + stepDelta + count) % count;
  const nextFile = session.imageSiblings[nextIdx]!;
  session.currentFile = nextFile;
  session.preloadedBytes = undefined;
  session.isRoomDenyDownload = !nextFile.capabilities?.canDownload;
  session.watermarkLabel = "";
  session.imageScale = 1;
  session.imageRotationDeg = 0;
  session.panX = 0;
  session.panY = 0;
  await renderCurrentPreviewItem(session);
}

function isDownloadAllowedForCurrent(session: PreviewLightboxSession): boolean {
  return Boolean(session.currentFile.capabilities?.canDownload) && !session.isRoomDenyDownload;
}

function syncHeaderAndDownloadButton(session: PreviewLightboxSession): void {
  session.titleTextEl.innerHTML = "";
  session.titleTextEl.style.minWidth = "0";
  session.titleTextEl.style.flex = "1 1 auto";
  const badge = createFileVisualBadge(
    session.currentFile.componentKind,
    "sm",
    session.currentFile.ext || session.currentFile.title
  );
  const nameStrong = Object.assign(document.createElement("strong"), {
    id: session.titleId,
    className: "ds-media-title",
    title: session.currentFile.title,
    textContent: session.currentFile.title
  });
  session.titleTextEl.append(badge, nameStrong);
  if (session.historicalVersion !== undefined) {
    const histBadge = Object.assign(document.createElement("span"), {
      className: "ds-pin-badge ds-preview-historical-badge",
      textContent: `${t("docspace.r7.previewHistoricalTag")} v${session.historicalVersion}`
    });
    session.titleTextEl.appendChild(histBadge);
  }
  session.downloadSlot.innerHTML = "";
  if (isDownloadAllowedForCurrent(session)) {
    const dlBtn = makePreviewBtn(t("docspace.r7.previewDownload"), "ds-btn-secondary", "download", () => {
      triggerControlledDownload(session);
    });
    session.downloadSlot.appendChild(dlBtn);
  }
}

function triggerControlledDownload(session: PreviewLightboxSession): void {
  const fileId = encodeURIComponent(session.currentFile.id);
  const urlPath = session.historicalVersion !== undefined
    ? `/api/v1/files/${fileId}/versions/${session.historicalVersion}/download`
    : `/api/v1/files/${fileId}/download`;
  void session.api.downloadAuthenticatedFile(urlPath, session.currentFile.title).catch(notifyRequestError);
}

function isKnownOversizeTextFile(session: PreviewLightboxSession, category: MediaPreviewCategory): boolean {
  if (category !== "text") return false;
  const knownBytes = session.preloadedBytes ? session.preloadedBytes.byteLength : session.currentFile.sizeBytes;
  return Number.isFinite(knownBytes) && knownBytes > TEXT_PREVIEW_OVERSIZE_BYTES;
}

function isKnownOversizeImageFile(session: PreviewLightboxSession, category: MediaPreviewCategory): boolean {
  if (category !== "image") return false;
  const knownBytes = session.preloadedBytes ? session.preloadedBytes.byteLength : session.currentFile.sizeBytes;
  return Number.isFinite(knownBytes) && knownBytes > MAX_MEDIA_MEMORY_FALLBACK_BYTES;
}

function isPreviewRenderSuperseded(session: PreviewLightboxSession, expectedSeq: number): boolean {
  return session.isDisposed || session.renderSeq !== expectedSeq || !session.backdrop.isConnected;
}

function isAbortSignalError(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  return (err instanceof DOMException || err instanceof Error) && err.name === "AbortError";
}

async function renderCurrentPreviewItem(session: PreviewLightboxSession): Promise<void> {
  session.activeRenderAbortCtrl?.abort();
  releaseSessionMediaResources(session);
  const currentSeq = ++session.renderSeq;
  const abortCtrl = new AbortController();
  session.activeRenderAbortCtrl = abortCtrl;
  session.hasUnsavedTextChanges = null;
  session.confirmDiscardTextChanges = null;
  session.toolbarSlot.innerHTML = "";
  session.stageEl.innerHTML = "";
  syncHeaderAndDownloadButton(session);
  const category = classifyFilePreviewCategory(session.currentFile);
  if (
    category === "binary" ||
    isKnownOversizeTextFile(session, category) ||
    isKnownOversizeImageFile(session, category)
  ) {
    await hydrateCurrentFilePreviewPolicy(session, abortCtrl.signal);
    if (isPreviewRenderSuperseded(session, currentSeq)) return;
    syncHeaderAndDownloadButton(session);
    renderBinaryOrOversizeInfoCard(session, category === "text");
    applyPreviewSecurityGuards(session);
    return;
  }
  session.stageEl.textContent = t("docspace.admin.loadingSectionHint");
  try {
    await loadAndMountPreviewStage(session, category, currentSeq, abortCtrl.signal);
  } catch (loadErr: unknown) {
    if (isPreviewRenderSuperseded(session, currentSeq) || isAbortSignalError(loadErr, abortCtrl.signal)) return;
    const errReason = loadErr instanceof Error ? loadErr.message : t("docspace.admin.operationFailed");
    renderStageMediaRecoveryCard(session, errReason);
  }
}

async function loadAndMountPreviewStage(
  session: PreviewLightboxSession,
  category: MediaPreviewCategory,
  expectedSeq: number,
  signal: AbortSignal
): Promise<void> {
  if (category === "video" || category === "audio") {
    const [mediaUrl] = await Promise.all([
      resolveStreamOrFallbackMediaUrl(session, expectedSeq, signal),
      hydrateCurrentFilePreviewPolicy(session, signal)
    ]);
    if (isPreviewRenderSuperseded(session, expectedSeq)) {
      if (mediaUrl.startsWith("blob:")) URL.revokeObjectURL(mediaUrl);
      return;
    }
    syncHeaderAndDownloadButton(session);
    session.stageEl.innerHTML = "";
    mountAudioVideoStage(session, category, mediaUrl);
    applyPreviewSecurityGuards(session);
    return;
  }
  const [rawBytes] = await Promise.all([
    loadPreviewBytes(session, signal),
    hydrateCurrentFilePreviewPolicy(session, signal)
  ]);
  if (isPreviewRenderSuperseded(session, expectedSeq)) return;
  syncHeaderAndDownloadButton(session);
  session.stageEl.innerHTML = "";
  if (category === "text" && rawBytes.byteLength > TEXT_PREVIEW_OVERSIZE_BYTES) {
    renderBinaryOrOversizeInfoCard(session, true, rawBytes.byteLength);
    applyPreviewSecurityGuards(session);
    return;
  }
  if (category === "image" && rawBytes.byteLength > MAX_MEDIA_MEMORY_FALLBACK_BYTES) {
    renderBinaryOrOversizeInfoCard(session, false, rawBytes.byteLength);
    applyPreviewSecurityGuards(session);
    return;
  }
  mountImageOrTextBody(session, category, rawBytes, expectedSeq);
  applyPreviewSecurityGuards(session);
}

async function hydrateCurrentFilePreviewPolicy(
  session: PreviewLightboxSession,
  signal?: AbortSignal
): Promise<void> {
  const isInitialTarget = session.currentFile.id === session.initialFileId;
  const baseDeny = isInitialTarget
    ? session.initialDenyDownloadOption || !session.currentFile.capabilities?.canDownload
    : !session.currentFile.capabilities?.canDownload;
  const baseWatermark = isInitialTarget ? session.initialWatermarkOption : "";
  session.isRoomDenyDownload = baseDeny;
  session.watermarkLabel = baseWatermark;
  session.isRemoteReadOnlySession = false;
  if (
    !session.currentUserId &&
    session.currentFile.isLocked &&
    session.currentFile.lockedBy &&
    session.currentFile.lockedBy !== "system" &&
    typeof session.api.getAccessToken === "function" &&
    Boolean(session.api.getAccessToken()) &&
    typeof session.api.request === "function"
  ) {
    const me = await session.api.request<UserProfile>("GET", "/api/v1/auth/me", undefined, true, signal).catch(() => null);
    if (me?.id) session.currentUserId = me.id;
  }
  if (typeof session.api.openEditorSession !== "function") return;
  const openCfg = await session.api.openEditorSession(session.currentFile.id).catch(() => null);
  if (!openCfg || signal?.aborted) return;
  if (openCfg.isLockedByOther || openCfg.lockedBy === "system") {
    session.isRemoteReadOnlySession = true;
  }
  if (typeof openCfg.permissions?.download === "boolean") {
    session.isRoomDenyDownload = !openCfg.permissions.download || baseDeny;
  }
  if (typeof openCfg.watermarkText === "string") {
    const dynamicText = openCfg.watermarkText.trim();
    session.watermarkLabel = dynamicText || baseWatermark;
    session.hasMandatoryWatermark = Boolean(dynamicText || baseWatermark);
  } else {
    session.hasMandatoryWatermark = Boolean(baseWatermark);
  }
}

function shouldRenderPreviewWatermark(session: PreviewLightboxSession): boolean {
  return !isDownloadAllowedForCurrent(session) || Boolean(session.hasMandatoryWatermark);
}

function applyPreviewSecurityGuards(session: PreviewLightboxSession): void {
  if (shouldRenderPreviewWatermark(session)) {
    appendSecurityWatermarkLayer(session.stageEl, session.watermarkLabel || t("docspace.rooms.watermarkDefaultText"));
  }
  if (!isDownloadAllowedForCurrent(session)) {
    session.stageEl.oncontextmenu = (ctxEv: MouseEvent): void => ctxEv.preventDefault();
  } else {
    session.stageEl.oncontextmenu = null;
  }
}

async function resolveStreamOrFallbackMediaUrl(
  session: PreviewLightboxSession,
  expectedSeq: number,
  signal: AbortSignal
): Promise<string> {
  if (session.preloadedBytes) {
    if (session.preloadedBytes.byteLength > MAX_MEDIA_MEMORY_FALLBACK_BYTES) {
      throw new Error("Media file exceeds 64 MB in-memory fallback limit");
    }
    return createTrackedBlobUrl(session, session.preloadedBytes, expectedSeq);
  }
  try {
    return await session.api.createMediaStreamUrl(session.currentFile.id, session.historicalVersion);
  } catch (streamTicketErr: unknown) {
    if (isAbortSignalError(streamTicketErr, signal) && !session.isDisposed) throw streamTicketErr;
    if (Number.isFinite(session.currentFile.sizeBytes) && session.currentFile.sizeBytes > MAX_MEDIA_MEMORY_FALLBACK_BYTES) {
      throw new Error("Media file exceeds 64 MB in-memory fallback limit");
    }
    const fallbackBytes = await loadPreviewBytes(session, signal);
    if (fallbackBytes.byteLength > MAX_MEDIA_MEMORY_FALLBACK_BYTES) {
      throw new Error("Media file exceeds 64 MB in-memory fallback limit");
    }
    return createTrackedBlobUrl(session, fallbackBytes, expectedSeq);
  }
}

async function loadPreviewBytes(session: PreviewLightboxSession, signal?: AbortSignal): Promise<Uint8Array> {
  if (session.preloadedBytes) return session.preloadedBytes;
  if (session.historicalVersion !== undefined) {
    return session.api.fetchVersionBytesForPreview(session.currentFile.id, session.historicalVersion, signal);
  }
  try {
    return await session.api.downloadFileBytesForEditor(session.currentFile.id, undefined, signal);
  } catch (editorFetchErr: unknown) {
    if (isAbortSignalError(editorFetchErr, signal) && !session.isDisposed) throw editorFetchErr;
    if (isDownloadAllowedForCurrent(session)) {
      return session.api.downloadFileBytes(session.currentFile.id, signal);
    }
    throw editorFetchErr;
  }
}

function mountImageOrTextBody(
  session: PreviewLightboxSession,
  category: MediaPreviewCategory,
  rawBytes: Uint8Array,
  expectedSeq: number
): void {
  if (category === "image") {
    mountImageLightboxStage(session, rawBytes, expectedSeq);
    return;
  }
  const canEdit =
    Boolean(session.currentFile.capabilities?.canEditExisting) &&
    !session.forceReadOnly &&
    session.historicalVersion === undefined &&
    !session.isRemoteReadOnlySession &&
    !isFileWriteBlockedByLock(session.currentFile, session.currentUserId) &&
    session.currentFile.rootFolderType !== "archive_root";
  mountTextAndCodePreviewView(session.stageEl, session.toolbarSlot, {
    api: session.api,
    file: session.currentFile,
    initialBytes: rawBytes,
    isHistoricalPreview: session.historicalVersion !== undefined,
    canEdit,
    canCopy: isDownloadAllowedForCurrent(session),
    registerUnsavedHooks: (hooks) => {
      session.hasUnsavedTextChanges = hooks.hasUnsavedChanges;
      session.confirmDiscardTextChanges = hooks.confirmDiscardChanges;
    },
    onSaved: (updated) => {
      session.currentFile = updated;
      session.onMutated?.();
    }
  });
}

function resolveMediaMimeType(file: FileEntry): string {
  const ext = resolveNormalizedFileExtension(file);
  if (ext && MIME_BY_EXTENSION[ext]) return MIME_BY_EXTENSION[ext]!;
  return file.mimeType || "application/octet-stream";
}

function createTrackedBlobUrl(
  session: PreviewLightboxSession,
  rawBytes: Uint8Array,
  expectedSeq = session.renderSeq
): string {
  const mime = resolveMediaMimeType(session.currentFile);
  const blob = new Blob([rawBytes as unknown as BlobPart], { type: mime });
  const url = URL.createObjectURL(blob);
  if (session.isDisposed || session.renderSeq !== expectedSeq) {
    URL.revokeObjectURL(url);
    return "";
  }
  session.objectUrls.push(url);
  return url;
}

function applyClampedImageScale(session: PreviewLightboxSession, nextScale: number): void {
  session.imageScale = Math.min(MAX_IMAGE_SCALE, Math.max(MIN_IMAGE_SCALE, Number(nextScale.toFixed(2))));
  if (session.imageScale <= 1) {
    session.panX = 0;
    session.panY = 0;
  }
}

function mountImageLightboxStage(
  session: PreviewLightboxSession,
  rawBytes: Uint8Array,
  expectedSeq: number
): void {
  const blobUrl = createTrackedBlobUrl(session, rawBytes, expectedSeq);
  const canvasWrap = Object.assign(document.createElement("div"), { className: "ds-lightbox-canvas" });
  canvasWrap.style.cssText =
    "display:flex;align-items:center;justify-content:center;min-height:360px;padding:16px;overflow:hidden;position:relative;cursor:grab;user-select:none;touch-action:none;background:var(--ds-surface-subtle);border-radius:6px;";
  const imgEl = document.createElement("img");
  imgEl.className = "ds-lightbox-image";
  imgEl.src = blobUrl;
  imgEl.alt = session.currentFile.title;
  imgEl.draggable = false;
  imgEl.style.cssText = "max-width:100%;max-height:64vh;object-fit:contain;transition:transform 140ms ease;";
  imgEl.addEventListener("error", () => {
    if (session.isDisposed) return;
    renderStageMediaRecoveryCard(session);
  });
  const zoomBadge = Object.assign(document.createElement("span"), {
    className: "ds-pin-badge ds-lightbox-zoom-badge"
  });
  zoomBadge.dataset.previewBadge = "zoom";
  const syncTransform = (): void => {
    imgEl.style.transform =
      `translate(${session.panX}px, ${session.panY}px) scale(${session.imageScale}) rotate(${session.imageRotationDeg}deg)`;
    zoomBadge.textContent = `${Math.round(session.imageScale * 100)}%`;
  };
  syncTransform();
  bindImageWheelAndDoubleClick(session, canvasWrap, syncTransform);
  bindImagePointerPanDrag(session, canvasWrap, imgEl, syncTransform);
  canvasWrap.appendChild(imgEl);
  session.stageEl.appendChild(canvasWrap);
  populateImageToolbarControls(session, zoomBadge, syncTransform);
}

function bindImageWheelAndDoubleClick(
  session: PreviewLightboxSession,
  canvasWrap: HTMLElement,
  syncTransform: () => void
): void {
  canvasWrap.addEventListener("wheel", (wheelEv: WheelEvent) => {
    wheelEv.preventDefault();
    const delta = (wheelEv.deltaY ?? 0) < 0 ? WHEEL_ZOOM_STEP : -WHEEL_ZOOM_STEP;
    applyClampedImageScale(session, session.imageScale + delta);
    syncTransform();
  });
  canvasWrap.addEventListener("dblclick", (dblEv: MouseEvent) => {
    dblEv.preventDefault();
    const targetScale = Math.abs(session.imageScale - 1) > 0.01 ? 1 : 2;
    applyClampedImageScale(session, targetScale);
    syncTransform();
  });
}

function bindImagePointerPanDrag(
  session: PreviewLightboxSession,
  canvasWrap: HTMLElement,
  imgEl: HTMLImageElement,
  syncTransform: () => void
): void {
  let isPanning = false;
  let startOffsetX = 0;
  let startOffsetY = 0;
  const finishPan = (): void => {
    if (!isPanning) return;
    isPanning = false;
    imgEl.style.transition = "transform 140ms ease";
    canvasWrap.style.cursor = "grab";
  };
  canvasWrap.addEventListener("pointerdown", (ptrEv: PointerEvent) => {
    if (typeof ptrEv.button === "number" && ptrEv.button !== 0) return;
    isPanning = true;
    startOffsetX = (ptrEv.clientX ?? 0) - session.panX;
    startOffsetY = (ptrEv.clientY ?? 0) - session.panY;
    imgEl.style.transition = "none";
    if (session.imageScale > 1) canvasWrap.style.cursor = "grabbing";
    canvasWrap.setPointerCapture?.(ptrEv.pointerId);
  });
  canvasWrap.addEventListener("pointermove", (ptrEv: PointerEvent) => {
    if (!isPanning) return;
    canvasWrap.style.cursor = "grabbing";
    session.panX = Math.round((ptrEv.clientX ?? 0) - startOffsetX);
    session.panY = Math.round((ptrEv.clientY ?? 0) - startOffsetY);
    syncTransform();
  });
  canvasWrap.addEventListener("pointerup", finishPan);
  canvasWrap.addEventListener("pointercancel", finishPan);
}

function populateImageToolbarControls(
  session: PreviewLightboxSession,
  zoomBadge: HTMLElement,
  syncTransform: () => void
): void {
  const zoomOutBtn = makePreviewBtn(t("docspace.r7.previewImageZoomOut"), "ds-btn-secondary", "zoom-out", () => {
    applyClampedImageScale(session, session.imageScale - BUTTON_ZOOM_STEP);
    syncTransform();
  });
  const resetBtn = makePreviewBtn(t("docspace.r7.previewImageReset"), "ds-btn-secondary", "zoom-reset", () => {
    session.imageScale = 1;
    session.imageRotationDeg = 0;
    session.panX = 0;
    session.panY = 0;
    syncTransform();
  });
  const zoomInBtn = makePreviewBtn(t("docspace.r7.previewImageZoomIn"), "ds-btn-secondary", "zoom-in", () => {
    applyClampedImageScale(session, session.imageScale + BUTTON_ZOOM_STEP);
    syncTransform();
  });
  const rotateBtn = makePreviewBtn(t("docspace.r7.previewImageRotate"), "ds-btn-secondary", "rotate", () => {
    session.imageRotationDeg = (session.imageRotationDeg + 90) % 360;
    syncTransform();
  });
  session.toolbarSlot.append(zoomOutBtn, zoomBadge, resetBtn, zoomInBtn, rotateBtn);
  appendImageSiblingNavControls(session);
}

function appendImageSiblingNavControls(session: PreviewLightboxSession): void {
  const total = session.imageSiblings.length;
  if (total <= 1) return;
  const curIdx = Math.max(0, session.imageSiblings.findIndex((entry) => entry.id === session.currentFile.id));
  const indexBadge = Object.assign(document.createElement("span"), {
    className: "ds-pin-badge ds-lightbox-index-badge",
    textContent: `${curIdx + 1} / ${total}`
  });
  indexBadge.dataset.previewBadge = "index";
  session.toolbarSlot.append(
    makePreviewBtn(t("docspace.r7.previewPrev"), "ds-btn-ghost", "prev", () => void navigateSiblingImage(session, -1)),
    indexBadge,
    makePreviewBtn(t("docspace.r7.previewNext"), "ds-btn-ghost", "next", () => void navigateSiblingImage(session, 1))
  );
}

function mountAudioVideoStage(
  session: PreviewLightboxSession,
  kind: "video" | "audio",
  mediaSrcUrl: string
): void {
  const wrap = Object.assign(document.createElement("div"), { className: "ds-media-player-box" });
  wrap.style.cssText =
    "display:flex;align-items:center;justify-content:center;min-height:280px;padding:24px;background:var(--ds-surface-subtle);border-radius:6px;";
  const mediaEl = document.createElement(kind);
  mediaEl.controls = true;
  mediaEl.preload = "metadata";
  mediaEl.src = mediaSrcUrl;
  mediaEl.style.maxWidth = "100%";
  if (kind === "video") {
    (mediaEl as HTMLVideoElement).style.maxHeight = "62vh";
  }
  if (!isDownloadAllowedForCurrent(session)) {
    mediaEl.setAttribute("controlsList", "nodownload");
    if (kind === "video") {
      (mediaEl as HTMLVideoElement).disablePictureInPicture = true;
    }
    mediaEl.addEventListener("contextmenu", (ctxEv) => ctxEv.preventDefault());
  }
  mediaEl.addEventListener("error", () => {
    if (session.isDisposed) return;
    renderStageMediaRecoveryCard(session);
  });
  session.activeMediaElements.push(mediaEl);
  wrap.appendChild(mediaEl);
  session.stageEl.appendChild(wrap);
}

function renderStageMediaRecoveryCard(session: PreviewLightboxSession, customReason?: string): void {
  session.stageEl.innerHTML = "";
  const card = Object.assign(document.createElement("div"), {
    className: "ds-panel-section ds-media-error-card"
  });
  card.dataset.previewErrorCard = "1";
  card.style.cssText = "display:flex;flex-direction:column;align-items:center;gap:12px;padding:32px 24px;text-align:center;";
  const heading = Object.assign(document.createElement("h4"), {
    textContent: t("docspace.r14.mediaLoadErrorTitle")
  });
  const desc = Object.assign(document.createElement("p"), {
    className: "ds-acl-sub",
    textContent: customReason || t("docspace.r14.mediaLoadErrorDesc")
  });
  const btnRow = Object.assign(document.createElement("div"), { className: "ds-toolbar-group" });
  btnRow.appendChild(
    makePreviewBtn(t("docspace.r10.reloadBtn"), "ds-btn-primary", "reload-media", () => {
      void renderCurrentPreviewItem(session);
    })
  );
  if (isDownloadAllowedForCurrent(session)) {
    btnRow.appendChild(
      makePreviewBtn(t("docspace.r7.previewDownload"), "ds-btn-secondary", "download-fallback", () => {
        triggerControlledDownload(session);
      })
    );
  }
  card.append(heading, desc, btnRow);
  session.stageEl.appendChild(card);
  applyPreviewSecurityGuards(session);
}

function renderBinaryOrOversizeInfoCard(
  session: PreviewLightboxSession,
  isOversizeText = false,
  measuredBytes?: number
): void {
  const card = Object.assign(document.createElement("div"), {
    className: "ds-panel-section ds-binary-preview-card"
  });
  if (isOversizeText) {
    card.dataset.previewOversizeText = "1";
  }
  card.style.cssText = "display:flex;flex-direction:column;align-items:center;gap:12px;padding:32px 24px;text-align:center;";
  const fileItem = session.currentFile;
  const badge = createFileVisualBadge(fileItem.componentKind, "lg", fileItem.ext || fileItem.title);
  const extUpper = (resolveNormalizedFileExtension(fileItem) || "BIN").toUpperCase();
  const sizeBytes = measuredBytes ?? (session.preloadedBytes ? session.preloadedBytes.byteLength : fileItem.sizeBytes);
  const metaLine = `${extUpper} · ${formatPreviewBytes(sizeBytes)} · ${formatShortRelativeTime(fileItem.updatedAt)}`;
  const metaEl = Object.assign(document.createElement("div"), { className: "ds-acl-sub", textContent: metaLine });
  const descEl = Object.assign(document.createElement("p"), {
    className: "ds-acl-sub",
    textContent: isOversizeText ? t("docspace.r14.previewOversizeTextDesc") : t("docspace.r7.previewBinaryDesc")
  });
  card.append(badge, metaEl, descEl);
  appendControlledCardDownloadOrNotice(card, session);
  session.stageEl.appendChild(card);
}

function appendControlledCardDownloadOrNotice(card: HTMLElement, session: PreviewLightboxSession): void {
  if (isDownloadAllowedForCurrent(session)) {
    card.appendChild(
      makePreviewBtn(t("docspace.r7.previewDownload"), "ds-btn-primary", "download-card", () => triggerControlledDownload(session))
    );
    return;
  }
  card.appendChild(
    Object.assign(document.createElement("span"), {
      className: "ds-acl-sub",
      textContent: t("docspace.r7.previewDownloadDisabled")
    })
  );
}

function buildPreviewWatermarkCssText(watermarkText: string, forcePrintInk = false): string {
  const isDarkTheme = getResolvedWorkspaceTheme() === "dark";
  const bgUri = buildWatermarkSvgDataUri(watermarkText, isDarkTheme, forcePrintInk);
  return [
    "position:absolute",
    "inset:0",
    "pointer-events:none",
    "z-index:5",
    "-webkit-print-color-adjust:exact",
    "print-color-adjust:exact",
    "background-repeat:repeat",
    `background-image:url("${bgUri}")`
  ].join(";");
}

function appendSecurityWatermarkLayer(stageEl: HTMLElement, watermarkText: string): void {
  stageEl.querySelectorAll(".ds-preview-watermark-layer").forEach((el) => el.remove());
  const overlay = document.createElement("div");
  overlay.className = "ds-preview-watermark-layer";
  overlay.dataset.watermarkText = watermarkText;
  overlay.style.cssText = buildPreviewWatermarkCssText(watermarkText, false);
  stageEl.appendChild(overlay);
}

function refreshPreviewWatermarkOverlay(session: PreviewLightboxSession, forcePrintInk: boolean): void {
  if (session.isDisposed || !shouldRenderPreviewWatermark(session)) return;
  const overlay = session.stageEl.querySelector<HTMLElement>(".ds-preview-watermark-layer");
  if (!overlay) return;
  const labelText = overlay.dataset.watermarkText || session.watermarkLabel || t("docspace.rooms.watermarkDefaultText");
  overlay.style.cssText = buildPreviewWatermarkCssText(labelText, forcePrintInk);
}

function formatPreviewBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function makePreviewBtn(
  label: string,
  variantClass: string,
  actionName: string,
  onClick: () => void
): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = `ds-btn ${variantClass} ds-btn-xs`;
  btn.dataset.previewAction = actionName;
  btn.textContent = label;
  btn.addEventListener("click", onClick);
  return btn;
}
