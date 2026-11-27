import { afterEach, describe, expect, it } from "vitest";
import { setLocale } from "../../i18n";
import { renderFloatingObjectsAndSlicersOverlay } from "../EtCanvasRuntimeWidgets";
import { ensureWorksheetRuntimeObjects, lookupWorksheetValidationRule } from "../EtContextualTabActivator";
import { checkCellDataValidationBeforeCommit, openDataValidationDialog } from "../EtCoreDialogsAndTaskPanes";
import { EtDataValidationEngine } from "../EtDataValidationEngine";
import { matchesExcelCriteria } from "../EtExtendedFunctions";
import { EtFormulaDependencyDag } from "../EtFormulaDependencyDag";
import { evaluateFormulaCellWithAst } from "../EtFormulaEvaluator";
import { EtFormulaRpnCompiler } from "../EtFormulaRpnCompiler";
import { EtFormulasTabCommandDispatcher, type IEtSheetFormulasContext } from "../EtFormulasTabCommandDispatcher";
import { dispatchThroughEtUnifiedBus } from "../EtRuntimeCommandBus";
import { EtSharedStringsCodec } from "../EtSharedStringsCodec";
import { EtSparseMatrixEngine } from "../EtSparseMatrixEngine";
import { createInitialEtState, getActiveWorksheet, type EtWorksheetData } from "../EtSpreadsheetCanvas";
import { EtTableToolTabDispatcher, type IEtTableToolContext } from "../EtTableToolTabDispatcher";
import { exportEtSheetsToXlsxBytes, importXlsxBytesToEtSheets } from "../XlsxCodec";
import { decodeZipArchive, encodeZipStoreArchive } from "../ZipArchiveCodec";

interface IR10MockDomNode {
  tagName: string;
  id: string;
  className: string;
  textContent: string;
  innerHTML: string;
  value: string;
  type: string;
  disabled: boolean;
  selected: boolean;
  attrs: Record<string, string>;
  style: Record<string, string>;
  children: IR10MockDomNode[];
  childNodes: IR10MockDomNode[];
  listeners: Record<string, Array<(ev: { stopPropagation: () => void; target: unknown }) => void>>;
  setAttribute: (k: string, v: string) => void;
  getAttribute: (k: string) => string | null;
  appendChild: (child: IR10MockDomNode) => IR10MockDomNode;
  append: (...items: Array<IR10MockDomNode | string>) => void;
  remove: () => void;
  addEventListener: (ev: string, cb: (e: { stopPropagation: () => void; target: unknown }) => void) => void;
  trigger: (ev: string) => void;
  querySelector: (sel: string) => IR10MockDomNode | null;
}

function createR10MockElement(tag: string): IR10MockDomNode {
  const children: IR10MockDomNode[] = [];
  const node: IR10MockDomNode = {
    tagName: tag.toUpperCase(), id: "", className: "", textContent: "", innerHTML: "",
    value: "", type: "", disabled: false, selected: false, attrs: {}, style: {}, children, childNodes: children, listeners: {},
    setAttribute(k: string, v: string): void { node.attrs[k] = v; },
    getAttribute(k: string): string | null { return node.attrs[k] ?? null; },
    appendChild(child: IR10MockDomNode): IR10MockDomNode {
      node.children.push(child);
      if (node.tagName === "SELECT" && (child.selected || !node.value)) node.value = child.value;
      return child;
    },
    append(...items: Array<IR10MockDomNode | string>): void {
      for (const item of items) {
        if (typeof item === "string") node.textContent += item;
        else node.appendChild(item);
      }
    },
    remove(): void {},
    addEventListener(ev: string, cb: (e: { stopPropagation: () => void; target: unknown }) => void): void {
      node.listeners[ev] = node.listeners[ev] ?? [];
      node.listeners[ev].push(cb);
    },
    trigger(ev: string): void {
      for (const cb of node.listeners[ev] ?? []) cb({ stopPropagation: () => {}, target: node });
    },
    querySelector(sel: string): IR10MockDomNode | null {
      return findInMockSubtree(node, sel);
    }
  };
  return node;
}

function findInMockSubtree(root: IR10MockDomNode, sel: string): IR10MockDomNode | null {
  const attrMatch = sel.match(/^\[([a-zA-Z0-9_-]+)="([^"]*)"\]$/);
  for (const ch of root.children) {
    if (sel.startsWith("#") && ch.id === sel.slice(1)) return ch;
    if (sel.startsWith(".") && ch.className.split(/\s+/).includes(sel.slice(1))) return ch;
    if (attrMatch && ch.attrs[attrMatch[1]] === attrMatch[2]) return ch;
    const nested = findInMockSubtree(ch, sel);
    if (nested) return nested;
  }
  return null;
}

