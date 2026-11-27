/**
 * 域数字格式（插入 → 符号 → 数字）。
 *
 * 实现依据登记在 docs/writer-provenance.json 的 InsertNumber 条目：14 个格式开关及其顺序、提示原文、
 * 中文数字格式的含义与字符表均有原始依据；带位数单位的读法与零的写法、GB1 的字符集、各格式的取值上限、
 * 人民币大写的角分写法按通行规则补全，待实机核对。
 */

import { t } from "../i18n";

export type FieldNumberSwitch =
  | "Arabic"
  | "ALPHABETIC"
  | "alphabetic"
  | "ROMAN"
  | "roman"
  | "ZODIAC1"
  | "ZODIAC2"
  | "CHINESENUM2"
  | "CHINESENUM3"
  | "CHINESENUM4"
  | "GB1"
  | "GB2"
  | "GB3"
  | "GB4";

/** 对话框中的显示顺序（依据见 docs/writer-provenance.json）。 */
export const INSERT_NUMBER_SWITCHES: readonly FieldNumberSwitch[] = [
  "Arabic", "ALPHABETIC", "alphabetic", "ROMAN", "roman", "ZODIAC1", "ZODIAC2",
  "CHINESENUM2", "CHINESENUM3", "CHINESENUM4", "GB1", "GB2", "GB3", "GB4"
];

export interface NumberRange {
  min: number;
  max: number;
}

/** 输入不合法时抛出，message 为对话框提示文字。 */
export class FieldNumberInputError extends Error {}

export const MSG_INVALID_NUMBER = "要求输入正确的数字。";

export function formatRangeMessage(range: NumberRange): string {
  return t("writer.insertNumber.outOfRange", { "1": range.min, "2": range.max });
}

