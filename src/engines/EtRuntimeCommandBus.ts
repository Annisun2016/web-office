/**
 * 电子表格 (ET) 24 选项卡派发器全量主画布调度总线
 * 对齐 16.1：将全部 21 个派发器类（覆盖 24 个选项卡共 502 个控件）与 6 大专用右键菜单派发器接入主画布与 WoRibbon 命令通道
 */

import { isEnglishLocale } from "../i18n";
import { EtSparseMatrixEngine } from "./EtSparseMatrixEngine";
import type { EtChartKind } from "./EtCombineFormulaAndFilter";
import { EtCellAtomVariety } from "./EtCellAtomVariety";
import { EtMergeCellMatrix } from "./EtMergeCellMatrix";
import { EtFormulaDependencyDag } from "./EtFormulaDependencyDag";
import { EtSheetManager } from "./EtSheetManager";
import { EtHomeTabCommandDispatcher, type IEtSheetHomeContext } from "./EtHomeTabCommandDispatcher";
import { EtInsertTabCommandDispatcher, type IEtSheetInsertContext } from "./EtInsertTabCommandDispatcher";
import { EtLayoutTabCommandDispatcher, type IEtSheetLayoutContext } from "./EtLayoutTabCommandDispatcher";
import { EtFormulasTabCommandDispatcher, type IEtSheetFormulasContext } from "./EtFormulasTabCommandDispatcher";
import { EtDataTabCommandDispatcher, type IEtSheetDataContext } from "./EtDataTabCommandDispatcher";
import { EtReviewTabCommandDispatcher, type IEtSheetReviewContext } from "./EtReviewTabCommandDispatcher";
import { EtViewTabCommandDispatcher, type IEtSheetViewContext } from "./EtViewTabCommandDispatcher";
import { EtToolsTabCommandDispatcher, type IEtSheetToolsContext } from "./EtToolsTabCommandDispatcher";
import { EtWorkSpaceTabCommandDispatcher, type IEtSheetWorkSpaceContext } from "./EtWorkSpaceTabCommandDispatcher";
import { EtSecurityTabCommandDispatcher, type IEtSheetSecurityContext } from "./EtSecurityTabCommandDispatcher";
import { EtProofreadTabCommandDispatcher, type IEtSheetProofreadContext } from "./EtProofreadTabCommandDispatcher";
import { EtPivotContextTabDispatcher, type IEtPivotContextState } from "./EtPivotContextTabDispatcher";
import { EtTableToolTabDispatcher, type IEtTableToolContext } from "./EtTableToolTabDispatcher";
import { EtSlicerOptionsTabDispatcher, type IEtSlicerOptionsContext } from "./EtSlicerOptionsTabDispatcher";
import { EtSparklineToolsTabDispatcher, type IEtSparklineToolsContext } from "./EtSparklineToolsTabDispatcher";
import { EtChartToolsTabDispatcher, type IEtChartToolsContext } from "./EtChartToolsTabDispatcher";
import { EtDrawingAndGraphicTabDispatcher, type IEtDrawingAndGraphicContext } from "./EtDrawingAndGraphicTabDispatcher";
import { EtTextToolTabDispatcher, type IEtTextToolContext } from "./EtTextToolTabDispatcher";
import { EtPictureToolTabDispatcher, type IEtPictureToolContext } from "./EtPictureToolTabDispatcher";
import { EtEquationToolsTabDispatcher, type IEtEquationToolsContext } from "./EtEquationToolsTabDispatcher";
import { EtDevelopAndPremiumTabDispatcher, type IEtDevelopAndPremiumContext } from "./EtDevelopAndPremiumTabDispatcher";
import { EtContextMenuDispatcher, type IEtContextMenuRuntime } from "./EtContextMenuDispatcher";
import { parseCellCoordString } from "./EtFormulaEvaluator";
import { normalizeTableRangeFromPayload } from "./EtCanvasParityRuntimeBridge";
import {
  ensureWorksheetRuntimeObjects,
  isCoordInsideRangeString,
  mapObjectKindToContextualTabs,
  type EtFloatingObjectKind
} from "./EtContextualTabActivator";
import { renameTableAcrossWorkbook } from "./EtSheetNameAndTableRefHelper";
import type { EtSpreadsheetState, EtWorksheetData } from "./EtSpreadsheetCanvas";

