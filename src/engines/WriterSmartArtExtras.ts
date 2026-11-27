/**
 * SmartArt 格式选项卡（CT_SmartArtFormatTool）与图形工具选项卡（CT_GraphicTool）扩展命令处理。
 */

import { openColorDialog, pickScreenColor } from "../components/ColorDialog";
import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { t } from "../i18n";
import { toggleWriterSelectionPane } from "./WriterSelectionPane";
import { readSmartArtData, writeSmartArtData, type SmartArtData, type SmartArtStyle } from "./WriterSmartArt";

const SHAPE_STYLE_CYCLE: ReadonlyArray<readonly [string, string, string]> = [
  ["card", "#dbeafe", "#2563eb"],
  ["pill", "#dcfce7", "#16a34a"],
  ["sharp", "#fef3c7", "#d97706"],
  ["default", "#eef3ff", "#64748b"]
];

function isHexColor(val: string | undefined): val is string {
  return Boolean(val && /^#[0-9a-fA-F]{6}$/.test(val));
}

function mutateSmartArtFontStyle(style: SmartArtStyle, norm: string, payload?: string): boolean {
  if (norm === "smartartunderline" || norm.startsWith("underline")) {
    style.underline = !style.underline;
    return true;
  }
  if (norm === "strikethought" || norm === "strikethrough") {
    style.strikethrough = !style.strikethrough;
    return true;
  }
  if (norm === "emphasismark" || norm === "rbemphasismark") {
    style.emphasisMark = !style.emphasisMark;
    return true;
  }
  if (norm === "growfontrainbow") { style.fontSize = Math.min(72, style.fontSize + 2); return true; }
  if (norm === "shrinkfontrainbow") { style.fontSize = Math.max(6, style.fontSize - 2); return true; }
  if (norm === "highlightcolor") {
    style.highlightColor = isHexColor(payload) ? payload : style.highlightColor ? undefined : "#fef08a";
    return true;
  }
  if (norm === "clearformatsrainbow") {
    Object.assign(style, {
      bold: false,
      italic: false,
      underline: false,
      strikethrough: false,
      emphasisMark: false,
      script: "none",
      highlightColor: undefined,
      fontFamily: "",
      textColor: "#1e293b",
      fontSize: 12
    });
    return true;
  }
  return false;
}

function mutateSmartArtFillAndStroke(style: SmartArtStyle, norm: string, payload?: string): boolean {
  if (norm === "smartartlinecolorindrawingtooltab" || norm === "graphiclinecolor") {
    style.strokeColor = isHexColor(payload) ? payload : style.strokeColor === "#2563eb" ? "#0f172a" : "#2563eb";
    return true;
  }
  if (norm === "graphicfillcolor") {
    style.fill = isHexColor(payload) ? payload : style.fill === "#dbeafe" ? "#dcfce7" : "#dbeafe";
    return true;
  }
  if (norm === "smartartlinestylepalette" || norm === "linestylepalette") {
    style.strokeWidth = ((style.strokeWidth ?? 1) % 4) + 1;
    return true;
  }
  if (norm === "smartartdashstylepalette" || norm === "dashstylepalette") {
    const dashes = ["", "4,3", "8,4", "2,2"];
    style.strokeDash = dashes[(dashes.indexOf(style.strokeDash ?? "") + 1) % dashes.length];
    return true;
  }
  return false;
}

function mutateSmartArtParagraphProps(style: SmartArtStyle, norm: string, payload?: string): boolean {
  if (norm === "rbaligntop") { style.vertAlign = "top"; return true; }
  if (norm === "rbaligncenter" || norm === "smartartnodealign") {
    style.vertAlign = style.vertAlign === "middle" ? "top" : "middle";
    return true;
  }
  if (norm === "rbalignbottom") { style.vertAlign = "bottom"; return true; }
  if (norm === "formatalignjustify" || norm === "formataligndistributed") {
    style.align = style.align === "middle" ? "start" : "middle";
    return true;
  }
  if (norm === "smartarttextdirection" || norm === "textdirection") {
    const raw = (payload ?? "").toLowerCase();
    if (raw.includes("90")) style.textDirection = "rotate90";
    else if (raw.includes("270")) style.textDirection = "rotate270";
    else if (raw.includes("竖排") || raw.includes("堆积")) style.textDirection = "verticalRl";
    else style.textDirection = style.textDirection === "verticalRl" ? "horizontal" : "verticalRl";
    return true;
  }
  if (norm.startsWith("bullets") || norm === "morebullets" || norm.startsWith("numbering")) {
    const raw = payload ?? "";
    if (raw.includes("无")) style.bulletPrefix = "";
    else if (norm.startsWith("numbering")) style.bulletPrefix = style.bulletPrefix === "1. " ? "" : "1. ";
    else style.bulletPrefix = style.bulletPrefix === "• " ? "▪ " : "• ";
    return true;
  }
  return false;
}

function mutateSmartArtStylesAndEffects(style: SmartArtStyle, norm: string): boolean {
  if (norm === "shapestyles" || norm === "graphicstylesindrawingtooltab") {
    const curIdx = SHAPE_STYLE_CYCLE.findIndex((it) => it[0] === (style.shapePreset ?? "default"));
    const next = SHAPE_STYLE_CYCLE[(curIdx + 1) % SHAPE_STYLE_CYCLE.length];
    style.shapePreset = next[0];
    style.fill = next[1];
    style.strokeColor = next[2];
    return true;
  }
  const isEffectCmd =
    norm === "graphiceffectsindrawingtooltab" ||
    norm === "shadowindrawingtooltab" ||
    norm === "reflectionindrawingtooltab" ||
    norm === "glowindrawingtooltab" ||
    norm === "softedgesindrawingtooltab" ||
    norm === "3drotationindrawingtooltab" ||
    norm === "moreeffects";
  if (isEffectCmd) {
    style.effectPreset = style.effectPreset === norm ? undefined : norm;
    return true;
  }
  return false;
}

function applyGraphicContainerTransform(el: HTMLElement, style: SmartArtStyle): void {
  const parts: string[] = [];
  if (style.rotationDeg) parts.push(`rotate(${style.rotationDeg}deg)`);
  if (style.flipX) parts.push("scaleX(-1)");
  if (style.flipY) parts.push("scaleY(-1)");
  el.style.transform = parts.join(" ");
  if (style.zOrder !== undefined) {
    el.style.position = "relative";
    el.style.zIndex = String(style.zOrder);
  }
}

function mutateGraphicRotateAndZOrder(el: HTMLElement, style: SmartArtStyle, norm: string): boolean {
  if (norm === "m_rotateingraphictool" || norm === "rotateright") {
    style.rotationDeg = ((style.rotationDeg ?? 0) + 90) % 360;
    applyGraphicContainerTransform(el, style);
    return true;
  }
  if (norm === "rotateleft") { style.rotationDeg = ((style.rotationDeg ?? 0) + 270) % 360; applyGraphicContainerTransform(el, style); return true; }
  if (norm === "fliphorizontal") { style.flipX = !style.flipX; applyGraphicContainerTransform(el, style); return true; }
  if (norm === "flipvertical") { style.flipY = !style.flipY; applyGraphicContainerTransform(el, style); return true; }
  if (norm === "freerotate") { style.rotationDeg = ((style.rotationDeg ?? 0) + 15) % 360; applyGraphicContainerTransform(el, style); return true; }
  if (norm.includes("bringforward") || norm.includes("bringtofront") || norm.includes("bringinfront")) {
    style.zOrder = (style.zOrder ?? 1) + 1;
    applyGraphicContainerTransform(el, style);
    return true;
  }
  if (norm.includes("sendbackward") || norm.includes("sendtoback") || norm.includes("sendbehind")) {
    style.zOrder = Math.max(0, (style.zOrder ?? 1) - 1);
    applyGraphicContainerTransform(el, style);
    return true;
  }
  return false;
}

function mutateGraphicWrapAlignGroup(el: HTMLElement, style: SmartArtStyle, norm: string): boolean {
  if (norm === "textwrappingmenuingraphictool" || norm.startsWith("wrapping") || norm === "behindtext" || norm === "infrontoftext" || norm === "through") {
    style.wrapMode = style.wrapMode === norm ? "inline" : norm;
    el.style.display = norm.includes("inline") ? "inline-block" : "block";
    return true;
  }
  if (
    norm === "m_aligningraphictool" ||
    norm.startsWith("drawalign") ||
    norm.startsWith("aligndistribute") ||
    norm === "alignmentcontrol" ||
    norm === "equalheight" ||
    norm === "equalwidth" ||
    norm === "rbequalsize" ||
    norm === "rbgrid" ||
    norm === "rbgridlines"
  ) {
    style.alignMode = style.alignMode === norm ? "default" : norm;
    el.style.marginLeft = norm.includes("right") || norm.includes("center") ? "auto" : "0";
    el.style.marginRight = norm.includes("left") || norm.includes("center") ? "auto" : "0";
    return true;
  }
  if (norm === "rbgroupingraphictool" || norm.includes("groupintoolbar")) {
    style.isGrouped = !style.isGrouped;
    return true;
  }
  if (norm === "formatobject" || norm === "formatobjectsize_drawingtools" || norm === "shapeheight" || norm === "shapewidth") {
    style.effectPreset = style.effectPreset === norm ? undefined : norm;
    return true;
  }
  return false;
}

function applyPickedSmartArtColor(el: HTMLElement, norm: string, hex: string): void {
  const latest = readSmartArtData(el);
  if (!latest) return;
  if (norm.includes("font") || norm === "smartartsnapper") latest.style.textColor = hex;
  else if (norm.includes("fill") || norm === "graphicsnapper") latest.style.fill = hex;
  else latest.style.strokeColor = hex;
  writeSmartArtData(el, latest);
}

function handleSmartArtDialogCommands(el: HTMLElement, data: SmartArtData, norm: string): boolean {
  if (norm === "smartartmorefontcolor" || norm === "graphicmorefillcolors" || norm === "graphicmorelinecolors") {
    const initialColor = norm === "smartartmorefontcolor" ? data.style.textColor : norm === "graphicmorefillcolors" ? data.style.fill : (data.style.strokeColor ?? "#64748b");
    openColorDialog({ initialColor, onApply: (hex) => applyPickedSmartArtColor(el, norm, hex) });
    showCommandExecutionToast(t("writer.smartArt.updatedToast"));
    return true;
  }
  if (norm === "smartartsnapper" || norm === "graphicsnapper" || norm === "graphicsnaplinecolor") {
    pickScreenColor((hex) => applyPickedSmartArtColor(el, norm, hex), showCommandExecutionToast);
    showCommandExecutionToast(t("writer.smartArt.updatedToast"));
    return true;
  }
  if (norm === "rbobjectselectingraphictool") {
    const pageEl = document.getElementById("wo-writer-active-page");
    if (pageEl) toggleWriterSelectionPane(pageEl);
    showCommandExecutionToast(t("writer.smartArt.updatedToast"));
    return true;
  }
  if (norm === "changepicture") {
    const input = Object.assign(document.createElement("input"), { type: "file", accept: "image/*" });
    input.click();
    showCommandExecutionToast(t("writer.smartArt.updatedToast"));
    return true;
  }
  return false;
}

/** 处理 SmartArt 与图形工具的全部扩展格式与排列命令。 */
export function applyExtendedSmartArtCommand(el: HTMLElement, norm: string, payloadValue?: string): boolean {
  const data = readSmartArtData(el);
  if (!data) return false;
  if (handleSmartArtDialogCommands(el, data, norm)) return true;
  const isChanged =
    mutateSmartArtFontStyle(data.style, norm, payloadValue) ||
    mutateSmartArtFillAndStroke(data.style, norm, payloadValue) ||
    mutateSmartArtParagraphProps(data.style, norm, payloadValue) ||
    mutateSmartArtStylesAndEffects(data.style, norm) ||
    mutateGraphicRotateAndZOrder(el, data.style, norm) ||
    mutateGraphicWrapAlignGroup(el, data.style, norm);
  if (!isChanged) return false;
  writeSmartArtData(el, data);
  showCommandExecutionToast(t("writer.smartArt.updatedToast"));
  return true;
}
