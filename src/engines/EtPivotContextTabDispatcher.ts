/**
 * 电子表格 (ET) 数据透视表上下文选项卡 (CT_PivotTableOptions & CT_PivotTableDesign) 派发器
 * 对齐 dist/shell_bundle.json 中 12 个功能组 35 个控件
 */

export type PivotReportLayoutType = "compact" | "outline" | "tabular";

export interface IEtPivotContextState {
  pivotName: string;
  activeField: string;
  sourceRange: string;
  isExpanded: boolean;
  isGrouped: boolean;
  showFieldList: boolean;
  showCollapseButtons: boolean;
  showFieldCaptions: boolean;
  showFilterButtons: boolean;
  showSubtotals: boolean;
  showGrandTotals: boolean;
  reportLayout: PivotReportLayoutType;
  insertBlankRows: boolean;
  rowHeader: boolean;
  colHeader: boolean;
  bandedRows: boolean;
  bandedCols: boolean;
  styleName: string;
  refreshCount: number;
  connectedSlicers: string[];
  isDeleted: boolean;
  lastPivotAction?: string;
}

export class EtPivotContextTabDispatcher {
  public static dispatch(
    ctx: IEtPivotContextState,
    cmdId: string,
    payloadValue?: string
  ): boolean {
    const norm = cmdId.toLowerCase();
    if (this.handleOptionsCore(ctx, norm, payloadValue)) return true;
    if (this.handleOptionsDataAndDisplay(ctx, norm, payloadValue)) return true;
    return this.handleDesignTab(ctx, norm, payloadValue);
  }

  private static handleOptionsCore(
    ctx: IEtPivotContextState,
    id: string,
    payload?: string
  ): boolean {
    if (id.includes("pivottablename")) {
      if (payload) ctx.pivotName = payload;
      ctx.lastPivotAction = `透视表名称: ${ctx.pivotName}`;
      return true;
    }
    if (id.includes("ptactivefield")) {
      if (payload) ctx.activeField = payload;
      return true;
    }
    if (id.includes("ptexpandfield")) {
      ctx.isExpanded = true;
      return true;
    }
    if (id.includes("ptcollapsefield")) {
      ctx.isExpanded = false;
      return true;
    }
    if (id.includes("ptungroup")) {
      ctx.isGrouped = false;
      return true;
    }
    if (id.includes("ptgroup")) {
      ctx.isGrouped = true;
      return true;
    }
    if (id.includes("pt_insertslicer") || id.includes("pt_filterconnection")) {
      ctx.connectedSlicers.push(payload || `切片器_${ctx.connectedSlicers.length + 1}`);
      return true;
    }
    return false;
  }

  private static handleOptionsDisplayToggles(ctx: IEtPivotContextState, id: string): boolean {
    if (id.includes("pivottableshowfieldlist")) {
      ctx.showFieldList = !ctx.showFieldList;
      return true;
    }
    if (id.includes("pivottableshowcollapsebuttons")) {
      ctx.showCollapseButtons = !ctx.showCollapseButtons;
      return true;
    }
    if (id.includes("pivottableshowfieldcaptions")) {
      ctx.showFieldCaptions = !ctx.showFieldCaptions;
      return true;
    }
    if (id.includes("ptfilterbutton")) {
      ctx.showFilterButtons = !ctx.showFilterButtons;
      return true;
    }
    return false;
  }

  private static handleOptionsDataAndDisplay(
    ctx: IEtPivotContextState,
    id: string,
    payload?: string
  ): boolean {
    if (id.includes("ptrefresh")) { ctx.refreshCount += 1; return true; }
    if (id.includes("ptchangedatasource")) { ctx.sourceRange = payload || ctx.sourceRange; return true; }
    if (id.includes("rbptdeletetable")) { ctx.isDeleted = true; return true; }
    if (this.handleOptionsDisplayToggles(ctx, id)) return true;
    const isMetaAction =
      id.includes("ptpivottableoptions") || id.includes("ptfieldsettings") || id.includes("rbpthide") ||
      id.includes("ptclear") || id.includes("ptselect") || id.includes("ptmove") ||
      id.includes("pivottablefielditem") || id.includes("pt_pivotchartwizard");
    if (isMetaAction) {
      ctx.lastPivotAction = `执行透视表分析指令: ${id}`;
      return true;
    }
    return false;
  }

  private static handleDesignTab(
    ctx: IEtPivotContextState,
    id: string,
    payload?: string
  ): boolean {
    if (id.includes("pivottablesubtotals")) {
      ctx.showSubtotals = !ctx.showSubtotals;
      return true;
    }
    if (id.includes("pivottablegrandtotals")) {
      ctx.showGrandTotals = !ctx.showGrandTotals;
      return true;
    }
    if (id.includes("reportlayout")) {
      ctx.reportLayout = (payload as PivotReportLayoutType) || "tabular";
      return true;
    }
    if (id.includes("blankrows")) {
      ctx.insertBlankRows = !ctx.insertBlankRows;
      return true;
    }
    if (id.includes("pivotrowheader")) {
      ctx.rowHeader = !ctx.rowHeader;
      return true;
    }
    if (id.includes("pivotcolumnheader")) {
      ctx.colHeader = !ctx.colHeader;
      return true;
    }
    if (id.includes("pivotbandedrows")) {
      ctx.bandedRows = !ctx.bandedRows;
      return true;
    }
    if (id.includes("pivotbandedcolumns")) {
      ctx.bandedCols = !ctx.bandedCols;
      return true;
    }
    if (id.includes("pivottablestylegallery")) {
      ctx.styleName = payload || "PivotStyleMedium9";
      return true;
    }
    return false;
  }
}