export interface IEtUnifiedBusContexts {
  matrix: EtSparseMatrixEngine;
  variety: EtCellAtomVariety;
  mergeMatrix: EtMergeCellMatrix;
  dag: EtFormulaDependencyDag;
  sheetManager: EtSheetManager;
  home: IEtSheetHomeContext;
  insert: IEtSheetInsertContext;
  layout: IEtSheetLayoutContext;
  formulas: IEtSheetFormulasContext;
  data: IEtSheetDataContext;
  review: IEtSheetReviewContext;
  view: IEtSheetViewContext;
  tools: IEtSheetToolsContext;
  workspace: IEtSheetWorkSpaceContext;
  security: IEtSheetSecurityContext;
  proofread: IEtSheetProofreadContext;
  pivot: IEtPivotContextState;
  tableTool: IEtTableToolContext;
  slicer: IEtSlicerOptionsContext;
  sparkline: IEtSparklineToolsContext;
  chartTools: IEtChartToolsContext;
  drawingAndGraphic: IEtDrawingAndGraphicContext;
  textTool: IEtTextToolContext;
  pictureTool: IEtPictureToolContext;
  equationTools: IEtEquationToolsContext;
  developAndPremium: IEtDevelopAndPremiumContext;
  contextMenu: IEtContextMenuRuntime;
}

export interface IEtBusDispatchOutcome {
  handled: boolean;
  matchedTabOrEngine: string;
  raisedContextualTabs?: string[];
  statusMessage?: string;
}

function createCoreBaseContexts(
  matrix: EtSparseMatrixEngine,
  variety: EtCellAtomVariety,
  mergeMatrix: EtMergeCellMatrix,
  dag: EtFormulaDependencyDag
): Pick<IEtUnifiedBusContexts, "home" | "insert" | "layout" | "formulas" | "data" | "review" | "view" | "tools" | "workspace" | "security" | "proofread"> {
  return {
    home: { matrix, mergeMatrix, cells: {}, styles: {}, selectedCoord: "A1", selectionCoords: ["A1"] },
    insert: { matrix, varietyStorage: variety, shapes: [], charts: [], pivotTables: [], tables: [], selectedCoord: "A1", selectionCoords: ["A1"], activeSheetName: "Sheet1" },
    layout: {
      activeSheetName: "Sheet1", selectedCoord: "A1", selectionCoords: ["A1"],
      layout: { orientation: "portrait", pageSize: "A4", margins: { topCm: 1.9, bottomCm: 1.9, leftCm: 1.8, rightCm: 1.8, headerCm: 0.8, footerCm: 0.8 }, pageZoomPercent: 100, printGridlines: false, printHeadings: false, showGridlines: true, showHeadings: true },
      pagination: { pageBreakPreview: false, showPageBreaks: false, horizontalPageBreaks: [], verticalPageBreaks: [] },
      theme: { themeName: "Office" }, isPreviewingPrint: false, smartOrganizeTriggered: false
    },
    formulas: { matrix, dag, names: new Map(), selectedCoord: "A1", selectionCoords: ["A1"], showFormulas: false, calcMode: "auto", tracedArrows: [], errorCheckList: [], recalculatedSheetsCount: 0 },
    data: { matrix, activeFilter: null, showAllFiltered: true, dataValidations: new Map(), rowOutlines: [], colOutlines: [], externalSources: [], highlightedDuplicates: [], selectedCoord: "A1", selectionCoords: ["A1"], activeSheetName: "Sheet1" },
    review: { varietyStorage: variety, lockedCells: new Set(), isSheetProtected: false, isBookProtected: false, allowEditRanges: [], visibleCommentCoords: new Set(), allCommentCoords: [], currentCommentIndex: 0, userPermissions: ["ALL"], isFinalized: false, isEncrypted: false, selectedCoord: "A1", selectionCoords: ["A1"], activeSheetName: "Sheet1" },
    view: { viewMode: "normal", isEyeProtectionMode: false, isReadingHighlight: false, isFullScreen: false, showFormulaBar: true, showGridlines: true, showHeadings: true, showTaskPane: false, zoomPercent: 100, freezeState: { frozenRow: 0, frozenCol: 0, splitPanes: false }, windowArrangement: "tiled", syncScroll: false, windowCount: 1, selectedCoord: "A1", selectionCoords: ["A1"], activeSheetName: "Sheet1" },
    tools: { macros: [], macroSecurityLevel: "medium", activeEditor: "none", installedAddIns: [], selectedCoord: "A1", selectionCoords: ["A1"], activeSheetName: "Sheet1" },
    workspace: { toolboxOpen: false, smartOrganizedCount: 0, aiGeneratedFormulas: [], aiConditionalRules: [], exportJobs: [], clipboardHistory: [], isReadingAloud: false, selectedCoord: "A1", selectionCoords: ["A1"], activeSheetName: "Sheet1" },
    security: { userPermissions: ["ALL"], secretLevel: "公开", isSecretConfirmed: false, isSignedAndIssued: false, encryptionStandard: "none", isEncrypted: false, outwardPackageCount: 0, offlineKeyRegistered: false, activeSheetName: "Sheet1" },
    proofread: { isProofreadActive: false, isLoggedIn: true, rightWordsDict: new Set(), errorWordsDict: new Map(), checkedCellsCount: 0, strictMode: false, activeSheetName: "Sheet1" }
  };
}

