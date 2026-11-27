import { afterEach, describe, expect, it } from "vitest";
import { setLocale } from "../../i18n";
import { ensureWorksheetRuntimeObjects } from "../EtContextualTabActivator";
import { EtDataValidationEngine } from "../EtDataValidationEngine";
import { evaluateFormulaCellWithAst } from "../EtFormulaEvaluator";
import {
  executeFillDownOnSelection,
  executeFillRightOnSelection
} from "../EtShortcutsEngine";
import {
  createInitialEtState,
  evaluateCellDisplayValue,
  type EtSpreadsheetState,
  type EtWorksheetData
} from "../EtSpreadsheetCanvas";
import { EtViewTabCommandDispatcher, type IEtSheetViewContext } from "../EtViewTabCommandDispatcher";
import { exportEtSheetsToXlsxBytes, importXlsxBytesToEtSheets } from "../XlsxCodec";
import { decodeZipArchive, encodeZipStoreArchive } from "../ZipArchiveCodec";

function verifyShortcutsFillWithAnchorCoord(): void {
  const downSheet: EtWorksheetData = {
    sheetName: "FillDownSheet",
    cells: { A1: "=B1*2", B1: "10", B2: "20", B3: "30" },
    styles: { A1: { isBold: true } }
  };
  const downState: EtSpreadsheetState = {
    selectedCoord: "A2",
    selectionAnchorCoord: "A1",
    selectionEndCoord: "A3",
    activeSheetIndex: 0,
    sheets: [downSheet]
  };
  expect(executeFillDownOnSelection(downSheet, downState)).toBe(true);
  expect([downSheet.cells.A2, downSheet.cells.A3]).toEqual(["=B2*2", "=B3*2"]);
  expect(downSheet.styles.A3?.isBold).toBe(true);

  const rightSheet: EtWorksheetData = {
    sheetName: "FillRightSheet",
    cells: { A1: "=A2+5", A2: "1", B2: "2", C2: "3", A4: "above" },
    styles: { A1: { isItalic: true } }
  };
  const rightState: EtSpreadsheetState = {
    selectedCoord: "B1",
    selectionAnchorCoord: "A1",
    selectionEndCoord: "C1",
    activeSheetIndex: 0,
    sheets: [rightSheet]
  };
  expect(executeFillRightOnSelection(rightSheet, rightState)).toBe(true);
  expect([rightSheet.cells.B1, rightSheet.cells.C1]).toEqual(["=B2+5", "=C2+5"]);
  expect(rightSheet.styles.C1?.isItalic).toBe(true);

  const singleRowState: EtSpreadsheetState = {
    selectedCoord: "B5",
    selectionAnchorCoord: "A5",
    selectionEndCoord: "B5",
    activeSheetIndex: 0,
    sheets: [rightSheet]
  };
  expect(executeFillDownOnSelection(rightSheet, singleRowState)).toBe(true);
  expect(rightSheet.cells.A5).toBe("above");
}

