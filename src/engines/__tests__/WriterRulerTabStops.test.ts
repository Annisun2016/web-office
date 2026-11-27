import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  addTabStopToParagraph,
  createRulerTabStopElement,
  cycleRulerTabStopAlign,
  getRulerActiveTabStopAlign,
  handleRulerClickAddTabStop,
  parseParagraphTabStops,
  removeTabStopFromParagraph,
  serializeParagraphTabStops,
  setRulerActiveTabStopAlign,
  syncRulerTabStopsDisplay,
  updateTabStopInParagraph
} from "../WriterRulerTabStops";

interface MockListener {
  type: string;
  handler: (event: unknown) => void;
}

class MockElement {
  public id = "";
  public className = "";
  public title = "";
  public style: Record<string, string> = {};
  public dataset: Record<string, string | undefined> = {};
  public children: MockElement[] = [];
  public parentElement: MockElement | null = null;
  public listeners: MockListener[] = [];

  constructor(public tagName: string) {}

  public get firstElementChild(): MockElement | null {
    return this.children[0] ?? null;
  }

  public appendChild(child: MockElement): MockElement {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  public remove(): void {
    if (this.parentElement) {
      this.parentElement.children = this.parentElement.children.filter((child) => child !== this);
      this.parentElement = null;
    }
  }

  public addEventListener(type: string, handler: (event: unknown) => void): void {
    this.listeners.push({ type, handler });
  }

  public removeEventListener(type: string, handler: (event: unknown) => void): void {
    this.listeners = this.listeners.filter((item) => !(item.type === type && item.handler === handler));
  }

  public dispatchEvent(event: { type: string; [key: string]: unknown }): boolean {
    for (const listener of this.listeners) {
      if (listener.type === event.type) {
        listener.handler(event);
      }
    }
    return true;
  }

  public querySelectorAll<T = MockElement>(selector: string): T[] {
    const results: MockElement[] = [];
    const checkMatch = (el: MockElement): void => {
      if (selector.startsWith(".") && el.className.split(/\s+/).includes(selector.slice(1))) {
        results.push(el);
      }
      for (const child of el.children) {
        checkMatch(child);
      }
    };
    for (const child of this.children) {
      checkMatch(child);
    }
    return results as unknown as T[];
  }

  public querySelector<T = MockElement>(selector: string): T | null {
    return (this.querySelectorAll<T>(selector)[0] as T | undefined) ?? null;
  }

  public getBoundingClientRect(): DOMRect {
    return {
      left: 0,
      top: 0,
      right: 800,
      bottom: 22,
      width: 800,
      height: 22,
      x: 0,
      y: 0,
      toJSON: () => {}
    };
  }
}

class MockWindow {
  public listeners: MockListener[] = [];

  public getSelection(): null {
    return null;
  }

  public addEventListener(type: string, handler: (event: unknown) => void): void {
    this.listeners.push({ type, handler });
  }

  public removeEventListener(type: string, handler: (event: unknown) => void): void {
    this.listeners = this.listeners.filter((item) => !(item.type === type && item.handler === handler));
  }

  public dispatchEvent(event: { type: string; [key: string]: unknown }): boolean {
    for (const listener of this.listeners) {
      if (listener.type === event.type) {
        listener.handler(event);
      }
    }
    return true;
  }
}

describe("WriterRulerTabStops 标尺制表位交互与段落同步", () => {
  const originalDocument = globalThis.document;
  const originalWindow = globalThis.window;
  let mockWin: MockWindow;

  beforeEach(() => {
    mockWin = new MockWindow();
    (globalThis as unknown as { window: unknown }).window = mockWin;
    (globalThis as unknown as { document: unknown }).document = {
      createElement: (tagName: string) => new MockElement(tagName),
      getElementById: () => null
    };
  });

  afterEach(() => {
    (globalThis as unknown as { document: unknown }).document = originalDocument;
    (globalThis as unknown as { window: unknown }).window = originalWindow;
  });

  it("对齐类型状态管理与循环切换", () => {
    setRulerActiveTabStopAlign("left");
    expect(getRulerActiveTabStopAlign()).toBe("left");

    expect(cycleRulerTabStopAlign()).toBe("center");
    expect(cycleRulerTabStopAlign()).toBe("right");
    expect(cycleRulerTabStopAlign()).toBe("decimal");
    expect(cycleRulerTabStopAlign()).toBe("left");
  });

  it("段落 data-wo-tab-stops 解析、序列化与存储", () => {
    const pEl = new MockElement("p");
    expect(parseParagraphTabStops(pEl as unknown as HTMLElement)).toEqual([]);

    pEl.dataset.woTabStops = JSON.stringify([
      { posTw: 2880, align: "right", leader: "dotted" },
      { posTw: 1440, align: "left", leader: "none" }
    ]);
    const parsed = parseParagraphTabStops(pEl as unknown as HTMLElement);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]?.posTw).toBe(1440);
    expect(parsed[1]?.posTw).toBe(2880);

    const serialized = serializeParagraphTabStops(parsed);
    expect(serialized).toContain('"posTw":1440');
    expect(serialized).toContain('"posTw":2880');
  });

