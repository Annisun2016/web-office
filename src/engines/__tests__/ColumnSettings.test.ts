import { describe, expect, it } from "vitest";
import {
  DEFAULT_COLUMN_SPACING_TW,
  buildEqualColumns,
  buildPresetColumns,
  detectColumnPreset,
  fitColumnsToBody,
  getMaxColumnCount,
  toTypoColumnLayout,
  validateColumns
} from "../ColumnSettings";

const BODY_TW = 8306;

describe("ColumnSettings", () => {
  it("等宽分栏：宽度与间距之和等于版心宽度", () => {
    const two = buildEqualColumns(2, DEFAULT_COLUMN_SPACING_TW, BODY_TW, false);
    expect(two.widthsTw).toEqual([3941, 3941]);
    expect(two.spacingsTw).toEqual([425]);
    expect(buildEqualColumns(99, DEFAULT_COLUMN_SPACING_TW, BODY_TW, false).widthsTw.length).toBe(getMaxColumnCount(BODY_TW));
  });

  it("偏左 / 偏右：窄栏占可用宽度的三分之一", () => {
    expect(buildPresetColumns("left", BODY_TW, false).widthsTw).toEqual([2627, 5254]);
    expect(buildPresetColumns("right", BODY_TW, false).widthsTw).toEqual([5254, 2627]);
    expect(detectColumnPreset(buildPresetColumns("right", BODY_TW, true), BODY_TW)).toBe("right");
    expect(detectColumnPreset({ isEqualWidth: false, widthsTw: [3000, 4881], spacingsTw: [425], hasLineBetween: false }, BODY_TW)).toBeNull();
  });

  it("版心变化时按比例缩放，单栏不生成分栏几何", () => {
    const left = buildPresetColumns("left", BODY_TW, false);
    const fitted = fitColumnsToBody(left, BODY_TW / 2);
    expect(fitted.widthsTw.reduce((sum, widthTw) => sum + widthTw, 0) + fitted.spacingsTw[0]).toBeCloseTo(BODY_TW / 2, -1);
    expect(toTypoColumnLayout(buildPresetColumns("one", BODY_TW, false), BODY_TW)).toBeUndefined();
    expect(toTypoColumnLayout(buildPresetColumns("three", BODY_TW, true), BODY_TW)?.hasLineBetween).toBe(true);
  });

  it("校验：栏过窄、总宽超出版心", () => {
    expect(validateColumns({ isEqualWidth: false, widthsTw: [100, 7781], spacingsTw: [425], hasLineBetween: false }, BODY_TW)).toBe("tooNarrow");
    expect(validateColumns({ isEqualWidth: false, widthsTw: [5000, 5000], spacingsTw: [425], hasLineBetween: false }, BODY_TW)).toBe("tooWide");
    expect(validateColumns(buildPresetColumns("two", BODY_TW, false), BODY_TW)).toBeNull();
  });
});
