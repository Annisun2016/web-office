import type { TypoFlowBlock, TypoRun } from "./TypoModel";
import { rawOffsetToModelOffset } from "./TypoSourceOffsets";
import type { TypoViewPosition } from "./TypoViewIndex";

/**
 * 文档位置 (块下标, 段内偏移) 与编辑器 DOM 位置 (节点, 偏移) 的双向换算。
 * 依赖 extractTypoFlowFromPage 记录的 block.source 与 run.source；DOM 改动后必须重新提取。
 */

export interface TypoDomPoint {
  node: Node;
  offset: number;
}

export interface TypoBlockSourceIndex {
  blocks: TypoFlowBlock[];
  byElement: Map<HTMLElement, number>;
}

export function buildBlockSourceIndex(blocks: TypoFlowBlock[]): TypoBlockSourceIndex {
  const byElement = new Map<HTMLElement, number>();
  blocks.forEach((b, i) => {
    if (b.source) byElement.set(b.source, i);
  });
  return { blocks, byElement };
}

function pointBefore(node: Node): TypoDomPoint {
  const parent = node.parentNode as Node;
  return { node: parent, offset: Array.prototype.indexOf.call(parent.childNodes, node) as number };
}

function pointAfter(node: Node): TypoDomPoint {
  const before = pointBefore(node);
  return { node: before.node, offset: before.offset + 1 };
}

function runPoint(run: TypoRun, local: number): TypoDomPoint | null {
  const src = run.source;
  if (!src || !src.node.parentNode) return null;
  if (src.node instanceof HTMLBRElement) return local <= 0 ? pointBefore(src.node) : pointAfter(src.node);
  return { node: src.node, offset: src.offsets[Math.min(local, src.offsets.length - 1)] };
}

/** 段内偏移所在的 run：字符之后的位置归属该字符所在 run (继承前一个字符的格式)；手动换行符之后归属下一个 run。 */
export function typoPositionToDomPoint(index: TypoBlockSourceIndex, pos: TypoViewPosition): TypoDomPoint | null {
  const block = index.blocks[pos.block];
  if (!block || !block.source) return null;
  if (block.kind !== "paragraph") return pointBefore(block.source);
  const runs = block.paragraph.runs;
  if (runs.length === 0) return { node: block.source, offset: 0 };
  if (pos.offset <= 0) return runPoint(runs[0], 0);
  let acc = 0;
  for (let r = 0; r < runs.length; r += 1) {
    const run = runs[r];
    const end = acc + run.text.length;
    if (pos.offset < end) return runPoint(run, pos.offset - acc);
    const isBreak = run.source?.node instanceof HTMLBRElement;
    if (pos.offset === end && !(isBreak && r < runs.length - 1)) return runPoint(run, run.text.length);
    acc = end;
  }
  const last = runs[runs.length - 1];
  return runPoint(last, last.text.length);
}

function comparePoints(a: TypoDomPoint, b: TypoDomPoint): number {
  const range = document.createRange();
  range.setStart(a.node, a.offset);
  range.collapse(true);
  return -range.comparePoint(b.node, b.offset);
}

/** DOM 节点所属的块 (段落、列表项或不透明块) 下标。 */
export function findSourceBlockIndex(index: TypoBlockSourceIndex, node: Node): number | null {
  return findOwningBlock(index, node);
}

function findOwningBlock(index: TypoBlockSourceIndex, node: Node): number | null {
  for (let cur: Node | null = node; cur; cur = cur.parentNode) {
    if (cur instanceof HTMLElement) {
      const hit = index.byElement.get(cur);
      if (hit !== undefined) return hit;
    }
  }
  return null;
}

