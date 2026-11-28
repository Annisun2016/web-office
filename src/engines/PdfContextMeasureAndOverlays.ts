import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { getActiveEditorGranularRole, isActiveEditorReadOnly } from "../docspace/editorWatermarkAndGuards";
import { isEnglishLocale, t } from "../i18n";
import {
  PDF_A4_HEIGHT_PT,
  PDF_A4_WIDTH_PT,
  PDF_CANVAS_HEIGHT_PX,
  PDF_CANVAS_WIDTH_PX,
  buildPdfCodePointToUnicodeCMap,
  encodePdfUtf16BeHex,
  renderPdfPageToImageDataUrl,
  serializePagesSubsetToPdf14Bytes,
  triggerBrowserBytesDownload,
  wrapPdfTextLinesByWidthPt,
  type PdfPageModel,
  type PdfStrokeRecord
} from "./PdfAdvancedToolsEngine";

export type PdfEbookFontMode = "sans" | "serif" | "kai";
export type PdfMeasureMode = "none" | "distance" | "perimeter" | "area";
export type PdfLineDashKind = "solid" | "dashed" | "dotted";
export type PdfArrowEndKind = "none" | "arrow" | "circle" | "diamond";

export type PdfAnnotSubVariant =
  | "none"
  | "replace_mark"
  | "insert_mark"
  | "instruct_box"
  | "form_field"
  | "hyperlink"
  | "image_box"
  | "media_audio"
  | "media_video"
  | "highlighter_pen"
  | "watercolor_pen"
  | "measure_distance"
  | "measure_perimeter"
  | "measure_area"
  | "attachment_pin";

export interface PdfExtendedStrokeMeta {
  subVariant?: PdfAnnotSubVariant;
  fontFamily?: string;
  opacity?: number;
  lineWidth?: number;
  borderStyle?: PdfLineDashKind;
  borderColorHex?: string;
  fillColorHex?: string;
  arrowEndStyle?: PdfArrowEndKind;
  rotationDeg?: number;
  flipX?: boolean;
  flipY?: boolean;
  clipInsetPx?: number;
  linkUrl?: string;
  imageDataUrl?: string;
  mediaKind?: "audio" | "video";
  mediaPosterText?: string;
  mediaAutoPlay?: boolean;
  formFieldKey?: string;
  formFieldValue?: string;
  formFieldType?: string;
  origFieldObjId?: number;
  origParentFieldObjId?: number;
  origPdfRect?: [number, number, number, number];
}

export type PdfRichStrokeRecord = PdfStrokeRecord & PdfExtendedStrokeMeta;

export interface PdfExtendedPageMeta {
  backgroundHex?: string;
  headerText?: string;
  pageNumberEnabled?: boolean;
  firstLineIndentEm?: number;
  hasSuperscriptBadge?: boolean;
  tableLineHeight?: number;
  tableLetterSpacingPx?: number;
  tableCellFillHex?: string;
}

export type PdfRichPageModel = PdfPageModel & PdfExtendedPageMeta;

export interface PdfMeasureSnapFlags {
  endpoint: boolean;
  path: boolean;
  midpoint: boolean;
  intersection: boolean;
}

export interface PdfMeasureState {
  mode: PdfMeasureMode;
  scalePtToMm: number;
  snap: PdfMeasureSnapFlags;
  panelVisible: boolean;
  activePoints: Array<{ x: number; y: number }>;
  lastDistanceMm: number;
  lastPerimeterMm: number;
  lastAreaMm2: number;
}

export const PDF_SLIDESHOW_OVERLAY_ID = "wo-pdf-slideshow-overlay";
export const PDF_MEASURE_PANEL_ID = "wo-pdf-measure-panel";
const SNAP_THRESHOLD_PX = 16;
const SCALE_CYCLE_STEPS = [1, 2, 5, 10, 0.5];

function resolvePtPerCanvasPx(): number {
  return (PDF_A4_WIDTH_PT || 595) / (PDF_CANVAS_WIDTH_PX || 794);
}

let currentEbookFontMode: PdfEbookFontMode = "sans";
let activeSlideshowKeyHandler: ((ev: KeyboardEvent) => void) | null = null;
let slideshowOpenFlag = false;

const pdfMeasureState: PdfMeasureState = {
  mode: "none",
  scalePtToMm: 1,
  snap: { endpoint: true, path: false, midpoint: false, intersection: false },
  panelVisible: false,
  activePoints: [],
  lastDistanceMm: 0,
  lastPerimeterMm: 0,
  lastAreaMm2: 0
};

export function getPdfEbookFontMode(): PdfEbookFontMode {
  return currentEbookFontMode;
}

export function setPdfEbookFontMode(mode: PdfEbookFontMode): void {
  currentEbookFontMode = mode;
}

export function cyclePdfEbookFontMode(payloadValue?: string): PdfEbookFontMode {
  const hint = (payloadValue ?? "").trim().toLowerCase();
  if (hint === "sans" || hint === "serif" || hint === "kai") {
    currentEbookFontMode = hint;
    return currentEbookFontMode;
  }
  const order: PdfEbookFontMode[] = ["sans", "serif", "kai"];
  const curIdx = order.indexOf(currentEbookFontMode);
  currentEbookFontMode = order[(curIdx + 1) % order.length];
  return currentEbookFontMode;
}

export function applyPdfPageRichDomStyles(
  pageArticle: HTMLElement,
  bodyWrap: HTMLElement,
  pageModel: PdfPageModel
): void {
  const richPage = pageModel as PdfRichPageModel;
  const fontMap: Record<PdfEbookFontMode, string> = {
    sans: 'system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif',
    serif: '"SimSun", "Songti SC", Georgia, serif',
    kai: '"KaiTi", "STKaiti", "Kaiti SC", cursive, serif'
  };
  bodyWrap.style.fontFamily = fontMap[currentEbookFontMode];
  bodyWrap.dataset.ebookFontMode = currentEbookFontMode;
  const customBg = richPage.backgroundHex || (currentEbookFontMode === "kai" ? "#f4f9f1" : "");
  if (customBg) {
    pageArticle.style.background = customBg;
    bodyWrap.dataset.pageBackground = customBg;
  }
  mountRichStrokeDomWidgets(bodyWrap, pageModel.strokes as PdfRichStrokeRecord[]);
}

