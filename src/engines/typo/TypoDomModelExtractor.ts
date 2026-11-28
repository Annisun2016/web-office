import { parseWrapPolygon } from "../WriterWrapPolygonEngine";
import { formatListMarkerText } from "./TypoListMarker";
import type {
  TypoFloatingZone,
  TypoFlowBlock,
  TypoListMarker,
  TypoParagraph,
  TypoParagraphBorders,
  TypoParagraphProps,
  TypoRubyProps,
  TypoRun,
  TypoRunProps,
  TypoTableRowMetrics,
  TypoTabStop
} from "./TypoModel";
import {
  NORMAL_DOTM_SECTION,
  NORMAL_PARAGRAPH_PROPS,
  NORMAL_THEME_ASCII_FONT,
  NORMAL_THEME_EAST_ASIA_FONT
} from "./TypoNormalDotmBaseline";
import {
  extractSectionBreakMetaFromElement,
  markRunPropsAsSectionPages,
  registerFloatingZoneMeta,
  registerSectionBreakMeta,
  type FloatingZoneWrapMeta
} from "./TypoSectionAndFootnoteLayout";
import { mapCollapsedText, mapPreservedText, truncateMappedOffsets, type TypoMappedText } from "./TypoSourceOffsets";
import { parseTextAlignmentAttr } from "./TypoTextAlignment";
import { cssPxToTwips, LINE_SPACING_SINGLE_240THS, ptToTwips } from "./TypoUnits";

/**
 * 把现有 contenteditable 文字页 (#wo-writer-active-page) 的块级 DOM 转为 排版引擎 分页输入。
 * 段落属性取 getComputedStyle 与几何位置。行距与段前段后只认块元素自身的内联样式 (用户或导入设置的值)，
 * 否则按 Normal 样式的单倍行距、段前段后 0 处理，忽略编辑器样式表中的默认 line-height / margin。
 * 表格、图片、公式等非文本块作为“不透明块”返回其 DOM 高度；分页符 (data-wo-page-break) 返回 pageBreak。
 */

const TEXT_BLOCK_TAGS = new Set(["P", "H1", "H2", "H3", "H4", "H5", "H6", "LI", "BLOCKQUOTE"]);
const PAGE_BREAK_SELECTOR = "[data-wo-page-break], [data-wo-section-break]";
/** 早期版本插入的分页符没有 data 属性，只能按其固定文字识别。 */
const LEGACY_PAGE_BREAK_TEXT = "分页符 (Page Break)";
const LIST_TAGS = new Set(["UL", "OL"]);
const SYSTEM_UI_FAMILIES = new Set(["-apple-system", "BlinkMacSystemFont", "system-ui"]);
const SKIP_SUBTREE_SELECTOR = "[data-wo-find-ignore], [data-wo-watermark], [data-wo-ui-chrome='1'], [data-wo-footnote-store]";
/** 段落中出现这些内容时，整段作为不透明块。 */
const INLINE_OBJECT_SELECTOR =
  "img, svg, canvas, video, audio, iframe, object, embed, math, [data-wo-shape], [data-wo-equation], [contenteditable='false']:not([data-wo-find-ignore]):not([data-wo-two-lines]):not([data-wo-combine-chars]):not([data-wo-combine]):not([data-wo-tcy])";
const PX_PER_PT = 96 / 72;

function pxToHalfPt(px: number): number {
  return Math.round((px / PX_PER_PT) * 2);
}

const TRANSPARENT_BG = new Set(["", "transparent", "rgba(0, 0, 0, 0)"]);

/**
 * 下划线、删除线与文字背景不是继承属性 (计算值只在设置它的元素上)：从文字所在元素向上找到块元素为止。
 * 块元素自身的背景 (如代码块底色) 不算文字突出显示。
 */
type InlineDecorations = Pick<
  TypoRunProps,
  | "underline"
  | "underlineStyle"
  | "underlineColor"
  | "strike"
  | "highlight"
  | "charShading"
  | "script"
  | "emphasisMark"
  | "charBorder"
  | "textShadow"
  | "textStroke"
  | "textGradient"
  | "letterSpacingTw"
  | "charScaleX"
  | "transformCss"
  | "reflectionCss"
  | "href"
  | "linkTitle"
  | "dynamicPageField"
  | "footnoteEntry"
  | "kerningMinHalfPt"
>;
const UNDERLINE_STYLES = new Set(["solid", "double", "thick", "dotted", "dashed", "dashDot", "dashDotDot", "wavy"]);
const ENCLOSE_SHAPES = new Set(["circle", "square", "triangle", "rhombus"]);

function resolveScriptMode(el: Element, cs: CSSStyleDeclaration): TypoRunProps["script"] {
  const tag = el.tagName;
  if (tag === "SUP" || cs.verticalAlign === "super") return "superscript";
  if (tag === "SUB" || cs.verticalAlign === "sub") return "subscript";
  return undefined;
}

function resolveUnderlineStyleKind(el: HTMLElement, cs: CSSStyleDeclaration): TypoRunProps["underlineStyle"] {
  const dsStyle = el.dataset.woUnderlineStyle ?? "";
  if (UNDERLINE_STYLES.has(dsStyle)) return dsStyle as TypoRunProps["underlineStyle"];
  const thickPx = Number.parseFloat(cs.textDecorationThickness);
  if (cs.textDecorationStyle === "solid" && Number.isFinite(thickPx) && thickPx >= 2) return "thick";
  if (UNDERLINE_STYLES.has(cs.textDecorationStyle)) return cs.textDecorationStyle as TypoRunProps["underlineStyle"];
  return undefined;
}

function readElementCharBorder(el: HTMLElement, cs: CSSStyleDeclaration): TypoRunProps["charBorder"] {
  const inlineBorder = el.style.border || el.style.borderTop;
  const hasInlineBorder = Boolean(inlineBorder && !inlineBorder.startsWith("none") && !inlineBorder.startsWith("0"));
  if (!hasInlineBorder && !el.dataset.woEncloseShape) return undefined;
  const rawShape = el.dataset.woEncloseShape ?? "";
  const shape = ENCLOSE_SHAPES.has(rawShape)
    ? (rawShape as NonNullable<TypoRunProps["charBorder"]>["encloseShape"])
    : undefined;
  return {
    cssBorder: inlineBorder || `${cs.borderTopWidth} ${cs.borderTopStyle} ${cs.borderTopColor}`,
    isEnclosedCircle: cs.borderRadius === "50%" || shape === "circle",
    ...(shape ? { encloseShape: shape } : {})
  };
}

