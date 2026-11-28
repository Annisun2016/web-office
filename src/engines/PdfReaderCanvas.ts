import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { renderPdfPageBytesToCanvasWithPdfJs } from "./PdfJsRasterRenderer";
import { openPdfParagraphReflowEditorModal } from "./FrontierAdvancedUiPanels";
import { openPdfOfflineOcrModal } from "./FrontierInteractiveModals";
import {
  blendPdfChannel,
  computeSoftMaskFactor,
  convertCmykToSrgb,
  convertSeparationTintToSrgb
} from "./PdfFrontierSecurityColorOcrEngine";
import { reconstructPdfGeometricLayout } from "./PdfLayoutReconstructionEngine";
import {
  canActiveEditorDownload,
  canActiveEditorPrint,
  getActiveEditorGranularRole,
  getActiveEditorWatermarkText,
  isActiveEditorReadOnly
} from "../docspace/editorWatermarkAndGuards";
import { isEnglishLocale, t } from "../i18n";
import {
  ensureUiEntriesMenusLoaded,
  showOfficialUiContextMenu
} from "./UiEntriesContextMenuEngine";
import type { ExtractedPdfPageData } from "./WoContentRecognizeAndPdfStream";
import type { WppSlideData } from "./WppPresentationCanvas";
import {
  PDF_CANVAS_HEIGHT_PX,
  PDF_CANVAS_WIDTH_PX,
  buildPdfAnnotationsMarkdownReport,
  buildPdfWatermarkDomOverlay,
  cloneExtractedPdfStrokeRecord,
  computePdfPageContentSignature,
  exportIncrementalAnnotatedPdfBytes,
  openPdfFreeTextModal,
  openPdfMergeFilePicker,
  openPdfPageRangeExtractModal,
  openPdfWatermarkConfigModal,
  parsePageRangeSpec,
  renderPdfPageToImageDataUrl,
  serializePagesSubsetToPdf14Bytes,
  setActivePdfExportBookmarks,
  triggerBrowserBytesDownload,
  triggerBrowserDataUrlDownload,
  type PdfPageModel,
  type PdfPresetPageKind,
  type PdfStrokeRecord,
  type PdfStrokeToolKind
} from "./PdfAdvancedToolsEngine";
import {
  applyPdfPageRichDomStyles,
  canEditPdfAcroFormControlsByRole,
  drawRichPdfStrokeIfExtended,
  getPdfEbookFontMode,
  getPdfMeasureState,
  restorePdfMeasureStateJson,
  serializePdfMeasureStateJson,
  setPdfEbookFontMode,
  syncPdfPageAcroFormControlsDom,
  type PdfEbookFontMode,
  type PdfRichStrokeRecord
} from "./PdfContextMeasureAndOverlays";
import {
  addFormFieldToPdfPage,
  getPdfContextRuntimeSnapshot,
  handlePdfContextCanvasMouseDown,
  resetPdfContextEngineRuntime,
  tryHandlePdfContextTabCommand,
  type PdfContextEngineHost
} from "./PdfContextTabsEngine";
import {
  attachNonEnumerableExternalBytes,
  getActiveTabSourcePdfBytes,
  recordDeletedPdfStrokeOrigId,
  registerPdfSourceBytes,
  setActiveTabSourcePdfBytes
} from "./PdfLosslessPageTreeAndMergeCodec";

export {
  parsePageRangeSpec,
  renderPdfPageToImageDataUrl,
  type PdfPageModel,
  type PdfPresetPageKind,
  type PdfStrokeRecord,
  type PdfStrokeToolKind
};
export * from "./PdfContextMeasureAndOverlays";
export * from "./PdfContextTabsEngine";

type PdfAnnotToolMode = "hand" | PdfStrokeToolKind;
export type PdfViewLayoutMode = "single" | "double" | "continuous";
export type PdfConvertTargetKind = "word" | "excel" | "ppt";

export interface PdfConvertFormatPayload {
  html?: string;
  rows?: string[][];
  slides?: WppSlideData[];
}

const PDF_CANVAS_W = PDF_CANVAS_WIDTH_PX || 794;
const PDF_CANVAS_H = PDF_CANVAS_HEIGHT_PX || 1123;
const PDF_SIGN_MODAL_ID = "wo-pdf-signature-modal";

interface PdfBookmarkEntry {
  id: string;
  title: string;
  pageIdx: number;
}

let currentPdfRotationDeg = 0;
let loadedPdfInitialRotationDeg = 0;
let activePdfPageIdx = 0;
let currentPdfTool: PdfAnnotToolMode = "hand";
let customSignatureText = "";
let pendingFreeTextDraft = "";
let isShowingRawPdfIframe = false;
let isPdfFindBarOpen = false;
let pdfFindQuery = "";
let activePdfFindHitCursor = 0;
let pdfSidebarTab: "thumbs" | "bookmarks" = "thumbs";
let pdfViewLayout: PdfViewLayoutMode = "single";
let lastRenderedPdfZoom = 100;
let arePdfAnnotationsHidden = false;
let pdfWatermarkText = "";

function resolvePageVisualRotationDeg(pageModel?: PdfPageModel): number {
  const rawRot = pageModel?.pageRotationDeg !== undefined ? pageModel.pageRotationDeg : currentPdfRotationDeg;
  return ((rawRot % 360) + 360) % 360;
}

function isCurrentPdfRotationSideways(rotDeg = currentPdfRotationDeg): boolean {
  const normRot = ((rotDeg % 360) + 360) % 360;
  return normRot === 90 || normRot === 270;
}

function getActivePdfAnnotCanvasDims(rotDeg = resolvePageVisualRotationDeg(pdfPagesStore[activePdfPageIdx])): {
  canvasW: number;
  canvasH: number;
  isSideways: boolean;
} {
  const isSideways = isCurrentPdfRotationSideways(rotDeg);
  return {
    canvasW: isSideways ? PDF_CANVAS_H : PDF_CANVAS_W,
    canvasH: isSideways ? PDF_CANVAS_W : PDF_CANVAS_H,
    isSideways
  };
}

function rotateSinglePdfPointByDelta(
  pt: { x: number; y: number },
  oldW: number,
  oldH: number,
  normDelta: number
): { x: number; y: number } {
  if (normDelta === 90) {
    return { x: Math.round((oldH - pt.y) * 100) / 100, y: Math.round(pt.x * 100) / 100 };
  }
  if (normDelta === 270) {
    return { x: Math.round(pt.y * 100) / 100, y: Math.round((oldW - pt.x) * 100) / 100 };
  }
  if (normDelta === 180) {
    return { x: Math.round((oldW - pt.x) * 100) / 100, y: Math.round((oldH - pt.y) * 100) / 100 };
  }
  return { x: pt.x, y: pt.y };
}

function rotateAllStoredPdfStrokesByDelta(deltaDeg: number, nextRotDeg: number): void {
  const normDelta = ((deltaDeg % 360) + 360) % 360;
  if (normDelta === 0) return;
  const flippedAxis = normDelta === 90 || normDelta === 270;
  for (const pageItem of pdfPagesStore) {
    const oldPageRot = pageItem.pageRotationDeg !== undefined
      ? pageItem.pageRotationDeg
      : (((nextRotDeg - normDelta) % 360) + 360) % 360;
    const nextPageRot = (((oldPageRot + normDelta) % 360) + 360) % 360;
    if (pageItem.pageRotationDeg !== undefined) {
      pageItem.pageRotationDeg = nextPageRot;
    }
    const nextSideways = isCurrentPdfRotationSideways(nextPageRot);
    for (const strokeItem of pageItem.strokes) {
      const oldSideways = strokeItem.basisSideways ?? (flippedAxis ? !nextSideways : nextSideways);
      const oldW = oldSideways ? PDF_CANVAS_H : PDF_CANVAS_W;
      const oldH = oldSideways ? PDF_CANVAS_W : PDF_CANVAS_H;
      strokeItem.points = strokeItem.points.map((pt) => rotateSinglePdfPointByDelta(pt, oldW, oldH, normDelta));
      const newSideways = flippedAxis ? !oldSideways : oldSideways;
      if (newSideways) strokeItem.basisSideways = true;
      else delete strokeItem.basisSideways;
    }
  }
}

export function getCurrentPdfAnnotTool(): PdfAnnotToolMode {
  return currentPdfTool;
}

export function resetPdfTransientToolAndFindState(): void {
  currentPdfTool = "hand";
  pendingFreeTextDraft = "";
  isPdfFindBarOpen = false;
  pdfFindQuery = "";
  activePdfFindHitCursor = 0;
  arePdfAnnotationsHidden = false;
  resetPdfContextEngineRuntime();
  pdfContextCallback?.([]);
}

function blockIfPdfDownloadDenied(): boolean {
  if (canActiveEditorDownload()) return false;
  showCommandExecutionToast(t("docspace.editor.copyBlockedToast"));
  return true;
}

function blockIfPdfPrintDenied(): boolean {
  if (canActiveEditorPrint()) return false;
  showCommandExecutionToast(t("docspace.editor.copyBlockedToast"));
  return true;
}

function canDrawPdfAnnotUnderActiveRole(toolMode: PdfAnnotToolMode): boolean {
  if (toolMode === "hand" || isActiveEditorReadOnly()) return false;
  const roleMode = getActiveEditorGranularRole();
  if (roleMode === "strict_readonly" || roleMode === "custom_filter_only") return false;
  if (roleMode === "fill_forms_only") {
    return toolMode === "freetext" || toolMode === "signature";
  }
  if (roleMode === "comment_only") {
    return toolMode === "highlight" || toolMode === "underline" || toolMode === "strikeout" || toolMode === "note";
  }
  return true;
}

function canDeletePdfAnnotUnderActiveRole(): boolean {
  if (isActiveEditorReadOnly()) return false;
  const roleMode = getActiveEditorGranularRole();
  return roleMode === "full_edit" || roleMode === "review_only" || roleMode === "comment_only";
}

function canClearAllPdfAnnotUnderActiveRole(): boolean {
  if (isActiveEditorReadOnly()) return false;
  const roleMode = getActiveEditorGranularRole();
  return roleMode === "full_edit" || roleMode === "review_only";
}

function canMutatePdfBookmarksUnderActiveRole(): boolean {
  if (isActiveEditorReadOnly()) return false;
  return getActiveEditorGranularRole() === "full_edit";
}

export function getPdfViewLayout(): PdfViewLayoutMode {
  return pdfViewLayout;
}

export function getLastRenderedPdfZoom(): number {
  return lastRenderedPdfZoom;
}

export function isPdfAnnotationsHidden(): boolean {
  return arePdfAnnotationsHidden;
}

export function setPdfAnnotationsHidden(flag: boolean): void {
  arePdfAnnotationsHidden = Boolean(flag);
  pdfRefreshHook?.();
}

function blockUnlessPdfReaderFullEditRole(): boolean {
  if (getActiveEditorGranularRole() === "full_edit") return false;
  showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
  return true;
}

export function getPdfWatermarkText(): string {
  return pdfWatermarkText;
}

export function setPdfWatermarkText(text: string): void {
  if (blockUnlessPdfReaderFullEditRole()) return;
  const normalized = text.trim();
  if (normalized === pdfWatermarkText) return;
  emitPdfBeforeMutateGuarded();
  pdfWatermarkText = normalized;
  pdfMutateCallback?.();
  pdfRefreshHook?.();
}

let pdfContextCallback: ((tabIds: string[]) => void) | undefined;
let pdfExtractToWordHandler: (() => void) | undefined;
let pdfConvertFormatHandler: ((target: PdfConvertTargetKind, payload: PdfConvertFormatPayload) => void) | undefined;
let pdfMutateCallback: (() => void) | undefined;
let pdfBeforeMutateCallback: (() => void) | undefined;
let pdfRefreshHook: ((nextIdx?: number) => void) | undefined;
let pdfBeforeMutateSuppressDepth = 0;

function emitPdfBeforeMutateGuarded(): void {
  if (pdfBeforeMutateSuppressDepth > 0) return;
  pdfBeforeMutateCallback?.();
}

export function runWithSuppressedPdfBeforeMutate<T>(task: () => T): T {
  pdfBeforeMutateSuppressDepth += 1;
  try {
    return task();
  } finally {
    pdfBeforeMutateSuppressDepth = Math.max(0, pdfBeforeMutateSuppressDepth - 1);
  }
}

export function setPdfConvertFormatHandler(
  handler?: (target: PdfConvertTargetKind, payload: PdfConvertFormatPayload) => void
): void {
  pdfConvertFormatHandler = handler;
}

const pdfPagesStore: PdfPageModel[] = [];
const pdfBookmarksStore: PdfBookmarkEntry[] = [];
let copiedPdfPageSnapshot: PdfPageModel | null = null;
let loadedPdfInitialPageCount = 0;
let pdfTabSessionEpoch = 0;

export function getPdfTabSessionEpoch(): number {
  return pdfTabSessionEpoch;
}

export function clearPdfDocumentStore(): void {
  pdfTabSessionEpoch += 1;
  pdfPagesStore.length = 0;
  pdfBookmarksStore.length = 0;
  copiedPdfPageSnapshot = null;
  setActiveTabSourcePdfBytes(undefined);
  loadedPdfInitialPageCount = 0;
  loadedPdfInitialRotationDeg = 0;
  currentPdfRotationDeg = 0;
  activePdfPageIdx = 0;
  pdfWatermarkText = "";
  customSignatureText = "";
  isPdfFindBarOpen = false;
  pdfFindQuery = "";
}

export function getPdfStoreCountsForTest(): {
  pagesCount: number;
  bookmarksCount: number;
  hasCopiedSnapshot: boolean;
} {
  return {
    pagesCount: pdfPagesStore.length,
    bookmarksCount: pdfBookmarksStore.length,
    hasCopiedSnapshot: copiedPdfPageSnapshot !== null
  };
}

export function capturePdfTabSnapshot(blobUrl?: string): {
  activePageIdx: number;
  rotationDeg: number;
  initialRotationDeg?: number;
  blobUrl?: string;
  pagesJson: string;
  bookmarksJson?: string;
  initialPageCount?: number;
  viewLayout?: PdfViewLayoutMode;
  sidebarTab?: "thumbs" | "bookmarks";
  toolMode: string;
  rawIframe: boolean;
  watermarkText?: string;
  annotationsHidden?: boolean;
  ebookFontMode?: PdfEbookFontMode;
  measureStateJson?: string;
  signatureText?: string;
} {
  const fontMode = getPdfEbookFontMode();
  return {
    activePageIdx: activePdfPageIdx,
    rotationDeg: currentPdfRotationDeg,
    initialRotationDeg: loadedPdfInitialRotationDeg || undefined,
    blobUrl,
    pagesJson: JSON.stringify(pdfPagesStore, (propKey, propVal) => (propKey === "externalSourcePdfBytes" ? undefined : propVal)),
    bookmarksJson: JSON.stringify(pdfBookmarksStore),
    initialPageCount: loadedPdfInitialPageCount || undefined,
    viewLayout: pdfViewLayout,
    sidebarTab: pdfSidebarTab,
    toolMode: currentPdfTool,
    rawIframe: isShowingRawPdfIframe,
    watermarkText: pdfWatermarkText || undefined,
    annotationsHidden: arePdfAnnotationsHidden || undefined,
    ebookFontMode: fontMode !== "sans" ? fontMode : undefined,
    measureStateJson: serializePdfMeasureStateJson(),
    signatureText: customSignatureText || undefined
  };
}

export function restorePdfTabSnapshot(snap?: {
  activePageIdx: number;
  rotationDeg: number;
  initialRotationDeg?: number;
  pagesJson?: string;
  bookmarksJson?: string;
  initialPageCount?: number;
  viewLayout?: PdfViewLayoutMode;
  sidebarTab?: "thumbs" | "bookmarks";
  toolMode?: string;
  rawIframe?: boolean;
  watermarkText?: string;
  annotationsHidden?: boolean;
  ebookFontMode?: PdfEbookFontMode;
  measureStateJson?: string;
  signatureText?: string;
}, sourcePdfBytes?: Uint8Array): void {
  pdfTabSessionEpoch += 1;
  resetPdfContextEngineRuntime();
  setActiveTabSourcePdfBytes(sourcePdfBytes);
  activePdfPageIdx = snap?.activePageIdx ?? 0;
  currentPdfRotationDeg = ((snap?.rotationDeg ?? 0) % 360 + 360) % 360;
  loadedPdfInitialRotationDeg = ((snap?.initialRotationDeg ?? 0) % 360 + 360) % 360;
  currentPdfTool = (snap?.toolMode as PdfAnnotToolMode) ?? "hand";
  pdfViewLayout = snap?.viewLayout ?? "single";
  pdfSidebarTab = snap?.sidebarTab ?? "thumbs";
  isShowingRawPdfIframe = Boolean(snap?.rawIframe);
  pdfWatermarkText = snap?.watermarkText ?? "";
  arePdfAnnotationsHidden = Boolean(snap?.annotationsHidden);
  loadedPdfInitialPageCount = snap?.initialPageCount ?? 0;
  customSignatureText = snap?.signatureText ?? "";
  isPdfFindBarOpen = false;
  pdfFindQuery = "";
  activePdfFindHitCursor = 0;
  setPdfEbookFontMode(snap?.ebookFontMode ?? "sans");
  restorePdfMeasureStateJson(snap?.measureStateJson);
  restorePdfPagesAndBookmarksJson(snap?.pagesJson, snap?.bookmarksJson);
}

