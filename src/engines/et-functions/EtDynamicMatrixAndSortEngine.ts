/**
 * 电子表格 (ET) 动态数组与现代排序过滤核心引擎
 * 支持：二维 SORTBY 多级键溢出、FILTER 严格布尔与双向过滤、UNIQUE/SORT 全参数支持
 */

import {
  coerceEtScalarToNumber,
  extractFirstEtScalar,
  flattenEtValueToList,
  isScalarFormulaError,
  type EtCalcValue,
  type EtScalar
} from "../EtExtendedFunctions";

const MAX_DYNAMIC_MATRIX_CELLS = 100_000;

export function toStrict2DMatrix(arg: EtCalcValue | undefined): EtScalar[][] {
  if (arg === undefined) return [[""]];
  if (!Array.isArray(arg)) return [[arg]];
  if (arg.length === 0) return [[""]];
  return Array.isArray(arg[0]) ? (arg as EtScalar[][]).map((rowArr) => [...rowArr]) : [[...(arg as EtScalar[])]];
}

export function transpose2DMatrix(matrix: readonly (readonly EtScalar[])[]): EtScalar[][] {
  const rowCount = matrix.length;
  const colCount = matrix[0]?.length ?? 0;
  if (rowCount === 0 || colCount === 0) return [[""]];
  const out: EtScalar[][] = [];
  for (let j = 0; j < colCount; j += 1) {
    const nextRow: EtScalar[] = [];
    for (let i = 0; i < rowCount; i += 1) {
      nextRow.push(matrix[i]?.[j] ?? "");
    }
    out.push(nextRow);
  }
  return out;
}

function getScalarSortRank(val: EtScalar): number {
  if (val === "") return 5;
  if (isScalarFormulaError(val)) return 4;
  if (typeof val === "boolean") return 3;
  if (typeof val === "string") return 2;
  return 1;
}

export function compareExcelSortScalars(leftVal: EtScalar, rightVal: EtScalar, sortOrder: 1 | -1): number {
  if (leftVal === "" && rightVal === "") return 0;
  if (leftVal === "") return 1;
  if (rightVal === "") return -1;
  const leftRank = getScalarSortRank(leftVal);
  const rightRank = getScalarSortRank(rightVal);
  if (leftRank !== rightRank) {
    return sortOrder * (leftRank - rightRank);
  }
  let rawCmp = 0;
  if (typeof leftVal === "number" && typeof rightVal === "number") {
    rawCmp = leftVal === rightVal ? 0 : leftVal < rightVal ? -1 : 1;
  } else if (typeof leftVal === "boolean" && typeof rightVal === "boolean") {
    rawCmp = leftVal === rightVal ? 0 : leftVal ? 1 : -1;
  } else if (leftRank === 2) {
    rawCmp = String(leftVal).localeCompare(String(rightVal), "zh-CN", { sensitivity: "accent" });
  }
  return sortOrder * rawCmp;
}

function parseStrictSortOrderFlag(arg: EtCalcValue | undefined, isOmitted: boolean): 1 | -1 | string {
  if (arg === undefined || isOmitted) return 1;
  const firstVal = extractFirstEtScalar(arg);
  if (isScalarFormulaError(firstVal)) return firstVal;
  if (typeof firstVal === "boolean") return "#VALUE!";
  const numVal = coerceEtScalarToNumber(firstVal);
  if (!Number.isFinite(numVal)) return "#VALUE!";
  const truncVal = Math.trunc(numVal);
  if (truncVal === 1) return 1;
  if (truncVal === -1) return -1;
  return "#VALUE!";
}

function parseOptionalBooleanArg(
  arg: EtCalcValue | undefined,
  isOmitted: boolean,
  defaultVal: boolean
): boolean | string {
  if (arg === undefined || isOmitted) return defaultVal;
  const firstVal = extractFirstEtScalar(arg);
  if (isScalarFormulaError(firstVal)) return firstVal;
  if (typeof firstVal === "boolean") return firstVal;
  if (typeof firstVal === "number") return Number.isFinite(firstVal) ? firstVal !== 0 : "#VALUE!";
  const strVal = String(firstVal);
  const upperText = strVal.trim().toUpperCase();
  if (upperText === "TRUE") return true;
  if (upperText === "FALSE") return false;
  if (upperText === "") return false;
  const parsedNum = coerceEtScalarToNumber(strVal);
  return Number.isFinite(parsedNum) ? parsedNum !== 0 : "#VALUE!";
}

