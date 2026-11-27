import { describe, expect, it, vi } from "vitest";
import dictJson from "../../../public/wo_chinese_dict_and_themes.json";
import { handleFormulaTraceAndEvalCommands } from "../EtCanvasParityRuntimeBridge";
import { normalizeEtCellInputCommit } from "../EtCellInputAndDateSystem";
import { applyInterchangeGridToSheet, parseRfc4180DelimitedGrid } from "../EtClipboardRichInterop";
import { matchesEtCustomFilterRule } from "../EtCombineFormulaAndFilter";
import {
  evaluateFormulaCellWithAst,
  formatEtCellDisplayByNumFmt,
  parseCellCoordString,
  shiftFormulaReferences
} from "../EtFormulaEvaluator";
import { openEtGoToDialog } from "../EtGoToAndFlashFillEngine";
import { formatScalarByOoxmlNumFmtCode } from "../EtOoxmlNumFmtFormatter";
import {
  applyBatchCommitOrSingleCellInput,
  expandRectToMergeClosure,
  handleGridArrowAndSelectionKeys,
  jumpToDataEdgeAlongAxis,
  moveActiveCellWithinOrOutsideSelection
} from "../EtSelectionAndKeyNavEngine";
import {
  buildSmartAutoSumFormula,
  cycleFormulaReferenceLockWithSelection,
  handleEtNativeShortcut
} from "../EtShortcutsEngine";
import {
  applyCommandToEtSpreadsheet,
  decodeCsvBytesToEtSheet,
  encodeEtSheetToCsvBytes,
  evaluateCellDisplayValue,
  formatCellRawForEditorEcho,
  getNormalizedSelectionRect,
  type EtSpreadsheetState,
  type EtWorksheetData
} from "../EtSpreadsheetCanvas";
import {
  applyNonDestructiveNumFmtCommand,
  copyOrCutSelectionToBuffer,
  pasteClipboardIntoSheet,
  renameWorksheetAndFixReferences
} from "../EtWorksheetActions";
import {
  detectAutoFillDoubleClickEndRow,
  executeFourWaySmartAutoFillHandle,
  relocateFormulaForStructuralShift,
  shiftSheetCellsMergesAndFormulas,
  sortWorksheetRowsByMultiKeys
} from "../EtMergeAndFillExtras";
import { evaluateCellIsConditionalRule } from "../EtXlsxValidationAndCfCodec";
import { compareChineseStringsByMode, ensureChineseDictAndThemesLoaded } from "../WoWordToolsAndChineseEngine";
import { exportEtSheetsToXlsxBytes, importXlsxWorkbookFromBytes } from "../XlsxCodec";
import { encodeZipStoreArchive } from "../ZipArchiveCodec";

function buildSampleXlsxParityArchive(): Uint8Array {
  const enc = new TextEncoder();
  const wbXml = `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><workbookPr date1904="0"/><sheets><sheet name="Main" sheetId="1" r:id="rId1"/><sheet name="Secret" sheetId="2" state="veryHidden" r:id="rId2"/></sheets><workbookProtection lockStructure="1"/></workbook>`;
  const wbRels = `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>`;
  const themeXml = `<?xml version="1.0"?><a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:themeElements><a:clrScheme name="Office"><a:dk1><a:srgbClr val="000000"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="1F497D"/></a:dk2><a:lt2><a:srgbClr val="EEECE1"/></a:lt2><a:accent1><a:srgbClr val="4080FF"/></a:accent1></a:clrScheme></a:themeElements></a:theme>`;
  const stylesXml = `<?xml version="1.0"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="166" formatCode="000000"/></numFmts><fonts count="1"><font><sz val="11"/><color theme="4" tint="0.5"/></font></fonts><fills count="1"><fill><patternFill patternType="none"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/></border></borders><cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/><xf numFmtId="14" fontId="0" fillId="0" borderId="0"/><xf numFmtId="21" fontId="0" fillId="0" borderId="0"/><xf numFmtId="166" fontId="0" fillId="0" borderId="0"/></cellXfs></styleSheet>`;
  const sheet1Xml = `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" s="1"><v>46024</v></c><c r="B1" s="2"><v>0.5</v></c><c r="C1" s="3"><v>123</v></c><c r="D1"><f>_xlfn.IFS(A1&gt;40000,HOUR(B1))</f><v>12</v></c><c r="E1"><f>[1]ExtSheet!A1</f><v>888</v></c></row></sheetData></worksheet>`;
  const sheet2Xml = `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData/></worksheet>`;
  return encodeZipStoreArchive([
    { fileName: "xl/workbook.xml", content: enc.encode(wbXml) },
    { fileName: "xl/_rels/workbook.xml.rels", content: enc.encode(wbRels) },
    { fileName: "xl/theme/theme1.xml", content: enc.encode(themeXml) },
    { fileName: "xl/styles.xml", content: enc.encode(stylesXml) },
    { fileName: "xl/worksheets/sheet1.xml", content: enc.encode(sheet1Xml) },
    { fileName: "xl/worksheets/sheet2.xml", content: enc.encode(sheet2Xml) }
  ]);
}

