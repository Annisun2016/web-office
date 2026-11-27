import { describe, expect, it, vi } from "vitest";
import { ymdToExcelSerial1900 } from "../EtCellInputAndDateSystem";
import { applyInterchangeGridToSheet, convertPlainClipboardTextToGrid } from "../EtClipboardRichInterop";
import { matchesEtCustomFilterRule, openColumnAutoFilterPopup } from "../EtCombineFormulaAndFilter";
import { consolidateSheetRanges } from "../EtConsolidateAndWhatIfEngine";
import { ensureWorksheetRuntimeObjects, isCoordInsideRangeString } from "../EtContextualTabActivator";
import {
  openAdvancedTextToColumnsWizardDialog,
  openPageAndPrintSetupDialog,
  renderPivotFieldListTaskPane
} from "../EtCoreDialogsAndTaskPanes";
import { executeRemoveDuplicatesInRange, openTextToColumnsDialog } from "../EtDialogsAndDataTools";
import {
  executeEtReplaceAllCells,
  executeEtReplaceSingleCell,
  findEtMatchingCells
} from "../EtFindReplaceBar";
import {
  buildUnifiedFormulaCalcOptions,
  computeDynamicSpillProjectionMap,
  evaluateAdhocFormulaExpression,
  evaluateFormulaCellWithAst,
  evaluateFormulaRawValueWithAst,
  shiftFormulaReferences
} from "../EtFormulaEvaluator";
import { paginateEtWorksheetForPrint } from "../EtPrintAndVectorPdfEngine";
import { dispatchThroughEtUnifiedBus } from "../EtRuntimeCommandBus";
import { renameTableAcrossWorkbook, syncTableHeaderRenameAcrossWorkbook } from "../EtSheetNameAndTableRefHelper";
import { handleEtNativeShortcut } from "../EtShortcutsEngine";
import {
  applyCommandToEtSpreadsheet,
  createInitialEtState,
  recomputeSheetFilterHiddenRowsAndSync,
  renderEtSpreadsheetCanvas,
  type EtSpreadsheetState,
  type EtWorksheetData
} from "../EtSpreadsheetCanvas";
import { executeWorksheetSubtotalInsertion, removeWorksheetSubtotalsInRange } from "../EtCanvasParityRuntimeBridge";
import { renderFloatingObjectsAndSlicersOverlay } from "../EtCanvasRuntimeWidgets";
import { shiftSheetCellsMergesAndFormulas } from "../EtMergeAndFillExtras";
import { exportEtStateToXlsxBytes, importXlsxWorkbookFromBytes } from "../XlsxCodec";
import { encodeZipStoreArchive } from "../ZipArchiveCodec";

