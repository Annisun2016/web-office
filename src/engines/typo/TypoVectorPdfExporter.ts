import { formatPageNumber } from "../PageNumberFormat";
import { getColumnLeftTw, getColumnWidthTw } from "./TypoColumns";
import { collectDirectTableRows } from "./TypoDomModelExtractor";
import { resolveTypoMarkerPlacement } from "./TypoListMarker";
import type { TypoLineLayout, TypoParagraph } from "./TypoModel";
import { getBodyWidthTw, resolveSectionMarginsForPage } from "./TypoNormalDotmBaseline";
import {
  collectZoneLinesForPage,
  resolveEffectivePageDisplayInfo,
  type EffectivePageDisplayInfo,
  type TypoPageDecorations
} from "./TypoPageRenderer";
import { resolveEnvForOrientation, type TypoPage, type TypoPageItem } from "./TypoPaginator";
import type { TypoLayoutEnvironment } from "./TypoParagraphLayouter";
import { isVerticalSectionDirection } from "./TypoVerticalRenderer";
import { computeVerticalColumnMetrics, mapGlyphToVerticalPhysicalTopTw } from "./TypoVerticalGeometry";
import {
  FOOTNOTE_LINE_STEP_TW,
  isRunPropsSectionPages,
  measureExactFootnotesReserveTw,
  wrapFootnoteEntryLines
} from "./TypoSectionAndFootnoteLayout";
import { resolveCellVerticalAlign } from "./TypoTableCellVerticalAlign";

/**
 * 本地原生矢量 PDF 导出引擎 (%PDF-1.4)：
 * 直接消费排版引擎输出的 TypoPage[] 字形精确坐标、线条装饰、页眉页脚与表格内容，
 * 生成携带 /ToUnicode CMap 与矢量路径命令的标准多页 PDF 二进制流。
 */

const TWIPS_PER_PDF_PT = 20;
const CMAP_CHUNK_LIMIT = 80;

function twToPt(twips: number): number {
  return Math.round((twips / TWIPS_PER_PDF_PT) * 100) / 100;
}

function parseCssColorToPdfRgb(cssColor: string | undefined): [number, number, number] {
  if (!cssColor) return [0, 0, 0];
  const trimmed = cssColor.trim();
  if (trimmed.startsWith("#")) {
    const raw = trimmed.slice(1);
    const hex = raw.length === 3 ? `${raw[0]}${raw[0]}${raw[1]}${raw[1]}${raw[2]}${raw[2]}` : raw.slice(0, 6);
    const val = Number.parseInt(hex, 16);
    if (Number.isFinite(val)) {
      return [
        Math.round((((val >> 16) & 255) / 255) * 1000) / 1000,
        Math.round((((val >> 8) & 255) / 255) * 1000) / 1000,
        Math.round(((val & 255) / 255) * 1000) / 1000
      ];
    }
  }
  const rgbMatch = trimmed.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (rgbMatch) {
    return [
      Math.round((Number(rgbMatch[1]) / 255) * 1000) / 1000,
      Math.round((Number(rgbMatch[2]) / 255) * 1000) / 1000,
      Math.round((Number(rgbMatch[3]) / 255) * 1000) / 1000
    ];
  }
  return [0, 0, 0];
}

function isPureAsciiPrintable(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code > 0x7e) return false;
  }
  return true;
}

