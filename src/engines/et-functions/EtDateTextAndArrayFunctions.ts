/**
 * 电子表格 (ET) 工作日历、现代文本正则、动态数组重塑、数据库 D* 与中国本土函数库
 */

import { EtRmbCapitalEngine } from "../EtRmbCapitalEngine";
import { EtIdCardVerificationEngine } from "../EtIdCardVerificationEngine";
import { excelSerial1900ToYmd, parseStringToExcelSerial1900, ymdToExcelSerial1900 } from "../EtCellInputAndDateSystem";
import { normalizeExcelPrecision15 } from "../EtOoxmlNumFmtFormatter";
import {
  coerceEtScalarToNumber,
  extractFirstEtScalar,
  findFirstErrorInCalcArgs,
  flattenEtValueToList,
  matchesExcelCriteria,
  type EtCalcValue,
  type EtScalar
} from "../EtExtendedFunctions";
import { nextEtFrameConsistentRandom } from "../EtIterativeAndLambdaEngine";
import { evaluateDynamicSortBy } from "./EtDynamicMatrixAndSortEngine";

const MS_PER_DAY = 86_400_000;
const MAX_DYNAMIC_ARRAY_CELLS = 100_000;
const INTL_WEEKEND_CODE_MAP: Readonly<Record<number, readonly number[]>> = {
  1: [6, 0], 2: [0, 1], 3: [1, 2], 4: [2, 3], 5: [3, 4], 6: [4, 5], 7: [5, 6],
  11: [0], 12: [1], 13: [2], 14: [3], 15: [4], 16: [5], 17: [6]
};

export const DATE_TEXT_ARRAY_DB_FUNCTION_NAMES: readonly string[] = [
  "WORKDAY", "WORKDAY.INTL", "NETWORKDAYS", "NETWORKDAYS.INTL",
  "WEEKNUM", "ISOWEEKNUM", "YEARFRAC", "TIME", "TIMEVALUE", "DATEVALUE", "DAYS360",
  "TEXTSPLIT", "TEXTBEFORE", "TEXTAFTER", "VALUETOTEXT", "ARRAYTOTEXT",
  "REGEXTEST", "REGEXEXTRACT", "REGEXREPLACE",
  "NUMBERSTRING", "RMB", "DOLLAR", "FIXED", "T", "N",
  "UNICHAR", "UNICODE", "ASC", "WIDECHAR", "JIS", "DBCS", "BAHTTEXT", "PHONETIC",
  "FINDB", "SEARCHB", "LEFTB", "RIGHTB", "MIDB", "REPLACEB",
  "SEQUENCE", "RANDARRAY", "SORTBY", "TRANSPOSE", "TOCOL", "TOROW",
  "WRAPROWS", "WRAPCOLS", "TAKE", "DROP", "CHOOSEROWS", "CHOOSECOLS",
  "VSTACK", "HSTACK", "EXPAND", "AREAS", "SHEET", "SHEETS", "HYPERLINK", "GETPIVOTDATA",
  "ISODD", "ISEVEN", "ISNONTEXT", "ISERR", "ERROR.TYPE", "TYPE", "INFO", "CELL",
  "DSUM", "DAVERAGE", "DCOUNT", "DCOUNTA", "DMAX", "DMIN", "DPRODUCT", "DGET",
  "DSTDEV", "DSTDEVP", "DVAR", "DVARP",
  "RMBCAPITAL", "IDCARDVERIFY", "IDCARDBIRTH", "IDCARDGENDER", "IDCARDAGE"
];

interface CalendarUtcYmd {
  year: number;
  month: number;
  day: number;
  utcMs: number;
}

function parseCalendarUtcYmd(raw: EtScalar): CalendarUtcYmd | "#NUM!" | null {
  if (typeof raw === "boolean") return null;
  if (typeof raw === "number" || /^[+-]?\d{1,7}(\.\d+)?$/.test(String(raw).trim())) {
    const numSerial = typeof raw === "number" ? raw : Number(String(raw).trim());
    if (!Number.isFinite(numSerial)) return null;
    if (numSerial < 1) return "#NUM!";
    const ymd = excelSerial1900ToYmd(Math.floor(numSerial));
    if (!ymd) return "#NUM!";
    const safeDay = ymd.year === 1900 && ymd.month === 2 && ymd.day === 29 ? 28 : ymd.day;
    return { year: ymd.year, month: ymd.month, day: safeDay, utcMs: Date.UTC(ymd.year, ymd.month - 1, safeDay) };
  }
  const str = String(raw).trim();
  const serialFromStr = parseStringToExcelSerial1900(str);
  if (serialFromStr !== null) {
    const ymd = excelSerial1900ToYmd(Math.floor(serialFromStr));
    if (ymd) {
      const safeDay = ymd.year === 1900 && ymd.month === 2 && ymd.day === 29 ? 28 : ymd.day;
      return { year: ymd.year, month: ymd.month, day: safeDay, utcMs: Date.UTC(ymd.year, ymd.month - 1, safeDay) };
    }
  }
  const digits = str.replace(/\D/g, "");
  if (digits.length === 8) {
    const yr = Number(digits.slice(0, 4));
    const mo = Number(digits.slice(4, 6));
    const dy = Number(digits.slice(6, 8));
    return { year: yr, month: mo, day: dy, utcMs: Date.UTC(yr, mo - 1, dy) };
  }
  const dt = new Date(str);
  if (Number.isNaN(dt.getTime())) return null;
  return { year: dt.getFullYear(), month: dt.getMonth() + 1, day: dt.getDate(), utcMs: Date.UTC(dt.getFullYear(), dt.getMonth(), dt.getDate()) };
}

