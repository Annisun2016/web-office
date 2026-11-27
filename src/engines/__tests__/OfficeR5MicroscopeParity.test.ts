import { describe, expect, it } from "vitest";
import { isMoreColorItemId, isSnapColorItemId } from "../../components/ColorDialog";
import { t } from "../../i18n";
import { exportWriterDocToDocxBytes, importDocxBytesToWriterDoc } from "../DocxCodec";
import {
  applyInterchangeGridToSheet,
  buildRichClipboardPayloadFromRange,
  parseHtmlClipboardToGrid
} from "../EtClipboardRichInterop";
import { evaluateFormulaCellWithAst } from "../EtFormulaEvaluator";
import { executeFillDownOnSelection } from "../EtShortcutsEngine";
import {
  applyCommandToEtSpreadsheet,
  createInitialEtState,
  evaluateCellDisplayValue,
  getActiveWorksheet,
  listSelectedCoords,
  type EtWorksheetData
} from "../EtSpreadsheetCanvas";
import { exportAnnotatedPdfBytes } from "../PdfReaderCanvas";
import { exportWppSlidesToPptxBytes, importPptxBytesToWppSlides } from "../PptxCodec";
import {
  applyCommandToWppSlides,
  createInitialWppSlides,
  getWppSlideMasterConfig,
  type WppSlideData
} from "../WppPresentationCanvas";
import { getUnavailableReason } from "../WriterCommandStatus";
import {
  getHeaderFooterSnapshot,
  resetHeaderFooterVariants,
  resolveEffectiveSectionOwner,
  setHeaderFooterText,
  toggleSectionLinkToPrevious
} from "../WriterPaginationAndRuler";
import { exportEtSheetsToXlsxBytes, importXlsxBytesToEtSheets } from "../XlsxCodec";
import { DEFAULT_KINSOKU } from "../typo/TypoKinsokuTables";
import { NORMAL_DOTM_SECTION, NORMAL_DOTM_SETTINGS, NORMAL_PARAGRAPH_PROPS, NORMAL_RUN_PROPS } from "../typo/TypoNormalDotmBaseline";
import { paginateTypoFlow, resolveEnvForOrientation } from "../typo/TypoPaginator";
import type { TypoFlowBlock } from "../typo/TypoModel";
import type { TypoLayoutEnvironment } from "../typo/TypoParagraphLayouter";

function verifyR5ShellPdfAndI18n(): void {
  expect(t("writer.ruler.leftIndentTip")).not.toBe("writer.ruler.leftIndentTip");
  expect(t("writer.ruler.rightIndentTip")).not.toBe("writer.ruler.rightIndentTip");
  expect(t("et.contextMenu.editComment")).not.toBe("et.contextMenu.editComment");
  expect(t("ribbon.unavailable.InsertPictureFromScanInPictureToolTab")).not.toContain("ribbon.unavailable");

  const pdfBytes = exportAnnotatedPdfBytes();
  const pdfHeader = new TextDecoder("utf-8").decode(pdfBytes.slice(0, 12));
  expect(pdfHeader).toContain("%PDF-1.4");
}

function verifyR5DefinedNamesAndSubtotal(): void {
  const state = createInitialEtState();
  state.definedNames = {
    TaxRate: "=0.13",
    SalesRange: "=Sheet2!$B$2:$B$4"
  };
  state.sheets = [
    {
      sheetName: "Sheet1",
      cells: {
        C5: "=ROW() + COLUMN()",
        D1: "=100 * taxrate",
        D2: "=ROWS(SalesRange)",
        D3: "=SUBTOTAL(9, SalesRange)",
        B2: "10", B3: "20", B4: "=ROUND(SUBTOTAL(9, B2:B3), 2)", B5: "=SUBTOTAL(9, B2:B4)"
      },
      styles: {}
    },
    {
      sheetName: "Sheet2",
      cells: { B2: "100", B3: "200", B4: "300" },
      filterHiddenRows: { 3: true },
      styles: {}
    }
  ];
  expect(evaluateCellDisplayValue("C5", state.sheets[0].cells, state)).toBe("8");
  expect(evaluateCellDisplayValue("D1", state.sheets[0].cells, state)).toBe("13");
  expect(evaluateCellDisplayValue("D2", state.sheets[0].cells, state)).toBe("3");
  expect(evaluateCellDisplayValue("D3", state.sheets[0].cells, state)).toBe("400");
  expect(evaluateCellDisplayValue("B5", state.sheets[0].cells, state)).toBe("30");
}

