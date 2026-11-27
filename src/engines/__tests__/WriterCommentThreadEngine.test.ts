import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  addCommentReplyToThread,
  bindCommentAnchorInteractions,
  buildThreadedCommentCardElement,
  deleteCommentReplyFromThread,
  deleteCommentThreadNode,
  parseCommentReplies,
  parseCommentThreadFromNode,
  syncCommentThreadToNode,
  toggleCommentResolvedInThread
} from "../WriterCommentThreadEngine";

interface MockListener {
  type: string;
  handler: (event: unknown) => void;
}

class TestMockElement {
  public id = "";
  public className = "";
  public title = "";
  public type = "";
  public placeholder = "";
  public value = "";
  public textContent = "";
  public innerHTML = "";
  public style: Record<string, string> = {};
  public dataset: Record<string, string | undefined> = {};
  public children: TestMockElement[] = [];
  public parentElement: TestMockElement | null = null;
  public listeners: MockListener[] = [];
  public classList = {
    contains: (cls: string): boolean => this.className.split(/\s+/).includes(cls),
    add: (cls: string): void => {
      const set = new Set(this.className.split(/\s+/).filter(Boolean));
      set.add(cls);
      this.className = Array.from(set).join(" ");
    },
    remove: (cls: string): void => {
      const set = new Set(this.className.split(/\s+/).filter(Boolean));
      set.delete(cls);
      this.className = Array.from(set).join(" ");
    }
  };

  constructor(public tagName: string) {}

