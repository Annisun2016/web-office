import { isEnglishLocale } from "../i18n";
import {
  DEFAULT_FONT_SIZE_PT,
  convertPxToPt,
  formatFontSizePtDisplay
} from "./FontSizeScale";

export interface ActiveTypographySnapshot {
  fontFamily: string;
  fontSizePt: number;
  fontSizeDisplay: string;
  isBold: boolean;
  isItalic: boolean;
  isUnderline: boolean;
  isStrike?: boolean;
  isSuperscript?: boolean;
  isSubscript?: boolean;
  isEmphasis?: boolean;
  isCharBorder?: boolean;
  isCharShading?: boolean;
  alignment?: "left" | "center" | "right" | "justify" | "distribute";
  direction?: "ltr" | "rtl";
  outlineLevel?: number;
  lineSpacingDisplay?: string;
  hasSelection?: boolean;
  activeStyleId?: string;
  activeMarginKey?: string;
  activePaperKey?: string;
  isLandscape?: boolean;
}

const BLOCK_SELECTOR = "p, h1, h2, h3, h4, h5, h6, blockquote, pre, li";
const ZERO_WIDTH_SPACE = "\u200B";
const LARGE_FONT_THRESHOLD_PT = 26;
const INHERITABLE_SPAN_PROPS = [
  "font-size",
  "font-family",
  "color",
  "background-color",
  "font-weight",
  "font-style",
  "text-decoration"
];
const ALL_CLEARABLE_INLINE_PROPS = [
  "font-size",
  "line-height",
  "font-family",
  "font-weight",
  "font-style",
  "color",
  "background",
  "background-color",
  "-webkit-background-clip",
  "text-shadow",
  "text-decoration",
  "text-decoration-line",
  "text-decoration-style",
  "text-decoration-color",
  "text-decoration-thickness",
  "border",
  "border-radius",
  "padding",
  "text-emphasis",
  "-webkit-text-emphasis",
  "text-emphasis-style",
  "-webkit-text-emphasis-style",
  "text-emphasis-position",
  "-webkit-text-stroke",
  "-webkit-text-fill-color",
  "letter-spacing",
  "transform",
  "vertical-align",
  "display"
];

let savedWriterRange: Range | null = null;
let isSelectionListenerBound = false;
let activeTypographyCallback: ((snapshot: ActiveTypographySnapshot) => void) | null = null;

function findNearestElementNode(node: Node | null): HTMLElement | null {
  if (!node) {
    return null;
  }
  return node.nodeType === 1
    ? (node as HTMLElement)
    : node.parentElement;
}

function isTextNodeTrulyInsideRange(range: Range, txtNode: Text): boolean {
  if (!range.intersectsNode(txtNode)) {
    return false;
  }
  const nodeLen = (txtNode.nodeValue ?? "").length;
  if (range.startContainer === txtNode && range.startOffset >= nodeLen) {
    return false;
  }
  if (range.endContainer === txtNode && range.endOffset === 0) {
    return false;
  }
  return (txtNode.nodeValue ?? "").replace(/[\s\u200B]+/g, "").length > 0;
}

function resolveTypographyProbeElement(pageEl: HTMLElement, range: Range | null): HTMLElement {
  if (!range || !pageEl.contains(range.commonAncestorContainer)) {
    return pageEl;
  }
  if (!range.collapsed) {
    const scopeNode = range.commonAncestorContainer;
    if (scopeNode.nodeType === Node.TEXT_NODE && scopeNode.parentElement) {
      return scopeNode.parentElement;
    }
    const walker = document.createTreeWalker(scopeNode, NodeFilter.SHOW_TEXT);
    let currentTxt = walker.nextNode() as Text | null;
    while (currentTxt) {
      if (isTextNodeTrulyInsideRange(range, currentTxt) && currentTxt.parentElement) {
        return currentTxt.parentElement;
      }
      currentTxt = walker.nextNode() as Text | null;
    }
  }
  return findNearestElementNode(range.startContainer) ?? pageEl;
}

/** 仅读取当前选区或页面视图保存的选区，不抢占焦点，也不自动扩选首段。 */
export function peekWriterRange(pageEl: HTMLElement): Range | null {
  const sel = window.getSelection();
  if (sel && sel.rangeCount > 0) {
    const cur = sel.getRangeAt(0);
    if (pageEl.contains(cur.commonAncestorContainer)) return cur;
  }
  return savedWriterRange && pageEl.contains(savedWriterRange.commonAncestorContainer) ? savedWriterRange : null;
}

/** 读取当前光标所在的块级元素，不抢占隐藏输入层焦点。 */
export function getActiveBlockWithoutFocusSteal(pageEl: HTMLElement): HTMLElement | null {
  const range = peekWriterRange(pageEl);
  const anchorEl = range ? findNearestElementNode(range.startContainer) : null;
  const blockEl = anchorEl?.closest<HTMLElement>(BLOCK_SELECTOR) ?? null;
  if (blockEl && blockEl !== pageEl && pageEl.contains(blockEl)) return blockEl;
  return pageEl.querySelector<HTMLElement>(BLOCK_SELECTOR);
}

export function getCurrentWriterRange(pageEl: HTMLElement): Range | null {
  return peekWriterRange(pageEl);
}

function readTargetAlignment(cs: CSSStyleDeclaration): ActiveTypographySnapshot["alignment"] {
  if (cs.textAlign === "center") return "center";
  if (cs.textAlign === "right" || cs.textAlign === "end") return "right";
  if (cs.textAlign === "justify") return cs.textAlignLast === "justify" ? "distribute" : "justify";
  return "left";
}