function verifyTextLengthOperatorsAndBilingualValidation(): void {
  const engine = new EtDataValidationEngine();
  engine.setRule("A1", { type: "TEXT_LENGTH", operator: "NOT_BETWEEN", formula1: "3", formula2: "5" });
  engine.setRule("A2", { type: "TEXT_LENGTH", operator: "NOT_EQUAL", formula1: "4" });
  engine.setRule("A3", { type: "TEXT_LENGTH", operator: "GREATER_EQUAL", formula1: "4" });
  engine.setRule("A4", { type: "TEXT_LENGTH", operator: "LESS_EQUAL", formula1: "3" });
  expect([engine.validateCell("A1", "ab").isValid, engine.validateCell("A1", "abcd").isValid, engine.validateCell("A1", "abcdef").isValid]).toEqual([true, false, true]);
  expect([engine.validateCell("A2", "abc").isValid, engine.validateCell("A2", "abcd").isValid]).toEqual([true, false]);
  expect([engine.validateCell("A3", "abcd").isValid, engine.validateCell("A3", "abc").isValid]).toEqual([true, false]);
  expect([engine.validateCell("A4", "abc").isValid, engine.validateCell("A4", "abcd").isValid]).toEqual([true, false]);

  engine.setRule("B1", { type: "WHOLE_NUMBER", operator: "BETWEEN", formula1: "1", formula2: "10" });
  engine.setRule("B2", { type: "DECIMAL", operator: "GREATER_THAN", formula1: "0" });
  engine.setRule("B3", { type: "LIST", formula1: "East,South" });
  engine.setRule("B4", { type: "DATE", operator: "GREATER_EQUAL", formula1: "2026-01-01" });

  setLocale("zh-CN");
  expect(engine.validateCell("B1", "1.5").errorTitle).toBe("数据输入错误");
  expect(engine.validateCell("B1", "1.5").errorMessage).toBe("输入的值必须是整数");
  expect(engine.validateCell("A1", "abcd").errorMessage).toBe("文本长度不符合规范");

  setLocale("en-US");
  const enFailures = [
    engine.validateCell("B1", "1.5"),
    engine.validateCell("B1", "99"),
    engine.validateCell("B2", "abc"),
    engine.validateCell("B3", "West"),
    engine.validateCell("B4", "not-date"),
    engine.validateCell("B4", "2025-01-01"),
    engine.validateCell("A1", "abcd")
  ];
  for (const res of enFailures) {
    expect(res.isValid).toBe(false);
    expect(res.errorTitle).toBe("Data Validation Error");
    expect(/[\u4e00-\u9fa5]/.test(res.errorMessage ?? "")).toBe(false);
  }
}

function verifyViewFreezeDispatcherVariants(): void {
  const ctx: IEtSheetViewContext = {
    viewMode: "normal",
    isEyeProtectionMode: false,
    isReadingHighlight: false,
    isFullScreen: false,
    showFormulaBar: true,
    showGridlines: true,
    showHeadings: true,
    showTaskPane: false,
    zoomPercent: 100,
    freezeState: { frozenRow: 0, frozenCol: 0, splitPanes: false },
    windowArrangement: "tiled",
    syncScroll: false,
    windowCount: 1,
    selectedCoord: "D5",
    selectionCoords: ["D5"],
    activeSheetName: "Sheet1"
  };

  EtViewTabCommandDispatcher.dispatch(ctx, "rFreezeHead");
  expect(ctx.freezeState).toEqual({ frozenRow: 1, frozenCol: 0, splitPanes: false });
  EtViewTabCommandDispatcher.dispatch(ctx, "FreezePanes", "rFreezeFirstColumn");
  expect(ctx.freezeState).toEqual({ frozenRow: 0, frozenCol: 1, splitPanes: false });
  EtViewTabCommandDispatcher.dispatch(ctx, "rFreezeRow");
  expect(ctx.freezeState).toEqual({ frozenRow: 5, frozenCol: 0, splitPanes: false });
  EtViewTabCommandDispatcher.dispatch(ctx, "FreezePanes", "rFreezeColumn|extra");
  expect(ctx.freezeState).toEqual({ frozenRow: 0, frozenCol: 3, splitPanes: false });
  EtViewTabCommandDispatcher.dispatch(ctx, "rFreezePanes");
  expect(ctx.freezeState).toEqual({ frozenRow: 5, frozenCol: 3, splitPanes: false });
  EtViewTabCommandDispatcher.dispatch(ctx, "rUnfreezePanes");
  expect(ctx.freezeState).toEqual({ frozenRow: 0, frozenCol: 0, splitPanes: false });
}

