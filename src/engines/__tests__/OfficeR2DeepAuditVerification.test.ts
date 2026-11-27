import { describe, expect, it } from "vitest";
import { decodeZipArchive } from "../ZipArchiveCodec";
import { ymdToExcelSerial1900 } from "../EtCellInputAndDateSystem";
import {
  evaluateFormulaCellWithAst,
  formatEtCellDisplayByNumFmt
} from "../EtFormulaEvaluator";
import { computeContiguousDataRegion } from "../EtSelectionAndKeyNavEngine";
import {
  applyCommandToEtSpreadsheet,
  createInitialEtState,
  getActiveWorksheet,
  setFocusedEtFloatingObjectKind
} from "../EtSpreadsheetCanvas";
import {
  copyOrCutSelectionToBuffer,
  getActiveClipboardAnts,
  pasteClipboardIntoSheet
} from "../EtWorksheetActions";
import { executeFourWaySmartAutoFillHandle } from "../EtMergeAndFillExtras";
import { exportEtSheetsToXlsxBytes, importXlsxBytesToEtSheets } from "../XlsxCodec";
import { exportWriterDocToDocxBytes, importDocxBytesToWriterDoc } from "../DocxCodec";
import { exportWppSlidesToPptxBytes, importPptxBytesToWppSlides } from "../PptxCodec";
import { applyCommandToWppSlides, createInitialWppSlides } from "../WppPresentationCanvas";

const SAMPLE_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

describe("R2-1: 1900 日期序列号与身份证长数字精度", () => {
  it("验证 YEAR/MONTH/DAY/DATEDIF 与 18 位身份证性别提取", () => {
    const state = createInitialEtState();
    const financeSheet = state.sheets[1];
    expect(evaluateFormulaCellWithAst("D6", financeSheet.cells)).toBe("男");
    const c6Raw = evaluateFormulaCellWithAst("C6", financeSheet.cells);
    expect(formatEtCellDisplayByNumFmt(c6Raw, financeSheet.styles.C6?.numFmt).formattedText).toBe("1995-08-16");

    const serial2026Jan2 = String(ymdToExcelSerial1900(2026, 1, 2));
    const cells: Record<string, string> = {
      A1: serial2026Jan2,
      A2: "60",
      B1: "=YEAR(A1)",
      B2: "=MONTH(A1)",
      B3: "=DAY(A1)",
      B4: "=YEAR(A2)&\"-\"&MONTH(A2)&\"-\"&DAY(A2)",
      B5: '=DATEDIF(DATEVALUE("2000-01-01"),DATE(2026,1,2),"y")'
    };
    expect(evaluateFormulaCellWithAst("B1", cells)).toBe("2026");
    expect(evaluateFormulaCellWithAst("B2", cells)).toBe("1");
    expect(evaluateFormulaCellWithAst("B3", cells)).toBe("2");
    expect(evaluateFormulaCellWithAst("B4", cells)).toBe("1900-2-29");
    expect(evaluateFormulaCellWithAst("B5", cells)).toBe("26");
  });
});

describe("R2-2: ET 选区剪切蚂蚁线、四向填充与浮动对象隔离", () => {
  it("验证连续数据区探测、Ctrl+X 延迟搬移、等差填充柄与浮动对象样式隔离", () => {
    const state = createInitialEtState();
    const sheet = getActiveWorksheet(state);
    expect(computeContiguousDataRegion(sheet, 2, 1)).toEqual({ minRow: 1, maxRow: 7, minCol: 0, maxCol: 4 });

    copyOrCutSelectionToBuffer(sheet, 2, 2, 0, 1, true, {});
    expect(getActiveClipboardAnts()?.isCut).toBe(true);
    expect(sheet.cells.A2).toBe("华东");
    pasteClipboardIntoSheet(sheet, "G10", "all", false, state.sheets);
    expect(getActiveClipboardAnts()).toBeNull();
    expect(sheet.cells.A2).toBeUndefined();
    expect(sheet.cells.G10).toBe("华东");

    sheet.cells.J5 = "10";
    sheet.cells.K5 = "20";
    executeFourWaySmartAutoFillHandle(sheet, { minRow: 5, maxRow: 5, minCol: 9, maxCol: 10 }, { minRow: 5, maxRow: 5, minCol: 9, maxCol: 12 });
    expect(sheet.cells.L5).toBe("30");
    expect(sheet.cells.M5).toBe("40");

    applyCommandToEtSpreadsheet(state, "InsertTextBox", "备注框");
    state.selectedCoord = "B2";
    state.selectionEndCoord = "B2";
    setFocusedEtFloatingObjectKind("textbox");
    applyCommandToEtSpreadsheet(state, "FontColor", "#dc2626");
    applyCommandToEtSpreadsheet(state, "AlignCenter");
    expect(sheet.styles.B2?.color).toBeUndefined();
    expect(sheet.runtimeObjects?.floatingObjects.slice(-1)[0]?.textColor).toBe("#dc2626");
    expect(sheet.runtimeObjects?.floatingObjects.slice(-1)[0]?.align).toBe("center");
    setFocusedEtFloatingObjectKind(null);
  });
});

