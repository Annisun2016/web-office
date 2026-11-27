/**
 * 电子表格 (ET) 工程函数库：进制转换、位运算、复数运算、误差函数与单位换算
 */

import {
  coerceEtScalarToNumber,
  extractFirstEtScalar,
  flattenEtValueToList,
  type EtCalcValue,
  type EtScalar
} from "../EtExtendedFunctions";
import { computeErrorFunctionApprox } from "./EtStatisticalFunctions";

export const ENGINEERING_FUNCTION_NAMES: readonly string[] = [
  "BIN2DEC", "BIN2HEX", "BIN2OCT", "DEC2BIN", "DEC2HEX", "DEC2OCT",
  "HEX2BIN", "HEX2DEC", "HEX2OCT", "OCT2BIN", "OCT2DEC", "OCT2HEX",
  "BITAND", "BITOR", "BITXOR", "BITLSHIFT", "BITRSHIFT",
  "DELTA", "GESTEP", "CONVERT",
  "ERF", "ERF.PRECISE", "ERFC", "ERFC.PRECISE",
  "COMPLEX", "IMREAL", "IMAGINARY", "IMABS", "IMARGUMENT", "IMCONJUGATE",
  "IMSUM", "IMSUB", "IMPRODUCT", "IMDIV", "IMPOWER", "IMSQRT",
  "IMEXP", "IMLN", "IMLOG10", "IMLOG2", "IMSIN", "IMCOS", "IMTAN"
];

const UNIT_FACTORS_TO_SI: Readonly<Record<string, readonly [string, number]>> = {
  m: ["len", 1], km: ["len", 1000], cm: ["len", 0.01], mm: ["len", 0.001],
  in: ["len", 0.0254], ft: ["len", 0.3048], yd: ["len", 0.9144], mi: ["len", 1609.344],
  g: ["mass", 1], kg: ["mass", 1000], mg: ["mass", 0.001], lbm: ["mass", 453.59237], ozm: ["mass", 28.349523125],
  sec: ["time", 1], s: ["time", 1], mn: ["time", 60], min: ["time", 60], hr: ["time", 3600], day: ["time", 86400], yr: ["time", 31557600],
  byte: ["data", 1], bit: ["data", 0.125]
};

interface ComplexPair {
  real: number;
  imag: number;
  suffix: string;
}

function parseComplexScalar(rawScalar: EtScalar): ComplexPair | null {
  if (typeof rawScalar === "number") return { real: rawScalar, imag: 0, suffix: "i" };
  const text = String(rawScalar).trim().replace(/\s+/g, "");
  if (!text) return { real: 0, imag: 0, suffix: "i" };
  if (/^[+-]?\d+(\.\d+)?(e[+-]?\d+)?$/i.test(text)) {
    return { real: Number.parseFloat(text), imag: 0, suffix: "i" };
  }
  const suffixChar = text.endsWith("j") ? "j" : "i";
  if (text === "i" || text === "+i" || text === "j" || text === "+j") return { real: 0, imag: 1, suffix: suffixChar };
  if (text === "-i" || text === "-j") return { real: 0, imag: -1, suffix: suffixChar };
  const pureImag = text.match(/^([+-]?\d+(?:\.\d+)?)[ij]$/);
  if (pureImag) return { real: 0, imag: Number.parseFloat(pureImag[1]), suffix: suffixChar };
  const fullMatch = text.match(/^([+-]?\d+(?:\.\d+)?)([+-]\d*(?:\.\d+)?)[ij]$/);
  if (!fullMatch) return null;
  const imagPart = fullMatch[2] === "+" ? 1 : fullMatch[2] === "-" ? -1 : Number.parseFloat(fullMatch[2]);
  return { real: Number.parseFloat(fullMatch[1]), imag: imagPart, suffix: suffixChar };
}

function formatComplexPair(realVal: number, imagVal: number, suffix = "i"): string {
  const cleanR = Math.abs(realVal) < 1e-12 ? 0 : Number(realVal.toFixed(10));
  const cleanI = Math.abs(imagVal) < 1e-12 ? 0 : Number(imagVal.toFixed(10));
  if (cleanI === 0) return String(cleanR);
  const imagToken = cleanI === 1 ? suffix : cleanI === -1 ? `-${suffix}` : `${cleanI}${suffix}`;
  if (cleanR === 0) return imagToken;
  return cleanI > 0 ? `${cleanR}+${cleanI === 1 ? suffix : `${cleanI}${suffix}`}` : `${cleanR}${imagToken}`;
}

