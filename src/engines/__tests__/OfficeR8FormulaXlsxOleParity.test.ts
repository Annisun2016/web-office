import { afterEach, describe, expect, it } from "vitest";
import { setLocale } from "../../i18n";
import { evaluateFormulaCellWithAst } from "../EtFormulaEvaluator";
import { EtFormulaRpnCompiler } from "../EtFormulaRpnCompiler";
import { EtSharedStringsCodec } from "../EtSharedStringsCodec";
import type { EtWorksheetData } from "../EtSpreadsheetCanvas";
import {
  bindInPlaceEditorEvents,
  buildInPlaceSpreadsheetEditorHtml,
  type InPlaceOleSession
} from "../WriterInPlaceOleActivationEngine";
import { exportEtSheetsToXlsxBytes, importXlsxBytesToEtSheets } from "../XlsxCodec";
import { decodeZipArchive, encodeZipStoreArchive } from "../ZipArchiveCodec";

interface SimpleMockElement {
  tagName: string;
  attrs: Record<string, string>;
  textContent: string;
  value: string;
  innerHTML: string;
  children: SimpleMockElement[];
  listeners: Record<string, Array<() => void>>;
  getAttribute: (name: string) => string | null;
  setAttribute: (name: string, val: string) => void;
  addEventListener: (ev: string, cb: () => void) => void;
  trigger: (ev: string) => void;
  querySelector: (sel: string) => SimpleMockElement | null;
  querySelectorAll: (sel: string) => SimpleMockElement[];
  remove: () => void;
}

function createSimpleMockElement(tagName: string, attrs: Record<string, string> = {}, text = ""): SimpleMockElement {
  const listeners: Record<string, Array<() => void>> = {};
  const elem: SimpleMockElement = {
    tagName,
    attrs: { ...attrs },
    textContent: text,
    value: attrs.value ?? "",
    innerHTML: "",
    children: [],
    listeners,
    getAttribute: (name) => elem.attrs[name] ?? null,
    setAttribute: (name, val) => { elem.attrs[name] = val; },
    addEventListener: (ev, cb) => {
      listeners[ev] = listeners[ev] ?? [];
      listeners[ev].push(cb);
    },
    trigger: (ev) => { (listeners[ev] ?? []).forEach((fn) => fn()); },
    querySelector: (sel) => elem.querySelectorAll(sel)[0] ?? null,
    querySelectorAll: (sel) => {
      const cls = sel.startsWith(".") ? sel.slice(1) : "";
      return elem.children.filter((c) => cls && (c.attrs.class ?? "").split(/\s+/).includes(cls));
    },
    remove: () => undefined
  };
  return elem;
}

function mountInPlaceHtmlIntoMockRoot(initialHtml: string): SimpleMockElement {
  let html = initialHtml;
  const root = createSimpleMockElement("DIV");
  const syncFromHtml = (markup: string): void => {
    const parsed: SimpleMockElement[] = [createSimpleMockElement("INPUT", { class: "wo-inplace-fx-input" })];
    for (const m of markup.matchAll(/<td\s+class="wo-inplace-cell"\s+data-coord="([^"]*)"\s+data-raw="([^"]*)"[^>]*>([\s\S]*?)<\/td>/g)) {
      parsed.push(createSimpleMockElement("TD", { class: "wo-inplace-cell", "data-coord": m[1], "data-raw": m[2] }, m[3]));
    }
    for (const m of markup.matchAll(/<button[^>]*class="wo-inplace-sheet-tab"\s+data-sheet-index="([^"]*)"[^>]*>([\s\S]*?)<\/button>/g)) {
      parsed.push(createSimpleMockElement("BUTTON", { class: "wo-inplace-sheet-tab", "data-sheet-index": m[1] }, m[2]));
    }
    parsed.push(createSimpleMockElement("BUTTON", { class: "wo-inplace-close" }));
    parsed.push(createSimpleMockElement("BUTTON", { class: "wo-inplace-cancel" }));
    parsed.push(createSimpleMockElement("BUTTON", { class: "wo-inplace-commit" }));
    root.children = parsed;
  };
  Object.defineProperty(root, "innerHTML", {
    get: () => html,
    set: (nextHtml: string) => {
      html = nextHtml;
      syncFromHtml(nextHtml);
    }
  });
  syncFromHtml(html);
  return root;
}

