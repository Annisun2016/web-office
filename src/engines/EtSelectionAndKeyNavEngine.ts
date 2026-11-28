/**
 * 电子表格 (ET) 原版选区状态机、合并格不动点闭包、连续数据边缘导航、选区内循环与批量填充引擎
 */

import {
  buildCellCoordString,
  parseCellCoordString,
  shiftFormulaReferences
} from "./EtFormulaEvaluator";
import { normalizeEtCellInputCommit } from "./EtCellInputAndDateSystem";
import type {
  EtMergeSpan,
  EtNormalizedRect,
  EtSpreadsheetState,
  EtWorksheetData
} from "./EtSpreadsheetCanvas";

export type EtCommitMoveDirection =
  | "down"
  | "up"
  | "right"
  | "left"
  | "fillSelection"
  | "none";

const MAX_DYNAMIC_GRID_ROWS = 10000;
const MAX_DYNAMIC_GRID_COLS = 120;
const MAX_RENDERED_MERGE_ROW_SPAN = 500;

/** 对齐原版合并单元格矩形选区不动点闭包扩展 */
export function expandRectToMergeClosure(
  merges: Readonly<Record<string, EtMergeSpan>> | undefined,
  initialRect: EtNormalizedRect
): EtNormalizedRect {
  let { minRow, maxRow, minCol, maxCol } = initialRect;
  if (!merges) return { minRow, maxRow, minCol, maxCol };
  let changed = true;
  while (changed) {
    changed = false;
    for (const [anchorCoord, span] of Object.entries(merges)) {
      const pos = parseCellCoordString(anchorCoord);
      if (!pos) continue;
      const mMaxR = pos.row + span.rowSpan - 1;
      const mMaxC = pos.col + span.colSpan - 1;
      if (pos.row <= maxRow && mMaxR >= minRow && pos.col <= maxCol && mMaxC >= minCol) {
        if (pos.row < minRow) { minRow = pos.row; changed = true; }
        if (mMaxR > maxRow) { maxRow = mMaxR; changed = true; }
        if (pos.col < minCol) { minCol = pos.col; changed = true; }
        if (mMaxC > maxCol) { maxCol = mMaxC; changed = true; }
      }
    }
  }
  return { minRow, maxRow, minCol, maxCol };
}

export function findEnclosingMergeForCell(
  merges: Readonly<Record<string, EtMergeSpan>> | undefined,
  row: number,
  col: number
): { anchorCoord: string; minRow: number; maxRow: number; minCol: number; maxCol: number } | null {
  if (!merges) return null;
  for (const [anchorCoord, span] of Object.entries(merges)) {
    const pos = parseCellCoordString(anchorCoord);
    if (!pos) continue;
    const maxRow = pos.row + span.rowSpan - 1;
    const maxCol = pos.col + span.colSpan - 1;
    if (row >= pos.row && row <= maxRow && col >= pos.col && col <= maxCol) {
      return { anchorCoord, minRow: pos.row, maxRow, minCol: pos.col, maxCol };
    }
  }
  return null;
}

function stepSingleCellSkippingMergeAndHidden(
  sheet: EtWorksheetData,
  startRow: number,
  startCol: number,
  dRow: -1 | 0 | 1,
  dCol: -1 | 0 | 1,
  bounds: { rowCount: number; colCount: number }
): { row: number; col: number } {
  const curMerge = findEnclosingMergeForCell(sheet.merges, startRow, startCol);
  let nextRow = startRow + dRow;
  let nextCol = startCol + dCol;
  if (curMerge) {
    if (dRow > 0) nextRow = curMerge.maxRow + 1;
    else if (dRow < 0) nextRow = curMerge.minRow - 1;
    if (dCol > 0) nextCol = curMerge.maxCol + 1;
    else if (dCol < 0) nextCol = curMerge.minCol - 1;
  }
  while (dRow !== 0 && nextRow >= 1 && nextRow <= bounds.rowCount && (sheet.filterHiddenRows?.[nextRow] || sheet.hiddenRows?.[nextRow])) {
    nextRow += dRow;
  }
  while (dCol !== 0 && nextCol >= 0 && nextCol < bounds.colCount && sheet.hiddenCols?.[nextCol]) {
    nextCol += dCol;
  }
  if (nextRow < 1 || nextRow > bounds.rowCount || nextCol < 0 || nextCol >= bounds.colCount) {
    return curMerge ? { row: curMerge.minRow, col: curMerge.minCol } : { row: startRow, col: startCol };
  }
  const dstMerge = findEnclosingMergeForCell(sheet.merges, nextRow, nextCol);
  return dstMerge ? { row: dstMerge.minRow, col: dstMerge.minCol } : { row: nextRow, col: nextCol };
}

