import { t } from "../i18n";
import { buildCleanBlankTableHtml } from "./WriterDropCapAndTableDialogs";
import { insertBlockHtmlAtActiveCaret } from "./WriterSelectionEngine";
import { listPageManagedObjects } from "./WriterSelectionPane";
import { findSelectableWriterObject } from "./WriterObjectAndTableEngine";
import { resolveCaretLine, twipsToCssPx, type TypoBlockSourceIndex, type TypoLayoutEnvironment, type TypoViewIndex, type TypoViewPosition } from "./typo";
import { nodePath, resolveNodePath } from "./WriterTypoPageObjects";

export interface PageBoxMetric {
  leftPx: number;
  topPx: number;
  widthPx: number;
  heightPx: number;
}

const MIRROR_MODE_CLASSES = [
  "wo-table-dashed-selection",
  "wo-select-objects-mode",
  "wo-draw-table-mode",
  "wo-para-layout-mode",
  "wo-show-para-handles",
  "wo-show-table-gridlines",
  "wo-hide-review-markup",
  "wo-hide-comments"
] as const;

/** 将源编辑器根节点上的交互模式类名同步到页面视图根节点。 */
export function syncArticleModesToPageView(article: HTMLElement, pageViewRoot: HTMLElement): void {
  for (const className of MIRROR_MODE_CLASSES) {
    pageViewRoot.classList.toggle(className, article.classList.contains(className));
  }
}

/** 按各页真实排版环境与网格列数（支持单列与双页/多页左右并排）计算纸张几何序列。 */
export function computePageMetrics(
  index: TypoViewIndex,
  gapPx: number,
  gridColumns = 1
): { boxes: PageBoxMetric[]; maxWidthPx: number; totalHeightPx: number } {
  const cols = Math.max(1, Math.round(gridColumns));
  const boxes: PageBoxMetric[] = [];
  let cursorTopPx = 0;
  let maxWidthPx = 0;
  for (let rowStart = 0; rowStart < index.pageCount; rowStart += cols) {
    let rowLeftPx = 0;
    let rowHeightPx = 0;
    const rowEnd = Math.min(index.pageCount, rowStart + cols);
    for (let i = rowStart; i < rowEnd; i += 1) {
      const pageEnv = index.pageEnvs[i] ?? index.env;
      const widthPx = twipsToCssPx(pageEnv.section.pageWidthTw);
      const heightPx = twipsToCssPx(pageEnv.section.pageHeightTw);
      boxes.push({ leftPx: rowLeftPx, topPx: cursorTopPx, widthPx, heightPx });
      rowLeftPx += widthPx + gapPx;
      rowHeightPx = Math.max(rowHeightPx, heightPx);
    }
    const rowTotalWidth = Math.max(0, rowLeftPx - gapPx);
    maxWidthPx = Math.max(maxWidthPx, rowTotalWidth);
    cursorTopPx += rowHeightPx + gapPx;
  }
  const totalHeightPx = Math.max(0, cursorTopPx - gapPx);
  return { boxes, maxWidthPx, totalHeightPx };
}

/** 根据源文档节点反查其在当前物理分页中的 1-based 页码。 */
export function resolveSourceNodePageNumber(
  index: TypoViewIndex | null,
  sources: TypoBlockSourceIndex,
  targetNode: Node
): number | null {
  if (!index) return null;
  let blockIdx = -1;
  for (let i = 0; i < sources.blocks.length; i += 1) {
    const srcEl = sources.blocks[i]?.source;
    if (srcEl && (srcEl === targetNode || srcEl.contains(targetNode))) {
      blockIdx = i;
      break;
    }
  }
  if (blockIdx < 0) return null;
  const line = index.linesByBlock.get(blockIdx)?.[0];
  if (line) return line.pageIndex + 1;
  const opaqueHit = index.boxes.find((item) => item.block === blockIdx);
  return opaqueHit ? opaqueHit.pageIndex + 1 : null;
}

export function resolvePageEnvAt(index: TypoViewIndex | null, pageIndex: number): TypoLayoutEnvironment | null {
  if (!index) return null;
  return index.pageEnvs[pageIndex] ?? index.env;
}

