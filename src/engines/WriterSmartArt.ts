/**
 * SmartArt（本阶段实现组织结构图一种布局）：节点与连线由数据生成 SVG；节点数据与格式保存在元素的
 * data-wo-smartart-data 属性中 (JSON)，随编辑器 DOM 保留。
 * 已实现：插入组织结构图、选中后的格式（填充、字体、字号、加粗、倾斜、文本颜色、文本对齐）。
 * 未实现：其他布局、节点的增删与文字编辑、形状样式、文字方向、轮廓、下划线、上标、突出显示等。
 */

import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { t } from "../i18n";
import { applyExtendedSmartArtCommand } from "./WriterSmartArtExtras";
import {
  addSmartArtChild,
  addSmartArtSibling,
  computeSmartArtGeometry,
  deleteSmartArtNodeById,
  demoteSmartArtNode,
  openSmartArtNodeAndLayoutEditor,
  promoteSmartArtNode,
  SMARTART_LAYOUT_OPTIONS,
  type SmartArtBoxPlacement,
  type SmartArtLayoutKind
} from "./WriterSmartArtLayouts";

export const SMARTART_ATTR = "data-wo-smartart";
const SMARTART_DATA_ATTR = "data-wo-smartart-data";
const SVG_NS = "http://www.w3.org/2000/svg";
const VIEW_WIDTH = 600;
const VIEW_HEIGHT = 300;
const BOX_WIDTH = 150;
const LEVEL_GAP = 110;
const TOP_PAD = 20;

export interface SmartArtNode {
  id: string;
  text: string;
  parent: string | null;
}

export type SmartArtAlign = "start" | "middle" | "end";

export interface SmartArtStyle {
  fill: string;
  fontSize: number;
  fontFamily: string;
  bold: boolean;
  italic: boolean;
  underline?: boolean;
  strikethrough?: boolean;
  emphasisMark?: boolean;
  textColor: string;
  highlightColor?: string;
  align: SmartArtAlign;
  vertAlign?: "top" | "middle" | "bottom";
  textDirection?: "horizontal" | "verticalRl" | "verticalLr" | "rotate90" | "rotate270";
  bulletPrefix?: string;
  strokeColor?: string;
  strokeWidth?: number;
  strokeDash?: string;
  shapePreset?: string;
  effectPreset?: string;
  rotationDeg?: number;
  flipX?: boolean;
  flipY?: boolean;
  wrapMode?: string;
  alignMode?: string;
  zOrder?: number;
  isGrouped?: boolean;
  script?: "none" | "super" | "sub";
}

export interface SmartArtData {
  nodes: SmartArtNode[];
  style: SmartArtStyle;
  layout?: SmartArtLayoutKind;
  activeNodeId?: string;
  isRtl?: boolean;
}

export const DEFAULT_SMARTART_STYLE: Readonly<SmartArtStyle> = {
  fill: "#eef3ff",
  fontSize: 12,
  fontFamily: "",
  bold: false,
  italic: false,
  textColor: "#1f2329",
  align: "middle"
};

const FONT_SIZE_MIN = 6;
const FONT_SIZE_MAX = 72;

export function defaultSmartArtData(): SmartArtData {
  const placeholder = t("writer.smartArt.placeholderText");
  return {
    nodes: [
      { id: "n0", text: placeholder, parent: null },
      { id: "n1", text: placeholder, parent: "n0" },
      { id: "n2", text: placeholder, parent: "n0" },
      { id: "n3", text: placeholder, parent: "n0" }
    ],
    style: { ...DEFAULT_SMARTART_STYLE }
  };
}