export function computeDynamicSheetGridBounds(sheet: EtWorksheetData): { rowCount: number; colCount: number } {
  let maxRow = 40;
  let maxCol = 15;
  for (const coordKey of Object.keys(sheet.cells)) {
    const pos = parseCellCoordString(coordKey);
    if (!pos) continue;
    if (pos.row + 5 > maxRow) maxRow = Math.min(MAX_DYNAMIC_GRID_ROWS, pos.row + 5);
    if (pos.col + 3 > maxCol) maxCol = Math.min(MAX_DYNAMIC_GRID_COLS, pos.col + 3);
  }
  for (const mergeAnchor of Object.keys(sheet.merges ?? {})) {
    const pos = parseCellCoordString(mergeAnchor);
    const span = sheet.merges?.[mergeAnchor];
    if (pos && span) {
      const safeRowSpan = Math.max(1, Math.min(MAX_RENDERED_MERGE_ROW_SPAN, span.rowSpan));
      const safeColSpan = Math.max(1, Math.min(MAX_DYNAMIC_GRID_COLS, span.colSpan));
      maxRow = Math.min(MAX_DYNAMIC_GRID_ROWS, Math.max(maxRow, pos.row + safeRowSpan + 2));
      maxCol = Math.min(MAX_DYNAMIC_GRID_COLS, Math.max(maxCol, pos.col + safeColSpan + 2));
    }
  }
  return { rowCount: maxRow, colCount: maxCol };
}

function isCellNonEmpty(sheet: EtWorksheetData, row: number, col: number): boolean {
  const enclosing = findEnclosingMergeForCell(sheet.merges, row, col);
  const effCoord = enclosing ? enclosing.anchorCoord : buildCellCoordString(row, col);
  return (sheet.cells[effCoord] ?? "").trim() !== "";
}

function collectVisibleAxisPositions(
  sheet: EtWorksheetData,
  startRow: number,
  startCol: number,
  dRow: -1 | 0 | 1,
  dCol: -1 | 0 | 1,
  bounds: { rowCount: number; colCount: number }
): Array<{ row: number; col: number }> {
  const startMerge = findEnclosingMergeForCell(sheet.merges, startRow, startCol);
  let scanR = startMerge && dRow !== 0 ? (dRow > 0 ? startMerge.maxRow + 1 : startMerge.minRow - 1) : startRow + dRow;
  let scanC = startMerge && dCol !== 0 ? (dCol > 0 ? startMerge.maxCol + 1 : startMerge.minCol - 1) : startCol + dCol;
  const list: Array<{ row: number; col: number }> = [];
  const seenAnchors = new Set<string>(startMerge ? [startMerge.anchorCoord] : []);
  while (scanR >= 1 && scanR <= bounds.rowCount && scanC >= 0 && scanC < bounds.colCount) {
    const isHidden = Boolean(sheet.filterHiddenRows?.[scanR] || sheet.hiddenRows?.[scanR] || sheet.hiddenCols?.[scanC]);
    if (!isHidden) {
      const mInfo = findEnclosingMergeForCell(sheet.merges, scanR, scanC);
      if (!mInfo) {
        list.push({ row: scanR, col: scanC });
      } else if (!seenAnchors.has(mInfo.anchorCoord)) {
        seenAnchors.add(mInfo.anchorCoord);
        list.push({ row: mInfo.minRow, col: mInfo.minCol });
      }
    }
    scanR += dRow;
    scanC += dCol;
  }
  return list;
}

