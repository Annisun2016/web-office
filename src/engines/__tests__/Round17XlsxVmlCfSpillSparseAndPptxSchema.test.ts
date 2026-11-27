import { describe, expect, it } from "vitest";
import { resolveListValidationOptions } from "../EtCanvasRuntimeWidgets";
import { ensureWorksheetRuntimeObjects } from "../EtContextualTabActivator";
import {
  computeDynamicSpillProjectionMap,
  computeSpillProjectionForSheet,
  evaluateFormulaCellWithAst
} from "../EtFormulaEvaluator";
import { EtSharedStringsCodec } from "../EtSharedStringsCodec";
import type { EtWorksheetData } from "../EtSpreadsheetCanvas";
import {
  evaluateCellIsConditionalRule,
  type IEtExtendedConditionalRule,
  type XlsxCellIsOperator
} from "../EtXlsxValidationAndCfCodec";
import { exportWppSlidesToPptxBytes, importPptxBytesToWppSlides } from "../PptxCodec";
import type { WppSlideData } from "../WppPresentationCanvas";
import { exportEtSheetsToXlsxBytes, importXlsxBytesToEtSheets, importXlsxWorkbookFromBytes } from "../XlsxCodec";
import { decodeZipArchive, encodeZipStoreArchive } from "../ZipArchiveCodec";

const ALL_CELL_IS_OPS: readonly XlsxCellIsOperator[] = [
  "lessThan",
  "lessThanOrEqual",
  "greaterThan",
  "greaterThanOrEqual",
  "equal",
  "notEqual",
  "between",
  "notBetween"
];

function utf8Text(bytes: Uint8Array | undefined): string {
  return bytes ? new TextDecoder("utf-8").decode(bytes) : "";
}

async function rebuildZipRemovingSheetExtLst(rawBytes: Uint8Array, partPath: string, tagRegex: RegExp): Promise<Uint8Array> {
  const zipMap = await decodeZipArchive(rawBytes);
  const origXml = utf8Text(zipMap.get(partPath));
  const stripped = origXml.replace(tagRegex, "");
  zipMap.set(partPath, new TextEncoder().encode(stripped));
  return encodeZipStoreArchive(
    Array.from(zipMap.entries()).map(([fileName, content]) => ({ fileName, content }))
  );
}

async function verifyR17VmlCommentClosure(): Promise<void> {
  const sheet: EtWorksheetData = {
    sheetName: "批注VML",
    cells: { B3: "1200", D5: "完成" },
    styles: {},
    comments: { B3: "核对Q4预算", D5: "归档备注" }
  };
  const zipEntries = await decodeZipArchive(exportEtSheetsToXlsxBytes([sheet]));
  const ctXml = utf8Text(zipEntries.get("[Content_Types].xml"));
  const sheetXml = utf8Text(zipEntries.get("xl/worksheets/sheet1.xml"));
  const relsXml = utf8Text(zipEntries.get("xl/worksheets/_rels/sheet1.xml.rels"));
  const vmlXml = utf8Text(zipEntries.get("xl/drawings/vmlDrawing1.vml"));

  expect(ctXml).toContain('Extension="vml" ContentType="application/vnd.openxmlformats-officedocument.vmlDrawing"');
  expect(sheetXml).toContain('<legacyDrawing r:id="rIdVml1"/>');
  expect(relsXml).toContain('Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/vmlDrawing"');
  expect(relsXml).toContain('Target="../drawings/vmlDrawing1.vml"');
  expect(vmlXml).toContain('xmlns:v="urn:schemas-microsoft-com:vml"');
  expect(vmlXml).toContain('xmlns:o="urn:schemas-microsoft-com:office:office"');
  expect(vmlXml).toContain('xmlns:x="urn:schemas-microsoft-com:office:excel"');
  expect(vmlXml).toContain("<v:shapetype");
  expect(vmlXml).toContain('ObjectType="Note"');
  expect(vmlXml).toContain("<x:Row>2</x:Row><x:Column>1</x:Column>");
  expect(vmlXml).toContain("<x:Row>4</x:Row><x:Column>3</x:Column>");
}

