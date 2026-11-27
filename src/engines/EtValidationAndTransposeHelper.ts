/**
 * 电子表格 (ET) 数据验证全入口拦截与转置粘贴保真辅助模块
 * 支持转置四周边框互换、合并覆盖子格残留清除、动态公式阈值、相对偏移、CUSTOM 与批量拦截
 */

import { isEnglishLocale } from "../i18n";
import { isCoordInsideRangeString, lookupWorksheetValidationRule } from "./EtContextualTabActivator";
import { EtDataValidationEngine, type IDataValidationRule } from "./EtDataValidationEngine";
import {
  buildCellCoordString,
  buildUnifiedFormulaCalcOptions,
  evaluateAdhocFormulaExpression,
  lookupDefinedNameExpression,
  parseCellCoordString,
  shiftFormulaReferences
} from "./EtFormulaEvaluator";
import { extractFirstEtScalar, isScalarFormulaError } from "./EtExtendedFunctions";
import { isFormulaLikeListValidationExpr, isQuotedStaticValidationList } from "./EtXlsxValidationAndCfCodec";
import type { EtCellStyle, EtMergeSpan, EtWorksheetData } from "./EtSpreadsheetCanvas";

export function transposeCellStyleBorders(style: EtCellStyle, shouldTranspose: boolean): EtCellStyle {
  const cloned: EtCellStyle = { ...style };
  if (!shouldTranspose) return cloned;
  const origTop = style.borderTop;
  const origBottom = style.borderBottom;
  const origLeft = style.borderLeft;
  const origRight = style.borderRight;
  delete cloned.borderTop;
  delete cloned.borderBottom;
  delete cloned.borderLeft;
  delete cloned.borderRight;
  if (origLeft !== undefined) cloned.borderTop = origLeft;
  if (origRight !== undefined) cloned.borderBottom = origRight;
  if (origTop !== undefined) cloned.borderLeft = origTop;
  if (origBottom !== undefined) cloned.borderRight = origBottom;
  return cloned;
}

export function clearMergedSubCellResiduals(
  sheet: EtWorksheetData,
  anchorRow: number,
  anchorCol: number,
  span: EtMergeSpan
): void {
  if (span.rowSpan <= 1 && span.colSpan <= 1) return;
  for (let i = 0; i < span.rowSpan; i += 1) {
    for (let j = 0; j < span.colSpan; j += 1) {
      if (i === 0 && j === 0) continue;
      const coveredCoord = buildCellCoordString(anchorRow + i, anchorCol + j);
      delete sheet.cells[coveredCoord];
      if (sheet.externalFormulaCache) {
        delete sheet.externalFormulaCache[coveredCoord];
      }
    }
  }
}

export function resolveValidationRuleAnchorCoord(sheet: EtWorksheetData, targetCoord: string): string {
  const upperCoord = targetCoord.trim().toUpperCase();
  const rangeEntries = sheet.runtimeObjects?.validationRanges ?? [];
  for (let i = rangeEntries.length - 1; i >= 0; i -= 1) {
    const sqref = rangeEntries[i]?.sqref ?? "";
    for (const seg of sqref.trim().split(/\s+/)) {
      if (seg && isCoordInsideRangeString(upperCoord, seg)) {
        const firstAnchor = seg.split(":")[0]?.replace(/\$/g, "").trim().toUpperCase();
        if (firstAnchor && parseCellCoordString(firstAnchor)) return firstAnchor;
      }
    }
  }
  return upperCoord;
}

function shiftValidationFormulaIfNeeded(rawFormula: string | undefined, anchorCoord: string, targetCoord: string): string | undefined {
  if (!rawFormula) return undefined;
  const trimmed = rawFormula.trim();
  if (!trimmed) return undefined;
  const anchorPos = parseCellCoordString(anchorCoord);
  const targetPos = parseCellCoordString(targetCoord);
  if (!anchorPos || !targetPos || (anchorPos.row === targetPos.row && anchorPos.col === targetPos.col)) {
    return trimmed;
  }
  const withEq = trimmed.startsWith("=") ? trimmed : `=${trimmed}`;
  return shiftFormulaReferences(withEq, targetPos.row - anchorPos.row, targetPos.col - anchorPos.col);
}

function isLikelyDynamicBoundFormula(rawBound: string | undefined): boolean {
  if (!rawBound) return false;
  const trimmed = rawBound.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("=")) return true;
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed)) return false;
  if (/^\d{4}-\d{1,2}-\d{1,2}$/.test(trimmed)) return false;
  return true;
}

