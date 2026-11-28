import { isEnglishLocale } from "../../i18n";
import { buildInteractiveOmathNodeHtml } from "../WoOmathEquationEngine";
import { parseOmmlXmlToAst, serializeOmmlAstToLatex } from "../WoOmmlAtomEngine";
import { getDocxCommentImportState } from "./DocxCrossBlockCommentState";
import {
  buildDocxCommentAttrsString,
  closeBookmarkFrameInTracker,
  closeCommentFrameInTracker,
  collectCombinedOpenScopes,
  preprocessComplexFieldsWithStack,
  wrapBookmarkSpanHtml,
  wrapCommentSpanHtml,
  type InlineContainerSegment,
  type InlineRangeTracker
} from "./DocxComplexFieldAndRangeHelper";
import { renderTxbxRichInnerHtml } from "./DocxTableStyleAndDropCapHelper";
import {
  computePolygonShapeOutside,
  isDefaultRectWrapPolygon,
  normalizeImportedWrapPoints,
  serializeWrapPolygon,
  type WrapPoint
} from "../WriterWrapPolygonEngine";
import { evaluateSimpleXPath } from "./DocxCustomXmlBindingEngine";
import { encodeBytesToBase64 } from "./DocxStylesAndNumberingCodec";
import {
  applyThemeTintOrShadeHex,
  isKnownSymbolFontName,
  normalizeLegacyBulletAndPuaText,
  resolveThemeFontName,
  resolveLegacySymElementChar
} from "./DocxThemeAndSymbolCodec";
import { EMU_PER_CSS_PX, type DocxImportContext, type LiteElement } from "./DocxTypes";
import {
  escapeXml,
  findChildByLocal,
  findDescendantsByLocal,
  getAttrByLocal,
  isWordBoolOn,
  parseCssLengthToPx,
  parseInlineStyleMap,
  resolveHighlightColorHex,
  twipsToPtStr
} from "./DocxXmlDom";

const UNDERLINE_MAP: Readonly<Record<string, string>> = {
  single: "solid",
  double: "double",
  thick: "solid",
  dotted: "dotted",
  dash: "dashed",
  dashed: "dashed",
  dotDash: "dashed",
  dashDot: "dashed",
  dotDotDash: "dotted",
  dashDotDot: "dotted",
  wave: "wavy"
};

function deriveEmbedFileName(cleanTarget: string, progId: string, title: string): string {
  if (title && title.includes(".")) return title;
  const isEn = isEnglishLocale();
  const slashIdx = cleanTarget.lastIndexOf("/");
  const baseName = slashIdx >= 0 ? cleanTarget.slice(slashIdx + 1) : cleanTarget;
  if (!baseName || baseName.startsWith("oleObject")) {
    const lowProg = progId.toLowerCase();
    if (lowProg.includes("excel") || lowProg.includes("sheet")) return isEn ? "Worksheet.xlsx" : "工作表.xlsx";
    if (lowProg.includes("word") || lowProg.includes("document")) return isEn ? "Document.docx" : "嵌入文档.docx";
    if (lowProg.includes("powerpoint") || lowProg.includes("presentation")) return isEn ? "Presentation.pptx" : "演示文稿.pptx";
    if (lowProg.includes("pdf") || lowProg.includes("acro")) return isEn ? "Document.pdf" : "嵌入文档.pdf";
  }
  return baseName || (isEn ? "EmbeddedObject.bin" : "嵌入对象.bin");
}

export function sanitizeImportedDocxHref(rawHref: string): string {
  const stripped = String(rawHref ?? "").replace(/[\u0000-\u001F\u007F]+/g, "").trim();
  if (!stripped) return "#";
  if (stripped.startsWith("#")) return stripped;
  if (/^(?:https?:|mailto:|tel:)/i.test(stripped)) {
    return stripped;
  }
  return "#";
}

function extractBase64FromEmbedContext(embedBytes: Uint8Array | undefined, dataUrl: string): string {
  if (embedBytes && embedBytes.length > 0) {
    return encodeBytesToBase64(embedBytes);
  }
  const urlMatch = dataUrl.match(/^data:[^;]+;base64,([\s\S]+)$/);
  return urlMatch ? urlMatch[1]! : "";
}

function convertObjectNodeToHtml(objEl: LiteElement, ctx: DocxImportContext): string {
  const oleEl = findDescendantsByLocal(objEl, "OLEObject")[0] ?? findDescendantsByLocal(objEl, "control")[0];
  const relId = oleEl ? (getAttrByLocal(oleEl, "id") ?? "") : "";
  const progId = oleEl ? (getAttrByLocal(oleEl, "ProgID") ?? getAttrByLocal(oleEl, "progID") ?? getAttrByLocal(oleEl, "name") ?? "Package") : "Package";
  const imgDataEl = findDescendantsByLocal(objEl, "imagedata")[0];
  const title = imgDataEl ? (getAttrByLocal(imgDataEl, "title") ?? "") : "";
  const rel = relId ? ctx.relsById.get(relId) : undefined;
  const rawTarget = rel?.target ?? "";
  const cleanTarget = rawTarget.startsWith("/")
    ? rawTarget.slice(1)
    : rawTarget
      ? `word/${rawTarget.replace(/^\.\//, "")}`
      : "";
  const fileName = deriveEmbedFileName(cleanTarget, progId, title);
  const embedBytes = cleanTarget ? ctx.embeddingsByPart.get(cleanTarget) : undefined;
  const byteLength = embedBytes ? embedBytes.length : 0;
  const dataUrl = (cleanTarget ? ctx.embeddingDataUrlsByPart.get(cleanTarget) : undefined) ?? "";
  const embedBase64 = extractBase64FromEmbedContext(embedBytes, dataUrl);
  const safeName = escapeXml(fileName);
  const safeProg = escapeXml(progId);
  const safeTarget = escapeXml(cleanTarget);
  const base64Attr = embedBase64 ? `data-wo-embed-base64="${escapeXml(embedBase64)}" ` : "";
  const dotIdx = fileName.lastIndexOf(".");
  const ext = dotIdx > 0 ? fileName.slice(dotIdx + 1).toUpperCase().slice(0, 5) : "OLE";
  return (
    `<span contenteditable="false" data-wo-ole-object="1" data-wo-file-attachment="1" ` +
    `data-file-name="${safeName}" data-wo-embed-target="${safeTarget}" data-wo-prog-id="${safeProg}" ` +
    `data-wo-byte-length="${byteLength}" ${base64Attr}` +
    `style="display:inline-flex;align-items:center;gap:8px;padding:6px 10px;margin:4px 2px;border:1px solid #cbd5e1;border-radius:6px;background:#f8fafc;font-size:12px;color:#1f2329;vertical-align:middle;">` +
    `<span style="padding:2px 6px;border-radius:4px;background:#e0e7ff;color:#1d4ed8;font-weight:700;font-size:10px;">${escapeXml(ext)}</span>` +
    `<span style="font-weight:600;">${safeName}</span>` +
    `<span style="color:#64748b;">(${byteLength} ${isEnglishLocale() ? "bytes" : "字节"})</span>` +
    `<button type="button" data-wo-ole-download="1" data-file-name="${safeName}" style="border:none;background:transparent;padding:0;cursor:pointer;color:#3662ec;text-decoration:none;font-weight:500;font-size:12px;">${isEnglishLocale() ? "Download" : "下载"}</button>` +
    `</span>`
  );
}

function extractAnchorWrapPolygonAttrsAndCss(anchorEl: LiteElement): { polyAttr: string; polyCss: string } {
  const wrapPolyEl = findDescendantsByLocal(anchorEl, "wrapPolygon")[0];
  if (!wrapPolyEl) return { polyAttr: "", polyCss: "" };
  const rawPoints: WrapPoint[] = [];
  for (const childNode of wrapPolyEl.children) {
    if (childNode.localName !== "start" && childNode.localName !== "lineTo") continue;
    const rawX = Number.parseFloat(getAttrByLocal(childNode, "x") ?? "");
    const rawY = Number.parseFloat(getAttrByLocal(childNode, "y") ?? "");
    if (Number.isFinite(rawX) && Number.isFinite(rawY)) {
      rawPoints.push({
        x: Math.max(0, Math.min(100, (rawX / 21600) * 100)),
        y: Math.max(0, Math.min(100, (rawY / 21600) * 100))
      });
    }
  }
  const normPoints = normalizeImportedWrapPoints(rawPoints);
  if (rawPoints.length < 3 || (getAttrByLocal(wrapPolyEl, "edited") !== "1" && isDefaultRectWrapPolygon(normPoints))) {
    return { polyAttr: "", polyCss: "" };
  }
  const shapeCss = computePolygonShapeOutside(normPoints);
  return {
    polyAttr: ` data-wo-wrap-polygon="${escapeXml(serializeWrapPolygon(normPoints))}"`,
    polyCss: `shape-outside:${shapeCss};clip-path:${shapeCss};`
  };
}

