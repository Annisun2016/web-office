/**
 * 电子表格 (ET) 财务函数库：货币时间价值、折旧、IRR/XIRR 与债券贴现
 */

import { excelSerial1900ToYmd, parseStringToExcelSerial1900 } from "../EtCellInputAndDateSystem";
import {
  coerceEtScalarToNumber,
  collectNumericList,
  extractFirstEtScalar,
  findFirstErrorInCalcArgs,
  flattenEtValueToList,
  type EtCalcValue,
  type EtScalar
} from "../EtExtendedFunctions";

const MAX_IRR_ITERATIONS = 80;
const IRR_TOLERANCE = 1e-7;
const DAYS_PER_YEAR_365 = 365;
const MS_PER_DAY = 86_400_000;

export const FINANCIAL_FUNCTION_NAMES: readonly string[] = [
  "PV", "FV", "IPMT", "PPMT", "ISPMT", "CUMIPMT", "CUMPRINC",
  "NPER", "RATE", "IRR", "MIRR", "XIRR", "XNPV",
  "SLN", "SYD", "DB", "DDB", "VDB",
  "EFFECT", "NOMINAL", "FVSCHEDULE", "PDURATION", "RRI",
  "DOLLARDE", "DOLLARFR", "DISC", "INTRATE", "RECEIVED",
  "PRICEDISC", "YIELDDISC", "TBILLEQ", "TBILLPRICE", "TBILLYIELD",
  "ACCRINT", "ACCRINTM"
];

function computePmtCore(rate: number, nper: number, pv: number, fv = 0, payType = 0): number {
  if (nper === 0) return Number.NaN;
  if (rate === 0) return -(pv + fv) / nper;
  const factor = (1 + rate) ** nper;
  return -(rate * (fv + pv * factor)) / ((1 + rate * payType) * (factor - 1));
}

function computeFvCore(rate: number, nper: number, pmt: number, pv: number, payType = 0): number {
  if (rate === 0) return -(pv + pmt * nper);
  const factor = (1 + rate) ** nper;
  return -(pv * factor + (pmt * (1 + rate * payType) * (factor - 1)) / rate);
}

function evaluateTimeValueOfMoney(fnName: string, args: EtCalcValue[]): EtScalar | null {
  const rate = coerceEtScalarToNumber(extractFirstEtScalar(args[0] ?? 0));
  const second = coerceEtScalarToNumber(extractFirstEtScalar(args[1] ?? 0));
  const third = coerceEtScalarToNumber(extractFirstEtScalar(args[2] ?? 0));
  if (fnName === "FV") {
    const pv = coerceEtScalarToNumber(extractFirstEtScalar(args[3] ?? 0));
    const payType = coerceEtScalarToNumber(extractFirstEtScalar(args[4] ?? 0)) !== 0 ? 1 : 0;
    return computeFvCore(rate, second, third, pv, payType);
  }
  if (fnName === "PV") {
    const fv = coerceEtScalarToNumber(extractFirstEtScalar(args[3] ?? 0));
    const payType = coerceEtScalarToNumber(extractFirstEtScalar(args[4] ?? 0)) !== 0 ? 1 : 0;
    if (rate === 0) return -(fv + third * second);
    const factor = (1 + rate) ** second;
    return -(fv + (third * (1 + rate * payType) * (factor - 1)) / rate) / factor;
  }
  if (fnName === "NPER") {
    const fv = coerceEtScalarToNumber(extractFirstEtScalar(args[3] ?? 0));
    const payType = coerceEtScalarToNumber(extractFirstEtScalar(args[4] ?? 0)) !== 0 ? 1 : 0;
    if (rate === 0) return second === 0 ? "#DIV/0!" : -(third + fv) / second;
    const adjPmt = second * (1 + rate * payType);
    const ratio = (adjPmt - fv * rate) / (third * rate + adjPmt);
    return ratio <= 0 ? "#NUM!" : Math.log(ratio) / Math.log(1 + rate);
  }
  return evaluateLoanScheduleFunctions(fnName, args, rate, second, third);
}

function computeSinglePeriodIpmt(rate: number, per: number, totalPmt: number, pv: number, payType: number): number {
  if (payType === 1) {
    if (per <= 1) return 0;
    return (computeFvCore(rate, per - 1, totalPmt, pv, 1) * rate) / (1 + rate);
  }
  return computeFvCore(rate, per - 1, totalPmt, pv, 0) * rate;
}

