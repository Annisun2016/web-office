/**
 * 电子表格 (ET) 原生快捷键矩阵引擎
 * 对齐原版 etcommon.kuip 与 shell_bundle.json：
 * 词法级 F4 绝对引用循环（跳过函数名/表名/字符串并保持光标）、网格态 F4 重复上一步、
 * Alt+= 多格与筛选态 SUBTOTAL(9)、Ctrl+;/: 序列号写入、Ctrl+Shift+V/Ctrl+Alt+V/Ctrl+E/Alt+;/F5/Shift+F3/Ctrl+2..5
 */

import { ymdToExcelSerial1900 } from "./EtCellInputAndDateSystem";
import {
  buildCellCoordString,
  evaluateFormulaCellWithAst,
  hasIdentifierLeftBoundary,
  normalizeWholeRowColOrCellRange,
  parseCellCoordString,
  shiftFormulaReferences
} from "./EtFormulaEvaluator";
import {
  getNormalizedSelectionRect,
  type EtSpreadsheetState,
  type EtWorksheetData
} from "./EtSpreadsheetCanvas";

export interface IEtShortcutHostCallbacks {
  onTriggerCommand: (cmdId: string, payload?: string) => void;
  onRefreshCanvas: () => void;
  onBeforeMutate?: () => void;
  onAfterMutate?: () => void;
  onOpenMacroEditor?: () => void;
  onCreateNewSheet?: () => void;
}

export const OFFICIAL_ET_BUNDLE_SHORTCUTS: ReadonlyArray<{ readonly cmd: string; readonly key: string }> = [
  { cmd: "Help", key: "F1" },
  { cmd: "TabButtonNewBlankFile", key: "Ctrl+N" },
  { cmd: "rRunMacro", key: "Alt+F8" },
  { cmd: "rVisualBasicEditor", key: "Alt+F11" },
  { cmd: "rFormatPainter", key: "Ctrl+Shift+C" },
  { cmd: "PasteValues", key: "Ctrl+Shift+V" },
  { cmd: "PasteSpecial", key: "Ctrl+Alt+V" },
  { cmd: "FlashFill", key: "Ctrl+E" },
  { cmd: "SelectVisibleCells", key: "Alt+;" },
  { cmd: "GoTo", key: "F5" },
  { cmd: "InsertFunction", key: "Shift+F3" },
  { cmd: "sp_AutoSum_01", key: "Ctrl+Shift+T" },
  { cmd: "FillDown", key: "Ctrl+D" },
  { cmd: "FillRight", key: "Ctrl+R" },
  { cmd: "EditActiveCell", key: "F2" },
  { cmd: "ToggleAbsoluteRef", key: "F4" },
  { cmd: "AutoSum", key: "Alt+=" },
  { cmd: "AutoFilter", key: "Ctrl+Shift+L" },
  { cmd: "InsertCurrentDate", key: "Ctrl+;" },
  { cmd: "InsertCurrentTime", key: "Ctrl+Shift+;" },
  { cmd: "FormatCells", key: "Ctrl+1" },
  { cmd: "Bold", key: "Ctrl+B" },
  { cmd: "Bold", key: "Ctrl+2" },
  { cmd: "Italic", key: "Ctrl+I" },
  { cmd: "Italic", key: "Ctrl+3" },
  { cmd: "Underline", key: "Ctrl+U" },
  { cmd: "Underline", key: "Ctrl+4" },
  { cmd: "Strikethrough", key: "Ctrl+5" },
  { cmd: "OutsideBorders", key: "Ctrl+7" },
  { cmd: "HideRow", key: "Ctrl+9" },
  { cmd: "HideColumn", key: "Ctrl+0" },
  { cmd: "Hyperlink", key: "Ctrl+K" },
  { cmd: "Delete", key: "Ctrl+-" },
  { cmd: "InsertCellDown", key: "Ctrl+Shift+=" },
  { cmd: "CopyValueAbove", key: "Ctrl+Shift+'" },
  { cmd: "InsertComment", key: "Shift+F2" },
  { cmd: "ToggleShowFormulas", key: "Ctrl+`" }
];

let lastRepeatableCommand: { cmdId: string; payload?: string } | null = null;

export function recordEtRepeatableAction(cmdId: string, payload?: string): void {
  const norm = cmdId.trim().toLowerCase();
  if (!norm || norm === "undo" || norm === "redo" || norm === "copy" || norm === "goto" || norm === "find") return;
  lastRepeatableCommand = { cmdId, payload };
}