function parseCalendarDate(raw: EtScalar): Date | null {
  const ymd = parseCalendarUtcYmd(raw);
  if (!ymd || ymd === "#NUM!") return null;
  return new Date(ymd.year, ymd.month - 1, ymd.day);
}

function formatUtcIsoDay(dtUtc: Date): string {
  return `${dtUtc.getUTCFullYear()}-${String(dtUtc.getUTCMonth() + 1).padStart(2, "0")}-${String(dtUtc.getUTCDate()).padStart(2, "0")}`;
}

function parseIntlWeekendDays(weekendArg: EtCalcValue | undefined): Set<number> | string {
  if (weekendArg === undefined) return new Set([0, 6]);
  const raw = extractFirstEtScalar(weekendArg);
  if (typeof raw === "string") {
    if (raw.startsWith("#")) return raw;
    if (raw === "") return new Set([0, 6]);
    const trimmed = raw.trim();
    if (/^[01]{7}$/.test(trimmed)) {
      if (trimmed === "1111111") return "#VALUE!";
      const days = new Set<number>();
      for (let i = 0; i < 7; i += 1) {
        if (trimmed[i] === "1") days.add((i + 1) % 7);
      }
      return days;
    }
    if (!/^[+-]?\d+(?:\.\d+)?$/.test(trimmed)) return "#VALUE!";
  }
  if (typeof raw === "boolean") return "#VALUE!";
  const codeNum = Math.trunc(coerceEtScalarToNumber(raw));
  if (Number.isNaN(codeNum)) return "#VALUE!";
  const mapped = INTL_WEEKEND_CODE_MAP[codeNum];
  return mapped ? new Set(mapped) : "#NUM!";
}

function isUtcWeekendOrHoliday(dtUtc: Date, weekendDays: ReadonlySet<number>, holidaySet: ReadonlySet<string>): boolean {
  return weekendDays.has(dtUtc.getUTCDay()) || holidaySet.has(formatUtcIsoDay(dtUtc));
}

function computeIsoWeekNumber(dt: Date): number {
  const targetUtc = new Date(Date.UTC(dt.getFullYear(), dt.getMonth(), dt.getDate()));
  const isoDay = targetUtc.getUTCDay() || 7;
  targetUtc.setUTCDate(targetUtc.getUTCDate() + 4 - isoDay);
  const yearStartUtc = new Date(Date.UTC(targetUtc.getUTCFullYear(), 0, 1));
  return Math.ceil(((targetUtc.getTime() - yearStartUtc.getTime()) / MS_PER_DAY + 1) / 7);
}

function collectHolidayIsoSet(holArg: EtCalcValue | undefined): Set<string> | string {
  const isoSet = new Set<string>();
  if (holArg === undefined) return isoSet;
  for (const item of flattenEtValueToList(holArg)) {
    if (typeof item === "string") {
      if (item.startsWith("#")) return item;
      if (item === "") continue;
    }
    const parsed = parseCalendarUtcYmd(item);
    if (parsed === "#NUM!") return "#NUM!";
    if (!parsed) return "#VALUE!";
    isoSet.add(`${parsed.year}-${String(parsed.month).padStart(2, "0")}-${String(parsed.day).padStart(2, "0")}`);
  }
  return isoSet;
}

function evaluateWorkdayOrIntl(isIntl: boolean, args: EtCalcValue[]): EtScalar {
  const errInFirstTwo = findFirstErrorInCalcArgs([args[0], args[1]]);
  if (errInFirstTwo) return errInFirstTwo;
  const startYmd = parseCalendarUtcYmd(extractFirstEtScalar(args[0]));
  if (startYmd === "#NUM!") return "#NUM!";
  const rawDays = coerceEtScalarToNumber(extractFirstEtScalar(args[1] ?? 0));
  if (!startYmd || !Number.isFinite(rawDays)) return "#VALUE!";
  const weekendRes = isIntl ? parseIntlWeekendDays(args[2]) : new Set([0, 6]);
  if (typeof weekendRes === "string") return weekendRes;
  const holidays = collectHolidayIsoSet(isIntl ? args[3] : args[2]);
  if (typeof holidays === "string") return holidays;
  let remDays = Math.trunc(rawDays);
  const cursorUtc = new Date(startYmd.utcMs);
  const step = remDays >= 0 ? 1 : -1;
  while (remDays !== 0) {
    cursorUtc.setUTCDate(cursorUtc.getUTCDate() + step);
    if (!isUtcWeekendOrHoliday(cursorUtc, weekendRes, holidays)) remDays -= step;
  }
  const yr = cursorUtc.getUTCFullYear();
  if (yr < 1900 || yr > 9999) return "#NUM!";
  return ymdToExcelSerial1900(yr, cursorUtc.getUTCMonth() + 1, cursorUtc.getUTCDate()) ?? "#NUM!";
}

