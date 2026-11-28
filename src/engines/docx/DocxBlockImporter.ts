import { isEnglishLocale, t } from "../../i18n";
import type { FollowNumberWith, NumberStyleId, OutlineLevelSpec } from "../OutlineNumberingModel";
import { upsertImportedDocxCustomStyle, type StyleDefinition } from "../StyleRegistry";
import {
  DEFAULT_CHART_OPTIONS,
  SUPPORTED_CHART_TYPES,
  buildChartHtml,
  defaultChartData,
  type WriterChartData,
  type WriterChartOptionKey,
  type WriterChartType
} from "../WriterChart";
import { buildInteractiveOmathNodeHtml } from "../WoOmathEquationEngine";
import { parseOmmlXmlToAst, serializeOmmlAstToLatex } from "../WoOmmlAtomEngine";
import { clearDocxCommentImportOpenFrames } from "./DocxCrossBlockCommentState";
import { decodeZipArchive } from "../ZipArchiveCodec";
import { parseCustomXmlPartsFromArchive } from "./DocxCustomXmlBindingEngine";
import { buildSignatureBannerHtml, parseSignaturesFromArchive } from "./DocxDigitalSignatureEngine";
import { DocxFontDeobfuscationEngine } from "./DocxFontDeobfuscationEngine";
import { mapOpenXmlTextDirectionToMode } from "./DocxHeaderFooterPatchCodec";
import {
  buildDropCapSpanHtml,
  extractDropCapFrameMetaFromPara,
  mergeDropCapIntoBodyHtml,
  parseTblLookElement,
  resolveConditionalCellStyleForSlot
} from "./DocxTableStyleAndDropCapHelper";
import {
  extractSectPrHeaderFooterSlots,
  parseCommentsXml,
  parseNotesXml,
  parseSectPrSetup,
  parseSettingsXml,
  parseWatermarkFromXmlRoot
} from "./DocxAuxPartsCodec";
import { convertInlineContainerToHtml, resolveShadingFillHex } from "./DocxInlineImporter";
import {
  DEFAULT_PARAGRAPH_STYLE_KEY,
  encodeBytesToBase64,
  formatOoxmlLevelMarkerText,
  guessMimeFromPartName,
  parseNumberingXml,
  parseRelsXml,
  parseStylesXml,
  parseTableBordersElement
} from "./DocxStylesAndNumberingCodec";
import { parseDocxThemeXml, resolveWordColorElementHex } from "./DocxThemeAndSymbolCodec";
import type {
  DocxBorderSideSpec,
  DocxCustomXmlPart,
  DocxDocumentProtection,
  DocxHeaderFooterData,
  DocxImportContext,
  DocxImportedDocument,
  DocxNotesSettings,
  DocxNumberingLevelInfo,
  DocxNumberingResolved,
  DocxRawHfPartBundle,
  DocxStyleResolved,
  DocxTableBordersSpec,
  DocxTableLookSpec,
  DocxWatermarkSpec,
  LiteElement
} from "./DocxTypes";
import {
  escapeXml,
  findChildByLocal,
  findChildrenByLocal,
  findDescendantsByLocal,
  getAttrByLocal,
  isWordBoolOn,
  parseXmlDocument,
  twipsToPtStr
} from "./DocxXmlDom";

interface ParsedBodyItem {
  kind: "block" | "listItem";
  html: string;
  numId?: number;
  ilvl?: number;
  listType?: "ul" | "ol" | "outline";
  headingOutlineNumId?: number;
}

interface SectionBreakExtraInfo {
  cols?: number;
  colSpace?: number;
  colSep?: boolean;
  orient?: string;
  docGridType?: string;
  docGridLinePitch?: number;
  docGridCharSpace?: number;
  pageNumberFormat?: string;
  pageNumberStart?: number;
  sectionWidthTw?: number;
  sectionHeightTw?: number;
  marginTopTw?: number;
  marginBottomTw?: number;
  marginLeftTw?: number;
  marginRightTw?: number;
  headerTw?: number;
  footerTw?: number;
  gutterTw?: number;
  textDirection?: string;
}

function extractSectBreakMarginsInto(sectPr: LiteElement, result: SectionBreakExtraInfo): void {
  const pgMar = findChildByLocal(sectPr, "pgMar");
  if (!pgMar) return;
  const parseOpt = (attr: string): number | undefined => {
    const raw = getAttrByLocal(pgMar, attr);
    return raw !== null ? Number.parseInt(raw, 10) : undefined;
  };
  result.marginTopTw = parseOpt("top");
  result.marginBottomTw = parseOpt("bottom");
  result.marginLeftTw = parseOpt("left");
  result.marginRightTw = parseOpt("right");
  result.headerTw = parseOpt("header");
  result.footerTw = parseOpt("footer");
  result.gutterTw = parseOpt("gutter");
}

function extractSectionBreakAttrs(sectPr: LiteElement): SectionBreakExtraInfo {
  const result: SectionBreakExtraInfo = {};
  const colsEl = findChildByLocal(sectPr, "cols");
  if (colsEl) {
    result.cols = Math.max(1, Number.parseInt(getAttrByLocal(colsEl, "num") ?? "1", 10) || 1);
    result.colSpace = Number.parseInt(getAttrByLocal(colsEl, "space") ?? "425", 10);
    const sepRaw = getAttrByLocal(colsEl, "sep");
    if (sepRaw === "1" || sepRaw === "true" || sepRaw === "on") result.colSep = true;
  } else {
    result.cols = 1;
  }
  const textDirEl = findChildByLocal(sectPr, "textDirection");
  const mappedDir = mapOpenXmlTextDirectionToMode(getAttrByLocal(textDirEl, "val") ?? undefined);
  if (mappedDir) result.textDirection = mappedDir;
  const pgSzEl = findChildByLocal(sectPr, "pgSz");
  if (pgSzEl) {
    result.orient = getAttrByLocal(pgSzEl, "orient") === "landscape" ? "landscape" : "portrait";
    const rawW = getAttrByLocal(pgSzEl, "w");
    const rawH = getAttrByLocal(pgSzEl, "h");
    if (rawW) result.sectionWidthTw = Number.parseInt(rawW, 10);
    if (rawH) result.sectionHeightTw = Number.parseInt(rawH, 10);
  }
  extractSectBreakMarginsInto(sectPr, result);
  const pgNumTypeEl = findChildByLocal(sectPr, "pgNumType");
  if (pgNumTypeEl) {
    const rawFmt = getAttrByLocal(pgNumTypeEl, "fmt");
    const rawStart = getAttrByLocal(pgNumTypeEl, "start");
    if (rawFmt) result.pageNumberFormat = rawFmt;
    if (rawStart !== null) result.pageNumberStart = Number.parseInt(rawStart, 10);
  }
  const gridEl = findChildByLocal(sectPr, "docGrid");
  const gridType = getAttrByLocal(gridEl, "type");
  if (gridEl && gridType) {
    result.docGridType = gridType;
    const lp = getAttrByLocal(gridEl, "linePitch");
    const cs = getAttrByLocal(gridEl, "charSpace");
    if (lp !== null) result.docGridLinePitch = Number.parseInt(lp, 10);
    if (cs !== null) result.docGridCharSpace = Number.parseInt(cs, 10);
  }
  return result;
}

function buildBreakBlockHtml(
  pageVal: string,
  sectionVal = "",
  extra?: SectionBreakExtraInfo,
  inlineWithPrev = false
): string {
  const attrs: string[] = ['contenteditable="false"'];
  if (pageVal) attrs.push(`data-wo-page-break="${escapeXml(pageVal)}"`);
  if (sectionVal) attrs.push(`data-wo-section-break="${escapeXml(sectionVal)}"`);
  if (inlineWithPrev) attrs.push('data-wo-sect-inline-prev="1"');
  if (extra?.cols) attrs.push(`data-wo-cols="${extra.cols}"`);
  if (extra?.colSpace) attrs.push(`data-wo-col-space="${extra.colSpace}"`);
  if (extra?.colSep) attrs.push(`data-wo-col-sep="1"`);
  if (extra?.orient) attrs.push(`data-wo-section-orientation="${extra.orient}"`, `data-wo-section-orient="${extra.orient}"`);
  if (extra?.pageNumberFormat) attrs.push(`data-wo-page-number-format="${escapeXml(extra.pageNumberFormat)}"`);
  if (extra?.pageNumberStart !== undefined) attrs.push(`data-wo-page-number-start="${extra.pageNumberStart}"`);
  if (extra?.sectionWidthTw) attrs.push(`data-wo-section-width-tw="${extra.sectionWidthTw}"`);
  if (extra?.sectionHeightTw) attrs.push(`data-wo-section-height-tw="${extra.sectionHeightTw}"`);
  if (extra?.marginTopTw !== undefined) attrs.push(`data-wo-section-margin-top-tw="${extra.marginTopTw}"`);
  if (extra?.marginBottomTw !== undefined) attrs.push(`data-wo-section-margin-bottom-tw="${extra.marginBottomTw}"`);
  if (extra?.marginLeftTw !== undefined) attrs.push(`data-wo-section-margin-left-tw="${extra.marginLeftTw}"`);
  if (extra?.marginRightTw !== undefined) attrs.push(`data-wo-section-margin-right-tw="${extra.marginRightTw}"`);
  if (extra?.headerTw !== undefined) attrs.push(`data-wo-section-header-tw="${extra.headerTw}"`);
  if (extra?.footerTw !== undefined) attrs.push(`data-wo-section-footer-tw="${extra.footerTw}"`);
  if (extra?.gutterTw !== undefined) attrs.push(`data-wo-section-gutter-tw="${extra.gutterTw}"`);
  if (extra?.docGridType) attrs.push(`data-wo-doc-grid-type="${escapeXml(extra.docGridType)}"`);
  if (extra?.docGridLinePitch) attrs.push(`data-wo-doc-grid-line-pitch="${extra.docGridLinePitch}"`);
  if (extra?.docGridCharSpace !== undefined) attrs.push(`data-wo-doc-grid-char-space="${extra.docGridCharSpace}"`);
  if (extra?.textDirection) attrs.push(`data-wo-section-text-direction="${escapeXml(extra.textDirection)}"`);
  const label = sectionVal ? `— Section Break (${escapeXml(sectionVal)}) —` : "— Page Break —";
  return `<div ${attrs.join(" ")} style="margin:12px 0;padding:4px 0;border-top:2px dashed #94a3b8;text-align:center;font-size:9pt;color:#646a73;user-select:none;">${label}</div>`;
}

function isDefaultNormalStyleResolved(st: DocxStyleResolved | undefined): boolean {
  if (!st) return false;
  return Boolean(st.isDefault) || st.styleId === "Normal" || st.styleId === "a" || /^normal$/i.test(st.name);
}

function extractParagraphBoxStyles(
  pPr: LiteElement | undefined,
  resolvedStyle: DocxStyleResolved | undefined,
  isListItem: boolean,
  ctx?: DocxImportContext
): string[] {
  const styles: string[] = [];
  const isDefNormal = isDefaultNormalStyleResolved(resolvedStyle);
  const explicitJc = getAttrByLocal(findChildByLocal(pPr, "jc"), "val");
  const jcVal = explicitJc ?? (isDefNormal && resolvedStyle?.jc === "both" ? "" : (resolvedStyle?.jc ?? ""));
  if (jcVal === "center") styles.push("text-align:center");
  else if (jcVal === "right") styles.push("text-align:right");
  else if (jcVal === "distribute") styles.push("text-align:justify", "text-align-last:justify");
  else if (jcVal === "both") styles.push("text-align:justify");
  else if (jcVal === "left") styles.push("text-align:left");

  const spEl = findChildByLocal(pPr, "spacing");
  const beforeStr = getAttrByLocal(spEl, "before");
  const afterStr = getAttrByLocal(spEl, "after");
  const beforeLines = getAttrByLocal(spEl, "beforeLines");
  const afterLines = getAttrByLocal(spEl, "afterLines");
  const styleBeforeTw = resolvedStyle?.beforeTw ?? (resolvedStyle?.beforeLines !== undefined ? Math.round((resolvedStyle.beforeLines / 100) * 312) : undefined);
  const styleAfterTw = resolvedStyle?.afterTw ?? (resolvedStyle?.afterLines !== undefined ? Math.round((resolvedStyle.afterLines / 100) * 312) : undefined);
  const beforeTw = beforeStr !== null ? Number.parseInt(beforeStr, 10) : (beforeLines !== null ? Math.round((Number.parseInt(beforeLines, 10) / 100) * 312) : styleBeforeTw);
  const afterTw = afterStr !== null ? Number.parseInt(afterStr, 10) : (afterLines !== null ? Math.round((Number.parseInt(afterLines, 10) / 100) * 312) : styleAfterTw);
  if (beforeTw !== undefined && Number.isFinite(beforeTw) && (beforeTw > 0 || beforeStr !== null || beforeLines !== null || !isDefNormal)) {
    styles.push(`margin-top:${twipsToPtStr(beforeTw)}`);
  }
  if (afterTw !== undefined && Number.isFinite(afterTw) && (afterTw > 0 || afterStr !== null || afterLines !== null || !isDefNormal)) {
    styles.push(`margin-bottom:${twipsToPtStr(afterTw)}`);
  }

  appendLineAndIndentStyles(pPr, resolvedStyle, isListItem, styles);
  appendParaShadingAndBorders(pPr, resolvedStyle, isListItem, styles, ctx);
  return styles;
}

function resolveCharsOrTwipsIndent(
  rawChars: string | null,
  rawTw: string | null,
  fontSizeTw: number
): number | undefined {
  if (rawChars !== null) {
    const parsedChars = Number.parseInt(rawChars, 10);
    if (Number.isFinite(parsedChars) && parsedChars > 0) {
      return Math.round((parsedChars / 100) * fontSizeTw);
    }
    if (rawTw === null) return 0;
  }
  if (rawTw !== null) {
    const parsedTw = Number.parseInt(rawTw, 10);
    return Number.isFinite(parsedTw) ? Math.max(0, parsedTw) : 0;
  }
  return undefined;
}

