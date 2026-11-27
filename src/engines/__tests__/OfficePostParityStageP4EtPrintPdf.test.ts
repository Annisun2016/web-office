import { afterEach, describe, expect, it } from "vitest";
import { setLocale } from "../../i18n";
import {
  applyCommandToEtSpreadsheet,
  createInitialEtState,
  exportEtStateToVectorPdfBytes,
  getActiveWorksheet,
  paginateEtWorksheetForPrint,
  renderEtSpreadsheetCanvas,
  type EtSpreadsheetState,
  type EtWorksheetData
} from "../EtSpreadsheetCanvas";
import { extractRealPdfPagesFromBinary } from "../WoContentRecognizeAndPdfStream";
import { exportEtSheetsToXlsxBytes, importXlsxBytesToEtSheets, importXlsxDefinedNamesFromBytes } from "../XlsxCodec";
import { decodeZipArchive, encodeZipStoreArchive } from "../ZipArchiveCodec";

interface IP4MockElement {
  tagName: string;
  id: string;
  className: string;
  textContent: string;
  innerHTML: string;
  value: string;
  type: string;
  disabled: boolean;
  tabIndex: number;
  rowSpan: number;
  colSpan: number;
  title: string;
  dataset: Record<string, string>;
  attrs: Record<string, string>;
  style: Record<string, string>;
  children: IP4MockElement[];
  listeners: Record<string, Array<(ev: Record<string, unknown>) => void>>;
  classList: {
    add: (...tokens: string[]) => void;
    remove: (...tokens: string[]) => void;
    toggle: (token: string, force?: boolean) => void;
    contains: (token: string) => boolean;
  };
  appendChild: (child: IP4MockElement) => IP4MockElement;
  append: (...nodes: Array<IP4MockElement | string>) => void;
  replaceChildren: (...nodes: IP4MockElement[]) => void;
  remove: () => void;
  focus: () => void;
  click: () => void;
  addEventListener: (evName: string, handler: (ev: Record<string, unknown>) => void) => void;
  querySelector: (selector: string) => IP4MockElement | null;
  querySelectorAll: (selector: string) => IP4MockElement[];
}

function attachMockClassList(el: IP4MockElement): IP4MockElement["classList"] {
  const readSet = (): Set<string> => new Set(el.className.split(/\s+/).filter(Boolean));
  return {
    add: (...tokens: string[]) => {
      const s = readSet();
      tokens.forEach((tok) => s.add(tok));
      el.className = Array.from(s).join(" ");
    },
    remove: (...tokens: string[]) => {
      const s = readSet();
      tokens.forEach((tok) => s.delete(tok));
      el.className = Array.from(s).join(" ");
    },
    toggle: (tok: string, force?: boolean) => {
      const s = readSet();
      const next = force ?? !s.has(tok);
      if (next) s.add(tok);
      else s.delete(tok);
      el.className = Array.from(s).join(" ");
    },
    contains: (tok: string) => readSet().has(tok)
  };
}

function matchMockSelector(el: IP4MockElement, selector: string): boolean {
  if (selector.startsWith("#")) return el.id === selector.slice(1);
  if (selector.startsWith(".")) return el.classList.contains(selector.slice(1));
  const coordMatch = selector.match(/^td\[data-coord="([^"]+)"\]$/);
  if (coordMatch) return el.tagName === "TD" && el.dataset.coord === coordMatch[1];
  if (selector === "td[data-coord]") return el.tagName === "TD" && Boolean(el.dataset.coord);
  if (selector === '[data-repeated-title="1"]') return el.dataset.repeatedTitle === "1";
  return el.tagName === selector.toUpperCase();
}

function queryAllInSubtree(root: IP4MockElement, selector: string): IP4MockElement[] {
  const hits: IP4MockElement[] = [];
  for (const ch of root.children) {
    if (matchMockSelector(ch, selector)) hits.push(ch);
    hits.push(...queryAllInSubtree(ch, selector));
  }
  return hits;
}

