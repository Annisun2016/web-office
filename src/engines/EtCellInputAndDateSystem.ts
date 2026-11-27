/**
 * 电子表格 (ET) 单元格输入类型解析管道与 Excel / 电子表格 1900 闰年兼容日期序列号系统
 * 对齐原版行为：
 * - 单引号文本前缀 '00123（存储保留 '，显示剥离 '，聚合忽略、算术弱转数值）
 * - 常规格式前导零自动归一（00123 -> 123，15 位以上长串保持文本防精度丢失）
 * - 百分数自动解析（12.5% -> 0.125 并绑定 percent 数字格式）
 * - 日期输入识别（2026/1/2、1/2）与严格复刻 Lotus 1-2-3 的 1900-02-29 = 60 序列号
 */

import type { EtCellStyle } from "./EtSpreadsheetCanvas";

const MS_PER_UTC_DAY = 86_400_000;
const EXCEL_EPOCH_1899_DEC_31_UTC = Date.UTC(1899, 11, 31);
const MAX_SAFE_NUMERIC_DIGITS = 15;

export function ymdToExcelSerial1900(year: number, month: number, day: number): number | null {
  if (month < 1 || month > 12 || day < 1 || day > 31 || year < 1900 || year > 9999) return null;
  if (year === 1900 && month === 2 && day === 29) return 60;
  const utcMs = Date.UTC(year, month - 1, day);
  const checkDt = new Date(utcMs);
  if (checkDt.getUTCFullYear() !== year || checkDt.getUTCMonth() !== month - 1 || checkDt.getUTCDate() !== day) {
    return null;
  }
  const daysSince1899Dec31 = Math.round((utcMs - EXCEL_EPOCH_1899_DEC_31_UTC) / MS_PER_UTC_DAY);
  return daysSince1899Dec31 >= 60 ? daysSince1899Dec31 + 1 : daysSince1899Dec31;
}

export function excelSerial1900ToYmd(serial: number): { year: number; month: number; day: number } | null {
  const intSerial = Math.trunc(serial);
  if (!Number.isFinite(intSerial) || intSerial < 1 || intSerial > 2_958_465) return null;
  if (intSerial === 60) return { year: 1900, month: 2, day: 29 };
  const adjustedDays = intSerial > 60 ? intSerial - 1 : intSerial;
  const dt = new Date(EXCEL_EPOCH_1899_DEC_31_UTC + adjustedDays * MS_PER_UTC_DAY);
  return {
    year: dt.getUTCFullYear(),
    month: dt.getUTCMonth() + 1,
    day: dt.getUTCDate()
  };
}

export function excelSerial1900ToIsoDate(serial: number): string {
  const ymd = excelSerial1900ToYmd(serial);
  if (!ymd) return String(Math.trunc(serial));
  return `${String(ymd.year).padStart(4, "0")}-${String(ymd.month).padStart(2, "0")}-${String(ymd.day).padStart(2, "0")}`;
}

export function parseStringToExcelSerial1900(rawText: string): number | null {
  const trimmed = rawText.trim();
  const fullMatch = trimmed.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (fullMatch) {
    return ymdToExcelSerial1900(Number(fullMatch[1]), Number(fullMatch[2]), Number(fullMatch[3]));
  }
  const shortMatch = trimmed.match(/^(\d{1,2})\/(\d{1,2})$/);
  if (shortMatch) {
    const curYear = new Date().getFullYear();
    return ymdToExcelSerial1900(curYear, Number(shortMatch[1]), Number(shortMatch[2]));
  }
  return null;
}

export interface NormalizedCellInputResult {
  storedValue: string;
  stylePatch?: Partial<EtCellStyle>;
}

export function parseTimeFractionFromString(rawText: string): number | null {
  const match = rawText.trim().match(/^(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?$/);
  if (!match) return null;
  const hh = Number(match[1]);
  const mm = Number(match[2]);
  const ss = match[3] !== undefined ? Number(match[3]) : 0;
  if (hh > 23 || mm > 59 || ss > 59) return null;
  return (hh * 3600 + mm * 60 + ss) / 86_400;
}

function tryParseDateOrTimeInput(trimmed: string): NormalizedCellInputResult | null {
  const dateSerial = parseStringToExcelSerial1900(trimmed);
  if (dateSerial !== null) {
    return { storedValue: String(dateSerial), stylePatch: { numFmt: "date" } };
  }
  const dtParts = trimmed.match(/^(\d{4}[-/]\d{1,2}[-/]\d{1,2})\s+(\d{1,2}:\d{1,2}(?::\d{1,2})?)$/);
  if (dtParts) {
    const dSerial = parseStringToExcelSerial1900(dtParts[1]);
    const tFrac = parseTimeFractionFromString(dtParts[2]);
    if (dSerial !== null && tFrac !== null) {
      return { storedValue: String(Number((dSerial + tFrac).toPrecision(15))), stylePatch: { numFmt: "datetime" } };
    }
  }
  const pureTime = parseTimeFractionFromString(trimmed);
  if (pureTime !== null) {
    return { storedValue: String(Number(pureTime.toPrecision(15))), stylePatch: { numFmt: "time" } };
  }
  return null;
}

export function normalizeEtCellInputCommit(
  rawInput: string,
  existingStyle?: EtCellStyle
): NormalizedCellInputResult {
  if (rawInput === "") return { storedValue: "" };
  if (existingStyle?.numFmt === "text") {
    return { storedValue: rawInput.startsWith("=") ? `'${rawInput}` : rawInput };
  }
  if (rawInput.startsWith("=") || rawInput.startsWith("'")) return { storedValue: rawInput };
  const trimmed = rawInput.trim();
  const pctMatch = trimmed.match(/^([+-]?\d+(?:\.\d+)?)%$/);
  if (pctMatch && !Number.isNaN(Number(pctMatch[1]))) {
    const decPart = pctMatch[1].split(".")[1] ?? "";
    return {
      storedValue: String(Number((Number(pctMatch[1]) / 100).toPrecision(15))),
      stylePatch: { numFmt: "percent", decimalPlaces: decPart.length }
    };
  }
  if (/^[+-]?\d+$/.test(trimmed)) {
    if (trimmed.replace(/^[+-]/, "").length > MAX_SAFE_NUMERIC_DIGITS) return { storedValue: `'${trimmed}` };
    if (/^[+-]?0\d+$/.test(trimmed)) return { storedValue: String(Number(trimmed)) };
  }
  return tryParseDateOrTimeInput(trimmed) ?? { storedValue: rawInput };
}
