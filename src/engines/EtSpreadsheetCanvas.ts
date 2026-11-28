import { showCommandExecutionToast, showNativeDialogModal } from "../components/RibbonPopupMenu";
import { syncRibbonTypographyState } from "../components/WoEditableComboBox";
import {
  checkActiveEditorCommandAllowed,
  getActiveEditorGranularRole,
  isActiveEditorReadOnly
} from "../docspace/editorWatermarkAndGuards";
import { isEnglishLocale, t } from "../i18n";
import { buildEtFindReplaceBar, openEtFindBarAndFocus } from "./EtFindReplaceBar";
import { generateUniqueEtWorksheetName } from "./Xml10Sanitizer";
import { excelSerial1900ToIsoDate } from "./EtCellInputAndDateSystem";
import {
  formatExcelSerialAsIsoDateTime,
  formatExcelSerialAsIsoTime
} from "./EtOoxmlNumFmtFormatter";
import {
  buildCellCoordString,
  computeWorksheetSpillCacheCells,
  evaluateFormulaCellWithAst,
  formatEtCellDisplayByNumFmt,
  hasExternalWorkbookReference,
  isSafeLosslessNumericLiteral,
  lookupDefinedNameExpression,
  parseCellCoordString,
  parseNamedRangeMetaFromExpr,
  buildUnifiedFormulaCalcOptions,
  type EtFormulaCalcOptions,
  type EtNumberFormatKind,
  type EtWorkbookIterativeCalcConfig
} from "./EtFormulaEvaluator";
import { detectDynamicPivotSourceRange, pickInitialPivotHeaderFields } from "./EtPivotOoxmlCodec";
import { syncTableHeaderRenameAcrossWorkbook } from "./EtSheetNameAndTableRefHelper";
import {
  formatSheetCellForAutoFilter,
  inferAutoFilterRefFromSelection,
  resolveSheetAutoFilterBounds
} from "./EtAutoFilterFormatHelper";
import { checkBatchCellsStopValidation } from "./EtValidationAndTransposeHelper";
import {
  attachFormulaAutoCompleteSession,
  closeEtFormulaPopupsAndSession,
  ensureEtOfficialFunctionsLoaded,
  injectPointedRangeIntoActiveFormula,
  isFormulaExpectingCellReference
} from "./EtFormulaAutoCompleteAndTip";
import { openOfficialEtFunctionWizard } from "./EtFunctionWizardDialog";
import {
  applyDirectionalBordersToSelection,
  applyNonDestructiveNumFmtCommand,
  autoFitColumnsInSheet,
  captureEtFormatPainter,
  clearActiveClipboardAnts,
  configureEtBorderPen,
  consumeEtFormatPainterOntoCoords,
  copyOrCutSelectionToBuffer,
  deleteWorksheetAndInvalidateReferences,
  duplicateActiveWorksheet,
  executeGranularClearOnSelection,
  getActiveClipboardAnts,
  getWorkbookProtectedErrorMessage,
  hasActiveEtFormatPainter,
  isSheetRangeLockedByProtection,
  pasteClipboardIntoSheet,
  renameWorksheetAndFixReferences,
  shiftCellsInSingleRowOrCol
} from "./EtWorksheetActions";
import {
  executeRemoveDuplicatesInRange,
  openCellCommentOrHyperlinkDialog,
  openDeleteCellsOptionDialog,
  openFormatCellsDialog,
  openMoveCopyWorksheetDialog,
  openPasteSpecialDialog,
  openRenameWorksheetDialog,
  openRowHeightOrColWidthDialog,
  openSheetProtectionPasswordDialog,
  openSheetTabColorDialog,
  openUnhideWorksheetDialog
} from "./EtDialogsAndDataTools";
import {
  createSheetProtectionPasswordMeta,
  hasSheetProtectionPassword,
  verifySheetProtectionPassword,
  type EtSheetProtectionMeta
} from "./EtSheetProtectionEngine";
import {
  DEFAULT_FONT_SIZE_PT,
  MAX_ET_FONT_SIZE_PT,
  computeSteppedFontSizePt,
  formatFontSizePtDisplay,
  validateAndParseFontSizeInput
} from "./FontSizeScale";
import {
  buildDynamicEtChartCard,
  ensureCombineFormulasLoaded,
  matchesEtCustomFilterRule,
  openColumnAutoFilterPopup,
  type EtChartKind,
  type EtCustomColumnFilterRule,
  type EtFreezeMode,
  type EtWorksheetChartConfig
} from "./EtCombineFormulaAndFilter";
import {
  applyScenarioToWorksheet,
  computeOneVarDataTable,
  consolidateSheetRanges,
  openConsolidateDialog,
  openDataTableDialog,
  openScenarioManagerDialog,
  type IEtWhatIfScenario
} from "./EtConsolidateAndWhatIfEngine";
import { EtCanvasEngineBridge } from "./EtCanvasEngineBridge";
import {
  applyFocusedFloatingObjectStyling,
  applyStructuredTableCellStyling,
  buildSheetWatermarkAndTraceOverlays,
  handleEtBusIslandBridgeCommands,
  handleFormulaTraceAndEvalCommands,
  handleLayoutDataAndTableBusSync,
  resolveContextExtraMenuItemsForCell
} from "./EtCanvasParityRuntimeBridge";
import {
  executeFillAcrossWorksheets,
  executeFlashFillOnColumn,
  openEtFillSeriesDialog,
  openEtGoToDialog,
  selectVisibleCellsInSelection
} from "./EtGoToAndFlashFillEngine";
import {
  appendInlineSparklineSvgIfPresent,
  appendValidationDropdownIfPresent,
  applyVisualOverlayToCellTd,
  bindRichClipboardEventsOnGrid,
  renderFloatingObjectsAndSlicersOverlay
} from "./EtCanvasRuntimeWidgets";
import { parseRfc4180DelimitedGrid } from "./EtClipboardRichInterop";
import {
  ensureWorksheetRuntimeObjects,
  resolveEtContextualTabsForSelection,
  type EtFloatingObjectKind,
  type IEtRuntimePivotEntry,
  type IEtWorksheetRuntimeObjects
} from "./EtContextualTabActivator";
import {
  checkCellDataValidationBeforeCommit,
  materializePivotTableIntoSheet,
  openAdvancedTextToColumnsWizardDialog,
  openConditionalFormatManagerDialog,
  openDataValidationDialog,
  openGoalSeekDialog,
  openNameManagerDialog,
  openPageAndPrintSetupDialog,
  renderPivotFieldListTaskPane
} from "./EtCoreDialogsAndTaskPanes";
import {
  evaluatePivotCalculatedField,
  mountEtSlicerFloatingCard,
  openEtPivotCalculatedFieldModal
} from "./FrontierAdvancedUiPanels";
import {
  runChunkedAsyncFormulaRecalc,
  runPowerQueryPipeline
} from "./EtPowerQueryAndAsyncCalcEngine";
import { openEtLinearSolverModal } from "./FrontierInteractiveModals";
import {
  isEtNavPaneOpen,
  renderEtNavigationPaneDom,
  setEtNavPaneOpen
} from "./EtQatAndNavigationPane";
import { dispatchThroughEtUnifiedBus } from "./EtRuntimeCommandBus";
import {
  applyBatchCommitOrSingleCellInput,
  computeDynamicSheetGridBounds,
  expandRectToMergeClosure,
  executeManualRowColHideCommand,
  handleGridArrowAndSelectionKeys,
  moveActiveCellWithinOrOutsideSelection,
  type EtCommitMoveDirection
} from "./EtSelectionAndKeyNavEngine";
import {
  applyBatchAutoSumOnSelection,
  cycleFormulaReferenceLockWithSelection,
  handleEtNativeShortcut,
  recordEtRepeatableAction
} from "./EtShortcutsEngine";
import {
  detectAutoFillDoubleClickEndRow,
  executeFourWaySmartAutoFillHandle,
  executeEtDirectionalOrSequenceFill,
  executeEtGranularMergeCommand,
  openCustomMultiSortDialog,
  shiftSheetCellsMergesAndFormulas,
  sortWorksheetRowsByMultiKeys,
  sortWorksheetRowsPreserveRecords
} from "./EtMergeAndFillExtras";
import {
  ensureChineseDictAndThemesLoaded,
  findOfficialThmxById
} from "./WoWordToolsAndChineseEngine";
import {
  ensureUiEntriesMenusLoaded,
  showOfficialUiContextMenu
} from "./UiEntriesContextMenuEngine";
import {
  applyPageBreakDashedStyleToTd,
  computeSheetPageBreakGuides,
  exportEtStateToVectorPdfBytes,
  handleEtPrintAndPageSetupCommand,
  openEtPrintPreviewModal,
  openEtPrintTitlesDialog,
  paginateEtWorksheetForPrint,
  type EtPhysicalPrintPage,
  type EtPrintOrientation,
  type EtPrintPaginationResult,
  type EtSheetPageBreakGuides,
  type EtSheetPrintSetup
} from "./EtPrintAndVectorPdfEngine";

export {
  createSheetProtectionPasswordMeta,
  exportEtStateToVectorPdfBytes,
  hasSheetProtectionPassword,
  openEtPrintPreviewModal,
  openEtPrintTitlesDialog,
  openSheetProtectionPasswordDialog,
  paginateEtWorksheetForPrint,
  verifySheetProtectionPassword,
  type EtPhysicalPrintPage,
  type EtPrintOrientation,
  type EtPrintPaginationResult,
  type EtSheetPrintSetup,
  type EtSheetProtectionMeta
};

const GRID_ROW_COUNT = 40;
const GRID_COL_COUNT = 15;
const DEFAULT_COL_WIDTH_PX = 96;
const MIN_COL_WIDTH_PX = 44;
const MIN_ROW_HEIGHT_PX = 22;
const DEFAULT_ET_FONT_PT = 11;
export const ET_VIRTUAL_ROW_THRESHOLD = 250;
const ET_VIRTUAL_OVERSCAN_ROWS = 20;
const ET_DEFAULT_VIEWPORT_HEIGHT_PX = 600;

let etRenderRevision = 0;

export function bumpEtRenderRevision(): void {
  etRenderRevision += 1;
}

export function getEtRenderRevisionForTest(): number {
  return etRenderRevision;
}

let isShowingRawFormulas = false;
let isShowingGridlines = true;
let isShowingFormulaBar = true;
let isShowingHeadings = true;
let isReadingSpotlight = false;
let etZoomPercent = 100;
let isEtEyeCareGreen = false;
let isEtChartVisible = false;
let currentEtChartKind: EtChartKind = "column";
let currentEtFreezeMode: EtFreezeMode = "none";
let isAutoFilterEnabled = false;
let isDraggingGridSelection = false;
let isDraggingFormulaRefRange = false;
let formulaRefAnchorCoord = "";
let isDraggingFillHandle = false;
let fillHandleSeedRect: EtNormalizedRect | null = null;
let etContextCallback: ((tabIds: string[]) => void) | undefined;
let etLiveRefreshCallback: (() => void) | undefined;
let etBeforeMutateCallback: (() => void) | undefined;
let etMutateCallback: (() => void) | undefined;
let activeFormulaBarInput: HTMLInputElement | null = null;
let activeInlineCellFlushHandler: (() => boolean) | null = null;
let activeFormulaBarFlushHandler: (() => boolean) | null = null;
const boundFlushListenerWindows = new WeakSet<object>();
let etLocalFilterChangeCallback: (() => void) | undefined;

export function flushActiveEtCellEditSync(): boolean {
  if (activeInlineCellFlushHandler) {
    const inlineFlush = activeInlineCellFlushHandler;
    activeInlineCellFlushHandler = null;
    if (inlineFlush()) {
      activeFormulaBarFlushHandler = null;
      return true;
    }
  }
  if (activeFormulaBarFlushHandler) {
    const formulaFlush = activeFormulaBarFlushHandler;
    activeFormulaBarFlushHandler = null;
    return formulaFlush();
  }
  return false;
}

function ensureGlobalFlushActiveCellEditListener(): void {
  if (typeof window === "undefined" || !window || typeof window.addEventListener !== "function") return;
  if (boundFlushListenerWindows.has(window)) return;
  boundFlushListenerWindows.add(window);
  window.addEventListener("wo:flush-active-cell-edit", () => {
    flushActiveEtCellEditSync();
  });
}

ensureGlobalFlushActiveCellEditListener();

export function setEtLocalFilterChangeListener(listener: (() => void) | undefined): void {
  etLocalFilterChangeCallback = listener;
}

export function disposeEtSpreadsheetListeners(): void {
  etContextCallback = undefined;
  etLiveRefreshCallback = undefined;
  etBeforeMutateCallback = undefined;
  etMutateCallback = undefined;
  etLocalFilterChangeCallback = undefined;
  activeFormulaBarInput = null;
  activeInlineCellFlushHandler = null;
  activeFormulaBarFlushHandler = null;
  isDraggingGridSelection = false;
  isDraggingFormulaRefRange = false;
  formulaRefAnchorCoord = "";
  isDraggingFillHandle = false;
  fillHandleSeedRect = null;
  closeEtFormulaPopupsAndSession(true);
}

export function isEtCustomFilterOnlyRole(): boolean {
  if (getActiveEditorGranularRole() === "custom_filter_only") return true;
  if (typeof document === "undefined" || !document.body) return false;
  return document.body.dataset.dsRoleMode === "custom_filter_only";
}

export function isEtCustomFilterSessionIsolated(): boolean {
  if (isEtCustomFilterOnlyRole()) return true;
  if (typeof document === "undefined" || !document.body) return false;
  return document.body.dataset.dsCustomFilter === "true";
}

export function isEtAllowedFilterCommand(rawCmdId: string): boolean {
  const norm = rawCmdId.trim().toLowerCase();
  return norm.includes("autofilter") || norm === "rshowall" || norm === "clearfilter" || norm === "filter";
}

function notifyEtDialogMutatedAndRefresh(): void {
  bumpEtRenderRevision();
  etMutateCallback?.();
  etLiveRefreshCallback?.();
}

function resolveEffectiveEtRoleMode(): string {
  const domRole = typeof document !== "undefined" ? document.body?.dataset?.dsRoleMode ?? "" : "";
  const guardRole = getActiveEditorGranularRole();
  if (guardRole !== "full_edit") return guardRole;
  return domRole || guardRole;
}

export function isEtCellEditLockedBySessionRole(): boolean {
  if (isActiveEditorReadOnly()) return true;
  if (
    typeof document !== "undefined" &&
    (document.body?.dataset?.dsEditorReadonly === "true" ||
      (typeof document.body?.getAttribute === "function" && document.body.getAttribute("data-ds-editor-readonly") === "true"))
  ) {
    return true;
  }
  const roleMode = resolveEffectiveEtRoleMode();
  return roleMode === "comment_only" || roleMode === "custom_filter_only" || roleMode === "strict_readonly";
}

export function isEtStructureOrResizeLockedBySessionRole(): boolean {
  if (isEtCellEditLockedBySessionRole()) return true;
  return resolveEffectiveEtRoleMode() === "fill_forms_only";
}

function allocateNextWorksheetName(
  state: EtSpreadsheetState,
  templateKey: "et.sheets.newSheetDefaultName" | "et.pivot.sheetName" = "et.sheets.newSheetDefaultName"
): string {
  const existingNames = state.sheets.map((sheetItem) => sheetItem.sheetName);
  const takenLower = new Set(existingNames.map((nameItem) => nameItem.trim().toLowerCase()));
  let nextIndex = state.sheets.length + 1;
  let candidate = t(templateKey, { index: nextIndex });
  while (takenLower.has(candidate.trim().toLowerCase())) {
    nextIndex += 1;
    candidate = t(templateKey, { index: nextIndex });
  }
  return generateUniqueEtWorksheetName(candidate, existingNames);
}
let isPivotTaskPaneOpen = true;
let activeFocusedFloatingKind: EtFloatingObjectKind | "slicer" | null = null;
const etCanvasBridge = new EtCanvasEngineBridge();
const hiddenFilterValuesByCol: Record<number, Set<string>> = {};

export interface EtCellStyle {
  isBold?: boolean;
  isItalic?: boolean;
  isUnderline?: boolean;
  isStrikeThrough?: boolean;
  isWrapText?: boolean;
  isLocked?: boolean;
  quotePrefix?: boolean;
  hasBorder?: boolean;
  borderTop?: string;
  borderBottom?: string;
  borderLeft?: string;
  borderRight?: string;
  numFmt?: EtNumberFormatKind;
  rawNumFmtCode?: string;
  decimalPlaces?: number;
  indentLevel?: number;
  fontFamily?: string;
  fontSizePt?: number;
  color?: string;
  bgColor?: string;
  align?: "left" | "center" | "right" | "justify" | "distribute";
  vAlign?: "top" | "middle" | "bottom";
}

export interface EtMergeSpan {
  rowSpan: number;
  colSpan: number;
}

export interface EtWorkbookProtectionMeta {
  lockStructure?: boolean;
  lockWindows?: boolean;
  lockRevision?: boolean;
  workbookPassword?: string;
  revisionsPassword?: string;
  workbookAlgorithmName?: string;
  workbookHashValue?: string;
  workbookSaltValue?: string;
  workbookSpinCount?: number;
  revisionsAlgorithmName?: string;
  revisionsHashValue?: string;
  revisionsSaltValue?: string;
  revisionsSpinCount?: number;
}

export interface EtWorksheetData {
  sheetName: string;
  defaultTitleKey?: "defaultSalesTitle" | "defaultFinanceTitle";
  cells: Record<string, string>;
  styles: Record<string, EtCellStyle>;
  merges?: Record<string, EtMergeSpan>;
  colWidths?: Record<number, number>;
  rowHeights?: Record<number, number>;
  hiddenRows?: Record<number, boolean>;
  hiddenCols?: Record<number, boolean>;
  filterHiddenRows?: Record<number, boolean>;
  comments?: Record<string, string>;
  hyperlinks?: Record<string, string>;
  tabColor?: string;
  freezeMode?: EtFreezeMode;
  frozenRows?: number;
  frozenCols?: number;
  isAutoFilterEnabled?: boolean;
  autoFilterRef?: string;
  autoFilterHiddenByCol?: Record<number, string[]>;
  autoFilterCustomByCol?: Record<number, EtCustomColumnFilterRule>;
  isChartVisible?: boolean;
  chartKind?: EtChartKind;
  chartConfig?: EtWorksheetChartConfig;
  scenarios?: IEtWhatIfScenario[];
  isHidden?: boolean;
  sheetVisibility?: "visible" | "hidden" | "veryHidden";
  externalFormulaCache?: Record<string, string>;
  externalFormulaStrCoords?: Record<string, boolean>;
  isProtected?: boolean;
  sheetProtection?: EtSheetProtectionMeta;
  isWorkbookStructureProtected?: boolean;
  workbookProtection?: EtWorkbookProtectionMeta;
  printSetup?: EtSheetPrintSetup;
  runtimeObjects?: IEtWorksheetRuntimeObjects;
}

export interface EtViewPreferences {
  showGridlines: boolean;
  showFormulaBar: boolean;
  showHeadings: boolean;
  readingSpotlight: boolean;
  zoomPercent: number;
  showRawFormulas: boolean;
  eyeCareGreen: boolean;
}

export interface EtSpreadsheetState {
  selectedCoord: string;
  selectionAnchorCoord?: string;
  selectionEndCoord: string;
  extraSelectionRects?: Array<{ anchorCoord: string; endCoord: string }>;
  activeSheetIndex: number;
  sheets: EtWorksheetData[];
  definedNames?: Record<string, string>;
  isBookProtected?: boolean;
  workbookProtection?: EtWorkbookProtectionMeta;
  iterativeCalc?: EtWorkbookIterativeCalcConfig;
  viewPrefs?: EtViewPreferences;
}

export function isEtCellLockedUnderSheetProtection(sheet: EtWorksheetData, coord: string): boolean {
  if (!sheet.isProtected) return false;
  return sheet.styles?.[coord]?.isLocked !== false;
}

export function isEtCellLockedForActiveRole(sheet: EtWorksheetData, coord: string): boolean {
  if (isEtCellEditLockedBySessionRole()) return true;
  if (sheet.isProtected) {
    return sheet.styles?.[coord]?.isLocked !== false;
  }
  if (resolveEffectiveEtRoleMode() === "fill_forms_only") {
    return sheet.styles?.[coord]?.isLocked === true;
  }
  return false;
}

export function hasLockedCellInCoords(sheet: EtWorksheetData, coords: readonly string[]): boolean {
  if (!sheet.isProtected && resolveEffectiveEtRoleMode() !== "fill_forms_only" && !isEtCellEditLockedBySessionRole()) {
    return false;
  }
  return coords.some((coord) => isEtCellLockedForActiveRole(sheet, coord));
}

export function isEtRectLockedForActiveRole(sheet: EtWorksheetData, rect: EtNormalizedRect): boolean {
  if (isEtCellEditLockedBySessionRole()) return true;
  if (isSheetRangeLockedByProtection(sheet, rect)) return true;
  if (resolveEffectiveEtRoleMode() !== "fill_forms_only") return false;
  for (let i = rect.minRow; i <= rect.maxRow; i += 1) {
    for (let j = rect.minCol; j <= rect.maxCol; j += 1) {
      if (isEtCellLockedForActiveRole(sheet, buildCellCoordString(i, j))) return true;
    }
  }
  return false;
}

export function setWorkbookStructureProtected(state: EtSpreadsheetState, nextProtected: boolean): void {
  state.isBookProtected = nextProtected;
  if (nextProtected) {
    state.workbookProtection = { ...(state.workbookProtection ?? {}), lockStructure: true };
  } else {
    delete state.workbookProtection;
  }
  for (const sheetItem of state.sheets) {
    if (nextProtected) {
      sheetItem.isWorkbookStructureProtected = true;
      sheetItem.workbookProtection = { ...(state.workbookProtection ?? { lockStructure: true }) };
    } else {
      delete sheetItem.isWorkbookStructureProtected;
      delete sheetItem.workbookProtection;
    }
  }
}

export interface EtNormalizedRect {
  minRow: number;
  maxRow: number;
  minCol: number;
  maxCol: number;
}

function buildPrimaryStatsCells(): Record<string, string> {
  if (isEnglishLocale()) {
    return {
      A1: "Region", B1: "Sales", C1: "Orders", D1: "Customers", E1: "Scale Tier (IF Formula)",
      A2: "East", B2: "13965", C2: "5071", D2: "36163", E2: '=IF(B2>13500,"Key Region","Standard")',
      A3: "South", B3: "13805", C3: "17369", D3: "39137", E3: '=IF(B3>13500,"Key Region","Standard")',
      A4: "North", B4: "12388", C4: "13283", D4: "26890", E4: '=IF(B4>13500,"Key Region","Standard")',
      A5: "Southwest", B5: "16268", C5: "11050", D5: "34059", E5: '=IF(B5>13500,"Key Region","Standard")',
      A6: "Total (4 Regions)", B6: "=SUM(B2:B5)", C6: "=SUM(C2:C5)", D6: "=SUM(D2:D5)", E6: '=VLOOKUP("Southwest",A2:D5,2,0)',
      A7: "Average", B7: "=ROUND(AVERAGE(B2:B5),1)", C7: "=ROUND(AVERAGE(C2:C5),1)", D7: "=ROUND(AVERAGE(D2:D5),1)", E7: "=(B2+B5)/2"
    };
  }
  return {
    A1: "区域", B1: "销售额", C1: "订单数", D1: "客户数", E1: "规模评级 (IF公式)",
    A2: "华东", B2: "13965", C2: "5071", D2: "36163", E2: '=IF(B2>13500,"重点区域","标准区域")',
    A3: "华南", B3: "13805", C3: "17369", D3: "39137", E3: '=IF(B3>13500,"重点区域","标准区域")',
    A4: "华北", B4: "12388", C4: "13283", D4: "26890", E4: '=IF(B4>13500,"重点区域","标准区域")',
    A5: "西南", B5: "16268", C5: "11050", D5: "34059", E5: '=IF(B5>13500,"重点区域","标准区域")',
    A6: "四区域合计", B6: "=SUM(B2:B5)", C6: "=SUM(C2:C5)", D6: "=SUM(D2:D5)", E6: '=VLOOKUP("西南",A2:D5,2,0)',
    A7: "平均指标", B7: "=ROUND(AVERAGE(B2:B5),1)", C7: "=ROUND(AVERAGE(C2:C5),1)", D7: "=ROUND(AVERAGE(D2:D5),1)", E7: "=(B2+B5)/2"
  };
}

function createPrimaryStatsSheet(): EtWorksheetData {
  return {
    sheetName: t("et.sheets.defaultSalesTitle"),
    defaultTitleKey: "defaultSalesTitle",
    cells: buildPrimaryStatsCells(),
    styles: {
      A1: { isBold: true, bgColor: "#f2f4f8" }, B1: { isBold: true, bgColor: "#f2f4f8" },
      C1: { isBold: true, bgColor: "#f2f4f8" }, D1: { isBold: true, bgColor: "#f2f4f8" },
      E1: { isBold: true, bgColor: "#f2f4f8" }, A6: { isBold: true, color: "#189e59" }, B6: { isBold: true, color: "#189e59" }
    },
    merges: {},
    colWidths: { 0: 128, 4: 138 },
    rowHeights: {}
  };
}

function buildFinanceSheetCells(): Record<string, string> {
  if (isEnglishLocale()) {
    return {
      A1: "Quarter", B1: "Revenue (10k)", C1: "Cost (10k)", D1: "Net Profit", E1: "Profit Margin",
      A2: "Q1", B2: "1280", C2: "840", D2: "=B2-C2", E2: '=ROUND((B2-C2)/B2*100,1)&"%"',
      A3: "Q2", B3: "1650", C3: "920", D3: "=B3-C3", E3: '=ROUND((B3-C3)/B3*100,1)&"%"',
      A4: "H1 Total", B4: "=SUM(B2:B3)", C4: "=SUM(C2:C3)", D4: "=SUM(D2:D3)", E4: '=IF(D4>1000,"Exceeded","On Track")',
      A6: "ID Number (Formula Test)",
      B6: "110105199508162314",
      C6: "=DATE(MID(B6,7,VLOOKUP(LEN(B6),{15,2;18,4},2,0)),MID(B6,VLOOKUP(LEN(B6),{15,9;18,11},2,0),2),MID(B6,VLOOKUP(LEN(B6),{15,11;18,13},2,0),2))",
      D6: '=IF(OR(LEN(B6)=15,LEN(B6)=18),IF(MOD(MID(B6,15,3)*1,2),"Male","Female"),#N/A)',
      E6: '=IFS(LEN(B6)=15,DATEDIF(TEXT("19"&MID(B6,7,6),"0-00-00"),TODAY(),"y"),LEN(B6)=18,DATEDIF(TEXT(MID(B6,7,8),"0-00-00"),TODAY(),"y"),TRUE,"Invalid ID")'
    };
  }
  return {
    A1: "季度", B1: "营收 (万元)", C1: "成本 (万元)", D1: "净利润", E1: "利润率",
    A2: "Q1", B2: "1280", C2: "840", D2: "=B2-C2", E2: '=ROUND((B2-C2)/B2*100,1)&"%"',
    A3: "Q2", B3: "1650", C3: "920", D3: "=B3-C3", E3: '=ROUND((B3-C3)/B3*100,1)&"%"',
    A4: "上半年总计", B4: "=SUM(B2:B3)", C4: "=SUM(C2:C3)", D4: "=SUM(D2:D3)", E4: '=IF(D4>1000,"超额达成","正常")',
    A6: "身份证号 (常用公式测试)",
    B6: "110105199508162314",
    C6: "=DATE(MID(B6,7,VLOOKUP(LEN(B6),{15,2;18,4},2,0)),MID(B6,VLOOKUP(LEN(B6),{15,9;18,11},2,0),2),MID(B6,VLOOKUP(LEN(B6),{15,11;18,13},2,0),2))",
    D6: '=IF(OR(LEN(B6)=15,LEN(B6)=18),IF(MOD(MID(B6,15,3)*1,2),"男","女"),#N/A)',
    E6: '=IFS(LEN(B6)=15,DATEDIF(TEXT("19"&MID(B6,7,6),"0-00-00"),TODAY(),"y"),LEN(B6)=18,DATEDIF(TEXT(MID(B6,7,8),"0-00-00"),TODAY(),"y"),TRUE,"身份证错误")'
  };
}

