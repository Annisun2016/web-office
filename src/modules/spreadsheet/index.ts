/**
 * 电子表格组件 (Spreadsheet / ET) 模块入口
 */
export {
  EtSparseMatrixEngine,
  MAX_ET_ROWS,
  MAX_ET_COLS
} from "../../engines/EtSparseMatrixEngine";

export type {
  EtCellValue,
  IEtCellAtom,
  IEtGridRange
} from "../../engines/EtSparseMatrixEngine";

export {
  EtCellCursorEnumerator
} from "../../engines/EtCellCursorEnumerator";

export type {
  IEtCursorOptions
} from "../../engines/EtCellCursorEnumerator";

export {
  EtCellAtomVariety
} from "../../engines/EtCellAtomVariety";

export type {
  IEtCommentAtom,
  IEtSparklineAtom,
  IEtHyperlinkAtom,
  IEtRichTextRun,
  IEtCellVarietyProps
} from "../../engines/EtCellAtomVariety";

export {
  EtMergeCellMatrix
} from "../../engines/EtMergeCellMatrix";

export {
  EtFormulaRpnCompiler
} from "../../engines/EtFormulaRpnCompiler";

export type {
  RpnTokenType,
  IRpnToken
} from "../../engines/EtFormulaRpnCompiler";

export {
  EtFormulaDependencyDag
} from "../../engines/EtFormulaDependencyDag";

export {
  EtCalcBreakManager
} from "../../engines/EtCalcBreakManager";

export type {
  IEtCalcTask
} from "../../engines/EtCalcBreakManager";

export {
  EtHugeSheetDependencyMode,
  HUGE_MODE_CELL_THRESHOLD,
  HUGE_BLOCK_SIZE
} from "../../engines/EtHugeSheetDependencyMode";

export type {
  FmlaRegionMode
} from "../../engines/EtHugeSheetDependencyMode";

export {
  EtSpillRangeEngine
} from "../../engines/EtSpillRangeEngine";

export type {
  IEtSpillResult
} from "../../engines/EtSpillRangeEngine";

export {
  EtDynamicArrayFunctions
} from "../../engines/EtDynamicArrayFunctions";

export type {
  DynamicArrayValue
} from "../../engines/EtDynamicArrayFunctions";

export {
  EtSpillReferenceOperator
} from "../../engines/EtSpillReferenceOperator";

export {
  EtRmbCapitalEngine
} from "../../engines/EtRmbCapitalEngine";

export {
  EtIdCardVerificationEngine
} from "../../engines/EtIdCardVerificationEngine";

export type {
  IEtIdCardInfo
} from "../../engines/EtIdCardVerificationEngine";

export {
  EtCrossTableVerification
} from "../../engines/EtCrossTableVerification";

export type {
  LookupValue,
  ICrossTableDiff
} from "../../engines/EtCrossTableVerification";

export {
  EtPivotCache
} from "../../engines/EtPivotCache";

export type {
  PivotScalarValue
} from "../../engines/EtPivotCache";

export {
  EtPivotTableEngine
} from "../../engines/EtPivotTableEngine";

export type {
  PivotSummaryType,
  IPivotTableConfig,
  IPivotGridResult
} from "../../engines/EtPivotTableEngine";

export {
  EtPivotSlicerEngine
} from "../../engines/EtPivotSlicerEngine";

export {
  EtConditionalFormatEngine
} from "../../engines/EtConditionalFormatEngine";

export type {
  EtConditionRuleType,
  IEtConditionRule
} from "../../engines/EtConditionalFormatEngine";

export {
  EtDataBarAndColorScale
} from "../../engines/EtDataBarAndColorScale";

export type {
  IRgbColor,
  IEtDataBarResult
} from "../../engines/EtDataBarAndColorScale";

export {
  EtIconSetAndFormulaRule
} from "../../engines/EtIconSetAndFormulaRule";

export type {
  EtIconSetType,
  IEtIconThreshold
} from "../../engines/EtIconSetAndFormulaRule";

export {
  EtSheetManager
} from "../../engines/EtSheetManager";

export type {
  SheetVisibility,
  IEtSheetMetadata
} from "../../engines/EtSheetManager";

export {
  Et3DReferenceResolver
} from "../../engines/Et3DReferenceResolver";

export type {
  IEt3DReferenceParsed
} from "../../engines/Et3DReferenceResolver";

export {
  EtSheetProtectionEngine
} from "../../engines/EtSheetProtectionEngine";

