import { exportWriterDocToDocxBytes, importDocxBytesToWriterDoc, type DocxImportedDocument } from "../engines/DocxCodec";
import { parseCellCoordString } from "../engines/EtFormulaEvaluator";
import { exportEtSheetsToXlsxBytes, importXlsxWorkbookFromBytes } from "../engines/XlsxCodec";
import {
  decodeCsvBytesToEtSheet,
  encodeEtSheetToCsvBytes,
  evaluateCellDisplayValue,
  setEtLocalFilterChangeListener,
  type EtSpreadsheetState,
  type EtWorksheetData
} from "../engines/EtSpreadsheetCanvas";
import { exportWppSlidesToPptxBytes, importPptxBytesToWppSlides } from "../engines/PptxCodec";
import { getLocale, t } from "../i18n";
import {
  capturePdfTabSnapshot,
  exportAnnotatedPdfBytes,
  loadExtractedPdfPagesIntoStore,
  resetPdfTransientToolAndFindState,
  restorePdfTabSnapshot,
  type PdfPageModel,
  type PdfStrokeRecord
} from "../engines/PdfReaderCanvas";
import { extractRealPdfPagesFromBinary } from "../engines/WoContentRecognizeAndPdfStream";
import {
  applyImportedDocxSetup,
  applyRemoteCollabHtmlToWriterCanvas,
  captureActiveWriterTabSetup,
  captureWriterUiExtraState,
  convertDocxEmbeddingsMapToEntries,
  getActiveWriterPageSourceBlock,
  isWriterImeComposing,
  onWriterImeCompositionEnd,
  refreshMountedWriterPageSetup,
  requestActiveWriterTypoRelayout,
  resetWriterTabSetupToDefault,
  restoreWriterUiExtraState,
  unmountActiveWriterCanvas,
  wrapWriterHtmlWithHeadingOutlineSpec
} from "../engines/WoWriterCanvas";
import {
  getWppSlideMasterConfig,
  restoreWppTabUiState,
  setWppSlideMasterConfig,
  type WppSlideMasterConfig
} from "../engines/WppPresentationCanvas";
import { removeAllPageNumbers, resetHeaderFooterVariants } from "../engines/WriterPaginationAndRuler";
import {
  clearTabHistory,
  patchTabHistoryForRemoteEtCell,
  patchTabHistoryForRemotePdfStrokes,
  patchTabHistoryForRemoteWppSlides,
  patchTabHistoryForRemoteWriterHtml,
  type PerTabDocumentRecord
} from "../engines/DocumentPersistence";
import { sanitizeUntrustedRichHtml } from "../engines/HtmlSanitizer";
import type { WoComponentKind } from "../types/woBundle";
import type { DocSpaceApiClient } from "./apiClient";
import {
  DocSpaceEditorSessionController,
  registerEditorToastNotifier,
  registerExitHistoricalPreviewHandler,
  registerHistoricalPreviewLauncher,
  type EditorHostKernelBridge,
  type EditorSessionOptions
} from "./editorHostBridge";
import {
  canActiveEditorDownload,
  canActiveEditorPrint,
  checkActiveEditorCommandAllowed,
  getActiveEditorGranularRole,
  getActiveEditorWatermarkText,
  isActiveEditorReadOnly,
  reassertActiveEditorReadOnlyDomLock,
  registerActiveEditorSessionProbe,
  setWriterReviewForceMutateHook
} from "./editorWatermarkAndGuards";
import type { EditorOpenConfig, EditorPermissions, FileEntry } from "./types";
import { registerHostEditorOpenHandler } from "./workspaceApp";

export {
  canActiveEditorDownload,
  canActiveEditorPrint,
  checkActiveEditorCommandAllowed,
  getActiveEditorGranularRole,
  getActiveEditorWatermarkText,
  isActiveEditorReadOnly,
  reassertActiveEditorReadOnlyDomLock,
  setWriterReviewForceMutateHook
};

export interface MainShellEditorHooks {
  openComponentTab: (kind: WoComponentKind, title: string) => { tabId: string; record: PerTabDocumentRecord };
  getTabInfoById: (tabId: string) => { kind: WoComponentKind; record: PerTabDocumentRecord; isActive: boolean } | null;
  flushActiveDomToRecord?: () => void;
  updateTabTitle?: (tabId: string, nextTitle: string) => void;
  clearPendingAutosave?: () => void;
  resetTabModified?: (tabId: string) => void;
  closeTabSilently: (tabId: string) => void;
  rerenderShell: () => void;
  showToast: (msg: string) => void;
}

interface EtSheetFilterBaseline {
  isAutoFilterEnabled?: boolean;
  autoFilterHiddenByCol?: Record<number, string[]>;
  autoFilterCustomByCol?: EtWorksheetData["autoFilterCustomByCol"];
  filterHiddenRows?: Record<number, boolean>;
}

let activeSession: DocSpaceEditorSessionController | null = null;
let activeSessionTabId = "";
let activeHooks: MainShellEditorHooks | null = null;
let isApplyingRemoteDelta = false;
let broadcastTimerId: number | null = null;
let cursorTimerId: number | null = null;
let isSelectionListenerBound = false;
let baselineDigest = "";
let lastRemoteSyncedDigest = "";
let hasReceivedRemoteDelta = false;
let isDocumentLoadBlocked = false;
let activePdfObjectUrl = "";
let originalPdfRawBytes: Uint8Array | null = null;
let originalPdfInitialDigest = "";
let isSessionCustomFilterIsolated = false;
let hasShownCustomFilterLocalNotice = false;
let baselineEtFiltersBySheet: Record<string, EtSheetFilterBaseline> = {};
let isActiveSessionCsvSource = false;
let pendingDeferredWriterHtml: string | null = null;
let isWriterImeFlushHookBound = false;
let formDraftTimerId: number | null = null;
let activeFormDraftFileId = "";
let activeFormDraftScope = "";
let isFormDraftDomListenerBound = false;
let initialSubmitTemplateBytes: Uint8Array | null = null;
let initialSubmitTemplateFile: FileEntry | null = null;

function ensureWriterImeDeferredFlushBound(): void {
  if (isWriterImeFlushHookBound) return;
  isWriterImeFlushHookBound = true;
  onWriterImeCompositionEnd(() => {
    if (pendingDeferredWriterHtml === null) return;
    const deferredHtml = pendingDeferredWriterHtml;
    pendingDeferredWriterHtml = null;
    const prevFlag = isApplyingRemoteDelta;
    isApplyingRemoteDelta = true;
    try {
      applyParagraphDiffToWriterPage(deferredHtml);
      const info = activeHooks && activeSessionTabId ? activeHooks.getTabInfoById(activeSessionTabId) : null;
      if (info?.kind === "writer" && typeof document !== "undefined") {
        const pageEl = document.getElementById("wo-writer-active-page");
        if (pageEl) info.record.writerHtml = pageEl.innerHTML;
      }
    } finally {
      isApplyingRemoteDelta = prevFlag;
    }
  });
}

export function isCsvSourceFileName(fileOrTitle: FileEntry | string): boolean {
  if (typeof fileOrTitle !== "string") {
    if (fileOrTitle.ext && fileOrTitle.ext.trim().toLowerCase() === ".csv") return true;
    return isCsvSourceFileName(fileOrTitle.title);
  }
  const cleanName = fileOrTitle.replace(/\s*\[v\d+\]$/i, "").trim().toLowerCase();
  return cleanName.endsWith(".csv");
}

function notifyCustomFilterLocalOnce(): void {
  if (hasShownCustomFilterLocalNotice || !activeHooks) return;
  hasShownCustomFilterLocalNotice = true;
  const translated = t("docspace.r7.customFilterLocalNotice");
  const fallbackMsg = getLocale() === "en-US"
    ? "Custom filter protection is active: your column filters apply only to your current view."
    : "已开启自定义筛选保护：您的列筛选条件仅对本人当前会话生效，不会影响他人或覆盖云端筛选。";
  activeHooks.showToast(translated && translated !== "docspace.r7.customFilterLocalNotice" ? translated : fallbackMsg);
}

function captureBaselineEtFilters(sheets: readonly EtWorksheetData[]): void {
  baselineEtFiltersBySheet = {};
  for (const sh of sheets) {
    baselineEtFiltersBySheet[sh.sheetName] = {
      isAutoFilterEnabled: sh.isAutoFilterEnabled,
      autoFilterHiddenByCol: sh.autoFilterHiddenByCol ? JSON.parse(JSON.stringify(sh.autoFilterHiddenByCol)) as Record<number, string[]> : undefined,
      autoFilterCustomByCol: sh.autoFilterCustomByCol ? JSON.parse(JSON.stringify(sh.autoFilterCustomByCol)) as EtWorksheetData["autoFilterCustomByCol"] : undefined,
      filterHiddenRows: sh.filterHiddenRows ? { ...sh.filterHiddenRows } : undefined
    };
  }
}

export function stripSessionLocalFiltersFromEtSheets(
  sheets: readonly EtWorksheetData[],
  isIsolated = isSessionCustomFilterIsolated,
  baselines: Readonly<Record<string, EtSheetFilterBaseline>> = baselineEtFiltersBySheet
): EtWorksheetData[] {
  if (!isIsolated) return sheets as EtWorksheetData[];
  return sheets.map((sh) => {
    const base = baselines[sh.sheetName];
    return {
      ...sh,
      isAutoFilterEnabled: base?.isAutoFilterEnabled,
      autoFilterHiddenByCol: base?.autoFilterHiddenByCol ? JSON.parse(JSON.stringify(base.autoFilterHiddenByCol)) as Record<number, string[]> : undefined,
      autoFilterCustomByCol: base?.autoFilterCustomByCol ? JSON.parse(JSON.stringify(base.autoFilterCustomByCol)) as EtWorksheetData["autoFilterCustomByCol"] : undefined,
      filterHiddenRows: base?.filterHiddenRows ? { ...base.filterHiddenRows } : undefined
    };
  });
}

export function getActiveDocSpaceOriginalPdfBytes(): Uint8Array | null {
  return originalPdfRawBytes ? new Uint8Array(originalPdfRawBytes) : null;
}

function revokeActivePdfObjectUrl(): void {
  if (activePdfObjectUrl && typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
    URL.revokeObjectURL(activePdfObjectUrl);
  }
  activePdfObjectUrl = "";
  originalPdfRawBytes = null;
  originalPdfInitialDigest = "";
}

export function isActiveEditorLoadBlocked(): boolean {
  return isDocumentLoadBlocked || Boolean(activeSession?.isDocumentLoadBlocked());
}

export function hasActiveDocSpaceEditorSession(): boolean {
  return Boolean(activeSession && activeSessionTabId);
}

registerActiveEditorSessionProbe(() => hasActiveDocSpaceEditorSession());

export function isDocSpaceManagedTab(tabId: string): boolean {
  return Boolean(activeSession && activeSessionTabId && activeSessionTabId === tabId);
}

export function getActiveDocSpaceEditorPermissions(): EditorPermissions | null {
  return activeSession ? activeSession.getPermissions() : null;
}

export function mountActiveDocSpaceHeaderSlot(slot: HTMLElement): void {
  activeSession?.renderInlineHeaderSlot(slot);
}

export async function triggerActiveDocSpaceSave(silent = false): Promise<boolean> {
  if (!activeSession) return false;
  await activeSession.saveToDocSpaceNow(silent);
  return true;
}

export function triggerActiveDocSpaceSaveCopy(): boolean {
  if (!activeSession) return false;
  activeSession.openSaveCopyModal();
  return true;
}

function clearCollabTimers(): void {
  pendingDeferredWriterHtml = null;
  if (typeof window === "undefined") return;
  if (broadcastTimerId !== null) {
    window.clearTimeout(broadcastTimerId);
    broadcastTimerId = null;
  }
  if (cursorTimerId !== null) {
    window.clearTimeout(cursorTimerId);
    cursorTimerId = null;
  }
  if (formDraftTimerId !== null) {
    window.clearTimeout(formDraftTimerId);
    formDraftTimerId = null;
  }
}

export function hasPendingDocSpaceLocalBroadcast(): boolean {
  return broadcastTimerId !== null || pendingDeferredWriterHtml !== null;
}

function buildFormDraftStorageKey(fileId: string, scopeKey: string): string {
  const cleanScope = (scopeKey || "default").trim() || "default";
  return `docspace_form_draft_v1:${fileId}:${cleanScope}`;
}

function hasAnyFilledValueInFields(fields: Readonly<Record<string, string>>): boolean {
  const values = Object.values(fields);
  if (values.length === 0) return false;
  return values.some((rawVal) => {
    const trimmed = rawVal.trim();
    return trimmed.length > 0 && trimmed !== "false";
  });
}

