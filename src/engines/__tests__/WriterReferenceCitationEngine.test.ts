import { describe, it, expect } from "vitest";
import { WriterReferenceCitationEngine } from "../WriterReferenceCitationEngine";

describe("WriterReferenceCitationEngine", () => {
  it("should compress continuous reference indices into ranges according to GB/T 7714", () => {
    // 3个及以上连续引用合并为连字符
    expect(WriterReferenceCitationEngine.compressCitationIndices([1, 2, 3])).toBe("[1-3]");
    expect(WriterReferenceCitationEngine.compressCitationIndices([1, 2, 3, 4, 5])).toBe("[1-5]");
    // 2个连续引用使用逗号隔开
    expect(WriterReferenceCitationEngine.compressCitationIndices([1, 2])).toBe("[1, 2]");
    // 非连续与混合引用
    expect(WriterReferenceCitationEngine.compressCitationIndices([1, 2, 3, 5, 7, 8, 9])).toBe("[1-3, 5, 7-9]");
  });

  it("should scan and compress consecutive citation brackets in full text", () => {
    const rawText = "相关排版规范请参考文献[1][2][3]，进一步研究参见[4][6][7][8]。";
    const compressed = WriterReferenceCitationEngine.compressCitationsInText(rawText);

    expect(compressed).toBe("相关排版规范请参考文献[1-3]，进一步研究参见[4, 6-8]。");
  });

  it("should render superscript citation badge", () => {
    const sup = WriterReferenceCitationEngine.renderSuperscriptCitation("[1-3]");
    expect(sup).toContain('class="wo-ref-citation"');
    expect(sup).toContain("[1-3]");
  });
});