function createContextualContexts(
  matrix: EtSparseMatrixEngine,
  variety: EtCellAtomVariety,
  sheetManager: EtSheetManager
): Omit<IEtUnifiedBusContexts, "matrix" | "variety" | "mergeMatrix" | "dag" | "sheetManager" | "home" | "insert" | "layout" | "formulas" | "data" | "review" | "view" | "tools" | "workspace" | "security" | "proofread"> {
  const en = isEnglishLocale();
  const defaultPivotName = en ? "PivotTable1" : "数据透视表1";
  return {
    pivot: { pivotName: defaultPivotName, activeField: en ? "Sales" : "销售额", sourceRange: "A1:D5", isExpanded: true, isGrouped: false, showFieldList: true, showCollapseButtons: true, showFieldCaptions: true, showFilterButtons: true, showSubtotals: true, showGrandTotals: true, reportLayout: "compact", insertBlankRows: false, rowHeader: true, colHeader: true, bandedRows: false, bandedCols: false, styleName: "PivotStyleMedium9", refreshCount: 0, connectedSlicers: [], isDeleted: false },
    tableTool: { tableName: en ? "Table1" : "表1", tableRange: "A1:E6", isConvertedToRange: false, headerRow: true, totalRow: false, firstColumn: false, lastColumn: false, bandedRows: true, bandedColumns: false, styleName: "TableStyleMedium2", slicersInserted: [] },
    slicer: { caption: en ? "Region Slicer" : "区域切片器", connectedReports: [defaultPivotName], styleName: "SlicerStyleLight1", columns: 1, itemHeightPx: 24, itemWidthPx: 140, shapeHeightPx: 180, shapeWidthPx: 160, zIndex: 1, isGrouped: false },
    sparkline: { dataRange: "B2:D2", kind: "line", highPoint: true, lowPoint: false, negativePoint: false, firstPoint: false, lastPoint: false, markers: true, styleName: "SparklineStyleAccent1", seriesColor: "#2563eb", markerColor: "#dc2626", showAxis: false, isGrouped: false, isCleared: false },
    chartTools: { chartType: "column", dataSourceRange: "A1:D5", rowColSwitched: false, quickLayoutId: "Layout1", styleId: "Style1", elements: ["ChartTitle", "Legend"], targetSheetName: "Sheet1", selectedElement: "Series1", isStyleReset: false },
    drawingAndGraphic: { formatPainterActive: false, insertedShapes: [], editingPoints: false, styleName: "ColoredFillAccent1", fillColor: "#3b82f6", lineColor: "#1d4ed8", effectName: "None", rotationDeg: 0, zIndex: 1, isGrouped: false, isCropping: false, heightPx: 120, widthPx: 180 },
    textTool: { formatPainterActive: false, fontName: "ShuS-SC", fontSizePt: 11, bold: false, italic: false, underline: false, strikeThrough: false, fontColor: "#1f2329", alignH: "left", alignV: "center", indentLevel: 0, wordArtStyle: "WordArt1", textFill: "#1f2329", textOutline: "none", textEffect: "none", shapeStyle: "SubtleEffect", shapeFill: "#ffffff", shapeLine: "#cbd5e1", shapeEffect: "none" },
    pictureTool: { imageSrc: "", isCropping: false, heightPx: 160, widthPx: 240, originalHeightPx: 160, originalWidthPx: 240, lockAspectRatio: true, backgroundRemoved: false, contrastPercent: 50, brightnessPercent: 50, borderColor: "transparent", effectName: "none", rotationDeg: 0, zIndex: 1, isGrouped: false, isCompressed: false },
    equationTools: { formatMode: "professional", latexExpression: "", insertedStructures: [] },
    developAndPremium: { isRecordingMacro: false, useRelativeReferences: false, macroSecurityLevel: "medium", designMode: false, codeViewerOpen: false, formControls: [], loadedAddIns: [], isTabOpen: false, slimmingSavedBytes: 0, premiumTasks: [] },
    contextMenu: { matrix, variety, sheetManager, activeSheetIndex: 0, selectedCoord: "A1", selectedRow: 1, selectedCol: 0, clipboardText: "", rowHeights: new Map(), colWidths: new Map(), hiddenRows: new Set(), hiddenCols: new Set(), pivotExpanded: true, pivotGrouped: false, pivotRefreshedCount: 0, listTotalRowEnabled: false, listConvertedToRange: false, listRowCount: 5, listColCount: 4, allSheetsSelected: false }
  };
}

