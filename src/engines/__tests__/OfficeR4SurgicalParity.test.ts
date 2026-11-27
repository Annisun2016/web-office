import { describe, expect, it } from "vitest";
import { buildEqualColumns } from "../ColumnSettings";
import { exportWriterDocToDocxBytes, importDocxBytesToWriterDoc } from "../DocxCodec";
import {
  applyInterchangeGridToSheet,
  buildRichClipboardPayloadFromRange,
  parseHtmlClipboardToGrid
} from "../EtClipboardRichInterop";
import { checkCellDataValidationBeforeCommit } from "../EtCoreDialogsAndTaskPanes";
import { evaluateFormulaCellWithAst } from "../EtFormulaEvaluator";
import {
  applyFillSeriesToSheet,
  executeFillAcrossWorksheets,
  executeFlashFillOnColumn,
  findGoToSpecialCoords
} from "../EtGoToAndFlashFillEngine";
import { handleEtNativeShortcut } from "../EtShortcutsEngine";
import {
  applyCommandToEtSpreadsheet,
  createInitialEtState,
  getActiveWorksheet,
  type EtWorksheetData
} from "../EtSpreadsheetCanvas";
import { copyOrCutSelectionToBuffer, pasteClipboardIntoSheet } from "../EtWorksheetActions";
import {
  captureWriterUiExtraState,
  resetWriterTabSetupToDefault,
  restoreWriterUiExtraState
} from "../WoWriterCanvas";
import {
  applyCommandToWppSlides,
  createInitialWppSlides,
  getWppViewMode,
  getWppZoomPercent,
  restoreWppTabUiState,
  setWppViewMode,
  setWppZoomPercent
} from "../WppPresentationCanvas";
import {
  getHeaderFooterSnapshot,
  setHeaderFooterText,
  toggleSectionLinkToPrevious
} from "../WriterPaginationAndRuler";
import {
  exportEtSheetsToXlsxBytes,
  importXlsxBytesToEtSheets,
  importXlsxDefinedNamesFromBytes
} from "../XlsxCodec";
import { decodeZipArchive } from "../ZipArchiveCodec";
import { DEFAULT_KINSOKU } from "../typo/TypoKinsokuTables";
import { NORMAL_DOTM_SECTION, NORMAL_DOTM_SETTINGS } from "../typo/TypoNormalDotmBaseline";
import { paginateTypoFlow } from "../typo/TypoPaginator";
import type { TypoFlowBlock } from "../typo/TypoModel";
import type { TypoLayoutEnvironment } from "../typo/TypoParagraphLayouter";

function verifyTabIsolationAndPreMutateOrder(): void {
  resetWriterTabSetupToDefault();
  toggleSectionLinkToPrevious("header", 2);
  setHeaderFooterText("header", "第二节专属页眉", "default", 2);
  const captured = captureWriterUiExtraState();
  expect(captured.sectionHeadersJson).toContain("第二节专属页眉");

  resetWriterTabSetupToDefault();
  expect(getHeaderFooterSnapshot().sectionHeaderByIdx[2]).toBeUndefined();
  restoreWriterUiExtraState(captured);
  expect(getHeaderFooterSnapshot().sectionHeaderByIdx[2]).toBe("第二节专属页眉");

  setWppViewMode("sorter");
  setWppZoomPercent(160);
  restoreWppTabUiState("normal", 115);
  expect(getWppViewMode()).toBe("normal");
  expect(getWppZoomPercent()).toBe(115);

  const etState = createInitialEtState();
  const sheet = getActiveWorksheet(etState);
  etState.selectedCoord = "B6";
  let snapshotBeforeMutate = "";
  const fakeKeyEv = {
    key: "F4", code: "F4", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false,
    preventDefault: () => {}
  } as unknown as KeyboardEvent;
  handleEtNativeShortcut(fakeKeyEv, etState, sheet, {
    onBeforeMutate: () => { snapshotBeforeMutate = sheet.cells.B6 ?? ""; },
    onTriggerCommand: () => {},
    onRefreshCanvas: () => {}
  });
  expect(snapshotBeforeMutate).toBe("=SUM(B2:B5)");
  expect(sheet.cells.B6).toBe("=SUM($B$2:$B$5)");
}