function verifyRefOpsAndAreas(): void {
  const cells: Record<string, string> = {
    A1: "=1/0", B1: "2", C1: "3", D1: "4",
    A2: "10", B2: "20", C2: "30", D2: "40",
    A3: "100", B3: "200", C3: "300", D3: "400",
    A4: "1", B4: "2", C4: "3", D4: "4",
    E1: "=SUM(A1:C3 B2:D4)",
    E2: "=SUM(A1:A2 C1:C2)",
    E3: "=SUM((A2:A3, C1:C2))",
    E4: "=COUNT((A2:A3, C1:C2))",
    E5: "=AREAS(A1:C3)",
    E6: "=AREAS((A1:A2, C1:C2))",
    E7: "=AREAS((A1:C3 B2:D4, D1:D2, A4))",
    E8: "=AREAS(A1:A2 C3:C4)"
  };
  expect(evaluateFormulaCellWithAst("E1", cells)).toBe("550");
  expect(evaluateFormulaCellWithAst("E2", cells)).toBe("#NULL!");
  expect(evaluateFormulaCellWithAst("E3", cells)).toBe("143");
  expect(evaluateFormulaCellWithAst("E4", cells)).toBe("4");
  expect(evaluateFormulaCellWithAst("E5", cells)).toBe("1");
  expect(evaluateFormulaCellWithAst("E6", cells)).toBe("2");
  expect(evaluateFormulaCellWithAst("E7", cells)).toBe("3");
  expect(evaluateFormulaCellWithAst("E8", cells)).toBe("#NULL!");
}

function verifyRpnCompilerCompletion(): void {
  const compiler = new EtFormulaRpnCompiler();
  expect(compiler.compileToRpn("=SUM((A1:A2, C1:C2))")).toEqual([
    { type: "RANGE_REF", value: "A1:A2" },
    { type: "RANGE_REF", value: "C1:C2" },
    { type: "OPERATOR", value: "," },
    { type: "FUNCTION", value: "SUM", argCount: 1 }
  ]);
  expect(compiler.compileToRpn("=SUM(A1:C3 B2:D4)")).toEqual([
    { type: "RANGE_REF", value: "A1:C3" },
    { type: "RANGE_REF", value: "B2:D4" },
    { type: "OPERATOR", value: " " },
    { type: "FUNCTION", value: "SUM", argCount: 1 }
  ]);
  const crossSheetRpn = compiler.compileToRpn("=SUM(Sheet1!A1, '一月'!$A$1:$B$2)");
  expect(crossSheetRpn[0]).toEqual({ type: "CELL_REF", value: "Sheet1!A1" });
  expect(crossSheetRpn[1]).toEqual({ type: "RANGE_REF", value: "'一月'!$A$1:$B$2" });

  for (const errText of ["#NULL!", "#DIV/0!", "#VALUE!", "#REF!", "#NAME?", "#NUM!", "#N/A"]) {
    expect(compiler.compileToRpn(`=${errText}`)).toEqual([{ type: "ERROR", value: errText }]);
  }
}

function verifyLookupStrictTypesAndTextApprox(): void {
  const cells: Record<string, string> = {
    A1: "'20", B1: "文本二十", A2: "'00123", B2: "前导零工号",
    A3: "'123", B3: "纯文本123", A4: "123", B4: "数值123",
    C1: "apple", C2: "cherry", C3: "pear", D1: "甲", D2: "乙", D3: "丙",
    E1: "=VLOOKUP(20, A1:B4, 2, FALSE)",
    E2: '=VLOOKUP("20", A1:B4, 2, FALSE)',
    E3: '=VLOOKUP("123", A1:B4, 2, FALSE)',
    E4: '=VLOOKUP("00123", A1:B4, 2, FALSE)',
    E5: "=MATCH(20, A1:A4, 0)",
    E6: '=XMATCH("123", A1:A4, 0)',
    E7: '=XLOOKUP("Banana", C1:C3, D1:D3, "无", -1)',
    E8: '=XLOOKUP("Banana", C1:C3, D1:D3, "无", 1)',
    E9: '=XMATCH("DATE", C1:C3, -1)'
  };
  expect(evaluateFormulaCellWithAst("E1", cells)).toBe("#N/A");
  expect(evaluateFormulaCellWithAst("E2", cells)).toBe("文本二十");
  expect(evaluateFormulaCellWithAst("E3", cells)).toBe("纯文本123");
  expect(evaluateFormulaCellWithAst("E4", cells)).toBe("前导零工号");
  expect(evaluateFormulaCellWithAst("E5", cells)).toBe("#N/A");
  expect(evaluateFormulaCellWithAst("E6", cells)).toBe("3");
  expect(evaluateFormulaCellWithAst("E7", cells)).toBe("甲");
  expect(evaluateFormulaCellWithAst("E8", cells)).toBe("乙");
  expect(evaluateFormulaCellWithAst("E9", cells)).toBe("2");
}

