/**
 * 电子表格 (ET) 上下文选项卡选区与对象自动唤起引擎
 * 对齐 16.3：选中透视表、图表、切片器、迷你图、结构化表格、图片、形状、文本框或数学公式时，自动激活对应上下文选项卡
 */

import { parseCellCoordString } from "./EtFormulaEvaluator";
import { findLastUnquotedBangIndex, splitSqrefSegmentsPreservingQuotes } from "./EtSheetNameAndTableRefHelper";
import type { IDataValidationRule } from "./EtDataValidationEngine";
import type { PivotSummaryType } from "./EtPivotTableEngine";
import type { EtWorksheetData } from "./EtSpreadsheetCanvas";

export type EtFloatingObjectKind =
  | "chart"
  | "picture"
  | "shape"
  | "textbox"
  | "equation";

export type EtVisualCondRuleMode =
  | "greaterThan"
  | "lessThan"
  | "duplicate"
  | "dataBar"
  | "colorScale"
  | "trafficLights"
  | "arrows3"
  | "formula";

export interface IEtRuntimePivotEntry {
  id: string;
  name: string;
  sourceSheetName: string;
  sourceRange: string;
  targetRange: string;
  rowField: string;
  colField?: string;
  valueField: string;
  summaryType: PivotSummaryType;
}

export interface IEtRuntimeTableEntry {
  id: string;
  displayName: string;
  range: string;
  hasHeaderRow: boolean;
  hasTotalRow: boolean;
  bandedRows: boolean;
}

export interface IEtRuntimeSlicerEntry {
  id: string;
  caption: string;
  field: string;
  options: string[];
  selectedValues: string[];
  anchorCoord: string;
}

export interface IEtRuntimeSparklineEntry {
  kind: "line" | "column" | "win_loss";
  sourceRange: string;
  color: string;
}

export interface IEtRuntimeFloatingObject {
  id: string;
  kind: EtFloatingObjectKind;
  title: string;
  anchorCoord: string;
  payload?: string;
  imageUrl?: string;
  leftPx?: number;
  topPx?: number;
  widthPx?: number;
  heightPx?: number;
  fillColor?: string;
  textColor?: string;
  isBold?: boolean;
  fontSizePt?: number;
  align?: "left" | "center" | "right";
}

export interface IEtRuntimeConditionalRule {
  id: string;
  range: string;
  mode: EtVisualCondRuleMode;
  threshold?: number;
  formulaExpr?: string;
  barColor?: string;
}

export interface IEtWorksheetRuntimeObjects {
  pivotTables: IEtRuntimePivotEntry[];
  tables: IEtRuntimeTableEntry[];
  slicers: IEtRuntimeSlicerEntry[];
  sparklines: Record<string, IEtRuntimeSparklineEntry>;
  floatingObjects: IEtRuntimeFloatingObject[];
  conditionalRules: IEtRuntimeConditionalRule[];
  validationRules: Record<string, IDataValidationRule>;
  validationRanges?: Array<{ sqref: string; rule: IDataValidationRule }>;
  watermarkText?: string;
  pageBreakPreview?: boolean;
  traceArrows?: Array<{ fromCoord: string; toCoord: string }>;
  groupedRowRanges?: Array<{ startRow: number; endRow: number; collapsed: boolean }>;
  printSettings?: {
    orientation: "portrait" | "landscape";
    pageSize: "A4" | "A3" | "Letter";
    printArea?: string;
    titleRows?: string;
    zoomPercent: number;
    printGridlines: boolean;
  };
}

export function ensureWorksheetRuntimeObjects(sheet: EtWorksheetData): IEtWorksheetRuntimeObjects {
  if (!sheet.runtimeObjects) {
    sheet.runtimeObjects = {
      pivotTables: [],
      tables: [],
      slicers: [],
      sparklines: {},
      floatingObjects: [],
      conditionalRules: [],
      validationRules: {}
    };
  }
  return sheet.runtimeObjects;
}