function coerceFilterMaskItem(scalarItem: EtScalar): boolean | string {
  if (isScalarFormulaError(scalarItem)) return scalarItem;
  if (typeof scalarItem === "boolean") return scalarItem;
  if (typeof scalarItem === "number") {
    return Number.isFinite(scalarItem) ? scalarItem !== 0 : "#VALUE!";
  }
  if (scalarItem === "") return false;
  return "#VALUE!";
}

function resolveFilterOrientationAndMask(
  srcRows: number,
  srcCols: number,
  includeArg: EtCalcValue | undefined
): { byCol: boolean; maskFlags: boolean[] } | string {
  if (includeArg === undefined) return "#VALUE!";
  if (!Array.isArray(includeArg) && isScalarFormulaError(includeArg)) return includeArg;
  const incMat = toStrict2DMatrix(includeArg);
  const incRows = incMat.length;
  const incCols = incMat[0]?.length ?? 0;
  const flatInc = flattenEtValueToList(incMat);
  for (const scItem of flatInc) {
    if (isScalarFormulaError(scItem)) return scItem;
  }
  let byCol = false;
  if (incCols === 1 && incRows === srcRows) {
    byCol = false;
  } else if (incRows === 1 && incCols === srcCols) {
    byCol = true;
  } else {
    return "#VALUE!";
  }
  const maskFlags: boolean[] = [];
  for (const scItem of flatInc) {
    const coerced = coerceFilterMaskItem(scItem);
    if (typeof coerced === "string") return coerced;
    maskFlags.push(coerced);
  }
  return { byCol, maskFlags };
}

export function evaluateDynamicFilter(args: EtCalcValue[], omittedIndices?: ReadonlySet<number>): EtCalcValue {
  if (args.length < 2) return "#VALUE!";
  if (!Array.isArray(args[0]) && isScalarFormulaError(args[0])) return args[0];
  const srcMat = toStrict2DMatrix(args[0]);
  const srcRows = srcMat.length;
  const srcCols = srcMat[0]?.length ?? 1;
  if (srcRows * srcCols > MAX_DYNAMIC_MATRIX_CELLS) return "#CALC!";
  const maskResolved = resolveFilterOrientationAndMask(srcRows, srcCols, args[1]);
  if (typeof maskResolved === "string") return maskResolved;
  const workingMat = maskResolved.byCol ? transpose2DMatrix(srcMat) : srcMat;
  const keptSlices = workingMat.filter((_sliceArr, idx) => Boolean(maskResolved.maskFlags[idx]));
  if (keptSlices.length === 0) {
    if (args.length >= 3 && !omittedIndices?.has(2)) {
      const fbScalar = extractFirstEtScalar(args[2]);
      return isScalarFormulaError(fbScalar) ? fbScalar : [[fbScalar]];
    }
    return "#CALC!";
  }
  return maskResolved.byCol ? transpose2DMatrix(keptSlices) : keptSlices;
}

function buildUniqueRowTypedSignature(rowCells: readonly EtScalar[]): string {
  return rowCells
    .map((cellVal) => {
      if (cellVal === "") return "Z:";
      if (typeof cellVal === "number") return `N:${Object.is(cellVal, -0) ? 0 : cellVal}`;
      if (typeof cellVal === "boolean") return `B:${cellVal ? 1 : 0}`;
      if (isScalarFormulaError(cellVal)) return `E:${cellVal.toUpperCase()}`;
      return `S:${String(cellVal).toLowerCase()}`;
    })
    .join("\u0001");
}

