import { describe, expect, it } from "vitest";
import ctxMenusRaw from "../../../public/wo_entries_context_menus.json";
import ribbonZhRaw from "../../i18n/locales/zh-CN/ribbon.json";
import { exportWriterDocToDocxBytes, importDocxBytesToWriterDoc } from "../DocxCodec";
import { ensureWorksheetRuntimeObjects } from "../EtContextualTabActivator";
import {
  computeDynamicSpillProjectionMap,
  evaluateFormulaCellWithAst,
  shiftFormulaReferences
} from "../EtFormulaEvaluator";
import {
  applyCommandToEtSpreadsheet,
  createInitialEtState,
  getEtZoomPercent,
  setEtZoomPercent,
  type EtWorksheetData
} from "../EtSpreadsheetCanvas";
import {
  relocateFormulaForStructuralShift,
  shiftSheetCellsMergesAndFormulas,
  sortWorksheetRowsPreserveRecords
} from "../EtMergeAndFillExtras";
import {
  applyCommandToPdfZoom,
  exportActivePdfPagesToWppSlides,
  getPdfPageStatusSnapshot
} from "../PdfReaderCanvas";
import { exportWppSlidesToPptxBytes, importPptxBytesToWppSlides } from "../PptxCodec";
import { deleteRegisteredStyle, findStyleDefinitionById } from "../StyleRegistry";
import {
  applyCommandToWppSlides,
  createInitialWppSlides,
  findNextVisibleSlideIndex,
  getWppViewMode,
  setWppViewMode
} from "../WppPresentationCanvas";
import {
  markTableRectSelectionBetweenCells,
  mergeSelectedTableCellsRect
} from "../WriterObjectAndTableEngine";
import {
  getHeaderFooterSnapshot,
  resetHeaderFooterVariants,
  setHeaderFooterText,
  toggleSectionLinkToPrevious
} from "../WriterPaginationAndRuler";
import { exportEtSheetsToXlsxBytes, importXlsxBytesToEtSheets } from "../XlsxCodec";
import { decodeZipArchive } from "../ZipArchiveCodec";
import { buildTypoSectionFromPageSetup } from "../typo/TypoPageSetup";

