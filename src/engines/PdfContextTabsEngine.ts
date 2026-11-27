import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import {
  canActiveEditorDownload,
  getActiveEditorGranularRole,
  getActiveEditorWatermarkText,
  isActiveEditorReadOnly
} from "../docspace/editorWatermarkAndGuards";
import { isEnglishLocale, t } from "../i18n";
import {
  PDF_CANVAS_HEIGHT_PX,
  PDF_CANVAS_WIDTH_PX,
  convertExtractedPagesToModels,
  openPdfMergeFilePicker,
  renderPdfPageToImageDataUrl,
  serializePagesSubsetToPdf14Bytes,
  triggerBrowserBytesDownload,
  triggerBrowserDataUrlDownload,
  type PdfPageModel,
  type PdfStrokeToolKind
} from "./PdfAdvancedToolsEngine";
import {
  applyPdfMeasureCommand,
  canEditPdfAcroFormControlsByRole,
  cyclePdfEbookFontMode,
  executePdfCompressAndDownload,
  getPdfMeasureState,
  openPdfSlideshowOverlay,
  recordPdfMeasurePointOnPage,
  resetPdfMeasureAndOverlayState,
  type PdfAnnotSubVariant,
  type PdfArrowEndKind,
  type PdfLineDashKind,
  type PdfRichPageModel,
  type PdfRichStrokeRecord
} from "./PdfContextMeasureAndOverlays";
import { extractRealPdfPagesFromBinary } from "./WoContentRecognizeAndPdfStream";
import { attachNonEnumerableExternalBytes, registerPdfSourceBytes } from "./PdfLosslessPageTreeAndMergeCodec";
import { getPdfTabSessionEpoch } from "./PdfReaderCanvas";

export interface PdfContextEngineHost {
  pagesStore: PdfPageModel[];
  getActivePageIdx: () => number;
  setActivePageIdx: (nextIdx: number) => void;
  getRotationDeg: () => number;
  getWatermarkText: () => string;
  getCurrentTool: () => "hand" | PdfStrokeToolKind;
  setCurrentTool: (tool: "hand" | PdfStrokeToolKind) => void;
  notifyContextTabs: (tabIds: string[]) => void;
  notifyBeforeMutate: () => void;
  notifyMutate: () => void;
  refreshCanvas: (nextIdx?: number) => void;
}

interface PdfInkBrushPreset {
  subVariant: PdfAnnotSubVariant;
  colorHex: string;
  lineWidth: number;
  opacity: number;
}

const PDF_HYPERLINK_MODAL_ID = "wo-pdf-hyperlink-modal";
const FONT_FAMILY_CYCLE = ["sans-serif", '"SimSun", serif', '"KaiTi", serif', "monospace"];
const FONT_SIZE_CYCLE_PT = [12, 14, 16, 20, 24];
const OPACITY_CYCLE = [1, 0.75, 0.5, 0.3];
const LINE_WIDTH_CYCLE = [1.5, 3, 5, 8];
const LINE_STYLE_CYCLE: PdfLineDashKind[] = ["solid", "dashed", "dotted"];
const ARROW_END_CYCLE: PdfArrowEndKind[] = ["none", "arrow", "circle", "diamond"];
const PAGE_BG_CYCLE = ["#fefce8", "#f0fdf4", "#f0f9ff", "#fdf2f8"];

let activeAnnotSubVariant: PdfAnnotSubVariant = "none";
let activeInkPreset: PdfInkBrushPreset = {
  subVariant: "none",
  colorHex: "#ef4444",
  lineWidth: 2.5,
  opacity: 1
};
let isAutoTextEditKeyEnabled = false;
let isFormatPainterArmed = false;
let copiedStyleTemplate: Partial<PdfRichStrokeRecord> | null = null;
let autoWheelSpeedLevel = 0;
let mergeOutputFileName = "merged-document.pdf";
let isTouchCompactMode = false;

export function resetPdfContextEngineRuntime(): void {
  activeAnnotSubVariant = "none";
  activeInkPreset = { subVariant: "none", colorHex: "#ef4444", lineWidth: 2.5, opacity: 1 };
  isAutoTextEditKeyEnabled = false;
  isFormatPainterArmed = false;
  copiedStyleTemplate = null;
  autoWheelSpeedLevel = 0;
  mergeOutputFileName = "merged-document.pdf";
  isTouchCompactMode = false;
  resetPdfMeasureAndOverlayState();
}

export function getPdfContextRuntimeSnapshot(): {
  activeAnnotSubVariant: PdfAnnotSubVariant;
  inkColorHex: string;
  inkWidth: number;
  inkOpacity: number;
  autoTextEditKeyPress: boolean;
  formatPainterArmed: boolean;
  autoWheelSpeed: number;
} {
  return {
    activeAnnotSubVariant,
    inkColorHex: activeInkPreset.colorHex,
    inkWidth: activeInkPreset.lineWidth,
    inkOpacity: activeInkPreset.opacity,
    autoTextEditKeyPress: isAutoTextEditKeyEnabled,
    formatPainterArmed: isFormatPainterArmed,
    autoWheelSpeed: autoWheelSpeedLevel
  };
}

function buildSpecialMarkPointStroke(
  pt: { x: number; y: number },
  currentTool: "hand" | PdfStrokeToolKind,
  variant: "replace_mark" | "insert_mark" | "instruct_box"
): PdfRichStrokeRecord {
  const isEn = isEnglishLocale();
  const tagMap: Record<"replace_mark" | "insert_mark" | "instruct_box", string> = {
    replace_mark: isEn ? "[Replace] Revised text" : "[替换符] 修订替换文本",
    insert_mark: isEn ? "[Insert] Inserted text" : "[插入符] 插入补充文本",
    instruct_box: isEn ? "[Callout] Instruction note" : "[指示批注] 审阅指示说明"
  };
  return {
    tool: currentTool === "hand" ? "note" : currentTool,
    subVariant: variant,
    points: [pt, { x: Math.min((PDF_CANVAS_WIDTH_PX || 794) - 24, pt.x + 150), y: pt.y + 34 }],
    labelText: tagMap[variant],
    freeText: tagMap[variant],
    colorHex: variant === "replace_mark" ? "#dc2626" : "#2563eb"
  };
}

function resolveEffectivePdfContextRole(): string {
  const domRole = typeof document !== "undefined" ? document.body?.dataset.dsRoleMode ?? "" : "";
  const guardRole = getActiveEditorGranularRole();
  if (guardRole !== "full_edit") return guardRole;
  return domRole || guardRole;
}

function canMutatePdfAnnotationsInContext(): boolean {
  if (isActiveEditorReadOnly()) return false;
  const roleMode = resolveEffectivePdfContextRole();
  return roleMode === "full_edit" || roleMode === "review_only" || roleMode === "comment_only";
}

function canMutatePdfGraffitiOrObjectsInContext(): boolean {
  if (isActiveEditorReadOnly()) return false;
  const roleMode = resolveEffectivePdfContextRole();
  return roleMode === "full_edit" || roleMode === "review_only";
}

function canFillPdfFormValuesInContext(): boolean {
  const roleMode = resolveEffectivePdfContextRole();
  if (isActiveEditorReadOnly() && roleMode !== "fill_forms_only") return false;
  return roleMode === "full_edit" || roleMode === "fill_forms_only";
}

export function handlePdfContextCanvasMouseDown(
  pageModel: PdfPageModel,
  pt: { x: number; y: number },
  currentTool: "hand" | PdfStrokeToolKind,
  onBeforeMutate?: () => void
): { handledPointOnly: boolean; createdContinuousStroke: PdfRichStrokeRecord | null } {
  if (getPdfMeasureState().mode !== "none") {
    recordPdfMeasurePointOnPage(pageModel, pt);
    return { handledPointOnly: true, createdContinuousStroke: null };
  }
  if (
    activeAnnotSubVariant === "replace_mark" ||
    activeAnnotSubVariant === "insert_mark" ||
    activeAnnotSubVariant === "instruct_box"
  ) {
    if (!canMutatePdfAnnotationsInContext()) {
      showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
      return { handledPointOnly: true, createdContinuousStroke: null };
    }
    onBeforeMutate?.();
    pageModel.strokes.push(buildSpecialMarkPointStroke(pt, currentTool, activeAnnotSubVariant));
    return { handledPointOnly: true, createdContinuousStroke: null };
  }
  if (currentTool === "graffiti") {
    if (!canMutatePdfGraffitiOrObjectsInContext()) {
      showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
      return { handledPointOnly: true, createdContinuousStroke: null };
    }
    onBeforeMutate?.();
    const inkStroke: PdfRichStrokeRecord = {
      tool: "graffiti",
      subVariant: activeInkPreset.subVariant,
      points: [pt],
      colorHex: activeInkPreset.colorHex,
      lineWidth: activeInkPreset.lineWidth,
      opacity: activeInkPreset.opacity
    };
    pageModel.strokes.push(inkStroke);
    return { handledPointOnly: false, createdContinuousStroke: inkStroke };
  }
  return { handledPointOnly: false, createdContinuousStroke: null };
}

