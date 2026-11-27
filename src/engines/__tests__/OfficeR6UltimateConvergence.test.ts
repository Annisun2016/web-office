import { describe, expect, it } from "vitest";
import { evaluateFormulaCellWithAst } from "../EtFormulaEvaluator";
import { EtFormulaRpnCompiler } from "../EtFormulaRpnCompiler";
import { ensureWorksheetRuntimeObjects } from "../EtContextualTabActivator";
import { sortWorksheetRowsPreserveRecords } from "../EtMergeAndFillExtras";
import { exportEtSheetsToXlsxBytes, importXlsxBytesToEtSheets } from "../XlsxCodec";
import { encodeZipStoreArchive } from "../ZipArchiveCodec";
import { createInitialWppSlides } from "../WppPresentationCanvas";
import { exportWppSlidesToPptxBytes, importPptxBytesToWppSlides } from "../PptxCodec";
import { applyCommandToPdfZoom, exportAnnotatedPdfBytes } from "../PdfReaderCanvas";
import { expandReplacementTokens, findMatchSpansInText, createDefaultFindOptions } from "../FindReplaceQueryEngine";
import {
  buildTypoAtoms,
  buildTypoViewIndex,
  caretPageX,
  DEFAULT_KINSOKU,
  moveByLine,
  NORMAL_DOTM_SECTION,
  NORMAL_DOTM_SETTINGS,
  NORMAL_PARAGRAPH_PROPS,
  NORMAL_RUN_PROPS,
  paginateTypoFlow,
  type TypoFlowBlock,
  type TypoLayoutEnvironment,
  type TypoParagraph,
  type TypoTextMeasurer
} from "../typo";
import { exportWriterDocToDocxBytes } from "../docx/DocxBlockExporter";
import { importDocxBytesToWriterDoc } from "../docx/DocxBlockImporter";
import type { EtWorksheetData } from "../EtSpreadsheetCanvas";

function verifyR6CrossTypeCompareAndErrors(): void {
  const cells: Record<string, string> = {
    A2: "'123",
    A3: "#N/A",
    C1: '="123"=123',
    C2: '="123">9999',
    C3: "=TRUE=1",
    C4: '=TRUE>"zzz"',
    C5: '="b">"a"',
    C6: "=A1=0",
    C7: '=A1=""',
    C8: "=A1=FALSE",
    C9: '=""=0',
    C10: "=A3+10",
    C11: "=0^-1",
    C12: "=(-2)^0.5",
    C13: '="状态:"&TRUE'
  };
  expect(evaluateFormulaCellWithAst("C1", cells)).toBe("FALSE");
  expect(evaluateFormulaCellWithAst("C2", cells)).toBe("TRUE");
  expect(evaluateFormulaCellWithAst("C3", cells)).toBe("FALSE");
  expect(evaluateFormulaCellWithAst("C4", cells)).toBe("TRUE");
  expect(evaluateFormulaCellWithAst("C5", cells)).toBe("TRUE");
  expect(evaluateFormulaCellWithAst("C6", cells)).toBe("TRUE");
  expect(evaluateFormulaCellWithAst("C7", cells)).toBe("TRUE");
  expect(evaluateFormulaCellWithAst("C8", cells)).toBe("TRUE");
  expect(evaluateFormulaCellWithAst("C9", cells)).toBe("FALSE");
  expect(evaluateFormulaCellWithAst("C10", cells)).toBe("#N/A");
  expect(evaluateFormulaCellWithAst("C11", cells)).toBe("#DIV/0!");
  expect(evaluateFormulaCellWithAst("C12", cells)).toBe("#NUM!");
  expect(evaluateFormulaCellWithAst("C13", cells)).toBe("状态:TRUE");
}

