/**
 * 电子表格 (ET) 条件聚合空白语义精确求值引擎
 * 严格区分物理未定义空白 (isTrulyBlank=true) 与公式零长字符串 ="" (isTrulyBlank=false)
 */

import { addSubWithExcelPrecision15, normalizeExcelPrecision15 } from "./EtOoxmlNumFmtFormatter";
import {
  extractFirstEtScalar,
  flattenEtValueToList,
  hasCircularErrorInValues,
  isScalarFormulaError,
  matchesExcelCriteria,
  type EtCalcValue,
  type EtRangeRefMeta,
  type EtScalar
} from "./EtExtendedFunctions";

const ASCII_CODE_A = 65;

export interface ConditionalSparsePos {
  coord: string;
  row: number;
  col: number;
}

export interface ConditionalSparseSheetIndex {
  entries: ConditionalSparsePos[];
}

export interface ConditionalAreaBounds {
  sheetName?: string;
  minRow: number;
  maxRow: number;
  minCol: number;
  maxCol: number;
  rowSpan: number;
  colSpan: number;
}

function parseCoordSimple(coord: string): { row: number; col: number } | null {
  const match = coord.trim().replace(/\$/g, "").toUpperCase().match(/^([A-Z]{1,3})(\d+)$/);
  if (!match || match[2].startsWith("0")) return null;
  let colNum = 0;
  for (let i = 0; i < match[1].length; i += 1) {
    colNum = colNum * 26 + (match[1].charCodeAt(i) - ASCII_CODE_A + 1);
  }
  return { row: Number.parseInt(match[2], 10), col: colNum - 1 };
}

function buildCoordSimple(row: number, col: number): string {
  let num = Math.max(0, col) + 1;
  let out = "";
  while (num > 0) {
    const rem = (num - 1) % 26;
    out = String.fromCharCode(ASCII_CODE_A + rem) + out;
    num = Math.floor((num - 1) / 26);
  }
  return `${out}${Math.max(1, row)}`;
}

function parseSingleMetaBounds(meta: EtRangeRefMeta | null | undefined): ConditionalAreaBounds | null {
  if (!meta || (meta.areaCount ?? 1) > 1) return null;
  const p1 = parseCoordSimple(meta.startCoord);
  const p2 = parseCoordSimple(meta.endCoord);
  if (!p1 || !p2) return null;
  const [minRow, maxRow] = [Math.min(p1.row, p2.row), Math.max(p1.row, p2.row)];
  const [minCol, maxCol] = [Math.min(p1.col, p2.col), Math.max(p1.col, p2.col)];
  return { sheetName: meta.sheetName, minRow, maxRow, minCol, maxCol, rowSpan: maxRow - minRow + 1, colSpan: maxCol - minCol + 1 };
}

function extractDenseBlankFlags(
  meta: EtRangeRefMeta | null | undefined,
  expectedLength: number,
  isCellTrulyBlank?: (coord: string, sheetName?: string) => boolean
): boolean[] | undefined {
  if (!isCellTrulyBlank || !meta || (meta.areaCount ?? 1) > 1) return undefined;
  const bnd = parseSingleMetaBounds(meta);
  if (!bnd || bnd.rowSpan * bnd.colSpan !== expectedLength) return undefined;
  const flags: boolean[] = [];
  for (let i = bnd.minRow; i <= bnd.maxRow; i += 1) {
    for (let j = bnd.minCol; j <= bnd.maxCol; j += 1) {
      flags.push(isCellTrulyBlank(buildCoordSimple(i, j), bnd.sheetName));
    }
  }
  return flags;
}

function getArrayShape(val: EtCalcValue | undefined): { rows: number; cols: number } {
  if (!Array.isArray(val)) return { rows: 1, cols: 1 };
  if (Array.isArray(val[0])) return { rows: val.length, cols: val[0].length };
  return { rows: 1, cols: val.length };
}

function finalizeAggregatedNumbers(fnName: string, nums: readonly number[]): EtCalcValue {
  if (fnName === "MAXIFS") return nums.length === 0 ? 0 : Math.max(...nums);
  if (fnName === "MINIFS") return nums.length === 0 ? 0 : Math.min(...nums);
  const total = nums.reduce((acc, cur) => addSubWithExcelPrecision15(acc, cur, false), 0);
  if (fnName === "AVERAGEIF" || fnName === "AVERAGEIFS") {
    return nums.length === 0 ? "#DIV/0!" : normalizeExcelPrecision15(total / nums.length);
  }
  return normalizeExcelPrecision15(total);
}

