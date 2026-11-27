/**
 * 电子表格 (ET) 自动筛选范围解析、单元格格式化值提取与日期/百分比比较纯函数模块（零 UI 循环依赖）
 */

import { parseStringToExcelSerial1900 } from "./EtCellInputAndDateSystem";
import { findLastUnquotedBangIndex } from "./EtSheetNameAndTableRefHelper";
import {
  buildCellCoordString,
  buildUnifiedFormulaCalcOptions,
  evaluateFormulaCellWithAst,
  formatEtCellDisplayByNumFmt,
  parseCellCoordString
} from "./EtFormulaEvaluator";
import type { EtNormalizedRect, EtWorksheetData } from "./EtSpreadsheetCanvas";

const MAX_REGION_EXPAND_COL_INDEX = 255;
const MAX_REGION_EXPAND_ROW_NUMBER = 5000;

export interface EtAutoFilterBounds {
  headerRow: number;
  dataStartRow: number;
  dataEndRow: number;
  minCol: number;
  maxCol: number;
}

export function resolveSheetAutoFilterBounds(
  sheet: EtWorksheetData,
  fallbackMaxRows = 50,
  fallbackMaxCols = 16
): EtAutoFilterBounds {
  let maxCellRow = Math.max(1, fallbackMaxRows);
  let maxCellCol = Math.max(0, fallbackMaxCols - 1);
  for (const key of Object.keys(sheet.cells)) {
    const pos = parseCellCoordString(key);
    if (pos) {
      if (pos.row > maxCellRow) maxCellRow = pos.row;
      if (pos.col > maxCellCol) maxCellCol = pos.col;
    }
  }
  if (sheet.autoFilterRef) {
    const bangIdx = findLastUnquotedBangIndex(sheet.autoFilterRef);
    const coordPart = (bangIdx >= 0 ? sheet.autoFilterRef.slice(bangIdx + 1) : sheet.autoFilterRef).replace(/\$/g, "").toUpperCase();
    const parts = coordPart.split(":");
    const p1 = parseCellCoordString(parts[0] ?? "");
    const p2 = parseCellCoordString(parts[1] ?? parts[0] ?? "");
    if (p1 && p2) {
      const minR = Math.min(p1.row, p2.row);
      const maxR = Math.max(p1.row, p2.row);
      return {
        headerRow: minR,
        dataStartRow: minR + 1,
        dataEndRow: maxR,
        minCol: Math.min(p1.col, p2.col),
        maxCol: Math.max(p1.col, p2.col)
      };
    }
  }
  return { headerRow: 1, dataStartRow: 2, dataEndRow: maxCellRow, minCol: 0, maxCol: maxCellCol };
}

function hasNonEmptyCellOnRowSpan(sheet: EtWorksheetData, rowNum: number, minCol: number, maxCol: number): boolean {
  for (let colIdx = minCol; colIdx <= maxCol; colIdx += 1) {
    if ((sheet.cells[buildCellCoordString(rowNum, colIdx)] ?? "").trim() !== "") return true;
  }
  return false;
}

function hasNonEmptyCellOnColSpan(sheet: EtWorksheetData, colIdx: number, minRow: number, maxRow: number): boolean {
  for (let rowNum = minRow; rowNum <= maxRow; rowNum += 1) {
    if ((sheet.cells[buildCellCoordString(rowNum, colIdx)] ?? "").trim() !== "") return true;
  }
  return false;
}

