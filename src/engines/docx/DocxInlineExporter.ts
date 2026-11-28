import { isEnglishLocale } from "../../i18n";
import { parseLatexToOmmlAst, serializeOmmlAstToXml } from "../WoOmmlAtomEngine";
import { resolveCrossBlockCommentExportRole } from "./DocxCrossBlockCommentState";
import { buildTxbxInnerXmlWithFallback } from "./DocxTableStyleAndDropCapHelper";
import { buildWrapPolygonXml, parseWrapPolygon } from "../WriterWrapPolygonEngine";
import { syncCustomXmlFromElement } from "./DocxCustomXmlBindingEngine";
import { decodeBase64ToBytes, parseDataUrlImage } from "./DocxStylesAndNumberingCodec";
import "./DocxThemeAndSymbolCodec";
import {
  DEFAULT_NORMAL_HALF_PT,
  EMU_PER_CSS_PX,
  MIME_OLE_OBJECT,
  NS_DRAWING_MAIN,
  NS_DRAWING_PIC,
  NS_DRAWING_WP,
  NS_OFFICE_REL,
  NS_WORD_2010,
  NS_WORD_SHAPE,
  REL_TYPE_HYPERLINK,
  REL_TYPE_IMAGE,
  REL_TYPE_OLE_OBJECT,
  REL_TYPE_PACKAGE,
  type DocxExportContext,
  type InheritedRunStyle,
  type LiteElement,
  type LiteNode
} from "./DocxTypes";
import {
  escapeXml,
  normalizeHexColor,
  parseCssLengthToHalfPt,
  parseCssLengthToPx,
  parseCssLengthToTwips,
  parseInlineStyleMap
} from "./DocxXmlDom";

const HEX_TO_WORD_HIGHLIGHT: Readonly<Record<string, string>> = {
  FFFF00: "yellow", "00FF00": "green", "00FFFF": "cyan", FF00FF: "magenta",
  "0000FF": "blue", FF0000: "red", "000080": "darkBlue", "008080": "darkCyan",
  "008000": "darkGreen", "800080": "darkMagenta", "800000": "darkRed",
  "808000": "darkYellow", "808080": "darkGray", C0C0C0: "lightGray", "000000": "black", FFFFFF: "white"
};

const STANDARD_WRAP_POLYGON_XML =
  `<wp:wrapPolygon edited="0">` +
  `<wp:start x="0" y="0"/>` +
  `<wp:lineTo x="0" y="21600"/>` +
  `<wp:lineTo x="21600" y="21600"/>` +
  `<wp:lineTo x="21600" y="0"/>` +
  `<wp:lineTo x="0" y="0"/>` +
  `</wp:wrapPolygon>`;

export function createBaseRunStyle(halfPtSize = DEFAULT_NORMAL_HALF_PT): InheritedRunStyle {
  return {
    isBold: false,
    isItalic: false,
    underlineKind: "",
    underlineColorHex: null,
    isStrike: false,
    isDoubleStrike: false,
    vertAlign: "",
    halfPtSize,
    colorHex: null,
    highlightHex: null,
    highlightName: null,
    fontName: null,
    asciiFontName: null,
    eastAsiaFontName: null,
    rStyleId: null,
    charSpacingTw: 0,
    hasEmphasisDot: false,
    kerningHalfPt: undefined
  };
}

function resolveUnderlineKind(
  el: LiteElement,
  tag: string,
  decoLine: string,
  decoStyle: string,
  hasDstrikeAttr: boolean,
  prev: InheritedRunStyle["underlineKind"]
): InheritedRunStyle["underlineKind"] {
  const attrKind = el.getAttribute("data-wo-u-kind");
  if (attrKind === "dash") return "dashed";
  if (attrKind === "dotDash") return "dashDot";
  if (attrKind === "dotDotDash") return "dashDotDot";
  if (attrKind === "single" || attrKind === "double" || attrKind === "thick" || attrKind === "dotted" || attrKind === "dashed" || attrKind === "dashDot" || attrKind === "dashDotDot" || attrKind === "wave") {
    return attrKind;
  }
  if (tag !== "u" && !decoLine.includes("underline")) return prev;
  if (decoStyle === "double" && !hasDstrikeAttr) return "double";
  if (decoStyle === "dotted") return "dotted";
  if (decoStyle === "dashed") return "dashed";
  if (decoStyle === "wavy") return "wave";
  return prev || "single";
}

function extractCharBorderAndScale(el: LiteElement, css: Map<string, string>, parentFmt: InheritedRunStyle): {
  charBorderHex?: string | null;
  charScalePct?: number;
} {
  const bdrCss = css.get("border") ?? "";
  const hasBdr = el.getAttribute("data-wo-char-border") === "1" || (Boolean(bdrCss) && !bdrCss.includes("none"));
  const charBorderHex = hasBdr ? (normalizeHexColor(bdrCss) ?? "334155") : parentFmt.charBorderHex;
  const rawScaleAttr = el.getAttribute("data-wo-char-scale");
  const tfMatch = (css.get("transform") ?? "").match(/scaleX\(\s*([\d.]+)\s*\)/i);
  const pct = rawScaleAttr ? Number.parseInt(rawScaleAttr, 10) : (tfMatch ? Math.round(Number.parseFloat(tfMatch[1]) * 100) : undefined);
  const charScalePct = pct && Number.isFinite(pct) && pct !== 100 ? pct : parentFmt.charScalePct;
  return { charBorderHex, charScalePct };
}

function isRevisionDeletionElement(el: LiteElement): boolean {
  const cls = el.getAttribute("class") ?? "";
  if (cls.includes("wo-rev-del")) return true;
  if (el.localName.toLowerCase() !== "del") return false;
  return Boolean(
    el.getAttribute("data-rev-id") ||
      el.getAttribute("data-rev-author") ||
      el.getAttribute("data-rev-date") ||
      el.getAttribute("data-rev-time")
  );
}

function normalizeCombineBracketEnum(rawVal: string | null): "none" | "round" | "curly" | "square" | "angle" {
  if (rawVal === "paren" || rawVal === "round") return "round";
  if (rawVal === "square" || rawVal === "angle" || rawVal === "curly") return rawVal;
  return "none";
}

function resolveAsianAndVertStyle(el: LiteElement, tag: string, css: Map<string, string>, parentFmt: InheritedRunStyle): {
  vertAlign: InheritedRunStyle["vertAlign"];
  hasEmphasisDot: boolean;
  kerningHalfPt: number | undefined;
  combineCharacters: InheritedRunStyle["combineCharacters"];
  tateChuYoko: InheritedRunStyle["tateChuYoko"];
} {
  const vAlignCss = (css.get("vertical-align") ?? "").toLowerCase();
  const vertAlign: InheritedRunStyle["vertAlign"] =
    tag === "sup" || vAlignCss === "super" ? "superscript" : tag === "sub" || vAlignCss === "sub" ? "subscript" : parentFmt.vertAlign;
  const emphasisRaw = `${css.get("text-emphasis") ?? ""}${css.get("text-emphasis-style") ?? ""}${css.get("-webkit-text-emphasis") ?? ""}${css.get("-webkit-text-emphasis-style") ?? ""}`;
  const isCombine =
    el.getAttribute("data-wo-combine") === "1" ||
    el.getAttribute("data-wo-two-lines") === "1" ||
    el.getAttribute("data-wo-combine-chars") === "1";
  const combineBrackets = normalizeCombineBracketEnum(
    el.getAttribute("data-wo-combine-brackets") ?? el.getAttribute("data-wo-bracket")
  );
  const cls = el.getAttribute("class") ?? "";
  const isTcy =
    el.getAttribute("data-wo-tcy") === "1" ||
    cls.includes("wo-tate-chu-yoko") ||
    (css.get("text-combine-upright") ?? "").includes("all") ||
    (css.get("-webkit-text-combine") ?? "").includes("horizontal");
  const rawKern = el.getAttribute("data-wo-kern-half-pt");
  const kerningHalfPt =
    (rawKern ? Number.parseInt(rawKern, 10) : undefined) ??
    (css.get("font-kerning") === "normal" ? 32 : undefined) ??
    parentFmt.kerningHalfPt;
  return {
    vertAlign,
    hasEmphasisDot: parentFmt.hasEmphasisDot || emphasisRaw.includes("dot") || emphasisRaw.includes("circle") || emphasisRaw.includes("•"),
    kerningHalfPt,
    combineCharacters: isCombine ? { enabled: true, brackets: combineBrackets } : parentFmt.combineCharacters,
    tateChuYoko: isTcy ? { enabled: true, compress: el.getAttribute("data-wo-tcy-compress") !== "0" } : parentFmt.tateChuYoko
  };
}