function restorePdfPagesAndBookmarksJson(pagesJson?: string, bookmarksJson?: string): void {
  pdfPagesStore.length = 0;
  if (pagesJson) {
    try {
      const parsed = JSON.parse(pagesJson) as PdfPageModel[];
      pdfPagesStore.push(...parsed);
    } catch (pdfRestoreErr: unknown) {
      if (pdfRestoreErr instanceof Error && pdfRestoreErr.message.length === 0) return;
    }
  }
  pdfBookmarksStore.length = 0;
  if (bookmarksJson) {
    try {
      const bookmarks = JSON.parse(bookmarksJson) as PdfBookmarkEntry[];
      pdfBookmarksStore.push(...bookmarks);
      setActivePdfExportBookmarks(pdfBookmarksStore);
    } catch (bmErr: unknown) {
      if (bmErr instanceof Error && bmErr.message.length === 0) return;
    }
  }
}

export function openPdfFindBarAndFocus(): void {
  isPdfFindBarOpen = true;
  pdfRefreshHook?.();
  if (typeof window !== "undefined" && typeof document !== "undefined") {
    window.setTimeout(() => {
      if (typeof document !== "undefined") document.getElementById("wo-pdf-find-input")?.focus();
    }, 0);
  }
}

export function exportAnnotatedPdfBytes(originalRawBytes?: Uint8Array): Uint8Array {
  ensurePdfPagesReady();
  const effectiveBaseBytes = originalRawBytes && originalRawBytes.byteLength > 0 ? originalRawBytes : undefined;
  if (effectiveBaseBytes) {
    const userRotationDeltaDeg = (((currentPdfRotationDeg - loadedPdfInitialRotationDeg) % 360) + 360) % 360;
    return exportIncrementalAnnotatedPdfBytes(
      effectiveBaseBytes,
      pdfPagesStore,
      userRotationDeltaDeg,
      pdfWatermarkText,
      false,
      currentPdfRotationDeg
    );
  }
  return serializePagesSubsetToPdf14Bytes(
    pdfPagesStore,
    currentPdfRotationDeg,
    pdfWatermarkText,
    false
  );
}

export function extractPdfPageSubsetToBytes(
  pageNumbers1Based: readonly number[],
  originalRawBytes?: Uint8Array
): Uint8Array {
  ensurePdfPagesReady();
  const seenPages = new Set<number>();
  const subsetModels: PdfPageModel[] = [];
  for (const rawNo of pageNumbers1Based) {
    const pageNo = Math.trunc(rawNo);
    if (pageNo >= 1 && pageNo <= pdfPagesStore.length && !seenPages.has(pageNo)) {
      seenPages.add(pageNo);
      subsetModels.push(pdfPagesStore[pageNo - 1]);
    }
  }
  if (subsetModels.length === 0 && pdfPagesStore.length > 0) {
    const fallbackPage = pdfPagesStore[Math.max(0, Math.min(pdfPagesStore.length - 1, activePdfPageIdx))];
    subsetModels.push(fallbackPage);
  }
  const activeBase = originalRawBytes ?? getActiveTabSourcePdfBytes();
  return serializePagesSubsetToPdf14Bytes(
    subsetModels,
    currentPdfRotationDeg,
    pdfWatermarkText,
    false,
    activeBase
  );
}

export function appendMergedPdfPages(newPages: PdfPageModel[]): number {
  ensurePdfPagesReady();
  if (newPages.length === 0) return pdfPagesStore.length;
  if (blockUnlessPdfReaderFullEditRole()) return pdfPagesStore.length;
  emitPdfBeforeMutateGuarded();
  newPages.forEach((incoming, incomingIdx) => {
    const safeTitle = incoming.pageTitle || (isEnglishLocale() ? `Merged Page ${pdfPagesStore.length + 1}` : `合并页 ${pdfPagesStore.length + 1}`);
    const bodyHtml = incoming.bodyHtml || buildFallbackPageBodyHtml(safeTitle, incoming.plainParagraphs, incoming.tableRows);
    const hasNativeBytes = Boolean((incoming.externalSourcePdfBytes && incoming.externalSourcePdfBytes.byteLength > 0) || incoming.sourceDocId);
    const resolvedDocId = incoming.externalSourcePdfBytes && incoming.externalSourcePdfBytes.byteLength > 0
      ? registerPdfSourceBytes(incoming.externalSourcePdfBytes, false)
      : incoming.sourceDocId;
    const pushed: PdfPageModel = {
      sourcePageIndex: hasNativeBytes ? (incoming.sourcePageIndex ?? incomingIdx) : undefined,
      sourceDocId: resolvedDocId,
      ...(incoming.pageRotationDeg !== undefined ? { pageRotationDeg: incoming.pageRotationDeg } : {}),
      ...(incoming.importedOrigAnnotObjIds ? { importedOrigAnnotObjIds: [...incoming.importedOrigAnnotObjIds] } : {}),
      ...(incoming.deletedOrigAnnotObjIds ? { deletedOrigAnnotObjIds: [...incoming.deletedOrigAnnotObjIds] } : {}),
      initialContentSignature: undefined,
      pageTitle: safeTitle,
      plainParagraphs: [...incoming.plainParagraphs],
      tableRows: incoming.tableRows.map((row) => [...row]),
      strokes: incoming.strokes.map((st) => ({ ...st, points: st.points.map((pt) => ({ ...pt })) })),
      bodyHtml
    };
    if (hasNativeBytes) {
      const incomingMutated =
        incoming.initialContentSignature !== undefined &&
        computePdfPageContentSignature(incoming) !== incoming.initialContentSignature;
      pushed.initialContentSignature = incomingMutated
        ? incoming.initialContentSignature
        : computePdfPageContentSignature(pushed);
      attachNonEnumerableExternalBytes(pushed, incoming.externalSourcePdfBytes);
    }
    pdfPagesStore.push(pushed);
  });
  syncPdfInlineRibbonControls();
  pdfMutateCallback?.();
  pdfRefreshHook?.();
  return pdfPagesStore.length;
}

export function exportPdfAnnotationsMarkdown(): string {
  ensurePdfPagesReady();
  return buildPdfAnnotationsMarkdownReport(pdfPagesStore);
}

export function clearAllPdfAnnotations(): number {
  if (!canClearAllPdfAnnotUnderActiveRole()) {
    showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
    return 0;
  }
  ensurePdfPagesReady();
  const existingCount = pdfPagesStore.reduce((acc, pg) => acc + pg.strokes.length, 0);
  if (existingCount === 0) return 0;
  emitPdfBeforeMutateGuarded();
  for (const pg of pdfPagesStore) {
    for (const st of pg.strokes) {
      if ((st as PdfRichStrokeRecord).subVariant !== "form_field") {
        recordDeletedPdfStrokeOrigId(pg.strokes, st, pg);
      }
    }
    pg.strokes = pg.strokes.filter((st) => (st as PdfRichStrokeRecord).subVariant === "form_field");
    recordDeletedPdfStrokeOrigId(pg.strokes, undefined, pg);
  }
  pdfMutateCallback?.();
  pdfRefreshHook?.();
  return existingCount;
}

export function addPdfBookmark(titleText?: string, targetPageIdx = activePdfPageIdx): boolean {
  if (!canMutatePdfBookmarksUnderActiveRole()) {
    showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
    return false;
  }
  ensurePdfPagesReady();
  const clampedIdx = Math.max(0, Math.min(pdfPagesStore.length - 1, targetPageIdx));
  const curPg = pdfPagesStore[clampedIdx];
  const bmTitle = titleText?.trim() || `${curPg?.pageTitle || `P.${clampedIdx + 1}`} (${pdfBookmarksStore.length + 1})`;
  emitPdfBeforeMutateGuarded();
  pdfBookmarksStore.push({ id: `bm_${Date.now()}_${pdfBookmarksStore.length + 1}`, title: bmTitle, pageIdx: clampedIdx });
  setActivePdfExportBookmarks(pdfBookmarksStore);
  pdfSidebarTab = "bookmarks";
  pdfMutateCallback?.();
  pdfRefreshHook?.();
  return true;
}

export function deletePdfBookmarkById(bookmarkId?: string): boolean {
  if (!canMutatePdfBookmarksUnderActiveRole()) {
    showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
    return false;
  }
  if (pdfBookmarksStore.length === 0) return false;
  const idx = bookmarkId ? pdfBookmarksStore.findIndex((bm) => bm.id === bookmarkId) : pdfBookmarksStore.length - 1;
  if (idx < 0) return false;
  emitPdfBeforeMutateGuarded();
  pdfBookmarksStore.splice(idx, 1);
  pdfMutateCallback?.();
  pdfRefreshHook?.();
  return true;
}

export function renamePdfBookmarkById(bookmarkId: string, nextTitle: string): boolean {
  if (!canMutatePdfBookmarksUnderActiveRole()) {
    showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
    return false;
  }
  const target = pdfBookmarksStore.find((bm) => bm.id === bookmarkId);
  const trimmed = nextTitle.trim();
  if (!target || !trimmed) return false;
  emitPdfBeforeMutateGuarded();
  target.title = trimmed;
  pdfMutateCallback?.();
  pdfRefreshHook?.();
  return true;
}

export function updatePdfAcroFormFieldValue(fieldKey: string, nextValue: string): boolean {
  if (!canEditPdfAcroFormControlsByRole()) {
    showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
    return false;
  }
  ensurePdfPagesReady();
  const cleanKey = fieldKey.trim() || "Field_1";
  emitPdfBeforeMutateGuarded();
  let updated = false;
  for (const pageItem of pdfPagesStore) {
    for (const strokeItem of pageItem.strokes as PdfRichStrokeRecord[]) {
      if (strokeItem.subVariant === "form_field" && strokeItem.formFieldKey === cleanKey) {
        strokeItem.formFieldValue = nextValue;
        strokeItem.freeText = `${cleanKey}: ${nextValue}`;
        strokeItem.labelText = strokeItem.freeText;
        updated = true;
      }
    }
  }
  if (!updated) {
    const curPg = pdfPagesStore[activePdfPageIdx] ?? pdfPagesStore[0]!;
    const prevCount = curPg.strokes.length;
    addFormFieldToPdfPage(curPg, cleanKey, nextValue);
    if (isCurrentPdfRotationSideways()) {
      for (let i = prevCount; i < curPg.strokes.length; i += 1) curPg.strokes[i]!.basisSideways = true;
    }
  }
  if (typeof document !== "undefined") {
    document.querySelectorAll<HTMLInputElement>(`[data-acroform-field="${cleanKey}"]`).forEach((el) => { el.value = nextValue; });
  }
  pdfMutateCallback?.();
  pdfRefreshHook?.();
  return true;
}

export function clearOrResetPdfFormFields(): number {
  if (!canEditPdfAcroFormControlsByRole()) {
    showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
    return 0;
  }
  ensurePdfPagesReady();
  let resetCount = 0;
  for (const pageItem of pdfPagesStore) {
    for (const strokeItem of pageItem.strokes as PdfRichStrokeRecord[]) {
      if (strokeItem.subVariant === "form_field" && (strokeItem.formFieldValue ?? "") !== "") {
        resetCount += 1;
      }
    }
  }
  emitPdfBeforeMutateGuarded();
  for (const pageItem of pdfPagesStore) {
    for (const strokeItem of pageItem.strokes as PdfRichStrokeRecord[]) {
      if (strokeItem.subVariant === "form_field") {
        strokeItem.formFieldValue = "";
        strokeItem.freeText = `${strokeItem.formFieldKey ?? "Field"}: `;
        strokeItem.labelText = strokeItem.freeText;
      }
    }
  }
  if (typeof document !== "undefined") {
    document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("[data-pdf-form-field], [data-acroform-field], .wo-pdf-form-control").forEach((el) => { el.value = ""; });
  }
  pdfMutateCallback?.();
  pdfRefreshHook?.();
  return resetCount;
}

export function addPdfFreeTextAnnotation(
  pageIdx: number,
  xNorm: number,
  yNorm: number,
  text: string,
  colorHex = "#1e293b",
  fontSizePt = 13
): PdfStrokeRecord | null {
  if (!canDrawPdfAnnotUnderActiveRole("freetext")) {
    showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
    return null;
  }
  ensurePdfPagesReady();
  const trimmedText = text.trim();
  if (!trimmedText || pdfPagesStore.length === 0) return null;
  const clampedIdx = Math.max(0, Math.min(pdfPagesStore.length - 1, Math.trunc(pageIdx)));
  const targetPage = pdfPagesStore[clampedIdx];
  const { canvasW, canvasH, isSideways } = getActivePdfAnnotCanvasDims(resolvePageVisualRotationDeg(targetPage));
  const pixelX = xNorm >= 0 && xNorm <= 1 ? xNorm * canvasW : Math.max(0, Math.min(canvasW, xNorm));
  const pixelY = yNorm >= 0 && yNorm <= 1 ? yNorm * canvasH : Math.max(0, Math.min(canvasH, yNorm));
  emitPdfBeforeMutateGuarded();
  const createdRecord: PdfStrokeRecord = {
    tool: "freetext",
    points: [{ x: Math.round(pixelX), y: Math.round(pixelY) }],
    ...(isSideways ? { basisSideways: true } : {}),
    freeText: trimmedText,
    labelText: trimmedText,
    colorHex,
    fontSizePt
  };
  targetPage.strokes.push(createdRecord);
  pdfMutateCallback?.();
  pdfRefreshHook?.();
  return createdRecord;
}

