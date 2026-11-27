/**
 * 电子表格 (ET) 数学、三角、双曲、矩阵与高级舍入函数库
 */

import {
  coerceEtScalarToNumber,
  collectNumericList,
  extractFirstEtScalar,
  flattenEtValueToList,
  type EtCalcValue,
  type EtScalar
} from "../EtExtendedFunctions";
import { evaluateEtAggregateFunction } from "./EtAggregateFunction";

const DEG_PER_RAD = 180 / Math.PI;
const RAD_PER_DEG = Math.PI / 180;
const ROMAN_PAIRS: ReadonlyArray<readonly [number, string]> = [
  [1000, "M"], [900, "CM"], [500, "D"], [400, "CD"],
  [100, "C"], [90, "XC"], [50, "L"], [40, "XL"],
  [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"]
];

export const MATH_TRIG_FUNCTION_NAMES: readonly string[] = [
  "SIN", "COS", "TAN", "CSC", "SEC", "COT",
  "ASIN", "ACOS", "ATAN", "ATAN2", "ACOT",
  "SINH", "COSH", "TANH", "CSCH", "SECH", "COTH",
  "ASINH", "ACOSH", "ATANH", "ACOTH",
  "DEGREES", "RADIANS", "SQRTPI", "FACT", "FACTDOUBLE",
  "COMBIN", "COMBINA", "GCD", "LCM", "QUOTIENT", "MROUND",
  "CEILING.MATH", "CEILING.PRECISE", "ISO.CEILING",
  "FLOOR.MATH", "FLOOR.PRECISE", "EVEN", "ODD",
  "SUMSQ", "SUMX2MY2", "SUMX2PY2", "SUMXMY2",
  "MULTINOMIAL", "SERIESSUM", "BASE", "DECIMAL",
  "ROMAN", "ARABIC", "MDETERM", "MINVERSE", "MMULT", "MUNIT", "AGGREGATE"
];

function computeFactorial(numVal: number): number {
  const intVal = Math.floor(numVal);
  if (intVal < 0 || intVal > 170) return Number.NaN;
  let product = 1;
  for (let i = 2; i <= intVal; i += 1) product *= i;
  return product;
}

function computeGcdTwo(leftInt: number, rightInt: number): number {
  let firstAbs = Math.abs(Math.trunc(leftInt));
  let secondAbs = Math.abs(Math.trunc(rightInt));
  while (secondAbs !== 0) {
    const remainder = firstAbs % secondAbs;
    firstAbs = secondAbs;
    secondAbs = remainder;
  }
  return firstAbs;
}

const TRIG_HYP_NAMES = new Set([
  "SIN", "COS", "TAN", "CSC", "SEC", "COT",
  "ASIN", "ACOS", "ATAN", "ATAN2", "ACOT",
  "SINH", "COSH", "TANH", "CSCH", "SECH", "COTH",
  "ASINH", "ACOSH", "ATANH", "ACOTH",
  "DEGREES", "RADIANS", "SQRTPI"
]);

function evaluateTrigAndHyperbolic(fnName: string, args: EtCalcValue[]): EtScalar | null {
  if (!TRIG_HYP_NAMES.has(fnName)) return null;
  const numVal = coerceEtScalarToNumber(extractFirstEtScalar(args[0] ?? 0));
  if (Number.isNaN(numVal)) return "#VALUE!";
  if (fnName === "SIN") return Math.sin(numVal);
  if (fnName === "COS") return Math.cos(numVal);
  if (fnName === "TAN") return Math.tan(numVal);
  if (fnName === "CSC") return Math.sin(numVal) === 0 ? "#DIV/0!" : 1 / Math.sin(numVal);
  if (fnName === "SEC") return Math.cos(numVal) === 0 ? "#DIV/0!" : 1 / Math.cos(numVal);
  if (fnName === "COT") return Math.tan(numVal) === 0 ? "#DIV/0!" : 1 / Math.tan(numVal);
  if (fnName === "ASIN") return Math.abs(numVal) > 1 ? "#NUM!" : Math.asin(numVal);
  if (fnName === "ACOS") return Math.abs(numVal) > 1 ? "#NUM!" : Math.acos(numVal);
  if (fnName === "ATAN") return Math.atan(numVal);
  if (fnName === "ACOT") return Math.PI / 2 - Math.atan(numVal);
  if (fnName === "ATAN2") {
    const yCoord = coerceEtScalarToNumber(extractFirstEtScalar(args[1] ?? 0));
    return numVal === 0 && yCoord === 0 ? "#DIV/0!" : Math.atan2(yCoord, numVal);
  }
  return evaluateHyperbolicSubgroup(fnName, numVal);
}

function evaluateHyperbolicSubgroup(fnName: string, numVal: number): EtScalar | null {
  if (fnName === "SINH") return Math.sinh(numVal);
  if (fnName === "COSH") return Math.cosh(numVal);
  if (fnName === "TANH") return Math.tanh(numVal);
  if (fnName === "CSCH") return numVal === 0 ? "#DIV/0!" : 1 / Math.sinh(numVal);
  if (fnName === "SECH") return 1 / Math.cosh(numVal);
  if (fnName === "COTH") return numVal === 0 ? "#DIV/0!" : 1 / Math.tanh(numVal);
  if (fnName === "ASINH") return Math.asinh(numVal);
  if (fnName === "ACOSH") return numVal < 1 ? "#NUM!" : Math.acosh(numVal);
  if (fnName === "ATANH") return Math.abs(numVal) >= 1 ? "#NUM!" : Math.atanh(numVal);
  if (fnName === "ACOTH") return Math.abs(numVal) <= 1 ? "#NUM!" : 0.5 * Math.log((numVal + 1) / (numVal - 1));
  if (fnName === "DEGREES") return numVal * DEG_PER_RAD;
  if (fnName === "RADIANS") return numVal * RAD_PER_DEG;
  if (fnName === "SQRTPI") return numVal < 0 ? "#NUM!" : Math.sqrt(numVal * Math.PI);
  return null;
}

function evaluateCombinatoricsAndDivisors(fnName: string, args: EtCalcValue[]): EtScalar | null {
  const firstNum = coerceEtScalarToNumber(extractFirstEtScalar(args[0] ?? 0));
  const secondNum = coerceEtScalarToNumber(extractFirstEtScalar(args[1] ?? 0));
  if (fnName === "FACT") {
    const factVal = computeFactorial(firstNum);
    return Number.isNaN(factVal) ? "#NUM!" : factVal;
  }
  if (fnName === "FACTDOUBLE") {
    const intVal = Math.floor(firstNum);
    if (intVal < -1) return "#NUM!";
    let prod = 1;
    for (let i = intVal; i > 1; i -= 2) prod *= i;
    return prod;
  }
  if (fnName === "COMBIN" || fnName === "COMBINA") {
    const totalCount = Math.floor(firstNum);
    const chosenCount = Math.floor(secondNum);
    if (totalCount < 0 || chosenCount < 0) return "#NUM!";
    const topN = fnName === "COMBINA" ? totalCount + chosenCount - 1 : totalCount;
    if (chosenCount > topN) return fnName === "COMBINA" && chosenCount === 0 ? 1 : "#NUM!";
    const numer = computeFactorial(topN);
    const denom = computeFactorial(chosenCount) * computeFactorial(topN - chosenCount);
    return Math.round(numer / denom);
  }
  return evaluateGcdLcmAndQuotient(fnName, args, firstNum, secondNum);
}

function evaluateGcdLcmAndQuotient(
  fnName: string,
  args: EtCalcValue[],
  firstNum: number,
  secondNum: number
): EtScalar | null {
  if (fnName === "GCD") {
    const nums = collectNumericList(args);
    if (nums.some((valItem) => valItem < 0)) return "#NUM!";
    return nums.reduce((acc, cur) => computeGcdTwo(acc, cur), 0);
  }
  if (fnName === "LCM") {
    const nums = collectNumericList(args);
    if (nums.length === 0 || nums.some((valItem) => valItem < 0)) return "#NUM!";
    return nums.reduce((acc, cur) => {
      if (acc === 0 || cur === 0) return 0;
      return Math.abs(Math.trunc(acc) * Math.trunc(cur)) / computeGcdTwo(acc, cur);
    }, 1);
  }
  if (fnName === "QUOTIENT") {
    return secondNum === 0 ? "#DIV/0!" : Math.trunc(firstNum / secondNum);
  }
  return null;
}

function evaluateExtendedRounding(fnName: string, args: EtCalcValue[]): EtScalar | null {
  const numVal = coerceEtScalarToNumber(extractFirstEtScalar(args[0] ?? 0));
  const sigVal = args[1] !== undefined ? coerceEtScalarToNumber(extractFirstEtScalar(args[1])) : 1;
  if (fnName === "MROUND") {
    if (sigVal === 0) return 0;
    if ((numVal > 0 && sigVal < 0) || (numVal < 0 && sigVal > 0)) return "#NUM!";
    return Math.round(numVal / sigVal) * sigVal;
  }
  if (fnName === "CEILING.MATH" || fnName === "CEILING.PRECISE" || fnName === "ISO.CEILING") {
    const step = Math.abs(sigVal);
    return step === 0 ? 0 : Math.ceil(numVal / step) * step;
  }
  if (fnName === "FLOOR.MATH" || fnName === "FLOOR.PRECISE") {
    const step = Math.abs(sigVal);
    return step === 0 ? 0 : Math.floor(numVal / step) * step;
  }
  if (fnName === "EVEN") {
    const sign = numVal < 0 ? -1 : 1;
    const ceilAbs = Math.ceil(Math.abs(numVal));
    return sign * (ceilAbs % 2 === 0 ? ceilAbs : ceilAbs + 1);
  }
  if (fnName === "ODD") {
    if (numVal === 0) return 1;
    const sign = numVal < 0 ? -1 : 1;
    const ceilAbs = Math.ceil(Math.abs(numVal));
    return sign * (ceilAbs % 2 === 1 ? ceilAbs : ceilAbs + 1);
  }
  return null;
}

function evaluateArraySumsAndRadix(fnName: string, args: EtCalcValue[]): EtScalar | null {
  if (fnName === "SUMSQ") {
    return collectNumericList(args).reduce((acc, cur) => acc + cur * cur, 0);
  }
  if (fnName === "SUMX2MY2" || fnName === "SUMX2PY2" || fnName === "SUMXMY2") {
    const leftArr = flattenEtValueToList(args[0]).map(coerceEtScalarToNumber);
    const rightArr = flattenEtValueToList(args[1]).map(coerceEtScalarToNumber);
    if (leftArr.length !== rightArr.length || leftArr.length === 0) return "#N/A";
    let sumTotal = 0;
    for (let i = 0; i < leftArr.length; i += 1) {
      if (fnName === "SUMX2MY2") sumTotal += leftArr[i] ** 2 - rightArr[i] ** 2;
      else if (fnName === "SUMX2PY2") sumTotal += leftArr[i] ** 2 + rightArr[i] ** 2;
      else sumTotal += (leftArr[i] - rightArr[i]) ** 2;
    }
    return sumTotal;
  }
  if (fnName === "MULTINOMIAL") {
    const nums = collectNumericList(args);
    if (nums.some((valItem) => valItem < 0)) return "#NUM!";
    const totalSum = nums.reduce((acc, cur) => acc + Math.floor(cur), 0);
    const denomProd = nums.reduce((acc, cur) => acc * computeFactorial(cur), 1);
    return Math.round(computeFactorial(totalSum) / denomProd);
  }
  if (fnName === "SERIESSUM") {
    const baseVal = coerceEtScalarToNumber(extractFirstEtScalar(args[0]));
    const initPower = coerceEtScalarToNumber(extractFirstEtScalar(args[1]));
    const stepPower = coerceEtScalarToNumber(extractFirstEtScalar(args[2]));
    const coeffs = collectNumericList([args[3]]);
    return coeffs.reduce((acc, coef, idx) => acc + coef * baseVal ** (initPower + idx * stepPower), 0);
  }
  return evaluateRadixAndRoman(fnName, args);
}

function evaluateRadixAndRoman(fnName: string, args: EtCalcValue[]): EtScalar | null {
  if (fnName === "BASE") {
    const numVal = Math.floor(coerceEtScalarToNumber(extractFirstEtScalar(args[0])));
    const radix = Math.floor(coerceEtScalarToNumber(extractFirstEtScalar(args[1])));
    const minLen = Math.floor(coerceEtScalarToNumber(extractFirstEtScalar(args[2] ?? 0)));
    if (numVal < 0 || radix < 2 || radix > 36) return "#NUM!";
    return numVal.toString(radix).toUpperCase().padStart(Math.max(0, minLen), "0");
  }
  if (fnName === "DECIMAL") {
    const strVal = String(extractFirstEtScalar(args[0])).trim();
    const radix = Math.floor(coerceEtScalarToNumber(extractFirstEtScalar(args[1])));
    if (radix < 2 || radix > 36) return "#NUM!";
    const parsed = Number.parseInt(strVal, radix);
    return Number.isNaN(parsed) ? "#NUM!" : parsed;
  }
  if (fnName === "ROMAN") {
    let rem = Math.floor(coerceEtScalarToNumber(extractFirstEtScalar(args[0])));
    if (rem < 0 || rem > 3999) return "#VALUE!";
    if (rem === 0) return "";
    let romanOut = "";
    for (const [valUnit, sym] of ROMAN_PAIRS) {
      while (rem >= valUnit) { romanOut += sym; rem -= valUnit; }
    }
    return romanOut;
  }
  if (fnName === "ARABIC") return parseRomanToArabic(String(extractFirstEtScalar(args[0])).trim().toUpperCase());
  return null;
}

function parseRomanToArabic(romanText: string): EtScalar {
  if (!romanText) return 0;
  const charMap: Readonly<Record<string, number>> = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 };
  let total = 0;
  for (let i = 0; i < romanText.length; i += 1) {
    const curVal = charMap[romanText[i]];
    if (!curVal) return "#VALUE!";
    const nextVal = charMap[romanText[i + 1]] ?? 0;
    total += curVal < nextVal ? -curVal : curVal;
  }
  return total;
}

