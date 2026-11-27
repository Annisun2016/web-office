/**
 * 文档比较（审阅 → 比较）使用的文本差异算法：段落级 LCS 对齐，修改的段落再做字符级 LCS。
 * 纯函数，不依赖 DOM，便于单元测试。
 */

export type DiffOpKind = "equal" | "insert" | "delete";

export interface DiffOp {
  kind: DiffOpKind;
  text: string;
}

export type ParagraphDiffKind = "equal" | "insert" | "delete" | "modify";

export interface ParagraphDiffEntry {
  kind: ParagraphDiffKind;
  before: string;
  after: string;
  /** 只有 modify 时有值：段内字符级差异。 */
  inline: DiffOp[];
}

export interface DiffStats {
  insertedParagraphs: number;
  deletedParagraphs: number;
  modifiedParagraphs: number;
}

export type RevisionGranularity = "char" | "word";

export interface TextCompareOptions {
  granularity: RevisionGranularity;
  shouldCompareCase: boolean;
  shouldCompareBlank: boolean;
  shouldIncludeInsertDelete: boolean;
}

export const DEFAULT_COMPARE_OPTIONS: TextCompareOptions = {
  granularity: "char",
  shouldCompareCase: true,
  shouldCompareBlank: true,
  shouldIncludeInsertDelete: true
};

/** 字符级 LCS 表的最大格子数；超过时整段按删除 + 插入处理，避免内存与耗时失控。 */
const MAX_LCS_CELLS = 4_000_000;
const WORD_TOKEN_REGEX = /[A-Za-z0-9_]+|\s+|[\u4e00-\u9fff]|[^\sA-Za-z0-9_\u4e00-\u9fff]/gu;

interface AlignStep {
  kind: DiffOpKind;
  beforeIndex: number;
  afterIndex: number;
}

function backtrackMyersTrace<T>(
  trace: readonly Int32Array[],
  before: readonly T[],
  after: readonly T[],
  d: number,
  finalK: number
): AlignStep[] {
  const steps: AlignStep[] = [];
  const offset = before.length + after.length;
  let currentK = finalK;

  for (let stepD = d; stepD > 0; stepD -= 1) {
    const vPrev = trace[stepD - 1];
    const vCurr = trace[stepD];
    const currentX = vCurr[offset + currentK];
    const isDown = currentK === -stepD || (currentK !== stepD && vPrev[offset + currentK - 1] < vPrev[offset + currentK + 1]);
    const prevK = isDown ? currentK + 1 : currentK - 1;
    const prevX = vPrev[offset + prevK];
    const prevY = prevX - prevK;

    const startX = isDown ? prevX : prevX + 1;

    for (let x = currentX - 1, y = currentX - currentK - 1; x >= startX; x -= 1, y -= 1) {
      steps.push({ kind: "equal", beforeIndex: x, afterIndex: y });
    }

    if (isDown) {
      steps.push({ kind: "insert", beforeIndex: -1, afterIndex: prevY });
    } else {
      steps.push({ kind: "delete", beforeIndex: prevX, afterIndex: -1 });
    }

    currentK = prevK;
  }

  const initialX = trace[0][offset + currentK];
  for (let x = initialX - 1; x >= 0; x -= 1) {
    steps.push({ kind: "equal", beforeIndex: x, afterIndex: x });
  }

  return steps.reverse();
}

function executeMyersCore<T>(
  before: readonly T[],
  after: readonly T[],
  equals: (a: T, b: T) => boolean
): AlignStep[] {
  const n = before.length;
  const m = after.length;
  if (n === 0 && m === 0) return [];
  if (n === 0) return Array.from({ length: m }, (_, j) => ({ kind: "insert", beforeIndex: -1, afterIndex: j }));
  if (m === 0) return Array.from({ length: n }, (_, i) => ({ kind: "delete", beforeIndex: i, afterIndex: -1 }));

  const max = n + m;
  const offset = max;
  const v = new Int32Array(2 * max + 1);
  v[offset + 1] = 0;
  const trace: Int32Array[] = [];

  for (let d = 0; d <= max; d += 1) {
    for (let k = -d; k <= d; k += 2) {
      let x = (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1]))
        ? v[offset + k + 1]
        : v[offset + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && equals(before[x], after[y])) {
        x += 1;
        y += 1;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) {
        trace.push(new Int32Array(v));
        return backtrackMyersTrace(trace, before, after, d, k);
      }
    }
    trace.push(new Int32Array(v));
  }
  return [];
}

