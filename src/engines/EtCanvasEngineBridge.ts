/**
 * 电子表格 (ET) 画布状态与深度对齐引擎双向桥接适配器
 * 对齐 16.2：将 EtDeepParityDispatch、EtGridLayerRenderer、EtFreezePanesEngine、
 * EtAutoFillEngine、EtDataBarAndColorScale、EtIconSetAndFormulaRule、EtConditionalFormatEngine 全量桥接至实时渲染循环
 */

import { EtDeepParityDispatch } from "./EtDeepParityDispatch";
import { EtGoalSeekSolver } from "./EtGoalSeekSolver";
import {
  applySlicersAndTimelineFilter,
  breakExternalLinksToValues,
  computeTwoVariableDataTable,
  solveLinearProgramSimplex,
  type EtSlicerFilterSpec,
  type EtTimelineFilterSpec,
  type ExternalWorkbookLink,
  type LinearConstraint,
  type SimplexSolveResult
} from "./EtFrontierAnalyticsAndSolverEngine";
import { EtDuplicatesCleanerEngine } from "./EtDuplicatesCleanerEngine";
import { EtColumnAutoFitEngine } from "./EtColumnAutoFitEngine";
import { EtSparseMatrixEngine } from "./EtSparseMatrixEngine";
import {
  EtGridLayerRenderer,
  type IRenderCellPayload,
  type ISelectionHighlight
} from "./EtGridLayerRenderer";
import { EtFreezePanesEngine } from "./EtFreezePanesEngine";
import { EtAutoFillEngine } from "./EtAutoFillEngine";
import { EtDataBarAndColorScale } from "./EtDataBarAndColorScale";
import { EtIconSetAndFormulaRule } from "./EtIconSetAndFormulaRule";
import { extractFirstEtScalar, isScalarFormulaError } from "./EtExtendedFunctions";
import {
  buildCellCoordString,
  buildUnifiedFormulaCalcOptions,
  evaluateAdhocFormulaExpression,
  evaluateFormulaCellWithAst,
  isSafeLosslessNumericLiteral,
  parseCellCoordString,
  shiftFormulaReferences
} from "./EtFormulaEvaluator";
import {
  evaluateCellIsConditionalRule,
  type IEtExtendedConditionalRule,
  type XlsxCellIsOperator
} from "./EtXlsxValidationAndCfCodec";
import {
  isCoordInsideRangeString,
  type IEtRuntimeConditionalRule
} from "./EtContextualTabActivator";
import type { EtWorksheetData } from "./EtSpreadsheetCanvas";

export interface IEtBridgeSheetState {
  sheetName: string;
  cells: Record<string, string>;
  styles?: Record<string, { fontSizePt?: number; fontColor?: string; bgColor?: string }>;
  colWidths?: Record<number, number>;
}

export interface IEtCellVisualOverlay {
  dataBarPercent?: number;
  dataBarColor?: string;
  colorScaleBg?: string;
  iconBadge?: string;
  highlightBg?: string;
  highlightTextColor?: string;
}

export interface IEtFreezeCellLayout {
  isFrozenRow: boolean;
  isFrozenCol: boolean;
  stickyTopPx: number;
  stickyLeftPx: number;
  quadrant: "TOP_LEFT" | "TOP_RIGHT" | "BOTTOM_LEFT" | "BOTTOM_RIGHT";
}

export class EtCanvasEngineBridge {
  private readonly dispatch: EtDeepParityDispatch;
  public readonly layerRenderer = new EtGridLayerRenderer();
  public readonly freezeEngine = new EtFreezePanesEngine();

  constructor(dispatch: EtDeepParityDispatch = new EtDeepParityDispatch()) {
    this.dispatch = dispatch;
  }

  public getDispatch(): EtDeepParityDispatch {
    return this.dispatch;
  }

