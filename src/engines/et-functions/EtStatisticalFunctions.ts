/**
 * 电子表格 (ET) 高级统计、分位数、相关回归与概率分布函数库
 */

import {
  coerceEtScalarToNumber,
  collectNumericList,
  extractFirstEtScalar,
  flattenEtValueToList,
  isScalarFormulaError,
  matchesExcelCriteria,
  validateMultiCriteriaArgs,
  type EtCalcValue,
  type EtScalar
} from "../EtExtendedFunctions";

export const STATISTICAL_FUNCTION_NAMES: readonly string[] = [
  "STDEV.P", "STDEVP", "STDEVA", "STDEVPA", "VAR.P", "VARP", "VARA", "VARPA",
  "DEVSQ", "AVEDEV", "GEOMEAN", "HARMEAN", "TRIMMEAN", "KURT", "SKEW", "SKEW.P",
  "PERCENTILE", "PERCENTILE.INC", "PERCENTILE.EXC",
  "QUARTILE", "QUARTILE.INC", "QUARTILE.EXC",
  "PERCENTRANK", "PERCENTRANK.INC", "PERCENTRANK.EXC", "RANK.AVG",
  "MODE", "MODE.SNGL", "MODE.MULT",
  "CORREL", "PEARSON", "COVARIANCE.P", "COVARIANCE.S", "COVAR",
  "SLOPE", "INTERCEPT", "RSQ", "STEYX", "FORECAST", "FORECAST.LINEAR",
  "TREND", "GROWTH", "FREQUENCY", "PROB", "PERMUT", "PERMUTATIONA",
  "FISHER", "FISHERINV", "STANDARDIZE",
  "NORM.DIST", "NORMDIST", "NORM.S.DIST", "NORMSDIST",
  "NORM.INV", "NORMINV", "NORM.S.INV", "NORMSINV", "GAUSS", "PHI",
  "CONFIDENCE", "CONFIDENCE.NORM",
  "BINOM.DIST", "BINOMDIST", "POISSON.DIST", "POISSON",
  "EXPON.DIST", "EXPONDIST", "WEIBULL.DIST", "WEIBULL",
  "GAMMA", "GAMMALN", "GAMMALN.PRECISE", "MAXIFS", "MINIFS"
];

export function coerceEtScalarToBoolean(raw: EtScalar | undefined, defaultVal = false): boolean {
  if (raw === undefined) return defaultVal;
  if (typeof raw === "boolean") return raw;
  if (typeof raw === "number") return raw !== 0 && !Number.isNaN(raw);
  const norm = String(raw).trim().toUpperCase();
  if (norm === "") return defaultVal;
  if (norm === "FALSE" || norm === "0") return false;
  if (norm === "TRUE" || norm === "1") return true;
  const parsed = Number(norm);
  if (!Number.isNaN(parsed)) return parsed !== 0;
  return Boolean(raw);
}

export function computeErrorFunctionApprox(inputX: number): number {
  const sign = inputX < 0 ? -1 : 1;
  const absX = Math.abs(inputX);
  const invTerm = 1 / (1 + 0.3275911 * absX);
  const poly =
    (((((1.061405429 * invTerm - 1.453152027) * invTerm) + 1.421413741) * invTerm - 0.284496736) * invTerm +
      0.254829592) *
    invTerm;
  return sign * (1 - poly * Math.exp(-absX * absX));
}

function approximateInverseStdNormal(prob: number): number {
  if (prob <= 0 || prob >= 1) return Number.NaN;
  const tailFlag = prob < 0.5 ? -1 : 1;
  const symProb = prob < 0.5 ? prob : 1 - prob;
  const rootT = Math.sqrt(-2 * Math.log(symProb));
  const numer = 2.515517 + 0.802853 * rootT + 0.010328 * rootT * rootT;
  const denom = 1 + 1.432788 * rootT + 0.189269 * rootT * rootT + 0.001308 * rootT ** 3;
  return tailFlag * (rootT - numer / denom);
}