function applyElementVisualEffects(deco: InlineDecorations, el: HTMLElement, cs: CSSStyleDeclaration): void {
  const emphasisCss = `${el.style.getPropertyValue("text-emphasis")} ${el.style.getPropertyValue("-webkit-text-emphasis")} ${el.style.getPropertyValue("text-emphasis-style")} ${el.style.getPropertyValue("-webkit-text-emphasis-style")}`.trim();
  if (!deco.emphasisMark && (el.dataset.woEmphasis === "1" || (emphasisCss && emphasisCss !== "none"))) {
    deco.emphasisMark = true;
  }
  if (!deco.charBorder) deco.charBorder = readElementCharBorder(el, cs);
  if (!deco.reflectionCss && el.dataset.woReflection) deco.reflectionCss = el.dataset.woReflection;
  if (!deco.textShadow && cs.textShadow && cs.textShadow !== "none" && !el.dataset.woReflection) {
    deco.textShadow = cs.textShadow;
  }
  const strokeVal = el.style.getPropertyValue("-webkit-text-stroke");
  if (!deco.textStroke && strokeVal) deco.textStroke = strokeVal;
  if (!deco.textGradient && (el.dataset.woTextGradient || cs.backgroundImage.includes("gradient"))) {
    deco.textGradient = el.dataset.woTextGradient || cs.backgroundImage;
  }
  if (!deco.transformCss && cs.transform && cs.transform !== "none") deco.transformCss = cs.transform;
  if (deco.charScaleX === undefined) {
    const rawScale = el.dataset.woCharScale;
    const tfMatch = (el.style.transform || "").match(/scaleX\(\s*([\d.]+)\s*\)/i);
    const scaleNum = rawScale ? Number.parseFloat(rawScale) / 100 : (tfMatch ? Number.parseFloat(tfMatch[1]) : Number.NaN);
    if (Number.isFinite(scaleNum) && scaleNum > 0 && scaleNum !== 1) deco.charScaleX = scaleNum;
  }
  const rawSpacing = el.style.letterSpacing.trim();
  const spacingNum = Number.parseFloat(rawSpacing);
  if (deco.letterSpacingTw === undefined && Number.isFinite(spacingNum) && spacingNum !== 0) {
    deco.letterSpacingTw = rawSpacing.endsWith("pt") ? Math.round(spacingNum * 20) : cssPxToTwips(spacingNum);
  }
  if (deco.kerningMinHalfPt === undefined) {
    const rawHalfPt = el.dataset.woKernHalfPt;
    const rawMinPt = el.dataset.woKernMinPt;
    if (rawHalfPt) deco.kerningMinHalfPt = Number.parseInt(rawHalfPt, 10);
    else if (rawMinPt) deco.kerningMinHalfPt = Math.round(Number.parseFloat(rawMinPt) * 2);
    else if (cs.fontKerning === "normal") deco.kerningMinHalfPt = 32;
  }
}

function applyLinkAndFieldProps(deco: InlineDecorations, htmlCur: HTMLElement): boolean {
  let hitSectionPages = false;
  if (!deco.href && htmlCur.tagName === "A") {
    const rawHref = htmlCur.getAttribute("href") ?? "";
    if (rawHref) {
      deco.href = rawHref;
      deco.linkTitle = htmlCur.getAttribute("title") || rawHref;
    }
  }
  const fieldCode = (htmlCur.dataset.woFieldCode ?? "").trim();
  if (!deco.dynamicPageField && fieldCode) {
    if (/^PAGE\b/i.test(fieldCode)) deco.dynamicPageField = "PAGE";
    else if (/^NUMPAGES\b/i.test(fieldCode)) deco.dynamicPageField = "NUMPAGES";
    else if (/^SECTIONPAGES\b/i.test(fieldCode)) {
      deco.dynamicPageField = "NUMPAGES";
      hitSectionPages = true;
    }
  }
  const fnRef = htmlCur.dataset.woFootnoteRef;
  if (!deco.footnoteEntry && fnRef) {
    deco.footnoteEntry = {
      id: fnRef,
      marker: htmlCur.dataset.woFootnoteMarker || htmlCur.textContent || `[${fnRef}]`,
      text: htmlCur.dataset.woFootnoteText || ""
    };
  }
  return hitSectionPages;
}

function isMarkupHiddenForBlock(block: Element): boolean {
  const rootPage = block.closest("#wo-writer-active-page") as HTMLElement | null;
  if (!rootPage) return false;
  const mode = rootPage.dataset.woReviewDisplayMode;
  return rootPage.classList.contains("wo-hide-review-markup") || mode === "final" || mode === "original";
}

function readInlineDecorations(el: Element, block: Element): { deco: InlineDecorations; isSectionPagesField: boolean } {
  const deco: InlineDecorations = { underline: false, strike: false, highlight: "" };
  const isHideMarkup = isMarkupHiddenForBlock(block);
  let isSectionPagesField = false;
  for (let cur: Element | null = el; cur && cur !== block; cur = cur.parentElement) {
    const cs = window.getComputedStyle(cur);
    const htmlCur = cur as HTMLElement;
    if (applyLinkAndFieldProps(deco, htmlCur)) isSectionPagesField = true;
    const isRevisionTag = cur.matches("ins.wo-rev-ins, del.wo-rev-del");
    if (isHideMarkup && isRevisionTag) continue;
    if (!deco.underline && cs.textDecorationLine.includes("underline")) {
      deco.underline = true;
      deco.underlineStyle = resolveUnderlineStyleKind(htmlCur, cs);
      const explicitDecoColor = htmlCur.style.textDecorationColor;
      if (explicitDecoColor || (cs.textDecorationColor && cs.textDecorationColor !== cs.color)) {
        deco.underlineColor = cs.textDecorationColor;
      }
    }
    deco.strike ||= cs.textDecorationLine.includes("line-through");
    if (!deco.highlight && !deco.charShading && !TRANSPARENT_BG.has(cs.backgroundColor)) {
      if (htmlCur.dataset.woCharShading === "1") deco.charShading = cs.backgroundColor;
      else if (!htmlCur.style.background.includes("gradient")) deco.highlight = cs.backgroundColor;
    }
    if (!deco.script) deco.script = resolveScriptMode(cur, cs);
    applyElementVisualEffects(deco, htmlCur, cs);
  }
  return { deco, isSectionPagesField };
}

function parseCssFontLengthHalfPt(rawSize: string): number | undefined {
  const trimmed = rawSize.trim().toLowerCase();
  if (!trimmed) return undefined;
  const numVal = Number.parseFloat(trimmed);
  if (!Number.isFinite(numVal) || numVal <= 0) return undefined;
  if (trimmed.endsWith("pt")) return Math.max(4, Math.round(numVal * 2));
  if (trimmed.endsWith("px")) return Math.max(4, pxToHalfPt(numVal));
  return undefined;
}

function findPairedRtForRubyChild(rubyEl: HTMLElement, targetNode: Node): HTMLElement | null {
  let directChild: Node | null = targetNode;
  while (directChild && directChild.parentNode !== rubyEl) {
    directChild = directChild.parentNode;
  }
  if (!directChild) return rubyEl.querySelector("rt");
  for (let cursor = directChild.nextSibling; cursor; cursor = cursor.nextSibling) {
    if (cursor.nodeType === Node.TEXT_NODE) {
      if ((cursor.nodeValue ?? "").trim().length === 0) continue;
      break;
    }
    if (cursor instanceof HTMLElement) {
      const tag = cursor.tagName.toLowerCase();
      if (tag === "rp") continue;
      if (tag === "rt") return cursor;
    }
  }
  return null;
}

function extractRubyPropsFromNode(targetNode: Node, el: Element, block?: Element): TypoRubyProps | undefined {
  const rubyEl = el.closest("ruby") as HTMLElement | null;
  if (!rubyEl || (block && !block.contains(rubyEl))) return undefined;
  const rtEl = findPairedRtForRubyChild(rubyEl, targetNode);
  const rtText = rtEl?.textContent?.trim() || "";
  if (!rtText) return undefined;
  const rawAlign = rubyEl.dataset.woRubyAlign || rtEl?.style.textAlign || "distributeSpace";
  const align: TypoRubyProps["align"] =
    rawAlign === "justify" ? "distributeSpace" : (rawAlign as TypoRubyProps["align"]);
  const inlineRtHalfPt = rtEl ? parseCssFontLengthHalfPt(rtEl.style.fontSize) : undefined;
  const attrHps = rubyEl.dataset.woRubyHps ? Number.parseInt(rubyEl.dataset.woRubyHps, 10) : undefined;
  const hps = inlineRtHalfPt ?? attrHps;
  const hpsRaise = rubyEl.dataset.woRubyRaise ? Number.parseInt(rubyEl.dataset.woRubyRaise, 10) : undefined;
  return { rubyText: rtText, align, hps, hpsRaise };
}