function collectButtonsInMockDom(node: IR10MockDomNode): IR10MockDomNode[] {
  const own = node.tagName === "BUTTON" ? [node] : [];
  return [...own, ...node.children.flatMap(collectButtonsInMockDom)];
}

function collectMockDomText(node: IR10MockDomNode): string {
  return `${node.textContent} ${node.value} ${node.children.map(collectMockDomText).join(" ")}`;
}

function withR10MockDom<T>(fn: (body: IR10MockDomNode) => T): T {
  const g = globalThis as Record<string, unknown>;
  const prevDoc = g.document;
  const body = createR10MockElement("body");
  g.document = {
    body,
    documentElement: { lang: "en-US" },
    createElement: (tag: string) => createR10MockElement(tag),
    createTextNode: (txt: string) => Object.assign(createR10MockElement("#text"), { textContent: txt }),
    getElementById: (id: string) => body.querySelector(`#${id}`)
  };
  try {
    return fn(body);
  } finally {
    if (prevDoc === undefined) delete g.document;
    else g.document = prevDoc;
  }
}

function verifyB01FormulasAndTableToolEnglishZeroCjk(): void {
  setLocale("en-US");
  const matrix = new EtSparseMatrixEngine();
  const fCtx: IEtSheetFormulasContext = {
    matrix, dag: new EtFormulaDependencyDag(), names: new Map(), selectedCoord: "B2",
    selectionCoords: ["B2"], showFormulas: false, calcMode: "auto", tracedArrows: [], errorCheckList: [], recalculatedSheetsCount: 0
  };
  EtFormulasTabCommandDispatcher.dispatch(fCtx, "ai_formula");
  const aiFormula = matrix.getCell(2, 1)?.formula ?? "";
  expect(aiFormula).toContain('"Not Found"');
  expect(/[\u4e00-\u9fff]/.test(aiFormula)).toBe(false);
  EtFormulasTabCommandDispatcher.dispatch(fCtx, "funccat_text");
  const txtFormula = matrix.getCell(2, 1)?.formula ?? "";
  expect(txtFormula).toContain('"Prefix-"');
  expect(/[\u4e00-\u9fff]/.test(txtFormula)).toBe(false);
  matrix.setCell(2, 1, { value: null, formula: "=#REF!", formattedText: "=#REF!" });
  EtFormulasTabCommandDispatcher.dispatch(fCtx, "errorcheck");
  expect(/[\u4e00-\u9fff]/.test(fCtx.errorCheckList[0]?.errorMessage ?? "")).toBe(false);

  const tCtx: IEtTableToolContext = {
    tableName: "Table1", tableRange: "A1:D6", isConvertedToRange: false, headerRow: true, totalRow: false,
    firstColumn: false, lastColumn: false, bandedRows: true, bandedColumns: false, styleName: "TableStyleMedium2", slicersInserted: []
  };
  EtTableToolTabDispatcher.dispatch(tCtx, "InsertSlicer");
  EtTableToolTabDispatcher.dispatch(tCtx, "ResizeTable", "A1:E8");
  expect(tCtx.slicersInserted[0]).toBe("TableSlicer_1");
  expect(/[\u4e00-\u9fff]/.test(`${tCtx.slicersInserted[0]} ${tCtx.lastTableAction ?? ""}`)).toBe(false);

  const state = createInitialEtState();
  const sheet = getActiveWorksheet(state);
  dispatchThroughEtUnifiedBus(state, sheet, ["A1"], "InsertSlicer", undefined, "CT_TableTool");
  withR10MockDom(() => {
    const overlay = renderFloatingObjectsAndSlicersOverlay(sheet, () => {}, () => {});
    const textDump = overlay ? collectMockDomText(overlay as unknown as IR10MockDomNode) : "";
    expect(textDump).toContain("TableSlicer_1");
    expect(/[\u4e00-\u9fff]/.test(textDump)).toBe(false);
  });
}

