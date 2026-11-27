import { describe, it, expect } from "vitest";
import { WriterDuplicateDetectionEngine } from "../WriterDuplicateDetectionEngine";

describe("WriterDuplicateDetectionEngine", () => {
  const references = [
    "本研究构建了高效的大规模排版引擎架构，显著优化了文档处理性能并开展了实验分析。"
  ];

  it("should detect duplicate paragraphs based on n-gram similarity", () => {
    const candidates = [
      "本研究构建了高效的大规模排版引擎架构，显著优化了系统处理性能。",
      "这是一段完全不相干的文字描述内容。"
    ];

    const matches = WriterDuplicateDetectionEngine.detectDuplicates(candidates, references, {
      ngramSize: 3,
      threshold: 0.4
    });

    expect(matches.length).toBe(1);
    expect(matches[0].paragraphIndex).toBe(0);
    expect(matches[0].similarity).toBeGreaterThanOrEqual(0.4);
    expect(matches[0].highlightedHtml).toContain("wo-duplicate-high-risk");
    expect(matches[0].matchedSnippets.length).toBeGreaterThan(0);
  });

  it("should provide synonym recommendations for duplicate phrases", () => {
    const candidates = ["我们需要显著优化核心架构，全面开展测试。"];
    const matches = WriterDuplicateDetectionEngine.detectDuplicates(candidates, references, {
      ngramSize: 2,
      threshold: 0.2
    });

    expect(matches.length).toBe(1);
    const suggestions = matches[0].synonymSuggestions;
    expect(suggestions.some((s) => s.original === "显著")).toBe(true);
    expect(suggestions.some((s) => s.original === "优化")).toBe(true);
    expect(suggestions.some((s) => s.original === "开展")).toBe(true);
  });
});