function resolveStyleCharsOrTwipsIndent(
  styleChars: number | undefined,
  styleTw: number | undefined,
  fontSizeTw: number
): number | undefined {
  if (styleChars !== undefined && styleChars > 0) {
    return Math.round((styleChars / 100) * fontSizeTw);
  }
  if (styleTw !== undefined) return styleTw;
  return undefined;
}

function resolveEffectiveFirstLineTw(
  indEl: LiteElement | undefined,
  resolvedStyle: DocxStyleResolved | undefined
): { firstTw: number; hangTw: number } {
  const fontSizeTw = (resolvedStyle?.halfPtSize ?? 21) * 10;
  const directHang = resolveCharsOrTwipsIndent(getAttrByLocal(indEl, "hangingChars"), getAttrByLocal(indEl, "hanging"), fontSizeTw);
  if (directHang !== undefined) return { firstTw: 0, hangTw: directHang };
  const directFirst = resolveCharsOrTwipsIndent(getAttrByLocal(indEl, "firstLineChars"), getAttrByLocal(indEl, "firstLine"), fontSizeTw);
  if (directFirst !== undefined) return { firstTw: directFirst, hangTw: 0 };
  const styleHang = resolveStyleCharsOrTwipsIndent(resolvedStyle?.hangingChars, resolvedStyle?.hangingTw, fontSizeTw);
  if (styleHang && styleHang > 0) return { firstTw: 0, hangTw: styleHang };
  const styleFirst = resolveStyleCharsOrTwipsIndent(resolvedStyle?.firstLineChars, resolvedStyle?.firstLineTw, fontSizeTw);
  if (styleFirst !== undefined) return { firstTw: styleFirst, hangTw: 0 };
  return { firstTw: 0, hangTw: 0 };
}

function appendLineAndIndentStyles(
  pPr: LiteElement | undefined,
  resolvedStyle: DocxStyleResolved | undefined,
  isListItem: boolean,
  styles: string[]
): void {
  const spEl = findChildByLocal(pPr, "spacing");
  const lineStr = getAttrByLocal(spEl, "line");
  const lineVal = lineStr !== null ? Number.parseInt(lineStr, 10) : resolvedStyle?.lineTw;
  const lineRule = (lineStr !== null ? getAttrByLocal(spEl, "lineRule") : (getAttrByLocal(spEl, "lineRule") ?? resolvedStyle?.lineRule)) ?? "auto";
  if (lineVal !== undefined && Number.isFinite(lineVal)) {
    if (lineRule === "exact" || lineRule === "atLeast") {
      styles.push(`line-height:${twipsToPtStr(lineVal)}`);
    } else if (lineVal > 0 && lineVal !== 240) {
      styles.push(`line-height:${Math.round((lineVal / 240) * 100) / 100}`);
    }
  }
  if (isWordBoolOn(findChildByLocal(pPr, "pageBreakBefore"))) styles.push("page-break-before:always");
  if (isListItem) return;
  const indEl = findChildByLocal(pPr, "ind");
  const fontSizeTw = (resolvedStyle?.halfPtSize ?? 21) * 10;
  const styleLeftTw = resolveStyleCharsOrTwipsIndent(resolvedStyle?.leftChars, resolvedStyle?.leftTw, fontSizeTw) ?? 0;
  const styleRightTw = resolveStyleCharsOrTwipsIndent(resolvedStyle?.rightChars, resolvedStyle?.rightTw, fontSizeTw) ?? 0;
  const leftTw = resolveCharsOrTwipsIndent(getAttrByLocal(indEl, "leftChars"), getAttrByLocal(indEl, "left"), fontSizeTw) ?? styleLeftTw;
  const rightTw = resolveCharsOrTwipsIndent(getAttrByLocal(indEl, "rightChars"), getAttrByLocal(indEl, "right"), fontSizeTw) ?? styleRightTw;
  const { firstTw, hangTw } = resolveEffectiveFirstLineTw(indEl, resolvedStyle);
  if (leftTw > 0) styles.push(`margin-left:${twipsToPtStr(leftTw)}`);
  if (rightTw > 0) styles.push(`margin-right:${twipsToPtStr(rightTw)}`);
  if (firstTw > 0) styles.push(`text-indent:${twipsToPtStr(firstTw)}`);
  else if (hangTw > 0) styles.push(`text-indent:-${twipsToPtStr(hangTw)}`);
}

function formatParagraphStyleFontCss(resolvedStyle: DocxStyleResolved | undefined): string | null {
  if (!resolvedStyle) return null;
  const asc = resolvedStyle.asciiFontFamily;
  const ea = resolvedStyle.eastAsiaFontFamily;
  const hasNonDefAsc = Boolean(asc && asc !== "Calibri" && asc !== "SimSun" && asc !== "宋体");
  if (hasNonDefAsc && ea && asc !== ea) {
    return `font-family:'${escapeXml(asc!)}','${escapeXml(ea)}',sans-serif`;
  }
  const single = resolvedStyle.fontFamily;
  if (single && single !== "SimSun" && single !== "宋体" && single !== "Calibri") {
    return `font-family:'${escapeXml(single)}',sans-serif`;
  }
  return null;
}

function appendParaShadingAndBorders(
  pPr: LiteElement | undefined,
  resolvedStyle: DocxStyleResolved | undefined,
  isListItem: boolean,
  styles: string[],
  ctx?: DocxImportContext
): void {
  const fontCss = formatParagraphStyleFontCss(resolvedStyle);
  if (fontCss) styles.push(fontCss);
  if (resolvedStyle?.colorHex) styles.push(`color:#${resolvedStyle.colorHex}`);
  const isDefaultSize21 = isDefaultNormalStyleResolved(resolvedStyle) && resolvedStyle?.halfPtSize === 21;
  if (resolvedStyle?.halfPtSize && !isDefaultSize21 && (!resolvedStyle.headingLevel || isListItem)) {
    styles.push(`font-size:${resolvedStyle.halfPtSize / 2}pt`);
  }
  if (resolvedStyle?.isBold && (!resolvedStyle.headingLevel || isListItem)) {
    styles.push("font-weight:700");
  }
  if (resolvedStyle?.isItalic) styles.push("font-style:italic");
  const fillHex = resolveShadingFillHex(findChildByLocal(pPr, "shd"), ctx);
  if (fillHex) styles.push(`background-color:#${fillHex}`);
  const pBdr = findChildByLocal(pPr, "pBdr");
  if (pBdr) {
    for (const side of ["top", "bottom", "left", "right"] as const) {
      const sideEl = findChildByLocal(pBdr, side);
      const val = getAttrByLocal(sideEl, "val");
      if (sideEl && val && val !== "none") {
        const col = getAttrByLocal(sideEl, "color");
        const hex = col && col !== "auto" ? `#${col}` : "#cbd5e1";
        const cssSt = val === "double" ? "double" : val === "dashed" ? "dashed" : val === "dotted" ? "dotted" : "solid";
        styles.push(`border-${side}:${side === "left" ? "3px" : "1.5px"} ${cssSt} ${hex}`);
        if (side === "left") styles.push("padding-left:10px");
      }
    }
  }
}

function resolveParagraphTag(pPr: LiteElement | undefined, styleDef: DocxStyleResolved | undefined): string {
  const pStyleVal = getAttrByLocal(findChildByLocal(pPr, "pStyle"), "val") ?? "";
  const isToc = /^toc\b/i.test(pStyleVal) || Boolean(styleDef && (/^toc\b/i.test(styleDef.name) || /^toc/i.test(styleDef.styleId)));
  if (styleDef) {
    if (styleDef.headingLevel && styleDef.headingLevel >= 1 && styleDef.headingLevel <= 6) {
      return `h${styleDef.headingLevel}`;
    }
  } else if (!isToc) {
    const directMatch = pStyleVal.match(/^(?:Heading|标题)\s*([1-6])$/i);
    if (directMatch) return `h${directMatch[1]}`;
  }
  if (!isToc) {
    const outlineStr = getAttrByLocal(findChildByLocal(pPr, "outlineLvl"), "val");
    if (outlineStr !== null) {
      const lvl = Number.parseInt(outlineStr, 10);
      if (lvl >= 0 && lvl < 6) return `h${lvl + 1}`;
    }
  }
  if (styleDef?.isBlockquote || /^quote$/i.test(pStyleVal)) return "blockquote";
  return "p";
}

interface SerializedDocxChartMeta {
  tag?: "div" | "figure";
  chartAttr?: string;
  chartType?: string;
  chartData?: string;
}

function resolveImportedChartDataOrFallback(rawJson: string): WriterChartData {
  if (!rawJson) return defaultChartData();
  try {
    const parsed = JSON.parse(rawJson) as Partial<WriterChartData> & { options?: Partial<WriterChartData["options"]> };
    if (!Array.isArray(parsed.categories) || !Array.isArray(parsed.values)) return defaultChartData();
    const options = { ...DEFAULT_CHART_OPTIONS };
    for (const key of Object.keys(DEFAULT_CHART_OPTIONS) as WriterChartOptionKey[]) {
      const flag = parsed.options?.[key];
      if (typeof flag === "boolean") options[key] = flag;
    }
    return {
      title: String(parsed.title ?? ""),
      categories: parsed.categories.map(String),
      values: parsed.values.map(Number),
      options,
      stylePreset: parsed.stylePreset,
      customFill: parsed.customFill,
      activeElement: parsed.activeElement
    };
  } catch (parseErr: unknown) {
    return parseErr instanceof Error ? defaultChartData() : defaultChartData();
  }
}

function tryConvertParagraphToChartBlockHtml(pEl: LiteElement): string | null {
  const docPr = findDescendantsByLocal(pEl, "docPr").find((node) => {
    const nm = getAttrByLocal(node, "name") ?? "";
    const ds = getAttrByLocal(node, "descr") ?? "";
    return nm.startsWith("WoChart_") || ds.startsWith("wo-chart-meta:");
  });
  if (!docPr) return null;
  const descrRaw = getAttrByLocal(docPr, "descr") ?? "";
  const nameRaw = getAttrByLocal(docPr, "name") ?? "WoChart_column";
  let meta: SerializedDocxChartMeta = {};
  if (descrRaw.startsWith("wo-chart-meta:")) {
    try {
      meta = JSON.parse(decodeURIComponent(descrRaw.slice(14))) as SerializedDocxChartMeta;
    } catch (metaErr: unknown) {
      if (metaErr instanceof Error && metaErr.message.length < 0) return null;
    }
  }
  const rawTypeCandidate = meta.chartType ?? (meta.chartAttr && meta.chartAttr !== "1" ? meta.chartAttr : nameRaw.slice(8));
  const chartType: WriterChartType = (SUPPORTED_CHART_TYPES as readonly string[]).includes(rawTypeCandidate)
    ? (rawTypeCandidate as WriterChartType)
    : "column";
  const renderedFigure = buildChartHtml(resolveImportedChartDataOrFallback(meta.chartData ?? ""), chartType);
  const innerSvgMatch = renderedFigure.match(/^<figure\b[^>]*>([\s\S]*?)<\/figure>$/i);
  const innerSvg = innerSvgMatch ? innerSvgMatch[1] : renderedFigure;
  const tag = meta.tag === "div" ? "div" : "figure";
  const chartAttrVal = meta.chartAttr ?? "1";
  const typeAttr = meta.chartType ? ` data-wo-chart-type="${escapeXml(meta.chartType)}"` : (tag === "figure" ? ` data-wo-chart-type="${chartType}"` : "");
  const dataAttr = meta.chartData !== undefined ? ` data-wo-chart-data="${escapeXml(meta.chartData)}"` : "";
  return `<${tag} data-wo-chart="${escapeXml(chartAttrVal)}"${typeAttr}${dataAttr} style="margin:12px 0;text-align:center;">${innerSvg}</${tag}>`;
}

function convertParagraphElement(pEl: LiteElement, ctx: DocxImportContext): ParsedBodyItem[] {
  const chartHtml = tryConvertParagraphToChartBlockHtml(pEl);
  if (chartHtml) {
    return [{ kind: "block", html: chartHtml }];
  }
  const pPr = findChildByLocal(pEl, "pPr");
  const pStyleId = getAttrByLocal(findChildByLocal(pPr, "pStyle"), "val") ?? "";
  const styleDef = pStyleId ? ctx.stylesById.get(pStyleId) : ctx.stylesById.get(DEFAULT_PARAGRAPH_STYLE_KEY);
  const tag = resolveParagraphTag(pPr, styleDef);
  const baseHalfPt = styleDef?.halfPtSize ?? 21;
  const isBaseBold = tag.startsWith("h") || Boolean(styleDef?.isBold);
  const inlineRes = convertInlineContainerToHtml(pEl, ctx, baseHalfPt, isBaseBold);
  const pSectPr = findChildByLocal(pPr, "sectPr");

  const bottomBdr = findChildByLocal(findChildByLocal(pPr, "pBdr"), "bottom");
  if (!inlineRes.html && bottomBdr && getAttrByLocal(bottomBdr, "val") !== "none" && !pSectPr) {
    return [{ kind: "block", html: `<hr style="margin:12px 0;border:none;border-top:1px solid #d9dfe8;"/>` }];
  }
  if (!inlineRes.html && inlineRes.breakMarkers.length > 0 && !pSectPr) {
    return inlineRes.breakMarkers.map((mk) => ({ kind: "block", html: buildBreakBlockHtml(mk) }));
  }
  if (pSectPr && !inlineRes.html && inlineRes.breakMarkers.length === 0) {
    const secType = getAttrByLocal(findChildByLocal(pSectPr, "type"), "val") ?? "nextPage";
    return [{ kind: "block", html: buildBreakBlockHtml(secType === "continuous" ? "" : secType, secType, extractSectionBreakAttrs(pSectPr)) }];
  }
  const trimmedInline = inlineRes.html.trim();
  if (!pSectPr && inlineRes.breakMarkers.length === 0 && /^<div\s+[^>]*(?:data-wo-shape=|data-wo-textbox=|data-wo-smartart=)[\s\S]*<\/div>$/i.test(trimmedInline)) {
    return [{ kind: "block", html: trimmedInline }];
  }

  const { numId, ilvl } = resolveParagraphNumBinding(pPr, pStyleId, styleDef, ctx);

  const outItems = buildMainParagraphItems(pPr, styleDef, pStyleId, inlineRes.html, numId > 0, numId, ilvl, ctx);
  for (const mk of inlineRes.breakMarkers) outItems.push({ kind: "block", html: buildBreakBlockHtml(mk) });
  if (pSectPr) {
    const secType = getAttrByLocal(findChildByLocal(pSectPr, "type"), "val") ?? "nextPage";
    const inlineWithPrev = inlineRes.breakMarkers.length === 0 && outItems.length > 0 && outItems[outItems.length - 1]!.kind === "block";
    outItems.push({ kind: "block", html: buildBreakBlockHtml(secType === "continuous" ? "" : secType, secType, extractSectionBreakAttrs(pSectPr), inlineWithPrev) });
  }
  return outItems;
}

