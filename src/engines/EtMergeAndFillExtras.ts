/**
 * 电子表格 (ET) 本土招牌合并拆分、四向序列填充与行列增删公式重定位引擎
 * 对齐电子表格引擎 sp_Merge 全部模式、m_Fill 全部填充动作及插入/删除行列公式与合并区位移规则
 */

import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { t } from "../i18n";
import {
  findLastUnquotedBangIndex,
  splitScopedDefinedNameKey,
  splitSqrefSegmentsPreservingQuotes
} from "./EtSheetNameAndTableRefHelper";
import { checkCellDataValidationBeforeCommit } from "./EtCoreDialogsAndTaskPanes";
import {
  buildCellCoordString,
  evaluateFormulaCellWithAst,
  parseCellCoordString,
  rewriteFormulaCellTokensSafely,
  shiftFormulaReferences
} from "./EtFormulaEvaluator";
import { checkBatchCellsStopValidation } from "./EtValidationAndTransposeHelper";
import { compareChineseStringsByMode } from "./WoWordToolsAndChineseEngine";
import type {
  EtCellStyle,
  EtMergeSpan,
  EtNormalizedRect,
  EtSpreadsheetState,
  EtWorksheetData
} from "./EtSpreadsheetCanvas";

const ROMAN_SEQ = ["I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X", "XI", "XII"];
const BUILTIN_CUSTOM_LISTS: ReadonlyArray<readonly string[]> = [
  ["星期一", "星期二", "星期三", "星期四", "星期五", "星期六", "星期日"],
  ["周一", "周二", "周三", "周四", "周五", "周六", "周日"],
  ["一月", "二月", "三月", "四月", "五月", "六月", "七月", "八月", "九月", "十月", "十一月", "十二月"],
  ["甲", "乙", "丙", "丁", "戊", "己", "庚", "辛", "壬", "癸"],
  ["子", "丑", "寅", "卯", "辰", "巳", "午", "未", "申", "酉", "戌", "亥"],
  ["第一季度", "第二季度", "第三季度", "第四季度"]
];

export interface IntersectingMergeEntry {
  anchorCoord: string;
  anchorRow: number;
  anchorCol: number;
  span: EtMergeSpan;
}

export function findIntersectingMergeAnchors(
  merges: Readonly<Record<string, EtMergeSpan>> | undefined,
  rect: EtNormalizedRect
): IntersectingMergeEntry[] {
  if (!merges) return [];
  const hits: IntersectingMergeEntry[] = [];
  for (const [anchorCoord, span] of Object.entries(merges)) {
    const pos = parseCellCoordString(anchorCoord);
    if (!pos) continue;
    const mergeMaxRow = pos.row + span.rowSpan - 1;
    const mergeMaxCol = pos.col + span.colSpan - 1;
    const isRowOverlapping = pos.row <= rect.maxRow && mergeMaxRow >= rect.minRow;
    const isColOverlapping = pos.col <= rect.maxCol && mergeMaxCol >= rect.minCol;
    if (isRowOverlapping && isColOverlapping) {
      hits.push({ anchorCoord, anchorRow: pos.row, anchorCol: pos.col, span });
    }
  }
  hits.sort((left, right) => (left.anchorRow !== right.anchorRow ? left.anchorRow - right.anchorRow : left.anchorCol - right.anchorCol));
  return hits;
}

function cleanupIntersectingMergesBeforeMerge(sheet: EtWorksheetData, rect: EtNormalizedRect): void {
  if (!sheet.merges) return;
  const intersecting = findIntersectingMergeAnchors(sheet.merges, rect);
  for (const entry of intersecting) {
    delete sheet.merges[entry.anchorCoord];
  }
}

function clearCoveredSubCellsAndExtractValues(
  sheet: EtWorksheetData,
  minRow: number,
  maxRow: number,
  minCol: number,
  maxCol: number
): string[] {
  sheet.merges = sheet.merges ?? {};
  cleanupIntersectingMergesBeforeMerge(sheet, { minRow, maxRow, minCol, maxCol });
  const nonEmptyValues: string[] = [];
  const topLeft = buildCellCoordString(minRow, minCol);

  for (let i = minRow; i <= maxRow; i += 1) {
    for (let j = minCol; j <= maxCol; j += 1) {
      const coord = buildCellCoordString(i, j);
      const raw = (sheet.cells[coord] ?? "").trim();
      if (raw) nonEmptyValues.push(sheet.cells[coord]);
      if (coord !== topLeft) {
        delete sheet.cells[coord];
        delete sheet.merges[coord];
      }
    }
  }
  return nonEmptyValues;
}

function executeMergeSameCellsInColumns(sheet: EtWorksheetData, rect: EtNormalizedRect): boolean {
  sheet.merges = sheet.merges ?? {};
  let mergedCount = 0;
  for (let j = rect.minCol; j <= rect.maxCol; j += 1) {
    let runStart = rect.minRow;
    while (runStart <= rect.maxRow) {
      const baseDisp = evaluateFormulaCellWithAst(buildCellCoordString(runStart, j), sheet.cells).trim();
      let runEnd = runStart;
      while (
        baseDisp !== "" &&
        runEnd + 1 <= rect.maxRow &&
        evaluateFormulaCellWithAst(buildCellCoordString(runEnd + 1, j), sheet.cells).trim() === baseDisp
      ) {
        runEnd += 1;
      }
      if (runEnd > runStart) {
        const vals = clearCoveredSubCellsAndExtractValues(sheet, runStart, runEnd, j, j);
        const anchorCoord = buildCellCoordString(runStart, j);
        if (vals[0]) sheet.cells[anchorCoord] = vals[0];
        sheet.merges[anchorCoord] = { rowSpan: runEnd - runStart + 1, colSpan: 1 };
        mergedCount += 1;
      }
      runStart = runEnd + 1;
    }
  }
  return mergedCount > 0;
}

function executeUnmergeAndOptionalFill(sheet: EtWorksheetData, rect: EtNormalizedRect, shouldFillSubCells: boolean): boolean {
  if (!sheet.merges) return true;
  const intersecting = findIntersectingMergeAnchors(sheet.merges, rect);
  for (const entry of intersecting) {
    const masterVal = sheet.cells[entry.anchorCoord] ?? "";
    const masterStyle = sheet.styles[entry.anchorCoord];
    delete sheet.merges[entry.anchorCoord];
    if (!shouldFillSubCells) continue;
    for (let i = 0; i < entry.span.rowSpan; i += 1) {
      for (let j = 0; j < entry.span.colSpan; j += 1) {
        const subCoord = buildCellCoordString(entry.anchorRow + i, entry.anchorCol + j);
        sheet.cells[subCoord] = masterVal;
        if (masterStyle) sheet.styles[subCoord] = { ...masterStyle };
      }
    }
  }
  return true;
}

function resolveActiveSelectionRect(state: EtSpreadsheetState): { minRow: number; maxRow: number; minCol: number; maxCol: number } {
  const selPos = parseCellCoordString(state.selectedCoord) ?? { row: 1, col: 0 };
  const pEnd = parseCellCoordString(state.selectionEndCoord || state.selectedCoord) ?? selPos;
  let pStart = selPos;
  if (state.selectionAnchorCoord) {
    const cand = parseCellCoordString(state.selectionAnchorCoord);
    if (cand && selPos.row >= Math.min(cand.row, pEnd.row) && selPos.row <= Math.max(cand.row, pEnd.row) && selPos.col >= Math.min(cand.col, pEnd.col) && selPos.col <= Math.max(cand.col, pEnd.col)) {
      pStart = cand;
    }
  }
  return {
    minRow: Math.min(pStart.row, pEnd.row),
    maxRow: Math.max(pStart.row, pEnd.row),
    minCol: Math.min(pStart.col, pEnd.col),
    maxCol: Math.max(pStart.col, pEnd.col)
  };
}

function isExactOrSingleSubCellOfExistingMerge(hit: IntersectingMergeEntry, rect: EtNormalizedRect): boolean {
  const isSingleCell = rect.minRow === rect.maxRow && rect.minCol === rect.maxCol;
  if (isSingleCell) return true;
  return (
    hit.anchorRow === rect.minRow &&
    hit.anchorCol === rect.minCol &&
    hit.anchorRow + hit.span.rowSpan - 1 === rect.maxRow &&
    hit.anchorCol + hit.span.colSpan - 1 === rect.maxCol
  );
}

function executeMergeAcrossRows(sheet: EtWorksheetData, rect: EtNormalizedRect): boolean {
  if (rect.maxCol <= rect.minCol) return false;
  sheet.merges = sheet.merges ?? {};
  cleanupIntersectingMergesBeforeMerge(sheet, rect);
  for (let i = rect.minRow; i <= rect.maxRow; i += 1) {
    const vals = clearCoveredSubCellsAndExtractValues(sheet, i, i, rect.minCol, rect.maxCol);
    const rowAnchor = buildCellCoordString(i, rect.minCol);
    if (vals[0]) sheet.cells[rowAnchor] = vals[0];
    sheet.merges[rowAnchor] = { rowSpan: 1, colSpan: rect.maxCol - rect.minCol + 1 };
  }
  return true;
}

