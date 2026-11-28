import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import {
  checkActiveEditorCommandAllowed,
  registerForceTrackChangesHook
} from "../docspace/editorWatermarkAndGuards";
import { isEnglishLocale, t } from "../i18n";
import {
  getActiveRevisionAuthorName,
  getBalloonTitleConfig,
  getReviewFilterState,
  getTrackChangesStyleConfig,
  isRevisionNodeMatchingFilter,
  jumpToWriterSourceNode,
  registerWriterSourceNodeJumpHandler,
  syncTrackChangesDynamicStyles
} from "./WriterReviewConfigStore";
import {
  bindCommentAnchorInteractions,
  buildThreadedCommentCardElement
} from "./WriterCommentThreadEngine";
import { dispatchReviewSubCommands, syncWriterDockReviewingPane } from "./WriterReviewDialogsAndPane";
import {
  deduplicateCrossBlockComments,
  executeTrackedRangeDeletion
} from "./WriterTrackedDeleteHelper";
import { peekWriterRange } from "./WriterSelectionEngine";

const DOCMAP_SIDEBAR_ID = "wo-writer-docmap-pane";
const REVIEW_RAIL_ID = "wo-writer-review-rail";
const TRACK_BADGE_ID = "wo-track-changes-badge";

export type DocMapDockSide = "left" | "right";

let isTrackChangesEnabled = false;
let isDocumentMapVisible = false;
let docMapDockSide: DocMapDockSide = "left";
let isShowingReviewMarkup = true;
let activeRevisionCursor = -1;

export function isWriterTrackChangesActive(): boolean {
  return isTrackChangesEnabled;
}

export function setWriterTrackChangesActive(enabled: boolean): void {
  isTrackChangesEnabled = Boolean(enabled);
}

export function forceEnableWriterTrackChanges(pageEl: HTMLElement, onMutated: () => void): void {
  isTrackChangesEnabled = true;
  syncWriterReviewAndDocMapPanes(pageEl, onMutated);
}

registerForceTrackChangesHook((pageEl, onMutated) => {
  const targetPage =
    pageEl ?? (typeof document !== "undefined" ? document.getElementById("wo-writer-active-page") : null);
  if (targetPage) {
    forceEnableWriterTrackChanges(targetPage, onMutated ?? (() => undefined));
  } else {
    isTrackChangesEnabled = true;
  }
});

export function isWriterDocMapOpen(): boolean {
  return isDocumentMapVisible;
}

export function getWriterDocMapDockSide(): DocMapDockSide {
  return docMapDockSide;
}

const REVISION_BLOCK_SELECTOR = "p, h1, h2, h3, h4, h5, h6, li, blockquote, pre, td, th";
const REVISION_BLOCK_TAG_RE = /^(p|h[1-6]|li|blockquote|pre|td|th)$/i;

function formatUtcIsoDateTime(nowDate = new Date()): string {
  return nowDate.toISOString().replace(/\.\d{3}Z$/, "Z");
}

function isSameAuthorInsElement(insEl: HTMLElement | null): boolean {
  if (!insEl) return false;
  const activeAuthor = getActiveRevisionAuthorName().trim();
  const insAuthor = (insEl.dataset.revAuthor || activeAuthor).trim();
  return insAuthor === activeAuthor;
}

function safeNormalizeElement(targetEl: HTMLElement): void {
  if (typeof targetEl.normalize === "function") {
    targetEl.normalize();
  }
}

function normalizeAndRestoreBlockAfterRevisionCleanup(parentEl: HTMLElement | null, pageEl?: HTMLElement): void {
  if (!parentEl) return;
  const blockEl =
    (typeof parentEl.closest === "function" ? parentEl.closest<HTMLElement>(REVISION_BLOCK_SELECTOR) : null) ?? parentEl;
  if (typeof blockEl.querySelectorAll === "function") {
    blockEl.querySelectorAll<HTMLElement>("ins.wo-rev-ins, del.wo-rev-del").forEach((shell) => {
      if ((shell.textContent ?? "") === "" && shell.querySelectorAll("img, br, svg").length === 0) {
        shell.remove();
      }
    });
  }
  safeNormalizeElement(parentEl);
  if (blockEl !== parentEl) safeNormalizeElement(blockEl);
  const isBlockTag = typeof blockEl.matches === "function"
    ? blockEl.matches(REVISION_BLOCK_SELECTOR)
    : REVISION_BLOCK_TAG_RE.test(blockEl.tagName ?? "");
  const hasVisibleMedia = typeof blockEl.querySelectorAll === "function"
    ? blockEl.querySelectorAll("br, img, hr, table, svg, input").length > 0
    : false;
  if (blockEl !== pageEl && isBlockTag && (blockEl.textContent ?? "") === "" && !hasVisibleMedia) {
    blockEl.appendChild(document.createElement("br"));
  }
}