async function verifyR17HyperlinkSchemeSanitizer(): Promise<void> {
  const baseBytes = exportEtSheetsToXlsxBytes([
    { sheetName: "Links", cells: { A1: "Safe", A2: "Mail", A3: "XSS" }, styles: {} },
    { sheetName: "TargetSheet", cells: { B2: "99" }, styles: {} }
  ]);
  const zipMap = await decodeZipArchive(baseBytes);
  const injectedRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com/report" TargetMode="External"/>` +
    `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="mailto:sec@office.cn" TargetMode="External"/>` +
    `<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="tel:+86108888" TargetMode="External"/>` +
    `<Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="javascript:alert(1)" TargetMode="External"/>` +
    `<Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="data:text/html,&lt;script&gt;" TargetMode="External"/>` +
    `<Relationship Id="rId6" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="vbscript:MsgBox(1)" TargetMode="External"/>` +
    `<Relationship Id="rId7" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="TargetSheet!B2" TargetMode="External"/>` +
    `</Relationships>`;
  const hlinksBlock = `<hyperlinks><hyperlink ref="A1" r:id="rId1"/><hyperlink ref="A2" r:id="rId2"/><hyperlink ref="A3" r:id="rId3"/><hyperlink ref="B1" r:id="rId4"/><hyperlink ref="B2" r:id="rId5"/><hyperlink ref="B3" r:id="rId6"/><hyperlink ref="C1" location="TargetSheet!A1"/><hyperlink ref="C2" r:id="rId7"/></hyperlinks>`;
  const origSheetXml = utf8Text(zipMap.get("xl/worksheets/sheet1.xml")).replace(/<extLst>[\s\S]*?<\/extLst>/gi, "");
  zipMap.set("xl/worksheets/sheet1.xml", new TextEncoder().encode(origSheetXml.replace("</worksheet>", `${hlinksBlock}</worksheet>`)));
  zipMap.set("xl/worksheets/_rels/sheet1.xml.rels", new TextEncoder().encode(injectedRels));

  const imported = await importXlsxBytesToEtSheets(
    encodeZipStoreArchive(Array.from(zipMap.entries()).map(([fileName, content]) => ({ fileName, content })))
  );
  expect(imported[0].hyperlinks).toEqual({
    A1: "https://example.com/report",
    A2: "mailto:sec@office.cn",
    A3: "tel:+86108888",
    C1: "#TargetSheet!A1",
    C2: "TargetSheet!B2"
  });
}

function verifyR17SstEntityAndOoxmlEscapeDecode(): void {
  const sst = new EtSharedStringsCodec();
  const rawXml = `<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<si><t>Line1&#10;Line2&#x09;&#x4E2D;&#x1F600;</t></si>` +
    `<si><t>Ooxml_x000A_Next_x005F_x000A_Literal</t></si>` +
    `<si><t>Bad&#xD800;And&#99999999;And&amp;#10;</t></si>` +
    `</sst>`;
  sst.decodeFromXml(rawXml);
  expect(sst.getStringByIndex(0)?.text).toBe("Line1\nLine2\t中😀");
  expect(sst.getStringByIndex(1)?.text).toBe("Ooxml\nNext_x000A_Literal");
  expect(sst.getStringByIndex(2)?.text).toBe("Bad&#xD800;And&#99999999;And&#10;");

  const reEncoded = sst.encodeToXml();
  expect(reEncoded).toContain("Line1\nLine2");
  expect(reEncoded.split("<si>")[1]).not.toContain("&amp;#10;");
}

