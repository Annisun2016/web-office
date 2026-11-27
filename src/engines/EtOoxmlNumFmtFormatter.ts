/**
 * 电子表格 (ET) OOXML 数字/日期/时间四段式格式码 (numFmt) 与 15 位有效数字精度引擎
 * 对齐原版 etcore 精度归一化、1900/1904 日期时间序列号解算与自定义格式码渲染
 */

import { excelSerial1900ToYmd } from "./EtCellInputAndDateSystem";

const SECONDS_PER_DAY = 86_400;
const DAYS_OFFSET_1904_TO_1900 = 1_462;
const SIGNIFICANT_DIGITS_LIMIT = 15;

export interface ExcelDateTimeParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  subSecondFraction: number;
  totalHours: number;
  totalMinutes: number;
  totalSeconds: number;
  dayOfWeek: number;
}

export function convertDate1904SerialTo1900(serial1904: number): number {
  return serial1904 + DAYS_OFFSET_1904_TO_1900;
}

export function normalizeExcelPrecision15(num: number): number {
  if (!Number.isFinite(num) || num === 0) return num === 0 ? 0 : num;
  return Number(num.toPrecision(SIGNIFICANT_DIGITS_LIMIT));
}

function roundToDecimalPower(val: number, decimalPlaces: number): number {
  if (!Number.isFinite(val) || val === 0) return 0;
  if (decimalPlaces >= -100 && decimalPlaces <= 100) {
    const sign = val < 0 ? -1 : 1;
    const [mantissa, expPart] = Math.abs(val).toExponential(14).split("e");
    const shifted = Number(`${mantissa}e${Number.parseInt(expPart, 10) + decimalPlaces}`);
    const roundedInt = Math.round(shifted);
    if (roundedInt === 0) return 0;
    const [rMantissa, rExp] = roundedInt.toExponential(14).split("e");
    return sign * Number(`${rMantissa}e${Number.parseInt(rExp, 10) - decimalPlaces}`);
  }
  return normalizeExcelPrecision15(val);
}

/** 对齐原版加减法抵消消噪与 snap-to-zero：解决 0.1+0.2=0.3、1.33-1.325=0.005 与 15 位大整数减法 */
export function addSubWithExcelPrecision15(left: number, right: number, isSubtract: boolean): number {
  const rhs = isSubtract ? -right : right;
  const rawSum = left + rhs;
  if (!Number.isFinite(rawSum) || rawSum === 0) return rawSum === 0 ? 0 : rawSum;
  if (Number.isSafeInteger(left) && Number.isSafeInteger(rhs)) {
    return normalizeExcelPrecision15(rawSum);
  }
  if (left !== 0 && rhs !== 0 && (left > 0) !== (rhs > 0)) {
    const maxAbs = Math.max(Math.abs(left), Math.abs(rhs));
    const minAbs = Math.min(Math.abs(left), Math.abs(rhs));
    if (Math.abs(rawSum) < maxAbs * 0.25 && minAbs >= maxAbs * 0.1) {
      const refExp = Number.parseInt(minAbs.toExponential(14).split("e")[1]!, 10);
      return normalizeExcelPrecision15(roundToDecimalPower(rawSum, 14 - refExp));
    }
  }
  return normalizeExcelPrecision15(rawSum);
}

function computeDateTimeRawParts(serial: number, subSecondDigits: number): ExcelDateTimeParts | null {
  if (!Number.isFinite(serial) || serial < 0 || serial > 2_958_466) return null;
  const scaleFactor = 10 ** Math.max(0, Math.min(6, subSecondDigits));
  let daySerial = Math.floor(serial);
  let scaledRemSec = Math.round((serial - daySerial) * SECONDS_PER_DAY * scaleFactor);
  if (scaledRemSec >= SECONDS_PER_DAY * scaleFactor) {
    daySerial += 1;
    scaledRemSec -= SECONDS_PER_DAY * scaleFactor;
  }
  const wholeRemSec = Math.floor(scaledRemSec / scaleFactor);
  const subSecondFraction = scaleFactor > 1 ? (scaledRemSec % scaleFactor) / scaleFactor : 0;
  const ymd = daySerial >= 1 ? excelSerial1900ToYmd(daySerial) : { year: 1900, month: 1, day: 0 };
  if (!ymd) return null;
  const totalSeconds = Math.floor(Math.max(0, Math.round(serial * SECONDS_PER_DAY * scaleFactor)) / scaleFactor);
  const safeDay = ymd.year === 1900 && ymd.month === 2 && ymd.day === 29 ? 28 : Math.max(1, ymd.day);
  const dayOfWeek = daySerial >= 1 ? new Date(Date.UTC(ymd.year, ymd.month - 1, safeDay)).getUTCDay() : 6;
  return {
    year: ymd.year,
    month: ymd.month,
    day: ymd.day,
    hour: Math.floor(wholeRemSec / 3600),
    minute: Math.floor((wholeRemSec % 3600) / 60),
    second: wholeRemSec % 60,
    subSecondFraction,
    totalHours: Math.floor(totalSeconds / 3600),
    totalMinutes: Math.floor(totalSeconds / 60),
    totalSeconds,
    dayOfWeek
  };
}

