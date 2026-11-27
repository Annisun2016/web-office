/**
 * 页码样式、页码位置与页码域的格式化（插入 → 页码 → 页码(N)...）。
 *
 * 实现依据登记在 docs/writer-provenance.json 的 InsertPageNumInInsertTab 条目：17 种样式的编号及顺序、
 * 10 个位置的名称及顺序、样式列表示例文字的写法有原始依据；各样式超出字符表后的写法、英文序数与基数词的大小写、
 * 日文假名序列按通行规则补全，待实机核对。
 */

import {
  GB3_CHARS,
  LOWER_CHINESE_DIGITS,
  LOWER_CHINESE_UNITS,
  UPPER_CHINESE_DIGITS,
  UPPER_CHINESE_UNITS,
  ZODIAC1_CHARS,
  ZODIAC2_CHARS,
  formatAlphabetic,
  formatRoman,
  integerToChineseWithUnits
} from "./FieldNumberFormat";

/** 样式编号与页码编号格式枚举的取值一致（0 阿拉伯数字、1 大写罗马、57 -1- 等）。 */
export type PageNumberStyleId = 0 | 1 | 57 | 14 | 28 | 37 | 38 | 2 | 3 | 4 | 30 | 31 | 10 | 20 | 21 | 5 | 6 | 7;

/** 样式列表的显示顺序：先 "0;57"，再 "14;28;37;38;2;3;4;30;31;10;20;21;5;6;7"。 */
export const PAGE_NUMBER_STYLE_IDS: readonly PageNumberStyleId[] = [0, 57, 14, 28, 37, 38, 2, 3, 4, 30, 31, 10, 20, 21, 5, 6, 7];

export type PageNumberAlign = "left" | "center" | "right" | "outer" | "inner";
export type PageNumberZone = "header" | "footer";

export interface PageNumberPosition {
  label: string;
  labelKey: string;
  zone: PageNumberZone;
  align: PageNumberAlign;
}

export const PAGE_NUMBER_POSITIONS: readonly PageNumberPosition[] = [
  { label: "底端居中", labelKey: "writer.pageNumber.posBottomCenter", zone: "footer", align: "center" },
  { label: "右下对齐", labelKey: "writer.pageNumber.posBottomRight", zone: "footer", align: "right" },
  { label: "左下对齐", labelKey: "writer.pageNumber.posBottomLeft", zone: "footer", align: "left" },
  { label: "顶端居中", labelKey: "writer.pageNumber.posTopCenter", zone: "header", align: "center" },
  { label: "右上对齐", labelKey: "writer.pageNumber.posTopRight", zone: "header", align: "right" },
  { label: "左上对齐", labelKey: "writer.pageNumber.posTopLeft", zone: "header", align: "left" },
  { label: "底端外侧", labelKey: "writer.pageNumber.posBottomOuter", zone: "footer", align: "outer" },
  { label: "底端内侧", labelKey: "writer.pageNumber.posBottomInner", zone: "footer", align: "inner" },
  { label: "顶端外侧", labelKey: "writer.pageNumber.posTopOuter", zone: "header", align: "outer" },
  { label: "顶端内侧", labelKey: "writer.pageNumber.posTopInner", zone: "header", align: "inner" }
];

/** 页码编号：startAt 为 null 表示续前节（文档只有一节，从 1 开始）。 */
export interface PageNumberingState {
  styleId: PageNumberStyleId;
  startAt: number | null;
  isFirstPageShown: boolean;
}

export const DEFAULT_PAGE_NUMBERING: PageNumberingState = { styleId: 0, startAt: null, isFirstPageShown: true };

/** 插入页码后放在页眉或页脚中的页码（单独一行，按位置对齐）。 */
export interface PageNumberFrame {
  zone: PageNumberZone;
  align: PageNumberAlign;
}

export const MIN_PAGE_START_AT = 0;
export const MAX_PAGE_START_AT = 32767;