export function evaluateDynamicUnique(args: EtCalcValue[], omittedIndices?: ReadonlySet<number>): EtCalcValue {
  if (args.length === 0) return "#VALUE!";
  if (!Array.isArray(args[0]) && isScalarFormulaError(args[0])) return args[0];
  const byColFlag = parseOptionalBooleanArg(args[1], Boolean(omittedIndices?.has(1)), false);
  if (typeof byColFlag === "string") return byColFlag;
  const exactlyOnceFlag = parseOptionalBooleanArg(args[2], Boolean(omittedIndices?.has(2)), false);
  if (typeof exactlyOnceFlag === "string") return exactlyOnceFlag;

  const srcMat = toStrict2DMatrix(args[0]);
  const workingRows = byColFlag ? transpose2DMatrix(srcMat) : srcMat;
  const keyCounts = new Map<string, number>();
  const rowKeys = workingRows.map((rowItem) => {
    const sig = buildUniqueRowTypedSignature(rowItem);
    keyCounts.set(sig, (keyCounts.get(sig) ?? 0) + 1);
    return sig;
  });

  const emitted = new Set<string>();
  const keptRows: EtScalar[][] = [];
  for (let i = 0; i < workingRows.length; i += 1) {
    const sig = rowKeys[i]!;
    if (exactlyOnceFlag) {
      if (keyCounts.get(sig) === 1) keptRows.push([...workingRows[i]!]);
    } else if (!emitted.has(sig)) {
      emitted.add(sig);
      keptRows.push([...workingRows[i]!]);
    }
  }
  if (keptRows.length === 0) return "#CALC!";
  return byColFlag ? transpose2DMatrix(keptRows) : keptRows;
}

function parseSortIndicesAndOrders(
  indexArg: EtCalcValue | undefined,
  indexOmitted: boolean,
  orderArg: EtCalcValue | undefined,
  orderOmitted: boolean,
  maxIndexOneBased: number
): Array<{ colZero: number; order: 1 | -1 }> | string {
  const rawIdxList = indexArg === undefined || indexOmitted ? [1] : flattenEtValueToList(indexArg);
  const rawOrdList = orderArg === undefined || orderOmitted ? [1] : flattenEtValueToList(orderArg);
  if (rawIdxList.length === 0 || rawOrdList.length === 0) return "#VALUE!";
  const specs: Array<{ colZero: number; order: 1 | -1 }> = [];
  for (let i = 0; i < rawIdxList.length; i += 1) {
    const idxScalar = rawIdxList[i]!;
    if (isScalarFormulaError(idxScalar)) return idxScalar;
    if (typeof idxScalar === "boolean") return "#VALUE!";
    const idxNum = coerceEtScalarToNumber(idxScalar);
    if (!Number.isFinite(idxNum)) return "#VALUE!";
    const idxOne = Math.trunc(idxNum);
    if (idxOne < 1 || idxOne > maxIndexOneBased) return "#VALUE!";
    const ordScalar = rawOrdList[Math.min(i, rawOrdList.length - 1)]!;
    const parsedOrd = parseStrictSortOrderFlag(ordScalar, false);
    if (typeof parsedOrd === "string") return parsedOrd;
    specs.push({ colZero: idxOne - 1, order: parsedOrd });
  }
  return specs;
}

export function evaluateDynamicSort(args: EtCalcValue[], omittedIndices?: ReadonlySet<number>): EtCalcValue {
  if (args.length === 0) return "#VALUE!";
  if (!Array.isArray(args[0]) && isScalarFormulaError(args[0])) return args[0];
  const byColFlag = parseOptionalBooleanArg(args[3], Boolean(omittedIndices?.has(3)), false);
  if (typeof byColFlag === "string") return byColFlag;

  const srcMat = toStrict2DMatrix(args[0]);
  const workingRows = byColFlag ? transpose2DMatrix(srcMat) : srcMat;
  const colSpan = Math.max(1, workingRows[0]?.length ?? 1);
  const sortSpecs = parseSortIndicesAndOrders(
    args[1],
    Boolean(omittedIndices?.has(1)),
    args[2],
    Boolean(omittedIndices?.has(2)),
    colSpan
  );
  if (typeof sortSpecs === "string") return sortSpecs;

  const indexedRows = workingRows.map((rowItem, rowIdx) => ({ rowItem: [...rowItem], rowIdx }));
  indexedRows.sort((leftEntry, rightEntry) => {
    for (const spec of sortSpecs) {
      const cmp = compareExcelSortScalars(
        leftEntry.rowItem[spec.colZero] ?? "",
        rightEntry.rowItem[spec.colZero] ?? "",
        spec.order
      );
      if (cmp !== 0) return cmp;
    }
    return leftEntry.rowIdx - rightEntry.rowIdx;
  });
  const sortedRows = indexedRows.map((entry) => entry.rowItem);
  return byColFlag ? transpose2DMatrix(sortedRows) : sortedRows;
}