function escapePdfLiteralAscii(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

function encodeUtf16BeHexAndCollect(text: string, glyphHexSet: Set<string>): string {
  const hexParts: string[] = [];
  for (let i = 0; i < text.length; i += 1) {
    const hi = text.charCodeAt(i);
    if (hi >= 0xd800 && hi <= 0xdbff) {
      const lo = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (lo >= 0xdc00 && lo <= 0xdfff) {
        const pairHex = `${hi.toString(16).toUpperCase().padStart(4, "0")}${lo.toString(16).toUpperCase().padStart(4, "0")}`;
        glyphHexSet.add(pairHex);
        hexParts.push(pairHex);
        i += 1;
      }
      continue;
    }
    if (hi >= 0xdc00 && hi <= 0xdfff) continue;
    if (hi < 0x20 || hi === 0x7f || hi === 0xfeff || hi === 0xfffe || hi === 0xffff) continue;
    const bmpHex = hi.toString(16).toUpperCase().padStart(4, "0");
    glyphHexSet.add(bmpHex);
    hexParts.push(bmpHex);
  }
  return `<${hexParts.join("") || "0020"}>`;
}

function emitPdfTextCommand(
  ops: string[],
  text: string,
  xPt: number,
  yPt: number,
  sizePt: number,
  rgb: [number, number, number],
  glyphHexSet: Set<string>
): void {
  const clean = text.replace(/[\r\n\t]+/g, " ");
  if (!clean.trim()) return;
  const colorCmd = `${rgb[0]} ${rgb[1]} ${rgb[2]} rg`;
  if (isPureAsciiPrintable(clean)) {
    ops.push(`BT /F1 ${sizePt} Tf ${colorCmd} 1 0 0 1 ${xPt} ${yPt} Tm (${escapePdfLiteralAscii(clean)}) Tj ET`);
  } else {
    const hexOperand = encodeUtf16BeHexAndCollect(clean, glyphHexSet);
    if (hexOperand === "<0020>" && clean.trim() !== "") return;
    ops.push(`BT /F2 ${sizePt} Tf ${colorCmd} 1 0 0 1 ${xPt} ${yPt} Tm ${hexOperand} Tj ET`);
  }
}

interface MergedPdfRun {
  text: string;
  startXTw: number;
  widthTw: number;
  fontSizeTw: number;
  color: string | undefined;
  highlight: string | undefined;
  underline: boolean;
  underlineColor: string | undefined;
  strike: boolean;
}

function resolvePdfGlyphDynamicText(
  rawText: string,
  runProps: TypoParagraph["runs"][number]["props"] | undefined,
  info: EffectivePageDisplayInfo,
  totalPages: number
): string {
  if (!runProps) return rawText;
  if (isRunPropsSectionPages(runProps)) return String(info.sectionTotalPages);
  if (runProps.dynamicPageField === "PAGE") {
    return formatPageNumber(info.effectivePageNumber, info.effectiveNumbering.styleId);
  }
  if (runProps.dynamicPageField === "NUMPAGES") {
    return String(totalPages);
  }
  return rawText;
}

function mergeAdjacentLineGlyphs(
  line: TypoLineLayout,
  para: TypoParagraph,
  info: EffectivePageDisplayInfo,
  totalPages: number
): MergedPdfRun[] {
  const merged: MergedPdfRun[] = [];
  let prevDynamicRunIdx = -1;
  for (const glyph of line.glyphs) {
    if (glyph.kind === "lineBreak" || glyph.kind === "tab") continue;
    const runProps = para.runs[glyph.runIndex]?.props;
    const isDynamic = Boolean(runProps?.dynamicPageField || isRunPropsSectionPages(runProps));
    if (isDynamic && glyph.runIndex === prevDynamicRunIdx) continue;
    prevDynamicRunIdx = isDynamic ? glyph.runIndex : -1;
    const rawContent = glyph.kind === "space" ? " " : glyph.text;
    const content = resolvePdfGlyphDynamicText(rawContent, runProps, info, totalPages);
    const gStartTw = glyph.xTw + glyph.drawOffsetTw;
    const prev = merged[merged.length - 1];
    const isSameStyle =
      !isDynamic &&
      prev &&
      prev.fontSizeTw === glyph.fontSizeTw &&
      prev.color === runProps?.color &&
      prev.highlight === runProps?.highlight &&
      prev.underline === Boolean(runProps?.underline) &&
      prev.strike === Boolean(runProps?.strike) &&
      gStartTw - (prev.startXTw + prev.widthTw) <= glyph.fontSizeTw * 0.6;
    if (isSameStyle && prev) {
      prev.text += content;
      prev.widthTw = gStartTw + glyph.widthTw - prev.startXTw;
    } else {
      merged.push({
        text: content,
        startXTw: gStartTw,
        widthTw: glyph.widthTw,
        fontSizeTw: glyph.fontSizeTw,
        color: runProps?.color,
        highlight: runProps?.highlight,
        underline: Boolean(runProps?.underline),
        underlineColor: runProps?.underlineColor,
        strike: Boolean(runProps?.strike)
      });
    }
  }
  return merged;
}

function emitLineDecorationsAndGlyphs(
  ops: string[],
  line: TypoLineLayout,
  para: TypoParagraph,
  colLeftTw: number,
  lineTopOnPageTw: number,
  pageHeightTw: number,
  info: EffectivePageDisplayInfo,
  totalPages: number,
  glyphHexSet: Set<string>
): void {
  const lineLeftTw = colLeftTw + line.leftTw;
  const baselineFromTopTw = lineTopOnPageTw + line.baselineTw;
  const baselineYPt = twToPt(pageHeightTw - baselineFromTopTw);

  for (const seg of mergeAdjacentLineGlyphs(line, para, info, totalPages)) {
    const xPt = twToPt(lineLeftTw + seg.startXTw);
    const widthPt = twToPt(seg.widthTw);
    const sizePt = Math.max(4, twToPt(seg.fontSizeTw));
    if (seg.highlight) {
      const hlRgb = parseCssColorToPdfRgb(seg.highlight);
      ops.push(`q ${hlRgb[0]} ${hlRgb[1]} ${hlRgb[2]} rg ${xPt} ${baselineYPt - sizePt * 0.2} ${widthPt} ${sizePt * 1.1} re f Q`);
    }
    const rgb = parseCssColorToPdfRgb(seg.color);
    emitPdfTextCommand(ops, seg.text, xPt, baselineYPt, sizePt, rgb, glyphHexSet);
    if (seg.underline) {
      const uRgb = parseCssColorToPdfRgb(seg.underlineColor ?? seg.color);
      const uy = Math.round((baselineYPt - sizePt * 0.12) * 100) / 100;
      ops.push(`q ${uRgb[0]} ${uRgb[1]} ${uRgb[2]} RG 0.6 w ${xPt} ${uy} m ${xPt + widthPt} ${uy} l S Q`);
    }
    if (seg.strike) {
      const sy = Math.round((baselineYPt + sizePt * 0.3) * 100) / 100;
      ops.push(`q ${rgb[0]} ${rgb[1]} ${rgb[2]} RG 0.6 w ${xPt} ${sy} m ${xPt + widthPt} ${sy} l S Q`);
    }
  }
}

function resolveVisibleTableRowsForPdf(
  src: HTMLElement,
  slice: Extract<TypoPageItem, { kind: "opaque" }>["tableSlice"]
): HTMLTableRowElement[] {
  const rows = src instanceof HTMLTableElement
    ? collectDirectTableRows(src)
    : (Array.from(src.querySelectorAll("tr")) as HTMLTableRowElement[]);
  if (!slice || rows.length === 0) return rows;
  const repeated = slice.repeatHeaderCount > 0 && slice.startRow >= slice.repeatHeaderCount
    ? rows.slice(0, slice.repeatHeaderCount)
    : [];
  return [...repeated, ...rows.slice(slice.startRow, slice.endRow)];
}

function evaluateCellDynamicFieldsForPdf(rawText: string, cellEl: Element, info: EffectivePageDisplayInfo, totalPages: number): string {
  const fieldEls = Array.from(cellEl.querySelectorAll<HTMLElement>("[data-wo-field-code]"));
  if (fieldEls.length === 0) return rawText;
  let result = rawText;
  for (const fieldEl of fieldEls) {
    const code = (fieldEl.dataset.woFieldCode ?? "").trim();
    const oldVal = fieldEl.textContent ?? "";
    if (!oldVal) continue;
    if (/^PAGE\b/i.test(code)) result = result.replace(oldVal, formatPageNumber(info.effectivePageNumber, info.effectiveNumbering.styleId));
    else if (/^NUMPAGES\b/i.test(code)) result = result.replace(oldVal, String(totalPages));
    else if (/^SECTIONPAGES\b/i.test(code)) result = result.replace(oldVal, String(info.sectionTotalPages));
  }
  return result;
}

function emitOpaqueBlockFallback(
  ops: string[],
  item: Extract<TypoPageItem, { kind: "opaque" }>,
  colLeftTw: number,
  colWidthTw: number,
  pageTopTw: number,
  pageHeightTw: number,
  info: EffectivePageDisplayInfo,
  totalPages: number,
  glyphHexSet: Set<string>
): void {
  const xPt = twToPt(colLeftTw);
  const topYPt = twToPt(pageHeightTw - pageTopTw);
  const widthPt = twToPt(colWidthTw);
  const heightPt = twToPt(item.heightTw);
  ops.push(`q 0.8 0.84 0.88 RG 0.5 w ${xPt} ${topYPt - heightPt} ${widthPt} ${heightPt} re S Q`);
  const src = item.source;
  if (!src) return;
  const sliced = resolveVisibleTableRowsForPdf(src, item.tableSlice);
  if (sliced.length > 0) {
    const stepPt = heightPt / Math.max(1, sliced.length);
    sliced.forEach((trEl, rIdx) => {
      const cells = Array.from(trEl.querySelectorAll("th, td"));
      const cellWPt = widthPt / Math.max(1, cells.length);
      const cellTopYPt = topYPt - rIdx * stepPt;
      const defaultYPt = Math.round((cellTopYPt - 0.72 * stepPt) * 100) / 100;
      cells.forEach((cellEl, cIdx) => {
        const vAlign = resolveCellVerticalAlign(cellEl);
        let actualYPt = defaultYPt;
        if (vAlign === "middle") actualYPt = Math.round((cellTopYPt - 0.5 * stepPt - 3.5) * 100) / 100;
        else if (vAlign === "bottom") actualYPt = Math.round((cellTopYPt - stepPt + 4) * 100) / 100;
        const cellText = evaluateCellDynamicFieldsForPdf(cellEl.textContent ?? "", cellEl, info, totalPages);
        emitPdfTextCommand(ops, cellText, Math.round((xPt + cIdx * cellWPt + 4) * 100) / 100, actualYPt, 9.5, [0.12, 0.14, 0.16], glyphHexSet);
      });
    });
  } else if (src.textContent?.trim()) {
    emitPdfTextCommand(ops, src.textContent.trim().slice(0, 120), xPt + 4, topYPt - 14, 10, [0.12, 0.14, 0.16], glyphHexSet);
  }
}

function emitWatermarkTextCommand(
  ops: string[],
  text: string,
  xPt: number,
  yPt: number,
  sizePt: number,
  rotateDeg: number,
  rgb: [number, number, number],
  glyphHexSet: Set<string>
): void {
  const clean = text.replace(/[\r\n\t]+/g, " ");
  if (!clean.trim()) return;
  const rad = (-rotateDeg * Math.PI) / 180;
  const cosVal = rotateDeg === 0 ? 1 : Math.round(Math.cos(rad) * 1000) / 1000;
  const sinVal = rotateDeg === 0 ? 0 : Math.round(Math.sin(rad) * 1000) / 1000;
  const negSinVal = sinVal === 0 ? 0 : -sinVal;
  const tmCmd = `${cosVal} ${sinVal} ${negSinVal} ${cosVal} ${xPt} ${yPt} Tm`;
  const colorCmd = `${rgb[0]} ${rgb[1]} ${rgb[2]} rg`;
  if (isPureAsciiPrintable(clean)) {
    ops.push(`BT /F1 ${sizePt} Tf ${colorCmd} ${tmCmd} (${escapePdfLiteralAscii(clean)}) Tj ET`);
  } else {
    ops.push(`BT /F2 ${sizePt} Tf ${colorCmd} ${tmCmd} ${encodeUtf16BeHexAndCollect(clean, glyphHexSet)} Tj ET`);
  }
}

function computeAlignedZoneXPt(text: string, jc: string, leftPt: number, rightPt: number, centerPt: number): number {
  const approxHalfWidthPt = text.length * 3.8;
  if (jc === "left") return leftPt;
  if (jc === "right") return Math.max(leftPt, Math.round((rightPt - approxHalfWidthPt * 2) * 100) / 100);
  return Math.max(leftPt, Math.round((centerPt - approxHalfWidthPt) * 100) / 100);
}

function emitHeaderFooterAndWatermark(
  ops: string[],
  pageIndex: number,
  totalPages: number,
  env: TypoLayoutEnvironment,
  deco: TypoPageDecorations,
  info: EffectivePageDisplayInfo,
  glyphHexSet: Set<string>
): void {
  const sec = env.section;
  const pageH = sec.pageHeightTw;
  const margins = resolveSectionMarginsForPage(sec, pageIndex);
  const leftPt = twToPt(margins.leftTw);
  const rightPt = twToPt(sec.pageWidthTw - margins.rightTw);
  const centerPt = Math.round(((leftPt + rightPt) / 2) * 100) / 100;
  const wmCfg = deco.watermarkConfig;
  const wmText = wmCfg ? (wmCfg.mode === "text" ? wmCfg.text : "") : deco.watermarkText;
  if (wmText) {
    const wmDeg = wmCfg ? (wmCfg.diagonal === false ? 0 : (wmCfg.rotateDeg ?? -35)) : 0;
    const wmRgb: [number, number, number] = wmCfg?.color ? parseCssColorToPdfRgb(wmCfg.color) : [0.78, 0.78, 0.78];
    const wmSizePt = wmCfg?.fontSizePt ? Math.max(12, Math.min(96, wmCfg.fontSizePt)) : 32;
    emitWatermarkTextCommand(ops, wmText, Math.max(leftPt, centerPt - 80), twToPt(pageH / 2), wmSizePt, wmDeg, wmRgb, glyphHexSet);
  }
  const headerLines = collectZoneLinesForPage("header", pageIndex, totalPages, deco, info);
  if (headerLines.length > 0) {
    const baseHdrYPt = twToPt(pageH - sec.headerTw - 200);
    headerLines.forEach((zoneLine, idx) => {
      const yPt = Math.round((baseHdrYPt - idx * 12) * 100) / 100;
      const xPt = computeAlignedZoneXPt(zoneLine.text, zoneLine.jc, leftPt, rightPt, centerPt);
      emitPdfTextCommand(ops, zoneLine.text, xPt, yPt, 9, [0.25, 0.28, 0.32], glyphHexSet);
    });
    if (deco.headerBottomRule) {
      const ruleYPt = Math.round((baseHdrYPt - (headerLines.length - 1) * 12 - 4) * 100) / 100;
      ops.push(`q 0.58 0.64 0.72 RG 0.6 w ${leftPt} ${ruleYPt} m ${rightPt} ${ruleYPt} l S Q`);
    }
  }
  const footerLines = collectZoneLinesForPage("footer", pageIndex, totalPages, deco, info);
  footerLines.forEach((zoneLine, idx) => {
    const yPt = Math.round((twToPt(sec.footerTw) + (footerLines.length - 1 - idx) * 12) * 100) / 100;
    const xPt = computeAlignedZoneXPt(zoneLine.text, zoneLine.jc, leftPt, rightPt, centerPt);
    emitPdfTextCommand(ops, zoneLine.text, xPt, yPt, 9, [0.25, 0.28, 0.32], glyphHexSet);
  });
}

function emitPageFootnotesPdf(
  ops: string[],
  page: TypoPage,
  env: TypoLayoutEnvironment,
  shouldHideSeparator: boolean,
  glyphHexSet: Set<string>
): void {
  if (!page.footnotes || page.footnotes.length === 0) return;
  const sec = env.section;
  const margins = resolveSectionMarginsForPage(sec, page.index);
  const bodyWidthTw = getBodyWidthTw(sec);
  const reserveTw = measureExactFootnotesReserveTw(page.footnotes, bodyWidthTw);
  const fnPos = sec.notesConfig?.footnotePos;
  const isBelowText = fnPos === "belowText" || fnPos === "beneathText";
  const pageBottomTopTw = sec.pageHeightTw - margins.bottomTw - reserveTw;
  const topOnPageTw = Math.max(margins.topTw, isBelowText ? Math.min(pageBottomTopTw, margins.topTw + page.usedHeightTw + 120) : pageBottomTopTw);
  const leftPt = twToPt(margins.leftTw);
  let cursorFromTopTw = topOnPageTw;
  if (!shouldHideSeparator) {
    const sepYPt = twToPt(sec.pageHeightTw - (cursorFromTopTw + 80));
    ops.push(`q 0.39 0.45 0.55 RG 0.6 w ${leftPt} ${sepYPt} m ${leftPt + 105} ${sepYPt} l S Q`);
  }
  cursorFromTopTw += 200;
  for (const fn of page.footnotes) {
    for (const wrappedLine of wrapFootnoteEntryLines(fn, bodyWidthTw)) {
      const lineYPt = twToPt(sec.pageHeightTw - (cursorFromTopTw + 180));
      emitPdfTextCommand(ops, wrappedLine, leftPt, lineYPt, 9, [0.2, 0.25, 0.33], glyphHexSet);
      cursorFromTopTw += FOOTNOTE_LINE_STEP_TW;
    }
  }
}

function emitVerticalLinePdf(
  ops: string[],
  item: Extract<TypoPageItem, { kind: "line" }>,
  sec: TypoLayoutEnvironment["section"],
  glyphHexSet: Set<string>
): void {
  const dir = sec.writingDirection ?? "verticalRl";
  const metrics = computeVerticalColumnMetrics(sec, item.topTw, item.line);
  const colCenterPt = twToPt(metrics.colLeftTw + metrics.colWidthTw * 0.5);
  const rotDeg = dir === "rotate270" ? 90 : dir === "rotate90" ? -90 : 0;
  if (item.isParagraphFirstLine && item.paragraph.listMarker) {
    const mk = item.paragraph.listMarker;
    const mkSizePt = Math.max(6, twToPt(mk.props.fontSizeHalfPt * 10));
    const mkTopTw = metrics.isBottomToTop ? metrics.colStartYTw + 120 : Math.max(60, metrics.colStartYTw - 240);
    const mkYPt = twToPt(sec.pageHeightTw - mkTopTw);
    emitWatermarkTextCommand(ops, mk.text, Math.max(0, colCenterPt - mkSizePt * 0.4), mkYPt, mkSizePt, 0, parseCssColorToPdfRgb(mk.props.color), glyphHexSet);
  }
  for (const glyph of item.line.glyphs) {
    if (glyph.kind === "space" || glyph.kind === "tab" || glyph.kind === "lineBreak") continue;
    const runProps = item.paragraph.runs[glyph.runIndex]?.props;
    if (runProps?.isDropCapChar) continue;
    const rgb = parseCssColorToPdfRgb(runProps?.color ?? "#000000");
    const sizePt = Math.max(4, twToPt(glyph.fontSizeTw));
    const chars = runProps?.tateChuYoko ? [glyph.text] : Array.from(glyph.text);
    const stepTw = chars.length > 0 ? glyph.widthTw / chars.length : glyph.fontSizeTw;
    chars.forEach((charStr, charIdx) => {
      const topTw = mapGlyphToVerticalPhysicalTopTw(metrics, glyph, charIdx, stepTw);
      const yPt = twToPt(sec.pageHeightTw - (topTw + glyph.fontSizeTw * 0.85));
      const xPt = Math.round((colCenterPt - sizePt * 0.5) * 100) / 100;
      const deg = runProps?.tateChuYoko ? 0 : rotDeg;
      emitWatermarkTextCommand(ops, charStr, xPt, yPt, sizePt, deg, rgb, glyphHexSet);
    });
  }
}

function emitParagraphListMarkerPdf(
  ops: string[],
  item: Extract<TypoPage["items"][number], { kind: "line" }>,
  itemEnv: TypoLayoutEnvironment,
  originXTw: number,
  itemTopOnPageTw: number,
  pageHeightTw: number,
  glyphHexSet: Set<string>
): void {
  const mk = item.paragraph.listMarker;
  if (!mk) return;
  const paraProps = item.paragraph.props;
  const placement = resolveTypoMarkerPlacement(mk, paraProps.indLeftTw, paraProps.indFirstLineTw, itemEnv.measurer, {
    defaultTabStopTw: itemEnv.settings.defaultTabStopTw,
    tabStops: paraProps.tabStops
  });
  const floatShiftTw = Math.max(0, item.line.leftTw - placement.firstLineTextLeftTw);
  const mkXPt = twToPt(originXTw + Math.max(0, placement.markerLeftTw + floatShiftTw));
  const mkYPt = twToPt(pageHeightTw - (itemTopOnPageTw + item.line.baselineTw));
  emitPdfTextCommand(ops, mk.text, mkXPt, mkYPt, twToPt(placement.fontSizeTw), parseCssColorToPdfRgb(mk.props.color), glyphHexSet);
}

function buildPageContentStream(
  page: TypoPage,
  totalPages: number,
  env: TypoLayoutEnvironment,
  deco: TypoPageDecorations,
  glyphHexSet: Set<string>
): string {
  const ops: string[] = [];
  const pageEnv = resolveEnvForOrientation(env, page.orientationOverride, page.sectionWidthTw, page.sectionHeightTw, page.sectionMarginsTw);
  const sec = pageEnv.section;
  const margins = resolveSectionMarginsForPage(sec, page.index);
  const displayInfo = resolveEffectivePageDisplayInfo(page, totalPages, deco);
  const isVert = isVerticalSectionDirection(sec.writingDirection);
  emitHeaderFooterAndWatermark(ops, page.index, totalPages, pageEnv, deco, displayInfo, glyphHexSet);
  for (const item of page.items) {
    const itemEnv: TypoLayoutEnvironment = item.columnsOverride
      ? {
          ...pageEnv,
          columns: item.columnsOverride.widthsTw.length > 1 ? item.columnsOverride : undefined,
          columnWidthTw: item.columnsOverride.widthsTw[0] ?? pageEnv.columnWidthTw
        }
      : pageEnv;
    const originXTw = getColumnLeftTw(itemEnv, item.columnIndex, page.index);
    const colWidthTw = getColumnWidthTw(itemEnv, item.columnIndex);
    const itemTopOnPageTw = margins.topTw + item.topTw;
    if (item.kind === "opaque") {
      emitOpaqueBlockFallback(ops, item, originXTw, colWidthTw, itemTopOnPageTw, sec.pageHeightTw, displayInfo, totalPages, glyphHexSet);
      continue;
    }
    if (isVert) {
      emitVerticalLinePdf(ops, item, sec, glyphHexSet);
      continue;
    }
    if (item.isParagraphFirstLine && item.paragraph.listMarker) {
      emitParagraphListMarkerPdf(ops, item, itemEnv, originXTw, itemTopOnPageTw, sec.pageHeightTw, glyphHexSet);
    }
    emitLineDecorationsAndGlyphs(ops, item.line, item.paragraph, originXTw, itemTopOnPageTw, sec.pageHeightTw, displayInfo, totalPages, glyphHexSet);
  }
  emitPageFootnotesPdf(ops, page, pageEnv, Boolean(deco.hideNoteSeparator), glyphHexSet);
  return ops.join("\n");
}

function buildToUnicodeCMapStream(glyphHexSet: ReadonlySet<string>): string {
  const sorted = Array.from(glyphHexSet).sort((first, second) =>
    first.length !== second.length ? first.length - second.length : first.localeCompare(second)
  );
  if (sorted.length === 0) sorted.push("0020");
  const blocks: string[] = [];
  for (let i = 0; i < sorted.length; i += CMAP_CHUNK_LIMIT) {
    const slice = sorted.slice(i, i + CMAP_CHUNK_LIMIT);
    const entries = slice.map((hexToken) => `<${hexToken}> <${hexToken}>`).join("\n");
    blocks.push(`${slice.length} beginbfchar\n${entries}\nendbfchar`);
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
    ...blocks,
    "endcmap",
    "CMapName currentdict /CMap defineresource pop",
    "end",
    "end"
  ].join("\n");
}

function serializePdfObjectsToBytes(objects: readonly string[]): Uint8Array {
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [0];
  let byteCursor = 0;

  const pushStr = (str: string): void => {
    const encoded = encoder.encode(str);
    chunks.push(encoded);
    byteCursor += encoded.length;
  };

  pushStr("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");
  objects.forEach((body, idx) => {
    offsets.push(byteCursor);
    pushStr(`${idx + 1} 0 obj\n${body}\nendobj\n`);
  });

  const xrefOffset = byteCursor;
  const totalCount = objects.length + 1;
  const xrefLines = [`xref\n0 ${totalCount}\n0000000000 65535 f `];
  for (let i = 1; i < offsets.length; i += 1) {
    xrefLines.push(`${String(offsets[i]).padStart(10, "0")} 00000 n `);
  }
  pushStr(`${xrefLines.join("\n")}\ntrailer\n<< /Size ${totalCount} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);

  const merged = new Uint8Array(byteCursor);
  let pos = 0;
  for (const chunk of chunks) {
    merged.set(chunk, pos);
    pos += chunk.length;
  }
  return merged;
}

export function exportTypoPagesToVectorPdfBytes(
  pages: readonly TypoPage[],
  env: TypoLayoutEnvironment,
  deco: TypoPageDecorations
): Uint8Array {
  const safePages: readonly TypoPage[] = pages.length > 0 ? pages : [{ index: 0, items: [], usedHeightTw: 0 }];
  const glyphHexSet = new Set<string>(["0020"]);
  const pageStreams = safePages.map((pg) => buildPageContentStream(pg, safePages.length, env, deco, glyphHexSet));
  const cmapText = buildToUnicodeCMapStream(glyphHexSet);
  const encoder = new TextEncoder();
  const cmapByteLen = encoder.encode(cmapText).length;

  const firstPageObjNum = 7;
  const pageKids = safePages.map((_unusedPage, idx) => `${firstPageObjNum + idx * 2} 0 R`).join(" ");

  const objects: string[] = [
    `<< /Type /Catalog /Pages 2 0 R >>`,
    `<< /Type /Pages /Kids [${pageKids}] /Count ${safePages.length} >>`,
    `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>`,
    `<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UTF16-H /DescendantFonts [5 0 R] /ToUnicode 6 0 R >>`,
    `<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 4 >> /DW 1000 >>`,
    `<< /Length ${cmapByteLen} >>\nstream\n${cmapText}\nendstream`
  ];

  pageStreams.forEach((streamStr, idx) => {
    const pg = safePages[idx];
    const pgEnv = resolveEnvForOrientation(env, pg.orientationOverride, pg.sectionWidthTw, pg.sectionHeightTw, pg.sectionMarginsTw);
    const widthPt = twToPt(pgEnv.section.pageWidthTw);
    const heightPt = twToPt(pgEnv.section.pageHeightTw);
    const contentObjNum = firstPageObjNum + idx * 2 + 1;
    const streamLen = encoder.encode(streamStr).length;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${widthPt} ${heightPt}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentObjNum} 0 R >>`
    );
    objects.push(`<< /Length ${streamLen} >>\nstream\n${streamStr}\nendstream`);
  });

  return serializePdfObjectsToBytes(objects);
}

export const exportPagesToVectorPdfBytes = exportTypoPagesToVectorPdfBytes;