function verifyMaxIfsAndMinIfsParity(): void {
  const cells: Record<string, string> = {
    A1: "10", A2: "", A3: "'5", A4: "TRUE", A5: "25", A6: "=1/0",
    B1: "Y", B2: "Y", B3: "Y", B4: "Y", B5: "Y", B6: "N",
    C1: "-20", C2: "", C3: "'-1", C4: "FALSE", C5: "-8", C6: "N",
    D1: '=MINIFS(A1:A6, B1:B6, "Y")',
    D2: '=MAXIFS(C1:C5, B1:B5, "Y")',
    D3: '=MAXIFS(A1:A6, B1:B6, "N")',
    D4: '=MINIFS(A1:A5, B1:B6, "Y")',
    D5: '=MAXIFS(A1:A5, B1:B5)',
    D6: '=MINIFS(#REF!, B1:B5, "Y")',
    D7: '=MAXIFS(A1:A5, #NAME?, "Y")',
    D8: '=MINIFS(A1:A5, B1:B5, "Z")'
  };
  expect(evaluateFormulaCellWithAst("D1", cells)).toBe("10");
  expect(evaluateFormulaCellWithAst("D2", cells)).toBe("-8");
  expect(evaluateFormulaCellWithAst("D3", cells)).toBe("#DIV/0!");
  expect(evaluateFormulaCellWithAst("D4", cells)).toBe("#VALUE!");
  expect(evaluateFormulaCellWithAst("D5", cells)).toBe("#VALUE!");
  expect(evaluateFormulaCellWithAst("D6", cells)).toBe("#REF!");
  expect(evaluateFormulaCellWithAst("D7", cells)).toBe("#NAME?");
  expect(evaluateFormulaCellWithAst("D8", cells)).toBe("0");
}

function verifySumIfsAndAverageIfsErrorAndStrictNumeric(): void {
  const cells: Record<string, string> = {
    A1: "Y", A2: "Y", A3: "Y", A4: "N", A5: "Y",
    B1: "10", B2: "'100", B3: "TRUE", B4: "=1/0", B5: "30",
    C1: '=SUMIF(A1:A5, "Y", B1:B5)',
    C2: '=AVERAGEIF(A1:A5, "Y", B1:B5)',
    C3: '=SUMIF(A1:A5, "N", B1:B5)',
    C4: '=AVERAGEIF(A1:A5, "N", B1:B5)',
    C5: '=SUMIFS(B1:B5, A1:A5, "Y")',
    C6: '=AVERAGEIFS(B1:B5, A1:A5, "Y")',
    C7: '=SUMIFS(B1:B5, A1:A5, "N")',
    C8: '=AVERAGEIFS(B1:B5, A1:A5, "N")'
  };
  expect(evaluateFormulaCellWithAst("C1", cells)).toBe("40");
  expect(evaluateFormulaCellWithAst("C2", cells)).toBe("20");
  expect(evaluateFormulaCellWithAst("C3", cells)).toBe("#DIV/0!");
  expect(evaluateFormulaCellWithAst("C4", cells)).toBe("#DIV/0!");
  expect(evaluateFormulaCellWithAst("C5", cells)).toBe("40");
  expect(evaluateFormulaCellWithAst("C6", cells)).toBe("20");
  expect(evaluateFormulaCellWithAst("C7", cells)).toBe("#DIV/0!");
  expect(evaluateFormulaCellWithAst("C8", cells)).toBe("#DIV/0!");
}

