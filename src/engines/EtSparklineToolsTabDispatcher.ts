/**
 * 电子表格 (ET) 迷你图工具上下文选项卡 (CT_SparklineTools) 派发器
 * 对齐 dist/shell_bundle.json 中 5 个功能组 17 个控件
 */

export type EtSparklineKind = "line" | "column" | "win_loss";

export interface IEtSparklineToolsContext {
  dataRange: string;
  kind: EtSparklineKind;
  highPoint: boolean;
  lowPoint: boolean;
  negativePoint: boolean;
  firstPoint: boolean;
  lastPoint: boolean;
  markers: boolean;
  styleName: string;
  seriesColor: string;
  markerColor: string;
  showAxis: boolean;
  isGrouped: boolean;
  isCleared: boolean;
}

export class EtSparklineToolsTabDispatcher {
  public static dispatch(
    ctx: IEtSparklineToolsContext,
    cmdId: string,
    payloadValue?: string
  ): boolean {
    const norm = cmdId.toLowerCase();
    if (this.handleDataAndType(ctx, norm, payloadValue)) return true;
    if (this.handlePointMarkers(ctx, norm)) return true;
    return this.handleStyleAndOps(ctx, norm, payloadValue);
  }

  private static handleDataAndType(
    ctx: IEtSparklineToolsContext,
    id: string,
    payload?: string
  ): boolean {
    if (id === "sparklineeditdata") {
      if (payload) ctx.dataRange = payload;
      return true;
    }
    if (id === "converttoline") {
      ctx.kind = "line";
      return true;
    }
    if (id === "converttocolumn") {
      ctx.kind = "column";
      return true;
    }
    if (id === "converttowinloss") {
      ctx.kind = "win_loss";
      return true;
    }
    return false;
  }

  private static handlePointMarkers(
    ctx: IEtSparklineToolsContext,
    id: string
  ): boolean {
    if (id === "highpoint") { ctx.highPoint = !ctx.highPoint; return true; }
    if (id === "lowpoint") { ctx.lowPoint = !ctx.lowPoint; return true; }
    if (id === "negativepoint") { ctx.negativePoint = !ctx.negativePoint; return true; }
    if (id === "firstpoint") { ctx.firstPoint = !ctx.firstPoint; return true; }
    if (id === "lastpoint") { ctx.lastPoint = !ctx.lastPoint; return true; }
    if (id === "markers") { ctx.markers = !ctx.markers; return true; }
    return false;
  }

  private static handleStyleAndOps(
    ctx: IEtSparklineToolsContext,
    id: string,
    payload?: string
  ): boolean {
    if (id === "sparklinestyle") {
      ctx.styleName = payload || "SparklineStyleAccent1";
      return true;
    }
    if (id === "sparklineseriescolor") {
      ctx.seriesColor = payload || "#2563EB";
      return true;
    }
    if (id === "markercolor") {
      ctx.markerColor = payload || "#DC2626";
      return true;
    }
    if (id === "sparkaxis") {
      ctx.showAxis = !ctx.showAxis;
      return true;
    }
    if (id === "groupsparkline") {
      ctx.isGrouped = true;
      return true;
    }
    if (id === "ungroupsparkline") {
      ctx.isGrouped = false;
      return true;
    }
    if (id === "clear") {
      ctx.isCleared = true;
      return true;
    }
    return false;
  }
}
