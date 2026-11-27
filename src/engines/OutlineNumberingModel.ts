/**
 * 多级编号与自定义单级编号的数据模型及纯函数计算引擎。
 * 10 套 9 级多级编号预设完整取自原版 zh_CN/config 列表库配置文件的 OutlineNumberListGallery。
 */

export type NumberStyleId = 0 | 1 | 2 | 3 | 4 | 28 | 37 | 255;

export type FollowNumberWith = "tab" | "space" | "none";

export type NumberAlignment = "left" | "center" | "right";

export interface OutlineLevelSpec {
  startAt: number;
  numberStyle: NumberStyleId;
  formatTemplate: string;
  isLegalStyle: boolean;
  followWith: FollowNumberWith;
  numberAlignment: NumberAlignment;
  leftIndentTw: number;
  firstLineIndentTw: number;
  /** 0 表示不链接样式；1..9 表示链接到「标题 1」..「标题 9」。 */
  linkedHeadingLevel: number;
  /** 0 表示不自动重新开始；1..8 表示在对应上级编号递增后重新开始本级编号。 */
  restartAfterLevel: number;
}

export interface OutlinePresetSpec {
  id: string;
  levels: readonly OutlineLevelSpec[];
}

export interface CustomNumberedSpec {
  startAt: number;
  numberStyle: NumberStyleId;
  formatTemplate: string;
  numberAlignment: NumberAlignment;
  alignedAtTw: number;
  tabSpaceTw: number;
  textIndentTw: number;
}

export const OUTLINE_LEVEL_COUNT = 9;
export const MIN_START_AT = 0;
export const MAX_START_AT = 32767;
export const TWIPS_PER_CM = 567;

export const NUMBER_STYLE_OPTIONS: ReadonlyArray<{ id: NumberStyleId; sample: string }> = [
  { id: 0, sample: "1, 2, 3, ..." },
  { id: 1, sample: "I, II, III, ..." },
  { id: 2, sample: "i, ii, iii, ..." },
  { id: 3, sample: "A, B, C, ..." },
  { id: 4, sample: "a, b, c, ..." },
  { id: 28, sample: "①, ②, ③, ..." },
  { id: 37, sample: "一, 二, 三, ..." },
  { id: 255, sample: "" }
];

