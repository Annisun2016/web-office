import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { getActiveEditorGranularRole, isActiveEditorReadOnly } from "../docspace/editorWatermarkAndGuards";
import { isEnglishLocale, t } from "../i18n";
import {
  HARD_PARAGRAPH_BREAK_SENTINEL,
  createDefaultFindOptions,
  expandReplacementTokens,
  findMatchSpansInText,
  parseGoToStepInput,
  type FindFormatFilter,
  type GoToTargetKind,
  type WriterFindOptions
} from "./FindReplaceQueryEngine";
import { getSharedWriterClipboard } from "./WriterAdvancedCommands";
import { getDocProtectionSnapshot, getProtectionModeLabel } from "./WriterDocProtectionPane";
import {
  buildFindReplaceDialogPanel,
  type FindDialogTabKey,
  type FindReplacePanelHandle
} from "./WriterFindReplaceDialog";
import { isWriterTrackChangesActive } from "./WriterReviewAndOutlineEngine";
import { getActiveRevisionAuthorName } from "./WriterReviewConfigStore";
import {
  findEnclosingMergeableBlock,
  mergeCrossBlockRangeRemainder,
  pruneEmptyInlineAncestors,
  removeIntermediateNodesBetweenAnchors
} from "./WriterDomRangeReplaceEngine";
import { peekWriterRange, selectNodeAndSaveRange } from "./WriterSelectionEngine";
import {
  FIND_BLOCK_BOUNDARY_TAGS,
  buildReplacementDomFragmentWithHardBreaks,
  hasBlockBoundaryChild,
  linkAdjacentBlockBreakSegments,
  locateDomBoundaryPosition,
  materializeHardParagraphSplitsInDom,
  replaceElementAnchoredRange,
  type DomIndexedSegment
} from "./WriterFindReplaceDomHelper";

interface IndexedPageText {
  combinedText: string;
  segments: DomIndexedSegment[];
}

interface CssHighlightRegistryLike {
  set(name: string, highlightObj: unknown): void;
  delete(name: string): boolean;
}

interface WindowWithCssHighlight {
  Highlight?: new (...ranges: AbstractRange[]) => unknown;
}

export interface WriterNavigationBridge {
  getCursorPageAndLine(): { currentPage: number; totalPages: number; currentLine: number; totalLines: number };
  jumpToPage(oneBasedPage: number): number;
  jumpToLine(oneBasedLine: number): number;
  jumpToSourceNode(node: Node): boolean;
}

export interface WriterFindMatchSnapshot {
  ranges: readonly Range[];
  activeIndex: number;
  shouldScroll: boolean;
}

const HIGHLIGHT_ALL_KEY = "wo-find-all";
const HIGHLIGHT_ACTIVE_KEY = "wo-find-active";
const FALLBACK_OVERLAY_CLASS = "writer-find-fallback-layer";
const ACTIVE_RING_PADDING_PX = 2;
const MAX_AUTO_FILL_SELECTION_LEN = 64;
const BLOCK_BOUNDARY_TAGS = new Set(["P", "H1", "H2", "H3", "H4", "H5", "H6", "LI", "TR", "DIV", "BLOCKQUOTE", "PRE"]);
const ELEMENT_GOTO_SELECTORS: Readonly<Record<string, string>> = {
  section: "[data-wo-section-break], [data-wo-page-break='oddPage'], [data-wo-page-break='evenPage']",
  bookmark: "[data-wo-bookmark], a[name]",
  comment: "[data-wo-comment], .wo-comment-anchor, [data-comment-id], [data-wo-comment-id]",
  footnote: "sup[data-wo-footnote-ref], [data-wo-footnote], sup[data-wo-note-kind='footnote']",
  endnote: "sup[data-wo-endnote-ref], [data-wo-endnote], sup[data-wo-note-kind='endnote']",
  field: "[data-wo-field], [data-wo-field-code]",
  table: "table",
  graphic: "img, svg, [data-wo-shape], [data-wo-chart]",
  equation: "[data-wo-equation], math",
  object: "[data-wo-object-name], [data-wo-shape], [data-wo-chart], table, img",
  heading: "h1, h2, h3, h4, h5, h6, [data-wo-outline-level]"
};

let isFindBarOpen = false;
let isReadingHighlightActive = false;
let findOptions: WriterFindOptions = createDefaultFindOptions();
let activeMatchIndex = 0;
let currentMatchRanges: Range[] = [];
let activePanelHandle: FindReplacePanelHandle | null = null;
let navigationBridge: WriterNavigationBridge | null = null;
let savedScopeSelection: Range | null = null;
let externalTrackChangesGetter: (() => boolean) | null = null;
let trackChangesStateOverride: boolean | null = null;
let trackedReplaceSeq = 1;
const goToCursorByKind = new Map<GoToTargetKind, number>();
const findMatchListeners = new Set<(snapshot: WriterFindMatchSnapshot) => void>();

export function registerWriterTrackChangesStateGetter(getter: (() => boolean) | null): void {
  externalTrackChangesGetter = getter;
}

export function setWriterFindTrackChangesOverride(override: boolean | null): void {
  trackChangesStateOverride = override;
}

export function registerWriterNavigationBridge(bridge: WriterNavigationBridge | null): void {
  navigationBridge = bridge;
}

export function subscribeWriterFindMatches(listener: (snapshot: WriterFindMatchSnapshot) => void): () => void {
  findMatchListeners.add(listener);
  listener(currentFindSnapshot(false));
  return () => findMatchListeners.delete(listener);
}

let currentMatchCaptures: Array<readonly string[] | undefined> = [];
let currentMatchStartOffsets: number[] = [];
let currentMatchedTexts: string[] = [];

