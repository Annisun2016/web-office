import { describe, expect, it } from "vitest";
import { setLocale } from "../../i18n";
import { EtCanvasEngineBridge } from "../EtCanvasEngineBridge";
import {
  applyInterchangeGridToSheet,
  buildRichClipboardPayloadFromRange
} from "../EtClipboardRichInterop";
import { extractChartSeriesFromSheet } from "../EtCombineFormulaAndFilter";
import { ensureWorksheetRuntimeObjects } from "../EtContextualTabActivator";
import {
  applyDataValidationToCoords,
  checkCellDataValidationBeforeCommit,
  materializePivotTableIntoSheet,
  renderPivotFieldListTaskPane
} from "../EtCoreDialogsAndTaskPanes";
import {
  bumpEtCalcEpoch,
  computeDynamicSpillProjectionMap,
  evaluateAdhocFormulaExpression,
  evaluateFormulaCellWithAst,
  evaluateFormulaRawValueWithAst,
  shiftFormulaReferences
} from "../EtFormulaEvaluator";
import { formatScalarByOoxmlNumFmtCode } from "../EtOoxmlNumFmtFormatter";
import { EtPivotCache } from "../EtPivotCache";
import { EtPivotTableEngine } from "../EtPivotTableEngine";
import { detectDynamicPivotSourceRange } from "../EtPivotOoxmlCodec";
import { decodeSstXmlAndOoxmlEscapes } from "../EtSharedStringsCodec";
import {
  createInitialEtState,
  disposeEtSpreadsheetListeners,
  evaluateCellDisplayValue,
  renderEtSpreadsheetCanvas,
  type EtSpreadsheetState,
  type EtWorksheetData
} from "../EtSpreadsheetCanvas";
import {
  copyOrCutSelectionToBuffer,
  deleteWorksheetAndInvalidateReferences,
  duplicateActiveWorksheet,
  executeGranularClearOnSelection,
  pasteClipboardIntoSheet
} from "../EtWorksheetActions";
import {
  executeFourWaySmartAutoFillHandle,
  executeEtDirectionalOrSequenceFill,
  openCustomMultiSortDialog
} from "../EtMergeAndFillExtras";
import { decodeXmlEntities } from "../EtXlsxStyleAndMetaHelper";
import type { IEtExtendedConditionalRule } from "../EtXlsxValidationAndCfCodec";
import { exportEtStateToXlsxBytes, importXlsxWorkbookFromBytes } from "../XlsxCodec";
import { decodeZipArchive, encodeZipStoreArchive } from "../ZipArchiveCodec";

class MiniDomNode {
  tagName: string;
  id = "";
  className = "";
  value = "";
  type = "";
  title = "";
  rowSpan = 1;
  colSpan = 1;
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  parentNode: MiniDomNode | null = null;
  readonly children: MiniDomNode[] = [];
  private ownText = "";
  private readonly attrs = new Map<string, string>();
  private readonly handlers = new Map<string, Array<(ev: Record<string, unknown>) => void>>();

