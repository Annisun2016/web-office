import { describe, expect, it } from "vitest";
import { diffParagraphs, diffText, summarizeParagraphDiff } from "../TextDiff";

describe("TextDiff", () => {
  it("字符级差异合并相邻操作", () => {
    expect(diffText("今天天气很好", "今天天气不好")).toEqual([
      { kind: "equal", text: "今天天气" },
      { kind: "delete", text: "很" },
      { kind: "insert", text: "不" },
      { kind: "equal", text: "好" }
    ]);
    expect(diffText("", "新增")).toEqual([{ kind: "insert", text: "新增" }]);
  });

  it("段落级比较：相同、删除、插入与修改", () => {
    const before = ["第一章 总则", "甲方负责付款。", "附则"];
    const after = ["第一章 总则", "甲方负责按期付款。", "新增保密条款。", "附则"];
    const entries = diffParagraphs(before, after);
    expect(entries.map((entry) => entry.kind)).toEqual(["equal", "modify", "insert", "equal"]);
    expect(entries[1].inline).toEqual([
      { kind: "equal", text: "甲方负责" },
      { kind: "insert", text: "按期" },
      { kind: "equal", text: "付款。" }
    ]);
    expect(summarizeParagraphDiff(entries)).toEqual({ insertedParagraphs: 1, deletedParagraphs: 0, modifiedParagraphs: 1 });
  });

  it("整段删除", () => {
    const entries = diffParagraphs(["A", "B", "C"], ["A", "C"]);
    expect(entries.map((entry) => entry.kind)).toEqual(["equal", "delete", "equal"]);
  });
});
