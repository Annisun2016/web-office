import { getAllStyleDefinitions, hasBuiltinStyleOverrides, type StyleDefinition } from "../StyleRegistry";
import { extractTableStyleConditionalMap, serializeTableStyleXml } from "./DocxTableStyleAndDropCapHelper";
import {
  NS_CONTENT_TYPES,
  NS_PKG_RELS,
  NS_WORD_MAIN,
  REL_TYPE_CUSTOM_XML,
  REL_TYPE_OFFICE_DOC,
  REL_TYPE_SIGNATURE_ORIGIN,
  type DocxBorderSideSpec,
  type DocxCustomXmlPart,
  type DocxListRegistration,
  type DocxMediaEntry,
  type DocxNumberingLevelInfo,
  type DocxNumberingResolved,
  type DocxRelationshipEntry,
  type DocxSignatureFileEntry,
  type DocxStyleResolved,
  type DocxTableBordersSpec,
  type LiteElement
} from "./DocxTypes";
import {
  formatChineseMyriadInt,
  formatExtendedChineseOoxmlCounter,
  normalizeLegacyBulletAndPuaText,
  resolveThemeFontName,
  resolveWordColorElementHex,
  serializeDocxLevelInfoToXml,
  type DocxThemeResolved
} from "./DocxThemeAndSymbolCodec";
import { escapeXml, findChildByLocal, findChildrenByLocal, getAttrByLocal, isWordBoolOn, parseXmlDocument } from "./DocxXmlDom";

export const DEFAULT_PARAGRAPH_STYLE_KEY = "__defaultParagraph__";

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const importedBuiltinStylesCache = new Map<string, DocxStyleResolved>();

export function captureImportedDocxStylesCacheSnapshot(): Array<[string, DocxStyleResolved]> {
  return Array.from(importedBuiltinStylesCache.entries()).map(([keyName, styleVal]) => [
    keyName,
    { ...styleVal }
  ]);
}

export function restoreImportedDocxStylesCacheSnapshot(
  entries?: ReadonlyArray<readonly [string, DocxStyleResolved]> | null
): void {
  importedBuiltinStylesCache.clear();
  if (!entries) return;
  for (const [keyName, styleVal] of entries) {
    importedBuiltinStylesCache.set(keyName, { ...styleVal });
  }
}

export function clearImportedDocxStylesCache(): void {
  importedBuiltinStylesCache.clear();
}

export function encodeBytesToBase64(bytes: Uint8Array): string {
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;
    parts.push(
      BASE64_ALPHABET[(triple >> 18) & 63],
      BASE64_ALPHABET[(triple >> 12) & 63],
      i + 1 < bytes.length ? BASE64_ALPHABET[(triple >> 6) & 63] : "=",
      i + 2 < bytes.length ? BASE64_ALPHABET[triple & 63] : "="
    );
  }
  return parts.join("");
}

export function decodeBase64ToBytes(base64Raw: string): Uint8Array {
  const clean = base64Raw.replace(/[^A-Za-z0-9+/=]/g, "");
  const padLen = clean.endsWith("==") ? 2 : clean.endsWith("=") ? 1 : 0;
  const outLen = Math.max(0, Math.floor((clean.length * 3) / 4) - padLen);
  const out = new Uint8Array(outLen);
  let writeIdx = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = Math.max(0, BASE64_ALPHABET.indexOf(clean[i]));
    const c1 = Math.max(0, BASE64_ALPHABET.indexOf(clean[i + 1] ?? "A"));
    const c2 = Math.max(0, BASE64_ALPHABET.indexOf(clean[i + 2] ?? "A"));
    const c3 = Math.max(0, BASE64_ALPHABET.indexOf(clean[i + 3] ?? "A"));
    const triple = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    if (writeIdx < outLen) out[writeIdx++] = (triple >> 16) & 255;
    if (writeIdx < outLen) out[writeIdx++] = (triple >> 8) & 255;
    if (writeIdx < outLen) out[writeIdx++] = triple & 255;
  }
  return out;
}

export function parseDataUrlImage(dataUrl: string): { mimeType: string; extension: string; bytes: Uint8Array } | null {
  const match = dataUrl.match(/^data:(image\/([a-zA-Z0-9+.-]+));base64,([\s\S]+)$/);
  if (!match) return null;
  const mimeType = match[1].toLowerCase();
  const rawSub = match[2].toLowerCase();
  const extension = rawSub === "jpeg" ? "jpg" : rawSub === "svg+xml" ? "svg" : rawSub;
  return { mimeType, extension, bytes: decodeBase64ToBytes(match[3]) };
}

export function guessMimeFromPartName(partName: string): string {
  const lower = partName.toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".gif")) return "image/gif";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".svg")) return "image/svg+xml";
  return "application/octet-stream";
}

const HEADING_SPECS: ReadonlyArray<{ lvl: number; halfPt: number; color: string; beforeTw: number; afterTw: number }> = [
  { lvl: 1, halfPt: 44, color: "1F2329", beforeTw: 240, afterTw: 120 },
  { lvl: 2, halfPt: 36, color: "1E40AF", beforeTw: 200, afterTw: 100 },
  { lvl: 3, halfPt: 30, color: "1D4ED8", beforeTw: 180, afterTw: 90 },
  { lvl: 4, halfPt: 26, color: "2563EB", beforeTw: 150, afterTw: 60 },
  { lvl: 5, halfPt: 22, color: "3B82F6", beforeTw: 120, afterTw: 60 },
  { lvl: 6, halfPt: 21, color: "64748B", beforeTw: 90, afterTw: 60 }
];

function buildCustomStylePPrXml(st: {
  kind?: string;
  textAlign?: string;
  spaceBeforePt?: number;
  spaceAfterPt?: number;
  lineHeightRatio?: number;
  lineTw?: number;
  lineRule?: "auto" | "exact" | "atLeast";
  indentLeftCh?: number;
  leftTw?: number;
  rightTw?: number;
  firstLineTw?: number;
  hangingTw?: number;
  firstLineIndentCh?: number;
  outlineLevel?: number;
}): string {
  if (st.kind === "character") return "";
  const parts: string[] = [];
  if (st.textAlign) {
    const jcVal = st.textAlign === "center" ? "center" : st.textAlign === "right" ? "right" : st.textAlign === "left" ? "left" : "both";
    parts.push(`<w:jc w:val="${jcVal}"/>`);
  }
  const beforeTw = Math.round((st.spaceBeforePt ?? 0) * 20);
  const afterTw = Math.round((st.spaceAfterPt ?? 0) * 20);
  let lineAttr = "";
  if ((st.lineRule === "exact" || st.lineRule === "atLeast") && st.lineTw && st.lineTw > 0) {
    lineAttr = ` w:line="${Math.round(st.lineTw)}" w:lineRule="${st.lineRule}"`;
  } else if (st.lineHeightRatio && st.lineHeightRatio > 0 && st.lineHeightRatio !== 1) {
    lineAttr = ` w:line="${Math.round(st.lineHeightRatio * 240)}" w:lineRule="auto"`;
  }
  if (beforeTw > 0 || afterTw > 0 || lineAttr) {
    parts.push(`<w:spacing w:before="${beforeTw}" w:after="${afterTw}"${lineAttr}/>`);
  }
  const leftTw = st.leftTw ?? (st.indentLeftCh && st.indentLeftCh > 0 ? Math.round(st.indentLeftCh * 210) : 0);
  const rightTw = st.rightTw ?? 0;
  const hangTw = st.hangingTw ?? (st.firstLineIndentCh && st.firstLineIndentCh < 0 ? Math.round(Math.abs(st.firstLineIndentCh) * 210) : 0);
  const firstTw = hangTw > 0 ? 0 : (st.firstLineTw !== undefined ? st.firstLineTw : (st.firstLineIndentCh && st.firstLineIndentCh > 0 ? Math.round(st.firstLineIndentCh * 210) : 0));
  const indAttrs = [
    leftTw > 0 ? `w:left="${leftTw}"` : "",
    rightTw > 0 ? `w:right="${rightTw}"` : "",
    hangTw > 0 ? `w:hanging="${hangTw}"` : firstTw > 0 ? `w:firstLine="${firstTw}"` : ""
  ].filter(Boolean);
  if (indAttrs.length > 0) parts.push(`<w:ind ${indAttrs.join(" ")}/>`);
  if (st.outlineLevel !== undefined && st.outlineLevel >= 1 && st.outlineLevel <= 9) {
    parts.push(`<w:outlineLvl w:val="${st.outlineLevel - 1}"/>`);
  }
  return parts.length > 0 ? `<w:pPr>${parts.join("")}</w:pPr>` : "";
}