function extractDrawingSrcRectMeta(drawingEl: LiteElement): { cropAttr: string; cropCss: string } {
  const srcRectEl = findDescendantsByLocal(drawingEl, "srcRect")[0];
  if (!srcRectEl) return { cropAttr: "", cropCss: "" };
  const lVal = Number.parseInt(getAttrByLocal(srcRectEl, "l") ?? "0", 10) || 0;
  const tVal = Number.parseInt(getAttrByLocal(srcRectEl, "t") ?? "0", 10) || 0;
  const rVal = Number.parseInt(getAttrByLocal(srcRectEl, "r") ?? "0", 10) || 0;
  const bVal = Number.parseInt(getAttrByLocal(srcRectEl, "b") ?? "0", 10) || 0;
  if (lVal === 0 && tVal === 0 && rVal === 0 && bVal === 0) return { cropAttr: "", cropCss: "" };
  const toPct = (raw: number): string => `${Math.max(0, Math.min(99, Math.round((raw / 1000) * 100) / 100))}%`;
  return {
    cropAttr: ` data-wo-crop-rect="${lVal},${tVal},${rVal},${bVal}"`,
    cropCss: `clip-path:inset(${toPct(tVal)} ${toPct(rVal)} ${toPct(bVal)} ${toPct(lVal)});`
  };
}

function resolveAnchorWrapDescriptor(anchorEl: LiteElement): { floatCss: string; wrapAttrs: string; polyCss: string } {
  const hasTopBottom = findDescendantsByLocal(anchorEl, "wrapTopAndBottom").length > 0;
  const tightEl = findDescendantsByLocal(anchorEl, "wrapTight")[0];
  const throughEl = findDescendantsByLocal(anchorEl, "wrapThrough")[0];
  const squareEl = findDescendantsByLocal(anchorEl, "wrapSquare")[0];
  const hasNone = findDescendantsByLocal(anchorEl, "wrapNone").length > 0;
  const behindDoc = getAttrByLocal(anchorEl, "behindDoc") === "1";
  const alignText = findDescendantsByLocal(anchorEl, "align")[0]?.textContent.trim();
  const wrapTextVal = getAttrByLocal(tightEl ?? throughEl ?? squareEl, "wrapText") ?? "";
  const floatSide = alignText === "right" || (!alignText && wrapTextVal === "left") ? "right" : "left";
  const wrapAttr = hasTopBottom ? "topBottom" : tightEl ? "tight" : throughEl ? "through" : hasNone ? (behindDoc ? "behind" : "inFront") : "square";
  const floatCss = hasTopBottom || hasNone ? "display:block;margin:8px auto;" : `float:${floatSide};margin:4px 12px;`;
  const wrapTextAttr = wrapTextVal ? ` data-wo-wrap-text="${escapeXml(wrapTextVal)}"` : "";
  const { polyAttr, polyCss } = extractAnchorWrapPolygonAttrsAndCss(anchorEl);
  return {
    floatCss,
    polyCss,
    wrapAttrs: ` data-wo-wrap="${wrapAttr}" data-wo-wrap-mode="${wrapAttr}"${wrapTextAttr}${polyAttr}${serializeAnchorCoordsMeta(anchorEl)}`
  };
}

function extractDrawingBoxAndAnchorMeta(drawingEl: LiteElement): {
  sizeCss: string;
  floatCss: string;
  wrapAttrs: string;
} {
  const extentEl = findDescendantsByLocal(drawingEl, "extent")[0] ?? findDescendantsByLocal(drawingEl, "ext")[0];
  const cx = Number.parseInt(getAttrByLocal(extentEl, "cx") ?? "0", 10);
  const cy = Number.parseInt(getAttrByLocal(extentEl, "cy") ?? "0", 10);
  const sizeCss = cx > 0 && cy > 0
    ? `width:${Math.max(1, Math.round(cx / EMU_PER_CSS_PX))}px;height:${Math.max(1, Math.round(cy / EMU_PER_CSS_PX))}px;`
    : "";
  const anchorEl = findChildByLocal(drawingEl, "anchor");
  if (!anchorEl) return { sizeCss, floatCss: "", wrapAttrs: "" };
  const desc = resolveAnchorWrapDescriptor(anchorEl);
  return {
    sizeCss,
    floatCss: `${desc.floatCss}${desc.polyCss}`,
    wrapAttrs: desc.wrapAttrs
  };
}

function resolveImportedShapeKind(prstGeom: LiteElement | undefined, shapeName: string): string {
  if (shapeName === "Shape_smartart") return "smartart";
  const geomPrst = getAttrByLocal(prstGeom, "prst");
  if (geomPrst) return geomPrst;
  if (shapeName.startsWith("Shape_")) {
    const suffix = shapeName.slice(6);
    if (suffix && !/^\d+$/.test(suffix)) return suffix;
  }
  return "rect";
}

function convertDrawingNodeToHtml(drawingEl: LiteElement, ctx: DocxImportContext): string {
  const blipCheck = findDescendantsByLocal(drawingEl, "blip")[0];
  const txbxContent = findDescendantsByLocal(drawingEl, "txbxContent")[0];
  if (blipCheck && !txbxContent) {
    return parseDrawingImageHtml(drawingEl, ctx);
  }
  const docPr = findDescendantsByLocal(drawingEl, "docPr")[0];
  const shapeName = getAttrByLocal(docPr, "name") ?? "";
  const cNvSpPr = findDescendantsByLocal(drawingEl, "cNvSpPr")[0];
  const isExplicitTxBox = getAttrByLocal(cNvSpPr, "txBox") === "1" || getAttrByLocal(cNvSpPr, "txBox") === "true" || shapeName.startsWith("TextBox_");
  const prstGeom = findDescendantsByLocal(drawingEl, "prstGeom")[0];
  const boxMeta = extractDrawingBoxAndAnchorMeta(drawingEl);
  if (isExplicitTxBox || (txbxContent && !shapeName.startsWith("Shape_") && (!prstGeom || getAttrByLocal(prstGeom, "prst") === "rect"))) {
    const tbId = getAttrByLocal(txbxContent, "id") ?? "";
    const nextId = getAttrByLocal(txbxContent, "next") ?? "";
    const prevId = getAttrByLocal(txbxContent, "prev") ?? "";
    const idAttr = tbId ? ` data-wo-tb-id="${escapeXml(tbId)}"` : "";
    const nextAttr = nextId ? ` data-wo-tb-next="${escapeXml(nextId)}"` : "";
    const prevAttr = prevId ? ` data-wo-tb-prev="${escapeXml(prevId)}"` : "";
    const rendered = renderTxbxRichInnerHtml(txbxContent, ctx, (pNode) => convertInlineContainerToHtml(pNode, ctx).html);
    const displayCss = boxMeta.floatCss || "display:inline-block;";
    const wrapperTag = rendered.hasBlockStructures ? "div" : "span";
    return `<${wrapperTag} data-wo-shape="1" data-wo-textbox="1"${idAttr}${nextAttr}${prevAttr}${boxMeta.wrapAttrs} style="${displayCss}${boxMeta.sizeCss}padding:8px;border:1px solid #3662ec;min-width:100px;">${rendered.html}</${wrapperTag}>`;
  }
  if (prstGeom || shapeName.startsWith("Shape_")) {
    const kind = resolveImportedShapeKind(prstGeom, shapeName);
    const attrName = kind === "smartart" ? `data-wo-smartart="1"` : `data-wo-shape="${escapeXml(kind)}"`;
    const solidSrgb = getAttrByLocal(findDescendantsByLocal(findDescendantsByLocal(drawingEl, "solidFill")[0] ?? drawingEl, "srgbClr")[0], "val");
    const bgCss = solidSrgb && /^[0-9a-fA-F]{6}$/.test(solidSrgb) ? `background-color:#${solidSrgb.toUpperCase()};` : "";
    const radiusCss = kind === "ellipse" || kind === "oval" ? "border-radius:50%;" : "border-radius:4px;";
    const displayCss = boxMeta.floatCss || "display:inline-block;";
    const rendered = renderTxbxRichInnerHtml(txbxContent, ctx, (pNode) => convertInlineContainerToHtml(pNode, ctx).html);
    const wrapperTag = rendered.hasBlockStructures ? "div" : "span";
    return `<${wrapperTag} ${attrName}${boxMeta.wrapAttrs} style="${displayCss}${boxMeta.sizeCss}${bgCss}padding:8px 12px;border:1.5px solid #2563eb;${radiusCss}">${rendered.html}</${wrapperTag}>`;
  }
  return parseDrawingImageHtml(drawingEl, ctx);
}

