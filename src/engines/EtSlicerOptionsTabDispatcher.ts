/**
 * 电子表格 (ET) 切片器工具上下文选项卡 (CT_SlicerOptions) 派发器
 * 对齐 dist/shell_bundle.json 中 5 个功能组 17 个控件
 */

export interface IEtSlicerOptionsContext {
  caption: string;
  connectedReports: string[];
  styleName: string;
  columns: number;
  itemHeightPx: number;
  itemWidthPx: number;
  shapeHeightPx: number;
  shapeWidthPx: number;
  zIndex: number;
  isGrouped: boolean;
  lastSlicerAction?: string;
}

export class EtSlicerOptionsTabDispatcher {
  public static dispatch(
    ctx: IEtSlicerOptionsContext,
    cmdId: string,
    payloadValue?: string
  ): boolean {
    const norm = cmdId.toLowerCase();
    if (this.handleSlicerMeta(ctx, norm, payloadValue)) return true;
    if (this.handleArrange(ctx, norm, payloadValue)) return true;
    return this.handleButtonAndSize(ctx, norm, payloadValue);
  }

  private static handleSlicerMeta(
    ctx: IEtSlicerOptionsContext,
    id: string,
    payload?: string
  ): boolean {
    if (id.includes("changeslicercaption")) {
      ctx.caption = payload || ctx.caption;
      return true;
    }
    if (id.includes("slicerreportconnection")) {
      if (payload && !ctx.connectedReports.includes(payload)) {
        ctx.connectedReports.push(payload);
      }
      return true;
    }
    if (id.includes("slicerstylegallery")) {
      ctx.styleName = payload || "SlicerStyleLight1";
      return true;
    }
    if (id.includes("slicersetting")) {
      ctx.lastSlicerAction = "切片器设置已更新";
      return true;
    }
    return false;
  }

  private static handleArrange(
    ctx: IEtSlicerOptionsContext,
    id: string,
    _payload?: string
  ): boolean {
    if (id.includes("bringforward")) {
      ctx.zIndex += 1;
      return true;
    }
    if (id.includes("sendbackward")) {
      ctx.zIndex = Math.max(0, ctx.zIndex - 1);
      return true;
    }
    if (id.includes("slicer_m_group")) {
      ctx.isGrouped = !ctx.isGrouped;
      return true;
    }
    if (id.includes("slicer_m_align") || id.includes("slicer_m_rotate") || id.includes("objectselect_slicer")) {
      ctx.lastSlicerAction = `切片器排列操作: ${id}`;
      return true;
    }
    return false;
  }

  private static handleButtonAndSize(
    ctx: IEtSlicerOptionsContext,
    id: string,
    payload?: string
  ): boolean {
    const numeric = Number(payload);
    if (id === "slicercolumn") {
      ctx.columns = !isNaN(numeric) && numeric >= 1 ? Math.floor(numeric) : ctx.columns;
      return true;
    }
    if (id === "sliceritemheight") {
      ctx.itemHeightPx = !isNaN(numeric) && numeric > 0 ? numeric : ctx.itemHeightPx;
      return true;
    }
    if (id === "sliceritemwidth") {
      ctx.itemWidthPx = !isNaN(numeric) && numeric > 0 ? numeric : ctx.itemWidthPx;
      return true;
    }
    if (id === "shapeheight") {
      ctx.shapeHeightPx = !isNaN(numeric) && numeric > 0 ? numeric : ctx.shapeHeightPx;
      return true;
    }
    if (id === "shapewidth") {
      ctx.shapeWidthPx = !isNaN(numeric) && numeric > 0 ? numeric : ctx.shapeWidthPx;
      return true;
    }
    if (id === "moveslicer") {
      ctx.lastSlicerAction = `切片器已移动至: ${payload || "新位置"}`;
      return true;
    }
    return false;
  }
}
