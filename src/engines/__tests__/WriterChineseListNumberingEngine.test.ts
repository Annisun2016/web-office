import { describe, it, expect } from "vitest";
import { WriterChineseListNumberingEngine } from "../WriterChineseListNumberingEngine";

describe("WriterChineseListNumberingEngine", () => {
  it("should format heavenly stems (甲乙丙丁)", () => {
    expect(WriterChineseListNumberingEngine.formatNumber(1, "heavenly-stems")).toBe("甲");
    expect(WriterChineseListNumberingEngine.formatNumber(2, "heavenly-stems")).toBe("乙");
    expect(WriterChineseListNumberingEngine.formatNumber(10, "heavenly-stems")).toBe("癸");
    expect(WriterChineseListNumberingEngine.formatNumber(11, "heavenly-stems")).toBe("甲"); // 循环
  });

  it("should format earthly branches (子丑寅卯)", () => {
    expect(WriterChineseListNumberingEngine.formatNumber(1, "earthly-branches")).toBe("子");
    expect(WriterChineseListNumberingEngine.formatNumber(2, "earthly-branches")).toBe("丑");
    expect(WriterChineseListNumberingEngine.formatNumber(12, "earthly-branches")).toBe("亥");
  });

  it("should format formal financial digits and chapters", () => {
    expect(WriterChineseListNumberingEngine.formatNumber(1, "chinese-formal")).toBe("壹");
    expect(WriterChineseListNumberingEngine.formatNumber(5, "chinese-formal")).toBe("伍");
    expect(WriterChineseListNumberingEngine.formatNumber(1, "chinese-chapter")).toBe("第一章");
    expect(WriterChineseListNumberingEngine.formatNumber(2, "chinese-parenthesis")).toBe("（二）");
  });
});