function evaluateDenseCountIfsWithBlanks(
  args: EtCalcValue[],
  rangeMetas: ReadonlyArray<EtRangeRefMeta | null>,
  isCellTrulyBlank?: (coord: string, sheetName?: string) => boolean
): EtCalcValue {
  if (args.length < 2 || args.length % 2 !== 0) return "#VALUE!";
  const baseShape = getArrayShape(args[0]);
  const pairLists: EtScalar[][] = [];
  const pairBlanks: Array<boolean[] | undefined> = [];
  const pairCrits: EtScalar[] = [];
  for (let j = 0; j + 1 < args.length; j += 2) {
    if (isScalarFormulaError(args[j])) return args[j] as string;
    const curShape = getArrayShape(args[j]);
    if (curShape.rows !== baseShape.rows || curShape.cols !== baseShape.cols) return "#VALUE!";
    const flat = flattenEtValueToList(args[j]);
    pairLists.push(flat);
    pairBlanks.push(extractDenseBlankFlags(rangeMetas[j], flat.length, isCellTrulyBlank));
    pairCrits.push(extractFirstEtScalar(args[j + 1]));
  }
  const totalLen = pairLists[0]?.length ?? 0;
  let matchCount = 0;
  for (let i = 0; i < totalLen; i += 1) {
    let allOk = true;
    for (let k = 0; k < pairLists.length; k += 1) {
      if (!matchesExcelCriteria(pairLists[k]![i] ?? "", pairCrits[k]!, pairBlanks[k]?.[i])) {
        allOk = false;
        break;
      }
    }
    if (allOk) matchCount += 1;
  }
  return matchCount;
}

function evaluateDenseMultiIfsAgg(
  fnName: string,
  args: EtCalcValue[],
  rangeMetas: ReadonlyArray<EtRangeRefMeta | null>,
  isCellTrulyBlank?: (coord: string, sheetName?: string) => boolean
): EtCalcValue {
  if (args.length < 3 || args.length % 2 === 0) return "#VALUE!";
  if (isScalarFormulaError(args[0])) return args[0];
  const baseShape = getArrayShape(args[0]);
  const pairLists: EtScalar[][] = [];
  const pairBlanks: Array<boolean[] | undefined> = [];
  const pairCrits: EtScalar[] = [];
  for (let j = 1; j + 1 < args.length; j += 2) {
    if (isScalarFormulaError(args[j])) return args[j] as string;
    const curShape = getArrayShape(args[j]);
    if (curShape.rows !== baseShape.rows || curShape.cols !== baseShape.cols) return "#VALUE!";
    const flat = flattenEtValueToList(args[j]);
    pairLists.push(flat);
    pairBlanks.push(extractDenseBlankFlags(rangeMetas[j], flat.length, isCellTrulyBlank));
    pairCrits.push(extractFirstEtScalar(args[j + 1]));
  }
  const targetVals = flattenEtValueToList(args[0]);
  const matchedNums: number[] = [];
  for (let i = 0; i < targetVals.length; i += 1) {
    let rowOk = true;
    for (let k = 0; k < pairLists.length; k += 1) {
      if (!matchesExcelCriteria(pairLists[k]![i] ?? "", pairCrits[k]!, pairBlanks[k]?.[i])) {
        rowOk = false;
        break;
      }
    }
    if (!rowOk) continue;
    const cand = targetVals[i];
    if (isScalarFormulaError(cand)) return cand;
    if (typeof cand === "number" && Number.isFinite(cand)) matchedNums.push(cand);
  }
  return finalizeAggregatedNumbers(fnName, matchedNums);
}

