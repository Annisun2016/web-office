import { getLocale, t } from "../i18n";
import {
  MIME_COMMENTS_XML,
  MIME_COMMENT_AUTHORS_XML,
  REL_COMMENT,
  REL_COMMENT_AUTHORS,
  buildCommentAuthorsCatalog,
  buildMasterDeepExtLstXml,
  buildPptxBlipOpticalChildrenXml,
  buildPptxBodyPrXml,
  buildPptxParagraphPropsXml,
  buildSlideCommentsPartXml,
  buildSlideDeepExtLstXml,
  parseCommentAuthorsXml,
  parseMasterDeepExtLst,
  parseOoxmlTextFormattingProps,
  parsePptxBlipOpticalProps,
  parseSlideCommentsPartXml,
  restoreSlideDeepExtLst
} from "./PptxDeepMetadataCodec";
import { getWppSlideMasterConfig, setWppSlideMasterConfig, type WppSlideData, type WppSlideMasterConfig, type WppStageLayer } from "./WppPresentationCanvas";
import { extractEmbeddedMediaTracksFromSlideXml } from "./WppFrontierAnimationAndMediaEngine";
import {
  buildChartGraphicFrameExportXml,
  buildSmartArtGraphicFrameExportXml,
  parseGraphicFrameChartLayer,
  parseGraphicFrameSmartArtLayers,
  type PptxExportExtraXmlPart
} from "./PptxChartAndSmartArtCodec";
import {
  buildPptxExportLayoutPlan,
  buildPptxHlinkClickElementXml,
  buildSlideMasterRelsWithLayoutsXml,
  buildSlideMasterWithLayoutsXml,
  buildStandardSlideLayoutPartXml,
  extractCnvPrHlinkAction,
  mapOoxmlLayoutTypeToWppLayout,
  parseOpcRelsEntries,
  resolvePptxHlinkClickTarget,
  wrapNestedGroupedLayerTree,
  type PptxExportLayoutPlan,
  type PptxRelEntry
} from "./PptxHyperlinkAndLayoutCodec";
import {
  buildPptxSrcRectXml,
  buildPptxThemeMasterContext,
  buildScopedSlideMasterThemeContext,
  parsePptxSrcRectCropPct,
  parseXmlTagExtCxCy,
  parseXmlTagOffXY,
  resolveDrawingMlColorHex,
  resolveMajorOrMinorThemeFont,
  resolvePlaceholderFromChain,
  resolveSlideInheritanceChain,
  resolveSlideMasterConfigFromThemeContext,
  type PptxPlaceholderInheritEntry,
  type PptxSlideInheritanceChain,
  type PptxThemeMasterContext
} from "./PptxThemeAndMasterCodec";
import { resolveWppTableMergeGrid, type WppResolvedTableMergeCell } from "./WppVectorPdfAndShowExtras";
import {
  mapOoxmlPrstToWppPreset,
  mapWppPresetToOoxmlPrst,
  normalizeConnectorEndType,
  parseOoxmlRichParagraphs,
  resolveEffectiveRichParagraphsForText,
  serializeRichParagraphsToOoxmlNodes,
  type WppRichParagraph,
  type WppShapePreset
} from "./WppTableAndShapePresetsCodec";
import { decodeZipArchive, encodeZipStoreArchive, type ZipFileEntryInput } from "./ZipArchiveCodec";

const SCHEMA_ROOT = "http://schemas.openxmlformats.org";
const NS_CT = `${SCHEMA_ROOT}/package/2006/content-types`;
const NS_REL = `${SCHEMA_ROOT}/package/2006/relationships`;
const NS_PML = `${SCHEMA_ROOT}/presentationml/2006/main`;
const NS_DML = `${SCHEMA_ROOT}/drawingml/2006/main`;
const REL_OFFICE_DOC = `${SCHEMA_ROOT}/officeDocument/2006/relationships/officeDocument`;
const REL_SLIDE = `${SCHEMA_ROOT}/officeDocument/2006/relationships/slide`;
const REL_SLIDE_MASTER = `${SCHEMA_ROOT}/officeDocument/2006/relationships/slideMaster`;
const REL_SLIDE_LAYOUT = `${SCHEMA_ROOT}/officeDocument/2006/relationships/slideLayout`;
const REL_NOTES = `${SCHEMA_ROOT}/officeDocument/2006/relationships/notesSlide`;
const REL_NOTES_MASTER = `${SCHEMA_ROOT}/officeDocument/2006/relationships/notesMaster`;
const REL_THEME = `${SCHEMA_ROOT}/officeDocument/2006/relationships/theme`;
const REL_IMAGE = `${SCHEMA_ROOT}/officeDocument/2006/relationships/image`;
const REL_VIDEO = `${SCHEMA_ROOT}/officeDocument/2006/relationships/video`;
const REL_AUDIO = `${SCHEMA_ROOT}/officeDocument/2006/relationships/audio`;
const REL_MEDIA_P14 = "http://schemas.microsoft.com/office/2007/relationships/media";
const MIME_PRES_MAIN = "application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml";
const MIME_SLIDE_XML = "application/vnd.openxmlformats-officedocument.presentationml.slide+xml";
const MIME_SLIDE_MASTER = "application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml";
const MIME_SLIDE_LAYOUT = "application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml";
const MIME_NOTES_XML = "application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml";
const MIME_NOTES_MASTER = "application/vnd.openxmlformats-officedocument.presentationml.notesMaster+xml";
const MIME_THEME_XML = "application/vnd.openxmlformats-officedocument.theme+xml";
const URI_DML_TABLE = `${SCHEMA_ROOT}/drawingml/2006/table`;
const EMU_PER_PX = 9525;

function buildLayerDescrMeta(layer?: WppStageLayer, zIndex?: number): string {
  if (!layer) return "";
  const tokens: string[] = [];
  if (layer.layerId) {
    tokens.push(`wpp-lid:${encodeURIComponent(layer.layerId)}`);
  }
  if (zIndex !== undefined && Number.isFinite(zIndex)) {
    tokens.push(`wpp-z:${zIndex}`);
  }
  if (layer.animationType && layer.animationType !== "none") {
    tokens.push(`wpp-anim:${layer.animationType}:${layer.animationDurationSec ?? 0.6}`);
  }
  if (layer.groupId) tokens.push(`wpp-grp:${layer.groupId}`);
  if (layer.parentGroupStack && layer.parentGroupStack.length > 0) {
    tokens.push(`wpp-grpstack:${layer.parentGroupStack.map((grpItem) => encodeURIComponent(grpItem)).join(",")}`);
  }
  if (layer.recolorHex) tokens.push(`wpp-recol:${layer.recolorHex}`);
  return tokens.join(";");
}

function parseLayerDescrMeta(
  descrRaw: string
): Partial<Pick<WppStageLayer, "layerId" | "animationType" | "animationDurationSec" | "groupId" | "parentGroupStack" | "recolorHex">> {
  const out: Partial<Pick<WppStageLayer, "layerId" | "animationType" | "animationDurationSec" | "groupId" | "parentGroupStack" | "recolorHex">> = {};
  for (const part of descrRaw.split(";")) {
    const animM = part.match(/^wpp-anim:(appear|fadeIn|flyIn|zoomIn)(?::([\d.]+))?$/);
    if (animM) {
      out.animationType = animM[1] as WppStageLayer["animationType"];
      out.animationDurationSec = animM[2] ? Number.parseFloat(animM[2]) : undefined;
    } else if (part.startsWith("wpp-lid:")) {
      const rawId = part.slice(8);
      if (rawId) out.layerId = decodeURIComponent(rawId);
    } else if (part.startsWith("wpp-grp:")) {
      out.groupId = part.slice(8);
    } else if (part.startsWith("wpp-grpstack:")) {
      const stackItems = part.slice(13).split(",").filter(Boolean).map((seg) => decodeURIComponent(seg));
      if (stackItems.length > 0) out.parentGroupStack = stackItems;
    } else if (part.startsWith("wpp-recol:")) {
      out.recolorHex = part.slice(10);
    }
  }
  return out;
}

function sanitizeXml10Characters(rawStr: string): string {
  const chunks: string[] = [];
  for (let i = 0; i < rawStr.length; i += 1) {
    const code = rawStr.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const nextCode = i + 1 < rawStr.length ? rawStr.charCodeAt(i + 1) : 0;
      if (nextCode >= 0xdc00 && nextCode <= 0xdfff) {
        chunks.push(rawStr[i], rawStr[i + 1]);
        i += 1;
      }
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) continue;
    const isIllegalCtrl =
      code <= 0x08 || code === 0x0b || code === 0x0c || (code >= 0x0e && code <= 0x1f) || code === 0xfffe || code === 0xffff;
    if (!isIllegalCtrl) chunks.push(rawStr[i]);
  }
  return chunks.join("");
}

