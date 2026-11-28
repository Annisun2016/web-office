import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { isEnglishLocale, t } from "../i18n";
import {
  extractRealPdfPagesFromBinary,
  type ExtractedPdfPageData,
  type ExtractedPdfStrokeData
} from "./WoContentRecognizeAndPdfStream";
import {
  assembleBinaryPdf14Document,
  type BinaryPdfObjectSpec
} from "./PdfAcroFormAndImageXObjectCodec";
import {
  buildVisualA4ToPageUserSpaceMatrixOp,
  collectCustomAlphaGsEntries,
  inspectPdfForIncrementalSave,
  resolvePdfVisualPageSizePt,
  serializeRichMarkupOrShapeStrokeOp,
  type PdfVisualSizePt
} from "./PdfIncrementalXrefAndMatrixCodec";
import {
  allocImageXObjectIntoSpecs,
  attachNonEnumerableExternalBytes,
  buildBackgroundUnderlayPdfOp,
  buildPageAcroFormDelta,
  buildPageDecorAndImageBoxOps,
  filterRegularOverlayStrokes,
  tryCloneAndMergeNativePdfPages,
  tryExportLosslessSameSourceIncrementalPdf
} from "./PdfLosslessPageTreeAndMergeCodec";
import type { PdfLineDashKind, PdfRichStrokeRecord } from "./PdfContextMeasureAndOverlays";

export type PdfPresetPageKind = "demo1" | "demo2" | "blank";

export type PdfStrokeToolKind =
  | "highlight"
  | "underline"
  | "strikeout"
  | "rect"
  | "graffiti"
  | "stamp"
  | "signature"
  | "note"
  | "freetext";

export interface PdfStrokeRecord {
  tool: PdfStrokeToolKind;
  points: Array<{ x: number; y: number }>;
  basisSideways?: boolean;
  labelText?: string;
  isDefaultLabel?: boolean;
  noteTimeText?: string;
  freeText?: string;
  fontSizePt?: number;
  colorHex?: string;
}

export interface PdfPageModel {
  presetKind?: PdfPresetPageKind;
  presetPageNo?: number;
  sourcePageIndex?: number;
  sourceDocId?: string;
  pageRotationDeg?: number;
  importedOrigAnnotObjIds?: number[];
  deletedOrigAnnotObjIds?: number[];
  externalSourcePdfBytes?: Uint8Array;
  initialContentSignature?: string;
  pageTitle: string;
  bodyHtml: string;
  plainParagraphs: string[];
  tableRows: string[][];
  strokes: PdfStrokeRecord[];
}

export interface PdfExportArtifactRecord {
  fileName: string;
  mimeType: string;
  byteLength: number;
  dataUrl?: string;
}

export const PDF_CANVAS_WIDTH_PX = 794;
export const PDF_CANVAS_HEIGHT_PX = 1123;
export const PDF_A4_WIDTH_PT = 595;
export const PDF_A4_HEIGHT_PT = 842;

const PDF_RANGE_MODAL_ID = "wo-pdf-page-range-modal";
const PDF_FREETEXT_MODAL_ID = "wo-pdf-freetext-modal";
const PDF_WATERMARK_MODAL_ID = "wo-pdf-watermark-modal";
const DEFAULT_FREETEXT_FONT_PT = 13;

let lastTriggeredPdfExport: PdfExportArtifactRecord | null = null;

export function getLastTriggeredPdfExportRecord(): PdfExportArtifactRecord | null {
  return lastTriggeredPdfExport;
}

export function triggerBrowserDataUrlDownload(dataUrl: string, fileName: string): void {
  const mimeMatch = dataUrl.match(/^data:([^;,]+)/);
  lastTriggeredPdfExport = {
    fileName,
    mimeType: mimeMatch ? mimeMatch[1] : "application/octet-stream",
    byteLength: dataUrl.length,
    dataUrl
  };
  if (typeof document === "undefined") return;
  const anchorEl = document.createElement("a");
  anchorEl.setAttribute("href", dataUrl);
  anchorEl.setAttribute("download", fileName);
  anchorEl.style.display = "none";
  document.body.appendChild(anchorEl);
  anchorEl.click();
  anchorEl.remove();
}

export function triggerBrowserBytesDownload(
  rawBytes: Uint8Array,
  mimeType: string,
  fileName: string
): void {
  lastTriggeredPdfExport = {
    fileName,
    mimeType,
    byteLength: rawBytes.byteLength
  };
  if (typeof document === "undefined" || typeof Blob === "undefined") return;
  if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") return;
  const blobObj = new Blob([new Uint8Array(rawBytes)], { type: mimeType });
  const objectUrl = URL.createObjectURL(blobObj);
  const anchorEl = document.createElement("a");
  anchorEl.setAttribute("href", objectUrl);
  anchorEl.setAttribute("download", fileName);
  anchorEl.style.display = "none";
  document.body.appendChild(anchorEl);
  anchorEl.click();
  anchorEl.remove();
  if (typeof URL.revokeObjectURL === "function") {
    URL.revokeObjectURL(objectUrl);
  }
}

export function encodePdfUtf16BeHex(rawStr: string, glyphHexSink?: Set<string>): string {
  const hexParts: string[] = [];
  for (let i = 0; i < rawStr.length; i += 1) {
    const hi = rawStr.charCodeAt(i);
    if (hi >= 0xd800 && hi <= 0xdbff) {
      const lo = i + 1 < rawStr.length ? rawStr.charCodeAt(i + 1) : 0;
      if (lo >= 0xdc00 && lo <= 0xdfff) {
        const pairHex = `${hi.toString(16).toUpperCase().padStart(4, "0")}${lo.toString(16).toUpperCase().padStart(4, "0")}`;
        glyphHexSink?.add(pairHex);
        hexParts.push(pairHex);
        i += 1;
      }
      continue;
    }
    if (hi >= 0xdc00 && hi <= 0xdfff) continue;
    if (hi === 0x09 || hi === 0x0a || hi === 0x0d) {
      glyphHexSink?.add("0020");
      hexParts.push("0020");
      continue;
    }
    if (hi < 0x20 || hi === 0x7f || hi === 0xfeff || hi === 0xfffe || hi === 0xffff) continue;
    const bmpHex = hi.toString(16).toUpperCase().padStart(4, "0");
    glyphHexSink?.add(bmpHex);
    hexParts.push(bmpHex);
  }
  return `<${hexParts.join("") || "0020"}>`;
}

export function estimatePdfSymbolWidthPt(symbol: string, fontSizePt: number): number {
  const cp = symbol.codePointAt(0) ?? 0x20;
  if (cp > 0x7f) return fontSizePt;
  if (cp === 0x20 || cp === 0x3a || cp === 0x2f || cp === 0x2e || cp === 0x2d || cp === 0x7c) {
    return fontSizePt * 0.36;
  }
  if (cp >= 0x41 && cp <= 0x5a) return fontSizePt * 0.62;
  return fontSizePt * 0.54;
}

export function wrapPdfTextLinesByWidthPt(rawText: string, fontSizePt: number, maxWidthPt: number): string[] {
  const widthLimit = Math.max(fontSizePt, maxWidthPt);
  const result: string[] = [];
  for (const seg of rawText.split(/\r?\n/)) {
    const symbols = Array.from(seg);
    if (symbols.length === 0) {
      result.push("");
      continue;
    }
    let lineBuf = "";
    let lineWidth = 0;
    let softBreakIdx = -1;
    for (const sym of symbols) {
      const symW = estimatePdfSymbolWidthPt(sym, fontSizePt);
      if (lineBuf.length > 0 && lineWidth + symW > widthLimit) {
        if (softBreakIdx > 0 && softBreakIdx < lineBuf.length) {
          result.push(lineBuf.slice(0, softBreakIdx).trimEnd());
          lineBuf = lineBuf.slice(softBreakIdx).trimStart() + sym;
          lineWidth = Array.from(lineBuf).reduce((acc, ch) => acc + estimatePdfSymbolWidthPt(ch, fontSizePt), 0);
        } else {
          result.push(lineBuf);
          lineBuf = sym === " " ? "" : sym;
          lineWidth = sym === " " ? 0 : symW;
        }
        softBreakIdx = -1;
        continue;
      }
      lineBuf += sym;
      lineWidth += symW;
      if (sym === " " || sym === "-") softBreakIdx = lineBuf.length;
    }
    if (lineBuf.length > 0) result.push(lineBuf);
  }
  return result;
}

export function buildPdfCodePointToUnicodeCMap(glyphHexSet: ReadonlySet<string>): string {
  const sorted = Array.from(glyphHexSet).sort((leftHex, rightHex) =>
    leftHex.length !== rightHex.length ? leftHex.length - rightHex.length : leftHex.localeCompare(rightHex)
  );
  if (sorted.length === 0) sorted.push("0020");
  const sections: string[] = [];
  for (let i = 0; i < sorted.length; i += 80) {
    const batch = sorted.slice(i, i + 80);
    const entries = batch.map((hexToken) => `<${hexToken}> <${hexToken}>`).join("\n");
    sections.push(`${batch.length} beginbfchar\n${entries}\nendbfchar`);
  }
  return [
    "/CIDInit /ProcSet findresource begin",
    "12 dict begin",
    "begincmap",
    "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def",
    "/CMapName /Adobe-Identity-UCS def",
    "/CMapType 2 def",
    "3 begincodespacerange",
    "<0000> <D7FF>",
    "<D800DC00> <DBFFDFFF>",
    "<E000> <FFFF>",
    "endcodespacerange",
    ...sections,
    "endcmap",
    "CMapName currentdict /CMap defineresource pop",
    "end",
    "end"
  ].join("\n");
}

function escapePdfAsciiLiteral(rawStr: string): string {
  return rawStr
    .replace(/\\/g, "\\\\")
    .replace(/\(/g, "\\(")
    .replace(/\)/g, "\\)");
}