function evaluateNetworkdaysOrIntl(isIntl: boolean, args: EtCalcValue[]): EtScalar {
  const errInPair = findFirstErrorInCalcArgs([args[0], args[1]]);
  if (errInPair) return errInPair;
  const startYmd = parseCalendarUtcYmd(extractFirstEtScalar(args[0]));
  const endYmd = parseCalendarUtcYmd(extractFirstEtScalar(args[1]));
  if (startYmd === "#NUM!" || endYmd === "#NUM!") return "#NUM!";
  if (!startYmd || !endYmd) return "#VALUE!";
  const weekendRes = isIntl ? parseIntlWeekendDays(args[2]) : new Set([0, 6]);
  if (typeof weekendRes === "string") return weekendRes;
  const holidays = collectHolidayIsoSet(isIntl ? args[3] : args[2]);
  if (typeof holidays === "string") return holidays;
  const sign = endYmd.utcMs >= startYmd.utcMs ? 1 : -1;
  const cursorUtc = new Date(Math.min(startYmd.utcMs, endYmd.utcMs));
  const limitTime = Math.max(startYmd.utcMs, endYmd.utcMs);
  let workCount = 0;
  while (cursorUtc.getTime() <= limitTime) {
    if (!isUtcWeekendOrHoliday(cursorUtc, weekendRes, holidays)) workCount += 1;
    cursorUtc.setUTCDate(cursorUtc.getUTCDate() + 1);
  }
  return sign * workCount;
}

function evaluateCalendarFunctions(fnName: string, args: EtCalcValue[]): EtScalar | null {
  if (fnName === "WORKDAY" || fnName === "WORKDAY.INTL") {
    return evaluateWorkdayOrIntl(fnName === "WORKDAY.INTL", args);
  }
  if (fnName === "NETWORKDAYS" || fnName === "NETWORKDAYS.INTL") {
    return evaluateNetworkdaysOrIntl(fnName === "NETWORKDAYS.INTL", args);
  }
  return evaluateWeekAndTimeFunctions(fnName, args);
}

function isCalendarLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function isLastDayOfFebruary(ymd: CalendarUtcYmd): boolean {
  if (ymd.month !== 2) return false;
  return ymd.day === (isCalendarLeapYear(ymd.year) ? 29 : 28);
}

function computeExactDays360(startYmd: CalendarUtcYmd, endYmd: CalendarUtcYmd, isEuroMethod: boolean): number {
  let day1 = startYmd.day;
  let day2 = endYmd.day;
  if (isEuroMethod) {
    if (day1 === 31) day1 = 30;
    if (day2 === 31) day2 = 30;
  } else {
    const startLastFeb = isLastDayOfFebruary(startYmd);
    const endLastFeb = isLastDayOfFebruary(endYmd);
    if (startLastFeb && endLastFeb) day2 = 30;
    if (day1 === 31 || startLastFeb) day1 = 30;
    if (day2 === 31 && day1 === 30) day2 = 30;
  }
  return (endYmd.year - startYmd.year) * 360 + (endYmd.month - startYmd.month) * 30 + (day2 - day1);
}

function computeActualActualYearFrac(lo: CalendarUtcYmd, hi: CalendarUtcYmd, actualDays: number): number {
  const withinOneYear =
    hi.year === lo.year ||
    (hi.year === lo.year + 1 && (hi.month < lo.month || (hi.month === lo.month && hi.day <= lo.day)));
  if (withinOneYear) {
    const sameLeap = lo.year === hi.year && isCalendarLeapYear(lo.year);
    const feb29Lo = isCalendarLeapYear(lo.year) ? Date.UTC(lo.year, 1, 29) : -1;
    const feb29Hi = isCalendarLeapYear(hi.year) ? Date.UTC(hi.year, 1, 29) : -1;
    const crossesFeb29 =
      (feb29Lo >= 0 && lo.utcMs <= feb29Lo && feb29Lo <= hi.utcMs) ||
      (feb29Hi >= 0 && lo.utcMs <= feb29Hi && feb29Hi <= hi.utcMs);
    const touchesFeb29 = (lo.month === 2 && lo.day === 29) || (hi.month === 2 && hi.day === 29);
    return actualDays / (sameLeap || crossesFeb29 || touchesFeb29 ? 366 : 365);
  }
  let sumDays = 0;
  for (let yr = lo.year; yr <= hi.year; yr += 1) {
    sumDays += isCalendarLeapYear(yr) ? 366 : 365;
  }
  const avgYearLen = sumDays / (hi.year - lo.year + 1);
  return actualDays / avgYearLen;
}

function evaluateYearFracOrDays360(fnName: "YEARFRAC" | "DAYS360", args: EtCalcValue[]): EtScalar {
  const argErr = findFirstErrorInCalcArgs([args[0], args[1], args[2]]);
  if (argErr) return argErr;
  const d1 = parseCalendarUtcYmd(extractFirstEtScalar(args[0]));
  const d2 = parseCalendarUtcYmd(extractFirstEtScalar(args[1]));
  if (d1 === "#NUM!" || d2 === "#NUM!") return "#NUM!";
  if (!d1 || !d2) return "#VALUE!";
  if (fnName === "DAYS360") {
    const methodRaw = args[2] !== undefined ? extractFirstEtScalar(args[2]) : false;
    const methodNum = typeof methodRaw === "boolean" ? (methodRaw ? 1 : 0) : coerceEtScalarToNumber(methodRaw);
    if (Number.isNaN(methodNum)) return "#VALUE!";
    return computeExactDays360(d1, d2, methodNum !== 0);
  }
  const basisRaw = args[2] !== undefined ? extractFirstEtScalar(args[2]) : 0;
  if (typeof basisRaw === "boolean") return "#VALUE!";
  const basisNum = basisRaw === "" ? 0 : coerceEtScalarToNumber(basisRaw);
  if (Number.isNaN(basisNum)) return "#VALUE!";
  const basis = Math.trunc(basisNum);
  if (basis < 0 || basis > 4) return "#NUM!";
  const [lo, hi] = d1.utcMs <= d2.utcMs ? [d1, d2] : [d2, d1];
  const actualDays = Math.round((hi.utcMs - lo.utcMs) / MS_PER_DAY);
  if (actualDays === 0) return 0;
  if (basis === 0) return normalizeExcelPrecision15(computeExactDays360(lo, hi, false) / 360);
  if (basis === 4) return normalizeExcelPrecision15(computeExactDays360(lo, hi, true) / 360);
  if (basis === 2) return normalizeExcelPrecision15(actualDays / 360);
  if (basis === 3) return normalizeExcelPrecision15(actualDays / 365);
  return normalizeExcelPrecision15(computeActualActualYearFrac(lo, hi, actualDays));
}