export function sanitizePdfHyperlinkUrl(rawUrl: string | undefined): string | null {
  if (rawUrl === undefined) return "https://example.org";
  const compactUrl = rawUrl.replace(/[\u0000-\u0020]+/g, "");
  if (/^(?:https?:\/\/|mailto:)/i.test(compactUrl)) {
    return compactUrl;
  }
  return null;
}

function isSafePdfInlineImageUrl(rawUrl: string | undefined): boolean {
  if (!rawUrl) return false;
  const compactUrl = rawUrl.replace(/[\u0000-\u0020]+/g, "");
  return /^(?:https?:\/\/|data:image\/(?:png|jpeg|gif|webp);base64,[a-z0-9+/=%-]+$)/i.test(compactUrl);
}

function createSafePdfHyperlinkWidget(strokeItem: PdfRichStrokeRecord): HTMLParagraphElement {
  const para = document.createElement("p");
  para.dataset.pdfHyperlink = "1";
  const validatedHref = sanitizePdfHyperlinkUrl(strokeItem.linkUrl);
  const anchor = document.createElement("a");
  if (validatedHref) {
    anchor.setAttribute("href", validatedHref);
    anchor.target = "_blank";
    anchor.rel = "noopener noreferrer";
  }
  anchor.style.cssText = "color:#2563eb;text-decoration:underline;";
  const displayLabel = strokeItem.freeText ?? validatedHref ?? "#";
  anchor.textContent = `🔗 ${displayLabel}`;
  para.appendChild(anchor);
  return para;
}

export function canEditPdfAcroFormControlsByRole(): boolean {
  if (isActiveEditorReadOnly()) return false;
  const roleMode = getActiveEditorGranularRole();
  return roleMode === "full_edit" || roleMode === "fill_forms_only";
}

function applyAcroFormRectPositioning(row: HTMLElement, rect?: [number, number, number, number]): void {
  if (!rect || rect.length !== 4) return;
  const minX = Math.min(rect[0], rect[2]);
  const maxX = Math.max(rect[0], rect[2]);
  const minY = Math.min(rect[1], rect[3]);
  const maxY = Math.max(rect[1], rect[3]);
  if (maxX - minX < 8 || maxY - minY < 8) return;
  const leftPct = Math.max(0, Math.min(92, (minX / 595) * 100));
  const topPct = Math.max(0, Math.min(94, ((842 - maxY) / 842) * 100));
  const widthPct = Math.max(12, Math.min(100 - leftPct, ((maxX - minX) / 595) * 100));
  row.dataset.pdfRectPositioned = "1";
  row.style.cssText = `position:absolute;left:${leftPct.toFixed(2)}%;top:${topPct.toFixed(2)}%;min-width:${widthPct.toFixed(2)}%;display:flex;align-items:center;gap:4px;z-index:6;`;
}

function createPdfAcroFormDomWidget(strokeItem: PdfRichStrokeRecord, indexSeq: number): HTMLElement {
  const row = document.createElement("div");
  row.className = "wo-pdf-acroform-widget";
  row.dataset.pdfAcroformWidget = "1";
  row.style.cssText = "display:flex;align-items:center;gap:8px;margin:8px 0;";
  applyAcroFormRectPositioning(row, strokeItem.origPdfRect);
  const fieldKey = strokeItem.formFieldKey || `Field_${indexSeq}`;
  const labelEl = document.createElement("label");
  labelEl.textContent = `${fieldKey}:`;
  labelEl.style.cssText = "font-size:12px;font-weight:600;color:#1e293b;";
  const inputEl = document.createElement("input");
  inputEl.type = "text";
  inputEl.className = "wo-pdf-form-control";
  inputEl.dataset.pdfFormField = "1";
  inputEl.dataset.acroformField = fieldKey;
  inputEl.value = strokeItem.formFieldValue ?? "";
  inputEl.style.cssText = "padding:4px 8px;border:1px solid #2563eb;border-radius:4px;font-size:12px;";
  row.append(labelEl, inputEl);
  return row;
}

function bindSinglePdfFormControlRoleGuard(
  ctrlEl: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  pageModel: PdfPageModel,
  onBeforeMutate?: () => void,
  onMutate?: () => void
): void {
  const fieldKey = ctrlEl.dataset.acroformField || ctrlEl.name || "";
  const matchedStroke = (pageModel.strokes as PdfRichStrokeRecord[]).find(
    (st) => st.subVariant === "form_field" && st.formFieldKey === fieldKey
  );
  const initialValue = matchedStroke?.formFieldValue ?? ctrlEl.value;
  const canEdit = canEditPdfAcroFormControlsByRole();
  if ("readOnly" in ctrlEl) ctrlEl.readOnly = !canEdit;
  ctrlEl.disabled = !canEdit;
  ctrlEl.dataset.formLocked = canEdit ? "0" : "1";
  const applyOrBlockChange = (ev: Event): void => {
    if (!canEditPdfAcroFormControlsByRole()) {
      ev.preventDefault();
      ctrlEl.value = matchedStroke?.formFieldValue ?? initialValue;
      showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
      return;
    }
    onBeforeMutate?.();
    if (matchedStroke) {
      matchedStroke.formFieldValue = ctrlEl.value;
      matchedStroke.freeText = `${matchedStroke.formFieldKey ?? fieldKey}: ${ctrlEl.value}`;
      matchedStroke.labelText = matchedStroke.freeText;
    }
    onMutate?.();
  };
  ctrlEl.addEventListener("beforeinput", (ev) => {
    if (!canEditPdfAcroFormControlsByRole()) {
      ev.preventDefault();
      showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
    }
  });
  ctrlEl.addEventListener("input", applyOrBlockChange);
  ctrlEl.addEventListener("change", applyOrBlockChange);
}

export function syncPdfPageAcroFormControlsDom(
  bodyWrap: HTMLElement,
  pageModel: PdfPageModel,
  onBeforeMutate?: () => void,
  onMutate?: () => void
): void {
  const controls = bodyWrap.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
    "input, textarea, select"
  );
  controls.forEach((ctrl) => bindSinglePdfFormControlRoleGuard(ctrl, pageModel, onBeforeMutate, onMutate));
}