function serializeStyleDefinitionXml(st: StyleDefinition, isCustomAttr: boolean): string {
  const isChar = st.kind === "character";
  const sType = isChar ? "character" : "paragraph";
  const halfPt = st.fontSizePt > 0 ? Math.round(st.fontSizePt * 2) : 0;
  const cleanCol = st.color ? st.color.replace(/^#/, "").trim().toUpperCase() : "";
  const basedRef = st.basedOn ? escapeXml(st.basedOn === "normal" ? "Normal" : st.basedOn) : "";
  const nextRef = !isChar && st.nextStyle ? escapeXml(st.nextStyle === "normal" ? "Normal" : st.nextStyle) : "";
  const basedXml = basedRef ? `<w:basedOn w:val="${basedRef}"/>` : "";
  const nextXml = nextRef ? `<w:next w:val="${nextRef}"/>` : "";
  const pPrXml = buildCustomStylePPrXml(st);
  const rPrParts: string[] = [];
  if (st.fontFamily) {
    const safeFont = escapeXml(st.fontFamily);
    rPrParts.push(`<w:rFonts w:ascii="${safeFont}" w:hAnsi="${safeFont}" w:eastAsia="${safeFont}"/>`);
  }
  if (st.isBold) rPrParts.push("<w:b/>");
  if (st.isItalic) rPrParts.push("<w:i/>");
  if (cleanCol) rPrParts.push(`<w:color w:val="${escapeXml(cleanCol)}"/>`);
  if (halfPt > 0) rPrParts.push(`<w:sz w:val="${halfPt}"/><w:szCs w:val="${halfPt}"/>`);
  const rPrXml = rPrParts.length > 0 ? `<w:rPr>${rPrParts.join("")}</w:rPr>` : "";
  const customFlag = isCustomAttr ? ` w:customStyle="1"` : "";
  return `<w:style w:type="${sType}"${customFlag} w:styleId="${escapeXml(st.id)}"><w:name w:val="${escapeXml(st.canonicalName)}"/><w:qFormat/>${basedXml}${nextXml}${pPrXml}${rPrXml}</w:style>`;
}

function serializeCachedBuiltinDocxStyleXml(cached: DocxStyleResolved): string {
  if (cached.styleType === "table") {
    return serializeTableStyleXml(cached);
  }
  const sType = cached.styleType === "character" ? "character" : "paragraph";
  const basedXml = cached.basedOn ? `<w:basedOn w:val="${escapeXml(cached.basedOn)}"/>` : "";
  const pPrParts: string[] = [];
  if (cached.jc) pPrParts.push(`<w:jc w:val="${escapeXml(cached.jc)}"/>`);
  if (cached.beforeTw !== undefined || cached.afterTw !== undefined || cached.lineTw !== undefined) {
    const bAttr = cached.beforeTw !== undefined ? ` w:before="${cached.beforeTw}"` : "";
    const aAttr = cached.afterTw !== undefined ? ` w:after="${cached.afterTw}"` : "";
    const lAttr = cached.lineTw !== undefined ? ` w:line="${cached.lineTw}" w:lineRule="${escapeXml(cached.lineRule ?? "auto")}"` : "";
    pPrParts.push(`<w:spacing${bAttr}${aAttr}${lAttr}/>`);
  }
  const indAttrs = [
    cached.leftTw !== undefined ? `w:left="${cached.leftTw}"` : "",
    cached.rightTw !== undefined ? `w:right="${cached.rightTw}"` : "",
    cached.hangingTw !== undefined ? `w:hanging="${cached.hangingTw}"` : cached.firstLineTw !== undefined ? `w:firstLine="${cached.firstLineTw}"` : ""
  ].filter(Boolean);
  if (indAttrs.length > 0) pPrParts.push(`<w:ind ${indAttrs.join(" ")}/>`);
  const rPrParts: string[] = [];
  if (cached.asciiFontFamily || cached.eastAsiaFontFamily || cached.fontFamily) {
    const asc = escapeXml(cached.asciiFontFamily ?? cached.fontFamily ?? "Calibri");
    const ea = escapeXml(cached.eastAsiaFontFamily ?? cached.fontFamily ?? "宋体");
    rPrParts.push(`<w:rFonts w:ascii="${asc}" w:hAnsi="${asc}" w:eastAsia="${ea}"/>`);
  }
  if (cached.isBold) rPrParts.push("<w:b/>");
  if (cached.isItalic) rPrParts.push("<w:i/>");
  if (cached.colorHex) rPrParts.push(`<w:color w:val="${escapeXml(cached.colorHex)}"/>`);
  if (cached.halfPtSize) rPrParts.push(`<w:sz w:val="${cached.halfPtSize}"/><w:szCs w:val="${cached.halfPtSize}"/>`);
  const pPrXml = sType === "paragraph" && pPrParts.length > 0 ? `<w:pPr>${pPrParts.join("")}</w:pPr>` : "";
  const rPrXml = rPrParts.length > 0 ? `<w:rPr>${rPrParts.join("")}</w:rPr>` : "";
  return `<w:style w:type="${sType}" w:styleId="${escapeXml(cached.styleId)}"><w:name w:val="${escapeXml(cached.name || cached.styleId)}"/>${basedXml}${pPrXml}${rPrXml}</w:style>`;
}

function buildReferencedBuiltinStylesXml(
  usedStyleIds: ReadonlySet<string> | undefined,
  emittedIds: Set<string>,
  allDefs: readonly StyleDefinition[]
): string {
  if (!usedStyleIds || usedStyleIds.size === 0) return "";
  const out: string[] = [];
  for (const rawEntry of usedStyleIds) {
    const isCharHint = rawEntry.startsWith("char:");
    const refId = isCharHint ? rawEntry.slice(5) : rawEntry;
    if (!refId || emittedIds.has(refId)) continue;
    emittedIds.add(refId);
    const cached = importedBuiltinStylesCache.get(refId);
    if (cached) {
      out.push(serializeCachedBuiltinDocxStyleXml(cached));
      continue;
    }
    const regDef = allDefs.find((defItem) => defItem.id === refId || defItem.id.toLowerCase() === refId.toLowerCase());
    if (regDef) {
      out.push(serializeStyleDefinitionXml({ ...regDef, id: refId }, false));
      continue;
    }
    const inferredChar = isCharHint || /^(?:Strong|Emphasis|SubtleEmphasis|IntenseEmphasis|BookTitle|PlaceholderText|Hyperlink)$/i.test(refId);
    const sType = inferredChar ? "character" : "paragraph";
    const basedXml = inferredChar ? "" : `<w:basedOn w:val="Normal"/>`;
    out.push(`<w:style w:type="${sType}" w:styleId="${escapeXml(refId)}"><w:name w:val="${escapeXml(refId)}"/>${basedXml}</w:style>`);
  }
  return out.join("");
}

export function buildStylesXml(usedStyleIds?: ReadonlySet<string>): string {
  const allDefs = getAllStyleDefinitions();
  const emittedIds = new Set<string>(["Normal", "Quote"]);
  const headingItems = HEADING_SPECS.map((sp) => {
    emittedIds.add(`Heading${sp.lvl}`);
    const def = allDefs.find((defItem) => defItem.id === `heading${sp.lvl}`);
    const halfPt = def && hasBuiltinStyleOverrides(def.id) ? Math.round(def.fontSizePt * 2) : sp.halfPt;
    const col = escapeXml(def && hasBuiltinStyleOverrides(def.id) ? def.color.replace(/^#/, "").toUpperCase() : sp.color);
    return `<w:style w:type="paragraph" w:styleId="Heading${sp.lvl}"><w:name w:val="heading ${sp.lvl}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="${sp.beforeTw}" w:after="${sp.afterTw}"/><w:outlineLvl w:val="${sp.lvl - 1}"/></w:pPr><w:rPr><w:b/><w:color w:val="${col}"/><w:sz w:val="${halfPt}"/><w:szCs w:val="${halfPt}"/></w:rPr></w:style>`;
  }).join("");
  const normDef = allDefs.find((defItem) => defItem.id === "normal");
  const normSz = normDef && hasBuiltinStyleOverrides("normal") ? Math.round(normDef.fontSizePt * 2) : 21;
  const normCol = normDef && hasBuiltinStyleOverrides("normal")
    ? `<w:color w:val="${escapeXml(normDef.color.replace(/^#/, "").toUpperCase())}"/>`
    : "";
  const normFont = escapeXml(normDef && hasBuiltinStyleOverrides("normal") ? normDef.fontFamily : "宋体");
  const normalXml = `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:pPr><w:widowControl w:val="0"/><w:jc w:val="both"/></w:pPr><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="${normFont}"/>${normCol}<w:sz w:val="${normSz}"/><w:szCs w:val="${normSz}"/></w:rPr></w:style>`;
  const quoteXml = `<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:pPr><w:ind w:left="420"/><w:pBdr><w:left w:val="single" w:sz="18" w:space="8" w:color="CBD5E1"/></w:pBdr></w:pPr><w:rPr><w:color w:val="475569"/></w:rPr></w:style>`;
  const customItems = allDefs
    .filter((st) => st.isCustom)
    .map((st) => {
      emittedIds.add(st.id);
      return serializeStyleDefinitionXml(st, true);
    })
    .join("");
  const refBuiltinXml = buildReferencedBuiltinStylesXml(usedStyleIds, emittedIds, allDefs);
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="${NS_WORD_MAIN}">${normalXml}${headingItems}${quoteXml}${customItems}${refBuiltinXml}</w:styles>`;
}

function parseOptionalIntAttr(el: LiteElement | undefined, attrName: string): number | undefined {
  const raw = getAttrByLocal(el, attrName);
  if (raw === null) return undefined;
  const num = Number.parseInt(raw, 10);
  return Number.isFinite(num) ? num : undefined;
}

function extractStyleIndentProps(pPr: LiteElement | undefined): Pick<
  DocxStyleResolved,
  "leftTw" | "rightTw" | "firstLineTw" | "hangingTw" | "firstLineChars" | "leftChars" | "rightChars" | "hangingChars"
> {
  const indEl = findChildByLocal(pPr, "ind");
  if (!indEl) return {};
  return {
    leftTw: parseOptionalIntAttr(indEl, "left"),
    rightTw: parseOptionalIntAttr(indEl, "right"),
    firstLineTw: parseOptionalIntAttr(indEl, "firstLine"),
    hangingTw: parseOptionalIntAttr(indEl, "hanging"),
    firstLineChars: parseOptionalIntAttr(indEl, "firstLineChars"),
    leftChars: parseOptionalIntAttr(indEl, "leftChars"),
    rightChars: parseOptionalIntAttr(indEl, "rightChars"),
    hangingChars: parseOptionalIntAttr(indEl, "hangingChars")
  };
}

export function parseTableBordersElement(
  tblBordersEl: LiteElement | undefined,
  theme?: DocxThemeResolved
): DocxTableBordersSpec | undefined {
  if (!tblBordersEl) return undefined;
  const spec: DocxTableBordersSpec = {};
  let hasAny = false;
  for (const side of ["top", "bottom", "left", "right", "insideH", "insideV"] as const) {
    const sideEl = findChildByLocal(tblBordersEl, side);
    if (!sideEl) continue;
    const val = getAttrByLocal(sideEl, "val") ?? "none";
    const szEighthPt = Number.parseInt(getAttrByLocal(sideEl, "sz") ?? "4", 10) || 4;
    const resolvedHex = resolveWordColorElementHex(sideEl, "color", "themeColor", "themeTint", "themeShade", theme) ?? "000000";
    spec[side] = { val, szEighthPt, colorHex: resolvedHex } satisfies DocxBorderSideSpec;
    hasAny = true;
  }
  return hasAny ? spec : undefined;
}

function buildBuiltinTableGridBorders(): DocxTableBordersSpec {
  const defaultSide: DocxBorderSideSpec = { val: "single", szEighthPt: 4, colorHex: "000000" };
  return {
    top: defaultSide, bottom: defaultSide, left: defaultSide,
    right: defaultSide, insideH: defaultSide, insideV: defaultSide
  };
}

function extractStyleFonts(rFonts: LiteElement | undefined, theme?: DocxThemeResolved): {
  fontFamily?: string;
  asciiFontFamily?: string;
  eastAsiaFontFamily?: string;
} {
  if (!rFonts) return {};
  const ea = getAttrByLocal(rFonts, "eastAsia") ?? resolveThemeFontName(getAttrByLocal(rFonts, "eastAsiaTheme"), theme);
  const ascii = getAttrByLocal(rFonts, "ascii") ?? getAttrByLocal(rFonts, "hAnsi") ?? resolveThemeFontName(getAttrByLocal(rFonts, "asciiTheme") ?? getAttrByLocal(rFonts, "hAnsiTheme"), theme);
  return {
    fontFamily: ea ?? ascii ?? undefined,
    asciiFontFamily: ascii ?? undefined,
    eastAsiaFontFamily: ea ?? undefined
  };
}

function extractStyleParaAndTableExtras(
  styleEl: LiteElement,
  pPr: LiteElement | undefined,
  styleId: string,
  name: string,
  theme?: DocxThemeResolved
): Pick<DocxStyleResolved, "numId" | "ilvl" | "hasBottomBorder" | "tableBorders" | "tblCellShadingHex" | "tblStylePrMap"> {
  const numPr = findChildByLocal(pPr, "numPr");
  const numId = parseOptionalIntAttr(findChildByLocal(numPr, "numId"), "val");
  const ilvl = parseOptionalIntAttr(findChildByLocal(numPr, "ilvl"), "val");
  const bottomBdr = findChildByLocal(findChildByLocal(pPr, "pBdr"), "bottom");
  const bottomVal = getAttrByLocal(bottomBdr, "val");
  const hasBottomBorder = Boolean(bottomBdr && bottomVal && bottomVal !== "none" && bottomVal !== "nil");
  const tblBorders = parseTableBordersElement(findChildByLocal(findChildByLocal(styleEl, "tblPr"), "tblBorders"), theme);
  const isTableGrid = /^table\s*grid$/i.test(name) || /^tablegrid$/i.test(styleId) || /网格型/.test(name);
  const condInfo = extractTableStyleConditionalMap(styleEl);
  return {
    numId: numId !== undefined && numId >= 0 ? numId : undefined,
    ilvl: ilvl !== undefined && ilvl >= 0 ? ilvl : undefined,
    hasBottomBorder: hasBottomBorder || undefined,
    tableBorders: tblBorders ?? (isTableGrid ? buildBuiltinTableGridBorders() : undefined),
    tblCellShadingHex: condInfo.tblCellShadingHex,
    tblStylePrMap: condInfo.tblStylePrMap
  };
}

function extractRawStyleNode(styleEl: LiteElement, theme?: DocxThemeResolved): DocxStyleResolved {
  const styleId = getAttrByLocal(styleEl, "styleId") ?? "";
  const name = getAttrByLocal(findChildByLocal(styleEl, "name"), "val") ?? styleId;
  const rawType = (getAttrByLocal(styleEl, "type") ?? "paragraph").toLowerCase();
  const customAttr = getAttrByLocal(styleEl, "customStyle");
  const defaultAttr = getAttrByLocal(styleEl, "default");
  const pPr = findChildByLocal(styleEl, "pPr");
  const rPr = findChildByLocal(styleEl, "rPr");
  const isTocStyle = /^toc\b/i.test(name) || /^toc/i.test(styleId);
  const hMatch = isTocStyle ? null : (name.match(/^(?:heading\s*|标题\s*)([1-6])$/i) ?? styleId.match(/^(?:Heading|标题)([1-6])$/i));
  const outlineVal = isTocStyle ? null : getAttrByLocal(findChildByLocal(pPr, "outlineLvl"), "val");
  const spacingEl = findChildByLocal(pPr, "spacing");
  const fonts = extractStyleFonts(findChildByLocal(rPr, "rFonts"), theme);
  const styleType: DocxStyleResolved["styleType"] = rawType === "character" ? "character" : rawType === "table" ? "table" : "paragraph";
  return {
    styleId,
    name,
    basedOn: getAttrByLocal(findChildByLocal(styleEl, "basedOn"), "val") ?? undefined,
    nextStyleId: getAttrByLocal(findChildByLocal(styleEl, "next"), "val") ?? undefined,
    isDefault: defaultAttr === "1" || defaultAttr === "true",
    isCustom: customAttr === "1" || customAttr === "true",
    styleType,
    ...fonts,
    headingLevel: hMatch ? Number(hMatch[1]) : outlineVal !== null && Number(outlineVal) >= 0 && Number(outlineVal) < 6 ? Number(outlineVal) + 1 : undefined,
    isBlockquote: /quote|引用/i.test(name) || /quote/i.test(styleId),
    halfPtSize: parseOptionalIntAttr(findChildByLocal(rPr, "sz"), "val") ?? parseOptionalIntAttr(findChildByLocal(rPr, "szCs"), "val"),
    isBold: findChildByLocal(rPr, "b") ? isWordBoolOn(findChildByLocal(rPr, "b")) : undefined,
    isItalic: findChildByLocal(rPr, "i") ? isWordBoolOn(findChildByLocal(rPr, "i")) : undefined,
    colorHex: resolveWordColorElementHex(findChildByLocal(rPr, "color"), "val", "themeColor", "themeTint", "themeShade", theme),
    jc: getAttrByLocal(findChildByLocal(pPr, "jc"), "val") ?? undefined,
    beforeTw: parseOptionalIntAttr(spacingEl, "before"),
    afterTw: parseOptionalIntAttr(spacingEl, "after"),
    beforeLines: parseOptionalIntAttr(spacingEl, "beforeLines"),
    afterLines: parseOptionalIntAttr(spacingEl, "afterLines"),
    lineTw: parseOptionalIntAttr(spacingEl, "line"),
    lineRule: getAttrByLocal(spacingEl, "lineRule") ?? undefined,
    ...extractStyleIndentProps(pPr),
    ...extractStyleParaAndTableExtras(styleEl, pPr, styleId, name, theme)
  };
}

function mergeStyleSpacingAndIndent(
  merged: DocxStyleResolved,
  child: DocxStyleResolved,
  parent: DocxStyleResolved
): void {
  if (child.beforeTw === undefined && child.beforeLines === undefined) {
    merged.beforeTw = parent.beforeTw;
    merged.beforeLines = parent.beforeLines;
  }
  if (child.afterTw === undefined && child.afterLines === undefined) {
    merged.afterTw = parent.afterTw;
    merged.afterLines = parent.afterLines;
  }
  merged.lineTw ??= parent.lineTw;
  merged.lineRule ??= parent.lineRule;
  if (child.leftTw === undefined && child.leftChars === undefined) {
    merged.leftTw = parent.leftTw;
    merged.leftChars = parent.leftChars;
  }
  if (child.rightTw === undefined && child.rightChars === undefined) {
    merged.rightTw = parent.rightTw;
    merged.rightChars = parent.rightChars;
  }
  const hasChildFirstOrHang =
    child.firstLineTw !== undefined ||
    child.hangingTw !== undefined ||
    child.firstLineChars !== undefined ||
    child.hangingChars !== undefined;
  if (!hasChildFirstOrHang) {
    merged.firstLineTw = parent.firstLineTw;
    merged.hangingTw = parent.hangingTw;
    merged.firstLineChars = parent.firstLineChars;
    merged.hangingChars = parent.hangingChars;
  } else if (child.hangingTw !== undefined || child.hangingChars !== undefined) {
    merged.firstLineTw = undefined;
    merged.firstLineChars = undefined;
  } else {
    merged.hangingTw = undefined;
    merged.hangingChars = undefined;
  }
}

function mergeParentStyleIntoChild(child: DocxStyleResolved, parent: DocxStyleResolved): DocxStyleResolved {
  const isDefaultNormal = Boolean(parent.isDefault) || parent.styleId === "Normal" || parent.styleId === "a" || /^normal$/i.test(parent.name);
  const merged: DocxStyleResolved = { ...child };
  if (!isDefaultNormal || (parent.fontFamily && parent.fontFamily !== "SimSun" && parent.fontFamily !== "宋体" && parent.fontFamily !== "Calibri")) {
    merged.fontFamily ??= parent.fontFamily;
  }
  merged.asciiFontFamily ??= parent.asciiFontFamily;
  merged.eastAsiaFontFamily ??= parent.eastAsiaFontFamily;
  if (!isDefaultNormal || (parent.halfPtSize !== undefined && parent.halfPtSize !== 21)) {
    merged.halfPtSize ??= parent.halfPtSize;
  }
  merged.isBold ??= parent.isBold;
  merged.isItalic ??= parent.isItalic;
  merged.colorHex ??= parent.colorHex;
  merged.headingLevel ??= parent.headingLevel;
  merged.isBlockquote = Boolean(merged.isBlockquote || parent.isBlockquote);
  if (!isDefaultNormal || parent.jc !== "both") merged.jc ??= parent.jc;
  mergeStyleSpacingAndIndent(merged, child, parent);
  merged.numId ??= parent.numId;
  merged.ilvl ??= parent.ilvl;
  merged.hasBottomBorder ??= parent.hasBottomBorder;
  if (parent.tableBorders || merged.tableBorders) {
    merged.tableBorders = { ...parent.tableBorders, ...merged.tableBorders };
  }
  merged.tblCellShadingHex ??= parent.tblCellShadingHex;
  if (parent.tblStylePrMap || merged.tblStylePrMap) {
    merged.tblStylePrMap = { ...(parent.tblStylePrMap ?? {}), ...(merged.tblStylePrMap ?? {}) };
  }
  return merged;
}

function extractDocDefaultsBaseline(root: LiteElement, theme?: DocxThemeResolved): Partial<DocxStyleResolved> {
  const docDefaults = findChildByLocal(root, "docDefaults");
  if (!docDefaults) return {};
  const rPr = findChildByLocal(findChildByLocal(docDefaults, "rPrDefault"), "rPr");
  const pPr = findChildByLocal(findChildByLocal(docDefaults, "pPrDefault"), "pPr");
  const spacingEl = findChildByLocal(pPr, "spacing");
  const fonts = extractStyleFonts(findChildByLocal(rPr, "rFonts"), theme);
  return {
    ...fonts,
    halfPtSize: parseOptionalIntAttr(findChildByLocal(rPr, "sz"), "val") ?? parseOptionalIntAttr(findChildByLocal(rPr, "szCs"), "val"),
    colorHex: resolveWordColorElementHex(findChildByLocal(rPr, "color"), "val", "themeColor", "themeTint", "themeShade", theme),
    jc: getAttrByLocal(findChildByLocal(pPr, "jc"), "val") ?? undefined,
    beforeTw: parseOptionalIntAttr(spacingEl, "before"),
    afterTw: parseOptionalIntAttr(spacingEl, "after"),
    beforeLines: parseOptionalIntAttr(spacingEl, "beforeLines"),
    afterLines: parseOptionalIntAttr(spacingEl, "afterLines"),
    lineTw: parseOptionalIntAttr(spacingEl, "line"),
    lineRule: getAttrByLocal(spacingEl, "lineRule") ?? undefined,
    ...extractStyleIndentProps(pPr)
  };
}

function resolveStyleRecursive(
  styleId: string,
  rawMap: ReadonlyMap<string, DocxStyleResolved>,
  memo: Map<string, DocxStyleResolved>,
  visited: Set<string>,
  docDefaults: Partial<DocxStyleResolved>
): DocxStyleResolved | undefined {
  const cached = memo.get(styleId);
  if (cached) return cached;
  const current = rawMap.get(styleId);
  if (!current) return undefined;
  if (visited.has(styleId)) return { ...current };
  visited.add(styleId);
  let resolved: DocxStyleResolved = { ...current };
  if (current.basedOn && current.basedOn !== styleId) {
    const parent = resolveStyleRecursive(current.basedOn, rawMap, memo, visited, docDefaults);
    if (parent) resolved = mergeParentStyleIntoChild(resolved, parent);
  }
  if (resolved.styleType === "paragraph") {
    resolved = mergeParentStyleIntoChild(resolved, { styleId: "__docDefaults__", name: "Normal", isDefault: true, ...docDefaults });
  }
  visited.delete(styleId);
  memo.set(styleId, resolved);
  return resolved;
}

function attachDefaultParagraphStyleEntry(
  resolvedMap: Map<string, DocxStyleResolved>,
  docDefaults: Partial<DocxStyleResolved>
): void {
  let explicitDefault: DocxStyleResolved | undefined;
  let fallbackNormal: DocxStyleResolved | undefined;
  for (const st of resolvedMap.values()) {
    if (st.styleType !== "paragraph") continue;
    if (st.isDefault && !explicitDefault) explicitDefault = st;
    if (!fallbackNormal && (st.styleId === "Normal" || st.styleId === "a" || /^normal$/i.test(st.name))) {
      fallbackNormal = st;
    }
  }
  const chosen = explicitDefault ?? fallbackNormal;
  if (chosen) {
    resolvedMap.set(DEFAULT_PARAGRAPH_STYLE_KEY, { ...chosen, isDefault: true, isCustom: false });
    return;
  }
  const hasDocDefaults = Object.values(docDefaults).some((val) => val !== undefined);
  if (hasDocDefaults) {
    resolvedMap.set(DEFAULT_PARAGRAPH_STYLE_KEY, {
      styleId: "Normal",
      name: "Normal",
      isDefault: true,
      isCustom: false,
      styleType: "paragraph",
      ...docDefaults
    });
  }
}

export function parseStylesXml(xmlText: string | undefined, theme?: DocxThemeResolved): Map<string, DocxStyleResolved> {
  const rawMap = new Map<string, DocxStyleResolved>();
  if (!xmlText) return rawMap;
  const root = parseXmlDocument(xmlText);
  const docDefaults = extractDocDefaultsBaseline(root, theme);
  for (const styleEl of findChildrenByLocal(root, "style")) {
    const item = extractRawStyleNode(styleEl, theme);
    if (item.styleId) rawMap.set(item.styleId, item);
  }
  const resolvedMap = new Map<string, DocxStyleResolved>();
  for (const styleId of rawMap.keys()) {
    const resolved = resolveStyleRecursive(styleId, rawMap, resolvedMap, new Set<string>(), docDefaults);
    if (resolved) {
      resolvedMap.set(styleId, resolved);
      if (resolved.styleType === "table" || (!resolved.isCustom && resolved.styleId !== "Normal" && !/^Heading[1-6]$/.test(resolved.styleId) && resolved.styleId !== "Quote")) {
        importedBuiltinStylesCache.set(resolved.styleId, resolved);
      }
    }
  }
  attachDefaultParagraphStyleEntry(resolvedMap, docDefaults);
  return resolvedMap;
}

function resolveFallbackBulletGlyph(styleCode: string | undefined, bulletChar: string | undefined, lvl: number): string {
  if (lvl === 0 && bulletChar) return bulletChar;
  if (lvl === 0 && styleCode === "bullet-circle") return "○";
  if (lvl === 0 && styleCode === "bullet-square") return "■";
  if (lvl === 0 && styleCode === "bullet-diamond") return "◆";
  if (lvl === 0 && styleCode === "bullet-arrow") return "➢";
  if (lvl === 0 && styleCode === "bullet-check") return "✔";
  return lvl % 3 === 0 ? "•" : lvl % 3 === 1 ? "◦" : "▪";
}

function buildFallbackDecimalLevelXml(lvl: number, resolvedFmt: string, lvlStart: number, styleCode?: string): string {
  if (lvl === 0 && (styleCode === "num-chinese" || (resolvedFmt === "chineseCounting" && styleCode !== "num-cn-fullparen"))) {
    return `<w:lvl w:ilvl="0"><w:start w:val="${lvlStart}"/><w:numFmt w:val="chineseCounting"/><w:suff w:val="nothing"/><w:lvlText w:val="%1、"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="0" w:firstLine="420"/></w:pPr></w:lvl>`;
  }
  if (lvl === 0 && styleCode === "num-cn-fullparen") {
    return `<w:lvl w:ilvl="0"><w:start w:val="${lvlStart}"/><w:numFmt w:val="chineseCounting"/><w:suff w:val="nothing"/><w:lvlText w:val="（%1）"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="0" w:firstLine="420"/></w:pPr></w:lvl>`;
  }
  if (lvl === 0 && (styleCode === "num-circle" || styleCode === "num-circle-ideo" || resolvedFmt === "decimalEnclosedCircle")) {
    return `<w:lvl w:ilvl="0"><w:start w:val="${lvlStart}"/><w:numFmt w:val="decimalEnclosedCircle"/><w:suff w:val="nothing"/><w:lvlText w:val="%1"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="0" w:firstLine="400"/></w:pPr></w:lvl>`;
  }
  if (lvl === 0 && styleCode === "num-full-stop") {
    return `<w:lvl w:ilvl="0"><w:start w:val="${lvlStart}"/><w:numFmt w:val="decimal"/><w:suff w:val="nothing"/><w:lvlText w:val="%1．"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="0" w:firstLine="400"/></w:pPr></w:lvl>`;
  }
  const leftTw = (lvl + 1) * 425;
  const tpl = lvl === 0 && styleCode === "num-paren" ? "%1)" : lvl === 0 && styleCode === "num-both-paren" ? "(%1)" : `%${lvl + 1}.`;
  return `<w:lvl w:ilvl="${lvl}"><w:start w:val="${lvlStart}"/><w:numFmt w:val="${escapeXml(resolvedFmt)}"/><w:lvlText w:val="${tpl}"/><w:lvlJc w:val="left"/><w:pPr><w:tabs><w:tab w:val="num" w:pos="${leftTw}"/></w:tabs><w:ind w:left="${leftTw}" w:hanging="425"/></w:pPr></w:lvl>`;
}

function buildAbstractNumXml(abstractId: number, reg: DocxListRegistration): string {
  const multiTag = reg.kind === "outline" ? `<w:multiLevelType w:val="multilevel"/>` : `<w:multiLevelType w:val="hybridMultilevel"/>`;
  if (reg.explicitLevels && reg.explicitLevels.length > 0) {
    const byLvl = new Map<number, DocxNumberingLevelInfo>(reg.explicitLevels.map((lv) => [lv.ilvl, lv]));
    const fullXml = Array.from({ length: 9 }, (_unused, idx) => {
      const existing = byLvl.get(idx);
      const patched = existing
        ? (idx === 0 && reg.start !== undefined ? { ...existing, start: reg.start } : existing)
        : { ilvl: idx, numFmt: reg.kind === "bullet" ? "bullet" : "decimal", lvlText: reg.kind === "bullet" ? "•" : `%${idx + 1}.`, start: 1, leftTw: (idx + 1) * 420, hangingTw: 420, tabPosTw: (idx + 1) * 420 };
      return serializeDocxLevelInfoToXml(patched);
    }).join("");
    return `<w:abstractNum w:abstractNumId="${abstractId}">${multiTag}${fullXml}</w:abstractNum>`;
  }
  const levels: string[] = [];
  const startAt = reg.start ?? 1;
  const resolvedFmt = reg.numFmt || "decimal";
  for (let lvl = 0; lvl < 9; lvl += 1) {
    const leftTw = (lvl + 1) * 420;
    const lvlStart = lvl === 0 ? Math.max(1, startAt) : 1;
    if (reg.kind === "bullet") {
      const glyph = escapeXml(resolveFallbackBulletGlyph(reg.styleCode, reg.bulletChar, lvl));
      levels.push(`<w:lvl w:ilvl="${lvl}"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="${glyph}"/><w:lvlJc w:val="left"/><w:pPr><w:tabs><w:tab w:val="num" w:pos="${leftTw}"/></w:tabs><w:ind w:left="${leftTw}" w:hanging="420"/></w:pPr></w:lvl>`);
    } else if (reg.kind === "decimal") {
      levels.push(buildFallbackDecimalLevelXml(lvl, resolvedFmt, lvlStart, reg.styleCode));
    } else {
      const tpl = Array.from({ length: lvl + 1 }, (_unused, idx) => `%${idx + 1}`).join(".");
      levels.push(`<w:lvl w:ilvl="${lvl}"><w:start w:val="${lvlStart}"/><w:numFmt w:val="${escapeXml(resolvedFmt)}"/><w:lvlText w:val="${tpl}"/><w:lvlJc w:val="left"/><w:pPr><w:tabs><w:tab w:val="num" w:pos="${leftTw}"/></w:tabs><w:ind w:left="${leftTw}" w:hanging="360"/></w:pPr></w:lvl>`);
    }
  }
  return `<w:abstractNum w:abstractNumId="${abstractId}">${multiTag}${levels.join("")}</w:abstractNum>`;
}

export function buildNumberingXml(lists: readonly DocxListRegistration[]): string {
  const abstractIdByKey = new Map<string, number>();
  const abstractXmls: string[] = [];
  const numXmls: string[] = [];
  for (const reg of lists) {
    let absId = reg.abstractNumKey ? abstractIdByKey.get(reg.abstractNumKey) : undefined;
    if (absId === undefined) {
      absId = abstractXmls.length + 1;
      abstractXmls.push(buildAbstractNumXml(absId, reg));
      if (reg.abstractNumKey) abstractIdByKey.set(reg.abstractNumKey, absId);
    }
    const overridesXml = (reg.startOverrides ?? [])
      .map((ov) => `<w:lvlOverride w:ilvl="${ov.ilvl}"><w:startOverride w:val="${ov.start}"/></w:lvlOverride>`)
      .join("");
    numXmls.push(`<w:num w:numId="${reg.numId}"><w:abstractNumId w:val="${absId}"/>${overridesXml}</w:num>`);
  }
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:numbering xmlns:w="${NS_WORD_MAIN}">${abstractXmls.join("")}${numXmls.join("")}</w:numbering>`;
}

function resolveLvlCharsOrTwipsIndent(
  indEl: LiteElement | undefined,
  charsAttr: string,
  twAttr: string,
  lvlFontSizeTw: number
): number | undefined {
  const charsVal = parseOptionalIntAttr(indEl, charsAttr);
  if (charsVal !== undefined && charsVal > 0) {
    return Math.round((charsVal / 100) * lvlFontSizeTw);
  }
  return parseOptionalIntAttr(indEl, twAttr);
}

function parseSingleLvlElement(lvlEl: LiteElement): DocxNumberingLevelInfo {
  const ilvl = Number.parseInt(getAttrByLocal(lvlEl, "ilvl") ?? "0", 10);
  const numFmt = getAttrByLocal(findChildByLocal(lvlEl, "numFmt"), "val") ?? "decimal";
  const rPr = findChildByLocal(lvlEl, "rPr");
  const rFonts = findChildByLocal(rPr, "rFonts");
  const bulletFont = getAttrByLocal(rFonts, "ascii") ?? getAttrByLocal(rFonts, "hAnsi") ?? undefined;
  const lvlText = normalizeLegacyBulletAndPuaText(getAttrByLocal(findChildByLocal(lvlEl, "lvlText"), "val") ?? "", bulletFont);
  const startStr = getAttrByLocal(findChildByLocal(lvlEl, "start"), "val");
  const lvlPPr = findChildByLocal(lvlEl, "pPr");
  const indEl = findChildByLocal(lvlPPr, "ind");
  const numTabEl = findChildrenByLocal(findChildByLocal(lvlPPr, "tabs"), "tab").find((tb) => getAttrByLocal(tb, "val") === "num");
  const rawJc = getAttrByLocal(findChildByLocal(lvlEl, "lvlJc"), "val");
  const rawSuff = getAttrByLocal(findChildByLocal(lvlEl, "suff"), "val");
  const halfPtSize = parseOptionalIntAttr(findChildByLocal(rPr, "sz"), "val");
  const lvlFontSizeTw = (halfPtSize ?? 21) * 10;
  return {
    ilvl,
    numFmt,
    lvlText,
    start: startStr !== null ? Number.parseInt(startStr, 10) : undefined,
    leftTw: resolveLvlCharsOrTwipsIndent(indEl, "leftChars", "left", lvlFontSizeTw),
    hangingTw: resolveLvlCharsOrTwipsIndent(indEl, "hangingChars", "hanging", lvlFontSizeTw),
    firstLineTw: resolveLvlCharsOrTwipsIndent(indEl, "firstLineChars", "firstLine", lvlFontSizeTw),
    firstLineChars: parseOptionalIntAttr(indEl, "firstLineChars"),
    tabPosTw: parseOptionalIntAttr(numTabEl, "pos"),
    bulletFont,
    lvlJc: rawJc === "center" || rawJc === "right" ? rawJc : "left",
    suff: rawSuff === "space" || rawSuff === "nothing" ? rawSuff : "tab",
    halfPtSize,
    isBold: findChildByLocal(rPr, "b") ? isWordBoolOn(findChildByLocal(rPr, "b")) : undefined,
    isLgl: isWordBoolOn(findChildByLocal(lvlEl, "isLgl")),
    lvlRestart: parseOptionalIntAttr(findChildByLocal(lvlEl, "lvlRestart"), "val"),
    linkedStyleId: getAttrByLocal(findChildByLocal(lvlEl, "pStyle"), "val") ?? undefined
  };
}

function parseSingleAbstractNumNode(absEl: LiteElement): { isMulti: boolean; levels: Map<number, DocxNumberingLevelInfo> } {
  const multiVal = getAttrByLocal(findChildByLocal(absEl, "multiLevelType"), "val") ?? "";
  const levels = new Map<number, DocxNumberingLevelInfo>();
  let hasMultilevelFeature = false;
  for (const lvlEl of findChildrenByLocal(absEl, "lvl")) {
    const info = parseSingleLvlElement(lvlEl);
    levels.set(info.ilvl, info);
    if (info.linkedStyleId) hasMultilevelFeature = true;
    const placeholders = info.lvlText.match(/%([1-9])/g) ?? [];
    if (info.ilvl > 0 && placeholders.some((tok) => Number(tok.slice(1)) <= info.ilvl)) {
      hasMultilevelFeature = true;
    }
    const isPlainDecimalLevel = info.numFmt === "decimal" && info.lvlText === `%${info.ilvl + 1}.`;
    if (!isPlainDecimalLevel && info.numFmt !== "bullet") hasMultilevelFeature = true;
  }
  const isMulti = multiVal === "multilevel" || (multiVal === "hybridMultilevel" && levels.size >= 2 && hasMultilevelFeature);
  return { isMulti, levels };
}

export function parseNumberingXml(xmlText: string | undefined): Map<number, DocxNumberingResolved> {
  const result = new Map<number, DocxNumberingResolved>();
  if (!xmlText) return result;
  const root = parseXmlDocument(xmlText);
  const abstractMap = new Map<number, { isMulti: boolean; levels: Map<number, DocxNumberingLevelInfo> }>();
  for (const absEl of findChildrenByLocal(root, "abstractNum")) {
    const absId = Number.parseInt(getAttrByLocal(absEl, "abstractNumId") ?? "-1", 10);
    abstractMap.set(absId, parseSingleAbstractNumNode(absEl));
  }
  for (const numEl of findChildrenByLocal(root, "num")) {
    const numId = Number.parseInt(getAttrByLocal(numEl, "numId") ?? "0", 10);
    const absId = Number.parseInt(getAttrByLocal(findChildByLocal(numEl, "abstractNumId"), "val") ?? "-1", 10);
    const absDef = abstractMap.get(absId);
    if (!numId || !absDef) continue;
    const clonedLevels = new Map<number, DocxNumberingLevelInfo>();
    for (const [lvlKey, lvlVal] of absDef.levels.entries()) clonedLevels.set(lvlKey, { ...lvlVal });
    for (const ovEl of findChildrenByLocal(numEl, "lvlOverride")) {
      const ovLvl = Number.parseInt(getAttrByLocal(ovEl, "ilvl") ?? "0", 10);
      const overrideLvlNode = findChildByLocal(ovEl, "lvl");
      if (overrideLvlNode) {
        clonedLevels.set(ovLvl, parseSingleLvlElement(overrideLvlNode));
      }
      const stOv = getAttrByLocal(findChildByLocal(ovEl, "startOverride"), "val");
      const targetLvl = clonedLevels.get(ovLvl);
      if (stOv && targetLvl) targetLvl.start = Number.parseInt(stOv, 10);
    }
    const lvl0 = clonedLevels.get(0);
    const isBullet = lvl0?.numFmt === "bullet";
    const isMultiLevel = !isBullet && (absDef.isMulti || (clonedLevels.get(1)?.lvlText ?? "").includes("%1."));
    result.set(numId, { numId, isBullet, isMultiLevel, levels: clonedLevels });
  }
  return result;
}

const OOXML_CIRCLED_GLYPHS = Array.from("①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳");
const OOXML_CN_DIGITS = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"];
const OOXML_LEGAL_CN_SIMP_DIGITS = ["零", "壹", "贰", "叁", "肆", "伍", "陆", "柒", "捌", "玖"];
const OOXML_LEGAL_CN_TRAD_DIGITS = ["零", "壹", "貳", "參", "肆", "伍", "陸", "柒", "捌", "玖"];
const OOXML_ROMAN_PAIRS: ReadonlyArray<readonly [number, string]> = [
  [1000, "M"], [900, "CM"], [500, "D"], [400, "CD"], [100, "C"], [90, "XC"],
  [50, "L"], [40, "XL"], [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"]
];

function formatOoxmlAlphaOrRoman(numVal: number, isRoman: boolean): string {
  if (numVal <= 0) return String(numVal);
  if (!isRoman) {
    let alphaOut = "";
    for (let cur = numVal; cur > 0; cur = Math.floor((cur - 1) / 26)) {
      alphaOut = String.fromCharCode(65 + ((cur - 1) % 26)) + alphaOut;
    }
    return alphaOut;
  }
  let romanOut = "";
  let rest = Math.min(3999, numVal);
  for (const [val, sym] of OOXML_ROMAN_PAIRS) {
    while (rest >= val) {
      romanOut += sym;
      rest -= val;
    }
  }
  return romanOut;
}

export function formatSingleOoxmlCounter(countVal: number, numFmt: string): string {
  const safeVal = Math.max(1, Math.trunc(countVal));
  const extChinese = formatExtendedChineseOoxmlCounter(safeVal, numFmt);
  if (extChinese !== null) return extChinese;
  switch (numFmt) {
    case "none":
      return "";
    case "upperRoman":
      return formatOoxmlAlphaOrRoman(safeVal, true);
    case "lowerRoman":
      return formatOoxmlAlphaOrRoman(safeVal, true).toLowerCase();
    case "upperLetter":
      return formatOoxmlAlphaOrRoman(safeVal, false);
    case "lowerLetter":
      return formatOoxmlAlphaOrRoman(safeVal, false).toLowerCase();
    case "chineseCounting":
    case "chineseCountingThousand":
    case "japaneseCounting":
    case "taiwaneseCounting":
      return formatChineseMyriadInt(safeVal, OOXML_CN_DIGITS, false);
    case "ideographLegalTraditional":
      return formatChineseMyriadInt(safeVal, OOXML_LEGAL_CN_TRAD_DIGITS, true, "萬");
    case "chineseLegalSimplified":
      return formatChineseMyriadInt(safeVal, OOXML_LEGAL_CN_SIMP_DIGITS, true, "万");
    case "decimalEnclosedCircle":
    case "decimalEnclosedCircleChinese":
      return safeVal <= OOXML_CIRCLED_GLYPHS.length ? OOXML_CIRCLED_GLYPHS[safeVal - 1] : String(safeVal);
    case "decimalEnclosedParen":
      return `(${safeVal})`;
    case "decimalZero":
      return safeVal < 10 ? `0${safeVal}` : String(safeVal);
    default:
      return String(safeVal);
  }
}

export function formatOoxmlLevelMarkerText(
  levels: ReadonlyMap<number, DocxNumberingLevelInfo> | undefined,
  counters: readonly number[],
  ilvl: number
): string {
  const lvlInfo = levels?.get(ilvl);
  if (!lvlInfo) return `${counters[ilvl] ?? 1}.`;
  if (lvlInfo.numFmt === "bullet") return lvlInfo.lvlText || "•";
  if (lvlInfo.numFmt === "none") return "";
  if (!lvlInfo.lvlText) return `${formatSingleOoxmlCounter(counters[ilvl] ?? 1, lvlInfo.numFmt)}.`;
  return lvlInfo.lvlText.replace(/%([1-9])/g, (_match, rawIdx: string) => {
    const targetLvl = Number(rawIdx) - 1;
    const rawFmt = levels?.get(targetLvl)?.numFmt ?? "decimal";
    const useFmt = lvlInfo.isLgl || rawFmt === "bullet" ? "decimal" : rawFmt;
    const val = counters[targetLvl] ?? (levels?.get(targetLvl)?.start ?? 1);
    return formatSingleOoxmlCounter(val, useFmt);
  });
}

export function buildContentTypesXml(
  overrides: ReadonlyArray<{ partName: string; contentType: string }>,
  mediaList: readonly DocxMediaEntry[]
): string {
  const extMimeMap = new Map<string, string>([
    ["rels", "application/vnd.openxmlformats-package.relationships+xml"],
    ["xml", "application/xml"],
    ["bin", "application/vnd.openxmlformats-officedocument.oleObject"]
  ]);
  for (const item of mediaList) extMimeMap.set(item.extension, item.mimeType);
  const defaultsXml = Array.from(extMimeMap.entries())
    .map(([ext, mime]) => `<Default Extension="${escapeXml(ext)}" ContentType="${escapeXml(mime)}"/>`)
    .join("");
  const overridesXml = overrides
    .map((ov) => `<Override PartName="${escapeXml(ov.partName)}" ContentType="${escapeXml(ov.contentType)}"/>`)
    .join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="${NS_CONTENT_TYPES}">${defaultsXml}${overridesXml}</Types>`;
}

export function buildRootRelsXml(
  customXmlParts: readonly DocxCustomXmlPart[] = [],
  signatureFiles: readonly DocxSignatureFileEntry[] = []
): string {
  const customRels = customXmlParts
    .map((part, idx) => `<Relationship Id="rIdCustomXml${idx + 1}" Type="${REL_TYPE_CUSTOM_XML}" Target="${escapeXml(part.partName || `customXml/item${idx + 1}.xml`)}"/>`)
    .join("");
  const hasOrigin = signatureFiles.some((sigEntry) => sigEntry.fileName === "_xmlsignatures/origin.sigs");
  const originRel = hasOrigin
    ? `<Relationship Id="rIdOrigin" Type="${REL_TYPE_SIGNATURE_ORIGIN}" Target="_xmlsignatures/origin.sigs"/>`
    : "";
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${NS_PKG_RELS}"><Relationship Id="rId1" Type="${REL_TYPE_OFFICE_DOC}" Target="word/document.xml"/>${customRels}${originRel}</Relationships>`;
}

export function buildDocRelsXml(rels: readonly DocxRelationshipEntry[]): string {
  const items = rels
    .map((rel) => {
      const modeAttr = rel.isExternal ? ` TargetMode="External"` : "";
      return `<Relationship Id="${escapeXml(rel.id)}" Type="${escapeXml(rel.type)}" Target="${escapeXml(rel.target)}"${modeAttr}/>`;
    })
    .join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${NS_PKG_RELS}">${items}</Relationships>`;
}

export function parseRelsXml(xmlText: string | undefined): Map<string, DocxRelationshipEntry> {
  const map = new Map<string, DocxRelationshipEntry>();
  if (!xmlText) return map;
  const root = parseXmlDocument(xmlText);
  for (const relEl of findChildrenByLocal(root, "Relationship")) {
    const id = getAttrByLocal(relEl, "Id") ?? "";
    const type = getAttrByLocal(relEl, "Type") ?? "";
    const target = getAttrByLocal(relEl, "Target") ?? "";
    const isExternal = (getAttrByLocal(relEl, "TargetMode") ?? "").toLowerCase() === "external";
    if (id && target) map.set(id, { id, type, target, isExternal });
  }
  return map;
}
