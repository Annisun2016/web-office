/**
 * 分栏设置（页面布局 → 分栏）。依据见 docs/writer-provenance.json 的 m_ColumnsPalette 条目。
 * 宽度与间距以 twips 保存；版心宽度变化时按比例缩放，栏宽相等时按栏数与间距重新均分。
 */
import type { TypoColumnLayout } from "./typo/TypoColumns";

export type ColumnPreset = "one" | "two" | "three" | "left" | "right";

export interface ColumnSettings {
  isEqualWidth: boolean;
  widthsTw: number[];
  /** 长度为栏数 - 1。 */
  spacingsTw: number[];
  hasLineBetween: boolean;
}

/** 默认栏间距：2.02 字符（425 twips，五号字 10.5pt = 210 twips）。 */
export const DEFAULT_COLUMN_SPACING_TW = 425;
/** 最小栏宽：2 字符。 */
export const MIN_COLUMN_WIDTH_TW = 420;
export const TWIPS_PER_CHAR = 210;
const PRESET_COLUMN_COUNTS: Readonly<Record<ColumnPreset, number>> = { one: 1, two: 2, three: 3, left: 2, right: 2 };
const NARROW_SHARE = 1 / 3;

export const SINGLE_COLUMN: ColumnSettings = { isEqualWidth: true, widthsTw: [0], spacingsTw: [], hasLineBetween: false };

export function getColumnCountOf(settings: ColumnSettings): number {
  return settings.widthsTw.length;
}

/** 栏数上限：每栏至少最小栏宽，栏间至少默认间距。 */
export function getMaxColumnCount(bodyTw: number): number {
  return Math.max(1, Math.floor((bodyTw + DEFAULT_COLUMN_SPACING_TW) / (MIN_COLUMN_WIDTH_TW + DEFAULT_COLUMN_SPACING_TW)));
}

export function buildEqualColumns(count: number, spacingTw: number, bodyTw: number, hasLineBetween: boolean): ColumnSettings {
  const safeCount = Math.max(1, Math.min(count, getMaxColumnCount(bodyTw)));
  const spacings = Array.from({ length: safeCount - 1 }, () => spacingTw);
  const widthTw = Math.round((bodyTw - spacingTw * (safeCount - 1)) / safeCount);
  return { isEqualWidth: true, widthsTw: Array.from({ length: safeCount }, () => widthTw), spacingsTw: spacings, hasLineBetween };
}

/** 预设：一栏、两栏、三栏为等宽；偏左为左窄右宽（1:2），偏右相反。 */
export function buildPresetColumns(preset: ColumnPreset, bodyTw: number, hasLineBetween: boolean): ColumnSettings {
  const count = PRESET_COLUMN_COUNTS[preset];
  if (preset !== "left" && preset !== "right") return buildEqualColumns(count, DEFAULT_COLUMN_SPACING_TW, bodyTw, hasLineBetween);
  const usableTw = bodyTw - DEFAULT_COLUMN_SPACING_TW;
  const narrowTw = Math.round(usableTw * NARROW_SHARE);
  const widths = preset === "left" ? [narrowTw, usableTw - narrowTw] : [usableTw - narrowTw, narrowTw];
  return { isEqualWidth: false, widthsTw: widths, spacingsTw: [DEFAULT_COLUMN_SPACING_TW], hasLineBetween };
}

/** 对话框中高亮的预设；不属于任何预设时返回 null。 */
export function detectColumnPreset(settings: ColumnSettings, bodyTw: number): ColumnPreset | null {
  const presets: ColumnPreset[] = ["one", "two", "three", "left", "right"];
  return presets.find((preset) => {
    const candidate = buildPresetColumns(preset, bodyTw, settings.hasLineBetween);
    return candidate.widthsTw.length === settings.widthsTw.length &&
      candidate.widthsTw.every((widthTw, idx) => Math.abs(widthTw - settings.widthsTw[idx]) <= 1) &&
      candidate.spacingsTw.every((spacingTw, idx) => Math.abs(spacingTw - settings.spacingsTw[idx]) <= 1);
  }) ?? null;
}

/** 让各栏宽度与间距之和等于版心宽度（版心宽度改变后调用）。 */
export function fitColumnsToBody(settings: ColumnSettings, bodyTw: number): ColumnSettings {
  const count = getColumnCountOf(settings);
  if (count <= 1) return { ...SINGLE_COLUMN, widthsTw: [bodyTw], hasLineBetween: settings.hasLineBetween };
  if (settings.isEqualWidth) return buildEqualColumns(count, settings.spacingsTw[0] ?? DEFAULT_COLUMN_SPACING_TW, bodyTw, settings.hasLineBetween);
  const totalTw = settings.widthsTw.reduce((sum, widthTw) => sum + widthTw, 0) + settings.spacingsTw.reduce((sum, spacingTw) => sum + spacingTw, 0);
  if (totalTw <= 0 || Math.abs(totalTw - bodyTw) <= 1) return settings;
  const scale = bodyTw / totalTw;
  return { ...settings, widthsTw: settings.widthsTw.map((widthTw) => Math.round(widthTw * scale)), spacingsTw: settings.spacingsTw.map((spacingTw) => Math.round(spacingTw * scale)) };
}

/** 设置是否合法：每栏不小于最小栏宽、间距不为负、总宽不超出版心。返回不合法的原因键，合法时为 null。 */
export function validateColumns(settings: ColumnSettings, bodyTw: number): "tooNarrow" | "negativeSpacing" | "tooWide" | null {
  if (settings.widthsTw.some((widthTw) => widthTw < MIN_COLUMN_WIDTH_TW)) return "tooNarrow";
  if (settings.spacingsTw.some((spacingTw) => spacingTw < 0)) return "negativeSpacing";
  const totalTw = settings.widthsTw.reduce((sum, widthTw) => sum + widthTw, 0) + settings.spacingsTw.reduce((sum, spacingTw) => sum + spacingTw, 0);
  return totalTw > bodyTw + 1 ? "tooWide" : null;
}

/** 转为排版引擎的分栏几何；单栏返回 undefined。 */
export function toTypoColumnLayout(settings: ColumnSettings, bodyTw: number): TypoColumnLayout | undefined {
  const fitted = fitColumnsToBody(settings, bodyTw);
  if (getColumnCountOf(fitted) <= 1) return undefined;
  return { widthsTw: [...fitted.widthsTw], spacingsTw: [...fitted.spacingsTw], hasLineBetween: fitted.hasLineBetween };
}

/** 功能区“一栏 / 两栏 / 三栏”。 */
export function resolveColumnPresetCommand(normCmd: string): ColumnPreset | null {
  if (normCmd === "columnsone") return "one";
  if (normCmd === "columnstwo") return "two";
  if (normCmd === "columnsthree") return "three";
  return null;
}
