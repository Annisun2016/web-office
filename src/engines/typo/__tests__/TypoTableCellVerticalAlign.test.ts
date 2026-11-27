import { describe, expect, it } from "vitest";
import {
  applyCellVerticalAlignmentStyles,
  computeCellVerticalOffsetPt,
  computeCellVerticalOffsetTw,
  resolveCellVerticalAlign
} from "../TypoTableCellVerticalAlign";

class MockDomElement {
  public style: Record<string, string> = {};
  public attributes: Record<string, string> = {};
  public cells: MockDomElement[] = [];
  public rows: MockDomElement[] = [];

  constructor(public tagName: string) {}

  public getAttribute(name: string): string | null {
    if (name === "style") {
      const parts = Object.entries(this.style).map(([k, v]) => `${k}:${v}`);
      return parts.length > 0 ? parts.join(";") : null;
    }
    return this.attributes[name] ?? null;
  }

  public setAttribute(name: string, value: string): void {
    this.attributes[name] = value;
  }
}

describe("TypoTableCellVerticalAlign 单元格垂直对齐度量与排版", () => {
  it("resolveCellVerticalAlign 支持 CSS vertical-align 与 HTML valign 属性", () => {
    const cellTop = new MockDomElement("TD");
    expect(resolveCellVerticalAlign(cellTop as unknown as Element)).toBe("top");

    const cellMiddleCss = new MockDomElement("TD");
    cellMiddleCss.style["vertical-align"] = "middle";
    expect(resolveCellVerticalAlign(cellMiddleCss as unknown as Element)).toBe("middle");

    const cellCenterCss = new MockDomElement("TD");
    cellCenterCss.style["vertical-align"] = "center";
    expect(resolveCellVerticalAlign(cellCenterCss as unknown as Element)).toBe("middle");

    const cellBottomCss = new MockDomElement("TD");
    cellBottomCss.style["vertical-align"] = "bottom";
    expect(resolveCellVerticalAlign(cellBottomCss as unknown as Element)).toBe("bottom");

    const cellValignAttr = new MockDomElement("TD");
    cellValignAttr.setAttribute("valign", "bottom");
    expect(resolveCellVerticalAlign(cellValignAttr as unknown as Element)).toBe("bottom");
  });

  it("computeCellVerticalOffsetTw 精确计算 Twips 垂直偏移量", () => {
    // 单元格高 1200tw, 内容高 600tw, 剩余 600tw
    expect(computeCellVerticalOffsetTw(1200, 600, "top")).toBe(0);
    expect(computeCellVerticalOffsetTw(1200, 600, "middle")).toBe(300);
    expect(computeCellVerticalOffsetTw(1200, 600, "bottom")).toBe(600);

    // 内容大于等于单元格高度时偏移量归零
    expect(computeCellVerticalOffsetTw(600, 800, "middle")).toBe(0);
    expect(computeCellVerticalOffsetTw(600, 800, "bottom")).toBe(0);
  });

  it("computeCellVerticalOffsetPt 精确计算 Points 垂直偏移量", () => {
    // 单元格高 60pt, 内容高 25pt, 剩余 35pt
    expect(computeCellVerticalOffsetPt(60, 25, "top")).toBe(0);
    expect(computeCellVerticalOffsetPt(60, 25, "middle")).toBe(17.5);
    expect(computeCellVerticalOffsetPt(60, 25, "bottom")).toBe(35);
  });

  it("applyCellVerticalAlignmentStyles 遍历并标准化表格单元格垂直对齐样式", () => {
    const table = new MockDomElement("TABLE");
    const row = new MockDomElement("TR");
    const cell1 = new MockDomElement("TD");
    const cell2 = new MockDomElement("TD");
    cell2.setAttribute("valign", "middle");

    table.rows.push(row);
    row.cells.push(cell1, cell2);

    applyCellVerticalAlignmentStyles(table as unknown as HTMLTableElement);
    expect(cell1.style.verticalAlign).toBe("top");
    expect(cell2.style.verticalAlign).toBe("middle");
  });
});
