import type { TypoPage } from "./TypoPaginator";
import type { TypoLayoutEnvironment } from "./TypoParagraphLayouter";
import { renderTypoPage, type TypoPageDecorations } from "./TypoPageRenderer";

export interface VirtualPageMetrics {
  pageIndex: number;
  topPx: number;
  heightPx: number;
  widthPx: number;
}

export interface VirtualPagingState {
  totalPages: number;
  totalHeightPx: number;
  visibleStartIndex: number;
  visibleEndIndex: number;
  activeDomNodesCount: number;
}

export interface VirtualPagingOptions {
  viewportEl: HTMLElement;
  stageEl: HTMLElement;
  pages: TypoPage[];
  totalPages?: number;
  env: TypoLayoutEnvironment;
  deco: TypoPageDecorations;
  pageGapPx?: number;
  overscanCount?: number;
  lineNumbers?: ReadonlyArray<number | null> | null;
}

export interface VirtualPagingController {
  getState: () => VirtualPagingState;
  updateScroll: (scrollTop: number, clientHeight?: number) => void;
  updatePages: (newPages: TypoPage[], newTotalPages?: number) => void;
  destroy: () => void;
}

const DEFAULT_PAGE_GAP_PX = 16;
const DEFAULT_OVERSCAN = 2;
const TWIPS_TO_PX = 96 / 1440;

export function calculatePageOffsets(
  pages: readonly TypoPage[],
  pageGapPx = DEFAULT_PAGE_GAP_PX
): VirtualPageMetrics[] {
  const metrics: VirtualPageMetrics[] = [];
  let currentTop = 0;

  for (let i = 0; i < pages.length; i++) {
    const page = pages[i];
    const hTw = page.sectionHeightTw ?? 16838;
    const wTw = page.sectionWidthTw ?? 11906;
    const hPx = Math.round(hTw * TWIPS_TO_PX);
    const wPx = Math.round(wTw * TWIPS_TO_PX);

    metrics.push({
      pageIndex: i,
      topPx: currentTop,
      heightPx: hPx,
      widthPx: wPx
    });
    currentTop += hPx + pageGapPx;
  }
  return metrics;
}

export function findVisiblePageRange(
  metrics: readonly VirtualPageMetrics[],
  scrollTop: number,
  viewportHeight: number,
  overscanCount = DEFAULT_OVERSCAN
): { startIndex: number; endIndex: number } {
  const total = metrics.length;
  if (total === 0) return { startIndex: 0, endIndex: 0 };

  const viewTop = Math.max(0, scrollTop);
  const viewBottom = viewTop + viewportHeight;

  let low = 0;
  let high = total - 1;
  let firstVisible = 0;

  while (low <= high) {
    const mid = (low + high) >> 1;
    const m = metrics[mid];
    if (m.topPx + m.heightPx >= viewTop) {
      firstVisible = mid;
      high = mid - 1;
    } else {
      low = mid + 1;
    }
  }

  let lastVisible = firstVisible;
  for (let i = firstVisible; i < total; i++) {
    if (metrics[i].topPx <= viewBottom) {
      lastVisible = i;
    } else {
      break;
    }
  }

  const startIndex = Math.max(0, firstVisible - overscanCount);
  const endIndex = Math.min(total - 1, lastVisible + overscanCount);
  return { startIndex, endIndex };
}

export class VirtualPageNodePool {
  private pool: HTMLElement[] = [];

  public acquire(): HTMLElement {
    const el = this.pool.pop();
    if (el) {
      el.replaceChildren();
      return el;
    }
    const created = document.createElement("div");
    created.className = "wo-typo-page wo-virtual-recycled";
    return created;
  }

  public release(el: HTMLElement): void {
    el.replaceChildren();
    el.remove();
    this.pool.push(el);
  }

  public clear(): void {
    this.pool = [];
  }
}