export type {
  IEtProtectionOptions
} from "../../engines/EtSheetProtectionEngine";

export {
  EtStylesCascadeResolver
} from "../../engines/EtStylesCascadeResolver";

export type {
  IEtResolvedStyle
} from "../../engines/EtStylesCascadeResolver";

export {
  EtSharedStringsCodec
} from "../../engines/EtSharedStringsCodec";

export type {
  ISstEntry
} from "../../engines/EtSharedStringsCodec";

export {
  EtXlsxWorkbookCodec
} from "../../engines/EtXlsxWorkbookCodec";

export type {
  IEtWorkbookXmlSnapshot
} from "../../engines/EtXlsxWorkbookCodec";

export {
  EtDeepParityDispatch
} from "../../engines/EtDeepParityDispatch";

export {
  EtGridLayerRenderer
} from "../../engines/EtGridLayerRenderer";

export type {
  GridLayerIndex,
  IDirtyRegion,
  IRenderCellPayload,
  ISelectionHighlight
} from "../../engines/EtGridLayerRenderer";

export {
  EtFreezePanesEngine
} from "../../engines/EtFreezePanesEngine";

export type {
  IQuadrantRect,
  IFreezeConfig
} from "../../engines/EtFreezePanesEngine";

export {
  EtAutoFillEngine
} from "../../engines/EtAutoFillEngine";

export type {
  FillSeriesType,
  ISeriesPattern
} from "../../engines/EtAutoFillEngine";

export {
  EtColumnAutoFitEngine,
  MIN_AUTO_COL_WIDTH,
  MAX_AUTO_COL_WIDTH
} from "../../engines/EtColumnAutoFitEngine";

export {
  EtGoalSeekSolver
} from "../../engines/EtGoalSeekSolver";

export type {
  IGoalSeekOptions,
  IGoalSeekResult
} from "../../engines/EtGoalSeekSolver";

export {
  EtTextToColumnsEngine
} from "../../engines/EtTextToColumnsEngine";

export type {
  IDelimitedOptions,
  IFixedWidthOptions,
  TextToColumnsOptions
} from "../../engines/EtTextToColumnsEngine";

export {
  EtDuplicatesCleanerEngine
} from "../../engines/EtDuplicatesCleanerEngine";

export type {
  CleanScalarValue,
  IDuplicateCleanReport
} from "../../engines/EtDuplicatesCleanerEngine";

export {
  EtCanvasEngineBridge
} from "../../engines/EtCanvasEngineBridge";

export type {
  IEtBridgeSheetState,
  IEtCellVisualOverlay,
  IEtFreezeCellLayout
} from "../../engines/EtCanvasEngineBridge";

export {
  EtDataValidationEngine
} from "../../engines/EtDataValidationEngine";

export type {
  DataValidationType,
  ValidationOperator,
  ErrorAlertStyle,
  IDataValidationRule,
  IValidationResult
} from "../../engines/EtDataValidationEngine";

export {
  EtHomeTabCommandDispatcher
} from "../../engines/EtHomeTabCommandDispatcher";

export type {
  IEtSheetHomeContext
} from "../../engines/EtHomeTabCommandDispatcher";

export {
  EtInsertTabCommandDispatcher
} from "../../engines/EtInsertTabCommandDispatcher";

export type {
  IEtSheetInsertContext,
  IEtInsertedShape,
  IEtInsertedChart,
  IEtInsertedPivotTable,
  IEtInsertedTable
} from "../../engines/EtInsertTabCommandDispatcher";

export {
  EtLayoutTabCommandDispatcher
} from "../../engines/EtLayoutTabCommandDispatcher";

export type {
  IEtSheetLayoutContext,
  IEtSheetLayoutSettings,
  IEtSheetPaginationSettings,
  IEtSheetThemeSettings,
  PageOrientationType,
  PageSizeType,
  IPageMargins
} from "../../engines/EtLayoutTabCommandDispatcher";

export {
  EtFormulasTabCommandDispatcher
} from "../../engines/EtFormulasTabCommandDispatcher";

export type {
  IEtSheetFormulasContext,
  IEtTracedArrow,
  IEtFormulaErrorItem
} from "../../engines/EtFormulasTabCommandDispatcher";

export {
  EtDataTabCommandDispatcher
} from "../../engines/EtDataTabCommandDispatcher";

export type {
  IEtSheetDataContext,
  IEtOutlineGroupItem,
  IEtExternalDataSource
} from "../../engines/EtDataTabCommandDispatcher";