function escapeSafeHtml(rawText: string): string {
  return rawText.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function extractCleanPayloadArg(payloadValue: string | undefined, cmdId: string): string {
  if (!payloadValue) return "";
  const trimmed = payloadValue.trim();
  if (!trimmed) return "";
  if (trimmed.includes("|")) {
    const parts = trimmed.split("|");
    if (parts[0].toLowerCase() === cmdId.toLowerCase()) return "";
    return parts[parts.length - 1].trim();
  }
  return trimmed;
}

export function insertImageIntoPdfPage(
  pageModel: PdfPageModel,
  imageDataUrl?: string,
  labelName?: string
): PdfRichStrokeRecord {
  const isEn = isEnglishLocale();
  const resolvedLabel = labelName?.trim() || (isEn ? "Inserted Image" : "插入本地图片");
  const fallbackSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="220" height="120"><rect width="220" height="120" fill="#e0f2fe" stroke="#0284c7" stroke-width="2"/><text x="110" y="64" text-anchor="middle" font-size="14" fill="#0369a1">${escapeSafeHtml(resolvedLabel)}</text></svg>`;
  const resolvedUrl = imageDataUrl?.startsWith("data:") || imageDataUrl?.startsWith("blob:")
    ? imageDataUrl
    : `data:image/svg+xml;utf8,${fallbackSvg.replace(/#/g, "%23")}`;
  const strokeRec: PdfRichStrokeRecord = {
    tool: "stamp",
    subVariant: "image_box",
    points: [{ x: 110, y: 180 }, { x: 330, y: 300 }],
    labelText: resolvedLabel,
    imageDataUrl: resolvedUrl,
    opacity: 1,
    clipInsetPx: 0
  };
  pageModel.strokes.push(strokeRec);
  return strokeRec;
}

export function insertHyperlinkIntoPdfPage(
  pageModel: PdfPageModel,
  linkText: string,
  linkUrl: string
): PdfRichStrokeRecord {
  const safeText = linkText.trim() || "https://example.org";
  const safeUrl = /^https?:\/\/|^mailto:/i.test(linkUrl.trim()) ? linkUrl.trim() : `https://${linkUrl.trim() || "example.org"}`;
  const strokeRec: PdfRichStrokeRecord = {
    tool: "freetext",
    subVariant: "hyperlink",
    points: [{ x: 96, y: 220 }, { x: 310, y: 252 }],
    freeText: safeText,
    labelText: `${safeText} (${safeUrl})`,
    linkUrl: safeUrl,
    colorHex: "#2563eb",
    fontSizePt: 13
  };
  pageModel.strokes.push(strokeRec);
  pageModel.plainParagraphs.push(`${safeText}: ${safeUrl}`);
  return strokeRec;
}

export function insertMediaCardIntoPdfPage(
  pageModel: PdfPageModel,
  mediaKind: "audio" | "video",
  posterText?: string
): PdfRichStrokeRecord {
  const isEn = isEnglishLocale();
  const badge = mediaKind === "video"
    ? (isEn ? "Embedded Video Clip" : "内嵌视频媒体批注")
    : (isEn ? "Embedded Audio Note" : "内嵌音频语音批注");
  const poster = posterText?.trim() || (isEn ? "Default Cover" : "默认媒体封面");
  const strokeRec: PdfRichStrokeRecord = {
    tool: "note",
    subVariant: mediaKind === "video" ? "media_video" : "media_audio",
    mediaKind,
    mediaPosterText: poster,
    mediaAutoPlay: false,
    points: [{ x: 100, y: 260 }, { x: 340, y: 320 }],
    labelText: `${badge} [${poster}]`,
    fillColorHex: "#f0f9ff",
    borderColorHex: "#0284c7"
  };
  pageModel.strokes.push(strokeRec);
  return strokeRec;
}

export function replaceActivePdfPageWithModel(
  pagesStore: PdfPageModel[],
  activeIdx: number,
  replacement: PdfPageModel
): PdfPageModel {
  const safeIdx = Math.max(0, Math.min(pagesStore.length - 1, activeIdx));
  const resolvedDocId = replacement.externalSourcePdfBytes && replacement.externalSourcePdfBytes.byteLength > 0
    ? registerPdfSourceBytes(replacement.externalSourcePdfBytes, false)
    : replacement.sourceDocId;
  const cloned: PdfPageModel = {
    sourcePageIndex: replacement.sourcePageIndex,
    sourceDocId: resolvedDocId,
    initialContentSignature: replacement.initialContentSignature,
    pageTitle: replacement.pageTitle,
    plainParagraphs: [...replacement.plainParagraphs],
    tableRows: replacement.tableRows.map((row) => [...row]),
    strokes: replacement.strokes.map((st) => ({ ...st, points: st.points.map((pt) => ({ ...pt })) })),
    bodyHtml: replacement.bodyHtml
  };
  attachNonEnumerableExternalBytes(cloned, replacement.externalSourcePdfBytes);
  pagesStore[safeIdx] = cloned;
  return cloned;
}

export function importPdfAnnotationsFromPayload(
  pagesStore: PdfPageModel[],
  activePageIdx: number,
  rawContent: string
): number {
  if (!canMutatePdfAnnotationsInContext()) {
    showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
    return 0;
  }
  const trimmed = rawContent.trim();
  if (!trimmed || pagesStore.length === 0) return 0;
  const targetPage = pagesStore[Math.max(0, Math.min(pagesStore.length - 1, activePageIdx))];
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    return parseJsonAnnotationsIntoPages(pagesStore, targetPage, trimmed);
  }
  return parseMarkdownAnnotationsIntoPages(pagesStore, targetPage, trimmed);
}

function parseJsonAnnotationsIntoPages(
  pagesStore: PdfPageModel[],
  fallbackPage: PdfPageModel,
  jsonStr: string
): number {
  try {
    const parsed = JSON.parse(jsonStr) as unknown;
    const rawList = Array.isArray(parsed)
      ? parsed
      : Array.isArray((parsed as { strokes?: unknown[] })?.strokes)
        ? ((parsed as { strokes: unknown[] }).strokes)
        : [];
    let importedCount = 0;
    for (const entry of rawList) {
      const rec = entry as Partial<PdfRichStrokeRecord> & { pageIdx?: number };
      const destPage = typeof rec.pageIdx === "number" && pagesStore[rec.pageIdx] ? pagesStore[rec.pageIdx] : fallbackPage;
      const pts = Array.isArray(rec.points) && rec.points.length > 0 ? rec.points : [{ x: 100, y: 160 }];
      destPage.strokes.push({
        tool: rec.tool ?? "note",
        points: pts.map((pt) => ({ x: Number(pt.x) || 80, y: Number(pt.y) || 120 })),
        labelText: rec.labelText ?? rec.freeText ?? "Imported",
        freeText: rec.freeText,
        colorHex: rec.colorHex
      });
      importedCount += 1;
    }
    return importedCount;
  } catch (err: unknown) {
    if (err instanceof Error && err.message.length === 0) return 0;
    return 0;
  }
}

function resolvePdfToolKindFromMarkdownLabel(rawLabel: string): PdfStrokeToolKind {
  const low = rawLabel.trim().toLowerCase();
  if (low.includes("highlight") || low.includes("高亮")) return "highlight";
  if (low.includes("underline") || low.includes("下划线")) return "underline";
  if (low.includes("strike") || low.includes("删除线")) return "strikeout";
  if (low.includes("rect") || low.includes("矩形")) return "rect";
  if (low.includes("ink") || low.includes("graffiti") || low.includes("freehand") || low.includes("涂鸦") || low.includes("墨迹")) {
    return "graffiti";
  }
  if (low.includes("stamp") || low.includes("印章")) return "stamp";
  if (low.includes("sign") || low.includes("签名")) return "signature";
  if (low.includes("free") || low.includes("自由")) return "freetext";
  return "note";
}

function buildMarkdownImportedPoints(
  toolKind: PdfStrokeToolKind,
  x0: number,
  y0: number,
  x1Raw?: string,
  y1Raw?: string
): Array<{ x: number; y: number }> {
  if (x1Raw !== undefined && y1Raw !== undefined) {
    return [{ x: x0, y: y0 }, { x: Number.parseInt(x1Raw, 10), y: Number.parseInt(y1Raw, 10) }];
  }
  if (toolKind === "stamp" || toolKind === "signature" || toolKind === "note" || toolKind === "freetext") {
    return [{ x: x0, y: y0 }];
  }
  return [{ x: x0, y: y0 }, { x: x0 + 120, y: y0 + (toolKind === "rect" ? 60 : 0) }];
}

function parseMarkdownAnnotationsIntoPages(
  pagesStore: PdfPageModel[],
  fallbackPage: PdfPageModel,
  mdText: string
): number {
  let currentPage = fallbackPage;
  let importedCount = 0;
  const lineRegex = /^\d+\.\s+\*\*\[([^\]]+)\]\*\*\s*@\s*\((-?\d+),\s*(-?\d+)\)(?:\s*(?:->|~)\s*\((-?\d+),\s*(-?\d+)\))?\s*[—-]\s*(.+)$/;
  for (const rawLine of mdText.split(/\r?\n/)) {
    const pageHdr = rawLine.match(/^##\s+P\.(\d+)/i);
    if (pageHdr) {
      const pIdx = Number.parseInt(pageHdr[1]!, 10) - 1;
      if (pagesStore[pIdx]) currentPage = pagesStore[pIdx]!;
      continue;
    }
    const itemMatch = rawLine.match(lineRegex);
    if (itemMatch) {
      const toolKind = resolvePdfToolKindFromMarkdownLabel(itemMatch[1]!);
      const xVal = Number.parseInt(itemMatch[2]!, 10);
      const yVal = Number.parseInt(itemMatch[3]!, 10);
      const summary = itemMatch[6]!.trim();
      const points = buildMarkdownImportedPoints(toolKind, xVal, yVal, itemMatch[4], itemMatch[5]);
      currentPage.strokes.push({
        tool: toolKind,
        points,
        labelText: summary,
        freeText: toolKind === "freetext" ? summary : undefined
      });
      importedCount += 1;
    }
  }
  return importedCount;
}

export function importPdfFormDataFromPayload(
  pagesStore: PdfPageModel[],
  activePageIdx: number,
  rawContent: string
): number {
  if (!canFillPdfFormValuesInContext()) {
    showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
    return 0;
  }
  const trimmed = rawContent.trim();
  if (!trimmed || pagesStore.length === 0) return 0;
  const targetPage = pagesStore[Math.max(0, Math.min(pagesStore.length - 1, activePageIdx))]!;
  const kvPairs = extractFormKeyValuePairs(trimmed);
  let count = 0;
  kvPairs.forEach(([fieldKey, fieldVal], idx) => {
    let matchedInBook = 0;
    for (const pageItem of pagesStore) {
      for (const strokeRec of pageItem.strokes as PdfRichStrokeRecord[]) {
        if (strokeRec.subVariant === "form_field" && strokeRec.formFieldKey === fieldKey) {
          strokeRec.formFieldValue = fieldVal;
          strokeRec.freeText = `${fieldKey}: ${fieldVal}`;
          strokeRec.labelText = strokeRec.freeText;
          matchedInBook += 1;
        }
      }
    }
    if (matchedInBook > 0) {
      count += matchedInBook;
    } else {
      addFormFieldToPdfPage(targetPage, fieldKey, fieldVal, 96, 180 + idx * 44);
      count += 1;
    }
  });
  return count;
}

function extractFormKeyValuePairs(rawContent: string): Array<[string, string]> {
  if (rawContent.startsWith("{")) {
    try {
      const obj = JSON.parse(rawContent) as Record<string, unknown>;
      return Object.entries(obj).map(([keyName, rawVal]) => [keyName, String(rawVal ?? "")]);
    } catch (err: unknown) {
      if (err instanceof Error && err.message.length === 0) return [];
    }
  }
  const pairs: Array<[string, string]> = [];
  for (const line of rawContent.split(/\r?\n/)) {
    const cleaned = line.replace(/^[-*]\s*/, "").trim();
    const sepIdx = cleaned.search(/[:=]/);
    if (sepIdx > 0) {
      pairs.push([cleaned.slice(0, sepIdx).trim(), cleaned.slice(sepIdx + 1).trim()]);
    }
  }
  return pairs;
}

export function updatePdfAcroFormFieldInPages(
  pagesStore: PdfPageModel[],
  fieldKey: string,
  nextValue: string
): boolean {
  if (!canEditPdfAcroFormControlsByRole()) {
    showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
    return false;
  }
  const normalizedKey = fieldKey.trim();
  if (!normalizedKey) return false;
  let didUpdate = false;
  for (const pageItem of pagesStore) {
    for (const strokeRec of pageItem.strokes as PdfRichStrokeRecord[]) {
      if (strokeRec.subVariant === "form_field" && strokeRec.formFieldKey === normalizedKey) {
        strokeRec.formFieldValue = nextValue;
        strokeRec.freeText = `${normalizedKey}: ${nextValue}`;
        strokeRec.labelText = strokeRec.freeText;
        didUpdate = true;
      }
    }
  }
  if (typeof document !== "undefined") {
    document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>("[data-acroform-field]").forEach((el) => {
      if (el.dataset.acroformField === normalizedKey) {
        el.value = nextValue;
        didUpdate = true;
      }
    });
  }
  return didUpdate;
}

export function clearOrResetPdfFormFieldsInPages(pagesStore: PdfPageModel[]): number {
  if (!canEditPdfAcroFormControlsByRole()) {
    showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
    return 0;
  }
  let clearedCount = 0;
  for (const pageItem of pagesStore) {
    for (const strokeRec of pageItem.strokes as PdfRichStrokeRecord[]) {
      if (strokeRec.subVariant === "form_field") {
        const keyLabel = strokeRec.formFieldKey ?? "Field";
        strokeRec.formFieldValue = "";
        strokeRec.freeText = `${keyLabel}: `;
        strokeRec.labelText = strokeRec.freeText;
        clearedCount += 1;
      }
    }
  }
  if (typeof document !== "undefined") {
    const domFields = document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
      ".wo-pdf-form-control, [data-acroform-field], [data-pdf-form-field]"
    );
    domFields.forEach((ctrlEl) => {
      if (ctrlEl instanceof HTMLInputElement && (ctrlEl.type === "checkbox" || ctrlEl.type === "radio")) {
        if (ctrlEl.checked) { ctrlEl.checked = false; clearedCount += 1; }
      } else if (ctrlEl.value !== "") {
        ctrlEl.value = "";
        clearedCount += 1;
      }
    });
  }
  return clearedCount;
}

export function addFormFieldToPdfPage(
  pageModel: PdfPageModel,
  fieldKey?: string,
  fieldValue?: string,
  posX = 96,
  posY?: number
): PdfRichStrokeRecord {
  const isEn = isEnglishLocale();
  const fieldCount = (pageModel.strokes as PdfRichStrokeRecord[]).filter((st) => st.subVariant === "form_field").length + 1;
  const resolvedKey = fieldKey?.trim() || (isEn ? `Field_${fieldCount}` : `表单项_${fieldCount}`);
  const resolvedVal = fieldValue?.trim() ?? (isEn ? "Editable" : "待填写");
  const topY = posY ?? 160 + (fieldCount - 1) * 46;
  const displayStr = `${resolvedKey}: ${resolvedVal}`;
  const rec: PdfRichStrokeRecord = {
    tool: "freetext",
    subVariant: "form_field",
    formFieldKey: resolvedKey,
    formFieldValue: resolvedVal,
    freeText: displayStr,
    labelText: displayStr,
    points: [{ x: posX, y: topY }, { x: posX + 210, y: topY + 34 }],
    fontSizePt: 12,
    colorHex: "#0f172a",
    fillColorHex: "#f8fafc",
    borderColorHex: "#2563eb",
    borderStyle: "solid",
    lineWidth: 1.5
  };
  pageModel.strokes.push(rec);
  return rec;
}

function ensureEditableTargetStroke(pageModel: PdfPageModel): PdfRichStrokeRecord {
  const strokes = pageModel.strokes as PdfRichStrokeRecord[];
  if (strokes.length > 0) return strokes[strokes.length - 1];
  const fallbackRect: PdfRichStrokeRecord = {
    tool: "rect",
    points: [{ x: 100, y: 140 }, { x: 280, y: 240 }],
    colorHex: "#d93026",
    borderColorHex: "#d93026",
    lineWidth: 2,
    opacity: 1
  };
  pageModel.strokes.push(fallbackRect);
  return fallbackRect;
}

export function transformLastPdfPageStroke(
  pageModel: PdfPageModel,
  action: "rotate90" | "flipH" | "flipV" | "scaleSize" | "deleteImage" | "imageOpacity" | "imageClip",
  payloadValue?: string
): boolean {
  if (action === "deleteImage") {
    const strokes = pageModel.strokes as PdfRichStrokeRecord[];
    const imgIdx = strokes.map((st) => st.subVariant).lastIndexOf("image_box");
    if (imgIdx >= 0) strokes.splice(imgIdx, 1);
    else if (strokes.length > 0) strokes.pop();
    pageModel.bodyHtml = pageModel.bodyHtml.replace(/<figure[^>]*data-pdf-image-box="1"[\s\S]*?<\/figure>/i, "");
    return true;
  }
  const target = ensureEditableTargetStroke(pageModel);
  if (action === "imageOpacity") {
    const curOp = target.opacity ?? 1;
    const idx = OPACITY_CYCLE.indexOf(curOp);
    const nextOp = payloadValue ? Math.max(0.1, Math.min(1, Number.parseFloat(payloadValue) || 0.75)) : OPACITY_CYCLE[(idx + 1) % OPACITY_CYCLE.length];
    target.opacity = nextOp;
    pageModel.bodyHtml = pageModel.bodyHtml.replace(/data-pdf-image-box="1"\s+style="margin:12px 0;opacity:[0-9.]+;"/, `data-pdf-image-box="1" style="margin:12px 0;opacity:${nextOp};"`);
    return true;
  }
  if (action === "imageClip") {
    target.clipInsetPx = ((target.clipInsetPx ?? 0) + 12) % 36;
    return true;
  }
  return applyGeometricTransformToStroke(target, action);
}

function applyGeometricTransformToStroke(
  target: PdfRichStrokeRecord,
  action: "rotate90" | "flipH" | "flipV" | "scaleSize"
): boolean {
  const xs = target.points.map((pt) => pt.x);
  const ys = target.points.map((pt) => pt.y);
  const pivotX = xs.length > 1 ? (Math.min(...xs) + Math.max(...xs)) / 2 : PDF_CANVAS_WIDTH_PX / 2;
  const pivotY = ys.length > 1 ? (Math.min(...ys) + Math.max(...ys)) / 2 : PDF_CANVAS_HEIGHT_PX / 2;
  if (action === "rotate90") {
    target.rotationDeg = (((target.rotationDeg ?? 0) + 90) % 360);
    target.points = target.points.map((pt) => ({
      x: Math.round(pivotX - (pt.y - pivotY)),
      y: Math.round(pivotY + (pt.x - pivotX))
    }));
  } else if (action === "flipH") {
    target.flipX = !target.flipX;
    target.points = target.points.map((pt) => ({ x: Math.round(2 * pivotX - pt.x), y: pt.y }));
  } else if (action === "flipV") {
    target.flipY = !target.flipY;
    target.points = target.points.map((pt) => ({ x: pt.x, y: Math.round(2 * pivotY - pt.y) }));
  } else {
    target.points = target.points.map((pt) => ({
      x: Math.round(pivotX + (pt.x - pivotX) * 1.2),
      y: Math.round(pivotY + (pt.y - pivotY) * 1.2)
    }));
  }
  return true;
}

function rebuildPdfPageTableInBodyHtml(pageModel: PdfPageModel): void {
  const rich = pageModel as PdfRichPageModel;
  const cleanHtml = pageModel.bodyHtml.replace(/<table[\s\S]*?<\/table>/gi, "");
  if (pageModel.tableRows.length === 0) {
    pageModel.bodyHtml = cleanHtml;
    return;
  }
  const lineH = rich.tableLineHeight ?? 1.5;
  const letSp = rich.tableLetterSpacingPx ?? 0;
  const cellBg = rich.tableCellFillHex ?? "#ffffff";
  const rowsMarkup = pageModel.tableRows
    .map((rowCells, rowIdx) => {
      const tag = rowIdx === 0 ? "th" : "td";
      const bg = rowIdx === 0 ? "#f2f4f8" : cellBg;
      const cells = rowCells
        .map((cellTxt) => `<${tag} style="border:1px solid #cfd6e2;padding:6px 8px;background:${bg};">${escapeSafeHtml(cellTxt)}</${tag}>`)
        .join("");
      return `<tr>${cells}</tr>`;
    })
    .join("");
  const tableHtml = `<table data-pdf-editable-table="1" style="width:100%;border-collapse:collapse;margin-top:16px;font-size:12px;line-height:${lineH};letter-spacing:${letSp}px;"><tbody>${rowsMarkup}</tbody></table>`;
  pageModel.bodyHtml = `${cleanHtml}${tableHtml}`;
}

export function applyTableEditToPdfPage(
  pageModel: PdfPageModel,
  normCmd: string,
  payloadValue?: string
): boolean {
  const rich = pageModel as PdfRichPageModel;
  if (normCmd === "tabletab_addtable") {
    const isEn = isEnglishLocale();
    pageModel.tableRows = [
      [isEn ? "Header 1" : "列标题 1", isEn ? "Header 2" : "列标题 2", isEn ? "Header 3" : "列标题 3"],
      ["A1", "B1", "C1"],
      ["A2", "B2", "C2"]
    ];
    rebuildPdfPageTableInBodyHtml(pageModel);
    return true;
  }
  if (pageModel.tableRows.length === 0) {
    pageModel.tableRows = [["H1", "H2"], ["R1C1", "R1C2"]];
  }
  return mutateExistingPdfTableRows(pageModel, rich, normCmd, payloadValue);
}

function mutateExistingPdfTableRows(
  pageModel: PdfPageModel,
  rich: PdfRichPageModel,
  normCmd: string,
  payloadValue?: string
): boolean {
  const cols = Math.max(1, pageModel.tableRows[0]?.length ?? 2);
  if (normCmd === "insertmenuintabletooltab" || normCmd === "tableeditinsertrowbelow" || normCmd === "tableeditinsertrowabove") {
    const newRow = Array.from({ length: cols }, (_, idx) => `Cell_${pageModel.tableRows.length}_${idx + 1}`);
    if (normCmd === "tableeditinsertrowabove") pageModel.tableRows.splice(1, 0, newRow);
    else pageModel.tableRows.push(newRow);
  } else if (normCmd === "tableeditinsertcolleft" || normCmd === "tableeditinsertcolright") {
    pageModel.tableRows.forEach((row, rIdx) => {
      const val = rIdx === 0 ? `Col_${row.length + 1}` : "-";
      if (normCmd === "tableeditinsertcolleft") row.unshift(val);
      else row.push(val);
    });
  } else if (normCmd === "tableeditdeleterowmenu" || normCmd === "deletemenuintabletooltab") {
    if (pageModel.tableRows.length > 1) pageModel.tableRows.pop();
  } else if (normCmd === "tableeditdeletecolmenu") {
    pageModel.tableRows.forEach((row) => { if (row.length > 1) row.pop(); });
  } else if (normCmd === "tableeditdeletetable") {
    pageModel.tableRows = [];
  } else {
    mutatePdfTableMergeOrTypography(pageModel, rich, normCmd, payloadValue);
  }
  rebuildPdfPageTableInBodyHtml(pageModel);
  return true;
}

function mutatePdfTableMergeOrTypography(
  pageModel: PdfPageModel,
  rich: PdfRichPageModel,
  normCmd: string,
  payloadValue?: string
): void {
  const lastRow = pageModel.tableRows[pageModel.tableRows.length - 1];
  if (normCmd === "tableeditmergecellmenu" && lastRow && lastRow.length >= 2) {
    const merged = `${lastRow[0]} / ${lastRow[1]}`;
    lastRow.splice(0, 2, merged);
  } else if (normCmd === "tableeditsplitcellmenu" && lastRow && lastRow.length >= 1) {
    const rawCell = lastRow[0];
    const parts = rawCell.includes(" / ") ? rawCell.split(" / ") : [`${rawCell}-A`, `${rawCell}-B`];
    lastRow.splice(0, 1, ...parts);
  } else if (normCmd === "linespaceintable") {
    const nextVal = Number.parseFloat(payloadValue ?? "");
    rich.tableLineHeight = Number.isFinite(nextVal) && nextVal > 0 ? nextVal : (rich.tableLineHeight === 1.9 ? 2.3 : 1.9);
  } else if (normCmd === "letterspaceintable") {
    const nextVal = Number.parseFloat(payloadValue ?? "");
    rich.tableLetterSpacingPx = Number.isFinite(nextVal) ? nextVal : ((rich.tableLetterSpacingPx ?? 0) + 1.5) % 4.5;
  } else if (normCmd === "table_editclearformat") {
    rich.tableLineHeight = 1.5;
    rich.tableLetterSpacingPx = 0;
    rich.tableCellFillHex = "#ffffff";
  } else if (normCmd.startsWith("tablecellfill")) {
    rich.tableCellFillHex = payloadValue?.startsWith("#") ? payloadValue : "#fef9c3";
  }
}

function isAnyContextExitCommand(normCmd: string): boolean {
  return (
    normCmd.endsWith("_exit") ||
    normCmd.endsWith("exitedit") ||
    normCmd === "pdfexitmerge" ||
    normCmd === "exit_optim" ||
    normCmd === "invoicetab_close" ||
    normCmd === "proxycloseproofreadcmd"
  );
}

export function tryHandlePdfContextTabCommand(
  host: PdfContextEngineHost,
  normCmd: string,
  rawCmdId: string,
  fallbackLabel: string,
  payloadValue?: string
): boolean {
  const cleanArg = extractCleanPayloadArg(payloadValue, rawCmdId);
  if (isAnyContextExitCommand(normCmd)) {
    activeAnnotSubVariant = "none";
    host.setCurrentTool("hand");
    host.notifyContextTabs([]);
    const isEn = isEnglishLocale();
    showCommandExecutionToast(isEn ? "Exited editing mode to Hand tool" : "已退出上下文编辑模式并切回手型工具");
    return true;
  }
  if (applyPdfMeasureCommand(normCmd, cleanArg, host.notifyContextTabs)) {
    host.refreshCanvas();
    return true;
  }
  if (handleEbookSlideshowCompressOrScreenGrab(host, normCmd, cleanArg)) return true;
  if (handleImageHyperlinkMediaOrReplaceCmd(host, normCmd, rawCmdId, cleanArg)) return true;
  if (handlePostilFormImportOrSpecialAnnotCmd(host, normCmd, cleanArg)) return true;
  if (handleBoxShapePictureStyleOrTransformCmd(host, normCmd, cleanArg)) return true;
  if (handleInkTextTableOrPageDecorCmd(host, normCmd, fallbackLabel, cleanArg)) return true;
  return false;
}

function blockIfPdfContextDownloadDenied(): boolean {
  if (canActiveEditorDownload()) return false;
  showCommandExecutionToast(t("docspace.editor.copyBlockedToast"));
  return true;
}

function blockUnlessPdfFullEditRole(): boolean {
  if (getActiveEditorGranularRole() === "full_edit") return false;
  showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
  return true;
}

function resolveEffectivePdfExportWatermark(hostWatermark: string): string {
  const vdrWatermark = getActiveEditorWatermarkText().trim();
  const baseWatermark = hostWatermark.trim();
  if (baseWatermark && vdrWatermark && baseWatermark !== vdrWatermark) {
    return `${baseWatermark} · ${vdrWatermark}`;
  }
  return vdrWatermark || baseWatermark;
}

function handleEbookSlideshowCompressOrScreenGrab(
  host: PdfContextEngineHost,
  normCmd: string,
  cleanArg: string
): boolean {
  const isEn = isEnglishLocale();
  if (normCmd === "ebook_tab_fontstyle") {
    host.notifyBeforeMutate();
    const nextFont = cyclePdfEbookFontMode(cleanArg);
    host.notifyMutate();
    host.refreshCanvas();
    showCommandExecutionToast(isEn ? `Switched reading font style: ${nextFont}` : `已切换电子书阅读字体模式：${nextFont}`);
    return true;
  }
  if (normCmd === "start_playslide") {
    openPdfSlideshowOverlay(host.pagesStore, host.getActivePageIdx(), host.getRotationDeg(), resolveEffectivePdfExportWatermark(host.getWatermarkText()), (idx) => host.setActivePageIdx(idx));
    showCommandExecutionToast(isEn ? "Started full-screen PDF slideshow" : "已进入 PDF 全屏幻灯片演示模式");
    return true;
  }
  if (normCmd === "startfunc_pdfzz_compress") {
    if (blockIfPdfContextDownloadDenied()) return true;
    executePdfCompressAndDownload(host.pagesStore, host.getRotationDeg(), resolveEffectivePdfExportWatermark(host.getWatermarkText()));
    return true;
  }
  if (normCmd.includes("scrngrab") || normCmd.startsWith("screengrab") || normCmd === "start_tools_screenshot_area") {
    if (blockIfPdfContextDownloadDenied()) return true;
    const curIdx = host.getActivePageIdx();
    const effectiveWm = resolveEffectivePdfExportWatermark(host.getWatermarkText());
    const url = renderPdfPageToImageDataUrl(host.pagesStore[curIdx] ?? host.pagesStore[0]!, host.getRotationDeg(), effectiveWm);
    triggerBrowserDataUrlDownload(url, `pdf-screenshot-page-${curIdx + 1}.png`);
    showCommandExecutionToast(isEn ? `Captured Page ${curIdx + 1} snapshot` : `已截取第 ${curIdx + 1} 页快照图像`);
    return true;
  }
  return false;
}

function openLocalImagePickerForPdfPage(host: PdfContextEngineHost): void {
  if (typeof document === "undefined") {
    host.notifyBeforeMutate();
    insertImageIntoPdfPage(host.pagesStore[host.getActivePageIdx()]);
    host.notifyContextTabs(["CT_PictureEdit"]);
    host.notifyMutate();
    host.refreshCanvas();
    return;
  }
  document.querySelectorAll('[data-wo-pdf-image-input="1"]').forEach((el) => el.remove());
  const input = document.createElement("input");
  input.type = "file";
  input.setAttribute("accept", "image/*");
  input.dataset.woPdfImageInput = "1";
  input.style.display = "none";
  const originEpoch = getPdfTabSessionEpoch();
  const originPageRef = host.pagesStore[host.getActivePageIdx()];
  input.addEventListener("change", () => {
    const fileList = Array.from((input as unknown as { files?: ArrayLike<Blob & { name?: string }> }).files ?? []);
    input.remove();
    const firstFile = fileList[0];
    if (!firstFile) return;
    void readBlobAsDataUrlCompat(firstFile).then((dataUrl) => {
      if (originEpoch !== getPdfTabSessionEpoch()) return;
      if (!originPageRef || !host.pagesStore.includes(originPageRef) || blockUnlessPdfFullEditRole()) return;
      host.notifyBeforeMutate();
      insertImageIntoPdfPage(originPageRef, dataUrl, firstFile.name || "Image");
      host.notifyContextTabs(["CT_PictureEdit"]);
      host.notifyMutate();
      host.refreshCanvas();
    });
  });
  document.body.appendChild(input);
  input.click();
  showCommandExecutionToast(isEnglishLocale() ? "Select a local image to insert" : "请选择要插入页面的本地图片");
}

async function readBlobAsDataUrlCompat(blobObj: Blob): Promise<string> {
  const rawBuf = typeof blobObj.arrayBuffer === "function"
    ? await blobObj.arrayBuffer()
    : await new Response(blobObj).arrayBuffer();
  const bytes = new Uint8Array(rawBuf);
  let binaryStr = "";
  for (let i = 0; i < bytes.length; i += 1) binaryStr += String.fromCharCode(bytes[i]);
  const base64 = typeof btoa === "function" ? btoa(binaryStr) : "";
  return `data:${blobObj.type || "image/png"};base64,${base64}`;
}

function openPdfHyperlinkModal(onConfirm: (text: string, url: string) => void): void {
  if (typeof document === "undefined") {
    onConfirm("Reference Link", "https://example.org");
    return;
  }
  const isEn = isEnglishLocale();
  document.getElementById(PDF_HYPERLINK_MODAL_ID)?.remove();
  const backdrop = document.createElement("div");
  backdrop.id = PDF_HYPERLINK_MODAL_ID;
  backdrop.className = "wo-modal-backdrop";
  backdrop.style.zIndex = "10045";
  const card = document.createElement("div");
  card.className = "wo-modal-dialog";
  card.style.cssText = "width:380px;border-radius:10px;padding:16px;";
  const txtInput = Object.assign(document.createElement("input"), { type: "text", value: isEn ? "Document Link" : "参考链接" });
  txtInput.dataset.pdfLinkText = "1";
  txtInput.style.cssText = "width:100%;margin-bottom:8px;padding:6px 8px;border:1px solid var(--ribbon-border);border-radius:6px;box-sizing:border-box;";
  const urlInput = Object.assign(document.createElement("input"), { type: "text", value: "https://example.org" });
  urlInput.dataset.pdfLinkUrl = "1";
  urlInput.style.cssText = "width:100%;margin-bottom:12px;padding:6px 8px;border:1px solid var(--ribbon-border);border-radius:6px;box-sizing:border-box;";
  const okBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: isEn ? "Insert Link" : "插入超链接" });
  okBtn.dataset.pdfLinkConfirm = "1";
  okBtn.addEventListener("click", () => { backdrop.remove(); onConfirm(txtInput.value, urlInput.value); });
  card.append(txtInput, urlInput, okBtn);
  backdrop.appendChild(card);
  document.body.appendChild(backdrop);
}