function toNumericMatrix(calcVal: EtCalcValue | undefined): number[][] | null {
  if (!Array.isArray(calcVal)) {
    const numVal = coerceEtScalarToNumber(calcVal ?? 0);
    return Number.isNaN(numVal) ? null : [[numVal]];
  }
  if (!Array.isArray(calcVal[0])) {
    return [(calcVal as EtScalar[]).map(coerceEtScalarToNumber)];
  }
  return (calcVal as EtScalar[][]).map((rowArr) => rowArr.map(coerceEtScalarToNumber));
}

function computeDeterminant(matrix: number[][]): number {
  const dim = matrix.length;
  if (dim === 1) return matrix[0][0];
  if (dim === 2) return matrix[0][0] * matrix[1][1] - matrix[0][1] * matrix[1][0];
  let det = 0;
  for (let j = 0; j < dim; j += 1) {
    const minor = matrix.slice(1).map((rowArr) => rowArr.filter((_val, colIdx) => colIdx !== j));
    det += (j % 2 === 0 ? 1 : -1) * matrix[0][j] * computeDeterminant(minor);
  }
  return det;
}

function evaluateMatrixAndAggregate(fnName: string, args: EtCalcValue[]): EtCalcValue | null {
  if (fnName === "MDETERM") {
    const mat = toNumericMatrix(args[0]);
    if (!mat || mat.length === 0 || mat.length !== mat[0].length) return "#VALUE!";
    return computeDeterminant(mat);
  }
  if (fnName === "MUNIT") {
    const dim = Math.floor(coerceEtScalarToNumber(extractFirstEtScalar(args[0])));
    if (dim < 1) return "#VALUE!";
    return Array.from({ length: dim }, (_rowUnused, i) =>
      Array.from({ length: dim }, (_colUnused, j) => (i === j ? 1 : 0))
    );
  }
  if (fnName === "MMULT") {
    const leftMat = toNumericMatrix(args[0]);
    const rightMat = toNumericMatrix(args[1]);
    if (!leftMat || !rightMat || leftMat[0].length !== rightMat.length) return "#VALUE!";
    return leftMat.map((rowVec) =>
      rightMat[0].map((_unused, j) => rowVec.reduce((acc, cellVal, k) => acc + cellVal * rightMat[k][j], 0))
    );
  }
  if (fnName === "MINVERSE") {
    const mat = toNumericMatrix(args[0]);
    if (!mat || mat.length !== mat[0].length) return "#VALUE!";
    const det = computeDeterminant(mat);
    if (Math.abs(det) < 1e-12) return "#NUM!";
    if (mat.length === 1) return [[1 / det]];
    return [[mat[1][1] / det, -mat[0][1] / det], [-mat[1][0] / det, mat[0][0] / det]];
  }
  return evaluateAggregateFunction(fnName, args);
}

function evaluateAggregateFunction(fnName: string, args: EtCalcValue[]): EtScalar | null {
  if (fnName !== "AGGREGATE") return null;
  return evaluateEtAggregateFunction(args);
}

export function evaluateMathAndTrigFunctions(fnName: string, args: EtCalcValue[]): EtCalcValue | null {
  const trigRes = evaluateTrigAndHyperbolic(fnName, args);
  if (trigRes !== null) return trigRes;
  const combRes = evaluateCombinatoricsAndDivisors(fnName, args);
  if (combRes !== null) return combRes;
  const roundRes = evaluateExtendedRounding(fnName, args);
  if (roundRes !== null) return roundRes;
  const sumRes = evaluateArraySumsAndRadix(fnName, args);
  if (sumRes !== null) return sumRes;
  return evaluateMatrixAndAggregate(fnName, args);
}