function escapeXmlEntities(rawStr: string): string {
  return sanitizeXml10Characters(rawStr)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function isValidXml10ScalarCodePoint(codePoint: number): boolean {
  if (!Number.isInteger(codePoint) || codePoint < 0 || codePoint > 0x10ffff) return false;
  if (codePoint >= 0xd800 && codePoint <= 0xdfff) return false;
  return codePoint === 0x09 || codePoint === 0x0a || codePoint === 0x0d || codePoint >= 0x20;
}

function unescapeXmlEntities(encoded: string): string {
  return encoded.replace(
    /&(?:#(\d+)|#x([0-9a-fA-F]+)|(quot|apos|lt|gt|amp));/gi,
    (fullMatch, decDigits?: string, hexDigits?: string, namedEntity?: string) => {
      if (decDigits !== undefined) {
        const decCode = Number.parseInt(decDigits, 10);
        return isValidXml10ScalarCodePoint(decCode) ? String.fromCodePoint(decCode) : fullMatch;
      }
      if (hexDigits !== undefined) {
        const hexCode = Number.parseInt(hexDigits, 16);
        return isValidXml10ScalarCodePoint(hexCode) ? String.fromCodePoint(hexCode) : fullMatch;
      }
      const lowerName = (namedEntity ?? "").toLowerCase();
      if (lowerName === "quot") return '"';
      if (lowerName === "apos") return "'";
      if (lowerName === "lt") return "<";
      if (lowerName === "gt") return ">";
      if (lowerName === "amp") return "&";
      return fullMatch;
    }
  );
}

function toUtf8Bytes(xmlText: string): Uint8Array {
  return new TextEncoder().encode(xmlText);
}

function decodeDataUrlToBytes(dataUrl: string): { ext: string; mime: string; bytes: Uint8Array } | null {
  const match = dataUrl.match(/^data:((?:image|video|audio)\/([a-zA-Z0-9+.-]+));base64,([\s\S]+)$/i);
  if (!match) return null;
  const mime = match[1].toLowerCase();
  const subType = match[2].toLowerCase();
  const ext =
    subType === "jpeg"
      ? "jpg"
      : subType === "mpeg"
        ? "mp3"
        : subType === "svg+xml"
          ? "svg"
          : subType === "x-wav"
            ? "wav"
            : subType.replace(/[^a-z0-9]/gi, "") || "bin";
  const binStr = atob(match[3].replace(/\s+/g, ""));
  const bytes = new Uint8Array(binStr.length);
  for (let i = 0; i < binStr.length; i += 1) bytes[i] = binStr.charCodeAt(i);
  return { ext, mime, bytes };
}

const MEDIA_EXT_TO_MIME: Readonly<Record<string, string>> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  svg: "image/svg+xml",
  webp: "image/webp",
  bmp: "image/bmp",
  mp4: "video/mp4",
  webm: "video/webm",
  ogv: "video/ogg",
  mov: "video/quicktime",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  m4a: "audio/mp4",
  aac: "audio/aac"
};

function encodeBytesToDataUrl(bytes: Uint8Array, filePath: string, fallbackMime = "image/png"): string {
  const ext = filePath.split(".").pop()?.toLowerCase() ?? "";
  const mime = MEDIA_EXT_TO_MIME[ext] ?? fallbackMime;
  const chunkParts: string[] = [];
  for (let i = 0; i < bytes.byteLength; i += 4096) {
    const slice = bytes.subarray(i, Math.min(i + 4096, bytes.byteLength));
    let bin = "";
    for (let j = 0; j < slice.byteLength; j += 1) bin += String.fromCharCode(slice[j]);
    chunkParts.push(bin);
  }
  return `data:${mime};base64,${btoa(chunkParts.join(""))}`;
}

function expandShortHexColor(rawHex: string): string {
  const clean = rawHex.trim().replace(/^#/, "").toUpperCase();
  if (/^[0-9A-F]{3}$/.test(clean)) {
    return `${clean[0]}${clean[0]}${clean[1]}${clean[1]}${clean[2]}${clean[2]}`;
  }
  if (/^[0-9A-F]{4}$/.test(clean)) {
    return `${clean[0]}${clean[0]}${clean[1]}${clean[1]}${clean[2]}${clean[2]}${clean[3]}${clean[3]}`;
  }
  return clean;
}

function buildSolidColorXml(rawHex?: string): string {
  if (!rawHex) return "";
  const clean = expandShortHexColor(rawHex);
  if (/^[0-9A-F]{6}$/.test(clean)) return `<a:solidFill><a:srgbClr val="${clean}"/></a:solidFill>`;
  if (/^[0-9A-F]{8}$/.test(clean)) {
    const rgb = clean.slice(0, 6);
    const alphaPct = Math.round((Number.parseInt(clean.slice(6, 8), 16) / 255) * 100000);
    return `<a:solidFill><a:srgbClr val="${rgb}"><a:alpha val="${alphaPct}"/></a:srgbClr></a:solidFill>`;
  }
  return "";
}

function buildXfrmTagXml(
  posEmu: { left: number; top: number; width: number; height: number },
  rotDeg?: number,
  flipX?: boolean,
  flipY?: boolean,
  nsPrefix = "a"
): string {
  const rotAttr = rotDeg ? ` rot="${Math.round(rotDeg * 60000)}"` : "";
  const fhAttr = flipX ? ' flipH="1"' : "";
  const fvAttr = flipY ? ' flipV="1"' : "";
  return `<${nsPrefix}:xfrm${rotAttr}${fhAttr}${fvAttr}><a:off x="${posEmu.left}" y="${posEmu.top}"/><a:ext cx="${posEmu.width}" cy="${posEmu.height}"/></${nsPrefix}:xfrm>`;
}

interface PptxTextShapeStyleOpts {
  isBold?: boolean;
  isItalic?: boolean;
  isUnderline?: boolean;
  isStrikethrough?: boolean;
  hasTextShadow?: boolean;
  fontFamily?: string;
  textAlign?: "left" | "center" | "right";
  justifyMode?: "justify" | "distribute";
  verticalAlign?: "top" | "middle" | "bottom";
  indentLevel?: number;
  lineSpacingRatio?: number;
  textDirection?: "ltr" | "rtl" | "vertical-rl" | "vertical-lr";
  columnCount?: number;
  highlightHex?: string;
  textColor?: string;
  fillHex?: string;
  borderHex?: string;
  preset?: WppShapePreset;
  rawOoxmlPreset?: string;
  richParagraphs?: readonly WppRichParagraph[];
  isShapeBox?: boolean;
  rotationDeg?: number;
  flipX?: boolean;
  flipY?: boolean;
  animDescr?: string;
  placeholderXml?: string;
  cNvPrHlinkXml?: string;
  buildRunHlinkXml?: (hyperlinkUrl: string) => string;
}

function buildPlainShapeParagraphNodesXml(
  paragraphs: readonly string[],
  runLang: string,
  fontSizeHundredthsPt: number,
  styleOpts?: PptxTextShapeStyleOpts
): string {
  const bAttr = styleOpts?.isBold ? ' b="1"' : "";
  const iAttr = styleOpts?.isItalic ? ' i="1"' : "";
  const uAttr = styleOpts?.isUnderline ? ' u="sng"' : "";
  const sAttr = styleOpts?.isStrikethrough ? ' strike="sngStrike"' : "";
  const fillXml = buildSolidColorXml(styleOpts?.textColor);
  const hlClean = styleOpts?.highlightHex ? expandShortHexColor(styleOpts.highlightHex).slice(0, 6) : "";
  const hlXml = hlClean && /^[0-9A-F]{6}$/.test(hlClean) ? `<a:highlight><a:srgbClr val="${hlClean}"/></a:highlight>` : "";
  const fontXml = styleOpts?.fontFamily
    ? `<a:latin typeface="${escapeXmlEntities(styleOpts.fontFamily)}"/><a:ea typeface="${escapeXmlEntities(styleOpts.fontFamily)}"/>`
    : "";
  const shadowXml = styleOpts?.hasTextShadow ? `<a:effectLst><a:outerShdw blurRad="38100" dist="25400"/></a:effectLst>` : "";
  const pPrXml = buildPptxParagraphPropsXml(styleOpts ?? {});
  return paragraphs
    .map(
      (line) =>
        `<a:p>${pPrXml}<a:r><a:rPr lang="${runLang}" sz="${fontSizeHundredthsPt}"${bAttr}${iAttr}${uAttr}${sAttr}>${fillXml}${shadowXml}${hlXml}${fontXml}</a:rPr><a:t>${escapeXmlEntities(line)}</a:t></a:r></a:p>`
    )
    .join("");
}

function buildTextShapeXml(
  shapeId: number,
  shapeName: string,
  posEmu: { left: number; top: number; width: number; height: number },
  paragraphs: string[],
  fontSizeHundredthsPt: number,
  styleOpts?: PptxTextShapeStyleOpts
): string {
  const runLang = getLocale();
  const spFillXml = buildSolidColorXml(styleOpts?.fillHex);
  const bdrInner = buildSolidColorXml(styleOpts?.borderHex);
  const spLnXml = bdrInner ? `<a:ln w="12700">${bdrInner}</a:ln>` : "";
  const prst = mapWppPresetToOoxmlPrst(styleOpts?.preset, styleOpts?.rawOoxmlPreset, false);
  const isStandardPh = Boolean(styleOpts?.placeholderXml && /<p:ph\b/i.test(styleOpts.placeholderXml));
  const txAttr = styleOpts?.isShapeBox || isStandardPh ? "" : ' txBox="1"';
  const nvPrXml = styleOpts?.placeholderXml ? `<p:nvPr>${styleOpts.placeholderXml}</p:nvPr>` : "<p:nvPr/>";
  const descrAttr = styleOpts?.animDescr ? ` descr="${escapeXmlEntities(styleOpts.animDescr)}"` : "";
  const cNvPrXml = styleOpts?.cNvPrHlinkXml
    ? `<p:cNvPr id="${shapeId}" name="${escapeXmlEntities(shapeName)}"${descrAttr}>${styleOpts.cNvPrHlinkXml}</p:cNvPr>`
    : `<p:cNvPr id="${shapeId}" name="${escapeXmlEntities(shapeName)}"${descrAttr}/>`;
  const bodyPrXml = buildPptxBodyPrXml(styleOpts ?? {});
  const paraNodes = styleOpts?.richParagraphs && styleOpts.richParagraphs.length > 0
    ? serializeRichParagraphsToOoxmlNodes(styleOpts.richParagraphs, runLang, fontSizeHundredthsPt, styleOpts, styleOpts.buildRunHlinkXml)
    : buildPlainShapeParagraphNodesXml(paragraphs, runLang, fontSizeHundredthsPt, styleOpts);
  const xfrmXml = buildXfrmTagXml(posEmu, styleOpts?.rotationDeg, styleOpts?.flipX, styleOpts?.flipY);
  return `<p:sp><p:nvSpPr>${cNvPrXml}<p:cNvSpPr${txAttr}/>${nvPrXml}</p:nvSpPr><p:spPr>${xfrmXml}<a:prstGeom prst="${escapeXmlEntities(prst)}"><a:avLst/></a:prstGeom>${spFillXml}${spLnXml}</p:spPr><p:txBody>${bodyPrXml}<a:lstStyle/>${paraNodes}</p:txBody></p:sp>`;
}

function buildConnectorShapeXml(
  shapeId: number,
  shapeName: string,
  posEmu: { left: number; top: number; width: number; height: number },
  layer: WppStageLayer,
  animDescr?: string,
  cNvPrHlinkXml?: string
): string {
  const xfrmXml = buildXfrmTagXml(posEmu, layer.rotationDeg, layer.flipX, layer.flipY);
  const prst = mapWppPresetToOoxmlPrst(layer.shapePreset, layer.rawOoxmlPreset, true);
  const bdrInner = buildSolidColorXml(layer.borderHex ?? "#2563eb");
  const headXml = layer.headEndType && layer.headEndType !== "none" ? `<a:headEnd type="${layer.headEndType}"/>` : "";
  const tailXml = layer.tailEndType && layer.tailEndType !== "none" ? `<a:tailEnd type="${layer.tailEndType}"/>` : "";
  const lnXml = `<a:ln w="19050">${bdrInner}${headXml}${tailXml}</a:ln>`;
  const descrAttr = animDescr ? ` descr="${escapeXmlEntities(animDescr)}"` : "";
  const cNvPrXml = cNvPrHlinkXml
    ? `<p:cNvPr id="${shapeId}" name="${escapeXmlEntities(shapeName)}"${descrAttr}>${cNvPrHlinkXml}</p:cNvPr>`
    : `<p:cNvPr id="${shapeId}" name="${escapeXmlEntities(shapeName)}"${descrAttr}/>`;
  const hasTxt = Boolean(layer.textContent && layer.textContent.trim().length > 0);
  const txBodyXml = hasTxt
    ? `<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>${escapeXmlEntities(layer.textContent ?? "")}</a:t></a:r></a:p></p:txBody>`
    : "";
  return `<p:cxnSp><p:nvCxnSpPr>${cNvPrXml}<p:cNvCxnSpPr/><p:nvPr/></p:nvCxnSpPr><p:spPr>${xfrmXml}<a:prstGeom prst="${escapeXmlEntities(prst)}"><a:avLst/></a:prstGeom>${lnXml}</p:spPr>${txBodyXml}</p:cxnSp>`;
}

function buildTableCellMergeAttrsXml(meta: WppResolvedTableMergeCell | undefined): string {
  if (!meta) return "";
  const attrs: string[] = [];
  if (meta.isAnchor) {
    if (meta.colSpan > 1) attrs.push(`gridSpan="${meta.colSpan}"`);
    if (meta.rowSpan > 1) attrs.push(`rowSpan="${meta.rowSpan}"`);
  } else {
    if (!meta.hMerge && meta.colSpan > 1) attrs.push(`gridSpan="${meta.colSpan}"`);
    if (!meta.vMerge && meta.rowSpan > 1) attrs.push(`rowSpan="${meta.rowSpan}"`);
    if (meta.hMerge) attrs.push('hMerge="1"');
    if (meta.vMerge) attrs.push('vMerge="1"');
  }
  return attrs.length > 0 ? ` ${attrs.join(" ")}` : "";
}

interface PptxExportScaleMetrics {
  sldCx: number;
  sldCy: number;
  emuPerPxX: number;
  emuPerPxY: number;
}

function resolvePptxExportScaleMetrics(masterCfg: Readonly<WppSlideMasterConfig>): PptxExportScaleMetrics {
  const is43 = masterCfg.aspectRatio === "4:3";
  const stageW = is43 ? 720 : 960;
  const stageH = 540;
  const hasMatchingCustom =
    Boolean(masterCfg.sldCxEmu && masterCfg.sldCyEmu) &&
    ((masterCfg.sldCyEmu! / masterCfg.sldCxEmu!) > 0.68) === is43;
  const sldCx = hasMatchingCustom ? Math.round(masterCfg.sldCxEmu!) : 9144000;
  const sldCy = hasMatchingCustom ? Math.round(masterCfg.sldCyEmu!) : (is43 ? 6858000 : 5143500);
  return {
    sldCx,
    sldCy,
    emuPerPxX: sldCx / stageW,
    emuPerPxY: sldCy / stageH
  };
}

function buildTableGridAndRowEmuSizes(
  rows: number,
  cols: number,
  posEmu: { width: number; height: number },
  scale: PptxExportScaleMetrics,
  layer?: WppStageLayer
): { colEmuList: number[]; rowEmuList: number[] } {
  const fallbackColEmu = Math.max(Math.round(scale.emuPerPxX), Math.round(posEmu.width / cols));
  const fallbackRowEmu = Math.max(Math.round(scale.emuPerPxY), Math.round(posEmu.height / rows));
  const colEmuList = Array.from({ length: cols }, (_unused, j) => {
    const customW = layer?.colWidthsPx?.[j];
    return customW !== undefined && Number.isFinite(customW) && customW > 0 ? Math.round(customW * scale.emuPerPxX) : fallbackColEmu;
  });
  const rowEmuList = Array.from({ length: rows }, (_unused, i) => {
    const customH = layer?.rowHeightsPx?.[i];
    return customH !== undefined && Number.isFinite(customH) && customH > 0 ? Math.round(customH * scale.emuPerPxY) : fallbackRowEmu;
  });
  return { colEmuList, rowEmuList };
}

function buildStandardTableFrameXml(
  shapeId: number,
  posEmu: { left: number; top: number; width: number; height: number },
  matrix: string[][],
  scale: PptxExportScaleMetrics,
  layer?: WppStageLayer,
  zIndex?: number
): string {
  const rows = Math.max(1, matrix.length);
  const cols = Math.max(1, matrix[0]?.length ?? 1);
  const { colEmuList, rowEmuList } = buildTableGridAndRowEmuSizes(rows, cols, posEmu, scale, layer);
  const gridCols = colEmuList.map((colW) => `<a:gridCol w="${colW}"/>`).join("");
  const mergeGrid = resolveWppTableMergeGrid(rows, cols, layer?.mergedCells);
  const szAttr = layer?.fontSizePt ? ` sz="${Math.round(layer.fontSizePt * 100)}"` : "";
  const bAttr = layer?.isBold ? ' b="1"' : "";
  const iAttr = layer?.isItalic ? ' i="1"' : "";
  const uAttr = layer?.isUnderline ? ' u="sng"' : "";
  const sAttr = layer?.isStrikethrough ? ' strike="sngStrike"' : "";
  const txtCol = buildSolidColorXml(layer?.textColor);
  const fontXml = layer?.fontFamily ? `<a:latin typeface="${escapeXmlEntities(layer.fontFamily)}"/><a:ea typeface="${escapeXmlEntities(layer.fontFamily)}"/>` : "";
  const algn = layer?.textAlign === "center" ? ' algn="ctr"' : layer?.textAlign === "right" ? ' algn="r"' : layer?.textAlign === "left" ? ' algn="l"' : "";
  const pPrXml = algn ? `<a:pPr${algn}/>` : "";
  const tcFill = buildSolidColorXml(layer?.fillHex);
  const bdrCol = buildSolidColorXml(layer?.borderHex);
  const tcBdr = bdrCol ? `<a:lnL w="12700">${bdrCol}</a:lnL><a:lnR w="12700">${bdrCol}</a:lnR><a:lnT w="12700">${bdrCol}</a:lnT><a:lnB w="12700">${bdrCol}</a:lnB>` : "";
  const tcPrXml = tcFill || tcBdr ? `<a:tcPr>${tcBdr}${tcFill}</a:tcPr>` : "<a:tcPr/>";
  const metaStr = buildLayerDescrMeta(layer, zIndex);
  const animDescr = metaStr ? ` descr="${escapeXmlEntities(metaStr)}"` : "";
  const xfrmXml = buildXfrmTagXml(posEmu, layer?.rotationDeg, layer?.flipX, layer?.flipY).replace(/^<a:xfrm/, "<p:xfrm").replace(/<\/a:xfrm>$/, "</p:xfrm>");
  const trNodes = matrix
    .map((row, i) => {
      const tcNodes = row
        .map((cellVal, j) => {
          const meta = mergeGrid[i]?.[j];
          const tcAttrs = buildTableCellMergeAttrsXml(meta);
          const safeText = meta && !meta.isAnchor ? "" : escapeXmlEntities(cellVal);
          return `<a:tc${tcAttrs}><a:txBody><a:bodyPr/><a:lstStyle/><a:p>${pPrXml}<a:r><a:rPr${szAttr}${bAttr}${iAttr}${uAttr}${sAttr}>${txtCol}${fontXml}</a:rPr><a:t>${safeText}</a:t></a:r></a:p></a:txBody>${tcPrXml}</a:tc>`;
        })
        .join("");
      return `<a:tr h="${rowEmuList[i]}">${tcNodes}</a:tr>`;
    })
    .join("");
  return `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${shapeId}" name="Table ${shapeId}"${animDescr}/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>${xfrmXml}<a:graphic><a:graphicData uri="${URI_DML_TABLE}"><a:tbl><a:tblPr firstRow="1"/><a:tblGrid>${gridCols}</a:tblGrid>${trNodes}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
}

function buildStandardPicNodeXml(
  shapeId: number,
  relId: string,
  posEmu: { left: number; top: number; width: number; height: number },
  customName = `Picture ${shapeId}`,
  layer?: WppStageLayer,
  zIndex?: number,
  cNvPrHlinkXml?: string
): string {
  const xfrmXml = buildXfrmTagXml(posEmu, layer?.rotationDeg, layer?.flipX, layer?.flipY);
  const prst = layer?.shapePreset === "oval" ? "ellipse" : layer?.shapePreset === "roundRect" ? "roundRect" : "rect";
  const spFillXml = buildSolidColorXml(layer?.fillHex);
  const bdrInner = buildSolidColorXml(layer?.borderHex);
  const spLnXml = bdrInner ? `<a:ln w="19050">${bdrInner}</a:ln>` : "";
  const metaStr = buildLayerDescrMeta(layer, zIndex);
  const animDescr = metaStr ? ` descr="${escapeXmlEntities(metaStr)}"` : "";
  const cNvPrXml = cNvPrHlinkXml
    ? `<p:cNvPr id="${shapeId}" name="${escapeXmlEntities(customName)}"${animDescr}>${cNvPrHlinkXml}</p:cNvPr>`
    : `<p:cNvPr id="${shapeId}" name="${escapeXmlEntities(customName)}"${animDescr}/>`;
  const blipChildren = buildPptxBlipOpticalChildrenXml(layer);
  const blipXml = blipChildren ? `<a:blip r:embed="${relId}">${blipChildren}</a:blip>` : `<a:blip r:embed="${relId}"/>`;
  const srcRectXml = buildPptxSrcRectXml(layer?.cropInsetsPct);
  return `<p:pic><p:nvPicPr>${cNvPrXml}<p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill>${blipXml}${srcRectXml}<a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${xfrmXml}<a:prstGeom prst="${prst}"><a:avLst/></a:prstGeom>${spFillXml}${spLnXml}</p:spPr></p:pic>`;
}

interface PptxMediaSinkEntry {
  fileName: string;
  bytes: Uint8Array;
  ext: string;
  mime: string;
}

function appendInkOverlayNodeIfPresent(
  slide: WppSlideData,
  scale: PptxExportScaleMetrics,
  mediaSink: PptxMediaSinkEntry[],
  slideRels: string[],
  nextImgIndex: () => number,
  nextShapeId: () => number,
  nodes: string[]
): void {
  if (!slide.inkDataUrl) return;
  const decodedInk = decodeDataUrlToBytes(slide.inkDataUrl);
  if (!decodedInk) return;
  const inkSeq = nextImgIndex();
  const rId = `rIdImg${inkSeq}`;
  const mName = `ink${inkSeq}.${decodedInk.ext}`;
  mediaSink.push({ fileName: `ppt/media/${mName}`, bytes: decodedInk.bytes, ext: decodedInk.ext, mime: decodedInk.mime });
  slideRels.push(`<Relationship Id="${rId}" Type="${REL_IMAGE}" Target="../media/${mName}"/>`);
  nodes.push(buildStandardPicNodeXml(nextShapeId(), rId, { left: 0, top: 0, width: scale.sldCx, height: scale.sldCy }, "WppInkOverlay"));
}

function buildEmbeddedMediaNvPrXml(
  layer: WppStageLayer,
  mediaSink: PptxMediaSinkEntry[],
  slideRels: string[],
  nextImgIndex: () => number
): string | undefined {
  if ((layer.mediaKind !== "video" && layer.mediaKind !== "audio") || !layer.mediaDataUrl) {
    return undefined;
  }
  const decodedMedia = decodeDataUrlToBytes(layer.mediaDataUrl);
  if (!decodedMedia) return undefined;
  const mediaSeq = nextImgIndex();
  const mediaBase = `${layer.mediaKind}${mediaSeq}.${decodedMedia.ext}`;
  const rIdStd = `rIdMedia${mediaSeq}`;
  const rIdP14 = `rIdMediaP14_${mediaSeq}`;
  const relType = layer.mediaKind === "video" ? REL_VIDEO : REL_AUDIO;
  mediaSink.push({ fileName: `ppt/media/${mediaBase}`, bytes: decodedMedia.bytes, ext: decodedMedia.ext, mime: decodedMedia.mime });
  slideRels.push(
    `<Relationship Id="${rIdStd}" Type="${relType}" Target="../media/${mediaBase}"/>`,
    `<Relationship Id="${rIdP14}" Type="${REL_MEDIA_P14}" Target="../media/${mediaBase}"/>`
  );
  const tagKind = layer.mediaKind === "video" ? "videoFile" : "audioFile";
  return `<a:${tagKind} r:link="${rIdStd}"/><p:extLst><p:ext uri="{DAA4B4D4-6D71-4841-9C94-3DE7FCFB9230}"><p14:media xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main" r:embed="${rIdP14}"/></p:ext></p:extLst>`;
}

interface PptxSlideExportPartsCtx {
  scale: PptxExportScaleMetrics;
  totalSlides: number;
  mediaSink: PptxMediaSinkEntry[];
  extraXmlParts: PptxExportExtraXmlPart[];
  slideRels: string[];
  nextImgIndex: () => number;
  nextChartIndex: () => number;
  nextDiagramIndex: () => number;
  nextHlinkIndex: () => number;
  nextShapeId: () => number;
}

function serializeFreeGraphicOrPicLayer(
  layer: WppStageLayer,
  idx: number,
  shapeId: number,
  posEmu: { left: number; top: number; width: number; height: number },
  animDescr: string | undefined,
  cNvPrHlinkXml: string,
  exportCtx: PptxSlideExportPartsCtx
): string | null {
  if (layer.layerKind === "picture" && layer.imageUrl) {
    const decoded = decodeDataUrlToBytes(layer.imageUrl);
    if (decoded) {
      const imgSeq = exportCtx.nextImgIndex();
      const relId = `rIdImg${imgSeq}`;
      const mediaName = `image${imgSeq}.${decoded.ext}`;
      exportCtx.mediaSink.push({ fileName: `ppt/media/${mediaName}`, bytes: decoded.bytes, ext: decoded.ext, mime: decoded.mime });
      exportCtx.slideRels.push(`<Relationship Id="${relId}" Type="${REL_IMAGE}" Target="../media/${mediaName}"/>`);
      return buildStandardPicNodeXml(shapeId, relId, posEmu, `Picture ${shapeId}`, layer, idx, cNvPrHlinkXml);
    }
  }
  if (layer.layerKind === "table" && layer.tableMatrix) {
    return buildStandardTableFrameXml(shapeId, posEmu, layer.tableMatrix, exportCtx.scale, layer, idx);
  }
  const descrAttr = animDescr ? ` descr="${escapeXmlEntities(animDescr)}"` : "";
  const xfrmXml = buildXfrmTagXml(posEmu, layer.rotationDeg, layer.flipX, layer.flipY);
  if (layer.mediaKind === "chart") {
    return buildChartGraphicFrameExportXml({
      shapeId, posEmu, xfrmXml, descrAttr, hlinkXml: cNvPrHlinkXml, layer,
      slideRels: exportCtx.slideRels, extraParts: exportCtx.extraXmlParts, nextChartIndex: exportCtx.nextChartIndex
    });
  }
  if (layer.smartArtKind === "data" && layer.rawSmartArtParts?.dmXml) {
    return buildSmartArtGraphicFrameExportXml({
      shapeId, xfrmXml, descrAttr, hlinkXml: cNvPrHlinkXml, layer,
      slideRels: exportCtx.slideRels, extraParts: exportCtx.extraXmlParts, nextDiagramIndex: exportCtx.nextDiagramIndex
    });
  }
  return null;
}

function serializeSingleFreeLayer(
  layer: WppStageLayer,
  idx: number,
  exportCtx: PptxSlideExportPartsCtx,
  emittedLayerSpIds?: Map<string, number>
): string {
  const posEmu = {
    left: Math.round(layer.leftPx * exportCtx.scale.emuPerPxX),
    top: Math.round(layer.topPx * exportCtx.scale.emuPerPxY),
    width: Math.round(layer.widthPx * exportCtx.scale.emuPerPxX),
    height: Math.round(layer.heightPx * exportCtx.scale.emuPerPxY)
  };
  const shapeId = exportCtx.nextShapeId();
  emittedLayerSpIds?.set(layer.layerId, shapeId);
  const animDescr = buildLayerDescrMeta(layer, idx) || undefined;
  const cNvPrHlinkXml = buildPptxHlinkClickElementXml(
    layer.actionTarget,
    exportCtx.totalSlides,
    exportCtx.slideRels,
    exportCtx.nextHlinkIndex
  );
  const specialXml = serializeFreeGraphicOrPicLayer(layer, idx, shapeId, posEmu, animDescr, cNvPrHlinkXml, exportCtx);
  if (specialXml !== null) return specialXml;
  if (layer.isConnector) {
    return buildConnectorShapeXml(shapeId, `FreeConnector_${idx + 1}`, posEmu, layer, animDescr, cNvPrHlinkXml);
  }
  const spName = layer.wordArtTypeId
    ? `FreeWordArt_${layer.wordArtTypeId}_${idx + 1}`
    : layer.layerKind === "shape" ? `FreeShape_${idx + 1}` : `FreeLayer_${idx + 1}`;
  const mediaNvPrXml = buildEmbeddedMediaNvPrXml(layer, exportCtx.mediaSink, exportCtx.slideRels, exportCtx.nextImgIndex);
  const effRichParas = resolveEffectiveRichParagraphsForText(layer.richParagraphs, layer.textContent);
  return buildTextShapeXml(shapeId, spName, posEmu, (layer.textContent ?? "").split(/\r?\n/), (layer.fontSizePt ?? 16) * 100, {
    isBold: layer.isBold, isItalic: layer.isItalic, isUnderline: layer.isUnderline, isStrikethrough: layer.isStrikethrough,
    hasTextShadow: layer.hasTextShadow, fontFamily: layer.fontFamily, textAlign: layer.textAlign, justifyMode: layer.justifyMode,
    verticalAlign: layer.verticalAlign, indentLevel: layer.indentLevel, lineSpacingRatio: layer.lineSpacingRatio,
    textDirection: layer.textDirection, columnCount: layer.columnCount, highlightHex: layer.highlightHex,
    textColor: layer.textColor, fillHex: layer.fillHex, borderHex: layer.borderHex, preset: layer.shapePreset,
    rawOoxmlPreset: layer.rawOoxmlPreset, richParagraphs: effRichParas,
    isShapeBox: layer.layerKind === "shape", rotationDeg: layer.rotationDeg, flipX: layer.flipX, flipY: layer.flipY, animDescr,
    placeholderXml: mediaNvPrXml, cNvPrHlinkXml,
    buildRunHlinkXml: (urlStr) => buildPptxHlinkClickElementXml(urlStr, exportCtx.totalSlides, exportCtx.slideRels, exportCtx.nextHlinkIndex)
  });
}

function serializeSlideFreeLayers(
  slide: WppSlideData,
  exportCtx: PptxSlideExportPartsCtx,
  emittedLayerSpIds?: Map<string, number>
): string[] {
  const allLayers = slide.stageLayers ?? [];
  const nodes = wrapNestedGroupedLayerTree(
    allLayers,
    (cand, candIdx) => serializeSingleFreeLayer(cand, candIdx, exportCtx, emittedLayerSpIds),
    exportCtx.scale.emuPerPxX,
    exportCtx.scale.emuPerPxY,
    exportCtx.nextShapeId
  );
  appendInkOverlayNodeIfPresent(
    slide,
    exportCtx.scale,
    exportCtx.mediaSink,
    exportCtx.slideRels,
    exportCtx.nextImgIndex,
    exportCtx.nextShapeId,
    nodes
  );
  return nodes;
}

function buildSlideTransitionXml(slide: WppSlideData): string {
  const attrs: string[] = [];
  if (slide.transitionDurationSec !== undefined && Number.isFinite(slide.transitionDurationSec) && slide.transitionDurationSec > 0) {
    const durMs = Math.max(100, Math.round(slide.transitionDurationSec * 1000));
    const spd = durMs <= 400 ? "fast" : durMs >= 950 ? "slow" : "med";
    attrs.push(`spd="${spd}"`, `dur="${durMs}"`);
  }
  if (slide.advanceAfterSec !== undefined && Number.isFinite(slide.advanceAfterSec) && slide.advanceAfterSec > 0) {
    attrs.push(`advTm="${Math.max(1, Math.round(slide.advanceAfterSec * 1000))}"`);
  }
  const trType = slide.transitionType;
  const hasActiveType = Boolean(trType && trType !== "none");
  if (!hasActiveType && attrs.length === 0) return "";
  const attrSuffix = attrs.length > 0 ? ` ${attrs.join(" ")}` : "";
  if (!hasActiveType) return `<p:transition${attrSuffix}/>`;
  if (trType === "morph") {
    return (
      `<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006">` +
      `<mc:Choice xmlns:p159="http://schemas.microsoft.com/office/powerpoint/2015/09/main" Requires="p159">` +
      `<p:transition${attrSuffix}><p159:morph option="byObject"/></p:transition></mc:Choice>` +
      `<mc:Fallback><p:transition${attrSuffix}><p:fade/></p:transition></mc:Fallback></mc:AlternateContent>`
    );
  }
  const ooxmlTag = trType === "cube" ? "prism" : trType;
  return `<p:transition${attrSuffix}><p:${ooxmlTag}/></p:transition>`;
}

function buildSlideMainPlaceholderShapes(
  slide: WppSlideData,
  bodyPt: number,
  scale: PptxExportScaleMetrics,
  styleOpts: PptxTextShapeStyleOpts,
  nextShapeId: () => number
): string[] {
  const layout = slide.layoutType;
  const hasHeadline = slide.headline.trim().length > 0;
  const hasSubtitle = slide.subtitle.trim().length > 0;
  const hasBullets = slide.bullets.some((bulletItem) => bulletItem.trim().length > 0);
  const shouldKeepTitle = layout === "blank" ? hasHeadline : (hasHeadline || layout !== undefined);
  const shouldKeepSubtitle = layout === "blank" || layout === "titleOnly"
    ? hasSubtitle
    : layout === "title"
      ? true
      : hasSubtitle;
  const shouldKeepContent = hasBullets;
  const padX = Math.round(scale.sldCx * 0.075);
  const safeW = Math.round(scale.sldCx * 0.85);
  const shapes: string[] = [];
  if (shouldKeepTitle) {
    const titlePh = layout === "title" ? '<p:ph type="ctrTitle"/>' : '<p:ph type="title"/>';
    const titleHundredths = slide.titleFontSizePt ? Math.round(slide.titleFontSizePt * 100) : Math.round(bodyPt * 165);
    const titleOpts: PptxTextShapeStyleOpts = {
      ...styleOpts,
      fontFamily: slide.titleFontFamily ?? styleOpts.fontFamily,
      textColor: slide.titleTextColor ?? styleOpts.textColor,
      isBold: slide.titleIsBold ?? styleOpts.isBold,
      isItalic: slide.titleIsItalic ?? styleOpts.isItalic,
      textAlign: slide.titleTextAlign ?? styleOpts.textAlign,
      placeholderXml: titlePh
    };
    shapes.push(buildTextShapeXml(nextShapeId(), "Title 1", { left: padX, top: Math.round(scale.sldCy * 0.089), width: safeW, height: Math.round(scale.sldCy * 0.222) }, [slide.headline], titleHundredths, titleOpts));
  }
  if (shouldKeepSubtitle) {
    shapes.push(buildTextShapeXml(nextShapeId(), "Subtitle 2", { left: padX, top: Math.round(scale.sldCy * 0.321), width: safeW, height: Math.round(scale.sldCy * 0.117) }, [slide.subtitle], Math.round(bodyPt * 100), { ...styleOpts, placeholderXml: '<p:ph type="subTitle" idx="1"/>' }));
  }
  if (shouldKeepContent) {
    const bodyRich = resolveEffectiveRichParagraphsForText(slide.bodyRichParagraphs, slide.bullets.join("\n"));
    shapes.push(buildTextShapeXml(nextShapeId(), "Content 3", { left: padX, top: Math.round(scale.sldCy * 0.447), width: safeW, height: Math.round(scale.sldCy * 0.476) }, slide.bullets, Math.round(bodyPt * 100), { ...styleOpts, richParagraphs: bodyRich, placeholderXml: '<p:ph type="body" idx="1"/>' }));
  }
  return shapes;
}

function resolveOoxmlAnimPresetId(animationType?: string): number {
  if (animationType === "fadeIn") return 10;
  if (animationType === "flyIn") return 2;
  if (animationType === "zoomIn") return 23;
  return 1;
}

function buildStandardSlideTimingXml(
  slide: WppSlideData,
  baseSpIdStart: number,
  emittedLayerSpIds?: ReadonlyMap<string, number>
): string {
  const animLayers = (slide.stageLayers ?? [])
    .map((layer, idx) => ({ layer, spId: emittedLayerSpIds?.get(layer.layerId) ?? (baseSpIdStart + idx) }))
    .filter((item) => item.layer.animationType && item.layer.animationType !== "none");
  if (animLayers.length === 0) return "";
  let ctnId = 3;
  const effectNodes = animLayers.map(({ layer, spId }) => {
    const outerId = ctnId++;
    const innerId = ctnId++;
    const trigRaw = (layer as { animationTrigger?: string }).animationTrigger ?? "onClick";
    const nodeType = (trigRaw === "withPrev" || trigRaw === "withPrevious")
      ? "withEffect"
      : (trigRaw === "afterPrev" || trigRaw === "afterPrevious")
        ? "afterEffect"
        : "clickEffect";
    const presetId = resolveOoxmlAnimPresetId(layer.animationType);
    const durMs = Math.max(100, Math.round(((layer as { animationDurationSec?: number }).animationDurationSec ?? 0.5) * 1000));
    const delayMs = Math.max(0, Math.round(((layer as { animationDelaySec?: number }).animationDelaySec ?? 0) * 1000));
    return (
      `<p:par><p:cTn id="${outerId}" presetID="${presetId}" presetClass="entr" fill="hold" nodeType="${nodeType}">` +
      `<p:stCondLst><p:cond delay="${delayMs}"/></p:stCondLst>` +
      `<p:childTnLst><p:set><p:cBhvr><p:cTn id="${innerId}" dur="${durMs}" fill="hold"/>` +
      `<p:tgtEl><p:spTgt spid="${spId}"/></p:tgtEl>` +
      `<p:attrNameLst><p:attrName>style.visibility</p:attrName></p:attrNameLst></p:cBhvr>` +
      `<p:to><p:strVal val="visible"/></p:to></p:set></p:childTnLst></p:cTn></p:par>`
    );
  });
  return `<p:timing><p:tnLst><p:par><p:cTn id="1" dur="indefinite" restart="never" nodeType="tmRoot"><p:childTnLst><p:seq concurrent="1" nextAc="seek"><p:cTn id="2" dur="indefinite" nodeType="mainSeq"><p:childTnLst>${effectNodes.join("")}</p:childTnLst></p:cTn></p:seq></p:childTnLst></p:cTn></p:par></p:tnLst></p:timing>`;
}

function buildSingleSlideXml(
  slide: WppSlideData,
  exportCtx: Omit<PptxSlideExportPartsCtx, "nextShapeId">
): string {
  const master = getWppSlideMasterConfig();
  const bodyPt = slide.bodyFontSizePt ?? master.bodyFontSizePt ?? 16;
  const styleOpts: PptxTextShapeStyleOpts = {
    isBold: slide.isBold, isItalic: slide.isItalic, isUnderline: slide.isUnderline,
    isStrikethrough: slide.isStrikethrough, hasTextShadow: slide.hasTextShadow,
    fontFamily: slide.fontFamily ?? master.fontFamily, textAlign: slide.textAlign,
    justifyMode: slide.justifyMode, verticalAlign: slide.verticalAlign, indentLevel: slide.indentLevel,
    lineSpacingRatio: slide.lineSpacingRatio, textDirection: slide.textDirection,
    columnCount: slide.columnCount, highlightHex: slide.highlightHex,
    textColor: slide.textColor ?? master.textColor,
    buildRunHlinkXml: (urlStr) => buildPptxHlinkClickElementXml(urlStr, exportCtx.totalSlides, exportCtx.slideRels, exportCtx.nextHlinkIndex)
  };
  const bgFillXml = slide.themeBgColor ? buildSolidColorXml(slide.themeBgColor) : "";
  const bgXml = bgFillXml ? `<p:bg><p:bgPr>${bgFillXml}<a:effectLst/></p:bgPr></p:bg>` : "";
  const showAttr = slide.isHidden ? ' show="0"' : "";
  const transTag = buildSlideTransitionXml(slide);
  const extXml = buildSlideDeepExtLstXml(slide);
  let shapeIdSeq = 1;
  const nextShapeId = (): number => { shapeIdSeq += 1; return shapeIdSeq; };
  const mainShapes = buildSlideMainPlaceholderShapes(slide, bodyPt, exportCtx.scale, styleOpts, nextShapeId);
  const freeLayerBaseSpId = shapeIdSeq + 1;
  const emittedLayerSpIds = new Map<string, number>();
  const shapes: string[] = [
    ...mainShapes,
    ...serializeSlideFreeLayers(slide, { ...exportCtx, nextShapeId }, emittedLayerSpIds)
  ];
  const timingXml = buildStandardSlideTimingXml(slide, freeLayerBaseSpId, emittedLayerSpIds);
  const cSldAttr = slide.layoutType ? ` name="layout:${escapeXmlEntities(slide.layoutType)}"` : "";
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld${showAttr} xmlns:a="${NS_DML}" xmlns:r="${SCHEMA_ROOT}/officeDocument/2006/relationships" xmlns:p="${NS_PML}"><p:cSld${cSldAttr}>${bgXml}<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>${shapes.join("")}</p:spTree></p:cSld>${transTag}${timingXml}${extXml}</p:sld>`;
}

function normalizeSixDigitHex(rawHex: string | undefined, fallbackHex: string): string {
  if (!rawHex) return fallbackHex;
  const cleaned = rawHex.trim().replace(/^#/, "").toUpperCase();
  return /^[0-9A-F]{6}$/.test(cleaned) ? cleaned : fallbackHex;
}

function buildOfficeThemePartXml(masterCfg: Readonly<WppSlideMasterConfig>): string {
  const faceName = escapeXmlEntities(masterCfg.fontFamily || "Calibri");
  const dk2Hex = normalizeSixDigitHex(masterCfg.textColor, "44546A");
  const lt2Hex = normalizeSixDigitHex(masterCfg.themeBgColor, "E7E6E6");
  const accent1Hex = normalizeSixDigitHex(masterCfg.accentColor, "4472C4");
  const clrScheme = `<a:clrScheme name="Office"><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="${dk2Hex}"/></a:dk2><a:lt2><a:srgbClr val="${lt2Hex}"/></a:lt2><a:accent1><a:srgbClr val="${accent1Hex}"/></a:accent1><a:accent2><a:srgbClr val="ED7D31"/></a:accent2><a:accent3><a:srgbClr val="A5A5A5"/></a:accent3><a:accent4><a:srgbClr val="FFC000"/></a:accent4><a:accent5><a:srgbClr val="5B9BD5"/></a:accent5><a:accent6><a:srgbClr val="70AD47"/></a:accent6><a:hlink><a:srgbClr val="0563C1"/></a:hlink><a:folHlink><a:srgbClr val="954F72"/></a:folHlink></a:clrScheme>`;
  const fontScheme = `<a:fontScheme name="Office"><a:majorFont><a:latin typeface="${faceName}"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="${faceName}"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme>`;
  const fillLst = `<a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst>`;
  const lnLst = `<a:lnStyleLst><a:ln w="6350"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="12700"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="19050"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst>`;
  const effLst = `<a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>`;
  const bgFillLst = `<a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst>`;
  const fmtScheme = `<a:fmtScheme name="Office">${fillLst}${lnLst}${effLst}${bgFillLst}</a:fmtScheme>`;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><a:theme xmlns:a="${NS_DML}" name="Office Theme"><a:themeElements>${clrScheme}${fontScheme}${fmtScheme}</a:themeElements><a:objectDefaults/><a:extraClrSchemeLst/></a:theme>`;
}

function buildNotesMasterPartXml(): string {
  const clrMap = `<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>`;
  const bodyPh = buildTextShapeXml(2, "Notes Body Placeholder", { left: 685800, top: 4343400, width: 5486400, height: 4114800 }, [""], 1200, {
    placeholderXml: '<p:ph type="body" idx="1"/>'
  });
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:notesMaster xmlns:a="${NS_DML}" xmlns:r="${SCHEMA_ROOT}/officeDocument/2006/relationships" xmlns:p="${NS_PML}"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>${bodyPh}</p:spTree></p:cSld>${clrMap}<p:notesStyle/></p:notesMaster>`;
}

function buildNotesSlideXml(speakerNotes: string): string {
  const noteLines = speakerNotes ? speakerNotes.replace(/\r\n/g, "\n").split("\n") : [""];
  const textShape = buildTextShapeXml(
    2,
    "Notes Placeholder",
    { left: 685800, top: 4343400, width: 7772400, height: 3600000 },
    noteLines,
    1200,
    { placeholderXml: '<p:ph type="body" idx="1"/>' }
  );
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:notes xmlns:a="${NS_DML}" xmlns:r="${SCHEMA_ROOT}/officeDocument/2006/relationships" xmlns:p="${NS_PML}"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>${textShape}</p:spTree></p:cSld></p:notes>`;
}

function appendSlideEntryPartsToZip(
  safeSlides: readonly WppSlideData[],
  scale: PptxExportScaleMetrics,
  layoutPlan: PptxExportLayoutPlan,
  zipEntries: ZipFileEntryInput[],
  mediaSink: PptxMediaSinkEntry[],
  extraXmlParts: PptxExportExtraXmlPart[],
  authorIdByName?: ReadonlyMap<string, number>
): void {
  let imgCounter = 0;
  let chartCounter = 0;
  let diagramCounter = 0;
  safeSlides.forEach((slideItem, idx) => {
    const sNum = idx + 1;
    let hlinkCounter = 0;
    const layoutIdx = layoutPlan.layoutIndexByType.get(slideItem.layoutType ?? "titleAndContent") ?? 1;
    const slideRels = [
      `<Relationship Id="rIdLayout1" Type="${REL_SLIDE_LAYOUT}" Target="../slideLayouts/slideLayout${layoutIdx}.xml"/>`,
      `<Relationship Id="rIdNotes1" Type="${REL_NOTES}" Target="../notesSlides/notesSlide${sNum}.xml"/>`
    ];
    if (slideItem.comments && slideItem.comments.length > 0) {
      slideRels.push(`<Relationship Id="rIdComments1" Type="${REL_COMMENT}" Target="../comments/comment${sNum}.xml"/>`);
      zipEntries.push({
        fileName: `ppt/comments/comment${sNum}.xml`,
        content: toUtf8Bytes(buildSlideCommentsPartXml(slideItem.comments, authorIdByName))
      });
    }
    const slideXml = buildSingleSlideXml(slideItem, {
      scale,
      totalSlides: safeSlides.length,
      mediaSink,
      extraXmlParts,
      slideRels,
      nextImgIndex: () => { imgCounter += 1; return imgCounter; },
      nextChartIndex: () => { chartCounter += 1; return chartCounter; },
      nextDiagramIndex: () => { diagramCounter += 1; return diagramCounter; },
      nextHlinkIndex: () => { hlinkCounter += 1; return hlinkCounter; }
    });
    const sRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${NS_REL}">${slideRels.join("")}</Relationships>`;
    const notesRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${NS_REL}"><Relationship Id="rId1" Type="${REL_SLIDE}" Target="../slides/slide${sNum}.xml"/><Relationship Id="rIdNotesMaster1" Type="${REL_NOTES_MASTER}" Target="../notesMasters/notesMaster1.xml"/></Relationships>`;
    zipEntries.push(
      { fileName: `ppt/slides/slide${sNum}.xml`, content: toUtf8Bytes(slideXml) },
      { fileName: `ppt/slides/_rels/slide${sNum}.xml.rels`, content: toUtf8Bytes(sRelsXml) },
      { fileName: `ppt/notesSlides/notesSlide${sNum}.xml`, content: toUtf8Bytes(buildNotesSlideXml(slideItem.speakerNotes ?? "")) },
      { fileName: `ppt/notesSlides/_rels/notesSlide${sNum}.xml.rels`, content: toUtf8Bytes(notesRelsXml) }
    );
  });
}

function appendMasterAndLayoutPartsToZip(
  masterCfg: Readonly<WppSlideMasterConfig>,
  hasNotesSlides: boolean,
  layoutPlan: PptxExportLayoutPlan,
  zipEntries: ZipFileEntryInput[]
): void {
  const bgFillXml = masterCfg.themeBgColor ? buildSolidColorXml(masterCfg.themeBgColor) : "";
  const masterXml = buildSlideMasterWithLayoutsXml(masterCfg, bgFillXml, layoutPlan);
  const masterRelsXml = buildSlideMasterRelsWithLayoutsXml(layoutPlan, NS_REL, REL_THEME);
  const layoutRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${NS_REL}"><Relationship Id="rIdMaster1" Type="${REL_SLIDE_MASTER}" Target="../slideMasters/slideMaster1.xml"/></Relationships>`;
  zipEntries.push(
    { fileName: "ppt/theme/theme1.xml", content: toUtf8Bytes(buildOfficeThemePartXml(masterCfg)) },
    { fileName: "ppt/slideMasters/slideMaster1.xml", content: toUtf8Bytes(masterXml) },
    { fileName: "ppt/slideMasters/_rels/slideMaster1.xml.rels", content: toUtf8Bytes(masterRelsXml) }
  );
  for (const spec of layoutPlan.specs) {
    zipEntries.push(
      { fileName: `ppt/slideLayouts/slideLayout${spec.layoutIndex}.xml`, content: toUtf8Bytes(buildStandardSlideLayoutPartXml(spec)) },
      { fileName: `ppt/slideLayouts/_rels/slideLayout${spec.layoutIndex}.xml.rels`, content: toUtf8Bytes(layoutRelsXml) }
    );
  }
  if (hasNotesSlides) {
    const notesMasterRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${NS_REL}"><Relationship Id="rIdTheme1" Type="${REL_THEME}" Target="../theme/theme1.xml"/></Relationships>`;
    zipEntries.push(
      { fileName: "ppt/notesMasters/notesMaster1.xml", content: toUtf8Bytes(buildNotesMasterPartXml()) },
      { fileName: "ppt/notesMasters/_rels/notesMaster1.xml.rels", content: toUtf8Bytes(notesMasterRelsXml) }
    );
  }
}

function buildContentTypesXmlForPptx(
  safeSlides: readonly WppSlideData[],
  hasNotesSlides: boolean,
  hasCommentAuthors: boolean,
  layoutPlan: PptxExportLayoutPlan,
  mediaSink: readonly PptxMediaSinkEntry[],
  extraXmlParts: readonly PptxExportExtraXmlPart[]
): string {
  const seenExts = new Set(["rels", "xml", "png", "jpg", "jpeg", "gif", "svg", "webp"]);
  const extraDefaults: string[] = [];
  for (const media of mediaSink) {
    const extLower = media.ext.toLowerCase();
    if (extLower && !seenExts.has(extLower)) {
      seenExts.add(extLower);
      extraDefaults.push(`<Default Extension="${escapeXmlEntities(extLower)}" ContentType="${escapeXmlEntities(media.mime)}"/>`);
    }
  }
  const notesMasterOvr = hasNotesSlides ? `<Override PartName="/ppt/notesMasters/notesMaster1.xml" ContentType="${MIME_NOTES_MASTER}"/>` : "";
  const commentAuthorsOvr = hasCommentAuthors
    ? `<Override PartName="/ppt/commentAuthors.xml" ContentType="${MIME_COMMENT_AUTHORS_XML}"/>`
    : "";
  const layoutOverrides = layoutPlan.specs
    .map((spec) => `<Override PartName="/ppt/slideLayouts/slideLayout${spec.layoutIndex}.xml" ContentType="${MIME_SLIDE_LAYOUT}"/>`)
    .join("");
  const extraPartOverrides = extraXmlParts
    .map((part) => `<Override PartName="/${escapeXmlEntities(part.fileName)}" ContentType="${escapeXmlEntities(part.contentType)}"/>`)
    .join("");
  const masterOverrides = `<Override PartName="/ppt/theme/theme1.xml" ContentType="${MIME_THEME_XML}"/><Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="${MIME_SLIDE_MASTER}"/>${layoutOverrides}${notesMasterOvr}${commentAuthorsOvr}${extraPartOverrides}`;
  const slideOverrides = safeSlides
    .map((sItem, idx) => {
      const cmtOvr = sItem.comments && sItem.comments.length > 0 ? `<Override PartName="/ppt/comments/comment${idx + 1}.xml" ContentType="${MIME_COMMENTS_XML}"/>` : "";
      return `<Override PartName="/ppt/slides/slide${idx + 1}.xml" ContentType="${MIME_SLIDE_XML}"/><Override PartName="/ppt/notesSlides/notesSlide${idx + 1}.xml" ContentType="${MIME_NOTES_XML}"/>${cmtOvr}`;
    })
    .join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="${NS_CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpg" ContentType="image/jpeg"/><Default Extension="jpeg" ContentType="image/jpeg"/><Default Extension="gif" ContentType="image/gif"/><Default Extension="svg" ContentType="image/svg+xml"/><Default Extension="webp" ContentType="image/webp"/>${extraDefaults.join("")}<Override PartName="/ppt/presentation.xml" ContentType="${MIME_PRES_MAIN}"/>${masterOverrides}${slideOverrides}</Types>`;
}

export function exportWppSlidesToPptxBytes(slides: WppSlideData[]): Uint8Array {
  const safeSlides = slides.length > 0 ? slides : [];
  const hasNotesSlides = safeSlides.length > 0;
  const authorsCatalog = buildCommentAuthorsCatalog(safeSlides);
  const hasCommentAuthors = authorsCatalog.authors.length > 0;
  const layoutPlan = buildPptxExportLayoutPlan(safeSlides);
  const mediaSink: PptxMediaSinkEntry[] = [];
  const extraXmlParts: PptxExportExtraXmlPart[] = [];
  const masterCfg = getWppSlideMasterConfig();
  const exportScale = resolvePptxExportScaleMetrics(masterCfg);
  const partEntries: ZipFileEntryInput[] = [];
  appendMasterAndLayoutPartsToZip(masterCfg, hasNotesSlides, layoutPlan, partEntries);
  if (hasCommentAuthors) {
    partEntries.push({ fileName: "ppt/commentAuthors.xml", content: toUtf8Bytes(authorsCatalog.xml) });
  }
  appendSlideEntryPartsToZip(safeSlides, exportScale, layoutPlan, partEntries, mediaSink, extraXmlParts, authorsCatalog.authorIdByName);
  for (const extraPart of extraXmlParts) {
    partEntries.push({ fileName: extraPart.fileName, content: toUtf8Bytes(extraPart.xmlContent) });
  }

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${NS_REL}"><Relationship Id="rId1" Type="${REL_OFFICE_DOC}" Target="ppt/presentation.xml"/></Relationships>`;
  const masterRel = `<Relationship Id="rIdMaster1" Type="${REL_SLIDE_MASTER}" Target="slideMasters/slideMaster1.xml"/><Relationship Id="rIdTheme1" Type="${REL_THEME}" Target="theme/theme1.xml"/>`;
  const notesMasterRel = hasNotesSlides ? `<Relationship Id="rIdNotesMaster1" Type="${REL_NOTES_MASTER}" Target="notesMasters/notesMaster1.xml"/>` : "";
  const commentAuthorsRel = hasCommentAuthors
    ? `<Relationship Id="rIdCommentAuthors" Type="${REL_COMMENT_AUTHORS}" Target="commentAuthors.xml"/>`
    : "";
  const presRels = safeSlides.map((_slide, idx) => `<Relationship Id="rId${idx + 1}" Type="${REL_SLIDE}" Target="slides/slide${idx + 1}.xml"/>`).join("");
  const presRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${NS_REL}">${masterRel}${notesMasterRel}${commentAuthorsRel}${presRels}</Relationships>`;
  const sldMasterIdLst = `<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rIdMaster1"/></p:sldMasterIdLst>`;
  const notesMasterIdLst = hasNotesSlides ? `<p:notesMasterIdLst><p:notesMasterId r:id="rIdNotesMaster1"/></p:notesMasterIdLst>` : "";
  const sldIdLst = safeSlides.map((_slide, idx) => `<p:sldId id="${256 + idx}" r:id="rId${idx + 1}"/>`).join("");
  const presXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:presentation xmlns:a="${NS_DML}" xmlns:r="${SCHEMA_ROOT}/officeDocument/2006/relationships" xmlns:p="${NS_PML}">${sldMasterIdLst}${notesMasterIdLst}<p:sldIdLst>${sldIdLst}</p:sldIdLst><p:sldSz cx="${exportScale.sldCx}" cy="${exportScale.sldCy}"/><p:notesSz cx="6858000" cy="9144000"/>${buildMasterDeepExtLstXml(masterCfg)}</p:presentation>`;
  const contentTypesXml = buildContentTypesXmlForPptx(safeSlides, hasNotesSlides, hasCommentAuthors, layoutPlan, mediaSink, extraXmlParts);

  const zipEntries: ZipFileEntryInput[] = [
    { fileName: "[Content_Types].xml", content: toUtf8Bytes(contentTypesXml) },
    { fileName: "_rels/.rels", content: toUtf8Bytes(rootRelsXml) },
    { fileName: "ppt/presentation.xml", content: toUtf8Bytes(presXml) },
    { fileName: "ppt/_rels/presentation.xml.rels", content: toUtf8Bytes(presRelsXml) },
    ...partEntries
  ];
  for (const media of mediaSink) zipEntries.push({ fileName: media.fileName, content: media.bytes });
  return encodeZipStoreArchive(zipEntries);
}

function extractParagraphStringsIsomorphic(xmlText: string): string[] {
  const paragraphs: string[] = [];
  for (const pMatch of xmlText.matchAll(/<a:p\b[^>]*>([\s\S]*?)<\/a:p>/gi)) {
    const runs = Array.from(pMatch[1].matchAll(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>/gi)).map((tMatch) => unescapeXmlEntities(tMatch[1]));
    const combined = runs.join("").trim();
    if (combined) paragraphs.push(combined);
  }
  return paragraphs;
}

interface PptxGroupTransform {
  gxEmu: number;
  gyEmu: number;
  gcxEmu: number;
  gcyEmu: number;
  chxEmu: number;
  chyEmu: number;
  chcxEmu: number;
  chcyEmu: number;
  rotDeg: number;
  flipX: boolean;
  flipY: boolean;
  groupId: string;
  groupChain: string[];
}

function resolveImportedGroupHierarchy(
  descrMeta: Partial<Pick<WppStageLayer, "groupId" | "parentGroupStack">>,
  grpTransform?: PptxGroupTransform
): { groupId?: string; parentGroupStack?: string[] } {
  if (descrMeta.groupId) {
    return {
      groupId: descrMeta.groupId,
      ...(descrMeta.parentGroupStack && descrMeta.parentGroupStack.length > 0
        ? { parentGroupStack: [...descrMeta.parentGroupStack] }
        : {})
    };
  }
  if (!grpTransform || grpTransform.groupChain.length === 0) return {};
  return {
    groupId: grpTransform.groupChain[0],
    ...(grpTransform.groupChain.length > 1 ? { parentGroupStack: grpTransform.groupChain.slice(1) } : {})
  };
}

function clampBoundedCoordPx(valPx: number): number {
  return Math.max(-1920, Math.min(9600, valPx));
}

function applyGroupTransformToEmuRect(
  localRect: { x: number; y: number; cx: number; cy: number; rotDeg: number; flipX: boolean; flipY: boolean },
  grp: PptxGroupTransform | undefined
): { x: number; y: number; cx: number; cy: number; rotDeg: number; flipX: boolean; flipY: boolean } {
  if (!grp) return localRect;
  const scaleX = grp.chcxEmu > 0 && grp.gcxEmu > 0 ? grp.gcxEmu / grp.chcxEmu : 1;
  const scaleY = grp.chcyEmu > 0 && grp.gcyEmu > 0 ? grp.gcyEmu / grp.chcyEmu : 1;
  const mappedW = localRect.cx * scaleX;
  const mappedH = localRect.cy * scaleY;
  let relLeft = (localRect.x - grp.chxEmu) * scaleX;
  let relTop = (localRect.y - grp.chyEmu) * scaleY;
  if (grp.flipX) relLeft = grp.gcxEmu - relLeft - mappedW;
  if (grp.flipY) relTop = grp.gcyEmu - relTop - mappedH;
  let centerX = grp.gxEmu + relLeft + mappedW / 2;
  let centerY = grp.gyEmu + relTop + mappedH / 2;
  if (grp.rotDeg % 360 !== 0) {
    const grpCenterX = grp.gxEmu + grp.gcxEmu / 2;
    const grpCenterY = grp.gyEmu + grp.gcyEmu / 2;
    const rad = (grp.rotDeg * Math.PI) / 180;
    const dx = centerX - grpCenterX;
    const dy = centerY - grpCenterY;
    centerX = grpCenterX + dx * Math.cos(rad) - dy * Math.sin(rad);
    centerY = grpCenterY + dx * Math.sin(rad) + dy * Math.cos(rad);
  }
  const flipXor = grp.flipX !== grp.flipY;
  const childDirectedRot = flipXor ? -localRect.rotDeg : localRect.rotDeg;
  const totalRot = (((childDirectedRot + grp.rotDeg) % 360) + 360) % 360;
  return {
    x: centerX - mappedW / 2,
    y: centerY - mappedH / 2,
    cx: mappedW,
    cy: mappedH,
    rotDeg: totalRot,
    flipX: localRect.flipX !== grp.flipX,
    flipY: localRect.flipY !== grp.flipY
  };
}

function parseXfrmRectPx(
  xmlChunk: string,
  fallback: { left: number; top: number; w: number; h: number },
  grpTransform?: PptxGroupTransform,
  minExtent: { w: number; h: number } = { w: 48, h: 36 },
  themeCtx?: PptxThemeMasterContext,
  phInherit?: PptxPlaceholderInheritEntry
): {
  leftPx: number;
  topPx: number;
  widthPx: number;
  heightPx: number;
  rotationDeg?: number;
  flipX?: boolean;
  flipY?: boolean;
} {
  const scaleX = themeCtx?.emuPerPxX ?? EMU_PER_PX;
  const scaleY = themeCtx?.emuPerPxY ?? EMU_PER_PX;
  const xfrmTag = xmlChunk.match(/<(?:a|p):xfrm\b([^>]*?)>/i)?.[1] ?? "";
  const rotRaw = Number.parseInt(xfrmTag.match(/\brot="(-?\d+)"/i)?.[1] ?? "0", 10);
  const rawFlipX = /\bflipH="1"|\bflipH="true"/i.test(xfrmTag);
  const rawFlipY = /\bflipV="1"|\bflipV="true"/i.test(xfrmTag);
  const offMatch = parseXmlTagOffXY(xmlChunk, "a:off");
  const extMatch = parseXmlTagExtCxCy(xmlChunk, "a:ext");
  const localEmu = {
    x: offMatch ? offMatch.x : (phInherit?.leftEmu ?? fallback.left * scaleX),
    y: offMatch ? offMatch.y : (phInherit?.topEmu ?? fallback.top * scaleY),
    cx: extMatch ? extMatch.cx : (phInherit?.cxEmu ?? fallback.w * scaleX),
    cy: extMatch ? extMatch.cy : (phInherit?.cyEmu ?? fallback.h * scaleY),
    rotDeg: rotRaw ? Math.round(rotRaw / 60000) : 0,
    flipX: rawFlipX,
    flipY: rawFlipY
  };
  const mapped = applyGroupTransformToEmuRect(localEmu, grpTransform);
  const normRot = ((Math.round(mapped.rotDeg) % 360) + 360) % 360;
  return {
    leftPx: clampBoundedCoordPx(Math.round(mapped.x / scaleX)),
    topPx: clampBoundedCoordPx(Math.round(mapped.y / scaleY)),
    widthPx: Math.max(minExtent.w, Math.round(mapped.cx / scaleX)),
    heightPx: Math.max(minExtent.h, Math.round(mapped.cy / scaleY)),
    rotationDeg: normRot > 0 ? normRot : undefined,
    flipX: mapped.flipX || undefined,
    flipY: mapped.flipY || undefined
  };
}

function parseTableFrameStyleProps(
  frameXml: string,
  themeCtx?: PptxThemeMasterContext,
  clrMap?: Readonly<Record<string, string>>
): Partial<WppStageLayer> {
  const descrAttr = frameXml.match(/<p:cNvPr\b[^>]*\bdescr="([^"]*)"/i)?.[1] ?? "";
  const rPr = frameXml.match(/<a:rPr\b([^>]*?)(?:\/>|>([\s\S]*?)<\/a:rPr>)/i);
  const szMatch = rPr?.[1]?.match(/\bsz="(\d+)"/i);
  const rawFace = rPr?.[2]?.match(/<a:(?:latin|ea)\b[^>]*\btypeface="([^"]+)"/i)?.[1];
  const fontFamily = resolveMajorOrMinorThemeFont(rawFace ? unescapeXmlEntities(rawFace) : undefined, themeCtx);
  const pPrAlgn = frameXml.match(/<a:pPr\b[^>]*\balgn="([^"]+)"/i)?.[1];
  const tcPrBody = frameXml.match(/<a:tcPr\b[^>]*>([\s\S]*?)<\/a:tcPr>/i)?.[1] ?? "";
  const lnBody = tcPrBody.match(/<a:ln[LRTB]\b[^>]*>([\s\S]*?)<\/a:ln[LRTB]>/i)?.[1] ?? "";
  const borderHex = resolveDrawingMlColorHex(lnBody, themeCtx, clrMap);
  const fillHex = resolveDrawingMlColorHex(tcPrBody.replace(/<a:ln[LRTB]\b[\s\S]*?<\/a:ln[LRTB]>/gi, ""), themeCtx, clrMap);
  return {
    ...parseLayerDescrMeta(unescapeXmlEntities(descrAttr)),
    ...(fontFamily ? { fontFamily } : {}),
    fontSizePt: szMatch ? Math.round(Number(szMatch[1]) / 100) : undefined,
    textColor: resolveDrawingMlColorHex(rPr?.[2] ?? "", themeCtx, clrMap),
    isBold: rPr ? /\bb="1"/.test(rPr[1]) : undefined,
    isItalic: rPr ? /\bi="1"/.test(rPr[1]) : undefined,
    isUnderline: rPr ? /\bu="(?!none)[^"]+"/.test(rPr[1]) : undefined,
    isStrikethrough: rPr ? /\bstrike="(?!noStrike)[^"]+"/.test(rPr[1]) : undefined,
    textAlign: pPrAlgn === "ctr" ? "center" : pPrAlgn === "r" ? "right" : pPrAlgn === "l" ? "left" : undefined,
    borderHex,
    fillHex
  };
}

interface ParsedPptxTcMergeAttr {
  gridSpan: number;
  rowSpan: number;
  hMerge: boolean;
  vMerge: boolean;
}

function extractMergedCellsFromPptxTcAttrs(tcAttrGrid: readonly ParsedPptxTcMergeAttr[][]): string[] {
  const rows = tcAttrGrid.length;
  const cols = Math.max(0, ...tcAttrGrid.map((rowItem) => rowItem.length));
  const mergedList: string[] = [];
  for (let i = 0; i < rows; i += 1) {
    for (let j = 0; j < (tcAttrGrid[i]?.length ?? 0); j += 1) {
      const cur = tcAttrGrid[i][j];
      if (cur.hMerge || cur.vMerge) continue;
      let cSpan = Math.max(1, cur.gridSpan);
      let rSpan = Math.max(1, cur.rowSpan);
      if (cSpan === 1) {
        while (j + cSpan < cols && tcAttrGrid[i]?.[j + cSpan]?.hMerge) cSpan += 1;
      }
      if (rSpan === 1) {
        while (i + rSpan < rows && tcAttrGrid[i + rSpan]?.[j]?.vMerge) rSpan += 1;
      }
      if (rSpan > 1 || cSpan > 1) {
        const endR = Math.min(rows - 1, i + rSpan - 1);
        const endC = Math.min(cols - 1, j + cSpan - 1);
        mergedList.push(`${i},${j}:${endR},${endC}`);
      }
    }
  }
  return mergedList;
}

function parsePptxTableRowsAndMergeAttrs(frameXml: string, emuPerPxY = EMU_PER_PX): {
  matrix: string[][];
  rowHeightsPx: number[];
  tcAttrGrid: ParsedPptxTcMergeAttr[][];
} {
  const rowHeightsPx: number[] = [];
  const matrix: string[][] = [];
  const tcAttrGrid: ParsedPptxTcMergeAttr[][] = [];
  for (const trMatch of frameXml.matchAll(/<a:tr\b([^>]*)>([\s\S]*?)<\/a:tr>/gi)) {
    const trH = trMatch[1].match(/\bh="(\d+)"/i)?.[1];
    if (trH) rowHeightsPx.push(Math.max(1, Math.round(Number(trH) / emuPerPxY)));
    const rowCells: string[] = [];
    const rowAttrs: ParsedPptxTcMergeAttr[] = [];
    for (const tcMatch of trMatch[2].matchAll(/<a:tc\b([^>]*?)(?:\/>|>([\s\S]*?)<\/a:tc>)/gi)) {
      const attrRaw = tcMatch[1] ?? "";
      rowCells.push(extractParagraphStringsIsomorphic(tcMatch[2] ?? "").join(" "));
      rowAttrs.push({
        gridSpan: Number(attrRaw.match(/\bgridSpan="(\d+)"/i)?.[1] ?? "1"),
        rowSpan: Number(attrRaw.match(/\browSpan="(\d+)"/i)?.[1] ?? "1"),
        hMerge: /\bhMerge="(?:1|true)"/i.test(attrRaw),
        vMerge: /\bvMerge="(?:1|true)"/i.test(attrRaw)
      });
    }
    if (rowCells.length > 0) {
      matrix.push(rowCells);
      tcAttrGrid.push(rowAttrs);
    }
  }
  return { matrix, rowHeightsPx, tcAttrGrid };
}

function parseGraphicFrameTableNode(
  frameXml: string,
  fallbackSeq: number,
  grpTransform?: PptxGroupTransform,
  themeCtx?: PptxThemeMasterContext,
  clrMap?: Readonly<Record<string, string>>,
  actionTarget?: string
): WppStageLayer | null {
  if (!/<a:tbl\b/i.test(frameXml)) return null;
  const scaleX = themeCtx?.emuPerPxX ?? EMU_PER_PX;
  const scaleY = themeCtx?.emuPerPxY ?? EMU_PER_PX;
  const colWidthsPx = Array.from(frameXml.matchAll(/<a:gridCol\b[^>]*\bw="(\d+)"/gi)).map((colM) =>
    Math.max(1, Math.round(Number(colM[1]) / scaleX))
  );
  const { matrix, rowHeightsPx, tcAttrGrid } = parsePptxTableRowsAndMergeAttrs(frameXml, scaleY);
  if (matrix.length === 0) return null;
  const mergedCells = extractMergedCellsFromPptxTcAttrs(tcAttrGrid);
  const styleProps = parseTableFrameStyleProps(frameXml, themeCtx, clrMap);
  const grpMeta = resolveImportedGroupHierarchy(styleProps, grpTransform);
  return {
    layerId: styleProps.layerId || `imp-tbl-${fallbackSeq}`,
    layerKind: "table",
    ...parseXfrmRectPx(frameXml, { left: 80, top: 260, w: 320, h: 100 }, grpTransform, { w: 48, h: 36 }, themeCtx),
    ...styleProps,
    ...grpMeta,
    ...(actionTarget ? { actionTarget } : {}),
    tableMatrix: matrix,
    ...(colWidthsPx.length > 0 ? { colWidthsPx } : {}),
    ...(rowHeightsPx.length === matrix.length ? { rowHeightsPx } : {}),
    ...(mergedCells.length > 0 ? { mergedCells } : {})
  };
}

function parsePicNodeStyleProps(
  picXml: string,
  themeCtx?: PptxThemeMasterContext,
  clrMap?: Readonly<Record<string, string>>
): Partial<WppStageLayer> {
  const spPrBody = picXml.match(/<p:spPr\b[^>]*>([\s\S]*?)<\/p:spPr>/i)?.[1] ?? "";
  const lnBody = spPrBody.match(/<a:ln\b[^>]*>([\s\S]*?)<\/a:ln>/i)?.[1] ?? "";
  const borderHex = resolveDrawingMlColorHex(lnBody, themeCtx, clrMap);
  const fillHex = resolveDrawingMlColorHex(spPrBody.replace(/<a:ln\b[\s\S]*?<\/a:ln>/gi, ""), themeCtx, clrMap);
  const prstVal = spPrBody.match(/<a:prstGeom\b[^>]*\bprst="([^"]+)"/i)?.[1] ?? "rect";
  const shapePreset: WppStageLayer["shapePreset"] = prstVal === "ellipse" ? "oval" : prstVal === "roundRect" ? "roundRect" : "rect";
  const descrAttr = picXml.match(/<p:cNvPr\b[^>]*\bdescr="([^"]*)"/i)?.[1] ?? "";
  const cropInsetsPct = parsePptxSrcRectCropPct(picXml);
  return {
    shapePreset,
    borderHex,
    fillHex,
    ...(cropInsetsPct ? { cropInsetsPct } : {}),
    ...parsePptxBlipOpticalProps(picXml),
    ...parseLayerDescrMeta(unescapeXmlEntities(descrAttr))
  };
}

function resolveRelativeOpcPath(sourcePartPath: string, rawTarget: string): string {
  const cleanTarget = rawTarget.trim();
  if (!cleanTarget) return "";
  if (cleanTarget.startsWith("/")) return cleanTarget.replace(/^\/+/, "");
  if (cleanTarget.startsWith("ppt/")) return cleanTarget;
  const baseSegments = sourcePartPath.replace(/^\/+/, "").split("/");
  baseSegments.pop();
  for (const seg of cleanTarget.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") baseSegments.pop();
    else baseSegments.push(seg);
  }
  return baseSegments.join("/");
}

function parseSinglePicNode(
  picXml: string,
  fallbackSeq: number,
  slidePath: string,
  slideRelsMap: Map<string, string>,
  relsById: ReadonlyMap<string, PptxRelEntry>,
  slideIdxByPath: ReadonlyMap<string, number>,
  archiveMap: Map<string, Uint8Array>,
  grpTransform?: PptxGroupTransform,
  themeCtx?: PptxThemeMasterContext,
  clrMap?: Readonly<Record<string, string>>
): { inkDataUrl?: string; layer?: WppStageLayer } {
  const picName = picXml.match(/<p:cNvPr\b[^>]*\bname="([^"]*)"/i)?.[1] ?? "";
  const rId = picXml.match(/<a:blip\b[^>]*\br:embed="([^"]+)"/i)?.[1] ?? "";
  const relTarget = slideRelsMap.get(rId) ?? "";
  const archivePath = relTarget ? resolveRelativeOpcPath(slidePath, relTarget) : "";
  const imgBytes = archivePath ? archiveMap.get(archivePath) : undefined;
  if (!imgBytes) return {};
  const dataUrl = encodeBytesToDataUrl(imgBytes, archivePath);
  if (picName === "WppInkOverlay") return { inkDataUrl: dataUrl };
  const styleProps = parsePicNodeStyleProps(picXml, themeCtx, clrMap);
  const grpMeta = resolveImportedGroupHierarchy(styleProps, grpTransform);
  const actionTarget = extractCnvPrHlinkAction(picXml, slidePath, relsById, slideIdxByPath);
  return {
    layer: {
      layerId: styleProps.layerId || `imp-pic-${fallbackSeq}`,
      layerKind: "picture",
      ...parseXfrmRectPx(picXml, { left: 160, top: 200, w: 240, h: 160 }, grpTransform, { w: 48, h: 36 }, themeCtx),
      ...styleProps,
      ...grpMeta,
      ...(actionTarget ? { actionTarget } : {}),
      imageUrl: dataUrl
    }
  };
}

function extractEmbeddedMediaFromShapeXml(
  shapeXml: string,
  slidePath: string,
  slideRelsMap: Map<string, string>,
  archiveMap: Map<string, Uint8Array>
): Partial<Pick<WppStageLayer, "mediaKind" | "mediaDataUrl" | "mediaFileName" | "mediaMimeType">> {
  const videoRId = shapeXml.match(/<a:videoFile\b[^>]*\br:(?:link|embed)="([^"]+)"/i)?.[1];
  const audioRId = shapeXml.match(/<a:audioFile\b[^>]*\br:(?:link|embed)="([^"]+)"/i)?.[1];
  const p14RId = shapeXml.match(/<p14:media\b[^>]*\br:(?:embed|link)="([^"]+)"/i)?.[1];
  const activeRId = videoRId ?? audioRId ?? p14RId;
  if (!activeRId) return {};
  const relTarget = slideRelsMap.get(activeRId) ?? "";
  const archivePath = relTarget ? resolveRelativeOpcPath(slidePath, relTarget) : "";
  const mediaBytes = archivePath ? archiveMap.get(archivePath) : undefined;
  const baseFileName = archivePath.split("/").pop() ?? "";
  const extLower = baseFileName.split(".").pop()?.toLowerCase() ?? "";
  const inferredKind: "video" | "audio" = videoRId
    ? "video"
    : audioRId
      ? "audio"
      : /^(?:mp3|wav|ogg|m4a|aac)$/i.test(extLower)
        ? "audio"
        : "video";
  if (!mediaBytes) return { mediaKind: inferredKind };
  const fallbackMime = inferredKind === "video" ? "video/mp4" : "audio/mpeg";
  const dataUrl = encodeBytesToDataUrl(mediaBytes, archivePath, fallbackMime);
  const mimeType = MEDIA_EXT_TO_MIME[extLower] ?? fallbackMime;
  return {
    mediaKind: inferredKind,
    mediaDataUrl: dataUrl,
    mediaFileName: baseFileName || undefined,
    mediaMimeType: mimeType
  };
}

function extractShapeRunTypographyFields(
  spBody: string,
  themeCtx?: PptxThemeMasterContext,
  clrMap?: Readonly<Record<string, string>>,
  phInherit?: PptxPlaceholderInheritEntry
): Partial<WppStageLayer> {
  const pPrAlgn = spBody.match(/<a:pPr\b[^>]*\balgn="([^"]+)"/i)?.[1];
  const rPr = spBody.match(/<a:rPr\b([^>]*?)(?:\/>|>([\s\S]*?)<\/a:rPr>)/i);
  const colHex = resolveDrawingMlColorHex(rPr?.[2] ?? "", themeCtx, clrMap);
  const szMatch = rPr?.[1]?.match(/\bsz="(\d+)"/i);
  const rawFace = rPr?.[2]?.match(/<a:(?:latin|ea)\b[^>]*\btypeface="([^"]+)"/i)?.[1];
  const fontFamily = resolveMajorOrMinorThemeFont(rawFace ? unescapeXmlEntities(rawFace) : undefined, themeCtx);
  return {
    ...(fontFamily ? { fontFamily } : {}),
    isBold: rPr ? /\bb="1"/.test(rPr[1]) : undefined,
    isItalic: rPr ? /\bi="1"/.test(rPr[1]) : undefined,
    isUnderline: rPr ? /\bu="(?!none)[^"]+"/.test(rPr[1]) : undefined,
    isStrikethrough: rPr ? /\bstrike="(?!noStrike)[^"]+"/.test(rPr[1]) : undefined,
    hasTextShadow: rPr ? /<a:outerShdw\b/i.test(rPr[2] ?? "") : undefined,
    textAlign: pPrAlgn === "ctr" ? "center" : pPrAlgn === "r" ? "right" : pPrAlgn === "l" ? "left" : undefined,
    fontSizePt: szMatch ? Math.round(Number(szMatch[1]) / 100) : phInherit?.fontSizePt,
    textColor: colHex ?? phInherit?.textColorHex
  };
}

function parseFreeBoxShapeToLayer(
  spBody: string,
  nameAttr: string,
  shapeIndex: number,
  paras: string[],
  walkCtx: SpTreeWalkContext,
  grpTransform?: PptxGroupTransform
): WppStageLayer {
  const { slidePath, slideRelsMap, relsById, slideIdxByPath, archiveMap, themeCtx, inheritChain } = walkCtx;
  const clrMap = inheritChain?.clrMap;
  const spPrBody = spBody.match(/<p:spPr\b[^>]*>([\s\S]*?)<\/p:spPr>/i)?.[1] ?? "";
  const lnBody = spPrBody.match(/<a:ln\b[^>]*>([\s\S]*?)<\/a:ln>/i)?.[1] ?? "";
  const borderHex = resolveDrawingMlColorHex(lnBody, themeCtx, clrMap);
  const fillHex = resolveDrawingMlColorHex(spPrBody.replace(/<a:ln\b[\s\S]*?<\/a:ln>/gi, ""), themeCtx, clrMap);
  const prstVal = spBody.match(/<a:prstGeom\b[^>]*\bprst="([^"]+)"/i)?.[1] ?? "rect";
  const mappedPreset = mapOoxmlPrstToWppPreset(prstVal, false);
  const isTxBox = /<p:cNvSpPr\b[^>]*\btxBox="1"/i.test(spBody) && !nameAttr.startsWith("FreeShape_");
  const waMatch = nameAttr.match(/^FreeWordArt_(\d+)_/);
  const descrAttr = spBody.match(/<p:cNvPr\b[^>]*\bdescr="([^"]*)"/i)?.[1] ?? "";
  const descrMeta = parseLayerDescrMeta(unescapeXmlEntities(descrAttr));
  const grpMeta = resolveImportedGroupHierarchy(descrMeta, grpTransform);
  const mediaMeta = extractEmbeddedMediaFromShapeXml(spBody, slidePath, slideRelsMap, archiveMap);
  const phInherit = resolvePlaceholderFromChain(spBody, inheritChain);
  const actionTarget = extractCnvPrHlinkAction(spBody, slidePath, relsById, slideIdxByPath);
  const richParas = parseOoxmlRichParagraphs(spBody, themeCtx, clrMap, (rPrBody) =>
    resolvePptxHlinkClickTarget(rPrBody, slidePath, relsById, slideIdxByPath)
  );
  return {
    layerId: descrMeta.layerId || `imp-sp-${shapeIndex}`,
    layerKind: isTxBox ? "textbox" : "shape",
    shapePreset: mappedPreset.shapePreset,
    ...(mappedPreset.rawOoxmlPreset ? { rawOoxmlPreset: mappedPreset.rawOoxmlPreset } : {}),
    ...parseXfrmRectPx(spPrBody || spBody, { left: 100, top: 260, w: 280, h: 68 }, grpTransform, { w: 48, h: 36 }, themeCtx, phInherit),
    textContent: paras.join("\n"),
    ...(richParas.length > 0 ? { richParagraphs: richParas } : {}),
    fillHex,
    borderHex,
    wordArtTypeId: waMatch ? Number.parseInt(waMatch[1], 10) : undefined,
    ...descrMeta,
    ...grpMeta,
    ...(actionTarget ? { actionTarget } : {}),
    ...mediaMeta,
    ...parseOoxmlTextFormattingProps(spBody),
    ...extractShapeRunTypographyFields(spBody, themeCtx, clrMap, phInherit)
  };
}

function parseConnectorShapeToLayer(
  cxnBody: string,
  seqIndex: number,
  walkCtx: SpTreeWalkContext,
  grpTransform?: PptxGroupTransform
): WppStageLayer {
  const clrMap = walkCtx.inheritChain?.clrMap;
  const spPrBody = cxnBody.match(/<p:spPr\b[^>]*>([\s\S]*?)<\/p:spPr>/i)?.[1] ?? cxnBody;
  const lnBody = spPrBody.match(/<a:ln\b[^>]*>([\s\S]*?)<\/a:ln>/i)?.[1] ?? "";
  const borderHex = resolveDrawingMlColorHex(lnBody, walkCtx.themeCtx, clrMap) ?? "#475569";
  const prstVal = spPrBody.match(/<a:prstGeom\b[^>]*\bprst="([^"]+)"/i)?.[1] ?? "straightConnector1";
  const mappedPreset = mapOoxmlPrstToWppPreset(prstVal, true);
  const headType = normalizeConnectorEndType(lnBody.match(/<a:headEnd\b[^>]*\btype="([^"]+)"/i)?.[1]);
  const tailType = normalizeConnectorEndType(lnBody.match(/<a:tailEnd\b[^>]*\btype="([^"]+)"/i)?.[1]);
  const descrAttr = cxnBody.match(/<p:cNvPr\b[^>]*\bdescr="([^"]*)"/i)?.[1] ?? "";
  const descrMeta = parseLayerDescrMeta(unescapeXmlEntities(descrAttr));
  const grpMeta = resolveImportedGroupHierarchy(descrMeta, grpTransform);
  const actionTarget = extractCnvPrHlinkAction(cxnBody, walkCtx.slidePath, walkCtx.relsById, walkCtx.slideIdxByPath);
  const paras = extractParagraphStringsIsomorphic(cxnBody);
  return {
    layerId: descrMeta.layerId || `imp-cxn-${seqIndex}`,
    layerKind: "shape",
    isConnector: true,
    shapePreset: mappedPreset.shapePreset,
    ...(mappedPreset.rawOoxmlPreset ? { rawOoxmlPreset: mappedPreset.rawOoxmlPreset } : {}),
    ...(headType ? { headEndType: headType } : {}),
    ...(tailType ? { tailEndType: tailType } : {}),
    ...parseXfrmRectPx(spPrBody, { left: 120, top: 240, w: 120, h: 4 }, grpTransform, { w: 4, h: 4 }, walkCtx.themeCtx),
    textContent: paras.length > 0 ? paras.join("\n") : undefined,
    fillHex: "transparent",
    borderHex,
    ...descrMeta,
    ...grpMeta,
    ...(actionTarget ? { actionTarget } : {})
  };
}

interface ParsedMainTextShape {
  paras: string[];
  phType: string;
  shapeName: string;
  rawNodeXml: string;
}

function scanDirectSpTreeChildren(containerXml: string): Array<{ kind: string; innerXml: string; fullXml: string }> {
  const out: Array<{ kind: string; innerXml: string; fullXml: string }> = [];
  const tagRe = /<(\/?)p:(sp|cxnSp|pic|graphicFrame|grpSp)\b([^>]*?)(\/?)>/gi;
  let activeKind = "";
  let depth = 0;
  let fullStart = 0;
  let innerStart = 0;
  for (let tok = tagRe.exec(containerXml); tok !== null; tok = tagRe.exec(containerXml)) {
    const isClosing = tok[1] === "/";
    const kindLow = tok[2].toLowerCase();
    const isSelfClose = tok[4] === "/";
    if (depth === 0) {
      if (isClosing) continue;
      if (isSelfClose) {
        out.push({ kind: kindLow, innerXml: "", fullXml: tok[0] });
      } else {
        activeKind = kindLow;
        depth = 1;
        fullStart = tok.index;
        innerStart = tok.index + tok[0].length;
      }
      continue;
    }
    if (kindLow !== activeKind) continue;
    if (isClosing) {
      depth -= 1;
      if (depth === 0) {
        out.push({
          kind: activeKind,
          innerXml: containerXml.slice(innerStart, tok.index),
          fullXml: containerXml.slice(fullStart, tok.index + tok[0].length)
        });
      }
    } else if (!isSelfClose) {
      depth += 1;
    }
  }
  return out;
}

function parseGroupTransformFromGrpSp(
  grpInnerXml: string,
  groupSeq: number,
  parentGrp?: PptxGroupTransform
): PptxGroupTransform {
  const nvGrp = grpInnerXml.match(/<p:nvGrpSpPr\b[^>]*>([\s\S]*?)<\/p:nvGrpSpPr>/i)?.[1] ?? "";
  const rawName = unescapeXmlEntities(nvGrp.match(/<p:cNvPr\b[^>]*\bname="([^"]*)"/i)?.[1] ?? "");
  const cleanGrpId = rawName.startsWith("Group_") && rawName.length > 6 ? rawName.slice(6) : `imp-grp-${groupSeq}`;
  const groupChain = parentGrp ? [...parentGrp.groupChain, cleanGrpId] : [cleanGrpId];
  const grpSpPr = grpInnerXml.match(/<p:grpSpPr\b[^>]*>([\s\S]*?)<\/p:grpSpPr>/i)?.[1] ?? "";
  const xfrmTag = grpSpPr.match(/<a:xfrm\b([^>]*?)>/i)?.[1] ?? "";
  const rotRaw = Number.parseInt(xfrmTag.match(/\brot="(-?\d+)"/i)?.[1] ?? "0", 10);
  const flipX = /\bflipH="1"|\bflipH="true"/i.test(xfrmTag);
  const flipY = /\bflipV="1"|\bflipV="true"/i.test(xfrmTag);
  const offM = parseXmlTagOffXY(grpSpPr, "a:off");
  const extM = parseXmlTagExtCxCy(grpSpPr, "a:ext");
  const chOffM = parseXmlTagOffXY(grpSpPr, "a:chOff");
  const chExtM = parseXmlTagExtCxCy(grpSpPr, "a:chExt");
  const localBox = {
    x: offM ? offM.x : 0,
    y: offM ? offM.y : 0,
    cx: extM ? extM.cx : 0,
    cy: extM ? extM.cy : 0,
    rotDeg: rotRaw ? Math.round(rotRaw / 60000) : 0,
    flipX,
    flipY
  };
  const mapped = applyGroupTransformToEmuRect(localBox, parentGrp);
  return {
    gxEmu: mapped.x,
    gyEmu: mapped.y,
    gcxEmu: mapped.cx,
    gcyEmu: mapped.cy,
    chxEmu: chOffM ? chOffM.x : localBox.x,
    chyEmu: chOffM ? chOffM.y : localBox.y,
    chcxEmu: chExtM ? chExtM.cx : localBox.cx,
    chcyEmu: chExtM ? chExtM.cy : localBox.cy,
    rotDeg: mapped.rotDeg,
    flipX: mapped.flipX,
    flipY: mapped.flipY,
    groupId: groupChain[0]!,
    groupChain
  };
}

interface SpTreeWalkContext {
  rawSlideXml: string;
  slidePath: string;
  slideRelsMap: Map<string, string>;
  relsById: Map<string, PptxRelEntry>;
  slideIdxByPath: ReadonlyMap<string, number>;
  archiveMap: Map<string, Uint8Array>;
  decoder: TextDecoder;
  themeCtx?: PptxThemeMasterContext;
  inheritChain?: PptxSlideInheritanceChain;
  mainShapes: ParsedMainTextShape[];
  stageLayers: WppStageLayer[];
  inkDataUrl?: string;
  spOrdinal: number;
  objSeq: number;
  grpSeq: number;
}

const AUX_SLIDE_PH_TYPES = new Set(["ftr", "dt", "sldnum", "hdr"]);

function handleGraphicFrameWalkNode(frameXml: string, ctx: SpTreeWalkContext, grpTransform?: PptxGroupTransform): void {
  const clrMap = ctx.inheritChain?.clrMap;
  const seq = ctx.objSeq++;
  const actionTarget = extractCnvPrHlinkAction(frameXml, ctx.slidePath, ctx.relsById, ctx.slideIdxByPath);
  const tblLayer = parseGraphicFrameTableNode(frameXml, seq, grpTransform, ctx.themeCtx, clrMap, actionTarget);
  if (tblLayer) {
    ctx.stageLayers.push(tblLayer);
    return;
  }
  const descrAttr = frameXml.match(/<p:cNvPr\b[^>]*\bdescr="([^"]*)"/i)?.[1] ?? "";
  const descrMeta = parseLayerDescrMeta(unescapeXmlEntities(descrAttr));
  const grpMeta = resolveImportedGroupHierarchy(descrMeta, grpTransform);
  const rectPx = parseXfrmRectPx(frameXml, { left: 120, top: 180, w: 340, h: 190 }, grpTransform, { w: 48, h: 36 }, ctx.themeCtx);
  const chartLayer = parseGraphicFrameChartLayer({
    frameXml, seq, slidePath: ctx.slidePath, relsById: ctx.relsById, archiveMap: ctx.archiveMap,
    decoder: ctx.decoder, rectPx, descrMeta, actionTarget, groupId: grpMeta.groupId, parentGroupStack: grpMeta.parentGroupStack
  });
  if (chartLayer) {
    ctx.stageLayers.push(chartLayer);
    return;
  }
  const smartArtLayers = parseGraphicFrameSmartArtLayers({
    frameXml, slideRawXml: ctx.rawSlideXml, seq, slidePath: ctx.slidePath, relsById: ctx.relsById,
    archiveMap: ctx.archiveMap, decoder: ctx.decoder, rectPx, descrMeta, actionTarget,
    themeCtx: ctx.themeCtx, clrMap, groupId: grpMeta.groupId, parentGroupStack: grpMeta.parentGroupStack
  });
  if (smartArtLayers.length > 0) ctx.stageLayers.push(...smartArtLayers);
}

function walkSpTreeContainerNodes(containerXml: string, ctx: SpTreeWalkContext, grpTransform?: PptxGroupTransform): void {
  const clrMap = ctx.inheritChain?.clrMap;
  for (const child of scanDirectSpTreeChildren(containerXml)) {
    if (child.kind === "sp") {
      const nameAttr = unescapeXmlEntities(child.innerXml.match(/<p:cNvPr\b[^>]*\bname="([^"]*)"/i)?.[1] ?? "");
      const paras = extractParagraphStringsIsomorphic(child.innerXml);
      const phTag = child.innerXml.match(/<p:ph\b([^>]*)\/?>/i);
      const rawPhType = (phTag?.[1]?.match(/\btype="([^"]+)"/i)?.[1] ?? "").toLowerCase();
      if (!grpTransform && phTag && AUX_SLIDE_PH_TYPES.has(rawPhType)) {
        ctx.spOrdinal += 1;
        continue;
      }
      const phType = phTag ? (rawPhType || "body") : "";
      const isMain = !grpTransform && /^(Title|Subtitle|Content)\s+\d+$/i.test(nameAttr);
      const hasMediaLink = /<(?:a:videoFile|a:audioFile|p14:media)\b/i.test(child.innerXml);
      const isExplicitFree = nameAttr.startsWith("FreeLayer_") || nameAttr.startsWith("FreeShape_") || nameAttr.startsWith("FreeWordArt_");
      if (grpTransform || isExplicitFree || hasMediaLink || (!phTag && !isMain)) {
        ctx.stageLayers.push(parseFreeBoxShapeToLayer(child.innerXml, nameAttr, ctx.spOrdinal, paras, ctx, grpTransform));
      } else {
        ctx.mainShapes.push({ paras, phType, shapeName: nameAttr, rawNodeXml: child.fullXml });
      }
      ctx.spOrdinal += 1;
    } else if (child.kind === "cxnsp") {
      ctx.stageLayers.push(parseConnectorShapeToLayer(child.innerXml, ctx.objSeq++, ctx, grpTransform));
    } else if (child.kind === "pic") {
      const picRes = parseSinglePicNode(child.innerXml, ctx.objSeq++, ctx.slidePath, ctx.slideRelsMap, ctx.relsById, ctx.slideIdxByPath, ctx.archiveMap, grpTransform, ctx.themeCtx, clrMap);
      if (picRes.inkDataUrl) ctx.inkDataUrl = picRes.inkDataUrl;
      if (picRes.layer) ctx.stageLayers.push(picRes.layer);
    } else if (child.kind === "graphicframe") {
      handleGraphicFrameWalkNode(child.innerXml, ctx, grpTransform);
    } else if (child.kind === "grpsp") {
      const nextGrp = parseGroupTransformFromGrpSp(child.innerXml, ctx.grpSeq++, grpTransform);
      walkSpTreeContainerNodes(child.innerXml, ctx, nextGrp);
    }
  }
}

function parseOrderedSpTreeNodes(
  rawXml: string,
  slidePath: string,
  slideRelsMap: Map<string, string>,
  relsById: Map<string, PptxRelEntry>,
  slideIdxByPath: ReadonlyMap<string, number>,
  archiveMap: Map<string, Uint8Array>,
  decoder: TextDecoder,
  themeCtx?: PptxThemeMasterContext,
  inheritChain?: PptxSlideInheritanceChain
): { mainShapes: ParsedMainTextShape[]; mainShapesXml: string; stageLayers: WppStageLayer[]; inkDataUrl?: string } {
  const spTreeXml = rawXml.match(/<p:spTree\b[^>]*>([\s\S]*?)<\/p:spTree>/i)?.[1] ?? rawXml;
  const walkCtx: SpTreeWalkContext = {
    rawSlideXml: rawXml,
    slidePath,
    slideRelsMap,
    relsById,
    slideIdxByPath,
    archiveMap,
    decoder,
    themeCtx,
    inheritChain,
    mainShapes: [],
    stageLayers: [],
    spOrdinal: 0,
    objSeq: 1,
    grpSeq: 1
  };
  walkSpTreeContainerNodes(spTreeXml, walkCtx);
  const mainShapesXml = walkCtx.mainShapes.map((item) => item.rawNodeXml).join("");
  return { mainShapes: walkCtx.mainShapes, mainShapesXml, stageLayers: walkCtx.stageLayers, inkDataUrl: walkCtx.inkDataUrl };
}

interface PptxRelRecord {
  id: string;
  type: string;
  target: string;
}

function parseSlideRelsEntries(relsBytes?: Uint8Array): PptxRelRecord[] {
  const entries: PptxRelRecord[] = [];
  if (!relsBytes) return entries;
  const xml = new TextDecoder("utf-8").decode(relsBytes);
  for (const relHit of xml.matchAll(/<Relationship\b([^>]*)\/?>/gi)) {
    const id = relHit[1].match(/\bId="([^"]+)"/i)?.[1];
    const type = relHit[1].match(/\bType="([^"]+)"/i)?.[1] ?? "";
    const target = relHit[1].match(/\bTarget="([^"]+)"/i)?.[1];
    if (id && target) entries.push({ id, type, target });
  }
  return entries;
}

function parseSlideRelsMap(relsBytes?: Uint8Array): Map<string, string> {
  const map = new Map<string, string>();
  for (const entry of parseSlideRelsEntries(relsBytes)) {
    map.set(entry.id, entry.target);
  }
  return map;
}

function extractNotesTextPreservingNewlines(notesXml: string): string {
  const lines: string[] = [];
  for (const spMatch of notesXml.matchAll(/<p:sp\b[^>]*>([\s\S]*?)<\/p:sp>/gi)) {
    const spBody = spMatch[1];
    if (/<p:ph\b[^>]*\btype="sldImg"/i.test(spBody) || /<p:ph\b[^>]*\btype="sldNum"/i.test(spBody)) {
      continue;
    }
    const spLines: string[] = [];
    for (const pMatch of spBody.matchAll(/<a:p\b[^>]*>([\s\S]*?)<\/a:p>/gi)) {
      const runs = Array.from(pMatch[1].matchAll(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>/gi)).map((tMatch) => unescapeXmlEntities(tMatch[1]));
      spLines.push(runs.join(""));
    }
    if (spLines.some((item) => item.length > 0)) {
      lines.push(...spLines);
    }
  }
  return lines.join("\n");
}

function resolveSlideNotesText(
  slidePath: string,
  relsEntries: readonly PptxRelRecord[],
  archiveMap: Map<string, Uint8Array>,
  decoder: TextDecoder
): string {
  const notesRel = relsEntries.find(
    (entry) => entry.type.toLowerCase().endsWith("/notesslide") || entry.target.includes("notesSlide")
  );
  if (!notesRel) return "";
  const notePath = resolveRelativeOpcPath(slidePath, notesRel.target);
  const notesBytes = notePath ? archiveMap.get(notePath) : undefined;
  return notesBytes ? extractNotesTextPreservingNewlines(decoder.decode(notesBytes)) : "";
}

function inferFallbackSlideLayout(
  mainShapesXml: string,
  headline: string,
  subtitle: string,
  bullets: readonly string[]
): WppSlideData["layoutType"] {
  const phTypes = Array.from(mainShapesXml.matchAll(/<p:ph\b[^>]*\btype="([^"]+)"/gi)).map((phMatch) => phMatch[1].toLowerCase());
  const hasAnyPh = /<p:ph\b/i.test(mainShapesXml);
  if (phTypes.includes("ctrtitle") || phTypes.includes("subtitle")) return "title";
  const bodyCount = phTypes.filter((tp) => tp === "body" || tp === "obj").length;
  if (bodyCount >= 2) return "twoColumn";
  const hasBodyText = Boolean(subtitle.trim()) || bullets.some((item) => Boolean(item.trim()));
  if (phTypes.includes("title") && bodyCount === 0 && !hasBodyText) return "titleOnly";
  if (phTypes.includes("title") && bodyCount === 1) return "titleAndContent";
  if (!hasAnyPh && !headline.trim() && !hasBodyText) return "blank";
  return undefined;
}

function isTitlePlaceholderShape(item: ParsedMainTextShape): boolean {
  const lowPh = item.phType.toLowerCase();
  return lowPh === "title" || lowPh === "ctrtitle" || /^Title\s+\d+$/i.test(item.shapeName);
}

function parseTitleOnlyFields(
  titleXml: string,
  themeCtx?: PptxThemeMasterContext,
  clrMap?: Readonly<Record<string, string>>
): Partial<WppSlideData> {
  if (!titleXml) return {};
  const pAlgn = titleXml.match(/<a:pPr\b[^>]*\balgn="([^"]+)"/i)?.[1];
  const rPr = titleXml.match(/<a:rPr\b([^>]*?)(?:\/>|>([\s\S]*?)<\/a:rPr>)/i);
  const szRaw = rPr?.[1]?.match(/\bsz="(\d+)"/i)?.[1];
  const rawFace = rPr?.[2]?.match(/<a:(?:latin|ea)\b[^>]*\btypeface="([^"]+)"/i)?.[1];
  const titleFontFamily = resolveMajorOrMinorThemeFont(rawFace ? unescapeXmlEntities(rawFace) : undefined, themeCtx);
  const titleTextColor = resolveDrawingMlColorHex(rPr?.[2] ?? "", themeCtx, clrMap);
  return {
    ...(titleFontFamily ? { titleFontFamily } : {}),
    ...(szRaw ? { titleFontSizePt: Math.round(Number(szRaw) / 100) } : {}),
    ...(titleTextColor ? { titleTextColor } : {}),
    ...(rPr && /\bb="1"/.test(rPr[1]) ? { titleIsBold: true } : {}),
    ...(rPr && /\bi="1"/.test(rPr[1]) ? { titleIsItalic: true } : {}),
    ...(pAlgn === "ctr" ? { titleTextAlign: "center" as const } : pAlgn === "r" ? { titleTextAlign: "right" as const } : pAlgn === "l" ? { titleTextAlign: "left" as const } : {})
  };
}

function parseSlidePrimaryTypography(
  mainShapes: readonly ParsedMainTextShape[],
  themeCtx?: PptxThemeMasterContext,
  inheritChain?: PptxSlideInheritanceChain,
  resolveRunHlink?: (rPrBody: string) => string | undefined
): Partial<WppSlideData> {
  const clrMap = inheritChain?.clrMap;
  const titleShape = mainShapes.find((item) => isTitlePlaceholderShape(item));
  const bodyShapes = mainShapes.filter((item) => !isTitlePlaceholderShape(item));
  const primaryBodyXml = bodyShapes.map((item) => item.rawNodeXml).join("");
  const styleSourceXml = primaryBodyXml || (bodyShapes.length === 0 ? (titleShape?.rawNodeXml ?? "") : "");
  const hasSeparateBody = bodyShapes.length > 0;
  const bodyPprAlgn = hasSeparateBody ? primaryBodyXml.match(/<a:pPr\b[^>]*\balgn="([^"]+)"/i)?.[1] : undefined;
  const bodyRpr = hasSeparateBody ? primaryBodyXml.match(/<a:rPr\b([^>]*?)(?:\/>|>([\s\S]*?)<\/a:rPr>)/i) : undefined;
  const bodySz = bodyRpr?.[1]?.match(/\bsz="(\d+)"/i)?.[1];
  const rawBodyFace = bodyRpr?.[2]?.match(/<a:(?:latin|ea)\b[^>]*\btypeface="([^"]+)"/i)?.[1];
  const bodyFace = resolveMajorOrMinorThemeFont(rawBodyFace ? unescapeXmlEntities(rawBodyFace) : undefined, themeCtx);
  const bodyPh = inheritChain?.placeholders.get("body:1") ?? inheritChain?.placeholders.get("body");
  const titleFields = parseTitleOnlyFields(titleShape?.rawNodeXml ?? "", themeCtx, clrMap);
  const contentShape = bodyShapes.find((item) => item.phType === "body" || item.phType === "obj" || /^Content\s+\d+$/i.test(item.shapeName));
  const bodyRich = contentShape ? parseOoxmlRichParagraphs(contentShape.rawNodeXml, themeCtx, clrMap, resolveRunHlink) : [];
  return {
    ...titleFields,
    ...(styleSourceXml ? parseOoxmlTextFormattingProps(hasSeparateBody ? primaryBodyXml : styleSourceXml) : {}),
    ...(bodyRich.length > 0 ? { bodyRichParagraphs: bodyRich } : {}),
    fontFamily: bodyFace ?? themeCtx?.minorFont ?? themeCtx?.majorFont ?? titleFields.titleFontFamily,
    bodyFontSizePt: bodySz ? Math.round(Number(bodySz) / 100) : (bodyPh?.fontSizePt ?? themeCtx?.masterBodyPt),
    textAlign: bodyPprAlgn === "ctr" ? "center" : bodyPprAlgn === "r" ? "right" : bodyPprAlgn === "l" ? "left" : undefined,
    isBold: bodyRpr ? /\bb="1"/.test(bodyRpr[1]) : undefined,
    isItalic: bodyRpr ? /\bi="1"/.test(bodyRpr[1]) : undefined,
    isUnderline: bodyRpr ? /\bu="(?!none)[^"]+"/.test(bodyRpr[1]) : undefined,
    isStrikethrough: bodyRpr ? /\bstrike="(?!noStrike)[^"]+"/.test(bodyRpr[1]) : undefined,
    hasTextShadow: bodyRpr ? /<a:outerShdw\b/i.test(bodyRpr[2] ?? "") : undefined,
    textColor: (bodyRpr ? resolveDrawingMlColorHex(bodyRpr[2] ?? "", themeCtx, clrMap) : undefined) ?? bodyPh?.textColorHex ?? themeCtx?.masterTextColor
  };
}

function resolveSlideMainTextFields(
  mainShapes: readonly ParsedMainTextShape[],
  isTitleCover: boolean
): { headline: string; subtitle: string; bullets: string[] } {
  if (mainShapes.length === 0) return { headline: "", subtitle: "", bullets: [] };
  const first = mainShapes[0];
  if (mainShapes.length === 1) {
    if (/^Subtitle\s+\d+$/i.test(first.shapeName)) return { headline: "", subtitle: first.paras.filter(Boolean).join("\n"), bullets: [] };
    if (/^Content\s+\d+$/i.test(first.shapeName)) return { headline: "", subtitle: "", bullets: first.paras.filter(Boolean) };
    return { headline: first.paras.filter(Boolean).join("\n"), subtitle: "", bullets: [] };
  }
  const headline = first.paras.filter(Boolean).join("\n");
  if (mainShapes.length >= 3) {
    const rawBullets = mainShapes.slice(2).flatMap((shapeItem) => shapeItem.paras);
    return {
      headline,
      subtitle: (mainShapes[1]?.paras ?? []).filter(Boolean).join("\n"),
      bullets: rawBullets.length === 1 && rawBullets[0] === "" ? [] : rawBullets
    };
  }
  const second = mainShapes[1];
  if (isTitleCover && !/^Content\s+\d+$/i.test(second.shapeName)) {
    return { headline, subtitle: second.paras.filter(Boolean).join("\n"), bullets: [] };
  }
  const isBodyShape =
    /^Content\s+\d+$/i.test(second.shapeName) ||
    second.phType === "body" ||
    second.phType === "obj" ||
    second.paras.length >= 2;
  if (isBodyShape && second.phType !== "subtitle" && !/^Subtitle\s+\d+$/i.test(second.shapeName)) {
    const cleanBullets = second.paras.length === 1 && second.paras[0] === "" ? [] : [...second.paras];
    return { headline, subtitle: "", bullets: cleanBullets };
  }
  return { headline, subtitle: second.paras.filter(Boolean).join("\n"), bullets: [] };
}

function parseSlideTransitionProps(rawXml: string): Pick<
  WppSlideData,
  "transitionType" | "transitionDurationSec" | "advanceAfterSec"
> {
  const transNode = rawXml.match(/<p:transition\b([^>]*?)(?:\/>|>([\s\S]*?)<\/p:transition>)/i);
  if (!transNode) return {};
  const attrStr = transNode[1] ?? "";
  const innerXml = transNode[2] ?? "";
  const isMorph = /<(?:p159|p):morph\b/i.test(innerXml);
  const tagMatch = innerXml.match(/<p:(fade|push|wipe|split|zoom|prism|cube)\b/i);
  const rawTag = tagMatch?.[1]?.toLowerCase();
  const transitionType: WppSlideData["transitionType"] = isMorph
    ? "morph"
    : rawTag === "prism" || rawTag === "cube"
      ? "cube"
      : (rawTag as WppSlideData["transitionType"]);
  const durMsMatch = `${attrStr} ${innerXml}`.match(/\b(?:p14:)?dur="(\d+)"/i);
  const spdMatch = attrStr.match(/\bspd="(slow|med|fast)"/i)?.[1]?.toLowerCase();
  const transitionDurationSec = durMsMatch
    ? Math.round((Number(durMsMatch[1]) / 1000) * 100) / 100
    : spdMatch === "slow" ? 1.2 : spdMatch === "fast" ? 0.3 : spdMatch === "med" ? 0.6 : undefined;
  const advMatch = attrStr.match(/\badvTm="(\d+)"/i);
  const advMs = advMatch ? Number(advMatch[1]) : 0;
  const advanceAfterSec = advMs > 0 ? Math.round((advMs / 1000) * 100) / 100 : undefined;
  return { transitionType, transitionDurationSec, advanceAfterSec };
}

function resolveCommentAuthorsMapFromArchive(
  presRelsEntries: readonly PptxRelRecord[],
  archiveMap: Map<string, Uint8Array>,
  decoder: TextDecoder
): Map<string, string> {
  const authorRel = presRelsEntries.find(
    (entry) => entry.type.toLowerCase().endsWith("/commentauthors") || entry.target.includes("commentAuthors")
  );
  const relPath = authorRel ? resolveRelativeOpcPath("ppt/presentation.xml", authorRel.target) : "ppt/commentAuthors.xml";
  const authorBytes = archiveMap.get(relPath) ?? archiveMap.get("ppt/commentAuthors.xml");
  if (!authorBytes) return new Map<string, string>();
  return parseCommentAuthorsXml(decoder.decode(authorBytes));
}

function resolveSlideCommentsList(
  slidePath: string,
  relsEntries: readonly PptxRelRecord[],
  archiveMap: Map<string, Uint8Array>,
  decoder: TextDecoder,
  authorNameById?: ReadonlyMap<string, string>
): WppSlideData["comments"] {
  const commentRel = relsEntries.find(
    (entry) => entry.type.toLowerCase().endsWith("/comments") || entry.target.includes("comments/comment")
  );
  if (!commentRel) return undefined;
  const cmtPath = resolveRelativeOpcPath(slidePath, commentRel.target);
  const cmtBytes = cmtPath ? archiveMap.get(cmtPath) : undefined;
  if (!cmtBytes) return undefined;
  const parsed = parseSlideCommentsPartXml(decoder.decode(cmtBytes), authorNameById);
  return parsed.length > 0 ? parsed : undefined;
}

function resolveSlideRelsArchivePath(slidePath: string, idx: number): string {
  const segments = slidePath.replace(/^\/+/, "").split("/");
  const fileName = segments.pop() ?? `slide${idx + 1}.xml`;
  const dirPrefix = segments.length > 0 ? `${segments.join("/")}/` : "ppt/slides/";
  return `${dirPrefix}_rels/${fileName}.rels`;
}

function resolveLayoutAndMasterXmlForSlide(
  slidePath: string,
  relsEntries: readonly PptxRelRecord[],
  archiveMap: Map<string, Uint8Array>,
  decoder: TextDecoder
): { layoutPath?: string; layoutXml?: string; masterPath?: string; masterXml?: string } {
  const layoutRel = relsEntries.find(
    (entry) => entry.type.toLowerCase().endsWith("/slidelayout") || entry.target.includes("slideLayout")
  );
  if (!layoutRel) return {};
  const layoutPath = resolveRelativeOpcPath(slidePath, layoutRel.target);
  const layoutBytes = layoutPath ? archiveMap.get(layoutPath) : undefined;
  if (!layoutBytes) return {};
  const layoutXml = decoder.decode(layoutBytes);
  const layoutRelsPath = resolveSlideRelsArchivePath(layoutPath, 0);
  const layoutRels = parseSlideRelsEntries(archiveMap.get(layoutRelsPath));
  const masterRel = layoutRels.find(
    (entry) => entry.type.toLowerCase().endsWith("/slidemaster") || entry.target.includes("slideMaster")
  );
  if (!masterRel) return { layoutPath, layoutXml };
  const masterPath = resolveRelativeOpcPath(layoutPath, masterRel.target);
  const masterBytes = masterPath ? archiveMap.get(masterPath) : undefined;
  return { layoutPath, layoutXml, masterPath, masterXml: masterBytes ? decoder.decode(masterBytes) : undefined };
}

function mapOoxmlPresetIdToWppAnim(presetId: number): NonNullable<WppStageLayer["animationType"]> {
  if (presetId === 10) return "fadeIn";
  if (presetId === 2) return "flyIn";
  if (presetId === 23) return "zoomIn";
  return "appear";
}

function applyStandardSlideTimingToLayers(rawXml: string, stageLayers: WppStageLayer[]): void {
  if (stageLayers.length === 0) return;
  const timingMatch = rawXml.match(/<p:timing\b[\s\S]*?<\/p:timing>/i);
  if (!timingMatch) return;
  const nonPlaceholderSpIds = Array.from(rawXml.matchAll(/<p:(?:sp|pic|cxnSp|graphicFrame)\b[\s\S]*?<p:cNvPr\b[^>]*\bid="(\d+)"[^>]*\/?>[\s\S]*?<\/p:(?:sp|pic|cxnSp|graphicFrame)>/gi))
    .filter((entry) => !/<p:ph\b/i.test(entry[0]))
    .map((entry) => entry[1]);
  const layerBySpId = new Map<string, WppStageLayer>();
  nonPlaceholderSpIds.forEach((spId, idx) => {
    if (stageLayers[idx]) layerBySpId.set(spId, stageLayers[idx]);
  });
  const effectRegex = /<p:cTn\b([^>]*\bpresetID="(\d+)"[^>]*)>([\s\S]*?)<\/p:cTn>/gi;
  let effectHit: RegExpExecArray | null;
  while ((effectHit = effectRegex.exec(timingMatch[0])) !== null) {
    const attrs = effectHit[1];
    const presetId = Number.parseInt(effectHit[2], 10);
    const body = effectHit[3];
    const spTgt = body.match(/<p:spTgt\b[^>]*\bspid="(\d+)"/i);
    const targetLayer = spTgt ? layerBySpId.get(spTgt[1]) : undefined;
    if (!targetLayer || (targetLayer.animationType && targetLayer.animationType !== "none")) continue;
    targetLayer.animationType = mapOoxmlPresetIdToWppAnim(presetId);
    const nodeTypeMatch = attrs.match(/\bnodeType="([^"]+)"/i);
    if (nodeTypeMatch) {
      const nt = nodeTypeMatch[1];
      (targetLayer as { animationTrigger?: string }).animationTrigger =
        nt === "withEffect" ? "withPrevious" : nt === "afterEffect" ? "afterPrevious" : "onClick";
    }
    const durMatch = body.match(/\bdur="(\d+)"/i);
    if (durMatch) targetLayer.animationDurationSec = Math.max(0.1, Number.parseInt(durMatch[1], 10) / 1000);
    const delayMatch = body.match(/<p:cond\b[^>]*\bdelay="(\d+)"/i);
    if (delayMatch) targetLayer.animationDelaySec = Math.max(0, Number.parseInt(delayMatch[1], 10) / 1000);
  }
}

function parseSingleSlideXmlIsomorphic(
  rawXml: string,
  slidePath: string,
  idx: number,
  slideIdxByPath: ReadonlyMap<string, number>,
  archiveMap: Map<string, Uint8Array>,
  decoder: TextDecoder,
  baseThemeCtx: PptxThemeMasterContext,
  authorNameById?: ReadonlyMap<string, string>
): WppSlideData {
  const relsBytes = archiveMap.get(resolveSlideRelsArchivePath(slidePath, idx));
  const opcRelsEntries = parseOpcRelsEntries(relsBytes);
  const relsById = new Map<string, PptxRelEntry>(opcRelsEntries.map((entry) => [entry.id, entry]));
  const slideRelsMap = new Map<string, string>(opcRelsEntries.map((entry) => [entry.id, entry.target]));
  const { layoutPath, layoutXml, masterPath, masterXml } = resolveLayoutAndMasterXmlForSlide(slidePath, opcRelsEntries, archiveMap, decoder);
  const slideThemeCtx = buildScopedSlideMasterThemeContext(baseThemeCtx, masterPath, masterXml, layoutPath, archiveMap, decoder);
  const inheritChain = resolveSlideInheritanceChain(rawXml, layoutXml, masterXml, slideThemeCtx);
  const { mainShapes, mainShapesXml, stageLayers, inkDataUrl } = parseOrderedSpTreeNodes(
    rawXml, slidePath, slideRelsMap, relsById, slideIdxByPath, archiveMap, decoder, slideThemeCtx, inheritChain
  );
  applyStandardSlideTimingToLayers(rawXml, stageLayers);
  const noteText = resolveSlideNotesText(slidePath, opcRelsEntries, archiveMap, decoder);
  const comments = resolveSlideCommentsList(slidePath, opcRelsEntries, archiveMap, decoder, authorNameById);
  const themeBgColor = inheritChain.effectiveSlideBgHex;
  const layoutM = rawXml.match(/<p:cSld\b[^>]*\bname="layout:(title|titleAndContent|twoColumn|titleOnly|blank)"/i);
  const explicitLayout = (layoutM ? (layoutM[1] as WppSlideData["layoutType"]) : undefined) ?? mapOoxmlLayoutTypeToWppLayout(layoutXml);
  const phTypes = Array.from(mainShapesXml.matchAll(/<p:ph\b[^>]*\btype="([^"]+)"/gi)).map((phMatch) => phMatch[1].toLowerCase());
  const isTitleCover = explicitLayout === "title" || (!explicitLayout && (phTypes.includes("ctrtitle") || phTypes.includes("subtitle")));
  const { headline, subtitle, bullets } = resolveSlideMainTextFields(mainShapes, isTitleCover);
  const resolveRunHlink = (rPrBody: string): string | undefined =>
    resolvePptxHlinkClickTarget(rPrBody, slidePath, relsById, slideIdxByPath);
  const slideOut: WppSlideData = {
    slideId: `slide-${idx + 1}`,
    headline,
    subtitle,
    bullets,
    speakerNotes: noteText,
    comments,
    layoutType: explicitLayout ?? inferFallbackSlideLayout(mainShapesXml, headline, subtitle, bullets),
    themeBgColor,
    isHidden: /<p:sld\b[^>]*\bshow="(?:0|false)"/i.test(rawXml) || undefined,
    ...parseSlideTransitionProps(rawXml),
    inkDataUrl,
    ...(mainShapes.length > 0 ? parseSlidePrimaryTypography(mainShapes, slideThemeCtx, inheritChain, resolveRunHlink) : {}),
    stageLayers: stageLayers.length > 0 ? stageLayers : undefined
  };
  restoreSlideDeepExtLst(rawXml, slideOut);
  return slideOut;
}

export async function importPptxBytesToWppSlides(
  pptxBytes: Uint8Array,
  options?: { applyGlobalMaster?: boolean }
): Promise<WppSlideData[]> {
  const archiveMap = await decodeZipArchive(pptxBytes);
  const decoder = new TextDecoder("utf-8");
  const presRelsBytes = archiveMap.get("ppt/_rels/presentation.xml.rels");
  const presRelsEntries = parseSlideRelsEntries(presRelsBytes);
  const presRels = parseSlideRelsMap(presRelsBytes);
  const authorNameById = resolveCommentAuthorsMapFromArchive(presRelsEntries, archiveMap, decoder);
  const orderedSlidePaths: string[] = [];
  const presBytes = archiveMap.get("ppt/presentation.xml");
  const presXml = presBytes ? decoder.decode(presBytes) : "";
  const themeCtx = buildPptxThemeMasterContext(archiveMap, presXml, decoder);
  if (presBytes) {
    const extMaster = parseMasterDeepExtLst(presXml);
    if (options?.applyGlobalMaster !== false) {
      setWppSlideMasterConfig(resolveSlideMasterConfigFromThemeContext(themeCtx, extMaster));
    }
    for (const sldMatch of presXml.matchAll(/<p:sldId\b[^>]*\br:id="([^"]+)"/gi)) {
      const target = presRels.get(sldMatch[1]);
      const fullPath = target ? resolveRelativeOpcPath("ppt/presentation.xml", target) : "";
      if (fullPath && archiveMap.has(fullPath)) orderedSlidePaths.push(fullPath);
    }
  }
  if (orderedSlidePaths.length === 0) {
    Array.from(archiveMap.keys())
      .filter((entryPath) => /^ppt\/slides\/slide\d+\.xml$/i.test(entryPath))
      .sort((left, right) => left.localeCompare(right, undefined, { numeric: true }))
      .forEach((slideEntryPath) => orderedSlidePaths.push(slideEntryPath));
  }
  if (orderedSlidePaths.length === 0) throw new Error(t("wpp.pptx.missingSlidePartsError"));
  const slideIdxByPath = new Map<string, number>(orderedSlidePaths.map((sPath, sIdx) => [sPath, sIdx]));
  return orderedSlidePaths.map((slidePath, idx) => {
    const rawSlideXml = decoder.decode(archiveMap.get(slidePath)!);
    const slide = parseSingleSlideXmlIsomorphic(rawSlideXml, slidePath, idx, slideIdxByPath, archiveMap, decoder, themeCtx, authorNameById);
    const mediaTracks = extractEmbeddedMediaTracksFromSlideXml(rawSlideXml);
    if (mediaTracks.length > 0) slide.embeddedMediaTracks = mediaTracks;
    return slide;
  });
}
