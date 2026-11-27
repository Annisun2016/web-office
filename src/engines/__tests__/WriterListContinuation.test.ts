import { describe, expect, it } from "vitest";
import {
  findEnclosingListAndItem,
  findPrecedingSiblingList,
  applyRestartNumberingAt,
  applyContinuePreviousList
} from "../WriterListContinuationEngine";

interface MockElementOptions {
  tagName: string;
  dataset?: Record<string, string>;
  parent?: MockDomElement | null;
}

class MockStyle {
  [key: string]: unknown;
  paddingLeft = "";
  textIndent = "";
  setProperty(key: string, val: string): void {
    this[key] = val;
  }
  removeProperty(key: string): void {
    delete this[key];
  }
}

class MockDomElement {
  readonly tagName: string;
  readonly dataset: Record<string, string>;
  readonly style = new MockStyle() as unknown as CSSStyleDeclaration;
  parentElement: MockDomElement | null = null;
  previousElementSibling: MockDomElement | null = null;
  nextElementSibling: MockDomElement | null = null;
  readonly children: MockDomElement[] = [];

  constructor(options: MockElementOptions) {
    this.tagName = options.tagName.toUpperCase();
    this.dataset = options.dataset ?? {};
    if (options.parent) {
      options.parent.appendChild(this);
    }
  }

  appendChild(child: MockDomElement): void {
    child.parentElement = this;
    if (this.children.length > 0) {
      const lastChild = this.children[this.children.length - 1];
      lastChild.nextElementSibling = child;
      child.previousElementSibling = lastChild;
    }
    this.children.push(child);
  }

  closest(selector: string): MockDomElement | null {
    const targetTag = selector.toUpperCase();
    let cur: MockDomElement | null = this;
    while (cur) {
      if (cur.tagName === targetTag || (targetTag === "OL, UL" && (cur.tagName === "OL" || cur.tagName === "UL"))) {
        return cur;
      }
      cur = cur.parentElement;
    }
    return null;
  }

  contains(other: HTMLElement | null): boolean {
    let cur = other as unknown as MockDomElement | null;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }
}

describe("WriterListContinuationEngine", () => {
  it("finds enclosing list and list item correctly", () => {
    const parentContainer = new MockDomElement({ tagName: "DIV" });
    const ol = new MockDomElement({ tagName: "OL", dataset: { woList: "outline" }, parent: parentContainer });
    const li = new MockDomElement({ tagName: "LI", parent: ol });
    const spanInside = new MockDomElement({ tagName: "SPAN", parent: li });

    const hit = findEnclosingListAndItem(spanInside as unknown as HTMLElement);
    expect(hit?.listElement).toBe(ol as unknown as HTMLElement);
    expect(hit?.itemElement).toBe(li as unknown as HTMLElement);
  });

  it("finds preceding sibling list of same list type", () => {
    const parentContainer = new MockDomElement({ tagName: "DIV" });
    const firstOl = new MockDomElement({ tagName: "OL", dataset: { woList: "outline" }, parent: parentContainer });
    new MockDomElement({ tagName: "P", parent: parentContainer });
    const secondOl = new MockDomElement({ tagName: "OL", dataset: { woList: "outline" }, parent: parentContainer });

    const preceding = findPrecedingSiblingList(secondOl as unknown as HTMLElement);
    expect(preceding).toBe(firstOl as unknown as HTMLElement);
  });

  it("restarts numbering at specified integer value", () => {
    const pageEl = new MockDomElement({ tagName: "DIV" });
    const ol = new MockDomElement({ tagName: "OL", dataset: { woList: "outline" }, parent: pageEl });
    const li = new MockDomElement({ tagName: "LI", parent: ol });

    const result = applyRestartNumberingAt(pageEl as unknown as HTMLElement, li as unknown as HTMLElement, 5);
    expect(result.success).toBe(true);
    expect(result.mode).toBe("restart");
    expect(result.resolvedStartValue).toBe(5);
    expect(li.dataset.woListRestart).toBe("1");
    expect(li.dataset.woListStartAt).toBe("5");
    expect(li.dataset.woListContinue).toBeUndefined();
  });

  it("continues numbering from previous list", () => {
    const pageEl = new MockDomElement({ tagName: "DIV" });
    const ol = new MockDomElement({ tagName: "OL", dataset: { woList: "outline" }, parent: pageEl });
    const li = new MockDomElement({
      tagName: "LI",
      dataset: { woListRestart: "1", woListStartAt: "3" },
      parent: ol
    });

    const result = applyContinuePreviousList(pageEl as unknown as HTMLElement, li as unknown as HTMLElement);
    expect(result.success).toBe(true);
    expect(result.mode).toBe("continue");
    expect(li.dataset.woListContinue).toBe("1");
    expect(li.dataset.woListRestart).toBeUndefined();
    expect(li.dataset.woListStartAt).toBeUndefined();
  });
});
