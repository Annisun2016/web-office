/**
 * 电子表格 (ET) 打印区域、顶端重复标题行、物理多页分页预览与原生矢量 PDF 1.4 导出引擎
 * 同时支持浏览器 DOM 交互与纯 Node / 无头单测环境
 */

import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { buildWatermarkSvgDataUri, getActiveEditorWatermarkText } from "../docspace/editorWatermarkAndGuards";
import { isEnglishLocale, t } from "../i18n";
import { ensureWorksheetRuntimeObjects } from "./EtContextualTabActivator";
import { findLastUnquotedBangIndex } from "./EtSheetNameAndTableRefHelper";
import {
  buildCellCoordString,
  evaluateFormulaCellWithAst,
  formatEtCellDisplayByNumFmt,
  parseCellCoordString
} from "./EtFormulaEvaluator";
import type {
  EtCellStyle,
  EtNormalizedRect,
  EtSpreadsheetState,
  EtWorksheetData
} from "./EtSpreadsheetCanvas";

export type EtPrintOrientation = "portrait" | "landscape";
export type EtPrintPageSize = "A4" | "A3" | "Letter";

export interface EtSheetPrintSetup {
  printArea?: string;
  printTitleRows?: string;
  orientation?: EtPrintOrientation;
  pageSize?: EtPrintPageSize;
  scale?: number;
  printGridlines?: boolean;
  printHeadings?: boolean;
  showPageBreaks?: boolean;
}

export interface EtPrintColTrack {
  colIndex: number;
  colLabel: string;
  widthPt: number;
}

export interface EtPrintRowTrack {
  rowNumber: number;
  heightPt: number;
  isRepeatedTitle: boolean;
}

export interface EtPhysicalPrintPage {
  pageNumber: number;
  totalPages: number;
  rowSliceIndex: number;
  colSliceIndex: number;
  orientation: EtPrintOrientation;
  pageWidthPt: number;
  pageHeightPt: number;
  cols: EtPrintColTrack[];
  rows: EtPrintRowTrack[];
}

export interface EtPrintPaginationResult {
  sheetName: string;
  orientation: EtPrintOrientation;
  pageWidthPt: number;
  pageHeightPt: number;
  printGridlines: boolean;
  printHeadings: boolean;
  titleRowNumbers: number[];
  pages: EtPhysicalPrintPage[];
}

export interface EtSheetPageBreakGuides {
  areaRect: EtNormalizedRect | null;
  colBreakRightSet: Set<number>;
  rowBreakBottomSet: Set<number>;
}

const A4_SHORT_PT = 595;
const A4_LONG_PT = 842;
const MARGIN_X_PT = 36;
const MARGIN_Y_PT = 44;
const ROW_HEADER_WIDTH_PT = 28;
const COL_HEADER_HEIGHT_PT = 16;
const DEFAULT_COL_PX = 96;
const DEFAULT_ROW_PX = 22;
const CMAP_CHUNK_SIZE = 80;
const ET_PRINT_TITLES_MODAL_ID = "et-print-titles-modal";
const ET_PRINT_PREVIEW_MODAL_ID = "et-print-preview-modal";

export function ensureSheetPrintSetup(sheet: EtWorksheetData): EtSheetPrintSetup {
  if (!sheet.printSetup) {
    sheet.printSetup = {};
  }
  return sheet.printSetup;
}

function stripSheetPrefixFromRef(rawRef: string): string {
  const firstSegment = rawRef.split(",")[0]?.trim().replace(/^=/, "") ?? "";
  const bangIdx = findLastUnquotedBangIndex(firstSegment);
  return (bangIdx >= 0 ? firstSegment.slice(bangIdx + 1) : firstSegment).trim();
}

export function parsePrintAreaRect(rawArea?: string): EtNormalizedRect | null {
  if (!rawArea || !rawArea.trim()) return null;
  const cleanRef = stripSheetPrefixFromRef(rawArea).replace(/\$/g, "").toUpperCase();
  const parts = cleanRef.split(":");
  const startPos = parseCellCoordString(parts[0] ?? "");
  const endPos = parseCellCoordString(parts[1] ?? parts[0] ?? "");
  if (!startPos || !endPos) return null;
  return {
    minRow: Math.min(startPos.row, endPos.row),
    maxRow: Math.max(startPos.row, endPos.row),
    minCol: Math.min(startPos.col, endPos.col),
    maxCol: Math.max(startPos.col, endPos.col)
  };
}

export function formatRectAsPrintArea(rect: EtNormalizedRect): string {
  const topLeft = buildCellCoordString(rect.minRow, rect.minCol);
  const bottomRight = buildCellCoordString(rect.maxRow, rect.maxCol);
  return `${topLeft}:${bottomRight}`;
}

export function normalizePrintAreaRef(rawArea?: string): string | undefined {
  const rect = parsePrintAreaRect(rawArea);
  return rect ? formatRectAsPrintArea(rect) : undefined;
}

export function parsePrintTitleRowsRange(rawTitles?: string): { startRow: number; endRow: number } | null {
  if (!rawTitles || !rawTitles.trim()) return null;
  const clauses = rawTitles.replace(/^=/, "").split(",");
  for (const clause of clauses) {
    const bangIdx = findLastUnquotedBangIndex(clause);
    const bare = (bangIdx >= 0 ? clause.slice(bangIdx + 1) : clause).trim();
    const rowPair = bare.match(/^\$?(\d+)\s*:\s*\$?(\d+)$/);
    if (rowPair) {
      const r1 = Number.parseInt(rowPair[1], 10);
      const r2 = Number.parseInt(rowPair[2], 10);
      if (r1 >= 1 && r2 >= 1) return { startRow: Math.min(r1, r2), endRow: Math.max(r1, r2) };
    }
    const singleRow = bare.match(/^\$?(\d+)$/);
    if (singleRow) {
      const rNum = Number.parseInt(singleRow[1], 10);
      if (rNum >= 1) return { startRow: rNum, endRow: rNum };
    }
    const cellPair = bare.replace(/\$/g, "").toUpperCase().split(":");
    const p1 = parseCellCoordString(cellPair[0] ?? "");
    const p2 = parseCellCoordString(cellPair[1] ?? cellPair[0] ?? "");
    if (p1 && p2) return { startRow: Math.min(p1.row, p2.row), endRow: Math.max(p1.row, p2.row) };
  }
  return null;
}

export function normalizePrintTitleRowsInput(rawInput: string): string | undefined {
  const trimmed = rawInput.trim();
  if (!trimmed) return undefined;
  const parsed = parsePrintTitleRowsRange(trimmed);
  if (!parsed) return undefined;
  const hasDollar = trimmed.includes("$");
  const bareMatch = /^\$?\d+\s*:\s*\$?\d+$/.test(trimmed);
  if (bareMatch) {
    return hasDollar ? `$${parsed.startRow}:$${parsed.endRow}` : `${parsed.startRow}:${parsed.endRow}`;
  }
  return hasDollar ? `$${parsed.startRow}:$${parsed.endRow}` : `${parsed.startRow}:${parsed.endRow}`;
}