function createP4MockElement(tagName: string, parentBody?: IP4MockElement): IP4MockElement {
  const el: IP4MockElement = {
    tagName: tagName.toUpperCase(), id: "", className: "", textContent: "", innerHTML: "",
    value: "", type: "", disabled: false, tabIndex: 0, rowSpan: 1, colSpan: 1, title: "",
    dataset: {}, attrs: {}, style: {}, children: [], listeners: {},
    classList: { add: () => {}, remove: () => {}, toggle: () => {}, contains: () => false },
    appendChild(child) { el.children.push(child); return child; },
    append(...nodes) {
      for (const n of nodes) {
        if (typeof n === "string") el.textContent += n;
        else el.appendChild(n);
      }
    },
    replaceChildren(...nodes) { el.children = [...nodes]; },
    remove() {
      if (parentBody) parentBody.children = parentBody.children.filter((item) => item !== el);
    },
    focus() {},
    click() {
      for (const fn of el.listeners.click ?? []) fn({ preventDefault: () => {}, stopPropagation: () => {}, target: el });
    },
    addEventListener(evName, handler) {
      el.listeners[evName] = el.listeners[evName] ?? [];
      el.listeners[evName].push(handler);
    },
    querySelector: (sel) => queryAllInSubtree(el, sel)[0] ?? null,
    querySelectorAll: (sel) => queryAllInSubtree(el, sel)
  };
  el.classList = attachMockClassList(el);
  return el;
}

function withP4MockDom<T>(runner: (body: IP4MockElement) => T): T {
  const g = globalThis as Record<string, unknown>;
  const prevDoc = g.document;
  const prevWin = g.window;
  const body = createP4MockElement("body");
  g.document = {
    body,
    activeElement: body,
    documentElement: { lang: "en-US" },
    createElement: (tag: string) => createP4MockElement(tag, body),
    createElementNS: (_ns: string, tag: string) => createP4MockElement(tag, body),
    createTextNode: (txt: string) => Object.assign(createP4MockElement("#text"), { textContent: txt }),
    getElementById: (id: string) => queryAllInSubtree(body, `#${id}`)[0] ?? null,
    querySelector: (sel: string) => queryAllInSubtree(body, sel)[0] ?? null,
    querySelectorAll: (sel: string) => queryAllInSubtree(body, sel)
  };
  g.window = {
    requestAnimationFrame: () => 0,
    setTimeout: () => 0,
    addEventListener: () => {},
    removeEventListener: () => {}
  };
  try {
    return runner(body);
  } finally {
    if (prevDoc === undefined) delete g.document; else g.document = prevDoc;
    if (prevWin === undefined) delete g.window; else g.window = prevWin;
  }
}

function dumpMockDomReadableText(node: IP4MockElement): string {
  return `${node.textContent} ${node.value} ${node.title} ${node.children.map(dumpMockDomReadableText).join(" ")}`;
}

function verifyPrintCommandsAndDashedPageBreaks(): void {
  const state = createInitialEtState();
  const sheet = getActiveWorksheet(state);
  const originalB2 = sheet.cells.B2;
  state.selectedCoord = "A1";
  state.selectionAnchorCoord = "A1";
  state.selectionEndCoord = "E6";

  expect(applyCommandToEtSpreadsheet(state, "m_SetPrintArea")).toBe(true);
  expect(sheet.printSetup?.printArea).toBe("A1:E6");
  expect(sheet.printSetup?.showPageBreaks).toBe(true);

  withP4MockDom(() => {
    const viewport = renderEtSpreadsheetCanvas(state, () => {}, () => {}) as unknown as IP4MockElement;
    const cellE3 = viewport.querySelector('td[data-coord="E3"]')!;
    const cellC6 = viewport.querySelector('td[data-coord="C6"]')!;
    expect(cellE3.style.borderRight).toBe("2px dashed #2563eb");
    expect(cellC6.style.borderBottom).toBe("2px dashed #2563eb");
    expect(cellE3.dataset.pageBreak).toBe("1");
  });

  expect(applyCommandToEtSpreadsheet(state, "m_SetPrintArea", "clear")).toBe(true);
  expect(sheet.printSetup?.printArea).toBeUndefined();
  expect(sheet.cells.B2).toBe(originalB2);

  expect(applyCommandToEtSpreadsheet(state, "SetPrintArea")).toBe(true);
  expect(sheet.printSetup?.printArea).toBe("A1:E6");
  expect(applyCommandToEtSpreadsheet(state, "ClearPrintArea")).toBe(true);
  expect(sheet.printSetup?.printArea).toBeUndefined();
  expect(sheet.cells.B2).toBe(originalB2);

  verifyPrintTogglesAndOrientationCommands(state, sheet);
}

