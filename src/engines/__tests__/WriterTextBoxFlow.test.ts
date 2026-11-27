import { describe, expect, it } from "vitest";
import {
  findTextBoxById,
  flowTextForward,
  getLinkedTextBoxChain,
  isTextBoxOverflowing,
  linkTextBoxes,
  pullTextBackward,
  synchronizeTextBoxChain,
  unlinkTextBox
} from "../WriterTextBoxFlowEngine";

class MockDomNode {
  public parentNode: MockDomNode | null = null;
  public dataset: Record<string, string | undefined> = {};
  public children: MockDomNode[] = [];
  public childNodes: MockDomNode[] = [];
  public textContent = "";

  constructor(public id = "", text = "") {
    this.textContent = text;
  }

  public get firstChild(): MockDomNode | null {
    return this.childNodes[0] ?? null;
  }

  public get lastChild(): MockDomNode | null {
    return this.childNodes[this.childNodes.length - 1] ?? null;
  }

  public appendChild(child: MockDomNode): void {
    if (child.parentNode) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    this.childNodes.push(child);
    this.children.push(child);
  }

  public insertBefore(newChild: MockDomNode, refChild: MockDomNode | null): void {
    if (newChild.parentNode) {
      newChild.parentNode.removeChild(newChild);
    }
    newChild.parentNode = this;
    const refIndex = refChild ? this.childNodes.indexOf(refChild) : -1;
    if (refIndex >= 0) {
      this.childNodes.splice(refIndex, 0, newChild);
      this.children.splice(refIndex, 0, newChild);
    } else {
      this.childNodes.push(newChild);
      this.children.push(newChild);
    }
  }

  public removeChild(child: MockDomNode): void {
    const nodeIndex = this.childNodes.indexOf(child);
    if (nodeIndex >= 0) this.childNodes.splice(nodeIndex, 1);
    const elemIndex = this.children.indexOf(child);
    if (elemIndex >= 0) this.children.splice(elemIndex, 1);
    child.parentNode = null;
  }

  public querySelector<T = MockDomNode>(selector: string): T | null {
    const match = selector.match(/\[data-wo-tb-id="([^"]+)"\]/);
    if (!match) return null;
    const targetId = match[1];
    return (this.findDescendant((node) => node.dataset["woTbId"] === targetId) as unknown as T) ?? null;
  }

  private findDescendant(predicate: (node: MockDomNode) => boolean): MockDomNode | null {
    for (const child of this.childNodes) {
      if (predicate(child)) return child;
      const found = child.findDescendant(predicate);
      if (found) return found;
    }
    return null;
  }
}

describe("WriterTextBoxFlowEngine", () => {
  it("links and unlinks text boxes cleanly", () => {
    const boxA = new MockDomNode("a") as unknown as HTMLElement;
    const boxB = new MockDomNode("b") as unknown as HTMLElement;

    linkTextBoxes(boxA, boxB);
    expect(boxA.dataset.woTbNext).toBeDefined();
    expect(boxB.dataset.woTbPrev).toBe(boxA.dataset.woTbId);

    unlinkTextBox(boxA);
    expect(boxA.dataset.woTbNext).toBeUndefined();
  });

  it("finds text box by id in root container", () => {
    const root = new MockDomNode("root");
    const boxA = new MockDomNode("boxA");
    boxA.dataset.woTbId = "custom_id_123";
    root.appendChild(boxA);

    const found = findTextBoxById("custom_id_123", root as unknown as HTMLElement);
    expect(found).toBe(boxA as unknown as HTMLElement);
  });

  it("reconstructs full chain from any middle node", () => {
    const root = new MockDomNode("root");
    const box1 = new MockDomNode("box1");
    const box2 = new MockDomNode("box2");
    const box3 = new MockDomNode("box3");

    root.appendChild(box1);
    root.appendChild(box2);
    root.appendChild(box3);

    const el1 = box1 as unknown as HTMLElement;
    const el2 = box2 as unknown as HTMLElement;
    const el3 = box3 as unknown as HTMLElement;

    linkTextBoxes(el1, el2);
    linkTextBoxes(el2, el3);

    const chain = getLinkedTextBoxChain(el2, root as unknown as HTMLElement);
    expect(chain.length).toBe(3);
    expect(chain[0]).toBe(el1);
    expect(chain[1]).toBe(el2);
    expect(chain[2]).toBe(el3);
  });

  it("flows overflow children forward and pulls text backward", () => {
    const box1 = new MockDomNode("box1");
    const box2 = new MockDomNode("box2");
    box1.dataset.woMaxChildren = "2";

    const p1 = new MockDomNode("p1", "Para 1");
    const p2 = new MockDomNode("p2", "Para 2");
    const p3 = new MockDomNode("p3", "Para 3");
    box1.appendChild(p1);
    box1.appendChild(p2);
    box1.appendChild(p3);

    const el1 = box1 as unknown as HTMLElement;
    const el2 = box2 as unknown as HTMLElement;
    linkTextBoxes(el1, el2);

    expect(isTextBoxOverflowing(el1)).toBe(true);
    const moved = flowTextForward(el1, el2);
    expect(moved).toBe(true);
    expect(box1.children.length).toBe(2);
    expect(box2.children.length).toBe(1);
    expect(box2.children[0]).toBe(p3);
    expect(isTextBoxOverflowing(el1)).toBe(false);

    // 扩大容纳量后，从后置框吸回
    box1.dataset.woMaxChildren = "4";
    const pulled = pullTextBackward(el1, el2);
    expect(pulled).toBe(true);
    expect(box1.children.length).toBe(3);
    expect(box2.children.length).toBe(0);
  });

  it("cascades text flow across a 3-box chain and balances correctly", () => {
    const root = new MockDomNode("root");
    const box1 = new MockDomNode("box1");
    const box2 = new MockDomNode("box2");
    const box3 = new MockDomNode("box3");

    root.appendChild(box1);
    root.appendChild(box2);
    root.appendChild(box3);

    box1.dataset.woMaxChildren = "1";
    box2.dataset.woMaxChildren = "1";
    box3.dataset.woMaxChildren = "2";

    const el1 = box1 as unknown as HTMLElement;
    const el2 = box2 as unknown as HTMLElement;
    const el3 = box3 as unknown as HTMLElement;

    linkTextBoxes(el1, el2);
    linkTextBoxes(el2, el3);

    const p1 = new MockDomNode("p1", "First");
    const p2 = new MockDomNode("p2", "Second");
    const p3 = new MockDomNode("p3", "Third");
    box1.appendChild(p1);
    box1.appendChild(p2);
    box1.appendChild(p3);

    const changed = synchronizeTextBoxChain(el2, root as unknown as HTMLElement);
    expect(changed).toBe(true);

    expect(box1.children.length).toBe(1);
    expect(box2.children.length).toBe(1);
    expect(box3.children.length).toBe(1);
    expect(box1.children[0]).toBe(p1);
    expect(box2.children[0]).toBe(p2);
    expect(box3.children[0]).toBe(p3);
  });
});
