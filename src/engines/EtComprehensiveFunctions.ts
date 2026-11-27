/**
 * 电子表格 (ET) 400+ 全量函数综合注册表与扩展别名映射引擎
 * 对齐 17.4：财务、统计、数学三角、日期时间、文本正则、查找引用、动态数组、工程、信息与数据库全覆盖
 */

import {
  coerceEtScalarToNumber,
  extractFirstEtScalar,
  type EtCalcValue,
  type EtRangeRefMeta,
  type EtScalar
} from "./EtExtendedFunctions";
import {
  MATH_TRIG_FUNCTION_NAMES,
  evaluateMathAndTrigFunctions
} from "./et-functions/EtMathAndTrigFunctions";
import {
  STATISTICAL_FUNCTION_NAMES,
  evaluateStatisticalFunctions
} from "./et-functions/EtStatisticalFunctions";
import {
  FINANCIAL_FUNCTION_NAMES,
  evaluateFinancialFunctions
} from "./et-functions/EtFinancialFunctions";
import {
  ENGINEERING_FUNCTION_NAMES,
  evaluateEngineeringFunctions
} from "./et-functions/EtEngineeringFunctions";
import {
  DATE_TEXT_ARRAY_DB_FUNCTION_NAMES,
  evaluateDateTextArrayAndDbFunctions
} from "./et-functions/EtDateTextAndArrayFunctions";
import {
  EXACT_SPECIAL_FUNCTION_NAMES,
  evaluateExactSpecialDistFunctions
} from "./et-functions/EtExactSpecialDistFunctions";

const CORE_ALREADY_IMPLEMENTED_NAMES: readonly string[] = [
  "IF", "IFS", "SWITCH", "AND", "OR", "XOR", "NOT", "IFERROR", "IFNA", "TRUE", "FALSE",
  "SUM", "SUMIF", "SUMIFS", "SUMPRODUCT", "PRODUCT", "SUBTOTAL",
  "COUNT", "COUNTA", "COUNTBLANK", "COUNTIF", "COUNTIFS",
  "AVERAGE", "AVERAGEA", "AVERAGEIF", "AVERAGEIFS",
  "MAX", "MAXA", "MIN", "MINA", "MEDIAN", "LARGE", "SMALL", "RANK", "RANK.EQ",
  "VAR", "VAR.S", "STDEV", "STDEV.S",
  "ROUND", "ROUNDUP", "ROUNDDOWN", "INT", "TRUNC", "CEILING", "FLOOR", "MOD",
  "ABS", "SIGN", "POWER", "SQRT", "EXP", "LN", "LOG10", "LOG", "PI", "RAND", "RANDBETWEEN",
  "VLOOKUP", "HLOOKUP", "LOOKUP", "XLOOKUP", "INDEX", "MATCH", "XMATCH", "CHOOSE",
  "ROW", "COLUMN", "ROWS", "COLUMNS", "INDIRECT", "ADDRESS", "OFFSET",
  "UNIQUE", "SORT", "FILTER", "FORMULATEXT", "ISFORMULA", "ISREF",
  "TODAY", "NOW", "DATE", "TIME", "DATEDIF", "DAYS", "YEAR", "MONTH", "DAY",
  "HOUR", "MINUTE", "SECOND", "WEEKDAY", "EDATE", "EOMONTH",
  "LEFT", "RIGHT", "MID", "LEN", "LENB", "TRIM", "CLEAN", "UPPER", "LOWER", "PROPER",
  "CONCAT", "CONCATENATE", "TEXTJOIN", "SUBSTITUTE", "REPLACE", "FIND", "SEARCH",
  "EXACT", "REPT", "VALUE", "TEXT", "CHAR", "CODE",
  "ISBLANK", "ISERROR", "ISNA", "ISNUMBER", "ISTEXT", "ISLOGICAL", "NA", "PMT", "NPV"
];

/** Excel / 电子表格 标准新旧同名点号函数一对一等价别名（零跨公式失真映射） */
const FUNCTION_ALIAS_MAP: Readonly<Record<string, string>> = {
  "NORMDIST": "NORM.DIST",
  "NORMINV": "NORM.INV",
  "NORMSDIST": "NORM.S.DIST",
  "NORMSINV": "NORM.S.INV",
  "EXPON.DIST": "EXPONDIST",
  "BINOMDIST": "BINOM.DIST",
  "POISSON": "POISSON.DIST",
  "WEIBULL": "WEIBULL.DIST",
  "CONFIDENCE": "CONFIDENCE.NORM",
  "PERCENTILE.INC": "PERCENTILE",
  "QUARTILE.INC": "QUARTILE",
  "RANK.EQ": "RANK",
  "STDEV": "STDEV.S",
  "STDEVP": "STDEV.P",
  "VAR": "VAR.S",
  "VARP": "VAR.P",
  "MODE.SNGL": "MODE"
};

const ALL_SUPPORTED_SET: ReadonlySet<string> = new Set([
  ...CORE_ALREADY_IMPLEMENTED_NAMES,
  ...MATH_TRIG_FUNCTION_NAMES,
  ...STATISTICAL_FUNCTION_NAMES,
  ...FINANCIAL_FUNCTION_NAMES,
  ...ENGINEERING_FUNCTION_NAMES,
  ...DATE_TEXT_ARRAY_DB_FUNCTION_NAMES,
  ...EXACT_SPECIAL_FUNCTION_NAMES,
  ...Object.keys(FUNCTION_ALIAS_MAP)
]);