function escapeCssAttrSelectorValue(raw: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
    return CSS.escape(raw);
  }
  return raw.replace(/["\\]/g, "\\$&");
}

function mountRichStrokeDomWidgets(bodyWrap: HTMLElement, strokes: readonly PdfRichStrokeRecord[]): void {
  let formIdx = 0;
  for (const st of strokes) {
    if (st.subVariant === "form_field") {
      formIdx += 1;
      const key = st.formFieldKey || `Field_${formIdx}`;
      if (!bodyWrap.querySelector(`[data-acroform-field="${escapeCssAttrSelectorValue(key)}"]`)) {
        bodyWrap.appendChild(createPdfAcroFormDomWidget(st, formIdx));
      }
    } else if (st.subVariant === "image_box" && !bodyWrap.querySelector('[data-pdf-image-box="1"]')) {
      const fig = document.createElement("figure");
      fig.className = "wo-pdf-inline-image";
      fig.dataset.pdfImageBox = "1";
      fig.style.cssText = `margin:12px 0;opacity:${Number.isFinite(st.opacity) ? st.opacity : 1};`;
      const img = document.createElement("img");
      if (isSafePdfInlineImageUrl(st.imageDataUrl)) {
        img.setAttribute("src", (st.imageDataUrl ?? "").replace(/[\u0000-\u0020]+/g, ""));
      }
      img.setAttribute("alt", st.labelText ?? "Image");
      img.style.cssText = "max-width:240px;border:1px solid var(--ribbon-border, #cbd5e1);border-radius:4px;";
      fig.appendChild(img);
      bodyWrap.appendChild(fig);
    } else if (st.subVariant === "hyperlink" && !bodyWrap.querySelector('[data-pdf-hyperlink="1"]')) {
      bodyWrap.appendChild(createSafePdfHyperlinkWidget(st));
    } else if ((st.subVariant === "media_audio" || st.subVariant === "media_video") && !bodyWrap.querySelector("[data-pdf-media-card]")) {
      const card = document.createElement("div");
      card.className = "wo-pdf-media-card";
      card.dataset.pdfMediaCard = st.mediaKind ?? "video";
      card.dataset.pdfMediaPoster = st.mediaPosterText ?? "";
      card.textContent = st.labelText ?? "";
      bodyWrap.appendChild(card);
    }
  }
}

export function getPdfMeasureState(): Readonly<PdfMeasureState> {
  return pdfMeasureState;
}

export function resetPdfMeasureAndOverlayState(): void {
  currentEbookFontMode = "sans";
  pdfMeasureState.mode = "none";
  pdfMeasureState.scalePtToMm = 1;
  pdfMeasureState.snap = { endpoint: true, path: false, midpoint: false, intersection: false };
  pdfMeasureState.panelVisible = false;
  pdfMeasureState.activePoints = [];
  pdfMeasureState.lastDistanceMm = 0;
  pdfMeasureState.lastPerimeterMm = 0;
  pdfMeasureState.lastAreaMm2 = 0;
  closePdfSlideshowOverlay();
  if (typeof document !== "undefined") {
    document.getElementById(PDF_MEASURE_PANEL_ID)?.remove();
  }
}

export function serializePdfMeasureStateJson(): string {
  return JSON.stringify(pdfMeasureState);
}

export function restorePdfMeasureStateJson(rawJson?: string): void {
  if (!rawJson) return;
  try {
    const parsed = JSON.parse(rawJson) as Partial<PdfMeasureState>;
    if (parsed.mode) pdfMeasureState.mode = parsed.mode;
    if (typeof parsed.scalePtToMm === "number" && parsed.scalePtToMm > 0) {
      pdfMeasureState.scalePtToMm = parsed.scalePtToMm;
    }
    if (parsed.snap) pdfMeasureState.snap = { ...pdfMeasureState.snap, ...parsed.snap };
    pdfMeasureState.panelVisible = Boolean(parsed.panelVisible);
    pdfMeasureState.activePoints = Array.isArray(parsed.activePoints) ? parsed.activePoints : [];
    recomputeStoredMeasureMetrics();
  } catch (err: unknown) {
    if (err instanceof Error && err.message.length === 0) return;
  }
}

export function computePdfMeasureMetrics(
  points: ReadonlyArray<{ x: number; y: number }>,
  scalePtToMm: number
): { distanceMm: number; perimeterMm: number; areaMm2: number } {
  const mmPerPx = resolvePtPerCanvasPx() * Math.max(0.01, scalePtToMm);
  if (points.length < 2) return { distanceMm: 0, perimeterMm: 0, areaMm2: 0 };
  let polyLenPx = 0;
  for (let i = 1; i < points.length; i += 1) {
    polyLenPx += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
  }
  const closeGapPx = points.length >= 3
    ? Math.hypot(points[0].x - points[points.length - 1].x, points[0].y - points[points.length - 1].y)
    : 0;
  let twiceAreaPx2 = 0;
  if (points.length >= 3) {
    for (let i = 0; i < points.length; i += 1) {
      const nextPt = points[(i + 1) % points.length];
      twiceAreaPx2 += points[i].x * nextPt.y - nextPt.x * points[i].y;
    }
  }
  return {
    distanceMm: Number((polyLenPx * mmPerPx).toFixed(2)),
    perimeterMm: Number(((polyLenPx + closeGapPx) * mmPerPx).toFixed(2)),
    areaMm2: Number((Math.abs(twiceAreaPx2) * 0.5 * mmPerPx * mmPerPx).toFixed(2))
  };
}

function recomputeStoredMeasureMetrics(): void {
  const metrics = computePdfMeasureMetrics(pdfMeasureState.activePoints, pdfMeasureState.scalePtToMm);
  pdfMeasureState.lastDistanceMm = metrics.distanceMm;
  pdfMeasureState.lastPerimeterMm = metrics.perimeterMm;
  pdfMeasureState.lastAreaMm2 = metrics.areaMm2;
}

function projectPointOntoSegment(
  pt: { x: number; y: number },
  segA: { x: number; y: number },
  segB: { x: number; y: number }
): { x: number; y: number } {
  const dx = segB.x - segA.x;
  const dy = segB.y - segA.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 0.0001) return { x: segA.x, y: segA.y };
  const ratio = Math.max(0, Math.min(1, ((pt.x - segA.x) * dx + (pt.y - segA.y) * dy) / lenSq));
  return { x: segA.x + ratio * dx, y: segA.y + ratio * dy };
}