function parseHexColorToPdfRgb(colorHex: string | undefined, fallbackRgb: string): string {
  if (!colorHex) return fallbackRgb;
  const cleaned = colorHex.trim().replace(/^#/, "");
  if (!/^[0-9A-Fa-f]{6}$/.test(cleaned)) return fallbackRgb;
  const redVal = (Number.parseInt(cleaned.slice(0, 2), 16) / 255).toFixed(2);
  const greenVal = (Number.parseInt(cleaned.slice(2, 4), 16) / 255).toFixed(2);
  const blueVal = (Number.parseInt(cleaned.slice(4, 6), 16) / 255).toFixed(2);
  return `${redVal} ${greenVal} ${blueVal}`;
}

export interface PdfStreamResourceNames {
  f1: string;
  f2: string;
  gs1: string;
}

const DEFAULT_PDF_RES_NAMES: PdfStreamResourceNames = {
  f1: "/F1",
  f2: "/F2",
  gs1: "/GS1"
};

function buildPdfVectorTextShowOp(
  textStr: string,
  fontSizePt: number,
  posX: number,
  posY: number,
  rgbExpr: string,
  glyphHexSink?: Set<string>,
  resNames: PdfStreamResourceNames = DEFAULT_PDF_RES_NAMES
): string {
  const isPrintableAscii = /^[\x20-\x7E]+$/.test(textStr);
  if (isPrintableAscii) {
    return `${rgbExpr} rg BT ${resNames.f1} ${fontSizePt} Tf ${posX} ${posY} Td (${escapePdfAsciiLiteral(textStr)}) Tj ET`;
  }
  return `${rgbExpr} rg BT ${resNames.f2} ${fontSizePt} Tf ${posX} ${posY} Td ${encodePdfUtf16BeHex(textStr, glyphHexSink)} Tj ET`;
}

function buildPdfWatermarkStreamOp(
  watermarkText: string,
  glyphHexSink?: Set<string>,
  resNames: PdfStreamResourceNames = DEFAULT_PDF_RES_NAMES
): string {
  const trimmed = watermarkText.trim();
  if (!trimmed) return "";
  const isPrintableAscii = /^[\x20-\x7E]+$/.test(trimmed);
  const operand = isPrintableAscii
    ? `(${escapePdfAsciiLiteral(trimmed)})`
    : encodePdfUtf16BeHex(trimmed, glyphHexSink);
  const fontRef = isPrintableAscii ? resNames.f1 : resNames.f2;
  return `q ${resNames.gs1} gs 0.78 0.80 0.84 rg BT ${fontRef} 38 Tf 0.8192 0.5736 -0.5736 0.8192 148 356 Tm ${operand} Tj ET Q`;
}

function serializeMarkupOrShapeStrokeOp(
  strokeItem: PdfStrokeRecord,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  resNames: PdfStreamResourceNames = DEFAULT_PDF_RES_NAMES,
  registerCustomAlphaGs?: (alpha: number) => string,
  visualSizePt?: PdfVisualSizePt
): string | null {
  return serializeRichMarkupOrShapeStrokeOp(strokeItem, x0, y0, x1, y1, resNames, registerCustomAlphaGs, visualSizePt);
}

function formatTextDashPdfOp(dashKind?: PdfLineDashKind): string {
  if (dashKind === "dashed") return "[6 4] 0 d ";
  if (dashKind === "dotted") return "[1.5 3] 0 d ";
  return "";
}

function buildTextBackdropBoxOp(
  rich: PdfRichStrokeRecord,
  rx: number,
  ry: number,
  rw: number,
  rh: number,
  defaultFillRgb?: string,
  defaultBorderRgb?: string
): string {
  const fillHex = rich.fillColorHex?.trim();
  const hasFill = Boolean((fillHex && fillHex !== "transparent") || defaultFillRgb);
  const fillRgb = fillHex && fillHex !== "transparent" ? parseHexColorToPdfRgb(fillHex, defaultFillRgb ?? "1 1 1") : defaultFillRgb;
  const hasBorder = Boolean(rich.borderColorHex || rich.borderStyle || defaultBorderRgb);
  const borderRgb = rich.borderColorHex ? parseHexColorToPdfRgb(rich.borderColorHex, defaultBorderRgb ?? "0.12 0.16 0.23") : defaultBorderRgb;
  if (!hasFill && !hasBorder) return "";
  const dashOp = formatTextDashPdfOp(rich.borderStyle);
  const bw = rich.lineWidth ? Math.max(0.5, Number((rich.lineWidth * 0.75).toFixed(2))) : 1.2;
  if (fillRgb && borderRgb) return `${dashOp}${borderRgb} RG ${fillRgb} rg ${bw} w ${rx} ${ry} ${rw} ${rh} re B `;
  if (fillRgb) return `${fillRgb} rg ${rx} ${ry} ${rw} ${rh} re f `;
  return `${dashOp}${borderRgb} RG ${bw} w ${rx} ${ry} ${rw} ${rh} re S `;
}

function serializeTextualStrokeOp(
  strokeItem: PdfStrokeRecord,
  x0: number,
  y0: number,
  glyphHexSink?: Set<string>,
  resNames: PdfStreamResourceNames = DEFAULT_PDF_RES_NAMES,
  registerCustomAlphaGs?: (alpha: number) => string,
  visualSizePt?: PdfVisualSizePt
): string {
  const rich = strokeItem as PdfRichStrokeRecord;
  const alphaVal = typeof rich.opacity === "number" && rich.opacity > 0 && rich.opacity < 0.999 ? rich.opacity : undefined;
  const gsPrefix = alphaVal !== undefined && registerCustomAlphaGs ? `${registerCustomAlphaGs(alphaVal)} gs ` : "";
  const visW = visualSizePt?.widthPt ?? PDF_A4_WIDTH_PT;
  if (strokeItem.tool === "freetext") {
    const rawFreeText = (strokeItem.freeText ?? strokeItem.labelText ?? "").trim() || "Text";
    const fontPt = strokeItem.fontSizePt ?? DEFAULT_FREETEXT_FONT_PT;
    const rgbExpr = parseHexColorToPdfRgb(strokeItem.colorHex, "0.12 0.16 0.23");
    const maxLineW = Math.max(48, visW - x0 - 24);
    const wrapped = wrapPdfTextLinesByWidthPt(rawFreeText, fontPt, maxLineW);
    const boxH = Number((wrapped.length * fontPt * 1.3 + 6).toFixed(2));
    const boxW = Math.min(maxLineW, Math.max(64, Math.round(rawFreeText.length * fontPt * 0.7 + 12)));
    const boxOp = buildTextBackdropBoxOp(rich, Number((x0 - 3).toFixed(2)), Number((y0 - boxH + fontPt).toFixed(2)), boxW, boxH);
    const textBody = wrapped
      .map((ln, idx) => buildPdfVectorTextShowOp(ln, fontPt, x0, Number((y0 - idx * (fontPt * 1.3)).toFixed(2)), rgbExpr, glyphHexSink, resNames))
      .join("\n");
    return gsPrefix || boxOp ? `q ${gsPrefix}${boxOp}${textBody} Q` : textBody;
  }
  if (strokeItem.tool === "stamp") {
    const stampTxt = strokeItem.labelText || "APPROVED";
    const strokeRgb = parseHexColorToPdfRgb(rich.borderColorHex ?? strokeItem.colorHex, "0.85 0.19 0.15");
    const boxOp = buildTextBackdropBoxOp(rich, x0 - 46, y0 - 16, 92, 30, undefined, strokeRgb);
    return `q ${gsPrefix}${boxOp}${strokeRgb} rg BT ${resNames.f2} 11 Tf ${x0 - 38} ${y0 - 5} Td ${encodePdfUtf16BeHex(stampTxt, glyphHexSink)} Tj ET Q`;
  }
  if (strokeItem.tool === "signature") {
    const signTxt = strokeItem.labelText || "Signed";
    const signRgb = parseHexColorToPdfRgb(strokeItem.colorHex, "0.12 0.25 0.68");
    const boxOp = buildTextBackdropBoxOp(rich, x0 - 40, y0 - 10, 96, 24);
    return `q ${gsPrefix}${boxOp}${signRgb} rg BT ${resNames.f2} 13 Tf ${x0 - 36} ${y0 - 4} Td ${encodePdfUtf16BeHex(signTxt, glyphHexSink)} Tj ET Q`;
  }
  const noteTxt = strokeItem.labelText || strokeItem.tool.toUpperCase();
  const noteTextRgb = parseHexColorToPdfRgb(strokeItem.colorHex, "0.52 0.30 0.05");
  const noteBoxOp = buildTextBackdropBoxOp(rich, x0, y0 - 22, 130, 24, "0.99 0.97 0.76");
  return `q ${gsPrefix}${noteBoxOp}${noteTextRgb} rg BT ${resNames.f2} 10 Tf ${x0 + 4} ${y0 - 14} Td ${encodePdfUtf16BeHex(noteTxt, glyphHexSink)} Tj ET Q`;
}

export function serializePdfPageStrokesOps(
  strokes: readonly PdfStrokeRecord[],
  glyphHexSink?: Set<string>,
  resNames: PdfStreamResourceNames = DEFAULT_PDF_RES_NAMES,
  registerCustomAlphaGs?: (alpha: number) => string,
  visualSizePt?: PdfVisualSizePt
): string {
  const visW = visualSizePt?.widthPt ?? PDF_A4_WIDTH_PT;
  const visH = visualSizePt?.heightPt ?? PDF_A4_HEIGHT_PT;
  const opsList: string[] = [];
  for (const strokeItem of strokes) {
    if (strokeItem.points.length === 0) continue;
    const denomW = strokeItem.basisSideways ? PDF_CANVAS_HEIGHT_PX : PDF_CANVAS_WIDTH_PX;
    const denomH = strokeItem.basisSideways ? PDF_CANVAS_WIDTH_PX : PDF_CANVAS_HEIGHT_PX;
    const scaleX = visW / denomW;
    const scaleY = visH / denomH;
    const x0 = Number((strokeItem.points[0].x * scaleX).toFixed(2));
    const y0 = Number((visH - strokeItem.points[0].y * scaleY).toFixed(2));
    const lastPt = strokeItem.points[strokeItem.points.length - 1];
    const x1 = Number((lastPt.x * scaleX).toFixed(2));
    const y1 = Number((visH - lastPt.y * scaleY).toFixed(2));
    const markupOp = serializeMarkupOrShapeStrokeOp(strokeItem, x0, y0, x1, y1, resNames, registerCustomAlphaGs, visualSizePt);
    opsList.push(markupOp ?? serializeTextualStrokeOp(strokeItem, x0, y0, glyphHexSink, resNames, registerCustomAlphaGs, visualSizePt));
  }
  return opsList.join("\n");
}

function encodeUtf8JsonToBase64(payload: unknown): string {
  const rawBytes = new TextEncoder().encode(JSON.stringify(payload));
  const chunkParts: string[] = [];
  for (let i = 0; i < rawBytes.byteLength; i += 4096) {
    const sub = rawBytes.subarray(i, Math.min(i + 4096, rawBytes.byteLength));
    let bin = "";
    for (let j = 0; j < sub.byteLength; j += 1) {
      bin += String.fromCharCode(sub[j]);
    }
    chunkParts.push(bin);
  }
  return btoa(chunkParts.join(""));
}

function encodePdfObjectsWithXref(
  objects: readonly string[],
  encoder: TextEncoder,
  trailingModelComment = ""
): Uint8Array {
  const objCount = objects.length;
  const chunks: string[] = ["%PDF-1.4\n"];
  let byteCursor = encoder.encode(chunks[0]).length;
  const objOffsets: number[] = [];
  for (const objStr of objects) {
    objOffsets.push(byteCursor);
    const objLine = `${objStr}\n`;
    chunks.push(objLine);
    byteCursor += encoder.encode(objLine).length;
  }
  if (trailingModelComment) {
    chunks.push(trailingModelComment);
    byteCursor += encoder.encode(trailingModelComment).length;
  }
  const xrefByteOffset = byteCursor;
  const xrefBlock = [
    `xref\n0 ${objCount + 1}\n`,
    "0000000000 65535 f \n",
    ...objOffsets.map((offsetVal) => `${String(offsetVal).padStart(10, "0")} 00000 n \n`)
  ].join("");
  const trailerBlock = `trailer << /Size ${objCount + 1} /Root 1 0 R >>\nstartxref\n${xrefByteOffset}\n%%EOF\n`;
  return encoder.encode(`${chunks.join("")}${xrefBlock}${trailerBlock}`);
}

interface PdfRenderedLineSpec {
  text: string;
  isTitle: boolean;
  minHeightPt: number;
  prefHeightPt: number;
  wrappedCells?: readonly (readonly string[])[];
}

const PDF_PAGE_TOP_BASELINE_PT = 784;
const PDF_PAGE_BOTTOM_LIMIT_PT = 48;
const PDF_USABLE_BODY_HEIGHT_PT = PDF_PAGE_TOP_BASELINE_PT - PDF_PAGE_BOTTOM_LIMIT_PT;

function buildPageFullLines(pageItem: PdfPageModel): PdfRenderedLineSpec[] {
  const out: PdfRenderedLineSpec[] = [];
  const bodyMaxW = PDF_A4_WIDTH_PT - 96;
  if (pageItem.pageTitle.trim()) {
    for (const ln of wrapPdfTextLinesByWidthPt(pageItem.pageTitle, 14, bodyMaxW)) {
      out.push({ text: ln, isTitle: true, minHeightPt: 14, prefHeightPt: 20 });
    }
  }
  for (const para of pageItem.plainParagraphs) {
    if (!para.trim() && pageItem.plainParagraphs.length <= 1) continue;
    for (const ln of wrapPdfTextLinesByWidthPt(para, 11, bodyMaxW)) {
      out.push({ text: ln, isTitle: false, minHeightPt: 12, prefHeightPt: 20 });
    }
  }
  for (const rowCells of pageItem.tableRows) {
    if (rowCells.length === 0) continue;
    const colW = bodyMaxW / rowCells.length;
    const wrappedCells = rowCells.map((cellTxt) => wrapPdfTextLinesByWidthPt(cellTxt, 10, Math.max(16, colW - 8)));
    const maxCellLines = Math.max(1, ...wrappedCells.map((lines) => lines.length));
    const tableRowH = Math.max(18, maxCellLines * 13 + 5);
    out.push({ text: "", isTitle: false, minHeightPt: tableRowH, prefHeightPt: tableRowH, wrappedCells });
  }
  return out;
}

function paginateLinesIntoPhysicalSlices(allLines: readonly PdfRenderedLineSpec[]): PdfRenderedLineSpec[][] {
  if (allLines.length === 0) return [[]];
  const totalMinH = allLines.reduce((sum, item) => sum + item.minHeightPt, 0);
  if (totalMinH <= PDF_USABLE_BODY_HEIGHT_PT) return [[...allLines]];
  const slices: PdfRenderedLineSpec[][] = [];
  let currentSlice: PdfRenderedLineSpec[] = [];
  let usedMinH = 0;
  for (const item of allLines) {
    if (currentSlice.length > 0 && usedMinH + item.minHeightPt > PDF_USABLE_BODY_HEIGHT_PT) {
      slices.push(currentSlice);
      currentSlice = [];
      usedMinH = 0;
    }
    currentSlice.push(item);
    usedMinH += item.minHeightPt;
  }
  if (currentSlice.length > 0) slices.push(currentSlice);
  return slices;
}

function renderPdfPhysicalSliceOps(sliceLines: readonly PdfRenderedLineSpec[], glyphHexSink: Set<string>): string {
  const ops: string[] = [];
  const tableW = PDF_A4_WIDTH_PT - 96;
  const totalPrefH = sliceLines.reduce((sum, item) => sum + item.prefHeightPt, 0);
  const scaleRatio = totalPrefH > PDF_USABLE_BODY_HEIGHT_PT ? PDF_USABLE_BODY_HEIGHT_PT / totalPrefH : 1;
  let cursorY = PDF_PAGE_TOP_BASELINE_PT;
  for (const item of sliceLines) {
    const stepH = Math.max(item.minHeightPt, Math.floor(item.prefHeightPt * scaleRatio));
    if (item.wrappedCells && item.wrappedCells.length > 0) {
      const colW = Number((tableW / item.wrappedCells.length).toFixed(2));
      const boxBottomY = Number((cursorY - stepH + 12).toFixed(2));
      item.wrappedCells.forEach((cellLines, colIdx) => {
        const cellX = Number((48 + colIdx * colW).toFixed(2));
        ops.push(`0.78 0.82 0.88 RG 0.6 w ${cellX} ${boxBottomY} ${colW} ${stepH} re S`);
        cellLines.forEach((cellLn, lnIdx) => {
          if (!cellLn.trim()) return;
          const lnY = Number((cursorY - lnIdx * 13).toFixed(2));
          ops.push(`0.12 0.14 0.16 rg BT /F2 10 Tf ${Number((cellX + 4).toFixed(2))} ${lnY} Td ${encodePdfUtf16BeHex(cellLn, glyphHexSink)} Tj ET`);
        });
      });
      cursorY -= stepH;
      continue;
    }
    if (item.text.trim()) {
      const ptSize = item.isTitle ? 14 : 11;
      ops.push(`0.12 0.14 0.16 rg BT /F2 ${ptSize} Tf 48 ${Number(cursorY.toFixed(2))} Td ${encodePdfUtf16BeHex(item.text, glyphHexSink)} Tj ET`);
    }
    cursorY -= stepH;
  }
  return ops.join("\n");
}

function resolvePageModelNormRot(pageItem: PdfPageModel, fallbackNormRot: number): number {
  const candidate = pageItem.pageRotationDeg !== undefined ? pageItem.pageRotationDeg : fallbackNormRot;
  return ((candidate % 360) + 360) % 360;
}

let activeExportBookmarksSnapshot: Array<{ title: string; pageIdx: number }> = [];

export function setActivePdfExportBookmarks(bookmarks: ReadonlyArray<{ title: string; pageIdx: number }>): void {
  activeExportBookmarksSnapshot = bookmarks.map((item) => ({ title: item.title, pageIdx: item.pageIdx }));
}

function buildEmbeddedPdfModelComment(
  pages: readonly PdfPageModel[],
  normRot: number,
  watermarkText: string,
  hideAnnotations: boolean
): string {
  const embeddedModel = {
    version: 1,
    rotationDeg: normRot,
    watermarkText,
    bookmarks: activeExportBookmarksSnapshot.length > 0 ? activeExportBookmarksSnapshot : undefined,
    pages: pages.map((pg) => ({
      sourcePageIndex: pg.sourcePageIndex,
      pageRotationDeg: pg.pageRotationDeg,
      pageTitle: pg.pageTitle,
      plainParagraphs: [...pg.plainParagraphs],
      tableRows: pg.tableRows.map((row) => [...row]),
      strokes: hideAnnotations ? [] : pg.strokes
    }))
  };
  return `%WO_MODEL_JSON:${encodeUtf8JsonToBase64(embeddedModel)}\n`;
}

function buildSingleModelPdf14Slices(
  pageItem: PdfPageModel,
  pageIdx: number,
  totalPages: number,
  normRot: number,
  watermarkOp: string,
  hideAnnotations: boolean,
  glyphHexSet: Set<string>,
  registerCustomAlphaGs?: (alpha: number) => string,
  allocImageXObj?: (url: string) => string | null
): string[] {
  const out: string[] = [];
  const a4Box = [0, 0, PDF_A4_WIDTH_PT, PDF_A4_HEIGHT_PT] as const;
  const visSize = resolvePdfVisualPageSizePt(a4Box, normRot);
  const annotMat = buildVisualA4ToPageUserSpaceMatrixOp(a4Box, normRot, visSize);
  const wrapAnnot = (ops: string): string => (!ops ? "" : annotMat ? `q\n${annotMat}\n${ops}\nQ` : ops);
  const slices = paginateLinesIntoPhysicalSlices(buildPageFullLines(pageItem));
  const regularStrokes = hideAnnotations ? [] : filterRegularOverlayStrokes(pageItem.strokes);
  const highlightStrokes = regularStrokes.filter((st) => st.tool === "highlight");
  const foregroundStrokes = regularStrokes.filter((st) => st.tool !== "highlight");
  const highlightOps = highlightStrokes.length > 0 ? wrapAnnot(serializePdfPageStrokesOps(highlightStrokes, glyphHexSet, DEFAULT_PDF_RES_NAMES, registerCustomAlphaGs, visSize)) : "";
  const foregroundOps = foregroundStrokes.length > 0 ? wrapAnnot(serializePdfPageStrokesOps(foregroundStrokes, glyphHexSet, DEFAULT_PDF_RES_NAMES, registerCustomAlphaGs, visSize)) : "";
  const decorOps = wrapAnnot(buildPageDecorAndImageBoxOps(pageItem, pageIdx, totalPages, visSize, DEFAULT_PDF_RES_NAMES, glyphHexSet, registerCustomAlphaGs ?? (() => "/GS1"), allocImageXObj ?? (() => null), hideAnnotations));
  const bgOp = buildBackgroundUnderlayPdfOp(pageItem, a4Box);
  slices.forEach((sliceLines, sliceIdx) => {
    const textOps = renderPdfPhysicalSliceOps(sliceLines, glyphHexSet);
    out.push([bgOp, watermarkOp, sliceIdx === 0 ? highlightOps : "", textOps, sliceIdx === 0 ? foregroundOps : "", sliceIdx === 0 ? decorOps : ""].filter(Boolean).join("\n"));
  });
  return out;
}

function buildPhysicalPageStreamsForPdf14(
  pages: readonly PdfPageModel[],
  normRot: number,
  watermarkOp: string,
  hideAnnotations: boolean,
  glyphHexSet: Set<string>,
  registerCustomAlphaGs?: (alpha: number) => string
): Array<{ streamBody: string; pageRot: number }> {
  const physicalStreams: Array<{ streamBody: string; pageRot: number }> = [];
  pages.forEach((pageItem, pageIdx) => {
    const effRot = resolvePageModelNormRot(pageItem, normRot);
    const slices = buildSingleModelPdf14Slices(pageItem, pageIdx, pages.length, effRot, watermarkOp, hideAnnotations, glyphHexSet, registerCustomAlphaGs);
    for (const streamBody of slices) physicalStreams.push({ streamBody, pageRot: effRot });
  });
  return physicalStreams;
}

function buildPdf14BaseObjects(cmapText: string, encoder: TextEncoder): string[] {
  return [
    "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
    "",
    "3 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj",
    "4 0 obj << /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UTF16-H /DescendantFonts [5 0 R] /ToUnicode 6 0 R >> endobj",
    "5 0 obj << /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 4 >> >> endobj",
    `6 0 obj << /Length ${encoder.encode(cmapText).length} >> stream\n${cmapText}\nendstream endobj`,
    "7 0 obj << /Type /ExtGState /CA 0.4 /ca 0.4 >> endobj"
  ];
}

function hasRichBinaryImageOrAcroForm(pages: readonly PdfPageModel[], hideAnnotations: boolean): boolean {
  if (hideAnnotations) return false;
  return pages.some((pg) =>
    (pg.strokes as PdfRichStrokeRecord[]).some(
      (st) => st.subVariant === "form_field" || (st.subVariant === "image_box" && /^data:image\/(?:png|jpeg|jpg);base64,/i.test(st.imageDataUrl ?? ""))
    )
  );
}

function encodePdfOutlineTitleHex(title: string): string {
  let hex = "FEFF";
  for (let i = 0; i < title.length; i += 1) {
    hex += title.charCodeAt(i).toString(16).toUpperCase().padStart(4, "0");
  }
  return `<${hex}>`;
}

function resolveStrokeAnnotSubtypeAndExtra(
  stroke: PdfStrokeRecord,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number
): { subtype: string; extra: string } {
  const quadStr = ` /QuadPoints [${minX} ${maxY} ${maxX} ${maxY} ${minX} ${minY} ${maxX} ${minY}]`;
  if (stroke.tool === "highlight") return { subtype: "/Highlight", extra: quadStr };
  if (stroke.tool === "underline") return { subtype: "/Underline", extra: quadStr };
  if (stroke.tool === "strikeout") return { subtype: "/StrikeOut", extra: quadStr };
  if (stroke.tool === "note") return { subtype: "/Text", extra: " /Name /Comment" };
  if (stroke.tool === "freetext") return { subtype: "/FreeText", extra: " /DA (/F1 11 Tf 0 0 0 rg)" };
  if (stroke.tool === "stamp") return { subtype: "/Stamp", extra: " /Name /Approved" };
  return { subtype: "/Ink", extra: "" };
}

function appendPageStrokeAnnotationSpecs(
  pg: PdfPageModel,
  pageObjId: number,
  hideAnnotations: boolean,
  allocId: () => number,
  specs: BinaryPdfObjectSpec[]
): string[] {
  if (hideAnnotations || pg.strokes.length === 0) return [];
  const refs: string[] = [];
  for (const stroke of pg.strokes) {
    if (stroke.points.length === 0) continue;
    const denomW = stroke.basisSideways ? PDF_CANVAS_HEIGHT_PX : PDF_CANVAS_WIDTH_PX;
    const denomH = stroke.basisSideways ? PDF_CANVAS_WIDTH_PX : PDF_CANVAS_HEIGHT_PX;
    const scaleX = PDF_A4_WIDTH_PT / denomW;
    const scaleY = PDF_A4_HEIGHT_PT / denomH;
    const xs = stroke.points.map((pt) => Number((pt.x * scaleX).toFixed(2)));
    const ys = stroke.points.map((pt) => Number((PDF_A4_HEIGHT_PT - pt.y * scaleY).toFixed(2)));
    const minX = Math.min(...xs);
    const maxX = Math.max(minX + 12, ...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(minY + 12, ...ys);
    const { subtype, extra } = resolveStrokeAnnotSubtypeAndExtra(stroke, minX, minY, maxX, maxY);
    const rgbExpr = parseHexColorToPdfRgb(stroke.colorHex, "1 0.85 0");
    const rawTxt = (stroke.freeText ?? stroke.labelText ?? "").trim();
    const contentPart = rawTxt ? ` /Contents ${encodePdfUtf16BeHex(rawTxt)}` : "";
    const annotId = allocId();
    specs.push({
      objId: annotId,
      dictInnerText: `/Type /Annot /Subtype ${subtype} /Rect [${minX} ${minY} ${maxX} ${maxY}] /P ${pageObjId} 0 R /C [${rgbExpr}] /F 4${extra}${contentPart}`
    });
    refs.push(`${annotId} 0 R`);
  }
  return refs;
}

function appendPdfOutlinesTreeSpecs(
  specs: BinaryPdfObjectSpec[],
  pageRefs: readonly string[],
  allocId: () => number
): string {
  if (activeExportBookmarksSnapshot.length === 0 || pageRefs.length === 0) return "";
  const rootId = allocId();
  const itemIds = activeExportBookmarksSnapshot.map(() => allocId());
  specs.push({
    objId: rootId,
    dictInnerText: `/Type /Outlines /First ${itemIds[0]} 0 R /Last ${itemIds[itemIds.length - 1]} 0 R /Count ${itemIds.length}`
  });
  activeExportBookmarksSnapshot.forEach((bm, idx) => {
    const targetRef = pageRefs[Math.max(0, Math.min(pageRefs.length - 1, bm.pageIdx))] ?? pageRefs[0];
    const prevPart = idx > 0 ? ` /Prev ${itemIds[idx - 1]} 0 R` : "";
    const nextPart = idx + 1 < itemIds.length ? ` /Next ${itemIds[idx + 1]} 0 R` : "";
    specs.push({
      objId: itemIds[idx],
      dictInnerText: `/Title ${encodePdfOutlineTitleHex(bm.title)} /Parent ${rootId} 0 R${prevPart}${nextPart} /Dest [${targetRef} /Fit]`
    });
  });
  return ` /Outlines ${rootId} 0 R /PageMode /UseOutlines`;
}

function appendRichPdf14CoreCatalogSpecs(
  specs: BinaryPdfObjectSpec[],
  pageRefs: readonly string[],
  rootFieldRefs: readonly string[],
  glyphHexSet: ReadonlySet<string>,
  encoder: TextEncoder,
  outlinesAttr = ""
): void {
  const acroRoot = rootFieldRefs.length > 0
    ? ` /AcroForm << /Fields [${rootFieldRefs.join(" ")}] /NeedAppearances true /DR << /Font << /Helv 3 0 R /WoF1 3 0 R /WoF2 4 0 R >> >> /DA (/Helv 12 Tf 0 0 0 rg) >>`
    : "";
  specs.push(
    { objId: 1, dictInnerText: `/Type /Catalog /Pages 2 0 R${acroRoot}${outlinesAttr}` },
    { objId: 2, dictInnerText: `/Type /Pages /Kids [${pageRefs.join(" ")}] /Count ${pageRefs.length}` },
    { objId: 3, dictInnerText: "/Type /Font /Subtype /Type1 /BaseFont /Helvetica" },
    { objId: 4, dictInnerText: "/Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UTF16-H /DescendantFonts [5 0 R] /ToUnicode 6 0 R" },
    { objId: 5, dictInnerText: "/Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 4 >>" },
    { objId: 6, dictInnerText: "", streamBytes: encoder.encode(buildPdfCodePointToUnicodeCMap(glyphHexSet)) },
    { objId: 7, dictInnerText: "/Type /ExtGState /CA 0.4 /ca 0.4" }
  );
}

function serializeBinaryRichPdf14Bytes(
  pages: readonly PdfPageModel[],
  normRot: number,
  watermarkText: string,
  hideAnnotations: boolean
): Uint8Array {
  const encoder = new TextEncoder();
  const glyphHexSet = new Set<string>(["0020"]);
  const alphaCatalog = collectCustomAlphaGsEntries(pages);
  const lookupGs = (alphaVal: number): string => alphaCatalog.get(Math.max(1, Math.min(99, Math.round(alphaVal * 100))))?.gsName ?? "/GS1";
  const watermarkOp = buildPdfWatermarkStreamOp(watermarkText, glyphHexSet);
  const specs: BinaryPdfObjectSpec[] = [];
  let nextObjId = 8;
  const allocId = (): number => nextObjId++;
  const extraGsRefs = Array.from(alphaCatalog.values(), (gsItem) => {
    const gsId = allocId();
    specs.push({ objId: gsId, dictInnerText: `/Type /ExtGState /CA ${gsItem.alphaVal} /ca ${gsItem.alphaVal}` });
    return `${gsItem.gsName} ${gsId} 0 R`;
  });
  const gsDictStr = ["/GS1 7 0 R", "/WoGS1 7 0 R", ...extraGsRefs].join(" ");
  const pageRefs: string[] = [];
  const rootFieldRefs: string[] = [];
  const a4Box = [0, 0, PDF_A4_WIDTH_PT, PDF_A4_HEIGHT_PT] as const;
  pages.forEach((pg, pgIdx) => {
    const pageRot = resolvePageModelNormRot(pg, normRot);
    const xobjRefs: string[] = [];
    const slices = buildSingleModelPdf14Slices(pg, pgIdx, pages.length, pageRot, watermarkOp, hideAnnotations, glyphHexSet, lookupGs, (url) => allocImageXObjectIntoSpecs(url, allocId, specs, xobjRefs));
    slices.forEach((streamBody, sliceIdx) => {
      const [pageObjId, contentObjId] = [allocId(), allocId()];
      pageRefs.push(`${pageObjId} 0 R`);
      const acro = sliceIdx === 0 ? buildPageAcroFormDelta(pg, pageObjId, true, a4Box, new Map(), 3, 4, glyphHexSet, allocId, encoder, new Set(), hideAnnotations) : { extraPageAnnotRefs: [], newRootFieldRefs: [], modifiedObjects: [] };
      specs.push(...acro.modifiedObjects);
      rootFieldRefs.push(...acro.newRootFieldRefs);
      const xobjBlock = xobjRefs.length > 0 && sliceIdx === 0 ? ` /XObject << ${xobjRefs.join(" ")} >>` : "";
      const strokeAnnotRefs = sliceIdx === 0 ? appendPageStrokeAnnotationSpecs(pg, pageObjId, hideAnnotations, allocId, specs) : [];
      const allAnnotRefs = [...acro.extraPageAnnotRefs, ...strokeAnnotRefs];
      const annotBlock = allAnnotRefs.length > 0 ? ` /Annots [${allAnnotRefs.join(" ")}]` : "";
      specs.push(
        { objId: pageObjId, dictInnerText: `/Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Rotate ${pageRot} /Contents ${contentObjId} 0 R${annotBlock} /Resources << /Font << /F1 3 0 R /F2 4 0 R /WoF1 3 0 R /WoF2 4 0 R >> /ExtGState << ${gsDictStr} >>${xobjBlock} >>` },
        { objId: contentObjId, dictInnerText: "", streamBytes: encoder.encode(streamBody) }
      );
    });
  });
  const outlinesAttr = appendPdfOutlinesTreeSpecs(specs, pageRefs, allocId);
  appendRichPdf14CoreCatalogSpecs(specs, pageRefs, rootFieldRefs, glyphHexSet, encoder, outlinesAttr);
  return assembleBinaryPdf14Document(specs, 1, buildEmbeddedPdfModelComment(pages, normRot, watermarkText, hideAnnotations));
}

export function serializePagesSubsetToPdf14Bytes(
  pages: readonly PdfPageModel[],
  rotationDeg: number,
  watermarkText = "",
  hideAnnotations = false,
  fallbackOriginalBytes?: Uint8Array
): Uint8Array {
  const normRot = ((rotationDeg % 360) + 360) % 360;
  const modelComment = buildEmbeddedPdfModelComment(pages, normRot, watermarkText, hideAnnotations);
  const nativeMerged = tryCloneAndMergeNativePdfPages(
    pages, fallbackOriginalBytes, normRot, watermarkText, hideAnnotations, modelComment,
    (pgItem, sink, lookupGs) => buildSingleModelPdf14Slices(pgItem, 0, pages.length, resolvePageModelNormRot(pgItem, normRot), buildPdfWatermarkStreamOp(watermarkText, sink), hideAnnotations, sink, lookupGs)
  );
  if (nativeMerged) return nativeMerged;
  if (hasRichBinaryImageOrAcroForm(pages, hideAnnotations)) {
    return serializeBinaryRichPdf14Bytes(pages, normRot, watermarkText, hideAnnotations);
  }
  const encoder = new TextEncoder();
  const glyphHexSet = new Set<string>(["0020"]);
  const alphaCatalog = collectCustomAlphaGsEntries(pages);
  const lookupGs = (alphaVal: number): string => alphaCatalog.get(Math.max(1, Math.min(99, Math.round(alphaVal * 100))))?.gsName ?? "/GS1";
  const watermarkOp = buildPdfWatermarkStreamOp(watermarkText, glyphHexSet);
  const physicalStreams = buildPhysicalPageStreamsForPdf14(pages, normRot, watermarkOp, hideAnnotations, glyphHexSet, lookupGs);
  const objects = buildPdf14BaseObjects(buildPdfCodePointToUnicodeCMap(glyphHexSet), encoder);
  let nextObjId = 8;
  const extraGsRefs: string[] = [];
  for (const gsItem of alphaCatalog.values()) {
    const gsId = nextObjId++;
    objects.push(`${gsId} 0 obj << /Type /ExtGState /CA ${gsItem.alphaVal} /ca ${gsItem.alphaVal} >> endobj`);
    extraGsRefs.push(`${gsItem.gsName} ${gsId} 0 R`);
  }
  const gsDictStr = ["/GS1 7 0 R", ...extraGsRefs].join(" ");
  const pageRefs: string[] = [];
  for (const sliceEntry of physicalStreams) {
    const pageObjId = nextObjId++;
    const contentObjId = nextObjId++;
    pageRefs.push(`${pageObjId} 0 R`);
    objects.push(
      `${pageObjId} 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Rotate ${sliceEntry.pageRot} /Contents ${contentObjId} 0 R /Resources << /Font << /F1 3 0 R /F2 4 0 R >> /ExtGState << ${gsDictStr} >> >> >> endobj`,
      `${contentObjId} 0 obj << /Length ${encoder.encode(sliceEntry.streamBody).length} >> stream\n${sliceEntry.streamBody}\nendstream endobj`
    );
  }
  objects[1] = `2 0 obj << /Type /Pages /Kids [${pageRefs.join(" ")}] /Count ${pageRefs.length} >> endobj`;
  return encodePdfObjectsWithXref(objects, encoder, modelComment);
}

function stripTransientDecorHtmlFromSignature(bodyHtml?: string): string | undefined {
  if (bodyHtml === undefined) return undefined;
  return bodyHtml
    .replace(/<header[^>]*data-pdf-header-footer="1"[\s\S]*?<\/header>/gi, "")
    .replace(/<footer[^>]*data-pdf-page-number="1"[\s\S]*?<\/footer>/gi, "")
    .replace(/<figure[^>]*data-pdf-image-box="1"[\s\S]*?<\/figure>/gi, "");
}

export function computePdfPageContentSignature(
  page: Pick<PdfPageModel, "pageTitle" | "plainParagraphs" | "tableRows" | "bodyHtml">
): string {
  return JSON.stringify({
    title: page.pageTitle,
    paras: page.plainParagraphs,
    rows: page.tableRows,
    html: stripTransientDecorHtmlFromSignature(page.bodyHtml)
  });
}

export function hasPdfPageStructureOrContentMutated(
  pages: readonly PdfPageModel[],
  expectedOriginalPageCount?: number
): boolean {
  if (
    expectedOriginalPageCount !== undefined &&
    expectedOriginalPageCount > 0 &&
    pages.length !== expectedOriginalPageCount
  ) {
    return true;
  }
  const hasTrackedSourceIndices = pages.some((item) => item.sourcePageIndex !== undefined);
  for (let i = 0; i < pages.length; i += 1) {
    const pg = pages[i]!;
    if (pg.presetKind === "blank") return true;
    if (hasTrackedSourceIndices && (pg.sourcePageIndex === undefined || pg.sourcePageIndex !== i)) return true;
    if (
      pg.initialContentSignature !== undefined &&
      computePdfPageContentSignature(pg) !== pg.initialContentSignature
    ) {
      return true;
    }
  }
  return false;
}

function readBalancedPdfDictBody(source: string, openOffset: number): { inner: string; endOffset: number } | null {
  if (source.slice(openOffset, openOffset + 2) !== "<<") return null;
  let depth = 0;
  let idx = openOffset;
  while (idx < source.length - 1) {
    const twoChars = source.slice(idx, idx + 2);
    if (twoChars === "<<") {
      depth += 1;
      idx += 2;
      continue;
    }
    if (twoChars === ">>") {
      depth -= 1;
      if (depth === 0) {
        return { inner: source.slice(openOffset + 2, idx), endOffset: idx + 2 };
      }
      idx += 2;
      continue;
    }
    idx += 1;
  }
  return null;
}

function extractBaseContentRefsFromPageDict(dictInner: string): string[] {
  const baseTagMatch = dictInner.match(/\/WoBaseContents\s*\[([^\]]*)\]/);
  if (baseTagMatch) {
    return Array.from(baseTagMatch[1]!.matchAll(/\d+\s+\d+\s+R/g), (item) => item[0]);
  }
  const arrayMatch = dictInner.match(/\/Contents\s*\[([^\]]*)\]/);
  if (arrayMatch) {
    return Array.from(arrayMatch[1]!.matchAll(/\d+\s+\d+\s+R/g), (item) => item[0]);
  }
  const singleMatch = dictInner.match(/\/Contents\s+(\d+\s+\d+\s+R)/);
  return singleMatch ? [singleMatch[1]!] : [];
}

