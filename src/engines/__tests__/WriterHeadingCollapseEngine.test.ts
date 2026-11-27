import { describe, it, expect } from "vitest";
import {
  WriterHeadingCollapseEngine,
  type OutlineItem
} from "../WriterHeadingCollapseEngine";

describe("WriterHeadingCollapseEngine", () => {
  const items: OutlineItem[] = [
    { id: "h1", type: "heading", level: 1, text: "第一章 总则" },
    { id: "p1", type: "paragraph", text: "第一条 为规范工作开展..." },
    { id: "p2", type: "paragraph", text: "第二条 本细则适用于..." },
    { id: "h2", type: "heading", level: 2, text: "第一节 适用范围" },
    { id: "p3", type: "paragraph", text: "具体包括各级机关..." },
    { id: "h3", type: "heading", level: 1, text: "第二章 职责分工" },
    { id: "p4", type: "paragraph", text: "第三条 各部门应明确职责..." }
  ];

  it("should calculate hidden elements correctly when level 1 heading is collapsed", () => {
    const collapsed = new Set(["h1"]);
    const hidden = WriterHeadingCollapseEngine.calculateHiddenElements(items, collapsed);

    // h1 管辖其后直到 h3 之前的所有内容
    expect(hidden.has("p1")).toBe(true);
    expect(hidden.has("p2")).toBe(true);
    expect(hidden.has("h2")).toBe(true);
    expect(hidden.has("p3")).toBe(true);

    // h3 及之后的不受影响
    expect(hidden.has("h3")).toBe(false);
    expect(hidden.has("p4")).toBe(false);
  });

  it("should toggle heading collapse state and update hidden elements", () => {
    const state1 = WriterHeadingCollapseEngine.toggleHeadingCollapse(
      items,
      "h2",
      new Set()
    );
    expect(state1.collapsedHeadings.has("h2")).toBe(true);
    expect(state1.hiddenElementIds.has("p3")).toBe(true);
    expect(state1.hiddenElementIds.has("p1")).toBe(false);

    // 再次点击解折叠
    const state2 = WriterHeadingCollapseEngine.toggleHeadingCollapse(
      items,
      "h2",
      state1.collapsedHeadings
    );
    expect(state2.collapsedHeadings.has("h2")).toBe(false);
    expect(state2.hiddenElementIds.size).toBe(0);
  });

  it("should render indicator correctly", () => {
    const closedHtml = WriterHeadingCollapseEngine.renderHeadingIndicator(true);
    expect(closedHtml).toContain("rotate(0deg)");
    const openHtml = WriterHeadingCollapseEngine.renderHeadingIndicator(false);
    expect(openHtml).toContain("rotate(90deg)");
  });
});