/**
 * 经典 Myers (1986) 差异对齐算法：
 * 支持快速剥离公共前缀与公共后缀，大幅缩减实际搜索空间。
 */
export function myersDiffSequences<T>(
  before: readonly T[],
  after: readonly T[],
  equals: (a: T, b: T) => boolean = (a, b) => a === b
): AlignStep[] {
  const n = before.length;
  const m = after.length;
  if (n === 0 && m === 0) return [];
  if (n === 0) return Array.from({ length: m }, (_, j) => ({ kind: "insert", beforeIndex: -1, afterIndex: j }));
  if (m === 0) return Array.from({ length: n }, (_, i) => ({ kind: "delete", beforeIndex: i, afterIndex: -1 }));

  let prefixLen = 0;
  while (prefixLen < n && prefixLen < m && equals(before[prefixLen], after[prefixLen])) {
    prefixLen += 1;
  }
  let suffixLen = 0;
  while (suffixLen < n - prefixLen && suffixLen < m - prefixLen && equals(before[n - 1 - suffixLen], after[m - 1 - suffixLen])) {
    suffixLen += 1;
  }

  const subBefore = before.slice(prefixLen, n - suffixLen);
  const subAfter = after.slice(prefixLen, m - suffixLen);
  const middleSteps = executeMyersCore(subBefore, subAfter, equals);

  const steps: AlignStep[] = [];
  for (let p = 0; p < prefixLen; p += 1) steps.push({ kind: "equal", beforeIndex: p, afterIndex: p });
  for (const step of middleSteps) {
    steps.push({
      kind: step.kind,
      beforeIndex: step.beforeIndex >= 0 ? step.beforeIndex + prefixLen : -1,
      afterIndex: step.afterIndex >= 0 ? step.afterIndex + prefixLen : -1
    });
  }
  for (let s = 0; s < suffixLen; s += 1) {
    steps.push({ kind: "equal", beforeIndex: n - suffixLen + s, afterIndex: m - suffixLen + s });
  }
  return steps;
}

export function myersDiff<T>(
  before: readonly T[],
  after: readonly T[],
  equals?: (a: T, b: T) => boolean
): AlignStep[] {
  return myersDiffSequences(before, after, equals);
}

/** 通用序列对齐：采用 Myers 差分对齐序列。 */
export function alignSequences<T>(before: readonly T[], after: readonly T[]): AlignStep[] {
  return myersDiffSequences(before, after);
}

function pushMergedOp(ops: DiffOp[], kind: DiffOpKind, text: string): void {
  const lastOp = ops[ops.length - 1];
  if (lastOp && lastOp.kind === kind) lastOp.text += text;
  else ops.push({ kind, text });
}

function normalizeCompareKey(rawText: string, options: TextCompareOptions): string {
  let normalized = rawText;
  if (!options.shouldCompareBlank) normalized = normalized.replace(/\s+/g, "");
  if (!options.shouldCompareCase) normalized = normalized.toLowerCase();
  return normalized;
}

function splitUnits(rawText: string, granularity: RevisionGranularity): string[] {
  if (granularity === "char") return Array.from(rawText);
  return rawText.match(WORD_TOKEN_REGEX) ?? [];
}