function acceptSingleRevisionNode(revEl: HTMLElement, pageEl?: HTMLElement): void {
  const parentEl = revEl.parentElement;
  if (revEl.tagName.toLowerCase() === "del") {
    revEl.remove();
    normalizeAndRestoreBlockAfterRevisionCleanup(parentEl, pageEl);
    return;
  }
  const textFrag = document.createDocumentFragment();
  while (revEl.firstChild) {
    textFrag.appendChild(revEl.firstChild);
  }
  revEl.replaceWith(textFrag);
  normalizeAndRestoreBlockAfterRevisionCleanup(parentEl, pageEl);
}

const ALL_REVISION_NODE_SELECTOR = "ins.wo-rev-ins, del.wo-rev-del, [data-wo-rev-fmt]";

function acceptOrRejectFormatRevisionNode(revEl: HTMLElement, isAccept: boolean): boolean {
  if (typeof revEl.getAttribute !== "function" || revEl.getAttribute("data-wo-rev-fmt") === null) return false;
  if (!isAccept) {
    const prevCss = revEl.getAttribute("data-wo-rev-fmt-prev");
    if (prevCss !== null) revEl.setAttribute?.("style", prevCss);
    else revEl.removeAttribute?.("style");
  }
  revEl.removeAttribute?.("data-wo-rev-fmt");
  revEl.removeAttribute?.("data-wo-rev-fmt-prev");
  return true;
}

function rejectSingleRevisionNode(revEl: HTMLElement, pageEl?: HTMLElement): void {
  if (acceptOrRejectFormatRevisionNode(revEl, false)) return;
  const parentEl = revEl.parentElement;
  if (revEl.tagName.toLowerCase() === "ins") {
    revEl.remove();
    normalizeAndRestoreBlockAfterRevisionCleanup(parentEl, pageEl);
    return;
  }
  const textFrag = document.createDocumentFragment();
  while (revEl.firstChild) {
    textFrag.appendChild(revEl.firstChild);
  }
  revEl.replaceWith(textFrag);
  normalizeAndRestoreBlockAfterRevisionCleanup(parentEl, pageEl);
}

let externalReviewNodeJump: ((node: HTMLElement) => boolean | void) | null = null;

export function registerReviewPageJumpHandler(handler: ((node: HTMLElement) => boolean | void) | null): void {
  externalReviewNodeJump = handler;
  registerWriterSourceNodeJumpHandler(handler);
}

export function isWriterShowingReviewMarkup(): boolean {
  return isShowingReviewMarkup;
}

function findRevisionIndexAtSelection(pageEl: HTMLElement, revNodes: HTMLElement[]): number {
  const range = peekWriterRange(pageEl);
  if (!range) return -1;
  return revNodes.findIndex((node) => node.contains(range.startContainer) || range.intersectsNode(node));
}

function acceptOrRejectRevisions(pageEl: HTMLElement, isAccept: boolean, isAll: boolean): number {
  if (!guardWriterRevisionDecisionAllowed()) return 0;
  const revNodes = Array.from(pageEl.querySelectorAll<HTMLElement>(ALL_REVISION_NODE_SELECTOR));
  if (revNodes.length === 0) return 0;
  const applyOne = (node: HTMLElement): void => {
    if (acceptOrRejectFormatRevisionNode(node, isAccept)) return;
    if (isAccept) acceptSingleRevisionNode(node, pageEl);
    else rejectSingleRevisionNode(node, pageEl);
  };
  if (isAll) {
    revNodes.forEach(applyOne);
    safeNormalizeElement(pageEl);
    activeRevisionCursor = -1;
    return revNodes.length;
  }
  const hitIdx = findRevisionIndexAtSelection(pageEl, revNodes);
  const idx = hitIdx >= 0 ? hitIdx : Math.max(0, Math.min(activeRevisionCursor, revNodes.length - 1));
  applyOne(revNodes[idx]);
  const remaining = Array.from(pageEl.querySelectorAll<HTMLElement>(ALL_REVISION_NODE_SELECTOR));
  if (remaining.length > 0) {
    activeRevisionCursor = Math.min(idx, remaining.length - 1);
    externalReviewNodeJump?.(remaining[activeRevisionCursor]);
  } else {
    activeRevisionCursor = -1;
  }
  return 1;
}

function stepActiveRevisionFocus(pageEl: HTMLElement, delta: number): void {
  const revNodes = Array.from(pageEl.querySelectorAll<HTMLElement>(ALL_REVISION_NODE_SELECTOR));
  if (revNodes.length === 0) return;
  if (activeRevisionCursor < 0) {
    activeRevisionCursor = delta > 0 ? 0 : revNodes.length - 1;
  } else {
    activeRevisionCursor = (activeRevisionCursor + delta + revNodes.length) % revNodes.length;
  }
  revNodes.forEach((node, idx) => {
    node.classList.toggle("wo-rev-focused", idx === activeRevisionCursor);
  });
  const focusedNode = revNodes[activeRevisionCursor];
  jumpToWriterSourceNode(focusedNode);
  void externalReviewNodeJump;
}