function evaluateLoanScheduleFunctions(
  fnName: string,
  args: EtCalcValue[],
  rate: number,
  perOrNper: number,
  thirdVal: number
): EtScalar | null {
  if (fnName === "IPMT" || fnName === "PPMT") {
    const pv = coerceEtScalarToNumber(extractFirstEtScalar(args[3] ?? 0));
    const fv = coerceEtScalarToNumber(extractFirstEtScalar(args[4] ?? 0));
    const payType = coerceEtScalarToNumber(extractFirstEtScalar(args[5] ?? 0)) !== 0 ? 1 : 0;
    if (perOrNper < 1 || perOrNper > thirdVal) return "#NUM!";
    const totalPmt = computePmtCore(rate, thirdVal, pv, fv, payType);
    const ipmtVal = computeSinglePeriodIpmt(rate, perOrNper, totalPmt, pv, payType);
    return fnName === "IPMT" ? ipmtVal : totalPmt - ipmtVal;
  }
  if (fnName === "ISPMT") {
    const pv = coerceEtScalarToNumber(extractFirstEtScalar(args[3] ?? 0));
    return thirdVal === 0 ? "#DIV/0!" : pv * rate * (perOrNper / thirdVal - 1);
  }
  if (fnName === "CUMIPMT" || fnName === "CUMPRINC") {
    const startRaw = coerceEtScalarToNumber(extractFirstEtScalar(args[3]));
    const endRaw = coerceEtScalarToNumber(extractFirstEtScalar(args[4]));
    const payTypeRaw = coerceEtScalarToNumber(extractFirstEtScalar(args[5] ?? 0));
    if ([rate, perOrNper, thirdVal, startRaw, endRaw, payTypeRaw].some(Number.isNaN)) return "#VALUE!";
    const startPer = Math.ceil(startRaw);
    const endPer = Math.floor(endRaw);
    if (payTypeRaw !== 0 && payTypeRaw !== 1) return "#NUM!";
    if (rate <= 0 || perOrNper <= 0 || thirdVal <= 0 || startPer < 1 || endPer < startPer || endPer > perOrNper) {
      return "#NUM!";
    }
    const payType = payTypeRaw === 1 ? 1 : 0;
    const totalPmt = computePmtCore(rate, perOrNper, thirdVal, 0, payType);
    let sumAmt = 0;
    for (let i = startPer; i <= endPer; i += 1) {
      const ipmtStep = computeSinglePeriodIpmt(rate, i, totalPmt, thirdVal, payType);
      sumAmt += fnName === "CUMIPMT" ? ipmtStep : totalPmt - ipmtStep;
    }
    return sumAmt;
  }
  return null;
}

function solveNewtonIrr(cashFlows: number[], guess = 0.1): number {
  let currRate = guess;
  if (!Number.isFinite(currRate) || currRate <= -1) return Number.NaN;
  for (let i = 0; i < MAX_IRR_ITERATIONS; i += 1) {
    let npvVal = 0;
    let derivVal = 0;
    for (let j = 0; j < cashFlows.length; j += 1) {
      const denom = (1 + currRate) ** j;
      npvVal += cashFlows[j] / denom;
      if (j > 0) derivVal -= (j * cashFlows[j]) / ((1 + currRate) ** (j + 1));
    }
    if (Math.abs(npvVal) < IRR_TOLERANCE) return currRate;
    if (Math.abs(derivVal) < 1e-12 || !Number.isFinite(derivVal)) break;
    let nextRate = currRate - npvVal / derivVal;
    if (nextRate <= -0.999999) nextRate = (currRate - 1) / 2;
    currRate = nextRate;
  }
  return Number.NaN;
}

function hasBothPositiveAndNegativeFlows(flows: readonly number[]): boolean {
  return flows.some((cf) => cf > 0) && flows.some((cf) => cf < 0);
}

function solveRateWithTypeAndGuess(
  args: EtCalcValue[],
  omittedIndices?: ReadonlySet<number>
): EtScalar {
  const nper = coerceEtScalarToNumber(extractFirstEtScalar(args[0]));
  const pmt = coerceEtScalarToNumber(extractFirstEtScalar(args[1]));
  const pv = coerceEtScalarToNumber(extractFirstEtScalar(args[2]));
  const fv = args[3] !== undefined && !omittedIndices?.has(3) ? coerceEtScalarToNumber(extractFirstEtScalar(args[3])) : 0;
  const typeRaw = args[4] !== undefined && !omittedIndices?.has(4) ? coerceEtScalarToNumber(extractFirstEtScalar(args[4])) : 0;
  const guess = args[5] !== undefined && !omittedIndices?.has(5) ? coerceEtScalarToNumber(extractFirstEtScalar(args[5])) : 0.1;
  if ([nper, pmt, pv, fv, typeRaw, guess].some(Number.isNaN)) return "#VALUE!";
  if (nper <= 0 || guess <= -1) return "#NUM!";
  const payType = typeRaw !== 0 ? 1 : 0;
  let est = guess;
  for (let i = 0; i < MAX_IRR_ITERATIONS; i += 1) {
    const diff = computeFvCore(est, nper, pmt, pv, payType) - fv;
    if (Math.abs(diff) < IRR_TOLERANCE) return est;
    const stepDiff = computeFvCore(est + 1e-6, nper, pmt, pv, payType) - fv;
    const slope = (stepDiff - diff) / 1e-6;
    if (Math.abs(slope) < 1e-12 || !Number.isFinite(slope)) break;
    let nextEst = est - diff / slope;
    if (nextEst <= -0.999999) nextEst = (est - 1) / 2;
    est = nextEst;
  }
  return "#NUM!";
}