function verifySubtotalUnionErrorsAndStrictCounts(): void {
  const cells: Record<string, string> = {
    A1: "10", A2: "20", A3: "'50", A4: "TRUE", A5: "",
    C1: "30", C2: "40", C3: "=1/0",
    D1: "=SUBTOTAL(9, (A1:A5, C1:C2))",
    D2: "=SUBTOTAL(109, (A1:A5, C1:C2))",
    D3: "=SUBTOTAL(2, (A1:A5, C1:C2))",
    D4: "=SUBTOTAL(3, (A1:A5, C1:C2))",
    D5: "=SUBTOTAL(9, (A1:A2, C1:C3))",
    D6: "=SUBTOTAL(109, C1:C3)"
  };
  const filterHidden = new Set<number>([2]);
  const manualHidden = new Set<number>([1, 3]);
  expect(evaluateFormulaCellWithAst("D1", cells)).toBe("100");
  expect(evaluateFormulaCellWithAst("D1", cells, false, 0, undefined, undefined, { filterHiddenRows: filterHidden })).toBe("40");
  expect(evaluateFormulaCellWithAst("D2", cells, false, 0, undefined, undefined, { manualHiddenRows: manualHidden })).toBe("60");
  expect(evaluateFormulaCellWithAst("D3", cells)).toBe("4");
  expect(evaluateFormulaCellWithAst("D4", cells)).toBe("6");
  expect(evaluateFormulaCellWithAst("D5", cells)).toBe("#DIV/0!");
  expect(evaluateFormulaCellWithAst("D6", cells, false, 0, undefined, undefined, { manualHiddenRows: new Set([3]) })).toBe("70");
}

function createFormulaFilterFixtureSheets(): [EtWorksheetData, EtWorksheetData] {
  const sheet1: EtWorksheetData = {
    sheetName: "Main",
    cells: {
      A1: "Base", B1: "Tier", C1: "Scaled",
      A2: "150", B2: '=IF(A2* Boost >200,"VIP","Normal")', C2: "=Sheet2!A2*2",
      A3: "50", B3: '=IF(A3* Boost >200,"VIP","Normal")', C3: "=Sheet2!A3*2",
      A4: "180", B4: '=IF(A4* Boost >200,"VIP","Normal")', C4: "=Sheet2!A4*2"
    },
    styles: {},
    isAutoFilterEnabled: true,
    autoFilterHiddenByCol: { 1: ["Normal"] },
    autoFilterCustomByCol: { 2: { op1: "gt", val1: "100" } },
    hiddenRows: { 4: true },
    filterHiddenRows: { 3: true }
  };
  const rt = ensureWorksheetRuntimeObjects(sheet1);
  rt.validationRules = { A2: { type: "WHOLE_NUMBER", operator: "GREATER_THAN", formula1: "0" } };
  rt.validationRanges = [{ sqref: "A2:A10", rule: { type: "WHOLE_NUMBER", operator: "GREATER_THAN", formula1: "0" } }];
  const sheet2: EtWorksheetData = { sheetName: "Sheet2", cells: { A2: "80", A3: "20", A4: "90" }, styles: {} };
  return [sheet1, sheet2];
}

async function verifyXlsxFormulaAutoFilterAndValidationRanges(): Promise<void> {
  const [sheet1, sheet2] = createFormulaFilterFixtureSheets();
  const bytes = exportEtSheetsToXlsxBytes([sheet1, sheet2], { Boost: "=2" });
  const zipMap = await decodeZipArchive(bytes);
  const wsXml = new TextDecoder("utf-8").decode(zipMap.get("xl/worksheets/sheet1.xml")!);
  expect(wsXml).toContain('<filter val="VIP"/>');
  expect(wsXml).not.toContain('val="=IF');

  const reimported = (await importXlsxBytesToEtSheets(bytes))[0];
  expect(reimported.runtimeObjects?.validationRanges).toEqual([
    { sqref: "A2:A10", rule: { type: "WHOLE_NUMBER", operator: "GREATER_THAN", formula1: "0" } }
  ]);

  const largeDvXml = wsXml.replace('sqref="A2:A10"', 'sqref="D2:D50000"');
  zipMap.set("xl/worksheets/sheet1.xml", new TextEncoder().encode(largeDvXml));
  const largeDvBytes = encodeZipStoreArchive(Array.from(zipMap.entries()).map(([fileName, content]) => ({ fileName, content })));
  const largeReimported = (await importXlsxBytesToEtSheets(largeDvBytes))[0];
  expect(largeReimported.runtimeObjects?.validationRanges?.[0]?.sqref).toBe("D2:D50000");

  const cleanXml = wsXml.replace(/<extLst>[\s\S]*?<\/extLst>/i, "").replace(/\setHidden="[^"]*"/g, "");
  zipMap.set("xl/worksheets/sheet1.xml", new TextEncoder().encode(cleanXml));
  const cleanBytes = encodeZipStoreArchive(Array.from(zipMap.entries()).map(([fileName, content]) => ({ fileName, content })));
  const extReimported = (await importXlsxBytesToEtSheets(cleanBytes))[0];
  expect(extReimported.autoFilterHiddenByCol).toEqual({ 1: ["Normal"] });
  expect(extReimported.filterHiddenRows).toEqual({ 3: true });
  expect(extReimported.hiddenRows).toEqual({ 4: true });
}