function serializeAnchorCoordsMeta(anchorEl: LiteElement): string {
  const posH = findChildByLocal(anchorEl, "positionH");
  const posV = findChildByLocal(anchorEl, "positionV");
  const meta = {
    relH: getAttrByLocal(posH, "relativeFrom") ?? "column",
    offH: findChildByLocal(posH, "posOffset")?.textContent.trim(),
    alignH: findChildByLocal(posH, "align")?.textContent.trim(),
    relV: getAttrByLocal(posV, "relativeFrom") ?? "paragraph",
    offV: findChildByLocal(posV, "posOffset")?.textContent.trim(),
    alignV: findChildByLocal(posV, "align")?.textContent.trim(),
    behind: getAttrByLocal(anchorEl, "behindDoc") ?? "0",
    locked: getAttrByLocal(anchorEl, "locked") ?? "0",
    inCell: getAttrByLocal(anchorEl, "layoutInCell") ?? "1",
    overlap: getAttrByLocal(anchorEl, "allowOverlap") ?? "1",
    relHeight: getAttrByLocal(anchorEl, "relativeHeight") ?? "1",
    distT: getAttrByLocal(anchorEl, "distT") ?? "0",
    distB: getAttrByLocal(anchorEl, "distB") ?? "0",
    distL: getAttrByLocal(anchorEl, "distL") ?? "114300",
    distR: getAttrByLocal(anchorEl, "distR") ?? "114300"
  };
  return ` data-wo-anchor-meta="${escapeXml(JSON.stringify(meta))}"`;
}

function convertVmlPictNodeToHtml(pictEl: LiteElement, ctx: DocxImportContext): string {
  for (const shapeEl of findDescendantsByLocal(pictEl, "shape")) {
    if ((getAttrByLocal(shapeEl, "id") ?? "").includes("PowerPlusWaterMarkObject") || findChildByLocal(shapeEl, "textpath")) {
      return "";
    }
  }
  const imgDataEl = findDescendantsByLocal(pictEl, "imagedata")[0];
  const relId = getAttrByLocal(imgDataEl, "id") ?? getAttrByLocal(imgDataEl, "relid");
  const rel = relId ? ctx.relsById.get(relId) : undefined;
  if (rel) {
    const cleanTarget = rel.target.startsWith("/") ? rel.target.slice(1) : `word/${rel.target.replace(/^\.\//, "")}`;
    const dataUrl = ctx.mediaDataUrlsByPart.get(cleanTarget);
    if (dataUrl) {
      const shapeEl = findDescendantsByLocal(pictEl, "shape")[0];
      const vmlCss = parseInlineStyleMap(getAttrByLocal(shapeEl, "style"));
      const wPx = parseCssLengthToPx(vmlCss.get("width")) ?? 240;
      const hPx = parseCssLengthToPx(vmlCss.get("height")) ?? 160;
      return `<img src="${dataUrl}" width="${wPx}" height="${hPx}" style="width:${wPx}px;height:${hPx}px;max-width:100%;" data-wo-wrap="inline" data-wo-wrap-mode="inline"/>`;
    }
  }
  const txbxContent = findDescendantsByLocal(pictEl, "txbxContent")[0];
  if (txbxContent) {
    const rendered = renderTxbxRichInnerHtml(txbxContent, ctx, (pNode) => convertInlineContainerToHtml(pNode, ctx).html);
    const wrapperTag = rendered.hasBlockStructures ? "div" : "span";
    return `<${wrapperTag} data-wo-shape="1" data-wo-textbox="1" style="display:inline-block;padding:8px;border:1px solid #3662ec;min-width:100px;">${rendered.html}</${wrapperTag}>`;
  }
  return "";
}

function extractDrawingTransformMeta(xfrmEl: LiteElement | undefined): { attrSuffix: string; tfCss: string } {
  const rotRaw = Number.parseInt(getAttrByLocal(xfrmEl, "rot") ?? "0", 10);
  const deg = rotRaw ? Math.round(rotRaw / 60000) : 0;
  const flipHRaw = getAttrByLocal(xfrmEl, "flipH");
  const flipVRaw = getAttrByLocal(xfrmEl, "flipV");
  const isFlipX = flipHRaw === "1" || flipHRaw === "true";
  const isFlipY = flipVRaw === "1" || flipVRaw === "true";
  const attrs = [
    deg !== 0 ? `data-wo-deg="${deg}"` : "",
    isFlipX ? `data-wo-flip-x="1"` : "",
    isFlipY ? `data-wo-flip-y="1"` : ""
  ].filter(Boolean);
  const parts: string[] = [];
  if (deg !== 0) parts.push(`rotate(${deg}deg)`);
  if (isFlipX) parts.push("scaleX(-1)");
  if (isFlipY) parts.push("scaleY(-1)");
  return {
    attrSuffix: attrs.length > 0 ? ` ${attrs.join(" ")}` : "",
    tfCss: parts.length > 0 ? `transform:${parts.join(" ")};` : ""
  };
}

export function parseDrawingImageHtml(drawingEl: LiteElement, ctx: DocxImportContext): string {
  const blipEl = findDescendantsByLocal(drawingEl, "blip")[0];
  const relId = getAttrByLocal(blipEl, "embed");
  if (!relId) return "";
  const rel = ctx.relsById.get(relId);
  if (!rel) return "";
  const cleanTarget = rel.target.startsWith("/") ? rel.target.slice(1) : `word/${rel.target.replace(/^\.\//, "")}`;
  const dataUrl = ctx.mediaDataUrlsByPart.get(cleanTarget);
  if (!dataUrl) return "";

  const extentEl = findDescendantsByLocal(drawingEl, "extent")[0];
  const cx = Number.parseInt(getAttrByLocal(extentEl, "cx") ?? "0", 10);
  const cy = Number.parseInt(getAttrByLocal(extentEl, "cy") ?? "0", 10);
  const widthPx = cx > 0 ? Math.max(1, Math.round(cx / EMU_PER_CSS_PX)) : 240;
  const heightPx = cy > 0 ? Math.max(1, Math.round(cy / EMU_PER_CSS_PX)) : 160;
  const { attrSuffix, tfCss } = extractDrawingTransformMeta(findDescendantsByLocal(drawingEl, "xfrm")[0]);
  const { cropAttr, cropCss } = extractDrawingSrcRectMeta(drawingEl);
  const anchorEl = findChildByLocal(drawingEl, "anchor");
  if (!anchorEl) {
    return `<img src="${dataUrl}" width="${widthPx}" height="${heightPx}" style="width:${widthPx}px;height:${heightPx}px;max-width:100%;${tfCss}${cropCss}" data-wo-wrap="inline" data-wo-wrap-mode="inline"${cropAttr}${attrSuffix}/>`;
  }
  const desc = resolveAnchorWrapDescriptor(anchorEl);
  return `<img src="${dataUrl}" width="${widthPx}" height="${heightPx}" style="width:${widthPx}px;height:${heightPx}px;${desc.floatCss}${desc.polyCss}${tfCss}${cropCss}"${desc.wrapAttrs}${cropAttr}${attrSuffix}/>`;
}

function buildCommentBadgeHtml(commentId: number, ctx: DocxImportContext): string {
  const cm = ctx.commentsById.get(commentId);
  if (!cm || cm.isReplyChild) return "";
  return `<span ${buildDocxCommentAttrsString(cm, true)} style="background:#fff3cd;border-bottom:2px solid #f59e0b;"></span>`;
}