export {
  EtReviewTabCommandDispatcher
} from "../../engines/EtReviewTabCommandDispatcher";

export type {
  IEtSheetReviewContext,
  IEtAllowEditRange
} from "../../engines/EtReviewTabCommandDispatcher";

export {
  EtViewTabCommandDispatcher
} from "../../engines/EtViewTabCommandDispatcher";

export type {
  IEtSheetViewContext,
  IEtFreezeState,
  EtSheetViewMode,
  EtWindowArrangement
} from "../../engines/EtViewTabCommandDispatcher";

export {
  EtToolsTabCommandDispatcher
} from "../../engines/EtToolsTabCommandDispatcher";

export type {
  IEtSheetToolsContext,
  IEtMacroScript,
  IEtDbExportConfig
} from "../../engines/EtToolsTabCommandDispatcher";

export {
  EtWorkSpaceTabCommandDispatcher
} from "../../engines/EtWorkSpaceTabCommandDispatcher";

export type {
  IEtSheetWorkSpaceContext
} from "../../engines/EtWorkSpaceTabCommandDispatcher";

export {
  EtSecurityTabCommandDispatcher
} from "../../engines/EtSecurityTabCommandDispatcher";

export type {
  IEtSheetSecurityContext,
  EtSecretLevel,
  EtEncryptionStandard
} from "../../engines/EtSecurityTabCommandDispatcher";

export {
  EtProofreadTabCommandDispatcher
} from "../../engines/EtProofreadTabCommandDispatcher";

export type {
  IEtSheetProofreadContext
} from "../../engines/EtProofreadTabCommandDispatcher";

export {
  EtPivotContextTabDispatcher
} from "../../engines/EtPivotContextTabDispatcher";

export type {
  IEtPivotContextState,
  PivotReportLayoutType
} from "../../engines/EtPivotContextTabDispatcher";

export {
  EtTableToolTabDispatcher
} from "../../engines/EtTableToolTabDispatcher";

export type {
  IEtTableToolContext
} from "../../engines/EtTableToolTabDispatcher";

export {
  EtSlicerOptionsTabDispatcher
} from "../../engines/EtSlicerOptionsTabDispatcher";

export type {
  IEtSlicerOptionsContext
} from "../../engines/EtSlicerOptionsTabDispatcher";

export {
  EtSparklineToolsTabDispatcher
} from "../../engines/EtSparklineToolsTabDispatcher";

export type {
  IEtSparklineToolsContext,
  EtSparklineKind
} from "../../engines/EtSparklineToolsTabDispatcher";

export {
  EtChartToolsTabDispatcher
} from "../../engines/EtChartToolsTabDispatcher";

export type {
  IEtChartToolsContext
} from "../../engines/EtChartToolsTabDispatcher";

export {
  EtDrawingAndGraphicTabDispatcher
} from "../../engines/EtDrawingAndGraphicTabDispatcher";

export type {
  IEtDrawingAndGraphicContext
} from "../../engines/EtDrawingAndGraphicTabDispatcher";

export {
  EtTextToolTabDispatcher
} from "../../engines/EtTextToolTabDispatcher";

export type {
  IEtTextToolContext
} from "../../engines/EtTextToolTabDispatcher";

export {
  EtPictureToolTabDispatcher
} from "../../engines/EtPictureToolTabDispatcher";

export type {
  IEtPictureToolContext
} from "../../engines/EtPictureToolTabDispatcher";

export {
  EtEquationToolsTabDispatcher
} from "../../engines/EtEquationToolsTabDispatcher";

export type {
  IEtEquationToolsContext,
  EtEquationFormatMode
} from "../../engines/EtEquationToolsTabDispatcher";

export {
  EtDevelopAndPremiumTabDispatcher
} from "../../engines/EtDevelopAndPremiumTabDispatcher";

export type {
  IEtDevelopAndPremiumContext,
  EtFormControlKind
} from "../../engines/EtDevelopAndPremiumTabDispatcher";

export {
  EtContextMenuSchema
} from "../../engines/EtContextMenuSchema";

export type {
  EtContextMenuCategory,
  IEtContextMenuItem,
  IEtContextMenuQueryState
} from "../../engines/EtContextMenuSchema";

export {
  EtContextMenuDispatcher
} from "../../engines/EtContextMenuDispatcher";

export type {
  IEtContextMenuRuntime
} from "../../engines/EtContextMenuDispatcher";

