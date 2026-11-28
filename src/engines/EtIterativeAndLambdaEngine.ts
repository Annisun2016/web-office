/**
 * 电子表格 (ET) 计算帧缓存、SUBTOTAL 隐藏行统一上下文、Gauss-Seidel 迭代计算与 LET/LAMBDA 词法闭包引擎
 * 支持大表 O(N) 流式签名缓存、同帧 RANDARRAY 一致性、迭代计算与词法环境
 */

import {
  coerceEtScalarToNumber,
  extractFirstEtScalar,
  flattenEtValueToList,
  type EtCalcValue,
  type EtRangeRefMeta,
  type EtScalar
} from "./EtExtendedFunctions";
import { toStrict2DMatrix } from "./et-functions/EtDynamicMatrixAndSortEngine";
import type { EtFormulaCalcOptions } from "./EtFormulaEvaluator";
import type { EtCalcTableMeta } from "./EtSheetNameAndTableRefHelper";

export interface EtWorkbookIterativeCalcConfig {
  enabled: boolean;
  maxIterations?: number;
  maxChange?: number;
}

export interface EtWorksheetCalcSourceLike {
  sheetName: string;
  cells: Record<string, string>;
  hiddenRows?: Record<number, boolean>;
  filterHiddenRows?: Record<number, boolean>;
  externalFormulaCache?: Record<string, string>;
  externalFormulaStrCoords?: Record<string, boolean>;
  runtimeObjects?: {
    tables?: readonly EtCalcTableMeta[];
  };
}

export interface EtLambdaClosure<TToken = unknown> {
  readonly __etLambdaBrand: true;
  readonly paramNames: readonly string[];
  readonly bodyTokens: readonly TToken[];
  readonly capturedEnv: EtLexicalEnv<TToken>;
}

export interface EtLexicalBinding<TToken = unknown> {
  readonly value?: EtCalcValue;
  readonly areas?: EtRangeRefMeta[] | null;
  readonly closure?: EtLambdaClosure<TToken>;
  readonly isOmittedParam?: boolean;
}

export type EtLexicalEnv<TToken = unknown> = ReadonlyMap<string, EtLexicalBinding<TToken>>;

let activeCalcEpochCounter = 1;
let activeFrameRandomSaltStack: Array<{ seed: number; callSeq: number }> = [];

export function getEtCalcEpoch(): number {
  return activeCalcEpochCounter;
}

export function bumpEtCalcEpoch(): number {
  activeCalcEpochCounter += 1;
  return activeCalcEpochCounter;
}

export function withDeterministicFrameRandomScope<TResult>(seedBase: number, callback: () => TResult): TResult {
  const epochSeed = ((seedBase >>> 0) ^ Math.imul(activeCalcEpochCounter, 0x9e3779b1)) >>> 0;
  activeFrameRandomSaltStack.push({ seed: epochSeed, callSeq: 0 });
  try {
    return callback();
  } finally {
    activeFrameRandomSaltStack.pop();
  }
}

export function nextEtFrameConsistentRandom(channelTag: string, stepIndex: number): number {
  if (activeFrameRandomSaltStack.length === 0) {
    return Math.random();
  }
  const topScope = activeFrameRandomSaltStack[activeFrameRandomSaltStack.length - 1]!;
  topScope.callSeq += 1;
  const effectiveStep = stepIndex + topScope.callSeq;
  let stateHash = (topScope.seed ^ 0x9e3779b9) >>> 0;
  for (let i = 0; i < channelTag.length; i += 1) {
    stateHash = Math.imul(stateHash ^ channelTag.charCodeAt(i), 16777619) >>> 0;
  }
  stateHash = Math.imul(stateHash ^ ((effectiveStep + 1) * 0x85ebca6b), 0xc2b2ae35) >>> 0;
  stateHash ^= stateHash >>> 16;
  return (stateHash >>> 0) / 4294967296;
}

function fnvMixString(seedA: number, seedB: number, text: string): [number, number] {
  let hashA = seedA >>> 0;
  let hashB = seedB >>> 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    hashA = Math.imul(hashA ^ code, 16777619) >>> 0;
    hashB = Math.imul(hashB ^ (code + i + 1), 2246822519) >>> 0;
  }
  return [hashA, hashB];
}