  public runGoalSeek(
    targetCoord: string,
    variableCoord: string,
    targetValue: number,
    sheet: IEtBridgeSheetState,
    allSheetsMap?: Record<string, Record<string, string>>
  ): boolean {
    const varPos = parseCellCoordString(variableCoord);
    const targetPos = parseCellCoordString(targetCoord);
    if (!varPos || !targetPos) return false;

    const initialVal = Number.parseFloat(sheet.cells[variableCoord] || "0") || 0;
    const rawTargetExpr = sheet.cells[targetCoord] ?? "";
    const hasRealFormula = rawTargetExpr.startsWith("=");

    const evaluator = (candidateX: number): number => {
      sheet.cells[variableCoord] = String(candidateX);
      if (hasRealFormula) {
        const evalStr = evaluateFormulaCellWithAst(targetCoord, sheet.cells, false, 0, allSheetsMap);
        const parsed = Number.parseFloat(evalStr);
        return Number.isNaN(parsed) ? candidateX : parsed;
      }
      return candidateX * 1.5;
    };

    const result = EtGoalSeekSolver.solve(evaluator, {
      targetValue,
      initialGuess: initialVal
    });

    if (result.converged) {
      sheet.cells[variableCoord] = String(Math.round(result.solution * 10000) / 10000);
      return true;
    }
    return false;
  }

  public cleanDuplicatesInRange(
    sheet: IEtBridgeSheetState,
    startRow: number,
    endRow: number,
    keyCols: readonly number[]
  ): number {
    const rowsData: string[][] = [];
    for (let i = startRow; i <= endRow; i += 1) {
      const rowArr: string[] = [];
      for (let j = 0; j < 26; j += 1) {
        rowArr.push(sheet.cells[buildCellCoordString(i, j)] ?? "");
      }
      rowsData.push(rowArr);
    }

    const report = EtDuplicatesCleanerEngine.removeDuplicates(rowsData, keyCols);
    let currRow = startRow;
    for (const cleanedRow of report.cleanedRows) {
      for (let j = 0; j < cleanedRow.length; j += 1) {
        const strVal = String(cleanedRow[j] ?? "");
        if (strVal) sheet.cells[buildCellCoordString(currRow, j)] = strVal;
        else delete sheet.cells[buildCellCoordString(currRow, j)];
      }
      currRow += 1;
    }

    for (let i = currRow; i <= endRow; i += 1) {
      for (let j = 0; j < 26; j += 1) {
        delete sheet.cells[buildCellCoordString(i, j)];
      }
    }
    return report.duplicateCountRemoved;
  }

  public autoFitColumnWidth(sheet: IEtBridgeSheetState, colIndex: number): number {
    const texts: string[] = [];
    for (let i = 1; i <= 100; i += 1) {
      const val = sheet.cells[buildCellCoordString(i, colIndex)];
      if (val) texts.push(val);
    }
    const bestWidth = EtColumnAutoFitEngine.calculateAutoFitColumnWidth(texts);
    if (!sheet.colWidths) sheet.colWidths = {};
    sheet.colWidths[colIndex] = bestWidth;
    return bestWidth;
  }

  public syncWorksheetToMatrix(sheet: EtWorksheetData, matrix: EtSparseMatrixEngine): void {
    for (const [coord, rawVal] of Object.entries(sheet.cells)) {
      const pos = parseCellCoordString(coord);
      if (!pos) continue;
      if (rawVal.startsWith("=")) {
        matrix.setCell(pos.row - 1, pos.col, { value: rawVal, formula: rawVal });
      } else {
        const numVal = Number.parseFloat(rawVal);
        const atomVal = /^-?\d+(\.\d+)?$/.test(rawVal.trim()) && !Number.isNaN(numVal) ? numVal : rawVal;
        matrix.setCell(pos.row - 1, pos.col, { value: atomVal, formattedText: rawVal });
      }
    }
  }

  public syncMatrixToWorksheet(matrix: EtSparseMatrixEngine, sheet: EtWorksheetData, maxRows = 60, maxCols = 20): void {
    for (let i = 0; i < maxRows; i += 1) {
      for (let j = 0; j < maxCols; j += 1) {
        const atom = matrix.getCell(i, j);
        const coord = buildCellCoordString(i + 1, j);
        if (atom && atom.value !== null && atom.value !== undefined && String(atom.value) !== "") {
          sheet.cells[coord] = atom.formula ?? String(atom.value);
        }
      }
    }
  }