function verifyFillSubmenusAndGoToSpecial(): void {
  const state = createInitialEtState();
  const sheet = getActiveWorksheet(state);
  state.selectedCoord = "B2";
  state.selectionAnchorCoord = "B2";
  state.selectionEndCoord = "B4";
  sheet.cells.B2 = "100";
  applyCommandToEtSpreadsheet(state, "FillDown", "FillDown|向下填充", "向下填充");
  expect(sheet.styles.B2?.bgColor).toBeUndefined();
  expect(sheet.cells.B3).toBe("100");
  expect(sheet.cells.B4).toBe("100");

  const ffSheet: EtWorksheetData = {
    sheetName: "智能填充",
    cells: { A1: "员工", B1: "部门", A2: "张三-研发部", B2: "研发部", A3: "李四-市场部", A4: "王五-财务部" },
    styles: {}
  };
  expect(executeFlashFillOnColumn(ffSheet, { minRow: 2, maxRow: 4, minCol: 1, maxCol: 1 })).toBe(2);
  expect(ffSheet.cells.B3).toBe("市场部");
  expect(ffSheet.cells.B4).toBe("财务部");

  const seriesSheet: EtWorksheetData = { sheetName: "序列", cells: { A1: "2026-05-01" }, styles: {} };
  applyFillSeriesToSheet(seriesSheet, { minRow: 1, maxRow: 3, minCol: 0, maxCol: 0 }, {
    direction: "columns", seriesType: "date", dateUnit: "weekday", stepValue: 1
  });
  expect(seriesSheet.cells.A2).toBe("2026-05-04");
  expect(seriesSheet.cells.A3).toBe("2026-05-05");

  expect(executeFillAcrossWorksheets(state, { minRow: 2, maxRow: 3, minCol: 1, maxCol: 1 })).toBeGreaterThanOrEqual(1);
  expect(state.sheets[1].cells.B2).toBe("100");

  sheet.cells.F2 = "=1/0";
  expect(findGoToSpecialCoords(sheet, "errors", { minRow: 1, maxRow: 7, minCol: 0, maxCol: 5 })).toContain("F2");
}

function verifyClipboardShiftAndLookups(): void {
  const sheet: EtWorksheetData = {
    sheetName: "Sheet1",
    cells: { A2: "10", B2: "=A2*2", A3: "25" },
    styles: {}
  };
  const rich = buildRichClipboardPayloadFromRange(sheet, 2, 2, 1, 1);
  const parsedGrid = parseHtmlClipboardToGrid(rich.htmlTable)!;
  expect(parsedGrid.sourceStartRow).toBe(2);
  expect(parsedGrid.sourceStartCol).toBe(1);
  applyInterchangeGridToSheet(sheet, "B3", parsedGrid, "all", false);
  expect(sheet.cells.B3).toBe("=A3*2");

  copyOrCutSelectionToBuffer(sheet, 2, 2, 1, 1, false, {});
  pasteClipboardIntoSheet(sheet, "C2", "formulas", false);
  expect(sheet.cells.C2).toBe("=B2*2");

  const vCells: Record<string, string> = {
    A1: "10", B1: "低档", A2: "50", B2: "中档", A3: "90", B3: "高档", A4: "", B4: "空白干扰",
    C1: "华东大区", D1: "888", E1: "=VLOOKUP(65, A1:B4, 2, TRUE)", E2: "=VLOOKUP(65, A1:B4, 3, FALSE)",
    E3: '=VLOOKUP("华东*", C1:D1, 2, FALSE)', F1: "Q1", G1: "Q2", F2: "120", G2: "260",
    E4: '=HLOOKUP("Q*", F1:G2, 2, FALSE)', E5: '=HLOOKUP("Q1", F1:G2, 5, FALSE)'
  };
  expect(evaluateFormulaCellWithAst("E1", vCells)).toBe("中档");
  expect(evaluateFormulaCellWithAst("E2", vCells)).toBe("#REF!");
  expect(evaluateFormulaCellWithAst("E3", vCells)).toBe("888");
  expect(evaluateFormulaCellWithAst("E4", vCells)).toBe("120");
  expect(evaluateFormulaCellWithAst("E5", vCells)).toBe("#REF!");
}