function handleTrackedTextInsertion(pageEl: HTMLElement, insertedText: string): boolean {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || !pageEl.contains(sel.anchorNode)) return false;
  const range = sel.getRangeAt(0);
  const startHost = range.startContainer instanceof HTMLElement ? range.startContainer : range.startContainer.parentElement;
  const existingIns = startHost?.closest<HTMLElement>("ins.wo-rev-ins") ?? null;
  if (existingIns && pageEl.contains(existingIns) && isSameAuthorInsElement(existingIns)) {
    range.insertNode(document.createTextNode(insertedText));
    range.collapse(false);
    return true;
  }
  const nowDate = new Date();
  const localeTag = isEnglishLocale() ? "en-US" : "zh-CN";
  const insEl = document.createElement("ins");
  insEl.className = "wo-rev-ins";
  insEl.dataset.revId = `rev-${nowDate.getTime()}`;
  insEl.dataset.revAuthor = getActiveRevisionAuthorName();
  insEl.dataset.revDate = formatUtcIsoDateTime(nowDate);
  insEl.dataset.revTime = nowDate.toLocaleTimeString(localeTag, { hour: "2-digit", minute: "2-digit" });
  insEl.textContent = insertedText;
  range.insertNode(insEl);
  range.setStartAfter(insEl);
  range.collapse(true);
  sel.removeAllRanges();
  sel.addRange(range);
  return true;
}

function createTrackedDeletionNode(deletedText: string): HTMLElement {
  const nowDate = new Date();
  const localeTag = isEnglishLocale() ? "en-US" : "zh-CN";
  const delEl = document.createElement("del");
  delEl.className = "wo-rev-del";
  delEl.dataset.revId = `rev-${nowDate.getTime()}`;
  delEl.dataset.revAuthor = getActiveRevisionAuthorName();
  delEl.dataset.revDate = formatUtcIsoDateTime(nowDate);
  delEl.dataset.revTime = nowDate.toLocaleTimeString(localeTag, { hour: "2-digit", minute: "2-digit" });
  delEl.textContent = deletedText;
  return delEl;
}

function resolveCaretBlockScope(startNode: Node, pageEl: HTMLElement): HTMLElement {
  const startEl = startNode instanceof HTMLElement ? startNode : startNode.parentElement;
  const blockEl = startEl?.closest<HTMLElement>(REVISION_BLOCK_SELECTOR);
  return blockEl && pageEl.contains(blockEl) ? blockEl : pageEl;
}

function isIgnorableTrackedTextNode(textNode: Text): boolean {
  if (!textNode.data) return true;
  const parentEl = textNode.parentElement;
  if (!parentEl) return true;
  return Boolean(parentEl.closest("del.wo-rev-del, [data-wo-find-ignore='1']"));
}

function collectEditableBlockTextNodes(scopeEl: HTMLElement): Text[] {
  const walker = document.createTreeWalker(scopeEl, NodeFilter.SHOW_TEXT);
  const list: Text[] = [];
  for (let cur = walker.nextNode() as Text | null; cur; cur = walker.nextNode() as Text | null) {
    if (!isIgnorableTrackedTextNode(cur)) list.push(cur);
  }
  return list;
}

function locateAdjacentBackwardTextSlice(
  range: Range,
  pageEl: HTMLElement
): { node: Text; startOff: number; endOff: number } | null {
  if (range.startContainer.nodeType === Node.TEXT_NODE && range.startOffset > 0) {
    const directNode = range.startContainer as Text;
    if (!isIgnorableTrackedTextNode(directNode)) {
      const endOff = range.startOffset;
      const lowCode = directNode.data.charCodeAt(endOff - 1);
      const highCode = endOff >= 2 ? directNode.data.charCodeAt(endOff - 2) : 0;
      const step = lowCode >= 0xdc00 && lowCode <= 0xdfff && highCode >= 0xd800 && highCode <= 0xdbff ? 2 : 1;
      return { node: directNode, startOff: endOff - step, endOff };
    }
  }
  const scopeEl = resolveCaretBlockScope(range.startContainer, pageEl);
  const candidates = collectEditableBlockTextNodes(scopeEl);
  let prevNode: Text | null = null;
  for (const cand of candidates) {
    const probe = document.createRange();
    probe.setStart(cand, cand.data.length);
    probe.collapse(true);
    if (probe.compareBoundaryPoints(Range.START_TO_START, range) <= 0) prevNode = cand;
    else break;
  }
  if (!prevNode) return null;
  const endOff = prevNode.data.length;
  const lowCode = prevNode.data.charCodeAt(endOff - 1);
  const highCode = endOff >= 2 ? prevNode.data.charCodeAt(endOff - 2) : 0;
  const step = lowCode >= 0xdc00 && lowCode <= 0xdfff && highCode >= 0xd800 && highCode <= 0xdbff ? 2 : 1;
  return { node: prevNode, startOff: endOff - step, endOff };
}