function resolveCombineBracketKind(rawVal: string | undefined): "none" | "round" | "curly" | "square" | "angle" {
  if (rawVal === "paren" || rawVal === "round") return "round";
  if (rawVal === "square" || rawVal === "angle" || rawVal === "curly") return rawVal;
  return "none";
}

function readRunProps(el: Element, block?: Element, sourceTextNode?: Node): TypoRunProps {
  const base = readBaseRunProps(el);
  if (!block) return base;
  const { deco, isSectionPagesField } = readInlineDecorations(el, block);
  const blockBase = readBaseRunProps(block);
  const isHideMarkup = isMarkupHiddenForBlock(block);
  const effectiveColor = isHideMarkup && el.closest("ins.wo-rev-ins, del.wo-rev-del") ? blockBase.color : base.color;
  const isUnscaledCssScript = Boolean(deco.script && base.fontSizeHalfPt === blockBase.fontSizeHalfPt);
  const ruby = extractRubyPropsFromNode(sourceTextNode ?? el, el, block);
  const tcyHost = el.closest("[data-wo-tcy='1'], .wo-tate-chu-yoko") as HTMLElement | null;
  const isTcy = Boolean(tcyHost && block.contains(tcyHost));
  const dropCharHost = el.closest("[data-wo-drop-char='1']") as HTMLElement | null;
  const isDropCapChar = Boolean(dropCharHost && block.contains(dropCharHost));
  const resolvedProps: TypoRunProps = {
    ...base,
    ...deco,
    color: effectiveColor,
    fontSizeHalfPt: isUnscaledCssScript ? Math.max(2, Math.round(base.fontSizeHalfPt * 0.65)) : base.fontSizeHalfPt,
    ...(ruby ? { ruby } : {}),
    ...(isTcy ? { tateChuYoko: true } : {}),
    ...(isDropCapChar ? { isDropCapChar: true } : {})
  };
  if (isSectionPagesField) markRunPropsAsSectionPages(resolvedProps);
  return resolvedProps;
}

