/**
 * XLSX 样式池 (xl/styles.xml) 与工作表高级元数据（冻结、批注、超链接、日期序列号识别）同构编解码辅助器
 * 同时支持浏览器 DOM 与纯 Node 环境（零 DOMParser 强依赖）
 */

import { convertDate1904SerialTo1900 } from "./EtOoxmlNumFmtFormatter";
import { decodeSstXmlAndOoxmlEscapes } from "./EtSharedStringsCodec";
import {
  matchesEtCustomFilterRule,
  type EtAutoFilterCompareOp,
  type EtCustomColumnFilterRule
} from "./EtCombineFormulaAndFilter";
import {
  buildCellCoordString,
  parseCellCoordString,
  type EtNumberFormatKind
} from "./EtFormulaEvaluator";
import { parsePrintTitleRowsRange, type EtSheetPrintSetup } from "./EtPrintAndVectorPdfEngine";
import {
  formatSheetCellForAutoFilter,
  resolveSheetAutoFilterBounds
} from "./EtAutoFilterFormatHelper";
import type { EtCellStyle, EtWorksheetData } from "./EtSpreadsheetCanvas";

const NS_SHEET_MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const BUILTIN_PURE_DATE_IDS = new Set([14, 15, 16, 17, 27, 28, 29, 30, 31, 36, 50, 51, 52, 53, 54, 57, 58]);
const BUILTIN_PURE_TIME_IDS = new Set([18, 19, 20, 21, 32, 33, 34, 35, 45, 46, 47, 55, 56]);

export function readXmlAttr(tagOpenOrSelf: string, attrName: string): string | undefined {
  const match = tagOpenOrSelf.match(new RegExp(`\\b${attrName}="([^"]*)"`, "i"));
  return match ? match[1] : undefined;
}

export function decodeXmlEntities(encoded: string): string {
  return decodeSstXmlAndOoxmlEscapes(encoded);
}