function computeGammaLnLanczos(inputZ: number): number {
  const coeffs = [
    76.18009172947146, -86.50532032941677, 24.01409824083091,
    -1.231739572450155, 0.001208650973866179, -0.000005395239384953
  ];
  let sumSeries = 1.000000000190015;
  for (let i = 0; i < coeffs.length; i += 1) {
    sumSeries += coeffs[i] / (inputZ + i + 1);
  }
  const shifted = inputZ + 5.5;
  return (inputZ + 0.5) * Math.log(shifted) - shifted + Math.log((2.5066282746310005 * sumSeries) / inputZ);
}

function evaluateDispersionAndMeans(fnName: string, args: EtCalcValue[]): EtScalar | null {
  const nums = collectNumericList(args);
  if (fnName === "VAR.P" || fnName === "VARP" || fnName === "VARPA" || fnName === "STDEV.P" || fnName === "STDEVP" || fnName === "STDEVPA") {
    if (nums.length === 0) return "#DIV/0!";
    const mean = nums.reduce((acc, cur) => acc + cur, 0) / nums.length;
    const popVar = nums.reduce((acc, cur) => acc + (cur - mean) ** 2, 0) / nums.length;
    return fnName.startsWith("STDEV") ? Math.sqrt(popVar) : popVar;
  }
  if (fnName === "VARA" || fnName === "STDEVA") {
    if (nums.length < 2) return "#DIV/0!";
    const mean = nums.reduce((acc, cur) => acc + cur, 0) / nums.length;
    const sampleVar = nums.reduce((acc, cur) => acc + (cur - mean) ** 2, 0) / (nums.length - 1);
    return fnName === "STDEVA" ? Math.sqrt(sampleVar) : sampleVar;
  }
  if (fnName === "DEVSQ" || fnName === "AVEDEV") {
    if (nums.length === 0) return "#NUM!";
    const mean = nums.reduce((acc, cur) => acc + cur, 0) / nums.length;
    if (fnName === "DEVSQ") return nums.reduce((acc, cur) => acc + (cur - mean) ** 2, 0);
    return nums.reduce((acc, cur) => acc + Math.abs(cur - mean), 0) / nums.length;
  }
  return evaluateSpecialMeansAndMoments(fnName, args, nums);
}

function evaluateSkewnessAndKurtosis(fnName: string, nums: number[]): EtScalar | null {
  if (fnName === "SKEW.P") {
    if (nums.length < 3) return "#DIV/0!";
    const mean = nums.reduce((acc, cur) => acc + cur, 0) / nums.length;
    const popStdDev = Math.sqrt(nums.reduce((acc, cur) => acc + (cur - mean) ** 2, 0) / nums.length);
    if (popStdDev === 0) return "#DIV/0!";
    return nums.reduce((acc, cur) => acc + ((cur - mean) / popStdDev) ** 3, 0) / nums.length;
  }
  if (fnName === "SKEW" || fnName === "KURT") {
    if (nums.length < 3) return "#DIV/0!";
    const mean = nums.reduce((acc, cur) => acc + cur, 0) / nums.length;
    const stdDev = Math.sqrt(nums.reduce((acc, cur) => acc + (cur - mean) ** 2, 0) / (nums.length - 1));
    if (stdDev === 0) return "#DIV/0!";
    const cubedSum = nums.reduce((acc, cur) => acc + ((cur - mean) / stdDev) ** 3, 0);
    if (fnName === "KURT") {
      if (nums.length < 4) return "#DIV/0!";
      const fourthSum = nums.reduce((acc, cur) => acc + ((cur - mean) / stdDev) ** 4, 0);
      const countN = nums.length;
      return ((countN * (countN + 1)) / ((countN - 1) * (countN - 2) * (countN - 3))) * fourthSum - (3 * (countN - 1) ** 2) / ((countN - 2) * (countN - 3));
    }
    return (nums.length / ((nums.length - 1) * (nums.length - 2))) * cubedSum;
  }
  return null;
}

