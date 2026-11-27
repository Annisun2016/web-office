/**
 * 电子表格 (ET) 六大专用右键上下文菜单全量命令派发器
 * 对齐 15.1 Cell / 15.2 Row / 15.3 Column / 15.4 PivotTable / 15.5 ListRange / 15.6 SheetTab (Ply)
 */

import { EtSparseMatrixEngine } from "./EtSparseMatrixEngine";
import { EtCellAtomVariety } from "./EtCellAtomVariety";
import { EtSheetManager } from "./EtSheetManager";
import { parseCellCoordString } from "./EtFormulaEvaluator";

export interface IEtContextMenuRuntime {
  matrix: EtSparseMatrixEngine;
  variety: EtCellAtomVariety;
  sheetManager: EtSheetManager;
  activeSheetIndex: number;
  selectedCoord: string;
  selectedRow: number;
  selectedCol: number;
  clipboardText: string;
  rowHeights: Map<number, number>;
  colWidths: Map<number, number>;
  hiddenRows: Set<number>;
  hiddenCols: Set<number>;
  pivotExpanded: boolean;
  pivotGrouped: boolean;
  pivotRefreshedCount: number;
  listTotalRowEnabled: boolean;
  listConvertedToRange: boolean;
  listRowCount: number;
  listColCount: number;
  allSheetsSelected: boolean;
  lastMenuAction?: string;
}

export class EtContextMenuDispatcher {
  public static dispatch(
    ctx: IEtContextMenuRuntime,
    cmdId: string,
    payloadValue?: string
  ): boolean {
    const norm = cmdId.toLowerCase();
    if (this.handleClipboardAndClear(ctx, norm)) return true;
    if (this.handleCellAnnotationAndLink(ctx, norm, payloadValue)) return true;
    if (this.handleRowAndColumnOps(ctx, norm, payloadValue)) return true;
    if (this.handlePivotContextOps(ctx, norm)) return true;
    if (this.handleListRangeOps(ctx, norm)) return true;
    return this.handleSheetTabOps(ctx, norm, payloadValue);
  }

  private static handleClipboardAndClear(ctx: IEtContextMenuRuntime, id: string): boolean {
    const coord = parseCellCoordString(ctx.selectedCoord);
    if (!coord) return false;
    if (id === "copy" || id === "cut") {
      const cell = ctx.matrix.getCell(coord.row, coord.col);
      ctx.clipboardText = cell?.value !== null && cell?.value !== undefined ? String(cell.value) : "";
      if (id === "cut") ctx.matrix.deleteCell(coord.row, coord.col);
      return true;
    }
    if (id === "paste" || id === "pastespecialvalues") {
      ctx.matrix.setCell(coord.row, coord.col, {
        value: ctx.clipboardText,
        formattedText: ctx.clipboardText
      });
      return true;
    }
    if (id === "rbclearcontents" || id === "rbclearall") {
      ctx.matrix.deleteCell(coord.row, coord.col);
      if (id === "rbclearall") ctx.variety.deleteComment(coord.row, coord.col);
      return true;
    }
    if (id === "clearspace" || id === "clearlinefeed" || id === "clearinvisiblewords") {
      const raw = String(ctx.matrix.getCell(coord.row, coord.col)?.value ?? "");
      const cleaned = raw.replace(/[\s\u200B-\u200D\uFEFF]+/g, "");
      ctx.matrix.setCell(coord.row, coord.col, { value: cleaned, formattedText: cleaned });
      return true;
    }
    return false;
  }

  private static handleCellAnnotationAndLink(
    ctx: IEtContextMenuRuntime,
    id: string,
    payload?: string
  ): boolean {
    const coord = parseCellCoordString(ctx.selectedCoord);
    if (!coord) return false;
    if (id === "insertcomment") {
      ctx.variety.setComment(coord.row, coord.col, {
        author: "ET 用户",
        text: payload || "批注内容",
        createdAt: Date.now()
      });
      return true;
    }
    if (id === "deletecomment") {
      ctx.variety.deleteComment(coord.row, coord.col);
      return true;
    }
    if (id === "edithyperlink" || id === "inserthyperlinkinpopup") {
      ctx.variety.setHyperlink(coord.row, coord.col, {
        target: payload || "https://example.com"
      });
      return true;
    }
    if (
      id === "formatcellsinpopup" ||
      id === "autofilterbyvalue" ||
      id === "sortascinpopup" ||
      id === "pickfromdropdownlist" ||
      id === "insertcellsdialog" ||
      id === "deletecmdlist"
    ) {
      ctx.lastMenuAction = `单元格上下文操作: ${id}`;
      return true;
    }
    return false;
  }

