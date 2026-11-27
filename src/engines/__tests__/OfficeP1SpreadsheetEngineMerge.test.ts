import { describe, expect, it } from "vitest";
import {
  normalizeEtCellInputCommit,
  parseStringToExcelSerial1900,
  ymdToExcelSerial1900
} from "../EtCellInputAndDateSystem";
import { evaluateFormulaCellWithAst } from "../EtFormulaEvaluator";
import {
  applyBatchCommitOrSingleCellInput,
  computeDynamicSheetGridBounds,
  executeManualRowColHideCommand,
  jumpToDataEdgeAlongAxis,
  moveActiveCellWithinOrOutsideSelection
} from "../EtSelectionAndKeyNavEngine";
import {
  createInitialEtState,
  getActiveWorksheet,
  getNormalizedSelectionRect,
  importCsvIntoWorksheet
} from "../EtSpreadsheetCanvas";
import { exportEtSheetsToXlsxBytes, importXlsxBytesToEtSheets } from "../XlsxCodec";

describe("P1 阶段电子表格输入解析、选区导航快捷键、动态网格与 XLSX 样式元数据无损往返验证", () => {
  it("P1-1: 单元格输入解析管道（单引号文本、前导零归一、百分比格式绑定、日期与 1900 闰年序列号）", () => {
    expect(ymdToExcelSerial1900(1900, 1, 1)).toBe(1);
    expect(ymdToExcelSerial1900(1900, 2, 28)).toBe(59);
    expect(ymdToExcelSerial1900(1900, 2, 29)).toBe(60);
    expect(ymdToExcelSerial1900(1900, 3, 1)).toBe(61);
    expect(parseStringToExcelSerial1900("1900-02-29")).toBe(60);

    const quoted = normalizeEtCellInputCommit("'00123");
    expect(quoted.storedValue).toBe("'00123");
    const leadingZero = normalizeEtCellInputCommit("00123");
    expect(leadingZero.storedValue).toBe("123");
    const longIdCard = normalizeEtCellInputCommit("010105199508162312");
    expect(longIdCard.storedValue).toBe("'010105199508162312");

    const pct = normalizeEtCellInputCommit("12.5%");
    expect(pct.storedValue).toBe("0.125");
    expect(pct.stylePatch?.numFmt).toBe("percent");
    expect(pct.stylePatch?.decimalPlaces).toBe(1);

    const slashDate = normalizeEtCellInputCommit("2026/1/2");
    expect(slashDate.storedValue).toBe(String(ymdToExcelSerial1900(2026, 1, 2)));
    expect(slashDate.stylePatch?.numFmt).toBe("date");

    // 单引号文本在单元格显示剥离 '，SUM 忽略文本数字，算术 +1 弱转数值
    const cells: Record<string, string> = {
      A1: "'00123",
      A2: "100",
      A3: "=SUM(A1:A2)",
      A4: "=A1+1",
      A5: '=DATEVALUE("1900-02-29")',
      A6: '=DATE(2026,1,1)+7'
    };
    expect(evaluateFormulaCellWithAst("A1", cells)).toBe("00123");
    expect(evaluateFormulaCellWithAst("A3", cells)).toBe("100");
    expect(evaluateFormulaCellWithAst("A4", cells)).toBe("124");
    expect(evaluateFormulaCellWithAst("A5", cells)).toBe("60");
    expect(evaluateFormulaCellWithAst("A6", cells)).toBe(String((ymdToExcelSerial1900(2026, 1, 1) ?? 0) + 7));
  });

  it("P1-2: Ctrl+Arrow 连续数据边缘跳转、多格选区内 Enter/Shift+Tab 循环游走与 Ctrl+Enter 批量填充", () => {
    const state = createInitialEtState();
    const sheet = getActiveWorksheet(state);
    // B1..B7 非空，从 B1 按 Ctrl+Down 跳到 B7
    expect(jumpToDataEdgeAlongAxis(sheet, 1, 1, 1, 0)).toEqual({ row: 7, col: 1 });

    // 多格选区 B2:C3 内按 Enter 循环移动活动格，保持选区不取消
    state.selectedCoord = "B2";
    state.selectionAnchorCoord = "B2";
    state.selectionEndCoord = "C3";
    const rect = getNormalizedSelectionRect(state);
    const bounds = computeDynamicSheetGridBounds(sheet);
    moveActiveCellWithinOrOutsideSelection(state, rect, "down", bounds);
    expect(state.selectedCoord).toBe("B3");
    moveActiveCellWithinOrOutsideSelection(state, rect, "down", bounds);
    expect(state.selectedCoord).toBe("C2");
    expect(getNormalizedSelectionRect(state)).toEqual(rect);

    // Ctrl+Enter 批量填充公式并自动按偏移移位
    state.selectedCoord = "G2";
    state.selectionAnchorCoord = "G2";
    state.selectionEndCoord = "H3";
    applyBatchCommitOrSingleCellInput(sheet, state, getNormalizedSelectionRect(state), "G2", "=A2", "fillSelection");
    expect(sheet.cells.G2).toBe("=A2");
    expect(sheet.cells.G3).toBe("=A3");
    expect(sheet.cells.H3).toBe("=B3");
  });

  it("P1-3: 解除 CSV 导入 40 行硬截断并支持行列手工隐藏与取消隐藏", () => {
    const state = createInitialEtState();
    const rows60 = Array.from({ length: 60 }, (_u, idx) => `Row${idx + 1},${(idx + 1) * 10}`).join("\n");
    importCsvIntoWorksheet(state, rows60, "large.csv");
    const imported = getActiveWorksheet(state);
    expect(imported.cells.A60).toBe("Row60");
    expect(imported.cells.B60).toBe("600");
    expect(computeDynamicSheetGridBounds(imported).rowCount).toBeGreaterThanOrEqual(60);

    executeManualRowColHideCommand(imported, { minRow: 3, maxRow: 4, minCol: 1, maxCol: 1 }, "hiderow");
    expect(imported.hiddenRows?.[3]).toBe(true);
    executeManualRowColHideCommand(imported, { minRow: 2, maxRow: 5, minCol: 1, maxCol: 1 }, "unhiderow");
    expect(imported.hiddenRows?.[3]).toBeUndefined();
  });

  it("P1-4: XLSX 高保真样式池、行高列宽、冻结窗格、批注、超链接、标签颜色与公式无损往返", async () => {
    const state = createInitialEtState();
    const sheet = getActiveWorksheet(state);
    sheet.styles.A2 = {
      isBold: true,
      isItalic: true,
      fontSizePt: 14,
      fontFamily: "SimHei",
      color: "#dc2626",
      bgColor: "#fef08a",
      borderBottom: "3px double #1f2329",
      align: "center",
      vAlign: "top",
      isWrapText: true,
      numFmt: "currency",
      decimalPlaces: 2
    };
    sheet.rowHeights = { 2: 36 };
    sheet.colWidths = { 0: 160, 1: 128 };
    sheet.hiddenRows = { 4: true };
    sheet.freezeMode = "both";
    sheet.tabColor = "#2563eb";
    sheet.comments = { B2: "年度重点审计项" };
    sheet.hyperlinks = { A2: "https://example.com" };
    sheet.merges = { F1: { rowSpan: 2, colSpan: 2 } };
    sheet.cells.F1 = "合并区标题";
    state.sheets[1].isHidden = true;

    const bytes = exportEtSheetsToXlsxBytes(state.sheets);
    const restoredSheets = await importXlsxBytesToEtSheets(bytes);

    expect(restoredSheets.length).toBe(2);
    expect(restoredSheets[1].isHidden).toBe(true);
    const r0 = restoredSheets[0];
    expect(r0.styles.A2?.isBold).toBe(true);
    expect(r0.styles.A2?.isItalic).toBe(true);
    expect(r0.styles.A2?.fontSizePt).toBe(14);
    expect(r0.styles.A2?.color).toBe("#dc2626");
    expect(r0.styles.A2?.bgColor).toBe("#fef08a");
    expect(r0.styles.A2?.borderBottom).toBe("3px double #1f2329");
    expect(r0.styles.A2?.align).toBe("center");
    expect(r0.styles.A2?.vAlign).toBe("top");
    expect(r0.styles.A2?.isWrapText).toBe(true);
    expect(r0.styles.A2?.numFmt).toBe("currency");
    expect(r0.rowHeights?.[2]).toBe(36);
    expect(r0.colWidths?.[0]).toBe(160);
    expect(r0.hiddenRows?.[4]).toBe(true);
    expect(r0.freezeMode).toBe("both");
    expect(r0.tabColor).toBe("#2563eb");
    expect(r0.comments?.B2).toBe("年度重点审计项");
    expect(r0.hyperlinks?.A2).toBe("https://example.com");
    expect(r0.merges?.F1).toEqual({ rowSpan: 2, colSpan: 2 });
    expect(r0.cells.B6).toBe("=SUM(B2:B5)");
  });
});