export function jumpToDataEdgeAlongAxis(
  sheet: EtWorksheetData,
  startRow: number,
  startCol: number,
  dRow: -1 | 0 | 1,
  dCol: -1 | 0 | 1
): { row: number; col: number } {
  const bounds = computeDynamicSheetGridBounds(sheet);
  const startMerge = findEnclosingMergeForCell(sheet.merges, startRow, startCol);
  const fallback = startMerge ? { row: startMerge.minRow, col: startMerge.minCol } : { row: startRow, col: startCol };
  const candidates = collectVisibleAxisPositions(sheet, startRow, startCol, dRow, dCol, bounds);
  if (candidates.length === 0) return fallback;

  const curFilled = isCellNonEmpty(sheet, startRow, startCol);
  const nextFilled = isCellNonEmpty(sheet, candidates[0]!.row, candidates[0]!.col);
  if (curFilled && nextFilled) {
    let idx = 0;
    while (idx + 1 < candidates.length && isCellNonEmpty(sheet, candidates[idx + 1]!.row, candidates[idx + 1]!.col)) {
      idx += 1;
    }
    return candidates[idx]!;
  }
  for (const cand of candidates) {
    if (isCellNonEmpty(sheet, cand.row, cand.col)) return cand;
  }
  return candidates[candidates.length - 1]!;
}

export function computeContiguousDataRegion(
  sheet: EtWorksheetData,
  seedRow: number,
  seedCol: number
): EtNormalizedRect {
  const bounds = computeDynamicSheetGridBounds(sheet);
  let minRow = seedRow;
  let maxRow = seedRow;
  let minCol = seedCol;
  let maxCol = seedCol;
  if (!isCellNonEmpty(sheet, seedRow, seedCol)) {
    return expandRectToMergeClosure(sheet.merges, { minRow, maxRow, minCol, maxCol });
  }
  let expanded = true;
  while (expanded) {
    expanded = false;
    for (let j = minCol; j <= maxCol; j += 1) {
      if (minRow > 1 && isCellNonEmpty(sheet, minRow - 1, j)) { minRow -= 1; expanded = true; }
      if (maxRow < bounds.rowCount && isCellNonEmpty(sheet, maxRow + 1, j)) { maxRow += 1; expanded = true; }
    }
    for (let i = minRow; i <= maxRow; i += 1) {
      if (minCol > 0 && isCellNonEmpty(sheet, i, minCol - 1)) { minCol -= 1; expanded = true; }
      if (maxCol < bounds.colCount - 1 && isCellNonEmpty(sheet, i, maxCol + 1)) { maxCol += 1; expanded = true; }
    }
  }
  return expandRectToMergeClosure(sheet.merges, { minRow, maxRow, minCol, maxCol });
}

function resolveSheetLastUsedCellCoord(sheet: EtWorksheetData): string {
  let maxRow = 1;
  let maxCol = 0;
  for (const [coord, rawVal] of Object.entries(sheet.cells)) {
    if (!rawVal) continue;
    const pos = parseCellCoordString(coord);
    if (!pos) continue;
    if (pos.row > maxRow) maxRow = pos.row;
    if (pos.col > maxCol) maxCol = pos.col;
  }
  return buildCellCoordString(maxRow, maxCol);
}

const PAGE_SCROLL_ROW_STEP = 20;

function tryHandleHomeEndNavigation(
  ev: KeyboardEvent,
  state: EtSpreadsheetState,
  sheet: EtWorksheetData
): boolean {
  if (ev.altKey || !["Home", "End", "PageUp", "PageDown"].includes(ev.key)) return false;
  const isMod = ev.ctrlKey || ev.metaKey;
  const baseCoord = ev.shiftKey ? (state.selectionEndCoord || state.selectedCoord) : state.selectedCoord;
  const basePos = parseCellCoordString(baseCoord) ?? { row: 1, col: 0 };
  const bounds = computeDynamicSheetGridBounds(sheet);
  let targetCoord: string | null = null;
  if (ev.key === "Home") {
    targetCoord = isMod ? "A1" : buildCellCoordString(basePos.row, 0);
  } else if (ev.key === "End" && isMod) {
    targetCoord = resolveSheetLastUsedCellCoord(sheet);
  } else if (ev.key === "PageUp" && !isMod) {
    targetCoord = buildCellCoordString(Math.max(1, basePos.row - PAGE_SCROLL_ROW_STEP), basePos.col);
  } else if (ev.key === "PageDown" && !isMod) {
    targetCoord = buildCellCoordString(Math.min(bounds.rowCount, basePos.row + PAGE_SCROLL_ROW_STEP), basePos.col);
  }
  if (!targetCoord) return false;
  ev.preventDefault();
  if (ev.shiftKey) {
    state.selectionAnchorCoord = state.selectionAnchorCoord || state.selectedCoord;
    state.selectionEndCoord = targetCoord;
  } else {
    state.extraSelectionRects = undefined;
    state.selectedCoord = targetCoord;
    state.selectionAnchorCoord = targetCoord;
    state.selectionEndCoord = targetCoord;
  }
  return true;
}

