import { afterEach, describe, expect, it } from "vitest";
import { setLocale } from "../../i18n";
import {
  buildCustomFilterConditionBox,
  buildDynamicEtChartCard,
  matchesEtCustomFilterRule
} from "../EtCombineFormulaAndFilter";
import {
  normalizeTableRangeFromPayload,
  resolveContextExtraMenuItemsForCell
} from "../EtCanvasParityRuntimeBridge";
import {
  ensureWorksheetRuntimeObjects,
  lookupWorksheetValidationRule
} from "../EtContextualTabActivator";
import {
  applyDataValidationToCoords,
  openAdvancedTextToColumnsWizardDialog,
  openConditionalFormatManagerDialog,
  openDataValidationDialog,
  openGoalSeekDialog,
  openNameManagerDialog,
  openPageAndPrintSetupDialog
} from "../EtCoreDialogsAndTaskPanes";
import {
  applyScenarioToWorksheet,
  computeOneVarDataTable,
  consolidateSheetRanges,
  openConsolidateDialog,
  openDataTableDialog,
  openScenarioManagerDialog
} from "../EtConsolidateAndWhatIfEngine";
import { EtCellAtomVariety } from "../EtCellAtomVariety";
import { openEtFillSeriesDialog, openEtGoToDialog } from "../EtGoToAndFlashFillEngine";
import { EtInsertTabCommandDispatcher, type IEtSheetInsertContext } from "../EtInsertTabCommandDispatcher";
import { EtReviewTabCommandDispatcher, type IEtSheetReviewContext } from "../EtReviewTabCommandDispatcher";
import { dispatchThroughEtUnifiedBus } from "../EtRuntimeCommandBus";
import { EtSparseMatrixEngine } from "../EtSparseMatrixEngine";
import {
  applyCommandToEtSpreadsheet,
  createInitialEtState,
  evaluateCellDisplayValue,
  getActiveWorksheet,
  getEtCanvasEngineBridge,
  type EtWorksheetData
} from "../EtSpreadsheetCanvas";
import { EtViewTabCommandDispatcher, type IEtSheetViewContext } from "../EtViewTabCommandDispatcher";
import { executeGranularClearOnSelection } from "../EtWorksheetActions";

interface IMiniDomElement {
  tagName: string;
  id: string;
  className: string;
  textContent: string;
  innerHTML: string;
  value: string;
  type: string;
  name: string;
  checked: boolean;
  selected: boolean;
  placeholder: string;
  style: Record<string, string>;
  children: IMiniDomElement[];
  appendChild: (child: IMiniDomElement) => IMiniDomElement;
  append: (...nodes: Array<IMiniDomElement | string>) => void;
  remove: () => void;
  addEventListener: (ev: string, fn: (e: { stopPropagation: () => void; target: unknown }) => void) => void;
  querySelector: (sel: string) => IMiniDomElement | null;
}

function createMiniElement(tag: string): IMiniDomElement {
  const el: IMiniDomElement = {
    tagName: tag.toUpperCase(),
    id: "",
    className: "",
    textContent: "",
    innerHTML: "",
    value: "",
    type: "",
    name: "",
    checked: false,
    selected: false,
    placeholder: "",
    style: {},
    children: [],
    appendChild(child: IMiniDomElement): IMiniDomElement {
      el.children.push(child);
      if (el.tagName === "SELECT" && (child.selected || !el.value)) el.value = child.value;
      return child;
    },
    append(...nodes: Array<IMiniDomElement | string>): void {
      for (const n of nodes) {
        if (typeof n === "string") el.textContent += n;
        else el.appendChild(n);
      }
    },
    remove(): void {},
    addEventListener(): void {},
    querySelector(sel: string): IMiniDomElement | null {
      const wantId = sel.startsWith("#") ? sel.slice(1) : "";
      const wantCls = sel.startsWith(".") ? sel.slice(1) : "";
      for (const ch of el.children) {
        if ((wantId && ch.id === wantId) || (wantCls && ch.className.split(/\s+/).includes(wantCls))) return ch;
        const found = ch.querySelector(sel);
        if (found) return found;
      }
      return null;
    }
  };
  return el;
}