function computeSegmentIntersection(
  p1: { x: number; y: number },
  p2: { x: number; y: number },
  p3: { x: number; y: number },
  p4: { x: number; y: number }
): { x: number; y: number } | null {
  const denom = (p1.x - p2.x) * (p3.y - p4.y) - (p1.y - p2.y) * (p3.x - p4.x);
  if (Math.abs(denom) < 0.0001) return null;
  const tVal = ((p1.x - p3.x) * (p3.y - p4.y) - (p1.y - p3.y) * (p3.x - p4.x)) / denom;
  const uVal = -((p1.x - p2.x) * (p1.y - p3.y) - (p1.y - p2.y) * (p1.x - p3.x)) / denom;
  if (tVal < 0 || tVal > 1 || uVal < 0 || uVal > 1) return null;
  return { x: p1.x + tVal * (p2.x - p1.x), y: p1.y + tVal * (p2.y - p1.y) };
}

function collectStrokeSegments(
  strokes: readonly PdfStrokeRecord[]
): Array<{ a: { x: number; y: number }; b: { x: number; y: number } }> {
  const segs: Array<{ a: { x: number; y: number }; b: { x: number; y: number } }> = [];
  for (const st of strokes) {
    for (let i = 1; i < st.points.length; i += 1) {
      segs.push({ a: st.points[i - 1], b: st.points[i] });
    }
  }
  return segs;
}

export function computeSnappedPdfMeasurePoint(
  rawPt: { x: number; y: number },
  strokes: readonly PdfStrokeRecord[],
  snapFlags: PdfMeasureSnapFlags = pdfMeasureState.snap
): { x: number; y: number; snappedBy?: "endpoint" | "midpoint" | "path" | "intersection" } {
  const segs = collectStrokeSegments(strokes);
  if (snapFlags.endpoint) {
    for (const st of strokes) {
      for (const pt of st.points) {
        if (Math.hypot(pt.x - rawPt.x, pt.y - rawPt.y) <= SNAP_THRESHOLD_PX) {
          return { x: Math.round(pt.x), y: Math.round(pt.y), snappedBy: "endpoint" };
        }
      }
    }
  }
  if (snapFlags.midpoint) {
    for (const seg of segs) {
      const mid = { x: (seg.a.x + seg.b.x) / 2, y: (seg.a.y + seg.b.y) / 2 };
      if (Math.hypot(mid.x - rawPt.x, mid.y - rawPt.y) <= SNAP_THRESHOLD_PX) {
        return { x: Math.round(mid.x), y: Math.round(mid.y), snappedBy: "midpoint" };
      }
    }
  }
  return computeIntersectionOrPathSnap(rawPt, segs, snapFlags);
}

function computeIntersectionOrPathSnap(
  rawPt: { x: number; y: number },
  segs: ReadonlyArray<{ a: { x: number; y: number }; b: { x: number; y: number } }>,
  snapFlags: PdfMeasureSnapFlags
): { x: number; y: number; snappedBy?: "path" | "intersection" } {
  if (snapFlags.intersection) {
    for (let i = 0; i < segs.length; i += 1) {
      for (let j = i + 1; j < segs.length; j += 1) {
        const hit = computeSegmentIntersection(segs[i].a, segs[i].b, segs[j].a, segs[j].b);
        if (hit && Math.hypot(hit.x - rawPt.x, hit.y - rawPt.y) <= SNAP_THRESHOLD_PX) {
          return { x: Math.round(hit.x), y: Math.round(hit.y), snappedBy: "intersection" };
        }
      }
    }
  }
  if (snapFlags.path) {
    for (const seg of segs) {
      const proj = projectPointOntoSegment(rawPt, seg.a, seg.b);
      if (Math.hypot(proj.x - rawPt.x, proj.y - rawPt.y) <= SNAP_THRESHOLD_PX) {
        return { x: Math.round(proj.x), y: Math.round(proj.y), snappedBy: "path" };
      }
    }
  }
  return { x: Math.round(rawPt.x), y: Math.round(rawPt.y) };
}

export function recordPdfMeasurePointOnPage(
  pageModel: PdfPageModel,
  rawPt: { x: number; y: number }
): { x: number; y: number; distanceMm: number; perimeterMm: number; areaMm2: number } {
  if (pdfMeasureState.mode === "none") {
    pdfMeasureState.mode = "distance";
  }
  const snapped = computeSnappedPdfMeasurePoint(rawPt, pageModel.strokes, pdfMeasureState.snap);
  pdfMeasureState.activePoints.push({ x: snapped.x, y: snapped.y });
  recomputeStoredMeasureMetrics();
  if (pdfMeasureState.activePoints.length >= 2) {
    upsertMeasureOverlayStroke(pageModel);
  }
  syncPdfMeasurePanelDom();
  return {
    x: snapped.x,
    y: snapped.y,
    distanceMm: pdfMeasureState.lastDistanceMm,
    perimeterMm: pdfMeasureState.lastPerimeterMm,
    areaMm2: pdfMeasureState.lastAreaMm2
  };
}

function upsertMeasureOverlayStroke(pageModel: PdfPageModel): void {
  const variantMap: Record<Exclude<PdfMeasureMode, "none">, PdfAnnotSubVariant> = {
    distance: "measure_distance",
    perimeter: "measure_perimeter",
    area: "measure_area"
  };
  const curMode = pdfMeasureState.mode === "none" ? "distance" : pdfMeasureState.mode;
  const subVariant = variantMap[curMode];
  const summaryText = curMode === "area"
    ? `${pdfMeasureState.lastAreaMm2} mm²`
    : curMode === "perimeter"
      ? `${pdfMeasureState.lastPerimeterMm} mm`
      : `${pdfMeasureState.lastDistanceMm} mm`;
  const existing = (pageModel.strokes as PdfRichStrokeRecord[]).find((st) => st.subVariant === subVariant);
  if (existing) {
    existing.points = pdfMeasureState.activePoints.map((pt) => ({ ...pt }));
    existing.labelText = summaryText;
    return;
  }
  const created: PdfRichStrokeRecord = {
    tool: "graffiti",
    subVariant,
    points: pdfMeasureState.activePoints.map((pt) => ({ ...pt })),
    labelText: summaryText,
    colorHex: "#0284c7",
    lineWidth: 2
  };
  pageModel.strokes.push(created);
}