function resolveParagraphNumBinding(
  pPr: LiteElement | undefined,
  pStyleId: string,
  styleDef: DocxStyleResolved | undefined,
  ctx: DocxImportContext
): { numId: number; ilvl: number } {
  const numPr = findChildByLocal(pPr, "numPr");
  const rawNumId = getAttrByLocal(findChildByLocal(numPr, "numId"), "val");
  const rawIlvl = getAttrByLocal(findChildByLocal(numPr, "ilvl"), "val");
  if (rawNumId !== null) {
    return {
      numId: Number.parseInt(rawNumId, 10) || 0,
      ilvl: Math.max(0, rawIlvl !== null ? Number.parseInt(rawIlvl, 10) : (styleDef?.ilvl ?? 0))
    };
  }
  if (styleDef?.numId !== undefined) {
    return {
      numId: styleDef.numId,
      ilvl: Math.max(0, rawIlvl !== null ? Number.parseInt(rawIlvl, 10) : (styleDef.ilvl ?? 0))
    };
  }
  const targetId = (pStyleId || styleDef?.styleId || "").toLowerCase();
  if (targetId) {
    for (const [candidateNumId, numDef] of ctx.numberingById.entries()) {
      for (const [lvlIdx, lvlInfo] of numDef.levels.entries()) {
        if (lvlInfo.linkedStyleId && lvlInfo.linkedStyleId.toLowerCase() === targetId) {
          return { numId: candidateNumId, ilvl: rawIlvl !== null ? Math.max(0, Number.parseInt(rawIlvl, 10)) : lvlIdx };
        }
      }
    }
  }
  return { numId: 0, ilvl: 0 };
}

function extractCustomTabsAttr(pPr: LiteElement | undefined): string {
  const tabsEl = findChildByLocal(pPr, "tabs");
  if (!tabsEl) return "";
  const tabStops = findChildrenByLocal(tabsEl, "tab")
    .map((tEl) => {
      const posTw = Number.parseInt(getAttrByLocal(tEl, "pos") ?? "0", 10);
      const val = getAttrByLocal(tEl, "val") ?? "left";
      const ldrRaw = getAttrByLocal(tEl, "leader") ?? "none";
      const leader = ldrRaw === "dot" ? "dotted" : ldrRaw === "hyphen" ? "dashed" : ldrRaw === "underscore" ? "solid" : ldrRaw === "middleDot" ? "middleDot" : "none";
      return { posTw, align: val === "center" || val === "right" || val === "decimal" ? val : "left", leader };
    })
    .filter((tb) => tb.posTw > 0);
  return tabStops.length > 0 ? `data-wo-tab-stops="${escapeXml(JSON.stringify(tabStops))}"` : "";
}

function appendEastAsiaTypoImportAttrs(pPr: LiteElement | undefined, attrs: string[]): void {
  const optFlagPairs: ReadonlyArray<readonly [string, string, boolean]> = [
    ["snapToGrid", "data-wo-snap-to-grid", true],
    ["kinsoku", "data-wo-kinsoku", true],
    ["overflowPunct", "data-wo-overflow-punct", true],
    ["topLinePunct", "data-wo-top-line-punct", false],
    ["autoSpaceDE", "data-wo-auto-space-de", true],
    ["autoSpaceDN", "data-wo-auto-space-dn", true]
  ];
  for (const [xmlTag, htmlAttr, defaultOn] of optFlagPairs) {
    const node = findChildByLocal(pPr, xmlTag);
    if (!node) continue;
    const isOn = isWordBoolOn(node);
    if (defaultOn && !isOn) attrs.push(`${htmlAttr}="0"`);
    else if (!defaultOn && isOn) attrs.push(`${htmlAttr}="1"`);
  }
  const pPrChange = findChildByLocal(pPr, "pPrChange");
  if (pPrChange) {
    const revAuthor = escapeXml(getAttrByLocal(pPrChange, "author") ?? "Reviewer");
    const revDate = escapeXml(getAttrByLocal(pPrChange, "date") ?? "");
    attrs.push(`data-wo-rev-pfmt="1"`, `data-rev-author="${revAuthor}"`, `data-rev-time="${revDate}"`);
  }
}

function extractPaginationAttrsAndStyles(
  pPr: LiteElement | undefined,
  styleDef: DocxStyleResolved | undefined,
  cssList: string[]
): string {
  const keepLines = isWordBoolOn(findChildByLocal(pPr, "keepLines"));
  const keepNext = isWordBoolOn(findChildByLocal(pPr, "keepNext"));
  const pageBreakBefore = isWordBoolOn(findChildByLocal(pPr, "pageBreakBefore"));
  const widowEl = findChildByLocal(pPr, "widowControl");
  const isWidowOn = widowEl ? isWordBoolOn(widowEl) : null;
  const attrs: string[] = [];
  if (pageBreakBefore) attrs.push('data-wo-page-break-before="1"');
  const framePr = findChildByLocal(pPr, "framePr");
  const dropCapVal = getAttrByLocal(framePr, "dropCap");
  if (dropCapVal === "drop" || dropCapVal === "margin") {
    attrs.push(`data-wo-drop-cap="${dropCapVal === "margin" ? "margin" : "dropped"}"`);
    attrs.push(`data-wo-drop-lines="${escapeXml(getAttrByLocal(framePr, "lines") ?? "3")}"`);
  }
  if (keepLines) { attrs.push('data-wo-keep-lines="1"'); cssList.push("break-inside:avoid"); }
  if (keepNext) { attrs.push('data-wo-keep-next="1"'); cssList.push("break-after:avoid"); }
  if (isWidowOn !== null) {
    attrs.push(`data-wo-widow-control="${isWidowOn ? "1" : "0"}"`);
    if (isWidowOn) cssList.push("orphans:2;widows:2");
  }
  if (isWordBoolOn(findChildByLocal(pPr, "noPunctuationKerning"))) attrs.push('data-wo-no-punct-kerning="1"');
  appendEastAsiaTypoImportAttrs(pPr, attrs);
  const spEl = findChildByLocal(pPr, "spacing");
  const spRule = getAttrByLocal(spEl, "lineRule") ?? (getAttrByLocal(spEl, "line") === null ? styleDef?.lineRule : undefined);
  if (spRule === "atLeast" || spRule === "exact") attrs.push(`data-wo-line-rule="${spRule}"`);
  const tabsAttr = extractCustomTabsAttr(pPr);
  if (tabsAttr) attrs.push(tabsAttr);
  return attrs.length > 0 ? ` ${attrs.join(" ")}` : "";
}

const HEADING_FALLBACK_PT: Readonly<Record<string, number>> = {
  h1: 22,
  h2: 18,
  h3: 15,
  h4: 13,
  h5: 11,
  h6: 10.5
};

function advanceImportedListMarker(ctx: DocxImportContext, numId: number, ilvl: number): string {
  ctx.listCountersByNumId ??= new Map<number, { values: number[]; started: boolean[] }>();
  const numDef = ctx.numberingById.get(numId);
  let state = ctx.listCountersByNumId.get(numId);
  if (!state) {
    const values = Array.from({ length: 9 }, (_unused, lvlIdx) => (numDef?.levels.get(lvlIdx)?.start ?? 1) - 1);
    const started = Array.from({ length: 9 }, () => false);
    state = { values, started };
    ctx.listCountersByNumId.set(numId, state);
  }
  const clamped = Math.max(0, Math.min(8, ilvl));
  for (let upper = 0; upper < clamped; upper += 1) {
    if (!state.started[upper]) {
      state.values[upper] = numDef?.levels.get(upper)?.start ?? 1;
      state.started[upper] = true;
    }
  }
  const curStart = numDef?.levels.get(clamped)?.start ?? 1;
  state.values[clamped] = state.started[clamped] ? state.values[clamped] + 1 : curStart;
  state.started[clamped] = true;
  for (let lower = clamped + 1; lower < 9; lower += 1) {
    const restartRule = numDef?.levels.get(lower)?.lvlRestart;
    if (restartRule === 0 || (restartRule !== undefined && clamped + 1 > restartRule)) continue;
    state.values[lower] = (numDef?.levels.get(lower)?.start ?? 1) - 1;
    state.started[lower] = false;
  }
  return formatOoxmlLevelMarkerText(numDef?.levels, state.values, clamped);
}

function shouldEmitExplicitListMarkerAttr(
  listType: "ul" | "ol" | "outline",
  ilvl: number,
  lvlInfo: DocxNumberingLevelInfo | undefined,
  markerText: string
): boolean {
  if (!markerText) return false;
  if (listType === "outline" || ilvl > 0) return true;
  if (listType === "ul") return markerText !== "•";
  const tpl = lvlInfo?.lvlText ?? "%1.";
  if (tpl !== "%1.") return true;
  const fmt = lvlInfo?.numFmt ?? "decimal";
  return !["decimal", "upperRoman", "lowerRoman", "upperLetter", "lowerLetter"].includes(fmt);
}

function isHeadingLinkedOutlineNumDef(
  numDef: DocxNumberingResolved | undefined,
  tag: string,
  ilvl: number
): boolean {
  const hMatch = tag.match(/^h([1-6])$/);
  if (!hMatch || !numDef || numDef.levels.size === 0) return false;
  const lvlInfo = numDef.levels.get(ilvl);
  return Boolean(lvlInfo?.linkedStyleId && lvlInfo.linkedStyleId.toLowerCase() === `heading${hMatch[1]}`);
}

function buildListItemBlockItem(
  pPr: LiteElement | undefined,
  tag: string,
  body: string,
  numId: number,
  ilvl: number,
  cssList: string[],
  commonAttrs: string,
  ctx: DocxImportContext
): ParsedBodyItem {
  const numDef = ctx.numberingById.get(numId);
  const listType: "ul" | "ol" | "outline" = numDef?.isBullet ? "ul" : numDef?.isMultiLevel ? "outline" : "ol";
  const lvlInfo = numDef?.levels.get(ilvl);
  const markerText = advanceImportedListMarker(ctx, numId, ilvl);
  const extraAttrs: string[] = [];
  if (listType === "outline" || ilvl > 0) extraAttrs.push(`data-wo-list-level="${ilvl}"`);
  if (/^h[1-6]$/.test(tag)) {
    extraAttrs.push(`data-wo-orig-tag="${tag}"`, `data-wo-outline-level="${tag.slice(1)}"`);
    if (!cssList.some((rule) => rule.startsWith("font-size:"))) {
      cssList.push(`font-size:${HEADING_FALLBACK_PT[tag] ?? 14}pt`);
    }
    if (!cssList.some((rule) => rule.startsWith("font-weight:"))) cssList.push("font-weight:700");
  }
  const indEl = findChildByLocal(pPr, "ind");
  const rawLeft = getAttrByLocal(indEl, "left");
  const rawHang = getAttrByLocal(indEl, "hanging");
  const effectiveLeftTw = rawLeft !== null ? Number.parseInt(rawLeft, 10) : (lvlInfo?.leftTw ?? (ilvl + 1) * 420);
  const effectiveHangTw = rawHang !== null ? Number.parseInt(rawHang, 10) : lvlInfo?.hangingTw;
  const extraLeftTw = Math.max(0, effectiveLeftTw - 420);
  if ((ilvl > 0 || effectiveLeftTw > 420) && extraLeftTw > 0 && !cssList.some((rule) => rule.startsWith("margin-left:"))) {
    cssList.push(`margin-left:${twipsToPtStr(extraLeftTw)}`);
  }
  if (shouldEmitExplicitListMarkerAttr(listType, ilvl, lvlInfo, markerText)) {
    extraAttrs.push(`data-wo-list-marker="${escapeXml(markerText)}"`);
  }
  appendListLevelGeometryAttrs(extraAttrs, effectiveLeftTw, effectiveHangTw, listType, lvlInfo);
  const mergedAttrs = extraAttrs.length > 0 ? ` ${extraAttrs.join(" ")}${commonAttrs}` : commonAttrs;
  const listStyleAttr = cssList.length > 0 ? ` style="${cssList.join(";")}"` : "";
  return { kind: "listItem", numId, ilvl, listType, html: `<li${mergedAttrs}${listStyleAttr}>${body}</li>` };
}