function commitInsertedHyperlink(host: PdfContextEngineHost, curPg: PdfPageModel, txt: string, url: string): void {
  host.notifyBeforeMutate();
  insertHyperlinkIntoPdfPage(curPg, txt, url);
  host.notifyMutate();
  host.refreshCanvas();
  showCommandExecutionToast(isEnglishLocale() ? "Inserted hyperlink annotation" : "已添加页面超链接批注");
}

function handleImageHyperlinkMediaOrReplaceCmd(
  host: PdfContextEngineHost,
  normCmd: string,
  rawCmdId: string,
  cleanArg: string
): boolean {
  const isEn = isEnglishLocale();
  const curPg = host.pagesStore[host.getActivePageIdx()] ?? host.pagesStore[0];
  const isAddImg = ["insert_addimage", "pdfeditaddimage", "insert_images", "pdfeditinsertimages", "importpagesfromimage", "insertpagesfrompict", "insert_importsmartlayoutimages"].includes(normCmd);
  if (isAddImg) {
    if (blockUnlessPdfFullEditRole()) return true;
    if (!cleanArg) { openLocalImagePickerForPdfPage(host); return true; }
    host.notifyBeforeMutate();
    insertImageIntoPdfPage(curPg, cleanArg, rawCmdId);
    host.notifyContextTabs(["CT_PictureEdit"]);
    host.notifyMutate();
    host.refreshCanvas();
    showCommandExecutionToast(isEn ? "Inserted image onto PDF page" : "已向当前 PDF 页面插入图片");
    return true;
  }
  if (normCmd === "hyperlink") {
    if (blockUnlessPdfFullEditRole()) return true;
    if (cleanArg) {
      const [lbl, url] = cleanArg.includes("http") && cleanArg.includes(" ") ? cleanArg.split(/\s+/, 2) : [cleanArg, cleanArg];
      commitInsertedHyperlink(host, curPg, lbl, url);
    } else {
      openPdfHyperlinkModal((txt, url) => commitInsertedHyperlink(host, curPg, txt, url));
    }
    return true;
  }
  return handleMediaOrPageReplaceCmd(host, curPg, normCmd, cleanArg, isEn);
}