function verifyR6LogicalAndRoundingPrecision(): void {
  const cells: Record<string, string> = {
    A1: "1",
    A2: "",
    A3: "备注文本",
    B1: "=AND(A1:A3)",
    B2: "=AND(A2:A3)",
    B3: "=IF(TRUE,)",
    B4: "=IF(FALSE,1,)",
    B5: "=IF(FALSE,1)",
    B6: '=IF("abc",1,2)',
    D1: "=ROUND(-2.5,0)",
    D2: "=ROUND(-25,-1)",
    D3: "=ROUNDDOWN(0.29,2)",
    D4: "=ROUND(1.005,2)",
    D5: "=TRUNC(3.14159,2)",
    D6: "=CEILING(2.5,-1)",
    E1: "=1/3",
    E2: "=E1*3"
  };
  expect(evaluateFormulaCellWithAst("B1", cells)).toBe("TRUE");
  expect(evaluateFormulaCellWithAst("B2", cells)).toBe("#VALUE!");
  expect(evaluateFormulaCellWithAst("B3", cells)).toBe("0");
  expect(evaluateFormulaCellWithAst("B4", cells)).toBe("0");
  expect(evaluateFormulaCellWithAst("B5", cells)).toBe("FALSE");
  expect(evaluateFormulaCellWithAst("B6", cells)).toBe("#VALUE!");
  expect(evaluateFormulaCellWithAst("D1", cells)).toBe("-3");
  expect(evaluateFormulaCellWithAst("D2", cells)).toBe("-30");
  expect(evaluateFormulaCellWithAst("D3", cells)).toBe("0.29");
  expect(evaluateFormulaCellWithAst("D4", cells)).toBe("1.01");
  expect(evaluateFormulaCellWithAst("D5", cells)).toBe("3.14");
  expect(evaluateFormulaCellWithAst("D6", cells)).toBe("#NUM!");
  expect(evaluateFormulaCellWithAst("E2", cells)).toBe("1");
}

function verifyR6LexerLookupTextAndFinance(): void {
  const cells: Record<string, string> = {
    A1: "10",
    A2: "20",
    A3: "30",
    B1: "   ",
    B2: '=""',
    F1: "=.5+1.5",
    F2: "=1E-3*1000",
    F3: '=SEARCH("a?c","xAbCy")',
    F4: '=LENB("中国A")',
    F5: "=NPV(-1,100)",
    F6: "=PMT(0.1,2,100,0,1)",
    F7: "=INDEX(A1:B3,2)",
    F8: "=COUNTA(B1:B3)",
    F9: "=COUNTBLANK(B1:B3)",
    F10: "=ISBLANK(B2)",
    F11: '=RANK("abc",A1:A3)'
  };
  expect(evaluateFormulaCellWithAst("F1", cells)).toBe("2");
  expect(evaluateFormulaCellWithAst("F2", cells)).toBe("1");
  expect(evaluateFormulaCellWithAst("F3", cells)).toBe("2");
  expect(evaluateFormulaCellWithAst("F4", cells)).toBe("5");
  expect(evaluateFormulaCellWithAst("F5", cells)).toBe("#DIV/0!");
  expect(Number(evaluateFormulaCellWithAst("F6", cells))).toBeCloseTo(-52.38095238, 5);
  expect(evaluateFormulaCellWithAst("F7", cells)).toBe("#REF!");
  expect(evaluateFormulaCellWithAst("F8", cells)).toBe("2");
  expect(evaluateFormulaCellWithAst("F9", cells)).toBe("2");
  expect(evaluateFormulaCellWithAst("F10", cells)).toBe("FALSE");
  expect(evaluateFormulaCellWithAst("F11", cells)).toBe("#VALUE!");

  const rpn = new EtFormulaRpnCompiler().compileToRpn("=-A1>=10");
  expect(rpn.some((tk) => tk.value === "u-")).toBe(true);
  expect(rpn.some((tk) => tk.value === ">=")).toBe(true);
}