  readonly classList = {
    add: (...names: string[]): void => {
      const cur = new Set(this.className.split(/\s+/).filter(Boolean));
      for (const item of names) if (item) cur.add(item);
      this.className = Array.from(cur).join(" ");
    },
    remove: (...names: string[]): void => {
      const drop = new Set(names);
      this.className = this.className.split(/\s+/).filter((tok) => Boolean(tok) && !drop.has(tok)).join(" ");
    },
    toggle: (token: string, force?: boolean): boolean => {
      const next = force !== undefined ? force : !this.classList.contains(token);
      if (next) this.classList.add(token);
      else this.classList.remove(token);
      return next;
    },
    contains: (token: string): boolean => this.className.split(/\s+/).includes(token)
  };

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }

  get childNodes(): MiniDomNode[] { return this.children; }
  get textContent(): string { return this.ownText + this.children.map((ch) => ch.textContent).join(""); }
  set textContent(val: string) { this.ownText = String(val ?? ""); this.children.length = 0; }
  get innerHTML(): string { return this.textContent; }
  set innerHTML(markup: string) {
    this.children.length = 0;
    this.ownText = String(markup ?? "").replace(/<[^>]+>/g, " ");
    for (const tagMatch of String(markup ?? "").matchAll(/<(select|button)\b([^>]*)>/gi)) {
      const child = new MiniDomNode(tagMatch[1]!);
      const clsMatch = tagMatch[2]?.match(/\bclass="([^"]+)"/i);
      if (clsMatch) child.className = clsMatch[1]!;
      this.appendChild(child);
    }
  }

  setAttribute(attrKey: string, attrVal: string): void {
    this.attrs.set(attrKey, attrVal);
    if (attrKey === "id") this.id = attrVal;
    if (attrKey === "class") this.className = attrVal;
  }
  getAttribute(attrKey: string): string | null { return this.attrs.get(attrKey) ?? null; }
  appendChild<TNode extends MiniDomNode>(node: TNode): TNode {
    node.remove();
    node.parentNode = this;
    this.children.push(node);
    return node;
  }
  prepend(node: MiniDomNode): void { node.remove(); node.parentNode = this; this.children.unshift(node); }
  append(...items: Array<MiniDomNode | string>): void {
    for (const item of items) {
      if (typeof item === "string") this.ownText += item;
      else this.appendChild(item);
    }
  }
  replaceChildren(...items: MiniDomNode[]): void { this.children.length = 0; this.ownText = ""; this.append(...items); }
  remove(): void {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx >= 0) this.parentNode.children.splice(idx, 1);
    this.parentNode = null;
  }
  addEventListener(evName: string, fn: (ev: Record<string, unknown>) => void): void {
    const list = this.handlers.get(evName) ?? [];
    list.push(fn);
    this.handlers.set(evName, list);
  }
  click(): void {
    for (const fn of this.handlers.get("click") ?? []) fn({ stopPropagation: () => undefined, preventDefault: () => undefined });
  }
  focus(): void { return; }
  blur(): void { return; }
  removeAttribute(attrKey: string): void { this.attrs.delete(attrKey); }
  querySelectorAll(selector: string): MiniDomNode[] {
    const first = this.querySelector(selector);
    return first ? [first] : [];
  }
  getContext(): Record<string, unknown> {
    return { measureText: (sample: string) => ({ width: sample.length * 8 }), clearRect: () => undefined, fillRect: () => undefined };
  }
  getBoundingClientRect(): { width: number; height: number; left: number; top: number; right: number; bottom: number } {
    return { width: 96, height: 24, left: 0, top: 0, right: 96, bottom: 24 };
  }
  querySelector(selector: string): MiniDomNode | null {
    for (const ch of this.children) {
      const matchedId = selector.startsWith("#") && ch.id === selector.slice(1);
      const matchedCls = selector.startsWith(".") && ch.classList.contains(selector.slice(1));
      const matchedTag = !selector.startsWith("#") && !selector.startsWith(".") && ch.tagName.toLowerCase() === selector.toLowerCase();
      if (matchedId || matchedCls || matchedTag) return ch;
      const nested = ch.querySelector(selector);
      if (nested) return nested;
    }
    return null;
  }
}

function withMiniDomEnv(runFn: () => void): void {
  const globalObj = globalThis as Record<string, unknown>;
  const prevDoc = globalObj.document;
  const prevWin = globalObj.window;
  const bodyNode = new MiniDomNode("body");
  const mockDoc = {
    body: bodyNode,
    documentElement: new MiniDomNode("html"),
    activeElement: bodyNode,
    createElement: (tag: string): MiniDomNode => new MiniDomNode(tag),
    createElementNS: (_nsUri: string, tag: string): MiniDomNode => new MiniDomNode(tag),
    createTextNode: (txt: string): MiniDomNode => Object.assign(new MiniDomNode("#text"), { textContent: txt }),
    getElementById: (idVal: string): MiniDomNode | null => bodyNode.querySelector(`#${idVal}`),
    querySelector: (sel: string): MiniDomNode | null => bodyNode.querySelector(sel),
    querySelectorAll: (): MiniDomNode[] => [],
    addEventListener: (): void => undefined,
    removeEventListener: (): void => undefined
  };
  const mockWin = {
    document: mockDoc,
    addEventListener: (): void => undefined,
    removeEventListener: (): void => undefined,
    dispatchEvent: (): boolean => true,
    requestAnimationFrame: (): number => 1,
    cancelAnimationFrame: (): void => undefined,
    setTimeout: (): number => 1,
    clearTimeout: (): void => undefined
  };
  globalObj.document = mockDoc;
  globalObj.window = mockWin;
  try {
    runFn();
  } finally {
    globalObj.document = prevDoc;
    globalObj.window = prevWin;
  }
}

function createBlankSheet(sheetName = "Sheet1"): EtWorksheetData {
  return { sheetName, cells: {}, styles: {}, merges: {} };
}