async function verifyR17MultiSqrefAnd8CellIsOperators(): Promise<void> {
  const sheet: EtWorksheetData = { sheetName: "CF8Ops", cells: { B2: "50", D2: "75" }, styles: {} };
  const extRules = ensureWorksheetRuntimeObjects(sheet).conditionalRules as IEtExtendedConditionalRule[];
  ALL_CELL_IS_OPS.forEach((opName, idx) => {
    const isTwo = opName === "between" || opName === "notBetween";
    const extra = isTwo ? { threshold2: 80 + idx, formula2: String(80 + idx), useFormula2Tag: opName === "notBetween" } : {};
    for (const seg of ["B2:B50", "D2:D50"]) {
      extRules.push({
        id: `r_${idx}_${seg}`,
        range: seg,
        mode: opName.startsWith("less") ? "lessThan" : "greaterThan",
        cellIsOperator: opName,
        threshold: 20 + idx,
        ...extra,
        cfGroupKey: `grp_${idx}`,
        barColor: "#fecaca"
      });
    }
  });
  const pureBytes = await rebuildZipRemovingSheetExtLst(
    exportEtSheetsToXlsxBytes([sheet]),
    "xl/worksheets/sheet1.xml",
    /<extLst>[\s\S]*?<\/extLst>/gi
  );
  const imported = await importXlsxBytesToEtSheets(pureBytes);
  const impRules = (imported[0].runtimeObjects?.conditionalRules ?? []) as IEtExtendedConditionalRule[];
  expect(impRules.length).toBe(16);
  expect(impRules.filter((item) => item.range === "D2:D50").length).toBe(8);
  expect(impRules.map((item) => item.cellIsOperator).filter((_unusedItem, idx) => idx % 2 === 0)).toEqual(ALL_CELL_IS_OPS);
  const betweenRule = impRules.find((item) => item.cellIsOperator === "between" && item.range === "D2:D50")!;
  expect([betweenRule.threshold, betweenRule.threshold2]).toEqual([26, 86]);
  expect(evaluateCellIsConditionalRule(50, "between", 26, 86)).toBe(true);
  expect(evaluateCellIsConditionalRule(50, "notBetween", 26, 86)).toBe(false);
  expect(evaluateCellIsConditionalRule(20, "lessThanOrEqual", 20)).toBe(true);
  expect(evaluateCellIsConditionalRule(20, "greaterThanOrEqual", 20)).toBe(true);
  expect(evaluateCellIsConditionalRule(20, "equal", 20)).toBe(true);
  expect(evaluateCellIsConditionalRule(21, "notEqual", 20)).toBe(true);
}

async function verifyR17CascadingListValidationRoundTrip(): Promise<void> {
  const rawDvXml = `<dataValidations count="5">` +
    `<dataValidation type="list" allowBlank="1" sqref="E1"><formula1>&quot;A,B,C&quot;</formula1></dataValidation>` +
    `<dataValidation type="list" allowBlank="1" sqref="E2"><formula1>OFFSET($A$1,0,0,3,1)</formula1></dataValidation>` +
    `<dataValidation type="list" allowBlank="1" sqref="E3"><formula1>IF(D1=&quot;华东&quot;,B1:B3,C1:C2)</formula1></dataValidation>` +
    `<dataValidation type="list" allowBlank="1" sqref="E4"><formula1>INDIRECT($D$2)</formula1></dataValidation>` +
    `<dataValidation type="list" allowBlank="1" sqref="E5"><formula1>DeptList</formula1></dataValidation>` +
    `</dataValidations>`;
  const seedSheet: EtWorksheetData = {
    sheetName: "CascadeDV",
    cells: { A1: "研发", A2: "产品", A3: "设计", B1: "上海", B2: "杭州", B3: "南京", C1: "北京", C2: "天津", D1: "华东", D2: "C1:C2" },
    styles: {}
  };
  const zipMap = await decodeZipArchive(exportEtSheetsToXlsxBytes([seedSheet], { DeptList: "=CascadeDV!$A$1:$A$2" }));
  const cleanXml = utf8Text(zipMap.get("xl/worksheets/sheet1.xml"))
    .replace(/<extLst>[\s\S]*?<\/extLst>/gi, "")
    .replace("</worksheet>", `${rawDvXml}</worksheet>`);
  zipMap.set("xl/worksheets/sheet1.xml", new TextEncoder().encode(cleanXml));
  const wb = await importXlsxWorkbookFromBytes(
    encodeZipStoreArchive(Array.from(zipMap.entries()).map(([fileName, content]) => ({ fileName, content })))
  );
  const impSheet = wb.sheets[0];
  const rules = impSheet.runtimeObjects!.validationRules;
  expect([rules.E1.formula1, rules.E2.formula1, rules.E5.formula1]).toEqual(["A,B,C", "=OFFSET($A$1,0,0,3,1)", "=DeptList"]);
  const reExportZip = await decodeZipArchive(exportEtSheetsToXlsxBytes([impSheet], wb.definedNames));
  const reSheetXml = utf8Text(reExportZip.get("xl/worksheets/sheet1.xml"));
  expect(reSheetXml).toContain("<formula1>&quot;A,B,C&quot;</formula1>");
  expect(reSheetXml).toContain("<formula1>OFFSET($A$1,0,0,3,1)</formula1>");
  expect(reSheetXml).toContain("<formula1>IF(D1=&quot;华东&quot;,B1:B3,C1:C2)</formula1>");
  expect(reSheetXml).toContain("<formula1>INDIRECT($D$2)</formula1>");
  expect(reSheetXml).toContain("<formula1>DeptList</formula1>");

  const sheetsMap = { CascadeDV: impSheet.cells };
  expect(resolveListValidationOptions(rules.E2.formula1, impSheet, sheetsMap, wb.definedNames)).toEqual(["研发", "产品", "设计"]);
  expect(resolveListValidationOptions(rules.E3.formula1, impSheet, sheetsMap, wb.definedNames)).toEqual(["上海", "杭州", "南京"]);
  expect(resolveListValidationOptions(rules.E4.formula1, impSheet, sheetsMap, wb.definedNames)).toEqual(["北京", "天津"]);
  expect(resolveListValidationOptions(rules.E5.formula1, impSheet, sheetsMap, wb.definedNames)).toEqual(["研发", "产品"]);
}