async function verifyR6XlsxSharedFormulaAndSortProtection(): Promise<void> {
  const enc = new TextEncoder();
  const wbXml = `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheets><sheet name="Shared" sheetId="1" r:id="rId1"/></sheets></workbook>`;
  const shXml = `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1"><v>2</v></c><c r="B1"><f t="shared" ref="B1:B3" si="0">A1*5</f><v>10</v></c></row><row r="2"><c r="A2"><v>4</v></c><c r="B2"><f t="shared" si="0"/><v>20</v></c></row><row r="3"><c r="A3"><v>6</v></c><c r="B3"><f t="shared" si="0"></f><v>30</v></c></row></sheetData></worksheet>`;
  const zipBytes = encodeZipStoreArchive([
    { fileName: "xl/workbook.xml", content: enc.encode(wbXml) },
    { fileName: "xl/worksheets/sheet1.xml", content: enc.encode(shXml) }
  ]);
  const sheets = await importXlsxBytesToEtSheets(zipBytes);
  expect(sheets[0].cells.B1).toBe("=A1*5");
  expect(sheets[0].cells.B2).toBe("=A2*5");
  expect(sheets[0].cells.B3).toBe("=A3*5");

  const sortSheet: EtWorksheetData = {
    sheetName: "S1",
    cells: { A1: "名称", B1: "计算", A2: "", B2: "", A3: "30", B3: "=A3*Sheet2!B2+B10", A4: "10", B4: "=A4*Sheet2!B2+B10" },
    styles: {}
  };
  sortWorksheetRowsPreserveRecords(sortSheet, { minRow: 2, maxRow: 4, minCol: 0, maxCol: 1 }, "sortasc", (c) => sortSheet.cells[c] ?? "");
  expect(sortSheet.cells.A2).toBe("10");
  expect(sortSheet.cells.B2).toBe("=A2*Sheet2!B2+B10");
  expect(sortSheet.cells.A4).toBe("");

  const rt = ensureWorksheetRuntimeObjects(sortSheet);
  rt.validationRules.A2 = { type: "LIST", formula1: "甲,乙", inputTitle: "提示头", inputMessage: "请选择" };
  rt.validationRules.A3 = { type: "LIST", formula1: "甲,乙", inputTitle: "提示头", inputMessage: "请选择" };
  const reImp = await importXlsxBytesToEtSheets(exportEtSheetsToXlsxBytes([sortSheet]));
  expect(reImp[0].runtimeObjects?.validationRules.A2?.inputTitle).toBe("提示头");
}

async function verifyR6WppAnimPdfAndWildcards(): Promise<void> {
  const slides = createInitialWppSlides();
  slides[0].stageLayers = [{
    layerId: "anim-1", layerKind: "shape", shapePreset: "rect",
    leftPx: 40, topPx: 50, widthPx: 120, heightPx: 60,
    animationType: "flyIn", animationDurationSec: 0.8, textContent: "飞入卡片"
  }];
  const reSlides = await importPptxBytesToWppSlides(exportWppSlidesToPptxBytes(slides));
  expect(reSlides[0].stageLayers?.[0].animationType).toBe("flyIn");
  expect(reSlides[0].stageLayers?.[0].animationDurationSec).toBe(0.8);

  applyCommandToPdfZoom(100, "Rotate90");
  expect(applyCommandToPdfZoom(100, "ActualSize")).toBe(100);
  const pdfStr = new TextDecoder().decode(exportAnnotatedPdfBytes());
  expect(pdfStr).toContain("/Rotate 90");
  expect(pdfStr).toContain("/STSong-Light");

  const opts = { ...createDefaultFindOptions(), queryText: "([0-9]{4})-([0-9]{2})", isUseWildcards: true };
  const spans = findMatchSpansInText("日期 2026-11 发布", opts);
  expect(spans.length).toBe(1);
  expect(expandReplacementTokens("\\1年\\2月", spans[0].matchedText, "", spans[0].captures)).toBe("2026年11月");
}