export function evaluateDenseConditionalStatWithBlankSemantics(
  fnName: string,
  args: EtCalcValue[],
  rangeMetas: ReadonlyArray<EtRangeRefMeta | null>,
  isCellTrulyBlank?: (coord: string, sheetName?: string) => boolean
): EtCalcValue | null {
  if (hasCircularErrorInValues(args)) return "#CIRCULAR!";
  if (fnName === "COUNTIF") {
    if (args.length < 2) return "#VALUE!";
    if (isScalarFormulaError(args[0])) return args[0];
    const list = flattenEtValueToList(args[0]);
    const blanks = extractDenseBlankFlags(rangeMetas[0], list.length, isCellTrulyBlank);
    const crit = extractFirstEtScalar(args[1]);
    let hits = 0;
    for (let i = 0; i < list.length; i += 1) {
      if (matchesExcelCriteria(list[i]!, crit, blanks?.[i])) hits += 1;
    }
    return hits;
  }
  if (fnName === "COUNTIFS") return evaluateDenseCountIfsWithBlanks(args, rangeMetas, isCellTrulyBlank);
  if (fnName === "SUMIF" || fnName === "AVERAGEIF") {
    if (args.length < 2) return "#VALUE!";
    if (isScalarFormulaError(args[0])) return args[0];
    if (args[2] !== undefined && isScalarFormulaError(args[2])) return args[2];
    const critList = flattenEtValueToList(args[0]);
    const blanks = extractDenseBlankFlags(rangeMetas[0], critList.length, isCellTrulyBlank);
    const crit = extractFirstEtScalar(args[1]);
    const valList = args[2] !== undefined ? flattenEtValueToList(args[2]) : critList;
    const matchedNums: number[] = [];
    for (let i = 0; i < critList.length; i += 1) {
      if (!matchesExcelCriteria(critList[i]!, crit, blanks?.[i])) continue;
      const cand = valList[i];
      if (isScalarFormulaError(cand)) return cand;
      if (typeof cand === "number" && Number.isFinite(cand)) matchedNums.push(cand);
    }
    return finalizeAggregatedNumbers(fnName, matchedNums);
  }
  if (fnName === "SUMIFS" || fnName === "AVERAGEIFS" || fnName === "MAXIFS" || fnName === "MINIFS") {
    return evaluateDenseMultiIfsAgg(fnName, args, rangeMetas, isCellTrulyBlank);
  }
  return null;
}

function collectUnionNonBlankOffsets(
  areas: readonly ConditionalAreaBounds[],
  resolveSparseIndex: (sheetName?: string) => ConditionalSparseSheetIndex | null
): Array<{ rowOff: number; colOff: number }> {
  const seen = new Set<string>();
  const offsets: Array<{ rowOff: number; colOff: number }> = [];
  for (const area of areas) {
    const sparse = resolveSparseIndex(area.sheetName);
    if (!sparse) continue;
    for (const entry of sparse.entries) {
      const rowOff = entry.row - area.minRow;
      const colOff = entry.col - area.minCol;
      if (rowOff < 0 || rowOff >= area.rowSpan || colOff < 0 || colOff >= area.colSpan) continue;
      const key = `${rowOff}:${colOff}`;
      if (!seen.has(key)) {
        seen.add(key);
        offsets.push({ rowOff, colOff });
      }
    }
  }
  return offsets;
}

function evaluateSparseCountIfExact(
  area0: ConditionalAreaBounds,
  crit: EtScalar,
  resolveCell: (coord: string, sheetName?: string) => EtScalar,
  sparseIdx: ConditionalSparseSheetIndex,
  isCellTrulyBlank: (coord: string, sheetName?: string) => boolean
): EtCalcValue {
  let hits = 0;
  let visited = 0;
  for (const entry of sparseIdx.entries) {
    if (entry.row < area0.minRow || entry.row > area0.maxRow || entry.col < area0.minCol || entry.col > area0.maxCol) continue;
    const val = resolveCell(entry.coord, area0.sheetName);
    if (val === "#CIRCULAR!") return "#CIRCULAR!";
    visited += 1;
    if (matchesExcelCriteria(val, crit, isCellTrulyBlank(entry.coord, area0.sheetName))) hits += 1;
  }
  const remBlanks = area0.rowSpan * area0.colSpan - visited;
  return matchesExcelCriteria("", crit, true) ? hits + remBlanks : hits;
}

