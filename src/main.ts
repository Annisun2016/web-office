import { isEnglishLocale, onLocaleChange, t } from "./i18n";
import type {
  ComponentRibbonShell,
  DocumentTabItem,
  UiRibbonControl,
  ShellBundle,
  WoComponentKind
} from "./types/woBundle";
import { renderShellHeader, toggleTouchUiMode } from "./components/ShellHeader";
import { installDocSpaceManagementViews } from "./docspace/adminSettingsAndDevTools";
import {
  bindDocSpaceHostEditorBridge,
  broadcastActiveDocSpaceEtCellSet,
  broadcastActiveDocSpaceLocalEdit,
  checkActiveEditorCommandAllowed,
  closeActiveDocSpaceEditorSession,
  getActiveDocSpaceEditorPermissions,
  getActiveDocSpaceOriginalPdfBytes,
  getActiveEditorGranularRole,
  getActiveEditorWatermarkText,
  hasActiveDocSpaceEditorSession,
  isActiveEditorReadOnly,
  isDocSpaceManagedTab,
  mountActiveDocSpaceHeaderSlot,
  reassertActiveEditorReadOnlyDomLock,
  setWriterReviewForceMutateHook,
  triggerActiveDocSpaceSave,
  triggerActiveDocSpaceSaveCopy
} from "./docspace/editorMainWiring";
import {
  canActiveEditorPrint,
  purgeResidualWriterOverlayDom
} from "./docspace/editorWatermarkAndGuards";
import { sanitizeUntrustedRichHtml } from "./engines/HtmlSanitizer";
import { notifyRequestError } from "./docspace/floatingProgress";
import { triggerSafeBlobDownload } from "./docspace/safeBlobDownload";
import { hasMountedDocSpaceWorkspace, openDocSpaceWorkspace } from "./docspace/workspaceApp";
import { installSdkChildFrameReceiver } from "./sdk/childFrameReceiver";
import { renderRibbon, toggleRibbonCollapsed } from "./components/Ribbon";
import {
  recordRecentDocumentEntry,
  showCommandExecutionToast,
  showNativeDialogModal
} from "./components/RibbonPopupMenu";
import { syncRibbonTypographyState } from "./components/WoEditableComboBox";
import {
  applyWriterFormatPainterIfActive,
  clearFormatPainterState,
  closeWriterFloatingOverlays,
  isWriterFormatPainterActive
} from "./components/WriterFloatingOverlays";
import { exportWriterDocToDocxBytes, importDocxBytesToWriterDoc } from "./engines/DocxCodec";
import {
  exportEtSheetsToXlsxBytes,
  importXlsxWorkbookFromBytes
} from "./engines/XlsxCodec";
import {
  isSheetRangeLockedByProtection,
  stripMergesOverlappingRect
} from "./engines/EtWorksheetActions";
import { findIntersectingMergeAnchors } from "./engines/EtMergeAndFillExtras";
import { exportWppSlidesToPptxBytes, importPptxBytesToWppSlides } from "./engines/PptxCodec";
import {
  parseLegacyDocBytes,
  parseLegacyPptBytes,
  parseLegacyXlsBiff8Bytes
} from "./engines/LegacyOfficeBinaryCodecs";
import {
  computePdfByteRangeSha256Hex,
  extractPdfDigitalSignatures,
  parsePdfEncryptDict,
  validatePdfACompliance
} from "./engines/PdfFrontierSecurityColorOcrEngine";
import {
  buildLegacyDocFromHtmlLazy,
  buildLegacyPptFromSlidesLazy,
  buildLegacyXlsFromCellsLazy,
  decryptPdfBytesByPasswordLazy,
  inspectZipVbaAndActiveXAssetsLazy
} from "./engines/OfficeBinaryImportExportBridge";
import { ensureHybridMediaPrintStylesInjected } from "./engines/TouchGestureAndPrintStyleEngine";
import {
  applyEditorAppearanceTheme,
  bindGlobalFileDragDropOpener,
  bindGlobalRuntimeErrorBoundary,
  bindOnlineOfflineStatusNotice,
  loadSavedEditorAppearanceTheme,
  openOfficeShortcutsCheatsheetModal
} from "./components/OfficeUxPolishKit";
import {
  clearTabHistory,
  getTabHistoryCounts,
  loadWorkspaceFromIndexedDb,
  performTabRedo,
  performTabUndo,
  pushTabUndoSnapshot,
  saveWorkspaceToIndexedDb,
  type PerTabDocumentRecord
} from "./engines/DocumentPersistence";
import {
  applyCommandToWriterPage,
  applyImportedDocxSetup,
  captureActiveWriterTabSetup,
  captureWriterUiExtraState,
  computeWriterDocumentSummary,
  convertDocxEmbeddingsMapToEntries,
  exportActiveWriterToVectorPdf,
  getWriterDocxExportOptions,
  getWriterViewMode,
  isWriterEyeCareEnabled,
  openWriterPrintPreview,
  openWriterZoomModalFromStatusBar,
  registerRetainedWriterBlobUrlChecker,
  renderWoWriterCanvas,
  resetWriterTabSetupToDefault,
  restoreWriterUiExtraState,
  revokeWriterHtmlBlobUrls,
  setWriterViewMode,
  setWriterZoomPercentDirect,
  toggleWriterEyeCareFromStatusBar,
  toggleWriterOutlineFromStatusBar,
  unmountActiveWriterCanvas,
  wrapWriterHtmlWithHeadingOutlineSpec,
  type WriterViewMode
} from "./engines/WoWriterCanvas";
import { exitWriterBookReadingMode } from "./engines/WriterBookReadingModeEngine";
import { getWriterZoomSnapshot, subscribeWriterZoomChange } from "./engines/WriterZoomDialog";
import { openWriterFindBarAndFocus } from "./engines/WriterFindReplaceEngine";
import { registerWriterDocumentHostBridge } from "./engines/WriterDocumentHost";
import { handleWriterExtendedShortcut } from "./engines/WriterShortcuts";
import { openEtFindBarAndFocus } from "./engines/EtFindReplaceBar";
import { insertHtmlAtActiveCaret, inspectActiveTypography, peekWriterRange } from "./engines/WriterSelectionEngine";
import { stampPdf14BytesWithDiagonalWatermark } from "./engines/EtPrintAndVectorPdfEngine";
import { bumpEtCalcEpoch } from "./engines/EtIterativeAndLambdaEngine";
import {
  applyCommandToEtSpreadsheet,
  computeActiveEtContextualTabs,
  computeWorksheetSummaryText,
  createInitialEtState,
  decodeCsvBytesSmartCharset,
  disposeEtSpreadsheetListeners,
  evaluateCellDisplayValue,
  exportActiveWorksheetToCsv,
  exportEtStateToVectorPdfBytes,
  getActiveWorksheet,
  getEtZoomPercent,
  importCsvIntoWorksheet,
  listSelectedCoords,
  openEtPrintPreviewModal,
  openEtZoomDialog,
  renderEtSpreadsheetCanvas,
  setEtZoomPercent,
  setFocusedEtFloatingObjectKind,
  syncEtCellTypographyToRibbon,
  syncEtSelectionInPlace,
  type EtSpreadsheetState
} from "./engines/EtSpreadsheetCanvas";
import {
  isEtNavPaneOpen,
  resolveEtQuickAccessToolbarItems,
  toggleEtNavPaneOpen
} from "./engines/EtQatAndNavigationPane";
import {
  computeSelectionAggregateMetrics,
  formatAggregateBadgesText,
  getEtStatusMetricVisibility,
  toggleEtStatusMetricVisibility,
  type EtStatusMetricKey
} from "./engines/EtStatusBarAggregator";
import {
  applyCommandToWppSlides,
  createInitialWppSlides,
  enterWppLayerTextEditing,
  exportWppSlidesToVectorPdfBytes,
  getSelectedWppLayerIds,
  getWppSlideMasterConfig,
  getWppViewMode,
  getWppZoomPercent,
  disposeWppPresentationListeners,
  launchSlideShowPresenterOverlay,
  openWppFindBarAndFocus,
  renderWppPresentationCanvas,
  restoreWppTabUiState,
  selectWppStageLayers,
  setWppSlideMasterConfig,
  setWppViewMode,
  setWppZoomPercent,
  syncWppTypographyToRibbon,
  type WppSlideData
} from "./engines/WppPresentationCanvas";
import {
  disposeWppCountdownWidget,
  resetWppDeepRuntimeState
} from "./engines/WppDeepCommandsEngine";
import {
  addPdfFreeTextAnnotation,
  applyCommandToPdfZoom,
  capturePdfTabSnapshot,
  clearPdfDocumentStore,
  disposePdfReaderCanvasListeners,
  exportActivePdfPagesToEtRows,
  exportAnnotatedPdfBytes,
  getPdfWatermarkText,
  openPdfFindBarAndFocus,
  exportActivePdfPagesToWppSlides,
  exportActivePdfPagesToWriterHtml,
  getPdfPageStatusSnapshot,
  loadExtractedPdfPagesIntoStore,
  renderPdfReaderCanvas,
  resetPdfContextEngineRuntime,
  restorePdfTabSnapshot,
  runWithSuppressedPdfBeforeMutate,
  setPdfConvertFormatHandler,
  syncPdfInlineRibbonControls
} from "./engines/PdfReaderCanvas";
import {
  isEmbeddedAiAllowedInCurrentSession,
  isEmbeddedAiCommandId,
  isMutatingEmbeddedAiCommandId
} from "./ai/ModelBackedControls";
import { extractRealPdfPagesFromBinary } from "./engines/WoContentRecognizeAndPdfStream";
import { closeEtFormulaPopupsAndSession } from "./engines/EtFormulaAutoCompleteAndTip";
import { buildCellCoordString } from "./engines/EtFormulaEvaluator";
import {
  appendRecordedCellEditToJsa,
  appendRecordedCommandToJsa,
  canExecuteOrRecordMacroInActiveSession,
  clampMacroTableDimensions,
  isMacroRecorderActive,
  preloadMacroDrawerScript,
  renderMacroDrawer,
  toggleMacroRecording,
  type MacroCommandScope,
  type MacroExecutionHost
} from "./engines/MacroDrawer";

const BUNDLE_ENDPOINT = "/shell_bundle.json";
const DEFAULT_PDF_ZOOM = 100;
const AUTOSAVE_DEBOUNCE_MS = 450;
const CLOUD_AUTOSAVE_DEBOUNCE_MS = 4000;

let autosaveTimerId = 0;
let isGlobalShortcutsBound = false;
let isAiInsertListenerBound = false;
let activeCollabSlotObserver: MutationObserver | null = null;
let activeRuntimeStateForBlobCheck: AppRuntimeState | null = null;

export function getActiveCollabSlotObserverForTest(): MutationObserver | null {
  return activeCollabSlotObserver;
}

interface StashedLocalWorkspace {
  docTabs: DocumentTabItem[];
  activeDocTabId: string;
  recordsByTabId: Record<string, PerTabDocumentRecord>;
}

let stashedLocalWorkspace: StashedLocalWorkspace | null = null;
let isDocSpaceCloudTabIsolated = false;

export interface AppRuntimeState {
  bundle: ShellBundle;
  docTabs: DocumentTabItem[];
  activeDocTabId: string;
  activeRibbonTabByKind: Record<string, string>;
  contextualTabsByKind: Record<string, string[]>;
  recordsByTabId: Record<string, PerTabDocumentRecord>;
  pdfBlobUrl?: string;
  isMacroDrawerOpen: boolean;
  macroScript: string;
  macroOutput: string;
  lastCommandStatus: string;
}

function isBlobUrlReferencedByOpenWriterTabs(
  state: AppRuntimeState | null,
  targetUrl: string,
  excludedTabIds?: ReadonlySet<string>
): boolean {
  if (!state || !targetUrl) return false;
  for (const tabItem of state.docTabs) {
    if (excludedTabIds?.has(tabItem.tabId)) continue;
    const html = state.recordsByTabId[tabItem.tabId]?.writerHtml ?? "";
    if (html.includes(targetUrl)) return true;
  }
  if (stashedLocalWorkspace) {
    for (const tabItem of stashedLocalWorkspace.docTabs) {
      if (excludedTabIds?.has(tabItem.tabId)) continue;
      const html = stashedLocalWorkspace.recordsByTabId[tabItem.tabId]?.writerHtml ?? "";
      if (html.includes(targetUrl)) return true;
    }
  }
  return false;
}

registerRetainedWriterBlobUrlChecker((blobUrl) =>
  isBlobUrlReferencedByOpenWriterTabs(activeRuntimeStateForBlobCheck, blobUrl)
);

function createDefaultDocTabs(): DocumentTabItem[] {
  return [
    { tabId: "doc-wo-1", title: t("shell.tabs.defaultWriter"), kind: "writer", isModified: false },
    { tabId: "doc-et-1", title: t("shell.tabs.defaultEt"), kind: "et", isModified: false },
    { tabId: "doc-wpp-1", title: t("shell.tabs.defaultWpp"), kind: "wpp", isModified: false },
    { tabId: "doc-pdf-1", title: t("shell.tabs.defaultPdf"), kind: "pdf", isModified: false }
  ];
}

function createDefaultRecordsMap(): Record<string, PerTabDocumentRecord> {
  return {
    "doc-wo-1": { tabId: "doc-wo-1", writerHtml: "" },
    "doc-et-1": { tabId: "doc-et-1", etState: createInitialEtState() },
    "doc-wpp-1": {
      tabId: "doc-wpp-1",
      wppSlides: createInitialWppSlides(),
      activeSlideIndex: 0
    },
    "doc-pdf-1": { tabId: "doc-pdf-1", pdfZoom: DEFAULT_PDF_ZOOM }
  };
}

function getActiveDocTabItem(state: AppRuntimeState): DocumentTabItem {
  return state.docTabs.find((item) => item.tabId === state.activeDocTabId) ?? state.docTabs[0];
}

function getActiveComponentKind(state: AppRuntimeState): WoComponentKind {
  return getActiveDocTabItem(state).kind;
}

function ensureTabRecord(state: AppRuntimeState, tabId: string, kind: WoComponentKind): PerTabDocumentRecord {
  const existing = state.recordsByTabId[tabId];
  if (existing) return existing;
  const fresh: PerTabDocumentRecord = {
    tabId,
    writerHtml: kind === "writer" ? "" : undefined,
    etState: kind === "et" ? createInitialEtState() : undefined,
    wppSlides: kind === "wpp" ? createInitialWppSlides() : undefined,
    activeSlideIndex: 0,
    pdfZoom: DEFAULT_PDF_ZOOM
  };
  state.recordsByTabId[tabId] = fresh;
  return fresh;
}

function getActiveTabRecord(state: AppRuntimeState): PerTabDocumentRecord {
  const activeTab = getActiveDocTabItem(state);
  return ensureTabRecord(state, activeTab.tabId, activeTab.kind);
}

export function syncDomWriterHtmlIntoRecord(state: AppRuntimeState): void {
  const kind = getActiveComponentKind(state);
  const rec = getActiveTabRecord(state);
  if (kind === "writer") {
    const pageEl = document.getElementById("wo-writer-active-page");
    if (pageEl) rec.writerHtml = pageEl.innerHTML;
    rec.writerSetup = captureActiveWriterTabSetup();
    rec.writerUiExtra = captureWriterUiExtraState();
  } else if (kind === "et" && typeof document !== "undefined") {
    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event("wo:flush-active-cell-edit"));
    }
    document.querySelector<HTMLElement>(".et-inline-cell-editor")?.blur();
    if (document.activeElement instanceof HTMLElement && document.activeElement.classList.contains("et-formula-input")) {
      document.activeElement.blur();
    }
  } else if (kind === "wpp") {
    rec.wppViewMode = getWppViewMode();
    rec.wppZoomPercent = getWppZoomPercent();
    rec.wppMasterJson = JSON.stringify(getWppSlideMasterConfig());
  } else if (kind === "pdf") {
    rec.pdfState = capturePdfTabSnapshot(rec.pdfState?.blobUrl);
  }
}

function restoreActiveTabRuntimeState(state: AppRuntimeState): void {
  const nextTab = getActiveDocTabItem(state);
  const rec = ensureTabRecord(state, nextTab.tabId, nextTab.kind);
  if (nextTab.kind === "writer") {
    if (rec.writerSetup) applyImportedDocxSetup(rec.writerSetup);
    else resetWriterTabSetupToDefault();
    if (!rec.writerSetup || rec.writerUiExtra !== undefined) {
      restoreWriterUiExtraState(rec.writerUiExtra);
    }
  } else if (nextTab.kind === "wpp") {
    restoreWppTabUiState(rec.wppViewMode, rec.wppZoomPercent, rec.wppMasterJson);
  } else if (nextTab.kind === "pdf") {
    restorePdfTabSnapshot(rec.pdfState, rec.rawPdfBytes);
  }
}

function isDocSpaceSessionReadOnly(): boolean {
  return hasActiveDocSpaceEditorSession() && isActiveEditorReadOnly();
}

function blockIfDocSpaceReadOnly(): boolean {
  if (!isDocSpaceSessionReadOnly()) return false;
  showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
  return true;
}

function checkDocSpaceExportAllowed(actionKind: "download" | "print" = "download"): boolean {
  if (!hasActiveDocSpaceEditorSession()) return true;
  const perms = getActiveDocSpaceEditorPermissions();
  const allowed = actionKind === "print" ? Boolean(perms?.download && perms?.print) : Boolean(perms?.download);
  if (!allowed) {
    showCommandExecutionToast(t("docspace.editor.copyBlockedToast"));
    return false;
  }
  return true;
}

function notifyDocSpaceSaveFailure(state: AppRuntimeState, err: unknown): void {
  notifyRequestError(err);
  const msg = err instanceof Error ? err.message : String(err);
  state.lastCommandStatus = msg;
  updateLiveStatusBarDom(state);
}

function revokeLocalBlobUrlSafe(blobUrl?: string): void {
  if (!blobUrl || !blobUrl.startsWith("blob:")) return;
  if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
    URL.revokeObjectURL(blobUrl);
  }
}

function isPdfBlobUrlReferencedByOtherTabs(
  state: AppRuntimeState,
  targetUrl: string,
  excludedTabIds: ReadonlySet<string>
): boolean {
  for (const tabItem of state.docTabs) {
    if (excludedTabIds.has(tabItem.tabId)) continue;
    if (state.recordsByTabId[tabItem.tabId]?.pdfState?.blobUrl === targetUrl) return true;
  }
  if (stashedLocalWorkspace) {
    for (const tabItem of stashedLocalWorkspace.docTabs) {
      if (excludedTabIds.has(tabItem.tabId)) continue;
      if (stashedLocalWorkspace.recordsByTabId[tabItem.tabId]?.pdfState?.blobUrl === targetUrl) return true;
    }
  }
  return false;
}

function revokeTabPdfBlobUrlIfOwned(state: AppRuntimeState, tabId: string, extraExcluded?: ReadonlySet<string>): void {
  const rec = state.recordsByTabId[tabId];
  const recUrl = rec?.pdfState?.blobUrl;
  if (!recUrl) return;
  const excludedSet = new Set<string>(extraExcluded ? [...extraExcluded, tabId] : [tabId]);
  if (!isPdfBlobUrlReferencedByOtherTabs(state, recUrl, excludedSet)) {
    revokeLocalBlobUrlSafe(recUrl);
  }
  if (rec?.pdfState) rec.pdfState.blobUrl = undefined;
  if (state.pdfBlobUrl === recUrl) state.pdfBlobUrl = undefined;
}

function revokeTabWriterBlobUrlsIfOwned(state: AppRuntimeState, tabId: string, extraExcluded?: ReadonlySet<string>): void {
  const rec = state.recordsByTabId[tabId];
  const writerHtml = rec?.writerHtml;
  if (!writerHtml) return;
  const excludedSet = new Set<string>(extraExcluded ? [...extraExcluded, tabId] : [tabId]);
  revokeWriterHtmlBlobUrls(writerHtml, (blobUrl) =>
    isBlobUrlReferencedByOpenWriterTabs(state, blobUrl, excludedSet)
  );
}

export function cleanupLeavingComponentResources(leavingKind?: WoComponentKind): void {
  closeWriterFloatingOverlays();
  purgeResidualWriterOverlayDom();
  if (leavingKind === "writer") {
    unsubscribeStatusZoom?.();
    unsubscribeStatusZoom = null;
    unmountActiveWriterCanvas({ preserveBlobUrls: true });
    exitWriterBookReadingMode();
  } else if (leavingKind === "et") {
    closeEtFormulaPopupsAndSession(true);
    disposeEtSpreadsheetListeners();
    setFocusedEtFloatingObjectKind(null);
  } else if (leavingKind === "pdf") {
    disposePdfReaderCanvasListeners();
    resetPdfContextEngineRuntime();
    clearPdfDocumentStore();
  } else if (leavingKind === "wpp") {
    disposeWppCountdownWidget();
    disposeWppPresentationListeners();
  }
}

const TRANSIENT_SHELL_OVERLAY_SELECTORS = [
  ".wo-popup-menu",
  ".wo-mini-toolbar",
  "#wo-official-ui-context-menu",
  "#wo-official-ui-float-bar",
  "#wo-horz-ruler-guideline",
  "#wo-table-resize-guide-col",
  "#wo-table-resize-guide-row",
  "#wo-doc-object-frame",
  ".wo-ruler-guide-line",
  ".wo-vert-ruler-guide",
  ".wo-table-resize-guide",
  "#wo-shell-tab-popup",
  ".ds-context-menu",
  "#wo-save-as-modal",
  "#wo-template-picker-modal",
  "#wo-dirty-close-modal",
  ".wo-modal-backdrop",
  ".ui-modal-backdrop",
  "#wo-ai-proofread-panel",
  "#wo-pdf-hyperlink-modal",
  "#wo-pdf-measure-panel",
  "#wo-pdf-slideshow-overlay",
  "#wo-pdf-freetext-modal",
  "#wo-pdf-signature-modal",
  "#wo-pdf-page-range-modal",
  "#wo-pdf-watermark-modal",
  "#wo-wpp-presenter-overlay",
  "#wo-wpp-countdown-widget"
].join(", ");

export function cleanupTransientEditorOverlaysAndState(state: AppRuntimeState): void {
  activeCollabSlotObserver?.disconnect();
  activeCollabSlotObserver = null;
  closeWriterFloatingOverlays();
  purgeResidualWriterOverlayDom();
  closeEtFormulaPopupsAndSession(true);
  setFocusedEtFloatingObjectKind(null);
  unmountActiveWriterCanvas({ preserveBlobUrls: true });
  exitWriterBookReadingMode();
  disposePdfReaderCanvasListeners();
  resetPdfContextEngineRuntime();
  clearPdfDocumentStore();
  disposeWppCountdownWidget();
  resetWppDeepRuntimeState();
  disposeWppPresentationListeners();
  if (!hasActiveDocSpaceEditorSession() && state.pdfBlobUrl) {
    revokeLocalBlobUrlSafe(state.pdfBlobUrl);
  }
  state.pdfBlobUrl = undefined;
  state.isMacroDrawerOpen = false;
  if (typeof document === "undefined") return;
  document.querySelectorAll(TRANSIENT_SHELL_OVERLAY_SELECTORS).forEach((overlayEl) => overlayEl.remove());
}

export function clearPendingWorkspaceAutosave(): void {
  if (autosaveTimerId && typeof window !== "undefined") {
    window.clearTimeout(autosaveTimerId);
  }
  autosaveTimerId = 0;
}