interface ScannedRefAtom {
  start: number;
  end: number;
  raw: string;
  kind: "cell" | "colOnly" | "rowOnly";
  pairGroupId: number;
}

const F4_LEX_REGEX =
  /("(?:""|[^"])*")|('(?:''|[^'])*'(?::(?:'(?:''|[^'])*'|[A-Za-z0-9_.\u4e00-\u9fff]+))?\s*!)|([A-Za-z0-9_.\u4e00-\u9fff]+(?::(?:'(?:''|[^'])*'|[A-Za-z0-9_.\u4e00-\u9fff]+))?\s*!)|(\$?[A-Za-z]{1,3}\$?\d+:\$?[A-Za-z]{1,3}\$?\d+|\$?[A-Za-z]{1,3}:\$?[A-Za-z]{1,3}|\$?\d+:\$?\d+)(?![A-Za-z0-9_$.\u4e00-\u9fff!(:])|(\$?[A-Za-z]{1,3}\$?\d+)(?![A-Za-z0-9_$.\u4e00-\u9fff!(]|:(?![A-Za-z_][A-Za-z0-9_.]*\s*\(|\s*\())/g;

function isValidCellAtomText(atom: string): boolean {
  const clean = atom.replace(/\$/g, "");
  return parseCellCoordString(clean) !== null;
}

function scanFormulaReferenceAtoms(formulaText: string): ScannedRefAtom[] {
  const atoms: ScannedRefAtom[] = [];
  let groupIdSeq = 1;
  let lastSheetEnd = -1;
  for (const match of formulaText.matchAll(F4_LEX_REGEX)) {
    const idx = match.index ?? 0;
    if (match[1]) continue;
    if (match[2] || match[3]) {
      lastSheetEnd = idx + match[0].length;
      continue;
    }
    const isAfterSheetBang = idx === lastSheetEnd;
    if (match[4]) {
      const rangeStr = match[4];
      const afterPos = idx + rangeStr.length;
      if (formulaText[afterPos] === "(") continue;
      if (!isAfterSheetBang && hasIdentifierLeftBoundary(formulaText, idx, rangeStr[0] ?? "")) continue;
      const colonOff = rangeStr.indexOf(":");
      const leftStr = rangeStr.slice(0, colonOff);
      const rightStr = rangeStr.slice(colonOff + 1);
      if (!normalizeWholeRowColOrCellRange(leftStr, rightStr)) continue;
      const gid = groupIdSeq++;
      const kind: ScannedRefAtom["kind"] = /^\$?[A-Za-z]{1,3}$/.test(leftStr) ? "colOnly" : /^\$?\d+$/.test(leftStr) ? "rowOnly" : "cell";
      atoms.push({ start: idx, end: idx + colonOff, raw: leftStr, kind, pairGroupId: gid });
      atoms.push({ start: idx + colonOff + 1, end: afterPos, raw: rightStr, kind, pairGroupId: gid });
      continue;
    }
    if (match[5] && isValidCellAtomText(match[5])) {
      if (!isAfterSheetBang && hasIdentifierLeftBoundary(formulaText, idx, match[5][0] ?? "")) continue;
      atoms.push({ start: idx, end: idx + match[5].length, raw: match[5], kind: "cell", pairGroupId: 0 });
    }
  }
  return atoms;
}

function cycleSingleRefAtomText(atom: ScannedRefAtom): string {
  if (atom.kind === "colOnly") {
    const hasLock = atom.raw.startsWith("$");
    const letters = atom.raw.replace(/\$/g, "").toUpperCase();
    return hasLock ? letters : `$${letters}`;
  }
  if (atom.kind === "rowOnly") {
    const hasLock = atom.raw.startsWith("$");
    const digits = atom.raw.replace(/\$/g, "");
    return hasLock ? digits : `$${digits}`;
  }
  const parsed = atom.raw.match(/^(\$?)([A-Za-z]+)(\$?)(\d+)$/);
  if (!parsed) return atom.raw;
  const [, colDollar, colLetters, rowDollar, rowDigits] = parsed;
  const upperCol = colLetters.toUpperCase();
  if (!colDollar && !rowDollar) return `$${upperCol}$${rowDigits}`;
  if (colDollar && rowDollar) return `${upperCol}$${rowDigits}`;
  if (!colDollar && rowDollar) return `$${upperCol}${rowDigits}`;
  return `${upperCol}${rowDigits}`;
}