class MiniDomElement {
  public tagName: string;
  public id = "";
  public className = "";
  public textContent = "";
  public value = "";
  public type = "";
  public checked = false;
  public selected = false;
  public readOnly = false;
  public title = "";
  public placeholder = "";
  public rowSpan = 1;
  public colSpan = 1;
  public dataset: Record<string, string> = {};
  public style: Record<string, string> & { cssText: string } = { cssText: "" };
  public children: MiniDomElement[] = [];
  public parentElement: MiniDomElement | null = null;
  private attrs = new Map<string, string>();
  private listeners = new Map<string, Array<(ev: unknown) => void>>();
  public classList = {
    add: (...tokens: string[]): void => {
      const set = new Set(this.className.split(/\s+/).filter(Boolean));
      for (const tok of tokens) set.add(tok);
      this.className = Array.from(set).join(" ");
    },
    remove: (...tokens: string[]): void => {
      const drop = new Set(tokens);
      this.className = this.className.split(/\s+/).filter((item) => item && !drop.has(item)).join(" ");
    },
    toggle: (token: string, force?: boolean): boolean => {
      const has = this.className.split(/\s+/).filter(Boolean).includes(token);
      const next = force !== undefined ? force : !has;
      if (next) this.classList.add(token);
      else this.classList.remove(token);
      return next;
    },
    contains: (token: string): boolean => this.className.split(/\s+/).filter(Boolean).includes(token)
  };

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }

  public set innerHTML(html: string) {
    this.children = [];
    this.textContent = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    const tagRe = /<(input|select|button|textarea)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1>)/gi;
    for (const match of html.matchAll(tagRe)) {
      const child = new MiniDomElement(match[1]!);
      const attrStr = match[2] ?? "";
      const idM = attrStr.match(/\bid="([^"]+)"/i);
      const clsM = attrStr.match(/\bclass="([^"]+)"/i);
      const valM = attrStr.match(/\bvalue="([^"]*)"/i);
      const typeM = attrStr.match(/\btype="([^"]+)"/i);
      if (idM) child.id = idM[1]!;
      if (clsM) child.className = clsM[1]!;
      if (valM) child.value = valM[1]!;
      if (typeM) child.type = typeM[1]!;
      if (/\bchecked\b/i.test(attrStr)) child.checked = true;
      child.textContent = (match[3] ?? "").replace(/<[^>]+>/g, "").trim();
      if (child.tagName === "SELECT") {
        for (const optM of (match[3] ?? "").matchAll(/<option\b([^>]*)>([\s\S]*?)<\/option>/gi)) {
          const opt = new MiniDomElement("option");
          const ov = (optM[1] ?? "").match(/\bvalue="([^"]*)"/i);
          opt.value = ov ? ov[1]! : optM[2]!.trim();
          opt.textContent = optM[2]!.trim();
          child.appendChild(opt);
        }
        if (!child.value && child.children[0]) child.value = child.children[0].value;
      }
      this.appendChild(child);
    }
  }

  public get innerHTML(): string {
    return this.textContent;
  }

  public appendChild<TNode extends MiniDomElement>(node: TNode): TNode {
    if (node && typeof node === "object" && "tagName" in node) {
      node.parentElement = this;
      this.children.push(node);
    }
    return node;
  }

  public append(...nodes: Array<MiniDomElement | string>): void {
    for (const item of nodes) {
      if (typeof item === "string") {
        const span = new MiniDomElement("#text");
        span.textContent = item;
        this.appendChild(span);
      } else {
        this.appendChild(item);
      }
    }
  }

  public replaceChildren(...nodes: MiniDomElement[]): void {
    this.children = [];
    for (const item of nodes) this.appendChild(item);
  }

  public remove(): void {
    if (!this.parentElement) return;
    this.parentElement.children = this.parentElement.children.filter((ch) => ch !== this);
    this.parentElement = null;
  }

  public setAttribute(name: string, val: string): void {
    this.attrs.set(name, val);
    if (name === "id") this.id = val;
    if (name === "class") this.className = val;
  }

  public getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.attrs.delete(name);
  }

  public addEventListener(event: string, cb: (ev: unknown) => void): void {
    const list = this.listeners.get(event) ?? [];
    list.push(cb);
    this.listeners.set(event, list);
  }

  public removeEventListener(event: string, cb: (ev: unknown) => void): void {
    const list = this.listeners.get(event);
    if (list) this.listeners.set(event, list.filter((fn) => fn !== cb));
  }

  public dispatchEvent(ev: { type: string; stopPropagation?: () => void; preventDefault?: () => void }): boolean {
    const payload = {
      stopPropagation: () => undefined,
      preventDefault: () => undefined,
      target: this,
      ...ev
    };
    for (const fn of this.listeners.get(ev.type) ?? []) fn(payload);
    return true;
  }

  public click(): void {
    if (this.type === "checkbox") this.checked = !this.checked;
    this.dispatchEvent({ type: "click" });
    if (this.type === "checkbox") this.dispatchEvent({ type: "change" });
  }

  public focus(): void {}
  public blur(): void {}
  public select(): void {}
  public scrollIntoView(): void {}
  public getBoundingClientRect(): { top: number; left: number; bottom: number; right: number; width: number; height: number } {
    return { top: 20, left: 20, bottom: 44, right: 120, width: 100, height: 24 };
  }

  private matchesSelector(sel: string): boolean {
    const trimmed = sel.trim();
    if (trimmed.startsWith("#")) return this.id === trimmed.slice(1);
    if (trimmed.startsWith(".")) return this.classList.contains(trimmed.slice(1));
    const attrM = trimmed.match(/^([a-z0-9]+)?\[data-coord="([^"]+)"\]$/i);
    if (attrM) {
      const tagOk = !attrM[1] || this.tagName === attrM[1].toUpperCase();
      return tagOk && this.dataset.coord === attrM[2];
    }
    return this.tagName === trimmed.toUpperCase();
  }

  public querySelector<TElem = MiniDomElement>(selector: string): TElem | null {
    return (this.querySelectorAll<TElem>(selector)[0] ?? null);
  }

  public querySelectorAll<TElem = MiniDomElement>(selector: string): TElem[] {
    const parts = selector.split(",").map((part) => part.trim()).filter(Boolean);
    const out: MiniDomElement[] = [];
    const visit = (node: MiniDomElement): void => {
      for (const child of node.children) {
        if (parts.some((sel) => child.matchesSelector(sel))) out.push(child);
        visit(child);
      }
    };
    visit(this);
    return out as unknown as TElem[];
  }

  public closest(selector: string): MiniDomElement | null {
    let cur: MiniDomElement | null = this;
    while (cur) {
      if (cur.matchesSelector(selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }
}

function createMockDocAndWindow(body: MiniDomElement): { mockDoc: Record<string, unknown>; mockWin: Record<string, unknown> } {
  const mockDoc = {
    body,
    activeElement: body,
    createElement: (tag: string) => new MiniDomElement(tag),
    createElementNS: (_ns: string, tag: string) => new MiniDomElement(tag),
    createTextNode: (txt: string) => Object.assign(new MiniDomElement("#text"), { textContent: txt }),
    getElementById: (id: string) => body.querySelector(`#${id}`),
    querySelector: (sel: string) => body.querySelector(sel),
    querySelectorAll: (sel: string) => body.querySelectorAll(sel),
    addEventListener: () => undefined,
    removeEventListener: () => undefined
  };
  const mockWin = {
    innerWidth: 1280,
    innerHeight: 800,
    setTimeout: (fn: () => void) => { fn(); return 1; },
    clearTimeout: () => undefined,
    requestAnimationFrame: (fn: () => void) => { fn(); return 1; },
    addEventListener: () => undefined,
    removeEventListener: () => undefined
  };
  return { mockDoc, mockWin };
}

function withMiniDom<TResult>(run: (body: MiniDomElement) => TResult): TResult {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const body = new MiniDomElement("body");
  const { mockDoc, mockWin } = createMockDocAndWindow(body);
  (globalThis as Record<string, unknown>).document = mockDoc;
  (globalThis as Record<string, unknown>).window = mockWin;
  try {
    return run(body);
  } finally {
    if (prevDoc === undefined) delete (globalThis as Record<string, unknown>).document;
    else (globalThis as Record<string, unknown>).document = prevDoc;
    if (prevWin === undefined) delete (globalThis as Record<string, unknown>).window;
    else (globalThis as Record<string, unknown>).window = prevWin;
  }
}

function makeKeyEvent(key: string, mods: Partial<{ ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean; code: string }> = {}): KeyboardEvent {
  return {
    key,
    code: mods.code ?? "",
    ctrlKey: Boolean(mods.ctrlKey),
    metaKey: Boolean(mods.metaKey),
    shiftKey: Boolean(mods.shiftKey),
    altKey: Boolean(mods.altKey),
    preventDefault: vi.fn(),
    stopPropagation: vi.fn()
  } as unknown as KeyboardEvent;
}

function createSalesTableFixture(): { sheet: EtWorksheetData; state: EtSpreadsheetState } {
  const sheet: EtWorksheetData = {
    sheetName: "Sheet1",
    cells: {
      A1: "Product", B1: "Price", C1: "Qty", D1: "Amount",
      A2: "Pen", B2: "5", C2: "10", D2: "=[@Price]*[@Qty]",
      A3: "Book", B3: "20", C3: "3", D3: "=[@Price]*[@Qty]",
      A4: "Total", B4: "25", C4: "13", D4: "=SUM(SalesTbl[Amount])",
      F1: "=SUM(SalesTbl[Amount])",
      F2: "=ROWS(SalesTbl[#All])",
      F3: "=ROWS(SalesTbl[#Data])",
      F4: "=COLUMNS(SalesTbl[#Headers])",
      F5: "= SalesTbl[#Totals] "
    },
    styles: {},
    runtimeObjects: {
      pivotTables: [],
      tables: [{ id: "t1", displayName: "SalesTbl", range: "A1:D4", hasHeaderRow: true, hasTotalRow: true, bandedRows: true }],
      slicers: [],
      sparklines: {},
      floatingObjects: [],
      conditionalRules: [],
      validationRules: {}
    }
  };
  const state: EtSpreadsheetState = {
    ...createInitialEtState(),
    selectedCoord: "A2",
    selectionEndCoord: "A2",
    activeSheetIndex: 0,
    sheets: [sheet]
  };
  return { sheet, state };
}

function verifyStructuredTableRefsAndRename(): void {
  const { sheet, state } = createSalesTableFixture();
  const calcOpts = buildUnifiedFormulaCalcOptions(sheet, state.sheets);
  expect(evaluateFormulaCellWithAst("D2", sheet.cells, false, 0, undefined, undefined, calcOpts)).toBe("50");
  expect(evaluateFormulaCellWithAst("D3", sheet.cells, false, 0, undefined, undefined, calcOpts)).toBe("60");
  expect(evaluateFormulaCellWithAst("F1", sheet.cells, false, 0, undefined, undefined, calcOpts)).toBe("110");
  expect(evaluateFormulaCellWithAst("F2", sheet.cells, false, 0, undefined, undefined, calcOpts)).toBe("4");
  expect(evaluateFormulaCellWithAst("F3", sheet.cells, false, 0, undefined, undefined, calcOpts)).toBe("2");
  expect(evaluateFormulaCellWithAst("F4", sheet.cells, false, 0, undefined, undefined, calcOpts)).toBe("4");
  expect(evaluateFormulaRawValueWithAst("F5", sheet.cells, 0, undefined, undefined, calcOpts)).toEqual([["Total", 25, 13, 110]]);

  dispatchThroughEtUnifiedBus(state, sheet, ["A2"], "TableName", "Orders2026", "CT_TableTool");
  expect(sheet.runtimeObjects!.tables[0]!.displayName).toBe("Orders2026");
  expect(sheet.cells.F1).toBe("=SUM(Orders2026[Amount])");

  renameTableAcrossWorkbook(state.sheets, state.definedNames, "Orders2026", "OrdersFinal");
  expect(sheet.cells.F1).toBe("=SUM(OrdersFinal[Amount])");

  const oldHeader = sheet.cells.B1!;
  sheet.cells.B1 = "UnitPrice";
  syncTableHeaderRenameAcrossWorkbook(state.sheets, sheet, "B1", oldHeader, "UnitPrice", state.definedNames);
  expect(sheet.cells.D2).toBe("=[@UnitPrice]*[@Qty]");
  const updatedOpts = buildUnifiedFormulaCalcOptions(sheet, state.sheets);
  expect(evaluateFormulaCellWithAst("F1", sheet.cells, false, 0, undefined, undefined, updatedOpts)).toBe("110");
}

async function verifySharedFormulaPrescan(): Promise<void> {
  const encoder = new TextEncoder();
  const contentTypes = `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>`;
  const rootRels = `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`;
  const wbXml = `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="SharedUp" sheetId="1" r:id="rId1"/></sheets></workbook>`;
  const wbRels = `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`;
  const sheetXml = `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
    <row r="2"><c r="A2"><v>10</v></c><c r="B2"><v>5</v></c><c r="C2"><f t="shared" si="0"/><v>15</v></c></row>
    <row r="3"><c r="A3"><v>20</v></c><c r="B3"><v>7</v></c><c r="C3"><f t="shared" si="0"/><v>27</v></c></row>
    <row r="5"><c r="A5"><v>40</v></c><c r="B5"><v>9</v></c><c r="C5"><f t="shared" ref="C2:C5" si="0">A5+B5</f><v>49</v></c></row>
  </sheetData></worksheet>`;
  const zipBytes = encodeZipStoreArchive([
    { fileName: "[Content_Types].xml", content: encoder.encode(contentTypes) },
    { fileName: "_rels/.rels", content: encoder.encode(rootRels) },
    { fileName: "xl/workbook.xml", content: encoder.encode(wbXml) },
    { fileName: "xl/_rels/workbook.xml.rels", content: encoder.encode(wbRels) },
    { fileName: "xl/worksheets/sheet1.xml", content: encoder.encode(sheetXml) }
  ]);
  const imported = await importXlsxWorkbookFromBytes(zipBytes);
  const cells = imported.sheets[0]!.cells;
  expect(cells.C2).toBe("=A2+B2");
  expect(cells.C3).toBe("=A3+B3");
  expect(cells.C5).toBe("=A5+B5");
  cells.A2 = "100";
  expect(evaluateFormulaCellWithAst("C2", cells)).toBe("105");
}

function buildBlankVsFormulaEmptyCells(): Record<string, string> {
  return {
    A1: '=""', B1: "10",
    A2: '=""', B2: "20",
    B3: "30",
    B4: "40",
    A5: "ItemA", B5: "50",
    A6: "100", B6: "60",
    C1: '=COUNTIF(A1:A6, "=")',
    C2: '=COUNTIF(A1:A6, "<>")',
    C3: '=COUNTIF(A1:A6, "")',
    C4: '=COUNTIF(A1:A6, "*")',
    C5: '=COUNTIF(A1:A6, "?*")',
    C6: '=SUMIF(A1:A6, "=", B1:B6)',
    C7: '=SUMIF(A1:A6, "*", B1:B6)',
    C8: '=SUMIFS(B1:B6, A1:A6, "<>")',
    C9: '=AVERAGEIFS(B1:B6, A1:A6, "=")',
    C10: '=MAXIFS(B1:B6, A1:A6, "*")',
    C11: '=MINIFS(B1:B6, A1:A6, "=")',
    D1: '=COUNTIF(A1:A5000, "=")',
    D2: '=COUNTIF(A1:A5000, "<>")',
    D3: '=COUNTIF(A1:A5000, "*")',
    D4: '=MAXIFS(B1:B5000, A1:A5000, "*")',
    D5: '=SUMIFS(B1:B5000, A1:A5000, "=")'
  };
}

function verifyProtectedUnlockedEditing(sheet: EtWorksheetData, state: EtSpreadsheetState): void {
  const grid = convertPlainClipboardTextToGrid("88\t99");
  expect(applyInterchangeGridToSheet(sheet, "B2", grid)).toBe(2);
  expect(sheet.cells.B2).toBe("88");
  expect(sheet.cells.C2).toBe("99");
  expect(sheet.styles.B2?.isLocked).toBe(false);
  expect(applyInterchangeGridToSheet(sheet, "A1", grid)).toBe(0);
  expect(sheet.cells.A1).toBe("Header");

  const noopCallbacks = {
    onTriggerCommand: vi.fn(),
    onRefreshCanvas: vi.fn(),
    onBeforeMutate: vi.fn(),
    onAfterMutate: vi.fn()
  };
  state.selectedCoord = "B2";
  state.selectionAnchorCoord = "B2";
  state.selectionEndCoord = "B3";
  handleEtNativeShortcut(makeKeyEvent("d", { ctrlKey: true }), state, sheet, noopCallbacks);
  expect(sheet.cells.B3).toBe("88");

  state.selectedCoord = "C2";
  state.selectionAnchorCoord = "C2";
  state.selectionEndCoord = "D2";
  handleEtNativeShortcut(makeKeyEvent("r", { ctrlKey: true }), state, sheet, noopCallbacks);
  expect(sheet.cells.D2).toBe("99");

  state.selectedCoord = "C3";
  state.selectionAnchorCoord = "C3";
  state.selectionEndCoord = "C3";
  handleEtNativeShortcut(makeKeyEvent(";", { ctrlKey: true, code: "Semicolon" }), state, sheet, noopCallbacks);
  expect(Number(sheet.cells.C3)).toBeGreaterThan(40000);
  handleEtNativeShortcut(makeKeyEvent("Delete"), state, sheet, noopCallbacks);
  expect(sheet.cells.C3).toBeUndefined();

  state.selectedCoord = "B3";
  state.selectionAnchorCoord = "B3";
  state.selectionEndCoord = "B3";
  expect(applyCommandToEtSpreadsheet(state, "AutoSum")).toBe(true);
  expect(sheet.cells.B3).toBe("=SUM(B1:B2)");
}

function verifyProtectedDataToolsBlocked(sheet: EtWorksheetData, state: EtSpreadsheetState): void {
  executeRemoveDuplicatesInRange(sheet, { minRow: 1, maxRow: 3, minCol: 0, maxCol: 0 });
  expect(sheet.cells.A2).toBe("a,b");

  withMiniDom((body) => {
    openTextToColumnsDialog(sheet, { minRow: 2, maxRow: 2, minCol: 0, maxCol: 0 }, () => undefined);
    expect(body.children.length).toBe(0);
    openAdvancedTextToColumnsWizardDialog(sheet, { minRow: 2, maxRow: 2, minCol: 0, maxCol: 0 }, () => undefined);
    expect(body.children.length).toBe(0);

    const pivotEntry = {
      id: "pt1",
      name: "PT1",
      sourceSheetName: "ProtSheet",
      sourceRange: "A1:B2",
      targetRange: "F1:G3",
      rowField: "Header",
      valueField: "10",
      summaryType: "SUM" as const
    };
    sheet.cells.F1 = "LockedPivot";
    const pane = renderPivotFieldListTaskPane(state, sheet, pivotEntry, () => undefined, () => undefined);
    pane.querySelector<HTMLButtonElement>(".et-pt-apply-btn")?.click();
    expect(sheet.cells.F1).toBe("LockedPivot");

    const rt = ensureWorksheetRuntimeObjects(sheet);
    rt.slicers.push({
      id: "sl1", caption: "Header", field: "Header",
      options: ["a,b", "other"], selectedValues: ["a,b", "other"], anchorCoord: "H1"
    });
    const filterSpy = vi.fn();
    const tray = renderFloatingObjectsAndSlicersOverlay(sheet, () => undefined, filterSpy);
    tray?.querySelector<HTMLButtonElement>("button")?.click();
    expect(filterSpy).not.toHaveBeenCalled();
  });
}

async function verifySpecialSheetNameRoundTrip(): Promise<void> {
  const s1: EtWorksheetData = { sheetName: "Sales!2026", cells: { A1: "120", B1: "=LocalRate*A1" }, styles: {} };
  const s2: EtWorksheetData = { sheetName: "Q1's Data", cells: { A1: "80", B1: "='Sales!2026'!A1 + A1" }, styles: {} };
  const s3: EtWorksheetData = { sheetName: "Dept (A)", cells: { A1: "10" }, styles: {} };
  const s4: EtWorksheetData = { sheetName: "Dept (B)", cells: { A1: "25" }, styles: {} };
  const s5: EtWorksheetData = {
    sheetName: "Dept (C)",
    cells: { A1: "35", C1: "=SUM('Dept (A)':'Dept (C)'!A1)", C2: "='Q1''s Data'!B1" },
    styles: {}
  };
  const state: EtSpreadsheetState = {
    ...createInitialEtState(),
    activeSheetIndex: 4,
    sheets: [s1, s2, s3, s4, s5],
    definedNames: { "'Sales!2026'!LocalRate": "=0.5" }
  };
  const allMap = Object.fromEntries(state.sheets.map((sh) => [sh.sheetName, sh.cells]));
  expect(evaluateFormulaCellWithAst("B1", s1.cells, false, 0, allMap, state.definedNames, { currentSheetName: "Sales!2026" })).toBe("60");
  expect(evaluateFormulaCellWithAst("C1", s5.cells, false, 0, allMap, state.definedNames, { currentSheetName: "Dept (C)" })).toBe("70");
  expect(evaluateFormulaCellWithAst("C2", s5.cells, false, 0, allMap, state.definedNames, { currentSheetName: "Dept (C)" })).toBe("200");
  expect(isCoordInsideRangeString("A2", "'Sales!2026'!$A$1:$B$3")).toBe(true);

  const consRes = consolidateSheetRanges(state, ["'Sales!2026'!A1:A1", "'Q1''s Data'!A1:A1"], "SUM", false, false, "D1");
  expect(consRes.rowsWritten).toBe(1);
  expect(s5.cells.D1).toBe("200");

  const reimported = await importXlsxWorkbookFromBytes(exportEtStateToXlsxBytes(state));
  expect(Object.keys(reimported.definedNames)).toContain("'Sales!2026'!LocalRate");
  expect(Object.keys(reimported.definedNames)).not.toContain("Sales!2026!LocalRate");
  const reMap = Object.fromEntries(reimported.sheets.map((sh) => [sh.sheetName, sh.cells]));
  expect(
    evaluateFormulaCellWithAst("B1", reimported.sheets[0]!.cells, false, 0, reMap, reimported.definedNames, {
      currentSheetName: "Sales!2026"
    })
  ).toBe("60");
}

function createAutoFilterReportSheet(): EtWorksheetData {
  const may1 = String(ymdToExcelSerial1900(2026, 5, 1)!);
  const may15 = String(ymdToExcelSerial1900(2026, 5, 15)!);
  return {
    sheetName: "Report",
    isAutoFilterEnabled: true,
    autoFilterRef: "A3:C5",
    cells: {
      A1: "Report Banner", A2: "Subtitle",
      A3: "Item", B3: "Date", C3: "Margin",
      A4: "Alpha", B4: may1, C4: "0.08",
      A5: "Beta", B5: may15, C5: "0.18"
    },
    styles: {
      B4: { numFmt: "date" }, B5: { numFmt: "date" },
      C4: { numFmt: "percent", decimalPlaces: 1 }, C5: { numFmt: "percent", decimalPlaces: 1 }
    },
    autoFilterCustomByCol: {
      1: { op1: "gte", val1: "2026-05-10" },
      2: { op1: "gt", val1: "10%" }
    }
  };
}

function verifyAutoFilterDatePercentAndRef(): void {
  const sheet = createAutoFilterReportSheet();
  const state: EtSpreadsheetState = { ...createInitialEtState(), activeSheetIndex: 0, sheets: [sheet] };
  expect(matchesEtCustomFilterRule("2026-05-15", { op1: "gte", val1: "2026-05-10" })).toBe(true);
  expect(matchesEtCustomFilterRule("8.0%", { op1: "gt", val1: "10%" })).toBe(false);
  expect(matchesEtCustomFilterRule("18.0%", { op1: "gt", val1: "10%" })).toBe(true);

  withMiniDom((body) => {
    const canvas = renderEtSpreadsheetCanvas(state, () => undefined, () => undefined);
    body.appendChild(canvas as unknown as MiniDomElement);
    recomputeSheetFilterHiddenRowsAndSync(state, sheet, false);
    expect(sheet.filterHiddenRows?.[1]).toBeUndefined();
    expect(sheet.filterHiddenRows?.[3]).toBeUndefined();
    expect(sheet.filterHiddenRows?.[4]).toBe(true);
    expect(sheet.filterHiddenRows?.[5]).toBeUndefined();

    const anchor = new MiniDomElement("button");
    openColumnAutoFilterPopup(anchor as unknown as HTMLElement, sheet, 1, 10, new Set(), () => undefined);
    const labels = body.querySelector("#wo-et-autofilter-popup")?.querySelectorAll<MiniDomElement>("label") ?? [];
    const labelTexts = labels.map((lbl) => lbl.children.map((ch) => ch.textContent).join(""));
    expect(labelTexts.some((txt) => txt.includes("2026-05-01"))).toBe(true);
    expect(labelTexts.some((txt) => txt.includes("Report Banner"))).toBe(false);
  });
}

function createFindReplaceFixtureState(): { sheet: EtWorksheetData; state: EtSpreadsheetState } {
  const sheet: EtWorksheetData = {
    sheetName: "FindSheet",
    cells: { A1: "=SUM(B1:B2)", B1: "15", B2: "15", C1: "30", C2: "300", D1: "=[1]Ext!A1+10" },
    styles: {},
    externalFormulaCache: { D1: "999" },
    externalFormulaStrCoords: { D1: false },
    runtimeObjects: {
      pivotTables: [], tables: [], slicers: [], sparklines: {}, floatingObjects: [], conditionalRules: [],
      validationRules: {
        C1: { type: "WHOLE_NUMBER", operator: "BETWEEN", formula1: "1", formula2: "50", allowBlank: true, errorStyle: "STOP" }
      }
    }
  };
  return { sheet, state: { ...createInitialEtState(), activeSheetIndex: 0, sheets: [sheet] } };
}

function verifyFindReplaceModes(): void {
  const { sheet, state } = createFindReplaceFixtureState();
  expect(findEtMatchingCells(state, 5, 5, "30", false, { lookIn: "values", matchEntireCell: true })).toEqual(["A1", "C1"]);
  expect(findEtMatchingCells(state, 5, 5, "SUM", false, { lookIn: "values" })).toEqual([]);
  expect(findEtMatchingCells(state, 5, 5, "SUM", false, { lookIn: "formulas" })).toEqual(["A1"]);

  const valReplace = executeEtReplaceAllCells(state, 5, 5, "30", "45", false, undefined, undefined, {
    lookIn: "values",
    matchEntireCell: true
  });
  expect(valReplace.replacedCount).toBe(1);
  expect(sheet.cells.A1).toBe("=SUM(B1:B2)");
  expect(sheet.cells.C1).toBe("45");
  expect(sheet.cells.C2).toBe("300");

  const blockedDv = executeEtReplaceSingleCell(state, "C1", "45", "999", false, undefined, undefined, { lookIn: "values" });
  expect(blockedDv).toBe(false);
  expect(sheet.cells.C1).toBe("45");

  const formulaReplaced = executeEtReplaceSingleCell(state, "D1", "[1]Ext!A1", "B1", false, undefined, undefined, {
    lookIn: "formulas"
  });
  expect(formulaReplaced).toBe(true);
  expect(sheet.cells.D1).toBe("=B1+10");
  expect(sheet.externalFormulaCache?.D1).toBeUndefined();
}

describe("R24-W2-01：隐式交集 @、智能表结构化引用与全 Token 消费校验", () => {
  it("精确求值一元隐式交集算子 @（标量原样、单列同行、单行同列、整列及非交集 #VALUE!）", () => {
    const cells: Record<string, string> = {
      A1: "10", A2: "20", A3: "30", A4: "40",
      B1: "100", C1: "200", D1: "300",
      C3: "=@A1:A4", D2: "=@B1:D1", E5: "=@A1:A3", F2: "=@A1:B3",
      G1: "=@42", G2: '=@"Office"', G3: "=@A:A"
    };
    expect(evaluateFormulaCellWithAst("C3", cells)).toBe("30");
    expect(evaluateFormulaCellWithAst("D2", cells)).toBe("300");
    expect(evaluateFormulaCellWithAst("E5", cells)).toBe("#VALUE!");
    expect(evaluateFormulaCellWithAst("F2", cells)).toBe("#VALUE!");
    expect(evaluateFormulaCellWithAst("G1", cells)).toBe("42");
    expect(evaluateFormulaCellWithAst("G2", cells)).toBe("Office");
    expect(evaluateFormulaCellWithAst("G3", cells)).toBe("30");
  });

  it("支持智能表结构化引用 Table1[Col]、#All/#Data/#Headers/#Totals、[@Col] 及表重命名/列头联动", () => {
    verifyStructuredTableRefsAndRename();
  });

  it("全 Token 消费校验：非法尾部残余 token 与未知连续运算符返回 #ERROR! 绝不静默吞掉", () => {
    const cells: Record<string, string> = {
      A1: "10", B1: "=1 + * 2", B2: "=A1 999", B3: "=1 + 2)", B4: "=10 +", B5: "=()"
    };
    expect(evaluateFormulaCellWithAst("B1", cells)).toBe("#ERROR!");
    expect(evaluateFormulaCellWithAst("B2", cells)).toBe("#ERROR!");
    expect(evaluateFormulaCellWithAst("B3", cells)).toBe("#ERROR!");
    expect(evaluateFormulaCellWithAst("B4", cells)).toBe("#ERROR!");
    expect(evaluateFormulaCellWithAst("B5", cells)).toBe("#ERROR!");
    expect(evaluateAdhocFormulaExpression("=SUM(1, 2) )", cells)).toBe("#ERROR!");
  });
});

describe("R24-W2-02：XLSX 共享公式两趟无序展开与动态端点范围算子 :", () => {
  it("向上/向左填充导致从属格 si 出现在主定义格之前时，双趟预扫描 100% 展开共享公式", async () => {
    await verifySharedFormulaPrescan();
  });

  it("支持动态端点范围算子 A1:INDEX(...)、INDEX(...):A4、OFFSET(...):B4 及左端点复制平移", () => {
    const cells: Record<string, string> = {
      A1: "10", A2: "20", A3: "30", A4: "40", A5: "50",
      B1: "1", B2: "2", B3: "3", B4: "4",
      D1: "=SUM(A1:INDEX(A1:A5, 3))",
      D2: "=SUM(INDEX(A1:A5, 2):A4)",
      D3: "=SUM(OFFSET(A1, 1, 0):B4)"
    };
    expect(evaluateFormulaCellWithAst("D1", cells)).toBe("60");
    expect(evaluateFormulaCellWithAst("D2", cells)).toBe("90");
    expect(evaluateFormulaCellWithAst("D3", cells)).toBe("99");
    expect(shiftFormulaReferences("=SUM(A2:INDEX($A$1:$A$5,3))", 1, 0)).toBe("=SUM(A3:INDEX($A$1:$A$5,3))");
    expect(shiftFormulaReferences("=SUM(INDEX($A$1:$A$5,1):A3)", 2, 1)).toBe("=SUM(INDEX($A$1:$A$5,1):B5)");
  });
});

describe("R24-W2-03：条件统计函数严格区分物理未定义空白与公式空串 =\"\"", () => {
  it("在稠密区域与超 4096 格稀疏大区域下精确区分 Blank 与 =\"\"", () => {
    const cells = buildBlankVsFormulaEmptyCells();
    expect(evaluateFormulaCellWithAst("C1", cells)).toBe("2");
    expect(evaluateFormulaCellWithAst("C2", cells)).toBe("4");
    expect(evaluateFormulaCellWithAst("C3", cells)).toBe("4");
    expect(evaluateFormulaCellWithAst("C4", cells)).toBe("3");
    expect(evaluateFormulaCellWithAst("C5", cells)).toBe("1");
    expect(evaluateFormulaCellWithAst("C6", cells)).toBe("70");
    expect(evaluateFormulaCellWithAst("C7", cells)).toBe("80");
    expect(evaluateFormulaCellWithAst("C8", cells)).toBe("140");
    expect(evaluateFormulaCellWithAst("C9", cells)).toBe("35");
    expect(evaluateFormulaCellWithAst("C10", cells)).toBe("50");
    expect(evaluateFormulaCellWithAst("C11", cells)).toBe("30");
    expect(evaluateFormulaCellWithAst("D1", cells)).toBe("4996");
    expect(evaluateFormulaCellWithAst("D2", cells)).toBe("4");
    expect(evaluateFormulaCellWithAst("D3", cells)).toBe("3");
    expect(evaluateFormulaCellWithAst("D4", cells)).toBe("50");
    expect(evaluateFormulaCellWithAst("D5", cells)).toBe("70");
  });
});

function verifyDays360YearfracAndEdate(): void {
  const cells: Record<string, string> = {
    D1: '=DAYS360("2026-03-01", "2026-01-01")',
    D2: '=DAYS360("2026-01-29", "2026-03-31", FALSE)',
    D3: '=DAYS360("2026-01-29", "2026-03-31", TRUE)',
    D4: '=DAYS360("2026-02-28", "2026-03-31", FALSE)',
    Y0: '=YEARFRAC("2024-01-01", "2024-07-01", 0)',
    Y1: '=YEARFRAC("2024-01-01", "2025-01-01", 1)',
    Y2: '=YEARFRAC("2026-01-01", "2026-07-01", 2)',
    Y3: '=YEARFRAC("2026-01-01", "2027-01-01", 3)',
    Y4: '=YEARFRAC("2026-01-29", "2026-03-31", 4)',
    Y_ERR1: '=YEARFRAC("2026-01-01", "2026-07-01", -1)',
    Y_ERR2: '=YEARFRAC("2026-01-01", "2026-07-01", 5)',
    E_ERR1: '=EDATE("1900-02-15", -3)',
    E_ERR2: '=EOMONTH("1900-01-15", -1)'
  };
  expect(evaluateFormulaRawValueWithAst("D1", cells)).toBe(-60);
  expect(evaluateFormulaRawValueWithAst("D2", cells)).toBe(62);
  expect(evaluateFormulaRawValueWithAst("D3", cells)).toBe(61);
  expect(evaluateFormulaRawValueWithAst("D4", cells)).toBe(30);
  expect(evaluateFormulaRawValueWithAst("Y0", cells)).toBe(0.5);
  expect(evaluateFormulaRawValueWithAst("Y1", cells)).toBe(1);
  expect(Number(evaluateFormulaRawValueWithAst("Y2", cells))).toBeCloseTo(181 / 360, 10);
  expect(evaluateFormulaRawValueWithAst("Y3", cells)).toBe(1);
  expect(Number(evaluateFormulaRawValueWithAst("Y4", cells))).toBeCloseTo(61 / 360, 10);
  expect(evaluateFormulaCellWithAst("Y_ERR1", cells)).toBe("#NUM!");
  expect(evaluateFormulaCellWithAst("Y_ERR2", cells)).toBe("#NUM!");
  expect(evaluateFormulaCellWithAst("E_ERR1", cells)).toBe("#NUM!");
  expect(evaluateFormulaCellWithAst("E_ERR2", cells)).toBe("#NUM!");
}

describe("R24-W2-04：WORKDAY/WORKDAY.INTL 序列号、DAYS360/YEARFRAC 精确准则与 EDATE/EOMONTH #NUM!", () => {
  it("WORKDAY 与 WORKDAY.INTL 返回标准 Excel 1900 序列号 number 且可参与算术运算", () => {
    const cells: Record<string, string> = {
      A1: '=WORKDAY("2026-05-01", 5)',
      A2: '=WORKDAY.INTL("2026-05-01", 5, 1, {"2026-05-04"})',
      A3: "=A1 + 1"
    };
    const expectedMay8 = ymdToExcelSerial1900(2026, 5, 8)!;
    const expectedMay11 = ymdToExcelSerial1900(2026, 5, 11)!;
    expect(evaluateFormulaRawValueWithAst("A1", cells)).toBe(expectedMay8);
    expect(typeof evaluateFormulaRawValueWithAst("A1", cells)).toBe("number");
    expect(evaluateFormulaRawValueWithAst("A2", cells)).toBe(expectedMay11);
    expect(evaluateFormulaRawValueWithAst("A3", cells)).toBe(expectedMay8 + 1);
  });

  it("DAYS360 美式 NASD / 欧式精确计算并保留负号，YEARFRAC 覆盖 basis 0..4，EDATE/EOMONTH 下溢返回 #NUM!", () => {
    verifyDays360YearfracAndEdate();
  });
});

describe("R24-W2-05：受保护工作表 isLocked === false 解锁区放行与数据工具锁定区拦截", () => {
  it("受保护表下粘贴、Ctrl+D/R/;/Alt+=/Delete 与工具栏求和在解锁区放行，在锁定区及数据工具严格拦截", () => {
    const sheet: EtWorksheetData = {
      sheetName: "ProtSheet",
      isProtected: true,
      cells: { A1: "Header", A2: "a,b", B1: "10", B2: "20", B3: "", C2: "Seed" },
      styles: {
        B2: { isLocked: false }, B3: { isLocked: false },
        C2: { isLocked: false }, C3: { isLocked: false }, D2: { isLocked: false }
      }
    };
    const state: EtSpreadsheetState = {
      ...createInitialEtState(),
      selectedCoord: "B2", selectionAnchorCoord: "B2", selectionEndCoord: "B3",
      activeSheetIndex: 0, sheets: [sheet]
    };
    verifyProtectedUnlockedEditing(sheet, state);
    verifyProtectedDataToolsBlocked(sheet, state);
  });
});

describe("R24-W2-06：特殊字符表名 'Sales!2026' / 'Q1''s Data' / 3D 双引号端全链路", () => {
  it("含 !、单引号与括号的表名支持公式求值、3D 双端引号、合并计算与局部名称 XLSX 无损往返", async () => {
    await verifySpecialSheetNameRoundTrip();
  });
});

async function verifyPrintSetupDialogAndPagination(): Promise<void> {
  const sheet: EtWorksheetData = {
    sheetName: "PrintSheet",
    cells: { A1: "Title1", A2: "Title2", A3: "Body1", D10: "End" },
    styles: {}
  };
  const state: EtSpreadsheetState = { ...createInitialEtState(), activeSheetIndex: 0, sheets: [sheet] };
  withMiniDom((body) => {
    openPageAndPrintSetupDialog(sheet, "A1:D10", () => undefined);
    body.querySelector<MiniDomElement>("#et-pr-orient")!.value = "landscape";
    body.querySelector<MiniDomElement>("#et-pr-size")!.value = "A3";
    body.querySelector<MiniDomElement>("#et-pr-area")!.value = "A1:D10";
    body.querySelector<MiniDomElement>("#et-pr-titles")!.value = "$1:$2";
    body.querySelector<MiniDomElement>("#et-pr-zoom")!.value = "80";
    const buttons = body.querySelectorAll<MiniDomElement>("button");
    buttons[buttons.length - 1]!.click();
  });
  expect(sheet.printSetup?.orientation).toBe("landscape");
  expect(sheet.printSetup?.pageSize).toBe("A3");
  expect(sheet.printSetup?.printTitleRows).toBe("$1:$2");
  const paginated = paginateEtWorksheetForPrint(state, sheet);
  expect(paginated.pageWidthPt).toBe(1191);
  expect(paginated.titleRowNumbers).toEqual([1, 2]);
  const imported = await importXlsxWorkbookFromBytes(exportEtStateToXlsxBytes(state));
  expect(imported.sheets[0]!.printSetup?.pageSize).toBe("A3");
  expect(imported.sheets[0]!.printSetup?.scale).toBe(80);
}

describe("R24-W2-07：打印设置弹窗接入 sheet.printSetup (A3 横向标题行) 与结构增删平移", () => {
  it("openPageAndPrintSetupDialog 同步写入 sheet.printSetup 并驱动分页预览与 XLSX 往返", async () => {
    await verifyPrintSetupDialogAndPagination();
  });

  it("插入/删除行列同步平移 tables、groupedRowRanges、slicers、floatingObjects 与无前缀全局 definedNames", () => {
    const sheet: EtWorksheetData = {
      sheetName: "Main",
      cells: { A2: "Hdr", A3: "10" },
      styles: {},
      runtimeObjects: {
        pivotTables: [],
        tables: [{ id: "t1", displayName: "T1", range: "A2:C5", hasHeaderRow: true, hasTotalRow: false, bandedRows: true }],
        groupedRowRanges: [{ startRow: 3, endRow: 5, collapsed: false }],
        slicers: [{ id: "s1", caption: "S", field: "Hdr", options: [], selectedValues: [], anchorCoord: "E3" }],
        sparklines: {},
        floatingObjects: [{ id: "f1", kind: "shape", title: "Box", anchorCoord: "D4" }],
        conditionalRules: [],
        validationRules: {}
      }
    };
    const otherSheet: EtWorksheetData = { sheetName: "Other", cells: { A1: "1" }, styles: {} };
    const state: EtSpreadsheetState = {
      ...createInitialEtState(),
      activeSheetIndex: 0,
      sheets: [sheet, otherSheet],
      definedNames: { GlobalBlock: "=A2:C5" }
    };
    shiftSheetCellsMergesAndFormulas(sheet, 1, 2, "row", state);
    expect(sheet.runtimeObjects!.tables[0]!.range).toBe("A4:C7");
    expect(sheet.runtimeObjects!.groupedRowRanges![0]).toEqual({ startRow: 5, endRow: 7, collapsed: false });
    expect(sheet.runtimeObjects!.slicers[0]!.anchorCoord).toBe("E5");
    expect(sheet.runtimeObjects!.floatingObjects[0]!.anchorCoord).toBe("D6");
    expect(state.definedNames!.GlobalBlock).toBe("=A4:C7");
    shiftSheetCellsMergesAndFormulas(otherSheet, 1, 3, "row", state);
    expect(state.definedNames!.GlobalBlock).toBe("=A4:C7");
  });
});

describe("R24-W2-08：分类汇总替换防翻倍、多数值列求值分组、总计行与全部删除跨表平移", () => {
  it("按公式求值分组生成多列 SUBTOTAL 与总计行，重入执行不翻倍，且移除汇总同步回移跨表引用", () => {
    const dataSheet: EtWorksheetData = {
      sheetName: "Detail",
      cells: {
        A1: "Region", B1: "Sales", C1: "Profit",
        A2: '="East"', B2: "100", C2: "20",
        A3: '="East"', B3: "150", C3: "30",
        A4: '="West"', B4: "200", C4: "50",
        A9: "NoteBelow"
      },
      styles: {}
    };
    const summarySheet: EtWorksheetData = { sheetName: "Dashboard", cells: { A1: "=Detail!A9" }, styles: {} };
    const state: EtSpreadsheetState = { ...createInitialEtState(), activeSheetIndex: 0, sheets: [dataSheet, summarySheet] };
    executeWorksheetSubtotalInsertion(dataSheet, { minRow: 1, maxRow: 4, minCol: 0, maxCol: 2 }, state);
    expect(dataSheet.cells.B4).toBe("=SUBTOTAL(9,B2:B3)");
    expect(dataSheet.cells.C4).toBe("=SUBTOTAL(9,C2:C3)");
    expect(dataSheet.cells.B7).toBe("=SUBTOTAL(9,B2:B6)");
    expect(evaluateFormulaCellWithAst("B7", dataSheet.cells)).toBe("450");
    expect(evaluateFormulaCellWithAst("C7", dataSheet.cells)).toBe("100");
    expect(summarySheet.cells.A1).toBe("=Detail!A12");

    executeWorksheetSubtotalInsertion(dataSheet, { minRow: 1, maxRow: 7, minCol: 0, maxCol: 2 }, state);
    expect(evaluateFormulaCellWithAst("B7", dataSheet.cells)).toBe("450");
    expect(summarySheet.cells.A1).toBe("=Detail!A12");

    expect(removeWorksheetSubtotalsInRange(dataSheet, undefined, state)).toBe(3);
    expect(summarySheet.cells.A1).toBe("=Detail!A9");
    expect(dataSheet.cells.A9).toBe("NoteBelow");
  });
});

describe("R24-W2-09：自动筛选日期/百分比/autoFilterRef、查找替换隔离、财务错误透传与 XLOOKUP 数组兜底", () => {
  it("自动筛选支持格式化日期/百分比选项、自定义规则比较及非首行 autoFilterRef 保护上方标题行", () => {
    verifyAutoFilterDatePercentAndRef();
  });

  it("查找替换支持 lookIn (formulas | values) 与 matchEntireCell，值模式绝不破坏公式源码", () => {
    verifyFindReplaceModes();
  });

  it("财务函数透传首个错误值、IRR 校验正负号、RATE 支持 type/guess 参数，且 XLOOKUP 未命中完整保留数组溢出", () => {
    const cells: Record<string, string> = {
      E1: "=#REF!", E2: "100",
      F1: "=PV(0.05, 10, E1)", F2: "=IRR(E1:E2)",
      F3: "=IRR({100, 200, 300})", F4: "=IRR({-100, -200})",
      R0: "=RATE(12, -100, 1000, 0, 0, 0.03)",
      R1: "=RATE(12, -100, 1000, 0, 1, 0.03)",
      K1: "A", V1: "1", W1: "2", K2: "B", V2: "3", W2: "4",
      X1: '=XLOOKUP("Missing", K1:K2, V1:W2, {"无记录", 0})'
    };
    expect(evaluateFormulaCellWithAst("F1", cells)).toBe("#REF!");
    expect(evaluateFormulaCellWithAst("F2", cells)).toBe("#REF!");
    expect(evaluateFormulaCellWithAst("F3", cells)).toBe("#NUM!");
    expect(evaluateFormulaCellWithAst("F4", cells)).toBe("#NUM!");
    const rateEnd = Number(evaluateFormulaRawValueWithAst("R0", cells));
    const rateBegin = Number(evaluateFormulaRawValueWithAst("R1", cells));
    expect(rateEnd).toBeGreaterThan(0.02);
    expect(rateBegin).toBeGreaterThan(rateEnd);
    const spillMap = computeDynamicSpillProjectionMap(cells);
    expect(spillMap.X1).toBe("无记录");
    expect(spillMap.Y1).toBe("0");
  });
});