function evaluateSpecialMeansAndMoments(fnName: string, args: EtCalcValue[], nums: number[]): EtScalar | null {
  if (fnName === "GEOMEAN") {
    if (nums.length === 0 || nums.some((valItem) => valItem <= 0)) return "#NUM!";
    const logSum = nums.reduce((acc, cur) => acc + Math.log(cur), 0);
    return Math.exp(logSum / nums.length);
  }
  if (fnName === "HARMEAN") {
    if (nums.length === 0 || nums.some((valItem) => valItem <= 0)) return "#NUM!";
    const invSum = nums.reduce((acc, cur) => acc + 1 / cur, 0);
    return nums.length / invSum;
  }
  if (fnName === "TRIMMEAN") {
    const arrNums = collectNumericList([args[0]]).sort((left, right) => left - right);
    const pct = coerceEtScalarToNumber(extractFirstEtScalar(args[1] ?? 0));
    if (arrNums.length === 0 || pct < 0 || pct >= 1) return "#NUM!";
    const cutEach = Math.floor((arrNums.length * pct) / 2);
    const trimmed = arrNums.slice(cutEach, arrNums.length - cutEach);
    return trimmed.length === 0 ? "#NUM!" : trimmed.reduce((acc, cur) => acc + cur, 0) / trimmed.length;
  }
  return evaluateSkewnessAndKurtosis(fnName, nums);
}

function computeLinearPercentile(sorted: number[], pctVal: number, isExclusive: boolean): EtScalar {
  if (sorted.length === 0) return "#NUM!";
  if (isExclusive) {
    if (pctVal <= 0 || pctVal >= 1) return "#NUM!";
    const rankPos = pctVal * (sorted.length + 1) - 1;
    if (rankPos < 0 || rankPos > sorted.length - 1) return "#NUM!";
    const loIdx = Math.floor(rankPos);
    const frac = rankPos - loIdx;
    return sorted[loIdx] + frac * ((sorted[loIdx + 1] ?? sorted[loIdx]) - sorted[loIdx]);
  }
  if (pctVal < 0 || pctVal > 1) return "#NUM!";
  const pos = pctVal * (sorted.length - 1);
  const loIdx = Math.floor(pos);
  const frac = pos - loIdx;
  return sorted[loIdx] + frac * ((sorted[loIdx + 1] ?? sorted[loIdx]) - sorted[loIdx]);
}

function evaluatePercentilesAndMode(fnName: string, args: EtCalcValue[]): EtScalar | null {
  if (fnName.startsWith("PERCENTILE")) {
    const sorted = collectNumericList([args[0]]).sort((left, right) => left - right);
    const pctVal = coerceEtScalarToNumber(extractFirstEtScalar(args[1]));
    return computeLinearPercentile(sorted, pctVal, fnName.endsWith(".EXC"));
  }
  if (fnName.startsWith("QUARTILE")) {
    const sorted = collectNumericList([args[0]]).sort((left, right) => left - right);
    const quart = Math.floor(coerceEtScalarToNumber(extractFirstEtScalar(args[1])));
    return computeLinearPercentile(sorted, quart * 0.25, fnName.endsWith(".EXC"));
  }
  if (fnName.startsWith("PERCENTRANK")) {
    const sorted = collectNumericList([args[0]]).sort((left, right) => left - right);
    const targetX = coerceEtScalarToNumber(extractFirstEtScalar(args[1]));
    if (sorted.length < 2 || targetX < sorted[0] || targetX > sorted[sorted.length - 1]) return "#N/A";
    const belowCount = sorted.filter((valItem) => valItem < targetX).length;
    return Number((belowCount / (sorted.length - 1)).toFixed(3));
  }
  return evaluateRankAvgAndMode(fnName, args);
}

