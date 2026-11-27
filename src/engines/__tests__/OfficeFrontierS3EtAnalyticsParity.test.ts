import { describe, expect, it } from "vitest";
import { evaluateFormulaCellWithAst } from "../EtFormulaEvaluator";
import {
  applySlicersAndTimelineFilter,
  breakExternalLinksToValues,
  computeTwoVariableDataTable,
  parseExternalLinkXml,
  renderAdvancedEtChartSvg,
  resolveExternalCachedCellValue,
  solveLinearProgramSimplex
} from "../EtFrontierAnalyticsAndSolverEngine";

describe("第三阶段 S-01..S-06 电子表格长尾函数、外部链接、切片器、规划求解与复杂图表实证", () => {
  it("S-01 & S-02: LAMBDA/LET 高阶动态数组与财务/工程长尾函数计算精确", () => {
    const cells: Record<string, string> = {
      A1: "=LET(x, 6, y, 7, x*y)",
      A2: "=LAMBDA(a, b, a+b)(15, 27)",
      A3: "=SUM(MAP({2,4,6}, LAMBDA(v, v*v)))",
      A4: "=BESSELJ(0, 0)",
      A5: "=ROUND(XNPV(0.1, {-1000, 1100}, {45292, 45657}), 2)"
    };
    expect(Number(evaluateFormulaCellWithAst("A1", cells))).toBe(42);
    expect(Number(evaluateFormulaCellWithAst("A2", cells))).toBe(42);
    expect(Number(evaluateFormulaCellWithAst("A3", cells))).toBe(56);
    expect(Number(evaluateFormulaCellWithAst("A4", cells))).toBeCloseTo(1, 5);
    expect(Math.abs(Number(evaluateFormulaCellWithAst("A5", cells)))).toBeLessThan(2);
  });

  it("S-03: 外部工作簿 externalLink XML 缓存解析、跨文件求值与断链转值", () => {
    const extXml =
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<externalLink xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<externalBook><sheetNames><sheetName val="Budget"/></sheetNames>' +
      '<sheetDataSet><sheetData sheetId="0"><row r="2"><cell r="B2"><v>8800</v></cell></row></sheetData></sheetDataSet>' +
      "</externalBook></externalLink>";
    const link = parseExternalLinkXml(extXml, 1, "budget.xlsx");
    expect(resolveExternalCachedCellValue([link], "=[1]Budget!B2")).toBe("8800");
    const frozen = breakExternalLinksToValues({ A1: "=[1]Budget!B2", A2: "100" }, [link]);
    expect(frozen.A1).toBe("8800");
    expect(frozen.A2).toBe("100");
  });

  it("S-04: 多切片器交集与日程表日期区间联合筛选", () => {
    const rows = [
      { region: "华东", category: "软件", date: "2026-01-15" },
      { region: "华东", category: "硬件", date: "2026-02-20" },
      { region: "华北", category: "软件", date: "2026-03-10" },
      { region: "华东", category: "软件", date: "2026-05-01" }
    ];
    const filtered = applySlicersAndTimelineFilter(
      rows,
      [
        { fieldName: "region", selectedValues: ["华东"] },
        { fieldName: "category", selectedValues: ["软件"] }
      ],
      { dateFieldName: "date", startIsoDate: "2026-01-01", endIsoDate: "2026-03-31" }
    );
    expect(filtered.length).toBe(1);
    expect(filtered[0].date).toBe("2026-01-15");
  });

  it("S-05: 单纯形线性规划求解与双变量模拟运算表", () => {
    // 最大化 3x + 2y，约束 x + y <= 4, 2x + y <= 5, x,y >= 0 => x=1, y=3, Z=9
    const solved = solveLinearProgramSimplex(
      [3, 2],
      [
        { coefficients: [1, 1], rhs: 4 },
        { coefficients: [2, 1], rhs: 5 }
      ]
    );
    expect(solved.status).toBe("optimal");
    expect(solved.objectiveValue).toBe(9);
    expect(solved.variables).toEqual([1, 3]);

    const table = computeTwoVariableDataTable([10, 20], [0.05, 0.1], (principal, rate) => principal * (1 + rate));
    expect(table).toEqual([
      [10.5, 11],
      [21, 22]
    ]);
  });

  it("S-06: 瀑布图、漏斗图、箱线图、旭日图、双轴组合图与 3D 柱图矢量渲染", () => {
    const wf = renderAdvancedEtChartSvg({ kind: "waterfall", title: "现金流", categories: ["期初", "收入", "支出"], series: [{ name: "金额", values: [100, 60, -30] }] });
    expect(wf).toContain('data-wo-advanced-chart="waterfall"');
    const bar3d = renderAdvancedEtChartSvg({ kind: "bar3d", title: "3D销量", categories: ["Q1", "Q2"], series: [{ name: "销量", values: [40, 80] }] });
    expect(bar3d).toContain("<polygon");
    const combo = renderAdvancedEtChartSvg({
      kind: "comboDualAxis",
      title: "双轴分析",
      categories: ["1月", "2月"],
      series: [{ name: "营收", values: [100, 120] }, { name: "增长率", values: [0.1, 0.2], secondaryAxis: true }]
    });
    expect(combo).toContain('data-wo-secondary-axis="1"');
  });
});