export function syncPdfMeasurePanelDom(): HTMLElement | null {
  if (typeof document === "undefined") return null;
  const existing = document.getElementById(PDF_MEASURE_PANEL_ID);
  if (!pdfMeasureState.panelVisible) {
    existing?.remove();
    return null;
  }
  const panel = existing ?? document.createElement("aside");
  panel.id = PDF_MEASURE_PANEL_ID;
  panel.className = "wo-pdf-measure-panel";
  panel.style.cssText =
    "position:fixed;right:24px;bottom:36px;z-index:10030;width:268px;background:var(--ribbon-bg);border:1px solid var(--ribbon-border);border-radius:10px;padding:12px 14px;box-shadow:0 12px 28px rgba(15,23,42,0.18);font-size:12px;color:var(--text-primary);";
  panel.dataset.measureMode = pdfMeasureState.mode;
  panel.dataset.measureScale = String(pdfMeasureState.scalePtToMm);
  populateMeasurePanelContent(panel);
  if (!existing) document.body.appendChild(panel);
  return panel;
}

function populateMeasurePanelContent(panel: HTMLElement): void {
  const isEn = isEnglishLocale();
  const activeSnaps = Object.entries(pdfMeasureState.snap)
    .filter((pair) => Boolean(pair[1]))
    .map((pair) => pair[0])
    .join(", ") || (isEn ? "Off" : "无");
  const titleText = isEn ? "PDF Geometry Measurement" : "PDF 几何测量面板";
  const modeText = isEn ? `Mode: ${pdfMeasureState.mode}` : `模式：${pdfMeasureState.mode}`;
  const scaleText = isEn ? `Scale: 1pt = ${pdfMeasureState.scalePtToMm}mm` : `比例尺：1pt = ${pdfMeasureState.scalePtToMm}mm`;
  const distText = isEn ? `Distance: ${pdfMeasureState.lastDistanceMm} mm` : `距离：${pdfMeasureState.lastDistanceMm} mm`;
  const periText = isEn ? `Perimeter: ${pdfMeasureState.lastPerimeterMm} mm` : `周长：${pdfMeasureState.lastPerimeterMm} mm`;
  const areaText = isEn ? `Area: ${pdfMeasureState.lastAreaMm2} mm²` : `面积：${pdfMeasureState.lastAreaMm2} mm²`;
  const snapText = isEn ? `Snap: ${activeSnaps}` : `磁吸：${activeSnaps}`;
  panel.innerHTML = [
    `<div style="font-weight:700;margin-bottom:6px;color:#0284c7;">📐 ${titleText}</div>`,
    `<div>${modeText} · ${scaleText}</div>`,
    `<div style="margin-top:4px;">${distText}</div>`,
    `<div>${periText}</div>`,
    `<div>${areaText}</div>`,
    `<div style="margin-top:4px;color:#64748b;font-size:11px;">${snapText}</div>`
  ].join("");
}

export function applyPdfMeasureCommand(
  normCmd: string,
  payloadValue: string | undefined,
  notifyContextTabs: (tabs: string[]) => void
): boolean {
  const isEn = isEnglishLocale();
  if (normCmd === "measure_distance" || normCmd === "measure_perimeter" || normCmd === "measure_area") {
    const nextMode: PdfMeasureMode = normCmd === "measure_area"
      ? "area"
      : normCmd === "measure_perimeter"
        ? "perimeter"
        : "distance";
    if (pdfMeasureState.mode !== nextMode) pdfMeasureState.activePoints = [];
    pdfMeasureState.mode = nextMode;
    pdfMeasureState.panelVisible = true;
    recomputeStoredMeasureMetrics();
    syncPdfMeasurePanelDom();
    notifyContextTabs(["CT_MeasureTool"]);
    showCommandExecutionToast(
      isEn ? `Activated PDF ${nextMode} measurement tool` : `已启用 PDF 几何测量工具（${nextMode}）`
    );
    return true;
  }
  return applyPdfMeasureScalePanelOrSnapCmd(normCmd, payloadValue);
}

function applyPdfMeasureScalePanelOrSnapCmd(normCmd: string, payloadValue?: string): boolean {
  const isEn = isEnglishLocale();
  if (normCmd === "measure_scale") {
    const parsedNum = Number.parseFloat((payloadValue ?? "").replace(/[^0-9.]/g, ""));
    if (Number.isFinite(parsedNum) && parsedNum > 0) {
      pdfMeasureState.scalePtToMm = parsedNum;
    } else {
      const idx = SCALE_CYCLE_STEPS.indexOf(pdfMeasureState.scalePtToMm);
      pdfMeasureState.scalePtToMm = SCALE_CYCLE_STEPS[(idx + 1) % SCALE_CYCLE_STEPS.length];
    }
    recomputeStoredMeasureMetrics();
    syncPdfMeasurePanelDom();
    showCommandExecutionToast(
      isEn ? `Measurement scale set to 1pt = ${pdfMeasureState.scalePtToMm}mm` : `测量比例尺已设为 1pt = ${pdfMeasureState.scalePtToMm}mm`
    );
    return true;
  }
  if (normCmd === "measure_resultpanel") {
    pdfMeasureState.panelVisible = !pdfMeasureState.panelVisible;
    syncPdfMeasurePanelDom();
    showCommandExecutionToast(
      pdfMeasureState.panelVisible
        ? (isEn ? "Measurement result panel shown" : "已显示测量结果浮动面板")
        : (isEn ? "Measurement result panel hidden" : "已隐藏测量结果浮动面板")
    );
    return true;
  }
  return applyPdfMeasureAdsorptionToggle(normCmd, isEn);
}

function applyPdfMeasureAdsorptionToggle(normCmd: string, isEn: boolean): boolean {
  const keyMap: Record<string, keyof PdfMeasureSnapFlags> = {
    adsorptionendpoint: "endpoint",
    adsorptionpath: "path",
    adsorptionmidpoint: "midpoint",
    adsorptionintersection: "intersection"
  };
  const snapKey = keyMap[normCmd];
  if (!snapKey) return false;
  pdfMeasureState.snap[snapKey] = !pdfMeasureState.snap[snapKey];
  syncPdfMeasurePanelDom();
  const stateLabel = pdfMeasureState.snap[snapKey] ? (isEn ? "ON" : "已开启") : (isEn ? "OFF" : "已关闭");
  showCommandExecutionToast(
    isEn ? `Measurement snap (${snapKey}): ${stateLabel}` : `测量几何磁吸（${snapKey}）：${stateLabel}`
  );
  return true;
}

export function isPdfSlideshowOverlayOpen(): boolean {
  return slideshowOpenFlag;
}