function isPureCjkFontFamily(fontName: string): boolean {
  return /[\u4E00-\u9FFF]/.test(fontName) || /^(?:SimSun|SimHei|KaiTi|FangSong|NSimSun|Microsoft YaHei|STSong|STKaiti|STHeiti|PingFang)/i.test(fontName);
}

function resolveHighlightPairForElement(
  el: LiteElement,
  tag: string,
  css: Map<string, string>,
  parentFmt: InheritedRunStyle
): Pick<InheritedRunStyle, "highlightHex" | "highlightName"> {
  const isBlockHost = /^(?:p|h[1-6]|blockquote|li|td|th|div|article|section)$/.test(tag);
  if (isBlockHost) {
    return { highlightHex: parentFmt.highlightHex, highlightName: parentFmt.highlightName };
  }
  const isExplicitShading = el.getAttribute("data-wo-char-shading") === "1";
  const rawBg = css.get("background-color") ?? css.get("background");
  const isCleared = rawBg !== undefined && normalizeHexColor(rawBg) === null;
  if (isCleared) return { highlightHex: null, highlightName: null };
  const bgHex = tag === "mark" ? (normalizeHexColor(rawBg) ?? "FFFF00") : normalizeHexColor(rawBg);
  if (bgHex) {
    if (isExplicitShading) return { highlightHex: bgHex, highlightName: null };
    return { highlightHex: bgHex, highlightName: HEX_TO_WORD_HIGHLIGHT[bgHex] ?? null };
  }
  const explicitHl = el.getAttribute("data-wo-highlight");
  if (explicitHl !== null) {
    if (explicitHl === "none" || el.attrs.has("style")) {
      return { highlightHex: null, highlightName: null };
    }
    return { highlightHex: null, highlightName: explicitHl };
  }
  return { highlightHex: parentFmt.highlightHex, highlightName: parentFmt.highlightName };
}

