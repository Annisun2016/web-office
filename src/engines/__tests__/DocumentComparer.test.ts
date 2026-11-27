import { describe, expect, it } from "vitest";
import { compareParagraphLists, type DocumentCompareSettings } from "../DocumentComparer";
import { diffTextWithOptions } from "../TextDiff";

function makeSettings(overrides: Partial<DocumentCompareSettings> = {}): DocumentCompareSettings {
  return {
    originalAuthor: "甲方法务",
    revisedAuthor: "乙方法务",
    granularity: "char",
    shouldIncludeInsertDelete: true,
    shouldIncludeTable: true,
    shouldIncludeComment: true,
    shouldIncludeFootEndNote: true,
    shouldIncludeTextBox: true,
    shouldCompareCase: true,
    shouldIncludeField: true,
    shouldCompareBlank: true,
    ...overrides
  };
}

describe("DocumentComparer", () => {
  it("字词级别按英文单词整体标记差异，字符级别拆分到字母", () => {
    const wordOps = diffTextWithOptions("pay 100 dollars", "pay 200 dollars", {
      granularity: "word",
      shouldCompareCase: true,
      shouldCompareBlank: true,
      shouldIncludeInsertDelete: true
    });
    expect(wordOps).toEqual([
      { kind: "equal", text: "pay " },
      { kind: "delete", text: "100" },
      { kind: "insert", text: "200" },
      { kind: "equal", text: " dollars" }
    ]);
  });

  it("取消勾选大小写更改与空白区域时忽略对应差异", () => {
    const outcome = compareParagraphLists(
      ["Hello   World"],
      ["hello world"],
      makeSettings({ shouldCompareCase: false, shouldCompareBlank: false })
    );
    expect(outcome.hasDifference).toBe(false);
    expect(outcome.mergedHtml).toBe("");
  });

  it("生成带原文档与修订文档修订者属性的 ins / del 标记", () => {
    const outcome = compareParagraphLists(
      ["违约金比例为 5%。"],
      ["违约金比例为 10%。"],
      makeSettings({ granularity: "word" }),
      "14:20"
    );
    expect(outcome.hasDifference).toBe(true);
    expect(outcome.mergedHtml).toContain('class="wo-rev-del" data-rev-id="cmp-1" data-rev-author="甲方法务" data-rev-time="14:20">5');
    expect(outcome.mergedHtml).toContain('class="wo-rev-ins" data-rev-id="cmp-2" data-rev-author="乙方法务" data-rev-time="14:20">10');
  });
});