/** 按指定级别（字符 / 字词）与选项计算行内差异。 */
export function diffTextWithOptions(
  before: string,
  after: string,
  options: TextCompareOptions = DEFAULT_COMPARE_OPTIONS
): DiffOp[] {
  if (normalizeCompareKey(before, options) === normalizeCompareKey(after, options)) {
    return after ? [{ kind: "equal", text: after }] : [];
  }
  const beforeUnits = splitUnits(before, options.granularity);
  const afterUnits = splitUnits(after, options.granularity);
  if ((beforeUnits.length + 1) * (afterUnits.length + 1) > MAX_LCS_CELLS) {
    const coarse: DiffOp[] = [];
    if (before) coarse.push({ kind: "delete", text: before });
    if (after) coarse.push({ kind: "insert", text: after });
    return coarse;
  }
  const beforeKeys = beforeUnits.map((unit) => normalizeCompareKey(unit, options));
  const afterKeys = afterUnits.map((unit) => normalizeCompareKey(unit, options));
  const ops: DiffOp[] = [];
  for (const step of alignSequences(beforeKeys, afterKeys)) {
    const text = step.kind === "insert" ? afterUnits[step.afterIndex] : beforeUnits[step.beforeIndex];
    const effectiveKind: DiffOpKind =
      !options.shouldCompareBlank && /^\s+$/.test(text) ? "equal" : step.kind;
    if (effectiveKind === "delete" && !options.shouldCompareBlank && /^\s+$/.test(text)) continue;
    pushMergedOp(ops, effectiveKind, text);
  }
  return ops;
}

/** 字符级差异，相邻同类操作合并。 */
export function diffText(before: string, after: string): DiffOp[] {
  return diffTextWithOptions(before, after, DEFAULT_COMPARE_OPTIONS);
}

function flushPendingGap(
  entries: ParagraphDiffEntry[],
  deleted: string[],
  inserted: string[],
  options: TextCompareOptions
): void {
  const pairCount = Math.min(deleted.length, inserted.length);
  for (let k = 0; k < pairCount; k += 1) {
    if (!options.shouldIncludeInsertDelete) {
      entries.push({ kind: "equal", before: deleted[k], after: inserted[k], inline: [] });
      continue;
    }
    const inline = diffTextWithOptions(deleted[k], inserted[k], options);
    const hasChange = inline.some((op) => op.kind !== "equal");
    entries.push(
      hasChange
        ? { kind: "modify", before: deleted[k], after: inserted[k], inline }
        : { kind: "equal", before: deleted[k], after: inserted[k], inline: [] }
    );
  }
  if (options.shouldIncludeInsertDelete) {
    for (let k = pairCount; k < deleted.length; k += 1) {
      entries.push({ kind: "delete", before: deleted[k], after: "", inline: [] });
    }
    for (let k = pairCount; k < inserted.length; k += 1) {
      entries.push({ kind: "insert", before: "", after: inserted[k], inline: [] });
    }
  } else {
    for (let k = pairCount; k < inserted.length; k += 1) {
      entries.push({ kind: "equal", before: inserted[k], after: inserted[k], inline: [] });
    }
  }
  deleted.length = 0;
  inserted.length = 0;
}

/** 段落级比较：相同位置的删除与插入配对为“修改”，并给出段内差异。 */
export function diffParagraphs(
  before: readonly string[],
  after: readonly string[],
  options: TextCompareOptions = DEFAULT_COMPARE_OPTIONS
): ParagraphDiffEntry[] {
  const beforeKeys = before.map((para) => normalizeCompareKey(para, options));
  const afterKeys = after.map((para) => normalizeCompareKey(para, options));
  const entries: ParagraphDiffEntry[] = [];
  const pendingDeleted: string[] = [];
  const pendingInserted: string[] = [];
  for (const step of alignSequences(beforeKeys, afterKeys)) {
    if (step.kind === "equal") {
      flushPendingGap(entries, pendingDeleted, pendingInserted, options);
      entries.push({ kind: "equal", before: before[step.beforeIndex], after: after[step.afterIndex], inline: [] });
    } else if (step.kind === "delete") {
      pendingDeleted.push(before[step.beforeIndex]);
    } else {
      pendingInserted.push(after[step.afterIndex]);
    }
  }
  flushPendingGap(entries, pendingDeleted, pendingInserted, options);
  return entries;
}

export function hasAnyParagraphDifference(entries: readonly ParagraphDiffEntry[]): boolean {
  return entries.some((entry) => entry.kind !== "equal");
}

export function summarizeParagraphDiff(entries: readonly ParagraphDiffEntry[]): DiffStats {
  return {
    insertedParagraphs: entries.filter((entry) => entry.kind === "insert").length,
    deletedParagraphs: entries.filter((entry) => entry.kind === "delete").length,
    modifiedParagraphs: entries.filter((entry) => entry.kind === "modify").length
  };
}