export const LOWER_CHINESE_DIGITS = "〇一二三四五六七八九";
export const LOWER_CHINESE_UNITS = ["", "十", "百", "千"];
export const UPPER_CHINESE_DIGITS = "零壹贰叁肆伍陆柒捌玖";
export const UPPER_CHINESE_UNITS = ["", "拾", "佰", "仟"];
const BIG_UNITS = ["", "万", "亿", "兆"];
export const ZODIAC1_CHARS = "甲乙丙丁戊己庚辛壬癸";
export const ZODIAC2_CHARS = "子丑寅卯辰巳午未申酉戌亥";
const GB1_CHARS = "⒈⒉⒊⒋⒌⒍⒎⒏⒐⒑⒒⒓⒔⒕⒖⒗⒘⒙⒚⒛";
const GB2_CHARS = "⑴⑵⑶⑷⑸⑹⑺⑻⑼⑽⑾⑿⒀⒁⒂⒃⒄⒅⒆⒇";
export const GB3_CHARS = "①②③④⑤⑥⑦⑧⑨⑩";
const GB4_CHARS = "㈠㈡㈢㈣㈤㈥㈦㈧㈨㈩";
const ROMAN_TABLE: ReadonlyArray<readonly [number, string]> = [
  [1000, "M"], [900, "CM"], [500, "D"], [400, "CD"], [100, "C"], [90, "XC"],
  [50, "L"], [40, "XL"], [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"]
];
const LETTER_COUNT = 26;
const GROUP_BASE = 10_000;
const DIGITS_PER_GROUP = 4;
const CENTS_PER_YUAN = 100;
const MAX_ROMAN = 3999;
const MAX_CHINESE = Number.MAX_SAFE_INTEGER;
const MAX_ALPHABETIC = 780;

const RANGE_BY_SWITCH: Readonly<Record<FieldNumberSwitch, NumberRange>> = {
  Arabic: { min: 0, max: Number.MAX_SAFE_INTEGER },
  ALPHABETIC: { min: 1, max: MAX_ALPHABETIC },
  alphabetic: { min: 1, max: MAX_ALPHABETIC },
  ROMAN: { min: 1, max: MAX_ROMAN },
  roman: { min: 1, max: MAX_ROMAN },
  ZODIAC1: { min: 1, max: ZODIAC1_CHARS.length },
  ZODIAC2: { min: 1, max: ZODIAC2_CHARS.length },
  CHINESENUM2: { min: 0, max: MAX_CHINESE },
  CHINESENUM3: { min: 0, max: MAX_CHINESE },
  CHINESENUM4: { min: 0, max: MAX_CHINESE },
  GB1: { min: 1, max: Array.from(GB1_CHARS).length },
  GB2: { min: 1, max: Array.from(GB2_CHARS).length },
  GB3: { min: 1, max: Array.from(GB3_CHARS).length },
  GB4: { min: 1, max: Array.from(GB4_CHARS).length }
};

export function getSwitchRange(formatSwitch: FieldNumberSwitch): NumberRange {
  return RANGE_BY_SWITCH[formatSwitch];
}

function groupToChinese(groupValue: number, digits: string, units: readonly string[]): string {
  let result = "";
  let isZeroPending = false;
  for (let pos = DIGITS_PER_GROUP - 1; pos >= 0; pos -= 1) {
    const digitValue = Math.floor(groupValue / 10 ** pos) % 10;
    if (digitValue === 0) {
      if (result) isZeroPending = true;
      continue;
    }
    if (isZeroPending) result += digits[0];
    isZeroPending = false;
    result += digits[digitValue] + units[pos];
  }
  return result;
}

/** 带位数单位的中文读法（十、百、千、万、亿、兆），连续的零只读一个。 */
export function integerToChineseWithUnits(intValue: number, digits: string, units: readonly string[]): string {
  if (intValue === 0) return digits[0];
  const groups: number[] = [];
  for (let rest = intValue; rest > 0; rest = Math.floor(rest / GROUP_BASE)) groups.push(rest % GROUP_BASE);
  let result = "";
  let isZeroPending = false;
  for (let i = groups.length - 1; i >= 0; i -= 1) {
    const groupValue = groups[i];
    if (groupValue === 0) {
      isZeroPending = result.length > 0;
      continue;
    }
    if (result && (isZeroPending || groupValue < GROUP_BASE / 10)) result += digits[0];
    result += groupToChinese(groupValue, digits, units) + BIG_UNITS[i];
    isZeroPending = false;
  }
  return result;
}

export function formatAlphabetic(value: number, isUpperCase: boolean): string {
  const letterIndex = (value - 1) % LETTER_COUNT;
  const repeatCount = Math.floor((value - 1) / LETTER_COUNT) + 1;
  const letter = String.fromCharCode((isUpperCase ? 65 : 97) + letterIndex);
  return letter.repeat(repeatCount);
}

export function formatRoman(value: number, isUpperCase: boolean): string {
  let rest = value;
  let result = "";
  for (const [unitValue, symbol] of ROMAN_TABLE) {
    for (; rest >= unitValue; rest -= unitValue) result += symbol;
  }
  return isUpperCase ? result : result.toLowerCase();
}

/** 人民币大写：整数金额以“元整”结尾，带角分时依次写角、分。 */
export function formatRmbUppercase(value: number): string {
  const totalCents = Math.round(value * CENTS_PER_YUAN);
  const yuanValue = Math.floor(totalCents / CENTS_PER_YUAN);
  const jiaoValue = Math.floor(totalCents / 10) % 10;
  const fenValue = totalCents % 10;
  const yuanText = `${integerToChineseWithUnits(yuanValue, UPPER_CHINESE_DIGITS, UPPER_CHINESE_UNITS)}元`;
  if (jiaoValue === 0 && fenValue === 0) return `${yuanText}整`;
  let result = yuanValue > 0 ? yuanText : "";
  if (jiaoValue > 0) result += `${UPPER_CHINESE_DIGITS[jiaoValue]}角`;
  else if (yuanValue > 0) result += UPPER_CHINESE_DIGITS[0];
  if (fenValue > 0) result += `${UPPER_CHINESE_DIGITS[fenValue]}分`;
  return result;
}

function pickChar(chars: string, value: number): string {
  return Array.from(chars)[value - 1];
}

/** 把数值按格式开关格式化；超出范围或非整数时抛出带提示文字的错误。 */
export function formatFieldNumber(value: number, formatSwitch: FieldNumberSwitch): string {
  const range = RANGE_BY_SWITCH[formatSwitch];
  const canAllowDecimal = formatSwitch === "CHINESENUM4";
  if (!Number.isFinite(value) || (!canAllowDecimal && !Number.isInteger(value))) {
    throw new FieldNumberInputError(t("writer.insertNumber.invalidNumber"));
  }
  if (value < range.min || value > range.max) throw new FieldNumberInputError(formatRangeMessage(range));
  switch (formatSwitch) {
    case "Arabic": return String(value);
    case "ALPHABETIC": return formatAlphabetic(value, true);
    case "alphabetic": return formatAlphabetic(value, false);
    case "ROMAN": return formatRoman(value, true);
    case "roman": return formatRoman(value, false);
    case "ZODIAC1": return pickChar(ZODIAC1_CHARS, value);
    case "ZODIAC2": return pickChar(ZODIAC2_CHARS, value);
    case "CHINESENUM2": return integerToChineseWithUnits(value, LOWER_CHINESE_DIGITS, LOWER_CHINESE_UNITS);
    case "CHINESENUM3": return integerToChineseWithUnits(value, UPPER_CHINESE_DIGITS, UPPER_CHINESE_UNITS);
    case "CHINESENUM4": return formatRmbUppercase(value);
    case "GB1": return pickChar(GB1_CHARS, value);
    case "GB2": return pickChar(GB2_CHARS, value);
    case "GB3": return pickChar(GB3_CHARS, value);
    case "GB4": return pickChar(GB4_CHARS, value);
  }
}

/**
 * 列表项文字。模板："1,2,3,..."、"A,B,C,..."、"a,b,c,..."、"%1,%2,%3,..."、"i,ii,iii,..."、
 * "%1,%2,%3 ..."、"%1%2%3,%4%5%6,%7%8%9 ..."；占位符以 1、2、3 的格式化结果填入。
 * 模板与格式的对应关系按字符串表中的先后顺序推定（待实机核对），"%1,%2,%3(%4) ..." 的用途未能确定，暂未使用。
 */
export function buildSwitchListLabel(formatSwitch: FieldNumberSwitch): string {
  if (formatSwitch === "Arabic") return "1,2,3,...";
  if (formatSwitch === "ALPHABETIC") return "A,B,C,...";
  if (formatSwitch === "alphabetic") return "a,b,c,...";
  if (formatSwitch === "roman") return "i,ii,iii,...";
  const samples = [1, 2, 3].map((sampleValue) => formatFieldNumber(sampleValue, formatSwitch));
  if (formatSwitch === "ROMAN") return `${samples.join(",")},...`;
  return `${samples.join(",")} ...`;
}

/** 插入的域代码（"= 数值 \* 开关"，形式为推定，待核对）。 */
export function buildFieldCode(value: number, formatSwitch: FieldNumberSwitch): string {
  return `= ${value} \\* ${formatSwitch}`;
}

export type NoteNumberFormat =
  | "arabic"
  | "circled"
  | "romanLower"
  | "romanUpper"
  | "alphaLower"
  | "alphaUpper"
  | "symbol";

const NOTE_CIRCLED_DIGITS = [
  "①", "②", "③", "④", "⑤", "⑥", "⑦", "⑧", "⑨", "⑩",
  "⑪", "⑫", "⑬", "⑭", "⑮", "⑯", "⑰", "⑱", "⑲", "⑳"
] as const;

const NOTE_ROMAN_UNITS: ReadonlyArray<readonly [number, string]> = [
  [100, "c"], [90, "xc"], [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"]
];

const NOTE_SYMBOL_CYCLE = ["*", "†", "‡", "§", "‖", "¶"] as const;
const MAX_NOTE_ROMAN_VALUE = 399;
const ASCII_UPPER_A = 65;
const ASCII_LOWER_A = 97;

function toNoteLowerRoman(seqValue: number): string {
  let rem = Math.max(1, Math.min(MAX_NOTE_ROMAN_VALUE, Math.round(seqValue)));
  let out = "";
  for (const [unitVal, token] of NOTE_ROMAN_UNITS) {
    while (rem >= unitVal) {
      out += token;
      rem -= unitVal;
    }
  }
  return out;
}

/** 将 1-based 注释序号格式化为指定编号样式文本（纯函数，无 UI 依赖）。 */
export function formatNoteSequenceMarker(
  seqNum: number,
  format: NoteNumberFormat,
  customMark = ""
): string {
  const trimmedCustom = customMark.trim();
  if (trimmedCustom) return trimmedCustom;
  const safeNum = Math.max(1, Math.round(seqNum));
  if (format === "circled") return NOTE_CIRCLED_DIGITS[safeNum - 1] ?? `(${safeNum})`;
  if (format === "romanLower") return toNoteLowerRoman(safeNum);
  if (format === "romanUpper") return toNoteLowerRoman(safeNum).toUpperCase();
  if (format === "alphaLower") {
    const code = ((safeNum - 1) % LETTER_COUNT) + ASCII_LOWER_A;
    return String.fromCharCode(code).repeat(Math.floor((safeNum - 1) / LETTER_COUNT) + 1);
  }
  if (format === "alphaUpper") {
    const code = ((safeNum - 1) % LETTER_COUNT) + ASCII_UPPER_A;
    return String.fromCharCode(code).repeat(Math.floor((safeNum - 1) / LETTER_COUNT) + 1);
  }
  if (format === "symbol") {
    const sym = NOTE_SYMBOL_CYCLE[(safeNum - 1) % NOTE_SYMBOL_CYCLE.length]!;
    return sym.repeat(Math.floor((safeNum - 1) / NOTE_SYMBOL_CYCLE.length) + 1);
  }
  return `[${safeNum}]`;
}
