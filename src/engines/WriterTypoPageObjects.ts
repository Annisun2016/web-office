/**
 * 页面视图中的不透明块 (表格、图片、图形等) 编辑辅助。
 * 纸张上的克隆与编辑器中的源元素结构一一对应 (TypoPageRenderer 以 cloneNode(true) 生成，只去掉 id 与 contenteditable)，
 * 因此任一节点都可以按“子节点下标路径”在两者之间换算；光标与选区在克隆上测量、绘制，编辑作用于源元素。
 */

export interface DomPoint {
  node: Node;
  offset: number;
}

/** 页面坐标 (相对纸张左上角，CSS px)。 */
export interface PagePxRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

const CARET_PROBE_CLASS = "wo-typo-caret-probe";

function isSyntheticSpanPadNode(candidate: Node): boolean {
  return candidate instanceof HTMLElement && candidate.dataset.typoSpanPad === "1";
}

function realChildNodesOf(parent: Node): ChildNode[] {
  return Array.from(parent.childNodes).filter((child) => !isSyntheticSpanPadNode(child));
}

export function resolveSpanPadOriginCell(clonePadCell: HTMLElement, sourceRoot: HTMLElement): HTMLTableCellElement | null {
  if (!(sourceRoot instanceof HTMLTableElement)) return null;
  const originRowIdx = Number.parseInt(clonePadCell.dataset.originRow ?? "-1", 10);
  const originCellIdx = Number.parseInt(clonePadCell.dataset.originCell ?? "-1", 10);
  if (originRowIdx < 0 || originCellIdx < 0) return null;
  const rows: HTMLTableRowElement[] = [];
  for (const child of Array.from(sourceRoot.children)) {
    if (child instanceof HTMLTableRowElement) rows.push(child);
    else if (child.tagName === "THEAD" || child.tagName === "TBODY" || child.tagName === "TFOOT") {
      for (const inner of Array.from(child.children)) {
        if (inner instanceof HTMLTableRowElement) rows.push(inner);
      }
    }
  }
  return rows[originRowIdx]?.cells[originCellIdx] ?? null;
}

export function nodePath(root: Node, node: Node): number[] | null {
  const path: number[] = [];
  for (let cur: Node | null = node; cur && cur !== root; cur = cur.parentNode) {
    const parent: Node | null = cur.parentNode;
    if (!parent || isSyntheticSpanPadNode(cur)) return null;
    const realChildren = realChildNodesOf(parent);
    const childIdx = realChildren.indexOf(cur as ChildNode);
    if (childIdx < 0) return null;
    path.unshift(childIdx);
  }
  return node === root || root.contains(node) ? path : null;
}

export function resolveNodePath(root: Node, path: number[]): Node | null {
  let cur: Node | null = root;
  for (const i of path) {
    if (!cur) return null;
    const realChildren = realChildNodesOf(cur);
    cur = realChildren[i] ?? null;
    if (!cur) return null;
  }
  return cur;
}

/** 把 fromRoot 子树中的位置换算到 toRoot 子树中的对应位置。 */
export function mapPointBetween(fromRoot: Node, toRoot: Node, point: DomPoint): DomPoint | null {
  const path = nodePath(fromRoot, point.node);
  if (!path) return null;
  const node = resolveNodePath(toRoot, path);
  if (!node) return null;
  const max = node.nodeType === Node.TEXT_NODE ? (node.nodeValue ?? "").length : node.childNodes.length;
  return { node, offset: Math.min(point.offset, max) };
}

interface CaretPositionLike {
  offsetNode: Node;
  offset: number;
}

type DocumentWithCaretApis = Document & {
  caretPositionFromPoint?: (posX: number, posY: number) => CaretPositionLike | null;
  caretRangeFromPoint?: (posX2: number, posY2: number) => Range | null;
};

export function compareDomPoints(anchorPos: DomPoint, boundVal: DomPoint): number {
  if (anchorPos.node === boundVal.node) return anchorPos.offset - boundVal.offset;
  const range = document.createRange();
  range.setStart(anchorPos.node, anchorPos.offset);
  range.collapse(true);
  return -range.comparePoint(boundVal.node, boundVal.offset);
}

/** 按文档顺序排好的区间 (anchor 可能在 focus 之后)。 */
export function domRangeBetween(anchorPos2: DomPoint, boundVal2: DomPoint): Range {
  const [s, e] = compareDomPoints(anchorPos2, boundVal2) <= 0 ? [anchorPos2, boundVal2] : [boundVal2, anchorPos2];
  const range = document.createRange();
  range.setStart(s.node, s.offset);
  range.setEnd(e.node, e.offset);
  return range;
}

