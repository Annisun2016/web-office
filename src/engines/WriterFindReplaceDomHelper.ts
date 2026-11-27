import { HARD_PARAGRAPH_BREAK_SENTINEL, type FindFormatFilter } from "./FindReplaceQueryEngine";
import { findEnclosingMergeableBlock, mergeCrossBlockRangeRemainder } from "./WriterDomRangeReplaceEngine";

const DOM_ELEMENT_NODE = 1;
const DOM_TEXT_NODE = 3;

export const FIND_BLOCK_BOUNDARY_TAGS = new Set([
  "P",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "LI",
  "TR",
  "TD",
  "TH",
  "DIV",
  "BLOCKQUOTE",
  "PRE"
]);

export interface DomIndexedSegment {
  node: Text;
  startOffset: number;
  endOffset: number;
  boundaryKind?: "text" | "br" | "blockBreak";
  blockEl?: HTMLElement;
  nextBlockEl?: HTMLElement;
  brEl?: HTMLElement;
}

export interface DomBoundaryAnchor {
  container: Node;
  offset: number;
}

export function hasBlockBoundaryChild(element: HTMLElement): boolean {
  for (const childNode of Array.from(element.childNodes ?? [])) {
    if (childNode.nodeType !== DOM_ELEMENT_NODE) continue;
    const childEl = childNode as HTMLElement;
    const tagUpper = (childEl.tagName ?? "").toUpperCase();
    if (FIND_BLOCK_BOUNDARY_TAGS.has(tagUpper) || hasBlockBoundaryChild(childEl)) {
      return true;
    }
  }
  return false;
}

export function linkAdjacentBlockBreakSegments(segments: DomIndexedSegment[]): void {
  let prevBreakSeg: DomIndexedSegment | null = null;
  for (const segItem of segments) {
    if (segItem.boundaryKind === "blockBreak" && segItem.blockEl) {
      if (prevBreakSeg && prevBreakSeg.blockEl !== segItem.blockEl) {
        prevBreakSeg.nextBlockEl = segItem.blockEl;
      }
      prevBreakSeg = segItem;
    }
  }
}

function findLastTextChildInBlock(blockEl: HTMLElement): Text | null {
  const children = Array.from(blockEl.childNodes ?? []);
  for (let i = children.length - 1; i >= 0; i -= 1) {
    const child = children[i]!;
    if (child.nodeType === DOM_TEXT_NODE && ((child as Text).data ?? "").length > 0) {
      return child as Text;
    }
    if (child.nodeType === DOM_ELEMENT_NODE) {
      const tag = ((child as HTMLElement).tagName ?? "").toUpperCase();
      if (tag === "BR") continue;
      const nested = findLastTextChildInBlock(child as HTMLElement);
      if (nested) return nested;
      return null;
    }
  }
  return null;
}

function findFirstTextChildInBlock(blockEl: HTMLElement): Text | null {
  for (const child of Array.from(blockEl.childNodes ?? [])) {
    if (child.nodeType === DOM_TEXT_NODE && ((child as Text).data ?? "").length > 0) {
      return child as Text;
    }
    if (child.nodeType === DOM_ELEMENT_NODE) {
      const tag = ((child as HTMLElement).tagName ?? "").toUpperCase();
      if (tag === "BR") continue;
      const nested = findFirstTextChildInBlock(child as HTMLElement);
      if (nested) return nested;
      return null;
    }
  }
  return null;
}

function resolveBlockEndAnchor(blockEl: HTMLElement): DomBoundaryAnchor {
  const lastTxt = findLastTextChildInBlock(blockEl);
  if (lastTxt) {
    return { container: lastTxt, offset: lastTxt.data.length };
  }
  const childList = Array.from(blockEl.childNodes ?? []);
  const lastChild = childList[childList.length - 1];
  if (lastChild && lastChild.nodeType === DOM_ELEMENT_NODE && ((lastChild as HTMLElement).tagName ?? "").toUpperCase() === "BR") {
    return { container: blockEl, offset: Math.max(0, childList.length - 1) };
  }
  return { container: blockEl, offset: childList.length };
}

function resolveBlockStartAnchor(blockEl: HTMLElement): DomBoundaryAnchor {
  const firstTxt = findFirstTextChildInBlock(blockEl);
  if (firstTxt) {
    return { container: firstTxt, offset: 0 };
  }
  return { container: blockEl, offset: 0 };
}

