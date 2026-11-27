import { describe, expect, it } from "vitest";
import { buildChartHtml, defaultChartData, isChartOptionUnsupported, SUPPORTED_CHART_TYPES } from "../WriterChart";

describe("WriterChart extended types and options", () => {
  it("包含组合图与股价图共 10 种图表类型并生成有效 SVG", () => {
    expect(SUPPORTED_CHART_TYPES).toContain("combination");
    expect(SUPPORTED_CHART_TYPES).toContain("stock");
    const data = defaultChartData();
    data.options.upDownBars = true;
    data.options.dropLines = true;
    data.stylePreset = "dark";
    const comboHtml = buildChartHtml(data, "combination");
    expect(comboHtml).toContain("<polyline");
    expect(comboHtml).toContain("#0f172a");
    const stockHtml = buildChartHtml(data, "stock");
    expect(stockHtml).toContain('data-wo-chart-type="stock"');
  });

  it("正确限制条形图与饼图对涨跌柱线和投射线的支持", () => {
    expect(isChartOptionUnsupported("column", "upDownBars")).toBe(false);
    expect(isChartOptionUnsupported("line", "dropLines")).toBe(false);
    expect(isChartOptionUnsupported("pie", "upDownBars")).toBe(true);
    expect(isChartOptionUnsupported("bar", "dropLines")).toBe(true);
  });
});