function evaluateDynamicValidationBound(
  rawBound: string | undefined,
  anchorCoord: string,
  targetCoord: string,
  virtualCells: Record<string, string>,
  sheet: EtWorksheetData,
  allSheetsMap?: Record<string, Record<string, string>>,
  definedNames?: Readonly<Record<string, string>>
): string | undefined {
  if (!rawBound) return undefined;
  if (!isLikelyDynamicBoundFormula(rawBound)) return rawBound;
  const shifted = shiftValidationFormulaIfNeeded(rawBound, anchorCoord, targetCoord) ?? rawBound;
  const calcOpts = buildUnifiedFormulaCalcOptions(sheet, undefined, { selfCoord: targetCoord });
  const virtualAll = allSheetsMap ? { ...allSheetsMap, [sheet.sheetName]: virtualCells } : undefined;
  const rawVal = evaluateAdhocFormulaExpression(shifted, virtualCells, virtualAll, definedNames, calcOpts);
  const firstSc = extractFirstEtScalar(rawVal);
  if (isScalarFormulaError(firstSc)) return "#ERROR!";
  if (typeof firstSc === "boolean") return firstSc ? "1" : "0";
  return String(firstSc);
}

export function evaluateCustomValidationFormula(
  formula1: string | undefined,
  anchorCoord: string,
  targetCoord: string,
  nextRawValue: string,
  sheet: EtWorksheetData,
  allSheetsMap?: Record<string, Record<string, string>>,
  definedNames?: Readonly<Record<string, string>>
): boolean {
  const expr = (formula1 ?? "").trim();
  if (!expr) return true;
  const shifted = shiftValidationFormulaIfNeeded(expr, anchorCoord, targetCoord) ?? expr;
  const normTarget = targetCoord.trim().toUpperCase();
  const virtualCells: Record<string, string> = { ...sheet.cells, [normTarget]: nextRawValue };
  const virtualAll = allSheetsMap ? { ...allSheetsMap, [sheet.sheetName]: virtualCells } : undefined;
  const calcOpts = buildUnifiedFormulaCalcOptions(sheet, undefined, { selfCoord: normTarget });
  const evaluated = evaluateAdhocFormulaExpression(shifted, virtualCells, virtualAll, definedNames, calcOpts);
  const scalarOut = extractFirstEtScalar(evaluated);
  if (isScalarFormulaError(scalarOut)) return false;
  if (typeof scalarOut === "boolean") return scalarOut;
  if (typeof scalarOut === "number") return Number.isFinite(scalarOut) && scalarOut !== 0;
  const upperStr = String(scalarOut).trim().toUpperCase();
  if (upperStr === "TRUE") return true;
  if (upperStr === "FALSE" || upperStr === "") return false;
  const parsed = Number(upperStr);
  return Number.isFinite(parsed) && parsed !== 0;
}

export function buildResolvedValidationRuleForCell(
  rule: IDataValidationRule,
  sheet: EtWorksheetData,
  coord: string,
  nextRawValue: string,
  allSheetsMap?: Record<string, Record<string, string>>,
  definedNames?: Readonly<Record<string, string>>
): IDataValidationRule {
  if (rule.type === "LIST" || rule.type === "CUSTOM" || rule.type === "ANY") {
    return rule;
  }
  const normCoord = coord.trim().toUpperCase();
  const anchorCoord = resolveValidationRuleAnchorCoord(sheet, normCoord);
  const virtualCells: Record<string, string> = { ...sheet.cells, [normCoord]: nextRawValue };
  const evalF1 = evaluateDynamicValidationBound(rule.formula1, anchorCoord, normCoord, virtualCells, sheet, allSheetsMap, definedNames);
  const evalF2 = evaluateDynamicValidationBound(rule.formula2, anchorCoord, normCoord, virtualCells, sheet, allSheetsMap, definedNames);
  return {
    ...rule,
    formula1: evalF1 ?? rule.formula1,
    formula2: evalF2 ?? rule.formula2
  };
}

export function resolveValidationDropdownList(
  formula1Raw: string | undefined,
  sheet: EtWorksheetData,
  allSheetsMap?: Record<string, Record<string, string>>,
  definedNames?: Readonly<Record<string, string>>
): string[] {
  const raw = (formula1Raw ?? "").trim();
  if (!raw) return [];
  if (isQuotedStaticValidationList(raw)) {
    return raw.slice(1, -1).replace(/""/g, '"').split(",").map((seg) => seg.trim()).filter((seg) => seg.length > 0);
  }
  const bareExpr = raw.replace(/^=/, "").trim();
  const hasNamedMatch = lookupDefinedNameExpression(definedNames, bareExpr, sheet.sheetName) !== undefined;
  if (!isFormulaLikeListValidationExpr(raw) && !hasNamedMatch) {
    return raw.split(",").map((seg) => seg.trim()).filter((seg) => seg.length > 0);
  }
  const evaluated = evaluateAdhocFormulaExpression(raw, sheet.cells, allSheetsMap, definedNames, buildUnifiedFormulaCalcOptions(sheet));
  if (typeof evaluated === "string" && evaluated.startsWith("#")) return [];
  const flatItems = Array.isArray(evaluated)
    ? evaluated.flatMap((rowOrItem) => (Array.isArray(rowOrItem) ? rowOrItem : [rowOrItem]))
    : [evaluated];
  const collected: string[] = [];
  for (const scalarItem of flatItems) {
    if (scalarItem === "" || (typeof scalarItem === "string" && scalarItem.startsWith("#"))) continue;
    const textVal = typeof scalarItem === "boolean" ? (scalarItem ? "TRUE" : "FALSE") : String(scalarItem).trim();
    if (textVal) collected.push(textVal);
  }
  return collected;
}