function verifyB02DataValidationOperatorSelector(): void {
  setLocale("en-US");
  const sheet: EtWorksheetData = { sheetName: "DV_Op", cells: {}, styles: {} };
  ensureWorksheetRuntimeObjects(sheet).validationRules.C3 = {
    type: "WHOLE_NUMBER", operator: "LESS_EQUAL", formula1: "50", errorMessage: "Must be <= 50"
  };
  withR10MockDom((body) => {
    openDataValidationDialog(sheet, ["C3"], () => {});
    expect(/[\u4e00-\u9fff]/.test(collectMockDomText(body))).toBe(false);
    const opSel = body.querySelector('[data-dv-operator="1"]')!;
    const v2Input = body.querySelector("#et-dv-v2")!;
    expect(opSel.children.map((c) => c.value)).toEqual([
      "BETWEEN", "NOT_BETWEEN", "EQUAL", "NOT_EQUAL", "GREATER_THAN", "LESS_THAN", "GREATER_EQUAL", "LESS_EQUAL"
    ]);
    expect(opSel.value).toBe("LESS_EQUAL");
    expect(v2Input.style.display).toBe("none");
    expect(v2Input.disabled).toBe(true);

    opSel.value = "NOT_BETWEEN";
    opSel.trigger("change");
    expect(v2Input.style.display).toBe("");
    expect(v2Input.disabled).toBe(false);

    opSel.value = "GREATER_EQUAL";
    opSel.trigger("change");
    body.querySelector("#et-dv-v1")!.value = "18";
    const btns = collectButtonsInMockDom(body);
    btns[btns.length - 1]?.trigger("click");
  });
  const saved = lookupWorksheetValidationRule(sheet, "C3");
  expect([saved?.type, saved?.operator, saved?.formula1, saved?.formula2]).toEqual(["WHOLE_NUMBER", "GREATER_EQUAL", "18", undefined]);
}

function verifyB03ValidationQuotePrefixTextFmtAndWhitespace(): void {
  const sheet: EtWorksheetData = {
    sheetName: "DV_Input",
    cells: { D1: "'00123", D2: "'00456" },
    styles: { A2: { numFmt: "text" } }
  };
  const rt = ensureWorksheetRuntimeObjects(sheet);
  rt.validationRules.A1 = { type: "TEXT_LENGTH", operator: "EQUAL", formula1: "5" };
  rt.validationRules.A2 = { type: "TEXT_LENGTH", operator: "EQUAL", formula1: "5" };
  rt.validationRules.A3 = { type: "LIST", formula1: "=D1:D2" };
  rt.validationRules.B1 = { type: "WHOLE_NUMBER", operator: "BETWEEN", formula1: "-10", formula2: "10" };
  rt.validationRules.B2 = { type: "DECIMAL", operator: "BETWEEN", formula1: "-10", formula2: "10" };

  expect(checkCellDataValidationBeforeCommit(sheet, "A1", "'00123").allowed).toBe(true);
  expect(checkCellDataValidationBeforeCommit(sheet, "A1", "00123").allowed).toBe(false);
  expect(checkCellDataValidationBeforeCommit(sheet, "A2", "00123").allowed).toBe(true);
  expect(checkCellDataValidationBeforeCommit(sheet, "A3", "'00123").allowed).toBe(true);
  expect(checkCellDataValidationBeforeCommit(sheet, "B1", "   ").allowed).toBe(false);
  expect(checkCellDataValidationBeforeCommit(sheet, "B2", "   ").allowed).toBe(false);

  const engine = new EtDataValidationEngine();
  engine.setRule("B1", rt.validationRules.B1);
  engine.setRule("B2", rt.validationRules.B2);
  expect(engine.validateCell("B1", "   ").isValid).toBe(false);
  expect(engine.validateCell("B2", "   ").isValid).toBe(false);
  expect(engine.validateCell("B1", "0").isValid).toBe(true);
}

