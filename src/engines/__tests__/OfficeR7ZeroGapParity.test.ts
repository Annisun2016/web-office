import { describe, expect, it } from "vitest";
import { isMoreColorItemId, isSnapColorItemId } from "../../components/ColorDialog";
import { matchesEtCustomFilterRule } from "../EtCombineFormulaAndFilter";
import { ensureWorksheetRuntimeObjects, lookupWorksheetValidationRule } from "../EtContextualTabActivator";
import {
  computeDynamicSpillProjectionMap,
  evaluateFormulaCellWithAst
} from "../EtFormulaEvaluator";
import { EtFormulaRpnCompiler } from "../EtFormulaRpnCompiler";
import { dispatchThroughEtUnifiedBus } from "../EtRuntimeCommandBus";
import { applyCommandToEtSpreadsheet, createInitialEtState, type EtWorksheetData } from "../EtSpreadsheetCanvas";
import { sortWorksheetRowsByMultiKeys } from "../EtMergeAndFillExtras";
import {
  applyCommandToPdfZoom,
  capturePdfTabSnapshot,
  collectPdfFindMatches,
  getPdfBookmarksSnapshot,
  restorePdfTabSnapshot
} from "../PdfReaderCanvas";
import { exportWppSlidesToPptxBytes, importPptxBytesToWppSlides } from "../PptxCodec";
import { upsertImportedDocxCustomStyle } from "../StyleRegistry";
import { exportEtSheetsToXlsxBytes, importXlsxBytesToEtSheets, importXlsxDefinedNamesFromBytes } from "../XlsxCodec";
import { exportWriterDocToDocxBytes } from "../docx/DocxBlockExporter";
import { importDocxBytesToWriterDoc } from "../docx/DocxBlockImporter";

function verifyR7FormulaCriteriaAndDynamicRefs(): void {
  const cells: Record<string, string> = {
    A1: "apple", A2: "cherry", A3: "'20", A4: "15", A5: "8",
    B1: "10", B2: "20", B3: "30", B4: "40", B5: "50",
    C1: '=COUNTIF(A1:A2, ">banana")',
    C2: '=COUNTIF(A3:A5, ">10")',
    C3: '=SUM(INDIRECT("B1:B5"))',
    C4: '=INDIRECT("BAD_REF")',
    C5: "=SUM(OFFSET(A1:A5, 0, 1))",
    C6: "=OFFSET(A1, 0, 0, 0, 1)",
    C7: '=ISNUMBER(A3)&"|"&ISTEXT(A3)&"|"&LEN(A3)&"|"&(A3="20")',
    C8: '="A""B"'
  };
  expect(evaluateFormulaCellWithAst("C1", cells)).toBe("1");
  expect(evaluateFormulaCellWithAst("C2", cells)).toBe("1");
  expect(evaluateFormulaCellWithAst("C3", cells)).toBe("150");
  expect(evaluateFormulaCellWithAst("C4", cells)).toBe("#REF!");
  expect(evaluateFormulaCellWithAst("C5", cells)).toBe("150");
  expect(evaluateFormulaCellWithAst("C6", cells)).toBe("#REF!");
  expect(evaluateFormulaCellWithAst("C7", cells)).toBe("FALSE|TRUE|2|TRUE");
  expect(evaluateFormulaCellWithAst("C8", cells)).toBe('A"B');
}

function verifyR7LookupErrorsAnd2dBroadcast(): void {
  const cells: Record<string, string> = {
    A1: "10", A2: "20", A3: "30",
    B1: "甲", B2: "乙", B3: "丙",
    D1: "=1/0",
    E1: "=VLOOKUP(D1, A1:B3, 2, 0)",
    E2: '=XLOOKUP(D1, A1:A3, B1:B3, "兜底")',
    E3: "=XLOOKUP(10, A1:A2, B1:B3)",
    E4: "=MATCH(D1, A1:A3, 0)",
    E5: "=SUM(A1:A3, D1)",
    E6: "=COUNT(A1:A3, D1)",
    F1: "=A1:A3*2"
  };
  expect(evaluateFormulaCellWithAst("E1", cells)).toBe("#DIV/0!");
  expect(evaluateFormulaCellWithAst("E2", cells)).toBe("#DIV/0!");
  expect(evaluateFormulaCellWithAst("E3", cells)).toBe("#VALUE!");
  expect(evaluateFormulaCellWithAst("E4", cells)).toBe("#DIV/0!");
  expect(evaluateFormulaCellWithAst("E5", cells)).toBe("#DIV/0!");
  expect(evaluateFormulaCellWithAst("E6", cells)).toBe("3");
  const spill = computeDynamicSpillProjectionMap(cells);
  expect(spill.F1).toBe("20");
  expect(spill.F2).toBe("40");
  expect(spill.F3).toBe("60");
  expect(spill.G1).toBeUndefined();
}

