import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  calculatePageOffsets,
  findVisiblePageRange,
  VirtualPageNodePool,
  mountVirtualPagingPipeline,
  type VirtualPagingOptions
} from "../TypoVirtualPagingPipeline";
import type { TypoPage } from "../TypoPaginator";
import type { TypoPageDecorations } from "../TypoPageRenderer";
import { NORMAL_ENV } from "./fixtures";

type MockChild = MockDomNode | MockTextNode;

class MockTextNode {
  public nodeType = 3;
  public parentNode: MockDomNode | null = null;
  public nodeValue: string;

  constructor(text: string) {
    this.nodeValue = text;
  }

  get textContent(): string {
    return this.nodeValue;
  }

  public remove(): void {
    if (this.parentNode) {
      const idx = this.parentNode.childNodes.indexOf(this);
      if (idx !== -1) this.parentNode.childNodes.splice(idx, 1);
      this.parentNode = null;
    }
  }
}

class MockDomNode {
  public tagName: string;
  public attributes: Map<string, string> = new Map();
  public childNodes: MockChild[] = [];
  public parentNode: MockDomNode | null = null;
  public nodeType = 1;
  public style: Record<string, string> = {};
  public scrollTop = 0;
  public clientHeight = 900;
  public dataset: Record<string, string> = {};

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }

  get className(): string {
    return this.getAttribute("class") || "";
  }

  set className(val: string) {
    this.setAttribute("class", val);
  }

  public replaceChildren(): void {
    for (const c of this.childNodes) {
      c.parentNode = null;
    }
    this.childNodes = [];
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name.toLowerCase()) ?? null;
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name.toLowerCase(), value);
  }

  public appendChild<T extends MockChild>(child: T): T {
    child.remove();
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }

  public remove(): void {
    if (this.parentNode) {
      const idx = this.parentNode.childNodes.indexOf(this);
      if (idx !== -1) {
        this.parentNode.childNodes.splice(idx, 1);
      }
      this.parentNode = null;
    }
  }

  public querySelectorAll(_selector: string): MockDomNode[] {
    const results: MockDomNode[] = [];
    const traverse = (node: MockDomNode) => {
      for (const child of node.childNodes) {
        if (child.nodeType === 1) {
          const domChild = child as MockDomNode;
          results.push(domChild);
          traverse(domChild);
        }
      }
    };
    traverse(this);
    return results;
  }

  public addEventListener = vi.fn();
  public removeEventListener = vi.fn();
}

function createDummyTypoPage(index: number): TypoPage {
  return {
    index,
    items: [],
    usedHeightTw: 16838,
    sectionHeightTw: 16838, // 约 1122.5 px
    sectionWidthTw: 11906,
    footnotes: []
  };
}

describe("TypoVirtualPagingPipeline - 超大长文档虚拟视窗与 DOM 节点池", () => {
  beforeEach(() => {
    vi.stubGlobal("document", {
      createElement: (tag: string) => new MockDomNode(tag)
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("calculatePageOffsets 应基于 twips 尺寸和间距计算递增偏移指标", () => {
    const pages: TypoPage[] = [createDummyTypoPage(0), createDummyTypoPage(1), createDummyTypoPage(2)];
    const metrics = calculatePageOffsets(pages, 20);

    expect(metrics.length).toBe(3);
    expect(metrics[0].topPx).toBe(0);
    expect(metrics[0].heightPx).toBe(1123);
    expect(metrics[1].topPx).toBe(1123 + 20);
    expect(metrics[2].topPx).toBe((1123 + 20) * 2);
  });

  it("findVisiblePageRange 利用二分查找以 O(log N) 检索视口包含的页面", () => {
    const pages = Array.from({ length: 50 }, (_, i) => createDummyTypoPage(i));
    const metrics = calculatePageOffsets(pages, 16);

    const rangeAtTop = findVisiblePageRange(metrics, 0, 800, 1);
    expect(rangeAtTop.startIndex).toBe(0);
    expect(rangeAtTop.endIndex).toBe(1);

    const page10Top = metrics[10].topPx;
    const rangeAtPage10 = findVisiblePageRange(metrics, page10Top + 100, 800, 2);
    expect(rangeAtPage10.startIndex).toBe(8);
    expect(rangeAtPage10.endIndex).toBe(12);
  });

  it("VirtualPageNodePool 支持节点借出、回收与复用", () => {
    const pool = new VirtualPageNodePool();
    const nodeA = pool.acquire();
    expect(nodeA.className).toContain("wo-typo-page");

    pool.release(nodeA);
    const nodeB = pool.acquire();
    expect(nodeB).toBe(nodeA);

    pool.clear();
  });

  it("mountVirtualPagingPipeline 在百页文档下仅挂载少量物理 DOM 节点并在滚动时动态复用", () => {
    const hundredPages = Array.from({ length: 100 }, (_, i) => createDummyTypoPage(i));
    const viewport = new MockDomNode("DIV");
    viewport.clientHeight = 1000;
    viewport.scrollTop = 0;
    const stage = new MockDomNode("DIV");

    const mockDeco: TypoPageDecorations = {
      headerText: "",
      footerTemplate: "",
      headerBottomRule: false,
      watermarkText: "",
      showCropMarks: false
    };

    const pipelineOptions: VirtualPagingOptions = {
      viewportEl: viewport as unknown as HTMLElement,
      stageEl: stage as unknown as HTMLElement,
      pages: hundredPages,
      env: NORMAL_ENV,
      deco: mockDeco,
      overscanCount: 1
    };

    const controller = mountVirtualPagingPipeline(pipelineOptions);
    const initialState = controller.getState();

    expect(initialState.totalPages).toBe(100);
    expect(initialState.activeDomNodesCount).toBeLessThanOrEqual(4);
    expect(initialState.visibleStartIndex).toBe(0);

    const midScrollTop = 50 * (1123 + 16);
    controller.updateScroll(midScrollTop, 1000);
    const scrolledState = controller.getState();

    expect(scrolledState.visibleStartIndex).toBeGreaterThan(45);
    expect(scrolledState.activeDomNodesCount).toBeLessThanOrEqual(5);

    controller.destroy();
  });
});