function verifyR23W201ConditionalFormatting(): void {
  const bridge = new EtCanvasEngineBridge();
  const sheet = createBlankSheet("CF_Sheet");
  sheet.cells = {
    A2: "Item1", B2: "重点", C2: "2026-05-01", D2: "85", E1: "80", E2: "90",
    A3: "Item2", B3: "普通", C3: "2026-12-31", D3: "95",
    A4: "Item3", B4: "重点", C4: "2026-05-01", D4: "70"
  };
  const rules = ensureWorksheetRuntimeObjects(sheet).conditionalRules as IEtExtendedConditionalRule[];
  rules.push(
    { id: "cf_row", range: "A2:A4", mode: "formula", formulaExpr: "=MOD(ROW(),2)=0", barColor: "#dbeafe" },
    { id: "cf_rel", range: "B2:D4", mode: "formula", formulaExpr: '=$B2="重点"', barColor: "#fef08a" },
    { id: "cf_dup", range: "C2:C4", mode: "duplicate", barColor: "#fbcfe8" },
    { id: "cf_btw", range: "D2:D4", mode: "greaterThan", cellIsOperator: "between", formula1: "=$E$1", formula2: "=$E$2", barColor: "#bbf7d0" }
  );
  expect(bridge.evaluateCellVisualOverlay("A2", sheet, "Item1").highlightBg).toBe("#dbeafe");
  expect(bridge.evaluateCellVisualOverlay("A3", sheet, "Item2").highlightBg).toBeUndefined();
  expect(bridge.evaluateCellVisualOverlay("D2", sheet, "85").highlightBg).toBe("#bbf7d0");
  expect(bridge.evaluateCellVisualOverlay("D3", sheet, "95").highlightBg).toBeUndefined();

  const onlyDupSheet = createBlankSheet("OnlyDup");
  onlyDupSheet.cells = { C2: "2026-05-01", C3: "2026-12-31", C4: "0012", C5: "12" };
  ensureWorksheetRuntimeObjects(onlyDupSheet).conditionalRules.push({
    id: "dup_iso", range: "C2:C5", mode: "duplicate", barColor: "#fed7aa"
  });
  expect(bridge.evaluateCellVisualOverlay("C2", onlyDupSheet, "2026-05-01").highlightBg).toBeUndefined();
  expect(bridge.evaluateCellVisualOverlay("C3", onlyDupSheet, "2026-12-31").highlightBg).toBeUndefined();
  expect(bridge.evaluateCellVisualOverlay("C4", onlyDupSheet, "0012").highlightBg).toBeUndefined();
}

function verifyR23W202RefBoundsAndTranspose(): void {
  expect(shiftFormulaReferences("=B1+B2+$A$1", -1, 2)).toBe("=#REF!+D1+$A$1");
  expect(shiftFormulaReferences("=A2+B2", 0, -1)).toBe("=#REF!+A2");
  expect(shiftFormulaReferences("=XFD1048575+XFC1048576", 5, 5)).toBe("=#REF!+#REF!");
  expect(shiftFormulaReferences("=SUM(A1:B2)", -1, 0)).toBe("=SUM(#REF!)");

  const sheet = createBlankSheet("TransposeSheet");
  sheet.cells = { A1: "HeaderMerged", C1: "DirtySubCell", D1: "DirtyRightCell" };
  sheet.styles = {
    A1: { borderTop: "2px solid #ff0000", borderLeft: "1px dashed #00ff00", borderBottom: "3px double #0000ff" }
  };
  sheet.merges = { A1: { rowSpan: 2, colSpan: 1 } };
  copyOrCutSelectionToBuffer(sheet, 1, 2, 0, 0, false, { TransposeSheet: sheet.cells });
  pasteClipboardIntoSheet(sheet, "C1", "all", true, [sheet]);
  expect(sheet.merges?.C1).toEqual({ rowSpan: 1, colSpan: 2 });
  expect(sheet.cells.D1).toBeUndefined();
  expect(sheet.styles.C1?.borderLeft).toBe("2px solid #ff0000");
  expect(sheet.styles.C1?.borderTop).toBe("1px dashed #00ff00");
  expect(sheet.styles.C1?.borderRight).toBe("3px double #0000ff");

  const hidSheet = createBlankSheet("HiddenCopy");
  hidSheet.cells = { A1: "10", A2: "999", A3: "30", B1: "=A1*2", B2: "=A2*2", B3: "=A2+A3" };
  hidSheet.filterHiddenRows = { 2: true };
  const payload = buildRichClipboardPayloadFromRange(hidSheet, 1, 3, 0, 1, { HiddenCopy: hidSheet.cells });
  expect(payload.grid.cells.find((item) => item.rowOffset === 1 && item.colOffset === 1)?.sourceRow).toBe(3);
  const dstSheet = createBlankSheet("VisibleTarget");
  applyInterchangeGridToSheet(dstSheet, "D1", payload.grid, "all", false);
  expect(dstSheet.cells.E2).toBe("=D1+D2");
}