function scheduleWorkspaceAutosave(state: AppRuntimeState): void {
  clearPendingWorkspaceAutosave();
  const debounceDelayMs = hasActiveDocSpaceEditorSession() ? CLOUD_AUTOSAVE_DEBOUNCE_MS : AUTOSAVE_DEBOUNCE_MS;
  autosaveTimerId = window.setTimeout(() => {
    autosaveTimerId = 0;
    syncDomWriterHtmlIntoRecord(state);
    if (hasActiveDocSpaceEditorSession()) {
      if (isActiveEditorReadOnly() || !getActiveDocTabItem(state).isModified) return;
      void triggerActiveDocSpaceSave(true)
        .then(() => {
          getActiveDocTabItem(state).isModified = false;
          state.lastCommandStatus = t("docspace.editor.savedToCloudToast");
          updateLiveStatusBarDom(state);
        })
        .catch((err: unknown) => {
          notifyDocSpaceSaveFailure(state, err);
        });
      return;
    }
    if (isDocSpaceCloudTabIsolated) return;
    saveWorkspaceToIndexedDb({
      savedAtIso: new Date().toISOString(),
      activeDocTabId: state.activeDocTabId,
      docTabs: state.docTabs,
      recordsByTabId: state.recordsByTabId
    }).catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      state.lastCommandStatus = t("shell.status.autosaveWarn", { msg });
    });
  }, debounceDelayMs);
}

function markActiveTabModified(state: AppRuntimeState): void {
  if (isDocSpaceSessionReadOnly()) return;
  const activeTab = getActiveDocTabItem(state);
  activeTab.isModified = true;
  if (hasActiveDocSpaceEditorSession()) {
    broadcastActiveDocSpaceLocalEdit();
  }
  scheduleWorkspaceAutosave(state);
}

function getRibbonShellForKind(
  bundle: ShellBundle,
  kind: WoComponentKind
): ComponentRibbonShell {
  if (kind === "et") return bundle.components.et;
  if (kind === "wpp") return bundle.components.wpp;
  if (kind === "pdf") return bundle.components.pdf;
  return bundle.components.writer;
}

function downloadBinaryAsFile(bytes: Uint8Array | string, mimeType: string, fileName: string): void {
  const part = typeof bytes === "string" ? bytes : new Uint8Array(bytes);
  const blob = new Blob([part], { type: mimeType });
  triggerSafeBlobDownload(blob, fileName);
}

function triggerActiveTabUndo(state: AppRuntimeState): void {
  syncDomWriterHtmlIntoRecord(state);
  const restored = performTabUndo(state.activeDocTabId, getActiveTabRecord(state));
  if (!restored) {
    showCommandExecutionToast(t("shell.status.noMoreUndo"));
    return;
  }
  state.recordsByTabId[state.activeDocTabId] = restored;
  restoreActiveTabRuntimeState(state);
  state.lastCommandStatus = t("shell.status.undone", { tabId: state.activeDocTabId });
  renderApp(state);
  markActiveTabModified(state);
}

function triggerActiveTabRedo(state: AppRuntimeState): void {
  syncDomWriterHtmlIntoRecord(state);
  const restored = performTabRedo(state.activeDocTabId, getActiveTabRecord(state));
  if (!restored) {
    showCommandExecutionToast(t("shell.status.noMoreRedo"));
    return;
  }
  state.recordsByTabId[state.activeDocTabId] = restored;
  restoreActiveTabRuntimeState(state);
  state.lastCommandStatus = t("shell.status.redone", { tabId: state.activeDocTabId });
  renderApp(state);
  markActiveTabModified(state);
}

export function resolveWriterRecordExportOpts(rec: PerTabDocumentRecord, isActiveWriter: boolean): ReturnType<typeof getWriterDocxExportOptions> {
  if (isActiveWriter) return getWriterDocxExportOptions();
  if (!rec.writerSetup) return {};
  const setup = rec.writerSetup;
  return {
    section: setup.section,
    headerFooter: setup.headerFooter,
    notesSettings: setup.notesSettings,
    watermark: setup.watermark,
    pageBackgroundHex: setup.pageBackgroundHex,
    pageBorders: setup.pageBorders,
    protection: setup.protection,
    customXmlParts: setup.customXmlParts,
    embeddings: convertDocxEmbeddingsMapToEntries(setup.embeddings),
    signatureFiles: setup.signatureFiles
  };
}

function exportActiveOrPrimaryDocx(state: AppRuntimeState, customFileName?: string): void {
  if (!checkDocSpaceExportAllowed("download")) return;
  syncDomWriterHtmlIntoRecord(state);
  const isActiveWriter = getActiveComponentKind(state) === "writer";
  const rec = isActiveWriter ? getActiveTabRecord(state) : ensureTabRecord(state, "doc-wo-1", "writer");
  const activePageEl = isActiveWriter && typeof document !== "undefined" ? document.getElementById("wo-writer-active-page") : null;
  const wrappedHtml = wrapWriterHtmlWithHeadingOutlineSpec(rec.writerHtml || "<p></p>", activePageEl, rec.writerUiExtra?.headingOutlineSpec);
  const docxBytes = exportWriterDocToDocxBytes(wrappedHtml, resolveWriterRecordExportOpts(rec, isActiveWriter));
  const baseTitle = (customFileName || (isActiveWriter ? getActiveDocTabItem(state).title : "document")).replace(/\.[^.]+$/, "");
  const outName = `${baseTitle}.docx`;
  downloadBinaryAsFile(docxBytes, "application/vnd.openxmlformats-officedocument.wordprocessingml.document", outName);
  recordRecentDocumentEntry(outName, "writer");
  if (isActiveWriter && !hasActiveDocSpaceEditorSession()) getActiveDocTabItem(state).isModified = false;
  showCommandExecutionToast(t("shell.importExport.exportedDocx"));
  renderApp(state);
}

function exportPdfTabBytesWithActiveVdrWatermark(
  pdfState: PerTabDocumentRecord["pdfState"],
  rawPdfBase?: Uint8Array
): Uint8Array {
  restorePdfTabSnapshot(pdfState);
  const activeVdrWm = getActiveEditorWatermarkText().trim();
  if (!activeVdrWm) {
    return exportAnnotatedPdfBytes(rawPdfBase);
  }
  const baseSnap = capturePdfTabSnapshot(pdfState?.blobUrl);
  const existingWm = getPdfWatermarkText().trim();
  const effectiveWm = existingWm && existingWm !== activeVdrWm ? `${existingWm} · ${activeVdrWm}` : activeVdrWm;
  restorePdfTabSnapshot({ ...baseSnap, watermarkText: effectiveWm });
  try {
    return exportAnnotatedPdfBytes(rawPdfBase);
  } finally {
    restorePdfTabSnapshot(baseSnap);
  }
}

function finishVectorPdfDownload(pdfBytes: Uint8Array, outName: string): void {
  downloadBinaryAsFile(pdfBytes, "application/pdf", outName);
  recordRecentDocumentEntry(outName, "pdf");
  showCommandExecutionToast(t("shell.importExport.exportedPdf"));
}

async function exportActiveWriterPdf(state: AppRuntimeState, customFileName?: string): Promise<void> {
  if (!checkDocSpaceExportAllowed("download")) return;
  const kind = getActiveComponentKind(state);
  const rec = getActiveTabRecord(state);
  const baseTitle = (customFileName || getActiveDocTabItem(state).title).replace(/\.[^.]+$/, "");
  const outName = `${baseTitle}.pdf`;
  const activeVdrWm = getActiveEditorWatermarkText().trim();
  if (kind === "pdf") {
    const rawPdfBase = hasActiveDocSpaceEditorSession() ? (getActiveDocSpaceOriginalPdfBytes() ?? rec.rawPdfBytes) : rec.rawPdfBytes;
    finishVectorPdfDownload(exportPdfTabBytesWithActiveVdrWatermark(rec.pdfState, rawPdfBase), outName);
    if (!hasActiveDocSpaceEditorSession()) getActiveDocTabItem(state).isModified = false;
    renderApp(state);
    return;
  }
  if (kind === "et") {
    finishVectorPdfDownload(exportEtStateToVectorPdfBytes(rec.etState ?? createInitialEtState()), outName);
    return;
  }
  if (kind === "wpp") {
    const rawWppPdfBytes = exportWppSlidesToVectorPdfBytes(
      rec.wppSlides ?? createInitialWppSlides(),
      getWppSlideMasterConfig().aspectRatio
    );
    const stampedBytes = activeVdrWm ? stampPdf14BytesWithDiagonalWatermark(rawWppPdfBytes, activeVdrWm) : rawWppPdfBytes;
    finishVectorPdfDownload(stampedBytes, outName);
    return;
  }
  const pdfBytes = await exportActiveWriterToVectorPdf();
  if (pdfBytes) finishVectorPdfDownload(pdfBytes, outName);
}

function exportActiveOrPrimaryXlsx(state: AppRuntimeState, customFileName?: string): void {
  if (!checkDocSpaceExportAllowed("download")) return;
  syncDomWriterHtmlIntoRecord(state);
  const isActiveEt = getActiveComponentKind(state) === "et";
  const rec = isActiveEt ? getActiveTabRecord(state) : ensureTabRecord(state, "doc-et-1", "et");
  const etState = rec.etState ?? createInitialEtState();
  const wbProt = (etState as EtSpreadsheetState & { workbookProtection?: unknown }).workbookProtection;
  const xlsxBytes = exportEtSheetsToXlsxBytes(etState.sheets, etState.definedNames, {
    isBookProtected: Boolean(etState.isBookProtected),
    ...(wbProt ? { workbookProtection: wbProt } : {})
  } as Parameters<typeof exportEtSheetsToXlsxBytes>[2]);
  const baseTitle = (customFileName || (isActiveEt ? getActiveDocTabItem(state).title : "workbook")).replace(/\.[^.]+$/, "");
  const outName = `${baseTitle}.xlsx`;
  downloadBinaryAsFile(xlsxBytes, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", outName);
  recordRecentDocumentEntry(outName, "et");
  if (isActiveEt && !hasActiveDocSpaceEditorSession()) getActiveDocTabItem(state).isModified = false;
  showCommandExecutionToast(t("shell.importExport.exportedXlsx"));
  renderApp(state);
}

function exportWppRecordSlidesWithIsolatedMaster(rec: PerTabDocumentRecord, isActiveWpp: boolean): Uint8Array {
  const slides = rec.wppSlides ?? createInitialWppSlides();
  if (isActiveWpp) return exportWppSlidesToPptxBytes(slides);
  const prevMaster = { ...getWppSlideMasterConfig() };
  try {
    const targetMaster = rec.wppMasterJson
      ? (JSON.parse(rec.wppMasterJson) as Parameters<typeof setWppSlideMasterConfig>[0])
      : undefined;
    setWppSlideMasterConfig(targetMaster);
    return exportWppSlidesToPptxBytes(slides);
  } catch (masterParseErr: unknown) {
    if (masterParseErr instanceof Error) setWppSlideMasterConfig(undefined);
    return exportWppSlidesToPptxBytes(slides);
  } finally {
    setWppSlideMasterConfig(prevMaster);
  }
}

function exportActiveOrPrimaryPptx(state: AppRuntimeState, customFileName?: string): void {
  if (!checkDocSpaceExportAllowed("download")) return;
  syncDomWriterHtmlIntoRecord(state);
  const isActiveWpp = getActiveComponentKind(state) === "wpp";
  const rec = isActiveWpp ? getActiveTabRecord(state) : ensureTabRecord(state, "doc-wpp-1", "wpp");
  const pptxBytes = exportWppRecordSlidesWithIsolatedMaster(rec, isActiveWpp);
  const baseTitle = (customFileName || (isActiveWpp ? getActiveDocTabItem(state).title : "presentation")).replace(/\.[^.]+$/, "");
  const outName = `${baseTitle}.pptx`;
  downloadBinaryAsFile(pptxBytes, "application/vnd.openxmlformats-officedocument.presentationml.presentation", outName);
  recordRecentDocumentEntry(outName, "wpp");
  if (isActiveWpp && !hasActiveDocSpaceEditorSession()) getActiveDocTabItem(state).isModified = false;
  showCommandExecutionToast(t("shell.importExport.exportedPptx"));
  renderApp(state);
}

let nextTabAllocationSeq = 0;

export function createAndSwitchToNewTab(
  state: AppRuntimeState,
  kind: WoComponentKind,
  title: string
): PerTabDocumentRecord {
  activeRuntimeStateForBlobCheck = state;
  const prevKind = getActiveComponentKind(state);
  syncDomWriterHtmlIntoRecord(state);
  cleanupLeavingComponentResources(prevKind);
  nextTabAllocationSeq += 1;
  const newTabId = `doc-${kind}-${Date.now()}-${nextTabAllocationSeq}`;
  state.docTabs.push({ tabId: newTabId, title, kind, isModified: false });
  const rec = ensureTabRecord(state, newTabId, kind);
  state.activeDocTabId = newTabId;
  restoreActiveTabRuntimeState(state);
  scheduleWorkspaceAutosave(state);
  return rec;
}

interface BuiltinTemplateSpec {
  id: string;
  labelKey: string;
  kind: WoComponentKind;
  fileName: string;
  apply: (rec: PerTabDocumentRecord) => void;
}

function listBuiltinTemplateSpecs(): readonly BuiltinTemplateSpec[] {
  const isEn = isEnglishLocale();
  return [
    {
      id: "gov", labelKey: "shell.importExport.tplGovDoc", kind: "writer", fileName: "Official_Notice.docx",
      apply: (rec) => {
        rec.writerHtml = isEn
          ? `<h1 style="text-align:center;color:#dc2626;border-bottom:2px solid #dc2626;padding-bottom:8px;">Official Notice on Digital Collaboration</h1><p style="text-align:center;">Ref No.: OFF-2026-01</p><p>To All Departments:</p><p style="text-indent:2em;">Please implement the annual office workflow standards with immediate effect.</p>`
          : `<h1 style="text-align:center;color:#dc2626;border-bottom:2px solid #dc2626;padding-bottom:8px;">关于推进数字化办公协同的通知</h1><p style="text-align:center;">发文字号：办发〔2026〕1号</p><p>各部门、各直属单位：</p><p style="text-indent:2em;">现就本年度办公标准规范印发给你们，请认真贯彻执行。</p>`;
      }
    },
    {
      id: "report", labelKey: "shell.importExport.tplBizReport", kind: "writer", fileName: "Feasibility_Report.docx",
      apply: (rec) => {
        rec.writerHtml = isEn
          ? `<h1>Project Feasibility Report</h1><h2>1. Background & Objectives</h2><p>Establish measurable milestone targets around core business needs.</p><h2>2. Resource & ROI Forecast</h2><p>Estimated payback period: 6 months.</p>`
          : `<h1>项目可行性分析报告</h1><h2>一、立项背景与核心目标</h2><p>围绕核心业务痛点建立可量化的里程碑目标。</p><h2>二、资源投入与收益测算</h2><p>预计投资回报周期 6 个月。</p>`;
      }
    },
    {
      id: "budget", labelKey: "shell.importExport.tplFinSheet", kind: "et", fileName: "Monthly_Budget.xlsx",
      apply: (rec) => {
        rec.etState = createInitialEtState();
        rec.etState.sheets[0].cells = isEn
          ? { A1: "Category", B1: "Budget", C1: "Actual", D1: "Variance", A2: "R&D", B2: "50000", C2: "48200", D2: "=B2-C2", A3: "Marketing", B3: "30000", C3: "29100", D3: "=B3-C3", A4: "Total", B4: "=SUM(B2:B3)", C4: "=SUM(C2:C3)", D4: "=SUM(D2:D3)" }
          : { A1: "科目", B1: "预算", C1: "实际", D1: "差额", A2: "研发投入", B2: "50000", C2: "48200", D2: "=B2-C2", A3: "市场推广", B3: "30000", C3: "29100", D3: "=B3-C3", A4: "合计", B4: "=SUM(B2:B3)", C4: "=SUM(C2:C3)", D4: "=SUM(D2:D3)" };
      }
    },
    {
      id: "pitch", labelKey: "shell.importExport.tplPitchDeck", kind: "wpp", fileName: "Annual_Review.pptx",
      apply: (rec) => { rec.wppSlides = createInitialWppSlides(); rec.activeSlideIndex = 0; }
    }
  ];
}

function openNewFromTemplateModal(state: AppRuntimeState): void {
  if (typeof document === "undefined") return;
  document.getElementById("wo-template-picker-modal")?.remove();
  const backdrop = Object.assign(document.createElement("div"), { id: "wo-template-picker-modal", className: "wo-modal-backdrop" });
  const box = Object.assign(document.createElement("div"), { className: "wo-modal-dialog" });
  box.style.cssText = "width:420px;padding:18px;display:flex;flex-direction:column;gap:10px;";
  const title = Object.assign(document.createElement("h4"), { textContent: t("shell.importExport.templateTitle") });
  title.style.margin = "0";
  box.appendChild(title);
  for (const tpl of listBuiltinTemplateSpecs()) {
    const btn = Object.assign(document.createElement("button"), { type: "button", className: "wo-popup-item", textContent: t(tpl.labelKey) });
    btn.dataset.templateId = tpl.id;
    btn.style.cssText = "border:1px solid #e2e8f0;border-radius:6px;padding:8px 12px;text-align:left;";
    btn.addEventListener("click", () => {
      backdrop.remove();
      const rec = createAndSwitchToNewTab(state, tpl.kind, tpl.fileName);
      tpl.apply(rec);
      recordRecentDocumentEntry(tpl.fileName, tpl.kind);
      renderApp(state);
    });
    box.appendChild(btn);
  }
  const closeBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("shell.common.cancel") });
  closeBtn.style.alignSelf = "flex-end";
  closeBtn.addEventListener("click", () => backdrop.remove());
  box.appendChild(closeBtn);
  backdrop.appendChild(box);
  document.body.appendChild(backdrop);
}

function exportLegacyBinaryFormat(state: AppRuntimeState, customBase: string, chosenFmt: string): boolean {
  if (chosenFmt === "doc") {
    void buildLegacyDocFromHtmlLazy(getActiveTabRecord(state).writerHtml ?? "").then((bytes) => {
      downloadBinaryAsFile(bytes, "application/msword", `${customBase}.doc`);
      recordRecentDocumentEntry(`${customBase}.doc`, "writer");
      renderApp(state);
    });
    return true;
  }
  if (chosenFmt === "xls") {
    const etState = getActiveTabRecord(state).etState ?? ensureTabRecord(state, "doc-et-1", "et").etState!;
    const activeSheet = etState.sheets[etState.activeSheetIndex] ?? etState.sheets[0];
    void buildLegacyXlsFromCellsLazy(activeSheet?.sheetName ?? "Sheet1", activeSheet?.cells ?? {}).then((bytes) => {
      downloadBinaryAsFile(bytes, "application/vnd.ms-excel", `${customBase}.xls`);
      recordRecentDocumentEntry(`${customBase}.xls`, "et");
      renderApp(state);
    });
    return true;
  }
  if (chosenFmt === "ppt") {
    void buildLegacyPptFromSlidesLazy(getActiveTabRecord(state).wppSlides ?? []).then((bytes) => {
      downloadBinaryAsFile(bytes, "application/vnd.ms-powerpoint", `${customBase}.ppt`);
      recordRecentDocumentEntry(`${customBase}.ppt`, "wpp");
      renderApp(state);
    });
    return true;
  }
  return false;
}

function executeSaveAsByFormat(state: AppRuntimeState, activeTab: DocumentTabItem, customBase: string, chosenFmt: string): void {
  if (!checkDocSpaceExportAllowed("download")) return;
  const isSameNativeFormat =
    (activeTab.kind === "writer" && (chosenFmt === "docx" || chosenFmt === "doc")) ||
    (activeTab.kind === "et" && (chosenFmt === "xlsx" || chosenFmt === "xls")) ||
    (activeTab.kind === "wpp" && (chosenFmt === "pptx" || chosenFmt === "ppt")) ||
    (activeTab.kind === "pdf" && chosenFmt === "pdf");
  if (!hasActiveDocSpaceEditorSession() && isSameNativeFormat) {
    activeTab.title = `${customBase}.${chosenFmt}`;
  }
  if (chosenFmt === "docx") exportActiveOrPrimaryDocx(state, customBase);
  else if (chosenFmt === "xlsx") exportActiveOrPrimaryXlsx(state, customBase);
  else if (chosenFmt === "pptx") exportActiveOrPrimaryPptx(state, customBase);
  else if (exportLegacyBinaryFormat(state, customBase, chosenFmt)) return;
  else if (chosenFmt === "pdf") void exportActiveWriterPdf(state, customBase);
  else if (chosenFmt === "csv") {
    const etState = getActiveTabRecord(state).etState ?? ensureTabRecord(state, "doc-et-1", "et").etState!;
    downloadBinaryAsFile(exportActiveWorksheetToCsv(etState), "text/csv;charset=utf-8", `${customBase}.csv`);
    recordRecentDocumentEntry(`${customBase}.csv`, "et");
    renderApp(state);
  }
}

function openSaveAsDialogModal(state: AppRuntimeState): void {
  if (!checkDocSpaceExportAllowed("download")) return;
  if (typeof document === "undefined") return;
  document.getElementById("wo-save-as-modal")?.remove();
  const activeTab = getActiveDocTabItem(state);
  const baseName = activeTab.title.replace(/\.[^.]+$/, "");
  const backdrop = Object.assign(document.createElement("div"), { id: "wo-save-as-modal", className: "wo-modal-backdrop" });
  const box = Object.assign(document.createElement("div"), { className: "wo-modal-dialog" });
  box.style.cssText = "width:380px;padding:18px;display:flex;flex-direction:column;gap:10px;font-size:12px;";
  const nameInput = Object.assign(document.createElement("input"), { id: "wo-save-as-filename", type: "text", value: baseName });
  nameInput.style.cssText = "height:30px;padding:0 10px;border:1px solid var(--border-color, #cbd5e1);border-radius:6px;background:var(--surface-bg, #fff);color:var(--text-primary, #1f2329);";
  const fmtSelect = Object.assign(document.createElement("select"), { id: "wo-save-as-format" });
  fmtSelect.style.cssText = "height:30px;padding:0 8px;border:1px solid var(--border-color, #cbd5e1);border-radius:6px;background:var(--surface-bg, #fff);color:var(--text-primary, #1f2329);";
  const fmts: ReadonlyArray<readonly [string, string]> = activeTab.kind === "et"
    ? [["xlsx", ".xlsx (Excel Workbook)"], ["xls", ".xls (Excel 97-2003)"], ["csv", ".csv (CSV UTF-8)"], ["pdf", ".pdf (Vector PDF)"]]
    : activeTab.kind === "wpp"
      ? [["pptx", ".pptx (PowerPoint Presentation)"], ["ppt", ".ppt (PowerPoint 97-2003)"], ["pdf", ".pdf (Vector PDF)"]]
      : activeTab.kind === "pdf"
        ? [["pdf", ".pdf (Annotated Vector PDF)"]]
        : [["docx", ".docx (Word Document)"], ["doc", ".doc (Word 97-2003)"], ["pdf", ".pdf (Vector PDF)"]];
  for (const [fVal, fLbl] of fmts) fmtSelect.appendChild(Object.assign(document.createElement("option"), { value: fVal, textContent: fLbl }));
  const footer = document.createElement("div");
  footer.style.cssText = "display:flex;justify-content:flex-end;gap:8px;margin-top:6px;";
  const cancelBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("shell.common.cancel") });
  const okBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill active", textContent: t("shell.common.confirm") });
  backdrop.addEventListener("click", (ev) => { if (ev.target === backdrop) backdrop.remove(); });
  cancelBtn.addEventListener("click", () => backdrop.remove());
  okBtn.addEventListener("click", () => { backdrop.remove(); executeSaveAsByFormat(state, activeTab, (nameInput.value.trim() || baseName).replace(/\.[^.]+$/, ""), fmtSelect.value); });
  footer.append(cancelBtn, okBtn);
  const titleEl = Object.assign(document.createElement("h4"), { textContent: t("shell.importExport.saveAsTitle") });
  titleEl.style.margin = "0";
  box.append(titleEl, Object.assign(document.createElement("label"), { textContent: t("shell.importExport.saveAsNameLabel") }), nameInput, Object.assign(document.createElement("label"), { textContent: t("shell.importExport.saveAsFormatLabel") }), fmtSelect, footer);
  backdrop.appendChild(box);
  document.body.appendChild(backdrop);
  nameInput.focus();
  nameInput.select();
}