function resolveSegmentBoundaryAnchor(
  segment: DomIndexedSegment,
  globalIndex: number,
  isEndBoundary: boolean
): DomBoundaryAnchor | null {
  const kind = segment.boundaryKind ?? "text";
  if (kind === "text") {
    return { container: segment.node, offset: globalIndex - segment.startOffset };
  }
  if (kind === "br" && segment.brEl?.parentNode) {
    const parentChildren = Array.from(segment.brEl.parentNode.childNodes);
    const brIndex = Math.max(0, parentChildren.indexOf(segment.brEl as unknown as ChildNode));
    const useAfter = isEndBoundary && globalIndex === segment.endOffset;
    return { container: segment.brEl.parentNode, offset: useAfter ? brIndex + 1 : brIndex };
  }
  if (kind === "blockBreak" && segment.blockEl) {
    const hitBreakEnd = isEndBoundary && globalIndex === segment.endOffset;
    if (!hitBreakEnd) {
      return resolveBlockEndAnchor(segment.blockEl);
    }
    if (segment.nextBlockEl) {
      return resolveBlockStartAnchor(segment.nextBlockEl);
    }
    if (segment.blockEl.parentNode) {
      const sibs = Array.from(segment.blockEl.parentNode.childNodes);
      const blkIdx = sibs.indexOf(segment.blockEl as unknown as ChildNode);
      if (blkIdx >= 0) return { container: segment.blockEl.parentNode, offset: blkIdx + 1 };
    }
    return resolveBlockEndAnchor(segment.blockEl);
  }
  return null;
}

export function locateDomBoundaryPosition(
  segments: readonly DomIndexedSegment[],
  globalIndex: number,
  isEndBoundary: boolean
): DomBoundaryAnchor | null {
  let lowIndex = 0;
  let highIndex = segments.length - 1;
  while (lowIndex <= highIndex) {
    const midIndex = (lowIndex + highIndex) >>> 1;
    const segment = segments[midIndex]!;
    const hasHitEndBoundary = isEndBoundary && globalIndex === segment.endOffset;
    const isInsideSegment = globalIndex >= segment.startOffset && globalIndex < segment.endOffset;
    if (isInsideSegment || hasHitEndBoundary) {
      if (hasHitEndBoundary && (segment.boundaryKind ?? "text") === "text" && midIndex + 1 < segments.length) {
        const nextSeg = segments[midIndex + 1]!;
        if (nextSeg.startOffset === globalIndex && nextSeg.boundaryKind !== "text") {
          return resolveSegmentBoundaryAnchor(segment, globalIndex, true);
        }
      }
      return resolveSegmentBoundaryAnchor(segment, globalIndex, isEndBoundary);
    }
    if (globalIndex < segment.startOffset) highIndex = midIndex - 1;
    else lowIndex = midIndex + 1;
  }
  return null;
}

function isEffectivelyEmptyBlock(blockEl: HTMLElement): boolean {
  return Array.from(blockEl.childNodes ?? []).every((childNode) => {
    if (childNode.nodeType === DOM_TEXT_NODE) return ((childNode as Text).data ?? "") === "";
    if (childNode.nodeType === DOM_ELEMENT_NODE) {
      return ((childNode as HTMLElement).tagName ?? "").toUpperCase() === "BR";
    }
    return true;
  });
}

export function replaceElementAnchoredRange(
  range: Range,
  frag: DocumentFragment,
  isTracked: boolean
): HTMLElement | null {
  const commonRoot = range.commonAncestorContainer;
  const startNode =
    range.startContainer.nodeType === DOM_ELEMENT_NODE
      ? (range.startContainer.childNodes[range.startOffset] ?? range.startContainer)
      : range.startContainer;
  const endNode =
    range.endContainer.nodeType === DOM_ELEMENT_NODE
      ? (range.endContainer.childNodes[Math.max(0, range.endOffset - 1)] ?? range.endContainer)
      : range.endContainer;
  const startBlock = findEnclosingMergeableBlock(startNode, commonRoot) ?? findEnclosingMergeableBlock(range.startContainer, commonRoot);
  const endBlock = findEnclosingMergeableBlock(endNode, commonRoot) ?? findEnclosingMergeableBlock(range.endContainer, commonRoot);

  if (range.startContainer.nodeType === DOM_TEXT_NODE) {
    const startTxt = range.startContainer as Text;
    startTxt.deleteData(range.startOffset, startTxt.data.length - range.startOffset);
  }
  if (range.endContainer.nodeType === DOM_TEXT_NODE && range.endContainer !== range.startContainer) {
    const endTxt = range.endContainer as Text;
    endTxt.deleteData(0, range.endOffset);
  }
  if (range.startContainer === range.endContainer && range.startContainer.nodeType === DOM_ELEMENT_NODE) {
    for (let idx = range.endOffset - 1; idx >= range.startOffset; idx -= 1) {
      range.startContainer.childNodes[idx]?.remove();
    }
  }

  const hostBlock = startBlock ?? endBlock;
  const softBrGuard = !isTracked ? document.createTextNode("") : null;
  insertFragmentAtRangeStart(range, startBlock, frag, softBrGuard);
  if (!isTracked && startBlock && endBlock && startBlock !== endBlock) {
    mergeCrossBlockRangeRemainder(commonRoot, startBlock, endBlock);
  }
  softBrGuard?.remove();
  if (hostBlock && isEffectivelyEmptyBlock(hostBlock) && hostBlock.childNodes.length === 0) {
    hostBlock.appendChild(document.createElement("br"));
  }
  return hostBlock;
}

