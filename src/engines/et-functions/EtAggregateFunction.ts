import {
  coerceEtScalarToNumber,
  extractFirstEtScalar,
  type EtCalcValue,
  type EtScalar
} from "../EtExtendedFunctions";

const ET_ERROR_PREFIXES = new Set([
  "#DIV/0!", "#N/A", "#NAME?", "#NULL!", "#NUM!", "#REF!", "#VALUE!", "#CALC!", "#SPILL!", "#GETTING_DATA"
]);

function isEtErrorString(val: string): boolean {
  return ET_ERROR_PREFIXES.has(val.trim().toUpperCase());
}

const MIN_AGGREGATE_FUNC = 1;
const MAX_AGGREGATE_FUNC = 19;
const MAX_AGGREGATE_OPTION = 7;

function shouldIgnoreErrorsForOption(optionCode: number): boolean {
  return optionCode === 2 || optionCode === 3 || optionCode === 6 || optionCode === 7;
}

function collectAggregateScalars(
  valueArgs: readonly EtCalcValue[],
  ignoreErrors: boolean
): { nums: number[]; nonEmptyCount: number; firstError: string | null } {
  const nums: number[] = [];
  let nonEmptyCount = 0;
  for (const arg of valueArgs) {
    const flatItems: EtScalar[] = Array.isArray(arg)
      ? arg.flatMap((row) => (Array.isArray(row) ? row : [row]))
      : [arg];
    for (const item of flatItems) {
      if (typeof item === "string" && isEtErrorString(item)) {
        if (!ignoreErrors) return { nums, nonEmptyCount, firstError: item };
        continue;
      }
      if (item === "" || item === null || item === undefined) continue;
      nonEmptyCount += 1;
      if (typeof item === "number" && Number.isFinite(item)) {
        nums.push(item);
      } else if (typeof item === "boolean" && !Array.isArray(arg)) {
        nums.push(item ? 1 : 0);
      }
    }
  }
  return { nums, nonEmptyCount, firstError: null };
}

function computeVariance(nums: readonly number[], isSample: boolean): EtScalar {
  const count = nums.length;
  if (isSample ? count < 2 : count < 1) return "#DIV/0!";
  const mean = nums.reduce((acc, cur) => acc + cur, 0) / count;
  const sumSq = nums.reduce((acc, cur) => acc + (cur - mean) ** 2, 0);
  return sumSq / (isSample ? count - 1 : count);
}

function computeModeSingle(nums: readonly number[]): EtScalar {
  const counts = new Map<number, number>();
  let bestVal = 0;
  let bestFreq = 1;
  for (const numVal of nums) {
    const nextFreq = (counts.get(numVal) ?? 0) + 1;
    counts.set(numVal, nextFreq);
    if (nextFreq > bestFreq) {
      bestFreq = nextFreq;
      bestVal = numVal;
    }
  }
  return bestFreq > 1 ? bestVal : "#N/A";
}

function computePercentile(sortedNums: readonly number[], ratio: number, isExclusive: boolean): EtScalar {
  const count = sortedNums.length;
  if (count === 0) return "#NUM!";
  if (isExclusive) {
    if (ratio <= 0 || ratio >= 1) return "#NUM!";
    const pos = ratio * (count + 1) - 1;
    if (pos < 0 || pos > count - 1) return "#NUM!";
    const lowIdx = Math.floor(pos);
    const frac = pos - lowIdx;
    return sortedNums[lowIdx]! + frac * ((sortedNums[lowIdx + 1] ?? sortedNums[lowIdx]!) - sortedNums[lowIdx]!);
  }
  if (ratio < 0 || ratio > 1) return "#NUM!";
  const pos = ratio * (count - 1);
  const lowIdx = Math.floor(pos);
  const frac = pos - lowIdx;
  return sortedNums[lowIdx]! + frac * ((sortedNums[lowIdx + 1] ?? sortedNums[lowIdx]!) - sortedNums[lowIdx]!);
}