export function handleGridArrowAndSelectionKeys(
  ev: KeyboardEvent,
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  rect: EtNormalizedRect
): boolean {
  const isMod = ev.ctrlKey || ev.metaKey;
  const isSpaceKey = ev.key === " " || ev.key === "\u3000" || ev.code === "Space";
  if (isSpaceKey && (ev.shiftKey || isMod)) {
    ev.preventDefault();
    const bounds = computeDynamicSheetGridBounds(sheet);
    const activePos = parseCellCoordString(state.selectedCoord) ?? { row: 1, col: 0 };
    if (ev.shiftKey && !isMod) {
      state.selectionAnchorCoord = buildCellCoordString(activePos.row, 0);
      state.selectionEndCoord = buildCellCoordString(activePos.row, bounds.colCount - 1);
    } else if (isMod && !ev.shiftKey) {
      state.selectionAnchorCoord = buildCellCoordString(1, activePos.col);
      state.selectionEndCoord = buildCellCoordString(bounds.rowCount, activePos.col);
    } else {
      state.selectionAnchorCoord = "A1";
      state.selectionEndCoord = buildCellCoordString(bounds.rowCount, bounds.colCount - 1);
    }
    return true;
  }
  if (isMod && !ev.altKey && !ev.shiftKey && ev.key.toLowerCase() === "a") {
    ev.preventDefault();
    const bounds = computeDynamicSheetGridBounds(sheet);
    const activePos = parseCellCoordString(state.selectedCoord) ?? { row: 1, col: 0 };
    const region = computeContiguousDataRegion(sheet, activePos.row, activePos.col);
    const isMultiRegion = region.maxRow > region.minRow || region.maxCol > region.minCol;
    const isAlreadyRegion =
      rect.minRow === region.minRow && rect.maxRow === region.maxRow && rect.minCol === region.minCol && rect.maxCol === region.maxCol;
    if (isMultiRegion && !isAlreadyRegion) {
      state.selectionAnchorCoord = buildCellCoordString(region.minRow, region.minCol);
      state.selectionEndCoord = buildCellCoordString(region.maxRow, region.maxCol);
    } else {
      state.selectionAnchorCoord = "A1";
      state.selectionEndCoord = buildCellCoordString(bounds.rowCount, bounds.colCount - 1);
    }
    return true;
  }
  if (tryHandleHomeEndNavigation(ev, state, sheet)) return true;
  return handleArrowOrCycleNavigation(ev, state, sheet, rect);
}

function handleArrowOrCycleNavigation(
  ev: KeyboardEvent,
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  rect: EtNormalizedRect
): boolean {
  const isMod = ev.ctrlKey || ev.metaKey;
  const bounds = computeDynamicSheetGridBounds(sheet);
  const arrowMap: Record<string, readonly [-1 | 0 | 1, -1 | 0 | 1]> = {
    ArrowUp: [-1, 0],
    ArrowDown: [1, 0],
    ArrowLeft: [0, -1],
    ArrowRight: [0, 1]
  };
  if (arrowMap[ev.key]) {
    ev.preventDefault();
    const [dRow, dCol] = arrowMap[ev.key];
    const baseCoord = ev.shiftKey ? (state.selectionEndCoord || state.selectedCoord) : state.selectedCoord;
    const basePos = parseCellCoordString(baseCoord) ?? { row: 1, col: 0 };
    const targetPos = isMod
      ? jumpToDataEdgeAlongAxis(sheet, basePos.row, basePos.col, dRow, dCol)
      : stepSingleCellSkippingMergeAndHidden(sheet, basePos.row, basePos.col, dRow, dCol, bounds);
    const nextCoord = buildCellCoordString(targetPos.row, targetPos.col);
    if (ev.shiftKey) {
      state.selectionAnchorCoord = state.selectionAnchorCoord ?? state.selectedCoord;
      state.selectionEndCoord = nextCoord;
    } else {
      state.selectedCoord = nextCoord;
      state.selectionAnchorCoord = nextCoord;
      state.selectionEndCoord = nextCoord;
    }
    return true;
  }
  if (ev.key === "Enter" || ev.key === "Tab") {
    ev.preventDefault();
    const dir: EtCommitMoveDirection =
      ev.key === "Enter" ? (ev.shiftKey ? "up" : "down") : (ev.shiftKey ? "left" : "right");
    moveActiveCellWithinOrOutsideSelection(state, rect, dir, bounds, sheet);
    return true;
  }
  return false;
}