export function formatOoxmlSheetQuotedName(sheetName: string): string {
  const escaped = sheetName.replace(/'/g, "''");
  return `'${escaped}'`;
}

export function buildOoxmlDefinedPrintAreaFormula(sheetName: string, printArea?: string): string | undefined {
  const rect = parsePrintAreaRect(printArea);
  if (!rect) return undefined;
  const startCol = buildCellCoordString(1, rect.minCol).replace(/\d+$/, "");
  const endCol = buildCellCoordString(1, rect.maxCol).replace(/\d+$/, "");
  return `${formatOoxmlSheetQuotedName(sheetName)}!$${startCol}$${rect.minRow}:$${endCol}$${rect.maxRow}`;
}

export function buildOoxmlDefinedPrintTitlesFormula(sheetName: string, printTitleRows?: string): string | undefined {
  const range = parsePrintTitleRowsRange(printTitleRows);
  if (!range) return undefined;
  return `${formatOoxmlSheetQuotedName(sheetName)}!$${range.startRow}:$${range.endRow}`;
}

function isRowHiddenForPrint(sheet: EtWorksheetData, rowOneBased: number): boolean {
  return Boolean(sheet.hiddenRows?.[rowOneBased] || sheet.filterHiddenRows?.[rowOneBased]);
}

function resolveAutoUsedPrintRect(sheet: EtWorksheetData): EtNormalizedRect {
  let maxRow = 1;
  let maxCol = 0;
  let hasAny = false;
  const allKeys = [...Object.keys(sheet.cells), ...Object.keys(sheet.styles ?? {})];
  for (const key of allKeys) {
    const rawCell = sheet.cells[key];
    const hasStyle = Boolean(sheet.styles?.[key] && Object.keys(sheet.styles[key]).length > 0);
    if ((!rawCell || rawCell === "") && !hasStyle) continue;
    const pos = parseCellCoordString(key);
    if (!pos) continue;
    hasAny = true;
    if (pos.row > maxRow) maxRow = pos.row;
    if (pos.col > maxCol) maxCol = pos.col;
  }
  for (const [anchor, span] of Object.entries(sheet.merges ?? {})) {
    const pos = parseCellCoordString(anchor);
    if (!pos) continue;
    hasAny = true;
    maxRow = Math.max(maxRow, pos.row + span.rowSpan - 1);
    maxCol = Math.max(maxCol, pos.col + span.colSpan - 1);
  }
  return hasAny ? { minRow: 1, maxRow, minCol: 0, maxCol } : { minRow: 1, maxRow: 10, minCol: 0, maxCol: 4 };
}

function computeColWidthPt(sheet: EtWorksheetData, colIdx: number, maxAllowedPt: number): number {
  const px = sheet.colWidths?.[colIdx] ?? DEFAULT_COL_PX;
  return Math.min(maxAllowedPt, Math.max(24, Math.round(px * 0.75 * 100) / 100));
}

function computeRowHeightPt(sheet: EtWorksheetData, rowNum: number, maxAllowedPt: number): number {
  const px = sheet.rowHeights?.[rowNum] ?? DEFAULT_ROW_PX;
  return Math.min(maxAllowedPt, Math.max(15, Math.round(px * 0.75 * 100) / 100));
}

function sliceTracksByCapacity<T>(tracks: readonly T[], getSize: (item: T) => number, capacityPt: number): T[][] {
  if (tracks.length === 0) return [[]];
  const slices: T[][] = [];
  let current: T[] = [];
  let accPt = 0;
  for (const item of tracks) {
    const size = getSize(item);
    if (current.length > 0 && accPt + size > capacityPt + 0.01) {
      slices.push(current);
      current = [item];
      accPt = size;
    } else {
      current.push(item);
      accPt += size;
    }
  }
  if (current.length > 0) slices.push(current);
  return slices;
}

function collectVisibleTitleAndBodyRows(
  sheet: EtWorksheetData,
  targetRect: EtNormalizedRect,
  usableHeightPt: number
): { titleTracks: EtPrintRowTrack[]; bodyTracks: EtPrintRowTrack[]; titleRowNumbers: number[] } {
  const titleSpec = parsePrintTitleRowsRange(sheet.printSetup?.printTitleRows);
  const titleTracks: EtPrintRowTrack[] = [];
  const titleSet = new Set<number>();
  let titleSumPt = 0;
  if (titleSpec) {
    for (let rowNo = titleSpec.startRow; rowNo <= titleSpec.endRow; rowNo += 1) {
      if (isRowHiddenForPrint(sheet, rowNo)) continue;
      const hPt = computeRowHeightPt(sheet, rowNo, usableHeightPt * 0.5);
      if (titleSumPt + hPt > usableHeightPt * 0.65) break;
      titleTracks.push({ rowNumber: rowNo, heightPt: hPt, isRepeatedTitle: false });
      titleSet.add(rowNo);
      titleSumPt += hPt;
    }
  }
  const bodyCap = Math.max(20, usableHeightPt - titleSumPt);
  const bodyTracks: EtPrintRowTrack[] = [];
  for (let rowNo = targetRect.minRow; rowNo <= targetRect.maxRow; rowNo += 1) {
    if (isRowHiddenForPrint(sheet, rowNo) || titleSet.has(rowNo)) continue;
    bodyTracks.push({ rowNumber: rowNo, heightPt: computeRowHeightPt(sheet, rowNo, bodyCap), isRepeatedTitle: false });
  }
  return { titleTracks, bodyTracks, titleRowNumbers: Array.from(titleSet) };
}

function resolvePrintPaperDimensionsPt(
  pageSize?: EtPrintPageSize,
  orientation?: EtPrintOrientation,
  rawScale?: number
): { pageWidthPt: number; pageHeightPt: number; scaleFactor: number } {
  const [shortSide, longSide] =
    pageSize === "A3"
      ? [842, 1191]
      : pageSize === "Letter"
        ? [612, 792]
        : [A4_SHORT_PT, A4_LONG_PT];
  const isLand = orientation === "landscape";
  const clampedScale = rawScale !== undefined && Number.isFinite(rawScale) ? Math.max(10, Math.min(400, rawScale)) : 100;
  return {
    pageWidthPt: isLand ? longSide : shortSide,
    pageHeightPt: isLand ? shortSide : longSide,
    scaleFactor: clampedScale / 100
  };
}

export function paginateEtWorksheetForPrint(
  state: EtSpreadsheetState,
  explicitSheet?: EtWorksheetData
): EtPrintPaginationResult {
  const sheet = explicitSheet ?? state.sheets[state.activeSheetIndex] ?? state.sheets[0];
  const ps = sheet?.printSetup ?? {};
  const orientation: EtPrintOrientation = ps.orientation === "landscape" ? "landscape" : "portrait";
  const { pageWidthPt, pageHeightPt, scaleFactor } = resolvePrintPaperDimensionsPt(ps.pageSize, orientation, ps.scale);
  const printGridlines = ps.printGridlines !== false;
  const printHeadings = Boolean(ps.printHeadings);
  const usableWidthPt = pageWidthPt - MARGIN_X_PT * 2 - (printHeadings ? ROW_HEADER_WIDTH_PT : 0);
  const usableHeightPt = pageHeightPt - MARGIN_Y_PT * 2 - (printHeadings ? COL_HEADER_HEIGHT_PT : 0);
  const targetRect = parsePrintAreaRect(ps.printArea) ?? resolveAutoUsedPrintRect(sheet);

  const visibleCols: EtPrintColTrack[] = [];
  for (let colIdx = targetRect.minCol; colIdx <= targetRect.maxCol; colIdx += 1) {
    if (sheet.hiddenCols?.[colIdx]) continue;
    visibleCols.push({
      colIndex: colIdx,
      colLabel: buildCellCoordString(1, colIdx).replace(/\d+$/, ""),
      widthPt: Math.min(usableWidthPt, computeColWidthPt(sheet, colIdx, usableWidthPt) * scaleFactor)
    });
  }
  const { titleTracks, bodyTracks, titleRowNumbers } = collectVisibleTitleAndBodyRows(sheet, targetRect, usableHeightPt / scaleFactor);
  const scaledTitles = titleTracks.map((tr) => ({ ...tr, heightPt: tr.heightPt * scaleFactor }));
  const scaledBodies = bodyTracks.map((tr) => ({ ...tr, heightPt: Math.min(usableHeightPt, tr.heightPt * scaleFactor) }));
  const titleSumPt = scaledTitles.reduce((acc, item) => acc + item.heightPt, 0);
  const colSlices = sliceTracksByCapacity(visibleCols, (colTrack) => colTrack.widthPt, usableWidthPt);
  const rowSlices = sliceTracksByCapacity(scaledBodies, (rowTrack) => rowTrack.heightPt, Math.max(20, usableHeightPt - titleSumPt));
  const pages = assemblePhysicalPages(colSlices, rowSlices, scaledTitles, orientation, pageWidthPt, pageHeightPt);
  return { sheetName: sheet.sheetName, orientation, pageWidthPt, pageHeightPt, printGridlines, printHeadings, titleRowNumbers, pages };
}

function assemblePhysicalPages(
  colSlices: EtPrintColTrack[][],
  rowSlices: EtPrintRowTrack[][],
  titleTracks: EtPrintRowTrack[],
  orientation: EtPrintOrientation,
  pageWidthPt: number,
  pageHeightPt: number
): EtPhysicalPrintPage[] {
  const rawPages: Omit<EtPhysicalPrintPage, "totalPages">[] = [];
  rowSlices.forEach((rSlice, rIdx) => {
    colSlices.forEach((cSlice, cIdx) => {
      const prefixTitles = titleTracks.map((tRow) => ({
        rowNumber: tRow.rowNumber,
        heightPt: tRow.heightPt,
        isRepeatedTitle: rIdx > 0
      }));
      rawPages.push({
        pageNumber: rawPages.length + 1,
        rowSliceIndex: rIdx,
        colSliceIndex: cIdx,
        orientation,
        pageWidthPt,
        pageHeightPt,
        cols: cSlice,
        rows: [...prefixTitles, ...rSlice]
      });
    });
  });
  const totalPages = rawPages.length;
  return rawPages.map((pg) => ({ ...pg, totalPages }));
}

export function computeSheetPageBreakGuides(
  sheet: EtWorksheetData,
  maxGridRow: number,
  maxGridCol: number
): EtSheetPageBreakGuides | null {
  const isBreakVisible = Boolean(sheet.printSetup?.showPageBreaks || sheet.runtimeObjects?.pageBreakPreview);
  if (!isBreakVisible) return null;
  const ps = sheet.printSetup ?? {};
  const orientation: EtPrintOrientation = ps.orientation === "landscape" ? "landscape" : "portrait";
  const { pageWidthPt, pageHeightPt, scaleFactor } = resolvePrintPaperDimensionsPt(ps.pageSize, orientation, ps.scale);
  const usableWidthPt = (pageWidthPt - MARGIN_X_PT * 2 - (ps.printHeadings ? ROW_HEADER_WIDTH_PT : 0)) / scaleFactor;
  const usableHeightPt = (pageHeightPt - MARGIN_Y_PT * 2 - (ps.printHeadings ? COL_HEADER_HEIGHT_PT : 0)) / scaleFactor;
  const areaRect = parsePrintAreaRect(ps.printArea);
  const scanRect = areaRect ?? { minRow: 1, maxRow: maxGridRow, minCol: 0, maxCol: Math.max(0, maxGridCol - 1) };

  const colBreakRightSet = computeAxisBreakSet(
    scanRect.minCol,
    scanRect.maxCol,
    (colIdx) => Boolean(sheet.hiddenCols?.[colIdx]),
    (colIdx) => computeColWidthPt(sheet, colIdx, usableWidthPt),
    usableWidthPt
  );
  const rowBreakBottomSet = computeAxisBreakSet(
    scanRect.minRow,
    scanRect.maxRow,
    (rowNo) => isRowHiddenForPrint(sheet, rowNo),
    (rowNo) => computeRowHeightPt(sheet, rowNo, usableHeightPt),
    usableHeightPt
  );
  return { areaRect, colBreakRightSet, rowBreakBottomSet };
}

function computeAxisBreakSet(
  startIdx: number,
  endIdx: number,
  isHidden: (idx: number) => boolean,
  getSpanPt: (idx: number) => number,
  capacityPt: number
): Set<number> {
  const breaks = new Set<number>();
  let accPt = 0;
  let lastVisible = -1;
  for (let idx = startIdx; idx <= endIdx; idx += 1) {
    if (isHidden(idx)) continue;
    const span = getSpanPt(idx);
    if (lastVisible >= startIdx && accPt + span > capacityPt + 0.01) {
      breaks.add(lastVisible);
      accPt = span;
    } else {
      accPt += span;
    }
    lastVisible = idx;
  }
  return breaks;
}

export function applyPageBreakDashedStyleToTd(
  td: HTMLTableCellElement,
  rowNumber: number,
  colIndex: number,
  guides: EtSheetPageBreakGuides | null
): void {
  if (!guides) return;
  const dashedSpec = "2px dashed #2563eb";
  const { areaRect, colBreakRightSet, rowBreakBottomSet } = guides;
  let hasGuide = false;
  if (areaRect) {
    const inRow = rowNumber >= areaRect.minRow && rowNumber <= areaRect.maxRow;
    const inCol = colIndex >= areaRect.minCol && colIndex <= areaRect.maxCol;
    if (inCol && rowNumber === areaRect.minRow) { td.style.borderTop = dashedSpec; hasGuide = true; }
    if (inCol && rowNumber === areaRect.maxRow) { td.style.borderBottom = dashedSpec; hasGuide = true; }
    if (inRow && colIndex === areaRect.minCol) { td.style.borderLeft = dashedSpec; hasGuide = true; }
    if (inRow && colIndex === areaRect.maxCol) { td.style.borderRight = dashedSpec; hasGuide = true; }
  }
  if (colBreakRightSet.has(colIndex)) {
    td.style.borderRight = dashedSpec;
    td.classList.add("et-page-break-col");
    hasGuide = true;
  }
  if (rowBreakBottomSet.has(rowNumber)) {
    td.style.borderBottom = dashedSpec;
    td.classList.add("et-page-break-row");
    hasGuide = true;
  }
  if (hasGuide) {
    td.classList.add("et-page-break-dashed");
    td.dataset.pageBreak = "1";
  }
}

interface EtEvaluatedCellRenderInfo {
  text: string;
  align: "left" | "center" | "right";
  vAlign: "top" | "middle" | "bottom";
  style?: EtCellStyle;
  isError: boolean;
}

interface EtSheetEvalContext {
  allSheetsMap: Record<string, Record<string, string>>;
  hiddenBySheet: Record<string, { filterHiddenRows?: Set<number>; manualHiddenRows?: Set<number> }>;
  definedNames?: Record<string, string>;
}

function buildSheetEvalContext(state: EtSpreadsheetState): EtSheetEvalContext {
  const allSheetsMap: Record<string, Record<string, string>> = {};
  const hiddenBySheet: Record<string, { filterHiddenRows?: Set<number>; manualHiddenRows?: Set<number> }> = {};
  for (const sh of state.sheets) {
    allSheetsMap[sh.sheetName] = sh.cells;
    const fRows = Object.keys(sh.filterHiddenRows ?? {}).filter((k) => sh.filterHiddenRows?.[Number(k)]).map(Number);
    const mRows = Object.keys(sh.hiddenRows ?? {}).filter((k) => sh.hiddenRows?.[Number(k)]).map(Number);
    hiddenBySheet[sh.sheetName] = {
      filterHiddenRows: fRows.length > 0 ? new Set(fRows) : undefined,
      manualHiddenRows: mRows.length > 0 ? new Set(mRows) : undefined
    };
  }
  return { allSheetsMap, hiddenBySheet, definedNames: state.definedNames };
}

function evaluateSheetCellForPrint(
  sheet: EtWorksheetData,
  rowNumber: number,
  colIndex: number,
  evalCtx: EtSheetEvalContext
): EtEvaluatedCellRenderInfo {
  const coord = buildCellCoordString(rowNumber, colIndex);
  const style = sheet.styles?.[coord];
  const sheetHidden = evalCtx.hiddenBySheet[sheet.sheetName];
  const rawVal = evaluateFormulaCellWithAst(coord, sheet.cells, false, 0, evalCtx.allSheetsMap, evalCtx.definedNames, {
    currentSheetName: sheet.sheetName,
    filterHiddenRows: sheetHidden?.filterHiddenRows,
    manualHiddenRows: sheetHidden?.manualHiddenRows,
    hiddenRowsBySheet: evalCtx.hiddenBySheet
  });
  const fmt = formatEtCellDisplayByNumFmt(rawVal, style?.numFmt, style?.decimalPlaces);
  const resolvedAlign: "left" | "center" | "right" =
    style?.align === "center" || style?.align === "right" || style?.align === "left"
      ? style.align
      : fmt.autoAlign;
  return {
    text: fmt.formattedText,
    align: resolvedAlign,
    vAlign: style?.vAlign ?? "middle",
    style,
    isError: fmt.isErrorValue
  };
}

function createModalBackdropAndDialog(modalId: string, titleText: string, widthPx: number): {
  backdrop: HTMLElement;
  body: HTMLElement;
  close: () => void;
} {
  document.getElementById(modalId)?.remove();
  const backdrop = Object.assign(document.createElement("div"), {
    id: modalId,
    className: "wo-modal-backdrop"
  });
  const dialog = Object.assign(document.createElement("div"), { className: "wo-modal-dialog" });
  dialog.style.cssText = `width:${widthPx}px;max-width:95vw;max-height:92vh;display:flex;flex-direction:column;background:var(--ribbon-bg);color:var(--text-primary);border:1px solid var(--ribbon-border);border-radius:8px;overflow:hidden;`;
  const close = (): void => backdrop.remove();
  const header = document.createElement("div");
  header.style.cssText = "display:flex;justify-content:space-between;align-items:center;padding:10px 16px;background:var(--shell-bg);color:var(--text-primary);border-bottom:1px solid var(--ribbon-border);";
  const titleEl = Object.assign(document.createElement("strong"), { textContent: titleText });
  titleEl.style.fontSize = "13px";
  const closeBtn = Object.assign(document.createElement("button"), {
    type: "button",
    className: "shell-action-pill",
    textContent: isEnglishLocale() ? "Close" : "关闭"
  });
  closeBtn.addEventListener("click", close);
  header.append(titleEl, closeBtn);
  const body = document.createElement("div");
  body.style.cssText = "padding:16px;font-size:12px;color:var(--text-primary);display:flex;flex-direction:column;gap:12px;overflow:auto;";
  dialog.append(header, body);
  backdrop.appendChild(dialog);
  document.body.appendChild(backdrop);
  return { backdrop, body, close };
}

export function openEtPrintTitlesDialog(sheet: EtWorksheetData, onSaved?: () => void): void {
  if (typeof document === "undefined") return;
  const en = isEnglishLocale();
  const ps = ensureSheetPrintSetup(sheet);
  const { body, close } = createModalBackdropAndDialog(
    ET_PRINT_TITLES_MODAL_ID,
    en ? "Print Titles" : "打印标题设置",
    420
  );
  const labelEl = Object.assign(document.createElement("label"), {
    textContent: en ? "Rows to repeat at top (e.g. 1:1 or $1:$2):" : "顶端重复标题行（如 1:1 或 $1:$2）："
  });
  const inputEl = Object.assign(document.createElement("input"), {
    id: "et-print-title-rows-input",
    type: "text",
    value: ps.printTitleRows ?? "$1:$1"
  });
  inputEl.style.cssText = "padding:6px 8px;border:1px solid #cbd5e1;border-radius:4px;font-size:12px;";
  const actionsRow = buildPrintTitlesDialogButtons(ps, inputEl, close, onSaved);
  body.append(labelEl, inputEl, actionsRow);
}

function buildPrintTitlesDialogButtons(
  ps: EtSheetPrintSetup,
  inputEl: HTMLInputElement,
  close: () => void,
  onSaved?: () => void
): HTMLElement {
  const en = isEnglishLocale();
  const row = document.createElement("div");
  row.style.cssText = "display:flex;justify-content:flex-end;gap:8px;margin-top:4px;";
  const clearBtn = Object.assign(document.createElement("button"), {
    id: "et-print-title-clear-btn",
    type: "button",
    className: "shell-action-pill",
    textContent: en ? "Clear Titles" : "清除标题行"
  });
  clearBtn.addEventListener("click", () => {
    ps.printTitleRows = undefined;
    close();
    onSaved?.();
  });
  const cancelBtn = Object.assign(document.createElement("button"), {
    type: "button",
    className: "shell-action-pill",
    textContent: t("et.common.cancel")
  });
  cancelBtn.addEventListener("click", close);
  const okBtn = Object.assign(document.createElement("button"), {
    id: "et-print-title-ok-btn",
    type: "button",
    className: "shell-action-pill active",
    textContent: t("et.common.ok")
  });
  okBtn.addEventListener("click", () => {
    const normalized = normalizePrintTitleRowsInput(inputEl.value);
    if (inputEl.value.trim() === "") ps.printTitleRows = undefined;
    else if (normalized) ps.printTitleRows = normalized;
    close();
    showCommandExecutionToast(en ? "Print title rows updated" : "顶端打印标题行已更新");
    onSaved?.();
  });
  row.append(clearBtn, cancelBtn, okBtn);
  return row;
}

function triggerVectorPdfDownloadInDom(pdfBytes: Uint8Array, sheetName: string): void {
  if (typeof document === "undefined" || typeof Blob === "undefined" || typeof URL === "undefined") return;
  if (typeof URL.createObjectURL !== "function") return;
  const safeFile = (sheetName || "Spreadsheet").replace(/[\\/:*?"<>|]+/g, "_");
  const blob = new Blob([new Uint8Array(pdfBytes)], { type: "application/pdf" });
  const blobUrl = URL.createObjectURL(blob);
  const link = Object.assign(document.createElement("a"), {
    href: blobUrl,
    download: `${safeFile}.pdf`
  });
  document.body.appendChild(link);
  link.click?.();
  link.remove();
  window.setTimeout?.(() => URL.revokeObjectURL(blobUrl), 1500);
}

function renderPreviewTableForPage(
  page: EtPhysicalPrintPage,
  sheet: EtWorksheetData,
  pagination: EtPrintPaginationResult,
  evalCtx: EtSheetEvalContext
): HTMLElement {
  const table = document.createElement("table");
  table.className = "et-print-preview-table";
  table.style.cssText = "border-collapse:collapse;width:100%;font-size:11px;background:#ffffff;";
  if (pagination.printHeadings) {
    table.appendChild(renderPreviewColHeadingsRow(page));
  }
  for (const rowTrack of page.rows) {
    const tr = document.createElement("tr");
    if (rowTrack.isRepeatedTitle) tr.dataset.repeatedTitle = "1";
    if (pagination.printHeadings) {
      const rh = Object.assign(document.createElement("th"), { textContent: String(rowTrack.rowNumber) });
      rh.style.cssText = "background:#f1f5f9;border:1px solid #cbd5e1;padding:2px 5px;text-align:center;color:#475569;font-weight:600;";
      tr.appendChild(rh);
    }
    for (const colTrack of page.cols) {
      tr.appendChild(renderPreviewSingleCell(sheet, rowTrack.rowNumber, colTrack.colIndex, pagination.printGridlines, evalCtx));
    }
    table.appendChild(tr);
  }
  return table;
}

function renderPreviewColHeadingsRow(page: EtPhysicalPrintPage): HTMLElement {
  const headTr = document.createElement("tr");
  const cornerTh = document.createElement("th");
  cornerTh.style.cssText = "background:#f1f5f9;border:1px solid #cbd5e1;width:28px;";
  headTr.appendChild(cornerTh);
  for (const colTrack of page.cols) {
    const th = Object.assign(document.createElement("th"), { textContent: colTrack.colLabel });
    th.style.cssText = "background:#f1f5f9;border:1px solid #cbd5e1;padding:2px 6px;text-align:center;color:#475569;font-weight:600;";
    headTr.appendChild(th);
  }
  return headTr;
}

function renderPreviewSingleCell(
  sheet: EtWorksheetData,
  rowNumber: number,
  colIndex: number,
  printGridlines: boolean,
  evalCtx: EtSheetEvalContext
): HTMLElement {
  const info = evaluateSheetCellForPrint(sheet, rowNumber, colIndex, evalCtx);
  const td = Object.assign(document.createElement("td"), { textContent: info.text });
  const gridBorder = printGridlines ? "1px solid #cbd5e1" : "1px solid transparent";
  td.style.cssText = `border:${gridBorder};padding:3px 6px;text-align:${info.align};vertical-align:${info.vAlign};`;
  if (info.style?.bgColor) td.style.background = info.style.bgColor;
  if (info.style?.color) td.style.color = info.style.color;
  else if (info.isError) td.style.color = "#dc2626";
  if (info.style?.isBold) td.style.fontWeight = "700";
  if (info.style?.isItalic) td.style.fontStyle = "italic";
  return td;
}

interface EtPreviewToolbarRefs {
  bar: HTMLElement;
  prevBtn: HTMLButtonElement;
  nextBtn: HTMLButtonElement;
  orientBtn: HTMLButtonElement;
  exportBtn: HTMLButtonElement;
  indicator: HTMLElement;
}

function buildPrintPreviewToolbarDom(): EtPreviewToolbarRefs {
  const en = isEnglishLocale();
  const bar = document.createElement("div");
  bar.style.cssText = "display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;padding-bottom:8px;border-bottom:1px solid #e2e8f0;";
  const navGroup = document.createElement("div");
  navGroup.style.cssText = "display:flex;align-items:center;gap:8px;";
  const prevBtn = Object.assign(document.createElement("button"), {
    id: "et-pp-prev-btn", type: "button", className: "shell-action-pill", textContent: en ? "Previous Page" : "上一页"
  });
  const indicator = Object.assign(document.createElement("span"), { id: "et-pp-page-indicator" });
  indicator.style.cssText = "font-weight:600;min-width:96px;text-align:center;";
  const nextBtn = Object.assign(document.createElement("button"), {
    id: "et-pp-next-btn", type: "button", className: "shell-action-pill", textContent: en ? "Next Page" : "下一页"
  });
  navGroup.append(prevBtn, indicator, nextBtn);

  const actionGroup = document.createElement("div");
  actionGroup.style.cssText = "display:flex;align-items:center;gap:8px;";
  const orientBtn = Object.assign(document.createElement("button"), {
    id: "et-pp-orientation-btn", type: "button", className: "shell-action-pill"
  });
  const exportBtn = Object.assign(document.createElement("button"), {
    id: "et-pp-export-pdf-btn", type: "button", className: "shell-action-pill active",
    textContent: en ? "Export Vector PDF" : "导出矢量 PDF"
  });
  actionGroup.append(orientBtn, exportBtn);
  bar.append(navGroup, actionGroup);
  return { bar, prevBtn, nextBtn, orientBtn, exportBtn, indicator };
}

export function openEtPrintPreviewModal(
  state: EtSpreadsheetState,
  onStateChanged?: () => void
): EtPrintPaginationResult {
  const sheet = state.sheets[state.activeSheetIndex] ?? state.sheets[0];
  let pagination = paginateEtWorksheetForPrint(state, sheet);
  if (typeof document === "undefined") return pagination;

  const en = isEnglishLocale();
  const { body } = createModalBackdropAndDialog(ET_PRINT_PREVIEW_MODAL_ID, en ? "Print Preview" : "打印预览", 780);
  const refs = buildPrintPreviewToolbarDom();
  const stage = Object.assign(document.createElement("div"), { id: "et-pp-paper-stage" });
  stage.style.cssText = "background:#e2e8f0;padding:16px;border-radius:6px;display:flex;justify-content:center;overflow:auto;min-height:360px;";
  body.append(refs.bar, stage);

  let pageCursor = 0;
  const evalCtx = buildSheetEvalContext(state);
  const rerenderStage = (): void => {
    const curEn = isEnglishLocale();
    pagination = paginateEtWorksheetForPrint(state, sheet);
    pageCursor = Math.max(0, Math.min(pageCursor, pagination.pages.length - 1));
    const page = pagination.pages[pageCursor];
    refs.indicator.textContent = curEn
      ? `Page ${page.pageNumber} of ${page.totalPages}`
      : `第 ${page.pageNumber} / ${page.totalPages} 页`;
    refs.prevBtn.disabled = pageCursor <= 0;
    refs.nextBtn.disabled = pageCursor >= pagination.pages.length - 1;
    refs.orientBtn.textContent = pagination.orientation === "landscape"
      ? (curEn ? "Orientation: Landscape" : "方向：横向")
      : (curEn ? "Orientation: Portrait" : "方向：纵向");
    renderPaperSheetIntoStage(stage, page, sheet, pagination, evalCtx);
  };
  bindPrintPreviewToolbarEvents(refs, state, sheet, () => pageCursor, (next) => { pageCursor = next; }, rerenderStage, onStateChanged);
  rerenderStage();
  return pagination;
}

function renderPaperSheetIntoStage(
  stage: HTMLElement,
  page: EtPhysicalPrintPage,
  sheet: EtWorksheetData,
  pagination: EtPrintPaginationResult,
  evalCtx: EtSheetEvalContext
): void {
  const curEn = isEnglishLocale();
  const paper = document.createElement("div");
  paper.className = "et-pp-paper-card";
  paper.dataset.orientation = page.orientation;
  paper.dataset.pageNumber = String(page.pageNumber);
  const cardWidthPx = page.orientation === "landscape" ? 680 : 500;
  const cardMinHeightPx = page.orientation === "landscape" ? 460 : 660;
  paper.style.cssText = `position:relative;overflow:hidden;width:${cardWidthPx}px;min-height:${cardMinHeightPx}px;background:#ffffff;box-shadow:0 4px 16px rgba(15,23,42,0.14);padding:24px;display:flex;flex-direction:column;justify-content:space-between;gap:12px;`;
  const topHeader = Object.assign(document.createElement("div"), { textContent: sheet.sheetName });
  topHeader.style.cssText = "font-size:11px;color:#64748b;text-align:center;border-bottom:1px solid #f1f5f9;padding-bottom:6px;";
  const tableWrap = document.createElement("div");
  tableWrap.appendChild(renderPreviewTableForPage(page, sheet, pagination, evalCtx));
  const footer = Object.assign(document.createElement("div"), {
    textContent: curEn ? `Page ${page.pageNumber} of ${page.totalPages}` : `第 ${page.pageNumber} 页，共 ${page.totalPages} 页`
  });
  footer.style.cssText = "font-size:11px;color:#64748b;text-align:center;padding-top:6px;";
  paper.append(topHeader, tableWrap, footer);
  const vdrWatermark = getActiveEditorWatermarkText().trim();
  if (vdrWatermark) {
    const wmOverlay = document.createElement("div");
    wmOverlay.className = "et-pp-watermark-overlay";
    wmOverlay.dataset.vdrWatermark = vdrWatermark;
    const wmUri = buildWatermarkSvgDataUri(vdrWatermark, false, true);
    wmOverlay.style.cssText = `position:absolute;inset:0;pointer-events:none;z-index:2;background-repeat:repeat;-webkit-print-color-adjust:exact;print-color-adjust:exact;background-image:url("${wmUri}");`;
    paper.appendChild(wmOverlay);
  }
  stage.replaceChildren(paper);
}

function bindPrintPreviewToolbarEvents(
  refs: EtPreviewToolbarRefs,
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  getCursor: () => number,
  setCursor: (idx: number) => void,
  rerender: () => void,
  onStateChanged?: () => void
): void {
  refs.prevBtn.addEventListener("click", () => {
    setCursor(Math.max(0, getCursor() - 1));
    rerender();
  });
  refs.nextBtn.addEventListener("click", () => {
    setCursor(getCursor() + 1);
    rerender();
  });
  refs.orientBtn.addEventListener("click", () => {
    const ps = ensureSheetPrintSetup(sheet);
    ps.orientation = ps.orientation === "landscape" ? "portrait" : "landscape";
    setCursor(0);
    rerender();
    onStateChanged?.();
  });
  refs.exportBtn.addEventListener("click", () => {
    const pdfBytes = exportEtStateToVectorPdfBytes(state);
    triggerVectorPdfDownloadInDom(pdfBytes, sheet.sheetName);
    showCommandExecutionToast(
      isEnglishLocale()
        ? `Exported native vector PDF (${pdfBytes.byteLength} bytes)`
        : `已导出原生矢量 PDF（${pdfBytes.byteLength} 字节）`
    );
  });
}

function isTextRotationOrientationCmd(norm: string): boolean {
  return (
    norm === "orientation_counterclockwise" ||
    norm === "orientation_clockwise" ||
    norm === "orientation_vertical" ||
    norm === "orientation_rotateup" ||
    norm === "orientation_rotatedown" ||
    norm === "orientation_normal" ||
    norm === "orientation_more"
  );
}

function handlePrintAreaOrTitleSubCmd(
  sheet: EtWorksheetData,
  selectionRect: EtNormalizedRect,
  norm: string,
  payloadValue: string | undefined,
  onRefresh: () => void
): boolean {
  const en = isEnglishLocale();
  const payloadLower = (payloadValue ?? "").trim().toLowerCase();
  if (norm === "clearprintarea" || norm === "rclearprintarea" || ((norm === "m_setprintarea" || norm === "setprintarea") && payloadLower.includes("clear"))) {
    const ps = ensureSheetPrintSetup(sheet);
    ps.printArea = undefined;
    showCommandExecutionToast(en ? "Print area cleared" : "已取消打印区域");
    onRefresh();
    return true;
  }
  if (norm === "m_setprintarea" || norm === "setprintarea" || norm === "rsetprintarea" || norm === "raddprintarea") {
    const ps = ensureSheetPrintSetup(sheet);
    const explicitArea = payloadValue && !payloadLower.includes("set") ? normalizePrintAreaRef(payloadValue) : undefined;
    ps.printArea = explicitArea ?? formatRectAsPrintArea(selectionRect);
    ps.showPageBreaks = true;
    ensureWorksheetRuntimeObjects(sheet).pageBreakPreview = true;
    showCommandExecutionToast(en ? `Print area set to ${ps.printArea}` : `已将打印区域设为 ${ps.printArea}`);
    onRefresh();
    return true;
  }
  if (norm === "printtitle" || norm === "printtitles") {
    const directSpec = payloadValue ? normalizePrintTitleRowsInput(payloadValue) : undefined;
    if (directSpec) {
      ensureSheetPrintSetup(sheet).printTitleRows = directSpec;
      onRefresh();
    } else if (typeof document === "undefined") {
      ensureSheetPrintSetup(sheet).printTitleRows ??= "$1:$1";
    } else {
      openEtPrintTitlesDialog(sheet, onRefresh);
    }
    return true;
  }
  return false;
}

function handleOrientationAndBreakPreviewSubCmd(
  sheet: EtWorksheetData,
  norm: string,
  payloadValue: string | undefined,
  onRefresh: () => void
): boolean {
  const isOrientCmd =
    !isTextRotationOrientationCmd(norm) &&
    (norm === "orientation" || norm === "pageorientation" || norm === "quickorientation" ||
     norm === "landscape" || norm === "portrait" || norm === "orientation_landscape" || norm === "orientation_portrait");
  if (isOrientCmd) {
    const ps = ensureSheetPrintSetup(sheet);
    const pLower = (payloadValue ?? "").toLowerCase();
    ps.orientation = norm.includes("landscape") || pLower.includes("landscape")
      ? "landscape"
      : norm.includes("portrait") || pLower.includes("portrait")
        ? "portrait"
        : ps.orientation === "landscape" ? "portrait" : "landscape";
    onRefresh();
    return true;
  }
  if (norm === "pagebreakpreview" || norm === "pagebreakpreviewinviewtab" || norm === "viewpagebreak" || norm === "pagepreviewswitch") {
    const ps = ensureSheetPrintSetup(sheet);
    ps.showPageBreaks = !ps.showPageBreaks;
    ensureWorksheetRuntimeObjects(sheet).pageBreakPreview = ps.showPageBreaks;
    onRefresh();
    return true;
  }
  if (norm === "normal" || norm === "normalview" || norm === "viewnormal") {
    if (sheet.printSetup) sheet.printSetup.showPageBreaks = false;
    ensureWorksheetRuntimeObjects(sheet).pageBreakPreview = false;
    onRefresh();
    return true;
  }
  return false;
}

export function handleEtPrintAndPageSetupCommand(
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  selectionRect: EtNormalizedRect,
  norm: string,
  payloadValue: string | undefined,
  onRefresh: () => void
): boolean {
  if (norm === "printpreview" || norm === "fileprintpreview") {
    openEtPrintPreviewModal(state, onRefresh);
    return true;
  }
  if (handlePrintAreaOrTitleSubCmd(sheet, selectionRect, norm, payloadValue, onRefresh)) return true;
  if (norm === "printgridlines") {
    const ps = ensureSheetPrintSetup(sheet);
    ps.printGridlines = payloadValue === "true" ? true : payloadValue === "false" ? false : !ps.printGridlines;
    onRefresh();
    return true;
  }
  if (norm === "printheadings") {
    const ps = ensureSheetPrintSetup(sheet);
    ps.printHeadings = payloadValue === "true" ? true : payloadValue === "false" ? false : !ps.printHeadings;
    onRefresh();
    return true;
  }
  return handleOrientationAndBreakPreviewSubCmd(sheet, norm, payloadValue, onRefresh);
}

function cssColorToPdfRgbTuple(cssColor?: string): [number, number, number] {
  if (!cssColor) return [0.12, 0.14, 0.16];
  const clean = cssColor.trim();
  if (clean.startsWith("#")) {
    const raw = clean.slice(1);
    const hex6 = raw.length === 3 ? `${raw[0]}${raw[0]}${raw[1]}${raw[1]}${raw[2]}${raw[2]}` : raw.slice(0, 6);
    const parsed = Number.parseInt(hex6, 16);
    if (Number.isFinite(parsed)) {
      return [
        Math.round((((parsed >> 16) & 255) / 255) * 1000) / 1000,
        Math.round((((parsed >> 8) & 255) / 255) * 1000) / 1000,
        Math.round(((parsed & 255) / 255) * 1000) / 1000
      ];
    }
  }
  const rgbMatch = clean.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (rgbMatch) {
    return [
      Math.round((Number(rgbMatch[1]) / 255) * 1000) / 1000,
      Math.round((Number(rgbMatch[2]) / 255) * 1000) / 1000,
      Math.round((Number(rgbMatch[3]) / 255) * 1000) / 1000
    ];
  }
  return [0.12, 0.14, 0.16];
}

function isAsciiPrintableString(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code > 0x7e) return false;
  }
  return true;
}

function escapePdfAsciiOperand(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

function encodeUtf16BeHexForCMap(text: string, glyphHexSet: Set<string>): string {
  const parts: string[] = [];
  for (let i = 0; i < text.length; i += 1) {
    const hi = text.charCodeAt(i);
    if (hi >= 0xd800 && hi <= 0xdbff) {
      const lo = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (lo >= 0xdc00 && lo <= 0xdfff) {
        const pairHex = `${hi.toString(16).toUpperCase().padStart(4, "0")}${lo.toString(16).toUpperCase().padStart(4, "0")}`;
        glyphHexSet.add(pairHex);
        parts.push(pairHex);
        i += 1;
      }
      continue;
    }
    if (hi >= 0xdc00 && hi <= 0xdfff) continue;
    if (hi < 0x20 || hi === 0x7f || hi === 0xfeff || hi === 0xfffe || hi === 0xffff) continue;
    const bmpHex = hi.toString(16).toUpperCase().padStart(4, "0");
    glyphHexSet.add(bmpHex);
    parts.push(bmpHex);
  }
  return `<${parts.join("") || "0020"}>`;
}

function estimateTextAdvanceWidthPt(text: string, fontSizePt: number): number {
  let width = 0;
  for (const symbol of text) {
    const cp = symbol.codePointAt(0) ?? 0x20;
    width += cp > 0x7f ? fontSizePt : fontSizePt * 0.54;
  }
  return width;
}

function emitVectorTextOp(
  ops: string[],
  text: string,
  xPt: number,
  yPt: number,
  fontSizePt: number,
  isBold: boolean,
  rgb: [number, number, number],
  glyphHexSet: Set<string>
): void {
  const clean = text.replace(/[\r\n\t]+/g, " ");
  if (!clean.trim()) return;
  const rx = Math.round(xPt * 100) / 100;
  const ry = Math.round(yPt * 100) / 100;
  const rSize = Math.round(fontSizePt * 100) / 100;
  const colorOp = `${rgb[0]} ${rgb[1]} ${rgb[2]} rg`;
  if (isAsciiPrintableString(clean)) {
    const fontKey = isBold ? "/F1B" : "/F1";
    ops.push(`BT ${fontKey} ${rSize} Tf ${colorOp} 1 0 0 1 ${rx} ${ry} Tm (${escapePdfAsciiOperand(clean)}) Tj ET`);
  } else {
    const hexToken = encodeUtf16BeHexForCMap(clean, glyphHexSet);
    ops.push(`BT /F2 ${rSize} Tf ${colorOp} 1 0 0 1 ${rx} ${ry} Tm ${hexToken} Tj ET`);
  }
}

function emitPdfHeadingStrips(
  ops: string[],
  page: EtPhysicalPrintPage,
  originXPt: number,
  originTopYPt: number,
  glyphHexSet: Set<string>
): { dataStartXPt: number; dataTopYPt: number } {
  const cornerBottomY = Math.round((originTopYPt - COL_HEADER_HEIGHT_PT) * 100) / 100;
  ops.push(`q 0.945 0.961 0.976 rg ${originXPt} ${cornerBottomY} ${ROW_HEADER_WIDTH_PT} ${COL_HEADER_HEIGHT_PT} re f Q`);
  ops.push(`q 0.78 0.82 0.87 RG 0.5 w ${originXPt} ${cornerBottomY} ${ROW_HEADER_WIDTH_PT} ${COL_HEADER_HEIGHT_PT} re S Q`);

  let colX = originXPt + ROW_HEADER_WIDTH_PT;
  for (const col of page.cols) {
    const rx = Math.round(colX * 100) / 100;
    ops.push(`q 0.945 0.961 0.976 rg ${rx} ${cornerBottomY} ${col.widthPt} ${COL_HEADER_HEIGHT_PT} re f Q`);
    ops.push(`q 0.78 0.82 0.87 RG 0.5 w ${rx} ${cornerBottomY} ${col.widthPt} ${COL_HEADER_HEIGHT_PT} re S Q`);
    const labelX = rx + Math.max(2, (col.widthPt - col.colLabel.length * 5.2) / 2);
    emitVectorTextOp(ops, col.colLabel, labelX, cornerBottomY + 4.5, 8.5, true, [0.28, 0.33, 0.41], glyphHexSet);
    colX += col.widthPt;
  }
  let rowTopY = cornerBottomY;
  for (const row of page.rows) {
    const bottomY = Math.round((rowTopY - row.heightPt) * 100) / 100;
    ops.push(`q 0.945 0.961 0.976 rg ${originXPt} ${bottomY} ${ROW_HEADER_WIDTH_PT} ${row.heightPt} re f Q`);
    ops.push(`q 0.78 0.82 0.87 RG 0.5 w ${originXPt} ${bottomY} ${ROW_HEADER_WIDTH_PT} ${row.heightPt} re S Q`);
    const rText = String(row.rowNumber);
    const labelX = originXPt + Math.max(2, (ROW_HEADER_WIDTH_PT - rText.length * 4.8) / 2);
    emitVectorTextOp(ops, rText, labelX, bottomY + row.heightPt / 2 - 3, 8.5, false, [0.28, 0.33, 0.41], glyphHexSet);
    rowTopY = bottomY;
  }
  return { dataStartXPt: originXPt + ROW_HEADER_WIDTH_PT, dataTopYPt: cornerBottomY };
}

function emitPdfSingleGridCell(
  ops: string[],
  info: EtEvaluatedCellRenderInfo,
  xPt: number,
  topYPt: number,
  widthPt: number,
  heightPt: number,
  printGridlines: boolean,
  glyphHexSet: Set<string>
): void {
  const rx = Math.round(xPt * 100) / 100;
  const bottomY = Math.round((topYPt - heightPt) * 100) / 100;
  if (info.style?.bgColor && info.style.bgColor !== "transparent" && info.style.bgColor !== "none") {
    const bg = cssColorToPdfRgbTuple(info.style.bgColor);
    ops.push(`q ${bg[0]} ${bg[1]} ${bg[2]} rg ${rx} ${bottomY} ${widthPt} ${heightPt} re f Q`);
  }
  if (printGridlines) {
    ops.push(`q 0.82 0.85 0.9 RG 0.5 w ${rx} ${bottomY} ${widthPt} ${heightPt} re S Q`);
  }
  if (info.style?.hasBorder || info.style?.borderTop || info.style?.borderBottom || info.style?.borderLeft || info.style?.borderRight) {
    ops.push(`q 0.12 0.14 0.16 RG 0.75 w ${rx} ${bottomY} ${widthPt} ${heightPt} re S Q`);
  }
  if (!info.text) return;
  const fontSizePt = Math.max(6, Math.min(24, info.style?.fontSizePt ?? 10));
  const textWidthPt = estimateTextAdvanceWidthPt(info.text, fontSizePt);
  const indentPt = (info.style?.indentLevel ?? 0) * 8;
  const textX = info.align === "center"
    ? rx + Math.max(2, (widthPt - textWidthPt) / 2)
    : info.align === "right"
      ? rx + Math.max(2, widthPt - textWidthPt - 4)
      : rx + 4 + indentPt;
  const textY = info.vAlign === "top"
    ? topYPt - fontSizePt - 2.5
    : info.vAlign === "bottom"
      ? bottomY + 3.5
      : topYPt - heightPt / 2 - fontSizePt * 0.32;
  const fg = info.style?.color ? cssColorToPdfRgbTuple(info.style.color) : info.isError ? [0.86, 0.15, 0.15] as [number, number, number] : [0.08, 0.1, 0.14] as [number, number, number];
  emitVectorTextOp(ops, info.text, textX, textY, fontSizePt, Boolean(info.style?.isBold), fg, glyphHexSet);
}

function emitPdfDiagonalWatermarkOps(
  ops: string[],
  pageWidthPt: number,
  pageHeightPt: number,
  watermarkText: string,
  glyphHexSet: Set<string>
): void {
  const cleanWm = watermarkText.replace(/[\r\n\t]+/g, " ").trim();
  if (!cleanWm) return;
  const xPos = Math.max(48, Math.round(pageWidthPt * 0.16 * 100) / 100);
  const yRatios = [0.24, 0.52, 0.80];
  for (const ratioVal of yRatios) {
    const yPos = Math.round(pageHeightPt * ratioVal * 100) / 100;
    if (isAsciiPrintableString(cleanWm)) {
      ops.push(
        `q /GSwm gs 0.42 0.48 0.56 rg BT /F1B 22 Tf 0.9135 0.4067 -0.4067 0.9135 ${xPos} ${yPos} Tm (${escapePdfAsciiOperand(cleanWm)}) Tj ET Q`
      );
    } else {
      const hexToken = encodeUtf16BeHexForCMap(cleanWm, glyphHexSet);
      ops.push(
        `q /GSwm gs 0.42 0.48 0.56 rg BT /F2 22 Tf 0.9135 0.4067 -0.4067 0.9135 ${xPos} ${yPos} Tm ${hexToken} Tj ET Q`
      );
    }
  }
}

function buildEtPdfPageContentStream(
  page: EtPhysicalPrintPage,
  sheet: EtWorksheetData,
  pagination: EtPrintPaginationResult,
  evalCtx: EtSheetEvalContext,
  glyphHexSet: Set<string>,
  watermarkText: string
): string {
  const ops: string[] = [];
  const en = isEnglishLocale();
  const headerY = page.pageHeightPt - 26;
  emitVectorTextOp(ops, sheet.sheetName, MARGIN_X_PT, headerY, 9.5, true, [0.28, 0.33, 0.41], glyphHexSet);
  const footerLabel = en ? `Page ${page.pageNumber} of ${page.totalPages}` : `第 ${page.pageNumber} / ${page.totalPages} 页`;
  const footerX = Math.max(MARGIN_X_PT, (page.pageWidthPt - estimateTextAdvanceWidthPt(footerLabel, 8.5)) / 2);
  emitVectorTextOp(ops, footerLabel, footerX, 20, 8.5, false, [0.39, 0.45, 0.55], glyphHexSet);

  const originTopY = page.pageHeightPt - MARGIN_Y_PT;
  const { dataStartXPt, dataTopYPt } = pagination.printHeadings
    ? emitPdfHeadingStrips(ops, page, MARGIN_X_PT, originTopY, glyphHexSet)
    : { dataStartXPt: MARGIN_X_PT, dataTopYPt: originTopY };

  let cursorTopY = dataTopYPt;
  for (const rowTrack of page.rows) {
    let cursorX = dataStartXPt;
    for (const colTrack of page.cols) {
      const cellInfo = evaluateSheetCellForPrint(sheet, rowTrack.rowNumber, colTrack.colIndex, evalCtx);
      emitPdfSingleGridCell(ops, cellInfo, cursorX, cursorTopY, colTrack.widthPt, rowTrack.heightPt, pagination.printGridlines, glyphHexSet);
      cursorX += colTrack.widthPt;
    }
    cursorTopY = Math.round((cursorTopY - rowTrack.heightPt) * 100) / 100;
  }
  if (watermarkText) {
    emitPdfDiagonalWatermarkOps(ops, page.pageWidthPt, page.pageHeightPt, watermarkText, glyphHexSet);
  }
  return ops.join("\n");
}

function buildUtf16BeToUnicodeCMap(glyphHexSet: ReadonlySet<string>): string {
  const sorted = Array.from(glyphHexSet).sort((leftHex, rightHex) =>
    leftHex.length !== rightHex.length ? leftHex.length - rightHex.length : leftHex.localeCompare(rightHex)
  );
  if (sorted.length === 0) sorted.push("0020");
  const sections: string[] = [];
  for (let i = 0; i < sorted.length; i += CMAP_CHUNK_SIZE) {
    const batch = sorted.slice(i, i + CMAP_CHUNK_SIZE);
    const lines = batch.map((hexToken) => `<${hexToken}> <${hexToken}>`);
    sections.push(`${batch.length} beginbfchar\n${lines.join("\n")}\nendbfchar`);
  }
  return [
    "/CIDInit /ProcSet findresource begin",
    "12 dict begin",
    "begincmap",
    "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def",
    "/CMapName /Adobe-Identity-UCS def",
    "/CMapType 2 def",
    "3 begincodespacerange",
    "<0000> <D7FF>",
    "<D800DC00> <DBFFDFFF>",
    "<E000> <FFFF>",
    "endcodespacerange",
    ...sections,
    "endcmap",
    "CMapName currentdict /CMap defineresource pop",
    "end",
    "end"
  ].join("\n");
}

function assemblePdf14BinaryWithExactXref(objectBodies: readonly string[]): Uint8Array {
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [0];
  let byteOffset = 0;
  const appendAscii = (segment: string): void => {
    const bytes = encoder.encode(segment);
    chunks.push(bytes);
    byteOffset += bytes.byteLength;
  };
  appendAscii("%PDF-1.4\n");
  objectBodies.forEach((body, idx) => {
    offsets.push(byteOffset);
    appendAscii(`${idx + 1} 0 obj\n${body}\nendobj\n`);
  });
  const xrefStartOffset = byteOffset;
  const sizeCount = objectBodies.length + 1;
  appendAscii(`xref\n0 ${sizeCount}\n0000000000 65535 f \n`);
  for (let objNum = 1; objNum < offsets.length; objNum += 1) {
    appendAscii(`${String(offsets[objNum]).padStart(10, "0")} 00000 n \n`);
  }
  appendAscii(`trailer\n<< /Size ${sizeCount} /Root 1 0 R >>\nstartxref\n${xrefStartOffset}\n%%EOF\n`);

  const output = new Uint8Array(byteOffset);
  let cursor = 0;
  for (const part of chunks) {
    output.set(part, cursor);
    cursor += part.byteLength;
  }
  return output;
}

export function exportEtStateToVectorPdfBytes(state: EtSpreadsheetState, watermarkOverride?: string): Uint8Array {
  const sheet = state.sheets[state.activeSheetIndex] ?? state.sheets[0];
  const pagination = paginateEtWorksheetForPrint(state, sheet);
  const evalCtx = buildSheetEvalContext(state);
  const effectiveWatermark = (watermarkOverride ?? getActiveEditorWatermarkText()).trim();
  const glyphHexSet = new Set<string>(["0020"]);
  const pageStreams = pagination.pages.map((pg) =>
    buildEtPdfPageContentStream(pg, sheet, pagination, evalCtx, glyphHexSet, effectiveWatermark)
  );
  const cmapStream = buildUtf16BeToUnicodeCMap(glyphHexSet);
  const encoder = new TextEncoder();
  const cmapByteLength = encoder.encode(cmapStream).byteLength;
  const firstPageObjId = 9;
  const pageKidRefs = pagination.pages.map((_pg, idx) => `${firstPageObjId + idx * 2} 0 R`).join(" ");

  const objects: string[] = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${pageKidRefs}] /Count ${pagination.pages.length} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>",
    "<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UTF16-H /DescendantFonts [6 0 R] /ToUnicode 7 0 R >>",
    "<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 4 >> /DW 1000 >>",
    `<< /Length ${cmapByteLength} >>\nstream\n${cmapStream}\nendstream`,
    "<< /Type /ExtGState /ca 0.18 /CA 0.18 >>"
  ];
  pageStreams.forEach((streamText, idx) => {
    const pg = pagination.pages[idx];
    const contentObjId = firstPageObjId + idx * 2 + 1;
    const streamByteLength = encoder.encode(streamText).byteLength;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pg.pageWidthPt} ${pg.pageHeightPt}] /Resources << /Font << /F1 3 0 R /F1B 4 0 R /F2 5 0 R >> /ExtGState << /GSwm 8 0 R >> >> /Contents ${contentObjId} 0 R >>`
    );
    objects.push(`<< /Length ${streamByteLength} >>\nstream\n${streamText}\nendstream`);
  });
  return assemblePdf14BinaryWithExactXref(objects);
}

interface PdfPageIncrementalEntry {
  pageObjId: number;
  pageDict: string;
  widthPt: number;
  heightPt: number;
}

function parsePdfPagesForWatermarkStamp(latinPdf: string): {
  prevXrefOffset: number;
  rootRef: string;
  nextObjId: number;
  pages: PdfPageIncrementalEntry[];
} | null {
  const xrefMatches = Array.from(latinPdf.matchAll(/startxref\s+(\d+)\s*%%EOF/g));
  const rootMatches = Array.from(latinPdf.matchAll(/\/Root\s+(\d+\s+\d+\s+R)/g));
  const lastXref = xrefMatches[xrefMatches.length - 1];
  const lastRoot = rootMatches[rootMatches.length - 1];
  if (!lastXref || !lastRoot) return null;
  let nextObjId = 6;
  for (const objHit of latinPdf.matchAll(/(?:^|\r|\n)(\d+)\s+0\s+obj\b/g)) {
    const parsedId = Number.parseInt(objHit[1], 10);
    if (Number.isFinite(parsedId) && parsedId >= nextObjId) nextObjId = parsedId + 1;
  }
  const pageMap = new Map<number, PdfPageIncrementalEntry>();
  for (const pageHit of latinPdf.matchAll(/(?:^|\r|\n)(\d+)\s+0\s+obj\s*(<<[\s\S]*?>>)\s*endobj/g)) {
    const dictBody = pageHit[2];
    if (!/\/Type\s*\/Page\b/.test(dictBody)) continue;
    const pageObjId = Number.parseInt(pageHit[1], 10);
    const boxHit = dictBody.match(/\/MediaBox\s*\[\s*0\s+0\s+([\d.]+)\s+([\d.]+)\s*\]/);
    pageMap.set(pageObjId, {
      pageObjId,
      pageDict: dictBody,
      widthPt: boxHit ? Number.parseFloat(boxHit[1]) || 842 : 842,
      heightPt: boxHit ? Number.parseFloat(boxHit[2]) || 595 : 595
    });
  }
  if (pageMap.size === 0) return null;
  return {
    prevXrefOffset: Number.parseInt(lastXref[1], 10),
    rootRef: lastRoot[1],
    nextObjId,
    pages: Array.from(pageMap.values())
  };
}

function rewritePageDictWithWatermarkResources(
  pageDict: string,
  wmStreamObjId: number,
  gsObjId: number,
  helvFontObjId: number,
  cjkFontObjId: number
): string {
  let updated = pageDict.includes("/Contents [")
    ? pageDict.replace(/\/Contents\s*\[([^\]]*)\]/, `/Contents [$1 ${wmStreamObjId} 0 R]`)
    : pageDict.replace(/\/Contents\s+(\d+\s+0\s+R)/, `/Contents [$1 ${wmStreamObjId} 0 R]`);
  updated = updated.replace(
    /\/Font\s*<</,
    `/Font << /FVdrAsc ${helvFontObjId} 0 R /FVdrCjk ${cjkFontObjId} 0 R `
  );
  if (/\/ExtGState\s*<</.test(updated)) {
    updated = updated.replace(/\/ExtGState\s*<</, `/ExtGState << /GSVdrWm ${gsObjId} 0 R `);
  } else {
    updated = updated.replace(/\/Resources\s*<</, `/Resources << /ExtGState << /GSVdrWm ${gsObjId} 0 R >> `);
  }
  return updated;
}

function buildOverlayWatermarkStreamOps(
  widthPt: number,
  heightPt: number,
  watermarkText: string,
  glyphHexSet: Set<string>
): string {
  const cleanWm = watermarkText.replace(/[\r\n\t]+/g, " ").trim();
  const xPos = Math.max(48, Math.round(widthPt * 0.16 * 100) / 100);
  const ops: string[] = [];
  for (const ratioVal of [0.25, 0.55, 0.82]) {
    const yPos = Math.round(heightPt * ratioVal * 100) / 100;
    if (isAsciiPrintableString(cleanWm)) {
      ops.push(
        `q /GSVdrWm gs 0.42 0.48 0.56 rg BT /FVdrAsc 22 Tf 0.9135 0.4067 -0.4067 0.9135 ${xPos} ${yPos} Tm (${escapePdfAsciiOperand(cleanWm)}) Tj ET Q`
      );
    } else {
      const hexToken = encodeUtf16BeHexForCMap(cleanWm, glyphHexSet);
      ops.push(
        `q /GSVdrWm gs 0.42 0.48 0.56 rg BT /FVdrCjk 22 Tf 0.9135 0.4067 -0.4067 0.9135 ${xPos} ${yPos} Tm ${hexToken} Tj ET Q`
      );
    }
  }
  return ops.join("\n");
}

export function stampPdf14BytesWithDiagonalWatermark(pdfBytes: Uint8Array, watermarkText: string): Uint8Array {
  const cleanWm = watermarkText.trim();
  if (!cleanWm || pdfBytes.byteLength < 32) return pdfBytes;
  const parsedInfo = parsePdfPagesForWatermarkStamp(new TextDecoder("latin1").decode(pdfBytes));
  if (!parsedInfo) return pdfBytes;
  const encoder = new TextEncoder();
  let allocObjId = parsedInfo.nextObjId;
  const gsObjId = allocObjId++;
  const helvFontObjId = allocObjId++;
  const cjkDescObjId = allocObjId++;
  const cjkCMapObjId = allocObjId++;
  const cjkFontObjId = allocObjId++;
  const wmGlyphHex = new Set<string>(["0020"]);
  const entries: Array<{ objId: number; body: string }> = [
    { objId: gsObjId, body: "<< /Type /ExtGState /ca 0.18 /CA 0.18 >>" },
    { objId: helvFontObjId, body: "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>" },
    { objId: cjkDescObjId, body: "<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 4 >> /DW 1000 >>" },
    { objId: cjkFontObjId, body: `<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UTF16-H /DescendantFonts [${cjkDescObjId} 0 R] /ToUnicode ${cjkCMapObjId} 0 R >>` }
  ];
  for (const pageEntry of parsedInfo.pages) {
    const wmStreamObjId = allocObjId++;
    const wmOps = buildOverlayWatermarkStreamOps(pageEntry.widthPt, pageEntry.heightPt, cleanWm, wmGlyphHex);
    const wmLen = encoder.encode(wmOps).byteLength;
    entries.push({ objId: wmStreamObjId, body: `<< /Length ${wmLen} >>\nstream\n${wmOps}\nendstream` });
    entries.push({
      objId: pageEntry.pageObjId,
      body: rewritePageDictWithWatermarkResources(pageEntry.pageDict, wmStreamObjId, gsObjId, helvFontObjId, cjkFontObjId)
    });
  }
  const wmCMapText = buildUtf16BeToUnicodeCMap(wmGlyphHex);
  const wmCMapLen = encoder.encode(wmCMapText).byteLength;
  entries.push({ objId: cjkCMapObjId, body: `<< /Length ${wmCMapLen} >>\nstream\n${wmCMapText}\nendstream` });
  return appendIncrementalPdfUpdate(pdfBytes, entries, allocObjId, parsedInfo.rootRef, parsedInfo.prevXrefOffset, encoder);
}

function appendIncrementalPdfUpdate(
  baseBytes: Uint8Array,
  entries: ReadonlyArray<{ objId: number; body: string }>,
  totalSize: number,
  rootRef: string,
  prevXrefOffset: number,
  encoder: TextEncoder
): Uint8Array {
  const sortedEntries = [...entries].sort((leftItem, rightItem) => leftItem.objId - rightItem.objId);
  const chunks: Uint8Array[] = [baseBytes];
  let cursorOffset = baseBytes.byteLength;
  const pushSegment = (segmentText: string): void => {
    const segBytes = encoder.encode(segmentText);
    chunks.push(segBytes);
    cursorOffset += segBytes.byteLength;
  };
  if (baseBytes[baseBytes.byteLength - 1] !== 0x0a) pushSegment("\n");
  const xrefRows: string[] = ["xref\n"];
  for (const entryItem of sortedEntries) {
    const startOff = cursorOffset;
    pushSegment(`${entryItem.objId} 0 obj\n${entryItem.body}\nendobj\n`);
    xrefRows.push(`${entryItem.objId} 1\n${String(startOff).padStart(10, "0")} 00000 n \n`);
  }
  const newXrefOffset = cursorOffset;
  pushSegment(
    `${xrefRows.join("")}trailer\n<< /Size ${totalSize} /Root ${rootRef} /Prev ${prevXrefOffset} >>\nstartxref\n${newXrefOffset}\n%%EOF\n`
  );
  const merged = new Uint8Array(cursorOffset);
  let writePos = 0;
  for (const partBytes of chunks) {
    merged.set(partBytes, writePos);
    writePos += partBytes.byteLength;
  }
  return merged;
}