function evaluateCashFlowAndRate(
  fnName: string,
  args: EtCalcValue[],
  omittedIndices?: ReadonlySet<number>
): EtScalar | null {
  if (fnName === "IRR") {
    const flows = collectNumericList([args[0]]);
    if (!hasBothPositiveAndNegativeFlows(flows)) return "#NUM!";
    const guess = args[1] !== undefined && !omittedIndices?.has(1) ? coerceEtScalarToNumber(extractFirstEtScalar(args[1])) : 0.1;
    if (Number.isNaN(guess)) return "#VALUE!";
    const irrVal = solveNewtonIrr(flows, guess);
    return Number.isNaN(irrVal) ? "#NUM!" : irrVal;
  }
  if (fnName === "MIRR") {
    const flows = collectNumericList([args[0]]);
    const finRate = coerceEtScalarToNumber(extractFirstEtScalar(args[1]));
    const reinvRate = coerceEtScalarToNumber(extractFirstEtScalar(args[2]));
    if (Number.isNaN(finRate) || Number.isNaN(reinvRate)) return "#VALUE!";
    const countN = flows.length - 1;
    if (countN < 1 || !hasBothPositiveAndNegativeFlows(flows)) return "#DIV/0!";
    const posFv = flows.reduce((acc, cf, idx) => (cf > 0 ? acc + cf * (1 + reinvRate) ** (countN - idx) : acc), 0);
    const negPv = flows.reduce((acc, cf, idx) => (cf < 0 ? acc + cf / (1 + finRate) ** idx : acc), 0);
    if (posFv <= 0 || negPv >= 0) return "#DIV/0!";
    return (posFv / -negPv) ** (1 / countN) - 1;
  }
  if (fnName === "RATE") {
    return solveRateWithTypeAndGuess(args, omittedIndices);
  }
  return evaluateDatedCashFlows(fnName, args, omittedIndices);
}

function parseFinancialDateMs(raw: EtScalar | undefined): number | null {
  if (raw === undefined || typeof raw === "boolean") return null;
  if (typeof raw === "number" || /^\d{1,7}(?:\.\d+)?$/.test(String(raw).trim())) {
    const serial = typeof raw === "number" ? raw : Number(String(raw).trim());
    if (!Number.isFinite(serial) || serial < 1) return null;
    const ymd = excelSerial1900ToYmd(Math.floor(serial));
    if (!ymd) return null;
    const safeDay = ymd.year === 1900 && ymd.month === 2 && ymd.day === 29 ? 28 : ymd.day;
    return Date.UTC(ymd.year, ymd.month - 1, safeDay);
  }
  const str = String(raw).trim();
  if (!str) return null;
  const serialFromStr = parseStringToExcelSerial1900(str);
  if (serialFromStr !== null) {
    const ymd = excelSerial1900ToYmd(Math.floor(serialFromStr));
    if (ymd) {
      const safeDay = ymd.year === 1900 && ymd.month === 2 && ymd.day === 29 ? 28 : ymd.day;
      return Date.UTC(ymd.year, ymd.month - 1, safeDay);
    }
  }
  const isoMatch = str.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s].*)?$/);
  if (isoMatch) {
    const [yr, mo, dy] = [Number(isoMatch[1]), Number(isoMatch[2]), Number(isoMatch[3])];
    const dt = new Date(Date.UTC(yr, mo - 1, dy));
    if (dt.getUTCFullYear() === yr && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === dy) {
      return dt.getTime();
    }
    return null;
  }
  return null;
}