function mixRowSetIntoHash(seedA: number, seedB: number, prefix: string, rowSet?: ReadonlySet<number>): [number, number] {
  if (!rowSet || rowSet.size === 0) return [seedA, seedB];
  const sorted = Array.from(rowSet).sort((leftNum, rightNum) => leftNum - rightNum);
  return fnvMixString(seedA, seedB, `${prefix}:${sorted.join(",")};`);
}

function mixTablesIntoHash(seedA: number, seedB: number, prefix: string, tables?: readonly EtCalcTableMeta[]): [number, number] {
  if (!tables || tables.length === 0) return [seedA, seedB];
  let [hashA, hashB] = [seedA, seedB];
  for (const tbl of tables) {
    const spec = `${prefix}:${tbl.displayName}|${tbl.range}|${tbl.hasHeaderRow ? 1 : 0}|${tbl.hasTotalRow ? 1 : 0};`;
    [hashA, hashB] = fnvMixString(hashA, hashB, spec);
  }
  return [hashA, hashB];
}

function mixHiddenOptionsIntoHash(seedA: number, seedB: number, calcOptions?: EtFormulaCalcOptions): [number, number] {
  let [hashA, hashB] = mixRowSetIntoHash(seedA, seedB, "@fh", calcOptions?.filterHiddenRows);
  [hashA, hashB] = mixRowSetIntoHash(hashA, hashB, "@mh", calcOptions?.manualHiddenRows);
  if (calcOptions?.hiddenRowsBySheet) {
    for (const shName of Object.keys(calcOptions.hiddenRowsBySheet).sort()) {
      const entry = calcOptions.hiddenRowsBySheet[shName];
      [hashA, hashB] = mixRowSetIntoHash(hashA, hashB, `@shf:${shName}`, entry?.filterHiddenRows);
      [hashA, hashB] = mixRowSetIntoHash(hashA, hashB, `@shm:${shName}`, entry?.manualHiddenRows);
    }
  }
  [hashA, hashB] = mixTablesIntoHash(hashA, hashB, "@tbl", calcOptions?.tables);
  if (calcOptions?.tablesBySheet) {
    for (const shName of Object.keys(calcOptions.tablesBySheet).sort()) {
      [hashA, hashB] = mixTablesIntoHash(hashA, hashB, `@stbl:${shName}`, calcOptions.tablesBySheet[shName]);
    }
  }
  if (calcOptions?.iterativeCalc?.enabled) {
    const iterSpec = `@iter:${calcOptions.iterativeCalc.maxIterations ?? 100}:${calcOptions.iterativeCalc.maxChange ?? 0.001}`;
    [hashA, hashB] = fnvMixString(hashA, hashB, iterSpec);
  }
  return [hashA, hashB];
}

export function computeStreamingWorkbookSignature(
  cells: Record<string, string>,
  allSheetCellsByName?: Record<string, Record<string, string>>,
  definedNames?: Readonly<Record<string, string>>,
  calcOptions?: EtFormulaCalcOptions
): { signature: string; seedHash: number; hasFormula: boolean } {
  let hashA = 2166136261;
  let hashB = 3266489917;
  let hasFormula = false;
  let totalCells = 0;
  [hashA, hashB] = fnvMixString(hashA, hashB, `@cur:${calcOptions?.currentSheetName ?? ""}|ep:${activeCalcEpochCounter}|`);

  for (const [coordKey, cellVal] of Object.entries(cells)) {
    if (cellVal.startsWith("=")) hasFormula = true;
    totalCells += 1;
    [hashA, hashB] = fnvMixString(hashA, hashB, `${coordKey}=${cellVal}\u0001`);
  }
  if (allSheetCellsByName) {
    for (const [shName, shCells] of Object.entries(allSheetCellsByName)) {
      if (shCells === cells) continue;
      [hashA, hashB] = fnvMixString(hashA, hashB, `@sheet:${shName}|`);
      for (const [subCoord, subVal] of Object.entries(shCells)) {
        if (subVal.startsWith("=")) hasFormula = true;
        totalCells += 1;
        [hashA, hashB] = fnvMixString(hashA, hashB, `${subCoord}=${subVal}\u0001`);
      }
    }
  }
  if (definedNames) {
    for (const [dnKey, dnVal] of Object.entries(definedNames)) {
      hasFormula = true;
      [hashA, hashB] = fnvMixString(hashA, hashB, `@dn:${dnKey}=${dnVal}\u0001`);
    }
  }
  [hashA, hashB] = mixHiddenOptionsIntoHash(hashA, hashB, calcOptions);
  const sig = hasFormula ? `sig_${totalCells}_${hashA.toString(36)}_${hashB.toString(36)}` : "__NO_FORMULAS__";
  return { signature: sig, seedHash: hashA ^ hashB, hasFormula };
}