function pickTargetAtomsForCursor(atoms: ScannedRefAtom[], formulaText: string, selStart?: number, selEnd?: number): Set<ScannedRefAtom> {
  if (atoms.length === 0) return new Set();
  if (selStart === undefined) return new Set(atoms);
  const endPos = selEnd ?? selStart;
  if (endPos > selStart) {
    const hitRange = atoms.filter((item) => item.end > selStart && item.start < endPos);
    if (hitRange.length > 0) return new Set(hitRange);
  }
  for (let i = 0; i + 1 < atoms.length; i += 1) {
    const left = atoms[i];
    const right = atoms[i + 1];
    if (left.pairGroupId > 0 && left.pairGroupId === right.pairGroupId && formulaText[left.end] === ":") {
      if (selStart === left.end || selStart === right.start) return new Set([left, right]);
    }
  }
  const directHit = atoms.find((item) => selStart >= item.start && selStart <= item.end);
  if (directHit) {
    if ((directHit.kind === "colOnly" || directHit.kind === "rowOnly") && directHit.pairGroupId > 0) {
      return new Set(atoms.filter((item) => item.pairGroupId === directHit.pairGroupId));
    }
    return new Set([directHit]);
  }
  const beforeList = atoms.filter((item) => item.end <= selStart);
  const fallback = beforeList[beforeList.length - 1] ?? atoms[atoms.length - 1];
  if (fallback.pairGroupId > 0) return new Set(atoms.filter((item) => item.pairGroupId === fallback.pairGroupId));
  return new Set([fallback]);
}

export interface FormulaRefLockCycleResult {
  text: string;
  selectionStart: number;
  selectionEnd: number;
}

export function cycleFormulaReferenceLockWithSelection(
  formulaText: string,
  selStart?: number,
  selEnd?: number
): FormulaRefLockCycleResult {
  const initStart = selStart ?? formulaText.length;
  const initEnd = selEnd ?? initStart;
  if (!formulaText.startsWith("=")) {
    return { text: formulaText, selectionStart: initStart, selectionEnd: initEnd };
  }
  const atoms = scanFormulaReferenceAtoms(formulaText);
  const targets = pickTargetAtomsForCursor(atoms, formulaText, selStart, selEnd);
  if (targets.size === 0) {
    return { text: formulaText, selectionStart: initStart, selectionEnd: initEnd };
  }
  let out = "";
  let cursor = 0;
  let nextStart = initStart;
  let nextEnd = initEnd;
  for (const atom of atoms) {
    out += formulaText.slice(cursor, atom.start);
    const nextRaw = targets.has(atom) ? cycleSingleRefAtomText(atom) : atom.raw;
    const lenDiff = nextRaw.length - atom.raw.length;
    if (lenDiff !== 0) {
      if (initStart > atom.start) nextStart = initStart >= atom.end ? nextStart + lenDiff : atom.start + nextRaw.length;
      if (initEnd >= atom.start) nextEnd = initEnd >= atom.end ? nextEnd + lenDiff : atom.start + nextRaw.length;
    }
    out += nextRaw;
    cursor = atom.end;
  }
  out += formulaText.slice(cursor);
  return {
    text: out,
    selectionStart: Math.max(0, Math.min(out.length, nextStart)),
    selectionEnd: Math.max(0, Math.min(out.length, Math.max(nextStart, nextEnd)))
  };
}

/** 循环切换公式中的单元格引用锁定状态：A1 -> $A$1 -> A$1 -> $A1 -> A1 */
export function cycleFormulaReferenceLock(formulaText: string, cursorOffset?: number): string {
  return cycleFormulaReferenceLockWithSelection(formulaText, cursorOffset, cursorOffset).text;
}

function isRowVisible(sheet: EtWorksheetData, rowNum: number): boolean {
  return !sheet.filterHiddenRows?.[rowNum] && !sheet.hiddenRows?.[rowNum];
}

function assignShiftedFillCell(
  sheet: EtWorksheetData,
  srcCoord: string,
  dstCoord: string,
  rowDelta: number,
  colDelta: number
): void {
  const wasDstUnlocked = sheet.isProtected && sheet.styles[dstCoord]?.isLocked === false;
  const srcRaw = sheet.cells[srcCoord] ?? "";
  const shiftedVal = shiftFormulaReferences(srcRaw, rowDelta, colDelta);
  sheet.cells[dstCoord] = shiftedVal;
  if (sheet.styles[srcCoord]) sheet.styles[dstCoord] = { ...sheet.styles[srcCoord] };
  if (wasDstUnlocked) sheet.styles[dstCoord] = { ...(sheet.styles[dstCoord] ?? {}), isLocked: false };
  if (sheet.externalFormulaCache) {
    const srcCached = sheet.externalFormulaCache[srcCoord];
    if (srcCached !== undefined && shiftedVal === srcRaw && shiftedVal.startsWith("=")) {
      sheet.externalFormulaCache[dstCoord] = srcCached;
    } else {
      delete sheet.externalFormulaCache[dstCoord];
    }
  }
}

