import type {
  WppSlideComment,
  WppSlideData,
  WppSlideMasterConfig,
  WppStageLayer
} from "./WppPresentationCanvas";
import { sanitizeXml10Text } from "./Xml10Sanitizer";

const REL_COMMENT = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments";
const REL_COMMENT_AUTHORS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/commentAuthors";
const MIME_COMMENTS_XML = "application/vnd.openxmlformats-officedocument.presentationml.comments+xml";
const MIME_COMMENT_AUTHORS_XML = "application/vnd.openxmlformats-officedocument.presentationml.commentAuthors+xml";
const EXT_URI_SLIDE = "{7B91E401-2026-4F15-A101-WPPDEEPSLIDE}";
const EXT_URI_MASTER = "{7B91E402-2026-4F15-A102-WPPDEEPMASTER}";

const EXT_SLIDE_WHITELIST_KEYS: ReadonlyArray<keyof WppSlideData> = [
  "listStyleType",
  "sectionTitle",
  "titleFontFamily",
  "titleFontSizePt",
  "titleTextColor",
  "titleIsBold",
  "titleIsItalic",
  "titleTextAlign",
  "bodyRichParagraphs"
];

const EXT_LAYER_WHITELIST_KEYS: ReadonlyArray<keyof WppStageLayer> = [
  "animationDelaySec",
  "animationTextMode",
  "animationType",
  "animationDurationSec",
  "brightnessPct",
  "contrastPct",
  "opacityPct",
  "actionTarget",
  "objectFileName",
  "controlKind",
  "lockAspectRatio",
  "cropPreset",
  "cropInsetsPct",
  "origWidthPx",
  "origHeightPx",
  "tableStyleId",
  "tableHeaderBand",
  "tableApplyScope",
  "cellPaddingPx",
  "mediaKind",
  "mediaPlaying",
  "mediaStartMode",
  "mediaLoop",
  "mediaHideWhenStopped",
  "mediaRewind",
  "mediaVolume",
  "mediaTrimRange",
  "audioFadeInSec",
  "audioFadeOutSec",
  "audioPlayAcrossPages",
  "audioStopAfterSlide",
  "isBackgroundMusic",
  "mediaFileName",
  "mediaMimeType",
  "chartType",
  "chartTitle",
  "chartCategories",
  "chartSeriesList",
  "chartStyleIndex",
  "chartElements",
  "chartDataSeries",
  "rawChartXml",
  "smartArtKind",
  "smartArtNodes",
  "rawSmartArtParts",
  "groupId",
  "parentGroupStack",
  "recolorHex",
  "fontFamily",
  "scriptMode",
  "wordArtTypeId",
  "richParagraphs",
  "rawOoxmlPreset",
  "isConnector",
  "headEndType",
  "tailEndType"
];