export function closePdfSlideshowOverlay(): void {
  slideshowOpenFlag = false;
  if (typeof window !== "undefined" && activeSlideshowKeyHandler) {
    window.removeEventListener("keydown", activeSlideshowKeyHandler);
    activeSlideshowKeyHandler = null;
  }
  if (typeof document !== "undefined") {
    document.getElementById(PDF_SLIDESHOW_OVERLAY_ID)?.remove();
  }
}

export function openPdfSlideshowOverlay(
  pages: readonly PdfPageModel[],
  initialPageIdx: number,
  rotationDeg: number,
  watermarkText: string,
  onSelectPage: (nextIdx: number) => void
): boolean {
  closePdfSlideshowOverlay();
  slideshowOpenFlag = true;
  if (typeof document === "undefined" || pages.length === 0) return true;
  let slideCursor = Math.max(0, Math.min(pages.length - 1, initialPageIdx));
  const overlay = document.createElement("div");
  overlay.id = PDF_SLIDESHOW_OVERLAY_ID;
  overlay.style.cssText =
    "position:fixed;inset:0;z-index:10060;background:rgba(15,23,42,0.95);color:#f8fafc;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:24px;";
  const stageBox = document.createElement("div");
  stageBox.style.cssText = "max-width:860px;max-height:82vh;overflow:auto;background:#fff;color:#0f172a;border-radius:8px;padding:16px;";
  const bar = buildSlideshowControlBar(
    () => { slideCursor = Math.max(0, slideCursor - 1); syncSlideStage(); },
    () => { slideCursor = Math.min(pages.length - 1, slideCursor + 1); syncSlideStage(); },
    () => closePdfSlideshowOverlay()
  );
  const syncSlideStage = (): void => {
    const pg = pages[slideCursor] ?? pages[0];
    const imgUrl = renderPdfPageToImageDataUrl(pg, rotationDeg, watermarkText);
    const safeAlt = (pg.pageTitle || "").replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    stageBox.innerHTML = `<img src="${imgUrl}" alt="${safeAlt}" style="max-height:74vh;width:auto;display:block;margin:0 auto;"/>`;
    const indicator = bar.querySelector('[data-pdf-slide-indicator="1"]');
    if (indicator) indicator.textContent = `${slideCursor + 1} / ${pages.length}`;
    overlay.dataset.activeSlidePage = String(slideCursor + 1);
    onSelectPage(slideCursor);
  };
  overlay.append(stageBox, bar);
  document.body.appendChild(overlay);
  bindSlideshowKeyboardShortcuts(
    () => { slideCursor = Math.max(0, slideCursor - 1); syncSlideStage(); },
    () => { slideCursor = Math.min(pages.length - 1, slideCursor + 1); syncSlideStage(); }
  );
  syncSlideStage();
  return true;
}

function buildSlideshowControlBar(
  onPrev: () => void,
  onNext: () => void,
  onExit: () => void
): HTMLElement {
  const isEn = isEnglishLocale();
  const bar = document.createElement("div");
  bar.style.cssText = "display:flex;align-items:center;gap:12px;margin-top:14px;";
  const prevBtn = Object.assign(document.createElement("button"), {
    type: "button",
    className: "shell-action-pill",
    textContent: isEn ? "Prev" : "上一页"
  });
  prevBtn.dataset.pdfSlidePrev = "1";
  const indicator = document.createElement("span");
  indicator.dataset.pdfSlideIndicator = "1";
  indicator.style.cssText = "font-weight:600;min-width:64px;text-align:center;color:#f8fafc;";
  const nextBtn = Object.assign(document.createElement("button"), {
    type: "button",
    className: "shell-action-pill",
    textContent: isEn ? "Next" : "下一页"
  });
  nextBtn.dataset.pdfSlideNext = "1";
  const exitBtn = Object.assign(document.createElement("button"), {
    type: "button",
    className: "shell-action-pill",
    textContent: isEn ? "Exit (Esc)" : "退出演示 (Esc)"
  });
  exitBtn.dataset.pdfSlideExit = "1";
  prevBtn.addEventListener("click", onPrev);
  nextBtn.addEventListener("click", onNext);
  exitBtn.addEventListener("click", onExit);
  bar.append(prevBtn, indicator, nextBtn, exitBtn);
  return bar;
}

function bindSlideshowKeyboardShortcuts(onPrev: () => void, onNext: () => void): void {
  if (typeof window === "undefined") return;
  activeSlideshowKeyHandler = (ev: KeyboardEvent): void => {
    if (ev.key === "Escape") {
      ev.preventDefault();
      closePdfSlideshowOverlay();
    } else if (ev.key === "ArrowLeft" || ev.key === "PageUp") {
      ev.preventDefault();
      onPrev();
    } else if (ev.key === "ArrowRight" || ev.key === "PageDown" || ev.key === " ") {
      ev.preventDefault();
      onNext();
    }
  };
  window.addEventListener("keydown", activeSlideshowKeyHandler);
}

function formatCompactPageSlices(pageItem: PdfPageModel, pageIdx: number, glyphHexSink: Set<string>): string[] {
  const maxWidth = PDF_A4_WIDTH_PT - 96;
  const wrappedEntries: Array<{ text: string; pt: number }> = [];
  for (const titleLn of wrapPdfTextLinesByWidthPt(pageItem.pageTitle || `P.${pageIdx + 1}`, 14, maxWidth)) {
    wrappedEntries.push({ text: titleLn, pt: 14 });
  }
  for (const para of pageItem.plainParagraphs) {
    for (const paraLn of wrapPdfTextLinesByWidthPt(para, 11, maxWidth)) {
      if (paraLn) wrappedEntries.push({ text: paraLn, pt: 11 });
    }
  }
  const pageStreams: string[] = [];
  let ops: string[] = ["0.12 0.14 0.16 rg BT"];
  let yCoord = 780;
  for (const entry of wrappedEntries) {
    if (yCoord < 48 && ops.length > 1) {
      ops.push("ET");
      pageStreams.push(ops.join(" "));
      ops = ["0.12 0.14 0.16 rg BT"];
      yCoord = 780;
    }
    const isAscii = /^[\x20-\x7E]+$/.test(entry.text);
    const safeAscii = entry.text.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
    const fontCmd = isAscii ? `/F1 ${entry.pt} Tf` : `/F2 ${entry.pt} Tf`;
    const glyphOp = isAscii ? `(${safeAscii}) Tj` : `${encodePdfUtf16BeHex(entry.text, glyphHexSink)} Tj`;
    ops.push(`${fontCmd} 1 0 0 1 48 ${yCoord} Tm ${glyphOp}`);
    yCoord -= entry.pt === 14 ? 22 : 18;
  }
  ops.push("ET");
  pageStreams.push(ops.join(" "));
  return pageStreams;
}