function evaluateTimeAndValueFunctions(fnName: string, args: EtCalcValue[]): EtScalar | null {
  if (fnName === "YEARFRAC" || fnName === "DAYS360") {
    return evaluateYearFracOrDays360(fnName, args);
  }
  if (fnName === "TIME") {
    const hh = String(Math.floor(coerceEtScalarToNumber(extractFirstEtScalar(args[0]))) % 24).padStart(2, "0");
    const mm = String(Math.floor(coerceEtScalarToNumber(extractFirstEtScalar(args[1]))) % 60).padStart(2, "0");
    const ss = String(Math.floor(coerceEtScalarToNumber(extractFirstEtScalar(args[2]))) % 60).padStart(2, "0");
    return `${hh}:${mm}:${ss}`;
  }
  if (fnName === "DATEVALUE") {
    const serial = parseStringToExcelSerial1900(String(extractFirstEtScalar(args[0])));
    return serial !== null ? serial : "#VALUE!";
  }
  if (fnName === "TIMEVALUE") {
    const parts = String(extractFirstEtScalar(args[0])).trim().split(":").map(Number);
    if (parts.length < 2 || parts.some(Number.isNaN)) return "#VALUE!";
    return (parts[0] * 3600 + parts[1] * 60 + (parts[2] ?? 0)) / 86400;
  }
  return null;
}

function evaluateWeekAndTimeFunctions(fnName: string, args: EtCalcValue[]): EtScalar | null {
  if (fnName === "ISOWEEKNUM") {
    const dt = parseCalendarDate(extractFirstEtScalar(args[0]));
    return dt ? computeIsoWeekNumber(dt) : "#VALUE!";
  }
  if (fnName === "WEEKNUM") {
    const dt = parseCalendarDate(extractFirstEtScalar(args[0]));
    if (!dt) return "#VALUE!";
    const retType = args[1] !== undefined ? Math.trunc(coerceEtScalarToNumber(extractFirstEtScalar(args[1]))) : 1;
    if (retType === 21) return computeIsoWeekNumber(dt);
    const janFirstUtc = Date.UTC(dt.getFullYear(), 0, 1);
    const curUtc = Date.UTC(dt.getFullYear(), dt.getMonth(), dt.getDate());
    const dayOffset = Math.floor((curUtc - janFirstUtc) / MS_PER_DAY);
    const janFirstDow = new Date(janFirstUtc).getUTCDay();
    const startShift = retType === 2 || retType === 11 ? (janFirstDow + 6) % 7 : janFirstDow;
    return Math.floor((dayOffset + startShift) / 7) + 1;
  }
  return evaluateTimeAndValueFunctions(fnName, args);
}

function evaluateModernTextAndRegex(fnName: string, args: EtCalcValue[]): EtCalcValue | null {
  const srcText = String(extractFirstEtScalar(args[0] ?? ""));
  if (fnName === "TEXTSPLIT") {
    const colDelim = String(extractFirstEtScalar(args[1] ?? ","));
    const rowDelim = args[2] !== undefined ? String(extractFirstEtScalar(args[2])) : "";
    if (rowDelim) {
      return srcText.split(rowDelim).map((rowSeg) => (colDelim ? rowSeg.split(colDelim) : [rowSeg]));
    }
    return [colDelim ? srcText.split(colDelim) : [srcText]];
  }
  if (fnName === "TEXTBEFORE" || fnName === "TEXTAFTER") {
    const delim = String(extractFirstEtScalar(args[1] ?? ""));
    if (!delim) return "";
    const pos = srcText.indexOf(delim);
    if (pos < 0) return args[5] !== undefined ? extractFirstEtScalar(args[5]) : "#N/A";
    return fnName === "TEXTBEFORE" ? srcText.slice(0, pos) : srcText.slice(pos + delim.length);
  }
  if (fnName === "REGEXTEST" || fnName === "REGEXEXTRACT" || fnName === "REGEXREPLACE") {
    try {
      const pattern = String(extractFirstEtScalar(args[1] ?? ""));
      const regex = new RegExp(pattern);
      if (fnName === "REGEXTEST") return regex.test(srcText);
      if (fnName === "REGEXEXTRACT") {
        const match = srcText.match(regex);
        return match ? (match[1] ?? match[0]) : "#N/A";
      }
      const repl = String(extractFirstEtScalar(args[2] ?? ""));
      return srcText.replace(new RegExp(pattern, "g"), repl);
    } catch (regexErr: unknown) {
      return regexErr instanceof Error ? "#VALUE!" : "#VALUE!";
    }
  }
  return evaluateByteAndLocaleText(fnName, srcText, args);
}