  it("段落制表位增删改逻辑", () => {
    const pEl = new MockElement("p");
    addTabStopToParagraph(pEl as unknown as HTMLElement, { posTw: 1000, align: "left", leader: "none" });
    addTabStopToParagraph(pEl as unknown as HTMLElement, { posTw: 2500, align: "center", leader: "none" });

    let stops = parseParagraphTabStops(pEl as unknown as HTMLElement);
    expect(stops).toHaveLength(2);
    expect(stops[0]?.posTw).toBe(1000);
    expect(stops[1]?.posTw).toBe(2500);

    updateTabStopInParagraph(pEl as unknown as HTMLElement, 1000, 1200);
    stops = parseParagraphTabStops(pEl as unknown as HTMLElement);
    expect(stops[0]?.posTw).toBe(1200);

    removeTabStopFromParagraph(pEl as unknown as HTMLElement, 2500);
    stops = parseParagraphTabStops(pEl as unknown as HTMLElement);
    expect(stops).toHaveLength(1);
    expect(stops[0]?.posTw).toBe(1200);

    removeTabStopFromParagraph(pEl as unknown as HTMLElement, 1200);
    expect(pEl.dataset.woTabStops).toBeUndefined();
  });

  it("生成制表位 DOM 标记与对齐类名", () => {
    const marker = createRulerTabStopElement({ posTw: 1440, align: "center", leader: "none" }, 120);
    expect(marker.className).toContain("wo-ruler-tab-stop");
    expect(marker.className).toContain("wo-tab-align-center");
    expect(marker.dataset.posTw).toBe("1440");
    expect(marker.dataset.align).toBe("center");
    expect(marker.style.left).toBe("120px");
    expect(marker.title).toContain("居中");
  });

  it("单击标尺添加制表位，并做越界与碰撞检查", () => {
    const rulerEl = new MockElement("div");
    const pageEl = new MockElement("div");
    const pEl = new MockElement("p");
    pEl.className = "wo-paragraph";
    pageEl.appendChild(pEl);

    setRulerActiveTabStopAlign("left");
    const onApply = vi.fn();

    // 越界点击（在左边距 90px 以内）
    const outLeft = handleRulerClickAddTabStop(
      50,
      rulerEl as unknown as HTMLElement,
      pageEl as unknown as HTMLElement,
      90,
      800,
      90,
      onApply
    );
    expect(outLeft).toBe(false);

    // 正常版心内点击 (200px)
    const success = handleRulerClickAddTabStop(
      200,
      rulerEl as unknown as HTMLElement,
      pageEl as unknown as HTMLElement,
      90,
      800,
      90,
      onApply
    );
    expect(success).toBe(true);
    expect(onApply).toHaveBeenCalled();

    const markers = rulerEl.querySelectorAll(".wo-ruler-tab-stop");
    expect(markers).toHaveLength(1);
    const savedStops = parseParagraphTabStops(pEl as unknown as HTMLElement);
    expect(savedStops).toHaveLength(1);
    // (200 - 90) * 15 = 1650 twips
    expect(savedStops[0]?.posTw).toBe(1650);

    // 碰撞点击（距 200px 仅 2px）
    const collide = handleRulerClickAddTabStop(
      202,
      rulerEl as unknown as HTMLElement,
      pageEl as unknown as HTMLElement,
      90,
      800,
      90,
      onApply
    );
    expect(collide).toBe(false);
  });

  it("syncRulerTabStopsDisplay 将段落制表位动态还原到标尺", () => {
    const rulerEl = new MockElement("div");
    const pageEl = new MockElement("div");
    const pEl = new MockElement("p");
    pEl.dataset.woTabStops = JSON.stringify([
      { posTw: 1500, align: "left", leader: "none" },
      { posTw: 3000, align: "right", leader: "dotted" }
    ]);
    pageEl.appendChild(pEl);

    syncRulerTabStopsDisplay(
      rulerEl as unknown as HTMLElement,
      pageEl as unknown as HTMLElement,
      90,
      800,
      90,
      () => {}
    );
    const markers = rulerEl.querySelectorAll<HTMLElement>(".wo-ruler-tab-stop");
    expect(markers).toHaveLength(2);
    // 90 + 1500/15 = 190px
    expect(markers[0]?.style.left).toBe("190px");
    // 90 + 3000/15 = 290px
    expect(markers[1]?.style.left).toBe("290px");
  });

  it("拖出标尺下方阈值释放时，自动删除该制表位", () => {
    const rulerEl = new MockElement("div");
    const pageEl = new MockElement("div");
    const pEl = new MockElement("p");
    pEl.dataset.woTabStops = JSON.stringify([{ posTw: 1500, align: "left", leader: "none" }]);
    pageEl.appendChild(pEl);

    const onApply = vi.fn();
    syncRulerTabStopsDisplay(
      rulerEl as unknown as HTMLElement,
      pageEl as unknown as HTMLElement,
      90,
      800,
      90,
      onApply
    );
    const marker = rulerEl.querySelector<HTMLElement>(".wo-ruler-tab-stop")!;
    expect(marker).toBeTruthy();

    // 触发 mousedown
    (marker as unknown as MockElement).dispatchEvent({
      type: "mousedown",
      clientX: 190,
      clientY: 10,
      stopPropagation: () => {},
      preventDefault: () => {}
    });

    // 模拟向下拖动超出阈值 (> 22 + 24 = 46)
    mockWin.dispatchEvent({
      type: "mousemove",
      clientX: 190,
      clientY: 60
    });
    expect(marker.style.opacity).toBe("0.3");

    // 模拟 mouseup 释放
    mockWin.dispatchEvent({
      type: "mouseup",
      clientX: 190,
      clientY: 60
    });

    // 制表位被移除
    expect(rulerEl.querySelector(".wo-ruler-tab-stop")).toBeNull();
    const remainingStops = parseParagraphTabStops(pEl as unknown as HTMLElement);
    expect(remainingStops).toHaveLength(0);
    expect(onApply).toHaveBeenCalled();
  });
});