function verifyPrintTogglesAndOrientationCommands(state: EtSpreadsheetState, sheet: EtWorksheetData): void {
  expect(applyCommandToEtSpreadsheet(state, "PrintGridlines")).toBe(true);
  expect(sheet.printSetup?.printGridlines).toBe(true);
  expect(applyCommandToEtSpreadsheet(state, "PrintGridlines")).toBe(true);
  expect(sheet.printSetup?.printGridlines).toBe(false);
  expect(state.viewPrefs?.showGridlines ?? true).toBe(true);

  expect(applyCommandToEtSpreadsheet(state, "PrintHeadings")).toBe(true);
  expect(sheet.printSetup?.printHeadings).toBe(true);

  expect(applyCommandToEtSpreadsheet(state, "Landscape")).toBe(true);
  expect(sheet.printSetup?.orientation).toBe("landscape");
  expect(applyCommandToEtSpreadsheet(state, "Portrait")).toBe(true);
  expect(sheet.printSetup?.orientation).toBe("portrait");
  expect(applyCommandToEtSpreadsheet(state, "Orientation", "landscape")).toBe(true);
  expect(sheet.printSetup?.orientation).toBe("landscape");

  expect(applyCommandToEtSpreadsheet(state, "PageBreakPreview")).toBe(true);
  expect(sheet.printSetup?.showPageBreaks).toBe(false);
  expect(applyCommandToEtSpreadsheet(state, "PageBreakPreview")).toBe(true);
  expect(sheet.printSetup?.showPageBreaks).toBe(true);
}

async function verifyOoxmlPrintRoundtripAndExternalXmlImport(): Promise<void> {
  const sheet1: EtWorksheetData = {
    sheetName: "Sales Q1'26",
    cells: { A1: "Header", B1: "Amount", A2: "North", B2: "1200" },
    styles: {},
    merges: { A1: { rowSpan: 1, colSpan: 1 } },
    hyperlinks: { A2: "https://example.com" },
    printSetup: {
      printArea: "A1:E10",
      printTitleRows: "1:1",
      orientation: "landscape",
      printGridlines: true,
      printHeadings: true,
      showPageBreaks: true
    }
  };
  const sheet2: EtWorksheetData = {
    sheetName: "Summary",
    cells: { A1: "KPI", A2: "99" },
    styles: {},
    printSetup: { printArea: "A1:C8", printTitleRows: "$1:$2", orientation: "portrait" }
  };

  const xlsxBytes = exportEtSheetsToXlsxBytes([sheet1, sheet2], { TaxRate: "=0.13" });
  const zipFiles = await decodeZipArchive(xlsxBytes);
  const wbXml = new TextDecoder("utf-8").decode(zipFiles.get("xl/workbook.xml")!);
  const ws1Xml = new TextDecoder("utf-8").decode(zipFiles.get("xl/worksheets/sheet1.xml")!);

  expect(wbXml).toContain('<definedName name="_xlnm.Print_Area" localSheetId="0">\'Sales Q1\'\'26\'!$A$1:$E$10</definedName>');
  expect(wbXml).toContain('<definedName name="_xlnm.Print_Titles" localSheetId="0">\'Sales Q1\'\'26\'!$1:$1</definedName>');
  expect(wbXml).toContain('<definedName name="_xlnm.Print_Titles" localSheetId="1">\'Summary\'!$1:$2</definedName>');
  expect(ws1Xml).toContain('<printOptions gridLines="1" headings="1"/>');
  expect(ws1Xml).toContain('<pageSetup orientation="landscape"/>');
  expect(ws1Xml.indexOf("<hyperlinks>")).toBeLessThan(ws1Xml.indexOf("<printOptions"));
  expect(ws1Xml.indexOf("<pageSetup")).toBeLessThan(ws1Xml.indexOf("<extLst>"));

  await verifyStrippedExternalXlsxRestore(xlsxBytes, zipFiles, ws1Xml);
}