export function resolveBlockStyleIdForSelection(blockEl: HTMLElement | null): string {
  if (!blockEl) return "normal";
  if (blockEl.dataset.woStyleId) return blockEl.dataset.woStyleId;
  const tag = blockEl.tagName.toLowerCase();
  if (/^h[1-6]$/.test(tag)) return `heading${tag.slice(1)}`;
  if (tag === "blockquote") return "quote";
  return "normal";
}

function readBlockOutlineLevelForSnap(blockEl: HTMLElement | null): number {
  if (!blockEl) return 0;
  const attr = Number.parseInt(blockEl.dataset.woOutlineLevel ?? "", 10);
  if (Number.isFinite(attr) && attr >= 1 && attr <= 9) return attr;
  const match = /^H([1-6])$/i.exec(blockEl.tagName);
  return match ? Number.parseInt(match[1], 10) : 0;
}

function readBlockLineSpacingDisplay(blockEl: HTMLElement | null): string {
  if (!blockEl) return "1";
  const raw = blockEl.style.lineHeight.trim();
  if (!raw) return "1";
  if (raw.endsWith("pt")) return isEnglishLocale() ? `${Number.parseFloat(raw)} pt` : `${Number.parseFloat(raw)} 磅`;
  const num = Number.parseFloat(raw);
  return Number.isFinite(num) && num > 0 ? String(num) : "1";
}