function locateAdjacentForwardTextSlice(
  range: Range,
  pageEl: HTMLElement
): { node: Text; startOff: number; endOff: number } | null {
  if (range.startContainer.nodeType === Node.TEXT_NODE) {
    const directNode = range.startContainer as Text;
    if (!isIgnorableTrackedTextNode(directNode) && range.startOffset < directNode.data.length) {
      const startOff = range.startOffset;
      const cp = directNode.data.codePointAt(startOff) ?? 0;
      return { node: directNode, startOff, endOff: startOff + (cp > 0xffff ? 2 : 1) };
    }
  }
  const scopeEl = resolveCaretBlockScope(range.startContainer, pageEl);
  for (const cand of collectEditableBlockTextNodes(scopeEl)) {
    const probe = document.createRange();
    probe.setStart(cand, 0);
    probe.collapse(true);
    if (probe.compareBoundaryPoints(Range.START_TO_START, range) >= 0) {
      const cp = cand.data.codePointAt(0) ?? 0;
      return { node: cand, startOff: 0, endOff: cp > 0xffff ? 2 : 1 };
    }
  }
  return null;
}

function shrinkSameAuthorInsertionSlice(
  insEl: HTMLElement,
  target: { node: Text; startOff: number; endOff: number },
  range: Range,
  sel: Selection,
  pageEl: HTMLElement
): boolean {
  const parentEl = insEl.parentElement;
  target.node.deleteData(target.startOff, target.endOff - target.startOff);
  if ((insEl.textContent ?? "").length === 0) {
    range.setStartBefore(insEl);
    range.collapse(true);
    insEl.remove();
    normalizeAndRestoreBlockAfterRevisionCleanup(parentEl, pageEl);
  } else {
    range.setStart(target.node, target.startOff);
    range.collapse(true);
  }
  sel.removeAllRanges();
  sel.addRange(range);
  return true;
}

function insertDelOutsideAnyInsAncestor(
  targetNode: Text,
  startOff: number,
  delEl: HTMLElement
): void {
  const enclosingIns = targetNode.parentElement?.closest<HTMLElement>("ins.wo-rev-ins") ?? null;
  if (!enclosingIns || !enclosingIns.parentNode) {
    const tail = startOff < targetNode.data.length ? targetNode.splitText(startOff) : null;
    targetNode.parentNode?.insertBefore(delEl, tail ?? targetNode.nextSibling);
    if (targetNode.data.length === 0) targetNode.remove();
    return;
  }
  const trailingRange = document.createRange();
  trailingRange.setStart(targetNode, startOff);
  trailingRange.setEndAfter(enclosingIns.lastChild ?? targetNode);
  const trailingFrag = trailingRange.extractContents();
  let insertRef: Node | null = enclosingIns.nextSibling;
  if ((trailingFrag.textContent ?? "").length > 0) {
    const clonedIns = enclosingIns.cloneNode(false) as HTMLElement;
    clonedIns.dataset.revId = `rev-${Date.now()}-tail`;
    clonedIns.appendChild(trailingFrag);
    enclosingIns.parentNode.insertBefore(clonedIns, insertRef);
    insertRef = clonedIns;
  }
  enclosingIns.parentNode.insertBefore(delEl, insertRef);
  if ((enclosingIns.textContent ?? "").length === 0) enclosingIns.remove();
}

function handleNonCollapsedTrackedDeletion(range: Range, sel: Selection, pageEl: HTMLElement): boolean {
  return executeTrackedRangeDeletion(range, sel, pageEl);
}

function handleTrackedBackwardDeletion(pageEl: HTMLElement): boolean {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || !pageEl.contains(sel.anchorNode)) return false;
  const range = sel.getRangeAt(0);
  if (!range.collapsed) return handleNonCollapsedTrackedDeletion(range, sel, pageEl);
  const slice = locateAdjacentBackwardTextSlice(range, pageEl);
  if (!slice) return false;
  const insEl = slice.node.parentElement?.closest<HTMLElement>("ins.wo-rev-ins") ?? null;
  if (insEl && pageEl.contains(insEl) && isSameAuthorInsElement(insEl)) {
    return shrinkSameAuthorInsertionSlice(insEl, slice, range, sel, pageEl);
  }
  const deletedChar = slice.node.data.slice(slice.startOff, slice.endOff);
  if (!deletedChar) return false;
  slice.node.deleteData(slice.startOff, slice.endOff - slice.startOff);
  const delEl = createTrackedDeletionNode(deletedChar);
  insertDelOutsideAnyInsAncestor(slice.node, slice.startOff, delEl);
  range.setStartBefore(delEl);
  range.collapse(true);
  sel.removeAllRanges();
  sel.addRange(range);
  return true;
}

