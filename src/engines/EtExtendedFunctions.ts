import {
  excelSerial1900ToYmd,
  parseStringToExcelSerial1900,
  parseTimeFractionFromString,
  ymdToExcelSerial1900
} from "./EtCellInputAndDateSystem";
import {
  addSubWithExcelPrecision15,
  excelSerial1900ToDateTimeParts,
  formatScalarByOoxmlNumFmtCode,
  isDateOrTimeFormatSection,
  normalizeExcelPrecision15
} from "./EtOoxmlNumFmtFormatter";
import {
  evaluateDynamicFilter,
  evaluateDynamicSort,
  evaluateDynamicSortBy,
  evaluateDynamicUnique
} from "./et-functions/EtDynamicMatrixAndSortEngine";

export type EtScalar = number | string | boolean;
export type EtCalcValue = EtScalar | EtScalar[] | EtScalar[][];

export interface EtRangeRefMeta {
  sheetName?: string;
  startCoord: string;
  endCoord: string;
  areaCount?: number;
  areas?: EtRangeRefMeta[];
}

const MS_PER_DAY = 86_400_000;

export function coerceEtScalarToNumber(scalarVal: EtScalar): number {
  if (typeof scalarVal === "number") return scalarVal;
  if (typeof scalarVal === "boolean") return scalarVal ? 1 : 0;
  const unquoted = scalarVal.startsWith("'") ? scalarVal.slice(1) : scalarVal;
  const trimmed = unquoted.trim().replace(/,/g, "").replace(/^[¥$]/, "");
  if (!trimmed) return 0;
  if (trimmed.endsWith("%")) {
    const pctNum = Number(trimmed.slice(0, -1));
    return Number.isNaN(pctNum) ? Number.NaN : pctNum / 100;
  }
  if (/^\d{4}[-/]\d{1,2}[-/]\d{1,2}$/.test(trimmed)) {
    const serial = parseStringToExcelSerial1900(trimmed);
    if (serial !== null) return serial;
  }
  return Number(trimmed);
}

export function extractFirstEtScalar(calcVal: EtCalcValue | undefined): EtScalar {
  if (calcVal === undefined) return 0;
  if (Array.isArray(calcVal)) {
    const firstElem = calcVal[0];
    return Array.isArray(firstElem) ? (firstElem[0] ?? 0) : (firstElem ?? 0);
  }
  return calcVal;
}

export function flattenEtValueToList(calcVal: EtCalcValue | undefined): EtScalar[] {
  if (calcVal === undefined) return [];
  if (!Array.isArray(calcVal)) return [calcVal];
  const flattened: EtScalar[] = [];
  for (const elem of calcVal) {
    if (Array.isArray(elem)) flattened.push(...elem);
    else flattened.push(elem);
  }
  return flattened;
}

export function findFirstErrorInCalcArgs(argsList: EtCalcValue[]): string | null {
  for (const argItem of argsList) {
    for (const item of flattenEtValueToList(argItem)) {
      if (typeof item === "string" && item.startsWith("#")) return item;
    }
  }
  return null;
}

export function hasCircularErrorInValues(values: readonly (EtCalcValue | undefined)[]): boolean {
  for (const valItem of values) {
    if (valItem === undefined) continue;
    if (!Array.isArray(valItem)) {
      if (valItem === "#CIRCULAR!") return true;
      continue;
    }
    for (const elem of valItem) {
      if (Array.isArray(elem)) {
        if (elem.includes("#CIRCULAR!")) return true;
      } else if (elem === "#CIRCULAR!") {
        return true;
      }
    }
  }
  return false;
}

export function collectNumericList(
  argsList: EtCalcValue[],
  rangeMetas?: Array<EtRangeRefMeta | null>
): number[] {
  const numericOut: number[] = [];
  argsList.forEach((argItem, argIdx) => {
    const isRefOrRange = Array.isArray(argItem) || Boolean(rangeMetas?.[argIdx]);
    for (const item of flattenEtValueToList(argItem)) {
      if (isRefOrRange) {
        if (typeof item === "number" && !Number.isNaN(item) && Number.isFinite(item)) {
          numericOut.push(item);
        }
        continue;
      }
      if (typeof item === "boolean") {
        numericOut.push(item ? 1 : 0);
        continue;
      }
      if (typeof item === "string" && (item.trim() === "" || item.startsWith("#") || item.startsWith("'"))) continue;
      const numVal = typeof item === "number" ? item : coerceEtScalarToNumber(item);
      if (!Number.isNaN(numVal)) numericOut.push(numVal);
    }
  });
  return numericOut;
}