function escapeXml(raw: string): string {
  return sanitizeXml10Text(raw)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function decodeNumericXmlCharRef(codePoint: number): string {
  if (
    codePoint === 0x09 ||
    codePoint === 0x0a ||
    codePoint === 0x0d ||
    (codePoint >= 0x20 && codePoint <= 0xd7ff) ||
    (codePoint >= 0xe000 && codePoint <= 0x10ffff)
  ) {
    return String.fromCodePoint(codePoint);
  }
  return "";
}

function resolveSinglePptxEntity(
  fullMatch: string,
  decDigits: string | undefined,
  hexDigits: string | undefined,
  namedEntity: string | undefined
): string {
  if (decDigits !== undefined) {
    const decStr = decodeNumericXmlCharRef(Number.parseInt(decDigits, 10));
    return decStr !== "" ? decStr : fullMatch;
  }
  if (hexDigits !== undefined) {
    const hexStr = decodeNumericXmlCharRef(Number.parseInt(hexDigits, 16));
    return hexStr !== "" ? hexStr : fullMatch;
  }
  const lower = (namedEntity ?? "").toLowerCase();
  if (lower === "quot") return '"';
  if (lower === "apos") return "'";
  if (lower === "lt") return "<";
  if (lower === "gt") return ">";
  if (lower === "amp") return "&";
  return fullMatch;
}

function unescapeXml(encoded: string): string {
  return encoded.replace(
    /&(?:#(\d+)|#x([0-9a-fA-F]+)|(quot|apos|lt|gt|amp));/gi,
    (fullMatch, decDigits?: string, hexDigits?: string, namedEntity?: string) =>
      resolveSinglePptxEntity(fullMatch, decDigits, hexDigits, namedEntity)
  );
}

export { MIME_COMMENTS_XML, MIME_COMMENT_AUTHORS_XML, REL_COMMENT, REL_COMMENT_AUTHORS };

export function buildPptxParagraphPropsXml(opts: {
  textAlign?: "left" | "center" | "right";
  justifyMode?: "justify" | "distribute";
  indentLevel?: number;
  textDirection?: "ltr" | "rtl" | "vertical-rl" | "vertical-lr";
  lineSpacingRatio?: number;
}): string {
  const attrs: string[] = [];
  if (opts.justifyMode === "distribute") attrs.push('algn="dist"');
  else if (opts.justifyMode === "justify") attrs.push('algn="just"');
  else if (opts.textAlign === "center") attrs.push('algn="ctr"');
  else if (opts.textAlign === "right") attrs.push('algn="r"');
  else if (opts.textAlign === "left") attrs.push('algn="l"');
  if (opts.indentLevel && opts.indentLevel > 0) attrs.push(`lvl="${Math.min(8, Math.trunc(opts.indentLevel))}"`);
  if (opts.textDirection === "rtl") attrs.push('rtl="1"');
  const lnSpc = opts.lineSpacingRatio && opts.lineSpacingRatio > 0
    ? `<a:lnSpc><a:spcPct val="${Math.round(opts.lineSpacingRatio * 100000)}"/></a:lnSpc>`
    : "";
  if (attrs.length === 0 && !lnSpc) return "";
  const attrStr = attrs.length > 0 ? ` ${attrs.join(" ")}` : "";
  return lnSpc ? `<a:pPr${attrStr}>${lnSpc}</a:pPr>` : `<a:pPr${attrStr}/>`;
}

export function buildPptxBodyPrXml(opts: {
  columnCount?: number;
  verticalAlign?: "top" | "middle" | "bottom";
  textDirection?: "ltr" | "rtl" | "vertical-rl" | "vertical-lr";
}): string {
  const attrs: string[] = [];
  if (opts.columnCount && opts.columnCount > 1) attrs.push(`numCol="${Math.min(6, Math.trunc(opts.columnCount))}"`);
  if (opts.verticalAlign === "top") attrs.push('anchor="t"');
  else if (opts.verticalAlign === "middle") attrs.push('anchor="ctr"');
  else if (opts.verticalAlign === "bottom") attrs.push('anchor="b"');
  if (opts.textDirection === "vertical-rl") attrs.push('vert="eaVert"');
  else if (opts.textDirection === "vertical-lr") attrs.push('vert="mongolianVert"');
  return attrs.length > 0 ? `<a:bodyPr ${attrs.join(" ")}/>` : "<a:bodyPr/>";
}

export function buildPptxBlipOpticalChildrenXml(layer?: WppStageLayer): string {
  if (!layer) return "";
  const parts: string[] = [];
  const hasBrt = layer.brightnessPct !== undefined && layer.brightnessPct !== 100;
  const hasCtr = layer.contrastPct !== undefined && layer.contrastPct !== 100;
  if (hasBrt || hasCtr) {
    const brtVal = Math.max(-100000, Math.min(100000, Math.round(((layer.brightnessPct ?? 100) - 100) * 1000)));
    const ctrVal = Math.max(-100000, Math.min(100000, Math.round(((layer.contrastPct ?? 100) - 100) * 1000)));
    parts.push(`<a:lum bright="${brtVal}" contrast="${ctrVal}"/>`);
  }
  if (layer.opacityPct !== undefined && layer.opacityPct < 100) {
    const amt = Math.max(0, Math.min(100000, Math.round(layer.opacityPct * 1000)));
    parts.push(`<a:alphaModFix amt="${amt}"/>`);
  }
  return parts.join("");
}

export function parsePptxBlipOpticalProps(picXml: string): Pick<WppStageLayer, "brightnessPct" | "contrastPct" | "opacityPct"> {
  const out: Pick<WppStageLayer, "brightnessPct" | "contrastPct" | "opacityPct"> = {};
  const lumTag = picXml.match(/<a:lum\b([^>]*)\/?>/i)?.[1];
  if (lumTag) {
    const bRaw = lumTag.match(/\bbright="(-?\d+)"/i)?.[1];
    const cRaw = lumTag.match(/\bcontrast="(-?\d+)"/i)?.[1];
    if (bRaw !== undefined) out.brightnessPct = Math.round(100 + Number(bRaw) / 1000);
    if (cRaw !== undefined) out.contrastPct = Math.round(100 + Number(cRaw) / 1000);
  }
  const alphaRaw = picXml.match(/<a:alphaModFix\b[^>]*\bamt="(\d+)"/i)?.[1];
  if (alphaRaw !== undefined) {
    out.opacityPct = Math.round(Number(alphaRaw) / 1000);
  }
  return out;
}

export function parseOoxmlTextFormattingProps(xmlChunk: string): {
  justifyMode?: "justify" | "distribute";
  indentLevel?: number;
  textDirection?: "ltr" | "rtl" | "vertical-rl" | "vertical-lr";
  lineSpacingRatio?: number;
  columnCount?: number;
  verticalAlign?: "top" | "middle" | "bottom";
  highlightHex?: string;
} {
  const pPrTag = xmlChunk.match(/<a:pPr\b([^>]*?)(?:\/>|>([\s\S]*?)<\/a:pPr>)/i);
  const pAttrs = pPrTag?.[1] ?? "";
  const pInner = pPrTag?.[2] ?? "";
  const algn = pAttrs.match(/\balgn="([^"]+)"/i)?.[1];
  const lvlRaw = pAttrs.match(/\blvl="(\d+)"/i)?.[1];
  const isRtl = /\brtl="1"|\brtl="true"/i.test(pAttrs);
  const spcVal = pInner.match(/<a:spcPct\b[^>]*\bval="(\d+)"/i)?.[1];
  const bodyTag = xmlChunk.match(/<a:bodyPr\b([^>]*)\/?>/i)?.[1] ?? "";
  const numCol = bodyTag.match(/\bnumCol="(\d+)"/i)?.[1];
  const anchor = bodyTag.match(/\banchor="([^"]+)"/i)?.[1];
  const vert = bodyTag.match(/\bvert="([^"]+)"/i)?.[1];
  const hlRgb = xmlChunk.match(/<a:highlight>\s*<a:srgbClr\b[^>]*\bval="([0-9A-Fa-f]{6})"/i)?.[1];
  return {
    justifyMode: algn === "dist" ? "distribute" : algn === "just" ? "justify" : undefined,
    indentLevel: lvlRaw ? Number.parseInt(lvlRaw, 10) : undefined,
    textDirection: vert === "eaVert" ? "vertical-rl" : vert === "mongolianVert" ? "vertical-lr" : isRtl ? "rtl" : undefined,
    lineSpacingRatio: spcVal ? Math.round((Number(spcVal) / 100000) * 100) / 100 : undefined,
    columnCount: numCol ? Number.parseInt(numCol, 10) : undefined,
    verticalAlign: anchor === "t" ? "top" : anchor === "ctr" ? "middle" : anchor === "b" ? "bottom" : undefined,
    highlightHex: hlRgb ? `#${hlRgb.toLowerCase()}` : undefined
  };
}