function verifyWholeRefsAndShift(): void {
  expect(relocateFormulaForStructuralShift("=SUM(A3:A5)", 3, -3, "row", "Sheet1")).toBe("=SUM(#REF!)");
  expect(relocateFormulaForStructuralShift("=SUM(A3:A5)", 5, -1, "row", "Sheet1")).toBe("=SUM(A3:A4)");
  expect(relocateFormulaForStructuralShift("=SUM(A:C)", 0, -3, "col", "Sheet1")).toBe("=SUM(#REF!)");
  expect(relocateFormulaForStructuralShift("=SUM(2:5)", 5, -1, "row", "Sheet1")).toBe("=SUM(2:4)");
  expect(shiftFormulaReferences("=SUM(A:B,$C:D,2:4,$5:6)", 2, 1)).toBe("=SUM(B:C,$C:E,4:6,$5:8)");
  const cells: Record<string, string> = {
    A2: "apple", B2: "10", A5: "pear", B5: "25", C3: "7", D3: "8",
    E1: "=SUM(B:B)", E2: '=VLOOKUP("pear",A:B,2,0)', E3: '=MATCH("pear",A:A,0)', E4: "=SUM(3:3)"
  };
  expect(evaluateFormulaCellWithAst("E1", cells)).toBe("35");
  expect(evaluateFormulaCellWithAst("E2", cells)).toBe("25");
  expect(evaluateFormulaCellWithAst("E3", cells)).toBe("5");
  expect(evaluateFormulaCellWithAst("E4", cells)).toBe("20");
}

function verifyPrecisionAndLookupSemantics(): void {
  const cells: Record<string, string> = {
    A1: "0.1", A2: "0.2", B1: "=(A1+A2)=0.3", B2: "=1.33-1.325",
    C1: "110101199001011234", C2: "110101199001011235",
    D1: '=COUNTIF(C1:C2,"110101199001011234")', D2: '=INDEX(A1:A2,MATCH("missing",C1:C2,0))',
    D3: "=Z99", D4: '=Z99&"ok"', D5: "=MATCH(10,A1:C2,0)", D6: "=SUMPRODUCT(A1:A2,C1:D1)"
  };
  expect(evaluateFormulaCellWithAst("B1", cells)).toBe("TRUE");
  expect(evaluateFormulaCellWithAst("B2", cells)).toBe("0.005");
  expect(evaluateFormulaCellWithAst("D1", cells)).toBe("1");
  expect(evaluateFormulaCellWithAst("D2", cells)).toBe("#N/A");
  expect(evaluateFormulaCellWithAst("D3", cells)).toBe("0");
  expect(evaluateFormulaCellWithAst("D4", cells)).toBe("ok");
  expect(evaluateFormulaCellWithAst("D5", cells)).toBe("#N/A");
  expect(evaluateFormulaCellWithAst("D6", cells)).toBe("#VALUE!");
}

async function verifyXlsxRoundtripFidelity(): Promise<void> {
  const wb = await importXlsxWorkbookFromBytes(buildSampleXlsxParityArchive());
  expect(wb.isBookProtected).toBe(true);
  const sh1 = wb.sheets[0]!;
  expect(sh1.cells.A1).toBe("46024");
  expect(formatEtCellDisplayByNumFmt(sh1.cells.B1, sh1.styles.B1?.numFmt).formattedText).toBe("12:00:00");
  expect(formatEtCellDisplayByNumFmt(sh1.cells.C1, sh1.styles.C1?.numFmt, 2, sh1.styles.C1?.rawNumFmtCode).formattedText).toBe("000123");
  expect(sh1.cells.D1).toBe("=IFS(A1>40000,HOUR(B1))");
  expect(evaluateFormulaCellWithAst("D1", sh1.cells)).toBe("12");
  expect(sh1.externalFormulaCache?.E1).toBe("888");
  expect(sh1.styles.A1?.color).toBe("#a0c0ff");
  expect(wb.sheets[1]?.sheetVisibility).toBe("veryHidden");
  const wbRoundtrip = await importXlsxWorkbookFromBytes(exportEtSheetsToXlsxBytes(wb.sheets, wb.definedNames, { isBookProtected: wb.isBookProtected }));
  expect([wbRoundtrip.sheets[0]?.cells.A1, wbRoundtrip.sheets[1]?.sheetVisibility, wbRoundtrip.isBookProtected]).toEqual(["46024", "veryHidden", true]);
}