export function stripOoxmlFormulaFunctionPrefixes(rawExpr: string): string {
  return rawExpr.replace(/(^|[^A-Za-z0-9_$.])(?:_xlfn\.|_xlws\.)+(?=[A-Za-z0-9_.]+\s*\()/gi, "$1");
}

export function normalizeHexRgb(cssColor?: string): string | undefined {
  if (!cssColor) return undefined;
  const clean = cssColor.trim().replace(/^#/, "");
  if (/^[0-9a-fA-F]{6}$/.test(clean)) return `FF${clean.toUpperCase()}`;
  if (/^[0-9a-fA-F]{8}$/.test(clean)) return clean.toUpperCase();
  if (/^[0-9a-fA-F]{3}$/.test(clean)) {
    return `FF${clean[0]}${clean[0]}${clean[1]}${clean[1]}${clean[2]}${clean[2]}`.toUpperCase();
  }
  return undefined;
}

export function rgbAttrToCssHex(rgbAttr?: string): string | undefined {
  if (!rgbAttr) return undefined;
  const clean = rgbAttr.trim().replace(/^#/, "");
  if (clean.length === 8) return `#${clean.slice(2).toLowerCase()}`;
  if (clean.length === 6) return `#${clean.toLowerCase()}`;
  return undefined;
}

export function applyOoxmlColorTint(baseCssHex: string, tintVal: number): string {
  const clean = baseCssHex.replace(/^#/, "");
  if (clean.length !== 6 || !Number.isFinite(tintVal) || tintVal === 0) return baseCssHex;
  const adjustChannel = (chHex: string): string => {
    const raw = Number.parseInt(chHex, 16);
    const next = tintVal < 0 ? Math.round(raw * (1 + tintVal)) : Math.round(raw * (1 - tintVal) + 255 * tintVal);
    return Math.max(0, Math.min(255, next)).toString(16).padStart(2, "0");
  };
  return `#${adjustChannel(clean.slice(0, 2))}${adjustChannel(clean.slice(2, 4))}${adjustChannel(clean.slice(4, 6))}`;
}

export function parseSpreadsheetThemeColorsXml(themeBytes?: Uint8Array): string[] {
  const defaults = ["#ffffff", "#000000", "#eeece1", "#1f497d", "#4f81bd", "#c0504d", "#9bbb59", "#8064a2", "#4bacc6", "#f79646", "#0000ff", "#800080"];
  if (!themeBytes) return defaults;
  const xml = new TextDecoder("utf-8").decode(themeBytes);
  const clrScheme = xml.match(/<a:clrScheme\b[^>]*>([\s\S]*?)<\/a:clrScheme>/i)?.[1] ?? "";
  if (!clrScheme) return defaults;
  const readSlot = (tag: string, fallback: string): string => {
    const body = clrScheme.match(new RegExp(`<a:${tag}\\b[^>]*>([\\s\\S]*?)<\\/a:${tag}>`, "i"))?.[1] ?? "";
    const srgb = body.match(/<a:srgbClr\b[^>]*\bval="([0-9a-fA-F]{6})"/i)?.[1];
    if (srgb) return `#${srgb.toLowerCase()}`;
    const sysLast = body.match(/<a:sysClr\b[^>]*\blastClr="([0-9a-fA-F]{6})"/i)?.[1];
    return sysLast ? `#${sysLast.toLowerCase()}` : fallback;
  };
  return [
    readSlot("lt1", defaults[0]),
    readSlot("dk1", defaults[1]),
    readSlot("lt2", defaults[2]),
    readSlot("dk2", defaults[3]),
    readSlot("accent1", defaults[4]),
    readSlot("accent2", defaults[5]),
    readSlot("accent3", defaults[6]),
    readSlot("accent4", defaults[7]),
    readSlot("accent5", defaults[8]),
    readSlot("accent6", defaults[9]),
    readSlot("hlink", defaults[10]),
    readSlot("folHlink", defaults[11])
  ];
}

export function resolveColorTagToCssHex(tagAttrs: string | undefined, themeColors: readonly string[]): string | undefined {
  if (!tagAttrs) return undefined;
  const rgbHex = rgbAttrToCssHex(readXmlAttr(tagAttrs, "rgb"));
  const tintRaw = Number.parseFloat(readXmlAttr(tagAttrs, "tint") ?? "0");
  if (rgbHex) return tintRaw ? applyOoxmlColorTint(rgbHex, tintRaw) : rgbHex;
  const themeAttr = readXmlAttr(tagAttrs, "theme");
  if (themeAttr !== undefined) {
    const idx = Number.parseInt(themeAttr, 10);
    const base = themeColors[idx];
    if (base) return tintRaw ? applyOoxmlColorTint(base, tintRaw) : base;
  }
  return undefined;
}

function resolveNumFmtIdForExport(kind?: EtNumberFormatKind, decimalPlaces?: number, customId?: number): number {
  if (customId !== undefined) return customId;
  const dec = decimalPlaces !== undefined ? Math.max(0, Math.min(8, decimalPlaces)) : undefined;
  if (dec !== undefined && dec !== 2) {
    if (!kind || kind === "number") return 170 + dec;
    if (kind === "percent") return 180 + dec;
    if (kind === "comma") return 190 + dec;
    if (kind === "currency") return 200 + dec;
    if (kind === "accounting") return 210 + dec;
    if (kind === "scientific") return 220 + dec;
  }
  const map: Record<string, number> = {
    number: 2, comma: 4, percent: 10, scientific: 11, date: 14, time: 21, datetime: 22, text: 49, currency: 164, accounting: 165
  };
  return kind ? (map[kind] ?? 0) : 0;
}

function serializeFontNode(style: EtCellStyle): string {
  const parts: string[] = [];
  if (style.isBold) parts.push("<b/>");
  if (style.isItalic) parts.push("<i/>");
  if (style.isUnderline) parts.push("<u/>");
  if (style.isStrikeThrough) parts.push("<strike/>");
  parts.push(`<sz val="${style.fontSizePt ?? 11}"/>`);
  const fontRgb = normalizeHexRgb(style.color);
  if (fontRgb) parts.push(`<color rgb="${fontRgb}"/>`);
  parts.push(`<name val="${(style.fontFamily ?? "SimSun").replace(/"/g, "")}"/>`);
  return `<font>${parts.join("")}</font>`;
}

function serializeBorderNode(style: EtCellStyle): string {
  const sideXml = (sideName: string, spec?: string): string => {
    const activeSpec = spec ?? (style.hasBorder ? "1px solid #1f2329" : undefined);
    if (!activeSpec) return `<${sideName}/>`;
    const bStyle = activeSpec.includes("double")
      ? "double"
      : activeSpec.includes("dashed")
        ? "dashed"
        : activeSpec.includes("dotted")
          ? "dotted"
          : activeSpec.includes("2px")
            ? "medium"
            : "thin";
    const hexMatch = activeSpec.match(/#[0-9a-fA-F]{3,8}/);
    const rgb = normalizeHexRgb(hexMatch?.[0]) ?? "FF1F2329";
    return `<${sideName} style="${bStyle}"><color rgb="${rgb}"/></${sideName}>`;
  };
  return `<border>${sideXml("left", style.borderLeft)}${sideXml("right", style.borderRight)}${sideXml("top", style.borderTop)}${sideXml("bottom", style.borderBottom)}<diagonal/></border>`;
}

function serializeAlignmentChild(style: EtCellStyle): string {
  const attrs: string[] = [];
  if (style.align) attrs.push(`horizontal="${style.align === "distribute" ? "distributed" : style.align}"`);
  if (style.vAlign) attrs.push(`vertical="${style.vAlign === "middle" ? "center" : style.vAlign}"`);
  if (style.isWrapText) attrs.push('wrapText="1"');
  if (style.indentLevel) attrs.push(`indent="${style.indentLevel}"`);
  return attrs.length > 0 ? `<alignment ${attrs.join(" ")}/>` : "";
}

function serializeProtectionChild(style: EtCellStyle): string {
  if (style.isLocked === undefined) return "";
  return `<protection locked="${style.isLocked ? "1" : "0"}"/>`;
}

export interface XlsxStyleBuildResult {
  stylesXml: string;
  getStyleXfIndex: (style?: EtCellStyle) => number;
}

function buildCustomNumFmtsXml(extraCustomMap: ReadonlyMap<string, number>): string {
  const customFmts: string[] = [
    '<numFmt numFmtId="164" formatCode="&quot;¥&quot;#,##0.00"/>',
    '<numFmt numFmtId="165" formatCode="_(&quot;¥&quot;* #,##0.00_)"/>'
  ];
  for (let decPlaces = 0; decPlaces <= 8; decPlaces += 1) {
    const zeros = decPlaces === 0 ? "" : `.${"0".repeat(decPlaces)}`;
    customFmts.push(
      `<numFmt numFmtId="${170 + decPlaces}" formatCode="0${zeros}"/>`,
      `<numFmt numFmtId="${180 + decPlaces}" formatCode="0${zeros}%"/>`,
      `<numFmt numFmtId="${190 + decPlaces}" formatCode="#,##0${zeros}"/>`,
      `<numFmt numFmtId="${200 + decPlaces}" formatCode="&quot;¥&quot;#,##0${zeros}"/>`,
      `<numFmt numFmtId="${210 + decPlaces}" formatCode="_(&quot;¥&quot;* #,##0${zeros}_)"/>`,
      `<numFmt numFmtId="${220 + decPlaces}" formatCode="0${zeros || ".0"}E+00"/>`
    );
  }
  for (const [code, fmtId] of extraCustomMap.entries()) {
    customFmts.push(`<numFmt numFmtId="${fmtId}" formatCode="${escapeAttrXml(code)}"/>`);
  }
  return `<numFmts count="${customFmts.length}">${customFmts.join("")}</numFmts>`;
}

export function resolveExportCellEffectiveStyle(
  rawVal: string | undefined,
  baseStyle: EtCellStyle | undefined
): EtCellStyle | undefined {
  if (rawVal?.startsWith("'")) {
    return baseStyle ? { ...baseStyle, quotePrefix: true } : { quotePrefix: true };
  }
  return baseStyle;
}

function buildCellXfTagXml(
  style: EtCellStyle,
  fonts: string[],
  fills: string[],
  borders: string[],
  customFmtId?: number
): string {
  const fontId = fonts.push(serializeFontNode(style)) - 1;
  const bgRgb = normalizeHexRgb(style.bgColor);
  const fillId = bgRgb ? fills.push(`<fill><patternFill patternType="solid"><fgColor rgb="${bgRgb}"/></patternFill></fill>`) - 1 : 0;
  const borderId = borders.push(serializeBorderNode(style)) - 1;
  const alignXml = serializeAlignmentChild(style);
  const protXml = serializeProtectionChild(style);
  const quoteAttr = style.quotePrefix ? ' quotePrefix="1"' : "";
  const alignApplyAttr = alignXml ? ' applyAlignment="1"' : "";
  const protApplyAttr = protXml ? ' applyProtection="1"' : "";
  const numFmtId = resolveNumFmtIdForExport(style.numFmt, style.decimalPlaces, customFmtId);
  return `<xf numFmtId="${numFmtId}" fontId="${fontId}" fillId="${fillId}" borderId="${borderId}"${quoteAttr} applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1"${alignApplyAttr}${protApplyAttr}>${alignXml}${protXml}</xf>`;
}

export function buildWorkbookStylesXml(sheets: EtWorksheetData[], dxfsXml = ""): XlsxStyleBuildResult {
  const fonts: string[] = ['<font><sz val="11"/><name val="SimSun"/></font>'];
  const fills: string[] = ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>'];
  const borders: string[] = ['<border><left/><right/><top/><bottom/><diagonal/></border>'];
  const xfs: string[] = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>'];
  const xfKeyMap = new Map<string, number>();
  const extraCustomFmts = new Map<string, number>();
  let nextCustomFmtId = 240;

  for (const sheetItem of sheets) {
    const coords = new Set<string>([...Object.keys(sheetItem.styles ?? {}), ...Object.keys(sheetItem.cells)]);
    for (const coord of coords) {
      const style = resolveExportCellEffectiveStyle(sheetItem.cells[coord], sheetItem.styles?.[coord]);
      if (!style) continue;
      const key = JSON.stringify(style);
      if (!key || key === "{}" || xfKeyMap.has(key)) continue;
      let customFmtId: number | undefined;
      if (style.rawNumFmtCode && style.rawNumFmtCode.trim() !== "") {
        customFmtId = extraCustomFmts.get(style.rawNumFmtCode);
        if (customFmtId === undefined) {
          customFmtId = nextCustomFmtId;
          nextCustomFmtId += 1;
          extraCustomFmts.set(style.rawNumFmtCode, customFmtId);
        }
      }
      xfKeyMap.set(key, xfs.push(buildCellXfTagXml(style, fonts, fills, borders, customFmtId)) - 1);
    }
  }
  const numFmts = buildCustomNumFmtsXml(extraCustomFmts);
  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="${NS_SHEET_MAIN}">${numFmts}<fonts count="${fonts.length}">${fonts.join("")}</fonts><fills count="${fills.length}">${fills.join("")}</fills><borders count="${borders.length}">${borders.join("")}</borders><cellXfs count="${xfs.length}">${xfs.join("")}</cellXfs>${dxfsXml}</styleSheet>`;
  return {
    stylesXml,
    getStyleXfIndex: (style) => (style ? (xfKeyMap.get(JSON.stringify(style)) ?? 0) : 0)
  };
}

export interface ParsedStylesCatalog {
  xfStyles: EtCellStyle[];
  dateXfIndices: Set<number>;
  dxfColors: string[];
}

function parseFontBlockToStyle(fontXml: string | undefined, target: EtCellStyle, themeColors: readonly string[]): void {
  if (!fontXml) return;
  if (/<b(?:\s*\/>|\s+val="(?!0)[^"]*")/i.test(fontXml)) target.isBold = true;
  if (/<i(?:\s*\/>|\s+val="(?!0)[^"]*")/i.test(fontXml)) target.isItalic = true;
  if (/<u(?:\s*\/>|\s+val="(?!none)[^"]*")/i.test(fontXml)) target.isUnderline = true;
  if (/<strike(?:\s*\/>|\s+val="(?!0)[^"]*")/i.test(fontXml)) target.isStrikeThrough = true;
  const szMatch = fontXml.match(/<sz\b[^>]*\bval="([^"]+)"/i);
  if (szMatch && Number(szMatch[1]) !== 11) target.fontSizePt = Number(szMatch[1]);
  const nameMatch = fontXml.match(/<name\b[^>]*\bval="([^"]+)"/i);
  if (nameMatch && nameMatch[1] !== "SimSun") target.fontFamily = decodeXmlEntities(nameMatch[1]);
  const colTag = fontXml.match(/<color\b([^>]*)\/?>/i)?.[1];
  const fgHex = resolveColorTagToCssHex(colTag, themeColors);
  if (fgHex) target.color = fgHex;
}

function parseFillAndBorderToStyle(
  fillXml: string | undefined,
  borderXml: string | undefined,
  target: EtCellStyle,
  themeColors: readonly string[]
): void {
  if (fillXml) {
    const patType = fillXml.match(/<patternFill\b([^>]*)/i)?.[1];
    const pTypeVal = (readXmlAttr(patType ?? "", "patternType") ?? "").toLowerCase();
    if (pTypeVal && pTypeVal !== "none" && pTypeVal !== "gray125") {
      const fgTag = fillXml.match(/<fgColor\b([^>]*)\/?>/i)?.[1];
      const bgHex = resolveColorTagToCssHex(fgTag, themeColors);
      if (bgHex) target.bgColor = bgHex;
    }
  }
  if (borderXml) {
    const readSide = (side: string): string | undefined => {
      const mSide = borderXml.match(new RegExp(`<${side}\\b([^>]*?)(?:\\/>|>([\\s\\S]*?)<\\/${side}>)`, "i"));
      const st = readXmlAttr(mSide?.[1] ?? "", "style");
      if (!st || st === "none") return undefined;
      const colTag = mSide?.[2]?.match(/<color\b([^>]*)\/?>/i)?.[1];
      const cssCol = resolveColorTagToCssHex(colTag, themeColors) ?? "#1f2329";
      if (st === "double") return `3px double ${cssCol}`;
      if (st === "dashed") return `1px dashed ${cssCol}`;
      if (st === "dotted") return `1px dotted ${cssCol}`;
      if (st === "medium" || st === "thick") return `2px solid ${cssCol}`;
      return `1px solid ${cssCol}`;
    };
    if (readSide("left")) target.borderLeft = readSide("left");
    if (readSide("right")) target.borderRight = readSide("right");
    if (readSide("top")) target.borderTop = readSide("top");
    if (readSide("bottom")) target.borderBottom = readSide("bottom");
  }
}

function matchesInternalSyntheticNumFmtCode(numFmtId: number, rawFmtCode: string): boolean {
  if (!rawFmtCode) return (numFmtId >= 164 && numFmtId <= 165) || (numFmtId >= 170 && numFmtId <= 228);
  if (numFmtId === 164) return rawFmtCode === '"¥"#,##0.00';
  if (numFmtId === 165) return rawFmtCode === '_("¥"* #,##0.00_)';
  if (numFmtId < 170 || numFmtId > 228) return false;
  const decPlaces = numFmtId % 10;
  if (decPlaces > 8) return false;
  const zeros = decPlaces > 0 ? `.${"0".repeat(decPlaces)}` : "";
  const bucket = Math.floor(numFmtId / 10);
  if (bucket === 17) return rawFmtCode === `0${zeros}`;
  if (bucket === 18) return rawFmtCode === `0${zeros}%`;
  if (bucket === 19) return rawFmtCode === `#,##0${zeros}`;
  if (bucket === 20) return rawFmtCode === `"¥"#,##0${zeros}`;
  if (bucket === 21) return rawFmtCode === `_("¥"* #,##0${zeros}_)`;
  if (bucket === 22) return rawFmtCode === `0${zeros || ".0"}E+00`;
  return false;
}

function applySyntheticNumFmtBucket(numFmtId: number, style: EtCellStyle): boolean {
  if (numFmtId >= 170 && numFmtId <= 178) { style.numFmt = "number"; style.decimalPlaces = numFmtId - 170; return true; }
  if (numFmtId >= 180 && numFmtId <= 188) { style.numFmt = "percent"; style.decimalPlaces = numFmtId - 180; return true; }
  if (numFmtId >= 190 && numFmtId <= 198) { style.numFmt = "comma"; style.decimalPlaces = numFmtId - 190; return true; }
  if (numFmtId >= 200 && numFmtId <= 208) { style.numFmt = "currency"; style.decimalPlaces = numFmtId - 200; return true; }
  if (numFmtId >= 210 && numFmtId <= 218) { style.numFmt = "accounting"; style.decimalPlaces = numFmtId - 210; return true; }
  if (numFmtId >= 220 && numFmtId <= 228) { style.numFmt = "scientific"; style.decimalPlaces = numFmtId - 220; return true; }
  return false;
}

function applyNumFmtToImportedStyle(
  numFmtId: number,
  rawFmtCode: string,
  idx: number,
  dateXfIndices: Set<number>,
  style: EtCellStyle
): void {
  const fmtCode = rawFmtCode.toLowerCase();
  const unquoted = fmtCode.replace(/"[^"]*"/g, "").replace(/\[[^\]]*\]/g, "");
  const cleanSubSec = unquoted.replace(/s\.0+/g, "s");
  const isSynthetic = matchesInternalSyntheticNumFmtCode(numFmtId, rawFmtCode);
  if (rawFmtCode && numFmtId >= 164 && !isSynthetic) {
    style.rawNumFmtCode = rawFmtCode;
  }
  if (numFmtId === 22 || (/[yd]/.test(cleanSubSec) && /[hs]/.test(cleanSubSec) && !cleanSubSec.includes("#"))) {
    dateXfIndices.add(idx);
    style.numFmt = "datetime";
    return;
  }
  if (BUILTIN_PURE_TIME_IDS.has(numFmtId) || ((/[hs]/.test(cleanSubSec) || /\[(h+|m+|s+)\]/i.test(fmtCode)) && !/[yd#]/.test(cleanSubSec) && !cleanSubSec.includes("0"))) {
    dateXfIndices.add(idx);
    style.numFmt = "time";
    return;
  }
  if (BUILTIN_PURE_DATE_IDS.has(numFmtId) || (/[ymd]/.test(unquoted) && !unquoted.includes("#") && !unquoted.includes("0.0"))) {
    dateXfIndices.add(idx);
    style.numFmt = "date";
    return;
  }
  if (isSynthetic && applySyntheticNumFmtBucket(numFmtId, style)) return;
  if (numFmtId === 9 || numFmtId === 10 || unquoted.includes("%")) { style.numFmt = "percent"; return; }
  if (/^0(?:\.(0+))?$/.test(unquoted)) { style.numFmt = "number"; style.decimalPlaces = (unquoted.split(".")[1] ?? "").length; return; }
  if (numFmtId === 2) style.numFmt = "number";
  else if (numFmtId === 3 || numFmtId === 4) style.numFmt = "comma";
  else if (numFmtId === 11) style.numFmt = "scientific";
  else if (numFmtId === 49) style.numFmt = "text";
  else if ((numFmtId >= 5 && numFmtId <= 8) || (isSynthetic && numFmtId === 164) || fmtCode.includes("¥") || fmtCode.includes("$")) {
    style.numFmt = fmtCode.includes("_(") || (numFmtId >= 41 && numFmtId <= 44) ? "accounting" : "currency";
  } else if (numFmtId >= 41 && numFmtId <= 44) style.numFmt = "accounting";
}

export function parseWorkbookStylesXml(stylesBytes?: Uint8Array, themeBytes?: Uint8Array): ParsedStylesCatalog {
  if (!stylesBytes) return { xfStyles: [], dateXfIndices: new Set(), dxfColors: [] };
  const themeColors = parseSpreadsheetThemeColorsXml(themeBytes);
  const xml = new TextDecoder("utf-8").decode(stylesBytes);
  const customFmtMap = new Map<number, string>();
  for (const mFmt of xml.matchAll(/<numFmt\b([^>]*)\/?>/gi)) {
    customFmtMap.set(Number(readXmlAttr(mFmt[1], "numFmtId") ?? "0"), decodeXmlEntities(readXmlAttr(mFmt[1], "formatCode") ?? ""));
  }
  const fontBlocks = Array.from(xml.matchAll(/<font\b[^>]*>([\s\S]*?)<\/font>/gi)).map((mItem) => mItem[1]);
  const fillBlocks = Array.from(xml.matchAll(/<fill\b[^>]*>([\s\S]*?)<\/fill>/gi)).map((mItem) => mItem[1]);
  const borderBlocks = Array.from(xml.matchAll(/<border\b[^>]*>([\s\S]*?)<\/border>/gi)).map((mItem) => mItem[1]);
  const cellXfsSection = xml.match(/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/i)?.[1] ?? "";
  const xfMatches = Array.from(cellXfsSection.matchAll(/<xf\b([^>]*?)(?:\/>|>([\s\S]*?)<\/xf>)/gi));
  const xfStyles: EtCellStyle[] = [];
  const dateXfIndices = new Set<number>();
  xfMatches.forEach((xfMatch, idx) => {
    const attrs = xfMatch[1];
    const inner = xfMatch[2] ?? "";
    const style: EtCellStyle = {};
    const numFmtId = Number(readXmlAttr(attrs, "numFmtId") ?? "0");
    const qpAttr = readXmlAttr(attrs, "quotePrefix");
    if (qpAttr === "1" || qpAttr === "true") style.quotePrefix = true;
    applyNumFmtToImportedStyle(numFmtId, customFmtMap.get(numFmtId) ?? "", idx, dateXfIndices, style);
    parseFontBlockToStyle(fontBlocks[Number(readXmlAttr(attrs, "fontId") ?? "0")], style, themeColors);
    parseFillAndBorderToStyle(fillBlocks[Number(readXmlAttr(attrs, "fillId") ?? "0")], borderBlocks[Number(readXmlAttr(attrs, "borderId") ?? "0")], style, themeColors);
    applyAlignmentXmlToStyle(inner, style);
    applyProtectionXmlToStyle(inner, style);
    xfStyles.push(style);
  });
  const dxfsBody = xml.match(/<dxfs\b[^>]*>([\s\S]*?)<\/dxfs>/i)?.[1] ?? "";
  const dxfColors = Array.from(dxfsBody.matchAll(/<dxf\b[^>]*>([\s\S]*?)<\/dxf>/gi)).map((mItem) => {
    const bgTag = mItem[1].match(/<(?:bgColor|fgColor)\b([^>]*)\/?>/i)?.[1];
    return resolveColorTagToCssHex(bgTag, themeColors) ?? "#fecaca";
  });
  return { xfStyles, dateXfIndices, dxfColors };
}

function applyAlignmentXmlToStyle(xfInnerXml: string, style: EtCellStyle): void {
  const alignTag = xfInnerXml.match(/<alignment\b([^>]*)\/?>/i)?.[1];
  if (!alignTag) return;
  const hAlign = readXmlAttr(alignTag, "horizontal");
  if (hAlign === "left" || hAlign === "center" || hAlign === "right" || hAlign === "justify") style.align = hAlign;
  else if (hAlign === "distributed") style.align = "distribute";
  const vAlign = readXmlAttr(alignTag, "vertical");
  if (vAlign === "top" || vAlign === "bottom") style.vAlign = vAlign;
  else if (vAlign === "center") style.vAlign = "middle";
  if (readXmlAttr(alignTag, "wrapText") === "1") style.isWrapText = true;
  const ind = Number(readXmlAttr(alignTag, "indent") ?? "0");
  if (ind > 0) style.indentLevel = ind;
}

function applyProtectionXmlToStyle(xfInnerXml: string, style: EtCellStyle): void {
  const protTag = xfInnerXml.match(/<protection\b([^>]*)\/?>/i)?.[1];
  if (!protTag) return;
  const lockedAttr = readXmlAttr(protTag, "locked")?.toLowerCase();
  if (lockedAttr === "0" || lockedAttr === "false") {
    style.isLocked = false;
  } else if (lockedAttr === "1" || lockedAttr === "true") {
    style.isLocked = true;
  }
}

export function formatImportedNumericOrDateCell(
  rawNumText: string,
  isDateXf: boolean,
  isDate1904 = false,
  numFmtKind?: EtNumberFormatKind
): string {
  const trimmed = rawNumText.trim();
  const numVal = Number(trimmed);
  if (Number.isNaN(numVal) || !Number.isFinite(numVal)) return trimmed;
  const isPureTimeCell = numFmtKind === "time";
  if (isDateXf && isDate1904 && numVal >= 0 && !isPureTimeCell) {
    return String(Number(convertDate1904SerialTo1900(numVal).toPrecision(15)));
  }
  return String(Number(numVal.toPrecision(15)));
}

function escapeAttrXml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function serializeSingleCustomFilterXml(op: EtAutoFilterCompareOp, val: string): string {
  if (op === "gt") return `<customFilter operator="greaterThan" val="${escapeAttrXml(val)}"/>`;
  if (op === "gte") return `<customFilter operator="greaterThanOrEqual" val="${escapeAttrXml(val)}"/>`;
  if (op === "lt") return `<customFilter operator="lessThan" val="${escapeAttrXml(val)}"/>`;
  if (op === "lte") return `<customFilter operator="lessThanOrEqual" val="${escapeAttrXml(val)}"/>`;
  if (op === "neq") return `<customFilter operator="notEqual" val="${escapeAttrXml(val)}"/>`;
  if (op === "contains") return `<customFilter operator="equal" val="*${escapeAttrXml(val)}*"/>`;
  if (op === "notContains") return `<customFilter operator="notEqual" val="*${escapeAttrXml(val)}*"/>`;
  if (op === "startsWith") return `<customFilter operator="equal" val="${escapeAttrXml(val)}*"/>`;
  if (op === "endsWith") return `<customFilter operator="equal" val="*${escapeAttrXml(val)}"/>`;
  return `<customFilter operator="equal" val="${escapeAttrXml(val)}"/>`;
}

function parseSingleCustomFilterClause(attrs: string): { op: EtAutoFilterCompareOp; val: string } | null {
  const valRaw = readXmlAttr(attrs, "val");
  if (valRaw === undefined) return null;
  const val = decodeXmlEntities(valRaw);
  const operator = (readXmlAttr(attrs, "operator") ?? "equal").toLowerCase();
  if (operator === "greaterthan") return { op: "gt", val };
  if (operator === "greaterthanorequal") return { op: "gte", val };
  if (operator === "lessthan") return { op: "lt", val };
  if (operator === "lessthanorequal") return { op: "lte", val };
  if (operator === "notequal") {
    if (val.length >= 2 && val.startsWith("*") && val.endsWith("*")) {
      return { op: "notContains", val: val.slice(1, -1) };
    }
    return { op: "neq", val };
  }
  if (val.length >= 2 && val.startsWith("*") && val.endsWith("*")) return { op: "contains", val: val.slice(1, -1) };
  if (val.length >= 1 && val.endsWith("*") && !val.startsWith("*")) return { op: "startsWith", val: val.slice(0, -1) };
  if (val.length >= 1 && val.startsWith("*") && !val.endsWith("*")) return { op: "endsWith", val: val.slice(1) };
  return { op: "eq", val };
}

export function resolveAutoFilterCellDisplayText(
  coord: string,
  sheet: EtWorksheetData,
  allSheetsMap?: Record<string, Record<string, string>>,
  definedNames?: Readonly<Record<string, string>>
): string {
  return formatSheetCellForAutoFilter(coord, sheet, allSheetsMap, definedNames);
}

function buildFilterColumnValuesNode(
  sheet: EtWorksheetData,
  colIdx: number,
  maxRow: number,
  hiddenVals: string[],
  allSheetsMap?: Record<string, Record<string, string>>,
  definedNames?: Readonly<Record<string, string>>
): string {
  const bounds = resolveSheetAutoFilterBounds(sheet, maxRow);
  const hiddenSet = new Set(hiddenVals);
  const visibleSet = new Set<string>();
  for (let rowNum = bounds.dataStartRow; rowNum <= bounds.dataEndRow; rowNum += 1) {
    const disp = resolveAutoFilterCellDisplayText(buildCellCoordString(rowNum, colIdx), sheet, allSheetsMap, definedNames);
    if (disp !== "" && !hiddenSet.has(disp)) visibleSet.add(disp);
  }
  const filterItems = Array.from(visibleSet).map((valStr) => `<filter val="${escapeAttrXml(valStr)}"/>`).join("");
  const blankAttr = hiddenSet.has("") ? ' blank="0"' : "";
  const hiddenAttr = ` etHidden="${encodeURIComponent(JSON.stringify(hiddenVals))}"`;
  return `<filters${blankAttr}${hiddenAttr}>${filterItems}</filters>`;
}

function buildSingleFilterColumnXml(
  sheet: EtWorksheetData,
  colIdx: number,
  relativeColId: number,
  maxRow: number,
  allSheetsMap?: Record<string, Record<string, string>>,
  definedNames?: Readonly<Record<string, string>>
): string {
  let inner = "";
  const hiddenVals = sheet.autoFilterHiddenByCol?.[colIdx];
  if (hiddenVals && hiddenVals.length > 0) {
    inner += buildFilterColumnValuesNode(sheet, colIdx, maxRow, hiddenVals, allSheetsMap, definedNames);
  }
  const customRule = sheet.autoFilterCustomByCol?.[colIdx];
  if (customRule && customRule.val1.trim() !== "") {
    const firstXml = serializeSingleCustomFilterXml(customRule.op1, customRule.val1);
    if (customRule.op2 && customRule.val2 !== undefined && customRule.val2.trim() !== "") {
      const secondXml = serializeSingleCustomFilterXml(customRule.op2, customRule.val2);
      const andAttr = (customRule.join ?? "and") === "and" ? ' and="1"' : ' and="0"';
      inner += `<customFilters${andAttr}>${firstXml}${secondXml}</customFilters>`;
    } else {
      inner += `<customFilters>${firstXml}</customFilters>`;
    }
  }
  return inner ? `<filterColumn colId="${relativeColId}">${inner}</filterColumn>` : "";
}

export function buildAutoFilterXml(
  sheet: EtWorksheetData,
  allSheetsMap?: Record<string, Record<string, string>>,
  definedNames?: Readonly<Record<string, string>>
): string {
  const hasColRules = Boolean(
    Object.keys(sheet.autoFilterHiddenByCol ?? {}).length > 0 ||
    Object.keys(sheet.autoFilterCustomByCol ?? {}).length > 0
  );
  if (!sheet.isAutoFilterEnabled && !hasColRules) return "";
  let maxRow = 1;
  let maxCol = 0;
  for (const key of Object.keys(sheet.cells)) {
    const pos = parseCellCoordString(key);
    if (pos) {
      if (pos.row > maxRow) maxRow = pos.row;
      if (pos.col > maxCol) maxCol = pos.col;
    }
  }
  const colIds = new Set<number>([
    ...Object.keys(sheet.autoFilterHiddenByCol ?? {}).map(Number),
    ...Object.keys(sheet.autoFilterCustomByCol ?? {}).map(Number)
  ]);
  for (const colIdx of colIds) {
    if (colIdx > maxCol) maxCol = colIdx;
  }
  const ref = sheet.autoFilterRef || `A1:${buildCellCoordString(Math.max(1, maxRow), Math.max(0, maxCol))}`;
  const startColIdx = parseCellCoordString(ref.split(":")[0] ?? "A1")?.col ?? 0;
  const colNodes = Array.from(colIds)
    .filter((colIdx) => colIdx >= startColIdx)
    .sort((leftCol, rightCol) => leftCol - rightCol)
    .map((colIdx) => buildSingleFilterColumnXml(sheet, colIdx, colIdx - startColIdx, maxRow, allSheetsMap, definedNames))
    .filter(Boolean);
  return colNodes.length > 0 ? `<autoFilter ref="${ref}">${colNodes.join("")}</autoFilter>` : `<autoFilter ref="${ref}"/>`;
}

function parseStandardFiltersTagForCol(
  filtersAttrs: string,
  filtersInner: string,
  colId: number,
  targetSheet: EtWorksheetData,
  allSheetsMap?: Record<string, Record<string, string>>,
  definedNames?: Readonly<Record<string, string>>
): string[] {
  const etHiddenRaw = readXmlAttr(filtersAttrs, "etHidden");
  if (etHiddenRaw) {
    try {
      const parsed = JSON.parse(decodeURIComponent(etHiddenRaw)) as unknown;
      if (Array.isArray(parsed)) return parsed.map(String);
    } catch (jsonErr: unknown) {
      if (jsonErr instanceof Error && jsonErr.message.length === 0) return [];
    }
  }
  const allowedSet = new Set<string>();
  for (const fMatch of filtersInner.matchAll(/<filter\b([^>]*)\/?>/gi)) {
    const valAttr = readXmlAttr(fMatch[1], "val");
    if (valAttr !== undefined) allowedSet.add(decodeXmlEntities(valAttr));
  }
  const bounds = resolveSheetAutoFilterBounds(targetSheet);
  const hiddenOut = new Set<string>();
  for (const coord of Object.keys(targetSheet.cells)) {
    const pos = parseCellCoordString(coord);
    if (!pos || pos.col !== colId || pos.row < bounds.dataStartRow || pos.row > bounds.dataEndRow) continue;
    const disp = resolveAutoFilterCellDisplayText(coord, targetSheet, allSheetsMap, definedNames);
    if (disp !== "" && !allowedSet.has(disp)) hiddenOut.add(disp);
  }
  if (readXmlAttr(filtersAttrs, "blank") === "0") hiddenOut.add("");
  return Array.from(hiddenOut);
}

export function parseAutoFilterFromXml(
  sheetXml: string,
  targetSheet: EtWorksheetData,
  allSheetsMap?: Record<string, Record<string, string>>,
  definedNames?: Readonly<Record<string, string>>
): void {
  const afMatch = sheetXml.match(/<autoFilter\b([^>]*?)(?:\/>|>([\s\S]*?)<\/autoFilter>)/i);
  if (!afMatch) return;
  targetSheet.isAutoFilterEnabled = true;
  const refAttr = readXmlAttr(afMatch[1], "ref");
  if (refAttr) targetSheet.autoFilterRef = refAttr.toUpperCase();
  const innerXml = afMatch[2] ?? "";
  if (!innerXml) return;
  const startColIdx = parseCellCoordString((refAttr ?? "A1").split(":")[0] ?? "A1")?.col ?? 0;
  const hiddenByCol: Record<number, string[]> = {};
  const customByCol: Record<number, EtCustomColumnFilterRule> = {};
  for (const fcMatch of innerXml.matchAll(/<filterColumn\b([^>]*?)>([\s\S]*?)<\/filterColumn>/gi)) {
    const relColId = Number.parseInt(readXmlAttr(fcMatch[1], "colId") ?? "-1", 10);
    if (relColId < 0) continue;
    const absColIdx = startColIdx + relColId;
    const fcBody = fcMatch[2] ?? "";
    const fltMatch = fcBody.match(/<filters\b([^>]*?)(?:\/>|>([\s\S]*?)<\/filters>)/i);
    if (fltMatch) {
      const hidVals = parseStandardFiltersTagForCol(fltMatch[1], fltMatch[2] ?? "", absColIdx, targetSheet, allSheetsMap, definedNames);
      if (hidVals.length > 0) hiddenByCol[absColIdx] = hidVals;
    }
    const cfMatch = fcBody.match(/<customFilters\b([^>]*?)>([\s\S]*?)<\/customFilters>/i);
    if (cfMatch) {
      const clauses = Array.from(cfMatch[2].matchAll(/<customFilter\b([^>]*)\/?>/gi))
        .map((matchItem) => parseSingleCustomFilterClause(matchItem[1]))
        .filter((item): item is { op: EtAutoFilterCompareOp; val: string } => item !== null);
      if (clauses.length >= 1) {
        const andAttr = readXmlAttr(cfMatch[1], "and");
        const joinMode: "and" | "or" = andAttr === "1" || andAttr === "true" ? "and" : "or";
        customByCol[absColIdx] = clauses.length >= 2
          ? { op1: clauses[0].op, val1: clauses[0].val, join: joinMode, op2: clauses[1].op, val2: clauses[1].val }
          : { op1: clauses[0].op, val1: clauses[0].val };
      }
    }
  }
  if (Object.keys(hiddenByCol).length > 0) targetSheet.autoFilterHiddenByCol = hiddenByCol;
  if (Object.keys(customByCol).length > 0) targetSheet.autoFilterCustomByCol = customByCol;
}

function isRowFilteredOutByRules(
  rNum: number,
  targetSheet: EtWorksheetData,
  allSheetsMap?: Record<string, Record<string, string>>,
  definedNames?: Readonly<Record<string, string>>
): boolean {
  const bounds = resolveSheetAutoFilterBounds(targetSheet);
  if (rNum < bounds.dataStartRow || rNum > bounds.dataEndRow) return false;
  for (const [cKey, hidList] of Object.entries(targetSheet.autoFilterHiddenByCol ?? {})) {
    const disp = resolveAutoFilterCellDisplayText(buildCellCoordString(rNum, Number(cKey)), targetSheet, allSheetsMap, definedNames);
    if (hidList.includes(disp)) return true;
  }
  for (const [cKey, rule] of Object.entries(targetSheet.autoFilterCustomByCol ?? {})) {
    const disp = resolveAutoFilterCellDisplayText(buildCellCoordString(rNum, Number(cKey)), targetSheet, allSheetsMap, definedNames);
    if (!matchesEtCustomFilterRule(disp, rule)) return true;
  }
  return false;
}

export function classifyImportedHiddenRows(
  xmlHiddenRows: Record<number, boolean>,
  targetSheet: EtWorksheetData,
  allSheetsMap?: Record<string, Record<string, string>>,
  definedNames?: Readonly<Record<string, string>>
): void {
  const rowNums = Object.keys(xmlHiddenRows).map(Number).filter((rowNum) => rowNum >= 1 && xmlHiddenRows[rowNum]);
  if (rowNums.length === 0) return;
  if (!targetSheet.isAutoFilterEnabled) {
    targetSheet.hiddenRows = { ...xmlHiddenRows };
    return;
  }
  const hasHiddenValRules = Object.keys(targetSheet.autoFilterHiddenByCol ?? {}).length > 0;
  const hasCustomRules = Object.keys(targetSheet.autoFilterCustomByCol ?? {}).length > 0;
  if (!hasHiddenValRules && !hasCustomRules) {
    targetSheet.hiddenRows = { ...xmlHiddenRows };
    targetSheet.filterHiddenRows = undefined;
    return;
  }
  const manualMap: Record<number, boolean> = {};
  const filterMap: Record<number, boolean> = {};
  for (const rNum of rowNums) {
    if (isRowFilteredOutByRules(rNum, targetSheet, allSheetsMap, definedNames)) filterMap[rNum] = true;
    else manualMap[rNum] = true;
  }
  targetSheet.hiddenRows = Object.keys(manualMap).length > 0 ? manualMap : undefined;
  targetSheet.filterHiddenRows = Object.keys(filterMap).length > 0 ? filterMap : undefined;
}

export function buildWorksheetPrintXmlBlocks(sheet: EtWorksheetData): string {
  const ps = sheet.printSetup;
  if (!ps) return "";
  const optAttrs: string[] = [];
  if (ps.printGridlines !== undefined) {
    optAttrs.push(`gridLines="${ps.printGridlines ? "1" : "0"}"`);
  }
  if (ps.printHeadings !== undefined) {
    optAttrs.push(`headings="${ps.printHeadings ? "1" : "0"}"`);
  }
  const printOptionsXml = optAttrs.length > 0 ? `<printOptions ${optAttrs.join(" ")}/>` : "";
  const psAttrs: string[] = [];
  if (ps.pageSize) {
    const code = ps.pageSize === "Letter" ? 1 : ps.pageSize === "A3" ? 8 : 9;
    psAttrs.push(`paperSize="${code}"`);
  }
  if (ps.scale !== undefined && Number.isFinite(ps.scale)) {
    psAttrs.push(`scale="${Math.max(10, Math.min(400, Math.round(ps.scale)))}"`);
  }
  if (ps.orientation) {
    psAttrs.push(`orientation="${ps.orientation}"`);
  }
  const pageSetupXml = psAttrs.length > 0 ? `<pageSetup ${psAttrs.join(" ")}/>` : "";
  return `${printOptionsXml}${pageSetupXml}`;
}

export function parseWorksheetPrintXmlIntoSheet(sheetXml: string, targetSheet: EtWorksheetData): void {
  const nextSetup: EtSheetPrintSetup = { ...(targetSheet.printSetup ?? {}) };
  let touched = false;
  const poMatch = sheetXml.match(/<printOptions\b([^>]*)\/?>/i);
  if (poMatch) {
    const glAttr = readXmlAttr(poMatch[1], "gridLines");
    if (glAttr !== undefined) {
      nextSetup.printGridlines = glAttr === "1" || glAttr.toLowerCase() === "true";
      touched = true;
    }
    const hdAttr = readXmlAttr(poMatch[1], "headings");
    if (hdAttr !== undefined) {
      nextSetup.printHeadings = hdAttr === "1" || hdAttr.toLowerCase() === "true";
      touched = true;
    }
  }
  const psMatch = sheetXml.match(/<pageSetup\b([^>]*)\/?>/i);
  if (psMatch) {
    const orient = (readXmlAttr(psMatch[1], "orientation") ?? "").toLowerCase();
    if (orient === "landscape" || orient === "portrait") {
      nextSetup.orientation = orient;
      touched = true;
    }
    const paperAttr = Number.parseInt(readXmlAttr(psMatch[1], "paperSize") ?? "", 10);
    if (paperAttr === 1 || paperAttr === 8 || paperAttr === 9) {
      nextSetup.pageSize = paperAttr === 1 ? "Letter" : paperAttr === 8 ? "A3" : "A4";
      touched = true;
    }
    const scaleAttr = Number.parseInt(readXmlAttr(psMatch[1], "scale") ?? "", 10);
    if (Number.isFinite(scaleAttr) && scaleAttr >= 10 && scaleAttr <= 400) {
      nextSetup.scale = scaleAttr;
      touched = true;
    }
  }
  if (touched) targetSheet.printSetup = nextSetup;
}

interface EtSheetExtMetaPayload extends Partial<EtWorksheetData> {
  hasExplicitHiddenRowSplit?: boolean;
}

export function serializeSheetMetadataExtXml(sheet: EtWorksheetData): string {
  const hasRowSplit = Boolean(
    (sheet.hiddenRows && Object.keys(sheet.hiddenRows).length > 0) ||
    (sheet.filterHiddenRows && Object.keys(sheet.filterHiddenRows).length > 0)
  );
  const payload: EtSheetExtMetaPayload = {
    comments: sheet.comments,
    hyperlinks: sheet.hyperlinks,
    tabColor: sheet.tabColor,
    freezeMode: sheet.freezeMode,
    autoFilterHiddenByCol: sheet.autoFilterHiddenByCol,
    autoFilterCustomByCol: sheet.autoFilterCustomByCol,
    hiddenRows: hasRowSplit ? sheet.hiddenRows : undefined,
    filterHiddenRows: hasRowSplit ? sheet.filterHiddenRows : undefined,
    hasExplicitHiddenRowSplit: hasRowSplit ? true : undefined,
    isChartVisible: sheet.isChartVisible,
    chartKind: sheet.chartKind,
    chartConfig: sheet.chartConfig,
    scenarios: sheet.scenarios,
    printSetup: sheet.printSetup,
    runtimeObjects: sheet.runtimeObjects
  };
  const jsonText = JSON.stringify(payload);
  if (jsonText === "{}") return "";
  return `<extLst><ext uri="{WO-ET-META-V1}"><etMeta payload="${encodeURIComponent(jsonText)}"/></ext></extLst>`;
}

function collectActiveRowNumbers(rowMap?: Record<number, boolean>): Set<number> {
  const out = new Set<number>();
  for (const [k, isOn] of Object.entries(rowMap ?? {})) {
    const rowNum = Number(k);
    if (isOn && rowNum >= 1) out.add(rowNum);
  }
  return out;
}

function reconcileHiddenRowsWithExtMeta(parsed: EtSheetExtMetaPayload, targetSheet: EtWorksheetData): void {
  const stdHidden = new Set<number>([
    ...collectActiveRowNumbers(targetSheet.hiddenRows),
    ...collectActiveRowNumbers(targetSheet.filterHiddenRows)
  ]);
  const extManual = collectActiveRowNumbers(parsed.hiddenRows);
  const extFilter = collectActiveRowNumbers(parsed.filterHiddenRows);
  const extHidden = new Set<number>([...extManual, ...extFilter]);
  const isSameSet = stdHidden.size === extHidden.size && Array.from(stdHidden).every((rowNum) => extHidden.has(rowNum));
  if (isSameSet) {
    targetSheet.hiddenRows = extManual.size > 0 ? parsed.hiddenRows : undefined;
    targetSheet.filterHiddenRows = extFilter.size > 0 ? parsed.filterHiddenRows : undefined;
    return;
  }
  const nextManual: Record<number, boolean> = {};
  const nextFilter: Record<number, boolean> = {};
  for (const rowNum of stdHidden) {
    if (extHidden.has(rowNum)) {
      if (extManual.has(rowNum)) nextManual[rowNum] = true;
      if (extFilter.has(rowNum)) nextFilter[rowNum] = true;
    } else {
      if (targetSheet.hiddenRows?.[rowNum]) nextManual[rowNum] = true;
      if (targetSheet.filterHiddenRows?.[rowNum]) nextFilter[rowNum] = true;
    }
  }
  targetSheet.hiddenRows = Object.keys(nextManual).length > 0 ? nextManual : undefined;
  targetSheet.filterHiddenRows = Object.keys(nextFilter).length > 0 ? nextFilter : undefined;
}

function mergeExtPrintSetupIntoSheet(extPrint: EtSheetPrintSetup | undefined, targetSheet: EtWorksheetData): void {
  if (!extPrint) return;
  const stdPrint = targetSheet.printSetup ?? {};
  const stdTitleRange = parsePrintTitleRowsRange(stdPrint.printTitleRows);
  const extTitleRange = parsePrintTitleRowsRange(extPrint.printTitleRows);
  const keepExtTitleRaw =
    stdTitleRange &&
    extTitleRange &&
    stdTitleRange.startRow === extTitleRange.startRow &&
    stdTitleRange.endRow === extTitleRange.endRow;
  const merged: EtSheetPrintSetup = {
    ...extPrint,
    ...stdPrint,
    printTitleRows: keepExtTitleRaw ? extPrint.printTitleRows : (stdPrint.printTitleRows ?? extPrint.printTitleRows)
  };
  if (Object.keys(merged).length > 0) targetSheet.printSetup = merged;
}

function mergeExtRuntimeObjectsIntoSheet(
  extRuntime: EtWorksheetData["runtimeObjects"],
  targetSheet: EtWorksheetData
): void {
  if (!extRuntime) return;
  const existing = targetSheet.runtimeObjects;
  targetSheet.runtimeObjects = {
    ...extRuntime,
    conditionalRules:
      existing && existing.conditionalRules.length > 0 ? existing.conditionalRules : (extRuntime.conditionalRules ?? []),
    validationRules:
      existing && Object.keys(existing.validationRules).length > 0 ? existing.validationRules : (extRuntime.validationRules ?? {}),
    validationRanges:
      existing?.validationRanges && existing.validationRanges.length > 0
        ? existing.validationRanges
        : (extRuntime.validationRanges ?? [])
  };
}

function mergeExtChartAndScenariosIntoSheet(parsed: EtSheetExtMetaPayload, targetSheet: EtWorksheetData): void {
  if (parsed.isChartVisible !== undefined) targetSheet.isChartVisible = parsed.isChartVisible;
  if (parsed.chartKind) targetSheet.chartKind = parsed.chartKind;
  if (parsed.chartConfig) targetSheet.chartConfig = parsed.chartConfig;
  if (parsed.scenarios && parsed.scenarios.length > 0) targetSheet.scenarios = parsed.scenarios;
}

export function restoreSheetMetadataFromExtXml(sheetXml: string, targetSheet: EtWorksheetData): void {
  const metaMatch = sheetXml.match(/<etMeta\b[^>]*\bpayload="([^"]+)"/i);
  if (!metaMatch) return;
  try {
    const parsed = JSON.parse(decodeURIComponent(metaMatch[1])) as EtSheetExtMetaPayload;
    if (parsed.comments && (!targetSheet.comments || Object.keys(targetSheet.comments).length === 0)) {
      targetSheet.comments = parsed.comments;
    }
    if (parsed.hyperlinks && (!targetSheet.hyperlinks || Object.keys(targetSheet.hyperlinks).length === 0)) {
      targetSheet.hyperlinks = parsed.hyperlinks;
    }
    if (parsed.tabColor && !targetSheet.tabColor) targetSheet.tabColor = parsed.tabColor;
    if (parsed.freezeMode && !targetSheet.freezeMode) targetSheet.freezeMode = parsed.freezeMode;
    if (parsed.autoFilterHiddenByCol && !targetSheet.autoFilterHiddenByCol) {
      targetSheet.autoFilterHiddenByCol = parsed.autoFilterHiddenByCol;
    }
    if (parsed.autoFilterCustomByCol && !targetSheet.autoFilterCustomByCol) {
      targetSheet.autoFilterCustomByCol = parsed.autoFilterCustomByCol;
    }
    if (parsed.hasExplicitHiddenRowSplit) reconcileHiddenRowsWithExtMeta(parsed, targetSheet);
    mergeExtChartAndScenariosIntoSheet(parsed, targetSheet);
    mergeExtPrintSetupIntoSheet(parsed.printSetup, targetSheet);
    mergeExtRuntimeObjectsIntoSheet(parsed.runtimeObjects, targetSheet);
  } catch (decodeErr: unknown) {
    if (decodeErr instanceof Error && decodeErr.message.length === 0) return;
  }
}
