/**
 * 电子表格企业级数据清洗管道（Power Query）与大规模公式分片异步计算调度器。
 */

export type PowerQueryRow = Record<string, string | number | boolean | null>;

export type PowerQueryAggregateOp = "sum" | "avg" | "count" | "min" | "max";

export type PowerQueryStep =
  | { readonly kind: "filter"; readonly column: string; readonly op: "eq" | "neq" | "gt" | "gte" | "lt" | "lte" | "contains"; readonly value: string | number }
  | { readonly kind: "selectColumns"; readonly columns: readonly string[] }
  | { readonly kind: "splitColumn"; readonly column: string; readonly delimiter: string; readonly targetColumns: readonly string[] }
  | { readonly kind: "mergeColumns"; readonly columns: readonly string[]; readonly separator: string; readonly targetColumn: string }
  | { readonly kind: "deduplicate"; readonly keyColumns: readonly string[] }
  | { readonly kind: "sort"; readonly column: string; readonly direction: "asc" | "desc" }
  | { readonly kind: "groupAggregate"; readonly groupBy: string; readonly targetColumn: string; readonly op: PowerQueryAggregateOp; readonly outputColumn: string }
  | { readonly kind: "leftJoin"; readonly rightRows: readonly PowerQueryRow[]; readonly leftKey: string; readonly rightKey: string; readonly rightPrefix?: string }
  | { readonly kind: "unpivot"; readonly idColumns: readonly string[]; readonly attributeColumn: string; readonly valueColumn: string };

function matchesFilter(rawVal: string | number | boolean | null | undefined, op: "eq" | "neq" | "gt" | "gte" | "lt" | "lte" | "contains", target: string | number): boolean {
  if (op === "contains") return String(rawVal ?? "").includes(String(target));
  const numLeft = Number(rawVal);
  const numRight = Number(target);
  const bothNum = Number.isFinite(numLeft) && Number.isFinite(numRight) && rawVal !== "" && rawVal !== null;
  if (op === "eq") return bothNum ? numLeft === numRight : String(rawVal ?? "") === String(target);
  if (op === "neq") return bothNum ? numLeft !== numRight : String(rawVal ?? "") !== String(target);
  if (!bothNum) return false;
  if (op === "gt") return numLeft > numRight;
  if (op === "gte") return numLeft >= numRight;
  if (op === "lt") return numLeft < numRight;
  return numLeft <= numRight;
}

function applyGroupAggregateStep(
  rows: readonly PowerQueryRow[],
  step: Extract<PowerQueryStep, { kind: "groupAggregate" }>
): PowerQueryRow[] {
  const buckets = new Map<string, number[]>();
  for (const row of rows) {
    const key = String(row[step.groupBy] ?? "");
    const list = buckets.get(key) ?? [];
    const num = Number(row[step.targetColumn]);
    if (Number.isFinite(num)) list.push(num);
    buckets.set(key, list);
  }
  const out: PowerQueryRow[] = [];
  for (const [key, nums] of buckets.entries()) {
    let agg = 0;
    if (step.op === "count") agg = nums.length;
    else if (step.op === "sum") agg = nums.reduce((a, b) => a + b, 0);
    else if (step.op === "avg") agg = nums.length > 0 ? nums.reduce((a, b) => a + b, 0) / nums.length : 0;
    else if (step.op === "min") agg = nums.length > 0 ? Math.min(...nums) : 0;
    else if (step.op === "max") agg = nums.length > 0 ? Math.max(...nums) : 0;
    out.push({ [step.groupBy]: key, [step.outputColumn]: Number(agg.toFixed(6)) });
  }
  return out;
}

function applyLeftJoinStep(
  rows: readonly PowerQueryRow[],
  step: Extract<PowerQueryStep, { kind: "leftJoin" }>
): PowerQueryRow[] {
  const index = new Map<string, PowerQueryRow>();
  for (const r of step.rightRows) {
    const k = String(r[step.rightKey] ?? "");
    if (!index.has(k)) index.set(k, r);
  }
  const prefix = step.rightPrefix ?? "";
  return rows.map((row) => {
    const matched = index.get(String(row[step.leftKey] ?? ""));
    const merged: PowerQueryRow = { ...row };
    if (matched) {
      for (const [k, v] of Object.entries(matched)) {
        if (k === step.rightKey) continue;
        merged[`${prefix}${k}`] = v;
      }
    }
    return merged;
  });
}