export function normalizePptxCommentIsoDate(rawDate?: string): string {
  const candidate = (rawDate ?? "").trim();
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(candidate)) return candidate;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(candidate)) return `${candidate}Z`;
  if (/^\d{4}-\d{2}-\d{2}$/.test(candidate)) return `${candidate}T00:00:00.000Z`;
  const timeMatch = candidate.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (timeMatch) {
    return `2026-11-25T${timeMatch[1].padStart(2, "0")}:${timeMatch[2].padStart(2, "0")}:${(timeMatch[3] ?? "00").padStart(2, "0")}.000Z`;
  }
  const parsedMs = candidate ? Date.parse(candidate) : Number.NaN;
  if (Number.isFinite(parsedMs)) return new Date(parsedMs).toISOString();
  return "2026-11-25T00:00:00.000Z";
}

export interface PptxCommentAuthorEntry {
  id: number;
  name: string;
  initials: string;
  lastIdx: number;
}

function buildAuthorInitials(authorName: string): string {
  const words = authorName.trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) return `${words[0][0] ?? ""}${words[1][0] ?? ""}`.toUpperCase();
  const clean = authorName.trim();
  return clean ? clean.slice(0, 2).toUpperCase() : "RV";
}

export function buildCommentAuthorsCatalog(slides: readonly WppSlideData[]): {
  authors: PptxCommentAuthorEntry[];
  authorIdByName: Map<string, number>;
  xml: string;
} {
  const authors: PptxCommentAuthorEntry[] = [];
  const authorIdByName = new Map<string, number>();
  for (const slideItem of slides) {
    const cmList = slideItem.comments ?? [];
    cmList.forEach((cm, idx) => {
      const name = (cm.author || "Reviewer").trim() || "Reviewer";
      let authorId = authorIdByName.get(name);
      if (authorId === undefined) {
        authorId = authors.length;
        authorIdByName.set(name, authorId);
        authors.push({ id: authorId, name, initials: buildAuthorInitials(name), lastIdx: idx + 1 });
      } else {
        const entry = authors[authorId];
        if (entry && idx + 1 > entry.lastIdx) entry.lastIdx = idx + 1;
      }
    });
  }
  const nodes = authors
    .map(
      (au) =>
        `<p:cmAuthor id="${au.id}" name="${escapeXml(au.name)}" initials="${escapeXml(au.initials)}" lastIdx="${au.lastIdx}" clrIdx="${au.id % 8}"/>`
    )
    .join("");
  const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:cmAuthorLst xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">${nodes}</p:cmAuthorLst>`;
  return { authors, authorIdByName, xml };
}