const FULL_WIDTH_DIGIT_OFFSET = 0xff10 - 0x30;
const AIUEO_CHARS = "アイウエオカキクケコサシスセソタチツテトナニヌネノハヒフヘホマミムメモヤユヨラリルレロワヲン";
const IROHA_CHARS = "イロハニホヘトチリヌルヲワカヨタレソツネナラムウヰノオクヤマケフコエテアサキユメミシヱヒモセス";
const ENGLISH_ONES = [
  "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
  "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"
];
const ENGLISH_TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const ENGLISH_ORDINAL_IRREGULAR: Readonly<Record<string, string>> = {
  one: "first", two: "second", three: "third", five: "fifth", eight: "eighth", nine: "ninth", twelve: "twelfth"
};
const HUNDRED = 100;
const THOUSAND = 1000;
const TEEN_LIMIT = 20;
const KANJI_UNITS = ["", "十", "百", "千"];
const KANJI_GROUP_BASE = 10_000;
const KANJI_DIGITS_PER_GROUP = 4;
const KANJI_BIG_UNITS = ["", "万", "億", "兆"];

function pickCharOrArabic(chars: string, value: number): string {
  const charList = Array.from(chars);
  return value >= 1 && value <= charList.length ? charList[value - 1] : String(value);
}

function pickCyclicChar(chars: string, value: number): string {
  const charList = Array.from(chars);
  return charList[(value - 1) % charList.length];
}

function toFullWidthDigits(value: number): string {
  return Array.from(String(value), (digitChar) => String.fromCharCode(digitChar.charCodeAt(0) + FULL_WIDTH_DIGIT_OFFSET)).join("");
}

function englishUnderThousand(value: number): string {
  const hundreds = Math.floor(value / HUNDRED);
  const rest = value % HUNDRED;
  const parts: string[] = [];
  if (hundreds > 0) parts.push(`${ENGLISH_ONES[hundreds]} hundred`);
  if (rest > 0 && rest < TEEN_LIMIT) parts.push(ENGLISH_ONES[rest]);
  if (rest >= TEEN_LIMIT) {
    const onesDigit = rest % 10;
    parts.push(onesDigit > 0 ? `${ENGLISH_TENS[Math.floor(rest / 10)]}-${ENGLISH_ONES[onesDigit]}` : ENGLISH_TENS[rest / 10]);
  }
  return parts.join(" ");
}

/** 英文基数词（小写），页码取值上限 32767，覆盖到千位即可。 */
export function toEnglishCardinal(value: number): string {
  if (value === 0) return ENGLISH_ONES[0];
  const thousands = Math.floor(value / THOUSAND);
  const rest = value % THOUSAND;
  const parts: string[] = [];
  if (thousands > 0) parts.push(`${englishUnderThousand(thousands)} thousand`);
  if (rest > 0) parts.push(englishUnderThousand(rest));
  return parts.join(" ");
}

function toEnglishOrdinalWord(value: number): string {
  const cardinal = toEnglishCardinal(value);
  const lastWordMatch = /([a-z]+)$/.exec(cardinal);
  if (!lastWordMatch) return cardinal;
  const lastWord = lastWordMatch[1];
  const head = cardinal.slice(0, cardinal.length - lastWord.length);
  const irregular = ENGLISH_ORDINAL_IRREGULAR[lastWord];
  if (irregular) return head + irregular;
  if (lastWord.endsWith("y")) return `${head}${lastWord.slice(0, -1)}ieth`;
  return `${head}${lastWord}th`;
}

function toEnglishOrdinalSuffix(value: number): string {
  const lastTwo = value % HUNDRED;
  if (lastTwo >= 11 && lastTwo <= 13) return `${value}th`;
  const suffixByLastDigit = ["th", "st", "nd", "rd"];
  return `${value}${suffixByLastDigit[value % 10] ?? "th"}`;
}

function capitalizeFirst(text: string): string {
  return text ? text[0].toUpperCase() + text.slice(1) : text;
}