function syncVirtualPageDomWindow(
  spacer: HTMLElement,
  pages: readonly TypoPage[],
  metrics: ReturnType<typeof calculatePageOffsets>,
  totalPages: number,
  startIndex: number,
  endIndex: number,
  mountedNodes: Map<number, HTMLElement>,
  nodePool: VirtualPageNodePool,
  options: VirtualPagingOptions
): void {
  const totalH = metrics.length > 0 ? metrics[metrics.length - 1].topPx + metrics[metrics.length - 1].heightPx : 0;
  spacer.style.height = `${totalH}px`;
  for (const [idx, node] of Array.from(mountedNodes.entries())) {
    if (idx < startIndex || idx > endIndex) {
      nodePool.release(node);
      mountedNodes.delete(idx);
    }
  }
  for (let i = startIndex; i <= endIndex && i < pages.length; i++) {
    if (!mountedNodes.has(i)) {
      const pageNode = renderTypoPage(pages[i], totalPages, options.env, options.deco, options.lineNumbers ?? null);
      pageNode.style.cssText += `;position:absolute;top:${metrics[i].topPx}px;left:50%;transform:translateX(-50%);`;
      spacer.appendChild(pageNode);
      mountedNodes.set(i, pageNode);
    }
  }
}

export function mountVirtualPagingPipeline(
  options: VirtualPagingOptions
): VirtualPagingController {
  const { viewportEl, stageEl } = options;
  let pages = options.pages;
  let totalPages = options.totalPages ?? pages.length;
  let metrics = calculatePageOffsets(pages, options.pageGapPx);
  const overscan = options.overscanCount ?? DEFAULT_OVERSCAN;
  const nodePool = new VirtualPageNodePool();
  const mountedNodes = new Map<number, HTMLElement>();
  const spacer = Object.assign(document.createElement("div"), { className: "wo-virtual-paging-spacer" });
  spacer.style.cssText = "position:relative;width:100%;";
  stageEl.appendChild(spacer);

  let currentClientHeight = viewportEl.clientHeight || 900;
  let currentRange = { startIndex: 0, endIndex: 0 };
  const applyLayout = (scrollTop: number, clientHeight: number): void => {
    currentClientHeight = clientHeight;
    currentRange = findVisiblePageRange(metrics, scrollTop, clientHeight, overscan);
    syncVirtualPageDomWindow(spacer, pages, metrics, totalPages, currentRange.startIndex, currentRange.endIndex, mountedNodes, nodePool, options);
  };
  const handleScroll = (): void => applyLayout(viewportEl.scrollTop, viewportEl.clientHeight || 900);
  viewportEl.addEventListener("scroll", handleScroll, { passive: true });
  applyLayout(viewportEl.scrollTop, viewportEl.clientHeight || 900);

  const clearMountedPool = (): void => {
    mountedNodes.forEach((node) => nodePool.release(node));
    mountedNodes.clear();
  };
  return {
    getState: () => ({
      totalPages: pages.length,
      totalHeightPx: metrics.length > 0 ? metrics[metrics.length - 1].topPx + metrics[metrics.length - 1].heightPx : 0,
      visibleStartIndex: currentRange.startIndex,
      visibleEndIndex: currentRange.endIndex,
      activeDomNodesCount: mountedNodes.size
    }),
    updateScroll: (st: number, ch?: number) => { viewportEl.scrollTop = st; applyLayout(st, ch ?? currentClientHeight); },
    updatePages: (newPages: TypoPage[], newTotal?: number) => {
      pages = newPages; totalPages = newTotal ?? newPages.length;
      metrics = calculatePageOffsets(pages, options.pageGapPx);
      clearMountedPool(); applyLayout(viewportEl.scrollTop, viewportEl.clientHeight || 900);
    },
    destroy: () => { viewportEl.removeEventListener("scroll", handleScroll); clearMountedPool(); nodePool.clear(); spacer.remove(); }
  };
}