function appendListLevelGeometryAttrs(
  extraAttrs: string[],
  effectiveLeftTw: number,
  effectiveHangTw: number | undefined,
  listType: "ul" | "ol" | "outline",
  lvlInfo: DocxNumberingLevelInfo | undefined
): void {
  if (effectiveHangTw !== undefined && (effectiveLeftTw >= 360 || listType === "outline")) {
    extraAttrs.push(`data-wo-number-position-tw="${Math.max(0, effectiveLeftTw - effectiveHangTw)}"`);
  }
  if (lvlInfo?.tabPosTw !== undefined && lvlInfo.tabPosTw > 0) {
    extraAttrs.push(`data-wo-number-tab-pos-tw="${lvlInfo.tabPosTw}"`);
  }
  if (lvlInfo?.lvlJc && lvlInfo.lvlJc !== "left") extraAttrs.push(`data-wo-number-align="${lvlInfo.lvlJc}"`);
  if (lvlInfo?.suff === "nothing") extraAttrs.push('data-wo-follow-with="none"');
  else if (lvlInfo?.suff === "space") extraAttrs.push('data-wo-follow-with="space"');
  else if (lvlInfo?.suff === "tab") extraAttrs.push('data-wo-follow-with="tab"');
  if (lvlInfo?.halfPtSize) extraAttrs.push(`data-wo-marker-half-pt="${lvlInfo.halfPtSize}"`);
}

function buildHeadingOutlineMarkerAttrs(
  pPr: LiteElement | undefined,
  lvlInfo: DocxNumberingLevelInfo | undefined,
  markerText: string
): string {
  const attrs: string[] = [];
  const escapedMarker = markerText ? escapeXml(markerText) : "";
  if (escapedMarker) {
    attrs.push(`data-wo-list-marker="${escapedMarker}"`, `data-wo-heading-marker="${escapedMarker}"`);
  }
  const indEl = findChildByLocal(pPr, "ind");
  const rawLeft = getAttrByLocal(indEl, "left");
  const rawHang = getAttrByLocal(indEl, "hanging");
  const effectiveLeftTw = rawLeft !== null ? Number.parseInt(rawLeft, 10) : lvlInfo?.leftTw;
  const effectiveHangTw = rawHang !== null ? Number.parseInt(rawHang, 10) : lvlInfo?.hangingTw;
  if (effectiveLeftTw !== undefined && effectiveHangTw !== undefined) {
    attrs.push(`data-wo-number-position-tw="${Math.max(0, effectiveLeftTw - effectiveHangTw)}"`);
  }
  if (lvlInfo?.tabPosTw !== undefined && lvlInfo.tabPosTw > 0) {
    attrs.push(`data-wo-number-tab-pos-tw="${lvlInfo.tabPosTw}"`);
  }
  if (lvlInfo?.lvlJc && lvlInfo.lvlJc !== "left") attrs.push(`data-wo-number-align="${lvlInfo.lvlJc}"`);
  if (lvlInfo?.suff === "nothing") attrs.push('data-wo-follow-with="none"');
  else if (lvlInfo?.suff === "space") attrs.push('data-wo-follow-with="space"');
  else if (lvlInfo?.suff === "tab") attrs.push('data-wo-follow-with="tab"');
  if (lvlInfo?.halfPtSize) attrs.push(`data-wo-marker-half-pt="${lvlInfo.halfPtSize}"`);
  return attrs.length > 0 ? ` ${attrs.join(" ")}` : "";
}

function extractParagraphMarkerDelAttrs(pPr: LiteElement | undefined): string {
  const pRPrDel = findChildByLocal(findChildByLocal(pPr, "rPr"), "del");
  if (!pRPrDel) return "";
  const attrs: string[] = ['data-wo-ppr-del="1"'];
  const author = getAttrByLocal(pRPrDel, "author");
  const dateVal = getAttrByLocal(pRPrDel, "date");
  if (author) attrs.push(`data-wo-ppr-del-author="${escapeXml(author)}"`);
  if (dateVal) attrs.push(`data-wo-ppr-del-date="${escapeXml(dateVal)}"`);
  return ` ${attrs.join(" ")}`;
}

function buildMainParagraphItems(
  pPr: LiteElement | undefined,
  styleDef: DocxStyleResolved | undefined,
  explicitStyleId: string,
  innerHtml: string,
  isList: boolean,
  numId: number,
  ilvl: number,
  ctx: DocxImportContext
): ParsedBodyItem[] {
  const tag = resolveParagraphTag(pPr, styleDef);
  const numDef = isList ? ctx.numberingById.get(numId) : undefined;
  const isLinkedHeadingOutline = isList && isHeadingLinkedOutlineNumDef(numDef, tag, ilvl);
  const cssList = extractParagraphBoxStyles(pPr, styleDef, isList && !isLinkedHeadingOutline, ctx);
  const pageAttrs = extractPaginationAttrsAndStyles(pPr, styleDef, cssList);
  const pPrDelAttrs = extractParagraphMarkerDelAttrs(pPr);
  const styleAttr = cssList.length > 0 ? ` style="${cssList.join(";")}"` : "";
  const suppressAttr = isWordBoolOn(findChildByLocal(pPr, "suppressLineNumbers")) ? ` data-wo-line-num-suppress="1"` : "";
  const textAlignment = getAttrByLocal(findChildByLocal(pPr, "textAlignment"), "val");
  const alignAttr = textAlignment ? ` data-wo-text-alignment="${escapeXml(textAlignment)}"` : "";
  const dualFontAttrs =
    styleDef?.asciiFontFamily && styleDef.eastAsiaFontFamily && styleDef.asciiFontFamily !== "Calibri" && styleDef.asciiFontFamily !== styleDef.eastAsiaFontFamily
      ? ` data-wo-font-ascii="${escapeXml(styleDef.asciiFontFamily)}" data-wo-font-ea="${escapeXml(styleDef.eastAsiaFontFamily)}"`
      : "";
  const commonAttrs = `${suppressAttr}${alignAttr}${dualFontAttrs}${pPrDelAttrs}${pageAttrs}`;
  const body = innerHtml || "<br/>";
  if (isLinkedHeadingOutline) {
    const markerText = advanceImportedListMarker(ctx, numId, ilvl);
    const lvlInfo = numDef?.levels.get(ilvl);
    const markerAttr = buildHeadingOutlineMarkerAttrs(pPr, lvlInfo, markerText);
    return [{ kind: "block", headingOutlineNumId: numId, html: `<${tag}${markerAttr}${commonAttrs}${styleAttr}>${body}</${tag}>` }];
  }
  if (isList) {
    return [buildListItemBlockItem(pPr, tag, body, numId, ilvl, cssList, commonAttrs, ctx)];
  }
  const resolvedId = explicitStyleId || styleDef?.styleId || "";
  const emitStyleAttr = Boolean(resolvedId && tag === "p" && resolvedId !== "Normal" && resolvedId !== "a" && !styleDef?.isDefault);
  const customStAttr = emitStyleAttr ? ` data-wo-style-id="${escapeXml(resolvedId)}"` : "";
  return [{ kind: "block", html: `<${tag}${customStAttr}${commonAttrs}${styleAttr}>${body}</${tag}>` }];
}

interface TableCellSlot {
  tcEl: LiteElement;
  colStart: number;
  colSpan: number;
  rowSpan: number;
  isSkipped: boolean;
  contBottomBdrEl?: LiteElement;
}

function analyzeTableGridSlots(trElements: readonly LiteElement[]): TableCellSlot[][] {
  const rowSlots: TableCellSlot[][] = [];
  const activeVerticalOwners = new Map<number, TableCellSlot>();

  for (const trEl of trElements) {
    const currentRow: TableCellSlot[] = [];
    const trPr = findChildByLocal(trEl, "trPr");
    const gridBefore = Math.max(0, Number.parseInt(getAttrByLocal(findChildByLocal(trPr, "gridBefore"), "val") ?? "0", 10) || 0);
    for (let i = 0; i < gridBefore; i += 1) activeVerticalOwners.delete(i);
    let colCursor = gridBefore;
    for (const tcEl of findChildrenByLocal(trEl, "tc")) {
      const tcPr = findChildByLocal(tcEl, "tcPr");
      const colSpan = Math.max(1, Number.parseInt(getAttrByLocal(findChildByLocal(tcPr, "gridSpan"), "val") ?? "1", 10) || 1);
      const vMergeEl = findChildByLocal(tcPr, "vMerge");
      const vMergeVal = getAttrByLocal(vMergeEl, "val");
      const isContinue = Boolean(vMergeEl && vMergeVal !== "restart");
      const owner = activeVerticalOwners.get(colCursor);

      if (isContinue && owner) {
        if (colCursor === (Array.from(activeVerticalOwners.entries()).find(([, s]) => s === owner)?.[0] ?? colCursor)) {
          owner.rowSpan += 1;
          const contBot = findChildByLocal(findChildByLocal(tcPr, "tcBorders"), "bottom");
          if (contBot) owner.contBottomBdrEl = contBot;
        }
        currentRow.push({ tcEl, colStart: colCursor, colSpan, rowSpan: 1, isSkipped: true });
      } else {
        const slot: TableCellSlot = { tcEl, colStart: colCursor, colSpan, rowSpan: 1, isSkipped: false };
        currentRow.push(slot);
        if (vMergeEl && vMergeVal === "restart") {
          for (let i = 0; i < colSpan; i += 1) activeVerticalOwners.set(colCursor + i, slot);
        } else {
          for (let i = 0; i < colSpan; i += 1) activeVerticalOwners.delete(colCursor + i);
        }
      }
      colCursor += colSpan;
    }
    rowSlots.push(currentRow);
  }
  return rowSlots;
}

interface TableImportLayoutMeta {
  effectiveBorders?: DocxTableBordersSpec;
  colGridWidthsTw: number[];
  defaultPaddingCss: string;
  tableBoxCss: string;
  hasAnyVisibleBorder: boolean;
  tblWType: string;
  tblWVal: string | null;
  tblJc: string;
  tblCellMarJson: string | null;
  tblStyleId: string;
  tblStyleDef?: DocxStyleResolved;
  tblLook?: DocxTableLookSpec;
}

function parseCellMarginTwipsRecord(marEl: LiteElement | undefined): { top: number; right: number; bottom: number; left: number } | null {
  if (!marEl) return null;
  const readTw = (side: string, altSide: string, defTw: number): number => {
    const el = findChildByLocal(marEl, side) ?? findChildByLocal(marEl, altSide);
    const raw = getAttrByLocal(el, "w");
    return raw !== null ? Math.max(0, Number.parseInt(raw, 10) || 0) : defTw;
  };
  return {
    top: readTw("top", "top", 0),
    right: readTw("right", "end", 108),
    bottom: readTw("bottom", "bottom", 0),
    left: readTw("left", "start", 108)
  };
}

function parseCellMarginContainerCss(marEl: LiteElement | undefined, fallbackCss: string): string {
  const rec = parseCellMarginTwipsRecord(marEl);
  if (!rec) return fallbackCss;
  return `padding:${twipsToPtStr(rec.top)} ${twipsToPtStr(rec.right)} ${twipsToPtStr(rec.bottom)} ${twipsToPtStr(rec.left)}`;
}

function formatBorderSpecToCss(spec: DocxBorderSideSpec | undefined): string | null {
  if (!spec) return null;
  if (spec.val === "none" || spec.val === "nil") return "none";
  const ptWidth = Math.max(0.25, Math.round((spec.szEighthPt / 8) * 100) / 100);
  const cssKind = spec.val === "double" ? "double" : spec.val === "dashed" || spec.val === "dashSmallGap" ? "dashed" : spec.val === "dotted" ? "dotted" : "solid";
  return `${ptWidth}pt ${cssKind} #${spec.colorHex || "000000"}`;
}

function extractTableLayoutMeta(tblEl: LiteElement, ctx: DocxImportContext): TableImportLayoutMeta {
  const tblPr = findChildByLocal(tblEl, "tblPr");
  const tblStyleId = getAttrByLocal(findChildByLocal(tblPr, "tblStyle"), "val") ?? "";
  const tblStyleDef = tblStyleId ? ctx.stylesById.get(tblStyleId) : undefined;
  const tblLook = parseTblLookElement(findChildByLocal(tblPr, "tblLook"));
  const styleBorders = tblStyleDef?.tableBorders;
  const themeLike = ctx.themeColorsBySlot
    ? { majorLatinFont: "Calibri Light", majorEastAsiaFont: "宋体", minorLatinFont: "Calibri", minorEastAsiaFont: "宋体", colorsBySlot: ctx.themeColorsBySlot }
    : undefined;
  const directBorders = parseTableBordersElement(findChildByLocal(tblPr, "tblBorders"), themeLike);
  const effectiveBorders: DocxTableBordersSpec | undefined = directBorders || styleBorders ? { ...styleBorders, ...directBorders } : undefined;
  const colGridWidthsTw = findChildrenByLocal(findChildByLocal(tblEl, "tblGrid"), "gridCol").map((colEl) => Math.max(0, Number.parseInt(getAttrByLocal(colEl, "w") ?? "0", 10) || 0));
  const tblCellMarEl = findChildByLocal(tblPr, "tblCellMar");
  const tblMarRec = parseCellMarginTwipsRecord(tblCellMarEl);
  const defaultPaddingCss = parseCellMarginContainerCss(tblCellMarEl, "padding:2pt 5.4pt");
  const tblWEl = findChildByLocal(tblPr, "tblW");
  const wType = getAttrByLocal(tblWEl, "type") ?? "";
  const rawWVal = getAttrByLocal(tblWEl, "w");
  const jcVal = getAttrByLocal(findChildByLocal(tblPr, "jc"), "val") ?? "";
  const tableBoxCss = resolveTableBoxLayoutCss(tblPr, wType, rawWVal, jcVal);
  const hasVisibleInTbl = Boolean(effectiveBorders && Object.values(effectiveBorders).some((sd) => sd && sd.val !== "none" && sd.val !== "nil"));
  return {
    effectiveBorders,
    colGridWidthsTw,
    defaultPaddingCss,
    tableBoxCss,
    hasAnyVisibleBorder: hasVisibleInTbl,
    tblWType: wType,
    tblWVal: rawWVal,
    tblJc: jcVal,
    tblCellMarJson: tblMarRec ? JSON.stringify(tblMarRec) : null,
    tblStyleId,
    tblStyleDef,
    tblLook
  };
}