interface MarqueeDragParams {
  downEvent: MouseEvent;
  article: HTMLElement;
  pagesHost: HTMLElement;
  sources: TypoBlockSourceIndex;
  onSelectPrimaryObject: (blockIndex: number, srcEl: HTMLElement) => void;
  onClickFallback: (upEvent: MouseEvent) => void;
}

function rectsIntersect(first: DOMRect, second: { left: number; top: number; right: number; bottom: number }): boolean {
  return first.right >= second.left && first.left <= second.right && first.bottom >= second.top && first.top <= second.bottom;
}

function collectIntersectedManagedObjects(
  pagesHost: HTMLElement,
  article: HTMLElement,
  sources: TypoBlockSourceIndex,
  marqueeRect: { left: number; top: number; right: number; bottom: number }
): Array<{ block: number; element: HTMLElement }> {
  const hits: Array<{ block: number; element: HTMLElement }> = [];
  listPageManagedObjects(article).forEach((el) => {
    delete el.dataset.woMultiSelected;
  });
  const clones = pagesHost.querySelectorAll<HTMLElement>(".wo-typo-opaque[data-typo-block]");
  for (const cloneEl of clones) {
    const blockIdx = Number(cloneEl.dataset.typoBlock);
    const sourceRoot = Number.isInteger(blockIdx) ? sources.blocks[blockIdx]?.source : undefined;
    if (!sourceRoot) continue;
    const selectableClone = findSelectableWriterObject(cloneEl) ?? cloneEl;
    if (!rectsIntersect(selectableClone.getBoundingClientRect(), marqueeRect)) continue;
    const relPath = nodePath(cloneEl, selectableClone);
    const mapped = relPath ? resolveNodePath(sourceRoot, relPath) : null;
    const srcTarget = mapped instanceof HTMLElement ? mapped : sourceRoot;
    srcTarget.dataset.woMultiSelected = "1";
    hits.push({ block: blockIdx, element: srcTarget });
  }
  return hits;
}

function createMarqueeOverlay(): HTMLDivElement {
  const box = document.createElement("div");
  box.className = "wo-object-marquee-box";
  box.style.display = "none";
  document.body.appendChild(box);
  return box;
}

function updateMarqueeBounds(box: HTMLDivElement, startX: number, startY: number, curX: number, curY: number): void {
  box.style.display = "block";
  box.style.left = `${Math.min(startX, curX)}px`;
  box.style.top = `${Math.min(startY, curY)}px`;
  box.style.width = `${Math.abs(curX - startX)}px`;
  box.style.height = `${Math.abs(curY - startY)}px`;
}

/** 在「选择对象」模式下拖拽绘制虚线框并多选命中的页面对象。 */
export function startObjectMarqueeDrag(params: MarqueeDragParams): void {
  const startX = params.downEvent.clientX;
  const startY = params.downEvent.clientY;
  const box = createMarqueeOverlay();
  let hasMoved = false;

  const handleMove = (moveEv: MouseEvent): void => {
    const deltaMax = Math.max(Math.abs(moveEv.clientX - startX), Math.abs(moveEv.clientY - startY));
    if (!hasMoved && deltaMax < 4) return;
    hasMoved = true;
    updateMarqueeBounds(box, startX, startY, moveEv.clientX, moveEv.clientY);
  };

  const handleUp = (upEv: MouseEvent): void => {
    window.removeEventListener("mousemove", handleMove);
    window.removeEventListener("mouseup", handleUp);
    box.remove();
    if (!hasMoved) {
      params.onClickFallback(upEv);
      return;
    }
    const rect = {
      left: Math.min(startX, upEv.clientX),
      right: Math.max(startX, upEv.clientX),
      top: Math.min(startY, upEv.clientY),
      bottom: Math.max(startY, upEv.clientY)
    };
    const hits = collectIntersectedManagedObjects(params.pagesHost, params.article, params.sources, rect);
    if (hits.length > 0) params.onSelectPrimaryObject(hits[0].block, hits[0].element);
  };

  window.addEventListener("mousemove", handleMove);
  window.addEventListener("mouseup", handleUp);
}

