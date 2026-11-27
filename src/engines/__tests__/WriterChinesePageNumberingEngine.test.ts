import { describe, it, expect } from "vitest";
import { WriterChinesePageNumberingEngine } from "../WriterChinesePageNumberingEngine";

describe("WriterChinesePageNumberingEngine", () => {
  it("should format page numbers in diverse Chinese and official doc styles", () => {
    expect(WriterChinesePageNumberingEngine.formatPageString(1, 10, "hyphen")).toBe("— 1 —");
    expect(WriterChinesePageNumberingEngine.formatPageString(2, 15, "chinese-ratio")).toBe("第 2 页，共 15 页");
    expect(WriterChinesePageNumberingEngine.formatPageString(3, 10, "dot")).toBe("· 3 ·");
    expect(WriterChinesePageNumberingEngine.formatPageString(4, 10, "bracket")).toBe("（4）");
  });

  it("should resolve mirror outside alignment for odd and even pages", () => {
    // 奇数页靠右，偶数页靠左
    expect(WriterChinesePageNumberingEngine.resolveAlignment(1, "mirror-outside")).toBe("right");
    expect(WriterChinesePageNumberingEngine.resolveAlignment(2, "mirror-outside")).toBe("left");
    expect(WriterChinesePageNumberingEngine.resolveAlignment(3, "mirror-outside")).toBe("right");
  });

  it("should render page number footer HTML", () => {
    const html = WriterChinesePageNumberingEngine.renderPageNumberFooter({
      currentPage: 5,
      totalPages: 20,
      format: "chinese-ratio",
      alignment: "mirror-outside"
    });

    expect(html).toContain("wo-chinese-page-footer");
    expect(html).toContain("第 5 页，共 20 页");
    expect(html).toContain("text-align:right");
  });
});
