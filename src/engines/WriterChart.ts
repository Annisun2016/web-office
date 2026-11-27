/**
 * 文字组件中的本地图表：由数据直接绘制为 SVG，数据与显示选项保存在元素的 data-wo-chart-data 属性中，随文档保存。
 * 不依赖任何在线图表模板或服务。
 * 图表数据只有一个系列；多系列图表（股价图、组合图、涨跌柱线、线条）与数据编辑属于后续批次。
 */

import { t } from "../i18n";

export interface WriterChartOptions {
  /** 显示图表标题（图注）。 */
  title: boolean;
  /** 显示图例。 */
  legend: boolean;
  /** 在数据点旁显示数值。 */
  dataLabels: boolean;
  /** 显示网格线。 */
  gridlines: boolean;
  /** 显示坐标轴线与刻度。 */
  axes: boolean;
  /** 显示轴标题（"数值"、"类别"）。 */
  axisTitle: boolean;
  /** 在图表下方显示数据表。 */
  dataTable: boolean;
  /** 显示线性趋势线。 */
  trendline: boolean;
  /** 显示误差线（每个数据点上下各 10%）。 */
  errorBars: boolean;
  /** 显示涨/跌柱线。 */
  upDownBars?: boolean;
  /** 显示垂直高低点投射线。 */
  dropLines?: boolean;
}

export type WriterChartOptionKey = keyof WriterChartOptions;

export type WriterChartStylePreset = "classic" | "vibrant" | "emerald" | "monochrome" | "dark";

export const DEFAULT_CHART_OPTIONS: Readonly<WriterChartOptions> = {
  title: true,
  legend: false,
  dataLabels: false,
  gridlines: false,
  axes: true,
  axisTitle: false,
  dataTable: false,
  trendline: false,
  errorBars: false,
  upDownBars: false,
  dropLines: false
};

const CHART_OPTION_KEYS_MAP: Readonly<Record<WriterChartOptionKey, string>> = {
  title: "writer.chart.optTitle",
  legend: "writer.chart.optLegend",
  dataLabels: "writer.chart.optDataLabels",
  gridlines: "writer.chart.optGridlines",
  axes: "writer.chart.optAxes",
  axisTitle: "writer.chart.optAxisTitle",
  dataTable: "writer.chart.optDataTable",
  trendline: "writer.chart.optTrendline",
  errorBars: "writer.chart.optErrorBars",
  upDownBars: "writer.chartDialogs.optUpDownBars",
  dropLines: "writer.chartDialogs.optDropLines"
};

export function getChartOptionLabel(key: WriterChartOptionKey): string {
  return t(CHART_OPTION_KEYS_MAP[key]);
}

/** 图表元素的显示名称，用于提示文字。 */
export const CHART_OPTION_LABELS: Readonly<Record<WriterChartOptionKey, string>> = {
  title: "图表标题",
  legend: "图例",
  dataLabels: "数据标签",
  gridlines: "网格线",
  axes: "坐标轴",
  axisTitle: "轴标题",
  dataTable: "数据表",
  trendline: "趋势线",
  errorBars: "误差线",
  upDownBars: "涨/跌柱线",
  dropLines: "高低点连线"
};

export type WriterChartType =
  | "column"
  | "bar"
  | "line"
  | "pie"
  | "area"
  | "scatter"
  | "bubble"
  | "radar"
  | "combination"
  | "stock";

export const SUPPORTED_CHART_TYPES: readonly WriterChartType[] = [
  "column",
  "bar",
  "line",
  "pie",
  "area",
  "scatter",
  "bubble",
  "radar",
  "combination",
  "stock"
];

const CHART_TYPE_KEYS_MAP: Readonly<Record<WriterChartType, string>> = {
  column: "writer.chart.typeColumn",
  bar: "writer.chart.typeBar",
  line: "writer.chart.typeLine",
  pie: "writer.chart.typePie",
  area: "writer.chart.typeArea",
  scatter: "writer.chart.typeScatter",
  bubble: "writer.chart.typeBubble",
  radar: "writer.chart.typeRadar",
  combination: "writer.chartDialogs.typeCombination",
  stock: "writer.chartDialogs.typeStock"
};

export function getChartTypeLabel(type: WriterChartType): string {
  return t(CHART_TYPE_KEYS_MAP[type]);
}

export const CHART_TYPE_LABELS: Readonly<Record<WriterChartType, string>> = {
  column: "柱形图",
  bar: "条形图",
  line: "折线图",
  pie: "饼图",
  area: "面积图",
  scatter: "散点图",
  bubble: "气泡图",
  radar: "雷达图",
  combination: "组合图",
  stock: "股价图"
};

