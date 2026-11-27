import { isEnglishLocale } from "../../i18n";
import { buildEqualColumns, SINGLE_COLUMN, type ColumnSettings } from "../ColumnSettings";
import { AUTO_LINE_NUMBER_DISTANCE_TW, DEFAULT_LINE_NUMBERING, resolveLineNumberDistanceTw, type LineNumberingState } from "../LineNumbering";
import { mapModeToOpenXmlTextDirection, mapOpenXmlTextDirectionToMode } from "./DocxHeaderFooterPatchCodec";
import {
  NS_MC,
  NS_OFFICE_REL,
  NS_WORD_2010,
  NS_WORD_2012,
  NS_WORD_MAIN,
  PAPER_TWIPS_BY_KEY,
  type DocxCommentEntry,
  type DocxDocGridSetup,
  type DocxDocumentProtection,
  type DocxHeaderFooterData,
  type DocxNotePrSetup,
  type DocxNotesSettings,
  type DocxPageBordersSpec,
  type DocxProtectionEditMode,
  type DocxRawHfPartBundle,
  type DocxRelationshipEntry,
  type DocxSectionSetup,
  type DocxStyleResolved,
  type DocxWatermarkSpec,
  type LiteElement
} from "./DocxTypes";
import { guessMimeFromPartName, parseRelsXml } from "./DocxStylesAndNumberingCodec";
import {
  createLiteElement,
  escapeXml,
  findChildByLocal,
  findChildrenByLocal,
  findDescendantsByLocal,
  getAttrByLocal,
  isWordBoolOn,
  normalizeHexColor,
  parseXmlDocument
} from "./DocxXmlDom";

const TWIPS_PER_MM = 1440 / 25.4;

export function createDefaultDocxSection(): DocxSectionSetup {
  return {
    paperKey: "a4",
    widthTw: 11906,
    heightTw: 16838,
    isLandscape: false,
    marginTopTw: 1440,
    marginBottomTw: 1440,
    marginLeftTw: 1800,
    marginRightTw: 1800,
    headerDistanceTw: 851,
    footerDistanceTw: 992,
    columns: { ...SINGLE_COLUMN },
    lineNumbering: { ...DEFAULT_LINE_NUMBERING },
    docGrid: { type: "lines", linePitchTw: 312, charSpace: 0 }
  };
}

export function createDefaultHeaderFooterData(): DocxHeaderFooterData {
  return {
    headerText: "",
    footerTemplate: "",
    hasHeaderBottomRule: true,
    isFirstPageDifferent: false,
    isOddEvenDifferent: false
  };
}

export function buildDocumentProtectionXml(protection: DocxDocumentProtection | undefined): string {
  if (!protection || !protection.enforcement) return "";
  const attrs: string[] = [
    `w:edit="${escapeXml(protection.edit)}"`,
    `w:enforcement="${protection.enforcement ? "1" : "0"}"`
  ];
  if (protection.cryptProviderType) attrs.push(`w:cryptProviderType="${escapeXml(protection.cryptProviderType)}"`);
  if (protection.cryptAlgorithmClass) attrs.push(`w:cryptAlgorithmClass="${escapeXml(protection.cryptAlgorithmClass)}"`);
  if (protection.cryptAlgorithmType) attrs.push(`w:cryptAlgorithmType="${escapeXml(protection.cryptAlgorithmType)}"`);
  if (protection.cryptAlgorithmSid !== undefined) attrs.push(`w:cryptAlgorithmSid="${protection.cryptAlgorithmSid}"`);
  if (protection.cryptSpinCount !== undefined) attrs.push(`w:cryptSpinCount="${protection.cryptSpinCount}"`);
  if (protection.hash) attrs.push(`w:hash="${escapeXml(protection.hash)}"`);
  if (protection.salt) attrs.push(`w:salt="${escapeXml(protection.salt)}"`);
  return `<w:documentProtection ${attrs.join(" ")}/>`;
}

export function parseDocumentProtectionEl(el: LiteElement | undefined): DocxDocumentProtection | undefined {
  if (!el) return undefined;
  const editRaw = getAttrByLocal(el, "edit");
  const edit: DocxProtectionEditMode = (editRaw as DocxProtectionEditMode) || "readOnly";
  const enforcement = isWordBoolOn(el) || getAttrByLocal(el, "enforcement") === "1" || getAttrByLocal(el, "enforcement") === "true";
  const sidRaw = getAttrByLocal(el, "cryptAlgorithmSid");
  const spinRaw = getAttrByLocal(el, "cryptSpinCount");
  return {
    edit,
    enforcement,
    cryptProviderType: getAttrByLocal(el, "cryptProviderType") ?? undefined,
    cryptAlgorithmClass: getAttrByLocal(el, "cryptAlgorithmClass") ?? undefined,
    cryptAlgorithmType: getAttrByLocal(el, "cryptAlgorithmType") ?? undefined,
    cryptAlgorithmSid: sidRaw ? Number.parseInt(sidRaw, 10) : undefined,
    cryptSpinCount: spinRaw ? Number.parseInt(spinRaw, 10) : undefined,
    hash: getAttrByLocal(el, "hash") ?? undefined,
    salt: getAttrByLocal(el, "salt") ?? undefined
  };
}

export function buildNotePrXml(tagName: "w:footnotePr" | "w:endnotePr", pr?: DocxNotePrSetup): string {
  if (!pr) return "";
  const parts: string[] = [];
  if (pr.pos) parts.push(`<w:pos w:val="${pr.pos}"/>`);
  if (pr.numFmt) parts.push(`<w:numFmt w:val="${pr.numFmt}"/>`);
  if (pr.numStart !== undefined && pr.numStart > 0) parts.push(`<w:numStart w:val="${pr.numStart}"/>`);
  if (pr.numRestart) parts.push(`<w:numRestart w:val="${pr.numRestart}"/>`);
  if (parts.length === 0) return "";
  return `<${tagName}>${parts.join("")}</${tagName}>`;
}

export function parseNotePrEl(el: LiteElement | undefined): DocxNotePrSetup | undefined {
  if (!el) return undefined;
  const posEl = findChildByLocal(el, "pos");
  const numFmtEl = findChildByLocal(el, "numFmt");
  const numStartEl = findChildByLocal(el, "numStart");
  const numRestartEl = findChildByLocal(el, "numRestart");
  const pos = (getAttrByLocal(posEl, "val") as DocxNotePrSetup["pos"]) || undefined;
  const numFmt = (getAttrByLocal(numFmtEl, "val") as DocxNotePrSetup["numFmt"]) || undefined;
  const rawStart = getAttrByLocal(numStartEl, "val");
  const numStart = rawStart ? Math.max(1, Number.parseInt(rawStart, 10)) : undefined;
  const numRestart = (getAttrByLocal(numRestartEl, "val") as DocxNotePrSetup["numRestart"]) || undefined;
  if (!pos && !numFmt && numStart === undefined && !numRestart) return undefined;
  return { pos, numFmt, numStart, numRestart };
}

