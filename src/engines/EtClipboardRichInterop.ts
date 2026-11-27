/**
 * 电子表格 (ET) CSV / TSV / 跨应用 HTML 富文本剪贴板互操作引擎
 * 对齐 17.5：支持 Excel / 电子表格 / 网页直接复制粘贴表格结构（含合并单元格、样式、公式相对引用移位与选择性粘贴运算）
 */

import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { t } from "../i18n";
import {
  buildCellCoordString,
  buildUnifiedFormulaCalcOptions,
  evaluateFormulaCellWithAst,
  isSafeLosslessNumericLiteral,
  parseCellCoordString,
  shiftFormulaReferences
} from "./EtFormulaEvaluator";
import { addSubWithExcelPrecision15, normalizeExcelPrecision15 } from "./EtOoxmlNumFmtFormatter";
import {
  checkBatchCellsStopValidation,
  clearMergedSubCellResiduals,
  transposeCellStyleBorders
} from "./EtValidationAndTransposeHelper";
import type { EtCellStyle, EtMergeSpan, EtWorksheetData } from "./EtSpreadsheetCanvas";

export type EtRichPasteMode =
  | "all"
  | "values"
  | "formulas"
  | "formats"
  | "add"
  | "subtract"
  | "multiply"
  | "divide";

export interface IEtInterchangeCell {
  rowOffset: number;
  colOffset: number;
  sourceRow?: number;
  sourceCol?: number;
  rawTextOrFormula: string;
  evaluatedText: string;
  style?: EtCellStyle;
  rowSpan?: number;
  colSpan?: number;
}

export interface IEtInterchangeGrid {
  rowCount: number;
  colCount: number;
  sourceStartRow?: number;
  sourceStartCol?: number;
  cells: IEtInterchangeCell[];
}

export function parseRfc4180DelimitedGrid(content: string, explicitDelimiter?: "," | "\t"): string[][] {
  const delimiter = explicitDelimiter ?? (content.includes("\t") ? "\t" : ",");
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentCell = "";
  let isInQuotes = false;

  for (let i = 0; i < content.length; i += 1) {
    const ch = content[i];
    if (isInQuotes) {
      if (ch === '"' && content[i + 1] === '"') {
        currentCell += '"';
        i += 1;
      } else if (ch === '"') {
        isInQuotes = false;
      } else {
        currentCell += ch;
      }
      continue;
    }
    if (ch === '"') {
      isInQuotes = true;
    } else if (ch === delimiter) {
      currentRow.push(currentCell);
      currentCell = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && content[i + 1] === "\n") i += 1;
      currentRow.push(currentCell);
      if (currentRow.some((item) => item.length > 0)) rows.push(currentRow);
      currentRow = [];
      currentCell = "";
    } else {
      currentCell += ch;
    }
  }
  currentRow.push(currentCell);
  if (currentRow.some((item) => item.length > 0)) rows.push(currentRow);
  return rows;
}

export function serializeGridToDelimitedText(rows: readonly (readonly string[])[], delimiter: "," | "\t" = ","): string {
  return rows
    .map((rowItems) =>
      rowItems
        .map((cellText) => {
          const shouldQuote = cellText.includes(delimiter) || cellText.includes('"') || cellText.includes("\n");
          return shouldQuote ? `"${cellText.replace(/"/g, '""')}"` : cellText;
        })
        .join(delimiter)
    )
    .join("\n");
}

export const MAX_CLIPBOARD_PASTE_ROWS = 2000;
export const MAX_CLIPBOARD_PASTE_COLS = 120;
export const MAX_CLIPBOARD_MERGE_SPAN = 500;

