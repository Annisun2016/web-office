import { describe, expect, it } from "vitest";
import {
  buildTransformCss,
  computeNextTransformState,
  resolveWrapCssSpec
} from "../WriterArrangeEngine";

describe("WriterArrangeEngine", () => {
  it("返回全部 7 种文字环绕样式规格", () => {
    expect(resolveWrapCssSpec("inLine").display).toBe("inline-block");
    expect(resolveWrapCssSpec("square").float).toBe("left");
    expect(resolveWrapCssSpec("tight").float).toBe("left");
    expect(resolveWrapCssSpec("inFront").zIndex).toBe("20");
    expect(resolveWrapCssSpec("behind").zIndex).toBe("0");
    expect(resolveWrapCssSpec("topBottom").display).toBe("block");
    expect(resolveWrapCssSpec("through").float).toBe("right");
  });

  it("计算旋转 90 度、自由角度与水平/垂直翻转状态并生成 CSS transform", () => {
    expect(buildTransformCss(0, false, false)).toBe("");
    expect(buildTransformCss(90, true, false)).toBe("rotate(90deg) scaleX(-1)");
    let state = { deg: 0, isFlipX: false, isFlipY: false };
    state = computeNextTransformState(state, "right90");
    expect(state.deg).toBe(90);
    state = computeNextTransformState(state, "flipY");
    expect(buildTransformCss(state.deg, state.isFlipX, state.isFlipY)).toBe("rotate(90deg) scaleY(-1)");
    state = computeNextTransformState(state, "left90");
    expect(state.deg).toBe(0);
    state = computeNextTransformState(state, "setAngle", -45);
    expect(state.deg).toBe(315);
  });
});