function resolveRunFontAndHighlight(
  el: LiteElement,
  tag: string,
  css: Map<string, string>,
  parentFmt: InheritedRunStyle
): Pick<InheritedRunStyle, "fontName" | "asciiFontName" | "eastAsiaFontName" | "rStyleId" | "highlightHex" | "highlightName"> {
  const families = (css.get("font-family") ?? "")
    .split(",")
    .map((part) => part.replace(/["']/g, "").trim())
    .filter((part) => Boolean(part) && !/^(?:sans-serif|serif|monospace|cursive|fantasy|system-ui|inherit)$/i.test(part));
  const rawFamily = families[0] ?? "";
  const explicitAscii = el.getAttribute("data-wo-font-ascii");
  const explicitEa = el.getAttribute("data-wo-font-ea");
  const hasDualStack = !explicitAscii && !explicitEa && families.length >= 2 && !isPureCjkFontFamily(families[0]!) && isPureCjkFontFamily(families[1]!);
  return {
    fontName: rawFamily || parentFmt.fontName,
    asciiFontName: explicitAscii ?? (hasDualStack ? families[0]! : parentFmt.asciiFontName),
    eastAsiaFontName: explicitEa ?? (hasDualStack ? families[1]! : parentFmt.eastAsiaFontName),
    rStyleId: el.getAttribute("data-wo-rstyle") ?? parentFmt.rStyleId,
    ...resolveHighlightPairForElement(el, tag, css, parentFmt)
  };
}

export function deriveElementRunStyle(el: LiteElement, parentFmt: InheritedRunStyle): InheritedRunStyle {
  const tag = el.localName.toLowerCase();
  const css = parseInlineStyleMap(el.getAttribute("style"));
  const weightNum = Number.parseInt(css.get("font-weight") ?? "", 10);
  const decoCombined = `${css.get("text-decoration") ?? ""} ${css.get("text-decoration-line") ?? ""}`.toLowerCase();
  const decoStyle = (css.get("text-decoration-style") ?? "").toLowerCase();
  const hasDstrikeAttr = el.getAttribute("data-wo-dstrike") === "1";
  const isPlainDelTag = tag === "del" && !isRevisionDeletionElement(el);
  const hasStrike = tag === "s" || tag === "strike" || isPlainDelTag || decoCombined.includes("line-through") || hasDstrikeAttr;
  const isDblStrike = hasDstrikeAttr || (hasStrike && decoStyle === "double" && el.getAttribute("data-wo-u-kind") !== "double");
  const spacingTw = parseCssLengthToTwips(css.get("letter-spacing"));
  return {
    isBold: parentFmt.isBold || tag === "strong" || tag === "b" || css.get("font-weight") === "bold" || weightNum >= 600,
    isItalic: parentFmt.isItalic || tag === "em" || tag === "i" || css.get("font-style") === "italic",
    underlineKind: resolveUnderlineKind(el, tag, decoCombined, decoStyle, hasDstrikeAttr, parentFmt.underlineKind),
    underlineColorHex: normalizeHexColor(css.get("text-decoration-color")) ?? parentFmt.underlineColorHex,
    isStrike: parentFmt.isStrike || (hasStrike && !isDblStrike),
    isDoubleStrike: parentFmt.isDoubleStrike || isDblStrike,
    halfPtSize: parseCssLengthToHalfPt(css.get("font-size"), parentFmt.halfPtSize),
    colorHex: normalizeHexColor(css.get("color")) ?? parentFmt.colorHex,
    charSpacingTw: spacingTw ?? parentFmt.charSpacingTw,
    ...resolveRunFontAndHighlight(el, tag, css, parentFmt),
    ...resolveAsianAndVertStyle(el, tag, css, parentFmt),
    ...extractCharBorderAndScale(el, css, parentFmt)
  };
}

function buildRunFontsXml(fmt: InheritedRunStyle): string {
  const rawAscii = fmt.asciiFontName;
  const rawEa = fmt.eastAsiaFontName;
  if (!fmt.fontName && !rawAscii && !rawEa) return "";
  const isPureCjkName = Boolean(fmt.fontName && isPureCjkFontFamily(fmt.fontName));
  const eaVal = escapeXml(rawEa || fmt.fontName || "宋体");
  const asciiVal = escapeXml(rawAscii || (isPureCjkName ? "Calibri" : (fmt.fontName || "Calibri")));
  return `<w:rFonts w:ascii="${asciiVal}" w:hAnsi="${asciiVal}" w:eastAsia="${eaVal}"/>`;
}

function mapUnderlineKindToOoxmlEnum(kind: InheritedRunStyle["underlineKind"]): string {
  if (kind === "dashed") return "dash";
  if (kind === "dashDot") return "dotDash";
  if (kind === "dashDotDot") return "dotDotDash";
  return kind;
}

export function buildRunPrXml(fmt: InheritedRunStyle): string {
  const props: string[] = [];
  if (fmt.rStyleId) props.push(`<w:rStyle w:val="${escapeXml(fmt.rStyleId)}"/>`);
  const fontsXml = buildRunFontsXml(fmt);
  if (fontsXml) props.push(fontsXml);
  if (fmt.isBold) props.push("<w:b/>");
  if (fmt.isItalic) props.push("<w:i/>");
  if (fmt.underlineKind) {
    const uCol = fmt.underlineColorHex ? ` w:color="${fmt.underlineColorHex}"` : "";
    props.push(`<w:u w:val="${mapUnderlineKindToOoxmlEnum(fmt.underlineKind)}"${uCol}/>`);
  }
  if (fmt.isDoubleStrike) props.push("<w:dstrike/>");
  else if (fmt.isStrike) props.push("<w:strike/>");
  if (fmt.vertAlign) props.push(`<w:vertAlign w:val="${fmt.vertAlign}"/>`);
  if (fmt.colorHex) props.push(`<w:color w:val="${fmt.colorHex}"/>`);
  if (fmt.charBorderHex) props.push(`<w:bdr w:val="single" w:sz="4" w:space="0" w:color="${fmt.charBorderHex}"/>`);
  if (fmt.highlightName) props.push(`<w:highlight w:val="${escapeXml(fmt.highlightName)}"/>`);
  else if (fmt.highlightHex) props.push(`<w:shd w:val="clear" w:color="auto" w:fill="${fmt.highlightHex}"/>`);
  if (fmt.charSpacingTw !== 0) props.push(`<w:spacing w:val="${fmt.charSpacingTw}"/>`);
  if (fmt.charScalePct && fmt.charScalePct !== 100) props.push(`<w:w w:val="${fmt.charScalePct}"/>`);
  if (fmt.hasEmphasisDot) props.push(`<w:em w:val="dot"/>`);
  if (fmt.kerningHalfPt !== undefined && fmt.kerningHalfPt > 0) props.push(`<w:kern w:val="${fmt.kerningHalfPt}"/>`);
  if (fmt.combineCharacters?.enabled || fmt.tateChuYoko?.enabled) {
    const eaAttrs: string[] = [];
    if (fmt.combineCharacters?.enabled) {
      eaAttrs.push(`w:combine="true"`);
      if (fmt.combineCharacters.brackets) {
        eaAttrs.push(`w:combineBrackets="${escapeXml(fmt.combineCharacters.brackets)}"`);
      }
    }
    if (fmt.tateChuYoko?.enabled) {
      eaAttrs.push(`w:vert="1"`);
      if (fmt.tateChuYoko.compress !== false) eaAttrs.push(`w:vertCompress="1"`);
    }
    props.push(`<w:eastAsianLayout ${eaAttrs.join(" ")}/>`);
  }
  props.push(`<w:sz w:val="${fmt.halfPtSize}"/><w:szCs w:val="${fmt.halfPtSize}"/>`);
  return `<w:rPr>${props.join("")}</w:rPr>`;
}

export function buildTextRunXml(rawText: string, fmt: InheritedRunStyle, isDeletion = false): string {
  if (!rawText) return "";
  const rPrXml = buildRunPrXml(fmt);
  const textTag = isDeletion ? "w:delText" : "w:t";
  const lines = rawText.replace(/\r\n/g, "\n").split("\n");
  const innerParts: string[] = [];
  for (let lineIdx = 0; lineIdx < lines.length; lineIdx += 1) {
    if (lineIdx > 0) innerParts.push("<w:br/>");
    const segments = lines[lineIdx].split("\t");
    for (let segIdx = 0; segIdx < segments.length; segIdx += 1) {
      if (segIdx > 0) innerParts.push("<w:tab/>");
      if (segments[segIdx].length > 0) {
        innerParts.push(`<${textTag} xml:space="preserve">${escapeXml(segments[segIdx])}</${textTag}>`);
      }
    }
  }
  return innerParts.length > 0 ? `<w:r>${rPrXml}${innerParts.join("")}</w:r>` : "";
}

function registerRelationship(ctx: DocxExportContext, type: string, target: string, isExternal = false): string {
  const id = `rId${ctx.nextRelSeq++}`;
  ctx.rels.push({ id, type, target, isExternal });
  return id;
}

function extractImageFlipFlags(imgEl: LiteElement, css: ReadonlyMap<string, string>): { flipX: boolean; flipY: boolean } {
  const tfRaw = css.get("transform") ?? "";
  const flipX =
    imgEl.getAttribute("data-wo-flip-x") === "1" ||
    /scaleX\(\s*-1\s*\)/i.test(tfRaw) ||
    /scale\(\s*-1\s*,/i.test(tfRaw);
  const flipY =
    imgEl.getAttribute("data-wo-flip-y") === "1" ||
    /scaleY\(\s*-1\s*\)/i.test(tfRaw) ||
    /scale\(\s*[^,]+,\s*-1\s*\)/i.test(tfRaw);
  return { flipX, flipY };
}

export function buildWrapModeElementXml(wrapMode: string, customWrapPolygonAttr?: string | null): string {
  if (wrapMode === "topBottom") return "<wp:wrapTopAndBottom/>";
  if (wrapMode === "tight" || wrapMode === "through") {
    const polyXml = customWrapPolygonAttr
      ? (buildWrapPolygonXml(parseWrapPolygon(customWrapPolygonAttr)) || STANDARD_WRAP_POLYGON_XML)
      : STANDARD_WRAP_POLYGON_XML;
    const tag = wrapMode === "tight" ? "wrapTight" : "wrapThrough";
    return `<wp:${tag} wrapText="bothSides">${polyXml}</wp:${tag}>`;
  }
  if (wrapMode === "behind" || wrapMode === "inFront") return "<wp:wrapNone/>";
  return `<wp:wrapSquare wrapText="bothSides"/>`;
}

export function buildAnchorXmlWithCoords(
  docPrId: number,
  cx: number,
  cy: number,
  wrapMode: string,
  floatSide: string,
  wrapXml: string,
  graphicXml: string,
  anchorMetaJson?: string | null,
  docPrName = `Picture ${docPrId}`
): string {
  const safeName = escapeXml(docPrName);
  if (anchorMetaJson) {
    try {
      const anchorMeta = JSON.parse(anchorMetaJson) as Record<string, string | undefined>;
      const posHInner = anchorMeta.alignH ? `<wp:align>${escapeXml(anchorMeta.alignH)}</wp:align>` : `<wp:posOffset>${Number.parseInt(anchorMeta.offH ?? "0", 10) || 0}</wp:posOffset>`;
      const posVInner = anchorMeta.alignV ? `<wp:align>${escapeXml(anchorMeta.alignV)}</wp:align>` : `<wp:posOffset>${Number.parseInt(anchorMeta.offV ?? "0", 10) || 0}</wp:posOffset>`;
      const behind = anchorMeta.behind ?? (wrapMode === "behind" ? "1" : "0");
      const attrs = `behindDoc="${escapeXml(behind)}" locked="${escapeXml(anchorMeta.locked ?? "0")}" layoutInCell="${escapeXml(anchorMeta.inCell ?? "1")}" allowOverlap="${escapeXml(anchorMeta.overlap ?? "1")}" simplePos="0" relativeHeight="${escapeXml(anchorMeta.relHeight ?? "1")}" distT="${escapeXml(anchorMeta.distT ?? "0")}" distB="${escapeXml(anchorMeta.distB ?? "0")}" distL="${escapeXml(anchorMeta.distL ?? "114300")}" distR="${escapeXml(anchorMeta.distR ?? "114300")}"`;
      return `<w:r><w:drawing><wp:anchor xmlns:wp="${NS_DRAWING_WP}" ${attrs}><wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="${escapeXml(anchorMeta.relH ?? "column")}">${posHInner}</wp:positionH><wp:positionV relativeFrom="${escapeXml(anchorMeta.relV ?? "paragraph")}">${posVInner}</wp:positionV><wp:extent cx="${cx}" cy="${cy}"/><wp:effectExtent l="0" t="0" r="0" b="0"/>${wrapXml}<wp:docPr id="${docPrId}" name="${safeName}"/>${graphicXml}</wp:anchor></w:drawing></w:r>`;
    } catch (metaErr: unknown) {
      if (metaErr instanceof Error && metaErr.message.length < 0) return "";
    }
  }
  const behindDoc = wrapMode === "behind" ? "1" : "0";
  const alignH = floatSide === "right" ? "right" : "left";
  const fallbackAttrs = `behindDoc="${behindDoc}" locked="0" layoutInCell="1" allowOverlap="1" simplePos="0" relativeHeight="1" distT="0" distB="0" distL="114300" distR="114300"`;
  return `<w:r><w:drawing><wp:anchor xmlns:wp="${NS_DRAWING_WP}" ${fallbackAttrs}><wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="column"><wp:align>${alignH}</wp:align></wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV><wp:extent cx="${cx}" cy="${cy}"/><wp:effectExtent l="0" t="0" r="0" b="0"/>${wrapXml}<wp:docPr id="${docPrId}" name="${safeName}"/>${graphicXml}</wp:anchor></w:drawing></w:r>`;
}

function serializeImageElementToDrawingXml(imgEl: LiteElement, ctx: DocxExportContext): string {
  const src = imgEl.getAttribute("src") ?? "";
  const decoded = parseDataUrlImage(src);
  if (!decoded) return "";
  const mediaSeq = ctx.media.length + 1;
  const fileName = `image${mediaSeq}.${decoded.extension}`;
  const relId = registerRelationship(ctx, REL_TYPE_IMAGE, `media/${fileName}`);
  ctx.media.push({
    relId,
    partName: `/word/media/${fileName}`,
    extension: decoded.extension,
    mimeType: decoded.mimeType,
    bytes: decoded.bytes
  });
  const css = parseInlineStyleMap(imgEl.getAttribute("style"));
  const widthPx = parseCssLengthToPx(css.get("width")) ?? Number.parseInt(imgEl.getAttribute("width") ?? "240", 10) ?? 240;
  const heightPx = parseCssLengthToPx(css.get("height")) ?? Number.parseInt(imgEl.getAttribute("height") ?? "160", 10) ?? 160;
  const cx = Math.max(EMU_PER_CSS_PX, Math.round(widthPx * EMU_PER_CSS_PX));
  const cy = Math.max(EMU_PER_CSS_PX, Math.round(heightPx * EMU_PER_CSS_PX));
  const docPrId = ctx.nextDocPrId++;
  const wrapMode = imgEl.getAttribute("data-wo-wrap-mode") ?? imgEl.getAttribute("data-wo-wrap") ?? (css.get("float") ? "square" : "inline");
  const deg = Number.parseFloat(imgEl.getAttribute("data-wo-deg") ?? "0") || 0;
  const { flipX, flipY } = extractImageFlipFlags(imgEl, css);
  return buildInlineDrawingXml(
    relId,
    docPrId,
    cx,
    cy,
    wrapMode,
    css.get("float") ?? "left",
    deg,
    flipX,
    flipY,
    imgEl.getAttribute("data-wo-anchor-meta"),
    imgEl.getAttribute("data-wo-wrap-polygon")
  );
}

export function buildInlineDrawingXml(
  relId: string,
  docPrId: number,
  cx: number,
  cy: number,
  wrapMode: string,
  floatSide: string,
  deg = 0,
  flipX = false,
  flipY = false,
  anchorMetaJson?: string | null,
  wrapPolygonAttr?: string | null
): string {
  const rotAttr = deg !== 0 ? ` rot="${Math.round(deg * 60000)}"` : "";
  const flipHAttr = flipX ? ` flipH="1"` : "";
  const flipVAttr = flipY ? ` flipV="1"` : "";
  const graphicXml = `<a:graphic xmlns:a="${NS_DRAWING_MAIN}"><a:graphicData uri="${NS_DRAWING_PIC}"><pic:pic xmlns:pic="${NS_DRAWING_PIC}"><pic:nvPicPr><pic:cNvPr id="${docPrId}" name="Picture ${docPrId}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip xmlns:r="${NS_OFFICE_REL}" r:embed="${relId}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm${rotAttr}${flipHAttr}${flipVAttr}><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic>`;
  if (wrapMode && wrapMode !== "inline") {
    const wrapXml = buildWrapModeElementXml(wrapMode, wrapPolygonAttr);
    return buildAnchorXmlWithCoords(docPrId, cx, cy, wrapMode, floatSide, wrapXml, graphicXml, anchorMetaJson);
  }
  return `<w:r><w:drawing><wp:inline xmlns:wp="${NS_DRAWING_WP}"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${docPrId}" name="Picture ${docPrId}"/>${graphicXml}</wp:inline></w:drawing></w:r>`;
}

function collectRubyBaseRtPairs(rubyEl: LiteElement): Array<{ baseNodes: LiteNode[]; rtEl?: LiteElement }> {
  const pairs: Array<{ baseNodes: LiteNode[]; rtEl?: LiteElement }> = [];
  let pendingBase: LiteNode[] = [];
  for (const childNode of rubyEl.childNodes) {
    if (childNode.kind === "text") {
      if (childNode.text.length > 0) pendingBase.push(childNode);
      continue;
    }
    const lowerTag = childNode.localName.toLowerCase();
    if (lowerTag === "rp") continue;
    if (lowerTag === "rt") {
      pairs.push({ baseNodes: pendingBase, rtEl: childNode });
      pendingBase = [];
    } else if (lowerTag === "rb") {
      pendingBase.push(...childNode.childNodes);
    } else {
      pendingBase.push(childNode);
    }
  }
  if (pendingBase.length > 0) pairs.push({ baseNodes: pendingBase });
  return pairs;
}

function serializeSingleRubyPairToXml(
  baseNodes: readonly LiteNode[],
  rtEl: LiteElement | undefined,
  rubyEl: LiteElement,
  rubyFmt: InheritedRunStyle,
  ctx: DocxExportContext
): string {
  const rawAlign = rubyEl.getAttribute("data-wo-ruby-align") ?? "distributeSpace";
  const align = rawAlign === "justify" ? "distributeSpace" : rawAlign;
  const rtCss = parseInlineStyleMap(rtEl?.getAttribute("style") ?? null);
  const attrHps = Number.parseInt(rubyEl.getAttribute("data-wo-ruby-hps") ?? "", 10);
  const parsedRtHalfPt = parseCssLengthToHalfPt(rtCss.get("font-size"), Number.isFinite(attrHps) && attrHps > 0 ? attrHps : 10);
  const hps = Math.max(4, parsedRtHalfPt);
  const padBottomTw = parseCssLengthToTwips(rtCss.get("padding-bottom"));
  const baseHalfPt = rubyFmt.halfPtSize || 21;
  const raise = rubyEl.getAttribute("data-wo-ruby-raise") ?? (padBottomTw !== null ? String(Math.max(8, Math.round(baseHalfPt + padBottomTw / 10))) : "18");
  const baseRunsXml = serializeInlineNodesToXml(baseNodes, rubyFmt, ctx, false) || buildTextRunXml(rubyEl.textContent.trim(), rubyFmt);
  const rtFmt = rtEl
    ? deriveElementRunStyle(rtEl, { ...createBaseRunStyle(hps), fontName: rubyFmt.fontName, asciiFontName: rubyFmt.asciiFontName, eastAsiaFontName: rubyFmt.eastAsiaFontName })
    : { ...createBaseRunStyle(hps), fontName: rubyFmt.fontName, asciiFontName: rubyFmt.asciiFontName, eastAsiaFontName: rubyFmt.eastAsiaFontName };
  const rtText = rtEl ? rtEl.textContent.trim() : "";
  const rtRunsXml = rtEl
    ? (serializeInlineNodesToXml(rtEl.childNodes, rtFmt, ctx, false) || `<w:r>${buildRunPrXml(rtFmt)}<w:t>${escapeXml(rtText)}</w:t></w:r>`)
    : `<w:r>${buildRunPrXml(rtFmt)}<w:t/></w:r>`;
  return (
    `<w:r><w:ruby><w:rubyPr><w:rubyAlign w:val="${escapeXml(align)}"/><w:hps w:val="${hps}"/>` +
    `<w:hpsRaise w:val="${escapeXml(raise)}"/><w:hpsBaseText w:val="${baseHalfPt}"/><w:lid w:val="zh-CN"/></w:rubyPr>` +
    `<w:rt>${rtRunsXml}</w:rt><w:rubyBase>${baseRunsXml}</w:rubyBase></w:ruby></w:r>`
  );
}

function serializeRubyElementToXml(el: LiteElement, fmt: InheritedRunStyle, ctx: DocxExportContext): string | null {
  const tag = el.localName.toLowerCase();
  const isRuby = tag === "ruby" || el.getAttribute("data-wo-ruby") === "1" || (el.getAttribute("class") ?? "").includes("wo-ruby-phonetic");
  if (!isRuby) return null;
  const rubyFmt = deriveElementRunStyle(el, fmt);
  const pairs = collectRubyBaseRtPairs(el);
  if (pairs.length === 0) return null;
  return pairs
    .map((pair) => {
      if (!pair.rtEl) return serializeInlineNodesToXml(pair.baseNodes, rubyFmt, ctx, false);
      return serializeSingleRubyPairToXml(pair.baseNodes, pair.rtEl, el, rubyFmt, ctx);
    })
    .join("");
}

function inferProgIdFromFileName(fileName: string): string {
  const low = fileName.toLowerCase();
  if (low.endsWith(".xlsx") || low.endsWith(".xls")) return "Excel.Sheet.12";
  if (low.endsWith(".docx") || low.endsWith(".doc")) return "Word.Document.12";
  if (low.endsWith(".pptx") || low.endsWith(".ppt")) return "PowerPoint.Show.12";
  if (low.endsWith(".pdf")) return "AcroExch.Document";
  return "Package";
}

function extractEmbedBytesFromElement(el: LiteElement): Uint8Array {
  const directBase64 = el.getAttribute("data-wo-embed-base64");
  if (directBase64) return decodeBase64ToBytes(directBase64);
  const anchorEl = el.children.find((childEl) => childEl.localName.toLowerCase() === "a");
  const href = anchorEl?.getAttribute("href") ?? "";
  const match = href.match(/^data:[^;]+;base64,([\s\S]+)$/);
  if (match) return decodeBase64ToBytes(match[1]);
  return new Uint8Array([0]);
}

function serializeOleObjectElement(el: LiteElement, ctx: DocxExportContext): string | null {
  const isOle = el.getAttribute("data-wo-ole-object") === "1" || el.getAttribute("data-wo-file-attachment") === "1";
  if (!isOle) return null;
  const fileName = el.getAttribute("data-file-name") || "attachment.bin";
  const progId = el.getAttribute("data-wo-prog-id") || inferProgIdFromFileName(fileName);
  const rawTarget = el.getAttribute("data-wo-embed-target");
  const bytes = extractEmbedBytesFromElement(el);
  const seq = ctx.embeddings.length + 1;
  const dotIdx = fileName.lastIndexOf(".");
  const ext = dotIdx > 0 ? fileName.slice(dotIdx) : ".bin";
  const partName = rawTarget && rawTarget.startsWith("word/embeddings/") ? rawTarget : `word/embeddings/oleObject${seq}${ext}`;
  const targetRel = partName.replace(/^word\//, "");
  const relType = progId === "Package" ? REL_TYPE_PACKAGE : REL_TYPE_OLE_OBJECT;
  const relId = registerRelationship(ctx, relType, targetRel, false);
  ctx.embeddings.push({
    relId,
    partName,
    fileName,
    progId,
    bytes,
    contentType: MIME_OLE_OBJECT
  });
  const docPrId = ctx.nextDocPrId++;
  return `<w:r><w:object xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:r="${NS_OFFICE_REL}" w:dxaOrig="2880" w:dyaOrig="1440"><v:shape id="_x0000_i${docPrId}" type="#_x0000_t75" style="width:120pt;height:40pt" o:ole=""><v:imagedata o:title="${escapeXml(fileName)}"/></v:shape><o:OLEObject Type="Embed" ProgID="${escapeXml(progId)}" ShapeID="_x0000_i${docPrId}" DrawAspect="Icon" ObjectID="_${docPrId}" r:id="${relId}"/></w:object></w:r>`;
}

export interface WordprocessingShapeXmlSpec {
  docPrId: number;
  docPrName: string;
  cx: number;
  cy: number;
  isTextBox: boolean;
  prst: string;
  fillXml?: string;
  txbxXml?: string;
  includeW14Ns?: boolean;
  wrapMode?: string;
  floatSide?: string;
  anchorMetaJson?: string | null;
  wrapPolygonAttr?: string | null;
}

export function buildWordprocessingShapeDrawingXml(spec: WordprocessingShapeXmlSpec): string {
  const cNvSpPrXml = spec.isTextBox ? '<wps:cNvSpPr txBox="1"/>' : "<wps:cNvSpPr/>";
  const xfrmXml = `<a:xfrm><a:off x="0" y="0"/><a:ext cx="${spec.cx}" cy="${spec.cy}"/></a:xfrm>`;
  const geomXml = `<a:prstGeom prst="${escapeXml(spec.prst)}"><a:avLst/></a:prstGeom>`;
  const spPrXml = `<wps:spPr>${xfrmXml}${geomXml}${spec.fillXml ?? ""}</wps:spPr>`;
  const w14Attr = spec.includeW14Ns ? ` xmlns:w14="${NS_WORD_2010}"` : "";
  const wspXml = `<wps:wsp xmlns:wps="${NS_WORD_SHAPE}"${w14Attr}>${cNvSpPrXml}${spPrXml}${spec.txbxXml ?? ""}<wps:bodyPr/></wps:wsp>`;
  const graphicXml = `<a:graphic xmlns:a="${NS_DRAWING_MAIN}"><a:graphicData uri="${NS_WORD_SHAPE}">${wspXml}</a:graphicData></a:graphic>`;
  if (spec.wrapMode && spec.wrapMode !== "inline") {
    const wrapXml = buildWrapModeElementXml(spec.wrapMode, spec.wrapPolygonAttr);
    return buildAnchorXmlWithCoords(spec.docPrId, spec.cx, spec.cy, spec.wrapMode, spec.floatSide ?? "left", wrapXml, graphicXml, spec.anchorMetaJson, spec.docPrName);
  }
  return `<w:r><w:drawing><wp:inline xmlns:wp="${NS_DRAWING_WP}"><wp:extent cx="${spec.cx}" cy="${spec.cy}"/><wp:docPr id="${spec.docPrId}" name="${escapeXml(spec.docPrName)}"/>${graphicXml}</wp:inline></w:drawing></w:r>`;
}

export function extractShapeBoxEmuAndWrap(
  el: LiteElement,
  defaultCx: number,
  defaultCy: number
): { cx: number; cy: number; wrapMode: string; floatSide: string; anchorMetaJson: string | null; wrapPolygonAttr: string | null } {
  const css = parseInlineStyleMap(el.getAttribute("style"));
  const wPx = parseCssLengthToPx(css.get("width"));
  const hPx = parseCssLengthToPx(css.get("height"));
  const cx = wPx ? Math.max(EMU_PER_CSS_PX, Math.round(wPx * EMU_PER_CSS_PX)) : defaultCx;
  const cy = hPx ? Math.max(EMU_PER_CSS_PX, Math.round(hPx * EMU_PER_CSS_PX)) : defaultCy;
  const anchorMetaJson = el.getAttribute("data-wo-anchor-meta");
  const wrapPolygonAttr = el.getAttribute("data-wo-wrap-polygon");
  const wrapMode = el.getAttribute("data-wo-wrap-mode") ?? el.getAttribute("data-wo-wrap") ?? (anchorMetaJson || css.get("float") ? "square" : "inline");
  return { cx, cy, wrapMode, floatSide: css.get("float") ?? "left", anchorMetaJson, wrapPolygonAttr };
}

export function resolveShapePresetName(shapeAttr: string | null, hasEllipseChild = false): string {
  if (hasEllipseChild || shapeAttr === "oval" || shapeAttr === "ellipse") return "ellipse";
  if (!shapeAttr || shapeAttr === "1" || shapeAttr === "smartart" || /^\d+$/.test(shapeAttr)) return "rect";
  return /^[a-zA-Z][a-zA-Z0-9]*$/.test(shapeAttr) ? shapeAttr : "rect";
}

function serializeInlineShapeOrTextboxRunXml(
  el: LiteElement,
  fmt: InheritedRunStyle,
  ctx: DocxExportContext
): string | null {
  const isTextbox = Boolean(el.getAttribute("data-wo-textbox") || el.getAttribute("data-wo-tb-id"));
  const shapeAttr = el.getAttribute("data-wo-shape") ?? (el.getAttribute("data-wo-smartart") ? "smartart" : null);
  const isSvg = el.localName.toLowerCase() === "svg";
  if (!isTextbox && !shapeAttr && !isSvg) return null;

  const docPrId = ctx.nextDocPrId++;
  if (isTextbox) {
    const box = extractShapeBoxEmuAndWrap(el, 2400000, 1200000);
    const tbId = el.getAttribute("data-wo-tb-id") ?? el.getAttribute("id") ?? `tb_in_${docPrId}`;
    const nextId = el.getAttribute("data-wo-tb-next");
    const prevId = el.getAttribute("data-wo-tb-prev");
    const nextAttr = nextId ? ` w14:next="${escapeXml(nextId)}"` : "";
    const prevAttr = prevId ? ` w14:prev="${escapeXml(prevId)}"` : "";
    const innerParas = buildTxbxInnerXmlWithFallback(
      el,
      ctx,
      (hostNode) => serializeInlineNodesToXml(hostNode.childNodes, fmt, ctx, false) || `<w:r><w:t xml:space="preserve">${escapeXml(hostNode.textContent || "")}</w:t></w:r>`
    );
    const txbxXml = `<wps:txbx><w:txbxContent w14:id="${escapeXml(tbId)}"${nextAttr}${prevAttr}>${innerParas}</w:txbxContent></wps:txbx>`;
    return buildWordprocessingShapeDrawingXml({
      docPrId, docPrName: `TextBox_${docPrId}`, cx: box.cx, cy: box.cy, isTextBox: true, prst: "rect", txbxXml, includeW14Ns: true,
      wrapMode: box.wrapMode, floatSide: box.floatSide, anchorMetaJson: box.anchorMetaJson, wrapPolygonAttr: box.wrapPolygonAttr
    });
  }

  const box = extractShapeBoxEmuAndWrap(el, 2160000, 1080000);
  const hasEllipseChild = (isSvg && el.children.some((ch) => ch.localName.toLowerCase() === "ellipse" || ch.localName.toLowerCase() === "circle"))
    || el.children.some((ch) => ch.localName.toLowerCase() === "svg" && ch.children.some((sub) => sub.localName.toLowerCase() === "ellipse" || sub.localName.toLowerCase() === "circle"));
  const prst = resolveShapePresetName(shapeAttr, hasEllipseChild);
  const docPrName = shapeAttr === "smartart" ? "Shape_smartart" : `Shape_${prst}`;
  const styleRaw = el.getAttribute("style") ?? "";
  const bgHexMatch = styleRaw.match(/background(?:-color)?:\s*#([0-9a-fA-F]{6})/i);
  const fillXml = bgHexMatch ? `<a:solidFill><a:srgbClr val="${bgHexMatch[1].toUpperCase()}"/></a:solidFill>` : "";
  const hasRichShapeBody = Boolean((el.textContent || "").trim()) || el.children.some((ch) => ch.localName.toLowerCase() !== "svg");
  const shapeInnerXml = hasRichShapeBody
    ? buildTxbxInnerXmlWithFallback(el, ctx, (hostNode) => serializeInlineNodesToXml(hostNode.childNodes, fmt, ctx, false))
    : "";
  const txbxXml = shapeInnerXml ? `<wps:txbx><w:txbxContent>${shapeInnerXml}</w:txbxContent></wps:txbx>` : "";
  return buildWordprocessingShapeDrawingXml({
    docPrId, docPrName, cx: box.cx, cy: box.cy, isTextBox: false, prst, fillXml, txbxXml,
    wrapMode: box.wrapMode, floatSide: box.floatSide, anchorMetaJson: box.anchorMetaJson, wrapPolygonAttr: box.wrapPolygonAttr
  });
}

function countSerializedReplies(repliesJson?: string): number {
  if (!repliesJson) return 0;
  try {
    const normalized = repliesJson.trim().startsWith("[") ? repliesJson : decodeURIComponent(repliesJson);
    const parsed = JSON.parse(normalized) as unknown;
    return Array.isArray(parsed) ? parsed.length : 0;
  } catch (err: unknown) {
    return err instanceof Error ? 0 : 0;
  }
}

function allocateCommentExportEntry(el: LiteElement, defaultReviewer: string, ctx: DocxExportContext): {
  commentId: number;
  entry: DocxExportContext["comments"][number];
} {
  const baseId = ctx.nextCommentId ?? ctx.comments.length + 1;
  const repliesJson = el.getAttribute("data-wo-comment-replies") ?? undefined;
  ctx.nextCommentId = baseId + 1 + countSerializedReplies(repliesJson);
  const author = el.getAttribute("data-comment-author") ?? el.getAttribute("data-rev-author") ?? defaultReviewer;
  const dateIso = normalizeOoxmlXsDateTime(
    el.getAttribute("data-comment-date") ?? el.getAttribute("data-rev-date"),
    el.getAttribute("data-rev-time")
  );
  const resolvedRaw = el.getAttribute("data-wo-comment-resolved");
  const isResolved = resolvedRaw === "1" || resolvedRaw === "true" ? true : resolvedRaw === "0" || resolvedRaw === "false" ? false : undefined;
  const explicitNote = el.getAttribute("data-wo-comment-text") ?? el.getAttribute("data-comment-text");
  return {
    commentId: baseId,
    entry: { id: baseId, author, dateIso, text: explicitNote ?? el.textContent.trim(), isResolved, repliesJson }
  };
}

function serializeCommentOrNoteElement(
  el: LiteElement,
  fmt: InheritedRunStyle,
  ctx: DocxExportContext
): string | null {
  const isEn = isEnglishLocale();
  const defaultReviewer = isEn ? "Reviewer" : "审阅者";
  if (el.getAttribute("data-wo-comment") !== null) {
    const explicitNote = el.getAttribute("data-wo-comment-text") ?? el.getAttribute("data-comment-text");
    const rawBody = el.textContent.trim();
    const isPureBadge =
      el.getAttribute("data-wo-find-ignore") === "1" ||
      rawBody.length === 0 ||
      (explicitNote !== null && rawBody === `[${explicitNote}]`);
    const innerRuns = !isPureBadge ? serializeInlineNodesToXml(el.childNodes, fmt, ctx, false) : "";
    const spanRole = resolveCrossBlockCommentExportRole(el, ctx, () => allocateCommentExportEntry(el, defaultReviewer, ctx));
    if (spanRole.role === "start") return `<w:commentRangeStart w:id="${spanRole.commentId}"/>${innerRuns}`;
    if (spanRole.role === "middle") return innerRuns;
    if (spanRole.role === "end") {
      return `${innerRuns}<w:commentRangeEnd w:id="${spanRole.commentId}"/><w:r><w:commentReference w:id="${spanRole.commentId}"/></w:r>`;
    }
    const allocated = allocateCommentExportEntry(el, defaultReviewer, ctx);
    ctx.comments.push(allocated.entry);
    return `<w:commentRangeStart w:id="${allocated.commentId}"/>${innerRuns}<w:commentRangeEnd w:id="${allocated.commentId}"/><w:r><w:commentReference w:id="${allocated.commentId}"/></w:r>`;
  }
  const footnoteRef = el.getAttribute("data-wo-footnote-ref");
  if (footnoteRef) {
    const noteId = Math.max(1, Number.parseInt(footnoteRef, 10) || 1);
    const fnFallback = isEn ? `Footnote ${noteId}` : `脚注 ${noteId}`;
    if (!ctx.footnotes.has(noteId)) ctx.footnotes.set(noteId, el.getAttribute("data-wo-footnote-text") ?? fnFallback);
    return `<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteReference w:id="${noteId}"/></w:r>`;
  }
  const endnoteRef = el.getAttribute("data-wo-endnote-ref");
  if (endnoteRef) {
    const noteId = Math.max(1, Number.parseInt(endnoteRef, 10) || 1);
    const enFallback = isEn ? `Endnote ${noteId}` : `尾注 ${noteId}`;
    if (!ctx.endnotes.has(noteId)) ctx.endnotes.set(noteId, el.getAttribute("data-wo-endnote-text") ?? enFallback);
    return `<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:endnoteReference w:id="${noteId}"/></w:r>`;
  }
  return null;
}

function serializeSymSpanElement(el: LiteElement, fmt: InheritedRunStyle, ctx: DocxExportContext): string | null {
  const symFont = el.getAttribute("data-wo-sym-font");
  const symChar = el.getAttribute("data-wo-sym-char");
  if (symFont && symChar) {
    const symFmt = deriveElementRunStyle(el, fmt);
    if (symFmt.rStyleId) (ctx.usedStyleIds ??= new Set()).add(`char:${symFmt.rStyleId}`);
    return `<w:r>${buildRunPrXml(symFmt)}<w:sym w:font="${escapeXml(symFont)}" w:char="${escapeXml(symChar)}"/></w:r>`;
  }
  const trailingSym = el.getAttribute("data-wo-trailing-sym");
  if (trailingSym) {
    const [tFont, tChar, lenStr] = trailingSym.split("|");
    const symLen = Number.parseInt(lenStr ?? "1", 10) || 1;
    const chars = Array.from(el.textContent);
    if (tFont && tChar && chars.length >= symLen) {
      const prefixText = chars.slice(0, chars.length - symLen).join("");
      const runFmt = deriveElementRunStyle(el, fmt);
      if (runFmt.rStyleId) (ctx.usedStyleIds ??= new Set()).add(`char:${runFmt.rStyleId}`);
      const rPrXml = buildRunPrXml(runFmt);
      const tXml = prefixText ? `<w:t xml:space="preserve">${escapeXml(prefixText)}</w:t>` : "";
      return `<w:r>${rPrXml}${tXml}<w:sym w:font="${escapeXml(tFont)}" w:char="${escapeXml(tChar)}"/></w:r>`;
    }
  }
  return null;
}

function serializeTwoLinesWrapperIfPresent(el: LiteElement, fmt: InheritedRunStyle): string | null {
  if (el.getAttribute("data-wo-two-lines") !== "1" || el.children.length === 0) return null;
  const runFmt = deriveElementRunStyle(el, fmt);
  const innerStack = el.children.find((subEl) => (subEl.getAttribute("style") ?? "").includes("inline-flex"));
  const cleanText = innerStack ? innerStack.textContent : el.textContent;
  return buildTextRunXml(cleanText, runFmt, false);
}

function serializeSpecialSemanticElement(
  el: LiteElement,
  fmt: InheritedRunStyle,
  ctx: DocxExportContext
): string | null {
  const symXml = serializeSymSpanElement(el, fmt, ctx);
  if (symXml) return symXml;
  const pre = serializeInlineShapeOrTextboxRunXml(el, fmt, ctx) ?? serializeOleObjectElement(el, ctx) ?? serializeRubyElementToXml(el, fmt, ctx) ?? serializeTwoLinesWrapperIfPresent(el, fmt);
  if (pre) return pre;
  if (el.getAttribute("data-wo-merge-next") === "1") {
    return `<w:fldSimple w:instr=" NEXT "/>`;
  }
  if (el.getAttribute("data-wo-equation") === "1") {
    const isMathPara = el.getAttribute("data-wo-omath-para") === "1";
    return serializeOmmlAstToXml(parseLatexToOmmlAst(el.getAttribute("data-wo-latex") ?? el.textContent), isMathPara);
  }
  const mergeField = el.getAttribute("data-wo-merge-field");
  if (mergeField) return `<w:fldSimple w:instr=" MERGEFIELD ${escapeXml(mergeField)} ">${buildTextRunXml(`«${mergeField}»`, fmt)}</w:fldSimple>`;
  const genericFieldCode = el.getAttribute("data-wo-field-code");
  if (genericFieldCode) {
    const trimmedInstr = genericFieldCode.trim();
    const isHyperlinkRef = el.localName.toLowerCase() === "a" && /^(?:REF|PAGEREF)\b/i.test(trimmedInstr) && !/\\h\b/i.test(trimmedInstr);
    const finalInstr = isHyperlinkRef ? `${trimmedInstr} \\h` : trimmedInstr;
    return `<w:fldSimple w:instr=" ${escapeXml(finalInstr)} ">${buildTextRunXml(el.textContent, fmt)}</w:fldSimple>`;
  }
  const ccKind = el.getAttribute("data-wo-cc");
  if (ccKind) {
    const [ccTitle, ccTag, xpath, storeId, pfx] = [
      el.getAttribute("data-wo-cc-title") ?? ccKind, el.getAttribute("data-wo-cc-tag") ?? ccKind,
      el.getAttribute("data-wo-binding-xpath"), el.getAttribute("data-wo-binding-store-id"), el.getAttribute("data-wo-binding-prefix")
    ];
    if (xpath && ctx.customXmlParts.length > 0) syncCustomXmlFromElement(el, ctx.customXmlParts);
    const lockXml = el.getAttribute("data-wo-lock-edit") === "1" ? `<w:lock w:val="sdtContentLocked"/>` : "";
    const bindingXml = xpath || storeId ? `<w:dataBinding w:xpath="${escapeXml(xpath ?? "")}"${storeId ? ` w:storeItemID="${escapeXml(storeId)}"` : ""}${pfx ? ` w:prefixMappings="${escapeXml(pfx)}"` : ""}/>` : "";
    return `<w:sdt><w:sdtPr><w:alias w:val="${escapeXml(ccTitle)}"/><w:tag w:val="${escapeXml(ccTag)}"/>${lockXml}${bindingXml}</w:sdtPr><w:sdtContent>${buildTextRunXml(el.textContent, fmt)}</w:sdtContent></w:sdt>`;
  }
  return serializeCommentOrNoteElement(el, fmt, ctx);
}

export function normalizeOoxmlXsDateTime(rawDate?: string | null, rawTime?: string | null): string {
  const candidate = (rawDate ?? "").trim();
  const fallbackCandidate = !candidate ? (rawTime ?? "").trim() : "";
  const primary = candidate || fallbackCandidate;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(primary)) {
    return primary.replace(/\.\d+(?=Z|[+-]\d{2}:\d{2}$)/, "");
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(primary)) {
    const timeMatch = (rawTime ?? "").match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/);
    if (timeMatch) {
      const hh = String(Math.min(23, Number.parseInt(timeMatch[1], 10))).padStart(2, "0");
      const mm = String(Math.min(59, Number.parseInt(timeMatch[2], 10))).padStart(2, "0");
      const ss = String(Math.min(59, Number.parseInt(timeMatch[3] ?? "0", 10))).padStart(2, "0");
      return `${primary}T${hh}:${mm}:${ss}Z`;
    }
    return `${primary}T00:00:00Z`;
  }
  const parsedMs = primary ? Date.parse(primary) : Number.NaN;
  if (Number.isFinite(parsedMs)) {
    return new Date(parsedMs).toISOString().replace(/\.\d{3}Z$/, "Z");
  }
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

function injectRPrChangeIntoRunsXml(runsXml: string, revId: number, author: string, dateStr: string): string {
  const rPrChangeXml = `<w:rPrChange w:id="${revId}" w:author="${author}" w:date="${dateStr}"><w:rPr/></w:rPrChange>`;
  return runsXml.replace(/<\/w:rPr>/g, `${rPrChangeXml}</w:rPr>`);
}

function serializeFormatRevisionElement(
  el: LiteElement,
  fmt: InheritedRunStyle,
  ctx: DocxExportContext,
  defaultRevAuthor: string
): string {
  const revId = ctx.nextRevisionId++;
  const author = escapeXml(el.getAttribute("data-rev-author") ?? defaultRevAuthor);
  const dateStr = escapeXml(normalizeOoxmlXsDateTime(el.getAttribute("data-rev-date"), el.getAttribute("data-rev-time")));
  const inner = serializeInlineNodesToXml(el.childNodes, fmt, ctx, false);
  return injectRPrChangeIntoRunsXml(inner, revId, author, dateStr);
}

function serializeRevisionOrLinkElement(
  el: LiteElement,
  fmt: InheritedRunStyle,
  ctx: DocxExportContext
): string | null {
  const tag = el.localName.toLowerCase();
  const cls = el.getAttribute("class") ?? "";
  const defaultRevAuthor = isEnglishLocale() ? "Reviewer" : "审阅者";
  if (el.getAttribute("data-wo-rev-fmt") === "1" || cls.includes("wo-rev-fmt")) {
    return serializeFormatRevisionElement(el, fmt, ctx, defaultRevAuthor);
  }
  if (tag === "ins" || cls.includes("wo-rev-ins")) {
    const revId = ctx.nextRevisionId++;
    const author = escapeXml(el.getAttribute("data-rev-author") ?? defaultRevAuthor);
    const dateStr = escapeXml(normalizeOoxmlXsDateTime(el.getAttribute("data-rev-date"), el.getAttribute("data-rev-time")));
    const inner = serializeInlineNodesToXml(el.childNodes, fmt, ctx, false);
    return `<w:ins w:id="${revId}" w:author="${author}" w:date="${dateStr}">${inner}</w:ins>`;
  }
  if (isRevisionDeletionElement(el)) {
    const revId = ctx.nextRevisionId++;
    const author = escapeXml(el.getAttribute("data-rev-author") ?? defaultRevAuthor);
    const dateStr = escapeXml(normalizeOoxmlXsDateTime(el.getAttribute("data-rev-date"), el.getAttribute("data-rev-time")));
    const inner = serializeInlineNodesToXml(el.childNodes, fmt, ctx, true);
    return `<w:del w:id="${revId}" w:author="${author}" w:date="${dateStr}">${inner}</w:del>`;
  }
  const bmName = el.getAttribute("data-wo-bookmark") ?? (tag === "a" && !el.getAttribute("href") ? el.getAttribute("id") : null);
  if (bmName) {
    const bmId = ctx.nextBookmarkId++;
    const inner = serializeInlineNodesToXml(el.childNodes, fmt, ctx, false);
    return `<w:bookmarkStart w:id="${bmId}" w:name="${escapeXml(bmName)}"/>${inner}<w:bookmarkEnd w:id="${bmId}"/>`;
  }
  const href = tag === "a" ? el.getAttribute("href") : null;
  if (href) {
    const linkFmt: InheritedRunStyle = { ...fmt, colorHex: fmt.colorHex ?? "2563EB", underlineKind: fmt.underlineKind || "single" };
    const inner = serializeInlineNodesToXml(el.childNodes, linkFmt, ctx, false);
    const tip = el.getAttribute("title");
    const tipAttr = tip ? ` w:tooltip="${escapeXml(tip)}"` : "";
    if (href.startsWith("#")) {
      return `<w:hyperlink w:anchor="${escapeXml(href.slice(1))}"${tipAttr}>${inner}</w:hyperlink>`;
    }
    const relId = registerRelationship(ctx, REL_TYPE_HYPERLINK, href, true);
    return `<w:hyperlink xmlns:r="${NS_OFFICE_REL}" r:id="${relId}"${tipAttr}>${inner}</w:hyperlink>`;
  }
  return null;
}

function serializePermissionElement(el: LiteElement): string | null {
  const permStartId = el.getAttribute("data-wo-perm-start");
  if (permStartId !== null) {
    const group = el.getAttribute("data-wo-perm-group");
    const user = el.getAttribute("data-wo-perm-user");
    const groupAttr = group ? ` w:edGroup="${escapeXml(group)}"` : "";
    const userAttr = user ? ` w:ed="${escapeXml(user)}"` : "";
    return `<w:permStart w:id="${escapeXml(permStartId)}"${groupAttr}${userAttr}/>`;
  }
  const permEndId = el.getAttribute("data-wo-perm-end");
  if (permEndId !== null) {
    return `<w:permEnd w:id="${escapeXml(permEndId)}"/>`;
  }
  return null;
}

export function serializeInlineNodesToXml(
  nodes: readonly LiteNode[],
  baseFmt: InheritedRunStyle,
  ctx: DocxExportContext,
  isDeletion = false
): string {
  const out: string[] = [];
  for (const node of nodes) {
    if (node.kind === "text") {
      if (baseFmt.rStyleId) (ctx.usedStyleIds ??= new Set()).add(`char:${baseFmt.rStyleId}`);
      out.push(buildTextRunXml(node.text, baseFmt, isDeletion));
      continue;
    }
    const tag = node.localName.toLowerCase();
    if (tag === "br") {
      out.push("<w:r><w:br/></w:r>");
      continue;
    }
    if (tag === "img") {
      out.push(serializeImageElementToDrawingXml(node, ctx));
      continue;
    }
    const special =
      serializeSpecialSemanticElement(node, baseFmt, ctx) ??
      serializeRevisionOrLinkElement(node, baseFmt, ctx) ??
      serializePermissionElement(node);
    if (special !== null) {
      out.push(special);
      continue;
    }
    if (tag === "ul" || tag === "ol" || tag === "table") continue;
    const nextFmt = deriveElementRunStyle(node, baseFmt);
    if (nextFmt.rStyleId) (ctx.usedStyleIds ??= new Set()).add(`char:${nextFmt.rStyleId}`);
    out.push(serializeInlineNodesToXml(node.childNodes, nextFmt, ctx, isDeletion));
  }
  return out.join("");
}