function verifyB04BinarySearchAscendingAndDescending(): void {
  const cells: Record<string, string> = {
    A1: "10", B1: "R10", A2: "50", B2: "R50", A3: "20", B3: "R20", A4: "60", B4: "R60",
    C1: "60", D1: "D60", C2: "20", D2: "D20", C3: "50", D3: "D50", C4: "10", D4: "D10",
    E1: "10", E2: "", E3: "skip", E4: "20", E5: "40",
    F1: "=VLOOKUP(30, A1:B4, 2, TRUE)",
    F2: '=HLOOKUP(30, {10,50,20,60;"H10","H50","H20","H60"}, 2, TRUE)',
    F3: "=LOOKUP(30, A1:A4, B1:B4)",
    F4: "=MATCH(30, A1:A4, 1)",
    F5: "=XMATCH(30, A1:A4, -1, 2)",
    F6: '=XLOOKUP(30, A1:A4, B1:B4, "NF", -1, 2)',
    F7: "=XMATCH(30, A1:A4, -1, 1)",
    F8: '=XLOOKUP(30, A1:A4, B1:B4, "NF", -1, -1)',
    F9: "=MATCH(30, C1:C4, -1)",
    F10: "=XMATCH(30, C1:C4, 1, -2)",
    F11: '=XLOOKUP(30, C1:C4, D1:D4, "NF", 1, -2)',
    F12: "=MATCH(25, E1:E5, 1)"
  };
  expect([
    evaluateFormulaCellWithAst("F1", cells),
    evaluateFormulaCellWithAst("F2", cells),
    evaluateFormulaCellWithAst("F3", cells),
    evaluateFormulaCellWithAst("F4", cells),
    evaluateFormulaCellWithAst("F5", cells),
    evaluateFormulaCellWithAst("F6", cells)
  ]).toEqual(["R10", "H10", "R10", "1", "1", "R10"]);
  expect([evaluateFormulaCellWithAst("F7", cells), evaluateFormulaCellWithAst("F8", cells)]).toEqual(["3", "R20"]);
  expect([
    evaluateFormulaCellWithAst("F9", cells),
    evaluateFormulaCellWithAst("F10", cells),
    evaluateFormulaCellWithAst("F11", cells),
    evaluateFormulaCellWithAst("F12", cells)
  ]).toEqual(["1", "1", "D60", "4"]);
}

function verifyB04XmatchAndXlookupInvalidModes(): void {
  const cells: Record<string, string> = {
    A1: "apple", A2: "banana", A3: "cherry",
    B1: "1", B2: "2", B3: "3",
    C1: '=XMATCH("a*", A1:A3, 2, 2)',
    C2: '=XMATCH("a*", A1:A3, 2, -2)',
    C3: '=XLOOKUP("a*", A1:A3, B1:B3, "NF", 2, 2)',
    C4: '=XLOOKUP("a*", A1:A3, B1:B3, "NF", 2, -2)',
    C5: '=XMATCH("apple", A1:A3, 3, 1)',
    C6: '=XMATCH("apple", A1:A3, 0, 0)',
    C7: '=XMATCH("apple", A1:A3, 0, 3)',
    C8: '=XLOOKUP("apple", A1:A3, B1:B3, "NF", -2, 1)',
    C9: '=XLOOKUP("apple", A1:A3, B1:B3, "NF", 0, 0)',
    C10: '=XMATCH("b*", A1:A3, 2, 1)'
  };
  for (let i = 1; i <= 9; i += 1) {
    expect(evaluateFormulaCellWithAst(`C${i}`, cells)).toBe("#VALUE!");
  }
  expect(evaluateFormulaCellWithAst("C10", cells)).toBe("2");
}

function verifyB05SumIfAndAverageIfAnchorExpansion(): void {
  const mainCells: Record<string, string> = {
    A1: "East", A2: "West", A3: "East", A4: "North", A5: "East",
    B1: "10", B2: "99", B3: "20", B4: "88", B5: "30",
    D1: '=SUMIF(A1:A5, "East", B1)',
    D2: '=SUMIF(A1:A5, "East", B1:B2)',
    D3: '=AVERAGEIF(A1:A5, "East", B1)',
    D4: '=AVERAGEIF(A1:A5, "East", B1:B2)',
    D5: '=SUMIF(A1:A5, "East", Sheet2!C2)'
  };
  const sheet2Cells: Record<string, string> = {
    C2: "100", C3: "5", C4: "200", C5: "7", C6: "300"
  };
  const allSheets = { Sheet1: mainCells, Sheet2: sheet2Cells };
  expect(evaluateFormulaCellWithAst("D1", mainCells, false, 0, allSheets)).toBe("60");
  expect(evaluateFormulaCellWithAst("D2", mainCells, false, 0, allSheets)).toBe("60");
  expect(evaluateFormulaCellWithAst("D3", mainCells, false, 0, allSheets)).toBe("20");
  expect(evaluateFormulaCellWithAst("D4", mainCells, false, 0, allSheets)).toBe("20");
  expect(evaluateFormulaCellWithAst("D5", mainCells, false, 0, allSheets)).toBe("600");
}