function extractPdfKeySubDictOrIndirect(
  dictSource: string,
  pdfKeyName: string,
  objDictById: ReadonlyMap<number, string>
): { resolvedInner: string; remainingDict: string } | null {
  const inlineRegex = new RegExp(`${pdfKeyName}\\b(?![A-Za-z0-9_])\\s*<<`);
  const inlineHit = inlineRegex.exec(dictSource);
  if (inlineHit) {
    const openOffset = inlineHit.index + inlineHit[0].length - 2;
    const balanced = readBalancedPdfDictBody(dictSource, openOffset);
    if (balanced) {
      return {
        resolvedInner: balanced.inner.trim(),
        remainingDict: `${dictSource.slice(0, inlineHit.index)} ${dictSource.slice(balanced.endOffset)}`
      };
    }
  }
  const refRegex = new RegExp(`${pdfKeyName}\\b(?![A-Za-z0-9_])\\s+(\\d+)\\s+\\d+\\s+R`);
  const refHit = refRegex.exec(dictSource);
  if (refHit) {
    const targetId = Number.parseInt(refHit[1]!, 10);
    const resolvedInner = objDictById.get(targetId) ?? "";
    return {
      resolvedInner,
      remainingDict: `${dictSource.slice(0, refHit.index)} ${dictSource.slice(refHit.index + refHit[0].length)}`
    };
  }
  return null;
}