export function buildSettingsXml(
  isOddEvenDifferent: boolean,
  protection?: DocxDocumentProtection,
  notesSettings?: DocxNotesSettings,
  isMirrorMargins?: boolean,
  hasPageBackground?: boolean
): string {
  const oddEvenXml = isOddEvenDifferent ? "<w:evenAndOddHeaders/>" : "";
  const mirrorXml = isMirrorMargins ? "<w:mirrorMargins/>" : "";
  const bgShapeXml = hasPageBackground ? "<w:displayBackgroundShape/>" : "";
  const protXml = buildDocumentProtectionXml(protection);
  const fnXml = buildNotePrXml("w:footnotePr", notesSettings?.footnotePr);
  const enXml = buildNotePrXml("w:endnotePr", notesSettings?.endnotePr);
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:settings xmlns:w="${NS_WORD_MAIN}">${bgShapeXml}${oddEvenXml}${mirrorXml}${protXml}${fnXml}${enXml}<w:defaultTabStop w:val="420"/><w:characterSpacingControl w:val="compressPunctuation"/><w:compat><w:useFELayout/></w:compat></w:settings>`;
}

export function parseSettingsXml(xmlText: string | undefined): {
  isOddEvenDifferent: boolean;
  isMirrorMargins?: boolean;
  hasDisplayBackgroundShape?: boolean;
  protection?: DocxDocumentProtection;
  notesSettings?: DocxNotesSettings;
} {
  if (!xmlText) return { isOddEvenDifferent: false };
  const root = parseXmlDocument(xmlText);
  const footnotePr = parseNotePrEl(findChildByLocal(root, "footnotePr"));
  const endnotePr = parseNotePrEl(findChildByLocal(root, "endnotePr"));
  const notesSettings = footnotePr || endnotePr ? { footnotePr, endnotePr } : undefined;
  return {
    isOddEvenDifferent: isWordBoolOn(findChildByLocal(root, "evenAndOddHeaders")),
    isMirrorMargins: isWordBoolOn(findChildByLocal(root, "mirrorMargins")) || undefined,
    hasDisplayBackgroundShape: isWordBoolOn(findChildByLocal(root, "displayBackgroundShape")) || undefined,
    protection: parseDocumentProtectionEl(findChildByLocal(root, "documentProtection")),
    notesSettings
  };
}

function serializePlainHfTextWithTabs(segment: string): string {
  if (!segment) return "";
  const parts = segment.split("\t");
  const out: string[] = [];
  for (let i = 0; i < parts.length; i += 1) {
    if (i > 0) out.push("<w:r><w:tab/></w:r>");
    if (parts[i]) out.push(`<w:r><w:t xml:space="preserve">${escapeXml(parts[i]!)}</w:t></w:r>`);
  }
  return out.join("");
}

function serializeHeaderFooterTemplateRuns(templateText: string): string {
  if (!templateText) return "";
  const tokenRegex = /\{(PAGE|NUMPAGES|SECTIONPAGES)\}/g;
  const chunks: string[] = [];
  let cursor = 0;
  let match = tokenRegex.exec(templateText);
  while (match !== null) {
    if (match.index > cursor) {
      chunks.push(serializePlainHfTextWithTabs(templateText.slice(cursor, match.index)));
    }
    const fieldName = match[1];
    chunks.push(`<w:fldSimple w:instr=" ${fieldName} "><w:r><w:t>1</w:t></w:r></w:fldSimple>`);
    cursor = match.index + match[0].length;
    match = tokenRegex.exec(templateText);
  }
  if (cursor < templateText.length) {
    chunks.push(serializePlainHfTextWithTabs(templateText.slice(cursor)));
  }
  return chunks.join("");
}

export function buildWatermarkPictRunXml(watermark?: DocxWatermarkSpec): string {
  if (!watermark || !watermark.text) return "";
  const hex = normalizeHexColor(watermark.color);
  const fillColor = hex ? `#${hex.toLowerCase()}` : (watermark.color && !watermark.color.startsWith("rgba") ? watermark.color : "#c0c0c0");
  const deg = watermark.rotateDeg ?? -35;
  const opacity = watermark.opacity ?? 0.5;
  const styleStr = `position:absolute;margin-left:0;margin-top:0;width:468pt;height:117pt;rotation:${deg};z-index:-251657216;mso-position-horizontal:center;mso-position-horizontal-relative:margin;mso-position-vertical:center;mso-position-vertical-relative:margin`;
  return `<w:r><w:pict><v:shape id="PowerPlusWaterMarkObject1" o:spid="_x0000_s2049" type="#_x0000_t136" style="${styleStr}" fillcolor="${escapeXml(fillColor)}" stroked="f"><v:fill on="t" opacity="${opacity}"/><v:textpath style="font-family:&quot;SimSun&quot;;font-size:1pt" string="${escapeXml(watermark.text)}"/></v:shape></w:pict></w:r>`;
}