function verifyValidationProtectionAndBridge(): void {
  const dvSheet: EtWorksheetData = {
    sheetName: "校验表",
    cells: { A2: "研发", A3: "销售" },
    styles: {},
    runtimeObjects: {
      tables: [], pivotTables: [], slicers: [], sparklines: {}, floatingObjects: [], conditionalRules: [],
      validationRules: {
        B2: { type: "LIST", formula1: "=A2:A3", errorStyle: "STOP" },
        B3: { type: "DATE", operator: "BETWEEN", formula1: "2026-01-01", formula2: "2026-12-31", errorStyle: "WARNING", errorMessage: "超限" }
      }
    }
  };
  expect(checkCellDataValidationBeforeCommit(dvSheet, "B2", "研发").allowed).toBe(true);
  expect(checkCellDataValidationBeforeCommit(dvSheet, "B2", "行政").allowed).toBe(false);
  const warnRes = checkCellDataValidationBeforeCommit(dvSheet, "B3", "2028-05-01");
  expect(warnRes.allowed).toBe(true);
  expect(warnRes.isWarning).toBe(true);

  const protState = createInitialEtState();
  const protSheet = getActiveWorksheet(protState);
  protSheet.isProtected = true;
  const beforeA2 = protSheet.cells.A2;
  applyCommandToEtSpreadsheet(protState, "SortDesc");
  expect(protSheet.cells.A2).toBe(beforeA2);
  protSheet.isProtected = false;

  protState.selectedCoord = "E2";
  applyCommandToEtSpreadsheet(protState, "rShowPrecedents");
  expect(protSheet.runtimeObjects?.traceArrows?.length).toBeGreaterThan(0);
  applyCommandToEtSpreadsheet(protState, "PageBreakPreview");
  expect(protSheet.runtimeObjects?.pageBreakPreview).toBe(true);
  applyCommandToEtSpreadsheet(protState, "Normal");
  expect(protSheet.runtimeObjects?.pageBreakPreview).toBe(false);
  applyCommandToEtSpreadsheet(protState, "SparkColumn");
  expect(protSheet.runtimeObjects?.sparklines.E2?.kind).toBe("column");
  applyCommandToEtSpreadsheet(protState, "ClearSelectedSparkline");
  expect(protSheet.runtimeObjects?.sparklines.E2).toBeUndefined();
  expect(protSheet.cells.E2).toContain("=IF");
}

function verifyWriterColumnsAndSectionPages(): void {
  const cols = buildEqualColumns(2, 720, 8300, true);
  expect(cols.widthsTw.length).toBe(2);
  expect(cols.widthsTw[0]).toBe(3790);
  expect(cols.hasLineBetween).toBe(true);

  const env: TypoLayoutEnvironment = {
    section: NORMAL_DOTM_SECTION,
    settings: NORMAL_DOTM_SETTINGS,
    kinsokuRules: DEFAULT_KINSOKU,
    columnWidthTw: 8300,
    measurer: {
      measureAdvanceTw: (txt: string, _face, fontSizeTw: number) => txt.length * fontSizeTw,
      measureExtentsTw: (_face, fontSizeTw: number) => ({ ascentTw: Math.round(fontSizeTw * 0.8), descentTw: Math.round(fontSizeTw * 0.2) }),
      measureLayoutExtentsTw: (_face, fontSizeTw: number) => ({ ascentTw: Math.round(fontSizeTw * 0.8), descentTw: Math.round(fontSizeTw * 0.2), isCjkFont: true })
    }
  };
  const blocks: TypoFlowBlock[] = [
    { kind: "opaque", heightTw: 1200, spacingBeforeTw: 0, spacingAfterTw: 0 },
    { kind: "pageBreak", parity: "odd" },
    { kind: "opaque", heightTw: 1200, spacingBeforeTw: 0, spacingAfterTw: 0 }
  ];
  const pages = paginateTypoFlow(blocks, env);
  expect(pages[0].sectionIndex).toBe(0);
  expect(pages[pages.length - 1].sectionIndex).toBe(1);
}