function verifyClassicLookupAndConditionalStats(): void {
  const lookupCells: Record<string, string> = {
    A1: "10", B1: "档一", A2: "20", B2: "档二", A3: "30", B3: "档三",
    A4: "", B4: "末尾空白误导", A5: "=1/0", B5: "错误误导", A6: "'15", B6: "文本误导",
    C1: "=LOOKUP(25, A1:A6, B1:B6)",
    C2: '=LOOKUP(25, {10,20,30;"低","中","高"})',
    C3: '=LOOKUP("c", {"a",100;"b",200;"d",400})'
  };
  expect(evaluateFormulaCellWithAst("C1", lookupCells)).toBe("档二");
  expect(evaluateFormulaCellWithAst("C2", lookupCells)).toBe("中");
  expect(evaluateFormulaCellWithAst("C3", lookupCells)).toBe("200");

  const ifsCells: Record<string, string> = {
    A1: "10", A2: "=1/0", A3: "30", B1: "是", B2: "否", B3: "是", C1: "是", D1: "否", E1: "是",
    F1: '=SUMIFS(#REF!, B1:B3, "是")', F2: '=COUNTIFS(B1:B3, "是", #NULL!, "x")',
    F3: '=SUMIF(#REF!, ">0")', F4: '=AVERAGEIF(B1:B3, "是", #REF!)',
    F5: "=SUMIFS(A1:A3, B1:B3)", F6: '=AVERAGEIFS(A1:A3, B1:B3, "是", B1:B3)',
    F7: '=SUMIFS(A1:A3, C1:E1, "是")', F8: '=COUNTIFS(B1:B3, "是", C1:E1, "是")',
    F9: '=SUMIFS(A1:A3, B1:B2, "是")', F10: '=SUMIFS(A1:A3, B1:B3, "是")'
  };
  expect(evaluateFormulaCellWithAst("F1", ifsCells)).toBe("#REF!");
  expect(evaluateFormulaCellWithAst("F2", ifsCells)).toBe("#NULL!");
  expect(evaluateFormulaCellWithAst("F3", ifsCells)).toBe("#REF!");
  expect(evaluateFormulaCellWithAst("F4", ifsCells)).toBe("#REF!");
  expect(evaluateFormulaCellWithAst("F5", ifsCells)).toBe("#VALUE!");
  expect(evaluateFormulaCellWithAst("F6", ifsCells)).toBe("#VALUE!");
  expect(evaluateFormulaCellWithAst("F7", ifsCells)).toBe("#VALUE!");
  expect(evaluateFormulaCellWithAst("F8", ifsCells)).toBe("#VALUE!");
  expect(evaluateFormulaCellWithAst("F9", ifsCells)).toBe("#VALUE!");
  expect(evaluateFormulaCellWithAst("F10", ifsCells)).toBe("40");
}

function verifyDagCycleAndDeepChainMemo(): void {
  const chainCells: Record<string, string> = { A1: "1", F1: "1", F2: "1" };
  for (let i = 2; i <= 55; i += 1) chainCells[`A${i}`] = `=A${i - 1}+1`;
  for (let i = 3; i <= 40; i += 1) chainCells[`F${i}`] = `=F${i - 1}+F${i - 2}`;
  chainCells.C1 = "=C1+1";
  chainCells.D1 = "=Sheet2!D1+1";
  const s2Cells: Record<string, string> = { D1: "=Sheet1!D1+1" };

  expect(evaluateFormulaCellWithAst("A55", chainCells)).toBe("55");
  expect(evaluateFormulaCellWithAst("F40", chainCells)).toBe("102334155");
  expect(evaluateFormulaCellWithAst("C1", chainCells)).toBe("#CIRCULAR!");
  expect(evaluateFormulaCellWithAst("D1", chainCells, false, 0, { Sheet1: chainCells, Sheet2: s2Cells })).toBe("#CIRCULAR!");
}

