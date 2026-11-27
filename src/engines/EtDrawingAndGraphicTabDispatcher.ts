/**
 * 电子表格 (ET) 绘图工具与图形工具上下文选项卡 (CT_DrawingTools & CT_GraphicTool) 派发器
 * 对齐 dist/shell_bundle.json 中 12 个功能组 33 个控件
 */

export interface IEtDrawingAndGraphicContext {
  formatPainterActive: boolean;
  insertedShapes: string[];
  editingPoints: boolean;
  styleName: string;
  fillColor: string;
  lineColor: string;
  effectName: string;
  rotationDeg: number;
  zIndex: number;
  isGrouped: boolean;
  isCropping: boolean;
  heightPx: number;
  widthPx: number;
  lastDrawingAction?: string;
}

export class EtDrawingAndGraphicTabDispatcher {
  public static dispatch(
    ctx: IEtDrawingAndGraphicContext,
    cmdId: string,
    payloadValue?: string
  ): boolean {
    const norm = cmdId.toLowerCase();
    if (this.handleShapeInsertAndStyle(ctx, norm, payloadValue)) return true;
    if (this.handleArrangeOps(ctx, norm, payloadValue)) return true;
    return this.handleSizeAndSettings(ctx, norm, payloadValue);
  }

  private static handleShapeInsertAndStyle(
    ctx: IEtDrawingAndGraphicContext,
    id: string,
    payload?: string
  ): boolean {
    if (id.includes("formatpainter") || id === "formatpicture") {
      ctx.formatPainterActive = !ctx.formatPainterActive;
      return true;
    }
    if (id.includes("shapesindrawing") || id.includes("inserttextbox")) {
      ctx.insertedShapes.push(payload || (id.includes("textbox") ? "textbox" : "rect"));
      return true;
    }
    if (id.includes("editpoints")) {
      ctx.editingPoints = !ctx.editingPoints;
      return true;
    }
    if (id.includes("shapestyles") || id.includes("graphicstyles")) {
      ctx.styleName = payload || "ColoredFillAccent1";
      return true;
    }
    if (id.includes("shapefillcolor") || id.includes("graphicfillcolor")) {
      ctx.fillColor = payload || "#3B82F6";
      return true;
    }
    if (id.includes("shapelinecolor") || id.includes("graphiclinecolor")) {
      ctx.lineColor = payload || "#1D4ED8";
      return true;
    }
    if (id.includes("shapeeffects") || id.includes("graphiceffects")) {
      ctx.effectName = payload || "ShadowOuter";
      return true;
    }
    return false;
  }

  private static handleArrangeOps(
    ctx: IEtDrawingAndGraphicContext,
    id: string,
    payload?: string
  ): boolean {
    if (id.includes("bringforward")) {
      ctx.zIndex += 1;
      return true;
    }
    if (id.includes("sendbackward")) {
      ctx.zIndex = Math.max(0, ctx.zIndex - 1);
      return true;
    }
    if (id.includes("drawing_m_group")) {
      ctx.isGrouped = !ctx.isGrouped;
      return true;
    }
    if (id.includes("drawing_m_rotate")) {
      const deg = Number(payload ?? 90);
      ctx.rotationDeg = (ctx.rotationDeg + (isNaN(deg) ? 90 : deg)) % 360;
      return true;
    }
    if (id.includes("drawing_m_align") || id.includes("objectselect")) {
      ctx.lastDrawingAction = `图形排列对齐指令: ${id}`;
      return true;
    }
    return false;
  }

  private static handleSizeAndSettings(
    ctx: IEtDrawingAndGraphicContext,
    id: string,
    payload?: string
  ): boolean {
    if (id === "picturecrop") {
      ctx.isCropping = !ctx.isCropping;
      return true;
    }
    if (id === "shapeheight") {
      const val = Number(payload);
      if (!isNaN(val) && val > 0) ctx.heightPx = val;
      return true;
    }
    if (id === "shapewidth") {
      const val = Number(payload);
      if (!isNaN(val) && val > 0) ctx.widthPx = val;
      return true;
    }
    if (id.includes("detailedsettings")) {
      ctx.lastDrawingAction = "图形详细设置已打开";
      return true;
    }
    return false;
  }
}
