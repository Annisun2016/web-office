import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  calcSpreadPageIndices,
  formatSpreadPageIndicator,
  renderBookPageCard,
  renderBookModeHtml,
  enterWriterBookReadingMode,
  exitWriterBookReadingMode
} from "../WriterBookReadingModeEngine";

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
  public id = "";
  public style: Record<string, string> = {};
  public innerHTMLInternal = "";

  constructor(tagName: string, text = "") {
    this.tagName = tagName.toUpperCase();
    if (text) {
      this.appendChild(new MockTextNode(text));
    }
  }

  get innerHTML(): string {
    return this.innerHTMLInternal;
  }

  set innerHTML(val: string) {
    this.innerHTMLInternal = val;
  }

  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join("");
  }

  get classList() {
    const self = this;
    return {
      contains(cls: string): boolean {
        const list = (self.getAttribute("class") || "").split(/\s+/).filter(Boolean);
        return list.includes(cls);
      },
      add(cls: string): void {
        const set = new Set((self.getAttribute("class") || "").split(/\s+/).filter(Boolean));
        set.add(cls);
        self.setAttribute("class", Array.from(set).join(" "));
      },
      remove(cls: string): void {
        const set = new Set((self.getAttribute("class") || "").split(/\s+/).filter(Boolean));
        set.delete(cls);
        self.setAttribute("class", Array.from(set).join(" "));
      }
    };
  }

  public getAttribute(name: string): string | null {
    if (name.toLowerCase() === "id") return this.id || null;
    return this.attributes.get(name.toLowerCase()) ?? null;
  }

  public setAttribute(name: string, value: string): void {
    if (name.toLowerCase() === "id") this.id = value;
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

  public querySelectorAll<T = Element>(selector: string): T[] {
    const matched: MockDomNode[] = [];
    const traverse = (parent: MockDomNode): void => {
      for (const child of parent.childNodes) {
        if (child instanceof MockDomNode) {
          if (selector.includes(".wo-page") && child.classList.contains("wo-page")) {
            matched.push(child);
          }
          traverse(child);
        }
      }
    };
    traverse(this);
    return matched as unknown as T[];
  }

  public addEventListener = vi.fn();
}

describe("WriterBookReadingModeEngine - 阅读版式与双页书本翻页模式", () => {
  let mockBody: MockDomNode;

  beforeEach(() => {
    mockBody = new MockDomNode("BODY");
    vi.stubGlobal("document", {
      body: mockBody,
      createElement: (tag: string) => new MockDomNode(tag),
      getElementById: (id: string) => (mockBody.id === id ? mockBody : null)
    });
    vi.stubGlobal("window", {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("calcSpreadPageIndices 应正确计算双页跨页与单页索引", () => {
    expect(calcSpreadPageIndices(0, 10, "two_page")).toEqual([0, 1]);
    expect(calcSpreadPageIndices(1, 10, "two_page")).toEqual([0, 1]);
    expect(calcSpreadPageIndices(2, 10, "two_page")).toEqual([2, 3]);
    expect(calcSpreadPageIndices(9, 10, "two_page")).toEqual([8, 9]);

    expect(calcSpreadPageIndices(3, 10, "single_page")).toEqual([3]);
    expect(calcSpreadPageIndices(0, 1, "two_page")).toEqual([0]);
  });

  it("formatSpreadPageIndicator 应输出符合出版物格式的页码范围", () => {
    expect(formatSpreadPageIndicator([0, 1], 8)).toBe("第 1-2 页 / 共 8 页");
    expect(formatSpreadPageIndicator([4], 8)).toBe("第 5 页 / 共 8 页");
    expect(formatSpreadPageIndicator([], 0)).toBe("第 0 页");
  });

  it("renderBookPageCard 与 renderBookModeHtml 应生成仿真书籍结构与阴影", () => {
    const leftCard = renderBookPageCard(0, "<p>左页正文</p>", "sepia", true, false);
    expect(leftCard).toContain("is-left");
    expect(leftCard).toContain("box-shadow:inset -10px");
    expect(leftCard).toContain("<p>左页正文</p>");

    const rightCard = renderBookPageCard(1, "<p>右页正文</p>", "sepia", false, false);
    expect(rightCard).toContain("is-right");
    expect(rightCard).toContain("box-shadow:inset 10px");

    const fullHtml = renderBookModeHtml(
      {
        isActive: true,
        currentSpreadIndex: 0,
        totalPages: 4,
        spreadMode: "two_page",
        theme: "sepia"
      },
      ["<p>P1</p>", "<p>P2</p>", "<p>P3</p>", "<p>P4</p>"]
    );

    expect(fullHtml).toContain("wo-book-toolbar");
    expect(fullHtml).toContain("wo-book-spine");
    expect(fullHtml).toContain("第 1-2 页 / 共 4 页");
  });

  it("enterWriterBookReadingMode 应切换全屏并由 Controller 驱动翻页与模式变更", () => {
    const container = new MockDomNode("DIV");
    const p1 = new MockDomNode("DIV", "Page1");
    p1.classList.add("wo-page");
    const p2 = new MockDomNode("DIV", "Page2");
    p2.classList.add("wo-page");
    const p3 = new MockDomNode("DIV", "Page3");
    p3.classList.add("wo-page");
    container.appendChild(p1);
    container.appendChild(p2);
    container.appendChild(p3);

    const controller = enterWriterBookReadingMode(container as unknown as HTMLElement, {
      spreadMode: "two_page",
      theme: "ivory"
    });

    expect(mockBody.classList.contains("wo-writer-fullscreen-reading")).toBe(true);
    expect(controller.getState().currentSpreadIndex).toBe(0);
    expect(controller.getState().totalPages).toBe(3);

    const moved = controller.nextPage();
    expect(moved).toBe(true);
    expect(controller.getState().currentSpreadIndex).toBe(2);

    controller.prevPage();
    expect(controller.getState().currentSpreadIndex).toBe(0);

    controller.setTheme("night");
    expect(controller.getState().theme).toBe("night");

    controller.setSpreadMode("single_page");
    expect(controller.getState().spreadMode).toBe("single_page");

    controller.destroy();
    exitWriterBookReadingMode();
    expect(mockBody.classList.contains("wo-writer-fullscreen-reading")).toBe(false);
  });
});