function evaluateDatedCashFlows(
  fnName: string,
  args: EtCalcValue[],
  omittedIndices?: ReadonlySet<number>
): EtScalar | null {
  if (fnName !== "XNPV" && fnName !== "XIRR") return null;
  const valuesIdx = fnName === "XNPV" ? 1 : 0;
  const datesIdx = fnName === "XNPV" ? 2 : 1;
  const flows = collectNumericList([args[valuesIdx]]);
  const rawDates = flattenEtValueToList(args[datesIdx]);
  const parsedDates = rawDates.map(parseFinancialDateMs);
  if (flows.length === 0 || flows.length !== parsedDates.length || parsedDates.some((ms) => ms === null)) {
    return "#VALUE!";
  }
  const dates = parsedDates as number[];
  const baseTime = dates[0];
  const computeXnpvAt = (rateVal: number): number =>
    flows.reduce((acc, cf, idx) => acc + cf / (1 + rateVal) ** ((dates[idx] - baseTime) / MS_PER_DAY / DAYS_PER_YEAR_365), 0);

  if (fnName === "XNPV") {
    const discRate = coerceEtScalarToNumber(extractFirstEtScalar(args[0]));
    if (Number.isNaN(discRate)) return "#VALUE!";
    return discRate <= -1 ? "#NUM!" : computeXnpvAt(discRate);
  }
  if (!hasBothPositiveAndNegativeFlows(flows)) return "#NUM!";
  let currRate = args[2] !== undefined && !omittedIndices?.has(2) ? coerceEtScalarToNumber(extractFirstEtScalar(args[2])) : 0.1;
  if (Number.isNaN(currRate)) return "#VALUE!";
  if (currRate <= -1) return "#NUM!";
  for (let i = 0; i < MAX_IRR_ITERATIONS; i += 1) {
    const valAtR = computeXnpvAt(currRate);
    if (Math.abs(valAtR) < IRR_TOLERANCE) return currRate;
    const deriv = (computeXnpvAt(currRate + 1e-5) - valAtR) / 1e-5;
    if (Math.abs(deriv) < 1e-12) break;
    currRate -= valAtR / deriv;
  }
  return "#NUM!";
}

function evaluateDepreciationAndGrowth(fnName: string, args: EtCalcValue[]): EtScalar | null {
  const cost = coerceEtScalarToNumber(extractFirstEtScalar(args[0] ?? 0));
  const salvage = coerceEtScalarToNumber(extractFirstEtScalar(args[1] ?? 0));
  const life = coerceEtScalarToNumber(extractFirstEtScalar(args[2] ?? 1));
  if (fnName === "SLN") return life === 0 ? "#DIV/0!" : (cost - salvage) / life;
  if (fnName === "SYD") {
    const period = coerceEtScalarToNumber(extractFirstEtScalar(args[3] ?? 1));
    if (life <= 0 || period < 1 || period > life) return "#NUM!";
    return ((cost - salvage) * (life - period + 1) * 2) / (life * (life + 1));
  }
  if (fnName === "DDB" || fnName === "VDB" || fnName === "DB") {
    const period = Math.floor(coerceEtScalarToNumber(extractFirstEtScalar(args[3] ?? 1)));
    const factor = fnName === "DDB" && args[4] !== undefined ? coerceEtScalarToNumber(extractFirstEtScalar(args[4])) : 2;
    if (cost < 0 || salvage < 0 || life <= 0 || period < 1) return "#NUM!";
    const rate = fnName === "DB" ? 1 - (salvage / Math.max(1, cost)) ** (1 / life) : factor / life;
    let bookVal = cost;
    let dep = 0;
    for (let i = 1; i <= period; i += 1) {
      dep = Math.min(bookVal - salvage, bookVal * rate);
      bookVal -= Math.max(0, dep);
    }
    return Math.max(0, dep);
  }
  return evaluateInterestConversions(fnName, args, cost, salvage, life);
}

function evaluateInterestConversions(
  fnName: string,
  args: EtCalcValue[],
  firstArg: number,
  secondArg: number,
  thirdArg: number
): EtScalar | null {
  if (fnName === "EFFECT") {
    const npery = Math.floor(secondArg);
    return firstArg <= 0 || npery < 1 ? "#NUM!" : (1 + firstArg / npery) ** npery - 1;
  }
  if (fnName === "NOMINAL") {
    const npery = Math.floor(secondArg);
    return firstArg <= 0 || npery < 1 ? "#NUM!" : npery * ((1 + firstArg) ** (1 / npery) - 1);
  }
  if (fnName === "FVSCHEDULE") {
    const rates = collectNumericList([args[1]]);
    return rates.reduce((acc, rateItem) => acc * (1 + rateItem), firstArg);
  }
  if (fnName === "PDURATION") {
    if (firstArg <= 0 || secondArg <= 0 || thirdArg <= 0) return "#NUM!";
    return (Math.log(thirdArg) - Math.log(secondArg)) / Math.log(1 + firstArg);
  }
  if (fnName === "RRI") {
    if (firstArg <= 0 || secondArg <= 0 || thirdArg < 0) return "#NUM!";
    return (thirdArg / secondArg) ** (1 / firstArg) - 1;
  }
  return evaluateBondAndTreasury(fnName, args, firstArg, secondArg);
}