export function parseCommentAuthorsXml(xmlText: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const tagMatch of xmlText.matchAll(/<p:cmAuthor\b([^>]*)\/?>/gi)) {
    const attrs = tagMatch[1] ?? "";
    const idRaw = attrs.match(/\bid="(\d+)"/i)?.[1];
    const nameRaw = attrs.match(/\bname="([^"]*)"/i)?.[1];
    if (idRaw !== undefined && nameRaw !== undefined) {
      map.set(idRaw, unescapeXml(nameRaw));
    }
  }
  return map;
}

export function buildSlideCommentsPartXml(
  comments: readonly WppSlideComment[],
  authorIdByName?: ReadonlyMap<string, number>
): string {
  const items = comments
    .map((cm, idx) => {
      const name = (cm.author || "Reviewer").trim() || "Reviewer";
      const authorId = authorIdByName?.get(name) ?? 0;
      const dtAttr = escapeXml(normalizePptxCommentIsoDate(cm.createdAt));
      return `<p:cm authorId="${authorId}" dt="${dtAttr}" idx="${idx + 1}"><p:pos x="${180 + idx * 24}" y="${120 + idx * 24}"/><p:text>${escapeXml(cm.text)}</p:text></p:cm>`;
    })
    .join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:cmLst xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">${items}</p:cmLst>`;
}

export function parseSlideCommentsPartXml(
  xmlText: string,
  authorNameById?: ReadonlyMap<string, string>
): WppSlideComment[] {
  const list: WppSlideComment[] = [];
  for (const commentMatch of xmlText.matchAll(/<p:cm\b([^>]*)>([\s\S]*?)<\/p:cm>/gi)) {
    const attrs = commentMatch[1] ?? "";
    const authorId = attrs.match(/\bauthorId="(\d+)"/i)?.[1] ?? "0";
    const dt = attrs.match(/\bdt="([^"]*)"/i)?.[1] ?? "2026-11-22T00:00:00.000Z";
    const idx = attrs.match(/\bidx="(\d+)"/i)?.[1] ?? String(list.length + 1);
    const txt = commentMatch[2].match(/<p:text\b[^>]*>([\s\S]*?)<\/p:text>/i)?.[1] ?? "";
    if (txt) {
      list.push({
        id: `cmt-imp-${idx}`,
        author: authorNameById?.get(authorId) ?? "Reviewer",
        text: unescapeXml(txt),
        createdAt: unescapeXml(dt)
      });
    }
  }
  return list;
}

interface SlideExtPayload {
  slideProps: Partial<WppSlideData>;
  layers?: Array<Partial<WppStageLayer>>;
}

function buildWhitelistedExtLayerSnapshot(layer: WppStageLayer): Partial<WppStageLayer> | null {
  const snap: Partial<WppStageLayer> = {
    layerId: layer.layerId,
    layerKind: layer.layerKind
  };
  let hasExtProp = false;
  const srcBag = layer as unknown as Record<string, unknown>;
  const dstBag = snap as unknown as Record<string, unknown>;
  for (const key of EXT_LAYER_WHITELIST_KEYS) {
    if (srcBag[key] !== undefined) {
      dstBag[key] = srcBag[key];
      hasExtProp = true;
    }
  }
  if (typeof layer.mediaDataUrl === "string" && layer.mediaDataUrl.startsWith("data:")) {
    snap.mediaDataUrl = layer.mediaDataUrl;
    hasExtProp = true;
  }
  return hasExtProp ? snap : null;
}