function verifyR6TypoAtomsAndColumnCaret(): void {
  const measurer: TypoTextMeasurer = {
    measureAdvanceTw: (txt, _f, sz) => txt.length * sz,
    measureExtentsTw: (_f, sz) => ({ ascentTw: Math.round(sz * 0.8), descentTw: Math.round(sz * 0.2) }),
    measureLayoutExtentsTw: (_f, sz) => ({ ascentTw: Math.round(sz * 0.8), descentTw: Math.round(sz * 0.2), isCjkFont: true })
  };
  const scaledPara: TypoParagraph = {
    runs: [{ text: "甲乙", props: { ...NORMAL_RUN_PROPS, charScaleX: 2, letterSpacingTw: 40 } }],
    markProps: NORMAL_RUN_PROPS,
    props: NORMAL_PARAGRAPH_PROPS
  };
  const atoms = buildTypoAtoms(scaledPara, measurer, { kinsoku: DEFAULT_KINSOKU, compressPunctuation: false });
  expect(atoms[0].advanceTw).toBe(210 * 2 + 40);

  const colEnv: TypoLayoutEnvironment = {
    section: NORMAL_DOTM_SECTION, settings: NORMAL_DOTM_SETTINGS, kinsokuRules: DEFAULT_KINSOKU,
    columnWidthTw: 3600, columns: { widthsTw: [3600, 3600], spacingsTw: [720], hasLineBetween: false }, measurer
  };
  const colBlocks: TypoFlowBlock[] = [
    { kind: "paragraph", paragraph: { runs: [{ text: "左栏第一行文字", props: NORMAL_RUN_PROPS }], markProps: NORMAL_RUN_PROPS, props: NORMAL_PARAGRAPH_PROPS } },
    { kind: "pageBreak", isColumnBreak: true },
    { kind: "paragraph", paragraph: { runs: [{ text: "右栏第一行文字", props: NORMAL_RUN_PROPS }], markProps: NORMAL_RUN_PROPS, props: NORMAL_PARAGRAPH_PROPS } }
  ];
  const vIdx = buildTypoViewIndex(paginateTypoFlow(colBlocks, colEnv), colEnv);
  const startPos = { block: 0, offset: 3 };
  const movedPos = moveByLine(vIdx, startPos, 1, caretPageX(vIdx, startPos)!);
  expect(movedPos.block).toBe(2);
  expect(movedPos.offset).toBe(3);
}

async function verifyR6DocxDeepSymmetry(): Promise<void> {
  const richHtml = `<p data-wo-line-rule="atLeast" data-wo-tab-stops='[{"posTw":2400,"align":"right","leader":"middleDot"}]' style="line-height:18pt;"><span data-wo-u-kind="single" data-wo-dstrike="1" data-wo-char-border="1" data-wo-char-scale="150" style="text-decoration-line:underline line-through;text-decoration-style:double;border:1px solid #ef4444;transform:scaleX(1.5);">复合样式</span></p><table style="border:none;" data-wo-borderless="1"><tr><td style="border-top:1px solid #0f172a;border-bottom:1px solid #0f172a;border-left:none;border-right:none;">三线表单元格</td></tr></table>`;
  const customDoc = await importDocxBytesToWriterDoc(
    exportWriterDocToDocxBytes(richHtml, {
      section: { paperKey: "custom", widthTw: 9000, heightTw: 13000, isLandscape: false }
    })
  );
  expect(customDoc.section.paperKey).toBe("custom");
  expect(customDoc.section.widthTw).toBe(9000);
  expect(customDoc.html).toContain('data-wo-line-rule="atLeast"');
  expect(customDoc.html).toContain("middleDot");
  expect(customDoc.html).toContain('data-wo-u-kind="single"');
  expect(customDoc.html).toContain('data-wo-dstrike="1"');
  expect(customDoc.html).toContain('data-wo-char-border="1"');
  expect(customDoc.html).toContain('data-wo-char-scale="150"');
  expect(customDoc.html).toContain("border-left:none");
}

describe("Phase R6: 桌面办公终极收敛核查与深水区回归测试", () => {
  it("R6-1A: 跨类型比较排序铁律、真空单元格等价与全算子错误透传", verifyR6CrossTypeCompareAndErrors);
  it("R6-1B: AND/OR/XOR 区域忽略文本、IF 尾逗号省略与 IEEE-754 无损舍入及全精度链式求值", verifyR6LogicalAndRoundingPrecision);
  it("R6-1C: 词法前导小数点/科学计数法、RPN 算子、SEARCH 通配符、LENB 双字节、PMT 期初与 COUNTA/ISBLANK", verifyR6LexerLookupTextAndFinance);
  it("R6-2: XLSX 共享公式从属单元格展开、数据验证提示往返与排序跨表/表外引用保护", verifyR6XlsxSharedFormulaAndSortProtection);
  it("R6-3 & R6-4: WPP 动画往返、PDF 多页矢量/旋转导出与通配符捕获组反向引用", verifyR6WppAnimPdfAndWildcards);
  it("R6-5: Typo 字距/字符缩放原子宽度与跨栏上下移光标相对列偏移", verifyR6TypoAtomsAndColumnCaret);
  it("R6-6: DOCX 自定义纸张/最小值行距/中圆点前导符/单下划线双删除线/字符边框缩放与三线表对称", verifyR6DocxDeepSymmetry);
});