function escapePdfHtml(raw: string): string {
  return raw.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function buildFallbackPageTableHtml(tableRows: readonly string[][]): string {
  if (tableRows.length === 0) return "";
  const trMarkup = tableRows
    .map((rowCells, rIdx) => {
      const cellTag = rIdx === 0 ? "th" : "td";
      const cellCss = rIdx === 0 ? "border:1px solid #cfd6e2;padding:6px 8px;background:#f2f4f8;text-align:left;" : "border:1px solid #cfd6e2;padding:6px 8px;";
      const inner = rowCells.map((val) => `<${cellTag} style="${cellCss}">${escapePdfHtml(val)}</${cellTag}>`).join("");
      return `<tr>${inner}</tr>`;
    })
    .join("");
  return `<table style="width:100%;border-collapse:collapse;margin-top:14px;font-size:12px;"><tbody>${trMarkup}</tbody></table>`;
}

function buildFallbackPageBodyHtml(
  titleText: string,
  paragraphs: readonly string[],
  tableRows: readonly string[][] = []
): string {
  const titleHtml = titleText.trim() ? `<h2 style="margin-bottom:10px;">${escapePdfHtml(titleText)}</h2>` : "";
  const paraMarkup = paragraphs
    .filter((ln) => ln.trim().length > 0)
    .map((ln) => `<p style="margin:6px 0;line-height:1.65;">${escapePdfHtml(ln)}</p>`)
    .join("");
  const tableMarkup = buildFallbackPageTableHtml(tableRows);
  const fullMarkup = `${titleHtml}${paraMarkup}${tableMarkup}`;
  return fullMarkup || '<div class="wo-pdf-blank-body" style="min-height:240px;"></div>';
}

function getEffectiveSignatureText(): string {
  return customSignatureText || t("pdf.signature.defaultText");
}

function populateDemoPage1Content(pageModel: PdfPageModel): void {
  const colFeature = t("pdf.demo.colFeature");
  const colDesc = t("pdf.demo.colDesc");
  const rowAnnot = [t("pdf.demo.rowAnnot"), t("pdf.demo.rowAnnotDesc")];
  const rowSign = [t("pdf.demo.rowSign"), t("pdf.demo.rowSignDesc")];
  const rowConvert = [t("pdf.demo.rowConvert"), t("pdf.demo.rowConvertDesc")];
  pageModel.pageTitle = t("pdf.demo.page1Title");
  pageModel.plainParagraphs = [
    t("pdf.demo.page1Heading"),
    t("pdf.demo.page1Intro"),
    t("pdf.demo.page1Summary")
  ];
  pageModel.tableRows = [[colFeature, colDesc], rowAnnot, rowSign, rowConvert];
  pageModel.bodyHtml = [
    `<h2 style="margin-bottom:12px;">${escapePdfHtml(t("pdf.demo.page1Heading"))}</h2>`,
    `<p style="margin-bottom:14px;">${escapePdfHtml(t("pdf.demo.page1Intro"))}</p>`,
    `<div style="background:#fff8e6;border-left:4px solid #faad14;padding:12px 16px;margin:16px 0;">`,
    `<strong>${escapePdfHtml(t("pdf.demo.page1TipLabel"))}</strong> ${escapePdfHtml(t("pdf.demo.page1TipBody"))}`,
    `</div>`,
    `<table style="width:100%;border-collapse:collapse;margin-top:18px;font-size:12px;">`,
    `<thead><tr style="background:#f2f4f8;"><th style="border:1px solid #cfd6e2;padding:8px;text-align:left;">${escapePdfHtml(colFeature)}</th><th style="border:1px solid #cfd6e2;padding:8px;text-align:left;">${escapePdfHtml(colDesc)}</th></tr></thead>`,
    `<tbody>`,
    `<tr><td style="border:1px solid #cfd6e2;padding:8px;">${escapePdfHtml(rowAnnot[0])}</td><td style="border:1px solid #cfd6e2;padding:8px;">${escapePdfHtml(rowAnnot[1])}</td></tr>`,
    `<tr><td style="border:1px solid #cfd6e2;padding:8px;">${escapePdfHtml(rowSign[0])}</td><td style="border:1px solid #cfd6e2;padding:8px;">${escapePdfHtml(rowSign[1])}</td></tr>`,
    `<tr><td style="border:1px solid #cfd6e2;padding:8px;">${escapePdfHtml(rowConvert[0])}</td><td style="border:1px solid #cfd6e2;padding:8px;">${escapePdfHtml(rowConvert[1])}</td></tr>`,
    `</tbody></table>`
  ].join("");
}

function populateDemoPage2Content(pageModel: PdfPageModel): void {
  pageModel.pageTitle = t("pdf.demo.page2Title");
  pageModel.plainParagraphs = [t("pdf.demo.page2Heading"), t("pdf.demo.page2Summary")];
  pageModel.tableRows = [
    [t("pdf.demo.colFeature"), t("pdf.demo.colDesc")],
    [t("pdf.demo.rowESign"), t("pdf.demo.rowESignDesc")],
    [t("pdf.demo.rowPageOrg"), t("pdf.demo.rowPageOrgDesc")]
  ];
  pageModel.bodyHtml = [
    `<h2 style="margin-bottom:12px;">${escapePdfHtml(t("pdf.demo.page2Heading"))}</h2>`,
    `<p style="margin-bottom:12px;">${escapePdfHtml(t("pdf.demo.page2Intro"))}</p>`,
    `<ul style="padding-left:20px;line-height:1.9;">`,
    `<li>${escapePdfHtml(t("pdf.demo.page2Bullet1"))}</li>`,
    `<li>${escapePdfHtml(t("pdf.demo.page2Bullet2"))}</li>`,
    `</ul>`
  ].join("");
}

function refreshPresetPageLocale(pageModel: PdfPageModel): void {
  if (pageModel.presetKind === "demo1") {
    populateDemoPage1Content(pageModel);
  } else if (pageModel.presetKind === "demo2") {
    populateDemoPage2Content(pageModel);
  } else if (pageModel.presetKind === "blank" && pageModel.presetPageNo !== undefined) {
    const heading = t("pdf.page.newBlankHeading", { page: pageModel.presetPageNo });
    pageModel.pageTitle = t("pdf.page.newBlankTitle", { page: pageModel.presetPageNo });
    pageModel.plainParagraphs = [heading];
    pageModel.bodyHtml = `<h2>${escapePdfHtml(heading)}</h2><p>${escapePdfHtml(t("pdf.page.newBlankDesc"))}</p>`;
  }
}

function ensurePdfPagesReady(): void {
  if (pdfPagesStore.length === 0) {
    pdfPagesStore.push(
      { presetKind: "demo1", pageTitle: "", bodyHtml: "", plainParagraphs: [], tableRows: [], strokes: [] },
      { presetKind: "demo2", pageTitle: "", bodyHtml: "", plainParagraphs: [], tableRows: [], strokes: [] }
    );
  }
  for (const pageItem of pdfPagesStore) {
    refreshPresetPageLocale(pageItem);
  }
}

function restoreBookmarksFromExtractedPages(extractedPages: readonly ExtractedPdfPageData[]): void {
  pdfBookmarksStore.length = 0;
  const embeddedBookmarks = (extractedPages[0] as (ExtractedPdfPageData & { bookmarks?: Array<{ title: string; pageIdx: number }> }) | undefined)?.bookmarks;
  if (Array.isArray(embeddedBookmarks)) {
    for (const bm of embeddedBookmarks) {
      pdfBookmarksStore.push({ id: `bm-restored-${pdfBookmarksStore.length + 1}`, title: bm.title, pageIdx: bm.pageIdx });
    }
  }
  setActivePdfExportBookmarks(pdfBookmarksStore);
}

export function loadExtractedPdfPagesIntoStore(
  extractedPages: ExtractedPdfPageData[],
  explicitSourceBytes?: Uint8Array
): void {
  if (extractedPages.length === 0) return;
  pdfPagesStore.length = 0;
  restoreBookmarksFromExtractedPages(extractedPages);
  const primaryBytes = explicitSourceBytes ?? extractedPages[0]?.externalSourcePdfBytes;
  setActiveTabSourcePdfBytes(primaryBytes);
  const fallbackDocId = primaryBytes ? registerPdfSourceBytes(primaryBytes, true) : undefined;
  let detectedWatermark = "";
  let detectedRotation: number | undefined;
  extractedPages.forEach((pg, pageIdx) => {
    if (!detectedWatermark && pg.watermarkText) detectedWatermark = pg.watermarkText;
    if (detectedRotation === undefined && pg.rotationDeg !== undefined) detectedRotation = pg.rotationDeg;
    const cleanParas = pg.rawParagraphs ?? pg.paragraphs;
    const restoredStrokes: PdfStrokeRecord[] = (pg.strokes ?? []).map((st) => cloneExtractedPdfStrokeRecord(st));
    const bodyHtml = buildFallbackPageBodyHtml(pg.title, cleanParas, pg.tableRows);
    const model: PdfPageModel = {
      sourcePageIndex: pg.sourcePageIndex ?? pageIdx,
      sourceDocId: pg.sourceDocId ?? fallbackDocId,
      ...(pg.rotationDeg !== undefined ? { pageRotationDeg: ((pg.rotationDeg % 360) + 360) % 360 } : {}),
      ...(pg.importedOrigAnnotObjIds ? { importedOrigAnnotObjIds: [...pg.importedOrigAnnotObjIds] } : {}),
      pageTitle: pg.title,
      plainParagraphs: [...cleanParas],
      tableRows: pg.tableRows.map((row) => [...row]),
      strokes: restoredStrokes,
      bodyHtml
    };
    model.initialContentSignature = computePdfPageContentSignature(model);
    attachNonEnumerableExternalBytes(model, pg.externalSourcePdfBytes ?? primaryBytes);
    pdfPagesStore.push(model);
  });
  loadedPdfInitialPageCount = pdfPagesStore.length;
  pdfWatermarkText = detectedWatermark;
  loadedPdfInitialRotationDeg = ((detectedRotation ?? 0) % 360 + 360) % 360;
  currentPdfRotationDeg = loadedPdfInitialRotationDeg;
  activePdfPageIdx = 0;
  isShowingRawPdfIframe = false;
}

export function exportActivePdfPagesToWriterHtml(): string {
  ensurePdfPagesReady();
  return pdfPagesStore
    .map((pg) => {
      const spans = pg.plainParagraphs.map((txt, idx) => ({
        text: txt,
        x: 40,
        y: 80 + idx * 20,
        width: Math.min(500, txt.length * 10),
        height: 14,
        fontSize: idx === 0 && txt.length < 30 ? 15 : 11
      }));
      const reconstructed = spans.length > 0 ? reconstructPdfGeometricLayout(spans, 595).reconstructedHtml : "";
      const tblRows = pg.tableRows
        .filter((rowCells) => rowCells.length >= 2)
        .map(
          (rowCells) =>
            `<tr>${rowCells.map((cellText) => `<td style="border:1px solid #94a3b8;padding:6px;">${escapePdfHtml(cellText)}</td>`).join("")}</tr>`
        )
        .join("");
      const tblBlock = tblRows ? `<table style="width:100%;border-collapse:collapse;margin:12px 0;">${tblRows}</table>` : "";
      return `<h2>${escapePdfHtml(pg.pageTitle)}</h2>${reconstructed}${tblBlock}`;
    })
    .join("<hr/>");
}

export function exportActivePdfPagesToEtRows(): string[][] {
  ensurePdfPagesReady();
  const allRows: string[][] = [];
  for (const pg of pdfPagesStore) {
    for (const row of pg.tableRows) {
      if (row.length > 0) allRows.push(row);
    }
    if (pg.tableRows.length === 0) {
      for (const para of pg.plainParagraphs) allRows.push([pg.pageTitle, para]);
    }
  }
  return allRows;
}

function drawStampOrSignatureOnCtx(ctx: CanvasRenderingContext2D, item: PdfStrokeRecord): void {
  const anchor = item.points[0];
  if (item.tool === "signature") {
    const signLabel = item.isDefaultLabel ? getEffectiveSignatureText() : (item.labelText || getEffectiveSignatureText());
    ctx.save();
    ctx.translate(anchor.x, anchor.y);
    ctx.rotate(-0.06);
    ctx.fillStyle = "#1e3a8a";
    ctx.font = 'italic 26px "汉仪楷体 (HYKaiTiJ)", cursive';
    ctx.textAlign = "center";
    ctx.fillText(signLabel, 0, 0);
    ctx.strokeStyle = "rgba(30, 58, 138, 0.45)";
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(-72, 8);
    ctx.lineTo(72, 8);
    ctx.stroke();
    ctx.restore();
    return;
  }
  const stampLabel = item.isDefaultLabel ? t("pdf.annot.verifyStamp") : (item.labelText || t("pdf.annot.reviewedStamp"));
  ctx.strokeStyle = "rgba(217, 48, 38, 0.88)";
  ctx.fillStyle = "rgba(217, 48, 38, 0.88)";
  ctx.lineWidth = 3;
  ctx.strokeRect(anchor.x - 62, anchor.y - 22, 124, 44);
  ctx.font = "bold 14px sans-serif";
  ctx.textAlign = "center";
  ctx.fillText(stampLabel, anchor.x, anchor.y + 5);
}

function drawHorizontalMarkupLine(
  ctx: CanvasRenderingContext2D,
  p0: { x: number; y: number },
  pLast: { x: number; y: number },
  strokeCss: string,
  width: number,
  dy = 0
): void {
  ctx.strokeStyle = strokeCss;
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.moveTo(p0.x, p0.y + dy);
  ctx.lineTo(pLast.x, p0.y + dy);
  ctx.stroke();
}

export function resolvePdfPaintCssColor(rawColor: string | undefined, alpha = 1, softMaskLum?: number): string {
  const clean = (rawColor ?? "").trim();
  const maskFactor = softMaskLum !== undefined
    ? computeSoftMaskFactor(softMaskLum * 255, softMaskLum * 255, softMaskLum * 255, alpha, "Luminosity")
    : computeSoftMaskFactor(255, 255, 255, alpha, "Alpha");
  const cmykMatch = clean.match(/^cmyk\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*\)$/i);
  if (cmykMatch) {
    const [r, g, b] = convertCmykToSrgb(Number(cmykMatch[1]), Number(cmykMatch[2]), Number(cmykMatch[3]), Number(cmykMatch[4]));
    const mr = Math.round(blendPdfChannel(1, r / 255, "Normal") * 255);
    const mg = Math.round(blendPdfChannel(1, g / 255, "Normal") * 255);
    const mb = Math.round(blendPdfChannel(1, b / 255, "Normal") * 255);
    return `rgba(${mr}, ${mg}, ${mb}, ${maskFactor.toFixed(3)})`;
  }
  const sepMatch = clean.match(/^separation\(\s*([\d.]+)\s*\)$/i);
  if (sepMatch) {
    const [r, g, b] = convertSeparationTintToSrgb(Number(sepMatch[1]), [0, 0.85, 0.9, 0.05]);
    return `rgba(${r}, ${g}, ${b}, ${maskFactor.toFixed(3)})`;
  }
  return clean || "#1e293b";
}

function drawTextOrNoteStrokeOnCtx(ctx: CanvasRenderingContext2D, item: PdfStrokeRecord, p0: { x: number; y: number }): void {
  if (item.tool === "freetext") {
    const freeTxt = item.freeText ?? item.labelText ?? "";
    const pxSize = Math.round((item.fontSizePt ?? 13) * 1.33);
    ctx.fillStyle = resolvePdfPaintCssColor(item.colorHex);
    ctx.font = `${pxSize}px sans-serif`;
    ctx.textAlign = "left";
    ctx.fillText(freeTxt, p0.x, p0.y);
  } else if (item.tool === "note") {
    const noteLabel = item.noteTimeText ? t("pdf.annot.noteWithTime", { time: item.noteTimeText }) : (item.labelText || t("pdf.annot.noteFallback"));
    ctx.fillStyle = "#fef9c3";
    ctx.strokeStyle = "#eab308";
    ctx.fillRect(p0.x, p0.y, 176, 36);
    ctx.strokeRect(p0.x, p0.y, 176, 36);
    ctx.fillStyle = "#854d0e";
    ctx.font = "12px sans-serif";
    ctx.fillText(noteLabel, p0.x + 8, p0.y + 22);
  }
}

function drawSinglePdfStroke(ctx: CanvasRenderingContext2D, item: PdfStrokeRecord): void {
  if (drawRichPdfStrokeIfExtended(ctx, item)) return;
  const p0 = item.points[0];
  const pLast = item.points[item.points.length - 1];
  if (item.tool === "highlight") {
    drawHorizontalMarkupLine(ctx, p0, pLast, "rgba(250, 204, 21, 0.45)", 18);
  } else if (item.tool === "underline") {
    drawHorizontalMarkupLine(ctx, p0, pLast, "#16a34a", 2, 7);
  } else if (item.tool === "strikeout") {
    drawHorizontalMarkupLine(ctx, p0, pLast, "#dc2626", 2);
  } else if (item.tool === "rect") {
    ctx.strokeStyle = "#d93026";
    ctx.lineWidth = 2.5;
    ctx.strokeRect(p0.x, p0.y, pLast.x - p0.x, pLast.y - p0.y);
  } else if (item.tool === "graffiti") {
    ctx.strokeStyle = "#ef4444";
    ctx.lineWidth = 2.5;
    ctx.lineCap = "round";
    ctx.beginPath();
    item.points.forEach((pt, idx) => (idx === 0 ? ctx.moveTo(pt.x, pt.y) : ctx.lineTo(pt.x, pt.y)));
    ctx.stroke();
  } else if (item.tool === "stamp" || item.tool === "signature") {
    drawStampOrSignatureOnCtx(ctx, item);
  } else {
    drawTextOrNoteStrokeOnCtx(ctx, item, p0);
  }
}

function repaintPdfAnnotCanvas(canvasEl: HTMLCanvasElement, strokes: PdfStrokeRecord[]): void {
  canvasEl.dataset.annotationsHidden = arePdfAnnotationsHidden ? "1" : "0";
  canvasEl.dataset.renderedStrokeCount = arePdfAnnotationsHidden ? "0" : String(strokes.length);
  const ctx = canvasEl.getContext("2d");
  if (!ctx) return;
  ctx.clearRect(0, 0, canvasEl.width, canvasEl.height);
  if (arePdfAnnotationsHidden) return;
  for (const item of strokes) {
    if (item.points.length === 0) continue;
    ctx.save();
    drawSinglePdfStroke(ctx, item);
    ctx.restore();
  }
}

function openPdfSignatureConfigModal(onConfirmed: (signText: string) => void): void {
  if (typeof document === "undefined") return;
  document.getElementById(PDF_SIGN_MODAL_ID)?.remove();
  const backdrop = document.createElement("div");
  backdrop.id = PDF_SIGN_MODAL_ID;
  backdrop.className = "wo-modal-backdrop";
  backdrop.style.zIndex = "10035";
  const box = document.createElement("div");
  box.className = "wo-modal-dialog";
  box.style.cssText = "width:400px;border-radius:10px;padding:18px;";
  const title = document.createElement("div");
  title.style.cssText = "font-weight:700;font-size:14px;margin-bottom:10px;color:var(--text-primary);";
  title.textContent = t("pdf.signature.modalTitle");
  const input = document.createElement("input");
  input.type = "text";
  input.value = getEffectiveSignatureText();
  input.style.cssText = 'width:100%;padding:8px 10px;border:1px solid var(--ribbon-border);border-radius:6px;font-family:"汉仪楷体 (HYKaiTiJ)",cursive;font-size:20px;margin-bottom:12px;box-sizing:border-box;';
  const okBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("pdf.signature.confirmBtn") });
  okBtn.style.cssText = "background:#d93026;color:#fff;border-color:#d93026;width:100%;padding:6px;";
  okBtn.addEventListener("click", () => {
    customSignatureText = input.value.trim() || t("pdf.signature.fallbackText");
    backdrop.remove();
    onConfirmed(customSignatureText);
  });
  box.append(title, input, okBtn);
  backdrop.appendChild(box);
  document.body.appendChild(backdrop);
  input.focus();
}

function createPointStampStroke(
  pt: { x: number; y: number },
  toolKind: "stamp" | "signature" | "note",
  isSideways = false
): PdfStrokeRecord {
  const timeStr = new Date().toLocaleTimeString();
  const isDefault = toolKind === "stamp" || (toolKind === "signature" && !customSignatureText);
  const labelText =
    toolKind === "signature"
      ? getEffectiveSignatureText()
      : toolKind === "stamp"
        ? t("pdf.annot.verifyStamp")
        : t("pdf.annot.noteWithTime", { time: timeStr });
  return {
    tool: toolKind,
    points: [pt],
    ...(isSideways ? { basisSideways: true } : {}),
    labelText,
    isDefaultLabel: isDefault,
    noteTimeText: toolKind === "note" ? timeStr : undefined
  };
}