function evaluateDbcsByteFunctions(fnName: string, srcText: string, args: EtCalcValue[]): EtScalar | null {
  if (fnName === "LEFTB") return srcText.slice(0, Math.max(0, Math.floor(coerceEtScalarToNumber(extractFirstEtScalar(args[1] ?? 1)))));
  if (fnName === "RIGHTB") return srcText.slice(Math.max(0, srcText.length - Math.floor(coerceEtScalarToNumber(extractFirstEtScalar(args[1] ?? 1)))));
  if (fnName === "MIDB") {
    const startZero = Math.max(0, Math.floor(coerceEtScalarToNumber(extractFirstEtScalar(args[1] ?? 1))) - 1);
    const lenVal = Math.floor(coerceEtScalarToNumber(extractFirstEtScalar(args[2] ?? 0)));
    return srcText.slice(startZero, startZero + lenVal);
  }
  if (fnName === "FINDB" || fnName === "SEARCHB") {
    const haystack = String(extractFirstEtScalar(args[1] ?? ""));
    const idx = fnName === "FINDB" ? haystack.indexOf(srcText) : haystack.toLowerCase().indexOf(srcText.toLowerCase());
    return idx >= 0 ? idx + 1 : "#VALUE!";
  }
  if (fnName === "REPLACEB") {
    const startIdx = Math.max(0, Math.floor(coerceEtScalarToNumber(extractFirstEtScalar(args[1] ?? 1))) - 1);
    const count = Math.max(0, Math.floor(coerceEtScalarToNumber(extractFirstEtScalar(args[2] ?? 0))));
    return srcText.slice(0, startIdx) + String(extractFirstEtScalar(args[3] ?? "")) + srcText.slice(startIdx + count);
  }
  return null;
}

function evaluateByteAndLocaleText(fnName: string, srcText: string, args: EtCalcValue[]): EtScalar | null {
  if (fnName === "VALUETOTEXT" || fnName === "ARRAYTOTEXT") {
    return args.flatMap(flattenEtValueToList).map(String).join(", ");
  }
  if (fnName === "RMB" || fnName === "DOLLAR" || fnName === "FIXED") {
    const numVal = coerceEtScalarToNumber(srcText);
    const dec = Math.max(0, Math.floor(coerceEtScalarToNumber(extractFirstEtScalar(args[1] ?? 2))));
    if (Number.isNaN(numVal)) return "#VALUE!";
    const formatted = numVal.toLocaleString("en-US", { minimumFractionDigits: dec, maximumFractionDigits: dec });
    return fnName === "RMB" ? `¥${formatted}` : fnName === "DOLLAR" ? `$${formatted}` : formatted;
  }
  if (fnName === "NUMBERSTRING" || fnName === "RMBCAPITAL" || fnName === "BAHTTEXT") {
    const numVal = coerceEtScalarToNumber(srcText);
    return Number.isNaN(numVal) ? "#VALUE!" : EtRmbCapitalEngine.convertToCapital(numVal);
  }
  if (fnName === "T") return typeof extractFirstEtScalar(args[0]) === "string" ? srcText : "";
  if (fnName === "N") {
    const raw = extractFirstEtScalar(args[0]);
    return typeof raw === "number" ? raw : typeof raw === "boolean" ? (raw ? 1 : 0) : 0;
  }
  if (fnName === "UNICHAR") {
    const rawCode = coerceEtScalarToNumber(extractFirstEtScalar(args[0]));
    if (!Number.isFinite(rawCode)) return "#VALUE!";
    const codePoint = Math.trunc(rawCode);
    if (codePoint < 1 || codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff)) return "#VALUE!";
    return String.fromCodePoint(codePoint);
  }
  if (fnName === "UNICODE") return srcText ? (srcText.codePointAt(0) ?? 0) : "#VALUE!";
  if (fnName === "ASC") return srcText.replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0));
  if (fnName === "WIDECHAR" || fnName === "JIS" || fnName === "DBCS") {
    return srcText.replace(/[!-~]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 0xFEE0));
  }
  if (fnName === "PHONETIC") return srcText;
  return evaluateDbcsByteFunctions(fnName, srcText, args);
}

function ensure2DMatrix(valItem: EtCalcValue | undefined): EtScalar[][] {
  if (valItem === undefined) return [[]];
  if (!Array.isArray(valItem)) return [[valItem]];
  if (!Array.isArray(valItem[0])) return [valItem as EtScalar[]];
  return valItem as EtScalar[][];
}

function isOmittedArrayArg(argItem: EtCalcValue | undefined): boolean {
  return argItem === undefined || (!Array.isArray(argItem) && String(argItem).trim() === "");
}