export function executeEtGranularMergeCommand(
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  normCmd: string
): boolean {
  sheet.merges = sheet.merges ?? {};
  const rect = resolveActiveSelectionRect(state);
  const topLeft = buildCellCoordString(rect.minRow, rect.minCol);
  if (normCmd.includes("unmergefill")) return executeUnmergeAndOptionalFill(sheet, rect, true);
  if (normCmd.includes("unmerge") || normCmd.includes("mergecancel")) return executeUnmergeAndOptionalFill(sheet, rect, false);
  if (normCmd.includes("mergesame")) return executeMergeSameCellsInColumns(sheet, rect);
  if (normCmd.includes("mergecolumns") || normCmd.includes("mergeacross")) return executeMergeAcrossRows(sheet, rect);

  const intersecting = findIntersectingMergeAnchors(sheet.merges, rect);
  if (
    intersecting.length === 1 &&
    (normCmd === "sp_merge" || normCmd.includes("mergecenter")) &&
    isExactOrSingleSubCellOfExistingMerge(intersecting[0], rect)
  ) {
    const anchor = intersecting[0].anchorCoord;
    delete sheet.merges[anchor];
    state.selectedCoord = anchor;
    state.selectionAnchorCoord = undefined;
    state.selectionEndCoord = anchor;
    return true;
  }
  if (rect.minRow === rect.maxRow && rect.minCol === rect.maxCol) return false;
  const collected = clearCoveredSubCellsAndExtractValues(sheet, rect.minRow, rect.maxRow, rect.minCol, rect.maxCol);
  if (normCmd.includes("mergecontent") || normCmd.includes("textmerge")) sheet.cells[topLeft] = collected.join(" ");
  else if (collected.length > 0) sheet.cells[topLeft] = collected[0];
  sheet.merges[topLeft] = { rowSpan: rect.maxRow - rect.minRow + 1, colSpan: rect.maxCol - rect.minCol + 1 };
  if (normCmd.includes("center") || normCmd === "sp_merge") sheet.styles[topLeft] = { ...(sheet.styles[topLeft] ?? {}), align: "center" };
  state.selectedCoord = topLeft;
  state.selectionAnchorCoord = undefined;
  state.selectionEndCoord = topLeft;
  return true;
}

function tryMatchBuiltinCustomList(firstRaw: string, stepOffset: number): string | null {
  const trimmed = firstRaw.trim();
  for (const list of BUILTIN_CUSTOM_LISTS) {
    const idx = list.indexOf(trimmed);
    if (idx >= 0) {
      return list[((idx + stepOffset) % list.length + list.length) % list.length];
    }
  }
  return null;
}

function extrapolateSeedSeriesValue(
  seeds: string[],
  seedCoords: Array<{ row: number; col: number }>,
  stepOffset: number,
  targetRow: number,
  targetCol: number
): string {
  const count = seeds.length;
  const pickIdx = ((stepOffset % count) + count) % count;
  const pickedSeed = seeds[pickIdx] ?? "";
  const pickedPos = seedCoords[pickIdx] ?? { row: targetRow, col: targetCol };
  if (pickedSeed.startsWith("=")) {
    return shiftFormulaReferences(pickedSeed, targetRow - pickedPos.row, targetCol - pickedPos.col);
  }
  const firstRaw = seeds[0] ?? "";
  const customHit = tryMatchBuiltinCustomList(firstRaw, stepOffset);
  if (customHit !== null) return customHit;
  const nums = seeds.map((seedItem) => Number(seedItem.trim()));
  if (seeds.every((seedItem) => seedItem.trim() !== "" && !Number.isNaN(Number(seedItem.trim())))) {
    if (count === 1) return firstRaw;
    const step = nums[1] - nums[0];
    const val = nums[0] + stepOffset * step;
    return Number.isInteger(val) ? String(val) : String(Number(val.toPrecision(15)));
  }
  const suffixMatch = firstRaw.match(/^(.*?)(\d+)$/);
  if (suffixMatch) {
    const padLen = suffixMatch[2].startsWith("0") ? suffixMatch[2].length : 0;
    const nextNum = Math.max(0, Number.parseInt(suffixMatch[2], 10) + stepOffset);
    return `${suffixMatch[1]}${padLen > 0 ? String(nextNum).padStart(padLen, "0") : String(nextNum)}`;
  }
  return pickedSeed;
}

function syncFilledCellExternalCache(
  sheet: EtWorksheetData,
  srcCoord: string | undefined,
  dstCoord: string,
  srcRaw: string,
  dstRaw: string
): void {
  if (!sheet.externalFormulaCache) return;
  const srcCached = srcCoord ? sheet.externalFormulaCache[srcCoord] : undefined;
  if (srcCached !== undefined && dstRaw === srcRaw && dstRaw.startsWith("=")) {
    sheet.externalFormulaCache[dstCoord] = srcCached;
  } else {
    delete sheet.externalFormulaCache[dstCoord];
  }
}

function fillSingleLineWithSeriesAndStyle(
  sheet: EtWorksheetData,
  seedPositions: Array<{ row: number; col: number }>,
  targetPositions: Array<{ row: number; col: number; stepOffset: number }>,
  allSheetsMap?: Record<string, Record<string, string>>,
  definedNames?: Readonly<Record<string, string>>
): boolean {
  const seeds = seedPositions.map((pos) => sheet.cells[buildCellCoordString(pos.row, pos.col)] ?? "");
  const seedStyles = seedPositions.map((pos) => sheet.styles[buildCellCoordString(pos.row, pos.col)]);
  if (seeds.length === 0) return true;
  const plannedWrites: Array<{ coord: string; nextVal: string; stepOffset: number; srcCoord?: string; srcRaw: string }> = [];
  for (const dst of targetPositions) {
    if (sheet.filterHiddenRows?.[dst.row] || sheet.hiddenCols?.[dst.col]) continue;
    const dstCoord = buildCellCoordString(dst.row, dst.col);
    const pickIdx = ((dst.stepOffset % seeds.length) + seeds.length) % seeds.length;
    const srcPos = seedPositions[pickIdx];
    const srcCoord = srcPos ? buildCellCoordString(srcPos.row, srcPos.col) : undefined;
    const nextVal = extrapolateSeedSeriesValue(seeds, seedPositions, dst.stepOffset, dst.row, dst.col);
    plannedWrites.push({ coord: dstCoord, nextVal, stepOffset: dst.stepOffset, srcCoord, srcRaw: seeds[pickIdx] ?? "" });
  }
  const dvCheck = checkBatchCellsStopValidation(sheet, plannedWrites, checkCellDataValidationBeforeCommit, allSheetsMap, definedNames);
  if (!dvCheck.allowed) {
    if (dvCheck.message) showCommandExecutionToast(dvCheck.message);
    return false;
  }
  for (const writeItem of plannedWrites) {
    sheet.cells[writeItem.coord] = writeItem.nextVal;
    syncFilledCellExternalCache(sheet, writeItem.srcCoord, writeItem.coord, writeItem.srcRaw, writeItem.nextVal);
    const pickedStyle = seedStyles[((writeItem.stepOffset % seedStyles.length) + seedStyles.length) % seedStyles.length];
    if (pickedStyle) sheet.styles[writeItem.coord] = { ...pickedStyle };
  }
  return true;
}

function fillVerticalSmartSeries(
  sheet: EtWorksheetData,
  seedRect: EtNormalizedRect,
  targetRect: EtNormalizedRect,
  allSheetsMap?: Record<string, Record<string, string>>,
  definedNames?: Readonly<Record<string, string>>
): void {
  const isDown = targetRect.maxRow > seedRect.maxRow;
  for (let j = seedRect.minCol; j <= seedRect.maxCol; j += 1) {
    const seedPosList: Array<{ row: number; col: number }> = [];
    for (let i = seedRect.minRow; i <= seedRect.maxRow; i += 1) {
      if (!sheet.filterHiddenRows?.[i]) seedPosList.push({ row: i, col: j });
    }
    const targets: Array<{ row: number; col: number; stepOffset: number }> = [];
    if (isDown) {
      let visStep = seedPosList.length;
      for (let i = seedRect.maxRow + 1; i <= targetRect.maxRow; i += 1) {
        if (sheet.filterHiddenRows?.[i]) continue;
        targets.push({ row: i, col: j, stepOffset: visStep });
        visStep += 1;
      }
    } else {
      let backStep = -1;
      for (let i = seedRect.minRow - 1; i >= targetRect.minRow; i -= 1) {
        if (sheet.filterHiddenRows?.[i]) continue;
        targets.push({ row: i, col: j, stepOffset: backStep });
        backStep -= 1;
      }
    }
    if (!fillSingleLineWithSeriesAndStyle(sheet, seedPosList, targets, allSheetsMap, definedNames)) return;
  }
}

export function executeFourWaySmartAutoFillHandle(
  sheet: EtWorksheetData,
  seedRect: EtNormalizedRect,
  targetRect: EtNormalizedRect,
  allSheetsMap?: Record<string, Record<string, string>>,
  definedNames?: Readonly<Record<string, string>>
): void {
  if (targetRect.maxRow > seedRect.maxRow || targetRect.minRow < seedRect.minRow) {
    fillVerticalSmartSeries(sheet, seedRect, targetRect, allSheetsMap, definedNames);
    return;
  }
  if (targetRect.maxCol > seedRect.maxCol || targetRect.minCol < seedRect.minCol) {
    const isRight = targetRect.maxCol > seedRect.maxCol;
    for (let i = seedRect.minRow; i <= seedRect.maxRow; i += 1) {
      if (sheet.filterHiddenRows?.[i]) continue;
      const seedPosList: Array<{ row: number; col: number }> = [];
      for (let j = seedRect.minCol; j <= seedRect.maxCol; j += 1) {
        if (!sheet.hiddenCols?.[j]) seedPosList.push({ row: i, col: j });
      }
      const targets: Array<{ row: number; col: number; stepOffset: number }> = [];
      let step = isRight ? seedPosList.length : -1;
      if (isRight) {
        for (let j = seedRect.maxCol + 1; j <= targetRect.maxCol; j += 1) {
          if (!sheet.hiddenCols?.[j]) { targets.push({ row: i, col: j, stepOffset: step }); step += 1; }
        }
      } else {
        for (let j = seedRect.minCol - 1; j >= targetRect.minCol; j -= 1) {
          if (!sheet.hiddenCols?.[j]) { targets.push({ row: i, col: j, stepOffset: step }); step -= 1; }
        }
      }
      if (!fillSingleLineWithSeriesAndStyle(sheet, seedPosList, targets, allSheetsMap, definedNames)) return;
    }
  }
}