function resolveInheritedPageResourcesInner(
  pageDictInner: string,
  objDictById: ReadonlyMap<number, string>
): string {
  const ownRes = extractPdfKeySubDictOrIndirect(pageDictInner, "/Resources", objDictById);
  if (ownRes && ownRes.resolvedInner.trim() !== "") {
    return ownRes.resolvedInner.trim();
  }
  const visitedParents = new Set<number>();
  let currentDict = pageDictInner;
  for (let depth = 0; depth < 16; depth += 1) {
    const parentMatch = currentDict.match(/\/Parent\s+(\d+)\s+\d+\s+R/);
    if (!parentMatch) break;
    const parentId = Number.parseInt(parentMatch[1]!, 10);
    if (!Number.isFinite(parentId) || visitedParents.has(parentId)) break;
    visitedParents.add(parentId);
    const parentDict = objDictById.get(parentId);
    if (!parentDict) break;
    const parentRes = extractPdfKeySubDictOrIndirect(parentDict, "/Resources", objDictById);
    if (parentRes && parentRes.resolvedInner.trim() !== "") {
      return parentRes.resolvedInner.trim();
    }
    currentDict = parentDict;
  }
  return "";
}

function resolveEffectiveOrigPageRotateDeg(
  pageDictInner: string,
  objDictById: ReadonlyMap<number, string>
): number {
  const ownRotMatch = pageDictInner.match(/\/Rotate\s+(-?\d+)/);
  if (ownRotMatch) {
    return Number.parseInt(ownRotMatch[1]!, 10) || 0;
  }
  const visitedParents = new Set<number>();
  let currentDict = pageDictInner;
  for (let depth = 0; depth < 16; depth += 1) {
    const parentMatch = currentDict.match(/\/Parent\s+(\d+)\s+\d+\s+R/);
    if (!parentMatch) break;
    const parentId = Number.parseInt(parentMatch[1]!, 10);
    if (!Number.isFinite(parentId) || visitedParents.has(parentId)) break;
    visitedParents.add(parentId);
    const parentDict = objDictById.get(parentId);
    if (!parentDict) break;
    const parentRot = parentDict.match(/\/Rotate\s+(-?\d+)/);
    if (parentRot) return Number.parseInt(parentRot[1]!, 10) || 0;
    currentDict = parentDict;
  }
  return 0;
}