function resolveUnrotatedScaledSize(
  rectW: number,
  rectH: number,
  logicalW: number,
  logicalH: number,
  rotRad: number
): { unrotW: number; unrotH: number } {
  const absCos = Math.abs(Math.cos(rotRad));
  const absSin = Math.abs(Math.sin(rotRad));
  const det = absCos * absCos - absSin * absSin;
  if (Math.abs(det) > 0.0001) {
    const solvedW = (absCos * rectW - absSin * rectH) / det;
    const solvedH = (absCos * rectH - absSin * rectW) / det;
    if (solvedW > 0.5 && solvedH > 0.5) {
      return { unrotW: solvedW, unrotH: solvedH };
    }
  }
  const uniformScale = rectW / Math.max(1, logicalW * absCos + logicalH * absSin);
  return {
    unrotW: Math.max(1, logicalW * uniformScale),
    unrotH: Math.max(1, logicalH * uniformScale)
  };
}

export function mapClientToRotatedCanvasPt(
  ev: Pick<MouseEvent, "clientX" | "clientY" | "offsetX" | "offsetY">,
  canvasEl: HTMLCanvasElement,
  explicitRotationDeg?: number
): { x: number; y: number } {
  const logicalW = canvasEl.width || PDF_CANVAS_W;
  const logicalH = canvasEl.height || PDF_CANVAS_H;
  const rect = canvasEl.getBoundingClientRect();
  if (Number.isFinite(ev.clientX) && Number.isFinite(ev.clientY) && rect.width > 0 && rect.height > 0) {
    const deg = ((explicitRotationDeg ?? currentPdfRotationDeg) % 360 + 360) % 360;
    if (deg === 0) {
      const normX = (ev.clientX - rect.left) / rect.width;
      const normY = (ev.clientY - rect.top) / rect.height;
      return {
        x: Math.max(0, Math.min(logicalW, normX * logicalW)),
        y: Math.max(0, Math.min(logicalH, normY * logicalH))
      };
    }
    const rotRad = (deg * Math.PI) / 180;
    const invRad = -rotRad;
    const deltaX = ev.clientX - (rect.left + rect.width / 2);
    const deltaY = ev.clientY - (rect.top + rect.height / 2);
    const unrotX = deltaX * Math.cos(invRad) - deltaY * Math.sin(invRad);
    const unrotY = deltaX * Math.sin(invRad) + deltaY * Math.cos(invRad);
    const { unrotW, unrotH } = resolveUnrotatedScaledSize(rect.width, rect.height, logicalW, logicalH, rotRad);
    return {
      x: Math.max(0, Math.min(logicalW, (unrotX / unrotW + 0.5) * logicalW)),
      y: Math.max(0, Math.min(logicalH, (unrotY / unrotH + 0.5) * logicalH))
    };
  }
  if (typeof ev.offsetX === "number" && typeof ev.offsetY === "number" && (ev.offsetX !== 0 || ev.offsetY !== 0)) {
    const scaleX = canvasEl.clientWidth > 0 ? logicalW / canvasEl.clientWidth : 1;
    const scaleY = canvasEl.clientHeight > 0 ? logicalH / canvasEl.clientHeight : 1;
    return { x: ev.offsetX * scaleX, y: ev.offsetY * scaleY };
  }
  return {
    x: Number(ev.clientX ?? ev.offsetX) || 0,
    y: Number(ev.clientY ?? ev.offsetY) || 0
  };
}

function markNewlyAppendedStrokesSideways(pageModel: PdfPageModel, prevLen: number, isSideways: boolean): void {
  if (!isSideways) return;
  for (let i = prevLen; i < pageModel.strokes.length; i += 1) {
    pageModel.strokes[i]!.basisSideways = true;
  }
}

function tryDispatchContextMouseDownOnPdfCanvas(
  canvasEl: HTMLCanvasElement,
  pageModel: PdfPageModel,
  pt: { x: number; y: number },
  isSideways: boolean,
  onStartStroke: (stroke: PdfStrokeRecord) => void
): boolean {
  const prevLen = pageModel.strokes.length;
  const ctxDown = handlePdfContextCanvasMouseDown(pageModel, pt, currentPdfTool, emitPdfBeforeMutateGuarded);
  markNewlyAppendedStrokesSideways(pageModel, prevLen, isSideways);
  if (ctxDown.handledPointOnly) {
    repaintPdfAnnotCanvas(canvasEl, pageModel.strokes);
    if (getPdfMeasureState().mode === "none") pdfMutateCallback?.();
    return true;
  }
  if (ctxDown.createdContinuousStroke) {
    if (isSideways) ctxDown.createdContinuousStroke.basisSideways = true;
    onStartStroke(ctxDown.createdContinuousStroke);
    repaintPdfAnnotCanvas(canvasEl, pageModel.strokes);
    return true;
  }
  return false;
}

function bindPdfAnnotPointerEvents(canvasEl: HTMLCanvasElement, pageModel: PdfPageModel, pageIndex: number): void {
  let activeStroke: PdfStrokeRecord | null = null;
  const armMouseUp = (): void => attachSingleShotPdfMouseUp(() => activeStroke, (nextSt) => { activeStroke = nextSt; });
  canvasEl.addEventListener("mousedown", (downEv) => {
    if (downEv.button !== 0) return;
    const roleMode = getActiveEditorGranularRole();
    if (roleMode === "strict_readonly" || roleMode === "custom_filter_only") {
      if (currentPdfTool !== "hand") showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
      return;
    }
    const pt = mapClientToRotatedCanvasPt(downEv, canvasEl, 0);
    const isSideways = canvasEl.width === PDF_CANVAS_H && canvasEl.height === PDF_CANVAS_W;
    if ((roleMode === "full_edit" || roleMode === "review_only") && tryDispatchContextMouseDownOnPdfCanvas(canvasEl, pageModel, pt, isSideways, (st) => { activeStroke = st; armMouseUp(); })) {
      return;
    }
    if (currentPdfTool === "hand") return;
    if (!canDrawPdfAnnotUnderActiveRole(currentPdfTool)) { showCommandExecutionToast(t("docspace.editor.readOnlyBadge")); return; }
    if (currentPdfTool === "freetext") { handleFreeTextCanvasClick(pageIndex, pt); return; }
    emitPdfBeforeMutateGuarded();
    if (currentPdfTool === "stamp" || currentPdfTool === "signature" || currentPdfTool === "note") {
      pageModel.strokes.push(createPointStampStroke(pt, currentPdfTool, isSideways));
      repaintPdfAnnotCanvas(canvasEl, pageModel.strokes);
      pdfMutateCallback?.();
      return;
    }
    activeStroke = { tool: currentPdfTool, points: [pt], ...(isSideways ? { basisSideways: true } : {}) };
    pageModel.strokes.push(activeStroke);
    armMouseUp();
  });
  bindPdfAnnotMoveOnly(canvasEl, pageModel, () => activeStroke);
}

let activePdfWindowMouseUp: (() => void) | null = null;
let continuousScrollRafId = 0;

export function disposePdfReaderCanvasListeners(): void {
  if (activePdfWindowMouseUp && typeof window !== "undefined") {
    window.removeEventListener("mouseup", activePdfWindowMouseUp);
  }
  activePdfWindowMouseUp = null;
  if (continuousScrollRafId && typeof window !== "undefined" && typeof window.cancelAnimationFrame === "function") {
    window.cancelAnimationFrame(continuousScrollRafId);
  }
  continuousScrollRafId = 0;
}

function attachSingleShotPdfMouseUp(
  getActive: () => PdfStrokeRecord | null,
  setActive: (next: PdfStrokeRecord | null) => void
): void {
  if (typeof window === "undefined") return;
  disposePdfReaderCanvasListeners();
  const onWindowUp = (): void => {
    window.removeEventListener("mouseup", onWindowUp);
    if (activePdfWindowMouseUp === onWindowUp) {
      activePdfWindowMouseUp = null;
    }
    if (!getActive()) return;
    setActive(null);
    pdfMutateCallback?.();
  };
  activePdfWindowMouseUp = onWindowUp;
  window.addEventListener("mouseup", onWindowUp);
}

function handleFreeTextCanvasClick(pageIndex: number, pt: { x: number; y: number }): void {
  const { canvasW, canvasH } = getActivePdfAnnotCanvasDims(resolvePageVisualRotationDeg(pdfPagesStore[pageIndex]));
  if (pendingFreeTextDraft) {
    addPdfFreeTextAnnotation(pageIndex, pt.x / canvasW, pt.y / canvasH, pendingFreeTextDraft);
    return;
  }
  openPdfFreeTextModal("", (txt, hex) => {
    pendingFreeTextDraft = txt;
    addPdfFreeTextAnnotation(pageIndex, pt.x / canvasW, pt.y / canvasH, txt, hex);
  });
}

function bindPdfAnnotMoveOnly(
  canvasEl: HTMLCanvasElement,
  pageModel: PdfPageModel,
  getActive: () => PdfStrokeRecord | null
): void {
  canvasEl.addEventListener("mousemove", (moveEv) => {
    const cur = getActive();
    if (!cur) return;
    cur.points.push(mapClientToRotatedCanvasPt(moveEv, canvasEl, 0));
    repaintPdfAnnotCanvas(canvasEl, pageModel.strokes);
  });
}

export function getPdfBookmarksSnapshot(): ReadonlyArray<PdfBookmarkEntry> {
  return pdfBookmarksStore;
}

function decodeHtmlEntitiesInSegment(rawSeg: string): string {
  return rawSeg.replace(/&(?:#(\d+)|#x([0-9a-fA-F]+)|([a-zA-Z][a-zA-Z0-9]*));/g, (full, dec, hex, named) => {
    if (dec) return String.fromCodePoint(Number.parseInt(dec, 10));
    if (hex) return String.fromCodePoint(Number.parseInt(hex, 16));
    const lower = String(named).toLowerCase();
    if (lower === "lt") return "<";
    if (lower === "gt") return ">";
    if (lower === "amp") return "&";
    if (lower === "quot") return '"';
    if (lower === "apos") return "'";
    if (lower === "nbsp") return "\u00a0";
    return full;
  });
}

function escapePlainTextToSafeHtml(plain: string): string {
  return plain
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function highlightPdfBodyHtml(bodyHtml: string, rawQuery: string): string {
  const kw = rawQuery.trim();
  if (!kw) return bodyHtml;
  const escapedKw = kw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const matchRe = new RegExp(`(${escapedKw})`, "gi");
  return bodyHtml
    .split(/(<[^>]+>)/g)
    .map((seg, idx) => {
      if (idx % 2 === 1 || !seg) return seg;
      const decoded = decodeHtmlEntitiesInSegment(seg);
      if (!matchRe.test(decoded)) return seg;
      matchRe.lastIndex = 0;
      return decoded
        .split(matchRe)
        .map((part, pIdx) =>
          pIdx % 2 === 1
            ? `<mark class="wo-pdf-find-mark" style="background:#fde047;color:#1e293b;padding:0 1px;border-radius:2px;">${escapePlainTextToSafeHtml(part)}</mark>`
            : escapePlainTextToSafeHtml(part)
        )
        .join("");
    })
    .join("");
}

export function collectPdfFindMatches(rawQuery: string): Array<{ pageIdx: number; hitOrder: number }> {
  ensurePdfPagesReady();
  const kw = rawQuery.trim().toLowerCase();
  if (!kw) return [];
  const hits: Array<{ pageIdx: number; hitOrder: number }> = [];
  pdfPagesStore.forEach((pg, pageIdx) => {
    const plainSource = [pg.pageTitle, ...pg.plainParagraphs, ...pg.tableRows.flat()].join("\n").toLowerCase();
    let fromPos = 0;
    let order = 0;
    while (fromPos <= plainSource.length - kw.length) {
      const foundAt = plainSource.indexOf(kw, fromPos);
      if (foundAt < 0) break;
      hits.push({ pageIdx, hitOrder: order });
      order += 1;
      fromPos = foundAt + Math.max(1, kw.length);
    }
  });
  return hits;
}

function appendPdfBookmarkSidebarItems(sidebar: HTMLElement, onSelectPage: (idx: number) => void): void {
  const entries: PdfBookmarkEntry[] = pdfBookmarksStore.length > 0
    ? pdfBookmarksStore
    : pdfPagesStore.map((pg, idx) => ({ id: `outline-${idx}`, title: pg.pageTitle || `P.${idx + 1}`, pageIdx: idx }));
  entries.forEach((bm) => {
    const item = document.createElement("div");
    item.className = bm.pageIdx === activePdfPageIdx ? "wpp-slide-thumb active" : "wpp-slide-thumb";
    item.dataset.pdfBookmarkPage = String(bm.pageIdx);
    item.innerHTML = `<div style="font-weight:600;font-size:11px;">🔖 ${escapePdfHtml(bm.title)}</div><div style="font-size:10px;color:var(--text-secondary);margin-top:2px;">P.${bm.pageIdx + 1}</div>`;
    item.addEventListener("click", () => onSelectPage(bm.pageIdx));
    sidebar.appendChild(item);
  });
}

function appendPdfThumbCards(
  sidebar: HTMLElement,
  onSelectPage: (idx: number) => void,
  onContextZoomCmd: (cmdId: string, lbl: string) => void
): void {
  pdfPagesStore.forEach((pg, idx) => {
    const card = document.createElement("div");
    card.className = idx === activePdfPageIdx ? "wpp-slide-thumb active" : "wpp-slide-thumb";
    const strokeStat = t("pdf.sidebar.strokeCount", { count: pg.strokes.length });
    const rawSnippet = (pg.plainParagraphs.find((line) => line.trim().length > 0) ?? "").trim();
    const previewSnippet = rawSnippet.length > 44 ? `${rawSnippet.slice(0, 44)}...` : rawSnippet;
    const snippetHtml = previewSnippet
      ? `<div style="font-size:9px;line-height:1.35;color:var(--text-secondary);margin-top:4px;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;">${escapePdfHtml(previewSnippet)}</div>`
      : "";
    card.innerHTML = `<div style="display:flex;justify-content:space-between;align-items:center;font-weight:600;font-size:11px;"><span>${escapePdfHtml(pg.pageTitle)}</span><span style="font-size:10px;opacity:0.7;">#${idx + 1}</span></div>${snippetHtml}<div style="font-size:10px;color:var(--text-secondary);margin-top:4px;">${escapePdfHtml(strokeStat)}</div>`;
    card.addEventListener("click", () => onSelectPage(idx));
    card.addEventListener("contextmenu", (ctxEv) => {
      ctxEv.preventDefault();
      activePdfPageIdx = idx;
      showOfficialUiContextMenu("pdf_page", ctxEv.clientX, ctxEv.clientY, (cmdId, lbl) => {
        if (cmdId.toLowerCase().includes("extract")) pdfExtractToWordHandler?.();
        else onContextZoomCmd(cmdId, lbl);
      });
    });
    sidebar.appendChild(card);
    if (idx === activePdfPageIdx) {
      queueMicrotask(() => {
        if (typeof card.scrollIntoView === "function") card.scrollIntoView({ block: "nearest" });
      });
    }
  });
}

function buildPdfThumbSidebar(
  onSelectPage: (idx: number) => void,
  onContextZoomCmd: (cmdId: string, lbl: string) => void,
  onSwitchSidebarTab: () => void
): HTMLElement {
  const sidebar = document.createElement("aside");
  sidebar.className = "wpp-slides-sidebar";
  sidebar.style.width = "188px";
  const tabRow = document.createElement("div");
  tabRow.style.cssText = "display:flex;gap:4px;margin-bottom:8px;";
  const mkTabBtn = (mode: "thumbs" | "bookmarks", label: string): HTMLButtonElement => {
    const btn = Object.assign(document.createElement("button"), {
      type: "button",
      className: pdfSidebarTab === mode ? "shell-action-pill active" : "shell-action-pill",
      textContent: label
    });
    btn.style.cssText = "flex:1;font-size:11px;padding:2px 4px;";
    btn.addEventListener("click", () => { pdfSidebarTab = mode; onSwitchSidebarTab(); });
    return btn;
  };
  tabRow.append(mkTabBtn("thumbs", t("pdf.sidebar.tabThumbs")), mkTabBtn("bookmarks", t("pdf.sidebar.tabBookmarks")));
  sidebar.appendChild(tabRow);
  if (pdfSidebarTab === "bookmarks") appendPdfBookmarkSidebarItems(sidebar, onSelectPage);
  else appendPdfThumbCards(sidebar, onSelectPage, onContextZoomCmd);
  return sidebar;
}

function buildPdfPageHeaderMarkup(zoomPercent: number, pdfBlobUrl: string | undefined, pageIndex = activePdfPageIdx): string {
  const toggleHint = pdfBlobUrl
    ? ` · <span data-pdf-raw-toggle="1" style="color:#3662ec;cursor:pointer;text-decoration:underline;">${escapePdfHtml(t("pdf.header.toggleRawView"))}</span>`
    : "";
  const readerTitle = escapePdfHtml(t("pdf.header.readerWithTool", { tool: currentPdfTool }));
  const pageAndZoom = escapePdfHtml(
    t("pdf.header.pageAndZoom", {
      current: pageIndex + 1,
      total: pdfPagesStore.length,
      zoom: zoomPercent
    })
  );
  return `<div data-pdf-page-header="1" style="display:flex;justify-content:space-between;border-bottom:2px solid #d93026;padding-bottom:10px;margin-bottom:20px;"><span style="font-weight:700;color:#d93026;">${readerTitle}</span><span style="font-size:11px;color:#646a73;">${pageAndZoom}${toggleHint}</span></div>`;
}

function computePointToSegmentDistSq(
  pt: { x: number; y: number },
  segStart: { x: number; y: number },
  segEnd: { x: number; y: number }
): number {
  const dx = segEnd.x - segStart.x;
  const dy = segEnd.y - segStart.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 0.0001) {
    return (pt.x - segStart.x) ** 2 + (pt.y - segStart.y) ** 2;
  }
  const proj = Math.max(0, Math.min(1, ((pt.x - segStart.x) * dx + (pt.y - segStart.y) * dy) / lenSq));
  const nearX = segStart.x + proj * dx;
  const nearY = segStart.y + proj * dy;
  return (pt.x - nearX) ** 2 + (pt.y - nearY) ** 2;
}