describe("R2-3: 标准 OOXML XLSX 批注、超链接、标签色与冻结往返", () => {
  it("验证标准 xl/comments1.xml 与 rels 导出导入", async () => {
    const state = createInitialEtState();
    const sheet = getActiveWorksheet(state);
    sheet.comments = { B3: "华南核查批注" };
    sheet.hyperlinks = { C3: "https://example.com" };
    sheet.tabColor = "#ef4444";
    sheet.freezeMode = "both";
    sheet.frozenRows = 2;
    sheet.frozenCols = 1;
    const xlsxBytes = exportEtSheetsToXlsxBytes([sheet]);
    const zipMap = await decodeZipArchive(xlsxBytes);
    expect(zipMap.has("xl/comments1.xml")).toBe(true);
    expect(zipMap.has("xl/worksheets/_rels/sheet1.xml.rels")).toBe(true);
    const restoredSheets = await importXlsxBytesToEtSheets(xlsxBytes);
    expect(restoredSheets[0].comments?.B3).toBe("华南核查批注");
    expect(restoredSheets[0].hyperlinks?.C3).toBe("https://example.com");
    expect(restoredSheets[0].tabColor).toBe("#ef4444");
    expect(restoredSheets[0].frozenRows).toBe(2);
  });
});

describe("R2-5: DOCX 列表 numFmt、对称页边距、文本框与批注锚点往返", () => {
  it("验证装订线、罗马列表、富文本框与批注区间零污染往返", async () => {
    const html = [
      `<ol data-wo-num-fmt="upperRoman"><li>第一章</li><li>第二章</li></ol>`,
      `<div data-wo-textbox="1" data-wo-tb-id="tb_rich"><p><strong>加粗标题</strong></p><p>第二段说明</p></div>`,
      `<div data-wo-shape="ellipse">流程图节点</div>`,
      `<p>正文前缀<span data-wo-comment="1" data-rev-author="审阅人" data-wo-comment-text="批注意见不应混入正文">被批注核心词</span>正文后缀</p>`
    ].join("");
    const docxBytes = exportWriterDocToDocxBytes(html, {
      section: { gutterTw: 360, isMirrorMargins: true }
    });
    const imported = await importDocxBytesToWriterDoc(docxBytes);
    expect(imported.section.gutterTw).toBe(360);
    expect(imported.section.isMirrorMargins).toBe(true);
    expect(imported.html).toContain('data-wo-num-fmt="upperRoman"');
    expect(imported.html).toContain('<span style="font-weight:700">加粗标题</span>');
    expect(imported.html).toContain('data-wo-shape="ellipse"');
    expect(imported.html).toContain('data-wo-comment-text="批注意见不应混入正文"');
    expect(imported.html).toContain(">被批注核心词</span>正文后缀");
    expect(imported.html).not.toContain(">批注意见不应混入正文<");
  });
});

describe("R2-6: WPP 自定义行列插表、防误删与标准 PPTX 媒体表格往返", () => {
  it("验证 3x4 插表、选中图层对齐隔离及 ppt/media 与 <a:tbl> 往返", async () => {
    const slides = createInitialWppSlides();
    const initialCount = slides.length;
    applyCommandToWppSlides(slides, 0, "DeleteBackgroundPicture");
    applyCommandToWppSlides(slides, 0, "DeleteMenuInTableToolTab");
    expect(slides.length).toBe(initialCount);

    applyCommandToWppSlides(slides, 0, "InsertTablePalette", "3x4");
    const tblLayer = slides[0].stageLayers?.slice(-1)[0];
    expect(tblLayer?.layerKind).toBe("table");
    expect(tblLayer?.tableMatrix?.length).toBe(3);
    expect(tblLayer?.tableMatrix?.[0].length).toBe(4);

    applyCommandToWppSlides(slides, 0, "AlignCenter");
    expect(tblLayer?.textAlign).toBe("center");
    expect(slides[0].textAlign).toBeUndefined();

    slides[0].stageLayers?.push({
      layerId: "pic-std-1",
      layerKind: "picture",
      leftPx: 420,
      topPx: 180,
      widthPx: 200,
      heightPx: 140,
      imageUrl: SAMPLE_PNG_DATA_URL
    });
    const pptxBytes = exportWppSlidesToPptxBytes(slides);
    const pptxZip = await decodeZipArchive(pptxBytes);
    expect(pptxZip.has("ppt/media/image1.png")).toBe(true);
    const slide1Xml = new TextDecoder().decode(pptxZip.get("ppt/slides/slide1.xml")!);
    expect(slide1Xml).toContain("<p:pic>");
    expect(slide1Xml).toContain("<a:tbl>");

    const restoredSlides = await importPptxBytesToWppSlides(pptxBytes);
    const restoredTbl = restoredSlides[0].stageLayers?.find((ly) => ly.layerKind === "table");
    const restoredPic = restoredSlides[0].stageLayers?.find((ly) => ly.layerKind === "picture");
    expect(restoredTbl?.tableMatrix?.length).toBe(3);
    expect(restoredTbl?.tableMatrix?.[0].length).toBe(4);
    expect(restoredPic?.imageUrl).toContain("data:image/png;base64,");
    expect(restoredPic?.leftPx).toBe(420);
  });
});