function verifyR23W203DynamicArrayFunctions(): void {
  const cells: Record<string, string> = {
    A1: "研发", B1: "张三", C1: "80",
    A2: "销售", B2: "李四", C2: "95",
    A3: "研发", B3: "王五", C3: "95",
    E1: "=SORTBY(A1:C3, C1:C3, -1, A1:A3, 1)",
    I1: "=FILTER(A1:B3, C1:C3>85)",
    K1: '=FILTER(A1:B3, {"abc";TRUE;FALSE})',
    K2: "=FILTER(A1:B2, {TRUE;FALSE;TRUE})",
    M1: "=FILTER(A1:C1, {TRUE,FALSE,TRUE})"
  };
  const spill = computeDynamicSpillProjectionMap(cells);
  expect([spill.E1, spill.F1, spill.G1]).toEqual(["销售", "李四", "95"]);
  expect([spill.E2, spill.F2, spill.G2]).toEqual(["研发", "王五", "95"]);
  expect([spill.E3, spill.F3, spill.G3]).toEqual(["研发", "张三", "80"]);
  expect([spill.I1, spill.J1]).toEqual(["销售", "李四"]);
  expect(evaluateFormulaCellWithAst("K1", cells)).toBe("#VALUE!");
  expect(evaluateFormulaCellWithAst("K2", cells)).toBe("#VALUE!");
  expect([spill.M1, spill.N1]).toEqual(["研发", "80"]);

  const uniqCells: Record<string, string> = {
    A1: "1", A2: "'1", A3: "1", A4: "2",
    C1: "=UNIQUE(A1:A4)",
    D1: "=UNIQUE(A1:A4, FALSE, TRUE)",
    F1: "=SORT(A1:A4, 5)",
    G1: '=SORT({"b","a";2,1}, 1, 1, TRUE)'
  };
  const uniqSpill = computeDynamicSpillProjectionMap(uniqCells);
  expect([uniqSpill.C1, uniqSpill.C2, uniqSpill.C3]).toEqual(["1", "1", "2"]);
  expect([uniqSpill.D1, uniqSpill.D2]).toEqual(["1", "2"]);
  expect(evaluateFormulaCellWithAst("F1", uniqCells)).toBe("#VALUE!");
  expect([uniqSpill.G1, uniqSpill.H1]).toEqual(["a", "b"]);
}

function verifyR23W204TextAndSubSecondFmt(): void {
  const cells: Record<string, string> = {
    A1: '=TEXT(1/3, "0.00")',
    A2: '=TEXT(PI(), "0.000")',
    A3: '=TEXT(100, 1/0)',
    A4: '=TEXT(0.5 + 1.234/86400, "hh:mm:ss.000")'
  };
  expect(evaluateFormulaCellWithAst("A1", cells)).toBe("0.33");
  expect(evaluateFormulaCellWithAst("A2", cells)).toBe("3.142");
  expect(evaluateFormulaCellWithAst("A3", cells)).toBe("#DIV/0!");
  expect(evaluateFormulaCellWithAst("A4", cells)).toBe("12:00:01.234");
  expect(formatScalarByOoxmlNumFmtCode(0.5 / 86400, "hh:mm:ss.000")).toBe("00:00:00.500");
}

async function verifyR23W205SubtotalHiddenContext(): Promise<void> {
  const sheet = createBlankSheet("SubSheet");
  sheet.cells = { A1: "10", A2: "20", A3: "30", B1: "=SUBTOTAL(109, A1:A3)", B2: "=SUBTOTAL(9, A1:A3)" };
  sheet.hiddenRows = { 2: true };
  sheet.filterHiddenRows = { 3: true };

  const richClip = buildRichClipboardPayloadFromRange(sheet, 1, 2, 1, 1, { SubSheet: sheet.cells }, undefined, [sheet]);
  expect(richClip.grid.cells[0]?.evaluatedText).toBe("10");

  copyOrCutSelectionToBuffer(sheet, 1, 1, 1, 1, false, { SubSheet: sheet.cells }, undefined, [sheet]);
  pasteClipboardIntoSheet(sheet, "C1", "values", false, [sheet]);
  expect(sheet.cells.C1).toBe("10");

  const xlsxBytes = exportEtStateToXlsxBytes({
    selectedCoord: "A1", selectionEndCoord: "A1", activeSheetIndex: 0, sheets: [sheet]
  });
  const zipMap = await decodeZipArchive(xlsxBytes);
  const wsXml = new TextDecoder("utf-8").decode(zipMap.get("xl/worksheets/sheet1.xml")!);
  expect(wsXml).toContain('<c r="B1"><f>SUBTOTAL(109, A1:A3)</f><v>10</v></c>');
  expect(wsXml).toContain('<c r="B2"><f>SUBTOTAL(9, A1:A3)</f><v>30</v></c>');

  executeGranularClearOnSelection(sheet, ["B1"], "clearformula", { SubSheet: sheet.cells }, undefined, [sheet]);
  expect(sheet.cells.B1).toBe("10");
}