let singletonBusStore: IEtUnifiedBusContexts | null = null;

export function getEtUnifiedBusStore(): IEtUnifiedBusContexts {
  if (singletonBusStore) return singletonBusStore;
  const matrix = new EtSparseMatrixEngine();
  const variety = new EtCellAtomVariety();
  const mergeMatrix = new EtMergeCellMatrix();
  const dag = new EtFormulaDependencyDag();
  const sheetManager = new EtSheetManager(["Sheet1"]);
  singletonBusStore = {
    matrix,
    variety,
    mergeMatrix,
    dag,
    sheetManager,
    ...createCoreBaseContexts(matrix, variety, mergeMatrix, dag),
    ...createContextualContexts(matrix, variety, sheetManager)
  };
  return singletonBusStore;
}

function syncLocaleDependentDefaultLabels(store: IEtUnifiedBusContexts): void {
  const en = isEnglishLocale();
  if (store.tableTool.tableName === (en ? "表1" : "Table1")) store.tableTool.tableName = en ? "Table1" : "表1";
  if (store.slicer.caption === (en ? "区域切片器" : "Region Slicer")) store.slicer.caption = en ? "Region Slicer" : "区域切片器";
  if (store.pivot.pivotName === (en ? "数据透视表1" : "PivotTable1")) store.pivot.pivotName = en ? "PivotTable1" : "数据透视表1";
  if (store.pivot.activeField === (en ? "销售额" : "Sales")) store.pivot.activeField = en ? "Sales" : "销售额";
}