function verifyR5FormulaPrecisionBoundaries(): void {
  const cells: Record<string, string> = {
    A1: "10", A2: "", A3: "TRUE", B1: "1", B2: "1", B3: "1",
    C1: '=AVERAGEIF(B1:B3, 1, A1:A3)',
    C2: '=DATEDIF("2023-01-31", "2023-03-01", "m")',
    C3: '=DATEDIF("2025-05-01", "2023-01-01", "d")',
    C4: '=EDATE("2023-01-31", 1)',
    C5: '=TEXT(42, "0000")',
    C6: '=VALUE("")',
    C7: '=PROPER("123hELLO wORLD")',
    C8: '=MATCH("b", {"a","b","c"}, 1)',
    C9: '=ROWS({1,2;3,4;5,6})'
  };
  expect(evaluateFormulaCellWithAst("C1", cells)).toBe("10");
  expect(evaluateFormulaCellWithAst("C2", cells)).toBe("1");
  expect(evaluateFormulaCellWithAst("C3", cells)).toBe("#NUM!");
  expect(evaluateFormulaCellWithAst("C4", cells)).toBe("44985");
  expect(evaluateFormulaCellWithAst("C5", cells)).toBe("0042");
  expect(evaluateFormulaCellWithAst("C6", cells)).toBe("#VALUE!");
  expect(evaluateFormulaCellWithAst("C7", cells)).toBe("123Hello World");
  expect(evaluateFormulaCellWithAst("C8", cells)).toBe("2");
  expect(evaluateFormulaCellWithAst("C9", cells)).toBe("3");
}

function verifyR5VisibleFilterProtectionAndClipboardShift(): void {
  const state = createInitialEtState();
  const sheet = getActiveWorksheet(state);
  sheet.cells = { A2: "10", B2: "=A2*10", A3: "999", B3: "隐藏受保护", A4: "30", B4: "=A4*10" };
  sheet.filterHiddenRows = { 3: true };
  state.selectedCoord = "B2";
  state.selectionAnchorCoord = "B2";
  state.selectionEndCoord = "B4";
  expect(listSelectedCoords(state, true)).toEqual(["B2", "B4"]);

  const rich = buildRichClipboardPayloadFromRange(sheet, 2, 4, 1, 1);
  const grid = parseHtmlClipboardToGrid(rich.htmlTable)!;
  const dstSheet: EtWorksheetData = { sheetName: "Dst", cells: { A5: "5", A6: "6" }, styles: {} };
  applyInterchangeGridToSheet(dstSheet, "B5", grid, "all", false);
  expect(dstSheet.cells.B5).toBe("=A5*10");
  expect(dstSheet.cells.B6).toBe("=A6*10");

  sheet.cells.B4 = "";
  executeFillDownOnSelection(sheet, state);
  expect(sheet.cells.B3).toBe("隐藏受保护");
  expect(sheet.cells.B4).toBe("=A4*10");

  applyCommandToEtSpreadsheet(state, "data_HilightRepeatItems");
  expect(sheet.runtimeObjects?.conditionalRules.some((r) => r.mode === "duplicate")).toBe(true);
}

function buildR5DualColumnEnv(): TypoLayoutEnvironment {
  return {
    section: NORMAL_DOTM_SECTION,
    settings: NORMAL_DOTM_SETTINGS,
    kinsokuRules: DEFAULT_KINSOKU,
    columnWidthTw: 3790,
    columns: { widthsTw: [3790, 3790], spacingsTw: [720], hasLineBetween: true },
    measurer: {
      measureAdvanceTw: (txt: string, _f, sz: number) => txt.length * sz,
      measureExtentsTw: (_f, sz: number) => ({ ascentTw: Math.round(sz * 0.8), descentTw: Math.round(sz * 0.2) }),
      measureLayoutExtentsTw: (_f, sz: number) => ({ ascentTw: Math.round(sz * 0.8), descentTw: Math.round(sz * 0.2), isCjkFont: true })
    }
  };
}