function handleExportOrRecentFileAction(state: AppRuntimeState, actionId: string): boolean {
  if (actionId.startsWith("FileOpenRecent:")) {
    if (hasActiveDocSpaceEditorSession()) {
      showCommandExecutionToast(t("docspace.editor.backToSpaceBtn"));
      return true;
    }
    const targetName = actionId.slice("FileOpenRecent:".length);
    const existingTab = state.docTabs.find((tb) => tb.title === targetName);
    if (existingTab) {
      switchDocTabWithSetupSync(state, existingTab.tabId);
      showCommandExecutionToast(t("shell.importExport.recentSwitchedToast", { name: targetName }));
    } else {
      showCommandExecutionToast(t("shell.importExport.recentReimportHint", { name: targetName }));
      triggerLocalFileImport(state);
    }
    return true;
  }
  if (actionId === "FileSaveAs") { openSaveAsDialogModal(state); return true; }
  if (actionId === "FileExportDocx") { exportActiveOrPrimaryDocx(state); return true; }
  if (actionId === "FileExportPdf") { void exportActiveWriterPdf(state); return true; }
  if (actionId === "FileExportXlsx") { exportActiveOrPrimaryXlsx(state); return true; }
  if (actionId === "FileExportPptx") { exportActiveOrPrimaryPptx(state); return true; }
  if (actionId === "FileExportCsv") {
    if (!checkDocSpaceExportAllowed("download")) return true;
    const etState = getActiveTabRecord(state).etState ?? ensureTabRecord(state, "doc-et-1", "et").etState!;
    const baseName = getActiveDocTabItem(state).title.replace(/\.[^.]+$/, "") || "wo_sheet";
    downloadBinaryAsFile(exportActiveWorksheetToCsv(etState), "text/csv;charset=utf-8", `${baseName}.csv`);
    recordRecentDocumentEntry(`${baseName}.csv`, "et");
    return true;
  }
  return false;
}

function triggerActiveComponentPrintPreview(state: AppRuntimeState): void {
  if (!checkDocSpaceExportAllowed("print")) return;
  const kind = getActiveComponentKind(state);
  if (kind === "writer") {
    openWriterPrintPreview();
    return;
  }
  if (kind === "et") {
    const rec = getActiveTabRecord(state);
    const etState = rec.etState ?? (rec.etState = createInitialEtState());
    openEtPrintPreviewModal(etState, () => renderApp(state));
    return;
  }
  window.print();
}

function handleDocSpaceCloudFileMenuAction(state: AppRuntimeState, actionId: string): boolean {
  if (actionId === "DocSpaceSaveNow") {
    executeExplicitSaveCommand(state);
    return true;
  }
  if (actionId === "DocSpaceSaveCopy") {
    syncDomWriterHtmlIntoRecord(state);
    triggerActiveDocSpaceSaveCopy();
    return true;
  }
  if (actionId === "DocSpaceBackToSpace") {
    syncDomWriterHtmlIntoRecord(state);
    void closeActiveDocSpaceEditorSession(true);
    return true;
  }
  if (
    hasActiveDocSpaceEditorSession() &&
    ["FileNewFromTemplate", "FileNewBlank", "FileNewSheet", "FileNewSlideDeck", "FileOpenLocal", "FileResetWorkspace"].includes(actionId)
  ) {
    showCommandExecutionToast(t("docspace.editor.backToSpaceBtn"));
    return true;
  }
  return false;
}

export function resetLocalWorkspaceToDefault(state: AppRuntimeState): void {
  activeRuntimeStateForBlobCheck = state;
  syncDomWriterHtmlIntoRecord(state);
  cleanupLeavingComponentResources(getActiveComponentKind(state));
  const closingIds = new Set(state.docTabs.map((tabItem) => tabItem.tabId));
  for (const tabItem of state.docTabs) {
    revokeTabWriterBlobUrlsIfOwned(state, tabItem.tabId, closingIds);
    revokeTabPdfBlobUrlIfOwned(state, tabItem.tabId, closingIds);
    clearTabHistory(tabItem.tabId);
  }
  revokeLocalBlobUrlSafe(state.pdfBlobUrl);
  state.pdfBlobUrl = undefined;
  state.docTabs = createDefaultDocTabs();
  state.recordsByTabId = createDefaultRecordsMap();
  state.activeDocTabId = "doc-wo-1";
  restoreActiveTabRuntimeState(state);
  scheduleWorkspaceAutosave(state);
  showCommandExecutionToast(t("shell.status.workspaceReset"));
  renderApp(state);
}

function handleFileMenuAction(state: AppRuntimeState, actionId: string, label: string): void {
  if (handleDocSpaceCloudFileMenuAction(state, actionId)) return;
  state.lastCommandStatus = t("shell.status.fileMenuExecuted", { label, actionId });
  if (handleExportOrRecentFileAction(state, actionId)) return;
  if (actionId === "FileNewFromTemplate") {
    openNewFromTemplateModal(state);
  } else if (actionId === "FileNewBlank") {
    createAndSwitchToNewTab(state, "writer", t("shell.tabs.newWriter", { index: state.docTabs.length }));
    renderApp(state);
  } else if (actionId === "FileNewSheet") {
    createAndSwitchToNewTab(state, "et", t("shell.tabs.newEt", { index: state.docTabs.length }));
    renderApp(state);
  } else if (actionId === "FileNewSlideDeck") {
    createAndSwitchToNewTab(state, "wpp", t("shell.tabs.newWpp", { index: state.docTabs.length }));
    renderApp(state);
  } else if (actionId === "FilePrintWindow") {
    triggerActiveComponentPrintPreview(state);
  } else if (actionId === "FileOpenLocal") {
    triggerLocalFileImport(state);
  } else if (actionId === "FileCloseCurrent") {
    closeDocTabWithDirtyGuard(state, state.activeDocTabId);
  } else if (actionId === "FileResetWorkspace") {
    resetLocalWorkspaceToDefault(state);
  }
}

async function inspectZipVbaAndActiveXAssets(zipBytes: Uint8Array): Promise<{ vbaCount: number; activeXHtml: string }> {
  return inspectZipVbaAndActiveXAssetsLazy(zipBytes, preloadMacroDrawerScript);
}

async function importXlsxZipToTab(state: AppRuntimeState, file: File): Promise<void> {
  const xlsxBytes = new Uint8Array(await file.arrayBuffer());
  const [workbook, extra] = await Promise.all([
    importXlsxWorkbookFromBytes(xlsxBytes),
    inspectZipVbaAndActiveXAssets(xlsxBytes)
  ]);
  const rec = createAndSwitchToNewTab(state, "et", file.name);
  rec.etState = {
    selectedCoord: "A1",
    selectionEndCoord: "A1",
    activeSheetIndex: 0,
    sheets: workbook.sheets,
    definedNames: Object.keys(workbook.definedNames).length > 0 ? workbook.definedNames : undefined,
    isBookProtected: workbook.isBookProtected || undefined,
    workbookProtection: workbook.workbookProtection
  };
  const macroTag = extra.vbaCount > 0 ? ` [VBA:${extra.vbaCount}]` : "";
  state.lastCommandStatus = `${t("shell.importExport.importedXlsx", { name: file.name, count: workbook.sheets.length })}${macroTag}`;
}

async function importOfficeZipDocument(
  state: AppRuntimeState,
  file: File,
  lowerName: string
): Promise<boolean> {
  if (lowerName.endsWith(".docx") || lowerName.endsWith(".docm")) {
    const docBytes = new Uint8Array(await file.arrayBuffer());
    const [imported, extra] = await Promise.all([
      importDocxBytesToWriterDoc(docBytes),
      inspectZipVbaAndActiveXAssets(docBytes)
    ]);
    const rec = createAndSwitchToNewTab(state, "writer", file.name);
    applyImportedDocxSetup(imported);
    rec.writerHtml = extra.activeXHtml ? `${imported.html}<div data-wo-activex-group="1">${extra.activeXHtml}</div>` : imported.html;
    rec.writerSetup = captureActiveWriterTabSetup();
    rec.writerUiExtra = captureWriterUiExtraState();
    const macroTag = extra.vbaCount > 0 ? ` [VBA:${extra.vbaCount}]` : "";
    state.lastCommandStatus = `${t("shell.importExport.importedDocx", { name: file.name })}${macroTag}`;
    return true;
  }
  if (lowerName.endsWith(".xlsx") || lowerName.endsWith(".xlsm")) {
    await importXlsxZipToTab(state, file);
    return true;
  }
  if (lowerName.endsWith(".pptx") || lowerName.endsWith(".pptm")) {
    const pptxBytes = new Uint8Array(await file.arrayBuffer());
    const rec = createAndSwitchToNewTab(state, "wpp", file.name);
    const [slides, extra] = await Promise.all([
      importPptxBytesToWppSlides(pptxBytes),
      inspectZipVbaAndActiveXAssets(pptxBytes)
    ]);
    rec.wppSlides = slides;
    rec.activeSlideIndex = 0;
    rec.wppMasterJson = JSON.stringify(getWppSlideMasterConfig());
    scheduleWorkspaceAutosave(state);
    const macroTag = extra.vbaCount > 0 ? ` [VBA:${extra.vbaCount}]` : "";
    state.lastCommandStatus = `${t("shell.importExport.importedPptx", { name: file.name, count: slides.length })}${macroTag}`;
    return true;
  }
  return false;
}

export function buildSafeImportedTextOrHtmlMarkup(rawText: string, fileName: string): string {
  const lowerName = fileName.trim().toLowerCase();
  if (lowerName.endsWith(".html") || lowerName.endsWith(".htm")) {
    return sanitizeUntrustedRichHtml(rawText);
  }
  const escapedText = rawText
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
  return `<p>${escapedText.replace(/\r?\n/g, "</p><p>")}</p>`;
}