export function detectAutoFillDoubleClickEndRow(sheet: EtWorksheetData, seedRect: EtNormalizedRect): number {
  const neighborCols = [seedRect.minCol - 1, seedRect.maxCol + 1].filter((colIdx) => colIdx >= 0 && !sheet.hiddenCols?.[colIdx]);
  let bestEndRow = seedRect.maxRow;
  for (const adjCol of neighborCols) {
    let probeRow = seedRect.minRow;
    while (probeRow <= 100_000) {
      if (sheet.filterHiddenRows?.[probeRow]) {
        probeRow += 1;
        continue;
      }
      const val = (sheet.cells[buildCellCoordString(probeRow, adjCol)] ?? "").trim();
      if (!val) break;
      if (probeRow > bestEndRow) bestEndRow = probeRow;
      probeRow += 1;
    }
    if (bestEndRow > seedRect.maxRow) break;
  }
  return bestEndRow;
}

function isSheetRowHidden(sheet: EtWorksheetData, rowIdx: number): boolean {
  return Boolean(sheet.filterHiddenRows?.[rowIdx] || sheet.hiddenRows?.[rowIdx]);
}

function fillVerticalVisibleCells(
  sheet: EtWorksheetData,
  rect: EtNormalizedRect,
  isDown: boolean,
  allSheetsMap?: Record<string, Record<string, string>>,
  definedNames?: Readonly<Record<string, string>>
): boolean {
  let seedRow = isDown ? (rect.maxRow > rect.minRow ? rect.minRow : Math.max(1, rect.minRow - 1)) : rect.maxRow;
  while (isDown ? seedRow <= rect.maxRow : seedRow >= rect.minRow) {
    if (!isSheetRowHidden(sheet, seedRow)) break;
    seedRow += isDown ? 1 : -1;
  }
  const planned: Array<{ coord: string; nextVal: string; seedCoord: string; seedRaw: string }> = [];
  for (let j = rect.minCol; j <= rect.maxCol; j += 1) {
    if (sheet.hiddenCols?.[j]) continue;
    const seedCoord = buildCellCoordString(seedRow, j);
    const seedRaw = sheet.cells[seedCoord] ?? "";
    for (let i = isDown ? seedRow + 1 : seedRow - 1; isDown ? i <= rect.maxRow : i >= rect.minRow; i += isDown ? 1 : -1) {
      if (isSheetRowHidden(sheet, i)) continue;
      planned.push({ coord: buildCellCoordString(i, j), nextVal: shiftFormulaReferences(seedRaw, i - seedRow, 0), seedCoord, seedRaw });
    }
  }
  const dvRes = checkBatchCellsStopValidation(sheet, planned, checkCellDataValidationBeforeCommit, allSheetsMap, definedNames);
  if (!dvRes.allowed) {
    if (dvRes.message) showCommandExecutionToast(dvRes.message);
    return false;
  }
  for (const item of planned) {
    sheet.cells[item.coord] = item.nextVal;
    syncFilledCellExternalCache(sheet, item.seedCoord, item.coord, item.seedRaw, item.nextVal);
  }
  return true;
}

export function executeEtDirectionalOrSequenceFill(
  sheet: EtWorksheetData,
  rect: EtNormalizedRect,
  normCmd: string,
  allSheetsMap?: Record<string, Record<string, string>>,
  definedNames?: Readonly<Record<string, string>>
): boolean {
  if (normCmd === "filldown" || normCmd === "fillup") {
    return fillVerticalVisibleCells(sheet, rect, normCmd === "filldown", allSheetsMap, definedNames);
  }
  if (normCmd === "fillright" || normCmd === "fillleft") {
    const isRight = normCmd === "fillright";
    const planned: Array<{ coord: string; nextVal: string; seedCoord: string; seedRaw: string }> = [];
    for (let i = rect.minRow; i <= rect.maxRow; i += 1) {
      if (isSheetRowHidden(sheet, i)) continue;
      const seedCol = isRight ? (rect.maxCol > rect.minCol ? rect.minCol : Math.max(0, rect.minCol - 1)) : rect.maxCol;
      const seedCoord = buildCellCoordString(i, seedCol);
      const seedRaw = sheet.cells[seedCoord] ?? "";
      for (let j = isRight ? seedCol + 1 : seedCol - 1; isRight ? j <= rect.maxCol : j >= rect.minCol; j += isRight ? 1 : -1) {
        if (sheet.hiddenCols?.[j]) continue;
        planned.push({ coord: buildCellCoordString(i, j), nextVal: shiftFormulaReferences(seedRaw, 0, j - seedCol), seedCoord, seedRaw });
      }
    }
    const dvRes = checkBatchCellsStopValidation(sheet, planned, checkCellDataValidationBeforeCommit, allSheetsMap, definedNames);
    if (!dvRes.allowed) {
      if (dvRes.message) showCommandExecutionToast(dvRes.message);
      return false;
    }
    for (const item of planned) {
      sheet.cells[item.coord] = item.nextVal;
      syncFilledCellExternalCache(sheet, item.seedCoord, item.coord, item.seedRaw, item.nextVal);
    }
    return true;
  }
  return executeSpecialSequenceOrBlankFill(sheet, rect, normCmd);
}

function fillRectByIndexMapper(
  sheet: EtWorksheetData,
  rect: EtNormalizedRect,
  mapper: (seqIdx: number) => string
): boolean {
  let seq = 0;
  for (let i = rect.minRow; i <= rect.maxRow; i += 1) {
    if (isSheetRowHidden(sheet, i)) continue;
    for (let j = rect.minCol; j <= rect.maxCol; j += 1) {
      if (sheet.hiddenCols?.[j]) continue;
      sheet.cells[buildCellCoordString(i, j)] = mapper(seq);
      seq += 1;
    }
  }
  return true;
}

function executeSpecialSequenceOrBlankFill(sheet: EtWorksheetData, rect: EtNormalizedRect, normCmd: string): boolean {
  if (normCmd === "insertdate" || normCmd === "insertcurrentdate" || normCmd === "ettools_insertdate") {
    const now = new Date();
    const iso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    return fillRectByIndexMapper(sheet, rect, () => iso);
  }
  if (normCmd.includes("inputnumericsequence")) {
    return fillRectByIndexMapper(sheet, rect, (idx) => String(idx + 1));
  }
  if (normCmd.includes("inputlettersequence")) {
    return fillRectByIndexMapper(sheet, rect, (idx) => String.fromCharCode(65 + (idx % 26)));
  }
  if (normCmd.includes("inputromannumericsequence")) {
    return fillRectByIndexMapper(sheet, rect, (idx) => ROMAN_SEQ[idx % ROMAN_SEQ.length]);
  }
  if (normCmd.includes("fillblankcells")) {
    for (let j = rect.minCol; j <= rect.maxCol; j += 1) {
      let lastNonEmpty = "";
      for (let i = rect.minRow; i <= rect.maxRow; i += 1) {
        const coord = buildCellCoordString(i, j);
        const cur = (sheet.cells[coord] ?? "").trim();
        if (cur) lastNonEmpty = sheet.cells[coord];
        else if (lastNonEmpty) sheet.cells[coord] = lastNonEmpty;
      }
    }
    return true;
  }
  return false;
}

function relocateSingleCoordToken(
  colAbs: string,
  colLetters: string,
  rowAbs: string,
  rowDigits: string,
  pivotIdx: number,
  delta: number,
  axis: "row" | "col",
  isRangeEndpoint: boolean
): string {
  const parsed = parseCellCoordString(`${colLetters}${rowDigits}`);
  if (!parsed || delta === 0) return `${colAbs}${colLetters}${rowAbs}${rowDigits}`;
  const removeCount = delta < 0 ? -delta : 0;
  if (axis === "row") {
    if (delta < 0 && parsed.row >= pivotIdx && parsed.row < pivotIdx + removeCount && !isRangeEndpoint) return "#REF!";
    const nextRow = delta > 0
      ? (parsed.row >= pivotIdx ? parsed.row + delta : parsed.row)
      : (parsed.row >= pivotIdx + removeCount ? parsed.row + delta : Math.min(parsed.row, Math.max(1, pivotIdx)));
    const nextColStr = buildCellCoordString(1, parsed.col).replace(/\d+$/, "");
    return `${colAbs}${nextColStr}${rowAbs}${Math.max(1, nextRow)}`;
  }
  if (delta < 0 && parsed.col >= pivotIdx && parsed.col < pivotIdx + removeCount && !isRangeEndpoint) return "#REF!";
  const nextCol = delta > 0
    ? (parsed.col >= pivotIdx ? parsed.col + delta : parsed.col)
    : (parsed.col >= pivotIdx + removeCount ? parsed.col + delta : Math.min(parsed.col, Math.max(0, pivotIdx)));
  const nextColStr = buildCellCoordString(1, Math.max(0, nextCol)).replace(/\d+$/, "");
  return `${colAbs}${nextColStr}${rowAbs}${parsed.row}`;
}

function normalizeSheetRefPrefixName(sheetPrefix: string): string {
  return sheetPrefix
    .replace(/\s*!$/, "")
    .trim()
    .replace(/^'|'$/g, "")
    .replace(/''/g, "'")
    .trim()
    .toLowerCase();
}

