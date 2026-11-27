import { describe, expect, it } from "vitest";
import { layoutTypoParagraph } from "../TypoParagraphLayouter";
import {
  computeGlyphVerticalOffsetTw,
  parseTextAlignmentAttr
} from "../TypoTextAlignment";
import { NORMAL_ENV, para, run } from "./fixtures";

describe("TypoTextAlignment 中文文字对齐基线 (top/center/baseline/bottom)", () => {
  it("computeGlyphVerticalOffsetTw 计算不同模式下的基线垂直偏移量", () => {
    const lineHeightTw = 480;
    const lineBaselineTw = 380;
    const glyphAscentTw = 190;
    const glyphDescentTw = 50;

    // baseline / auto 返回 0
    expect(computeGlyphVerticalOffsetTw("baseline", lineHeightTw, lineBaselineTw, glyphAscentTw, glyphDescentTw)).toBe(0);
    expect(computeGlyphVerticalOffsetTw("auto", lineHeightTw, lineBaselineTw, glyphAscentTw, glyphDescentTw)).toBe(0);
    expect(computeGlyphVerticalOffsetTw(undefined, lineHeightTw, lineBaselineTw, glyphAscentTw, glyphDescentTw)).toBe(0);

    // top: 顶端对齐，glyphAscentTw(190) - lineBaselineTw(380) = -190
    const topOffset = computeGlyphVerticalOffsetTw("top", lineHeightTw, lineBaselineTw, glyphAscentTw, glyphDescentTw);
    expect(topOffset).toBe(-190);

    // center: 垂直居中对齐
    const centerOffset = computeGlyphVerticalOffsetTw("center", lineHeightTw, lineBaselineTw, glyphAscentTw, glyphDescentTw);
    // currentCenter = 380 - (190 - 50)/2 = 310; targetCenter = 240; offset = 240 - 310 = -70
    expect(centerOffset).toBe(-70);

    // bottom: 底端对齐
    const bottomOffset = computeGlyphVerticalOffsetTw("bottom", lineHeightTw, lineBaselineTw, glyphAscentTw, glyphDescentTw);
    // currentBottom = 380 + 50 = 430; targetBottom = 480; offset = 480 - 430 = 50
    expect(bottomOffset).toBe(50);
  });

  it("parseTextAlignmentAttr 字符串容错解析", () => {
    expect(parseTextAlignmentAttr("top")).toBe("top");
    expect(parseTextAlignmentAttr("CENTER")).toBe("center");
    expect(parseTextAlignmentAttr("baseline")).toBe("baseline");
    expect(parseTextAlignmentAttr("bottom")).toBe("bottom");
    expect(parseTextAlignmentAttr("invalid")).toBeUndefined();
    expect(parseTextAlignmentAttr(null)).toBeUndefined();
  });

  it("在不同字号混排段落中，layoutTypoParagraph 根据 textAlignment 为字形生成 yOffsetTw", () => {
    const mixedPara = para(
      [
        run("大字", { fontSizeHalfPt: 60 }),
        run("小字", { fontSizeHalfPt: 20 })
      ],
      {
        textAlignment: "center"
      }
    );

    const layout = layoutTypoParagraph(mixedPara, NORMAL_ENV);
    expect(layout.lines.length).toBeGreaterThanOrEqual(1);

    const line = layout.lines[0];
    const smallGlyphs = line.glyphs.filter((g) => g.fontSizeTw === 200);
    expect(smallGlyphs.length).toBeGreaterThan(0);
    expect(smallGlyphs[0].yOffsetTw).toBeDefined();
    expect(typeof smallGlyphs[0].yOffsetTw).toBe("number");
  });
});
