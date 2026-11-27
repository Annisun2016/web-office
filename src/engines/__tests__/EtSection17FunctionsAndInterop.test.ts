import { describe, expect, it } from "vitest";
import {
  applyInterchangeGridToSheet,
  buildRichClipboardPayloadFromRange,
  buildSmartAutoSumFormula,
  collectWorkbookNavigationItems,
  computeSelectionAggregateMetrics,
  cycleFormulaReferenceLock,
  executeFillDownOnSelection,
  executeFillRightOnSelection,
  evaluateFormulaCellWithAst,
  formatAggregateBadgesText,
  listSupportedEtFunctionNames,
  parseHtmlClipboardToGrid,
  parseRfc4180DelimitedGrid,
  resolveEtQuickAccessToolbarItems,
  serializeGridToDelimitedText,
  toggleEtStatusMetricVisibility
} from "../../modules/spreadsheet";
import { ymdToExcelSerial1900 } from "../EtCellInputAndDateSystem";
import {
  createInitialEtState,
  getActiveWorksheet
} from "../EtSpreadsheetCanvas";

describe("ET Section 17: QAT/导航、快捷键矩阵、状态栏实时聚合、400+ 函数库与剪贴板互操作", () => {
  it("17.1 QAT 工具栏对齐与工作簿多维导航节点采集", () => {
    const qat = resolveEtQuickAccessToolbarItems();
    expect(qat.map((item) => item.id)).toEqual([
      "SaveFile", "PrintToPDF", "Print2022Dialog", "Print", "Undo", "Redo"
    ]);

    const state = createInitialEtState();
    state.definedNames = { Q1_TARGET: "B2:B5" };
    getActiveWorksheet(state).comments = { B2: "重点核验数据" };
    const navNodes = collectWorkbookNavigationItems(state, state.definedNames);
    expect(navNodes.some((node) => node.category === "sheet")).toBe(true);
    expect(navNodes.some((node) => node.category === "comment")).toBe(true);
    expect(navNodes.some((node) => node.category === "namedRange")).toBe(true);
  });

  it("17.2 原生快捷键矩阵：F4 引用锁定四态循环、Ctrl+D/R 公式移位填充与 Alt+= 智能求和", () => {
    const step1 = cycleFormulaReferenceLock("=A1+B2", 1);
    expect(step1).toBe("=$A$1+B2");
    const step2 = cycleFormulaReferenceLock(step1, 1);
    expect(step2).toBe("=A$1+B2");
    const step3 = cycleFormulaReferenceLock(step2, 1);
    expect(step3).toBe("=$A1+B2");
    const step4 = cycleFormulaReferenceLock(step3, 1);
    expect(step4).toBe("=A1+B2");

    const state = createInitialEtState();
    const sheet = getActiveWorksheet(state);
    sheet.cells.F2 = "=B2*2";
    state.selectedCoord = "F2";
    state.selectionEndCoord = "F4";
    expect(executeFillDownOnSelection(sheet, state)).toBe(true);
    expect(sheet.cells.F3).toBe("=B3*2");
    expect(sheet.cells.F4).toBe("=B4*2");

    sheet.cells.B8 = "";
    expect(buildSmartAutoSumFormula(sheet, "B8")).toBe("=SUM(B2:B7)");

    sheet.cells.G2 = "=B2+10";
    state.selectedCoord = "G2";
    state.selectionEndCoord = "H2";
    expect(executeFillRightOnSelection(sheet, state)).toBe(true);
    expect(sheet.cells.H2).toBe("=C2+10");
  });

  it("17.3 状态栏多选区实时聚合汇总：精确计算均值、计数、数值计数、最小、最大、求和与显隐控制", () => {
    const metrics = computeSelectionAggregateMetrics(["区域", "100", "200", "300", "", "#DIV/0!"]);
    expect(metrics.nonEmptyCount).toBe(5);
    expect(metrics.numericalCount).toBe(3);
    expect(metrics.sum).toBe(600);
    expect(metrics.average).toBe(200);
    expect(metrics.min).toBe(100);
    expect(metrics.max).toBe(300);

    const fullText = formatAggregateBadgesText(metrics);
    expect(fullText).toContain("200");
    expect(fullText).toContain("600");

    toggleEtStatusMetricVisibility("average");
    const hiddenAvgText = formatAggregateBadgesText(metrics);
    expect(hiddenAvgText.includes("平均值")).toBe(false);
    toggleEtStatusMetricVisibility("average");
  });

  it("17.4 完整函数库覆盖超过 420 个 Excel / 电子表格 标准函数并准确求值", () => {
    const allFnNames = listSupportedEtFunctionNames();
    expect(allFnNames.length).toBeGreaterThanOrEqual(420);

    const cells: Record<string, string> = {
      A1: "10", A2: "20", A3: "30", A4: "40",
      B1: "100", B2: "200", B3: "300", B4: "400",
      C1: "=-1000", C2: "400", C3: "400", C4: "400",
      F1: "=IRR(C1:C4)",
      F2: "=SLN(10000,1000,9)",
      F3: "=CORREL(A1:A4,B1:B4)",
      F4: "=PERCENTILE(A1:A4,0.5)",
      F5: '=WORKDAY("2026-11-20",3)',
      F6: '=NETWORKDAYS("2026-11-16","2026-11-20")',
      F7: '=TEXTBEFORE("Office-ET-2026","-")',
      F8: '=REGEXTEST("Order-9527","\\d{4}")',
      F9: '=DEC2HEX(255,4)',
      F10: '=IMSUM("3+4i","1-2i")',
      F11: '=CONVERT(1,"km","m")',
      F12: "=OFFSET(A1,2,1)",
      F13: "=ISFORMULA(F1)",
      F14: "=ROMAN(2026)",
      F15: "=RMBCAPITAL(1234.56)",
      F16: '=IDCARDGENDER("110105199508162312")'
    };

    expect(Number.parseFloat(evaluateFormulaCellWithAst("F1", cells))).toBeCloseTo(0.09701, 3);
    expect(evaluateFormulaCellWithAst("F2", cells)).toBe("1000");
    expect(evaluateFormulaCellWithAst("F3", cells)).toBe("1");
    expect(evaluateFormulaCellWithAst("F4", cells)).toBe("25");
    expect(evaluateFormulaCellWithAst("F5", cells)).toBe(String(ymdToExcelSerial1900(2026, 11, 25)));
    expect(evaluateFormulaCellWithAst("F6", cells)).toBe("5");
    expect(evaluateFormulaCellWithAst("F7", cells)).toBe("Office");
    expect(evaluateFormulaCellWithAst("F8", cells)).toBe("TRUE");
    expect(evaluateFormulaCellWithAst("F9", cells)).toBe("00FF");
    expect(evaluateFormulaCellWithAst("F10", cells)).toBe("4+2i");
    expect(evaluateFormulaCellWithAst("F11", cells)).toBe("1000");
    expect(evaluateFormulaCellWithAst("F12", cells)).toBe("300");
    expect(evaluateFormulaCellWithAst("F13", cells)).toBe("TRUE");
    expect(evaluateFormulaCellWithAst("F14", cells)).toBe("MMXXVI");
    expect(evaluateFormulaCellWithAst("F15", cells)).toContain("壹仟贰佰叁拾肆");
    expect(evaluateFormulaCellWithAst("F16", cells)).toBe("男");
  });

  it("17.5 CSV/TSV RFC 4180 编解码与跨应用富文本 HTML Table 粘贴（含公式偏移与选择性粘贴运算）", () => {
    const csvRaw = `"部门,名称","备注\n说明",金额\n"研发""一组",正常,1250`;
    const gridRows = parseRfc4180DelimitedGrid(csvRaw, ",");
    expect(gridRows.length).toBe(2);
    expect(gridRows[0][0]).toBe("部门,名称");
    expect(gridRows[0][1]).toBe("备注\n说明");
    expect(gridRows[1][0]).toBe('研发"一组');
    const roundtripCsv = serializeGridToDelimitedText(gridRows, ",");
    expect(parseRfc4180DelimitedGrid(roundtripCsv, ",")).toEqual(gridRows);

    const state = createInitialEtState();
    const sheet = getActiveWorksheet(state);
    const richClip = buildRichClipboardPayloadFromRange(sheet, 1, 3, 0, 2);
    expect(richClip.htmlTable).toContain("<table");

    const externalHtml = `<table data-et-clipboard="1"><tr><td colspan="2" style="font-weight:bold;background-color:#fef3c7;">汇总表头</td></tr><tr><td>100</td><td data-formula="=A2*2">200</td></tr></table>`;
    const parsedGrid = parseHtmlClipboardToGrid(externalHtml);
    expect(parsedGrid).not.toBeNull();
    applyInterchangeGridToSheet(sheet, "G5", parsedGrid!, "all", false);
    expect(sheet.cells.G5).toBe("汇总表头");
    expect(sheet.merges?.G5).toEqual({ rowSpan: 1, colSpan: 2 });
    expect(sheet.cells.H6).toBe("=G6*2");

    sheet.cells.G6 = "50";
    applyInterchangeGridToSheet(
      sheet,
      "G6",
      { rowCount: 1, colCount: 1, cells: [{ rowOffset: 0, colOffset: 0, rawTextOrFormula: "25", evaluatedText: "25" }] },
      "add",
      false
    );
    expect(sheet.cells.G6).toBe("75");
  });
});