function hasActiveSearchCriteria(): boolean {
  return Boolean(findOptions.queryText || hasAnyFormatFilter(findOptions.findFormat));
}

function currentFindSnapshot(shouldScroll: boolean): WriterFindMatchSnapshot {
  const isVisible = isFindBarOpen || isReadingHighlightActive;
  const ranges = isVisible && hasActiveSearchCriteria() ? currentMatchRanges : [];
  return { ranges, activeIndex: activeMatchIndex, shouldScroll };
}

function publishFindMatches(shouldScroll: boolean): void {
  const snapshot = currentFindSnapshot(shouldScroll);
  findMatchListeners.forEach((listener) => listener(snapshot));
}

function getCssHighlightsRegistry(): CssHighlightRegistryLike | null {
  if (typeof CSS === "undefined" || !("highlights" in CSS)) return null;
  return (CSS as unknown as { highlights: CssHighlightRegistryLike }).highlights;
}

const DOM_TEXT_NODE = 3;
const DOM_ELEMENT_NODE = 1;
const PROTECTED_REGION_ATTRS = [
  "data-wo-protected",
  "data-wo-region-locked",
  "data-wo-locked",
  "data-wo-protected-region"
] as const;
const READONLY_CC_ATTRS = [
  "data-wo-lock-edit",
  "data-wo-cc-readonly",
  "data-wo-readonly",
  "data-wo-cc-group"
] as const;

function readElementAttrSafe(element: HTMLElement, attrName: string): string {
  if (typeof element.getAttribute === "function") {
    const raw = element.getAttribute(attrName);
    if (raw !== null && raw !== undefined) return raw;
  }
  const camelKey = attrName.startsWith("data-")
    ? attrName.slice(5).replace(/-([a-z])/g, (_all, letter: string) => letter.toUpperCase())
    : "";
  return camelKey ? (element.dataset?.[camelKey] ?? "") : "";
}

function isTruthyFlagValue(rawVal: string): boolean {
  const low = rawVal.trim().toLowerCase();
  return low === "1" || low === "true";
}

function isDeletedRevisionElement(element: HTMLElement): boolean {
  if (element.classList?.contains("wo-rev-del")) return true;
  if ((element.tagName ?? "").toUpperCase() !== "DEL") return false;
  return Boolean(
    readElementAttrSafe(element, "data-rev-id") ||
      readElementAttrSafe(element, "data-rev-author") ||
      readElementAttrSafe(element, "data-rev-date") ||
      readElementAttrSafe(element, "data-rev-time")
  );
}

function isProtectedOrReadonlyElement(element: HTMLElement, rootEl: HTMLElement): boolean {
  if (element !== rootEl) {
    const ceAttr = readElementAttrSafe(element, "contenteditable").toLowerCase();
    if (ceAttr === "false" || element.contentEditable === "false") return true;
  }
  if (element.classList?.contains("wo-protected-region") || element.classList?.contains("wo-locked-region")) {
    return true;
  }
  if (readElementAttrSafe(element, "data-wo-unlocked") !== "1") {
    if (PROTECTED_REGION_ATTRS.some((attr) => isTruthyFlagValue(readElementAttrSafe(element, attr)))) return true;
  }
  if (READONLY_CC_ATTRS.some((attr) => isTruthyFlagValue(readElementAttrSafe(element, attr)))) return true;
  const ccLock = readElementAttrSafe(element, "data-wo-cc-lock");
  return ccLock === "sdtContentLocked" || ccLock === "contentLocked";
}

function hasActivePermExceptionProtection(rootEl: HTMLElement): boolean {
  if (typeof rootEl.querySelector !== "function") return false;
  const metaEl = rootEl.querySelector<HTMLElement>(".wo-protection-meta");
  if (!metaEl) return false;
  const enforced = readElementAttrSafe(metaEl, "data-wo-protection-enforced");
  const editMode = readElementAttrSafe(metaEl, "data-wo-doc-protection");
  if (enforced === "0" || enforced === "false" || editMode === "trackedChanges") return false;
  return rootEl.querySelector("[data-wo-perm-start]") !== null;
}

function shouldSkipIndexedSubtree(element: HTMLElement, rootEl: HTMLElement): boolean {
  if (isTruthyFlagValue(readElementAttrSafe(element, "data-wo-find-ignore"))) return true;
  if (isTruthyFlagValue(readElementAttrSafe(element, "data-wo-watermark"))) return true;
  if (element.classList?.contains("wo-protection-meta") || element.classList?.contains("wo-notes-config-meta")) {
    return true;
  }
  if (isDeletedRevisionElement(element)) return true;
  return isProtectedOrReadonlyElement(element, rootEl);
}

function tryUpdatePermExceptionRange(element: HTMLElement, openPermIds: Set<string>): boolean {
  const permStartId = readElementAttrSafe(element, "data-wo-perm-start");
  if (permStartId && !isTruthyFlagValue(readElementAttrSafe(element, "data-wo-perm-locked"))) {
    openPermIds.add(permStartId);
    return true;
  }
  const permEndId = readElementAttrSafe(element, "data-wo-perm-end");
  if (permEndId) {
    openPermIds.delete(permEndId);
    return true;
  }
  return false;
}

function appendIndexedTextOrBrSegment(
  segments: DomIndexedSegment[],
  textChunks: string[],
  anchorNode: Text,
  chunk: string,
  boundaryKind: "text" | "br" | "blockBreak",
  extra?: { brEl?: HTMLElement; blockEl?: HTMLElement }
): void {
  const startOffset = textChunks.reduce((sum, part) => sum + part.length, 0);
  segments.push({ node: anchorNode, startOffset, endOffset: startOffset + chunk.length, boundaryKind, ...extra });
  textChunks.push(chunk);
}