function evaluateOrderStatisticAggregate(funcNum: number, nums: readonly number[], kParam: number): EtScalar {
  if (!Number.isFinite(kParam)) return "#VALUE!";
  const sorted = [...nums].sort((leftVal, rightVal) => leftVal - rightVal);
  if (funcNum === 14 || funcNum === 15) {
    const rank = Math.trunc(kParam);
    if (rank < 1 || rank > sorted.length) return "#NUM!";
    return funcNum === 14 ? sorted[sorted.length - rank]! : sorted[rank - 1]!;
  }
  if (funcNum === 16) return computePercentile(sorted, kParam, false);
  if (funcNum === 17) {
    const quart = Math.trunc(kParam);
    if (quart < 0 || quart > 4) return "#NUM!";
    return computePercentile(sorted, quart / 4, false);
  }
  if (funcNum === 18) return computePercentile(sorted, kParam, true);
  const quartExc = Math.trunc(kParam);
  if (quartExc < 1 || quartExc > 3) return "#NUM!";
  return computePercentile(sorted, quartExc / 4, true);
}

function evaluateBasicAggregate(funcNum: number, nums: readonly number[], nonEmptyCount: number): EtScalar {
  if (funcNum === 1) return nums.length === 0 ? "#DIV/0!" : nums.reduce((acc, cur) => acc + cur, 0) / nums.length;
  if (funcNum === 2) return nums.length;
  if (funcNum === 3) return nonEmptyCount;
  if (funcNum === 4) return nums.length === 0 ? 0 : Math.max(...nums);
  if (funcNum === 5) return nums.length === 0 ? 0 : Math.min(...nums);
  if (funcNum === 6) return nums.length === 0 ? 0 : nums.reduce((acc, cur) => acc * cur, 1);
  if (funcNum === 7 || funcNum === 8) {
    const variance = computeVariance(nums, funcNum === 7);
    return typeof variance === "number" ? Math.sqrt(variance) : variance;
  }
  if (funcNum === 9) return nums.reduce((acc, cur) => acc + cur, 0);
  if (funcNum === 10 || funcNum === 11) return computeVariance(nums, funcNum === 10);
  if (funcNum === 12) {
    if (nums.length === 0) return "#NUM!";
    const sorted = [...nums].sort((leftVal, rightVal) => leftVal - rightVal);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
  }
  return computeModeSingle(nums);
}

/** 对齐电子表格核心 AGGREGATE(function_num, options, ref1, [ref2/k], ...) 1..19 全算子与 0..7 控制位。 */
export function evaluateEtAggregateFunction(args: EtCalcValue[]): EtScalar {
  if (args.length < 3) return "#VALUE!";
  const funcNum = Math.trunc(coerceEtScalarToNumber(extractFirstEtScalar(args[0])));
  const optionCode = Math.trunc(coerceEtScalarToNumber(extractFirstEtScalar(args[1])));
  if (!Number.isFinite(funcNum) || funcNum < MIN_AGGREGATE_FUNC || funcNum > MAX_AGGREGATE_FUNC) {
    return "#VALUE!";
  }
  if (!Number.isFinite(optionCode) || optionCode < 0 || optionCode > MAX_AGGREGATE_OPTION) {
    return "#VALUE!";
  }
  const isOrderStat = funcNum >= 14;
  if (isOrderStat && args.length < 4) return "#VALUE!";
  const dataArgs = isOrderStat ? [args[2]!] : args.slice(2);
  const collected = collectAggregateScalars(dataArgs, shouldIgnoreErrorsForOption(optionCode));
  if (collected.firstError !== null) return collected.firstError;
  if (isOrderStat) {
    const rawK = extractFirstEtScalar(args[3]);
    if (typeof rawK === "string" && isEtErrorString(rawK)) return rawK;
    return evaluateOrderStatisticAggregate(funcNum, collected.nums, coerceEtScalarToNumber(rawK));
  }
  return evaluateBasicAggregate(funcNum, collected.nums, collected.nonEmptyCount);
}
