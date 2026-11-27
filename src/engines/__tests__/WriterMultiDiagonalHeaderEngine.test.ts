import { describe, it, expect } from "vitest";
import { WriterMultiDiagonalHeaderEngine } from "../WriterMultiDiagonalHeaderEngine";

describe("WriterMultiDiagonalHeaderEngine", () => {
  it("should generate 2-quadrant diagonal header with single line", () => {
    const res = WriterMultiDiagonalHeaderEngine.layoutHeader({
      widthPx: 120,
      heightPx: 60,
      type: "two-quadrant",
      colTitle: "星期",
      rowTitle: "节次"
    });

    expect(res.slots.length).toBe(2);
    expect(res.slots[0].text).toBe("星期");
    expect(res.slots[1].text).toBe("节次");
    expect(res.svgLinesXml).toContain('<line x1="0" y1="0" x2="120" y2="60"');
    expect(res.html).toContain("wo-diagonal-cell-header");
  });

  it("should generate 3-quadrant diagonal header with two dividing lines", () => {
    const res = WriterMultiDiagonalHeaderEngine.layoutHeader({
      widthPx: 140,
      heightPx: 70,
      type: "three-quadrant",
      colTitle: "日期",
      rowTitle: "班级",
      diagTitle: "学科"
    });

    expect(res.slots.length).toBe(3);
    expect(res.slots.some((s) => s.text === "学科")).toBe(true);
    expect(res.svgLinesXml).toContain("<line");
    expect(res.html).toContain("学科");
  });
});