describe("Phase R3 Microscopic Office Parity Verification", () => {
  it("R3-1: verifies context menu & ribbon JSON hash-collision translations are cleaned", () => {
    const ctxJson = ctxMenusRaw as unknown as {
      menus: Record<string, { items: Array<{ cmdId: string; label: string; children?: Array<{ cmdId: string; label: string }> }> }>;
    };
    const etCellIds = ctxJson.menus.et_cell.items.map((item) => item.cmdId);
    expect(etCellIds).not.toContain("RejectRevision");

    const flatPdfPage = ctxJson.menus.pdf_page.items.flatMap((it) => [it, ...(it.children ?? [])]);
    const pdfPageLabels = Object.fromEntries(flatPdfPage.map((it) => [it.cmdId, it.label]));
    expect(pdfPageLabels.PageCopy_OPMenu).toBe("复制页面");
    expect(pdfPageLabels.PagePaste_OPMenu).toBe("粘贴页面");
    expect(pdfPageLabels.PageZoomIn).toBe("放大页面");
    expect(pdfPageLabels.PageZoomOut).toBe("缩小页面");

    const ribbonZh = ribbonZhRaw as unknown as Record<string, Record<string, string>>;
    expect(ribbonZh.controls.HeaderRow).toBe("标题行");
    expect(ribbonZh.tabs.CT_StudentTools).toBe("学生工具");
    expect(ribbonZh.subItemOverrides["ShapeBringForwardInGraphicTool.1"]).toBe("置于顶层");
    expect(ribbonZh.controls.app_picture_batch_menu).toBe("批量处理");
    expect(ribbonZh.subItemOverrides["m_Fill_data.1"]).toBe("向右填充");
  });

  it("R3-2: protects cross-sheet names & string literals in formula shift and structural relocation", () => {
    const formula = '=SUMIFS(Sheet2!B2:B5, Sheet2!$A$2:$A$5, "Q1") + \'2026Q2\'!C3';
    expect(shiftFormulaReferences(formula, 1, 0)).toBe(
      '=SUMIFS(Sheet2!B3:B6, Sheet2!$A$2:$A$5, "Q1") + \'2026Q2\'!C4'
    );
    expect(relocateFormulaForStructuralShift(formula, 1, 2, "row", "Sheet1")).toBe(formula);

    const state = createInitialEtState();
    state.selectedCoord = "A2";
    state.selectionAnchorCoord = "A2";
    state.selectionEndCoord = "C4";
    applyCommandToEtSpreadsheet(state, "InsertRowsUp");
    expect(state.sheets[0].cells.A2).toBeUndefined();
    expect(state.sheets[0].cells.A5).toBe("华东");

    setEtZoomPercent(state, 135);
    expect(getEtZoomPercent(state)).toBe(135);
  });

  it("R3-2: evaluates INDEX 1D row, MATCH wildcard/-1, XLOOKUP modes/2D spill, and missing sheet #REF!", () => {
    const cells: Record<string, string> = {
      A1: "甲", B1: "乙", C1: "丙", D1: "丁",
      A2: "100", A3: "", A4: "60", A5: "30",
      F1: "=INDEX(A1:D1, 3)",
      F2: '=MATCH("*丙*", A1:D1, 0)',
      F3: "=MATCH(55, A2:A5, -1)",
      F4: '=XLOOKUP("不存在", A1:D1, A1:D1, , 0)',
      F5: "=OtherSheet!A1",
      G1: '=XLOOKUP("乙", A1:B1, {10,20;30,40})'
    };
    const allMap = { Sheet1: cells };
    expect(evaluateFormulaCellWithAst("F1", cells, false, 0, allMap)).toBe("丙");
    expect(evaluateFormulaCellWithAst("F2", cells, false, 0, allMap)).toBe("3");
    expect(evaluateFormulaCellWithAst("F3", cells, false, 0, allMap)).toBe("3");
    expect(evaluateFormulaCellWithAst("F4", cells, false, 0, allMap)).toBe("#N/A");
    expect(evaluateFormulaCellWithAst("F5", cells, false, 0, allMap)).toBe("#REF!");

    const spill = computeDynamicSpillProjectionMap(cells, allMap);
    expect(spill.G1).toBe("20");
    expect(spill.G2).toBe("40");

    const mergeSheet: EtWorksheetData = {
      sheetName: "S1",
      cells: { A1: "标题", A2: "B", A3: "A" },
      styles: {},
      merges: { A2: { rowSpan: 2, colSpan: 1 } }
    };
    const ok = sortWorksheetRowsPreserveRecords(
      mergeSheet,
      { minRow: 2, maxRow: 3, minCol: 0, maxCol: 0 },
      "sortasc",
      (c) => mergeSheet.cells[c] ?? ""
    );
    expect(ok).toBe(false);

    shiftSheetCellsMergesAndFormulas(mergeSheet, 2, 2, "row");
    expect(mergeSheet.merges?.A4).toEqual({ rowSpan: 2, colSpan: 1 });
  });

  it("R3-3: round-trips standard OOXML <dataValidations>, <conditionalFormatting>, and <dxfs> without private extLst", async () => {
    const sheet: EtWorksheetData = {
      sheetName: "标准验证测试",
      cells: { A1: "状态", A2: "进行中", B1: "分数", B2: "95" },
      styles: {}
    };
    const runtime = ensureWorksheetRuntimeObjects(sheet);
    runtime.validationRules.A2 = { type: "LIST", formula1: "待办,进行中,已完成", allowBlank: true };
    runtime.conditionalRules.push(
      { id: "cf1", range: "B2:B10", mode: "dataBar", barColor: "#2563eb" },
      { id: "cf2", range: "B2:B10", mode: "greaterThan", threshold: 80, barColor: "#fecaca" }
    );

    const bytes = exportEtSheetsToXlsxBytes([sheet]);
    const zipEntries = await decodeZipArchive(bytes);
    const rawSheetXml = new TextDecoder("utf-8").decode(zipEntries.get("xl/worksheets/sheet1.xml")!);
    const rawStylesXml = new TextDecoder("utf-8").decode(zipEntries.get("xl/styles.xml")!);
    expect(rawSheetXml).toContain("<dataValidations");
    expect(rawSheetXml).toContain("<conditionalFormatting");
    expect(rawStylesXml).toContain("<dxfs");

    // Strip private <extLst> to prove pure standard OOXML import works!
    const strippedXml = rawSheetXml.replace(/<extLst>[\s\S]*?<\/extLst>/gi, "");
    zipEntries.set("xl/worksheets/sheet1.xml", new TextEncoder().encode(strippedXml));
    const { encodeZipStoreArchive } = await import("../ZipArchiveCodec");
    const pureStandardBytes = encodeZipStoreArchive(
      Array.from(zipEntries.entries()).map(([fileName, content]) => ({ fileName, content }))
    );

    const imported = await importXlsxBytesToEtSheets(pureStandardBytes);
    expect(imported[0].runtimeObjects?.validationRules.A2?.type).toBe("LIST");
    expect(imported[0].runtimeObjects?.validationRules.A2?.formula1).toBe("待办,进行中,已完成");
    expect(imported[0].runtimeObjects?.conditionalRules.length).toBe(2);
    expect(imported[0].runtimeObjects?.conditionalRules[0].mode).toBe("dataBar");
    expect(imported[0].runtimeObjects?.conditionalRules[1].mode).toBe("greaterThan");
  });

function createMockHtmlTable(rowTexts: string[][]): HTMLTableElement {
  const rowList = rowTexts.map((rCells) => {
    const cellsArr = rCells.map((txt) => {
      const attrs = new Map<string, string>();
      const cellObj = {
        rowSpan: 1,
        colSpan: 1,
        innerHTML: txt,
        setAttribute: (k: string, v: string) => { attrs.set(k, v); },
        getAttribute: (k: string) => attrs.get(k) ?? null,
        removeAttribute: (k: string) => { attrs.delete(k); },
        remove: () => {
          const idx = cellsArr.indexOf(cellObj);
          if (idx >= 0) cellsArr.splice(idx, 1);
        }
      };
      return cellObj;
    });
    return { cells: cellsArr };
  });
  const tableObj = {
    rows: rowList,
    contains: (target: unknown) => rowList.some((r) => r.cells.includes(target as never)),
    querySelectorAll: (sel: string) => {
      const all = rowList.flatMap((r) => r.cells);
      return sel.includes("='1'") ? all.filter((c) => c.getAttribute("data-wo-cell-selected") === "1") : all.filter((c) => c.getAttribute("data-wo-cell-selected") !== null);
    }
  };
  return tableObj as unknown as HTMLTableElement;
}

  it("R3-4 & R3-5: verifies logical table rect merge, independent header/footer variants, custom style registration, inline shape DOCX export, and mirrorMargins", async () => {
    const tbl = createMockHtmlTable([
      ["R1C1", "R1C2", "R1C3"],
      ["R2C1", "R2C2", "R2C3"]
    ]);
    const r1c1 = tbl.rows[0].cells[0];
    const r2c2 = tbl.rows[1].cells[1];
    markTableRectSelectionBetweenCells(tbl, r1c1, r2c2);
    const selected = Array.from(tbl.querySelectorAll<HTMLTableCellElement>("[data-wo-cell-selected='1']"));
    expect(selected.length).toBe(4);
    expect(mergeSelectedTableCellsRect(tbl, selected)).toBe(true);
    expect(r1c1.rowSpan).toBe(2);
    expect(r1c1.colSpan).toBe(2);
    expect(r1c1.innerHTML).toContain("R2C2");

    resetHeaderFooterVariants();
    setHeaderFooterText("header", "常规奇数页眉", "default");
    setHeaderFooterText("header", "独立首页页眉", "first");
    setHeaderFooterText("header", "独立偶数页眉", "even");
    toggleSectionLinkToPrevious("header", 1);
    setHeaderFooterText("header", "第二节专属页眉", "default", 1);
    const hfSnap = getHeaderFooterSnapshot();
    expect(hfSnap.firstHeaderText).toBe("独立首页页眉");
    expect(hfSnap.evenHeaderText).toBe("独立偶数页眉");
    expect(hfSnap.sectionHeaderByIdx[1]).toBe("第二节专属页眉");

    const secGeo = buildTypoSectionFromPageSetup({
      paperKey: "a4",
      landscape: false,
      marginTopTw: 1440,
      marginBottomTw: 1440,
      marginLeftTw: 1800,
      marginRightTw: 1200,
      mirrorMargins: true
    });
    expect(secGeo.mirrorMargins).toBe(true);

    const inlineShapeHtml =
      '<p>前文<div data-wo-shape="oval" style="background-color:#dbeafe">椭圆图形</div><div data-wo-textbox="horizontal" data-wo-tb-id="tb_inline_1">内联文本框内容</div></p>';
    const docxBytes = exportWriterDocToDocxBytes(inlineShapeHtml);
    const docxZip = await decodeZipArchive(docxBytes);
    const docXml = new TextDecoder("utf-8").decode(docxZip.get("word/document.xml")!);
    expect(docXml).toContain('prst="ellipse"');
    expect(docXml).toContain('w14:id="tb_inline_1"');

    // Inject a custom style in styles.xml and verify import registers it into StyleRegistry
    const stylesXml = new TextDecoder("utf-8").decode(docxZip.get("word/styles.xml")!);
    const patchedStyles = stylesXml.replace(
      "</w:styles>",
      '<w:style w:type="paragraph" w:customStyle="1" w:styleId="ThesisBodyR3"><w:name w:val="论文正文R3"/><w:next w:val="Normal"/><w:rPr><w:b/><w:color w:val="1E40AF"/><w:sz w:val="28"/></w:rPr></w:style></w:styles>'
    );
    docxZip.set("word/styles.xml", new TextEncoder().encode(patchedStyles));
    const { encodeZipStoreArchive } = await import("../ZipArchiveCodec");
    const customDocxBytes = encodeZipStoreArchive(
      Array.from(docxZip.entries()).map(([fileName, content]) => ({ fileName, content }))
    );
    await importDocxBytesToWriterDoc(customDocxBytes);
    const regStyle = findStyleDefinitionById("ThesisBodyR3");
    expect(regStyle?.name).toBe("论文正文R3");
    expect(regStyle?.fontSizePt).toBe(14);
    deleteRegisteredStyle("ThesisBodyR3");
  });

  it("R3-6: verifies WPP hidden-slide skip, ink mode, CT_TableTool row/col ops, SlideSorter, PPTX transition/ink round-trip, and PDF->PPT/NextPage", async () => {
    const slides = createInitialWppSlides();
    slides[0].isHidden = true;
    slides[1].isHidden = true;
    slides[2].transitionType = "wipe";

    expect(findNextVisibleSlideIndex(slides, 0, 0)).toBe(2);
    slides[1].isHidden = false;
    expect(findNextVisibleSlideIndex(slides, 0, 0)).toBe(1);
    expect(findNextVisibleSlideIndex(slides, 2, -1)).toBe(1);
    expect(findNextVisibleSlideIndex(slides, 1, -1)).toBe(1);

    applyCommandToWppSlides(slides, 1, "InkDrawEnter");
    expect(slides[1].isInkMode).toBe(true);
    applyCommandToWppSlides(slides, 1, "InkDrawColorItemBlue");
    expect(slides[1].isInkMode).toBe(true);
    slides[1].inkDataUrl = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

    applyCommandToWppSlides(slides, 1, "InsertTable", "2x2");
    applyCommandToWppSlides(slides, 1, "InsertRowsBelow_AlwaysVisible");
    applyCommandToWppSlides(slides, 1, "InsertColumnsRight_AlwaysVisible");
    const tblLayer = slides[1].stageLayers?.find((ly) => ly.layerKind === "table");
    expect(tblLayer?.tableMatrix?.length).toBe(3);
    expect(tblLayer?.tableMatrix?.[0]?.length).toBe(3);

    applyCommandToWppSlides(slides, 1, "SlideSorter");
    expect(getWppViewMode()).toBe("sorter");
    setWppViewMode("normal");

    const pptxBytes = exportWppSlidesToPptxBytes(slides);
    const reimported = await importPptxBytesToWppSlides(pptxBytes);
    expect(reimported[0].isHidden).toBe(true);
    expect(reimported[2].transitionType).toBe("wipe");
    expect(reimported[1].inkDataUrl).toContain("data:image/png;base64,");

    const wppFromPdf = exportActivePdfPagesToWppSlides();
    expect(wppFromPdf.length).toBeGreaterThanOrEqual(2);
    const beforePdf = getPdfPageStatusSnapshot().currentPage;
    applyCommandToPdfZoom(100, "Start_NextPage");
    expect(getPdfPageStatusSnapshot().currentPage).toBeGreaterThanOrEqual(beforePdf);
  });
});