export function relocateFormulaForStructuralShift(
  rawFormula: string,
  pivotIdx: number,
  delta: number,
  axis: "row" | "col",
  currentSheetName?: string
): string {
  if (!rawFormula.startsWith("=") || delta === 0) return rawFormula;
  const targetLower = currentSheetName?.trim().toLowerCase();
  return rewriteFormulaCellTokensSafely(
    rawFormula,
    (info) => {
      if (info.sheetPrefix) {
        const refSheet = normalizeSheetRefPrefixName(info.sheetPrefix);
        if (!targetLower || refSheet !== targetLower) {
          return `${info.colAbs}${info.colLetters}${info.rowAbs}${info.rowDigits}`;
        }
      }
      return relocateSingleCoordToken(
        info.colAbs,
        info.colLetters,
        info.rowAbs,
        info.rowDigits,
        pivotIdx,
        delta,
        axis,
        info.isRangeEndpoint
      );
    },
    (sheetPrefix, leftRaw, rightRaw) => {
      if (sheetPrefix) {
        const refSheet = normalizeSheetRefPrefixName(sheetPrefix);
        if (!targetLower || refSheet !== targetLower) return `${leftRaw}:${rightRaw}`;
      }
      const shifted = shiftSingleA1RangeSegment(`${leftRaw}:${rightRaw}`, pivotIdx, delta, axis);
      return shifted ?? "#REF!";
    }
  );
}

function relocateExternalFormulaTargetingSheet(
  rawExpr: string,
  targetSheetLower: string,
  pivotIdx: number,
  delta: number,
  axis: "row" | "col",
  defaultSheetLower?: string
): string {
  if (!rawExpr || delta === 0 || !targetSheetLower) return rawExpr;
  const hasEq = rawExpr.startsWith("=");
  const formulaExpr = hasEq ? rawExpr : `=${rawExpr}`;
  const rewritten = rewriteFormulaCellTokensSafely(
    formulaExpr,
    (info) => {
      const effectiveOwner = info.sheetPrefix ? normalizeSheetRefPrefixName(info.sheetPrefix) : (defaultSheetLower ?? "");
      if (effectiveOwner !== targetSheetLower) {
        return `${info.colAbs}${info.colLetters}${info.rowAbs}${info.rowDigits}`;
      }
      return relocateSingleCoordToken(
        info.colAbs,
        info.colLetters,
        info.rowAbs,
        info.rowDigits,
        pivotIdx,
        delta,
        axis,
        info.isRangeEndpoint
      );
    },
    (sheetPrefix, leftRaw, rightRaw) => {
      const effectiveOwner = sheetPrefix ? normalizeSheetRefPrefixName(sheetPrefix) : (defaultSheetLower ?? "");
      if (effectiveOwner !== targetSheetLower) return `${leftRaw}:${rightRaw}`;
      return shiftSingleA1RangeSegment(`${leftRaw}:${rightRaw}`, pivotIdx, delta, axis) ?? "#REF!";
    }
  );
  return hasEq ? rewritten : rewritten.slice(1);
}

function relocateCrossSheetQualifiedRange(
  rawRange: string,
  targetSheetLower: string,
  pivotIdx: number,
  delta: number,
  axis: "row" | "col"
): string {
  const hasEq = rawRange.startsWith("=");
  const body = hasEq ? rawRange.slice(1) : rawRange;
  if (findLastUnquotedBangIndex(body) < 0) return rawRange;
  const nextSegs = splitSqrefSegmentsPreservingQuotes(body.trim())
    .map((seg) => shiftSingleA1RangeSegment(seg, pivotIdx, delta, axis, targetSheetLower))
    .filter((seg): seg is string => Boolean(seg));
  if (nextSegs.length === 0) return rawRange;
  const joined = nextSegs.join(" ");
  return hasEq ? `=${joined}` : joined;
}

function relocateOtherSheetAuxObjectsTargetingSheet(
  otherSheet: EtWorksheetData,
  targetLower: string,
  pivotIdx: number,
  delta: number,
  axis: "row" | "col"
): void {
  if (otherSheet.chartConfig?.dataRange) {
    otherSheet.chartConfig.dataRange = relocateCrossSheetQualifiedRange(otherSheet.chartConfig.dataRange, targetLower, pivotIdx, delta, axis);
  }
  if (otherSheet.hyperlinks) {
    for (const [coord, href] of Object.entries(otherSheet.hyperlinks)) {
      if (href.startsWith("#") && href.includes("!")) {
        const nextHref = shiftSingleA1RangeSegment(href.slice(1), pivotIdx, delta, axis, targetLower);
        if (nextHref) otherSheet.hyperlinks[coord] = `#${nextHref}`;
      }
    }
  }
  const rt = otherSheet.runtimeObjects;
  if (!rt) return;
  for (const pt of rt.pivotTables ?? []) {
    if (pt.sourceSheetName.trim().toLowerCase() === targetLower) {
      pt.sourceRange = shiftA1RangeOrSqref(pt.sourceRange, pivotIdx, delta, axis) || pt.sourceRange;
    }
  }
  for (const cf of rt.conditionalRules ?? []) {
    if (cf.formulaExpr?.startsWith("=")) {
      cf.formulaExpr = relocateExternalFormulaTargetingSheet(cf.formulaExpr, targetLower, pivotIdx, delta, axis);
    }
  }
  for (const dv of Object.values(rt.validationRules ?? {})) {
    if (dv.formula1?.startsWith("=")) dv.formula1 = relocateExternalFormulaTargetingSheet(dv.formula1, targetLower, pivotIdx, delta, axis);
    if (dv.formula2?.startsWith("=")) dv.formula2 = relocateExternalFormulaTargetingSheet(dv.formula2, targetLower, pivotIdx, delta, axis);
  }
  for (const vr of rt.validationRanges ?? []) {
    if (vr.rule.formula1?.startsWith("=")) vr.rule.formula1 = relocateExternalFormulaTargetingSheet(vr.rule.formula1, targetLower, pivotIdx, delta, axis);
    if (vr.rule.formula2?.startsWith("=")) vr.rule.formula2 = relocateExternalFormulaTargetingSheet(vr.rule.formula2, targetLower, pivotIdx, delta, axis);
  }
  for (const spark of Object.values(rt.sparklines ?? {})) {
    spark.sourceRange = relocateCrossSheetQualifiedRange(spark.sourceRange, targetLower, pivotIdx, delta, axis);
  }
}

export function relocateWorkbookReferencesOnStructuralShift(
  state: EtSpreadsheetState,
  targetSheet: EtWorksheetData,
  pivotIdx: number,
  delta: number,
  axis: "row" | "col"
): void {
  const targetLower = targetSheet.sheetName.trim().toLowerCase();
  if (!targetLower || delta === 0) return;
  for (const sheetItem of state.sheets) {
    if (sheetItem === targetSheet) continue;
    for (const [coord, rawVal] of Object.entries(sheetItem.cells)) {
      if (rawVal.startsWith("=")) {
        sheetItem.cells[coord] = relocateExternalFormulaTargetingSheet(rawVal, targetLower, pivotIdx, delta, axis);
      }
    }
    relocateOtherSheetAuxObjectsTargetingSheet(sheetItem, targetLower, pivotIdx, delta, axis);
  }
  if (!state.definedNames) return;
  const activeSheet = state.sheets[state.activeSheetIndex] ?? state.sheets[0];
  const isActiveTarget = activeSheet === targetSheet;
  for (const [nameKey, rawExpr] of Object.entries(state.definedNames)) {
    const parsedKey = splitScopedDefinedNameKey(nameKey);
    const defaultOwnerLower = parsedKey.scopeSheetName
      ? parsedKey.scopeSheetName.toLowerCase()
      : (isActiveTarget ? targetLower : undefined);
    state.definedNames[nameKey] = relocateExternalFormulaTargetingSheet(
      rawExpr,
      targetLower,
      pivotIdx,
      delta,
      axis,
      defaultOwnerLower
    );
  }
}

function shiftOneAxisSpanBounds(
  startIdx: number,
  endIdx: number,
  pivotIdx: number,
  delta: number
): [number, number] | null {
  if (delta > 0) {
    if (pivotIdx <= startIdx) return [startIdx + delta, endIdx + delta];
    if (pivotIdx <= endIdx) return [startIdx, endIdx + delta];
    return [startIdx, endIdx];
  }
  const removeCount = -delta;
  const delEnd = pivotIdx + removeCount - 1;
  if (delEnd < startIdx) return [startIdx + delta, endIdx + delta];
  if (pivotIdx > endIdx) return [startIdx, endIdx];
  const origLen = endIdx - startIdx + 1;
  const overlap = Math.max(0, Math.min(endIdx, delEnd) - Math.max(startIdx, pivotIdx) + 1);
  const nextLen = origLen - overlap;
  if (nextLen <= 0) return null;
  const nextStart = pivotIdx <= startIdx ? pivotIdx : startIdx;
  return [nextStart, nextStart + nextLen - 1];
}

function parseEndpointWithLock(token: string): { row: number; col: number; colLock: string; rowLock: string } | null {
  const match = token.trim().match(/^(\$?)([A-Za-z]{1,3})(\$?)(\d+)$/);
  if (!match) return null;
  const pos = parseCellCoordString(`${match[2]}${match[4]}`);
  if (!pos) return null;
  return { row: pos.row, col: pos.col, colLock: match[1] ?? "", rowLock: match[3] ?? "" };
}

function formatEndpointWithLock(row: number, col: number, colLock: string, rowLock: string): string {
  const colLetters = buildCellCoordString(1, Math.max(0, col)).replace(/\d+$/, "");
  return `${colLock}${colLetters}${rowLock}${Math.max(1, row)}`;
}