function buildEndnoteSupHtml(rawNoteId: number, isFootnote: boolean, ctx: DocxImportContext): string {
  const sourceMap = isFootnote ? ctx.footnotesById : ctx.endnotesById;
  const noteText = sourceMap.get(rawNoteId) ?? "";
  if (isFootnote) {
    const seqNum = ctx.referencedFootnotes.length + 1;
    ctx.referencedFootnotes.push({ id: seqNum, text: noteText });
    const safeText = escapeXml(noteText);
    return `<sup id="wo-fn-ref-${seqNum}" class="wo-footnote-sup" data-wo-footnote-ref="${seqNum}" data-wo-footnote-marker="[${seqNum}]" data-wo-footnote-text="${safeText}">[${seqNum}]</sup>`;
  }
  const seqNum = ctx.referencedEndnotes.length + 1;
  ctx.referencedEndnotes.push({ id: seqNum, text: noteText });
  return `<sup id="wo-en-ref-${seqNum}" class="wo-endnote-sup" data-wo-endnote-ref="${seqNum}" data-wo-endnote-text="${escapeXml(noteText)}">[${seqNum}]</sup>`;
}

function resolveRunSymbolFont(rPr: LiteElement | undefined): string | null {
  const fontEl = findChildByLocal(rPr, "rFonts");
  const candidate = getAttrByLocal(fontEl, "ascii") ?? getAttrByLocal(fontEl, "hAnsi") ?? getAttrByLocal(fontEl, "cs");
  return isKnownSymbolFontName(candidate) ? candidate : null;
}

function serializeSymAtomHtml(
  symEl: LiteElement,
  fallbackSymFont: string | null,
  wrapWithSpan: boolean
): { html: string; font: string; charHex: string; glyphLen: number } {
  const font = getAttrByLocal(symEl, "font") ?? fallbackSymFont ?? "Wingdings";
  const charHex = (getAttrByLocal(symEl, "char") ?? "").trim().toUpperCase().replace(/^0X/, "");
  const resolvedGlyph = resolveLegacySymElementChar(symEl);
  const safeGlyph = escapeXml(resolvedGlyph);
  const html = wrapWithSpan && charHex
    ? `<span data-wo-sym-font="${escapeXml(font)}" data-wo-sym-char="${escapeXml(charHex)}">${safeGlyph}</span>`
    : safeGlyph;
  return { html, font, charHex, glyphLen: Array.from(resolvedGlyph).length };
}

function convertRichRunChildAtom(
  child: LiteElement,
  ctx: DocxImportContext,
  baseHalfPt = 21,
  isBaseBold = false
): string {
  const loc = child.localName;
  if (loc === "ruby") return convertXmlRubyToHtml(child, ctx, baseHalfPt, isBaseBold);
  if (loc === "drawing") return convertDrawingNodeToHtml(child, ctx);
  if (loc === "pict") return convertVmlPictNodeToHtml(child, ctx);
  if (loc === "AlternateContent") {
    const branch = findChildByLocal(child, "Choice") ?? findChildByLocal(child, "Fallback");
    const altDrawing = branch ? findChildByLocal(branch, "drawing") : undefined;
    return altDrawing ? convertDrawingNodeToHtml(altDrawing, ctx) : "";
  }
  if (loc === "object") return convertObjectNodeToHtml(child, ctx);
  if (loc === "commentReference") {
    return buildCommentBadgeHtml(Number.parseInt(getAttrByLocal(child, "id") ?? "-1", 10), ctx);
  }
  if (loc === "endnoteReference" || loc === "footnoteReference") {
    const noteId = Number.parseInt(getAttrByLocal(child, "id") ?? "0", 10);
    return noteId > 0 ? buildEndnoteSupHtml(noteId, loc === "footnoteReference", ctx) : "";
  }
  return "";
}

function extractRunAtomPieces(
  runEl: LiteElement,
  ctx: DocxImportContext,
  symbolFont: string | null,
  hasRPr: boolean,
  baseHalfPt = 21,
  isBaseBold = false
): { html: string; breakMarker: string | null; symExtraAttrs: string } {
  const parts: string[] = [];
  let breakMarker: string | null = null;
  let symExtraAttrs = "";
  const hasTextChild = runEl.children.some((ch) => ch.localName === "t" || ch.localName === "delText");
  const symCount = runEl.children.filter((ch) => ch.localName === "sym").length;
  for (let idx = 0; idx < runEl.children.length; idx += 1) {
    const child = runEl.children[idx]!;
    const loc = child.localName;
    if (loc === "t" || loc === "delText") {
      parts.push(escapeXml(normalizeLegacyBulletAndPuaText(child.textContent, symbolFont)));
    } else if (loc === "sym") {
      const isSinglePureSym = !hasTextChild && hasRPr && symCount === 1;
      const isTrailingMixedSym = hasTextChild && hasRPr && symCount === 1 && idx === runEl.children.length - 1;
      const symRes = serializeSymAtomHtml(child, symbolFont, !isSinglePureSym && !isTrailingMixedSym);
      parts.push(symRes.html);
      if (isSinglePureSym && symRes.charHex) {
        symExtraAttrs = `data-wo-sym-font="${escapeXml(symRes.font)}" data-wo-sym-char="${escapeXml(symRes.charHex)}"`;
      } else if (isTrailingMixedSym && symRes.charHex) {
        symExtraAttrs = `data-wo-trailing-sym="${escapeXml(`${symRes.font}|${symRes.charHex}|${symRes.glyphLen}`)}"`;
      }
    } else if (loc === "tab") {
      parts.push("\t");
    } else if (loc === "br") {
      const brType = getAttrByLocal(child, "type");
      if (brType === "page" || brType === "column") breakMarker = brType === "column" ? "column" : "1";
      else parts.push("<br/>");
    } else {
      parts.push(convertRichRunChildAtom(child, ctx, baseHalfPt, isBaseBold));
    }
  }
  return { html: parts.join(""), breakMarker, symExtraAttrs };
}

function appendRunExtendedEffects(rPr: LiteElement, styles: string[]): void {
  const spVal = getAttrByLocal(findChildByLocal(rPr, "spacing"), "val");
  if (spVal && spVal !== "0") styles.push(`letter-spacing:${twipsToPtStr(Number.parseInt(spVal, 10))}`);
  if (getAttrByLocal(findChildByLocal(rPr, "em"), "val") === "dot") {
    styles.push("text-emphasis:dot;-webkit-text-emphasis:dot;text-emphasis-position:under right;-webkit-text-emphasis-position:under right");
  }
  const bdrEl = findChildByLocal(rPr, "bdr");
  if (bdrEl && getAttrByLocal(bdrEl, "val") !== "none") {
    const bCol = getAttrByLocal(bdrEl, "color");
    styles.push(`border:1px solid #${bCol && bCol !== "auto" ? bCol : "334155"}`);
  }
  const wScaleVal = Number.parseInt(getAttrByLocal(findChildByLocal(rPr, "w"), "val") ?? "100", 10);
  if (Number.isFinite(wScaleVal) && wScaleVal > 0 && wScaleVal !== 100) {
    styles.push(`display:inline-block;transform:scaleX(${Number((wScaleVal / 100).toFixed(3))})`);
  }
  const kernVal = getAttrByLocal(findChildByLocal(rPr, "kern"), "val");
  if (kernVal && kernVal !== "0") styles.push("font-kerning:normal");
  const eaEl = findChildByLocal(rPr, "eastAsianLayout");
  if (eaEl && (getAttrByLocal(eaEl, "vert") === "true" || getAttrByLocal(eaEl, "vert") === "1")) {
    styles.push("text-combine-upright:all;-webkit-text-combine:horizontal");
  }
}

function resolveColorWithContextTheme(
  el: LiteElement | undefined,
  valAttr: string,
  themeAttr: string,
  tintAttr: string,
  shadeAttr: string,
  ctx?: DocxImportContext
): string | null {
  if (!el) return null;
  const direct = getAttrByLocal(el, valAttr);
  if (direct && direct !== "auto" && direct !== "none" && /^[0-9a-fA-F]{6}$/.test(direct)) {
    return direct.toUpperCase();
  }
  const slot = getAttrByLocal(el, themeAttr);
  const baseHex = slot ? ctx?.themeColorsBySlot?.get(slot) : undefined;
  if (!baseHex) return null;
  const resolved = applyThemeTintOrShadeHex(baseHex, getAttrByLocal(el, tintAttr), getAttrByLocal(el, shadeAttr));
  return valAttr === "fill" && resolved === "FFFFFF" ? null : resolved;
}