export function buildHeaderOrFooterPartXml(
  kind: "hdr" | "ftr",
  templateText: string,
  hasBottomBorder: boolean,
  watermark?: DocxWatermarkSpec
): string {
  const bdrXml = kind === "hdr" && hasBottomBorder
    ? `<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="94A3B8"/></w:pBdr>`
    : "";
  const wmXml = kind === "hdr" ? buildWatermarkPictRunXml(watermark) : "";
  const vmlNs = wmXml ? ` xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office"` : "";
  const runsXml = serializeHeaderFooterTemplateRuns(templateText);
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:${kind} xmlns:w="${NS_WORD_MAIN}"${vmlNs}><w:p><w:pPr><w:jc w:val="center"/>${bdrXml}</w:pPr>${wmXml}${runsXml}</w:p></w:${kind}>`;
}

function extractFieldTokenFromInstr(instrText: string): string | null {
  const upper = instrText.toUpperCase();
  if (/\bSECTIONPAGES\b/.test(upper)) return "{SECTIONPAGES}";
  if (/\bNUMPAGES\b/.test(upper)) return "{NUMPAGES}";
  if (/\bPAGE\b/.test(upper)) return "{PAGE}";
  return null;
}

function parseVmlOpacityValue(rawOpacity: string | null): number | undefined {
  if (!rawOpacity) return undefined;
  const trimmed = rawOpacity.trim();
  if (trimmed.endsWith("f")) {
    const num = Number.parseFloat(trimmed.slice(0, -1));
    return Number.isFinite(num) ? Math.round((num / 65536) * 100) / 100 : undefined;
  }
  if (trimmed.endsWith("%")) {
    const pct = Number.parseFloat(trimmed.slice(0, -1));
    return Number.isFinite(pct) ? Math.round(pct) / 100 : undefined;
  }
  const direct = Number.parseFloat(trimmed);
  return Number.isFinite(direct) ? direct : undefined;
}

export function parseWatermarkFromXmlRoot(root: LiteElement): DocxWatermarkSpec | undefined {
  for (const shapeEl of findDescendantsByLocal(root, "shape")) {
    const shapeId = getAttrByLocal(shapeEl, "id") ?? "";
    const textPathEl = findChildByLocal(shapeEl, "textpath");
    if (!textPathEl && !shapeId.includes("PowerPlusWaterMarkObject")) continue;
    const text = (getAttrByLocal(textPathEl, "string") ?? "").trim();
    if (!text) continue;
    const fillColor = getAttrByLocal(shapeEl, "fillcolor") ?? undefined;
    const styleRaw = getAttrByLocal(shapeEl, "style") ?? "";
    const rotMatch = styleRaw.match(/rotation\s*:\s*(-?\d+(?:\.\d+)?)/i);
    const rotateDeg = rotMatch ? Number.parseFloat(rotMatch[1]) : undefined;
    const fillEl = findChildByLocal(shapeEl, "fill");
    const opacity = parseVmlOpacityValue(getAttrByLocal(fillEl, "opacity"));
    return {
      text,
      ...(fillColor ? { color: fillColor } : {}),
      ...(rotateDeg !== undefined && Number.isFinite(rotateDeg) ? { rotateDeg } : {}),
      ...(opacity !== undefined ? { opacity } : {})
    };
  }
  return undefined;
}

function pruneMcFallbackNodes(el: LiteElement): LiteElement {
  const hasChoice = el.localName === "AlternateContent" && Boolean(findChildByLocal(el, "Choice"));
  const nextChildren = el.childNodes
    .filter((ch) => !(ch.kind === "element" && ch.localName === "Fallback" && (hasChoice || el.localName !== "AlternateContent")))
    .map((ch) => (ch.kind === "element" ? pruneMcFallbackNodes(ch) : ch));
  return createLiteElement(el.tagName, new Map(el.attrs), nextChildren);
}

function isBorderElementVisible(bdrEl: LiteElement | undefined): boolean {
  const val = getAttrByLocal(bdrEl, "val");
  return Boolean(bdrEl && val && val !== "none" && val !== "nil");
}

function detectHeaderTableBottomRule(
  prunedRoot: LiteElement,
  stylesById?: ReadonlyMap<string, DocxStyleResolved>
): boolean {
  for (const tblEl of findDescendantsByLocal(prunedRoot, "tbl")) {
    const tblPr = findChildByLocal(tblEl, "tblPr");
    const tblBdrBottom = findChildByLocal(findChildByLocal(tblPr, "tblBorders"), "bottom");
    if (isBorderElementVisible(tblBdrBottom)) return true;
    const tblStyleId = getAttrByLocal(findChildByLocal(tblPr, "tblStyle"), "val");
    const styleBottom = tblStyleId ? stylesById?.get(tblStyleId)?.tableBorders?.bottom : undefined;
    if (!tblBdrBottom && styleBottom && styleBottom.val !== "none" && styleBottom.val !== "nil") return true;
    const rows = findChildrenByLocal(tblEl, "tr");
    const lastRow = rows[rows.length - 1];
    for (const tcEl of findChildrenByLocal(lastRow, "tc")) {
      const tcBottom = findChildByLocal(findChildByLocal(findChildByLocal(tcEl, "tcPr"), "tcBorders"), "bottom");
      if (isBorderElementVisible(tcBottom)) return true;
    }
  }
  return false;
}

function isWatermarkPictElement(pictEl: LiteElement): boolean {
  for (const shapeEl of findDescendantsByLocal(pictEl, "shape")) {
    if ((getAttrByLocal(shapeEl, "id") ?? "").includes("PowerPlusWaterMarkObject") || findChildByLocal(shapeEl, "textpath")) {
      return true;
    }
  }
  return false;
}

function detectHeaderFooterRichStructure(prunedRoot: LiteElement, allParas: readonly LiteElement[]): boolean {
  if (allParas.length > 1) return true;
  for (const tag of ["tbl", "drawing", "tabs", "tab", "ptab", "sdt"] as const) {
    if (findDescendantsByLocal(prunedRoot, tag).length > 0) return true;
  }
  if (findDescendantsByLocal(prunedRoot, "pict").some((pictEl) => !isWatermarkPictElement(pictEl))) {
    return true;
  }
  return allParas.some((pEl) => {
    const jcVal = getAttrByLocal(findChildByLocal(pPrOf(pEl), "jc"), "val");
    return Boolean(jcVal && jcVal !== "center");
  });
}

export function parseHeaderOrFooterPartXml(
  xmlText: string | undefined,
  stylesById?: ReadonlyMap<string, DocxStyleResolved>
): {
  text: string;
  hasBottomRule: boolean;
  isRichStructure: boolean;
  watermark?: DocxWatermarkSpec;
} {
  if (!xmlText) return { text: "", hasBottomRule: false, isRichStructure: false };
  const rawRoot = parseXmlDocument(xmlText);
  const root = pruneMcFallbackNodes(rawRoot);
  let hasBottomRule = detectHeaderTableBottomRule(root, stylesById);
  const allParas = findDescendantsByLocal(root, "p");
  const paragraphs: string[] = [];
  for (const pEl of allParas) {
    const pPr = pPrOf(pEl);
    const bdrBottom = findChildByLocal(findChildByLocal(pPr, "pBdr"), "bottom");
    if (isBorderElementVisible(bdrBottom)) {
      hasBottomRule = true;
    } else if (!bdrBottom && stylesById) {
      const pStyleVal = getAttrByLocal(findChildByLocal(pPr, "pStyle"), "val");
      if (pStyleVal && stylesById.get(pStyleVal)?.hasBottomBorder) hasBottomRule = true;
    }
    const extracted = extractParagraphWithPageFields(pEl);
    if (extracted) paragraphs.push(extracted);
  }
  const watermark = parseWatermarkFromXmlRoot(rawRoot);
  const hasRichNodes = detectHeaderFooterRichStructure(root, allParas);
  const text = paragraphs.join(" ").replace(/^[ \r\n]+|[ \r\n]+$/g, "");
  return { text, hasBottomRule, isRichStructure: hasRichNodes, ...(watermark ? { watermark } : {}) };
}

function pPrOf(pEl: LiteElement): LiteElement | undefined {
  return findChildByLocal(pEl, "pPr");
}

interface HfFieldParseState {
  inComplexField: boolean;
  inFieldResult: boolean;
  complexInstr: string;
  complexResult: string[];
  pieces: string[];
}

function handleHfRunElement(runEl: LiteElement, state: HfFieldParseState): void {
  const fldChar = findChildByLocal(runEl, "fldChar");
  const fldType = getAttrByLocal(fldChar, "fldCharType");
  if (fldType === "begin") {
    state.inComplexField = true;
    state.inFieldResult = false;
    state.complexInstr = "";
    state.complexResult = [];
    return;
  }
  if (fldType === "separate" && state.inComplexField) {
    state.inFieldResult = true;
    return;
  }
  if (fldType === "end" && state.inComplexField) {
    const token = extractFieldTokenFromInstr(state.complexInstr);
    state.pieces.push(token ?? state.complexResult.join(""));
    state.inComplexField = false;
    state.inFieldResult = false;
    return;
  }
  if (state.inComplexField && !state.inFieldResult) {
    const instr = findChildByLocal(runEl, "instrText");
    if (instr) state.complexInstr += instr.textContent;
    return;
  }
  const target = state.inComplexField ? state.complexResult : state.pieces;
  for (const atom of runEl.children) {
    if (atom.localName === "t") target.push(atom.textContent);
    else if (atom.localName === "tab" || atom.localName === "ptab") target.push("\t");
  }
}

function walkHfInlineElements(containerEl: LiteElement, state: HfFieldParseState): void {
  for (const child of containerEl.children) {
    const loc = child.localName;
    if (loc === "fldSimple") {
      const token = extractFieldTokenFromInstr(getAttrByLocal(child, "instr") ?? "");
      if (token) state.pieces.push(token);
      else walkHfInlineElements(child, state);
    } else if (loc === "r") {
      handleHfRunElement(child, state);
    } else if (loc === "tab" || loc === "ptab") {
      if (!state.inComplexField) state.pieces.push("\t");
    } else if (loc === "sdt") {
      const sdtContent = findChildByLocal(child, "sdtContent");
      if (sdtContent) walkHfInlineElements(sdtContent, state);
    } else if (loc === "sdtContent" || loc === "smartTag" || loc === "hyperlink" || loc === "ins" || loc === "AlternateContent" || loc === "Choice") {
      walkHfInlineElements(child, state);
    }
  }
}

function extractParagraphWithPageFields(pEl: LiteElement): string {
  const state: HfFieldParseState = {
    inComplexField: false,
    inFieldResult: false,
    complexInstr: "",
    complexResult: [],
    pieces: []
  };
  walkHfInlineElements(pEl, state);
  return state.pieces.join("");
}

export function normalizeCommentDateIso(rawDate?: string | null): string {
  const candidate = (rawDate ?? "").trim();
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(candidate)) {
    return candidate.replace(/\.\d+(?=Z|[+-]\d{2}:\d{2}$)/, "");
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(candidate)) {
    return `${candidate}T00:00:00Z`;
  }
  const parsedMs = candidate ? Date.parse(candidate) : Number.NaN;
  if (Number.isFinite(parsedMs)) {
    return new Date(parsedMs).toISOString().replace(/\.\d{3}Z$/, "Z");
  }
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

interface ExpandedOoxmlCommentItem {
  id: number;
  author: string;
  dateIso: string;
  text: string;
  paraId: string;
  parentParaId?: string;
  isDone: boolean;
}

function formatCommentParaId(seqNum: number): string {
  const safeVal = Math.max(1, seqNum & 0x7fffffff);
  return safeVal.toString(16).toUpperCase().padStart(8, "0");
}

function parseRawRepliesArray(repliesJson?: string): Array<{ author: string; dateIso: string; text: string }> {
  if (!repliesJson) return [];
  const defaultAuthor = isEnglishLocale() ? "Reviewer" : "审阅者";
  try {
    const normalized = repliesJson.trim().startsWith("[") ? repliesJson : decodeURIComponent(repliesJson);
    const parsed = JSON.parse(normalized) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
      .map((item) => {
        const rawTime = typeof item.dateIso === "string" ? item.dateIso : typeof item.date === "string" ? item.date : undefined;
        return {
          author: String(item.author ?? defaultAuthor),
          dateIso: normalizeCommentDateIso(rawTime),
          text: String(item.text ?? "")
        };
      });
  } catch (parseErr: unknown) {
    return parseErr instanceof Error ? [] : [];
  }
}

function expandCommentsToOoxmlItems(comments: readonly DocxCommentEntry[]): ExpandedOoxmlCommentItem[] {
  const usedIds = new Set<number>(comments.map((cm) => cm.id));
  let nextFreeId = comments.reduce((maxVal, cm) => Math.max(maxVal, cm.id), 0) + 1;
  let paraSeq = 1;
  const items: ExpandedOoxmlCommentItem[] = [];
  for (const cm of comments) {
    const rootParaId = cm.paraId && /^[0-9A-Fa-f]{8}$/.test(cm.paraId) ? cm.paraId.toUpperCase() : formatCommentParaId(paraSeq++);
    const isDone = Boolean(cm.isResolved);
    items.push({
      id: cm.id,
      author: cm.author,
      dateIso: normalizeCommentDateIso(cm.dateIso),
      text: cm.text,
      paraId: rootParaId,
      isDone
    });
    for (const reply of parseRawRepliesArray(cm.repliesJson)) {
      while (usedIds.has(nextFreeId)) nextFreeId += 1;
      const replyId = nextFreeId++;
      usedIds.add(replyId);
      items.push({
        id: replyId,
        author: reply.author,
        dateIso: reply.dateIso,
        text: reply.text,
        paraId: formatCommentParaId(paraSeq++),
        parentParaId: rootParaId,
        isDone
      });
    }
  }
  return items;
}

export function buildCommentsXml(comments: readonly DocxCommentEntry[]): string {
  const expanded = expandCommentsToOoxmlItems(comments);
  let extraParaSeq = 0x10000;
  const body = expanded
    .map((item) => {
      const lines = item.text.replace(/\r\n/g, "\n").split("\n");
      const paraXmls = lines.map((lineStr, lineIdx) => {
        const paraId = lineIdx === lines.length - 1 ? item.paraId : formatCommentParaId(extraParaSeq++);
        return `<w:p w14:paraId="${paraId}"><w:r><w:t xml:space="preserve">${escapeXml(lineStr)}</w:t></w:r></w:p>`;
      });
      return `<w:comment w:id="${item.id}" w:author="${escapeXml(item.author)}" w:date="${escapeXml(item.dateIso)}">${paraXmls.join("")}</w:comment>`;
    })
    .join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:comments xmlns:w="${NS_WORD_MAIN}" xmlns:w14="${NS_WORD_2010}">${body}</w:comments>`;
}

