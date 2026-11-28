import { EtPivotCache, PivotScalarValue } from "./EtPivotCache";

/**
 * 电子表格 (ET) 数据透视表核心计算引擎
 * 对齐电子表格核心 pivot_core::IPivotTable
 * 支持行字段、列字段、值汇总（SUM/COUNT/AVERAGE/MAX/MIN）
 */

export type PivotSummaryType = "SUM" | "COUNT" | "AVERAGE" | "MAX" | "MIN" | "PRODUCT";
export type PivotShowDataAs = "normal" | "percentOfTotal" | "percentOfRow" | "percentOfCol";

export interface IPivotValueFieldSpec {
  field: string;
  summaryType: PivotSummaryType;
  showDataAs?: PivotShowDataAs;
}

export interface IPivotTableConfig {
  rowField: string;
  rowFields?: readonly string[];
  colField?: string;
  colFields?: readonly string[];
  valueField: string;
  valueFields?: readonly IPivotValueFieldSpec[];
  summaryType: PivotSummaryType;
}

export interface IPivotGridResult {
  rowHeaders: PivotScalarValue[];
  colHeaders: PivotScalarValue[];
  matrix: (number | null)[][];
  rowTotals: (number | null)[];
  colTotals: (number | null)[];
  grandTotal: number | null;
}

interface IPivotCellAccumulator {
  sum: number;
  product: number;
  numericCount: number;
  recordCount: number;
  slotHits: number;
  max: number;
  min: number;
}

function createEmptyAccumulator(): IPivotCellAccumulator {
  return { sum: 0, product: 1, numericCount: 0, recordCount: 0, slotHits: 0, max: -Infinity, min: Infinity };
}

function parseStrictFiniteNumber(rawVal: PivotScalarValue): number | null {
  if (typeof rawVal === "number") {
    return Number.isFinite(rawVal) ? rawVal : null;
  }
  if (typeof rawVal !== "string") return null;
  const trimmed = rawVal.trim();
  if (!trimmed || !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed)) {
    return null;
  }
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

function isNonEmptyPivotRecordValue(rawVal: PivotScalarValue): boolean {
  if (rawVal === null || rawVal === undefined) return false;
  if (typeof rawVal === "string") return rawVal.trim().length > 0;
  if (typeof rawVal === "number") return !Number.isNaN(rawVal);
  return true;
}

function mergeAccumulators(items: readonly IPivotCellAccumulator[]): IPivotCellAccumulator {
  const merged = createEmptyAccumulator();
  for (const item of items) {
    merged.sum += item.sum;
    merged.numericCount += item.numericCount;
    merged.recordCount += item.recordCount;
    merged.slotHits += item.slotHits;
    if (item.numericCount > 0) {
      merged.product *= item.product;
      if (item.max > merged.max) merged.max = item.max;
      if (item.min < merged.min) merged.min = item.min;
    }
  }
  return merged;
}

function formatCompositeTupleKey(cache: EtPivotCache, recordIdx: number, fields: readonly string[]): PivotScalarValue {
  if (fields.length <= 1) {
    return cache.getValueAt(recordIdx, fields[0] ?? "");
  }
  return fields.map((fld) => String(cache.getValueAt(recordIdx, fld) ?? "")).join(" / ");
}

function collectCompositeUniqueHeaders(
  cache: EtPivotCache,
  fields: readonly string[],
  activeIndices?: ReadonlySet<number>
): PivotScalarValue[] {
  if (fields.length === 0) return ["Total"];
  if (fields.length === 1 && !activeIndices) return cache.getUniqueValues(fields[0]!);
  const seen = new Set<PivotScalarValue>();
  const uniqueList: PivotScalarValue[] = [];
  const total = cache.getRecordCount();
  for (let i = 0; i < total; i += 1) {
    if (activeIndices && !activeIndices.has(i)) continue;
    const keyVal = formatCompositeTupleKey(cache, i, fields);
    if (keyVal !== null && keyVal !== undefined && keyVal !== "" && !seen.has(keyVal)) {
      seen.add(keyVal);
      uniqueList.push(keyVal);
    }
  }
  return uniqueList;
}