  private static handleRowAndColumnOps(
    ctx: IEtContextMenuRuntime,
    id: string,
    payload?: string
  ): boolean {
    if (id === "rowheight" || id === "rowautofit") {
      const h = id === "rowautofit" ? 24 : Number(payload || 28);
      ctx.rowHeights.set(ctx.selectedRow, isNaN(h) ? 24 : h);
      return true;
    }
    if (id === "columnwidth" || id === "cellautofitselectioninpop") {
      const w = id.includes("autofit") ? 108 : Number(payload || 100);
      ctx.colWidths.set(ctx.selectedCol, isNaN(w) ? 100 : w);
      return true;
    }
    if (id === "hiderow") { ctx.hiddenRows.add(ctx.selectedRow); return true; }
    if (id === "unhiderow") { ctx.hiddenRows.delete(ctx.selectedRow); return true; }
    if (id === "hidecolumn") { ctx.hiddenCols.add(ctx.selectedCol); return true; }
    if (id === "unhidecolumn") { ctx.hiddenCols.delete(ctx.selectedCol); return true; }
    if (
      id === "insertrowsup" ||
      id === "insertrowsdown" ||
      id === "deletedialogforrow" ||
      id === "insertcolumnsleft" ||
      id === "insertcolumnsright" ||
      id === "deletedialogforcolumn"
    ) {
      ctx.lastMenuAction = `行列结构调整: ${id}`;
      return true;
    }
    return false;
  }

  private static handlePivotContextOps(ctx: IEtContextMenuRuntime, id: string): boolean {
    if (id === "ptrefreshdatapopup") { ctx.pivotRefreshedCount += 1; return true; }
    if (id === "ptexpandfield" || id === "ptexpand") { ctx.pivotExpanded = true; return true; }
    if (id === "ptcollapsefield" || id === "ptcollapse") { ctx.pivotExpanded = false; return true; }
    if (id === "ptgrouppopup") { ctx.pivotGrouped = true; return true; }
    if (id === "ptungrouppopup") { ctx.pivotGrouped = false; return true; }
    if (
      id === "ptsortpopup" ||
      id === "ptsummarizevaluesby" ||
      id === "ptfieldsettingspopup" ||
      id === "ptshowfieldlistpopup"
    ) {
      ctx.lastMenuAction = `透视表右键指令: ${id}`;
      return true;
    }
    return false;
  }

  private static handleListRangeOps(ctx: IEtContextMenuRuntime, id: string): boolean {
    if (id === "inserttablerowsabove" || id === "inserttablerowsbelow") {
      ctx.listRowCount += 1;
      return true;
    }
    if (id === "deletetablerows") {
      ctx.listRowCount = Math.max(1, ctx.listRowCount - 1);
      return true;
    }
    if (id === "inserttablecolumnsleft" || id === "inserttablecolumnsright") {
      ctx.listColCount += 1;
      return true;
    }
    if (id === "deletetablecolumns") {
      ctx.listColCount = Math.max(1, ctx.listColCount - 1);
      return true;
    }
    if (id === "toggletabletotalrow") {
      ctx.listTotalRowEnabled = !ctx.listTotalRowEnabled;
      return true;
    }
    if (id === "convertlisttorange") {
      ctx.listConvertedToRange = true;
      return true;
    }
    return false;
  }

  private static handleSheetTabOps(
    ctx: IEtContextMenuRuntime,
    id: string,
    payload?: string
  ): boolean {
    if (id === "insertsheet_shortcut_sheettab" || id === "duplicatesheet") {
      ctx.sheetManager.addSheet(payload || `Sheet${ctx.sheetManager.getSheetCount() + 1}`);
      return true;
    }
    if (id === "deletesheettab") {
      return ctx.sheetManager.removeSheet(ctx.activeSheetIndex);
    }
    if (id === "renamesheet" && payload) {
      return ctx.sheetManager.renameSheet(ctx.activeSheetIndex, payload);
    }
    if (id === "sheettabcolor") {
      ctx.sheetManager.setTabColor(ctx.activeSheetIndex, payload || "#EF4444");
      return true;
    }
    if (id === "hidesheet") {
      ctx.sheetManager.setVisibility(ctx.activeSheetIndex, "HIDDEN");
      return true;
    }
    if (id === "unhidesheet") {
      const idx = payload !== undefined ? Number(payload) : ctx.activeSheetIndex;
      ctx.sheetManager.setVisibility(isNaN(idx) ? ctx.activeSheetIndex : idx, "VISIBLE");
      return true;
    }
    if (id === "selectallsheets") {
      ctx.allSheetsSelected = true;
      return true;
    }
    if (id === "movecopysheet" || id === "viewsheetcode" || id === "protectsheet") {
      ctx.lastMenuAction = `工作表标签操作: ${id}`;
      return true;
    }
    return false;
  }
}