async function verifyOoxmlAndWppDeepParity(): Promise<void> {
  const sheets: EtWorksheetData[] = [{
    sheetName: "Sheet1",
    cells: { A1: "100", A2: '=IF(A1>50,"达标","未达标")', A3: "=A1>50", A4: "=1/0", A5: "'00128" },
    styles: {}
  }];
  const xlsxBytes = exportEtSheetsToXlsxBytes(sheets, { TaxRate: "=Sheet1!$A$1" });
  const zipMap = await decodeZipArchive(xlsxBytes);
  const sheetXml = new TextDecoder("utf-8").decode(zipMap.get("xl/worksheets/sheet1.xml")!);
  const sstXml = new TextDecoder("utf-8").decode(zipMap.get("xl/sharedStrings.xml")!);
  expect(sheetXml).toContain('r="A2" t="str"');
  expect(sheetXml).toContain('r="A3" t="b"');
  expect(sheetXml).toContain('r="A4" t="e"');
  expect(sheetXml).toContain('r="A5" t="s"');
  expect(sstXml).toContain(">00128</t>");
  expect((await importXlsxDefinedNamesFromBytes(xlsxBytes)).TaxRate).toBe("=Sheet1!$A$1");
  expect((await importXlsxBytesToEtSheets(xlsxBytes))[0].cells.A5).toBe("'00128");

  const htmlWithSpan = `<table><tr><td colspan="2" rowspan="2">合并块</td><td>C1</td></tr><tr><td>C2</td></tr></table>`;
  const reimportedDocx = await importDocxBytesToWriterDoc(exportWriterDocToDocxBytes(htmlWithSpan));
  expect(reimportedDocx.html).toContain('colspan="2"');
  expect(reimportedDocx.html).toContain('rowspan="2"');

  const slides = createInitialWppSlides();
  slides[0].stageLayers = [
    { layerId: "ly-1", layerKind: "shape", leftPx: 10, topPx: 10, widthPx: 100, heightPx: 60, shapePreset: "rect" },
    { layerId: "ly-2", layerKind: "shape", leftPx: 40, topPx: 40, widthPx: 100, heightPx: 60, shapePreset: "rect" }
  ];
  applyCommandToWppSlides(slides, 0, "InsertShape");
  const topId = slides[0].stageLayers[slides[0].stageLayers.length - 1].layerId;
  applyCommandToWppSlides(slides, 0, "SendToBack");
  expect(slides[0].stageLayers[0].layerId).toBe(topId);
  applyCommandToWppSlides(slides, 0, "RotateRightPopup");
  expect(slides[0].stageLayers[0].rotationDeg).toBe(90);
  applyCommandToWppSlides(slides, 0, "ChangeShape");
  expect(slides[0].stageLayers[0].shapePreset).toBe("roundRect");
  expect(applyCommandToWppSlides(slides, 0, "CloseSlideMasterTab")).toBe(0);
}

describe("Phase R4: 桌面办公深水区解剖级逻辑对齐回归测试", () => {
  it("R4-1: Writer 多标签扩展状态捕获恢复、WPP 视图隔离与 ET 快捷键修改前快照时序", verifyTabIsolationAndPreMutateOrder);
  it("R4-2A: m_Fill 子菜单载荷绝不污染背景色，且支持 FlashFill、FillSeries、AcrossSheets 与 GoToSpecial", verifyFillSubmenusAndGoToSpecial);
  it("R4-2B: 双通道粘贴公式相对偏移与 VLOOKUP/HLOOKUP 精确及近似边界", verifyClipboardShiftAndLookups);
  it("R4-2C: 数据有效性区域校验、保护拦截与总线孤岛桥接闭环", verifyValidationProtectionAndBridge);
  it("R4-3: buildEqualColumns 参数顺序正确且 TypoPaginator 记录每页真实分节索引", verifyWriterColumnsAndSectionPages);
  it("R4-4: XLSX 名称管理器与公式类型往返、DOCX 跨多列纵向合并往返及 WPP 图层叠放旋转与退出母版", verifyOoxmlAndWppDeepParity);
});