function verifyR7RpnSortFilterAndFreezeBus(): void {
  const compiler = new EtFormulaRpnCompiler();
  const rpnZero = compiler.compileToRpn("=PI()");
  expect(rpnZero[0]).toEqual({ type: "FUNCTION", value: "PI", argCount: 0 });
  const rpnDot = compiler.compileToRpn("=RANK.EQ(10, A1:A5)");
  expect(rpnDot[rpnDot.length - 1]).toEqual({ type: "FUNCTION", value: "RANK.EQ", argCount: 2 });

  const sheet: EtWorksheetData = {
    sheetName: "Sheet1",
    cells: { A1: "部门", B1: "业绩", A2: "研发", B2: "80", A3: "销售", B3: "90", A4: "研发", B4: "120" },
    styles: {}
  };
  const ok = sortWorksheetRowsByMultiKeys(
    sheet,
    { minRow: 2, maxRow: 4, minCol: 0, maxCol: 1 },
    [{ colIndex: 0, order: "asc" }, { colIndex: 1, order: "desc" }],
    (coord) => sheet.cells[coord] ?? ""
  );
  expect(ok).toBe(true);
  expect([sheet.cells.B2, sheet.cells.B3, sheet.cells.B4]).toEqual(["90", "120", "80"]);
  expect(matchesEtCustomFilterRule("125", { op1: "gt", val1: "100", join: "and", op2: "lte", val2: "150" })).toBe(true);
  expect(matchesEtCustomFilterRule("apple", { op1: "gt", val1: "10" })).toBe(false);

  const etState = createInitialEtState();
  etState.selectedCoord = "C4";
  dispatchThroughEtUnifiedBus(etState, etState.sheets[0], ["C4"], "FreezeOptions", undefined, "CT_View");
  expect(etState.sheets[0].frozenRows).toBe(3);
  expect(etState.sheets[0].frozenCols).toBe(2);
  applyCommandToEtSpreadsheet(etState, "FreezeOptions", "firstCol");
  expect(etState.sheets[0].freezeMode).toBe("firstCol");
  expect(etState.sheets[0].frozenCols).toBe(1);
}

async function verifyR7XlsxScopedNamesAndLargeDv(): Promise<void> {
  const s1: EtWorksheetData = { sheetName: "Sheet1", cells: { A1: "10", B1: "=Rate*2" }, styles: {} };
  const s2: EtWorksheetData = { sheetName: "Sheet2", cells: { A1: "50", B1: "=Rate*2" }, styles: {} };
  const rt = ensureWorksheetRuntimeObjects(s1);
  rt.validationRanges = [{ sqref: "B2:B1048576", rule: { type: "LIST", formula1: "是,否", allowBlank: true } }];
  for (let r = 2; r <= 600; r += 1) {
    rt.validationRules[`C${r}`] = { type: "WHOLE_NUMBER", operator: "GREATER_THAN", formula1: "0" };
  }
  const defined = { Rate: "=Sheet1!$A$1", "Sheet2!Rate": "=Sheet2!$A$1" };
  const bytes = exportEtSheetsToXlsxBytes([s1, s2], defined);
  const reNames = await importXlsxDefinedNamesFromBytes(bytes);
  const reSheets = await importXlsxBytesToEtSheets(bytes);
  expect(reNames.Rate).toBe("=Sheet1!$A$1");
  expect(reNames["Sheet2!Rate"]).toBe("=Sheet2!$A$1");
  const allMap = { Sheet1: reSheets[0].cells, Sheet2: reSheets[1].cells };
  expect(evaluateFormulaCellWithAst("B1", reSheets[0].cells, false, 0, allMap, reNames)).toBe("20");
  expect(evaluateFormulaCellWithAst("B1", reSheets[1].cells, false, 0, allMap, reNames)).toBe("100");
  expect(reSheets[0].runtimeObjects?.validationRules.C600?.type).toBe("WHOLE_NUMBER");
  expect(lookupWorksheetValidationRule(reSheets[0], "B999999")?.formula1).toBe("是,否");
}

