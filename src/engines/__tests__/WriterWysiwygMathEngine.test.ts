import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  renderWysiwygSlot,
  renderOmmlAstToWysiwygHtml,
  handleMathSlot2DNavigation,
  updateAstNodeBySlotPath,
  createFractionAst,
  createRadicalAst,
  createSuperSubAst,
  syncWysiwygFormulaToElement,
  type MathSlotType
} from "../WriterWysiwygMathEngine";
import type { OmmlAtomNode } from "../WoOmmlAtomEngine";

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

  public closest<T = Element>(selector: string): T | null {
    let cur: MockDomNode | null = this;
    while (cur) {
      if (selector === ".wo-math-frac" && cur.getAttribute("class")?.includes("wo-math-frac")) {
        return cur as unknown as T;
      }
      cur = cur.parentNode;
    }
    return null;
  }

  public querySelector<T = Element>(selector: string): T | null {
    const list = this.querySelectorAll<T>(selector);
    return list.length > 0 ? list[0] : null;
  }

  public querySelectorAll<T = Element>(selector: string): T[] {
    const matched: MockDomNode[] = [];
    const traverse = (parent: MockDomNode): void => {
      for (const child of parent.childNodes) {
        if (child instanceof MockDomNode) {
          if (selector === '[data-math-slot="num"]' && child.getAttribute("data-math-slot") === "num") {
            matched.push(child);
          } else if (selector === '[data-math-slot="den"]' && child.getAttribute("data-math-slot") === "den") {
            matched.push(child);
          } else if (selector === ".wo-math-slot" && child.getAttribute("class")?.includes("wo-math-slot")) {
            matched.push(child);
          }
          traverse(child);
        }
      }
    };
    traverse(this);
    return matched as unknown as T[];
  }

  public focus = vi.fn();
}

describe("WriterWysiwygMathEngine - 二维所见即所得公式编辑器", () => {
  beforeEach(() => {
    vi.stubGlobal("document", {
      createElement: (tag: string) => new MockDomNode(tag),
      createRange: () => ({
        selectNodeContents: vi.fn(),
        collapse: vi.fn()
      })
    });
    vi.stubGlobal("window", {
      getSelection: () => ({
        removeAllRanges: vi.fn(),
        addRange: vi.fn()
      })
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("renderWysiwygSlot 正常渲染内容或空占位符", () => {
    const normalSlot = renderWysiwygSlot("x", "num" as MathSlotType, "0.num");
    expect(normalSlot).toContain('data-math-slot="num"');
    expect(normalSlot).toContain('data-math-path="0.num"');
    expect(normalSlot).toContain('contenteditable="true"');
    expect(normalSlot).toContain(">x</span>");

    const emptySlot = renderWysiwygSlot("", "den" as MathSlotType, "0.den");
    expect(emptySlot).toContain("wo-math-empty-ph");
    expect(emptySlot).toContain("□");
  });

  it("renderOmmlAstToWysiwygHtml 应将分数与根式渲染为带槽位的二维 HTML", () => {
    const fracAst = createFractionAst("u", "v");
    const fracHtml = renderOmmlAstToWysiwygHtml(fracAst, "0");
    expect(fracHtml).toContain('class="wo-math-frac"');
    expect(fracHtml).toContain('data-math-slot="num"');
    expect(fracHtml).toContain('data-math-slot="den"');

    const radAst = createRadicalAst("x + 1", "3");
    const radHtml = renderOmmlAstToWysiwygHtml(radAst, "0");
    expect(radHtml).toContain('class="wo-math-rad"');
    expect(radHtml).toContain('data-math-slot="base"');
    expect(radHtml).toContain('data-math-slot="deg"');
  });

  it("handleMathSlot2DNavigation 二维键盘方向键在分子与分母间跳转", () => {
    const fracBox = new MockDomNode("SPAN");
    fracBox.setAttribute("class", "wo-math-frac");

    const numSlot = new MockDomNode("SPAN", "1");
    numSlot.setAttribute("class", "wo-math-slot");
    numSlot.setAttribute("data-math-slot", "num");

    const denSlot = new MockDomNode("SPAN", "2");
    denSlot.setAttribute("class", "wo-math-slot");
    denSlot.setAttribute("data-math-slot", "den");

    fracBox.appendChild(numSlot);
    fracBox.appendChild(denSlot);

    const upEvent = {
      key: "ArrowUp",
      preventDefault: vi.fn()
    } as unknown as KeyboardEvent;

    const handledUp = handleMathSlot2DNavigation(upEvent, denSlot as unknown as HTMLElement, fracBox as unknown as HTMLElement);
    expect(handledUp).toBe(true);
    expect(numSlot.focus).toHaveBeenCalled();

    const downEvent = {
      key: "ArrowDown",
      preventDefault: vi.fn()
    } as unknown as KeyboardEvent;

    const handledDown = handleMathSlot2DNavigation(downEvent, numSlot as unknown as HTMLElement, fracBox as unknown as HTMLElement);
    expect(handledDown).toBe(true);
    expect(denSlot.focus).toHaveBeenCalled();
  });

  it("updateAstNodeBySlotPath 能够精确定位并修改分子文字并重新生成 LaTeX", () => {
    const rootAst: OmmlAtomNode = {
      kind: "OMathBox",
      children: [
        {
          kind: "OMathFrac",
          hasBar: true,
          num: { kind: "OMathRun", text: "a", isNormalText: false },
          den: { kind: "OMathRun", text: "b", isNormalText: false }
        }
      ]
    };

    const updatedAst = updateAstNodeBySlotPath(rootAst, "0.0.num", "alpha + beta");
    const firstFrac = (updatedAst as { kind: "OMathBox"; children: OmmlAtomNode[] }).children[0] as {
      kind: "OMathFrac";
      num: { kind: "OMathRun"; text: string };
      den: { kind: "OMathRun"; text: string };
    };

    expect(firstFrac.num.text).toBe("alpha + beta");
    expect(firstFrac.den.text).toBe("b");
  });

  it("createSuperSubAst 与 syncWysiwygFormulaToElement 同步更新 DOM 节点属性与 HTML", () => {
    const subSupAst = createSuperSubAst("X", "2", "i");
    expect(subSupAst.kind).toBe("OMathSSubSup");

    const eqEl = new MockDomNode("SPAN");
    syncWysiwygFormulaToElement(eqEl as unknown as HTMLElement, subSupAst);

    expect(eqEl.getAttribute("data-wo-equation")).toBe("1");
    expect(eqEl.getAttribute("data-wo-latex")).toBe("X_{i}^{2}");
    expect(eqEl.getAttribute("data-wo-omml")).toContain("<m:sSubSup>");
    expect(eqEl.innerHTML).toContain('data-komath="sSubSup"');
  });
});