function buildContextThemeObject(ctx: DocxImportContext): Parameters<typeof resolveThemeFontName>[1] {
  if (!ctx.themeColorsBySlot && !ctx.majorLatinFont && !ctx.minorEastAsiaFont) return undefined;
  return {
    majorLatinFont: ctx.majorLatinFont ?? "Calibri Light",
    majorEastAsiaFont: ctx.majorEastAsiaFont ?? "宋体",
    minorLatinFont: ctx.minorLatinFont ?? "Calibri",
    minorEastAsiaFont: ctx.minorEastAsiaFont ?? "宋体",
    colorsBySlot: ctx.themeColorsBySlot ?? new Map<string, string>()
  };
}

function resolveRunFontStack(fontEl: LiteElement | undefined, rStyleFont: string | undefined, ctx: DocxImportContext): string | null {
  const themeLike = buildContextThemeObject(ctx);
  const ea = getAttrByLocal(fontEl, "eastAsia") ?? resolveThemeFontName(getAttrByLocal(fontEl, "eastAsiaTheme"), themeLike);
  const ascii = getAttrByLocal(fontEl, "ascii") ?? getAttrByLocal(fontEl, "hAnsi") ?? resolveThemeFontName(getAttrByLocal(fontEl, "asciiTheme") ?? getAttrByLocal(fontEl, "hAnsiTheme"), themeLike);
  if (ascii && ea && ascii !== ea) {
    return `'${escapeXml(ascii)}','${escapeXml(ea)}',sans-serif`;
  }
  const chosen = ea ?? ascii ?? rStyleFont;
  return chosen ? `'${escapeXml(chosen)}',sans-serif` : null;
}

function extractRunCssDeclarations(
  rPr: LiteElement,
  ctx: DocxImportContext,
  baseHalfPt: number,
  isBaseBold: boolean
): { styles: string[]; vertAlign: string } {
  const styles: string[] = [];
  const rStyleId = getAttrByLocal(findChildByLocal(rPr, "rStyle"), "val");
  const rStyleDef = rStyleId ? ctx.stylesById.get(rStyleId) : undefined;
  const boldOn = findChildByLocal(rPr, "b") ? isWordBoolOn(findChildByLocal(rPr, "b")) : Boolean(rStyleDef?.isBold);
  const italicOn = findChildByLocal(rPr, "i") ? isWordBoolOn(findChildByLocal(rPr, "i")) : Boolean(rStyleDef?.isItalic);
  if (boldOn && !isBaseBold) styles.push("font-weight:700");
  if (italicOn) styles.push("font-style:italic");
  const uEl = findChildByLocal(rPr, "u");
  const uVal = getAttrByLocal(uEl, "val");
  const hasUnderline = Boolean(uEl && uVal !== "none");
  const hasDoubleStrike = isWordBoolOn(findChildByLocal(rPr, "dstrike"));
  const hasStrike = hasDoubleStrike || isWordBoolOn(findChildByLocal(rPr, "strike"));
  appendRunDecorations(styles, uEl, uVal, hasUnderline, hasStrike, hasDoubleStrike);
  const szVal = getAttrByLocal(findChildByLocal(rPr, "sz"), "val") ?? getAttrByLocal(findChildByLocal(rPr, "szCs"), "val");
  const szNum = szVal ? Number.parseInt(szVal, 10) : (rStyleDef?.halfPtSize ?? 0);
  if (szNum > 0 && szNum !== baseHalfPt) styles.push(`font-size:${szNum / 2}pt`);
  const colHex = resolveColorWithContextTheme(findChildByLocal(rPr, "color"), "val", "themeColor", "themeTint", "themeShade", ctx) ?? rStyleDef?.colorHex;
  if (colHex) styles.push(`color:#${colHex}`);
  const hlHex =
    resolveHighlightColorHex(getAttrByLocal(findChildByLocal(rPr, "highlight"), "val")) ??
    resolveShadingFillHex(findChildByLocal(rPr, "shd"), ctx);
  if (hlHex) styles.push(`background-color:#${hlHex}`);
  const fontStack = resolveRunFontStack(findChildByLocal(rPr, "rFonts"), rStyleDef?.fontFamily, ctx);
  if (fontStack) styles.push(`font-family:${fontStack}`);
  appendRunExtendedEffects(rPr, styles);
  const vertAlign = getAttrByLocal(findChildByLocal(rPr, "vertAlign"), "val") ?? "";
  return { styles, vertAlign };
}

function appendRunDecorations(
  styles: string[],
  uEl: LiteElement | undefined,
  uVal: string | null,
  hasUnderline: boolean,
  hasStrike: boolean,
  hasDoubleStrike: boolean
): void {
  const lines: string[] = [];
  if (hasUnderline) lines.push("underline");
  if (hasStrike) lines.push("line-through");
  if (lines.length === 0) return;
  styles.push(`text-decoration-line:${lines.join(" ")}`);
  if (hasDoubleStrike) {
    styles.push("text-decoration-style:double");
  } else if (hasUnderline && uVal && UNDERLINE_MAP[uVal] && UNDERLINE_MAP[uVal] !== "solid") {
    styles.push(`text-decoration-style:${UNDERLINE_MAP[uVal]}`);
  }
  const uCol = getAttrByLocal(uEl, "color");
  if (uCol && uCol !== "auto") styles.push(`text-decoration-color:#${uCol}`);
}

export function resolveShadingFillHex(shdEl: LiteElement | undefined, ctx?: DocxImportContext): string | null {
  return resolveColorWithContextTheme(shdEl, "fill", "themeFill", "themeFillTint", "themeFillShade", ctx);
}

function appendEastAsianLayoutAttrs(eaEl: LiteElement | undefined, attrs: string[]): void {
  if (!eaEl) return;
  if (getAttrByLocal(eaEl, "combine") === "true" || getAttrByLocal(eaEl, "combine") === "1") {
    const rawBrk = getAttrByLocal(eaEl, "combineBrackets") ?? "none";
    const uiBrk = rawBrk === "round" ? "paren" : rawBrk;
    attrs.push(
      `data-wo-combine="1"`,
      `data-wo-two-lines="1"`,
      `data-wo-combine-chars="1"`,
      `data-wo-combine-brackets="${escapeXml(rawBrk)}"`,
      `data-wo-bracket="${escapeXml(uiBrk)}"`
    );
  }
  if (getAttrByLocal(eaEl, "vert") === "true" || getAttrByLocal(eaEl, "vert") === "1") {
    attrs.push(`data-wo-tcy="1"`);
    const vComp = getAttrByLocal(eaEl, "vertCompress");
    if (vComp === "true" || vComp === "1") attrs.push(`data-wo-tcy-compress="1"`);
  }
}

function buildRunDataAttrs(rPr: LiteElement, ctx: DocxImportContext, symExtraAttrs = ""): string {
  const attrs: string[] = [];
  if (symExtraAttrs) attrs.push(symExtraAttrs);
  const rStyleId = getAttrByLocal(findChildByLocal(rPr, "rStyle"), "val");
  if (rStyleId) attrs.push(`data-wo-rstyle="${escapeXml(rStyleId)}"`);
  const hlVal = getAttrByLocal(findChildByLocal(rPr, "highlight"), "val");
  if (hlVal && hlVal !== "none") attrs.push(`data-wo-highlight="${escapeXml(hlVal)}"`);
  const fontEl = findChildByLocal(rPr, "rFonts");
  const themeLike = buildContextThemeObject(ctx);
  const fAscii = getAttrByLocal(fontEl, "ascii") ?? getAttrByLocal(fontEl, "hAnsi") ?? resolveThemeFontName(getAttrByLocal(fontEl, "asciiTheme") ?? getAttrByLocal(fontEl, "hAnsiTheme"), themeLike);
  const fEa = getAttrByLocal(fontEl, "eastAsia") ?? resolveThemeFontName(getAttrByLocal(fontEl, "eastAsiaTheme"), themeLike);
  if (fAscii) attrs.push(`data-wo-font-ascii="${escapeXml(fAscii)}"`);
  if (fEa) attrs.push(`data-wo-font-ea="${escapeXml(fEa)}"`);
  appendEastAsianLayoutAttrs(findChildByLocal(rPr, "eastAsianLayout"), attrs);
  const kernVal = getAttrByLocal(findChildByLocal(rPr, "kern"), "val");
  if (kernVal) attrs.push(`data-wo-kern-half-pt="${escapeXml(kernVal)}"`);
  const uEl = findChildByLocal(rPr, "u");
  const uVal = getAttrByLocal(uEl, "val");
  if (uEl && uVal && uVal !== "none") attrs.push(`data-wo-u-kind="${escapeXml(uVal)}"`);
  if (isWordBoolOn(findChildByLocal(rPr, "dstrike"))) attrs.push(`data-wo-dstrike="1"`);
  if (resolveShadingFillHex(findChildByLocal(rPr, "shd"), ctx) && !findChildByLocal(rPr, "highlight")) {
    attrs.push(`data-wo-char-shading="1"`);
  }
  const bdrEl = findChildByLocal(rPr, "bdr");
  if (bdrEl && getAttrByLocal(bdrEl, "val") !== "none") attrs.push(`data-wo-char-border="1"`);
  const wScale = getAttrByLocal(findChildByLocal(rPr, "w"), "val");
  if (wScale && wScale !== "100") attrs.push(`data-wo-char-scale="${escapeXml(wScale)}"`);
  const rPrChange = findChildByLocal(rPr, "rPrChange");
  if (rPrChange) {
    const revAuthor = escapeXml(getAttrByLocal(rPrChange, "author") ?? (isEnglishLocale() ? "Reviewer" : "审阅者"));
    const revDate = escapeXml(getAttrByLocal(rPrChange, "date") ?? "");
    attrs.push(`class="wo-rev-fmt"`, `data-wo-rev-fmt="1"`, `data-rev-author="${revAuthor}"`, `data-rev-time="${revDate}"`);
  }
  return attrs.length > 0 ? ` ${attrs.join(" ")}` : "";
}