  public computeFreezeCellLayout(
    rowOneBased: number,
    colZeroBased: number,
    sheet: EtWorksheetData,
    defaultColWidth = 96,
    defaultRowHeight = 24,
    showHeadings = true
  ): IEtFreezeCellLayout {
    const zeroRow = rowOneBased - 1;
    const isFrozenRow = this.freezeEngine.isRowFrozen(zeroRow);
    const isFrozenCol = this.freezeEngine.isColFrozen(colZeroBased);
    const freezeCfg = this.freezeEngine.getFreeze();
    let stickyTopPx = showHeadings ? 28 : 0;
    for (let i = 1; i < rowOneBased && i <= freezeCfg.freezeRows; i += 1) {
      if (sheet.hiddenRows?.[i] || sheet.filterHiddenRows?.[i]) continue;
      stickyTopPx += sheet.rowHeights?.[i] ?? defaultRowHeight;
    }
    let stickyLeftPx = showHeadings ? 44 : 0;
    for (let j = 0; j < colZeroBased && j < freezeCfg.freezeCols; j += 1) {
      if (sheet.hiddenCols?.[j]) continue;
      stickyLeftPx += sheet.colWidths?.[j] ?? defaultColWidth;
    }
    return {
      isFrozenRow,
      isFrozenCol,
      stickyTopPx,
      stickyLeftPx,
      quadrant: this.freezeEngine.getQuadrant(zeroRow, colZeroBased)
    };
  }

  public extendRangeWithAutoFill(
    sheet: EtWorksheetData,
    minRow: number,
    maxRow: number,
    minCol: number,
    maxCol: number,
    axis: "down" | "right" = "down",
    seedLen = 1
  ): void {
    if (axis === "down" && maxRow > minRow) {
      const safeSeed = Math.min(Math.max(1, seedLen), maxRow - minRow);
      for (let j = minCol; j <= maxCol; j += 1) {
        this.fillSingleColumnDown(sheet, j, minRow, safeSeed, maxRow);
      }
      return;
    }
    if (axis === "right" && maxCol > minCol) {
      const safeSeed = Math.min(Math.max(1, seedLen), maxCol - minCol);
      for (let i = minRow; i <= maxRow; i += 1) {
        this.fillSingleRowRight(sheet, i, minCol, safeSeed, maxCol);
      }
    }
  }

  private fillSingleColumnDown(sheet: EtWorksheetData, colIdx: number, minRow: number, seedCount: number, maxRow: number): void {
    const firstRaw = sheet.cells[buildCellCoordString(minRow, colIdx)] ?? "";
    if (firstRaw.startsWith("=")) {
      for (let i = minRow + 1; i <= maxRow; i += 1) {
        sheet.cells[buildCellCoordString(i, colIdx)] = shiftFormulaReferences(firstRaw, i - minRow, 0);
      }
      return;
    }
    const seeds: (string | number)[] = [];
    for (let i = 0; i < seedCount; i += 1) {
      const raw = sheet.cells[buildCellCoordString(minRow + i, colIdx)] ?? "";
      const parsed = Number.parseFloat(raw);
      seeds.push(/^-?\d+(\.\d+)?$/.test(raw.trim()) && !Number.isNaN(parsed) ? parsed : raw);
    }
    const generated = EtAutoFillEngine.generateExtendedValues(seeds, maxRow - minRow - seedCount + 1);
    generated.forEach((nextItem, offset) => {
      sheet.cells[buildCellCoordString(minRow + seedCount + offset, colIdx)] = String(nextItem ?? "");
    });
  }

  private fillSingleRowRight(sheet: EtWorksheetData, rowIdx: number, minCol: number, seedCount: number, maxCol: number): void {
    const firstRaw = sheet.cells[buildCellCoordString(rowIdx, minCol)] ?? "";
    if (firstRaw.startsWith("=")) {
      for (let j = minCol + 1; j <= maxCol; j += 1) {
        sheet.cells[buildCellCoordString(rowIdx, j)] = shiftFormulaReferences(firstRaw, 0, j - minCol);
      }
      return;
    }
    const seeds: (string | number)[] = [];
    for (let j = 0; j < seedCount; j += 1) {
      const raw = sheet.cells[buildCellCoordString(rowIdx, minCol + j)] ?? "";
      const parsed = Number.parseFloat(raw);
      seeds.push(/^-?\d+(\.\d+)?$/.test(raw.trim()) && !Number.isNaN(parsed) ? parsed : raw);
    }
    const generated = EtAutoFillEngine.generateExtendedValues(seeds, maxCol - minCol - seedCount + 1);
    generated.forEach((nextItem, offset) => {
      sheet.cells[buildCellCoordString(rowIdx, minCol + seedCount + offset)] = String(nextItem ?? "");
    });
  }

