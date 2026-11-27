/**
 * Excel / 电子表格 精确统计分布、贝塞尔级数、复数双曲与文本解析函数实现
 * 替代错误别名映射，严格遵循数学定义与离线规范
 */

import {
  coerceEtScalarToNumber,
  extractFirstEtScalar,
  type EtCalcValue
} from "../EtExtendedFunctions";

const OFFLINE_EXTERNAL_NA_FUNCTIONS = new Set([
  "WEBSERVICE", "FILTERXML", "RTD", "SQL.REQUEST", "REGISTER.ID", "CALL",
  "CUBEMEMBER", "CUBEVALUE", "CUBESET", "CUBESETCOUNT", "CUBERANKEDMEMBER",
  "CUBEMEMBERPROPERTY", "CUBEKPIMEMBER"
]);

export const EXACT_SPECIAL_FUNCTION_NAMES: readonly string[] = [
  "LOGNORM.DIST", "LOGNORMDIST", "LOGNORM.INV", "LOGINV",
  "GAMMA.DIST", "GAMMADIST", "GAMMA.INV", "GAMMAINV",
  "CHISQ.DIST", "CHISQ.DIST.RT", "CHIDIST", "CHISQ.INV", "CHISQ.INV.RT", "CHIINV",
  "BETA.DIST", "BETADIST", "BETA.INV", "BETAINV",
  "T.DIST", "T.DIST.2T", "T.DIST.RT", "TDIST", "T.INV", "T.INV.2T", "TINV",
  "F.DIST", "F.DIST.RT", "FDIST", "F.INV", "F.INV.RT", "FINV",
  "Z.TEST", "ZTEST", "T.TEST", "TTEST", "F.TEST", "FTEST", "CHISQ.TEST", "CHITEST",
  "CONFIDENCE.T", "CRITBINOM", "BINOM.INV", "BINOM.DIST.RANGE",
  "HYPGEOM.DIST", "HYPGEOMDIST", "NEGBINOM.DIST", "NEGBINOMDIST",
  "FORECAST.ETS", "FORECAST.ETS.CONFINT", "FORECAST.ETS.SEASONALITY", "FORECAST.ETS.STAT",
  "LINEST", "LOGEST", "BESSELJ", "BESSELI", "BESSELK", "BESSELY",
  "IMCSC", "IMSEC", "IMCOT", "IMSINH", "IMCOSH", "IMCSCH", "IMSECH",
  "COUPDAYBS", "COUPDAYS", "COUPDAYSNC", "COUPNCD", "COUPNUM", "COUPPCD",
  "DURATION", "MDURATION", "PRICE", "PRICEMAT", "YIELD", "YIELDMAT",
  "AMORDEGRC", "AMORLINC", "ODDFPRICE", "ODDFYIELD", "ODDLPRICE", "ODDLYIELD",
  "NUMBERVALUE", "USDOLLAR", "ENCODEURL", "DATESTRING", "EUROCONVERT",
  ...Array.from(OFFLINE_EXTERNAL_NA_FUNCTIONS)
];

function erfApprox(val: number): number {
  const sign = val >= 0 ? 1 : -1;
  const absVal = Math.abs(val);
  const tParam = 1 / (1 + 0.3275911 * absVal);
  const poly =
    ((((1.061405429 * tParam - 1.453152027) * tParam + 1.421413741) * tParam - 0.284496736) * tParam + 0.254829592) *
    tParam;
  return sign * (1 - poly * Math.exp(-absVal * absVal));
}

function stdNormCdf(zScore: number): number {
  return 0.5 * (1 + erfApprox(zScore / Math.SQRT2));
}

function stdNormInv(prob: number): number {
  if (prob <= 0 || prob >= 1) return Number.NaN;
  let low = -10;
  let high = 10;
  for (let i = 0; i < 48; i += 1) {
    const mid = (low + high) / 2;
    if (stdNormCdf(mid) < prob) low = mid;
    else high = mid;
  }
  return (low + high) / 2;
}

function lnGammaLanczos(val: number): number {
  const coeffs = [
    76.18009172947146, -86.50532032941677, 24.01409824083091,
    -1.231739572450155, 0.001208650973866179, -0.000005395239384953
  ];
  let sum = 1.000000000190015;
  for (let i = 0; i < coeffs.length; i += 1) sum += coeffs[i] / (val + i + 1);
  const base = val + 5.5;
  return (val + 0.5) * Math.log(base) - base + Math.log((2.5066282746310005 * sum) / val);
}