export function excelSerial1900ToDateTimeParts(serial: number): ExcelDateTimeParts | null {
  return computeDateTimeRawParts(serial, 0);
}

export function formatExcelSerialAsIsoTime(serial: number): string {
  const parts = excelSerial1900ToDateTimeParts(Math.abs(serial));
  if (!parts) return "00:00:00";
  return `${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")}:${String(parts.second).padStart(2, "0")}`;
}

export function formatExcelSerialAsIsoDateTime(serial: number, includeSeconds = false): string {
  const parts = excelSerial1900ToDateTimeParts(serial);
  if (!parts) return String(serial);
  const datePart = `${String(parts.year).padStart(4, "0")}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
  const hmPart = `${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")}`;
  if (includeSeconds || parts.second !== 0) {
    return `${datePart} ${hmPart}:${String(parts.second).padStart(2, "0")}`;
  }
  return `${datePart} ${hmPart}`;
}

function splitFormatSections(rawCode: string): string[] {
  const sections: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < rawCode.length; i += 1) {
    const ch = rawCode[i];
    if (ch === "\\" && i + 1 < rawCode.length && !inQuotes) {
      cur += ch + rawCode[i + 1];
      i += 1;
      continue;
    }
    if (ch === '"') {
      inQuotes = !inQuotes;
      cur += ch;
      continue;
    }
    if (ch === ";" && !inQuotes) {
      sections.push(cur);
      cur = "";
      continue;
    }
    cur += ch;
  }
  sections.push(cur);
  return sections;
}

function stripSectionDecorators(section: string): { clean: string; dbNum: number } {
  let dbNum = 0;
  const withoutBrackets = section.replace(/\[([^\]]*)\]/g, (full, inner: string) => {
    const upper = inner.trim().toUpperCase();
    if (upper === "H" || upper === "HH" || upper === "M" || upper === "MM" || upper === "S" || upper === "SS") {
      return full;
    }
    if (upper.includes("DBNUM2")) dbNum = 2;
    else if (upper.includes("DBNUM1")) dbNum = 1;
    return "";
  });
  const cleaned = withoutBrackets.replace(/_./g, "").replace(/\*(.)/g, "");
  return { clean: cleaned, dbNum };
}

export function isDateOrTimeFormatSection(cleanSection: string): boolean {
  const unquoted = cleanSection.replace(/"[^"]*"/g, "").replace(/\\./g, "");
  if (/\[(h+|m+|s+)\]/i.test(unquoted)) return true;
  if (unquoted.includes("#")) return false;
  const withoutSubSeconds = unquoted.replace(/(?:\[s+\]|ss|s)\.0+/gi, "ss");
  if (withoutSubSeconds.includes("0")) return false;
  return /[ymdhsa]/i.test(withoutSubSeconds);
}

const WEEKDAY_CN = ["日", "一", "二", "三", "四", "五", "六"];
const WEEKDAY_EN_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const WEEKDAY_EN_LONG = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTH_EN_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTH_EN_LONG = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December"
];