async function verifyStrokeAndPinyinSort(): Promise<void> {
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, json: async () => dictJson })));
  await ensureChineseDictAndThemesLoaded();
  vi.unstubAllGlobals();
  const names = ["赵", "李", "张", "一", "王", "刘", "三", "二"];
  expect([...names].sort((left, right) => compareChineseStringsByMode(left, right, "stroke", true))).toEqual(["一", "二", "三", "王", "刘", "李", "张", "赵"]);
  const tones = ["妈", "骂", "马", "麻"];
  expect([...tones].sort((left, right) => compareChineseStringsByMode(left, right, "pinyin", true))).toEqual(["妈", "麻", "马", "骂"]);
}

function verifyFilterGuardAndF4Lock(): void {
  const f4Fn = cycleFormulaReferenceLockWithSelection("=LOG10(A1)+Sheet2!B2+\"C3\"", 8, 8);
  expect([f4Fn.text, f4Fn.selectionStart]).toEqual(["=LOG10($A$1)+Sheet2!B2+\"C3\"", 11]);
  expect(normalizeEtCellInputCommit("=1+1", { numFmt: "text" }).storedValue).toBe("'=1+1");
  const sheet: EtWorksheetData = {
    sheetName: "Data",
    cells: {
      A1: "姓名", B1: "分数", C1: "双倍",
      A2: "张三", B2: "90", C2: "=B2*2+Other!B2+SUM(B2:B4)",
      A3: "隐藏行", B3: "999", C3: "=B3*2",
      A4: "李四", B4: "70", C4: "=B4*2+Other!B4+SUM(B2:B4)"
    },
    styles: { C2: { isBold: true } },
    isAutoFilterEnabled: true,
    filterHiddenRows: { 3: true }
  };
  expect(buildSmartAutoSumFormula(sheet, "B5")).toBe("=SUBTOTAL(9,B2:B4)");
  sortWorksheetRowsByMultiKeys(sheet, { minRow: 2, maxRow: 4, minCol: 0, maxCol: 2 }, [{ colIndex: 1, order: "asc", mode: "numeric" }], (coord) => sheet.cells[coord] ?? "");
  expect([sheet.cells.A2, sheet.cells.A3, sheet.cells.A4, sheet.cells.C2]).toEqual(["李四", "隐藏行", "张三", "=B2*2+Other!B4+SUM(B2:B4)"]);
  const gridRows = parseRfc4180DelimitedGrid("甲\n乙");
  applyInterchangeGridToSheet(sheet, "A2", {
    rowCount: 2, colCount: 1,
    cells: gridRows.map((rowArr, idx) => ({ rowOffset: idx, colOffset: 0, rawTextOrFormula: rowArr[0]!, evaluatedText: rowArr[0]! }))
  });
  expect([sheet.cells.A2, sheet.cells.A3, sheet.cells.A4]).toEqual(["甲", "隐藏行", "乙"]);
}

function verifyAutoFillMergeNavAndCsv(): void {
  const fillSheet: EtWorksheetData = {
    sheetName: "Fill",
    cells: { A1: "100", A2: "200", A3: "300", B1: "星期一" },
    styles: { B1: { color: "#ff0000" } },
    merges: { E1: { rowSpan: 2, colSpan: 2 } },
    frozenRows: 2
  };
  expect(detectAutoFillDoubleClickEndRow(fillSheet, { minRow: 1, maxRow: 1, minCol: 1, maxCol: 1 })).toBe(3);
  executeFourWaySmartAutoFillHandle(fillSheet, { minRow: 1, maxRow: 1, minCol: 1, maxCol: 1 }, { minRow: 1, maxRow: 3, minCol: 1, maxCol: 1 });
  expect([fillSheet.cells.B2, fillSheet.cells.B3, fillSheet.styles.B3?.color]).toEqual(["星期二", "星期三", "#ff0000"]);
  expect(expandRectToMergeClosure(fillSheet.merges, { minRow: 1, maxRow: 1, minCol: 4, maxCol: 4 })).toEqual({ minRow: 1, maxRow: 2, minCol: 4, maxCol: 5 });
  const navState: EtSpreadsheetState = { selectedCoord: "E1", selectionEndCoord: "E1", activeSheetIndex: 0, sheets: [fillSheet] };
  const rightKeyEv = { key: "ArrowRight", shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, preventDefault: () => undefined } as unknown as KeyboardEvent;
  handleGridArrowAndSelectionKeys(rightKeyEv, navState, fillSheet, getNormalizedSelectionRect(navState));
  expect(navState.selectedCoord).toBe("G1");
  shiftSheetCellsMergesAndFormulas(fillSheet, 1, 1, "row", navState);
  expect(fillSheet.frozenRows).toBe(3);
  renameWorksheetAndFixReferences(navState, 0, "RenamedFill");
  expect(fillSheet.sheetName).toBe("RenamedFill");
  const csvSheet = decodeCsvBytesToEtSheet(new Uint8Array([0xd5, 0xc5, 0xc8, 0xfd, 0x2c, 0x31, 0x30, 0x30]), "gbk.csv");
  expect(csvSheet.cells.A1).toBe("张三");
  csvSheet.cells.B1 = "'00123";
  csvSheet.cells.C1 = "0.25";
  csvSheet.styles.C1 = { numFmt: "percent", decimalPlaces: 1 };
  expect(new TextDecoder().decode(encodeEtSheetToCsvBytes(csvSheet))).toBe("张三,00123,25.0%");
}