export function buildIndexedDomText(rootEl: HTMLElement): IndexedPageText {
  const segments: DomIndexedSegment[] = [];
  const textChunks: string[] = [];
  const enforcePermExceptions = hasActivePermExceptionProtection(rootEl);
  const openPermIds = new Set<string>();
  const emptyAnchorText = document.createTextNode("");
  const walkDomNode = (currentNode: Node): void => {
    if (currentNode.nodeType === DOM_TEXT_NODE) {
      if (enforcePermExceptions && openPermIds.size === 0) return;
      const textNode = currentNode as Text;
      const nodeVal = textNode.nodeValue ?? textNode.data ?? "";
      if (nodeVal.length > 0) appendIndexedTextOrBrSegment(segments, textChunks, textNode, nodeVal, "text");
      return;
    }
    if (currentNode.nodeType !== DOM_ELEMENT_NODE) return;
    const element = currentNode as HTMLElement;
    if (tryUpdatePermExceptionRange(element, openPermIds) || shouldSkipIndexedSubtree(element, rootEl)) return;
    const upperTag = (element.tagName ?? "").toUpperCase();
    if (upperTag === "BR") {
      if ((element.parentNode?.childNodes.length ?? 0) > 1) {
        appendIndexedTextOrBrSegment(segments, textChunks, emptyAnchorText, "\n", "br", { brEl: element });
      }
      return;
    }
    Array.from(element.childNodes ?? []).forEach(walkDomNode);
    if (element !== rootEl && FIND_BLOCK_BOUNDARY_TAGS.has(upperTag) && !hasBlockBoundaryChild(element)) {
      appendIndexedTextOrBrSegment(segments, textChunks, emptyAnchorText, "\n", "blockBreak", { blockEl: element });
    }
  };
  walkDomNode(rootEl);
  linkAdjacentBlockBreakSegments(segments);
  return { combinedText: textChunks.join(""), segments };
}

function doesRangeMatchFormat(range: Range, filter: FindFormatFilter): boolean {
  if (!filter.isBold && !filter.isItalic && !filter.isUnderline && !filter.isHighlight) return true;
  const startEl = range.startContainer instanceof HTMLElement ? range.startContainer : range.startContainer.parentElement;
  if (!startEl) return false;
  const cs = window.getComputedStyle(startEl);
  const weightNum = Number.parseInt(cs.fontWeight, 10);
  if (filter.isBold && !(cs.fontWeight === "bold" || weightNum >= 600 || Boolean(startEl.closest("b, strong")))) return false;
  if (filter.isItalic && !(cs.fontStyle === "italic" || Boolean(startEl.closest("i, em")))) return false;
  if (filter.isUnderline && !cs.textDecorationLine.includes("underline")) return false;
  if (filter.isHighlight && (cs.backgroundColor === "transparent" || cs.backgroundColor === "rgba(0, 0, 0, 0)")) return false;
  return true;
}

function hasAnyFormatFilter(fmt: WriterFindOptions["findFormat"]): boolean {
  return Boolean(fmt.isBold || fmt.isItalic || fmt.isUnderline || fmt.isHighlight);
}

function collectPureFormatRanges(pageEl: HTMLElement): { ranges: Range[]; startOffsets: number[] } {
  const { segments } = buildIndexedDomText(pageEl);
  const ranges: Range[] = [];
  const startOffsets: number[] = [];
  for (const seg of segments) {
    if (!seg.node.nodeValue || seg.node.nodeValue.trim() === "") continue;
    const rng = document.createRange();
    rng.selectNodeContents(seg.node);
    if (doesRangeMatchFormat(rng, findOptions.findFormat)) {
      ranges.push(rng);
      startOffsets.push(seg.startOffset);
    }
  }
  return { ranges, startOffsets };
}

function resolveSearchRootElement(pageEl: HTMLElement): HTMLElement {
  if (findOptions.scope === "headerFooter") {
    const hfHost = document.querySelector<HTMLElement>(".wo-typo-header, .wo-typo-footer, [data-wo-header-footer='1']");
    if (hfHost) return hfHost;
  }
  return pageEl;
}

function collectMatchRangesInPage(pageEl: HTMLElement): Range[] {
  currentMatchCaptures = [];
  currentMatchStartOffsets = [];
  currentMatchedTexts = [];
  const searchRoot = resolveSearchRootElement(pageEl);
  if (!findOptions.queryText) {
    if (!hasAnyFormatFilter(findOptions.findFormat)) return [];
    const pureHits = collectPureFormatRanges(searchRoot);
    currentMatchCaptures = pureHits.ranges.map(() => undefined);
    currentMatchStartOffsets = pureHits.startOffsets;
    currentMatchedTexts = pureHits.ranges.map((rng) => rng.toString());
    return pureHits.ranges;
  }
  const { combinedText, segments } = buildIndexedDomText(searchRoot);
  if (segments.length === 0) return [];
  const spans = findMatchSpansInText(combinedText, findOptions);
  const ranges: Range[] = [];
  for (const span of spans) {
    const startAnchor = locateDomBoundaryPosition(segments, span.start, false);
    const endAnchor = locateDomBoundaryPosition(segments, span.end, true);
    if (!startAnchor || !endAnchor) continue;
    const range = document.createRange();
    range.setStart(startAnchor.container, startAnchor.offset);
    range.setEnd(endAnchor.container, endAnchor.offset);
    if (findOptions.scope === "selection" && savedScopeSelection) {
      try {
        const afterStart = savedScopeSelection.compareBoundaryPoints(Range.START_TO_START, range) <= 0;
        const beforeEnd = savedScopeSelection.compareBoundaryPoints(Range.END_TO_END, range) >= 0;
        if (!afterStart || !beforeEnd) continue;
      } catch (cmpErr: unknown) {
        if (cmpErr instanceof Error && !savedScopeSelection.intersectsNode(range.startContainer)) continue;
      }
    }
    if (doesRangeMatchFormat(range, findOptions.findFormat)) {
      ranges.push(range);
      currentMatchCaptures.push(span.captures);
      currentMatchStartOffsets.push(span.start);
      currentMatchedTexts.push(span.matchedText);
    }
  }
  return ranges;
}