function serializeMiniDomTree(node: IMiniDomElement): string {
  const childStr = node.children.map(serializeMiniDomTree).join(" ");
  return `${node.textContent} ${node.innerHTML} ${node.placeholder} ${node.value} ${childStr}`;
}

function withMiniDom<T>(fn: (body: IMiniDomElement) => T): T {
  const g = globalThis as Record<string, unknown>;
  const prevDoc = g.document;
  const body = createMiniElement("body");
  g.document = {
    body,
    documentElement: { lang: "zh-CN" },
    createElement: (tag: string) => createMiniElement(tag),
    createTextNode: (txt: string) => Object.assign(createMiniElement("#text"), { textContent: txt }),
    getElementById: (id: string) => body.querySelector(`#${id}`)
  };
  try {
    return fn(body);
  } finally {
    if (prevDoc === undefined) delete g.document;
    else g.document = prevDoc;
  }
}

function verifyR8AutoFilterAndOrAndNotContains(): void {
  expect(matchesEtCustomFilterRule("华东重点", { op1: "notContains", val1: "观察" })).toBe(true);
  expect(matchesEtCustomFilterRule("待观察区", { op1: "notContains", val1: "观察" })).toBe(false);
  expect(matchesEtCustomFilterRule("85", { op1: "lt", val1: "60", join: "or", op2: "gt", val2: "80" })).toBe(true);
  expect(matchesEtCustomFilterRule("70", { op1: "lt", val1: "60", join: "or", op2: "gt", val2: "80" })).toBe(false);

  withMiniDom(() => {
    const initial = { op1: "notContains" as const, val1: "测试", join: "or" as const, op2: "gte" as const, val2: "100" };
    const ctrl = buildCustomFilterConditionBox(initial);
    const serialized = serializeMiniDomTree(ctrl.boxEl as unknown as IMiniDomElement);
    expect(serialized).toContain("不包含");
    const rule = ctrl.readCustomRule();
    expect(rule).toEqual(initial);
  });
}

function verifyR8FreezeSemanticsAndPayloadHead(): void {
  const viewCtx: IEtSheetViewContext = {
    viewMode: "normal", isEyeProtectionMode: false, isReadingHighlight: false, isFullScreen: false,
    showFormulaBar: true, showGridlines: true, showHeadings: true, showTaskPane: false, zoomPercent: 100,
    freezeState: { frozenRow: 0, frozenCol: 0, splitPanes: false },
    windowArrangement: "tiled", syncScroll: false, windowCount: 1,
    selectedCoord: "C4", selectionCoords: ["C4"], activeSheetName: "Sheet1"
  };
  EtViewTabCommandDispatcher.dispatch(viewCtx, "rFreezeOptionsInView");
  expect([viewCtx.freezeState.frozenRow, viewCtx.freezeState.frozenCol]).toEqual([4, 2]);
  EtViewTabCommandDispatcher.dispatch(viewCtx, "rFreezeOptionsInView", "rFreezeTopRow|冻结首行");
  expect([viewCtx.freezeState.frozenRow, viewCtx.freezeState.frozenCol]).toEqual([1, 0]);
  EtViewTabCommandDispatcher.dispatch(viewCtx, "rFreezeOptionsInView", "rFreezeFirstColumn|冻结首列");
  expect([viewCtx.freezeState.frozenRow, viewCtx.freezeState.frozenCol]).toEqual([0, 1]);
  EtViewTabCommandDispatcher.dispatch(viewCtx, "rFreezeOptionsInView", "rUnfreezePanes|取消冻结");
  expect([viewCtx.freezeState.frozenRow, viewCtx.freezeState.frozenCol]).toEqual([0, 0]);

  const state = createInitialEtState();
  state.sheets[0].cells = { A3: "延迟表头", B3: "金额", A4: "项目1", B4: "500" };
  applyCommandToEtSpreadsheet(state, "FreezeHead", "freezehead|冻结表头");
  expect(getEtCanvasEngineBridge().freezeEngine.getFreeze()).toEqual({ freezeRows: 3, freezeCols: 0 });
  state.selectedCoord = "D5";
  applyCommandToEtSpreadsheet(state, "FreezeRow");
  expect(getEtCanvasEngineBridge().freezeEngine.getFreeze()).toEqual({ freezeRows: 5, freezeCols: 0 });
  applyCommandToEtSpreadsheet(state, "FreezeColumn");
  expect(getEtCanvasEngineBridge().freezeEngine.getFreeze()).toEqual({ freezeRows: 0, freezeCols: 4 });
}