function verifyIdentifierLeftBoundaryAndSheetRefError(): void {
  expect(shiftFormulaReferences("=Sales2024+10", 1, 0)).toBe("=Sales2024+10");
  expect(shiftFormulaReferences("=Price1*2+MY_A1+1+B4*Item4+FOO$A1", 2, 1)).toBe("=Price1*2+MY_A1+1+C6*Item4+FOO$A1");
  expect(relocateFormulaForStructuralShift("=Sales2024+Price1*2+MY_A1+B4*Item4", 1, -1, "row", "Sheet1")).toBe("=Sales2024+Price1*2+MY_A1+B3*Item4");
  expect([parseCellCoordString("ZZZ1"), parseCellCoordString("B0"), parseCellCoordString("A2000000"), parseCellCoordString("XFD1048576")]).toEqual([
    null, null, null, { col: 16383, row: 1048576 }
  ]);
  expect(cycleFormulaReferenceLockWithSelection("=ZZZ1+B0+A2000000+Sales2024+MyVarA1:B2").text).toBe(
    "=ZZZ1+B0+A2000000+Sales2024+MyVarA1:B2"
  );
  const s1: Record<string, string> = { A1: "=COUNTA((Sheet2!#REF!, Sheet2!B1))", A2: "=SUM((Sheet2!#REF!, Sheet2!B1))" };
  const s2: Record<string, string> = { B1: "ValidItem" };
  expect(evaluateFormulaCellWithAst("A1", s1, false, 0, { Sheet1: s1, Sheet2: s2 })).toBe("2");
  expect(evaluateFormulaCellWithAst("A2", s1, false, 0, { Sheet1: s1, Sheet2: s2 })).toBe("#REF!");
}

function verifySparseWholeColsAndLookupEmptySemantics(): void {
  const cells: Record<string, string> = {
    A1: "apple", B1: "pear", A500000: "deepKey", C500000: "42",
    D1: '=MATCH("pear",A:B,0)', D2: '=MATCH("deepKey",A:A,0)', D3: '=XMATCH("deepKey",A:A,0)',
    D4: "=INDEX(E:E,5)", D5: '=XLOOKUP("apple",A:A,E:E)', D6: "=SUMPRODUCT(C:C,E:E)",
    D7: '=ROWS(INDIRECT("2:10"))', D8: '=SUM(INDIRECT("C:C"))', D9: "=ROWS(OFFSET(A1,1,0,6,1))",
    F1: '=""', F2: '=""', D10: '=VLOOKUP("apple",A1:F2,5,0)', D11: '=VLOOKUP("apple",A1:F2,6,0)',
    G1: '=INDIRECT("E9")', G2: '=INDIRECT("F2")', G3: "=OFFSET(A1,0,4)", G4: "=OFFSET(A1,1,5)"
  };
  expect([
    evaluateFormulaCellWithAst("D1", cells),
    evaluateFormulaCellWithAst("D2", cells),
    evaluateFormulaCellWithAst("D3", cells),
    evaluateFormulaCellWithAst("D4", cells),
    evaluateFormulaCellWithAst("D5", cells),
    evaluateFormulaCellWithAst("D6", cells),
    evaluateFormulaCellWithAst("D7", cells),
    evaluateFormulaCellWithAst("D8", cells),
    evaluateFormulaCellWithAst("D9", cells),
    evaluateFormulaCellWithAst("D10", cells),
    evaluateFormulaCellWithAst("D11", cells),
    evaluateFormulaCellWithAst("G1", cells),
    evaluateFormulaCellWithAst("G2", cells),
    evaluateFormulaCellWithAst("G3", cells),
    evaluateFormulaCellWithAst("G4", cells)
  ]).toEqual(["#N/A", "500000", "500000", "0", "0", "0", "9", "42", "6", "0", "", "0", "", "0", ""]);
}