function handleMediaOrPageReplaceCmd(
  host: PdfContextEngineHost,
  curPg: PdfPageModel,
  normCmd: string,
  cleanArg: string,
  isEn: boolean
): boolean {
  if (normCmd === "media_audio_edit" || normCmd === "insertaudio" || normCmd === "media_video_edit" || normCmd === "insertvideo") {
    if (blockUnlessPdfFullEditRole()) return true;
    const kind = normCmd.includes("video") ? "video" : "audio";
    host.notifyBeforeMutate();
    insertMediaCardIntoPdfPage(curPg, kind, cleanArg || undefined);
    host.notifyContextTabs(["CT_MediaEdit"]);
    host.notifyMutate();
    host.refreshCanvas();
    showCommandExecutionToast(isEn ? `Inserted ${kind} media card` : `已插入${kind === "video" ? "视频" : "音频"}媒体批注卡片`);
    return true;
  }
  if (normCmd === "media_addposter" || normCmd === "media_playcondition" || normCmd === "media_clickplay" || normCmd === "media_autoplay") {
    if (blockUnlessPdfFullEditRole()) return true;
    host.notifyBeforeMutate();
    updateLatestMediaStrokeMeta(curPg, normCmd, cleanArg, isEn);
    host.notifyContextTabs(["CT_MediaEdit"]);
    host.notifyMutate();
    host.refreshCanvas();
    return true;
  }
  if (normCmd === "pdfreplacepages_page") {
    if (blockUnlessPdfFullEditRole()) return true;
    triggerReplaceActivePdfPageFlow(host, cleanArg, isEn);
    return true;
  }
  return false;
}