function accumulateSparseConditionalResult(
  fnName: string,
  baseBounds: ConditionalAreaBounds,
  valBounds: ConditionalAreaBounds,
  critPairs: ReadonlyArray<{ bounds: ConditionalAreaBounds; crit: EtScalar }>,
  offsets: ReadonlyArray<{ rowOff: number; colOff: number }>,
  resolveCell: (coord: string, sheetName?: string) => EtScalar,
  isCellTrulyBlank: (coord: string, sheetName?: string) => boolean
): EtCalcValue {
  const isCountIfs = fnName === "COUNTIFS";
  let matchedCount = 0;
  const matchedNums: number[] = [];
  for (const off of offsets) {
    let allOk = true;
    for (const pair of critPairs) {
      const cCoord = buildCoordSimple(pair.bounds.minRow + off.rowOff, pair.bounds.minCol + off.colOff);
      const cVal = resolveCell(cCoord, pair.bounds.sheetName);
      if (cVal === "#CIRCULAR!") return "#CIRCULAR!";
      if (!matchesExcelCriteria(cVal, pair.crit, isCellTrulyBlank(cCoord, pair.bounds.sheetName))) {
        allOk = false;
        break;
      }
    }
    if (!allOk) continue;
    if (isCountIfs) {
      matchedCount += 1;
      continue;
    }
    const vCoord = buildCoordSimple(valBounds.minRow + off.rowOff, valBounds.minCol + off.colOff);
    const targetVal = resolveCell(vCoord, valBounds.sheetName);
    if (isScalarFormulaError(targetVal)) return targetVal;
    if (typeof targetVal === "number" && Number.isFinite(targetVal)) matchedNums.push(targetVal);
  }
  if (isCountIfs) {
    const blankMatch = critPairs.every((pair) => matchesExcelCriteria("", pair.crit, true));
    return blankMatch ? matchedCount + (baseBounds.rowSpan * baseBounds.colSpan - offsets.length) : matchedCount;
  }
  return finalizeAggregatedNumbers(fnName, matchedNums);
}

export function tryEvaluateSparseConditionalStatExact(
  fnName: string,
  args: EtCalcValue[],
  rangeMetas: ReadonlyArray<EtRangeRefMeta | null>,
  sparseThreshold: number,
  resolveCell: (coord: string, sheetName?: string) => EtScalar,
  resolveSparseIndex: (sheetName?: string) => ConditionalSparseSheetIndex | null,
  isCellTrulyBlank: (coord: string, sheetName?: string) => boolean,
  omittedIndices?: ReadonlySet<number>
): EtCalcValue | null {
  const isCountIfs = fnName === "COUNTIFS";
  const isSingleIf = fnName === "SUMIF" || fnName === "AVERAGEIF";
  const baseBounds = parseSingleMetaBounds(rangeMetas[0]);
  if (!baseBounds || baseBounds.rowSpan * baseBounds.colSpan <= sparseThreshold) return null;
  if (fnName === "COUNTIF") {
    const sp0 = resolveSparseIndex(baseBounds.sheetName);
    return sp0 ? evaluateSparseCountIfExact(baseBounds, extractFirstEtScalar(args[1]), resolveCell, sp0, isCellTrulyBlank) : null;
  }
  const pairStart = isCountIfs || isSingleIf ? 0 : 1;
  const critPairs: Array<{ bounds: ConditionalAreaBounds; crit: EtScalar }> = [];
  for (let i = pairStart; i + 1 < (isSingleIf ? 2 : args.length); i += 2) {
    const bnd = parseSingleMetaBounds(rangeMetas[i]);
    if (!bnd) return null;
    if (bnd.rowSpan !== baseBounds.rowSpan || bnd.colSpan !== baseBounds.colSpan) return "#VALUE!";
    critPairs.push({ bounds: bnd, crit: extractFirstEtScalar(args[i + 1]) });
  }
  let valBounds = baseBounds;
  if (isSingleIf && args.length >= 3 && !omittedIndices?.has(2)) {
    const thirdBnd = parseSingleMetaBounds(rangeMetas[2]);
    if (!thirdBnd) return null;
    valBounds = { ...thirdBnd, rowSpan: baseBounds.rowSpan, colSpan: baseBounds.colSpan };
  }
  const allAreas = isCountIfs ? critPairs.map((pair) => pair.bounds) : [valBounds, ...critPairs.map((pair) => pair.bounds)];
  const offsets = collectUnionNonBlankOffsets(allAreas, resolveSparseIndex);
  return accumulateSparseConditionalResult(fnName, baseBounds, valBounds, critPairs, offsets, resolveCell, isCellTrulyBlank);
}