function isPointHittingHorizontalMarkupLine(
  stroke: PdfStrokeRecord,
  targetPt: { x: number; y: number }
): boolean {
  const p0 = stroke.points[0]!;
  const pLast = stroke.points[stroke.points.length - 1]!;
  const lineY = p0.y + (stroke.tool === "underline" ? 7 : 0);
  const minX = Math.min(p0.x, pLast.x) - 10;
  const maxX = Math.max(p0.x, pLast.x) + 10;
  const halfHeight = stroke.tool === "highlight" ? 14 : 10;
  return targetPt.x >= minX && targetPt.x <= maxX && Math.abs(targetPt.y - lineY) <= halfHeight;
}

function isPointHittingDualPointBoxStroke(stroke: PdfRichStrokeRecord, targetPt: { x: number; y: number }): boolean {
  const p0 = stroke.points[0]!;
  const p1 = stroke.points.length > 1 ? stroke.points[stroke.points.length - 1]! : { x: p0.x + 220, y: p0.y + 120 };
  const inset = stroke.clipInsetPx ?? 0;
  const minX = Math.min(p0.x, p1.x) + inset - 8;
  const maxX = Math.max(p0.x, p1.x) - inset + 8;
  const minY = Math.min(p0.y, p1.y) + inset - 8;
  const maxY = Math.max(p0.y, p1.y) - inset + 8;
  return targetPt.x >= minX && targetPt.x <= maxX && targetPt.y >= minY && targetPt.y <= maxY;
}

function isPointHittingMultiPointStroke(stroke: PdfStrokeRecord, targetPt: { x: number; y: number }): boolean {
  if (stroke.tool === "graffiti") {
    const hitRadiusSq = 18 * 18;
    for (let i = 1; i < stroke.points.length; i += 1) {
      if (computePointToSegmentDistSq(targetPt, stroke.points[i - 1]!, stroke.points[i]!) <= hitRadiusSq) return true;
    }
    return false;
  }
  const xs = stroke.points.map((ptItem) => ptItem.x);
  const ys = stroke.points.map((ptItem) => ptItem.y);
  const pad = 16;
  return (
    targetPt.x >= Math.min(...xs) - pad &&
    targetPt.x <= Math.max(...xs) + pad &&
    targetPt.y >= Math.min(...ys) - pad &&
    targetPt.y <= Math.max(...ys) + pad
  );
}

export function isPointHittingPdfStroke(stroke: PdfStrokeRecord, targetPt: { x: number; y: number }): boolean {
  if (!stroke.points || stroke.points.length === 0) return false;
  const richStroke = stroke as PdfRichStrokeRecord;
  if (richStroke.subVariant === "image_box" || richStroke.subVariant === "form_field") {
    return isPointHittingDualPointBoxStroke(richStroke, targetPt);
  }
  if (stroke.tool === "highlight" || stroke.tool === "underline" || stroke.tool === "strikeout") {
    return isPointHittingHorizontalMarkupLine(stroke, targetPt);
  }
  const anchor = stroke.points[0]!;
  if (stroke.tool === "signature") {
    return Math.abs(targetPt.x - anchor.x) <= 84 && targetPt.y >= anchor.y - 32 && targetPt.y <= anchor.y + 24;
  }
  if (stroke.tool === "stamp") {
    return Math.abs(targetPt.x - anchor.x) <= 72 && Math.abs(targetPt.y - anchor.y) <= 30;
  }
  if (stroke.points.length === 1) {
    return targetPt.x >= anchor.x - 20 && targetPt.x <= anchor.x + 184 && targetPt.y >= anchor.y - 26 && targetPt.y <= anchor.y + 42;
  }
  return isPointHittingMultiPointStroke(stroke, targetPt);
}

export function deleteSinglePdfStrokeAtPoint(
  strokes: PdfStrokeRecord[],
  targetPt?: { x: number; y: number } | null
): number {
  if (strokes.length === 0) return -1;
  if (targetPt && Number.isFinite(targetPt.x) && Number.isFinite(targetPt.y)) {
    for (let i = strokes.length - 1; i >= 0; i -= 1) {
      if (isPointHittingPdfStroke(strokes[i]!, targetPt)) {
        const [removed] = strokes.splice(i, 1);
        recordDeletedPdfStrokeOrigId(strokes, removed);
        return i;
      }
    }
    return -1;
  }
  const fallbackIdx = strokes.length - 1;
  const removedTail = strokes.pop();
  recordDeletedPdfStrokeOrigId(strokes, removedTail);
  return fallbackIdx;
}

function resolveRightClickCanvasPoint(
  ctxEv: MouseEvent,
  annotCanvas: HTMLCanvasElement | null
): { x: number; y: number } | null {
  if (!annotCanvas) return null;
  const rect = annotCanvas.getBoundingClientRect();
  if (rect.width > 0 && rect.height > 0) {
    return mapClientToRotatedCanvasPt(ctxEv, annotCanvas, 0);
  }
  if (ctxEv.clientX > 0 || ctxEv.clientY > 0) {
    return { x: ctxEv.clientX, y: ctxEv.clientY };
  }
  return null;
}

function bindPdfArticleContextMenu(
  pageArticle: HTMLElement,
  curPage: PdfPageModel,
  onRefreshAll: () => void,
  onContextZoomCmd: (cmdId: string, lbl: string) => void
): void {
  pageArticle.addEventListener("contextmenu", (ctxEv) => {
    ctxEv.preventDefault();
    const annotCanvas = pageArticle.querySelector<HTMLCanvasElement>(".pdf-annot-overlay-canvas");
    const targetPt = resolveRightClickCanvasPoint(ctxEv, annotCanvas);
    const hasSel = typeof window !== "undefined" && Boolean((window.getSelection()?.toString() ?? "").trim());
    const menuKey = curPage.strokes.length > 0 && !hasSel ? "pdf_comment" : hasSel ? "pdf_text_selection" : "pdf_page";
    showOfficialUiContextMenu(menuKey, ctxEv.clientX, ctxEv.clientY, (cmdId, lbl) => {
      if (cmdId.toLowerCase().includes("deletecomment")) {
        if (!canDeletePdfAnnotUnderActiveRole()) {
          showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
          return;
        }
        if (curPage.strokes.length === 0) return;
        const canHitAny = !targetPt || curPage.strokes.some((st) => isPointHittingPdfStroke(st, targetPt));
        if (!canHitAny) return;
        emitPdfBeforeMutateGuarded();
        const beforeSnap = [...curPage.strokes];
        const deletedIdx = deleteSinglePdfStrokeAtPoint(curPage.strokes, targetPt);
        if (deletedIdx >= 0) {
          recordDeletedPdfStrokeOrigId(curPage.strokes, beforeSnap[deletedIdx], curPage);
          pdfMutateCallback?.();
          onRefreshAll();
        }
      } else if (cmdId.toLowerCase().includes("extract")) {
        if (blockIfPdfDownloadDenied()) return;
        pdfExtractToWordHandler?.();
      } else {
        onContextZoomCmd(cmdId, lbl);
      }
    });
  });
}

export function syncPdfInlineRibbonControls(zoomPercent?: number): void {
  if (zoomPercent !== undefined && Number.isFinite(zoomPercent)) {
    lastRenderedPdfZoom = Math.max(25, Math.min(400, Math.round(zoomPercent)));
  }
  if (typeof document === "undefined") return;
  ensurePdfPagesReady();
  const zoomStr = `${lastRenderedPdfZoom}%`;
  document.querySelectorAll<HTMLInputElement>('[data-wo-pdf-zoom-input="1"]').forEach((el) => {
    el.value = zoomStr;
  });
  document.querySelectorAll<HTMLSelectElement>(".ribbon-pdf-zoom-select").forEach((sel) => {
    if (["50%", "75%", "100%", "125%", "150%", "200%", "400%"].includes(zoomStr)) sel.value = zoomStr;
  });
  const totalCount = pdfPagesStore.length;
  const pageStr = String(Math.min(Math.max(1, totalCount), activePdfPageIdx + 1));
  document.querySelectorAll<HTMLInputElement>('[data-wo-pdf-page-input="1"]').forEach((el) => {
    el.max = String(Math.max(1, totalCount));
    el.value = pageStr;
  });
  document.querySelectorAll<HTMLElement>(".ribbon-pdf-page-total").forEach((el) => {
    el.textContent = `/ ${totalCount}`;
  });
}

function mountRotatedPdfUnderlay(
  pageArticle: HTMLElement,
  bodyContainer: HTMLElement,
  normRot: number
): void {
  if (normRot === 0) {
    pageArticle.appendChild(bodyContainer);
    if (pdfWatermarkText) pageArticle.appendChild(buildPdfWatermarkDomOverlay(pdfWatermarkText));
    return;
  }
  const isSideways = normRot === 90 || normRot === 270;
  const visW = isSideways ? PDF_CANVAS_H : PDF_CANVAS_W;
  const visH = isSideways ? PDF_CANVAS_W : PDF_CANVAS_H;
  pageArticle.style.width = `${visW}px`;
  pageArticle.style.minHeight = `${visH}px`;
  pageArticle.style.height = `${visH}px`;
  pageArticle.style.overflow = "hidden";
  pageArticle.style.padding = "0";
  const rotUnderlay = document.createElement("div");
  rotUnderlay.className = "wo-pdf-rotated-underlay";
  rotUnderlay.style.cssText = `position:absolute;left:50%;top:50%;width:${PDF_CANVAS_W}px;height:${PDF_CANVAS_H}px;box-sizing:border-box;padding:72px 84px;transform:translate(-50%,-50%) rotate(${normRot}deg);transform-origin:center center;`;
  rotUnderlay.appendChild(bodyContainer);
  if (pdfWatermarkText) rotUnderlay.appendChild(buildPdfWatermarkDomOverlay(pdfWatermarkText));
  pageArticle.appendChild(rotUnderlay);
}

function unwrapExistingPdfFindMarks(rootEl: HTMLElement): void {
  const marks = Array.from(rootEl.querySelectorAll<HTMLElement>("mark.wo-pdf-find-mark"));
  const parents = new Set<Node>();
  for (const markEl of marks) {
    const parent = markEl.parentNode;
    if (parent) {
      parents.add(parent);
      parent.replaceChild(document.createTextNode(markEl.textContent ?? ""), markEl);
    }
  }
  for (const parentNode of parents) {
    if (typeof parentNode.normalize === "function") parentNode.normalize();
  }
}

function isProtectedPdfWidgetSubtree(node: Node): boolean {
  const parentEl = node.parentElement;
  if (!parentEl) return true;
  return Boolean(
    parentEl.closest(
      "[data-pdf-page-header], .wo-pdf-acroform-widget, [data-pdf-image-box], [data-pdf-hyperlink], [data-pdf-media-card], script, style, input, textarea, select"
    )
  );
}

function applyMiniDomFallbackPdfFindMarks(bodyWrap: HTMLElement, rawQuery: string): void {
  const cleanHtml = (bodyWrap.innerHTML ?? "").replace(/<mark\b[^>]*class="wo-pdf-find-mark[^"]*"[^>]*>([\s\S]*?)<\/mark>/gi, "$1");
  const kw = rawQuery.trim();
  if (!kw) {
    bodyWrap.innerHTML = cleanHtml;
    return;
  }
  const escapedKw = kw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const matchRe = new RegExp(`(${escapedKw})`, "gi");
  bodyWrap.innerHTML = cleanHtml
    .split(/(<[^>]+>)/g)
    .map((chunk) => (chunk.startsWith("<") ? chunk : chunk.replace(matchRe, '<mark class="wo-pdf-find-mark" style="background:#fde047;color:#1e293b;padding:0 1px;border-radius:2px;">$1</mark>')))
    .join("");
}

function collectEligiblePdfTextNodes(rootNode: Node): Text[] {
  const textNodes: Text[] = [];
  const walk = (curNode: Node): void => {
    if (curNode.nodeType === 3) {
      if (!isProtectedPdfWidgetSubtree(curNode) && (curNode.nodeValue ?? "").length > 0) {
        textNodes.push(curNode as Text);
      }
      return;
    }
    Array.from(curNode.childNodes ?? []).forEach((child) => walk(child));
  };
  walk(rootNode);
  return textNodes;
}

function applyNonDestructivePdfFindMarks(bodyWrap: HTMLElement, rawQuery: string): void {
  if (!bodyWrap.childNodes || typeof document.createDocumentFragment !== "function") {
    applyMiniDomFallbackPdfFindMarks(bodyWrap, rawQuery);
    return;
  }
  unwrapExistingPdfFindMarks(bodyWrap);
  const kw = rawQuery.trim();
  if (!kw || typeof document === "undefined") return;
  const escapedKw = kw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const matchRe = new RegExp(`(${escapedKw})`, "gi");
  for (const txtNode of collectEligiblePdfTextNodes(bodyWrap)) {
    const val = txtNode.nodeValue ?? "";
    if (!matchRe.test(val)) continue;
    matchRe.lastIndex = 0;
    const frag = document.createDocumentFragment();
    val.split(matchRe).forEach((part, idx) => {
      if (!part) return;
      if (idx % 2 === 1) {
        const mark = Object.assign(document.createElement("mark"), { className: "wo-pdf-find-mark", textContent: part });
        mark.style.cssText = "background:#fde047;color:#1e293b;padding:0 1px;border-radius:2px;";
        frag.appendChild(mark);
      } else {
        frag.appendChild(document.createTextNode(part));
      }
    });
    txtNode.parentNode?.replaceChild(frag, txtNode);
  }
}

function syncActivePdfFindMarkFocus(cards: readonly HTMLElement[], shouldScroll = true): void {
  const hits = collectPdfFindMatches(pdfFindQuery);
  const safeCursor = hits.length > 0 ? ((activePdfFindHitCursor % hits.length) + hits.length) % hits.length : -1;
  const activeHit = safeCursor >= 0 ? hits[safeCursor] : undefined;
  for (const art of cards) {
    const pIdx = Number(art.dataset.pdfPageIdx);
    const marks = Array.from(art.querySelectorAll<HTMLElement>("mark.wo-pdf-find-mark"));
    marks.forEach((markEl, markIdx) => {
      const isCurrent = Boolean(activeHit && activeHit.pageIdx === pIdx && activeHit.hitOrder === markIdx);
      markEl.classList.toggle("is-active-pdf-hit", isCurrent);
      markEl.dataset.activePdfHit = isCurrent ? "1" : "0";
      markEl.style.background = isCurrent ? "#f97316" : "#fde047";
      markEl.style.color = isCurrent ? "#ffffff" : "#1e293b";
      markEl.style.outline = isCurrent ? "2px solid #ea580c" : "none";
      if (isCurrent && shouldScroll) {
        markEl.scrollIntoView?.({ block: "center" });
      }
    });
  }
}

function mountPdfPageVectorUnderlayCanvas(
  pageArticle: HTMLElement,
  curPage: PdfPageModel,
  canvasW: number,
  canvasH: number
): void {
  const vectorCanvas = Object.assign(document.createElement("canvas"), {
    width: canvasW,
    height: canvasH,
    className: "wo-pdf-vector-underlay"
  });
  vectorCanvas.dataset.pdfVectorBg = "1";
  vectorCanvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:0;";
  const ctx = vectorCanvas.getContext?.("2d");
  if (ctx && typeof ctx.measureText === "function" && typeof ctx.fillText === "function") {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvasW, canvasH);
    ctx.fillStyle = "#0f172a";
    ctx.font = "14px sans-serif";
    const plainLines = curPage.bodyHtml.replace(/<[^>]+>/g, "\n").split(/\n+/).map((ln) => ln.trim()).filter(Boolean);
    plainLines.slice(0, 48).forEach((ln, idx) => ctx.fillText(ln.slice(0, 96), 44, 68 + idx * 20));
  }
  if (typeof pageArticle.insertBefore === "function") pageArticle.insertBefore(vectorCanvas, pageArticle.firstChild);
  else pageArticle.appendChild(vectorCanvas);
  const srcBytes = curPage.externalSourcePdfBytes ?? getActiveTabSourcePdfBytes();
  if (srcBytes && typeof window !== "undefined" && typeof Worker !== "undefined") {
    const pageOneBased = (curPage.sourcePageIndex ?? 0) + 1;
    void renderPdfPageBytesToCanvasWithPdfJs(srcBytes, pageOneBased, vectorCanvas, resolvePageVisualRotationDeg(curPage));
  }
}