export function clearWriterFindHighlights(viewportEl?: HTMLElement | null): void {
  const registry = getCssHighlightsRegistry();
  if (registry) {
    registry.delete(HIGHLIGHT_ALL_KEY);
    registry.delete(HIGHLIGHT_ACTIVE_KEY);
  }
  const rootScope = viewportEl ?? document;
  rootScope.querySelectorAll(`.${FALLBACK_OVERLAY_CLASS}`).forEach((node) => node.remove());
}

function appendRectBoxesForRange(
  layerEl: HTMLElement,
  targetRange: Range,
  hostEl: HTMLElement,
  hostRect: DOMRect,
  boxClassName: string,
  paddingPx: number
): void {
  Array.from(targetRange.getClientRects()).forEach((clientRect) => {
    const markBox = document.createElement("div");
    markBox.className = boxClassName;
    markBox.style.top = `${clientRect.top - hostRect.top + hostEl.scrollTop - paddingPx}px`;
    markBox.style.left = `${clientRect.left - hostRect.left + hostEl.scrollLeft - paddingPx}px`;
    markBox.style.width = `${clientRect.width + paddingPx * 2}px`;
    markBox.style.height = `${clientRect.height + paddingPx * 2}px`;
    layerEl.appendChild(markBox);
  });
}

function renderActiveMatchOutlineOverlay(pageEl: HTMLElement, activeRange: Range | undefined): void {
  const hostEl = pageEl.parentElement;
  if (!hostEl) return;
  hostEl.querySelectorAll(`.${FALLBACK_OVERLAY_CLASS}`).forEach((node) => node.remove());
  if (!activeRange || pageEl.classList.contains("wo-typo-source")) return;
  const hostRect = hostEl.getBoundingClientRect();
  const overlayLayer = Object.assign(document.createElement("div"), { className: FALLBACK_OVERLAY_CLASS });
  overlayLayer.dataset.woFindIgnore = "1";
  const hasNativeHighlight = Boolean(getCssHighlightsRegistry() && (window as unknown as WindowWithCssHighlight).Highlight);
  if (!hasNativeHighlight) {
    currentMatchRanges.forEach((matchRange) => appendRectBoxesForRange(overlayLayer, matchRange, hostEl, hostRect, "writer-find-rect-mark", 0));
  }
  appendRectBoxesForRange(overlayLayer, activeRange, hostEl, hostRect, "writer-find-active-ring", ACTIVE_RING_PADDING_PX);
  hostEl.appendChild(overlayLayer);
}

function applyHighlightsAndScrollToActive(pageEl: HTMLElement, shouldScroll: boolean): void {
  clearWriterFindHighlights(pageEl.parentElement);
  if (currentMatchRanges.length === 0) return;
  const totalCount = currentMatchRanges.length;
  activeMatchIndex = ((activeMatchIndex % totalCount) + totalCount) % totalCount;
  const activeRange = currentMatchRanges[activeMatchIndex];
  const registry = getCssHighlightsRegistry();
  const HighlightCtor = (window as unknown as WindowWithCssHighlight).Highlight;
  if (registry && HighlightCtor) {
    const inactiveRanges = currentMatchRanges.filter((_range, idx) => idx !== activeMatchIndex);
    if (inactiveRanges.length > 0) registry.set(HIGHLIGHT_ALL_KEY, new HighlightCtor(...inactiveRanges));
    registry.set(HIGHLIGHT_ACTIVE_KEY, new HighlightCtor(activeRange));
  }
  if (shouldScroll) {
    const containerNode = activeRange.startContainer;
    const scrollTarget = containerNode.nodeType === DOM_ELEMENT_NODE ? (containerNode as HTMLElement) : containerNode.parentElement;
    scrollTarget?.scrollIntoView({ block: "center", behavior: "smooth" });
  }
  renderActiveMatchOutlineOverlay(pageEl, activeRange);
  publishFindMatches(shouldScroll);
}

function refreshSearchMatches(pageEl: HTMLElement, shouldScroll: boolean): void {
  if (!hasActiveSearchCriteria()) {
    currentMatchRanges = [];
    currentMatchCaptures = [];
    clearWriterFindHighlights(pageEl.parentElement);
    activePanelHandle?.setBadgeText(t("writer.findReplace.idleBadge"), "writer-find-count-badge");
    publishFindMatches(false);
    return;
  }
  currentMatchRanges = collectMatchRangesInPage(pageEl);
  if (currentMatchRanges.length === 0) {
    clearWriterFindHighlights(pageEl.parentElement);
    activePanelHandle?.setBadgeText(t("writer.findReplace.noMatchBadge"), "writer-find-count-badge empty");
    publishFindMatches(false);
    return;
  }
  if (activeMatchIndex >= currentMatchRanges.length) activeMatchIndex = 0;
  applyHighlightsAndScrollToActive(pageEl, shouldScroll);
  activePanelHandle?.setBadgeText(
    t("writer.findReplace.matchCountBadge", { current: activeMatchIndex + 1, total: currentMatchRanges.length }),
    "writer-find-count-badge matched"
  );
}