function evaluateRadixConversions(fnName: string, args: EtCalcValue[]): EtScalar | null {
  const match = fnName.match(/^(BIN|OCT|DEC|HEX)2(BIN|OCT|DEC|HEX)$/);
  if (!match) return null;
  const baseMap: Readonly<Record<string, number>> = { BIN: 2, OCT: 8, DEC: 10, HEX: 16 };
  const srcBase = baseMap[match[1]];
  const dstBase = baseMap[match[2]];
  const rawInput = String(extractFirstEtScalar(args[0])).trim();
  const decVal = srcBase === 10
    ? Math.trunc(coerceEtScalarToNumber(rawInput))
    : Number.parseInt(rawInput, srcBase);
  if (Number.isNaN(decVal)) return "#NUM!";
  if (dstBase === 10) return decVal;
  const places = args[1] !== undefined ? Math.floor(coerceEtScalarToNumber(extractFirstEtScalar(args[1]))) : 0;
  if (places < 0) return "#NUM!";
  const encoded = (decVal < 0 ? (decVal >>> 0).toString(dstBase) : decVal.toString(dstBase)).toUpperCase();
  return places > 0 ? encoded.padStart(places, "0") : encoded;
}

function evaluateBitwiseStepAndConvert(fnName: string, args: EtCalcValue[]): EtScalar | null {
  const firstNum = coerceEtScalarToNumber(extractFirstEtScalar(args[0] ?? 0));
  const secondNum = coerceEtScalarToNumber(extractFirstEtScalar(args[1] ?? 0));
  if (fnName === "BITAND") return firstNum < 0 || secondNum < 0 ? "#NUM!" : (Math.floor(firstNum) & Math.floor(secondNum)) >>> 0;
  if (fnName === "BITOR") return firstNum < 0 || secondNum < 0 ? "#NUM!" : (Math.floor(firstNum) | Math.floor(secondNum)) >>> 0;
  if (fnName === "BITXOR") return firstNum < 0 || secondNum < 0 ? "#NUM!" : (Math.floor(firstNum) ^ Math.floor(secondNum)) >>> 0;
  if (fnName === "BITLSHIFT") return firstNum < 0 ? "#NUM!" : Math.floor(firstNum) * 2 ** Math.floor(secondNum);
  if (fnName === "BITRSHIFT") return firstNum < 0 ? "#NUM!" : Math.floor(Math.floor(firstNum) / 2 ** Math.floor(secondNum));
  if (fnName === "DELTA") return firstNum === (args[1] !== undefined ? secondNum : 0) ? 1 : 0;
  if (fnName === "GESTEP") return firstNum >= (args[1] !== undefined ? secondNum : 0) ? 1 : 0;
  if (fnName === "ERF" || fnName === "ERF.PRECISE") {
    if (args[1] !== undefined && fnName === "ERF") {
      return computeErrorFunctionApprox(secondNum) - computeErrorFunctionApprox(firstNum);
    }
    return computeErrorFunctionApprox(firstNum);
  }
  if (fnName === "ERFC" || fnName === "ERFC.PRECISE") return 1 - computeErrorFunctionApprox(firstNum);
  if (fnName === "CONVERT") return evaluateUnitConvert(firstNum, String(extractFirstEtScalar(args[1])), String(extractFirstEtScalar(args[2])));
  return null;
}

function evaluateUnitConvert(numVal: number, fromUnit: string, toUnit: string): EtScalar {
  if (fromUnit === toUnit) return numVal;
  if ((fromUnit === "C" || fromUnit === "cel") && (toUnit === "F" || toUnit === "fah")) return numVal * 1.8 + 32;
  if ((fromUnit === "F" || fromUnit === "fah") && (toUnit === "C" || toUnit === "cel")) return (numVal - 32) / 1.8;
  if ((fromUnit === "C" || fromUnit === "cel") && toUnit === "K") return numVal + 273.15;
  if (fromUnit === "K" && (toUnit === "C" || toUnit === "cel")) return numVal - 273.15;
  const srcMeta = UNIT_FACTORS_TO_SI[fromUnit];
  const dstMeta = UNIT_FACTORS_TO_SI[toUnit];
  if (!srcMeta || !dstMeta || srcMeta[0] !== dstMeta[0]) return "#N/A";
  return (numVal * srcMeta[1]) / dstMeta[1];
}

function evaluateComplexArithmetic(fnName: string, args: EtCalcValue[]): EtScalar | null {
  if (fnName === "COMPLEX") {
    const realNum = coerceEtScalarToNumber(extractFirstEtScalar(args[0]));
    const imagNum = coerceEtScalarToNumber(extractFirstEtScalar(args[1]));
    const suffix = String(extractFirstEtScalar(args[2] ?? "i")) || "i";
    if (suffix !== "i" && suffix !== "j") return "#VALUE!";
    return formatComplexPair(realNum, imagNum, suffix);
  }
  if (fnName === "IMSUM") {
    const items = args.flatMap(flattenEtValueToList).map(parseComplexScalar);
    if (items.some((cp) => cp === null)) return "#NUM!";
    const valid = items as ComplexPair[];
    const sumR = valid.reduce((acc, cp) => acc + cp.real, 0);
    const sumI = valid.reduce((acc, cp) => acc + cp.imag, 0);
    return formatComplexPair(sumR, sumI, valid[0]?.suffix ?? "i");
  }
  if (fnName === "IMPRODUCT") {
    const items = args.flatMap(flattenEtValueToList).map(parseComplexScalar);
    if (items.some((cp) => cp === null)) return "#NUM!";
    const valid = items as ComplexPair[];
    const prod = valid.reduce((acc, cp) => ({
      real: acc.real * cp.real - acc.imag * cp.imag,
      imag: acc.real * cp.imag + acc.imag * cp.real,
      suffix: cp.suffix
    }), { real: 1, imag: 0, suffix: "i" });
    return formatComplexPair(prod.real, prod.imag, prod.suffix);
  }
  return evaluateSingleOrPairComplex(fnName, args);
}