function verifyPrecision15SafeIntIdCardAndCustomNumFmt(): void {
  const cells: Record<string, string> = {
    A1: "=999999999999999-999999999999998",
    B1: "k", B2: "k", C1: "0.1", C2: "0.2",
    D1: '=SUMIF(B1:B2,"k",C1:C2)=0.3', D2: '=AVERAGEIF(B1:B2,"k",C1:C2)=0.15',
    E1: "110101199001011234", E2: "110101199001011235",
    F1: '=COUNTIF(E1:E2,">110101199001011234")',
    G1: "=DATE(99,13,1)"
  };
  expect(evaluateFormulaCellWithAst("A1", cells)).toBe("1");
  expect(evaluateFormulaCellWithAst("D1", cells)).toBe("TRUE");
  expect(evaluateFormulaCellWithAst("D2", cells)).toBe("TRUE");
  expect(evaluateFormulaCellWithAst("F1", cells)).toBe("1");
  expect(evaluateFormulaCellWithAst("G1", cells)).toBe("36526");
  expect(matchesEtCustomFilterRule("110101199001011235", { op1: "gt", val1: "110101199001011234" })).toBe(true);
  expect(matchesEtCustomFilterRule("110101199001011234", { op1: "eq", val1: "110101199001011235" })).toBe(false);
  expect(evaluateCellIsConditionalRule("110101199001011235", "greaterThan", "110101199001011234")).toBe(true);
  expect(evaluateCellIsConditionalRule("110101199001011234", "equal", "110101199001011235")).toBe(false);
  expect(formatScalarByOoxmlNumFmtCode(75, '[>=60]"及格";[<60]"不及格"')).toBe("及格");
  expect(formatScalarByOoxmlNumFmtCode(45, '[>=60]"及格";[<60]"不及格"')).toBe("不及格");
  expect(formatScalarByOoxmlNumFmtCode(1234567, "#,##0,")).toBe("1,235");
  expect(formatScalarByOoxmlNumFmtCode(46024, "mmmm")).toBe("January");
}

async function verifyDate1904TimeExternalCacheAndWbProt(): Promise<void> {
  const enc = new TextEncoder();
  const wbXml = `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><workbookPr date1904="1"/><sheets><sheet name="S1" sheetId="1" r:id="rId1"/></sheets><workbookProtection lockStructure="1" lockWindows="1" workbookAlgorithmName="SHA-512" workbookHashValue="abc==" workbookSpinCount="100000"/></workbook>`;
  const wbRels = `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`;
  const stylesXml = `<?xml version="1.0"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="1"><font><sz val="11"/></font></fonts><fills count="1"><fill><patternFill patternType="none"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/></border></borders><cellXfs count="3"><xf numFmtId="0"/><xf numFmtId="21"/><xf numFmtId="32"/></cellXfs></styleSheet>`;
  const sheetXml = `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" s="1"><v>0.5</v></c><c r="B1" s="2"><v>0.25</v></c><c r="E1"><f>[Book.xlsx]Sheet!A1</f><v>88</v></c><c r="F1" t="b"><f>[1]Ext!B1</f><v>1</v></c><c r="G1"><f>"[1]"&amp;"ok"</f><v>wrongCache</v></c><c r="H1"><f>E1+12</f></c></row></sheetData></worksheet>`;
  const imported = await importXlsxWorkbookFromBytes(encodeZipStoreArchive([
    { fileName: "xl/workbook.xml", content: enc.encode(wbXml) },
    { fileName: "xl/_rels/workbook.xml.rels", content: enc.encode(wbRels) },
    { fileName: "xl/styles.xml", content: enc.encode(stylesXml) },
    { fileName: "xl/worksheets/sheet1.xml", content: enc.encode(sheetXml) }
  ]));
  const sh = imported.sheets[0]!;
  const st: EtSpreadsheetState = { selectedCoord: "H1", selectionEndCoord: "H1", activeSheetIndex: 0, sheets: [sh], isBookProtected: imported.isBookProtected, workbookProtection: imported.workbookProtection };
  expect([sh.cells.A1, sh.cells.B1, sh.externalFormulaCache?.E1, sh.externalFormulaCache?.F1, sh.externalFormulaCache?.G1]).toEqual(["0.5", "0.25", "88", "TRUE", undefined]);
  expect(evaluateCellDisplayValue("H1", sh.cells, st)).toBe("100");
  expect(new TextDecoder().decode(encodeEtSheetToCsvBytes(sh, [sh]))).toContain("88,TRUE,[1]ok,100");
  const roundtrip = await importXlsxWorkbookFromBytes(exportEtSheetsToXlsxBytes([sh], {}, { workbookProtection: imported.workbookProtection }));
  expect(roundtrip.workbookProtection).toMatchObject({ lockStructure: true, lockWindows: true, workbookAlgorithmName: "SHA-512", workbookSpinCount: 100000 });
  shiftSheetCellsMergesAndFormulas(sh, 1, 1, "row", st);
  expect(sh.externalFormulaCache?.E2).toBe("88");
  applyBatchCommitOrSingleCellInput(sh, st, { minRow: 2, maxRow: 2, minCol: 4, maxCol: 4 }, "E2", "50", "none");
  expect(sh.externalFormulaCache?.E2).toBeUndefined();
}