function recordBoolToNumberSet(flagMap?: Record<number, boolean>): Set<number> | undefined {
  if (!flagMap) return undefined;
  const nums: number[] = [];
  for (const [rowKey, isHidden] of Object.entries(flagMap)) {
    if (isHidden) {
      const parsed = Number(rowKey);
      if (Number.isFinite(parsed)) nums.push(parsed);
    }
  }
  return nums.length > 0 ? new Set(nums) : undefined;
}

function collectWorkbookCalcMaps(allSheets: readonly EtWorksheetCalcSourceLike[] | undefined): {
  hiddenRowsBySheet?: Record<string, { filterHiddenRows?: ReadonlySet<number>; manualHiddenRows?: ReadonlySet<number> }>;
  extCacheBySheet?: Record<string, Readonly<Record<string, string>> | undefined>;
  extStrBySheet?: Record<string, Readonly<Record<string, boolean>> | undefined>;
  tablesBySheet?: Record<string, readonly EtCalcTableMeta[] | undefined>;
} {
  if (!allSheets || allSheets.length === 0) return {};
  const hiddenRowsBySheet: Record<string, { filterHiddenRows?: ReadonlySet<number>; manualHiddenRows?: ReadonlySet<number> }> = {};
  let extCacheBySheet: Record<string, Readonly<Record<string, string>> | undefined> | undefined;
  let extStrBySheet: Record<string, Readonly<Record<string, boolean>> | undefined> | undefined;
  let tablesBySheet: Record<string, readonly EtCalcTableMeta[] | undefined> | undefined;
  for (const shItem of allSheets) {
    hiddenRowsBySheet[shItem.sheetName] = {
      filterHiddenRows: recordBoolToNumberSet(shItem.filterHiddenRows),
      manualHiddenRows: recordBoolToNumberSet(shItem.hiddenRows)
    };
    if (shItem.externalFormulaCache && Object.keys(shItem.externalFormulaCache).length > 0) {
      extCacheBySheet = extCacheBySheet ?? {};
      extCacheBySheet[shItem.sheetName] = shItem.externalFormulaCache;
    }
    if (shItem.externalFormulaStrCoords && Object.keys(shItem.externalFormulaStrCoords).length > 0) {
      extStrBySheet = extStrBySheet ?? {};
      extStrBySheet[shItem.sheetName] = shItem.externalFormulaStrCoords;
    }
    if (shItem.runtimeObjects?.tables && shItem.runtimeObjects.tables.length > 0) {
      tablesBySheet = tablesBySheet ?? {};
      tablesBySheet[shItem.sheetName] = shItem.runtimeObjects.tables;
    }
  }
  return { hiddenRowsBySheet, extCacheBySheet, extStrBySheet, tablesBySheet };
}

export function buildUnifiedFormulaCalcOptions(
  currentSheet: EtWorksheetCalcSourceLike | undefined,
  allSheets?: readonly EtWorksheetCalcSourceLike[],
  extraOptions?: Partial<EtFormulaCalcOptions>
): EtFormulaCalcOptions {
  const wbMaps = collectWorkbookCalcMaps(allSheets);
  return {
    currentSheetName: currentSheet?.sheetName,
    filterHiddenRows: recordBoolToNumberSet(currentSheet?.filterHiddenRows),
    manualHiddenRows: recordBoolToNumberSet(currentSheet?.hiddenRows),
    hiddenRowsBySheet: wbMaps.hiddenRowsBySheet,
    externalFormulaCache: currentSheet?.externalFormulaCache,
    externalFormulaCacheBySheet: wbMaps.extCacheBySheet,
    externalFormulaStrCoords: currentSheet?.externalFormulaStrCoords,
    externalFormulaStrCoordsBySheet: wbMaps.extStrBySheet,
    tables: currentSheet?.runtimeObjects?.tables,
    tablesBySheet: wbMaps.tablesBySheet,
    ...(extraOptions ?? {})
  };
}

export function isLambdaClosureValue<TToken>(candidate: unknown): candidate is EtLambdaClosure<TToken> {
  return Boolean(
    candidate &&
    typeof candidate === "object" &&
    (candidate as { __etLambdaBrand?: unknown }).__etLambdaBrand === true
  );
}