function handleTrackedForwardDeletion(pageEl: HTMLElement): boolean {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || !pageEl.contains(sel.anchorNode)) return false;
  const range = sel.getRangeAt(0);
  if (!range.collapsed) return handleNonCollapsedTrackedDeletion(range, sel, pageEl);
  const slice = locateAdjacentForwardTextSlice(range, pageEl);
  if (!slice) return false;
  const insEl = slice.node.parentElement?.closest<HTMLElement>("ins.wo-rev-ins") ?? null;
  if (insEl && pageEl.contains(insEl) && isSameAuthorInsElement(insEl)) {
    return shrinkSameAuthorInsertionSlice(insEl, slice, range, sel, pageEl);
  }
  const deletedChar = slice.node.data.slice(slice.startOff, slice.endOff);
  if (!deletedChar) return false;
  slice.node.deleteData(slice.startOff, slice.endOff - slice.startOff);
  const delEl = createTrackedDeletionNode(deletedChar);
  insertDelOutsideAnyInsAncestor(slice.node, slice.startOff, delEl);
  range.setStartAfter(delEl);
  range.collapse(true);
  sel.removeAllRanges();
  sel.addRange(range);
  return true;
}

/**
 * 修订追踪开启时，按当前 DOM 选区把键入 / 退格 / 正向删除记录为修订 (ins / del)。
 */
export function applyWriterTrackedEdit(pageEl: HTMLElement, inputType: string, data: string | null, onMutated: () => void): boolean {
  if (!isTrackChangesEnabled) return false;
  let isHandled = false;
  if ((inputType === "insertText" || inputType === "insertCompositionText" || inputType === "insertFromPaste") && data) {
    isHandled = handleTrackedTextInsertion(pageEl, data);
  } else if (inputType === "deleteContentBackward" || inputType === "deleteByCut") {
    isHandled = handleTrackedBackwardDeletion(pageEl);
  } else if (inputType === "deleteContentForward") {
    isHandled = handleTrackedForwardDeletion(pageEl);
  }
  if (isHandled) {
    syncWriterReviewAndDocMapPanes(pageEl, onMutated);
    onMutated();
  }
  return isHandled;
}

export function bindWriterTrackChangesInterceptor(pageEl: HTMLElement, onMutated: () => void): void {
  let isComposingIme = false;
  pageEl.addEventListener("compositionstart", () => { isComposingIme = true; });
  pageEl.addEventListener("compositionend", (compEv: CompositionEvent) => {
    isComposingIme = false;
    if (!isTrackChangesEnabled || !compEv.data) return;
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || !pageEl.contains(sel.anchorNode)) return;
    const anchor = sel.anchorNode;
    if (anchor && anchor.nodeType === Node.TEXT_NODE && !(anchor.parentElement?.closest("ins.wo-rev-ins"))) {
      const txtNode = anchor as Text;
      const val = txtNode.nodeValue ?? "";
      const endOff = sel.focusOffset;
      if (endOff >= compEv.data.length && val.slice(endOff - compEv.data.length, endOff) === compEv.data) {
        const rng = document.createRange();
        rng.setStart(txtNode, endOff - compEv.data.length);
        rng.setEnd(txtNode, endOff);
        rng.deleteContents();
        sel.removeAllRanges();
        sel.addRange(rng);
        handleTrackedTextInsertion(pageEl, compEv.data);
        syncWriterReviewAndDocMapPanes(pageEl, onMutated);
        onMutated();
      }
    }
  });
  pageEl.addEventListener("beforeinput", (inputEv) => {
    if (isComposingIme && inputEv.inputType === "insertCompositionText") return;
    if (applyWriterTrackedEdit(pageEl, inputEv.inputType, inputEv.data, onMutated)) inputEv.preventDefault();
  });
}

function buildReviewCardHeaderText(revNode: HTMLElement, isInsertion: boolean): string {
  const titleCfg = getBalloonTitleConfig();
  const parts: string[] = [isInsertion ? t("writer.review.cardInsertion") : t("writer.review.cardDeletion")];
  if (titleCfg.shouldShowAuthor) {
    parts[0] += ` (${revNode.dataset.revAuthor ?? getActiveRevisionAuthorName()})`;
  }
  if (titleCfg.shouldShowDate && revNode.dataset.revDate) parts.push(revNode.dataset.revDate.slice(0, 10));
  if (titleCfg.shouldShowTime) parts.push(revNode.dataset.revTime ?? t("writer.common.justNow"));
  return parts.join(" · ");
}