export function saveSubmitModeDraftToStorage(
  hooks: MainShellEditorHooks,
  tabId: string,
  fileId: string,
  scopeKey: string
): void {
  if (!fileId || !tabId || typeof localStorage === "undefined") return;
  const snap = collectActiveFormSubmissionSnapshot(hooks, tabId);
  const storageKey = buildFormDraftStorageKey(fileId, scopeKey);
  try {
    if (!hasAnyFilledValueInFields(snap.fields)) {
      localStorage.removeItem(storageKey);
      return;
    }
    localStorage.setItem(
      storageKey,
      JSON.stringify({ savedAt: Date.now(), fields: snap.fields, fieldOrder: snap.fieldOrder })
    );
  } catch (storageErr: unknown) {
    if (storageErr instanceof Error && storageErr.message.length < 0) return;
  }
}

export function clearSubmitModeDraftFromStorage(fileId: string, scopeKey: string): void {
  if (!fileId || typeof localStorage === "undefined") return;
  try {
    localStorage.removeItem(buildFormDraftStorageKey(fileId, scopeKey));
  } catch (removeErr: unknown) {
    if (removeErr instanceof Error && removeErr.message.length < 0) return;
  }
}

function scheduleThrottledFormDraftSave(): void {
  if (!activeSession?.isSubmitOnlyMode || !activeHooks || !activeSessionTabId || !activeFormDraftFileId) return;
  if (typeof window === "undefined") {
    saveSubmitModeDraftToStorage(activeHooks, activeSessionTabId, activeFormDraftFileId, activeFormDraftScope);
    return;
  }
  if (formDraftTimerId !== null) return;
  formDraftTimerId = window.setTimeout(() => {
    formDraftTimerId = null;
    if (activeHooks && activeSession?.isSubmitOnlyMode && activeSessionTabId && activeFormDraftFileId) {
      saveSubmitModeDraftToStorage(activeHooks, activeSessionTabId, activeFormDraftFileId, activeFormDraftScope);
    }
  }, 220);
}

function handleFormDraftInputActivity(ev: Event): void {
  const targetNode = ev.target as HTMLElement | null;
  if (targetNode && typeof targetNode.classList?.remove === "function") {
    targetNode.classList.remove("wo-form-field-invalid");
    targetNode.removeAttribute?.("aria-invalid");
    const wrapper = typeof targetNode.closest === "function"
      ? targetNode.closest<HTMLElement>(".wo-form-field-invalid")
      : null;
    if (wrapper) {
      wrapper.classList.remove("wo-form-field-invalid");
      wrapper.removeAttribute("aria-invalid");
    }
  }
  scheduleThrottledFormDraftSave();
}

function bindFormDraftDomListeners(fileId: string, scopeKey: string): void {
  activeFormDraftFileId = fileId;
  activeFormDraftScope = scopeKey;
  if (isFormDraftDomListenerBound || typeof document === "undefined" || typeof document.addEventListener !== "function") {
    return;
  }
  isFormDraftDomListenerBound = true;
  document.addEventListener("input", handleFormDraftInputActivity, true);
  document.addEventListener("change", handleFormDraftInputActivity, true);
}

function unbindFormDraftDomListeners(): void {
  if (formDraftTimerId !== null && typeof window !== "undefined") {
    window.clearTimeout(formDraftTimerId);
    formDraftTimerId = null;
  }
  activeFormDraftFileId = "";
  activeFormDraftScope = "";
  initialSubmitTemplateBytes = null;
  initialSubmitTemplateFile = null;
  if (!isFormDraftDomListenerBound || typeof document === "undefined" || typeof document.removeEventListener !== "function") {
    isFormDraftDomListenerBound = false;
    return;
  }
  isFormDraftDomListenerBound = false;
  document.removeEventListener("input", handleFormDraftInputActivity, true);
  document.removeEventListener("change", handleFormDraftInputActivity, true);
}

export function clearPendingWorkspaceAutosave(): void {
  clearCollabTimers();
  activeHooks?.clearPendingAutosave?.();
  if (activeSessionTabId) {
    activeHooks?.resetTabModified?.(activeSessionTabId);
  }
}

export function broadcastActiveDocSpaceEtCellSet(
  sheetIndex: number,
  sheetName: string,
  coord: string,
  val: string
): void {
  if (!activeSession || !activeHooks || !activeSessionTabId || isApplyingRemoteDelta || isDocumentLoadBlocked) return;
  if (activeSession.isSubmitOnlyMode) {
    scheduleThrottledFormDraftSave();
    return;
  }
  if (isActiveEditorReadOnly()) return;
  activeSession.markLocalDocumentEdited();
  activeSession.broadcastLocalEdit("cell.set", { cell: coord, val, sheetIndex, sheetName });
}

export function broadcastActiveDocSpaceLocalEdit(): void {
  if (!activeSession || !activeHooks || !activeSessionTabId || isApplyingRemoteDelta || isDocumentLoadBlocked) return;
  if (activeSession.isSubmitOnlyMode) {
    scheduleThrottledFormDraftSave();
    return;
  }
  if (isActiveEditorReadOnly()) return;
  if (isWriterImeComposing()) return;
  activeSession.markLocalDocumentEdited();
  if (typeof window === "undefined") return;
  if (broadcastTimerId !== null) {
    window.clearTimeout(broadcastTimerId);
  }
  broadcastTimerId = window.setTimeout(() => {
    broadcastTimerId = null;
    emitCurrentKernelStateToCollab();
  }, 120);
}

function buildCollabWriterSetupPayload(setup?: DocxImportedDocument): Record<string, unknown> | undefined {
  if (!setup) return undefined;
  return {
    hasCustomHeaderFooter: true,
    section: setup.section,
    headerFooter: setup.headerFooter,
    watermark: setup.watermark,
    pageBackgroundHex: setup.pageBackgroundHex,
    pageBorders: setup.pageBorders,
    protection: setup.protection,
    notesSettings: setup.notesSettings
  };
}

function parseWppMasterConfigSafe(masterJson?: string): WppSlideMasterConfig {
  if (!masterJson) return { aspectRatio: "16:9" };
  try {
    return JSON.parse(masterJson) as WppSlideMasterConfig;
  } catch (err: unknown) {
    return err instanceof Error ? { aspectRatio: "16:9" } : { aspectRatio: "16:9" };
  }
}

function emitCurrentKernelStateToCollab(): void {
  if (!activeSession || !activeHooks || !activeSessionTabId || isApplyingRemoteDelta) return;
  const info = activeHooks.getTabInfoById(activeSessionTabId);
  if (!info) return;
  if (info.kind === "writer") {
    if (isWriterImeComposing()) return;
    const html = document.getElementById("wo-writer-active-page")?.innerHTML ?? info.record.writerHtml ?? "";
    const liveSetup = info.isActive ? captureActiveWriterTabSetup() : info.record.writerSetup;
    info.record.writerSetup = liveSetup;
    activeSession.broadcastLocalEdit("writer.html", { html, writerSetup: buildCollabWriterSetupPayload(liveSetup) });
    return;
  }
  if (info.kind === "et" && info.record.etState) {
    activeSession.broadcastLocalEdit("et.sheets", {
      sheets: stripSessionLocalFiltersFromEtSheets(info.record.etState.sheets),
      definedNames: info.record.etState.definedNames
    });
    return;
  }
  if (info.kind === "wpp" && info.record.wppSlides) {
    const masterConfig = info.isActive ? { ...getWppSlideMasterConfig() } : parseWppMasterConfigSafe(info.record.wppMasterJson);
    info.record.wppMasterJson = JSON.stringify(masterConfig);
    activeSession.broadcastLocalEdit("wpp.slides", { slides: info.record.wppSlides, masterConfig });
    return;
  }
  if (info.kind === "pdf") {
    const strokesByPage = extractPdfStrokesForCollab(info.record, info.isActive);
    activeSession.broadcastLocalEdit("pdf.strokes", { strokesByPage });
  }
}

function extractPdfStrokesForCollab(record: PerTabDocumentRecord, isActive: boolean): PdfStrokeRecord[][] {
  const snap = isActive ? capturePdfTabSnapshot(record.pdfState?.blobUrl) : record.pdfState;
  if (!snap?.pagesJson) return [];
  try {
    const pages = JSON.parse(snap.pagesJson) as PdfPageModel[];
    return pages.map((pg) => pg.strokes ?? []);
  } catch (parseErr: unknown) {
    return parseErr instanceof Error ? [] : [];
  }
}

function ensureCollabSelectionBroadcastBound(): void {
  if (isSelectionListenerBound || typeof document === "undefined") return;
  isSelectionListenerBound = true;
  document.addEventListener("selectionchange", () => {
    if (!activeSession || isApplyingRemoteDelta || typeof window === "undefined") return;
    if (cursorTimerId !== null) return;
    cursorTimerId = window.setTimeout(() => {
      cursorTimerId = null;
      activeSession?.broadcastLocalCursor(resolveCurrentSelectionHint());
    }, 600);
  });
}

function resolveCurrentSelectionHint(): string {
  const info = activeHooks && activeSessionTabId ? activeHooks.getTabInfoById(activeSessionTabId) : null;
  if (info?.kind === "et" && info.record.etState) {
    return info.record.etState.selectedCoord || "A1";
  }
  if (info?.kind === "wpp") {
    return `P${(info.record.activeSlideIndex ?? 0) + 1}`;
  }
  return "";
}

export async function closeActiveDocSpaceEditorSession(shouldSave: boolean): Promise<boolean> {
  if (!activeSession) return false;
  const session = activeSession;
  await session.closeSessionAndReturnToSpace(shouldSave);
  return activeSession === null;
}

export function bindDocSpaceHostEditorBridge(hooks: MainShellEditorHooks): void {
  activeHooks = hooks;
  registerEditorToastNotifier((msg) => hooks.showToast(msg));
  ensureCollabSelectionBroadcastBound();
  registerHostEditorOpenHandler(async (file, openCfg, api) => {
    await launchDocSpaceEditorSession(hooks, file, openCfg, api);
  });
  registerHistoricalPreviewLauncher(async (api, file, versionNumber) => {
    if (activeSession && !activeSession.isHistoricalPreview && activeSession.hasUnsavedMeaningfulChanges()) {
      await activeSession.saveToDocSpaceNow(true);
    }
    const { previewCfg, canEditUnderlying } = await buildHistoricalPreviewOpenConfig(api, file, versionNumber);
    await launchDocSpaceEditorSession(hooks, file, previewCfg, api, {
      previewVersionNumber: versionNumber,
      canEditFile: canEditUnderlying
    });
  });
  registerExitHistoricalPreviewHandler(async (api, file) => {
    const liveCfg = await api.openEditorSession(file.id);
    file.currentVersion = liveCfg.currentVersion;
    file.versionGroup = liveCfg.versionGroup;
    await launchDocSpaceEditorSession(hooks, file, liveCfg, api);
  });
}

async function buildHistoricalPreviewOpenConfig(
  api: DocSpaceApiClient,
  file: FileEntry,
  versionNumber: number
): Promise<{ previewCfg: EditorOpenConfig; canEditUnderlying: boolean }> {
  const baseCfg = await api.openEditorSession(file.id).catch(() => null);
  const allowDl = baseCfg ? baseCfg.permissions.download : Boolean(file.capabilities?.canDownload);
  const canEditUnderlying = Boolean(baseCfg?.permissions.edit || file.capabilities?.canEditExisting);
  const baseTicket = ((baseCfg as (EditorOpenConfig & { editorReadTicket?: string }) | null)?.editorReadTicket ?? "").trim();
  const previewCfg: EditorOpenConfig & { editorReadTicket?: string } = {
    fileId: file.id,
    title: `${file.title} [v${versionNumber}]`,
    componentKind: file.componentKind,
    currentVersion: versionNumber,
    versionGroup: baseCfg?.versionGroup ?? file.versionGroup,
    docKey: `preview_${file.id}_v${versionNumber}`,
    mode: "view",
    isQuotaDegradedReadOnly: false,
    isLockedByOther: false,
    isCustomFilterMode: false,
    watermarkText: baseCfg?.watermarkText,
    editorReadTicket: baseTicket || undefined,
    permissions: {
      edit: false,
      download: allowDl,
      print: baseCfg ? baseCfg.permissions.print : allowDl,
      copy: baseCfg ? baseCfg.permissions.copy : allowDl,
      review: false,
      comment: false,
      fillForms: false,
      modifyFilter: false,
      modifyContentControl: false,
      protect: false
    }
  };
  return { previewCfg, canEditUnderlying };
}

function disposePreviousActiveSession(hooks: MainShellEditorHooks): void {
  unbindFormDraftDomListeners();
  if (!activeSession) return;
  const prevTabId = activeSessionTabId;
  activeSession.dispose();
  activeSession = null;
  activeSessionTabId = "";
  baselineDigest = "";
  lastRemoteSyncedDigest = "";
  hasReceivedRemoteDelta = false;
  isDocumentLoadBlocked = false;
  if (prevTabId) {
    clearTabHistory(prevTabId);
    hooks.closeTabSilently(prevTabId);
  }
}

