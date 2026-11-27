/**
 * 电子表格 (ET) 文本工具上下文选项卡 (CT_TextTool) 派发器
 * 对齐 dist/shell_bundle.json 中 6 个功能组 28 个控件
 */

export interface IEtTextToolContext {
  formatPainterActive: boolean;
  fontName: string;
  fontSizePt: number;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strikeThrough: boolean;
  fontColor: string;
  alignH: "left" | "center" | "right";
  alignV: "top" | "center" | "bottom";
  indentLevel: number;
  wordArtStyle: string;
  textFill: string;
  textOutline: string;
  textEffect: string;
  shapeStyle: string;
  shapeFill: string;
  shapeLine: string;
  shapeEffect: string;
}

export class EtTextToolTabDispatcher {
  public static dispatch(
    ctx: IEtTextToolContext,
    cmdId: string,
    payloadValue?: string
  ): boolean {
    const norm = cmdId.toLowerCase();
    if (this.handleFontGroup(ctx, norm, payloadValue)) return true;
    if (this.handleAlignmentGroup(ctx, norm)) return true;
    return this.handleWordArtAndShapeStyles(ctx, norm, payloadValue);
  }

  private static handleFontGroup(
    ctx: IEtTextToolContext,
    id: string,
    payload?: string
  ): boolean {
    if (id === "rformatpainter") { ctx.formatPainterActive = !ctx.formatPainterActive; return true; }
    if (id.includes("fontname")) { ctx.fontName = payload || ctx.fontName; return true; }
    if (id.includes("fontsize")) {
      const size = Number(payload);
      if (!isNaN(size) && size > 0) ctx.fontSizePt = size;
      return true;
    }
    if (id === "bold") { ctx.bold = !ctx.bold; return true; }
    if (id === "italic") { ctx.italic = !ctx.italic; return true; }
    if (id === "underline") { ctx.underline = !ctx.underline; return true; }
    if (id === "strikethrough") { ctx.strikeThrough = !ctx.strikeThrough; return true; }
    if (id.includes("fontcolor")) { ctx.fontColor = payload || "#111827"; return true; }
    if (id === "growfont") { ctx.fontSizePt = Math.min(72, ctx.fontSizePt + 2); return true; }
    if (id === "shrinkfont") { ctx.fontSizePt = Math.max(6, ctx.fontSizePt - 2); return true; }
    if (id.includes("clearwordart")) {
      ctx.wordArtStyle = "none";
      ctx.textEffect = "none";
      return true;
    }
    return false;
  }

  private static handleAlignmentGroup(ctx: IEtTextToolContext, id: string): boolean {
    if (id === "valigntop") { ctx.alignV = "top"; return true; }
    if (id === "valigncenter") { ctx.alignV = "center"; return true; }
    if (id === "valignbottom") { ctx.alignV = "bottom"; return true; }
    if (id === "ralignleft") { ctx.alignH = "left"; return true; }
    if (id === "raligncenter") { ctx.alignH = "center"; return true; }
    if (id === "ralignright") { ctx.alignH = "right"; return true; }
    if (id === "rb_increaseindent") { ctx.indentLevel += 1; return true; }
    if (id === "rb_decreaseindent") { ctx.indentLevel = Math.max(0, ctx.indentLevel - 1); return true; }
    return false;
  }

  private static handleWordArtAndShapeStyles(
    ctx: IEtTextToolContext,
    id: string,
    payload?: string
  ): boolean {
    if (id.includes("fontstyles")) { ctx.wordArtStyle = payload || "WordArtStyle1"; return true; }
    if (id === "textfill") { ctx.textFill = payload || "#2563EB"; return true; }
    if (id === "fontoutline") { ctx.textOutline = payload || "#1E40AF"; return true; }
    if (id === "fonteffects") { ctx.textEffect = payload || "Glow"; return true; }
    if (id.includes("shapestyles")) { ctx.shapeStyle = payload || "SubtleEffect1"; return true; }
    if (id.includes("shapefillcolor")) { ctx.shapeFill = payload || "#EFF6FF"; return true; }
    if (id.includes("shapelinecolor")) { ctx.shapeLine = payload || "#93C5FD"; return true; }
    if (id.includes("shapeeffects")) { ctx.shapeEffect = payload || "SoftEdges"; return true; }
    if (id.includes("detailedsettings")) return true;
    return false;
  }
}
