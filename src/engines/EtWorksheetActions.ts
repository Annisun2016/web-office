import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { isEnglishLocale, t } from "../i18n";
import {
  ensureWorksheetRuntimeObjects,
  lookupWorksheetValidationRule
} from "./EtContextualTabActivator";
import type { IDataValidationRule } from "./EtDataValidationEngine";
import {
  buildCellCoordString,
  buildUnifiedFormulaCalcOptions,
  evaluateFormulaCellWithAst,
  hasIdentifierLeftBoundary,
  parseCellCoordString,
  rewriteFormulaCellTokensSafely,
  shiftFormulaReferences,
  zeroIndexToColLetters,
  type EtNumberFormatKind
} from "./EtFormulaEvaluator";
import {
  checkBatchCellsStopValidation,
  clearMergedSubCellResiduals,
  transposeCellStyleBorders
} from "./EtValidationAndTransposeHelper";
import type {
  EtCellStyle,
  EtMergeSpan,
  EtSpreadsheetState,
  EtWorksheetData
} from "./EtSpreadsheetCanvas";
import { generateUniqueEtWorksheetName, validateEtWorksheetName } from "./Xml10Sanitizer";
import {
  findLastUnquotedBangIndex,
  formatScopedDefinedNameKey,
  quoteSheetNameIfNeeded,
  splitScopedDefinedNameKey,
  splitSqrefSegmentsPreservingQuotes
} from "./EtSheetNameAndTableRefHelper";

export interface EtClipboardCellItem {
  rowOffset: number;
  colOffset: number;
  sourceRow?: number;
  sourceCol?: number;
  rawFormulaOrVal: string;
  evaluatedVal: string;
  style: EtCellStyle;
  rowSpan?: number;
  colSpan?: number;
}

export interface EtClipboardMarchingAnts {
  sheetName: string;
  minRow: number;
  maxRow: number;
  minCol: number;
  maxCol: number;
  isCut: boolean;
}

let clipboardBuffer: {
  rowsCount: number;
  colsCount: number;
  srcMinRow: number;
  srcMinCol: number;
  items: EtClipboardCellItem[];
} | null = null;

let activeClipboardAnts: EtClipboardMarchingAnts | null = null;
let formatPainterStyleSnapshot: EtCellStyle | null = null;
let activeBorderColorHex = "#1f2329";
let activeBorderLineStyle: "solid" | "dashed" | "dotted" | "double" = "solid";

export function configureEtBorderPen(colorHex?: string, lineStyle?: "solid" | "dashed" | "dotted" | "double"): { colorHex: string; lineStyle: string } {
  if (colorHex) activeBorderColorHex = colorHex;
  if (lineStyle) activeBorderLineStyle = lineStyle;
  return { colorHex: activeBorderColorHex, lineStyle: activeBorderLineStyle };
}

export function getActiveClipboardAnts(): EtClipboardMarchingAnts | null {
  return activeClipboardAnts;
}

export function clearActiveClipboardAnts(): void {
  activeClipboardAnts = null;
}

export function setExternalClipboardAnts(
  sheetName: string,
  minRow: number,
  maxRow: number,
  minCol: number,
  maxCol: number,
  isCut: boolean
): void {
  activeClipboardAnts = { sheetName, minRow, maxRow, minCol, maxCol, isCut };
}

export function hasActiveEtFormatPainter(): boolean {
  return formatPainterStyleSnapshot !== null;
}

export function captureEtFormatPainter(sheet: EtWorksheetData, coord: string): void {
  formatPainterStyleSnapshot = { ...(sheet.styles[coord] ?? {}) };
}

export function consumeEtFormatPainterOntoCoords(sheet: EtWorksheetData, coords: string[]): boolean {
  if (!formatPainterStyleSnapshot) return false;
  for (const coord of coords) {
    sheet.styles[coord] = { ...formatPainterStyleSnapshot };
  }
  formatPainterStyleSnapshot = null;
  return true;
}

export function syncExternalCellsToInternalClipboard(
  rowsCount: number,
  colsCount: number,
  items: EtClipboardCellItem[],
  srcMinRow = 1,
  srcMinCol = 0
): void {
  clipboardBuffer = { rowsCount, colsCount, srcMinRow, srcMinCol, items };
}

export function areSheetCoordsLockedByProtection(
  sheet: EtWorksheetData | undefined,
  coords: readonly string[]
): boolean {
  if (!sheet?.isProtected) return false;
  for (const rawCoord of coords) {
    const upper = rawCoord.trim().toUpperCase();
    const cellStyle = sheet.styles?.[upper] ?? sheet.styles?.[rawCoord];
    if (cellStyle?.isLocked !== false) return true;
  }
  return false;
}

export function isSheetRangeLockedByProtection(
  sheet: EtWorksheetData | undefined,
  rect: { minRow: number; maxRow: number; minCol: number; maxCol: number }
): boolean {
  if (!sheet?.isProtected) return false;
  for (let i = rect.minRow; i <= rect.maxRow; i += 1) {
    for (let j = rect.minCol; j <= rect.maxCol; j += 1) {
      const coord = buildCellCoordString(i, j);
      if (sheet.styles?.[coord]?.isLocked !== false) return true;
    }
  }
  return false;
}

export function copyOrCutSelectionToBuffer(
  sheet: EtWorksheetData,
  minRow: number,
  maxRow: number,
  minCol: number,
  maxCol: number,
  isCutMode: boolean,
  allSheetsMap: Record<string, Record<string, string>>,
  definedNames?: Readonly<Record<string, string>>,
  allSheets?: readonly EtWorksheetData[]
): number {
  if (isCutMode && isSheetRangeLockedByProtection(sheet, { minRow, maxRow, minCol, maxCol })) {
    showCommandExecutionToast(t("et.sheets.protectedCannotModifyToast", { sheetName: sheet.sheetName }));
    return 0;
  }
  const calcOpts = buildUnifiedFormulaCalcOptions(sheet, allSheets);
  const items: EtClipboardCellItem[] = [];
  let visibleRowIdx = 0;
  for (let i = minRow; i <= maxRow; i += 1) {
    if (!isCutMode && (sheet.filterHiddenRows?.[i] || sheet.hiddenRows?.[i])) continue;
    let visibleColIdx = 0;
    for (let j = minCol; j <= maxCol; j += 1) {
      if (!isCutMode && sheet.hiddenCols?.[j]) continue;
      const coord = buildCellCoordString(i, j);
      const rawVal = sheet.cells[coord] ?? "";
      const evalVal = evaluateFormulaCellWithAst(coord, sheet.cells, false, 0, allSheetsMap, definedNames, calcOpts);
      const mergeSpan = sheet.merges?.[coord];
      items.push({
        rowOffset: visibleRowIdx,
        colOffset: visibleColIdx,
        sourceRow: i,
        sourceCol: j,
        rawFormulaOrVal: rawVal,
        evaluatedVal: evalVal,
        style: { ...(sheet.styles[coord] ?? {}) },
        ...(mergeSpan ? { rowSpan: mergeSpan.rowSpan, colSpan: mergeSpan.colSpan } : {})
      });
      visibleColIdx += 1;
    }
    visibleRowIdx += 1;
  }
  clipboardBuffer = {
    rowsCount: Math.max(1, visibleRowIdx),
    colsCount: maxCol - minCol + 1,
    srcMinRow: minRow,
    srcMinCol: minCol,
    items
  };
  activeClipboardAnts = { sheetName: sheet.sheetName, minRow, maxRow, minCol, maxCol, isCut: isCutMode };
  return items.length;
}

interface CutMoveContext {
  srcSheet: EtWorksheetData;
  dstSheet: EtWorksheetData;
  srcRect: { minRow: number; maxRow: number; minCol: number; maxCol: number };
  dstRect: { minRow: number; maxRow: number; minCol: number; maxCol: number };
  rowDelta: number;
  colDelta: number;
}

const CUT_FORMULA_LEX_RE =
  /("(?:""|[^"])*")|(?:('(?:''|[^'])*'(?::(?:'(?:''|[^'])*'|[A-Za-z0-9_.\u4e00-\u9fff]+))?\s*!|[A-Za-z0-9_.\u4e00-\u9fff]+(?::(?:'(?:''|[^'])*'|[A-Za-z0-9_.\u4e00-\u9fff]+))?\s*!))?(\$?[A-Za-z]{1,3}\$?\d+:\$?[A-Za-z]{1,3}\$?\d+|\$?[A-Za-z]{1,3}\$?\d+)(?![A-Za-z0-9_$.\u4e00-\u9fff!(]|:(?![A-Za-z_][A-Za-z0-9_.]*\s*\(|\s*\())/g;

function normalizeSheetBangPrefix(rawPrefix: string): string {
  return rawPrefix.replace(/\s*!$/, "").trim().replace(/^'|'$/g, "").replace(/''/g, "'").trim();
}

function parseLockedCoordAtom(atom: string): { colLock: string; rowLock: string; row: number; col: number } | null {
  const match = atom.match(/^(\$?)([A-Za-z]{1,3})(\$?)(\d+)$/);
  if (!match) return null;
  const pos = parseCellCoordString(`${match[2]}${match[4]}`);
  if (!pos || pos.col < 0 || pos.col > 16383 || pos.row < 1 || pos.row > 1048576) return null;
  return { colLock: match[1] ?? "", rowLock: match[3] ?? "", row: pos.row, col: pos.col };
}

function formatMovedCoordAtom(
  parsed: { colLock: string; rowLock: string; row: number; col: number },
  rowDelta: number,
  colDelta: number
): string {
  const nextColLetters = buildCellCoordString(1, Math.max(0, parsed.col + colDelta)).replace(/\d+$/, "");
  const nextRow = Math.max(1, parsed.row + rowDelta);
  return `${parsed.colLock}${nextColLetters}${parsed.rowLock}${nextRow}`;
}