function kanjiGroup(groupValue: number): string {
  let result = "";
  for (let pos = KANJI_DIGITS_PER_GROUP - 1; pos >= 0; pos -= 1) {
    const digitValue = Math.floor(groupValue / 10 ** pos) % 10;
    if (digitValue === 0) continue;
    const isLeadingOneOmitted = digitValue === 1 && pos > 0;
    result += (isLeadingOneOmitted ? "" : LOWER_CHINESE_DIGITS[digitValue]) + KANJI_UNITS[pos];
  }
  return result;
}

/** 日文汉数字：十、百、千前的“一”省略，空位不写〇。 */
export function toKanjiNumber(value: number): string {
  if (value === 0) return LOWER_CHINESE_DIGITS[0];
  let result = "";
  let groupIndex = 0;
  for (let rest = value; rest > 0; rest = Math.floor(rest / KANJI_GROUP_BASE)) {
    const groupValue = rest % KANJI_GROUP_BASE;
    if (groupValue > 0) result = kanjiGroup(groupValue) + KANJI_BIG_UNITS[groupIndex] + result;
    groupIndex += 1;
  }
  return result;
}

/** 简体中文“一”类写法：十至十九开头的“一十”读作“十”。 */
function toSimpChinNum1(value: number): string {
  const text = integerToChineseWithUnits(value, LOWER_CHINESE_DIGITS, LOWER_CHINESE_UNITS);
  return text.startsWith("一十") ? text.slice(1) : text;
}

function formatChineseOrJapanese(value: number, styleId: PageNumberStyleId): string | null {
  switch (styleId) {
    case 28: return pickCharOrArabic(GB3_CHARS, value);
    case 37: return toSimpChinNum1(value);
    case 38: return integerToChineseWithUnits(value, UPPER_CHINESE_DIGITS, UPPER_CHINESE_UNITS);
    case 30: return pickCharOrArabic(ZODIAC1_CHARS, value);
    case 31: return pickCharOrArabic(ZODIAC2_CHARS, value);
    case 10: return toKanjiNumber(value);
    case 20: return pickCyclicChar(AIUEO_CHARS, value);
    case 21: return pickCyclicChar(IROHA_CHARS, value);
    default: return null;
  }
}

function formatLatin(value: number, styleId: PageNumberStyleId): string {
  switch (styleId) {
    case 1: return formatRoman(value, true);
    case 57: return `-${value}-`;
    case 14: return toFullWidthDigits(value);
    case 2: return formatRoman(value, false);
    case 3: return formatAlphabetic(value, true);
    case 4: return formatAlphabetic(value, false);
    case 5: return toEnglishOrdinalSuffix(value);
    case 6: return capitalizeFirst(toEnglishCardinal(value));
    case 7: return capitalizeFirst(toEnglishOrdinalWord(value));
    default: return String(value);
  }
}

export function mapOoxmlPageNumFmtToStyleId(rawFmt: string | undefined): PageNumberStyleId | undefined {
  if (!rawFmt) return undefined;
  const mapping: Readonly<Record<string, PageNumberStyleId>> = {
    decimal: 0,
    upperRoman: 1,
    lowerRoman: 2,
    upperLetter: 3,
    lowerLetter: 4,
    ordinal: 5,
    cardinalText: 6,
    ordinalText: 7,
    japaneseCounting: 10,
    decimalFullWidth: 14,
    decimalFullWidth2: 14,
    aiueoFullWidth: 20,
    iroha: 21,
    decimalEnclosedCircle: 28,
    decimalEnclosedCircleChinese: 28,
    ideographTraditional: 30,
    ideographZodiac: 31,
    chineseCounting: 37,
    chineseCountingThousand: 37,
    ideographDigital: 37,
    chineseLegalSimplified: 38,
    numberInDash: 57
  };
  return mapping[rawFmt];
}

