import { describe, expect, it } from "vitest";
import {
  DEFAULT_PAGE_NUMBERING,
  PAGE_NUMBER_POSITIONS,
  PAGE_NUMBER_STYLE_IDS,
  buildPageNumberStyleSample,
  formatPageNumber,
  resolveAlignForPage,
  resolveFrameTextForPage,
  resolveZoneTemplateForPage,
  toEnglishCardinal,
  toKanjiNumber
} from "../PageNumberFormat";

describe("PageNumberFormat", () => {
  it("样式列表按原版编号顺序，共 17 项；位置共 10 项", () => {
    expect(PAGE_NUMBER_STYLE_IDS).toEqual([0, 57, 14, 28, 37, 38, 2, 3, 4, 30, 31, 10, 20, 21, 5, 6, 7]);
    expect(PAGE_NUMBER_POSITIONS.map((position) => position.label)).toEqual([
      "底端居中", "右下对齐", "左下对齐", "顶端居中", "右上对齐", "左上对齐", "底端外侧", "底端内侧", "顶端外侧", "顶端内侧"
    ]);
  });

  it("样式示例文字", () => {
    expect(buildPageNumberStyleSample(0)).toBe("1,2,3...");
    expect(buildPageNumberStyleSample(57)).toBe("-1-,-2-,-3-...");
    expect(buildPageNumberStyleSample(14)).toBe("１,２,３...");
    expect(buildPageNumberStyleSample(28)).toBe("①,②,③...");
    expect(buildPageNumberStyleSample(37)).toBe("一,二,三...");
    expect(buildPageNumberStyleSample(38)).toBe("壹,贰,叁...");
    expect(buildPageNumberStyleSample(30)).toBe("甲,乙,丙...");
    expect(buildPageNumberStyleSample(20)).toBe("ア,イ,ウ...");
    expect(buildPageNumberStyleSample(21)).toBe("イ,ロ,ハ...");
    expect(buildPageNumberStyleSample(5)).toBe("1st,2nd,3rd...");
    expect(buildPageNumberStyleSample(6)).toBe("One,Two,Three...");
    expect(buildPageNumberStyleSample(7)).toBe("First,Second,Third...");
  });

  it("中文、日文与英文写法", () => {
    expect(formatPageNumber(10, 37)).toBe("十");
    expect(formatPageNumber(15, 37)).toBe("十五");
    expect(formatPageNumber(25, 37)).toBe("二十五");
    expect(formatPageNumber(12, 38)).toBe("壹拾贰");
    expect(toKanjiNumber(111)).toBe("百十一");
    expect(toKanjiNumber(2024)).toBe("二千二十四");
    expect(toEnglishCardinal(121)).toBe("one hundred twenty-one");
    expect(formatPageNumber(12, 7)).toBe("Twelfth");
    expect(formatPageNumber(21, 7)).toBe("Twenty-first");
    expect(formatPageNumber(13, 5)).toBe("13th");
    expect(formatPageNumber(11, 28)).toBe("11");
    expect(formatPageNumber(0, 3)).toBe("0");
  });

  it("内侧 / 外侧按奇偶页镜像", () => {
    expect(resolveAlignForPage("outer", 1)).toBe("right");
    expect(resolveAlignForPage("outer", 2)).toBe("left");
    expect(resolveAlignForPage("inner", 1)).toBe("left");
    expect(resolveAlignForPage("inner", 2)).toBe("right");
  });

  it("起始页码与首页不显示", () => {
    const numbering = { styleId: 2 as const, startAt: 5, isFirstPageShown: false };
    expect(resolveFrameTextForPage(0, numbering)).toBe("");
    expect(resolveFrameTextForPage(1, numbering)).toBe("vi");
    expect(resolveZoneTemplateForPage("第 {PAGE} 页 共 {NUMPAGES} 页", 0, 3, numbering)).toBe("");
    expect(resolveZoneTemplateForPage("第 {PAGE} 页 共 {NUMPAGES} 页", 2, 3, numbering)).toBe("第 vii 页 共 3 页");
    expect(resolveZoneTemplateForPage("第 {PAGE} 页", 1, 3, DEFAULT_PAGE_NUMBERING)).toBe("第 2 页");
  });
});