function isCoordInsideRect(
  row: number,
  col: number,
  rect: { minRow: number; maxRow: number; minCol: number; maxCol: number }
): boolean {
  return row >= rect.minRow && row <= rect.maxRow && col >= rect.minCol && col <= rect.maxCol;
}

function rewriteSingleCutRefToken(
  rawPrefix: string,
  coordToken: string,
  ownerSheetLower: string,
  ctx: CutMoveContext,
  isInsideMovedCell: boolean
): string | null {
  if (rawPrefix && rawPrefix.includes(":") && !rawPrefix.startsWith("'")) return null;
  const cleanPrefix = rawPrefix ? normalizeSheetBangPrefix(rawPrefix) : "";
  if (cleanPrefix.includes(":")) return null;
  const srcLower = ctx.srcSheet.sheetName.trim().toLowerCase();
  const dstLower = ctx.dstSheet.sheetName.trim().toLowerCase();
  const effectiveLower = cleanPrefix ? cleanPrefix.toLowerCase() : (isInsideMovedCell ? srcLower : ownerSheetLower);
  if (effectiveLower !== srcLower) return null;

  const parts = coordToken.split(":");
  const leftEp = parseLockedCoordAtom(parts[0] ?? "");
  const rightEp = parts.length > 1 ? parseLockedCoordAtom(parts[1] ?? "") : leftEp;
  if (!leftEp || !rightEp) return null;
  const isLeftIn = isCoordInsideRect(leftEp.row, leftEp.col, ctx.srcRect);
  const isRightIn = isCoordInsideRect(rightEp.row, rightEp.col, ctx.srcRect);
  if (isLeftIn && isRightIn) {
    const movedBody = parts.length > 1
      ? `${formatMovedCoordAtom(leftEp, ctx.rowDelta, ctx.colDelta)}:${formatMovedCoordAtom(rightEp, ctx.rowDelta, ctx.colDelta)}`
      : formatMovedCoordAtom(leftEp, ctx.rowDelta, ctx.colDelta);
    if (isInsideMovedCell) {
      return rawPrefix ? `${formatFormulaSheetNameForRef(ctx.dstSheet.sheetName)}!${movedBody}` : movedBody;
    }
    const needDstPrefix = Boolean(rawPrefix) || ownerSheetLower !== dstLower;
    return needDstPrefix ? `${formatFormulaSheetNameForRef(ctx.dstSheet.sheetName)}!${movedBody}` : movedBody;
  }
  if (isInsideMovedCell && !rawPrefix && srcLower !== dstLower && !isLeftIn && !isRightIn) {
    return `${formatFormulaSheetNameForRef(ctx.srcSheet.sheetName)}!${coordToken}`;
  }
  return null;
}

export function rewriteFormulaOnCutPasteMove(
  rawExpr: string,
  ownerSheetName: string,
  ctx: CutMoveContext,
  isInsideMovedCell = false
): string {
  if (!rawExpr) return rawExpr;
  const hasLeadingEq = rawExpr.startsWith("=");
  const exprToScan = hasLeadingEq ? rawExpr : `=${rawExpr}`;
  const ownerLower = ownerSheetName.trim().toLowerCase();
  const rewritten = exprToScan.replace(
    CUT_FORMULA_LEX_RE,
    (fullMatch, strLit: string | undefined, sheetPrefix: string | undefined, refToken: string | undefined, matchOffset: number) => {
      if (strLit || !refToken) return fullMatch;
      const offNum = Number(matchOffset);
      if (offNum > 0 && exprToScan[offNum - 1] === "]") return fullMatch;
      if (!sheetPrefix && hasIdentifierLeftBoundary(exprToScan, offNum, fullMatch[0] ?? "")) {
        return fullMatch;
      }
      return rewriteSingleCutRefToken(sheetPrefix ?? "", refToken, ownerLower, ctx, isInsideMovedCell) ?? fullMatch;
    }
  );
  return hasLeadingEq ? rewritten : rewritten.slice(1);
}

interface CutExtractedCellMeta {
  comments: Array<{ dRow: number; dCol: number; text: string }>;
  hyperlinks: Array<{ dRow: number; dCol: number; url: string }>;
  validations: Array<{ dRow: number; dCol: number; rule: IDataValidationRule }>;
}

function extractAndClearCutSourceCellsAndMeta(ctx: CutMoveContext): CutExtractedCellMeta {
  const { srcSheet, srcRect } = ctx;
  const extracted: CutExtractedCellMeta = { comments: [], hyperlinks: [], validations: [] };
  const srcCoords: string[] = [];
  for (let i = srcRect.minRow; i <= srcRect.maxRow; i += 1) {
    for (let j = srcRect.minCol; j <= srcRect.maxCol; j += 1) {
      const coord = buildCellCoordString(i, j);
      srcCoords.push(coord);
      const dRow = i - srcRect.minRow;
      const dCol = j - srcRect.minCol;
      if (srcSheet.comments?.[coord]) {
        extracted.comments.push({ dRow, dCol, text: srcSheet.comments[coord] });
        delete srcSheet.comments[coord];
      }
      if (srcSheet.hyperlinks?.[coord]) {
        extracted.hyperlinks.push({ dRow, dCol, url: srcSheet.hyperlinks[coord] });
        delete srcSheet.hyperlinks[coord];
      }
      const dvRule = lookupWorksheetValidationRule(srcSheet, coord);
      if (dvRule) extracted.validations.push({ dRow, dCol, rule: { ...dvRule } });
      if (srcSheet.runtimeObjects?.validationRules) delete srcSheet.runtimeObjects.validationRules[coord];
      delete srcSheet.cells[coord];
      delete srcSheet.styles[coord];
      if (srcSheet.externalFormulaCache) delete srcSheet.externalFormulaCache[coord];
      if (srcSheet.merges) delete srcSheet.merges[coord];
    }
  }
  pruneValidationRangesForCoords(srcSheet, srcCoords);
  return extracted;
}

function applyMigratedCutMetadataToTarget(ctx: CutMoveContext, meta: CutExtractedCellMeta): void {
  const { dstSheet, dstRect } = ctx;
  const dstCoords: string[] = [];
  for (let i = dstRect.minRow; i <= dstRect.maxRow; i += 1) {
    for (let j = dstRect.minCol; j <= dstRect.maxCol; j += 1) {
      const coord = buildCellCoordString(i, j);
      dstCoords.push(coord);
      if (dstSheet.comments) delete dstSheet.comments[coord];
      if (dstSheet.hyperlinks) delete dstSheet.hyperlinks[coord];
      if (dstSheet.runtimeObjects?.validationRules) delete dstSheet.runtimeObjects.validationRules[coord];
    }
  }
  pruneValidationRangesForCoords(dstSheet, dstCoords);
  for (const cmt of meta.comments) {
    dstSheet.comments = dstSheet.comments ?? {};
    dstSheet.comments[buildCellCoordString(dstRect.minRow + cmt.dRow, dstRect.minCol + cmt.dCol)] = cmt.text;
  }
  for (const hl of meta.hyperlinks) {
    dstSheet.hyperlinks = dstSheet.hyperlinks ?? {};
    dstSheet.hyperlinks[buildCellCoordString(dstRect.minRow + hl.dRow, dstRect.minCol + hl.dCol)] = hl.url;
  }
  if (meta.validations.length > 0) {
    const runtime = ensureWorksheetRuntimeObjects(dstSheet);
    for (const dv of meta.validations) {
      const nextRule: IDataValidationRule = { ...dv.rule };
      if (nextRule.formula1?.startsWith("=")) nextRule.formula1 = rewriteFormulaOnCutPasteMove(nextRule.formula1, ctx.srcSheet.sheetName, ctx);
      if (nextRule.formula2?.startsWith("=")) nextRule.formula2 = rewriteFormulaOnCutPasteMove(nextRule.formula2, ctx.srcSheet.sheetName, ctx);
      runtime.validationRules[buildCellCoordString(dstRect.minRow + dv.dRow, dstRect.minCol + dv.dCol)] = nextRule;
    }
  }
}

function splitRuleRangeSegmentsOnCut(rangeStr: string, ctx: CutMoveContext): { keptSegs: string[]; movedSegs: string[] } {
  const keptSegs: string[] = [];
  const movedSegs: string[] = [];
  const fmtRect = (r1: number, c1: number, r2: number, c2: number): string => {
    const sCoord = buildCellCoordString(r1, c1);
    const eCoord = buildCellCoordString(r2, c2);
    return r1 === r2 && c1 === c2 ? sCoord : `${sCoord}:${eCoord}`;
  };
  for (const seg of splitSqrefSegmentsPreservingQuotes(rangeStr.trim())) {
    if (!seg) continue;
    const bangIdx = findLastUnquotedBangIndex(seg);
    const coordPart = bangIdx >= 0 ? seg.slice(bangIdx + 1) : seg;
    const parts = coordPart.replace(/\$/g, "").toUpperCase().split(":");
    const [p1, p2] = [parseCellCoordString(parts[0] ?? ""), parseCellCoordString(parts[1] ?? parts[0] ?? "")];
    if (!p1 || !p2) { keptSegs.push(seg); continue; }
    const box = { minRow: Math.min(p1.row, p2.row), maxRow: Math.max(p1.row, p2.row), minCol: Math.min(p1.col, p2.col), maxCol: Math.max(p1.col, p2.col) };
    if (box.maxRow < ctx.srcRect.minRow || box.minRow > ctx.srcRect.maxRow || box.maxCol < ctx.srcRect.minCol || box.minCol > ctx.srcRect.maxCol) {
      keptSegs.push(seg);
      continue;
    }
    keptSegs.push(...subtractRectFromSqrefSegment(seg, ctx.srcRect));
    const [iMinR, iMaxR] = [Math.max(box.minRow, ctx.srcRect.minRow), Math.min(box.maxRow, ctx.srcRect.maxRow)];
    const [iMinC, iMaxC] = [Math.max(box.minCol, ctx.srcRect.minCol), Math.min(box.maxCol, ctx.srcRect.maxCol)];
    movedSegs.push(fmtRect(iMinR + ctx.rowDelta, iMinC + ctx.colDelta, iMaxR + ctx.rowDelta, iMaxC + ctx.colDelta));
  }
  return { keptSegs, movedSegs };
}