const SAFE_CSS_COLOR_VALUE_RE =
  /^(?:#[0-9a-fA-F]{3,8}|(?:rgba?|hsla?)\(\s*[\d.,%\s/]+\)|[a-zA-Z]{3,24})$/;

function sanitizeClipboardCssColor(rawColor: string | undefined, disallowTransparent = false): string | undefined {
  const trimmed = (rawColor ?? "").trim();
  if (!trimmed || !SAFE_CSS_COLOR_VALUE_RE.test(trimmed)) return undefined;
  if (disallowTransparent && trimmed.toLowerCase() === "transparent") return undefined;
  return trimmed;
}

function escapeClipboardHtmlAttr(rawVal: string): string {
  return rawVal
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function clampClipboardSpan(rawSpan: number, maxSpanLimit: number): number {
  if (!Number.isFinite(rawSpan) || rawSpan <= 1) return 1;
  return Math.max(1, Math.min(MAX_CLIPBOARD_MERGE_SPAN, maxSpanLimit, Math.floor(rawSpan)));
}

function extractInlineStyleFromTd(tdEl: HTMLElement): EtCellStyle {
  const styleOut: EtCellStyle = {};
  const css = tdEl.style;
  const weight = css.fontWeight.toLowerCase();
  if (weight === "bold" || Number.parseInt(weight, 10) >= 600 || tdEl.querySelector("b, strong")) styleOut.isBold = true;
  if (css.fontStyle === "italic" || tdEl.querySelector("i, em")) styleOut.isItalic = true;
  if (css.textDecoration.includes("underline")) styleOut.isUnderline = true;
  const safeTextColor = sanitizeClipboardCssColor(css.color);
  if (safeTextColor) styleOut.color = safeTextColor;
  const safeBgColor = sanitizeClipboardCssColor(css.backgroundColor, true);
  if (safeBgColor) styleOut.bgColor = safeBgColor;
  if (css.textAlign === "left" || css.textAlign === "center" || css.textAlign === "right") {
    styleOut.align = css.textAlign;
  }
  const fontPtMatch = css.fontSize.match(/^(\d+(?:\.\d+)?)pt$/i);
  if (fontPtMatch) styleOut.fontSizePt = Number.parseFloat(fontPtMatch[1]);
  return styleOut;
}

function parseInlineCssStyleString(styleAttr: string, innerHtml: string): EtCellStyle {
  const styleOut: EtCellStyle = {};
  const lowerCss = styleAttr.toLowerCase();
  if (/font-weight\s*:\s*(bold|[6-9]00)/.test(lowerCss) || /<(b|strong)\b/i.test(innerHtml)) styleOut.isBold = true;
  if (/font-style\s*:\s*italic/.test(lowerCss) || /<(i|em)\b/i.test(innerHtml)) styleOut.isItalic = true;
  if (/text-decoration[^;]*underline/.test(lowerCss)) styleOut.isUnderline = true;
  const bgMatch = styleAttr.match(/background(?:-color)?\s*:\s*([^;"]+)/i);
  const safeBg = bgMatch ? sanitizeClipboardCssColor(bgMatch[1], true) : undefined;
  if (safeBg) styleOut.bgColor = safeBg;
  const colorMatch = styleAttr.match(/(?:^|;)\s*color\s*:\s*([^;"]+)/i);
  const safeColor = colorMatch ? sanitizeClipboardCssColor(colorMatch[1]) : undefined;
  if (safeColor) styleOut.color = safeColor;
  const alignMatch = lowerCss.match(/text-align\s*:\s*(left|center|right)/);
  if (alignMatch) styleOut.align = alignMatch[1] as "left" | "center" | "right";
  return styleOut;
}

function markOccupiedSpan(occupied: Set<string>, rowIdx: number, colCursor: number, rowSpan: number, colSpan: number): void {
  const boundedRows = Math.min(rowSpan, Math.max(1, MAX_CLIPBOARD_PASTE_ROWS - rowIdx));
  const boundedCols = Math.min(colSpan, Math.max(1, MAX_CLIPBOARD_PASTE_COLS - colCursor));
  for (let i = 0; i < boundedRows; i += 1) {
    for (let j = 0; j < boundedCols; j += 1) occupied.add(`${rowIdx + i}:${colCursor + j}`);
  }
}

function buildFallbackCellFromTdMatch(
  attrs: string,
  bodyHtml: string,
  rowIdx: number,
  colCursor: number,
  rowSpan: number,
  colSpan: number,
  isTrustedEt: boolean
): IEtInterchangeCell {
  const fmlaVal = isTrustedEt ? attrs.match(/(?:data-formula|x:fmla)\s*=\s*["']([^"']+)["']/i)?.[1] : undefined;
  const cellRowM = isTrustedEt ? attrs.match(/data-cell-r\s*=\s*["'](\d+)["']/i)?.[1] : undefined;
  const cellColM = isTrustedEt ? attrs.match(/data-cell-c\s*=\s*["'](\d+)["']/i)?.[1] : undefined;
  const plainText = bodyHtml.replace(/<[^>]+>/g, "").trim();
  return {
    rowOffset: rowIdx,
    colOffset: colCursor,
    sourceRow: cellRowM ? Number.parseInt(cellRowM, 10) : undefined,
    sourceCol: cellColM ? Number.parseInt(cellColM, 10) : undefined,
    rawTextOrFormula: fmlaVal ? (fmlaVal.startsWith("=") ? fmlaVal : `=${fmlaVal}`) : plainText,
    evaluatedText: plainText,
    style: parseInlineCssStyleString(attrs.match(/style\s*=\s*["']([^"']+)["']/i)?.[1] ?? "", bodyHtml),
    rowSpan: rowSpan > 1 ? rowSpan : undefined,
    colSpan: colSpan > 1 ? colSpan : undefined
  };
}

function parseHtmlTableIsomorphicFallback(htmlMarkup: string): IEtInterchangeGrid | null {
  const tableTagAttrs = htmlMarkup.match(/<table\b([^>]*)>/i)?.[1] ?? "";
  const isTrustedEt = /\bdata-et-clipboard\s*=\s*(?:"1"|'1'|1(?:\s|$))/i.test(tableTagAttrs);
  const trMatches = Array.from(htmlMarkup.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)).slice(0, MAX_CLIPBOARD_PASTE_ROWS);
  if (trMatches.length === 0) return null;
  const occupied = new Set<string>();
  const cells: IEtInterchangeCell[] = [];
  let maxColCount = 0;
  trMatches.forEach((trMatch, rowIdx) => {
    let colCursor = 0;
    for (const tdMatch of trMatch[1].matchAll(/<(?:td|th)\b([^>]*)>([\s\S]*?)<\/(?:td|th)>/gi)) {
      while (colCursor < MAX_CLIPBOARD_PASTE_COLS && occupied.has(`${rowIdx}:${colCursor}`)) colCursor += 1;
      if (colCursor >= MAX_CLIPBOARD_PASTE_COLS) break;
      const attrs = tdMatch[1] ?? "";
      const rawRowSpan = Number.parseInt(attrs.match(/rowspan\s*=\s*["']?(\d+)/i)?.[1] ?? "1", 10) || 1;
      const rawColSpan = Number.parseInt(attrs.match(/colspan\s*=\s*["']?(\d+)/i)?.[1] ?? "1", 10) || 1;
      const rowSpan = clampClipboardSpan(rawRowSpan, MAX_CLIPBOARD_MERGE_SPAN);
      const colSpan = clampClipboardSpan(rawColSpan, MAX_CLIPBOARD_PASTE_COLS - colCursor);
      markOccupiedSpan(occupied, rowIdx, colCursor, rowSpan, colSpan);
      cells.push(buildFallbackCellFromTdMatch(attrs, tdMatch[2] ?? "", rowIdx, colCursor, rowSpan, colSpan, isTrustedEt));
      colCursor += colSpan;
      if (colCursor > maxColCount) maxColCount = colCursor;
    }
  });
  const srcRowM = isTrustedEt ? tableTagAttrs.match(/data-src-row\s*=\s*["'](\d+)["']/i) : null;
  const srcColM = isTrustedEt ? tableTagAttrs.match(/data-src-col\s*=\s*["'](\d+)["']/i) : null;
  return {
    rowCount: trMatches.length, colCount: Math.min(MAX_CLIPBOARD_PASTE_COLS, maxColCount), cells,
    sourceStartRow: srcRowM ? Number.parseInt(srcRowM[1], 10) : undefined,
    sourceStartCol: srcColM ? Number.parseInt(srcColM[1], 10) : undefined
  };
}

function buildDomInterchangeCell(
  cellEl: HTMLElement,
  rowIdx: number,
  colCursor: number,
  rowSpan: number,
  colSpan: number,
  isTrustedEt: boolean
): IEtInterchangeCell {
  const fmla = isTrustedEt ? (cellEl.getAttribute("data-formula") || cellEl.getAttribute("x:fmla") || "") : "";
  const cellR = isTrustedEt ? cellEl.getAttribute("data-cell-r") : null;
  const cellC = isTrustedEt ? cellEl.getAttribute("data-cell-c") : null;
  const textVal = (cellEl.textContent ?? "").trim();
  return {
    rowOffset: rowIdx,
    colOffset: colCursor,
    evaluatedText: textVal,
    style: extractInlineStyleFromTd(cellEl),
    sourceRow: cellR !== null ? Number.parseInt(cellR, 10) : undefined,
    sourceCol: cellC !== null ? Number.parseInt(cellC, 10) : undefined,
    rawTextOrFormula: fmla ? (fmla.startsWith("=") ? fmla : `=${fmla}`) : textVal,
    rowSpan: rowSpan > 1 ? rowSpan : undefined,
    colSpan: colSpan > 1 ? colSpan : undefined
  };
}

export function parseHtmlClipboardToGrid(htmlMarkup: string): IEtInterchangeGrid | null {
  if (!htmlMarkup.toLowerCase().includes("<table")) return null;
  if (typeof DOMParser === "undefined") return parseHtmlTableIsomorphicFallback(htmlMarkup);
  const tableEl = new DOMParser().parseFromString(htmlMarkup, "text/html").querySelector("table");
  if (!tableEl) return null;
  const isTrustedEt = tableEl.getAttribute("data-et-clipboard") === "1";
  const trList = Array.from(tableEl.querySelectorAll("tr")).slice(0, MAX_CLIPBOARD_PASTE_ROWS);
  const occupied = new Set<string>();
  const cells: IEtInterchangeCell[] = [];
  let maxColCount = 0;
  trList.forEach((trEl, rowIdx) => {
    let colCursor = 0;
    for (const cellEl of Array.from(trEl.querySelectorAll<HTMLElement>("td, th"))) {
      while (colCursor < MAX_CLIPBOARD_PASTE_COLS && occupied.has(`${rowIdx}:${colCursor}`)) colCursor += 1;
      if (colCursor >= MAX_CLIPBOARD_PASTE_COLS) break;
      const rawRowSpan = Number.parseInt(cellEl.getAttribute("rowspan") ?? "1", 10) || 1;
      const rawColSpan = Number.parseInt(cellEl.getAttribute("colspan") ?? "1", 10) || 1;
      const rowSpan = clampClipboardSpan(rawRowSpan, MAX_CLIPBOARD_MERGE_SPAN);
      const colSpan = clampClipboardSpan(rawColSpan, MAX_CLIPBOARD_PASTE_COLS - colCursor);
      markOccupiedSpan(occupied, rowIdx, colCursor, rowSpan, colSpan);
      cells.push(buildDomInterchangeCell(cellEl, rowIdx, colCursor, rowSpan, colSpan, isTrustedEt));
      colCursor += colSpan;
      if (colCursor > maxColCount) maxColCount = colCursor;
    }
  });
  const attrRow = isTrustedEt ? tableEl.getAttribute("data-src-row") : null;
  const attrCol = isTrustedEt ? tableEl.getAttribute("data-src-col") : null;
  return {
    rowCount: trList.length, colCount: Math.min(MAX_CLIPBOARD_PASTE_COLS, maxColCount), cells,
    sourceStartRow: attrRow !== null ? Number.parseInt(attrRow, 10) : undefined,
    sourceStartCol: attrCol !== null ? Number.parseInt(attrCol, 10) : undefined
  };
}

function collectMergeCoveredSubCoords(merges?: Record<string, EtMergeSpan>): Set<string> {
  const coveredCoords = new Set<string>();
  for (const [mAnchor, span] of Object.entries(merges ?? {})) {
    const pos = parseCellCoordString(mAnchor);
    if (!pos) continue;
    for (let rOff = 0; rOff < span.rowSpan; rOff += 1) {
      for (let cOff = 0; cOff < span.colSpan; cOff += 1) {
        if (rOff !== 0 || cOff !== 0) coveredCoords.add(buildCellCoordString(pos.row + rOff, pos.col + cOff));
      }
    }
  }
  return coveredCoords;
}

function collectClipboardRowCells(
  sheet: EtWorksheetData,
  rowNumber: number,
  visibleRowIdx: number,
  minCol: number,
  maxCol: number,
  coveredCoords: Set<string>,
  cells: IEtInterchangeCell[],
  allSheetsMap?: Record<string, Record<string, string>>,
  definedNames?: Readonly<Record<string, string>>,
  allSheets?: readonly EtWorksheetData[]
): { plainCols: string[]; htmlRow: string } {
  const plainCols: string[] = [];
  const tdParts: string[] = [];
  const calcOpts = buildUnifiedFormulaCalcOptions(sheet, allSheets);
  let visibleColIdx = 0;
  for (let j = minCol; j <= maxCol; j += 1) {
    if (sheet.hiddenCols?.[j]) continue;
    const coord = buildCellCoordString(rowNumber, j);
    const rawVal = sheet.cells[coord] ?? "";
    const evalVal = evaluateFormulaCellWithAst(coord, sheet.cells, false, 0, allSheetsMap, definedNames, calcOpts);
    const cellStyle = sheet.styles[coord];
    const mergeSpan: EtMergeSpan | undefined = sheet.merges?.[coord];
    plainCols.push(evalVal);
    cells.push({
      rowOffset: visibleRowIdx,
      colOffset: visibleColIdx,
      sourceRow: rowNumber,
      sourceCol: j,
      rawTextOrFormula: rawVal,
      evaluatedText: evalVal,
      style: cellStyle ? { ...cellStyle } : undefined,
      rowSpan: mergeSpan?.rowSpan,
      colSpan: mergeSpan?.colSpan
    });
    if (!coveredCoords.has(coord)) tdParts.push(buildHtmlTdForClipboard(rawVal, evalVal, cellStyle, mergeSpan, rowNumber, j));
    visibleColIdx += 1;
  }
  return { plainCols, htmlRow: `<tr>${tdParts.join("")}</tr>` };
}

export function buildRichClipboardPayloadFromRange(
  sheet: EtWorksheetData,
  minRow: number,
  maxRow: number,
  minCol: number,
  maxCol: number,
  allSheetsMap?: Record<string, Record<string, string>>,
  definedNames?: Readonly<Record<string, string>>,
  allSheets?: readonly EtWorksheetData[]
): { htmlTable: string; tsvText: string; grid: IEtInterchangeGrid } {
  const tsvRows: string[][] = [];
  const htmlRows: string[] = [];
  const cells: IEtInterchangeCell[] = [];
  const coveredCoords = collectMergeCoveredSubCoords(sheet.merges);
  let visibleRowIdx = 0;
  for (let i = minRow; i <= maxRow; i += 1) {
    if (sheet.filterHiddenRows?.[i] || sheet.hiddenRows?.[i]) continue;
    const { plainCols, htmlRow } = collectClipboardRowCells(sheet, i, visibleRowIdx, minCol, maxCol, coveredCoords, cells, allSheetsMap, definedNames, allSheets);
    tsvRows.push(plainCols);
    htmlRows.push(htmlRow);
    visibleRowIdx += 1;
  }
  return {
    htmlTable: `<table data-et-clipboard="1" data-src-row="${minRow}" data-src-col="${minCol}">${htmlRows.join("")}</table>`,
    tsvText: serializeGridToDelimitedText(tsvRows, "\t"),
    grid: { rowCount: Math.max(1, visibleRowIdx), colCount: maxCol - minCol + 1, sourceStartRow: minRow, sourceStartCol: minCol, cells }
  };
}

function buildHtmlTdForClipboard(
  rawVal: string,
  evalVal: string,
  styleItem?: EtCellStyle,
  mergeSpan?: EtMergeSpan,
  srcRow?: number,
  srcCol?: number
): string {
  const cssRules: string[] = [];
  if (styleItem?.isBold) cssRules.push("font-weight:700");
  if (styleItem?.isItalic) cssRules.push("font-style:italic");
  const safeColor = sanitizeClipboardCssColor(styleItem?.color);
  if (safeColor) cssRules.push(`color:${safeColor}`);
  const safeBgColor = sanitizeClipboardCssColor(styleItem?.bgColor, true);
  if (safeBgColor) cssRules.push(`background-color:${safeBgColor}`);
  if (styleItem?.align) cssRules.push(`text-align:${escapeClipboardHtmlAttr(styleItem.align)}`);
  if (styleItem?.fontSizePt && Number.isFinite(styleItem.fontSizePt)) cssRules.push(`font-size:${styleItem.fontSizePt}pt`);
  const srcAttr = srcRow !== undefined && srcCol !== undefined ? ` data-cell-r="${srcRow}" data-cell-c="${srcCol}"` : "";
  const fmlaAttr = rawVal.startsWith("=") ? ` data-formula="${escapeClipboardHtmlAttr(rawVal)}"` : "";
  const clampedRowSpan = mergeSpan ? clampClipboardSpan(mergeSpan.rowSpan, MAX_CLIPBOARD_MERGE_SPAN) : 1;
  const clampedColSpan = mergeSpan ? clampClipboardSpan(mergeSpan.colSpan, MAX_CLIPBOARD_PASTE_COLS) : 1;
  const spanAttr = `${clampedRowSpan > 1 ? ` rowspan="${clampedRowSpan}"` : ""}${clampedColSpan > 1 ? ` colspan="${clampedColSpan}"` : ""}`;
  const styleAttr = cssRules.length > 0 ? ` style="${escapeClipboardHtmlAttr(cssRules.join(";"))}"` : "";
  const escapedText = escapeClipboardHtmlAttr(evalVal);
  return `<td${srcAttr}${fmlaAttr}${spanAttr}${styleAttr}>${escapedText}</td>`;
}

function applyPasteMathOperation(existingRaw: string, incomingVal: string, mode: EtRichPasteMode): string {
  const trimmedIncoming = incomingVal.trim();
  if (!isSafeLosslessNumericLiteral(trimmedIncoming)) return existingRaw;
  const trimmedExisting = existingRaw.trim();
  if (trimmedExisting !== "" && !isSafeLosslessNumericLiteral(trimmedExisting)) return existingRaw;
  const leftNum = trimmedExisting === "" ? 0 : Number(trimmedExisting);
  const rightNum = Number(trimmedIncoming);
  if (mode === "add") return String(addSubWithExcelPrecision15(leftNum, rightNum, false));
  if (mode === "subtract") return String(addSubWithExcelPrecision15(leftNum, rightNum, true));
  if (mode === "multiply") return String(normalizeExcelPrecision15(leftNum * rightNum));
  if (mode === "divide") return rightNum === 0 ? "#DIV/0!" : String(normalizeExcelPrecision15(leftNum / rightNum));
  return incomingVal;
}

function stripOverlappingSheetMergesForPaste(
  sheet: EtWorksheetData,
  rect: { minRow: number; maxRow: number; minCol: number; maxCol: number }
): void {
  if (!sheet.merges) return;
  for (const [mergeAnchor, span] of Object.entries(sheet.merges)) {
    const pos = parseCellCoordString(mergeAnchor);
    if (!pos) continue;
    const mMaxR = pos.row + span.rowSpan - 1;
    const mMaxC = pos.col + span.colSpan - 1;
    if (pos.row <= rect.maxRow && mMaxR >= rect.minRow && pos.col <= rect.maxCol && mMaxC >= rect.minCol) {
      delete sheet.merges[mergeAnchor];
    }
  }
}

function buildVisibleTargetRowMap(sheet: EtWorksheetData, startRow: number, maxOffset: number): number[] {
  const hasFilterHidden = Object.values(sheet.filterHiddenRows ?? {}).some(Boolean);
  if (!hasFilterHidden) {
    return Array.from({ length: maxOffset + 1 }, (_unused, idx) => startRow + idx);
  }
  const mapped: number[] = [];
  let probeRow = startRow;
  while (mapped.length <= maxOffset) {
    if (!sheet.filterHiddenRows?.[probeRow]) mapped.push(probeRow);
    probeRow += 1;
  }
  return mapped;
}

function applySinglePasteCellStyleAndMerge(
  sheet: EtWorksheetData,
  targetRow: number,
  targetCol: number,
  targetCoord: string,
  cellItem: IEtInterchangeCell,
  mode: EtRichPasteMode,
  shouldTranspose: boolean
): void {
  if ((mode === "all" || mode === "formats") && cellItem.style && Object.keys(cellItem.style).length > 0) {
    const incomingStyle = transposeCellStyleBorders(cellItem.style, shouldTranspose);
    const prevBase: EtCellStyle = { ...(sheet.styles[targetCoord] ?? {}) };
    if (shouldTranspose) {
      delete prevBase.borderTop; delete prevBase.borderBottom;
      delete prevBase.borderLeft; delete prevBase.borderRight;
    }
    sheet.styles[targetCoord] = { ...prevBase, ...incomingStyle };
  }
  if (mode === "all" && (cellItem.rowSpan || cellItem.colSpan)) {
    sheet.merges = sheet.merges ?? {};
    const nextRowSpan = clampClipboardSpan(shouldTranspose ? (cellItem.colSpan ?? 1) : (cellItem.rowSpan ?? 1), MAX_CLIPBOARD_MERGE_SPAN);
    const nextColSpan = clampClipboardSpan(shouldTranspose ? (cellItem.rowSpan ?? 1) : (cellItem.colSpan ?? 1), MAX_CLIPBOARD_PASTE_COLS);
    if (nextRowSpan > 1 || nextColSpan > 1) {
      const nextSpan: EtMergeSpan = { rowSpan: nextRowSpan, colSpan: nextColSpan };
      sheet.merges[targetCoord] = nextSpan;
      clearMergedSubCellResiduals(sheet, targetRow, targetCol, nextSpan);
    }
  }
}

function computeIncomingInterchangeValue(
  sheet: EtWorksheetData,
  cellItem: IEtInterchangeCell,
  targetRow: number,
  targetCol: number,
  srcBaseRow: number,
  srcBaseCol: number,
  mode: EtRichPasteMode
): string | undefined {
  const targetCoord = buildCellCoordString(targetRow, targetCol);
  const fmlaShiftRow = targetRow - (cellItem.sourceRow ?? (srcBaseRow + cellItem.rowOffset));
  const fmlaShiftCol = targetCol - (cellItem.sourceCol ?? (srcBaseCol + cellItem.colOffset));
  if (mode === "all" || mode === "formulas") {
    return shiftFormulaReferences(cellItem.rawTextOrFormula, fmlaShiftRow, fmlaShiftCol);
  }
  if (mode === "values") return cellItem.evaluatedText;
  if (mode === "add" || mode === "subtract" || mode === "multiply" || mode === "divide") {
    return applyPasteMathOperation(sheet.cells[targetCoord] ?? "", cellItem.evaluatedText, mode);
  }
  return undefined;
}

function applyMappedCellItemToSheet(
  sheet: EtWorksheetData,
  cellItem: IEtInterchangeCell,
  targetRow: number,
  targetCol: number,
  nextVal: string | undefined,
  mode: EtRichPasteMode,
  shouldTranspose: boolean
): void {
  const rSpan = clampClipboardSpan(shouldTranspose ? (cellItem.colSpan ?? 1) : (cellItem.rowSpan ?? 1), MAX_CLIPBOARD_MERGE_SPAN);
  const cSpan = clampClipboardSpan(shouldTranspose ? (cellItem.rowSpan ?? 1) : (cellItem.colSpan ?? 1), MAX_CLIPBOARD_PASTE_COLS);
  stripOverlappingSheetMergesForPaste(sheet, { minRow: targetRow, maxRow: targetRow + rSpan - 1, minCol: targetCol, maxCol: targetCol + cSpan - 1 });
  const targetCoord = buildCellCoordString(targetRow, targetCol);
  if (nextVal !== undefined) {
    sheet.cells[targetCoord] = nextVal;
  }
  applySinglePasteCellStyleAndMerge(sheet, targetRow, targetCol, targetCoord, cellItem, mode, shouldTranspose);
}

function collectPlannedInterchangeCoords(
  planned: ReadonlyArray<{ item: IEtInterchangeCell; targetRow: number; targetCol: number; coord: string }>,
  shouldTranspose: boolean
): string[] {
  const targetCoords: string[] = [];
  for (const entry of planned) {
    const rSpan = Math.max(1, shouldTranspose ? (entry.item.colSpan ?? 1) : (entry.item.rowSpan ?? 1));
    const cSpan = Math.max(1, shouldTranspose ? (entry.item.rowSpan ?? 1) : (entry.item.colSpan ?? 1));
    for (let i = 0; i < rSpan; i += 1) {
      for (let j = 0; j < cSpan; j += 1) {
        targetCoords.push(buildCellCoordString(entry.targetRow + i, entry.targetCol + j));
      }
    }
  }
  return targetCoords;
}

function commitPlannedInterchangeEntries(
  sheet: EtWorksheetData,
  planned: ReadonlyArray<{ item: IEtInterchangeCell; targetRow: number; targetCol: number; coord: string; nextVal?: string }>,
  mode: EtRichPasteMode,
  shouldTranspose: boolean
): void {
  const coveredByNewMerges = new Set<string>();
  for (const entry of planned) {
    if (coveredByNewMerges.has(entry.coord)) continue;
    const wasUnlocked = sheet.isProtected && sheet.styles?.[entry.coord]?.isLocked === false;
    applyMappedCellItemToSheet(sheet, entry.item, entry.targetRow, entry.targetCol, entry.nextVal, mode, shouldTranspose);
    if (wasUnlocked && sheet.styles[entry.coord]?.isLocked !== false) {
      sheet.styles[entry.coord] = { ...(sheet.styles[entry.coord] ?? {}), isLocked: false };
    }
    const activeMerge = sheet.merges?.[entry.coord];
    if (activeMerge && (activeMerge.rowSpan > 1 || activeMerge.colSpan > 1)) {
      for (let i = 0; i < activeMerge.rowSpan; i += 1) {
        for (let j = 0; j < activeMerge.colSpan; j += 1) {
          if (i !== 0 || j !== 0) coveredByNewMerges.add(buildCellCoordString(entry.targetRow + i, entry.targetCol + j));
        }
      }
    }
  }
}

export function applyInterchangeGridToSheet(
  sheet: EtWorksheetData,
  anchorCoord: string,
  grid: IEtInterchangeGrid,
  mode: EtRichPasteMode = "all",
  shouldTranspose = false,
  allSheetsMap?: Record<string, Record<string, string>>,
  definedNames?: Readonly<Record<string, string>>,
  onBeforeMutate?: () => void
): number {
  const anchorPos = parseCellCoordString(anchorCoord) ?? { row: 1, col: 0 };
  const maxRowOff = grid.cells.reduce((acc, item) => Math.max(acc, shouldTranspose ? item.colOffset : item.rowOffset), 0);
  const visibleRows = buildVisibleTargetRowMap(sheet, anchorPos.row, Math.min(MAX_CLIPBOARD_PASTE_ROWS, maxRowOff));
  const srcBaseRow = grid.sourceStartRow ?? 1;
  const srcBaseCol = grid.sourceStartCol ?? 0;
  const planned: Array<{ item: IEtInterchangeCell; targetRow: number; targetCol: number; coord: string; nextVal?: string }> = [];
  for (const cellItem of grid.cells) {
    if (cellItem.rowOffset >= MAX_CLIPBOARD_PASTE_ROWS || cellItem.colOffset >= MAX_CLIPBOARD_PASTE_COLS) continue;
    const dRow = shouldTranspose ? cellItem.colOffset : cellItem.rowOffset;
    const dCol = shouldTranspose ? cellItem.rowOffset : cellItem.colOffset;
    const targetRow = visibleRows[dRow] ?? (anchorPos.row + dRow);
    const targetCol = anchorPos.col + dCol;
    const nextVal = computeIncomingInterchangeValue(sheet, cellItem, targetRow, targetCol, srcBaseRow, srcBaseCol, mode);
    planned.push({ item: cellItem, targetRow, targetCol, coord: buildCellCoordString(targetRow, targetCol), nextVal });
  }
  const writeCoords = collectPlannedInterchangeCoords(planned, shouldTranspose);
  if (sheet.isProtected && writeCoords.some((coord) => sheet.styles?.[coord]?.isLocked !== false)) {
    showCommandExecutionToast(t("et.sheets.protectedCannotModifyToast", { sheetName: sheet.sheetName }));
    return 0;
  }
  if (mode !== "formats") {
    const valWrites = planned.filter((entry) => entry.nextVal !== undefined).map((entry) => ({ coord: entry.coord, nextVal: entry.nextVal! }));
    const dvCheck = checkBatchCellsStopValidation(sheet, valWrites, undefined, allSheetsMap, definedNames);
    if (!dvCheck.allowed) {
      if (dvCheck.message) showCommandExecutionToast(dvCheck.message);
      return -1;
    }
  }
  onBeforeMutate?.();
  commitPlannedInterchangeEntries(sheet, planned, mode, shouldTranspose);
  return planned.length;
}

export function convertPlainClipboardTextToGrid(plainText: string): IEtInterchangeGrid {
  const rows = parseRfc4180DelimitedGrid(plainText, plainText.includes("\t") ? "\t" : ",").slice(0, MAX_CLIPBOARD_PASTE_ROWS);
  const cells: IEtInterchangeCell[] = [];
  let maxCols = 0;
  rows.forEach((rowArr, rowIdx) => {
    const cappedRow = rowArr.slice(0, MAX_CLIPBOARD_PASTE_COLS);
    if (cappedRow.length > maxCols) maxCols = cappedRow.length;
    cappedRow.forEach((cellVal, colIdx) => {
      cells.push({
        rowOffset: rowIdx,
        colOffset: colIdx,
        rawTextOrFormula: cellVal,
        evaluatedText: cellVal
      });
    });
  });
  return { rowCount: rows.length, colCount: maxCols, cells };
}