function verifyB06MatchesExcelCriteriaWhitespaceAndBoolean(): void {
  expect(matchesExcelCriteria("", "")).toBe(true);
  expect(matchesExcelCriteria("   ", "")).toBe(false);
  expect(matchesExcelCriteria(" ", " ")).toBe(true);
  expect(matchesExcelCriteria("  ", " ")).toBe(false);
  expect(matchesExcelCriteria("", " ")).toBe(false);
  expect(matchesExcelCriteria("   ", "<>")).toBe(true);
  expect(matchesExcelCriteria("", "<>")).toBe(false);
  expect(matchesExcelCriteria(true, true)).toBe(true);
  expect(matchesExcelCriteria("TRUE", true)).toBe(false);
  expect(matchesExcelCriteria(true, "TRUE")).toBe(false);
  expect(matchesExcelCriteria("TRUE", "TRUE")).toBe(true);

  const cells: Record<string, string> = {
    A1: "", A2: " ", A3: "   ", A4: "East",
    B1: "TRUE", B2: "'TRUE", B3: "FALSE",
    C1: '=COUNTIF(A1:A4, "")',
    C2: '=COUNTIF(A1:A4, " ")',
    C3: '=COUNTIF(A1:A4, "<>")',
    C4: "=COUNTIF(B1:B3, TRUE)",
    C5: '=COUNTIF(B1:B3, "TRUE")'
  };
  expect([
    evaluateFormulaCellWithAst("C1", cells),
    evaluateFormulaCellWithAst("C2", cells),
    evaluateFormulaCellWithAst("C3", cells),
    evaluateFormulaCellWithAst("C4", cells),
    evaluateFormulaCellWithAst("C5", cells)
  ]).toEqual(["1", "1", "3", "1", "1"]);
}

function verifyB07RpnNamedRangeIntersection(): void {
  const compiler = new EtFormulaRpnCompiler();
  expect(compiler.compileToRpn("=SUM(SalesRow Q1Col)")).toEqual([
    { type: "CELL_REF", value: "SALESROW" },
    { type: "CELL_REF", value: "Q1COL" },
    { type: "OPERATOR", value: " " },
    { type: "FUNCTION", value: "SUM", argCount: 1 }
  ]);
  expect(compiler.compileToRpn("=A1:D1 Q1Col")).toEqual([
    { type: "RANGE_REF", value: "A1:D1" },
    { type: "CELL_REF", value: "Q1COL" },
    { type: "OPERATOR", value: " " }
  ]);
  expect(compiler.compileToRpn("=SUM (A1:A5)")).toEqual([
    { type: "RANGE_REF", value: "A1:A5" },
    { type: "FUNCTION", value: "SUM", argCount: 1 }
  ]);
}

function verifyB08SstPhoneticStripAndOrderPreservation(): void {
  const rawSstXml = `<?xml version="1.0" encoding="UTF-8"?>
    <sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="4" uniqueCount="3">
      <si><t>东京</t><rPh sb="0" eb="2"><t>TOUKYOU</t></rPh><phoneticPr fontId="1"/></si>
      <si><t>RepeatItem</t></si>
      <si><t>RepeatItem</t></si>
      <si><r><t>富文本</t></r><r><t>片段</t></r><rPh sb="0" eb="3"><t>FUWENBEN</t></rPh></si>
    </sst>`;
  const codec = new EtSharedStringsCodec();
  codec.decodeFromXml(rawSstXml);
  expect(codec.getCount()).toBe(4);
  expect(codec.getStringByIndex(0)?.text).toBe("东京");
  expect(codec.getStringByIndex(1)?.text).toBe("RepeatItem");
  expect(codec.getStringByIndex(2)?.text).toBe("RepeatItem");
  expect(codec.getStringByIndex(3)?.text).toBe("富文本片段");
}

async function verifyB09XlsxQuotePrefixLosslessRoundtrip(): Promise<void> {
  const sheet: EtWorksheetData = {
    sheetName: "QuotePrefixSheet",
    cells: {
      A1: "'East",
      A2: "'12.5%",
      A3: "'2026-01-02",
      A4: "'00123",
      B1: "East",
      B2: "=SUM(1,2)"
    },
    styles: { A1: { isBold: true } }
  };
  const bytes = exportEtSheetsToXlsxBytes([sheet]);
  const zipMap = await decodeZipArchive(bytes);
  const stylesXml = new TextDecoder("utf-8").decode(zipMap.get("xl/styles.xml")!);
  expect(stylesXml).toContain('quotePrefix="1"');

  const imported = (await importXlsxBytesToEtSheets(bytes))[0];
  expect([
    imported.cells.A1,
    imported.cells.A2,
    imported.cells.A3,
    imported.cells.A4,
    imported.cells.B1,
    imported.cells.B2
  ]).toEqual(["'East", "'12.5%", "'2026-01-02", "'00123", "East", "=SUM(1,2)"]);
  expect(imported.styles.A1?.isBold).toBe(true);
  expect(imported.styles.A2).toBeUndefined();
}

