/**
 * 电子表格 (ET) 图表工具上下文选项卡 (CT_ChartTools) 派发器
 * 对齐 dist/shell_bundle.json 中 5 个功能组 11 个控件
 */

export interface IEtChartToolsContext {
  chartType: string;
  dataSourceRange: string;
  rowColSwitched: boolean;
  quickLayoutId: string;
  styleId: string;
  elements: string[];
  targetSheetName: string;
  selectedElement: string;
  isStyleReset: boolean;
}

export class EtChartToolsTabDispatcher {
  public static dispatch(
    ctx: IEtChartToolsContext,
    cmdId: string,
    payloadValue?: string
  ): boolean {
    const norm = cmdId.toLowerCase();
    const head = payloadValue ? payloadValue.split("|")[0].trim() : undefined;
    if (norm === "addchartelements") {
      const elem = head || "DataLabels";
      if (!ctx.elements.includes(elem)) ctx.elements.push(elem);
      return true;
    }
    if (norm === "chartquicklayout") {
      ctx.quickLayoutId = head || "Layout2";
      if (!ctx.elements.includes("DataLabels")) ctx.elements.push("DataLabels");
      return true;
    }
    if (norm === "changechartstyles" || norm === "onlinechart") {
      ctx.styleId = head || "Style5";
      ctx.isStyleReset = false;
      return true;
    }
    if (norm.includes("changecharttype")) {
      ctx.chartType = head || "line";
      return true;
    }
    return this.handleDataAndElementOps(ctx, norm, head);
  }

  private static handleDataAndElementOps(
    ctx: IEtChartToolsContext,
    id: string,
    payload?: string
  ): boolean {
    if (id === "switchrowcol") {
      ctx.rowColSwitched = !ctx.rowColSwitched;
      return true;
    }
    if (id === "editdatasource") {
      if (payload) ctx.dataSourceRange = payload;
      return true;
    }
    if (id === "rbmovechart") {
      ctx.targetSheetName = payload || "ChartSheet1";
      return true;
    }
    if (id.includes("chartelements")) {
      ctx.selectedElement = payload || "ChartTitle";
      return true;
    }
    if (id.includes("formatchartelement")) {
      return true;
    }
    if (id.includes("resettofitstyle")) {
      ctx.styleId = "Default";
      ctx.isStyleReset = true;
      return true;
    }
    return false;
  }
}