function shiftWholeAxisRangeSegment(
  sheetPart: string,
  parts: string[],
  pivotIdx: number,
  delta: number,
  axis: "row" | "col"
): string | null | undefined {
  if (parts.length !== 2) return undefined;
  const colM1 = parts[0].trim().match(/^(\$?)([A-Za-z]{1,3})$/);
  const colM2 = parts[1].trim().match(/^(\$?)([A-Za-z]{1,3})$/);
  if (colM1 && colM2) {
    if (axis !== "col") return `${sheetPart}${parts[0]}:${parts[1]}`;
    const c1 = parseCellCoordString(`${colM1[2]}1`)?.col ?? -1;
    const c2 = parseCellCoordString(`${colM2[2]}1`)?.col ?? -1;
    if (c1 < 0 || c2 < 0) return `${sheetPart}${parts[0]}:${parts[1]}`;
    const shiftedC = shiftOneAxisSpanBounds(Math.min(c1, c2), Math.max(c1, c2), pivotIdx, delta);
    if (!shiftedC) return null;
    const lStr = `${colM1[1]}${buildCellCoordString(1, shiftedC[0]).replace(/\d+$/, "")}`;
    const rStr = `${colM2[1]}${buildCellCoordString(1, shiftedC[1]).replace(/\d+$/, "")}`;
    return `${sheetPart}${lStr}:${rStr}`;
  }
  const rowM1 = parts[0].trim().match(/^(\$?)(\d+)$/);
  const rowM2 = parts[1].trim().match(/^(\$?)(\d+)$/);
  if (rowM1 && rowM2) {
    if (axis !== "row") return `${sheetPart}${parts[0]}:${parts[1]}`;
    const r1 = Number.parseInt(rowM1[2], 10);
    const r2 = Number.parseInt(rowM2[2], 10);
    const shiftedR = shiftOneAxisSpanBounds(Math.min(r1, r2), Math.max(r1, r2), pivotIdx, delta);
    if (!shiftedR) return null;
    return `${sheetPart}${rowM1[1]}${shiftedR[0]}:${rowM2[1]}${shiftedR[1]}`;
  }
  return undefined;
}

function shiftSingleA1RangeSegment(
  seg: string,
  pivotIdx: number,
  delta: number,
  axis: "row" | "col",
  currentSheetLower?: string
): string | null {
  const bangIdx = findLastUnquotedBangIndex(seg);
  const sheetPart = bangIdx >= 0 ? seg.slice(0, bangIdx + 1) : "";
  if (sheetPart && currentSheetLower && normalizeSheetRefPrefixName(sheetPart) !== currentSheetLower) {
    return seg;
  }
  const rangePart = bangIdx >= 0 ? seg.slice(bangIdx + 1) : seg;
  const hasColon = rangePart.includes(":");
  const parts = rangePart.split(":");
  const wholeRes = shiftWholeAxisRangeSegment(sheetPart, parts, pivotIdx, delta, axis);
  if (wholeRes !== undefined) return wholeRes;
  const ep1 = parseEndpointWithLock(parts[0] ?? "");
  const ep2 = parseEndpointWithLock(parts[1] ?? parts[0] ?? "");
  if (!ep1 || !ep2) return seg;
  const [minR, maxR] = [Math.min(ep1.row, ep2.row), Math.max(ep1.row, ep2.row)];
  const [minC, maxC] = [Math.min(ep1.col, ep2.col), Math.max(ep1.col, ep2.col)];
  const shiftedR = axis === "row" ? shiftOneAxisSpanBounds(minR, maxR, pivotIdx, delta) : [minR, maxR];
  const shiftedC = axis === "col" ? shiftOneAxisSpanBounds(minC, maxC, pivotIdx, delta) : [minC, maxC];
  if (!shiftedR || !shiftedC) return null;
  const startStr = formatEndpointWithLock(shiftedR[0], shiftedC[0], ep1.colLock, ep1.rowLock);
  const endStr = formatEndpointWithLock(shiftedR[1], shiftedC[1], ep2.colLock, ep2.rowLock);
  if (!hasColon && shiftedR[0] === shiftedR[1] && shiftedC[0] === shiftedC[1]) {
    return `${sheetPart}${startStr}`;
  }
  return `${sheetPart}${startStr}:${endStr}`;
}

export function shiftA1RangeOrSqref(
  rawSqref: string,
  pivotIdx: number,
  delta: number,
  axis: "row" | "col",
  currentSheetName?: string
): string {
  const trimmed = rawSqref.trim();
  if (!trimmed || delta === 0) return rawSqref;
  const currentLower = currentSheetName?.trim().toLowerCase();
  const shiftedSegs: string[] = [];
  for (const seg of splitSqrefSegmentsPreservingQuotes(trimmed)) {
    if (!seg) continue;
    const nextSeg = shiftSingleA1RangeSegment(seg, pivotIdx, delta, axis, currentLower);
    if (nextSeg) shiftedSegs.push(nextSeg);
  }
  return shiftedSegs.join(" ");
}

function shiftConditionalAndSparklineObjects(
  runtime: NonNullable<EtWorksheetData["runtimeObjects"]>,
  sheetName: string,
  pivotIdx: number,
  delta: number,
  axis: "row" | "col"
): void {
  if (runtime.conditionalRules) {
    runtime.conditionalRules = runtime.conditionalRules
      .map((cond) => {
        const nextRange = shiftA1RangeOrSqref(cond.range, pivotIdx, delta, axis, sheetName);
        if (!nextRange) return null;
        const nextFormula = cond.formulaExpr?.startsWith("=")
          ? relocateFormulaForStructuralShift(cond.formulaExpr, pivotIdx, delta, axis, sheetName)
          : cond.formulaExpr;
        return { ...cond, range: nextRange, ...(nextFormula !== undefined ? { formulaExpr: nextFormula } : {}) };
      })
      .filter((cond): cond is NonNullable<typeof cond> => cond !== null);
  }
  if (runtime.pivotTables) {
    runtime.pivotTables = runtime.pivotTables.map((pt) => {
      const nextTarget = shiftA1RangeOrSqref(pt.targetRange, pivotIdx, delta, axis, sheetName) || pt.targetRange;
      const isSameSource = pt.sourceSheetName.trim().toLowerCase() === sheetName.trim().toLowerCase();
      const nextSrc = isSameSource ? (shiftA1RangeOrSqref(pt.sourceRange, pivotIdx, delta, axis) || pt.sourceRange) : pt.sourceRange;
      return { ...pt, targetRange: nextTarget, sourceRange: nextSrc };
    });
  }
  if (runtime.sparklines) {
    const shiftedSparkMap = shiftCoordKeyedRecord(runtime.sparklines, pivotIdx, delta, axis) ?? {};
    const validSparklines: typeof runtime.sparklines = {};
    for (const [hostCoord, sparkItem] of Object.entries(shiftedSparkMap)) {
      const nextSrc = shiftA1RangeOrSqref(sparkItem.sourceRange, pivotIdx, delta, axis, sheetName);
      if (nextSrc) validSparklines[hostCoord] = { ...sparkItem, sourceRange: nextSrc };
    }
    runtime.sparklines = validSparklines;
  }
}

function shiftSingleAnchorCoord(anchorCoord: string, pivotIdx: number, delta: number, axis: "row" | "col"): string {
  const pos = parseCellCoordString(anchorCoord);
  if (!pos || delta === 0) return anchorCoord;
  const removeCount = delta < 0 ? -delta : 0;
  if (axis === "row") {
    const nextRow = delta > 0
      ? (pos.row >= pivotIdx ? pos.row + delta : pos.row)
      : (pos.row >= pivotIdx + removeCount ? pos.row + delta : Math.min(pos.row, Math.max(1, pivotIdx)));
    return buildCellCoordString(Math.max(1, nextRow), pos.col);
  }
  const nextCol = delta > 0
    ? (pos.col >= pivotIdx ? pos.col + delta : pos.col)
    : (pos.col >= pivotIdx + removeCount ? pos.col + delta : Math.min(pos.col, Math.max(0, pivotIdx)));
  return buildCellCoordString(pos.row, Math.max(0, nextCol));
}

function shiftTablesGroupsAndAnchors(
  runtime: NonNullable<EtWorksheetData["runtimeObjects"]>,
  sheetName: string,
  pivotIdx: number,
  delta: number,
  axis: "row" | "col"
): void {
  if (runtime.tables) {
    runtime.tables = runtime.tables
      .map((tbl) => {
        const nextRange = shiftA1RangeOrSqref(tbl.range, pivotIdx, delta, axis, sheetName);
        return nextRange ? { ...tbl, range: nextRange } : null;
      })
      .filter((tbl): tbl is NonNullable<typeof tbl> => tbl !== null);
  }
  if (axis === "row" && runtime.groupedRowRanges) {
    runtime.groupedRowRanges = runtime.groupedRowRanges
      .map((grp) => {
        const shiftedBounds = shiftOneAxisSpanBounds(grp.startRow, grp.endRow, pivotIdx, delta);
        return shiftedBounds ? { ...grp, startRow: shiftedBounds[0], endRow: shiftedBounds[1] } : null;
      })
      .filter((grp): grp is NonNullable<typeof grp> => grp !== null);
  }
  if (runtime.slicers) {
    runtime.slicers = runtime.slicers.map((slicerItem) => ({
      ...slicerItem,
      anchorCoord: shiftSingleAnchorCoord(slicerItem.anchorCoord, pivotIdx, delta, axis)
    }));
  }
  if (runtime.floatingObjects) {
    runtime.floatingObjects = runtime.floatingObjects.map((objItem) => ({
      ...objItem,
      anchorCoord: shiftSingleAnchorCoord(objItem.anchorCoord, pivotIdx, delta, axis)
    }));
  }
}