const CIRCLED_GLYPHS = Array.from("①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳");
const CN_DIGITS = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"];
const ROMAN_PAIRS: ReadonlyArray<readonly [number, string]> = [
  [1000, "M"], [900, "CM"], [500, "D"], [400, "CD"], [100, "C"], [90, "XC"],
  [50, "L"], [40, "XL"], [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"]
];

function formatAlpha(num: number): string {
  if (num <= 0) return String(num);
  let out = "";
  for (let rest = num; rest > 0; rest = Math.floor((rest - 1) / 26)) {
    out = String.fromCharCode(65 + ((rest - 1) % 26)) + out;
  }
  return out;
}

function formatRoman(num: number): string {
  if (num <= 0 || num >= 4000) return String(num);
  let out = "";
  let rest = num;
  for (const [val, sym] of ROMAN_PAIRS) {
    while (rest >= val) {
      out += sym;
      rest -= val;
    }
  }
  return out;
}

function formatChinese(num: number): string {
  if (num <= 0) return "零";
  if (num < 10) return CN_DIGITS[num];
  if (num < 20) return `十${num === 10 ? "" : CN_DIGITS[num % 10]}`;
  if (num < 100) {
    const tens = Math.floor(num / 10);
    const ones = num % 10;
    return `${CN_DIGITS[tens]}十${ones === 0 ? "" : CN_DIGITS[ones]}`;
  }
  if (num < 1000) {
    const hundreds = Math.floor(num / 100);
    const rem = num % 100;
    if (rem === 0) return `${CN_DIGITS[hundreds]}百`;
    if (rem < 10) return `${CN_DIGITS[hundreds]}百零${CN_DIGITS[rem]}`;
    const tens = Math.floor(rem / 10);
    const ones = rem % 10;
    return `${CN_DIGITS[hundreds]}百${CN_DIGITS[tens]}十${ones === 0 ? "" : CN_DIGITS[ones]}`;
  }
  return Array.from(String(num)).map((ch) => CN_DIGITS[Number(ch)] ?? ch).join("");
}

/** 将单个计数器值按编号样式转换为字符串。 */
export function formatOutlineCounter(value: number, style: NumberStyleId): string {
  const safe = Math.max(0, Math.trunc(value));
  switch (style) {
    case 0:
      return String(safe);
    case 1:
      return formatRoman(safe);
    case 2:
      return formatRoman(safe).toLowerCase();
    case 3:
      return formatAlpha(safe);
    case 4:
      return formatAlpha(safe).toLowerCase();
    case 28:
      return safe >= 1 && safe <= CIRCLED_GLYPHS.length ? CIRCLED_GLYPHS[safe - 1] : String(safe);
    case 37:
      return formatChinese(safe);
    case 255:
      return "";
  }
}

function appendFollowSuffix(core: string, followWith: FollowNumberWith, isLinkedHeading = false): string {
  if (!core) return "";
  if (followWith === "none") return core;
  if (/[\s\u3000\u3001\uff09\uff0e]$/.test(core)) return core;
  return followWith === "tab" && !isLinkedHeading ? `${core}  ` : `${core} `;
}

/** 按指定级别的格式模板与当前 9 级计数器生成编号标记文本。 */
export function formatOutlineLevelMarker(
  levels: readonly OutlineLevelSpec[],
  counters: readonly number[],
  levelIndex: number,
  includeFollow = true
): string {
  const spec = levels[levelIndex];
  if (!spec) return "";
  const rendered = spec.formatTemplate.replace(/%([1-9])/g, (_match, idxStr: string) => {
    const refIndex = Number(idxStr) - 1;
    const refSpec = levels[refIndex];
    const countVal = counters[refIndex] ?? (refSpec?.startAt ?? 1);
    const useStyle: NumberStyleId = spec.isLegalStyle && refSpec && refSpec.numberStyle !== 255 ? 0 : (refSpec?.numberStyle ?? 0);
    return formatOutlineCounter(countVal, useStyle);
  });
  return includeFollow ? appendFollowSuffix(rendered, spec.followWith, spec.linkedHeadingLevel > 0) : rendered;
}

/** 给定条目级别序列（0..8），计算每一项的多级编号标记文本。 */
export function computeOutlineSequence(
  levels: readonly OutlineLevelSpec[],
  itemLevels: readonly number[],
  includeFollow = true
): string[] {
  const counters = levels.map((lv) => lv.startAt - 1);
  const hasStarted = levels.map(() => false);
  return itemLevels.map((rawLevel) => {
    const lv = Math.min(OUTLINE_LEVEL_COUNT - 1, Math.max(0, Math.trunc(rawLevel)));
    for (let upper = 0; upper < lv; upper += 1) {
      if (!hasStarted[upper]) {
        counters[upper] = levels[upper].startAt;
        hasStarted[upper] = true;
      }
    }
    counters[lv] = hasStarted[lv] ? counters[lv] + 1 : levels[lv].startAt;
    hasStarted[lv] = true;
    for (let lower = lv + 1; lower < OUTLINE_LEVEL_COUNT; lower += 1) {
      const restartAfter = levels[lower].restartAfterLevel;
      if (restartAfter > 0 && lv + 1 <= restartAfter) {
        counters[lower] = levels[lower].startAt - 1;
        hasStarted[lower] = false;
      }
    }
    return formatOutlineLevelMarker(levels, counters, lv, includeFollow);
  });
}

/** 计算单级自定义编号列表的第 index 项（0 起）标记文本。 */
export function formatCustomNumberedItem(spec: CustomNumberedSpec, itemIndex: number): string {
  const value = spec.startAt + itemIndex;
  const numText = formatOutlineCounter(value, spec.numberStyle);
  const rendered = spec.formatTemplate.replace(/%1/g, numText);
  return /[\s\u3000\u3001\uff09\uff0e]$/.test(rendered) ? rendered : `${rendered} `;
}

function lv(
  levelNo: number,
  style: NumberStyleId,
  fmt: string,
  leftTw: number,
  firstTw: number,
  followWith: FollowNumberWith = "none",
  linked = false,
  isLegal = false
): OutlineLevelSpec {
  return {
    startAt: 1,
    numberStyle: style,
    formatTemplate: fmt,
    isLegalStyle: isLegal,
    followWith,
    numberAlignment: "left",
    leftIndentTw: leftTw,
    firstLineIndentTw: firstTw,
    linkedHeadingLevel: linked ? levelNo : 0,
    restartAfterLevel: levelNo - 1
  };
}

function chainTemplate(levelNo: number): string {
  const parts: string[] = [];
  for (let i = 1; i <= levelNo; i += 1) parts.push(`%${i}.`);
  return parts.join("");
}

function buildChainLevels(lefts: readonly number[], firsts: readonly number[], follow: FollowNumberWith, linked: boolean): OutlineLevelSpec[] {
  return lefts.map((leftTw, idx) => lv(idx + 1, 0, chainTemplate(idx + 1), leftTw, firsts[idx], follow, linked, false));
}

function buildChapterLegalLevels(lefts: readonly number[], linked: boolean): OutlineLevelSpec[] {
  return lefts.map((leftTw, idx) =>
    idx === 0
      ? lv(1, 37, "第%1章 ", leftTw, -leftTw, "none", linked, false)
      : lv(idx + 1, 0, chainTemplate(idx + 1), leftTw, -leftTw, "tab", linked, true)
  );
}

const INDENTS_5_9 = [425, 567, 709, 850, 991, 1134, 1275, 1418, 1558] as const;
const INDENTS_6_LEFT = [425, 850, 1508, 2053, 2495, 3136, 3673, 4218, 4648] as const;
const INDENTS_6_FIRST = [-425, -453, -708, -853, -895, -1136, -1273, -1418, -1448] as const;
const INDENTS_7_10 = [432, 575, 720, 864, 1008, 1151, 1296, 1440, 1583] as const;

/** 原版 OutlineNumberListGallery 全部 10 套 9 级多级编号预设。 */
export const ORIGINAL_OUTLINE_PRESETS: readonly OutlinePresetSpec[] = [
  {
    id: "outline-1",
    levels: [
      lv(1, 37, "%1、", 0, 0, "none", true), lv(2, 37, "（%2）", 0, 0, "none", true), lv(3, 0, "%3．", 0, 400, "none", true),
      lv(4, 0, "（%4）", 0, 402, "none", true), lv(5, 28, "%5", 0, 402, "none", true), lv(6, 0, "%6）", 0, 402, "none", true),
      lv(7, 4, "%7．", 0, 402, "none", true), lv(8, 4, "%8）", 0, 402, "none", true), lv(9, 2, "%9 ", 0, 402, "none", true)
    ]
  },
  {
    id: "outline-2",
    levels: [
      lv(1, 37, "%1、", 0, 400), lv(2, 0, "%2．", 0, 400), lv(3, 0, "（%3）", 0, 402),
      lv(4, 28, "%4 ", 0, 402), lv(5, 0, "%5）", 0, 402), lv(6, 4, "%6．", 0, 402),
      lv(7, 4, "%7）", 0, 402), lv(8, 2, "%8. ", 0, 402), lv(9, 2, "%9）", 0, 402)
    ]
  },
  {
    id: "outline-3",
    levels: [
      lv(1, 37, "（%1）", 0, 400), lv(2, 0, "%2．", 0, 400), lv(3, 0, "（%3）", 0, 402),
      lv(4, 28, "%4 ", 0, 402), lv(5, 0, "%5）", 0, 402), lv(6, 3, "%6．", 0, 402),
      lv(7, 4, "%7．", 0, 402), lv(8, 4, "%8）", 0, 402), lv(9, 2, "%9．", 0, 402)
    ]
  },
  {
    id: "outline-4",
    levels: [
      lv(1, 37, "第%1章 ", 0, 402), lv(2, 37, "%2、", 0, 402), lv(3, 0, "%3．", 0, 402),
      lv(4, 0, "（%4）", 0, 402), lv(5, 28, "%5 ", 0, 402), lv(6, 0, "%6）", 0, 402),
      lv(7, 4, "%7．", 0, 402), lv(8, 4, "%8）", 0, 402), lv(9, 2, "%9. ", 0, 402)
    ]
  },
  { id: "outline-5", levels: buildChainLevels(INDENTS_5_9, INDENTS_5_9.map((n) => -n), "tab", false) },
  { id: "outline-6", levels: buildChainLevels(INDENTS_6_LEFT, INDENTS_6_FIRST, "tab", false) },
  { id: "outline-7", levels: buildChainLevels(INDENTS_7_10, INDENTS_7_10.map((n) => -n), "tab", true) },
  {
    id: "outline-8",
    levels: [
      lv(1, 37, "第%1章\u3000", 0, 402), lv(2, 37, "第%2节\u3000", 0, 402), lv(3, 37, "第%3条\u3000", 0, 402),
      lv(4, 37, "（%4）", 0, 402), lv(5, 0, "%5．", 0, 402), lv(6, 0, "（%6）", 0, 402),
      lv(7, 28, "%7 ", 0, 402), lv(8, 0, "%8）", 0, 402), lv(9, 4, "%9．", 0, 402)
    ]
  },
  { id: "outline-9", levels: buildChapterLegalLevels(INDENTS_5_9, false) },
  { id: "outline-10", levels: buildChapterLegalLevels(INDENTS_7_10, true) }
];

export function cloneOutlineLevels(levels: readonly OutlineLevelSpec[]): OutlineLevelSpec[] {
  return levels.map((item) => ({ ...item }));
}

export function hasLinkedHeadingStyles(levels: readonly OutlineLevelSpec[]): boolean {
  return levels.some((item) => item.linkedHeadingLevel >= 1 && item.linkedHeadingLevel <= 9);
}

export function isStartAtValid(value: number): boolean {
  return Number.isInteger(value) && value >= MIN_START_AT && value <= MAX_START_AT;
}