function createPdfPageArticle(
  curPage: PdfPageModel,
  zoomPercent: number,
  pdfBlobUrl: string | undefined,
  onRefreshAll: () => void,
  onContextZoomCmd: (cmdId: string, lbl: string) => void,
  pageIndex = activePdfPageIdx
): HTMLElement {
  const pageArticle = document.createElement("article");
  pageArticle.className = "writer-a4-page";
  pageArticle.dataset.pdfPageIdx = String(pageIndex);
  const normRot = resolvePageVisualRotationDeg(curPage);
  pageArticle.dataset.pdfVisualRot = String(normRot);
  pageArticle.style.position = "relative";
  pageArticle.style.margin = "16px auto";
  pageArticle.style.transform = `scale(${zoomPercent / 100})`;
  pageArticle.style.transformOrigin = "top center";
  const bodyContainer = document.createElement("div");
  bodyContainer.className = "wo-pdf-page-body-wrap";
  bodyContainer.innerHTML = `${buildPdfPageHeaderMarkup(zoomPercent, pdfBlobUrl, pageIndex)}${curPage.bodyHtml}`;
  applyPdfPageRichDomStyles(pageArticle, bodyContainer, curPage);
  syncPdfPageAcroFormControlsDom(bodyContainer, curPage, () => emitPdfBeforeMutateGuarded(), () => pdfMutateCallback?.());
  if (pdfFindQuery.trim()) {
    applyNonDestructivePdfFindMarks(bodyContainer, pdfFindQuery);
    syncActivePdfFindMarkFocus([pageArticle], false);
  }
  mountRotatedPdfUnderlay(pageArticle, bodyContainer, normRot);
  pageArticle.querySelector("[data-pdf-raw-toggle='1']")?.addEventListener("click", () => {
    isShowingRawPdfIframe = !isShowingRawPdfIframe;
    onRefreshAll();
  });
  const { canvasW, canvasH } = getActivePdfAnnotCanvasDims(normRot);
  mountPdfPageVectorUnderlayCanvas(pageArticle, curPage, canvasW, canvasH);
  const annotCanvas = Object.assign(document.createElement("canvas"), {
    width: canvasW,
    height: canvasH,
    className: "pdf-annot-overlay-canvas"
  });
  annotCanvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%;transform:none;";
  const isCanvasInteractive = currentPdfTool !== "hand" || getPdfMeasureState().mode !== "none";
  annotCanvas.style.pointerEvents = isCanvasInteractive ? "auto" : "none";
  annotCanvas.style.cursor = isCanvasInteractive ? "crosshair" : "default";
  repaintPdfAnnotCanvas(annotCanvas, curPage.strokes);
  bindPdfAnnotPointerEvents(annotCanvas, curPage, pageIndex);
  pageArticle.appendChild(annotCanvas);
  bindPdfArticleContextMenu(pageArticle, curPage, onRefreshAll, onContextZoomCmd);
  return pageArticle;
}

function syncLiveHighlightInCurrentPage(zoomPercent: number, pdfBlobUrl: string | undefined, fallbackRoot?: HTMLElement | null): void {
  if (typeof document === "undefined") return;
  const docCards = Array.from(document.querySelectorAll<HTMLElement>("[data-pdf-page-idx]"));
  const cards = docCards.length > 0 ? docCards : Array.from(fallbackRoot?.querySelectorAll<HTMLElement>("[data-pdf-page-idx]") ?? []);
  for (const art of cards) {
    const pIdx = Number(art.dataset.pdfPageIdx);
    const pageData = Number.isFinite(pIdx) ? pdfPagesStore[pIdx] : undefined;
    const bodyWrap = art.querySelector<HTMLElement>(".wo-pdf-page-body-wrap");
    if (pageData && bodyWrap) {
      applyNonDestructivePdfFindMarks(bodyWrap, pdfFindQuery);
      applyPdfPageRichDomStyles(art, bodyWrap, pageData);
      if (!bodyWrap.querySelector("[data-pdf-raw-toggle='1']") && pdfBlobUrl) {
        const hdr = bodyWrap.querySelector<HTMLElement>("[data-pdf-page-header='1']");
        if (hdr) {
          hdr.outerHTML = buildPdfPageHeaderMarkup(zoomPercent, pdfBlobUrl, pIdx);
          bodyWrap.querySelector("[data-pdf-raw-toggle='1']")?.addEventListener("click", () => {
            isShowingRawPdfIframe = !isShowingRawPdfIframe;
            pdfRefreshHook?.();
          });
        }
      }
    }
  }
  syncActivePdfFindMarkFocus(cards, true);
}

function buildPdfFindBarElement(
  zoomPercent: number,
  pdfBlobUrl: string | undefined,
  onSelectPage: (idx: number, refocusInput?: boolean) => void,
  onClose: () => void
): HTMLElement {
  const bar = Object.assign(document.createElement("div"), { className: "writer-find-bar is-pdf-inline" });
  bar.style.cssText = "position:static;width:auto;flex-direction:row;align-items:center;gap:8px;margin-bottom:10px;padding:6px 10px;border-radius:6px;";
  const input = Object.assign(document.createElement("input"), { id: "wo-pdf-find-input", className: "writer-find-input", placeholder: t("wpp.find.placeholder"), value: pdfFindQuery });
  const countSpan = document.createElement("span");
  countSpan.style.fontSize = "12px";
  const stepFindHit = (delta: number, refocus: boolean): void => {
    const hits = collectPdfFindMatches(pdfFindQuery);
    if (hits.length === 0) {
      countSpan.textContent = pdfFindQuery.trim() ? "0/0" : "";
      syncLiveHighlightInCurrentPage(zoomPercent, pdfBlobUrl, bar.parentElement);
      return;
    }
    activePdfFindHitCursor = ((activePdfFindHitCursor + delta) % hits.length + hits.length) % hits.length;
    const target = hits[activePdfFindHitCursor];
    countSpan.textContent = `${activePdfFindHitCursor + 1}/${hits.length} (P.${target.pageIdx + 1})`;
    if (target.pageIdx !== activePdfPageIdx) {
      onSelectPage(target.pageIdx, refocus);
      if (typeof document !== "undefined") syncActivePdfFindMarkFocus(Array.from(document.querySelectorAll<HTMLElement>("[data-pdf-page-idx]")), true);
    } else {
      syncLiveHighlightInCurrentPage(zoomPercent, pdfBlobUrl, bar.parentElement);
    }
  };
  stepFindHit(0, false);
  input.addEventListener("input", () => { pdfFindQuery = input.value; activePdfFindHitCursor = 0; stepFindHit(0, true); });
  input.addEventListener("keydown", (ev) => { if (ev.key === "Enter") { ev.preventDefault(); stepFindHit(ev.shiftKey ? -1 : 1, true); } });
  const prevBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: "▲" });
  const nextBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: "▼" });
  const closeBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("shell.common.close") });
  prevBtn.addEventListener("click", () => stepFindHit(-1, false));
  nextBtn.addEventListener("click", () => stepFindHit(1, false));
  closeBtn.addEventListener("click", onClose);
  bar.append(input, countSpan, prevBtn, nextBtn, closeBtn);
  return bar;
}

function buildRawPdfIframeViewport(pdfBlobUrl: string, localZoom: number, onBack: () => void): HTMLElement {
  const viewport = Object.assign(document.createElement("div"), { className: "writer-viewport" });
  viewport.style.flex = "1";
  const switchBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("pdf.header.backToAnnotView") });
  switchBtn.style.marginBottom = "8px";
  switchBtn.addEventListener("click", onBack);
  const frame = document.createElement("iframe");
  frame.src = pdfBlobUrl;
  frame.style.cssText = `width:${Math.round((PDF_CANVAS_W * localZoom) / 100)}px;height:1040px;border:1px solid #cbd5e1;background:#fff;`;
  viewport.append(switchBtn, frame);
  return viewport;
}