function renderSingleDateToken(
  tokenLower: string,
  parts: ExcelDateTimeParts,
  isMinuteCtx: boolean,
  hasAmPm: boolean
): string {
  if (tokenLower === "[h]" || tokenLower === "[hh]") return String(parts.totalHours).padStart(tokenLower.length - 2, "0");
  if (tokenLower === "[m]" || tokenLower === "[mm]") return String(parts.totalMinutes).padStart(tokenLower.length - 2, "0");
  if (tokenLower === "[s]" || tokenLower === "[ss]") return String(parts.totalSeconds).padStart(tokenLower.length - 2, "0");
  if (tokenLower === "yyyy" || tokenLower === "e") return String(parts.year).padStart(4, "0");
  if (tokenLower === "yy") return String(parts.year).slice(-2);
  if (tokenLower === "mmmm") return MONTH_EN_LONG[(parts.month - 1) % 12] ?? "";
  if (tokenLower === "mmm") return MONTH_EN_SHORT[(parts.month - 1) % 12] ?? "";
  if (tokenLower === "aaaa") return `星期${WEEKDAY_CN[parts.dayOfWeek] ?? "日"}`;
  if (tokenLower === "aaa") return WEEKDAY_CN[parts.dayOfWeek] ?? "日";
  if (tokenLower === "dddd") return WEEKDAY_EN_LONG[parts.dayOfWeek] ?? "";
  if (tokenLower === "ddd") return WEEKDAY_EN_SHORT[parts.dayOfWeek] ?? "";
  if (tokenLower === "dd") return String(parts.day).padStart(2, "0");
  if (tokenLower === "d") return String(parts.day);
  if (tokenLower === "hh" || tokenLower === "h") {
    const hVal = hasAmPm ? ((parts.hour + 11) % 12) + 1 : parts.hour;
    return tokenLower === "hh" ? String(hVal).padStart(2, "0") : String(hVal);
  }
  if (tokenLower === "ss" || tokenLower === "s") {
    return tokenLower === "ss" ? String(parts.second).padStart(2, "0") : String(parts.second);
  }
  if (tokenLower === "mm" || tokenLower === "m") {
    const val = isMinuteCtx ? parts.minute : parts.month;
    return tokenLower === "mm" ? String(val).padStart(2, "0") : String(val);
  }
  return tokenLower;
}

function renderSubSecondToken(tokenLower: string, parts: ExcelDateTimeParts): string {
  const [secHead, zeroTail = ""] = tokenLower.split(".");
  const secStr = secHead.startsWith("[")
    ? String(parts.totalSeconds).padStart(Math.max(1, secHead.length - 2), "0")
    : secHead === "ss"
      ? String(parts.second).padStart(2, "0")
      : String(parts.second);
  const decCount = Math.min(6, zeroTail.length);
  if (decCount <= 0) return secStr;
  const fracDigits = String(Math.round(parts.subSecondFraction * 10 ** decCount)).padStart(decCount, "0");
  return `${secStr}.${fracDigits.slice(0, decCount)}`;
}

function formatDateTimeWithSection(serial: number, cleanSection: string): string {
  if (serial < 0) return "#VALUE!";
  const unquoted = cleanSection.replace(/"[^"]*"/g, "");
  const subSecMatch = unquoted.match(/(?:\[s+\]|ss|s)\.(0+)/i);
  const subSecDigits = subSecMatch ? Math.min(6, subSecMatch[1]!.length) : 0;
  const parts = computeDateTimeRawParts(serial, subSecDigits);
  if (!parts) return "#VALUE!";
  const hasAmPm = /am\/pm|a\/p|上午\/下午/i.test(unquoted);
  const tokenRegex = /"([^"]*)"|\\(.)|((?:\[s+\]|ss|s)\.0+|\[(?:h+|m+|s+)\]|am\/pm|a\/p|上午\/下午|yyyy|yy|mmmm|mmm|mm|m|dddd|ddd|dd|d|aaaa|aaa|hh|h|ss|s|e)/gi;
  let out = "";
  let lastIndex = 0;
  let sawHourRecently = false;
  for (const match of cleanSection.matchAll(tokenRegex)) {
    const idx = match.index ?? 0;
    out += cleanSection.slice(lastIndex, idx);
    lastIndex = idx + match[0].length;
    if (match[1] !== undefined) { out += match[1]; continue; }
    if (match[2] !== undefined) { out += match[2]; continue; }
    const low = (match[3] ?? "").toLowerCase();
    if (low.includes(".")) { out += renderSubSecondToken(low, parts); continue; }
    if (low === "am/pm" || low === "a/p" || low === "上午/下午") {
      const isPm = parts.hour >= 12;
      if (low === "上午/下午") out += isPm ? "下午" : "上午";
      else out += low === "am/pm" ? (isPm ? "PM" : "AM") : (isPm ? "P" : "A");
      continue;
    }
    const restUnquoted = cleanSection.slice(lastIndex).replace(/"[^"]*"/g, "");
    const followedBySec = /^\s*:?\s*(?:\[s|s)/i.test(restUnquoted);
    const isMinute = (low === "m" || low === "mm") && (sawHourRecently || followedBySec);
    out += renderSingleDateToken(low, parts, isMinute, hasAmPm);
    if (low.startsWith("h") || low.startsWith("[h")) sawHourRecently = true;
    else if (low.startsWith("y") || low.startsWith("d")) sawHourRecently = false;
  }
  out += cleanSection.slice(lastIndex);
  return out;
}