function cleanupBoundHostSessionState(hooks: MainShellEditorHooks): void {
  unbindFormDraftDomListeners();
  clearPendingWorkspaceAutosave();
  revokeActivePdfObjectUrl();
  unmountActiveWriterCanvas();
  setEtLocalFilterChangeListener(undefined);
  isActiveSessionCsvSource = false;
  isSessionCustomFilterIsolated = false;
  hasShownCustomFilterLocalNotice = false;
  baselineEtFiltersBySheet = {};
  const boundId = activeSessionTabId;
  activeSession = null;
  activeSessionTabId = "";
  baselineDigest = "";
  lastRemoteSyncedDigest = "";
  hasReceivedRemoteDelta = false;
  isDocumentLoadBlocked = false;
  if (boundId) {
    clearTabHistory(boundId);
    hooks.closeTabSilently(boundId);
  }
}

function checkLocalUserEditsAgainstBaseline(hooks: MainShellEditorHooks): boolean {
  if (!activeSessionTabId || isDocumentLoadBlocked) return false;
  const curDigest = computeRecordContentDigest(hooks, activeSessionTabId);
  if (!curDigest || curDigest === baselineDigest) return false;
  if (hasReceivedRemoteDelta && lastRemoteSyncedDigest && curDigest === lastRemoteSyncedDigest) {
    return false;
  }
  return true;
}

export async function launchDocSpaceEditorSession(
  hooks: MainShellEditorHooks,
  file: FileEntry,
  openCfg: EditorOpenConfig,
  api: DocSpaceApiClient,
  options?: EditorSessionOptions
): Promise<void> {
  activeHooks = hooks;
  clearPendingWorkspaceAutosave();
  revokeActivePdfObjectUrl();
  unmountActiveWriterCanvas();
  setEtLocalFilterChangeListener(undefined);
  disposePreviousActiveSession(hooks);
  isDocumentLoadBlocked = false;
  isActiveSessionCsvSource = isCsvSourceFileName(file);
  isSessionCustomFilterIsolated = Boolean(openCfg.isCustomFilterMode);
  hasShownCustomFilterLocalNotice = false;
  baselineEtFiltersBySheet = {};
  if (isSessionCustomFilterIsolated) {
    setEtLocalFilterChangeListener(() => notifyCustomFilterLocalOnce());
  }
  const ctrl = new DocSpaceEditorSessionController(file, openCfg, api, createHostKernelBridge(hooks), options);
  activeSession = ctrl;
  await ctrl.start();
  if (!isDocumentLoadBlocked && isSessionCustomFilterIsolated && resolveEditorComponentKind(file.componentKind) === "et") {
    notifyCustomFilterLocalOnce();
  }
}

function flushActiveEditorInputsAndPendingBroadcast(hooks: MainShellEditorHooks): void {
  if (isDocumentLoadBlocked) return;
  const infoBefore = activeSessionTabId ? hooks.getTabInfoById(activeSessionTabId) : null;
  const pendingEtEdit = infoBefore?.kind === "et" && infoBefore.isActive ? getActiveEtEditingCellInfo(infoBefore.record) : null;
  hooks.flushActiveDomToRecord?.();
  const infoAfter = activeSessionTabId ? hooks.getTabInfoById(activeSessionTabId) : null;
  if (infoAfter?.kind === "writer" && infoAfter.isActive && typeof document !== "undefined") {
    const pageEl = document.getElementById("wo-writer-active-page");
    if (pageEl) infoAfter.record.writerHtml = pageEl.innerHTML;
  } else if (infoAfter?.kind === "et" && infoAfter.record.etState && pendingEtEdit) {
    const activeSheetIdx = infoAfter.record.etState.activeSheetIndex ?? 0;
    const activeSheet = infoAfter.record.etState.sheets[activeSheetIdx] ?? infoAfter.record.etState.sheets[0];
    if (activeSheet && (activeSheet.cells[pendingEtEdit.coord] ?? "") !== pendingEtEdit.draftValue) {
      if (pendingEtEdit.draftValue === "") delete activeSheet.cells[pendingEtEdit.coord];
      else activeSheet.cells[pendingEtEdit.coord] = pendingEtEdit.draftValue;
      delete activeSheet.externalFormulaCache?.[pendingEtEdit.coord];
      broadcastActiveDocSpaceEtCellSet(activeSheetIdx, activeSheet.sheetName, pendingEtEdit.coord, pendingEtEdit.draftValue);
    }
  }
  if (broadcastTimerId !== null && typeof window !== "undefined") {
    window.clearTimeout(broadcastTimerId);
    broadcastTimerId = null;
    emitCurrentKernelStateToCollab();
  }
  if (formDraftTimerId !== null && typeof window !== "undefined") {
    window.clearTimeout(formDraftTimerId);
    formDraftTimerId = null;
    if (activeSession?.isSubmitOnlyMode && activeSessionTabId && activeFormDraftFileId) {
      saveSubmitModeDraftToStorage(hooks, activeSessionTabId, activeFormDraftFileId, activeFormDraftScope);
    }
  }
}

function markActiveTabBaselineSaved(hooks: MainShellEditorHooks): void {
  baselineDigest = computeRecordContentDigest(hooks, activeSessionTabId);
  lastRemoteSyncedDigest = "";
  hasReceivedRemoteDelta = false;
  if (activeSessionTabId) hooks.resetTabModified?.(activeSessionTabId);
}

function hasActiveSessionMeaningfulChanges(hooks: MainShellEditorHooks): boolean {
  if (!activeSessionTabId || isDocumentLoadBlocked) return false;
  const curDigest = computeRecordContentDigest(hooks, activeSessionTabId);
  return Boolean(curDigest) && (curDigest !== baselineDigest || hasReceivedRemoteDelta);
}

function createHostKernelBridge(hooks: MainShellEditorHooks): EditorHostKernelBridge {
  return {
    openFileBytesInKernel: async (targetFile, bytes) => {
      initialSubmitTemplateBytes = new Uint8Array(bytes);
      initialSubmitTemplateFile = targetFile;
      await hydrateBytesIntoComponentTab(hooks, targetFile, bytes);
    },
    reloadFileBytesInPlace: (targetFile, bytes) => reloadBytesIntoExistingTab(hooks, targetFile, bytes),
    exportActiveDocumentBase64: async () => uint8ArrayToBase64(await serializeBoundKernelToBytes(hooks, activeSessionTabId)),
    collectFormFieldsSnapshot: () => collectActiveFormSubmissionSnapshot(hooks, activeSessionTabId).fields,
    collectFormSubmissionSnapshot: () => collectActiveFormSubmissionSnapshot(hooks, activeSessionTabId),
    hasMeaningfulChanges: () => hasActiveSessionMeaningfulChanges(hooks),
    hasLocalUserEdits: () => checkLocalUserEditsAgainstBaseline(hooks),
    hasPendingLocalBroadcast: () => hasPendingDocSpaceLocalBroadcast(),
    flushPendingSave: () => flushActiveEditorInputsAndPendingBroadcast(hooks),
    validateFormBeforeSubmit: () => validateActiveFormBeforeSubmit(hooks, activeSessionTabId),
    saveSubmitModeFormDraft: (fileId, scopeKey) => {
      bindFormDraftDomListeners(fileId, scopeKey);
      saveSubmitModeDraftToStorage(hooks, activeSessionTabId, fileId, scopeKey);
    },
    restoreSubmitModeFormDraft: (fileId, scopeKey) => {
      bindFormDraftDomListeners(fileId, scopeKey);
      return restoreSubmitFormDraftIntoActiveTab(hooks, activeSessionTabId, fileId, scopeKey);
    },
    clearSubmitModeFormDraft: (fileId, scopeKey) => clearSubmitModeDraftFromStorage(fileId, scopeKey),
    resetFormToInitialCleanState: async () => {
      if (initialSubmitTemplateFile && initialSubmitTemplateBytes) {
        await reloadBytesIntoExistingTab(hooks, initialSubmitTemplateFile, initialSubmitTemplateBytes);
      }
    },
    onEditableModeChanged: () => hooks.rerenderShell(),
    markBaselineSaved: () => markActiveTabBaselineSaved(hooks),
    clearPendingAutosave: () => clearPendingWorkspaceAutosave(),
    updateBoundTabTitle: (nextTitle) => {
      isActiveSessionCsvSource = isCsvSourceFileName(nextTitle);
      if (activeSessionTabId) hooks.updateTabTitle?.(activeSessionTabId, nextTitle);
    },
    applyRemoteDeltaToKernel: (opKind, payload) => applyIncomingCollabDelta(hooks, activeSessionTabId, opKind, payload),
    closeBoundHostTab: () => cleanupBoundHostSessionState(hooks),
    showToast: (msg) => hooks.showToast(msg)
  };
}

function resolveEditorComponentKind(rawKind: FileEntry["componentKind"]): WoComponentKind {
  return rawKind === "et" || rawKind === "wpp" || rawKind === "pdf" ? rawKind : "writer";
}

function markTabLoadBlockedReadOnly(hooks: MainShellEditorHooks, tabId: string): void {
  isDocumentLoadBlocked = true;
  clearPendingWorkspaceAutosave();
  if (tabId) {
    hooks.resetTabModified?.(tabId);
  }
  hooks.rerenderShell();
}

async function hydrateBytesIntoComponentTab(
  hooks: MainShellEditorHooks,
  file: FileEntry,
  bytes: Uint8Array
): Promise<string> {
  clearPendingWorkspaceAutosave();
  isDocumentLoadBlocked = false;
  const kind = resolveEditorComponentKind(file.componentKind);
  isApplyingRemoteDelta = true;
  let openedTabId = "";
  try {
    resetWriterCleanHeaderState();
    const { tabId, record } = hooks.openComponentTab(kind, file.title);
    openedTabId = tabId;
    activeSessionTabId = tabId;
    await applyBytesToTabRecord(kind, record, bytes, file.title);
    hooks.resetTabModified?.(tabId);
    hooks.rerenderShell();
    hooks.resetTabModified?.(tabId);
    baselineDigest = computeRecordContentDigest(hooks, tabId);
    lastRemoteSyncedDigest = "";
    if (kind === "pdf" && originalPdfRawBytes) {
      originalPdfInitialDigest = baselineDigest;
    }
    hasReceivedRemoteDelta = false;
    return tabId;
  } catch (loadErr: unknown) {
    markTabLoadBlockedReadOnly(hooks, openedTabId);
    throw loadErr;
  } finally {
    isApplyingRemoteDelta = false;
  }
}

async function reloadBytesIntoExistingTab(
  hooks: MainShellEditorHooks,
  file: FileEntry,
  bytes: Uint8Array
): Promise<void> {
  clearPendingWorkspaceAutosave();
  const info = activeSessionTabId ? hooks.getTabInfoById(activeSessionTabId) : null;
  if (!info) {
    await hydrateBytesIntoComponentTab(hooks, file, bytes);
    return;
  }
  isApplyingRemoteDelta = true;
  try {
    revokeActivePdfObjectUrl();
    resetWriterCleanHeaderState();
    await applyBytesToTabRecord(info.kind, info.record, bytes, file.title);
    isDocumentLoadBlocked = false;
    if (info.kind === "writer") {
      if (info.record.writerSetup) applyImportedDocxSetup(info.record.writerSetup);
      if (!info.record.writerSetup || info.record.writerUiExtra !== undefined) {
        restoreWriterUiExtraState(info.record.writerUiExtra);
      }
    } else if (info.kind === "wpp") {
      restoreWppTabUiState(info.record.wppViewMode, info.record.wppZoomPercent, info.record.wppMasterJson);
    } else if (info.kind === "pdf") {
      restorePdfTabSnapshot(info.record.pdfState);
    }
    hooks.resetTabModified?.(activeSessionTabId);
    clearTabHistory(activeSessionTabId);
    hooks.rerenderShell();
    hooks.resetTabModified?.(activeSessionTabId);
    baselineDigest = computeRecordContentDigest(hooks, activeSessionTabId);
    lastRemoteSyncedDigest = "";
    if (info.kind === "pdf" && originalPdfRawBytes) {
      originalPdfInitialDigest = baselineDigest;
    }
    hasReceivedRemoteDelta = false;
  } catch (reloadErr: unknown) {
    markTabLoadBlockedReadOnly(hooks, activeSessionTabId);
    throw reloadErr;
  } finally {
    isApplyingRemoteDelta = false;
  }
}

async function applyBytesToTabRecord(
  kind: WoComponentKind,
  record: PerTabDocumentRecord,
  bytes: Uint8Array,
  title: string
): Promise<void> {
  const isZipContainer = bytes.byteLength > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b;
  if (isBlankSeedPayload(bytes, isZipContainer)) {
    resetRecordToBlankDocument(kind, record);
  } else {
    await populateNonBlankRecord(kind, record, bytes, isZipContainer, title);
  }
}

function computeWriterSetupDigestPayload(record: PerTabDocumentRecord, activePageEl: HTMLElement | null): string {
  const liveSetup = activePageEl ? captureActiveWriterTabSetup() : record.writerSetup;
  return JSON.stringify({
    sec: liveSetup?.section ?? null,
    hf: liveSetup?.headerFooter ?? null,
    wm: liveSetup?.watermark ?? null,
    bg: liveSetup?.pageBackgroundHex ?? null,
    bdr: liveSetup?.pageBorders ?? null,
    prot: liveSetup?.protection ?? null,
    notes: liveSetup?.notesSettings ?? null
  });
}