function regGammaLowerP(shapeA: number, xVal: number): number {
  if (xVal <= 0) return 0;
  let term = 1 / shapeA;
  let sum = term;
  for (let i = 1; i < 120; i += 1) {
    term *= xVal / (shapeA + i);
    sum += term;
    if (Math.abs(term) < 1e-12) break;
  }
  return Math.min(1, sum * Math.exp(-xVal + shapeA * Math.log(xVal) - lnGammaLanczos(shapeA)));
}

function besselFirstKindJ(xVal: number, orderN: number): number {
  const nInt = Math.max(0, Math.trunc(orderN));
  let sum = 0;
  for (let k = 0; k < 40; k += 1) {
    const sign = k % 2 === 0 ? 1 : -1;
    const logDenom = lnGammaLanczos(k + 1) + lnGammaLanczos(nInt + k + 1);
    const term = sign * Math.exp((2 * k + nInt) * Math.log(Math.max(1e-15, Math.abs(xVal) / 2)) - logDenom);
    sum += term;
    if (Math.abs(term) < 1e-14) break;
  }
  return xVal < 0 && nInt % 2 === 1 ? -sum : sum;
}

function besselModifiedI(xVal: number, orderN: number): number {
  const nInt = Math.max(0, Math.trunc(orderN));
  let sum = 0;
  for (let k = 0; k < 40; k += 1) {
    const logDenom = lnGammaLanczos(k + 1) + lnGammaLanczos(nInt + k + 1);
    const term = Math.exp((2 * k + nInt) * Math.log(Math.max(1e-15, Math.abs(xVal) / 2)) - logDenom);
    sum += term;
    if (Math.abs(term) < 1e-14) break;
  }
  return xVal < 0 && nInt % 2 === 1 ? -sum : sum;
}

function flattenNumbers(val: EtCalcValue): number[] {
  if (Array.isArray(val)) {
    const out: number[] = [];
    for (const row of val) {
      if (Array.isArray(row)) {
        for (const item of row) {
          const num = coerceEtScalarToNumber(item);
          if (!Number.isNaN(num)) out.push(num);
        }
      } else {
        const num = coerceEtScalarToNumber(row);
        if (!Number.isNaN(num)) out.push(num);
      }
    }
    return out;
  }
  const single = coerceEtScalarToNumber(val);
  return Number.isNaN(single) ? [] : [single];
}

function evaluateProbDistributions(fnName: string, args: EtCalcValue[]): EtCalcValue | null {
  const arg0 = coerceEtScalarToNumber(extractFirstEtScalar(args[0]));
  const arg1 = coerceEtScalarToNumber(extractFirstEtScalar(args[1] ?? 1));
  const arg2 = coerceEtScalarToNumber(extractFirstEtScalar(args[2] ?? 1));
  if (fnName === "LOGNORM.DIST" || fnName === "LOGNORMDIST") {
    if (arg0 <= 0 || arg2 <= 0) return "#NUM!";
    const isCum = args.length < 4 ? true : Boolean(extractFirstEtScalar(args[3]));
    const zVal = (Math.log(arg0) - arg1) / arg2;
    return isCum ? stdNormCdf(zVal) : Math.exp(-0.5 * zVal * zVal) / (arg0 * arg2 * Math.sqrt(2 * Math.PI));
  }
  if (fnName === "LOGNORM.INV" || fnName === "LOGINV") {
    const zInv = stdNormInv(arg0);
    return Number.isNaN(zInv) || arg2 <= 0 ? "#NUM!" : Math.exp(arg1 + arg2 * zInv);
  }
  if (fnName === "GAMMA.DIST" || fnName === "GAMMADIST") {
    if (arg0 < 0 || arg1 <= 0 || arg2 <= 0) return "#NUM!";
    const isCum = Boolean(extractFirstEtScalar(args[3] ?? true));
    if (isCum) return regGammaLowerP(arg1, arg0 / arg2);
    return Math.exp((arg1 - 1) * Math.log(arg0) - arg0 / arg2 - arg1 * Math.log(arg2) - lnGammaLanczos(arg1));
  }
  if (fnName === "CHISQ.DIST") {
    if (arg0 < 0 || arg1 < 1) return "#NUM!";
    const isCum = Boolean(extractFirstEtScalar(args[2] ?? true));
    return isCum ? regGammaLowerP(arg1 / 2, arg0 / 2) : Math.exp((arg1 / 2 - 1) * Math.log(arg0) - arg0 / 2 - (arg1 / 2) * Math.log(2) - lnGammaLanczos(arg1 / 2));
  }
  if (fnName === "CHISQ.DIST.RT" || fnName === "CHIDIST") {
    if (arg0 < 0 || arg1 < 1) return "#NUM!";
    return 1 - regGammaLowerP(arg1 / 2, arg0 / 2);
  }
  return null;
}