function verifyInitialEtStateBilingualIsomorphism(): void {
  setLocale("zh-CN");
  const zhState = createInitialEtState();
  expect(zhState.sheets[0].cells.A1).toBe("区域");
  expect(zhState.sheets[0].cells.A2).toBe("华东");
  expect(zhState.sheets[0].cells.E2).toBe('=IF(B2>13500,"重点区域","标准区域")');
  expect(zhState.sheets[1].cells.D6).toContain('"男","女"');

  setLocale("en-US");
  const enState = createInitialEtState();
  expect(Object.keys(enState.sheets[0].cells)).toEqual(Object.keys(zhState.sheets[0].cells));
  expect(Object.keys(enState.sheets[1].cells)).toEqual(Object.keys(zhState.sheets[1].cells));
  expect([enState.sheets[0].cells.A1, enState.sheets[0].cells.A2, enState.sheets[0].cells.A3]).toEqual(["Region", "East", "South"]);
  expect(enState.sheets[0].cells.E2).toBe('=IF(B2>13500,"Key Region","Standard")');
  expect(evaluateCellDisplayValue("E2", enState.sheets[0].cells, enState)).toBe("Key Region");
  expect(evaluateCellDisplayValue("E6", enState.sheets[0].cells, enState)).toBe("16268");
  expect(evaluateCellDisplayValue("D6", enState.sheets[1].cells, enState)).toBe("Male");
  for (const sh of enState.sheets) {
    for (const val of Object.values(sh.cells)) {
      expect(/[\u4e00-\u9fa5]/.test(val)).toBe(false);
    }
  }
}

describe("Phase R9-S1 ET 选区锚点填充、数据验证双语、公式错误透传/联合引用与 XLSX 公式筛选闭环", () => {
  afterEach(() => setLocale("zh-CN"));

  it("R9-S1-1: Ctrl+D/Ctrl+R 完整识别 selectionAnchorCoord 归一化选区", verifyShortcutsFillWithAnchorCoord);
  it("R9-S1-2: TEXT_LENGTH 补齐全部 8 种比较算子与 en-US 双语默认提示", verifyTextLengthOperatorsAndBilingualValidation);
  it("R9-S1-3: EtViewTabCommandDispatcher 精准区分首行/首列/第N行/第N列/双轴冻结", verifyViewFreezeDispatcherVariants);
  it("R9-S1-4: MAXIFS/MINIFS 参数维度校验、错误透传与空串/文本数字严格隔离", verifyMaxIfsAndMinIfsParity);
  it("R9-S1-5: SUMIF/AVERAGEIF/SUMIFS/AVERAGEIFS 匹配行错误透传与严格数值过滤", verifySumIfsAndAverageIfsErrorAndStrictNumeric);
  it("R9-S1-6: SUBTOTAL 支持括号联合引用 meta.areas、可见格错误透传与严格数值统计", verifySubtotalUnionErrorsAndStrictCounts);
  it("R9-S1-7: XLSX <autoFilter> 跨表/名称公式列求值与 validationRanges 合并保留", verifyXlsxFormulaAutoFilterAndValidationRanges);
  it("R9-S1-8: createInitialEtState 在 en-US 下提供零中文同构示例数据且不破坏 zh-CN", verifyInitialEtStateBilingualIsomorphism);
});