export function executeFillDownOnSelection(sheet: EtWorksheetData, state: EtSpreadsheetState): boolean {
  const { minRow, maxRow, minCol, maxCol } = getNormalizedSelectionRect(state);
  if (minRow === maxRow) {
    let prevRow = minRow - 1;
    while (prevRow >= 1 && !isRowVisible(sheet, prevRow)) prevRow -= 1;
    if (prevRow < 1) return false;
    for (let j = minCol; j <= maxCol; j += 1) {
      if (sheet.hiddenCols?.[j]) continue;
      assignShiftedFillCell(sheet, buildCellCoordString(prevRow, j), buildCellCoordString(minRow, j), minRow - prevRow, 0);
    }
    return true;
  }
  let seedRow = minRow;
  while (seedRow <= maxRow && !isRowVisible(sheet, seedRow)) seedRow += 1;
  if (seedRow >= maxRow) return false;
  for (let j = minCol; j <= maxCol; j += 1) {
    if (sheet.hiddenCols?.[j]) continue;
    const seedCoord = buildCellCoordString(seedRow, j);
    for (let i = seedRow + 1; i <= maxRow; i += 1) {
      if (!isRowVisible(sheet, i)) continue;
      assignShiftedFillCell(sheet, seedCoord, buildCellCoordString(i, j), i - seedRow, 0);
    }
  }
  return true;
}

export function executeFillRightOnSelection(sheet: EtWorksheetData, state: EtSpreadsheetState): boolean {
  const { minRow, maxRow, minCol, maxCol } = getNormalizedSelectionRect(state);
  if (minCol === maxCol) {
    let prevCol = minCol - 1;
    while (prevCol >= 0 && sheet.hiddenCols?.[prevCol]) prevCol -= 1;
    if (prevCol < 0) return false;
    for (let i = minRow; i <= maxRow; i += 1) {
      if (!isRowVisible(sheet, i)) continue;
      assignShiftedFillCell(sheet, buildCellCoordString(i, prevCol), buildCellCoordString(i, minCol), 0, minCol - prevCol);
    }
    return true;
  }
  let seedCol = minCol;
  while (seedCol <= maxCol && sheet.hiddenCols?.[seedCol]) seedCol += 1;
  if (seedCol >= maxCol) return false;
  for (let i = minRow; i <= maxRow; i += 1) {
    if (!isRowVisible(sheet, i)) continue;
    const seedCoord = buildCellCoordString(i, seedCol);
    for (let j = seedCol + 1; j <= maxCol; j += 1) {
      if (sheet.hiddenCols?.[j]) continue;
      assignShiftedFillCell(sheet, seedCoord, buildCellCoordString(i, j), 0, j - seedCol);
    }
  }
  return true;
}

function wrapSumOrSubtotal(sheet: EtWorksheetData, startRow: number, endRow: number, rangeStr: string): string {
  for (let i = startRow; i <= endRow; i += 1) {
    if (sheet.filterHiddenRows?.[i]) return `=SUBTOTAL(9,${rangeStr})`;
  }
  if (sheet.isAutoFilterEnabled && Object.values(sheet.filterHiddenRows ?? {}).some(Boolean)) {
    return `=SUBTOTAL(9,${rangeStr})`;
  }
  return `=SUM(${rangeStr})`;
}