function resolvePdfKuipModifierCmd(ev: KeyboardEvent): string | null {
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

function bindPdfOuterKeyboardNav(
  outerWrap: HTMLElement,
  refreshView: (nextIdx?: number) => void,
  runZoomCmdAndRefresh: (cmdId: string, lbl: string) => void
): void {
  outerWrap.addEventListener("keydown", (ev) => {
    if ((ev.target as HTMLElement)?.tagName === "INPUT") return;
    const modCmd = resolvePdfKuipModifierCmd(ev);
    if (modCmd) {
      ev.preventDefault();
      runZoomCmdAndRefresh(modCmd, modCmd);
      return;
    }
    const step = pdfViewLayout === "double" ? 2 : 1;
    if (ev.key === "PageDown" || ev.key === "ArrowDown" || ev.key === "ArrowRight" || (ev.key === " " && !ev.shiftKey)) {
      ev.preventDefault();
      refreshView(activePdfPageIdx + step);
    } else if (ev.key === "PageUp" || ev.key === "ArrowUp" || ev.key === "ArrowLeft" || (ev.key === " " && ev.shiftKey)) {
      ev.preventDefault();
      refreshView(activePdfPageIdx - step);
    } else if (ev.key === "Home") {
      ev.preventDefault();
      refreshView(0);
    } else if (ev.key === "End") {
      ev.preventDefault();
      refreshView(Math.max(0, pdfPagesStore.length - 1));
    } else if (ev.key === "Escape" && currentPdfTool !== "hand") {
      ev.preventDefault();
      currentPdfTool = "hand";
      pdfContextCallback?.([]);
      refreshView();
    } else if (
      getPdfContextRuntimeSnapshot().autoTextEditKeyPress &&
      ev.key.length === 1 && !ev.ctrlKey && !ev.metaKey && !ev.altKey
    ) {
      ev.preventDefault();
      addPdfFreeTextAnnotation(activePdfPageIdx, 0.14, 0.3, ev.key);
    }
  });
  outerWrap.addEventListener("wheel", (wheelEv) => {
    if (!(wheelEv.ctrlKey || wheelEv.metaKey)) return;
    wheelEv.preventDefault();
    runZoomCmdAndRefresh(wheelEv.deltaY < 0 ? "zoomin" : "zoomout", "wheelZoom");
  }, { passive: false });
}

function restoreFindInputCursorIfNeeded(refocusFind: boolean, prevSelPos: number): void {
  if (!refocusFind || typeof document === "undefined") return;
  const nextInput = document.querySelector<HTMLInputElement>("#wo-pdf-find-input");
  if (nextInput) {
    nextInput.focus();
    nextInput.setSelectionRange(prevSelPos, prevSelPos);
  }
}

function shouldTriggerPdfBeforeMutate(normCmd: string): boolean {
  const mutatingTokens = [
    "rotate",
    "clockwise",
    "reverse",
    "insert",
    "importblank",
    "delete",
    "bookmark",
    "pagepaste",
    "clearall"
  ];
  return mutatingTokens.some((kw) => normCmd.includes(kw));
}

function buildPdfMainViewport(
  localZoom: number,
  pdfBlobUrl: string | undefined,
  refreshView: (nextIdx?: number, refocusFind?: boolean) => void,
  runZoomCmdAndRefresh: (cmdId: string, lbl: string) => void
): HTMLElement {
  const viewport = Object.assign(document.createElement("div"), { className: "writer-viewport wo-pdf-scroll-stage" });
  viewport.style.flex = "1";
  if (isPdfFindBarOpen) {
    const findBar = buildPdfFindBarElement(
      localZoom,
      pdfBlobUrl,
      (idx, refoc) => refreshView(idx, refoc),
      () => { isPdfFindBarOpen = false; pdfFindQuery = ""; refreshView(); }
    );
    viewport.appendChild(findBar);
  }
  renderPdfViewportPages(viewport, localZoom, pdfBlobUrl, refreshView, runZoomCmdAndRefresh);
  return viewport;
}

function runPdfZoomOrRotateAction(
  cmdId: string,
  lbl: string,
  localZoom: number,
  onZoomMutated?: (nextZoom: number) => void
): { nextZoom: number; didRun: boolean } {
  const isMutating = shouldTriggerPdfBeforeMutate(cmdId.toLowerCase());
  if (isMutating && getActiveEditorGranularRole() !== "full_edit") {
    applyCommandToPdfZoom(localZoom, cmdId, lbl);
    return { nextZoom: localZoom, didRun: false };
  }
  if (isMutating) emitPdfBeforeMutateGuarded();
  const nextZoom = isMutating
    ? runWithSuppressedPdfBeforeMutate(() => applyCommandToPdfZoom(localZoom, cmdId, lbl))
    : applyCommandToPdfZoom(localZoom, cmdId, lbl);
  syncPdfInlineRibbonControls(nextZoom);
  if (nextZoom !== localZoom) onZoomMutated?.(nextZoom);
  if (isMutating) pdfMutateCallback?.();
  return { nextZoom, didRun: true };
}

export function renderPdfReaderCanvas(
  zoomPercent: number,
  pdfBlobUrl?: string,
  onContextChange?: (tabIds: string[]) => void,
  onExtractToWord?: () => void,
  onMutate?: () => void,
  onBeforeMutate?: () => void,
  onZoomMutated?: (nextZoom: number) => void
): HTMLElement {
  void ensureUiEntriesMenusLoaded();
  ensurePdfPagesReady();
  [pdfContextCallback, pdfExtractToWordHandler, pdfMutateCallback, pdfBeforeMutateCallback] = [onContextChange, onExtractToWord, onMutate, onBeforeMutate];
  syncPdfInlineRibbonControls(zoomPercent);
  let localZoom = lastRenderedPdfZoom;
  const outerWrap = Object.assign(document.createElement("div"), { className: "wpp-viewport", tabIndex: 0 });
  const refreshView = (nextIdx = activePdfPageIdx, refocusFind = false): void => {
    if (typeof document === "undefined") return;
    const activeEl = document.activeElement;
    const hadOuterFocus = Boolean(
      activeEl && (activeEl === outerWrap || (typeof outerWrap.contains === "function" && outerWrap.contains(activeEl)))
    );
    const prevSelPos = refocusFind ? document.querySelector<HTMLInputElement>("#wo-pdf-find-input")?.selectionStart ?? pdfFindQuery.length : 0;
    activePdfPageIdx = Math.max(0, Math.min(nextIdx, pdfPagesStore.length - 1));
    const nextWrap = renderPdfReaderCanvas(localZoom, pdfBlobUrl, onContextChange, onExtractToWord, onMutate, onBeforeMutate, onZoomMutated);
    outerWrap.replaceWith(nextWrap);
    syncPdfInlineRibbonControls(localZoom);
    if (refocusFind) restoreFindInputCursorIfNeeded(true, prevSelPos);
    else if (hadOuterFocus) nextWrap.focus({ preventScroll: true });
  };
  const runZoomCmdAndRefresh = (cmdId: string, lbl: string): void => {
    const res = runPdfZoomOrRotateAction(cmdId, lbl, localZoom, onZoomMutated);
    localZoom = res.nextZoom;
    if (res.didRun) refreshView();
  };
  pdfRefreshHook = refreshView;
  bindPdfOuterKeyboardNav(outerWrap, refreshView, runZoomCmdAndRefresh);
  if (pdfBlobUrl && isShowingRawPdfIframe) {
    outerWrap.appendChild(buildRawPdfIframeViewport(pdfBlobUrl, localZoom, () => { isShowingRawPdfIframe = false; refreshView(); }));
    return outerWrap;
  }
  outerWrap.appendChild(buildPdfThumbSidebar((idx) => refreshView(idx), runZoomCmdAndRefresh, () => refreshView()));
  outerWrap.appendChild(buildPdfMainViewport(localZoom, pdfBlobUrl, refreshView, runZoomCmdAndRefresh));
  return outerWrap;
}

function renderDoublePagePair(
  viewport: HTMLElement,
  localZoom: number,
  pdfBlobUrl: string | undefined,
  onRefreshAll: (nextIdx?: number) => void,
  runZoomCmd: (cmdId: string, lbl: string) => void
): void {
  const pairRow = document.createElement("div");
  pairRow.style.cssText = "display:flex;gap:18px;justify-content:center;align-items:flex-start;flex-wrap:wrap;";
  const baseIdx = Math.floor(activePdfPageIdx / 2) * 2;
  for (const pIdx of [baseIdx, baseIdx + 1]) {
    const pg = pdfPagesStore[pIdx];
    if (!pg) continue;
    const art = createPdfPageArticle(pg, localZoom, pdfBlobUrl, () => onRefreshAll(), runZoomCmd, pIdx);
    art.dataset.pdfPageIdx = String(pIdx);
    if (pIdx === activePdfPageIdx) art.classList.add("active-pdf-page");
    art.addEventListener("click", () => {
      if (activePdfPageIdx === pIdx) return;
      activePdfPageIdx = pIdx;
      pairRow.querySelectorAll<HTMLElement>("[data-pdf-page-idx]").forEach((el) => {
        el.classList.toggle("active-pdf-page", el.dataset.pdfPageIdx === String(pIdx));
      });
      syncPdfInlineRibbonControls();
    });
    pairRow.appendChild(art);
  }
  viewport.appendChild(pairRow);
}

function scheduleContinuousScrollToActivePage(viewport: HTMLElement): void {
  if (activePdfPageIdx <= 0) return;
  const targetIdx = activePdfPageIdx;
  queueMicrotask(() => {
    const target = viewport.querySelector<HTMLElement>(`[data-pdf-page-idx="${targetIdx}"]`);
    if (target && typeof target.scrollIntoView === "function") {
      target.scrollIntoView({ block: "start" });
    }
  });
}

function bindThrottledContinuousPdfScroll(viewport: HTMLElement): void {
  viewport.addEventListener("scroll", () => {
    if (continuousScrollRafId) return;
    const scheduleFrame =
      typeof window !== "undefined" && typeof window.requestAnimationFrame === "function"
        ? window.requestAnimationFrame.bind(window)
        : (frameCb: FrameRequestCallback): number => window.setTimeout(() => frameCb(0), 16);
    continuousScrollRafId = scheduleFrame(() => {
      continuousScrollRafId = 0;
      if (!viewport.isConnected) return;
      const articles = Array.from(viewport.querySelectorAll<HTMLElement>("[data-pdf-page-idx]"));
      const viewportTop = viewport.getBoundingClientRect().top + 120;
      const visible = articles.find((pageNode) => pageNode.getBoundingClientRect().bottom >= viewportTop);
      if (visible) {
        activePdfPageIdx = Number.parseInt(visible.dataset.pdfPageIdx ?? "0", 10) || 0;
        syncPdfInlineRibbonControls();
      }
    });
  });
}

function renderPdfViewportPages(
  viewport: HTMLElement,
  localZoom: number,
  pdfBlobUrl: string | undefined,
  onRefreshAll: (nextIdx?: number) => void,
  runZoomCmd: (cmdId: string, lbl: string) => void
): void {
  viewport.dataset.pdfLayout = pdfViewLayout;
  if (pdfViewLayout === "double") {
    renderDoublePagePair(viewport, localZoom, pdfBlobUrl, onRefreshAll, runZoomCmd);
    return;
  }
  if (pdfViewLayout === "continuous") {
    pdfPagesStore.forEach((pg, idx) => {
      const art = createPdfPageArticle(pg, localZoom, pdfBlobUrl, () => onRefreshAll(), runZoomCmd, idx);
      art.dataset.pdfPageIdx = String(idx);
      viewport.appendChild(art);
    });
    scheduleContinuousScrollToActivePage(viewport);
    bindThrottledContinuousPdfScroll(viewport);
    return;
  }
  const curPage = pdfPagesStore[activePdfPageIdx] ?? pdfPagesStore[0];
  const singleArt = createPdfPageArticle(curPage, localZoom, pdfBlobUrl, () => onRefreshAll(), runZoomCmd, activePdfPageIdx);
  singleArt.dataset.pdfPageIdx = String(activePdfPageIdx);
  viewport.appendChild(singleArt);
}

export function getPdfPageStatusSnapshot(): { currentPage: number; totalPages: number } {
  ensurePdfPagesReady();
  return { currentPage: activePdfPageIdx + 1, totalPages: pdfPagesStore.length };
}

export function exportActivePdfPagesToWppSlides(): WppSlideData[] {
  ensurePdfPagesReady();
  const isEn = isEnglishLocale();
  return pdfPagesStore.map((pg, idx) => {
    const headline = pg.pageTitle || (isEn ? `PDF Page ${idx + 1}` : `PDF 页面 ${idx + 1}`);
    const subtitle = pg.plainParagraphs[0] ?? (isEn ? "Extracted from PDF page" : "由 PDF 页面智能提取");
    const bullets = pg.plainParagraphs.length > 1 ? pg.plainParagraphs.slice(1, 5) : [pg.plainParagraphs[0] ?? (isEn ? "Page body content" : "页面正文内容")];
    const tableLayers = pg.tableRows.length > 0
      ? [{
          layerId: `pdf-tbl-${idx + 1}`,
          layerKind: "table" as const,
          leftPx: 68,
          topPx: 250,
          widthPx: 420,
          heightPx: Math.max(80, pg.tableRows.length * 34),
          tableMatrix: pg.tableRows.map((row) => [...row]),
          fillHex: "#ffffff",
          borderHex: "#2563eb"
        }]
      : undefined;
    return {
      slideId: `pdf-slide-${idx + 1}`,
      headline,
      subtitle,
      bullets,
      speakerNotes: isEn ? `Extracted from PDF Page ${idx + 1}` : `提取自 PDF 第 ${idx + 1} 页`,
      stageLayers: tableLayers
    };
  });
}

function remapPdfBookmarksAfterPageInsert(insertedAtIdx: number): void {
  for (const bm of pdfBookmarksStore) {
    if (bm.pageIdx >= insertedAtIdx) {
      bm.pageIdx += 1;
    }
  }
}

function remapPdfBookmarksAfterPageDelete(deletedPageIdx: number): void {
  for (let i = pdfBookmarksStore.length - 1; i >= 0; i -= 1) {
    const bm = pdfBookmarksStore[i]!;
    if (bm.pageIdx === deletedPageIdx) {
      pdfBookmarksStore.splice(i, 1);
    } else if (bm.pageIdx > deletedPageIdx) {
      bm.pageIdx -= 1;
    }
  }
}

function remapPdfBookmarksAfterPageReverse(totalPages: number): void {
  if (totalPages <= 1) return;
  for (const bm of pdfBookmarksStore) {
    bm.pageIdx = Math.max(0, Math.min(totalPages - 1, totalPages - 1 - bm.pageIdx));
  }
}

function appendBlankPdfPage(): void {
  const nextNo = pdfPagesStore.length + 1;
  const blankPage: PdfPageModel = {
    presetKind: "blank",
    presetPageNo: nextNo,
    sourcePageIndex: undefined,
    pageTitle: "",
    plainParagraphs: [],
    tableRows: [],
    bodyHtml: "",
    strokes: []
  };
  refreshPresetPageLocale(blankPage);
  pdfPagesStore.push(blankPage);
  activePdfPageIdx = pdfPagesStore.length - 1;
}

function clonePdfPagePreservingNativeSource(srcPage: PdfPageModel): PdfPageModel {
  const rawJson = JSON.stringify(srcPage, (propKey, propVal) => (propKey === "externalSourcePdfBytes" ? undefined : propVal));
  const cloned = JSON.parse(rawJson) as PdfPageModel;
  attachNonEnumerableExternalBytes(cloned, srcPage.externalSourcePdfBytes);
  return cloned;
}

function applyPdfPageCopyPasteOrReverse(normCmd: string): boolean {
  if (normCmd.includes("pagecopy")) {
    const srcPage = pdfPagesStore[activePdfPageIdx];
    if (srcPage) copiedPdfPageSnapshot = clonePdfPagePreservingNativeSource(srcPage);
    return true;
  }
  if (normCmd.includes("pagepaste")) {
    if (blockUnlessPdfReaderFullEditRole()) return true;
    const templatePage = copiedPdfPageSnapshot ?? pdfPagesStore[activePdfPageIdx];
    if (templatePage) {
      const cloned = clonePdfPagePreservingNativeSource(templatePage);
      const insertAt = Math.min(pdfPagesStore.length, activePdfPageIdx + 1);
      pdfPagesStore.splice(insertAt, 0, cloned);
      remapPdfBookmarksAfterPageInsert(insertAt);
      activePdfPageIdx = insertAt;
    }
    return true;
  }
  if (normCmd.includes("reversepage")) {
    if (blockUnlessPdfReaderFullEditRole()) return true;
    pdfPagesStore.reverse();
    remapPdfBookmarksAfterPageReverse(pdfPagesStore.length);
    activePdfPageIdx = 0;
    return true;
  }
  return false;
}

function applyPdfPageStructureCommand(normCmd: string): boolean {
  ensurePdfPagesReady();
  const pageStep = pdfViewLayout === "double" ? 2 : 1;
  if (normCmd === "start_previous" || normCmd === "previouspage" || normCmd === "prevpage") {
    activePdfPageIdx = Math.max(0, activePdfPageIdx - pageStep);
    return true;
  }
  if (normCmd === "start_nextpage" || normCmd === "nextpage") {
    activePdfPageIdx = Math.min(pdfPagesStore.length - 1, activePdfPageIdx + pageStep);
    return true;
  }
  if (applyPdfPageCopyPasteOrReverse(normCmd)) return true;
  if (["insertpages", "insertblankpages", "importblankpages", "pageinsert"].some((kw) => normCmd.includes(kw))) {
    if (blockUnlessPdfReaderFullEditRole()) return true;
    appendBlankPdfPage();
    return true;
  }
  if (normCmd.includes("pagedelete") && pdfPagesStore.length > 1) {
    if (blockUnlessPdfReaderFullEditRole()) return true;
    const deletedIdx = activePdfPageIdx;
    pdfPagesStore.splice(deletedIdx, 1);
    remapPdfBookmarksAfterPageDelete(deletedIdx);
    activePdfPageIdx = Math.max(0, deletedIdx - 1);
    return true;
  }
  return false;
}

function resolveCombinedPdfReaderWatermark(): string {
  const vdrWm = getActiveEditorWatermarkText().trim();
  const baseWm = pdfWatermarkText.trim();
  if (baseWm && vdrWm && baseWm !== vdrWm) return `${baseWm} · ${vdrWm}`;
  return vdrWm || baseWm;
}

function applyPdfConvertCommand(normCmd: string): boolean {
  ensurePdfPagesReady();
  const isEn = isEnglishLocale();
  const isPhotoCmd = ["pdftophoto", "pdf2photo", "pdftopicture", "exportasimage", "kexportimage", "pdf2imgpdf"].some((kw) => normCmd.includes(kw));
  if (isPhotoCmd) {
    if (blockIfPdfDownloadDenied()) return true;
    const curPage = pdfPagesStore[activePdfPageIdx] ?? pdfPagesStore[0]!;
    const dataUrl = renderPdfPageToImageDataUrl(curPage, resolvePageVisualRotationDeg(curPage), resolveCombinedPdfReaderWatermark());
    triggerBrowserDataUrlDownload(dataUrl, `pdf-page-${activePdfPageIdx + 1}.png`);
    showCommandExecutionToast(isEn ? `Exported Page ${activePdfPageIdx + 1} as PNG image` : `已将第 ${activePdfPageIdx + 1} 页导出为图片`);
    return true;
  }
  if (["pdftoword", "pdf2word", "pdf2office"].some((kw) => normCmd.includes(kw))) {
    if (blockIfPdfDownloadDenied()) return true;
    if (pdfExtractToWordHandler) pdfExtractToWordHandler();
    else {
      const html = exportActivePdfPagesToWriterHtml();
      if (pdfConvertFormatHandler) pdfConvertFormatHandler("word", { html });
      else showCommandExecutionToast(isEn ? `PDF to Word data ready (${pdfPagesStore.length} pages)` : `已准备 PDF 转文字数据（共 ${pdfPagesStore.length} 页）`);
    }
    return true;
  }
  if (["pdftoexcel", "pdf2excel", "pdftablerecognize"].some((kw) => normCmd.includes(kw))) {
    if (blockIfPdfDownloadDenied()) return true;
    const rows = exportActivePdfPagesToEtRows();
    if (pdfConvertFormatHandler) pdfConvertFormatHandler("excel", { rows });
    else showCommandExecutionToast(isEn ? `PDF to Excel data ready (${rows.length} rows)` : `已准备 PDF 转表格数据（共 ${rows.length} 行）`);
    return true;
  }
  if (["pdftoppt", "pdf2ppt"].some((kw) => normCmd.includes(kw))) {
    if (blockIfPdfDownloadDenied()) return true;
    const slides = exportActivePdfPagesToWppSlides();
    if (pdfConvertFormatHandler) pdfConvertFormatHandler("ppt", { slides });
    else showCommandExecutionToast(isEn ? `PDF to PPT slides ready (${slides.length} slides)` : `已准备 PDF 转演示数据（共 ${slides.length} 页）`);
    return true;
  }
  return false;
}

function downloadExtractedSubsetWithToast(pages1Based: readonly number[], modeLabel: "extract" | "split"): void {
  if (blockIfPdfDownloadDenied()) return;
  const subsetBytes = extractPdfPageSubsetToBytes(pages1Based);
  const fileName = modeLabel === "split" ? `split-pages-${pages1Based.join("-")}.pdf` : `extracted-pages-${pages1Based.join("-")}.pdf`;
  triggerBrowserBytesDownload(subsetBytes, "application/pdf", fileName);
  const isEn = isEnglishLocale();
  showCommandExecutionToast(
    isEn
      ? `Exported ${pages1Based.length} page(s) to ${fileName}`
      : `已导出 ${pages1Based.length} 页至 ${fileName}`
  );
}

function applyPdfExtractSplitMergeCommand(normCmd: string, payloadValue?: string): boolean {
  ensurePdfPagesReady();
  const isSplit =
    normCmd.includes("pagesplit") ||
    normCmd.includes("splitpage") ||
    normCmd.includes("splitpdf") ||
    normCmd.includes("pdfsplit") ||
    normCmd === "tabstart_mergeorsplitpage";
  const isExtract = normCmd.includes("pageextract");
  if (isExtract || isSplit) {
    if (blockIfPdfDownloadDenied()) return true;
    const modeKind = isSplit ? "split" : "extract";
    if (payloadValue && payloadValue.trim()) {
      const parsed = parsePageRangeSpec(payloadValue, pdfPagesStore.length);
      downloadExtractedSubsetWithToast(parsed.length > 0 ? parsed : [activePdfPageIdx + 1], modeKind);
      return true;
    }
    if (typeof document !== "undefined") {
      openPdfPageRangeExtractModal(pdfPagesStore.length, modeKind, (pages) => downloadExtractedSubsetWithToast(pages, modeKind));
    } else {
      downloadExtractedSubsetWithToast([activePdfPageIdx + 1], modeKind);
    }
    return true;
  }
  const isMerge = ["pagemerge", "merge_pdf", "mergepdf", "pdfmerge", "importpagesfromfile"].some((kw) => normCmd.includes(kw));
  if (isMerge) {
    if (getActiveEditorGranularRole() !== "full_edit") {
      showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
      return true;
    }
    const originEpoch = getPdfTabSessionEpoch();
    openPdfMergeFilePicker((models, fileCount) => {
      if (originEpoch !== getPdfTabSessionEpoch() || getActiveEditorGranularRole() !== "full_edit") return;
      const totalAfter = appendMergedPdfPages(models);
      const isEn = isEnglishLocale();
      showCommandExecutionToast(isEn ? `Merged ${models.length} page(s) from ${fileCount} file(s) (Total: ${totalAfter})` : `已从 ${fileCount} 个文件合并 ${models.length} 页（当前共 ${totalAfter} 页）`);
    });
    return true;
  }
  return false;
}

function applyPdfPostilManageCommand(normCmd: string): boolean {
  const isEn = isEnglishLocale();
  if (normCmd === "postil_export" || normCmd === "exportcomments") {
    if (blockIfPdfDownloadDenied()) return true;
    const mdText = exportPdfAnnotationsMarkdown();
    const mdBytes = new TextEncoder().encode(mdText);
    triggerBrowserBytesDownload(mdBytes, "text/markdown;charset=utf-8", "pdf-annotations.md");
    showCommandExecutionToast(isEn ? "Exported PDF annotations summary (.md)" : "已导出 PDF 批注汇总报告 (.md)");
    return true;
  }
  if (normCmd === "postil_hideall" || normCmd === "hideallcomments" || normCmd === "showorhidecomments") {
    setPdfAnnotationsHidden(!arePdfAnnotationsHidden);
    const msg = arePdfAnnotationsHidden
      ? (isEn ? "All annotations hidden" : "已隐藏全部批注")
      : (isEn ? "All annotations visible" : "已显示全部批注");
    showCommandExecutionToast(msg);
    return true;
  }
  if (normCmd === "postil_clearall" || normCmd === "deleteallcomments" || normCmd === "clearallcomments") {
    if (!canClearAllPdfAnnotUnderActiveRole()) {
      showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
      return true;
    }
    const removedCount = clearAllPdfAnnotations();
    showCommandExecutionToast(
      isEn ? `Cleared ${removedCount} annotation(s)` : `已清空全部批注（共 ${removedCount} 处）`
    );
    return true;
  }
  return false;
}

const PDF_FORM_FILL_CMD_SET = new Set(["fillsign_formfilling", "edit_formfilling"]);
const PDF_COMMENT_BOX_CMD_SET = new Set(["insert_textcommentbox", "ct_textcommentbox"]);
const PDF_PAGE_ADD_TEXT_CMD_SET = new Set(["fillsign_formfilling", "edit_addtext", "insert_text", "pdfaddtext"]);
const PDF_FORM_RESET_CMD_SET = new Set([
  "resetform",
  "clearform",
  "formreset",
  "formclear",
  "formdata_clear",
  "formdata_reset",
  "fillsign_clearform",
  "fillsign_resetform",
  "formfilling_clear"
]);

function appendPdfCommentBoxNote(payloadValue: string | undefined): boolean {
  if (!canDrawPdfAnnotUnderActiveRole("note")) {
    showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
    return true;
  }
  currentPdfTool = "note";
  if (payloadValue?.trim()) {
    emitPdfBeforeMutateGuarded();
    const curPg = pdfPagesStore[activePdfPageIdx] ?? pdfPagesStore[0]!;
    const isSideways = isCurrentPdfRotationSideways();
    curPg.strokes.push({
      tool: "note",
      points: [{ x: 112, y: 180 }],
      ...(isSideways ? { basisSideways: true } : {}),
      labelText: payloadValue.trim()
    });
    pdfMutateCallback?.();
    pdfRefreshHook?.();
  }
  return true;
}

function applyPdfFormFillOrCommentBoxCmd(normCmd: string, payloadValue: string | undefined, isEn: boolean): boolean {
  if (PDF_FORM_RESET_CMD_SET.has(normCmd)) {
    if (!canEditPdfAcroFormControlsByRole()) {
      showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
      return true;
    }
    const count = clearOrResetPdfFormFields();
    showCommandExecutionToast(isEn ? `Reset ${count} form field(s)` : `已重置/清空 ${count} 项表单控件`);
    return true;
  }
  if (PDF_FORM_FILL_CMD_SET.has(normCmd) && (normCmd !== "fillsign_formfilling" || Boolean(payloadValue?.trim()))) {
    if (!canEditPdfAcroFormControlsByRole()) {
      showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
      return true;
    }
    const rawArg = (payloadValue ?? "").trim();
    const [fieldKey, fieldVal] = rawArg.includes("=") ? rawArg.split("=", 2) : ["Field_1", rawArg || (isEn ? "Filled" : "已填写")];
    updatePdfAcroFormFieldValue(fieldKey, fieldVal);
    showCommandExecutionToast(isEn ? `Updated form field: ${fieldKey}` : `已填写表单项：${fieldKey}`);
    return true;
  }
  if (PDF_COMMENT_BOX_CMD_SET.has(normCmd)) {
    return appendPdfCommentBoxNote(payloadValue);
  }
  return false;
}

function applyPdfWatermarkSubCommand(normCmd: string, payloadValue: string | undefined, isEn: boolean): boolean {
  if (normCmd.includes("removewatermark") || normCmd.includes("deletewatermark") || normCmd.includes("clearwatermark")) {
    if (blockUnlessPdfReaderFullEditRole()) return true;
    setPdfWatermarkText("");
    showCommandExecutionToast(isEn ? "Removed PDF watermark" : "已清除 PDF 页面水印");
    return true;
  }
  if (!normCmd.includes("watermark") && normCmd !== "protect") return false;
  if (blockUnlessPdfReaderFullEditRole()) return true;
  const isDirectText = payloadValue !== undefined && !payloadValue.includes("|") && !normCmd.includes("renew") && !normCmd.includes("custom");
  if (isDirectText) {
    setPdfWatermarkText(payloadValue);
    return true;
  }
  if (typeof document !== "undefined") {
    openPdfWatermarkConfigModal(pdfWatermarkText, (nextWm) => {
      setPdfWatermarkText(nextWm);
      showCommandExecutionToast(nextWm ? (isEn ? `Applied watermark: ${nextWm}` : `已应用水印：${nextWm}`) : (isEn ? "Removed PDF watermark" : "已清除 PDF 页面水印"));
    });
  } else {
    setPdfWatermarkText(isEn ? "CONFIDENTIAL" : "内部机密");
  }
  return true;
}

function applyPdfFillSignAndWatermarkCommand(normCmd: string, payloadValue?: string): boolean {
  const isEn = isEnglishLocale();
  if (applyPdfFormFillOrCommentBoxCmd(normCmd, payloadValue, isEn)) return true;
  if (PDF_PAGE_ADD_TEXT_CMD_SET.has(normCmd)) {
    if (!canDrawPdfAnnotUnderActiveRole("freetext")) {
      showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
      return true;
    }
    currentPdfTool = "freetext";
    if (payloadValue && payloadValue.trim()) {
      pendingFreeTextDraft = payloadValue.trim();
      addPdfFreeTextAnnotation(activePdfPageIdx, 0.15, 0.25, pendingFreeTextDraft);
      return true;
    }
    openPdfFreeTextModal(pendingFreeTextDraft, (filled, hex) => {
      pendingFreeTextDraft = filled;
      addPdfFreeTextAnnotation(activePdfPageIdx, 0.15, 0.25, filled, hex);
      showCommandExecutionToast(isEn ? `Inserted text "${filled}"` : `已插入自由文字“${filled}”`);
    });
    return true;
  }
  return applyPdfWatermarkSubCommand(normCmd, payloadValue, isEn);
}

function isPdfExitToHandCommand(normCmd: string): boolean {
  return (
    normCmd.includes("handtool") ||
    normCmd.includes("selecttool") ||
    normCmd.includes("selectiontool") ||
    normCmd.endsWith("_exit") ||
    normCmd.endsWith("exitedit") ||
    normCmd === "pdfexitmerge"
  );
}

function buildPdfContextHost(): PdfContextEngineHost {
  return {
    pagesStore: pdfPagesStore,
    getActivePageIdx: () => activePdfPageIdx,
    setActivePageIdx: (nextIdx: number) => {
      activePdfPageIdx = Math.max(0, Math.min(pdfPagesStore.length - 1, nextIdx));
    },
    getRotationDeg: () => currentPdfRotationDeg,
    getWatermarkText: () => pdfWatermarkText,
    getCurrentTool: () => currentPdfTool,
    setCurrentTool: (nextTool) => { currentPdfTool = nextTool; },
    notifyContextTabs: (tabIds) => { pdfContextCallback?.(tabIds); },
    notifyBeforeMutate: () => { emitPdfBeforeMutateGuarded(); },
    notifyMutate: () => { pdfMutateCallback?.(); },
    refreshCanvas: (nextIdx) => { pdfRefreshHook?.(nextIdx); }
  };
}

function resolveAnnotToolSwitchSpec(normCmd: string): {
  tool: PdfStrokeToolKind;
  toastKey?: string;
  contextTabs?: string[];
  openSignature?: boolean;
} | null {
  if (normCmd.includes("underline")) return { tool: "underline", toastKey: "pdf.toast.highlightActive" };
  if (normCmd.includes("strikeout")) return { tool: "strikeout", toastKey: "pdf.toast.highlightActive" };
  if (normCmd.includes("highlight")) return { tool: "highlight", toastKey: "pdf.toast.highlightActive" };
  if (normCmd.includes("shape") || normCmd.startsWith("path_") || normCmd === "insertpath") {
    return { tool: "rect", toastKey: "pdf.toast.shapeActive", contextTabs: ["CT_ShapeStyle"] };
  }
  if (normCmd.includes("graffiti")) {
    return { tool: "graffiti", toastKey: "pdf.toast.graffitiActive", contextTabs: ["CT_Graffiti"] };
  }
  if (normCmd.includes("signature")) return { tool: "signature", openSignature: true };
  if (normCmd.includes("stamp")) return { tool: "stamp", toastKey: "pdf.toast.stampActive" };
  if (normCmd.includes("comment") || normCmd.includes("noteborder")) {
    return { tool: "note", toastKey: "pdf.toast.noteActive", contextTabs: ["CT_TextCommentBox"] };
  }
  return null;
}

function applyPdfAnnotToolSelection(normCmd: string, fallbackLabel: string): void {
  if (isPdfExitToHandCommand(normCmd)) {
    currentPdfTool = "hand";
    pdfContextCallback?.([]);
    return;
  }
  const spec = resolveAnnotToolSwitchSpec(normCmd);
  if (spec) {
    if (!canDrawPdfAnnotUnderActiveRole(spec.tool)) {
      showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
      return;
    }
    currentPdfTool = spec.tool;
    if (spec.contextTabs) pdfContextCallback?.(spec.contextTabs);
    if (spec.openSignature) {
      openPdfSignatureConfigModal((txt) => showCommandExecutionToast(t("pdf.toast.signatureReady", { text: txt })));
    } else if (spec.toastKey) {
      showCommandExecutionToast(t(spec.toastKey));
    }
    return;
  }
  if (normCmd.includes("print")) {
    if (blockIfPdfPrintDenied()) return;
    if (typeof window !== "undefined" && typeof window.print === "function") window.print();
    showCommandExecutionToast(isEnglishLocale() ? "Sent PDF document to print queue" : "已将 PDF 文档发送至打印队列");
    return;
  }
  showCommandExecutionToast(t("pdf.toast.commandExecuted", { command: fallbackLabel }));
}

function computeDynamicPdfFitZoom(mode: "fitpage" | "fitwidth"): number {
  const host = typeof document !== "undefined" ? document.querySelector<HTMLElement>(".wpp-viewport .writer-viewport") : null;
  const availW = Math.max(360, (host?.clientWidth ?? 1020) - 48);
  const availH = Math.max(320, (host?.clientHeight ?? 860) - 48);
  const normRot = resolvePageVisualRotationDeg(pdfPagesStore[activePdfPageIdx]);
  const isSideways = normRot === 90 || normRot === 270;
  const effW = isSideways ? PDF_CANVAS_H : PDF_CANVAS_W;
  const effH = isSideways ? PDF_CANVAS_W : PDF_CANVAS_H;
  const ratio = mode === "fitwidth" ? availW / effW : Math.min(availW / effW, availH / effH);
  return Math.max(25, Math.min(400, Math.round(ratio * 100)));
}

function applyPdfLayoutOrJumpCmd(norm: string, payloadValue?: string): boolean {
  if (norm.includes("doublepage") || norm.includes("twopage")) {
    pdfViewLayout = "double";
    return true;
  }
  if (norm.includes("continuous") && !norm.includes("singlepage")) {
    pdfViewLayout = "continuous";
    return true;
  }
  if (norm.includes("singlepage")) {
    pdfViewLayout = "single";
    return true;
  }
  if (norm.includes("pageindexchanged") || norm.includes("gotopage") || norm === "pageselect") {
    ensurePdfPagesReady();
    const targetNo = Number.parseInt((payloadValue ?? "").trim(), 10);
    if (Number.isFinite(targetNo) && targetNo >= 1) {
      activePdfPageIdx = Math.max(0, Math.min(pdfPagesStore.length - 1, targetNo - 1));
    }
    return true;
  }
  return false;
}

function computeNextPdfZoomValue(currentZoom: number, norm: string, payloadValue?: string): number | null {
  const pctMatch = (payloadValue ?? "").match(/(\d+(?:\.\d+)?)\s*%?/);
  if ((norm.includes("zoom%") || norm === "start_zoom%" || norm === "zoom") && pctMatch) {
    return Math.max(25, Math.min(400, Math.round(Number.parseFloat(pctMatch[1]))));
  }
  if (norm === "start_zoom%") return currentZoom;
  if (norm.includes("zoomin") || norm.includes("enlarge") || norm === "ebook_fontsize_zoom") {
    return Math.min(400, currentZoom + 15);
  }
  if (norm.includes("zoomout") || norm.includes("shrink") || norm.includes("narrow")) return Math.max(25, currentZoom - 15);
  if (norm.includes("actual") || norm.includes("100")) return 100;
  if (norm.includes("fitpage")) return computeDynamicPdfFitZoom("fitpage");
  if (norm.includes("fitwidth")) return computeDynamicPdfFitZoom("fitwidth");
  return null;
}

function applyPdfReaderStepRotation(deltaDeg: -90 | 90 | 180): boolean {
  if (blockUnlessPdfReaderFullEditRole()) return true;
  ensurePdfPagesReady();
  const nextRot = ((currentPdfRotationDeg + deltaDeg) % 360 + 360) % 360;
  rotateAllStoredPdfStrokesByDelta(deltaDeg, nextRot);
  currentPdfRotationDeg = nextRot;
  return true;
}

function applyPdfBookmarkSubCmd(norm: string): boolean {
  if (norm === "viewbookmark" || norm === "bookmarkpanel" || norm === "bookmarks" || norm === "showbookmarks") {
    pdfSidebarTab = "bookmarks";
    return true;
  }
  if (norm.includes("delete") || norm.includes("remove") || norm.includes("clear")) {
    deletePdfBookmarkById();
    return true;
  }
  if (!norm.includes("add") && (norm.includes("rename") || norm.includes("edit"))) {
    const lastBm = pdfBookmarksStore[pdfBookmarksStore.length - 1];
    if (!canMutatePdfBookmarksUnderActiveRole()) {
      showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
    } else if (lastBm) {
      renamePdfBookmarkById(lastBm.id, `${lastBm.title}*`);
    }
    return true;
  }
  addPdfBookmark();
  return true;
}

function applyPdfRotationBookmarkOrFindCmd(norm: string): boolean {
  if (norm.includes("counterclockwise") || norm.includes("reverse90")) return applyPdfReaderStepRotation(-90);
  if (norm.includes("clockwise") || norm.includes("rotate90")) return applyPdfReaderStepRotation(90);
  if (norm.includes("rotate180")) return applyPdfReaderStepRotation(180);
  if (norm.includes("bookmark")) return applyPdfBookmarkSubCmd(norm);
  if (norm.includes("textquery") || norm === "find" || norm.includes("findreplace")) {
    isPdfFindBarOpen = true;
    return true;
  }
  return false;
}

function dispatchPdfMutatingOrStructureCmd(norm: string, payloadValue?: string): boolean {
  return (
    applyPdfLayoutOrJumpCmd(norm, payloadValue) ||
    applyPdfConvertCommand(norm) ||
    applyPdfExtractSplitMergeCommand(norm, payloadValue) ||
    applyPdfPostilManageCommand(norm) ||
    applyPdfFillSignAndWatermarkCommand(norm, payloadValue) ||
    applyPdfPageStructureCommand(norm)
  );
}

function findActivePdfPageHostElement(): HTMLElement | null {
  if (typeof document === "undefined") return null;
  return (
    document.querySelector<HTMLElement>(`.writer-a4-page[data-pdf-page-idx="${activePdfPageIdx}"]`) ??
    document.querySelector<HTMLElement>(`.wo-pdf-page-card[data-pdf-page="${activePdfPageIdx}"]`)
  );
}

function captureActivePdfCanvasRgba(): { width: number; height: number; rgba: Uint8Array } | null {
  const host = findActivePdfPageHostElement();
  const activeCanvas = host?.querySelector<HTMLCanvasElement>("canvas") ?? null;
  const ctx = activeCanvas?.getContext("2d");
  if (!activeCanvas || !ctx || activeCanvas.width <= 0 || activeCanvas.height <= 0) return null;
  const imgData = ctx.getImageData(0, 0, activeCanvas.width, activeCanvas.height);
  return {
    width: imgData.width,
    height: imgData.height,
    rgba: new Uint8Array(imgData.data.buffer, imgData.data.byteOffset, imgData.data.byteLength)
  };
}

function tryDispatchPdfFrontierPanelCmd(norm: string): boolean {
  if (norm === "pdfocr" || norm === "offlineocr" || norm === "ocrrecognize" || norm === "scanocr") {
    if (typeof document === "undefined") return true;
    openPdfOfflineOcrModal({
      captureCurrentPageImage: captureActivePdfCanvasRgba,
      onMountOverlayHtml: (ocrResult) => {
        const host = findActivePdfPageHostElement();
        if (!host) return;
        host.querySelector("[data-wo-ocr-layer]")?.remove();
        const wrap = document.createElement("div");
        wrap.innerHTML = ocrResult.overlayHtml;
        if (wrap.firstElementChild) host.appendChild(wrap.firstElementChild);
      }
    });
    return true;
  }
  if (norm === "pdfreflow" || norm === "pdfparagraphreflow" || norm === "pdfeditparagraph") {
    if (typeof document === "undefined") return true;
    const currentPage = pdfPagesStore[activePdfPageIdx];
    const initialText = currentPage?.bodyHtml.replace(/<[^>]+>/g, " ").trim() ?? "";
    openPdfParagraphReflowEditorModal(initialText, ({ text, fontFamily, fontSizePt }) => {
      if (!currentPage) return;
      emitPdfBeforeMutateGuarded();
      currentPage.bodyHtml = `<p style="font-family:${fontFamily};font-size:${fontSizePt}pt;line-height:1.6;">${text}</p>`;
      pdfMutateCallback?.();
      pdfRefreshHook?.();
      showCommandExecutionToast(isEnglishLocale() ? "PDF paragraph reflow applied" : "PDF 段落图文重排已应用");
    });
    return true;
  }
  return false;
}

export function applyCommandToPdfZoom(
  currentZoom: number,
  cmdId: string,
  labelText = "",
  payloadValue?: string
): number {
  const norm = cmdId.toLowerCase();
  if (tryDispatchPdfFrontierPanelCmd(norm)) return currentZoom;
  const explicitZoom = computeNextPdfZoomValue(currentZoom, norm, payloadValue);
  if (explicitZoom !== null) {
    syncPdfInlineRibbonControls(explicitZoom);
    return explicitZoom;
  }
  if (applyPdfRotationBookmarkOrFindCmd(norm)) return currentZoom;
  if (dispatchPdfMutatingOrStructureCmd(norm, payloadValue)) {
    syncPdfInlineRibbonControls();
    return currentZoom;
  }
  if (isPdfExitToHandCommand(norm)) {
    resetPdfContextEngineRuntime();
    currentPdfTool = "hand";
    pdfContextCallback?.([]);
    return currentZoom;
  }
  ensurePdfPagesReady();
  const countsBefore = pdfPagesStore.map((pgItem) => pgItem.strokes.length);
  if (tryHandlePdfContextTabCommand(buildPdfContextHost(), norm, cmdId, labelText || cmdId, payloadValue)) {
    const isSideways = isCurrentPdfRotationSideways();
    if (isSideways) {
      pdfPagesStore.forEach((pgItem, pgIdx) => markNewlyAppendedStrokesSideways(pgItem, countsBefore[pgIdx] ?? pgItem.strokes.length, true));
    }
    syncPdfInlineRibbonControls();
    return currentZoom;
  }
  applyPdfAnnotToolSelection(norm, labelText || cmdId);
  return currentZoom;
}