/** 屏幕坐标处的文字位置 (落在克隆上)。 */
export function caretPointFromClient(clientX: number, clientY: number): DomPoint | null {
  const doc = document as DocumentWithCaretApis;
  const pos = doc.caretPositionFromPoint?.(clientX, clientY);
  if (pos) return { node: pos.offsetNode, offset: pos.offset };
  const range = doc.caretRangeFromPoint?.(clientX, clientY);
  return range ? { node: range.startContainer, offset: range.startOffset } : null;
}

/** 纸张的显示比例 (页面视图设了 CSS zoom 时，屏幕坐标是纸张坐标乘以它)。 */
function displayScaleOf(pageEl: HTMLElement): number {
  const scale = pageEl.offsetWidth > 0 ? pageEl.getBoundingClientRect().width / pageEl.offsetWidth : 1;
  return scale > 0 ? scale : 1;
}

function toPagePx(rect: DOMRect, pageRect: DOMRect, scale: number): PagePxRect {
  return { left: (rect.left - pageRect.left) / scale, top: (rect.top - pageRect.top) / scale, width: rect.width / scale, height: rect.height / scale };
}

/**
 * 测量克隆中某个位置的光标框：在该处临时插入零宽探针，量完原样复原 (被拆开的文本节点重新合并)，
 * 保证克隆与源元素的节点结构不变。
 */
export function measureCaretInClone(point: DomPoint, pageEl: HTMLElement): { rect: PagePxRect; styleHost: Element } | null {
  const probe = document.createElement("span");
  probe.className = CARET_PROBE_CLASS;
  probe.textContent = "\u200b";
  const { node, offset } = point;
  let restore: () => void;
  if (node.nodeType === Node.TEXT_NODE) {
    const text = node as Text;
    const parent = text.parentNode;
    if (!parent) return null;
    if (offset <= 0) {
      parent.insertBefore(probe, text);
      restore = () => probe.remove();
    } else if (offset >= text.length) {
      parent.insertBefore(probe, text.nextSibling);
      restore = () => probe.remove();
    } else {
      const tail = text.splitText(offset);
      parent.insertBefore(probe, tail);
      restore = () => {
        probe.remove();
        text.appendData(tail.data);
        tail.remove();
      };
    }
  } else {
    node.insertBefore(probe, node.childNodes[offset] ?? null);
    restore = () => probe.remove();
  }
  const rect = probe.getBoundingClientRect();
  const styleHost = probe.parentElement ?? pageEl;
  restore();
  return { rect: toPagePx(rect, pageEl.getBoundingClientRect(), displayScaleOf(pageEl)), styleHost };
}

/** 克隆中一段选区的矩形 (页面坐标)。 */
export function measureRangeInClone(start: DomPoint, end: DomPoint, pageEl: HTMLElement): PagePxRect[] {
  const range = document.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  const pageRect = pageEl.getBoundingClientRect();
  const scale = displayScaleOf(pageEl);
  return Array.from(range.getClientRects())
    .filter((rowIdx) => rowIdx.width > 0.5 && rowIdx.height > 0.5)
    .map((rowIdx2) => toPagePx(rowIdx2, pageRect, scale));
}

export function elementRectInPage(el: Element, pageEl: HTMLElement): PagePxRect {
  return toPagePx(el.getBoundingClientRect(), pageEl.getBoundingClientRect(), displayScaleOf(pageEl));
}

/** 表格单元格的右边框附近 (列宽拖拽热区)。 */
export const COLUMN_RESIZE_HIT_PX = 4;

export function findResizableCellAt(target: EventTarget | null, clientX: number, scale = 1): HTMLTableCellElement | null {
  const cell = target instanceof Element ? target.closest<HTMLTableCellElement>("td, th") : null;
  if (!cell || !cell.closest(".wo-typo-opaque")) return null;
  return Math.abs(cell.getBoundingClientRect().right - clientX) <= COLUMN_RESIZE_HIT_PX * scale ? cell : null;
}

/** Tab / Shift+Tab 在表格中跳到的单元格 (按行优先顺序)。 */
export function adjacentTableCell(cell: HTMLTableCellElement, dir: 1 | -1): HTMLTableCellElement | null {
  const table = cell.closest("table");
  if (!table) return null;
  const cells = Array.from(table.querySelectorAll<HTMLTableCellElement>("td, th")).filter((colIdx) => colIdx.closest("table") === table);
  const next = cells[cells.indexOf(cell) + dir];
  return next ?? null;
}