function guardWriterRevisionDecisionAllowed(): boolean {
  const decisionCheck = checkActiveEditorCommandAllowed("writer", "acceptchange", false);
  if (!decisionCheck.allowed) {
    if (decisionCheck.toastMessage) showCommandExecutionToast(decisionCheck.toastMessage);
    return false;
  }
  return true;
}

function buildReviewCardActionsRow(
  revNode: HTMLElement,
  pageEl: HTMLElement,
  onMutated: () => void
): HTMLElement {
  const actions = document.createElement("div");
  actions.className = "wo-rev-card-actions";
  const acceptBtn = Object.assign(document.createElement("button"), {
    type: "button",
    className: "wo-rev-mini-btn accept",
    textContent: t("writer.review.acceptBtn")
  });
  acceptBtn.addEventListener("click", (clickEv) => {
    clickEv.stopPropagation();
    if (!guardWriterRevisionDecisionAllowed()) return;
    acceptSingleRevisionNode(revNode, pageEl);
    syncWriterReviewAndDocMapPanes(pageEl, onMutated);
    onMutated();
  });
  const rejectBtn = Object.assign(document.createElement("button"), {
    type: "button",
    className: "wo-rev-mini-btn reject",
    textContent: t("writer.review.rejectBtn")
  });
  rejectBtn.addEventListener("click", (clickEv) => {
    clickEv.stopPropagation();
    if (!guardWriterRevisionDecisionAllowed()) return;
    rejectSingleRevisionNode(revNode, pageEl);
    syncWriterReviewAndDocMapPanes(pageEl, onMutated);
    onMutated();
  });
  actions.append(acceptBtn, rejectBtn);
  return actions;
}

function createReviewCardElement(
  revNode: HTMLElement,
  pageEl: HTMLElement,
  onMutated: () => void
): HTMLElement {
  const isInsertion = revNode.tagName.toLowerCase() === "ins";
  const card = document.createElement("div");
  card.className = isInsertion ? "wo-rev-card ins" : "wo-rev-card del";
  const head = Object.assign(document.createElement("div"), {
    className: "wo-rev-card-head",
    textContent: buildReviewCardHeaderText(revNode, isInsertion)
  });
  const body = Object.assign(document.createElement("div"), {
    className: "wo-rev-card-body",
    textContent: (revNode.textContent ?? "").slice(0, 48)
  });
  card.append(head, body);
  if (checkActiveEditorCommandAllowed("writer", "acceptchange", false).allowed) {
    card.appendChild(buildReviewCardActionsRow(revNode, pageEl, onMutated));
  }
  card.addEventListener("click", () => jumpToWriterSourceNode(revNode));
  return card;
}

export interface WriterReviewCard {
  /** 编辑器 DOM 中的修订节点 (ins / del)。 */
  node: HTMLElement;
  card: HTMLElement;
}

/**
 * 页面视图：生成修订卡片与批注气泡卡片，由页面视图按所在位置排在纸张右侧。
 */
export function buildWriterReviewCards(pageEl: HTMLElement, onMutated: () => void): WriterReviewCard[] {
  syncTrackChangesDynamicStyles(pageEl);
  if (!isShowingReviewMarkup) return [];
  const mode = pageEl.dataset.woReviewDisplayMode;
  if (mode === "final" || mode === "original") return [];
  const out: WriterReviewCard[] = [];
  const balloonMode = getTrackChangesStyleConfig().balloonMode;
  if (balloonMode !== "inline" && getReviewFilterState().shouldShowInsAndDel) {
    const revNodes = Array.from(pageEl.querySelectorAll<HTMLElement>("ins.wo-rev-ins, del.wo-rev-del")).filter(isRevisionNodeMatchingFilter);
    for (const node of revNodes) {
      const card = createReviewCardElement(node, pageEl, onMutated);
      card.addEventListener("mousedown", (ev) => ev.stopPropagation());
      out.push({ node, card });
    }
  }
  if (!pageEl.classList.contains("wo-hide-comments") && balloonMode !== "inline") {
    const commentNodes = deduplicateCrossBlockComments(
      Array.from(pageEl.querySelectorAll<HTMLElement>("[data-wo-comment]"))
    );
    for (const cmNode of commentNodes) {
      const card = buildThreadedCommentCardElement(cmNode, pageEl, onMutated);
      card.addEventListener("mousedown", (ev) => ev.stopPropagation());
      out.push({ node: cmNode, card });
    }
    bindCommentAnchorInteractions(pageEl);
  }
  return out;
}

export function computeRevisionBalloonTops(
  targetNodeTopsPx: readonly number[],
  cardHeightsPx: readonly number[],
  minGapPx = 8
): number[] {
  const resultTops: number[] = [];
  let previousBottomPx = -Infinity;
  for (let i = 0; i < targetNodeTopsPx.length; i += 1) {
    const desiredTopPx = targetNodeTopsPx[i];
    const actualTopPx = Math.max(desiredTopPx, previousBottomPx + minGapPx);
    resultTops.push(actualTopPx);
    const cardHeightPx = cardHeightsPx[i] ?? 64;
    previousBottomPx = actualTopPx + cardHeightPx;
  }
  return resultTops;
}