export function convertXmlRunToHtml(
  runEl: LiteElement,
  ctx: DocxImportContext,
  baseHalfPt = 21,
  isBaseBold = false
): { html: string; breakMarker: string | null } {
  const rPr = findChildByLocal(runEl, "rPr");
  const symbolFont = resolveRunSymbolFont(rPr);
  const { html: rawInner, breakMarker, symExtraAttrs } = extractRunAtomPieces(runEl, ctx, symbolFont, Boolean(rPr), baseHalfPt, isBaseBold);
  if (!rawInner) return { html: "", breakMarker };
  if (!rPr) return { html: rawInner, breakMarker };
  const { styles, vertAlign } = extractRunCssDeclarations(rPr, ctx, baseHalfPt, isBaseBold);
  const dataAttrs = buildRunDataAttrs(rPr, ctx, symExtraAttrs);
  let wrapped = styles.length > 0 || Boolean(dataAttrs)
    ? `<span${dataAttrs}${styles.length > 0 ? ` style="${styles.join(";")}"` : ""}>${rawInner}</span>`
    : rawInner;
  if (vertAlign === "superscript" && !rawInner.startsWith("<sup")) wrapped = `<sup>${wrapped}</sup>`;
  else if (vertAlign === "subscript") wrapped = `<sub>${wrapped}</sub>`;
  return { html: wrapped, breakMarker };
}

function wrapSegmentsWithHtmlFactory(
  rawSegments: readonly InlineContainerSegment[],
  wrapHtml: (innerHtml: string) => string
): InlineContainerSegment[] {
  let wrappedCount = 0;
  const out = rawSegments.map((seg) => {
    if (!seg.html) return seg;
    wrappedCount += 1;
    return { ...seg, html: wrapHtml(seg.html) };
  });
  if (wrappedCount === 0 && rawSegments.length === 0) {
    return [{ html: wrapHtml("") }];
  }
  return out;
}

function resolveSdtControlKindAndMetaAttrs(sdtPr: LiteElement | undefined): { kind: string; extraAttrs: string[] } {
  const extraAttrs: string[] = [];
  const dropEl = findChildByLocal(sdtPr, "dropDownList") ?? findChildByLocal(sdtPr, "comboBox");
  if (dropEl) {
    const items = findDescendantsByLocal(dropEl, "listItem")
      .map((item) => getAttrByLocal(item, "displayText") ?? getAttrByLocal(item, "value") ?? "")
      .filter(Boolean);
    if (items.length > 0) extraAttrs.push(`data-wo-cc-options="${escapeXml(items.join("|"))}"`);
    return { kind: dropEl.localName === "comboBox" ? "comboBox" : "dropDownList", extraAttrs };
  }
  const cbEl = findChildByLocal(sdtPr, "checkbox");
  if (cbEl) {
    const checkedVal = getAttrByLocal(findChildByLocal(cbEl, "checked"), "val") ?? "0";
    extraAttrs.push(`data-wo-cc-checked="${checkedVal === "1" || checkedVal === "true" ? "1" : "0"}"`);
    return { kind: "checkbox", extraAttrs };
  }
  const dateEl = findChildByLocal(sdtPr, "date");
  if (dateEl) {
    const fullDate = getAttrByLocal(dateEl, "fullDate") ?? "";
    const dateFmt = getAttrByLocal(findChildByLocal(dateEl, "dateFormat"), "val") ?? "";
    if (fullDate) extraAttrs.push(`data-wo-cc-date="${escapeXml(fullDate)}"`);
    if (dateFmt) extraAttrs.push(`data-wo-cc-date-fmt="${escapeXml(dateFmt)}"`);
    return { kind: "date", extraAttrs };
  }
  if (findChildByLocal(sdtPr, "text")) return { kind: "plainText", extraAttrs };
  return { kind: "richText", extraAttrs };
}

function convertSdtNodeToSegments(
  el: LiteElement,
  ctx: DocxImportContext,
  outerScopes: { commentIds: ReadonlySet<number>; bookmarkIds: ReadonlySet<string> }
): InlineContainerSegment[] {
  const sdtPr = findChildByLocal(el, "sdtPr");
  const tagVal = getAttrByLocal(findChildByLocal(sdtPr, "tag"), "val");
  const aliasVal = getAttrByLocal(findChildByLocal(sdtPr, "alias"), "val");
  const lockVal = getAttrByLocal(findChildByLocal(sdtPr, "lock"), "val") ?? "";
  const isEditLocked = lockVal === "sdtContentLocked" || lockVal === "contentLocked";
  const ctrlMeta = resolveSdtControlKindAndMetaAttrs(sdtPr);
  const ccKind = escapeXml(ctrlMeta.kind !== "richText" ? ctrlMeta.kind : (tagVal ?? "richText"));
  const ccTitle = escapeXml(aliasVal ?? ccKind);
  const dataBinding = findChildByLocal(sdtPr, "dataBinding");
  const xpath = getAttrByLocal(dataBinding, "xpath");
  const storeId = getAttrByLocal(dataBinding, "storeItemID");
  const pfx = getAttrByLocal(dataBinding, "prefixMappings");
  const sdtContent = findChildByLocal(el, "sdtContent");
  const sub = sdtContent ? convertInlineContainerToSegments(sdtContent, ctx, 21, false, outerScopes) : { segments: [] };
  const combinedHtml = sub.segments.map((seg) => seg.html).join("");
  let fallbackVal = "";
  if (!combinedHtml.trim() && xpath) {
    const part = storeId ? ctx.customXmlPartsByItemId.get(storeId.toUpperCase()) : ctx.customXmlParts[0];
    if (part) fallbackVal = escapeXml(evaluateSimpleXPath(part.xmlContent, xpath) ?? "");
  }
  const attrs: string[] = [`data-wo-cc="${ccKind}"`, `data-wo-cc-title="${ccTitle}"`, ...ctrlMeta.extraAttrs];
  if (tagVal) attrs.push(`data-wo-cc-tag="${escapeXml(tagVal)}"`);
  if (isEditLocked) attrs.push(`data-wo-lock-edit="1"`, `contenteditable="false"`);
  if (xpath) attrs.push(`data-wo-binding-xpath="${escapeXml(xpath)}"`);
  if (storeId) attrs.push(`data-wo-binding-store-id="${escapeXml(storeId)}"`);
  if (pfx) attrs.push(`data-wo-binding-prefix="${escapeXml(pfx)}"`);
  const wrapSdt = (inner: string): string => `<span ${attrs.join(" ")} style="padding:1px 6px;border:1px dashed #60a5fa;border-radius:3px;">${inner}</span>`;
  if (fallbackVal && sub.segments.every((seg) => !seg.html)) {
    return [{ html: wrapSdt(fallbackVal) }, ...sub.segments.filter((seg) => !seg.html)];
  }
  return wrapSegmentsWithHtmlFactory(sub.segments, wrapSdt);
}

