import { isEnglishLocale } from "../../i18n";
import type { TypoParagraphBorders } from "./TypoModel";
import { getColumnLeftTw, getColumnWidthTw } from "./TypoColumns";
import { resolveSectionMarginsForPage } from "./TypoNormalDotmBaseline";
import type { TypoLayoutEnvironment } from "./TypoParagraphLayouter";
import { paintParagraphBoxDecorations } from "./TypoRunEffectsPainter";
import type { TypoPage } from "./TypoPaginator";
import { twipsToCssPx } from "./TypoUnits";

export interface TypoPageBorderSide {
  enabled: boolean;
  style: "solid" | "double" | "dotted" | "dashed" | "art";
  widthPt: number;
  color: string;
  artPreset?: string;
}

export interface TypoPageBorderConfig {
  enabled: boolean;
  mode: "none" | "box" | "shadow" | "threeD" | "custom";
  top: TypoPageBorderSide;
  bottom: TypoPageBorderSide;
  left: TypoPageBorderSide;
  right: TypoPageBorderSide;
  applyScope: "all" | "firstOnly" | "exceptFirst";
  measureFrom?: "margin" | "page";
  offsetPt?: { top: number; bottom: number; left: number; right: number };
}

export interface TypoWatermarkConfig {
  mode: "none" | "text" | "image";
  text: string;
  fontFamily: string;
  fontSizePt: number;
  color: string;
  diagonal: boolean;
  rotateDeg?: number;
  opacity: number;
  imageDataUrl?: string;
  zoomPercent?: number;
  washout?: boolean;
}

export interface TypoGenkoConfig {
  enabled: boolean;
  style: "square" | "line" | "border";
  rows: number;
  cols: number;
  color: string;
}

export interface TypoDrawingGridConfig {
  visible: boolean;
  spacingXPt: number;
  spacingYPt: number;
  color?: string;
}

const DEFAULT_EYE_CARE_COLOR = "#cce8cf";
const DEFAULT_WATERMARK_FONT_PX = 64;
const WATERMARK_ROTATE_DEG = -35;

/** 按图层优先级绘制纸张底色：护眼视图层优先但不覆盖文档已保存的自定义背景。 */
export function applyPaperSurfaceBackground(
  pageEl: HTMLElement,
  paperBackgroundCss?: string,
  isEyeCareMode?: boolean
): void {
  if (isEyeCareMode) {
    pageEl.style.background = DEFAULT_EYE_CARE_COLOR;
    return;
  }
  if (paperBackgroundCss) {
    pageEl.style.background = paperBackgroundCss;
  }
}

/** 绘制绘图参考网格线（对齐网格 / 显示网格线）。 */
export function paintPageDrawingGrid(
  pageEl: HTMLElement,
  env: TypoLayoutEnvironment,
  grid?: TypoDrawingGridConfig
): void {
  if (!grid?.visible) return;
  const sec = env.section;
  const stepX = Math.max(8, (grid.spacingXPt || 10) * (96 / 72));
  const stepY = Math.max(8, (grid.spacingYPt || 10) * (96 / 72));
  const color = grid.color ?? "rgba(148,163,184,0.32)";
  const layer = document.createElement("div");
  layer.className = "wo-typo-drawing-grid";
  layer.style.cssText = `position:absolute;left:${twipsToCssPx(sec.marginLeftTw)}px;top:${twipsToCssPx(sec.marginTopTw)}px;width:${twipsToCssPx(sec.pageWidthTw - sec.marginLeftTw - sec.marginRightTw)}px;height:${twipsToCssPx(sec.pageHeightTw - sec.marginTopTw - sec.marginBottomTw)}px;background-image:linear-gradient(to right,${color} 1px,transparent 1px),linear-gradient(to bottom,${color} 1px,transparent 1px);background-size:${stepX}px ${stepY}px;pointer-events:none;`;
  pageEl.appendChild(layer);
}