function applySinglePowerQueryStep(rows: readonly PowerQueryRow[], step: PowerQueryStep): PowerQueryRow[] {
  if (step.kind === "filter") return rows.filter((r) => matchesFilter(r[step.column], step.op, step.value));
  if (step.kind === "selectColumns") {
    return rows.map((r) => {
      const next: PowerQueryRow = {};
      for (const c of step.columns) next[c] = r[c] ?? null;
      return next;
    });
  }
  if (step.kind === "splitColumn") {
    return rows.map((r) => {
      const parts = String(r[step.column] ?? "").split(step.delimiter);
      const next: PowerQueryRow = { ...r };
      step.targetColumns.forEach((col, i) => { next[col] = parts[i] ?? ""; });
      return next;
    });
  }
  if (step.kind === "mergeColumns") {
    return rows.map((r) => ({ ...r, [step.targetColumn]: step.columns.map((c) => String(r[c] ?? "")).join(step.separator) }));
  }
  if (step.kind === "deduplicate") {
    const seen = new Set<string>();
    return rows.filter((r) => {
      const sig = step.keyColumns.map((c) => String(r[c] ?? "")).join("\u001f");
      if (seen.has(sig)) return false;
      seen.add(sig);
      return true;
    });
  }
  if (step.kind === "sort") {
    const dir = step.direction === "asc" ? 1 : -1;
    return [...rows].sort((a, b) => {
      const av = a[step.column] ?? "";
      const bv = b[step.column] ?? "";
      const an = Number(av); const bn = Number(bv);
      if (Number.isFinite(an) && Number.isFinite(bn)) return (an - bn) * dir;
      return String(av).localeCompare(String(bv)) * dir;
    });
  }
  if (step.kind === "groupAggregate") return applyGroupAggregateStep(rows, step);
  if (step.kind === "leftJoin") return applyLeftJoinStep(rows, step);
  const idSet = new Set(step.idColumns);
  const unpivoted: PowerQueryRow[] = [];
  for (const row of rows) {
    for (const [k, v] of Object.entries(row)) {
      if (idSet.has(k)) continue;
      const outRow: PowerQueryRow = {};
      for (const idCol of step.idColumns) outRow[idCol] = row[idCol] ?? null;
      outRow[step.attributeColumn] = k;
      outRow[step.valueColumn] = v;
      unpivoted.push(outRow);
    }
  }
  return unpivoted;
}

/** P5-01: 执行多步不可变 Power Query 数据清洗管道。 */
export function runPowerQueryPipeline(
  sourceRows: readonly PowerQueryRow[],
  steps: readonly PowerQueryStep[]
): PowerQueryRow[] {
  let current: PowerQueryRow[] = sourceRows.map((r) => ({ ...r }));
  for (const step of steps) current = applySinglePowerQueryStep(current, step);
  return current;
}

export interface AsyncRecalcResult {
  readonly evaluatedCount: number;
  readonly totalCount: number;
  readonly cancelled: boolean;
  readonly values: Readonly<Record<string, string>>;
}

/** P5-02: 大规模公式分片异步计算调度器（避免长帧阻塞并支持 AbortSignal 取消）。 */
export async function runChunkedAsyncFormulaRecalc(
  orderedCoords: readonly string[],
  evaluateCell: (coord: string) => string,
  options: {
    chunkSize?: number;
    signal?: AbortSignal;
    onProgress?: (done: number, total: number) => void;
  } = {}
): Promise<AsyncRecalcResult> {
  const chunkSize = Math.max(1, options.chunkSize ?? 250);
  const values: Record<string, string> = {};
  const total = orderedCoords.length;
  let done = 0;
  for (let i = 0; i < total; i += chunkSize) {
    if (options.signal?.aborted) {
      return { evaluatedCount: done, totalCount: total, cancelled: true, values };
    }
    const end = Math.min(total, i + chunkSize);
    for (let j = i; j < end; j += 1) {
      const coord = orderedCoords[j]!;
      values[coord] = evaluateCell(coord);
      done += 1;
    }
    options.onProgress?.(done, total);
    if (end < total) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  }
  return { evaluatedCount: done, totalCount: total, cancelled: false, values };
}