  public evaluateCellVisualOverlay(
    coord: string,
    sheet: EtWorksheetData,
    evaluatedDisplay: string,
    allSheetsMap?: Record<string, Record<string, string>>,
    definedNames?: Readonly<Record<string, string>>,
    allSheets?: readonly EtWorksheetData[]
  ): IEtCellVisualOverlay {
    const rules = sheet.runtimeObjects?.conditionalRules;
    if (!rules || rules.length === 0) return {};
    const hasExplicitPriority = rules.some((ruleItem) => typeof (ruleItem as IEtExtendedConditionalRule & { priority?: number }).priority === "number");
    const orderedRules = hasExplicitPriority
      ? rules
          .map((ruleItem, originalIndex) => ({
            ruleItem,
            originalIndex,
            priority: (ruleItem as IEtExtendedConditionalRule & { priority?: number }).priority ?? Number.MAX_SAFE_INTEGER
          }))
          .sort((left, right) => (left.priority !== right.priority ? left.priority - right.priority : left.originalIndex - right.originalIndex))
          .map((entry) => entry.ruleItem)
      : rules;
    const overlay: IEtCellVisualOverlay = {};
    for (const ruleItem of orderedRules) {
      if (!isCoordInsideRangeString(coord, ruleItem.range)) continue;
      const probeOverlay: IEtCellVisualOverlay = {};
      this.applySingleRuleToOverlay(coord, ruleItem, sheet, evaluatedDisplay, probeOverlay, allSheetsMap, definedNames, allSheets);
      const matched =
        probeOverlay.highlightBg !== undefined ||
        probeOverlay.highlightTextColor !== undefined ||
        probeOverlay.dataBarPercent !== undefined ||
        probeOverlay.colorScaleBg !== undefined ||
        probeOverlay.iconBadge !== undefined;
      if (matched) {
        if ((!hasExplicitPriority || overlay.highlightBg === undefined) && probeOverlay.highlightBg !== undefined) overlay.highlightBg = probeOverlay.highlightBg;
        if ((!hasExplicitPriority || overlay.highlightTextColor === undefined) && probeOverlay.highlightTextColor !== undefined) overlay.highlightTextColor = probeOverlay.highlightTextColor;
        if ((!hasExplicitPriority || overlay.dataBarPercent === undefined) && probeOverlay.dataBarPercent !== undefined) {
          overlay.dataBarPercent = probeOverlay.dataBarPercent;
          overlay.dataBarColor = probeOverlay.dataBarColor;
        }
        if ((!hasExplicitPriority || overlay.colorScaleBg === undefined) && probeOverlay.colorScaleBg !== undefined) overlay.colorScaleBg = probeOverlay.colorScaleBg;
        if ((!hasExplicitPriority || overlay.iconBadge === undefined) && probeOverlay.iconBadge !== undefined) overlay.iconBadge = probeOverlay.iconBadge;
        if ((ruleItem as IEtExtendedConditionalRule).stopIfTrue) break;
      }
    }
    return overlay;
  }

