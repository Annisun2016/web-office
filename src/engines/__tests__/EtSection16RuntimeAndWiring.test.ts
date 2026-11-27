import { describe, expect, it } from "vitest";
import {
  EtCanvasEngineBridge,
  checkCellDataValidationBeforeCommit,
  dispatchThroughEtUnifiedBus,
  ensureWorksheetRuntimeObjects,
  listRegisteredEtBusTabs,
  materializePivotTableIntoSheet,
  resolveEtContextualTabsForSelection
} from "../../modules/spreadsheet";
import {
  applyCommandToEtSpreadsheet,
  createInitialEtState,
  evaluateCellDisplayValue,
  getActiveWorksheet,
  type EtWorksheetData
} from "../EtSpreadsheetCanvas";

describe("ET Section 16: 运行态总线、双向桥接、上下文自动唤起与核心交互逻辑", () => {
  it("16.1 全部 24 个选项卡与右键菜单派发器均已注册至统一运行态调度总线并可执行命令", () => {
    const registered = listRegisteredEtBusTabs();
    expect(registered).toContain("CT_Home");
    expect(registered).toContain("CT_Insert");
    expect(registered).toContain("CT_Layout");
    expect(registered).toContain("CT_Formulas");
    expect(registered).toContain("CT_Data");
    expect(registered).toContain("CT_Review");
    expect(registered).toContain("CT_View");
    expect(registered).toContain("CT_Tools");
    expect(registered).toContain("CT_WorkSpace");
    expect(registered).toContain("CT_Security");
    expect(registered).toContain("CT_Proofread");
    expect(registered).toContain("CT_PivotTableOptions");
    expect(registered).toContain("CT_PivotTableDesign");
    expect(registered).toContain("CT_TableTool");
    expect(registered).toContain("CT_SlicerOptions");
    expect(registered).toContain("CT_SparklineTools");
    expect(registered).toContain("CT_ChartTools");
    expect(registered).toContain("CT_DrawingTools");
    expect(registered).toContain("CT_GraphicTool");
    expect(registered).toContain("CT_TextTool");
    expect(registered).toContain("CT_PictureTool");
    expect(registered).toContain("CT_EquationTools");
    expect(registered).toContain("CT_PremiumServices");
    expect(registered).toContain("CT_DevelopTools");
    expect(registered.length).toBeGreaterThanOrEqual(25);

    const state = createInitialEtState();
    const sheet = getActiveWorksheet(state);
    const eqRes = dispatchThroughEtUnifiedBus(state, sheet, ["B2"], "EquationFractionGallery", undefined, "CT_EquationTools");
    expect(eqRes.handled).toBe(true);
    expect(eqRes.matchedTabOrEngine).toBe("CT_EquationTools");
    expect(eqRes.raisedContextualTabs).toEqual(["CT_EquationTools"]);

    const handledInCanvas = applyCommandToEtSpreadsheet(state, "InsertTable", "A1:E5", "表格", "CT_Insert");
    expect(handledInCanvas).toBe(true);
    expect(sheet.runtimeObjects?.tables.length).toBeGreaterThanOrEqual(1);
  });

  it("16.2 底层引擎双向桥接：公式单变量求解、冻结四象限粘性布局、智能填充与条件格式叠加", () => {
    const bridge = new EtCanvasEngineBridge();
    const state = createInitialEtState();
    const sheet = getActiveWorksheet(state);

    const converged = bridge.runGoalSeek("B6", "B2", 60000, sheet);
    expect(converged).toBe(true);
    expect(Number.parseFloat(evaluateCellDisplayValue("B6", sheet.cells, state))).toBeCloseTo(60000, 0);

    bridge.freezeEngine.setFreeze(2, 1);
    const topLeftLayout = bridge.computeFreezeCellLayout(1, 0, sheet);
    const bottomRightLayout = bridge.computeFreezeCellLayout(4, 2, sheet);
    expect(topLeftLayout.quadrant).toBe("TOP_LEFT");
    expect(topLeftLayout.isFrozenRow).toBe(true);
    expect(topLeftLayout.isFrozenCol).toBe(true);
    expect(bottomRightLayout.quadrant).toBe("BOTTOM_RIGHT");

    sheet.cells.F2 = "Q1";
    bridge.extendRangeWithAutoFill(sheet, 2, 4, 5, 5, "down", 1);
    expect(sheet.cells.F3).toBe("Q2");
    expect(sheet.cells.F4).toBe("Q3");

    const runtime = ensureWorksheetRuntimeObjects(sheet);
    runtime.conditionalRules.push(
      { id: "cf1", range: "B2:B5", mode: "dataBar", barColor: "#2563eb" },
      { id: "cf2", range: "B2:B5", mode: "trafficLights" },
      { id: "cf3", range: "B2:B5", mode: "colorScale" }
    );
    const overlay = bridge.evaluateCellVisualOverlay("B5", sheet, evaluateCellDisplayValue("B5", sheet.cells, state));
    expect(overlay.dataBarPercent).toBeGreaterThan(50);
    expect(overlay.iconBadge).toBe("🟢");
    expect(overlay.colorScaleBg).toContain("rgb(");
  });

  it("16.3 上下文选项卡自动唤起：根据选区与工作表对象精确匹配对应工具选项卡", () => {
    const state = createInitialEtState();
    const sheet = getActiveWorksheet(state);
    const runtime = ensureWorksheetRuntimeObjects(sheet);

    runtime.pivotTables.push({
      id: "pt1",
      name: "透视1",
      sourceSheetName: sheet.sheetName,
      sourceRange: "A1:D5",
      targetRange: "G1:H6",
      rowField: "区域",
      valueField: "销售额",
      summaryType: "SUM"
    });
    runtime.sparklines.F2 = { kind: "line", sourceRange: "B2:D2", color: "#2563eb" };
    runtime.tables.push({ id: "t1", displayName: "表1", range: "A1:E5", hasHeaderRow: true, hasTotalRow: false, bandedRows: true });

    expect(resolveEtContextualTabsForSelection(sheet, "G2")).toEqual(["CT_PivotTableOptions", "CT_PivotTableDesign"]);
    expect(resolveEtContextualTabsForSelection(sheet, "F2")).toEqual(["CT_SparklineTools"]);
    expect(resolveEtContextualTabsForSelection(sheet, "B3")).toEqual(["CT_TableTool"]);
    expect(resolveEtContextualTabsForSelection(sheet, "Z20", "picture")).toEqual(["CT_PictureTool"]);
    expect(resolveEtContextualTabsForSelection(sheet, "Z20", "slicer")).toEqual(["CT_SlicerOptions"]);
  });

  it("16.4 核心对话框数据模型：数据有效性校验、名称管理器引用求值与透视表实体化", () => {
    const state = createInitialEtState();
    const sheet = getActiveWorksheet(state);
    const runtime = ensureWorksheetRuntimeObjects(sheet);

    runtime.validationRules.A2 = {
      type: "LIST",
      formula1: "华东,华南,华北,西南",
      allowBlank: false,
      errorMessage: "区域不在允许列表中"
    };
    expect(checkCellDataValidationBeforeCommit(sheet, "A2", "华东").allowed).toBe(true);
    expect(checkCellDataValidationBeforeCommit(sheet, "A2", "西北").allowed).toBe(false);

    state.definedNames = { SALESDATA: "B2:B5" };
    sheet.cells.B8 = "=SUM(SalesData)";
    expect(evaluateCellDisplayValue("B8", sheet.cells, state)).toBe("56426");

    const pivotSheet: EtWorksheetData = { sheetName: "透视结果", cells: {}, styles: {} };
    const writtenRange = materializePivotTableIntoSheet(
      state,
      pivotSheet,
      {
        id: "pt_live",
        name: "销售透视",
        sourceSheetName: sheet.sheetName,
        sourceRange: "A1:D5",
        targetRange: "A1:B6",
        rowField: "区域",
        valueField: "销售额",
        summaryType: "SUM"
      },
      "A1"
    );
    expect(writtenRange).toBe("A1:B6");
    expect(pivotSheet.cells.A1).toBe("区域");
    expect(pivotSheet.cells.B6).toBe("56426");
  });
});