function verifyR8ConsolidateAndWhatIfTools(): void {
  const s1: EtWorksheetData = { sheetName: "S1", cells: { A1: "区域", B1: "销量", A2: "华东", B2: "100", A3: "华南", B3: "200" }, styles: {} };
  const s2: EtWorksheetData = { sheetName: "S2", cells: { A1: "区域", B1: "销量", A2: "华南", B2: "50", A3: "华北", B3: "80" }, styles: {} };
  const dst: EtWorksheetData = { sheetName: "Summary", cells: {}, styles: {} };
  const state = { selectedCoord: "A1", selectionEndCoord: "A1", activeSheetIndex: 2, sheets: [s1, s2, dst] };

  const res = consolidateSheetRanges(state, ["S1!A1:B3", "S2!A1:B3"], "SUM", true, true, "A1");
  expect(res.targetRange).toBe("A1:B4");
  expect([dst.cells.A2, dst.cells.B2, dst.cells.A3, dst.cells.B3, dst.cells.A4, dst.cells.B4]).toEqual([
    "华东", "100", "华南", "250", "华北", "80"
  ]);

  dst.cells = { B1: "10", B2: "5", D1: "=B1*B2", E1: "2", F1: "4", D2: "100", D3: "200" };
  applyScenarioToWorksheet(dst, { name: "高单价", changingCells: { B1: "20" } });
  expect(evaluateCellDisplayValue("D1", dst.cells, state)).toBe("100");

  const written = computeOneVarDataTable(state, dst, { minRow: 1, maxRow: 3, minCol: 3, maxCol: 5 }, "B1", "B2");
  expect(written).toBe(4);
  expect([dst.cells.E2, dst.cells.F2, dst.cells.E3, dst.cells.F3]).toEqual(["200", "400", "400", "800"]);

  applyCommandToEtSpreadsheet(state, "rConsolidate", JSON.stringify({ sourceRefs: ["S1!B2:B3", "S2!B2:B3"], fnName: "AVERAGE", targetAnchorCoord: "H1" }));
  expect([dst.cells.H1, dst.cells.H2]).toEqual(["75", "140"]);
}

function verifyR8ValidationRangeSplittingAndTableOrder(): void {
  const sheet: EtWorksheetData = { sheetName: "DV", cells: {}, styles: {} };
  const rt = ensureWorksheetRuntimeObjects(sheet);
  rt.validationRanges = [
    { sqref: "B2:B1048576", rule: { type: "LIST", formula1: "是,否" } },
    { sqref: "D1:G10", rule: { type: "WHOLE_NUMBER", operator: "BETWEEN", formula1: "1", formula2: "99" } }
  ];
  executeGranularClearOnSelection(sheet, ["B5"], "rbcleardatavalidation");
  expect(lookupWorksheetValidationRule(sheet, "B5")).toBeUndefined();
  expect(lookupWorksheetValidationRule(sheet, "B4")?.formula1).toBe("是,否");
  expect(lookupWorksheetValidationRule(sheet, "B6")?.formula1).toBe("是,否");

  applyDataValidationToCoords(sheet, ["E3", "F5"], "ANY");
  expect(lookupWorksheetValidationRule(sheet, "E4")).toBeUndefined();
  expect(lookupWorksheetValidationRule(sheet, "D4")?.type).toBe("WHOLE_NUMBER");
  expect(lookupWorksheetValidationRule(sheet, "G4")?.type).toBe("WHOLE_NUMBER");
  expect(lookupWorksheetValidationRule(sheet, "E2")?.type).toBe("WHOLE_NUMBER");
  expect(lookupWorksheetValidationRule(sheet, "E6")?.type).toBe("WHOLE_NUMBER");

  expect(normalizeTableRangeFromPayload("A1", "A1", "3x5")).toBe("A1:E3");
  expect(normalizeTableRangeFromPayload("B2", "B2", "4×2")).toBe("B2:C5");
}