export function isCoordInsideRangeString(coord: string, rangeExpr: string): boolean {
  const target = parseCellCoordString(coord);
  if (!target) return false;
  const bangIdx = findLastUnquotedBangIndex(rangeExpr);
  const cleanRange = (bangIdx >= 0 ? rangeExpr.slice(bangIdx + 1) : rangeExpr).replace(/\$/g, "");
  const parts = cleanRange.toUpperCase().split(":");
  const pStart = parseCellCoordString(parts[0] ?? "");
  const pEnd = parseCellCoordString(parts[1] ?? parts[0] ?? "");
  if (!pStart || !pEnd) return false;
  const minRow = Math.min(pStart.row, pEnd.row);
  const maxRow = Math.max(pStart.row, pEnd.row);
  const minCol = Math.min(pStart.col, pEnd.col);
  const maxCol = Math.max(pStart.col, pEnd.col);
  return target.row >= minRow && target.row <= maxRow && target.col >= minCol && target.col <= maxCol;
}

export function lookupWorksheetValidationRule(
  sheet: EtWorksheetData,
  coord: string
): IDataValidationRule | undefined {
  const direct = sheet.runtimeObjects?.validationRules[coord.toUpperCase()] ?? sheet.runtimeObjects?.validationRules[coord];
  if (direct) return direct;
  const rangeList = sheet.runtimeObjects?.validationRanges;
  if (!rangeList || rangeList.length === 0) return undefined;
  for (const entry of rangeList) {
    for (const seg of splitSqrefSegmentsPreservingQuotes(entry.sqref.trim())) {
      if (seg && isCoordInsideRangeString(coord, seg)) return entry.rule;
    }
  }
  return undefined;
}

export function mapObjectKindToContextualTabs(kind: EtFloatingObjectKind | "slicer" | "pivot" | "table" | "sparkline"): string[] {
  if (kind === "pivot") return ["CT_PivotTableOptions", "CT_PivotTableDesign"];
  if (kind === "table") return ["CT_TableTool"];
  if (kind === "slicer") return ["CT_SlicerOptions"];
  if (kind === "sparkline") return ["CT_SparklineTools"];
  if (kind === "chart") return ["CT_ChartTools"];
  if (kind === "picture") return ["CT_PictureTool"];
  if (kind === "shape") return ["CT_DrawingTools", "CT_GraphicTool"];
  if (kind === "textbox") return ["CT_DrawingTools", "CT_TextTool"];
  if (kind === "equation") return ["CT_EquationTools"];
  return [];
}

export function resolveEtContextualTabsForSelection(
  sheet: EtWorksheetData,
  selectedCoord: string,
  focusedObjectKind?: EtFloatingObjectKind | "slicer" | null,
  pinnedModeTabs: readonly string[] = []
): string[] {
  const result = new Set<string>(pinnedModeTabs);
  if (focusedObjectKind) {
    for (const tabId of mapObjectKindToContextualTabs(focusedObjectKind)) result.add(tabId);
  }
  const runtime = sheet.runtimeObjects;
  if (!runtime) return Array.from(result);

  const upperCoord = selectedCoord.toUpperCase();
  if (runtime.pivotTables.some((pt) => isCoordInsideRangeString(upperCoord, pt.targetRange))) {
    for (const tabId of mapObjectKindToContextualTabs("pivot")) result.add(tabId);
  }
  if (runtime.sparklines[upperCoord]) {
    for (const tabId of mapObjectKindToContextualTabs("sparkline")) result.add(tabId);
  }
  if (runtime.slicers.some((sl) => sl.anchorCoord.toUpperCase() === upperCoord)) {
    for (const tabId of mapObjectKindToContextualTabs("slicer")) result.add(tabId);
  }
  const hitFloating = runtime.floatingObjects.find((obj) => obj.anchorCoord.toUpperCase() === upperCoord);
  if (hitFloating) {
    for (const tabId of mapObjectKindToContextualTabs(hitFloating.kind)) result.add(tabId);
  }
  if (runtime.tables.some((tbl) => isCoordInsideRangeString(upperCoord, tbl.range))) {
    for (const tabId of mapObjectKindToContextualTabs("table")) result.add(tabId);
  }
  return Array.from(result);
}