function buildMergedIncrementalResourcesBlock(
  origDictInner: string,
  objDictById: ReadonlyMap<number, string>,
  f1ObjId: number,
  f2ObjId: number,
  gsObjId: number,
  extraGsRefs: readonly string[] = []
): string {
  const baseResInner = resolveInheritedPageResourcesInner(origDictInner, objDictById);
  const fontExtracted = extractPdfKeySubDictOrIndirect(baseResInner, "/Font", objDictById);
  const afterFont = fontExtracted ? fontExtracted.remainingDict : baseResInner;
  const gsExtracted = extractPdfKeySubDictOrIndirect(afterFont, "/ExtGState", objDictById);
  const preservedOtherEntries = (gsExtracted ? gsExtracted.remainingDict : afterFont).replace(/\s+/g, " ").trim();

  const cleanOrigFonts = (fontExtracted?.resolvedInner ?? "")
    .replace(/\/WoF1\s+\d+\s+\d+\s+R/g, "")
    .replace(/\/WoF2\s+\d+\s+\d+\s+R/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const cleanOrigGs = (gsExtracted?.resolvedInner ?? "")
    .replace(/\/WoGS(?:1|a\d+)\s+\d+\s+\d+\s+R/g, "")
    .replace(/\s+/g, " ")
    .trim();

  const mergedFontInner = [cleanOrigFonts, `/WoF1 ${f1ObjId} 0 R /WoF2 ${f2ObjId} 0 R`].filter(Boolean).join(" ");
  const mergedGsInner = [cleanOrigGs, `/WoGS1 ${gsObjId} 0 R`, ...extraGsRefs].filter(Boolean).join(" ");
  const otherPrefix = preservedOtherEntries ? `${preservedOtherEntries} ` : "";
  return `/Resources << ${otherPrefix}/Font << ${mergedFontInner} >> /ExtGState << ${mergedGsInner} >> >>`;
}

export function buildUpdatedIncrementalPageDict(
  origDictInner: string,
  rotationDeltaDeg: number,
  newAnnotStreamObjId: number,
  f1ObjId: number,
  f2ObjId: number,
  gsObjId: number,
  objDictById: ReadonlyMap<number, string> = new Map(),
  extraGsRefs: readonly string[] = []
): string {
  const baseRefs = extractBaseContentRefsFromPageDict(origDictInner);
  const allContentRefs = [...baseRefs, `${newAnnotStreamObjId} 0 R`].join(" ");
  const origPageRot = resolveEffectiveOrigPageRotateDeg(origDictInner, objDictById);
  const combinedRot = (((origPageRot + rotationDeltaDeg) % 360) + 360) % 360;
  const mergedResources = buildMergedIncrementalResourcesBlock(origDictInner, objDictById, f1ObjId, f2ObjId, gsObjId, extraGsRefs);

  let cleaned = origDictInner
    .replace(/\/WoBaseContents\s*\[[^\]]*\]/g, "")
    .replace(/\/Contents\s*(?:\[[^\]]*\]|\d+\s+\d+\s+R)/g, "")
    .replace(/\/Rotate\s+-?\d+/g, "")
    .replace(/\/WoIncrementalAnnotations\s+(?:true|false)/g, "");
  const strippedRes = extractPdfKeySubDictOrIndirect(cleaned, "/Resources", objDictById);
  if (strippedRes) cleaned = strippedRes.remainingDict;

  const baseTagStr = baseRefs.length > 0 ? ` /WoBaseContents [${baseRefs.join(" ")}]` : "";
  return `<< ${cleaned.replace(/\s+/g, " ").trim()} /Rotate ${combinedRot} /WoIncrementalAnnotations true /Contents [${allContentRefs}]${baseTagStr} ${mergedResources} >>`;
}

export function exportIncrementalAnnotatedPdfBytes(
  originalPdfBytes: Uint8Array,
  pages: readonly PdfPageModel[],
  rotationDeltaDeg: number,
  watermarkText = "",
  hideAnnotations = false,
  effectiveVisualRotDeg?: number
): Uint8Array {
  const normDelta = ((rotationDeltaDeg % 360) + 360) % 360;
  const tailInfo = inspectPdfForIncrementalSave(originalPdfBytes);
  const firstOrigRot = tailInfo?.pageObjects[0]
    ? resolveEffectiveOrigPageRotateDeg(tailInfo.pageObjects[0].dictInner, tailInfo.objDictById)
    : 0;
  const visualRotForComment = effectiveVisualRotDeg ?? (((firstOrigRot + normDelta) % 360 + 360) % 360);
  const modelComment = buildEmbeddedPdfModelComment(pages, visualRotForComment, watermarkText, hideAnnotations);

  const losslessIncremental = tryExportLosslessSameSourceIncrementalPdf(
    originalPdfBytes,
    pages,
    normDelta,
    watermarkText,
    hideAnnotations,
    modelComment
  );
  if (losslessIncremental) return losslessIncremental;

  const multiSourceMerged = tryCloneAndMergeNativePdfPages(
    pages,
    originalPdfBytes,
    visualRotForComment,
    watermarkText,
    hideAnnotations,
    modelComment,
    (pgItem, sink, lookupGs) =>
      buildSingleModelPdf14Slices(
        pgItem, 0, pages.length, visualRotForComment, buildPdfWatermarkStreamOp(watermarkText, sink), hideAnnotations, sink, lookupGs
      )
  );
  if (multiSourceMerged) return multiSourceMerged;

  return serializePagesSubsetToPdf14Bytes(pages, visualRotForComment, watermarkText, hideAnnotations);
}

