import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  getHeadingLevel,
  extractHeadingTitle,
  collectOutlineNodes,
  isDescendantSection,
  reorderDocumentSection,
  promoteHeadingLevel,
  demoteHeadingLevel,
  renderOutlineTreeHtml,
  flattenOutlineNodes
} from "../WriterNavigationOutlineEngine";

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

  constructor(tagName: string, text = "") {
    this.tagName = tagName.toUpperCase();
    if (text) {
      this.appendChild(new MockTextNode(text));
    }
  }

  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join("");
  }

  get innerText(): string {
    return this.textContent;
  }

  get children(): MockDomNode[] {
    return this.childNodes.filter((c): c is MockDomNode => c instanceof MockDomNode);
  }

  get firstChild(): MockChild | null {
    return this.childNodes[0] ?? null;
  }

  get nextSibling(): MockChild | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    if (idx !== -1 && idx + 1 < this.parentNode.childNodes.length) {
      return this.parentNode.childNodes[idx + 1];
    }
    return null;
  }

  public getAttribute(name: string): string | null {
    if (name.toLowerCase() === "id") return this.id || null;
    return this.attributes.get(name.toLowerCase()) ?? null;
  }

  public setAttribute(name: string, value: string): void {
    if (name.toLowerCase() === "id") {
      this.id = value;
    }
    this.attributes.set(name.toLowerCase(), value);
  }

  public appendChild<T extends MockChild>(child: T): T {
    child.remove();
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }

  public insertBefore<T extends MockChild>(newChild: T, refChild: MockChild | null): T {
    newChild.remove();
    newChild.parentNode = this;
    if (refChild) {
      const idx = this.childNodes.indexOf(refChild);
      if (idx !== -1) {
        this.childNodes.splice(idx, 0, newChild);
        return newChild;
      }
    }
    this.childNodes.push(newChild);
    return newChild;
  }

  public replaceChild(newChild: MockChild, oldChild: MockChild): MockChild {
    const idx = this.childNodes.indexOf(oldChild);
    if (idx !== -1) {
      newChild.remove();
      newChild.parentNode = this;
      this.childNodes[idx] = newChild;
      oldChild.parentNode = null;
    }
    return oldChild;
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
}