export function invokeLambdaClosureWithArgs<TToken>(
  closure: EtLambdaClosure<TToken>,
  evaluatedArgs: readonly { val: EtCalcValue; areas: EtRangeRefMeta[] | null; isOmitted: boolean }[],
  runBodyWithEnv: (bodyTokens: readonly TToken[], nextEnv: EtLexicalEnv<TToken>) => { val: EtCalcValue; areas: EtRangeRefMeta[] | null }
): { val: EtCalcValue; areas: EtRangeRefMeta[] | null } {
  if (evaluatedArgs.length > closure.paramNames.length) {
    return { val: "#VALUE!", areas: null };
  }
  const nextMap = new Map<string, EtLexicalBinding<TToken>>(closure.capturedEnv);
  for (let i = 0; i < closure.paramNames.length; i += 1) {
    const paramKey = closure.paramNames[i]!;
    const passed = evaluatedArgs[i];
    if (!passed || passed.isOmitted) {
      nextMap.set(paramKey, { value: 0, areas: null, isOmittedParam: true });
    } else {
      nextMap.set(paramKey, { value: passed.val, areas: passed.areas, isOmittedParam: false });
    }
  }
  return runBodyWithEnv(closure.bodyTokens, nextMap);
}

function evaluateLambdaReduceOrScan(
  fnName: string,
  arrayArgs: readonly EtCalcValue[],
  invokeScalarClosure: (callArgs: EtCalcValue[]) => EtCalcValue
): EtCalcValue {
  let accVal: EtScalar = arrayArgs[0] !== undefined ? extractFirstEtScalar(arrayArgs[0]) : 0;
  const mat = toStrict2DMatrix(arrayArgs[1]);
  if (fnName === "REDUCE") {
    for (const elem of flattenEtValueToList(mat)) {
      accVal = extractFirstEtScalar(invokeScalarClosure([accVal, elem]));
    }
    return accVal;
  }
  return mat.map((rowArr) =>
    rowArr.map((elem) => {
      accVal = extractFirstEtScalar(invokeScalarClosure([accVal, elem]));
      return accVal;
    })
  );
}

export function evaluateLambdaHelperFunction<TToken>(
  fnName: string,
  arrayArgs: readonly EtCalcValue[],
  _closure: EtLambdaClosure<TToken>,
  invokeScalarClosure: (callArgs: EtCalcValue[]) => EtCalcValue
): EtCalcValue {
  if (fnName === "BYROW" || fnName === "BYCOL") {
    const mat = toStrict2DMatrix(arrayArgs[0]);
    if (fnName === "BYROW") return mat.map((rowArr) => [extractFirstEtScalar(invokeScalarClosure([[...rowArr]]))]);
    const colCount = mat[0]?.length ?? 0;
    const colResults: EtScalar[] = [];
    for (let j = 0; j < colCount; j += 1) {
      colResults.push(extractFirstEtScalar(invokeScalarClosure([mat.map((rowArr) => [rowArr[j] ?? ""])])));
    }
    return [colResults];
  }
  if (fnName === "MAP") {
    const matrices = arrayArgs.map((item) => toStrict2DMatrix(item));
    const maxR = Math.max(1, ...matrices.map((matItem) => matItem.length));
    const maxC = Math.max(1, ...matrices.map((matItem) => matItem[0]?.length ?? 1));
    return Array.from({ length: maxR }, (_rowUnused, i) =>
      Array.from({ length: maxC }, (_colUnused, j) => {
        const stepArgs = matrices.map((matItem) => matItem[Math.min(i, matItem.length - 1)]?.[Math.min(j, (matItem[0]?.length ?? 1) - 1)] ?? "");
        return extractFirstEtScalar(invokeScalarClosure(stepArgs));
      })
    );
  }
  if (fnName === "REDUCE" || fnName === "SCAN") {
    return evaluateLambdaReduceOrScan(fnName, arrayArgs, invokeScalarClosure);
  }
  if (fnName === "MAKEARRAY") {
    const rowCnt = Math.trunc(coerceEtScalarToNumber(extractFirstEtScalar(arrayArgs[0])));
    const colCnt = Math.trunc(coerceEtScalarToNumber(extractFirstEtScalar(arrayArgs[1])));
    if (!Number.isFinite(rowCnt) || !Number.isFinite(colCnt) || rowCnt < 1 || colCnt < 1) return "#VALUE!";
    if (rowCnt * colCnt > 100_000) return "#CALC!";
    return Array.from({ length: rowCnt }, (_rUnused, i) =>
      Array.from({ length: colCnt }, (_cUnused, j) => extractFirstEtScalar(invokeScalarClosure([i + 1, j + 1])))
    );
  }
  return "#NAME?";
}