function evaluateRankAvgAndMode(fnName: string, args: EtCalcValue[]): EtScalar | null {
  if (fnName === "RANK.AVG") {
    const target = coerceEtScalarToNumber(extractFirstEtScalar(args[0]));
    const refNums = collectNumericList([args[1]]);
    const isAsc = coerceEtScalarToNumber(extractFirstEtScalar(args[2] ?? 0)) !== 0;
    const sorted = [...refNums].sort((left, right) => (isAsc ? left - right : right - left));
    const matches: number[] = [];
    sorted.forEach((valItem, idx) => { if (valItem === target) matches.push(idx + 1); });
    return matches.length > 0 ? matches.reduce((acc, cur) => acc + cur, 0) / matches.length : "#N/A";
  }
  if (fnName === "MODE" || fnName === "MODE.SNGL" || fnName === "MODE.MULT") {
    const nums = collectNumericList(args);
    const counts = new Map<number, number>();
    let bestNum = Number.NaN;
    let maxFreq = 1;
    for (const numVal of nums) {
      const nextCount = (counts.get(numVal) ?? 0) + 1;
      counts.set(numVal, nextCount);
      if (nextCount > maxFreq) { maxFreq = nextCount; bestNum = numVal; }
    }
    return maxFreq > 1 ? bestNum : "#N/A";
  }
  return null;
}

function computeBivariateStats(knownY: number[], knownX: number[]): {
  meanX: number; meanY: number; covPop: number; covSample: number; slopeB: number; interceptA: number; rValue: number;
} | null {
  const countN = Math.min(knownY.length, knownX.length);
  if (countN < 2) return null;
  const meanX = knownX.slice(0, countN).reduce((acc, cur) => acc + cur, 0) / countN;
  const meanY = knownY.slice(0, countN).reduce((acc, cur) => acc + cur, 0) / countN;
  let sumXY = 0;
  let sumXX = 0;
  let sumYY = 0;
  for (let i = 0; i < countN; i += 1) {
    const dx = knownX[i] - meanX;
    const dy = knownY[i] - meanY;
    sumXY += dx * dy;
    sumXX += dx * dx;
    sumYY += dy * dy;
  }
  const slopeB = sumXX === 0 ? 0 : sumXY / sumXX;
  const denom = Math.sqrt(sumXX * sumYY);
  return {
    meanX, meanY,
    covPop: sumXY / countN,
    covSample: sumXY / (countN - 1),
    slopeB,
    interceptA: meanY - slopeB * meanX,
    rValue: denom === 0 ? 0 : sumXY / denom
  };
}

function evaluateCorrelationAndRegression(fnName: string, args: EtCalcValue[]): EtScalar | null {
  if (fnName === "FORECAST" || fnName === "FORECAST.LINEAR") {
    const targetX = coerceEtScalarToNumber(extractFirstEtScalar(args[0]));
    const stats = computeBivariateStats(collectNumericList([args[1]]), collectNumericList([args[2]]));
    return stats ? stats.interceptA + stats.slopeB * targetX : "#N/A";
  }
  if (["CORREL", "PEARSON", "COVARIANCE.P", "COVAR", "COVARIANCE.S", "SLOPE", "INTERCEPT", "RSQ", "STEYX", "TREND", "GROWTH"].includes(fnName)) {
    const knownY = collectNumericList([args[0]]);
    const knownX = args[1] !== undefined ? collectNumericList([args[1]]) : knownY.map((_valUnused, idx) => idx + 1);
    const stats = computeBivariateStats(knownY, knownX);
    if (!stats) return "#DIV/0!";
    if (fnName === "CORREL" || fnName === "PEARSON") return stats.rValue;
    if (fnName === "COVARIANCE.P" || fnName === "COVAR") return stats.covPop;
    if (fnName === "COVARIANCE.S") return stats.covSample;
    if (fnName === "SLOPE") return stats.slopeB;
    if (fnName === "INTERCEPT") return stats.interceptA;
    if (fnName === "RSQ") return stats.rValue ** 2;
    if (fnName === "TREND") return stats.interceptA + stats.slopeB * (args[2] !== undefined ? coerceEtScalarToNumber(extractFirstEtScalar(args[2])) : knownX[0]);
    if (fnName === "GROWTH") return Math.exp(stats.interceptA + stats.slopeB);
    const sse = knownY.reduce((acc, yVal, i) => acc + (yVal - (stats.interceptA + stats.slopeB * knownX[i])) ** 2, 0);
    return knownY.length > 2 ? Math.sqrt(sse / (knownY.length - 2)) : "#DIV/0!";
  }
  return null;
}

