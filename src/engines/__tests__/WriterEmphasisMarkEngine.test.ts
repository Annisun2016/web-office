import { describe, it, expect } from "vitest";
import { WriterEmphasisMarkEngine } from "../WriterEmphasisMarkEngine";

describe("WriterEmphasisMarkEngine", () => {
  it("should render emphasis dots under every Chinese character", () => {
    const html = WriterEmphasisMarkEngine.renderEmphasisText("重点内容", "dot");
    expect(html).toContain("wo-emphasis-mark-group");
    expect(html).toContain("wo-emphasis-dot");
    expect(html).toContain("•");
    expect(html).toContain("重");
    expect(html).toContain("点");
  });

  it("should render proper noun underline", () => {
    const html = WriterEmphasisMarkEngine.renderEmphasisText("北京大学", "proper-noun");
    expect(html).toContain("wo-proper-noun-mark");
    expect(html).toContain("border-bottom:1.5px solid currentColor");
    expect(html).toContain("北京大学");
  });

  it("should render wavy underline", () => {
    const html = WriterEmphasisMarkEngine.renderEmphasisText("待修订段落", "wavy-underline");
    expect(html).toContain("wo-wavy-underline-mark");
    expect(html).toContain("text-decoration:underline wavy currentColor");
  });
});