function convertIntegerToChineseDbNum(absInt: number, isLegalUpper: boolean): string {
  const digits = isLegalUpper ? ["零", "壹", "贰", "叁", "肆", "伍", "陆", "柒", "捌", "玖"] : ["〇", "一", "二", "三", "四", "五", "六", "七", "八", "九"];
  const smallUnits = isLegalUpper ? ["", "拾", "佰", "仟"] : ["", "十", "百", "千"];
  const bigUnits = ["", "万", "亿", "兆"];
  if (absInt === 0) return digits[0];
  let rem = Math.trunc(absInt);
  let groupIdx = 0;
  let result = "";
  while (rem > 0 && groupIdx < bigUnits.length) {
    const grp = rem % 10000;
    if (grp > 0) {
      let grpStr = "";
      let zeroPending = false;
      for (let pos = 0; pos < 4; pos += 1) {
        const dVal = Math.floor(grp / 10 ** pos) % 10;
        if (dVal === 0) {
          if (grpStr !== "") zeroPending = true;
        } else {
          grpStr = `${digits[dVal]}${smallUnits[pos]}${zeroPending ? digits[0] : ""}${grpStr}`;
          zeroPending = false;
        }
      }
      result = `${grpStr}${bigUnits[groupIdx]}${result && grp < 1000 && Math.floor(rem / 10000) > 0 ? digits[0] : ""}${result}`;
    }
    rem = Math.floor(rem / 10000);
    groupIdx += 1;
  }
  return result;
}

function restoreMaskedLiterals(text: string, literals: readonly string[]): string {
  return text.replace(/[\uE100-\uE1FF]/g, (ch: string) => literals[ch.charCodeAt(0) - 0xE100] ?? "");
}

function formatStandardDecimalSlot(workingVal: number, slot: string): string {
  const trailingMatch = slot.match(/,+$/);
  const scaleCommas = trailingMatch ? trailingMatch[0].length : 0;
  const coreSlot = scaleCommas > 0 ? slot.slice(0, -scaleCommas) : slot;
  const scaledVal = scaleCommas > 0 ? workingVal / (1000 ** scaleCommas) : workingVal;
  const useThousands = coreSlot.includes(",");
  const [intPat, fracPat = ""] = coreSlot.replace(/,/g, "").split(".");
  const maxDec = fracPat.length;
  const minDec = (fracPat.match(/0/g) ?? []).length;
  const minInt = Math.max(0, (intPat.match(/0/g) ?? []).length);
  const fixedStr = roundToDecimalPower(scaledVal, maxDec).toFixed(maxDec);
  const [rawIntPart, rawFracPart = ""] = fixedStr.split(".");
  let fmtInt = rawIntPart === "0" && minInt === 0 && maxDec === 0 ? "" : rawIntPart.padStart(minInt, "0");
  if (useThousands && fmtInt.length > 3) {
    fmtInt = fmtInt.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  }
  let fmtFrac = rawFracPart;
  while (fmtFrac.length > minDec && fmtFrac.endsWith("0")) fmtFrac = fmtFrac.slice(0, -1);
  return fmtFrac.length > 0 ? `${fmtInt}.${fmtFrac}` : fmtInt;
}