function resolveCellSideBorderCss(
  side: "top" | "bottom" | "left" | "right",
  tcBorders: LiteElement | undefined,
  slot: TableCellSlot,
  rowIdx: number,
  rowCount: number,
  totalCols: number,
  meta: TableImportLayoutMeta,
  ctx: DocxImportContext
): string | null {
  const sEl = findChildByLocal(tcBorders, side) ?? (side === "bottom" ? slot.contBottomBdrEl : undefined);
  if (sEl) {
    const bVal = getAttrByLocal(sEl, "val") ?? "none";
    if (bVal === "none" || bVal === "nil") return "none";
    const szEighth = Number.parseInt(getAttrByLocal(sEl, "sz") ?? "4", 10) || 4;
    const themeLike = ctx.themeColorsBySlot
      ? { majorLatinFont: "Calibri Light", majorEastAsiaFont: "宋体", minorLatinFont: "Calibri", minorEastAsiaFont: "宋体", colorsBySlot: ctx.themeColorsBySlot }
      : undefined;
    const colorHex = resolveWordColorElementHex(sEl, "color", "themeColor", "themeTint", "themeShade", themeLike) ?? "000000";
    return formatBorderSpecToCss({ val: bVal, szEighthPt: szEighth, colorHex });
  }
  const tblBdr = meta.effectiveBorders;
  if (!tblBdr) return null;
  const colEnd = slot.colStart + slot.colSpan;
  const fallbackSpec =
    side === "top" ? (rowIdx === 0 ? tblBdr.top : tblBdr.insideH)
      : side === "bottom" ? (rowIdx + slot.rowSpan >= rowCount ? tblBdr.bottom : tblBdr.insideH)
        : side === "left" ? (slot.colStart === 0 ? tblBdr.left : tblBdr.insideV)
          : (colEnd >= totalCols ? tblBdr.right : tblBdr.insideV);
  return formatBorderSpecToCss(fallbackSpec);
}

function resolveTableBoxLayoutCss(
  tblPr: LiteElement | undefined,
  wType: string,
  rawWVal: string | null,
  jcVal: string
): string {
  const wVal = Number.parseInt(rawWVal ?? "0", 10) || 0;
  const widthCss =
    wType === "pct" && wVal > 0
      ? `width:${Math.round((wVal / 50) * 100) / 100}%`
      : wType === "dxa" && wVal > 0
        ? `width:${twipsToPtStr(wVal)}`
        : wType === "auto"
          ? "width:auto"
          : "width:100%";
  const layoutCss = getAttrByLocal(findChildByLocal(tblPr, "tblLayout"), "type") === "fixed" ? "table-layout:fixed;" : "";
  const tblIndTw = parseTableIndentTw(findChildByLocal(tblPr, "tblInd"));
  const marginCss =
    jcVal === "center"
      ? "margin:12px auto"
      : jcVal === "right" || jcVal === "end"
        ? "margin:12px 0 12px auto"
        : tblIndTw > 0
          ? `margin:12px 0 12px ${twipsToPtStr(tblIndTw)}`
          : "margin:12px 0";
  return `${widthCss};${layoutCss}border-collapse:collapse;${marginCss};`;
}

function parseTableIndentTw(tblIndEl: LiteElement | undefined): number {
  if (!tblIndEl) return 0;
  const indType = getAttrByLocal(tblIndEl, "type") ?? "dxa";
  if (indType !== "dxa") return 0;
  const rawVal = Number.parseInt(getAttrByLocal(tblIndEl, "w") ?? "0", 10);
  return Number.isFinite(rawVal) && rawVal > 0 ? rawVal : 0;
}

function appendCellNoWrapAndDiagonalCss(tcPr: LiteElement | undefined, tcBorders: LiteElement | undefined, styles: string[]): void {
  if (isWordBoolOn(findChildByLocal(tcPr, "noWrap"))) {
    styles.push("white-space:nowrap");
  }
  const tl2br = findChildByLocal(tcBorders, "tl2br");
  const tr2bl = findChildByLocal(tcBorders, "tr2bl");
  const hasTl2br = Boolean(tl2br && !["none", "nil"].includes(getAttrByLocal(tl2br, "val") ?? "none"));
  const hasTr2bl = Boolean(tr2bl && !["none", "nil"].includes(getAttrByLocal(tr2bl, "val") ?? "none"));
  if (hasTl2br) {
    styles.push("background-image:linear-gradient(to top right,transparent calc(50% - 0.6px),#334155 50%,transparent calc(50% + 0.6px))");
  } else if (hasTr2bl) {
    styles.push("background-image:linear-gradient(to bottom right,transparent calc(50% - 0.6px),#334155 50%,transparent calc(50% + 0.6px))");
  }
}

function appendCellTextDirectionCss(textDirMode: string | undefined, styles: string[]): void {
  if (!textDirMode || textDirMode === "horizontal") return;
  if (textDirMode === "verticalRl") styles.push("writing-mode:vertical-rl", "text-orientation:upright");
  else if (textDirMode === "verticalLr") styles.push("writing-mode:vertical-lr", "text-orientation:upright");
  else if (textDirMode === "rotate270") styles.push("writing-mode:sideways-lr");
  else if (textDirMode === "asianRotate270") styles.push("writing-mode:vertical-rl", "text-orientation:sideways");
}

function extractTableCellBoxStyles(
  tcPr: LiteElement | undefined,
  slot: TableCellSlot,
  rowIdx: number,
  rowCount: number,
  totalCols: number,
  meta: TableImportLayoutMeta,
  ctx: DocxImportContext
): { styles: string[]; hasVisibleCellBdr: boolean; tcWPctVal: number | null; cellTextDir: string | undefined } {
  const styles: string[] = [parseCellMarginContainerCss(findChildByLocal(tcPr, "tcMar"), meta.defaultPaddingCss)];
  const condSpec = resolveConditionalCellStyleForSlot(meta.tblStyleDef, meta.tblLook, rowIdx, rowCount, slot.colStart, totalCols);
  const tcW = findChildByLocal(tcPr, "tcW");
  const wType = getAttrByLocal(tcW, "type") ?? "dxa";
  const wVal = Number.parseInt(getAttrByLocal(tcW, "w") ?? "0", 10);
  const tcWPctVal = wType === "pct" && wVal > 0 ? wVal : null;
  if (wVal > 0 && wType === "dxa") styles.push(`width:${twipsToPtStr(wVal)}`);
  else if (tcWPctVal !== null) styles.push(`width:${Math.round((tcWPctVal / 50) * 100) / 100}%`);
  else if (meta.colGridWidthsTw.length > slot.colStart) {
    const gridSumTw = meta.colGridWidthsTw.slice(slot.colStart, slot.colStart + slot.colSpan).reduce((acc, colW) => acc + colW, 0);
    if (gridSumTw > 0) styles.push(`width:${twipsToPtStr(gridSumTw)}`);
  }
  const fillHex = resolveShadingFillHex(findChildByLocal(tcPr, "shd"), ctx) ?? condSpec.fillHex ?? null;
  if (fillHex) styles.push(`background-color:#${fillHex}`);
  if (condSpec.isBold) styles.push("font-weight:700");
  if (condSpec.isItalic) styles.push("font-style:italic");
  if (condSpec.colorHex) styles.push(`color:#${condSpec.colorHex}`);
  const vAlign = getAttrByLocal(findChildByLocal(tcPr, "vAlign"), "val");
  if (vAlign === "center") styles.push("vertical-align:middle");
  else if (vAlign === "bottom") styles.push("vertical-align:bottom");
  else if (vAlign === "top") styles.push("vertical-align:top");
  const cellTextDir = mapOpenXmlTextDirectionToMode(getAttrByLocal(findChildByLocal(tcPr, "textDirection"), "val") ?? undefined);
  appendCellTextDirectionCss(cellTextDir, styles);
  const tcBorders = findChildByLocal(tcPr, "tcBorders");
  appendCellNoWrapAndDiagonalCss(tcPr, tcBorders, styles);
  const mergedMeta: TableImportLayoutMeta = condSpec.borders
    ? { ...meta, effectiveBorders: { ...(meta.effectiveBorders ?? {}), ...condSpec.borders } }
    : meta;
  let hasVisibleCellBdr = false;
  for (const side of ["top", "bottom", "left", "right"] as const) {
    const sideCss = resolveCellSideBorderCss(side, tcBorders, slot, rowIdx, rowCount, totalCols, mergedMeta, ctx);
    if (sideCss) {
      styles.push(`border-${side}:${sideCss}`);
      if (sideCss !== "none") hasVisibleCellBdr = true;
    }
  }
  return { styles, hasVisibleCellBdr, tcWPctVal, cellTextDir };
}

function renderTableCellSlot(
  slot: TableCellSlot,
  isHeaderCell: boolean,
  rowIdx: number,
  rowCount: number,
  totalCols: number,
  meta: TableImportLayoutMeta,
  ctx: DocxImportContext
): { html: string; hasVisibleCellBdr: boolean } {
  const { styles, hasVisibleCellBdr, tcWPctVal, cellTextDir } = extractTableCellBoxStyles(findChildByLocal(slot.tcEl, "tcPr"), slot, rowIdx, rowCount, totalCols, meta, ctx);
  const innerItems = convertChildElementListWithDropCapMerge(slot.tcEl.children, ctx, true);
  const innerHtml = groupBodyItemsToHtml(innerItems, ctx);
  const tag = isHeaderCell ? "th" : "td";
  const colAttr = slot.colSpan > 1 ? ` colspan="${slot.colSpan}"` : "";
  const rowAttr = slot.rowSpan > 1 ? ` rowspan="${slot.rowSpan}"` : "";
  const pctAttr = tcWPctVal !== null ? ` data-wo-tc-w-pct="${tcWPctVal}"` : "";
  const dirAttr = cellTextDir && cellTextDir !== "horizontal" ? ` data-text-direction="${escapeXml(cellTextDir)}"` : "";
  return { html: `<${tag}${colAttr}${rowAttr}${pctAttr}${dirAttr} style="${styles.join(";")}">${innerHtml}</${tag}>`, hasVisibleCellBdr };
}

function renderSingleXmlTableRow(
  trEl: LiteElement,
  rowSlots: readonly TableCellSlot[],
  rowIdx: number,
  rowCount: number,
  totalCols: number,
  stillInLeadingHeader: boolean,
  meta: TableImportLayoutMeta,
  ctx: DocxImportContext
): { rowHtml: string; isTheadRow: boolean; nextLeadingHeader: boolean; hasVisibleBdr: boolean } {
  const trPr = findChildByLocal(trEl, "trPr");
  const isRepeat = isWordBoolOn(findChildByLocal(trPr, "tblHeader"));
  const nextLeadingHeader = stillInLeadingHeader && isRepeat;
  const isTheadRow = isRepeat && nextLeadingHeader;
  const isCantSplit = isWordBoolOn(findChildByLocal(trPr, "cantSplit"));
  const trHeightEl = findChildByLocal(trPr, "trHeight");
  const trHeightVal = Number.parseInt(getAttrByLocal(trHeightEl, "val") ?? "0", 10);
  const hRule = getAttrByLocal(trHeightEl, "hRule");
  const gridBefore = Math.max(0, Number.parseInt(getAttrByLocal(findChildByLocal(trPr, "gridBefore"), "val") ?? "0", 10) || 0);
  const gridAfter = Math.max(0, Number.parseInt(getAttrByLocal(findChildByLocal(trPr, "gridAfter"), "val") ?? "0", 10) || 0);
  const trAttrs = [
    isRepeat ? `data-wo-repeat-header="1"` : "",
    isCantSplit ? `data-wo-cant-split="1"` : "",
    hRule === "exact" ? `data-wo-tr-hrule="exact"` : "",
    gridBefore > 0 ? `data-wo-grid-before="${gridBefore}"` : "",
    gridAfter > 0 ? `data-wo-grid-after="${gridAfter}"` : ""
  ].filter(Boolean);
  const trStyles = [trHeightVal > 0 ? `height:${twipsToPtStr(trHeightVal)}` : "", isCantSplit ? "break-inside:avoid" : ""].filter(Boolean);
  let hasVisibleBdr = false;
  const cellHtmls = rowSlots.filter((slot) => !slot.isSkipped).map((slot) => {
    const rendered = renderTableCellSlot(slot, isTheadRow, rowIdx, rowCount, totalCols, meta, ctx);
    if (rendered.hasVisibleCellBdr) hasVisibleBdr = true;
    return rendered.html;
  });
  if (gridBefore > 0) {
    const spanAttr = gridBefore > 1 ? ` colspan="${gridBefore}"` : "";
    cellHtmls.unshift(`<td${spanAttr} data-wo-grid-spacer="before" style="border:none;background:transparent"></td>`);
  }
  const attrStr = trAttrs.length > 0 ? ` ${trAttrs.join(" ")}` : "";
  const trStyle = trStyles.length > 0 ? ` style="${trStyles.join(";")}"` : "";
  return { rowHtml: `<tr${attrStr}${trStyle}>${cellHtmls.join("")}</tr>`, isTheadRow, nextLeadingHeader, hasVisibleBdr };
}

function buildTableDataAttributes(tblEl: LiteElement, meta: TableImportLayoutMeta, anyVisibleCellBdr: boolean, hasThead: boolean): string {
  const tblPr = findChildByLocal(tblEl, "tblPr");
  const attrs: string[] = [];
  if (findChildByLocal(tblPr, "tblpPr")) attrs.push('data-wo-tbl-floating="1"');
  if (!anyVisibleCellBdr) attrs.push('data-wo-borderless="1"');
  if (hasThead) attrs.push('data-wo-repeat-header="1"', 'data-repeat-header="1"');
  if (meta.tblWType) attrs.push(`data-wo-tbl-w-type="${escapeXml(meta.tblWType)}"`);
  if (meta.tblWVal !== null) attrs.push(`data-wo-tbl-w-val="${escapeXml(meta.tblWVal)}"`);
  if (meta.tblJc) attrs.push(`data-wo-tbl-jc="${escapeXml(meta.tblJc)}"`);
  if (meta.tblCellMarJson) attrs.push(`data-wo-tbl-cell-mar="${escapeXml(meta.tblCellMarJson)}"`);
  if (meta.tblStyleId) attrs.push(`data-wo-tbl-style="${escapeXml(meta.tblStyleId)}"`);
  if (meta.tblLook) attrs.push(`data-wo-tbl-look="${escapeXml(JSON.stringify(meta.tblLook))}"`);
  return attrs.length > 0 ? ` ${attrs.join(" ")}` : "";
}

