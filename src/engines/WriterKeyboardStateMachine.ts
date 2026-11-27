/**
 * 文字组件结构化键盘状态机（页面视图与 Web 版式视图共用）：
 * 对齐文档排版引擎 的标题回车状态机、列表行首退格/回车/Tab 升降级、顶格首表上方插段及表格越界删除防护。
 */

import { refreshPageHeadingOutlineMarkers } from "./OutlineNumberingDom";
import { findStyleDefinitionById, resolveBlockStyleId, toStyleCssMap, type StyleDefinition } from "./StyleRegistry";
import { refreshWriterListContainerDom, unwrapLiElementToOriginBlock } from "./WriterListAndParagraphEngine";
import { markTableRectSelectionBetweenCells } from "./WriterObjectAndTableEngine";

const ATOMIC_CONTENT_SELECTOR = "img, svg, canvas, video, audio, math, input, [data-wo-shape], [data-wo-equation]";
const NON_FLOW_CHROME_SELECTOR = "[data-wo-watermark], [data-wo-ui-chrome='1'], [data-wo-footnote-store]";
const INNER_BLOCK_TAGS_SELECTOR = "p, div, li, ul, ol, table, blockquote, h1, h2, h3, h4, h5, h6";

function elementOfNode(node: Node | null): HTMLElement | null {
  if (!node) return null;
  return node instanceof HTMLElement ? node : node.parentElement;
}

function placeCollapsedCaretAtStart(sel: Selection, targetEl: HTMLElement): void {
  const rng = document.createRange();
  rng.setStart(targetEl, 0);
  rng.collapse(true);
  sel.removeAllRanges();
  sel.addRange(rng);
}

function stripIndentationNewlines(rawText: string): string {
  const withoutZwsp = rawText.replace(/\u200b/g, "");
  if (!/[\r\n]/.test(withoutZwsp)) return withoutZwsp;
  const withoutCrLf = withoutZwsp.replace(/[\r\n]+/g, "");
  return withoutCrLf.trim().length === 0 ? "" : withoutCrLf;
}

function hasMeaningfulContentInFragment(frag: DocumentFragment): boolean {
  const text = stripIndentationNewlines(frag.textContent ?? "");
  if (text.length > 0) return true;
  if (frag.querySelector(ATOMIC_CONTENT_SELECTOR)) return true;
  return frag.querySelectorAll("br").length >= 2;
}

export function isElementVisuallyEmptyBlock(el: HTMLElement): boolean {
  const text = (el.textContent ?? "").replace(/\u200b/g, "").trim();
  if (text.length > 0) return false;
  if (el.querySelector(ATOMIC_CONTENT_SELECTOR)) return false;
  return el.querySelectorAll("br").length <= 1;
}

function normalizeSplitEmptyBlockShell(el: HTMLElement): void {
  if (!isElementVisuallyEmptyBlock(el)) return;
  el.querySelectorAll("span, strong, b, em, i, u, s").forEach((inlineNode) => {
    const cleanTxt = (inlineNode.textContent ?? "").replace(/\u200b/g, "").trim();
    if (cleanTxt.length === 0 && !inlineNode.querySelector(ATOMIC_CONTENT_SELECTOR)) {
      inlineNode.remove();
    }
  });
  if (!el.querySelector("br") && !el.querySelector(ATOMIC_CONTENT_SELECTOR)) {
    el.innerHTML = "";
    el.appendChild(document.createElement("br"));
  }
}

export function isCollapsedRangeAtContainerStart(rng: Range, containerEl: HTMLElement): boolean {
  if (!rng.collapsed || !containerEl.contains(rng.startContainer)) return false;
  const probe = document.createRange();
  probe.selectNodeContents(containerEl);
  probe.setEnd(rng.startContainer, rng.startOffset);
  const frag = probe.cloneContents();
  if (stripIndentationNewlines(frag.textContent ?? "").length > 0) return false;
  return !frag.querySelector(`br, ${ATOMIC_CONTENT_SELECTOR}`);
}

function hasFollowingBlockSiblingWithin(node: Node, containerEl: HTMLElement): boolean {
  for (let cur: Node | null = node; cur && cur !== containerEl; cur = cur.parentNode) {
    let sib = cur instanceof HTMLElement ? cur.nextElementSibling : cur.nextSibling;
    while (sib) {
      if (sib instanceof HTMLElement && sib.matches(INNER_BLOCK_TAGS_SELECTOR)) return true;
      sib = sib.nextSibling;
    }
  }
  return false;
}