function appendParsedRangeToken(token: string, maxPage: number, seenSet: Set<number>, outList: number[]): void {
  const dashParts = token.split("-").map((part) => part.trim());
  if (dashParts.length === 1) {
    const singleNo = Number.parseInt(dashParts[0], 10);
    if (Number.isFinite(singleNo) && singleNo >= 1 && singleNo <= maxPage && !seenSet.has(singleNo)) {
      seenSet.add(singleNo);
      outList.push(singleNo);
    }
    return;
  }
  if (dashParts.length === 2) {
    const startNo = Number.parseInt(dashParts[0], 10);
    const endNo = Number.parseInt(dashParts[1], 10);
    if (!Number.isFinite(startNo) || !Number.isFinite(endNo)) return;
    const lowPage = Math.max(1, Math.min(startNo, endNo));
    const highPage = Math.min(maxPage, Math.max(startNo, endNo));
    for (let i = lowPage; i <= highPage; i += 1) {
      if (!seenSet.has(i)) {
        seenSet.add(i);
        outList.push(i);
      }
    }
  }
}

export function parsePageRangeSpec(spec: string, maxPage: number): number[] {
  const safeMax = Math.max(0, Math.trunc(maxPage));
  if (safeMax === 0) return [];
  const rawTokens = spec.split(/[,;，；、]+/).map((seg) => seg.trim()).filter(Boolean);
  const seenSet = new Set<number>();
  const outList: number[] = [];
  for (const token of rawTokens) {
    appendParsedRangeToken(token, safeMax, seenSet, outList);
  }
  return outList;
}

