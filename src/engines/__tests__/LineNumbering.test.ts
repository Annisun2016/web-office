import { describe, expect, it } from "vitest";
import {
  DEFAULT_LINE_NUMBERING,
  applyLineNumberMenuCommand,
  assignLineNumbers,
  resolveLineNumberDistanceTw,
  type LineNumberCandidate
} from "../LineNumbering";

const plain = (count: number): LineNumberCandidate[] =>
  Array.from({ length: count }, () => ({ isSuppressed: false, isBlank: false }));

describe("LineNumbering", () => {
  it("未启用时不显示行号", () => {
    expect(assignLineNumbers([plain(2)], DEFAULT_LINE_NUMBERING)).toEqual([[null, null]]);
  });

  it("每页重编与连续编号", () => {
    const enabled = { ...DEFAULT_LINE_NUMBERING, isEnabled: true };
    expect(assignLineNumbers([plain(2), plain(2)], enabled)).toEqual([[1, 2], [1, 2]]);
    expect(assignLineNumbers([plain(2), plain(2)], { ...enabled, restartMode: "continuous" })).toEqual([[1, 2], [3, 4]]);
    expect(assignLineNumbers([plain(2), plain(2)], { ...enabled, restartMode: "section" })).toEqual([[1, 2], [3, 4]]);
  });

  it("行号间隔、起始值、禁止段落与空行", () => {
    const state = { ...DEFAULT_LINE_NUMBERING, isEnabled: true, startAt: 3, countBy: 2, isBlankLineSkipped: true };
    const lines: LineNumberCandidate[] = [
      { isSuppressed: false, isBlank: false },
      { isSuppressed: true, isBlank: false },
      { isSuppressed: false, isBlank: true },
      { isSuppressed: false, isBlank: false },
      { isSuppressed: false, isBlank: false }
    ];
    expect(assignLineNumbers([lines], state)).toEqual([[null, null, null, 4, null]]);
  });

  it("菜单命令与距正文换算", () => {
    const continuous = applyLineNumberMenuCommand(DEFAULT_LINE_NUMBERING, "linenumcontinuous");
    expect(continuous).toMatchObject({ isEnabled: true, restartMode: "continuous" });
    expect(applyLineNumberMenuCommand(DEFAULT_LINE_NUMBERING, "bold")).toBeNull();
    expect(resolveLineNumberDistanceTw(DEFAULT_LINE_NUMBERING)).toBe(360);
    expect(resolveLineNumberDistanceTw({ ...DEFAULT_LINE_NUMBERING, distanceMm: 10 })).toBe(567);
  });
});