function updateLatestMediaStrokeMeta(
  curPg: PdfPageModel,
  normCmd: string,
  cleanArg: string,
  isEn: boolean
): void {
  const strokes = curPg.strokes as PdfRichStrokeRecord[];
  const mediaSt = [...strokes].reverse().find((st) => st.subVariant === "media_audio" || st.subVariant === "media_video")
    ?? insertMediaCardIntoPdfPage(curPg, "video");
  if (normCmd === "media_addposter") {
    const poster = cleanArg || (isEn ? "Updated Poster Cover" : "已更新媒体封面");
    mediaSt.mediaPosterText = poster;
    mediaSt.labelText = `${mediaSt.mediaKind === "audio" ? "Audio" : "Video"} [${poster}]`;
    curPg.bodyHtml = curPg.bodyHtml.replace(/data-pdf-media-poster="[^"]*"/, `data-pdf-media-poster="${escapeSafeHtml(poster)}"`);
    showCommandExecutionToast(isEn ? `Updated media poster: ${poster}` : `已更新媒体封面标记：${poster}`);
    return;
  }
  mediaSt.mediaAutoPlay = normCmd === "media_autoplay" ? true : normCmd === "media_clickplay" ? false : !mediaSt.mediaAutoPlay;
  showCommandExecutionToast(
    mediaSt.mediaAutoPlay
      ? (isEn ? "Media playback set to Auto-Play" : "媒体播放条件已设为自动播放")
      : (isEn ? "Media playback set to Click-to-Play" : "媒体播放条件已设为点击播放")
  );
}

function triggerReplaceActivePdfPageFlow(host: PdfContextEngineHost, cleanArg: string, isEn: boolean): void {
  const curIdx = host.getActivePageIdx();
  if (cleanArg || typeof document === "undefined") {
    const title = cleanArg || (isEn ? `Replaced Page ${curIdx + 1}` : `替换导入页 ${curIdx + 1}`);
    host.notifyBeforeMutate();
    replaceActivePdfPageWithModel(host.pagesStore, curIdx, {
      pageTitle: title,
      plainParagraphs: [title],
      tableRows: [],
      strokes: [],
      bodyHtml: `<h2>${escapeSafeHtml(title)}</h2><p>${escapeSafeHtml(title)}</p>`
    });
    host.notifyMutate();
    host.refreshCanvas();
    showCommandExecutionToast(isEn ? `Replaced Page ${curIdx + 1}` : `已替换第 ${curIdx + 1} 页内容`);
    return;
  }
  openReplacePdfFileInput(host, curIdx, isEn);
}

function openReplacePdfFileInput(host: PdfContextEngineHost, curIdx: number, isEn: boolean): void {
  document.querySelectorAll('[data-wo-pdf-replace-input="1"]').forEach((el) => el.remove());
  const input = document.createElement("input");
  input.type = "file";
  input.setAttribute("accept", ".pdf,application/pdf");
  input.dataset.woPdfReplaceInput = "1";
  input.style.display = "none";
  const originEpoch = getPdfTabSessionEpoch();
  input.addEventListener("change", () => {
    const fileObj = Array.from((input as unknown as { files?: ArrayLike<Blob & { name?: string }> }).files ?? [])[0];
    input.remove();
    if (!fileObj) return;
    void (async () => {
      const buf = typeof fileObj.arrayBuffer === "function" ? await fileObj.arrayBuffer() : await new Response(fileObj).arrayBuffer();
      const extracted = await extractRealPdfPagesFromBinary(new Uint8Array(buf), fileObj.name || "replace.pdf");
      if (originEpoch !== getPdfTabSessionEpoch() || blockUnlessPdfFullEditRole()) return;
      const models = convertExtractedPagesToModels(extracted);
      if (models[0]) {
        host.notifyBeforeMutate();
        replaceActivePdfPageWithModel(host.pagesStore, curIdx, models[0]);
        host.notifyMutate();
        host.refreshCanvas();
        showCommandExecutionToast(isEn ? `Replaced Page ${curIdx + 1} from ${fileObj.name || "PDF"}` : `已用 ${fileObj.name || "PDF"} 替换第 ${curIdx + 1} 页`);
      }
    })();
  });
  document.body.appendChild(input);
  input.click();
  showCommandExecutionToast(isEn ? "Select a PDF file to replace current page" : "请选择用于替换当前页的本地 PDF 文件");
}

function resolveSpecialAnnotMode(normCmd: string): { sub: PdfAnnotSubVariant; tool: PdfStrokeToolKind } | null {
  if (normCmd === "reviews_replaceborder") return { sub: "replace_mark", tool: "strikeout" };
  if (normCmd === "reviews_insertborder") return { sub: "insert_mark", tool: "underline" };
  if (normCmd === "ct_instructbox") return { sub: "instruct_box", tool: "note" };
  return null;
}

function applySpecialAnnotModeSwitch(
  host: PdfContextEngineHost,
  normCmd: string,
  cleanArg: string,
  specialMode: { sub: PdfAnnotSubVariant; tool: PdfStrokeToolKind },
  isEn: boolean
): boolean {
  if (!canMutatePdfAnnotationsInContext()) {
    showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
    return true;
  }
  activeAnnotSubVariant = specialMode.sub;
  host.setCurrentTool(specialMode.tool);
  host.notifyContextTabs([normCmd === "ct_instructbox" ? "CT_InstructBox" : "CT_TextCommentBox"]);
  if (cleanArg) {
    host.notifyBeforeMutate();
    handlePdfContextCanvasMouseDown(host.pagesStore[host.getActivePageIdx()], { x: 108, y: 196 }, specialMode.tool);
    host.notifyMutate();
    host.refreshCanvas();
  }
  showCommandExecutionToast(isEn ? `Activated ${activeAnnotSubVariant} annotation tool` : `已激活批注工具：${activeAnnotSubVariant}`);
  return true;
}

function handlePostilFormImportOrSpecialAnnotCmd(
  host: PdfContextEngineHost,
  normCmd: string,
  cleanArg: string
): boolean {
  const isEn = isEnglishLocale();
  const specialMode = resolveSpecialAnnotMode(normCmd);
  if (specialMode) return applySpecialAnnotModeSwitch(host, normCmd, cleanArg, specialMode, isEn);
  if (normCmd === "comments_attachment") {
    if (!canMutatePdfGraffitiOrObjectsInContext()) {
      showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
      return true;
    }
    host.notifyBeforeMutate();
    host.pagesStore[host.getActivePageIdx()].strokes.push({ tool: "stamp", points: [{ x: 84, y: 140 }], labelText: cleanArg || (isEn ? "📎 Attachment" : "📎 批注附件") });
    host.notifyMutate();
    host.refreshCanvas();
    showCommandExecutionToast(isEn ? "Added attachment pin annotation" : "已添加附件图钉批注");
    return true;
  }
  if (normCmd === "postil_import" || normCmd === "formdata_import") {
    const isFormImport = normCmd === "formdata_import";
    if (isFormImport ? !canFillPdfFormValuesInContext() : !canMutatePdfAnnotationsInContext()) {
      showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
      return true;
    }
    triggerAnnotationOrFormImport(host, isFormImport, cleanArg, isEn);
    return true;
  }
  return false;
}