function createFormattedTextRunNode(segmentText: string, replaceFmt: FindFormatFilter): Node {
  const textNode = document.createTextNode(segmentText);
  if (!replaceFmt.isBold && !replaceFmt.isItalic && !replaceFmt.isUnderline && !replaceFmt.isHighlight) {
    return textNode;
  }
  const span = document.createElement("span");
  if (replaceFmt.isBold) span.style.fontWeight = "700";
  if (replaceFmt.isItalic) span.style.fontStyle = "italic";
  if (replaceFmt.isUnderline) span.style.textDecoration = "underline";
  if (replaceFmt.isHighlight) span.style.backgroundColor = "#ffec3d";
  span.appendChild(textNode);
  return span;
}

function buildReplacementDomFragment(
  expandedText: string,
  replaceFmt: FindFormatFilter,
  allowBlockSplit = false
): DocumentFragment {
  return buildReplacementDomFragmentWithHardBreaks(
    expandedText,
    replaceFmt,
    createFormattedTextRunNode,
    allowBlockSplit
  );
}

function isReplaceTrackChangesEnabled(pageEl: HTMLElement): boolean {
  if (trackChangesStateOverride !== null) return trackChangesStateOverride;
  if (externalTrackChangesGetter?.() || isWriterTrackChangesActive()) return true;
  const protMode = readElementAttrSafe(pageEl, "data-wo-protected-mode");
  if (protMode === "trackedChanges") return true;
  return isTruthyFlagValue(readElementAttrSafe(pageEl, "data-wo-track-changes"));
}

function isFindReplaceMutationBlocked(): boolean {
  if (isActiveEditorReadOnly() || getActiveEditorGranularRole() !== "full_edit") {
    showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
    return true;
  }
  const protSnap = getDocProtectionSnapshot();
  if (protSnap.isEnforced && protSnap.isEditingLimited && protSnap.mode !== "trackedChanges") {
    showCommandExecutionToast(t("writer.protectionPane.blockedToast", { mode: getProtectionModeLabel(protSnap.mode) }));
    return true;
  }
  return false;
}

function buildTrackedReplaceFragment(
  deletedText: string,
  expandedText: string,
  replaceFmt: FindFormatFilter
): DocumentFragment {
  const frag = document.createDocumentFragment();
  const nowDate = new Date();
  const isoDate = nowDate.toISOString().replace(/\.\d{3}Z$/, "Z");
  const localeTag = isEnglishLocale() ? "en-US" : "zh-CN";
  const shortTime = nowDate.toLocaleTimeString(localeTag, { hour: "2-digit", minute: "2-digit" });
  const author = getActiveRevisionAuthorName();
  const seqId = trackedReplaceSeq++;
  const baseId = `rev-fr-${nowDate.getTime()}-${seqId}`;
  if (deletedText.length > 0) {
    const delEl = document.createElement("del");
    delEl.className = "wo-rev-del";
    delEl.dataset.revId = `${baseId}-del`;
    delEl.dataset.revAuthor = author;
    delEl.dataset.revDate = isoDate;
    delEl.dataset.revTime = shortTime;
    delEl.appendChild(document.createTextNode(deletedText));
    frag.appendChild(delEl);
  }
  if (expandedText.length > 0) {
    const insEl = document.createElement("ins");
    insEl.className = "wo-rev-ins";
    insEl.dataset.revId = `${baseId}-ins`;
    insEl.dataset.revAuthor = author;
    insEl.dataset.revDate = isoDate;
    insEl.dataset.revTime = shortTime;
    insEl.appendChild(buildReplacementDomFragment(expandedText, replaceFmt));
    frag.appendChild(insEl);
  }
  return frag;
}

function insertFragmentSplittingAncestorIns(parent: Node, refNode: Node | null, frag: DocumentFragment): void {
  const hostEl = parent.nodeType === DOM_ELEMENT_NODE ? (parent as HTMLElement) : parent.parentElement;
  const enclosingIns = typeof hostEl?.closest === "function" ? hostEl.closest<HTMLElement>("ins.wo-rev-ins") : null;
  if (!enclosingIns || !enclosingIns.parentNode || enclosingIns !== parent) {
    parent.insertBefore(frag, refNode);
    return;
  }
  const trailingNodes: Node[] = [];
  for (let cur = refNode; cur !== null; ) {
    const nextSib = cur.nextSibling;
    trailingNodes.push(cur);
    cur = nextSib;
  }
  let outerRef: Node | null = enclosingIns.nextSibling;
  if (trailingNodes.length > 0) {
    const tailIns = enclosingIns.cloneNode(false) as HTMLElement;
    tailIns.dataset.revId = `${enclosingIns.dataset.revId ?? "rev"}-tail-${trackedReplaceSeq++}`;
    trailingNodes.forEach((trailingItem) => tailIns.appendChild(trailingItem));
    if ((tailIns.textContent ?? "").length > 0) {
      enclosingIns.parentNode.insertBefore(tailIns, outerRef);
      outerRef = tailIns;
    }
  }
  enclosingIns.parentNode.insertBefore(frag, outerRef);
  if ((enclosingIns.textContent ?? "").length === 0) enclosingIns.remove();
}