async function verifyStrippedExternalXlsxRestore(
  xlsxBytes: Uint8Array,
  zipFiles: Map<string, Uint8Array>,
  ws1Xml: string
): Promise<void> {
  const userNames = await importXlsxDefinedNamesFromBytes(xlsxBytes);
  expect(userNames).toEqual({ TaxRate: "=0.13" });

  const roundtripped = await importXlsxBytesToEtSheets(xlsxBytes);
  expect(roundtripped[0].printSetup).toEqual({
    printArea: "A1:E10",
    printTitleRows: "1:1",
    orientation: "landscape",
    printGridlines: true,
    printHeadings: true,
    showPageBreaks: true
  });
  expect(roundtripped[1].printSetup?.printTitleRows).toBe("$1:$2");

  const strippedWs1 = ws1Xml.replace(/<extLst>[\s\S]*?<\/extLst>/i, "");
  zipFiles.set("xl/worksheets/sheet1.xml", new TextEncoder().encode(strippedWs1));
  const pureOoxmlBytes = encodeZipStoreArchive(
    Array.from(zipFiles.entries()).map(([fileName, content]) => ({ fileName, content }))
  );
  const externalRestored = await importXlsxBytesToEtSheets(pureOoxmlBytes);
  expect(externalRestored[0].printSetup).toEqual({
    printArea: "A1:E10",
    printTitleRows: "1:1",
    orientation: "landscape",
    printGridlines: true,
    printHeadings: true
  });
}

function buildMultiPageFixtureState(): EtSpreadsheetState {
  const cells: Record<string, string> = {
    A1: "年度财报科目", B1: "隐藏列", C1: "预算额", D1: "实际额",
    A2: "单位：万元", B2: "SKIP", C2: "Target", D2: "Actual"
  };
  for (let r = 3; r <= 58; r += 1) {
    cells[`A${r}`] = `科目第${r}项`;
    cells[`B${r}`] = `隐藏${r}`;
    cells[`C${r}`] = String(r * 100);
    cells[`D${r}`] = `=C${r}*1.25`;
  }
  const sheet: EtWorksheetData = {
    sheetName: "华东战区汇总",
    cells,
    styles: {
      A1: { isBold: true, bgColor: "#dbeafe" },
      D3: { numFmt: "comma", decimalPlaces: 2, isBold: true, color: "#1d4ed8" }
    },
    hiddenRows: { 5: true },
    hiddenCols: { 1: true },
    rowHeights: { 1: 28, 2: 24 },
    colWidths: { 0: 150, 2: 120, 3: 130 },
    printSetup: {
      printArea: "A1:D55",
      printTitleRows: "$1:$2",
      orientation: "portrait",
      printGridlines: true,
      printHeadings: true
    }
  };
  return { selectedCoord: "A1", selectionEndCoord: "A1", activeSheetIndex: 0, sheets: [sheet] };
}