function escapeText(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeAttr(text: string): string {
  return escapeText(text).replace(/"/g, "&quot;");
}

/** 组织结构图布局：按层排列，同层节点均分横向空间；父节点居于子节点中心的上方。 */
export function layoutOrgChart(nodes: SmartArtNode[]): Map<string, { x: number; y: number }> {
  const depth = new Map<string, number>();
  const byId = new Map(nodes.map((nodeItem) => [nodeItem.id, nodeItem]));
  const depthOf = (nodeItem2: SmartArtNode, guard = 0): number => {
    if (depth.has(nodeItem2.id)) return depth.get(nodeItem2.id) as number;
    const parent = nodeItem2.parent ? byId.get(nodeItem2.parent) : undefined;
    const itemData = parent && guard < nodes.length ? depthOf(parent, guard + 1) + 1 : 0;
    depth.set(nodeItem2.id, itemData);
    return itemData;
  };
  nodes.forEach((nodeItem3) => depthOf(nodeItem3));
  const levels = new Map<number, SmartArtNode[]>();
  nodes.forEach((nodeItem4) => {
    const itemData2 = depth.get(nodeItem4.id) ?? 0;
    levels.set(itemData2, [...(levels.get(itemData2) ?? []), nodeItem4]);
  });
  const pos = new Map<string, { x: number; y: number }>();
  for (const [d, row] of levels) {
    const slot = VIEW_WIDTH / row.length;
    row.forEach((nodeItem5, i) => {
      pos.set(nodeItem5.id, { x: slot * i + slot / 2 - BOX_WIDTH / 2, y: TOP_PAD + d * LEVEL_GAP });
    });
  }
  return pos;
}

function renderPlacementNodeSvg(
  box: SmartArtBoxPlacement,
  style: SmartArtStyle,
  isActiveNode: boolean
): string {
  const { posX, posY, width, height } = box;
  const family = style.fontFamily ? `font-family="${escapeAttr(style.fontFamily)}"` : "";
  const isScript = style.script === "super" || style.script === "sub";
  const effSize = isScript ? Math.max(6, Math.round(style.fontSize * 0.75 * 10) / 10) : style.fontSize;
  const dyScript = style.script === "super" ? -4 : style.script === "sub" ? 4 : 0;
  const dyVert = style.vertAlign === "top" ? -10 : style.vertAlign === "bottom" ? 10 : 0;
  const xText = style.align === "start" ? posX + 8 : style.align === "end" ? posX + width - 8 : posX + width / 2;
  const yText = posY + height / 2 + style.fontSize / 3 + dyScript + dyVert;
  const strokeHex = isActiveNode ? "#2563eb" : (style.strokeColor ?? "#64748b");
  const strokeW = isActiveNode ? Math.max(2, (style.strokeWidth ?? 1) + 1) : (style.strokeWidth ?? 1);
  const dashAttr = style.strokeDash ? `stroke-dasharray="${escapeAttr(style.strokeDash)}"` : "";
  const rxVal = style.shapePreset === "pill" ? 18 : style.shapePreset === "sharp" ? 0 : 4;
  const filterAttr = style.effectPreset ? `filter="url(#wo-sa-fx)"` : "";
  const decoParts: string[] = [];
  if (style.underline) decoParts.push("underline");
  if (style.strikethrough) decoParts.push("line-through");
  const decoAttr = decoParts.length > 0 ? `text-decoration="${decoParts.join(" ")}"` : "";
  const emphasisAttr = style.emphasisMark ? `data-sa-emphasis="1"` : "";
  const dirMode = style.textDirection === "verticalRl" || style.textDirection === "verticalLr" ? `writing-mode="tb"` : "";
  const rotDeg = style.textDirection === "rotate90" ? 90 : style.textDirection === "rotate270" ? 270 : 0;
  const rotAttr = rotDeg ? `transform="rotate(${rotDeg} ${xText} ${yText})"` : "";
  const fullText = `${style.bulletPrefix ?? ""}${box.node.text}`;
  const shapeSvg = box.polygonPoints
    ? `<polygon points="${box.polygonPoints}" fill="${escapeAttr(style.fill)}" stroke="${escapeAttr(strokeHex)}" stroke-width="${strokeW}" ${dashAttr} ${filterAttr}/>`
    : `<rect x="${posX}" y="${posY}" width="${width}" height="${height}" rx="${rxVal}" fill="${escapeAttr(style.fill)}" stroke="${escapeAttr(strokeHex)}" stroke-width="${strokeW}" ${dashAttr} ${filterAttr}/>`;
  const hlRect = style.highlightColor
    ? `<rect x="${posX + 16}" y="${yText - effSize}" width="${Math.max(12, width - 32)}" height="${effSize + 4}" fill="${escapeAttr(style.highlightColor)}" rx="2"/>`
    : "";
  const emphasisDots = style.emphasisMark
    ? `<circle cx="${xText}" cy="${yText + 5}" r="1.4" fill="${escapeAttr(style.textColor)}"/>`
    : "";
  return `<g data-sa-node-id="${escapeAttr(box.node.id)}" ${emphasisAttr}>${shapeSvg}${hlRect}<text x="${xText}" y="${yText}" font-size="${effSize}" ${family} font-style="${style.italic ? "italic" : "normal"}" font-weight="${style.bold ? "bold" : "normal"}" ${decoAttr} ${dirMode} ${rotAttr} text-anchor="${style.align}" fill="${escapeAttr(style.textColor)}">${escapeText(fullText)}</text>${emphasisDots}</g>`;
}

/** 按数据生成 SVG 内容。 */
export function renderSmartArtSvg(data: SmartArtData): string {
  const { style } = data;
  const geo = computeSmartArtGeometry(data);
  const defs = style.effectPreset
    ? `<defs><filter id="wo-sa-fx" x="-10%" y="-10%" width="130%" height="130%"><feDropShadow dx="2" dy="3" stdDeviation="2.5" flood-color="#64748b" flood-opacity="0.35"/></filter></defs>`
    : "";
  const nodesSvg = geo.boxes
    .map((box) => renderPlacementNodeSvg(box, style, box.node.id === data.activeNodeId))
    .join("");
  return `${defs}${geo.connectorsSvg}${nodesSvg}`;
}

/** 写入 SVG 内容并同步 viewBox 高度 (按所选布局动态高度)。 */
function svgHeight(data: SmartArtData): number {
  return Math.max(VIEW_HEIGHT / 2, computeSmartArtGeometry(data).totalHeight);
}

export function readSmartArtData(el: HTMLElement): SmartArtData | null {
  const raw = el.getAttribute(SMARTART_DATA_ATTR);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as SmartArtData;
    if (!Array.isArray(parsed.nodes)) return null;
    return {
      nodes: parsed.nodes,
      style: { ...DEFAULT_SMARTART_STYLE, ...parsed.style },
      layout: parsed.layout,
      activeNodeId: parsed.activeNodeId,
      isRtl: parsed.isRtl
    };
  } catch {
    return null;
  }
}

export function writeSmartArtData(el: HTMLElement, data: SmartArtData): void {
  el.setAttribute(SMARTART_DATA_ATTR, JSON.stringify(data));
  renderSmartArt(el);
}

export function renderSmartArt(el: HTMLElement): void {
  const data = readSmartArtData(el);
  const svg = el.querySelector("svg");
  if (!data || !svg) return;
  const heightVal = svgHeight(data);
  svg.setAttribute("viewBox", `0 0 ${VIEW_WIDTH} ${heightVal}`);
  svg.setAttribute("height", String(heightVal));
  svg.innerHTML = renderSmartArtSvg(data);
}

/** 创建组织结构图块 (未插入文档)。 */
export function createSmartArtBlock(data: SmartArtData = defaultSmartArtData()): HTMLElement {
  const el = document.createElement("div");
  el.setAttribute(SMARTART_ATTR, "1");
  el.setAttribute(SMARTART_DATA_ATTR, JSON.stringify(data));
  el.style.cssText = "margin:12px 0;";
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("width", "100%");
  el.appendChild(svg);
  renderSmartArt(el);
  return el;
}

let activeSmartArt: HTMLElement | null = null;

export function getActiveSmartArt(): HTMLElement | null {
  return activeSmartArt && activeSmartArt.isConnected ? activeSmartArt : null;
}

export function setActiveSmartArt(el: HTMLElement | null): void {
  activeSmartArt = el;
  // 活动状态记在编辑器根节点的 dataset 上 (不在源文档 HTML 中)，便于诊断与审计观测。
  const root = document.getElementById("wo-writer-active-page");
  if (root) root.dataset.smartartActive = el ? "1" : "";
}

/** 插入组织结构图并选中；派发 mousedown 让 SmartArt 格式选项卡出现。 */
export function insertSmartArtAndSelect(insertHtml: (html: string) => void): HTMLElement | null {
  const el = createSmartArtBlock();
  const id = `wo-smartart-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  el.id = id;
  insertHtml(el.outerHTML);
  const placed = document.getElementById(id);
  if (!(placed instanceof HTMLElement)) return null;
  activeSmartArt = placed;
  placed.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  return placed;
}

function clampFontSize(value: string | undefined): number | null {
  const nodeItem8 = Number(value);
  if (!Number.isFinite(nodeItem8) || nodeItem8 < FONT_SIZE_MIN || nodeItem8 > FONT_SIZE_MAX) return null;
  return nodeItem8;
}

function isHexColor(value: string | undefined): value is string {
  return !!value && /^#[0-9a-fA-F]{6}$/.test(value);
}

function mutateSmartArtLayoutAndColorsByCmd(style: SmartArtStyle, norm: string, payloadValue?: string): boolean {
  if (norm === "smartartunderline") { style.underline = !style.underline; return true; }
  if ((norm === "smartartmorefontcolor" || norm === "smartartsnapfontcolor") && isHexColor(payloadValue)) {
    style.textColor = payloadValue;
    return true;
  }
  if (norm === "smartartlinecolorindrawingtooltab" && isHexColor(payloadValue)) {
    style.strokeColor = payloadValue;
    return true;
  }
  if (norm === "rbaligncenter" || norm === "smartartnodealign") { style.vertAlign = "middle"; return true; }
  if (norm === "rbaligntop") { style.vertAlign = "top"; return true; }
  if (norm === "rbalignbottom") { style.vertAlign = "bottom"; return true; }
  if (norm === "smartarttextdirection" || norm === "textdirection") {
    style.textDirection = style.textDirection === "verticalRl" ? "horizontal" : "verticalRl";
    return true;
  }
  if (norm === "bullets") {
    style.bulletPrefix = style.bulletPrefix ? "" : "• ";
    return true;
  }
  if (norm === "shapestyles") {
    style.fill = style.fill === "#2563eb" ? "#0f172a" : "#2563eb";
    style.textColor = "#ffffff";
    return true;
  }
  return false;
}

function mutateSmartArtStyleByCmd(style: SmartArtStyle, norm: string, payloadValue?: string): boolean {
  if (mutateSmartArtLayoutAndColorsByCmd(style, norm, payloadValue)) return true;
  if (norm === "fillcolor" && isHexColor(payloadValue)) {
    style.fill = payloadValue;
    return true;
  }
  if (norm === "smartarttextfontcolor" && isHexColor(payloadValue)) {
    style.textColor = payloadValue;
    return true;
  }
  if (norm === "smartart_fontsize") {
    const size = clampFontSize(payloadValue);
    if (size === null) return false;
    style.fontSize = size;
    return true;
  }
  if (norm === "fontname" && payloadValue) {
    style.fontFamily = payloadValue;
    return true;
  }
  if (norm === "bold") { style.bold = !style.bold; return true; }
  if (norm === "italic") { style.italic = !style.italic; return true; }
  if (norm === "font4" || norm.includes("superscript")) {
    style.script = style.script === "super" ? "none" : "super";
    return true;
  }
  if (norm.includes("subscript")) {
    style.script = style.script === "sub" ? "none" : "sub";
    return true;
  }
  if (norm === "formataligncenter") { style.align = "middle"; return true; }
  if (norm === "formatalignleft") { style.align = "start"; return true; }
  if (norm === "formatalignright") { style.align = "end"; return true; }
  return false;
}

export function bindSmartArtBlockInteractions(el: HTMLElement, onMutated?: () => void): void {
  if (el.dataset.saInteractiveBound === "1") return;
  el.dataset.saInteractiveBound = "1";
  el.addEventListener("click", (ev) => {
    const nodeGroup = (ev.target as Element | null)?.closest("[data-sa-node-id]");
    const nodeId = nodeGroup?.getAttribute("data-sa-node-id");
    if (!nodeId) return;
    const data = readSmartArtData(el);
    if (data && data.activeNodeId !== nodeId) {
      data.activeNodeId = nodeId;
      writeSmartArtData(el, data);
    }
  });
  el.addEventListener("dblclick", (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    const data = readSmartArtData(el);
    if (!data) return;
    openSmartArtNodeAndLayoutEditor(data, (nextData) => {
      writeSmartArtData(el, nextData);
      onMutated?.();
    });
  });
}

function mutateSmartArtStructureByCmd(el: HTMLElement, data: SmartArtData, norm: string, payload?: string): boolean {
  if (norm.includes("addshape") || norm === "smartartaddnode") {
    if (payload?.includes("child") || payload?.includes("下级")) addSmartArtChild(data, data.activeNodeId);
    else addSmartArtSibling(data, data.activeNodeId);
    return true;
  }
  if (norm === "smartartdeletenode" || norm === "deleteshape") return deleteSmartArtNodeById(data, data.activeNodeId);
  if (norm === "decreaseindent" || (norm.includes("promote") && norm.includes("smartart"))) {
    return promoteSmartArtNode(data, data.activeNodeId);
  }
  if (norm === "increaseindent" || (norm.includes("demote") && norm.includes("smartart"))) {
    return demoteSmartArtNode(data, data.activeNodeId);
  }
  if (norm.includes("righttoleft")) { data.isRtl = !data.isRtl; return true; }
  if (norm.includes("changelayout") || norm === "smartartlayout") {
    const kinds = SMARTART_LAYOUT_OPTIONS.map((opt) => opt.kind);
    const curIdx = kinds.indexOf(data.layout ?? "hierarchy");
    data.layout = kinds[(curIdx + 1) % kinds.length];
    return true;
  }
  if (norm.includes("textpane") || norm === "smartartedittext") {
    openSmartArtNodeAndLayoutEditor(data, (next) => writeSmartArtData(el, next));
    return false;
  }
  return false;
}

/**
 * 选中的 SmartArt 上的命令。返回 true 表示已处理；未选中 SmartArt 或命令不属于 SmartArt 时返回 false，
 * 由原有逻辑处理。norm 为小写控件 id。
 */
export function applySmartArtCommand(
  norm: string,
  payloadValue: string | undefined,
  insertHtml: (html: string) => void
): boolean {
  if (norm === "insertorgsmartart") {
    const placed = insertSmartArtAndSelect(insertHtml);
    if (placed) bindSmartArtBlockInteractions(placed);
    return true;
  }
  const el = getActiveSmartArt();
  if (!el) return false;
  bindSmartArtBlockInteractions(el);
  if (applyExtendedSmartArtCommand(el, norm, payloadValue)) return true;
  const data = readSmartArtData(el);
  if (!data) return false;
  if (mutateSmartArtStructureByCmd(el, data, norm, payloadValue) || mutateSmartArtStyleByCmd(data.style, norm, payloadValue)) {
    writeSmartArtData(el, data);
    showCommandExecutionToast(t("writer.smartArt.updatedToast"));
    return true;
  }
  return false;
}