function wrapRefFieldResultAvoidNestedAnchor(
  innerHtml: string,
  targetBm: string,
  refMode: string,
  instr: string
): string {
  const refAttrs = `data-wo-ref-target="${targetBm}" data-wo-ref-mode="${refMode}" data-wo-field-code="${escapeXml(instr)}"`;
  if (/<a\s/i.test(innerHtml)) {
    return innerHtml.replace(/<a\s/i, `<a ${refAttrs} `);
  }
  return `<a href="#${targetBm}" ${refAttrs} style="color:#2563eb;text-decoration:none;">${innerHtml || escapeXml(instr)}</a>`;
}

function convertHyperlinkOrFieldToSegments(
  el: LiteElement,
  ctx: DocxImportContext,
  outerScopes: { commentIds: ReadonlySet<number>; bookmarkIds: ReadonlySet<string> }
): InlineContainerSegment[] {
  if (el.localName === "hyperlink") {
    const relId = getAttrByLocal(el, "id");
    const anchor = getAttrByLocal(el, "anchor");
    const tooltip = getAttrByLocal(el, "tooltip");
    const rawHref = relId ? (ctx.relsById.get(relId)?.target ?? "#") : anchor ? `#${anchor}` : "#";
    const safeHref = sanitizeImportedDocxHref(rawHref);
    const titleAttr = tooltip ? ` title="${escapeXml(tooltip)}"` : "";
    const sub = convertInlineContainerToSegments(el, ctx, 21, false, outerScopes);
    return wrapSegmentsWithHtmlFactory(
      sub.segments,
      (inner) => `<a href="${escapeXml(safeHref)}"${titleAttr} style="color:#2563eb;text-decoration:underline;">${inner}</a>`
    );
  }
  if (el.localName === "fldSimple") {
    const instr = (getAttrByLocal(el, "instr") ?? "").trim();
    if (/^NEXT\b/i.test(instr)) {
      return [{ html: `<span contenteditable="false" data-wo-merge-next="1" style="padding:0 3px;background:#f1f5f9;border-radius:2px;">«Next Record»</span>` }];
    }
    const mergeMatch = instr.match(/MERGEFIELD\s+"?([^"\s\\]+)"?/i);
    if (mergeMatch) {
      const fName = escapeXml(mergeMatch[1]);
      return [{ html: `<span contenteditable="false" data-wo-merge-field="${fName}">«${fName}»</span>` }];
    }
    const sub = convertInlineContainerToSegments(el, ctx, 21, false, outerScopes);
    const refMatch = instr.match(/^(REF|PAGEREF)\s+"?([^"\s\\]+)"?([\s\S]*)$/i);
    if (refMatch && /\\h\b/i.test(refMatch[3] ?? "")) {
      const targetBm = escapeXml(refMatch[2] ?? "");
      const refMode = refMatch[1]!.toUpperCase() === "PAGEREF" ? "pageNumber" : "fullCaption";
      return wrapSegmentsWithHtmlFactory(sub.segments, (inner) => wrapRefFieldResultAvoidNestedAnchor(inner, targetBm, refMode, instr));
    }
    if (instr) {
      return wrapSegmentsWithHtmlFactory(sub.segments, (inner) => `<span data-wo-field-code="${escapeXml(instr)}">${inner || escapeXml(instr)}</span>`);
    }
    return sub.segments;
  }
  if (el.localName === "sdt") {
    return convertSdtNodeToSegments(el, ctx, outerScopes);
  }
  return [];
}

function convertRevisionElementToSegments(
  childEl: LiteElement,
  ctx: DocxImportContext,
  baseHalfPt: number,
  isBaseBold: boolean,
  outerScopes: { commentIds: ReadonlySet<number>; bookmarkIds: ReadonlySet<string> }
): { segments: InlineContainerSegment[]; breakMarkers: string[] } {
  const loc = childEl.localName;
  const isInsertion = loc === "ins" || loc === "moveTo";
  const revTag = isInsertion ? "ins" : "del";
  const moveCls = loc === "moveFrom" ? " wo-rev-move-from" : loc === "moveTo" ? " wo-rev-move-to" : "";
  const cls = `${isInsertion ? "wo-rev-ins" : "wo-rev-del"}${moveCls}`;
  const revKindAttr = loc === "moveFrom" || loc === "moveTo" ? ` data-wo-rev-kind="${loc}"` : "";
  const revId = escapeXml(getAttrByLocal(childEl, "id") ?? "1");
  const author = escapeXml(getAttrByLocal(childEl, "author") ?? (isEnglishLocale() ? "Reviewer" : "审阅者"));
  const dateStr = escapeXml(getAttrByLocal(childEl, "date") ?? "");
  const inner = convertInlineContainerToSegments(childEl, ctx, baseHalfPt, isBaseBold, outerScopes);
  return {
    segments: wrapSegmentsWithHtmlFactory(
      inner.segments,
      (pieceHtml) => `<${revTag} class="${cls}"${revKindAttr} data-rev-id="docx-${revId}" data-rev-author="${author}" data-rev-time="${dateStr}">${pieceHtml}</${revTag}>`
    ),
    breakMarkers: inner.breakMarkers
  };
}

function convertSpecialChildElToSegments(
  childEl: LiteElement,
  ctx: DocxImportContext,
  baseHalfPt: number,
  isBaseBold: boolean,
  outerScopes: { commentIds: ReadonlySet<number>; bookmarkIds: ReadonlySet<string> }
): { segments: InlineContainerSegment[]; breakMarkers: string[] } {
  const loc = childEl.localName;
  if (loc === "ins" || loc === "del" || loc === "moveFrom" || loc === "moveTo") {
    return convertRevisionElementToSegments(childEl, ctx, baseHalfPt, isBaseBold, outerScopes);
  }
  if (loc === "smartTag") {
    return convertInlineContainerToSegments(childEl, ctx, baseHalfPt, isBaseBold, outerScopes);
  }
  if (loc === "permStart") {
    const permId = escapeXml(getAttrByLocal(childEl, "id") ?? "0");
    const edGroup = escapeXml(getAttrByLocal(childEl, "edGroup") ?? "");
    const edUser = escapeXml(getAttrByLocal(childEl, "ed") ?? "");
    const groupAttr = edGroup ? ` data-wo-perm-group="${edGroup}"` : "";
    const userAttr = edUser ? ` data-wo-perm-user="${edUser}"` : "";
    return { segments: [{ html: `<span data-wo-perm-start="${permId}"${groupAttr}${userAttr}></span>` }], breakMarkers: [] };
  }
  if (loc === "permEnd") {
    const permId = escapeXml(getAttrByLocal(childEl, "id") ?? "0");
    return { segments: [{ html: `<span data-wo-perm-end="${permId}"></span>` }], breakMarkers: [] };
  }
  if (loc === "hyperlink" || loc === "fldSimple" || loc === "sdt") {
    return { segments: convertHyperlinkOrFieldToSegments(childEl, ctx, outerScopes), breakMarkers: [] };
  }
  if (loc === "object") {
    return { segments: [{ html: convertObjectNodeToHtml(childEl, ctx) }], breakMarkers: [] };
  }
  return { segments: [], breakMarkers: [] };
}

function convertXmlRubyToHtml(
  rubyEl: LiteElement,
  ctx: DocxImportContext,
  baseHalfPt: number,
  isBaseBold: boolean
): string {
  const rubyPr = findChildByLocal(rubyEl, "rubyPr");
  const alignVal = getAttrByLocal(findChildByLocal(rubyPr, "rubyAlign"), "val") ?? "distributeSpace";
  const hpsVal = getAttrByLocal(findChildByLocal(rubyPr, "hps"), "val") ?? "10";
  const raiseVal = getAttrByLocal(findChildByLocal(rubyPr, "hpsRaise"), "val") ?? "18";
  const baseEl = findChildByLocal(rubyEl, "rubyBase");
  const rtEl = findChildByLocal(rubyEl, "rt");
  const baseHtml = baseEl ? convertInlineContainerToHtml(baseEl, ctx, baseHalfPt, isBaseBold).html : "";
  const rtHtml = rtEl ? convertInlineContainerToHtml(rtEl, ctx, Number.parseInt(hpsVal, 10), false).html : "";
  const rubyAlignCss = alignVal === "left" ? "start" : alignVal === "right" ? "end" : alignVal === "center" ? "center" : "space-between";
  const rtStyle = `font-size:${Number.parseInt(hpsVal, 10) / 2}pt;line-height:1;color:#1e293b;`;
  return `<ruby class="wo-ruby-phonetic" data-wo-ruby="1" data-wo-ruby-align="${escapeXml(alignVal)}" data-wo-ruby-hps="${escapeXml(hpsVal)}" data-wo-ruby-raise="${escapeXml(raiseVal)}" style="ruby-align:${rubyAlignCss};display:inline-ruby;">${baseHtml}<rp>(</rp><rt style="${rtStyle}">${rtHtml}</rt><rp>)</rp></ruby>`;
}

