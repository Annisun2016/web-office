import { describe, expect, it } from "vitest";
import {
  USE_ASIAN_FONT,
  buildFontCssMap,
  readFontDialogState,
  splitFontFamilies,
  toggleFontEffect,
  type FontComputedSnapshot
} from "../FontDialogSettings";

function makeSnapshot(overrides: Partial<FontComputedSnapshot> = {}): FontComputedSnapshot {
  return {
    fontFamily: "\"Times New Roman\", \"宋体\", sans-serif",
    fontWeight: "400",
    fontStyle: "normal",
    fontSizePx: 14,
    color: "rgb(0, 0, 0)",
    textDecorationLine: "none",
    textDecorationStyle: "solid",
    textDecorationColor: "rgb(0, 0, 0)",
    textDecorationThickness: "auto",
    textEmphasisStyle: "none",
    verticalAlign: "baseline",
    fontVariantCaps: "normal",
    textTransform: "none",
    textShadow: "none",
    textStroke: "0px",
    letterSpacing: "normal",
    fontKerning: "auto",
    ...overrides
  };
}

describe("FontDialogSettings", () => {
  it("从计算样式读取中西文字体、字号与默认效果", () => {
    const state = readFontDialogState(makeSnapshot());
    expect(state.latinFont).toBe("Times New Roman");
    expect(state.asianFont).toBe("宋体");
    expect(state.sizePt).toBe(10.5);
    expect(state.fontColor).toBe("");
    expect(state.underline).toBe("none");
    const asianOnly = readFontDialogState(makeSnapshot({ fontFamily: "\"黑体\", sans-serif" }));
    expect(asianOnly.latinFont).toBe(USE_ASIAN_FONT);
    expect(asianOnly.asianFont).toBe("黑体");
  });

  it("读取下划线类型、双删除线、上标与字符间距", () => {
    const state = readFontDialogState(makeSnapshot({
      textDecorationLine: "underline",
      textDecorationStyle: "wavy",
      textDecorationColor: "rgb(255, 0, 0)",
      verticalAlign: "super",
      fontSizePx: 14,
      letterSpacing: "-2px"
    }));
    expect(state.underline).toBe("wave");
    expect(state.underlineColor).toBe("rgb(255, 0, 0)");
    expect(state.effects.isSuperscript).toBe(true);
    expect(state.sizePt).toBe(16);
    expect(state.spacing).toBe("condensed");
    expect(state.spacingPt).toBe(1.5);
    const strike = readFontDialogState(makeSnapshot({ textDecorationLine: "line-through", textDecorationStyle: "double" }));
    expect(strike.effects.isDoubleStrike).toBe(true);
    expect(strike.effects.isStrike).toBe(false);
  });

  it("互斥效果：勾选一项会取消对应项", () => {
    const base = readFontDialogState(makeSnapshot()).effects;
    const withSuper = toggleFontEffect(base, "isSuperscript", true);
    const withSub = toggleFontEffect(withSuper, "isSubscript", true);
    expect(withSub.isSuperscript).toBe(false);
    expect(withSub.isSubscript).toBe(true);
    const emboss = toggleFontEffect(toggleFontEffect(base, "isShadow", true), "isEmboss", true);
    expect(emboss.isShadow).toBe(false);
  });

  it("生成行内 CSS 并可由计算样式往返读回", () => {
    const state = readFontDialogState(makeSnapshot());
    const css = buildFontCssMap({
      ...state,
      latinFont: "Arial",
      asianFont: "楷体",
      isBold: true,
      underline: "double",
      underlineColor: "rgb(0, 0, 255)",
      effects: { ...state.effects, isSmallCaps: true },
      emphasis: "dot",
      position: "raised",
      positionPt: 3,
      spacing: "expanded",
      spacingPt: 1
    });
    expect(css["font-family"]).toBe("\"Arial\", \"楷体\", sans-serif");
    expect(css["font-weight"]).toBe("700");
    expect(css["text-decoration-line"]).toBe("underline");
    expect(css["text-decoration-style"]).toBe("double");
    expect(css["text-decoration-color"]).toBe("rgb(0, 0, 255)");
    expect(css["font-variant-caps"]).toBe("small-caps");
    expect(css["text-emphasis-style"]).toBe("filled dot");
    expect(css["vertical-align"]).toBe("3pt");
    expect(css["letter-spacing"]).toBe("1pt");
    expect(css.color).toBeUndefined();
  });

  it("按字体名称区分中文字体与西文字体列表", () => {
    const split = splitFontFamilies(["宋体", "Arial", "PingFang SC", "Calibri"]);
    expect(split.asian).toEqual(["宋体", "PingFang SC"]);
    expect(split.latin).toEqual(["Arial", "Calibri"]);
  });
});