export function buildSmartAutoSumFormula(sheet: EtWorksheetData, targetCoord: string): string {
  const pos = parseCellCoordString(targetCoord) ?? { row: 2, col: 0 };
  let topStartRow = pos.row - 1;
  while (topStartRow >= 1) {
    const cand = (sheet.cells[buildCellCoordString(topStartRow, pos.col)] ?? "").trim();
    if (!cand || (!cand.startsWith("=") && Number.isNaN(Number.parseFloat(cand)))) break;
    topStartRow -= 1;
  }
  if (topStartRow < pos.row - 1) {
    const rng = `${buildCellCoordString(topStartRow + 1, pos.col)}:${buildCellCoordString(pos.row - 1, pos.col)}`;
    return wrapSumOrSubtotal(sheet, topStartRow + 1, pos.row - 1, rng);
  }
  let leftStartCol = pos.col - 1;
  while (leftStartCol >= 0) {
    const cand = (sheet.cells[buildCellCoordString(pos.row, leftStartCol)] ?? "").trim();
    if (!cand || (!cand.startsWith("=") && Number.isNaN(Number.parseFloat(cand)))) break;
    leftStartCol -= 1;
  }
  if (leftStartCol < pos.col - 1) {
    return `=SUM(${buildCellCoordString(pos.row, leftStartCol + 1)}:${buildCellCoordString(pos.row, pos.col - 1)})`;
  }
  const endR = Math.max(1, pos.row - 1);
  return wrapSumOrSubtotal(sheet, 1, endR, `${buildCellCoordString(1, pos.col)}:${buildCellCoordString(endR, pos.col)}`);
}

export function applyBatchAutoSumOnSelection(sheet: EtWorksheetData, state: EtSpreadsheetState): void {
  const rect = getNormalizedSelectionRect(state);
  const assignSum = (coord: string, expr: string): void => {
    sheet.cells[coord] = expr;
    if (sheet.externalFormulaCache) delete sheet.externalFormulaCache[coord];
  };
  if (rect.minRow === rect.maxRow && rect.minCol === rect.maxCol) {
    assignSum(state.selectedCoord, buildSmartAutoSumFormula(sheet, state.selectedCoord));
    return;
  }
  if (rect.minRow === rect.maxRow) {
    for (let j = rect.minCol; j <= rect.maxCol; j += 1) {
      if (sheet.hiddenCols?.[j]) continue;
      const dst = buildCellCoordString(rect.maxRow, j);
      assignSum(dst, buildSmartAutoSumFormula(sheet, dst));
    }
    return;
  }
  let bottomIsBlank = true;
  for (let j = rect.minCol; j <= rect.maxCol; j += 1) {
    if ((sheet.cells[buildCellCoordString(rect.maxRow, j)] ?? "").trim() !== "") bottomIsBlank = false;
  }
  const sumRow = bottomIsBlank ? rect.maxRow : rect.maxRow + 1;
  const dataEndRow = sumRow - 1;
  for (let j = rect.minCol; j <= rect.maxCol; j += 1) {
    if (sheet.hiddenCols?.[j]) continue;
    const rng = `${buildCellCoordString(rect.minRow, j)}:${buildCellCoordString(dataEndRow, j)}`;
    assignSum(buildCellCoordString(sumRow, j), wrapSumOrSubtotal(sheet, rect.minRow, dataEndRow, rng));
  }
}

function areCoordsProtectedLocked(sheet: EtWorksheetData, coords: readonly string[]): boolean {
  if (!sheet.isProtected) return false;
  return coords.some((coord) => sheet.styles?.[coord.toUpperCase()]?.isLocked !== false && sheet.styles?.[coord]?.isLocked !== false);
}

function collectAutoSumTargetCoords(sheet: EtWorksheetData, state: EtSpreadsheetState): string[] {
  const rect = getNormalizedSelectionRect(state);
  if (rect.minRow === rect.maxRow && rect.minCol === rect.maxCol) return [state.selectedCoord];
  if (rect.minRow === rect.maxRow) {
    const out: string[] = [];
    for (let j = rect.minCol; j <= rect.maxCol; j += 1) {
      if (!sheet.hiddenCols?.[j]) out.push(buildCellCoordString(rect.maxRow, j));
    }
    return out;
  }
  let bottomIsBlank = true;
  for (let j = rect.minCol; j <= rect.maxCol; j += 1) {
    if ((sheet.cells[buildCellCoordString(rect.maxRow, j)] ?? "").trim() !== "") bottomIsBlank = false;
  }
  const sumRow = bottomIsBlank ? rect.maxRow : rect.maxRow + 1;
  const targets: string[] = [];
  for (let j = rect.minCol; j <= rect.maxCol; j += 1) {
    if (!sheet.hiddenCols?.[j]) targets.push(buildCellCoordString(sumRow, j));
  }
  return targets;
}