function syncNamesAndChartIntoBus(store: IEtUnifiedBusContexts, state: EtSpreadsheetState, sheet: EtWorksheetData): void {
  if (state.definedNames) {
    store.formulas.names.clear();
    for (const [kName, vRef] of Object.entries(state.definedNames)) {
      store.formulas.names.set(kName, vRef);
    }
  }
  if (sheet.chartConfig || sheet.chartKind) {
    const cfg = sheet.chartConfig;
    store.chartTools.chartType = cfg?.kind ?? sheet.chartKind ?? "column";
    store.chartTools.dataSourceRange = cfg?.dataRange ?? store.chartTools.dataSourceRange;
    store.chartTools.rowColSwitched = Boolean(cfg?.rowColSwitched);
    store.chartTools.styleId = cfg?.styleTheme ?? "Default";
    store.chartTools.elements = [
      ...(cfg?.showDataLabels ? ["DataLabels"] : []),
      ...(cfg?.showLegend ? ["Legend"] : [])
    ];
  }
}

function syncCanvasStateIntoBus(
  store: IEtUnifiedBusContexts,
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  selectionCoords: string[]
): void {
  syncLocaleDependentDefaultLabels(store);
  const selPos = parseCellCoordString(state.selectedCoord) ?? { row: 1, col: 0 };
  store.home.cells = sheet.cells;
  store.home.selectedCoord = state.selectedCoord;
  store.home.selectionCoords = selectionCoords;

  const sharedMeta = [store.insert, store.layout, store.data, store.review, store.view, store.tools, store.workspace];
  for (const ctxItem of sharedMeta) {
    ctxItem.selectedCoord = state.selectedCoord;
    ctxItem.selectionCoords = selectionCoords;
    ctxItem.activeSheetName = sheet.sheetName;
  }
  store.formulas.selectedCoord = state.selectedCoord;
  store.formulas.selectionCoords = selectionCoords;
  store.security.activeSheetName = sheet.sheetName;
  store.proofread.activeSheetName = sheet.sheetName;
  store.review.isSheetProtected = Boolean(sheet.isProtected);
  store.review.sheetProtection = sheet.sheetProtection;
  store.review.isBookProtected = Boolean(state.isBookProtected);
  store.review.cellStyles = sheet.styles;
  const curFRows = sheet.frozenRows ?? (sheet.freezeMode === "topRow" || sheet.freezeMode === "both" ? 1 : 0);
  const curFCols = sheet.frozenCols ?? (sheet.freezeMode === "firstCol" || sheet.freezeMode === "both" ? 1 : 0);
  store.view.freezeState.frozenRow = curFRows > 0 && curFCols > 0 ? curFRows + 1 : curFRows;
  store.view.freezeState.frozenCol = curFCols;
  store.contextMenu.activeSheetIndex = state.activeSheetIndex;
  store.contextMenu.selectedCoord = state.selectedCoord;
  store.contextMenu.selectedRow = selPos.row;
  store.contextMenu.selectedCol = selPos.col;
  const activeTbl =
    sheet.runtimeObjects?.tables.find((tbl) => isCoordInsideRangeString(state.selectedCoord, tbl.range)) ??
    sheet.runtimeObjects?.tables[0];
  if (activeTbl) {
    store.tableTool.tableName = activeTbl.displayName;
    store.tableTool.tableRange = activeTbl.range;
    store.tableTool.headerRow = activeTbl.hasHeaderRow;
    store.tableTool.totalRow = activeTbl.hasTotalRow;
    store.tableTool.bandedRows = activeTbl.bandedRows;
  }
  syncNamesAndChartIntoBus(store, state, sheet);
}

function mapRawChartTypeToKind(raw: string): EtChartKind {
  const lower = raw.toLowerCase();
  if (lower.includes("bar")) return "bar";
  if (lower.includes("scatter") || lower.includes("xy")) return "scatter";
  if (lower.includes("line")) return "line";
  if (lower.includes("pie")) return "pie";
  return "column";
}