function replaceWithinSingleTextNode(
  textNode: Text,
  startOff: number,
  endOff: number,
  frag: DocumentFragment,
  isTracked: boolean
): Text | null {
  const parent = textNode.parentNode;
  if (!parent) return null;
  const tailNode = endOff < textNode.data.length ? textNode.splitText(endOff) : null;
  textNode.deleteData(startOff, endOff - startOff);
  const refNode = tailNode ?? textNode.nextSibling;
  if (isTracked) insertFragmentSplittingAncestorIns(parent, refNode, frag);
  else parent.insertBefore(frag, refNode);
  return textNode.data.length === 0 ? textNode : null;
}

function collectIntersectingTextNodes(rootContainer: Node, range: Range): Text[] {
  const touched: Text[] = [];
  const visit = (curNode: Node): void => {
    if (curNode.nodeType === DOM_TEXT_NODE) {
      if (range.intersectsNode(curNode)) touched.push(curNode as Text);
      return;
    }
    Array.from(curNode.childNodes ?? []).forEach(visit);
  };
  visit(rootContainer);
  return touched;
}

function trimTouchedMiddleAndTail(
  touched: readonly Text[],
  range: Range,
  commonRoot: Node,
  lastParent: Node | null,
  isTracked: boolean
): void {
  const firstNode = touched[0]!;
  const lastNode = touched[touched.length - 1]!;
  for (let i = 1; i < touched.length - 1; i += 1) {
    const midParent = touched[i]!.parentNode;
    touched[i]!.remove();
    if (!isTracked) pruneEmptyInlineAncestors(midParent, commonRoot);
  }
  if (lastNode !== firstNode) {
    const endOff = lastNode === range.endContainer ? range.endOffset : lastNode.data.length;
    lastNode.deleteData(0, endOff);
    if (lastNode.data.length === 0) {
      lastNode.remove();
      if (!isTracked) pruneEmptyInlineAncestors(lastParent, commonRoot);
    }
  }
}

function finalizeUntrackedRangeCleanup(
  commonRoot: Node,
  firstNode: Text,
  firstParent: Node | null,
  lastParent: Node | null,
  voidParents: readonly Node[]
): void {
  for (const voidParent of voidParents) pruneEmptyInlineAncestors(voidParent, commonRoot);
  if (firstNode.data.length === 0) {
    const curFirstParent = firstNode.parentNode;
    firstNode.remove();
    pruneEmptyInlineAncestors(curFirstParent, commonRoot);
  }
  mergeCrossBlockRangeRemainder(commonRoot, firstParent, lastParent);
}

function insertReplacementAfterFirstText(firstNode: Text, frag: DocumentFragment, isTracked: boolean): Text | null {
  const softBrGuard = !isTracked ? document.createTextNode("") : null;
  if (!firstNode.parentNode) return softBrGuard;
  if (isTracked) {
    insertFragmentSplittingAncestorIns(firstNode.parentNode, firstNode.nextSibling, frag);
    return null;
  }
  const refSib = firstNode.nextSibling;
  firstNode.parentNode.insertBefore(frag, refSib);
  if (softBrGuard) firstNode.parentNode.insertBefore(softBrGuard, refSib);
  return softBrGuard;
}

function replaceSingleRangePreservingStyle(
  range: Range,
  expandedText: string,
  replaceFmt: FindFormatFilter,
  isTracked = false,
  matchedFallbackText?: string
): Text | null {
  const deletedText = isTracked ? (matchedFallbackText ?? range.toString()) : "";
  const frag = isTracked
    ? buildTrackedReplaceFragment(deletedText, expandedText, replaceFmt)
    : buildReplacementDomFragment(expandedText, replaceFmt, true);
  if (range.startContainer === range.endContainer && range.startContainer.nodeType === DOM_TEXT_NODE) {
    return replaceWithinSingleTextNode(range.startContainer as Text, range.startOffset, range.endOffset, frag, isTracked);
  }
  if (range.startContainer.nodeType !== DOM_TEXT_NODE || range.endContainer.nodeType !== DOM_TEXT_NODE) {
    replaceElementAnchoredRange(range, frag, isTracked);
    return null;
  }
  const commonRoot = range.commonAncestorContainer;
  const touched = collectIntersectingTextNodes(commonRoot, range);
  if (touched.length === 0) {
    replaceElementAnchoredRange(range, frag, isTracked);
    return null;
  }
  const firstNode = touched[0]!;
  const lastNode = touched[touched.length - 1]!;
  const startBlock = findEnclosingMergeableBlock(firstNode, commonRoot);
  const endBlock = findEnclosingMergeableBlock(lastNode, commonRoot);
  const voidParents = !isTracked ? removeIntermediateNodesBetweenAnchors(commonRoot, firstNode, lastNode) : [];
  const startOff = firstNode === range.startContainer ? range.startOffset : 0;
  trimTouchedMiddleAndTail(touched, range, commonRoot, lastNode.parentNode, isTracked);
  firstNode.deleteData(startOff, firstNode.data.length - startOff);
  const softBrGuard = insertReplacementAfterFirstText(firstNode, frag, isTracked);
  if (!isTracked) {
    finalizeUntrackedRangeCleanup(commonRoot, firstNode, startBlock, endBlock, voidParents);
    softBrGuard?.remove();
    return null;
  }
  return firstNode.data.length === 0 ? firstNode : null;
}

function cleanupEmptyAnchorTextNodes(emptyNodes: readonly (Text | null)[]): void {
  for (const emptyText of emptyNodes) {
    if (emptyText && emptyText.data.length === 0 && emptyText.parentNode) {
      const parentEl = emptyText.parentElement;
      emptyText.remove();
      if (parentEl && BLOCK_BOUNDARY_TAGS.has((parentEl.tagName ?? "").toUpperCase()) && parentEl.childNodes.length === 0) {
        parentEl.appendChild(document.createElement("br"));
      }
    }
  }
}