function verifyEchoPasteSortCrossShiftAndShortcuts(): void {
  const s1: EtWorksheetData = {
    sheetName: "Src",
    cells: { A1: "46024.5005208333", A2: "0.12345", B1: "Key", B2: "30", C2: "=SUM(B$2:D2)", B4: "10", C4: "=SUM(B4:D4)", B1005: "5" },
    styles: { A1: { numFmt: "datetime", rawNumFmtCode: 'yyyy"年"m"月"' }, A2: { numFmt: "percent", decimalPlaces: 1, rawNumFmtCode: "0%" }, B3: { isLocked: true } },
    isProtected: false,
    filterHiddenRows: { 3: true }
  };
  expect([formatCellRawForEditorEcho(s1, "A1"), formatCellRawForEditorEcho(s1, "A2")]).toEqual(["2026-01-02 12:00:45", "12.345%"]);
  applyNonDestructiveNumFmtCommand(s1, ["A2"], "numfmt_number");
  expect(s1.styles.A2?.rawNumFmtCode).toBeUndefined();
  sortWorksheetRowsByMultiKeys(s1, { minRow: 2, maxRow: 4, minCol: 1, maxCol: 2 }, [{ colIndex: 1, order: "asc", mode: "numeric" }], (coord) => s1.cells[coord] ?? "");
  expect([s1.cells.C2, s1.cells.C4]).toEqual(["=SUM(B2:D2)", "=SUM(B$2:D2)"]);
  s1.merges = { A4: { rowSpan: 1, colSpan: 2 } };
  Object.assign(s1.styles, { A2: { isLocked: false }, A4: { isLocked: false }, A3: { isLocked: true } });
  s1.isProtected = true;
  copyOrCutSelectionToBuffer({ sheetName: "Clip", cells: { A1: "v1", A2: "v2" }, styles: { A1: { isLocked: false }, A2: { isLocked: false } } }, 1, 2, 0, 0, false, {});
  expect(pasteClipboardIntoSheet(s1, "A2", "values")).toBe(true);
  expect([s1.cells.A2, s1.cells.A4, s1.merges.A4]).toEqual(["v1", "v2", undefined]);
  s1.isProtected = false;
  verifyCrossShiftCsvSpillAndKeyNav(s1);
}

function verifyCrossShiftCsvSpillAndKeyNav(s1: EtWorksheetData): void {
  const s2: EtWorksheetData = { sheetName: "Dash", cells: { A1: "={10;20}" }, styles: {}, chartConfig: { kind: "column", dataRange: "Src!A2:B5" }, hyperlinks: { B1: "#Src!A5" } };
  const state: EtSpreadsheetState = { selectedCoord: "A2", selectionAnchorCoord: "A2", selectionEndCoord: "A4", activeSheetIndex: 0, sheets: [s1, s2] };
  shiftSheetCellsMergesAndFormulas(s1, 2, 2, "row", state);
  expect([s2.chartConfig?.dataRange, s2.hyperlinks?.B1]).toEqual(["Src!A4:B7", "#Src!A7"]);
  expect(new TextDecoder().decode(encodeEtSheetToCsvBytes(s2, [s2]))).toBe("10\r\n20");
  const altSemi = { key: ";", code: "Semicolon", altKey: true, ctrlKey: false, ctrlOrMeta: false, metaKey: false, shiftKey: false, preventDefault: () => undefined } as unknown as KeyboardEvent;
  handleEtNativeShortcut(altSemi, state, s1, { onTriggerCommand: (cmd, payload) => applyCommandToEtSpreadsheet(state, cmd, payload), onRefreshCanvas: () => undefined });
  moveActiveCellWithinOrOutsideSelection(state, { minRow: 2, maxRow: 6, minCol: 0, maxCol: 0 }, "down", { rowCount: 20, colCount: 10 }, s1);
  expect(jumpToDataEdgeAlongAxis({ sheetName: "Nav", cells: { A1: "1", A2: "2", A3: "hid", A4: "4" }, styles: {}, hiddenRows: { 3: true } }, 1, 0, 1, 0)).toEqual({ row: 4, col: 0 });
}

interface MockDomElement {
  id: string;
  className: string;
  innerHTML: string;
  textContent: string;
  dataset: Record<string, string>;
  style: Record<string, string>;
  children: MockDomElement[];
  appendChild: (child: MockDomElement) => MockDomElement;
  append: (...nodes: MockDomElement[]) => void;
  remove: () => void;
  addEventListener: () => void;
  getAttribute: () => string | null;
  querySelector: () => null;
}

function createMockElement(capturedHtml: string[]): MockDomElement {
  let htmlStore = "";
  const el: MockDomElement = {
    id: "",
    className: "",
    get innerHTML() { return htmlStore; },
    set innerHTML(val: string) { htmlStore = val; capturedHtml.push(val); },
    textContent: "",
    dataset: {},
    style: {},
    children: [],
    appendChild(child: MockDomElement) { el.children.push(child); return child; },
    append(...nodes: MockDomElement[]) { el.children.push(...nodes); },
    remove() { return; },
    addEventListener() { return; },
    getAttribute() { return null; },
    querySelector() { return null; }
  };
  return el;
}

