import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  collectReviewerStatistics,
  isRevisionNodeActiveByFilter,
  applyReviewFilterToDom,
  filterDocumentHtmlForView,
  acceptReviewerRevisions,
  rejectReviewerRevisions,
  type ReviewFilterOptions
} from "../WriterReviewFilterEngine";

type MockChild = MockDomNode | MockTextNode;

class MockTextNode {
  public nodeType = 3;
  public parentNode: MockDomNode | null = null;
  constructor(public textContent: string) {}

  public remove(): void {
    if (this.parentNode) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx !== -1) {
        this.parentNode.children.splice(idx, 1);
      }
      this.parentNode = null;
    }
  }
}

class MockDomNode {
  public tagName: string;
  public attributes: Map<string, string> = new Map();
  public children: MockChild[] = [];
  public parentNode: MockDomNode | null = null;
  public nodeType = 1;

  constructor(tagName: string, text = "") {
    this.tagName = tagName.toUpperCase();
    if (text) {
      this.appendChild(new MockTextNode(text));
    }
  }

  get textContent(): string {
    return this.children.map((c) => c.textContent).join("");
  }

  set textContent(val: string) {
    this.children = [];
    if (val) {
      this.appendChild(new MockTextNode(val));
    }
  }

  get firstChild(): MockChild | null {
    return this.children[0] ?? null;
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name.toLowerCase()) ?? null;
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name.toLowerCase(), value);
  }

  public removeAttribute(name: string): void {
    this.attributes.delete(name.toLowerCase());
  }

  public hasAttribute(name: string): boolean {
    return this.attributes.has(name.toLowerCase());
  }

  public appendChild<T extends MockChild>(child: T): T {
    child.remove();
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public insertBefore<T extends MockChild>(newChild: T, refChild: MockChild): T {
    newChild.remove();
    const idx = this.children.indexOf(refChild);
    newChild.parentNode = this;
    if (idx !== -1) {
      this.children.splice(idx, 0, newChild);
    } else {
      this.children.push(newChild);
    }
    return newChild;
  }

  public remove(): void {
    if (this.parentNode) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx !== -1) {
        this.parentNode.children.splice(idx, 1);
      }
      this.parentNode = null;
    }
  }

  get classList() {
    const self = this;
    return {
      contains(cls: string): boolean {
        const current = (self.getAttribute("class") || "").split(/\s+/).filter(Boolean);
        return current.includes(cls);
      },
      add(...classes: string[]): void {
        const current = new Set((self.getAttribute("class") || "").split(/\s+/).filter(Boolean));
        for (const cls of classes) current.add(cls);
        self.setAttribute("class", Array.from(current).join(" "));
      },
      remove(...classes: string[]): void {
        const current = new Set((self.getAttribute("class") || "").split(/\s+/).filter(Boolean));
        for (const cls of classes) current.delete(cls);
        self.setAttribute("class", Array.from(current).join(" "));
      }
    };
  }

  public querySelectorAll<T = Element>(selector: string): T[] {
    const tokens = selector.split(",").map((s) => s.trim());
    const matched: MockDomNode[] = [];

    const testMatch = (node: MockDomNode): boolean => {
      for (const token of tokens) {
        if (token === "ins.wo-rev-ins" && node.tagName === "INS" && node.classList.contains("wo-rev-ins")) return true;
        if (token === "del.wo-rev-del" && node.tagName === "DEL" && node.classList.contains("wo-rev-del")) return true;
        if (token === "[data-wo-comment]" && node.hasAttribute("data-wo-comment")) return true;
        if (token === "[data-wo-rev-format]" && node.hasAttribute("data-wo-rev-format")) return true;
        if (token === "ins[data-rev-author='Alice']" && node.tagName === "INS" && node.getAttribute("data-rev-author") === "Alice") return true;
        if (token === "ins[data-rev-author='Bob']" && node.tagName === "INS" && node.getAttribute("data-rev-author") === "Bob") return true;
      }
      return false;
    };

    const traverse = (parent: MockDomNode): void => {
      for (const child of parent.children) {
        if (child instanceof MockDomNode) {
          if (testMatch(child)) matched.push(child);
          traverse(child);
        }
      }
    };

    traverse(this);
    return matched as unknown as T[];
  }

  public querySelector<T = Element>(selector: string): T | null {
    const list = this.querySelectorAll<T>(selector);
    return list.length > 0 ? list[0] : null;
  }
}