async function verifyR7PptxAndPdfParity(): Promise<void> {
  const tinyPng = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  const pptBytes = exportWppSlidesToPptxBytes([{
    slideId: "s1",
    headline: "标题",
    subtitle: "副标",
    bullets: ["要点"],
    speakerNotes: "",
    stageLayers: [
      { layerId: "p1", layerKind: "picture", leftPx: 80, topPx: 90, widthPx: 200, heightPx: 120, imageUrl: tinyPng, rotationDeg: 45, borderHex: "#ef4444", shapePreset: "roundRect", animationType: "zoomIn", animationDurationSec: 0.8 },
      { layerId: "t1", layerKind: "table", leftPx: 80, topPx: 240, widthPx: 300, heightPx: 90, tableMatrix: [["项", "值"], ["A", "1"]], fontSizePt: 14, isBold: true, textColor: "#1d4ed8", fillHex: "#fef3c7", borderHex: "#2563eb", animationType: "fadeIn" }
    ]
  }]);
  const impSlides = await importPptxBytesToWppSlides(pptBytes);
  const impPic = impSlides[0].stageLayers?.find((l) => l.layerKind === "picture");
  const impTbl = impSlides[0].stageLayers?.find((l) => l.layerKind === "table");
  expect(impPic?.rotationDeg).toBe(45);
  expect(impPic?.borderHex).toBe("#ef4444");
  expect(impPic?.shapePreset).toBe("roundRect");
  expect(impPic?.animationType).toBe("zoomIn");
  expect(impTbl?.fontSizePt).toBe(14);
  expect(impTbl?.isBold).toBe(true);
  expect(impTbl?.borderHex).toBe("#2563eb");
  expect(impTbl?.animationType).toBe("fadeIn");

  restorePdfTabSnapshot(undefined);
  applyCommandToPdfZoom(100, "CounterClockwise");
  applyCommandToPdfZoom(100, "AddBookMark_Edit");
  const pdfSnap = capturePdfTabSnapshot();
  expect(pdfSnap.rotationDeg).toBe(270);
  expect(getPdfBookmarksSnapshot().length).toBe(1);
  expect(collectPdfFindMatches("PDF").length).toBeGreaterThan(0);
}

async function verifyR7DocxAndColorDialogParity(): Promise<void> {
  upsertImportedDocxCustomStyle({
    id: "MyR7Style", key: "MyR7Style", name: "R7自定义", canonicalName: "R7自定义", tag: "p", kind: "paragraph",
    basedOn: "normal", nextStyle: "normal", fontFamily: "黑体", fontSizePt: 14, color: "#dc2626", isBold: true, isItalic: false,
    isUnderline: false, textAlign: "center", lineHeightRatio: 1.5, spaceBeforePt: 12, spaceAfterPt: 6, indentLeftCh: 0, outlineLevel: 2, isCustom: true, isQuickStyle: true
  });
  const docxHtml = `<ol start="5"><li>第五项</li></ol><p>第一节正文</p><div data-wo-section-break="nextPage" data-wo-cols="2" data-wo-col-sep="1"></div><p>第二节正文</p>`;
  const docxBytes = exportWriterDocToDocxBytes(docxHtml, {
    headerFooter: {
      headerText: "首节页眉",
      footerTemplate: "首节页脚",
      sectionHeaderByIdx: { 0: "首节页眉", 1: "第二节专属页眉", "1:first": "第二节首页眉" },
      sectionFooterByIdx: { 0: "首节页脚", 1: "第二节专属页脚" }
    }
  });
  const impDoc = await importDocxBytesToWriterDoc(docxBytes);
  expect(impDoc.html).toContain('<ol start="5">');
  expect(impDoc.html).toContain('data-wo-col-sep="1"');
  expect(impDoc.headerFooter.sectionHeaderByIdx?.[0]).toBe("首节页眉");
  expect(impDoc.headerFooter.sectionHeaderByIdx?.[1]).toBe("第二节专属页眉");
  expect(impDoc.headerFooter.sectionHeaderByIdx?.["1:first"]).toBe("第二节首页眉");
  expect(impDoc.headerFooter.sectionFooterByIdx?.[1]).toBe("第二节专属页脚");

  expect(isMoreColorItemId("MoreFillColors", "CellFillColorInHomeTab")).toBe(true);
  expect(isMoreColorItemId("TextBoxBkMoreColors", "TextBoxBkColorSetting")).toBe(true);
  expect(isSnapColorItemId("ShapeFillSnapFontColors", "ShapeFillColorSetting")).toBe(true);
}

describe("Phase R7 全栈零死角与桌面办公终极对齐回归测试", () => {
  it("R7-1: 条件函数防穿透、INDIRECT/OFFSET 区域展开、单引号数字与双引号转义", () => {
    verifyR7FormulaCriteriaAndDynamicRefs();
  });

  it("R7-1b: VLOOKUP/XLOOKUP/MATCH/SUM 全链路错误传播与 2D 纵向溢出广播", () => {
    verifyR7LookupErrorsAnd2dBroadcast();
  });

  it("R7-2: RPN 无参/点号函数、多列排序、条件筛选与 FreezeOptions 总线同步", () => {
    verifyR7RpnSortFilterAndFreezeBus();
  });

  it("R7-2b: XLSX 局部工作表名称 localSheetId 与超长范围数据验证无损往返", async () => {
    await verifyR7XlsxScopedNamesAndLargeDv();
  });

  it("R7-3: PPTX 图片表格属性往返与 PDF 书签/查找/逆时针旋转", async () => {
    await verifyR7PptxAndPdfParity();
  });

  it("R7-4/6: DOCX 跨节页眉页脚、<ol start>、自定义样式与多组件 ColorDialog 覆盖", async () => {
    await verifyR7DocxAndColorDialogParity();
  });
});