function evaluateSingleOrPairComplex(fnName: string, args: EtCalcValue[]): EtScalar | null {
  if (!fnName.startsWith("IM") && fnName !== "IMAGINARY") return null;
  const cp1 = parseComplexScalar(extractFirstEtScalar(args[0]));
  if (!cp1) return "#NUM!";
  if (fnName === "IMREAL") return cp1.real;
  if (fnName === "IMAGINARY") return cp1.imag;
  if (fnName === "IMABS") return Math.hypot(cp1.real, cp1.imag);
  if (fnName === "IMARGUMENT") return cp1.real === 0 && cp1.imag === 0 ? "#DIV/0!" : Math.atan2(cp1.imag, cp1.real);
  if (fnName === "IMCONJUGATE") return formatComplexPair(cp1.real, -cp1.imag, cp1.suffix);
  if (fnName === "IMSUB" || fnName === "IMDIV") {
    const cp2 = parseComplexScalar(extractFirstEtScalar(args[1]));
    if (!cp2) return "#NUM!";
    if (fnName === "IMSUB") return formatComplexPair(cp1.real - cp2.real, cp1.imag - cp2.imag, cp1.suffix);
    const denom = cp2.real ** 2 + cp2.imag ** 2;
    if (denom === 0) return "#NUM!";
    return formatComplexPair((cp1.real * cp2.real + cp1.imag * cp2.imag) / denom, (cp1.imag * cp2.real - cp1.real * cp2.imag) / denom, cp1.suffix);
  }
  return evaluateTranscendentalComplex(fnName, cp1, args[1]);
}

function evaluateTranscendentalComplex(fnName: string, cp: ComplexPair, secondArg?: EtCalcValue): EtScalar | null {
  const modR = Math.hypot(cp.real, cp.imag);
  const theta = Math.atan2(cp.imag, cp.real);
  if (fnName === "IMPOWER") {
    const expN = coerceEtScalarToNumber(extractFirstEtScalar(secondArg));
    const nextR = modR ** expN;
    return formatComplexPair(nextR * Math.cos(expN * theta), nextR * Math.sin(expN * theta), cp.suffix);
  }
  if (fnName === "IMSQRT") {
    const rootR = Math.sqrt(modR);
    return formatComplexPair(rootR * Math.cos(theta / 2), rootR * Math.sin(theta / 2), cp.suffix);
  }
  if (fnName === "IMEXP") {
    const expR = Math.exp(cp.real);
    return formatComplexPair(expR * Math.cos(cp.imag), expR * Math.sin(cp.imag), cp.suffix);
  }
  if (fnName === "IMLN" || fnName === "IMLOG10" || fnName === "IMLOG2") {
    if (modR === 0) return "#NUM!";
    const scale = fnName === "IMLOG10" ? Math.LN10 : fnName === "IMLOG2" ? Math.LN2 : 1;
    return formatComplexPair(Math.log(modR) / scale, theta / scale, cp.suffix);
  }
  if (fnName === "IMSIN") return formatComplexPair(Math.sin(cp.real) * Math.cosh(cp.imag), Math.cos(cp.real) * Math.sinh(cp.imag), cp.suffix);
  if (fnName === "IMCOS") return formatComplexPair(Math.cos(cp.real) * Math.cosh(cp.imag), -Math.sin(cp.real) * Math.sinh(cp.imag), cp.suffix);
  if (fnName === "IMTAN") {
    const denom = Math.cos(2 * cp.real) + Math.cosh(2 * cp.imag);
    return denom === 0 ? "#NUM!" : formatComplexPair(Math.sin(2 * cp.real) / denom, Math.sinh(2 * cp.imag) / denom, cp.suffix);
  }
  return null;
}

export function evaluateEngineeringFunctions(fnName: string, args: EtCalcValue[]): EtCalcValue | null {
  const radixRes = evaluateRadixConversions(fnName, args);
  if (radixRes !== null) return radixRes;
  const bitRes = evaluateBitwiseStepAndConvert(fnName, args);
  if (bitRes !== null) return bitRes;
  return evaluateComplexArithmetic(fnName, args);
}