async function verifyXlsxSstAndLeadingQuoteRoundtrip(): Promise<void> {
  const sst = new EtSharedStringsCodec();
  sst.addString("  首尾空白\n第二行  ");
  sst.addString(`引号 "A" & 'B'`);
  const sstXml = sst.encodeToXml();
  expect(sstXml).toContain('<t xml:space="preserve">  首尾空白\n第二行  </t>');
  expect(sstXml).toContain("&quot;A&quot; &amp; &apos;B&apos;");
  const sstDecoded = new EtSharedStringsCodec();
  sstDecoded.decodeFromXml(sstXml);
  expect(sstDecoded.getStringByIndex(0)?.text).toBe("  首尾空白\n第二行  ");
  expect(sstDecoded.getStringByIndex(1)?.text).toBe(`引号 "A" & 'B'`);

  const sheet: EtWorksheetData = {
    sheetName: "SST测试",
    cells: { A1: "'00123", A2: "'123", A3: "'TRUE", A4: "'=SUM(B1)", B1: "1.5E+3", B2: "研发", B3: "  保留空格  " },
    styles: {}
  };
  const xlsxBytes = exportEtSheetsToXlsxBytes([sheet]);
  const zipEntries = await decodeZipArchive(xlsxBytes);
  expect(zipEntries.has("xl/sharedStrings.xml")).toBe(true);
  const sheetXml = new TextDecoder("utf-8").decode(zipEntries.get("xl/worksheets/sheet1.xml")!);
  expect(sheetXml).toContain('t="s"');
  expect(sheetXml).toContain('<c r="B1"><v>1.5E+3</v></c>');

  const reCells = (await importXlsxBytesToEtSheets(xlsxBytes))[0].cells;
  expect([reCells.A1, reCells.A2, reCells.A3, reCells.A4]).toEqual(["'00123", "'123", "'TRUE", "'=SUM(B1)"]);
  expect([reCells.B2, reCells.B3]).toEqual(["研发", "  保留空格  "]);
  reCells.C1 = '=ISTEXT(A1)&"|"&ISNUMBER(A2)&"|"&ISTEXT(A3)&"|"&(B1+500)';
  expect(evaluateFormulaCellWithAst("C1", reCells)).toBe("TRUE|FALSE|TRUE|2000");
}

async function verifyXlsxAutoFilterAndHiddenRowIsolation(): Promise<void> {
  const sheet: EtWorksheetData = {
    sheetName: "筛选表",
    cells: { A1: "部门", B1: "业绩", A2: "研发", B2: "200", A3: "研发", B3: "180", A4: "销售", B4: "90", A5: "研发", B5: "50" },
    styles: {},
    isAutoFilterEnabled: true,
    autoFilterHiddenByCol: { 0: ["销售"] },
    autoFilterCustomByCol: { 1: { op1: "gt", val1: "100", join: "and", op2: "lte", val2: "250" } },
    hiddenRows: { 3: true },
    filterHiddenRows: { 4: true, 5: true }
  };
  const bytes = exportEtSheetsToXlsxBytes([sheet]);
  const zipMap = await decodeZipArchive(bytes);
  const wsXml = new TextDecoder("utf-8").decode(zipMap.get("xl/worksheets/sheet1.xml")!);
  expect(wsXml).toContain('<filterColumn colId="0">');
  expect(wsXml).toContain('<customFilters and="1"><customFilter operator="greaterThan" val="100"/><customFilter operator="lessThanOrEqual" val="250"/></customFilters>');

  const imported = (await importXlsxBytesToEtSheets(bytes))[0];
  expect(imported.autoFilterHiddenByCol).toEqual({ 0: ["销售"] });
  expect(imported.autoFilterCustomByCol).toEqual({ 1: { op1: "gt", val1: "100", join: "and", op2: "lte", val2: "250" } });
  expect(imported.hiddenRows).toEqual({ 3: true });
  expect(imported.filterHiddenRows).toEqual({ 4: true, 5: true });

  zipMap.set("xl/worksheets/sheet1.xml", new TextEncoder().encode(wsXml.replace(/<extLst>[\s\S]*?<\/extLst>/i, "")));
  const extBytes = encodeZipStoreArchive(Array.from(zipMap.entries()).map(([fileName, content]) => ({ fileName, content })));
  const extImported = (await importXlsxBytesToEtSheets(extBytes))[0];
  expect(extImported.hiddenRows).toEqual({ 3: true });
  expect(extImported.filterHiddenRows).toEqual({ 4: true, 5: true });
}