function computeRecordContentDigest(hooks: MainShellEditorHooks, tabId: string): string {
  const info = hooks.getTabInfoById(tabId);
  if (!info) return "";
  const { kind, record, isActive } = info;
  if (kind === "writer") {
    const activePageEl = isActive && typeof document !== "undefined" ? document.getElementById("wo-writer-active-page") : null;
    const html = activePageEl ? activePageEl.innerHTML : (record.writerHtml ?? "");
    return hashDeterministicString(`writer:${html}|${computeWriterSetupDigestPayload(record, activePageEl)}`);
  }
  if (kind === "et") {
    const effectiveSheets = stripSessionLocalFiltersFromEtSheets(record.etState?.sheets ?? []);
    const raw = JSON.stringify({ sheets: effectiveSheets, names: record.etState?.definedNames ?? null });
    return hashDeterministicString(`et:${raw}`);
  }
  if (kind === "wpp") {
    const raw = JSON.stringify({ slides: record.wppSlides ?? [], master: record.wppMasterJson ?? "" });
    return hashDeterministicString(`wpp:${raw}`);
  }
  const snap = isActive ? capturePdfTabSnapshot(record.pdfState?.blobUrl) : record.pdfState;
  const pdfRaw = JSON.stringify({
    pagesJson: snap?.pagesJson ?? "",
    rotationDeg: snap?.rotationDeg ?? 0,
    wm: (snap as { watermarkText?: string } | undefined)?.watermarkText ?? ""
  });
  return hashDeterministicString(`pdf:${pdfRaw}`);
}

