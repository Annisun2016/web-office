import { describe, expect, it } from "vitest";
import {
  NORMAL_DOTM_SECTION,
  NORMAL_DOTM_SETTINGS,
  resolveSectionMarginsForPage,
  type TypoSectionGeometry
} from "../TypoNormalDotmBaseline";
import { getColumnLeftTw } from "../TypoColumns";
import { DEFAULT_KINSOKU } from "../TypoKinsokuTables";
import { FIXED_MEASURER } from "./fixtures";
import type { TypoLayoutEnvironment } from "../TypoParagraphLayouter";

describe("TypoMirrorMargins & Gutter Physics", () => {
  it("calculates standard margins without mirror margins", () => {
    const sec: TypoSectionGeometry = {
      ...NORMAL_DOTM_SECTION,
      marginLeftTw: 1500,
      marginRightTw: 1200,
      marginTopTw: 1400,
      marginBottomTw: 1400,
      gutterTw: 300,
      gutterPosition: "left",
      mirrorMargins: false
    };

    const page1Margins = resolveSectionMarginsForPage(sec, 0); // 第 1 页
    // 左侧 = 1500 + 300 (左装订线) = 1800，右侧 = 1200
    expect(page1Margins.leftTw).toBe(1800);
    expect(page1Margins.rightTw).toBe(1200);

    const page2Margins = resolveSectionMarginsForPage(sec, 1); // 第 2 页
    expect(page2Margins.leftTw).toBe(1800);
    expect(page2Margins.rightTw).toBe(1200);
  });

  it("adds top gutter to top margin when gutter position is top", () => {
    const sec: TypoSectionGeometry = {
      ...NORMAL_DOTM_SECTION,
      marginTopTw: 1000,
      marginBottomTw: 1200,
      marginLeftTw: 1500,
      marginRightTw: 1500,
      gutterTw: 400,
      gutterPosition: "top",
      mirrorMargins: false
    };

    const margins = resolveSectionMarginsForPage(sec, 0);
    expect(margins.topTw).toBe(1400); // 1000 + 400
    expect(margins.leftTw).toBe(1500); // 左侧不受影响
  });

  it("flips inside and outside margins symmetrically across odd and even pages under mirror margins", () => {
    // 书籍排版：内侧（左）1600 + 装订线 400 = 2000 twips，外侧（右）1200 twips
    const sec: TypoSectionGeometry = {
      ...NORMAL_DOTM_SECTION,
      marginLeftTw: 1600,
      marginRightTw: 1200,
      gutterTw: 400,
      gutterPosition: "left",
      mirrorMargins: true
    };

    // 第 1 页（奇数页）：内侧在左，外侧在右
    const page1 = resolveSectionMarginsForPage(sec, 0);
    expect(page1.leftTw).toBe(2000);
    expect(page1.rightTw).toBe(1200);

    // 第 2 页（偶数页）：内侧翻转到右，外侧翻转到左
    const page2 = resolveSectionMarginsForPage(sec, 1);
    expect(page2.leftTw).toBe(1200);
    expect(page2.rightTw).toBe(2000);

    // 第 3 页（奇数页）：内侧在左，外侧在右
    const page3 = resolveSectionMarginsForPage(sec, 2);
    expect(page3.leftTw).toBe(2000);
    expect(page3.rightTw).toBe(1200);
  });

  it("resolves column left twips considering page parity and mirror margins", () => {
    const sec: TypoSectionGeometry = {
      ...NORMAL_DOTM_SECTION,
      marginLeftTw: 1800,
      marginRightTw: 1000,
      gutterTw: 0,
      mirrorMargins: true
    };
    const mockEnv: TypoLayoutEnvironment = {
      section: sec,
      columnWidthTw: 4000,
      settings: NORMAL_DOTM_SETTINGS,
      kinsokuRules: DEFAULT_KINSOKU,
      measurer: FIXED_MEASURER
    };

    // 第 1 页：第一栏从 1800 开始
    expect(getColumnLeftTw(mockEnv, 0, 0)).toBe(1800);
    // 第 2 页（偶数页）：第一栏从 1000 开始
    expect(getColumnLeftTw(mockEnv, 0, 1)).toBe(1000);
  });
});