function convertXmlTableToHtml(tblEl: LiteElement, ctx: DocxImportContext): string {
  const trElements = findChildrenByLocal(tblEl, "tr");
  if (trElements.length === 0) return "";
  const slotsMatrix = analyzeTableGridSlots(trElements);
  const meta = extractTableLayoutMeta(tblEl, ctx);
  const totalCols = Math.max(1, meta.colGridWidthsTw.length, ...slotsMatrix.map((row) => row.reduce((acc, sl) => acc + sl.colSpan, 0)));
  const headerRowXmls: string[] = [];
  const bodyRowXmls: string[] = [];
  let stillInLeadingHeader = true;
  let anyVisibleCellBdr = meta.hasAnyVisibleBorder;

  for (let i = 0; i < trElements.length; i += 1) {
    const rowOut = renderSingleXmlTableRow(trElements[i]!, slotsMatrix[i]!, i, trElements.length, totalCols, stillInLeadingHeader, meta, ctx);
    stillInLeadingHeader = rowOut.nextLeadingHeader;
    if (rowOut.hasVisibleBdr) anyVisibleCellBdr = true;
    if (rowOut.isTheadRow) headerRowXmls.push(rowOut.rowHtml);
    else bodyRowXmls.push(rowOut.rowHtml);
  }
  const tableAttrs = buildTableDataAttributes(tblEl, meta, anyVisibleCellBdr, headerRowXmls.length > 0);
  const theadHtml = headerRowXmls.length > 0 ? `<thead>${headerRowXmls.join("")}</thead>` : "";
  const tbodyHtml = bodyRowXmls.length > 0 ? `<tbody>${bodyRowXmls.join("")}</tbody>` : "";
  return `<table${tableAttrs} style="${meta.tableBoxCss}">${theadHtml}${tbodyHtml}</table>`;
}

function mapOoxmlNumFmtToCss(numFmt: string | undefined): string {
  const map: Record<string, string> = {
    upperRoman: "upper-roman",
    lowerRoman: "lower-roman",
    upperLetter: "upper-alpha",
    lowerLetter: "lower-alpha",
    chineseCounting: "cjk-ideographic"
  };
  return numFmt ? (map[numFmt] ?? "") : "";
}

function hasCustomDocxListLevels(
  tag: "ul" | "ol",
  listType: string,
  levelsMap: ReadonlyMap<number, { ilvl: number; numFmt: string; lvlText?: string; suff?: string; isLgl?: boolean; lvlRestart?: number }> | undefined
): boolean {
  if (!levelsMap || levelsMap.size === 0) return false;
  const stdBullets = new Set(["•", "◦", "▪", ""]);
  for (const lvl of levelsMap.values()) {
    if (lvl.suff && lvl.suff !== "tab") return true;
    if (lvl.isLgl || lvl.lvlRestart !== undefined) return true;
    if (tag === "ul") {
      if (lvl.numFmt !== "bullet" || !stdBullets.has(lvl.lvlText ?? "")) return true;
      continue;
    }
    if (lvl.numFmt !== "decimal") return true;
    const expectedSingle = `%${lvl.ilvl + 1}.`;
    const outlineChain = Array.from({ length: lvl.ilvl + 1 }, (_unused, seqIdx) => `%${seqIdx + 1}`).join(".");
    const expectedText = listType === "outline" ? outlineChain : expectedSingle;
    if (lvl.lvlText && lvl.lvlText !== expectedText) return true;
  }
  return false;
}

function countNonContiguousListGroupsByNumId(items: readonly ParsedBodyItem[]): Map<number, number> {
  const counts = new Map<number, number>();
  let idx = 0;
  while (idx < items.length) {
    const cur = items[idx]!;
    if (cur.kind !== "listItem" || cur.numId === undefined) {
      idx += 1;
      continue;
    }
    const targetNumId = cur.numId;
    counts.set(targetNumId, (counts.get(targetNumId) ?? 0) + 1);
    while (idx < items.length && items[idx]!.kind === "listItem" && items[idx]!.numId === targetNumId) {
      idx += 1;
    }
  }
  return counts;
}

function formatListWrapperElementHtml(
  listType: "ul" | "ol" | "outline",
  targetNumId: number | undefined,
  firstItemIlvl: number,
  effectiveStart: number,
  isMultiGroup: boolean,
  numDef: DocxNumberingResolved | undefined,
  listItems: readonly string[]
): string {
  const tag = listType === "ul" ? "ul" : "ol";
  const lvl0Fmt = numDef?.levels.get(0)?.numFmt;
  const cssType = tag === "ol" ? mapOoxmlNumFmtToCss(lvl0Fmt) : "";
  const fmtAttr = tag === "ol" && lvl0Fmt && lvl0Fmt !== "decimal" ? ` data-wo-num-fmt="${escapeXml(lvl0Fmt)}"` : "";
  const hasExplicitOlStart = tag === "ol" && firstItemIlvl === 0 && effectiveStart !== 1;
  const startAttr = hasExplicitOlStart ? ` start="${effectiveStart}"` : "";
  const adjustedItems = [...listItems];
  if (hasExplicitOlStart && adjustedItems.length > 0 && !adjustedItems[0]!.includes("data-wo-list-start-at=")) {
    const liExtra = ` data-wo-list-start-at="${effectiveStart}"${!isMultiGroup ? ` data-wo-list-restart="1"` : ""}`;
    adjustedItems[0] = adjustedItems[0]!.replace(/^<li\b/, `<li${liExtra}`);
  }
  const groupAttr = targetNumId !== undefined && isMultiGroup ? ` data-wo-num-group-id="${targetNumId}"` : "";
  const styleAttr = cssType ? ` style="list-style-type:${cssType};"` : "";
  const extra = listType === "outline" ? ` data-wo-list="outline"` : "";
  const levelsAttr = hasCustomDocxListLevels(tag, listType, numDef?.levels)
    ? ` data-wo-docx-levels="${escapeXml(JSON.stringify(Array.from(numDef!.levels.values())))}"`
    : "";
  return `<${tag}${extra}${groupAttr}${startAttr}${fmtAttr}${levelsAttr}${styleAttr}>${adjustedItems.join("")}</${tag}>`;
}

function groupBodyItemsToHtml(items: readonly ParsedBodyItem[], ctx?: DocxImportContext): string {
  const blocks: string[] = [];
  const nextTopSeqByNumId = new Map<number, number>();
  const groupCounts = countNonContiguousListGroupsByNumId(items);
  let idx = 0;
  while (idx < items.length) {
    const cur = items[idx]!;
    if (cur.kind !== "listItem") {
      blocks.push(cur.html);
      idx += 1;
      continue;
    }
    const listItems: string[] = [];
    const targetNumId = cur.numId;
    const firstItemIlvl = cur.ilvl ?? 0;
    const listType = cur.listType ?? "ol";
    let consumedTopCount = 0;
    while (idx < items.length && items[idx]!.kind === "listItem" && items[idx]!.numId === targetNumId) {
      listItems.push(items[idx]!.html);
      if ((items[idx]!.ilvl ?? 0) === 0) consumedTopCount += 1;
      idx += 1;
    }
    const numDef = targetNumId !== undefined ? ctx?.numberingById.get(targetNumId) : undefined;
    const baseStart = numDef?.levels.get(0)?.start ?? 1;
    const effectiveStart = targetNumId !== undefined ? (nextTopSeqByNumId.get(targetNumId) ?? baseStart) : baseStart;
    if (targetNumId !== undefined && listType !== "ul" && consumedTopCount > 0) {
      nextTopSeqByNumId.set(targetNumId, effectiveStart + consumedTopCount);
    }
    const isMultiGroup = targetNumId !== undefined && (groupCounts.get(targetNumId) ?? 0) > 1;
    blocks.push(formatListWrapperElementHtml(listType, targetNumId, firstItemIlvl, effectiveStart, isMultiGroup, numDef, listItems));
  }
  return blocks.join("\n") || "<p><br/></p>";
}

function mapOoxmlFmtToNumberStyleId(numFmt: string): NumberStyleId {
  switch (numFmt) {
    case "upperRoman": return 1;
    case "lowerRoman": return 2;
    case "upperLetter": return 3;
    case "lowerLetter": return 4;
    case "decimalEnclosedCircle": return 28;
    case "chineseCounting": return 37;
    case "none": return 255;
    default: return 0;
  }
}

function convertDocxNumDefToOutlineSpecs(numDef: DocxNumberingResolved): OutlineLevelSpec[] {
  return Array.from({ length: 9 }, (_unused, idx) => {
    const lv = numDef.levels.get(idx);
    const followWith: FollowNumberWith = lv?.suff === "nothing" ? "none" : lv?.suff === "space" ? "space" : "tab";
    const hMatch = lv?.linkedStyleId?.match(/^Heading([1-9])$/i);
    const firstTw = lv?.hangingTw ? -lv.hangingTw : (lv?.firstLineTw ?? 0);
    return {
      startAt: lv?.start ?? 1,
      numberStyle: mapOoxmlFmtToNumberStyleId(lv?.numFmt ?? "decimal"),
      formatTemplate: lv?.lvlText ?? `%${idx + 1}.`,
      isLegalStyle: Boolean(lv?.isLgl),
      followWith,
      numberAlignment: lv?.lvlJc ?? "left",
      leftIndentTw: lv?.leftTw ?? 0,
      firstLineIndentTw: firstTw,
      linkedHeadingLevel: hMatch ? Number(hMatch[1]) : 0,
      restartAfterLevel: lv?.lvlRestart !== undefined ? lv.lvlRestart : idx
    };
  });
}

function buildEndnotesSectionHtml(notes: ReadonlyArray<{ id: number; text: string }>): string {
  if (notes.length === 0) return "";
  const items = notes
    .map((nt) => `<div id="wo-en-note-${nt.id}" class="wo-endnote-item"><span class="wo-endnote-back">[${nt.id}] ↑</span> <span contenteditable="true">${escapeXml(nt.text)}</span></div>`)
    .join("");
  return `\n<section class="wo-endnote-section"><hr class="wo-endnote-divider"/>${items}</section>`;
}

function buildFootnotesStoreHtml(notes: ReadonlyArray<{ id: number; text: string }>): string {
  if (notes.length === 0) return "";
  const items = notes
    .map((nt) => `<div id="wo-fn-note-${nt.id}" class="wo-footnote-item"><span class="wo-footnote-back">[${nt.id}]</span> <span contenteditable="true">${escapeXml(nt.text)}</span></div>`)
    .join("");
  return `\n<section class="wo-footnote-store" data-wo-footnote-store="1"><hr class="wo-footnote-divider"/>${items}</section>`;
}

function extractMediaAndEmbeddingParts(files: ReadonlyMap<string, Uint8Array>): {
  mediaDataUrlsByPart: Map<string, string>;
  embeddingsByPart: Map<string, Uint8Array>;
  embeddingDataUrlsByPart: Map<string, string>;
} {
  const mediaDataUrlsByPart = new Map<string, string>();
  const embeddingsByPart = new Map<string, Uint8Array>();
  const embeddingDataUrlsByPart = new Map<string, string>();
  for (const [partName, bytes] of files.entries()) {
    if (partName.startsWith("word/media/")) {
      mediaDataUrlsByPart.set(partName, `data:${guessMimeFromPartName(partName)};base64,${encodeBytesToBase64(bytes)}`);
    } else if (partName.startsWith("word/embeddings/")) {
      embeddingsByPart.set(partName, bytes);
      const mime = guessMimeFromPartName(partName) || "application/octet-stream";
      embeddingDataUrlsByPart.set(partName, `data:${mime};base64,${encodeBytesToBase64(bytes)}`);
    }
  }
  return { mediaDataUrlsByPart, embeddingsByPart, embeddingDataUrlsByPart };
}