export function isCollapsedRangeAtContainerEnd(rng: Range, containerEl: HTMLElement): boolean {
  if (!rng.collapsed || !containerEl.contains(rng.endContainer)) return false;
  if (hasFollowingBlockSiblingWithin(rng.endContainer, containerEl)) return false;
  const probe = document.createRange();
  probe.selectNodeContents(containerEl);
  probe.setStart(rng.endContainer, rng.endOffset);
  const frag = probe.cloneContents();
  if (stripIndentationNewlines(frag.textContent ?? "").length > 0) return false;
  if (frag.querySelector(ATOMIC_CONTENT_SELECTOR)) return false;
  return frag.querySelectorAll("br").length <= 1;
}

function createCleanStyledEmptyBlock(nextDef: StyleDefinition): HTMLElement {
  const cleanEl = document.createElement(nextDef.tag);
  const cssMap = toStyleCssMap(nextDef);
  Object.entries(cssMap).forEach(([propKey, propVal]) => cleanEl.style.setProperty(propKey, propVal));
  cleanEl.dataset.woStyleId = nextDef.id;
  if (nextDef.outlineLevel) cleanEl.dataset.woOutlineLevel = String(nextDef.outlineLevel);
  cleanEl.appendChild(document.createElement("br"));
  return cleanEl;
}

function splitBlockAtCollapsedCaret(blockEl: HTMLElement, rng: Range, sel: Selection): void {
  const tailRange = document.createRange();
  tailRange.selectNodeContents(blockEl);
  tailRange.setStart(rng.startContainer, rng.startOffset);
  const tailFrag = tailRange.extractContents();
  normalizeSplitEmptyBlockShell(blockEl);
  const rightClone = blockEl.cloneNode(false) as HTMLElement;
  delete rightClone.dataset.woHeadingMarker;
  rightClone.removeAttribute("id");
  rightClone.appendChild(tailFrag);
  normalizeSplitEmptyBlockShell(rightClone);
  blockEl.after(rightClone);
  placeCollapsedCaretAtStart(sel, rightClone);
}

function handleStyledBlockEnter(
  pageEl: HTMLElement,
  blockEl: HTMLElement,
  prevDef: StyleDefinition,
  sel: Selection,
  onBeforeMutate?: () => void
): boolean {
  const nextDef = findStyleDefinitionById(prevDef.nextStyle) ?? findStyleDefinitionById("normal");
  if (!nextDef || sel.rangeCount === 0) return false;
  onBeforeMutate?.();
  const rng = sel.getRangeAt(0);
  if (!rng.collapsed) rng.deleteContents();
  const activeRng = sel.getRangeAt(0);
  const isAtStart = isCollapsedRangeAtContainerStart(activeRng, blockEl);
  const tailProbe = document.createRange();
  tailProbe.selectNodeContents(blockEl);
  tailProbe.setStart(activeRng.startContainer, activeRng.startOffset);
  const hasAfter = hasMeaningfulContentInFragment(tailProbe.cloneContents());
  if (isAtStart && hasAfter) {
    const topEmpty = createCleanStyledEmptyBlock(nextDef);
    blockEl.before(topEmpty);
    refreshPageHeadingOutlineMarkers(pageEl);
    placeCollapsedCaretAtStart(sel, blockEl);
    return true;
  }
  if (!isAtStart && hasAfter) {
    splitBlockAtCollapsedCaret(blockEl, activeRng, sel);
    refreshPageHeadingOutlineMarkers(pageEl);
    return true;
  }
  normalizeSplitEmptyBlockShell(blockEl);
  const afterEmpty = createCleanStyledEmptyBlock(nextDef);
  blockEl.after(afterEmpty);
  refreshPageHeadingOutlineMarkers(pageEl);
  placeCollapsedCaretAtStart(sel, afterEmpty);
  return true;
}