function verifyInPlaceOleDynamicGridLiveEvalAndBilingual(): void {
  const s1: EtWorksheetData = { sheetName: "Summary", cells: { B2: "1200", B3: "800", B4: "=B2-B3", F10: "ExtTail" }, styles: {} };
  const s2: EtWorksheetData = { sheetName: "Detail", cells: { A1: "Sheet2Data" }, styles: {} };
  const session: InPlaceOleSession = {
    oleElement: createSimpleMockElement("SPAN") as unknown as HTMLElement,
    fileName: "Budget.xlsx",
    progId: "Excel.Sheet.12",
    embedTarget: "embeddings/budget.xlsx",
    sheets: [s1, s2],
    activeSheetIndex: 0
  };

  setLocale("en-US");
  const enHtml = buildInPlaceSpreadsheetEditorHtml(session);
  expect(enHtml).toContain('data-coord="F10"');
  expect(enHtml).toContain("Formula fx:");
  expect(enHtml).toContain("wo-inplace-sheet-tab");
  expect(/[\u4e00-\u9fa5]/.test(enHtml)).toBe(false);

  const mockModal = mountInPlaceHtmlIntoMockRoot(enHtml);
  bindInPlaceEditorEvents(mockModal as unknown as HTMLElement, session);
  const cellB2 = mockModal.querySelectorAll(".wo-inplace-cell").find((el) => el.getAttribute("data-coord") === "B2")!;
  const cellB4 = mockModal.querySelectorAll(".wo-inplace-cell").find((el) => el.getAttribute("data-coord") === "B4")!;
  expect(cellB4.textContent).toBe("400");
  cellB2.textContent = "2000";
  cellB2.trigger("input");
  expect(cellB4.textContent).toBe("1200");

  mockModal.querySelectorAll(".wo-inplace-sheet-tab")[1].trigger("click");
  expect(session.activeSheetIndex).toBe(1);
  expect(mockModal.innerHTML).toContain("Sheet2Data");
}

describe("Phase R8-S1 公式引用运算/查找/DAG、XLSX SST/自动筛选与原位 OLE 闭环测试", () => {
  afterEach(() => setLocale("zh-CN"));

  it("R8-1a: 公式引用交叉(空格)、括号内引用联合(,)与 AREAS", verifyRefOpsAndAreas);
  it("R8-1b: RPN 编译器函数/分组括号栈、跨表引用、错误字面量与空格交叉", verifyRpnCompilerCompletion);
  it("R8-2: 查找函数严格类型隔离与纯文本字典序近似匹配", verifyLookupStrictTypesAndTextApprox);
  it("R8-3/4: LOOKUP 二维/空值过滤及条件统计区域错误透传与二维形状校验", verifyClassicLookupAndConditionalStats);
  it("R8-5: 有向图调用栈循环引用检测 + 单轮记忆化缓存支持深层公式链", verifyDagCycleAndDeepChainMemo);
  it("R8-6: XLSX sharedStrings.xml 空白保留、科学计数法与前导单引号往返", verifyXlsxSstAndLeadingQuoteRoundtrip);
  it("R8-7: XLSX <autoFilter> 列筛选规则往返与手工隐藏行隔离", verifyXlsxAutoFilterAndHiddenRowIsolation);
  it("R8-8: 原位 OLE 动态网格、实时公式联动、多工作表切换与双语支持", verifyInPlaceOleDynamicGridLiveEvalAndBilingual);
});