function parseDaysBetweenDates(startRaw: EtScalar, endRaw: EtScalar): number | "#VALUE!" | "#NUM!" {
  const dStart = parseFinancialDateMs(startRaw);
  const dEnd = parseFinancialDateMs(endRaw);
  if (dStart === null || dEnd === null) return "#VALUE!";
  const diffDays = Math.round((dEnd - dStart) / MS_PER_DAY);
  return diffDays <= 0 ? "#NUM!" : diffDays;
}

function evaluateBondAndTreasury(
  fnName: string,
  args: EtCalcValue[],
  firstNum: number,
  secondNum: number
): EtScalar | null {
  if (fnName === "DOLLARDE") {
    const fracBase = Math.floor(secondNum);
    if (fracBase < 1) return "#NUM!";
    const intPart = Math.trunc(firstNum);
    const rem = firstNum - intPart;
    const scale = 10 ** Math.ceil(Math.log10(Math.max(10, fracBase)));
    return intPart + (rem * scale) / fracBase;
  }
  if (fnName === "DOLLARFR") {
    const fracBase = Math.floor(secondNum);
    if (fracBase < 1) return "#NUM!";
    const intPart = Math.trunc(firstNum);
    const scale = 10 ** Math.ceil(Math.log10(Math.max(10, fracBase)));
    return intPart + ((firstNum - intPart) * fracBase) / scale;
  }
  if (fnName === "TBILLPRICE" || fnName === "TBILLYIELD" || fnName === "TBILLEQ") {
    const days = parseDaysBetweenDates(extractFirstEtScalar(args[0]), extractFirstEtScalar(args[1]));
    if (typeof days === "string") return days;
    const thirdParam = coerceEtScalarToNumber(extractFirstEtScalar(args[2]));
    if (Number.isNaN(thirdParam)) return "#VALUE!";
    if (fnName === "TBILLPRICE") return 100 * (1 - (thirdParam * days) / 360);
    if (fnName === "TBILLYIELD") return ((100 - thirdParam) / thirdParam) * (360 / days);
    return (365 * thirdParam) / (360 - thirdParam * days);
  }
  if (["DISC", "INTRATE", "RECEIVED", "PRICEDISC", "YIELDDISC", "ACCRINT", "ACCRINTM"].includes(fnName)) {
    const days = parseDaysBetweenDates(extractFirstEtScalar(args[0]), extractFirstEtScalar(args[1]));
    if (typeof days === "string") return days;
    const val3 = coerceEtScalarToNumber(extractFirstEtScalar(args[2]));
    const val4 = coerceEtScalarToNumber(extractFirstEtScalar(args[3] ?? 100));
    if (Number.isNaN(val3) || Number.isNaN(val4)) return "#VALUE!";
    if (fnName === "DISC") return ((val4 - val3) / val4) * (360 / days);
    if (fnName === "INTRATE") return ((val4 - val3) / val3) * (360 / days);
    if (fnName === "RECEIVED") return val3 / (1 - val4 * (days / 360));
    if (fnName === "PRICEDISC") return val4 - val4 * val3 * (days / 360);
    if (fnName === "YIELDDISC") return ((val4 - val3) / val3) * (360 / days);
    return val4 * val3 * (days / 365);
  }
  return null;
}

const SUPPORTED_FINANCIAL_FN_SET: ReadonlySet<string> = new Set(FINANCIAL_FUNCTION_NAMES);

export function evaluateFinancialFunctions(
  fnName: string,
  args: EtCalcValue[],
  omittedIndices?: ReadonlySet<number>
): EtCalcValue | null {
  if (!SUPPORTED_FINANCIAL_FN_SET.has(fnName)) return null;
  const firstErr = findFirstErrorInCalcArgs(args);
  if (firstErr) return firstErr;
  const tvmRes = evaluateTimeValueOfMoney(fnName, args);
  if (tvmRes !== null) return tvmRes;
  const cfRes = evaluateCashFlowAndRate(fnName, args, omittedIndices);
  if (cfRes !== null) return cfRes;
  return evaluateDepreciationAndGrowth(fnName, args);
}