function collectFillShortcutTargetCoords(sheet: EtWorksheetData, state: EtSpreadsheetState, dir: "down" | "right"): string[] {
  const { minRow, maxRow, minCol, maxCol } = getNormalizedSelectionRect(state);
  const targets: string[] = [];
  if (dir === "down") {
    const startR = minRow === maxRow ? minRow : (() => {
      let seed = minRow;
      while (seed <= maxRow && !isRowVisible(sheet, seed)) seed += 1;
      return seed + 1;
    })();
    for (let i = startR; i <= maxRow; i += 1) {
      if (!isRowVisible(sheet, i)) continue;
      for (let j = minCol; j <= maxCol; j += 1) {
        if (!sheet.hiddenCols?.[j]) targets.push(buildCellCoordString(i, j));
      }
    }
    return targets;
  }
  const startC = minCol === maxCol ? minCol : (() => {
    let seed = minCol;
    while (seed <= maxCol && sheet.hiddenCols?.[seed]) seed += 1;
    return seed + 1;
  })();
  for (let i = minRow; i <= maxRow; i += 1) {
    if (!isRowVisible(sheet, i)) continue;
    for (let j = startC; j <= maxCol; j += 1) {
      if (!sheet.hiddenCols?.[j]) targets.push(buildCellCoordString(i, j));
    }
  }
  return targets;
}