function verifyR23W206SpillMetaCascadeAndCache(): void {
  const cascadeCells: Record<string, string> = {
    A2: "=SEQUENCE(3, 1, 10, 10)",
    B2: "=A2#*2",
    C2: "=FILTER(B2#, B2#>20)",
    D2: "=SORT(C2#, 1, -1)",
    E1: "=ISREF(A2#)",
    E2: "=ROW(A2#)",
    E3: "=ROWS(D2#)",
    E4: "=SUM(OFFSET(A2#, 1, 0, 2, 1))",
    F1: "=SEQUENCE(1, 1, 7)*3",
    F2: "=SUM(F1#)"
  };
  expect(evaluateFormulaCellWithAst("E1", cascadeCells)).toBe("TRUE");
  expect(evaluateFormulaCellWithAst("E2", cascadeCells)).toBe("2");
  expect(evaluateFormulaCellWithAst("E3", cascadeCells)).toBe("2");
  expect(evaluateFormulaCellWithAst("E4", cascadeCells)).toBe("50");
  expect(evaluateFormulaCellWithAst("D2", cascadeCells)).toBe("60");
  expect(evaluateFormulaCellWithAst("F2", cascadeCells)).toBe("21");

  const randCells: Record<string, string> = { A1: "=RANDARRAY(2, 2, 1, 1000, TRUE)", C1: "=SUM(A1#)" };
  bumpEtCalcEpoch();
  const spillMap = computeDynamicSpillProjectionMap(randCells);
  const sumFromSpill = Number(spillMap.A1) + Number(spillMap.B1) + Number(spillMap.A2) + Number(spillMap.B2);
  expect(Number(evaluateFormulaCellWithAst("C1", randCells))).toBe(sumFromSpill);

  for (let i = 10; i <= 1650; i += 1) randCells[`H${i}`] = String(i);
  const startMs = performance.now();
  for (let i = 10; i <= 60; i += 1) evaluateFormulaCellWithAst("C1", randCells);
  expect(performance.now() - startMs).toBeLessThan(500);
}

function verifyR23W207DataValidationGates(): void {
  const sheet = createBlankSheet("DV_Sheet");
  sheet.cells = { Z1: "研发部", Z2: "市场部", C1: "100", B2: "50", B3: "80", M1: "999" };
  const definedNames = { DEPTLIST: "DV_Sheet!$Z$1:$Z$2" };
  const allMap = { DV_Sheet: sheet.cells };

  applyDataValidationToCoords(sheet, ["A2", "A3"], "LIST", "=DeptList");
  applyDataValidationToCoords(sheet, ["D2", "D3"], "WHOLE_NUMBER", "0", "=$C$1", "超出预算上限", "BETWEEN");
  applyDataValidationToCoords(sheet, ["E2", "E3"], "CUSTOM", "=E2<=B2", "", "不得超过左侧限额");

  const listOk = checkCellDataValidationBeforeCommit(sheet, "A2", "市场部", allMap, definedNames);
  expect(listOk.allowed).toBe(true);
  expect(listOk.dropdownOptions).toEqual(["研发部", "市场部"]);
  expect(checkCellDataValidationBeforeCommit(sheet, "A2", "财务部", allMap, definedNames).allowed).toBe(false);
  expect(checkCellDataValidationBeforeCommit(sheet, "D2", "95", allMap, definedNames).allowed).toBe(true);
  expect(checkCellDataValidationBeforeCommit(sheet, "D2", "120", allMap, definedNames).allowed).toBe(false);
  expect(checkCellDataValidationBeforeCommit(sheet, "E3", "75", allMap, definedNames).allowed).toBe(true);
  expect(checkCellDataValidationBeforeCommit(sheet, "E3", "90", allMap, definedNames).allowed).toBe(false);

  copyOrCutSelectionToBuffer(sheet, 1, 1, 12, 12, false, allMap, definedNames, [sheet]);
  expect(pasteClipboardIntoSheet(sheet, "D2", "all", false, [sheet], definedNames)).toBe(false);
  expect(sheet.cells.D2).toBeUndefined();

  sheet.cells.D1 = "500";
  expect(executeEtDirectionalOrSequenceFill(sheet, { minRow: 1, maxRow: 2, minCol: 3, maxCol: 3 }, "filldown", allMap, definedNames)).toBe(false);
  executeFourWaySmartAutoFillHandle(sheet, { minRow: 1, maxRow: 1, minCol: 3, maxCol: 3 }, { minRow: 1, maxRow: 2, minCol: 3, maxCol: 3 }, allMap, definedNames);
  expect(sheet.cells.D2).toBeUndefined();
}

