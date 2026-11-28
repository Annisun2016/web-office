import { isEnglishLocale } from "../../i18n";
import type { CustomNumberedSpec, OutlineLevelSpec } from "../OutlineNumberingModel";
import { NS_OFFICE_MATH } from "../WoOmmlAtomEngine";
import { preindexExportCommentSpans } from "./DocxCrossBlockCommentState";
import { encodeZipStoreArchive, type ZipFileEntryInput } from "../ZipArchiveCodec";
import {
  assembleOrderedSectPrXml,
  buildCommentsExtendedXml,
  buildCommentsXml,
  buildEndnotesXml,
  buildFootnotesXml,
  buildHeaderOrFooterPartXml,
  buildSectPrPgSzAndMarXml,
  buildSectPrXml,
  buildSettingsXml,
  buildWatermarkPictRunXml,
  createDefaultDocxSection,
  createDefaultHeaderFooterData,
  type HeaderFooterRelIds
} from "./DocxAuxPartsCodec";
import {
  detectCellTextDirectionForExport,
  hasRichObjectsInHeaderFooterXml,
  injectWatermarkIntoHeaderXml,
  mapModeToOpenXmlTextDirection,
  patchRichHeaderFooterXmlInPlace
} from "./DocxHeaderFooterPatchCodec";
import {
  buildDropCapFirstParaXml,
  buildTblLookXmlFromSpec,
  splitDropCapBlockForExport
} from "./DocxTableStyleAndDropCapHelper";
import { generateCustomXmlZipEntries } from "./DocxCustomXmlBindingEngine";
import {
  buildWordprocessingShapeDrawingXml,
  createBaseRunStyle,
  deriveElementRunStyle,
  extractShapeBoxEmuAndWrap,
  normalizeOoxmlXsDateTime,
  resolveShapePresetName,
  serializeInlineNodesToXml
} from "./DocxInlineExporter";
import {
  buildContentTypesXml,
  buildDocRelsXml,
  buildNumberingXml,
  buildRootRelsXml,
  buildStylesXml
} from "./DocxStylesAndNumberingCodec";
import { convertCustomNumSpecToDocxLevels, convertOutlineSpecsToDocxLevels } from "./DocxThemeAndSymbolCodec";
import {
  DEFAULT_NORMAL_HALF_PT,
  MIME_CUSTOM_XML_PROPS,
  MIME_OLE_OBJECT,
  MIME_SIGNATURE_ORIGIN,
  MIME_SIGNATURE_XML,
  MIME_WORD_COMMENTS,
  MIME_WORD_COMMENTS_EXTENDED,
  MIME_WORD_ENDNOTES,
  MIME_WORD_FOOTER,
  MIME_WORD_FOOTNOTES,
  MIME_WORD_HEADER,
  MIME_WORD_MAIN,
  MIME_WORD_NUMBERING,
  MIME_WORD_SETTINGS,
  MIME_WORD_STYLES,
  NS_DRAWING_WP,
  NS_OFFICE_REL,
  NS_WORD_MAIN,
  REL_TYPE_COMMENTS,
  REL_TYPE_COMMENTS_EXTENDED,
  REL_TYPE_ENDNOTES,
  REL_TYPE_FOOTER,
  REL_TYPE_FOOTNOTES,
  REL_TYPE_HEADER,
  REL_TYPE_NUMBERING,
  REL_TYPE_SETTINGS,
  REL_TYPE_STYLES,
  type DocxDocumentProtection,
  type DocxExportContext,
  type DocxExportOptions,
  type DocxHeaderFooterData,
  type DocxListRegistration,
  type DocxNotePrSetup,
  type DocxNotesSettings,
  type DocxNumberingLevelInfo,
  type DocxProtectionEditMode,
  type DocxRawHfPartBundle,
  type DocxSectionSetup,
  type LiteElement,
  type LiteNode
} from "./DocxTypes";
import {
  escapeXml,
  findDescendantsByLocal,
  normalizeHexColor,
  parseCssLengthToHalfPt,
  parseCssLengthToTwips,
  parseHtmlToLiteRoot,
  parseInlineStyleMap,
  twipsToPtStr
} from "./DocxXmlDom";

const HEADING_DEFAULT_HALF_PT: Readonly<Record<string, number>> = {
  h1: 44,
  h2: 36,
  h3: 30,
  h4: 26,
  h5: 22,
  h6: 21
};

function parseBoxShorthandTopBottomTw(marginVal: string | undefined): { topTw: number | null; bottomTw: number | null } {
  if (!marginVal) return { topTw: null, bottomTw: null };
  const parts = marginVal.trim().split(/\s+/);
  const topTw = parseCssLengthToTwips(parts[0]);
  const bottomRaw = parts.length === 1 ? parts[0] : parts.length === 2 ? parts[0] : parts[2];
  return { topTw, bottomTw: parseCssLengthToTwips(bottomRaw) };
}

function buildSpacingAndIndXml(css: ReadonlyMap<string, string>, skipListIndent: boolean, lineRuleAttr?: string | null): string {
  const shortMargin = parseBoxShorthandTopBottomTw(css.get("margin"));
  const beforeTw = parseCssLengthToTwips(css.get("margin-top")) ?? shortMargin.topTw;
  const afterTw = parseCssLengthToTwips(css.get("margin-bottom")) ?? shortMargin.bottomTw;
  const lhRaw = css.get("line-height")?.trim() ?? "";
  let lineAttr = "";
  if (lhRaw && lhRaw !== "normal") {
    if (/^\d+(\.\d+)?$/.test(lhRaw)) {
      lineAttr = ` w:line="${Math.round(Number.parseFloat(lhRaw) * 240)}" w:lineRule="auto"`;
    } else {
      const exactTw = parseCssLengthToTwips(lhRaw);
      const xmlRule = lineRuleAttr === "atLeast" ? "atLeast" : "exact";
      if (exactTw !== null && exactTw > 0) lineAttr = ` w:line="${exactTw}" w:lineRule="${xmlRule}"`;
    }
  }
  const spAttrs = `${beforeTw !== null && beforeTw >= 0 ? ` w:before="${beforeTw}"` : ""}${afterTw !== null && afterTw >= 0 ? ` w:after="${afterTw}"` : ""}${lineAttr}`;
  const spXml = spAttrs ? `<w:spacing${spAttrs}/>` : "";
  if (skipListIndent) return spXml;
  const leftTw = parseCssLengthToTwips(css.get("margin-left")) ?? parseCssLengthToTwips(css.get("padding-left"));
  const rightTw = parseCssLengthToTwips(css.get("margin-right"));
  const firstTw = parseCssLengthToTwips(css.get("text-indent"));
  const indAttrs = [
    leftTw && leftTw > 0 ? `w:left="${leftTw}"` : "",
    rightTw && rightTw > 0 ? `w:right="${rightTw}"` : "",
    firstTw && firstTw > 0 ? `w:firstLine="${firstTw}"` : "",
    firstTw && firstTw < 0 ? `w:hanging="${Math.abs(firstTw)}"` : ""
  ].filter(Boolean);
  return `${spXml}${indAttrs.length > 0 ? `<w:ind ${indAttrs.join(" ")}/>` : ""}`;
}

function appendEastAsiaTypoExportProps(blockEl: LiteElement, props: string[]): void {
  if (blockEl.getAttribute("data-wo-snap-to-grid") === "0") props.push('<w:snapToGrid w:val="0"/>');
  if (blockEl.getAttribute("data-wo-kinsoku") === "0") props.push('<w:kinsoku w:val="0"/>');
  if (blockEl.getAttribute("data-wo-overflow-punct") === "0") props.push('<w:overflowPunct w:val="0"/>');
  if (blockEl.getAttribute("data-wo-top-line-punct") === "1") props.push("<w:topLinePunct/>");
  if (blockEl.getAttribute("data-wo-auto-space-de") === "0") props.push('<w:autoSpaceDE w:val="0"/>');
  if (blockEl.getAttribute("data-wo-auto-space-dn") === "0") props.push('<w:autoSpaceDN w:val="0"/>');
}

function appendPaginationAndWidowProps(blockEl: LiteElement, css: Map<string, string>, props: string[]): void {
  const keepLines = blockEl.getAttribute("data-wo-keep-lines") === "1" || css.get("break-inside") === "avoid" || css.get("page-break-inside") === "avoid";
  if (keepLines) props.push("<w:keepLines/>");
  const keepNext = blockEl.getAttribute("data-wo-keep-next") === "1" || css.get("break-after") === "avoid" || css.get("page-break-after") === "avoid";
  if (keepNext) props.push("<w:keepNext/>");
  const widowAttr = blockEl.getAttribute("data-wo-widow-control");
  if (widowAttr === "1" || (css.get("orphans") === "2" && css.get("widows") === "2")) {
    props.push("<w:widowControl/>");
  } else if (widowAttr === "0") {
    props.push('<w:widowControl w:val="0"/>');
  }
  if (blockEl.getAttribute("data-wo-page-break-before") === "1" || css.get("page-break-before") === "always" || css.get("break-before") === "page") {
    props.push("<w:pageBreakBefore/>");
  }
  if (blockEl.getAttribute("data-wo-line-num-suppress") === "1") props.push("<w:suppressLineNumbers/>");
  if (blockEl.getAttribute("data-wo-no-punct-kerning") === "1") props.push("<w:noPunctuationKerning/>");
  appendEastAsiaTypoExportProps(blockEl, props);
}

function buildParagraphBordersXml(css: Map<string, string>): string {
  const bdrSides: string[] = [];
  for (const side of ["top", "bottom", "left", "right"] as const) {
    const valCss = css.get(`border-${side}`) ?? css.get("border");
    if (valCss && !valCss.includes("none")) {
      const bHex = normalizeHexColor(valCss) ?? "CBD5E1";
      const wVal = valCss.includes("double") ? "double" : valCss.includes("dashed") ? "dashed" : valCss.includes("dotted") ? "dotted" : "single";
      bdrSides.push(`<w:${side} w:val="${wVal}" w:sz="12" w:space="4" w:color="${bHex}"/>`);
    }
  }
  return bdrSides.length > 0 ? `<w:pBdr>${bdrSides.join("")}</w:pBdr>` : "";
}

function resolveBlockHeadingLevel(blockEl: LiteElement, tag: string): number | null {
  const direct = tag.match(/^h([1-6])$/);
  if (direct) return Number(direct[1]);
  const origMatch = (blockEl.getAttribute("data-wo-orig-tag") ?? "").match(/^h([1-6])$/i);
  if (origMatch) return Number(origMatch[1]);
  const outlineAttr = Number.parseInt(blockEl.getAttribute("data-wo-outline-level") ?? "", 10);
  if (Number.isFinite(outlineAttr) && outlineAttr >= 1 && outlineAttr <= 6) return outlineAttr;
  return null;
}

function buildParagraphMarkerDelXml(blockEl: LiteElement, ctx: DocxExportContext): string {
  if (blockEl.getAttribute("data-wo-ppr-del") !== "1") return "";
  const revId = ctx.nextRevisionId++;
  const fallbackAuthor = isEnglishLocale() ? "Reviewer" : "审阅者";
  const author = escapeXml(blockEl.getAttribute("data-wo-ppr-del-author") ?? fallbackAuthor);
  const dateStr = escapeXml(normalizeOoxmlXsDateTime(blockEl.getAttribute("data-wo-ppr-del-date")));
  return `<w:rPr><w:del w:id="${revId}" w:author="${author}" w:date="${dateStr}"/></w:rPr>`;
}

function buildParagraphPropsXml(
  blockEl: LiteElement,
  ctx: DocxExportContext,
  listBind?: { numId: number; ilvl: number }
): string {
  const tag = blockEl.localName.toLowerCase();
  const css = parseInlineStyleMap(blockEl.getAttribute("style"));
  const props: string[] = [];
  const headingLvl = resolveBlockHeadingLevel(blockEl, tag);
  const customStyleId = blockEl.getAttribute("data-wo-style-id");
  if (headingLvl) {
    props.push(`<w:pStyle w:val="Heading${headingLvl}"/><w:outlineLvl w:val="${headingLvl - 1}"/>`);
  } else if (tag === "blockquote") {
    props.push(`<w:pStyle w:val="Quote"/>`);
  } else if (customStyleId && customStyleId !== "normal") {
    (ctx.usedStyleIds ??= new Set()).add(customStyleId);
    props.push(`<w:pStyle w:val="${escapeXml(customStyleId)}"/>`);
  }
  const effectiveBind = listBind ?? (
    headingLvl && ctx.headingOutlineNumId && ctx.headingOutlineLinkedByLvl?.has(headingLvl)
      ? { numId: ctx.headingOutlineNumId, ilvl: ctx.headingOutlineLinkedByLvl.get(headingLvl)! }
      : undefined
  );
  if (effectiveBind) props.push(`<w:numPr><w:ilvl w:val="${effectiveBind.ilvl}"/><w:numId w:val="${effectiveBind.numId}"/></w:numPr>`);
  const align = (css.get("text-align") ?? "").toLowerCase();
  if (align) {
    const alignLast = (css.get("text-align-last") ?? "").toLowerCase();
    const jc = align === "center" ? "center" : align === "right" ? "right" : align === "justify" ? (alignLast === "justify" ? "distribute" : "both") : "left";
    props.push(`<w:jc w:val="${jc}"/>`);
  }
  appendPaginationAndWidowProps(blockEl, css, props);
  const textAlignment = blockEl.getAttribute("data-wo-text-alignment") ?? blockEl.getAttribute("data-wo-baseline-align");
  if (textAlignment) props.push(`<w:textAlignment w:val="${escapeXml(textAlignment)}"/>`);
  const bgHex = normalizeHexColor(css.get("background-color") ?? css.get("background"));
  if (bgHex) props.push(`<w:shd w:val="clear" w:color="auto" w:fill="${bgHex}"/>`);
  if (tag !== "blockquote") props.push(buildParagraphBordersXml(css));
  props.push(
    buildCustomTabsXml(blockEl),
    buildSpacingAndIndXml(css, Boolean(effectiveBind), blockEl.getAttribute("data-wo-line-rule")),
    buildParagraphMarkerDelXml(blockEl, ctx),
    buildParagraphFormatRevXml(blockEl, ctx)
  );
  const nonEmptyProps = props.filter(Boolean);
  return nonEmptyProps.length > 0 ? `<w:pPr>${nonEmptyProps.join("")}</w:pPr>` : "";
}