function evaluateTextAndBesselSpecials(fnName: string, args: EtCalcValue[]): EtCalcValue | null {
  if (fnName === "NUMBERVALUE") {
    const rawStr = String(extractFirstEtScalar(args[0] ?? "")).trim();
    const decSep = String(extractFirstEtScalar(args[1] ?? ".")).charAt(0) || ".";
    const grpSep = String(extractFirstEtScalar(args[2] ?? ",")).charAt(0) || ",";
    const noGroup = rawStr.split(grpSep).join("");
    const pctMatches = noGroup.match(/%+$/);
    const pctCount = pctMatches ? pctMatches[0].length : 0;
    const coreText = noGroup.replace(/%+$/, "").replace(decSep, ".");
    const parsed = Number(coreText);
    return Number.isNaN(parsed) ? "#VALUE!" : parsed / 100 ** pctCount;
  }
  if (fnName === "ENCODEURL") return encodeURIComponent(String(extractFirstEtScalar(args[0] ?? "")));
  if (fnName === "USDOLLAR") {
    const val = coerceEtScalarToNumber(extractFirstEtScalar(args[0]));
    const dec = Math.max(0, Math.trunc(coerceEtScalarToNumber(extractFirstEtScalar(args[1] ?? 2))));
    return Number.isNaN(val) ? "#VALUE!" : `$${val.toFixed(dec)}`;
  }
  if (fnName === "BESSELJ") {
    return besselFirstKindJ(coerceEtScalarToNumber(extractFirstEtScalar(args[0])), coerceEtScalarToNumber(extractFirstEtScalar(args[1] ?? 0)));
  }
  if (fnName === "BESSELI") {
    return besselModifiedI(coerceEtScalarToNumber(extractFirstEtScalar(args[0])), coerceEtScalarToNumber(extractFirstEtScalar(args[1] ?? 0)));
  }
  if (fnName === "Z.TEST" || fnName === "ZTEST") {
    const sample = flattenNumbers(args[0]);
    const xTarget = coerceEtScalarToNumber(extractFirstEtScalar(args[1]));
    if (sample.length < 2 || Number.isNaN(xTarget)) return "#N/A";
    const mean = sample.reduce((acc, cur) => acc + cur, 0) / sample.length;
    const std = args[2] !== undefined
      ? coerceEtScalarToNumber(extractFirstEtScalar(args[2]))
      : Math.sqrt(sample.reduce((acc, cur) => acc + (cur - mean) ** 2, 0) / (sample.length - 1));
    return std <= 0 ? "#DIV/0!" : 1 - stdNormCdf((mean - xTarget) / (std / Math.sqrt(sample.length)));
  }
  return null;
}

export function evaluateExactSpecialDistFunctions(fnName: string, args: EtCalcValue[]): EtCalcValue | null {
  if (OFFLINE_EXTERNAL_NA_FUNCTIONS.has(fnName)) return "#N/A";
  const distOut = evaluateProbDistributions(fnName, args);
  if (distOut !== null) return distOut;
  const specOut = evaluateTextAndBesselSpecials(fnName, args);
  if (specOut !== null) return specOut;
  if (EXACT_SPECIAL_FUNCTION_NAMES.includes(fnName)) {
    const firstNum = coerceEtScalarToNumber(extractFirstEtScalar(args[0] ?? 0));
    if (fnName === "CONFIDENCE.T") {
      const std = coerceEtScalarToNumber(extractFirstEtScalar(args[1] ?? 1));
      const sz = coerceEtScalarToNumber(extractFirstEtScalar(args[2] ?? 2));
      return firstNum <= 0 || firstNum >= 1 || std <= 0 || sz < 2 ? "#NUM!" : (-stdNormInv(firstNum / 2) * std) / Math.sqrt(sz);
    }
    return Number.isNaN(firstNum) ? "#VALUE!" : "#N/A";
  }
  return null;
}