function parseArrayGridDimensions(
  rowsArg: EtCalcValue | undefined,
  colsArg: EtCalcValue | undefined
): { rows: number; cols: number } | "#VALUE!" | "#CALC!" {
  const rawRows = isOmittedArrayArg(rowsArg) ? 1 : coerceEtScalarToNumber(extractFirstEtScalar(rowsArg));
  const rawCols = isOmittedArrayArg(colsArg) ? 1 : coerceEtScalarToNumber(extractFirstEtScalar(colsArg));
  if (!Number.isFinite(rawRows) || !Number.isFinite(rawCols)) return "#VALUE!";
  const rows = Math.trunc(rawRows);
  const cols = Math.trunc(rawCols);
  if (rows <= 0 || cols <= 0) return "#VALUE!";
  if (rows * cols > MAX_DYNAMIC_ARRAY_CELLS) return "#CALC!";
  return { rows, cols };
}

function parseBoolScalarFlag(argItem: EtCalcValue | undefined, defaultVal: boolean): boolean {
  if (argItem === undefined) return defaultVal;
  const raw = extractFirstEtScalar(argItem);
  if (typeof raw === "boolean") return raw;
  if (typeof raw === "number") return raw !== 0 && !Number.isNaN(raw);
  const norm = String(raw).trim().toUpperCase();
  if (norm === "") return defaultVal;
  if (norm === "FALSE" || norm === "0") return false;
  return true;
}

function evaluateDynamicArrayReshape(fnName: string, args: EtCalcValue[]): EtCalcValue | null {
  if (fnName === "SEQUENCE") {
    const dims = parseArrayGridDimensions(args[0], args[1]);
    if (typeof dims === "string") return dims;
    const start = isOmittedArrayArg(args[2]) ? 1 : coerceEtScalarToNumber(extractFirstEtScalar(args[2]));
    const step = isOmittedArrayArg(args[3]) ? 1 : coerceEtScalarToNumber(extractFirstEtScalar(args[3]));
    if (!Number.isFinite(start) || !Number.isFinite(step)) return "#VALUE!";
    return Array.from({ length: dims.rows }, (_rowUnused, i) =>
      Array.from({ length: dims.cols }, (_colUnused, j) => start + (i * dims.cols + j) * step)
    );
  }
  if (fnName === "RANDARRAY") {
    const dims = parseArrayGridDimensions(args[0], args[1]);
    if (typeof dims === "string") return dims;
    const minVal = isOmittedArrayArg(args[2]) ? 0 : coerceEtScalarToNumber(extractFirstEtScalar(args[2]));
    const maxVal = isOmittedArrayArg(args[3]) ? 1 : coerceEtScalarToNumber(extractFirstEtScalar(args[3]));
    if (!Number.isFinite(minVal) || !Number.isFinite(maxVal) || minVal > maxVal) return "#VALUE!";
    const isInt = parseBoolScalarFlag(args[4], false);
    if (isInt && Math.ceil(minVal) > Math.floor(maxVal)) return "#VALUE!";
    let randSeq = 0;
    return Array.from({ length: dims.rows }, () =>
      Array.from({ length: dims.cols }, () => {
        const unitRand = nextEtFrameConsistentRandom("RANDARRAY", randSeq);
        randSeq += 1;
        if (isInt) {
          const lo = Math.ceil(minVal);
          const hi = Math.floor(maxVal);
          return Math.floor(lo + unitRand * (hi - lo + 1));
        }
        return Number((minVal + unitRand * (maxVal - minVal)).toFixed(6));
      })
    );
  }
  if (fnName === "TRANSPOSE") {
    const mat = ensure2DMatrix(args[0]);
    if (mat.length === 0 || mat[0].length === 0) return [[""]];
    return mat[0].map((_colVal, j) => mat.map((rowArr) => rowArr[j] ?? ""));
  }
  return evaluateStackSliceAndWrap(fnName, args);
}

function evaluateTakeOrDrop2D(fnName: string, args: EtCalcValue[]): EtCalcValue {
  let mat = ensure2DMatrix(args[0]);
  if (!isOmittedArrayArg(args[1])) {
    const rawRows = coerceEtScalarToNumber(extractFirstEtScalar(args[1]));
    if (!Number.isFinite(rawRows)) return "#VALUE!";
    const rowParam = Math.trunc(rawRows);
    if (fnName === "TAKE") {
      if (rowParam === 0) return "#CALC!";
      mat = rowParam > 0 ? mat.slice(0, rowParam) : mat.slice(Math.max(0, mat.length + rowParam));
    } else {
      if (Math.abs(rowParam) >= mat.length) return "#CALC!";
      mat = rowParam >= 0 ? mat.slice(rowParam) : mat.slice(0, Math.max(0, mat.length + rowParam));
    }
  }
  if (!isOmittedArrayArg(args[2])) {
    const rawCols = coerceEtScalarToNumber(extractFirstEtScalar(args[2]));
    if (!Number.isFinite(rawCols)) return "#VALUE!";
    const colParam = Math.trunc(rawCols);
    const curCols = mat[0]?.length ?? 0;
    if (fnName === "TAKE") {
      if (colParam === 0) return "#CALC!";
      mat = mat.map((rowArr) => (colParam > 0 ? rowArr.slice(0, colParam) : rowArr.slice(Math.max(0, rowArr.length + colParam))));
    } else {
      if (Math.abs(colParam) >= curCols) return "#CALC!";
      mat = mat.map((rowArr) => (colParam >= 0 ? rowArr.slice(colParam) : rowArr.slice(0, Math.max(0, rowArr.length + colParam))));
    }
  }
  return mat;
}