function evaluateNormalAndZDistributions(fnName: string, args: EtCalcValue[]): EtScalar | null {
  const firstVal = coerceEtScalarToNumber(extractFirstEtScalar(args[0] ?? 0));
  if (fnName === "FISHER") return Math.abs(firstVal) >= 1 ? "#NUM!" : 0.5 * Math.log((1 + firstVal) / (1 - firstVal));
  if (fnName === "FISHERINV") return (Math.exp(2 * firstVal) - 1) / (Math.exp(2 * firstVal) + 1);
  if (fnName === "STANDARDIZE") {
    const mean = coerceEtScalarToNumber(extractFirstEtScalar(args[1]));
    const stdDev = coerceEtScalarToNumber(extractFirstEtScalar(args[2]));
    return stdDev <= 0 ? "#NUM!" : (firstVal - mean) / stdDev;
  }
  if (fnName === "PHI") return Math.exp(-0.5 * firstVal * firstVal) / Math.sqrt(2 * Math.PI);
  if (fnName === "GAUSS") return 0.5 * computeErrorFunctionApprox(firstVal / Math.SQRT2);
  if (fnName === "NORM.S.DIST" || fnName === "NORMSDIST") {
    const isCum = coerceEtScalarToBoolean(args[1] !== undefined ? extractFirstEtScalar(args[1]) : undefined, true);
    return isCum
      ? 0.5 * (1 + computeErrorFunctionApprox(firstVal / Math.SQRT2))
      : Math.exp(-0.5 * firstVal * firstVal) / Math.sqrt(2 * Math.PI);
  }
  if (fnName === "NORM.S.INV" || fnName === "NORMSINV") {
    const zScore = approximateInverseStdNormal(firstVal);
    return Number.isNaN(zScore) ? "#NUM!" : zScore;
  }
  return evaluateParameterizedDistributions(fnName, args, firstVal);
}

function evaluateParameterizedDistributions(fnName: string, args: EtCalcValue[], firstVal: number): EtScalar | null {
  if (fnName === "NORM.DIST" || fnName === "NORMDIST") {
    const mean = coerceEtScalarToNumber(extractFirstEtScalar(args[1]));
    const stdDev = coerceEtScalarToNumber(extractFirstEtScalar(args[2]));
    const isCum = coerceEtScalarToBoolean(args[3] !== undefined ? extractFirstEtScalar(args[3]) : undefined, true);
    if (stdDev <= 0) return "#NUM!";
    const zVal = (firstVal - mean) / stdDev;
    return isCum
      ? 0.5 * (1 + computeErrorFunctionApprox(zVal / Math.SQRT2))
      : Math.exp(-0.5 * zVal * zVal) / (stdDev * Math.sqrt(2 * Math.PI));
  }
  if (fnName === "NORM.INV" || fnName === "NORMINV") {
    const mean = coerceEtScalarToNumber(extractFirstEtScalar(args[1]));
    const stdDev = coerceEtScalarToNumber(extractFirstEtScalar(args[2]));
    const zVal = approximateInverseStdNormal(firstVal);
    return stdDev <= 0 || Number.isNaN(zVal) ? "#NUM!" : mean + stdDev * zVal;
  }
  if (fnName === "CONFIDENCE" || fnName === "CONFIDENCE.NORM") {
    const stdDev = coerceEtScalarToNumber(extractFirstEtScalar(args[1]));
    const sizeN = coerceEtScalarToNumber(extractFirstEtScalar(args[2]));
    if (firstVal <= 0 || firstVal >= 1 || stdDev <= 0 || sizeN < 1) return "#NUM!";
    return approximateInverseStdNormal(1 - firstVal / 2) * (stdDev / Math.sqrt(sizeN));
  }
  return evaluateDiscreteAndContinuousDist(fnName, args, firstVal);
}