export function compileExcelWildcardRegex(patternText: string): { regex: RegExp; hasUnescapedWildcard: boolean } {
  let regexSrc = "^";
  let hasWildcard = false;
  for (let i = 0; i < patternText.length; i += 1) {
    const ch = patternText[i];
    if (ch === "~" && i + 1 < patternText.length && (patternText[i + 1] === "*" || patternText[i + 1] === "?" || patternText[i + 1] === "~")) {
      regexSrc += patternText[i + 1].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      i += 1;
    } else if (ch === "*") {
      regexSrc += "[\\s\\S]*";
      hasWildcard = true;
    } else if (ch === "?") {
      regexSrc += "[\\s\\S]";
      hasWildcard = true;
    } else {
      regexSrc += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
  }
  return { regex: new RegExp(`${regexSrc}$`, "i"), hasUnescapedWildcard: hasWildcard };
}

function compareOrderedCriteria(operator: string, cellScalar: EtScalar, rhsText: string): boolean {
  const trimmedRhs = rhsText.trim();
  const canCoerceRhs = trimmedRhs !== "" && (isSafeComparableNumericText(trimmedRhs) || /^\d{4}[-/]\d{1,2}[-/]\d{1,2}$/.test(trimmedRhs));
  const rhsNum = canCoerceRhs ? coerceEtScalarToNumber(trimmedRhs) : Number.NaN;
  if (!Number.isNaN(rhsNum)) {
    if (typeof cellScalar !== "number" || Number.isNaN(cellScalar)) return false;
    if (operator === ">") return cellScalar > rhsNum;
    if (operator === ">=") return cellScalar >= rhsNum;
    if (operator === "<") return cellScalar < rhsNum;
    return cellScalar <= rhsNum;
  }
  if (typeof cellScalar !== "string" || cellScalar === "") return false;
  const leftLower = cellScalar.toLowerCase();
  const rightLower = rhsText.toLowerCase();
  if (operator === ">") return leftLower > rightLower;
  if (operator === ">=") return leftLower >= rightLower;
  if (operator === "<") return leftLower < rightLower;
  return leftLower <= rightLower;
}

function isSafeComparableNumericText(rawText: string): boolean {
  const cleaned = rawText.trim().replace(/,/g, "").replace(/^[¥$]/, "").replace(/%$/, "").trim();
  if (!cleaned || !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(cleaned)) return false;
  const [mantissa] = cleaned.replace(/^[+-]/, "").split(/[eE]/);
  const sigDigits = (mantissa ?? "").replace(".", "").replace(/^0+/, "");
  return sigDigits.length <= 15;
}

function matchesStringEqualityCriteria(
  isNotEqual: boolean,
  cellScalar: EtScalar,
  rhsText: string,
  isTrulyBlank?: boolean
): boolean {
  if (rhsText === "") {
    if (isTrulyBlank !== undefined) return isNotEqual ? !isTrulyBlank : isTrulyBlank;
    return isNotEqual ? cellScalar !== "" : cellScalar === "";
  }
  if (typeof cellScalar === "boolean") {
    if (!isNotEqual) return false;
    const upper = rhsText.toUpperCase();
    return upper === "TRUE" || upper === "FALSE" ? cellScalar !== (upper === "TRUE") : true;
  }
  const wild = compileExcelWildcardRegex(rhsText);
  if (wild.hasUnescapedWildcard || rhsText.includes("~")) {
    if (isTrulyBlank === true || typeof cellScalar !== "string") return isNotEqual;
    const hit = wild.regex.test(cellScalar);
    return isNotEqual ? !hit : hit;
  }
  const canParseCell = typeof cellScalar === "number" || (typeof cellScalar === "string" && isSafeComparableNumericText(cellScalar));
  const canParseRhs = isSafeComparableNumericText(rhsText);
  const cellNum = canParseCell ? coerceEtScalarToNumber(cellScalar) : Number.NaN;
  const rhsNum = canParseRhs ? coerceEtScalarToNumber(rhsText) : Number.NaN;
  if (!Number.isNaN(cellNum) && !Number.isNaN(rhsNum)) {
    const normCell = normalizeExcelPrecision15(cellNum);
    const normRhs = normalizeExcelPrecision15(rhsNum);
    return isNotEqual ? normCell !== normRhs : normCell === normRhs;
  }
  const textHit = isTrulyBlank !== true && typeof cellScalar === "string" && cellScalar.toLowerCase() === rhsText.toLowerCase();
  return isNotEqual ? !textHit : textHit;
}

export function matchesExcelCriteria(cellScalar: EtScalar, criteriaRaw: EtScalar, isTrulyBlank?: boolean): boolean {
  if (typeof criteriaRaw === "boolean") {
    return typeof cellScalar === "boolean" && cellScalar === criteriaRaw;
  }
  if (typeof criteriaRaw === "number") {
    if (Number.isNaN(criteriaRaw) || typeof cellScalar === "boolean" || cellScalar === "") return false;
    if (typeof cellScalar === "string" && cellScalar.startsWith("#")) return false;
    if (typeof cellScalar === "number") return normalizeExcelPrecision15(cellScalar) === normalizeExcelPrecision15(criteriaRaw);
    return isSafeComparableNumericText(cellScalar) && normalizeExcelPrecision15(coerceEtScalarToNumber(cellScalar)) === normalizeExcelPrecision15(criteriaRaw);
  }
  if (criteriaRaw === "") return cellScalar === "";
  const opMatch = criteriaRaw.match(/^(<>|>=|<=|>|<|=)(.*)$/s);
  const operator = opMatch ? opMatch[1] : "=";
  const rhsText = opMatch ? opMatch[2] : criteriaRaw;
  if (typeof cellScalar === "string" && cellScalar.startsWith("#")) {
    if (operator === "=") return rhsText !== "" && cellScalar.toUpperCase() === rhsText.trim().toUpperCase();
    if (operator === "<>") return rhsText === "" || cellScalar.toUpperCase() !== rhsText.trim().toUpperCase();
    return false;
  }
  if (operator === ">" || operator === ">=" || operator === "<" || operator === "<=") {
    return compareOrderedCriteria(operator, cellScalar, rhsText);
  }
  return matchesStringEqualityCriteria(operator === "<>", cellScalar, rhsText, isTrulyBlank);
}

const STANDARD_FORMULA_ERRORS = new Set([
  "#NULL!", "#DIV/0!", "#VALUE!", "#REF!", "#NAME?", "#NUM!", "#N/A",
  "#CIRCULAR!", "#SPILL!", "#CALC!", "#ERROR!", "#GETTING_DATA"
]);

export function isScalarFormulaError(val: EtCalcValue | undefined): val is string {
  return typeof val === "string" && (STANDARD_FORMULA_ERRORS.has(val.toUpperCase()) || /^#[A-Z0-9/]+[!?]$/i.test(val));
}

function getCalcRangeShape(val: EtCalcValue | undefined): { rows: number; cols: number } {
  if (!Array.isArray(val)) return { rows: 1, cols: 1 };
  if (Array.isArray(val[0])) {
    return { rows: val.length, cols: val[0].length };
  }
  return { rows: 1, cols: val.length };
}

function hasSameRangeShape(left: EtCalcValue | undefined, right: EtCalcValue | undefined): boolean {
  const lShape = getCalcRangeShape(left);
  const rShape = getCalcRangeShape(right);
  return lShape.rows === rShape.rows && lShape.cols === rShape.cols;
}

function evaluateCountIfs(args: EtCalcValue[]): EtScalar {
  if (args.length < 2 || args.length % 2 !== 0) return "#VALUE!";
  for (let j = 0; j + 1 < args.length; j += 2) {
    if (isScalarFormulaError(args[j])) return args[j] as string;
  }
  for (let j = 2; j + 1 < args.length; j += 2) {
    if (!hasSameRangeShape(args[0], args[j])) return "#VALUE!";
  }
  const firstRange = flattenEtValueToList(args[0]);
  let matchCount = 0;
  for (let i = 0; i < firstRange.length; i += 1) {
    let isAllMatched = true;
    for (let j = 0; j + 1 < args.length; j += 2) {
      const pairList = flattenEtValueToList(args[j]);
      if (!matchesExcelCriteria(pairList[i] ?? "", extractFirstEtScalar(args[j + 1]))) {
        isAllMatched = false;
        break;
      }
    }
    if (isAllMatched) matchCount += 1;
  }
  return matchCount;
}

function evaluateSingleCriteriaSumOrAvg(fnName: "SUMIF" | "AVERAGEIF", args: EtCalcValue[]): EtCalcValue {
  if (args.length < 2) return "#VALUE!";
  if (isScalarFormulaError(args[0])) return args[0];
  if (args[2] !== undefined && isScalarFormulaError(args[2])) return args[2];
  const critList = flattenEtValueToList(args[0]);
  const crit = extractFirstEtScalar(args[1]);
  const valList = args[2] !== undefined ? flattenEtValueToList(args[2]) : critList;
  const matchedNums: number[] = [];
  for (let idx = 0; idx < critList.length; idx += 1) {
    if (!matchesExcelCriteria(critList[idx], crit)) continue;
    const cand = valList[idx];
    if (isScalarFormulaError(cand)) return cand;
    if (typeof cand === "number" && Number.isFinite(cand)) {
      matchedNums.push(cand);
    }
  }
  const totalSum = matchedNums.reduce((acc, cur) => addSubWithExcelPrecision15(acc, cur, false), 0);
  if (fnName === "AVERAGEIF") {
    return matchedNums.length === 0 ? "#DIV/0!" : normalizeExcelPrecision15(totalSum / matchedNums.length);
  }
  return normalizeExcelPrecision15(totalSum);
}

const CONDITIONAL_STAT_FN_NAMES = new Set(["COUNTIF", "COUNTIFS", "SUMIF", "AVERAGEIF", "SUMIFS", "AVERAGEIFS"]);

export function evaluateConditionalStatFunctions(fnName: string, args: EtCalcValue[]): EtCalcValue | null {
  if (!CONDITIONAL_STAT_FN_NAMES.has(fnName)) return null;
  if (hasCircularErrorInValues(args)) return "#CIRCULAR!";
  if (fnName === "COUNTIF") {
    if (args.length < 2) return "#VALUE!";
    if (isScalarFormulaError(args[0])) return args[0];
    const rangeVals = flattenEtValueToList(args[0]);
    const crit = extractFirstEtScalar(args[1]);
    return rangeVals.filter((item) => matchesExcelCriteria(item, crit)).length;
  }
  if (fnName === "COUNTIFS") return evaluateCountIfs(args);
  if (fnName === "SUMIF" || fnName === "AVERAGEIF") return evaluateSingleCriteriaSumOrAvg(fnName, args);
  return evaluateMultiCriteriaSumOrAvg(fnName, args);
}

export function validateMultiCriteriaArgs(args: EtCalcValue[]): string | null {
  if (args.length < 3 || args.length % 2 === 0) return "#VALUE!";
  if (isScalarFormulaError(args[0])) return args[0];
  for (let j = 1; j + 1 < args.length; j += 2) {
    if (isScalarFormulaError(args[j])) return args[j] as string;
    if (!hasSameRangeShape(args[0], args[j])) return "#VALUE!";
  }
  return null;
}

function evaluateMultiCriteriaSumOrAvg(fnName: string, args: EtCalcValue[]): EtCalcValue | null {
  if (fnName !== "SUMIFS" && fnName !== "AVERAGEIFS") return null;
  const argErr = validateMultiCriteriaArgs(args);
  if (argErr) return argErr;
  const targetVals = flattenEtValueToList(args[0]);
  const matchedNums: number[] = [];
  for (let i = 0; i < targetVals.length; i += 1) {
    let isRowOk = true;
    for (let j = 1; j + 1 < args.length; j += 2) {
      const rangeVals = flattenEtValueToList(args[j]);
      if (!matchesExcelCriteria(rangeVals[i] ?? "", extractFirstEtScalar(args[j + 1]))) {
        isRowOk = false;
        break;
      }
    }
    if (!isRowOk) continue;
    const cand = targetVals[i];
    if (isScalarFormulaError(cand)) return cand;
    if (typeof cand === "number" && Number.isFinite(cand)) {
      matchedNums.push(cand);
    }
  }
  const totalSum = matchedNums.reduce((acc, cur) => addSubWithExcelPrecision15(acc, cur, false), 0);
  if (fnName === "AVERAGEIFS") {
    return matchedNums.length === 0 ? "#DIV/0!" : normalizeExcelPrecision15(totalSum / matchedNums.length);
  }
  return normalizeExcelPrecision15(totalSum);
}

function isStrictExactLookupMatch(cand: EtScalar, targetVal: EtScalar): boolean {
  if (typeof cand === "string" && cand.startsWith("#")) return false;
  if (typeof targetVal === "number") return typeof cand === "number" && cand === targetVal;
  if (typeof targetVal === "boolean") return typeof cand === "boolean" && cand === targetVal;
  return typeof cand === "string" && cand.toLowerCase() === targetVal.toLowerCase();
}

function findApproxStringLookupIndex(
  lookupArr: EtScalar[],
  indices: number[],
  targetLower: string,
  matchMode: number
): number {
  if (targetLower === "") return -1;
  let bestIdx = -1;
  let bestStr: string | null = null;
  for (const idx of indices) {
    const cand = lookupArr[idx];
    if (typeof cand !== "string" || cand === "" || cand.startsWith("#")) continue;
    const candLower = cand.toLowerCase();
    if (matchMode < 0 && candLower <= targetLower && (bestStr === null || candLower > bestStr)) {
      bestStr = candLower;
      bestIdx = idx;
    } else if (matchMode > 0 && candLower >= targetLower && (bestStr === null || candLower < bestStr)) {
      bestStr = candLower;
      bestIdx = idx;
    }
  }
  return bestIdx;
}

function findApproxNumericOrBoolLookupIndex(
  lookupArr: EtScalar[],
  indices: number[],
  targetVal: number | boolean,
  matchMode: number
): number {
  const isBoolMode = typeof targetVal === "boolean";
  const targetNum = Number(targetVal);
  if (Number.isNaN(targetNum)) return -1;
  let bestIdx = -1;
  let bestDiff = Number.POSITIVE_INFINITY;
  for (const idx of indices) {
    const cand = lookupArr[idx];
    if (isBoolMode ? typeof cand !== "boolean" : typeof cand !== "number" || Number.isNaN(cand)) continue;
    const candNum = Number(cand);
    const diff = matchMode < 0 ? targetNum - candNum : candNum - targetNum;
    if (diff >= 0 && diff < bestDiff) {
      bestDiff = diff;
      bestIdx = idx;
    }
  }
  return bestIdx;
}

export function findLookupIndexByModes(
  lookupArr: EtScalar[],
  targetVal: EtScalar,
  matchMode: number,
  reverseSearch: boolean
): number {
  const indices = Array.from({ length: lookupArr.length }, (_unused, idx) => (reverseSearch ? lookupArr.length - 1 - idx : idx));
  if (matchMode === 2) {
    if (typeof targetVal !== "string") {
      return indices.find((idx) => isStrictExactLookupMatch(lookupArr[idx], targetVal)) ?? -1;
    }
    const wild = compileExcelWildcardRegex(targetVal);
    return indices.find((idx) => {
      const cand = lookupArr[idx];
      return typeof cand === "string" && !cand.startsWith("#") && (cand !== "" || targetVal === "") && wild.regex.test(cand);
    }) ?? -1;
  }
  const exactIdx = indices.find((idx) => isStrictExactLookupMatch(lookupArr[idx], targetVal));
  if (matchMode === 0) return exactIdx ?? -1;
  if (exactIdx !== undefined) return exactIdx;
  if (typeof targetVal === "string") {
    return findApproxStringLookupIndex(lookupArr, indices, targetVal.toLowerCase(), matchMode);
  }
  return findApproxNumericOrBoolLookupIndex(lookupArr, indices, targetVal, matchMode);
}

function compareValidLookupCandidate(cand: EtScalar, targetVal: EtScalar, allowEmptyExact: boolean): number | null {
  if (typeof cand === "string" && cand.startsWith("#")) return null;
  if (cand === "") return allowEmptyExact && targetVal === "" ? 0 : null;
  if (targetVal === "") return null;
  if (typeof targetVal === "number") {
    return typeof cand === "number" && !Number.isNaN(cand) && !Number.isNaN(targetVal)
      ? (cand < targetVal ? -1 : cand > targetVal ? 1 : 0)
      : null;
  }
  if (typeof targetVal === "boolean") {
    return typeof cand === "boolean" ? Number(cand) - Number(targetVal) : null;
  }
  if (typeof cand !== "string") return null;
  const cLow = cand.toLowerCase();
  const tLow = targetVal.toLowerCase();
  return cLow < tLow ? -1 : cLow > tLow ? 1 : 0;
}

function probeNearestValidInBounds(
  low: number,
  high: number,
  mid: number,
  getAt: (idx: number) => EtScalar,
  targetVal: EtScalar,
  allowEmptyExact: boolean
): { probe: number; cmp: number; leftExhausted: boolean } | null {
  for (let probeIdx = mid; probeIdx >= low; probeIdx -= 1) {
    const cmp = compareValidLookupCandidate(getAt(probeIdx), targetVal, allowEmptyExact);
    if (cmp !== null) return { probe: probeIdx, cmp, leftExhausted: false };
  }
  for (let probeIdx = mid + 1; probeIdx <= high; probeIdx += 1) {
    const cmp = compareValidLookupCandidate(getAt(probeIdx), targetVal, allowEmptyExact);
    if (cmp !== null) return { probe: probeIdx, cmp, leftExhausted: true };
  }
  return null;
}

export function binarySearchLookupIndex(
  length: number,
  getAt: (idx: number) => EtScalar,
  targetVal: EtScalar,
  matchMode: number,
  isDescending: boolean
): number {
  let low = 0;
  let high = length - 1;
  let bestIdx = -1;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const hit = probeNearestValidInBounds(low, high, mid, getAt, targetVal, matchMode === 0);
    if (!hit) break;
    const nextLow = hit.leftExhausted ? hit.probe + 1 : mid + 1;
    const nextHigh = hit.leftExhausted ? low - 1 : hit.probe - 1;
    if (matchMode === 0 && hit.cmp === 0) return hit.probe;
    if (!isDescending) {
      if (matchMode === 0) { if (hit.cmp < 0) low = nextLow; else high = nextHigh; }
      else if (matchMode < 0) { if (hit.cmp <= 0) { bestIdx = hit.probe; low = nextLow; } else high = nextHigh; }
      else if (hit.cmp === 0) return hit.probe;
      else if (hit.cmp > 0) { bestIdx = hit.probe; high = nextHigh; }
      else low = nextLow;
    } else {
      if (matchMode === 0) { if (hit.cmp > 0) low = nextLow; else high = nextHigh; }
      else if (matchMode > 0) { if (hit.cmp >= 0) { bestIdx = hit.probe; low = nextLow; } else high = nextHigh; }
      else if (hit.cmp === 0) return hit.probe;
      else if (hit.cmp < 0) { bestIdx = hit.probe; high = nextHigh; }
      else low = nextLow;
    }
  }
  return bestIdx;
}

export function parseAndValidateXLookupModes(
  mSc: EtScalar,
  sSc: EtScalar
): { err?: string; matchMode: number; searchMode: number } {
  if (typeof mSc === "string" && mSc.startsWith("#")) return { err: mSc, matchMode: 0, searchMode: 1 };
  if (typeof sSc === "string" && sSc.startsWith("#")) return { err: sSc, matchMode: 0, searchMode: 1 };
  if (typeof mSc === "boolean" || typeof sSc === "boolean") return { err: "#VALUE!", matchMode: 0, searchMode: 1 };
  if ((typeof mSc === "string" && mSc.trim() === "") || (typeof sSc === "string" && sSc.trim() === "")) {
    return { err: "#VALUE!", matchMode: 0, searchMode: 1 };
  }
  const mRaw = coerceEtScalarToNumber(mSc);
  const sRaw = coerceEtScalarToNumber(sSc);
  if (Number.isNaN(mRaw) || Number.isNaN(sRaw)) return { err: "#VALUE!", matchMode: 0, searchMode: 1 };
  const matchMode = Math.trunc(mRaw);
  const searchMode = Math.trunc(sRaw);
  if (![0, -1, 1, 2].includes(matchMode) || ![1, -1, 2, -2].includes(searchMode)) {
    return { err: "#VALUE!", matchMode: 0, searchMode: 1 };
  }
  if ((searchMode === 2 || searchMode === -2) && matchMode === 2) {
    return { err: "#VALUE!", matchMode: 0, searchMode: 1 };
  }
  return { matchMode, searchMode };
}

function isTwoDimensionalRange(val: EtCalcValue | undefined): boolean {
  return Array.isArray(val) && Array.isArray(val[0]) && val.length > 1 && val[0].length > 1;
}

function evaluateClassicMatch(args: EtCalcValue[], omittedIndices?: ReadonlySet<number>): EtScalar {
  const targetVal = extractFirstEtScalar(args[0]);
  if (typeof targetVal === "string" && targetVal.startsWith("#")) return targetVal;
  if (typeof args[1] === "string" && (args[1] as string).startsWith("#")) return args[1] as string;
  if (isTwoDimensionalRange(args[1])) return "#N/A";
  let matchType = 1;
  if (args[2] !== undefined && !omittedIndices?.has(2)) {
    const mSc = extractFirstEtScalar(args[2]);
    if (typeof mSc === "string" && mSc.startsWith("#")) return mSc;
    const mNum = coerceEtScalarToNumber(mSc);
    if (Number.isNaN(mNum)) return "#VALUE!";
    matchType = Math.trunc(mNum);
  }
  const lookupArr = flattenEtValueToList(args[1]);
  if (matchType === 0) {
    const hasWild = typeof targetVal === "string" && (targetVal.includes("*") || targetVal.includes("?") || targetVal.includes("~"));
    const idx = findLookupIndexByModes(lookupArr, targetVal, hasWild ? 2 : 0, false);
    return idx >= 0 ? idx + 1 : "#N/A";
  }
  const idx = matchType > 0
    ? binarySearchLookupIndex(lookupArr.length, (i) => lookupArr[i], targetVal, -1, false)
    : binarySearchLookupIndex(lookupArr.length, (i) => lookupArr[i], targetVal, 1, true);
  return idx >= 0 ? idx + 1 : "#N/A";
}

function evaluateXmatchFunction(args: EtCalcValue[], omittedIndices?: ReadonlySet<number>): EtScalar {
  const targetVal = extractFirstEtScalar(args[0]);
  if (typeof targetVal === "string" && targetVal.startsWith("#")) return targetVal;
  if (typeof args[1] === "string" && (args[1] as string).startsWith("#")) return args[1] as string;
  if (isTwoDimensionalRange(args[1])) return "#N/A";
  const mSc = args[2] !== undefined && !omittedIndices?.has(2) ? extractFirstEtScalar(args[2]) : 0;
  const sSc = args[3] !== undefined && !omittedIndices?.has(3) ? extractFirstEtScalar(args[3]) : 1;
  const modes = parseAndValidateXLookupModes(mSc, sSc);
  if (modes.err) return modes.err;
  const lookupArr = flattenEtValueToList(args[1]);
  const idx = modes.searchMode === 2 || modes.searchMode === -2
    ? binarySearchLookupIndex(lookupArr.length, (i) => lookupArr[i], targetVal, modes.matchMode, modes.searchMode === -2)
    : findLookupIndexByModes(lookupArr, targetVal, modes.matchMode, modes.searchMode === -1);
  return idx >= 0 ? idx + 1 : "#N/A";
}

export function sliceXlookupReturnValue(
  lookupArg: EtCalcValue,
  returnArg: EtCalcValue,
  foundIdx: number,
  lookupLen: number,
  fallback: EtScalar
): EtCalcValue {
  if (Array.isArray(returnArg) && Array.isArray(returnArg[0])) {
    const mat = returnArg as EtScalar[][];
    const isHorzLookup = Array.isArray(lookupArg) && lookupArg.length === 1 && Array.isArray(lookupArg[0]) && lookupArg[0].length > 1;
    if (isHorzLookup && mat.length > 1 && mat[0]?.length === lookupLen) {
      return mat.map((rowArr) => [rowArr[foundIdx] ?? fallback]);
    }
    if (!isHorzLookup && mat.length === lookupLen && (mat[0]?.length ?? 0) > 1) {
      return [mat[foundIdx] ?? [fallback]];
    }
    if (mat.length > 1 && mat[0]?.length === lookupLen) {
      return mat.map((rowArr) => [rowArr[foundIdx] ?? fallback]);
    }
  }
  const flat = flattenEtValueToList(returnArg);
  return flat[foundIdx] ?? fallback;
}

function evaluateIndexMatrixOrVector(args: EtCalcValue[], omittedIndices?: ReadonlySet<number>): EtCalcValue {
  if (typeof args[0] === "string" && (args[0] as string).startsWith("#")) return args[0] as string;
  const rowSc = args[1] !== undefined && !omittedIndices?.has(1) ? extractFirstEtScalar(args[1]) : 0;
  if (isScalarFormulaError(rowSc)) return rowSc;
  const colSc = args[2] !== undefined && !omittedIndices?.has(2) ? extractFirstEtScalar(args[2]) : undefined;
  if (colSc !== undefined && isScalarFormulaError(colSc)) return colSc;
  const rawRow = Math.trunc(coerceEtScalarToNumber(rowSc));
  const rawCol = colSc !== undefined ? Math.trunc(coerceEtScalarToNumber(colSc)) : undefined;
  if (Number.isNaN(rawRow) || rawRow < 0 || (rawCol !== undefined && (Number.isNaN(rawCol) || rawCol < 0))) return "#VALUE!";
  if (Array.isArray(args[0]) && Array.isArray(args[0][0])) {
    const matrix = args[0] as EtScalar[][];
    const rowCnt = matrix.length;
    const colCnt = matrix[0]?.length ?? 0;
    if (rawRow === 0 && rawCol === 0) return matrix;
    if (rowCnt === 1 && rawCol === undefined) {
      return rawRow === 0 ? matrix : (matrix[0][rawRow - 1] ?? "#REF!");
    }
    if (colCnt === 1 && rawCol === undefined) {
      return rawRow === 0 ? matrix : (matrix[rawRow - 1]?.[0] ?? "#REF!");
    }
    if (rowCnt > 1 && colCnt > 1 && rawCol === undefined) return "#REF!";
    if (rawRow === 0 && rawCol && rawCol >= 1) {
      return rawCol > colCnt ? "#REF!" : matrix.map((rowItems) => [rowItems[rawCol - 1] ?? ""]);
    }
    if (rawCol === 0 && rawRow >= 1) {
      return rawRow > rowCnt ? "#REF!" : [matrix[rawRow - 1]];
    }
    return matrix[Math.max(1, rawRow) - 1]?.[Math.max(1, rawCol ?? 1) - 1] ?? "#REF!";
  }
  const flat = flattenEtValueToList(args[0]);
  return rawRow === 0 ? [flat] : (flat[rawRow - 1] ?? "#REF!");
}

function hasCompatibleXlookupAxis(lookupArg: EtCalcValue | undefined, returnArg: EtCalcValue | undefined): boolean {
  const lMat = normalizeToMatrix(lookupArg);
  const rMat = normalizeToMatrix(returnArg);
  const lRows = lMat.length;
  const lCols = lMat[0]?.length ?? 0;
  const rRows = rMat.length;
  const rCols = rMat[0]?.length ?? 0;
  if (lRows > 1 && lCols > 1) return false;
  if (lRows === 1 && lCols > 1) return rCols === lCols;
  if (lCols === 1 && lRows > 1) return rRows === lRows;
  return rRows === 1 && rCols === 1;
}

function evaluateXlookupFunction(args: EtCalcValue[], omittedIndices?: ReadonlySet<number>): EtCalcValue {
  const targetVal = extractFirstEtScalar(args[0]);
  if (typeof targetVal === "string" && targetVal.startsWith("#")) return targetVal;
  if (typeof args[1] === "string" && (args[1] as string).startsWith("#")) return args[1] as string;
  if (typeof args[2] === "string" && (args[2] as string).startsWith("#")) return args[2] as string;
  if (!hasCompatibleXlookupAxis(args[1], args[2])) return "#VALUE!";
  const lookupArr = flattenEtValueToList(args[1]);
  const isFallbackOmitted = args.length < 4 || Boolean(omittedIndices?.has(3));
  const notFoundVal: EtCalcValue = isFallbackOmitted ? "#N/A" : args[3];
  const mSc = args[4] !== undefined && !omittedIndices?.has(4) ? extractFirstEtScalar(args[4]) : 0;
  const sSc = args[5] !== undefined && !omittedIndices?.has(5) ? extractFirstEtScalar(args[5]) : 1;
  const modes = parseAndValidateXLookupModes(mSc, sSc);
  if (modes.err) return modes.err;
  const foundIdx = modes.searchMode === 2 || modes.searchMode === -2
    ? binarySearchLookupIndex(lookupArr.length, (i) => lookupArr[i], targetVal, modes.matchMode, modes.searchMode === -2)
    : findLookupIndexByModes(lookupArr, targetVal, modes.matchMode, modes.searchMode === -1);
  return foundIdx >= 0 ? sliceXlookupReturnValue(args[1], args[2], foundIdx, lookupArr.length, extractFirstEtScalar(notFoundVal)) : notFoundVal;
}

export function evaluateModernLookupFunctions(
  fnName: string,
  args: EtCalcValue[],
  omittedIndices?: ReadonlySet<number>
): EtCalcValue | null {
  if (fnName === "XLOOKUP") return evaluateXlookupFunction(args, omittedIndices);
  if (fnName === "MATCH") return evaluateClassicMatch(args, omittedIndices);
  if (fnName === "XMATCH") return evaluateXmatchFunction(args, omittedIndices);
  if (fnName === "INDEX") {
    return evaluateIndexMatrixOrVector(args, omittedIndices);
  }
  if (fnName === "CHOOSE") {
    const firstSc = extractFirstEtScalar(args[0]);
    if (typeof firstSc === "string" && firstSc.startsWith("#")) return firstSc;
    const idxOne = Math.floor(coerceEtScalarToNumber(firstSc));
    return idxOne >= 1 && idxOne < args.length ? args[idxOne] : "#VALUE!";
  }
  return evaluateDynamicArrayFunctions(fnName, args, omittedIndices);
}

function normalizeToMatrix(arg: EtCalcValue | undefined): EtScalar[][] {
  if (arg === undefined) return [[]];
  if (!Array.isArray(arg)) return [[arg]];
  return Array.isArray(arg[0]) ? (arg as EtScalar[][]) : [arg as EtScalar[]];
}

function evaluateDynamicArrayFunctions(
  fnName: string,
  args: EtCalcValue[],
  omittedIndices?: ReadonlySet<number>
): EtCalcValue | null {
  if (fnName === "UNIQUE") return evaluateDynamicUnique(args, omittedIndices);
  if (fnName === "SORT") return evaluateDynamicSort(args, omittedIndices);
  if (fnName === "FILTER") return evaluateDynamicFilter(args, omittedIndices);
  if (fnName === "SORTBY") return evaluateDynamicSortBy(args, omittedIndices);
  return null;
}

interface ParsedYmdParts {
  year: number;
  month: number;
  day: number;
  utcMs: number;
}

function parseFlexibleYmd(rawScalar: EtScalar): ParsedYmdParts | null {
  if (typeof rawScalar === "number" || /^\d{1,7}(\.\d+)?$/.test(String(rawScalar).trim())) {
    const numSerial = typeof rawScalar === "number" ? rawScalar : Number(String(rawScalar).trim());
    const fromSerial = excelSerial1900ToYmd(numSerial);
    if (fromSerial) {
      const safeDay = fromSerial.year === 1900 && fromSerial.month === 2 && fromSerial.day === 29 ? 28 : fromSerial.day;
      return { ...fromSerial, utcMs: Date.UTC(fromSerial.year, fromSerial.month - 1, safeDay) };
    }
  }
  const str = String(rawScalar).trim();
  const serialFromText = parseStringToExcelSerial1900(str);
  if (serialFromText !== null) {
    const fromText = excelSerial1900ToYmd(serialFromText);
    if (fromText) {
      const safeDay = fromText.year === 1900 && fromText.month === 2 && fromText.day === 29 ? 28 : fromText.day;
      return { ...fromText, utcMs: Date.UTC(fromText.year, fromText.month - 1, safeDay) };
    }
  }
  const digitsOnly = str.replace(/\D/g, "");
  if (digitsOnly.length === 8) {
    const yr = Number.parseInt(digitsOnly.slice(0, 4), 10);
    const mo = Number.parseInt(digitsOnly.slice(4, 6), 10);
    const dy = Number.parseInt(digitsOnly.slice(6, 8), 10);
    return { year: yr, month: mo, day: dy, utcMs: Date.UTC(yr, mo - 1, dy) };
  }
  const dt = new Date(str);
  if (Number.isNaN(dt.getTime())) return null;
  return { year: dt.getFullYear(), month: dt.getMonth() + 1, day: dt.getDate(), utcMs: Date.UTC(dt.getFullYear(), dt.getMonth(), dt.getDate()) };
}

function formatIsoDateString(dt: Date): string {
  const yyyy = dt.getFullYear();
  const mm = String(dt.getMonth() + 1).padStart(2, "0");
  const dd = String(dt.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

function evaluateDateConstructorArgs(args: EtCalcValue[]): EtScalar {
  const yr = Math.floor(coerceEtScalarToNumber(extractFirstEtScalar(args[0])));
  const mo = Math.floor(coerceEtScalarToNumber(extractFirstEtScalar(args[1])));
  const dy = Math.floor(coerceEtScalarToNumber(extractFirstEtScalar(args[2])));
  if (Number.isNaN(yr) || Number.isNaN(mo) || Number.isNaN(dy)) return "#VALUE!";
  const fullYear = yr >= 0 && yr <= 1899 ? 1900 + yr : yr;
  if (fullYear < 1900 || fullYear > 9999) return "#NUM!";
  if (fullYear === 1900 && mo === 2 && dy === 29) return 60;
  const normUtc = new Date(0);
  normUtc.setUTCFullYear(fullYear, mo - 1, dy);
  normUtc.setUTCHours(0, 0, 0, 0);
  if (normUtc.getUTCFullYear() < 1900 || normUtc.getUTCFullYear() > 9999) return "#NUM!";
  return ymdToExcelSerial1900(normUtc.getUTCFullYear(), normUtc.getUTCMonth() + 1, normUtc.getUTCDate()) ?? "#NUM!";
}

export function evaluateExtendedDateFunctions(fnName: string, args: EtCalcValue[]): EtScalar | null {
  if (fnName === "TODAY") {
    const now = new Date();
    return ymdToExcelSerial1900(now.getFullYear(), now.getMonth() + 1, now.getDate()) ?? formatIsoDateString(now);
  }
  if (fnName === "NOW") {
    const now = new Date();
    const daySerial = ymdToExcelSerial1900(now.getFullYear(), now.getMonth() + 1, now.getDate()) ?? 0;
    const frac = (now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds()) / 86_400;
    return normalizeExcelPrecision15(daySerial + frac);
  }
  if (fnName === "TIME") {
    const hVal = coerceEtScalarToNumber(extractFirstEtScalar(args[0] ?? 0));
    const mVal = coerceEtScalarToNumber(extractFirstEtScalar(args[1] ?? 0));
    const sVal = coerceEtScalarToNumber(extractFirstEtScalar(args[2] ?? 0));
    if (Number.isNaN(hVal) || Number.isNaN(mVal) || Number.isNaN(sVal)) return "#VALUE!";
    const totalSeconds = Math.trunc(hVal) * 3600 + Math.trunc(mVal) * 60 + Math.trunc(sVal);
    if (totalSeconds < 0) return "#NUM!";
    return normalizeExcelPrecision15((totalSeconds % 86_400) / 86_400);
  }
  if (fnName === "DATE") return evaluateDateConstructorArgs(args);
  if (fnName === "DATEDIF" || fnName === "DAYS") {
    const firstDt = parseFlexibleYmd(extractFirstEtScalar(args[0]));
    const secondDt = parseFlexibleYmd(extractFirstEtScalar(args[1]));
    if (!firstDt || !secondDt) return "#VALUE!";
    if (fnName === "DAYS") return Math.round((firstDt.utcMs - secondDt.utcMs) / MS_PER_DAY);
    return computeCalendarDatedif(firstDt, secondDt, String(extractFirstEtScalar(args[2] ?? "d")).toLowerCase());
  }
  return evaluateDatePartOrShift(fnName, args);
}

function computeCalendarDatedif(firstDt: ParsedYmdParts, secondDt: ParsedYmdParts, unit: string): EtScalar {
  if (firstDt.utcMs > secondDt.utcMs) return "#NUM!";
  const diffDays = Math.round((secondDt.utcMs - firstDt.utcMs) / MS_PER_DAY);
  if (unit === "d") return diffDays;
  const totalMonths = (secondDt.year - firstDt.year) * 12 + (secondDt.month - firstDt.month) - (secondDt.day < firstDt.day ? 1 : 0);
  if (unit === "m") return Math.max(0, totalMonths);
  if (unit === "y") return Math.floor(Math.max(0, totalMonths) / 12);
  if (unit === "ym") return Math.max(0, totalMonths) % 12;
  if (unit === "md") {
    if (secondDt.day >= firstDt.day) return secondDt.day - firstDt.day;
    const prevMonthMax = new Date(Date.UTC(secondDt.year, secondDt.month - 1, 0)).getUTCDate();
    return Math.max(0, prevMonthMax - firstDt.day + secondDt.day);
  }
  if (unit === "yd") {
    const candidateUtc = Date.UTC(secondDt.year, firstDt.month - 1, firstDt.day);
    const baseUtc = candidateUtc <= secondDt.utcMs ? candidateUtc : Date.UTC(secondDt.year - 1, firstDt.month - 1, firstDt.day);
    return Math.round((secondDt.utcMs - baseUtc) / MS_PER_DAY);
  }
  return "#NUM!";
}

function extractHmsFromScalar(rawArg: EtScalar): { hour: number; minute: number; second: number } | null {
  if (typeof rawArg === "number") {
    if (rawArg < 0 || !Number.isFinite(rawArg)) return null;
    const parts = excelSerial1900ToDateTimeParts(rawArg);
    return parts ? { hour: parts.hour, minute: parts.minute, second: parts.second } : null;
  }
  const str = String(rawArg).trim();
  if (/^\d+(?:\.\d+)?$/.test(str)) {
    const parts = excelSerial1900ToDateTimeParts(Number(str));
    return parts ? { hour: parts.hour, minute: parts.minute, second: parts.second } : null;
  }
  const timeFrac = parseTimeFractionFromString(str);
  if (timeFrac !== null) {
    const parts = excelSerial1900ToDateTimeParts(timeFrac);
    return parts ? { hour: parts.hour, minute: parts.minute, second: parts.second } : null;
  }
  const dtMatch = str.match(/(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?/);
  if (dtMatch) {
    const frac = parseTimeFractionFromString(`${dtMatch[1]}:${dtMatch[2]}:${dtMatch[3] ?? "0"}`);
    if (frac !== null) {
      const parts = excelSerial1900ToDateTimeParts(frac);
      return parts ? { hour: parts.hour, minute: parts.minute, second: parts.second } : null;
    }
  }
  const dt = new Date(str);
  return Number.isNaN(dt.getTime()) ? null : { hour: dt.getHours(), minute: dt.getMinutes(), second: dt.getSeconds() };
}

function computeShiftedMonthSerial(ymd: ParsedYmdParts, monthsDelta: number, isEndOfMonth: boolean): EtScalar {
  const totalZeroMonths = ymd.year * 12 + (ymd.month - 1) + monthsDelta;
  const targetYear = Math.floor(totalZeroMonths / 12);
  const targetMonth = ((totalZeroMonths % 12) + 12) % 12 + 1;
  if (targetYear < 1900 || targetYear > 9999) return "#NUM!";
  const isLeap = (targetYear % 4 === 0 && targetYear % 100 !== 0) || targetYear % 400 === 0;
  const monthDays = [31, isLeap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  const maxDay = monthDays[targetMonth - 1] ?? 30;
  const finalDay = isEndOfMonth ? maxDay : Math.min(ymd.day, maxDay);
  return ymdToExcelSerial1900(targetYear, targetMonth, finalDay) ?? "#NUM!";
}

const DATE_PART_OR_SHIFT_FN_NAMES = new Set([
  "HOUR", "MINUTE", "SECOND", "YEAR", "MONTH", "DAY", "WEEKDAY", "EDATE", "EOMONTH"
]);

function evaluateDatePartOrShift(fnName: string, args: EtCalcValue[]): EtScalar | null {
  if (!DATE_PART_OR_SHIFT_FN_NAMES.has(fnName)) return null;
  const rawArg = extractFirstEtScalar(args[0]);
  if (isScalarFormulaError(rawArg)) return rawArg;
  if (fnName === "HOUR" || fnName === "MINUTE" || fnName === "SECOND") {
    if (typeof rawArg === "number" && rawArg < 0) return "#NUM!";
    const hms = extractHmsFromScalar(rawArg);
    if (!hms) return "#VALUE!";
    return fnName === "HOUR" ? hms.hour : fnName === "MINUTE" ? hms.minute : hms.second;
  }
  if (typeof rawArg === "number" && rawArg < 0) return "#NUM!";
  const ymd = parseFlexibleYmd(rawArg);
  if (fnName === "YEAR") return ymd ? ymd.year : "#VALUE!";
  if (fnName === "MONTH") return ymd ? ymd.month : "#VALUE!";
  if (fnName === "DAY") return ymd ? ymd.day : "#VALUE!";
  if (fnName === "WEEKDAY") {
    if (!ymd) return "#VALUE!";
    const retType = Math.floor(coerceEtScalarToNumber(extractFirstEtScalar(args[1] ?? 1)));
    const jsDay = new Date(ymd.utcMs).getUTCDay();
    return retType === 2 ? (jsDay === 0 ? 7 : jsDay) : jsDay + 1;
  }
  if (fnName === "EDATE" || fnName === "EOMONTH") {
    const secondSc = extractFirstEtScalar(args[1] ?? 0);
    if (isScalarFormulaError(secondSc)) return secondSc;
    if (!ymd) return "#VALUE!";
    const rawDelta = coerceEtScalarToNumber(secondSc);
    if (Number.isNaN(rawDelta)) return "#VALUE!";
    return computeShiftedMonthSerial(ymd, Math.trunc(rawDelta), fnName === "EOMONTH");
  }
  return null;
}

function scalarToUpperBoolStr(val: EtScalar): string {
  return typeof val === "boolean" ? (val ? "TRUE" : "FALSE") : String(val);
}

function computeDbcsByteLen(str: string): number {
  let bytes = 0;
  for (const ch of str) bytes += (ch.codePointAt(0) ?? 0) > 0x7f ? 2 : 1;
  return bytes;
}

function searchWithExcelWildcards(needle: string, haystack: string, startZero: number): number {
  if (needle === "") return startZero;
  let pattern = "";
  for (let i = 0; i < needle.length; i += 1) {
    const ch = needle[i];
    if (ch === "~" && i + 1 < needle.length && "*?~".includes(needle[i + 1])) {
      pattern += needle[i + 1].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      i += 1;
    } else if (ch === "*") pattern += "[\\s\\S]*?";
    else if (ch === "?") pattern += "[\\s\\S]";
    else pattern += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  const match = new RegExp(pattern, "i").exec(haystack.slice(startZero));
  return match ? startZero + match.index : -1;
}

const BROADCASTABLE_TEXT_FN_SET = new Set([
  "TRIM", "CLEAN", "UPPER", "LOWER", "PROPER", "LEN", "LENB", "VALUE", "LEFT", "RIGHT", "MID", "TEXT"
]);

function broadcastTextFunctionOverMatrix(fnName: string, args: EtCalcValue[]): EtCalcValue {
  const mat = normalizeToMatrix(args[0]);
  const restArgs = args.slice(1);
  return mat.map((rowArr) =>
    rowArr.map((cellItem) => extractFirstEtScalar(evaluateExtendedTextFunctions(fnName, [cellItem, ...restArgs]) ?? "#NAME?"))
  );
}

export function evaluateExtendedTextFunctions(fnName: string, args: EtCalcValue[]): EtCalcValue | null {
  if (Array.isArray(args[0]) && BROADCASTABLE_TEXT_FN_SET.has(fnName)) {
    return broadcastTextFunctionOverMatrix(fnName, args);
  }
  const firstRaw = extractFirstEtScalar(args[0] ?? "");
  if (typeof firstRaw === "string" && firstRaw.startsWith("#")) return firstRaw;
  if (fnName !== "CONCAT" && fnName !== "CONCATENATE" && fnName !== "TEXTJOIN") {
    for (let i = 1; i < args.length; i += 1) {
      const argSc = extractFirstEtScalar(args[i]);
      if (typeof argSc === "string" && argSc.startsWith("#")) return argSc;
    }
  }
  const firstStr = scalarToUpperBoolStr(firstRaw);
  if (fnName === "LEFT" || fnName === "RIGHT") {
    const count = args[1] !== undefined ? Math.trunc(coerceEtScalarToNumber(extractFirstEtScalar(args[1]))) : 1;
    if (Number.isNaN(count) || count < 0) return "#VALUE!";
    return fnName === "LEFT" ? firstStr.slice(0, count) : firstStr.slice(Math.max(0, firstStr.length - count));
  }
  if (fnName === "MID") {
    const startOne = Math.trunc(coerceEtScalarToNumber(extractFirstEtScalar(args[1] ?? 1)));
    const count = Math.trunc(coerceEtScalarToNumber(extractFirstEtScalar(args[2] ?? 0)));
    if (Number.isNaN(startOne) || Number.isNaN(count) || startOne < 1 || count < 0) return "#VALUE!";
    return firstStr.slice(startOne - 1, startOne - 1 + count);
  }
  if (fnName === "LEN") return firstStr.length;
  if (fnName === "LENB") return computeDbcsByteLen(firstStr);
  if (fnName === "TRIM") return firstStr.replace(/^ +| +$/g, "").replace(/ {2,}/g, " ");
  if (fnName === "CLEAN") return firstStr.replace(/[\x00-\x1F]/g, "");
  if (fnName === "UPPER") return firstStr.toUpperCase();
  if (fnName === "LOWER") return firstStr.toLowerCase();
  if (fnName === "PROPER") {
    return firstStr.toLowerCase().replace(/(?:^|[^a-zA-Z])([a-zA-Z])/g, (full, ch: string) => `${full.slice(0, -1)}${ch.toUpperCase()}`);
  }
  if (fnName === "CONCAT" || fnName === "CONCATENATE") {
    const flat = args.flatMap(flattenEtValueToList);
    const firstErr = flat.find((sc) => typeof sc === "string" && sc.startsWith("#"));
    return firstErr !== undefined ? String(firstErr) : flat.map(scalarToUpperBoolStr).join("");
  }
  return evaluateTextSearchAndFormat(fnName, firstRaw, firstStr, args);
}

function evaluateTextSearchAndFormat(fnName: string, firstRaw: EtScalar, firstStr: string, args: EtCalcValue[]): EtScalar | null {
  if (fnName === "TEXTJOIN") {
    const delim = scalarToUpperBoolStr(extractFirstEtScalar(args[0] ?? ""));
    const shouldIgnoreEmpty = Boolean(extractFirstEtScalar(args[1] ?? true));
    const flat = args.slice(2).flatMap(flattenEtValueToList);
    const firstErr = flat.find((sc) => typeof sc === "string" && sc.startsWith("#"));
    if (firstErr !== undefined) return String(firstErr);
    const restItems = flat.map(scalarToUpperBoolStr);
    return (shouldIgnoreEmpty ? restItems.filter((seg) => seg !== "") : restItems).join(delim);
  }
  if (fnName === "SUBSTITUTE") {
    const oldSub = scalarToUpperBoolStr(extractFirstEtScalar(args[1] ?? ""));
    const newSub = scalarToUpperBoolStr(extractFirstEtScalar(args[2] ?? ""));
    return oldSub ? firstStr.split(oldSub).join(newSub) : firstStr;
  }
  if (fnName === "REPLACE") {
    const startOne = Math.trunc(coerceEtScalarToNumber(extractFirstEtScalar(args[1] ?? 1)));
    const lenCount = Math.trunc(coerceEtScalarToNumber(extractFirstEtScalar(args[2] ?? 0)));
    if (Number.isNaN(startOne) || Number.isNaN(lenCount) || startOne < 1 || lenCount < 0) return "#VALUE!";
    const newPart = scalarToUpperBoolStr(extractFirstEtScalar(args[3] ?? ""));
    return firstStr.slice(0, startOne - 1) + newPart + firstStr.slice(startOne - 1 + lenCount);
  }
  if (fnName === "FIND" || fnName === "SEARCH") {
    const needle = scalarToUpperBoolStr(extractFirstEtScalar(args[0] ?? ""));
    const haystack = scalarToUpperBoolStr(extractFirstEtScalar(args[1] ?? ""));
    const startOne = args[2] !== undefined ? Math.trunc(coerceEtScalarToNumber(extractFirstEtScalar(args[2]))) : 1;
    if (Number.isNaN(startOne) || startOne < 1 || (needle !== "" && startOne > haystack.length) || startOne > haystack.length + 1) {
      return "#VALUE!";
    }
    const pos = fnName === "FIND"
      ? haystack.indexOf(needle, startOne - 1)
      : searchWithExcelWildcards(needle, haystack, startOne - 1);
    return pos >= 0 ? pos + 1 : "#VALUE!";
  }
  return evaluateTextComparisonOrCode(fnName, firstRaw, firstStr, args);
}

function evaluateTextComparisonOrCode(fnName: string, firstRaw: EtScalar, firstStr: string, args: EtCalcValue[]): EtScalar | null {
  if (fnName === "EXACT") return firstStr === scalarToUpperBoolStr(extractFirstEtScalar(args[1] ?? ""));
  if (fnName === "REPT") {
    const repCnt = Math.trunc(coerceEtScalarToNumber(extractFirstEtScalar(args[1] ?? 1)));
    return Number.isNaN(repCnt) || repCnt < 0 ? "#VALUE!" : firstStr.repeat(repCnt);
  }
  if (fnName === "VALUE") {
    if (!firstStr.trim()) return "#VALUE!";
    const num = coerceEtScalarToNumber(firstStr);
    return Number.isNaN(num) ? "#VALUE!" : num;
  }
  if (fnName === "TEXT") return applyFormulaTextFunction(firstRaw, String(extractFirstEtScalar(args[1] ?? "")));
  if (fnName === "CHAR") return String.fromCharCode(Math.max(1, Math.floor(coerceEtScalarToNumber(firstStr))));
  if (fnName === "CODE") return firstStr ? firstStr.charCodeAt(0) : "#VALUE!";
  return null;
}

function applyFormulaTextFunction(firstRaw: EtScalar, fmtPattern: string): string {
  const cleanFmt = fmtPattern.trim();
  if (!cleanFmt) return "";
  if (typeof firstRaw === "number") {
    return formatScalarByOoxmlNumFmtCode(firstRaw, cleanFmt);
  }
  if (typeof firstRaw === "boolean") {
    return firstRaw ? "TRUE" : "FALSE";
  }
  const rawStr = firstRaw;
  if (cleanFmt === "0-00-00" && /^\d{8}$/.test(rawStr)) {
    return `${rawStr.slice(0, 4)}-${rawStr.slice(4, 6)}-${rawStr.slice(6, 8)}`;
  }
  if (isDateOrTimeFormatSection(cleanFmt) && !/^[+-]?\d+(?:\.\d+)?$/.test(rawStr.trim())) {
    const ymd = parseFlexibleYmd(rawStr);
    if (ymd) {
      const serial = ymdToExcelSerial1900(ymd.year, ymd.month, ymd.day);
      if (serial !== null) {
        const hms = extractHmsFromScalar(rawStr);
        const frac = hms ? (hms.hour * 3600 + hms.minute * 60 + hms.second) / 86_400 : 0;
        return formatScalarByOoxmlNumFmtCode(serial + frac, cleanFmt);
      }
    }
    const pureTimeFrac = parseTimeFractionFromString(rawStr.trim());
    if (pureTimeFrac !== null) {
      return formatScalarByOoxmlNumFmtCode(pureTimeFrac, cleanFmt);
    }
  }
  const numVal = rawStr.trim() !== "" && isSafeComparableNumericText(rawStr) ? coerceEtScalarToNumber(rawStr) : Number.NaN;
  return !Number.isNaN(numVal)
    ? formatScalarByOoxmlNumFmtCode(numVal, cleanFmt)
    : formatScalarByOoxmlNumFmtCode(rawStr, cleanFmt);
}

function evaluatePmtFunction(args: EtCalcValue[]): EtScalar {
  const errInPmt = findFirstErrorInCalcArgs(args);
  if (errInPmt) return errInPmt;
  const rate = coerceEtScalarToNumber(extractFirstEtScalar(args[0]));
  const nper = coerceEtScalarToNumber(extractFirstEtScalar(args[1]));
  const pv = coerceEtScalarToNumber(extractFirstEtScalar(args[2]));
  const fv = coerceEtScalarToNumber(extractFirstEtScalar(args[3] ?? 0));
  const payType = coerceEtScalarToNumber(extractFirstEtScalar(args[4] ?? 0)) !== 0 ? 1 : 0;
  if (Number.isNaN(rate) || Number.isNaN(nper) || Number.isNaN(pv) || Number.isNaN(fv)) return "#VALUE!";
  if (nper === 0) return "#NUM!";
  if (rate === 0) return -((pv + fv) / nper);
  const factor = (1 + rate) ** nper;
  return -((rate * (fv + pv * factor)) / ((1 + rate * payType) * (factor - 1)));
}

export function evaluateInfoAndFinanceFunctions(
  fnName: string,
  args: EtCalcValue[],
  rangeMetas?: Array<EtRangeRefMeta | null>,
  resolveRawFormula?: (coord: string, sheetName?: string) => string
): EtScalar | null {
  const val = extractFirstEtScalar(args[0] ?? "");
  if (fnName === "ISBLANK") {
    const meta = rangeMetas?.[0];
    if (meta && meta.startCoord === meta.endCoord && resolveRawFormula) {
      return resolveRawFormula(meta.startCoord, meta.sheetName) === "";
    }
    return args.length === 0 ? false : val === "" && Boolean(meta);
  }
  if (fnName === "ISERROR") return typeof val === "string" && val.startsWith("#");
  if (fnName === "ISNA") return val === "#N/A";
  if (fnName === "ISNUMBER") return typeof val === "number" && !Number.isNaN(val) && Number.isFinite(val);
  if (fnName === "ISTEXT") return typeof val === "string" && !val.startsWith("#");
  if (fnName === "ISLOGICAL") return typeof val === "boolean";
  if (fnName === "NA") return "#N/A";
  if (fnName === "PMT") return evaluatePmtFunction(args);
  if (fnName === "NPV") {
    const errInNpv = findFirstErrorInCalcArgs(args);
    if (errInNpv) return errInNpv;
    const rate = coerceEtScalarToNumber(extractFirstEtScalar(args[0]));
    if (Number.isNaN(rate)) return "#VALUE!";
    if (rate === -1) return "#DIV/0!";
    const cashFlows = collectNumericList(args.slice(1), rangeMetas?.slice(1));
    return cashFlows.reduce((acc, cash, idx) => acc + cash / (1 + rate) ** (idx + 1), 0);
  }
  return null;
}