function stepOnceWithinMultiCellRect(
  curPos: { row: number; col: number },
  rect: EtNormalizedRect,
  dir: EtCommitMoveDirection
): { row: number; col: number } {
  let nextR = curPos.row;
  let nextC = curPos.col;
  if (dir === "down") {
    nextR += 1;
    if (nextR > rect.maxRow) { nextR = rect.minRow; nextC = nextC + 1 > rect.maxCol ? rect.minCol : nextC + 1; }
  } else if (dir === "up") {
    nextR -= 1;
    if (nextR < rect.minRow) { nextR = rect.maxRow; nextC = nextC - 1 < rect.minCol ? rect.maxCol : nextC - 1; }
  } else if (dir === "right") {
    nextC += 1;
    if (nextC > rect.maxCol) { nextC = rect.minCol; nextR = nextR + 1 > rect.maxRow ? rect.minRow : nextR + 1; }
  } else if (dir === "left") {
    nextC -= 1;
    if (nextC < rect.minCol) { nextC = rect.maxCol; nextR = nextR - 1 < rect.minRow ? rect.maxRow : nextR - 1; }
  }
  return { row: nextR, col: nextC };
}

function advanceWithinMultiCellRect(
  curPos: { row: number; col: number },
  rect: EtNormalizedRect,
  dir: EtCommitMoveDirection,
  sheet?: EtWorksheetData
): { row: number; col: number } {
  if (!sheet) return stepOnceWithinMultiCellRect(curPos, rect, dir);
  const originMerge = findEnclosingMergeForCell(sheet.merges, curPos.row, curPos.col);
  const maxSteps = (rect.maxRow - rect.minRow + 1) * (rect.maxCol - rect.minCol + 1);
  let probe = curPos;
  for (let step = 0; step < maxSteps; step += 1) {
    probe = stepOnceWithinMultiCellRect(probe, rect, dir);
    if (sheet.filterHiddenRows?.[probe.row] || sheet.hiddenRows?.[probe.row] || sheet.hiddenCols?.[probe.col]) continue;
    const hitMerge = findEnclosingMergeForCell(sheet.merges, probe.row, probe.col);
    if (!hitMerge) return probe;
    const isAnchorCell = probe.row === hitMerge.minRow && probe.col === hitMerge.minCol;
    if (isAnchorCell && (!originMerge || hitMerge.anchorCoord !== originMerge.anchorCoord || step === maxSteps - 1)) {
      return probe;
    }
  }
  return originMerge ? { row: originMerge.minRow, col: originMerge.minCol } : curPos;
}

export function moveActiveCellWithinOrOutsideSelection(
  state: EtSpreadsheetState,
  rect: EtNormalizedRect,
  dir: EtCommitMoveDirection,
  bounds: { rowCount: number; colCount: number },
  sheet?: EtWorksheetData
): void {
  if (dir === "none" || dir === "fillSelection") return;
  const curPos = parseCellCoordString(state.selectedCoord) ?? { row: 1, col: 0 };
  const activeMerge = sheet ? findEnclosingMergeForCell(sheet.merges, curPos.row, curPos.col) : null;
  const isSingleMergedSelection = Boolean(
    activeMerge &&
    activeMerge.minRow === rect.minRow && activeMerge.maxRow === rect.maxRow &&
    activeMerge.minCol === rect.minCol && activeMerge.maxCol === rect.maxCol
  );
  if (!isSingleMergedSelection && (rect.maxRow > rect.minRow || rect.maxCol > rect.minCol)) {
    const wrapped = advanceWithinMultiCellRect(curPos, rect, dir, sheet);
    state.selectedCoord = buildCellCoordString(wrapped.row, wrapped.col);
    state.selectionAnchorCoord = buildCellCoordString(rect.minRow, rect.minCol);
    state.selectionEndCoord = buildCellCoordString(rect.maxRow, rect.maxCol);
    return;
  }
  const dRow: -1 | 0 | 1 = dir === "down" ? 1 : dir === "up" ? -1 : 0;
  const dCol: -1 | 0 | 1 = dir === "right" ? 1 : dir === "left" ? -1 : 0;
  const nextPos = sheet
    ? stepSingleCellSkippingMergeAndHidden(sheet, curPos.row, curPos.col, dRow, dCol, bounds)
    : { row: Math.max(1, Math.min(bounds.rowCount, curPos.row + dRow)), col: Math.max(0, Math.min(bounds.colCount - 1, curPos.col + dCol)) };
  const stepped = buildCellCoordString(nextPos.row, nextPos.col);
  state.selectedCoord = stepped;
  state.selectionAnchorCoord = stepped;
  state.selectionEndCoord = stepped;
}