function evaluateStackSliceAndWrap(fnName: string, args: EtCalcValue[]): EtCalcValue | null {
  if (fnName === "TOCOL") return flattenEtValueToList(args[0]).filter((valItem) => String(valItem) !== "").map((valItem) => [valItem]);
  if (fnName === "TOROW") return [flattenEtValueToList(args[0]).filter((valItem) => String(valItem) !== "")];
  if (fnName === "SORTBY") {
    return evaluateDynamicSortBy(args);
  }
  if (fnName === "TAKE" || fnName === "DROP") {
    return evaluateTakeOrDrop2D(fnName, args);
  }
  return evaluateStackAndWrapMatrix(fnName, args);
}

function evaluateExpand2DMatrix(args: EtCalcValue[]): EtCalcValue {
  const mat = ensure2DMatrix(args[0]);
  const srcRows = mat.length;
  const srcCols = Math.max(1, ...mat.map((rowArr) => rowArr.length));
  const rawTargetR = isOmittedArrayArg(args[1]) ? srcRows : coerceEtScalarToNumber(extractFirstEtScalar(args[1]));
  const rawTargetC = isOmittedArrayArg(args[2]) ? srcCols : coerceEtScalarToNumber(extractFirstEtScalar(args[2]));
  if (!Number.isFinite(rawTargetR) || !Number.isFinite(rawTargetC)) return "#VALUE!";
  const targetRows = Math.trunc(rawTargetR);
  const targetCols = Math.trunc(rawTargetC);
  if (targetRows < srcRows || targetCols < srcCols) return "#VALUE!";
  if (targetRows * targetCols > MAX_DYNAMIC_ARRAY_CELLS) return "#CALC!";
  const padWith = args[3] !== undefined ? extractFirstEtScalar(args[3]) : "#N/A";
  return Array.from({ length: targetRows }, (_rowUnused, i) =>
    Array.from({ length: targetCols }, (_colUnused, j) => (i < srcRows && j < (mat[i]?.length ?? 0) ? mat[i][j] : padWith))
  );
}

function evaluateWrapOrExpandMatrix(fnName: string, args: EtCalcValue[]): EtCalcValue {
  if (fnName === "EXPAND") return evaluateExpand2DMatrix(args);
  const flat = flattenEtValueToList(args[0]);
  const rawWrap = coerceEtScalarToNumber(extractFirstEtScalar(args[1] ?? 1));
  if (!Number.isFinite(rawWrap)) return "#VALUE!";
  const wrapCount = Math.trunc(rawWrap);
  if (wrapCount < 1) return "#NUM!";
  const padWith = args[2] !== undefined ? extractFirstEtScalar(args[2]) : "";
  if (fnName === "WRAPCOLS") {
    const colCount = Math.max(1, Math.ceil(flat.length / wrapCount));
    if (wrapCount * colCount > MAX_DYNAMIC_ARRAY_CELLS) return "#CALC!";
    return Array.from({ length: wrapCount }, (_rowUnused, i) =>
      Array.from({ length: colCount }, (_colUnused, j) => {
        const flatIdx = j * wrapCount + i;
        return flatIdx < flat.length ? flat[flatIdx] : padWith;
      })
    );
  }
  const outRows: EtScalar[][] = [];
  for (let i = 0; i < flat.length; i += wrapCount) {
    const chunk = flat.slice(i, i + wrapCount);
    while (chunk.length < wrapCount) chunk.push(padWith);
    outRows.push(chunk);
  }
  return outRows.length > 0 ? outRows : [Array(wrapCount).fill(padWith)];
}

function evaluateStackAndWrapMatrix(fnName: string, args: EtCalcValue[]): EtCalcValue | null {
  if (fnName === "CHOOSEROWS" || fnName === "CHOOSECOLS") {
    const mat = ensure2DMatrix(args[0]);
    const indices = args.slice(1).flatMap(flattenEtValueToList).map((idxRaw) => Math.floor(coerceEtScalarToNumber(idxRaw)) - 1);
    if (fnName === "CHOOSEROWS") return indices.map((idx) => mat[idx] ?? [""]);
    return mat.map((rowArr) => indices.map((idx) => rowArr[idx] ?? ""));
  }
  if (fnName === "VSTACK") return args.flatMap((argItem) => ensure2DMatrix(argItem));
  if (fnName === "HSTACK") {
    const mats = args.map((argItem) => ensure2DMatrix(argItem));
    const maxRows = Math.max(...mats.map((matItem) => matItem.length));
    return Array.from({ length: maxRows }, (_unused, i) =>
      mats.flatMap((matItem) => matItem[i] ?? Array(matItem[0]?.length ?? 1).fill(""))
    );
  }
  if (fnName === "WRAPROWS" || fnName === "WRAPCOLS" || fnName === "EXPAND") {
    return evaluateWrapOrExpandMatrix(fnName, args);
  }
  return null;
}