function replaceSingleActiveMatch(pageEl: HTMLElement, onMutated: () => void, onBeforeMutate?: () => void): void {
  if (isFindReplaceMutationBlocked()) return;
  if (currentMatchRanges.length === 0) {
    showCommandExecutionToast(t("writer.findReplace.noMatchToReplace"));
    return;
  }
  onBeforeMutate?.();
  const isTracked = isReplaceTrackChangesEnabled(pageEl);
  const targetRange = currentMatchRanges[activeMatchIndex]!;
  const matchedStr = currentMatchedTexts[activeMatchIndex] ?? targetRange.toString();
  const matchStartOffset = currentMatchStartOffsets[activeMatchIndex] ?? 0;
  const captures = findOptions.isUseWildcards ? currentMatchCaptures[activeMatchIndex] : undefined;
  const expanded = expandReplacementTokens(findOptions.replaceText, matchedStr, getSharedWriterClipboard().text, captures, {
    hardBreakSentinel: HARD_PARAGRAPH_BREAK_SENTINEL
  });
  const normalizedExpanded = expanded.replace(/\r\n/g, "\n");
  const logicalLength = normalizedExpanded.split(HARD_PARAGRAPH_BREAK_SENTINEL).join("\n").length;
  const replacedEndOffset = matchStartOffset + logicalLength;
  const maybeEmptyNode = replaceSingleRangePreservingStyle(
    targetRange,
    normalizedExpanded,
    findOptions.replaceFormat,
    isTracked,
    matchedStr
  );
  cleanupEmptyAnchorTextNodes([maybeEmptyNode]);
  if (!isTracked) materializeHardParagraphSplitsInDom(resolveSearchRootElement(pageEl));
  onMutated();
  currentMatchRanges = collectMatchRangesInPage(pageEl);
  if (currentMatchRanges.length > 0) {
    const nextIdx = currentMatchStartOffsets.findIndex((startOffset) => startOffset >= replacedEndOffset);
    activeMatchIndex = nextIdx >= 0 ? nextIdx : 0;
  } else {
    activeMatchIndex = 0;
  }
  refreshSearchMatches(pageEl, true);
}

function replaceAllMatchesSafely(pageEl: HTMLElement, onMutated: () => void, onBeforeMutate?: () => void): void {
  if (isFindReplaceMutationBlocked()) return;
  const matchRanges = collectMatchRangesInPage(pageEl);
  if (matchRanges.length === 0) {
    showCommandExecutionToast(t("writer.findReplace.noMatchToReplace"));
    return;
  }
  onBeforeMutate?.();
  const isTracked = isReplaceTrackChangesEnabled(pageEl);
  const clipPlain = getSharedWriterClipboard().text;
  const capturesSnapshot = [...currentMatchCaptures];
  const matchedTextsSnapshot = [...currentMatchedTexts];
  const emptyNodes: Array<Text | null> = [];
  for (let i = matchRanges.length - 1; i >= 0; i -= 1) {
    const captures = findOptions.isUseWildcards ? capturesSnapshot[i] : undefined;
    const matchedStr = matchedTextsSnapshot[i] ?? matchRanges[i]!.toString();
    const expanded = expandReplacementTokens(findOptions.replaceText, matchedStr, clipPlain, captures, {
      hardBreakSentinel: HARD_PARAGRAPH_BREAK_SENTINEL
    });
    emptyNodes.push(
      replaceSingleRangePreservingStyle(matchRanges[i]!, expanded, findOptions.replaceFormat, isTracked, matchedStr)
    );
  }
  cleanupEmptyAnchorTextNodes(emptyNodes);
  if (!isTracked) materializeHardParagraphSplitsInDom(resolveSearchRootElement(pageEl));
  onMutated();
  refreshSearchMatches(pageEl, false);
  showCommandExecutionToast(t("writer.findReplace.replacedAllBanner", { count: matchRanges.length }));
}

function jumpToElementTarget(pageEl: HTMLElement, kind: GoToTargetKind, cmd: ReturnType<typeof parseGoToStepInput>): void {
  const selector = ELEMENT_GOTO_SELECTORS[kind] ?? ELEMENT_GOTO_SELECTORS.heading;
  const nodes = Array.from(pageEl.querySelectorAll<HTMLElement>(selector));
  if (nodes.length === 0) {
    showCommandExecutionToast(t("writer.findReplace.gotoNotFoundToast"));
    return;
  }
  let targetEl: HTMLElement | undefined;
  if (cmd.kind === "named") {
    targetEl = nodes.find((el) => (el.dataset.woBookmark ?? el.textContent ?? "").includes(cmd.name));
  } else {
    const curIdx = goToCursorByKind.get(kind) ?? 0;
    const rawIdx = cmd.kind === "relative" ? curIdx + cmd.delta : cmd.index - 1;
    const clampedIdx = ((rawIdx % nodes.length) + nodes.length) % nodes.length;
    goToCursorByKind.set(kind, clampedIdx);
    targetEl = nodes[clampedIdx];
  }
  if (!targetEl) { showCommandExecutionToast(t("writer.findReplace.gotoNotFoundToast")); return; }
  if (!navigationBridge?.jumpToSourceNode(targetEl)) {
    selectNodeAndSaveRange(targetEl);
    targetEl.scrollIntoView({ block: "center" });
  }
}