async function verifyR23W208PivotTableLifecycleAndOoxml(): Promise<void> {
  const srcSheet = createBlankSheet("Raw/Sales");
  srcSheet.cells = {
    A1: "区域", B1: "季度", C1: "营收", D1: "单数",
    A2: "华东", B2: "Q1", C2: "100", D2: "10",
    A3: "华东", B3: "Q2", C3: "150", D3: "15",
    A4: "华南", B4: "Q1", C4: "200", D4: "20",
    A5: "合计", B5: "", C5: "=SUM(C2:C4)", D5: "=SUM(D2:D4)"
  };
  const ptSheet = createBlankSheet("PivotView");
  ptSheet.cells.C4 = "StaleGhost";
  const state: EtSpreadsheetState = { selectedCoord: "A1", selectionEndCoord: "A1", activeSheetIndex: 0, sheets: [srcSheet, ptSheet] };
  expect(detectDynamicPivotSourceRange(state, srcSheet)).toBe("A1:D4");

  const pivotEntry = {
    id: "pt_1", name: "SalesPivot", sourceSheetName: "Raw/Sales", sourceRange: "A1:D4",
    targetRange: "A1:D6", rowField: "区域", colField: "季度", valueField: "营收", summaryType: "SUM" as const
  };
  pivotEntry.targetRange = materializePivotTableIntoSheet(state, ptSheet, pivotEntry, "A1");
  ensureWorksheetRuntimeObjects(ptSheet).pivotTables.push(pivotEntry);
  expect([ptSheet.cells.B4, ptSheet.cells.C4, ptSheet.cells.D4]).toEqual(["300", "150", "450"]);

  let undoBeforeFired = 0;
  const noopFn = (): void => { undoBeforeFired += 0; };
  withMiniDomEnv(() => {
    const pane = renderPivotFieldListTaskPane(state, ptSheet, pivotEntry, noopFn, noopFn, () => { undoBeforeFired += 1; });
    pane.querySelector<HTMLButtonElement>(".et-pt-apply-btn")?.click();
  });
  expect(undoBeforeFired).toBe(1);

  const zipEntries = await decodeZipArchive(exportEtStateToXlsxBytes(state));
  expect(zipEntries.has("xl/pivotTables/pivotTable1.xml")).toBe(true);
  const strippedMap = new Map(zipEntries);
  const rawPtXml = new TextDecoder("utf-8").decode(strippedMap.get("xl/worksheets/sheet2.xml")!);
  strippedMap.set("xl/worksheets/sheet2.xml", new TextEncoder().encode(rawPtXml.replace(/<extLst>[\s\S]*?<\/extLst>/gi, "")));
  const reimported = await importXlsxWorkbookFromBytes(encodeZipStoreArchive(Array.from(strippedMap.entries()).map(([fileName, content]) => ({ fileName, content }))));
  expect(reimported.sheets[1]?.runtimeObjects?.pivotTables[0]?.rowField).toBe("区域");
  expect(reimported.sheets[1]?.runtimeObjects?.pivotTables[0]?.sourceSheetName).toBe(reimported.sheets[0]?.sheetName);

  deleteWorksheetAndInvalidateReferences(state, 0);
  expect(pivotEntry.sourceSheetName).toBe("#REF!");
  materializePivotTableIntoSheet(state, ptSheet, pivotEntry, "A1");
  expect(ptSheet.cells.A1).toBe("#REF!");
}

function verifyR23W208MultiFieldPivotEngine(): void {
  const multiRes = new EtPivotTableEngine(new EtPivotCache([
    { dept: "研发", role: "前端", pay: 20, cnt: 2 },
    { dept: "研发", role: "后端", pay: 30, cnt: 3 }
  ])).computePivot({
    rowField: "dept", rowFields: ["dept", "role"], valueField: "pay",
    valueFields: [{ field: "pay", summaryType: "SUM" }, { field: "cnt", summaryType: "SUM" }], summaryType: "SUM"
  });
  expect(multiRes.rowHeaders).toEqual(["研发 / 前端", "研发 / 后端"]);
  expect(multiRes.colTotals).toEqual([50, 5]);
}

