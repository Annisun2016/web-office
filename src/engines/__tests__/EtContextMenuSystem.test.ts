import { describe, it, expect, beforeEach } from "vitest";
import { EtSparseMatrixEngine } from "../EtSparseMatrixEngine";
import { EtCellAtomVariety } from "../EtCellAtomVariety";
import { EtSheetManager } from "../EtSheetManager";
import { parseCellCoordString } from "../EtFormulaEvaluator";
import { EtContextMenuSchema } from "../EtContextMenuSchema";
import { EtContextMenuDispatcher, IEtContextMenuRuntime } from "../EtContextMenuDispatcher";

describe("ET 第十五部分：六大专用右键上下文菜单体系 (15.1 ~ 15.6)", () => {
  let ctx: IEtContextMenuRuntime;

  beforeEach(() => {
    const sheetManager = new EtSheetManager();
    sheetManager.addSheet("Sheet1");
    sheetManager.addSheet("Sheet2");

    ctx = {
      matrix: new EtSparseMatrixEngine(),
      variety: new EtCellAtomVariety(),
      sheetManager,
      activeSheetIndex: 0,
      selectedCoord: "B3",
      selectedRow: 3,
      selectedCol: 1,
      clipboardText: "",
      rowHeights: new Map(),
      colWidths: new Map(),
      hiddenRows: new Set(),
      hiddenCols: new Set(),
      pivotExpanded: false,
      pivotGrouped: false,
      pivotRefreshedCount: 0,
      listTotalRowEnabled: false,
      listConvertedToRange: false,
      listRowCount: 10,
      listColCount: 5,
      allSheetsSelected: false
    };
  });

  it("15.1 ~ 15.6 正确构建全部六类右键菜单并动态计算禁用状态", () => {
    const query = {
      hasClipboardContent: false,
      isSheetProtected: true,
      hasCommentOnSelection: false,
      hasHyperlinkOnSelection: false,
      sheetCount: 1,
      hasHiddenSheets: false
    };

    const cellMenu = EtContextMenuSchema.buildMenu("cell", query);
    expect(cellMenu.find((m) => m.id === "Paste")?.disabled).toBe(true);
    expect(cellMenu.find((m) => m.id === "InsertComment")?.label).toBe("插入批注");

    const rowMenu = EtContextMenuSchema.buildMenu("row", query);
    expect(rowMenu.some((m) => m.id === "RowAutoFit")).toBe(true);

    const colMenu = EtContextMenuSchema.buildMenu("column", query);
    expect(colMenu.some((m) => m.id === "CellAutoFitSelectionInPop")).toBe(true);

    const pivotMenu = EtContextMenuSchema.buildMenu("pivot_table", query);
    expect(pivotMenu.some((m) => m.id === "PTRefreshDataPopup")).toBe(true);

    const listMenu = EtContextMenuSchema.buildMenu("list_range", query);
    expect(listMenu.some((m) => m.id === "ConvertListToRange")).toBe(true);

    const tabMenu = EtContextMenuSchema.buildMenu("sheet_tab", query);
    expect(tabMenu.find((m) => m.id === "DeleteSheetTab")?.disabled).toBe(true);
    expect(tabMenu.find((m) => m.id === "UnhideSheet")?.disabled).toBe(true);
  });

  it("15.1 单元格右键菜单：复制粘贴、特殊空格清理、批注与超链接", () => {
    const coord = parseCellCoordString("B3")!;
    ctx.matrix.setCell(coord.row, coord.col, { value: "  1,280 \u200B " });

    EtContextMenuDispatcher.dispatch(ctx, "ClearSpace");
    expect(ctx.matrix.getCell(coord.row, coord.col)?.value).toBe("1,280");

    EtContextMenuDispatcher.dispatch(ctx, "Copy");
    expect(ctx.clipboardText).toBe("1,280");

    ctx.selectedCoord = "C4";
    EtContextMenuDispatcher.dispatch(ctx, "PasteSpecialValues");
    const c4 = parseCellCoordString("C4")!;
    expect(ctx.matrix.getCell(c4.row, c4.col)?.value).toBe("1,280");

    EtContextMenuDispatcher.dispatch(ctx, "InsertComment", "重点复核");
    expect(ctx.variety.getComment(c4.row, c4.col)?.text).toBe("重点复核");

    EtContextMenuDispatcher.dispatch(ctx, "InsertHyperlinkInPopup", "https://kdocs.cn");
    expect(ctx.variety.getHyperlink(c4.row, c4.col)?.target).toBe("https://kdocs.cn");
  });

  it("15.2 & 15.3 行标与列标右键菜单：行高列宽设置、最适合宽度与行列显隐", () => {
    EtContextMenuDispatcher.dispatch(ctx, "RowHeight", "36");
    expect(ctx.rowHeights.get(3)).toBe(36);

    EtContextMenuDispatcher.dispatch(ctx, "CellAutoFitSelectionInPop");
    expect(ctx.colWidths.get(1)).toBe(108);

    EtContextMenuDispatcher.dispatch(ctx, "HideRow");
    EtContextMenuDispatcher.dispatch(ctx, "HideColumn");
    expect(ctx.hiddenRows.has(3)).toBe(true);
    expect(ctx.hiddenCols.has(1)).toBe(true);

    EtContextMenuDispatcher.dispatch(ctx, "UnhideRow");
    EtContextMenuDispatcher.dispatch(ctx, "UnhideColumn");
    expect(ctx.hiddenRows.has(3)).toBe(false);
    expect(ctx.hiddenCols.has(1)).toBe(false);
  });

  it("15.4 & 15.5 透视表与列表区域右键菜单：刷新展开组合、表行列增删与转区域", () => {
    EtContextMenuDispatcher.dispatch(ctx, "PTRefreshDataPopup");
    EtContextMenuDispatcher.dispatch(ctx, "PTExpandField");
    EtContextMenuDispatcher.dispatch(ctx, "PTGroupPopup");
    expect(ctx.pivotRefreshedCount).toBe(1);
    expect(ctx.pivotExpanded).toBe(true);
    expect(ctx.pivotGrouped).toBe(true);

    EtContextMenuDispatcher.dispatch(ctx, "InsertTableRowsBelow");
    EtContextMenuDispatcher.dispatch(ctx, "ToggleTableTotalRow");
    EtContextMenuDispatcher.dispatch(ctx, "ConvertListToRange");
    expect(ctx.listRowCount).toBe(11);
    expect(ctx.listTotalRowEnabled).toBe(true);
    expect(ctx.listConvertedToRange).toBe(true);
  });

  it("15.6 工作表标签右键菜单：新建、重命名、标签着色、隐藏与选定全部工作表", () => {
    EtContextMenuDispatcher.dispatch(ctx, "RenameSheet", "年度预算");
    expect(ctx.sheetManager.getSheet(0)?.name).toBe("年度预算");

    EtContextMenuDispatcher.dispatch(ctx, "SheetTabColor", "#10B981");
    expect(ctx.sheetManager.getSheet(0)?.tabColor).toBe("#10B981");

    EtContextMenuDispatcher.dispatch(ctx, "InsertSheet_ShortCut_SheetTab", "附表1");
    expect(ctx.sheetManager.getSheetCount()).toBeGreaterThanOrEqual(3);

    EtContextMenuDispatcher.dispatch(ctx, "SelectAllSheets");
    expect(ctx.allSheetsSelected).toBe(true);
  });
});