function relocateConditionalRulesOnCutMove(ctx: CutMoveContext): void {
  const srcRules = ctx.srcSheet.runtimeObjects?.conditionalRules;
  if (!srcRules || srcRules.length === 0) return;
  const nextSrcRules: typeof srcRules = [];
  const crossMovedRules: typeof srcRules = [];
  for (const rule of srcRules) {
    const { keptSegs, movedSegs } = splitRuleRangeSegmentsOnCut(rule.range, ctx);
    const nextFormula = rule.formulaExpr?.startsWith("=") ? rewriteFormulaOnCutPasteMove(rule.formulaExpr, ctx.srcSheet.sheetName, ctx) : rule.formulaExpr;
    if (ctx.srcSheet === ctx.dstSheet) {
      const mergedSegs = [...keptSegs, ...movedSegs];
      if (mergedSegs.length > 0) nextSrcRules.push({ ...rule, range: mergedSegs.join(" "), formulaExpr: nextFormula });
    } else {
      if (keptSegs.length > 0) nextSrcRules.push({ ...rule, range: keptSegs.join(" ") });
      if (movedSegs.length > 0) crossMovedRules.push({ ...rule, id: `${rule.id}_mv`, range: movedSegs.join(" "), formulaExpr: nextFormula });
    }
  }
  ctx.srcSheet.runtimeObjects!.conditionalRules = nextSrcRules;
  if (crossMovedRules.length > 0) {
    ensureWorksheetRuntimeObjects(ctx.dstSheet).conditionalRules.push(...crossMovedRules);
  }
}

function relocateWorkbookFormulasAndDefinedNamesOnCut(
  allSheets: readonly EtWorksheetData[],
  definedNames: Record<string, string> | undefined,
  ctx: CutMoveContext
): void {
  for (const sheetItem of allSheets) {
    for (const [coord, rawVal] of Object.entries(sheetItem.cells)) {
      if (rawVal.startsWith("=")) {
        sheetItem.cells[coord] = rewriteFormulaOnCutPasteMove(rawVal, sheetItem.sheetName, ctx, false);
      }
    }
  }
  if (!definedNames) return;
  for (const [nameKey, rawExpr] of Object.entries(definedNames)) {
    if (!rawExpr) continue;
    const scopedOwner = splitScopedDefinedNameKey(nameKey).scopeSheetName ?? "";
    definedNames[nameKey] = rewriteFormulaOnCutPasteMove(rawExpr, scopedOwner, ctx, false);
  }
}

