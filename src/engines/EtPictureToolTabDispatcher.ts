/**
 * 电子表格 (ET) 图片工具上下文选项卡 (CT_PictureTool) 派发器
 * 对齐 dist/shell_bundle.json 中 6 个功能组 32 个控件
 */

export interface IEtPictureToolContext {
  imageSrc: string;
  isCropping: boolean;
  heightPx: number;
  widthPx: number;
  originalHeightPx: number;
  originalWidthPx: number;
  lockAspectRatio: boolean;
  transparentColor?: string;
  backgroundRemoved: boolean;
  contrastPercent: number;
  brightnessPercent: number;
  borderColor: string;
  effectName: string;
  rotationDeg: number;
  zIndex: number;
  isGrouped: boolean;
  isCompressed: boolean;
  ocrExtractedText?: string;
}

export class EtPictureToolTabDispatcher {
  public static dispatch(
    ctx: IEtPictureToolContext,
    cmdId: string,
    payloadValue?: string
  ): boolean {
    const norm = cmdId.toLowerCase();
    if (this.handleAdjustAndSize(ctx, norm, payloadValue)) return true;
    if (this.handleStyleAndColor(ctx, norm, payloadValue)) return true;
    return this.handleArrangeAndAdvanced(ctx, norm, payloadValue);
  }

  private static handleAdjustAndSize(
    ctx: IEtPictureToolContext,
    id: string,
    payload?: string
  ): boolean {
    if (id.includes("changepicture") || id === "m_insertpicture") {
      ctx.imageSrc = payload || "replaced_image.png";
      return true;
    }
    if (id === "picturecrop") { ctx.isCropping = !ctx.isCropping; return true; }
    if (id === "pictureheight") {
      const h = Number(payload);
      if (!isNaN(h) && h > 0) ctx.heightPx = h;
      return true;
    }
    if (id === "picturewidth") {
      const w = Number(payload);
      if (!isNaN(w) && w > 0) ctx.widthPx = w;
      return true;
    }
    if (id.includes("lockaspectratio")) {
      ctx.lockAspectRatio = !ctx.lockAspectRatio;
      return true;
    }
    if (id.includes("resetsize")) {
      ctx.heightPx = ctx.originalHeightPx;
      ctx.widthPx = ctx.originalWidthPx;
      return true;
    }
    if (id.includes("imagedbclick") || id === "imagepreview") return true;
    return false;
  }

  private static handleStyleAndColor(
    ctx: IEtPictureToolContext,
    id: string,
    payload?: string
  ): boolean {
    if (id.includes("digoutpicturebackground")) { ctx.backgroundRemoved = true; return true; }
    if (id.includes("settransparentcolor")) { ctx.transparentColor = payload || "#FFFFFF"; return true; }
    if (id === "picturemorecontrast") { ctx.contrastPercent = Math.min(200, ctx.contrastPercent + 10); return true; }
    if (id === "picturelesscontrast") { ctx.contrastPercent = Math.max(0, ctx.contrastPercent - 10); return true; }
    if (id === "picturemorebrightness") { ctx.brightnessPercent = Math.min(200, ctx.brightnessPercent + 10); return true; }
    if (id === "picturelessbrightness") { ctx.brightnessPercent = Math.max(0, ctx.brightnessPercent - 10); return true; }
    if (id.includes("picturelinecolor")) { ctx.borderColor = payload || "#0F172A"; return true; }
    if (id.includes("shapeeffects")) { ctx.effectName = payload || "Reflection"; return true; }
    if (id.includes("resetpicture")) {
      ctx.contrastPercent = 100;
      ctx.brightnessPercent = 100;
      ctx.effectName = "none";
      return true;
    }
    if (id.includes("picedit") || id.includes("photoedit") || id === "picturecolor") return true;
    return false;
  }

  private static handleArrangeAndAdvanced(
    ctx: IEtPictureToolContext,
    id: string,
    payload?: string
  ): boolean {
    if (id.includes("picture_m_rotate")) {
      const deg = Number(payload ?? 90);
      ctx.rotationDeg = (ctx.rotationDeg + (isNaN(deg) ? 90 : deg)) % 360;
      return true;
    }
    if (id.includes("picture_m_group")) { ctx.isGrouped = !ctx.isGrouped; return true; }
    if (id.includes("bringforward")) { ctx.zIndex += 1; return true; }
    if (id.includes("sendbackward")) { ctx.zIndex = Math.max(0, ctx.zIndex - 1); return true; }
    if (id.includes("pictures_compress")) { ctx.isCompressed = true; return true; }
    if (id.includes("picture_ocr")) { ctx.ocrExtractedText = payload || "OCR识别表格文本"; return true; }
    if (
      id.includes("picture_m_align") ||
      id.includes("objectselect") ||
      id.includes("detailedsettings") ||
      id.includes("picture_batch")
    ) {
      return true;
    }
    return false;
  }
}