function syncChartToolsMutationToSheet(store: IEtUnifiedBusContexts, sheet: EtWorksheetData): void {
  const ct = store.chartTools;
  const kind = mapRawChartTypeToKind(ct.chartType);
  const elemsLower = ct.elements.map((elemName) => elemName.toLowerCase());
  sheet.chartKind = kind;
  sheet.isChartVisible = true;
  sheet.chartConfig = {
    ...(sheet.chartConfig ?? { kind }),
    kind,
    dataRange: ct.dataSourceRange || sheet.chartConfig?.dataRange,
    rowColSwitched: ct.rowColSwitched,
    showDataLabels: elemsLower.some((elemName) => elemName.includes("label")),
    showLegend: elemsLower.some((elemName) => elemName.includes("legend")),
    styleTheme: ct.isStyleReset ? "Default" : ct.styleId
  };
}

function syncInsertedTablesAndCharts(
  store: IEtUnifiedBusContexts,
  state: EtSpreadsheetState,
  sheet: EtWorksheetData
): string[] | undefined {
  const runtime = ensureWorksheetRuntimeObjects(sheet);
  let raised: string[] | undefined;
  while (store.insert.tables.length > 0) {
    const tbl = store.insert.tables.shift()!;
    const selRange = store.insert.selectionCoords.length > 1
      ? `${store.insert.selectionCoords[0]}:${store.insert.selectionCoords[store.insert.selectionCoords.length - 1]}`
      : state.selectedCoord;
    const validRange = normalizeTableRangeFromPayload(state.selectedCoord, selRange, tbl.range);
    runtime.tables.push({ id: tbl.id, displayName: tbl.displayName, range: validRange, hasHeaderRow: tbl.hasHeaderRow, hasTotalRow: false, bandedRows: true });
    raised = mapObjectKindToContextualTabs("table");
  }
  while (store.insert.charts.length > 0) {
    const ch = store.insert.charts.shift()!;
    const kind = mapRawChartTypeToKind(ch.type);
    sheet.isChartVisible = true;
    sheet.chartKind = kind;
    sheet.chartConfig = { ...(sheet.chartConfig ?? { kind }), kind, dataRange: ch.dataRange, title: ch.title };
    raised = mapObjectKindToContextualTabs("chart");
  }
  return raised;
}

function syncInsertedObjectsBackToSheet(
  store: IEtUnifiedBusContexts,
  state: EtSpreadsheetState,
  sheet: EtWorksheetData
): string[] | undefined {
  const runtime = ensureWorksheetRuntimeObjects(sheet);
  let raised = syncInsertedTablesAndCharts(store, state, sheet);
  const selPos = parseCellCoordString(state.selectedCoord);
  if (selPos) {
    const busFormula = store.formulas.matrix.getCell(selPos.row, selPos.col)?.formula;
    if (busFormula) {
      sheet.cells[state.selectedCoord] = busFormula.startsWith("=") ? busFormula : `=${busFormula}`;
      store.formulas.matrix.deleteCell(selPos.row, selPos.col);
    }
  }
  while (store.insert.shapes.length > 0) {
    const shp = store.insert.shapes.shift()!;
    const mappedKind: EtFloatingObjectKind = shp.type === "picture" ? "picture" : shp.type === "textbox" || shp.type === "wordart" ? "textbox" : "shape";
    runtime.floatingObjects.push({ id: shp.id, kind: mappedKind, title: shp.title, anchorCoord: shp.anchorCoord, payload: shp.payload });
    raised = mapObjectKindToContextualTabs(mappedKind);
  }
  while (store.tableTool.slicersInserted.length > 0) {
    const slicerName = store.tableTool.slicersInserted.shift()!;
    const en = isEnglishLocale();
    const opts = en ? ["East", "South", "North", "Southwest"] : ["华东", "华南", "华北", "西南"];
    runtime.slicers.push({ id: `slicer_${Date.now()}`, caption: slicerName, field: en ? "Region" : "区域", options: opts, selectedValues: [...opts], anchorCoord: state.selectedCoord });
    raised = mapObjectKindToContextualTabs("slicer");
  }
  if (selPos) {
    const spark = store.variety.getSparkline(selPos.row, selPos.col);
    if (spark && !runtime.sparklines[state.selectedCoord]) {
      runtime.sparklines[state.selectedCoord] = { kind: spark.type, sourceRange: spark.sourceRange, color: "#2563eb" };
      raised = mapObjectKindToContextualTabs("sparkline");
    }
  }
  return raised;
}