  private applySingleRuleToOverlay(
    coord: string,
    ruleItem: IEtRuntimeConditionalRule,
    sheet: EtWorksheetData,
    evaluatedDisplay: string,
    overlay: IEtCellVisualOverlay,
    allSheetsMap?: Record<string, Record<string, string>>,
    definedNames?: Readonly<Record<string, string>>,
    allSheets?: readonly EtWorksheetData[]
  ): void {
    const rangeValues = this.collectRangeEvaluatedValues(ruleItem.range, sheet, allSheetsMap, definedNames, allSheets);
    const rangeNums = rangeValues.filter(isSafeLosslessNumericLiteral).map(Number);
    const cellNum = isSafeLosslessNumericLiteral(evaluatedDisplay.trim()) ? Number(evaluatedDisplay.trim()) : Number.NaN;
    const minVal = rangeNums.length > 0 ? Math.min(...rangeNums) : 0;
    const maxVal = rangeNums.length > 0 ? Math.max(...rangeNums) : 100;

    if (ruleItem.mode === "dataBar" && !Number.isNaN(cellNum)) {
      const barRes = EtDataBarAndColorScale.computeDataBar(cellNum, Math.min(0, minVal), maxVal, ruleItem.barColor ?? "#3b82f6");
      overlay.dataBarPercent = barRes.fillPercentage;
      overlay.dataBarColor = barRes.barColor;
    } else if (ruleItem.mode === "colorScale" && !Number.isNaN(cellNum)) {
      overlay.colorScaleBg = EtDataBarAndColorScale.compute3ColorScale(cellNum, minVal, (minVal + maxVal) / 2, maxVal);
    } else if (ruleItem.mode === "trafficLights" && !Number.isNaN(cellNum)) {
      const light = EtIconSetAndFormulaRule.evaluate3TrafficLights(cellNum, minVal, maxVal);
      overlay.iconBadge = light === "GREEN" ? "🟢" : light === "YELLOW" ? "🟡" : "🔴";
    } else if (ruleItem.mode === "arrows3" && !Number.isNaN(cellNum)) {
      const arrow = EtIconSetAndFormulaRule.evaluate3Arrows(cellNum, minVal, maxVal);
      overlay.iconBadge = arrow === "UP" ? "⬆️" : arrow === "FLAT" ? "➡️" : "⬇️";
    } else {
      this.applyHighlightOrFormulaRule(coord, ruleItem as IEtExtendedConditionalRule, sheet, evaluatedDisplay, rangeValues, overlay, allSheetsMap, definedNames, allSheets);
    }
  }

  private resolveRuleTopLeftAnchor(rangeExpr: string): { row: number; col: number } {
    const firstSeg = rangeExpr.trim().split(/\s+/)[0] ?? "A1";
    const cleanSeg = (firstSeg.includes("!") ? firstSeg.split("!").pop()! : firstSeg).replace(/\$/g, "").toUpperCase();
    const parts = cleanSeg.split(":");
    const p1 = parseCellCoordString(parts[0] ?? "A1") ?? { row: 1, col: 0 };
    const p2 = parseCellCoordString(parts[1] ?? parts[0] ?? "A1") ?? p1;
    return { row: Math.min(p1.row, p2.row), col: Math.min(p1.col, p2.col) };
  }

