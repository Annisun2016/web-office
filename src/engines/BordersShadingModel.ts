import type { TypoPageBorderConfig, TypoPageBorderSide } from "./typo";
import { setActiveBorderPenCss } from "./WriterParagraphBorders";
import { applyInlineCssToSelection, getSelectedBlockElements, mutateSelectedBlocksCss, peekWriterRange } from "./WriterSelectionEngine";

export type BordersTabKey = "border" | "pageBorder" | "shading";
export type BorderLineStyleKey = "solid" | "dotted" | "dashed" | "double";
export type BorderPresetMode = "none" | "box" | "shadow" | "threeD" | "custom";
export type BorderApplyScope = "paragraph" | "text" | "cell" | "table";
export type PageBorderApplyScope = "all" | "firstOnly" | "exceptFirst";

export interface InnerBorderOptions {
  topPt: number;
  bottomPt: number;
  leftPt: number;
  rightPt: number;
  measureFrom: "margin" | "page";
  alignWithPageBorder: boolean;
  alwaysInFront: boolean;
}

export interface BorderTabState {
  preset: BorderPresetMode;
  style: BorderLineStyleKey;
  color: string;
  widthPt: number;
  top: boolean;
  bottom: boolean;
  left: boolean;
  right: boolean;
  insideH: boolean;
  insideV: boolean;
  applyTo: BorderApplyScope;
  options: InnerBorderOptions;
}

export interface PageBorderTabState {
  preset: BorderPresetMode;
  style: BorderLineStyleKey;
  color: string;
  widthPt: number;
  artPreset: string;
  artWidthPt: number;
  top: boolean;
  bottom: boolean;
  left: boolean;
  right: boolean;
  applyTo: PageBorderApplyScope;
  options: InnerBorderOptions;
}

export interface ShadingTabState {
  fillColor: string;
  patternStyle: string;
  patternColor: string;
  applyTo: BorderApplyScope;
}

export const BORDER_WIDTH_OPTIONS: readonly number[] = [0.5, 0.75, 1, 1.5, 2.25, 3, 4.5, 6];
export const QUICK_COLOR_SWATCHES: readonly string[] = [
  "#000000", "#1f2329", "#3662ec", "#dc2626", "#16a34a", "#d97706", "#7c3aed", "#0891b2", "#ffffff", "#e2e8f0"
];

export function formatBorderCss(style: BorderLineStyleKey, widthPt: number, color: string): string {
  const pxRaw = Math.max(1, Number((widthPt * (96 / 72)).toFixed(1)));
  const effPx = style === "double" ? Math.max(3, pxRaw) : pxRaw;
  return `${effPx}px ${style} ${color || "#1f2329"}`;
}

export function createInitialBorderState(pageEl: HTMLElement): BorderTabState {
  const blk = getSelectedBlockElements(pageEl)[0];
  const cell = blk?.closest("td, th");
  const defaultScope: BorderApplyScope = cell ? "cell" : "paragraph";
  const hasTop = Boolean(blk?.style.borderTop && blk.style.borderTop !== "none");
  const hasBot = Boolean(blk?.style.borderBottom && blk.style.borderBottom !== "none");
  const hasLeft = Boolean(blk?.style.borderLeft && blk.style.borderLeft !== "none");
  const hasRight = Boolean(blk?.style.borderRight && blk.style.borderRight !== "none");
  const isAll = hasTop && hasBot && hasLeft && hasRight;
  const preset: BorderPresetMode = isAll ? "box" : hasTop || hasBot || hasLeft || hasRight ? "custom" : "none";
  return {
    preset,
    style: "solid",
    color: "#1f2329",
    widthPt: 1,
    top: hasTop,
    bottom: hasBot,
    left: hasLeft,
    right: hasRight,
    insideH: false,
    insideV: false,
    applyTo: defaultScope,
    options: { topPt: 1, bottomPt: 1, leftPt: 4, rightPt: 4, measureFrom: "margin", alignWithPageBorder: true, alwaysInFront: true }
  };
}

export function createInitialPageBorderState(current: TypoPageBorderConfig | null): PageBorderTabState {
  const enabled = Boolean(current?.enabled && current.mode !== "none");
  const sideSrc = current?.top ?? current?.bottom ?? current?.left ?? current?.right;
  return {
    preset: enabled ? current?.mode ?? "box" : "none",
    style: sideSrc?.style && sideSrc.style !== "art" ? sideSrc.style : "solid",
    color: sideSrc?.color ?? "#3662ec",
    widthPt: sideSrc?.widthPt ?? 1.5,
    artPreset: sideSrc?.artPreset ?? "none",
    artWidthPt: 12,
    top: enabled ? Boolean(current?.top.enabled) : false,
    bottom: enabled ? Boolean(current?.bottom.enabled) : false,
    left: enabled ? Boolean(current?.left.enabled) : false,
    right: enabled ? Boolean(current?.right.enabled) : false,
    applyTo: current?.applyScope ?? "all",
    options: {
      topPt: current?.offsetPt?.top ?? 24,
      bottomPt: current?.offsetPt?.bottom ?? 24,
      leftPt: current?.offsetPt?.left ?? 24,
      rightPt: current?.offsetPt?.right ?? 24,
      measureFrom: current?.measureFrom ?? "margin",
      alignWithPageBorder: true,
      alwaysInFront: true
    }
  };
}

