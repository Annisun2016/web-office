import { describe, expect, it } from "vitest";
import {
  TEXT_DIRECTION_SPECS,
  applyTextDirectionCss,
  getTextDirectionSpec,
  readElementTextDirection,
  type TextDirectionElementLike
} from "../TextDirectionSettings";

function createFakeElement(): TextDirectionElementLike {
  return {
    dataset: {},
    style: {
      writingMode: "",
      textOrientation: ""
    }
  };
}

describe("TextDirectionSettings", () => {
  it("6 种方向模式具备唯一对象名与流向标识", () => {
    const objectNames = new Set(TEXT_DIRECTION_SPECS.map((spec) => spec.objectName));
    expect(TEXT_DIRECTION_SPECS).toHaveLength(6);
    expect(objectNames.size).toBe(6);
    expect(getTextDirectionSpec("horizontal").isVerticalFlow).toBe(false);
    expect(getTextDirectionSpec("verticalRl").isVerticalFlow).toBe(true);
    expect(getTextDirectionSpec("rotate90").textOrientationCss).toBe("sideways");
  });

  it("应用文字方向后可从 DOM 属性与样式往返读取并重置为水平", () => {
    const fakeCell = createFakeElement();
    applyTextDirectionCss(fakeCell, "verticalRl");
    expect(fakeCell.dataset.textDirection).toBe("verticalRl");
    expect(fakeCell.style.writingMode).toBe("vertical-rl");
    expect(fakeCell.style.textOrientation).toBe("upright");
    expect(readElementTextDirection(fakeCell)).toBe("verticalRl");

    applyTextDirectionCss(fakeCell, "rotate90");
    expect(readElementTextDirection(fakeCell)).toBe("rotate90");

    applyTextDirectionCss(fakeCell, "horizontal");
    expect(fakeCell.dataset.textDirection).toBeUndefined();
    expect(fakeCell.style.writingMode).toBe("horizontal-tb");
    expect(fakeCell.style.textOrientation).toBe("");
    expect(readElementTextDirection(fakeCell)).toBe("horizontal");
  });

  it("缺失 dataset 时按 CSS writingMode 回退推断方向", () => {
    const legacyEl = createFakeElement();
    legacyEl.style.writingMode = "vertical-rl";
    expect(readElementTextDirection(legacyEl)).toBe("verticalRl");
    legacyEl.style.textOrientation = "sideways";
    expect(readElementTextDirection(legacyEl)).toBe("rotate90");
    expect(readElementTextDirection(null)).toBe("horizontal");
  });
});