const iterativeConvergenceCache = new Map<string, Map<string, EtScalar>>();

function collectAllWorkbookFormulaNodes(
  primaryCells: Record<string, string>,
  primarySheetKey: string,
  allSheetCellsByName?: Record<string, Record<string, string>>
): Array<{ nodeKey: string; sheetName: string | undefined; coord: string; cellsMap: Record<string, string> }> {
  const nodes: Array<{ nodeKey: string; sheetName: string | undefined; coord: string; cellsMap: Record<string, string> }> = [];
  const seenMaps = new Set<Record<string, string>>();
  if (allSheetCellsByName) {
    for (const [shName, shMap] of Object.entries(allSheetCellsByName)) {
      seenMaps.add(shMap);
      const canonSheet = shName.trim().replace(/^'|'$/g, "").toLowerCase();
      for (const [rawCoord, rawText] of Object.entries(shMap)) {
        if (rawText.startsWith("=")) {
          const upperCoord = rawCoord.trim().toUpperCase();
          nodes.push({ nodeKey: `${canonSheet}!${upperCoord}`, sheetName: shName, coord: upperCoord, cellsMap: shMap });
        }
      }
    }
  }
  if (!seenMaps.has(primaryCells)) {
    for (const [rawCoord, rawText] of Object.entries(primaryCells)) {
      if (rawText.startsWith("=")) {
        const upperCoord = rawCoord.trim().toUpperCase();
        nodes.push({
          nodeKey: `${primarySheetKey}!${upperCoord}`,
          sheetName: primarySheetKey === "__active__" ? undefined : primarySheetKey,
          coord: upperCoord,
          cellsMap: primaryCells
        });
      }
    }
  }
  return nodes;
}

export function solveWorkbookIterativeConvergence(
  signature: string,
  primaryCells: Record<string, string>,
  primarySheetKey: string,
  iterConfig: EtWorkbookIterativeCalcConfig,
  evaluateSingleWithOverrides: (
    coord: string,
    cellsMap: Record<string, string>,
    sheetName: string | undefined,
    overrides: ReadonlyMap<string, EtScalar>
  ) => EtScalar,
  allSheetCellsByName?: Record<string, Record<string, string>>
): ReadonlyMap<string, EtScalar> {
  const cached = iterativeConvergenceCache.get(signature);
  if (cached) return cached;

  const maxIter = Math.max(1, Math.min(32767, Math.trunc(iterConfig.maxIterations ?? 100)));
  const maxDelta = Math.max(0, Number.isFinite(iterConfig.maxChange) ? (iterConfig.maxChange ?? 0.001) : 0.001);
  const formulaNodes = collectAllWorkbookFormulaNodes(primaryCells, primarySheetKey, allSheetCellsByName);
  const currentValues = new Map<string, EtScalar>();
  for (const node of formulaNodes) {
    currentValues.set(node.nodeKey, 0);
  }

  for (let iter = 0; iter < maxIter; iter += 1) {
    let maxObservedStepChange = 0;
    for (const node of formulaNodes) {
      const prevVal = currentValues.get(node.nodeKey) ?? 0;
      const nextVal = evaluateSingleWithOverrides(node.coord, node.cellsMap, node.sheetName, currentValues);
      currentValues.set(node.nodeKey, nextVal);
      const prevNum = typeof prevVal === "number" ? prevVal : coerceEtScalarToNumber(prevVal);
      const nextNum = typeof nextVal === "number" ? nextVal : coerceEtScalarToNumber(nextVal);
      if (Number.isFinite(prevNum) && Number.isFinite(nextNum)) {
        const stepDiff = Math.abs(nextNum - prevNum);
        if (stepDiff > maxObservedStepChange) maxObservedStepChange = stepDiff;
      } else if (prevVal !== nextVal) {
        maxObservedStepChange = Number.POSITIVE_INFINITY;
      }
    }
    if (maxObservedStepChange <= maxDelta) break;
  }

  if (iterativeConvergenceCache.size > 24) {
    const oldestKey = iterativeConvergenceCache.keys().next().value;
    if (oldestKey !== undefined) iterativeConvergenceCache.delete(oldestKey);
  }
  iterativeConvergenceCache.set(signature, currentValues);
  return currentValues;
}