function evaluateDiscreteAndContinuousDist(fnName: string, args: EtCalcValue[], firstVal: number): EtScalar | null {
  if (fnName === "PERMUT" || fnName === "PERMUTATIONA") {
    const countN = Math.floor(firstVal);
    const chosenK = Math.floor(coerceEtScalarToNumber(extractFirstEtScalar(args[1])));
    if (countN < 0 || chosenK < 0) return "#NUM!";
    if (fnName === "PERMUTATIONA") return countN ** chosenK;
    if (chosenK > countN) return "#NUM!";
    let res = 1;
    for (let i = 0; i < chosenK; i += 1) res *= countN - i;
    return res;
  }
  if (fnName === "POISSON.DIST" || fnName === "POISSON") {
    const mean = coerceEtScalarToNumber(extractFirstEtScalar(args[1]));
    const isCum = coerceEtScalarToBoolean(args[2] !== undefined ? extractFirstEtScalar(args[2]) : undefined, false);
    const maxK = Math.floor(firstVal);
    if (maxK < 0 || mean < 0) return "#NUM!";
    let sumProb = 0;
    let term = Math.exp(-mean);
    for (let i = 0; i <= maxK; i += 1) {
      if (i > 0) term *= mean / i;
      if (isCum || i === maxK) sumProb += term;
    }
    return sumProb;
  }
  return evaluateExponWeibullGammaAndIfs(fnName, args, firstVal);
}

function evaluateExponWeibullGammaAndIfs(fnName: string, args: EtCalcValue[], firstVal: number): EtScalar | null {
  if (fnName === "BINOM.DIST" || fnName === "BINOMDIST") {
    const trials = Math.floor(coerceEtScalarToNumber(extractFirstEtScalar(args[1])));
    const probP = coerceEtScalarToNumber(extractFirstEtScalar(args[2]));
    const isCum = coerceEtScalarToBoolean(args[3] !== undefined ? extractFirstEtScalar(args[3]) : undefined, false);
    const succS = Math.floor(firstVal);
    if (succS < 0 || succS > trials || probP < 0 || probP > 1) return "#NUM!";
    let total = 0;
    for (let i = isCum ? 0 : succS; i <= succS; i += 1) {
      const logComb = computeGammaLnLanczos(trials + 1) - computeGammaLnLanczos(i + 1) - computeGammaLnLanczos(trials - i + 1);
      total += Math.exp(logComb) * probP ** i * (1 - probP) ** (trials - i);
    }
    return total;
  }
  if (fnName === "EXPON.DIST" || fnName === "EXPONDIST") {
    const lambda = coerceEtScalarToNumber(extractFirstEtScalar(args[1]));
    const isCum = coerceEtScalarToBoolean(args[2] !== undefined ? extractFirstEtScalar(args[2]) : undefined, true);
    if (firstVal < 0 || lambda <= 0) return "#NUM!";
    return isCum ? 1 - Math.exp(-lambda * firstVal) : lambda * Math.exp(-lambda * firstVal);
  }
  if (fnName === "WEIBULL.DIST" || fnName === "WEIBULL") {
    const alpha = coerceEtScalarToNumber(extractFirstEtScalar(args[1]));
    const beta = coerceEtScalarToNumber(extractFirstEtScalar(args[2]));
    const isCum = coerceEtScalarToBoolean(args[3] !== undefined ? extractFirstEtScalar(args[3]) : undefined, true);
    if (firstVal < 0 || alpha <= 0 || beta <= 0) return "#NUM!";
    return isCum
      ? 1 - Math.exp(-((firstVal / beta) ** alpha))
      : (alpha / beta ** alpha) * firstVal ** (alpha - 1) * Math.exp(-((firstVal / beta) ** alpha));
  }
  return evaluateGammaFreqProbAndMaxMinIfs(fnName, args, firstVal);
}

