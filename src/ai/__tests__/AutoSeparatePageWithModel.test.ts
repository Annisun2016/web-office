import { describe, expect, it } from "vitest";
import { parsePageBreakSuggestions } from "../AutoSeparatePageWithModel";

describe("AutoSeparatePageWithModel", () => {
  it("解析去重升序的分页段落编号", () => {
    const raw = '```json\n{"breaks":[{"beforeIndex":3,"reason":"第二章标题"},{"beforeIndex":1,"reason":"摘要结束"},{"beforeIndex":3,"reason":"重复"}]}\n```';
    expect(parsePageBreakSuggestions(raw, 5)).toEqual([
      { beforeIndex: 1, reason: "摘要结束" },
      { beforeIndex: 3, reason: "第二章标题" }
    ]);
  });

  it("拒绝首段前分页与越界段落编号", () => {
    expect(() => parsePageBreakSuggestions('{"breaks":[{"beforeIndex":0,"reason":"首段"}]}', 4)).toThrow(/编号/);
    expect(() => parsePageBreakSuggestions('{"breaks":[{"beforeIndex":4,"reason":"越界"}]}', 4)).toThrow(/编号/);
  });
});