function verifyR17SparseMillionCellPruning(): void {
  const dataCells: Record<string, string> = {
    A1: "15",
    M50000: "25",
    XFD1048576: "60",
    B10: "华东",
    C10: "88"
  };
  const calcCells: Record<string, string> = {
    A1: "15",
    M50000: "25",
    B10: "华东",
    C10: "88",
    AA1: "=SUM(Data!A1:XFD1048576)",
    AA2: "=COUNTA(A1:Z1000000)",
    AA3: "=COUNTBLANK(A1:Z1000000)",
    AA4: '=COUNTIF(A1:Z1000000, ">20")',
    AA5: '=SUMIF(B1:B1048576, "华东", C1:C1048576)',
    AA6: '=VLOOKUP("华东", B1:C1048576, 2, FALSE)'
  };
  const allSheets = { Data: dataCells, Calc: calcCells };
  const startMs = performance.now();
  expect(evaluateFormulaCellWithAst("AA1", calcCells, false, 0, allSheets)).toBe("188");
  expect(evaluateFormulaCellWithAst("AA2", calcCells, false, 0, allSheets)).toBe("4");
  expect(evaluateFormulaCellWithAst("AA3", calcCells, false, 0, allSheets)).toBe(String(26 * 1_000_000 - 4));
  expect(evaluateFormulaCellWithAst("AA4", calcCells, false, 0, allSheets)).toBe("2");
  expect(evaluateFormulaCellWithAst("AA5", calcCells, false, 0, allSheets)).toBe("88");
  expect(evaluateFormulaCellWithAst("AA6", calcCells, false, 0, allSheets)).toBe("88");
  expect(performance.now() - startMs).toBeLessThan(1500);
}

function verifyR17LazyBranchShortCircuit(): void {
  const cells: Record<string, string> = {
    B1: "=B1",
    A1: "=IF(TRUE, 100, B1)",
    A2: "=IF(FALSE, B1, 200)",
    A3: "=IFS(FALSE, B1, TRUE, 300, TRUE, B1)",
    A4: '=SWITCH("k2", "k1", B1, "k2", 400, B1)',
    A5: "=CHOOSE(2, B1, 500, B1)",
    A6: "=IFERROR(100, B1)",
    A7: "=IFNA(100, B1)",
    A8: "=IFNA(1/0, B1)",
    A9: "=IFERROR(A9, 999)"
  };
  expect(evaluateFormulaCellWithAst("A1", cells)).toBe("100");
  expect(evaluateFormulaCellWithAst("A2", cells)).toBe("200");
  expect(evaluateFormulaCellWithAst("A3", cells)).toBe("300");
  expect(evaluateFormulaCellWithAst("A4", cells)).toBe("400");
  expect(evaluateFormulaCellWithAst("A5", cells)).toBe("500");
  expect(evaluateFormulaCellWithAst("A6", cells)).toBe("100");
  expect(evaluateFormulaCellWithAst("A7", cells)).toBe("100");
  expect(evaluateFormulaCellWithAst("A8", cells)).toBe("#DIV/0!");
  expect(evaluateFormulaCellWithAst("A9", cells)).toBe("#CIRCULAR!");
}