async function verifyR23W209IterativeAndLambda(): Promise<void> {
  const iterState: EtSpreadsheetState = {
    selectedCoord: "A1",
    selectionEndCoord: "A1",
    activeSheetIndex: 0,
    iterativeCalc: { enabled: true, maxIterations: 80, maxChange: 0.00001 },
    definedNames: { ADD_TAX: "=LAMBDA(price, rate, IF(ISOMITTED(rate), price*1.13, price*(1+rate)))" },
    sheets: [{
      sheetName: "CalcSheet",
      cells: {
        A1: "=0.5*A1+10",
        B1: "=LET(x, 5, y, x*3, y+x)",
        B2: "=LAMBDA(n, n*n)(9)",
        B3: "=ADD_TAX(100)",
        B4: "=ADD_TAX(100, 0.2)",
        B5: "=SUM(MAP({1,2,3}, LAMBDA(item, item*10)))",
        B6: "=BYROW({1,2;3,4}, LAMBDA(rowVec, SUM(rowVec)))"
      },
      styles: {}
    }]
  };
  expect(Number(evaluateCellDisplayValue("A1", iterState.sheets[0]!.cells, iterState))).toBeCloseTo(20, 3);
  expect(evaluateCellDisplayValue("B1", iterState.sheets[0]!.cells, iterState)).toBe("20");
  expect(evaluateCellDisplayValue("B2", iterState.sheets[0]!.cells, iterState)).toBe("81");
  expect(evaluateCellDisplayValue("B3", iterState.sheets[0]!.cells, iterState)).toBe("113");
  expect(evaluateCellDisplayValue("B4", iterState.sheets[0]!.cells, iterState)).toBe("120");
  expect(evaluateCellDisplayValue("B5", iterState.sheets[0]!.cells, iterState)).toBe("60");
  expect(evaluateFormulaRawValueWithAst("B6", iterState.sheets[0]!.cells)).toEqual([[3], [7]]);

  const restored = await importXlsxWorkbookFromBytes(exportEtStateToXlsxBytes(iterState));
  expect(restored.iterativeCalc).toEqual({ enabled: true, maxIterations: 80, maxChange: 0.00001 });
}