function handleListItemEnter(
  pageEl: HTMLElement,
  liEl: HTMLElement,
  sel: Selection,
  onBeforeMutate?: () => void
): boolean {
  const parentList = liEl.parentElement;
  if (!parentList || (parentList.tagName !== "OL" && parentList.tagName !== "UL") || sel.rangeCount === 0) return false;
  onBeforeMutate?.();
  const rng = sel.getRangeAt(0);
  if (!rng.collapsed) rng.deleteContents();
  if (isElementVisuallyEmptyBlock(liEl)) {
    const curLevel = Math.min(8, Math.max(0, Number.parseInt(liEl.dataset.woListLevel ?? "0", 10) || 0));
    if (curLevel > 0) {
      liEl.dataset.woListLevel = String(curLevel - 1);
      refreshWriterListContainerDom(parentList);
      placeCollapsedCaretAtStart(sel, liEl);
      return true;
    }
    const restoredPara = unwrapLiElementToOriginBlock(liEl);
    if (/^H[1-6]$/i.test(restoredPara.tagName) && pageEl.dataset.woHeadingOutlineSpec) {
      refreshPageHeadingOutlineMarkers(pageEl);
    }
    placeCollapsedCaretAtStart(sel, restoredPara);
    return true;
  }
  const activeRng = sel.getRangeAt(0);
  const tailRange = document.createRange();
  tailRange.selectNodeContents(liEl);
  tailRange.setStart(activeRng.startContainer, activeRng.startOffset);
  const tailFrag = tailRange.extractContents();
  normalizeSplitEmptyBlockShell(liEl);
  const nextLi = liEl.cloneNode(false) as HTMLLIElement;
  delete nextLi.dataset.woOutlineMarker;
  delete nextLi.dataset.woListMarker;
  nextLi.removeAttribute("id");
  nextLi.appendChild(tailFrag);
  normalizeSplitEmptyBlockShell(nextLi);
  liEl.after(nextLi);
  refreshWriterListContainerDom(parentList);
  placeCollapsedCaretAtStart(sel, nextLi);
  return true;
}

function firstMeaningfulChildElement(container: HTMLElement): Element | null {
  for (const child of Array.from(container.children)) {
    if (!child.matches(NON_FLOW_CHROME_SELECTOR)) return child;
  }
  return null;
}

function adjacentMeaningfulSibling(el: Element, forward: boolean): Element | null {
  let sib = forward ? el.nextElementSibling : el.previousElementSibling;
  while (sib) {
    if (!sib.matches(NON_FLOW_CHROME_SELECTOR)) return sib;
    sib = forward ? sib.nextElementSibling : sib.previousElementSibling;
  }
  return null;
}

function findDirectChildOfPage(pageEl: HTMLElement, node: Node | null): HTMLElement | null {
  for (let cur: Node | null = node; cur && cur !== pageEl; cur = cur.parentNode) {
    if (cur.parentNode === pageEl && cur instanceof HTMLElement) return cur;
  }
  return null;
}

export function tryInsertParagraphAboveLeadingTable(
  pageEl: HTMLElement,
  sel: Selection,
  onBeforeMutate?: () => void
): HTMLElement | null {
  if (sel.rangeCount === 0) return null;
  const rng = sel.getRangeAt(0);
  if (!rng.collapsed) return null;
  const cellEl = elementOfNode(rng.startContainer)?.closest<HTMLTableCellElement>("td, th") ?? null;
  const tableEl = cellEl?.closest("table") ?? null;
  if (!cellEl || !tableEl || firstMeaningfulChildElement(pageEl) !== tableEl) return null;
  const firstRow = tableEl.rows[0];
  if (!firstRow || firstRow.cells[0] !== cellEl) return null;
  if (!isCollapsedRangeAtContainerStart(rng, cellEl)) return null;
  onBeforeMutate?.();
  const emptyPara = document.createElement("p");
  emptyPara.appendChild(document.createElement("br"));
  tableEl.before(emptyPara);
  placeCollapsedCaretAtStart(sel, emptyPara);
  return emptyPara;
}

export function tryHandleStructuredWriterEnter(
  pageEl: HTMLElement,
  sel: Selection,
  onBeforeMutate?: () => void
): boolean {
  if (sel.rangeCount === 0) return false;
  if (tryInsertParagraphAboveLeadingTable(pageEl, sel, onBeforeMutate)) return true;
  const startEl = elementOfNode(sel.getRangeAt(0).startContainer);
  if (!startEl || !pageEl.contains(startEl)) return false;
  if (startEl.closest("td, th")) return false;
  const liEl = startEl.closest<HTMLElement>("li");
  if (liEl && pageEl.contains(liEl)) {
    return handleListItemEnter(pageEl, liEl, sel, onBeforeMutate);
  }
  const blockEl = startEl.closest<HTMLElement>("h1, h2, h3, h4, h5, h6, p, blockquote");
  if (!blockEl || !pageEl.contains(blockEl)) return false;
  const styleId = resolveBlockStyleId(blockEl);
  const prevDef = findStyleDefinitionById(styleId);
  const isHeadingTag = /^H[1-6]$/.test(blockEl.tagName);
  if (prevDef && (isHeadingTag || (prevDef.nextStyle && prevDef.nextStyle !== prevDef.id))) {
    return handleStyledBlockEnter(pageEl, blockEl, prevDef, sel, onBeforeMutate);
  }
  return false;
}

export type WriterDeleteGuardOutcome = "unhandled" | "blocked" | "mutated";