function verifyPaginationRepeatedTitlesAndHiddenSkip(): void {
  const state = buildMultiPageFixtureState();
  const result = paginateEtWorksheetForPrint(state);
  expect(result.pages.length).toBeGreaterThanOrEqual(2);
  expect([result.pageWidthPt, result.pageHeightPt]).toEqual([595, 842]);

  const page1 = result.pages[0];
  const page2 = result.pages[1];
  expect(page1.cols.map((c) => c.colLabel)).toEqual(["A", "C", "D"]);
  expect(page1.rows.some((r) => r.rowNumber === 5)).toBe(false);
  expect(page1.rows.some((r) => r.rowNumber === 56)).toBe(false);
  expect(page1.rows.slice(0, 2).map((r) => [r.rowNumber, r.isRepeatedTitle])).toEqual([[1, false], [2, false]]);
  expect(page1.rows.filter((r) => r.rowNumber === 1).length).toBe(1);
  expect(page2.rows.slice(0, 2).map((r) => [r.rowNumber, r.isRepeatedTitle])).toEqual([[1, true], [2, true]]);

  state.sheets[0].printSetup!.orientation = "landscape";
  const landResult = paginateEtWorksheetForPrint(state);
  expect([landResult.pageWidthPt, landResult.pageHeightPt]).toEqual([842, 595]);
  expect(landResult.pages.length).toBeGreaterThanOrEqual(result.pages.length);
}

function verifyPdfXrefExactByteOffsets(pdfBytes: Uint8Array): void {
  const ascii = new TextDecoder("latin1").decode(pdfBytes);
  expect(ascii.startsWith("%PDF-1.4\n")).toBe(true);
  expect(ascii.trimEnd().endsWith("%%EOF")).toBe(true);

  const startXrefMatch = ascii.match(/startxref\n(\d+)\n%%EOF/);
  expect(startXrefMatch).not.toBeNull();
  const xrefByteOffset = Number.parseInt(startXrefMatch![1], 10);
  const atXref = new TextDecoder("latin1").decode(pdfBytes.subarray(xrefByteOffset, xrefByteOffset + 5));
  expect(atXref).toBe("xref\n");

  const xrefTail = ascii.slice(xrefByteOffset);
  const entryMatches = Array.from(xrefTail.matchAll(/^(\d{10}) (\d{5}) ([nf]) $/gm));
  expect(entryMatches.length).toBeGreaterThanOrEqual(10);
  expect(entryMatches[0][3]).toBe("f");
  for (let idx = 1; idx < entryMatches.length; idx += 1) {
    expect(entryMatches[idx][3]).toBe("n");
    const objOffset = Number.parseInt(entryMatches[idx][1], 10);
    const expectedPrefix = `${idx} 0 obj\n`;
    const sliceStr = new TextDecoder("latin1").decode(pdfBytes.subarray(objOffset, objOffset + expectedPrefix.length));
    expect(sliceStr).toBe(expectedPrefix);
  }
}

async function verifyNativeVectorPdf14ExportAndCMapExtraction(): Promise<void> {
  const state = buildMultiPageFixtureState();
  const pdfBytes = exportEtStateToVectorPdfBytes(state);
  verifyPdfXrefExactByteOffsets(pdfBytes);

  const rawLatin = new TextDecoder("latin1").decode(pdfBytes);
  expect(rawLatin).toContain("/MediaBox [0 0 595 842]");
  expect(rawLatin).toContain("/Subtype /Type0");
  expect(rawLatin).toContain("/ToUnicode");
  expect(rawLatin).toContain("re f");
  expect(rawLatin).toContain("re S");

  const extractedPages = await extractRealPdfPagesFromBinary(pdfBytes, "et_report.pdf");
  expect(extractedPages.length).toBeGreaterThanOrEqual(2);
  const p1Joined = extractedPages[0].paragraphs.join(" ");
  const p2Joined = extractedPages[1].paragraphs.join(" ");
  expect(p1Joined).toContain("华东战区汇总");
  expect(p1Joined).toContain("年度财报科目");
  expect(p1Joined).toContain("375.00");
  expect(p1Joined).not.toContain("隐藏5");
  expect(p2Joined).toContain("年度财报科目");
  expect(p2Joined).toContain("单位：万元");
}

