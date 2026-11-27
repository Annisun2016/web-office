import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyColumnWidthToTable,
  applyRowHeightToTableRow,
  bindTableGridResize,
  findResizableBorderAt,
  getLogicalColumnIndex
} from "../WriterTableResizer";

interface MockListener {
  type: string;
  handler: (event: unknown) => void;
}

class MockElement {
  public id = "";
  public className = "";
  public style: Record<string, string> = {};
  public colSpan = 1;
  public cells: MockElement[] = [];
  public rows: MockElement[] = [];
  public children: MockElement[] = [];
  public parentElement: MockElement | null = null;
  public listeners: MockListener[] = [];

  constructor(public tagName: string, public cellIndex = 0) {}

  public appendChild(child: MockElement): MockElement {
    child.parentElement = this;
    this.children.push(child);
    if (this.tagName === "TABLE" && child.tagName === "TR") {
      this.rows.push(child);
    } else if (this.tagName === "TR" && (child.tagName === "TD" || child.tagName === "TH")) {
      child.cellIndex = this.cells.length;
      this.cells.push(child);
    }
    return child;
  }

  public closest<T = MockElement>(selector: string): T | null {
    let current: MockElement | null = this;
    const upper = selector.toUpperCase();
    const tagList = upper.split(",").map((item) => item.trim());
    while (current) {
      if (tagList.includes(current.tagName)) {
        return current as unknown as T;
      }
      current = current.parentElement;
    }
    return null;
  }

  public contains(target: MockElement): boolean {
    let current: MockElement | null = target;
    while (current) {
      if (current === this) return true;
      current = current.parentElement;
    }
    return false;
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

  public getBoundingClientRect(): DOMRect {
    return {
      left: 100,
      top: 50,
      right: 200,
      bottom: 90,
      width: 100,
      height: 40,
      x: 100,
      y: 50,
      toJSON: () => {}
    };
  }
}

class MockWindow {
  public listeners: MockListener[] = [];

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

describe("WriterTableResizer 表格网格线交互拖拽调整行列尺寸", () => {
  const originalDocument = globalThis.document;
  const originalWindow = globalThis.window;
  let mockWin: MockWindow;
  let mockDocElements: Map<string, MockElement>;

  beforeEach(() => {
    mockWin = new MockWindow();
    mockDocElements = new Map();
    (globalThis as unknown as { window: unknown }).window = mockWin;
    (globalThis as unknown as { document: unknown }).document = {
      createElement: (tagName: string) => new MockElement(tagName),
      getElementById: (id: string) => mockDocElements.get(id) ?? null
    };
  });

  afterEach(() => {
    (globalThis as unknown as { document: unknown }).document = originalDocument;
    (globalThis as unknown as { window: unknown }).window = originalWindow;
  });

  function createTestTable(): { table: MockElement; row1: MockElement; row2: MockElement; cell11: MockElement; cell12: MockElement; cell21: MockElement; cell22: MockElement } {
    const table = new MockElement("TABLE");
    const row1 = new MockElement("TR");
    const row2 = new MockElement("TR");
    const cell11 = new MockElement("TD");
    const cell12 = new MockElement("TD");
    const cell21 = new MockElement("TD");
    const cell22 = new MockElement("TD");

    table.appendChild(row1);
    table.appendChild(row2);
    row1.appendChild(cell11);
    row1.appendChild(cell12);
    row2.appendChild(cell21);
    row2.appendChild(cell22);

    return { table, row1, row2, cell11, cell12, cell21, cell22 };
  }

  it("计算逻辑列索引（支持 colspan 偏移）", () => {
    const { cell11, cell12 } = createTestTable();
    expect(getLogicalColumnIndex(cell11 as unknown as HTMLTableCellElement)).toBe(0);
    expect(getLogicalColumnIndex(cell12 as unknown as HTMLTableCellElement)).toBe(1);

    cell11.colSpan = 2;
    expect(getLogicalColumnIndex(cell12 as unknown as HTMLTableCellElement)).toBe(2);
  });

  it("applyColumnWidthToTable 同步应用新列宽至整列所有单元格并遵守最小宽度", () => {
    const { table, cell11, cell21 } = createTestTable();
    applyColumnWidthToTable(table as unknown as HTMLTableElement, 0, 150);
    expect(cell11.style.width).toBe("150px");
    expect(cell21.style.width).toBe("150px");

    // 最小宽度边界约束 (20px)
    applyColumnWidthToTable(table as unknown as HTMLTableElement, 0, 5);
    expect(cell11.style.width).toBe("20px");
    expect(cell21.style.width).toBe("20px");
  });

  it("applyRowHeightToTableRow 同步应用新行高至整行所有单元格并遵守最小高度", () => {
    const { row1, cell11, cell12 } = createTestTable();
    applyRowHeightToTableRow(row1 as unknown as HTMLTableRowElement, 60);
    expect(row1.style.height).toBe("60px");
    expect(cell11.style.height).toBe("60px");
    expect(cell12.style.height).toBe("60px");

    // 最小行高边界约束 (16px)
    applyRowHeightToTableRow(row1 as unknown as HTMLTableRowElement, 8);
    expect(row1.style.height).toBe("16px");
    expect(cell11.style.height).toBe("16px");
  });

  it("findResizableBorderAt 边缘检测：右边框触发列调整、底边框触发行调整", () => {
    const { cell11 } = createTestTable();

    // 单元格 rect: left 100, top 50, right 200, bottom 90
    // 接近右边框 (clientX = 198, delta = 2 <= 4)
    const hitCol = findResizableBorderAt(cell11 as unknown as EventTarget, 198, 70);
    expect(hitCol).not.toBeNull();
    expect(hitCol?.direction).toBe("col");
    expect(hitCol?.colIndex).toBe(0);

    // 接近底边框 (clientY = 88, delta = 2 <= 4)
    const hitRow = findResizableBorderAt(cell11 as unknown as EventTarget, 150, 88);
    expect(hitRow).not.toBeNull();
    expect(hitRow?.direction).toBe("row");

    // 单元格内部中央 (clientX = 150, clientY = 70) 不触发
    const hitNone = findResizableBorderAt(cell11 as unknown as EventTarget, 150, 70);
    expect(hitNone).toBeNull();
  });

  it("bindTableGridResize 绑定拖拽交互，更新光标并在释放时触发 onMutated", () => {
    const pageEl = new MockElement("DIV");
    const { table, cell11, cell21 } = createTestTable();
    pageEl.appendChild(table);

    const onMutated = vi.fn();
    const cleanup = bindTableGridResize(pageEl as unknown as HTMLElement, onMutated);

    // 悬停在右边框切换光标为 col-resize
    pageEl.dispatchEvent({
      type: "mousemove",
      target: cell11,
      clientX: 198,
      clientY: 70
    });
    expect(pageEl.style.cursor).toBe("col-resize");

    // 按下鼠标开启拖拽
    pageEl.dispatchEvent({
      type: "mousedown",
      target: cell11,
      clientX: 200,
      clientY: 70,
      preventDefault: () => {}
    });

    // 拖动位移 +50px
    pageEl.dispatchEvent({
      type: "mousemove",
      clientX: 250,
      clientY: 70
    });
    // startWidth (100) + 50 = 150px
    expect(cell11.style.width).toBe("150px");
    expect(cell21.style.width).toBe("150px");

    // 释放鼠标
    mockWin.dispatchEvent({
      type: "mouseup"
    });
    expect(pageEl.style.cursor).toBe("");
    expect(onMutated).toHaveBeenCalledTimes(1);

    cleanup();
  });
});