export function stripMergesOverlappingRect(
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

function computeInternalPasteBoundingRect(
  anchorPos: { row: number; col: number },
  items: readonly EtClipboardCellItem[],
  shouldTranspose: boolean
): { minRow: number; maxRow: number; minCol: number; maxCol: number } {
  let minRow = anchorPos.row;
  let maxRow = anchorPos.row;
  let minCol = anchorPos.col;
  let maxCol = anchorPos.col;
  for (const item of items) {
    const dRow = shouldTranspose ? item.colOffset : item.rowOffset;
    const dCol = shouldTranspose ? item.rowOffset : item.colOffset;
    const rSpan = Math.max(1, shouldTranspose ? (item.colSpan ?? 1) : (item.rowSpan ?? 1));
    const cSpan = Math.max(1, shouldTranspose ? (item.rowSpan ?? 1) : (item.colSpan ?? 1));
    const startR = anchorPos.row + dRow;
    const startC = anchorPos.col + dCol;
    minRow = Math.min(minRow, startR);
    maxRow = Math.max(maxRow, startR + rSpan - 1);
    minCol = Math.min(minCol, startC);
    maxCol = Math.max(maxCol, startC + cSpan - 1);
  }
  return { minRow, maxRow, minCol, maxCol };
}

function mapInternalPasteVisibleRows(sheet: EtWorksheetData, startRow: number, maxOff: number, isCut: boolean): number[] {
  const hasFilterHidden = !isCut && Object.values(sheet.filterHiddenRows ?? {}).some(Boolean);
  if (!hasFilterHidden) return Array.from({ length: maxOff + 1 }, (_unused, idx) => startRow + idx);
  const rows: number[] = [];
  let cur = startRow;
  while (rows.length <= maxOff) {
    if (!sheet.filterHiddenRows?.[cur]) rows.push(cur);
    cur += 1;
  }
  return rows;
}

function computePasteTargetSubRects(
  sheet: EtWorksheetData,
  anchorPos: { row: number; col: number },
  items: readonly EtClipboardCellItem[],
  shouldTranspose: boolean,
  isCut: boolean
): Array<{ minRow: number; maxRow: number; minCol: number; maxCol: number }> {
  const maxRowOff = items.reduce((acc, item) => Math.max(acc, shouldTranspose ? item.colOffset : item.rowOffset), 0);
  const visRowMap = mapInternalPasteVisibleRows(sheet, anchorPos.row, maxRowOff, isCut);
  return items.map((item) => {
    const dRow = shouldTranspose ? item.colOffset : item.rowOffset;
    const dCol = shouldTranspose ? item.rowOffset : item.colOffset;
    const rSpan = Math.max(1, shouldTranspose ? (item.colSpan ?? 1) : (item.rowSpan ?? 1));
    const cSpan = Math.max(1, shouldTranspose ? (item.rowSpan ?? 1) : (item.colSpan ?? 1));
    const startR = visRowMap[dRow] ?? (anchorPos.row + dRow);
    const startC = anchorPos.col + dCol;
    return { minRow: startR, maxRow: startR + rSpan - 1, minCol: startC, maxCol: startC + cSpan - 1 };
  });
}

function buildPlannedClipboardWrites(
  sheet: EtWorksheetData,
  anchorPos: { row: number; col: number },
  pasteMode: "all" | "values" | "formulas" | "formats" | "noBorders",
  shouldTranspose: boolean,
  isCut: boolean,
  cutSrcSheetName?: string,
  cutPreviewCtx?: CutMoveContext
): Array<{ item: EtClipboardCellItem; dstRow: number; dstCol: number; coord: string; nextVal?: string }> {
  if (!clipboardBuffer) return [];
  const { srcMinRow, srcMinCol, items } = clipboardBuffer;
  const maxRowOff = items.reduce((acc, item) => Math.max(acc, shouldTranspose ? item.colOffset : item.rowOffset), 0);
  const visRowMap = mapInternalPasteVisibleRows(sheet, anchorPos.row, maxRowOff, isCut);
  return items.map((item) => {
    const dRow = shouldTranspose ? item.colOffset : item.rowOffset;
    const dCol = shouldTranspose ? item.rowOffset : item.colOffset;
    const dstRow = visRowMap[dRow] ?? (anchorPos.row + dRow);
    const dstCol = anchorPos.col + dCol;
    const coord = buildCellCoordString(dstRow, dstCol);
    const shiftR = dstRow - (item.sourceRow ?? (srcMinRow + item.rowOffset));
    const shiftC = dstCol - (item.sourceCol ?? (srcMinCol + item.colOffset));
    let nextVal: string | undefined;
    if (pasteMode === "all" || pasteMode === "formulas" || pasteMode === "noBorders") {
      nextVal = cutPreviewCtx && cutSrcSheetName
        ? (item.rawFormulaOrVal.startsWith("=") ? rewriteFormulaOnCutPasteMove(item.rawFormulaOrVal, cutSrcSheetName, cutPreviewCtx, true) : item.rawFormulaOrVal)
        : shiftFormulaReferences(item.rawFormulaOrVal, shiftR, shiftC);
    } else if (pasteMode === "values") {
      nextVal = item.evaluatedVal;
    }
    return { item, dstRow, dstCol, coord, nextVal };
  });
}

function writeClipboardCellItemsToTarget(
  sheet: EtWorksheetData,
  planned: ReadonlyArray<{ item: EtClipboardCellItem; dstRow: number; dstCol: number; coord: string; nextVal?: string }>,
  pasteMode: "all" | "values" | "formulas" | "formats" | "noBorders",
  shouldTranspose: boolean
): void {
  const coveredByNewMerges = new Set<string>();
  for (const entry of planned) {
    if (coveredByNewMerges.has(entry.coord)) continue;
    const { item, dstRow, dstCol, coord: targetCoord, nextVal } = entry;
    if (nextVal !== undefined) {
      sheet.cells[targetCoord] = nextVal;
      if (sheet.externalFormulaCache) delete sheet.externalFormulaCache[targetCoord];
    }
    if (pasteMode === "all" || pasteMode === "formats" || pasteMode === "noBorders") {
      const nextStyle = transposeCellStyleBorders(item.style, shouldTranspose);
      if (pasteMode === "noBorders") {
        delete nextStyle.hasBorder; delete nextStyle.borderTop; delete nextStyle.borderBottom;
        delete nextStyle.borderLeft; delete nextStyle.borderRight;
      }
      sheet.styles[targetCoord] = nextStyle;
      if (item.rowSpan && item.colSpan && (item.rowSpan > 1 || item.colSpan > 1)) {
        sheet.merges = sheet.merges ?? {};
        const nextSpan: EtMergeSpan = shouldTranspose
          ? { rowSpan: item.colSpan, colSpan: item.rowSpan }
          : { rowSpan: item.rowSpan, colSpan: item.colSpan };
        sheet.merges[targetCoord] = nextSpan;
        clearMergedSubCellResiduals(sheet, dstRow, dstCol, nextSpan);
        for (let i = 0; i < nextSpan.rowSpan; i += 1) {
          for (let j = 0; j < nextSpan.colSpan; j += 1) {
            if (i !== 0 || j !== 0) coveredByNewMerges.add(buildCellCoordString(dstRow + i, dstCol + j));
          }
        }
      }
    }
  }
}

function executePendingCutMoveExtraction(
  sheet: EtWorksheetData,
  anchorPos: { row: number; col: number },
  pasteMode: "all" | "values" | "formulas" | "formats" | "noBorders",
  shouldTranspose: boolean,
  srcSheetForCut: EtWorksheetData,
  previewCutCtx: CutMoveContext,
  allSheets?: EtWorksheetData[],
  definedNames?: Record<string, string>
): { aborted?: boolean; noOpDone?: boolean; cutCtx: CutMoveContext; extractedMeta: CutExtractedCellMeta } {
  if (isSheetRangeLockedByProtection(srcSheetForCut, previewCutCtx.srcRect)) {
    showCommandExecutionToast(t("et.sheets.protectedCannotModifyToast", { sheetName: srcSheetForCut.sheetName }));
    return { aborted: true, cutCtx: previewCutCtx, extractedMeta: { comments: [], hyperlinks: [], validations: [] } };
  }
  if (srcSheetForCut === sheet && anchorPos.row === previewCutCtx.srcRect.minRow && anchorPos.col === previewCutCtx.srcRect.minCol && !shouldTranspose && pasteMode === "all") {
    activeClipboardAnts = null;
    return { noOpDone: true, cutCtx: previewCutCtx, extractedMeta: { comments: [], hyperlinks: [], validations: [] } };
  }
  activeClipboardAnts = null;
  const extractedMeta = extractAndClearCutSourceCellsAndMeta(previewCutCtx);
  const workbookSheets = allSheets && allSheets.length > 0 ? allSheets : (srcSheetForCut === sheet ? [sheet] : [srcSheetForCut, sheet]);
  relocateWorkbookFormulasAndDefinedNamesOnCut(workbookSheets, definedNames, previewCutCtx);
  return { cutCtx: previewCutCtx, extractedMeta };
}

export function pasteClipboardIntoSheet(
  sheet: EtWorksheetData,
  anchorCoord: string,
  pasteMode: "all" | "values" | "formulas" | "formats" | "noBorders",
  shouldTranspose = false,
  allSheets?: EtWorksheetData[],
  definedNames?: Record<string, string>
): boolean {
  if (!clipboardBuffer || clipboardBuffer.items.length === 0) return false;
  const anchorPos = parseCellCoordString(anchorCoord) ?? { row: 1, col: 0 };
  const pendingAnts = activeClipboardAnts?.isCut ? activeClipboardAnts : null;
  const dstSubRects = computePasteTargetSubRects(sheet, anchorPos, clipboardBuffer.items, shouldTranspose, Boolean(pendingAnts));
  if (dstSubRects.some((subRect) => isSheetRangeLockedByProtection(sheet, subRect))) {
    showCommandExecutionToast(t("et.sheets.protectedCannotModifyToast", { sheetName: sheet.sheetName }));
    return false;
  }
  const dstRect = computeInternalPasteBoundingRect(anchorPos, clipboardBuffer.items, shouldTranspose);
  const srcSheetForCut = pendingAnts ? (allSheets?.find((sh) => sh.sheetName === pendingAnts.sheetName) ?? sheet) : undefined;
  const previewCutCtx: CutMoveContext | undefined = pendingAnts && srcSheetForCut
    ? { srcSheet: srcSheetForCut, dstSheet: sheet, srcRect: { minRow: pendingAnts.minRow, maxRow: pendingAnts.maxRow, minCol: pendingAnts.minCol, maxCol: pendingAnts.maxCol }, dstRect, rowDelta: anchorPos.row - pendingAnts.minRow, colDelta: anchorPos.col - pendingAnts.minCol }
    : undefined;
  const planned = buildPlannedClipboardWrites(sheet, anchorPos, pasteMode, shouldTranspose, Boolean(pendingAnts), srcSheetForCut?.sheetName, previewCutCtx);
  if (!pendingAnts && pasteMode !== "formats") {
    const allMap = allSheets ? Object.fromEntries(allSheets.map((sh) => [sh.sheetName, sh.cells])) : undefined;
    const dvRes = checkBatchCellsStopValidation(sheet, planned.filter((entry) => entry.nextVal !== undefined).map((entry) => ({ coord: entry.coord, nextVal: entry.nextVal! })), undefined, allMap, definedNames);
    if (!dvRes.allowed) {
      if (dvRes.message) showCommandExecutionToast(dvRes.message);
      return false;
    }
  }
  const cutOutcome = pendingAnts && srcSheetForCut && previewCutCtx
    ? executePendingCutMoveExtraction(sheet, anchorPos, pasteMode, shouldTranspose, srcSheetForCut, previewCutCtx, allSheets, definedNames)
    : null;
  if (cutOutcome?.aborted) return false;
  if (cutOutcome?.noOpDone) return true;
  sheet.merges = sheet.merges ?? {};
  for (const subRect of dstSubRects) stripMergesOverlappingRect(sheet, subRect);
  writeClipboardCellItemsToTarget(sheet, planned, pasteMode, shouldTranspose);
  if (cutOutcome && pasteMode !== "values") {
    applyMigratedCutMetadataToTarget(cutOutcome.cutCtx, cutOutcome.extractedMeta);
    relocateConditionalRulesOnCutMove(cutOutcome.cutCtx);
  }
  return true;
}

function mutateCellBorderByCommand(
  styleDraft: EtCellStyle,
  rowIdx: number,
  colIdx: number,
  minRow: number,
  maxRow: number,
  minCol: number,
  maxCol: number,
  borderCmdLower: string
): void {
  const penW = activeBorderLineStyle === "double" ? "3px" : "1px";
  const solidThin = `${penW} ${activeBorderLineStyle} ${activeBorderColorHex}`;
  const solidThick = `2px solid ${activeBorderColorHex}`;
  const doubleLine = `3px double ${activeBorderColorHex}`;
  delete styleDraft.hasBorder;
  if (borderCmdLower.includes("noborder") || borderCmdLower.includes("eraser")) {
    delete styleDraft.borderTop;
    delete styleDraft.borderBottom;
    delete styleDraft.borderLeft;
    delete styleDraft.borderRight;
  } else if (borderCmdLower.includes("topandbottom") || borderCmdLower.includes("topandthickbottom") || borderCmdLower.includes("topanddoublebottom")) {
    if (rowIdx === minRow) styleDraft.borderTop = solidThin;
    if (rowIdx === maxRow) {
      styleDraft.borderBottom = borderCmdLower.includes("double") ? doubleLine : borderCmdLower.includes("thick") ? solidThick : solidThin;
    }
  } else if (borderCmdLower.includes("topborder")) {
    if (rowIdx === minRow) styleDraft.borderTop = solidThin;
  } else if (borderCmdLower.includes("bottomborder") || borderCmdLower.includes("buttomborder") || borderCmdLower.includes("bottomdouble")) {
    if (rowIdx === maxRow) {
      styleDraft.borderBottom = borderCmdLower.includes("double") ? doubleLine : borderCmdLower.includes("thick") ? solidThick : solidThin;
    }
  } else if (borderCmdLower.includes("leftborder")) {
    if (colIdx === minCol) styleDraft.borderLeft = solidThin;
  } else if (borderCmdLower.includes("rightborder")) {
    if (colIdx === maxCol) styleDraft.borderRight = solidThin;
  } else if (borderCmdLower.includes("outside") || borderCmdLower.includes("thickbox")) {
    const lineSpec = borderCmdLower.includes("thick") ? solidThick : solidThin;
    if (rowIdx === minRow) styleDraft.borderTop = lineSpec;
    if (rowIdx === maxRow) styleDraft.borderBottom = lineSpec;
    if (colIdx === minCol) styleDraft.borderLeft = lineSpec;
    if (colIdx === maxCol) styleDraft.borderRight = lineSpec;
  } else {
    styleDraft.borderTop = solidThin;
    styleDraft.borderBottom = solidThin;
    styleDraft.borderLeft = solidThin;
    styleDraft.borderRight = solidThin;
  }
}

export function applyDirectionalBordersToSelection(
  sheet: EtWorksheetData,
  minRow: number,
  maxRow: number,
  minCol: number,
  maxCol: number,
  borderCmdLower: string
): void {
  for (let i = minRow; i <= maxRow; i += 1) {
    for (let j = minCol; j <= maxCol; j += 1) {
      const coord = buildCellCoordString(i, j);
      const styleDraft: EtCellStyle = { ...(sheet.styles[coord] ?? {}) };
      mutateCellBorderByCommand(styleDraft, i, j, minRow, maxRow, minCol, maxCol, borderCmdLower);
      sheet.styles[coord] = styleDraft;
    }
  }
}

function computeCoordsBoundingBox(
  coords: string[]
): { minRow: number; maxRow: number; minCol: number; maxCol: number } | null {
  let minRow = Number.POSITIVE_INFINITY;
  let maxRow = Number.NEGATIVE_INFINITY;
  let minCol = Number.POSITIVE_INFINITY;
  let maxCol = Number.NEGATIVE_INFINITY;
  for (const coord of coords) {
    const pos = parseCellCoordString(coord);
    if (!pos) continue;
    if (pos.row < minRow) minRow = pos.row;
    if (pos.row > maxRow) maxRow = pos.row;
    if (pos.col < minCol) minCol = pos.col;
    if (pos.col > maxCol) maxCol = pos.col;
  }
  return Number.isFinite(minRow) ? { minRow, maxRow, minCol, maxCol } : null;
}

function subtractRectFromSqrefSegment(
  seg: string,
  cut: { minRow: number; maxRow: number; minCol: number; maxCol: number }
): string[] {
  const bangIdx = findLastUnquotedBangIndex(seg);
  const clean = (bangIdx >= 0 ? seg.slice(bangIdx + 1) : seg).replace(/\$/g, "").toUpperCase();
  const parts = clean.split(":");
  const p1 = parseCellCoordString(parts[0] ?? "");
  const p2 = parseCellCoordString(parts[1] ?? parts[0] ?? "");
  if (!p1 || !p2) return seg ? [seg] : [];
  const src = {
    minRow: Math.min(p1.row, p2.row),
    maxRow: Math.max(p1.row, p2.row),
    minCol: Math.min(p1.col, p2.col),
    maxCol: Math.max(p1.col, p2.col)
  };
  if (cut.maxRow < src.minRow || cut.minRow > src.maxRow || cut.maxCol < src.minCol || cut.minCol > src.maxCol) {
    return [seg];
  }
  const [iMinR, iMaxR] = [Math.max(src.minRow, cut.minRow), Math.min(src.maxRow, cut.maxRow)];
  const [iMinC, iMaxC] = [Math.max(src.minCol, cut.minCol), Math.min(src.maxCol, cut.maxCol)];
  const fmt = (r1: number, c1: number, r2: number, c2: number): string => {
    const startCoord = buildCellCoordString(r1, c1);
    const endCoord = buildCellCoordString(r2, c2);
    return r1 === r2 && c1 === c2 ? startCoord : `${startCoord}:${endCoord}`;
  };
  const remain: string[] = [];
  if (src.minRow < iMinR) remain.push(fmt(src.minRow, src.minCol, iMinR - 1, src.maxCol));
  if (src.maxRow > iMaxR) remain.push(fmt(iMaxR + 1, src.minCol, src.maxRow, src.maxCol));
  if (src.minCol < iMinC) remain.push(fmt(iMinR, src.minCol, iMaxR, iMinC - 1));
  if (src.maxCol > iMaxC) remain.push(fmt(iMinR, iMaxC + 1, iMaxR, src.maxCol));
  return remain;
}

export function pruneValidationRangesForCoords(sheet: EtWorksheetData, coords: string[]): void {
  const ranges = sheet.runtimeObjects?.validationRanges;
  if (!ranges || ranges.length === 0) return;
  const cut = computeCoordsBoundingBox(coords);
  if (!cut) return;
  const nextEntries: typeof ranges = [];
  for (const entry of ranges) {
    const nextSegs: string[] = [];
    for (const seg of splitSqrefSegmentsPreservingQuotes(entry.sqref.trim())) {
      if (seg) nextSegs.push(...subtractRectFromSqrefSegment(seg, cut));
    }
    if (nextSegs.length > 0) {
      nextEntries.push({ ...entry, sqref: nextSegs.join(" ") });
    }
  }
  sheet.runtimeObjects!.validationRanges = nextEntries;
}

function executeEtSpecialClearMode(
  sheet: EtWorksheetData,
  coords: string[],
  clearCmdLower: string,
  allSheetsMap?: Record<string, Record<string, string>>,
  definedNames?: Readonly<Record<string, string>>,
  allSheets?: readonly EtWorksheetData[]
): string | null {
  const calcOpts = buildUnifiedFormulaCalcOptions(sheet, allSheets);
  if (clearCmdLower.includes("clearformula")) {
    for (const coord of coords) {
      if ((sheet.cells[coord] ?? "").startsWith("=")) {
        sheet.cells[coord] = evaluateFormulaCellWithAst(coord, sheet.cells, false, 0, allSheetsMap, definedNames, calcOpts);
      }
    }
    return t("et.clear.contentsOnlyToast");
  }
  if (clearCmdLower.includes("clearvalue")) {
    for (const coord of coords) {
      const raw = sheet.cells[coord] ?? "";
      if (raw && !raw.startsWith("=")) delete sheet.cells[coord];
    }
    return t("et.clear.contentsOnlyToast");
  }
  if (clearCmdLower.includes("clearerror")) {
    for (const coord of coords) {
      if (evaluateFormulaCellWithAst(coord, sheet.cells, false, 0, allSheetsMap, definedNames, calcOpts).startsWith("#")) delete sheet.cells[coord];
    }
    return t("et.clear.contentsOnlyToast");
  }
  if (clearCmdLower.includes("cleardatavalidation") || clearCmdLower.includes("clearvalidation")) {
    if (sheet.runtimeObjects?.validationRules) {
      for (const coord of coords) {
        delete sheet.runtimeObjects.validationRules[coord];
        delete sheet.runtimeObjects.validationRules[coord.toUpperCase()];
      }
    }
    pruneValidationRangesForCoords(sheet, coords);
    return t("et.clear.formatsOnlyToast");
  }
  return null;
}

export function executeGranularClearOnSelection(
  sheet: EtWorksheetData,
  coords: string[],
  clearCmdLower: string,
  allSheetsMap?: Record<string, Record<string, string>>,
  definedNames?: Readonly<Record<string, string>>,
  allSheets?: readonly EtWorksheetData[]
): string {
  const specialMsg = executeEtSpecialClearMode(sheet, coords, clearCmdLower, allSheetsMap, definedNames, allSheets);
  if (specialMsg !== null) return specialMsg;
  const isFormatsOnly = clearCmdLower.includes("clearformats");
  const isCommentsOnly = clearCmdLower.includes("clearcomments");
  const isAll = clearCmdLower.includes("clearall");
  for (const coord of coords) {
    if (isFormatsOnly) {
      delete sheet.styles[coord];
    } else if (isCommentsOnly) {
      if (sheet.comments) delete sheet.comments[coord];
    } else if (isAll) {
      delete sheet.cells[coord];
      delete sheet.styles[coord];
      if (sheet.externalFormulaCache) delete sheet.externalFormulaCache[coord];
      if (sheet.comments) delete sheet.comments[coord];
      if (sheet.hyperlinks) delete sheet.hyperlinks[coord];
      if (sheet.merges) delete sheet.merges[coord];
    } else {
      delete sheet.cells[coord];
      if (sheet.externalFormulaCache) delete sheet.externalFormulaCache[coord];
    }
  }
  if (isFormatsOnly) return t("et.clear.formatsOnlyToast");
  if (isCommentsOnly) return t("et.clear.commentsOnlyToast");
  return isAll ? t("et.clear.allClearedToast") : t("et.clear.contentsOnlyToast");
}

function detectNumFmtKindFromCommand(targetStr: string): EtNumberFormatKind | null {
  if (targetStr.includes("numfmt_general") || targetStr.includes("generalformat")) return "general";
  if (targetStr.includes("percent")) return "percent";
  if (targetStr.includes("accounting")) return "accounting";
  if (targetStr.includes("currency") || targetStr.includes("rmb")) return "currency";
  if (targetStr.includes("comma") || targetStr.includes("thousands")) return "comma";
  if (targetStr.includes("scientific")) return "scientific";
  if (targetStr.includes("numfmt_text")) return "text";
  if (targetStr.includes("numfmt_number")) return "number";
  return null;
}

export function applyNonDestructiveNumFmtCommand(
  sheet: EtWorksheetData,
  coords: string[],
  cmdLower: string,
  payloadValue?: string
): boolean {
  const nextKind = detectNumFmtKindFromCommand(`${cmdLower} ${(payloadValue ?? "").toLowerCase()}`);
  if (nextKind) {
    for (const coord of coords) {
      const curStyle: EtCellStyle = { ...(sheet.styles[coord] ?? {}) };
      delete curStyle.rawNumFmtCode;
      curStyle.numFmt = nextKind;
      if (curStyle.decimalPlaces === undefined) {
        curStyle.decimalPlaces = nextKind === "percent" ? 1 : 2;
      }
      sheet.styles[coord] = curStyle;
    }
    return true;
  }

  if (cmdLower.includes("increasedecimal") || cmdLower.includes("decreasedecimal")) {
    const delta = cmdLower.includes("increase") ? 1 : -1;
    for (const coord of coords) {
      const curStyle: EtCellStyle = { ...(sheet.styles[coord] ?? {}) };
      delete curStyle.rawNumFmtCode;
      if (!curStyle.numFmt || curStyle.numFmt === "general") curStyle.numFmt = "number";
      const curDec = curStyle.decimalPlaces ?? 2;
      curStyle.decimalPlaces = Math.max(0, Math.min(8, curDec + delta));
      sheet.styles[coord] = curStyle;
    }
    return true;
  }
  return false;
}

function hasStraddlingMergeForSingleShift(
  sheet: EtWorksheetData,
  anchorRow: number,
  anchorCol: number,
  direction: "up" | "left" | "down" | "right"
): boolean {
  const isVertical = direction === "up" || direction === "down";
  for (const [mergeAnchor, span] of Object.entries(sheet.merges ?? {})) {
    const pos = parseCellCoordString(mergeAnchor);
    if (!pos) continue;
    const mMaxR = pos.row + span.rowSpan - 1;
    const mMaxC = pos.col + span.colSpan - 1;
    if (isVertical) {
      if (pos.col <= anchorCol && mMaxC >= anchorCol && mMaxR >= anchorRow) {
        if (span.colSpan > 1 || (pos.row <= anchorRow && anchorRow <= mMaxR)) return true;
      }
    } else if (pos.row <= anchorRow && mMaxR >= anchorRow && mMaxC >= anchorCol) {
      if (span.rowSpan > 1 || (pos.col <= anchorCol && anchorCol <= mMaxC)) return true;
    }
  }
  return false;
}

function mapSingleLineShiftedCoord(
  coordKey: string,
  anchorRow: number,
  anchorCol: number,
  direction: "up" | "left" | "down" | "right"
): string | null {
  const pos = parseCellCoordString(coordKey);
  if (!pos) return null;
  if (direction === "up" && pos.col === anchorCol) {
    if (pos.row === anchorRow) return null;
    return buildCellCoordString(pos.row > anchorRow ? pos.row - 1 : pos.row, pos.col);
  }
  if (direction === "down" && pos.col === anchorCol) {
    return buildCellCoordString(pos.row >= anchorRow ? pos.row + 1 : pos.row, pos.col);
  }
  if (direction === "left" && pos.row === anchorRow) {
    if (pos.col === anchorCol) return null;
    return buildCellCoordString(pos.row, pos.col > anchorCol ? pos.col - 1 : pos.col);
  }
  if (direction === "right" && pos.row === anchorRow) {
    return buildCellCoordString(pos.row, pos.col >= anchorCol ? pos.col + 1 : pos.col);
  }
  return coordKey;
}

function shiftSingleLineCoordRecord<T>(
  record: Record<string, T> | undefined,
  anchorRow: number,
  anchorCol: number,
  direction: "up" | "left" | "down" | "right"
): Record<string, T> | undefined {
  if (!record) return undefined;
  const out: Record<string, T> = {};
  for (const [coordKey, itemVal] of Object.entries(record)) {
    const mapped = mapSingleLineShiftedCoord(coordKey, anchorRow, anchorCol, direction);
    if (mapped) out[mapped] = itemVal;
  }
  return out;
}

function rewriteFormulasAfterSingleLineShift(
  cells: Record<string, string>,
  anchorRow: number,
  anchorCol: number,
  direction: "up" | "left" | "down" | "right"
): void {
  for (const [coordKey, rawVal] of Object.entries(cells)) {
    if (!rawVal.startsWith("=")) continue;
    cells[coordKey] = rewriteFormulaCellTokensSafely(rawVal, ({ sheetPrefix, colAbs, colLetters, rowAbs, rowDigits }) => {
      if (sheetPrefix) return `${colAbs}${colLetters}${rowAbs}${rowDigits}`;
      const mapped = mapSingleLineShiftedCoord(`${colLetters.toUpperCase()}${rowDigits}`, anchorRow, anchorCol, direction);
      if (!mapped) return "#REF!";
      const parsed = parseCellCoordString(mapped);
      if (!parsed) return "#REF!";
      return `${colAbs}${zeroIndexToColLetters(parsed.col)}${rowAbs}${parsed.row}`;
    });
  }
}

export function shiftCellsInSingleRowOrCol(
  sheet: EtWorksheetData,
  anchorRow: number,
  anchorCol: number,
  direction: "up" | "left" | "down" | "right"
): boolean {
  if (hasStraddlingMergeForSingleShift(sheet, anchorRow, anchorCol, direction)) {
    showCommandExecutionToast(
      isEnglishLocale()
        ? "Cannot partially shift cells across merged ranges"
        : "无法对横跨合并单元格的区域执行单格移位操作"
    );
    return false;
  }
  sheet.cells = shiftSingleLineCoordRecord(sheet.cells, anchorRow, anchorCol, direction) ?? {};
  rewriteFormulasAfterSingleLineShift(sheet.cells, anchorRow, anchorCol, direction);
  sheet.styles = shiftSingleLineCoordRecord(sheet.styles, anchorRow, anchorCol, direction) ?? {};
  sheet.externalFormulaCache = shiftSingleLineCoordRecord(sheet.externalFormulaCache, anchorRow, anchorCol, direction);
  sheet.comments = shiftSingleLineCoordRecord(sheet.comments, anchorRow, anchorCol, direction);
  sheet.hyperlinks = shiftSingleLineCoordRecord(sheet.hyperlinks, anchorRow, anchorCol, direction);
  sheet.merges = shiftSingleLineCoordRecord<EtMergeSpan>(sheet.merges, anchorRow, anchorCol, direction);
  if (sheet.runtimeObjects?.validationRules) {
    sheet.runtimeObjects.validationRules =
      shiftSingleLineCoordRecord(sheet.runtimeObjects.validationRules, anchorRow, anchorCol, direction) ?? {};
  }
  return true;
}

export function getWorkbookProtectedErrorMessage(): string {
  return isEnglishLocale()
    ? "Workbook structure is protected; worksheet changes are locked"
    : "工作簿结构已受保护，禁止新建、删除、重命名、移动、复制或隐藏工作表";
}

function rebindClonedSheetSelfReferences(
  cloned: EtWorksheetData,
  oldName: string,
  newName: string,
  definedNames: Record<string, string> | undefined
): void {
  const oldLower = oldName.trim().toLowerCase();
  if (!oldLower || oldLower === newName.trim().toLowerCase()) return;
  for (const [coord, rawVal] of Object.entries(cloned.cells)) {
    if (rawVal.startsWith("=")) {
      cloned.cells[coord] = `=${rewriteFormulaSheetReferences(rawVal.slice(1), oldName, newName)}`;
    }
  }
  if (cloned.chartConfig?.dataRange) {
    const rawDr = cloned.chartConfig.dataRange;
    const hasEq = rawDr.startsWith("=");
    const nextDr = rewriteFormulaSheetReferences(hasEq ? rawDr.slice(1) : rawDr, oldName, newName);
    cloned.chartConfig.dataRange = hasEq ? `=${nextDr}` : nextDr;
  }
  if (cloned.hyperlinks) {
    for (const [coord, href] of Object.entries(cloned.hyperlinks)) {
      if (href.startsWith("#")) cloned.hyperlinks[coord] = `#${rewriteFormulaSheetReferences(href.slice(1), oldName, newName)}`;
    }
  }
  rebindClonedRuntimeAndScopedNames(cloned, oldName, oldLower, newName, definedNames);
}

function rebindClonedRuntimeAndScopedNames(
  cloned: EtWorksheetData,
  oldName: string,
  oldLower: string,
  newName: string,
  definedNames: Record<string, string> | undefined
): void {
  const runtime = cloned.runtimeObjects;
  if (runtime) {
    for (const spark of Object.values(runtime.sparklines ?? {})) {
      spark.sourceRange = rewriteFormulaSheetReferences(spark.sourceRange, oldName, newName);
    }
    for (const pt of runtime.pivotTables ?? []) {
      if (pt.sourceSheetName.trim().toLowerCase() === oldLower) pt.sourceSheetName = newName;
    }
    for (const cf of runtime.conditionalRules ?? []) {
      if (cf.formulaExpr?.startsWith("=")) cf.formulaExpr = `=${rewriteFormulaSheetReferences(cf.formulaExpr.slice(1), oldName, newName)}`;
    }
    for (const dv of Object.values(runtime.validationRules ?? {})) {
      if (dv.formula1?.startsWith("=")) dv.formula1 = `=${rewriteFormulaSheetReferences(dv.formula1.slice(1), oldName, newName)}`;
      if (dv.formula2?.startsWith("=")) dv.formula2 = `=${rewriteFormulaSheetReferences(dv.formula2.slice(1), oldName, newName)}`;
    }
    for (const vr of runtime.validationRanges ?? []) {
      if (vr.rule.formula1?.startsWith("=")) vr.rule.formula1 = `=${rewriteFormulaSheetReferences(vr.rule.formula1.slice(1), oldName, newName)}`;
      if (vr.rule.formula2?.startsWith("=")) vr.rule.formula2 = `=${rewriteFormulaSheetReferences(vr.rule.formula2.slice(1), oldName, newName)}`;
    }
  }
  if (!definedNames) return;
  for (const [rawKey, rawExpr] of Object.entries({ ...definedNames })) {
    const parsedKey = splitScopedDefinedNameKey(rawKey);
    if (!parsedKey.scopeSheetName || parsedKey.scopeSheetName.toLowerCase() !== oldLower || !parsedKey.bareName) continue;
    const hasEq = rawExpr.startsWith("=");
    const nextBody = rewriteFormulaSheetReferences(hasEq ? rawExpr.slice(1) : rawExpr, oldName, newName);
    definedNames[formatScopedDefinedNameKey(newName, parsedKey.bareName)] = hasEq ? `=${nextBody}` : nextBody;
  }
}

export function cloneWorksheetWithReboundSelfRefs(
  state: EtSpreadsheetState,
  srcIdx: number,
  desiredBaseName: string,
  insertIdx: number
): string {
  if (state.isBookProtected) {
    showCommandExecutionToast(getWorkbookProtectedErrorMessage());
    return "";
  }
  const src = state.sheets[srcIdx];
  if (!src) return "";
  const existingNames = state.sheets.map((sheetItem) => sheetItem.sheetName);
  const candidateName = generateUniqueEtWorksheetName(desiredBaseName, existingNames);
  const cloned = JSON.parse(JSON.stringify(src)) as EtWorksheetData;
  delete cloned.defaultTitleKey;
  cloned.sheetName = candidateName;
  cloned.isHidden = false;
  rebindClonedSheetSelfReferences(cloned, src.sheetName, candidateName, state.definedNames);
  const clampedIdx = Math.max(0, Math.min(state.sheets.length, insertIdx));
  state.sheets.splice(clampedIdx, 0, cloned);
  state.activeSheetIndex = clampedIdx;
  return candidateName;
}

export function moveOrCopyWorksheetInState(
  state: EtSpreadsheetState,
  srcIdx: number,
  destIdx: number,
  createCopy: boolean
): boolean {
  if (state.isBookProtected) {
    showCommandExecutionToast(getWorkbookProtectedErrorMessage());
    return false;
  }
  const curSheet = state.sheets[srcIdx];
  if (!curSheet) return false;
  if (createCopy) {
    const desiredCopyName = t("et.dialogs.copiedSheetName", { sheetName: curSheet.sheetName });
    return Boolean(cloneWorksheetWithReboundSelfRefs(state, srcIdx, desiredCopyName, destIdx));
  }
  const [removed] = state.sheets.splice(srcIdx, 1);
  const adjIdx = Math.max(0, Math.min(state.sheets.length, destIdx > srcIdx ? destIdx - 1 : destIdx));
  state.sheets.splice(adjIdx, 0, removed);
  state.activeSheetIndex = adjIdx;
  return true;
}

export function duplicateActiveWorksheet(state: EtSpreadsheetState): string {
  const src = state.sheets[state.activeSheetIndex];
  if (!src) return "";
  const baseStem = src.sheetName.replace(/\s*\(\d+\)$/, "");
  return cloneWorksheetWithReboundSelfRefs(state, state.activeSheetIndex, baseStem, state.activeSheetIndex + 1);
}

const SIMPLE_BARE_SHEET_NAME_RE = /^[A-Za-z_\u4e00-\u9fa5][A-Za-z0-9_.\u4e00-\u9fa5]*$/;
const SHEET_IDENT_CHAR_RE = /[A-Za-z0-9_$.\u4e00-\u9fa5]/;
const SHEET_REF_TAIL_RE = /^[A-Za-z0-9_$.\u4e00-\u9fa5]+(?::[A-Za-z0-9_$.\u4e00-\u9fa5]+)?#?/;

export function formatFormulaSheetNameForRef(sheetName: string): string {
  const cleanName = sheetName.trim();
  if (!cleanName) return "''";
  const upperName = cleanName.toUpperCase();
  const isBareSafe = SIMPLE_BARE_SHEET_NAME_RE.test(cleanName) && upperName !== "TRUE" && upperName !== "FALSE";
  return isBareSafe ? cleanName : `'${cleanName.replace(/'/g, "''")}'`;
}

function readSingleQuotedSheetPart(expr: string, startPos: number): { sheetText: string; nextPos: number } | null {
  if (expr[startPos] !== "'") return null;
  let cursor = startPos + 1;
  let unescaped = "";
  while (cursor < expr.length) {
    if (expr[cursor] === "'") {
      if (expr[cursor + 1] === "'") {
        unescaped += "'";
        cursor += 2;
        continue;
      }
      return { sheetText: unescaped, nextPos: cursor + 1 };
    }
    unescaped += expr[cursor];
    cursor += 1;
  }
  return null;
}

function readSecond3DSheetEndpoint(expr: string, afterColonPos: number): { sheetText: string; bangEndPos: number } | null {
  if (expr[afterColonPos] === "'") {
    const quotedPart = readSingleQuotedSheetPart(expr, afterColonPos);
    if (quotedPart && expr[quotedPart.nextPos] === "!") {
      return { sheetText: quotedPart.sheetText, bangEndPos: quotedPart.nextPos + 1 };
    }
    return null;
  }
  const bareMatch = expr.slice(afterColonPos).match(/^[A-Za-z0-9_$.\u4e00-\u9fa5]+/);
  if (!bareMatch) return null;
  const afterBare = afterColonPos + bareMatch[0].length;
  return expr[afterBare] === "!" ? { sheetText: bareMatch[0], bangEndPos: afterBare + 1 } : null;
}

function tryReadQuotedSheetPrefix(
  expr: string,
  startPos: number
): { firstSheet: string; lastSheet?: string; bangEndPos: number } | null {
  const quotedFirst = readSingleQuotedSheetPart(expr, startPos);
  if (!quotedFirst) return null;
  if (expr[quotedFirst.nextPos] === "!") {
    const colonIdx = quotedFirst.sheetText.indexOf(":");
    if (colonIdx > 0 && colonIdx < quotedFirst.sheetText.length - 1) {
      return {
        firstSheet: quotedFirst.sheetText.slice(0, colonIdx).replace(/^'|'$/g, ""),
        lastSheet: quotedFirst.sheetText.slice(colonIdx + 1).replace(/^'|'$/g, ""),
        bangEndPos: quotedFirst.nextPos + 1
      };
    }
    return { firstSheet: quotedFirst.sheetText, bangEndPos: quotedFirst.nextPos + 1 };
  }
  if (expr[quotedFirst.nextPos] === ":") {
    const secondEnd = readSecond3DSheetEndpoint(expr, quotedFirst.nextPos + 1);
    if (secondEnd) return { firstSheet: quotedFirst.sheetText, lastSheet: secondEnd.sheetText, bangEndPos: secondEnd.bangEndPos };
  }
  return null;
}

function tryReadSheetPrefixAt(
  expr: string,
  startPos: number
): { firstSheet: string; lastSheet?: string; bangEndPos: number } | null {
  if (startPos > 0 && (SHEET_IDENT_CHAR_RE.test(expr[startPos - 1]) || expr[startPos - 1] === "]" || expr[startPos - 1] === "'")) {
    return null;
  }
  if (expr[startPos] === "'") return tryReadQuotedSheetPrefix(expr, startPos);
  const bareFirst = expr.slice(startPos).match(/^[A-Za-z0-9_$.\u4e00-\u9fa5]+/);
  if (!bareFirst) return null;
  const afterFirst = startPos + bareFirst[0].length;
  if (expr[afterFirst] === "!") return { firstSheet: bareFirst[0], bangEndPos: afterFirst + 1 };
  if (expr[afterFirst] === ":") {
    const secondEnd = readSecond3DSheetEndpoint(expr, afterFirst + 1);
    if (secondEnd) return { firstSheet: bareFirst[0], lastSheet: secondEnd.sheetText, bangEndPos: secondEnd.bangEndPos };
  }
  return null;
}

function formatSheetPrefixWithBang(firstSheet: string, lastSheet?: string): string {
  if (lastSheet === undefined) return `${formatFormulaSheetNameForRef(firstSheet)}!`;
  const cleanFirst = firstSheet.trim();
  const cleanLast = lastSheet.trim();
  const isFirstBare = quoteSheetNameIfNeeded(cleanFirst) === cleanFirst;
  const isLastBare = quoteSheetNameIfNeeded(cleanLast) === cleanLast;
  if (isFirstBare && isLastBare) {
    return `${cleanFirst}:${cleanLast}!`;
  }
  return `'${cleanFirst.replace(/'/g, "''")}:${cleanLast.replace(/'/g, "''")}'!`;
}

function skipDoubleQuotedLiteral(expr: string, startPos: number): number {
  let cursor = startPos + 1;
  while (cursor < expr.length) {
    if (expr[cursor] === '"') {
      if (expr[cursor + 1] === '"') { cursor += 2; continue; }
      return cursor + 1;
    }
    cursor += 1;
  }
  return cursor;
}

function shrink3DSheetEndpointOnDelete(
  firstSheet: string,
  lastSheet: string,
  targetNameLower: string,
  sheetOrderBeforeDelete?: readonly string[]
): string | null {
  if (!sheetOrderBeforeDelete || sheetOrderBeforeDelete.length === 0) return null;
  const idx1 = sheetOrderBeforeDelete.findIndex((sh) => sh.toLowerCase() === firstSheet.toLowerCase());
  const idx2 = sheetOrderBeforeDelete.findIndex((sh) => sh.toLowerCase() === lastSheet.toLowerCase());
  if (idx1 < 0 || idx2 < 0 || idx1 === idx2) return null;
  const stepDir = idx1 < idx2 ? 1 : -1;
  const nextIdx1 = firstSheet.toLowerCase() === targetNameLower ? idx1 + stepDir : idx1;
  const nextIdx2 = lastSheet.toLowerCase() === targetNameLower ? idx2 - stepDir : idx2;
  const nextFirst = sheetOrderBeforeDelete[nextIdx1];
  const nextLast = sheetOrderBeforeDelete[nextIdx2];
  if (!nextFirst || !nextLast) return null;
  return nextIdx1 === nextIdx2
    ? formatSheetPrefixWithBang(nextFirst)
    : formatSheetPrefixWithBang(nextFirst, nextLast);
}

function applyMatchedSheetPrefixTransform(
  exprBody: string,
  cursor: number,
  prefix: { firstSheet: string; lastSheet?: string; bangEndPos: number },
  targetNameLower: string,
  mode: "rename" | "invalidate",
  nextSheetName: string,
  sheetOrderBeforeDelete?: readonly string[]
): { emitted: string; nextCursor: number } {
  const combinedColonName =
    prefix.lastSheet !== undefined ? `${prefix.firstSheet}:${prefix.lastSheet}` : undefined;
  if (combinedColonName !== undefined && combinedColonName.toLowerCase() === targetNameLower) {
    if (mode === "rename") {
      return { emitted: formatSheetPrefixWithBang(nextSheetName), nextCursor: prefix.bangEndPos };
    }
    const tailMatch = exprBody.slice(prefix.bangEndPos).match(SHEET_REF_TAIL_RE);
    return { emitted: "#REF!", nextCursor: prefix.bangEndPos + (tailMatch ? tailMatch[0].length : 0) };
  }
  const hitFirst = prefix.firstSheet.toLowerCase() === targetNameLower;
  const hitLast = prefix.lastSheet !== undefined && prefix.lastSheet.toLowerCase() === targetNameLower;
  if (!hitFirst && !hitLast) {
    return { emitted: exprBody.slice(cursor, prefix.bangEndPos), nextCursor: prefix.bangEndPos };
  }
  if (mode === "rename") {
    const nextFirst = hitFirst ? nextSheetName : prefix.firstSheet;
    const nextLast = prefix.lastSheet !== undefined ? (hitLast ? nextSheetName : prefix.lastSheet) : undefined;
    return { emitted: formatSheetPrefixWithBang(nextFirst, nextLast), nextCursor: prefix.bangEndPos };
  }
  if (prefix.lastSheet !== undefined) {
    const shrunkPrefix = shrink3DSheetEndpointOnDelete(prefix.firstSheet, prefix.lastSheet, targetNameLower, sheetOrderBeforeDelete);
    if (shrunkPrefix !== null) {
      return { emitted: shrunkPrefix, nextCursor: prefix.bangEndPos };
    }
  }
  const tailMatch = exprBody.slice(prefix.bangEndPos).match(SHEET_REF_TAIL_RE);
  return { emitted: "#REF!", nextCursor: prefix.bangEndPos + (tailMatch ? tailMatch[0].length : 0) };
}

function transformSheetReferencesInBody(
  exprBody: string,
  targetNameLower: string,
  mode: "rename" | "invalidate",
  nextSheetName = "",
  sheetOrderBeforeDelete?: readonly string[]
): string {
  let out = "";
  let cursor = 0;
  while (cursor < exprBody.length) {
    if (exprBody[cursor] === '"') {
      const literalEnd = skipDoubleQuotedLiteral(exprBody, cursor);
      out += exprBody.slice(cursor, literalEnd);
      cursor = literalEnd;
      continue;
    }
    const prefix = tryReadSheetPrefixAt(exprBody, cursor);
    if (prefix) {
      const step = applyMatchedSheetPrefixTransform(exprBody, cursor, prefix, targetNameLower, mode, nextSheetName, sheetOrderBeforeDelete);
      out += step.emitted;
      cursor = step.nextCursor;
      continue;
    }
    if (exprBody[cursor] === "'") {
      const quoted = readSingleQuotedSheetPart(exprBody, cursor);
      const nextIdx = quoted ? quoted.nextPos : cursor + 1;
      out += exprBody.slice(cursor, nextIdx);
      cursor = nextIdx;
      continue;
    }
    const identChunk = exprBody.slice(cursor).match(/^[A-Za-z0-9_$.\u4e00-\u9fa5]+/);
    const stepLen = identChunk ? identChunk[0].length : 1;
    out += exprBody.slice(cursor, cursor + stepLen);
    cursor += stepLen;
  }
  return out;
}

function syncDefinedNamesForSheetChange(
  definedNames: Record<string, string> | undefined,
  targetNameLower: string,
  mode: "rename" | "invalidate",
  nextSheetName = "",
  sheetOrderBeforeDelete?: readonly string[]
): void {
  if (!definedNames) return;
  const nextEntries: Array<[string, string]> = [];
  for (const [rawKey, rawExpr] of Object.entries(definedNames)) {
    delete definedNames[rawKey];
    const parsedKey = splitScopedDefinedNameKey(rawKey);
    const keySheet = parsedKey.scopeSheetName ?? "";
    const isScopedHit = keySheet !== "" && keySheet.toLowerCase() === targetNameLower;
    if (mode === "invalidate" && isScopedHit) continue;
    const updatedKey =
      mode === "rename" && isScopedHit && parsedKey.bareName
        ? formatScopedDefinedNameKey(nextSheetName, parsedKey.bareName)
        : rawKey;
    const hasLeadingEq = rawExpr.startsWith("=");
    const exprBody = hasLeadingEq ? rawExpr.slice(1) : rawExpr;
    const updatedBody = transformSheetReferencesInBody(exprBody, targetNameLower, mode, nextSheetName, sheetOrderBeforeDelete);
    nextEntries.push([updatedKey, hasLeadingEq ? `=${updatedBody}` : updatedBody]);
  }
  for (const [entryKey, entryVal] of nextEntries) {
    definedNames[entryKey] = entryVal;
  }
}

export function rewriteFormulaSheetReferences(
  exprBody: string,
  oldSheetName: string,
  nextSheetName: string
): string {
  const targetLower = oldSheetName.trim().toLowerCase();
  if (!targetLower) return exprBody;
  return transformSheetReferencesInBody(exprBody, targetLower, "rename", nextSheetName);
}

function syncWorkbookAuxiliarySheetRefs(
  sheets: readonly EtWorksheetData[],
  targetLower: string,
  mode: "rename" | "invalidate",
  nextName = "",
  sheetOrderBeforeDelete?: readonly string[]
): void {
  const rewriteOptEq = (expr: string): string => {
    const hasEq = expr.startsWith("=");
    const nextBody = transformSheetReferencesInBody(hasEq ? expr.slice(1) : expr, targetLower, mode, nextName, sheetOrderBeforeDelete);
    return hasEq ? `=${nextBody}` : nextBody;
  };
  for (const sh of sheets) {
    if (sh.chartConfig?.dataRange) sh.chartConfig.dataRange = rewriteOptEq(sh.chartConfig.dataRange);
    if (sh.hyperlinks) {
      for (const [coord, href] of Object.entries(sh.hyperlinks)) {
        if (href.startsWith("#")) sh.hyperlinks[coord] = `#${transformSheetReferencesInBody(href.slice(1), targetLower, mode, nextName, sheetOrderBeforeDelete)}`;
      }
    }
    const rt = sh.runtimeObjects;
    if (!rt) continue;
    for (const spark of Object.values(rt.sparklines ?? {})) {
      spark.sourceRange = transformSheetReferencesInBody(spark.sourceRange, targetLower, mode, nextName, sheetOrderBeforeDelete);
    }
    for (const pt of rt.pivotTables ?? []) {
      if (pt.sourceSheetName.trim().toLowerCase() === targetLower) {
        pt.sourceSheetName = mode === "rename" ? nextName : "#REF!";
      }
    }
    for (const cf of rt.conditionalRules ?? []) {
      if (cf.formulaExpr?.startsWith("=")) cf.formulaExpr = rewriteOptEq(cf.formulaExpr);
    }
    for (const dv of Object.values(rt.validationRules ?? {})) {
      if (dv.formula1?.startsWith("=")) dv.formula1 = rewriteOptEq(dv.formula1);
      if (dv.formula2?.startsWith("=")) dv.formula2 = rewriteOptEq(dv.formula2);
    }
    for (const vr of rt.validationRanges ?? []) {
      if (vr.rule.formula1?.startsWith("=")) vr.rule.formula1 = rewriteOptEq(vr.rule.formula1);
      if (vr.rule.formula2?.startsWith("=")) vr.rule.formula2 = rewriteOptEq(vr.rule.formula2);
    }
  }
}

export function renameWorksheetAndFixReferences(
  state: EtSpreadsheetState,
  sheetIdx: number,
  nextNameRaw: string,
  isLocaleAutoSync = false
): { ok: boolean; message: string } {
  if (!isLocaleAutoSync && state.isBookProtected) {
    return { ok: false, message: getWorkbookProtectedErrorMessage() };
  }
  const existingNames = state.sheets.map((sheetItem) => sheetItem.sheetName);
  const validation = validateEtWorksheetName(nextNameRaw, existingNames, sheetIdx);
  if (!validation.valid) {
    if (validation.reason === "duplicate") {
      return { ok: false, message: t("et.rename.duplicateNameError", { name: validation.normalizedName }) };
    }
    return { ok: false, message: t("et.rename.invalidNameError") };
  }
  const targetSheet = state.sheets[sheetIdx];
  if (!targetSheet) return { ok: false, message: t("et.rename.targetNotFoundError") };
  const trimmed = validation.normalizedName;
  const oldNameLower = targetSheet.sheetName.toLowerCase();
  targetSheet.sheetName = trimmed;
  if (!isLocaleAutoSync) {
    delete targetSheet.defaultTitleKey;
  }
  for (const sheetItem of state.sheets) {
    for (const [coord, rawVal] of Object.entries(sheetItem.cells)) {
      if (rawVal.startsWith("=")) {
        sheetItem.cells[coord] = `=${transformSheetReferencesInBody(rawVal.slice(1), oldNameLower, "rename", trimmed)}`;
      }
    }
  }
  syncWorkbookAuxiliarySheetRefs(state.sheets, oldNameLower, "rename", trimmed);
  syncDefinedNamesForSheetChange(state.definedNames, oldNameLower, "rename", trimmed);
  return { ok: true, message: t("et.rename.successToast", { name: trimmed }) };
}

export function deleteWorksheetAndInvalidateReferences(
  state: EtSpreadsheetState,
  sheetIdx = state.activeSheetIndex
): { ok: boolean; message: string } {
  if (state.isBookProtected) {
    return { ok: false, message: getWorkbookProtectedErrorMessage() };
  }
  const targetSheet = state.sheets[sheetIdx];
  if (!targetSheet) return { ok: false, message: t("et.rename.targetNotFoundError") };
  const visibleCount = state.sheets.filter((sheetItem) => !sheetItem.isHidden).length;
  if (!targetSheet.isHidden && visibleCount <= 1) {
    return { ok: false, message: t("et.sheets.cannotDeleteLastVisibleToast") };
  }
  if (state.sheets.length <= 1) {
    return { ok: false, message: t("et.sheets.cannotDeleteLastVisibleToast") };
  }
  const sheetOrderBeforeDelete = state.sheets.map((sheetItem) => sheetItem.sheetName);
  const deletedLower = targetSheet.sheetName.toLowerCase();
  state.sheets.splice(sheetIdx, 1);
  if (state.activeSheetIndex >= state.sheets.length) {
    state.activeSheetIndex = Math.max(0, state.sheets.length - 1);
  } else if (sheetIdx < state.activeSheetIndex) {
    state.activeSheetIndex = Math.max(0, state.activeSheetIndex - 1);
  }
  if (state.sheets[state.activeSheetIndex]?.isHidden) {
    const firstVisibleIdx = state.sheets.findIndex((sheetItem) => !sheetItem.isHidden);
    if (firstVisibleIdx >= 0) state.activeSheetIndex = firstVisibleIdx;
  }
  for (const sheetItem of state.sheets) {
    for (const [coord, rawVal] of Object.entries(sheetItem.cells)) {
      if (rawVal.startsWith("=")) {
        sheetItem.cells[coord] = `=${transformSheetReferencesInBody(rawVal.slice(1), deletedLower, "invalidate", "", sheetOrderBeforeDelete)}`;
      }
    }
  }
  syncWorkbookAuxiliarySheetRefs(state.sheets, deletedLower, "invalidate", "", sheetOrderBeforeDelete);
  syncDefinedNamesForSheetChange(state.definedNames, deletedLower, "invalidate", "", sheetOrderBeforeDelete);
  return { ok: true, message: "" };
}

export function autoFitColumnsInSheet(
  sheet: EtWorksheetData,
  colIndices: number[],
  maxRowCount: number,
  allSheetsMap: Record<string, Record<string, string>>
): void {
  sheet.colWidths = sheet.colWidths ?? {};
  for (const colIdx of colIndices) {
    let maxPixelEst = 64;
    for (let i = 1; i <= maxRowCount; i += 1) {
      const coord = buildCellCoordString(i, colIdx);
      const disp = evaluateFormulaCellWithAst(coord, sheet.cells, false, 0, allSheetsMap);
      if (!disp) continue;
      let widthUnits = 0;
      for (const ch of disp) {
        widthUnits += ch.charCodeAt(0) > 255 ? 14 : 8.5;
      }
      maxPixelEst = Math.max(maxPixelEst, Math.min(360, Math.ceil(widthUnits + 22)));
    }
    sheet.colWidths[colIdx] = maxPixelEst;
  }
}