function verifyEnglishZeroChineseInPrintPreviewAndTitlesModals(): void {
  setLocale("en-US");
  const state = createInitialEtState();
  const sheet = getActiveWorksheet(state);
  for (let r = 8; r <= 52; r += 1) {
    sheet.cells[`A${r}`] = `Region_${r}`;
    sheet.cells[`B${r}`] = String(r * 50);
  }

  withP4MockDom((body) => {
    expect(applyCommandToEtSpreadsheet(state, "PrintTitle")).toBe(true);
    const titlesModal = body.querySelector("#et-print-titles-modal")!;
    expect(titlesModal).not.toBeNull();
    expect(/[\u4e00-\u9fff]/.test(dumpMockDomReadableText(titlesModal))).toBe(false);
    const titleInput = titlesModal.querySelector("#et-print-title-rows-input")!;
    titleInput.value = "$1:$2";
    titlesModal.querySelector("#et-print-title-ok-btn")!.click();
    expect(sheet.printSetup?.printTitleRows).toBe("$1:$2");

    expect(applyCommandToEtSpreadsheet(state, "PrintPreview")).toBe(true);
    const previewModal = body.querySelector("#et-print-preview-modal")!;
    expect(previewModal).not.toBeNull();
    expect(previewModal.querySelector("#et-pp-page-indicator")!.textContent).toContain("Page 1 of");
    expect(/[\u4e00-\u9fff]/.test(dumpMockDomReadableText(previewModal))).toBe(false);

    previewModal.querySelector("#et-pp-next-btn")!.click();
    expect(previewModal.querySelector("#et-pp-page-indicator")!.textContent).toContain("Page 2 of");
    expect(previewModal.querySelectorAll('[data-repeated-title="1"]').length).toBe(2);
    expect(/[\u4e00-\u9fff]/.test(dumpMockDomReadableText(previewModal))).toBe(false);

    previewModal.querySelector("#et-pp-orientation-btn")!.click();
    expect(sheet.printSetup?.orientation).toBe("landscape");
    expect(previewModal.querySelector("#et-pp-orientation-btn")!.textContent).toContain("Landscape");
    previewModal.querySelector("#et-pp-export-pdf-btn")!.click();
    expect(/[\u4e00-\u9fff]/.test(dumpMockDomReadableText(previewModal))).toBe(false);
  });
}

describe("Stage P4 ET 打印区域/顶端标题行 XLSX 双向往返、物理多页打印预览与原生矢量 PDF 1.4 导出", () => {
  afterEach(() => setLocale("zh-CN"));

  it("P4-1: SetPrintArea/ClearPrintArea/PrintGridlines/PrintHeadings/Orientation/PageBreakPreview 命令与蓝色虚线", verifyPrintCommandsAndDashedPageBreaks);
  it("P4-2: _xlnm.Print_Area、_xlnm.Print_Titles、<printOptions> 与 <pageSetup> 标准 OOXML XLSX 双向往返", verifyOoxmlPrintRoundtripAndExternalXmlImport);
  it("P4-3: 跨页物理分页自动重复顶端标题行、跳过隐藏行列与纵横纸张动态切换", verifyPaginationRepeatedTitlesAndHiddenSkip);
  it("P4-4: 原生矢量 %PDF-1.4 导出精确 xref 字节偏移、公式求值格式化与 /ToUnicode 中英文无损提取", verifyNativeVectorPdf14ExportAndCMapExtraction);
  it("P4-5: en-US 语言环境下打印标题弹窗与多页打印预览弹窗零中文残留校验", verifyEnglishZeroChineseInPrintPreviewAndTitlesModals);
});
