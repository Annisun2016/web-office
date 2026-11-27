import { describe, expect, it } from "vitest";
import { EtCanvasEngineBridge } from "../EtCanvasEngineBridge";
import { EtPivotCache } from "../EtPivotCache";
import { EtPivotTableEngine } from "../EtPivotTableEngine";
import {
  buildConditionalFormattingXmlBlocks,
  parseStandardValidationsAndCfIntoSheet,
  type IEtExtendedConditionalRule
} from "../EtXlsxValidationAndCfCodec";
import type { EtWorksheetData } from "../EtSpreadsheetCanvas";

describe("E-04 桌面办公xlsxrw@0x262551 条件格式 stopIfTrue 与多段 sqref 锚点平移核对", () => {
  it("stopIfTrue=1 的高优先级规则命中后应阻断后续低优先级条件格式规则覆盖", () => {
    const sheetXml =
      '<worksheet><conditionalFormatting sqref="A1:A3">' +
      '<cfRule type="cellIs" operator="greaterThan" dxfId="0" priority="1" stopIfTrue="1"><formula>50</formula></cfRule>' +
      '<cfRule type="cellIs" operator="greaterThan" dxfId="1" priority="2"><formula>10</formula></cfRule>' +
      "</conditionalFormatting></worksheet>";
    const sheet: EtWorksheetData = {
      sheetName: "Sheet1",
      cells: { A1: "80", A2: "30", A3: "5" },
      styles: {}
    };
    parseStandardValidationsAndCfIntoSheet(sheetXml, ["#ef4444", "#22c55e"], sheet);
    const rules = sheet.runtimeObjects?.conditionalRules as IEtExtendedConditionalRule[];
    expect(rules[0]?.stopIfTrue).toBe(true);
    const bridge = new EtCanvasEngineBridge();
    expect(bridge.evaluateCellVisualOverlay("A1", sheet, "80").highlightBg).toBe("#ef4444");
    expect(bridge.evaluateCellVisualOverlay("A2", sheet, "30").highlightBg).toBe("#22c55e");
    const exportedXml = buildConditionalFormattingXmlBlocks(sheet, () => 0);
    expect(exportedXml).toContain('stopIfTrue="1"');
  });

  it("多段 sqref 公式条件格式应以整块首段左上格作为相对偏移基准锚点", () => {
    const sheetXml =
      '<worksheet><conditionalFormatting sqref="A2:A3 C2:C3">' +
      '<cfRule type="expression" dxfId="0" priority="1"><formula>A2&gt;10</formula></cfRule>' +
      "</conditionalFormatting></worksheet>";
    const sheet: EtWorksheetData = {
      sheetName: "Sheet1",
      cells: { A2: "5", A3: "20", C2: "15", C3: "3" },
      styles: {}
    };
    parseStandardValidationsAndCfIntoSheet(sheetXml, ["#f59e0b"], sheet);
    const bridge = new EtCanvasEngineBridge();
    expect(bridge.evaluateCellVisualOverlay("C2", sheet, "15").highlightBg).toBe("#f59e0b");
    expect(bridge.evaluateCellVisualOverlay("C3", sheet, "3").highlightBg).toBeUndefined();
  });
});

describe("E-05 桌面办公xlsxrw@0x263305 透视表 showDataAs 值显示百分比核对", () => {
  it("应支持 percentOfTotal / percentOfRow / percentOfCol 三种百分比汇总显示", () => {
    const cache = new EtPivotCache([
      { 区域: "华东", 季度: "Q1", 销售额: 60 },
      { 区域: "华东", 季度: "Q2", 销售额: 40 },
      { 区域: "华南", 季度: "Q1", 销售额: 100 }
    ]);
    const engine = new EtPivotTableEngine(cache);
    const totalPct = engine.computePivot({
      rowField: "区域",
      colField: "季度",
      valueField: "销售额",
      summaryType: "SUM",
      valueFields: [{ field: "销售额", summaryType: "SUM", showDataAs: "percentOfTotal" }]
    });
    expect(totalPct.matrix[0]?.[0]).toBe(30);
    expect(totalPct.matrix[0]?.[1]).toBe(20);
    expect(totalPct.matrix[1]?.[0]).toBe(50);

    const rowPct = engine.computePivot({
      rowField: "区域",
      colField: "季度",
      valueField: "销售额",
      summaryType: "SUM",
      valueFields: [{ field: "销售额", summaryType: "SUM", showDataAs: "percentOfRow" }]
    });
    expect(rowPct.matrix[0]?.[0]).toBe(60);
    expect(rowPct.matrix[0]?.[1]).toBe(40);
  });
});