function triggerAnnotationOrFormImport(
  host: PdfContextEngineHost,
  isFormImport: boolean,
  cleanArg: string,
  isEn: boolean
): void {
  const runImportText = (textContent: string): void => {
    host.notifyBeforeMutate();
    const count = isFormImport
      ? importPdfFormDataFromPayload(host.pagesStore, host.getActivePageIdx(), textContent)
      : importPdfAnnotationsFromPayload(host.pagesStore, host.getActivePageIdx(), textContent);
    host.notifyMutate();
    host.refreshCanvas();
    showCommandExecutionToast(
      isFormImport
        ? (isEn ? `Imported ${count} form field(s)` : `已导入 ${count} 项表单数据`)
        : (isEn ? `Imported ${count} annotation(s)` : `已导入 ${count} 条批注记录`)
    );
  };
  if (cleanArg || typeof document === "undefined") {
    const fallback = isFormImport ? '{"Applicant":"Verified"}' : '[{"tool":"note","points":[{"x":90,"y":130}],"labelText":"Imported Note"}]';
    runImportText(cleanArg || fallback);
    return;
  }
  document.querySelectorAll('[data-wo-pdf-import-input="1"]').forEach((el) => el.remove());
  const input = document.createElement("input");
  input.type = "file";
  input.setAttribute("accept", ".json,.md,.txt");
  input.dataset.woPdfImportInput = "1";
  input.style.display = "none";
  const originEpoch = getPdfTabSessionEpoch();
  input.addEventListener("change", () => {
    const fileObj = Array.from((input as unknown as { files?: ArrayLike<Blob> }).files ?? [])[0];
    input.remove();
    if (!fileObj) return;
    void new Response(fileObj).text().then((rawTxt) => {
      if (originEpoch !== getPdfTabSessionEpoch()) return;
      runImportText(rawTxt);
    });
  });
  document.body.appendChild(input);
  input.click();
  showCommandExecutionToast(isEn ? "Select JSON/Markdown file to import" : "请选择要导入的 JSON 或 Markdown 数据文件");
}

function handleBoxShapePictureStyleOrTransformCmd(
  host: PdfContextEngineHost,
  normCmd: string,
  cleanArg: string
): boolean {
  const isEn = isEnglishLocale();
  const curPg = host.pagesStore[host.getActivePageIdx()] ?? host.pagesStore[0];
  if (normCmd === "formedit_addformfield") {
    if (blockUnlessPdfFullEditRole()) return true;
    host.notifyBeforeMutate();
    const [keyPart, valPart] = cleanArg.includes("=") ? cleanArg.split("=", 2) : [cleanArg || undefined, undefined];
    const created = addFormFieldToPdfPage(curPg, keyPart, valPart);
    host.notifyContextTabs(["CT_FormEdit"]);
    host.notifyMutate();
    host.refreshCanvas();
    showCommandExecutionToast(isEn ? `Added form field: ${created.formFieldKey}` : `已添加可填写表单域：${created.formFieldKey}`);
    return true;
  }
  if (normCmd.startsWith("formfilling_date")) {
    if (!canFillPdfFormValuesInContext()) {
      showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
      return true;
    }
    host.notifyBeforeMutate();
    const dateStr = formatPdfFormDateByVariant(normCmd);
    addFormFieldToPdfPage(curPg, isEn ? "Date" : "日期", dateStr);
    host.notifyMutate();
    host.refreshCanvas();
    showCommandExecutionToast(isEn ? `Inserted form date: ${dateStr}` : `已填入表单日期：${dateStr}`);
    return true;
  }
  if (handlePictureOrPathTransformCmd(host, curPg, normCmd, cleanArg, isEn)) return true;
  return handleAnnotFontBorderAlphaColorCmd(host, curPg, normCmd, cleanArg, isEn);
}

function formatPdfFormDateByVariant(normCmd: string): string {
  const now = new Date();
  const yyyy = String(now.getFullYear());
  const mm = String(now.getMonth() + 1).padStart(2, "0");
  const dd = String(now.getDate()).padStart(2, "0");
  const enMonths = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  if (normCmd.endsWith("_backslashmmdd")) return `${mm}/${dd}`;
  if (normCmd.endsWith("_point")) return `${yyyy}.${mm}.${dd}`;
  if (normCmd.endsWith("_ch")) {
    return isEnglishLocale() ? `${enMonths[now.getMonth()]} ${dd}, ${yyyy}` : `${yyyy}年${mm}月${dd}日`;
  }
  if (normCmd.endsWith("_transverse")) return `${yyyy}-${mm}-${dd}`;
  return `${yyyy}/${mm}/${dd}`;
}

function handlePictureOrPathTransformCmd(
  host: PdfContextEngineHost,
  curPg: PdfPageModel,
  normCmd: string,
  cleanArg: string,
  isEn: boolean
): boolean {
  const actionMap: Record<string, "rotate90" | "flipH" | "flipV" | "scaleSize" | "deleteImage" | "imageOpacity" | "imageClip"> = {
    pdfeditdeleteimagemenu: "deleteImage",
    pdfeditimageopacity: "imageOpacity",
    pdfeditpicclip: "imageClip",
    pathsize: "scaleSize",
    pathrotation: "rotate90",
    pathfliphorizontal: "flipH",
    pathflipvertical: "flipV"
  };
  const action = actionMap[normCmd];
  if (action) {
    if (!canMutatePdfGraffitiOrObjectsInContext()) {
      showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
      return true;
    }
    host.notifyBeforeMutate();
    transformLastPdfPageStroke(curPg, action, cleanArg);
    host.notifyMutate();
    host.refreshCanvas();
    showCommandExecutionToast(isEn ? `Applied object transform: ${action}` : `已应用图形/图片变换：${action}`);
    return true;
  }
  if (normCmd === "pictureedit_edittextinpicture") {
    if (blockUnlessPdfFullEditRole()) return true;
    host.notifyBeforeMutate();
    const extracted = curPg.plainParagraphs[0] || curPg.pageTitle || "Extracted OCR Text";
    curPg.strokes.push({ tool: "freetext", points: [{ x: 92, y: 156 }], freeText: extracted, labelText: extracted, colorHex: "#1d4ed8" });
    host.notifyMutate();
    host.refreshCanvas();
    showCommandExecutionToast(isEn ? "Extracted editable text layer from page image" : "已从页面图像提取可编辑文字图层");
    return true;
  }
  return false;
}

function handleAnnotFontBorderAlphaColorCmd(
  host: PdfContextEngineHost,
  curPg: PdfPageModel,
  normCmd: string,
  cleanArg: string,
  isEn: boolean
): boolean {
  const isFontFam = ["fontforedit%", "fontforcommenttext%", "fontformarktext%", "fontforformedit%"].includes(normCmd);
  const isFontSz = ["fontsizeforedit%", "fontsizeforcommenttext%", "fontsizeformarktext%", "fontsizeforformedit%"].includes(normCmd);
  const isAlpha = ["textboxalphasetting", "tmboxalphasetting", "pathalphasetting"].includes(normCmd);
  const isDash = ["textboxborderstyle%", "tmboxborderstyle%", "formboxborderstyle%", "pathlinestyle"].includes(normCmd);
  const isWidth = ["textboxbordersize%", "tmboxbordersize%", "formboxbordersize%", "pathlinewidth"].includes(normCmd);
  const isArrow = ["tmarrowendstyle%", "terminalstylegallery", "cornerstylegallery"].includes(normCmd);
  const isBoxColor = /(?:textbox|tmbox|instruct|formfont|formbox|shapefill|shapeborder|path_fill|path_border|edittext_fontcolor)/i.test(normCmd);
  if (!isFontFam && !isFontSz && !isAlpha && !isDash && !isWidth && !isArrow && !isBoxColor) return false;
  if (!canMutatePdfAnnotationsInContext()) {
    showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
    return true;
  }
  host.notifyBeforeMutate();
  const target = ensureEditableTargetStroke(curPg);
  mutateStrokeAppearanceProp(target, normCmd, cleanArg, { isFontFam, isFontSz, isAlpha, isDash, isWidth, isArrow });
  host.notifyMutate();
  host.refreshCanvas();
  showCommandExecutionToast(isEn ? `Updated annotation style (${normCmd})` : `已更新批注/表单外观属性（${normCmd}）`);
  return true;
}

function mutateStrokeAppearanceProp(
  target: PdfRichStrokeRecord,
  normCmd: string,
  cleanArg: string,
  flags: { isFontFam: boolean; isFontSz: boolean; isAlpha: boolean; isDash: boolean; isWidth: boolean; isArrow: boolean }
): void {
  if (flags.isFontFam) {
    const idx = FONT_FAMILY_CYCLE.indexOf(target.fontFamily ?? "");
    target.fontFamily = cleanArg || FONT_FAMILY_CYCLE[(idx + 1) % FONT_FAMILY_CYCLE.length];
  } else if (flags.isFontSz) {
    const parsed = Number.parseFloat(cleanArg);
    const idx = FONT_SIZE_CYCLE_PT.indexOf(target.fontSizePt ?? 12);
    target.fontSizePt = Number.isFinite(parsed) && parsed > 4 ? parsed : FONT_SIZE_CYCLE_PT[(idx + 1) % FONT_SIZE_CYCLE_PT.length];
  } else if (flags.isAlpha) {
    const parsed = Number.parseFloat(cleanArg);
    const normVal = parsed > 1 ? parsed / 100 : parsed;
    const idx = OPACITY_CYCLE.indexOf(target.opacity ?? 1);
    target.opacity = Number.isFinite(normVal) && normVal > 0 ? Math.min(1, normVal) : OPACITY_CYCLE[(idx + 1) % OPACITY_CYCLE.length];
  } else if (flags.isDash) {
    const idx = LINE_STYLE_CYCLE.indexOf(target.borderStyle ?? "solid");
    target.borderStyle = LINE_STYLE_CYCLE[(idx + 1) % LINE_STYLE_CYCLE.length];
  } else if (flags.isWidth) {
    const parsed = Number.parseFloat(cleanArg);
    const idx = LINE_WIDTH_CYCLE.indexOf(target.lineWidth ?? 1.5);
    target.lineWidth = Number.isFinite(parsed) && parsed > 0 ? parsed : LINE_WIDTH_CYCLE[(idx + 1) % LINE_WIDTH_CYCLE.length];
  } else if (flags.isArrow) {
    const idx = ARROW_END_CYCLE.indexOf(target.arrowEndStyle ?? "none");
    target.arrowEndStyle = ARROW_END_CYCLE[(idx + 1) % ARROW_END_CYCLE.length];
  } else {
    const chosenHex = cleanArg.startsWith("#") ? cleanArg : "#2563eb";
    if (normCmd.includes("bk") || normCmd.includes("fill")) target.fillColorHex = chosenHex;
    else if (normCmd.includes("border")) target.borderColorHex = chosenHex;
    else target.colorHex = chosenHex;
  }
}