interface SortByKeyCriterion {
  keys: EtScalar[];
  order: 1 | -1;
}

function extractOneDimSortKeyVector(
  keyArg: EtCalcValue | undefined,
  expectedLen: number,
  expectHorizontal: boolean
): EtScalar[] | string {
  if (keyArg === undefined) return "#VALUE!";
  if (!Array.isArray(keyArg) && isScalarFormulaError(keyArg)) return keyArg;
  const keyMat = toStrict2DMatrix(keyArg);
  const kRows = keyMat.length;
  const kCols = keyMat[0]?.length ?? 0;
  const isValidShape = expectHorizontal
    ? kRows === 1 && kCols === expectedLen
    : kCols === 1 && kRows === expectedLen;
  const flatKeys = flattenEtValueToList(keyMat);
  for (const keyItem of flatKeys) {
    if (isScalarFormulaError(keyItem)) return keyItem;
  }
  if (!isValidShape) return "#VALUE!";
  return flatKeys;
}

function decideSortByOrientation(srcRows: number, srcCols: number, firstKeyArg: EtCalcValue | undefined): boolean | string {
  if (firstKeyArg === undefined) return "#VALUE!";
  if (!Array.isArray(firstKeyArg) && isScalarFormulaError(firstKeyArg)) return firstKeyArg;
  const firstKeyMat = toStrict2DMatrix(firstKeyArg);
  const kRows = firstKeyMat.length;
  const kCols = firstKeyMat[0]?.length ?? 0;
  for (const keyItem of flattenEtValueToList(firstKeyMat)) {
    if (isScalarFormulaError(keyItem)) return keyItem;
  }
  if (kCols === 1 && kRows === srcRows) return false;
  if (kRows === 1 && kCols === srcCols) return true;
  return "#VALUE!";
}

function parseSortByCriteriaList(
  args: EtCalcValue[],
  sliceCount: number,
  byColDecision: boolean,
  omittedIndices?: ReadonlySet<number>
): SortByKeyCriterion[] | string {
  const criteria: SortByKeyCriterion[] = [];
  let cursor = 1;
  while (cursor < args.length) {
    const keyVec = extractOneDimSortKeyVector(args[cursor], sliceCount, byColDecision);
    if (typeof keyVec === "string") return keyVec;
    let sortOrd: 1 | -1 = 1;
    if (cursor + 1 < args.length) {
      const ordParsed = parseStrictSortOrderFlag(args[cursor + 1], Boolean(omittedIndices?.has(cursor + 1)));
      if (typeof ordParsed === "string") return ordParsed;
      sortOrd = ordParsed;
      cursor += 2;
    } else {
      cursor += 1;
    }
    criteria.push({ keys: keyVec, order: sortOrd });
  }
  return criteria;
}

export function evaluateDynamicSortBy(args: EtCalcValue[], omittedIndices?: ReadonlySet<number>): EtCalcValue {
  if (args.length < 2) return "#VALUE!";
  if (!Array.isArray(args[0]) && isScalarFormulaError(args[0])) return args[0];
  const srcMat = toStrict2DMatrix(args[0]);
  const byColDecision = decideSortByOrientation(srcMat.length, srcMat[0]?.length ?? 1, args[1]);
  if (typeof byColDecision === "string") return byColDecision;

  const workingSlices = byColDecision ? transpose2DMatrix(srcMat) : srcMat;
  const criteria = parseSortByCriteriaList(args, workingSlices.length, byColDecision, omittedIndices);
  if (typeof criteria === "string") return criteria;

  const indexed = workingSlices.map((sliceArr, origIdx) => ({ sliceArr: [...sliceArr], origIdx }));
  indexed.sort((leftItem, rightItem) => {
    for (const crit of criteria) {
      const cmp = compareExcelSortScalars(crit.keys[leftItem.origIdx] ?? "", crit.keys[rightItem.origIdx] ?? "", crit.order);
      if (cmp !== 0) return cmp;
    }
    return leftItem.origIdx - rightItem.origIdx;
  });
  const sortedSlices = indexed.map((entry) => entry.sliceArr);
  return byColDecision ? transpose2DMatrix(sortedSlices) : sortedSlices;
}