function escapeSvgXmlText(rawText: string): string {
  return rawText
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function tryAcquireCanvas2dContext(
  widthPx: number,
  heightPx: number
): { canvasEl: HTMLCanvasElement; ctx2d: CanvasRenderingContext2D } | null {
  if (typeof document === "undefined") return null;
  const canvasEl = document.createElement("canvas");
  canvasEl.width = widthPx;
  canvasEl.height = heightPx;
  if (typeof canvasEl.getContext !== "function" || typeof canvasEl.toDataURL !== "function") {
    return null;
  }
  const ctx2d = canvasEl.getContext("2d");
  if (!ctx2d || typeof ctx2d.fillRect !== "function" || typeof ctx2d.fillText !== "function") {
    return null;
  }
  return { canvasEl, ctx2d };
}

function drawPdfTableGridOnCanvas2d(
  ctx2d: CanvasRenderingContext2D,
  tableRows: readonly string[][],
  startY: number
): void {
  if (tableRows.length === 0) return;
  const colCount = Math.max(1, ...tableRows.map((row) => row.length));
  const tableWidth = PDF_CANVAS_WIDTH_PX - 96;
  const cellWidth = tableWidth / colCount;
  const rowHeight = 28;
  tableRows.slice(0, 10).forEach((rowCells, rowIdx) => {
    const topY = startY + rowIdx * rowHeight;
    if (rowIdx === 0) {
      ctx2d.fillStyle = "#f1f5f9";
      ctx2d.fillRect(48, topY, tableWidth, rowHeight);
    }
    rowCells.forEach((cellVal, colIdx) => {
      const leftX = 48 + colIdx * cellWidth;
      ctx2d.strokeStyle = "#cbd5e1";
      ctx2d.lineWidth = 1;
      ctx2d.strokeRect(leftX, topY, cellWidth, rowHeight);
      ctx2d.fillStyle = "#1e293b";
      ctx2d.font = rowIdx === 0 ? "bold 12px sans-serif" : "12px sans-serif";
      ctx2d.fillText(cellVal, leftX + 6, topY + 18);
    });
  });
}

function drawPdfWatermarkOnCanvas2d(ctx2d: CanvasRenderingContext2D, watermarkText: string): void {
  const trimmed = watermarkText.trim();
  if (!trimmed) return;
  ctx2d.save();
  ctx2d.translate(PDF_CANVAS_WIDTH_PX / 2, PDF_CANVAS_HEIGHT_PX / 2);
  ctx2d.rotate(-0.56);
  ctx2d.fillStyle = "rgba(148, 163, 184, 0.28)";
  ctx2d.font = "bold 46px sans-serif";
  ctx2d.textAlign = "center";
  ctx2d.fillText(trimmed, 0, 0);
  ctx2d.restore();
}

function drawPdfStrokeMarkupOnCanvas2d(ctx2d: CanvasRenderingContext2D, strokeItem: PdfStrokeRecord): boolean {
  const p0 = strokeItem.points[0];
  const pLast = strokeItem.points[strokeItem.points.length - 1];
  if (strokeItem.tool === "highlight" || strokeItem.tool === "underline" || strokeItem.tool === "strikeout") {
    ctx2d.strokeStyle =
      strokeItem.tool === "highlight"
        ? "rgba(250, 204, 21, 0.45)"
        : strokeItem.tool === "underline"
          ? "#16a34a"
          : "#dc2626";
    ctx2d.lineWidth = strokeItem.tool === "highlight" ? 18 : 2;
    const offsetY = strokeItem.tool === "underline" ? 7 : 0;
    ctx2d.beginPath();
    ctx2d.moveTo(p0.x, p0.y + offsetY);
    ctx2d.lineTo(pLast.x, p0.y + offsetY);
    ctx2d.stroke();
    return true;
  }
  if (strokeItem.tool === "rect") {
    ctx2d.strokeStyle = "#d93026";
    ctx2d.lineWidth = 2.5;
    ctx2d.strokeRect(p0.x, p0.y, pLast.x - p0.x, pLast.y - p0.y);
    return true;
  }
  if (strokeItem.tool === "graffiti") {
    ctx2d.strokeStyle = "#ef4444";
    ctx2d.lineWidth = 2.5;
    ctx2d.beginPath();
    strokeItem.points.forEach((pt, idx) => (idx === 0 ? ctx2d.moveTo(pt.x, pt.y) : ctx2d.lineTo(pt.x, pt.y)));
    ctx2d.stroke();
    return true;
  }
  return false;
}

function drawPdfStrokeLabelOnCanvas2d(ctx2d: CanvasRenderingContext2D, strokeItem: PdfStrokeRecord): void {
  const anchor = strokeItem.points[0];
  if (strokeItem.tool === "freetext") {
    const txt = strokeItem.freeText ?? strokeItem.labelText ?? "";
    const pxSize = Math.round((strokeItem.fontSizePt ?? DEFAULT_FREETEXT_FONT_PT) * 1.33);
    ctx2d.fillStyle = strokeItem.colorHex || "#1e293b";
    ctx2d.font = `${pxSize}px sans-serif`;
    ctx2d.textAlign = "left";
    ctx2d.fillText(txt, anchor.x, anchor.y);
    return;
  }
  if (strokeItem.tool === "stamp") {
    const label = strokeItem.labelText || t("pdf.annot.verifyStamp");
    ctx2d.strokeStyle = "#d93026";
    ctx2d.fillStyle = "#d93026";
    ctx2d.lineWidth = 2.5;
    ctx2d.strokeRect(anchor.x - 62, anchor.y - 22, 124, 44);
    ctx2d.font = "bold 14px sans-serif";
    ctx2d.textAlign = "center";
    ctx2d.fillText(label, anchor.x, anchor.y + 5);
    return;
  }
  const textVal = strokeItem.labelText || (isEnglishLocale() ? "Comment" : "批注");
  ctx2d.fillStyle = strokeItem.tool === "signature" ? "#1e3a8a" : "#854d0e";
  ctx2d.font = strokeItem.tool === "signature" ? "italic 22px serif" : "12px sans-serif";
  ctx2d.textAlign = "left";
  ctx2d.fillText(textVal, anchor.x, anchor.y);
}

function drawPdfPageCardOnCanvas2d(
  ctx2d: CanvasRenderingContext2D,
  pageModel: PdfPageModel,
  watermarkText: string
): void {
  ctx2d.fillStyle = "#ffffff";
  ctx2d.fillRect(0, 0, PDF_CANVAS_WIDTH_PX, PDF_CANVAS_HEIGHT_PX);
  drawPdfWatermarkOnCanvas2d(ctx2d, watermarkText);
  ctx2d.fillStyle = "#d93026";
  ctx2d.font = "bold 18px sans-serif";
  ctx2d.textAlign = "left";
  ctx2d.fillText(pageModel.pageTitle || "PDF Page", 48, 60);
  ctx2d.strokeStyle = "#d93026";
  ctx2d.lineWidth = 2;
  ctx2d.beginPath();
  ctx2d.moveTo(48, 74);
  ctx2d.lineTo(PDF_CANVAS_WIDTH_PX - 48, 74);
  ctx2d.stroke();
  ctx2d.fillStyle = "#1e293b";
  ctx2d.font = "14px sans-serif";
  pageModel.plainParagraphs.slice(0, 12).forEach((paraText, idx) => {
    ctx2d.fillText(paraText, 48, 112 + idx * 26);
  });
  const tableStartY = 124 + Math.min(12, pageModel.plainParagraphs.length) * 26;
  drawPdfTableGridOnCanvas2d(ctx2d, pageModel.tableRows, tableStartY);
}

function drawPdfStrokesUprightOnCanvas2d(
  ctx2d: CanvasRenderingContext2D,
  strokes: readonly PdfStrokeRecord[],
  outW: number,
  outH: number
): void {
  if (strokes.length === 0) return;
  for (const strokeItem of strokes) {
    if (strokeItem.points.length === 0) continue;
    const baseW = strokeItem.basisSideways ? PDF_CANVAS_HEIGHT_PX : PDF_CANVAS_WIDTH_PX;
    const baseH = strokeItem.basisSideways ? PDF_CANVAS_WIDTH_PX : PDF_CANVAS_HEIGHT_PX;
    ctx2d.save();
    if (typeof ctx2d.scale === "function" && (outW !== baseW || outH !== baseH)) {
      ctx2d.scale(outW / baseW, outH / baseH);
    }
    if (!drawPdfStrokeMarkupOnCanvas2d(ctx2d, strokeItem)) {
      drawPdfStrokeLabelOnCanvas2d(ctx2d, strokeItem);
    }
    ctx2d.restore();
  }
}

function buildSvgTableMarkup(tableRows: readonly string[][], startY: number): string {
  if (tableRows.length === 0) return "";
  const colCount = Math.max(1, ...tableRows.map((row) => row.length));
  const tableWidth = PDF_CANVAS_WIDTH_PX - 96;
  const cellWidth = Math.round(tableWidth / colCount);
  const rowHeight = 28;
  const nodes: string[] = [];
  tableRows.slice(0, 10).forEach((rowCells, rowIdx) => {
    const topY = startY + rowIdx * rowHeight;
    rowCells.forEach((cellVal, colIdx) => {
      const leftX = 48 + colIdx * cellWidth;
      const fillAttr = rowIdx === 0 ? "#f1f5f9" : "#ffffff";
      nodes.push(
        `<rect x="${leftX}" y="${topY}" width="${cellWidth}" height="${rowHeight}" fill="${fillAttr}" stroke="#cbd5e1" stroke-width="1"/>`,
        `<text x="${leftX + 6}" y="${topY + 18}" font-size="12" fill="#1e293b">${escapeSvgXmlText(cellVal)}</text>`
      );
    });
  });
  return nodes.join("");
}

function buildSvgStrokesMarkup(strokes: readonly PdfStrokeRecord[]): string {
  const parts: string[] = [];
  for (const strokeItem of strokes) {
    if (strokeItem.points.length === 0) continue;
    const p0 = strokeItem.points[0];
    const pLast = strokeItem.points[strokeItem.points.length - 1];
    if (strokeItem.tool === "highlight" || strokeItem.tool === "underline" || strokeItem.tool === "strikeout") {
      const color = strokeItem.tool === "highlight" ? "#facc15" : strokeItem.tool === "underline" ? "#16a34a" : "#dc2626";
      const width = strokeItem.tool === "highlight" ? 16 : 2;
      const lineY = strokeItem.tool === "underline" ? p0.y + 7 : p0.y;
      parts.push(`<line x1="${p0.x}" y1="${lineY}" x2="${pLast.x}" y2="${lineY}" stroke="${color}" stroke-width="${width}" opacity="0.7"/>`);
    } else if (strokeItem.tool === "rect") {
      const rectX = Math.min(p0.x, pLast.x);
      const rectY = Math.min(p0.y, pLast.y);
      parts.push(`<rect x="${rectX}" y="${rectY}" width="${Math.abs(pLast.x - p0.x)}" height="${Math.abs(pLast.y - p0.y)}" fill="none" stroke="#d93026" stroke-width="2"/>`);
    } else if (strokeItem.tool === "graffiti") {
      const polyPts = strokeItem.points.map((pt) => `${pt.x},${pt.y}`).join(" ");
      parts.push(`<polyline points="${polyPts}" fill="none" stroke="#ef4444" stroke-width="2"/>`);
    } else {
      const textVal = strokeItem.freeText ?? strokeItem.labelText ?? strokeItem.tool;
      const fillHex = strokeItem.colorHex || "#1e293b";
      parts.push(`<text x="${p0.x}" y="${p0.y}" font-size="${strokeItem.fontSizePt ?? 13}" fill="${escapeSvgXmlText(fillHex)}">${escapeSvgXmlText(textVal)}</text>`);
    }
  }
  return parts.join("");
}

function buildDeterministicPdfPageSvgDataUrl(
  pageModel: PdfPageModel,
  normRot: number,
  watermarkText: string
): string {
  const isSideways = normRot === 90 || normRot === 270;
  const outW = isSideways ? PDF_CANVAS_HEIGHT_PX : PDF_CANVAS_WIDTH_PX;
  const outH = isSideways ? PDF_CANVAS_WIDTH_PX : PDF_CANVAS_HEIGHT_PX;
  const paraNodes = pageModel.plainParagraphs
    .slice(0, 12)
    .map((para, idx) => `<text x="48" y="${112 + idx * 26}" font-size="14" fill="#1e293b">${escapeSvgXmlText(para)}</text>`)
    .join("");
  const tableStartY = 124 + Math.min(12, pageModel.plainParagraphs.length) * 26;
  const wmMarkup = watermarkText.trim()
    ? `<text x="397" y="561" font-size="44" fill="#94a3b8" opacity="0.32" text-anchor="middle" transform="rotate(-32 397 561)">${escapeSvgXmlText(watermarkText.trim())}</text>`
    : "";
  const transformAttr = normRot === 0 ? "" : ` transform="translate(${outW / 2} ${outH / 2}) rotate(${normRot}) translate(-397 -561)"`;
  const portraitStrokes = pageModel.strokes.filter((stItem) => !stItem.basisSideways);
  const sidewaysStrokes = pageModel.strokes.filter((stItem) => Boolean(stItem.basisSideways));
  const portraitScaleAttr = `${(outW / PDF_CANVAS_WIDTH_PX).toFixed(5)} ${(outH / PDF_CANVAS_HEIGHT_PX).toFixed(5)}`;
  const sidewaysScaleAttr = `${(outW / PDF_CANVAS_HEIGHT_PX).toFixed(5)} ${(outH / PDF_CANVAS_WIDTH_PX).toFixed(5)}`;
  const portraitGroup = portraitStrokes.length > 0 ? `<g transform="scale(${portraitScaleAttr})">${buildSvgStrokesMarkup(portraitStrokes)}</g>` : "";
  const sidewaysGroup = sidewaysStrokes.length > 0 ? `<g transform="scale(${sidewaysScaleAttr})">${buildSvgStrokesMarkup(sidewaysStrokes)}</g>` : "";
  const svgRaw = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${outW}" height="${outH}" viewBox="0 0 ${outW} ${outH}">`,
    `<g${transformAttr}>`,
    `<rect x="0" y="0" width="794" height="1123" fill="#ffffff"/>`,
    wmMarkup,
    `<text x="48" y="60" font-size="18" font-weight="bold" fill="#d93026">${escapeSvgXmlText(pageModel.pageTitle || "PDF Page")}</text>`,
    `<line x1="48" y1="74" x2="746" y2="74" stroke="#d93026" stroke-width="2"/>`,
    paraNodes,
    buildSvgTableMarkup(pageModel.tableRows, tableStartY),
    `</g>`,
    portraitGroup,
    sidewaysGroup,
    `</svg>`
  ].join("");
  const safePayload = svgRaw.replace(/%/g, "%25").replace(/#/g, "%23");
  return `data:image/svg+xml;utf8,${safePayload}`;
}

export function renderPdfPageToImageDataUrl(
  pageModel: PdfPageModel,
  rotationDeg = 0,
  watermarkText = ""
): string {
  const normRot = ((rotationDeg % 360) + 360) % 360;
  const isSideways = normRot === 90 || normRot === 270;
  const outW = isSideways ? PDF_CANVAS_HEIGHT_PX : PDF_CANVAS_WIDTH_PX;
  const outH = isSideways ? PDF_CANVAS_WIDTH_PX : PDF_CANVAS_HEIGHT_PX;
  const acquired = tryAcquireCanvas2dContext(outW, outH);
  if (acquired) {
    const { canvasEl, ctx2d } = acquired;
    ctx2d.save();
    if (normRot !== 0 && typeof ctx2d.translate === "function" && typeof ctx2d.rotate === "function") {
      ctx2d.translate(outW / 2, outH / 2);
      ctx2d.rotate((normRot * Math.PI) / 180);
      ctx2d.translate(-PDF_CANVAS_WIDTH_PX / 2, -PDF_CANVAS_HEIGHT_PX / 2);
    }
    drawPdfPageCardOnCanvas2d(ctx2d, pageModel, watermarkText);
    ctx2d.restore();
    drawPdfStrokesUprightOnCanvas2d(ctx2d, pageModel.strokes, outW, outH);
    const pngUrl = canvasEl.toDataURL("image/png");
    if (pngUrl.startsWith("data:image/png")) {
      return pngUrl;
    }
  }
  return buildDeterministicPdfPageSvgDataUrl(pageModel, normRot, watermarkText);
}

function resolveLocalizedStrokeToolLabel(toolKind: PdfStrokeToolKind, isEn: boolean): string {
  const labelsEn: Record<PdfStrokeToolKind, string> = {
    highlight: "Highlight",
    underline: "Underline",
    strikeout: "Strikeout",
    rect: "Rectangle",
    graffiti: "Freehand Ink",
    stamp: "Stamp",
    signature: "E-Signature",
    note: "Comment Note",
    freetext: "Free Text"
  };
  const labelsZh: Record<PdfStrokeToolKind, string> = {
    highlight: "高亮",
    underline: "下划线",
    strikeout: "删除线",
    rect: "矩形框",
    graffiti: "涂鸦墨迹",
    stamp: "印章",
    signature: "电子签名",
    note: "文本批注",
    freetext: "自由文字"
  };
  return isEn ? labelsEn[toolKind] : labelsZh[toolKind];
}

function resolveStrokeDisplaySummaryText(strokeItem: PdfStrokeRecord, isEn: boolean): string {
  if (strokeItem.tool === "freetext") {
    return strokeItem.freeText ?? strokeItem.labelText ?? (isEn ? "Free Text" : "自由文字");
  }
  if (strokeItem.isDefaultLabel) {
    if (strokeItem.tool === "stamp") return isEn ? "Verified" : "已核验";
    if (strokeItem.tool === "signature") return isEn ? "Approved" : "已签批";
  }
  if (strokeItem.noteTimeText) {
    return isEn ? `Comment (${strokeItem.noteTimeText})` : `批注 (${strokeItem.noteTimeText})`;
  }
  if (strokeItem.labelText && (!isEn || !/[\u4e00-\u9fff]/.test(strokeItem.labelText))) {
    return strokeItem.labelText;
  }
  return isEn
    ? `${strokeItem.points.length} stroke point(s)`
    : `${strokeItem.points.length} 个轨迹采样点`;
}

export function buildPdfAnnotationsMarkdownReport(pages: readonly PdfPageModel[]): string {
  const isEn = isEnglishLocale();
  const totalAnnotations = pages.reduce((acc, pg) => acc + pg.strokes.length, 0);
  const headerLines = isEn
    ? [
        "# PDF Annotations Summary",
        "",
        `- Total Pages: ${pages.length}`,
        `- Total Annotations: ${totalAnnotations}`,
        ""
      ]
    : [
        "# PDF 批注汇总报告",
        "",
        `- 总页数：${pages.length}`,
        `- 批注总数：${totalAnnotations}`,
        ""
      ];
  const sectionLines: string[] = [...headerLines];
  pages.forEach((pageItem, pageIdx) => {
    const fallbackTitle = isEn ? `Page ${pageIdx + 1}` : `第 ${pageIdx + 1} 页`;
    const rawTitle = pageItem.pageTitle || fallbackTitle;
    const cleanTitle = isEn && /[\u4e00-\u9fff]/.test(rawTitle) ? fallbackTitle : rawTitle;
    sectionLines.push(`## P.${pageIdx + 1} - ${cleanTitle}`);
    if (pageItem.strokes.length === 0) {
      sectionLines.push(isEn ? "_No annotations on this page._" : "_本页暂无批注。_", "");
      return;
    }
    pageItem.strokes.forEach((strokeItem, strokeIdx) => {
      const pt0 = strokeItem.points[0] ?? { x: 0, y: 0 };
      const ptLast = strokeItem.points[strokeItem.points.length - 1] ?? pt0;
      const coordText = strokeItem.points.length > 1
        ? `(${Math.round(pt0.x)}, ${Math.round(pt0.y)}) -> (${Math.round(ptLast.x)}, ${Math.round(ptLast.y)})`
        : `(${Math.round(pt0.x)}, ${Math.round(pt0.y)})`;
      const toolName = resolveLocalizedStrokeToolLabel(strokeItem.tool, isEn);
      const summary = resolveStrokeDisplaySummaryText(strokeItem, isEn);
      sectionLines.push(`${strokeIdx + 1}. **[${toolName}]** @ ${coordText} — ${summary}`);
    });
    sectionLines.push("");
  });
  return sectionLines.join("\n").trimEnd() + "\n";
}

function escapeModelHtml(raw: string): string {
  return raw.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function buildExtractedModelTableHtml(tableRows: readonly string[][]): string {
  if (tableRows.length === 0) return "";
  const trList = tableRows
    .map((cells, rIdx) => {
      const tag = rIdx === 0 ? "th" : "td";
      const bg = rIdx === 0 ? "background:#f2f4f8;text-align:left;" : "";
      const tdMarkup = cells
        .map((val) => `<${tag} style="border:1px solid #cfd6e2;padding:6px 8px;${bg}">${escapeModelHtml(val)}</${tag}>`)
        .join("");
      return `<tr>${tdMarkup}</tr>`;
    })
    .join("");
  return `<table style="width:100%;border-collapse:collapse;margin-top:14px;font-size:12px;"><tbody>${trList}</tbody></table>`;
}

export function cloneExtractedPdfStrokeRecord(rawStroke: ExtractedPdfStrokeData): PdfStrokeRecord {
  const extraBag = rawStroke as unknown as Record<string, unknown>;
  return {
    ...extraBag,
    tool: rawStroke.tool as PdfStrokeToolKind,
    points: (rawStroke.points ?? []).map((pt) => ({ x: pt.x, y: pt.y }))
  } as PdfStrokeRecord;
}

export function convertExtractedPagesToModels(
  extractedPages: readonly ExtractedPdfPageData[]
): PdfPageModel[] {
  return extractedPages.map((pg, idx) => {
    const cleanParas = pg.rawParagraphs ?? pg.paragraphs;
    const headingMarkup = pg.title.trim() ? `<h2 style="margin-bottom:10px;">${escapeModelHtml(pg.title)}</h2>` : "";
    const paraHtml = cleanParas
      .filter((ln) => ln.trim().length > 0)
      .map((ln) => `<p style="margin:6px 0;line-height:1.65;">${escapeModelHtml(ln)}</p>`)
      .join("");
    const tableHtml = buildExtractedModelTableHtml(pg.tableRows);
    const restoredStrokes: PdfStrokeRecord[] = (pg.strokes ?? []).map((st) => cloneExtractedPdfStrokeRecord(st));
    const combinedBody = `${headingMarkup}${paraHtml}${tableHtml}`;
    const model: PdfPageModel = {
      sourcePageIndex: pg.sourcePageIndex ?? idx,
      sourceDocId: pg.sourceDocId,
      ...(pg.rotationDeg !== undefined ? { pageRotationDeg: ((pg.rotationDeg % 360) + 360) % 360 } : {}),
      ...(pg.importedOrigAnnotObjIds ? { importedOrigAnnotObjIds: [...pg.importedOrigAnnotObjIds] } : {}),
      pageTitle: pg.title,
      plainParagraphs: [...cleanParas],
      tableRows: pg.tableRows.map((row) => [...row]),
      strokes: restoredStrokes,
      bodyHtml: combinedBody || '<div class="wo-pdf-blank-body" style="min-height:240px;"></div>'
    };
    model.initialContentSignature = computePdfPageContentSignature(model);
    attachNonEnumerableExternalBytes(model, pg.externalSourcePdfBytes);
    return model;
  });
}

function createModalBackdropAndCard(modalId: string, headingText: string): {
  backdrop: HTMLElement;
  cardBox: HTMLElement;
} {
  document.getElementById(modalId)?.remove();
  const backdrop = document.createElement("div");
  backdrop.id = modalId;
  backdrop.className = "wo-modal-backdrop";
  backdrop.style.zIndex = "10040";
  const cardBox = document.createElement("div");
  cardBox.className = "wo-modal-dialog";
  cardBox.style.cssText = "width:400px;border-radius:10px;padding:18px;";
  const titleEl = document.createElement("div");
  titleEl.style.cssText = "font-weight:700;font-size:14px;margin-bottom:10px;color:var(--text-primary);";
  titleEl.textContent = headingText;
  cardBox.appendChild(titleEl);
  backdrop.appendChild(cardBox);
  return { backdrop, cardBox };
}

export function openPdfPageRangeExtractModal(
  maxPage: number,
  modeLabel: "extract" | "split",
  onConfirmPages: (pages1Based: number[]) => void
): void {
  if (typeof document === "undefined") return;
  const isEn = isEnglishLocale();
  const heading = modeLabel === "split"
    ? (isEn ? "Split PDF by Page Range" : "按页码范围拆分 PDF")
    : (isEn ? "Extract PDF Pages" : "提取指定 PDF 页面");
  const { backdrop, cardBox } = createModalBackdropAndCard(PDF_RANGE_MODAL_ID, heading);
  const inputEl = document.createElement("input");
  inputEl.type = "text";
  inputEl.dataset.pdfRangeInput = "1";
  inputEl.value = maxPage > 1 ? `1-${maxPage}` : "1";
  inputEl.placeholder = isEn ? "e.g. 1, 2-3" : "例如：1, 2-3";
  inputEl.style.cssText = "width:100%;padding:8px 10px;border:1px solid var(--ribbon-border);border-radius:6px;margin-bottom:12px;box-sizing:border-box;";
  const btnRow = document.createElement("div");
  btnRow.style.cssText = "display:flex;gap:8px;justify-content:flex-end;";
  const cancelBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: isEn ? "Cancel" : "取消" });
  const okBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: isEn ? "Export PDF" : "导出 PDF" });
  okBtn.dataset.pdfRangeConfirm = "1";
  okBtn.style.cssText = "background:#d93026;color:#fff;border-color:#d93026;";
  cancelBtn.addEventListener("click", () => backdrop.remove());
  okBtn.addEventListener("click", () => {
    const parsed = parsePageRangeSpec(inputEl.value, maxPage);
    if (parsed.length === 0) {
      showCommandExecutionToast(isEn ? `Invalid page range (1-${maxPage})` : `页码范围无效（请输入 1-${maxPage}）`);
      return;
    }
    backdrop.remove();
    onConfirmPages(parsed);
  });
  btnRow.append(cancelBtn, okBtn);
  cardBox.append(inputEl, btnRow);
  document.body.appendChild(backdrop);
  inputEl.focus();
}

