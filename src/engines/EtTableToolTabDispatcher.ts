/**
 * 电子表格 (ET) 表格工具上下文选项卡 (CT_TableTool) 派发器
 * 对齐 dist/shell_bundle.json 中 4 个功能组 14 个控件
 */

import { isEnglishLocale } from "../i18n";

export interface IEtTableToolContext {
  tableName: string;
  tableRange: string;
  isConvertedToRange: boolean;
  headerRow: boolean;
  totalRow: boolean;
  firstColumn: boolean;
  lastColumn: boolean;
  bandedRows: boolean;
  bandedColumns: boolean;
  styleName: string;
  slicersInserted: string[];
  lastTableAction?: string;
}

export class EtTableToolTabDispatcher {
  public static dispatch(
    ctx: IEtTableToolContext,
    cmdId: string,
    payloadValue?: string
  ): boolean {
    const norm = cmdId.toLowerCase();
    if (this.handlePropertiesAndTools(ctx, norm, payloadValue)) return true;
    return this.handleStyleOptions(ctx, norm, payloadValue);
  }

  private static handlePropertiesAndTools(
    ctx: IEtTableToolContext,
    id: string,
    payload?: string
  ): boolean {
    const en = isEnglishLocale();
    if (id === "tablename") {
      if (payload) ctx.tableName = payload;
      return true;
    }
    if (id === "resizetable") {
      if (payload) ctx.tableRange = payload;
      ctx.lastTableAction = en ? `Table range resized to: ${ctx.tableRange}` : `表格区域已调整为: ${ctx.tableRange}`;
      return true;
    }
    if (id === "converttorange") {
      ctx.isConvertedToRange = true;
      ctx.lastTableAction = en ? "Structured table converted to normal cell range" : "结构化表格已转换为普通单元格区域";
      return true;
    }
    if (id === "insertslicer") {
      const defaultCaption = en ? `TableSlicer_${ctx.slicersInserted.length + 1}` : `表切片器_${ctx.slicersInserted.length + 1}`;
      ctx.slicersInserted.push(payload || defaultCaption);
      return true;
    }
    if (id === "repeatworddelete" || id === "airecommendpivottabletab") {
      ctx.lastTableAction = en ? `Executed table tool command: ${id}` : `执行表格工具命令: ${id}`;
      return true;
    }
    return false;
  }

  private static handleStyleOptions(
    ctx: IEtTableToolContext,
    id: string,
    payload?: string
  ): boolean {
    if (id === "headerrow") {
      ctx.headerRow = !ctx.headerRow;
      return true;
    }
    if (id === "totalrow") {
      ctx.totalRow = !ctx.totalRow;
      return true;
    }
    if (id === "firstcolumn") {
      ctx.firstColumn = !ctx.firstColumn;
      return true;
    }
    if (id === "lastcolumn") {
      ctx.lastColumn = !ctx.lastColumn;
      return true;
    }
    if (id === "bandedrows") {
      ctx.bandedRows = !ctx.bandedRows;
      return true;
    }
    if (id === "bandedcolumns") {
      ctx.bandedColumns = !ctx.bandedColumns;
      return true;
    }
    if (id === "tablestylegallery") {
      ctx.styleName = payload || "TableStyleMedium2";
      return true;
    }
    return false;
  }
}