/** 按样式格式化页码；0 及以下只能写成阿拉伯数字（字母、罗马、假名等没有零）。 */
export function formatPageNumber(value: number, styleId: PageNumberStyleId): string {
  const intValue = Math.trunc(value);
  if (intValue < 1 && styleId !== 14 && styleId !== 57) return String(intValue);
  return formatChineseOrJapanese(intValue, styleId) ?? formatLatin(intValue, styleId);
}

/** 样式列表项文字："-1-,-2-,-3-..." 的写法（前三个页码以逗号相连，末尾加省略号）。 */
export function buildPageNumberStyleSample(styleId: PageNumberStyleId): string {
  return `${[1, 2, 3].map((sampleValue) => formatPageNumber(sampleValue, styleId)).join(",")}...`;
}

/** 内侧 / 外侧按奇偶页镜像：奇数页外侧在右，偶数页外侧在左。 */
export function resolveAlignForPage(align: PageNumberAlign, pageNumber: number): "left" | "center" | "right" {
  const isOddPage = pageNumber % 2 === 1;
  if (align === "outer") return isOddPage ? "right" : "left";
  if (align === "inner") return isOddPage ? "left" : "right";
  return align;
}

/** 第 pageIndex 页（从 0 起）显示的页码值。 */
export function resolveDisplayedPageValue(pageIndex: number, numbering: PageNumberingState): number {
  return (numbering.startAt ?? 1) + pageIndex;
}

/** 解析页眉页脚模板中的 {PAGE}（按页码样式）、{NUMPAGES} 与 {SECTIONPAGES}。 */
export function resolvePageFieldText(
  template: string,
  pageIndex: number,
  totalPages: number,
  numbering: PageNumberingState,
  logicalPageNumber?: number,
  sectionTotalPages?: number
): string {
  const effectiveNum = logicalPageNumber ?? resolveDisplayedPageValue(pageIndex, numbering);
  const pageText = formatPageNumber(effectiveNum, numbering.styleId);
  const secTotal = sectionTotalPages ?? totalPages;
  return template
    .replace(/\{\s*PAGE\s*\}/gi, pageText)
    .replace(/\{\s*NUMPAGES\s*\}/gi, String(totalPages))
    .replace(/\{\s*SECTIONPAGES\s*\}/gi, String(secTotal));
}

/** 不显示首页页码时，首页上含页码的内容整体不显示。 */
export function isPageNumberHiddenOnPage(
  pageIndex: number,
  numbering: PageNumberingState,
  isSectionFirst?: boolean
): boolean {
  const isFirst = isSectionFirst ?? (pageIndex === 0);
  return isFirst && !numbering.isFirstPageShown;
}

export function templateHasPageField(template: string): boolean {
  return /\{\s*(PAGE|NUMPAGES|SECTIONPAGES)\s*\}/i.test(template);
}

/** 页眉页脚模板在指定页上的显示文字（支持分节逻辑页码与 {SECTIONPAGES}）。 */
export function resolveZoneTemplateForPage(
  template: string,
  pageIndex: number,
  totalPages: number,
  numbering: PageNumberingState,
  logicalPageNumber?: number,
  sectionTotalPages?: number,
  isSectionFirst?: boolean
): string {
  if (templateHasPageField(template) && isPageNumberHiddenOnPage(pageIndex, numbering, isSectionFirst)) return "";
  return resolvePageFieldText(template, pageIndex, totalPages, numbering, logicalPageNumber, sectionTotalPages);
}

/** 页码框在指定页上的显示文字；首页不显示时为空。 */
export function resolveFrameTextForPage(
  pageIndex: number,
  numbering: PageNumberingState,
  logicalPageNumber?: number,
  isSectionFirst?: boolean
): string {
  if (isPageNumberHiddenOnPage(pageIndex, numbering, isSectionFirst)) return "";
  const effectiveNum = logicalPageNumber ?? resolveDisplayedPageValue(pageIndex, numbering);
  return formatPageNumber(effectiveNum, numbering.styleId);
}