function positionReviewCardsOnRail(
  rail: HTMLElement,
  pageEl: HTMLElement,
  reviewCards: readonly WriterReviewCard[]
): void {
  const targetTops: number[] = [];
  const cardHeights: number[] = [];
  const pageTop = pageEl.getBoundingClientRect().top;
  for (const item of reviewCards) {
    const nodeRect = item.node.getBoundingClientRect();
    const relativeTop = Math.max(0, nodeRect.top - pageTop);
    targetTops.push(relativeTop);
    const hasCommentAttr =
      typeof item.node.hasAttribute === "function"
        ? item.node.hasAttribute("data-wo-comment")
        : Boolean(item.node.getAttribute?.("data-wo-comment") ?? item.node.dataset?.woComment);
    cardHeights.push(hasCommentAttr ? 88 : 68);
  }
  const computedTops = computeRevisionBalloonTops(targetTops, cardHeights, 8);
  for (let i = 0; i < reviewCards.length; i += 1) {
    const card = reviewCards[i].card;
    card.style.position = "absolute";
    card.style.top = `${computedTops[i]}px`;
    card.style.left = "0";
    card.style.right = "0";
    rail.appendChild(card);
  }
}

function renderReviewMarginRail(pageEl: HTMLElement, onMutated: () => void): void {
  document.getElementById(REVIEW_RAIL_ID)?.remove();
  document.getElementById(TRACK_BADGE_ID)?.remove();
  pageEl.classList.toggle("wo-track-changes-active", isTrackChangesEnabled);
  pageEl.classList.toggle("wo-hide-review-markup", !isShowingReviewMarkup);
  syncTrackChangesDynamicStyles(pageEl);
  const hostEl = pageEl.parentElement;
  if (!hostEl) return;

  if (isTrackChangesEnabled) {
    const badge = document.createElement("div");
    badge.id = TRACK_BADGE_ID;
    badge.className = "wo-track-mode-pill";
    badge.dataset.woFindIgnore = "1";
    badge.textContent = t("writer.review.trackActiveBanner");
    hostEl.insertBefore(badge, pageEl);
  }

  const reviewCards = buildWriterReviewCards(pageEl, onMutated);
  if (reviewCards.length === 0) return;

  const rail = document.createElement("aside");
  rail.id = REVIEW_RAIL_ID;
  rail.className = "wo-review-margin-rail";
  rail.dataset.woFindIgnore = "1";
  rail.style.top = `${pageEl.offsetTop}px`;
  rail.style.left = `${pageEl.offsetLeft + pageEl.offsetWidth + 14}px`;
  rail.style.position = "absolute";
  rail.style.width = "220px";
  rail.style.minHeight = `${pageEl.offsetHeight}px`;

  positionReviewCardsOnRail(rail, pageEl, reviewCards);
  hostEl.appendChild(rail);
}

function createDocMapHeadingButton(headingEl: HTMLElement, orderIndex: number): HTMLButtonElement {
  const headingLevel = Number.parseInt(headingEl.tagName.slice(1), 10) || 1;
  const itemBtn = document.createElement("button");
  itemBtn.type = "button";
  itemBtn.className = "wo-docmap-item";
  itemBtn.style.paddingLeft = `${10 + (headingLevel - 1) * 14}px`;
  itemBtn.textContent = `${orderIndex + 1}. ${(headingEl.textContent ?? "").trim() || t("writer.review.docMapUntitled")}`;
  itemBtn.addEventListener("click", () => {
    headingEl.scrollIntoView({ behavior: "smooth", block: "center" });
    headingEl.style.transition = "background-color 0.35s";
    headingEl.style.backgroundColor = "#fef08a";
    window.setTimeout(() => {
      headingEl.style.backgroundColor = "";
    }, 900);
  });
  return itemBtn;
}

function buildDocMapHeader(pane: HTMLElement): HTMLElement {
  const header = document.createElement("div");
  header.className = "wo-docmap-header";
  const titleSpan = document.createElement("strong");
  titleSpan.textContent = t("writer.review.docMapTitle");
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "shell-action-pill";
  closeBtn.textContent = t("writer.common.close");
  closeBtn.addEventListener("click", () => {
    isDocumentMapVisible = false;
    pane.remove();
  });
  header.append(titleSpan, closeBtn);
  return header;
}

