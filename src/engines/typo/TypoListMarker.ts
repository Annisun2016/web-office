/**
 * 列表项编号/项目符号文本与 防碰撞几何计算，与编辑器列表样式及 OpenXML 多级编号定义一一对应。
 */

import { classifyTypoChar, isEastAsianKind } from "./TypoCharClass";
import { resolveTypoFontFace, runFontSizeTw, type TypoTextMeasurer } from "./TypoFontMetrics";
import type { TypoFontFace, TypoListMarker, TypoTabStop } from "./TypoModel";

const CIRCLED_NUMBERS = "①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳";
const CHINESE_NUMBERS = ["一", "二", "三", "四", "五", "六", "七", "八", "九", "十", "十一", "十二", "十三", "十四", "十五", "十六", "十七", "十八", "十九", "二十"];
const ROMAN_TABLE: Array<[number, string]> = [
  [1000, "M"], [900, "CM"], [500, "D"], [400, "CD"], [100, "C"], [90, "XC"],
  [50, "L"], [40, "XL"], [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"]
];
const BULLET_SYMBOLS: Record<string, string> = { disc: "\u2022", circle: "\u25e6", square: "\u25aa" };

function toAlpha(numVal: number): string {
  let out = "";
  for (let curVal = numVal; curVal > 0; curVal = Math.floor((curVal - 1) / 26)) {
    out = String.fromCharCode(65 + ((curVal - 1) % 26)) + out;
  }
  return out;
}

function toRoman(numVal: number): string {
  let out = "";
  let rest = numVal;
  for (const [value, symbol] of ROMAN_TABLE) {
    while (rest >= value) {
      out += symbol;
      rest -= value;
    }
  }
  return out;
}

function formatOrdinal(styleType: string, ordinal: number): string | null {
  switch (styleType) {
    case "decimal":
      return `${ordinal}.`;
    case "decimal-leading-zero":
      return `${ordinal < 10 ? `0${ordinal}` : String(ordinal)}.`;
    case "wo-num-paren":
      return `${ordinal})`;
    case "wo-num-lower-paren":
      return `${toAlpha(ordinal).toLowerCase()})`;
    case "wo-num-circle":
    case "wo-num-circle-ideo":
      return ordinal <= CIRCLED_NUMBERS.length ? Array.from(CIRCLED_NUMBERS)[ordinal - 1] : `${ordinal}.`;
    case "wo-num-chinese":
    case "cjk-ideographic":
    case "japanese-informal":
      return `${CHINESE_NUMBERS[ordinal - 1] ?? String(ordinal)}\u3001`;
    case "wo-num-chinese-fullparen":
      return `\uff08${CHINESE_NUMBERS[ordinal - 1] ?? String(ordinal)}\uff09`;
    case "wo-num-both-paren":
      return `(${ordinal})`;
    case "wo-num-full-stop":
      return `${ordinal}\uff0e`;
    case "upper-alpha":
    case "upper-latin":
      return `${toAlpha(ordinal)}.`;
    case "lower-alpha":
    case "lower-latin":
      return `${toAlpha(ordinal).toLowerCase()}.`;
    case "upper-roman":
      return `${toRoman(ordinal)}.`;
    case "lower-roman":
      return `${toRoman(ordinal).toLowerCase()}.`;
    default:
      return null;
  }
}

/** listStyleType 为计算值 (getComputedStyle)，字符串型符号以带引号的形式给出。 */
export function formatListMarkerText(listStyleType: string, ordinal: number): string {
  const styleType = listStyleType.trim();
  if (styleType === "none" || styleType === "") return "";
  const quoted = styleType.match(/^"(.*)"$/s);
  if (quoted) return quoted[1].trim();
  const bullet = BULLET_SYMBOLS[styleType];
  if (bullet) return bullet;
  return formatOrdinal(styleType, ordinal) ?? `${ordinal}.`;
}

export interface TypoMarkerPlacement {
  face: TypoFontFace;
  fontSizeTw: number;
  widthTw: number;
  markerLeftTw: number;
  firstLineTextLeftTw: number;
}

export interface TypoMarkerTabContext {
  defaultTabStopTw?: number;
  tabStops?: readonly TypoTabStop[];
}

const MIN_SPACE_RATIO = 0.25;

function computeMarkerMinimumGapTw(marker: TypoListMarker, fontSizeTw: number): number {
  if (marker.followWith === "none") return 0;
  if (/[\s\u3000]$/.test(marker.text)) return Math.round(fontSizeTw * 0.18);
  if (/[\u3001\uff09\uff0e]$/.test(marker.text)) return Math.round(fontSizeTw * 0.12);
  return Math.round(fontSizeTw * 0.45);
}

function resolveTabTargetTw(
  minTextLeftTw: number,
  nominalTextLeftTw: number,
  markerTabPosTw: number | undefined,
  tabCtx?: TypoMarkerTabContext
): number {
  if (markerTabPosTw !== undefined && markerTabPosTw >= minTextLeftTw) {
    return markerTabPosTw;
  }
  if (nominalTextLeftTw >= minTextLeftTw) {
    return nominalTextLeftTw;
  }
  if (tabCtx?.tabStops && tabCtx.tabStops.length > 0) {
    let nearestCustomTw = Number.POSITIVE_INFINITY;
    for (const stop of tabCtx.tabStops) {
      if (stop.posTw >= minTextLeftTw && stop.posTw < nearestCustomTw) {
        nearestCustomTw = stop.posTw;
      }
    }
    if (Number.isFinite(nearestCustomTw)) return nearestCustomTw;
  }
  const defaultStepTw = tabCtx?.defaultTabStopTw ?? 0;
  if (defaultStepTw > 0) {
    return Math.ceil(minTextLeftTw / defaultStepTw) * defaultStepTw;
  }
  return minTextLeftTw;
}

function resolveFirstLineTextLeftTw(
  marker: TypoListMarker,
  markerEndTw: number,
  nominalTextLeftTw: number,
  face: TypoFontFace,
  fontSizeTw: number,
  measurer: TypoTextMeasurer,
  tabCtx?: TypoMarkerTabContext
): number {
  if (marker.followWith === "none") {
    return marker.isInside ? markerEndTw : Math.max(nominalTextLeftTw, markerEndTw);
  }
  if (marker.followWith === "space") {
    const spaceWidthTw = Math.max(
      Math.round(fontSizeTw * MIN_SPACE_RATIO),
      measurer.measureAdvanceTw(" ", face, fontSizeTw)
    );
    const afterSpaceTw = markerEndTw + spaceWidthTw;
    return marker.isInside ? afterSpaceTw : Math.max(nominalTextLeftTw, afterSpaceTw);
  }
  const minGapTw = computeMarkerMinimumGapTw(marker, fontSizeTw);
  const minTextLeftTw = markerEndTw + minGapTw;
  if (marker.isInside) {
    return marker.tabPosTw !== undefined && marker.tabPosTw >= minTextLeftTw ? marker.tabPosTw : minTextLeftTw;
  }
  return resolveTabTargetTw(minTextLeftTw, nominalTextLeftTw, marker.tabPosTw, tabCtx);
}

/**
 * 统一计算列表符号/多级编号/章节标题号的绘制起点与首行文字让位坐标：
 * 严格按桌面办公wdTrailingTab / wdTrailingSpace / wdTrailingNone 与制表位网格推进首行正文，杜绝重叠挤压。
 */
export function resolveTypoMarkerPlacement(
  marker: TypoListMarker,
  indLeftTw: number,
  indFirstLineTw: number,
  measurer: TypoTextMeasurer,
  tabCtx?: TypoMarkerTabContext
): TypoMarkerPlacement {
  const firstChar = Array.from(marker.text)[0] ?? "";
  const isEastAsian = isEastAsianKind(classifyTypoChar(firstChar));
  const face = resolveTypoFontFace(marker.props, isEastAsian);
  const fontSizeTw = runFontSizeTw(marker.props);
  const widthTw = measurer.measureAdvanceTw(marker.text, face, fontSizeTw);
  const minGapTw = computeMarkerMinimumGapTw(marker, fontSizeTw);
  const nominalTextLeftTw = Math.max(0, indFirstLineTw > 0 ? indLeftTw + indFirstLineTw : indLeftTw);
  let markerLeftTw: number;
  if (marker.isInside) {
    markerLeftTw = Math.max(0, indLeftTw + indFirstLineTw);
  } else if (marker.numberPositionTw !== undefined) {
    if (marker.numberAlign === "right") markerLeftTw = Math.max(0, marker.numberPositionTw - widthTw);
    else if (marker.numberAlign === "center") markerLeftTw = Math.max(0, Math.round(marker.numberPositionTw - widthTw / 2));
    else markerLeftTw = Math.max(0, marker.numberPositionTw);
  } else {
    markerLeftTw = Math.max(0, nominalTextLeftTw - minGapTw - widthTw);
  }
  const firstLineTextLeftTw = resolveFirstLineTextLeftTw(
    marker,
    markerLeftTw + widthTw,
    nominalTextLeftTw,
    face,
    fontSizeTw,
    measurer,
    tabCtx
  );
  return { face, fontSizeTw, widthTw, markerLeftTw, firstLineTextLeftTw };
}