function buildParagraphFormatRevXml(blockEl: LiteElement, ctx: DocxExportContext): string {
  const cls = blockEl.getAttribute("class") ?? "";
  if (blockEl.getAttribute("data-wo-rev-pfmt") !== "1" && !cls.includes("wo-rev-pfmt")) return "";
  const revId = ctx.nextRevisionId++;
  const author = escapeXml(blockEl.getAttribute("data-rev-author") ?? "Reviewer");
  const dateStr = escapeXml(blockEl.getAttribute("data-rev-time") ?? new Date().toISOString().replace(/\.\d{3}Z$/, "Z"));
  return `<w:pPrChange w:id="${revId}" w:author="${author}" w:date="${dateStr}"><w:pPr/></w:pPrChange>`;
}

function buildCustomTabsXml(blockEl: LiteElement): string {
  const rawTabs = blockEl.getAttribute("data-wo-tab-stops");
  if (!rawTabs) return "";
  try {
    const parsed = JSON.parse(rawTabs) as Array<{ posTw: number; align?: string; leader?: string }>;
    if (!Array.isArray(parsed) || parsed.length === 0) return "";
    const items = parsed
      .filter((tb) => Number.isFinite(tb.posTw))
      .map((tb) => {
        const val = tb.align === "center" || tb.align === "right" || tb.align === "decimal" ? tb.align : "left";
        const ldr = tb.leader === "dotted" ? "dot" : tb.leader === "dashed" ? "hyphen" : tb.leader === "solid" ? "underscore" : tb.leader === "middleDot" ? "middleDot" : "none";
        return `<w:tab w:val="${val}" w:pos="${Math.round(tb.posTw)}"${ldr !== "none" ? ` w:leader="${ldr}"` : ""}/>`;
      });
    return items.length > 0 ? `<w:tabs>${items.join("")}</w:tabs>` : "";
  } catch (tabParseErr: unknown) {
    return tabParseErr instanceof Error ? "" : "";
  }
}

function serializeParagraphBlock(
  blockEl: LiteElement,
  ctx: DocxExportContext,
  listBind?: { numId: number; ilvl: number }
): string {
  const tag = blockEl.localName.toLowerCase();
  const css = parseInlineStyleMap(blockEl.getAttribute("style"));
  const defaultHalfPt = HEADING_DEFAULT_HALF_PT[tag] ?? DEFAULT_NORMAL_HALF_PT;
  const baseHalfPt = parseCssLengthToHalfPt(css.get("font-size"), defaultHalfPt);
  const baseFmt = deriveElementRunStyle(blockEl, {
    ...createBaseRunStyle(baseHalfPt),
    isBold: tag.startsWith("h")
  });
  baseFmt.highlightHex = null;
  const pPrXml = buildParagraphPropsXml(blockEl, ctx, listBind);
  const runsXml = serializeInlineNodesToXml(blockEl.childNodes, baseFmt, ctx, false);
  const blockBm = blockEl.getAttribute("data-wo-bookmark") ?? blockEl.getAttribute("id");
  if (blockBm && blockBm !== "wo-writer-active-page") {
    const bmId = ctx.nextBookmarkId++;
    return `<w:p>${pPrXml}<w:bookmarkStart w:id="${bmId}" w:name="${escapeXml(blockBm)}"/>${runsXml}<w:bookmarkEnd w:id="${bmId}"/></w:p>`;
  }
  return `<w:p>${pPrXml}${runsXml}</w:p>`;
}

function serializeParagraphBlockWithDropCapSplit(
  blockEl: LiteElement,
  ctx: DocxExportContext
): string[] {
  const dropSplit = splitDropCapBlockForExport(blockEl);
  if (!dropSplit) return [serializeParagraphBlock(blockEl, ctx)];
  const bodyPPrXml = buildParagraphPropsXml(dropSplit.cleanedBodyEl, ctx);
  const pPrInner = bodyPPrXml.replace(/^<w:pPr>|<\/w:pPr>$/g, "").replace(/<w:keepNext\/>/g, "");
  const dropParaXml = buildDropCapFirstParaXml(
    dropSplit.mode,
    dropSplit.lines,
    dropSplit.hSpaceTw,
    dropSplit.dropFont,
    dropSplit.dropCharText,
    pPrInner
  );
  return [dropParaXml, serializeParagraphBlock(dropSplit.cleanedBodyEl, ctx)];
}

function resolveListOoxmlNumFmt(listEl: LiteElement): string | undefined {
  const explicit = listEl.getAttribute("data-wo-num-fmt");
  if (explicit) return explicit;
  const css = parseInlineStyleMap(listEl.getAttribute("style"));
  const lst = (css.get("list-style-type") ?? "").toLowerCase();
  const map: Record<string, string> = {
    "upper-roman": "upperRoman",
    "lower-roman": "lowerRoman",
    "upper-alpha": "upperLetter",
    "lower-alpha": "lowerLetter",
    "cjk-ideographic": "chineseCounting"
  };
  return map[lst];
}

function parseExplicitLevelsFromListEl(listEl: LiteElement): DocxNumberingLevelInfo[] | undefined {
  const outlineJson = listEl.getAttribute("data-wo-outline-spec");
  if (outlineJson) {
    try {
      const parsed = JSON.parse(outlineJson) as OutlineLevelSpec[];
      if (Array.isArray(parsed) && parsed.length === 9) return convertOutlineSpecsToDocxLevels(parsed);
    } catch (err: unknown) { if (err instanceof Error && err.message.length < 0) return undefined; }
  }
  const customJson = listEl.getAttribute("data-wo-custom-num");
  if (customJson) {
    try {
      const parsed = JSON.parse(customJson) as CustomNumberedSpec;
      if (parsed && typeof parsed.formatTemplate === "string") return convertCustomNumSpecToDocxLevels(parsed);
    } catch (err: unknown) { if (err instanceof Error && err.message.length < 0) return undefined; }
  }
  const docxJson = listEl.getAttribute("data-wo-docx-levels");
  if (docxJson) {
    try {
      const parsed = JSON.parse(docxJson) as DocxNumberingLevelInfo[];
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    } catch (err: unknown) { if (err instanceof Error && err.message.length < 0) return undefined; }
  }
  return undefined;
}

const STYLE_CODE_FALLBACK_FMT: Readonly<Record<string, string>> = {
  "num-chinese": "chineseCounting",
  "num-cn-fullparen": "chineseCounting",
  "num-circle": "decimalEnclosedCircle",
  "num-circle-ideo": "decimalEnclosedCircle",
  "num-roman": "upperRoman",
  "num-upper-alpha": "upperLetter",
  "num-lower-alpha": "lowerLetter"
};