export function inspectActiveTypography(pageEl: HTMLElement): ActiveTypographySnapshot {
  const activeRange = getCurrentWriterRange(pageEl);
  const target = resolveTypographyProbeElement(pageEl, activeRange);
  const computed = window.getComputedStyle(target);
  const ptVal = convertPxToPt(Number.parseFloat(computed.fontSize));
  const fallbackFont = isEnglishLocale() ? "Calibri" : "宋体";
  const rawFamily = computed.fontFamily.split(",")[0]?.replace(/["']/g, "").trim() || fallbackFont;
  const weightNum = Number.parseInt(computed.fontWeight, 10);
  const blockEl = target.closest<HTMLElement>(BLOCK_SELECTOR);
  const blockStyle = blockEl ? window.getComputedStyle(blockEl) : computed;
  const emphasisCss = `${target.style.getPropertyValue("text-emphasis")} ${target.style.getPropertyValue("text-emphasis-style")}`.trim();
  return {
    fontFamily: rawFamily === "-apple-system" ? fallbackFont : rawFamily,
    fontSizePt: ptVal || DEFAULT_FONT_SIZE_PT,
    fontSizeDisplay: formatFontSizePtDisplay(ptVal || DEFAULT_FONT_SIZE_PT),
    isBold: computed.fontWeight === "bold" || (!Number.isNaN(weightNum) && weightNum >= 600),
    isItalic: computed.fontStyle === "italic",
    isUnderline: computed.textDecorationLine.includes("underline"),
    isStrike: computed.textDecorationLine.includes("line-through"),
    isSuperscript: Boolean(target.closest("sup")) || computed.verticalAlign === "super",
    isSubscript: Boolean(target.closest("sub")) || computed.verticalAlign === "sub",
    isEmphasis: Boolean(target.closest("[data-wo-emphasis='1']")) || (Boolean(emphasisCss) && emphasisCss !== "none"),
    isCharBorder: Boolean(target.style.border && target.style.border !== "none" && target !== blockEl),
    isCharShading: Boolean(target.closest("[data-wo-char-shading='1']")),
    alignment: readTargetAlignment(blockStyle),
    direction: blockStyle.direction === "rtl" ? "rtl" : "ltr",
    outlineLevel: readBlockOutlineLevelForSnap(blockEl),
    lineSpacingDisplay: readBlockLineSpacingDisplay(blockEl),
    hasSelection: Boolean(activeRange && !activeRange.collapsed),
    activeStyleId: resolveBlockStyleIdForSelection(blockEl)
  };
}

function handleGlobalSelectionChange(): void {
  const pageEl = document.getElementById("wo-writer-active-page");
  const sel = window.getSelection();
  if (!pageEl || !sel || sel.rangeCount === 0) {
    return;
  }
  const range = sel.getRangeAt(0);
  if (!pageEl.contains(range.commonAncestorContainer)) {
    return;
  }
  savedWriterRange = range.cloneRange();
  if (activeTypographyCallback) {
    activeTypographyCallback(inspectActiveTypography(pageEl));
  }
}

/**
 * 页面视图中焦点在隐藏输入层，DOM 选区不在编辑器里；由页面视图把当前选区写入，
 * 功能区命令 (restoreWriterSelection) 照常作用于它。
 */
export function setSavedWriterRange(range: Range | null): void {
  savedWriterRange = range ? range.cloneRange() : null;
}

export function bindWriterSelectionTracker(
  onTypographyChange: (snapshot: ActiveTypographySnapshot) => void
): void {
  activeTypographyCallback = onTypographyChange;
  if (!isSelectionListenerBound && typeof document !== "undefined") {
    document.addEventListener("selectionchange", handleGlobalSelectionChange);
    isSelectionListenerBound = true;
  }
}

export function unbindWriterSelectionTracker(): void {
  activeTypographyCallback = null;
  savedWriterRange = null;
  if (isSelectionListenerBound && typeof document !== "undefined") {
    document.removeEventListener("selectionchange", handleGlobalSelectionChange);
    isSelectionListenerBound = false;
  }
}

export function restoreWriterSelection(pageEl: HTMLElement): Range {
  const sel = window.getSelection();
  if (sel && sel.rangeCount > 0) {
    const cur = sel.getRangeAt(0);
    if (pageEl.contains(cur.commonAncestorContainer)) {
      savedWriterRange = cur.cloneRange();
      return cur;
    }
  }
  pageEl.focus({ preventScroll: true });
  if (savedWriterRange && pageEl.contains(savedWriterRange.commonAncestorContainer) && sel) {
    sel.removeAllRanges();
    sel.addRange(savedWriterRange);
    return savedWriterRange;
  }
  const fallback = document.createRange();
  const firstBlock = pageEl.querySelector("h1, p") ?? pageEl;
  fallback.selectNodeContents(firstBlock);
  if (sel) {
    sel.removeAllRanges();
    sel.addRange(fallback);
  }
  savedWriterRange = fallback.cloneRange();
  return fallback;
}

function isPlainStyleSpan(el: HTMLElement): boolean {
  if (el.tagName !== "SPAN" || el.className || el.id) {
    return false;
  }
  if (typeof el.getAttribute === "function" && el.getAttribute("contenteditable") !== null) {
    return false;
  }
  const dsKeys = Object.keys(el.dataset);
  return dsKeys.length === 0;
}

function unwrapElementPreservingChildren(targetEl: HTMLElement): void {
  const parentNode = targetEl.parentNode;
  if (!parentNode) {
    return;
  }
  while (targetEl.firstChild) {
    parentNode.insertBefore(targetEl.firstChild, targetEl);
  }
  targetEl.remove();
}

function hasVisibleDirectTextNode(containerEl: HTMLElement): boolean {
  for (let i = 0; i < containerEl.childNodes.length; i += 1) {
    const child = containerEl.childNodes[i];
    if (
      child.nodeType === Node.TEXT_NODE &&
      (child.nodeValue ?? "").replace(/[\s\u200B]+/g, "").length > 0
    ) {
      return true;
    }
  }
  return false;
}

function stripConflictingChildStyles(rootContainer: ParentNode, cssProps: string[]): void {
  const descendants = Array.from(rootContainer.querySelectorAll<HTMLElement>("*"));
  for (const childEl of descendants) {
    for (const prop of cssProps) {
      childEl.style.removeProperty(prop);
    }
    if (isPlainStyleSpan(childEl) && childEl.style.cssText.trim() === "") {
      unwrapElementPreservingChildren(childEl);
    }
  }
}

function applyCssMapToElement(el: HTMLElement, cssMap: Record<string, string>): void {
  for (const [propKey, propVal] of Object.entries(cssMap)) {
    if (propVal === "") {
      el.style.removeProperty(propKey);
    } else {
      el.style.setProperty(propKey, propVal);
    }
  }
}

function findTopInlineSpanInBlock(
  startNode: Node,
  blockLimit: HTMLElement,
  cssProps: string[]
): HTMLElement | null {
  let cursorEl = findNearestElementNode(startNode);
  let topMatched: HTMLElement | null = null;
  while (cursorEl && cursorEl !== blockLimit && blockLimit.contains(cursorEl)) {
    if (isPlainStyleSpan(cursorEl)) {
      const hasConflict = cssProps.some((propName) => Boolean(cursorEl!.style.getPropertyValue(propName)));
      if (hasConflict || topMatched === null) {
        topMatched = cursorEl;
      }
    }
    cursorEl = cursorEl.parentElement;
  }
  return topMatched;
}

function splitConflictingSpanAroundRange(
  topSpan: HTMLElement,
  range: Range,
  cssMap: Record<string, string>,
  propsToStrip: string[]
): HTMLElement {
  const rightRange = document.createRange();
  rightRange.setStart(range.endContainer, range.endOffset);
  rightRange.setEndAfter(topSpan.lastChild ?? topSpan);
  const rightFrag = rightRange.extractContents();
  const midFrag = range.extractContents();

  stripConflictingChildStyles(midFrag, propsToStrip);
  const midSpan = topSpan.cloneNode(false) as HTMLElement;
  for (const propName of propsToStrip) {
    midSpan.style.removeProperty(propName);
  }
  applyCssMapToElement(midSpan, cssMap);
  midSpan.appendChild(midFrag);
  topSpan.after(midSpan);

  const rightRawText = (rightFrag.textContent ?? "").replace(/\u200B/g, "");
  if (rightRawText.trim().length > 0 || rightFrag.querySelector("img, svg")) {
    const rightClone = topSpan.cloneNode(false) as HTMLElement;
    rightClone.appendChild(rightFrag);
    midSpan.after(rightClone);
  } else if (rightRawText.length > 0) {
    midSpan.after(document.createTextNode(rightRawText));
  }

  const leftRawText = (topSpan.textContent ?? "").replace(/\u200B/g, "");
  if (leftRawText.trim().length === 0 && !topSpan.querySelector("img, svg")) {
    if (leftRawText.length > 0) {
      unwrapElementPreservingChildren(topSpan);
    } else {
      topSpan.remove();
    }
  }
  return midSpan;
}

function pushDownSpanStylesAndUnwrap(outerSpan: HTMLElement): void {
  const childElements = Array.from(outerSpan.children) as HTMLElement[];
  for (const childEl of childElements) {
    for (const propName of INHERITABLE_SPAN_PROPS) {
      const outerVal = outerSpan.style.getPropertyValue(propName);
      if (outerVal && !childEl.style.getPropertyValue(propName)) {
        childEl.style.setProperty(propName, outerVal);
      }
    }
    const childPt = Number.parseFloat(childEl.style.fontSize) || 0;
    const outerLh = outerSpan.style.getPropertyValue("line-height");
    if (outerLh && childPt > LARGE_FONT_THRESHOLD_PT && !childEl.style.getPropertyValue("line-height")) {
      childEl.style.setProperty("line-height", outerLh);
    }
  }
  unwrapElementPreservingChildren(outerSpan);
}

function flattenBlockInlineSpans(rootEl: HTMLElement, preserveSpan?: HTMLElement): void {
  const spansBottomUp = Array.from(rootEl.querySelectorAll<HTMLElement>("span")).reverse();
  for (const spanNode of spansBottomUp) {
    if (!rootEl.contains(spanNode) || spanNode.dataset.woCaretSpan === "1") {
      continue;
    }
    if (!isPlainStyleSpan(spanNode)) {
      continue;
    }
    const rawText = (spanNode.textContent ?? "").replace(/\u200B/g, "");
    if (spanNode.children.length === 0 && rawText.trim().length === 0) {
      if (rawText.length > 0) {
        unwrapElementPreservingChildren(spanNode);
      } else {
        spanNode.remove();
      }
      continue;
    }
    if (spanNode !== preserveSpan && spanNode.children.length > 0 && !hasVisibleDirectTextNode(spanNode)) {
      pushDownSpanStylesAndUnwrap(spanNode);
      continue;
    }
    if (spanNode !== preserveSpan && spanNode.style.cssText.trim() === "") {
      unwrapElementPreservingChildren(spanNode);
    }
  }
}

function computeMaxVisibleRunFontSizePt(blockEl: HTMLElement): number {
  const walker = document.createTreeWalker(blockEl, NodeFilter.SHOW_TEXT);
  let maxRunPt = 0;
  let txtNode = walker.nextNode();
  while (txtNode) {
    const visibleTxt = (txtNode.nodeValue ?? "").replace(/[\s\u200B]+/g, "");
    if (visibleTxt.length > 0 && txtNode.parentElement) {
      const computedPx = Number.parseFloat(window.getComputedStyle(txtNode.parentElement).fontSize);
      const runPt = convertPxToPt(computedPx);
      if (runPt > maxRunPt) {
        maxRunPt = runPt;
      }
    }
    txtNode = walker.nextNode();
  }
  return maxRunPt;
}

function syncSingleBlockTypographyStrut(blockEl: HTMLElement): void {
  const maxRunPt = computeMaxVisibleRunFontSizePt(blockEl);
  if (maxRunPt <= 0) {
    return;
  }
  const ownPt = convertPxToPt(Number.parseFloat(window.getComputedStyle(blockEl).fontSize));
  if (blockEl.tagName === "LI") {
    blockEl.style.fontSize = `${maxRunPt}pt`;
  } else if (maxRunPt < ownPt) {
    if (blockEl.dataset.woOrigBlockFs === undefined) {
      blockEl.dataset.woOrigBlockFs = blockEl.style.fontSize || "";
    }
    blockEl.style.fontSize = `${maxRunPt}pt`;
  } else if (blockEl.dataset.woOrigBlockFs !== undefined) {
    const savedFs = blockEl.dataset.woOrigBlockFs;
    if (savedFs) {
      blockEl.style.fontSize = savedFs;
    } else {
      blockEl.style.removeProperty("font-size");
    }
    delete blockEl.dataset.woOrigBlockFs;
  }

  const inlineLh = blockEl.style.lineHeight;
  const isAbsoluteUnitLh = (inlineLh.endsWith("px") || inlineLh.endsWith("pt")) && !blockEl.dataset.woFixedLh;
  if (maxRunPt > LARGE_FONT_THRESHOLD_PT) {
    if (!inlineLh || blockEl.dataset.woAutoTightLh === "1") {
      blockEl.style.lineHeight = "1.22";
      blockEl.dataset.woAutoTightLh = "1";
    }
  } else if (
    blockEl.dataset.woAutoTightLh === "1" ||
    inlineLh === "1.25" ||
    inlineLh === "1.22" ||
    isAbsoluteUnitLh
  ) {
    blockEl.style.removeProperty("line-height");
    delete blockEl.dataset.woAutoTightLh;
  }
}

export function syncBlockStrutWithInlineRuns(blockEl: HTMLElement, preserveSpan?: HTMLElement): void {
  flattenBlockInlineSpans(blockEl, preserveSpan);
  syncSingleBlockTypographyStrut(blockEl);
  if (blockEl.parentElement && blockEl.parentElement.tagName === "LI") {
    syncSingleBlockTypographyStrut(blockEl.parentElement);
  }
}

export function sanitizeLegacyNestedSpansInPage(pageEl: HTMLElement): boolean {
  const beforeHtml = pageEl.innerHTML;
  flattenBlockInlineSpans(pageEl);
  pageEl.querySelectorAll<HTMLElement>(BLOCK_SELECTOR).forEach((blk) => {
    syncSingleBlockTypographyStrut(blk);
  });
  return pageEl.innerHTML !== beforeHtml;
}

function createClippedBlockSubRange(blk: HTMLElement, range: Range, isFirst: boolean, isLast: boolean): Range {
  const subRange = document.createRange();
  subRange.selectNodeContents(blk);
  if (isFirst && blk.contains(range.startContainer)) {
    subRange.setStart(range.startContainer, range.startOffset);
  }
  if (isLast && blk.contains(range.endContainer)) {
    subRange.setEnd(range.endContainer, range.endOffset);
  }
  return subRange;
}

function isRangeCoveringEntireBlock(blk: HTMLElement, subRange: Range): boolean {
  const blockClean = (blk.textContent ?? "").replace(/[\s\u200B]+/g, "");
  const subClean = subRange.toString().replace(/[\s\u200B]+/g, "");
  return blockClean.length === 0 || subClean.length >= blockClean.length;
}

function applyStyleToSingleSlicedBlock(
  blk: HTMLElement,
  subRange: Range,
  cssMap: Record<string, string>,
  propsToStrip: string[]
): HTMLElement {
  if (isRangeCoveringEntireBlock(blk, subRange)) {
    stripConflictingChildStyles(blk, propsToStrip);
    const wrapSpan = document.createElement("span");
    applyCssMapToElement(wrapSpan, cssMap);
    while (blk.firstChild) wrapSpan.appendChild(blk.firstChild);
    blk.appendChild(wrapSpan);
    if (propsToStrip.includes("font-size")) syncBlockStrutWithInlineRuns(blk, wrapSpan);
    return wrapSpan;
  }
  const topSpan = findTopInlineSpanInBlock(subRange.commonAncestorContainer, blk, propsToStrip);
  const focusSpan = wrapOrSplitSingleBlockRange(topSpan, subRange, cssMap, propsToStrip);
  if (propsToStrip.includes("font-size")) syncBlockStrutWithInlineRuns(blk, focusSpan);
  return focusSpan;
}

function applyStyleToMultiBlockSelection(
  range: Range,
  blocks: HTMLElement[],
  cssMap: Record<string, string>,
  propsToStrip: string[]
): void {
  const subRanges = blocks.map((blk, idx) =>
    createClippedBlockSubRange(blk, range, idx === 0, idx === blocks.length - 1)
  );
  const touchedNodes = blocks.map((blk, idx) =>
    applyStyleToSingleSlicedBlock(blk, subRanges[idx], cssMap, propsToStrip)
  );
  const firstNode = touchedNodes[0];
  const lastNode = touchedNodes[touchedNodes.length - 1];
  const multiRange = document.createRange();
  multiRange.setStartBefore(firstNode);
  multiRange.setEndAfter(lastNode);
  const sel = window.getSelection();
  if (sel) {
    sel.removeAllRanges();
    sel.addRange(multiRange);
  }
  savedWriterRange = multiRange.cloneRange();
}

function applyStyleToCollapsedCaret(
  range: Range,
  cssMap: Record<string, string>,
  propsToStrip: string[]
): void {
  const hostEl = findNearestElementNode(range.startContainer);
  if (hostEl && hostEl.dataset.woCaretSpan === "1") {
    for (const propName of propsToStrip) hostEl.style.removeProperty(propName);
    applyCssMapToElement(hostEl, cssMap);
    return;
  }
  const caretSpan = document.createElement("span");
  caretSpan.dataset.woCaretSpan = "1";
  applyCssMapToElement(caretSpan, cssMap);
  caretSpan.textContent = ZERO_WIDTH_SPACE;
  range.insertNode(caretSpan);
  const caretRange = document.createRange();
  caretRange.setStart(caretSpan.firstChild as Node, 1);
  caretRange.collapse(true);
  const sel = window.getSelection();
  if (sel) {
    sel.removeAllRanges();
    sel.addRange(caretRange);
  }
  savedWriterRange = caretRange.cloneRange();
}

function markFormatRevisionIfTrackChangesActive(targetEl: HTMLElement, prevCss: string): void {
  const hostPage = targetEl.closest?.("#wo-writer-active-page") as HTMLElement | null;
  if (!hostPage || hostPage.dataset.woTrackChanges !== "1") return;
  if (!targetEl.hasAttribute("data-wo-rev-fmt")) {
    targetEl.setAttribute("data-wo-rev-fmt", "1");
    targetEl.setAttribute("data-wo-rev-fmt-prev", prevCss);
  }
}

function wrapOrSplitSingleBlockRange(
  topSpan: HTMLElement | null,
  range: Range,
  cssMap: Record<string, string>,
  propsToStrip: string[]
): HTMLElement {
  if (topSpan) {
    const spanCleanLen = (topSpan.textContent ?? "").replace(/[\s\u200B]+/g, "").length;
    const rangeCleanLen = range.toString().replace(/[\s\u200B]+/g, "").length;
    if (spanCleanLen > 0 && rangeCleanLen >= spanCleanLen) {
      const prevCss = topSpan.getAttribute("style") ?? "";
      stripConflictingChildStyles(topSpan, propsToStrip);
      for (const propName of propsToStrip) topSpan.style.removeProperty(propName);
      applyCssMapToElement(topSpan, cssMap);
      markFormatRevisionIfTrackChangesActive(topSpan, prevCss);
      return topSpan;
    }
    return splitConflictingSpanAroundRange(topSpan, range, cssMap, propsToStrip);
  }
  const fragment = range.extractContents();
  stripConflictingChildStyles(fragment, propsToStrip);
  const focusSpan = document.createElement("span");
  applyCssMapToElement(focusSpan, cssMap);
  focusSpan.appendChild(fragment);
  range.insertNode(focusSpan);
  markFormatRevisionIfTrackChangesActive(focusSpan, "");
  return focusSpan;
}

export function applyInlineCssToSelection(
  pageEl: HTMLElement,
  cssMap: Record<string, string>,
  propsToStrip: string[]
): void {
  const range = restoreWriterSelection(pageEl);
  if (range.collapsed) {
    applyStyleToCollapsedCaret(range, cssMap, propsToStrip);
    return;
  }
  const selectedBlocks = getSelectedBlockElements(pageEl);
  if (selectedBlocks.length > 1) {
    applyStyleToMultiBlockSelection(range, selectedBlocks, cssMap, propsToStrip);
    return;
  }
  const hostBlock = selectedBlocks[0] ?? pageEl;
  const topSpan = findTopInlineSpanInBlock(range.commonAncestorContainer, hostBlock, propsToStrip);
  const focusSpan = wrapOrSplitSingleBlockRange(topSpan, range, cssMap, propsToStrip);
  if (hostBlock !== pageEl) {
    syncBlockStrutWithInlineRuns(hostBlock, focusSpan);
  }
  selectNodeAndSaveRange(hostBlock.contains(focusSpan) ? focusSpan : hostBlock);
}

function clearElementDatasetFlags(el: HTMLElement): void {
  delete el.dataset.woCharShading;
  delete el.dataset.woEmphasis;
  delete el.dataset.woEncloseShape;
  delete el.dataset.woUnderlineStyle;
  delete el.dataset.woTextGradient;
  delete el.dataset.woReflection;
}

function unwrapLegacyInlineTags(container: HTMLElement): void {
  const inlineTags = container.querySelectorAll<HTMLElement>("strong, b, em, i, u, s, strike, sup, sub, span");
  Array.from(inlineTags).reverse().forEach((el) => {
    if (el.dataset.woCaretSpan === "1") return;
    if (el.tagName !== "SPAN" || el.dataset.woCharShading || el.dataset.woEmphasis || el.dataset.woEncloseShape) {
      clearElementDatasetFlags(el);
      for (const prop of ALL_CLEARABLE_INLINE_PROPS) el.style.removeProperty(prop);
      if (el.tagName !== "SPAN" || el.style.cssText.trim() === "") unwrapElementPreservingChildren(el);
    }
  });
}

function clearBlockInlineAndRevertToNormal(blk: HTMLElement): HTMLElement {
  unwrapLegacyInlineTags(blk);
  stripConflictingChildStyles(blk, ALL_CLEARABLE_INLINE_PROPS);
  for (const prop of [...ALL_CLEARABLE_INLINE_PROPS, "text-align", "text-align-last", "text-indent", "margin-top", "margin-bottom", "margin-left", "margin-right"]) {
    blk.style.removeProperty(prop);
  }
  delete blk.dataset.woAutoTightLh;
  delete blk.dataset.woOrigBlockFs;
  delete blk.dataset.woOutlineLevel;
  delete blk.dataset.woHeadingMarker;
  delete blk.dataset.woSnapToGrid;
  flattenBlockInlineSpans(blk);
  if (/^(H[1-6]|BLOCKQUOTE|PRE)$/i.test(blk.tagName)) {
    const pEl = document.createElement("p");
    while (blk.firstChild) pEl.appendChild(blk.firstChild);
    blk.replaceWith(pEl);
    return pEl;
  }
  return blk;
}

function areAllSelectedBlocksFullyCovered(blocks: HTMLElement[], range: Range): boolean {
  if (blocks.length === 0) return false;
  return blocks.every((blk, idx) => {
    const subRange = createClippedBlockSubRange(blk, range, idx === 0, idx === blocks.length - 1);
    return isRangeCoveringEntireBlock(blk, subRange);
  });
}

export function clearFormattingInSelection(pageEl: HTMLElement): void {
  const prevRange = peekWriterRange(pageEl);
  const wasCollapsed = prevRange ? prevRange.collapsed : false;
  if (prevRange && !prevRange.collapsed) {
    const blocks = getSelectedBlockElements(pageEl);
    if (areAllSelectedBlocksFullyCovered(blocks, prevRange)) {
      const cleaned = blocks.map(clearBlockInlineAndRevertToNormal);
      if (cleaned.length > 0) selectNodeAndSaveRange(cleaned[0]);
      return;
    }
    const clearCss: Record<string, string> = {};
    for (const prop of ALL_CLEARABLE_INLINE_PROPS) clearCss[prop] = "";
    applyInlineCssToSelection(pageEl, clearCss, ALL_CLEARABLE_INLINE_PROPS);
    return;
  }
  restoreWriterSelection(pageEl);
  document.execCommand("removeFormat");
  const blocks = getSelectedBlockElements(pageEl);
  const cleaned = blocks.map(clearBlockInlineAndRevertToNormal);
  if (wasCollapsed && cleaned[0]) {
    const collapseRange = document.createRange();
    collapseRange.setStart(cleaned[0], 0);
    collapseRange.collapse(true);
    savedWriterRange = collapseRange.cloneRange();
  }
}

/** 切换行内样式：若当前选区探针命中条件则移除属性，否则应用样式。 */
export function toggleInlineStyleInSelection(
  pageEl: HTMLElement,
  cssMap: Record<string, string>,
  propsToStrip: string[],
  isCurrentlyActive: (probeEl: HTMLElement) => boolean,
  datasetMarkers?: Record<string, string>
): boolean {
  const range = restoreWriterSelection(pageEl);
  const probeEl = resolveTypographyProbeElement(pageEl, range);
  const shouldClear = isCurrentlyActive(probeEl);
  if (shouldClear) {
    const clearMap: Record<string, string> = {};
    for (const prop of propsToStrip) clearMap[prop] = "";
    applyInlineCssToSelection(pageEl, clearMap, propsToStrip);
    if (datasetMarkers) {
      for (const blk of getSelectedBlockElements(pageEl)) {
        for (const attr of Object.keys(datasetMarkers)) {
          blk.querySelectorAll(`[data-${attr.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`)}]`).forEach((el) => {
            delete (el as HTMLElement).dataset[attr];
          });
        }
      }
    }
    return false;
  }
  applyInlineCssToSelection(pageEl, cssMap, propsToStrip);
  if (datasetMarkers && savedWriterRange) {
    const target = findNearestElementNode(savedWriterRange.startContainer);
    if (target && target !== pageEl && target.tagName === "SPAN") {
      Object.entries(datasetMarkers).forEach(([key, val]) => {
        target.dataset[key] = val;
      });
    }
  }
  return true;
}

export function transformActiveBlockElement(
  pageEl: HTMLElement,
  tagName: string,
  cssMap: Record<string, string>
): void {
  const range = restoreWriterSelection(pageEl);
  const startEl = findNearestElementNode(range.startContainer);
  const blockEl = startEl ? startEl.closest<HTMLElement>(BLOCK_SELECTOR) : null;
  const normalizedTag = tagName.toLowerCase();

  if (blockEl && pageEl.contains(blockEl) && blockEl !== pageEl) {
    const replacement = document.createElement(normalizedTag);
    while (blockEl.firstChild) {
      replacement.appendChild(blockEl.firstChild);
    }
    applyCssMapToElement(replacement, cssMap);
    blockEl.replaceWith(replacement);
    selectNodeAndSaveRange(replacement);
    return;
  }
  applyInlineCssToSelection(pageEl, cssMap, Object.keys(cssMap));
}

export function selectNodeAndSaveRange(targetEl: HTMLElement): void {
  const nextRange = document.createRange();
  nextRange.selectNodeContents(targetEl);
  const sel = window.getSelection();
  if (sel) {
    sel.removeAllRanges();
    sel.addRange(nextRange);
  }
  savedWriterRange = nextRange.cloneRange();
}

function isBlockTrulySelectedByRange(range: Range, candidateEl: HTMLElement): boolean {
  if (!range.intersectsNode(candidateEl)) {
    return false;
  }
  if (range.endContainer === candidateEl && range.endOffset === 0) {
    return false;
  }
  if (
    candidateEl.contains(range.endContainer) &&
    !candidateEl.contains(range.startContainer) &&
    range.endOffset === 0
  ) {
    const probeRange = document.createRange();
    probeRange.setStart(candidateEl, 0);
    probeRange.setEnd(range.endContainer, range.endOffset);
    if (probeRange.toString().length === 0) {
      return false;
    }
  }
  return true;
}

export function getSelectedBlockElements(pageEl: HTMLElement): HTMLElement[] {
  const activeRange = restoreWriterSelection(pageEl);
  const startEl = findNearestElementNode(activeRange.startContainer);
  const primaryBlock = startEl ? startEl.closest<HTMLElement>(BLOCK_SELECTOR) : null;
  if (activeRange.collapsed) {
    if (primaryBlock && pageEl.contains(primaryBlock)) return [primaryBlock];
    const firstFallback = pageEl.querySelector<HTMLElement>(BLOCK_SELECTOR);
    return firstFallback ? [firstFallback] : [];
  }
  const allBlocks = Array.from(pageEl.querySelectorAll<HTMLElement>(BLOCK_SELECTOR));
  const hitBlocks = allBlocks.filter((candidateEl) => {
    const hasInnerBlock = candidateEl.querySelector(BLOCK_SELECTOR) !== null;
    return !hasInnerBlock && isBlockTrulySelectedByRange(activeRange, candidateEl);
  });
  if (hitBlocks.length > 0) return hitBlocks;
  return primaryBlock && pageEl.contains(primaryBlock) ? [primaryBlock] : [];
}

export function mutateSelectedBlocksCss(
  pageEl: HTMLElement,
  mutator: (blockEl: HTMLElement) => void
): HTMLElement[] {
  const prevRange = peekWriterRange(pageEl);
  const wasCollapsed = Boolean(prevRange?.collapsed);
  const blocks = getSelectedBlockElements(pageEl);
  for (const blockEl of blocks) {
    mutator(blockEl);
  }
  if (wasCollapsed && prevRange && pageEl.contains(prevRange.startContainer)) {
    savedWriterRange = prevRange.cloneRange();
  } else if (blocks.length === 1) {
    selectNodeAndSaveRange(blocks[0]);
  }
  return blocks;
}

const TOP_LEVEL_STRUCTURAL_SELECTOR =
  "table, pre, hr, section, [data-wo-toc], [data-wo-index], [data-wo-page-break], [data-wo-smartart], [data-wo-chart], [data-wo-caption], [data-wo-canvas]";

function findDirectChildBlock(pageEl: HTMLElement, node: Node | null): HTMLElement | null {
  let cur: Node | null = node;
  while (cur && cur !== pageEl) {
    if (cur.parentNode === pageEl && cur instanceof HTMLElement) return cur;
    cur = cur.parentNode;
  }
  return null;
}

function focusRangeAfterInsertedNode(targetNode: Node): void {
  const afterRange = document.createRange();
  if (targetNode instanceof HTMLElement && targetNode.tagName === "P") {
    afterRange.selectNodeContents(targetNode);
    afterRange.collapse(true);
  } else {
    afterRange.setStartAfter(targetNode);
    afterRange.collapse(true);
  }
  const sel = window.getSelection();
  if (sel) {
    sel.removeAllRanges();
    sel.addRange(afterRange);
  }
  savedWriterRange = afterRange.cloneRange();
}

function splitHostBlockAtCaret(hostBlock: HTMLElement, range: Range): ChildNode | null {
  const tailRange = document.createRange();
  tailRange.selectNodeContents(hostBlock);
  tailRange.setStart(range.startContainer, range.startOffset);
  const tailFrag = tailRange.extractContents();
  const hasTailContent =
    (tailFrag.textContent ?? "").replace(/\u200B/g, "").trim().length > 0 ||
    Boolean(tailFrag.querySelector("img, svg, [data-wo-field-code]"));
  if (hasTailContent) {
    const tailClone = hostBlock.cloneNode(false) as HTMLElement;
    tailClone.removeAttribute("id");
    tailClone.appendChild(tailFrag);
    hostBlock.after(tailClone);
  }
  const isHostEmpty =
    (hostBlock.textContent ?? "").replace(/\u200B/g, "").trim().length === 0 &&
    !hostBlock.querySelector("img, svg, br, [data-wo-field-code]");
  if (isHostEmpty) {
    const prevNode = hostBlock.previousSibling;
    hostBlock.remove();
    return prevNode;
  }
  return hostBlock;
}

/** 将块级 HTML 安全切分插入到 pageEl 顶层，避免嵌套进 <p> 导致页面视图压平或退化。 */
export function insertBlockHtmlAtActiveCaret(pageEl: HTMLElement, blockHtml: string): HTMLElement | null {
  const range = restoreWriterSelection(pageEl);
  if (!range.collapsed) range.deleteContents();
  const temp = document.createElement("div");
  temp.innerHTML = blockHtml.trim();
  const nodes = Array.from(temp.childNodes);
  if (nodes.length === 0) return null;

  const hostBlock = findDirectChildBlock(pageEl, range.startContainer);
  const anchorAfter: ChildNode | null =
    hostBlock && /^(P|H[1-6]|BLOCKQUOTE)$/i.test(hostBlock.tagName)
      ? splitHostBlockAtCaret(hostBlock, range)
      : hostBlock;

  let lastElem: HTMLElement | null = null;
  let cursorNode: ChildNode | null = anchorAfter;
  for (const item of nodes) {
    if (cursorNode && cursorNode.parentNode === pageEl) cursorNode.after(item);
    else if (!anchorAfter && pageEl.firstChild) pageEl.insertBefore(item, pageEl.firstChild);
    else pageEl.appendChild(item);
    cursorNode = item as ChildNode;
    if (item instanceof HTMLElement) lastElem = item;
  }
  if (cursorNode) focusRangeAfterInsertedNode(cursorNode);
  return lastElem;
}

/** 在当前选区末尾追加内联标记节点（绝不删除用户已选中的正文内容）。 */
export function insertHtmlAfterSelectionWithoutDeleting(pageEl: HTMLElement, htmlSnippet: string): HTMLElement | null {
  const range = restoreWriterSelection(pageEl).cloneRange();
  range.collapse(false);
  const temp = document.createElement("div");
  temp.innerHTML = htmlSnippet.trim();
  const firstElem = temp.firstElementChild as HTMLElement | null;
  const frag = document.createDocumentFragment();
  let lastInserted: Node | null = null;
  while (temp.firstChild) {
    lastInserted = temp.firstChild;
    frag.appendChild(lastInserted);
  }
  range.insertNode(frag);
  if (lastInserted) focusRangeAfterInsertedNode(lastInserted);
  return firstElem;
}

export function insertHtmlAtActiveCaret(pageEl: HTMLElement, htmlSnippet: string): void {
  const probe = document.createElement("div");
  probe.innerHTML = htmlSnippet.trim();
  if (probe.firstElementChild && probe.firstElementChild.matches(TOP_LEVEL_STRUCTURAL_SELECTOR)) {
    insertBlockHtmlAtActiveCaret(pageEl, htmlSnippet);
    return;
  }
  const range = restoreWriterSelection(pageEl);
  range.deleteContents();
  const frag = document.createDocumentFragment();
  let lastInserted: Node | null = null;
  while (probe.firstChild) {
    lastInserted = probe.firstChild;
    frag.appendChild(lastInserted);
  }
  range.insertNode(frag);
  if (lastInserted) focusRangeAfterInsertedNode(lastInserted);
}

export function transformSelectedTextCase(pageEl: HTMLElement, mode: "upper" | "lower" | "toggle"): void {
  const range = restoreWriterSelection(pageEl);
  if (range.collapsed) {
    return;
  }
  const raw = range.toString();
  let converted = raw.toUpperCase();
  if (mode === "lower" || (mode === "toggle" && raw === raw.toUpperCase())) {
    converted = raw.toLowerCase();
  }
  range.deleteContents();
  const textNode = document.createTextNode(converted);
  range.insertNode(textNode);
  const nextRange = document.createRange();
  nextRange.selectNode(textNode);
  const sel = window.getSelection();
  if (sel) {
    sel.removeAllRanges();
    sel.addRange(nextRange);
  }
  savedWriterRange = nextRange.cloneRange();
}