export function buildCommentsExtendedXml(comments: readonly DocxCommentEntry[]): string {
  const expanded = expandCommentsToOoxmlItems(comments);
  const itemsXml = expanded
    .map((item) => {
      const parentAttr = item.parentParaId ? ` w15:paraIdParent="${escapeXml(item.parentParaId)}"` : "";
      const doneVal = item.isDone ? "1" : "0";
      return `<w15:commentEx w15:paraId="${escapeXml(item.paraId)}"${parentAttr} w15:done="${doneVal}"/>`;
    })
    .join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w15:commentsEx xmlns:w15="${NS_WORD_2012}" xmlns:mc="${NS_MC}" mc:Ignorable="w15">${itemsXml}</w15:commentsEx>`;
}

function applyCommentsExtendedToMap(
  commentsById: Map<number, DocxCommentEntry>,
  commentsExtendedXmlText: string | undefined
): void {
  if (!commentsExtendedXmlText) return;
  const byParaId = new Map<string, DocxCommentEntry>();
  for (const entry of commentsById.values()) {
    if (entry.paraId) byParaId.set(entry.paraId.toUpperCase(), entry);
  }
  const repliesByParentPara = new Map<string, Array<{ id: string; author: string; dateIso: string; text: string }>>();
  const extRoot = parseXmlDocument(commentsExtendedXmlText);
  for (const exEl of findChildrenByLocal(extRoot, "commentEx")) {
    const paraId = (getAttrByLocal(exEl, "paraId") ?? "").toUpperCase();
    const target = byParaId.get(paraId);
    if (!target) continue;
    const doneRaw = getAttrByLocal(exEl, "done");
    if (doneRaw === "1" || doneRaw === "true") target.isResolved = true;
    else if (doneRaw === "0" || doneRaw === "false") target.isResolved = false;
    const parentPara = (getAttrByLocal(exEl, "paraIdParent") ?? "").toUpperCase();
    if (parentPara && byParaId.has(parentPara)) {
      target.parentParaId = parentPara;
      target.isReplyChild = true;
      const list = repliesByParentPara.get(parentPara) ?? [];
      list.push({ id: `reply_${target.id}`, author: target.author, dateIso: target.dateIso, text: target.text });
      repliesByParentPara.set(parentPara, list);
    }
  }
  for (const [parentPara, replyList] of repliesByParentPara.entries()) {
    const parentEntry = byParaId.get(parentPara);
    if (parentEntry && replyList.length > 0) {
      parentEntry.repliesJson = JSON.stringify(replyList);
    }
  }
}

function extractCommentParagraphText(paraEl: LiteElement): string {
  const parts: string[] = [];
  for (const runEl of findDescendantsByLocal(paraEl, "r")) {
    for (const child of runEl.children) {
      if (child.localName === "t") parts.push(child.textContent);
      else if (child.localName === "br") parts.push("\n");
      else if (child.localName === "tab") parts.push("\t");
    }
  }
  return parts.length > 0 ? parts.join("") : findDescendantsByLocal(paraEl, "t").map((el) => el.textContent).join("");
}

export function parseCommentsXml(
  xmlText: string | undefined,
  commentsExtendedXmlText?: string
): Map<number, DocxCommentEntry> {
  const map = new Map<number, DocxCommentEntry>();
  if (!xmlText) return map;
  const root = parseXmlDocument(xmlText);
  for (const cmEl of findChildrenByLocal(root, "comment")) {
    const id = Number.parseInt(getAttrByLocal(cmEl, "id") ?? "-1", 10);
    if (id < 0) continue;
    const author = getAttrByLocal(cmEl, "author") ?? (isEnglishLocale() ? "Reviewer" : "审阅者");
    const dateIso = getAttrByLocal(cmEl, "date") ?? "";
    const doneRaw = getAttrByLocal(cmEl, "done");
    const isResolved = doneRaw === "1" || doneRaw === "true" ? true : doneRaw === "0" || doneRaw === "false" ? false : undefined;
    const rawReplies = getAttrByLocal(cmEl, "replies");
    let repliesJson: string | undefined;
    if (rawReplies !== null && rawReplies !== "") {
      try {
        repliesJson = decodeURIComponent(rawReplies);
      } catch (decErr: unknown) {
        repliesJson = decErr instanceof Error ? rawReplies : rawReplies;
      }
    }
    const paraEls = findChildrenByLocal(cmEl, "p");
    const lastPara = paraEls[paraEls.length - 1];
    const paraId = getAttrByLocal(lastPara, "paraId") ?? undefined;
    const text = paraEls.length > 0
      ? paraEls.map(extractCommentParagraphText).join("\n")
      : findDescendantsByLocal(cmEl, "t").map((el) => el.textContent).join("");
    map.set(id, { id, author, dateIso, text, isResolved, repliesJson, paraId });
  }
  applyCommentsExtendedToMap(map, commentsExtendedXmlText);
  return map;
}

export function buildEndnotesXml(endnotes: ReadonlyMap<number, string>): string {
  const items = Array.from(endnotes.entries())
    .map(
      ([id, text]) =>
        `<w:endnote w:id="${id}"><w:p><w:r><w:endnoteRef/></w:r><w:r><w:t xml:space="preserve"> ${escapeXml(text)}</w:t></w:r></w:p></w:endnote>`
    )
    .join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:endnotes xmlns:w="${NS_WORD_MAIN}">${items}</w:endnotes>`;
}