function verifyR17DynamicSpillEngineClosure(): void {
  const cells: Record<string, string> = {
    A1: "=SEQUENCE(SpanCount, 1)",
    B1: "=A2*10",
    B2: "=SUM(A1:A3)",
    B3: "=SUM(A1#)",
    C1: "42",
    C2: "=C1#",
    D1: "=10+20",
    D2: "=D1#",
    E1: "=SEQUENCE(3, 1)",
    E2: "Blocker",
    E3: "=E1#",
    A1048575: "=SEQUENCE(4, 1)",
    XFD1: "=SEQUENCE(1, 2)"
  };
  const definedNames = { SpanCount: "=3" };
  const sheetsMap = { Sheet1: cells };
  const proj = computeSpillProjectionForSheet(cells, "Sheet1", sheetsMap, definedNames, { currentSheetName: "Sheet1" });
  expect(proj.displayMap.A2).toBe("2");
  expect(evaluateFormulaCellWithAst("B1", cells, false, 0, sheetsMap, definedNames)).toBe("20");
  expect(evaluateFormulaCellWithAst("B2", cells, false, 0, sheetsMap, definedNames)).toBe("6");
  expect(evaluateFormulaCellWithAst("B3", cells, false, 0, sheetsMap, definedNames)).toBe("6");
  expect(evaluateFormulaCellWithAst("C2", cells, false, 0, sheetsMap, definedNames)).toBe("#REF!");
  expect(evaluateFormulaCellWithAst("D2", cells, false, 0, sheetsMap, definedNames)).toBe("#REF!");
  expect(evaluateFormulaCellWithAst("E1", cells, false, 0, sheetsMap, definedNames)).toBe("#SPILL!");
  expect(evaluateFormulaCellWithAst("E3", cells, false, 0, sheetsMap, definedNames)).toBe("#SPILL!");
  expect(evaluateFormulaCellWithAst("A1048575", cells, false, 0, sheetsMap, definedNames)).toBe("#SPILL!");
  expect(evaluateFormulaCellWithAst("XFD1", cells, false, 0, sheetsMap, definedNames)).toBe("#SPILL!");
}

async function verifyR17XlsxSpillCacheExportAndRoundTrip(): Promise<void> {
  const sheet: EtWorksheetData = {
    sheetName: "SpillExport",
    cells: { A1: "=SEQUENCE(3, 1, 10, 5)", C1: "=SEQUENCE(2, 1)", C2: "KeepMe" },
    styles: {}
  };
  const xlsxBytes = exportEtSheetsToXlsxBytes([sheet]);
  const zipEntries = await decodeZipArchive(xlsxBytes);
  const sheetXml = utf8Text(zipEntries.get("xl/worksheets/sheet1.xml"));
  expect(sheetXml).toContain('<c r="A1"><f>SEQUENCE(3, 1, 10, 5)</f><v>10</v></c>');
  expect(sheetXml).toContain('<c r="A2"><v>15</v></c>');
  expect(sheetXml).toContain('<c r="A3"><v>20</v></c>');
  expect(sheetXml).toContain('<c r="C1" t="e"><f>SEQUENCE(2, 1)</f><v>#SPILL!</v></c>');

  const imported = await importXlsxBytesToEtSheets(xlsxBytes);
  expect(imported[0].cells.A1).toBe("=SEQUENCE(3, 1, 10, 5)");
  expect(imported[0].cells.A2).toBeUndefined();
  expect(imported[0].cells.C2).toBe("KeepMe");
  const spillAfter = computeDynamicSpillProjectionMap(imported[0].cells);
  expect([spillAfter.A1, spillAfter.A2, spillAfter.A3]).toEqual(["10", "15", "20"]);
}