export function buildSlideDeepExtLstXml(slide: WppSlideData): string {
  const slideProps: Partial<WppSlideData> = {
    listStyleType: slide.listStyleType,
    sectionTitle: slide.sectionTitle,
    comments: slide.comments && slide.comments.length > 0 ? slide.comments : undefined
  };
  const cleanLayers = (slide.stageLayers ?? [])
    .map((layerItem) => buildWhitelistedExtLayerSnapshot(layerItem))
    .filter((snap): snap is Partial<WppStageLayer> => snap !== null);
  const payload: SlideExtPayload = {
    slideProps,
    layers: cleanLayers.length > 0 ? cleanLayers : undefined
  };
  const encoded = encodeURIComponent(JSON.stringify(payload));
  return `<p:extLst><p:ext uri="${EXT_URI_SLIDE}"><wppSlideMeta payload="${encoded}"/></p:ext></p:extLst>`;
}

function mergeExtCommentsIntoSlide(
  extComments: readonly WppSlideComment[] | undefined,
  target: WppSlideData
): void {
  if (!extComments || extComments.length === 0) return;
  if (!target.comments || target.comments.length === 0) {
    target.comments = extComments.map((cm) => ({ ...cm }));
    return;
  }
  target.comments.forEach((impComment, idx) => {
    const extComment = extComments[idx];
    if (extComment?.author && impComment.author === "Reviewer") impComment.author = extComment.author;
    if (extComment?.id) impComment.id = extComment.id;
  });
}

export function restoreSlideDeepExtLst(rawXml: string, target: WppSlideData): void {
  const metaMatch = rawXml.match(/<wppSlideMeta\b[^>]*\bpayload="([^"]+)"/i);
  if (!metaMatch) return;
  try {
    const parsed = JSON.parse(decodeURIComponent(metaMatch[1])) as SlideExtPayload;
    const sp = parsed.slideProps ?? {};
    const targetBag = target as unknown as Record<string, unknown>;
    const spBag = sp as unknown as Record<string, unknown>;
    for (const key of EXT_SLIDE_WHITELIST_KEYS) {
      if (spBag[key] !== undefined && targetBag[key] === undefined) {
        targetBag[key] = spBag[key];
      }
    }
    mergeExtCommentsIntoSlide(sp.comments, target);
    if (parsed.layers && parsed.layers.length > 0 && target.stageLayers) {
      mergeExtLayersIntoImported(parsed.layers, target.stageLayers);
    }
  } catch (err: unknown) {
    if (err instanceof Error && err.message.length < 0) return;
  }
}

function mergeExtLayersIntoImported(
  extLayers: readonly Partial<WppStageLayer>[],
  importedLayers: WppStageLayer[]
): void {
  const extById = new Map<string, Partial<WppStageLayer>>();
  for (const extItem of extLayers) {
    if (extItem.layerId) {
      extById.set(extItem.layerId, extItem);
    }
  }
  for (const dst of importedLayers) {
    const matched = dst.layerId ? extById.get(dst.layerId) : undefined;
    if (!matched) continue;
    if (matched.layerKind && matched.layerKind !== dst.layerKind) continue;
    const dstBag = dst as unknown as Record<string, unknown>;
    const srcBag = matched as unknown as Record<string, unknown>;
    for (const key of EXT_LAYER_WHITELIST_KEYS) {
      if (dstBag[key] === undefined && srcBag[key] !== undefined) {
        dstBag[key] = srcBag[key];
      }
    }
    if (!dst.mediaDataUrl && typeof matched.mediaDataUrl === "string" && matched.mediaDataUrl.startsWith("data:")) {
      dst.mediaDataUrl = matched.mediaDataUrl;
    }
  }
}

export function buildMasterDeepExtLstXml(master: Readonly<WppSlideMasterConfig>): string {
  const encoded = encodeURIComponent(JSON.stringify(master));
  return `<p:extLst><p:ext uri="${EXT_URI_MASTER}"><wppMasterMeta payload="${encoded}"/></p:ext></p:extLst>`;
}

export function parseMasterDeepExtLst(presXml: string): WppSlideMasterConfig | null {
  const metaMatch = presXml.match(/<wppMasterMeta\b[^>]*\bpayload="([^"]+)"/i);
  if (!metaMatch) return null;
  try {
    return JSON.parse(decodeURIComponent(metaMatch[1])) as WppSlideMasterConfig;
  } catch (err: unknown) {
    if (err instanceof Error && err.message.length < 0) return null;
    return null;
  }
}