function formatCompactAnnotStreamForPage(strokes: readonly PdfStrokeRecord[], glyphHexSink: Set<string>): string {
  const scaleX = PDF_A4_WIDTH_PT / PDF_CANVAS_WIDTH_PX;
  const scaleY = PDF_A4_HEIGHT_PT / PDF_CANVAS_HEIGHT_PX;
  const parts: string[] = [];
  for (const st of strokes) {
    if (st.points.length === 0) continue;
    const x0 = Math.round(st.points[0].x * scaleX);
    const y0 = Math.round(PDF_A4_HEIGHT_PT - st.points[0].y * scaleY);
    const pLast = st.points[st.points.length - 1];
    const x1 = Math.round(pLast.x * scaleX);
    const y1 = Math.round(PDF_A4_HEIGHT_PT - pLast.y * scaleY);
    if (st.tool === "rect") {
      parts.push(`0.85 0.19 0.15 RG 2 w ${x0} ${Math.min(y0, y1)} ${x1 - x0} ${Math.abs(y1 - y0)} re S`);
    } else if (st.tool === "graffiti") {
      const polyOps = st.points
        .map((pt, idx) => `${Math.round(pt.x * scaleX)} ${Math.round(PDF_A4_HEIGHT_PT - pt.y * scaleY)} ${idx === 0 ? "m" : "l"}`)
        .join(" ");
      parts.push(`0.15 0.39 0.92 RG 2 w ${polyOps} S`);
    } else if (st.tool === "highlight" || st.tool === "underline" || st.tool === "strikeout") {
      parts.push(`0.95 0.8 0.15 RG 2 w ${x0} ${y0} m ${x1} ${y0} l S`);
    } else {
      const rawTxt = st.freeText ?? st.labelText ?? st.tool;
      const lines = wrapPdfTextLinesByWidthPt(rawTxt, 11, Math.max(48, PDF_A4_WIDTH_PT - x0 - 24));
      lines.forEach((ln, idx) => {
        parts.push(`BT /F2 11 Tf 1 0 0 1 ${x0} ${y0 - idx * 14} Tm ${encodePdfUtf16BeHex(ln, glyphHexSink)} Tj ET`);
      });
    }
  }
  return parts.join(" ");
}

function buildCompactPdfCoreFontObjects(glyphHexSet: ReadonlySet<string>, encoder: TextEncoder): { objects: string[]; firstPageId: number } {
  const hasCMap = glyphHexSet.size > 0;
  const objects: string[] = [
    "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj",
    "",
    "3 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj",
    hasCMap
      ? "4 0 obj<</Type/Font/Subtype/Type0/BaseFont/STSong-Light/Encoding/UniGB-UTF16-H/DescendantFonts[5 0 R]/ToUnicode 6 0 R>>endobj"
      : "4 0 obj<</Type/Font/Subtype/Type0/BaseFont/STSong-Light/Encoding/UniGB-UTF16-H/DescendantFonts[5 0 R]>>endobj",
    "5 0 obj<</Type/Font/Subtype/CIDFontType0/BaseFont/STSong-Light/CIDSystemInfo<</Registry(Adobe)/Ordering(GB1)/Supplement 4>>>>endobj"
  ];
  if (!hasCMap) return { objects, firstPageId: 6 };
  const cmapText = buildPdfCodePointToUnicodeCMap(glyphHexSet);
  objects.push(`6 0 obj<</Length ${encoder.encode(cmapText).length}>>stream\n${cmapText}\nendstream endobj`);
  return { objects, firstPageId: 7 };
}

export function serializeCompressedPdf14Bytes(
  pages: readonly PdfPageModel[],
  rotationDeg: number,
  watermarkText = ""
): { compactBytes: Uint8Array; originalBytes: Uint8Array; savedBytes: number } {
  const originalBytes = serializePagesSubsetToPdf14Bytes(pages, rotationDeg, watermarkText, false);
  const encoder = new TextEncoder();
  const normRot = ((rotationDeg % 360) + 360) % 360;
  const glyphHexSet = new Set<string>();
  const bodyStreams: string[] = [];
  pages.forEach((pg, idx) => {
    const slices = formatCompactPageSlices(pg, idx, glyphHexSet);
    const annotOps = formatCompactAnnotStreamForPage(pg.strokes, glyphHexSet);
    slices.forEach((sliceOps, sliceIdx) => {
      bodyStreams.push([sliceOps, sliceIdx === 0 ? annotOps : ""].filter(Boolean).join(" "));
    });
  });
  const { objects, firstPageId } = buildCompactPdfCoreFontObjects(glyphHexSet, encoder);
  let nextId = firstPageId;
  const kids: string[] = [];
  for (const body of bodyStreams) {
    const pId = nextId++;
    const cId = nextId++;
    kids.push(`${pId} 0 R`);
    const len = encoder.encode(body).length;
    objects.push(
      `${pId} 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Rotate ${normRot}/Contents ${cId} 0 R/Resources<</Font<</F1 3 0 R/F2 4 0 R>>>>>>endobj`,
      `${cId} 0 obj<</Length ${len}>>stream\n${body}\nendstream endobj`
    );
  }
  objects[1] = `2 0 obj<</Type/Pages/Kids[${kids.join(" ")}]/Count ${kids.length}>>endobj`;
  const compactBytes = buildCompactPdf14Binary(objects, encoder);
  return { compactBytes, originalBytes, savedBytes: Math.max(0, originalBytes.byteLength - compactBytes.byteLength) };
}

function buildCompactPdf14Binary(objects: readonly string[], encoder: TextEncoder): Uint8Array {
  const chunks: string[] = ["%PDF-1.4\n"];
  let offsetCursor = encoder.encode(chunks[0]).length;
  const offsets: number[] = [];
  for (const objLine of objects) {
    offsets.push(offsetCursor);
    const fullLine = `${objLine}\n`;
    chunks.push(fullLine);
    offsetCursor += encoder.encode(fullLine).length;
  }
  const xrefPos = offsetCursor;
  const xrefRows = offsets.map((off) => `${String(off).padStart(10, "0")} 00000 n \n`).join("");
  const footer = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${xrefRows}trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return encoder.encode(`${chunks.join("")}${footer}`);
}