function shiftRuntimeObjectsOnStructuralShift(
  sheet: EtWorksheetData,
  pivotIdx: number,
  delta: number,
  axis: "row" | "col"
): void {
  const runtime = sheet.runtimeObjects;
  if (!runtime) return;
  const relocateRuleFormula = (expr?: string): string | undefined =>
    expr && expr.startsWith("=") ? relocateFormulaForStructuralShift(expr, pivotIdx, delta, axis, sheet.sheetName) : expr;
  if (runtime.validationRules) {
    runtime.validationRules =
      shiftCoordKeyedRecord(runtime.validationRules, pivotIdx, delta, axis, (rule) => ({
        ...rule,
        ...(rule.formula1 !== undefined ? { formula1: relocateRuleFormula(rule.formula1) } : {}),
        ...(rule.formula2 !== undefined ? { formula2: relocateRuleFormula(rule.formula2) } : {})
      })) ?? {};
  }
  if (runtime.validationRanges) {
    runtime.validationRanges = runtime.validationRanges
      .map((entry) => {
        const nextSqref = shiftA1RangeOrSqref(entry.sqref, pivotIdx, delta, axis, sheet.sheetName);
        if (!nextSqref) return null;
        return {
          ...entry,
          sqref: nextSqref,
          rule: {
            ...entry.rule,
            ...(entry.rule.formula1 !== undefined ? { formula1: relocateRuleFormula(entry.rule.formula1) } : {}),
            ...(entry.rule.formula2 !== undefined ? { formula2: relocateRuleFormula(entry.rule.formula2) } : {})
          }
        };
      })
      .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
  }
  shiftConditionalAndSparklineObjects(runtime, sheet.sheetName, pivotIdx, delta, axis);
  shiftTablesGroupsAndAnchors(runtime, sheet.sheetName, pivotIdx, delta, axis);
}

function shiftCoordKeyedRecord<T>(
  sourceMap: Record<string, T> | undefined,
  pivotIdx: number,
  delta: number,
  axis: "row" | "col",
  transformVal?: (val: T) => T
): Record<string, T> | undefined {
  if (!sourceMap) return undefined;
  const removeCount = delta < 0 ? -delta : 0;
  const out: Record<string, T> = {};
  for (const [coordKey, val] of Object.entries(sourceMap)) {
    const pos = parseCellCoordString(coordKey);
    if (!pos) continue;
    const curIdx = axis === "row" ? pos.row : pos.col;
    if (delta < 0 && curIdx >= pivotIdx && curIdx < pivotIdx + removeCount) continue;
    const mapped = curIdx >= pivotIdx ? curIdx + delta : curIdx;
    if ((axis === "row" && mapped >= 1) || (axis === "col" && mapped >= 0)) {
      const nextCoord = axis === "row" ? buildCellCoordString(mapped, pos.col) : buildCellCoordString(pos.row, mapped);
      out[nextCoord] = transformVal ? transformVal(val) : val;
    }
  }
  return out;
}

function shiftIndexKeyedRecord<T>(
  sourceMap: Record<number, T> | undefined,
  pivotIdx: number,
  delta: number,
  minBound: number
): Record<number, T> | undefined {
  if (!sourceMap) return undefined;
  const removeCount = delta < 0 ? -delta : 0;
  const out: Record<number, T> = {};
  for (const [rawKey, val] of Object.entries(sourceMap)) {
    const curIdx = Number(rawKey);
    if (delta < 0 && curIdx >= pivotIdx && curIdx < pivotIdx + removeCount) continue;
    const mapped = curIdx >= pivotIdx ? curIdx + delta : curIdx;
    if (mapped >= minBound) out[mapped] = val;
  }
  return out;
}

function shiftSheetFreezeAndAuxiliaryRanges(
  sheet: EtWorksheetData,
  pivotIdx: number,
  delta: number,
  axis: "row" | "col"
): void {
  if (axis === "row" && sheet.frozenRows && sheet.frozenRows > 0 && pivotIdx <= sheet.frozenRows) {
    const removeCount = delta < 0 ? -delta : 0;
    const overlap = delta < 0 ? Math.max(0, Math.min(sheet.frozenRows, pivotIdx + removeCount - 1) - pivotIdx + 1) : 0;
    sheet.frozenRows = Math.max(0, sheet.frozenRows + (delta > 0 ? delta : -overlap));
    if (sheet.frozenRows === 0) sheet.freezeMode = sheet.frozenCols && sheet.frozenCols > 0 ? "firstCol" : "none";
  } else if (axis === "col" && sheet.frozenCols && sheet.frozenCols > 0 && pivotIdx < sheet.frozenCols) {
    const removeCount = delta < 0 ? -delta : 0;
    const overlap = delta < 0 ? Math.max(0, Math.min(sheet.frozenCols - 1, pivotIdx + removeCount - 1) - pivotIdx + 1) : 0;
    sheet.frozenCols = Math.max(0, sheet.frozenCols + (delta > 0 ? delta : -overlap));
    if (sheet.frozenCols === 0) sheet.freezeMode = sheet.frozenRows && sheet.frozenRows > 0 ? "topRow" : "none";
  }
  if (sheet.autoFilterRef) {
    const nextAf = shiftA1RangeOrSqref(sheet.autoFilterRef, pivotIdx, delta, axis, sheet.sheetName);
    sheet.autoFilterRef = nextAf || undefined;
  }
  if (sheet.chartConfig?.dataRange) {
    const rawDr = sheet.chartConfig.dataRange;
    const hasEq = rawDr.startsWith("=");
    const shifted = shiftA1RangeOrSqref(hasEq ? rawDr.slice(1) : rawDr, pivotIdx, delta, axis, sheet.sheetName);
    if (shifted) sheet.chartConfig.dataRange = hasEq ? `=${shifted}` : shifted;
  }
  if (sheet.printSetup?.printArea) {
    const nextArea = shiftA1RangeOrSqref(sheet.printSetup.printArea, pivotIdx, delta, axis, sheet.sheetName);
    sheet.printSetup.printArea = nextArea || undefined;
  }
  if (axis === "row" && sheet.printSetup?.printTitleRows) {
    const nextTitle = shiftA1RangeOrSqref(sheet.printSetup.printTitleRows, pivotIdx, delta, axis, sheet.sheetName);
    sheet.printSetup.printTitleRows = nextTitle || undefined;
  }
}

export function shiftSheetCellsMergesAndFormulas(
  sheet: EtWorksheetData,
  pivotIdx: number,
  delta: number,
  axis: "row" | "col",
  state?: EtSpreadsheetState
): void {
  if (delta === 0) return;
  sheet.cells =
    shiftCoordKeyedRecord(sheet.cells, pivotIdx, delta, axis, (val) =>
      relocateFormulaForStructuralShift(val, pivotIdx, delta, axis, sheet.sheetName)
    ) ?? {};
  sheet.styles = shiftCoordKeyedRecord(sheet.styles, pivotIdx, delta, axis) ?? {};
  sheet.externalFormulaCache = shiftCoordKeyedRecord(sheet.externalFormulaCache, pivotIdx, delta, axis);
  sheet.comments = shiftCoordKeyedRecord(sheet.comments, pivotIdx, delta, axis);
  sheet.hyperlinks = shiftCoordKeyedRecord(sheet.hyperlinks, pivotIdx, delta, axis, (href) => {
    if (!href.startsWith("#")) return href;
    const shiftedHref = shiftSingleA1RangeSegment(href.slice(1), pivotIdx, delta, axis, sheet.sheetName.trim().toLowerCase());
    return shiftedHref ? `#${shiftedHref}` : href;
  });
  if (axis === "row") {
    sheet.rowHeights = shiftIndexKeyedRecord(sheet.rowHeights, pivotIdx, delta, 1);
    sheet.hiddenRows = shiftIndexKeyedRecord(sheet.hiddenRows, pivotIdx, delta, 1);
    sheet.filterHiddenRows = shiftIndexKeyedRecord(sheet.filterHiddenRows, pivotIdx, delta, 1);
  } else {
    sheet.colWidths = shiftIndexKeyedRecord(sheet.colWidths, pivotIdx, delta, 0);
    sheet.hiddenCols = shiftIndexKeyedRecord(sheet.hiddenCols, pivotIdx, delta, 0);
    sheet.autoFilterHiddenByCol = shiftIndexKeyedRecord(sheet.autoFilterHiddenByCol, pivotIdx, delta, 0);
    sheet.autoFilterCustomByCol = shiftIndexKeyedRecord(sheet.autoFilterCustomByCol, pivotIdx, delta, 0);
  }
  shiftSheetFreezeAndAuxiliaryRanges(sheet, pivotIdx, delta, axis);
  shiftRuntimeObjectsOnStructuralShift(sheet, pivotIdx, delta, axis);
  relocateMergesOnStructuralShift(sheet, pivotIdx, delta, axis);
  if (state) {
    relocateWorkbookReferencesOnStructuralShift(state, sheet, pivotIdx, delta, axis);
  }
}

function relocateMergesOnStructuralShift(
  sheet: EtWorksheetData,
  pivotIdx: number,
  delta: number,
  axis: "row" | "col"
): void {
  if (!sheet.merges) return;
  const removeCount = delta < 0 ? -delta : 0;
  const nextMerges: Record<string, EtMergeSpan> = {};
  for (const [anchorCoord, span] of Object.entries(sheet.merges)) {
    const pos = parseCellCoordString(anchorCoord);
    if (!pos) continue;
    const startIdx = axis === "row" ? pos.row : pos.col;
    const origLen = axis === "row" ? span.rowSpan : span.colSpan;
    const endIdx = startIdx + origLen - 1;
    let nextStart = startIdx;
    let nextLen = origLen;
    if (delta > 0) {
      if (pivotIdx <= startIdx) nextStart = startIdx + delta;
      else if (pivotIdx <= endIdx) nextLen = origLen + delta;
    } else {
      const delEnd = pivotIdx + removeCount - 1;
      if (delEnd < startIdx) nextStart = startIdx + delta;
      else if (pivotIdx <= endIdx) {
        const overlap = Math.max(0, Math.min(endIdx, delEnd) - Math.max(startIdx, pivotIdx) + 1);
        nextLen = origLen - overlap;
        if (nextLen <= 0) continue;
        if (pivotIdx <= startIdx) nextStart = pivotIdx;
      }
    }
    const nextAnchor = axis === "row" ? buildCellCoordString(nextStart, pos.col) : buildCellCoordString(pos.row, nextStart);
    if (axis === "row" && nextLen === 1 && span.colSpan === 1) continue;
    if (axis === "col" && span.rowSpan === 1 && nextLen === 1) continue;
    nextMerges[nextAnchor] = axis === "row" ? { rowSpan: nextLen, colSpan: span.colSpan } : { rowSpan: span.rowSpan, colSpan: nextLen };
  }
  sheet.merges = nextMerges;
}