function convertTxbxBlockChildrenToHtml(containerEl: LiteElement, ctx: DocxImportContext): string {
  const hasTbl = findChildrenByLocal(containerEl, "tbl").length > 0;
  const hasList = findChildrenByLocal(containerEl, "p").some((pNode) =>
    Boolean(findChildByLocal(findChildByLocal(pNode, "pPr"), "numPr"))
  );
  if (hasTbl || hasList) {
    const subItems = convertChildElementListWithDropCapMerge(containerEl.children, ctx, true);
    return groupBodyItemsToHtml(subItems, ctx);
  }
  const paraSpans: string[] = [];
  for (const childNode of containerEl.children) {
    if (childNode.localName !== "p") continue;
    const built = convertParagraphElement(childNode, ctx);
    for (const item of built) {
      const spanHtml = item.html
        .replace(/^<(?:p|h[1-6]|blockquote)\b([^>]*)>([\s\S]*)<\/(?:p|h[1-6]|blockquote)>$/i, (_full, attrPart: string, innerBody: string) => {
          const hasStyle = /\bstyle="/i.test(attrPart);
          const mergedAttrs = hasStyle
            ? attrPart.replace(/\bstyle="/i, 'style="display:block;')
            : `${attrPart} style="display:block;"`;
          return `<span data-wo-tb-p="1"${mergedAttrs}>${innerBody}</span>`;
        });
      paraSpans.push(spanHtml);
    }
  }
  return paraSpans.join("") || escapeXml(containerEl.textContent || "");
}

function buildImportContextFromArchive(files: ReadonlyMap<string, Uint8Array>): DocxImportContext {
  const decoder = new TextDecoder("utf-8");
  const readUtf8 = (name: string): string | undefined => {
    const bytes = files.get(name);
    return bytes ? decoder.decode(bytes) : undefined;
  };
  const { mediaDataUrlsByPart, embeddingsByPart, embeddingDataUrlsByPart } = extractMediaAndEmbeddingParts(files);
  const customXmlParts = parseCustomXmlPartsFromArchive(files);
  const customXmlPartsByItemId = new Map<string, DocxCustomXmlPart>();
  for (const part of customXmlParts) customXmlPartsByItemId.set(part.itemId.toUpperCase(), part);
  const { signatures, signatureFiles } = parseSignaturesFromArchive(files);
  const parsedTheme = parseDocxThemeXml(readUtf8("word/theme/theme1.xml"));
  const stylesById = parseStylesXml(readUtf8("word/styles.xml"), parsedTheme);
  const embeddedFonts = DocxFontDeobfuscationEngine.extractDeobfuscatedFontsFromArchive(files);
  return {
    relsById: parseRelsXml(readUtf8("word/_rels/document.xml.rels")),
    mediaDataUrlsByPart,
    embeddingsByPart,
    embeddingDataUrlsByPart,
    customXmlParts,
    customXmlPartsByItemId,
    signatures,
    signatureFiles,
    stylesById,
    defaultParagraphStyle: stylesById.get(DEFAULT_PARAGRAPH_STYLE_KEY),
    numberingById: parseNumberingXml(readUtf8("word/numbering.xml")),
    themeColorsBySlot: parsedTheme.colorsBySlot,
    majorLatinFont: parsedTheme.majorLatinFont,
    majorEastAsiaFont: parsedTheme.majorEastAsiaFont,
    minorLatinFont: parsedTheme.minorLatinFont,
    minorEastAsiaFont: parsedTheme.minorEastAsiaFont,
    commentsById: parseCommentsXml(readUtf8("word/comments.xml"), readUtf8("word/commentsExtended.xml")),
    endnotesById: parseNotesXml(readUtf8("word/endnotes.xml"), "endnote"),
    footnotesById: parseNotesXml(readUtf8("word/footnotes.xml"), "footnote"),
    referencedEndnotes: [],
    referencedFootnotes: [],
    embeddedFonts,
    convertBlockChildrenToHtml: convertTxbxBlockChildrenToHtml
  };
}

function buildDocumentProtectionStoreHtml(protection: DocxDocumentProtection | undefined): string {
  if (!protection) return "";
  const attrs: string[] = [
    `data-wo-doc-protection="${escapeXml(protection.edit)}"`,
    `data-wo-protection-enforced="${protection.enforcement ? "1" : "0"}"`
  ];
  if (protection.cryptProviderType) attrs.push(`data-wo-protection-provider="${escapeXml(protection.cryptProviderType)}"`);
  if (protection.cryptAlgorithmClass) attrs.push(`data-wo-protection-alg-class="${escapeXml(protection.cryptAlgorithmClass)}"`);
  if (protection.cryptAlgorithmType) attrs.push(`data-wo-protection-alg-type="${escapeXml(protection.cryptAlgorithmType)}"`);
  if (protection.cryptAlgorithmSid !== undefined) attrs.push(`data-wo-protection-algorithm-sid="${protection.cryptAlgorithmSid}"`);
  if (protection.cryptSpinCount !== undefined) attrs.push(`data-wo-protection-spin-count="${protection.cryptSpinCount}"`);
  if (protection.hash) attrs.push(`data-wo-protection-hash="${escapeXml(protection.hash)}"`);
  if (protection.salt) attrs.push(`data-wo-protection-salt="${escapeXml(protection.salt)}"`);
  return `<div class="wo-protection-meta" ${attrs.join(" ")} style="display:none;" contenteditable="false"></div>`;
}

function buildNotesSettingsStoreHtml(notes?: DocxNotesSettings): string {
  if (!notes || (!notes.footnotePr && !notes.endnotePr)) return "";
  const attrs: string[] = ['class="wo-notes-config-meta"', 'style="display:none;"', 'contenteditable="false"'];
  if (notes.footnotePr?.pos) attrs.push(`data-wo-footnote-pos="${escapeXml(notes.footnotePr.pos)}"`);
  if (notes.footnotePr?.numFmt) attrs.push(`data-wo-footnote-format="${escapeXml(notes.footnotePr.numFmt)}"`);
  if (notes.footnotePr?.numStart !== undefined) attrs.push(`data-wo-footnote-start="${notes.footnotePr.numStart}"`);
  if (notes.footnotePr?.numRestart) attrs.push(`data-wo-footnote-restart="${escapeXml(notes.footnotePr.numRestart)}"`);

  if (notes.endnotePr?.pos) attrs.push(`data-wo-endnote-pos="${escapeXml(notes.endnotePr.pos)}"`);
  if (notes.endnotePr?.numFmt) attrs.push(`data-wo-endnote-format="${escapeXml(notes.endnotePr.numFmt)}"`);
  if (notes.endnotePr?.numStart !== undefined) attrs.push(`data-wo-endnote-start="${notes.endnotePr.numStart}"`);
  if (notes.endnotePr?.numRestart) attrs.push(`data-wo-endnote-restart="${escapeXml(notes.endnotePr.numRestart)}"`);

  return `<div ${attrs.join(" ")}></div>`;
}

interface ParsedTocRowInfo {
  html: string;
  level: number;
}

function extractTocTitleAndPageFromRuns(runs: readonly LiteElement[]): { titleText: string; pageNumText: string } {
  let titleText = "";
  let pageNumText = "1";
  let reachedTab = false;
  let inFieldInstr = false;
  for (const runEl of runs) {
    const fldChar = findChildByLocal(runEl, "fldChar");
    const fldType = getAttrByLocal(fldChar, "fldCharType");
    if (fldType === "begin") { inFieldInstr = true; continue; }
    if (fldType === "separate" || fldType === "end") { inFieldInstr = false; continue; }
    if (inFieldInstr) continue;
    if (findChildByLocal(runEl, "tab")) { reachedTab = true; continue; }
    const txtVal = findChildrenByLocal(runEl, "t").map((el) => el.textContent).join("");
    if (!reachedTab) titleText += txtVal;
    else if (txtVal.trim()) pageNumText = txtVal.trim();
  }
  return { titleText, pageNumText };
}

function parseTocRowHtml(paraEl: LiteElement): ParsedTocRowInfo | null {
  const pPr = findChildByLocal(paraEl, "pPr");
  const pStyle = findChildByLocal(pPr, "pStyle");
  const styleVal = getAttrByLocal(pStyle, "val") ?? "";
  const matchLevel = styleVal.match(/^TOC\s*([1-9])/i);
  if (!matchLevel) return null;
  const level = Math.max(1, Math.min(9, Number.parseInt(matchLevel[1]!, 10) || 1));
  const hyperlink = findChildByLocal(paraEl, "hyperlink");
  const targetAnchor = getAttrByLocal(hyperlink, "anchor") ?? "";
  const runs = findChildrenByLocal(hyperlink ?? paraEl, "r");
  const { titleText, pageNumText } = extractTocTitleAndPageFromRuns(runs);
  const indentPx = (level - 1) * 18;
  const leaderSpan = `<span style="flex:1;overflow:hidden;white-space:nowrap;color:#94a3b8;margin:0 8px;">${".".repeat(48)}</span>`;
  const targetAttr = targetAnchor ? ` data-toc-target="${escapeXml(targetAnchor)}"` : "";
  const html = `<div${targetAttr} data-toc-level="${level}" style="display:flex;align-items:baseline;padding-left:${indentPx}px;line-height:1.75;font-size:12px;"><span><a href="#${escapeXml(targetAnchor)}" style="color:inherit;text-decoration:none;">${escapeXml(titleText.trim())}</a></span>${leaderSpan}<span data-toc-page="1">${escapeXml(pageNumText)}</span></div>`;
  return { html, level };
}

function extractTocMaxLevelFromFieldInstr(sdtContent: LiteElement): number | null {
  const instrParts = findDescendantsByLocal(sdtContent, "instrText").map((el) => el.textContent);
  for (const fldSimpleEl of findDescendantsByLocal(sdtContent, "fldSimple")) {
    const attrInstr = getAttrByLocal(fldSimpleEl, "instr");
    if (attrInstr) instrParts.push(attrInstr);
  }
  const combinedInstr = instrParts.join(" ");
  const rangeMatch = combinedInstr.match(/\bTOC\b[\s\S]*?\\o\s*"?(?:\d+\s*-\s*(\d+)|(\d+))"?/i);
  if (!rangeMatch) return null;
  const parsed = Number.parseInt(rangeMatch[1] ?? rangeMatch[2] ?? "", 10);
  return Number.isFinite(parsed) ? Math.max(1, Math.min(9, parsed)) : null;
}

function tryConvertSdtToToc(sdtEl: LiteElement): string | null {
  const sdtContent = findChildByLocal(sdtEl, "sdtContent");
  if (!sdtContent) return null;
  const sdtPr = findChildByLocal(sdtEl, "sdtPr");
  const docPartGallery = findChildByLocal(findChildByLocal(sdtPr, "docPartObj"), "docPartGallery");
  const isTocGallery = getAttrByLocal(docPartGallery, "val") === "Table of Contents";
  const instrMaxLevel = extractTocMaxLevelFromFieldInstr(sdtContent);
  const hasTocStyle = sdtContent.children.some((childEl) => {
    const pPr = findChildByLocal(childEl, "pPr");
    const val = getAttrByLocal(findChildByLocal(pPr, "pStyle"), "val") ?? "";
    return /^TOC\s*[1-9H]/i.test(val);
  });
  if (!isTocGallery && !hasTocStyle && instrMaxLevel === null) return null;
  const rows: string[] = [];
  let maxRowLevel = 1;
  let tocHeading = "";
  for (const paraEl of sdtContent.children) {
    if (paraEl.localName !== "p") continue;
    const rowInfo = parseTocRowHtml(paraEl);
    if (rowInfo) {
      rows.push(rowInfo.html);
      maxRowLevel = Math.max(maxRowLevel, rowInfo.level);
      continue;
    }
    const pStyleVal = getAttrByLocal(findChildByLocal(findChildByLocal(paraEl, "pPr"), "pStyle"), "val") ?? "";
    const candidateText = findChildrenByLocal(paraEl, "r").flatMap((runEl) => findChildrenByLocal(runEl, "t")).map((el) => el.textContent).join("").trim();
    if (candidateText && (/^TOCHeading$/i.test(pStyleVal) || (!tocHeading && rows.length === 0))) {
      tocHeading = candidateText;
    }
  }
  if (rows.length === 0 && !isTocGallery && instrMaxLevel === null) return null;
  const resolvedMaxLevel = instrMaxLevel ?? Math.max(3, maxRowLevel);
  const resolvedHeading = tocHeading || (isEnglishLocale() ? "Table of Contents" : "目录");
  return `<div data-wo-toc="1" data-toc-max-level="${resolvedMaxLevel}" contenteditable="false" style="margin:12px 0;padding:12px 16px;border:1px solid #cbd5e1;background:#f8fafc;border-radius:4px;"><div style="font-size:15px;font-weight:700;margin-bottom:8px;">${escapeXml(resolvedHeading)}</div>${rows.join("")}</div>`;
}

function convertParaWithOptionalDropCapNext(
  paraEl: LiteElement,
  nextEl: LiteElement | undefined,
  ctx: DocxImportContext,
  inlineSectPrs?: LiteElement[]
): { items: ParsedBodyItem[]; consumedNext: boolean } {
  const dropMeta = extractDropCapFrameMetaFromPara(paraEl);
  if (dropMeta && nextEl && nextEl.localName === "p" && !extractDropCapFrameMetaFromPara(nextEl)) {
    const dropText = paraEl.textContent;
    const nextSect = findChildByLocal(findChildByLocal(nextEl, "pPr"), "sectPr");
    if (nextSect && inlineSectPrs) inlineSectPrs.push(nextSect);
    const bodyConverted = convertParagraphElement(nextEl, ctx);
    if (bodyConverted.length > 0 && dropText) {
      bodyConverted[0] = { ...bodyConverted[0]!, html: mergeDropCapIntoBodyHtml(bodyConverted[0]!.html, dropMeta, dropText) };
    }
    return { items: bodyConverted, consumedNext: true };
  }
  const pSect = findChildByLocal(findChildByLocal(paraEl, "pPr"), "sectPr");
  if (pSect && inlineSectPrs) inlineSectPrs.push(pSect);
  const singleConverted = convertParagraphElement(paraEl, ctx);
  if (dropMeta && singleConverted.length > 0 && !singleConverted[0]!.html.includes("data-wo-drop-char")) {
    const chars = Array.from(paraEl.textContent);
    if (chars.length > 0) {
      singleConverted[0] = {
        ...singleConverted[0]!,
        html: singleConverted[0]!.html.replace(/>/, `>${buildDropCapSpanHtml(chars[0]!, dropMeta)}`)
      };
    }
  }
  return { items: singleConverted, consumedNext: false };
}

function convertChildElementListWithDropCapMerge(
  children: readonly LiteElement[],
  ctx: DocxImportContext,
  skipTrailingEmptyAfterTbl: boolean,
  inlineSectPrs?: LiteElement[]
): ParsedBodyItem[] {
  const parsedItems: ParsedBodyItem[] = [];
  for (let i = 0; i < children.length; i += 1) {
    const child = children[i]!;
    if (child.localName === "p") {
      const prevSibling = i > 0 ? children[i - 1] : undefined;
      if (skipTrailingEmptyAfterTbl && i === children.length - 1 && prevSibling?.localName === "tbl" && child.children.length === 0 && child.textContent === "") {
        continue;
      }
      const res = convertParaWithOptionalDropCapNext(child, children[i + 1], ctx, inlineSectPrs);
      parsedItems.push(...res.items);
      if (res.consumedNext) i += 1;
    } else if (child.localName === "tbl") {
      parsedItems.push({ kind: "block", html: convertXmlTableToHtml(child, ctx) });
    } else if (child.localName === "oMathPara" || child.localName === "oMath") {
      const recoveredLatex = serializeOmmlAstToLatex(parseOmmlXmlToAst(child)) || "x";
      parsedItems.push({ kind: "block", html: `<p>${buildInteractiveOmathNodeHtml(recoveredLatex, "professional", child.localName === "oMathPara")}</p>` });
    } else if (child.localName === "sdt") {
      const tocHtml = tryConvertSdtToToc(child);
      if (tocHtml) parsedItems.push({ kind: "block", html: tocHtml });
      else {
        const sdtContent = findChildByLocal(child, "sdtContent");
        if (sdtContent) parsedItems.push(...convertChildElementListWithDropCapMerge(sdtContent.children, ctx, false, inlineSectPrs));
      }
    }
  }
  return parsedItems;
}

function parseBodyItemsAndSectPr(
  bodyEl: LiteElement,
  ctx: DocxImportContext
): { parsedItems: ParsedBodyItem[]; docSectPr: LiteElement | undefined; inlineSectPrs: LiteElement[] } {
  const inlineSectPrs: LiteElement[] = [];
  const docSectPr = findChildByLocal(bodyEl, "sectPr");
  const parsedItems = convertChildElementListWithDropCapMerge(bodyEl.children, ctx, false, inlineSectPrs);
  clearDocxCommentImportOpenFrames(ctx);
  return { parsedItems, docSectPr, inlineSectPrs };
}

function syncMultiSectRawBundles(
  idx: number,
  slotsRaw: Record<string, DocxRawHfPartBundle> | undefined,
  hasExplicitSlot: Readonly<Record<string, boolean>>,
  prevRaw: Record<string, DocxRawHfPartBundle>,
  targetStore: Record<string, DocxRawHfPartBundle>
): void {
  for (const slotKey of ["default", "first", "even"] as const) {
    if (hasExplicitSlot[slotKey]) {
      const fresh = slotsRaw?.[slotKey];
      if (fresh) prevRaw[slotKey] = fresh;
      else delete prevRaw[slotKey];
    }
    const active = prevRaw[slotKey];
    if (active) {
      targetStore[`${idx}:${slotKey}`] = active;
      if (idx === 0) targetStore[slotKey] = active;
    }
  }
}

function mergeMultiSectionHeadersIntoSetup(
  inlineSectPrs: readonly LiteElement[],
  docSectPr: LiteElement | undefined,
  ctx: DocxImportContext,
  files: ReadonlyMap<string, Uint8Array>,
  headerFooter: DocxHeaderFooterData
): boolean {
  if (inlineSectPrs.length === 0) return false;
  const allSectPrs: Array<LiteElement | undefined> = [...inlineSectPrs, docSectPr];
  const secHdr: Record<number | string, string> = {};
  const secFtr: Record<number | string, string> = {};
  const rawHdrStore: Record<string, DocxRawHfPartBundle> = { ...(headerFooter.rawHeaderParts ?? {}) };
  const rawFtrStore: Record<string, DocxRawHfPartBundle> = { ...(headerFooter.rawFooterParts ?? {}) };
  const prevRawHdr: Record<string, DocxRawHfPartBundle> = {};
  const prevRawFtr: Record<string, DocxRawHfPartBundle> = {};
  let foundAny = false;
  let [prevDefH, prevDefF, prevFstH, prevFstF, prevEvnH, prevEvnF]: Array<string | undefined> = [];
  allSectPrs.forEach((sNode, idx) => {
    const slots = extractSectPrHeaderFooterSlots(sNode, ctx.relsById, files, ctx.stylesById);
    if (slots.isFirstPageDifferent) headerFooter.isFirstPageDifferent = true;
    if (slots.hasBottomRule !== undefined && idx === 0) headerFooter.hasHeaderBottomRule = slots.hasBottomRule;
    syncMultiSectRawBundles(idx, slots.rawHeaderBySlot, { default: slots.defaultHeader !== undefined, first: slots.firstHeader !== undefined, even: slots.evenHeader !== undefined }, prevRawHdr, rawHdrStore);
    syncMultiSectRawBundles(idx, slots.rawFooterBySlot, { default: slots.defaultFooter !== undefined, first: slots.firstFooter !== undefined, even: slots.evenFooter !== undefined }, prevRawFtr, rawFtrStore);
    const [curDefH, curDefF, curFstH, curFstF, curEvnH, curEvnF] = [
      slots.defaultHeader ?? prevDefH, slots.defaultFooter ?? prevDefF, slots.firstHeader ?? prevFstH,
      slots.firstFooter ?? prevFstF, slots.evenHeader ?? prevEvnH, slots.evenFooter ?? prevEvnF
    ];
    if (curDefH !== undefined) { secHdr[idx] = curDefH; foundAny = true; if (idx === 0) headerFooter.headerText = curDefH; }
    if (curDefF !== undefined) { secFtr[idx] = curDefF; foundAny = true; if (idx === 0) headerFooter.footerTemplate = curDefF; }
    if (curFstH !== undefined) { secHdr[`${idx}:first`] = curFstH; foundAny = true; if (idx === 0) headerFooter.firstHeaderText = curFstH; }
    if (curFstF !== undefined) { secFtr[`${idx}:first`] = curFstF; foundAny = true; if (idx === 0) headerFooter.firstFooterTemplate = curFstF; }
    if (curEvnH !== undefined) { secHdr[`${idx}:even`] = curEvnH; foundAny = true; if (idx === 0) headerFooter.evenHeaderText = curEvnH; }
    if (curEvnF !== undefined) { secFtr[`${idx}:even`] = curEvnF; foundAny = true; if (idx === 0) headerFooter.evenFooterTemplate = curEvnF; }
    [prevDefH, prevDefF, prevFstH, prevFstF, prevEvnH, prevEvnF] = [curDefH, curDefF, curFstH, curFstF, curEvnH, curEvnF];
  });
  if (Object.keys(secHdr).length > 0) headerFooter.sectionHeaderByIdx = secHdr;
  if (Object.keys(secFtr).length > 0) headerFooter.sectionFooterByIdx = secFtr;
  if (Object.keys(rawHdrStore).length > 0) headerFooter.rawHeaderParts = rawHdrStore;
  if (Object.keys(rawFtrStore).length > 0) headerFooter.rawFooterParts = rawFtrStore;
  return foundAny;
}

function mapDocxStyleRefId(rawRef?: string): string {
  if (!rawRef) return "";
  if (/^normal$/i.test(rawRef)) return "normal";
  const hMatch = rawRef.match(/^heading\s*([1-6])$/i);
  if (hMatch) return `heading${hMatch[1]}`;
  return rawRef;
}

function buildCustomStyleDefinitionFromDocx(item: DocxStyleResolved): StyleDefinition {
  const isChar = item.styleType === "character";
  const tag: StyleDefinition["tag"] =
    item.headingLevel && item.headingLevel >= 1 && item.headingLevel <= 6
      ? (`h${item.headingLevel}` as StyleDefinition["tag"])
      : item.isBlockquote ? "blockquote" : "p";
  const jcRaw = (item.jc ?? "justify").toLowerCase();
  const textAlign: StyleDefinition["textAlign"] =
    jcRaw === "center" ? "center" : jcRaw === "right" || jcRaw === "end" ? "right" : jcRaw === "left" || jcRaw === "start" ? "left" : "justify";
  const lineRuleVal = item.lineRule === "exact" || item.lineRule === "atLeast" ? item.lineRule : "auto";
  const lineRatio = item.lineTw && lineRuleVal === "auto" ? Math.max(1, Math.round((item.lineTw / 240) * 100) / 100) : 1;
  const firstCh = item.hangingTw ? -Math.round((item.hangingTw / 210) * 10) / 10 : item.firstLineTw !== undefined ? Math.round((item.firstLineTw / 210) * 10) / 10 : item.firstLineChars !== undefined ? item.firstLineChars / 100 : 0;
  return {
    id: item.styleId, key: item.styleId, name: item.name || item.styleId, canonicalName: item.name || item.styleId,
    tag, kind: isChar ? "character" : "paragraph",
    basedOn: mapDocxStyleRefId(item.basedOn), nextStyle: mapDocxStyleRefId(item.nextStyleId) || item.styleId,
    fontFamily: item.fontFamily ?? (isChar ? "" : "宋体"),
    fontSizePt: item.halfPtSize ? item.halfPtSize / 2 : (isChar ? 0 : 10.5),
    color: item.colorHex ? `#${item.colorHex.toLowerCase()}` : (isChar ? "" : "#1f2329"),
    isBold: Boolean(item.isBold), isItalic: Boolean(item.isItalic), isUnderline: false, textAlign,
    lineHeightRatio: lineRatio, lineRule: lineRuleVal, lineTw: item.lineTw,
    spaceBeforePt: item.beforeTw ? Math.round(item.beforeTw / 20) : 0,
    spaceAfterPt: item.afterTw ? Math.round(item.afterTw / 20) : 0,
    indentLeftCh: item.leftTw ? Math.round((item.leftTw / 210) * 10) / 10 : 0,
    leftTw: item.leftTw, rightTw: item.rightTw, firstLineTw: item.firstLineTw, hangingTw: item.hangingTw,
    firstLineIndentCh: firstCh, outlineLevel: item.headingLevel, isCustom: true, isQuickStyle: true
  };
}

function registerImportedCustomStylesIntoRegistry(stylesById: ReadonlyMap<string, DocxStyleResolved>): void {
  for (const item of stylesById.values()) {
    if (!item.isCustom || !item.styleId || item.styleType === "table") continue;
    upsertImportedDocxCustomStyle(buildCustomStyleDefinitionFromDocx(item));
  }
}

function scanArchiveWatermarkFallback(
  files: ReadonlyMap<string, Uint8Array>,
  decoder: TextDecoder
): DocxWatermarkSpec | undefined {
  for (const [partName, bytes] of files.entries()) {
    if (!/^word\/header\d*\.xml$/i.test(partName)) continue;
    const wm = parseWatermarkFromXmlRoot(parseXmlDocument(decoder.decode(bytes)));
    if (wm) return wm;
  }
  return undefined;
}

function parseDocumentBackgroundHex(xmlRoot: LiteElement): string | undefined {
  const bgEl = findChildByLocal(xmlRoot, "background");
  const rawColor = getAttrByLocal(bgEl, "color")?.trim();
  if (!rawColor || rawColor === "auto" || rawColor === "none") return undefined;
  return rawColor.replace(/^#/, "").toUpperCase();
}

function composeImportedMainHtml(
  ctx: DocxImportContext,
  settings: ReturnType<typeof parseSettingsXml>,
  parsedItems: readonly ParsedBodyItem[]
): string {
  const groupedBody = groupBodyItemsToHtml(parsedItems, ctx);
  const headingOutlineItem = parsedItems.find((item) => item.headingOutlineNumId !== undefined);
  const headingOutlineDef = headingOutlineItem?.headingOutlineNumId !== undefined
    ? ctx.numberingById.get(headingOutlineItem.headingOutlineNumId)
    : undefined;
  const fullContent =
    buildSignatureBannerHtml(ctx.signatures) +
    buildDocumentProtectionStoreHtml(settings.protection) +
    buildNotesSettingsStoreHtml(settings.notesSettings) +
    groupedBody +
    buildFootnotesStoreHtml(ctx.referencedFootnotes) +
    buildEndnotesSectionHtml(ctx.referencedEndnotes);
  if (!headingOutlineDef) return fullContent;
  const specJson = escapeXml(JSON.stringify(convertDocxNumDefToOutlineSpecs(headingOutlineDef)));
  return `<article data-wo-heading-outline-spec="${specJson}">${fullContent}</article>`;
}

export async function importDocxBytesToWriterDoc(docxBytes: Uint8Array): Promise<DocxImportedDocument> {
  const files = await decodeZipArchive(docxBytes);
  const docXmlBytes = files.get("word/document.xml");
  if (!docXmlBytes) throw new Error(t("writer.codec.docxMissingDocumentXml"));
  const decoder = new TextDecoder("utf-8");
  const xmlRoot = parseXmlDocument(decoder.decode(docXmlBytes));
  const bodyEl = xmlRoot.localName === "body" ? xmlRoot : findChildByLocal(xmlRoot, "body");
  if (!bodyEl) throw new Error(t("writer.codec.docxMissingBody"));

  const ctx = buildImportContextFromArchive(files);
  registerImportedCustomStylesIntoRegistry(ctx.stylesById);
  const settingsBytes = files.get("word/settings.xml");
  const settings = parseSettingsXml(settingsBytes ? decoder.decode(settingsBytes) : undefined);
  const { parsedItems, docSectPr, inlineSectPrs } = parseBodyItemsAndSectPr(bodyEl, ctx);
  const mainHtml = composeImportedMainHtml(ctx, settings, parsedItems);
  const setup = parseSectPrSetup(docSectPr, ctx.relsById, files, settings.isOddEvenDifferent, ctx.stylesById);
  if (mergeMultiSectionHeadersIntoSetup(inlineSectPrs, docSectPr, ctx, files, setup.headerFooter)) setup.hasCustomHeaderFooter = true;
  if (settings.isMirrorMargins) setup.section.isMirrorMargins = true;
  return {
    html: mainHtml,
    section: setup.section,
    headerFooter: setup.headerFooter,
    hasCustomHeaderFooter: setup.hasCustomHeaderFooter,
    protection: settings.protection,
    notesSettings: settings.notesSettings ?? setup.section.notesSettings,
    pageBackgroundHex: parseDocumentBackgroundHex(xmlRoot),
    pageBorders: setup.section.pageBorders,
    watermark: setup.watermark ?? scanArchiveWatermarkFallback(files, decoder),
    embeddings: ctx.embeddingsByPart,
    customXmlParts: ctx.customXmlParts,
    signatures: ctx.signatures,
    signatureFiles: ctx.signatureFiles,
    embeddedFonts: ctx.embeddedFonts
  };
}