async function verifyR17PptxCommentAuthorsOrderAndEntities(): Promise<void> {
  const slide: WppSlideData = {
    slideId: "s1",
    headline: "Q4 Review",
    subtitle: "",
    bullets: ["Revenue"],
    speakerNotes: "",
    hasTextShadow: true,
    highlightHex: "#fef08a",
    textColor: "#1e293b",
    fontFamily: "Arial",
    comments: [
      { id: "c1", author: "Alice Chen", text: "Check margin", createdAt: "2026-11-25" },
      { id: "c2", author: "张伟", text: "Approved", createdAt: "09:30" },
      { id: "c3", author: "Alice Chen", text: "Follow up", createdAt: "2026-11-25T08:00:00.000Z" }
    ]
  };
  const zipMap = await decodeZipArchive(exportWppSlidesToPptxBytes([slide]));
  const ctXml = utf8Text(zipMap.get("[Content_Types].xml"));
  const presRelsXml = utf8Text(zipMap.get("ppt/_rels/presentation.xml.rels"));
  const authorsXml = utf8Text(zipMap.get("ppt/commentAuthors.xml"));
  const cmt1Xml = utf8Text(zipMap.get("ppt/comments/comment1.xml"));
  const slide1Xml = utf8Text(zipMap.get("ppt/slides/slide1.xml"));

  expect(ctXml).toContain("application/vnd.openxmlformats-officedocument.presentationml.commentAuthors+xml");
  expect(presRelsXml).toContain('Target="commentAuthors.xml"');
  expect(authorsXml).toContain('id="0" name="Alice Chen" initials="AC" lastIdx="3"');
  expect(authorsXml).toContain('id="1" name="张伟"');
  expect(cmt1Xml).toContain('authorId="0" dt="2026-11-25T00:00:00.000Z"');
  expect(cmt1Xml).toContain('authorId="1" dt="2026-11-25T09:30:00.000Z"');
  expect(slide1Xml.indexOf("<a:highlight>")).toBeGreaterThan(slide1Xml.indexOf("<a:effectLst>"));

  const entitySlideXml = slide1Xml.replace("Q4 Review", "It&apos;s &#65;&#x4E2D;Review").replace(/<p:extLst>[\s\S]*?<\/p:extLst>/gi, "");
  zipMap.set("ppt/slides/slide1.xml", new TextEncoder().encode(entitySlideXml));
  const reImported = await importPptxBytesToWppSlides(
    encodeZipStoreArchive(Array.from(zipMap.entries()).map(([fileName, content]) => ({ fileName, content })))
  );
  expect(reImported[0].headline).toBe("It's A中Review");
  expect(reImported[0].comments?.map((cm) => cm.author)).toEqual(["Alice Chen", "张伟", "Alice Chen"]);
}

describe("Round 17 Worker 2B-2: XLSX VML/CF/DV/Spill/Sparse & PPTX Schema Closure", () => {
  it("R17-19a: exports paired vmlDrawing.vml, legacyDrawing, rels, and Content_Types for comments", () => verifyR17VmlCommentClosure());
  it("R17-19b: filters dangerous pseudo-protocol hyperlinks while keeping safe schemes and sheet refs", () => verifyR17HyperlinkSchemeSanitizer());
  it("R17-19c: decodes decimal/hex character entities and OOXML _xHHHH_ in SST safely", () => verifyR17SstEntityAndOoxmlEscapeDecode());
  it("R17-20a: round-trips multi-segment sqref conditional formatting and all 8 cellIs operators", () => verifyR17MultiSqrefAnd8CellIsOperators());
  it("R17-20b: round-trips comma-containing formula list validations and evaluates cascading options", () => verifyR17CascadingListValidationRoundTrip());
  it("R17-21a: evaluates full-sheet million-cell ranges via O(K) sparse pruning in milliseconds", () => verifyR17SparseMillionCellPruning());
  it("R17-21b: evaluates IF/IFS/SWITCH/CHOOSE/IFERROR/IFNA lazily without unvisited #CIRCULAR!", () => verifyR17LazyBranchShortCircuit());
  it("R17-22a: resolves downstream spill cell refs, A1# blocked/scalar semantics, and bounds #SPILL!", () => verifyR17DynamicSpillEngineClosure());
  it("R17-22b: exports cached values for valid dynamic spill sub-cells to XLSX with lossless round-trip", () => verifyR17XlsxSpillCacheExportAndRoundTrip());
  it("R17-23: closes PPTX commentAuthors.xml + ISO-8601 dt + DrawingML <a:rPr> order + XML entities", () => verifyR17PptxCommentAuthorsOrderAndEntities());
});
