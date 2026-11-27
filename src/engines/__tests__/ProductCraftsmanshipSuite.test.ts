import { describe, expect, it } from "vitest";
import {
  analyzeDocumentInsights,
  buildStandalonePrintHtmlDocument,
  convertWriterHtmlToMarkdown,
  exportSlidesToTeleprompterMarkdown,
  formatCurrentTimestamp,
  getLocalCacheDiagnostics,
  profileSpreadsheetQuality,
  saveLocalDocSnapshot,
  WPP_BUSINESS_PALETTES
} from "../ProductCraftsmanshipSuite";

describe("产品深度打磨 8 项旗舰生产力套件实证", () => {
  it("文档可读性统计、Markdown 转换与独立打印级 HTML 构建", () => {
    const html = `<h1>年度报告</h1><p>核心指标 <strong>增长 25%</strong>，参考 <a href="https://example.com">详情</a>。</p><table><tr><td>A</td></tr></table>`;
    const report = analyzeDocumentInsights(html);
    expect(report.cjkChars).toBeGreaterThanOrEqual(10);
    expect(report.tableCount).toBe(1);
    expect(report.estimatedReadMinutes).toBeGreaterThanOrEqual(1);

    const md = convertWriterHtmlToMarkdown(html);
    expect(md).toContain("# 年度报告");
    expect(md).toContain("**增长 25%**");
    expect(md).toContain("[详情](https://example.com)");

    const standalone = buildStandalonePrintHtmlDocument("年度报告", html);
    expect(standalone).toContain("<!DOCTYPE html>");
    expect(standalone).toContain("<title>年度报告</title>");
  });

  it("电子表格质量诊断准确识别均值、重复项与公式错误坐标", () => {
    const profile = profileSpreadsheetQuality({
      A1: "10",
      A2: "20",
      A3: "20",
      B1: "#DIV/0!",
      B2: "#REF!",
      C1: "=SUM(A1:A3)"
    });
    expect(profile.nonEmptyCells).toBe(6);
    expect(profile.numericCount).toBe(3);
    expect(profile.mean).toBeCloseTo(16.6667, 3);
    expect(profile.duplicateCount).toBe(1);
    expect(profile.formulaErrorCoords).toEqual(["B1", "B2"]);
  });

  it("演示商务配色表、演讲提词稿导出、本地快照、时间戳与缓存诊断", () => {
    expect(WPP_BUSINESS_PALETTES.length).toBeGreaterThanOrEqual(4);
    const script = exportSlidesToTeleprompterMarkdown([
      { headline: "开场", subtitle: "季度复盘", bullets: ["业绩达成", "重点规划"], speakerNotes: "语速放慢" }
    ]);
    expect(script).toContain("## 第 1 页：开场");
    expect(script).toContain("**演讲者备注**：语速放慢");

    const snap = saveLocalDocSnapshot("doc-1", "<p>正文快照</p>", "初稿");
    expect(snap.label).toBe("初稿");
    expect(snap.charCount).toBe(4);

    const ts = formatCurrentTimestamp("iso", new Date(2026, 10, 27, 9, 5));
    expect(ts).toBe("2026-11-27 09:05");

    const diag = getLocalCacheDiagnostics();
    expect(diag.estimatedStorageBytes).toBeGreaterThanOrEqual(0);
  });
});