/** 按行列规格绘制标准稿纸网格（方格稿纸 / 行线稿纸 / 外框式稿纸）。 */
export function paintGenkoGrid(
  pageEl: HTMLElement,
  env: TypoLayoutEnvironment,
  genko?: TypoGenkoConfig
): void {
  if (!genko?.enabled) return;
  const sec = env.section;
  const bodyW = twipsToCssPx(sec.pageWidthTw - sec.marginLeftTw - sec.marginRightTw);
  const bodyH = twipsToCssPx(sec.pageHeightTw - sec.marginTopTw - sec.marginBottomTw);
  const rows = Math.max(5, genko.rows || 20);
  const cols = Math.max(5, genko.cols || 20);
  const rowH = bodyH / rows;
  const cellH = genko.style === "square" ? rowH * 0.72 : rowH;
  const colW = bodyW / cols;
  const color = genko.color || "#16a34a";
  const parts: string[] = [`<rect x="0.5" y="0.5" width="${bodyW - 1}" height="${bodyH - 1}" fill="none" stroke="${color}" stroke-width="1.2"/>`];
  if (genko.style !== "border") {
    for (let i = 0; i < rows; i += 1) {
      const yTop = i * rowH;
      const yBot = yTop + cellH;
      parts.push(`<line x1="0" y1="${yTop.toFixed(1)}" x2="${bodyW}" y2="${yTop.toFixed(1)}" stroke="${color}" stroke-width="0.7"/>`);
      parts.push(`<line x1="0" y1="${yBot.toFixed(1)}" x2="${bodyW}" y2="${yBot.toFixed(1)}" stroke="${color}" stroke-width="0.7"/>`);
      if (genko.style === "square") {
        for (let j = 1; j < cols; j += 1) {
          const xPos = j * colW;
          parts.push(`<line x1="${xPos.toFixed(1)}" y1="${yTop.toFixed(1)}" x2="${xPos.toFixed(1)}" y2="${yBot.toFixed(1)}" stroke="${color}" stroke-width="0.6"/>`);
        }
      }
    }
  }
  const box = document.createElement("div");
  box.className = "wo-typo-genko-grid";
  box.style.cssText = `position:absolute;left:${twipsToCssPx(sec.marginLeftTw)}px;top:${twipsToCssPx(sec.marginTopTw)}px;width:${bodyW}px;height:${bodyH}px;pointer-events:none;`;
  box.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="${bodyW}" height="${bodyH}">${parts.join("")}</svg>`;
  pageEl.appendChild(box);
}

/** 绘制文字或图片水印（兼容旧版纯文本 watermarkText）。 */
export function paintPageWatermark(
  pageEl: HTMLElement,
  legacyText: string,
  config?: TypoWatermarkConfig
): void {
  if (config && config.mode === "image" && config.imageDataUrl) {
    const img = document.createElement("img");
    img.className = "wo-typo-watermark is-image";
    img.src = config.imageDataUrl;
    const scale = (config.zoomPercent ?? 100) / 100;
    img.style.cssText = `position:absolute;left:50%;top:50%;transform:translate(-50%,-50%) scale(${scale});max-width:75%;max-height:75%;opacity:${config.washout === false ? 0.85 : 0.3};pointer-events:none;`;
    pageEl.appendChild(img);
    return;
  }
  const text = config?.mode === "text" ? config.text : config?.mode === "none" ? "" : legacyText;
  if (!text) return;
  const mark = document.createElement("div");
  mark.className = "wo-typo-watermark";
  mark.textContent = text;
  const deg = config ? (config.rotateDeg ?? (config.diagonal ? WATERMARK_ROTATE_DEG : 0)) : WATERMARK_ROTATE_DEG;
  const fontPx = config?.fontSizePt ? config.fontSizePt * (96 / 72) : DEFAULT_WATERMARK_FONT_PX;
  const family = config?.fontFamily || `"Songti SC", SimSun, serif`;
  const color = config?.color || "rgba(192,192,192,0.5)";
  const opacity = config?.opacity ?? 1;
  mark.style.cssText = `position:absolute;left:50%;top:50%;transform:translate(-50%,-50%) rotate(${deg}deg);font:700 ${fontPx}px ${family};color:${color};opacity:${opacity};white-space:nowrap;pointer-events:none;`;
  pageEl.appendChild(mark);
}

function buildPageBorderSideCss(side: TypoPageBorderSide): string {
  if (!side.enabled) return "none";
  const pxW = Math.max(1, side.widthPt * (96 / 72));
  const style = side.style === "art" ? "dashed" : side.style;
  const effectiveW = style === "double" ? Math.max(3, pxW * 2) : pxW;
  return `${effectiveW.toFixed(1)}px ${style} ${side.color || "#3662ec"}`;
}

/** 绘制页面四边页面边框，遵守应用范围（整篇/仅首页/除首页外）。 */
export function paintPageBorderFrame(
  pageEl: HTMLElement,
  env: TypoLayoutEnvironment,
  pageIndex: number,
  border?: TypoPageBorderConfig
): void {
  if (!border?.enabled || border.mode === "none") return;
  if (border.applyScope === "firstOnly" && pageIndex > 0) return;
  if (border.applyScope === "exceptFirst" && pageIndex === 0) return;
  const sec = env.section;
  const off = border.offsetPt ?? { top: 24, bottom: 24, left: 24, right: 24 };
  const isFromPage = border.measureFrom === "page";
  const leftTw = isFromPage ? Math.min(sec.pageWidthTw / 3, off.left * 20) : Math.max(120, sec.marginLeftTw - off.left * 20);
  const topTw = isFromPage ? Math.min(sec.pageHeightTw / 3, off.top * 20) : Math.max(120, sec.marginTopTw - off.top * 20);
  const rightTw = isFromPage ? Math.min(sec.pageWidthTw / 3, off.right * 20) : Math.max(120, sec.marginRightTw - off.right * 20);
  const bottomTw = isFromPage ? Math.min(sec.pageHeightTw / 3, off.bottom * 20) : Math.max(120, sec.marginBottomTw - off.bottom * 20);
  const shadowCss = border.mode === "shadow" ? "box-shadow:3px 3px 0 rgba(15,23,42,0.35);" : "";
  const frame = document.createElement("div");
  frame.className = "wo-typo-page-border";
  frame.style.cssText = `position:absolute;left:${twipsToCssPx(leftTw)}px;top:${twipsToCssPx(topTw)}px;width:${twipsToCssPx(Math.max(120, sec.pageWidthTw - leftTw - rightTw))}px;height:${twipsToCssPx(Math.max(120, sec.pageHeightTw - topTw - bottomTw))}px;box-sizing:border-box;pointer-events:none;${shadowCss}`;
  frame.style.borderTop = buildPageBorderSideCss(border.top);
  frame.style.borderBottom = buildPageBorderSideCss(border.bottom);
  frame.style.borderLeft = buildPageBorderSideCss(border.left);
  frame.style.borderRight = buildPageBorderSideCss(border.right);
  pageEl.appendChild(frame);
}

interface ParagraphBoxSpan {
  columnIndex: number;
  columnsOverride?: TypoLayoutEnvironment["columns"];
  minTopTw: number;
  maxBottomTw: number;
  borders?: TypoParagraphBorders;
  shadingColor?: string;
  indLeftTw: number;
  indRightTw: number;
}

/** 汇总本页内每个段落的垂直跨度，一次性绘制段落底纹与边框。 */
export function paintPageParagraphBoxes(
  pageEl: HTMLElement,
  page: TypoPage,
  env: TypoLayoutEnvironment
): void {
  const map = new Map<string, ParagraphBoxSpan>();
  for (const item of page.items) {
    if (item.kind !== "line") continue;
    const { borders, shadingColor, indLeftTw, indRightTw } = item.paragraph.props;
    if (!borders && !shadingColor) continue;
    const key = `${item.blockIndex}:${item.columnIndex}`;
    const bottomTw = item.topTw + item.line.heightTw;
    const cur = map.get(key);
    if (cur) {
      cur.minTopTw = Math.min(cur.minTopTw, item.topTw);
      cur.maxBottomTw = Math.max(cur.maxBottomTw, bottomTw);
    } else {
      map.set(key, {
        columnIndex: item.columnIndex,
        columnsOverride: item.columnsOverride,
        minTopTw: item.topTw,
        maxBottomTw: bottomTw,
        borders,
        shadingColor,
        indLeftTw,
        indRightTw
      });
    }
  }
  for (const span of map.values()) {
    const itemEnv: TypoLayoutEnvironment = span.columnsOverride
      ? { ...env, columns: span.columnsOverride.widthsTw.length > 1 ? span.columnsOverride : undefined, columnWidthTw: span.columnsOverride.widthsTw[0] ?? env.columnWidthTw }
      : env;
    const margins = resolveSectionMarginsForPage(itemEnv.section, page.index);
    const colLeft = getColumnLeftTw(itemEnv, span.columnIndex, page.index);
    const colWidth = getColumnWidthTw(itemEnv, span.columnIndex);
    const leftPx = twipsToCssPx(colLeft + span.indLeftTw);
    const widthPx = twipsToCssPx(Math.max(120, colWidth - span.indLeftTw - span.indRightTw));
    const topPx = twipsToCssPx(margins.topTw + span.minTopTw);
    const heightPx = twipsToCssPx(Math.max(40, span.maxBottomTw - span.minTopTw));
    paintParagraphBoxDecorations(pageEl, leftPx, topPx, widthPx, heightPx, span.borders, span.shadingColor);
  }
}

/** 在启用编辑标记且本页末尾由分页符/分节符切开时绘制可见标记线。 */
export function paintPageBreakEditingMark(
  pageEl: HTMLElement,
  page: TypoPage,
  env: TypoLayoutEnvironment,
  showFormattingMarks: boolean
): void {
  if (!showFormattingMarks || !page.endedByBreakKind) return;
  const sec = env.section;
  const topPx = twipsToCssPx(sec.marginTopTw + Math.min(page.usedHeightTw + 60, sec.pageHeightTw - sec.marginTopTw - sec.marginBottomTw - 120));
  const leftPx = twipsToCssPx(sec.marginLeftTw);
  const widthPx = twipsToCssPx(sec.pageWidthTw - sec.marginLeftTw - sec.marginRightTw);
  const rule = document.createElement("div");
  rule.className = `wo-typo-break-mark is-${page.endedByBreakKind}`;
  rule.textContent = page.endedByBreakKind === "section"
    ? (isEnglishLocale() ? "···· Section Break ····" : "···· 分节符 ····")
    : (isEnglishLocale() ? "···· Page Break ····" : "···· 分页符 ····");
  rule.style.cssText = `position:absolute;left:${leftPx}px;top:${topPx}px;width:${widthPx}px;text-align:center;font:400 9px system-ui,sans-serif;color:#94a3b8;border-top:1px dashed #cbd5e1;line-height:1.2;pointer-events:none;`;
  pageEl.appendChild(rule);
}