function renderDocumentMapSidebar(pageEl: HTMLElement): void {
  document.getElementById(DOCMAP_SIDEBAR_ID)?.remove();
  const viewportEl = pageEl.parentElement;
  const outerHost = viewportEl?.parentElement;
  if (!viewportEl || !outerHost || !isDocumentMapVisible) return;

  const pane = document.createElement("aside");
  pane.id = DOCMAP_SIDEBAR_ID;
  pane.className = docMapDockSide === "right" ? "wo-docmap-sidebar is-dock-right" : "wo-docmap-sidebar";
  pane.dataset.woFindIgnore = "1";
  pane.dataset.dock = docMapDockSide;

  const listWrap = document.createElement("div");
  listWrap.className = "wo-docmap-list";
  const headings = Array.from(pageEl.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6"));
  if (headings.length === 0) {
    const emptyHint = document.createElement("div");
    emptyHint.style.cssText = "padding:14px;font-size:12px;color:#64748b;";
    emptyHint.textContent = t("writer.review.docMapEmptyHint");
    listWrap.appendChild(emptyHint);
  } else {
    headings.forEach((hd, idx) => listWrap.appendChild(createDocMapHeadingButton(hd, idx)));
  }
  pane.append(buildDocMapHeader(pane), listWrap);
  const anchorNode = docMapDockSide === "right" ? viewportEl.nextSibling : viewportEl;
  outerHost.insertBefore(pane, anchorNode);
}

export function syncWriterReviewAndDocMapPanes(pageEl: HTMLElement, onMutated: () => void): void {
  renderReviewMarginRail(pageEl, onMutated);
  renderDocumentMapSidebar(pageEl);
  syncWriterDockReviewingPane(pageEl);
}

function applyRevisionAcceptOrRejectCmd(
  pageEl: HTMLElement,
  normCmd: string,
  onMutated: () => void
): boolean {
  if (normCmd.includes("acceptallchanges") || normCmd.includes("acceptallshownchanges") || normCmd === "acceptall") {
    acceptOrRejectRevisions(pageEl, true, true);
    syncWriterReviewAndDocMapPanes(pageEl, onMutated);
    return true;
  }
  if (normCmd.includes("acceptchange")) {
    acceptOrRejectRevisions(pageEl, true, false);
    syncWriterReviewAndDocMapPanes(pageEl, onMutated);
    return true;
  }
  if (normCmd.includes("rejectall") || normCmd.includes("rejectallchanges") || normCmd.includes("rejectallshownchanges")) {
    acceptOrRejectRevisions(pageEl, false, true);
    syncWriterReviewAndDocMapPanes(pageEl, onMutated);
    return true;
  }
  if (normCmd.includes("rejectrevision") || normCmd.includes("rejectchange")) {
    acceptOrRejectRevisions(pageEl, false, false);
    syncWriterReviewAndDocMapPanes(pageEl, onMutated);
    return true;
  }
  return false;
}

function applyDocMapCommand(pageEl: HTMLElement, normCmd: string, onMutated: () => void): boolean {
  if (normCmd === "documentmapleft") {
    isDocumentMapVisible = true;
    docMapDockSide = "left";
  } else if (normCmd === "documentmapright") {
    isDocumentMapVisible = true;
    docMapDockSide = "right";
  } else if (normCmd === "documentmapvisible") {
    isDocumentMapVisible = false;
  } else if (normCmd.includes("showdocumentmap")) {
    isDocumentMapVisible = !isDocumentMapVisible;
  } else {
    return false;
  }
  syncWriterReviewAndDocMapPanes(pageEl, onMutated);
  return true;
}

export function applyUiReviewOrDocMapCommand(
  pageEl: HTMLElement,
  normCmd: string,
  onMutated: () => void
): boolean {
  const refreshAndNotify = (): void => {
    syncWriterReviewAndDocMapPanes(pageEl, onMutated);
    onMutated();
  };
  const resolvedCmd = normCmd === "sp_reviewpane" ? "reviewpane" : normCmd;
  if (dispatchReviewSubCommands(pageEl, resolvedCmd, refreshAndNotify)) return true;
  if (normCmd.includes("trackchanges")) {
    isTrackChangesEnabled = !isTrackChangesEnabled;
    isShowingReviewMarkup = true;
    syncWriterReviewAndDocMapPanes(pageEl, onMutated);
    return true;
  }
  if (applyRevisionAcceptOrRejectCmd(pageEl, normCmd, onMutated)) return true;
  if (normCmd.includes("reviewpreviouschange") || normCmd.includes("reviewnextchange")) {
    stepActiveRevisionFocus(pageEl, normCmd.includes("previous") ? -1 : 1);
    return true;
  }
  if (
    normCmd.includes("commentortrackingchangemarkup") ||
    normCmd.includes("displayforreview") ||
    normCmd.includes("showreviewer")
  ) {
    isShowingReviewMarkup = !isShowingReviewMarkup;
    syncWriterReviewAndDocMapPanes(pageEl, onMutated);
    return true;
  }
  return applyDocMapCommand(pageEl, normCmd, onMutated);
}
