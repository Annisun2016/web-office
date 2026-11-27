import { describe, it, expect } from "vitest";
import { WriterChineseTableStyleEngine } from "../WriterChineseTableStyleEngine";

describe("WriterChineseTableStyleEngine", () => {
  it("should generate CSS for standard Chinese three-line table", () => {
    const css = WriterChineseTableStyleEngine.generateThreeLineTableCss({
      enableZebra: true,
      zebraColor: "#f1f5f9"
    });

    expect(css).toContain("border-top: 1.5pt solid #000000");
    expect(css).toContain("border-bottom: 1.5pt solid #000000");
    expect(css).toContain("border-bottom: 0.75pt solid #000000");
    expect(css).toContain("nth-child(even)");
    expect(css).toContain("#f1f5f9");
  });

  it("should apply classes to table HTML and format summary row", () => {
    const rawHtml = "<table><tr><th>科目</th><th>金额</th></tr><tr><td>合计</td><td>1000</td></tr></table>";
    const styledHtml = WriterChineseTableStyleEngine.applyTableClasses(rawHtml, {
      hasSummaryRow: true
    });

    expect(styledHtml).toContain('class="wo-chinese-three-line-table"');
    expect(styledHtml).toContain('class="wo-table-summary-row"');
  });
});