function readBaseRunProps(el: Element): TypoRunProps {
  const cs = window.getComputedStyle(el);
  const firstFamily = cs.fontFamily.split(",")[0]?.trim().replace(/^["']|["']$/g, "") ?? "";
  const isThemeDefault = SYSTEM_UI_FAMILIES.has(firstFamily) || firstFamily === "";
  const weight = Number.parseInt(cs.fontWeight, 10);
  return {
    eastAsiaFont: isThemeDefault ? NORMAL_THEME_EAST_ASIA_FONT : cs.fontFamily,
    asciiFont: isThemeDefault ? NORMAL_THEME_ASCII_FONT : cs.fontFamily,
    fontSizeHalfPt: pxToHalfPt(Number.parseFloat(cs.fontSize) || 14),
    bold: cs.fontWeight === "bold" || (!Number.isNaN(weight) && weight >= 600),
    italic: cs.fontStyle === "italic",
    color: cs.color
  };
}

function readJustification(cs: CSSStyleDeclaration): TypoParagraphProps["jc"] {
  if (cs.textAlign === "justify") return cs.textAlignLast === "justify" ? "distribute" : "both";
  if (cs.textAlign === "center") return "center";
  if (cs.textAlign === "right" || cs.textAlign === "end") return "right";
  return "left";
}

function readLineSpacing(block: HTMLElement): Pick<TypoParagraphProps, "lineRule" | "lineValue"> {
  const inline = block.style.lineHeight.trim();
  const explicitRule = block.dataset.woLineRule === "atLeast" ? "atLeast" : "exact";
  if (inline.endsWith("px")) return { lineRule: explicitRule, lineValue: cssPxToTwips(Number.parseFloat(inline)) };
  if (inline.endsWith("pt")) return { lineRule: explicitRule, lineValue: ptToTwips(Number.parseFloat(inline)) };
  const ratio = Number.parseFloat(inline);
  if (Number.isFinite(ratio) && ratio > 0) return { lineRule: "auto", lineValue: Math.round(ratio * LINE_SPACING_SINGLE_240THS) };
  return { lineRule: "auto", lineValue: LINE_SPACING_SINGLE_240THS };
}

/** 仅内联设置的外边距计入段前/段后；取计算值以统一 px/pt/em 单位。 */
function readInlineSpacingTw(block: HTMLElement, cs: CSSStyleDeclaration): { beforeTw: number; afterTw: number } {
  const beforePx = block.style.marginTop ? Number.parseFloat(cs.marginTop) || 0 : 0;
  const afterPx = block.style.marginBottom ? Number.parseFloat(cs.marginBottom) || 0 : 0;
  return { beforeTw: cssPxToTwips(Math.max(0, beforePx)), afterTw: cssPxToTwips(Math.max(0, afterPx)) };
}

function readCustomTabStops(block: HTMLElement): readonly TypoTabStop[] | undefined {
  const raw = block.dataset.woTabStops;
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return undefined;
    const valid = parsed
      .filter((item): item is TypoTabStop => typeof item === "object" && item !== null && typeof (item as TypoTabStop).posTw === "number")
      .sort((first, second) => first.posTw - second.posTw);
    return valid.length > 0 ? valid : undefined;
  } catch (err) {
    console.warn("忽略无效制表位属性:", err);
    return undefined;
  }
}

function readParagraphBorders(block: HTMLElement): TypoParagraphBorders | undefined {
  const rawTop = block.style.borderTop;
  const rawBottom = block.style.borderBottom;
  const rawLeft = block.style.borderLeft;
  const rawRight = block.style.borderRight;
  const between = block.dataset.woBorderBetween;
  const borders: TypoParagraphBorders = {};
  if (rawTop && rawTop !== "none") borders.top = rawTop;
  if (rawBottom && rawBottom !== "none") borders.bottom = rawBottom;
  if (rawLeft && rawLeft !== "none") borders.left = rawLeft;
  if (rawRight && rawRight !== "none") borders.right = rawRight;
  if (between) borders.between = between;
  return Object.keys(borders).length > 0 ? borders : undefined;
}

function readParagraphKeepAndBreakFlags(block: HTMLElement, cs: CSSStyleDeclaration): {
  widowControl: boolean;
  keepLines: boolean;
  keepNext: boolean;
  pageBreakBefore: boolean;
} {
  const inlineOrphans = Number.parseInt(block.style.orphans || "0", 10);
  const inlineWidows = Number.parseInt(block.style.widows || "0", 10);
  const hasInlineWidow = inlineOrphans >= 2 || inlineWidows >= 2;
  const widowControl =
    block.dataset.woWidowControl === "1"
      ? true
      : block.dataset.woWidowControl === "0"
        ? false
        : hasInlineWidow || NORMAL_PARAGRAPH_PROPS.widowControl;
  const isHeadingTag = /^H[1-6]$/.test(block.tagName);
  const keepLines = block.dataset.woKeepLines === "0"
    ? false : (block.dataset.woKeepLines === "1" || isHeadingTag || cs.breakInside === "avoid" || cs.pageBreakInside === "avoid");
  const keepNext = block.dataset.woKeepNext === "0"
    ? false : (block.dataset.woKeepNext === "1" || isHeadingTag || cs.breakAfter === "avoid" || cs.pageBreakAfter === "avoid");
  const pageBreakBefore =
    block.dataset.woPageBreakBefore === "1" || block.style.pageBreakBefore === "always" ||
    block.style.breakBefore === "page" || cs.pageBreakBefore === "always" || cs.breakBefore === "page";
  return { widowControl, keepLines, keepNext, pageBreakBefore };
}

function readParagraphProps(block: HTMLElement, contentBox: DOMRect): TypoParagraphProps {
  const cs = window.getComputedStyle(block);
  const rect = block.getBoundingClientRect();
  const padLeft = Number.parseFloat(cs.paddingLeft) + Number.parseFloat(cs.borderLeftWidth);
  const padRight = Number.parseFloat(cs.paddingRight) + Number.parseFloat(cs.borderRightWidth);
  const spacing = readInlineSpacingTw(block, cs);
  const tabStops = readCustomTabStops(block);
  const borders = readParagraphBorders(block);
  const inlineBg = block.style.backgroundColor.trim();
  const shadingColor = inlineBg && !TRANSPARENT_BG.has(inlineBg) ? inlineBg : undefined;
  const textAlignAttr = parseTextAlignmentAttr(block.dataset.woTextAlignment ?? block.dataset.woBaselineAlign);
  return {
    ...NORMAL_PARAGRAPH_PROPS,
    jc: readJustification(cs),
    indLeftTw: cssPxToTwips(Math.max(0, rect.left - contentBox.left + padLeft)),
    indRightTw: cssPxToTwips(Math.max(0, contentBox.right - rect.right + padRight)),
    indFirstLineTw: cssPxToTwips(Number.parseFloat(cs.textIndent) || 0),
    spacingBeforeTw: spacing.beforeTw,
    spacingAfterTw: spacing.afterTw,
    snapToGrid: block.dataset.woSnapToGrid === "0" ? false : NORMAL_PARAGRAPH_PROPS.snapToGrid,
    ...readParagraphKeepAndBreakFlags(block, cs),
    kinsoku: block.dataset.woKinsoku === "0" ? false : NORMAL_PARAGRAPH_PROPS.kinsoku,
    overflowPunct: block.dataset.woOverflowPunct === "0" ? false : NORMAL_PARAGRAPH_PROPS.overflowPunct,
    topLinePunct: block.dataset.woTopLinePunct === "1",
    autoSpaceDE: block.dataset.woAutoSpaceDe === "0" ? false : NORMAL_PARAGRAPH_PROPS.autoSpaceDE,
    autoSpaceDN: block.dataset.woAutoSpaceDn === "0" ? false : NORMAL_PARAGRAPH_PROPS.autoSpaceDN,
    noPunctuationKerning: block.dataset.woNoPunctKerning === "1",
    wordWrapLatin: block.dataset.woWordWrapLatin === "1",
    direction: cs.direction === "rtl" ? "rtl" : "ltr",
    ...readLineSpacing(block),
    ...(tabStops ? { tabStops } : {}),
    ...(borders ? { borders } : {}),
    ...(shadingColor ? { shadingColor } : {}),
    ...(textAlignAttr ? { textAlignment: textAlignAttr } : {})
  };
}

/** display:none 的文字 (如隐藏修订标记时的删除内容) 不参与排版。不检查透明度：页面视图中的编辑器本身就是透明的。 */
function isDisplayed(el: Element): boolean {
  return typeof el.checkVisibility === "function" ? el.checkVisibility() : true;
}

function pushRunText(runs: TypoRun[], mapped: TypoMappedText, node: Node, props: TypoRunProps): void {
  if (mapped.text.length > 0) runs.push({ text: mapped.text, props, source: { node, offsets: mapped.offsets } });
}

function shouldSkipTextParentByReviewMode(parentEl: HTMLElement, block: HTMLElement): boolean {
  const rootPage = block.closest("#wo-writer-active-page") as HTMLElement | null;
  if (!rootPage) return !isDisplayed(parentEl);
  const mode = rootPage.dataset.woReviewDisplayMode ?? "all_markup";
  const shouldHideComments = rootPage.classList.contains("wo-hide-comments") || rootPage.classList.contains("wo-hide-review-markup");
  if (shouldHideComments && parentEl.closest("[data-wo-comment='1']")) return true;
  if (mode === "original") {
    if (parentEl.closest("ins.wo-rev-ins")) return true;
    if (parentEl.closest("del.wo-rev-del")) return false;
  }
  if (mode === "no_markup" || mode === "simple_markup" || mode === "final" || rootPage.classList.contains("wo-hide-review-markup")) {
    if (parentEl.closest("del.wo-rev-del")) return true;
  }
  const filteredDel = parentEl.closest("del.wo-rev-del[data-wo-rev-filtered='1']");
  if (filteredDel) return true;
  return !isDisplayed(parentEl);
}

function extractCombineElementRun(combineEl: HTMLElement, block: HTMLElement): TypoRun | null {
  const stackChild = Array.from(combineEl.children).find((subEl) =>
    subEl instanceof HTMLElement && subEl.style.display.includes("inline-flex")
  ) as HTMLElement | undefined;
  const textHost = stackChild ?? combineEl;
  const rawText = (textHost.textContent ?? "").trim();
  if (!rawText) return null;
  const bracketAttr = combineEl.dataset.woCombineBrackets ?? combineEl.dataset.woBracket;
  const brackets = resolveCombineBracketKind(bracketAttr);
  const baseProps = readRunProps(combineEl, block);
  const firstTextWalker = document.createTreeWalker(textHost, NodeFilter.SHOW_TEXT);
  const firstTxt = firstTextWalker.nextNode();
  const offsets = Array.from({ length: rawText.length + 1 }, (_unused, idx) =>
    firstTxt ? Math.min(idx, (firstTxt.nodeValue ?? "").length) : 0
  );
  return {
    text: rawText,
    props: {
      ...baseProps,
      combineCharacters: { enabled: true, brackets }
    },
    ...(firstTxt ? { source: { node: firstTxt, offsets } } : {})
  };
}

function isCombineRunElement(node: Node, block: HTMLElement): node is HTMLElement {
  return (
    node instanceof HTMLElement &&
    (node.dataset.woTwoLines === "1" || node.dataset.woCombineChars === "1" || node.dataset.woCombine === "1") &&
    !node.closest(SKIP_SUBTREE_SELECTOR) &&
    !shouldSkipTextParentByReviewMode(node, block)
  );
}

function collectBlockRuns(block: HTMLElement, skipElements: readonly HTMLElement[] = []): TypoRun[] {
  const runs: TypoRun[] = [];
  const consumedCombineEls: HTMLElement[] = [];
  const isPre = window.getComputedStyle(block).whiteSpace.startsWith("pre");
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  let lastEndsWithSpace = true;
  const isInsideSkipped = (target: Node): boolean =>
    skipElements.some((skipped) => skipped.contains(target)) ||
    consumedCombineEls.some((comb) => comb.contains(target));
  for (let node: Node | null = walker.nextNode(); node; node = walker.nextNode()) {
    if (isInsideSkipped(node)) continue;
    if (isCombineRunElement(node, block)) {
      consumedCombineEls.push(node);
      const combRun = extractCombineElementRun(node, block);
      if (combRun) { runs.push(combRun); lastEndsWithSpace = false; }
      continue;
    }
    if (node instanceof HTMLBRElement && !node.closest(SKIP_SUBTREE_SELECTOR)) {
      pushRunText(runs, { text: "\n", offsets: [0, 1] }, node, readRunProps(node.parentElement ?? block, block));
      lastEndsWithSpace = true;
    } else if (
      node.nodeType === Node.TEXT_NODE &&
      node.parentElement &&
      !node.parentElement.closest(SKIP_SUBTREE_SELECTOR) &&
      !node.parentElement.closest("rt, rp") &&
      !shouldSkipTextParentByReviewMode(node.parentElement, block)
    ) {
      const mapped: TypoMappedText = isPre ? mapPreservedText(node.nodeValue ?? "") : mapCollapsedText(node.nodeValue ?? "", lastEndsWithSpace);
      pushRunText(runs, mapped, node, readRunProps(node.parentElement, block, node));
      if (mapped.text.length > 0) lastEndsWithSpace = mapped.text.endsWith(" ") || mapped.text.endsWith("\n");
    }
  }
  return trimTrailingSpace(runs);
}

function truncateRun(run: TypoRun, length: number): void {
  run.text = run.text.slice(0, length);
  if (run.source) run.source = { node: run.source.node, offsets: truncateMappedOffsets(run.source.offsets, length) };
}

/** HTML 中块末尾的 <br> 不产生新行 (contenteditable 用它撑起空段落)，此处与浏览器语义保持一致。 */
function trimTrailingSpace(runs: TypoRun[]): TypoRun[] {
  const tail = runs[runs.length - 1];
  if (tail && tail.text.endsWith("\n")) {
    truncateRun(tail, tail.text.length - 1);
    if (tail.text.length === 0) runs.pop();
  }
  while (runs.length > 0) {
    const last = runs[runs.length - 1];
    const trimmed = last.text.replace(/ +$/, "");
    if (trimmed.length > 0) {
      truncateRun(last, trimmed.length);
      break;
    }
    runs.pop();
  }
  return runs;
}

function getPageContentBox(pageEl: HTMLElement): DOMRect {
  const cs = window.getComputedStyle(pageEl);
  const pageRect = pageEl.getBoundingClientRect();
  const left = pageRect.left + Number.parseFloat(cs.paddingLeft) + Number.parseFloat(cs.borderLeftWidth);
  const right = pageRect.right - Number.parseFloat(cs.paddingRight) - Number.parseFloat(cs.borderRightWidth);
  const top = pageRect.top + Number.parseFloat(cs.paddingTop) + Number.parseFloat(cs.borderTopWidth);
  return new DOMRect(left, top, right - left, pageRect.height);
}

function readListMarkerProps(li: HTMLElement): TypoRunProps {
  const baseProps = readRunProps(li);
  const explicitHalfPt = Number.parseInt(li.dataset.woMarkerHalfPt ?? "", 10);
  if (Number.isFinite(explicitHalfPt) && explicitHalfPt > 0) {
    return { ...baseProps, fontSizeHalfPt: explicitHalfPt };
  }
  if (li.style.fontSize) return baseProps;
  const walker = document.createTreeWalker(li, NodeFilter.SHOW_TEXT);
  let uniformHalfPt: number | null = null;
  let uniformBold = true;
  let hasVisibleText = false;
  for (let txtNode = walker.nextNode(); txtNode; txtNode = walker.nextNode()) {
    const parentEl = txtNode.parentElement;
    if (!parentEl || parentEl.closest("ul, ol") !== li.parentElement) continue;
    if (!(txtNode.nodeValue ?? "").trim()) continue;
    hasVisibleText = true;
    const childProps = readBaseRunProps(parentEl);
    if (uniformHalfPt === null) uniformHalfPt = childProps.fontSizeHalfPt;
    else if (uniformHalfPt !== childProps.fontSizeHalfPt) return baseProps;
    uniformBold = uniformBold && childProps.bold;
  }
  if (!hasVisibleText || uniformHalfPt === null) return baseProps;
  return { ...baseProps, fontSizeHalfPt: uniformHalfPt, bold: baseProps.bold || uniformBold };
}

function parseMarkerAlignAttr(rawVal: string | undefined): TypoListMarker["numberAlign"] {
  if (rawVal === "center" || rawVal === "right" || rawVal === "left") return rawVal;
  return undefined;
}

function parseMarkerFollowAttr(rawVal: string | undefined): TypoListMarker["followWith"] {
  if (rawVal === "tab" || rawVal === "space" || rawVal === "none") return rawVal;
  return undefined;
}

const UL_LEVEL_CYCLE = ["disc", "circle", "square"] as const;
const OL_WESTERN_LEVEL_CYCLE = ["decimal", "lower-alpha", "lower-roman"] as const;
const OL_CHINESE_LEVEL_CYCLE = ["wo-num-chinese", "wo-num-chinese-fullparen", "decimal", "wo-num-paren"] as const;

function resolveEffectiveOlStartValue(list: HTMLElement, items: readonly HTMLElement[]): number {
  if (list.tagName !== "OL") return 1;
  const wantsContinue = list.dataset.woListContinue === "1" || items[0]?.dataset.woListContinue === "1";
  if (wantsContinue && list.parentElement) {
    let prevCursor = list.previousElementSibling;
    while (prevCursor) {
      if (prevCursor instanceof HTMLElement && prevCursor.tagName === "OL") {
        const prevItems = Array.from(prevCursor.children).filter(
          (ch): ch is HTMLElement => ch instanceof HTMLElement && ch.tagName === "LI"
        );
        const prevStart = resolveEffectiveOlStartValue(prevCursor, prevItems);
        let prevSeq = prevStart - 1;
        for (const prevLi of prevItems) {
          const lvl = Math.min(8, Math.max(0, Number.parseInt(prevLi.dataset.woListLevel ?? "0", 10) || 0));
          if (lvl > 0) continue;
          const explicitVal = prevLi.dataset.woListRestart === "1"
            ? Number.parseInt(prevLi.dataset.woListStartAt ?? prevLi.getAttribute("value") ?? "1", 10)
            : Number.parseInt(prevLi.getAttribute("value") ?? "", 10);
          prevSeq = Number.isFinite(explicitVal) && explicitVal >= 1 ? explicitVal : prevSeq + 1;
        }
        return Math.max(1, prevSeq + 1);
      }
      prevCursor = prevCursor.previousElementSibling;
    }
  }
  const rawStart = list.dataset.woListStartAt ?? list.getAttribute("start") ?? "1";
  const parsed = Number.parseInt(rawStart, 10);
  return Number.isFinite(parsed) && parsed >= 1 ? parsed : 1;
}

function resolveItemRestartOverride(itemEl: HTMLElement, isFirstItem: boolean): number | null {
  if (itemEl.dataset.woListRestart === "1") {
    const rawRestart = itemEl.dataset.woListStartAt ?? itemEl.getAttribute("value") ?? "1";
    const parsed = Number.parseInt(rawRestart, 10);
    return Number.isFinite(parsed) && parsed >= 1 ? parsed : 1;
  }
  const valAttr = itemEl.getAttribute("value");
  if (valAttr !== null && (!isFirstItem || itemEl.dataset.woListContinue !== "1")) {
    const parsedVal = Number.parseInt(valAttr, 10);
    if (Number.isFinite(parsedVal) && parsedVal >= 1) return parsedVal;
  }
  return null;
}

function computeLeveledConventionalMarkerText(list: HTMLElement, items: HTMLElement[], li: HTMLElement, baseStyleType: string, startVal: number): string {
  const curLevel = Math.min(8, Math.max(0, Number.parseInt(li.dataset.woListLevel ?? "0", 10) || 0));
  if (list.tagName === "UL") {
    const styleForLvl = curLevel > 0 ? UL_LEVEL_CYCLE[curLevel % UL_LEVEL_CYCLE.length]! : baseStyleType;
    return formatListMarkerText(styleForLvl, 1);
  }
  const counters = Array.from({ length: 9 }, (_unused, lvlIdx) => (lvlIdx === 0 ? startVal - 1 : 0));
  for (let i = 0; i < items.length; i += 1) {
    const itemEl = items[i]!;
    const lvl = Math.min(8, Math.max(0, Number.parseInt(itemEl.dataset.woListLevel ?? "0", 10) || 0));
    const restartNum = resolveItemRestartOverride(itemEl, i === 0);
    counters[lvl] = restartNum !== null ? restartNum : counters[lvl]! + 1;
    for (let lower = lvl + 1; lower < 9; lower += 1) counters[lower] = 0;
    if (itemEl === li) {
      if (lvl === 0) return formatListMarkerText(baseStyleType, counters[0]!);
      const isChineseBase = baseStyleType.includes("chinese") || baseStyleType === "cjk-ideographic";
      const subStyle = isChineseBase
        ? OL_CHINESE_LEVEL_CYCLE[Math.min(lvl, OL_CHINESE_LEVEL_CYCLE.length - 1)]!
        : OL_WESTERN_LEVEL_CYCLE[lvl % OL_WESTERN_LEVEL_CYCLE.length]!;
      return formatListMarkerText(subStyle, counters[lvl]!);
    }
  }
  return formatListMarkerText(baseStyleType, startVal + items.indexOf(li));
}

function readListMarker(li: HTMLElement): TypoListMarker | undefined {
  const list = li.parentElement;
  if (!list || !LIST_TAGS.has(list.tagName)) return undefined;
  const items = Array.from(list.children).filter((el): el is HTMLElement => el instanceof HTMLElement && el.tagName === "LI");
  const start = resolveEffectiveOlStartValue(list, items);
  const liStyle = window.getComputedStyle(li);
  const rawListStyleType = liStyle.listStyleType || list.style.listStyleType || (list.tagName === "OL" ? "decimal" : "disc");
  const explicitMarker = li.dataset.woListMarker ?? li.dataset.woOutlineMarker;
  const text = explicitMarker !== undefined
    ? explicitMarker.trim()
    : computeLeveledConventionalMarkerText(list, items, li, rawListStyleType, start);
  if (!text) return undefined;
  const rawPos = li.getAttribute("data-wo-number-position-tw") ?? list.getAttribute("data-wo-number-position-tw") ?? "";
  const positionAttr = Number.parseInt(rawPos, 10);
  const rawTabPos = li.getAttribute("data-wo-number-tab-pos-tw") ?? list.getAttribute("data-wo-number-tab-pos-tw") ?? "";
  const tabPosAttr = Number.parseInt(rawTabPos, 10);
  const numberAlign = parseMarkerAlignAttr(li.dataset.woNumberAlign ?? list.getAttribute("data-wo-number-align") ?? undefined);
  const followWith = parseMarkerFollowAttr(li.dataset.woFollowWith ?? list.getAttribute("data-wo-follow-with") ?? undefined);
  return {
    text,
    props: readListMarkerProps(li),
    isInside: liStyle.listStylePosition === "inside",
    numberPositionTw: Number.isFinite(positionAttr) ? positionAttr : undefined,
    ...(Number.isFinite(tabPosAttr) ? { tabPosTw: tabPosAttr } : {}),
    ...(numberAlign ? { numberAlign } : {}),
    ...(followWith ? { followWith } : {})
  };
}

function readBlockMarker(block: HTMLElement): TypoListMarker | undefined {
  if (block.tagName === "LI") return readListMarker(block);
  const headingMarker = block.dataset.woHeadingMarker;
  if (!headingMarker) return undefined;
  const rawPos = block.getAttribute("data-wo-number-position-tw") ?? "";
  const positionAttr = Number.parseInt(rawPos, 10);
  const hasPosition = Number.isFinite(positionAttr);
  const rawTabPos = block.getAttribute("data-wo-number-tab-pos-tw") ?? "";
  const tabPosAttr = Number.parseInt(rawTabPos, 10);
  const numberAlign = parseMarkerAlignAttr(block.dataset.woNumberAlign);
  const followWith = parseMarkerFollowAttr(block.dataset.woFollowWith);
  return {
    text: headingMarker.trim(),
    props: readListMarkerProps(block),
    isInside: !hasPosition,
    ...(hasPosition ? { numberPositionTw: positionAttr } : {}),
    ...(Number.isFinite(tabPosAttr) ? { tabPosTw: tabPosAttr } : {}),
    ...(numberAlign ? { numberAlign } : {}),
    ...(followWith ? { followWith } : {})
  };
}

export function collectDirectTableRows(tableEl: HTMLTableElement): HTMLTableRowElement[] {
  const rows: HTMLTableRowElement[] = [];
  for (const child of Array.from(tableEl.children)) {
    const tag = child.tagName;
    if (tag === "TR") {
      rows.push(child as HTMLTableRowElement);
    } else if (tag === "THEAD" || tag === "TBODY" || tag === "TFOOT") {
      for (const inner of Array.from(child.children)) {
        if (inner.tagName === "TR") rows.push(inner as HTMLTableRowElement);
      }
    }
  }
  return rows;
}

function measureTableRowsMetrics(tableEl: HTMLTableElement): TypoTableRowMetrics | undefined {
  const rows = collectDirectTableRows(tableEl);
  if (rows.length === 0) return undefined;
  const rowHeightsTw = rows.map((rowEl) => Math.max(120, cssPxToTwips(rowEl.getBoundingClientRect().height)));
  const cantSplitRows = rows.map((rowEl) => {
    const cs = window.getComputedStyle(rowEl);
    return rowEl.dataset.woCantSplit === "1" || cs.breakInside === "avoid" || cs.pageBreakInside === "avoid";
  });
  let headerRowCount = 0;
  for (const rowEl of rows) {
    const inThead = rowEl.parentElement?.tagName === "THEAD";
    const isRowRepeat = rowEl.dataset.woRepeatHeader === "1" || rowEl.dataset.repeatHeader === "1";
    const isTableRepeat = tableEl.dataset.woRepeatHeader === "1" || tableEl.dataset.repeatHeader === "1";
    const isExplicit = isRowRepeat || (headerRowCount === 0 && isTableRepeat);
    if (inThead || isExplicit) headerRowCount += 1;
    else break;
  }
  if (headerRowCount >= rows.length) headerRowCount = 0;
  return { rowHeightsTw, headerRowCount, cantSplitRows };
}

function toOpaqueBlock(block: HTMLElement): TypoFlowBlock {
  const cs = window.getComputedStyle(block);
  const spacing = readInlineSpacingTw(block, cs);
  const isTable = block instanceof HTMLTableElement;
  const tableRows = isTable ? measureTableRowsMetrics(block) : undefined;
  const cantSplit = block.dataset.woCantSplit === "1" || cs.breakInside === "avoid" || cs.pageBreakInside === "avoid";
  return {
    kind: "opaque",
    heightTw: cssPxToTwips(block.getBoundingClientRect().height),
    spacingBeforeTw: spacing.beforeTw,
    spacingAfterTw: spacing.afterTw,
    source: block,
    cantSplit,
    ...(tableRows ? { tableRows } : {})
  };
}

const FLOAT_GAP_TW = 180;

function parseAnchorHorizontalPlacement(
  el: HTMLElement,
  widthTw: number,
  bodyWidthTw: number
): { side?: "left" | "right" | "both"; offsetXTw?: number } {
  const rawMeta = el.dataset.woAnchorMeta;
  if (!rawMeta) return {};
  try {
    const parsed = JSON.parse(rawMeta) as Record<string, string | undefined>;
    const alignH = (parsed.alignH ?? "").toLowerCase();
    if (alignH === "right" || alignH === "outside") return { side: "right" };
    if (alignH === "left" || alignH === "inside") return { side: "left" };
    if (alignH === "center") {
      return { side: "both", offsetXTw: Math.max(0, Math.round((bodyWidthTw - widthTw) / 2)) };
    }
    const offEmu = Number.parseInt(parsed.offH ?? "", 10);
    if (Number.isFinite(offEmu)) {
      const offsetXTw = Math.max(0, Math.round(offEmu / 635));
      if (offsetXTw <= 360) return { side: "left", offsetXTw };
      if (offsetXTw + widthTw >= bodyWidthTw - 360) return { side: "right" };
      return { side: "both", offsetXTw };
    }
  } catch (err: unknown) {
    if (err instanceof Error && err.message.length < 0) return {};
  }
  return {};
}

function resolveElementFloatingPlacement(
  el: HTMLElement,
  contentBox: DOMRect,
  widthTw: number
): { side: "left" | "right" | "both"; meta: FloatingZoneWrapMeta } | null {
  const wrapAttr = (el.dataset.woWrapMode ?? el.dataset.woWrap ?? "").toLowerCase();
  const cs = window.getComputedStyle(el);
  if (wrapAttr === "inline") return null;
  if (wrapAttr === "behindtext" || wrapAttr === "behind") return { side: "both", meta: { wrapMode: "behind" } };
  if (wrapAttr === "infrontoftext" || wrapAttr === "infront") return { side: "both", meta: { wrapMode: "inFront" } };
  if (wrapAttr === "topbottom") return { side: "both", meta: { wrapMode: "topBottom" } };
  const isSideWrap = wrapAttr === "square" || wrapAttr === "tight" || wrapAttr === "through" || cs.float === "left" || cs.float === "right";
  if (!isSideWrap) return null;
  const wrapMode: FloatingZoneWrapMeta["wrapMode"] = wrapAttr === "tight" ? "tight" : wrapAttr === "through" ? "through" : "square";
  const bodyWidthTw = Math.max(1440, cssPxToTwips(contentBox.width || 550));
  const anchorPlace = parseAnchorHorizontalPlacement(el, widthTw, bodyWidthTw);
  let side: "left" | "right" | "both" = anchorPlace.side ?? (cs.float === "right" ? "right" : cs.float === "left" ? "left" : "left");
  let offsetXTw = anchorPlace.offsetXTw;
  if (!anchorPlace.side && cs.float !== "left" && cs.float !== "right" && contentBox.width > 0) {
    const objRect = el.getBoundingClientRect();
    if (objRect.width > 0) {
      const centerRatio = (objRect.left + objRect.width * 0.5 - contentBox.left) / contentBox.width;
      if (centerRatio > 0.58) side = "right";
      else if (centerRatio >= 0.42) {
        side = "both";
        offsetXTw = Math.max(0, cssPxToTwips(objRect.left - contentBox.left));
      }
    }
  }
  const wrapPolygon = el.dataset.woWrapPolygon ? parseWrapPolygon(el.dataset.woWrapPolygon) : undefined;
  return { side, meta: { wrapMode, ...(offsetXTw !== undefined ? { offsetXTw } : {}), ...(wrapPolygon ? { wrapPolygon } : {}) } };
}

function detectElementLayerMode(el: HTMLElement): "behind" | "inFront" | undefined {
  const wrapAttr = (el.dataset.woWrapMode ?? el.dataset.woWrap ?? "").toLowerCase();
  if (wrapAttr === "behindtext" || wrapAttr === "behind") return "behind";
  if (wrapAttr === "infrontoftext" || wrapAttr === "infront") return "inFront";
  return undefined;
}

function extractParagraphFloatingZones(block: HTMLElement, contentBox: DOMRect): TypoFloatingZone[] | null {
  const inlineObjects = Array.from(block.querySelectorAll<HTMLElement>(INLINE_OBJECT_SELECTOR));
  if (inlineObjects.length === 0) return [];
  const zones: TypoFloatingZone[] = [];
  for (const objEl of inlineObjects) {
    if (inlineObjects.some((other) => other !== objEl && other.contains(objEl))) continue;
    const rect = objEl.getBoundingClientRect();
    const widthTw = Math.max(240, cssPxToTwips(rect.width || Number.parseFloat(objEl.style.width) || 120));
    const heightTw = Math.max(240, cssPxToTwips(rect.height || Number.parseFloat(objEl.style.height) || 80));
    const placement = resolveElementFloatingPlacement(objEl, contentBox, widthTw);
    if (!placement) return null;
    const layerMode = detectElementLayerMode(objEl);
    const zone: TypoFloatingZone = {
      side: placement.side,
      widthTw,
      heightTw,
      gapTw: FLOAT_GAP_TW,
      ...(layerMode ? { layerMode } : {}),
      source: objEl
    };
    registerFloatingZoneMeta(zone, placement.meta);
    zones.push(zone);
  }
  return zones;
}

function readParagraphDropCap(block: HTMLElement): {
  spec: NonNullable<TypoParagraph["dropCap"]>;
  dropSpan: HTMLElement;
  obstruction?: TypoFloatingZone;
} | null {
  const mode = block.dataset.woDropCap;
  if (mode !== "dropped" && mode !== "margin") return null;
  const dropSpan = block.querySelector<HTMLElement>("[data-wo-drop-char='1']");
  const charText = (dropSpan?.textContent ?? "").trim();
  if (!dropSpan || !charText) return null;
  const lines = Math.max(1, Math.min(10, Number.parseInt(block.dataset.woDropLines ?? "3", 10) || 3));
  const distPt = Math.max(0, Number.parseFloat(block.dataset.woDropDistPt ?? "3") || 0);
  const distTw = ptToTwips(distPt);
  const fontFamily = block.dataset.woDropFont || "SimSun";
  return { spec: { mode, charText, lines, distTw, fontFamily }, dropSpan };
}

function toFlowBlock(
  block: HTMLElement,
  contentBox: DOMRect,
  extraSkippedElements: readonly HTMLElement[] = []
): TypoFlowBlock {
  if (!TEXT_BLOCK_TAGS.has(block.tagName)) return toOpaqueBlock(block);
  const floatingZones = extractParagraphFloatingZones(block, contentBox);
  if (floatingZones === null) return toOpaqueBlock(block);
  const dropInfo = readParagraphDropCap(block);
  const skippedEls = [
    ...extraSkippedElements,
    ...floatingZones.map((zone) => zone.source).filter((el): el is HTMLElement => Boolean(el))
  ];
  const runs = collectBlockRuns(block, skippedEls);
  if (runs.length === 0 && floatingZones.length > 0 && !dropInfo) return toOpaqueBlock(block);
  const paragraph: TypoParagraph = {
    runs,
    props: readParagraphProps(block, contentBox),
    markProps: readRunProps(block),
    listMarker: readBlockMarker(block),
    isLineNumberSuppressed: block.getAttribute("data-wo-line-num-suppress") === "1",
    ...(block.dataset.woSimilarSelected === "1" ? { isSimilarSelected: true } : {}),
    ...(floatingZones.length > 0 ? { floatingZones } : {}),
    ...(dropInfo ? { dropCap: dropInfo.spec } : {})
  };
  return { kind: "paragraph", paragraph, source: block };
}

function extractListFlowBlocks(listEl: HTMLElement, contentBox: DOMRect, outBlocks: TypoFlowBlock[]): void {
  for (const childNode of Array.from(listEl.children) as HTMLElement[]) {
    if (!isDisplayed(childNode)) continue;
    if (LIST_TAGS.has(childNode.tagName)) {
      extractListFlowBlocks(childNode, contentBox, outBlocks);
      continue;
    }
    if (childNode.tagName !== "LI") continue;
    const nestedLists = Array.from(childNode.querySelectorAll<HTMLElement>(":scope > ul, :scope > ol"));
    const allDescendantLists = Array.from(childNode.querySelectorAll<HTMLElement>("ul, ol"));
    const itemFlow = toFlowBlock(childNode, contentBox, allDescendantLists);
    const hasOwnContent = itemFlow.kind !== "paragraph" || itemFlow.paragraph.runs.length > 0 || nestedLists.length === 0;
    if (hasOwnContent) outBlocks.push(itemFlow);
    for (const subList of nestedLists) {
      extractListFlowBlocks(subList, contentBox, outBlocks);
    }
  }
}

function isPageBreakElement(el: HTMLElement): boolean {
  if (el.matches(PAGE_BREAK_SELECTOR)) return true;
  return el.getAttribute("contenteditable") === "false" && (el.textContent ?? "").includes(LEGACY_PAGE_BREAK_TEXT);
}

function buildPageOrSectionBreakBlock(child: HTMLElement): TypoFlowBlock {
  const breakValue = child.getAttribute("data-wo-page-break") ?? child.getAttribute("data-wo-section-break");
  if (breakValue === "column") return { kind: "pageBreak", source: child, isColumnBreak: true };
  const parity = breakValue === "oddPage" ? "odd" : breakValue === "evenPage" ? "even" : undefined;
  const rawOri = child.getAttribute("data-wo-section-orientation") ?? child.getAttribute("data-wo-section-orient");
  const sectionOrientation = rawOri === "portrait" || rawOri === "landscape" ? rawOri : undefined;
  const rawStart = child.getAttribute("data-wo-page-number-start");
  const rawW = child.getAttribute("data-wo-section-width-tw");
  const rawH = child.getAttribute("data-wo-section-height-tw");
  const rawCols = child.getAttribute("data-wo-cols");
  const isSectionBreak = child.hasAttribute("data-wo-section-break");
  const rawSpace = child.getAttribute("data-wo-col-space");
  const rawSep = child.getAttribute("data-wo-col-sep");
  const resolvedCols = rawCols ? Math.max(1, Number.parseInt(rawCols, 10) || 1) : isSectionBreak ? 1 : undefined;
  const breakBlock: TypoFlowBlock = {
    kind: "pageBreak",
    source: child,
    ...(parity ? { parity } : {}),
    ...(sectionOrientation ? { sectionOrientation } : {}),
    ...(rawStart ? { pageNumberStart: Number.parseInt(rawStart, 10) } : {}),
    ...(rawW ? { sectionWidthTw: Number.parseInt(rawW, 10) } : {}),
    ...(rawH ? { sectionHeightTw: Number.parseInt(rawH, 10) } : {}),
    ...(resolvedCols !== undefined ? { sectionColsCount: resolvedCols } : {}),
    ...(rawSpace ? { sectionColSpaceTw: Math.max(0, Number.parseInt(rawSpace, 10) || NORMAL_DOTM_SECTION.colSpaceTw) } : {}),
    ...(rawSep !== null ? { sectionHasColSep: rawSep === "1" || rawSep === "true" } : {})
  };
  registerSectionBreakMeta(breakBlock, extractSectionBreakMetaFromElement(child));
  return breakBlock;
}

function extractTocContainerFlowBlocks(
  tocEl: HTMLElement,
  contentBox: DOMRect,
  outBlocks: TypoFlowBlock[]
): void {
  for (const entry of Array.from(tocEl.children) as HTMLElement[]) {
    if (!isDisplayed(entry)) continue;
    if (LIST_TAGS.has(entry.tagName)) {
      extractListFlowBlocks(entry, contentBox, outBlocks);
    } else {
      outBlocks.push(toFlowBlock(entry, contentBox));
    }
  }
}

/** 页面必须已挂载到文档中 (依赖计算样式与布局几何)。 */
export function extractTypoFlowFromPage(pageEl: HTMLElement): TypoFlowBlock[] {
  const contentBox = getPageContentBox(pageEl);
  const blocks: TypoFlowBlock[] = [];
  for (const child of Array.from(pageEl.children) as HTMLElement[]) {
    if (child.getAttribute("data-wo-section-break") === "continuous" && !child.getAttribute("data-wo-page-break")) {
      const rawCols = child.getAttribute("data-wo-cols");
      const rawSpace = child.getAttribute("data-wo-col-space");
      const rawSep = child.getAttribute("data-wo-col-sep");
      const rawStart = child.getAttribute("data-wo-page-number-start");
      const rawOri = child.getAttribute("data-wo-section-orientation") ?? child.getAttribute("data-wo-section-orient");
      const sectionOrientation = rawOri === "portrait" || rawOri === "landscape" ? rawOri : undefined;
      const rawW = child.getAttribute("data-wo-section-width-tw");
      const rawH = child.getAttribute("data-wo-section-height-tw");
      const contBlock: TypoFlowBlock = {
        kind: "pageBreak",
        source: child,
        isContinuousSection: true,
        sectionColsCount: rawCols ? Math.max(1, Number.parseInt(rawCols, 10) || 1) : 1,
        ...(sectionOrientation ? { sectionOrientation } : {}),
        ...(rawW ? { sectionWidthTw: Number.parseInt(rawW, 10) } : {}),
        ...(rawH ? { sectionHeightTw: Number.parseInt(rawH, 10) } : {}),
        ...(rawStart ? { pageNumberStart: Number.parseInt(rawStart, 10) } : {}),
        ...(rawSpace ? { sectionColSpaceTw: Math.max(0, Number.parseInt(rawSpace, 10) || NORMAL_DOTM_SECTION.colSpaceTw) } : {}),
        ...(rawSep !== null ? { sectionHasColSep: rawSep === "1" || rawSep === "true" } : {})
      };
      registerSectionBreakMeta(contBlock, extractSectionBreakMetaFromElement(child));
      blocks.push(contBlock);
      continue;
    }
    if (!isPageBreakElement(child) && !isDisplayed(child)) continue;
    if (isPageBreakElement(child)) blocks.push(buildPageOrSectionBreakBlock(child));
    else if (child.matches(SKIP_SUBTREE_SELECTOR)) continue;
    else if (LIST_TAGS.has(child.tagName)) {
      extractListFlowBlocks(child, contentBox, blocks);
    } else if (child.matches("[data-wo-toc], .wo-toc-block") && child.children.length > 1) {
      extractTocContainerFlowBlocks(child, contentBox, blocks);
    } else blocks.push(toFlowBlock(child, contentBox));
  }
  return blocks;
}

/** 编辑器“插入水印”生成的 [data-wo-watermark] 文本，打印预览中逐页绘制。 */
export function readWatermarkText(pageEl: HTMLElement): string {
  return (pageEl.querySelector("[data-wo-watermark]")?.textContent ?? "").trim();
}