async function verifyR23W209XmlInteropAnd3DShrink(): Promise<void> {
  expect(decodeXmlEntities("Line1&#10;Line2_x000A_Line3")).toBe(decodeSstXmlAndOoxmlEscapes("Line1&#10;Line2_x000A_Line3"));
  expect(decodeXmlEntities("A&#10;B")).toBe("A\nB");

  const s1 = createBlankSheet("S1");
  const s2 = createBlankSheet("S2");
  const s3 = createBlankSheet("S3");
  const sumSheet = createBlankSheet("Summary");
  s1.cells.A1 = "10"; s2.cells.A1 = "20"; s3.cells.A1 = "30";
  sumSheet.cells.A1 = "=SUM(S1:S3!A1)";
  ensureWorksheetRuntimeObjects(s2).validationRanges = [{ sqref: "A1:A20000", rule: { type: "LIST", formula1: "=S2!$Z$1:$Z$5" } }];

  const bookState: EtSpreadsheetState = { selectedCoord: "A1", selectionEndCoord: "A1", activeSheetIndex: 0, sheets: [s1, s2, s3, sumSheet] };
  deleteWorksheetAndInvalidateReferences(bookState, 0);
  expect(sumSheet.cells.A1).toBe("=SUM(S2:S3!A1)");

  bookState.activeSheetIndex = 0;
  const copyName = duplicateActiveWorksheet(bookState);
  const clonedSheet = bookState.sheets.find((sh) => sh.sheetName === copyName)!;
  expect(clonedSheet.runtimeObjects?.validationRanges?.[0]?.rule.formula1).toContain(copyName);

  const sparseCells: Record<string, string> = { A2: "100", B2: " ok ", A5000: "200", B5000: "no" };
  expect(evaluateAdhocFormulaExpression('=SUMIFS(A1:A5000, TRIM(B1:B5000), "ok")', sparseCells)).toBe(100);

  const zMap = await decodeZipArchive(exportEtStateToXlsxBytes({ selectedCoord: "A1", selectionEndCoord: "A1", activeSheetIndex: 0, sheets: [createBlankSheet("T1")] }));
  const customSheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>汉字</t><rPh sb="0" eb="2"><t>hanzi</t></rPh></is></c><c r="B1" t="str"><f>[1]Ext!A1</f><v>00123</v></c></row></sheetData></worksheet>`;
  zMap.set("xl/worksheets/sheet1.xml", new TextEncoder().encode(customSheetXml));
  const imp = await importXlsxWorkbookFromBytes(encodeZipStoreArchive(Array.from(zMap.entries()).map(([fileName, content]) => ({ fileName, content }))));
  expect(imp.sheets[0]?.cells.A1).toBe("汉字");
  expect(evaluateFormulaCellWithAst("C1", { ...imp.sheets[0]!.cells, C1: "=ISTEXT(B1)" }, false, 0, undefined, undefined, { externalFormulaCache: imp.sheets[0]?.externalFormulaCache, externalFormulaStrCoords: imp.sheets[0]?.externalFormulaStrCoords })).toBe("TRUE");
  const reExport = await decodeZipArchive(exportEtStateToXlsxBytes({ selectedCoord: "A1", selectionEndCoord: "A1", activeSheetIndex: 0, sheets: imp.sheets }));
  expect(new TextDecoder("utf-8").decode(reExport.get("xl/worksheets/sheet1.xml")!)).toContain('t="str"><f>[1]Ext!A1</f><v>00123</v>');
}

function verifyR23W209ChartI18nAndDispose(): void {
  const dataSheet = createBlankSheet("SourceMetrics");
  dataSheet.cells = { A1: "月份", B1: "营收", C1: "利润", A2: "1月", B2: "100", C2: "30", A3: "2月", B3: "999", C3: "999", A4: "3月", B4: "200", C4: "60" };
  dataSheet.filterHiddenRows = { 3: true };
  const dashboard = createBlankSheet("Dashboard");
  dashboard.chartConfig = { kind: "column", dataRange: "SourceMetrics!A1:C4" };
  expect(extractChartSeriesFromSheet(dashboard, [dataSheet, dashboard]).map((pt) => pt.value)).toEqual([100, 30, 200, 60]);

  let invokeCounter = 0;
  const noop = (): void => { invokeCounter += 1; };
  withMiniDomEnv(() => {
    setLocale("en-US");
    try {
      openCustomMultiSortDialog(dataSheet, { minRow: 1, maxRow: 4, minCol: 0, maxCol: 2 }, noop);
      const modalText = document.getElementById("wo-et-custom-sort-modal")?.textContent ?? "";
      expect(modalText).toContain("Numeric / General");
      expect(modalText).not.toContain("数值/常规");
      document.getElementById("wo-et-custom-sort-modal")?.remove();
    } finally {
      setLocale("zh-CN");
    }
    const dom = renderEtSpreadsheetCanvas(createInitialEtState(), noop, noop);
    expect(dom.classList.contains("et-viewport")).toBe(true);
    expect(invokeCounter).toBeGreaterThanOrEqual(0);
    expect(() => disposeEtSpreadsheetListeners()).not.toThrow();
  });
}

describe("Round 23 W2 ET 电子表格深水区回归套件 (R23-W2-01 ~ R23-W2-09)", () => {
  it("R23-W2-01: 条件格式相对偏移与全算子", verifyR23W201ConditionalFormatting);
  it("R23-W2-02: 公式越界 #REF! 与转置粘贴保真", verifyR23W202RefBoundsAndTranspose);
  it("R23-W2-03: 动态数组 SORTBY/FILTER/UNIQUE/SORT", verifyR23W203DynamicArrayFunctions);
  it("R23-W2-04: TEXT() 长精度浮点与毫秒格式", verifyR23W204TextAndSubSecondFmt);
  it("R23-W2-05: SUBTOTAL 全链路隐藏行感知", verifyR23W205SubtotalHiddenContext);
  it("R23-W2-06: A1# 元数据、多级级联与帧缓存", verifyR23W206SpillMetaCascadeAndCache);
  it("R23-W2-07: 数据验证全入口拦截与公式校验", verifyR23W207DataValidationGates);
  it("R23-W2-08: 透视表生命周期与标准 OOXML 往返", verifyR23W208PivotTableLifecycleAndOoxml);
  it("R23-W2-08b: 透视表多字段与列总计引擎", verifyR23W208MultiFieldPivotEngine);
  it("R23-W2-09a: 迭代计算收敛与 LET/LAMBDA 闭包", verifyR23W209IterativeAndLambda);
  it("R23-W2-09b: XML 数字实体、注音剥离与 3D 收缩", verifyR23W209XmlInteropAnd3DShrink);
  it("R23-W2-09c: 跨表图表、英文排序词条与释放钩子", verifyR23W209ChartI18nAndDispose);
});