function verifyDialogXssHtmlEscaping(): void {
  const capturedHtml: string[] = [];
  const bodyEl = createMockElement(capturedHtml);
  const mockDoc = {
    body: bodyEl,
    getElementById: () => null,
    createElement: () => createMockElement(capturedHtml)
  };
  vi.stubGlobal("document", mockDoc);
  try {
    const payload = `<img src=x onerror="alert(1)">`;
    const sheet: EtWorksheetData = {
      sheetName: "Xss",
      cells: { A1: `="${payload}"` },
      styles: {},
      chartConfig: { kind: "column", dataRange: payload }
    };
    const state: EtSpreadsheetState = {
      selectedCoord: payload,
      selectionEndCoord: "A1",
      activeSheetIndex: 0,
      sheets: [sheet],
      definedNames: { [payload]: payload }
    };
    handleFormulaTraceAndEvalCommands({ ...state, selectedCoord: "A1" }, sheet, "evaluateformula");
    applyCommandToEtSpreadsheet(state, "editdatasource");
    openEtGoToDialog(state, sheet, { minRow: 1, maxRow: 2, minCol: 0, maxCol: 1 }, undefined, () => undefined);
    const joined = capturedHtml.join("\n");
    expect(joined).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    expect(joined).not.toContain("<img src=x");
  } finally {
    vi.unstubAllGlobals();
  }
}

describe("Round 22 Office-R3: ET Formula Precision, Structural Shift, Stroke Sort, Filter Guard & XLSX/CSV Parity", () => {
  it("Office-R3-01 & R3-02: whole-row/col refs and range deletion shift", verifyWholeRefsAndShift);
  it("Office-R3-05 & R3-06: 15-digit precision and lookup/SUMPRODUCT semantics", verifyPrecisionAndLookupSemantics);
  it("Office-R3-03, R3-04 & R3-12: XLSX date/time serials, theme tint, numFmt and veryHidden", verifyXlsxRoundtripFidelity);
  it("Office-R3-09: 16-bit GB stroke sort and pinyin tone tie-breaker", verifyStrokeAndPinyinSort);
  it("Office-R3-07 & R3-10: filterHiddenRows guard and lexical F4 reference lock", verifyFilterGuardAndF4Lock);
  it("Office-R3-08, R3-11 & R3-12: Chinese series fill, merge nav, frozen shift and GB18030 CSV", verifyAutoFillMergeNavAndCsv);
  it("Office-R3-01b: identifier left-boundary guard, XFD/1048576 hard bounds & Sheet2!#REF! union", verifyIdentifierLeftBoundaryAndSheetRefError);
  it("Office-R3-02b & R3-06b: >100k sparse MATCH/XMATCH/XLOOKUP/INDEX/SUMPRODUCT & INDIRECT/OFFSET areas", verifySparseWholeColsAndLookupEmptySemantics);
  it("Office-R3-05b & R3-06c: 15-digit safe-integer subtraction, >15-digit ID card & custom numFmt", verifyPrecision15SafeIntIdCardAndCustomNumFmt);
  it("Office-R3-03b & R3-04b: date1904 pure time, externalFormulaCacheBySheet & workbookProtection", verifyDate1904TimeExternalCacheAndWbProt);
  it("Office-R3-08b & R3-11b: lossless echo, filter paste guard, half-locked sort & cross-sheet shift", verifyEchoPasteSortCrossShiftAndShortcuts);
  it("Office-R3-12b: HTML escaping against XSS in Evaluate Formula, Chart Source and Go To modals", verifyDialogXssHtmlEscaping);
  it("ET-01 ~ ET-03: Chinese/$ right-boundary guard, external workbook bareSheet guard & XFD/1048576 shift clamp", verifyEt01To03LexicalAndBounds);
  it("ET-04 ~ ET-06: O(1) sparse approx empty-col short-circuit, INDEX whole-col meta, INDIRECT 'A!B'!C1/R1C1 & externalFormulaCache sync", verifyEt04To06SparseIndexIndirectAndExtCache);
});

function verifyEt01To03LexicalAndBounds(): void {
  const cnExpr = "=A1季度+B2销售额*2+SUM(A1:B2季度)+A1$B2+C3";
  expect(shiftFormulaReferences(cnExpr, 2, 1)).toBe("=A1季度+B2销售额*2+SUM(A1:B2季度)+A1$B2+D5");
  expect(relocateFormulaForStructuralShift(cnExpr, 1, 2, "row", "Sheet1")).toBe("=A1季度+B2销售额*2+SUM(A1:B2季度)+A1$B2+C5");
  expect(cycleFormulaReferenceLockWithSelection("=A1季度+B2销售额+A1:B2季度", 3, 3).text).toBe("=A1季度+B2销售额+A1:B2季度");
  expect(cycleFormulaReferenceLockWithSelection("=A1:B2季度+C3", 10, 10).text).toBe("=A1:B2季度+$C$3");

  const cutSheet: EtWorksheetData = {
    sheetName: "Sheet1",
    cells: { A1: "10", B1: "20", D1: "=A1季度+B2销售额+A1:B2季度+[1]Sheet1!A1+A1" },
    styles: {}
  };
  copyOrCutSelectionToBuffer(cutSheet, 1, 1, 0, 0, true, { Sheet1: cutSheet.cells });
  pasteClipboardIntoSheet(cutSheet, "A5", "all", false, [cutSheet]);
  expect(cutSheet.cells.D1).toBe("=A1季度+B2销售额+A1:B2季度+[1]Sheet1!A1+A5");

  const extFormula = "=[1]Sheet1!A1+SUM([Book.xlsx]Sheet1!A1:B5)+Sheet1!A2";
  expect(relocateFormulaForStructuralShift(extFormula, 1, -1, "row", "Sheet1")).toBe(
    "=[1]Sheet1!A1+SUM([Book.xlsx]Sheet1!A1:B5)+Sheet1!A1"
  );
  expect(shiftFormulaReferences("=XFD1048575+XFC1048576", 5, 5)).toBe("=#REF!+#REF!");
}