describe("WriterReviewFilterEngine - 多作者审阅修订过滤器与差异视图", () => {
  let container: MockDomNode;

  beforeEach(() => {
    container = new MockDomNode("DIV");
    vi.stubGlobal("document", {
      createElement: (tag: string) => new MockDomNode(tag)
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("应准确统计各作者的修订项（插入、删除、批注、格式）", () => {
    const ins1 = new MockDomNode("INS", "新增1");
    ins1.classList.add("wo-rev-ins");
    ins1.setAttribute("data-rev-author", "Alice");

    const ins2 = new MockDomNode("INS", "新增2");
    ins2.classList.add("wo-rev-ins");
    ins2.setAttribute("data-rev-author", "Alice");

    const del1 = new MockDomNode("DEL", "删除1");
    del1.classList.add("wo-rev-del");
    del1.setAttribute("data-rev-author", "Bob");

    const comment1 = new MockDomNode("SPAN", "批注1");
    comment1.setAttribute("data-wo-comment", "cm_1");
    comment1.setAttribute("data-comment-author", "Alice");

    const format1 = new MockDomNode("SPAN", "加粗");
    format1.setAttribute("data-wo-rev-format", "bold");
    format1.setAttribute("data-rev-author", "Bob");

    const defaultIns = new MockDomNode("INS", "默认审阅者");
    defaultIns.classList.add("wo-rev-ins");

    container.appendChild(ins1);
    container.appendChild(ins2);
    container.appendChild(del1);
    container.appendChild(comment1);
    container.appendChild(format1);
    container.appendChild(defaultIns);

    const stats = collectReviewerStatistics(container as unknown as Element);
    expect(stats.length).toBe(3);

    const alice = stats.find((s) => s.author === "Alice");
    expect(alice).toBeDefined();
    expect(alice?.insertionsCount).toBe(2);
    expect(alice?.commentsCount).toBe(1);
    expect(alice?.deletionsCount).toBe(0);

    const bob = stats.find((s) => s.author === "Bob");
    expect(bob).toBeDefined();
    expect(bob?.deletionsCount).toBe(1);
    expect(bob?.formatChangesCount).toBe(1);

    const defAuthor = stats.find((s) => s.author === "审阅者");
    expect(defAuthor).toBeDefined();
    expect(defAuthor?.insertionsCount).toBe(1);
  });

  it("应依据作者列表和时间范围精确过滤修订节点", () => {
    const el = new MockDomNode("INS");
    el.classList.add("wo-rev-ins");
    el.setAttribute("data-rev-author", "Alice");
    el.setAttribute("data-rev-date", "2026-05-15T10:00:00Z");

    const matchOpt: ReviewFilterOptions = {
      displayMode: "all_markup",
      selectedReviewers: ["Alice", "Charlie"],
      startDateIso: "2026-05-01",
      endDateIso: "2026-05-30"
    };
    expect(isRevisionNodeActiveByFilter(el as unknown as Element, matchOpt)).toBe(true);

    const mismatchAuthorOpt: ReviewFilterOptions = {
      displayMode: "all_markup",
      selectedReviewers: ["Bob"]
    };
    expect(isRevisionNodeActiveByFilter(el as unknown as Element, mismatchAuthorOpt)).toBe(false);

    const mismatchDateOpt: ReviewFilterOptions = {
      displayMode: "all_markup",
      startDateIso: "2026-06-01"
    };
    expect(isRevisionNodeActiveByFilter(el as unknown as Element, mismatchDateOpt)).toBe(false);
  });

  it("应用视图模式与过滤标记至 DOM 容器", () => {
    const insNode = new MockDomNode("INS");
    insNode.classList.add("wo-rev-ins");
    insNode.setAttribute("data-rev-author", "Alice");

    const delNode = new MockDomNode("DEL");
    delNode.classList.add("wo-rev-del");
    delNode.setAttribute("data-rev-author", "Bob");

    container.appendChild(insNode);
    container.appendChild(delNode);

    applyReviewFilterToDom(container as unknown as HTMLElement, {
      displayMode: "simple_markup",
      selectedReviewers: ["Alice"]
    });

    expect(container.getAttribute("data-wo-review-display-mode")).toBe("simple_markup");
    expect(container.classList.contains("wo-review-mode-simple")).toBe(true);

    expect(insNode.hasAttribute("data-wo-rev-filtered")).toBe(false);
    expect(delNode.getAttribute("data-wo-rev-filtered")).toBe("1");
  });

  it("应支持无标记 (No Markup) 和原始状态 (Original) 的脱机 HTML 差异转换", () => {
    const rawHtml = '<p>开头<ins class="wo-rev-ins">插入文本</ins>中间<del class="wo-rev-del">删除文本</del>结尾</p>';

    const originalHtml = filterDocumentHtmlForView(rawHtml, { displayMode: "original" });
    expect(originalHtml).toBe("<p>开头中间删除文本结尾</p>");

    const noMarkupHtml = filterDocumentHtmlForView(rawHtml, { displayMode: "no_markup" });
    expect(noMarkupHtml).toBe("<p>开头插入文本中间结尾</p>");
  });

  it("应能够按指定审阅者一键接受其所有修订", () => {
    const insAlice = new MockDomNode("INS", "Alice插入");
    insAlice.classList.add("wo-rev-ins");
    insAlice.setAttribute("data-rev-author", "Alice");

    const delAlice = new MockDomNode("DEL", "Alice删除");
    delAlice.classList.add("wo-rev-del");
    delAlice.setAttribute("data-rev-author", "Alice");

    const insBob = new MockDomNode("INS", "Bob保留插入");
    insBob.classList.add("wo-rev-ins");
    insBob.setAttribute("data-rev-author", "Bob");

    container.appendChild(insAlice);
    container.appendChild(delAlice);
    container.appendChild(insBob);

    const res = acceptReviewerRevisions(container as unknown as HTMLElement, "Alice");
    expect(res.acceptedCount).toBe(2);

    expect(container.textContent).toContain("Alice插入");
    expect(container.textContent).not.toContain("Alice删除");
    expect(container.querySelector("ins[data-rev-author='Alice']")).toBeNull();
    expect(container.querySelector("ins[data-rev-author='Bob']")).not.toBeNull();
  });

  it("应能够按指定审阅者一键拒绝其所有修订", () => {
    const insAlice = new MockDomNode("INS", "Alice插入");
    insAlice.classList.add("wo-rev-ins");
    insAlice.setAttribute("data-rev-author", "Alice");

    const delAlice = new MockDomNode("DEL", "Alice删除");
    delAlice.classList.add("wo-rev-del");
    delAlice.setAttribute("data-rev-author", "Alice");

    container.appendChild(insAlice);
    container.appendChild(delAlice);

    const res = rejectReviewerRevisions(container as unknown as HTMLElement, "Alice");
    expect(res.rejectedCount).toBe(2);

    expect(container.textContent).not.toContain("Alice插入");
    expect(container.textContent).toContain("Alice删除");
    expect(delAlice.parentNode).toBeNull();
    expect(insAlice.parentNode).toBeNull();
  });
});