export function inferAutoFilterRefFromSelection(sheet: EtWorksheetData, selRect: EtNormalizedRect): string | undefined {
  if (selRect.maxCol > selRect.minCol) {
    let endRow = selRect.maxRow;
    if (endRow === selRect.minRow) {
      while (hasNonEmptyCellOnRowSpan(sheet, endRow + 1, selRect.minCol, selRect.maxCol)) endRow += 1;
    }
    return `${buildCellCoordString(selRect.minRow, selRect.minCol)}:${buildCellCoordString(endRow, selRect.maxCol)}`;
  }
  let { minRow, maxRow, minCol, maxCol } = selRect;
  let expanded = true;
  while (expanded) {
    expanded = false;
    while (minCol > 0 && hasNonEmptyCellOnColSpan(sheet, minCol - 1, minRow, maxRow)) { minCol -= 1; expanded = true; }
    while (maxCol < MAX_REGION_EXPAND_COL_INDEX && hasNonEmptyCellOnColSpan(sheet, maxCol + 1, minRow, maxRow)) { maxCol += 1; expanded = true; }
    while (minRow > 1 && hasNonEmptyCellOnRowSpan(sheet, minRow - 1, minCol, maxCol)) { minRow -= 1; expanded = true; }
    while (maxRow < MAX_REGION_EXPAND_ROW_NUMBER && hasNonEmptyCellOnRowSpan(sheet, maxRow + 1, minCol, maxCol)) { maxRow += 1; expanded = true; }
  }
  if (minRow === 1 && minCol === 0) return undefined;
  return `${buildCellCoordString(minRow, minCol)}:${buildCellCoordString(maxRow, maxCol)}`;
}

export function formatSheetCellForAutoFilter(
  coord: string,
  sheet: EtWorksheetData,
  allSheetsMap?: Record<string, Record<string, string>>,
  definedNames?: Readonly<Record<string, string>>,
  allSheets?: readonly EtWorksheetData[]
): string {
  const normCoord = coord.trim().toUpperCase();
  const rawCell = sheet.cells[normCoord] ?? sheet.cells[coord] ?? "";
  if (rawCell.startsWith("'")) return rawCell.slice(1).trim();
  const calcOpts = buildUnifiedFormulaCalcOptions(sheet, allSheets);
  const rawEval = evaluateFormulaCellWithAst(normCoord, sheet.cells, false, 0, allSheetsMap, definedNames, calcOpts);
  const trimmedEval = rawEval.trim();
  if (!trimmedEval) return "";
  const cellStyle = sheet.styles?.[normCoord] ?? sheet.styles?.[coord];
  if (!cellStyle || (!cellStyle.numFmt && !cellStyle.rawNumFmtCode)) return trimmedEval;
  return formatEtCellDisplayByNumFmt(trimmedEval, cellStyle.numFmt, cellStyle.decimalPlaces, cellStyle.rawNumFmtCode).formattedText.trim();
}

export function parseComparableFilterScalar(rawText: string): { kind: "num" | "date" | "none"; value: number } {
  const trimmed = rawText.trim();
  if (!trimmed) return { kind: "none", value: Number.NaN };
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)%$/.test(trimmed)) {
    const pctVal = Number(trimmed.slice(0, -1)) / 100;
    return Number.isFinite(pctVal) ? { kind: "num", value: pctVal } : { kind: "none", value: Number.NaN };
  }
  if (/[-/年月日]/.test(trimmed) && !/^[+-]?\d/.test(trimmed.replace(/^\d{4}/, ""))) {
    const serial = parseStringToExcelSerial1900(trimmed);
    if (serial !== null) return { kind: "date", value: serial };
  }
  if (/^\d{4}[-/]\d{1,2}[-/]\d{1,2}/.test(trimmed)) {
    const serial = parseStringToExcelSerial1900(trimmed);
    if (serial !== null) return { kind: "date", value: serial };
  }
  const cleaned = trimmed.replace(/,/g, "").replace(/^[¥$]\s*/, "");
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(cleaned)) {
    const [mantissa] = cleaned.replace(/^[+-]/, "").split(/[eE]/);
    const sigDigits = (mantissa ?? "").replace(".", "").replace(/^0+/, "");
    if (sigDigits.length <= 15) {
      const parsed = Number(cleaned);
      if (Number.isFinite(parsed)) return { kind: "num", value: parsed };
    }
  }
  return { kind: "none", value: Number.NaN };
}