function createFinanceAndIdCardSheet(): EtWorksheetData {
  return {
    sheetName: t("et.sheets.defaultFinanceTitle"),
    defaultTitleKey: "defaultFinanceTitle",
    cells: buildFinanceSheetCells(),
    styles: {
      A1: { isBold: true, bgColor: "#f2f4f8" }, B1: { isBold: true, bgColor: "#f2f4f8" },
      C1: { isBold: true, bgColor: "#f2f4f8" }, D1: { isBold: true, bgColor: "#f2f4f8" }, E1: { isBold: true, bgColor: "#f2f4f8" },
      C6: { numFmt: "date" }
    },
    merges: {},
    colWidths: {},
    rowHeights: {}
  };
}

export function createInitialEtState(): EtSpreadsheetState {
  return {
    selectedCoord: "B6",
    selectionEndCoord: "B6",
    activeSheetIndex: 0,
    sheets: [createPrimaryStatsSheet(), createFinanceAndIdCardSheet()]
  };
}

function syncDefaultWorksheetNamesToLocale(state: EtSpreadsheetState): void {
  state.sheets.forEach((sheetItem, idx) => {
    if (!sheetItem.defaultTitleKey) {
      if (sheetItem.sheetName === "Sheet1 (销售统计)" || sheetItem.sheetName === "Sheet1 (Sales Stats)") {
        sheetItem.defaultTitleKey = "defaultSalesTitle";
      } else if (sheetItem.sheetName === "Sheet2 (财务测算)" || sheetItem.sheetName === "Sheet2 (Financial Forecast)") {
        sheetItem.defaultTitleKey = "defaultFinanceTitle";
      }
    }
    if (sheetItem.defaultTitleKey) {
      const localizedTitle = t(`et.sheets.${sheetItem.defaultTitleKey}`);
      if (sheetItem.sheetName !== localizedTitle) {
        renameWorksheetAndFixReferences(state, idx, localizedTitle, true);
      }
    }
  });
}

export function getActiveWorksheet(state: EtSpreadsheetState): EtWorksheetData {
  const cur = state.sheets[state.activeSheetIndex];
  if (cur && !cur.isHidden) return cur;
  const firstVisibleIdx = state.sheets.findIndex((sheetItem) => !sheetItem.isHidden);
  if (firstVisibleIdx >= 0) {
    state.activeSheetIndex = firstVisibleIdx;
    return state.sheets[firstVisibleIdx];
  }
  state.sheets[0].isHidden = false;
  state.activeSheetIndex = 0;
  return state.sheets[0];
}

function buildAllSheetsCellMap(state?: EtSpreadsheetState): Record<string, Record<string, string>> | undefined {
  if (!state) return undefined;
  const map: Record<string, Record<string, string>> = {};
  for (const sheetItem of state.sheets) {
    map[sheetItem.sheetName] = sheetItem.cells;
  }
  return map;
}

export function getNormalizedSelectionRect(state: EtSpreadsheetState): EtNormalizedRect {
  const selPos = parseCellCoordString(state.selectedCoord) ?? { row: 1, col: 0 };
  const endPos = parseCellCoordString(state.selectionEndCoord || state.selectedCoord) ?? selPos;
  let startPos = selPos;
  if (state.selectionAnchorCoord) {
    const candAnchor = parseCellCoordString(state.selectionAnchorCoord);
    if (candAnchor) {
      const boxMinR = Math.min(candAnchor.row, endPos.row);
      const boxMaxR = Math.max(candAnchor.row, endPos.row);
      const boxMinC = Math.min(candAnchor.col, endPos.col);
      const boxMaxC = Math.max(candAnchor.col, endPos.col);
      if (selPos.row >= boxMinR && selPos.row <= boxMaxR && selPos.col >= boxMinC && selPos.col <= boxMaxC) {
        startPos = candAnchor;
      } else {
        state.selectionAnchorCoord = undefined;
      }
    }
  }
  const baseRect = {
    minRow: Math.min(startPos.row, endPos.row),
    maxRow: Math.max(startPos.row, endPos.row),
    minCol: Math.min(startPos.col, endPos.col),
    maxCol: Math.max(startPos.col, endPos.col)
  };
  const activeSheet = state.sheets[state.activeSheetIndex];
  return activeSheet?.merges ? expandRectToMergeClosure(activeSheet.merges, baseRect) : baseRect;
}

export function isEtRowHidden(sheet: EtWorksheetData, rowOneBased: number): boolean {
  return Boolean(sheet.filterHiddenRows?.[rowOneBased] || sheet.hiddenRows?.[rowOneBased]);
}

export function isEtColHidden(sheet: EtWorksheetData, colZeroBased: number): boolean {
  return Boolean(sheet.hiddenCols?.[colZeroBased]);
}

function appendRectCoordsToList(
  rect: { minRow: number; maxRow: number; minCol: number; maxCol: number },
  onlyVisibleRows: boolean,
  sheet: EtWorksheetData | undefined,
  seen: Set<string>,
  coords: string[]
): void {
  for (let i = rect.minRow; i <= rect.maxRow; i += 1) {
    if (onlyVisibleRows && sheet && isEtRowHidden(sheet, i)) continue;
    for (let j = rect.minCol; j <= rect.maxCol; j += 1) {
      if (onlyVisibleRows && sheet && isEtColHidden(sheet, j)) continue;
      const coord = buildCellCoordString(i, j);
      if (seen.has(coord)) continue;
      seen.add(coord);
      coords.push(coord);
    }
  }
}

export function listSelectedCoords(state: EtSpreadsheetState, onlyVisibleRows = false): string[] {
  const sheet = onlyVisibleRows ? getActiveWorksheet(state) : undefined;
  const seen = new Set<string>();
  const coords: string[] = [];
  appendRectCoordsToList(getNormalizedSelectionRect(state), onlyVisibleRows, sheet, seen, coords);
  for (const extra of state.extraSelectionRects ?? []) {
    const startPos = parseCellCoordString(extra.anchorCoord);
    const endPos = parseCellCoordString(extra.endCoord);
    if (!startPos || !endPos) continue;
    appendRectCoordsToList({
      minRow: Math.min(startPos.row, endPos.row),
      maxRow: Math.max(startPos.row, endPos.row),
      minCol: Math.min(startPos.col, endPos.col),
      maxCol: Math.max(startPos.col, endPos.col)
    }, onlyVisibleRows, sheet, seen, coords);
  }
  return coords;
}

function formatSingleRectRangeLabel(minRow: number, maxRow: number, minCol: number, maxCol: number): string {
  if (minRow === maxRow && minCol === maxCol) {
    return buildCellCoordString(minRow, minCol);
  }
  return `${buildCellCoordString(minRow, minCol)}:${buildCellCoordString(maxRow, maxCol)}`;
}

function formatSelectionNameBoxDisplay(state: EtSpreadsheetState): string {
  const rect = getNormalizedSelectionRect(state);
  const parts: string[] = [];
  for (const extra of state.extraSelectionRects ?? []) {
    const startPos = parseCellCoordString(extra.anchorCoord);
    const endPos = parseCellCoordString(extra.endCoord);
    if (!startPos || !endPos) continue;
    parts.push(
      formatSingleRectRangeLabel(
        Math.min(startPos.row, endPos.row),
        Math.max(startPos.row, endPos.row),
        Math.min(startPos.col, endPos.col),
        Math.max(startPos.col, endPos.col)
      )
    );
  }
  parts.push(formatSingleRectRangeLabel(rect.minRow, rect.maxRow, rect.minCol, rect.maxCol));
  return parts.join(", ");
}

export function syncEtCellTypographyToRibbon(state: EtSpreadsheetState): void {
  const sheet = getActiveWorksheet(state);
  const cellStyle = sheet.styles[state.selectedCoord] ?? {};
  const ptVal = cellStyle.fontSizePt ?? DEFAULT_ET_FONT_PT;
  syncRibbonTypographyState({
    fontFamily: cellStyle.fontFamily ?? "ShuS-SC",
    fontSizeDisplay: formatFontSizePtDisplay(ptVal),
    isBold: Boolean(cellStyle.isBold),
    isItalic: Boolean(cellStyle.isItalic),
    isUnderline: Boolean(cellStyle.isUnderline),
    isStrike: Boolean(cellStyle.isStrikeThrough),
    alignment: cellStyle.align,
    verticalAlignment: cellStyle.vAlign ?? "middle",
    isWrapText: Boolean(cellStyle.isWrapText),
    numFmtKind: cellStyle.numFmt ?? "general"
  });
}

export function getEtCanvasEngineBridge(): EtCanvasEngineBridge {
  return etCanvasBridge;
}

function buildHiddenRowsForSheetsList(
  sheets?: readonly EtWorksheetData[]
): Record<string, { filterHiddenRows?: Set<number>; manualHiddenRows?: Set<number> }> | undefined {
  if (!sheets || sheets.length === 0) return undefined;
  const out: Record<string, { filterHiddenRows?: Set<number>; manualHiddenRows?: Set<number> }> = {};
  for (const sh of sheets) {
    const fSet = sh.filterHiddenRows ? new Set(Object.keys(sh.filterHiddenRows).filter((k) => sh.filterHiddenRows?.[Number(k)]).map(Number)) : undefined;
    const mSet = sh.hiddenRows ? new Set(Object.keys(sh.hiddenRows).filter((k) => sh.hiddenRows?.[Number(k)]).map(Number)) : undefined;
    out[sh.sheetName] = { filterHiddenRows: fSet, manualHiddenRows: mSet };
  }
  return out;
}

function buildExternalCacheBySheetMap(
  sheets?: readonly EtWorksheetData[]
): Record<string, Readonly<Record<string, string>> | undefined> | undefined {
  if (!sheets || sheets.length === 0) return undefined;
  const out: Record<string, Readonly<Record<string, string>> | undefined> = {};
  let hasAny = false;
  for (const sh of sheets) {
    if (sh.externalFormulaCache && Object.keys(sh.externalFormulaCache).length > 0) {
      out[sh.sheetName] = sh.externalFormulaCache;
      hasAny = true;
    }
  }
  return hasAny ? out : undefined;
}

export function evaluateCellDisplayValue(
  coord: string,
  cells: Record<string, string>,
  state?: EtSpreadsheetState
): string {
  const activeSheet = state ? getActiveWorksheet(state) : undefined;
  const rawExpr = cells[coord] ?? "";
  if (!isShowingRawFormulas && hasExternalWorkbookReference(rawExpr) && activeSheet?.externalFormulaCache?.[coord] !== undefined) {
    return activeSheet.externalFormulaCache[coord];
  }
  const targetSheet = state?.sheets.find((shItem) => shItem.cells === cells) ?? activeSheet;
  const calcOpts = buildUnifiedFormulaCalcOptions(targetSheet, state?.sheets, {
    iterativeCalc: state?.iterativeCalc
  });
  return evaluateFormulaCellWithAst(coord, cells, isShowingRawFormulas, 0, buildAllSheetsCellMap(state), state?.definedNames, calcOpts);
}

export function decodeCsvBytesSmartCharset(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^\uFEFF/, "");
  } catch {
    try {
      return new TextDecoder("gb18030").decode(bytes).replace(/^\uFEFF/, "");
    } catch {
      return new TextDecoder("utf-8").decode(bytes).replace(/^\uFEFF/, "");
    }
  }
}

function consumeQuotedCsvChar(
  cleanText: string,
  index: number,
  state: { cell: string; isInQuotes: boolean }
): number {
  const ch = cleanText[index];
  if (ch === '"' && cleanText[index + 1] === '"') {
    state.cell += '"';
    return index + 1;
  }
  if (ch === '"') {
    state.isInQuotes = false;
    return index;
  }
  state.cell += ch;
  return index;
}

export function parseRfc4180CsvRows(rawCsvText: string): string[][] {
  const cleanText = rawCsvText.startsWith("\uFEFF") ? rawCsvText.slice(1) : rawCsvText;
  if (cleanText.length === 0) return [];
  const rows: string[][] = [];
  let currentRow: string[] = [];
  const cursorState = { cell: "", isInQuotes: false };
  let endedWithLineBreak = false;

  for (let i = 0; i < cleanText.length; i += 1) {
    const ch = cleanText[i];
    if (cursorState.isInQuotes) {
      i = consumeQuotedCsvChar(cleanText, i, cursorState);
      endedWithLineBreak = false;
      continue;
    }
    endedWithLineBreak = false;
    if (ch === '"') {
      cursorState.isInQuotes = true;
    } else if (ch === ",") {
      currentRow.push(cursorState.cell);
      cursorState.cell = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && cleanText[i + 1] === "\n") i += 1;
      currentRow.push(cursorState.cell);
      rows.push(currentRow);
      currentRow = [];
      cursorState.cell = "";
      endedWithLineBreak = true;
    } else {
      cursorState.cell += ch;
    }
  }
  if (!endedWithLineBreak || currentRow.length > 0 || cursorState.cell.length > 0) {
    currentRow.push(cursorState.cell);
    rows.push(currentRow);
  }
  return rows;
}

function storeDecodedCsvCellValue(
  coord: string,
  cellValue: string,
  cells: Record<string, string>,
  styles: Record<string, EtCellStyle>
): void {
  if (cellValue.length === 0) return;
  if (cellValue.startsWith("'")) {
    cells[coord] = cellValue;
    styles[coord] = { ...(styles[coord] ?? {}), quotePrefix: true };
    return;
  }
  if (cellValue.startsWith("=")) {
    cells[coord] = `'${cellValue}`;
    styles[coord] = { ...(styles[coord] ?? {}), numFmt: "text" };
    return;
  }
  cells[coord] = cellValue;
}

export function decodeCsvBytesToEtSheet(bytes: Uint8Array, fileTitle: string): EtWorksheetData {
  const decodedText = decodeCsvBytesSmartCharset(bytes);
  const parsedRows = parseRfc4180CsvRows(decodedText);
  const cells: Record<string, string> = {};
  const styles: Record<string, EtCellStyle> = {};
  for (let i = 0; i < parsedRows.length; i += 1) {
    const rowValues = parsedRows[i];
    for (let j = 0; j < rowValues.length; j += 1) {
      storeDecodedCsvCellValue(buildCellCoordString(i + 1, j), rowValues[j] ?? "", cells, styles);
    }
  }
  const cleanStem = fileTitle.replace(/\s*\[v\d+\]$/i, "").replace(/\.(csv|tsv)$/i, "").trim();
  const sheetName = generateUniqueEtWorksheetName(cleanStem || "Sheet1", []);
  return { sheetName, cells, styles, merges: {} };
}

function escapeRfc4180CsvField(cellText: string): string {
  if (cellText.includes(",") || cellText.includes('"') || cellText.includes("\n") || cellText.includes("\r")) {
    return `"${cellText.replace(/"/g, '""')}"`;
  }
  return cellText;
}

function formatSpillScalarForCsv(spillVal: string | number | boolean): string {
  if (typeof spillVal === "boolean") return spillVal ? "TRUE" : "FALSE";
  if (typeof spillVal === "number") {
    if (!Number.isFinite(spillVal)) return "#VALUE!";
    return Number.isInteger(spillVal) ? String(spillVal) : String(Number(spillVal.toPrecision(15)));
  }
  return spillVal;
}

function computeUsedCsvExtentWithSpill(
  cells: Readonly<Record<string, string>>,
  spillCache: Readonly<Record<string, string | number | boolean>>
): { maxRow: number; maxCol: number } {
  let maxRow = 0;
  let maxCol = -1;
  const updateFromCoord = (coordKey: string): void => {
    const pos = parseCellCoordString(coordKey);
    if (!pos) return;
    if (pos.row > maxRow) maxRow = pos.row;
    if (pos.col > maxCol) maxCol = pos.col;
  };
  for (const [coordKey, rawVal] of Object.entries(cells)) {
    if (rawVal !== "") updateFromCoord(coordKey);
  }
  for (const [spillKey, spillVal] of Object.entries(spillCache)) {
    if (spillVal !== "") updateFromCoord(spillKey);
  }
  return { maxRow, maxCol };
}