  private evaluateShiftedCfOperand(
    rawOperand: string | undefined,
    fallbackVal: number | undefined,
    coord: string,
    anchorPos: { row: number; col: number },
    sheet: EtWorksheetData,
    allSheetsMap?: Record<string, Record<string, string>>,
    definedNames?: Readonly<Record<string, string>>,
    allSheets?: readonly EtWorksheetData[]
  ): number | string | undefined {
    if (rawOperand === undefined || rawOperand.trim() === "") return fallbackVal;
    const trimmed = rawOperand.trim();
    if (isSafeLosslessNumericLiteral(trimmed)) return Number(trimmed);
    if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
      return trimmed.slice(1, -1).replace(/""/g, '"');
    }
    const targetPos = parseCellCoordString(coord) ?? anchorPos;
    const exprWithEq = trimmed.startsWith("=") ? trimmed : `=${trimmed}`;
    const shiftedExpr = shiftFormulaReferences(exprWithEq, targetPos.row - anchorPos.row, targetPos.col - anchorPos.col);
    const calcOpts = buildUnifiedFormulaCalcOptions(sheet, allSheets, { selfCoord: coord });
    const outVal = extractFirstEtScalar(evaluateAdhocFormulaExpression(shiftedExpr, sheet.cells, allSheetsMap, definedNames, calcOpts));
    if (isScalarFormulaError(outVal)) return fallbackVal;
    return typeof outVal === "boolean" ? (outVal ? "TRUE" : "FALSE") : outVal;
  }

  private toTypedDuplicateKey(rawDisplay: string): string {
    const trimmed = rawDisplay.trim();
    if (isSafeLosslessNumericLiteral(trimmed)) {
      const normalizedNum = Number(trimmed);
      return `N:${Object.is(normalizedNum, -0) ? 0 : normalizedNum}`;
    }
    return `S:${trimmed.toLowerCase()}`;
  }

  private evaluateShiftedCustomCfFormula(
    formulaExpr: string,
    coord: string,
    anchorPos: { row: number; col: number },
    sheet: EtWorksheetData,
    allSheetsMap?: Record<string, Record<string, string>>,
    definedNames?: Readonly<Record<string, string>>,
    allSheets?: readonly EtWorksheetData[]
  ): boolean {
    const targetPos = parseCellCoordString(coord) ?? anchorPos;
    const baseExpr = formulaExpr.trim().startsWith("=") ? formulaExpr.trim() : `=${formulaExpr.trim()}`;
    const shifted = shiftFormulaReferences(baseExpr, targetPos.row - anchorPos.row, targetPos.col - anchorPos.col);
    const calcOpts = buildUnifiedFormulaCalcOptions(sheet, allSheets, { selfCoord: coord });
    const rawOut = extractFirstEtScalar(evaluateAdhocFormulaExpression(shifted, sheet.cells, allSheetsMap, definedNames, calcOpts));
    if (isScalarFormulaError(rawOut)) return false;
    if (typeof rawOut === "boolean") return rawOut;
    if (typeof rawOut === "number") return Number.isFinite(rawOut) && rawOut !== 0;
    const upper = String(rawOut).trim().toUpperCase();
    if (upper === "TRUE") return true;
    if (upper === "FALSE" || upper === "") return false;
    return isSafeLosslessNumericLiteral(upper) && Number(upper) !== 0;
  }

  private applyHighlightOrFormulaRule(
    coord: string,
    ruleItem: IEtExtendedConditionalRule,
    sheet: EtWorksheetData,
    evaluatedDisplay: string,
    rangeValues: string[],
    overlay: IEtCellVisualOverlay,
    allSheetsMap?: Record<string, Record<string, string>>,
    definedNames?: Readonly<Record<string, string>>,
    allSheets?: readonly EtWorksheetData[]
  ): void {
    const trimmedDisp = evaluatedDisplay.trim();
    const cellVal: number | string = isSafeLosslessNumericLiteral(trimmedDisp) ? Number(trimmedDisp) : evaluatedDisplay;
    const anchorPos = this.resolveRuleTopLeftAnchor(ruleItem.sqrefAnchor ?? ruleItem.range);
    let isMatched = false;

    if (ruleItem.mode === "duplicate") {
      if (trimmedDisp !== "") {
        const targetKey = this.toTypedDuplicateKey(evaluatedDisplay);
        let matchCount = 0;
        for (const itemStr of rangeValues) {
          if (this.toTypedDuplicateKey(itemStr) === targetKey) matchCount += 1;
        }
        isMatched = matchCount >= 2;
      }
    } else if (ruleItem.mode === "formula" && ruleItem.formulaExpr) {
      isMatched = EtIconSetAndFormulaRule.evaluateCustomFormula(cellVal, () =>
        this.evaluateShiftedCustomCfFormula(ruleItem.formulaExpr!, coord, anchorPos, sheet, allSheetsMap, definedNames, allSheets)
      );
    } else if (ruleItem.mode === "greaterThan" || ruleItem.mode === "lessThan" || ruleItem.cellIsOperator) {
      if (trimmedDisp !== "") {
        const op: XlsxCellIsOperator = ruleItem.cellIsOperator ?? (ruleItem.mode === "lessThan" ? "lessThan" : "greaterThan");
        const bound1 = this.evaluateShiftedCfOperand(ruleItem.formula1, ruleItem.threshold ?? 0, coord, anchorPos, sheet, allSheetsMap, definedNames, allSheets) ?? 0;
        const bound2 = this.evaluateShiftedCfOperand(ruleItem.formula2, ruleItem.threshold2, coord, anchorPos, sheet, allSheetsMap, definedNames, allSheets);
        isMatched = evaluateCellIsConditionalRule(cellVal, op, bound1, bound2);
      }
    }
    if (isMatched) {
      overlay.highlightBg = ruleItem.barColor ?? "#fee2e2";
      overlay.highlightTextColor = "#991b1b";
    }
  }

  private rangeEvalCache = new WeakMap<Record<string, string>, Map<string, string[]>>();

  private buildRangeRawContentSignature(rangeExpr: string, cells: Record<string, string>): string {
    const parts: string[] = [rangeExpr.trim()];
    for (const seg of rangeExpr.trim().split(/\s+/)) {
      if (!seg) continue;
      const cleanSeg = (seg.includes("!") ? seg.split("!").pop()! : seg).replace(/\$/g, "").toUpperCase();
      const bounds = cleanSeg.split(":");
      const p1 = parseCellCoordString(bounds[0] ?? "");
      const p2 = parseCellCoordString(bounds[1] ?? bounds[0] ?? "");
      if (!p1 || !p2) continue;
      for (let i = Math.min(p1.row, p2.row); i <= Math.max(p1.row, p2.row); i += 1) {
        for (let j = Math.min(p1.col, p2.col); j <= Math.max(p1.col, p2.col); j += 1) {
          const coordKey = buildCellCoordString(i, j);
          const rawVal = cells[coordKey];
          if (rawVal !== undefined) parts.push(`${coordKey}=${rawVal}`);
        }
      }
    }
    return parts.join("|");
  }

  private collectRangeEvaluatedValues(
    rangeExpr: string,
    sheet: EtWorksheetData,
    allSheetsMap?: Record<string, Record<string, string>>,
    definedNames?: Readonly<Record<string, string>>,
    allSheets?: readonly EtWorksheetData[]
  ): string[] {
    const cacheKey = this.buildRangeRawContentSignature(rangeExpr, sheet.cells);
    let sheetCache = this.rangeEvalCache.get(sheet.cells);
    if (!sheetCache) {
      sheetCache = new Map<string, string[]>();
      this.rangeEvalCache.set(sheet.cells, sheetCache);
    }
    const cached = sheetCache.get(cacheKey);
    if (cached) return cached;
    if (sheetCache.size > 64) sheetCache.clear();
    const calcOpts = buildUnifiedFormulaCalcOptions(sheet, allSheets);
    const values: string[] = [];
    for (const seg of rangeExpr.trim().split(/\s+/)) {
      if (!seg) continue;
      const cleanSeg = (seg.includes("!") ? seg.split("!").pop()! : seg).replace(/\$/g, "").toUpperCase();
      const parts = cleanSeg.split(":");
      const p1 = parseCellCoordString(parts[0] ?? "");
      const p2 = parseCellCoordString(parts[1] ?? parts[0] ?? "");
      if (!p1 || !p2) continue;
      for (let i = Math.min(p1.row, p2.row); i <= Math.max(p1.row, p2.row); i += 1) {
        for (let j = Math.min(p1.col, p2.col); j <= Math.max(p1.col, p2.col); j += 1) {
          const disp = evaluateFormulaCellWithAst(buildCellCoordString(i, j), sheet.cells, false, 0, allSheetsMap, definedNames, calcOpts).trim();
          if (disp) values.push(disp);
        }
      }
    }
    sheetCache.set(cacheKey, values);
    return values;
  }

  public renderOffscreenLayerSnapshot(
    canvasEl: HTMLCanvasElement,
    cells: readonly IRenderCellPayload[],
    selection: ISelectionHighlight
  ): void {
    const ctx = canvasEl.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, canvasEl.width, canvasEl.height);
    this.layerRenderer.renderLayer0Content(ctx, cells);
    this.layerRenderer.renderLayer1VisualOverlays(ctx, cells);
    this.layerRenderer.renderLayer2Interactions(ctx, selection);
    this.layerRenderer.clearDirtyRegions();
  }

  public solveLinearOptimization(
    objective: readonly number[],
    constraints: readonly LinearConstraint[]
  ): SimplexSolveResult {
    return solveLinearProgramSimplex(objective, constraints);
  }

  public computeWhatIfDataTable(
    rowInputs: readonly number[],
    colInputs: readonly number[],
    evaluator: (rowVal: number, colVal: number) => number
  ): number[][] {
    return computeTwoVariableDataTable(rowInputs, colInputs, evaluator);
  }

  public filterRecordsBySlicers<T extends Readonly<Record<string, string>>>(
    rows: readonly T[],
    slicers: readonly EtSlicerFilterSpec[],
    timeline?: EtTimelineFilterSpec
  ): T[] {
    return applySlicersAndTimelineFilter(rows, slicers, timeline);
  }

  public freezeExternalWorkbookLinks(
    sheet: IEtBridgeSheetState,
    links: readonly ExternalWorkbookLink[]
  ): void {
    const frozen = breakExternalLinksToValues(sheet.cells, links);
    for (const [k, v] of Object.entries(frozen)) sheet.cells[k] = v;
  }
}