function buildListRegistrationForElement(
  listEl: LiteElement,
  numId: number,
  kind: "bullet" | "decimal" | "outline",
  overrideStart?: number,
  overrideIlvl = 0,
  sharedAbstractKey?: string
): DocxListRegistration {
  const explicitLevels = parseExplicitLevelsFromListEl(listEl);
  const rawStartAttr = listEl.getAttribute("data-wo-list-start-at") ?? listEl.getAttribute("start");
  const parsedStart = rawStartAttr ? Number.parseInt(rawStartAttr, 10) : Number.NaN;
  const lvl0BaseStart = explicitLevels?.find((lv) => lv.ilvl === 0)?.start ?? 1;
  const resolvedStart = overrideStart ?? (Number.isFinite(parsedStart) && parsedStart >= 1 ? parsedStart : lvl0BaseStart);
  const styleCode = listEl.getAttribute("data-wo-list") ?? undefined;
  const css = parseInlineStyleMap(listEl.getAttribute("style"));
  const quotedMatch = (css.get("list-style-type") ?? "").match(/^["'](.+?)["']$/);
  const bulletChar = quotedMatch ? quotedMatch[1]!.trim() : undefined;
  const fallbackFmt = styleCode ? STYLE_CODE_FALLBACK_FMT[styleCode] : undefined;
  const resolvedNumFmt = resolveListOoxmlNumFmt(listEl) ?? fallbackFmt;
  const isExplicitRestart = listEl.getAttribute("data-wo-list-restart") === "1" || overrideStart !== undefined || (Number.isFinite(parsedStart) && parsedStart !== 1);
  const absKey = sharedAbstractKey ?? `${kind}|${resolvedNumFmt ?? ""}|${styleCode ?? ""}|${bulletChar ?? ""}|${listEl.getAttribute("data-wo-docx-levels") ?? ""}`;
  return {
    numId,
    kind,
    numFmt: resolvedNumFmt,
    start: sharedAbstractKey ? 1 : resolvedStart,
    styleCode,
    bulletChar,
    explicitLevels,
    abstractNumKey: kind === "decimal" ? absKey : undefined,
    startOverrides: kind !== "bullet" && isExplicitRestart
      ? [{ ilvl: overrideIlvl, start: resolvedStart }]
      : undefined
  };
}

function resolveOrderedListContinueOrNewNumId(
  listEl: LiteElement,
  kind: "bullet" | "decimal" | "outline",
  ctx: DocxExportContext,
  inheritedNumId?: number
): { numId: number; abstractKey: string } {
  const firstLi = listEl.children.find((ch) => ch.localName.toLowerCase() === "li");
  const wantsContinue =
    kind !== "bullet" &&
    (listEl.getAttribute("data-wo-list-continue") === "1" || firstLi?.getAttribute("data-wo-list-continue") === "1");
  const groupId = listEl.getAttribute("data-wo-num-group-id");
  if (wantsContinue) {
    for (let i = ctx.lists.length - 1; i >= 0; i -= 1) {
      const prevReg = ctx.lists[i]!;
      if (prevReg.kind === kind) {
        return { numId: prevReg.numId, abstractKey: prevReg.abstractNumKey ?? `abs_${prevReg.numId}` };
      }
    }
  }
  const existingGroupNum = inheritedNumId ?? (groupId && listEl.getAttribute("data-wo-list-restart") !== "1" ? ctx.numIdByGroupId?.get(groupId) : undefined);
  if (existingGroupNum !== undefined) {
    const hitReg = ctx.lists.find((reg) => reg.numId === existingGroupNum);
    return { numId: existingGroupNum, abstractKey: hitReg?.abstractNumKey ?? `abs_${existingGroupNum}` };
  }
  const numId = ctx.lists.length + 1;
  const reg = buildListRegistrationForElement(listEl, numId, kind);
  ctx.lists.push(reg);
  if (groupId) {
    ctx.numIdByGroupId ??= new Map<string, number>();
    ctx.numIdByGroupId.set(groupId, numId);
  }
  return { numId, abstractKey: reg.abstractNumKey ?? `abs_${numId}` };
}

function serializeListElement(
  listEl: LiteElement,
  ctx: DocxExportContext,
  depthLevel: number,
  inheritedNumId?: number
): string[] {
  const tag = listEl.localName.toLowerCase();
  const isOutline = listEl.getAttribute("data-wo-list") === "outline" || Boolean(listEl.getAttribute("data-wo-outline-spec"));
  const kind: "bullet" | "decimal" | "outline" = tag === "ul" ? "bullet" : isOutline ? "outline" : "decimal";
  const initialAlloc = resolveOrderedListContinueOrNewNumId(listEl, kind, ctx, inheritedNumId);
  let activeNumId = initialAlloc.numId;
  const sharedAbsKey = initialAlloc.abstractKey;
  const paragraphs: string[] = [];
  let seenAnyLi = false;
  for (const child of listEl.children) {
    const childTag = child.localName.toLowerCase();
    if (childTag === "ul" || childTag === "ol") {
      paragraphs.push(...serializeListElement(child, ctx, Math.min(8, depthLevel + 1), activeNumId));
      continue;
    }
    if (childTag !== "li") continue;
    const explicitLvl = Number.parseInt(child.getAttribute("data-wo-list-level") ?? "", 10);
    const ilvl = Number.isFinite(explicitLvl) ? Math.max(0, Math.min(8, explicitLvl)) : depthLevel;
    const liRestart = child.getAttribute("data-wo-list-restart") === "1" || (seenAnyLi && child.getAttribute("value") !== null);
    if (kind !== "bullet" && liRestart) {
      const rawRestartVal = child.getAttribute("data-wo-list-start-at") ?? child.getAttribute("value") ?? "1";
      const restartStart = Math.max(1, Number.parseInt(rawRestartVal, 10) || 1);
      if (seenAnyLi) {
        activeNumId = ctx.lists.length + 1;
        ctx.lists.push(buildListRegistrationForElement(listEl, activeNumId, kind, restartStart, ilvl, sharedAbsKey));
      } else {
        const curReg = ctx.lists.find((reg) => reg.numId === activeNumId);
        if (curReg) curReg.startOverrides = [{ ilvl, start: restartStart }];
      }
    }
    seenAnyLi = true;
    paragraphs.push(serializeParagraphBlock(child, ctx, { numId: activeNumId, ilvl }));
    for (const nested of child.children) {
      const nTag = nested.localName.toLowerCase();
      if (nTag === "ul" || nTag === "ol") {
        paragraphs.push(...serializeListElement(nested, ctx, Math.min(8, ilvl + 1), activeNumId));
      }
    }
  }
  return paragraphs;
}

interface ActiveVerticalSpan {
  remainingRows: number;
  colSpan: number;
  widthTw: number;
  tcWPct?: number;
  bgHex: string | null;
  bordersXml: string;
}

function buildContinuationCellXml(span: ActiveVerticalSpan): string {
  const tcWXml = span.tcWPct && span.tcWPct > 0
    ? `<w:tcW w:w="${span.tcWPct}" w:type="pct"/>`
    : `<w:tcW w:w="${span.widthTw}" w:type="dxa"/>`;
  const gridXml = span.colSpan > 1 ? `<w:gridSpan w:val="${span.colSpan}"/>` : "";
  const shdXml = span.bgHex ? `<w:shd w:val="clear" w:color="auto" w:fill="${span.bgHex}"/>` : "";
  return `<w:tc><w:tcPr>${tcWXml}${gridXml}<w:vMerge/>${span.bordersXml}${shdXml}</w:tcPr><w:p/></w:tc>`;
}

const TABLE_CELL_BLOCK_TAGS = new Set([
  "p", "h1", "h2", "h3", "h4", "h5", "h6", "div", "blockquote", "ul", "ol", "table", "hr", "figure", "section", "pre"
]);

function isTableCellBlockElement(node: LiteNode): node is LiteElement {
  if (node.kind !== "element") return false;
  if (TABLE_CELL_BLOCK_TAGS.has(node.localName.toLowerCase())) return true;
  return Boolean(
    node.getAttribute("data-wo-toc") ||
      node.getAttribute("data-wo-chart") !== null ||
      node.getAttribute("data-wo-textbox") ||
      node.getAttribute("data-wo-shape") ||
      node.getAttribute("data-wo-smartart")
  );
}

function serializeMixedInlineClusterInCell(
  cellEl: LiteElement,
  inlineNodes: readonly LiteNode[],
  ctx: DocxExportContext
): string | null {
  const hasMeaningfulContent = inlineNodes.some((item) => item.kind === "element" || item.text.trim().length > 0);
  if (!hasMeaningfulContent) return null;
  const css = parseInlineStyleMap(cellEl.getAttribute("style"));
  const baseHalfPt = parseCssLengthToHalfPt(css.get("font-size"), DEFAULT_NORMAL_HALF_PT);
  const baseFmt = deriveElementRunStyle(cellEl, {
    ...createBaseRunStyle(baseHalfPt),
    isBold: cellEl.localName.toLowerCase() === "th"
  });
  baseFmt.highlightHex = null;
  const runsXml = serializeInlineNodesToXml(inlineNodes, baseFmt, ctx, false);
  return runsXml ? `<w:p>${runsXml}</w:p>` : null;
}

function serializeTableCellContent(cellEl: LiteElement, cellWidthTw: number, ctx: DocxExportContext): string {
  const hasBlockChild = cellEl.childNodes.some((childNode) => isTableCellBlockElement(childNode));
  if (!hasBlockChild) {
    return serializeParagraphBlock(cellEl, ctx);
  }
  const nestedBodyTw = Math.max(720, cellWidthTw - 240);
  const parts: string[] = [];
  let inlineCluster: LiteNode[] = [];
  const flushInlineCluster = (): void => {
    if (inlineCluster.length === 0) return;
    const paraXml = serializeMixedInlineClusterInCell(cellEl, inlineCluster, ctx);
    if (paraXml) parts.push(paraXml);
    inlineCluster = [];
  };
  for (const childNode of cellEl.childNodes) {
    if (!isTableCellBlockElement(childNode)) {
      inlineCluster.push(childNode);
      continue;
    }
    flushInlineCluster();
    const blockTag = childNode.localName.toLowerCase();
    if (blockTag === "table") {
      const tblXml = serializeTableElement(childNode, nestedBodyTw, ctx);
      if (tblXml) parts.push(tblXml);
    } else if (blockTag === "ul" || blockTag === "ol") {
      parts.push(...serializeListElement(childNode, ctx, 0));
    } else {
      appendSerializedBlockWithInlineSectMerge(childNode, parts, nestedBodyTw, ctx);
    }
  }
  flushInlineCluster();
  if (parts.length === 0) return "<w:p/>";
  const lastBlock = parts[parts.length - 1]!;
  if (!lastBlock.endsWith("</w:p>") && !lastBlock.endsWith("<w:p/>")) {
    parts.push("<w:p/>");
  }
  return parts.join("");
}

function parseCssBorderWidthEighthPt(rawSide: string): number {
  const widthMatch = rawSide.match(/(\d+(?:\.\d+)?)\s*(pt|px)\b/i);
  if (!widthMatch) return 4;
  const num = Number.parseFloat(widthMatch[1]);
  const ptVal = widthMatch[2].toLowerCase() === "px" ? num * 0.75 : num;
  return Math.max(2, Math.min(96, Math.round(ptVal * 8)));
}

function buildTableCellBordersXml(css: ReadonlyMap<string, string>): string {
  const sides: string[] = [];
  const shortBdr = css.get("border");
  for (const side of ["top", "left", "bottom", "right"] as const) {
    const rawSide = css.get(`border-${side}`) ?? shortBdr;
    if (!rawSide) continue;
    if (rawSide.includes("none") || /^0(?:\D|$)/.test(rawSide.trim())) {
      sides.push(`<w:${side} w:val="none"/>`);
    } else {
      const col = normalizeHexColor(rawSide) ?? normalizeHexColor(css.get("border-color")) ?? "000000";
      const val = rawSide.includes("double") ? "double" : rawSide.includes("dashed") ? "dashed" : rawSide.includes("dotted") ? "dotted" : "single";
      const sz = parseCssBorderWidthEighthPt(rawSide);
      sides.push(`<w:${side} w:val="${val}" w:sz="${sz}" w:space="0" w:color="${col}"/>`);
    }
  }
  return sides.length > 0 ? `<w:tcBorders>${sides.join("")}</w:tcBorders>` : "";
}

function buildTableCellMarginsXml(css: ReadonlyMap<string, string>, tableDefaultPadVal = ""): string {
  const padRaw = css.get("padding");
  const hasIndividual = css.has("padding-top") || css.has("padding-right") || css.has("padding-bottom") || css.has("padding-left");
  if (!padRaw && !hasIndividual) return "";
  if (!hasIndividual && (padRaw === "2pt 5.4pt" || padRaw === "6px 8px" || (tableDefaultPadVal && padRaw === tableDefaultPadVal))) {
    return "";
  }
  const parts = padRaw ? padRaw.trim().split(/\s+/) : [];
  const topTw = parseCssLengthToTwips(css.get("padding-top") ?? parts[0]);
  const rightTw = parseCssLengthToTwips(css.get("padding-right") ?? parts[1] ?? parts[0]);
  const bottomTw = parseCssLengthToTwips(css.get("padding-bottom") ?? parts[2] ?? parts[0]);
  const leftTw = parseCssLengthToTwips(css.get("padding-left") ?? parts[3] ?? parts[1] ?? parts[0]);
  const nodes = [
    topTw !== null && topTw >= 0 ? `<w:top w:w="${topTw}" w:type="dxa"/>` : "",
    leftTw !== null && leftTw >= 0 ? `<w:left w:w="${leftTw}" w:type="dxa"/>` : "",
    bottomTw !== null && bottomTw >= 0 ? `<w:bottom w:w="${bottomTw}" w:type="dxa"/>` : "",
    rightTw !== null && rightTw >= 0 ? `<w:right w:w="${rightTw}" w:type="dxa"/>` : ""
  ].filter(Boolean);
  return nodes.length > 0 ? `<w:tcMar>${nodes.join("")}</w:tcMar>` : "";
}

function serializeSingleTableCell(
  cellEl: LiteElement,
  colSpan: number,
  rowSpan: number,
  widthTw: number,
  tcWPct: number | undefined,
  tableDefaultPadVal: string,
  ctx: DocxExportContext
): { xml: string; bgHex: string | null; bdrXml: string; hasExplicitBdr: boolean } {
  const css = parseInlineStyleMap(cellEl.getAttribute("style"));
  const isHeaderTag = cellEl.localName.toLowerCase() === "th";
  const bgHex = normalizeHexColor(css.get("background-color") ?? css.get("background"));
  const vAlignCss = (css.get("vertical-align") ?? "").toLowerCase();
  const vAlignVal = vAlignCss === "middle" ? "center" : vAlignCss === "bottom" ? "bottom" : vAlignCss === "top" ? "top" : "";
  const tcWXml = tcWPct && tcWPct > 0 ? `<w:tcW w:w="${tcWPct}" w:type="pct"/>` : `<w:tcW w:w="${widthTw}" w:type="dxa"/>`;
  const tcProps: string[] = [tcWXml];
  if (colSpan > 1) tcProps.push(`<w:gridSpan w:val="${colSpan}"/>`);
  if (rowSpan > 1) tcProps.push(`<w:vMerge w:val="restart"/>`);
  if (bgHex) tcProps.push(`<w:shd w:val="clear" w:color="auto" w:fill="${bgHex}"/>`);
  if (vAlignVal) tcProps.push(`<w:vAlign w:val="${vAlignVal}"/>`);
  const bdrXml = buildTableCellBordersXml(css);
  if (bdrXml) tcProps.push(bdrXml);
  const marXml = buildTableCellMarginsXml(css, tableDefaultPadVal);
  if (marXml) tcProps.push(marXml);
  const rawCellDir = cellEl.getAttribute("data-text-direction") ?? cellEl.getAttribute("data-wo-text-direction") ?? undefined;
  const cellTextDir = detectCellTextDirectionForExport(rawCellDir, css);
  if (cellTextDir) tcProps.push(`<w:textDirection w:val="${escapeXml(cellTextDir)}"/>`);
  const contentXml = isHeaderTag && !css.has("font-weight")
    ? serializeTableCellContent({ ...cellEl, attrs: new Map([...cellEl.attrs, ["style", `font-weight:700;${cellEl.getAttribute("style") ?? ""}`]]) }, widthTw, ctx)
    : serializeTableCellContent(cellEl, widthTw, ctx);
  return { xml: `<w:tc><w:tcPr>${tcProps.join("")}</w:tcPr>${contentXml}</w:tc>`, bgHex, bdrXml, hasExplicitBdr: Boolean(bdrXml) };
}

function isLiteRepeatHeaderMarked(el: LiteElement): boolean {
  return el.getAttribute("data-wo-repeat-header") === "1" || el.getAttribute("data-repeat-header") === "1";
}

function collectTableRowsWithHeaderFlag(tableEl: LiteElement): Array<{ trEl: LiteElement; isHeaderRow: boolean }> {
  const rows: Array<{ trEl: LiteElement; isHeaderRow: boolean }> = [];
  const tableRepeat = isLiteRepeatHeaderMarked(tableEl);
  for (const child of tableEl.children) {
    const tag = child.localName.toLowerCase();
    if (tag === "thead") {
      for (const tr of child.children.filter((rowChild) => rowChild.localName.toLowerCase() === "tr")) {
        rows.push({ trEl: tr, isHeaderRow: true });
      }
    } else if (tag === "tbody" || tag === "tfoot") {
      for (const tr of child.children.filter((rowChild) => rowChild.localName.toLowerCase() === "tr")) {
        const isFirstRepeat = rows.length === 0 && tableRepeat;
        rows.push({ trEl: tr, isHeaderRow: isFirstRepeat || isLiteRepeatHeaderMarked(tr) });
      }
    } else if (tag === "tr") {
      const isFirstRepeat = rows.length === 0 && tableRepeat;
      rows.push({ trEl: child, isHeaderRow: isFirstRepeat || isLiteRepeatHeaderMarked(child) });
    }
  }
  return rows;
}

function resolveExportTableWidthAndJc(
  tableEl: LiteElement,
  tblCss: ReadonlyMap<string, string>,
  bodyWidthTw: number
): { wAndJcXml: string; effectiveTableWidthTw: number } {
  const widthRaw = (tblCss.get("width") ?? "").trim().toLowerCase();
  const attrWType = tableEl.getAttribute("data-wo-tbl-w-type") ?? "";
  const attrWVal = Number.parseInt(tableEl.getAttribute("data-wo-tbl-w-val") ?? "", 10);
  let tblWXml = `<w:tblW w:w="${bodyWidthTw}" w:type="dxa"/>`;
  let effectiveTableWidthTw = bodyWidthTw;
  if (widthRaw === "auto" || (attrWType === "auto" && !widthRaw)) {
    tblWXml = `<w:tblW w:w="0" w:type="auto"/>`;
  } else if (widthRaw.endsWith("%")) {
    const pctNum = Number.parseFloat(widthRaw);
    if (Number.isFinite(pctNum) && pctNum > 0) {
      if (attrWType === "dxa" && Number.isFinite(attrWVal) && attrWVal > 0 && Math.abs(pctNum - 100) < 0.01) {
        tblWXml = `<w:tblW w:w="${attrWVal}" w:type="dxa"/>`;
        effectiveTableWidthTw = attrWVal;
      } else {
        const pctFifty = attrWType === "pct" && Number.isFinite(attrWVal) && Math.abs(attrWVal - pctNum * 50) <= 2 ? attrWVal : Math.round(pctNum * 50);
        tblWXml = `<w:tblW w:w="${pctFifty}" w:type="pct"/>`;
        effectiveTableWidthTw = Math.max(720, Math.round((bodyWidthTw * pctFifty) / 5000));
      }
    }
  } else if (widthRaw) {
    const dxa = parseCssLengthToTwips(widthRaw);
    if (dxa && dxa > 0) { tblWXml = `<w:tblW w:w="${dxa}" w:type="dxa"/>`; effectiveTableWidthTw = dxa; }
  }
  const marginRaw = (tblCss.get("margin") ?? "").trim().toLowerCase();
  const ml = (tblCss.get("margin-left") ?? "").trim().toLowerCase();
  const mr = (tblCss.get("margin-right") ?? "").trim().toLowerCase();
  const isCenter = /\bauto\b/.test(marginRaw) && !marginRaw.endsWith("0 auto") && !(ml === "auto" && (mr === "0" || mr === "0px" || mr === "0pt")) && (ml === mr || (marginRaw.split(/\s+/).filter((tk) => tk === "auto").length >= 1 && !marginRaw.endsWith("0")));
  const isRight = (ml === "auto" && (mr === "0" || mr === "0px" || mr === "0pt")) || /\b0\s+0\s+\S+\s+auto\b/.test(marginRaw) || /\b\S+\s+0(?:px|pt)?\s+\S+\s+auto\b/.test(marginRaw);
  const attrJc = tableEl.getAttribute("data-wo-tbl-jc");
  const jcVal = isRight ? "right" : isCenter ? "center" : (attrJc === "center" || attrJc === "right" ? attrJc : "");
  return { wAndJcXml: `${tblWXml}${jcVal ? `<w:jc w:val="${jcVal}"/>` : ""}`, effectiveTableWidthTw };
}

function buildExportTableCellMarMeta(tableEl: LiteElement): { xml: string; defaultPadVal: string } {
  const rawJson = tableEl.getAttribute("data-wo-tbl-cell-mar");
  if (!rawJson) return { xml: "", defaultPadVal: "" };
  try {
    const parsed = JSON.parse(rawJson) as { top?: number; right?: number; bottom?: number; left?: number };
    const top = Math.max(0, Math.round(parsed.top ?? 0));
    const right = Math.max(0, Math.round(parsed.right ?? 108));
    const bottom = Math.max(0, Math.round(parsed.bottom ?? 0));
    const left = Math.max(0, Math.round(parsed.left ?? 108));
    const xml = `<w:tblCellMar><w:top w:w="${top}" w:type="dxa"/><w:left w:w="${left}" w:type="dxa"/><w:bottom w:w="${bottom}" w:type="dxa"/><w:right w:w="${right}" w:type="dxa"/></w:tblCellMar>`;
    const defaultPadVal = `${twipsToPtStr(top)} ${twipsToPtStr(right)} ${twipsToPtStr(bottom)} ${twipsToPtStr(left)}`;
    return { xml, defaultPadVal };
  } catch (err: unknown) {
    return err instanceof Error ? { xml: "", defaultPadVal: "" } : { xml: "", defaultPadVal: "" };
  }
}

function buildExportTableStyleAndLookXml(tableEl: LiteElement, ctx: DocxExportContext): { tblStyleXml: string; tblLookXml: string } {
  const tblStyleId = tableEl.getAttribute("data-wo-tbl-style") ?? "";
  if (tblStyleId) (ctx.usedStyleIds ??= new Set()).add(tblStyleId);
  const tblStyleXml = tblStyleId ? `<w:tblStyle w:val="${escapeXml(tblStyleId)}"/>` : "";
  let tblLookXml = "";
  const rawLookJson = tableEl.getAttribute("data-wo-tbl-look");
  if (rawLookJson) {
    try {
      tblLookXml = buildTblLookXmlFromSpec(JSON.parse(rawLookJson));
    } catch (lookErr: unknown) {
      if (lookErr instanceof Error) tblLookXml = "";
    }
  }
  return { tblStyleXml, tblLookXml };
}

function serializeTableElement(tableEl: LiteElement, bodyWidthTw: number, ctx: DocxExportContext): string {
  const rowEntries = collectTableRowsWithHeaderFlag(tableEl);
  if (rowEntries.length === 0) return "";
  const tblCss = parseInlineStyleMap(tableEl.getAttribute("style"));
  const { wAndJcXml, effectiveTableWidthTw } = resolveExportTableWidthAndJc(tableEl, tblCss, bodyWidthTw);
  const tblMarMeta = buildExportTableCellMarMeta(tableEl);
  const activeSpans = new Map<number, ActiveVerticalSpan>();
  const colWidthsTw: number[] = [];
  const rowXmls: string[] = [];
  let anyExplicitCellBdr = false;

  for (const { trEl, isHeaderRow } of rowEntries) {
    const trCss = parseInlineStyleMap(trEl.getAttribute("style"));
    const trHeightTw = parseCssLengthToTwips(trCss.get("height"));
    const trPrParts: string[] = [];
    if (isHeaderRow) trPrParts.push("<w:tblHeader/>");
    const isCantSplit = trEl.getAttribute("data-wo-cant-split") === "1" || trCss.get("break-inside") === "avoid" || tableEl.getAttribute("data-wo-cant-split") === "1";
    if (isCantSplit) trPrParts.push("<w:cantSplit/>");
    if (trHeightTw && trHeightTw > 0) {
      const hRuleAttr = trEl.getAttribute("data-wo-tr-hrule") === "exact" ? ` w:hRule="exact"` : "";
      trPrParts.push(`<w:trHeight w:val="${trHeightTw}"${hRuleAttr}/>`);
    }
    const rowRes = serializeRowCellsWithSpans(trEl, effectiveTableWidthTw, tblMarMeta.defaultPadVal, activeSpans, colWidthsTw, ctx);
    if (rowRes.hasExplicitCellBdr) anyExplicitCellBdr = true;
    if (rowRes.cellXmls.length > 0) {
      const trPrXml = trPrParts.length > 0 ? `<w:trPr>${trPrParts.join("")}</w:trPr>` : "";
      rowXmls.push(`<w:tr>${trPrXml}${rowRes.cellXmls.join("")}</w:tr>`);
    }
  }
  const gridXml = `<w:tblGrid>${colWidthsTw.map((colWidthTw) => `<w:gridCol w:w="${colWidthTw}"/>`).join("")}</w:tblGrid>`;
  const isBorderless = tableEl.getAttribute("data-wo-borderless") === "1" || (tblCss.get("border") ?? "").includes("none");
  const borders = isBorderless
    ? `<w:tblBorders><w:top w:val="none"/><w:left w:val="none"/><w:bottom w:val="none"/><w:right w:val="none"/><w:insideH w:val="none"/><w:insideV w:val="none"/></w:tblBorders>`
    : anyExplicitCellBdr
      ? ""
      : `<w:tblBorders><w:top w:val="single" w:sz="4" w:color="000000"/><w:left w:val="single" w:sz="4" w:color="000000"/><w:bottom w:val="single" w:sz="4" w:color="000000"/><w:right w:val="single" w:sz="4" w:color="000000"/><w:insideH w:val="single" w:sz="4" w:color="000000"/><w:insideV w:val="single" w:sz="4" w:color="000000"/></w:tblBorders>`;
  const isFloating = tableEl.getAttribute("data-wo-tbl-floating") === "1" || tableEl.getAttribute("data-wo-tbl-wrap") === "around";
  const tblpPrXml = isFloating ? '<w:tblpPr w:leftFromText="180" w:rightFromText="180" w:vertAnchor="paragraph" w:horzAnchor="margin" w:tblpX="0" w:tblpY="0"/>' : "";
  const { tblStyleXml, tblLookXml } = buildExportTableStyleAndLookXml(tableEl, ctx);
  return `<w:tbl><w:tblPr>${tblStyleXml}${tblpPrXml}${wAndJcXml}${borders}${tblMarMeta.xml}${tblLookXml}</w:tblPr>${gridXml}${rowXmls.join("")}</w:tbl>`;
}

function resolveCellWidthAndPct(
  cellEl: LiteElement,
  css: ReadonlyMap<string, string>,
  colSpan: number,
  tableWidthTw: number,
  fallbackColTw: number
): { widthTw: number; tcWPct?: number } {
  const rawW = (css.get("width") ?? "").trim().toLowerCase();
  const attrPct = Number.parseInt(cellEl.getAttribute("data-wo-tc-w-pct") ?? "", 10);
  if (rawW.endsWith("%")) {
    const pctNum = Number.parseFloat(rawW);
    if (Number.isFinite(pctNum) && pctNum > 0) {
      const tcWPct = Number.isFinite(attrPct) && Math.abs(attrPct - pctNum * 50) <= 2 ? attrPct : Math.round(pctNum * 50);
      return { widthTw: Math.max(120, Math.round((tableWidthTw * tcWPct) / 5000)), tcWPct };
    }
  }
  if (!rawW && Number.isFinite(attrPct) && attrPct > 0) {
    return { widthTw: Math.max(120, Math.round((tableWidthTw * attrPct) / 5000)), tcWPct: attrPct };
  }
  const explicitTw = parseCssLengthToTwips(rawW);
  return { widthTw: explicitTw && explicitTw > 0 ? explicitTw : fallbackColTw * colSpan };
}

function serializeRowCellsWithSpans(
  trEl: LiteElement,
  tableWidthTw: number,
  tableDefaultPadVal: string,
  activeSpans: Map<number, ActiveVerticalSpan>,
  colWidthsTw: number[],
  ctx: DocxExportContext
): { cellXmls: string[]; hasExplicitCellBdr: boolean } {
  const cells = trEl.children.filter((cellItem) => ["td", "th"].includes(cellItem.localName.toLowerCase()));
  const activeSpanCols = Array.from(activeSpans.values()).reduce((sum, sp) => sum + sp.colSpan, 0);
  const rawTotalCols = Math.max(1, cells.reduce((sum, cellItem) => sum + Math.max(1, Number.parseInt(cellItem.getAttribute("colspan") ?? "1", 10) || 1), 0) + activeSpanCols);
  const fallbackColTw = Math.max(240, Math.round(tableWidthTw / rawTotalCols));
  const cellXmls: string[] = [];
  let hasExplicitCellBdr = false;
  let colIdx = 0;

  const flushOccupiedAtCursor = (): void => {
    while (activeSpans.has(colIdx)) {
      const span = activeSpans.get(colIdx)!;
      cellXmls.push(buildContinuationCellXml(span));
      span.remainingRows -= 1;
      if (span.remainingRows <= 0) activeSpans.delete(colIdx);
      colIdx += span.colSpan;
    }
  };

  for (const cellEl of cells) {
    flushOccupiedAtCursor();
    const colSpan = Math.max(1, Number.parseInt(cellEl.getAttribute("colspan") ?? "1", 10) || 1);
    const rowSpan = Math.max(1, Number.parseInt(cellEl.getAttribute("rowspan") ?? "1", 10) || 1);
    const css = parseInlineStyleMap(cellEl.getAttribute("style"));
    const { widthTw, tcWPct } = resolveCellWidthAndPct(cellEl, css, colSpan, tableWidthTw, fallbackColTw);
    const perColTw = Math.round(widthTw / colSpan);
    for (let i = 0; i < colSpan; i += 1) colWidthsTw[colIdx + i] ??= perColTw;
    const built = serializeSingleTableCell(cellEl, colSpan, rowSpan, widthTw, tcWPct, tableDefaultPadVal, ctx);
    if (built.hasExplicitBdr) hasExplicitCellBdr = true;
    cellXmls.push(built.xml);
    if (rowSpan > 1) {
      activeSpans.set(colIdx, { remainingRows: rowSpan - 1, colSpan, widthTw, tcWPct, bgHex: built.bgHex, bordersXml: built.bdrXml });
    }
    colIdx += colSpan;
  }
  flushOccupiedAtCursor();
  return { cellXmls, hasExplicitCellBdr };
}

function extractNoteItemCleanText(itemEl: LiteElement, isEndnote: boolean): string {
  const editableSpan = itemEl.children.find((childEl) => childEl.getAttribute("contenteditable") !== null);
  if (editableSpan) {
    return editableSpan.textContent.trim();
  }
  if (isEndnote) {
    return itemEl.textContent.replace(/^(?:\[\d+\]|\(\d+\)|[ivxlcdmIVXLCDM]+|[①-⑳]|[a-zA-Z]+|[*†‡§‖¶]+)\s*↑?\s*/, "").trim();
  }
  return itemEl.textContent.replace(/^(?:\[\d+\]|\(\d+\)|[ivxlcdmIVXLCDM]+|[①-⑳]|[a-zA-Z]+|[*†‡§‖¶]+)\s*/, "").trim();
}

export function collectFootnotesFromDom(rootEl: LiteElement, ctx: DocxExportContext): void {
  for (const secEl of findDescendantsByLocal(rootEl, "section")) {
    const cls = secEl.getAttribute("class") ?? "";
    if (!cls.includes("wo-footnote-store") && secEl.getAttribute("data-wo-footnote-store") !== "1") continue;
    for (const itemEl of secEl.children) {
      const idMatch = (itemEl.getAttribute("id") ?? "").match(/wo-fn-note-(\d+)/);
      if (!idMatch) continue;
      const noteId = Number.parseInt(idMatch[1]!, 10);
      ctx.footnotes.set(noteId, extractNoteItemCleanText(itemEl, false));
    }
  }
}

function collectEndnotesFromDom(rootEl: LiteElement, ctx: DocxExportContext): void {
  for (const secEl of findDescendantsByLocal(rootEl, "section")) {
    if (!(secEl.getAttribute("class") ?? "").includes("wo-endnote-section")) continue;
    for (const itemEl of secEl.children) {
      const idMatch = (itemEl.getAttribute("id") ?? "").match(/wo-en-note-(\d+)/);
      if (!idMatch) continue;
      const noteId = Number.parseInt(idMatch[1]!, 10);
      ctx.endnotes.set(noteId, extractNoteItemCleanText(itemEl, true));
    }
  }
}

function appendBundleRelsAndMedia(
  bundle: DocxRawHfPartBundle,
  fileName: string,
  encoder: TextEncoder,
  ctx: DocxExportContext,
  targetEntries: Array<{ fileName: string; content: Uint8Array }>
): void {
  if (bundle.relsXmlText) {
    targetEntries.push({ fileName: `word/_rels/${fileName}.rels`, content: encoder.encode(bundle.relsXmlText) });
  }
  for (const mediaItem of bundle.mediaEntries ?? []) {
    const cleanPart = `/${mediaItem.fileName.replace(/^\//, "")}`;
    if (!ctx.media.some((existing) => existing.partName === cleanPart)) {
      ctx.media.push({
        relId: "",
        partName: cleanPart,
        extension: mediaItem.extension,
        mimeType: mediaItem.mimeType,
        bytes: mediaItem.bytes
      });
    }
  }
}

function emitHfContentBytesAndRels(
  ctx: DocxExportContext,
  encoder: TextEncoder,
  fileName: string,
  kind: "hdr" | "ftr",
  slotKey: string,
  secIdx: number,
  text: string,
  hasRule: boolean,
  includeWatermark: boolean,
  targetEntries: Array<{ fileName: string; content: Uint8Array }>
): void {
  const rawMap = kind === "hdr" ? ctx.headerFooter?.rawHeaderParts : ctx.headerFooter?.rawFooterParts;
  const bundle: DocxRawHfPartBundle | undefined = rawMap?.[`${secIdx}:${slotKey}`] ?? (secIdx === 0 ? rawMap?.[slotKey] : undefined);
  const trimmedCurrent = text.replace(/^[ \r\n]+|[ \r\n]+$/g, "");
  const activeWm = kind === "hdr" && includeWatermark ? ctx.watermark : undefined;
  if (bundle && bundle.renderedTextSnapshot === trimmedCurrent) {
    const syncedXml = activeWm?.text
      ? injectWatermarkIntoHeaderXml(bundle.xmlText, activeWm, buildWatermarkPictRunXml)
      : bundle.xmlText;
    targetEntries.push({ fileName: `word/${fileName}`, content: encoder.encode(syncedXml) });
    appendBundleRelsAndMedia(bundle, fileName, encoder, ctx, targetEntries);
    return;
  }
  if (bundle && hasRichObjectsInHeaderFooterXml(bundle.xmlText)) {
    const patchedXml = patchRichHeaderFooterXmlInPlace(bundle, trimmedCurrent, Boolean(activeWm?.text), activeWm, buildWatermarkPictRunXml);
    targetEntries.push({ fileName: `word/${fileName}`, content: encoder.encode(patchedXml) });
    appendBundleRelsAndMedia(bundle, fileName, encoder, ctx, targetEntries);
    return;
  }
  targetEntries.push({ fileName: `word/${fileName}`, content: encoder.encode(buildHeaderOrFooterPartXml(kind, text, hasRule, activeWm)) });
}

function registerSingleHfPart(
  ctx: DocxExportContext,
  encoder: TextEncoder,
  kind: "hdr" | "ftr",
  slotKey: string,
  secIdx: number,
  text: string,
  hasRule: boolean,
  includeWatermark = false
): string {
  const partNo = ctx.nextHfPartSeq ?? 1;
  ctx.nextHfPartSeq = partNo + 1;
  const fileName = kind === "hdr" ? `header${partNo}.xml` : `footer${partNo}.xml`;
  const relId = `rId${ctx.nextRelSeq++}`;
  ctx.rels.push({ id: relId, type: kind === "hdr" ? REL_TYPE_HEADER : REL_TYPE_FOOTER, target: fileName });
  ctx.hfOverrides!.push({ partName: `/word/${fileName}`, contentType: kind === "hdr" ? MIME_WORD_HEADER : MIME_WORD_FOOTER });
  emitHfContentBytesAndRels(ctx, encoder, fileName, kind, slotKey, secIdx, text, hasRule, includeWatermark, ctx.hfEntries!);
  return relId;
}

function allocateSectionHfRelIds(
  secIdx: number,
  hf: DocxHeaderFooterData,
  ctx: DocxExportContext
): HeaderFooterRelIds {
  const encoder = new TextEncoder();
  ctx.hfEntries = ctx.hfEntries ?? [];
  ctx.hfOverrides = ctx.hfOverrides ?? [];
  const ids: HeaderFooterRelIds = {};
  const hMap = hf.sectionHeaderByIdx;
  const fMap = hf.sectionFooterByIdx;
  const defH = secIdx === 0 ? (hMap?.[0] ?? hMap?.["0"] ?? hf.headerText) : (hMap?.[secIdx] ?? hMap?.[String(secIdx)]);
  const defF = secIdx === 0 ? (fMap?.[0] ?? fMap?.["0"] ?? hf.footerTemplate) : (fMap?.[secIdx] ?? fMap?.[String(secIdx)]);
  const fstH = secIdx === 0 ? (hMap?.["0:first"] ?? hf.firstHeaderText) : hMap?.[`${secIdx}:first`];
  const fstF = secIdx === 0 ? (fMap?.["0:first"] ?? hf.firstFooterTemplate) : fMap?.[`${secIdx}:first`];
  const evnH = secIdx === 0 ? (hMap?.["0:even"] ?? hf.evenHeaderText) : hMap?.[`${secIdx}:even`];
  const evnF = secIdx === 0 ? (fMap?.["0:even"] ?? hf.evenFooterTemplate) : fMap?.[`${secIdx}:even`];
  const hasRawDefH = Boolean(hf.rawHeaderParts?.[`${secIdx}:default`] ?? (secIdx === 0 ? hf.rawHeaderParts?.default : undefined));
  const hasRawDefF = Boolean(hf.rawFooterParts?.[`${secIdx}:default`] ?? (secIdx === 0 ? hf.rawFooterParts?.default : undefined));
  const hasWm = Boolean(ctx.watermark?.text);
  const hasExplicitSec0Hdr = Boolean(defH || hasRawDefH || hf.isFirstPageDifferent || hf.isOddEvenDifferent);
  if (secIdx === 0 ? Boolean(hasExplicitSec0Hdr || hasWm) : (defH !== undefined || hasRawDefH)) {
    ids.defaultHeaderId = registerSingleHfPart(ctx, encoder, "hdr", "default", secIdx, defH ?? "", (secIdx === 0 ? hasExplicitSec0Hdr : true) && hf.hasHeaderBottomRule, true);
  }
  if (secIdx === 0 ? Boolean(defF || hasRawDefF || hf.isFirstPageDifferent || hf.isOddEvenDifferent) : (defF !== undefined || hasRawDefF)) {
    ids.defaultFooterId = registerSingleHfPart(ctx, encoder, "ftr", "default", secIdx, defF ?? "", false);
  }
  if (secIdx === 0 ? hf.isFirstPageDifferent : (fstH !== undefined || fstF !== undefined)) {
    if (secIdx === 0 || fstH !== undefined) ids.firstHeaderId = registerSingleHfPart(ctx, encoder, "hdr", "first", secIdx, fstH ?? "", false, hasWm);
    if (secIdx === 0 || fstF !== undefined) ids.firstFooterId = registerSingleHfPart(ctx, encoder, "ftr", "first", secIdx, fstF ?? "", false);
  }
  if (secIdx === 0 ? hf.isOddEvenDifferent : (evnH !== undefined || evnF !== undefined)) {
    if (secIdx === 0 || evnH !== undefined) ids.evenHeaderId = registerSingleHfPart(ctx, encoder, "hdr", "even", secIdx, evnH ?? defH ?? "", Boolean(evnH ?? defH) && hf.hasHeaderBottomRule, hasWm);
    if (secIdx === 0 || evnF !== undefined) ids.evenFooterId = registerSingleHfPart(ctx, encoder, "ftr", "even", secIdx, evnF ?? defF ?? "", false);
  }
  return ids;
}

function buildHeaderFooterRefsXml(hfRefs: HeaderFooterRelIds): string {
  const refs: string[] = [];
  if (hfRefs.defaultHeaderId) refs.push(`<w:headerReference w:type="default" r:id="${hfRefs.defaultHeaderId}"/>`);
  if (hfRefs.firstHeaderId) refs.push(`<w:headerReference w:type="first" r:id="${hfRefs.firstHeaderId}"/>`);
  if (hfRefs.evenHeaderId) refs.push(`<w:headerReference w:type="even" r:id="${hfRefs.evenHeaderId}"/>`);
  if (hfRefs.defaultFooterId) refs.push(`<w:footerReference w:type="default" r:id="${hfRefs.defaultFooterId}"/>`);
  if (hfRefs.firstFooterId) refs.push(`<w:footerReference w:type="first" r:id="${hfRefs.firstFooterId}"/>`);
  if (hfRefs.evenFooterId) refs.push(`<w:footerReference w:type="even" r:id="${hfRefs.evenFooterId}"/>`);
  return refs.join("");
}

function parseOptionalTwipsAttr(el: LiteElement, attrName: string): number | undefined {
  const raw = el.getAttribute(attrName);
  if (!raw) return undefined;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

function resolveInheritedSectionBreakSetup(el: LiteElement, inherited: DocxSectionSetup): DocxSectionSetup {
  const orientRaw = el.getAttribute("data-wo-section-orientation") ?? el.getAttribute("data-wo-section-orient");
  const isLandscape = orientRaw ? orientRaw === "landscape" : inherited.isLandscape;
  const explicitW = parseOptionalTwipsAttr(el, "data-wo-section-width-tw");
  const explicitH = parseOptionalTwipsAttr(el, "data-wo-section-height-tw");
  return {
    ...inherited,
    isLandscape,
    widthTw: explicitW ?? inherited.widthTw,
    heightTw: explicitH ?? inherited.heightTw,
    marginTopTw: parseOptionalTwipsAttr(el, "data-wo-section-margin-top-tw") ?? inherited.marginTopTw,
    marginBottomTw: parseOptionalTwipsAttr(el, "data-wo-section-margin-bottom-tw") ?? inherited.marginBottomTw,
    marginLeftTw: parseOptionalTwipsAttr(el, "data-wo-section-margin-left-tw") ?? inherited.marginLeftTw,
    marginRightTw: parseOptionalTwipsAttr(el, "data-wo-section-margin-right-tw") ?? inherited.marginRightTw,
    headerDistanceTw: parseOptionalTwipsAttr(el, "data-wo-section-header-tw") ?? inherited.headerDistanceTw,
    footerDistanceTw: parseOptionalTwipsAttr(el, "data-wo-section-footer-tw") ?? inherited.footerDistanceTw,
    gutterTw: parseOptionalTwipsAttr(el, "data-wo-section-gutter-tw") ?? inherited.gutterTw
  };
}

function buildSectionBreakSectPrXml(el: LiteElement, ctx: DocxExportContext): string {
  const secIdx = ctx.sectionBreakIndex ?? 0;
  ctx.sectionBreakIndex = secIdx + 1;
  const hfRefs = ctx.headerFooter ? allocateSectionHfRelIds(secIdx, ctx.headerFooter, ctx) : {};
  const refsXml = buildHeaderFooterRefsXml(hfRefs);
  const titlePgXml = ctx.headerFooter?.isFirstPageDifferent || hfRefs.firstHeaderId || hfRefs.firstFooterId ? "<w:titlePg/>" : "";
  const secBreak = el.getAttribute("data-wo-section-break") ?? "nextPage";
  const colAttr = el.getAttribute("data-wo-cols");
  const spaceAttr = el.getAttribute("data-wo-col-space") ?? "425";
  const sepAttr = el.getAttribute("data-wo-col-sep") === "1" ? ' w:sep="1"' : "";
  const fmtAttr = el.getAttribute("data-wo-page-number-format");
  const startAttr = el.getAttribute("data-wo-page-number-start");
  const pgNumAttrs = `${fmtAttr ? ` w:fmt="${escapeXml(fmtAttr)}"` : ""}${startAttr ? ` w:start="${escapeXml(startAttr)}"` : ""}`;
  const gridType = el.getAttribute("data-wo-doc-grid-type");
  const linePitch = el.getAttribute("data-wo-doc-grid-line-pitch") ?? "312";
  const charSpace = el.getAttribute("data-wo-doc-grid-char-space");
  const baseSec = ctx.inheritedSectionSetup ?? createDefaultDocxSection();
  const nextSec = resolveInheritedSectionBreakSetup(el, baseSec);
  const explicitTextDir = el.getAttribute("data-wo-section-text-direction");
  if (explicitTextDir) nextSec.textDirection = explicitTextDir as DocxSectionSetup["textDirection"];
  ctx.inheritedSectionSetup = nextSec;
  const { pgSzXml, pgMarXml } = buildSectPrPgSzAndMarXml(nextSec);
  const dirXmlVal = mapModeToOpenXmlTextDirection(nextSec.textDirection);
  return assembleOrderedSectPrXml({
    headerFooterRefsXml: refsXml,
    typeXml: `<w:type w:val="${escapeXml(secBreak)}"/>`,
    pgSzXml,
    pgMarXml,
    pgNumTypeXml: pgNumAttrs ? `<w:pgNumType${pgNumAttrs}/>` : "",
    colsXml: colAttr ? `<w:cols w:num="${escapeXml(colAttr)}" w:space="${escapeXml(spaceAttr)}"${sepAttr}/>` : "",
    textDirectionXml: dirXmlVal ? `<w:textDirection w:val="${escapeXml(dirXmlVal)}"/>` : "",
    titlePgXml,
    docGridXml: gridType ? `<w:docGrid w:type="${escapeXml(gridType)}" w:linePitch="${escapeXml(linePitch)}"${charSpace !== null ? ` w:charSpace="${escapeXml(charSpace)}"` : ""}/>` : ""
  });
}

function serializeSectionBreakParagraph(el: LiteElement, ctx: DocxExportContext): string {
  return `<w:p><w:pPr>${buildSectionBreakSectPrXml(el, ctx)}</w:pPr></w:p>`;
}

function serializeTxbxBlockChildrenToXml(
  containerEl: LiteElement,
  bodyWidthTw: number,
  ctx: DocxExportContext
): string {
  const parts: string[] = [];
  let inlineCluster: LiteNode[] = [];
  const flushInline = (): void => {
    const hasText = inlineCluster.some((nd) => (nd.kind === "element" && nd.localName.toLowerCase() !== "svg") || (nd.kind === "text" && nd.text.trim().length > 0));
    if (!hasText) { inlineCluster = []; return; }
    const baseFmt = deriveElementRunStyle(containerEl, createBaseRunStyle(DEFAULT_NORMAL_HALF_PT));
    baseFmt.highlightHex = null;
    const runsXml = serializeInlineNodesToXml(inlineCluster, baseFmt, ctx, false);
    if (runsXml) parts.push(`<w:p>${runsXml}</w:p>`);
    inlineCluster = [];
  };
  for (const node of containerEl.childNodes) {
    if (node.kind === "element" && node.localName.toLowerCase() === "svg") continue;
    const isTbParaSpan = node.kind === "element" && node.getAttribute("data-wo-tb-p") === "1";
    if (!isTableCellBlockElement(node) && !isTbParaSpan) {
      inlineCluster.push(node);
      continue;
    }
    flushInline();
    if (isTbParaSpan) {
      parts.push(...serializeParagraphBlockWithDropCapSplit(node, ctx));
      continue;
    }
    const lowerTag = node.localName.toLowerCase();
    if (lowerTag === "table") {
      const tblXml = serializeTableElement(node, Math.max(720, bodyWidthTw - 240), ctx);
      if (tblXml) parts.push(tblXml);
    } else if (lowerTag === "ul" || lowerTag === "ol") {
      parts.push(...serializeListElement(node, ctx, 0));
    } else {
      parts.push(...serializeParagraphBlockWithDropCapSplit(node, ctx));
    }
  }
  flushInline();
  if (parts.length === 0) return "";
  const lastBlock = parts[parts.length - 1]!;
  if (!lastBlock.endsWith("</w:p>") && !lastBlock.endsWith("<w:p/>")) parts.push("<w:p/>");
  return parts.join("");
}

function serializeTextBoxElement(el: LiteElement, ctx: DocxExportContext): string {
  const docPrId = ctx.nextDocPrId++;
  const box = extractShapeBoxEmuAndWrap(el, 2880000, 1440000);
  const tbId = el.getAttribute("data-wo-tb-id") ?? el.getAttribute("id") ?? `tb_${docPrId}`;
  const nextId = el.getAttribute("data-wo-tb-next");
  const prevId = el.getAttribute("data-wo-tb-prev");
  const nextAttr = nextId ? ` w14:next="${escapeXml(nextId)}"` : "";
  const prevAttr = prevId ? ` w14:prev="${escapeXml(prevId)}"` : "";
  const innerXml = serializeTxbxBlockChildrenToXml(el, 5000, ctx)
    || `<w:p>${serializeInlineNodesToXml(el.childNodes, createBaseRunStyle(DEFAULT_NORMAL_HALF_PT), ctx, false) || `<w:r><w:t xml:space="preserve">${escapeXml(el.textContent || "")}</w:t></w:r>`}</w:p>`;
  const txbxXml = `<wps:txbx><w:txbxContent w14:id="${escapeXml(tbId)}"${nextAttr}${prevAttr}>${innerXml}</w:txbxContent></wps:txbx>`;
  const drawingRunXml = buildWordprocessingShapeDrawingXml({
    docPrId, docPrName: `TextBox_${docPrId}`, cx: box.cx, cy: box.cy, isTextBox: true, prst: "rect", txbxXml, includeW14Ns: true,
    wrapMode: box.wrapMode, floatSide: box.floatSide, anchorMetaJson: box.anchorMetaJson, wrapPolygonAttr: box.wrapPolygonAttr
  });
  return `<w:p>${drawingRunXml}</w:p>`;
}

function serializeGenericShapeOrSmartArtElement(el: LiteElement, ctx: DocxExportContext): string {
  const docPrId = ctx.nextDocPrId++;
  const box = extractShapeBoxEmuAndWrap(el, 2400000, 1200000);
  const isSmartArt = Boolean(el.getAttribute("data-wo-smartart"));
  const shapeAttr = isSmartArt ? "smartart" : el.getAttribute("data-wo-shape");
  const prst = resolveShapePresetName(shapeAttr);
  const docPrName = isSmartArt ? "Shape_smartart" : `Shape_${prst}`;
  const styleRaw = el.getAttribute("style") ?? "";
  const bgHexMatch = styleRaw.match(/background(?:-color)?:\s*#([0-9a-fA-F]{6})/i);
  const fillXml = bgHexMatch ? `<a:solidFill><a:srgbClr val="${bgHexMatch[1]!.toUpperCase()}"/></a:solidFill>` : "";
  const innerXml = serializeTxbxBlockChildrenToXml(el, 5000, ctx);
  const txbxXml = innerXml ? `<wps:txbx><w:txbxContent>${innerXml}</w:txbxContent></wps:txbx>` : "";
  const drawingRunXml = buildWordprocessingShapeDrawingXml({
    docPrId, docPrName, cx: box.cx, cy: box.cy, isTextBox: false, prst, fillXml, txbxXml,
    wrapMode: box.wrapMode, floatSide: box.floatSide, anchorMetaJson: box.anchorMetaJson, wrapPolygonAttr: box.wrapPolygonAttr
  });
  return `<w:p>${drawingRunXml}</w:p>`;
}

const REL_TYPE_CHART = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart";
const MIME_DRAWINGML_CHART = "application/vnd.openxmlformats-officedocument.drawingml.chart+xml";

function buildStandardDrawingMlChartXml(resolvedType: string, rawChartData: string): string {
  const norm = resolvedType.toLowerCase();
  const chartTag = norm.includes("line") ? "lineChart" : norm.includes("pie") ? "pieChart" : "barChart";
  const barDir = chartTag === "barChart" ? `<c:barDir val="${norm.includes("bar") ? "bar" : "col"}"/><c:grouping val="clustered"/>` : "";
  const nums = rawChartData.match(/-?\d+(?:\.\d+)?/g)?.map(Number).filter(Number.isFinite) ?? [];
  const vals = nums.length > 0 ? nums.slice(0, 12) : [35, 68, 52, 84];
  const catPts = vals.map((_v, idx) => `<c:pt idx="${idx}"><c:v>Q${idx + 1}</c:v></c:pt>`).join("");
  const valPts = vals.map((val, idx) => `<c:pt idx="${idx}"><c:v>${val}</c:v></c:pt>`).join("");
  const axIds = chartTag === "pieChart" ? "" : `<c:axId val="1001"/><c:axId val="1002"/>`;
  const axesXml = chartTag === "pieChart" ? "" : `<c:catAx><c:axId val="1001"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="b"/><c:crossAx val="1002"/></c:catAx><c:valAx><c:axId val="1002"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="l"/><c:crossAx val="1001"/></c:valAx>`;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><c:chart><c:plotArea><c:${chartTag}>${barDir}<c:ser><c:idx val="0"/><c:order val="0"/><c:cat><c:strLit><c:ptCount val="${vals.length}"/>${catPts}</c:strLit></c:cat><c:val><c:numLit><c:ptCount val="${vals.length}"/>${valPts}</c:numLit></c:val></c:ser>${axIds}</c:${chartTag}>${axesXml}</c:plotArea></c:chart></c:chartSpace>`;
}

function serializeWriterChartBlockElement(el: LiteElement, ctx: DocxExportContext): string {
  const docPrId = ctx.nextDocPrId++;
  const rawTag = el.localName.toLowerCase() === "div" ? "div" : "figure";
  const chartAttr = el.getAttribute("data-wo-chart") ?? "1";
  const chartType = el.getAttribute("data-wo-chart-type") ?? undefined;
  const chartData = el.getAttribute("data-wo-chart-data") ?? "";
  const encodedMeta = encodeURIComponent(JSON.stringify({ tag: rawTag, chartAttr, chartType, chartData }));
  const resolvedType = chartType ?? (chartAttr !== "1" ? chartAttr : "column");
  ctx.hfEntries = ctx.hfEntries ?? [];
  ctx.hfOverrides = ctx.hfOverrides ?? [];
  const chartNum = ctx.hfEntries.filter((entry) => entry.fileName.startsWith("word/charts/")).length + 1;
  const chartRelId = `rId${ctx.nextRelSeq++}`;
  ctx.rels.push({ id: chartRelId, type: REL_TYPE_CHART, target: `charts/chart${chartNum}.xml` });
  ctx.hfEntries.push({
    fileName: `word/charts/chart${chartNum}.xml`,
    content: new TextEncoder().encode(buildStandardDrawingMlChartXml(resolvedType, chartData))
  });
  ctx.hfOverrides.push({ partName: `/word/charts/chart${chartNum}.xml`, contentType: MIME_DRAWINGML_CHART });
  return `<w:p><w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><wp:extent cx="3429000" cy="2286000"/><wp:docPr id="${docPrId}" name="WoChart_${escapeXml(resolvedType)}" descr="wo-chart-meta:${escapeXml(encodedMeta)}"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="${chartRelId}"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
}

function collectTocRowElements(root: LiteElement): LiteElement[] {
  const result: LiteElement[] = [];
  const walk = (node: LiteElement): void => {
    if (node.getAttribute("data-toc-target")) result.push(node);
    for (const child of node.children) walk(child);
  };
  walk(root);
  return result;
}

function findTocChild(root: LiteElement, predicate: (el: LiteElement) => boolean): LiteElement | null {
  for (const child of root.children) {
    if (predicate(child)) return child;
    const found = findTocChild(child, predicate);
    if (found) return found;
  }
  return null;
}

function extractTocHeadingText(tocEl: LiteElement): string {
  for (const child of tocEl.children) {
    if (child.getAttribute("data-toc-target")) continue;
    if (findTocChild(child, (childEl) => Boolean(childEl.getAttribute("data-toc-target")))) continue;
    const text = child.textContent.trim();
    if (text) return text;
  }
  return isEnglishLocale() ? "Table of Contents" : "目录";
}

function resolveTocRowLevel(rowEl: LiteElement): number {
  const rawLevelAttr = rowEl.getAttribute("data-toc-level");
  if (rawLevelAttr) {
    const parsed = Number.parseInt(rawLevelAttr, 10);
    if (Number.isFinite(parsed)) return Math.max(1, Math.min(9, parsed));
  }
  const css = parseInlineStyleMap(rowEl.getAttribute("style"));
  const padPx = Number.parseFloat(css.get("padding-left") ?? "0");
  if (Number.isFinite(padPx) && padPx > 0) {
    return Math.max(1, Math.min(9, Math.round(padPx / 18) + 1));
  }
  return 1;
}

function buildTocPageRefRunsXml(targetAnchor: string, pageNum: string): string {
  const safeAnchor = escapeXml(targetAnchor || "_TocRef");
  return (
    `<w:r><w:fldChar w:fldCharType="begin"/></w:r>` +
    `<w:r><w:instrText xml:space="preserve"> PAGEREF ${safeAnchor} \\h </w:instrText></w:r>` +
    `<w:r><w:fldChar w:fldCharType="separate"/></w:r>` +
    `<w:r><w:t>${escapeXml(pageNum)}</w:t></w:r>` +
    `<w:r><w:fldChar w:fldCharType="end"/></w:r>`
  );
}

function serializeTocElement(el: LiteElement, bodyWidthTw: number, ctx: DocxExportContext): string {
  const rows = collectTocRowElements(el);
  const headingText = extractTocHeadingText(el);
  const maxLevel = Math.max(1, Math.min(9, Number.parseInt(el.getAttribute("data-toc-max-level") ?? "3", 10) || 3));
  (ctx.usedStyleIds ??= new Set()).add("TOCHeading");
  const tocFieldHeadXml =
    `<w:r><w:fldChar w:fldCharType="begin"/></w:r>` +
    `<w:r><w:instrText xml:space="preserve"> TOC \\o "1-${maxLevel}" \\h \\z \\u </w:instrText></w:r>` +
    `<w:r><w:fldChar w:fldCharType="separate"/></w:r>`;
  const tocFieldEndXml = `<w:r><w:fldChar w:fldCharType="end"/></w:r>`;
  const paras: string[] = [
    `<w:p><w:pPr><w:pStyle w:val="TOCHeading"/><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:b/><w:sz w:val="30"/></w:rPr><w:t>${escapeXml(headingText)}</w:t></w:r></w:p>`
  ];
  if (rows.length === 0) {
    paras.push(`<w:p>${tocFieldHeadXml}${tocFieldEndXml}</w:p>`);
  } else {
    const posTw = Math.max(7000, bodyWidthTw - 200);
    rows.forEach((row, rowIdx) => {
      const target = row.getAttribute("data-toc-target") ?? "";
      const level = resolveTocRowLevel(row);
      ctx.usedStyleIds!.add(`TOC${level}`);
      const linkEl = findTocChild(row, (childEl) => childEl.localName === "a");
      const pageEl = findTocChild(row, (childEl) => Boolean(childEl.getAttribute("data-toc-page")));
      const title = linkEl?.textContent?.trim() || row.textContent.trim();
      const pageNum = pageEl?.textContent?.trim() || "1";
      const leadFld = rowIdx === 0 ? tocFieldHeadXml : "";
      const tailFld = rowIdx === rows.length - 1 ? tocFieldEndXml : "";
      const pageRefXml = buildTocPageRefRunsXml(target, pageNum);
      paras.push(
        `<w:p><w:pPr><w:pStyle w:val="TOC${level}"/><w:tabs><w:tab w:val="right" w:leader="dot" w:pos="${posTw}"/></w:tabs></w:pPr>${leadFld}<w:hyperlink w:anchor="${escapeXml(target)}"><w:r><w:t>${escapeXml(title)}</w:t></w:r><w:r><w:tab/></w:r>${pageRefXml}</w:hyperlink>${tailFld}</w:p>`
      );
    });
  }
  return `<w:sdt><w:sdtPr><w:docPartObj><w:docPartGallery w:val="Table of Contents"/><w:docPartUnique/></w:docPartObj></w:sdtPr><w:sdtContent>${paras.join("")}</w:sdtContent></w:sdt>`;
}

function isSkippedMetaOrBannerElement(el: LiteElement, tag: string, cls: string): boolean {
  if (tag === "section" && (cls.includes("wo-endnote-section") || cls.includes("wo-footnote-store"))) return true;
  const classTokens = cls.split(/\s+/);
  if (classTokens.includes("wo-notes-config-meta") || classTokens.includes("wo-protection-meta")) return true;
  return (
    el.getAttribute("data-wo-signature-banner") !== null ||
    el.getAttribute("data-wo-watermark") !== null ||
    el.getAttribute("data-wo-note-sep") !== null
  );
}

function serializeBreakOrBlockElement(el: LiteElement, bodyWidthTw: number, ctx: DocxExportContext): string[] {
  const tag = el.localName.toLowerCase();
  const cls = el.getAttribute("class") ?? "";
  if (isSkippedMetaOrBannerElement(el, tag, cls)) return [];
  if (el.getAttribute("data-wo-toc")) {
    return [serializeTocElement(el, bodyWidthTw, ctx)];
  }
  if (el.getAttribute("data-wo-chart") !== null) {
    return [serializeWriterChartBlockElement(el, ctx)];
  }
  if (el.getAttribute("data-wo-section-break")) {
    return [serializeSectionBreakParagraph(el, ctx)];
  }
  if (el.getAttribute("data-wo-textbox") || el.getAttribute("data-wo-tb-id")) {
    return [serializeTextBoxElement(el, ctx)];
  }
  if (el.getAttribute("data-wo-shape") || el.getAttribute("data-wo-smartart")) {
    return [serializeGenericShapeOrSmartArtElement(el, ctx)];
  }
  const pgBreak = el.getAttribute("data-wo-page-break");
  if (pgBreak) {
    const brType = pgBreak === "column" ? "column" : "page";
    return [`<w:p><w:r><w:br w:type="${brType}"/></w:r></w:p>`];
  }
  if (tag === "hr") {
    return [`<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="D9DFE8"/></w:pBdr></w:pPr></w:p>`];
  }
  if (tag === "table") return [serializeTableElement(el, bodyWidthTw, ctx)];
  if (tag === "ul" || tag === "ol") return serializeListElement(el, ctx, 0);
  return serializeParagraphBlockWithDropCapSplit(el, ctx);
}

function appendSerializedBlockWithInlineSectMerge(
  child: LiteElement,
  targetBlocks: string[],
  bodyWidthTw: number,
  ctx: DocxExportContext
): void {
  if (child.getAttribute("data-wo-section-break") && child.getAttribute("data-wo-sect-inline-prev") === "1" && targetBlocks.length > 0) {
    const prevXml = targetBlocks[targetBlocks.length - 1]!;
    if (prevXml.startsWith("<w:p>") && prevXml.endsWith("</w:p>") && !prevXml.includes("<w:sectPr")) {
      const sectPrXml = buildSectionBreakSectPrXml(child, ctx);
      targetBlocks[targetBlocks.length - 1] = prevXml.startsWith("<w:p><w:pPr>")
        ? prevXml.replace("</w:pPr>", `${sectPrXml}</w:pPr>`)
        : `<w:p><w:pPr>${sectPrXml}</w:pPr>${prevXml.slice(5)}`;
      return;
    }
  }
  targetBlocks.push(...serializeBreakOrBlockElement(child, bodyWidthTw, ctx));
}

function isHeadingOutlineWrapperElement(el: LiteElement): boolean {
  const tag = el.localName.toLowerCase();
  return (tag === "div" || tag === "article") && el.getAttribute("data-wo-heading-outline-spec") !== null;
}

function appendSerializedChildBlocks(
  containerEl: LiteElement,
  targetBlocks: string[],
  bodyWidthTw: number,
  ctx: DocxExportContext
): void {
  for (const child of Array.from(containerEl.children)) {
    if (isHeadingOutlineWrapperElement(child)) {
      appendSerializedChildBlocks(child, targetBlocks, bodyWidthTw, ctx);
      continue;
    }
    appendSerializedBlockWithInlineSectMerge(child, targetBlocks, bodyWidthTw, ctx);
  }
}

function findHeadingOutlineSpecInRoot(rootEl: LiteElement, options?: DocxExportOptions): string | null {
  if (options?.headingOutlineSpec) return options.headingOutlineSpec;
  const direct = rootEl.getAttribute("data-wo-heading-outline-spec");
  if (direct) return direct;
  for (const child of Array.from(rootEl.children)) {
    const childSpec = child.getAttribute("data-wo-heading-outline-spec");
    if (childSpec) return childSpec;
  }
  return null;
}

function registerRootHeadingOutlineIfPresent(rootEl: LiteElement, ctx: DocxExportContext, options?: DocxExportOptions): void {
  const rawSpec = findHeadingOutlineSpecInRoot(rootEl, options);
  if (!rawSpec) return;
  try {
    const parsed = JSON.parse(rawSpec) as OutlineLevelSpec[];
    if (!Array.isArray(parsed) || parsed.length !== 9) return;
    const linkedMap = new Map<number, number>();
    parsed.forEach((sp, idx) => {
      if (sp.linkedHeadingLevel >= 1 && sp.linkedHeadingLevel <= 6) linkedMap.set(sp.linkedHeadingLevel, idx);
    });
    if (linkedMap.size === 0) return;
    const numId = ctx.lists.length + 1;
    ctx.lists.push({ numId, kind: "outline", start: parsed[0]?.startAt ?? 1, explicitLevels: convertOutlineSpecsToDocxLevels(parsed) });
    ctx.headingOutlineNumId = numId;
    ctx.headingOutlineLinkedByLvl = linkedMap;
  } catch (err: unknown) {
    if (err instanceof Error && err.message.length < 0) return;
  }
}

function attachHeaderFooterParts(
  hf: DocxHeaderFooterData,
  ctx: DocxExportContext,
  entries: ZipFileEntryInput[],
  overrides: Array<{ partName: string; contentType: string }>
): HeaderFooterRelIds {
  const encoder = new TextEncoder();
  const ids: HeaderFooterRelIds = {};
  const hasWm = Boolean(ctx.watermark?.text);
  const addPart = (kind: "hdr" | "ftr", slotKey: string, fileName: string, text: string, hasRule: boolean, includeWm = false): string => {
    const relId = `rId${ctx.nextRelSeq++}`;
    ctx.rels.push({ id: relId, type: kind === "hdr" ? REL_TYPE_HEADER : REL_TYPE_FOOTER, target: fileName });
    overrides.push({ partName: `/word/${fileName}`, contentType: kind === "hdr" ? MIME_WORD_HEADER : MIME_WORD_FOOTER });
    emitHfContentBytesAndRels(ctx, encoder, fileName, kind, slotKey, 0, text, hasRule, includeWm, entries);
    return relId;
  };
  const hasExplicitHdr = Boolean(hf.headerText || hf.rawHeaderParts?.default || hf.isFirstPageDifferent || hf.isOddEvenDifferent);
  if (hasExplicitHdr || hasWm) {
    ids.defaultHeaderId = addPart("hdr", "default", "header1.xml", hf.headerText, hasExplicitHdr && hf.hasHeaderBottomRule, true);
  }
  if (hf.footerTemplate || hf.rawFooterParts?.default || hf.isFirstPageDifferent || hf.isOddEvenDifferent) {
    ids.defaultFooterId = addPart("ftr", "default", "footer1.xml", hf.footerTemplate, false);
  }
  if (hf.isFirstPageDifferent) {
    ids.firstHeaderId = addPart("hdr", "first", "header2.xml", hf.firstHeaderText ?? "", false, hasWm);
    ids.firstFooterId = addPart("ftr", "first", "footer2.xml", hf.firstFooterTemplate ?? "", false);
  }
  if (hf.isOddEvenDifferent) {
    ids.evenHeaderId = addPart("hdr", "even", "header3.xml", hf.evenHeaderText ?? hf.headerText, Boolean(hf.evenHeaderText ?? hf.headerText) && hf.hasHeaderBottomRule, hasWm);
    ids.evenFooterId = addPart("ftr", "even", "footer3.xml", hf.evenFooterTemplate ?? hf.footerTemplate, false);
  }
  return ids;
}

function applyRootDocGridToSection(rootEl: LiteElement, section: DocxSectionSetup, options?: DocxExportOptions): void {
  const gridTypeAttr = rootEl.getAttribute("data-wo-doc-grid-type") ?? rootEl.children[0]?.getAttribute("data-wo-doc-grid-type");
  if (!gridTypeAttr || options?.section?.docGrid) return;
  const linePitchAttr = rootEl.getAttribute("data-wo-doc-grid-line-pitch") ?? rootEl.children[0]?.getAttribute("data-wo-doc-grid-line-pitch");
  const charSpaceAttr = rootEl.getAttribute("data-wo-doc-grid-char-space") ?? rootEl.children[0]?.getAttribute("data-wo-doc-grid-char-space");
  section.docGrid = {
    type: gridTypeAttr as NonNullable<DocxSectionSetup["docGrid"]>["type"],
    linePitchTw: linePitchAttr !== null ? Number.parseInt(linePitchAttr, 10) : 312,
    charSpace: charSpaceAttr !== null ? Number.parseInt(charSpaceAttr, 10) : undefined
  };
}

function resolveExportBlockHost(rootEl: LiteElement): LiteElement {
  const singleChild = rootEl.children.length === 1 ? rootEl.children[0] : undefined;
  const singleTag = singleChild?.localName.toLowerCase();
  const isWrapper = Boolean(
    singleChild &&
      (singleTag === "div" || singleTag === "article") &&
      (singleChild.getAttribute("data-wo-heading-outline-spec") !== null ||
        singleChild.getAttribute("id") === "wo-writer-active-page" ||
        (singleChild.getAttribute("class") ?? "").includes("wo-page"))
  );
  return isWrapper && singleChild ? singleChild : rootEl;
}

export function exportWriterDocToDocxBytes(htmlContent: string, options?: DocxExportOptions): Uint8Array {
  const section: DocxSectionSetup = { ...createDefaultDocxSection(), ...options?.section };
  if (options?.pageBorders) section.pageBorders = options.pageBorders;
  const rootEl = parseHtmlToLiteRoot(htmlContent);
  applyRootDocGridToSection(rootEl, section, options);
  const headerFooter: DocxHeaderFooterData = { ...createDefaultHeaderFooterData(), ...options?.headerFooter };
  const protection = resolveDocumentProtection(rootEl, options);
  const notesSettings = resolveNotesSettings(rootEl, options);
  const bodyWidthTw = Math.max(1440, (section.isLandscape ? Math.max(section.widthTw, section.heightTw) : Math.min(section.widthTw, section.heightTw)) - section.marginLeftTw - section.marginRightTw);
  const keepSigs = options?.preserveSignatures === true;
  const ctx: DocxExportContext = {
    nextRelSeq: 1, nextBookmarkId: 1, nextRevisionId: 1, nextDocPrId: 1, nextCommentId: 1,
    rels: [], media: [], embeddings: options?.embeddings ? [...options.embeddings] : [],
    customXmlParts: options?.customXmlParts ? [...options.customXmlParts] : [],
    signatureFiles: keepSigs && options?.signatureFiles ? [...options.signatureFiles] : [],
    comments: [], endnotes: new Map(), footnotes: new Map(), lists: [],
    usedStyleIds: new Set(), numIdByGroupId: new Map(),
    serializeBlockChildrenToXml: serializeTxbxBlockChildrenToXml,
    sectionBreakIndex: 0, nextHfPartSeq: 1, headerFooter, watermark: options?.watermark,
    inheritedSectionSetup: { ...section }, hfEntries: [], hfOverrides: []
  };
  registerRootHeadingOutlineIfPresent(rootEl, ctx, options);
  preindexExportCommentSpans(rootEl, ctx);
  collectFootnotesFromDom(rootEl, ctx);
  collectEndnotesFromDom(rootEl, ctx);
  const blockHost = resolveExportBlockHost(rootEl);
  const bodyBlocks: string[] = [];
  appendSerializedChildBlocks(blockHost, bodyBlocks, bodyWidthTw, ctx);
  if (bodyBlocks.length === 0) bodyBlocks.push(serializeParagraphBlock(rootEl, ctx));
  const bgHex = normalizeHexColor(options?.pageBackgroundHex) ?? (options?.pageBackgroundHex ? options.pageBackgroundHex.replace(/^#/, "").toUpperCase() : undefined);
  return assembleDocxZipPackage(bodyBlocks.join(""), section, headerFooter, ctx, protection, notesSettings, bgHex);
}

function extractProtectionFromElement(el: LiteElement): DocxDocumentProtection | undefined {
  const protType = el.getAttribute("data-wo-doc-protection");
  if (!protType) return undefined;
  const enforced = el.getAttribute("data-wo-protection-enforced") !== "0" && el.getAttribute("data-wo-protection-enforced") !== "false";
  const sidRaw = el.getAttribute("data-wo-protection-algorithm-sid");
  const spinRaw = el.getAttribute("data-wo-protection-spin-count");
  return {
    edit: protType as DocxProtectionEditMode,
    enforcement: enforced,
    cryptProviderType: el.getAttribute("data-wo-protection-provider") ?? undefined,
    cryptAlgorithmClass: el.getAttribute("data-wo-protection-alg-class") ?? undefined,
    cryptAlgorithmType: el.getAttribute("data-wo-protection-alg-type") ?? undefined,
    cryptAlgorithmSid: sidRaw ? Number.parseInt(sidRaw, 10) : undefined,
    cryptSpinCount: spinRaw ? Number.parseInt(spinRaw, 10) : undefined,
    hash: el.getAttribute("data-wo-protection-hash") ?? undefined,
    salt: el.getAttribute("data-wo-protection-salt") ?? undefined
  };
}

function resolveDocumentProtection(rootEl: LiteElement, options?: DocxExportOptions): DocxDocumentProtection | undefined {
  if (options?.protection) return options.protection;
  const direct = extractProtectionFromElement(rootEl);
  if (direct) return direct;
  for (const child of rootEl.children) {
    const fromChild = extractProtectionFromElement(child);
    if (fromChild) return fromChild;
  }
  for (const divEl of findDescendantsByLocal(rootEl, "div")) {
    const fromDescendant = extractProtectionFromElement(divEl);
    if (fromDescendant) return fromDescendant;
  }
  return undefined;
}

function extractNotesSettingsFromElement(el: LiteElement): DocxNotesSettings | undefined {
  const fnPos = el.getAttribute("data-wo-footnote-pos");
  const fnFmt = el.getAttribute("data-wo-footnote-format");
  const fnStartRaw = el.getAttribute("data-wo-footnote-start");
  const fnRestart = el.getAttribute("data-wo-footnote-restart");
  const enPos = el.getAttribute("data-wo-endnote-pos");
  const enFmt = el.getAttribute("data-wo-endnote-format");
  const enStartRaw = el.getAttribute("data-wo-endnote-start");
  const enRestart = el.getAttribute("data-wo-endnote-restart");
  const hasFn = Boolean(fnPos || fnFmt || fnStartRaw || fnRestart);
  const hasEn = Boolean(enPos || enFmt || enStartRaw || enRestart);
  if (!hasFn && !hasEn) return undefined;
  const footnotePr = hasFn
    ? {
        pos: (fnPos as DocxNotePrSetup["pos"]) || undefined,
        numFmt: (fnFmt as DocxNotePrSetup["numFmt"]) || undefined,
        numStart: fnStartRaw ? Number.parseInt(fnStartRaw, 10) : undefined,
        numRestart: (fnRestart as DocxNotePrSetup["numRestart"]) || undefined
      }
    : undefined;
  const endnotePr = hasEn
    ? {
        pos: (enPos as DocxNotePrSetup["pos"]) || undefined,
        numFmt: (enFmt as DocxNotePrSetup["numFmt"]) || undefined,
        numStart: enStartRaw ? Number.parseInt(enStartRaw, 10) : undefined,
        numRestart: (enRestart as DocxNotePrSetup["numRestart"]) || undefined
      }
    : undefined;
  return { footnotePr, endnotePr };
}

function resolveNotesSettings(rootEl: LiteElement, options?: DocxExportOptions): DocxNotesSettings | undefined {
  if (options?.notesSettings) return options.notesSettings;
  const direct = extractNotesSettingsFromElement(rootEl);
  if (direct) return direct;
  for (const child of rootEl.children) {
    const fromChild = extractNotesSettingsFromElement(child);
    if (fromChild) return fromChild;
  }
  for (const divEl of findDescendantsByLocal(rootEl, "div")) {
    const fromDescendant = extractNotesSettingsFromElement(divEl);
    if (fromDescendant) return fromDescendant;
  }
  return undefined;
}

function attachAuxNoteParts(
  ctx: DocxExportContext,
  encoder: TextEncoder,
  entries: ZipFileEntryInput[],
  overrides: Array<{ partName: string; contentType: string }>
): void {
  if (ctx.lists.length > 0) {
    ctx.rels.push({ id: `rId${ctx.nextRelSeq++}`, type: REL_TYPE_NUMBERING, target: "numbering.xml" });
    overrides.push({ partName: "/word/numbering.xml", contentType: MIME_WORD_NUMBERING });
    entries.push({ fileName: "word/numbering.xml", content: encoder.encode(buildNumberingXml(ctx.lists)) });
  }
  if (ctx.comments.length > 0) {
    ctx.rels.push({ id: `rId${ctx.nextRelSeq++}`, type: REL_TYPE_COMMENTS, target: "comments.xml" });
    overrides.push({ partName: "/word/comments.xml", contentType: MIME_WORD_COMMENTS });
    entries.push({ fileName: "word/comments.xml", content: encoder.encode(buildCommentsXml(ctx.comments)) });
    ctx.rels.push({ id: `rId${ctx.nextRelSeq++}`, type: REL_TYPE_COMMENTS_EXTENDED, target: "commentsExtended.xml" });
    overrides.push({ partName: "/word/commentsExtended.xml", contentType: MIME_WORD_COMMENTS_EXTENDED });
    entries.push({ fileName: "word/commentsExtended.xml", content: encoder.encode(buildCommentsExtendedXml(ctx.comments)) });
  }
  if (ctx.footnotes.size > 0) {
    ctx.rels.push({ id: `rId${ctx.nextRelSeq++}`, type: REL_TYPE_FOOTNOTES, target: "footnotes.xml" });
    overrides.push({ partName: "/word/footnotes.xml", contentType: MIME_WORD_FOOTNOTES });
    entries.push({ fileName: "word/footnotes.xml", content: encoder.encode(buildFootnotesXml(ctx.footnotes)) });
  }
  if (ctx.endnotes.size > 0) {
    ctx.rels.push({ id: `rId${ctx.nextRelSeq++}`, type: REL_TYPE_ENDNOTES, target: "endnotes.xml" });
    overrides.push({ partName: "/word/endnotes.xml", contentType: MIME_WORD_ENDNOTES });
    entries.push({ fileName: "word/endnotes.xml", content: encoder.encode(buildEndnotesXml(ctx.endnotes)) });
  }
}

function appendEmbedCustomAndSignatureParts(
  ctx: DocxExportContext,
  entries: ZipFileEntryInput[],
  overrides: Array<{ partName: string; contentType: string }>
): void {
  const dedupedEmbeddings = new Map<string, (typeof ctx.embeddings)[number]>();
  for (const embed of ctx.embeddings) {
    const rawClean = embed.partName.replace(/^\//, "");
    const cleanPart = rawClean.startsWith("embeddings/") ? `word/${rawClean}` : rawClean;
    dedupedEmbeddings.set(cleanPart, embed);
  }
  for (const [cleanPart, embed] of dedupedEmbeddings.entries()) {
    overrides.push({ partName: `/${cleanPart}`, contentType: embed.contentType || MIME_OLE_OBJECT });
    entries.push({ fileName: cleanPart, content: embed.bytes });
  }
  for (const part of ctx.customXmlParts) {
    overrides.push({ partName: `/${part.propsPartName || "customXml/itemProps1.xml"}`, contentType: MIME_CUSTOM_XML_PROPS });
  }
  entries.push(...generateCustomXmlZipEntries(ctx.customXmlParts));
  for (const sigFile of ctx.signatureFiles) {
    const cleanSigName = sigFile.fileName.replace(/^\//, "");
    entries.push({ fileName: cleanSigName, content: sigFile.bytes });
    if (cleanSigName.toLowerCase().endsWith(".rels")) continue;
    const isOrigin = cleanSigName === "_xmlsignatures/origin.sigs";
    overrides.push({ partName: `/${cleanSigName}`, contentType: isOrigin ? MIME_SIGNATURE_ORIGIN : MIME_SIGNATURE_XML });
  }
}

function assembleDocxZipPackage(
  bodyInnerXml: string,
  section: DocxSectionSetup,
  headerFooter: DocxHeaderFooterData,
  ctx: DocxExportContext,
  protection?: DocxDocumentProtection,
  notesSettings?: DocxNotesSettings,
  pageBackgroundHex?: string
): Uint8Array {
  const encoder = new TextEncoder();
  const entries: ZipFileEntryInput[] = [];
  const overrides: Array<{ partName: string; contentType: string }> = [
    { partName: "/word/document.xml", contentType: MIME_WORD_MAIN },
    { partName: "/word/styles.xml", contentType: MIME_WORD_STYLES },
    { partName: "/word/settings.xml", contentType: MIME_WORD_SETTINGS }
  ];
  ctx.rels.push({ id: `rId${ctx.nextRelSeq++}`, type: REL_TYPE_STYLES, target: "styles.xml" });
  ctx.rels.push({ id: `rId${ctx.nextRelSeq++}`, type: REL_TYPE_SETTINGS, target: "settings.xml" });
  appendEmbedCustomAndSignatureParts(ctx, entries, overrides);
  attachAuxNoteParts(ctx, encoder, entries, overrides);
  const finalSecIdx = ctx.sectionBreakIndex ?? 0;
  const hfRelIds = finalSecIdx === 0 && (!headerFooter.sectionHeaderByIdx && !headerFooter.sectionFooterByIdx)
    ? attachHeaderFooterParts(headerFooter, ctx, entries, overrides)
    : allocateSectionHfRelIds(finalSecIdx, headerFooter, ctx);
  if (ctx.hfOverrides?.length) overrides.push(...ctx.hfOverrides);
  if (ctx.hfEntries?.length) entries.push(...ctx.hfEntries);
  const sectPrXml = buildSectPrXml(section, hfRelIds, Boolean(headerFooter.isFirstPageDifferent || hfRelIds.firstHeaderId || hfRelIds.firstFooterId));
  const bgXml = pageBackgroundHex ? `<w:background w:color="${escapeXml(pageBackgroundHex)}"/>` : "";
  const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="${NS_WORD_MAIN}" xmlns:m="${NS_OFFICE_MATH}" xmlns:r="${NS_OFFICE_REL}" xmlns:wp="${NS_DRAWING_WP}" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">${bgXml}<w:body>${bodyInnerXml}${sectPrXml}</w:body></w:document>`;
  entries.push({ fileName: "[Content_Types].xml", content: encoder.encode(buildContentTypesXml(overrides, ctx.media)) });
  entries.push({ fileName: "_rels/.rels", content: encoder.encode(buildRootRelsXml(ctx.customXmlParts, ctx.signatureFiles)) });
  entries.push({ fileName: "word/document.xml", content: encoder.encode(docXml) });
  entries.push({ fileName: "word/_rels/document.xml.rels", content: encoder.encode(buildDocRelsXml(ctx.rels)) });
  entries.push({ fileName: "word/styles.xml", content: encoder.encode(buildStylesXml(ctx.usedStyleIds)) });
  entries.push({ fileName: "word/settings.xml", content: encoder.encode(buildSettingsXml(headerFooter.isOddEvenDifferent, protection, notesSettings, section.isMirrorMargins, Boolean(pageBackgroundHex))) });
  for (const media of ctx.media) entries.push({ fileName: media.partName.replace(/^\//, ""), content: media.bytes });
  return encodeZipStoreArchive(entries);
}