function isLikelyFormulaExpressionForCsv(rawVal: string, definedNames?: Record<string, string>): boolean {
  const body = rawVal.slice(1).trim();
  if (!body || /^[=><]/.test(body)) return false;
  if (!/[()+\-*/^&,:!"0-9]/.test(body)) {
    const upperBody = body.toUpperCase();
    if (upperBody === "TRUE" || upperBody === "FALSE") return true;
    return Boolean(lookupDefinedNameExpression(definedNames, body));
  }
  return true;
}

function resolveCellTextForCsvSerialization(
  coord: string,
  sheet: EtWorksheetData,
  sheetsCellMap: Record<string, Record<string, string>>,
  calcOptions: EtFormulaCalcOptions,
  spillCache: Readonly<Record<string, string | number | boolean>>,
  definedNames?: Record<string, string>
): string {
  const rawVal = sheet.cells[coord] ?? "";
  const cellStyle = sheet.styles?.[coord];
  if (!rawVal) {
    if (spillCache[coord] === undefined) return "";
    const spillStr = formatSpillScalarForCsv(spillCache[coord]);
    return cellStyle?.numFmt || cellStyle?.rawNumFmtCode
      ? formatEtCellDisplayByNumFmt(spillStr, cellStyle.numFmt, cellStyle.decimalPlaces, cellStyle.rawNumFmtCode).formattedText
      : spillStr;
  }
  if (rawVal.startsWith("'")) {
    return cellStyle?.quotePrefix ? rawVal : rawVal.slice(1);
  }
  const extCached = hasExternalWorkbookReference(rawVal) ? sheet.externalFormulaCache?.[coord] : undefined;
  const evalText = rawVal.startsWith("=") && isLikelyFormulaExpressionForCsv(rawVal, definedNames)
    ? (extCached ?? evaluateFormulaCellWithAst(coord, sheet.cells, false, 0, sheetsCellMap, definedNames, calcOptions))
    : rawVal;
  if (cellStyle?.numFmt || cellStyle?.rawNumFmtCode) {
    return formatEtCellDisplayByNumFmt(evalText, cellStyle.numFmt, cellStyle.decimalPlaces, cellStyle.rawNumFmtCode).formattedText;
  }
  return evalText;
}

export function serializeEtSheetToRfc4180Csv(
  sheet: EtWorksheetData,
  allSheets?: readonly EtWorksheetData[],
  definedNames?: Record<string, string>
): string {
  const sheetList = allSheets && allSheets.length > 0 ? allSheets : [sheet];
  const sheetsCellMap: Record<string, Record<string, string>> = {};
  for (const item of sheetList) sheetsCellMap[item.sheetName] = item.cells;
  const hiddenBySheet = buildHiddenRowsForSheetsList(sheetList);
  const activeHidden = hiddenBySheet?.[sheet.sheetName];
  const calcOptions: EtFormulaCalcOptions = {
    currentSheetName: sheet.sheetName,
    filterHiddenRows: activeHidden?.filterHiddenRows,
    manualHiddenRows: activeHidden?.manualHiddenRows,
    hiddenRowsBySheet: hiddenBySheet,
    externalFormulaCache: sheet.externalFormulaCache,
    externalFormulaCacheBySheet: buildExternalCacheBySheetMap(sheetList)
  };
  const spillCache = computeWorksheetSpillCacheCells(sheet.cells, sheetsCellMap, definedNames, calcOptions);
  const { maxRow, maxCol } = computeUsedCsvExtentWithSpill(sheet.cells, spillCache);
  if (maxRow === 0 || maxCol < 0) return "";
  const csvLines: string[] = [];
  for (let i = 1; i <= maxRow; i += 1) {
    const encodedCols: string[] = [];
    for (let j = 0; j <= maxCol; j += 1) {
      const coord = buildCellCoordString(i, j);
      encodedCols.push(escapeRfc4180CsvField(resolveCellTextForCsvSerialization(coord, sheet, sheetsCellMap, calcOptions, spillCache, definedNames)));
    }
    csvLines.push(encodedCols.join(","));
  }
  return csvLines.join("\r\n");
}

export function encodeEtSheetToCsvBytes(
  sheet: EtWorksheetData,
  allSheets?: readonly EtWorksheetData[],
  definedNames?: Record<string, string>
): Uint8Array {
  const csvText = serializeEtSheetToRfc4180Csv(sheet, allSheets, definedNames);
  return new TextEncoder().encode(csvText);
}

export function importCsvIntoWorksheet(
  state: EtSpreadsheetState,
  csvContent: string,
  fileName: string
): void {
  const cleanContent = csvContent.replace(/^\uFEFF/, "");
  const isTsv = /\.tsv$/i.test(fileName);
  const parsedRows = isTsv ? parseRfc4180DelimitedGrid(cleanContent, "\t") : parseRfc4180CsvRows(cleanContent);
  const cells: Record<string, string> = {};
  const styles: Record<string, EtCellStyle> = {};
  for (let i = 0; i < parsedRows.length; i += 1) {
    const rowVals = parsedRows[i];
    for (let j = 0; j < rowVals.length; j += 1) {
      storeDecodedCsvCellValue(buildCellCoordString(i + 1, j), rowVals[j] ?? "", cells, styles);
    }
  }
  const rawTitle = fileName.replace(/\.(csv|tsv)$/i, "").trim() || "Sheet1";
  const cleanTitle = generateUniqueEtWorksheetName(rawTitle, state.sheets.map((sheetItem) => sheetItem.sheetName));
  state.sheets.push({ sheetName: cleanTitle, cells, styles, merges: {} });
  state.activeSheetIndex = state.sheets.length - 1;
}

export function exportActiveWorksheetToCsv(state: EtSpreadsheetState): string {
  const sheet = getActiveWorksheet(state);
  return serializeEtSheetToRfc4180Csv(sheet, state.sheets, state.definedNames);
}

export function computeWorksheetSummaryText(state: EtSpreadsheetState): string {
  syncDefaultWorksheetNamesToLocale(state);
  const sheet = getActiveWorksheet(state);
  const selCoords = listSelectedCoords(state, true);
  const targetKeys = selCoords.length > 1
    ? selCoords
    : Object.keys(sheet.cells).filter((key) => {
        const pos = parseCellCoordString(key);
        return pos ? !isEtRowHidden(sheet, pos.row) && !isEtColHidden(sheet, pos.col) : true;
      });
  const nums: number[] = [];
  let nonEmptyCount = 0;
  for (const key of targetKeys) {
    const rawCell = sheet.cells[key] ?? "";
    const disp = evaluateCellDisplayValue(key, sheet.cells, state).trim();
    if (disp) nonEmptyCount += 1;
    const isExplicitText = rawCell.startsWith("'") || sheet.styles[key]?.numFmt === "text";
    if (!isExplicitText && isSafeLosslessNumericLiteral(disp)) {
      nums.push(Number(disp));
    }
  }
  const scopeLabel = selCoords.length > 1
    ? t("et.summary.selectionScope", { range: formatSelectionNameBoxDisplay(state) })
    : t("et.summary.sheetScope", { sheetName: sheet.sheetName });
  if (nums.length === 0) {
    return t("et.summary.nonEmptyOnly", { scope: scopeLabel, count: nonEmptyCount });
  }
  const sum = nums.reduce((acc, cur) => acc + cur, 0);
  return t("et.summary.numericStats", {
    scope: scopeLabel,
    count: nonEmptyCount,
    avg: (sum / nums.length).toFixed(2),
    max: Math.max(...nums),
    sum: sum.toFixed(1)
  });
}

function isValidCssColorPayload(payload?: string): boolean {
  if (!payload) return false;
  const trimmed = payload.trim();
  return /^(#[0-9a-fA-F]{3,8}|rgba?\([^)]+\)|hsla?\([^)]+\)|transparent|none)$/i.test(trimmed);
}

const ET_BORDER_COLOR_RING = ["#1f2329", "#dc2626", "#2563eb", "#16a34a", "#d97706"];
const ET_BORDER_STYLE_RING: Array<"solid" | "dashed" | "dotted" | "double"> = ["solid", "dashed", "dotted", "double"];

function handleEtBorderPenOrApply(sheet: EtWorksheetData, rect: EtNormalizedRect, norm: string, payloadValue?: string): boolean {
  if (norm === "borderlinecolor") {
    const cur = configureEtBorderPen().colorHex;
    const picked = isValidCssColorPayload(payloadValue) && payloadValue !== "transparent" && payloadValue !== "none"
      ? payloadValue!
      : ET_BORDER_COLOR_RING[(ET_BORDER_COLOR_RING.indexOf(cur) + 1) % ET_BORDER_COLOR_RING.length];
    configureEtBorderPen(picked);
    applyDirectionalBordersToSelection(sheet, rect.minRow, rect.maxRow, rect.minCol, rect.maxCol, "outsideborders");
    return true;
  }
  if (norm === "rborderstyle" || norm.startsWith("borderstyle_")) {
    const curStyle = configureEtBorderPen().lineStyle as "solid" | "dashed" | "dotted" | "double";
    const nextStyle = norm.includes("dashed") ? "dashed" : norm.includes("dotted") ? "dotted" : norm.includes("double") ? "double" : norm.includes("solid") ? "solid" : ET_BORDER_STYLE_RING[(ET_BORDER_STYLE_RING.indexOf(curStyle) + 1) % ET_BORDER_STYLE_RING.length];
    configureEtBorderPen(undefined, nextStyle);
    applyDirectionalBordersToSelection(sheet, rect.minRow, rect.maxRow, rect.minCol, rect.maxCol, "outsideborders");
    return true;
  }
  if (norm.includes("border")) {
    applyDirectionalBordersToSelection(sheet, rect.minRow, rect.maxRow, rect.minCol, rect.maxCol, norm);
    return true;
  }
  return false;
}

function mutateSelectedCellsStyle(
  sheet: EtWorksheetData,
  coords: string[],
  mutator: (draft: EtCellStyle) => void
): void {
  for (const coord of coords) {
    const draft: EtCellStyle = { ...(sheet.styles[coord] ?? {}) };
    mutator(draft);
    sheet.styles[coord] = draft;
  }
}

function shiftWorksheetRowsOrCols(
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  pivotIdx: number,
  delta: number,
  axis: "row" | "col"
): void {
  shiftSheetCellsMergesAndFormulas(sheet, pivotIdx, delta, axis, state);
  if (axis === "col") {
    for (const colKey of Object.keys(hiddenFilterValuesByCol)) delete hiddenFilterValuesByCol[Number(colKey)];
    for (const [colStr, arr] of Object.entries(sheet.autoFilterHiddenByCol ?? {})) {
      hiddenFilterValuesByCol[Number(colStr)] = new Set(arr);
    }
  }
}

export function getEtZoomPercent(state?: EtSpreadsheetState): number {
  return state?.viewPrefs?.zoomPercent ?? etZoomPercent;
}

export function setEtZoomPercent(state: EtSpreadsheetState, nextPercent: number): number {
  const clamped = Math.max(25, Math.min(400, Math.round(nextPercent)));
  etZoomPercent = clamped;
  bumpEtRenderRevision();
  const sheet = getActiveWorksheet(state);
  flushModuleViewPrefsToState(state, sheet);
  etLiveRefreshCallback?.();
  return clamped;
}

export function openEtZoomDialog(state: EtSpreadsheetState, onApplied?: () => void): void {
  const en = isEnglishLocale();
  const cur = getEtZoomPercent(state);
  const body = `<div style="display:flex;flex-direction:column;gap:8px;font-size:13px;"><label><input type="radio" name="et_zoom_opt" value="200" ${cur === 200 ? "checked" : ""}/> 200%</label><label><input type="radio" name="et_zoom_opt" value="100" ${cur === 100 ? "checked" : ""}/> 100%</label><label><input type="radio" name="et_zoom_opt" value="75" ${cur === 75 ? "checked" : ""}/> 75%</label><label><input type="radio" name="et_zoom_opt" value="50" ${cur === 50 ? "checked" : ""}/> 50%</label><div style="display:flex;align-items:center;gap:6px;"><label><input type="radio" name="et_zoom_opt" value="custom" ${![200, 100, 75, 50].includes(cur) ? "checked" : ""}/> ${en ? "Custom:" : "自定义:"}</label><input id="et-zoom-custom-input" type="number" min="25" max="400" value="${cur}" style="width:72px;padding:2px 6px;border:1px solid #cbd5e1;border-radius:4px;"/> %</div><div style="display:flex;justify-content:flex-end;margin-top:8px;"><button id="et-zoom-apply-btn" type="button" class="shell-action-pill">${t("et.common.ok")}</button></div></div>`;
  showNativeDialogModal(en ? "Zoom" : "显示比例", body);
  const applyBtn = document.getElementById("et-zoom-apply-btn");
  applyBtn?.addEventListener("click", () => {
    const checked = document.querySelector<HTMLInputElement>('input[name="et_zoom_opt"]:checked')?.value ?? "100";
    const inputEl = document.getElementById("et-zoom-custom-input");
    const customVal = inputEl instanceof HTMLInputElement ? Number(inputEl.value) : cur;
    const chosen = checked === "custom" ? customVal : Number(checked);
    if (!Number.isNaN(chosen)) setEtZoomPercent(state, chosen);
    applyBtn.closest(".wo-modal-backdrop")?.remove();
    onApplied?.();
  });
}

function hideOrDeleteActiveWorksheet(state: EtSpreadsheetState, sheet: EtWorksheetData, isDelete: boolean): void {
  const visibleCount = state.sheets.filter((sheetItem) => !sheetItem.isHidden).length;
  if (visibleCount <= 1) {
    showCommandExecutionToast(
      isDelete ? t("et.sheets.cannotDeleteLastVisibleToast") : t("et.sheets.keepAtLeastOneVisibleToast")
    );
    return;
  }
  if (isDelete) {
    const deleteRes = deleteWorksheetAndInvalidateReferences(state, state.activeSheetIndex);
    if (!deleteRes.ok && deleteRes.message) showCommandExecutionToast(deleteRes.message);
  } else {
    sheet.isHidden = true;
    showCommandExecutionToast(t("et.sheets.sheetHiddenToast", { sheetName: sheet.sheetName }));
  }
  getActiveWorksheet(state);
}

function isSheetTabMgmtCommand(norm: string): boolean {
  return (
    norm === "renamesheet" ||
    norm === "duplicatesheet" ||
    norm === "movecopysheet" ||
    norm === "tabcolor" ||
    norm === "hidesheet" ||
    norm === "rhidesheet" ||
    norm === "unhidesheet" ||
    norm === "runhidesheet" ||
    norm === "runhidesheets" ||
    norm === "protectsheet" ||
    norm === "rprotectsheet" ||
    norm === "bookprotection" ||
    norm === "rbookprotection" ||
    norm === "protectworkbook" ||
    norm.includes("insertsheet") ||
    norm.includes("deletesheet")
  );
}

function executeProtectSheetCommand(sheet: EtWorksheetData, payloadValue?: string): boolean {
  const isEn = isEnglishLocale();
  if (sheet.isProtected) {
    if (hasSheetProtectionPassword(sheet.sheetProtection)) {
      if (payloadValue === undefined) {
        if (typeof document !== "undefined") {
          openSheetProtectionPasswordDialog(sheet, "unprotect", notifyEtDialogMutatedAndRefresh);
          return true;
        }
        return false;
      }
      if (!verifySheetProtectionPassword(payloadValue, sheet.sheetProtection)) {
        showCommandExecutionToast(isEn ? "Incorrect password; cannot unprotect worksheet" : "密码不正确，无法解除工作表保护");
        return false;
      }
    }
    sheet.isProtected = false;
    delete sheet.sheetProtection;
    showCommandExecutionToast(t("et.sheets.protectDisabledToast", { sheetName: sheet.sheetName }));
    return true;
  }
  if (payloadValue === undefined && typeof document !== "undefined") {
    openSheetProtectionPasswordDialog(sheet, "protect", notifyEtDialogMutatedAndRefresh);
    return true;
  }
  sheet.isProtected = true;
  sheet.sheetProtection = payloadValue ? createSheetProtectionPasswordMeta(payloadValue) : undefined;
  showCommandExecutionToast(t("et.sheets.protectEnabledToast", { sheetName: sheet.sheetName }));
  return true;
}

function dispatchStructuralSheetTabAction(
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  norm: string
): boolean {
  if (state.isBookProtected) {
    showCommandExecutionToast(getWorkbookProtectedErrorMessage());
    return true;
  }
  const refresh = notifyEtDialogMutatedAndRefresh;
  if (norm === "renamesheet") { openRenameWorksheetDialog(state, refresh); return true; }
  if (norm === "duplicatesheet") {
    const dupName = duplicateActiveWorksheet(state);
    if (dupName) showCommandExecutionToast(t("et.sheets.duplicatedToast", { sheetName: dupName }));
    return true;
  }
  if (norm === "movecopysheet") { openMoveCopyWorksheetDialog(state, refresh); return true; }
  if (norm === "hidesheet" || norm === "rhidesheet") { hideOrDeleteActiveWorksheet(state, sheet, false); return true; }
  if (norm === "unhidesheet" || norm === "runhidesheet" || norm === "runhidesheets") { openUnhideWorksheetDialog(state, refresh); return true; }
  if (norm.includes("insertsheet")) {
    const newName = allocateNextWorksheetName(state);
    state.sheets.push({ sheetName: newName, cells: {}, styles: {}, merges: {} });
    state.activeSheetIndex = state.sheets.length - 1;
    return true;
  }
  hideOrDeleteActiveWorksheet(state, sheet, true);
  return true;
}

function handleSheetTabManagementCommand(
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  norm: string,
  payloadValue?: string
): boolean {
  if (!isSheetTabMgmtCommand(norm)) return false;
  if (isEtStructureOrResizeLockedBySessionRole()) {
    showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
    return true;
  }
  if (norm === "protectsheet" || norm === "rprotectsheet") {
    return executeProtectSheetCommand(sheet, payloadValue);
  }
  if (norm === "bookprotection" || norm === "rbookprotection" || norm === "protectworkbook") {
    const nextLocked = !state.isBookProtected;
    setWorkbookStructureProtected(state, nextLocked);
    const isEn = isEnglishLocale();
    showCommandExecutionToast(
      nextLocked
        ? (isEn ? "Workbook structure protection enabled" : "已开启工作簿结构保护")
        : (isEn ? "Workbook structure protection disabled" : "已解除工作簿结构保护")
    );
    return true;
  }
  if (norm === "tabcolor") {
    if (sheet.isProtected) {
      showCommandExecutionToast(t("et.sheets.protectedCannotModifyToast", { sheetName: sheet.sheetName }));
      return true;
    }
    openSheetTabColorDialog(sheet, notifyEtDialogMutatedAndRefresh);
    return true;
  }
  return dispatchStructuralSheetTabAction(state, sheet, norm);
}

function resolvePasteCommandMode(norm: string): "all" | "values" | "formulas" | "formats" | "noBorders" {
  if (norm.includes("value")) return "values";
  if (norm.includes("formula")) return "formulas";
  if (norm.includes("noborder")) return "noBorders";
  if (norm.includes("format")) return "formats";
  return "all";
}

function executeEtCutOrCopySelection(
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  rect: EtNormalizedRect,
  isCut: boolean
): boolean {
  if (isCut && isEtRectLockedForActiveRole(sheet, rect)) {
    showCommandExecutionToast(t("et.sheets.protectedCannotModifyToast", { sheetName: sheet.sheetName }));
    return true;
  }
  const count = copyOrCutSelectionToBuffer(
    sheet,
    rect.minRow,
    rect.maxRow,
    rect.minCol,
    rect.maxCol,
    isCut,
    buildAllSheetsCellMap(state) ?? {},
    state.definedNames
  );
  if (count > 0 || !isCut) {
    showCommandExecutionToast(isCut ? t("et.clipboard.cutCountToast", { count }) : t("et.clipboard.copiedCountToast", { count }));
  }
  return true;
}

function handleClipboardAndClearCommand(
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  coords: string[],
  norm: string
): boolean {
  const rect = getNormalizedSelectionRect(state);
  if (norm.includes("formatpainter")) {
    captureEtFormatPainter(sheet, state.selectedCoord);
    showCommandExecutionToast(t("et.clipboard.formatPainterPickedToast"));
    return true;
  }
  if (norm === "cut" || norm === "rcut" || norm === "copy" || norm === "rcopy" || norm === "sp_copy") {
    return executeEtCutOrCopySelection(state, sheet, rect, norm.includes("cut"));
  }
  if (norm === "pastespecial") {
    if (hasLockedCellInCoords(sheet, coords)) {
      showCommandExecutionToast(t("et.sheets.protectedCannotModifyToast", { sheetName: sheet.sheetName }));
      return true;
    }
    openPasteSpecialDialog(sheet, state.selectedCoord, notifyEtDialogMutatedAndRefresh, state.sheets, state.definedNames);
    return true;
  }
  if (norm.includes("paste") && norm !== "rnamepaste") {
    if (hasLockedCellInCoords(sheet, coords)) {
      showCommandExecutionToast(t("et.sheets.protectedCannotModifyToast", { sheetName: sheet.sheetName }));
      return true;
    }
    const pasted = pasteClipboardIntoSheet(sheet, state.selectedCoord, resolvePasteCommandMode(norm), norm.includes("transpose"), state.sheets, state.definedNames);
    if (!pasted && !sheet.isProtected) showCommandExecutionToast(t("et.clipboard.emptyToast"));
    return true;
  }
  if (norm.includes("clear") && !norm.includes("sparkline")) {
    if (hasLockedCellInCoords(sheet, coords)) {
      showCommandExecutionToast(t("et.sheets.protectedCannotModifyToast", { sheetName: sheet.sheetName }));
      return true;
    }
    showCommandExecutionToast(executeGranularClearOnSelection(sheet, coords, norm, buildAllSheetsCellMap(state)));
    return true;
  }
  return false;
}

function handleAutoFitOrSizeDialogCommand(
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  rect: EtNormalizedRect,
  norm: string
): boolean {
  const refresh = notifyEtDialogMutatedAndRefresh;
  if (norm.includes("autofitselection") || norm === "autofitcolwidth") {
    const cols: number[] = [];
    for (let j = rect.minCol; j <= rect.maxCol; j += 1) cols.push(j);
    autoFitColumnsInSheet(sheet, cols, GRID_ROW_COUNT, buildAllSheetsCellMap(state) ?? {});
    return true;
  }
  if (norm === "autofitinpop") {
    if (sheet.rowHeights) {
      for (let i = rect.minRow; i <= rect.maxRow; i += 1) delete sheet.rowHeights[i];
    }
    return true;
  }
  if (norm.includes("rowsheight")) { openRowHeightOrColWidthDialog(sheet, rect, "row", refresh); return true; }
  if (norm.includes("columnwidth")) { openRowHeightOrColWidthDialog(sheet, rect, "col", refresh); return true; }
  return false;
}

const ET_STRUCTURE_EXACT_COMMANDS = new Set([
  "insertrowsup",
  "insertrowsdown",
  "insertcelldown",
  "insertcellright",
  "insertcolumnsleft",
  "insertcellcolumnsleft",
  "insertcellsdialog",
  "insertcolumnsright",
  "deletecmdrow",
  "deletedialogforrow",
  "deletecmdcolumn",
  "deletedialogforcolumn",
  "delete",
  "deletecmdlist",
  "autofitcolwidth",
  "autofitinpop"
]);

function isEtStructureOrSizingCommand(norm: string): boolean {
  if (ET_STRUCTURE_EXACT_COMMANDS.has(norm)) return true;
  return (
    norm.includes("autofitselection") ||
    norm.includes("rowsheight") ||
    norm.includes("columnwidth") ||
    norm.includes("hiderow") ||
    norm.includes("unhiderow") ||
    norm.includes("hidecolumn") ||
    norm.includes("unhidecolumn")
  );
}

function handleCellStructureAndSizingCommand(
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  norm: string
): boolean {
  if (isEtStructureOrSizingCommand(norm) && isEtStructureOrResizeLockedBySessionRole()) {
    showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
    return true;
  }
  const pos = parseCellCoordString(state.selectedCoord) ?? { row: 1, col: 0 };
  const rect = getNormalizedSelectionRect(state);
  const rowSpanCount = Math.max(1, rect.maxRow - rect.minRow + 1);
  const colSpanCount = Math.max(1, rect.maxCol - rect.minCol + 1);
  if (executeManualRowColHideCommand(sheet, rect, norm)) return true;
  if (norm === "insertrowsup") { shiftWorksheetRowsOrCols(state, sheet, rect.minRow, rowSpanCount, "row"); return true; }
  if (norm === "insertrowsdown") { shiftWorksheetRowsOrCols(state, sheet, rect.maxRow + 1, rowSpanCount, "row"); return true; }
  if (norm === "insertcelldown") { shiftCellsInSingleRowOrCol(sheet, pos.row, pos.col, "down"); return true; }
  if (norm === "insertcellright") { shiftCellsInSingleRowOrCol(sheet, pos.row, pos.col, "right"); return true; }
  if (norm === "insertcolumnsleft" || norm === "insertcellcolumnsleft" || norm === "insertcellsdialog") {
    shiftWorksheetRowsOrCols(state, sheet, rect.minCol, colSpanCount, "col");
    return true;
  }
  if (norm === "insertcolumnsright") { shiftWorksheetRowsOrCols(state, sheet, rect.maxCol + 1, colSpanCount, "col"); return true; }
  if (norm === "deletecmdrow" || norm === "deletedialogforrow") { shiftWorksheetRowsOrCols(state, sheet, rect.minRow, -rowSpanCount, "row"); return true; }
  if (norm === "deletecmdcolumn" || norm === "deletedialogforcolumn") { shiftWorksheetRowsOrCols(state, sheet, rect.minCol, -colSpanCount, "col"); return true; }
  if (norm === "delete" || norm === "deletecmdlist") {
    openDeleteCellsOptionDialog(
      sheet,
      state.selectedCoord,
      (kind) => shiftWorksheetRowsOrCols(state, sheet, kind === "row" ? rect.minRow : rect.minCol, kind === "row" ? -rowSpanCount : -colSpanCount, kind),
      notifyEtDialogMutatedAndRefresh
    );
    return true;
  }
  return handleAutoFitOrSizeDialogCommand(state, sheet, rect, norm);
}

function isEtFillCommandToken(norm: string): boolean {
  return (
    norm === "flashfill" ||
    norm === "smartfill" ||
    norm === "fillseries" ||
    norm === "series" ||
    norm === "acrosssheets" ||
    norm === "fillacrosssheets" ||
    norm === "filldown" ||
    norm === "fillright" ||
    norm === "fillup" ||
    norm === "fillleft"
  );
}

function handleEtAdvancedFillDispatch(state: EtSpreadsheetState, sheet: EtWorksheetData, rect: EtNormalizedRect, norm: string): boolean {
  if (isEtFillCommandToken(norm) && isEtRectLockedForActiveRole(sheet, rect)) {
    showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
    return true;
  }
  const en = isEnglishLocale();
  if (norm === "flashfill" || norm === "smartfill") {
    const count = executeFlashFillOnColumn(sheet, rect);
    const okMsg = en ? `Flash Fill completed (${count} rows filled)` : `快速填充已完成（自动提取填充 ${count} 行）`;
    const emptyMsg = en ? "Enter at least 1 example value in the adjacent column before Flash Fill" : "请先在相邻列输入至少 1 个示例值后再执行快速填充";
    showCommandExecutionToast(count > 0 ? okMsg : emptyMsg);
    return true;
  }
  if (norm === "fillseries" || norm === "series") {
    openEtFillSeriesDialog(sheet, rect, notifyEtDialogMutatedAndRefresh);
    return true;
  }
  if (norm === "acrosssheets" || norm === "fillacrosssheets") {
    const synced = executeFillAcrossWorksheets(state, rect);
    const okSync = en ? `Filled selection across ${synced} other worksheets` : `已将选区同步填充至其余 ${synced} 张工作表`;
    const noSync = en ? "No target worksheets available to sync" : "无可同步的目标工作表";
    showCommandExecutionToast(synced > 0 ? okSync : noSync);
    return true;
  }
  return executeEtDirectionalOrSequenceFill(sheet, rect, norm);
}

function handleCellAlignmentAndMergeCommand(
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  coords: string[],
  norm: string
): boolean {
  const firstStyle = sheet.styles[coords[0]] ?? {};
  const rect = getNormalizedSelectionRect(state);
  if (handleEtAdvancedFillDispatch(state, sheet, rect, norm)) return true;
  if (norm.includes("merge")) { executeEtGranularMergeCommand(state, sheet, norm); return true; }
  if (norm.includes("alignleft")) { mutateSelectedCellsStyle(sheet, coords, (styleItem) => { styleItem.align = "left"; }); return true; }
  if ((norm.includes("aligncenter") && !norm.includes("valign")) || norm === "columnscenter") { mutateSelectedCellsStyle(sheet, coords, (styleItem) => { styleItem.align = "center"; }); return true; }
  if (norm.includes("alignright")) { mutateSelectedCellsStyle(sheet, coords, (styleItem) => { styleItem.align = "right"; }); return true; }
  if (norm.includes("alignjustify")) { mutateSelectedCellsStyle(sheet, coords, (styleItem) => { styleItem.align = "justify"; }); return true; }
  if (norm.includes("aligndistributed")) { mutateSelectedCellsStyle(sheet, coords, (styleItem) => { styleItem.align = "distribute"; }); return true; }
  if (norm.includes("valigntop")) { mutateSelectedCellsStyle(sheet, coords, (styleItem) => { styleItem.vAlign = "top"; }); return true; }
  if (norm.includes("valigncenter")) { mutateSelectedCellsStyle(sheet, coords, (styleItem) => { styleItem.vAlign = "middle"; }); return true; }
  if (norm.includes("valignbottom")) { mutateSelectedCellsStyle(sheet, coords, (styleItem) => { styleItem.vAlign = "bottom"; }); return true; }
  if (norm.includes("linewrap") || norm.includes("wraptext")) { mutateSelectedCellsStyle(sheet, coords, (styleItem) => { styleItem.isWrapText = !firstStyle.isWrapText; }); return true; }
  if (norm.includes("indent")) {
    const delta = norm.includes("decrease") ? -1 : 1;
    mutateSelectedCellsStyle(sheet, coords, (styleItem) => { styleItem.indentLevel = Math.max(0, (styleItem.indentLevel ?? 0) + delta); });
    return true;
  }
  return false;
}

function handleTypographyBorderAndAlignCommand(
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  coords: string[],
  norm: string,
  payloadValue?: string
): boolean {
  const rect = getNormalizedSelectionRect(state);
  if (applyFocusedFloatingObjectStyling(sheet, activeFocusedFloatingKind, norm, payloadValue)) return true;
  const firstStyle = sheet.styles[coords[0]] ?? {};
  if (norm.includes("fontname") && payloadValue) { mutateSelectedCellsStyle(sheet, coords, (styleItem) => { styleItem.fontFamily = payloadValue; }); return true; }
  if (norm === "fontsize" && payloadValue !== undefined) {
    const parsed = validateAndParseFontSizeInput(payloadValue, MAX_ET_FONT_SIZE_PT);
    if (!parsed.isValid) { showCommandExecutionToast(parsed.errorMessage); return true; }
    mutateSelectedCellsStyle(sheet, coords, (styleItem) => { styleItem.fontSizePt = parsed.ptValue; });
    return true;
  }
  if (norm.includes("growfont") || norm.includes("shrinkfont") || norm.includes("increasefontsize") || norm.includes("decreasefontsize")) {
    const firstPt = firstStyle.fontSizePt ?? DEFAULT_FONT_SIZE_PT;
    const isGrowing = norm.includes("grow") || norm.includes("increase");
    const nextPt = computeSteppedFontSizePt(firstPt, isGrowing, MAX_ET_FONT_SIZE_PT);
    mutateSelectedCellsStyle(sheet, coords, (styleItem) => { styleItem.fontSizePt = nextPt; });
    return true;
  }
  if (norm === "bold") { mutateSelectedCellsStyle(sheet, coords, (styleItem) => { styleItem.isBold = !firstStyle.isBold; }); return true; }
  if (norm === "italic") { mutateSelectedCellsStyle(sheet, coords, (styleItem) => { styleItem.isItalic = !firstStyle.isItalic; }); return true; }
  if (norm.startsWith("underline")) { mutateSelectedCellsStyle(sheet, coords, (styleItem) => { styleItem.isUnderline = !firstStyle.isUnderline; }); return true; }
  if (norm === "strikethrough") { mutateSelectedCellsStyle(sheet, coords, (styleItem) => { styleItem.isStrikeThrough = !firstStyle.isStrikeThrough; }); return true; }
  if (handleEtBorderPenOrApply(sheet, rect, norm, payloadValue)) return true;
  if (norm.includes("fontcolor") && isValidCssColorPayload(payloadValue)) { mutateSelectedCellsStyle(sheet, coords, (styleItem) => { styleItem.color = payloadValue; }); return true; }
  if ((norm.includes("shapefill") || norm.includes("graphicfill")) && activeFocusedFloatingKind && sheet.runtimeObjects?.floatingObjects.length) {
    const targetFloating = sheet.runtimeObjects.floatingObjects[sheet.runtimeObjects.floatingObjects.length - 1];
    targetFloating.payload = payloadValue ?? targetFloating.payload;
    return true;
  }
  if ((norm.includes("shading") || norm.includes("fill")) && isValidCssColorPayload(payloadValue)) {
    const bgVal = payloadValue === "transparent" || payloadValue === "none" ? undefined : payloadValue;
    mutateSelectedCellsStyle(sheet, coords, (styleItem) => { styleItem.bgColor = bgVal; });
    return true;
  }
  return handleCellAlignmentAndMergeCommand(state, sheet, coords, norm);
}

function applyThemeHeaderStyleToSheet(sheet: EtWorksheetData, themeId: string): void {
  const thmx = findOfficialThmxById(themeId);
  for (let j = 0; j < 8; j += 1) {
    const hCoord = buildCellCoordString(1, j);
    if (sheet.cells[hCoord]) {
      sheet.styles[hCoord] = {
        ...(sheet.styles[hCoord] ?? {}),
        bgColor: thmx.colors.accent1,
        color: thmx.colors.lt1,
        fontFamily: thmx.majorFont,
        isBold: true
      };
    }
  }
}

function executeConsolidateDispatch(
  state: EtSpreadsheetState,
  trimmedPayload: string,
  payloadHead: string,
  refresh: () => void
): void {
  if (trimmedPayload.startsWith("{")) {
    const parsed = JSON.parse(trimmedPayload) as { sourceRefs?: string[]; fnName?: string; useTopRow?: boolean; useLeftCol?: boolean; targetAnchorCoord?: string };
    consolidateSheetRanges(state, parsed.sourceRefs ?? [formatSelectionNameBoxDisplay(state)], parsed.fnName ?? "SUM", Boolean(parsed.useTopRow), Boolean(parsed.useLeftCol), parsed.targetAnchorCoord ?? state.selectedCoord);
  } else if (typeof document === "undefined") {
    consolidateSheetRanges(state, [formatSelectionNameBoxDisplay(state)], payloadHead || "SUM", false, false, state.selectedCoord);
  } else {
    openConsolidateDialog(state, refresh, payloadHead || "SUM");
  }
}

function handleEtFrontierAnalyticsCommand(
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  norm: string,
  payloadValue: string | undefined,
  refresh: () => void
): boolean {
  if (norm === "powerquery") {
    const rows = Object.entries(sheet.cells).slice(0, 50).map(([coord, val]) => ({ coord, val }));
    const cleaned = runPowerQueryPipeline(rows, [{ kind: "deduplicate", keyColumns: ["val"] }]);
    showCommandExecutionToast(`Power Query 数据清洗完成：保留 ${cleaned.length} 条去重记录`);
    refresh();
    return true;
  }
  if (norm === "asyncrecalc") {
    const coords = Object.keys(sheet.cells);
    void runChunkedAsyncFormulaRecalc(coords, (cellCoord) => sheet.cells[cellCoord] ?? "").then((res) => {
      showCommandExecutionToast(`分片异步重算完成：共 ${res.evaluatedCount} 单元格`);
      refresh();
    });
    return true;
  }
  if (norm === "slicerfloatingcard" || norm === "etinsertslicer") {
    if (typeof document !== "undefined") {
      const uniqueVals = Array.from(new Set(Object.values(sheet.cells).filter((cellVal) => cellVal && !cellVal.startsWith("=")))).slice(0, 8);
      mountEtSlicerFloatingCard(document.body, payloadValue || "类别", uniqueVals.length > 0 ? uniqueVals : ["全部"], (selected) => {
        showCommandExecutionToast(`切片器已筛选: ${selected.join(", ") || "全部"}`);
        refresh();
      });
    }
    return true;
  }
  if (norm === "pivotcalculatedfield" || norm === "insertcalculatedfield") {
    if (typeof document !== "undefined") {
      openEtPivotCalculatedFieldModal((spec) => {
        const val = evaluatePivotCalculatedField({ 营收: 1000, 利润: 250 }, spec.formula);
        sheet.cells[state.selectedCoord] = Number.isFinite(val) ? String(val) : spec.formula;
        refresh();
      });
    }
    return true;
  }
  return false;
}

function handleConsolidateOrWhatIfCommand(
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  rect: EtNormalizedRect,
  norm: string,
  payloadValue: string | undefined,
  refresh: () => void
): boolean {
  const payloadHead = (payloadValue ?? "").split("|")[0].trim().toLowerCase();
  const trimmedPayload = (payloadValue ?? "").trim();
  if (norm.includes("consolidate")) {
    executeConsolidateDispatch(state, trimmedPayload, payloadHead, refresh);
    return true;
  }
  if (handleEtFrontierAnalyticsCommand(state, sheet, norm, payloadValue, refresh)) return true;
  if (norm.includes("simudatatable") || norm === "datatable" || norm === "rdatatable" || payloadHead.includes("datatable")) {
    if (trimmedPayload.startsWith("{")) {
      const parsed = JSON.parse(trimmedPayload) as { range?: string; colInputCoord?: string; rowInputCoord?: string };
      const parts = (parsed.range ?? "").toUpperCase().split(":");
      const [p1, p2] = [parseCellCoordString(parts[0] ?? ""), parseCellCoordString(parts[1] ?? parts[0] ?? "")];
      const targetRect = p1 && p2 ? { minRow: Math.min(p1.row, p2.row), maxRow: Math.max(p1.row, p2.row), minCol: Math.min(p1.col, p2.col), maxCol: Math.max(p1.col, p2.col) } : rect;
      computeOneVarDataTable(state, sheet, targetRect, parsed.colInputCoord, parsed.rowInputCoord);
    } else if (typeof document === "undefined") computeOneVarDataTable(state, sheet, rect, "B2");
    else openDataTableDialog(state, sheet, refresh);
    return true;
  }
  if (norm.includes("what-if") || norm.includes("whatif") || norm.includes("scenariomanager")) {
    if (payloadHead.includes("goalseek")) { openGoalSeekDialog(sheet, state.selectedCoord, etCanvasBridge, refresh); return true; }
    if (payloadHead.includes("solver")) {
      openEtLinearSolverModal({
        onApplySolution: (res) => {
          sheet.cells[state.selectedCoord] = String(res.objectiveValue);
          res.variables.forEach((val, idx) => { sheet.cells[`${String.fromCharCode(65 + idx)}1`] = String(val); });
          refresh();
        }
      });
      return true;
    }
    if (trimmedPayload.startsWith("{")) applyScenarioToWorksheet(sheet, JSON.parse(trimmedPayload) as IEtWhatIfScenario);
    else if (typeof document === "undefined") { if (sheet.scenarios?.[0]) applyScenarioToWorksheet(sheet, sheet.scenarios[0]); }
    else openScenarioManagerDialog(state, sheet, refresh);
    return true;
  }
  return false;
}

function handleExtendedCoreDialogCommand(
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  coords: string[],
  norm: string,
  payloadValue: string | undefined,
  refresh: () => void
): boolean {
  const rect = getNormalizedSelectionRect(state);
  const selRangeStr = formatSelectionNameBoxDisplay(state);
  if (handleConsolidateOrWhatIfCommand(state, sheet, rect, norm, payloadValue, refresh)) {
    return true;
  }
  if (norm.includes("validation") || norm.includes("datavalidation")) {
    openDataValidationDialog(sheet, coords, refresh);
    return true;
  }
  if (norm.includes("goalseek")) {
    openGoalSeekDialog(sheet, state.selectedCoord, etCanvasBridge, refresh);
    return true;
  }
  if (norm.includes("namemanager") || norm.includes("definename") || norm.includes("createfromselection")) {
    openNameManagerDialog(state, selRangeStr, refresh);
    return true;
  }
  if (norm.includes("pagesetup") || norm.includes("printarea") || norm.includes("printtitle") || norm.includes("margins")) {
    openPageAndPrintSetupDialog(sheet, selRangeStr, refresh);
    return true;
  }
  if (norm.includes("texttocolumns") || norm.includes("splitcolumns")) {
    openAdvancedTextToColumnsWizardDialog(sheet, rect, refresh);
    return true;
  }
  return false;
}

function handleCommentSubCommandsInEt(
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  coords: string[],
  norm: string,
  refresh: () => void
): boolean {
  if (norm.includes("deletecomment") || norm.includes("resetcomment")) {
    if (sheet.comments) {
      for (const coord of coords) delete sheet.comments[coord];
    }
    return true;
  }
  if (norm.includes("previouscomment") || norm.includes("nextcomment")) {
    const commentCoords = Object.keys(sheet.comments ?? {});
    if (commentCoords.length > 0) {
      const curIdx = commentCoords.indexOf(state.selectedCoord);
      const step = norm.includes("previous") ? -1 : 1;
      const nextCoord = commentCoords[(curIdx + step + commentCoords.length) % commentCoords.length];
      state.selectedCoord = nextCoord;
      state.selectionAnchorCoord = nextCoord;
      state.selectionEndCoord = nextCoord;
    }
    return true;
  }
  if (norm.includes("showcomment")) return true;
  if (norm === "rcomment" || norm.includes("insertcomment") || norm.includes("editcomment") || norm === "newcomment" || norm === "comment") {
    openCellCommentOrHyperlinkDialog(sheet, state.selectedCoord, "comment", refresh);
    return true;
  }
  return false;
}

function handleDataFormulaAndDialogCommand(
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  coords: string[],
  norm: string,
  payloadValue?: string
): boolean {
  const refresh = notifyEtDialogMutatedAndRefresh;
  const rect = getNormalizedSelectionRect(state);

  if (handleFormulaTraceAndEvalCommands(state, sheet, norm, buildAllSheetsCellMap(state))) return true;
  if (norm.includes("formatcells")) { openFormatCellsDialog(sheet, coords, refresh); return true; }
  if (handleExtendedCoreDialogCommand(state, sheet, coords, norm, payloadValue, refresh)) return true;
  if (handleCommentSubCommandsInEt(state, sheet, coords, norm, refresh)) return true;
  if (norm === "removehyperlink" || norm === "deletehyperlink") {
    if (sheet.hyperlinks) {
      for (const coord of coords) delete sheet.hyperlinks[coord];
    }
    return true;
  }
  if (norm.includes("hyperlink")) { openCellCommentOrHyperlinkDialog(sheet, state.selectedCoord, "hyperlink", refresh); return true; }
  if (norm.includes("removeduplicates") || norm.includes("clearduplicates") || norm.includes("duplicatemgr")) {
    executeRemoveDuplicatesInRange(sheet, rect);
    return true;
  }
  if (norm.includes("insertfunction") || norm.includes("formulaassistant") || norm.includes("functioninformulastab")) {
    openOfficialEtFunctionWizard(state, (targetCoord, expr) => {
      etBeforeMutateCallback?.();
      sheet.cells[targetCoord] = expr;
      if (sheet.externalFormulaCache) delete sheet.externalFormulaCache[targetCoord];
      refresh();
    });
    return true;
  }
  if (norm.includes("autosum") || norm.startsWith("fastcalc")) {
    const isSpecificStat = norm.includes("average") || norm.includes("max") || norm.includes("min") || norm.includes("count");
    if (!isSpecificStat) {
      applyBatchAutoSumOnSelection(sheet, state);
      return true;
    }
    const pos = parseCellCoordString(state.selectedCoord) ?? { row: 6, col: 1 };
    const fnKey = norm.includes("average") ? "AVERAGE" : norm.includes("max") ? "MAX" : norm.includes("min") ? "MIN" : "COUNT";
    sheet.cells[state.selectedCoord] = `=${fnKey}(${buildCellCoordString(2, pos.col)}:${buildCellCoordString(Math.max(2, pos.row - 1), pos.col)})`;
    if (sheet.externalFormulaCache) delete sheet.externalFormulaCache[state.selectedCoord];
    return true;
  }
  if (norm === "applyofficialthmxtheme" && payloadValue) { applyThemeHeaderStyleToSheet(sheet, payloadValue); return true; }
  return false;
}

function sortSelectedColumnRange(state: EtSpreadsheetState, sheet: EtWorksheetData, norm: string): void {
  const rect = getNormalizedSelectionRect(state);
  if (norm === "customsort" || norm === "sortdialog") {
    openCustomMultiSortDialog(sheet, rect, (keys) => {
      etBeforeMutateCallback?.();
      const sortedOk = sortWorksheetRowsByMultiKeys(sheet, rect, keys, (coord) => evaluateCellDisplayValue(coord, sheet.cells, state));
      if (!sortedOk) showCommandExecutionToast(t("et.dialogs.mergedSortErrorToast"));
      else recomputeSheetFilterHiddenRowsAndSync(state, sheet, false);
      notifyEtDialogMutatedAndRefresh();
    });
    return;
  }
  const ok = sortWorksheetRowsPreserveRecords(sheet, rect, norm, (coord) => evaluateCellDisplayValue(coord, sheet.cells, state));
  if (!ok) {
    showCommandExecutionToast(t("et.dialogs.mergedSortErrorToast"));
    return;
  }
  recomputeSheetFilterHiddenRowsAndSync(state, sheet, false);
}

function insertPictureLayerIntoEtSheet(state: EtSpreadsheetState, sheet: EtWorksheetData, dataUrl: string, title?: string): void {
  const runtime = ensureWorksheetRuntimeObjects(sheet);
  const offset = (runtime.floatingObjects.length % 5) * 24;
  runtime.floatingObjects.push({
    id: `et_pic_${Date.now()}`,
    kind: "picture",
    title: title ?? (isEnglishLocale() ? "Picture" : "图片"),
    anchorCoord: state.selectedCoord,
    imageUrl: dataUrl,
    leftPx: 140 + offset,
    topPx: 96 + offset,
    widthPx: 220,
    heightPx: 148
  });
  activeFocusedFloatingKind = "picture";
  etContextCallback?.(["CT_PictureTool"]);
  notifyEtDialogMutatedAndRefresh();
}

function triggerEtLocalPictureUpload(state: EtSpreadsheetState, sheet: EtWorksheetData, payloadValue?: string): void {
  if (payloadValue && payloadValue.startsWith("data:image/")) {
    insertPictureLayerIntoEtSheet(state, sheet, payloadValue);
    return;
  }
  if (typeof document === "undefined") return;
  const input = Object.assign(document.createElement("input"), { type: "file", accept: "image/*" });
  input.addEventListener("change", () => {
    const file = input.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.addEventListener("load", () => {
      if (typeof reader.result === "string" && reader.result.startsWith("data:image/")) {
        etBeforeMutateCallback?.();
        insertPictureLayerIntoEtSheet(state, sheet, reader.result, file.name || (isEnglishLocale() ? "Picture" : "图片"));
      }
    });
    reader.readAsDataURL(file);
  });
  input.click();
}

function appendPivotSummarySheet(state: EtSpreadsheetState, sourceSheetName: string): void {
  if (state.isBookProtected) {
    showCommandExecutionToast(getWorkbookProtectedErrorMessage());
    return;
  }
  const en = isEnglishLocale();
  const srcSheet = state.sheets.find((sh) => sh.sheetName === sourceSheetName) ?? state.sheets[0];
  const dynamicRange = srcSheet ? detectDynamicPivotSourceRange(state, srcSheet) : "A1:B2";
  const initialFields = pickInitialPivotHeaderFields(srcSheet, dynamicRange, buildAllSheetsCellMap(state), state.definedNames);
  const pivotSheet: EtWorksheetData = {
    sheetName: allocateNextWorksheetName(state, "et.pivot.sheetName"),
    cells: {},
    styles: {},
    merges: {},
    colWidths: { 0: 140, 1: 140 }
  };
  const pivotEntry: IEtRuntimePivotEntry = {
    id: `pt_${Date.now()}`,
    name: en ? `PivotTable${state.sheets.length}` : `数据透视表${state.sheets.length}`,
    sourceSheetName,
    sourceRange: dynamicRange,
    targetRange: "",
    rowField: initialFields.rowField || (en ? "Region" : "区域"),
    valueField: initialFields.valueField || (en ? "Sales" : "销售额"),
    summaryType: "SUM"
  };
  pivotEntry.targetRange = materializePivotTableIntoSheet(state, pivotSheet, pivotEntry, "A1");
  ensureWorksheetRuntimeObjects(pivotSheet).pivotTables.push(pivotEntry);
  state.sheets.push(pivotSheet);
  state.activeSheetIndex = state.sheets.length - 1;
  state.selectedCoord = "A1";
  state.selectionEndCoord = "A1";
  isPivotTaskPaneOpen = true;
  etContextCallback?.(["CT_PivotTableOptions", "CT_PivotTableDesign"]);
}

function findFirstNonEmptyRowInSheet(sheet: EtWorksheetData): number {
  let minRow = Number.POSITIVE_INFINITY;
  for (const [coord, val] of Object.entries(sheet.cells)) {
    if (!val || val.trim() === "") continue;
    const pos = parseCellCoordString(coord);
    if (pos && pos.row >= 1 && pos.row < minRow) minRow = pos.row;
  }
  return Number.isFinite(minRow) ? minRow : 1;
}

function applySingleAxisFreezeSync(
  sheet: EtWorksheetData,
  pos: { row: number; col: number },
  norm: string,
  payloadHead: string
): boolean {
  if (norm.includes("freezetoprow") || payloadHead.includes("toprow")) {
    currentEtFreezeMode = "topRow";
    etCanvasBridge.freezeEngine.setFreeze(1, 0);
    return true;
  }
  if (norm.includes("freezefirstcol") || payloadHead.includes("firstcol")) {
    currentEtFreezeMode = "firstCol";
    etCanvasBridge.freezeEngine.setFreeze(0, 1);
    return true;
  }
  if (norm.includes("freezehead") || payloadHead.includes("freezehead")) {
    currentEtFreezeMode = "topRow";
    etCanvasBridge.freezeEngine.setFreeze(findFirstNonEmptyRowInSheet(sheet), 0);
    return true;
  }
  if ((norm.includes("freezerow") && !norm.includes("toprow")) || (payloadHead.includes("freezerow") && !payloadHead.includes("toprow"))) {
    currentEtFreezeMode = "topRow";
    etCanvasBridge.freezeEngine.setFreeze(pos.row <= 1 && pos.col <= 0 ? 1 : Math.max(1, pos.row), 0);
    return true;
  }
  if (((norm.includes("freezecolumn") || norm.includes("freezecol")) && !norm.includes("firstcol")) || ((payloadHead.includes("freezecolumn") || payloadHead.includes("freezecol")) && !payloadHead.includes("firstcol"))) {
    currentEtFreezeMode = "firstCol";
    etCanvasBridge.freezeEngine.setFreeze(0, Math.max(1, pos.col + 1));
    return true;
  }
  return false;
}

function applyFreezeModeSync(state: EtSpreadsheetState, sheet: EtWorksheetData, norm: string, payloadValue?: string): boolean {
  const payloadHead = (payloadValue ?? "").split("|")[0].trim().toLowerCase();
  if (norm.includes("unfreeze") || payloadHead.includes("unfreeze")) {
    currentEtFreezeMode = "none";
    etCanvasBridge.freezeEngine.setFreeze(0, 0);
    return true;
  }
  const pos = parseCellCoordString(state.selectedCoord) ?? { row: 2, col: 1 };
  if (applySingleAxisFreezeSync(sheet, pos, norm, payloadHead)) return true;
  if (norm.includes("freezeboth") || norm.includes("freezepanes") || norm === "rfreeze" || norm === "rfreezeplus" || norm.startsWith("rfreezeoptions") || norm === "freezeoptions") {
    const activeFreeze = currentEtFreezeMode !== "none" ? currentEtFreezeMode : (sheet.freezeMode ?? "none");
    if (!payloadHead && activeFreeze !== "none") {
      currentEtFreezeMode = "none";
      etCanvasBridge.freezeEngine.setFreeze(0, 0);
      return true;
    }
    const isTopLeftA1 = pos.row <= 1 && pos.col <= 0;
    const [fRows, fCols] = [isTopLeftA1 ? 1 : Math.max(0, pos.row - 1), isTopLeftA1 ? 1 : Math.max(0, pos.col)];
    currentEtFreezeMode = fRows > 0 && fCols > 0 ? "both" : fRows > 0 ? "topRow" : "firstCol";
    etCanvasBridge.freezeEngine.setFreeze(fRows, fCols);
    return true;
  }
  return false;
}

function handleConditionalFormatCommand(
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  norm: string,
  payloadValue?: string
): boolean {
  if (
    !norm.startsWith("cf") &&
    !norm.includes("conditional") &&
    !norm.includes("databar") &&
    !norm.includes("colorscale") &&
    !norm.includes("iconset") &&
    !norm.includes("repeatitems")
  ) {
    return false;
  }
  const rangeStr = formatSelectionNameBoxDisplay(state);
  const runtime = ensureWorksheetRuntimeObjects(sheet);
  const combined = `${norm} ${(payloadValue ?? "").toLowerCase()}`;
  if (combined.includes("clear")) {
    runtime.conditionalRules.length = 0;
    return true;
  }
  if (combined.includes("databar")) {
    runtime.conditionalRules.push({ id: `cf_${Date.now()}`, range: rangeStr, mode: "dataBar", barColor: "#3b82f6" });
    return true;
  }
  if (combined.includes("colorscale")) {
    runtime.conditionalRules.push({ id: `cf_${Date.now()}`, range: rangeStr, mode: "colorScale" });
    return true;
  }
  if (combined.includes("iconset") || combined.includes("traffic")) {
    runtime.conditionalRules.push({ id: `cf_${Date.now()}`, range: rangeStr, mode: "trafficLights" });
    return true;
  }
  if (combined.includes("repeatitems") || combined.includes("duplicate")) {
    runtime.conditionalRules.push({ id: `cf_${Date.now()}`, range: rangeStr, mode: "duplicate" });
    return true;
  }
  openConditionalFormatManagerDialog(sheet, rangeStr, notifyEtDialogMutatedAndRefresh);
  return true;
}

function isPivotInsertCommand(norm: string): boolean {
  if (!norm.includes("pivottable")) return false;
  const nonInsertTokens = ["name", "style", "subtotal", "grandtotal", "showfieldlist", "banded", "layout", "option"];
  return !nonInsertTokens.some((tok) => norm.includes(tok));
}

function syncStateViewPrefsToModule(state: EtSpreadsheetState, sheet: EtWorksheetData): void {
  const prefs = state.viewPrefs ?? {
    showGridlines: isShowingGridlines,
    showFormulaBar: isShowingFormulaBar,
    showHeadings: isShowingHeadings,
    readingSpotlight: isReadingSpotlight,
    zoomPercent: etZoomPercent,
    showRawFormulas: isShowingRawFormulas,
    eyeCareGreen: isEtEyeCareGreen
  };
  state.viewPrefs = prefs;
  isShowingGridlines = prefs.showGridlines;
  isShowingFormulaBar = prefs.showFormulaBar;
  isShowingHeadings = prefs.showHeadings;
  isReadingSpotlight = prefs.readingSpotlight;
  etZoomPercent = prefs.zoomPercent;
  isShowingRawFormulas = prefs.showRawFormulas;
  isEtEyeCareGreen = prefs.eyeCareGreen;

  if (isEtCustomFilterOnlyRole() && sheet.isAutoFilterEnabled === undefined) {
    sheet.isAutoFilterEnabled = true;
  }
  isAutoFilterEnabled = Boolean(sheet.isAutoFilterEnabled);
  for (const colKey of Object.keys(hiddenFilterValuesByCol)) delete hiddenFilterValuesByCol[Number(colKey)];
  for (const [cStr, arr] of Object.entries(sheet.autoFilterHiddenByCol ?? {})) {
    hiddenFilterValuesByCol[Number(cStr)] = new Set(arr);
  }
  currentEtFreezeMode = sheet.freezeMode ?? "none";
  const fRows = sheet.frozenRows ?? (currentEtFreezeMode === "topRow" || currentEtFreezeMode === "both" ? 1 : 0);
  const fCols = sheet.frozenCols ?? (currentEtFreezeMode === "firstCol" || currentEtFreezeMode === "both" ? 1 : 0);
  etCanvasBridge.freezeEngine.setFreeze(fRows, fCols);
  isEtChartVisible = Boolean(sheet.isChartVisible);
  currentEtChartKind = sheet.chartConfig?.kind ?? sheet.chartKind ?? "column";
}

function flushModuleViewPrefsToState(state: EtSpreadsheetState, sheet: EtWorksheetData): void {
  state.viewPrefs = {
    showGridlines: isShowingGridlines,
    showFormulaBar: isShowingFormulaBar,
    showHeadings: isShowingHeadings,
    readingSpotlight: isReadingSpotlight,
    zoomPercent: etZoomPercent,
    showRawFormulas: isShowingRawFormulas,
    eyeCareGreen: isEtEyeCareGreen
  };
  sheet.isAutoFilterEnabled = isAutoFilterEnabled;
  const serializedFilter: Record<number, string[]> = {};
  for (const [cStr, setObj] of Object.entries(hiddenFilterValuesByCol)) {
    if (setObj.size > 0) serializedFilter[Number(cStr)] = Array.from(setObj);
  }
  sheet.autoFilterHiddenByCol = Object.keys(serializedFilter).length > 0 ? serializedFilter : undefined;
  sheet.isChartVisible = isEtChartVisible;
  sheet.chartKind = currentEtChartKind;
}

function handleRuntimeContextAndViewCommands(
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  norm: string,
  payloadValue?: string
): boolean {
  if (norm === "viewformulabar" || norm === "formulabar") { isShowingFormulaBar = !isShowingFormulaBar; flushModuleViewPrefsToState(state, sheet); return true; }
  if (norm === "viewheadings" || norm === "headings") { isShowingHeadings = !isShowingHeadings; flushModuleViewPrefsToState(state, sheet); return true; }
  if (norm === "readinglayout" || norm === "readinglayoutandcolor" || norm === "spotlight" || norm === "eyeprotectionhighlight") {
    isReadingSpotlight = !isReadingSpotlight;
    flushModuleViewPrefsToState(state, sheet);
    return true;
  }
  if (norm === "zoomdialog" || norm === "zoom") {
    const parsedNum = payloadValue ? Number(payloadValue) : Number.NaN;
    if (!Number.isNaN(parsedNum) && parsedNum > 0) setEtZoomPercent(state, parsedNum);
    else openEtZoomDialog(state);
    return true;
  }
  if (norm === "zoomfixed100" || norm === "zoom100") { setEtZoomPercent(state, 100); return true; }
  if (norm === "zoomin") { setEtZoomPercent(state, etZoomPercent + 10); return true; }
  if (norm === "zoomout") { setEtZoomPercent(state, etZoomPercent - 10); return true; }
  if (norm === "converttocolumn" || norm === "converttowinloss" || norm === "converttoline") {
    const spark = sheet.runtimeObjects?.sparklines[state.selectedCoord];
    if (spark) spark.kind = norm === "converttocolumn" ? "column" : norm === "converttowinloss" ? "win_loss" : "line";
    return true;
  }
  return handleLayoutDataAndTableBusSync(state, sheet, getNormalizedSelectionRect(state), norm, payloadValue);
}

function handleFilterSortAndFreezeCommand(
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  norm: string,
  payloadValue?: string
): boolean {
  if ((norm === "rshowall" || norm === "clearfilter" || norm.includes("autofilter") || norm.includes("sort")) && sheet.isProtected) {
    showCommandExecutionToast(t("et.sheets.protectedCannotModifyToast", { sheetName: sheet.sheetName }));
    return true;
  }
  if (norm === "rshowall" || norm === "clearfilter") {
    for (const colKey of Object.keys(hiddenFilterValuesByCol)) delete hiddenFilterValuesByCol[Number(colKey)];
    sheet.autoFilterCustomByCol = undefined;
    sheet.filterHiddenRows = {};
    flushModuleViewPrefsToState(state, sheet);
    if (isEtCustomFilterSessionIsolated()) etLocalFilterChangeCallback?.();
    return true;
  }
  if (norm.includes("autofilter") || norm === "filter") {
    isAutoFilterEnabled = !isAutoFilterEnabled;
    if (!isAutoFilterEnabled) {
      for (const colKey of Object.keys(hiddenFilterValuesByCol)) delete hiddenFilterValuesByCol[Number(colKey)];
      sheet.autoFilterCustomByCol = undefined;
      sheet.autoFilterRef = undefined;
      sheet.filterHiddenRows = {};
    } else {
      sheet.autoFilterRef = inferAutoFilterRefFromSelection(sheet, getNormalizedSelectionRect(state));
    }
    flushModuleViewPrefsToState(state, sheet);
    if (isEtCustomFilterSessionIsolated()) etLocalFilterChangeCallback?.();
    return true;
  }
  if (norm.includes("sort")) { sortSelectedColumnRange(state, sheet, norm); return true; }
  if (applyFreezeModeSync(state, sheet, norm, payloadValue)) {
    sheet.freezeMode = currentEtFreezeMode;
    const fState = etCanvasBridge.freezeEngine.getFreeze();
    sheet.frozenRows = fState.freezeRows;
    sheet.frozenCols = fState.freezeCols;
    return true;
  }
  return false;
}

const ET_CHART_KINDS_RING: readonly EtChartKind[] = ["column", "bar", "line", "pie", "scatter"];
const ET_CHART_THEMES_RING = ["Style1", "Style2", "Style3", "Style4", "Style5"];

function resolveEtChartKindToken(token: string): EtChartKind {
  const lower = token.toLowerCase();
  if (lower.includes("bar")) return "bar";
  if (lower.includes("scatter") || lower.includes("xy")) return "scatter";
  if (lower.includes("line")) return "line";
  if (lower.includes("pie")) return "pie";
  return "column";
}

function escapeEtDialogAttrHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function openChartDataSourceDialog(sheet: EtWorksheetData, defaultRange: string, onApplied: () => void): void {
  const en = isEnglishLocale();
  const curRange = escapeEtDialogAttrHtml(sheet.chartConfig?.dataRange ?? defaultRange);
  const body = `<div style="display:flex;flex-direction:column;gap:10px;font-size:12px;">
    <label>${en ? "Chart data range:" : "图表数据区域："}</label>
    <input id="et-chart-src-input" type="text" value="${curRange}" style="padding:5px 8px;border:1px solid #cbd5e1;border-radius:4px;"/>
    <div style="display:flex;justify-content:flex-end;"><button id="et-chart-src-ok" type="button" class="shell-action-pill active">${t("et.common.ok")}</button></div>
  </div>`;
  showNativeDialogModal(en ? "Select Data Source" : "选择图表数据源", body);
  const okBtn = document.getElementById("et-chart-src-ok");
  okBtn?.addEventListener("click", () => {
    const val = (document.getElementById("et-chart-src-input") as HTMLInputElement | null)?.value.trim();
    if (val) {
      sheet.chartConfig = { ...(sheet.chartConfig ?? { kind: currentEtChartKind }), dataRange: val };
    }
    okBtn.closest(".wo-modal-backdrop")?.remove();
    onApplied();
  });
}

function applyChartElementLayoutOrStyleCmd(
  sheet: EtWorksheetData,
  norm: string,
  head: string,
  headLower: string
): boolean {
  if (norm === "addchartelements") {
    const cfg = (sheet.chartConfig ??= { kind: currentEtChartKind });
    if (headLower.includes("legend")) cfg.showLegend = !cfg.showLegend;
    else if (headLower.includes("title")) cfg.title = head.includes(":") ? head.split(":").slice(1).join(":").trim() : (cfg.title ? undefined : `${sheet.sheetName} (${cfg.kind.toUpperCase()})`);
    else cfg.showDataLabels = !cfg.showDataLabels;
    return true;
  }
  if (norm === "chartquicklayout") {
    const cfg = (sheet.chartConfig ??= { kind: currentEtChartKind });
    const layoutIdx = Number.parseInt(headLower.replace(/\D+/g, ""), 10) || 2;
    cfg.showDataLabels = layoutIdx % 2 === 0 || layoutIdx >= 3;
    cfg.showLegend = layoutIdx !== 4;
    return true;
  }
  if (norm === "changechartstyles" || norm === "onlinechart" || norm.includes("resettofitstyle")) {
    const cfg = (sheet.chartConfig ??= { kind: currentEtChartKind });
    cfg.styleTheme = norm.includes("resettofitstyle") ? "Default" : (head || ET_CHART_THEMES_RING[(ET_CHART_THEMES_RING.indexOf(cfg.styleTheme ?? "Style1") + 1) % ET_CHART_THEMES_RING.length]);
    return true;
  }
  return false;
}

function handleChartToolsInteractiveCommand(
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  norm: string,
  payloadValue?: string
): boolean {
  const head = (payloadValue ?? "").split("|")[0].trim();
  if (applyChartElementLayoutOrStyleCmd(sheet, norm, head, head.toLowerCase())) return true;
  if (norm.includes("changecharttype")) {
    const cfg = (sheet.chartConfig ??= { kind: currentEtChartKind });
    const nextKind = head ? resolveEtChartKindToken(head) : ET_CHART_KINDS_RING[(ET_CHART_KINDS_RING.indexOf(cfg.kind) + 1) % ET_CHART_KINDS_RING.length];
    cfg.kind = nextKind;
    currentEtChartKind = nextKind;
    isEtChartVisible = true;
    flushModuleViewPrefsToState(state, sheet);
    return true;
  }
  if (norm === "switchrowcol") {
    const cfg = (sheet.chartConfig ??= { kind: currentEtChartKind });
    cfg.rowColSwitched = !cfg.rowColSwitched;
    return true;
  }
  if (norm === "editdatasource") {
    const cfg = (sheet.chartConfig ??= { kind: currentEtChartKind });
    if (head) cfg.dataRange = head;
    else if (typeof document === "undefined") cfg.dataRange = formatSelectionNameBoxDisplay(state);
    else openChartDataSourceDialog(sheet, formatSelectionNameBoxDisplay(state), notifyEtDialogMutatedAndRefresh);
    return true;
  }
  return false;
}

function insertWorksheetFloatingChart(
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  coords: string[],
  norm: string,
  payloadValue?: string
): boolean {
  if (!norm.includes("chart") || coords.length < 1 || norm.includes("element") || norm.includes("layout") || norm.includes("style") || norm.includes("movechart")) {
    return false;
  }
  currentEtChartKind = resolveEtChartKindToken(`${norm} ${payloadValue ?? ""}`);
  isEtChartVisible = true;
  sheet.chartConfig = {
    ...(sheet.chartConfig ?? { kind: currentEtChartKind }),
    kind: currentEtChartKind,
    dataRange: coords.length > 1 ? formatSelectionNameBoxDisplay(state) : sheet.chartConfig?.dataRange
  };
  flushModuleViewPrefsToState(state, sheet);
  activeFocusedFloatingKind = "chart";
  etContextCallback?.(["CT_ChartTools"]);
  return true;
}

function handleViewChartAndFilterCommand(
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  coords: string[],
  norm: string,
  payloadValue?: string
): boolean {
  syncStateViewPrefsToModule(state, sheet);
  if (handleRuntimeContextAndViewCommands(state, sheet, norm, payloadValue)) return true;
  if (handleFilterSortAndFreezeCommand(state, sheet, norm, payloadValue)) return true;
  if (norm.includes("gridline")) { isShowingGridlines = !isShowingGridlines; flushModuleViewPrefsToState(state, sheet); return true; }
  if (norm.includes("showformulas")) { isShowingRawFormulas = !isShowingRawFormulas; flushModuleViewPrefsToState(state, sheet); return true; }
  if (norm.includes("protecteyes")) { isEtEyeCareGreen = !isEtEyeCareGreen; flushModuleViewPrefsToState(state, sheet); return true; }
  if (norm.includes("navigationpane") || norm === "etnavpane") {
    setEtNavPaneOpen(!isEtNavPaneOpen());
    return true;
  }
  if (sheet.isProtected) return false;
  if (handleConditionalFormatCommand(state, sheet, norm, payloadValue)) return true;
  if (norm === "ptshowfieldlist" || norm === "ptshowfieldlistpopup" || norm === "pivottableshowfieldlist") {
    isPivotTaskPaneOpen = !isPivotTaskPaneOpen;
    return true;
  }
  if (isPivotInsertCommand(norm)) { appendPivotSummarySheet(state, sheet.sheetName); return true; }
  if (handleChartToolsInteractiveCommand(state, sheet, norm, payloadValue)) { etLiveRefreshCallback?.(); return true; }
  return insertWorksheetFloatingChart(state, sheet, coords, norm, payloadValue);
}

function dispatchEditableEtCommand(
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  coords: string[],
  norm: string,
  payloadValue?: string
): boolean {
  if (norm === "insert_insertpicturefromfile" || norm === "insertpictureininserttab" || norm.includes("picturefromfile")) {
    triggerEtLocalPictureUpload(state, sheet, payloadValue);
    return true;
  }
  if (handleEtBusIslandBridgeCommands(state, sheet, coords, norm, payloadValue, (tabs) => etContextCallback?.(tabs), () => etLiveRefreshCallback?.())) {
    return true;
  }
  return (
    handleClipboardAndClearCommand(state, sheet, coords, norm) ||
    handleCellStructureAndSizingCommand(state, sheet, norm) ||
    applyNonDestructiveNumFmtCommand(sheet, coords, norm, payloadValue) ||
    handleTypographyBorderAndAlignCommand(state, sheet, coords, norm, payloadValue) ||
    handleDataFormulaAndDialogCommand(state, sheet, coords, norm, payloadValue)
  );
}

function collectProtectedAutoSumTargetCoords(sheet: EtWorksheetData, state: EtSpreadsheetState): string[] {
  const rect = getNormalizedSelectionRect(state);
  if (rect.minRow === rect.maxRow && rect.minCol === rect.maxCol) return [state.selectedCoord];
  if (rect.minRow === rect.maxRow) {
    const rowTargets: string[] = [];
    for (let j = rect.minCol; j <= rect.maxCol; j += 1) {
      if (!sheet.hiddenCols?.[j]) rowTargets.push(buildCellCoordString(rect.maxRow, j));
    }
    return rowTargets;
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

function isCommandAllowedOnUnlockedProtectedCells(
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  coords: readonly string[],
  norm: string
): boolean {
  if (norm === "copy" || norm === "rcopy" || norm === "sp_copy") return true;
  if (norm === "cut" || norm === "rcut" || norm === "pastespecial" || (norm.includes("paste") && norm !== "rnamepaste")) {
    return true;
  }
  if ((norm === "clearcontents" || norm === "clearvalue") && !hasLockedCellInCoords(sheet, coords)) {
    return true;
  }
  if (norm.includes("autosum") || norm.startsWith("fastcalc")) {
    const isSpecificStat = norm.includes("average") || norm.includes("max") || norm.includes("min") || norm.includes("count");
    const sumCoords = isSpecificStat ? [state.selectedCoord] : collectProtectedAutoSumTargetCoords(sheet, state);
    return sumCoords.length > 0 && !hasLockedCellInCoords(sheet, sumCoords);
  }
  if ((norm === "filldown" || norm === "fillright" || norm === "fillup" || norm === "fillleft") && !hasLockedCellInCoords(sheet, coords)) {
    return true;
  }
  if ((norm.includes("insertfunction") || norm.includes("formulaassistant") || norm.includes("functioninformulastab")) && !hasLockedCellInCoords(sheet, [state.selectedCoord])) {
    return true;
  }
  return false;
}

function dispatchUnlockedProtectedCommand(
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  coords: string[],
  norm: string,
  payloadValue?: string
): boolean {
  if (handleClipboardAndClearCommand(state, sheet, coords, norm)) return true;
  if (norm === "filldown" || norm === "fillright" || norm === "fillup" || norm === "fillleft") {
    return executeEtDirectionalOrSequenceFill(sheet, getNormalizedSelectionRect(state), norm);
  }
  return handleDataFormulaAndDialogCommand(state, sheet, coords, norm, payloadValue);
}

function handleNavigationAndPrintCommand(
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  norm: string,
  payloadValue?: string
): boolean {
  const isSelectVisible =
    norm === "selectvisiblecells" ||
    ((norm === "gotospecial" || norm === "rbgotospecial") && payloadValue?.trim().toLowerCase() === "visible");
  if (isSelectVisible) {
    const count = selectVisibleCellsInSelection(state, sheet, getNormalizedSelectionRect(state));
    if (count === 0) {
      showCommandExecutionToast(isEnglishLocale() ? "No visible cells in selection" : "选区内无可见单元格");
    }
    etLiveRefreshCallback?.();
    return true;
  }
  if (norm === "goto" || norm === "rbgoto" || norm === "gotospecial" || norm === "rbgotospecial") {
    openEtGoToDialog(state, sheet, getNormalizedSelectionRect(state), buildAllSheetsCellMap(state), (startC, endC) => {
      state.selectedCoord = startC;
      state.selectionAnchorCoord = startC;
      state.selectionEndCoord = endC;
      etLiveRefreshCallback?.();
    });
    return true;
  }
  if (norm === "find" || norm === "sp_find" || norm === "m_find_select" || norm.includes("replace") || norm.includes("quicksearch")) {
    openEtFindBarAndFocus();
    return true;
  }
  return handleEtPrintAndPageSetupCommand(state, sheet, getNormalizedSelectionRect(state), norm, payloadValue, () => etLiveRefreshCallback?.());
}

function isEtPureBrowseCommandLocal(norm: string): boolean {
  return (
    norm === "selectvisiblecells" || norm === "goto" || norm === "rbgoto" || norm === "gotospecial" || norm === "rbgotospecial" ||
    norm === "find" || norm === "sp_find" || norm === "m_find_select" || norm.includes("quicksearch") ||
    norm === "copy" || norm === "rcopy" || norm === "sp_copy" ||
    norm === "viewformulabar" || norm === "formulabar" || norm === "viewheadings" || norm === "headings" ||
    norm.includes("gridline") || norm.includes("showformulas") || norm.includes("protecteyes") ||
    norm === "readinglayout" || norm === "readinglayoutandcolor" || norm === "spotlight" || norm === "eyeprotectionhighlight" ||
    norm.includes("zoom") || norm.includes("navigationpane") || norm === "etnavpane" ||
    norm.includes("previouscomment") || norm.includes("nextcomment") || norm.includes("showcomment")
  );
}

function isEtCommandBlockedByPolicyOrRole(
  sheet: EtWorksheetData,
  coords: readonly string[],
  cmdId: string,
  norm: string
): boolean {
  const isPureBrowse = isEtPureBrowseCommandLocal(norm);
  const cmdGate = checkActiveEditorCommandAllowed("et", cmdId, isPureBrowse);
  if (!cmdGate.allowed) {
    showCommandExecutionToast(cmdGate.toastMessage || t("docspace.editor.readOnlyBadge"));
    return true;
  }
  if (!isPureBrowse && isEtCellEditLockedBySessionRole()) {
    const roleMode = getActiveEditorGranularRole();
    const allowFilter = roleMode === "custom_filter_only" && isEtAllowedFilterCommand(cmdId);
    const allowComment = roleMode === "comment_only" && norm.includes("comment") && !norm.includes("clearall") && !norm.includes("deleteall");
    if (!allowFilter && !allowComment) {
      showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
      return true;
    }
  }
  if (!isPureBrowse && getActiveEditorGranularRole() === "fill_forms_only" && hasLockedCellInCoords(sheet, coords)) {
    showCommandExecutionToast(t("et.sheets.protectedCannotModifyToast", { sheetName: sheet.sheetName }));
    return true;
  }
  return false;
}

export function applyCommandToEtSpreadsheet(
  state: EtSpreadsheetState,
  cmdId: string,
  payloadValue?: string,
  labelText = "",
  activeRibbonTabId?: string
): boolean {
  bumpEtRenderRevision();
  if (typeof document !== "undefined") closeEtFormulaPopupsAndSession(true);
  const sheet = getActiveWorksheet(state);
  const coords = listSelectedCoords(state, true);
  const norm = cmdId.toLowerCase();
  if (isEtCommandBlockedByPolicyOrRole(sheet, coords, cmdId, norm)) return false;
  if (handleNavigationAndPrintCommand(state, sheet, norm, payloadValue)) return true;
  if (handleSheetTabManagementCommand(state, sheet, norm, payloadValue)) return true;
  if (norm.includes("lockcell")) {
    if (sheet.isProtected || isEtStructureOrResizeLockedBySessionRole()) {
      showCommandExecutionToast(t("et.sheets.protectedCannotModifyToast", { sheetName: sheet.sheetName }));
      return false;
    }
    const nextLocked = sheet.styles[state.selectedCoord]?.isLocked === false;
    mutateSelectedCellsStyle(sheet, coords, (draft) => { draft.isLocked = nextLocked; });
    return true;
  }
  if (handleViewChartAndFilterCommand(state, sheet, coords, norm, payloadValue)) return true;
  if (sheet.isProtected && !norm.includes("protect") && !norm.includes("permission")) {
    if (isCommandAllowedOnUnlockedProtectedCells(state, sheet, coords, norm)) {
      return dispatchUnlockedProtectedCommand(state, sheet, coords, norm, payloadValue);
    }
    showCommandExecutionToast(t("et.sheets.protectedCannotModifyToast", { sheetName: sheet.sheetName }));
    return false;
  }
  if (dispatchEditableEtCommand(state, sheet, coords, norm, payloadValue)) {
    recordEtRepeatableAction(cmdId, payloadValue);
    return true;
  }
  const busOutcome = dispatchThroughEtUnifiedBus(state, sheet, coords, cmdId, payloadValue, activeRibbonTabId);
  if (busOutcome.handled) {
    if (busOutcome.raisedContextualTabs) etContextCallback?.(busOutcome.raisedContextualTabs);
    return true;
  }
  showCommandExecutionToast(t("et.commands.commandReadyToast", { command: labelText || cmdId }));
  return false;
}

export function formatCellRawForEditorEcho(sheet: EtWorksheetData, coord: string): string {
  const raw = sheet.cells[coord] ?? "";
  if (!raw || raw.startsWith("=") || raw.startsWith("'")) return raw;
  const st = sheet.styles?.[coord];
  const trimmed = raw.trim();
  if (!st || !isSafeLosslessNumericLiteral(trimmed)) return raw;
  const numVal = Number(trimmed);
  if (st.numFmt === "date") return excelSerial1900ToIsoDate(numVal);
  if (st.numFmt === "time") return formatExcelSerialAsIsoTime(numVal);
  if (st.numFmt === "datetime") return formatExcelSerialAsIsoDateTime(numVal, true);
  if (st.numFmt === "percent") return `${Number((numVal * 100).toPrecision(15))}%`;
  return raw;
}

function attachEditorF4AndAltEnterShortcuts(
  editorEl: HTMLInputElement | HTMLTextAreaElement,
  mirrorEl?: HTMLInputElement | null,
  onEnableWrap?: () => void,
  onMutateText?: () => void
): void {
  const hostEl: HTMLElement = editorEl;
  hostEl.addEventListener("keydown", (ev: KeyboardEvent) => {
    if (ev.key === "F4" && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
      if (!editorEl.value.startsWith("=")) return;
      ev.preventDefault();
      const cycled = cycleFormulaReferenceLockWithSelection(
        editorEl.value,
        editorEl.selectionStart ?? undefined,
        editorEl.selectionEnd ?? undefined
      );
      editorEl.value = cycled.text;
      editorEl.setSelectionRange(cycled.selectionStart, cycled.selectionEnd);
      if (mirrorEl) mirrorEl.value = cycled.text;
      onMutateText?.();
      return;
    }
    if (ev.key === "Enter" && ev.altKey && onEnableWrap) {
      ev.preventDefault();
      ev.stopPropagation();
      const pos = editorEl.selectionStart ?? editorEl.value.length;
      editorEl.value = `${editorEl.value.slice(0, pos)}\n${editorEl.value.slice(editorEl.selectionEnd ?? pos)}`;
      editorEl.selectionStart = pos + 1;
      editorEl.selectionEnd = pos + 1;
      if (mirrorEl) mirrorEl.value = editorEl.value;
      onMutateText?.();
      onEnableWrap();
    }
  });
}

interface FormulaBarEditController {
  resetOnFocus: () => void;
  markDirty: () => void;
  markSettled: () => void;
  getEditingCoord: () => string;
}

function createFormulaBarEditController(
  formulaInput: HTMLInputElement,
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  onCommitFormula: (coord: string, val: string) => void
): FormulaBarEditController {
  let editingCoord = state.selectedCoord;
  let baselineText = formatCellRawForEditorEcho(sheet, editingCoord);
  let isFormulaDirty = false;
  let isFormulaSettled = false;

  const flushFormulaSync = (): boolean => {
    if (isFormulaSettled || (!isFormulaDirty && formulaInput.value === baselineText)) return false;
    isFormulaSettled = true;
    isFormulaDirty = false;
    closeEtFormulaPopupsAndSession(true);
    onCommitFormula(editingCoord, formulaInput.value);
    return true;
  };
  return {
    resetOnFocus: () => {
      editingCoord = state.selectedCoord;
      baselineText = formatCellRawForEditorEcho(sheet, editingCoord);
      isFormulaDirty = false;
      isFormulaSettled = false;
      activeFormulaBarFlushHandler = flushFormulaSync;
    },
    markDirty: () => {
      isFormulaDirty = true;
      isFormulaSettled = false;
      activeFormulaBarFlushHandler = flushFormulaSync;
    },
    markSettled: () => {
      isFormulaSettled = true;
      isFormulaDirty = false;
      if (activeFormulaBarFlushHandler === flushFormulaSync) activeFormulaBarFlushHandler = null;
    },
    getEditingCoord: () => editingCoord
  };
}

function bindFormulaInputFocusSession(
  formulaInput: HTMLInputElement,
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  getTableEl: () => HTMLTableElement,
  onCommitFormula: (coord: string, val: string) => void
): () => void {
  const editCtrl = createFormulaBarEditController(formulaInput, state, sheet, onCommitFormula);
  attachEditorF4AndAltEnterShortcuts(formulaInput);
  formulaInput.addEventListener("input", () => editCtrl.markDirty());
  formulaInput.addEventListener("focus", () => {
    if (isEtCellLockedForActiveRole(sheet, state.selectedCoord)) {
      formulaInput.blur();
      showCommandExecutionToast(isEtCellEditLockedBySessionRole() ? t("docspace.editor.readOnlyBadge") : t("et.sheets.protectedShortToast", { sheetName: sheet.sheetName }));
      return;
    }
    editCtrl.resetOnFocus();
    const inlineEditor = getTableEl().querySelector<HTMLInputElement>("td input.et-inline-cell-editor");
    attachFormulaAutoCompleteSession({
      primaryInput: formulaInput,
      mirrorInput: inlineEditor ?? undefined,
      tableElement: getTableEl(),
      onSyncText: () => editCtrl.markDirty(),
      onCommitEdit: (finalText) => { editCtrl.markSettled(); onCommitFormula(editCtrl.getEditingCoord(), finalText); },
      onCancelEdit: () => {
        const targetCoord = editCtrl.getEditingCoord();
        editCtrl.markSettled();
        formulaInput.value = formatCellRawForEditorEcho(sheet, targetCoord);
        formulaInput.blur();
      },
      pointedRangeSpan: null
    });
  });
  return editCtrl.markSettled;
}

function parseNameBoxRangeSegments(rawText: string): Array<{ anchorCoord: string; endCoord: string }> {
  const ranges: Array<{ anchorCoord: string; endCoord: string }> = [];
  for (const seg of rawText.toUpperCase().split(/[,，]/)) {
    const clean = seg.trim();
    if (!clean) continue;
    const parts = clean.split(":");
    const p1 = parseCellCoordString(parts[0] ?? "");
    const p2 = parseCellCoordString(parts[1] ?? parts[0] ?? "");
    if (p1 && p2) {
      ranges.push({ anchorCoord: buildCellCoordString(p1.row, p1.col), endCoord: buildCellCoordString(p2.row, p2.col) });
    }
  }
  return ranges;
}

function createNameBoxInput(
  state: EtSpreadsheetState,
  onNavigateRange: (startCoord: string, endCoord: string) => void
): HTMLInputElement {
  const nameInput = Object.assign(document.createElement("input"), {
    type: "text",
    className: "et-name-box",
    value: formatSelectionNameBoxDisplay(state),
    title: t("et.formulaBar.nameBoxTooltip")
  });
  nameInput.addEventListener("keydown", (ev) => {
    if (ev.isComposing || ev.keyCode === 229) return;
    if (ev.key !== "Enter") return;
    const rawText = nameInput.value.trim();
    const namedExpr = lookupDefinedNameExpression(state.definedNames, rawText);
    const namedMeta = namedExpr ? parseNamedRangeMetaFromExpr(namedExpr) : null;
    if (namedMeta) {
      if (namedMeta.sheetName) {
        const idx = state.sheets.findIndex((sh) => sh.sheetName.toLowerCase() === namedMeta.sheetName!.toLowerCase());
        if (idx >= 0) state.activeSheetIndex = idx;
      }
      state.extraSelectionRects = undefined;
      onNavigateRange(namedMeta.startCoord, namedMeta.endCoord);
      return;
    }
    const parsedRanges = parseNameBoxRangeSegments(rawText);
    if (parsedRanges.length === 0) return;
    const lastRange = parsedRanges[parsedRanges.length - 1]!;
    state.extraSelectionRects = parsedRanges.length > 1 ? parsedRanges.slice(0, -1) : undefined;
    onNavigateRange(lastRange.anchorCoord, lastRange.endCoord);
  });
  return nameInput;
}

function buildFormulaBar(
  state: EtSpreadsheetState,
  getTableEl: () => HTMLTableElement,
  onNavigateRange: (startCoord: string, endCoord: string) => void,
  onCommitFormula: (coord: string, val: string) => void
): HTMLElement {
  const sheet = getActiveWorksheet(state);
  const bar = Object.assign(document.createElement("div"), { className: "et-formula-bar" });
  const nameInput = createNameBoxInput(state, onNavigateRange);

  const cancelBtn = Object.assign(document.createElement("button"), { type: "button", className: "et-fx-badge", textContent: "✕", title: t("et.formulaBar.cancelTooltip") });
  const confirmBtn = Object.assign(document.createElement("button"), { type: "button", className: "et-fx-badge", textContent: "✓", title: t("et.formulaBar.confirmTooltip") });
  const fxBadge = Object.assign(document.createElement("button"), { type: "button", className: "et-fx-badge", textContent: "fx", title: t("et.formulaBar.fxWizardTooltip") });
  cancelBtn.style.cursor = "pointer";
  confirmBtn.style.cursor = "pointer";
  fxBadge.style.cursor = "pointer";

  const formulaInput = Object.assign(document.createElement("input"), {
    type: "text",
    className: "et-formula-input",
    value: formatCellRawForEditorEcho(sheet, state.selectedCoord),
    placeholder: t("et.formulaBar.inputPlaceholder")
  });
  activeFormulaBarInput = formulaInput;
  activeFormulaBarFlushHandler = null;
  const markFormulaSettled = bindFormulaInputFocusSession(formulaInput, state, sheet, getTableEl, onCommitFormula);

  cancelBtn.addEventListener("mousedown", (ev) => {
    ev.preventDefault();
    markFormulaSettled();
    closeEtFormulaPopupsAndSession(true);
    formulaInput.value = formatCellRawForEditorEcho(sheet, state.selectedCoord);
    onNavigateRange(state.selectedCoord, state.selectionEndCoord);
  });
  confirmBtn.addEventListener("mousedown", (ev) => {
    ev.preventDefault();
    markFormulaSettled();
    closeEtFormulaPopupsAndSession(true);
    onCommitFormula(state.selectedCoord, formulaInput.value);
  });
  fxBadge.addEventListener("click", () => openOfficialEtFunctionWizard(state, (targetCoord, expr) => onCommitFormula(targetCoord, expr)));
  bar.append(nameInput, cancelBtn, confirmBtn, fxBadge, formulaInput);
  return bar;
}

function applyCellStyleAndFormatToTd(
  td: HTMLTableCellElement,
  styleItem: EtCellStyle | undefined,
  autoAlign: "left" | "center" | "right",
  isErrorVal: boolean
): void {
  td.style.verticalAlign = styleItem?.vAlign ?? "middle";
  td.style.fontSize = `${styleItem?.fontSizePt ?? DEFAULT_ET_FONT_PT}pt`;
  td.style.textAlign = styleItem?.align ?? autoAlign;
  if (isErrorVal) td.style.color = "#dc2626";
  if (!styleItem) return;
  if (styleItem.isBold) td.style.fontWeight = "700";
  if (styleItem.isItalic) td.style.fontStyle = "italic";
  const decorations: string[] = [];
  if (styleItem.isUnderline) decorations.push("underline");
  if (styleItem.isStrikeThrough) decorations.push("line-through");
  if (decorations.length > 0) td.style.textDecoration = decorations.join(" ");
  if (styleItem.hasBorder) td.style.border = "1px solid #1f2329";
  if (styleItem.borderTop) td.style.borderTop = styleItem.borderTop;
  if (styleItem.borderBottom) td.style.borderBottom = styleItem.borderBottom;
  if (styleItem.borderLeft) td.style.borderLeft = styleItem.borderLeft;
  if (styleItem.borderRight) td.style.borderRight = styleItem.borderRight;
  if (styleItem.fontFamily) td.style.fontFamily = `"${styleItem.fontFamily}", sans-serif`;
  if (styleItem.color) td.style.color = styleItem.color;
  if (styleItem.bgColor) td.style.background = styleItem.bgColor;
  if (styleItem.isWrapText) td.style.whiteSpace = "pre-wrap";
  if (styleItem.indentLevel) td.style.paddingLeft = `${6 + styleItem.indentLevel * 12}px`;
}

function createStyledInlineCellInput(initialValue: string): HTMLInputElement {
  const inlineInput = Object.assign(document.createElement("input"), {
    type: "text",
    className: "et-inline-cell-editor",
    value: initialValue
  });
  inlineInput.style.cssText = "width:100%;height:100%;border:none;outline:none;font:inherit;background:#ffffff;color:#0f172a;padding:0;";
  return inlineInput;
}

interface InlineCellSettlementGuard {
  markDirty: () => void;
  commitByDirection: (finalText: string, moveDir: EtCommitMoveDirection) => void;
  cancelEdit: () => void;
  scheduleBlurCommit: () => void;
}

function readLatestInlineOrFormulaBarText(inlineInput: HTMLInputElement): string {
  return activeFormulaBarInput && document.activeElement === activeFormulaBarInput
    ? activeFormulaBarInput.value
    : inlineInput.value;
}

function createInlineCellSettlementGuard(
  coord: string,
  inlineInput: HTMLInputElement,
  baselineText: string,
  startsDirty: boolean,
  onCommitAndMove: (coord: string, nextVal: string, moveDir: EtCommitMoveDirection) => void,
  onCancelOrMoveUnchanged: (moveDir: EtCommitMoveDirection) => void
): InlineCellSettlementGuard {
  let isSettled = false;
  let isInlineDirty = startsDirty;
  let blurTimerId: number | null = null;
  const clearInlineSessionRef = (): void => {
    if (blurTimerId !== null) { window.clearTimeout(blurTimerId); blurTimerId = null; }
    if (activeInlineCellFlushHandler === flushInlineSync) activeInlineCellFlushHandler = null;
  };
  const flushInlineSync = (): boolean => {
    if (isSettled) return false;
    isSettled = true;
    clearInlineSessionRef();
    const latestText = readLatestInlineOrFormulaBarText(inlineInput);
    closeEtFormulaPopupsAndSession(true);
    if (!isInlineDirty && latestText === baselineText) { onCancelOrMoveUnchanged("none"); return false; }
    onCommitAndMove(coord, latestText, "none");
    return true;
  };
  activeInlineCellFlushHandler = flushInlineSync;
  return {
    markDirty: () => { isInlineDirty = true; },
    commitByDirection: (finalText, moveDir) => {
      if (isSettled) return;
      isSettled = true;
      clearInlineSessionRef();
      if (!isInlineDirty && finalText === baselineText && moveDir !== "fillSelection") { onCancelOrMoveUnchanged(moveDir); return; }
      onCommitAndMove(coord, finalText, moveDir);
    },
    cancelEdit: () => { if (!isSettled) { isSettled = true; clearInlineSessionRef(); onCancelOrMoveUnchanged("none"); } },
    scheduleBlurCommit: () => {
      blurTimerId = window.setTimeout(() => {
        blurTimerId = null;
        if (!isSettled && !isDraggingFormulaRefRange && document.activeElement !== inlineInput) flushInlineSync();
      }, 120);
    }
  };
}

function activateInlineCellEditor(
  td: HTMLTableCellElement,
  coord: string,
  initialValue: string,
  shouldSelectAll: boolean,
  state: EtSpreadsheetState,
  tableEl: HTMLTableElement,
  onCommitAndMove: (coord: string, nextVal: string, moveDir: EtCommitMoveDirection) => void,
  onCancelRestore: () => void,
  startsDirty = false
): void {
  const sheet = getActiveWorksheet(state);
  if (isEtCellLockedForActiveRole(sheet, coord)) {
    showCommandExecutionToast(isEtCellEditLockedBySessionRole() ? t("docspace.editor.readOnlyBadge") : t("et.sheets.protectedCannotEditCellToast", { sheetName: sheet.sheetName }));
    return;
  }
  const inlineInput = createStyledInlineCellInput(initialValue);
  const settlement = createInlineCellSettlementGuard(coord, inlineInput, initialValue, startsDirty, onCommitAndMove, (moveDir) => {
    if (moveDir !== "none") {
      moveActiveCellWithinOrOutsideSelection(state, getNormalizedSelectionRect(state), moveDir, computeDynamicSheetGridBounds(sheet), sheet);
    }
    onCancelRestore();
  });
  inlineInput.addEventListener("input", () => settlement.markDirty());
  attachEditorF4AndAltEnterShortcuts(inlineInput, activeFormulaBarInput, () => {
    sheet.styles[coord] = { ...(sheet.styles[coord] ?? {}), isWrapText: true };
  }, () => settlement.markDirty());
  td.replaceChildren(inlineInput);
  if (activeFormulaBarInput) activeFormulaBarInput.value = initialValue;

  attachFormulaAutoCompleteSession({
    primaryInput: inlineInput,
    mirrorInput: activeFormulaBarInput ?? undefined,
    tableElement: tableEl,
    onSyncText: () => settlement.markDirty(),
    onCommitEdit: (finalText, moveDir) => settlement.commitByDirection(finalText, moveDir),
    onCancelEdit: () => settlement.cancelEdit(),
    pointedRangeSpan: null
  });
  inlineInput.focus();
  if (shouldSelectAll) inlineInput.select();
  else inlineInput.setSelectionRange(initialValue.length, initialValue.length);
  inlineInput.addEventListener("blur", () => settlement.scheduleBlurCommit());
}

function isPosInsideExtraSelectionRects(
  pos: { row: number; col: number },
  extraRects?: ReadonlyArray<{ anchorCoord: string; endCoord: string }>
): boolean {
  if (!extraRects || extraRects.length === 0) return false;
  for (const item of extraRects) {
    const startPos = parseCellCoordString(item.anchorCoord);
    const endPos = parseCellCoordString(item.endCoord);
    if (!startPos || !endPos) continue;
    const minRow = Math.min(startPos.row, endPos.row);
    const maxRow = Math.max(startPos.row, endPos.row);
    const minCol = Math.min(startPos.col, endPos.col);
    const maxCol = Math.max(startPos.col, endPos.col);
    if (pos.row >= minRow && pos.row <= maxRow && pos.col >= minCol && pos.col <= maxCol) return true;
  }
  return false;
}

function highlightSelectionCellsInDom(tableEl: HTMLTableElement, state: EtSpreadsheetState): void {
  const rect = getNormalizedSelectionRect(state);
  const activePos = parseCellCoordString(state.selectedCoord);
  const ants = getActiveClipboardAnts();
  const sheetName = getActiveWorksheet(state).sheetName;
  tableEl.querySelectorAll<HTMLTableCellElement>("td[data-coord]").forEach((td) => {
    const coord = td.dataset.coord ?? "";
    const pos = parseCellCoordString(coord);
    if (!pos) return;
    const isPrimary = coord === state.selectedCoord;
    const isInRect = pos.row >= rect.minRow && pos.row <= rect.maxRow && pos.col >= rect.minCol && pos.col <= rect.maxCol;
    const isInExtra = isPosInsideExtraSelectionRects(pos, state.extraSelectionRects);
    const isAnts = Boolean(
      ants && ants.sheetName === sheetName &&
      pos.row >= ants.minRow && pos.row <= ants.maxRow && pos.col >= ants.minCol && pos.col <= ants.maxCol
    );
    td.classList.toggle("selected", isPrimary);
    td.classList.toggle("in-range", (isInRect || isInExtra) && !isPrimary);
    td.classList.toggle("et-marching-ants", isAnts);
    td.classList.toggle("et-spotlight-cross", Boolean(isReadingSpotlight && activePos && (pos.row === activePos.row || pos.col === activePos.col) && !isPrimary));
  });
}

export function recomputeSheetFilterHiddenRowsAndSync(
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  shouldNotifyMutate = true
): void {
  bumpEtRenderRevision();
  flushModuleViewPrefsToState(state, sheet);
  const activeColSets = Object.entries(hiddenFilterValuesByCol).filter(([, setObj]) => setObj.size > 0);
  const customRules = Object.entries(sheet.autoFilterCustomByCol ?? {});
  if (!isAutoFilterEnabled || (activeColSets.length === 0 && customRules.length === 0)) {
    sheet.filterHiddenRows = undefined;
    if (shouldNotifyMutate) {
      if (isEtCustomFilterSessionIsolated()) etLocalFilterChangeCallback?.();
      else etMutateCallback?.();
    }
    return;
  }
  const bounds = computeDynamicSheetGridBounds(sheet);
  const afBounds = resolveSheetAutoFilterBounds(sheet, bounds.rowCount, bounds.colCount);
  const allSheetsMap = buildAllSheetsCellMap(state);
  const nextFilterHidden: Record<number, boolean> = {};
  for (let rowNum = afBounds.dataStartRow; rowNum <= afBounds.dataEndRow; rowNum += 1) {
    let isFilteredOut = false;
    for (const [colStr, hiddenSet] of activeColSets) {
      const colNum = Number(colStr);
      if (colNum < afBounds.minCol || colNum > afBounds.maxCol) continue;
      const disp = formatSheetCellForAutoFilter(buildCellCoordString(rowNum, colNum), sheet, allSheetsMap, state.definedNames, state.sheets);
      if (hiddenSet.has(disp)) { isFilteredOut = true; break; }
    }
    if (!isFilteredOut) {
      for (const [colStr, rule] of customRules) {
        const colNum = Number(colStr);
        if (colNum < afBounds.minCol || colNum > afBounds.maxCol) continue;
        const disp = formatSheetCellForAutoFilter(buildCellCoordString(rowNum, colNum), sheet, allSheetsMap, state.definedNames, state.sheets);
        if (!matchesEtCustomFilterRule(disp, rule)) { isFilteredOut = true; break; }
      }
    }
    if (isFilteredOut) nextFilterHidden[rowNum] = true;
  }
  sheet.filterHiddenRows = Object.keys(nextFilterHidden).length > 0 ? nextFilterHidden : undefined;
  if (shouldNotifyMutate) {
    if (isEtCustomFilterSessionIsolated()) etLocalFilterChangeCallback?.();
    else etMutateCallback?.();
  }
}

function appendHeaderAutoFilterBtn(
  td: HTMLTableCellElement,
  colIdx: number,
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  onRefresh: () => void
): void {
  const hasFilterOnCol = (hiddenFilterValuesByCol[colIdx]?.size ?? 0) > 0 || Boolean(sheet.autoFilterCustomByCol?.[colIdx]);
  const filterBtn = Object.assign(document.createElement("button"), { type: "button", className: "et-autofilter-btn", textContent: hasFilterOnCol ? "⧩" : "▾" });
  filterBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    const bounds = computeDynamicSheetGridBounds(sheet);
    openColumnAutoFilterPopup(
      filterBtn,
      sheet,
      colIdx,
      bounds.rowCount,
      hiddenFilterValuesByCol[colIdx] ?? new Set(),
      (nextSet, nextCustom) => {
        if (!isEtCustomFilterSessionIsolated()) etBeforeMutateCallback?.();
        hiddenFilterValuesByCol[colIdx] = nextSet;
        sheet.autoFilterCustomByCol = sheet.autoFilterCustomByCol ?? {};
        if (nextCustom) sheet.autoFilterCustomByCol[colIdx] = nextCustom;
        else delete sheet.autoFilterCustomByCol[colIdx];
        if (Object.keys(sheet.autoFilterCustomByCol).length === 0) sheet.autoFilterCustomByCol = undefined;
        recomputeSheetFilterHiddenRowsAndSync(state, sheet);
        onRefresh();
      },
      buildAllSheetsCellMap(state),
      sheet.autoFilterCustomByCol?.[colIdx]
    );
  });
  td.appendChild(filterBtn);
}

function createBoundFillHandleDot(state: EtSpreadsheetState, sheet: EtWorksheetData, seedRect: EtNormalizedRect): HTMLSpanElement {
  const fillDot = Object.assign(document.createElement("span"), { className: "et-fill-handle-dot", title: t("et.grid.fillHandleTooltip") });
  if (isEtCellEditLockedBySessionRole()) {
    fillDot.dataset.locked = "1";
    fillDot.style.cursor = "not-allowed";
  }
  fillDot.addEventListener("mousedown", (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    if (isEtCellEditLockedBySessionRole() || isEtRectLockedForActiveRole(sheet, seedRect)) {
      isDraggingFillHandle = false;
      fillHandleSeedRect = null;
      showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
      return;
    }
    isDraggingFillHandle = true;
    fillHandleSeedRect = { ...seedRect };
  });
  fillDot.addEventListener("dblclick", (dblEv) => {
    dblEv.preventDefault();
    dblEv.stopPropagation();
    handleFillHandleDoubleClick(state, sheet);
  });
  return fillDot;
}

function attachCellDecorations(
  td: HTMLTableCellElement,
  rowNumber: number,
  colIdx: number,
  coord: string,
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  onRefresh: () => void
): void {
  const commentText = sheet.comments?.[coord];
  if (commentText) {
    const triangle = document.createElement("span");
    triangle.style.cssText = "position:absolute;top:0;right:0;width:0;height:0;border-top:7px solid #dc2626;border-left:7px solid transparent;";
    const commentTip = t("et.grid.commentTooltip", { comment: commentText });
    triangle.title = commentTip;
    td.title = commentTip;
    td.appendChild(triangle);
  }
  const linkTarget = sheet.hyperlinks?.[coord];
  if (linkTarget) {
    td.style.color = "#2563eb";
    td.style.textDecoration = "underline";
    td.title = t("et.grid.hyperlinkTooltip", { target: linkTarget });
  }
  if (isAutoFilterEnabled) {
    const afBounds = resolveSheetAutoFilterBounds(sheet);
    if (rowNumber === afBounds.headerRow && colIdx >= afBounds.minCol && colIdx <= afBounds.maxCol && sheet.cells[coord]) {
      appendHeaderAutoFilterBtn(td, colIdx, state, sheet, onRefresh);
    }
  }
  const selRect = getNormalizedSelectionRect(state);
  if (rowNumber === selRect.maxRow && colIdx === selRect.maxCol) {
    td.appendChild(createBoundFillHandleDot(state, sheet, selRect));
  }
}

export function isAllowedEtExternalHyperlink(rawHref: string): boolean {
  const trimmed = rawHref.trim();
  if (!trimmed || trimmed.startsWith("#")) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:" || parsed.protocol === "mailto:";
  } catch (urlErr: unknown) {
    return urlErr instanceof Error ? false : false;
  }
}

export function resolveInternalEtHyperlinkTarget(
  state: EtSpreadsheetState,
  rawHref: string
): { sheetIndex: number; startCoord: string; endCoord: string } | null {
  const body = rawHref.trim().replace(/^#/, "").trim();
  if (!body) return null;
  let sheetIndex = state.activeSheetIndex;
  let refExpr = body;
  const sheetBangMatch = body.match(/^(?:'((?:[^']|'')+)'|([^!]+))!(.+)$/);
  if (sheetBangMatch) {
    const targetName = sheetBangMatch[1] !== undefined
      ? sheetBangMatch[1].replace(/''/g, "'")
      : (sheetBangMatch[2] ?? "").trim();
    const exactIdx = state.sheets.findIndex((sh) => sh.sheetName === targetName);
    const ciIdx = exactIdx >= 0 ? exactIdx : state.sheets.findIndex((sh) => sh.sheetName.toLowerCase() === targetName.toLowerCase());
    if (ciIdx < 0) return null;
    sheetIndex = ciIdx;
    refExpr = sheetBangMatch[3].trim();
  } else {
    const namedExpr = lookupDefinedNameExpression(state.definedNames, body);
    const namedMeta = namedExpr ? parseNamedRangeMetaFromExpr(namedExpr) : null;
    if (namedMeta) {
      const nmIdx = namedMeta.sheetName
        ? state.sheets.findIndex((sh) => sh.sheetName.toLowerCase() === namedMeta.sheetName!.toLowerCase())
        : state.activeSheetIndex;
      return { sheetIndex: nmIdx >= 0 ? nmIdx : state.activeSheetIndex, startCoord: namedMeta.startCoord, endCoord: namedMeta.endCoord };
    }
  }
  const cleanParts = refExpr.replace(/\$/g, "").toUpperCase().split(":");
  const startPos = parseCellCoordString(cleanParts[0] ?? "");
  const endPos = parseCellCoordString(cleanParts[1] ?? cleanParts[0] ?? "");
  if (!startPos || !endPos) return null;
  return {
    sheetIndex,
    startCoord: buildCellCoordString(startPos.row, startPos.col),
    endCoord: buildCellCoordString(endPos.row, endPos.col)
  };
}

function applyGridMouseDownSelection(ev: MouseEvent, coord: string, state: EtSpreadsheetState): void {
  if (ev.shiftKey && state.selectionAnchorCoord) {
    state.selectionEndCoord = coord;
    return;
  }
  if (ev.ctrlKey || ev.metaKey) {
    const prevAnchor = state.selectionAnchorCoord ?? state.selectedCoord;
    const prevEnd = state.selectionEndCoord || state.selectedCoord;
    state.extraSelectionRects = [...(state.extraSelectionRects ?? []), { anchorCoord: prevAnchor, endCoord: prevEnd }];
  } else {
    state.extraSelectionRects = undefined;
  }
  state.selectedCoord = coord;
  state.selectionAnchorCoord = coord;
  state.selectionEndCoord = coord;
}

function handleCellMouseDownEvent(
  ev: MouseEvent,
  coord: string,
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  tableEl: HTMLTableElement,
  onSelectRange: (startCoord: string, endCoord: string) => void
): void {
  if (ev.button !== 0 || ev.detail > 1) return;
  if (isFormulaExpectingCellReference()) {
    ev.preventDefault();
    ev.stopPropagation();
    isDraggingFormulaRefRange = true;
    formulaRefAnchorCoord = coord;
    injectPointedRangeIntoActiveFormula(coord, coord);
    return;
  }
  const linkHref = sheet.hyperlinks?.[coord];
  if (linkHref && (ev.ctrlKey || ev.metaKey || ev.altKey)) {
    ev.preventDefault();
    if (linkHref.trim().startsWith("#")) {
      const target = resolveInternalEtHyperlinkTarget(state, linkHref);
      if (target) {
        state.activeSheetIndex = target.sheetIndex;
        state.selectedCoord = target.startCoord;
        state.selectionAnchorCoord = target.startCoord;
        state.selectionEndCoord = target.endCoord;
        onSelectRange(target.startCoord, target.endCoord);
      }
    } else if (isAllowedEtExternalHyperlink(linkHref)) {
      window.open(linkHref.trim(), "_blank", "noopener,noreferrer");
    }
    return;
  }
  isDraggingGridSelection = true;
  applyGridMouseDownSelection(ev, coord, state);
  highlightSelectionCellsInDom(tableEl, state);
}

function handleCellMouseEnterEvent(
  coord: string,
  _rowNumber: number,
  state: EtSpreadsheetState,
  tableEl: HTMLTableElement
): void {
  if (isDraggingFormulaRefRange && formulaRefAnchorCoord) {
    injectPointedRangeIntoActiveFormula(formulaRefAnchorCoord, coord);
    return;
  }
  if (isDraggingFillHandle && fillHandleSeedRect) {
    const curPos = parseCellCoordString(coord);
    if (curPos) {
      const dRow = curPos.row < fillHandleSeedRect.minRow ? fillHandleSeedRect.minRow - curPos.row : Math.max(0, curPos.row - fillHandleSeedRect.maxRow);
      const dCol = curPos.col < fillHandleSeedRect.minCol ? fillHandleSeedRect.minCol - curPos.col : Math.max(0, curPos.col - fillHandleSeedRect.maxCol);
      if (dRow >= dCol) {
        state.selectionAnchorCoord = buildCellCoordString(Math.min(curPos.row, fillHandleSeedRect.minRow), fillHandleSeedRect.minCol);
        state.selectionEndCoord = buildCellCoordString(Math.max(curPos.row, fillHandleSeedRect.maxRow), fillHandleSeedRect.maxCol);
      } else {
        state.selectionAnchorCoord = buildCellCoordString(fillHandleSeedRect.minRow, Math.min(curPos.col, fillHandleSeedRect.minCol));
        state.selectionEndCoord = buildCellCoordString(fillHandleSeedRect.maxRow, Math.max(curPos.col, fillHandleSeedRect.maxCol));
      }
      highlightSelectionCellsInDom(tableEl, state);
    }
    return;
  }
  if (!isDraggingGridSelection) return;
  state.selectionEndCoord = coord;
  highlightSelectionCellsInDom(tableEl, state);
}

function showCellContextMenuAtPointer(
  ctxEv: MouseEvent,
  coord: string,
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  tableEl: HTMLTableElement,
  onSelectRange: (startCoord: string, endCoord: string) => void
): void {
  ctxEv.preventDefault();
  if (!listSelectedCoords(state).includes(coord)) {
    state.selectedCoord = coord;
    state.selectionAnchorCoord = coord;
    state.selectionEndCoord = coord;
    highlightSelectionCellsInDom(tableEl, state);
  }
  const extraCellItems = [...(resolveContextExtraMenuItemsForCell(sheet, coord) ?? [])];
  if (sheet.hyperlinks?.[coord]) {
    extraCellItems.push({ cmdId: "RemoveHyperlink", label: isEnglishLocale() ? "Remove Hyperlink" : "取消超链接" });
  }
  showOfficialUiContextMenu(
    "et_cell",
    ctxEv.clientX,
    ctxEv.clientY,
    (cmdId, lbl) => {
      const lowerCmd = cmdId.toLowerCase();
      const isFilterAllowed = isEtCustomFilterOnlyRole() && isEtAllowedFilterCommand(cmdId);
      if (isEtCellEditLockedBySessionRole() && !lowerCmd.includes("comment") && !lowerCmd.includes("copy") && !isFilterAllowed) {
        showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
        return;
      }
      const isLocalIsolatedFilter = isEtCustomFilterSessionIsolated() && isEtAllowedFilterCommand(cmdId);
      const isDeferredDialog = isDeferredDialogContextCommand(lowerCmd);
      if (!isLocalIsolatedFilter && !isDeferredDialog) etBeforeMutateCallback?.();
      applyCommandToEtSpreadsheet(state, cmdId, undefined, lbl);
      if (!isLocalIsolatedFilter && !isDeferredDialog) etMutateCallback?.();
      onSelectRange(state.selectedCoord, state.selectionEndCoord);
    },
    extraCellItems,
    {
      hasComment: Boolean(sheet.comments?.[coord]),
      hasHyperlink: Boolean(sheet.hyperlinks?.[coord]),
      isAutoFilterActive: Boolean(sheet.isAutoFilterEnabled),
      isMergedCell: Boolean(sheet.merges?.[coord])
    }
  );
}

const DEFERRED_DIALOG_CONTEXT_CMDS = new Set([
  "copy", "formatcells", "pastespecial", "insertcomment", "editcomment",
  "inserthyperlink", "edithyperlink", "deletecells", "rowheight", "colwidth"
]);

function isDeferredDialogContextCommand(lowerCmd: string): boolean {
  return DEFERRED_DIALOG_CONTEXT_CMDS.has(lowerCmd);
}

function bindGridCellMouseEvents(
  td: HTMLTableCellElement,
  coord: string,
  rowNumber: number,
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  tableEl: HTMLTableElement,
  onSelectRange: (startCoord: string, endCoord: string) => void,
  onCommitAndMove: (coord: string, val: string, moveDir: EtCommitMoveDirection) => void
): void {
  td.addEventListener("mousedown", (ev) => handleCellMouseDownEvent(ev, coord, state, sheet, tableEl, onSelectRange));
  td.addEventListener("mouseenter", () => handleCellMouseEnterEvent(coord, rowNumber, state, tableEl));
  td.addEventListener("dblclick", () =>
    activateInlineCellEditor(td, coord, formatCellRawForEditorEcho(sheet, coord), true, state, tableEl, onCommitAndMove, () => onSelectRange(state.selectedCoord, state.selectionEndCoord))
  );
  td.addEventListener("contextmenu", (ctxEv) =>
    showCellContextMenuAtPointer(ctxEv, coord, state, sheet, tableEl, onSelectRange)
  );
}

let activePageBreakGuidesCache: EtSheetPageBreakGuides | null = null;

function hasExplicitOpaqueBackground(td: HTMLTableCellElement): boolean {
  const rawBg = td.style.background.trim().toLowerCase();
  const rawBgCol = td.style.backgroundColor.trim().toLowerCase();
  const hasBg = rawBg.length > 0 && rawBg !== "transparent" && rawBg !== "none" && rawBg !== "rgba(0, 0, 0, 0)";
  const hasBgCol = rawBgCol.length > 0 && rawBgCol !== "transparent" && rawBgCol !== "rgba(0, 0, 0, 0)";
  return hasBg || hasBgCol;
}

function applyFreezeStickyCellLayout(td: HTMLTableCellElement, rowNumber: number, colIndex: number, sheet: EtWorksheetData): void {
  const freezeLayout = etCanvasBridge.computeFreezeCellLayout(
    rowNumber,
    colIndex,
    sheet,
    DEFAULT_COL_WIDTH_PX,
    MIN_ROW_HEIGHT_PX,
    isShowingHeadings
  );
  const isRowFrozen = freezeLayout.isFrozenRow || ((currentEtFreezeMode === "topRow" || currentEtFreezeMode === "both") && rowNumber === 1);
  const isColFrozen = freezeLayout.isFrozenCol || ((currentEtFreezeMode === "firstCol" || currentEtFreezeMode === "both") && colIndex === 0);
  if (isRowFrozen) {
    td.classList.add("et-frozen-top-row");
    td.style.position = "sticky";
    td.style.top = `${freezeLayout.stickyTopPx}px`;
    td.style.zIndex = isColFrozen ? "6" : "4";
  }
  if (isColFrozen) {
    td.classList.add("et-frozen-first-col");
    td.style.position = "sticky";
    td.style.left = `${freezeLayout.stickyLeftPx}px`;
    td.style.zIndex = isRowFrozen ? "6" : "5";
  }
  if ((isRowFrozen || isColFrozen) && !hasExplicitOpaqueBackground(td)) {
    const fallbackBg = isEtEyeCareGreen ? "#c7edcc" : "var(--surface-bg, #ffffff)";
    td.style.background = fallbackBg;
    if (!td.style.background) {
      const existingCss = td.getAttribute("style") ?? "";
      td.setAttribute("style", `${existingCss}${existingCss.endsWith(";") || !existingCss ? "" : ";"}background:${fallbackBg};`);
    }
  }
}

function resolveEffectiveCellStyleForMerge(
  sheet: EtWorksheetData,
  rowNumber: number,
  colIndex: number,
  coord: string,
  mergeSpan?: EtMergeSpan
): EtCellStyle | undefined {
  const base = sheet.styles[coord];
  if (!mergeSpan || (mergeSpan.rowSpan <= 1 && mergeSpan.colSpan <= 1)) return base;
  const endRow = rowNumber + mergeSpan.rowSpan - 1;
  const endCol = colIndex + mergeSpan.colSpan - 1;
  const rightStyle = sheet.styles[buildCellCoordString(rowNumber, endCol)];
  const bottomStyle = sheet.styles[buildCellCoordString(endRow, colIndex)];
  const cornerStyle = sheet.styles[buildCellCoordString(endRow, endCol)];
  const effRight = base?.borderRight ?? rightStyle?.borderRight ?? cornerStyle?.borderRight;
  const effBottom = base?.borderBottom ?? bottomStyle?.borderBottom ?? cornerStyle?.borderBottom;
  if (!effRight && !effBottom) return base;
  return {
    ...(base ?? {}),
    ...(effRight ? { borderRight: effRight } : {}),
    ...(effBottom ? { borderBottom: effBottom } : {})
  };
}

function createSingleGridCell(
  rowNumber: number,
  colIndex: number,
  coord: string,
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  tableEl: HTMLTableElement,
  onSelectRange: (startCoord: string, endCoord: string) => void,
  onCommitAndMove: (coord: string, value: string, moveDir: EtCommitMoveDirection) => void
): HTMLTableCellElement {
  const td = document.createElement("td");
  td.dataset.coord = coord;
  td.style.position = "relative";
  if (!isShowingGridlines) td.style.borderColor = "transparent";
  const mergeSpan = sheet.merges?.[coord];
  if (mergeSpan) { td.rowSpan = mergeSpan.rowSpan; td.colSpan = mergeSpan.colSpan; }
  if (isEtEyeCareGreen) td.style.background = "#c7edcc";

  const rawEval = evaluateCellDisplayValue(coord, sheet.cells, state);
  const cellStyle = resolveEffectiveCellStyleForMerge(sheet, rowNumber, colIndex, coord, mergeSpan);
  const fmtInfo = isShowingRawFormulas
    ? { formattedText: rawEval, autoAlign: "left" as const, isErrorValue: false }
    : formatEtCellDisplayByNumFmt(rawEval, cellStyle?.numFmt, cellStyle?.decimalPlaces, cellStyle?.rawNumFmtCode);

  applyCellStyleAndFormatToTd(td, cellStyle, fmtInfo.autoAlign, fmtInfo.isErrorValue);
  applyStructuredTableCellStyling(td, rowNumber, colIndex, coord, sheet);
  applyPageBreakDashedStyleToTd(td, rowNumber, colIndex, activePageBreakGuidesCache);
  applyFreezeStickyCellLayout(td, rowNumber, colIndex, sheet);

  const allMap = buildAllSheetsCellMap(state);
  applyVisualOverlayToCellTd(td, fmtInfo.formattedText, etCanvasBridge.evaluateCellVisualOverlay(coord, sheet, rawEval, allMap, state.definedNames, state.sheets));
  appendInlineSparklineSvgIfPresent(td, coord, sheet, allMap);
  appendValidationDropdownIfPresent(
    td,
    coord,
    sheet,
    (dst, val) => onCommitAndMove(dst, val, "none"),
    allMap,
    { onBeforeMutate: () => etBeforeMutateCallback?.(), onMutate: () => etMutateCallback?.() },
    state.definedNames
  );
  attachCellDecorations(td, rowNumber, colIndex, coord, state, sheet, () => onSelectRange(state.selectedCoord, state.selectionEndCoord));
  bindGridCellMouseEvents(td, coord, rowNumber, state, sheet, tableEl, onSelectRange, onCommitAndMove);
  return td;
}

function applyDraggedDimensionToHeader(
  targetEl: HTMLElement,
  sheet: EtWorksheetData,
  indexKey: number,
  axis: "col" | "row",
  nextPx: number
): void {
  if (axis === "col") {
    targetEl.style.width = `${nextPx}px`;
    sheet.colWidths = sheet.colWidths ?? {};
    sheet.colWidths[indexKey] = nextPx;
  } else {
    targetEl.style.height = `${nextPx}px`;
    sheet.rowHeights = sheet.rowHeights ?? {};
    sheet.rowHeights[indexKey] = nextPx;
  }
}

function isEtResizeOrStructureBlockedWithToast(sheet: EtWorksheetData): boolean {
  if (isEtStructureOrResizeLockedBySessionRole()) {
    showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
    return true;
  }
  if (sheet.isProtected) {
    showCommandExecutionToast(t("et.sheets.protectedShortToast", { sheetName: sheet.sheetName }));
    return true;
  }
  return false;
}

function attachHeaderResizePointerDrag(
  targetEl: HTMLElement,
  sheet: EtWorksheetData,
  indexKey: number,
  axis: "col" | "row",
  downEv: MouseEvent
): void {
  downEv.preventDefault();
  downEv.stopPropagation();
  if (isEtResizeOrStructureBlockedWithToast(sheet)) return;
  const startClient = axis === "col" ? downEv.clientX : downEv.clientY;
  const rect = targetEl.getBoundingClientRect();
  const startDim = axis === "col" ? (rect.width || DEFAULT_COL_WIDTH_PX) : (rect.height || MIN_ROW_HEIGHT_PX);
  const minDim = axis === "col" ? MIN_COL_WIDTH_PX : MIN_ROW_HEIGHT_PX;
  let didResize = false;
  const onMove = (moveEv: MouseEvent): void => {
    if (isEtStructureOrResizeLockedBySessionRole()) return;
    const delta = (axis === "col" ? moveEv.clientX : moveEv.clientY) - startClient;
    if (!didResize && Math.abs(delta) < 1) return;
    if (!didResize) {
      didResize = true;
      etBeforeMutateCallback?.();
    }
    applyDraggedDimensionToHeader(targetEl, sheet, indexKey, axis, Math.max(minDim, Math.round(startDim + delta)));
  };
  const onUp = (): void => {
    window.removeEventListener("mousemove", onMove);
    window.removeEventListener("mouseup", onUp);
    if (didResize) {
      bumpEtRenderRevision();
      etMutateCallback?.();
    }
  };
  window.addEventListener("mousemove", onMove);
  window.addEventListener("mouseup", onUp);
}

function bindResizeHandleOnHeader(
  handleEl: HTMLElement,
  targetEl: HTMLElement,
  sheet: EtWorksheetData,
  indexKey: number,
  axis: "col" | "row",
  onAutoFitCol?: () => void
): void {
  if (isEtStructureOrResizeLockedBySessionRole()) {
    handleEl.dataset.resizeLocked = "1";
    handleEl.style.cursor = "default";
  }
  if (onAutoFitCol) {
    handleEl.addEventListener("dblclick", (dblEv) => {
      dblEv.preventDefault();
      dblEv.stopPropagation();
      if (isEtResizeOrStructureBlockedWithToast(sheet)) return;
      etBeforeMutateCallback?.();
      onAutoFitCol();
      etMutateCallback?.();
    });
  }
  handleEl.addEventListener("mousedown", (downEv) =>
    attachHeaderResizePointerDrag(targetEl, sheet, indexKey, axis, downEv)
  );
}

function shouldHideRowByAutoFilter(sheet: EtWorksheetData, rowNumber: number, state: EtSpreadsheetState): boolean {
  sheet.filterHiddenRows = sheet.filterHiddenRows ?? {};
  const afBounds = resolveSheetAutoFilterBounds(sheet);
  if (!isAutoFilterEnabled || rowNumber < afBounds.dataStartRow || rowNumber > afBounds.dataEndRow) {
    delete sheet.filterHiddenRows[rowNumber];
    return Boolean(sheet.hiddenRows?.[rowNumber]);
  }
  const activeColSets = Object.entries(hiddenFilterValuesByCol).filter(([, setObj]) => setObj.size > 0);
  const customRules = Object.entries(sheet.autoFilterCustomByCol ?? {});
  if (activeColSets.length === 0 && customRules.length === 0) {
    return Boolean(sheet.filterHiddenRows[rowNumber] || sheet.hiddenRows?.[rowNumber]);
  }
  const allSheetsMap = buildAllSheetsCellMap(state);
  for (const [colStr, hiddenSet] of activeColSets) {
    const colNum = Number(colStr);
    if (colNum < afBounds.minCol || colNum > afBounds.maxCol) continue;
    const disp = formatSheetCellForAutoFilter(buildCellCoordString(rowNumber, colNum), sheet, allSheetsMap, state.definedNames, state.sheets);
    if (hiddenSet.has(disp)) {
      sheet.filterHiddenRows[rowNumber] = true;
      return true;
    }
  }
  for (const [colStr, rule] of customRules) {
    const colNum = Number(colStr);
    if (colNum < afBounds.minCol || colNum > afBounds.maxCol) continue;
    const disp = formatSheetCellForAutoFilter(buildCellCoordString(rowNumber, colNum), sheet, allSheetsMap, state.definedNames, state.sheets);
    if (!matchesEtCustomFilterRule(disp, rule)) {
      sheet.filterHiddenRows[rowNumber] = true;
      return true;
    }
  }
  delete sheet.filterHiddenRows[rowNumber];
  return Boolean(sheet.hiddenRows?.[rowNumber]);
}

function bindRowHeaderSelectionAndMenu(
  rowHeader: HTMLElement,
  rowNumber: number,
  colCount: number,
  state: EtSpreadsheetState,
  tableEl: HTMLTableElement,
  onSelectRange: (startCoord: string, endCoord: string) => void
): void {
  rowHeader.addEventListener("click", (clickEv) => {
    const anchorRow = clickEv.shiftKey ? (parseCellCoordString(state.selectedCoord)?.row ?? rowNumber) : rowNumber;
    state.selectedCoord = buildCellCoordString(anchorRow, 0);
    state.selectionAnchorCoord = buildCellCoordString(Math.min(anchorRow, rowNumber), 0);
    onSelectRange(state.selectionAnchorCoord, buildCellCoordString(Math.max(anchorRow, rowNumber), colCount - 1));
  });
  rowHeader.addEventListener("contextmenu", (ctxEv) => {
    ctxEv.preventDefault();
    const curRect = getNormalizedSelectionRect(state);
    if (rowNumber < curRect.minRow || rowNumber > curRect.maxRow || curRect.minCol > 0) {
      state.selectedCoord = buildCellCoordString(rowNumber, 0);
      state.selectionAnchorCoord = state.selectedCoord;
      state.selectionEndCoord = buildCellCoordString(rowNumber, colCount - 1);
      highlightSelectionCellsInDom(tableEl, state);
    }
    showOfficialUiContextMenu(
      "et_row",
      ctxEv.clientX,
      ctxEv.clientY,
      (cmdId, lbl) => {
        const curSheet = getActiveWorksheet(state);
        if (isEtResizeOrStructureBlockedWithToast(curSheet)) return;
        etBeforeMutateCallback?.();
        applyCommandToEtSpreadsheet(state, cmdId === "Delete" ? "DeleteCmdRow" : cmdId, undefined, lbl);
        etMutateCallback?.();
        onSelectRange(state.selectedCoord, state.selectionEndCoord);
      },
      [
        { cmdId: "HideRow", label: isEnglishLocale() ? "Hide Row" : "隐藏行" },
        { cmdId: "UnhideRow", label: isEnglishLocale() ? "Unhide Row" : "取消隐藏行" }
      ]
    );
  });
}

function createGridRowElement(
  rowNumber: number,
  colCount: number,
  state: EtSpreadsheetState,
  coveredSet: Set<string>,
  tableEl: HTMLTableElement,
  onSelectRange: (startCoord: string, endCoord: string) => void,
  onCommitAndMove: (coord: string, value: string, moveDir: EtCommitMoveDirection) => void
): HTMLTableRowElement {
  const sheet = getActiveWorksheet(state);
  const tr = document.createElement("tr");
  if (shouldHideRowByAutoFilter(sheet, rowNumber, state)) tr.style.display = "none";
  if (sheet.runtimeObjects?.pageBreakPreview && rowNumber === 25) tr.classList.add("et-page-break-row");
  if (sheet.rowHeights?.[rowNumber]) tr.style.height = `${sheet.rowHeights[rowNumber]}px`;

  const rowHeader = Object.assign(document.createElement("th"), { textContent: String(rowNumber) });
  rowHeader.style.position = "relative";
  bindRowHeaderSelectionAndMenu(rowHeader, rowNumber, colCount, state, tableEl, onSelectRange);
  const rowResizer = Object.assign(document.createElement("span"), { className: "et-row-resizer" });
  bindResizeHandleOnHeader(rowResizer, tr, sheet, rowNumber, "row");
  rowHeader.appendChild(rowResizer);
  tr.appendChild(rowHeader);

  for (let j = 0; j < colCount; j += 1) {
    if (sheet.hiddenCols?.[j]) continue;
    const coord = buildCellCoordString(rowNumber, j);
    if (coveredSet.has(coord)) continue;
    tr.appendChild(createSingleGridCell(rowNumber, j, coord, state, sheet, tableEl, onSelectRange, onCommitAndMove));
  }
  return tr;
}

function executeGuardedEtInsertSheetShortcut(
  state: EtSpreadsheetState,
  onNavigateRange: (startCoord: string, endCoord: string) => void
): void {
  if (isEtCellEditLockedBySessionRole()) {
    showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
    return;
  }
  if (state.isBookProtected) {
    showCommandExecutionToast(getWorkbookProtectedErrorMessage());
    return;
  }
  etBeforeMutateCallback?.();
  applyCommandToEtSpreadsheet(state, "InsertSheet");
  etMutateCallback?.();
  onNavigateRange(state.selectedCoord, state.selectionEndCoord);
}

function tryHandleEtQuickDateTimeShortcut(
  ev: KeyboardEvent,
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  onNavigateRange: (startCoord: string, endCoord: string) => void
): boolean {
  if (!(ev.ctrlKey || ev.metaKey) || ev.altKey) return false;
  if (ev.key !== ";" && ev.key !== ":" && ev.code !== "Semicolon") return false;
  ev.preventDefault();
  const targetCoords = listSelectedCoords(state, true);
  if (isEtCellEditLockedBySessionRole() || hasLockedCellInCoords(sheet, targetCoords)) {
    showCommandExecutionToast(
      isEtCellEditLockedBySessionRole()
        ? t("docspace.editor.readOnlyBadge")
        : t("et.sheets.protectedShortToast", { sheetName: sheet.sheetName })
    );
    return true;
  }
  const now = new Date();
  const pad2 = (num: number): string => String(num).padStart(2, "0");
  const stamp = ev.shiftKey
    ? `${pad2(now.getHours())}:${pad2(now.getMinutes())}`
    : `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
  etBeforeMutateCallback?.();
  bumpEtRenderRevision();
  for (const coord of targetCoords) sheet.cells[coord] = stamp;
  etMutateCallback?.();
  onNavigateRange(state.selectedCoord, state.selectionEndCoord);
  return true;
}

function dispatchEtGridNativeShortcut(
  ev: KeyboardEvent,
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  onNavigateRange: (startCoord: string, endCoord: string) => void
): boolean {
  if (ev.shiftKey && ev.key === "F11" && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
    ev.preventDefault();
    executeGuardedEtInsertSheetShortcut(state, onNavigateRange);
    return true;
  }
  if (tryHandleEtQuickDateTimeShortcut(ev, state, sheet, onNavigateRange)) return true;
  const keyLower = ev.key.toLowerCase();
  const isFilterShortcutAllowed = (ev.ctrlKey || ev.metaKey) && ev.shiftKey && keyLower === "l" && isEtCustomFilterOnlyRole();
  const isBrowseShortcutAllowed = (ev.ctrlKey || ev.metaKey) && ["g", "`", "home", "end", "c"].includes(keyLower);
  if (isEtCellEditLockedBySessionRole() && !isBrowseShortcutAllowed && !isFilterShortcutAllowed) {
    return false;
  }
  return handleEtNativeShortcut(ev, state, sheet, {
    onBeforeMutate: () => etBeforeMutateCallback?.(),
    onAfterMutate: () => etMutateCallback?.(),
    onTriggerCommand: (cmdId, payload) => {
      const lowerCmd = cmdId.toLowerCase();
      const isBrowseOnly = lowerCmd === "goto" || lowerCmd === "showformulas";
      const isFilterAllowed = isEtCustomFilterOnlyRole() && isEtAllowedFilterCommand(cmdId);
      if (!isBrowseOnly && !isFilterAllowed && isEtCellEditLockedBySessionRole()) {
        showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
        return;
      }
      const skipMutate = isBrowseOnly || (isEtCustomFilterSessionIsolated() && isEtAllowedFilterCommand(cmdId));
      if (!skipMutate) etBeforeMutateCallback?.();
      applyCommandToEtSpreadsheet(state, cmdId, payload);
      if (!skipMutate) etMutateCallback?.();
      onNavigateRange(state.selectedCoord, state.selectionEndCoord);
    },
    onRefreshCanvas: () => onNavigateRange(state.selectedCoord, state.selectionEndCoord),
    onCreateNewSheet: () => executeGuardedEtInsertSheetShortcut(state, onNavigateRange)
  });
}

function handleClipboardAntsKeyEvent(
  ev: KeyboardEvent,
  tableEl: HTMLTableElement,
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  onNavigateRange: (startCoord: string, endCoord: string) => void
): boolean {
  if (!getActiveClipboardAnts()) return false;
  if (ev.key === "Escape") {
    ev.preventDefault();
    clearActiveClipboardAnts();
    highlightSelectionCellsInDom(tableEl, state);
    return true;
  }
  if (ev.key === "Enter" && !ev.shiftKey && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
    ev.preventDefault();
    if (isEtCellEditLockedBySessionRole()) {
      showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
      return true;
    }
    etBeforeMutateCallback?.();
    const didPaste = pasteClipboardIntoSheet(sheet, state.selectedCoord, "all", false, state.sheets, state.definedNames);
    if (didPaste) {
      bumpEtRenderRevision();
      clearActiveClipboardAnts();
      etMutateCallback?.();
    }
    onNavigateRange(state.selectedCoord, state.selectionEndCoord);
    return true;
  }
  return false;
}

function handleGridKeyDownEvent(
  ev: KeyboardEvent,
  tableEl: HTMLTableElement,
  state: EtSpreadsheetState,
  onNavigateRange: (startCoord: string, endCoord: string) => void,
  onCommitAndMove: (coord: string, val: string, moveDir: EtCommitMoveDirection) => void
): void {
  if (ev.isComposing || ev.keyCode === 229) return;
  if ((ev.target as HTMLElement).tagName === "INPUT" || (ev.target as HTMLElement).tagName === "SELECT") return;
  const sheet = getActiveWorksheet(state);
  if (handleClipboardAntsKeyEvent(ev, tableEl, state, sheet, onNavigateRange)) return;
  if ((ev.key === " " || ev.code === "Space") && !ev.shiftKey && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
    ev.preventDefault();
    return;
  }
  if (handleGridArrowAndSelectionKeys(ev, state, sheet, getNormalizedSelectionRect(state))) {
    onNavigateRange(state.selectedCoord, state.selectionEndCoord);
    return;
  }
  if (dispatchEtGridNativeShortcut(ev, state, sheet, onNavigateRange)) return;
  const isDirectPrintable = ev.key.length === 1 && ev.key !== " " && !ev.ctrlKey && !ev.metaKey && !ev.altKey;
  if ((ev.key === "F2" && !ev.shiftKey && !ev.ctrlKey && !ev.metaKey && !ev.altKey) || isDirectPrintable) {
    ev.preventDefault();
    const targetTd = tableEl.querySelector<HTMLTableCellElement>(`td[data-coord="${state.selectedCoord}"]`);
    if (targetTd) {
      const seedVal = ev.key === "F2" ? formatCellRawForEditorEcho(sheet, state.selectedCoord) : ev.key;
      activateInlineCellEditor(targetTd, state.selectedCoord, seedVal, false, state, tableEl, onCommitAndMove, () => onNavigateRange(state.selectedCoord, state.selectionEndCoord), isDirectPrintable);
    }
    return;
  }
  if (ev.key === "Delete" || ev.key === "Backspace") {
    ev.preventDefault();
    const targetCoords = listSelectedCoords(state, true);
    if (isEtCellEditLockedBySessionRole() || hasLockedCellInCoords(sheet, targetCoords)) {
      showCommandExecutionToast(isEtCellEditLockedBySessionRole() ? t("docspace.editor.readOnlyBadge") : t("et.sheets.protectedShortToast", { sheetName: sheet.sheetName }));
      return;
    }
    etBeforeMutateCallback?.();
    bumpEtRenderRevision();
    for (const coord of targetCoords) {
      delete sheet.cells[coord];
      if (sheet.externalFormulaCache) delete sheet.externalFormulaCache[coord];
    }
    etMutateCallback?.();
    onNavigateRange(state.selectedCoord, state.selectionEndCoord);
  }
}

function bindGridKeyboardNavigationAndDirectType(
  scrollWrap: HTMLElement,
  tableEl: HTMLTableElement,
  state: EtSpreadsheetState,
  onNavigateRange: (startCoord: string, endCoord: string) => void,
  onCommitAndMove: (coord: string, val: string, moveDir: EtCommitMoveDirection) => void
): void {
  scrollWrap.tabIndex = 0;
  scrollWrap.addEventListener("keydown", (ev) => handleGridKeyDownEvent(ev, tableEl, state, onNavigateRange, onCommitAndMove));
}

function startInlineSheetTabRename(
  btn: HTMLButtonElement,
  sheetItem: EtWorksheetData,
  idx: number,
  state: EtSpreadsheetState,
  onRefresh: () => void
): void {
  if (isEtCellEditLockedBySessionRole()) {
    showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
    return;
  }
  if (state.isBookProtected) {
    showCommandExecutionToast(getWorkbookProtectedErrorMessage());
    return;
  }
  const prevName = sheetItem.sheetName;
  const renameInput = Object.assign(document.createElement("input"), { type: "text", value: prevName });
  renameInput.style.cssText = "width:110px;font-size:12px;padding:1px 4px;border:1px solid #2563eb;border-radius:3px;";
  btn.replaceWith(renameInput);
  renameInput.focus();
  renameInput.select();
  let isRenameDone = false;
  const finishInlineRename = (): void => {
    if (isRenameDone) return;
    isRenameDone = true;
    const trimmedNext = renameInput.value.trim();
    const didChange = trimmedNext !== "" && trimmedNext !== prevName;
    if (didChange) etBeforeMutateCallback?.();
    const res = renameWorksheetAndFixReferences(state, idx, renameInput.value);
    if (!res.ok) showCommandExecutionToast(res.message);
    else if (didChange) etMutateCallback?.();
    onRefresh();
  };
  renameInput.addEventListener("keydown", (kev) => {
    if (kev.key === "Enter") finishInlineRename();
    else if (kev.key === "Escape") { isRenameDone = true; onRefresh(); }
  });
  renameInput.addEventListener("blur", finishInlineRename);
}

function createSheetTabButton(sheetItem: EtWorksheetData, idx: number, state: EtSpreadsheetState, onRefresh: () => void): HTMLButtonElement {
  const btn = Object.assign(document.createElement("button"), {
    type: "button",
    className: idx === state.activeSheetIndex ? "et-sheet-tab active" : "et-sheet-tab",
    textContent: sheetItem.isProtected ? `🔒 ${sheetItem.sheetName}` : sheetItem.sheetName
  });
  if (sheetItem.tabColor) btn.style.borderBottom = `3px solid ${sheetItem.tabColor}`;
  btn.addEventListener("click", () => { state.activeSheetIndex = idx; bumpEtRenderRevision(); onRefresh(); });
  btn.addEventListener("dblclick", (ev) => {
    ev.stopPropagation();
    startInlineSheetTabRename(btn, sheetItem, idx, state, onRefresh);
  });
  btn.addEventListener("contextmenu", (ctxEv) => {
    ctxEv.preventDefault();
    state.activeSheetIndex = idx;
    showOfficialUiContextMenu("et_sheet_tab", ctxEv.clientX, ctxEv.clientY, (cmdId, lbl) => {
      if (isEtCellEditLockedBySessionRole()) {
        showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
        return;
      }
      const norm = cmdId.toLowerCase();
      const isModalCmd = norm === "renamesheet" || norm === "movecopysheet" || norm === "tabcolor" || norm.includes("unhide") || norm.includes("protect");
      if (!isModalCmd) etBeforeMutateCallback?.();
      applyCommandToEtSpreadsheet(state, cmdId, undefined, lbl);
      if (!isModalCmd) etMutateCallback?.();
      onRefresh();
    });
  });
  return btn;
}

function buildSheetTabsBar(state: EtSpreadsheetState, onRefresh: () => void): HTMLElement {
  const bar = Object.assign(document.createElement("div"), { className: "et-sheet-tabs-bar" });
  state.sheets.forEach((sheetItem, idx) => {
    if (!sheetItem.isHidden) bar.appendChild(createSheetTabButton(sheetItem, idx, state, onRefresh));
  });
  const addBtn = Object.assign(document.createElement("button"), {
    type: "button",
    className: "et-sheet-tab",
    textContent: t("et.sheets.addSheetBtn")
  });
  addBtn.addEventListener("click", () => {
    if (isEtCellEditLockedBySessionRole()) {
      showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
      return;
    }
    if (state.isBookProtected) {
      showCommandExecutionToast(getWorkbookProtectedErrorMessage());
      return;
    }
    etBeforeMutateCallback?.();
    bumpEtRenderRevision();
    const newName = allocateNextWorksheetName(state);
    state.sheets.push({ sheetName: newName, cells: {}, styles: {}, merges: {} });
    state.activeSheetIndex = state.sheets.length - 1;
    etMutateCallback?.();
    onRefresh();
  });
  bar.appendChild(addBtn);
  return bar;
}

function bindColHeaderSelectionAndMenu(
  th: HTMLElement,
  colIdx: number,
  table: HTMLTableElement,
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  onSelectRange: (startCoord: string, endCoord: string) => void
): void {
  th.addEventListener("click", (clickEv) => {
    const bounds = computeDynamicSheetGridBounds(sheet);
    const anchorCol = clickEv.shiftKey ? (parseCellCoordString(state.selectedCoord)?.col ?? colIdx) : colIdx;
    state.selectedCoord = buildCellCoordString(1, anchorCol);
    state.selectionAnchorCoord = buildCellCoordString(1, Math.min(anchorCol, colIdx));
    onSelectRange(state.selectionAnchorCoord, buildCellCoordString(bounds.rowCount, Math.max(anchorCol, colIdx)));
  });
  th.addEventListener("contextmenu", (ctxEv) => {
    ctxEv.preventDefault();
    const bounds = computeDynamicSheetGridBounds(sheet);
    const curRect = getNormalizedSelectionRect(state);
    if (colIdx < curRect.minCol || colIdx > curRect.maxCol || curRect.minRow > 1) {
      state.selectedCoord = buildCellCoordString(1, colIdx);
      state.selectionAnchorCoord = state.selectedCoord;
      state.selectionEndCoord = buildCellCoordString(bounds.rowCount, colIdx);
      highlightSelectionCellsInDom(table, state);
    }
    showOfficialUiContextMenu(
      "et_column",
      ctxEv.clientX,
      ctxEv.clientY,
      (cmdId, lbl) => {
        if (isEtResizeOrStructureBlockedWithToast(sheet)) return;
        etBeforeMutateCallback?.();
        applyCommandToEtSpreadsheet(state, cmdId === "Delete" ? "DeleteCmdColumn" : cmdId, undefined, lbl);
        etMutateCallback?.();
        onSelectRange(state.selectedCoord, state.selectionEndCoord);
      },
      [
        { cmdId: "HideColumn", label: isEnglishLocale() ? "Hide Column" : "隐藏列" },
        { cmdId: "UnhideColumn", label: isEnglishLocale() ? "Unhide Column" : "取消隐藏列" }
      ]
    );
  });
}

function createColumnHeaderCell(
  colIdx: number,
  colEl: HTMLTableColElement,
  table: HTMLTableElement,
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  onSelectRange: (startCoord: string, endCoord: string) => void
): HTMLTableCellElement {
  const th = document.createElement("th");
  th.style.position = "relative";
  th.textContent = buildCellCoordString(1, colIdx).replace(/\d+$/, "");
  bindColHeaderSelectionAndMenu(th, colIdx, table, state, sheet, onSelectRange);
  const resizer = Object.assign(document.createElement("span"), {
    className: "et-col-resizer",
    title: t("et.grid.colResizeTooltip")
  });
  bindResizeHandleOnHeader(resizer, colEl, sheet, colIdx, "col", () => {
    bumpEtRenderRevision();
    autoFitColumnsInSheet(sheet, [colIdx], GRID_ROW_COUNT, buildAllSheetsCellMap(state) ?? {});
    onSelectRange(state.selectedCoord, state.selectionEndCoord);
  });
  th.appendChild(resizer);
  return th;
}

function buildGridTableHeaderAndCols(
  table: HTMLTableElement,
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  onSelectRange: (startCoord: string, endCoord: string) => void
): void {
  const colgroup = document.createElement("colgroup");
  const cornerCol = document.createElement("col");
  cornerCol.style.width = "44px";
  colgroup.appendChild(cornerCol);
  const thead = document.createElement("thead");
  const headRow = document.createElement("tr");
  const selectAllTh = Object.assign(document.createElement("th"), {
    textContent: "◢",
    title: t("et.grid.selectAllTooltip")
  });
  const bounds = computeDynamicSheetGridBounds(sheet);
  selectAllTh.style.cursor = "pointer";
  selectAllTh.addEventListener("click", () => {
    state.selectionAnchorCoord = "A1";
    onSelectRange("A1", buildCellCoordString(bounds.rowCount, bounds.colCount - 1));
  });
  headRow.appendChild(selectAllTh);

  for (let j = 0; j < bounds.colCount; j += 1) {
    if (sheet.hiddenCols?.[j]) continue;
    const colEl = document.createElement("col");
    colEl.style.width = `${sheet.colWidths?.[j] ?? DEFAULT_COL_WIDTH_PX}px`;
    colgroup.appendChild(colEl);
    headRow.appendChild(createColumnHeaderCell(j, colEl, table, state, sheet, onSelectRange));
  }
  thead.appendChild(headRow);
  table.append(colgroup, thead);
}

function buildCoveredMergeSet(merges: Record<string, EtMergeSpan> | undefined): Set<string> {
  const covered = new Set<string>();
  if (!merges) return covered;
  for (const [anchorCoord, span] of Object.entries(merges)) {
    const pos = parseCellCoordString(anchorCoord);
    if (!pos) continue;
    for (let i = pos.row; i < pos.row + span.rowSpan; i += 1) {
      for (let j = pos.col; j < pos.col + span.colSpan; j += 1) {
        const sub = buildCellCoordString(i, j);
        if (sub !== anchorCoord) covered.add(sub);
      }
    }
  }
  return covered;
}

function bindGridTableMouseUp(
  table: HTMLTableElement,
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  onSelectRange: (startCoord: string, endCoord: string) => void
): void {
  table.addEventListener("mouseup", () => {
    if (isDraggingFormulaRefRange) {
      isDraggingFormulaRefRange = false;
      formulaRefAnchorCoord = "";
      return;
    }
    if (isDraggingFillHandle) {
      isDraggingFillHandle = false;
      const targetRect = getNormalizedSelectionRect(state);
      if (fillHandleSeedRect) {
        if (!isEtCellEditLockedBySessionRole() && !isEtRectLockedForActiveRole(sheet, targetRect)) {
          etBeforeMutateCallback?.();
          bumpEtRenderRevision();
          executeFourWaySmartAutoFillHandle(sheet, fillHandleSeedRect, targetRect, buildAllSheetsCellMap(state), state.definedNames);
          etMutateCallback?.();
        } else {
          showCommandExecutionToast(
            isEtCellEditLockedBySessionRole()
              ? t("docspace.editor.readOnlyBadge")
              : t("et.sheets.protectedShortToast", { sheetName: sheet.sheetName })
          );
        }
        fillHandleSeedRect = null;
      }
      onSelectRange(state.selectedCoord, state.selectionEndCoord);
    } else if (isDraggingGridSelection) {
      isDraggingGridSelection = false;
      activeFocusedFloatingKind = null;
      if (hasActiveEtFormatPainter() && !sheet.isProtected && !isEtCellEditLockedBySessionRole()) {
        etBeforeMutateCallback?.();
        bumpEtRenderRevision();
        consumeEtFormatPainterOntoCoords(sheet, listSelectedCoords(state, true));
        etMutateCallback?.();
      }
      onSelectRange(state.selectedCoord, state.selectionEndCoord);
    }
  });
}

function preloadEtAuxResources(): void {
  ensureCombineFormulasLoaded();
  void ensureEtOfficialFunctionsLoaded();
  void ensureChineseDictAndThemesLoaded();
  void ensureUiEntriesMenusLoaded();
}

function collectBatchFillTargetWrites(
  sheet: EtWorksheetData,
  rect: EtNormalizedRect,
  nextVal: string
): Array<{ coord: string; nextVal: string }> {
  const covered = buildCoveredMergeSet(sheet.merges);
  const writes: Array<{ coord: string; nextVal: string }> = [];
  for (let i = rect.minRow; i <= rect.maxRow; i += 1) {
    if (isEtRowHidden(sheet, i)) continue;
    for (let j = rect.minCol; j <= rect.maxCol; j += 1) {
      if (isEtColHidden(sheet, j)) continue;
      const dstCoord = buildCellCoordString(i, j);
      if (!covered.has(dstCoord)) writes.push({ coord: dstCoord, nextVal });
    }
  }
  return writes;
}

function createCellCommitAndMoveHandler(
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  onSelectRange: (startCoord: string, endCoord: string) => void,
  onUpdateCell: (coord: string, value: string) => void
): (coord: string, nextVal: string, moveDir: EtCommitMoveDirection) => void {
  return (coord: string, nextVal: string, moveDir: EtCommitMoveDirection): void => {
    if (isEtCellEditLockedBySessionRole()) {
      showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
      onSelectRange(state.selectedCoord, state.selectionEndCoord);
      return;
    }
    const prevRect = getNormalizedSelectionRect(state);
    const isBatchLocked = moveDir === "fillSelection" && isEtRectLockedForActiveRole(sheet, prevRect);
    if (isEtCellLockedForActiveRole(sheet, coord) || isBatchLocked) {
      showCommandExecutionToast(t("et.sheets.protectedCannotEditCellToast", { sheetName: sheet.sheetName }));
      onSelectRange(state.selectedCoord, state.selectionEndCoord);
      return;
    }
    const allMap = buildAllSheetsCellMap(state);
    if (moveDir === "fillSelection") {
      const batchRes = checkBatchCellsStopValidation(sheet, collectBatchFillTargetWrites(sheet, prevRect, nextVal), checkCellDataValidationBeforeCommit, allMap, state.definedNames);
      if (!batchRes.allowed) {
        showCommandExecutionToast(batchRes.message ?? (isEnglishLocale() ? "Input value failed data validation" : "输入值未通过数据有效性校验"));
        onSelectRange(state.selectedCoord, state.selectionEndCoord);
        return;
      }
    }
    const dvCheck = checkCellDataValidationBeforeCommit(sheet, coord, nextVal, allMap, state.definedNames);
    if (!dvCheck.allowed) {
      showCommandExecutionToast(dvCheck.message ?? (isEnglishLocale() ? "Input value failed data validation" : "输入值未通过数据有效性校验"));
      onSelectRange(state.selectedCoord, state.selectionEndCoord);
      return;
    }
    if (dvCheck.isWarning && dvCheck.message) showCommandExecutionToast(`⚠️ ${dvCheck.message}`);
    etBeforeMutateCallback?.();
    const prevHeaderVal = moveDir !== "fillSelection" ? (sheet.cells[coord] ?? "") : "";
    applyBatchCommitOrSingleCellInput(sheet, state, prevRect, coord, nextVal, moveDir);
    if (moveDir !== "fillSelection") {
      syncTableHeaderRenameAcrossWorkbook(state.sheets, sheet, coord, prevHeaderVal, sheet.cells[coord] ?? "", state.definedNames);
    }
    moveActiveCellWithinOrOutsideSelection(state, prevRect, moveDir, computeDynamicSheetGridBounds(sheet), sheet);
    onUpdateCell(coord, sheet.cells[coord] ?? "");
  };
}

interface VirtualGridWindowRange {
  pinnedEndRow: number;
  windowStart: number;
  windowEnd: number;
  topPadPx: number;
  bottomPadPx: number;
}

interface VirtualGridController {
  syncWindowOnScroll: () => boolean;
  ensureRowInWindow: (targetRow: number) => void;
  refreshFillHandleDot: () => void;
}

const virtualGridByViewport = new WeakMap<HTMLElement, VirtualGridController>();

function resolveVirtualPinnedEndRow(sheet: EtWorksheetData, totalRows: number): number {
  const freezeRows = sheet.frozenRows ?? (currentEtFreezeMode === "topRow" || currentEtFreezeMode === "both" ? 1 : 0);
  const filterHeaderRow = isAutoFilterEnabled ? resolveSheetAutoFilterBounds(sheet, totalRows).headerRow : 0;
  const minPinned = isAutoFilterEnabled ? Math.max(filterHeaderRow, freezeRows) : Math.max(0, freezeRows);
  return Math.min(totalRows, minPinned);
}

function expandWindowStartForMerges(
  merges: Record<string, EtMergeSpan> | undefined,
  pinnedEndRow: number,
  rawStart: number
): number {
  if (!merges) return rawStart;
  let adjustedStart = rawStart;
  for (const [anchorCoord, span] of Object.entries(merges)) {
    const pos = parseCellCoordString(anchorCoord);
    if (!pos) continue;
    const mergeEndRow = pos.row + span.rowSpan - 1;
    if (pos.row > pinnedEndRow && pos.row < adjustedStart && mergeEndRow >= adjustedStart) {
      adjustedStart = pos.row;
    }
  }
  return adjustedStart;
}

function computeVirtualWindowRange(
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  totalRows: number,
  scrollTopPx: number,
  clientHeightPx: number
): VirtualGridWindowRange {
  const pinnedEndRow = resolveVirtualPinnedEndRow(sheet, totalRows);
  const effectiveHeight = clientHeightPx > 0 ? clientHeightPx : ET_DEFAULT_VIEWPORT_HEIGHT_PX;
  const targetTop = Math.max(0, scrollTopPx);
  const targetBottom = targetTop + effectiveHeight;
  const rowHeightsPx = new Float64Array(totalRows + 1);
  let runningOffset = 0;
  let firstVisible = pinnedEndRow + 1;
  let foundFirst = false;
  let lastVisible = totalRows;
  let foundLast = false;
  for (let i = pinnedEndRow + 1; i <= totalRows; i += 1) {
    const rowPx = shouldHideRowByAutoFilter(sheet, i, state) ? 0 : (sheet.rowHeights?.[i] ?? MIN_ROW_HEIGHT_PX);
    rowHeightsPx[i] = rowPx;
    runningOffset += rowPx;
    if (!foundFirst && runningOffset >= targetTop) { firstVisible = i; foundFirst = true; }
    if (!foundLast && runningOffset >= targetBottom) { lastVisible = i; foundLast = true; }
  }
  const rawStart = Math.max(pinnedEndRow + 1, firstVisible - ET_VIRTUAL_OVERSCAN_ROWS);
  const windowStart = expandWindowStartForMerges(sheet.merges, pinnedEndRow, rawStart);
  const windowEnd = Math.min(totalRows, Math.max(windowStart, lastVisible + ET_VIRTUAL_OVERSCAN_ROWS));
  let topPadPx = 0;
  for (let i = pinnedEndRow + 1; i < windowStart; i += 1) topPadPx += rowHeightsPx[i] ?? 0;
  let bottomPadPx = 0;
  for (let i = windowEnd + 1; i <= totalRows; i += 1) bottomPadPx += rowHeightsPx[i] ?? 0;
  return { pinnedEndRow, windowStart, windowEnd, topPadPx, bottomPadPx };
}

function createVirtualSpacerRowElement(kind: "top" | "bottom", colSpanCount: number, heightPx: number): HTMLTableRowElement {
  const spacerRow = document.createElement("tr");
  spacerRow.className = kind === "top" ? "et-virtual-spacer-top" : "et-virtual-spacer-bottom";
  spacerRow.dataset.etVirtualSpacer = kind;
  const safePx = Math.max(0, Math.round(heightPx));
  spacerRow.style.height = `${safePx}px`;
  if (safePx === 0) spacerRow.style.display = "none";
  const spacerCell = document.createElement("td");
  spacerCell.colSpan = Math.max(1, colSpanCount);
  spacerCell.style.cssText = `height:${safePx}px;padding:0;border:none;pointer-events:none;`;
  spacerRow.appendChild(spacerCell);
  return spacerRow;
}

function countVisibleGridColumns(sheet: EtWorksheetData, colCount: number): number {
  let visibleCols = 1;
  for (let j = 0; j < colCount; j += 1) {
    if (!sheet.hiddenCols?.[j]) visibleCols += 1;
  }
  return visibleCols;
}

function handleFillHandleDoubleClick(state: EtSpreadsheetState, sheet: EtWorksheetData): void {
  isDraggingFillHandle = false;
  fillHandleSeedRect = null;
  const seedRect = getNormalizedSelectionRect(state);
  const endRow = detectAutoFillDoubleClickEndRow(sheet, seedRect);
  if (endRow <= seedRect.maxRow) return;
  const targetRect: EtNormalizedRect = { ...seedRect, maxRow: endRow };
  if (isEtCellEditLockedBySessionRole() || isEtRectLockedForActiveRole(sheet, targetRect)) {
    showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
    return;
  }
  etBeforeMutateCallback?.();
  bumpEtRenderRevision();
  executeFourWaySmartAutoFillHandle(sheet, seedRect, targetRect);
  state.selectionAnchorCoord = buildCellCoordString(targetRect.minRow, targetRect.minCol);
  state.selectionEndCoord = buildCellCoordString(targetRect.maxRow, targetRect.maxCol);
  etMutateCallback?.();
  etLiveRefreshCallback?.();
}

function findVisibleCornerCellForSelection(
  tableEl: HTMLTableElement,
  sheet: EtWorksheetData,
  maxRow: number,
  maxCol: number
): HTMLTableCellElement | null {
  const cornerCoord = buildCellCoordString(maxRow, maxCol);
  const directTd = tableEl.querySelector<HTMLTableCellElement>(`td[data-coord="${cornerCoord}"]`);
  if (directTd) return directTd;
  for (const [originCoord, span] of Object.entries(sheet.merges ?? {})) {
    const originPos = parseCellCoordString(originCoord);
    if (!originPos) continue;
    const endRow = originPos.row + span.rowSpan - 1;
    const endCol = originPos.col + span.colSpan - 1;
    if (maxRow >= originPos.row && maxRow <= endRow && maxCol >= originPos.col && maxCol <= endCol) {
      return tableEl.querySelector<HTMLTableCellElement>(`td[data-coord="${originCoord}"]`);
    }
  }
  return null;
}

function syncFillHandleDotInTable(tableEl: HTMLTableElement, state: EtSpreadsheetState, sheet: EtWorksheetData): void {
  tableEl.querySelectorAll(".et-fill-handle-dot").forEach((dotNode) => dotNode.remove());
  const selRect = getNormalizedSelectionRect(state);
  const cornerTd = findVisibleCornerCellForSelection(tableEl, sheet, selRect.maxRow, selRect.maxCol);
  if (!cornerTd) return;
  const fillDot = Object.assign(document.createElement("span"), { className: "et-fill-handle-dot", title: t("et.grid.fillHandleTooltip") });
  if (isEtCellEditLockedBySessionRole()) {
    fillDot.dataset.locked = "1";
    fillDot.style.cursor = "not-allowed";
  }
  fillDot.addEventListener("mousedown", (mouseEv) => {
    mouseEv.preventDefault();
    mouseEv.stopPropagation();
    const latestRect = getNormalizedSelectionRect(state);
    if (isEtCellEditLockedBySessionRole() || isEtRectLockedForActiveRole(sheet, latestRect)) {
      isDraggingFillHandle = false;
      fillHandleSeedRect = null;
      showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
      return;
    }
    isDraggingFillHandle = true;
    fillHandleSeedRect = { ...latestRect };
  });
  fillDot.addEventListener("dblclick", (dblEv) => {
    dblEv.preventDefault();
    dblEv.stopPropagation();
    handleFillHandleDoubleClick(state, sheet);
  });
  cornerTd.appendChild(fillDot);
}

function populateVirtualizedTbody(
  tbody: HTMLTableSectionElement,
  range: VirtualGridWindowRange,
  colCount: number,
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  coveredSet: Set<string>,
  table: HTMLTableElement,
  onSelectRange: (startCoord: string, endCoord: string) => void,
  commitAndMoveFocus: (coord: string, value: string, moveDir: EtCommitMoveDirection) => void
): void {
  tbody.replaceChildren();
  const colSpanCount = countVisibleGridColumns(sheet, colCount);
  for (let i = 1; i <= range.pinnedEndRow; i += 1) {
    tbody.appendChild(createGridRowElement(i, colCount, state, coveredSet, table, onSelectRange, commitAndMoveFocus));
  }
  tbody.appendChild(createVirtualSpacerRowElement("top", colSpanCount, range.topPadPx));
  for (let i = range.windowStart; i <= range.windowEnd; i += 1) {
    tbody.appendChild(createGridRowElement(i, colCount, state, coveredSet, table, onSelectRange, commitAndMoveFocus));
  }
  tbody.appendChild(createVirtualSpacerRowElement("bottom", colSpanCount, range.bottomPadPx));
}

function scrollVirtualContainerToRow(
  scrollWrap: HTMLElement,
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  currentRange: VirtualGridWindowRange | null,
  targetRow: number,
  renderSlice: () => void
): void {
  if (!currentRange || targetRow <= currentRange.pinnedEndRow) return;
  if (targetRow >= currentRange.windowStart && targetRow <= currentRange.windowEnd) return;
  let offsetBefore = 0;
  for (let i = currentRange.pinnedEndRow + 1; i < targetRow; i += 1) {
    if (!shouldHideRowByAutoFilter(sheet, i, state)) offsetBefore += sheet.rowHeights?.[i] ?? MIN_ROW_HEIGHT_PX;
  }
  scrollWrap.scrollTop = Math.max(0, offsetBefore - MIN_ROW_HEIGHT_PX * 2);
  renderSlice();
}

function mountGridTbodyAndVirtualController(
  scrollWrap: HTMLElement,
  table: HTMLTableElement,
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  bounds: { rowCount: number; colCount: number },
  onSelectRange: (startCoord: string, endCoord: string) => void,
  commitAndMoveFocus: (coord: string, value: string, moveDir: EtCommitMoveDirection) => void
): VirtualGridController {
  const pageGuides = computeSheetPageBreakGuides(sheet, bounds.rowCount, bounds.colCount);
  const coveredSet = buildCoveredMergeSet(sheet.merges);
  const tbody = document.createElement("tbody");
  const isVirtualized = bounds.rowCount > ET_VIRTUAL_ROW_THRESHOLD;
  let currentRange: VirtualGridWindowRange | null = null;

  const renderVirtualSlice = (): void => {
    activePageBreakGuidesCache = pageGuides;
    currentRange = computeVirtualWindowRange(state, sheet, bounds.rowCount, scrollWrap.scrollTop, scrollWrap.clientHeight);
    populateVirtualizedTbody(tbody, currentRange, bounds.colCount, state, sheet, coveredSet, table, onSelectRange, commitAndMoveFocus);
    activePageBreakGuidesCache = null;
    highlightSelectionCellsInDom(table, state);
  };

  if (!isVirtualized) {
    activePageBreakGuidesCache = pageGuides;
    for (let i = 1; i <= bounds.rowCount; i += 1) {
      tbody.appendChild(createGridRowElement(i, bounds.colCount, state, coveredSet, table, onSelectRange, commitAndMoveFocus));
    }
    activePageBreakGuidesCache = null;
  } else {
    renderVirtualSlice();
    scrollWrap.addEventListener("scroll", () => {
      const probe = computeVirtualWindowRange(state, sheet, bounds.rowCount, scrollWrap.scrollTop, scrollWrap.clientHeight);
      if (!currentRange || probe.windowStart !== currentRange.windowStart || probe.windowEnd !== currentRange.windowEnd) renderVirtualSlice();
    });
  }
  table.appendChild(tbody);
  return {
    syncWindowOnScroll: () => { if (!isVirtualized) return false; renderVirtualSlice(); return true; },
    ensureRowInWindow: (targetRow: number) => {
      if (isVirtualized) scrollVirtualContainerToRow(scrollWrap, state, sheet, currentRange, targetRow, renderVirtualSlice);
    },
    refreshFillHandleDot: () => syncFillHandleDotInTable(table, state, sheet)
  };
}

function buildScrollableGridTableArea(
  table: HTMLTableElement,
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  onSelectRange: (startCoord: string, endCoord: string) => void,
  onUpdateCell: (coord: string, value: string) => void
): { scrollWrap: HTMLElement; virtualCtrl: VirtualGridController } {
  const scrollWrap = Object.assign(document.createElement("div"), { className: "et-grid-scroll" });
  scrollWrap.style.cssText = "outline:none;flex:1;overflow:auto;";
  const commitAndMoveFocus = createCellCommitAndMoveHandler(state, sheet, onSelectRange, onUpdateCell);
  bindGridKeyboardNavigationAndDirectType(scrollWrap, table, state, onSelectRange, commitAndMoveFocus);
  bindRichClipboardEventsOnGrid(
    scrollWrap,
    state,
    sheet,
    () => getNormalizedSelectionRect(state),
    buildAllSheetsCellMap(state),
    () => onSelectRange(state.selectedCoord, state.selectionEndCoord),
    () => etBeforeMutateCallback?.(),
    () => { bumpEtRenderRevision(); etMutateCallback?.(); },
    () => {
      if (!isEtCellEditLockedBySessionRole()) return false;
      showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
      return true;
    }
  );
  buildGridTableHeaderAndCols(table, state, sheet, onSelectRange);
  const bounds = computeDynamicSheetGridBounds(sheet);
  const virtualCtrl = mountGridTbodyAndVirtualController(scrollWrap, table, state, sheet, bounds, onSelectRange, commitAndMoveFocus);
  bindGridTableMouseUp(table, state, sheet, onSelectRange);
  highlightSelectionCellsInDom(table, state);
  scrollWrap.appendChild(table);
  return { scrollWrap, virtualCtrl };
}

export function syncEtSelectionInPlace(rootEl: ParentNode, state: EtSpreadsheetState): boolean {
  const viewport = rootEl.querySelector<HTMLElement>(".et-viewport");
  if (!viewport) return false;
  if (viewport.dataset.etRevision !== String(etRenderRevision)) return false;
  if (viewport.dataset.sheetIdx !== String(state.activeSheetIndex)) return false;
  if (viewport.querySelector(".et-inline-cell-editor")) return false;
  const tableEl = viewport.querySelector<HTMLTableElement>("table.et-grid-table");
  if (!tableEl) return false;

  const sheet = getActiveWorksheet(state);
  const virtualCtrl = virtualGridByViewport.get(viewport);
  const activePos = parseCellCoordString(state.selectedCoord);
  if (virtualCtrl && activePos) {
    virtualCtrl.ensureRowInWindow(activePos.row);
  }
  highlightSelectionCellsInDom(tableEl, state);
  virtualCtrl?.refreshFillHandleDot();

  const nameBox = viewport.querySelector<HTMLInputElement>("input.et-name-box");
  if (nameBox && (typeof document === "undefined" || document.activeElement !== nameBox)) {
    nameBox.value = formatSelectionNameBoxDisplay(state);
  }
  const formulaInput = viewport.querySelector<HTMLInputElement>("input.et-formula-input");
  if (formulaInput && (typeof document === "undefined" || document.activeElement !== formulaInput)) {
    formulaInput.value = formatCellRawForEditorEcho(sheet, state.selectedCoord);
  }
  syncEtCellTypographyToRibbon(state);
  return true;
}

function buildMiddleGridAndSidePanesRow(
  table: HTMLTableElement,
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  onSelectRange: (startCoord: string, endCoord: string) => void,
  onUpdateCell: (coord: string, value: string) => void
): { middleRow: HTMLElement; scrollWrap: HTMLElement; virtualCtrl: VirtualGridController } {
  const middleRow = Object.assign(document.createElement("div"), { className: "et-middle-body-row" });
  middleRow.style.cssText = "display:flex;flex:1;min-height:0;overflow:hidden;position:relative;";
  if (isEtNavPaneOpen()) {
    middleRow.appendChild(
      renderEtNavigationPaneDom(
        state,
        state.definedNames ?? {},
        (sheetIdx, coord) => {
          if (state.activeSheetIndex !== sheetIdx) bumpEtRenderRevision();
          state.activeSheetIndex = sheetIdx;
          state.selectionAnchorCoord = coord;
          onSelectRange(coord, coord);
        },
        () => { bumpEtRenderRevision(); setEtNavPaneOpen(false); onSelectRange(state.selectedCoord, state.selectionEndCoord); }
      )
    );
  }
  const { scrollWrap, virtualCtrl } = buildScrollableGridTableArea(table, state, sheet, onSelectRange, onUpdateCell);
  middleRow.appendChild(scrollWrap);
  const activePivot = sheet.runtimeObjects?.pivotTables[0];
  if (activePivot && isPivotTaskPaneOpen) {
    middleRow.appendChild(
      renderPivotFieldListTaskPane(
        state,
        sheet,
        activePivot,
        () => { bumpEtRenderRevision(); etMutateCallback?.(); onSelectRange(state.selectedCoord, state.selectionEndCoord); },
        () => { bumpEtRenderRevision(); isPivotTaskPaneOpen = false; onSelectRange(state.selectedCoord, state.selectionEndCoord); },
        () => etBeforeMutateCallback?.()
      )
    );
  }
  return { middleRow, scrollWrap, virtualCtrl };
}

function mountEtOverlaysAndTabs(
  viewport: HTMLElement,
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  onSelectRange: (startCoord: string, endCoord: string) => void
): void {
  if (isEtChartVisible) {
    viewport.appendChild(
      buildDynamicEtChartCard(
        sheet,
        currentEtChartKind,
        () => { activeFocusedFloatingKind = "chart"; etContextCallback?.(["CT_ChartTools"]); },
        () => {
          isEtChartVisible = false;
          activeFocusedFloatingKind = null;
          etContextCallback?.(resolveEtContextualTabsForSelection(sheet, state.selectedCoord));
          etLiveRefreshCallback?.();
        },
        state.sheets,
        state.definedNames
      )
    );
  }
  const floatingTray = renderFloatingObjectsAndSlicersOverlay(
    sheet,
    (tabIds, focusedKind) => { activeFocusedFloatingKind = focusedKind; etContextCallback?.(tabIds); },
    (colIdx, hiddenSet) => {
      if (!isEtCustomFilterSessionIsolated()) etBeforeMutateCallback?.();
      hiddenFilterValuesByCol[colIdx] = hiddenSet;
      const hasAnyActiveFilter =
        Object.values(hiddenFilterValuesByCol).some((setObj) => setObj.size > 0) ||
        Object.keys(sheet.autoFilterCustomByCol ?? {}).length > 0;
      isAutoFilterEnabled = hasAnyActiveFilter || Boolean(sheet.isAutoFilterEnabled);
      recomputeSheetFilterHiddenRowsAndSync(state, sheet);
      onSelectRange(state.selectedCoord, state.selectionEndCoord);
    },
    {
      onBeforeMutate: () => etBeforeMutateCallback?.(),
      onMutate: () => etMutateCallback?.()
    }
  );
  if (floatingTray) viewport.appendChild(floatingTray);
  viewport.appendChild(buildSheetTabsBar(state, () => onSelectRange(state.selectedCoord, state.selectionEndCoord)));
}

function applyViewportTableAppearance(table: HTMLTableElement, sheet: EtWorksheetData): void {
  if (!isShowingHeadings) table.classList.add("et-hide-headings");
  if (isReadingSpotlight) table.classList.add("et-reading-spotlight");
  if (sheet.printSetup?.showPageBreaks || sheet.runtimeObjects?.pageBreakPreview) table.classList.add("et-page-break-preview");
  if (etZoomPercent !== 100) table.style.zoom = `${etZoomPercent}%`;
}

function createGuardedFormulaBarCommitHandler(
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  onUpdateCell: (coord: string, value: string) => void
): (coord: string, nextVal: string) => void {
  return (coord: string, nextVal: string): void => {
    if (isEtCellEditLockedBySessionRole()) {
      showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
      return;
    }
    if (isEtCellLockedForActiveRole(sheet, coord)) {
      showCommandExecutionToast(t("et.sheets.protectedCannotEditCellToast", { sheetName: sheet.sheetName }));
      return;
    }
    const dvCheck = checkCellDataValidationBeforeCommit(sheet, coord, nextVal, buildAllSheetsCellMap(state), state.definedNames);
    if (!dvCheck.allowed) {
      showCommandExecutionToast(dvCheck.message ?? (isEnglishLocale() ? "Input value failed data validation" : "输入值未通过数据有效性校验"));
      return;
    }
    if (dvCheck.isWarning && dvCheck.message) showCommandExecutionToast(`⚠️ ${dvCheck.message}`);
    etBeforeMutateCallback?.();
    const prevHeaderVal = sheet.cells[coord] ?? "";
    applyBatchCommitOrSingleCellInput(sheet, state, getNormalizedSelectionRect(state), coord, nextVal, "none");
    syncTableHeaderRenameAcrossWorkbook(state.sheets, sheet, coord, prevHeaderVal, sheet.cells[coord] ?? "", state.definedNames);
    onUpdateCell(coord, sheet.cells[coord] ?? "");
  };
}

function bindEtCanvasRuntimeCallbacks(
  state: EtSpreadsheetState,
  onSelectRange: (startCoord: string, endCoord: string) => void,
  onContextChange?: (tabIds: string[]) => void,
  onBeforeMutate?: () => void,
  onMutate?: () => void
): void {
  etContextCallback = onContextChange;
  etBeforeMutateCallback = onBeforeMutate;
  etMutateCallback = () => { bumpEtRenderRevision(); onMutate?.(); };
  etLiveRefreshCallback = () => onSelectRange(state.selectedCoord, state.selectionEndCoord);
  ensureGlobalFlushActiveCellEditListener();
  preloadEtAuxResources();
  syncDefaultWorksheetNamesToLocale(state);
  syncEtCellTypographyToRibbon(state);
}

export function renderEtSpreadsheetCanvas(
  state: EtSpreadsheetState,
  onSelectRange: (startCoord: string, endCoord: string) => void,
  onUpdateCell: (coord: string, value: string) => void,
  onContextChange?: (tabIds: string[]) => void,
  onBeforeMutate?: () => void,
  onMutate?: () => void
): HTMLElement {
  bindEtCanvasRuntimeCallbacks(state, onSelectRange, onContextChange, onBeforeMutate, onMutate);
  const sheet = getActiveWorksheet(state);
  syncStateViewPrefsToModule(state, sheet);
  const viewport = Object.assign(document.createElement("div"), { className: "et-viewport" });
  viewport.style.position = "relative";
  viewport.dataset.etRevision = String(etRenderRevision);
  viewport.dataset.sheetIdx = String(state.activeSheetIndex);
  const table = Object.assign(document.createElement("table"), { className: "et-grid-table" });
  applyViewportTableAppearance(table, sheet);

  const guardedCommit = createGuardedFormulaBarCommitHandler(state, sheet, onUpdateCell);
  const dynBounds = computeDynamicSheetGridBounds(sheet);
  const findBarEl = buildEtFindReplaceBar(
    state,
    Math.max(GRID_ROW_COUNT, dynBounds.rowCount),
    Math.max(GRID_COL_COUNT, dynBounds.colCount),
    () => table,
    (focusCoord) => onSelectRange(focusCoord ?? state.selectedCoord, focusCoord ?? state.selectionEndCoord),
    () => etBeforeMutateCallback?.(),
    () => { bumpEtRenderRevision(); etMutateCallback?.(); }
  );
  viewport.appendChild(findBarEl);
  const formulaBarEl = buildFormulaBar(state, () => table, onSelectRange, guardedCommit);
  if (!isShowingFormulaBar) formulaBarEl.style.display = "none";
  viewport.appendChild(formulaBarEl);
  const { middleRow, scrollWrap, virtualCtrl } = buildMiddleGridAndSidePanesRow(table, state, sheet, onSelectRange, onUpdateCell);
  virtualGridByViewport.set(viewport, virtualCtrl);
  viewport.appendChild(middleRow);
  buildSheetWatermarkAndTraceOverlays(viewport, table, sheet);
  mountEtOverlaysAndTabs(viewport, state, sheet, onSelectRange);
  window.requestAnimationFrame(() => { if (document.activeElement === document.body) scrollWrap.focus({ preventScroll: true }); });
  return viewport;
}

export function getEtViewRuntimeSnapshot(): {
  showFormulaBar: boolean;
  showHeadings: boolean;
  readingSpotlight: boolean;
  zoomPercent: number;
} {
  return {
    showFormulaBar: isShowingFormulaBar,
    showHeadings: isShowingHeadings,
    readingSpotlight: isReadingSpotlight,
    zoomPercent: etZoomPercent
  };
}

export function setFocusedEtFloatingObjectKind(kind: EtFloatingObjectKind | "slicer" | null): void {
  activeFocusedFloatingKind = kind;
}

export function computeActiveEtContextualTabs(state: EtSpreadsheetState): string[] {
  const sheet = getActiveWorksheet(state);
  const chartExtra = isEtChartVisible && activeFocusedFloatingKind === "chart" ? ["CT_ChartTools"] : [];
  const baseTabs = resolveEtContextualTabsForSelection(sheet, state.selectedCoord, activeFocusedFloatingKind);
  return Array.from(new Set([...chartExtra, ...baseTabs]));
}