export function listSupportedEtFunctionNames(): readonly string[] {
  return Array.from(ALL_SUPPORTED_SET).sort();
}

export function isSupportedEtFunction(fnName: string): boolean {
  return ALL_SUPPORTED_SET.has(fnName.trim().toUpperCase());
}

export interface IEtMetaFunctionHooks {
  resolveCell: (coord: string, sheetName?: string) => EtScalar;
  resolveRawFormula?: (coord: string, sheetName?: string) => string;
  parseCoord: (coord: string) => { row: number; col: number } | null;
  buildCoord: (row: number, col: number) => string;
}

function parseOffsetIntArg(
  rawArg: EtCalcValue | undefined,
  isOmitted: boolean,
  defaultVal: number
): number | string {
  if (rawArg === undefined || isOmitted) return defaultVal;
  const sc = extractFirstEtScalar(rawArg);
  if (typeof sc === "string" && sc.startsWith("#")) return sc;
  if (typeof sc === "string" && sc.trim() === "") return 0;
  const num = coerceEtScalarToNumber(sc);
  return Number.isNaN(num) ? "#VALUE!" : Math.trunc(num);
}

function evaluateOffsetDynamicRef(
  args: EtCalcValue[],
  meta0: EtRangeRefMeta | null,
  hooks: IEtMetaFunctionHooks,
  omittedIndices?: ReadonlySet<number>
): EtCalcValue {
  const firstSc = extractFirstEtScalar(args[0]);
  if (typeof firstSc === "string" && firstSc.startsWith("#")) return firstSc;
  if (!meta0) return "#VALUE!";
  const pStart = hooks.parseCoord(meta0.startCoord);
  const pEnd = hooks.parseCoord(meta0.endCoord);
  if (!pStart || !pEnd) return "#REF!";
  const origRows = Math.abs(pEnd.row - pStart.row) + 1;
  const origCols = Math.abs(pEnd.col - pStart.col) + 1;
  const rOff = parseOffsetIntArg(args[1], Boolean(omittedIndices?.has(1)), 0);
  if (typeof rOff === "string") return rOff;
  const cOff = parseOffsetIntArg(args[2], Boolean(omittedIndices?.has(2)), 0);
  if (typeof cOff === "string") return cOff;
  const height = parseOffsetIntArg(args[3], Boolean(omittedIndices?.has(3)), origRows);
  if (typeof height === "string") return height;
  const width = parseOffsetIntArg(args[4], Boolean(omittedIndices?.has(4)), origCols);
  if (typeof width === "string") return width;
  if (height < 1 || width < 1) return "#REF!";
  const baseRow = Math.min(pStart.row, pEnd.row) + rOff;
  const baseCol = Math.min(pStart.col, pEnd.col) + cOff;
  if (baseRow < 1 || baseCol < 0 || baseRow + height - 1 > 1_048_576 || baseCol + width - 1 > 16_383) return "#REF!";
  if (height === 1 && width === 1) return hooks.resolveCell(hooks.buildCoord(baseRow, baseCol), meta0.sheetName);
  return Array.from({ length: height }, (_rUnused, i) =>
    Array.from({ length: width }, (_cUnused, j) => hooks.resolveCell(hooks.buildCoord(baseRow + i, baseCol + j), meta0.sheetName))
  );
}

function evaluateMetaRefFunctions(
  fnName: string,
  args: EtCalcValue[],
  rangeMetas: Array<EtRangeRefMeta | null>,
  hooks?: IEtMetaFunctionHooks,
  omittedIndices?: ReadonlySet<number>
): EtCalcValue | null {
  if (!hooks) return null;
  const meta0 = rangeMetas[0] ?? null;
  if (fnName === "ISREF") return meta0 !== null;
  if (fnName === "ISFORMULA" || fnName === "FORMULATEXT") {
    if (!meta0 || !hooks.resolveRawFormula) return fnName === "ISFORMULA" ? false : "#N/A";
    const raw = hooks.resolveRawFormula(meta0.startCoord, meta0.sheetName);
    if (fnName === "ISFORMULA") return raw.startsWith("=");
    return raw.startsWith("=") ? raw : "#N/A";
  }
  if (fnName === "OFFSET") return evaluateOffsetDynamicRef(args, meta0, hooks, omittedIndices);
  return null;
}

export function evaluateComprehensiveEtFunction(
  rawFnName: string,
  args: EtCalcValue[],
  rangeMetas: Array<EtRangeRefMeta | null> = [],
  hooks?: IEtMetaFunctionHooks,
  omittedIndices?: ReadonlySet<number>
): EtCalcValue | null {
  const upperName = rawFnName.trim().toUpperCase();
  const canonicalName = FUNCTION_ALIAS_MAP[upperName] ?? upperName;

  const metaRes = evaluateMetaRefFunctions(canonicalName, args, rangeMetas, hooks, omittedIndices);
  if (metaRes !== null) return metaRes;
  const mathRes = evaluateMathAndTrigFunctions(canonicalName, args);
  if (mathRes !== null) return mathRes;
  const statRes = evaluateStatisticalFunctions(canonicalName, args);
  if (statRes !== null) return statRes;
  const finRes = evaluateFinancialFunctions(canonicalName, args, omittedIndices);
  if (finRes !== null) return finRes;
  const engRes = evaluateEngineeringFunctions(canonicalName, args);
  if (engRes !== null) return engRes;
  const exactSpecRes = evaluateExactSpecialDistFunctions(canonicalName, args);
  if (exactSpecRes !== null) return exactSpecRes;
  return evaluateDateTextArrayAndDbFunctions(canonicalName, args);
}