export function createInitialShadingState(pageEl: HTMLElement): ShadingTabState {
  const blk = getSelectedBlockElements(pageEl)[0];
  const cell = blk?.closest<HTMLElement>("td, th");
  const target = cell ?? blk;
  return {
    fillColor: target?.style.backgroundColor || "",
    patternStyle: "clear",
    patternColor: "#000000",
    applyTo: cell ? "cell" : "paragraph"
  };
}

export function toTypoPageBorderConfig(state: PageBorderTabState): TypoPageBorderConfig | null {
  if (state.preset === "none" || (!state.top && !state.bottom && !state.left && !state.right)) return null;
  const makeSide = (isOn: boolean): TypoPageBorderSide => ({
    enabled: isOn,
    style: state.artPreset !== "none" ? "art" : state.style,
    widthPt: state.widthPt,
    color: state.color,
    ...(state.artPreset !== "none" ? { artPreset: state.artPreset } : {})
  });
  return {
    enabled: true,
    mode: state.preset,
    top: makeSide(state.top),
    bottom: makeSide(state.bottom),
    left: makeSide(state.left),
    right: makeSide(state.right),
    applyScope: state.applyTo,
    measureFrom: state.options.measureFrom,
    offsetPt: { top: state.options.topPt, bottom: state.options.bottomPt, left: state.options.leftPt, right: state.options.rightPt }
  };
}

function resolveShadingBackgroundColor(shading: ShadingTabState): string {
  if (shading.fillColor && shading.fillColor !== "none") return shading.fillColor;
  if (shading.patternStyle === "solid") return shading.patternColor || "#cbd5e1";
  const pct = Number.parseFloat(shading.patternStyle);
  if (Number.isFinite(pct) && pct > 0) {
    const shade = Math.max(0, Math.min(255, Math.round(255 * (1 - pct / 100))));
    const hex = shade.toString(16).padStart(2, "0");
    return `#${hex}${hex}${hex}`;
  }
  return "";
}

function applyBordersAndShadingToElement(el: HTMLElement, border: BorderTabState, shading: ShadingTabState): void {
  const css = formatBorderCss(border.style, border.widthPt, border.color);
  el.style.borderTop = border.preset !== "none" && border.top ? css : "";
  el.style.borderBottom = border.preset !== "none" && border.bottom ? css : "";
  el.style.borderLeft = border.preset !== "none" && border.left ? css : "";
  el.style.borderRight = border.preset !== "none" && border.right ? css : "";
  el.style.boxShadow = border.preset === "shadow" ? "2px 2px 0 rgba(15,23,42,0.3)" : "";
  const resolvedBg = resolveShadingBackgroundColor(shading);
  if (resolvedBg) el.style.backgroundColor = resolvedBg;
  else if (shading.fillColor === "none" || shading.patternStyle === "clear") el.style.backgroundColor = "";
}

function resolveScopeTargets(pageEl: HTMLElement, scope: BorderApplyScope): HTMLElement[] {
  const blocks = getSelectedBlockElements(pageEl);
  if (scope === "cell") {
    const cells = blocks.map((blk) => blk.closest<HTMLElement>("td, th")).filter((cell): cell is HTMLElement => Boolean(cell));
    if (cells.length > 0) return Array.from(new Set(cells));
  }
  if (scope === "table") {
    const table = blocks[0]?.closest("table");
    if (table) return Array.from(table.querySelectorAll<HTMLElement>("td, th"));
  }
  return blocks;
}

export function applyBordersAndShadingToDocument(pageEl: HTMLElement, border: BorderTabState, shading: ShadingTabState): void {
  const borderCss = formatBorderCss(border.style, border.widthPt, border.color);
  if (border.preset !== "none") setActiveBorderPenCss(borderCss);
  const range = peekWriterRange(pageEl);
  if (border.applyTo === "text" && range && !range.collapsed) {
    const props: Record<string, string> = {};
    if (border.preset !== "none" && (border.top || border.bottom || border.left || border.right)) props.border = borderCss;
    const bgHex = resolveShadingBackgroundColor(shading);
    if (bgHex) props["background-color"] = bgHex;
    applyInlineCssToSelection(pageEl, props, ["border", "background-color"]);
    return;
  }
  const targets = resolveScopeTargets(pageEl, border.applyTo);
  if (targets.length === 0) return;
  if (targets[0].tagName === "TD" || targets[0].tagName === "TH") {
    targets.forEach((cellEl) => applyBordersAndShadingToElement(cellEl, border, shading));
    return;
  }
  mutateSelectedBlocksCss(pageEl, (blk) => applyBordersAndShadingToElement(blk, border, shading));
}