function nearestParagraph(index: TypoBlockSourceIndex, from: number, preferForward: boolean): TypoViewPosition | null {
  const order = preferForward ? [1, -1] : [-1, 1];
  for (const dir of order) {
    for (let i = from + dir; i >= 0 && i < index.blocks.length; i += dir) {
      const b = index.blocks[i];
      if (b.kind !== "paragraph") continue;
      const len = b.paragraph.runs.reduce((sum, r) => sum + r.text.length, 0);
      return { block: i, offset: dir > 0 ? 0 : len };
    }
  }
  return null;
}

function offsetInParagraph(runs: TypoRun[], point: TypoDomPoint): number {
  let acc = 0;
  let result = 0;
  for (const run of runs) {
    const len = run.text.length;
    const src = run.source;
    if (src && src.node === point.node && !(src.node instanceof HTMLBRElement)) {
      return acc + rawOffsetToModelOffset(src.offsets, point.offset);
    }
    const end = runPoint(run, len);
    const start = runPoint(run, 0);
    if (!start || !end) {
      acc += len;
      continue;
    }
    if (comparePoints(point, end) >= 0) result = acc + len;
    else if (comparePoints(point, start) <= 0) break;
    acc += len;
  }
  return result;
}

/** 编辑器内容根 (#wo-writer-active-page) 或列表容器上的位置：落到对应子节点。 */
function descendContainerPoint(point: TypoDomPoint): TypoDomPoint {
  const node = point.node;
  if (node.nodeType !== Node.ELEMENT_NODE || node.childNodes.length === 0) return point;
  const child = node.childNodes[point.offset];
  if (child) return { node: child, offset: 0 };
  const lastChild = node.childNodes[node.childNodes.length - 1];
  const len = lastChild.nodeType === Node.TEXT_NODE ? (lastChild.nodeValue ?? "").length : lastChild.childNodes.length;
  return { node: lastChild, offset: len };
}

export function domPointToTypoPosition(index: TypoBlockSourceIndex, point: TypoDomPoint): TypoViewPosition | null {
  let block = findOwningBlock(index, point.node);
  let resolved = point;
  for (let depth = 0; block === null && depth < 4; depth += 1) {
    const next = descendContainerPoint(resolved);
    if (next.node === resolved.node) break;
    resolved = next;
    block = findOwningBlock(index, resolved.node);
  }
  if (block === null) return null;
  const b = index.blocks[block];
  if (b.kind !== "paragraph") return nearestParagraph(index, block, true);
  return { block, offset: offsetInParagraph(b.paragraph.runs, resolved) };
}

export function findOpaqueEdgeSpan(
  index: TypoBlockSourceIndex,
  articleEl: HTMLElement,
  anchor: TypoDomPoint,
  focus: TypoDomPoint
): { minBlock: number; maxBlock: number } | undefined {
  if (index.blocks.length === 0) return undefined;
  const range = document.createRange();
  try {
    const isForward = comparePoints(anchor, focus) <= 0;
    const [startPt, endPt] = isForward ? [anchor, focus] : [focus, anchor];
    range.setStart(startPt.node, startPt.offset);
    range.setEnd(endPt.node, endPt.offset);
  } catch (err) {
    console.warn("解析跨对象边缘选区失败:", err);
    return undefined;
  }
  if (range.collapsed) return undefined;
  let minBlock = Number.POSITIVE_INFINITY;
  let maxBlock = -1;
  index.blocks.forEach((blockItem, idx) => {
    if (blockItem.kind === "opaque" && blockItem.source && articleEl.contains(blockItem.source) && range.intersectsNode(blockItem.source)) {
      minBlock = Math.min(minBlock, idx);
      maxBlock = Math.max(maxBlock, idx);
    }
  });
  return maxBlock >= minBlock ? { minBlock, maxBlock } : undefined;
}

export function typoRangeToDomRange(index: TypoBlockSourceIndex, a: TypoViewPosition, b: TypoViewPosition): Range | null {
  const start = typoPositionToDomPoint(index, a);
  const end = typoPositionToDomPoint(index, b);
  if (!start || !end) return null;
  const range = document.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  return range;
}