export {
  EtRibbonInventoryAuditor
} from "../../engines/EtRibbonInventoryAuditor";

export type {
  IEtTabAuditInfo
} from "../../engines/EtRibbonInventoryAuditor";

export {
  renderEtSpreadsheetCanvas
} from "../../engines/EtSpreadsheetCanvas";

export {
  computeDynamicSpillProjectionMap,
  evaluateFormulaCellWithAst,
  evaluateFormulaRawValueWithAst,
  parseCellCoordString,
  buildCellCoordString
} from "../../engines/EtFormulaEvaluator";

export {
  executeEtDirectionalOrSequenceFill,
  executeEtGranularMergeCommand,
  relocateFormulaForStructuralShift,
  shiftSheetCellsMergesAndFormulas
} from "../../engines/EtMergeAndFillExtras";

export {
  evaluateConditionalStatFunctions,
  evaluateModernLookupFunctions
} from "../../engines/EtExtendedFunctions";

export {
  exportEtSheetsToXlsxBytes,
  importXlsxBytesToEtSheets
} from "../../engines/XlsxCodec";

export {
  dispatchThroughEtUnifiedBus,
  getEtUnifiedBusStore,
  listRegisteredEtBusTabs
} from "../../engines/EtRuntimeCommandBus";

export type {
  IEtBusDispatchOutcome,
  IEtUnifiedBusContexts
} from "../../engines/EtRuntimeCommandBus";

export {
  ensureWorksheetRuntimeObjects,
  isCoordInsideRangeString,
  mapObjectKindToContextualTabs,
  resolveEtContextualTabsForSelection
} from "../../engines/EtContextualTabActivator";

export type {
  EtFloatingObjectKind,
  EtVisualCondRuleMode,
  IEtRuntimeConditionalRule,
  IEtRuntimeFloatingObject,
  IEtRuntimePivotEntry,
  IEtRuntimeSlicerEntry,
  IEtRuntimeSparklineEntry,
  IEtRuntimeTableEntry,
  IEtWorksheetRuntimeObjects
} from "../../engines/EtContextualTabActivator";

export {
  checkCellDataValidationBeforeCommit,
  materializePivotTableIntoSheet,
  openAdvancedTextToColumnsWizardDialog,
  openConditionalFormatManagerDialog,
  openDataValidationDialog,
  openGoalSeekDialog,
  openNameManagerDialog,
  openPageAndPrintSetupDialog,
  renderPivotFieldListTaskPane
} from "../../engines/EtCoreDialogsAndTaskPanes";

export {
  collectWorkbookNavigationItems,
  isEtNavPaneOpen,
  pinOrUnpinEtQatCommand,
  renderEtNavigationPaneDom,
  resolveEtQuickAccessToolbarItems,
  setEtNavPaneOpen,
  toggleEtNavPaneOpen
} from "../../engines/EtQatAndNavigationPane";

export type {
  IEtNavigationTreeNode
} from "../../engines/EtQatAndNavigationPane";

export {
  OFFICIAL_ET_BUNDLE_SHORTCUTS,
  buildSmartAutoSumFormula,
  cycleFormulaReferenceLock,
  executeFillDownOnSelection,
  executeFillRightOnSelection,
  handleEtNativeShortcut
} from "../../engines/EtShortcutsEngine";

export type {
  IEtShortcutHostCallbacks
} from "../../engines/EtShortcutsEngine";

export {
  computeSelectionAggregateMetrics,
  formatAggregateBadgesText,
  getEtStatusMetricVisibility,
  toggleEtStatusMetricVisibility
} from "../../engines/EtStatusBarAggregator";

export type {
  EtStatusMetricKey,
  IEtStatusAggregateMetrics,
  IEtStatusMetricVisibility
} from "../../engines/EtStatusBarAggregator";

export {
  evaluateComprehensiveEtFunction,
  isSupportedEtFunction,
  listSupportedEtFunctionNames
} from "../../engines/EtComprehensiveFunctions";

export {
  applyInterchangeGridToSheet,
  buildRichClipboardPayloadFromRange,
  convertPlainClipboardTextToGrid,
  parseHtmlClipboardToGrid,
  parseRfc4180DelimitedGrid,
  serializeGridToDelimitedText
} from "../../engines/EtClipboardRichInterop";

export type {
  EtRichPasteMode,
  IEtInterchangeCell,
  IEtInterchangeGrid
} from "../../engines/EtClipboardRichInterop";