function getActiveSinkOfTracker(tracker: InlineRangeTracker): string[] {
  return tracker.spanStack.length > 0 ? tracker.spanStack[tracker.spanStack.length - 1]!.buffer : tracker.inlineParts;
}

function dispatchContainerChildNode(
  childEl: LiteElement,
  ctx: DocxImportContext,
  baseHalfPt: number,
  isBaseBold: boolean,
  tracker: InlineRangeTracker,
  breakMarkers: string[]
): void {
  const loc = childEl.localName;
  if (loc === "r") {
    const cmRef = findChildByLocal(childEl, "commentReference");
    if (cmRef && tracker.closedRangeComments.has(Number.parseInt(getAttrByLocal(cmRef, "id") ?? "-1", 10))) return;
    const res = convertXmlRunToHtml(childEl, ctx, baseHalfPt, isBaseBold);
    if (res.html) getActiveSinkOfTracker(tracker).push(res.html);
    if (res.breakMarker) breakMarkers.push(res.breakMarker);
    return;
  }
  if (loc === "ruby") {
    getActiveSinkOfTracker(tracker).push(convertXmlRubyToHtml(childEl, ctx, baseHalfPt, isBaseBold));
    return;
  }
  if (loc === "oMath" || loc === "oMathPara") {
    const recoveredLatex = serializeOmmlAstToLatex(parseOmmlXmlToAst(childEl));
    getActiveSinkOfTracker(tracker).push(buildInteractiveOmathNodeHtml(recoveredLatex || "x", "professional", loc === "oMathPara"));
    return;
  }
  const outerScopes = collectCombinedOpenScopes(tracker);
  const special = convertSpecialChildElToSegments(childEl, ctx, baseHalfPt, isBaseBold, outerScopes);
  for (const seg of special.segments) {
    if (seg.html) getActiveSinkOfTracker(tracker).push(seg.html);
    if (seg.closeCommentRawId !== undefined) {
      closeCommentFrameInTracker(tracker, seg.closeCommentRawId, ctx);
    }
    if (seg.closeBookmarkId !== undefined) {
      closeBookmarkFrameInTracker(tracker, seg.closeBookmarkId, ctx);
    }
  }
  if (special.breakMarkers.length > 0) breakMarkers.push(...special.breakMarkers);
}

function handleRangeBoundaryNode(childEl: LiteElement, tracker: InlineRangeTracker, ctx: DocxImportContext): boolean {
  const loc = childEl.localName;
  if (loc === "bookmarkStart") {
    const bmName = getAttrByLocal(childEl, "name") ?? "";
    if (!bmName || bmName === "_GoBack") return true;
    tracker.spanStack.push({
      kind: "bookmark",
      bmId: getAttrByLocal(childEl, "id") ?? "",
      bmName,
      buffer: []
    });
    return true;
  }
  if (loc === "bookmarkEnd") {
    closeBookmarkFrameInTracker(tracker, getAttrByLocal(childEl, "id") ?? "", ctx);
    return true;
  }
  if (loc === "commentRangeStart") {
    const rawId = getAttrByLocal(childEl, "id") ?? "-1";
    const cmId = Number.parseInt(rawId, 10);
    if (ctx.commentsById.get(cmId)?.isReplyChild) {
      tracker.closedRangeComments.add(cmId);
      return true;
    }
    tracker.spanStack.push({ kind: "comment", idKey: rawId, commentId: cmId, buffer: [] });
    return true;
  }
  if (loc === "commentRangeEnd") {
    closeCommentFrameInTracker(tracker, getAttrByLocal(childEl, "id") ?? "-1", ctx);
    return true;
  }
  return false;
}

function flushUnclosedParagraphFrames(tracker: InlineRangeTracker, ctx: DocxImportContext): void {
  const persist = getDocxCommentImportState(ctx);
  const nextOpenComments: Array<{ idKey: string; commentId: number }> = [];
  for (const frame of tracker.spanStack) {
    if (frame.kind === "comment" && frame.commentId !== undefined) {
      nextOpenComments.push({ idKey: frame.idKey ?? String(frame.commentId), commentId: frame.commentId });
      persist.spanContinuationIds.add(frame.commentId);
      persist.closedCommentIds.add(frame.commentId);
    }
  }
  for (let i = tracker.spanStack.length - 1; i >= 0; i -= 1) {
    const frame = tracker.spanStack[i]!;
    const parentSink = i > 0 ? tracker.spanStack[i - 1]!.buffer : tracker.inlineParts;
    if (frame.kind === "bookmark") {
      parentSink.push(frame.bmName ? wrapBookmarkSpanHtml(frame.bmName, frame.buffer.join("")) : frame.buffer.join(""));
    } else {
      const cm = frame.commentId !== undefined ? ctx.commentsById.get(frame.commentId) : undefined;
      if (cm && frame.buffer.length > 0 && frame.commentId !== undefined) {
        parentSink.push(wrapCommentSpanHtml(cm, frame.buffer.join(""), `cm-${frame.commentId}`));
      } else {
        parentSink.push(...frame.buffer);
      }
    }
  }
  persist.openFrames = nextOpenComments;
  tracker.spanStack.length = 0;
}

function convertInlineContainerToSegments(
  containerEl: LiteElement,
  ctx: DocxImportContext,
  baseHalfPt = 21,
  isBaseBold = false,
  outerScopes?: { commentIds: ReadonlySet<number>; bookmarkIds: ReadonlySet<string> }
): { segments: InlineContainerSegment[]; breakMarkers: string[] } {
  const breakMarkers: string[] = [];
  const persist = getDocxCommentImportState(ctx);
  const isParagraphScope = containerEl.localName === "p" && !outerScopes;
  const tracker: InlineRangeTracker = {
    inlineParts: [],
    segments: [],
    spanStack: [],
    closedRangeComments: new Set<number>(persist.closedCommentIds),
    outerOpenCommentIds: outerScopes?.commentIds ?? new Set<number>(),
    outerOpenBookmarkIds: outerScopes?.bookmarkIds ?? new Set<string>()
  };
  if (isParagraphScope && persist.openFrames.length > 0) {
    for (const persisted of persist.openFrames) {
      tracker.spanStack.push({ kind: "comment", idKey: persisted.idKey, commentId: persisted.commentId, buffer: [] });
    }
  }
  for (const childEl of preprocessComplexFieldsWithStack(containerEl.children)) {
    if (handleRangeBoundaryNode(childEl, tracker, ctx)) continue;
    dispatchContainerChildNode(childEl, ctx, baseHalfPt, isBaseBold, tracker, breakMarkers);
  }
  if (isParagraphScope) {
    flushUnclosedParagraphFrames(tracker, ctx);
  } else {
    for (let i = tracker.spanStack.length - 1; i >= 0; i -= 1) {
      const frame = tracker.spanStack[i]!;
      const parentSink = i > 0 ? tracker.spanStack[i - 1]!.buffer : tracker.inlineParts;
      if (frame.kind === "bookmark" && frame.bmName) parentSink.push(wrapBookmarkSpanHtml(frame.bmName, frame.buffer.join("")));
      else parentSink.push(...frame.buffer);
    }
  }
  const tailHtml = tracker.inlineParts.join("");
  if (tailHtml) tracker.segments.push({ html: tailHtml });
  return { segments: tracker.segments, breakMarkers };
}

export function convertInlineContainerToHtml(
  containerEl: LiteElement,
  ctx: DocxImportContext,
  baseHalfPt = 21,
  isBaseBold = false
): { html: string; breakMarkers: string[] } {
  const res = convertInlineContainerToSegments(containerEl, ctx, baseHalfPt, isBaseBold);
  return { html: res.segments.map((seg) => seg.html).join(""), breakMarkers: res.breakMarkers };
}