function verifyEt04To06SparseIndexIndirectAndExtCache(): void {
  const baseCells: Record<string, string> = {
    A500000: "deepRow",
    B500000: "42",
    C2: "99",
    E1: "=MATCH(100,D:D,1)",
    E2: "=XMATCH(100,D:D,0,2)",
    E3: "=VLOOKUP(100,D:F,2,1)",
    E4: "=SUM(INDEX(A:B,0,2))",
    E5: "=ROWS(INDEX(A:B,0,2))",
    E6: '=INDIRECT("\'A!B\'!C1")',
    E7: '=INDIRECT("R2C3",FALSE)',
    E8: '=INDIRECT("\'A!B\'!R2C3",FALSE)'
  };
  let colDReads = 0;
  const trackedCells = new Proxy(baseCells, {
    get(target, prop, receiver) {
      if (typeof prop === "string" && /^D\d+$/.test(prop)) colDReads += 1;
      return Reflect.get(target, prop, receiver);
    }
  });
  const bangSheet: Record<string, string> = { C1: "77", C2: "88" };
  const allMap: Record<string, Record<string, string>> = { Main: trackedCells, "A!B": bangSheet };
  expect([
    evaluateFormulaCellWithAst("E1", trackedCells, false, 0, allMap, undefined, { currentSheetName: "Main" }),
    evaluateFormulaCellWithAst("E2", trackedCells, false, 0, allMap, undefined, { currentSheetName: "Main" }),
    evaluateFormulaCellWithAst("E3", trackedCells, false, 0, allMap, undefined, { currentSheetName: "Main" }),
    evaluateFormulaCellWithAst("E4", trackedCells, false, 0, allMap, undefined, { currentSheetName: "Main" }),
    evaluateFormulaCellWithAst("E5", trackedCells, false, 0, allMap, undefined, { currentSheetName: "Main" }),
    evaluateFormulaCellWithAst("E6", trackedCells, false, 0, allMap, undefined, { currentSheetName: "Main" }),
    evaluateFormulaCellWithAst("E7", trackedCells, false, 0, allMap, undefined, { currentSheetName: "Main" }),
    evaluateFormulaCellWithAst("E8", trackedCells, false, 0, allMap, undefined, { currentSheetName: "Main" })
  ]).toEqual(["#N/A", "#N/A", "#N/A", "42", "1048576", "77", "99", "88"]);
  expect(colDReads).toBe(0);

  verifyExtCacheOnFillAndSort();
}

function verifyExtCacheOnFillAndSort(): void {
  const sheet: EtWorksheetData = {
    sheetName: "Sheet1",
    cells: { A1: "Key", B1: "Val", A2: "30", B2: "=[1]Ext!$A$1", A3: "10", B3: "plain", C2: "=[1]Ext!A2" },
    styles: {},
    externalFormulaCache: { B2: "777", B3: "staleB3", C2: "555", C3: "staleC3" }
  };
  const state: EtSpreadsheetState = { selectedCoord: "C2", selectionAnchorCoord: "C2", selectionEndCoord: "C3", activeSheetIndex: 0, sheets: [sheet] };
  const ctrlDEv = { key: "d", code: "KeyD", ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, preventDefault: () => undefined } as unknown as KeyboardEvent;
  handleEtNativeShortcut(ctrlDEv, state, sheet, { onTriggerCommand: () => undefined, onRefreshCanvas: () => undefined });
  expect(sheet.externalFormulaCache?.C3).toBeUndefined();

  sortWorksheetRowsByMultiKeys(sheet, { minRow: 2, maxRow: 3, minCol: 0, maxCol: 1 }, [{ colIndex: 0, order: "asc", mode: "numeric" }], (coord) => sheet.cells[coord] ?? "");
  expect([sheet.cells.B2, sheet.externalFormulaCache?.B2, sheet.cells.B3, sheet.externalFormulaCache?.B3]).toEqual([
    "plain",
    undefined,
    "=[1]Ext!$A$1",
    "777"
  ]);
}