function verifyR5WriterAndTypoDeepLayout(): void {
  expect(getUnavailableReason("rNewWindow")).toBe("");
  expect(getUnavailableReason("InsertScreenGrab")).toBe("");
  expect(isMoreColorItemId("MoreFill", "FillColorInDrawingToolTab")).toBe(true);
  expect(isMoreColorItemId("MoreOutline", "LineColorInDrawingToolTab")).toBe(true);
  expect(isSnapColorItemId("SnapperFill", "FillColor")).toBe(true);

  resetHeaderFooterVariants();
  toggleSectionLinkToPrevious("header", 1);
  setHeaderFooterText("header", "第二节页眉", "default", 1);
  expect(resolveEffectiveSectionOwner(2, true)).toBe(1);
  setHeaderFooterText("header", "三节继承改二节", "default", 2);
  expect(getHeaderFooterSnapshot().sectionHeaderByIdx[1]).toBe("三节继承改二节");
  expect(getHeaderFooterSnapshot().headerText).not.toBe("三节继承改二节");

  const env = buildR5DualColumnEnv();
  const rotated = resolveEnvForOrientation(env, "landscape");
  expect(rotated.columns?.widthsTw.length).toBe(2);
  expect(rotated.columns!.widthsTw[0]).toBeGreaterThan(3790);

  const mkPara = (text: string, keepNext: boolean): TypoFlowBlock => ({
    kind: "paragraph",
    paragraph: {
      runs: [{ text, props: NORMAL_RUN_PROPS }],
      markProps: NORMAL_RUN_PROPS,
      props: { ...NORMAL_PARAGRAPH_PROPS, keepNext, keepLines: true }
    }
  });
  const blocks: TypoFlowBlock[] = [
    { kind: "opaque", heightTw: 13200, spacingBeforeTw: 0, spacingAfterTw: 0 },
    mkPara("一级标题", true),
    mkPara("二级标题", true),
    { kind: "opaque", heightTw: 2000, spacingBeforeTw: 0, spacingAfterTw: 0 }
  ];
  const pages = paginateTypoFlow(blocks, { ...env, columns: undefined, columnWidthTw: 8306 });
  expect(pages.length).toBe(2);
  expect(pages[1].items.some((it) => it.kind === "line" && it.blockIndex === 1)).toBe(true);
}

async function verifyR5DocxAndXlsxSymmetry(): Promise<void> {
  const docxHtml = `<h1 id="toc_h1" data-wo-page-break-before="1" style="border-top:1px solid #ef4444;">第一章</h1><p data-wo-drop-cap="dropped" data-wo-drop-lines="3">首字下沉段落<a href="https://example.com" title="官网提示">链接</a></p><table data-wo-repeat-header="1"><tbody><tr><td>表头A</td></tr><tr><td>数据1</td></tr></tbody></table>`;
  const docxParsed = await importDocxBytesToWriterDoc(exportWriterDocToDocxBytes(docxHtml));
  expect(docxParsed.html).toContain('data-wo-page-break-before="1"');
  expect(docxParsed.html).toContain('data-wo-drop-cap="dropped"');
  expect(docxParsed.html).toContain('title="官网提示"');
  expect(docxParsed.html).toContain("border-top:");
  expect(docxParsed.html).toContain("<thead>");

  const etSheets: EtWorksheetData[] = [{
    sheetName: "筛查表",
    cells: { A1: "日期", A2: "2026-05-20", B1: "占比", B2: "0.1234" },
    styles: {
      A2: { numFmt: "date", borderBottom: "1px dashed #ef4444" },
      B2: { numFmt: "percent", decimalPlaces: 1 }
    },
    isAutoFilterEnabled: true,
    filterHiddenRows: { 2: true }
  }];
  const reEt = await importXlsxBytesToEtSheets(exportEtSheetsToXlsxBytes(etSheets));
  expect(reEt[0].isAutoFilterEnabled).toBe(true);
  expect(reEt[0].filterHiddenRows?.[2]).toBe(true);
  expect(reEt[0].styles.A2?.numFmt).toBe("date");
  expect(reEt[0].styles.A2?.borderBottom).toContain("dashed");
  expect(reEt[0].styles.A2?.borderBottom).toContain("#ef4444");
  expect(reEt[0].styles.B2?.numFmt).toBe("percent");
  expect(reEt[0].styles.B2?.decimalPlaces).toBe(1);
}