function hashDeterministicString(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let idx = 0; idx < input.length; idx += 1) {
    const code = input.charCodeAt(idx);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= code + (idx & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${input.length}:${(h1 >>> 0).toString(16)}:${(h2 >>> 0).toString(16)}`;
}

async function populateNonBlankRecord(
  kind: WoComponentKind,
  record: PerTabDocumentRecord,
  bytes: Uint8Array,
  isZipContainer: boolean,
  title: string
): Promise<void> {
  if (kind === "writer" && isZipContainer) {
    await hydrateWriterZipRecord(record, bytes);
    return;
  }
  if (kind === "et" && isZipContainer) {
    await hydrateSpreadsheetZipRecord(record, bytes);
    return;
  }
  if (kind === "et" && !isZipContainer) {
    hydrateSpreadsheetCsvRecord(record, bytes, title);
    return;
  }
  if (kind === "wpp" && isZipContainer) {
    setWppSlideMasterConfig(undefined);
    const slides = await importPptxBytesToWppSlides(bytes);
    if (slides.length > 0) record.wppSlides = slides;
    record.wppMasterJson = JSON.stringify(getWppSlideMasterConfig());
    return;
  }
  if (kind === "pdf") {
    await hydratePdfTabRecord(record, bytes, title);
    return;
  }
  if (kind === "writer" && bytes.byteLength > 0) {
    record.writerHtml = `<p>${escapeHtml(new TextDecoder().decode(bytes))}</p>`;
  }
}

async function hydrateWriterZipRecord(record: PerTabDocumentRecord, bytes: Uint8Array): Promise<void> {
  const imported = await importDocxBytesToWriterDoc(bytes);
  applyImportedDocxSetup(imported);
  record.writerHtml = imported.html || "<p><br></p>";
  const capturedSetup = captureActiveWriterTabSetup();
  record.writerSetup = {
    ...capturedSetup,
    customXmlParts: imported.customXmlParts ?? capturedSetup.customXmlParts,
    embeddings: imported.embeddings ?? capturedSetup.embeddings,
    signatures: imported.signatures ?? capturedSetup.signatures,
    signatureFiles: imported.signatureFiles ?? capturedSetup.signatureFiles
  };
  record.writerUiExtra = captureWriterUiExtraState();
}

async function hydrateSpreadsheetZipRecord(record: PerTabDocumentRecord, bytes: Uint8Array): Promise<void> {
  const workbook = await importXlsxWorkbookFromBytes(bytes);
  if (workbook.sheets.length > 0 && record.etState) {
    record.etState.sheets = workbook.sheets;
    record.etState.definedNames = Object.keys(workbook.definedNames).length > 0 ? workbook.definedNames : undefined;
    record.etState.isBookProtected = Boolean(workbook.isBookProtected);
    record.etState.workbookProtection = workbook.workbookProtection;
    captureBaselineEtFilters(workbook.sheets);
  }
}

function hydrateSpreadsheetCsvRecord(record: PerTabDocumentRecord, bytes: Uint8Array, title: string): void {
  const csvSheet = decodeCsvBytesToEtSheet(bytes, title);
  if (!record.etState) {
    record.etState = {
      selectedCoord: "A1",
      selectionEndCoord: "A1",
      activeSheetIndex: 0,
      sheets: [csvSheet]
    };
  } else {
    record.etState.sheets = [csvSheet];
    record.etState.activeSheetIndex = 0;
    record.etState.selectedCoord = "A1";
    record.etState.selectionAnchorCoord = undefined;
    record.etState.selectionEndCoord = "A1";
    record.etState.definedNames = undefined;
  }
  captureBaselineEtFilters(record.etState.sheets);
}

function resetWriterCleanHeaderState(): void {
  resetWriterTabSetupToDefault();
  resetHeaderFooterVariants();
  removeAllPageNumbers();
}

const MAX_ET_FORM_CELL_SNAPSHOT_ITEMS = 200;

export interface CollectedFormSubmissionSnapshot {
  fields: Record<string, string>;
  fieldOrder: string[];
}

function collectActiveFormSubmissionSnapshot(
  hooks: MainShellEditorHooks,
  tabId: string
): CollectedFormSubmissionSnapshot {
  const fields: Record<string, string> = {};
  const fieldOrder: string[] = [];
  const info = hooks.getTabInfoById(tabId);
  if (info?.kind === "pdf") {
    collectPdfFormFieldsIntoMap(info.record, info.isActive, fields, fieldOrder);
  } else if (info?.kind === "et" && info.record.etState) {
    collectEtCellsIntoMap(info.record, fields, fieldOrder);
  } else if (info?.kind === "writer") {
    collectWriterFieldsIntoMap(fields, fieldOrder);
  }
  if (Object.keys(fields).length === 0 && info?.kind === "writer") {
    const writerTxt = (typeof document !== "undefined" ? document.getElementById("wo-writer-active-page")?.textContent ?? "" : "").trim();
    if (writerTxt) {
      fields.ContentSummary = writerTxt.slice(0, 240);
      fieldOrder.push("ContentSummary");
    }
  }
  return { fields, fieldOrder };
}

function recordOrderedFieldEntry(
  out: Record<string, string>,
  fieldOrder: string[],
  key: string,
  val: string
): void {
  if (!(key in out)) {
    fieldOrder.push(key);
  }
  out[key] = val;
}

export function collectPdfFormFieldsIntoMap(
  record: PerTabDocumentRecord,
  isActive: boolean,
  out: Record<string, string>,
  fieldOrder: string[] = []
): void {
  try {
    const snap = isActive ? capturePdfTabSnapshot(record.pdfState?.blobUrl) : record.pdfState;
    if (!snap?.pagesJson) return;
    const pages = JSON.parse(snap.pagesJson) as Array<{
      strokes?: Array<{
        subVariant?: string;
        formFieldKey?: string;
        formFieldValue?: string;
        freeText?: string;
        labelText?: string;
        text?: string;
      }>;
    }>;
    const seenBaseCounts = new Map<string, number>();
    pages.forEach((pg, pIdx) => {
      (pg.strokes ?? []).forEach((st, sIdx) => {
        const rawFieldKey = (st.formFieldKey ?? "").trim();
        if (st.subVariant === "form_field" && rawFieldKey) {
          const uniqueKey = allocateUniqueFormFieldKey(rawFieldKey, seenBaseCounts, out);
          const rawVal = (st.formFieldValue ?? "").trim();
          const cleanVal = rawVal === "待填写" || rawVal === "Editable" ? "" : rawVal;
          recordOrderedFieldEntry(out, fieldOrder, uniqueKey, cleanVal);
          return;
        }
        const txt = (st.freeText || st.labelText || st.text || "").trim();
        if (txt) recordOrderedFieldEntry(out, fieldOrder, `Note_${pIdx + 1}_${sIdx + 1}`, txt);
      });
    });
  } catch (pdfErr: unknown) {
    if (pdfErr instanceof Error && pdfErr.message.length < 0) return;
  }
}

function parseEtCellNaturalOrder(coord: string): { row: number; col: number } {
  const match = /^([A-Z]+)(\d+)$/i.exec(coord.trim());
  if (!match) return { row: Number.MAX_SAFE_INTEGER, col: Number.MAX_SAFE_INTEGER };
  const letters = match[1]!.toUpperCase();
  let colNum = 0;
  for (let i = 0; i < letters.length; i += 1) {
    colNum = colNum * 26 + (letters.charCodeAt(i) - 64);
  }
  const rowNum = Number.parseInt(match[2]!, 10);
  return { row: Number.isFinite(rowNum) ? rowNum : Number.MAX_SAFE_INTEGER, col: colNum };
}

export function collectEtCellsFromWorksheet(
  sheet: EtWorksheetData,
  out: Record<string, string>,
  fieldOrder: string[] = []
): void {
  const nonEmptyEntries = Object.entries(sheet.cells).filter(([, val]) => String(val).trim().length > 0);
  nonEmptyEntries.sort(([leftCoord], [rightCoord]) => {
    const leftPos = parseEtCellNaturalOrder(leftCoord);
    const rightPos = parseEtCellNaturalOrder(rightCoord);
    if (leftPos.row !== rightPos.row) return leftPos.row - rightPos.row;
    if (leftPos.col !== rightPos.col) return leftPos.col - rightPos.col;
    return leftCoord.localeCompare(rightCoord);
  });
  for (const [coord, val] of nonEmptyEntries.slice(0, MAX_ET_FORM_CELL_SNAPSHOT_ITEMS)) {
    recordOrderedFieldEntry(out, fieldOrder, coord, String(val).trim().slice(0, 200));
  }
}

function collectEtCellsIntoMap(
  record: PerTabDocumentRecord,
  out: Record<string, string>,
  fieldOrder: string[] = []
): void {
  const firstSheet = record.etState?.sheets[record.etState.activeSheetIndex ?? 0] ?? record.etState?.sheets[0];
  if (!firstSheet) return;
  collectEtCellsFromWorksheet(firstSheet, out, fieldOrder);
}

function allocateUniqueFormFieldKey(
  baseKey: string,
  seenBaseCounts: Map<string, number>,
  existingOut: Readonly<Record<string, string>>
): string {
  const prevCount = seenBaseCounts.get(baseKey) ?? 0;
  let nextCount = prevCount + 1;
  let candidate = nextCount === 1 ? baseKey : `${baseKey}_${nextCount}`;
  while (candidate in existingOut) {
    nextCount += 1;
    candidate = `${baseKey}_${nextCount}`;
  }
  seenBaseCounts.set(baseKey, nextCount);
  return candidate;
}

function readWriterFormControlValue(ctrlEl: HTMLElement): string {
  const tag = ctrlEl.tagName.toLowerCase();
  const inputEl = tag === "input" ? (ctrlEl as HTMLInputElement) : ctrlEl.querySelector("input");
  if (inputEl) {
    const inType = (inputEl.type || "").toLowerCase();
    if (inType === "checkbox" || inType === "radio") {
      return inputEl.checked ? "true" : "false";
    }
    return (inputEl.value ?? "").trim();
  }
  const selectEl = tag === "select" ? (ctrlEl as HTMLSelectElement) : ctrlEl.querySelector("select");
  if (selectEl) return (selectEl.value ?? "").trim();
  const areaEl = tag === "textarea" ? (ctrlEl as HTMLTextAreaElement) : ctrlEl.querySelector("textarea");
  if (areaEl) return (areaEl.value ?? "").trim();
  if (ctrlEl.getAttribute("data-wo-cc") === "checkbox") {
    const checkedAttr = ctrlEl.getAttribute("data-wo-checked");
    if (checkedAttr === "1" || checkedAttr === "true") return "true";
    if (checkedAttr === "0" || checkedAttr === "false") return "false";
    const rawMark = (ctrlEl.textContent ?? "").trim();
    if (rawMark.includes("☑") || rawMark.includes("✓") || rawMark.includes("✔")) return "true";
    if (rawMark.includes("☐")) return "false";
  }
  return (ctrlEl.textContent ?? "").replace(/\u200B/g, "").trim();
}

function listWriterFormControls(rootEl: ParentNode): HTMLElement[] {
  const customCtrls = Array.from(rootEl.querySelectorAll<HTMLElement>("[data-wo-cc], [data-wo-form-field]"));
  const nativeCtrls = Array.from(rootEl.querySelectorAll<HTMLElement>("input, select, textarea")).filter(
    (nativeEl) => !customCtrls.some((wrapEl) => wrapEl === nativeEl || (typeof wrapEl.contains === "function" && wrapEl.contains(nativeEl)))
  );
  return [...customCtrls, ...nativeCtrls];
}

function resolveWriterControlRawKey(ctrlEl: HTMLElement, idx: number): string {
  return (
    ctrlEl.getAttribute("data-wo-cc-title") ||
    ctrlEl.getAttribute("data-wo-cc-tag") ||
    ctrlEl.getAttribute("data-wo-form-field") ||
    ctrlEl.getAttribute("name") ||
    ctrlEl.getAttribute("id") ||
    `Field_${idx + 1}`
  ).trim() || `Field_${idx + 1}`;
}

export function collectWriterFieldsFromContainer(
  rootEl: ParentNode,
  out: Record<string, string>,
  fieldOrder: string[] = []
): void {
  const controls = listWriterFormControls(rootEl);
  const seenBaseCounts = new Map<string, number>();
  controls.forEach((ctrlEl, idx) => {
    const rawKey = resolveWriterControlRawKey(ctrlEl, idx);
    const uniqueKey = allocateUniqueFormFieldKey(rawKey, seenBaseCounts, out);
    const val = readWriterFormControlValue(ctrlEl);
    recordOrderedFieldEntry(out, fieldOrder, uniqueKey, val.slice(0, 240));
  });
}

function writeWriterFormControlValue(ctrlEl: HTMLElement, nextVal: string): void {
  const tag = ctrlEl.tagName.toLowerCase();
  const inputEl = tag === "input" ? (ctrlEl as HTMLInputElement) : ctrlEl.querySelector("input");
  if (inputEl) {
    const inType = (inputEl.type || "").toLowerCase();
    if (inType === "checkbox" || inType === "radio") {
      inputEl.checked = nextVal === "true" || nextVal === "1";
    } else {
      inputEl.value = nextVal;
      inputEl.setAttribute("value", nextVal);
    }
    return;
  }
  const selectEl = tag === "select" ? (ctrlEl as HTMLSelectElement) : ctrlEl.querySelector("select");
  if (selectEl) {
    selectEl.value = nextVal;
    return;
  }
  const areaEl = tag === "textarea" ? (ctrlEl as HTMLTextAreaElement) : ctrlEl.querySelector("textarea");
  if (areaEl) {
    areaEl.value = nextVal;
    areaEl.textContent = nextVal;
    return;
  }
  if (ctrlEl.getAttribute("data-wo-cc") === "checkbox") {
    const isChecked = nextVal === "true" || nextVal === "1";
    ctrlEl.setAttribute("data-wo-checked", isChecked ? "true" : "false");
    ctrlEl.textContent = isChecked ? "☑" : "☐";
    return;
  }
  ctrlEl.textContent = nextVal;
}

function applyDraftFieldsIntoWriterPage(savedFields: Readonly<Record<string, string>>, record: PerTabDocumentRecord): boolean {
  if (typeof document === "undefined") return false;
  const pageEl = document.getElementById("wo-writer-active-page");
  if (!pageEl) return false;
  const controls = listWriterFormControls(pageEl);
  if (controls.length === 0 && typeof savedFields.ContentSummary === "string" && savedFields.ContentSummary.trim()) {
    pageEl.innerHTML = `<p>${escapeHtml(savedFields.ContentSummary)}</p>`;
    record.writerHtml = pageEl.innerHTML;
    return true;
  }
  const seenBaseCounts = new Map<string, number>();
  const allocatedKeys: Record<string, string> = {};
  let appliedAny = false;
  controls.forEach((ctrlEl, idx) => {
    const rawKey = resolveWriterControlRawKey(ctrlEl, idx);
    const uniqueKey = allocateUniqueFormFieldKey(rawKey, seenBaseCounts, allocatedKeys);
    allocatedKeys[uniqueKey] = "";
    if (uniqueKey in savedFields) {
      writeWriterFormControlValue(ctrlEl, savedFields[uniqueKey] ?? "");
      appliedAny = true;
    }
  });
  if (appliedAny) {
    record.writerHtml = pageEl.innerHTML;
  }
  return appliedAny;
}

interface DraftPdfFormStroke {
  tool: string;
  subVariant?: string;
  formFieldKey?: string;
  formFieldValue?: string;
  freeText?: string;
  labelText?: string;
  points: Array<{ x: number; y: number }>;
}

function upsertPdfDraftFieldStroke(strokes: DraftPdfFormStroke[], fieldKey: string, fieldVal: string): void {
  const existing = strokes.find((st) => st.subVariant === "form_field" && st.formFieldKey === fieldKey);
  if (existing) {
    existing.formFieldValue = fieldVal;
    existing.freeText = `${fieldKey}: ${fieldVal}`;
    existing.labelText = existing.freeText;
    return;
  }
  strokes.push({
    tool: "freetext",
    subVariant: "form_field",
    formFieldKey: fieldKey,
    formFieldValue: fieldVal,
    freeText: `${fieldKey}: ${fieldVal}`,
    labelText: `${fieldKey}: ${fieldVal}`,
    points: [{ x: 96, y: 160 + strokes.length * 42 }]
  });
}

function applyMatchedPdfDraftStrokesInPlace(
  pages: Array<{ strokes?: DraftPdfFormStroke[] }>,
  savedFields: Readonly<Record<string, string>>,
  matchedKeys: Set<string>
): boolean {
  const seenBaseCounts = new Map<string, number>();
  const allocatedKeys: Record<string, string> = {};
  let appliedAny = false;
  pages.forEach((pg, pIdx) => {
    const strokes = pg.strokes ?? (pg.strokes = []);
    strokes.forEach((st, sIdx) => {
      const baseKey = (st.formFieldKey ?? "").trim();
      if (st.subVariant === "form_field" && baseKey) {
        const uniqueKey = allocateUniqueFormFieldKey(baseKey, seenBaseCounts, allocatedKeys);
        allocatedKeys[uniqueKey] = "";
        const nextVal = (savedFields[uniqueKey] ?? "").trim();
        if (uniqueKey in savedFields && nextVal.length > 0) {
          st.formFieldValue = nextVal;
          st.freeText = `${baseKey}: ${nextVal}`;
          st.labelText = st.freeText;
          matchedKeys.add(uniqueKey);
          appliedAny = true;
        }
        return;
      }
      const noteKey = `Note_${pIdx + 1}_${sIdx + 1}`;
      const noteVal = (savedFields[noteKey] ?? "").trim();
      if (noteKey in savedFields && noteVal.length > 0) {
        st.freeText = noteVal;
        st.labelText = noteVal;
        matchedKeys.add(noteKey);
        appliedAny = true;
      }
    });
  });
  return appliedAny;
}

function appendUnmatchedPdfDraftEntries(
  pages: Array<{ strokes?: DraftPdfFormStroke[] }>,
  savedFields: Readonly<Record<string, string>>,
  matchedKeys: ReadonlySet<string>
): boolean {
  let appendedAny = false;
  for (const [fieldKey, rawVal] of Object.entries(savedFields)) {
    const fieldVal = rawVal.trim();
    if (!fieldVal || matchedKeys.has(fieldKey)) continue;
    const noteMatch = /^Note_(\d+)_(\d+)$/.exec(fieldKey);
    if (noteMatch) {
      const pageOneBased = Number.parseInt(noteMatch[1]!, 10);
      const targetIdx = Math.max(0, Math.min(pages.length - 1, pageOneBased - 1));
      const targetPage = pages[targetIdx]!;
      targetPage.strokes = targetPage.strokes ?? [];
      targetPage.strokes.push({
        tool: "freetext",
        freeText: fieldVal,
        labelText: fieldVal,
        points: [{ x: 96, y: 160 + targetPage.strokes.length * 42 }]
      });
      appendedAny = true;
      continue;
    }
    const firstPage = pages[0]!;
    firstPage.strokes = firstPage.strokes ?? [];
    upsertPdfDraftFieldStroke(firstPage.strokes, fieldKey, fieldVal);
    appendedAny = true;
  }
  return appendedAny;
}

export function applyDraftFieldsIntoPdfRecord(
  savedFields: Readonly<Record<string, string>>,
  record: PerTabDocumentRecord
): boolean {
  if (!record.pdfState?.pagesJson) return false;
  try {
    const pages = JSON.parse(record.pdfState.pagesJson) as Array<{ strokes?: DraftPdfFormStroke[] }>;
    if (pages.length === 0) return false;
    const matchedKeys = new Set<string>();
    const appliedInPlace = applyMatchedPdfDraftStrokesInPlace(pages, savedFields, matchedKeys);
    const appendedFallback = appendUnmatchedPdfDraftEntries(pages, savedFields, matchedKeys);
    if (!appliedInPlace && !appendedFallback) return false;
    record.pdfState.pagesJson = JSON.stringify(pages);
    restorePdfTabSnapshot(record.pdfState);
    return true;
  } catch (pdfDraftErr: unknown) {
    return pdfDraftErr instanceof Error ? false : false;
  }
}

export function restoreSubmitFormDraftIntoActiveTab(
  hooks: MainShellEditorHooks,
  tabId: string,
  fileId: string,
  scopeKey: string
): boolean {
  if (!fileId || !tabId || typeof localStorage === "undefined") return false;
  const info = hooks.getTabInfoById(tabId);
  if (!info) return false;
  try {
    const rawStr = localStorage.getItem(buildFormDraftStorageKey(fileId, scopeKey));
    if (!rawStr) return false;
    const parsed = JSON.parse(rawStr) as { fields?: Record<string, string> };
    const savedFields = parsed?.fields;
    if (!savedFields || typeof savedFields !== "object" || !hasAnyFilledValueInFields(savedFields)) return false;
    if (info.kind === "writer") {
      return applyDraftFieldsIntoWriterPage(savedFields, info.record);
    }
    if (info.kind === "et" && info.record.etState) {
      const sheet = info.record.etState.sheets[info.record.etState.activeSheetIndex ?? 0] ?? info.record.etState.sheets[0];
      if (!sheet) return false;
      let restoredCell = false;
      for (const [coordKey, cellVal] of Object.entries(savedFields)) {
        if (parseCellCoordString(coordKey)) {
          sheet.cells[coordKey] = cellVal;
          delete sheet.externalFormulaCache?.[coordKey];
          restoredCell = true;
        }
      }
      if (restoredCell) hooks.rerenderShell();
      return restoredCell;
    }
    if (info.kind === "pdf") {
      const restoredPdf = applyDraftFieldsIntoPdfRecord(savedFields, info.record);
      if (restoredPdf) hooks.rerenderShell();
      return restoredPdf;
    }
    return false;
  } catch (restoreErr: unknown) {
    return restoreErr instanceof Error ? false : false;
  }
}

export function highlightAndFocusInvalidFormElement(targetEl: HTMLElement | null): void {
  if (!targetEl) return;
  targetEl.classList?.add("wo-form-field-invalid");
  targetEl.setAttribute?.("aria-invalid", "true");
  if (typeof targetEl.scrollIntoView === "function") {
    targetEl.scrollIntoView({ behavior: "smooth", block: "center" });
  }
  const tag = (targetEl.tagName || "").toLowerCase();
  if (tag === "input" || tag === "select" || tag === "textarea") {
    targetEl.focus?.();
    return;
  }
  const nestedInput = typeof targetEl.querySelector === "function"
    ? targetEl.querySelector<HTMLElement>("input, select, textarea")
    : null;
  if (nestedInput) {
    nestedInput.focus?.();
    return;
  }
  if (!targetEl.hasAttribute?.("tabindex") && targetEl.getAttribute?.("contenteditable") !== "true") {
    targetEl.setAttribute?.("tabindex", "-1");
  }
  targetEl.focus?.();
}

export function isSingleRequiredElementUnfilled(reqEl: HTMLElement, rootScope: ParentNode): boolean {
  const tag = (reqEl.tagName || "").toLowerCase();
  if (tag === "input") {
    const inputEl = reqEl as HTMLInputElement;
    const inType = (inputEl.type || "").toLowerCase();
    if (inType === "radio" && inputEl.name) {
      const allRadios = Array.from(rootScope.querySelectorAll<HTMLInputElement>("input[type='radio']")).filter(
        (radioItem) => radioItem.name === inputEl.name
      );
      return !allRadios.some((radioItem) => radioItem.checked);
    }
    if (inType === "checkbox" || inType === "radio") return !inputEl.checked;
    return (inputEl.value ?? "").trim().length === 0;
  }
  const val = readWriterFormControlValue(reqEl);
  if (reqEl.getAttribute("data-wo-cc") === "checkbox") return val !== "true";
  const placeholder = (reqEl.getAttribute("data-wo-placeholder") || reqEl.getAttribute("placeholder") || "").trim();
  return val.length === 0 || (placeholder.length > 0 && val === placeholder);
}

export function validateActiveFormBeforeSubmit(
  hooks: MainShellEditorHooks,
  tabId: string
): { valid: boolean; reason?: string } {
  const isEn = getLocale() === "en-US";
  const rootContainer: ParentNode | null =
    typeof document !== "undefined"
      ? (document.getElementById("wo-writer-active-page") ?? document.getElementById("wo-app-root") ?? document.body)
      : null;
  if (rootContainer) {
    const requiredEls = Array.from(
      rootContainer.querySelectorAll<HTMLElement>('[required], [aria-required="true"], [data-wo-required="true"]')
    );
    for (const reqEl of requiredEls) {
      if (isSingleRequiredElementUnfilled(reqEl, rootContainer)) {
        highlightAndFocusInvalidFormElement(reqEl);
        return {
          valid: false,
          reason: isEn ? "Please fill in all required fields before submitting" : "请先填写未完成的必填项后再提交表单"
        };
      }
    }
  }
  const snap = collectActiveFormSubmissionSnapshot(hooks, tabId);
  if (!hasAnyFilledValueInFields(snap.fields)) {
    const firstFocusable = rootContainer
      ? rootContainer.querySelector<HTMLElement>("[data-wo-cc], [data-wo-form-field], input, textarea, select, td[data-coord]")
      : null;
    highlightAndFocusInvalidFormElement(firstFocusable);
    return {
      valid: false,
      reason: isEn ? "Form is empty — please enter at least one field before submitting" : "表单尚未填写任何有效内容，请填写后再提交"
    };
  }
  return { valid: true };
}

function collectWriterFieldsIntoMap(out: Record<string, string>, fieldOrder: string[] = []): void {
  if (typeof document === "undefined") return;
  const pageEl = document.getElementById("wo-writer-active-page");
  if (!pageEl) return;
  collectWriterFieldsFromContainer(pageEl, out, fieldOrder);
}

function isBlankSeedPayload(bytes: Uint8Array, isZipContainer: boolean): boolean {
  if (bytes.byteLength === 0) return true;
  if (isZipContainer) return false;
  if (bytes.byteLength > 4 && bytes[0] === 0x25 && bytes[1] === 0x50) return false;
  const head = new TextDecoder().decode(bytes.subarray(0, Math.min(bytes.byteLength, 48)));
  return head.startsWith("DOCSPACE_INITIAL_DOCUMENT_V1:");
}

function resetRecordToBlankDocument(kind: WoComponentKind, record: PerTabDocumentRecord): void {
  if (kind === "writer") {
    record.writerHtml = "<p><br></p>";
    record.writerSetup = undefined;
    record.writerUiExtra = undefined;
    return;
  }
  if (kind === "et") {
    record.etState = {
      selectedCoord: "A1",
      selectionEndCoord: "A1",
      activeSheetIndex: 0,
      sheets: [{ sheetName: "Sheet1", cells: {}, styles: {} }]
    };
    captureBaselineEtFilters(record.etState.sheets);
    return;
  }
  if (kind === "wpp") {
    setWppSlideMasterConfig(undefined);
    record.wppSlides = [{ slideId: "slide-1", headline: "", subtitle: "", bullets: [], speakerNotes: "" }];
    record.activeSlideIndex = 0;
    record.wppMasterJson = JSON.stringify(getWppSlideMasterConfig());
    return;
  }
  if (kind === "pdf") {
    resetPdfTransientToolAndFindState();
    loadExtractedPdfPagesIntoStore([{ pageNumber: 1, title: "", paragraphs: [], rawParagraphs: [], tableRows: [] }]);
    record.pdfState = capturePdfTabSnapshot(undefined);
  }
}

async function hydratePdfTabRecord(record: PerTabDocumentRecord, bytes: Uint8Array, title: string): Promise<void> {
  revokeActivePdfObjectUrl();
  resetPdfTransientToolAndFindState();
  if (bytes.byteLength > 0) {
    const headerPreview = new TextDecoder("latin1").decode(bytes.subarray(0, Math.min(bytes.byteLength, 1024)));
    if (!headerPreview.includes("%PDF-")) {
      throw new Error(t("docspace.r18.corruptedPdfHeaderErr"));
    }
  }
  if (bytes.byteLength > 4) {
    originalPdfRawBytes = new Uint8Array(bytes);
    record.rawPdfBytes = new Uint8Array(bytes);
    if (typeof Blob !== "undefined" && typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
      activePdfObjectUrl = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: "application/pdf" }));
    }
    const extracted = await extractRealPdfPagesFromBinary(bytes, title);
    if (extracted.length > 0) {
      loadExtractedPdfPagesIntoStore(extracted);
      record.pdfState = capturePdfTabSnapshot(activePdfObjectUrl || undefined);
      return;
    }
  }
  loadExtractedPdfPagesIntoStore([{ pageNumber: 1, title: "", paragraphs: [], rawParagraphs: [], tableRows: [] }]);
  record.pdfState = capturePdfTabSnapshot(activePdfObjectUrl || undefined);
}

function serializeWriterKernelToDocxBytes(record: PerTabDocumentRecord, isActive: boolean): Uint8Array {
  const activePageEl = isActive && typeof document !== "undefined" ? document.getElementById("wo-writer-active-page") : null;
  const liveHtml = activePageEl ? activePageEl.innerHTML : (record.writerHtml ?? "<p></p>");
  const exportHtml = wrapWriterHtmlWithHeadingOutlineSpec(liveHtml, activePageEl, record.writerUiExtra?.headingOutlineSpec);
  const setup = activePageEl ? captureActiveWriterTabSetup() : record.writerSetup;
  const fallbackSetup = record.writerSetup;
  const mergedHf = setup?.headerFooter
    ? {
        ...setup.headerFooter,
        ...(setup.headerFooter.rawHeaderParts ?? fallbackSetup?.headerFooter?.rawHeaderParts
          ? { rawHeaderParts: setup.headerFooter.rawHeaderParts ?? fallbackSetup?.headerFooter?.rawHeaderParts }
          : {}),
        ...(setup.headerFooter.rawFooterParts ?? fallbackSetup?.headerFooter?.rawFooterParts
          ? { rawFooterParts: setup.headerFooter.rawFooterParts ?? fallbackSetup?.headerFooter?.rawFooterParts }
          : {})
      }
    : undefined;
  return exportWriterDocToDocxBytes(
    exportHtml,
    setup
      ? {
          section: {
            ...(fallbackSetup?.section?.pageNumberFormat ? { pageNumberFormat: fallbackSetup.section.pageNumberFormat } : {}),
            ...(fallbackSetup?.section?.pageNumberStart !== undefined ? { pageNumberStart: fallbackSetup.section.pageNumberStart } : {}),
            ...setup.section
          },
          headerFooter: mergedHf,
          watermark: setup.watermark,
          pageBackgroundHex: setup.pageBackgroundHex,
          pageBorders: setup.pageBorders,
          protection: setup.protection,
          notesSettings: setup.notesSettings,
          customXmlParts: setup.customXmlParts ?? fallbackSetup?.customXmlParts,
          embeddings: convertDocxEmbeddingsMapToEntries(setup.embeddings ?? fallbackSetup?.embeddings),
          signatureFiles: setup.signatureFiles ?? fallbackSetup?.signatureFiles
        }
      : undefined
  );
}

function serializeEtRecordToBytes(etState: EtSpreadsheetState): Uint8Array {
  const exportSheets = stripSessionLocalFiltersFromEtSheets(etState.sheets);
  if (isActiveSessionCsvSource) {
    const safeIdx = Math.max(0, Math.min(etState.activeSheetIndex ?? 0, exportSheets.length - 1));
    const targetSheet = exportSheets[safeIdx] ?? { sheetName: "Sheet1", cells: {}, styles: {} };
    return encodeEtSheetToCsvBytes(targetSheet, exportSheets, etState.definedNames);
  }
  const wbProtMeta = (etState as EtSpreadsheetState & { workbookProtection?: unknown }).workbookProtection;
  const exportOpts = {
    isBookProtected: Boolean(etState.isBookProtected),
    ...(wbProtMeta ? { workbookProtection: wbProtMeta } : {})
  } as Parameters<typeof exportEtSheetsToXlsxBytes>[2];
  return exportEtSheetsToXlsxBytes(exportSheets, etState.definedNames, exportOpts);
}

function serializeWppRecordToBytes(record: PerTabDocumentRecord, isActive: boolean): Uint8Array {
  if (isActive) {
    return exportWppSlidesToPptxBytes(record.wppSlides ?? []);
  }
  const prevMaster = { ...getWppSlideMasterConfig() };
  try {
    setWppSlideMasterConfig(record.wppMasterJson ? parseWppMasterConfigSafe(record.wppMasterJson) : undefined);
    return exportWppSlidesToPptxBytes(record.wppSlides ?? []);
  } finally {
    setWppSlideMasterConfig(prevMaster);
  }
}

async function serializeBoundKernelToBytes(hooks: MainShellEditorHooks, tabId: string): Promise<Uint8Array> {
  if (isDocumentLoadBlocked) {
    throw new Error(t("docspace.r18.corruptedLoadExportBlockedErr"));
  }
  const info = hooks.getTabInfoById(tabId);
  if (!info) {
    throw new Error("Bound editor tab is no longer active");
  }
  const { kind, record, isActive } = info;
  if (kind === "writer") {
    return serializeWriterKernelToDocxBytes(record, isActive);
  }
  if (kind === "et" && record.etState) {
    return serializeEtRecordToBytes(record.etState);
  }
  if (kind === "wpp" && record.wppSlides) {
    return serializeWppRecordToBytes(record, isActive);
  }
  if (kind === "pdf") {
    const curPdfDigest = computeRecordContentDigest(hooks, tabId);
    if (originalPdfRawBytes && curPdfDigest === originalPdfInitialDigest) {
      return new Uint8Array(originalPdfRawBytes);
    }
    restorePdfTabSnapshot(record.pdfState);
    return exportAnnotatedPdfBytes(originalPdfRawBytes ?? undefined);
  }
  return new TextEncoder().encode(record.writerHtml ?? "");
}

export function applyIncomingCollabDelta(
  hooks: MainShellEditorHooks,
  tabId: string,
  opKind: string,
  payload: Record<string, unknown>
): void {
  if (isDocumentLoadBlocked) return;
  const info = hooks.getTabInfoById(tabId);
  if (!info) return;
  hasReceivedRemoteDelta = true;
  isApplyingRemoteDelta = true;
  try {
    applyDeltaByComponent(hooks, tabId, info.kind, info.record, info.isActive, opKind, payload);
    lastRemoteSyncedDigest = computeRecordContentDigest(hooks, tabId);
  } finally {
    isApplyingRemoteDelta = false;
  }
}

function isWriterEditorCaretFocused(pageEl: HTMLElement): boolean {
  const activeEl = typeof document !== "undefined" ? document.activeElement : null;
  if (!activeEl) return false;
  if (pageEl.contains(activeEl)) return true;
  return activeEl.classList.contains("wo-typo-input") || Boolean(activeEl.closest(".wo-typo-pageview"));
}

export function applyParagraphDiffToWriterPage(safeHtml: string): void {
  const pageEl = typeof document !== "undefined" ? document.getElementById("wo-writer-active-page") : null;
  if (!pageEl || typeof DOMParser === "undefined" || !isWriterEditorCaretFocused(pageEl)) {
    applyRemoteCollabHtmlToWriterCanvas(safeHtml);
    return;
  }
  const activeBlock = getActiveWriterPageSourceBlock(pageEl);
  const curChildren = Array.from(pageEl.children);
  const activeIdx = activeBlock ? curChildren.indexOf(activeBlock) : -1;
  if (!activeBlock || activeIdx < 0) {
    applyRemoteCollabHtmlToWriterCanvas(safeHtml);
    return;
  }
  const nextDoc = new DOMParser().parseFromString(safeHtml, "text/html");
  const nextChildren = Array.from(nextDoc.body.children);
  if (nextChildren.length === 0) return;
  reconcileWriterBlockChildrenAligned(pageEl, curChildren, nextChildren, activeBlock, activeIdx);
  requestActiveWriterTypoRelayout();
}

function resolveRemoteSlotForActiveBlock(
  curBefore: readonly Element[],
  curAfter: readonly Element[],
  nextMid: readonly Element[],
  activeBlock: Element
): { beforeSlice: Element[]; afterSlice: Element[] } {
  if (nextMid.length === 0) {
    return { beforeSlice: [], afterSlice: [] };
  }
  if (curBefore.length + 1 + curAfter.length === nextMid.length) {
    return { beforeSlice: nextMid.slice(0, curBefore.length), afterSlice: nextMid.slice(curBefore.length + 1) };
  }
  const exactIdx = nextMid.findIndex((item) => item.outerHTML === activeBlock.outerHTML);
  if (exactIdx >= 0) {
    return { beforeSlice: nextMid.slice(0, exactIdx), afterSlice: nextMid.slice(exactIdx + 1) };
  }
  const prevAnchor = curBefore[curBefore.length - 1];
  const prevHit = prevAnchor ? nextMid.findIndex((item) => item.outerHTML === prevAnchor.outerHTML) : -1;
  if (prevHit >= 0 && prevHit + 1 < nextMid.length) {
    return { beforeSlice: nextMid.slice(0, prevHit + 1), afterSlice: nextMid.slice(prevHit + 2) };
  }
  const nextAnchor = curAfter[0];
  const afterHit = nextAnchor ? nextMid.findIndex((item) => item.outerHTML === nextAnchor.outerHTML) : -1;
  if (afterHit > 0) {
    return { beforeSlice: nextMid.slice(0, afterHit - 1), afterSlice: nextMid.slice(afterHit) };
  }
  if (afterHit === 0) {
    return { beforeSlice: [], afterSlice: [...nextMid] };
  }
  const activeText = (activeBlock.textContent ?? "").trim();
  const textHit = activeText
    ? nextMid.findIndex((item) => item.tagName === activeBlock.tagName && (activeText.includes((item.textContent ?? "").trim()) || (item.textContent ?? "").trim().includes(activeText)))
    : -1;
  const fallbackSlot = textHit >= 0 ? textHit : Math.min(curBefore.length, nextMid.length - 1);
  return { beforeSlice: nextMid.slice(0, fallbackSlot), afterSlice: nextMid.slice(fallbackSlot + 1) };
}

function patchSiblingSegmentAroundAnchor(
  pageEl: HTMLElement,
  curSeg: readonly Element[],
  nextSeg: readonly Element[],
  refNode: Node | null
): void {
  const commonCount = Math.min(curSeg.length, nextSeg.length);
  for (let i = 0; i < commonCount; i += 1) {
    if (curSeg[i]!.outerHTML !== nextSeg[i]!.outerHTML) {
      curSeg[i]!.replaceWith(nextSeg[i]!.cloneNode(true));
    }
  }
  for (let i = commonCount; i < nextSeg.length; i += 1) {
    pageEl.insertBefore(nextSeg[i]!.cloneNode(true), refNode);
  }
  for (let i = curSeg.length - 1; i >= nextSeg.length; i -= 1) {
    curSeg[i]!.remove();
  }
}

function reconcileWriterBlockChildrenAligned(
  pageEl: HTMLElement,
  curChildren: readonly Element[],
  nextChildren: readonly Element[],
  activeBlock: Element,
  activeIdx: number
): void {
  let prefixLen = 0;
  while (
    prefixLen < activeIdx &&
    prefixLen < nextChildren.length &&
    curChildren[prefixLen]!.outerHTML === nextChildren[prefixLen]!.outerHTML
  ) {
    prefixLen += 1;
  }
  let suffixLen = 0;
  while (
    curChildren.length - 1 - suffixLen > activeIdx &&
    nextChildren.length - 1 - suffixLen >= prefixLen &&
    curChildren[curChildren.length - 1 - suffixLen]!.outerHTML === nextChildren[nextChildren.length - 1 - suffixLen]!.outerHTML
  ) {
    suffixLen += 1;
  }
  const curBefore = curChildren.slice(prefixLen, activeIdx);
  const curAfter = curChildren.slice(activeIdx + 1, curChildren.length - suffixLen);
  const nextMid = nextChildren.slice(prefixLen, nextChildren.length - suffixLen);
  const { beforeSlice, afterSlice } = resolveRemoteSlotForActiveBlock(curBefore, curAfter, nextMid, activeBlock);
  patchSiblingSegmentAroundAnchor(pageEl, curBefore, beforeSlice, activeBlock);
  const suffixHeadNode = suffixLen > 0 ? curChildren[curChildren.length - suffixLen]! : null;
  patchSiblingSegmentAroundAnchor(pageEl, curAfter, afterSlice, suffixHeadNode);
}

function getActiveEtEditingCellInfo(record: PerTabDocumentRecord): { coord: string; draftValue: string } | null {
  if (typeof document === "undefined") return null;
  const inlineEditor = document.querySelector<HTMLInputElement>(".et-inline-cell-editor");
  if (inlineEditor) {
    const coord = inlineEditor.closest<HTMLElement>("td[data-coord]")?.dataset.coord ?? record.etState?.selectedCoord ?? "";
    if (coord) return { coord, draftValue: inlineEditor.value };
  }
  if (document.activeElement instanceof HTMLInputElement && document.activeElement.classList.contains("et-formula-input")) {
    const coord = record.etState?.selectedCoord ?? "";
    if (coord) return { coord, draftValue: document.activeElement.value };
  }
  return null;
}

function mergeLocalIsolatedFiltersIntoSheets(
  prevSheets: readonly EtWorksheetData[],
  incomingSheets: readonly EtWorksheetData[]
): EtWorksheetData[] {
  if (!isSessionCustomFilterIsolated) return incomingSheets as EtWorksheetData[];
  const localFilterSnapshots = new Map<string, EtSheetFilterBaseline>();
  for (const prevSh of prevSheets) {
    localFilterSnapshots.set(prevSh.sheetName, {
      isAutoFilterEnabled: prevSh.isAutoFilterEnabled,
      autoFilterHiddenByCol: prevSh.autoFilterHiddenByCol,
      autoFilterCustomByCol: prevSh.autoFilterCustomByCol,
      filterHiddenRows: prevSh.filterHiddenRows
    });
  }
  return incomingSheets.map((incSh) => {
    const localSnap = localFilterSnapshots.get(incSh.sheetName);
    return localSnap ? { ...incSh, ...localSnap } : incSh;
  });
}

const PURE_NUMERIC_STR_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;
const ET_TAIL_WIDGET_SELECTOR = "select, button, .et-dv-arrow, .et-dropdown-btn, .et-fill-handle-dot";

function formatNumericByEtStyleCode(numVal: number, rawFmt: string): string {
  const fmtLower = rawFmt.toLowerCase();
  const decMatch = /\.([0#]+)/.exec(rawFmt);
  if (rawFmt.includes("%") || fmtLower.includes("percent")) {
    const pctDecimals = decMatch ? decMatch[1]!.length : fmtLower === "numfmt_percent" ? 1 : 2;
    return `${(numVal * 100).toFixed(pctDecimals)}%`;
  }
  if (rawFmt.includes("¥") || rawFmt.includes("￥") || fmtLower.includes("currency")) {
    const currDecimals = decMatch ? decMatch[1]!.length : 2;
    return `¥${numVal.toLocaleString("en-US", { minimumFractionDigits: currDecimals, maximumFractionDigits: currDecimals })}`;
  }
  if (rawFmt.includes("$")) {
    const usdDecimals = decMatch ? decMatch[1]!.length : 2;
    return `$${numVal.toLocaleString("en-US", { minimumFractionDigits: usdDecimals, maximumFractionDigits: usdDecimals })}`;
  }
  if (rawFmt.includes(",") || fmtLower.includes("comma")) {
    const commaDecimals = decMatch ? decMatch[1]!.length : 2;
    return numVal.toLocaleString("en-US", { minimumFractionDigits: commaDecimals, maximumFractionDigits: commaDecimals });
  }
  if (/^0\.(0+)$/.test(rawFmt) && decMatch) {
    return numVal.toFixed(decMatch[1]!.length);
  }
  return String(numVal);
}

function computeEvaluatedEtCellText(
  cellCoord: string,
  sheet: EtWorksheetData,
  etState: EtSpreadsheetState
): string {
  const evaluated = evaluateCellDisplayValue(cellCoord, sheet.cells, etState);
  const rawStyle = sheet.styles?.[cellCoord] as { numberFormat?: string; numFmt?: string } | undefined;
  const fmtCode = (rawStyle?.numberFormat || rawStyle?.numFmt || "").trim();
  if (!fmtCode || fmtCode === "General" || fmtCode === "常规" || fmtCode === "NumFmt_General") {
    return evaluated;
  }
  const trimmedEval = evaluated.trim();
  if (!trimmedEval || !PURE_NUMERIC_STR_RE.test(trimmedEval)) {
    return evaluated;
  }
  const parsedNum = Number(trimmedEval);
  return Number.isFinite(parsedNum) ? formatNumericByEtStyleCode(parsedNum, fmtCode) : evaluated;
}

function updateEtCellDomTextPreservingWidgets(tdEl: HTMLTableCellElement, displayText: string): void {
  if (tdEl.children.length === 0) {
    tdEl.textContent = displayText;
    return;
  }
  const explicitCarrier = tdEl.querySelector<HTMLElement>(
    ".et-cell-text, .et-cell-value, .et-cf-text, [data-et-cell-text]"
  );
  if (explicitCarrier) {
    explicitCarrier.textContent = displayText;
    return;
  }
  const directTextNodes = Array.from(tdEl.childNodes).filter((nodeItem): nodeItem is Text => nodeItem.nodeType === 3);
  if (directTextNodes.length > 0) {
    const primaryNode = directTextNodes.find((txtNode) => (txtNode.nodeValue ?? "").trim().length > 0) ?? directTextNodes[0]!;
    for (const txtNode of directTextNodes) {
      txtNode.nodeValue = txtNode === primaryNode ? displayText : "";
    }
    return;
  }
  const carrierSpan = document.createElement("span");
  carrierSpan.className = "et-cell-text";
  carrierSpan.dataset.etCellText = "1";
  carrierSpan.textContent = displayText;
  const tailWidget = tdEl.querySelector(ET_TAIL_WIDGET_SELECTOR);
  if (tailWidget && tailWidget.parentElement === tdEl) {
    tdEl.insertBefore(carrierSpan, tailWidget);
  } else {
    tdEl.appendChild(carrierSpan);
  }
}

export function refreshNonEditingEtDomCells(
  sheet: NonNullable<PerTabDocumentRecord["etState"]>["sheets"][number],
  editingCoord: string,
  etState?: EtSpreadsheetState
): void {
  if (typeof document === "undefined") return;
  const effectiveEtState: EtSpreadsheetState = etState ?? {
    selectedCoord: "A1",
    selectionEndCoord: "A1",
    activeSheetIndex: 0,
    sheets: [sheet]
  };
  document.querySelectorAll<HTMLTableCellElement>("td[data-coord]").forEach((tdEl) => {
    const cellCoord = tdEl.dataset.coord ?? "";
    if (!cellCoord || cellCoord === editingCoord || tdEl.querySelector(".et-inline-cell-editor")) return;
    const displayText = computeEvaluatedEtCellText(cellCoord, sheet, effectiveEtState);
    updateEtCellDomTextPreservingWidgets(tdEl, displayText);
  });
}

function normalizeOptionalCollection(rawVal: unknown): unknown {
  if (rawVal === undefined || rawVal === null) return null;
  if (Array.isArray(rawVal)) return rawVal.length > 0 ? rawVal : null;
  if (typeof rawVal === "object") {
    return Object.keys(rawVal as Record<string, unknown>).length > 0 ? rawVal : null;
  }
  return rawVal;
}

function extractEtSheetStructuralDigest(sheet: EtWorksheetData): string {
  const extSheet = sheet as unknown as Record<string, unknown>;
  return JSON.stringify({
    name: sheet.sheetName,
    merges: normalizeOptionalCollection(sheet.merges),
    rowHeights: normalizeOptionalCollection(extSheet.rowHeights),
    colWidths: normalizeOptionalCollection(extSheet.colWidths),
    charts: normalizeOptionalCollection(extSheet.charts),
    pivotTables: normalizeOptionalCollection(extSheet.pivotTables),
    conditionalFormats: normalizeOptionalCollection(extSheet.conditionalFormats),
    dataValidations: normalizeOptionalCollection(extSheet.dataValidations),
    sparklines: normalizeOptionalCollection(extSheet.sparklines)
  });
}

function reconcileEtUndoHistoryForRemoteSheets(
  tabId: string,
  prevSheets: readonly EtWorksheetData[],
  nextSheets: readonly EtWorksheetData[],
  prevNames: Record<string, string> | undefined,
  nextNames: Record<string, string> | undefined
): void {
  if (!tabId) return;
  const namesUnchanged = JSON.stringify(prevNames ?? null) === JSON.stringify(nextNames ?? null);
  const sameStructure =
    namesUnchanged &&
    prevSheets.length === nextSheets.length &&
    prevSheets.every((prevSh, idx) => extractEtSheetStructuralDigest(prevSh) === extractEtSheetStructuralDigest(nextSheets[idx]!));
  if (!sameStructure) {
    clearTabHistory(tabId);
    return;
  }
  const cellPatches: Array<{ sheetIdx: number; sheetName: string; coord: string; val: string }> = [];
  nextSheets.forEach((nextSh, sheetIdx) => {
    const prevCells = prevSheets[sheetIdx]!.cells;
    const allCoords = new Set([...Object.keys(prevCells), ...Object.keys(nextSh.cells)]);
    for (const coord of allCoords) {
      const oldVal = prevCells[coord] ?? "";
      const newVal = nextSh.cells[coord] ?? "";
      if (oldVal !== newVal) {
        cellPatches.push({ sheetIdx, sheetName: nextSh.sheetName, coord, val: newVal });
      }
    }
  });
  if (cellPatches.length > 250) {
    clearTabHistory(tabId);
    return;
  }
  for (const patch of cellPatches) {
    const parsed = parseCellCoordString(patch.coord);
    patchTabHistoryForRemoteEtCell(tabId, patch.sheetIdx, parsed?.row ?? 1, parsed?.col ?? 0, patch.val, patch.coord, patch.sheetName);
  }
}

function applyRemoteEtSheetsWithEditorGuard(
  hooks: MainShellEditorHooks,
  tabId: string,
  record: PerTabDocumentRecord,
  isActive: boolean,
  incomingSheets: NonNullable<PerTabDocumentRecord["etState"]>["sheets"],
  incomingDefinedNames?: Record<string, string>
): void {
  if (!record.etState) return;
  const prevSheets = record.etState.sheets;
  const prevNames = record.etState.definedNames;
  const editingInfo = isActive ? getActiveEtEditingCellInfo(record) : null;
  const mergedSheets = mergeLocalIsolatedFiltersIntoSheets(prevSheets, incomingSheets);
  const resolvedNames =
    incomingDefinedNames !== undefined
      ? (Object.keys(incomingDefinedNames).length > 0 ? incomingDefinedNames : undefined)
      : prevNames;
  reconcileEtUndoHistoryForRemoteSheets(tabId, prevSheets, mergedSheets, prevNames, resolvedNames);
  record.etState.sheets = mergedSheets;
  record.etState.activeSheetIndex = Math.max(
    0,
    Math.min(record.etState.activeSheetIndex ?? 0, Math.max(0, incomingSheets.length - 1))
  );
  record.etState.definedNames = resolvedNames;
  if (!isActive) return;
  if (!editingInfo) {
    hooks.rerenderShell();
    return;
  }
  const activeSheet = record.etState.sheets[record.etState.activeSheetIndex] ?? record.etState.sheets[0];
  if (activeSheet) {
    refreshNonEditingEtDomCells(activeSheet, editingInfo.coord, record.etState);
  }
}

function resolveTargetEtSheetForCellSet(
  etState: NonNullable<PerTabDocumentRecord["etState"]>,
  payload: Record<string, unknown>
): {
  targetSheet: NonNullable<PerTabDocumentRecord["etState"]>["sheets"][number] | undefined;
  resolvedSheetIndex: number;
  isCurrentActiveSheet: boolean;
} {
  const sheetName = typeof payload.sheetName === "string" ? payload.sheetName.trim() : "";
  const rawIdx = typeof payload.sheetIndex === "number" && Number.isInteger(payload.sheetIndex) ? payload.sheetIndex : -1;
  let resolvedIdx = -1;
  if (sheetName) {
    resolvedIdx = etState.sheets.findIndex((sh) => sh.sheetName === sheetName);
  }
  if (resolvedIdx < 0 && rawIdx >= 0 && rawIdx < etState.sheets.length) {
    resolvedIdx = rawIdx;
  }
  if (resolvedIdx < 0) {
    resolvedIdx = etState.activeSheetIndex;
  }
  return {
    targetSheet: etState.sheets[resolvedIdx],
    resolvedSheetIndex: resolvedIdx,
    isCurrentActiveSheet: resolvedIdx === etState.activeSheetIndex
  };
}

function applyRemoteWriterSetupDelta(record: PerTabDocumentRecord, isActive: boolean, rawSetup: unknown): void {
  if (!rawSetup || typeof rawSetup !== "object") return;
  const incoming = rawSetup as Partial<DocxImportedDocument>;
  if (!incoming.section || !incoming.headerFooter) return;
  const baseSetup = record.writerSetup ?? (isActive ? captureActiveWriterTabSetup() : undefined);
  const rawHeaderParts = incoming.headerFooter.rawHeaderParts ?? baseSetup?.headerFooter?.rawHeaderParts;
  const rawFooterParts = incoming.headerFooter.rawFooterParts ?? baseSetup?.headerFooter?.rawFooterParts;
  const mergedHeaderFooter = {
    ...incoming.headerFooter,
    ...(rawHeaderParts ? { rawHeaderParts } : {}),
    ...(rawFooterParts ? { rawFooterParts } : {})
  };
  const mergedSetup: DocxImportedDocument = {
    html: record.writerHtml ?? "",
    hasCustomHeaderFooter: incoming.hasCustomHeaderFooter ?? true,
    section: incoming.section,
    headerFooter: mergedHeaderFooter,
    watermark: incoming.watermark,
    pageBackgroundHex: incoming.pageBackgroundHex,
    pageBorders: incoming.pageBorders,
    protection: incoming.protection,
    notesSettings: incoming.notesSettings,
    customXmlParts: baseSetup?.customXmlParts,
    embeddings: baseSetup?.embeddings,
    signatures: baseSetup?.signatures,
    signatureFiles: baseSetup?.signatureFiles
  };
  record.writerSetup = mergedSetup;
  if (isActive) {
    applyImportedDocxSetup(mergedSetup);
    refreshMountedWriterPageSetup();
  }
}

function applyRemoteEtCellSetDelta(
  hooks: MainShellEditorHooks,
  tabId: string,
  record: PerTabDocumentRecord,
  isActive: boolean,
  payload: Record<string, unknown>
): void {
  if (!record.etState) return;
  const coord = typeof payload.cell === "string" ? payload.cell : "";
  const val = typeof payload.val === "string" ? payload.val : "";
  const { targetSheet, resolvedSheetIndex, isCurrentActiveSheet } = resolveTargetEtSheetForCellSet(record.etState, payload);
  if (!coord || !targetSheet) return;
  if (val === "") delete targetSheet.cells[coord];
  else targetSheet.cells[coord] = val;
  delete targetSheet.externalFormulaCache?.[coord];
  const parsedCoord = parseCellCoordString(coord);
  patchTabHistoryForRemoteEtCell(
    tabId,
    resolvedSheetIndex,
    parsedCoord?.row ?? 1,
    parsedCoord?.col ?? 0,
    val,
    coord,
    targetSheet.sheetName
  );
  if (!isActive || !isCurrentActiveSheet) return;
  const editingInfo = getActiveEtEditingCellInfo(record);
  if (!editingInfo) {
    hooks.rerenderShell();
    return;
  }
  if (editingInfo.coord !== coord) {
    refreshNonEditingEtDomCells(targetSheet, editingInfo.coord, record.etState);
  }
}

function applyRemoteWppSlidesDelta(
  hooks: MainShellEditorHooks,
  tabId: string,
  record: PerTabDocumentRecord,
  isActive: boolean,
  payload: Record<string, unknown>
): void {
  const nextSlides = payload.slides as NonNullable<PerTabDocumentRecord["wppSlides"]>;
  const nextMasterJson =
    payload.masterConfig && typeof payload.masterConfig === "object"
      ? JSON.stringify(payload.masterConfig as WppSlideMasterConfig)
      : undefined;
  patchTabHistoryForRemoteWppSlides(tabId, record.wppSlides, nextSlides, nextMasterJson);
  record.wppSlides = nextSlides;
  record.activeSlideIndex = Math.max(0, Math.min(record.activeSlideIndex ?? 0, Math.max(0, nextSlides.length - 1)));
  if (nextMasterJson) {
    record.wppMasterJson = nextMasterJson;
    if (isActive) setWppSlideMasterConfig(payload.masterConfig as WppSlideMasterConfig);
  }
  if (isActive) hooks.rerenderShell();
}

function applyDeltaByComponent(
  hooks: MainShellEditorHooks,
  tabId: string,
  kind: WoComponentKind,
  record: PerTabDocumentRecord,
  isActive: boolean,
  opKind: string,
  payload: Record<string, unknown>
): void {
  if (kind === "writer" && opKind === "writer.html" && typeof payload.html === "string") {
    const prevHtml = record.writerHtml ?? "";
    const safeHtml = sanitizeCollabHtml(payload.html);
    patchTabHistoryForRemoteWriterHtml(tabId, prevHtml, safeHtml);
    record.writerHtml = safeHtml;
    applyRemoteWriterSetupDelta(record, isActive, payload.writerSetup);
    if (!isActive) return;
    if (isWriterImeComposing()) {
      pendingDeferredWriterHtml = safeHtml;
      ensureWriterImeDeferredFlushBound();
      return;
    }
    pendingDeferredWriterHtml = null;
    applyParagraphDiffToWriterPage(safeHtml);
    return;
  }
  if (kind === "et" && opKind === "et.sheets" && Array.isArray(payload.sheets) && record.etState) {
    type SheetArr = NonNullable<PerTabDocumentRecord["etState"]>["sheets"];
    const incomingNames =
      payload.definedNames && typeof payload.definedNames === "object" && !Array.isArray(payload.definedNames)
        ? (payload.definedNames as Record<string, string>)
        : undefined;
    applyRemoteEtSheetsWithEditorGuard(hooks, tabId, record, isActive, payload.sheets as SheetArr, incomingNames);
    return;
  }
  if (kind === "et" && opKind === "cell.set" && record.etState) {
    applyRemoteEtCellSetDelta(hooks, tabId, record, isActive, payload);
    return;
  }
  if (kind === "wpp" && opKind === "wpp.slides" && Array.isArray(payload.slides)) {
    applyRemoteWppSlidesDelta(hooks, tabId, record, isActive, payload);
    return;
  }
  if (kind === "pdf" && opKind === "pdf.strokes" && Array.isArray(payload.strokesByPage)) {
    applyRemotePdfStrokesDelta(hooks, tabId, record, isActive, payload.strokesByPage);
  }
}

function sanitizeStrokePlainText(rawText: string): string {
  const withoutControls = rawText.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]+/g, "");
  if (!withoutControls.includes("<")) return withoutControls;
  const safeFrag = sanitizeUntrustedRichHtml(withoutControls);
  if (typeof DOMParser !== "undefined") {
    const parsedDoc = new DOMParser().parseFromString(safeFrag, "text/html");
    return parsedDoc.body.textContent ?? "";
  }
  return safeFrag.replace(/<[^>]*>/g, "");
}

function sanitizeStrokeHyperlinkUrl(rawUrl: string): string | undefined {
  const compactUrl = rawUrl.replace(/[\u0000-\u0020]+/g, "");
  if (/^(?:https?:\/\/|mailto:)/i.test(compactUrl)) {
    return compactUrl;
  }
  return undefined;
}

function sanitizeStrokeImageDataUrl(rawUrl: string): string | undefined {
  const compactUrl = rawUrl.replace(/[\u0000-\u0020]+/g, "");
  if (/^(?:https?:\/\/|data:image\/(?:png|jpeg|gif|webp);base64,[a-z0-9+/=%-]+$)/i.test(compactUrl)) {
    return compactUrl;
  }
  return undefined;
}

function sanitizeSingleRemotePdfStroke(rawStroke: unknown): PdfStrokeRecord | null {
  if (!rawStroke || typeof rawStroke !== "object" || Array.isArray(rawStroke)) return null;
  const cloned: Record<string, unknown> = { ...(rawStroke as Record<string, unknown>) };
  for (const textKey of ["freeText", "labelText", "mediaPosterText", "author"]) {
    if (typeof cloned[textKey] === "string") {
      cloned[textKey] = sanitizeStrokePlainText(cloned[textKey] as string);
    }
  }
  if ("linkUrl" in cloned) {
    const safeLink = typeof cloned.linkUrl === "string" ? sanitizeStrokeHyperlinkUrl(cloned.linkUrl) : undefined;
    if (safeLink) cloned.linkUrl = safeLink;
    else delete cloned.linkUrl;
  }
  if ("imageDataUrl" in cloned) {
    const safeImg = typeof cloned.imageDataUrl === "string" ? sanitizeStrokeImageDataUrl(cloned.imageDataUrl) : undefined;
    if (safeImg) cloned.imageDataUrl = safeImg;
    else delete cloned.imageDataUrl;
  }
  return cloned as unknown as PdfStrokeRecord;
}

function applyRemotePdfStrokesDelta(
  hooks: MainShellEditorHooks,
  tabId: string,
  record: PerTabDocumentRecord,
  isActive: boolean,
  rawStrokesByPage: readonly unknown[]
): void {
  const baseSnap = isActive ? capturePdfTabSnapshot(record.pdfState?.blobUrl) : record.pdfState;
  if (!baseSnap?.pagesJson) return;
  try {
    const pages = JSON.parse(baseSnap.pagesJson) as PdfPageModel[];
    const prevStrokes = pages.map((pg) => pg.strokes ?? []);
    pages.forEach((pg, idx) => {
      const nextStrokes = rawStrokesByPage[idx];
      if (Array.isArray(nextStrokes)) {
        pg.strokes = nextStrokes
          .map((strokeItem) => sanitizeSingleRemotePdfStroke(strokeItem))
          .filter((strokeItem): strokeItem is PdfStrokeRecord => strokeItem !== null);
      }
    });
    patchTabHistoryForRemotePdfStrokes(tabId, prevStrokes, pages.map((pg) => pg.strokes ?? []));
    record.pdfState = { ...baseSnap, pagesJson: JSON.stringify(pages) };
    if (isActive) {
      restorePdfTabSnapshot(record.pdfState);
      hooks.rerenderShell();
    }
  } catch (applyErr: unknown) {
    if (applyErr instanceof Error && applyErr.message.length < 0) return;
  }
}

export function uint8ArrayToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function sanitizeCollabHtml(rawHtml: string): string {
  return sanitizeUntrustedRichHtml(rawHtml);
}

function escapeHtml(raw: string): string {
  return raw.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