/** 各图表类型不适用的元素。例如饼图没有坐标轴，雷达图没有坐标轴轴线。 */
const UNSUPPORTED_BY_TYPE: Readonly<Record<WriterChartType, ReadonlySet<WriterChartOptionKey>>> = {
  column: new Set<WriterChartOptionKey>(),
  line: new Set<WriterChartOptionKey>(),
  area: new Set<WriterChartOptionKey>(),
  scatter: new Set<WriterChartOptionKey>(),
  bubble: new Set<WriterChartOptionKey>(),
  combination: new Set<WriterChartOptionKey>(),
  stock: new Set<WriterChartOptionKey>(),
  bar: new Set<WriterChartOptionKey>(["trendline", "errorBars", "upDownBars", "dropLines"]),
  pie: new Set<WriterChartOptionKey>(["gridlines", "axes", "axisTitle", "trendline", "errorBars", "upDownBars", "dropLines"]),
  radar: new Set<WriterChartOptionKey>(["axes", "axisTitle", "trendline", "errorBars", "upDownBars", "dropLines"])
};

export function isChartOptionUnsupported(type: WriterChartType, key: WriterChartOptionKey): boolean {
  return UNSUPPORTED_BY_TYPE[type].has(key);
}

/** 快速布局：打开标题、图例、数据标签、网格线、坐标轴，关闭其余元素；对该类型不适用的元素保持关闭。 */
export function quickLayoutOptions(type: WriterChartType): WriterChartOptions {
  const next: WriterChartOptions = {
    ...DEFAULT_CHART_OPTIONS,
    title: true,
    legend: true,
    dataLabels: true,
    gridlines: true,
    axes: true
  };
  for (const key of Object.keys(next) as WriterChartOptionKey[]) {
    if (isChartOptionUnsupported(type, key)) next[key] = false;
  }
  return next;
}

export interface WriterChartData {
  title: string;
  categories: string[];
  values: number[];
  options: WriterChartOptions;
  stylePreset?: WriterChartStylePreset;
  customFill?: string;
  activeElement?: string;
}

const STYLE_PRIMARY_COLORS: Readonly<Record<WriterChartStylePreset, string>> = {
  classic: "#3662ec",
  vibrant: "#f59e0b",
  emerald: "#10b981",
  monochrome: "#475569",
  dark: "#1d4ed8"
};