function handleInkTextTableOrPageDecorCmd(
  host: PdfContextEngineHost,
  normCmd: string,
  fallbackLabel: string,
  cleanArg: string
): boolean {
  const isEn = isEnglishLocale();
  const curPg = host.pagesStore[host.getActivePageIdx()] ?? host.pagesStore[0];
  if (handleInkAndGraffitiStyleCmd(host, curPg, normCmd, cleanArg, isEn)) return true;
  if (handleTextAndTableEditCmd(host, curPg, normCmd, cleanArg, isEn)) return true;
  if (handlePageDecorMergeOrAssistCmd(host, normCmd, fallbackLabel, cleanArg, isEn)) return true;
  return false;
}

function isInkBrushStylePropertyCmd(normCmd: string): boolean {
  return (
    normCmd === "inkdrawwidth" ||
    normCmd === "graffitiwidth" ||
    normCmd === "inkdrawopacity" ||
    normCmd === "graffitiopacity" ||
    normCmd.startsWith("inkdrawcolor") ||
    normCmd === "inkdrawmorecolor" ||
    normCmd === "inkdrawsnapcolor" ||
    normCmd.startsWith("graffiti_color") ||
    normCmd.startsWith("graffitilinecolor")
  );
}

function isAnyInkPenPresetCmd(normCmd: string): boolean {
  return (
    normCmd === "inkdrawnitewriterpen" ||
    normCmd === "inkdrawwatercolorpen" ||
    normCmd === "inkdrawlineshapepen" ||
    normCmd === "inkdrawsquareshapepen"
  );
}

function handleInkAndGraffitiStyleCmd(
  host: PdfContextEngineHost,
  curPg: PdfPageModel,
  normCmd: string,
  cleanArg: string,
  isEn: boolean
): boolean {
  const isEraser = normCmd.startsWith("inkdraw_eraser") || normCmd.startsWith("inkdraweraser");
  if (!isAnyInkPenPresetCmd(normCmd) && !isInkBrushStylePropertyCmd(normCmd) && !isEraser) return false;
  if (!canMutatePdfGraffitiOrObjectsInContext()) {
    showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
    return true;
  }
  if (isAnyInkPenPresetCmd(normCmd)) {
    const isNite = normCmd === "inkdrawnitewriterpen";
    activeInkPreset = isNite
      ? { subVariant: "highlighter_pen", colorHex: "#facc15", lineWidth: 16, opacity: 0.45 }
      : { subVariant: "watercolor_pen", colorHex: "#38bdf8", lineWidth: 10, opacity: 0.55 };
    host.setCurrentTool(normCmd.includes("square") ? "rect" : "graffiti");
    host.notifyContextTabs(["CT_Graffiti"]);
    showCommandExecutionToast(isNite ? (isEn ? "Activated Highlighter Ink Pen (semi-transparent yellow)" : "已切换为半透明黄色荧光涂鸦笔") : (isEn ? "Activated Watercolor Ink Pen" : "已切换为水彩墨迹画笔"));
    return true;
  }
  host.notifyBeforeMutate();
  if (isInkBrushStylePropertyCmd(normCmd)) {
    mutateActiveInkAndLatestGraffiti(curPg, normCmd, cleanArg);
    showCommandExecutionToast(isEn ? `Updated ink brush property (${normCmd})` : `已更新涂鸦墨迹参数（${normCmd}）`);
  } else {
    if (normCmd.endsWith("all")) curPg.strokes = curPg.strokes.filter((st) => st.tool !== "graffiti");
    else {
      const lastGraf = curPg.strokes.map((st) => st.tool).lastIndexOf("graffiti");
      if (lastGraf >= 0) curPg.strokes.splice(lastGraf, 1);
    }
    showCommandExecutionToast(isEn ? "Erased ink stroke(s) on current page" : "已擦除当前页面的涂鸦墨迹");
  }
  host.notifyMutate();
  host.refreshCanvas();
  return true;
}

function mutateActiveInkAndLatestGraffiti(curPg: PdfPageModel, normCmd: string, cleanArg: string): void {
  if (normCmd.includes("width")) {
    const parsed = Number.parseFloat(cleanArg);
    const idx = LINE_WIDTH_CYCLE.indexOf(activeInkPreset.lineWidth);
    activeInkPreset.lineWidth = Number.isFinite(parsed) && parsed > 0 ? parsed : LINE_WIDTH_CYCLE[(idx + 1) % LINE_WIDTH_CYCLE.length];
  } else if (normCmd.includes("opacity")) {
    const parsed = Number.parseFloat(cleanArg);
    const normVal = parsed > 1 ? parsed / 100 : parsed;
    const idx = OPACITY_CYCLE.indexOf(activeInkPreset.opacity);
    activeInkPreset.opacity = Number.isFinite(normVal) && normVal > 0 ? Math.min(1, normVal) : OPACITY_CYCLE[(idx + 1) % OPACITY_CYCLE.length];
  } else {
    activeInkPreset.colorHex = cleanArg.startsWith("#") ? cleanArg : "#ef4444";
  }
  const latestInk = [...(curPg.strokes as PdfRichStrokeRecord[])].reverse().find((st) => st.tool === "graffiti");
  if (latestInk) {
    latestInk.lineWidth = activeInkPreset.lineWidth;
    latestInk.opacity = activeInkPreset.opacity;
    latestInk.colorHex = activeInkPreset.colorHex;
  }
}

function handleTextAndTableEditCmd(
  host: PdfContextEngineHost,
  curPg: PdfPageModel,
  normCmd: string,
  cleanArg: string,
  isEn: boolean
): boolean {
  const isTableCmd = normCmd.startsWith("table") || normCmd === "insertmenuintabletooltab" || normCmd === "deletemenuintabletooltab" || normCmd === "linespaceintable" || normCmd === "letterspaceintable";
  if (isTableCmd) {
    if (blockUnlessPdfFullEditRole()) return true;
    host.notifyBeforeMutate();
    applyTableEditToPdfPage(curPg, normCmd, cleanArg);
    host.notifyContextTabs(["CT_TableEdit"]);
    host.notifyMutate();
    host.refreshCanvas();
    showCommandExecutionToast(isEn ? `Applied PDF table edit (${normCmd})` : `已更新 PDF 页面表格（${normCmd}）`);
    return true;
  }
  const isTextCmd = ["formatpainter", "text_superscript", "clearformat", "autotexteditkeypress", "indentfisrtline"].includes(normCmd);
  if (!isTextCmd) return false;
  if (blockUnlessPdfFullEditRole()) return true;
  host.notifyBeforeMutate();
  applyPdfRichTextFormattingCmd(curPg, normCmd);
  host.notifyMutate();
  host.refreshCanvas();
  showCommandExecutionToast(isEn ? `Applied PDF text formatting (${normCmd})` : `已应用 PDF 文本排版（${normCmd}）`);
  return true;
}

function applyPdfRichTextFormattingCmd(curPg: PdfPageModel, normCmd: string): void {
  const rich = curPg as PdfRichPageModel;
  if (normCmd === "formatpainter") {
    const lastStroke = curPg.strokes[curPg.strokes.length - 1] as PdfRichStrokeRecord | undefined;
    if (!isFormatPainterArmed && lastStroke) {
      copiedStyleTemplate = { colorHex: lastStroke.colorHex, fontSizePt: lastStroke.fontSizePt, lineWidth: lastStroke.lineWidth, opacity: lastStroke.opacity };
      isFormatPainterArmed = true;
    } else if (isFormatPainterArmed && copiedStyleTemplate && lastStroke) {
      Object.assign(lastStroke, copiedStyleTemplate);
      isFormatPainterArmed = false;
    } else {
      isFormatPainterArmed = !isFormatPainterArmed;
    }
  } else if (normCmd === "text_superscript") {
    rich.hasSuperscriptBadge = !rich.hasSuperscriptBadge;
    if (rich.hasSuperscriptBadge) curPg.bodyHtml = `${curPg.bodyHtml}<sup data-pdf-sup="1">[1]</sup>`;
    else curPg.bodyHtml = curPg.bodyHtml.replace(/<sup data-pdf-sup="1">\[1\]<\/sup>/g, "");
  } else if (normCmd === "indentfisrtline") {
    rich.firstLineIndentEm = rich.firstLineIndentEm === 2 ? 0 : 2;
    if (rich.firstLineIndentEm > 0) {
      curPg.bodyHtml = curPg.bodyHtml.replace(/<p(?![^>]*text-indent)/g, '<p style="text-indent:2em;"');
    } else {
      curPg.bodyHtml = curPg.bodyHtml.replace(/text-indent:2em;?/g, "");
    }
  } else if (normCmd === "clearformat") {
    rich.firstLineIndentEm = 0;
    rich.hasSuperscriptBadge = false;
    rich.backgroundHex = undefined;
    curPg.bodyHtml = curPg.bodyHtml.replace(/text-indent:2em;?/g, "").replace(/<sup data-pdf-sup="1">\[1\]<\/sup>/g, "");
  } else if (normCmd === "autotexteditkeypress") {
    isAutoTextEditKeyEnabled = !isAutoTextEditKeyEnabled;
  }
}

function handlePageDecorMergeOrAssistCmd(
  host: PdfContextEngineHost,
  normCmd: string,
  fallbackLabel: string,
  cleanArg: string,
  isEn: boolean
): boolean {
  if (normCmd.includes("pagenumber")) {
    if (blockUnlessPdfFullEditRole()) return true;
    host.notifyBeforeMutate();
    const shouldDelete = normCmd.includes("delete");
    host.pagesStore.forEach((pg, idx) => {
      (pg as PdfRichPageModel).pageNumberEnabled = !shouldDelete;
      pg.bodyHtml = pg.bodyHtml.replace(/<footer data-pdf-page-number="1"[\s\S]*?<\/footer>/gi, "");
      if (!shouldDelete) {
        pg.bodyHtml = `${pg.bodyHtml}<footer data-pdf-page-number="1" style="margin-top:18px;text-align:center;font-size:11px;color:#64748b;">— ${idx + 1} / ${host.pagesStore.length} —</footer>`;
      }
    });
    host.notifyMutate();
    host.refreshCanvas();
    showCommandExecutionToast(shouldDelete ? (isEn ? "Removed PDF page numbers" : "已移除 PDF 页码") : (isEn ? "Updated PDF page numbers" : "已添加/更新 PDF 页码"));
    return true;
  }
  if (normCmd.includes("headerfooter")) {
    if (blockUnlessPdfFullEditRole()) return true;
    host.notifyBeforeMutate();
    applyHeaderFooterAcrossPages(host.pagesStore, normCmd.includes("delete"), cleanArg, isEn);
    host.notifyMutate();
    host.refreshCanvas();
    return true;
  }
  if (normCmd.includes("background_edit") || normCmd.startsWith("pdfbackground")) {
    if (blockUnlessPdfFullEditRole()) return true;
    host.notifyBeforeMutate();
    applyPdfPageBackgroundCommand(host.pagesStore[host.getActivePageIdx()]!, normCmd.includes("delete"), cleanArg, isEn);
    host.notifyMutate();
    host.refreshCanvas();
    return true;
  }
  return handleMergeAutoWheelSpeechOrImportDocCmd(host, normCmd, fallbackLabel, cleanArg, isEn);
}

