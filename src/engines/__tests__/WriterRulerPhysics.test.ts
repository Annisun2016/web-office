import { describe, expect, it } from "vitest";
import {
  computeRulerSliderCoordinates,
  isValidRulerTabStopClick
} from "../WriterPaginationAndRuler";

describe("WriterInteractiveRuler 交互式物理标尺计算", () => {
  it("应准确计算五联滑块的水平物理像素坐标", () => {
    const pageWidth = 794;
    const leftMargin = 96;
    const rightMargin = 96;
    const firstIndent = 28;
    const leftIndent = 14;
    const rightIndent = 20;

    const coords = computeRulerSliderCoordinates(
      pageWidth,
      leftMargin,
      rightMargin,
      firstIndent,
      leftIndent,
      rightIndent
    );

    expect(coords.leftMarginX).toBe(leftMargin - 5);
    expect(coords.rightMarginX).toBe(pageWidth - rightMargin - 5);
    expect(coords.firstIndentX).toBe(leftMargin + leftIndent + firstIndent - 5);
    expect(coords.leftIndentX).toBe(leftMargin + leftIndent - 5);
    expect(coords.rightIndentX).toBe(pageWidth - rightMargin - rightIndent - 5);
  });

  it("应准确判定标尺有效刻度区范围内的制表位点击", () => {
    const pageWidth = 794;
    const leftMargin = 96;
    const rightMargin = 96;

    const isInsideClick = isValidRulerTabStopClick(250, leftMargin, rightMargin, pageWidth);
    expect(isInsideClick).toBe(true);

    const isOutsideLeft = isValidRulerTabStopClick(50, leftMargin, rightMargin, pageWidth);
    expect(isOutsideLeft).toBe(false);

    const isOutsideRight = isValidRulerTabStopClick(750, leftMargin, rightMargin, pageWidth);
    expect(isOutsideRight).toBe(false);
  });
});
