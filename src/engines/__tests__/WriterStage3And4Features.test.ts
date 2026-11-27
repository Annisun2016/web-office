import { describe, expect, it } from "vitest";
import { lookupSynonymsInLexicon } from "../WriterThesaurusAndSectionFeatures";

describe("WriterThesaurusAndSectionFeatures 双语同义词库查询测试", () => {
  it("支持中文与英文核心词汇精确及反向近义词查找", () => {
    expect(lookupSynonymsInLexicon("重要")).toContain("关键");
    expect(lookupSynonymsInLexicon("crucial")).toContain("important");
    expect(lookupSynonymsInLexicon("improve")).toContain("enhance");
    expect(lookupSynonymsInLexicon("")).toEqual([]);
  });
});