async function readPdfFileBytesCompat(fileObj: Blob & { name?: string }): Promise<Uint8Array> {
  if (typeof fileObj.arrayBuffer === "function") {
    const arrBuf = await fileObj.arrayBuffer();
    return new Uint8Array(arrBuf);
  }
  const resp = new Response(fileObj);
  const fallbackBuf = await resp.arrayBuffer();
  return new Uint8Array(fallbackBuf);
}

export function openPdfMergeFilePicker(
  onMergedPagesLoaded: (models: PdfPageModel[], fileCount: number) => void
): void {
  if (typeof document === "undefined") return;
  document.querySelectorAll('[data-wo-pdf-merge-input="1"]').forEach((el) => el.remove());
  const fileInput = document.createElement("input");
  fileInput.type = "file";
  fileInput.setAttribute("accept", ".pdf,application/pdf");
  fileInput.setAttribute("multiple", "multiple");
  fileInput.dataset.woPdfMergeInput = "1";
  fileInput.style.display = "none";
  fileInput.addEventListener("change", () => {
    const rawFiles = (fileInput as unknown as { files?: ArrayLike<Blob & { name?: string }> }).files;
    const fileList = rawFiles ? Array.from(rawFiles) : [];
    fileInput.remove();
    if (fileList.length === 0) return;
    void (async () => {
      const collected: PdfPageModel[] = [];
      for (const fileObj of fileList) {
        try {
          const bytes = await readPdfFileBytesCompat(fileObj);
          const extracted = await extractRealPdfPagesFromBinary(bytes, fileObj.name || "merged.pdf");
          collected.push(...convertExtractedPagesToModels(extracted));
        } catch (mergeErr: unknown) {
          const reason = mergeErr instanceof Error ? mergeErr.message : String(mergeErr);
          showCommandExecutionToast(isEnglishLocale() ? `Failed to merge PDF: ${reason}` : `合并 PDF 失败：${reason}`);
        }
      }
      if (collected.length > 0) onMergedPagesLoaded(collected, fileList.length);
    })();
  });
  document.body.appendChild(fileInput);
  fileInput.click();
}

export function openPdfFreeTextModal(
  initialText: string,
  onConfirmText: (filledText: string, colorHex: string) => void
): void {
  if (typeof document === "undefined") return;
  const isEn = isEnglishLocale();
  const heading = isEn ? "Fill & Insert Free Text" : "原位自由文字填写";
  const { backdrop, cardBox } = createModalBackdropAndCard(PDF_FREETEXT_MODAL_ID, heading);
  const textInput = document.createElement("input");
  textInput.type = "text";
  textInput.dataset.pdfFreetextInput = "1";
  textInput.value = initialText;
  textInput.placeholder = isEn ? "Enter text to place on page..." : "输入要填写在页面上的文字...";
  textInput.style.cssText = "width:100%;padding:8px 10px;border:1px solid var(--ribbon-border);border-radius:6px;margin-bottom:12px;box-sizing:border-box;";
  const btnRow = document.createElement("div");
  btnRow.style.cssText = "display:flex;gap:8px;justify-content:flex-end;";
  const cancelBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: isEn ? "Cancel" : "取消" });
  const okBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: isEn ? "Insert Text" : "确认填写" });
  okBtn.dataset.pdfFreetextConfirm = "1";
  okBtn.style.cssText = "background:#2563eb;color:#fff;border-color:#2563eb;";
  cancelBtn.addEventListener("click", () => backdrop.remove());
  okBtn.addEventListener("click", () => {
    const val = textInput.value.trim();
    if (!val) return;
    backdrop.remove();
    onConfirmText(val, "#1e293b");
  });
  btnRow.append(cancelBtn, okBtn);
  cardBox.append(textInput, btnRow);
  document.body.appendChild(backdrop);
  textInput.focus();
}

export function openPdfWatermarkConfigModal(
  currentWatermark: string,
  onApplyWatermark: (nextText: string) => void
): void {
  if (typeof document === "undefined") return;
  const isEn = isEnglishLocale();
  const heading = isEn ? "PDF Page Watermark" : "PDF 页面水印设置";
  const { backdrop, cardBox } = createModalBackdropAndCard(PDF_WATERMARK_MODAL_ID, heading);
  const wmInput = document.createElement("input");
  wmInput.type = "text";
  wmInput.dataset.pdfWatermarkInput = "1";
  wmInput.value = currentWatermark || (isEn ? "CONFIDENTIAL" : "内部机密");
  wmInput.style.cssText = "width:100%;padding:8px 10px;border:1px solid var(--ribbon-border);border-radius:6px;margin-bottom:12px;box-sizing:border-box;";
  const btnRow = document.createElement("div");
  btnRow.style.cssText = "display:flex;gap:8px;justify-content:flex-end;";
  const clearBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: isEn ? "Remove Watermark" : "清除水印" });
  clearBtn.dataset.pdfWatermarkRemove = "1";
  const okBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: isEn ? "Apply Watermark" : "应用水印" });
  okBtn.dataset.pdfWatermarkConfirm = "1";
  okBtn.style.cssText = "background:#d93026;color:#fff;border-color:#d93026;";
  clearBtn.addEventListener("click", () => {
    backdrop.remove();
    onApplyWatermark("");
  });
  okBtn.addEventListener("click", () => {
    backdrop.remove();
    onApplyWatermark(wmInput.value.trim());
  });
  btnRow.append(clearBtn, okBtn);
  cardBox.append(wmInput, btnRow);
  document.body.appendChild(backdrop);
  wmInput.focus();
}

export function buildPdfWatermarkDomOverlay(watermarkText: string): HTMLElement {
  const overlay = document.createElement("div");
  overlay.className = "wo-pdf-watermark-layer";
  overlay.dataset.pdfWatermark = watermarkText;
  overlay.textContent = watermarkText;
  overlay.style.cssText =
    "position:absolute;inset:0;display:flex;align-items:center;justify-content:center;pointer-events:none;z-index:2;font-size:46px;font-weight:700;color:rgba(148,163,184,0.28);transform:rotate(-32deg);user-select:none;letter-spacing:4px;";
  return overlay;
}