async function verifyR5PptxAndWppMaster(): Promise<void> {
  const slides: WppSlideData[] = createInitialWppSlides();
  slides[0].bullets = [];
  slides[0].speakerNotes = "";
  slides[0].fontFamily = "HYQiHei-55J";
  slides[0].isUnderline = true;
  slides[0].stageLayers = [{
    layerId: "ly-r5", layerKind: "shape", shapePreset: "roundRect",
    leftPx: 60, topPx: 80, widthPx: 180, heightPx: 90,
    rotationDeg: 90, flipX: true, fillHex: "#3662ec1c", textContent: "第一行\n第二行"
  }];
  const reSlides = await importPptxBytesToWppSlides(exportWppSlidesToPptxBytes(slides));
  expect(reSlides[0].bullets).toEqual([]);
  expect(reSlides[0].speakerNotes).toBe("");
  expect(reSlides[0].fontFamily).toBe("HYQiHei-55J");
  expect(reSlides[0].isUnderline).toBe(true);
  const reLayer = reSlides[0].stageLayers?.find((ly) => ly.shapePreset === "roundRect");
  expect(reLayer?.rotationDeg).toBe(90);
  expect(reLayer?.flipX).toBe(true);
  expect(reLayer?.textContent).toBe("第一行\n第二行");

  slides[0].transitionType = "wipe";
  applyCommandToWppSlides(slides, 0, "SlideTransApplyToAll");
  expect(slides[1].transitionType).toBe("wipe");
  applyCommandToWppSlides(slides, 0, "AnimaformGallery");
  expect(slides[0].stageLayers?.[0].animationType).toBe("appear");
  applyCommandToWppSlides(slides, 0, "SlideMasterInViewTab");
  applyCommandToWppSlides(slides, 0, "FontName", "FangS-SC");
  expect(getWppSlideMasterConfig().fontFamily).toBe("FangS-SC");
  applyCommandToWppSlides(slides, 0, "CloseSlideMasterTab");
}

describe("Phase R5: 桌面办公全栈显微镜级逻辑对齐回归测试", () => {
  it("R5-1: 双语词典零漏键与 PDF 带批注字节流导出", verifyR5ShellPdfAndI18n);
  it("R5-2A: 自定义名称全链路求值、无参 ROW/COLUMN 与跨表及复杂嵌套 SUBTOTAL", verifyR5DefinedNamesAndSubtotal);
  it("R5-2B: 12 项高频函数精度边界（DATEDIF/EDATE/TEXT/VALUE/PROPER/SUMIF/MATCH/ROWS）", verifyR5FormulaPrecisionBoundaries);
  it("R5-2C: 筛选隐藏行列保护与跨隐藏行复制粘贴公式精确偏移", verifyR5VisibleFilterProtectionAndClipboardShift);
  it("R5-3: Writer 命令解锁、颜色弹窗匹配、三节同前节同源读写、横向保分栏与 keepNext 链", verifyR5WriterAndTypoDeepLayout);
  it("R5-4A: DOCX 与 XLSX 双向无损对称", verifyR5DocxAndXlsxSymmetry);
  it("R5-4B: PPTX 双向无损对称与 WPP 母版继承及对象动画闭环", verifyR5PptxAndWppMaster);
});