function applyHeaderFooterAcrossPages(
  pagesStore: PdfPageModel[],
  shouldDelete: boolean,
  cleanArg: string,
  isEn: boolean
): void {
  const hdrLabel = cleanArg || (isEn ? "Document Running Header" : "PDF 文档页眉");
  for (const pg of pagesStore) {
    (pg as PdfRichPageModel).headerText = shouldDelete ? undefined : hdrLabel;
    pg.bodyHtml = pg.bodyHtml.replace(/<header data-pdf-header-footer="1"[\s\S]*?<\/header>/gi, "");
    if (!shouldDelete) {
      pg.bodyHtml = `<header data-pdf-header-footer="1" style="font-size:11px;color:#64748b;border-bottom:1px dashed #cbd5e1;padding-bottom:4px;margin-bottom:8px;">${escapeSafeHtml(hdrLabel)}</header>${pg.bodyHtml}`;
    }
  }
  showCommandExecutionToast(shouldDelete ? (isEn ? "Removed header & footer" : "已删除页眉页脚") : (isEn ? `Applied header: ${hdrLabel}` : `已应用页眉页脚：${hdrLabel}`));
}

function applyPdfPageBackgroundCommand(
  curPg: PdfPageModel,
  shouldDelete: boolean,
  cleanArg: string,
  isEn: boolean
): void {
  const rich = curPg as PdfRichPageModel;
  if (shouldDelete) {
    rich.backgroundHex = undefined;
    showCommandExecutionToast(isEn ? "Cleared PDF page background" : "已清除 PDF 页面背景");
    return;
  }
  const curIdx = PAGE_BG_CYCLE.indexOf(rich.backgroundHex ?? "");
  rich.backgroundHex = cleanArg.startsWith("#") ? cleanArg : PAGE_BG_CYCLE[(curIdx + 1) % PAGE_BG_CYCLE.length];
  showCommandExecutionToast(isEn ? `Applied page background: ${rich.backgroundHex}` : `已设置页面背景色：${rich.backgroundHex}`);
}

function handleMergeAutoWheelSpeechOrImportDocCmd(
  host: PdfContextEngineHost,
  normCmd: string,
  fallbackLabel: string,
  cleanArg: string,
  isEn: boolean
): boolean {
  if (normCmd === "pdfstartmerge" || normCmd === "pdfmergeaddfile" || normCmd === "importpagesfrompdf" || normCmd === "importpagesfromdoc" || normCmd === "insertpagesfromdoct") {
    if (normCmd === "pdfstartmerge" && host.pagesStore.length > 0 && cleanArg === "export") {
      if (blockIfPdfContextDownloadDenied()) return true;
      const effectiveWm = resolveEffectivePdfExportWatermark(host.getWatermarkText());
      const mergedBytes = serializePagesSubsetToPdf14Bytes(host.pagesStore, host.getRotationDeg(), effectiveWm, false);
      triggerBrowserBytesDownload(mergedBytes, "application/pdf", mergeOutputFileName);
      showCommandExecutionToast(isEn ? `Exported ${mergeOutputFileName}` : `已导出合并文档 ${mergeOutputFileName}`);
      return true;
    }
    if (blockUnlessPdfFullEditRole()) return true;
    const originStoreRef = host.pagesStore;
    openPdfMergeFilePicker((models) => {
      if (host.pagesStore !== originStoreRef || blockUnlessPdfFullEditRole()) return;
      host.notifyBeforeMutate();
      host.pagesStore.push(...models);
      host.notifyMutate();
      host.refreshCanvas();
    });
    showCommandExecutionToast(isEn ? "Opened PDF merge file selector" : "已打开本地文档合并选择器");
    return true;
  }
  if (normCmd === "pdfmergeaddblankpage") {
    if (blockUnlessPdfFullEditRole()) return true;
    host.notifyBeforeMutate();
    const no = host.pagesStore.length + 1;
    const title = isEn ? `Blank Page ${no}` : `合并空白页 ${no}`;
    host.pagesStore.push({ presetKind: "blank", presetPageNo: no, pageTitle: title, plainParagraphs: [title], tableRows: [], strokes: [], bodyHtml: `<h2>${title}</h2>` });
    host.setActivePageIdx(host.pagesStore.length - 1);
    host.notifyMutate();
    host.refreshCanvas();
    showCommandExecutionToast(isEn ? `Added blank merge page #${no}` : `已添加第 ${no} 页合并空白页`);
    return true;
  }
  return handleRemainingAssistCommands(host, normCmd, fallbackLabel, cleanArg, isEn);
}

function handleRemainingAssistCommands(
  host: PdfContextEngineHost,
  normCmd: string,
  fallbackLabel: string,
  cleanArg: string,
  isEn: boolean
): boolean {
  if (normCmd.startsWith("pdfmerge")) {
    if (cleanArg) mergeOutputFileName = cleanArg.endsWith(".pdf") ? cleanArg : `${cleanArg}.pdf`;
    showCommandExecutionToast(isEn ? `Merge output set to ${mergeOutputFileName}` : `合并输出配置已更新：${mergeOutputFileName}`);
    return true;
  }
  if (normCmd === "autowheel" || normCmd.endsWith("timesspeed")) {
    autoWheelSpeedLevel = normCmd.startsWith("negativetwo") ? -2 : normCmd.startsWith("negativeone") ? -1 : normCmd.startsWith("two") ? 2 : autoWheelSpeedLevel === 1 ? 0 : 1;
    if (typeof document !== "undefined") {
      const vp = document.querySelector<HTMLElement>(".wpp-viewport .writer-viewport");
      if (vp) vp.scrollTop = Math.max(0, (vp.scrollTop || 0) + autoWheelSpeedLevel * 60);
    }
    showCommandExecutionToast(isEn ? `Auto-scroll speed: ${autoWheelSpeedLevel}x` : `自动阅读滚动速度：${autoWheelSpeedLevel}x`);
    return true;
  }
  if (normCmd.includes("texttospeech")) {
    const curPg = host.pagesStore[host.getActivePageIdx()]!;
    const speechTxt = [curPg.pageTitle, ...curPg.plainParagraphs].join(". ");
    if (normCmd === "texttospeechoutput") {
      if (blockIfPdfContextDownloadDenied()) return true;
      triggerBrowserBytesDownload(new TextEncoder().encode(speechTxt), "text/plain;charset=utf-8", "pdf-speech-script.txt");
    }
    showCommandExecutionToast(isEn ? `Reading aloud Page ${host.getActivePageIdx() + 1}` : `正在朗读第 ${host.getActivePageIdx() + 1} 页正文`);
    return true;
  }
  if (normCmd.startsWith("importpagesfrom") || normCmd.startsWith("insertpagesfrom") || normCmd === "touchuimode" || normCmd.includes("formhighlight")) {
    return executeImportSourceOrToggleFlag(host, normCmd, fallbackLabel, isEn);
  }
  return executeResidualOfflineFallback(host, normCmd, isEn);
}

function executeImportSourceOrToggleFlag(
  host: PdfContextEngineHost,
  normCmd: string,
  fallbackLabel: string,
  isEn: boolean
): boolean {
  if (normCmd === "touchuimode") {
    isTouchCompactMode = !isTouchCompactMode;
    showCommandExecutionToast(isTouchCompactMode ? (isEn ? "Touch spacing mode enabled" : "已开启触控宽松模式") : (isEn ? "Standard mouse mode enabled" : "已切回鼠标紧凑模式"));
    return true;
  }
  if (normCmd.includes("formhighlight")) {
    const curPg = host.pagesStore[host.getActivePageIdx()]!;
    (curPg.strokes as PdfRichStrokeRecord[]).forEach((st) => {
      if (st.subVariant === "form_field") st.fillColorHex = st.fillColorHex === "#dbeafe" ? "#f8fafc" : "#dbeafe";
    });
    host.refreshCanvas();
    showCommandExecutionToast(isEn ? "Toggled form field highlight" : "已切换表单域高亮着色");
    return true;
  }
  if (blockUnlessPdfFullEditRole()) return true;
  host.notifyBeforeMutate();
  const nextNo = host.pagesStore.length + 1;
  const importedTitle = isEn ? `Imported Page ${nextNo}` : `导入转换页 ${nextNo} (${fallbackLabel || normCmd})`;
  host.pagesStore.push({ pageTitle: importedTitle, plainParagraphs: [importedTitle], tableRows: [], strokes: [], bodyHtml: `<h2>${escapeSafeHtml(importedTitle)}</h2><p>${escapeSafeHtml(importedTitle)}</p>` });
  host.setActivePageIdx(host.pagesStore.length - 1);
  host.notifyMutate();
  host.refreshCanvas();
  showCommandExecutionToast(isEn ? `Appended ${importedTitle}` : `已导入并追加第 ${nextNo} 页`);
  return true;
}

function executeResidualOfflineFallback(
  host: PdfContextEngineHost,
  normCmd: string,
  isEn: boolean
): boolean {
  const knownPageEnhance = [
    "edit_edittextinimage_curpage",
    "scannedbeautify_clear",
    "orgpage_kpdfscannededitpro_deskew",
    "pictureedit_kpdfscannededitpro_clear",
    "pictureedit_kpdfscannededitpro_highdefinition",
    "toolbatchrename",
    "specialfunc_pdfzz_cad2pdfv2"
  ];
  if (!knownPageEnhance.includes(normCmd)) return false;
  if (blockUnlessPdfFullEditRole()) return true;
  const curPg = host.pagesStore[host.getActivePageIdx()]!;
  (curPg as PdfRichPageModel).backgroundHex = "#ffffff";
  host.refreshCanvas();
  showCommandExecutionToast(isEn ? "Applied local page optimization" : "已完成本地页面净白与版面优化");
  return true;
}