async function verifyB10ExtMetaRespectsExternalHiddenRowEdits(): Promise<void> {
  const sheet: EtWorksheetData = {
    sheetName: "FilterRows",
    cells: {
      A1: "Region", B1: "Sales",
      A2: "East", B2: "100",
      A3: "West", B3: "200",
      A4: "East", B4: "300",
      A5: "East", B5: "400"
    },
    styles: {},
    isAutoFilterEnabled: true,
    autoFilterHiddenByCol: { 0: ["West"] },
    hiddenRows: { 2: true, 4: true },
    filterHiddenRows: { 3: true }
  };
  const bytes = exportEtSheetsToXlsxBytes([sheet]);
  const untouched = (await importXlsxBytesToEtSheets(bytes))[0];
  expect([untouched.hiddenRows, untouched.filterHiddenRows]).toEqual([{ 2: true, 4: true }, { 3: true }]);

  const zipMap = await decodeZipArchive(bytes);
  let wsXml = new TextDecoder("utf-8").decode(zipMap.get("xl/worksheets/sheet1.xml")!);
  wsXml = wsXml
    .replace('<row r="4" hidden="1">', '<row r="4">')
    .replace('<row r="5">', '<row r="5" hidden="1">');
  zipMap.set("xl/worksheets/sheet1.xml", new TextEncoder().encode(wsXml));
  const editedBytes = encodeZipStoreArchive(Array.from(zipMap.entries()).map(([fileName, content]) => ({ fileName, content })));
  const reimported = (await importXlsxBytesToEtSheets(editedBytes))[0];
  expect(reimported.hiddenRows?.[4]).toBeUndefined();
  expect(reimported.hiddenRows).toEqual({ 2: true, 5: true });
  expect(reimported.filterHiddenRows).toEqual({ 3: true });
}

describe("Phase R10-S1 ET 数据验证/二分查找/SUMIF锚点/条件匹配、RPN 名称交叉与 XLSX SST/quotePrefix/隐藏行闭环", () => {
  afterEach(() => setLocale("zh-CN"));

  it("R10-B-01: en-US 下 CT_Formulas 与 CT_TableTool 派发及切片器浮层 100% 零中文", verifyB01FormulasAndTableToolEnglishZeroCjk);
  it("R10-B-02: 数据验证弹窗补齐 8 种比较算子下拉选择器、双值/单值显隐与真实算子保存", verifyB02DataValidationOperatorSelector);
  it("R10-B-03: 数据验证拦截层处理前导单引号、numFmt=text 与纯空白串拒绝", verifyB03ValidationQuotePrefixTextFmtAndWhitespace);
  it("R10-B-04a: 查找函数真实折半二分查找（升序/降序/空值跨越）与线性模式隔离", verifyB04BinarySearchAscendingAndDescending);
  it("R10-B-04b: XMATCH 与 XLOOKUP 非法模式参数及二分+通配符冲突返回 #VALUE!", verifyB04XmatchAndXlookupInvalidModes);
  it("R10-B-05: SUMIF 与 AVERAGEIF 第 3 参数左上角锚点自动扩展同维度求值", verifyB05SumIfAndAverageIfAnchorExpansion);
  it("R10-B-06: matchesExcelCriteria 保留空白字符且严格区分布尔值与文本", verifyB06MatchesExcelCriteriaWhitespaceAndBoolean);
  it("R10-B-07: RPN 编译器支持已定义名称的空格交叉运算符", verifyB07RpnNamedRangeIntersection);
  it("R10-B-08: EtSharedStringsCodec.decodeFromXml 剥离 <rPh> 拼音并保序存储不去重", verifyB08SstPhoneticStripAndOrderPreservation);
  it("R10-B-09: XLSX <xf quotePrefix=1> 全文本前导单引号无损往返", verifyB09XlsxQuotePrefixLosslessRoundtrip);
  it("R10-B-10: restoreSheetMetadataFromExtXml 尊重外部 <row hidden=1> 修改", verifyB10ExtMetaRespectsExternalHiddenRowEdits);
});