function formatNumberCoreWithPattern(absVal: number, cleanSection: string, dbNum: number): string {
  let workingVal = absVal;
  const literals: string[] = [];
  const masked = cleanSection.replace(/"([^"]*)"|\\(.)/g, (_m, qStr: string | undefined, escCh: string | undefined) => {
    literals.push(qStr ?? escCh ?? "");
    return String.fromCharCode(0xE100 + literals.length - 1);
  });
  const pctCount = (masked.match(/%/g) ?? []).length;
  if (pctCount > 0) workingVal *= 100 ** pctCount;
  if (dbNum === 1 || dbNum === 2) {
    const cnStr = convertIntegerToChineseDbNum(Math.round(workingVal), dbNum === 2);
    return restoreMaskedLiterals(masked.replace(/[#0,?]+(?:\.[#0?]*)?/, cnStr), literals);
  }
  const sciMatch = masked.match(/([#0]+(?:\.([#0]+))?)[eE]([+-])([#0]+)/);
  if (sciMatch) {
    const [mant, rawExp] = workingVal.toExponential((sciMatch[2] ?? "").length).split("e");
    const expNum = Number.parseInt(rawExp, 10);
    const signStr = expNum < 0 ? "-" : (sciMatch[3] === "+" ? "+" : "");
    const sciStr = `${mant}E${signStr}${String(Math.abs(expNum)).padStart(sciMatch[4].length, "0")}`;
    return restoreMaskedLiterals(masked.replace(sciMatch[0], sciStr), literals);
  }
  const numSlotMatch = masked.match(/[#0?,]+(?:\.[#0?]+)?,*/);
  if (!numSlotMatch) return restoreMaskedLiterals(masked, literals);
  const numRendered = formatStandardDecimalSlot(workingVal, numSlotMatch[0]);
  return restoreMaskedLiterals(masked.replace(numSlotMatch[0], numRendered), literals);
}

function evaluateBracketCondition(section: string, val: number): boolean | null {
  const unquoted = section.replace(/"[^"]*"/g, "");
  const condMatch = unquoted.match(/\[\s*(>=|<=|<>|>|<|=)\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)\s*\]/);
  if (!condMatch) return null;
  const op = condMatch[1];
  const bound = Number(condMatch[2]);
  if (!Number.isFinite(bound)) return null;
  if (op === ">=") return val >= bound;
  if (op === "<=") return val <= bound;
  if (op === "<>") return val !== bound;
  if (op === ">") return val > bound;
  if (op === "<") return val < bound;
  return val === bound;
}

function selectNumericFormatSection(val: number, sections: readonly string[]): { chosenSec: string; needAutoMinus: boolean } {
  const hasAnyExplicitCond = sections.some((sec) => evaluateBracketCondition(sec, val) !== null);
  if (hasAnyExplicitCond) {
    let firstUnconditional: string | undefined;
    for (const sec of sections) {
      const condRes = evaluateBracketCondition(sec, val);
      if (condRes === true) {
        const unquoted = sec.replace(/"[^"]*"/g, "").replace(/\[[^\]]*\]/g, "");
        const isNegRule = /\[\s*<=?\s*0\s*\]/.test(sec);
        return { chosenSec: sec, needAutoMinus: val < 0 && !isNegRule && !unquoted.includes("-") };
      }
      if (condRes === null && firstUnconditional === undefined) firstUnconditional = sec;
    }
    const fb = firstUnconditional ?? "0";
    const fbUnquoted = fb.replace(/"[^"]*"/g, "").replace(/\[[^\]]*\]/g, "");
    return { chosenSec: fb, needAutoMinus: val < 0 && !fbUnquoted.includes("-") };
  }
  if (val < 0) {
    if (sections.length >= 2) return { chosenSec: sections[1], needAutoMinus: false };
    return { chosenSec: sections[0] ?? "0", needAutoMinus: true };
  }
  if (val === 0 && sections.length >= 3) {
    return { chosenSec: sections[2], needAutoMinus: false };
  }
  return { chosenSec: sections[0] ?? "0", needAutoMinus: false };
}

export function formatScalarByOoxmlNumFmtCode(val: number | string | boolean, rawFormatCode: string): string {
  const code = rawFormatCode.trim();
  if (!code || code.toLowerCase() === "general") return typeof val === "boolean" ? (val ? "TRUE" : "FALSE") : String(val);
  const sections = splitFormatSections(code);
  if (typeof val === "string") {
    const cleanNumCand = val.trim().replace(/,/g, "");
    const sigLen = cleanNumCand.replace(/^[+-]/, "").split(/[eE]/)[0]?.replace(".", "").replace(/^0+/, "").length ?? 0;
    const numTry = val.trim() !== "" && sigLen <= SIGNIFICANT_DIGITS_LIMIT ? Number(val) : Number.NaN;
    if (Number.isNaN(numTry)) {
      if (sections.length >= 4 && sections[3].trim() === "") return "";
      const textSec = sections[3] ?? "@";
      const { clean } = stripSectionDecorators(textSec);
      const unescaped = clean.replace(/"([^"]*)"/g, "$1").replace(/\\(.)/g, "$1");
      return unescaped.includes("@") ? unescaped.replace(/@/g, val) : val;
    }
    return formatScalarByOoxmlNumFmtCode(numTry, code);
  }
  if (typeof val === "boolean") return val ? "TRUE" : "FALSE";
  if (!Number.isFinite(val)) return "#VALUE!";
  const { chosenSec, needAutoMinus } = selectNumericFormatSection(val, sections);
  const { clean, dbNum } = stripSectionDecorators(chosenSec);
  if (clean.trim() === "") return "";
  if (clean.includes("@")) return clean.replace(/"([^"]*)"/g, "$1").replace(/@/g, String(val));
  if (isDateOrTimeFormatSection(clean)) return formatDateTimeWithSection(val, clean);
  const rendered = formatNumberCoreWithPattern(Math.abs(val), clean, dbNum);
  return needAutoMinus ? `-${rendered}` : rendered;
}