async function importLegacyBinaryDocument(
  state: AppRuntimeState,
  file: File,
  lowerName: string
): Promise<boolean> {
  if (!lowerName.endsWith(".doc") && !lowerName.endsWith(".xls") && !lowerName.endsWith(".ppt")) {
    return false;
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (lowerName.endsWith(".doc")) {
    const parsed = parseLegacyDocBytes(bytes);
    const rec = createAndSwitchToNewTab(state, "writer", file.name);
    rec.writerHtml = parsed.html || "<p></p>";
    recordRecentDocumentEntry(file.name, "writer");
    state.lastCommandStatus = t("shell.importExport.importedDocx", { name: file.name });
    return true;
  }
  if (lowerName.endsWith(".xls")) {
    const legacySheets = parseLegacyXlsBiff8Bytes(bytes);
    const rec = createAndSwitchToNewTab(state, "et", file.name);
    rec.etState = {
      selectedCoord: "A1",
      selectionEndCoord: "A1",
      activeSheetIndex: 0,
      sheets: legacySheets.length > 0
        ? legacySheets.map((legacySheet) => ({ sheetName: legacySheet.sheetName, cells: { ...legacySheet.cells }, styles: {}, merges: {} }))
        : [{ sheetName: "Sheet1", cells: {}, styles: {}, merges: {} }]
    };
    recordRecentDocumentEntry(file.name, "et");
    state.lastCommandStatus = t("shell.importExport.importedXlsx", { name: file.name, count: rec.etState.sheets.length });
    return true;
  }
  const pptSlides = parseLegacyPptBytes(bytes);
  const rec = createAndSwitchToNewTab(state, "wpp", file.name);
  rec.wppSlides = pptSlides.length > 0
    ? pptSlides.map((slideItem, idx) => ({ slideId: `legacy-${idx + 1}`, headline: slideItem.texts[0] ?? `Slide ${idx + 1}`, subtitle: slideItem.texts[1] ?? "", bullets: slideItem.texts.slice(2), speakerNotes: "" }))
    : [{ slideId: "legacy-1", headline: file.name, subtitle: "", bullets: [], speakerNotes: "" }];
  rec.activeSlideIndex = 0;
  recordRecentDocumentEntry(file.name, "wpp");
  state.lastCommandStatus = t("shell.importExport.importedPptx", { name: file.name, count: rec.wppSlides.length });
  return true;
}

async function unlockEncryptedPdfWithPassword(
  state: AppRuntimeState,
  fileName: string,
  pdfBytes: Uint8Array,
  algorithm: string,
  password: string
): Promise<void> {
  if (!password) return;
  try {
    const decrypted = await decryptPdfBytesByPasswordLazy(pdfBytes, algorithm, password);
    const unlockedPages = await extractRealPdfPagesFromBinary(decrypted.length > 0 ? decrypted : pdfBytes, fileName);
    if (unlockedPages.length > 0) loadExtractedPdfPagesIntoStore(unlockedPages);
    state.lastCommandStatus = `${fileName} 已完成逐对象密钥派生与密码解锁 (${algorithm})`;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    state.lastCommandStatus = `${fileName} 解密校验提示 (${algorithm}): ${msg}`;
  }
  renderApp(state);
}

async function importPdfBinaryDocument(state: AppRuntimeState, file: File): Promise<void> {
  const pdfBytes = new Uint8Array(await file.arrayBuffer());
  const encInfo = parsePdfEncryptDict(new TextDecoder("latin1").decode(pdfBytes));
  const sigs = extractPdfDigitalSignatures(pdfBytes);
  const encTip = isEnglishLocale()
    ? "This PDF is password protected. Enter the password to unlock."
    : "该 PDF 文档已加密保护，请输入访问密码解锁内容。";
  const extracted = encInfo.isEncrypted
    ? [{ pageNumber: 1, title: `${file.name} (Encrypted)`, paragraphs: [encTip], tableRows: [] }]
    : await extractRealPdfPagesFromBinary(pdfBytes, file.name);
  const blobUrl = URL.createObjectURL(file);
  const rec = createAndSwitchToNewTab(state, "pdf", file.name);
  rec.rawPdfBytes = pdfBytes;
  loadExtractedPdfPagesIntoStore(extracted);
  rec.pdfState = capturePdfTabSnapshot(blobUrl);
  recordRecentDocumentEntry(file.name, "pdf");
  const sigHashSuffix = sigs.length > 0 && sigs[0]?.byteRange
    ? await computePdfByteRangeSha256Hex(pdfBytes, sigs[0].byteRange).then((hex) => ` [SHA256:${hex.slice(0, 8)}]`).catch(() => "")
    : "";
  const pdfAReport = validatePdfACompliance(pdfBytes, "PDF/A-1b");
  const pdfATag = pdfAReport.isCompliant ? " [PDF/A]" : "";
  const secBadge = encInfo.isEncrypted ? ` [${encInfo.algorithm}]` : sigs.length > 0 ? ` [Signed:${sigs.length}${sigHashSuffix}]` : pdfATag;
  state.lastCommandStatus = `${t("shell.importExport.importedPdf", { count: extracted.length, name: file.name })}${secBadge}`;
  renderApp(state);
  if (encInfo.isEncrypted && typeof document !== "undefined") {
    void import("./engines/FrontierAdvancedUiPanels").then(({ openPdfPasswordUnlockModal }) => {
      openPdfPasswordUnlockModal(encInfo, (pwd) => {
        void unlockEncryptedPdfWithPassword(state, file.name, pdfBytes, encInfo.algorithm, pwd);
      });
    });
  }
}

async function importExtendedFormatDocument(
  state: AppRuntimeState,
  file: File,
  lowerName: string
): Promise<boolean> {
  if (!lowerName.endsWith(".ofd") && !lowerName.endsWith(".rtf") && !lowerName.endsWith(".odt") && !lowerName.endsWith(".ods") && !lowerName.endsWith(".odp")) {
    return false;
  }
  const codec = await import("./engines/ExtendedOfficeFormatsCodec");
  if (lowerName.endsWith(".rtf")) {
    const parsed = codec.parseRtfTextToHtml(await file.text());
    const rec = createAndSwitchToNewTab(state, "writer", file.name);
    rec.writerHtml = parsed.html;
    recordRecentDocumentEntry(file.name, "writer");
    return true;
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (lowerName.endsWith(".ofd")) {
    const parsed = await codec.parseOfdArchiveBytes(bytes);
    const rec = createAndSwitchToNewTab(state, "writer", file.name);
    rec.writerHtml = parsed.fullHtml;
    recordRecentDocumentEntry(file.name, "writer");
    return true;
  }
  if (lowerName.endsWith(".odt")) {
    const parsed = await codec.parseOdtArchiveBytes(bytes);
    const rec = createAndSwitchToNewTab(state, "writer", file.name);
    rec.writerHtml = parsed.html;
    recordRecentDocumentEntry(file.name, "writer");
    return true;
  }
  if (lowerName.endsWith(".ods")) {
    const parsed = await codec.parseOdsArchiveBytes(bytes);
    const rec = createAndSwitchToNewTab(state, "et", file.name);
    rec.etState = { selectedCoord: "A1", selectionEndCoord: "A1", activeSheetIndex: 0, sheets: [{ sheetName: parsed.sheetName, cells: parsed.cells, styles: {}, merges: {} }] };
    recordRecentDocumentEntry(file.name, "et");
    return true;
  }
  const slides = await codec.parseOdpArchiveBytes(bytes);
  const rec = createAndSwitchToNewTab(state, "wpp", file.name);
  rec.wppSlides = slides.map((slideItem, idx) => ({ slideId: `odp-${idx + 1}`, headline: slideItem.texts[0] ?? `Slide ${idx + 1}`, subtitle: slideItem.texts[1] ?? "", bullets: slideItem.texts.slice(2), speakerNotes: "" }));
  rec.activeSlideIndex = 0;
  recordRecentDocumentEntry(file.name, "wpp");
  return true;
}

async function processImportedBinaryFile(state: AppRuntimeState, file: File): Promise<void> {
  const lowerName = file.name.toLowerCase();
  if (lowerName.endsWith(".pdf")) {
    await importPdfBinaryDocument(state, file);
    return;
  }
  if (await importLegacyBinaryDocument(state, file, lowerName)) {
    renderApp(state);
    return;
  }
  if (await importExtendedFormatDocument(state, file, lowerName)) {
    renderApp(state);
    return;
  }
  if (await importOfficeZipDocument(state, file, lowerName)) {
    const recentKind = lowerName.endsWith(".xlsx") || lowerName.endsWith(".xlsm")
      ? "et"
      : lowerName.endsWith(".pptx") || lowerName.endsWith(".pptm")
        ? "wpp"
        : "writer";
    recordRecentDocumentEntry(file.name, recentKind);
    renderApp(state);
    return;
  }
  if (lowerName.endsWith(".csv") || lowerName.endsWith(".tsv")) {
    const rawCsvBytes = new Uint8Array(await file.arrayBuffer());
    const csvText = decodeCsvBytesSmartCharset(rawCsvBytes);
    const rec = createAndSwitchToNewTab(state, "et", file.name);
    rec.etState = createInitialEtState();
    rec.etState.sheets = [];
    importCsvIntoWorksheet(rec.etState, csvText, file.name);
    recordRecentDocumentEntry(file.name, "et");
  } else {
    const text = await file.text();
    const rec = createAndSwitchToNewTab(state, "writer", file.name);
    rec.writerHtml = buildSafeImportedTextOrHtmlMarkup(text, file.name);
    recordRecentDocumentEntry(file.name, "writer");
  }
  renderApp(state);
}

function escapeShellModalHtml(raw: string): string {
  return raw.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function triggerLocalFileImport(state: AppRuntimeState): void {
  document.getElementById("wo-hidden-local-file-input")?.remove();
  const input = document.createElement("input");
  input.id = "wo-hidden-local-file-input";
  input.type = "file";
  input.style.display = "none";
  input.accept = ".docx,.docm,.doc,.xlsx,.xlsm,.xls,.pptx,.pptm,.ppt,.pdf,.ofd,.rtf,.odt,.ods,.odp,.csv,.tsv,.html,.htm,.txt,.md";
  document.body.appendChild(input);
  input.addEventListener("change", () => {
    const file = input.files?.[0];
    input.remove();
    if (!file) return;
    processImportedBinaryFile(state, file).catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      const bodyStr = escapeShellModalHtml(t("shell.importExport.parseFailedBody", { name: file.name, msg }));
      showNativeDialogModal(t("shell.importExport.parseFailedTitle"), `<p>${bodyStr}</p>`);
    });
  });
  input.click();
}

function convertCurrentPdfToWriterOrEt(state: AppRuntimeState, targetKind: "writer" | "et"): void {
  if (!checkDocSpaceExportAllowed("download")) return;
  if (hasActiveDocSpaceEditorSession()) {
    showCommandExecutionToast(t("docspace.editor.backToSpaceBtn"));
    return;
  }
  const baseName = getActiveDocTabItem(state).title.replace(/\.[^.]+$/, "");
  if (targetKind === "writer") {
    const rec = createAndSwitchToNewTab(state, "writer", `${baseName}${t("shell.importExport.pdfToWriterSuffix")}`);
    rec.writerHtml = exportActivePdfPagesToWriterHtml();
    showCommandExecutionToast(t("shell.importExport.pdfToWriterToast"));
  } else {
    const rec = createAndSwitchToNewTab(state, "et", `${baseName}${t("shell.importExport.pdfToEtSuffix")}`);
    const etState = createInitialEtState();
    const rows = exportActivePdfPagesToEtRows();
    const cells: Record<string, string> = {};
    rows.forEach((rowCells, rIdx) => {
      rowCells.forEach((val, cIdx) => {
        cells[buildCellCoordString(rIdx + 1, cIdx)] = val;
      });
    });
    etState.sheets = [{ sheetName: t("shell.importExport.pdfToEtSheetName"), cells, styles: {}, merges: {} }];
    rec.etState = etState;
    showCommandExecutionToast(t("shell.importExport.pdfToEtToast", { rows: rows.length }));
  }
  renderApp(state);
}

const PINNED_MODE_TABS = new Set(["CT_DevelopTools", "CT_Mailings", "CT_Outline", "CT_Paragraph"]);
let activeWriterModeTab: string | null = null;

function blockIfMacroFullEditDenied(): boolean {
  if (canExecuteOrRecordMacroInActiveSession()) return false;
  showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
  return true;
}

function handleMacroAndDevelopShortcut(state: AppRuntimeState, norm: string): boolean {
  const kind = getActiveComponentKind(state);
  if (norm === "ct_developcommand") {
    if (blockIfMacroFullEditDenied()) return true;
    activeWriterModeTab = "CT_DevelopTools";
    state.contextualTabsByKind[kind] = ["CT_DevelopTools"];
    state.activeRibbonTabByKind[kind] = "CT_DevelopTools";
    state.isMacroDrawerOpen = true;
    renderApp(state);
    showCommandExecutionToast(t("writer.developTools.openedToast"));
    return true;
  }
  if (norm === "ideexit") {
    if (activeWriterModeTab === "CT_DevelopTools") activeWriterModeTab = null;
    state.contextualTabsByKind[kind] = (state.contextualTabsByKind[kind] ?? []).filter((id) => id !== "CT_DevelopTools");
    state.activeRibbonTabByKind[kind] = "CT_Home";
    state.isMacroDrawerOpen = false;
    renderApp(state);
    showCommandExecutionToast(t("writer.developTools.closedToast"));
    return true;
  }
  return handleMacroRecordOrOpenDrawerCmd(state, norm);
}

function handleMacroRecordOrOpenDrawerCmd(state: AppRuntimeState, norm: string): boolean {
  if (norm.includes("recordmacro") || norm === "recordnewmacro") {
    if (blockIfMacroFullEditDenied()) return true;
    const isNowRec = toggleMacroRecording();
    state.isMacroDrawerOpen = true;
    const msg = isNowRec ? t("shell.macroHost.recordingStarted") : t("shell.macroHost.recordingStopped");
    state.macroOutput = msg;
    renderApp(state);
    showCommandExecutionToast(msg);
    return true;
  }
  if (norm === "macrosecurityindeveloptoolstab") return false;
  if (norm.includes("macro") || norm === "developeditorindeveloptoolstab" || norm === "viewvisualbasiccode") {
    if (blockIfMacroFullEditDenied()) return true;
    state.isMacroDrawerOpen = true;
    renderApp(state);
    showCommandExecutionToast(t("writer.developTools.openedToast"));
    return true;
  }
  return false;
}

function handleTouchUiModeToggle(state: AppRuntimeState): void {
  syncDomWriterHtmlIntoRecord(state);
  const isTouch = toggleTouchUiMode();
  const msg = t(isTouch ? "shell.status.touchModeOn" : "shell.status.touchModeOff");
  state.lastCommandStatus = msg;
  showCommandExecutionToast(msg);
  renderApp(state);
}

const PURE_WRITER_VIEW_CMDS = new Set([
  "printlayout", "weblayout", "outlineview", "eyecare", "zoomtoolbar", "100%",
  "zoompagewidth", "zoomonepage", "zoomtwopages", "displayforreview", "wordcount",
  "rnewwindow", "windowsarrangeall", "horizontaltileinviewtab", "verticaltileinviewtab",
  "cascadeinviewtab", "ruler", "viewgridlines", "navigationpane", "documentmap",
  "prevcomment", "previouscomment", "nextcomment", "togglereviewpane", "reviewpane",
  "verticalreviewpane", "vertreviewpane", "horizontalreviewpane", "horzreviewpane",
  "showcomments", "rshoworhidecomment", "reviewpreviouschange", "reviewnextchange",
  "previouschange", "nextchange", "bookreadingmode", "readinglayout"
]);

export function isPureWriterBrowseCommand(rawNorm: string): boolean {
  const norm = rawNorm.trim().toLowerCase().replace(/(?:_inreviewtab|_inviewtab|_rainbow|rainbow)$/, "");
  if (PURE_WRITER_VIEW_CMDS.has(norm) || PURE_WRITER_VIEW_CMDS.has(rawNorm.trim().toLowerCase())) return true;
  return (
    norm.includes("printlayout") ||
    norm.includes("weblayout") ||
    norm.startsWith("zoom") ||
    norm === "find" ||
    norm === "goto"
  );
}

function isPureWppBrowseCommand(norm: string): boolean {
  if (norm.includes("rehearse") || norm.includes("playtiming") || norm.includes("slidetransition")) {
    return false;
  }
  return (
    norm.includes("frombeginning") ||
    norm.includes("fromcurrent") ||
    norm.includes("slideshow") ||
    norm.includes("fullscreen") ||
    norm.includes("presenterview") ||
    norm.includes("customshow") ||
    norm.includes("startshow") ||
    norm.includes("slidesorter") ||
    norm === "normal" ||
    norm === "normalview" ||
    norm.includes("viewnormal") ||
    norm === "notespage" ||
    norm === "outlineview" ||
    norm === "readingview"
  );
}

function isPureEtBrowseCommand(norm: string): boolean {
  return (
    norm.includes("gridline") ||
    norm === "viewheadings" ||
    norm === "headings" ||
    norm.includes("rowcolheader") ||
    norm === "viewformulabar" ||
    norm === "formulabar" ||
    norm.includes("showformulas") ||
    norm.includes("protecteyes") ||
    norm.includes("eyecare") ||
    norm === "eyeprotectionhighlight" ||
    norm === "readinglayout" ||
    norm === "readinglayoutandcolor" ||
    norm === "spotlight" ||
    norm.includes("navigationpane") ||
    norm === "etnavpane"
  );
}

function isPurePdfBrowseCommand(norm: string): boolean {
  return (
    norm.includes("pageindexchanged") ||
    norm.includes("gotopage") ||
    norm === "pageselect" ||
    norm.includes("prevpage") ||
    norm.includes("previous") ||
    norm.includes("nextpage") ||
    norm.includes("firstpage") ||
    norm.includes("lastpage") ||
    norm.includes("singlepage") ||
    norm.includes("doublepage") ||
    norm.includes("twopage") ||
    norm.includes("continuous") ||
    norm.includes("hand") ||
    norm.includes("selecttool") ||
    norm.includes("selectiontool") ||
    norm === "start_playslide" ||
    norm === "postil_hideall" ||
    norm === "hideallcomments" ||
    norm === "showorhidecomments" ||
    norm === "autowheel" ||
    norm.endsWith("timesspeed") ||
    norm.endsWith("_exit") ||
    norm.endsWith("exitedit") ||
    norm === "pdfexitmerge"
  );
}

export function isPureNonWriterBrowseCommand(kind: WoComponentKind, rawCmdId: string): boolean {
  const norm = rawCmdId.toLowerCase();
  if (norm === "find" || norm === "goto" || norm.includes("findreplace") || norm.includes("textquery")) return true;
  if (norm.includes("zoom") || norm === "100%" || norm.includes("fitpage") || norm.includes("fitwidth") || norm === "fitwindow") {
    return true;
  }
  if (kind === "wpp") return isPureWppBrowseCommand(norm);
  if (kind === "et") return isPureEtBrowseCommand(norm);
  if (kind === "pdf") return isPurePdfBrowseCommand(norm);
  return false;
}

function applyPdfCommandAndCheckMutated(
  state: AppRuntimeState,
  rec: PerTabDocumentRecord,
  cmdId: string,
  label = "",
  payloadValue?: string
): boolean {
  const prevPagesJson = rec.pdfState?.pagesJson ?? "";
  const prevBookmarksJson = rec.pdfState?.bookmarksJson ?? "";
  const prevRot = rec.pdfState?.rotationDeg ?? 0;
  const prevWm = (rec.pdfState as { watermarkText?: string } | undefined)?.watermarkText ?? "";
  const beforeCmdRecordSnapshot: PerTabDocumentRecord = {
    ...rec,
    pdfState: rec.pdfState ? { ...rec.pdfState } : undefined
  };
  restorePdfTabSnapshot(rec.pdfState);
  rec.pdfZoom = runWithSuppressedPdfBeforeMutate(() =>
    applyCommandToPdfZoom(rec.pdfZoom ?? DEFAULT_PDF_ZOOM, cmdId, label, payloadValue)
  );
  const nextSnap = capturePdfTabSnapshot(rec.pdfState?.blobUrl);
  rec.pdfState = nextSnap;
  if (isPureNonWriterBrowseCommand("pdf", cmdId)) return false;
  const didMutate =
    (nextSnap.pagesJson ?? "") !== prevPagesJson ||
    (nextSnap.bookmarksJson ?? "") !== prevBookmarksJson ||
    nextSnap.rotationDeg !== prevRot ||
    (nextSnap.watermarkText ?? "") !== prevWm;
  if (didMutate && !isDocSpaceSessionReadOnly()) {
    pushTabUndoSnapshot(state.activeDocTabId, beforeCmdRecordSnapshot);
  }
  return didMutate;
}

function handleCrossComponentShortcut(state: AppRuntimeState, norm: string): boolean {
  if (norm === "undo") {
    if (!blockIfDocSpaceReadOnly()) triggerActiveTabUndo(state);
    return true;
  }
  if (norm === "redo") {
    if (!blockIfDocSpaceReadOnly()) triggerActiveTabRedo(state);
    return true;
  }
  if (norm === "touchuimode") { handleTouchUiModeToggle(state); return true; }
  if (isDocSpaceSessionReadOnly() && (norm.includes("macro") || norm === "ct_developcommand")) {
    showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
    return true;
  }
  if (handleMacroAndDevelopShortcut(state, norm)) return true;
  if (norm.includes("pdf2word")) {
    convertCurrentPdfToWriterOrEt(state, "writer");
    return true;
  }
  if (norm.includes("pdf2excel")) {
    convertCurrentPdfToWriterOrEt(state, "et");
    return true;
  }
  if (norm.includes("pdf2ppt")) {
    if (!checkDocSpaceExportAllowed("download")) return true;
    if (hasActiveDocSpaceEditorSession()) {
      showCommandExecutionToast(t("docspace.editor.backToSpaceBtn"));
      return true;
    }
    const baseName = getActiveDocTabItem(state).title.replace(/\.[^.]+$/, "");
    const rec = createAndSwitchToNewTab(state, "wpp", `${baseName}.pptx`);
    rec.wppSlides = exportActivePdfPagesToWppSlides();
    rec.activeSlideIndex = 0;
    showCommandExecutionToast(t("shell.importExport.pdfToWppToast", { count: rec.wppSlides.length }));
    renderApp(state);
    return true;
  }
  return false;
}

function recordRibbonActionIntoJsa(
  state: AppRuntimeState,
  kind: WoComponentKind,
  cmdId: string,
  payloadValue?: string
): void {
  if (!isMacroRecorderActive()) return;
  const recorded = appendRecordedCommandToJsa(kind, cmdId, payloadValue);
  if (!recorded) return;
  state.macroScript = recorded;
  const liveEditor = document.querySelector<HTMLTextAreaElement>(".macro-editor-textarea");
  if (liveEditor) {
    liveEditor.value = recorded;
  }
}

function executeNonWriterRibbonCommand(
  state: AppRuntimeState,
  kind: WoComponentKind,
  rec: PerTabDocumentRecord,
  ctrl: UiRibbonControl,
  payloadValue?: string
): void {
  let didMutate = false;
  if (kind === "et" && rec.etState) {
    applyCommandToEtSpreadsheet(rec.etState, ctrl.id, payloadValue, ctrl.label, state.activeRibbonTabByKind.et);
    didMutate = !isPureNonWriterBrowseCommand("et", ctrl.id);
  } else if (kind === "wpp" && rec.wppSlides) {
    rec.activeSlideIndex = applyCommandToWppSlides(rec.wppSlides, rec.activeSlideIndex ?? 0, ctrl.id, payloadValue, ctrl.label);
    didMutate = !isPureNonWriterBrowseCommand("wpp", ctrl.id);
  } else if (kind === "pdf") {
    didMutate = applyPdfCommandAndCheckMutated(state, rec, ctrl.id, ctrl.label, payloadValue);
  }
  if (didMutate) {
    markActiveTabModified(state);
  }
  renderApp(state);
}

function isRibbonCommandBlockedBySessionPolicy(
  kind: WoComponentKind,
  cmdId: string,
  norm: string,
  isPureBrowse: boolean
): boolean {
  if (isEmbeddedAiCommandId(cmdId)) {
    if (!isEmbeddedAiAllowedInCurrentSession()) {
      showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
      return true;
    }
    if (isMutatingEmbeddedAiCommandId(cmdId) && (isActiveEditorReadOnly() || getActiveEditorGranularRole() !== "full_edit")) {
      showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
      return true;
    }
  }
  if (norm.includes("exportofd") && !checkDocSpaceExportAllowed("download")) return true;
  if ((norm === "printpreview" || norm === "fileprintpreview" || norm.includes("print")) && !norm.includes("printlayout")) {
    if (!checkDocSpaceExportAllowed("print")) return true;
  }
  if (hasActiveDocSpaceEditorSession()) {
    const roleCheck = checkActiveEditorCommandAllowed(kind, cmdId, isPureBrowse);
    if (!roleCheck.allowed) {
      showCommandExecutionToast(roleCheck.toastMessage || t("docspace.editor.readOnlyBadge"));
      return true;
    }
    return false;
  }
  return !isPureBrowse && blockIfDocSpaceReadOnly();
}

function handleRibbonCommandExecution(
  state: AppRuntimeState,
  ctrl: UiRibbonControl,
  payloadValue?: string
): void {
  closeWriterFloatingOverlays();
  const norm = ctrl.id.toLowerCase();
  if (handleCrossComponentShortcut(state, norm)) return;
  const kind = getActiveComponentKind(state);
  const isDeferredAiCmd = kind === "writer" && isEmbeddedAiCommandId(ctrl.id);
  const isPureBrowse = kind === "writer"
    ? (isPureWriterBrowseCommand(norm) || (isDeferredAiCmd && !isMutatingEmbeddedAiCommandId(ctrl.id)))
    : isPureNonWriterBrowseCommand(kind, ctrl.id);
  if (isRibbonCommandBlockedBySessionPolicy(kind, ctrl.id, norm, isPureBrowse)) return;

  syncDomWriterHtmlIntoRecord(state);
  const rec = getActiveTabRecord(state);
  if (!isPureBrowse && !isDeferredAiCmd) {
    if (kind !== "pdf") {
      pushTabUndoSnapshot(state.activeDocTabId, rec);
    }
    recordRibbonActionIntoJsa(state, kind, ctrl.id, payloadValue);
  }
  const cleanPayload = payloadValue?.includes("|") ? payloadValue.slice(payloadValue.indexOf("|") + 1).trim() : (payloadValue ?? "").trim();
  const baseLabel = (ctrl.label || ctrl.id).trim();
  const valSuffix = cleanPayload && cleanPayload !== baseLabel ? ` (${cleanPayload})` : "";
  state.lastCommandStatus = t("shell.status.commandExecuted", {
    label: baseLabel,
    suffix: valSuffix,
    id: ctrl.id
  });
  if (kind !== "writer") {
    executeNonWriterRibbonCommand(state, kind, rec, ctrl, payloadValue);
    return;
  }
  const handled = applyCommandToWriterPage(ctrl.id, payloadValue, ctrl.label);
  if (norm.startsWith("close") && norm !== "closewindow") {
    state.activeRibbonTabByKind.writer = "CT_Home";
    refreshRibbonMountInPlace(state);
  }
  if (handled && !isPureBrowse && !isDeferredAiCmd) {
    syncDomWriterHtmlIntoRecord(state);
    markActiveTabModified(state);
  }
  updateLiveStatusBarDom(state);
}

function buildRibbonSectionElement(state: AppRuntimeState, kind: WoComponentKind): HTMLElement {
  const ribbonShell = getRibbonShellForKind(state.bundle, kind);
  const activeRibbonId = state.activeRibbonTabByKind[kind] ?? "";
  const contextualIds = state.contextualTabsByKind[kind] ?? [];
  return renderRibbon(
    ribbonShell,
    activeRibbonId,
    {
      onSelectRibbonTab: (tabId) => {
        syncDomWriterHtmlIntoRecord(state);
        state.activeRibbonTabByKind[kind] = tabId;
        refreshRibbonMountInPlace(state);
      },
      onExecuteCommand: (ctrl, val) => handleRibbonCommandExecution(state, ctrl, val),
      onExecuteFileAction: (actionId, lbl) => handleFileMenuAction(state, actionId, lbl)
    },
    contextualIds,
    kind
  );
}

export function syncPdfRibbonZoomInput(zoomPercent: number): void {
  if (typeof document === "undefined") return;
  const pdfZoomInput = document.querySelector<HTMLInputElement>('[data-wo-pdf-zoom-input="1"]');
  if (pdfZoomInput) {
    pdfZoomInput.value = `${zoomPercent}%`;
  }
}

function syncWppSlideTypographyInHost(rec: PerTabDocumentRecord): void {
  syncWppTypographyToRibbon(rec.wppSlides ?? [], rec.activeSlideIndex ?? 0);
}

function syncMountedRibbonControlsForActiveKind(state: AppRuntimeState): void {
  const kind = getActiveComponentKind(state);
  const rec = getActiveTabRecord(state);
  const writerPage = typeof document !== "undefined" ? document.getElementById("wo-writer-active-page") : null;
  if (kind === "writer" && writerPage) {
    syncRibbonTypographyState(inspectActiveTypography(writerPage));
    return;
  }
  if (kind === "et" && rec.etState) {
    syncEtCellTypographyToRibbon(rec.etState);
    return;
  }
  if (kind === "wpp") {
    syncWppSlideTypographyInHost(rec);
    return;
  }
  if (kind === "pdf") {
    const zPct = rec.pdfZoom ?? DEFAULT_PDF_ZOOM;
    syncPdfRibbonZoomInput(zPct);
    syncPdfInlineRibbonControls(zPct);
  }
}

function refreshRibbonMountInPlace(state: AppRuntimeState): void {
  const kind = getActiveComponentKind(state);
  const existingRibbon = document.querySelector(".ribbon-ribbon-wrapper");
  if (!existingRibbon) return;
  existingRibbon.replaceWith(buildRibbonSectionElement(state, kind));
  syncMountedRibbonControlsForActiveKind(state);
}

const STATIC_BASE_RIBBON_TABS = new Set([
  "CT_Home", "CT_Insert", "CT_PageLayout", "CT_Layout", "CT_Formulas",
  "CT_Data", "CT_References", "CT_Review", "CT_View", "CT_Tools", "CT_WorkSpace"
]);

function applyContextualFocusUpdate(
  state: AppRuntimeState,
  kind: WoComponentKind,
  tabIds: string[],
  shouldRaiseFirst: boolean,
  contextKind?: string
): void {
  if (kind === "writer") {
    const incomingPinned = tabIds.find((id) => PINNED_MODE_TABS.has(id));
    if (incomingPinned) activeWriterModeTab = incomingPinned;
    else if (contextKind === "modeExit") activeWriterModeTab = null;
  }
  const merged = kind === "writer" && activeWriterModeTab && !tabIds.includes(activeWriterModeTab)
    ? [activeWriterModeTab, ...tabIds]
    : tabIds;
  state.contextualTabsByKind[kind] = merged;
  if (shouldRaiseFirst && tabIds[0]) {
    state.activeRibbonTabByKind[kind] = tabIds[0];
  } else if (
    state.activeRibbonTabByKind[kind] &&
    !merged.includes(state.activeRibbonTabByKind[kind]) &&
    state.activeRibbonTabByKind[kind].startsWith("CT_") &&
    !STATIC_BASE_RIBBON_TABS.has(state.activeRibbonTabByKind[kind])
  ) {
    state.activeRibbonTabByKind[kind] = merged[0] ?? "CT_Home";
  }
  refreshRibbonMountInPlace(state);
}

function handleEtWorkspaceCellValueChange(
  state: AppRuntimeState,
  etState: EtSpreadsheetState,
  coord: string,
  val: string
): void {
  if (blockIfDocSpaceReadOnly()) {
    renderApp(state);
    return;
  }
  const sheet = getActiveWorksheet(etState);
  if (val === "") delete sheet.cells[coord];
  else sheet.cells[coord] = val;
  delete sheet.externalFormulaCache?.[coord];
  const recordedSrc = appendRecordedCellEditToJsa(coord, val);
  if (recordedSrc) {
    state.macroScript = recordedSrc;
  }
  if (hasActiveDocSpaceEditorSession()) {
    getActiveDocTabItem(state).isModified = true;
    broadcastActiveDocSpaceEtCellSet(etState.activeSheetIndex, sheet.sheetName, coord, val);
    scheduleWorkspaceAutosave(state);
  } else {
    markActiveTabModified(state);
  }
  renderApp(state);
}

function handleEtSelectionRangeChanged(
  state: AppRuntimeState,
  etState: EtSpreadsheetState,
  startCoord: string,
  endCoord: string
): void {
  const prevRibbonTab = state.activeRibbonTabByKind.et ?? "";
  const prevTabs = state.contextualTabsByKind.et ?? [];
  etState.selectedCoord = startCoord;
  etState.selectionEndCoord = endCoord;
  const autoTabs = computeActiveEtContextualTabs(etState);
  state.contextualTabsByKind.et = autoTabs;
  const firstNew = autoTabs.find((tabId) => !prevTabs.includes(tabId));
  if (firstNew) {
    state.activeRibbonTabByKind.et = firstNew;
  } else if (
    state.activeRibbonTabByKind.et &&
    !STATIC_BASE_RIBBON_TABS.has(state.activeRibbonTabByKind.et) &&
    !autoTabs.includes(state.activeRibbonTabByKind.et)
  ) {
    state.activeRibbonTabByKind.et = "CT_Home";
  }
  const nextRibbonTab = state.activeRibbonTabByKind.et ?? "";
  const didRibbonTabsChange =
    nextRibbonTab !== prevRibbonTab ||
    autoTabs.length !== prevTabs.length ||
    autoTabs.some((tabId, tabIdx) => tabId !== prevTabs[tabIdx]);
  if (typeof document !== "undefined" && syncEtSelectionInPlace(document, etState)) {
    if (didRibbonTabsChange) refreshRibbonMountInPlace(state);
    updateLiveStatusBarDom(state);
    return;
  }
  renderApp(state);
}

function buildEtWorkspaceElement(state: AppRuntimeState, rec: PerTabDocumentRecord): HTMLElement {
  const etState: EtSpreadsheetState = rec.etState ?? (rec.etState = createInitialEtState());
  return renderEtSpreadsheetCanvas(
    etState,
    (startCoord, endCoord) => handleEtSelectionRangeChanged(state, etState, startCoord, endCoord),
    (coord, val) => handleEtWorkspaceCellValueChange(state, etState, coord, val),
    (tabIds) => applyContextualFocusUpdate(state, "et", tabIds, true),
    () => {
      if (!isDocSpaceSessionReadOnly()) pushTabUndoSnapshot(state.activeDocTabId, rec);
    },
    () => {
      if (isDocSpaceSessionReadOnly()) return;
      markActiveTabModified(state);
    }
  );
}

function installPdfConvertHandlerForState(state: AppRuntimeState): void {
  setPdfConvertFormatHandler((target, payload) => {
    if (!checkDocSpaceExportAllowed("download")) return;
    if (hasActiveDocSpaceEditorSession()) {
      showCommandExecutionToast(t("docspace.editor.backToSpaceBtn"));
      return;
    }
    if (target === "word") convertCurrentPdfToWriterOrEt(state, "writer");
    else if (target === "excel") convertCurrentPdfToWriterOrEt(state, "et");
    else if (target === "ppt") {
      const baseName = getActiveDocTabItem(state).title.replace(/\.[^.]+$/, "");
      const wppRec = createAndSwitchToNewTab(state, "wpp", `${baseName}.pptx`);
      wppRec.wppSlides = payload.slides ?? exportActivePdfPagesToWppSlides();
      wppRec.activeSlideIndex = 0;
      renderApp(state);
    }
  });
}

function buildPdfWorkspaceElement(state: AppRuntimeState, rec: PerTabDocumentRecord): HTMLElement {
  restorePdfTabSnapshot(rec.pdfState);
  installPdfConvertHandlerForState(state);
  const activeUrl = rec.pdfState?.blobUrl;
  return renderPdfReaderCanvas(
    rec.pdfZoom ?? DEFAULT_PDF_ZOOM,
    activeUrl,
    (tabIds) => applyContextualFocusUpdate(state, "pdf", tabIds, false),
    () => convertCurrentPdfToWriterOrEt(state, "writer"),
    () => {
      if (isDocSpaceSessionReadOnly()) return;
      rec.pdfState = capturePdfTabSnapshot(activeUrl);
      markActiveTabModified(state);
      updateLiveStatusBarDom(state);
    },
    () => {
      if (isDocSpaceSessionReadOnly()) return;
      rec.pdfState = capturePdfTabSnapshot(activeUrl);
      pushTabUndoSnapshot(state.activeDocTabId, rec);
    },
    (nextZoom) => {
      rec.pdfZoom = nextZoom;
      updateLiveStatusBarDom(state);
      const slider = document.querySelector<HTMLInputElement>(".wo-statusbar-zoom-slider");
      const pctBtn = document.querySelector<HTMLElement>(".wo-statusbar-zoom-pct");
      if (slider) slider.value = String(nextZoom);
      if (pctBtn) pctBtn.textContent = `${nextZoom}%`;
    }
  );
}

function buildWppWorkspaceElement(state: AppRuntimeState, rec: PerTabDocumentRecord): HTMLElement {
  const slides: WppSlideData[] = rec.wppSlides ?? (rec.wppSlides = createInitialWppSlides());
  return renderWppPresentationCanvas(
    slides,
    rec.activeSlideIndex ?? 0,
    (idx) => { rec.activeSlideIndex = idx; renderApp(state); },
    (tabIds, shouldRaise) => applyContextualFocusUpdate(state, "wpp", tabIds, shouldRaise),
    () => {
      if (isDocSpaceSessionReadOnly()) return;
      markActiveTabModified(state);
      scheduleWorkspaceAutosave(state);
    },
    () => {
      if (!isDocSpaceSessionReadOnly()) {
        syncDomWriterHtmlIntoRecord(state);
        pushTabUndoSnapshot(state.activeDocTabId, getActiveTabRecord(state));
      }
    }
  );
}

function buildActiveWorkspaceCanvas(state: AppRuntimeState): HTMLElement {
  const kind = getActiveComponentKind(state);
  const rec = getActiveTabRecord(state);
  if (kind === "et") return buildEtWorkspaceElement(state, rec);
  if (kind === "wpp") return buildWppWorkspaceElement(state, rec);
  if (kind === "pdf") return buildPdfWorkspaceElement(state, rec);
  return renderWoWriterCanvas(
    rec.writerHtml ?? "",
    (nextHtml) => {
      if (isDocSpaceSessionReadOnly()) return;
      rec.writerHtml = nextHtml;
      rec.writerSetup = captureActiveWriterTabSetup();
      markActiveTabModified(state);
      updateLiveStatusBarDom(state);
    },
    (focusState) =>
      applyContextualFocusUpdate(
        state,
        "writer",
        focusState.contextualTabIds,
        focusState.shouldRaiseFirstTab,
        focusState.contextualTabIds.length === 0 && focusState.contextKind === "none" ? undefined : focusState.contextKind
      ),
    state.activeDocTabId,
    () => {
      syncDomWriterHtmlIntoRecord(state);
      pushTabUndoSnapshot(state.activeDocTabId, rec);
    }
  );
}

function computeRightStatusText(state: AppRuntimeState): string {
  const kind = getActiveComponentKind(state);
  const rec = getActiveTabRecord(state);
  const hist = getTabHistoryCounts(state.activeDocTabId);
  const histBadge = t("shell.status.undoBadge", { undo: hist.undoCount, redo: hist.redoCount });
  if (kind === "et" && rec.etState) {
    const selCoords = listSelectedCoords(rec.etState, true);
    if (selCoords.length > 1) {
      const sheet = getActiveWorksheet(rec.etState);
      const evalList = selCoords.map((coord) => evaluateCellDisplayValue(coord, sheet.cells, rec.etState));
      const aggText = formatAggregateBadgesText(computeSelectionAggregateMetrics(evalList));
      return aggText ? `${aggText} | ${histBadge}` : `${computeWorksheetSummaryText(rec.etState)} | ${histBadge}`;
    }
    return `${computeWorksheetSummaryText(rec.etState)} | ${histBadge}`;
  }
  if (kind === "writer") {
    return `${computeWriterDocumentSummary(rec.writerHtml ?? "", getActiveDocTabItem(state).title)} | ${histBadge}`;
  }
  if (kind === "wpp") {
    const totalSlides = (rec.wppSlides ?? []).length || 1;
    const curSlideNo = Math.min(totalSlides, (rec.activeSlideIndex ?? 0) + 1);
    return `${t("shell.status.wppSlideIndicator", { cur: curSlideNo, total: totalSlides })} | ${histBadge}`;
  }
  if (kind === "pdf") {
    const pdfSnap = getPdfPageStatusSnapshot();
    return `${t("shell.status.pdfPageIndicator", { cur: pdfSnap.currentPage, total: pdfSnap.totalPages })} | ${histBadge}`;
  }
  return histBadge;
}

function buildGenericZoomSliderBar(
  initialPct: number,
  minPct: number,
  maxPct: number,
  onChangePct: (nextPct: number) => void,
  onClickPct?: () => void
): HTMLElement {
  const wrap = Object.assign(document.createElement("div"), { className: "wo-statusbar-zoom" });
  const minusBtn = Object.assign(document.createElement("button"), { type: "button", className: "wo-statusbar-view-btn", textContent: "−" });
  const slider = Object.assign(document.createElement("input"), {
    type: "range",
    min: String(minPct),
    max: String(maxPct),
    step: "5",
    value: String(initialPct),
    className: "wo-statusbar-zoom-slider"
  });
  const plusBtn = Object.assign(document.createElement("button"), { type: "button", className: "wo-statusbar-view-btn", textContent: "+" });
  const pctBtn = Object.assign(document.createElement("button"), {
    type: "button",
    className: "wo-statusbar-view-btn wo-statusbar-zoom-pct",
    textContent: `${initialPct}%`
  });
  const applyVal = (next: number): void => {
    const clamped = Math.max(minPct, Math.min(maxPct, Math.round(next)));
    slider.value = String(clamped);
    pctBtn.textContent = `${clamped}%`;
    onChangePct(clamped);
  };
  minusBtn.addEventListener("click", () => applyVal(Number(slider.value) - 10));
  plusBtn.addEventListener("click", () => applyVal(Number(slider.value) + 10));
  slider.addEventListener("input", () => applyVal(Number(slider.value)));
  pctBtn.addEventListener("click", () => (onClickPct ? onClickPct() : applyVal(100)));
  wrap.append(minusBtn, slider, plusBtn, pctBtn);
  return wrap;
}

function appendEtMetricToggleChips(state: AppRuntimeState, group: HTMLElement): void {
  const metricDefs: ReadonlyArray<readonly [EtStatusMetricKey, string]> = [
    ["average", t("shell.status.etAvg")], ["count", t("shell.status.etCount")], ["numericalCount", t("shell.status.etNumCount")],
    ["min", t("shell.status.etMin")], ["max", t("shell.status.etMax")], ["sum", t("shell.status.etSum")]
  ];
  const vis = getEtStatusMetricVisibility();
  for (const [mKey, mLabel] of metricDefs) {
    const chip = Object.assign(document.createElement("button"), {
      type: "button",
      className: "wo-statusbar-view-btn",
      textContent: mLabel,
      title: t("shell.status.etToggleMetricTip", { label: mLabel })
    });
    chip.dataset.etMetricToggle = mKey;
    chip.classList.toggle("is-active", vis[mKey]);
    chip.addEventListener("click", () => { toggleEtStatusMetricVisibility(mKey); renderApp(state); });
    group.appendChild(chip);
  }
}

function buildEtStatusControls(state: AppRuntimeState): HTMLElement {
  const group = Object.assign(document.createElement("div"), { className: "wo-statusbar-views et-statusbar-tools" });
  const navBtn = Object.assign(document.createElement("button"), {
    type: "button",
    className: "wo-statusbar-view-btn",
    textContent: t("shell.status.etNavPane")
  });
  navBtn.dataset.etStatusAction = "nav-pane";
  navBtn.classList.toggle("is-active", isEtNavPaneOpen());
  navBtn.addEventListener("click", () => { toggleEtNavPaneOpen(); renderApp(state); });
  group.appendChild(navBtn);
  appendEtMetricToggleChips(state, group);
  const rec = getActiveTabRecord(state);
  if (rec.etState) {
    group.appendChild(
      buildGenericZoomSliderBar(
        getEtZoomPercent(rec.etState),
        25,
        400,
        (nextPct) => { setEtZoomPercent(rec.etState!, nextPct); renderApp(state); },
        () => openEtZoomDialog(rec.etState!, () => renderApp(state))
      )
    );
  }
  return group;
}

function buildWppStatusControls(state: AppRuntimeState): HTMLElement {
  const rec = getActiveTabRecord(state);
  const group = Object.assign(document.createElement("div"), { className: "wo-statusbar-views" });
  const curMode = getWppViewMode();
  const normalBtn = Object.assign(document.createElement("button"), { type: "button", className: "wo-statusbar-view-btn", textContent: t("shell.status.wppNormalView") });
  normalBtn.classList.toggle("is-active", curMode === "normal");
  normalBtn.addEventListener("click", () => { setWppViewMode("normal"); renderApp(state); });
  const sorterBtn = Object.assign(document.createElement("button"), { type: "button", className: "wo-statusbar-view-btn", textContent: t("shell.status.wppSorterView") });
  sorterBtn.classList.toggle("is-active", curMode === "sorter");
  sorterBtn.addEventListener("click", () => { setWppViewMode("sorter"); renderApp(state); });
  const playBtn = Object.assign(document.createElement("button"), { type: "button", className: "wo-statusbar-view-btn", textContent: t("shell.status.wppPlayShow") });
  playBtn.addEventListener("click", () => launchSlideShowPresenterOverlay(rec.wppSlides ?? [], rec.activeSlideIndex ?? 0));
  group.append(
    normalBtn,
    sorterBtn,
    playBtn,
    buildGenericZoomSliderBar(getWppZoomPercent(), 25, 400, (pct) => { setWppZoomPercent(pct); })
  );
  return group;
}

function buildPdfStatusControls(state: AppRuntimeState): HTMLElement {
  const rec = getActiveTabRecord(state);
  const syncPdf = (): void => { rec.pdfState = capturePdfTabSnapshot(rec.pdfState?.blobUrl); };
  const group = Object.assign(document.createElement("div"), { className: "wo-statusbar-views" });
  const prevBtn = Object.assign(document.createElement("button"), { type: "button", className: "wo-statusbar-view-btn", textContent: t("shell.status.pdfPrevPage") });
  prevBtn.addEventListener("click", () => { applyCommandToPdfZoom(rec.pdfZoom ?? DEFAULT_PDF_ZOOM, "Start_Previous"); syncPdf(); renderApp(state); });
  const nextBtn = Object.assign(document.createElement("button"), { type: "button", className: "wo-statusbar-view-btn", textContent: t("shell.status.pdfNextPage") });
  nextBtn.addEventListener("click", () => { applyCommandToPdfZoom(rec.pdfZoom ?? DEFAULT_PDF_ZOOM, "Start_NextPage"); syncPdf(); renderApp(state); });
  group.append(
    prevBtn,
    nextBtn,
    buildGenericZoomSliderBar(rec.pdfZoom ?? DEFAULT_PDF_ZOOM, 25, 400, (pct) => { syncPdf(); rec.pdfZoom = pct; renderApp(state); })
  );
  return group;
}

function updateLiveStatusBarDom(state: AppRuntimeState): void {
  const spans = document.querySelectorAll(".wo-statusbar span");
  if (spans[0]) spans[0].textContent = state.lastCommandStatus;
  if (spans[1]) spans[1].textContent = computeRightStatusText(state);
}

function buildStatusBarElement(state: AppRuntimeState): HTMLElement {
  const bar = document.createElement("footer");
  bar.className = "wo-statusbar";
  const left = document.createElement("span");
  left.textContent = state.lastCommandStatus;
  const right = document.createElement("span");
  right.textContent = computeRightStatusText(state);
  const activeKind = getActiveComponentKind(state);
  if (activeKind === "writer") {
    right.style.cursor = "pointer";
    right.title = t("shell.status.wordCountTip");
    right.addEventListener("click", () => applyCommandToWriterPage("WordCount"));
  }
  bar.append(left, right);
  if (activeKind === "writer") bar.appendChild(buildWriterViewSwitch(state));
  else if (activeKind === "et") bar.appendChild(buildEtStatusControls(state));
  else if (activeKind === "wpp") bar.appendChild(buildWppStatusControls(state));
  else if (activeKind === "pdf") bar.appendChild(buildPdfStatusControls(state));
  return bar;
}

let unsubscribeStatusZoom: (() => void) | null = null;

function buildWriterZoomStatusGroup(): HTMLElement {
  unsubscribeStatusZoom?.();
  const wrap = document.createElement("div");
  wrap.className = "wo-statusbar-zoom";
  const initialPct = getWriterZoomSnapshot().percent;
  const minusBtn = Object.assign(document.createElement("button"), {
    type: "button",
    className: "wo-statusbar-view-btn",
    textContent: "−",
    title: t("shell.status.zoomOutTip")
  });
  const slider = Object.assign(document.createElement("input"), {
    type: "range",
    min: "10",
    max: "500",
    step: "5",
    value: String(initialPct)
  });
  slider.className = "wo-statusbar-zoom-slider";
  const plusBtn = Object.assign(document.createElement("button"), {
    type: "button",
    className: "wo-statusbar-view-btn",
    textContent: "+",
    title: t("shell.status.zoomInTip")
  });
  const pctBtn = Object.assign(document.createElement("button"), {
    type: "button",
    className: "wo-statusbar-view-btn wo-statusbar-zoom-pct",
    textContent: `${initialPct}%`,
    title: t("shell.status.zoomPercentTip")
  });
  minusBtn.addEventListener("click", () => setWriterZoomPercentDirect(Number(slider.value) - 10));
  plusBtn.addEventListener("click", () => setWriterZoomPercentDirect(Number(slider.value) + 10));
  slider.addEventListener("input", () => setWriterZoomPercentDirect(Number(slider.value)));
  pctBtn.addEventListener("click", () => openWriterZoomModalFromStatusBar());
  unsubscribeStatusZoom = subscribeWriterZoomChange((snap) => {
    slider.value = String(snap.percent);
    pctBtn.textContent = `${snap.percent}%`;
  });
  wrap.append(minusBtn, slider, plusBtn, pctBtn);
  return wrap;
}

/** 状态栏视图按钮与缩放控制（不使用 span，避免与 updateLiveStatusBarDom 的下标冲突）。 */
function buildWriterViewSwitch(state: AppRuntimeState): HTMLElement {
  const group = Object.assign(document.createElement("div"), { className: "wo-statusbar-views" });
  const modes: Array<[WriterViewMode, string, string]> = [
    ["page", t("shell.status.viewPage"), t("shell.status.viewPageTip")],
    ["web", t("shell.status.viewWeb"), t("shell.status.viewWebTip")]
  ];
  for (const [mode, label, tipText] of modes) {
    const btn = Object.assign(document.createElement("button"), {
      type: "button", className: "wo-statusbar-view-btn", textContent: label, title: tipText
    });
    btn.dataset.woViewMode = mode;
    btn.classList.toggle("is-active", getWriterViewMode() === mode);
    btn.addEventListener("click", () => { setWriterViewMode(mode); updateLiveStatusBarDom(state); });
    group.appendChild(btn);
  }
  const outlineBtn = Object.assign(document.createElement("button"), {
    type: "button", className: "wo-statusbar-view-btn", textContent: t("shell.status.viewOutline"), title: t("shell.status.viewOutlineTip")
  });
  outlineBtn.dataset.woStatusAction = "outline";
  outlineBtn.addEventListener("click", () => {
    toggleWriterOutlineFromStatusBar();
    outlineBtn.classList.toggle("is-active", Boolean(document.getElementById("wo-writer-active-page")?.classList.contains("wo-outline-mode")));
  });
  const eyeBtn = Object.assign(document.createElement("button"), {
    type: "button", className: "wo-statusbar-view-btn", textContent: t("shell.status.viewEyeCare"), title: t("shell.status.viewEyeCareTip")
  });
  eyeBtn.dataset.woStatusAction = "eyecare";
  eyeBtn.classList.toggle("is-active", isWriterEyeCareEnabled());
  eyeBtn.addEventListener("click", () => { toggleWriterEyeCareFromStatusBar(); eyeBtn.classList.toggle("is-active", isWriterEyeCareEnabled()); });
  group.append(outlineBtn, eyeBtn, buildWriterZoomStatusGroup());
  return group;
}

function dispatchComponentQatCommand(state: AppRuntimeState, activeKind: WoComponentKind, cmdId: string): void {
  const isPureBrowse = activeKind === "writer"
    ? isPureWriterBrowseCommand(cmdId)
    : isPureNonWriterBrowseCommand(activeKind, cmdId);
  if (hasActiveDocSpaceEditorSession()) {
    const roleCheck = checkActiveEditorCommandAllowed(activeKind, cmdId, isPureBrowse);
    if (!roleCheck.allowed) {
      showCommandExecutionToast(roleCheck.toastMessage || t("docspace.editor.readOnlyBadge"));
      return;
    }
  } else if (!isPureBrowse && blockIfDocSpaceReadOnly()) {
    return;
  }
  syncDomWriterHtmlIntoRecord(state);
  const rec = getActiveTabRecord(state);
  if (!isPureBrowse && activeKind !== "pdf") {
    pushTabUndoSnapshot(state.activeDocTabId, rec);
  }
  let didMutate = !isPureBrowse;
  if (activeKind === "et" && rec.etState) {
    applyCommandToEtSpreadsheet(rec.etState, cmdId, undefined, cmdId);
  } else if (activeKind === "writer") {
    const handled = applyCommandToWriterPage(cmdId, undefined, cmdId);
    if (handled && !isPureBrowse) {
      syncDomWriterHtmlIntoRecord(state);
      markActiveTabModified(state);
    }
    updateLiveStatusBarDom(state);
    return;
  } else if (activeKind === "wpp") {
    rec.activeSlideIndex = applyCommandToWppSlides(rec.wppSlides ?? [], rec.activeSlideIndex ?? 0, cmdId, undefined, cmdId);
  } else if (activeKind === "pdf") {
    didMutate = applyPdfCommandAndCheckMutated(state, rec, cmdId, cmdId);
  } else {
    showCommandExecutionToast(t("shell.status.qatTriggered", { cmdId }));
    return;
  }
  if (didMutate) markActiveTabModified(state);
  renderApp(state);
}

function handleQatCommandTrigger(state: AppRuntimeState, cmdId: string): void {
  const lower = cmdId.toLowerCase();
  const activeKind = getActiveComponentKind(state);
  if (lower === "undo") {
    if (!blockIfDocSpaceReadOnly()) triggerActiveTabUndo(state);
  } else if (lower === "redo") {
    if (!blockIfDocSpaceReadOnly()) triggerActiveTabRedo(state);
  } else if (lower === "touchuimode") handleTouchUiModeToggle(state);
  else if (lower.includes("pdf")) void exportActiveWriterPdf(state);
  else if (lower.includes("print")) triggerActiveComponentPrintPreview(state);
  else if (lower.includes("save")) {
    executeExplicitSaveCommand(state);
  } else dispatchComponentQatCommand(state, activeKind, cmdId);
}

function executeExplicitSaveCommand(state: AppRuntimeState): void {
  if (blockIfDocSpaceReadOnly()) return;
  if (autosaveTimerId) {
    window.clearTimeout(autosaveTimerId);
    autosaveTimerId = 0;
  }
  syncDomWriterHtmlIntoRecord(state);
  if (hasActiveDocSpaceEditorSession()) {
    void triggerActiveDocSpaceSave(false)
      .then(() => {
        getActiveDocTabItem(state).isModified = false;
        state.lastCommandStatus = t("docspace.editor.savedToCloudToast");
        renderApp(state);
      })
      .catch((err: unknown) => {
        notifyDocSpaceSaveFailure(state, err);
      });
    return;
  }
  void saveWorkspaceToIndexedDb({
    savedAtIso: new Date().toISOString(),
    activeDocTabId: state.activeDocTabId,
    docTabs: state.docTabs,
    recordsByTabId: state.recordsByTabId
  })
    .then(() => {
      getActiveDocTabItem(state).isModified = false;
      showCommandExecutionToast(t("shell.status.savedIdb"));
      renderApp(state);
    })
    .catch((err: unknown) => {
      const detail = err instanceof Error ? err.message : String(err);
      showCommandExecutionToast(`${t("docspace.admin.operationFailed")}: ${detail}`);
    });
}

function createComponentTabFromHeader(state: AppRuntimeState, chosenKind?: WoComponentKind): void {
  const curKind = chosenKind ?? getActiveComponentKind(state);
  const creatableKind: WoComponentKind = curKind === "et" || curKind === "wpp" ? curKind : "writer";
  const nextIndex = state.docTabs.length + 1;
  const nextTitle =
    creatableKind === "et"
      ? t("shell.tabs.newEt", { index: nextIndex })
      : creatableKind === "wpp"
        ? t("shell.tabs.newWpp", { index: nextIndex })
        : t("shell.tabs.newWriter", { index: nextIndex });
  createAndSwitchToNewTab(state, creatableKind, nextTitle);
  renderApp(state);
}

export function closeOtherUnmodifiedDocTabs(state: AppRuntimeState, keepId: string): void {
  activeRuntimeStateForBlobCheck = state;
  const prevActiveId = state.activeDocTabId;
  const prevKind = getActiveComponentKind(state);
  syncDomWriterHtmlIntoRecord(state);
  if (prevActiveId !== keepId) {
    cleanupLeavingComponentResources(prevKind);
  }
  const dirtyOthers = state.docTabs.filter((item) => item.tabId !== keepId && item.isModified).length;
  const closingIds = new Set(
    state.docTabs.filter((item) => item.tabId !== keepId && !item.isModified).map((item) => item.tabId)
  );
  for (const tabItem of state.docTabs) {
    if (closingIds.has(tabItem.tabId)) {
      revokeTabWriterBlobUrlsIfOwned(state, tabItem.tabId, closingIds);
      revokeTabPdfBlobUrlIfOwned(state, tabItem.tabId, closingIds);
      clearTabHistory(tabItem.tabId);
      delete state.recordsByTabId[tabItem.tabId];
    }
  }
  state.docTabs = state.docTabs.filter((item) => item.tabId === keepId || item.isModified);
  state.activeDocTabId = keepId;
  restoreActiveTabRuntimeState(state);
  scheduleWorkspaceAutosave(state);
  if (dirtyOthers > 0) showCommandExecutionToast(t("shell.status.otherTabsUnsavedWarn", { count: dirtyOthers }));
  renderApp(state);
}

function mountObservedDocSpaceCollabSlot(state: AppRuntimeState, slotEl: HTMLElement): void {
  activeCollabSlotObserver?.disconnect();
  activeCollabSlotObserver = null;
  mountActiveDocSpaceHeaderSlot(slotEl);
  if (typeof MutationObserver !== "undefined") {
    const observer = new MutationObserver(() => refreshRibbonMountInPlace(state));
    observer.observe(slotEl, { childList: true });
    activeCollabSlotObserver = observer;
  }
}

function buildHeaderAndRibbonSection(
  state: AppRuntimeState,
  shellContainer: HTMLElement
): void {
  const kind = getActiveComponentKind(state);
  const ribbonShell = getRibbonShellForKind(state.bundle, kind);
  const qatItems = kind === "et" ? resolveEtQuickAccessToolbarItems(ribbonShell.quickAccessToolbar) : ribbonShell.quickAccessToolbar;
  shellContainer.appendChild(
    renderShellHeader(state.docTabs, state.activeDocTabId, qatItems, state.isMacroDrawerOpen, {
      onSelectDocTab: (tabId) => switchDocTabWithSetupSync(state, tabId),
      onCloseDocTab: (tabId) => closeDocTabWithDirtyGuard(state, tabId),
      onSaveDocTab: () => executeExplicitSaveCommand(state),
      onCloseOtherDocTabs: (keepId) => closeOtherUnmodifiedDocTabs(state, keepId),
      onCreateNewComponentTab: (chosenKind) => createComponentTabFromHeader(state, chosenKind),
      onToggleMacroDrawer: () => {
        if (!state.isMacroDrawerOpen && blockIfMacroFullEditDenied()) return;
        state.isMacroDrawerOpen = !state.isMacroDrawerOpen;
        renderApp(state);
      },
      onTriggerQatCommand: (cmdId) => handleQatCommandTrigger(state, cmdId),
      isOuterDocSpaceMode: hasMountedDocSpaceWorkspace(),
      isDocSpaceEditorSession: hasActiveDocSpaceEditorSession(),
      isDocSpaceReadOnly: isDocSpaceSessionReadOnly(),
      onMountDocSpaceCollabSlot: (slot) => mountObservedDocSpaceCollabSlot(state, slot),
      onOpenDocSpace: () => {
        void closeActiveDocSpaceEditorSession(true).then((wasClosed) => { if (!wasClosed) openDocSpaceWorkspace(); });
      }
    })
  );
  shellContainer.appendChild(buildRibbonSectionElement(state, kind));
}

export function switchDocTabWithSetupSync(state: AppRuntimeState, targetTabId: string): void {
  activeRuntimeStateForBlobCheck = state;
  closeWriterFloatingOverlays();
  purgeResidualWriterOverlayDom();
  if (state.activeDocTabId === targetTabId) {
    renderApp(state);
    return;
  }
  const prevKind = getActiveComponentKind(state);
  syncDomWriterHtmlIntoRecord(state);
  cleanupLeavingComponentResources(prevKind);
  state.activeDocTabId = targetTabId;
  restoreActiveTabRuntimeState(state);
  renderApp(state);
}

function ensureFallbackWriterTabWhenEmpty(state: AppRuntimeState): boolean {
  if (state.docTabs.length > 0) return false;
  nextTabAllocationSeq += 1;
  const freshId = `doc-writer-${Date.now()}-${nextTabAllocationSeq}`;
  state.docTabs.push({ tabId: freshId, title: t("shell.tabs.newWriter", { index: 1 }), kind: "writer", isModified: false });
  ensureTabRecord(state, freshId, "writer");
  state.activeDocTabId = freshId;
  restoreActiveTabRuntimeState(state);
  scheduleWorkspaceAutosave(state);
  renderApp(state);
  if (hasMountedDocSpaceWorkspace()) {
    openDocSpaceWorkspace();
  }
  return true;
}

export function performCloseTabNow(state: AppRuntimeState, tabId: string): void {
  activeRuntimeStateForBlobCheck = state;
  const closingTab = state.docTabs.find((item) => item.tabId === tabId);
  syncDomWriterHtmlIntoRecord(state);
  if (state.activeDocTabId === tabId) {
    cleanupLeavingComponentResources(closingTab?.kind);
  }
  if (!isDocSpaceManagedTab(tabId)) {
    revokeTabWriterBlobUrlsIfOwned(state, tabId);
    revokeTabPdfBlobUrlIfOwned(state, tabId);
  }
  clearTabHistory(tabId);
  state.docTabs = state.docTabs.filter((item) => item.tabId !== tabId);
  delete state.recordsByTabId[tabId];
  if (ensureFallbackWriterTabWhenEmpty(state)) return;
  if (state.activeDocTabId === tabId) {
    state.activeDocTabId = state.docTabs[0]?.tabId ?? "doc-wo-1";
  }
  restoreActiveTabRuntimeState(state);
  scheduleWorkspaceAutosave(state);
  renderApp(state);
}

function exportSpecificTabBeforeClose(state: AppRuntimeState, targetTab: DocumentTabItem): void {
  if (state.activeDocTabId === targetTab.tabId) syncDomWriterHtmlIntoRecord(state);
  const rec = ensureTabRecord(state, targetTab.tabId, targetTab.kind);
  const baseTitle = targetTab.title.replace(/\.[^.]+$/, "");
  if (targetTab.kind === "writer") {
    const isCurrentActiveWriter = state.activeDocTabId === targetTab.tabId && getActiveComponentKind(state) === "writer";
    const activePageEl = isCurrentActiveWriter && typeof document !== "undefined" ? document.getElementById("wo-writer-active-page") : null;
    const wrappedHtml = wrapWriterHtmlWithHeadingOutlineSpec(rec.writerHtml || "<p></p>", activePageEl, rec.writerUiExtra?.headingOutlineSpec);
    const bytes = exportWriterDocToDocxBytes(wrappedHtml, resolveWriterRecordExportOpts(rec, isCurrentActiveWriter));
    downloadBinaryAsFile(bytes, "application/vnd.openxmlformats-officedocument.wordprocessingml.document", `${baseTitle}.docx`);
  } else if (targetTab.kind === "et") {
    const et = rec.etState ?? createInitialEtState();
    const wbProt = (et as EtSpreadsheetState & { workbookProtection?: unknown }).workbookProtection;
    const etBytes = exportEtSheetsToXlsxBytes(et.sheets, et.definedNames, {
      isBookProtected: Boolean(et.isBookProtected),
      ...(wbProt ? { workbookProtection: wbProt } : {})
    } as Parameters<typeof exportEtSheetsToXlsxBytes>[2]);
    downloadBinaryAsFile(etBytes, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", `${baseTitle}.xlsx`);
  } else if (targetTab.kind === "wpp") {
    const isCurrentActiveWpp = state.activeDocTabId === targetTab.tabId && getActiveComponentKind(state) === "wpp";
    const wppBytes = exportWppRecordSlidesWithIsolatedMaster(rec, isCurrentActiveWpp);
    downloadBinaryAsFile(wppBytes, "application/vnd.openxmlformats-officedocument.presentationml.presentation", `${baseTitle}.pptx`);
  } else if (targetTab.kind === "pdf") {
    const rawPdfBase = hasActiveDocSpaceEditorSession() ? (getActiveDocSpaceOriginalPdfBytes() ?? rec.rawPdfBytes) : rec.rawPdfBytes;
    downloadBinaryAsFile(exportPdfTabBytesWithActiveVdrWatermark(rec.pdfState, rawPdfBase), "application/pdf", `${baseTitle}.pdf`);
  }
}

function closeDocTabWithDirtyGuard(state: AppRuntimeState, tabId: string): void {
  const targetTab = state.docTabs.find((item) => item.tabId === tabId);
  const isDocSpaceTab = isDocSpaceManagedTab(tabId) || hasActiveDocSpaceEditorSession();
  if (isDocSpaceTab) {
    syncDomWriterHtmlIntoRecord(state);
    void closeActiveDocSpaceEditorSession(true);
    return;
  }
  if (!targetTab?.isModified || typeof document === "undefined") {
    if (hasMountedDocSpaceWorkspace() && state.docTabs.length <= 1) {
      cleanupLeavingComponentResources(targetTab?.kind);
      revokeTabWriterBlobUrlsIfOwned(state, tabId);
      revokeTabPdfBlobUrlIfOwned(state, tabId);
      clearTabHistory(tabId);
      openDocSpaceWorkspace();
    } else {
      performCloseTabNow(state, tabId);
    }
    return;
  }
  document.getElementById("wo-dirty-close-modal")?.remove();
  const modal = Object.assign(document.createElement("div"), { id: "wo-dirty-close-modal", className: "wo-modal-backdrop" });
  const titleStr = escapeShellModalHtml(t("shell.overlays.dirtyCloseTitle", { title: targetTab.title }));
  const descStr = escapeShellModalHtml(t("shell.overlays.dirtyCloseDesc"));
  modal.innerHTML = `<div class="wo-modal-dialog" style="width:360px;padding:18px;"><h4 style="margin:0 0 10px;font-size:14px;">${titleStr}</h4><p style="font-size:12px;color:#475569;margin:0 0 16px;">${descStr}</p><div style="display:flex;justify-content:flex-end;gap:8px;"><button id="wo-dc-cancel" class="shell-action-pill">${escapeShellModalHtml(t("shell.common.cancel"))}</button><button id="wo-dc-discard" class="shell-action-pill">${escapeShellModalHtml(t("shell.overlays.dirtyCloseDiscard"))}</button><button id="wo-dc-save" class="shell-action-pill" style="background:#2563eb;color:#fff;border-color:#2563eb;">${escapeShellModalHtml(t("shell.overlays.dirtyCloseSave"))}</button></div></div>`;
  document.body.appendChild(modal);
  modal.querySelector("#wo-dc-cancel")?.addEventListener("click", () => modal.remove());
  modal.querySelector("#wo-dc-discard")?.addEventListener("click", () => {
    modal.remove();
    performCloseTabNow(state, tabId);
  });
  modal.querySelector("#wo-dc-save")?.addEventListener("click", () => {
    modal.remove();
    targetTab.isModified = false;
    exportSpecificTabBeforeClose(state, targetTab);
    performCloseTabNow(state, tabId);
  });
}

function triggerFindReplaceShortcut(state: AppRuntimeState, kind: WoComponentKind, keyLower: string): void {
  if (kind === "writer") {
    const page = document.getElementById("wo-writer-active-page");
    if (page) openWriterFindBarAndFocus(page, keyLower === "g" ? "goto" : keyLower === "h" ? "replace" : "find");
  } else if (kind === "et") {
    if (keyLower === "g") {
      const etState = getActiveTabRecord(state).etState;
      if (etState) applyCommandToEtSpreadsheet(etState, "GoTo");
    } else {
      openEtFindBarAndFocus();
    }
  } else if (kind === "wpp") {
    openWppFindBarAndFocus();
  } else if (kind === "pdf") {
    if (keyLower === "g" && typeof document !== "undefined") {
      const pageInput = document.querySelector<HTMLInputElement>(".ribbon-inline-pdf-page input");
      if (pageInput) {
        pageInput.focus();
        pageInput.select();
        return;
      }
    }
    openPdfFindBarAndFocus();
  }
}

export function checkWriterShortcutAllowedByPolicy(cmdId: string): { allowed: boolean; isPureBrowse: boolean } {
  const norm = cmdId.trim().toLowerCase();
  const isPrintPreviewCmd = norm === "printpreview" || norm === "fileprintpreview";
  if (isPrintPreviewCmd && !canActiveEditorPrint()) {
    showCommandExecutionToast(t("docspace.editor.copyBlockedToast"));
    return { allowed: false, isPureBrowse: true };
  }
  const isPureBrowseCommand = isPrintPreviewCmd || isPureWriterBrowseCommand(norm);
  const gate = checkActiveEditorCommandAllowed("writer", cmdId, isPureBrowseCommand);
  if (!gate.allowed) {
    showCommandExecutionToast(gate.toastMessage || t("docspace.editor.readOnlyBadge"));
    return { allowed: false, isPureBrowse: isPureBrowseCommand };
  }
  return { allowed: true, isPureBrowse: isPureBrowseCommand };
}

function triggerWriterShortcutCommand(state: AppRuntimeState, cmdId: string, payload?: string): boolean {
  const verdict = checkWriterShortcutAllowedByPolicy(cmdId);
  if (!verdict.allowed) return false;
  syncDomWriterHtmlIntoRecord(state);
  if (!verdict.isPureBrowse) {
    pushTabUndoSnapshot(state.activeDocTabId, getActiveTabRecord(state));
  }
  const isHandled = applyCommandToWriterPage(cmdId, payload, cmdId);
  if (isHandled && !verdict.isPureBrowse) {
    syncDomWriterHtmlIntoRecord(state);
    markActiveTabModified(state);
  }
  updateLiveStatusBarDom(state);
  return isHandled;
}

function dispatchGlobalWriterShortcut(ev: KeyboardEvent, state: AppRuntimeState): boolean {
  if (getActiveComponentKind(state) !== "writer") return false;
  if (ev.key === "Escape" && isWriterFormatPainterActive()) {
    ev.preventDefault();
    clearFormatPainterState();
    return true;
  }
  return handleWriterExtendedShortcut(ev, {
    triggerCommand: (cmdId, payload) => triggerWriterShortcutCommand(state, cmdId, payload),
    applyBrushPaste: () => {
      const brushGate = checkActiveEditorCommandAllowed("writer", "FormatPainter", false);
      if (!brushGate.allowed) {
        showCommandExecutionToast(brushGate.toastMessage || t("docspace.editor.readOnlyBadge"));
        clearFormatPainterState();
        return false;
      }
      const page = document.getElementById("wo-writer-active-page");
      if (!page) return false;
      return applyWriterFormatPainterIfActive(page, () => {
        syncDomWriterHtmlIntoRecord(state);
        markActiveTabModified(state);
        updateLiveStatusBarDom(state);
      });
    }
  });
}

function isStandaloneInputUndoTarget(target: EventTarget | null): boolean {
  const el = target instanceof HTMLElement ? target : null;
  if (!el) return false;
  if (el.tagName === "INPUT") return true;
  return el.tagName === "TEXTAREA" && !el.classList.contains("wo-typo-input");
}

function handleFileAndPrintModShortcuts(ev: KeyboardEvent, state: AppRuntimeState, keyLower: string): boolean {
  if (ev.shiftKey || ev.altKey) return false;
  if (keyLower === "o") {
    ev.preventDefault();
    if (hasActiveDocSpaceEditorSession()) {
      showCommandExecutionToast(t("docspace.editor.backToSpaceBtn"));
      return true;
    }
    triggerLocalFileImport(state);
    return true;
  }
  if (keyLower === "p") {
    ev.preventDefault();
    triggerActiveComponentPrintPreview(state);
    return true;
  }
  if (keyLower === "w" && !hasActiveDocSpaceEditorSession() && state.docTabs.length > 1) {
    ev.preventDefault();
    closeDocTabWithDirtyGuard(state, state.activeDocTabId);
    return true;
  }
  if (keyLower === "n") {
    ev.preventDefault();
    if (hasActiveDocSpaceEditorSession()) {
      showCommandExecutionToast(t("docspace.editor.backToSpaceBtn"));
      return true;
    }
    createComponentTabFromHeader(state);
    return true;
  }
  return false;
}

function tryHandleTabCycleShortcut(ev: KeyboardEvent, state: AppRuntimeState): boolean {
  if (ev.key !== "Tab" || ev.altKey || hasActiveDocSpaceEditorSession() || state.docTabs.length <= 1) return false;
  ev.preventDefault();
  const total = state.docTabs.length;
  const curIdx = state.docTabs.findIndex((tab) => tab.tabId === state.activeDocTabId);
  const nextIdx = curIdx < 0 ? 0 : (curIdx + (ev.shiftKey ? -1 : 1) + total) % total;
  const nextTab = state.docTabs[nextIdx];
  if (nextTab) switchDocTabWithSetupSync(state, nextTab.tabId);
  return true;
}

function handleSaveModShortcuts(ev: KeyboardEvent, state: AppRuntimeState, keyLower: string): boolean {
  if (keyLower !== "s" || ev.altKey) return false;
  ev.preventDefault();
  if (ev.shiftKey) {
    openSaveAsDialogModal(state);
    return true;
  }
  executeExplicitSaveCommand(state);
  return true;
}

function handleFunctionKeyShortcuts(ev: KeyboardEvent, state: AppRuntimeState): boolean {
  if (ev.key === "F9" && !ev.ctrlKey && !ev.metaKey && !ev.altKey && !ev.shiftKey && getActiveComponentKind(state) === "et") {
    ev.preventDefault();
    bumpEtCalcEpoch();
    renderApp(state);
    showCommandExecutionToast(t("shell.status.ready"));
    return true;
  }
  if (ev.key === "F1" && (ev.ctrlKey || ev.metaKey) && !ev.altKey && !ev.shiftKey) {
    ev.preventDefault();
    toggleRibbonCollapsed();
    return true;
  }
  return false;
}

function handleCommonModShortcut(ev: KeyboardEvent, state: AppRuntimeState): boolean {
  if (handleFunctionKeyShortcuts(ev, state)) return true;
  if (!ev.metaKey && !ev.ctrlKey) return false;
  const keyLower = ev.key.toLowerCase();
  if (ev.altKey && ev.code === "KeyP") {
    const activeKind = getActiveComponentKind(state);
    if (activeKind === "writer" || activeKind === "et") {
      ev.preventDefault();
      triggerActiveComponentPrintPreview(state);
      return true;
    }
  }
  if ((keyLower === "z" || keyLower === "y") && !ev.altKey) {
    if (isStandaloneInputUndoTarget(ev.target)) return false;
    ev.preventDefault();
    if (blockIfDocSpaceReadOnly()) return true;
    if (keyLower === "y" || ev.shiftKey) triggerActiveTabRedo(state);
    else triggerActiveTabUndo(state);
    return true;
  }
  if (tryHandleTabCycleShortcut(ev, state)) return true;
  if (handleSaveModShortcuts(ev, state, keyLower)) return true;
  if (handleFileAndPrintModShortcuts(ev, state, keyLower)) return true;
  if ((keyLower === "f" || keyLower === "h" || keyLower === "g") && !ev.shiftKey && !ev.altKey) {
    const activeKind = getActiveComponentKind(state);
    if (keyLower === "g" && activeKind === "wpp") return false;
    ev.preventDefault();
    if (keyLower === "h") {
      if (blockIfDocSpaceReadOnly()) return true;
      if (getActiveEditorGranularRole() !== "full_edit") {
        showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
        return true;
      }
    }
    triggerFindReplaceShortcut(state, activeKind, keyLower);
    return true;
  }
  return false;
}

function extractAiEventPayloadParts(detail: unknown): { plainText: string; htmlMarkup: string } {
  if (typeof detail === "string") {
    return { plainText: detail.trim(), htmlMarkup: "" };
  }
  if (!detail || typeof detail !== "object") {
    return { plainText: "", htmlMarkup: "" };
  }
  const bag = detail as Record<string, unknown>;
  const htmlMarkup = typeof bag.html === "string" ? bag.html.trim() : "";
  const rawTxt =
    typeof bag.text === "string"
      ? bag.text
      : typeof bag.content === "string"
        ? bag.content
        : typeof bag.markdown === "string"
          ? bag.markdown
          : "";
  return { plainText: rawTxt.trim(), htmlMarkup };
}

function buildSafeParagraphsFromAiText(plainText: string): string {
  return plainText
    .split(/\r?\n+/)
    .filter((ln) => ln.trim().length > 0)
    .map((ln) => `<p>${ln.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")}</p>`)
    .join("");
}

const AI_MD_TABLE_SEP_RE = /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?$/;

function hasActiveSelectionInWriterPage(pageEl: HTMLElement): boolean {
  if (pageEl.getAttribute("contenteditable") === "false") return false;
  const sel = typeof window !== "undefined" ? window.getSelection() : null;
  if (sel && sel.rangeCount > 0 && sel.anchorNode && pageEl.contains(sel.anchorNode)) {
    return true;
  }
  if (pageEl.contains(document.activeElement)) {
    return true;
  }
  return Boolean(peekWriterRange(pageEl));
}

function stripInlineMarkdownSyntax(rawCell: string): string {
  return rawCell
    .replace(/\[([^\]]+)\]\((?:https?:\/\/[^\s)]+)\)/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/~~([^~]+)~~/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .trim();
}

export function parseAiStructuredMatrixForSpreadsheet(rawText: string): string[][] {
  const lines = rawText.split(/\r?\n/).filter((ln) => ln.trim().length > 0);
  if (lines.length === 0) return [];
  const hasSepRow = lines.some((ln) => AI_MD_TABLE_SEP_RE.test(ln.trim()));
  const pipeLines = lines.filter((ln) => ln.includes("|"));
  if (hasSepRow || (pipeLines.length >= 2 && pipeLines.length === lines.length)) {
    return pipeLines
      .filter((ln) => !AI_MD_TABLE_SEP_RE.test(ln.trim()))
      .map((ln) =>
        ln
          .trim()
          .replace(/^\|/, "")
          .replace(/\|$/, "")
          .split("|")
          .map((cell) => stripInlineMarkdownSyntax(cell))
      );
  }
  if (lines.some((ln) => ln.includes("\t"))) {
    return lines.map((ln) => ln.split("\t").map((cell) => stripInlineMarkdownSyntax(cell)));
  }
  return lines.map((ln) => [stripInlineMarkdownSyntax(ln)]);
}

export function stripMarkdownForSlideText(rawText: string): string {
  return rawText
    .split(/\r?\n/)
    .filter((ln) => !ln.trim().startsWith("```") && !AI_MD_TABLE_SEP_RE.test(ln.trim()))
    .map((ln) =>
      stripInlineMarkdownSyntax(
        ln
          .replace(/^\s*#{1,6}\s+/, "")
          .replace(/^\s*>\s?/, "")
          .replace(/^(\s*)[-*+]\s+\[[xX]\]\s+/, "$1☑ ")
          .replace(/^(\s*)[-*+]\s+\[ \]\s+/, "$1☐ ")
          .replace(/^(\s*)[-*+]\s+/, "$1• ")
          .replace(/^\|/, "")
          .replace(/\|$/, "")
          .replace(/\s*\|\s*/g, "  ")
      )
    )
    .filter((ln) => ln.length > 0)
    .join("\n");
}

function parseColumnLettersToZeroBasedIndex(colLetters: string): number {
  let colIdx = 0;
  const upper = colLetters.toUpperCase();
  for (let i = 0; i < upper.length; i += 1) {
    colIdx = colIdx * 26 + (upper.charCodeAt(i) - 64);
  }
  return Math.max(0, colIdx - 1);
}

export const MAX_AI_MATRIX_ROWS = 500;
export const MAX_AI_MATRIX_COLS = 64;

export function sanitizeAiSpreadsheetCellText(rawVal: string): string {
  if (rawVal.length === 0) return "";
  const trimmedLead = rawVal.trimStart();
  if (/^[=+\-@]/.test(rawVal) || /^[=+\-@]/.test(trimmedLead)) {
    return `'${rawVal}`;
  }
  return rawVal;
}

function writeSanitizedAiMatrixCells(
  sheet: EtSpreadsheetState["sheets"][number],
  sheetIndex: number,
  startRow: number,
  startCol: number,
  boundedMatrix: string[][],
  onBroadcastCell?: (sheetIdx: number, sheetName: string, coord: string, val: string) => void
): void {
  for (let i = 0; i < boundedMatrix.length; i += 1) {
    const rowCells = boundedMatrix[i]!;
    for (let j = 0; j < rowCells.length; j += 1) {
      const coord = buildCellCoordString(startRow + i, startCol + j);
      const rawCell = rowCells[j] ?? "";
      const safeVal = sanitizeAiSpreadsheetCellText(rawCell);
      sheet.cells[coord] = safeVal;
      delete sheet.externalFormulaCache?.[coord];
      if (safeVal.startsWith("'") && rawCell !== safeVal) {
        sheet.styles[coord] = { ...(sheet.styles[coord] ?? {}), quotePrefix: true };
      }
      onBroadcastCell?.(sheetIndex, sheet.sheetName, coord, safeVal);
    }
  }
}

export function applyAiMatrixToEtSpreadsheetState(
  etState: EtSpreadsheetState,
  plainText: string,
  onBroadcastCell?: (sheetIdx: number, sheetName: string, coord: string, val: string) => void
): boolean {
  const sheet = getActiveWorksheet(etState);
  const rawMatrix = parseAiStructuredMatrixForSpreadsheet(plainText);
  const boundedMatrix = rawMatrix
    .slice(0, MAX_AI_MATRIX_ROWS)
    .map((rowItem) => rowItem.slice(0, MAX_AI_MATRIX_COLS));
  const maxCols = boundedMatrix.reduce((acc, rowItem) => Math.max(acc, rowItem.length), 0);
  if (boundedMatrix.length === 0 || maxCols === 0) return false;

  const baseMatch = (etState.selectedCoord || "A1").match(/^([A-Z]+)(\d+)$/i);
  const startCol = baseMatch ? parseColumnLettersToZeroBasedIndex(baseMatch[1]!) : 0;
  const startRow = baseMatch ? Math.max(1, Number.parseInt(baseMatch[2]!, 10)) : 1;
  const targetRect = {
    minRow: startRow,
    maxRow: startRow + boundedMatrix.length - 1,
    minCol: startCol,
    maxCol: startCol + maxCols - 1
  };
  const overlappingMerges = findIntersectingMergeAnchors(sheet.merges, targetRect);
  const hasLockedMerge = Boolean(
    sheet.isProtected && overlappingMerges.some((entry) => sheet.styles?.[entry.anchorCoord]?.isLocked !== false)
  );
  if (isSheetRangeLockedByProtection(sheet, targetRect) || hasLockedMerge) {
    showCommandExecutionToast(t("et.sheets.protectedCannotModifyToast", { sheetName: sheet.sheetName }));
    return false;
  }
  stripMergesOverlappingRect(sheet, targetRect);
  writeSanitizedAiMatrixCells(sheet, etState.activeSheetIndex ?? 0, startRow, startCol, boundedMatrix, onBroadcastCell);
  return true;
}

function applyAiMatrixIntoEtState(state: AppRuntimeState, rec: PerTabDocumentRecord, plainText: string): void {
  if (!rec.etState) return;
  const didWrite = applyAiMatrixToEtSpreadsheetState(rec.etState, plainText, (sheetIndex, sheetName, coord, val) => {
    broadcastActiveDocSpaceEtCellSet(sheetIndex, sheetName, coord, val);
  });
  if (!didWrite) return;
  markActiveTabModified(state);
  renderApp(state);
}

const AI_BLOCKED_GRANULAR_ROLES = new Set([
  "strict_readonly",
  "comment_only",
  "custom_filter_only",
  "fill_forms_only"
]);

export function canInsertAiContentUnderActiveRole(
  kind: WoComponentKind
): { allowed: boolean; toastMessage?: string } {
  if (isDocSpaceSessionReadOnly()) {
    return { allowed: false, toastMessage: t("docspace.editor.readOnlyBadge") };
  }
  const roleMode = getActiveEditorGranularRole();
  if (AI_BLOCKED_GRANULAR_ROLES.has(roleMode)) {
    return { allowed: false, toastMessage: t("docspace.editor.readOnlyBadge") };
  }
  if (hasActiveDocSpaceEditorSession()) {
    const cmdVerdict = checkActiveEditorCommandAllowed(kind, "Paste", false);
    if (!cmdVerdict.allowed) {
      return { allowed: false, toastMessage: cmdVerdict.toastMessage || t("docspace.editor.readOnlyBadge") };
    }
  }
  return { allowed: true };
}

function extractPlainTextFromSanitizedHtml(safeHtml: string): string {
  if (!safeHtml) return "";
  if (typeof DOMParser !== "undefined") {
    const parsedDoc = new DOMParser().parseFromString(safeHtml, "text/html");
    return (parsedDoc.body.textContent ?? "").trim();
  }
  return safeHtml.replace(/<[^>]+>/g, " ").trim();
}

export function applyAiInsertToActiveEditor(state: AppRuntimeState, plainText: string, htmlMarkup: string): void {
  const kind = getActiveComponentKind(state);
  const roleVerdict = canInsertAiContentUnderActiveRole(kind);
  if (!roleVerdict.allowed) {
    showCommandExecutionToast(roleVerdict.toastMessage || t("docspace.editor.readOnlyBadge"));
    return;
  }
  const sanitizedHtml = htmlMarkup ? sanitizeUntrustedRichHtml(htmlMarkup).trim() : "";
  const fallbackTxt = plainText || extractPlainTextFromSanitizedHtml(sanitizedHtml);
  if (!fallbackTxt && !sanitizedHtml) return;

  syncDomWriterHtmlIntoRecord(state);
  const rec = getActiveTabRecord(state);
  pushTabUndoSnapshot(state.activeDocTabId, rec);

  if (kind === "writer") {
    const markup = sanitizedHtml || buildSafeParagraphsFromAiText(fallbackTxt);
    const pageEl = document.getElementById("wo-writer-active-page");
    if (pageEl && hasActiveSelectionInWriterPage(pageEl)) {
      insertHtmlAtActiveCaret(pageEl, markup);
      syncDomWriterHtmlIntoRecord(state);
    } else {
      rec.writerHtml = `${rec.writerHtml ?? ""}${markup}`;
      renderApp(state);
    }
    markActiveTabModified(state);
    updateLiveStatusBarDom(state);
    return;
  }
  applyAiInsertToNonWriterComponent(state, kind, rec, fallbackTxt);
}

function applyAiInsertToNonWriterComponent(
  state: AppRuntimeState,
  kind: WoComponentKind,
  rec: PerTabDocumentRecord,
  plainText: string
): void {
  if (kind === "et" && rec.etState) {
    applyAiMatrixIntoEtState(state, rec, plainText);
    return;
  }
  if (kind === "wpp" && rec.wppSlides) {
    const curSlide = rec.wppSlides[rec.activeSlideIndex ?? 0] ?? rec.wppSlides[0];
    if (curSlide) {
      const cleanText = stripMarkdownForSlideText(plainText);
      curSlide.stageLayers = curSlide.stageLayers ?? [];
      curSlide.stageLayers.push({
        layerId: `layer-ai-${Date.now()}`,
        layerKind: "textbox",
        leftPx: 84,
        topPx: 200,
        widthPx: 420,
        heightPx: 120,
        textContent: cleanText.slice(0, 480),
        fillHex: "#f8fafc",
        borderHex: "#2563eb"
      });
      markActiveTabModified(state);
      renderApp(state);
    }
    return;
  }
  if (kind === "pdf") {
    restorePdfTabSnapshot(rec.pdfState);
    const createdAnnot = addPdfFreeTextAnnotation(
      rec.pdfState?.activePageIdx ?? 0,
      0.12,
      0.24,
      stripMarkdownForSlideText(plainText).slice(0, 240)
    );
    if (!createdAnnot) return;
    rec.pdfState = capturePdfTabSnapshot(rec.pdfState?.blobUrl);
    markActiveTabModified(state);
    renderApp(state);
  }
}

function bindDocSpaceAiInsertEvent(getState: () => AppRuntimeState): void {
  if (isAiInsertListenerBound || typeof window === "undefined") return;
  isAiInsertListenerBound = true;
  const handleInsert = (ev: Event): void => {
    const customEv = ev as CustomEvent<unknown>;
    const { plainText, htmlMarkup } = extractAiEventPayloadParts(customEv.detail);
    if (!plainText && !htmlMarkup) return;
    ev.preventDefault();
    applyAiInsertToActiveEditor(getState(), plainText, htmlMarkup);
  };
  window.addEventListener("docspace:insert-ai-content", handleInsert);
  window.addEventListener("docspace:ai-insert-to-editor", handleInsert);
}

export function shouldIsolateUnderlyingEditorGlobalEvents(target?: EventTarget | null): boolean {
  if (typeof document === "undefined") return true;
  const dsShell = document.querySelector<HTMLElement>(".ds-root-shell");
  if (dsShell && !dsShell.hidden && dsShell.style.display !== "none") {
    const computedDisplay = typeof window !== "undefined" ? window.getComputedStyle(dsShell).display : "";
    if (computedDisplay !== "none") return true;
  }
  if (document.querySelector(".ds-modal-backdrop, .wo-modal-backdrop, #wo-async-modal-backdrop, #wo-wpp-presenter-overlay")) {
    return true;
  }
  const rawTarget = target ?? document.activeElement;
  const targetEl =
    rawTarget && typeof (rawTarget as Element).closest === "function"
      ? (rawTarget as Element)
      : rawTarget && (rawTarget as Node).parentElement
        ? (rawTarget as Node).parentElement
        : document.activeElement;
  return Boolean(targetEl?.closest("#ds-ai-chat-drawer"));
}

function executeGlobalWppDeckCommand(state: AppRuntimeState, cmdId: string): boolean {
  if (blockIfDocSpaceReadOnly()) return true;
  const gate = checkActiveEditorCommandAllowed("wpp", cmdId, false);
  if (!gate.allowed) {
    showCommandExecutionToast(gate.toastMessage || t("docspace.editor.readOnlyBadge"));
    return true;
  }
  const rec = getActiveTabRecord(state);
  const slides = rec.wppSlides ?? (rec.wppSlides = createInitialWppSlides());
  pushTabUndoSnapshot(state.activeDocTabId, rec);
  rec.activeSlideIndex = applyCommandToWppSlides(slides, rec.activeSlideIndex ?? 0, cmdId);
  rec.wppMasterJson = JSON.stringify(getWppSlideMasterConfig());
  markActiveTabModified(state);
  renderApp(state);
  return true;
}

function handleGlobalWppEscapeKey(
  ev: KeyboardEvent,
  state: AppRuntimeState,
  targetEl: HTMLElement | null,
  isEditingText: boolean
): boolean {
  if (isEditingText && targetEl) {
    ev.preventDefault();
    targetEl.blur();
    document.querySelector<HTMLElement>(".wpp-viewport")?.focus({ preventScroll: true });
    return true;
  }
  if (getSelectedWppLayerIds().length > 0) {
    ev.preventDefault();
    selectWppStageLayers([]);
    renderApp(state);
    return true;
  }
  return false;
}

function dispatchGlobalWppShortcut(ev: KeyboardEvent, state: AppRuntimeState): boolean {
  if (getActiveComponentKind(state) !== "wpp" || ev.defaultPrevented) return false;
  const targetEl = ev.target instanceof HTMLElement ? ev.target : null;
  const isEditingText = Boolean(targetEl && (targetEl.tagName === "INPUT" || targetEl.tagName === "TEXTAREA" || targetEl.isContentEditable));
  if (ev.key === "Escape") return handleGlobalWppEscapeKey(ev, state, targetEl, isEditingText);
  if (isEditingText) return false;
  const isMod = ev.ctrlKey || ev.metaKey;
  if (ev.altKey && !isMod && (ev.key === "F5" || ev.key === "Enter")) {
    ev.preventDefault();
    const rec = getActiveTabRecord(state);
    launchSlideShowPresenterOverlay(rec.wppSlides ?? createInitialWppSlides(), rec.activeSlideIndex ?? 0, true, false, true);
    return true;
  }
  if (!isMod && !ev.altKey && !ev.shiftKey && ev.key === "F2") {
    const selId = getSelectedWppLayerIds()[0];
    if (!selId) return false;
    ev.preventDefault();
    enterWppLayerTextEditing(selId);
    return true;
  }
  if (!isMod || ev.altKey) return false;
  const keyLow = ev.key.toLowerCase();
  if ((keyLow === "m" && !ev.shiftKey) || (keyLow === "n" && ev.shiftKey)) {
    ev.preventDefault();
    return executeGlobalWppDeckCommand(state, "NewSlide");
  }
  if (keyLow === "d" && ev.shiftKey) {
    ev.preventDefault();
    return executeGlobalWppDeckCommand(state, "DuplicateSlide");
  }
  if (keyLow === "g") {
    ev.preventDefault();
    if (!ev.shiftKey && getSelectedWppLayerIds().length < 2) return true;
    return executeGlobalWppDeckCommand(state, ev.shiftKey ? "Ungroup" : "Group");
  }
  return false;
}

function resolveGlobalPdfModCommand(ev: KeyboardEvent): string | null {
  if (!(ev.ctrlKey || ev.metaKey) || ev.altKey) return null;
  if (ev.shiftKey) {
    if (ev.key === "+" || ev.key === "=" || ev.code === "Equal") return "clockwise";
    if (ev.key === "-" || ev.key === "_" || ev.code === "Minus") return "counterclockwise";
    return null;
  }
  if (ev.key === "0" || ev.code === "Digit0") return "fitpage";
  if (ev.key === "1" || ev.code === "Digit1") return "actualsize";
  if (ev.key === "2" || ev.code === "Digit2") return "fitwidth";
  if (ev.key === "+" || ev.key === "=" || ev.code === "Equal") return "zoomin";
  if (ev.key === "-" || ev.code === "Minus") return "zoomout";
  return null;
}

function dispatchGlobalPdfShortcut(ev: KeyboardEvent, state: AppRuntimeState): boolean {
  if (getActiveComponentKind(state) !== "pdf" || ev.defaultPrevented) return false;
  const targetEl = ev.target instanceof HTMLElement ? ev.target : null;
  if (targetEl?.tagName === "INPUT" || targetEl?.tagName === "TEXTAREA") return false;
  const pdfCmd = resolveGlobalPdfModCommand(ev);
  if (!pdfCmd) return false;
  ev.preventDefault();
  const isMutating = pdfCmd === "clockwise" || pdfCmd === "counterclockwise";
  const rec = getActiveTabRecord(state);
  const prevZoom = rec.pdfZoom ?? DEFAULT_PDF_ZOOM;
  if (isMutating && getActiveEditorGranularRole() !== "full_edit") {
    applyCommandToPdfZoom(prevZoom, pdfCmd, pdfCmd);
    return true;
  }
  if (isMutating) {
    rec.pdfState = capturePdfTabSnapshot(rec.pdfState?.blobUrl);
    pushTabUndoSnapshot(state.activeDocTabId, rec);
  }
  const nextZoom = isMutating
    ? runWithSuppressedPdfBeforeMutate(() => applyCommandToPdfZoom(prevZoom, pdfCmd, pdfCmd))
    : applyCommandToPdfZoom(prevZoom, pdfCmd, pdfCmd);
  rec.pdfZoom = nextZoom;
  rec.pdfState = capturePdfTabSnapshot(rec.pdfState?.blobUrl);
  if (isMutating) markActiveTabModified(state);
  renderApp(state);
  document.querySelector<HTMLElement>(".wpp-viewport")?.focus({ preventScroll: true });
  return true;
}

async function executeEnhancerPaletteCommand(state: AppRuntimeState, rec: PerTabDocumentRecord, cmdId: string): Promise<boolean> {
  const enhancerIds = new Set(["templategallery", "snapshottimeline", "redactsensitive", "officialformat", "sheetprofiler"]);
  if (!enhancerIds.has(cmdId)) return false;
  const enh = await import("./engines/ProductExperienceEnhancer");
  if (cmdId === "templategallery") {
    enh.openDocumentTemplateGalleryModal((tpl) => {
      const nextRec = createAndSwitchToNewTab(state, tpl.kind, `${tpl.title}.${tpl.kind === "et" ? "xlsx" : tpl.kind === "wpp" ? "pptx" : "docx"}`);
      if (tpl.kind === "writer" && tpl.writerHtml) nextRec.writerHtml = tpl.writerHtml;
      if (tpl.kind === "et" && tpl.etCells) nextRec.etState = { selectedCoord: "A1", selectionEndCoord: "A1", activeSheetIndex: 0, sheets: [{ sheetName: "Sheet1", cells: { ...tpl.etCells }, styles: {}, merges: {} }] };
      if (tpl.kind === "wpp" && tpl.wppSlides) { nextRec.wppSlides = tpl.wppSlides.map((slideItem, idx) => ({ slideId: `tpl-${idx + 1}`, headline: slideItem.headline, subtitle: slideItem.subtitle, bullets: [...slideItem.bullets], speakerNotes: slideItem.speakerNotes })); nextRec.activeSlideIndex = 0; }
      renderApp(state);
      showCommandExecutionToast(`已从模板创建：${tpl.title}`);
    });
  } else if (cmdId === "snapshottimeline") {
    enh.openLocalSnapshotTimelineModal(state.activeDocTabId, rec.writerHtml ?? "", (restoredHtml, label) => {
      rec.writerHtml = restoredHtml;
      renderApp(state);
      showCommandExecutionToast(`已回滚至本地快照：${label}`);
    });
  } else if (cmdId === "redactsensitive") {
    const res = enh.redactSensitiveTextInHtml(rec.writerHtml ?? "");
    rec.writerHtml = res.html;
    renderApp(state);
    showCommandExecutionToast(`隐私脱敏完成：共处理 ${res.totalRedacted} 处（手机 ${res.phoneCount} / 身份证 ${res.idCardCount} / 邮箱 ${res.emailCount}）`);
  } else if (cmdId === "officialformat") {
    rec.writerHtml = enh.normalizeChineseOfficialFormattingHtml(rec.writerHtml ?? "");
    renderApp(state);
    showCommandExecutionToast("已完成中文公文规范排版（清理空行 + 首行缩进 2 字符）");
  } else if (cmdId === "sheetprofiler") {
    const activeSheet = rec.etState?.sheets[rec.etState.activeSheetIndex];
    enh.openSheetQualityProfilerModal(activeSheet?.sheetName ?? "Sheet1", activeSheet?.cells ?? {}, (coord) => {
      if (rec.etState) { rec.etState.selectedCoord = coord; rec.etState.selectionEndCoord = coord; renderApp(state); }
    });
  }
  return true;
}

async function executeCraftsmanshipPaletteCommand(state: AppRuntimeState, cmdId: string): Promise<boolean> {
  const tab = getActiveDocTabItem(state);
  const rec = getActiveTabRecord(state);
  if (await executeEnhancerPaletteCommand(state, rec, cmdId)) return true;
  const known = new Set(["zenfocusmode", "docinsights", "localsnapshotsave", "exportmarkdown", "exportstandalonehtml", "inserttimestamp", "wppcyclepalette", "wppteleprompter", "cachediagnostics"]);
  if (!known.has(cmdId)) return false;
  const kit = await import("./engines/ProductCraftsmanshipSuite");
  const baseName = tab.title.replace(/\.[^.]+$/, "") || "document";
  if (cmdId === "zenfocusmode") {
    const isOn = kit.toggleZenFocusMode();
    showCommandExecutionToast(isOn ? "已进入专注沉浸写作模式（按 ⌘K 再次切换退出）" : "已退出专注沉浸模式");
  } else if (cmdId === "docinsights") {
    kit.openDocumentInsightsModal(tab.title, kit.analyzeDocumentInsights(rec.writerHtml ?? ""));
  } else if (cmdId === "localsnapshotsave") {
    const snap = kit.saveLocalDocSnapshot(state.activeDocTabId, rec.writerHtml ?? "");
    showCommandExecutionToast(`已保存本地快照「${snap.label}」（${snap.charCount} 字）`);
  } else if (cmdId === "exportmarkdown") {
    downloadBinaryAsFile(new TextEncoder().encode(kit.convertWriterHtmlToMarkdown(rec.writerHtml ?? "")), "text/markdown;charset=utf-8", `${baseName}.md`);
  } else if (cmdId === "exportstandalonehtml") {
    downloadBinaryAsFile(new TextEncoder().encode(kit.buildStandalonePrintHtmlDocument(tab.title, rec.writerHtml ?? "")), "text/html;charset=utf-8", `${baseName}.html`);
  } else if (cmdId === "inserttimestamp") {
    const stamp = kit.formatCurrentTimestamp("cn");
    rec.writerHtml = `${rec.writerHtml ?? ""}<p>${stamp}</p>`;
    renderApp(state);
    showCommandExecutionToast(`已插入时间戳：${stamp}`);
  } else if (cmdId === "wppcyclepalette") {
    const slides = rec.wppSlides ?? [];
    const pal = kit.WPP_BUSINESS_PALETTES[Math.floor(Date.now() / 1000) % kit.WPP_BUSINESS_PALETTES.length]!;
    for (const slideItem of slides) { slideItem.themeBgColor = pal.bgColor; slideItem.titleTextColor = pal.titleColor; slideItem.textColor = pal.textColor; }
    renderApp(state);
    showCommandExecutionToast(`已应用商务配色：${pal.name}`);
  } else if (cmdId === "wppteleprompter") {
    downloadBinaryAsFile(new TextEncoder().encode(kit.exportSlidesToTeleprompterMarkdown(rec.wppSlides ?? [])), "text/markdown;charset=utf-8", `${baseName}-teleprompter.md`);
  } else if (cmdId === "cachediagnostics") {
    const diag = kit.getLocalCacheDiagnostics();
    showCommandExecutionToast(`缓存诊断：快照 ${diag.snapshotCount} 份 | 约 ${(diag.estimatedStorageBytes / 1024).toFixed(1)} KB | ${diag.isOnline ? "在线" : "离线"}`);
  }
  return true;
}

function tryCloseTopmostModalOnEscape(ev: KeyboardEvent): boolean {
  if (ev.key !== "Escape" || ev.ctrlKey || ev.metaKey || ev.altKey) return false;
  if (typeof document === "undefined") return false;
  const printPreview = document.getElementById("wo-typo-print-preview");
  if (printPreview && window.getComputedStyle(printPreview).display !== "none") {
    ev.preventDefault();
    const closeBtn = printPreview.querySelector<HTMLButtonElement>(".shell-action-pill");
    if (closeBtn) closeBtn.click();
    else printPreview.remove();
    return true;
  }
  const backdrops = Array.from(document.querySelectorAll<HTMLElement>(".wo-modal-backdrop, .wo-dialog-backdrop, .wo-native-modal-backdrop"));
  const topModal = backdrops.reverse().find((el) => el.isConnected && window.getComputedStyle(el).display !== "none");
  if (topModal) {
    ev.preventDefault();
    const dismissBtn = topModal.querySelector<HTMLButtonElement>(".wo-modal-close, .wo-dialog-close, button[data-role='cancel']");
    if (dismissBtn) dismissBtn.click();
    else topModal.remove();
    return true;
  }
  const findCloseBtn = document.querySelector<HTMLButtonElement>(".writer-find-bar button[aria-label='关闭'], #wo-writer-find-close, .writer-find-close");
  if (findCloseBtn && window.getComputedStyle(findCloseBtn).display !== "none") {
    ev.preventDefault();
    findCloseBtn.click();
    return true;
  }
  return false;
}

function handleGlobalOverlayOrPaletteKeydown(ev: KeyboardEvent, getState: () => AppRuntimeState): boolean {
  if (tryCloseTopmostModalOnEscape(ev)) return true;
  if (shouldIsolateUnderlyingEditorGlobalEvents(ev.target)) return false;
  if (ev.key === "F1" && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
    ev.preventDefault();
    ev.stopPropagation();
    openOfficeShortcutsCheatsheetModal();
    return true;
  }
  const isModOnly = (ev.metaKey || ev.ctrlKey) && !ev.altKey;
  if (isModOnly && ev.shiftKey && ev.key.toLowerCase() === "p") {
    ev.preventDefault();
    ev.stopPropagation();
    const state = getState();
    const activeKind = getActiveComponentKind(state);
    void import("./components/OfficeCommandPalette").then(({ openOfficeCommandPaletteModal }) => {
      openOfficeCommandPaletteModal(activeKind, (picked) => handleCommandPaletteSelection(state, activeKind, picked));
    });
    return true;
  }
  if (isModOnly && !ev.shiftKey && ev.key.toLowerCase() === "k") {
    ev.preventDefault();
    ev.stopPropagation();
    const state = getState();
    const activeKind = getActiveComponentKind(state);
    if (activeKind === "writer" || activeKind === "et" || activeKind === "wpp") {
      handleCommandPaletteSelection(state, activeKind, { id: "HyperlinkInsert", label: t("common.insertHyperlink") });
      return true;
    }
    void import("./components/OfficeCommandPalette").then(({ openOfficeCommandPaletteModal }) => {
      openOfficeCommandPaletteModal(activeKind, (picked) => handleCommandPaletteSelection(state, activeKind, picked));
    });
    return true;
  }
  return false;
}

function handleCommandPaletteSelection(
  state: AppRuntimeState,
  activeKind: WoComponentKind,
  picked: { readonly id: string; readonly label: string; readonly payload?: string }
): void {
  if (picked.id === "FileSaveAs") { openSaveAsDialogModal(state); return; }
  if (picked.id === "showshortcutcheatsheet") { openOfficeShortcutsCheatsheetModal(); return; }
  if (picked.id === "theme_light" || picked.id === "theme_eyecare" || picked.id === "theme_dark") {
    const nextTheme = picked.id === "theme_dark" ? "dark" : picked.id === "theme_eyecare" ? "eyecare" : "light";
    applyEditorAppearanceTheme(nextTheme);
    showCommandExecutionToast(picked.label);
    return;
  }
  void executeCraftsmanshipPaletteCommand(state, picked.id).then((handled) => {
    if (handled) return;
    handleRibbonCommandExecution(
      state,
      { id: picked.id, xmlTag: "button", nativeCmd: picked.id, idMso: picked.id, controlType: "button", label: picked.label, rawText: picked.label, iconName: "", iconUrl: "", rbHotKey: "", shortcutHint: "", fontSizeList: [], targetModule: activeKind, subItems: [] },
      picked.payload
    );
  });
}

function bindGlobalOfficeKeyboardShortcuts(getState: () => AppRuntimeState): void {
  if (isGlobalShortcutsBound) return;
  isGlobalShortcutsBound = true;
  window.addEventListener("beforeunload", (ev) => {
    if (hasActiveDocSpaceEditorSession()) return;
    const state = getState();
    if (state.docTabs.some((tab) => tab.isModified)) {
      ev.preventDefault();
      ev.returnValue = "";
    }
  });
  window.addEventListener("keydown", (ev) => {
    handleGlobalOverlayOrPaletteKeydown(ev, getState);
  }, true);
  window.addEventListener("keydown", (ev) => {
    if (shouldIsolateUnderlyingEditorGlobalEvents(ev.target)) return;
    const state = getState();
    if (ev.key === "F5" && !ev.ctrlKey && !ev.metaKey && !ev.altKey && getActiveComponentKind(state) === "wpp") {
      if (!ev.defaultPrevented && !document.getElementById("wo-wpp-presenter-overlay")) {
        ev.preventDefault();
        const rec = getActiveTabRecord(state);
        const slides = rec.wppSlides ?? createInitialWppSlides();
        launchSlideShowPresenterOverlay(slides, ev.shiftKey ? (rec.activeSlideIndex ?? 0) : 0, ev.shiftKey);
      }
      return;
    }
    if (dispatchGlobalPdfShortcut(ev, state)) return;
    if (dispatchGlobalWppShortcut(ev, state)) return;
    if (handleCommonModShortcut(ev, state)) return;
    dispatchGlobalWriterShortcut(ev, state);
  });
  document.addEventListener("selectionchange", () => {
    if (shouldIsolateUnderlyingEditorGlobalEvents(document.activeElement)) return;
    const state = getState();
    if (getActiveComponentKind(state) === "writer") {
      updateLiveStatusBarDom(state);
    }
  });
}

export function buildMacroTableMarkup(rows: number, cols: number): string {
  const clamped = clampMacroTableDimensions(rows, cols, 1, 1);
  const rowList: string[] = [];
  for (let i = 0; i < clamped.rows; i += 1) {
    const cells: string[] = [];
    for (let j = 0; j < clamped.cols; j += 1) {
      cells.push(
        `<td style="border:1px solid #94a3b8;padding:6px 10px;">${i === 0 ? t("shell.macroHost.fieldCol", { col: j + 1 }) : `R${i}C${j + 1}`}</td>`
      );
    }
    rowList.push(`<tr>${cells.join("")}</tr>`);
  }
  return `<table style="width:100%;border-collapse:collapse;margin:12px 0;">${rowList.join("")}</table>`;
}

function resolveMacroTargetRecord(state: AppRuntimeState, targetKind: "writer" | "et" | "wpp"): PerTabDocumentRecord | null {
  if (getActiveComponentKind(state) === targetKind) {
    return getActiveTabRecord(state);
  }
  if (isDocSpaceCloudTabIsolated || hasActiveDocSpaceEditorSession()) {
    return null;
  }
  const existingTab = state.docTabs.find((tabItem) => tabItem.kind === targetKind);
  if (!existingTab) {
    return null;
  }
  return ensureTabRecord(state, existingTab.tabId, targetKind);
}

function appendMacroSlideToRecord(rec: PerTabDocumentRecord, headline: string): number {
  const slides = rec.wppSlides ?? (rec.wppSlides = createInitialWppSlides());
  slides.push({
    slideId: `slide-${Date.now()}`,
    headline,
    subtitle: t("shell.macroHost.autoSubtitle"),
    bullets: [t("shell.macroHost.autoBullet")],
    speakerNotes: t("shell.macroHost.autoNotes")
  });
  rec.activeSlideIndex = slides.length - 1;
  return slides.length;
}

export function escapeMacroParagraphHtml(rawText: string): string {
  return String(rawText)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function pushUndoAndMarkTargetTabForMacro(
  state: AppRuntimeState,
  targetKind: "writer" | "et" | "wpp",
  snapshottedTabs: Set<string>
): PerTabDocumentRecord | null {
  syncDomWriterHtmlIntoRecord(state);
  const rec = resolveMacroTargetRecord(state, targetKind);
  if (!rec) return null;
  if (!snapshottedTabs.has(rec.tabId)) {
    snapshottedTabs.add(rec.tabId);
    pushTabUndoSnapshot(rec.tabId, rec);
  }
  const matchedTab = state.docTabs.find((tabItem) => tabItem.tabId === rec.tabId);
  if (matchedTab && matchedTab.tabId !== state.activeDocTabId) {
    matchedTab.isModified = true;
  }
  return rec;
}

function appendHtmlFragmentToMacroWriterTarget(
  state: AppRuntimeState,
  snapshottedTabs: Set<string>,
  fragmentHtml: string
): boolean {
  if (!canExecuteOrRecordMacroInActiveSession()) return false;
  const rec = pushUndoAndMarkTargetTabForMacro(state, "writer", snapshottedTabs);
  if (!rec) return false;
  rec.writerHtml = `${rec.writerHtml ?? ""}${fragmentHtml}`;
  const livePage = typeof document !== "undefined" ? document.getElementById?.("wo-writer-active-page") : null;
  if (livePage && getActiveComponentKind(state) === "writer") {
    livePage.innerHTML = rec.writerHtml;
  }
  if (rec.tabId === state.activeDocTabId) markActiveTabModified(state);
  return true;
}

function applyMacroSpreadsheetCellWrite(
  state: AppRuntimeState,
  snapshottedTabs: Set<string>,
  coord: string,
  val: string
): boolean {
  if (!canExecuteOrRecordMacroInActiveSession()) return false;
  const rec = pushUndoAndMarkTargetTabForMacro(state, "et", snapshottedTabs);
  if (!rec) return false;
  const etState = rec.etState ?? (rec.etState = createInitialEtState());
  const sheet = getActiveWorksheet(etState);
  sheet.cells[coord] = val;
  delete sheet.externalFormulaCache?.[coord];
  if (hasActiveDocSpaceEditorSession() && rec.tabId === state.activeDocTabId) {
    broadcastActiveDocSpaceEtCellSet(etState.activeSheetIndex ?? 0, sheet.sheetName, coord, val);
  }
  if (rec.tabId === state.activeDocTabId) markActiveTabModified(state);
  return true;
}

function dispatchMacroScopedCommand(
  state: AppRuntimeState,
  snapshottedTabs: Set<string>,
  scope: MacroCommandScope,
  cmdId: string,
  payload?: string
): boolean {
  if (!canExecuteOrRecordMacroInActiveSession()) return false;
  const effectiveKind = scope === "active" ? getActiveComponentKind(state) : scope;
  if (effectiveKind === "pdf") return false;
  const rec = pushUndoAndMarkTargetTabForMacro(state, effectiveKind, snapshottedTabs);
  if (!rec) return false;
  if (effectiveKind === "writer") {
    if (getActiveComponentKind(state) === "writer") {
      applyCommandToWriterPage(cmdId, payload);
      syncDomWriterHtmlIntoRecord(state);
    }
  } else if (effectiveKind === "et") {
    const etState = rec.etState ?? (rec.etState = createInitialEtState());
    applyCommandToEtSpreadsheet(etState, cmdId, payload, cmdId, state.activeRibbonTabByKind.et);
  } else if (effectiveKind === "wpp") {
    const slides = rec.wppSlides ?? (rec.wppSlides = createInitialWppSlides());
    rec.activeSlideIndex = applyCommandToWppSlides(slides, rec.activeSlideIndex ?? 0, cmdId, payload, cmdId);
  }
  if (rec.tabId === state.activeDocTabId) markActiveTabModified(state);
  return true;
}

function handleMacroAddPresentationSlide(
  state: AppRuntimeState,
  snapshottedTabs: Set<string>,
  headline: string
): { count: number; mutatedActive: boolean } {
  if (!canExecuteOrRecordMacroInActiveSession()) return { count: 0, mutatedActive: false };
  const rec = pushUndoAndMarkTargetTabForMacro(state, "wpp", snapshottedTabs);
  if (!rec) return { count: 0, mutatedActive: false };
  const count = appendMacroSlideToRecord(rec, headline);
  const mutatedActive = rec.tabId === state.activeDocTabId;
  if (mutatedActive) markActiveTabModified(state);
  return { count, mutatedActive };
}

export function createMacroExecutionHost(state: AppRuntimeState): MacroExecutionHost {
  const snapshottedTabs = new Set<string>();
  let didMutateActiveTab = false;
  const syncActiveFlag = (didWrite: boolean): void => {
    if (didWrite && snapshottedTabs.has(state.activeDocTabId)) didMutateActiveTab = true;
  };
  return {
    canMutateDocument: () => canExecuteOrRecordMacroInActiveSession(),
    onBeforeMacroMutate: () => { snapshottedTabs.clear(); didMutateActiveTab = false; },
    onAfterMacroMutate: () => { if (didMutateActiveTab) markActiveTabModified(state); },
    onInsertWriterParagraph: (txt) => {
      const safeHtml = `<p style="color:#189e59;font-weight:600;">${escapeMacroParagraphHtml(txt)}</p>`;
      syncActiveFlag(appendHtmlFragmentToMacroWriterTarget(state, snapshottedTabs, safeHtml));
    },
    onInsertWriterTable: (rows, cols) => syncActiveFlag(appendHtmlFragmentToMacroWriterTarget(state, snapshottedTabs, buildMacroTableMarkup(rows, cols))),
    onExecuteWriterCmd: (cmdId, payload) => syncActiveFlag(dispatchMacroScopedCommand(state, snapshottedTabs, "writer", cmdId, payload)),
    onExecuteScopedCommand: (scope, cmdId, payload) => syncActiveFlag(dispatchMacroScopedCommand(state, snapshottedTabs, scope, cmdId, payload)),
    onSetSpreadsheetCell: (coord, val) => syncActiveFlag(applyMacroSpreadsheetCellWrite(state, snapshottedTabs, coord, val)),
    onAddPresentationSlide: (headline) => {
      const res = handleMacroAddPresentationSlide(state, snapshottedTabs, headline);
      if (res.mutatedActive) didMutateActiveTab = true;
      return res.count;
    },
    getPresentationSlideCount: () => (resolveMacroTargetRecord(state, "wpp")?.wppSlides ?? []).length
  };
}

function syncPostRenderComponentUi(state: AppRuntimeState): void {
  syncMountedRibbonControlsForActiveKind(state);
  const kind = getActiveComponentKind(state);
  if (kind === "writer") {
    updateLiveStatusBarDom(state);
    return;
  }
  if (kind === "wpp") {
    const activeEl = document.activeElement;
    if ((activeEl === document.body || activeEl === null) && !shouldIsolateUnderlyingEditorGlobalEvents()) {
      document.querySelector<HTMLElement>(".wpp-viewport")?.focus({ preventScroll: true });
    }
  }
}

const WORKSPACE_SCROLL_CONTAINER_SELECTORS = [
  ".et-grid-scroll",
  ".et-grid-scroll-wrap",
  ".wo-pdf-scroll-stage",
  ".wpp-slides-sidebar",
  ".writer-outline-pane",
  ".writer-viewport",
  ".wo-writer-viewport",
  ".wo-typo-pageview"
] as const;

interface ScrollOffsetSnapshot {
  selector: string;
  index: number;
  scrollTop: number;
  scrollLeft: number;
}

let lastRenderedScrollTabId = "";

function captureWorkspaceScrollOffsets(root: HTMLElement): ScrollOffsetSnapshot[] {
  const snapshots: ScrollOffsetSnapshot[] = [];
  for (const selector of WORKSPACE_SCROLL_CONTAINER_SELECTORS) {
    const matched = root.querySelectorAll<HTMLElement>(selector);
    matched.forEach((node, idx) => {
      if (node.scrollTop > 0 || node.scrollLeft > 0) {
        snapshots.push({
          selector,
          index: idx,
          scrollTop: node.scrollTop,
          scrollLeft: node.scrollLeft
        });
      }
    });
  }
  return snapshots;
}

function restoreWorkspaceScrollOffsets(root: HTMLElement, snapshots: readonly ScrollOffsetSnapshot[]): void {
  for (const item of snapshots) {
    const matched = root.querySelectorAll<HTMLElement>(item.selector);
    const targetNode = matched[item.index];
    if (targetNode) {
      targetNode.scrollTop = item.scrollTop;
      targetNode.scrollLeft = item.scrollLeft;
    }
  }
}

export function renderApp(state: AppRuntimeState): void {
  activeRuntimeStateForBlobCheck = state;
  closeWriterFloatingOverlays();
  const root = document.getElementById("wo-app-root");
  if (!root) throw new Error(t("shell.status.missingRootError"));
  const shouldPreserveScroll = lastRenderedScrollTabId === "" || lastRenderedScrollTabId === state.activeDocTabId;
  const scrollSnapshots = shouldPreserveScroll ? captureWorkspaceScrollOffsets(root) : [];
  root.innerHTML = "";

  const shellContainer = document.createElement("div");
  shellContainer.className = "wo-shell-container";
  buildHeaderAndRibbonSection(state, shellContainer);

  const workspace = document.createElement("main");
  workspace.className = "wo-workspace-main";
  workspace.appendChild(buildActiveWorkspaceCanvas(state));

  if (state.isMacroDrawerOpen) {
    workspace.appendChild(
      renderMacroDrawer(
        state.macroScript,
        state.macroOutput,
        createMacroExecutionHost(state),
        (nextScript, nextOut) => {
          state.macroScript = nextScript;
          state.macroOutput = nextOut;
          scheduleWorkspaceAutosave(state);
          renderApp(state);
        }
      )
    );
  }

  shellContainer.appendChild(workspace);
  shellContainer.appendChild(buildStatusBarElement(state));
  root.appendChild(shellContainer);
  lastRenderedScrollTabId = state.activeDocTabId;
  if (scrollSnapshots.length > 0) {
    restoreWorkspaceScrollOffsets(root, scrollSnapshots);
  }
  syncPostRenderComponentUi(state);
  reassertActiveEditorReadOnlyDomLock();
}

function bindWriterCompareDocumentBridge(state: AppRuntimeState): void {
  registerWriterDocumentHostBridge({
    listOpenWriterDocs: () => {
      syncDomWriterHtmlIntoRecord(state);
      return state.docTabs
        .filter((tab) => tab.kind === "writer")
        .map((tab) => {
          const rec = ensureTabRecord(state, tab.tabId, "writer");
          const activeDomHtml =
            tab.tabId === state.activeDocTabId
              ? document.getElementById("wo-writer-active-page")?.innerHTML ?? ""
              : "";
          return { tabId: tab.tabId, title: tab.title, html: rec.writerHtml || activeDomHtml };
        });
    },
    openNewWriterTab: (title, html) => {
      const rec = createAndSwitchToNewTab(state, "writer", title);
      rec.writerHtml = html;
      renderApp(state);
    },
    writeExistingWriterTab: (tabId, html) => {
      const targetTab = state.docTabs.find((tab) => tab.tabId === tabId && tab.kind === "writer");
      if (!targetTab) return false;
      const rec = ensureTabRecord(state, tabId, "writer");
      rec.writerHtml = html;
      targetTab.isModified = true;
      state.activeDocTabId = tabId;
      scheduleWorkspaceAutosave(state);
      renderApp(state);
      return true;
    }
  });
}

export function openIsolatedDocSpaceCloudTab(
  state: AppRuntimeState,
  kind: WoComponentKind,
  title: string
): { tabId: string; record: PerTabDocumentRecord } {
  const hadPendingLocalSave = autosaveTimerId !== 0;
  if (autosaveTimerId) {
    window.clearTimeout(autosaveTimerId);
    autosaveTimerId = 0;
  }
  if (!isDocSpaceCloudTabIsolated) {
    syncDomWriterHtmlIntoRecord(state);
    stashedLocalWorkspace = {
      docTabs: state.docTabs.map((item) => ({ ...item })),
      activeDocTabId: state.activeDocTabId,
      recordsByTabId: { ...state.recordsByTabId }
    };
    if (hadPendingLocalSave || state.docTabs.some((item) => item.isModified)) {
      void saveWorkspaceToIndexedDb({
        savedAtIso: new Date().toISOString(),
        activeDocTabId: stashedLocalWorkspace.activeDocTabId,
        docTabs: stashedLocalWorkspace.docTabs,
        recordsByTabId: stashedLocalWorkspace.recordsByTabId
      }).catch((persistErr: unknown) => {
        const detail = persistErr instanceof Error ? persistErr.message : String(persistErr);
        const warnText = t("shell.status.autosaveWarn", { msg: detail });
        state.lastCommandStatus = warnText;
        showCommandExecutionToast(warnText);
      });
    }
    isDocSpaceCloudTabIsolated = true;
  }
  cleanupTransientEditorOverlaysAndState(state);
  const cloudTabId = `doc-ds-${kind}-${Date.now()}`;
  state.docTabs = [{ tabId: cloudTabId, title, kind, isModified: false }];
  state.recordsByTabId = {};
  const record = ensureTabRecord(state, cloudTabId, kind);
  state.activeDocTabId = cloudTabId;
  restoreActiveTabRuntimeState(state);
  state.lastCommandStatus = t("docspace.editor.cloudReadyStatus");
  return { tabId: cloudTabId, record };
}

export function closeIsolatedDocSpaceCloudTab(state: AppRuntimeState, tabId: string): void {
  activeRuntimeStateForBlobCheck = state;
  if (autosaveTimerId) {
    window.clearTimeout(autosaveTimerId);
    autosaveTimerId = 0;
  }
  if (state.activeDocTabId === tabId) {
    syncDomWriterHtmlIntoRecord(state);
  }
  revokeTabWriterBlobUrlsIfOwned(state, tabId);
  revokeTabPdfBlobUrlIfOwned(state, tabId);
  clearTabHistory(tabId);
  cleanupTransientEditorOverlaysAndState(state);
  if (stashedLocalWorkspace) {
    state.docTabs = stashedLocalWorkspace.docTabs;
    state.recordsByTabId = stashedLocalWorkspace.recordsByTabId;
    state.activeDocTabId = stashedLocalWorkspace.activeDocTabId;
    stashedLocalWorkspace = null;
  } else {
    state.docTabs = state.docTabs.filter((item) => item.tabId !== tabId);
    delete state.recordsByTabId[tabId];
    if (state.docTabs.length === 0) {
      state.docTabs = createDefaultDocTabs();
      state.recordsByTabId = createDefaultRecordsMap();
      state.activeDocTabId = "doc-wo-1";
    }
  }
  isDocSpaceCloudTabIsolated = false;
  restoreActiveTabRuntimeState(state);
  renderApp(state);
}

function attachMainShellDocSpaceBridge(state: AppRuntimeState): void {
  bindDocSpaceHostEditorBridge({
    openComponentTab: (kind, title) => openIsolatedDocSpaceCloudTab(state, kind, title),
    getTabInfoById: (tabId) => {
      const foundTab = state.docTabs.find((item) => item.tabId === tabId);
      if (!foundTab) return null;
      if (state.activeDocTabId === tabId) syncDomWriterHtmlIntoRecord(state);
      return {
        kind: foundTab.kind,
        record: ensureTabRecord(state, tabId, foundTab.kind),
        isActive: state.activeDocTabId === tabId
      };
    },
    flushActiveDomToRecord: () => syncDomWriterHtmlIntoRecord(state),
    updateTabTitle: (tabId, nextTitle) => {
      const foundTab = state.docTabs.find((item) => item.tabId === tabId);
      if (!foundTab) return;
      foundTab.title = nextTitle;
      renderApp(state);
    },
    clearPendingAutosave: () => clearPendingWorkspaceAutosave(),
    resetTabModified: (tabId) => {
      const foundTab = state.docTabs.find((item) => item.tabId === tabId);
      if (foundTab) foundTab.isModified = false;
    },
    closeTabSilently: (tabId) => closeIsolatedDocSpaceCloudTab(state, tabId),
    rerenderShell: () => renderApp(state),
    showToast: (msg) => showCommandExecutionToast(msg)
  });
}

export function refreshStatusBarTextForLocaleSwitch(state: AppRuntimeState): void {
  const currentText = (state.lastCommandStatus || "").trim();
  const restoredMatch = currentText.match(/\((20\d{2}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})\)/);
  if (restoredMatch && (currentText.includes("IndexedDB") || currentText.startsWith("Restored"))) {
    state.lastCommandStatus = t("shell.status.restoredFromIdb", { time: restoredMatch[1]! });
    return;
  }
  const isCloudDefault =
    currentText === "已连接协作空间实时协同" ||
    currentText === "Connected to DocSpace live collaboration";
  if (isCloudDefault) {
    state.lastCommandStatus = t("docspace.editor.cloudReadyStatus");
    return;
  }
  const isDefaultReady = currentText === "就绪" || currentText === "Ready" || currentText === "";
  const hasResidualChineseInEn = isEnglishLocale() && /[\u4e00-\u9fff]/.test(currentText);
  const hasResidualEnglishReadyInZh =
    !isEnglishLocale() && /^(?:Ready|Saved workspace to IndexedDB|Workspace reset)$/i.test(currentText);
  if (isDefaultReady || hasResidualChineseInEn || hasResidualEnglishReadyInZh) {
    state.lastCommandStatus = hasActiveDocSpaceEditorSession()
      ? t("docspace.editor.cloudReadyStatus")
      : t("shell.status.ready");
  }
}
export interface BootstrapWoOptions {
  skipAutoMountDocSpace?: boolean;
}

function bindGlobalUxBootstrapHooks(state: AppRuntimeState): void {
  bindWriterCompareDocumentBridge(state);
  bindGlobalOfficeKeyboardShortcuts(() => state);
  bindGlobalFileDragDropOpener(
    (droppedFiles) => {
      for (const droppedFile of droppedFiles) {
        void processImportedBinaryFile(state, droppedFile).catch((err: unknown) => {
          showCommandExecutionToast(`拖放打开失败: ${err instanceof Error ? err.message : String(err)}`);
        });
      }
    },
    (target) => shouldIsolateUnderlyingEditorGlobalEvents(target)
  );
  bindGlobalRuntimeErrorBoundary((msg) => showCommandExecutionToast(msg));
  applyEditorAppearanceTheme(loadSavedEditorAppearanceTheme());
  bindOnlineOfflineStatusNotice((msg) => showCommandExecutionToast(msg));
  bindDocSpaceAiInsertEvent(() => state);
  setWriterReviewForceMutateHook(() => markActiveTabModified(state));
}

export async function bootstrapWoApplication(options?: BootstrapWoOptions): Promise<void> {
  ensureHybridMediaPrintStylesInjected();
  const response = await fetch(BUNDLE_ENDPOINT);
  if (!response.ok) {
    throw new Error(t("shell.status.bundleLoadError", { endpoint: BUNDLE_ENDPOINT, status: response.status }));
  }
  const bundle = (await response.json()) as ShellBundle;
  const cached = await loadWorkspaceFromIndexedDb().catch(() => null);

  const state: AppRuntimeState = {
    bundle,
    docTabs: cached?.docTabs?.length ? cached.docTabs : createDefaultDocTabs(),
    activeDocTabId: cached?.activeDocTabId || "doc-wo-1",
    activeRibbonTabByKind: {},
    contextualTabsByKind: {},
    recordsByTabId: cached?.recordsByTabId ?? createDefaultRecordsMap(),
    isMacroDrawerOpen: false,
    macroScript: "",
    macroOutput: "",
    lastCommandStatus: cached
      ? t("shell.status.restoredFromIdb", { time: cached.savedAtIso.slice(0, 19).replace("T", " ") })
      : t("shell.status.ready")
  };
  activeRuntimeStateForBlobCheck = state;
  bindGlobalUxBootstrapHooks(state);
  restoreActiveTabRuntimeState(state);
  onLocaleChange(() => {
    syncDomWriterHtmlIntoRecord(state);
    refreshStatusBarTextForLocaleSwitch(state);
    renderApp(state);
  });
  renderApp(state);
  attachMainShellDocSpaceBridge(state);
  if (!options?.skipAutoMountDocSpace) {
    await autoMountDocSpaceFromQuery();
  }
}

async function autoMountDocSpaceFromQuery(): Promise<void> {
  installDocSpaceManagementViews();
  if (typeof window === "undefined") return;
  const query = new URLSearchParams(window.location.search);
  if (query.get("standalone") === "1" || query.get("mode") === "editor") {
    if (typeof document !== "undefined") {
      document.title = t("shell.tabs.defaultWriter");
    }
    return;
  }
  const sdkMode = query.get("sdkMode");
  const isExplicitDocSpace =
    query.get("app") === "docspace" || query.has("invite") || query.has("linkToken") || Boolean(sdkMode);
  if (isExplicitDocSpace) {
    const ctrl = openDocSpaceWorkspace();
    if (sdkMode) {
      const sdkWin = window as unknown as {
        __DOCSPACE_SDK_HOST_HOOKS__?: {
          openFile?: (fileId: string, mode?: string) => Promise<void>;
          setConfig?: (patch: Record<string, unknown>) => Promise<void>;
        };
      };
      sdkWin.__DOCSPACE_SDK_HOST_HOOKS__ = {
        openFile: (fileId: string, mode?: string) => ctrl.openFileByIdFromSdk(fileId, mode),
        setConfig: (patch: Record<string, unknown>) => ctrl.applySdkConfigPatch(patch)
      };
      installSdkChildFrameReceiver(ctrl.getApiClient(), query.get("frameId") ?? "");
    }
    return;
  }
  try {
    const healthResp = await fetch("/api/v1/health");
    if (healthResp.ok) {
      openDocSpaceWorkspace();
    }
  } catch (probeErr: unknown) {
    if (probeErr instanceof Error && probeErr.message.length < 0) return;
  }
}