function resolveSeriesFill(data: WriterChartData): string {
  if (data.customFill && /^#[0-9a-fA-F]{6}$/.test(data.customFill)) return data.customFill;
  return STYLE_PRIMARY_COLORS[data.stylePreset ?? "classic"] ?? FILL;
}

export const CHART_ATTR = "data-wo-chart";
const CHART_DATA_ATTR = "data-wo-chart-data";
const CHART_WIDTH_PX = 360;
const CHART_HEIGHT_PX = 240;
const DATA_TABLE_HEIGHT_PX = 40;
const FILL = "#3662ec";
const GRID = "#e5e7eb";
const AXIS = "#94a3b8";
const TEXT = "#646a73";
const VALUE_TEXT = "#1f2329";
const TREND = "#ef4444";
const PALETTE = ["#3662ec", "#f59e0b", "#10b981", "#ef4444", "#8b5cf6", "#14b8a6"];

/** 竖向图表（柱形、折线、面积、散点、气泡）的绘图区。 */
const VERTICAL_PLOT = { x0: 44, y0: 32, w: 300, h: 164 };
/** 横向图表（条形）的绘图区，左侧留出类别名称的位置。 */
const HORIZONTAL_PLOT = { x0: 76, y0: 24, w: 268, h: 180 };
/** 雷达图的中心与半径。 */
const RADAR = { cx: 180, cy: 120, r: 84 };

interface Plot {
  x0: number;
  y0: number;
  w: number;
  h: number;
}

interface Point {
  x: number;
  y: number;
  v: number;
  category: string;
}

export function defaultChartData(): WriterChartData {
  return {
    title: t("writer.chart.defaultTitle"),
    categories: [
      t("writer.chart.q1"),
      t("writer.chart.q2"),
      t("writer.chart.q3"),
      t("writer.chart.q4")
    ],
    values: [12, 19, 8, 15],
    options: { ...DEFAULT_CHART_OPTIONS }
  };
}

function escapeAttr(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeText(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** 负值、NaN 按 0 处理。 */
function clampValue(numVal: number): number {
  return Number.isFinite(numVal) && numVal > 0 ? numVal : 0;
}

/** 数值轴最大值；至少为 1，避免除以零。 */
function axisMax(values: number[]): number {
  return Math.max(1, ...values.map(clampValue));
}

function formatNum(numVal2: number): string {
  return Number.isInteger(numVal2) ? String(numVal2) : numVal2.toFixed(1);
}

function svgWrap(inner: string, extraHeight = 0): string {
  const heightVal = CHART_HEIGHT_PX + extraHeight;
  return `<svg width="${CHART_WIDTH_PX}" height="${heightVal}" viewBox="0 0 ${CHART_WIDTH_PX} ${heightVal}">${inner}</svg>`;
}

/** 数据表位于图表下方，使用 SVG 绘制，避免在图形内嵌入 HTML 表格。 */
function dataTableInner(data: WriterChartData): string {
  if (!data.options.dataTable) return "";
  const colCount = Math.max(1, data.categories.length);
  const labelW = 44;
  const colW = (CHART_WIDTH_PX - labelW) / colCount;
  const top = CHART_HEIGHT_PX;
  let svgOut = "";
  for (const rowY of [top, top + 20, top + DATA_TABLE_HEIGHT_PX - 1]) {
    svgOut += `<line x1="0" y1="${rowY}" x2="${CHART_WIDTH_PX}" y2="${rowY}" stroke="${GRID}"/>`;
  }
  svgOut += `<text x="4" y="${top + 14}" font-size="10" fill="${TEXT}">${escapeText(t("writer.chart.categoryLabel"))}</text>`;
  svgOut += `<text x="4" y="${top + 34}" font-size="10" fill="${TEXT}">${escapeText(t("writer.chart.valueLabel"))}</text>`;
  data.categories.forEach((category, i) => {
    const cx = labelW + colW * (i + 0.5);
    const raw = data.values[i];
    const value = Number.isFinite(raw) ? raw : 0;
    svgOut += `<text x="${cx.toFixed(1)}" y="${top + 14}" font-size="10" text-anchor="middle" fill="${TEXT}">${escapeText(category)}</text>`;
    svgOut += `<text x="${cx.toFixed(1)}" y="${top + 34}" font-size="10" text-anchor="middle" fill="${VALUE_TEXT}">${formatNum(value)}</text>`;
  });
  return svgOut;
}

/** 组装 SVG：内容 + 可选的数据表。数据表开启时增加画布高度。 */
function finishSvg(inner: string, data: WriterChartData): string {
  const bgRect = data.stylePreset === "dark" ? `<rect width="100%" height="100%" rx="6" fill="#0f172a"/>` : "";
  return svgWrap(bgRect + inner + dataTableInner(data), data.options.dataTable ? DATA_TABLE_HEIGHT_PX : 0);
}

/** 单序列图例，位于右上角。 */
function seriesLegend(opts: WriterChartOptions): string {
  if (!opts.legend) return "";
  return (
    `<rect x="${CHART_WIDTH_PX - 84}" y="8" width="10" height="10" fill="${FILL}"/>` +
    `<text x="${CHART_WIDTH_PX - 70}" y="17" font-size="11" fill="${TEXT}">${escapeText(t("writer.chart.valueLabel"))}</text>`
  );
}

/** 竖向数值轴：刻度、网格线、坐标轴线。基线始终绘制。 */
function verticalValueAxis(plot: Plot, max: number, opts: WriterChartOptions): string {
  const base = plot.y0 + plot.h;
  let svgOut = "";
  for (let k = 0; k <= 4; k++) {
    const tickY = base - (plot.h * k) / 4;
    if (opts.gridlines && k > 0) {
      svgOut += `<line x1="${plot.x0}" y1="${tickY.toFixed(1)}" x2="${plot.x0 + plot.w}" y2="${tickY.toFixed(1)}" stroke="${GRID}"/>`;
    }
    if (opts.axes) {
      svgOut += `<text x="${plot.x0 - 6}" y="${(tickY + 4).toFixed(1)}" font-size="10" text-anchor="end" fill="${TEXT}">${formatNum((max * k) / 4)}</text>`;
    }
  }
  if (opts.axes) svgOut += `<line x1="${plot.x0}" y1="${plot.y0}" x2="${plot.x0}" y2="${base}" stroke="${AXIS}"/>`;
  svgOut += `<line x1="${plot.x0}" y1="${base}" x2="${plot.x0 + plot.w}" y2="${base}" stroke="${AXIS}"/>`;
  if (opts.axisTitle) {
    svgOut += `<text x="4" y="${plot.y0 - 12}" font-size="10" fill="${TEXT}">${escapeText(t("writer.chart.valueLabel"))}</text>`;
  }
  return svgOut;
}

/** 横向数值轴：刻度在下方，网格线为竖线；类别轴线位于左侧。 */
function horizontalValueAxis(plot: Plot, max: number, opts: WriterChartOptions): string {
  const base = plot.y0 + plot.h;
  let svgOut = "";
  for (let k = 0; k <= 4; k++) {
    const tickX = plot.x0 + (plot.w * k) / 4;
    if (opts.gridlines && k > 0) {
      svgOut += `<line x1="${tickX.toFixed(1)}" y1="${plot.y0}" x2="${tickX.toFixed(1)}" y2="${base}" stroke="${GRID}"/>`;
    }
    if (opts.axes) {
      svgOut += `<text x="${tickX.toFixed(1)}" y="${base + 14}" font-size="10" text-anchor="middle" fill="${TEXT}">${formatNum((max * k) / 4)}</text>`;
    }
  }
  if (opts.axes) svgOut += `<line x1="${plot.x0}" y1="${base}" x2="${plot.x0 + plot.w}" y2="${base}" stroke="${AXIS}"/>`;
  svgOut += `<line x1="${plot.x0}" y1="${plot.y0}" x2="${plot.x0}" y2="${base}" stroke="${AXIS}"/>`;
  if (opts.axisTitle) {
    svgOut += `<text x="${plot.x0 + plot.w / 2}" y="${CHART_HEIGHT_PX - 4}" font-size="10" text-anchor="middle" fill="${TEXT}">${escapeText(t("writer.chart.valueLabel"))}</text>`;
    svgOut += `<text x="4" y="${plot.y0 - 8}" font-size="10" fill="${TEXT}">${escapeText(t("writer.chart.categoryLabel"))}</text>`;
  }
  return svgOut;
}

/** 竖向图表的类别轴标题（位于底部）。 */
function verticalCategoryTitle(plot: Plot, opts: WriterChartOptions): string {
  if (!opts.axisTitle) return "";
  return `<text x="${plot.x0 + plot.w / 2}" y="${CHART_HEIGHT_PX - 4}" font-size="10" text-anchor="middle" fill="${TEXT}">${escapeText(t("writer.chart.categoryLabel"))}</text>`;
}

function plotValueToY(pointItem: Plot, max: number, numVal3: number): number {
  return pointItem.y0 + pointItem.h - (numVal3 / max) * pointItem.h;
}

/** 数据点坐标。centered 为真时点位于类别中心（柱形图）；否则按绘图区宽度均匀分布（折线类）。 */
function verticalPoints(data: WriterChartData, pointItem2: Plot, max: number, centered: boolean): Point[] {
  const nodeItem = Math.max(1, data.categories.length);
  return data.categories.map((category, i) => {
    const numVal4 = clampValue(data.values[i]);
    const posX = centered
      ? pointItem2.x0 + ((i + 0.5) * pointItem2.w) / nodeItem
      : nodeItem > 1
        ? pointItem2.x0 + (i * pointItem2.w) / (nodeItem - 1)
        : pointItem2.x0 + pointItem2.w / 2;
    return { x: posX, y: plotValueToY(pointItem2, max, numVal4), v: numVal4, category };
  });
}

/** 最小二乘线性拟合，x 为类别序号。 */
function linearFit(values: number[]): { a: number; b: number } {
  const nodeItem2 = values.length;
  if (nodeItem2 === 0) return { a: 0, b: 0 };
  const meanX = (nodeItem2 - 1) / 2;
  const meanY = values.reduce((sum, numVal5) => sum + numVal5, 0) / nodeItem2;
  let num = 0;
  let den = 0;
  values.forEach((numVal6, i) => {
    num += (i - meanX) * (numVal6 - meanY);
    den += (i - meanX) * (i - meanX);
  });
  const boundVal = den ? num / den : 0;
  return { a: meanY - boundVal * meanX, b: boundVal };
}

function trendlineSvg(data: WriterChartData, pts: Point[], pointItem3: Plot, max: number): string {
  if (!data.options.trendline || pts.length < 2) return "";
  const values = data.categories.map((_, i) => clampValue(data.values[i]));
  const { a, b } = linearFit(values);
  const yAt = (i: number): number => plotValueToY(pointItem3, max, Math.min(max, Math.max(0, a + b * i)));
  const first = pts[0];
  const last = pts[pts.length - 1];
  return (
    `<line x1="${first.x.toFixed(1)}" y1="${yAt(0).toFixed(1)}" x2="${last.x.toFixed(1)}" y2="${yAt(pts.length - 1).toFixed(1)}" ` +
    `stroke="${TREND}" stroke-width="1.5" stroke-dasharray="4 3"/>`
  );
}

/** 每个数据点上下各 10% 的误差线，带两端的横线。 */
function errorBarsSvg(data: WriterChartData, pts: Point[], pointItem4: Plot, max: number): string {
  if (!data.options.errorBars) return "";
  let seriesItem = "";
  for (const pt of pts) {
    const hi = plotValueToY(pointItem4, max, Math.min(max, pt.v * 1.1));
    const lo = plotValueToY(pointItem4, max, pt.v * 0.9);
    seriesItem +=
      `<line x1="${pt.x.toFixed(1)}" y1="${hi.toFixed(1)}" x2="${pt.x.toFixed(1)}" y2="${lo.toFixed(1)}" stroke="${TEXT}"/>` +
      `<line x1="${(pt.x - 4).toFixed(1)}" y1="${hi.toFixed(1)}" x2="${(pt.x + 4).toFixed(1)}" y2="${hi.toFixed(1)}" stroke="${TEXT}"/>` +
      `<line x1="${(pt.x - 4).toFixed(1)}" y1="${lo.toFixed(1)}" x2="${(pt.x + 4).toFixed(1)}" y2="${lo.toFixed(1)}" stroke="${TEXT}"/>`;
  }
  return seriesItem;
}

function dropLinesAndUpDownSvg(data: WriterChartData, pts: Point[], plot: Plot): string {
  const base = plot.y0 + plot.h;
  let svgOut = "";
  if (data.options.dropLines) {
    for (const pt of pts) {
      svgOut += `<line x1="${pt.x.toFixed(1)}" y1="${pt.y.toFixed(1)}" x2="${pt.x.toFixed(1)}" y2="${base}" stroke="#64748b" stroke-dasharray="2 2"/>`;
    }
  }
  if (data.options.upDownBars && pts.length >= 2) {
    for (let i = 1; i < pts.length; i += 1) {
      const prev = pts[i - 1];
      const cur = pts[i];
      const topY = Math.min(prev.y, cur.y);
      const h = Math.max(2, Math.abs(cur.y - prev.y));
      const isUp = cur.v >= prev.v;
      const color = isUp ? "#10b981" : "#ef4444";
      svgOut += `<rect x="${(cur.x - 6).toFixed(1)}" y="${topY.toFixed(1)}" width="12" height="${h.toFixed(1)}" fill="${color}" fill-opacity="0.45" stroke="${color}"/>`;
    }
  }
  return svgOut;
}

function buildColumnSvg(data: WriterChartData): string {
  const fillHex = resolveSeriesFill(data);
  const pointItem5 = VERTICAL_PLOT;
  const base = pointItem5.y0 + pointItem5.h;
  const nodeItem3 = Math.max(1, data.categories.length);
  const max = axisMax(data.values);
  const barW = (pointItem5.w / nodeItem3) * 0.6;
  const pts = verticalPoints(data, pointItem5, max, true);
  let seriesItem2 = verticalValueAxis(pointItem5, max, data.options);
  for (const pt of pts) {
    seriesItem2 += `<rect x="${(pt.x - barW / 2).toFixed(1)}" y="${pt.y.toFixed(1)}" width="${barW.toFixed(1)}" height="${(base - pt.y).toFixed(1)}" fill="${fillHex}"/>`;
    if (data.options.dataLabels) {
      seriesItem2 += `<text x="${pt.x.toFixed(1)}" y="${(pt.y - 4).toFixed(1)}" font-size="11" text-anchor="middle" fill="${VALUE_TEXT}">${formatNum(pt.v)}</text>`;
    }
    seriesItem2 += `<text x="${pt.x.toFixed(1)}" y="${base + 14}" font-size="11" text-anchor="middle" fill="${TEXT}">${escapeText(pt.category)}</text>`;
  }
  seriesItem2 += dropLinesAndUpDownSvg(data, pts, pointItem5);
  seriesItem2 += errorBarsSvg(data, pts, pointItem5, max) + trendlineSvg(data, pts, pointItem5, max);
  seriesItem2 += verticalCategoryTitle(pointItem5, data.options) + seriesLegend(data.options);
  return finishSvg(seriesItem2, data);
}

function buildBarSvg(data: WriterChartData): string {
  const pointItem6 = HORIZONTAL_PLOT;
  const count = Math.max(1, data.categories.length);
  const max = axisMax(data.values);
  const slot = pointItem6.h / count;
  const barH = slot * 0.6;
  let seriesItem3 = horizontalValueAxis(pointItem6, max, data.options);
  data.categories.forEach((category, i) => {
    const numVal7 = clampValue(data.values[i]);
    const widthVal = (numVal7 / max) * pointItem6.w;
    const posY = pointItem6.y0 + i * slot + (slot - barH) / 2;
    seriesItem3 += `<rect x="${pointItem6.x0}" y="${posY.toFixed(1)}" width="${widthVal.toFixed(1)}" height="${barH.toFixed(1)}" fill="${FILL}"/>`;
    seriesItem3 += `<text x="${pointItem6.x0 - 6}" y="${(posY + barH / 2 + 4).toFixed(1)}" font-size="11" text-anchor="end" fill="${TEXT}">${escapeText(category)}</text>`;
    if (data.options.dataLabels) {
      seriesItem3 += `<text x="${(pointItem6.x0 + widthVal + 4).toFixed(1)}" y="${(posY + barH / 2 + 4).toFixed(1)}" font-size="11" fill="${VALUE_TEXT}">${formatNum(numVal7)}</text>`;
    }
  });
  seriesItem3 += seriesLegend(data.options);
  return finishSvg(seriesItem3, data);
}

/** 折线、面积、散点、气泡：点沿横轴均匀分布，区别仅在于是否连线、填充与点的大小。 */
function buildSeriesSvg(data: WriterChartData, type: "line" | "area" | "scatter" | "bubble"): string {
  const pointItem7 = VERTICAL_PLOT;
  const base = pointItem7.y0 + pointItem7.h;
  const max = axisMax(data.values);
  const pts = verticalPoints(data, pointItem7, max, false);
  let seriesItem4 = verticalValueAxis(pointItem7, max, data.options);
  if (pts.length > 0) {
    const first = pts[0];
    const last = pts[pts.length - 1];
    const line = pts.map((pt) => `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(" ");
    if (type === "area") {
      const area = `${line} ${last.x.toFixed(1)},${base} ${first.x.toFixed(1)},${base}`;
      seriesItem4 += `<polygon points="${area}" fill="${FILL}" fill-opacity="0.25"/>`;
    }
    if (type === "line" || type === "area") {
      seriesItem4 += `<polyline points="${line}" fill="none" stroke="${FILL}" stroke-width="2"/>`;
    }
  }
  for (const pt of pts) {
    const rowIdx = type === "bubble" ? 4 + 14 * Math.sqrt(pt.v / max) : type === "scatter" ? 4.5 : 3.5;
    const opacity = type === "bubble" ? ` fill-opacity="0.6"` : "";
    seriesItem4 += `<circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="${rowIdx.toFixed(1)}" fill="${FILL}"${opacity}/>`;
    if (data.options.dataLabels) {
      seriesItem4 += `<text x="${pt.x.toFixed(1)}" y="${(pt.y - rowIdx - 4).toFixed(1)}" font-size="11" text-anchor="middle" fill="${VALUE_TEXT}">${formatNum(pt.v)}</text>`;
    }
    seriesItem4 += `<text x="${pt.x.toFixed(1)}" y="${base + 14}" font-size="11" text-anchor="middle" fill="${TEXT}">${escapeText(pt.category)}</text>`;
  }
  seriesItem4 += dropLinesAndUpDownSvg(data, pts, pointItem7);
  seriesItem4 += errorBarsSvg(data, pts, pointItem7, max) + trendlineSvg(data, pts, pointItem7, max);
  seriesItem4 += verticalCategoryTitle(pointItem7, data.options) + seriesLegend(data.options);
  return finishSvg(seriesItem4, data);
}

function buildComboSvg(data: WriterChartData): string {
  const fillHex = resolveSeriesFill(data);
  const plot = VERTICAL_PLOT;
  const base = plot.y0 + plot.h;
  const count = Math.max(1, data.categories.length);
  const max = axisMax(data.values);
  const barW = (plot.w / count) * 0.52;
  const pts = verticalPoints(data, plot, max, true);
  let out = verticalValueAxis(plot, max, data.options);
  for (const pt of pts) {
    out += `<rect x="${(pt.x - barW / 2).toFixed(1)}" y="${pt.y.toFixed(1)}" width="${barW.toFixed(1)}" height="${(base - pt.y).toFixed(1)}" fill="${fillHex}" fill-opacity="0.72"/>`;
    out += `<text x="${pt.x.toFixed(1)}" y="${base + 14}" font-size="11" text-anchor="middle" fill="${TEXT}">${escapeText(pt.category)}</text>`;
  }
  if (pts.length > 0) {
    const poly = pts.map((pt) => `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(" ");
    out += `<polyline points="${poly}" fill="none" stroke="#f59e0b" stroke-width="2.2"/>`;
    for (const pt of pts) out += `<circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="3.5" fill="#f59e0b"/>`;
  }
  out += dropLinesAndUpDownSvg(data, pts, plot) + errorBarsSvg(data, pts, plot, max) + trendlineSvg(data, pts, plot, max);
  out += verticalCategoryTitle(plot, data.options) + seriesLegend(data.options);
  return finishSvg(out, data);
}

function buildStockSvg(data: WriterChartData): string {
  const plot = VERTICAL_PLOT;
  const base = plot.y0 + plot.h;
  const max = axisMax(data.values) * 1.25;
  const pts = verticalPoints(data, plot, max, true);
  let out = verticalValueAxis(plot, max, data.options);
  pts.forEach((pt, idx) => {
    const prevVal = idx > 0 ? clampValue(data.values[idx - 1]) : pt.v * 0.92;
    const openY = plotValueToY(plot, max, prevVal);
    const closeY = pt.y;
    const highY = plotValueToY(plot, max, Math.min(max, Math.max(prevVal, pt.v) * 1.12));
    const lowY = plotValueToY(plot, max, Math.min(prevVal, pt.v) * 0.88);
    const isBull = pt.v >= prevVal;
    const color = isBull ? "#10b981" : "#ef4444";
    const bodyTop = Math.min(openY, closeY);
    const bodyH = Math.max(3, Math.abs(closeY - openY));
    out += `<line x1="${pt.x.toFixed(1)}" y1="${highY.toFixed(1)}" x2="${pt.x.toFixed(1)}" y2="${lowY.toFixed(1)}" stroke="${color}" stroke-width="1.5"/>`;
    out += `<rect x="${(pt.x - 7).toFixed(1)}" y="${bodyTop.toFixed(1)}" width="14" height="${bodyH.toFixed(1)}" fill="${color}"/>`;
    out += `<text x="${pt.x.toFixed(1)}" y="${base + 14}" font-size="11" text-anchor="middle" fill="${TEXT}">${escapeText(pt.category)}</text>`;
  });
  out += dropLinesAndUpDownSvg(data, pts, plot) + seriesLegend(data.options);
  return finishSvg(out, data);
}

function buildPieSlicesSvg(
  values: readonly number[],
  total: number,
  cx: number,
  cy: number,
  radius: number,
  hasDataLabels: boolean
): string {
  let svgOut = "";
  let angle = -Math.PI / 2;
  values.forEach((val, i) => {
    if (val === 0) return;
    const sweep = (val / total) * Math.PI * 2;
    const start = angle;
    angle += sweep;
    const color = PALETTE[i % PALETTE.length];
    if (sweep >= Math.PI * 2 - 1e-9) {
      svgOut += `<circle cx="${cx}" cy="${cy}" r="${radius}" fill="${color}"/>`;
    } else {
      const x1 = cx + radius * Math.cos(start);
      const y1 = cy + radius * Math.sin(start);
      const x2 = cx + radius * Math.cos(angle);
      const y2 = cy + radius * Math.sin(angle);
      const largeArc = sweep > Math.PI ? 1 : 0;
      svgOut += `<path d="M${cx},${cy} L${x1.toFixed(1)},${y1.toFixed(1)} A${radius},${radius} 0 ${largeArc} 1 ${x2.toFixed(1)},${y2.toFixed(1)} Z" fill="${color}"/>`;
    }
    if (hasDataLabels) {
      const mid = start + sweep / 2;
      const lx = cx + radius * 0.6 * Math.cos(mid);
      const ly = cy + radius * 0.6 * Math.sin(mid);
      svgOut += `<text x="${lx.toFixed(1)}" y="${(ly + 4).toFixed(1)}" font-size="11" text-anchor="middle" fill="#ffffff">${formatNum(val)}</text>`;
    }
  });
  return svgOut;
}

/** 饼图：扇形角度与数值成比例；图例列出各类别，位于右侧。 */
function buildPieSvg(data: WriterChartData): string {
  const values = data.values.map(clampValue);
  const total = values.reduce((sum, val) => sum + val, 0);
  const cx = data.options.legend ? 120 : CHART_WIDTH_PX / 2;
  const cy = CHART_HEIGHT_PX / 2;
  const radius = 92;
  let svgOut =
    total <= 0
      ? `<circle cx="${cx}" cy="${cy}" r="${radius}" fill="#e2e8f0"/>`
      : buildPieSlicesSvg(values, total, cx, cy, radius, data.options.dataLabels);
  if (data.options.legend) {
    data.categories.forEach((category, i) => {
      const legendY = 60 + i * 20;
      svgOut += `<rect x="260" y="${legendY - 9}" width="10" height="10" fill="${PALETTE[i % PALETTE.length]}"/>`;
      svgOut += `<text x="274" y="${legendY}" font-size="11" fill="${TEXT}">${escapeText(category)}</text>`;
    });
  }
  return finishSvg(svgOut, data);
}

/** 雷达图：各类别为一条放射轴，数值决定顶点到中心的距离；网格线为同心多边形。 */
function buildRadarSvg(data: WriterChartData): string {
  const { cx, cy, r } = RADAR;
  const nodeItem4 = Math.max(1, data.categories.length);
  const max = axisMax(data.values);
  const angle = (i: number): number => -Math.PI / 2 + (2 * Math.PI * i) / nodeItem4;
  const at = (i: number, radius: number): [number, number] => [
    cx + radius * Math.cos(angle(i)),
    cy + radius * Math.sin(angle(i))
  ];
  let seriesItem5 = "";
  if (data.options.gridlines) {
    for (let k = 1; k <= 4; k++) {
      const ring = Array.from({ length: nodeItem4 }, (_, i) => at(i, (r * k) / 4).map((colIdx) => colIdx.toFixed(1)).join(",")).join(" ");
      seriesItem5 += `<polygon points="${ring}" fill="none" stroke="${GRID}"/>`;
    }
  }
  data.categories.forEach((category, i) => {
    const [x, y] = at(i, r);
    seriesItem5 += `<line x1="${cx}" y1="${cy}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" stroke="${AXIS}"/>`;
    const [lx, ly] = at(i, r + 14);
    const anchor = lx < cx - 4 ? "end" : lx > cx + 4 ? "start" : "middle";
    seriesItem5 += `<text x="${lx.toFixed(1)}" y="${(ly + 4).toFixed(1)}" font-size="11" text-anchor="${anchor}" fill="${TEXT}">${escapeText(category)}</text>`;
  });
  const vertices = Array.from({ length: nodeItem4 }, (_, i) => {
    const numVal8 = clampValue(data.values[i]);
    return { v: numVal8, pos: at(i, (r * numVal8) / max) };
  });
  const polygon = vertices.map((vx) => vx.pos.map((colIdx2) => colIdx2.toFixed(1)).join(",")).join(" ");
  seriesItem5 += `<polygon points="${polygon}" fill="${FILL}" fill-opacity="0.25" stroke="${FILL}" stroke-width="2"/>`;
  if (data.options.dataLabels) {
    vertices.forEach((vx, i) => {
      const [x, y] = at(i, (r * vx.v) / max + 10);
      seriesItem5 += `<text x="${x.toFixed(1)}" y="${(y + 4).toFixed(1)}" font-size="11" text-anchor="middle" fill="${VALUE_TEXT}">${formatNum(vx.v)}</text>`;
    });
  }
  seriesItem5 += seriesLegend(data.options);
  return finishSvg(seriesItem5, data);
}

function buildChartSvg(data: WriterChartData, type: WriterChartType): string {
  switch (type) {
    case "bar":
      return buildBarSvg(data);
    case "line":
      return buildSeriesSvg(data, "line");
    case "area":
      return buildSeriesSvg(data, "area");
    case "scatter":
      return buildSeriesSvg(data, "scatter");
    case "bubble":
      return buildSeriesSvg(data, "bubble");
    case "pie":
      return buildPieSvg(data);
    case "radar":
      return buildRadarSvg(data);
    case "combination":
      return buildComboSvg(data);
    case "stock":
      return buildStockSvg(data);
    default:
      return buildColumnSvg(data);
  }
}

/** 生成图表的 HTML。元素不可编辑，选中后由图表工具选项卡操作。 */
export function buildChartHtml(data: WriterChartData, type: WriterChartType = "column"): string {
  const payload = escapeAttr(JSON.stringify(data));
  const caption = data.options.title
    ? `<figcaption style="font-size:10.5pt;color:#646a73;">${escapeText(data.title)}</figcaption>`
    : "";
  // 不设 contenteditable="false"：排版引擎会跳过这类子树，页面视图中图表会消失。
  return (
    `<figure data-wo-chart="1" data-wo-chart-type="${type}" ${CHART_DATA_ATTR}="${payload}" ` +
    `style="margin:12px 0;text-align:center;">${buildChartSvg(data, type)}${caption}</figure>`
  );
}

/** 图表元素当前的类型；缺失时为柱形图。 */
export function readChartType(el: HTMLElement): WriterChartType {
  const raw = el.getAttribute("data-wo-chart-type");
  return (SUPPORTED_CHART_TYPES as readonly string[]).includes(raw ?? "") ? (raw as WriterChartType) : "column";
}

/** 读取图表元素中保存的数据与选项；数据损坏时返回 null。缺失的选项使用默认值。 */
export function readChartData(el: HTMLElement): WriterChartData | null {
  const raw = el.getAttribute(CHART_DATA_ATTR);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<WriterChartData> & { options?: Partial<WriterChartOptions> };
    if (!Array.isArray(parsed.categories) || !Array.isArray(parsed.values)) return null;
    const options: WriterChartOptions = { ...DEFAULT_CHART_OPTIONS };
    for (const key of Object.keys(DEFAULT_CHART_OPTIONS) as WriterChartOptionKey[]) {
      const value = parsed.options?.[key];
      if (typeof value === "boolean") options[key] = value;
    }
    return {
      title: String(parsed.title ?? ""),
      categories: parsed.categories.map(String),
      values: parsed.values.map(Number),
      options,
      stylePreset: parsed.stylePreset,
      customFill: parsed.customFill,
      activeElement: parsed.activeElement
    };
  } catch {
    return null;
  }
}