function handleDateOrTimeInsertShortcut(
  ev: KeyboardEvent,
  sheet: EtWorksheetData,
  coord: string,
  onBeforeMutate?: () => void
): boolean {
  const isMod = ev.ctrlKey || ev.metaKey;
  if (!isMod || ev.altKey || areCoordsProtectedLocked(sheet, [coord])) return false;
  if (!ev.shiftKey && (ev.key === ";" || ev.code === "Semicolon")) {
    onBeforeMutate?.();
    const now = new Date();
    const serial = ymdToExcelSerial1900(now.getFullYear(), now.getMonth() + 1, now.getDate());
    sheet.cells[coord] = serial !== null ? String(serial) : `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    sheet.styles[coord] = { ...(sheet.styles[coord] ?? {}), numFmt: "date" };
    return true;
  }
  if ((ev.shiftKey && (ev.key === ":" || ev.key === ";" || ev.code === "Semicolon")) || ev.key === ":") {
    onBeforeMutate?.();
    const now = new Date();
    const frac = (now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds()) / 86_400;
    sheet.cells[coord] = String(Number(frac.toPrecision(15)));
    sheet.styles[coord] = { ...(sheet.styles[coord] ?? {}), numFmt: "time" };
    return true;
  }
  return false;
}

function handleNavigationEdgeShortcut(ev: KeyboardEvent, sheet: EtWorksheetData, state: EtSpreadsheetState): boolean {
  const isMod = ev.ctrlKey || ev.metaKey;
  if (!isMod || ev.altKey || ev.shiftKey) return false;
  if (ev.key === "Home") {
    state.selectedCoord = "A1";
    state.selectionAnchorCoord = "A1";
    state.selectionEndCoord = "A1";
    return true;
  }
  if (ev.key === "End") {
    let maxRow = 1;
    let maxCol = 0;
    for (const key of Object.keys(sheet.cells)) {
      const pos = parseCellCoordString(key);
      if (pos && sheet.cells[key]?.trim()) {
        if (pos.row > maxRow) maxRow = pos.row;
        if (pos.col > maxCol) maxCol = pos.col;
      }
    }
    const endCoord = buildCellCoordString(maxRow, maxCol);
    state.selectedCoord = endCoord;
    state.selectionAnchorCoord = endCoord;
    state.selectionEndCoord = endCoord;
    return true;
  }
  return false;
}

function handleDeleteSelectionShortcut(
  ev: KeyboardEvent,
  sheet: EtWorksheetData,
  state: EtSpreadsheetState,
  callbacks: IEtShortcutHostCallbacks
): boolean {
  ev.preventDefault();
  const rect = getNormalizedSelectionRect(state);
  const visCoords: string[] = [];
  for (let i = rect.minRow; i <= rect.maxRow; i += 1) {
    if (!isRowVisible(sheet, i)) continue;
    for (let j = rect.minCol; j <= rect.maxCol; j += 1) {
      if (!sheet.hiddenCols?.[j]) visCoords.push(buildCellCoordString(i, j));
    }
  }
  if (visCoords.length === 0 || areCoordsProtectedLocked(sheet, visCoords)) return true;
  callbacks.onBeforeMutate?.();
  for (const coord of visCoords) {
    delete sheet.cells[coord];
    if (sheet.externalFormulaCache) delete sheet.externalFormulaCache[coord];
  }
  callbacks.onAfterMutate?.();
  callbacks.onRefreshCanvas();
  return true;
}

function handleF4RepeatOrCycleShortcut(
  ev: KeyboardEvent,
  sheet: EtWorksheetData,
  state: EtSpreadsheetState,
  callbacks: IEtShortcutHostCallbacks
): boolean {
  if (areCoordsProtectedLocked(sheet, [state.selectedCoord])) return false;
  if (lastRepeatableCommand) {
    ev.preventDefault();
    callbacks.onTriggerCommand(lastRepeatableCommand.cmdId, lastRepeatableCommand.payload);
    return true;
  }
  const curRaw = sheet.cells[state.selectedCoord] ?? "";
  if (!curRaw.startsWith("=")) return false;
  ev.preventDefault();
  callbacks.onBeforeMutate?.();
  sheet.cells[state.selectedCoord] = cycleFormulaReferenceLock(curRaw);
  callbacks.onAfterMutate?.();
  callbacks.onRefreshCanvas();
  return true;
}

function handleFunctionAndAltKeys(
  ev: KeyboardEvent,
  sheet: EtWorksheetData,
  state: EtSpreadsheetState,
  callbacks: IEtShortcutHostCallbacks
): boolean {
  const isMod = ev.ctrlKey || ev.metaKey;
  if (ev.key === "F5" && !isMod && !ev.altKey && !ev.shiftKey) {
    ev.preventDefault();
    callbacks.onTriggerCommand("GoTo");
    return true;
  }
  if (ev.key === "F2" && ev.shiftKey && !isMod && !ev.altKey) {
    ev.preventDefault();
    callbacks.onTriggerCommand("InsertComment");
    return true;
  }
  if (ev.key === "F3" && ev.shiftKey && !isMod && !ev.altKey) {
    ev.preventDefault();
    callbacks.onTriggerCommand("InsertFunction");
    return true;
  }
  if (ev.altKey && !isMod && !ev.shiftKey && (ev.key === ";" || ev.code === "Semicolon")) {
    ev.preventDefault();
    callbacks.onTriggerCommand("SelectVisibleCells");
    return true;
  }
  if (ev.key === "F4" && !isMod && !ev.altKey && !ev.shiftKey) {
    return handleF4RepeatOrCycleShortcut(ev, sheet, state, callbacks);
  }
  if (ev.key === "Delete" && !isMod && !ev.altKey && !ev.shiftKey) {
    return handleDeleteSelectionShortcut(ev, sheet, state, callbacks);
  }
  return false;
}

export function handleEtNativeShortcut(
  ev: KeyboardEvent,
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  callbacks: IEtShortcutHostCallbacks
): boolean {
  const isMod = ev.ctrlKey || ev.metaKey;
  const keyLower = ev.key.toLowerCase();
  if (handleFunctionAndAltKeys(ev, sheet, state, callbacks)) return true;
  if ((ev.altKey && !isMod && (ev.key === "=" || ev.code === "Equal")) || (isMod && ev.shiftKey && keyLower === "t")) {
    ev.preventDefault();
    const sumTargets = collectAutoSumTargetCoords(sheet, state);
    if (sumTargets.length === 0 || areCoordsProtectedLocked(sheet, sumTargets)) return true;
    callbacks.onBeforeMutate?.();
    applyBatchAutoSumOnSelection(sheet, state);
    callbacks.onAfterMutate?.();
    callbacks.onRefreshCanvas();
    return true;
  }
  if (ev.altKey && !isMod && (ev.key === "F8" || ev.key === "F11")) {
    ev.preventDefault();
    callbacks.onOpenMacroEditor?.();
    return true;
  }
  if (handleDateOrTimeInsertShortcut(ev, sheet, state.selectedCoord, callbacks.onBeforeMutate)) {
    ev.preventDefault();
    callbacks.onAfterMutate?.();
    callbacks.onRefreshCanvas();
    return true;
  }
  if (handleNavigationEdgeShortcut(ev, sheet, state)) {
    ev.preventDefault();
    callbacks.onRefreshCanvas();
    return true;
  }
  return handleModCombinationShortcuts(ev, state, sheet, callbacks);
}

const MOD_TRIGGER_MAP: Record<string, string> = {
  "shift:l": "AutoFilter",
  "shift:c": "FormatPainter",
  "shift:v": "PasteValues",
  "shift:7": "OutsideBorders",
  "shift:&": "OutsideBorders",
  "plain:e": "FlashFill",
  "plain:b": "Bold",
  "plain:i": "Italic",
  "plain:u": "Underline",
  "plain:k": "Hyperlink",
  "plain:1": "FormatCells",
  "plain:2": "Bold",
  "plain:3": "Italic",
  "plain:4": "Underline",
  "plain:5": "Strikethrough",
  "plain:7": "OutsideBorders",
  "plain:9": "HideRow",
  "plain:0": "HideColumn",
  "plain:g": "GoTo"
};

function handleModInsertDeleteOrCopyAbove(
  ev: KeyboardEvent,
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  callbacks: IEtShortcutHostCallbacks
): boolean {
  if (!ev.shiftKey && (ev.key === "-" || ev.code === "Minus")) {
    ev.preventDefault();
    const rect = getNormalizedSelectionRect(state);
    const isFullCol = rect.minRow === 1 && rect.maxRow >= 40;
    const isFullRow = rect.minCol === 0 && rect.maxCol >= 14;
    callbacks.onTriggerCommand(isFullRow ? "DeleteCmdRow" : isFullCol ? "DeleteCmdColumn" : "Delete");
    return true;
  }
  if (ev.shiftKey && (ev.key === "+" || ev.key === "=" || ev.code === "Equal")) {
    ev.preventDefault();
    const rect = getNormalizedSelectionRect(state);
    const isFullCol = rect.minRow === 1 && rect.maxRow >= 40;
    const isFullRow = rect.minCol === 0 && rect.maxCol >= 14;
    callbacks.onTriggerCommand(isFullRow ? "InsertRowsUp" : isFullCol ? "InsertColumnsLeft" : "InsertCellDown");
    return true;
  }
  if (ev.shiftKey && (ev.key === '"' || ev.key === "'" || ev.code === "Quote")) {
    ev.preventDefault();
    if (areCoordsProtectedLocked(sheet, [state.selectedCoord])) return true;
    const pos = parseCellCoordString(state.selectedCoord) ?? { row: 1, col: 0 };
    let prevRow = pos.row - 1;
    while (prevRow >= 1 && !isRowVisible(sheet, prevRow)) prevRow -= 1;
    if (prevRow < 1) return true;
    callbacks.onBeforeMutate?.();
    const allMap: Record<string, Record<string, string>> = Object.fromEntries(state.sheets.map((sheetItem) => [sheetItem.sheetName, sheetItem.cells]));
    const aboveCoord = buildCellCoordString(prevRow, pos.col);
    sheet.cells[state.selectedCoord] = evaluateFormulaCellWithAst(aboveCoord, sheet.cells, false, 0, allMap, state.definedNames, { currentSheetName: sheet.sheetName });
    if (sheet.externalFormulaCache) delete sheet.externalFormulaCache[state.selectedCoord];
    callbacks.onAfterMutate?.();
    callbacks.onRefreshCanvas();
    return true;
  }
  return false;
}

function handleModCombinationShortcuts(
  ev: KeyboardEvent,
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  callbacks: IEtShortcutHostCallbacks
): boolean {
  if (!(ev.ctrlKey || ev.metaKey)) return false;
  const keyLower = ev.key.toLowerCase();
  if (ev.altKey && !ev.shiftKey && keyLower === "v") {
    ev.preventDefault();
    callbacks.onTriggerCommand("PasteSpecial");
    return true;
  }
  if (ev.altKey) return false;
  if (handleModInsertDeleteOrCopyAbove(ev, state, sheet, callbacks)) return true;
  if (!ev.shiftKey && (keyLower === "d" || keyLower === "r")) {
    ev.preventDefault();
    const fillTargets = collectFillShortcutTargetCoords(sheet, state, keyLower === "d" ? "down" : "right");
    if (fillTargets.length === 0 || areCoordsProtectedLocked(sheet, fillTargets)) return true;
    callbacks.onBeforeMutate?.();
    const didFill = keyLower === "d" ? executeFillDownOnSelection(sheet, state) : executeFillRightOnSelection(sheet, state);
    if (didFill) {
      callbacks.onAfterMutate?.();
      callbacks.onRefreshCanvas();
    }
    return true;
  }
  const mappedCmd = MOD_TRIGGER_MAP[`${ev.shiftKey ? "shift" : "plain"}:${keyLower}`];
  if (mappedCmd) {
    ev.preventDefault();
    callbacks.onTriggerCommand(mappedCmd);
    return true;
  }
  if (!ev.shiftKey && (ev.key === "`" || ev.code === "Backquote")) {
    ev.preventDefault();
    callbacks.onTriggerCommand("ShowFormulas");
    return true;
  }
  if (!ev.shiftKey && keyLower === "n") {
    ev.preventDefault();
    callbacks.onCreateNewSheet?.();
    return true;
  }
  return false;
}