export function applyBatchCommitOrSingleCellInput(
  sheet: EtWorksheetData,
  _state: EtSpreadsheetState,
  rect: EtNormalizedRect,
  editedCoord: string,
  rawInput: string,
  moveDir: EtCommitMoveDirection
): void {
  const basePos = parseCellCoordString(editedCoord) ?? { row: 1, col: 0 };
  if (moveDir === "fillSelection" && (rect.maxRow > rect.minRow || rect.maxCol > rect.minCol)) {
    for (let i = rect.minRow; i <= rect.maxRow; i += 1) {
      if (sheet.filterHiddenRows?.[i] || sheet.hiddenRows?.[i]) continue;
      for (let j = rect.minCol; j <= rect.maxCol; j += 1) {
        if (sheet.hiddenCols?.[j]) continue;
        const dstCoord = buildCellCoordString(i, j);
        const shiftedExpr = shiftFormulaReferences(rawInput, i - basePos.row, j - basePos.col);
        const normRes = normalizeEtCellInputCommit(shiftedExpr, sheet.styles[dstCoord]);
        if (normRes.storedValue === "") delete sheet.cells[dstCoord];
        else sheet.cells[dstCoord] = normRes.storedValue;
        if (sheet.externalFormulaCache) delete sheet.externalFormulaCache[dstCoord];
        if (normRes.stylePatch) sheet.styles[dstCoord] = { ...(sheet.styles[dstCoord] ?? {}), ...normRes.stylePatch };
      }
    }
    return;
  }
  const normSingle = normalizeEtCellInputCommit(rawInput, sheet.styles[editedCoord]);
  if (normSingle.storedValue === "") delete sheet.cells[editedCoord];
  else sheet.cells[editedCoord] = normSingle.storedValue;
  if (sheet.externalFormulaCache) delete sheet.externalFormulaCache[editedCoord];
  if (normSingle.stylePatch) {
    sheet.styles[editedCoord] = { ...(sheet.styles[editedCoord] ?? {}), ...normSingle.stylePatch };
  }
}

export function executeManualRowColHideCommand(
  sheet: EtWorksheetData,
  rect: EtNormalizedRect,
  normCmd: string
): boolean {
  if (normCmd === "hiderow" || normCmd === "hiderows") {
    sheet.hiddenRows = sheet.hiddenRows ?? {};
    for (let i = rect.minRow; i <= rect.maxRow; i += 1) sheet.hiddenRows[i] = true;
    return true;
  }
  if (normCmd === "unhiderow" || normCmd === "unhiderows") {
    if (sheet.hiddenRows) {
      for (let i = Math.max(1, rect.minRow - 1); i <= rect.maxRow + 1; i += 1) delete sheet.hiddenRows[i];
    }
    return true;
  }
  if (normCmd === "hidecolumn" || normCmd === "hidecolumns" || normCmd === "hidecol") {
    sheet.hiddenCols = sheet.hiddenCols ?? {};
    for (let j = rect.minCol; j <= rect.maxCol; j += 1) sheet.hiddenCols[j] = true;
    return true;
  }
  if (normCmd === "unhidecolumn" || normCmd === "unhidecolumns" || normCmd === "unhidecol") {
    if (sheet.hiddenCols) {
      for (let j = Math.max(0, rect.minCol - 1); j <= rect.maxCol + 1; j += 1) delete sheet.hiddenCols[j];
    }
    return true;
  }
  return false;
}