  public appendChild(child: TestMockElement): TestMockElement {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  public append(...items: TestMockElement[]): void {
    for (const item of items) {
      this.appendChild(item);
    }
  }

  public remove(): void {
    if (this.parentElement) {
      this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
      this.parentElement = null;
    }
  }

  public contains(target: TestMockElement): boolean {
    if (this.children.includes(target)) return true;
    return this.children.some((c) => c.contains(target));
  }

  public addEventListener(type: string, handler: (event: unknown) => void): void {
    this.listeners.push({ type, handler });
  }

  public click(): void {
    const ev = {
      type: "click",
      stopPropagation: () => {},
      preventDefault: () => {}
    };
    for (const l of this.listeners) {
      if (l.type === "click") l.handler(ev);
    }
  }

  public querySelectorAll<T = TestMockElement>(selector: string): T[] {
    const results: TestMockElement[] = [];
    const checkMatch = (el: TestMockElement): void => {
      let isMatch = false;
      if (selector.startsWith(".") && el.classList.contains(selector.slice(1).split("[")[0])) {
        isMatch = true;
      } else if (selector.includes("[data-wo-comment]")) {
        isMatch = el.dataset.woComment !== undefined;
      } else if (selector.startsWith("button") && el.tagName.toLowerCase() === "button") {
        isMatch = true;
      }
      if (isMatch) results.push(el);
      for (const child of el.children) checkMatch(child);
    };
    for (const child of this.children) checkMatch(child);
    return results as unknown as T[];
  }

  public querySelector<T = TestMockElement>(selector: string): T | null {
    return (this.querySelectorAll<T>(selector)[0] as T | undefined) ?? null;
  }

  public scrollIntoView = vi.fn();
}

describe("WriterCommentThreadEngine 画布批注气泡与回复树", () => {
  beforeEach(() => {
    vi.stubGlobal("document", {
      createElement: (tagName: string) => new TestMockElement(tagName),
      querySelectorAll: (_selector: string) => {
        return [];
      }
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("parseCommentReplies 正确解析合法与异常 JSON", () => {
    expect(parseCommentReplies(null)).toEqual([]);
    expect(parseCommentReplies("invalid json")).toEqual([]);
    expect(parseCommentReplies("{\"not\":\"array\"}")).toEqual([]);

    const validJson = JSON.stringify([
      { id: "r1", author: "张三", text: "好的收到", dateIso: "2026-11-20T10:00:00Z" }
    ]);
    const parsed = parseCommentReplies(validJson);
    expect(parsed.length).toBe(1);
    expect(parsed[0].author).toBe("张三");
    expect(parsed[0].text).toBe("好的收到");
  });

  it("parseCommentThreadFromNode 与 syncCommentThreadToNode 双向持久化", () => {
    const node = new TestMockElement("span") as unknown as HTMLElement;
    node.dataset.woComment = "1";
    node.dataset.woCommentId = "cm_1001";
    node.dataset.commentAuthor = "王经理";
    node.dataset.commentText = "请核对第七条条款";
    node.dataset.woCommentResolved = "0";

    const thread = parseCommentThreadFromNode(node);
    expect(thread.id).toBe("cm_1001");
    expect(thread.author).toBe("王经理");
    expect(thread.text).toBe("请核对第七条条款");
    expect(thread.isResolved).toBe(false);
    expect(thread.replies).toEqual([]);

    // 增加回复并切换已解决
    addCommentReplyToThread(thread, "已按法务意见修改完毕", "李法务");
    toggleCommentResolvedInThread(thread);
    expect(thread.replies.length).toBe(1);
    expect(thread.isResolved).toBe(true);

    // 同步回 DOM
    syncCommentThreadToNode(thread, node);
    expect(node.dataset.woCommentResolved).toBe("1");
    expect(node.textContent).toBe("[请核对第七条条款]");
    const updatedReplies = parseCommentReplies(node.dataset.woCommentReplies);
    expect(updatedReplies.length).toBe(1);
    expect(updatedReplies[0].text).toBe("已按法务意见修改完毕");
    expect(updatedReplies[0].author).toBe("李法务");
  });

  it("deleteCommentReplyFromThread 删除指定回复", () => {
    const thread = {
      id: "cm_1",
      author: "张工",
      dateIso: "2026-11-20T08:00:00Z",
      text: "初稿需要细化",
      isResolved: false,
      replies: [
        { id: "rep_1", author: "小刘", dateIso: "2026-11-20T08:05:00Z", text: "第1条已细化" },
        { id: "rep_2", author: "小赵", dateIso: "2026-11-20T08:10:00Z", text: "第2条已细化" }
      ]
    };

    expect(deleteCommentReplyFromThread(thread, "rep_1")).toBe(true);
    expect(thread.replies.length).toBe(1);
    expect(thread.replies[0].id).toBe("rep_2");
    expect(deleteCommentReplyFromThread(thread, "non_existent")).toBe(false);
  });

  it("buildThreadedCommentCardElement 渲染完整批注卡片与交互操作", () => {
    const parentEl = new TestMockElement("div") as unknown as HTMLElement;
    const pageEl = new TestMockElement("div") as unknown as HTMLElement;
    parentEl.appendChild(pageEl);

    const commentNode = new TestMockElement("span") as unknown as HTMLElement;
    commentNode.dataset.woComment = "1";
    commentNode.dataset.woCommentId = "cm_2001";
    commentNode.dataset.commentAuthor = "审核人";
    commentNode.dataset.commentText = "此段落格式需要统一";
    pageEl.appendChild(commentNode);

    const onMutated = vi.fn();
    const card = buildThreadedCommentCardElement(commentNode, pageEl, onMutated);
    parentEl.appendChild(card);

    expect(card.classList.contains("wo-comment-thread-card")).toBe(true);

    // 交互：在卡片中点击解决按钮
    const resolveBtn = card.querySelector<HTMLButtonElement>("button");
    expect(resolveBtn).not.toBeNull();
    resolveBtn?.click();
    expect(commentNode.dataset.woCommentResolved).toBe("1");
    expect(onMutated).toHaveBeenCalled();

    // 交互：删除整条批注
    deleteCommentThreadNode(commentNode, onMutated);
    expect(pageEl.contains(commentNode)).toBe(false);
  });

  it("bindCommentAnchorInteractions 绑定正文锚点点击", () => {
    const pageEl = new TestMockElement("div") as unknown as HTMLElement;
    const anchor = new TestMockElement("span") as unknown as HTMLElement;
    anchor.dataset.woComment = "1";
    anchor.dataset.woCommentId = "cm_focus_1";
    anchor.textContent = "正文批注锚点文本";
    pageEl.appendChild(anchor);

    bindCommentAnchorInteractions(pageEl);
    anchor.click();
    expect(anchor.classList.contains("is-active")).toBe(true);
  });
});