export function buildFootnotesXml(footnotes: ReadonlyMap<number, string>): string {
  const items = Array.from(footnotes.entries())
    .map(
      ([id, text]) =>
        `<w:footnote w:id="${id}"><w:p><w:r><w:footnoteRef/></w:r><w:r><w:t xml:space="preserve"> ${escapeXml(text)}</w:t></w:r></w:p></w:footnote>`
    )
    .join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:footnotes xmlns:w="${NS_WORD_MAIN}">${items}</w:footnotes>`;
}

export function parseNotesXml(xmlText: string | undefined, itemLocalName: "endnote" | "footnote"): Map<number, string> {
  const map = new Map<number, string>();
  if (!xmlText) return map;
  const root = parseXmlDocument(xmlText);
  for (const noteEl of findChildrenByLocal(root, itemLocalName)) {
    const noteType = getAttrByLocal(noteEl, "type");
    if (noteType === "separator" || noteType === "continuationSeparator") continue;
    const id = Number.parseInt(getAttrByLocal(noteEl, "id") ?? "0", 10);
    if (id <= 0) continue;
    const text = findDescendantsByLocal(noteEl, "t").map((el) => el.textContent).join("").trim();
    map.set(id, text);
  }
  return map;
}

function buildColumnsXml(cols: ColumnSettings): string {
  const count = cols.widthsTw.length;
  if (count <= 1) return "";
  const sepAttr = cols.hasLineBetween ? ` w:sep="1"` : "";
  if (cols.isEqualWidth) {
    const space = cols.spacingsTw[0] ?? 425;
    return `<w:cols w:num="${count}" w:space="${space}" w:equalWidth="1"${sepAttr}/>`;
  }
  const items = cols.widthsTw
    .map((widthTw, idx) => `<w:col w:w="${widthTw}" w:space="${cols.spacingsTw[idx] ?? 0}"/>`)
    .join("");
  return `<w:cols w:num="${count}" w:equalWidth="0"${sepAttr}>${items}</w:cols>`;
}

function buildLineNumberXml(ln: LineNumberingState): string {
  if (!ln.isEnabled) return "";
  const distTw = resolveLineNumberDistanceTw(ln);
  const restartVal = ln.restartMode === "continuous" ? "continuous" : ln.restartMode === "section" ? "newSection" : "newPage";
  return `<w:lnNumType w:countBy="${ln.countBy}" w:start="${ln.startAt - 1}" w:distance="${distTw}" w:restart="${restartVal}"/>`;
}

export interface HeaderFooterRelIds {
  defaultHeaderId?: string;
  defaultFooterId?: string;
  firstHeaderId?: string;
  firstFooterId?: string;
  evenHeaderId?: string;
  evenFooterId?: string;
}

function buildDocGridXml(grid?: DocxDocGridSetup): string {
  if (!grid) return '<w:docGrid w:type="lines" w:linePitch="312"/>';
  const keepCharSpace =
    grid.charSpace !== undefined &&
    Number.isFinite(grid.charSpace) &&
    (grid.charSpace !== 0 || grid.type === "linesAndChars" || grid.type === "snapToChars");
  const charAttr = keepCharSpace ? ` w:charSpace="${grid.charSpace}"` : "";
  return `<w:docGrid w:type="${grid.type}" w:linePitch="${grid.linePitchTw}"${charAttr}/>`;
}

function buildPgBordersXml(borders?: DocxPageBordersSpec): string {
  if (!borders) return "";
  const rawStyle = borders.style.trim();
  const val = rawStyle === "solid" ? "single" : rawStyle === "art" ? "double" : (rawStyle || "single");
  const cleanColor = (normalizeHexColor(borders.colorHex) ?? borders.colorHex.replace(/^#/, "").toUpperCase()) || "3662EC";
  const sz = Math.max(2, Math.round((borders.widthPt || 1) * 8));
  const sides = (["top", "left", "bottom", "right"] as const)
    .map((side) => `<w:${side} w:val="${escapeXml(val)}" w:sz="${sz}" w:space="24" w:color="${escapeXml(cleanColor)}"/>`)
    .join("");
  return `<w:pgBorders w:offsetFrom="page">${sides}</w:pgBorders>`;
}

function parsePgBordersFromSectPr(pgBordersEl: LiteElement | undefined): DocxPageBordersSpec | undefined {
  if (!pgBordersEl) return undefined;
  for (const side of ["top", "bottom", "left", "right"] as const) {
    const sideEl = findChildByLocal(pgBordersEl, side);
    if (!sideEl) continue;
    const val = getAttrByLocal(sideEl, "val");
    if (!val || val === "none" || val === "nil") continue;
    const rawCol = getAttrByLocal(sideEl, "color");
    const colorHex = rawCol && rawCol !== "auto" ? rawCol.replace(/^#/, "").toUpperCase() : "000000";
    const szRaw = Number.parseInt(getAttrByLocal(sideEl, "sz") ?? "8", 10);
    const widthPt = Number.isFinite(szRaw) && szRaw > 0 ? Math.round((szRaw / 8) * 100) / 100 : 1;
    return { style: val, colorHex, widthPt };
  }
  return undefined;
}

export interface OrderedSectPrParts {
  headerFooterRefsXml?: string;
  footnotePrXml?: string;
  endnotePrXml?: string;
  typeXml?: string;
  pgSzXml?: string;
  pgMarXml?: string;
  pgBordersXml?: string;
  lnNumTypeXml?: string;
  pgNumTypeXml?: string;
  colsXml?: string;
  textDirectionXml?: string;
  titlePgXml?: string;
  docGridXml?: string;
}

export function assembleOrderedSectPrXml(parts: OrderedSectPrParts, includeRelNs = true): string {
  const orderedChildren = [
    parts.headerFooterRefsXml ?? "",
    parts.footnotePrXml ?? "",
    parts.endnotePrXml ?? "",
    parts.typeXml ?? "",
    parts.pgSzXml ?? "",
    parts.pgMarXml ?? "",
    parts.pgBordersXml ?? "",
    parts.lnNumTypeXml ?? "",
    parts.pgNumTypeXml ?? "",
    parts.colsXml ?? "",
    parts.textDirectionXml ?? "",
    parts.titlePgXml ?? "",
    parts.docGridXml ?? ""
  ].join("");
  const relNsAttr = includeRelNs ? ` xmlns:r="${NS_OFFICE_REL}"` : "";
  return `<w:sectPr${relNsAttr}>${orderedChildren}</w:sectPr>`;
}

export function buildSectPrPgSzAndMarXml(sec: DocxSectionSetup): { pgSzXml: string; pgMarXml: string } {
  const pgW = sec.isLandscape ? Math.max(sec.widthTw, sec.heightTw) : Math.min(sec.widthTw, sec.heightTw);
  const pgH = sec.isLandscape ? Math.min(sec.widthTw, sec.heightTw) : Math.max(sec.widthTw, sec.heightTw);
  const orientAttr = sec.isLandscape ? ` w:orient="landscape"` : "";
  const pgSzXml = `<w:pgSz w:w="${pgW}" w:h="${pgH}"${orientAttr}/>`;
  const gutterTw = Math.max(0, Math.round(sec.gutterTw ?? 0));
  const pgMarXml = `<w:pgMar w:top="${sec.marginTopTw}" w:right="${sec.marginRightTw}" w:bottom="${sec.marginBottomTw}" w:left="${sec.marginLeftTw}" w:header="${sec.headerDistanceTw}" w:footer="${sec.footerDistanceTw}" w:gutter="${gutterTw}"/>`;
  return { pgSzXml, pgMarXml };
}

function buildPgNumTypeXml(sec: DocxSectionSetup): string {
  const fmtAttr = sec.pageNumberFormat ? ` w:fmt="${escapeXml(sec.pageNumberFormat)}"` : "";
  const startAttr = sec.pageNumberStart !== undefined ? ` w:start="${sec.pageNumberStart}"` : "";
  return fmtAttr || startAttr ? `<w:pgNumType${fmtAttr}${startAttr}/>` : "";
}

export function buildSectPrXml(
  sec: DocxSectionSetup,
  hfRefs: HeaderFooterRelIds,
  isFirstPageDifferent: boolean
): string {
  const refs: string[] = [];
  if (hfRefs.defaultHeaderId) refs.push(`<w:headerReference w:type="default" r:id="${hfRefs.defaultHeaderId}"/>`);
  if (hfRefs.firstHeaderId) refs.push(`<w:headerReference w:type="first" r:id="${hfRefs.firstHeaderId}"/>`);
  if (hfRefs.evenHeaderId) refs.push(`<w:headerReference w:type="even" r:id="${hfRefs.evenHeaderId}"/>`);
  if (hfRefs.defaultFooterId) refs.push(`<w:footerReference w:type="default" r:id="${hfRefs.defaultFooterId}"/>`);
  if (hfRefs.firstFooterId) refs.push(`<w:footerReference w:type="first" r:id="${hfRefs.firstFooterId}"/>`);
  if (hfRefs.evenFooterId) refs.push(`<w:footerReference w:type="even" r:id="${hfRefs.evenFooterId}"/>`);
  const { pgSzXml, pgMarXml } = buildSectPrPgSzAndMarXml(sec);
  return assembleOrderedSectPrXml({
    headerFooterRefsXml: refs.join(""),
    footnotePrXml: buildNotePrXml("w:footnotePr", sec.notesSettings?.footnotePr),
    endnotePrXml: buildNotePrXml("w:endnotePr", sec.notesSettings?.endnotePr),
    pgSzXml,
    pgMarXml,
    pgBordersXml: buildPgBordersXml(sec.pageBorders),
    lnNumTypeXml: buildLineNumberXml(sec.lineNumbering),
    pgNumTypeXml: buildPgNumTypeXml(sec),
    colsXml: buildColumnsXml(sec.columns),
    textDirectionXml: mapModeToOpenXmlTextDirection(sec.textDirection)
      ? `<w:textDirection w:val="${escapeXml(mapModeToOpenXmlTextDirection(sec.textDirection)!)}"/>`
      : "",
    titlePgXml: isFirstPageDifferent ? "<w:titlePg/>" : "",
    docGridXml: buildDocGridXml(sec.docGrid)
  });
}

function matchPaperKeyByTwips(shortSideTw: number, longSideTw: number): string {
  let bestKey = "a4";
  let bestDiff = Number.POSITIVE_INFINITY;
  for (const [key, spec] of Object.entries(PAPER_TWIPS_BY_KEY)) {
    const diff = Math.abs(spec.widthTw - shortSideTw) + Math.abs(spec.heightTw - longSideTw);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestKey = key;
    }
  }
  return bestDiff <= 400 ? bestKey : "custom";
}

function parseColumnsFromSectPr(colsEl: LiteElement | undefined, bodyWidthTw: number): ColumnSettings {
  if (!colsEl) return { ...SINGLE_COLUMN };
  const sep = isWordBoolOn(colsEl.attrs.has("w:sep") || colsEl.attrs.has("sep") ? { ...colsEl, attrs: new Map([["val", getAttrByLocal(colsEl, "sep") ?? "0"]]) } : undefined);
  const colItems = findChildrenByLocal(colsEl, "col");
  const equalAttr = getAttrByLocal(colsEl, "equalWidth");
  if (equalAttr === "0" && colItems.length > 1) {
    const widthsTw = colItems.map((el) => Number.parseInt(getAttrByLocal(el, "w") ?? "2400", 10));
    const spacingsTw = colItems.slice(0, -1).map((el) => Number.parseInt(getAttrByLocal(el, "space") ?? "425", 10));
    return { isEqualWidth: false, widthsTw, spacingsTw, hasLineBetween: sep };
  }
  const num = Number.parseInt(getAttrByLocal(colsEl, "num") ?? "1", 10);
  if (num <= 1) return { ...SINGLE_COLUMN };
  const space = Number.parseInt(getAttrByLocal(colsEl, "space") ?? "425", 10);
  return buildEqualColumns(num, space, bodyWidthTw, sep);
}

function parseLineNumFromSectPr(lnEl: LiteElement | undefined): LineNumberingState {
  if (!lnEl) return { ...DEFAULT_LINE_NUMBERING };
  const countBy = Math.max(1, Number.parseInt(getAttrByLocal(lnEl, "countBy") ?? "1", 10));
  const rawStart = Number.parseInt(getAttrByLocal(lnEl, "start") ?? "0", 10);
  const distRaw = getAttrByLocal(lnEl, "distance");
  const distTw = distRaw ? Number.parseInt(distRaw, 10) : AUTO_LINE_NUMBER_DISTANCE_TW;
  const restartAttr = getAttrByLocal(lnEl, "restart") ?? "newPage";
  const restartMode = restartAttr === "continuous" ? "continuous" : restartAttr === "newSection" ? "section" : "page";
  const distanceMm = distRaw && distTw !== AUTO_LINE_NUMBER_DISTANCE_TW ? Math.round((distTw / TWIPS_PER_MM) * 10) / 10 : null;
  return { isEnabled: true, startAt: rawStart + 1, countBy, distanceMm, restartMode, isBlankLineSkipped: false };
}

export function parseSectPrSetup(
  sectPr: LiteElement | undefined,
  relsById: ReadonlyMap<string, DocxRelationshipEntry>,
  files: ReadonlyMap<string, Uint8Array>,
  isOddEvenDifferent: boolean,
  stylesById?: ReadonlyMap<string, DocxStyleResolved>
): {
  section: DocxSectionSetup;
  headerFooter: DocxHeaderFooterData;
  hasCustomHeaderFooter: boolean;
  watermark?: DocxWatermarkSpec;
} {
  const section = createDefaultDocxSection();
  const headerFooter = { ...createDefaultHeaderFooterData(), isOddEvenDifferent };
  if (!sectPr) return { section, headerFooter, hasCustomHeaderFooter: false };
  const pgSz = findChildByLocal(sectPr, "pgSz");
  if (pgSz) {
    const rawW = Number.parseInt(getAttrByLocal(pgSz, "w") ?? "11906", 10);
    const rawH = Number.parseInt(getAttrByLocal(pgSz, "h") ?? "16838", 10);
    const orient = getAttrByLocal(pgSz, "orient");
    section.isLandscape = orient === "landscape" || rawW > rawH;
    section.widthTw = rawW;
    section.heightTw = rawH;
    section.paperKey = matchPaperKeyByTwips(Math.min(rawW, rawH), Math.max(rawW, rawH));
  }
  applyPgMarAndExtras(sectPr, section);
  const hfParsed = populateHeaderFooterFromRefs(sectPr, relsById, files, headerFooter, stylesById);
  headerFooter.isFirstPageDifferent = isWordBoolOn(findChildByLocal(sectPr, "titlePg"));
  return { section, headerFooter, hasCustomHeaderFooter: hfParsed.hasFound, watermark: hfParsed.watermark };
}

function applyPgMarAndExtras(sectPr: LiteElement, section: DocxSectionSetup): void {
  const pgMar = findChildByLocal(sectPr, "pgMar");
  if (pgMar) {
    section.marginTopTw = Number.parseInt(getAttrByLocal(pgMar, "top") ?? "1440", 10);
    section.marginBottomTw = Number.parseInt(getAttrByLocal(pgMar, "bottom") ?? "1440", 10);
    section.marginLeftTw = Number.parseInt(getAttrByLocal(pgMar, "left") ?? "1800", 10);
    section.marginRightTw = Number.parseInt(getAttrByLocal(pgMar, "right") ?? "1800", 10);
    section.headerDistanceTw = Number.parseInt(getAttrByLocal(pgMar, "header") ?? "851", 10);
    section.footerDistanceTw = Number.parseInt(getAttrByLocal(pgMar, "footer") ?? "992", 10);
    const gutterRaw = Number.parseInt(getAttrByLocal(pgMar, "gutter") ?? "0", 10);
    if (gutterRaw > 0) section.gutterTw = gutterRaw;
  }
  section.pageBorders = parsePgBordersFromSectPr(findChildByLocal(sectPr, "pgBorders"));
  const pgNumEl = findChildByLocal(sectPr, "pgNumType");
  if (pgNumEl) {
    const rawFmt = getAttrByLocal(pgNumEl, "fmt");
    const rawStart = getAttrByLocal(pgNumEl, "start");
    if (rawFmt) section.pageNumberFormat = rawFmt;
    if (rawStart !== null) section.pageNumberStart = Number.parseInt(rawStart, 10);
  }
  const bodyWidthTw = Math.max(1440, section.widthTw - section.marginLeftTw - section.marginRightTw);
  section.columns = parseColumnsFromSectPr(findChildByLocal(sectPr, "cols"), bodyWidthTw);
  section.lineNumbering = parseLineNumFromSectPr(findChildByLocal(sectPr, "lnNumType"));
  const gridEl = findChildByLocal(sectPr, "docGrid");
  if (gridEl) {
    const rawType = getAttrByLocal(gridEl, "type") ?? "lines";
    const gridType = (rawType === "linesAndChars" || rawType === "snapToChars" || rawType === "default" || rawType === "lines") ? rawType : "lines";
    const linePitch = Number.parseInt(getAttrByLocal(gridEl, "linePitch") ?? "312", 10);
    const charSpaceAttr = getAttrByLocal(gridEl, "charSpace");
    const charSpace = charSpaceAttr !== null ? Number.parseInt(charSpaceAttr, 10) : undefined;
    section.docGrid = { type: gridType, linePitchTw: linePitch, charSpace };
  }
  const fnPr = parseNotePrEl(findChildByLocal(sectPr, "footnotePr"));
  const enPr = parseNotePrEl(findChildByLocal(sectPr, "endnotePr"));
  if (fnPr || enPr) section.notesSettings = { footnotePr: fnPr, endnotePr: enPr };
  const textDirVal = getAttrByLocal(findChildByLocal(sectPr, "textDirection"), "val") ?? undefined;
  const parsedDir = mapOpenXmlTextDirectionToMode(textDirVal);
  if (parsedDir) section.textDirection = parsedDir;
}

export interface ExtractedSectHfSlots {
  defaultHeader?: string;
  firstHeader?: string;
  evenHeader?: string;
  defaultFooter?: string;
  firstFooter?: string;
  evenFooter?: string;
  rawHeaderBySlot?: Record<string, DocxRawHfPartBundle>;
  rawFooterBySlot?: Record<string, DocxRawHfPartBundle>;
  hasBottomRule?: boolean;
  isFirstPageDifferent?: boolean;
  watermark?: DocxWatermarkSpec;
}

function buildRichHfBundleIfNeeded(
  partPath: string,
  xmlText: string,
  renderedTextSnapshot: string,
  isRichStructure: boolean,
  files: ReadonlyMap<string, Uint8Array>,
  decoder: TextDecoder
): DocxRawHfPartBundle | undefined {
  const baseName = partPath.split("/").pop() ?? "";
  const relsPath = `word/_rels/${baseName}.rels`;
  const relsBytes = files.get(relsPath);
  const relsXmlText = relsBytes ? decoder.decode(relsBytes) : undefined;
  if (!isRichStructure && !relsXmlText) return undefined;
  const mediaEntries: NonNullable<DocxRawHfPartBundle["mediaEntries"]> = [];
  if (relsXmlText) {
    for (const rel of parseRelsXml(relsXmlText).values()) {
      if (rel.isExternal) continue;
      const targetPart = rel.target.startsWith("/") ? rel.target.slice(1) : `word/${rel.target.replace(/^\.\//, "")}`;
      const mBytes = files.get(targetPart);
      if (!mBytes) continue;
      const ext = (targetPart.split(".").pop() ?? "png").toLowerCase();
      mediaEntries.push({ fileName: targetPart, bytes: mBytes, extension: ext, mimeType: guessMimeFromPartName(targetPart) });
    }
  }
  return { xmlText, relsXmlText, mediaEntries, renderedTextSnapshot };
}