function syncTableToolMutationToSheet(store: IEtUnifiedBusContexts, state: EtSpreadsheetState, sheet: EtWorksheetData): void {
  const activeTbl =
    sheet.runtimeObjects?.tables.find((tbl) => isCoordInsideRangeString(state.selectedCoord, tbl.range)) ??
    sheet.runtimeObjects?.tables[0];
  if (!activeTbl) return;
  if (store.tableTool.tableName && store.tableTool.tableName !== activeTbl.displayName) {
    renameTableAcrossWorkbook(state.sheets, state.definedNames, activeTbl.displayName, store.tableTool.tableName);
  }
  if (store.tableTool.tableRange && store.tableTool.tableRange !== activeTbl.range) {
    activeTbl.range = store.tableTool.tableRange;
  }
}

function syncBusMutationsBackToState(
  store: IEtUnifiedBusContexts,
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  matchedEngine = ""
): string[] | undefined {
  sheet.isProtected = store.review.isSheetProtected;
  sheet.sheetProtection = store.review.sheetProtection;
  state.isBookProtected = store.review.isBookProtected;
  for (const sheetItem of state.sheets) {
    if (store.review.isBookProtected) sheetItem.isWorkbookStructureProtected = true;
    else delete sheetItem.isWorkbookStructureProtected;
  }
  const rawFRow = store.view.freezeState.frozenRow;
  const fCol = store.view.freezeState.frozenCol;
  const fRow = rawFRow > 1 && fCol > 0 ? rawFRow - 1 : rawFRow;
  sheet.frozenRows = fRow;
  sheet.frozenCols = fCol;
  sheet.freezeMode = fRow > 0 && fCol > 0 ? "both" : fRow > 0 ? "topRow" : fCol > 0 ? "firstCol" : "none";
  if (matchedEngine === "CT_TableTool") syncTableToolMutationToSheet(store, state, sheet);
  if (matchedEngine === "CT_ChartTools") syncChartToolsMutationToSheet(store, sheet);
  if (store.formulas.names.size > 0) {
    state.definedNames = state.definedNames ?? {};
    for (const [kName, vRef] of store.formulas.names.entries()) state.definedNames[kName] = vRef;
  }
  if (store.equationTools.latexExpression) {
    const runtime = ensureWorksheetRuntimeObjects(sheet);
    const existingEq = runtime.floatingObjects.find((obj) => obj.kind === "equation" && obj.anchorCoord === state.selectedCoord);
    const eqTitle = isEnglishLocale() ? "Equation" : "数学公式";
    if (existingEq) existingEq.payload = store.equationTools.latexExpression;
    else runtime.floatingObjects.push({ id: `eq_${Date.now()}`, kind: "equation", title: eqTitle, anchorCoord: state.selectedCoord, payload: store.equationTools.latexExpression });
    store.equationTools.latexExpression = "";
    return mapObjectKindToContextualTabs("equation");
  }
  return syncInsertedObjectsBackToSheet(store, state, sheet);
}