function verifyR8ChartBarScatterAndContextTools(): void {
  const state = createInitialEtState();
  const sheet = getActiveWorksheet(state);
  applyCommandToEtSpreadsheet(state, "ChartBar", "bar");
  expect(sheet.chartConfig?.kind).toBe("bar");
  applyCommandToEtSpreadsheet(state, "AddChartElements", "DataLabels|数据标签");
  applyCommandToEtSpreadsheet(state, "ChangeChartStyles", "Style3|样式3");
  applyCommandToEtSpreadsheet(state, "SwitchRowCol");
  applyCommandToEtSpreadsheet(state, "EditDataSource", "A1:D5");
  expect(sheet.chartConfig?.showDataLabels).toBe(true);
  expect(sheet.chartConfig?.styleTheme).toBe("Style3");
  expect(sheet.chartConfig?.rowColSwitched).toBe(true);
  expect(sheet.chartConfig?.dataRange).toBe("A1:D5");

  withMiniDom(() => {
    const barCard = buildDynamicEtChartCard(sheet, sheet.chartConfig!.kind, () => {}, () => {});
    const barSvg = serializeMiniDomTree(barCard as unknown as IMiniDomElement);
    expect(barSvg).toContain('data-chart-kind="bar"');
    expect(barSvg).toContain("et-chart-bar-horiz");
    expect(barSvg).toContain("et-chart-data-label");
  });

  dispatchThroughEtUnifiedBus(state, sheet, ["A1"], "ChangeChartTypeInChartToolTab", "scatter", "CT_ChartTools");
  expect(sheet.chartConfig?.kind).toBe("scatter");
  withMiniDom(() => {
    const scatterCard = buildDynamicEtChartCard(sheet, sheet.chartConfig!.kind, () => {}, () => {});
    const scatterSvg = serializeMiniDomTree(scatterCard as unknown as IMiniDomElement);
    expect(scatterSvg).toContain('data-chart-kind="scatter"');
    expect(scatterSvg).toContain("et-chart-scatter-pt");
  });
}

function verifyR8EnglishMoreDialogsZeroCjk(state: ReturnType<typeof createInitialEtState>, sheet: EtWorksheetData): void {
  withMiniDom((body) => {
    const checkDialog = (opener: () => void): void => {
      body.children.length = 0;
      opener();
      expect(/[\u4e00-\u9fff]/.test(serializeMiniDomTree(body))).toBe(false);
    };
    checkDialog(() => openConditionalFormatManagerDialog(sheet, "B2:B5", () => {}));
    checkDialog(() => openAdvancedTextToColumnsWizardDialog(sheet, { minRow: 2, maxRow: 4, minCol: 0, maxCol: 0 }, () => {}));
    checkDialog(() => openGoalSeekDialog(sheet, "B6", getEtCanvasEngineBridge(), () => {}));
    checkDialog(() => openNameManagerDialog(state, "B2:B5", () => {}));
    checkDialog(() => openPageAndPrintSetupDialog(sheet, "A1:E7", () => {}));
    checkDialog(() => openScenarioManagerDialog(state, sheet, () => {}));
    checkDialog(() => openDataTableDialog(state, sheet, () => {}));
  });
}

function verifyR8EnglishDialogsZeroCjk(state: ReturnType<typeof createInitialEtState>, sheet: EtWorksheetData): void {
  withMiniDom((body) => {
    const filterBox = buildCustomFilterConditionBox();
    expect(/[\u4e00-\u9fff]/.test(serializeMiniDomTree(filterBox.boxEl as unknown as IMiniDomElement))).toBe(false);
    openDataValidationDialog(sheet, ["A2"], () => {});
    expect(/[\u4e00-\u9fff]/.test(serializeMiniDomTree(body))).toBe(false);
    body.children.length = 0;
    openConsolidateDialog(state, () => {});
    expect(/[\u4e00-\u9fff]/.test(serializeMiniDomTree(body))).toBe(false);
    body.children.length = 0;
    openEtFillSeriesDialog(sheet, { minRow: 1, maxRow: 4, minCol: 0, maxCol: 0 }, () => {});
    expect(/[\u4e00-\u9fff]/.test(serializeMiniDomTree(body))).toBe(false);
    body.children.length = 0;
    openEtGoToDialog(state, sheet, { minRow: 1, maxRow: 4, minCol: 0, maxCol: 1 }, undefined, () => {});
    expect(/[\u4e00-\u9fff]/.test(serializeMiniDomTree(body))).toBe(false);
  });
  verifyR8EnglishMoreDialogsZeroCjk(state, sheet);
}