export function extractSectPrHeaderFooterSlots(
  sectPr: LiteElement | undefined,
  relsById: ReadonlyMap<string, DocxRelationshipEntry>,
  files: ReadonlyMap<string, Uint8Array>,
  stylesById?: ReadonlyMap<string, DocxStyleResolved>
): ExtractedSectHfSlots {
  if (!sectPr) return {};
  const decoder = new TextDecoder("utf-8");
  const out: ExtractedSectHfSlots = {
    isFirstPageDifferent: isWordBoolOn(findChildByLocal(sectPr, "titlePg")) || undefined
  };
  const readPart = (relId: string | null): { parsed: ReturnType<typeof parseHeaderOrFooterPartXml>; bundle?: DocxRawHfPartBundle } | null => {
    const rel = relId ? relsById.get(relId) : undefined;
    if (!rel) return null;
    const partPath = rel.target.startsWith("/") ? rel.target.slice(1) : `word/${rel.target.replace(/^\.\//, "")}`;
    const bytes = files.get(partPath);
    if (!bytes) return null;
    const xmlText = decoder.decode(bytes);
    const parsed = parseHeaderOrFooterPartXml(xmlText, stylesById);
    const bundle = buildRichHfBundleIfNeeded(partPath, xmlText, parsed.text, parsed.isRichStructure, files, decoder);
    return { parsed, bundle };
  };
  for (const hRef of findChildrenByLocal(sectPr, "headerReference")) {
    const res = readPart(getAttrByLocal(hRef, "id"));
    if (!res) continue;
    if (res.parsed.watermark && !out.watermark) out.watermark = res.parsed.watermark;
    const hType = getAttrByLocal(hRef, "type") ?? "default";
    if (res.bundle) { out.rawHeaderBySlot ??= {}; out.rawHeaderBySlot[hType] = res.bundle; }
    if (hType === "first") out.firstHeader = res.parsed.text;
    else if (hType === "even") out.evenHeader = res.parsed.text;
    else { out.defaultHeader = res.parsed.text; out.hasBottomRule = res.parsed.hasBottomRule; }
  }
  for (const fRef of findChildrenByLocal(sectPr, "footerReference")) {
    const res = readPart(getAttrByLocal(fRef, "id"));
    if (!res) continue;
    const fType = getAttrByLocal(fRef, "type") ?? "default";
    if (res.bundle) { out.rawFooterBySlot ??= {}; out.rawFooterBySlot[fType] = res.bundle; }
    if (fType === "first") out.firstFooter = res.parsed.text;
    else if (fType === "even") out.evenFooter = res.parsed.text;
    else out.defaultFooter = res.parsed.text;
  }
  return out;
}