function isAutoDetectedSummaryRow(sheet: EtWorksheetData, rowIdx: number, maxUsedCol: number): boolean {
  const firstVal = (sheet.cells[buildCellCoordString(rowIdx, 0)] ?? "").trim();
  const hasSummaryKeyword = /合计|总计|汇总|平均|小计|total|average|subtotal/i.test(firstVal);
  let hasAnyNonEmpty = false;
  let hasFormula = false;
  let hasOnlySummaryFormulas = true;
  for (let j = 0; j <= maxUsedCol; j += 1) {
    const raw = (sheet.cells[buildCellCoordString(rowIdx, j)] ?? "").trim();
    if (!raw) continue;
    hasAnyNonEmpty = true;
    if (raw.startsWith("=")) {
      hasFormula = true;
      if (!/^=(?:SUM|SUBTOTAL|AVERAGE|ROUND\(AVERAGE)\s*\(/i.test(raw)) hasOnlySummaryFormulas = false;
    } else if (j > 0) {
      hasOnlySummaryFormulas = false;
    }
  }
  if (!hasAnyNonEmpty) return true;
  if (hasSummaryKeyword && hasFormula) return true;
  return hasFormula && hasOnlySummaryFormulas;
}

function detectSortRowAndColBounds(sheet: EtWorksheetData, rect: EtNormalizedRect): {
  startRow: number;
  endRow: number;
  minCol: number;
  maxCol: number;
} {
  let maxUsedCol = rect.maxCol;
  let maxUsedRow = 2;
  for (const coordKey of Object.keys(sheet.cells)) {
    const pos = parseCellCoordString(coordKey);
    if (pos && (sheet.cells[coordKey] ?? "").trim() !== "") {
      maxUsedCol = Math.max(maxUsedCol, pos.col);
      maxUsedRow = Math.max(maxUsedRow, pos.row);
    }
  }
  if (rect.maxRow > rect.minRow) {
    const expandCols = rect.minCol === rect.maxCol;
    return {
      startRow: rect.minRow,
      endRow: rect.maxRow,
      minCol: expandCols ? 0 : rect.minCol,
      maxCol: expandCols ? maxUsedCol : rect.maxCol
    };
  }
  let endRow = 2;
  for (let i = 2; i <= maxUsedRow; i += 1) {
    if (isAutoDetectedSummaryRow(sheet, i, maxUsedCol)) break;
    endRow = i;
  }
  return { startRow: 2, endRow: Math.max(2, endRow), minCol: 0, maxCol: maxUsedCol };
}

export function hasMergesOverlappingSortBounds(
  sheet: EtWorksheetData,
  bounds: { startRow: number; endRow: number; minCol: number; maxCol: number }
): boolean {
  for (const [anchor, span] of Object.entries(sheet.merges ?? {})) {
    const pos = parseCellCoordString(anchor);
    if (!pos) continue;
    const mMaxR = pos.row + span.rowSpan - 1;
    const mMaxC = pos.col + span.colSpan - 1;
    const rowOverlap = pos.row <= bounds.endRow && mMaxR >= bounds.startRow;
    const colOverlap = pos.col <= bounds.maxCol && mMaxC >= bounds.minCol;
    if (rowOverlap && colOverlap) {
      const isContainedSingleRowMerge = span.rowSpan === 1 && pos.col >= bounds.minCol && mMaxC <= bounds.maxCol;
      if (!isContainedSingleRowMerge) return true;
    }
  }
  return false;
}

export interface EtMultiColumnSortKey {
  colIndex: number;
  order: "asc" | "desc";
  mode?: "numeric" | "pinyin" | "stroke";
}

type EtValidationRuleSnapshot = NonNullable<EtWorksheetData["runtimeObjects"]>["validationRules"][string];

interface SortedRowSnapshot {
  origRow: number;
  keyDisp: string;
  isAllBlank: boolean;
  rowHeight?: number;
  isHiddenRow?: boolean;
  rowCells: Record<number, string | undefined>;
  rowExtCache: Record<number, string | undefined>;
  rowStyles: Record<number, EtCellStyle | undefined>;
  rowCmts: Record<number, string | undefined>;
  rowLinks: Record<number, string | undefined>;
  rowValidations: Record<number, EtValidationRuleSnapshot | undefined>;
  rowMerges: Record<number, EtMergeSpan | undefined>;
}

function shiftSortedRowFormula(rawFormula: string, origRow: number, destRow: number, currentSheetName: string): string {
  if (!rawFormula.startsWith("=") || origRow === destRow) return rawFormula;
  const curLower = currentSheetName.trim().toLowerCase();
  const isExternalPrefix = (prefix: string): boolean => Boolean(prefix && normalizeSheetRefPrefixName(prefix) !== curLower);
  return rewriteFormulaCellTokensSafely(
    rawFormula,
    (info) => {
      if (isExternalPrefix(info.sheetPrefix) || info.rowAbs === "$") {
        return `${info.colAbs}${info.colLetters}${info.rowAbs}${info.rowDigits}`;
      }
      const refRow = Number.parseInt(info.rowDigits, 10);
      if (refRow !== origRow) return `${info.colAbs}${info.colLetters}${info.rowAbs}${info.rowDigits}`;
      return `${info.colAbs}${info.colLetters}${destRow}`;
    },
    (sheetPrefix, leftRaw, rightRaw) => {
      if (isExternalPrefix(sheetPrefix)) return `${leftRaw}:${rightRaw}`;
      const ep1 = parseEndpointWithLock(leftRaw);
      const ep2 = parseEndpointWithLock(rightRaw);
      if (!ep1 || !ep2 || ep1.row !== origRow || ep2.row !== origRow) {
        return `${leftRaw}:${rightRaw}`;
      }
      if (ep1.rowLock || ep2.rowLock) {
        return `${leftRaw}:${rightRaw}`;
      }
      const nextL = formatEndpointWithLock(destRow, ep1.col, ep1.colLock, "");
      const nextR = formatEndpointWithLock(destRow, ep2.col, ep2.colLock, "");
      return `${nextL}:${nextR}`;
    }
  );
}

function syncSortedRowDimensionAndHidden(sheet: EtWorksheetData, destRow: number, snap: SortedRowSnapshot): void {
  if (snap.rowHeight !== undefined) {
    sheet.rowHeights = sheet.rowHeights ?? {};
    sheet.rowHeights[destRow] = snap.rowHeight;
  } else if (sheet.rowHeights) {
    delete sheet.rowHeights[destRow];
  }
  if (snap.isHiddenRow) {
    sheet.hiddenRows = sheet.hiddenRows ?? {};
    sheet.hiddenRows[destRow] = true;
  } else if (sheet.hiddenRows) {
    delete sheet.hiddenRows[destRow];
  }
}

function syncSortedCellAuxStores(
  sheet: EtWorksheetData,
  dstCoord: string,
  snap: SortedRowSnapshot,
  colIdx: number,
  rawVal: string | undefined
): void {
  if (sheet.externalFormulaCache) {
    const extCached = snap.rowExtCache[colIdx];
    if (extCached === undefined || !rawVal?.startsWith("=")) delete sheet.externalFormulaCache[dstCoord];
    else sheet.externalFormulaCache[dstCoord] = extCached;
  }
  if (sheet.comments) {
    if (snap.rowCmts[colIdx] === undefined) delete sheet.comments[dstCoord];
    else sheet.comments[dstCoord] = snap.rowCmts[colIdx]!;
  }
  if (sheet.hyperlinks) {
    if (snap.rowLinks[colIdx] === undefined) delete sheet.hyperlinks[dstCoord];
    else sheet.hyperlinks[dstCoord] = snap.rowLinks[colIdx]!;
  }
  const dvRules = sheet.runtimeObjects?.validationRules;
  if (dvRules) {
    if (snap.rowValidations[colIdx] === undefined) delete dvRules[dstCoord];
    else dvRules[dstCoord] = { ...snap.rowValidations[colIdx]! };
  }
  if (sheet.merges) {
    if (snap.rowMerges[colIdx] === undefined) delete sheet.merges[dstCoord];
    else sheet.merges[dstCoord] = { ...snap.rowMerges[colIdx]! };
  }
}

function writeSortedRowSnapshotsBackToSheet(
  sheet: EtWorksheetData,
  rowSnapshots: SortedRowSnapshot[],
  targetRowSlots: readonly number[],
  bounds: { minCol: number; maxCol: number }
): void {
  rowSnapshots.forEach((snap, idx) => {
    const destRow = targetRowSlots[idx] ?? snap.origRow;
    syncSortedRowDimensionAndHidden(sheet, destRow, snap);
    for (let j = bounds.minCol; j <= bounds.maxCol; j += 1) {
      const dstCoord = buildCellCoordString(destRow, j);
      const rawVal = snap.rowCells[j];
      if (rawVal === undefined) delete sheet.cells[dstCoord];
      else sheet.cells[dstCoord] = shiftSortedRowFormula(rawVal, snap.origRow, destRow, sheet.sheetName);
      if (snap.rowStyles[j] === undefined) delete sheet.styles[dstCoord];
      else sheet.styles[dstCoord] = snap.rowStyles[j]!;
      syncSortedCellAuxStores(sheet, dstCoord, snap, j, rawVal);
    }
  });
}

function captureSortableRowSnapshots(
  sheet: EtWorksheetData,
  rowNumbers: readonly number[],
  bounds: { minCol: number; maxCol: number },
  primaryCol: number,
  evalCellFn: (coord: string) => string
): SortedRowSnapshot[] {
  const dvRules = sheet.runtimeObjects?.validationRules;
  return rowNumbers.map((origRow) => {
    const rowCells: Record<number, string | undefined> = {};
    const rowExtCache: Record<number, string | undefined> = {};
    const rowStyles: Record<number, EtCellStyle | undefined> = {};
    const rowCmts: Record<number, string | undefined> = {};
    const rowLinks: Record<number, string | undefined> = {};
    const rowValidations: Record<number, EtValidationRuleSnapshot | undefined> = {};
    const rowMerges: Record<number, EtMergeSpan | undefined> = {};
    let hasNonEmpty = false;
    for (let j = bounds.minCol; j <= bounds.maxCol; j += 1) {
      const coord = buildCellCoordString(origRow, j);
      if ((sheet.cells[coord] ?? "").trim() !== "") hasNonEmpty = true;
      rowCells[j] = sheet.cells[coord];
      rowExtCache[j] = sheet.externalFormulaCache?.[coord];
      rowStyles[j] = sheet.styles[coord] ? { ...sheet.styles[coord] } : undefined;
      rowCmts[j] = sheet.comments?.[coord];
      rowLinks[j] = sheet.hyperlinks?.[coord];
      rowValidations[j] = dvRules?.[coord] ? { ...dvRules[coord] } : undefined;
      rowMerges[j] = sheet.merges?.[coord] ? { ...sheet.merges[coord] } : undefined;
    }
    const keyDisp = evalCellFn(buildCellCoordString(origRow, primaryCol));
    return {
      origRow,
      keyDisp,
      isAllBlank: !hasNonEmpty,
      rowHeight: sheet.rowHeights?.[origRow],
      isHiddenRow: Boolean(sheet.hiddenRows?.[origRow]),
      rowCells, rowExtCache, rowStyles, rowCmts, rowLinks, rowValidations, rowMerges
    };
  });
}

function collectSortableRowNumbers(sheet: EtWorksheetData, startRow: number, endRow: number): number[] {
  const hasColumnFilterRules = Object.values(sheet.autoFilterHiddenByCol ?? {}).some((vals) => vals.length > 0);
  const sortableRows: number[] = [];
  for (let rowNum = startRow; rowNum <= endRow; rowNum += 1) {
    if (hasColumnFilterRules || !sheet.filterHiddenRows?.[rowNum]) sortableRows.push(rowNum);
  }
  return sortableRows;
}

export function sortWorksheetRowsByMultiKeys(
  sheet: EtWorksheetData,
  rect: EtNormalizedRect,
  sortKeys: readonly EtMultiColumnSortKey[],
  evalCellFn: (coord: string) => string
): boolean {
  const bounds = detectSortRowAndColBounds(sheet, rect);
  if (hasMergesOverlappingSortBounds(sheet, bounds)) return false;
  if (bounds.endRow <= bounds.startRow || sortKeys.length === 0) return true;
  const sortableRows = collectSortableRowNumbers(sheet, bounds.startRow, bounds.endRow);
  if (sortableRows.length <= 1) return true;
  const rowSnapshots = captureSortableRowSnapshots(sheet, sortableRows, bounds, sortKeys[0].colIndex, evalCellFn);
  const dispCache = new Map<string, string>();
  const readCachedDisp = (rNum: number, cIdx: number): string => {
    const k = `${rNum}:${cIdx}`;
    const hit = dispCache.get(k);
    if (hit !== undefined) return hit;
    const val = evalCellFn(buildCellCoordString(rNum, cIdx));
    dispCache.set(k, val);
    return val;
  };
  rowSnapshots.sort((leftRow, rightRow) => {
    if (leftRow.isAllBlank !== rightRow.isAllBlank) return leftRow.isAllBlank ? 1 : -1;
    for (const keySpec of sortKeys) {
      const cmp = compareChineseStringsByMode(
        readCachedDisp(leftRow.origRow, keySpec.colIndex),
        readCachedDisp(rightRow.origRow, keySpec.colIndex),
        keySpec.mode ?? "numeric",
        keySpec.order !== "desc"
      );
      if (cmp !== 0) return cmp;
    }
    return leftRow.origRow - rightRow.origRow;
  });
  writeSortedRowSnapshotsBackToSheet(sheet, rowSnapshots, sortableRows, bounds);
  return true;
}

export function sortWorksheetRowsPreserveRecords(
  sheet: EtWorksheetData,
  rect: EtNormalizedRect,
  normCmd: string,
  evalCellFn: (coord: string) => string
): boolean {
  const isAsc = !normCmd.includes("desc");
  const mode = normCmd.includes("stroke") ? "stroke" : normCmd.includes("pinyin") ? "pinyin" : "numeric";
  return sortWorksheetRowsByMultiKeys(sheet, rect, [{ colIndex: rect.minCol, order: isAsc ? "asc" : "desc", mode }], evalCellFn);
}

function buildSortRuleRowControls(
  bounds: { minRow?: number; minCol: number; maxCol: number },
  sheet: EtWorksheetData,
  initialCol: number,
  allowNone: boolean
): { rowEl: HTMLElement; readRule: () => EtMultiColumnSortKey | null } {
  const rowEl = document.createElement("div");
  rowEl.style.cssText = "display:flex;align-items:center;gap:6px;font-size:12px;";
  const colSel = document.createElement("select");
  colSel.style.cssText = "flex:1;height:26px;border:1px solid #cbd5e1;border-radius:4px;";
  if (allowNone) colSel.appendChild(Object.assign(document.createElement("option"), { value: "-1", textContent: t("et.dialogs.noneOption") }));
  const headerRow = Math.max(1, bounds.minRow ?? 1);
  for (let j = bounds.minCol; j <= Math.max(bounds.maxCol, bounds.minCol + 3); j += 1) {
    const colHdr = sheet.cells[buildCellCoordString(headerRow, j)] || sheet.cells[buildCellCoordString(1, j)] || buildCellCoordString(1, j).replace(/\d+$/, "");
    colSel.appendChild(Object.assign(document.createElement("option"), { value: String(j), textContent: colHdr, selected: !allowNone && j === initialCol }));
  }
  const modeSel = document.createElement("select");
  modeSel.className = "et-sort-mode-select";
  modeSel.style.cssText = "width:96px;height:26px;border:1px solid #cbd5e1;border-radius:4px;";
  modeSel.append(
    Object.assign(document.createElement("option"), { value: "numeric", textContent: t("et.dialogs.sortModeNumeric") }),
    Object.assign(document.createElement("option"), { value: "pinyin", textContent: t("et.dialogs.sortModePinyin") }),
    Object.assign(document.createElement("option"), { value: "stroke", textContent: t("et.dialogs.sortModeStroke") })
  );
  const orderSel = document.createElement("select");
  orderSel.style.cssText = "width:86px;height:26px;border:1px solid #cbd5e1;border-radius:4px;";
  orderSel.append(
    Object.assign(document.createElement("option"), { value: "asc", textContent: t("et.dialogs.sortAsc") }),
    Object.assign(document.createElement("option"), { value: "desc", textContent: t("et.dialogs.sortDesc") })
  );
  rowEl.append(colSel, modeSel, orderSel);
  return {
    rowEl,
    readRule: () => {
      const cVal = Number.parseInt(colSel.value, 10);
      const chosenMode = modeSel.value === "stroke" ? "stroke" : modeSel.value === "pinyin" ? "pinyin" : "numeric";
      return cVal >= 0 ? { colIndex: cVal, order: orderSel.value === "desc" ? "desc" : "asc", mode: chosenMode } : null;
    }
  };
}

export function openCustomMultiSortDialog(
  sheet: EtWorksheetData,
  rect: EtNormalizedRect,
  onConfirmKeys: (keys: EtMultiColumnSortKey[]) => void
): void {
  if (typeof document === "undefined") return;
  document.getElementById("wo-et-custom-sort-modal")?.remove();
  const bounds = detectSortRowAndColBounds(sheet, rect);
  const backdrop = Object.assign(document.createElement("div"), { id: "wo-et-custom-sort-modal", className: "wo-modal-backdrop" });
  const dialog = Object.assign(document.createElement("div"), { className: "wo-modal-dialog" });
  dialog.style.cssText = "width:380px;padding:16px;display:flex;flex-direction:column;gap:10px;";
  const title = Object.assign(document.createElement("h4"), { textContent: t("et.dialogs.customSortTitle") });
  title.style.margin = "0";
  const primary = buildSortRuleRowControls(bounds, sheet, rect.minCol, false);
  const secondary = buildSortRuleRowControls(bounds, sheet, Math.min(bounds.maxCol, rect.minCol + 1), true);
  const tertiary = buildSortRuleRowControls(bounds, sheet, Math.min(bounds.maxCol, rect.minCol + 2), true);
  const footer = document.createElement("div");
  footer.style.cssText = "display:flex;justify-content:flex-end;gap:8px;margin-top:6px;";
  const cancelBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("et.common.cancel") });
  const okBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill active", textContent: t("et.common.ok") });
  cancelBtn.addEventListener("click", () => backdrop.remove());
  okBtn.addEventListener("click", () => {
    const keys = [primary.readRule(), secondary.readRule(), tertiary.readRule()].filter(
      (ruleKey): ruleKey is EtMultiColumnSortKey => ruleKey !== null
    );
    backdrop.remove();
    if (keys.length > 0) onConfirmKeys(keys);
  });
  footer.append(cancelBtn, okBtn);
  dialog.append(title, primary.rowEl, secondary.rowEl, tertiary.rowEl, footer);
  backdrop.appendChild(dialog);
  document.body.appendChild(backdrop);
}