function applyPivotShowDataAs(
  matrix: (number | null)[][],
  rowTotals: (number | null)[],
  colTotals: (number | null)[],
  grandTotal: number | null,
  valSpecs: readonly IPivotValueFieldSpec[]
): (number | null)[][] {
  const hasAnyTransform = valSpecs.some((spec) => spec.showDataAs && spec.showDataAs !== "normal");
  if (!hasAnyTransform) return matrix;
  const specCount = Math.max(1, valSpecs.length);
  return matrix.map((rowArr, rowIdx) =>
    rowArr.map((cellVal, colIdx) => {
      const mode = valSpecs[colIdx % specCount]?.showDataAs;
      if (!mode || mode === "normal" || cellVal === null) return cellVal;
      const denom =
        mode === "percentOfRow"
          ? rowTotals[rowIdx]
          : mode === "percentOfCol"
            ? colTotals[colIdx]
            : grandTotal;
      if (denom === null || denom === undefined || denom === 0) return null;
      return Number(((cellVal / denom) * 100).toFixed(4));
    })
  );
}

export class EtPivotTableEngine {
  private readonly cache: EtPivotCache;

  constructor(cache: EtPivotCache) {
    this.cache = cache;
  }

  public computePivot(config: IPivotTableConfig, activeIndices?: ReadonlySet<number>): IPivotGridResult {
    const rowFields = config.rowFields && config.rowFields.length > 0 ? config.rowFields : [config.rowField];
    const colFields = config.colFields && config.colFields.length > 0
      ? config.colFields
      : (config.colField ? [config.colField] : []);
    const valSpecs: readonly IPivotValueFieldSpec[] = config.valueFields && config.valueFields.length > 0
      ? config.valueFields
      : [{ field: config.valueField, summaryType: config.summaryType }];

    const rowHeaders = collectCompositeUniqueHeaders(this.cache, rowFields);
    const baseColHeaders = colFields.length > 0 ? collectCompositeUniqueHeaders(this.cache, colFields) : ["Total"];
    const hasMultiVals = valSpecs.length > 1;
    const colHeaders: PivotScalarValue[] = hasMultiVals
      ? baseColHeaders.flatMap((baseCol) =>
          valSpecs.map((spec) => (colFields.length > 0 ? `${baseCol} (${spec.summaryType} ${spec.field})` : `${spec.field} (${spec.summaryType})`))
        )
      : baseColHeaders;
    const totalRecords = this.cache.getRecordCount();
    const accumulators = this.initializeAccumulators(rowHeaders.length, colHeaders.length);
    this.accumulateMultiData(rowFields, colFields, valSpecs, rowHeaders, baseColHeaders, totalRecords, accumulators, activeIndices);
    return this.finalizeGrid(accumulators, rowHeaders, colHeaders, valSpecs, config.summaryType);
  }

  private initializeAccumulators(rows: number, cols: number): IPivotCellAccumulator[][] {
    const grid: IPivotCellAccumulator[][] = [];
    for (let i = 0; i < rows; i += 1) {
      const rowArr: IPivotCellAccumulator[] = [];
      for (let j = 0; j < cols; j += 1) {
        rowArr.push(createEmptyAccumulator());
      }
      grid.push(rowArr);
    }
    return grid;
  }

  private updateSingleCellAccumulator(acc: IPivotCellAccumulator, rawVal: PivotScalarValue): void {
    acc.slotHits += 1;
    if (!isNonEmptyPivotRecordValue(rawVal)) return;
    acc.recordCount += 1;
    const numVal = parseStrictFiniteNumber(rawVal);
    if (numVal !== null) {
      acc.sum += numVal;
      acc.product *= numVal;
      acc.numericCount += 1;
      if (numVal > acc.max) acc.max = numVal;
      if (numVal < acc.min) acc.min = numVal;
    }
  }