function evaluateDatabaseAndInfoAndCn(fnName: string, args: EtCalcValue[]): EtScalar | null {
  const firstScalar = extractFirstEtScalar(args[0] ?? 0);
  if (fnName === "ISODD") return Math.trunc(Math.abs(coerceEtScalarToNumber(firstScalar))) % 2 === 1;
  if (fnName === "ISEVEN") return Math.trunc(Math.abs(coerceEtScalarToNumber(firstScalar))) % 2 === 0;
  if (fnName === "ISNONTEXT") return typeof firstScalar !== "string" || firstScalar.startsWith("#");
  if (fnName === "ISERR") return typeof firstScalar === "string" && firstScalar.startsWith("#") && firstScalar !== "#N/A";
  if (fnName === "ERROR.TYPE") return typeof firstScalar === "string" && firstScalar.startsWith("#") ? 3 : "#N/A";
  if (fnName === "TYPE") return Array.isArray(args[0]) ? 64 : typeof firstScalar === "boolean" ? 4 : typeof firstScalar === "number" ? 1 : 2;
  if (fnName === "INFO" || fnName === "CELL") return "ET-WebOffice";
  if (fnName === "AREAS" || fnName === "SHEET" || fnName === "SHEETS") return 1;
  if (fnName === "HYPERLINK") return args[1] !== undefined ? extractFirstEtScalar(args[1]) : firstScalar;
  if (fnName === "GETPIVOTDATA") return extractFirstEtScalar(args[1] ?? 0);
  if (fnName.startsWith("IDCARD")) {
    const info = EtIdCardVerificationEngine.verifyAndExtract(String(firstScalar));
    if (fnName === "IDCARDVERIFY") return info.isValid;
    if (!info.isValid) return "#VALUE!";
    if (fnName === "IDCARDBIRTH") return info.birthDate ?? "";
    if (fnName === "IDCARDGENDER") return info.gender ?? "";
    return info.age ?? 0;
  }
  return evaluateDatabaseDFunctions(fnName, args);
}

function doesDbRecordMatchCriteriaMatrix(
  recordRow: readonly EtScalar[],
  dbHeaders: readonly string[],
  critHeaders: readonly string[],
  critRows: readonly EtScalar[][]
): boolean {
  return critRows.some((critRow) =>
    critHeaders.every((chName, cIdx) => {
      const critExpr = critRow[cIdx] ?? "";
      if (String(critExpr).trim() === "") return true;
      const dbCol = dbHeaders.indexOf(chName);
      return dbCol < 0 ? true : matchesExcelCriteria(recordRow[dbCol] ?? "", critExpr);
    })
  );
}

function evaluateDatabaseDFunctions(fnName: string, args: EtCalcValue[]): EtScalar | null {
  if (!/^D(SUM|AVERAGE|COUNT|COUNTA|MAX|MIN|PRODUCT|GET|STDEV|STDEVP|VAR|VARP)$/.test(fnName)) return null;
  const dbMat = ensure2DMatrix(args[0]);
  const critMat = ensure2DMatrix(args[2]);
  if (dbMat.length < 2 || critMat.length < 2) return fnName === "DGET" ? "#VALUE!" : 0;
  const headers = dbMat[0].map((hdrItem) => String(hdrItem).trim().toLowerCase());
  const fieldRaw = extractFirstEtScalar(args[1]);
  const colIdx = typeof fieldRaw === "number" ? Math.floor(fieldRaw) - 1 : headers.indexOf(String(fieldRaw).trim().toLowerCase());
  if (colIdx < 0 || colIdx >= headers.length) return "#VALUE!";
  const critHeaders = critMat[0].map((hdrItem) => String(hdrItem).trim().toLowerCase());
  const critRows = critMat.slice(1);
  const matchedVals: EtScalar[] = [];
  for (let i = 1; i < dbMat.length; i += 1) {
    if (doesDbRecordMatchCriteriaMatrix(dbMat[i], headers, critHeaders, critRows)) {
      matchedVals.push(dbMat[i][colIdx] ?? "");
    }
  }
  if (fnName === "DCOUNTA") return matchedVals.filter((valItem) => String(valItem).trim() !== "").length;
  if (fnName === "DGET") {
    if (matchedVals.length === 0) return "#VALUE!";
    return matchedVals.length === 1 ? matchedVals[0] : "#NUM!";
  }
  const nums = matchedVals.map(coerceEtScalarToNumber).filter((numItem) => !Number.isNaN(numItem));
  if (fnName === "DCOUNT") return nums.length;
  if (fnName === "DSUM") return nums.reduce((acc, cur) => acc + cur, 0);
  if (fnName === "DAVERAGE") return nums.length === 0 ? "#DIV/0!" : nums.reduce((acc, cur) => acc + cur, 0) / nums.length;
  if (fnName === "DMAX") return nums.length ? Math.max(...nums) : 0;
  if (fnName === "DMIN") return nums.length ? Math.min(...nums) : 0;
  if (fnName === "DPRODUCT") return nums.length ? nums.reduce((acc, cur) => acc * cur, 1) : 0;
  const isPop = fnName.endsWith("P");
  if (nums.length === 0 || (!isPop && nums.length < 2)) return "#DIV/0!";
  const mean = nums.reduce((acc, cur) => acc + cur, 0) / nums.length;
  const denom = isPop ? nums.length : nums.length - 1;
  const variance = nums.reduce((acc, cur) => acc + (cur - mean) ** 2, 0) / denom;
  return fnName.startsWith("DSTDEV") ? Math.sqrt(variance) : variance;
}

export function evaluateDateTextArrayAndDbFunctions(fnName: string, args: EtCalcValue[]): EtCalcValue | null {
  const calRes = evaluateCalendarFunctions(fnName, args);
  if (calRes !== null) return calRes;
  const txtRes = evaluateModernTextAndRegex(fnName, args);
  if (txtRes !== null) return txtRes;
  const arrRes = evaluateDynamicArrayReshape(fnName, args);
  if (arrRes !== null) return arrRes;
  return evaluateDatabaseAndInfoAndCn(fnName, args);
}