function verifyR8EnglishLocaleZeroCjkResidual(): void {
  setLocale("en-US");
  const state = createInitialEtState();
  const sheet = getActiveWorksheet(state);
  const rt = ensureWorksheetRuntimeObjects(sheet);
  rt.tables.push({ id: "t1", displayName: "Table1", range: "A1:E5", hasHeaderRow: true, hasTotalRow: true, bandedRows: true });

  const extraItems = resolveContextExtraMenuItemsForCell(sheet, "B2") ?? [];
  expect(extraItems.length).toBe(2);
  for (const item of extraItems) {
    expect(/[\u4e00-\u9fff]/.test(item.label)).toBe(false);
  }
  const insCtx: IEtSheetInsertContext = {
    matrix: new EtSparseMatrixEngine(), varietyStorage: new EtCellAtomVariety(),
    shapes: [], charts: [], pivotTables: [], tables: [],
    selectedCoord: "A1", selectionCoords: ["A1", "C4"], activeSheetName: "Sheet1"
  };
  EtInsertTabCommandDispatcher.dispatch(insCtx, "PivotChartWizardInInsertTab");
  EtInsertTabCommandDispatcher.dispatch(insCtx, "InsertSound");
  expect(/[\u4e00-\u9fff]/.test(insCtx.charts[0].title)).toBe(false);
  expect(/[\u4e00-\u9fff]/.test(insCtx.shapes[0].title)).toBe(false);

  const revCtx: IEtSheetReviewContext = {
    varietyStorage: new EtCellAtomVariety(), lockedCells: new Set(), isSheetProtected: false, isBookProtected: false,
    allowEditRanges: [], visibleCommentCoords: new Set(), allCommentCoords: [], currentCommentIndex: 0,
    userPermissions: [], isFinalized: false, isEncrypted: false, selectedCoord: "B2", selectionCoords: ["B2"], activeSheetName: "Sheet1"
  };
  EtReviewTabCommandDispatcher.dispatch(revCtx, "CheckSpellingToolBar");
  expect(/[\u4e00-\u9fff]/.test(revCtx.lastProofreadReport ?? "")).toBe(false);
  verifyR8EnglishDialogsZeroCjk(state, sheet);
}

describe("Phase R8-S2: ET 交互、筛选/冻结/合并计算/模拟分析/图表/数据验证与双语清零回归测试", () => {
  afterEach(() => {
    setLocale("zh-CN");
  });

  it("R8-S2-1: 自动筛选双条件 AND/OR 组合 UI 回显与 notContains 操作符", verifyR8AutoFilterAndOrAndNotContains);
  it("R8-S2-2: 冻结窗格 subId|label 载荷兼容、现有契约保护与表头/活动行列精确冻结", verifyR8FreezeSemanticsAndPayloadHead);
  it("R8-S2-3: 合并计算多表按标签/位置聚合与方案管理器、双变量模拟运算表", verifyR8ConsolidateAndWhatIfTools);
  it("R8-S2-4 & 5: 清除数据验证拆分 validationRanges 整列/二维区间与插入表格 rows×cols 顺序", verifyR8ValidationRangeSplittingAndTableOrder);
  it("R8-S2-6: 水平条形图/散点图 SVG 渲染与 CT_ChartTools 上下文编辑全闭环", verifyR8ChartBarScatterAndContextTools);
  it("R8-S2-7: en-US 语言下 ET 核心弹窗、派发器、筛选与右键菜单零中文残留", verifyR8EnglishLocaleZeroCjkResidual);
});