export function executePdfCompressAndDownload(
  pages: readonly PdfPageModel[],
  rotationDeg: number,
  watermarkText: string
): { originalSize: number; compressedSize: number } {
  const { compactBytes, originalBytes } = serializeCompressedPdf14Bytes(pages, rotationDeg, watermarkText);
  triggerBrowserBytesDownload(compactBytes, "application/pdf", "compressed-document.pdf");
  const isEn = isEnglishLocale();
  const ratioPct = originalBytes.byteLength > 0
    ? Math.max(1, Math.round((1 - compactBytes.byteLength / originalBytes.byteLength) * 100))
    : 0;
  showCommandExecutionToast(
    isEn
      ? `Compressed PDF exported: ${originalBytes.byteLength}B -> ${compactBytes.byteLength}B (-${ratioPct}%)`
      : `已导出压缩精简版 PDF：${originalBytes.byteLength}B -> ${compactBytes.byteLength}B（精简 ${ratioPct}%）`
  );
  return { originalSize: originalBytes.byteLength, compressedSize: compactBytes.byteLength };
}

function applyCanvasStrokeTransformAndAlpha(ctx: CanvasRenderingContext2D, item: PdfRichStrokeRecord): void {
  if (typeof item.opacity === "number") {
    ctx.globalAlpha = Math.max(0.08, Math.min(1, item.opacity));
  }
  if (typeof ctx.setLineDash === "function") {
    const dashPattern = item.borderStyle === "dashed" ? [8, 5] : item.borderStyle === "dotted" ? [2, 4] : [];
    ctx.setLineDash(dashPattern);
  }
  const hasRot = Boolean(item.rotationDeg && item.rotationDeg % 360 !== 0);
  const hasFlip = Boolean(item.flipX || item.flipY);
  if ((!hasRot && !hasFlip) || item.points.length === 0) return;
  const p0 = item.points[0];
  const pLast = item.points[item.points.length - 1];
  const centerX = (p0.x + pLast.x) / 2;
  const centerY = (p0.y + pLast.y) / 2;
  ctx.translate(centerX, centerY);
  if (hasRot) ctx.rotate(((item.rotationDeg ?? 0) * Math.PI) / 180);
  if (hasFlip && typeof ctx.scale === "function") ctx.scale(item.flipX ? -1 : 1, item.flipY ? -1 : 1);
  ctx.translate(-centerX, -centerY);
}

export function drawRichPdfStrokeIfExtended(ctx: CanvasRenderingContext2D, rawItem: PdfStrokeRecord): boolean {
  const item = rawItem as PdfRichStrokeRecord;
  applyCanvasStrokeTransformAndAlpha(ctx, item);
  if (!item.subVariant || item.subVariant === "none") {
    return drawStyledStandardStrokeIfCustomized(ctx, item);
  }
  const p0 = item.points[0];
  const pLast = item.points[item.points.length - 1];
  if (item.subVariant === "highlighter_pen" || item.subVariant === "watercolor_pen") {
    ctx.strokeStyle = item.colorHex || (item.subVariant === "highlighter_pen" ? "rgba(250, 204, 21, 0.55)" : "rgba(56, 189, 248, 0.55)");
    ctx.lineWidth = item.lineWidth ?? (item.subVariant === "highlighter_pen" ? 16 : 10);
    ctx.lineCap = "round";
    ctx.beginPath();
    item.points.forEach((pt, idx) => (idx === 0 ? ctx.moveTo(pt.x, pt.y) : ctx.lineTo(pt.x, pt.y)));
    ctx.stroke();
    return true;
  }
  return drawSpecializedRichBoxVariant(ctx, item, p0, pLast);
}

function drawStyledStandardStrokeIfCustomized(ctx: CanvasRenderingContext2D, item: PdfRichStrokeRecord): boolean {
  const hasCustomStyle = Boolean(item.lineWidth || item.fillColorHex || item.borderColorHex || item.fontFamily);
  if (!hasCustomStyle) return false;
  const p0 = item.points[0];
  const pLast = item.points[item.points.length - 1];
  if (item.tool === "rect") {
    if (item.fillColorHex && item.fillColorHex !== "transparent") {
      ctx.fillStyle = item.fillColorHex;
      ctx.fillRect(p0.x, p0.y, pLast.x - p0.x, pLast.y - p0.y);
    }
    ctx.strokeStyle = item.borderColorHex || item.colorHex || "#d93026";
    ctx.lineWidth = item.lineWidth ?? 2.5;
    ctx.strokeRect(p0.x, p0.y, pLast.x - p0.x, pLast.y - p0.y);
    return true;
  }
  if (item.tool === "graffiti") {
    ctx.strokeStyle = item.colorHex || item.borderColorHex || "#ef4444";
    ctx.lineWidth = item.lineWidth ?? 2.5;
    ctx.beginPath();
    item.points.forEach((pt, idx) => (idx === 0 ? ctx.moveTo(pt.x, pt.y) : ctx.lineTo(pt.x, pt.y)));
    ctx.stroke();
    return true;
  }
  return false;
}

function drawSpecializedRichBoxVariant(
  ctx: CanvasRenderingContext2D,
  item: PdfRichStrokeRecord,
  p0: { x: number; y: number },
  pLast: { x: number; y: number }
): boolean {
  const inset = item.clipInsetPx ?? 0;
  const boxW = Math.max(48, Math.abs(pLast.x - p0.x) || 168) - inset * 2;
  const boxH = Math.max(28, Math.abs(pLast.y - p0.y) || 42) - inset * 2;
  const leftX = Math.min(p0.x, pLast.x) + inset;
  const topY = Math.min(p0.y, pLast.y) + inset;
  ctx.fillStyle = item.fillColorHex || "#eff6ff";
  ctx.strokeStyle = item.borderColorHex || item.colorHex || "#2563eb";
  ctx.lineWidth = item.lineWidth ?? 1.8;
  ctx.fillRect(leftX, topY, boxW, boxH);
  ctx.strokeRect(leftX, topY, boxW, boxH);
  const label = item.freeText ?? item.labelText ?? item.subVariant ?? "";
  const pxFont = Math.round((item.fontSizePt ?? 12) * 1.3);
  ctx.fillStyle = item.colorHex || "#1e293b";
  ctx.font = `${pxFont}px ${item.fontFamily || "sans-serif"}`;
  ctx.textAlign = "left";
  ctx.fillText(label, leftX + 8, topY + Math.min(boxH - 6, 20));
  return true;
}