export function validateSingleCellCommitCandidate(
  sheet: EtWorksheetData,
  coord: string,
  nextValue: string,
  allSheetsMap?: Record<string, Record<string, string>>,
  definedNames?: Readonly<Record<string, string>>
): { allowed: boolean; isWarning?: boolean; message?: string; dropdownOptions?: string[] } {
  const rule = lookupWorksheetValidationRule(sheet, coord);
  if (!rule || rule.type === "ANY" || nextValue.startsWith("=")) return { allowed: true };
  const cellStyle = sheet.styles?.[coord.toUpperCase()] ?? sheet.styles?.[coord];
  let candidate: string | number;
  if (nextValue.startsWith("'")) {
    candidate = nextValue.slice(1);
  } else if (cellStyle?.numFmt === "text") {
    candidate = nextValue;
  } else {
    const trimmed = nextValue.trim();
    const numVal = trimmed !== "" ? Number(trimmed) : Number.NaN;
    candidate = Number.isFinite(numVal) ? numVal : nextValue;
  }
  const anchorCoord = rule.sqrefAnchor ?? resolveValidationRuleAnchorCoord(sheet, coord);
  const resolvedList = rule.type === "LIST" ? resolveValidationDropdownList(rule.formula1, sheet, allSheetsMap, definedNames) : undefined;
  const resolvedRule = buildResolvedValidationRuleForCell(rule, sheet, coord, nextValue, allSheetsMap, definedNames);
  const customOk = rule.type === "CUSTOM" && nextValue !== ""
    ? evaluateCustomValidationFormula(rule.formula1, anchorCoord, coord, nextValue, sheet, allSheetsMap, definedNames)
    : undefined;
  const res = runCoreValidationEngineCheck(coord, candidate, resolvedRule, resolvedList, customOk);
  if (!res.isValid && (res.errorStyle === "WARNING" || res.errorStyle === "INFORMATION")) {
    return { allowed: true, isWarning: true, message: res.errorMessage, dropdownOptions: resolvedList };
  }
  return { allowed: res.isValid, message: res.errorMessage, dropdownOptions: resolvedList };
}

export function checkBatchCellsStopValidation(
  sheet: EtWorksheetData,
  writes: ReadonlyArray<{ coord: string; nextVal: string }>,
  validateSingleCell: (
    sheetArg: EtWorksheetData,
    coordArg: string,
    valArg: string,
    allMapArg?: Record<string, Record<string, string>>,
    namesArg?: Readonly<Record<string, string>>
  ) => { allowed: boolean; isWarning?: boolean; message?: string } = validateSingleCellCommitCandidate,
  allSheetsMap?: Record<string, Record<string, string>>,
  definedNames?: Readonly<Record<string, string>>
): { allowed: boolean; message?: string } {
  const hasAnyRules = Boolean(
    Object.keys(sheet.runtimeObjects?.validationRules ?? {}).length > 0 ||
    (sheet.runtimeObjects?.validationRanges?.length ?? 0) > 0
  );
  if (!hasAnyRules) return { allowed: true };

  for (const item of writes) {
    const existingRule = lookupWorksheetValidationRule(sheet, item.coord);
    if (!existingRule || existingRule.type === "ANY") continue;
    const checkRes = validateSingleCell(sheet, item.coord, item.nextVal, allSheetsMap, definedNames);
    if (!checkRes.allowed) {
      return {
        allowed: false,
        message: checkRes.message ?? (isEnglishLocale()
          ? `Cell ${item.coord} failed data validation`
          : `单元格 ${item.coord} 未通过数据有效性停止级校验`)
      };
    }
  }
  return { allowed: true };
}

export function runCoreValidationEngineCheck(
  coord: string,
  candidate: string | number,
  resolvedRule: IDataValidationRule,
  resolvedList?: readonly string[],
  customEvalResult?: boolean
): { isValid: boolean; errorStyle?: string; errorMessage?: string } {
  const engine = new EtDataValidationEngine();
  engine.setRule(coord, resolvedRule);
  return engine.validateCell(coord, candidate, resolvedList, customEvalResult);
}