interface ParagraphHandleDrawParams {
  article: HTMLElement;
  index: TypoViewIndex | null;
  focusPos: TypoViewPosition | null;
  sources: TypoBlockSourceIndex;
  overlayOf: (pageIndex: number) => HTMLElement | null;
  onToggleParaLayout: () => void;
  onInsertParagraphAfter: (sourceBlock: HTMLElement) => void;
}

function buildParaHandleButton(
  className: string,
  textContent: string,
  title: string,
  leftPx: number,
  topPx: number,
  onClick: () => void
): HTMLButtonElement {
  const btn = Object.assign(document.createElement("button"), { type: "button", className, textContent, title });
  btn.style.cssText = `left:${leftPx}px;top:${topPx}px;`;
  btn.addEventListener("mousedown", (ev) => ev.stopPropagation());
  btn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    onClick();
  });
  return btn;
}

/** 段落布局模式或小加号模式开启时，在当前段落左侧绘出章鱼按钮与新建段落加号柄。 */
export function paintParagraphModeHandles(params: ParagraphHandleDrawParams): void {
  const isParaLayout = params.article.classList.contains("wo-para-layout-mode");
  const isShowPlus = params.article.classList.contains("wo-show-para-handles");
  if (!isParaLayout && !isShowPlus) return;
  if (!params.index || !params.focusPos) return;
  const caretLine = resolveCaretLine(params.index, params.focusPos);
  if (!caretLine) return;
  const overlay = params.overlayOf(caretLine.pageIndex);
  const srcBlock = params.sources.blocks[caretLine.block]?.source;
  if (!overlay || !srcBlock) return;
  const leftPx = Math.max(4, twipsToCssPx(caretLine.leftTw) - 24);
  const topPx = twipsToCssPx(caretLine.topTw);
  overlay.appendChild(
    buildParaHandleButton("wo-para-octopus-btn", "¶", t("writer.outlineAndPara.paraOctopusTip"), leftPx, topPx, params.onToggleParaLayout)
  );
  overlay.appendChild(
    buildParaHandleButton("wo-para-plus-handle", "+", t("writer.outlineAndPara.paraPlusTip"), leftPx, topPx + 22, () => {
      params.onInsertParagraphAfter(srcBlock);
    })
  );
}

/** 在页面视图处于「绘制表格（wo-draw-table-mode）」时，拖拽框绘或单击生成空白表格并退出绘表模式。 */
export function startPageViewDrawTableDrag(
  downEvent: MouseEvent,
  article: HTMLElement,
  onTableDrawn: () => void
): void {
  const startX = downEvent.clientX;
  const startY = downEvent.clientY;
  const boxEl = document.createElement("div");
  boxEl.className = "wo-object-marquee-box";
  boxEl.style.left = `${startX}px`;
  boxEl.style.top = `${startY}px`;
  document.body.appendChild(boxEl);
  const onMove = (moveEv: MouseEvent): void => {
    boxEl.style.left = `${Math.min(startX, moveEv.clientX)}px`;
    boxEl.style.top = `${Math.min(startY, moveEv.clientY)}px`;
    boxEl.style.width = `${Math.abs(moveEv.clientX - startX)}px`;
    boxEl.style.height = `${Math.abs(moveEv.clientY - startY)}px`;
  };
  const onUp = (upEv: MouseEvent): void => {
    window.removeEventListener("mousemove", onMove);
    window.removeEventListener("mouseup", onUp);
    boxEl.remove();
    const cols = Math.max(2, Math.min(6, Math.round(Math.abs(upEv.clientX - startX) / 90) || 2));
    const rows = Math.max(2, Math.min(8, Math.round(Math.abs(upEv.clientY - startY) / 34) || 2));
    insertBlockHtmlAtActiveCaret(article, buildCleanBlankTableHtml(cols, rows, "fixed"));
    article.classList.remove("wo-draw-table-mode");
    onTableDrawn();
  };
  window.addEventListener("mousemove", onMove);
  window.addEventListener("mouseup", onUp);
}