function tryClearSelectedTableRectCells(
  pageEl: HTMLElement,
  sel: Selection,
  startCell: HTMLTableCellElement | null,
  endCell: HTMLTableCellElement | null,
  onBeforeMutate?: () => void
): boolean {
  let targetCells = Array.from(
    pageEl.querySelectorAll<HTMLTableCellElement>("td[data-wo-cell-selected='1'], th[data-wo-cell-selected='1']")
  );
  if (targetCells.length < 2 && startCell && endCell && startCell !== endCell) {
    const tbl = startCell.closest("table");
    if (tbl && tbl === endCell.closest("table")) {
      markTableRectSelectionBetweenCells(tbl, startCell, endCell);
      targetCells = Array.from(
        tbl.querySelectorAll<HTMLTableCellElement>("td[data-wo-cell-selected='1'], th[data-wo-cell-selected='1']")
      );
    }
  }
  if (targetCells.length < 2) return false;
  onBeforeMutate?.();
  for (const cellEl of targetCells) {
    cellEl.innerHTML = "<br/>";
    cellEl.removeAttribute("data-wo-cell-selected");
  }
  placeCollapsedCaretAtStart(sel, targetCells[0]);
  return true;
}

function tryUnwrapListOrHeadingAtStart(
  pageEl: HTMLElement,
  sel: Selection,
  rng: Range,
  onBeforeMutate?: () => void
): boolean {
  const startEl = elementOfNode(rng.startContainer);
  const liEl = startEl?.closest<HTMLElement>("li") ?? null;
  if (liEl && pageEl.contains(liEl) && isCollapsedRangeAtContainerStart(rng, liEl)) {
    onBeforeMutate?.();
    const restored = unwrapLiElementToOriginBlock(liEl);
    if (/^H[1-6]$/i.test(restored.tagName) && pageEl.dataset.woHeadingOutlineSpec) {
      refreshPageHeadingOutlineMarkers(pageEl);
    }
    placeCollapsedCaretAtStart(sel, restored);
    return true;
  }
  const headingEl = startEl?.closest<HTMLElement>("[data-wo-heading-marker]") ?? null;
  if (headingEl && pageEl.contains(headingEl) && isCollapsedRangeAtContainerStart(rng, headingEl)) {
    onBeforeMutate?.();
    delete headingEl.dataset.woHeadingMarker;
    if (headingEl.dataset.woHeadingOutlineIndented === "1") {
      headingEl.style.removeProperty("margin-left");
      delete headingEl.dataset.woNumberPositionTw;
      delete headingEl.dataset.woHeadingOutlineIndented;
    }
    return true;
  }
  return false;
}

function isBlockedAtAdjacentTableSeam(pageEl: HTMLElement, rng: Range, forward: boolean): boolean {
  const topBlock = findDirectChildOfPage(pageEl, rng.startContainer);
  if (!topBlock || topBlock.tagName === "TABLE") return false;
  if (forward && isCollapsedRangeAtContainerEnd(rng, topBlock)) {
    return adjacentMeaningfulSibling(topBlock, true)?.tagName === "TABLE";
  }
  if (!forward && isCollapsedRangeAtContainerStart(rng, topBlock)) {
    return adjacentMeaningfulSibling(topBlock, false)?.tagName === "TABLE";
  }
  return false;
}

export function tryHandleStructuredWriterDelete(
  pageEl: HTMLElement,
  sel: Selection,
  forward: boolean,
  byWord: boolean,
  onBeforeMutate?: () => void
): WriterDeleteGuardOutcome {
  if (sel.rangeCount === 0) return "unhandled";
  const rng = sel.getRangeAt(0);
  const startCell = elementOfNode(rng.startContainer)?.closest<HTMLTableCellElement>("td, th") ?? null;
  const endCell = elementOfNode(rng.endContainer)?.closest<HTMLTableCellElement>("td, th") ?? null;
  if (tryClearSelectedTableRectCells(pageEl, sel, startCell, endCell, onBeforeMutate)) {
    return "mutated";
  }
  if (startCell && rng.collapsed) {
    if (!forward && isCollapsedRangeAtContainerStart(rng, startCell)) return "blocked";
    if (forward && isCollapsedRangeAtContainerEnd(rng, startCell)) return "blocked";
    return "unhandled";
  }
  if (!forward && !byWord && rng.collapsed && tryUnwrapListOrHeadingAtStart(pageEl, sel, rng, onBeforeMutate)) {
    return "mutated";
  }
  if (!startCell && rng.collapsed && isBlockedAtAdjacentTableSeam(pageEl, rng, forward)) {
    return "blocked";
  }
  return "unhandled";
}
