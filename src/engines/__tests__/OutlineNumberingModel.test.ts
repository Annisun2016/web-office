import { describe, expect, it } from "vitest";
import {
  ORIGINAL_OUTLINE_PRESETS,
  cloneOutlineLevels,
  computeOutlineSequence,
  formatCustomNumberedItem,
  formatOutlineCounter,
  hasLinkedHeadingStyles,
  isStartAtValid
} from "../OutlineNumberingModel";

describe("OutlineNumberingModel", () => {
  it("包含原版全部 10 套 9 级多级编号预设，且 #1、#7、#10 链接标题样式", () => {
    expect(ORIGINAL_OUTLINE_PRESETS).toHaveLength(10);
    for (const preset of ORIGINAL_OUTLINE_PRESETS) {
      expect(preset.levels).toHaveLength(9);
    }
    expect(hasLinkedHeadingStyles(ORIGINAL_OUTLINE_PRESETS[0].levels)).toBe(true);
    expect(hasLinkedHeadingStyles(ORIGINAL_OUTLINE_PRESETS[4].levels)).toBe(false);
    expect(hasLinkedHeadingStyles(ORIGINAL_OUTLINE_PRESETS[6].levels)).toBe(true);
    expect(hasLinkedHeadingStyles(ORIGINAL_OUTLINE_PRESETS[9].levels)).toBe(true);
  });

  it("正确格式化中文数字、罗马数字、字母、带圈数字与无样式", () => {
    expect(formatOutlineCounter(1, 37)).toBe("一");
    expect(formatOutlineCounter(10, 37)).toBe("十");
    expect(formatOutlineCounter(12, 37)).toBe("十二");
    expect(formatOutlineCounter(25, 37)).toBe("二十五");
    expect(formatOutlineCounter(105, 37)).toBe("一百零五");
    expect(formatOutlineCounter(4, 1)).toBe("IV");
    expect(formatOutlineCounter(4, 2)).toBe("iv");
    expect(formatOutlineCounter(27, 3)).toBe("AA");
    expect(formatOutlineCounter(3, 28)).toBe("③");
    expect(formatOutlineCounter(5, 255)).toBe("");
  });

  it("按层级递增并在上级递增后自动重置下级计数器（预设 #5：1. / 1.1. / 1.2. / 2. / 2.1.）", () => {
    const preset5 = ORIGINAL_OUTLINE_PRESETS[4].levels;
    const seq = computeOutlineSequence(preset5, [0, 1, 1, 2, 0, 1], false);
    expect(seq).toEqual(["1.", "1.1.", "1.2.", "1.2.1.", "2.", "2.1."]);
  });

  it("正规形式编号（预设 #9/#10）将上级中文数字转为阿拉伯数字输出", () => {
    const preset9 = ORIGINAL_OUTLINE_PRESETS[8].levels;
    const seq = computeOutlineSequence(preset9, [0, 1, 2, 0, 1], false);
    expect(seq).toEqual(["第一章 ", "1.1.", "1.1.1.", "第二章 ", "2.1."]);
  });

  it("支持自定义起始编号与取消自动重置", () => {
    const custom = cloneOutlineLevels(ORIGINAL_OUTLINE_PRESETS[4].levels);
    custom[0].startAt = 3;
    custom[1].startAt = 5;
    custom[1].restartAfterLevel = 0;
    const seq = computeOutlineSequence(custom, [0, 1, 0, 1], false);
    expect(seq).toEqual(["3.", "3.5.", "4.", "4.6."]);
  });

  it("格式化单级自定义编号并校验起始编号范围", () => {
    const marker = formatCustomNumberedItem(
      {
        startAt: 5,
        numberStyle: 0,
        formatTemplate: "[%1]",
        numberAlignment: "left",
        alignedAtTw: 0,
        tabSpaceTw: 425,
        textIndentTw: 425
      },
      2
    );
    expect(marker).toBe("[7] ");
    expect(isStartAtValid(0)).toBe(true);
    expect(isStartAtValid(32767)).toBe(true);
    expect(isStartAtValid(-1)).toBe(false);
    expect(isStartAtValid(32768)).toBe(false);
  });
});