  private accumulateMultiData(
    rowFields: readonly string[],
    colFields: readonly string[],
    valSpecs: readonly IPivotValueFieldSpec[],
    rowHeaders: PivotScalarValue[],
    baseColHeaders: PivotScalarValue[],
    totalRecords: number,
    accumulators: IPivotCellAccumulator[][],
    activeIndices?: ReadonlySet<number>
  ): void {
    const rowIdxMap = new Map(rowHeaders.map((valItem, i) => [valItem, i]));
    const baseColIdxMap = new Map(baseColHeaders.map((valItem, i) => [valItem, i]));

    for (let i = 0; i < totalRecords; i += 1) {
      if (activeIndices && !activeIndices.has(i)) continue;
      const rVal = formatCompositeTupleKey(this.cache, i, rowFields);
      const cVal = colFields.length > 0 ? formatCompositeTupleKey(this.cache, i, colFields) : "Total";
      const rIdx = rowIdxMap.get(rVal);
      const baseColIdx = baseColIdxMap.get(cVal);
      if (rIdx === undefined || baseColIdx === undefined) continue;
      for (let k = 0; k < valSpecs.length; k += 1) {
        const targetColIdx = baseColIdx * valSpecs.length + k;
        const rawVal = this.cache.getValueAt(i, valSpecs[k]!.field);
        this.updateSingleCellAccumulator(accumulators[rIdx]![targetColIdx]!, rawVal);
      }
    }
  }

  private finalizeGrid(
    accumulators: IPivotCellAccumulator[][],
    rowHeaders: PivotScalarValue[],
    colHeaders: PivotScalarValue[],
    valSpecs: readonly IPivotValueFieldSpec[],
    primarySummary: PivotSummaryType
  ): IPivotGridResult {
    const matrix: (number | null)[][] = [];
    const rowTotals: (number | null)[] = [];
    const rowMergedList: IPivotCellAccumulator[] = [];

    for (let i = 0; i < rowHeaders.length; i += 1) {
      const rowAccs = accumulators[i]!;
      matrix.push(rowAccs.map((cellAcc, j) => this.extractValue(cellAcc, valSpecs[j % valSpecs.length]?.summaryType ?? primarySummary)));
      const primaryRowAccs = valSpecs.length > 1 ? rowAccs.filter((_item, j) => j % valSpecs.length === 0) : rowAccs;
      const rowMerged = mergeAccumulators(primaryRowAccs);
      rowMergedList.push(rowMerged);
      rowTotals.push(this.extractValue(rowMerged, primarySummary));
    }

    const colTotals: (number | null)[] = colHeaders.map((_colHdr, j) => {
      const colSlice = accumulators.map((rowArr) => rowArr[j]!);
      const colMerged = mergeAccumulators(colSlice);
      return this.extractValue(colMerged, valSpecs[j % valSpecs.length]?.summaryType ?? primarySummary);
    });
    const grandMerged = mergeAccumulators(rowMergedList);
    const grandTotal = this.extractValue(grandMerged, primarySummary);
    const displayMatrix = applyPivotShowDataAs(matrix, rowTotals, colTotals, grandTotal, valSpecs);
    return { rowHeaders, colHeaders, matrix: displayMatrix, rowTotals, colTotals, grandTotal };
  }

  private extractValue(acc: IPivotCellAccumulator, summaryType: PivotSummaryType): number | null {
    if (summaryType === "COUNT") {
      return acc.slotHits > 0 ? acc.recordCount : null;
    }
    if (acc.numericCount === 0) return null;
    switch (summaryType) {
      case "SUM": return acc.sum;
      case "PRODUCT": return acc.product;
      case "AVERAGE": return acc.sum / acc.numericCount;
      case "MAX": return acc.max;
      case "MIN": return acc.min;
      default: return acc.sum;
    }
  }
}