function buildTabDispatcherTable(
  store: IEtUnifiedBusContexts
): ReadonlyArray<readonly [string, (cmdId: string, payload?: string) => boolean]> {
  return [
    ["CT_Home", (id, val) => EtHomeTabCommandDispatcher.dispatch(store.home, id, val)],
    ["CT_Insert", (id, val) => EtInsertTabCommandDispatcher.dispatch(store.insert, id, val)],
    ["CT_Layout", (id, val) => EtLayoutTabCommandDispatcher.dispatch(store.layout, id, val)],
    ["CT_Formulas", (id, val) => EtFormulasTabCommandDispatcher.dispatch(store.formulas, id, val)],
    ["CT_Data", (id, val) => EtDataTabCommandDispatcher.dispatch(store.data, id, val)],
    ["CT_Review", (id, val) => EtReviewTabCommandDispatcher.dispatch(store.review, id, val)],
    ["CT_View", (id, val) => EtViewTabCommandDispatcher.dispatch(store.view, id, val)],
    ["CT_Tools", (id, val) => EtToolsTabCommandDispatcher.dispatch(store.tools, id, val)],
    ["CT_WorkSpace", (id, val) => EtWorkSpaceTabCommandDispatcher.dispatch(store.workspace, id, val)],
    ["CT_Security", (id, val) => EtSecurityTabCommandDispatcher.dispatch(store.security, id, val)],
    ["CT_Proofread", (id, val) => EtProofreadTabCommandDispatcher.dispatch(store.proofread, id, val)],
    ["CT_PivotTableOptions", (id, val) => EtPivotContextTabDispatcher.dispatch(store.pivot, id, val)],
    ["CT_PivotTableDesign", (id, val) => EtPivotContextTabDispatcher.dispatch(store.pivot, id, val)],
    ["CT_TableTool", (id, val) => EtTableToolTabDispatcher.dispatch(store.tableTool, id, val)],
    ["CT_SlicerOptions", (id, val) => EtSlicerOptionsTabDispatcher.dispatch(store.slicer, id, val)],
    ["CT_SparklineTools", (id, val) => EtSparklineToolsTabDispatcher.dispatch(store.sparkline, id, val)],
    ["CT_ChartTools", (id, val) => EtChartToolsTabDispatcher.dispatch(store.chartTools, id, val)],
    ["CT_DrawingTools", (id, val) => EtDrawingAndGraphicTabDispatcher.dispatch(store.drawingAndGraphic, id, val)],
    ["CT_GraphicTool", (id, val) => EtDrawingAndGraphicTabDispatcher.dispatch(store.drawingAndGraphic, id, val)],
    ["CT_TextTool", (id, val) => EtTextToolTabDispatcher.dispatch(store.textTool, id, val)],
    ["CT_PictureTool", (id, val) => EtPictureToolTabDispatcher.dispatch(store.pictureTool, id, val)],
    ["CT_EquationTools", (id, val) => EtEquationToolsTabDispatcher.dispatch(store.equationTools, id, val)],
    ["CT_PremiumServices", (id, val) => EtDevelopAndPremiumTabDispatcher.dispatch(store.developAndPremium, id, val)],
    ["CT_DevelopTools", (id, val) => EtDevelopAndPremiumTabDispatcher.dispatch(store.developAndPremium, id, val)],
    ["ContextMenu", (id, val) => EtContextMenuDispatcher.dispatch(store.contextMenu, id, val)]
  ];
}

export function dispatchThroughEtUnifiedBus(
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  selectionCoords: string[],
  cmdId: string,
  payloadValue?: string,
  preferredTabId?: string
): IEtBusDispatchOutcome {
  const store = getEtUnifiedBusStore();
  syncCanvasStateIntoBus(store, state, sheet, selectionCoords);
  const table = buildTabDispatcherTable(store);

  if (preferredTabId) {
    const preferredEntry = table.find(([tabKey]) => tabKey === preferredTabId);
    if (preferredEntry && preferredEntry[1](cmdId, payloadValue)) {
      const raised = syncBusMutationsBackToState(store, state, sheet, preferredEntry[0]);
      return { handled: true, matchedTabOrEngine: preferredEntry[0], raisedContextualTabs: raised };
    }
  }

  for (const [engineName, invokeFn] of table) {
    if (engineName === preferredTabId) continue;
    if (invokeFn(cmdId, payloadValue)) {
      const raised = syncBusMutationsBackToState(store, state, sheet, engineName);
      return { handled: true, matchedTabOrEngine: engineName, raisedContextualTabs: raised };
    }
  }
  return { handled: false, matchedTabOrEngine: "none" };
}

export function listRegisteredEtBusTabs(): readonly string[] {
  return buildTabDispatcherTable(getEtUnifiedBusStore()).map(([tabName]) => tabName);
}