function populateHeaderFooterFromRefs(
  sectPr: LiteElement,
  relsById: ReadonlyMap<string, DocxRelationshipEntry>,
  files: ReadonlyMap<string, Uint8Array>,
  out: DocxHeaderFooterData,
  stylesById?: ReadonlyMap<string, DocxStyleResolved>
): { hasFound: boolean; watermark?: DocxWatermarkSpec } {
  const slots = extractSectPrHeaderFooterSlots(sectPr, relsById, files, stylesById);
  const hasFound = Boolean(
    slots.defaultHeader !== undefined || slots.firstHeader !== undefined || slots.evenHeader !== undefined ||
    slots.defaultFooter !== undefined || slots.firstFooter !== undefined || slots.evenFooter !== undefined
  );
  if (slots.defaultHeader !== undefined) out.headerText = slots.defaultHeader;
  if (slots.firstHeader !== undefined) out.firstHeaderText = slots.firstHeader;
  if (slots.evenHeader !== undefined) out.evenHeaderText = slots.evenHeader;
  if (slots.defaultFooter !== undefined) out.footerTemplate = slots.defaultFooter;
  if (slots.firstFooter !== undefined) out.firstFooterTemplate = slots.firstFooter;
  if (slots.evenFooter !== undefined) out.evenFooterTemplate = slots.evenFooter;
  if (slots.hasBottomRule !== undefined) out.hasHeaderBottomRule = slots.hasBottomRule;
  if (slots.rawHeaderBySlot) out.rawHeaderParts = { ...out.rawHeaderParts, ...slots.rawHeaderBySlot };
  if (slots.rawFooterBySlot) out.rawFooterParts = { ...out.rawFooterParts, ...slots.rawFooterBySlot };
  return { hasFound, watermark: slots.watermark };
}