function executeGoToAction(pageEl: HTMLElement, kind: GoToTargetKind, rawVal: string, direction: -1 | 0 | 1): void {
  const cmd = parseGoToStepInput(rawVal, direction);
  if (kind === "page") {
    const info = navigationBridge?.getCursorPageAndLine() ?? { currentPage: 1, totalPages: 1, currentLine: 1, totalLines: 1 };
    const nextPg = cmd.kind === "relative" ? info.currentPage + cmd.delta : cmd.kind === "absolute" ? cmd.index : 1;
    const clamped = Math.max(1, Math.min(info.totalPages, nextPg));
    if (navigationBridge) navigationBridge.jumpToPage(clamped);
    else pageEl.scrollIntoView({ block: clamped > 1 ? "end" : "start" });
    showCommandExecutionToast(t("writer.findReplace.gotoMovedPageToast", { page: clamped }));
    return;
  }
  if (kind === "line") {
    const info = navigationBridge?.getCursorPageAndLine() ?? { currentPage: 1, totalPages: 1, currentLine: 1, totalLines: 1 };
    const nextLine = cmd.kind === "relative" ? info.currentLine + cmd.delta : cmd.kind === "absolute" ? cmd.index : 1;
    const moved = navigationBridge ? navigationBridge.jumpToLine(nextLine) : nextLine;
    showCommandExecutionToast(t("writer.findReplace.gotoMovedLineToast", { line: moved }));
    return;
  }
  jumpToElementTarget(pageEl, kind, cmd);
}

export function openWriterFindBarAndFocus(pageEl: HTMLElement, mode: boolean | FindDialogTabKey = false): void {
  const tabKey: FindDialogTabKey = typeof mode === "string" ? mode : mode ? "replace" : "find";
  isFindBarOpen = true;
  if (!activePanelHandle) return;
  activePanelHandle.root.style.display = "flex";
  activePanelHandle.setActiveTab(tabKey);
  const selRange = peekWriterRange(pageEl);
  savedScopeSelection = selRange && !selRange.collapsed ? selRange.cloneRange() : null;
  const rawSel = selRange && !selRange.collapsed ? selRange.toString().trim() : "";
  if (rawSel && rawSel.length <= MAX_AUTO_FILL_SELECTION_LEN && !rawSel.includes("\n")) {
    findOptions.queryText = rawSel;
  }
  activePanelHandle.syncFromOptions();
  refreshSearchMatches(pageEl, true);
  activePanelHandle.focusInputForTab(tabKey);
}

function resetTransientFindCriteria(): void {
  findOptions.queryText = "";
  delete findOptions.findFormat.isBold;
  delete findOptions.findFormat.isItalic;
  delete findOptions.findFormat.isUnderline;
  delete findOptions.findFormat.isHighlight;
  delete findOptions.replaceFormat.isBold;
  delete findOptions.replaceFormat.isItalic;
  delete findOptions.replaceFormat.isUnderline;
  delete findOptions.replaceFormat.isHighlight;
}

export function buildWriterFindReplacePanel(
  pageEl: HTMLElement,
  onContentChange: (nextHtml: string, charCount: number) => void,
  onBeforeMutate?: () => void
): HTMLElement {
  const notifyMutated = (): void => onContentChange(pageEl.innerHTML, (pageEl.innerText || "").length);
  const closeDialog = (): void => {
    isFindBarOpen = false;
    if (activePanelHandle) activePanelHandle.root.style.display = "none";
    if (!isReadingHighlightActive) {
      resetTransientFindCriteria();
      activePanelHandle?.syncFromOptions();
      clearWriterFindHighlights(pageEl.parentElement);
      publishFindMatches(false);
    }
  };
  activePanelHandle = buildFindReplaceDialogPanel({
    options: findOptions,
    onQueryChanged: (qText) => { findOptions.queryText = qText; activeMatchIndex = 0; refreshSearchMatches(pageEl, true); },
    onReplaceChanged: (rText) => { findOptions.replaceText = rText; },
    onOptionsChanged: () => { activeMatchIndex = 0; refreshSearchMatches(pageEl, true); },
    onFindStep: (delta) => {
      if (currentMatchRanges.length === 0) { refreshSearchMatches(pageEl, true); return; }
      const effectiveDelta = findOptions.direction === "up" ? -delta : delta;
      activeMatchIndex += effectiveDelta;
      applyHighlightsAndScrollToActive(pageEl, true);
      activePanelHandle?.setBadgeText(t("writer.findReplace.matchCountBadge", { current: activeMatchIndex + 1, total: currentMatchRanges.length }), "writer-find-count-badge matched");
    },
    onReplaceOne: () => replaceSingleActiveMatch(pageEl, notifyMutated, onBeforeMutate),
    onReplaceAll: () => replaceAllMatchesSafely(pageEl, notifyMutated, onBeforeMutate),
    onHighlightAll: (shouldClear) => {
      isReadingHighlightActive = !shouldClear;
      if (shouldClear) { clearWriterFindHighlights(pageEl.parentElement); publishFindMatches(false); }
      else refreshSearchMatches(pageEl, true);
    },
    onExecuteGoTo: (kind, rawVal, dir) => executeGoToAction(pageEl, kind, rawVal, dir),
    onClose: closeDialog
  });
  activePanelHandle.root.style.display = isFindBarOpen ? "flex" : "none";
  if (isFindBarOpen && hasActiveSearchCriteria()) window.setTimeout(() => refreshSearchMatches(pageEl, false), 0);
  return activePanelHandle.root;
}

export function refreshActiveWriterSearchIfOpen(pageEl: HTMLElement): void {
  if ((isFindBarOpen || isReadingHighlightActive) && hasActiveSearchCriteria()) refreshSearchMatches(pageEl, false);
}