function evaluateMaxOrMinIfs(fnName: string, args: EtCalcValue[]): EtScalar {
  const argErr = validateMultiCriteriaArgs(args);
  if (argErr) return argErr;
  const targetVals = flattenEtValueToList(args[0]);
  const critPairs: Array<{ vals: EtScalar[]; crit: EtScalar }> = [];
  for (let j = 1; j + 1 < args.length; j += 2) {
    critPairs.push({ vals: flattenEtValueToList(args[j]), crit: extractFirstEtScalar(args[j + 1]) });
  }
  const matched: number[] = [];
  for (let i = 0; i < targetVals.length; i += 1) {
    let isOk = true;
    for (const pair of critPairs) {
      if (!matchesExcelCriteria(pair.vals[i] ?? "", pair.crit)) {
        isOk = false;
        break;
      }
    }
    if (!isOk) continue;
    const cand = targetVals[i];
    if (isScalarFormulaError(cand)) return cand;
    if (typeof cand === "number" && Number.isFinite(cand)) {
      matched.push(cand);
    }
  }
  if (matched.length === 0) return 0;
  return matched.reduce((acc, cur) => (fnName === "MAXIFS" ? (cur > acc ? cur : acc) : (cur < acc ? cur : acc)), matched[0]);
}

function evaluateGammaFreqProbAndMaxMinIfs(fnName: string, args: EtCalcValue[], firstVal: number): EtScalar | null {
  if (fnName === "GAMMALN" || fnName === "GAMMALN.PRECISE") {
    return firstVal <= 0 ? "#NUM!" : computeGammaLnLanczos(firstVal);
  }
  if (fnName === "GAMMA") {
    return firstVal <= 0 && Number.isInteger(firstVal) ? "#NUM!" : Math.exp(computeGammaLnLanczos(firstVal));
  }
  if (fnName === "FREQUENCY") {
    const dataNums = collectNumericList([args[0]]);
    const bins = collectNumericList([args[1]]).sort((left, right) => left - right);
    const lowBin = bins[0] ?? Number.POSITIVE_INFINITY;
    return dataNums.filter((valItem) => valItem <= lowBin).length;
  }
  if (fnName === "PROB") {
    const xVals = collectNumericList([args[0]]);
    const probs = collectNumericList([args[1]]);
    const lower = coerceEtScalarToNumber(extractFirstEtScalar(args[2]));
    const upper = args[3] !== undefined ? coerceEtScalarToNumber(extractFirstEtScalar(args[3])) : lower;
    return xVals.reduce((acc, xItem, idx) => (xItem >= lower && xItem <= upper ? acc + (probs[idx] ?? 0) : acc), 0);
  }
  if (fnName === "MAXIFS" || fnName === "MINIFS") {
    return evaluateMaxOrMinIfs(fnName, args);
  }
  return null;
}

export function evaluateStatisticalFunctions(fnName: string, args: EtCalcValue[]): EtCalcValue | null {
  const dispRes = evaluateDispersionAndMeans(fnName, args);
  if (dispRes !== null) return dispRes;
  const pctRes = evaluatePercentilesAndMode(fnName, args);
  if (pctRes !== null) return pctRes;
  const regRes = evaluateCorrelationAndRegression(fnName, args);
  if (regRes !== null) return regRes;
  return evaluateNormalAndZDistributions(fnName, args);
}