describe("WriterNavigationOutlineEngine - 交互式导航窗格与大纲重排", () => {
  beforeEach(() => {
    vi.stubGlobal("document", {
      createElement: (tag: string) => new MockDomNode(tag)
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("getHeadingLevel 与 extractHeadingTitle 应准确识别标签与大纲属性", () => {
    const h1 = new MockDomNode("H1", "第一章 绪论");
    expect(getHeadingLevel(h1 as unknown as HTMLElement)).toBe(1);
    expect(extractHeadingTitle(h1 as unknown as HTMLElement)).toBe("第一章 绪论");

    const h3 = new MockDomNode("H3", "小节 1.1.1");
    expect(getHeadingLevel(h3 as unknown as HTMLElement)).toBe(3);

    const customP = new MockDomNode("P", "自定义大纲段落");
    customP.setAttribute("data-outline-level", "2");
    expect(getHeadingLevel(customP as unknown as HTMLElement)).toBe(2);

    const normalP = new MockDomNode("P", "普通正文");
    expect(getHeadingLevel(normalP as unknown as HTMLElement)).toBe(0);
  });

  it("collectOutlineNodes 应正确划分章节正文边界并构建层级树", () => {
    const doc = new MockDomNode("DIV");

    const h1 = new MockDomNode("H1", "第一章 绪论");
    const p1 = new MockDomNode("P", "正文段落1");
    const h2 = new MockDomNode("H2", "1.1 背景");
    const p2 = new MockDomNode("P", "正文段落2");
    const h1_2 = new MockDomNode("H1", "第二章 核心原理");
    const p3 = new MockDomNode("P", "正文段落3");

    doc.appendChild(h1);
    doc.appendChild(p1);
    doc.appendChild(h2);
    doc.appendChild(p2);
    doc.appendChild(h1_2);
    doc.appendChild(p3);

    const tree = collectOutlineNodes(doc as unknown as HTMLElement);
    expect(tree.length).toBe(2);

    const chapter1 = tree[0];
    expect(chapter1.title).toBe("第一章 绪论");
    expect(chapter1.level).toBe(1);
    expect(chapter1.sectionNodes.length).toBe(4);
    expect(chapter1.children.length).toBe(1);

    const sub1 = chapter1.children[0];
    expect(sub1.title).toBe("1.1 背景");
    expect(sub1.level).toBe(2);
    expect(sub1.sectionNodes.length).toBe(2);

    const chapter2 = tree[1];
    expect(chapter2.title).toBe("第二章 核心原理");
    expect(chapter2.sectionNodes.length).toBe(2);
  });

  it("reorderDocumentSection 应支持将第二章整体拖拽移动到第一章之前", () => {
    const doc = new MockDomNode("DIV");

    const h1_1 = new MockDomNode("H1", "第一章");
    const p1 = new MockDomNode("P", "一章内容");
    const h1_2 = new MockDomNode("H1", "第二章");
    const p2 = new MockDomNode("P", "二章内容");

    doc.appendChild(h1_1);
    doc.appendChild(p1);
    doc.appendChild(h1_2);
    doc.appendChild(p2);

    const tree = collectOutlineNodes(doc as unknown as HTMLElement);
    const chapter1 = tree[0];
    const chapter2 = tree[1];

    const result = reorderDocumentSection(chapter2, chapter1, "before");
    expect(result.success).toBe(true);
    expect(result.movedNodeCount).toBe(2);

    const textSequence = doc.childNodes.map((c) => c.textContent);
    expect(textSequence).toEqual(["第二章", "二章内容", "第一章", "一章内容"]);
  });

  it("reorderDocumentSection 阻止父章节拖入子章节内部", () => {
    const parentNode: import("../WriterNavigationOutlineEngine").OutlineNode = {
      id: "ch-1",
      title: "父章",
      level: 1,
      headingElement: new MockDomNode("H1") as unknown as HTMLElement,
      sectionNodes: [],
      children: []
    };
    const childNode: import("../WriterNavigationOutlineEngine").OutlineNode = {
      id: "sec-1.1",
      title: "子小节",
      level: 2,
      headingElement: new MockDomNode("H2") as unknown as HTMLElement,
      sectionNodes: [],
      children: []
    };
    parentNode.children.push(childNode);

    expect(isDescendantSection(parentNode, childNode)).toBe(true);
    const invalidResult = reorderDocumentSection(parentNode, childNode, "before");
    expect(invalidResult.success).toBe(false);
  });

  it("promoteHeadingLevel 与 demoteHeadingLevel 正确升级与降级标题级别", () => {
    const parent = new MockDomNode("DIV");
    const h2 = new MockDomNode("H2", "小节标题");
    parent.appendChild(h2);

    const promotedLevel = promoteHeadingLevel(h2 as unknown as HTMLElement);
    expect(promotedLevel).toBe(1);
    expect(parent.children[0].tagName).toBe("H1");
    expect(parent.children[0].textContent).toBe("小节标题");

    const demotedLevel = demoteHeadingLevel(parent.children[0] as unknown as HTMLElement);
    expect(demotedLevel).toBe(2);
    expect(parent.children[0].tagName).toBe("H2");
  });

  it("renderOutlineTreeHtml 与 flattenOutlineNodes 层次渲染大纲树", () => {
    const doc = new MockDomNode("DIV");
    doc.appendChild(new MockDomNode("H1", "大纲第一章"));
    doc.appendChild(new MockDomNode("H2", "子节 1.1"));

    const tree = collectOutlineNodes(doc as unknown as HTMLElement);
    const flat = flattenOutlineNodes(tree);
    expect(flat.length).toBe(2);

    const html = renderOutlineTreeHtml(tree);
    expect(html).toContain('class="wo-outline-item"');
    expect(html).toContain("大纲第一章");
    expect(html).toContain("子节 1.1");
    expect(html).toContain('draggable="true"');
  });
});