function insertFragmentAtRangeStart(
  range: Range,
  startBlock: HTMLElement | null,
  frag: DocumentFragment,
  trailingGuard: Text | null
): void {
  if (frag.childNodes.length === 0) return;
  if (range.startContainer.nodeType === DOM_TEXT_NODE && range.startContainer.parentNode) {
    const refSib = range.startContainer.nextSibling;
    range.startContainer.parentNode.insertBefore(frag, refSib);
    if (trailingGuard) range.startContainer.parentNode.insertBefore(trailingGuard, refSib);
    return;
  }
  if (startBlock) {
    const children = Array.from(startBlock.childNodes ?? []);
    const refChild = children[Math.min(range.startOffset, children.length)] ?? null;
    startBlock.insertBefore(frag, refChild);
    if (trailingGuard) startBlock.insertBefore(trailingGuard, refChild);
    return;
  }
  range.insertNode(frag);
}

const HARD_BREAK_SENTINEL_ATTR = "data-wo-hard-p-split";

export function createHardBreakSentinelElement(): HTMLElement {
  const marker = document.createElement("span");
  marker.setAttribute(HARD_BREAK_SENTINEL_ATTR, "1");
  return marker;
}

export function buildReplacementDomFragmentWithHardBreaks(
  expandedText: string,
  replaceFmt: FindFormatFilter,
  createRunNode: (segText: string, fmt: FindFormatFilter) => Node,
  allowBlockSplit: boolean
): DocumentFragment {
  const frag = document.createDocumentFragment();
  const normalized = expandedText.replace(/\r\n/g, "\n");
  const paraParts = allowBlockSplit
    ? normalized.split(HARD_PARAGRAPH_BREAK_SENTINEL)
    : [normalized.split(HARD_PARAGRAPH_BREAK_SENTINEL).join("\n")];

  for (let pIdx = 0; pIdx < paraParts.length; pIdx += 1) {
    if (pIdx > 0) {
      frag.appendChild(createHardBreakSentinelElement());
    }
    const softLines = paraParts[pIdx]!.split("\n");
    for (let sIdx = 0; sIdx < softLines.length; sIdx += 1) {
      if (sIdx > 0) frag.appendChild(document.createElement("br"));
      const lineText = softLines[sIdx]!;
      if (lineText.length > 0) {
        frag.appendChild(createRunNode(lineText, replaceFmt));
      }
    }
  }
  return frag;
}

function splitSingleHardBreakMarker(pageRoot: HTMLElement, markerEl: HTMLElement): void {
  const enclosingBlock = findEnclosingMergeableBlock(markerEl, pageRoot);
  if (!enclosingBlock || !enclosingBlock.parentNode) {
    markerEl.replaceWith(document.createElement("br"));
    return;
  }
  let topChildInBlock: Node = markerEl;
  while (topChildInBlock.parentNode && topChildInBlock.parentNode !== enclosingBlock) {
    topChildInBlock = topChildInBlock.parentNode;
  }
  if (topChildInBlock !== markerEl && topChildInBlock.nodeType === DOM_ELEMENT_NODE) {
    splitInlineAncestorAtMarker(topChildInBlock as HTMLElement, markerEl, enclosingBlock);
  }
  const newBlock = enclosingBlock.cloneNode(false) as HTMLElement;
  newBlock.removeAttribute("id");
  let movingCursor = markerEl.nextSibling;
  while (movingCursor) {
    const nextSib = movingCursor.nextSibling;
    newBlock.appendChild(movingCursor);
    movingCursor = nextSib;
  }
  markerEl.remove();
  if (isEffectivelyEmptyBlock(enclosingBlock) && enclosingBlock.childNodes.length === 0) {
    enclosingBlock.appendChild(document.createElement("br"));
  }
  if (isEffectivelyEmptyBlock(newBlock) && newBlock.childNodes.length === 0) {
    newBlock.appendChild(document.createElement("br"));
  }
  enclosingBlock.parentNode.insertBefore(newBlock, enclosingBlock.nextSibling);
}

function splitInlineAncestorAtMarker(inlineRoot: HTMLElement, markerEl: HTMLElement, blockEl: HTMLElement): void {
  const rightClone = inlineRoot.cloneNode(false) as HTMLElement;
  rightClone.removeAttribute("id");
  let curSib = markerEl.nextSibling;
  while (curSib) {
    const nextSib = curSib.nextSibling;
    rightClone.appendChild(curSib);
    curSib = nextSib;
  }
  blockEl.insertBefore(markerEl, inlineRoot.nextSibling);
  if (rightClone.childNodes.length > 0) {
    blockEl.insertBefore(rightClone, markerEl.nextSibling);
  }
  if ((inlineRoot.textContent ?? "").length === 0 && inlineRoot.children.length === 0) {
    inlineRoot.remove();
  }
}

export function materializeHardParagraphSplitsInDom(pageRoot: HTMLElement): void {
  const markers = Array.from(pageRoot.querySelectorAll<HTMLElement>(`[${HARD_BREAK_SENTINEL_ATTR}="1"]`));
  for (const markerEl of markers) {
    splitSingleHardBreakMarker(pageRoot, markerEl);
  }
}
