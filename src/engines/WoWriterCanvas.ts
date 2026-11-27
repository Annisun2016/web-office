import { showCommandExecutionToast, showNativeDialogModal, syncCheckedSubitemIds } from "../components/RibbonPopupMenu";
import { syncRibbonToggleAndDynamicStates } from "../components/Ribbon";
import { syncRibbonTypographyState } from "../components/WoEditableComboBox";
import { isEnglishLocale, onLocaleChange, t } from "../i18n";
import {
  activateWriterFormatPainter,
  bindWriterInteractiveOverlays,
  clearFormatPainterState,
  closeWriterFloatingOverlays
} from "../components/WriterFloatingOverlays";
import {
  CHINESE_FONT_SIZE_LIST,
  DEFAULT_FONT_SIZE_PT,
  MAX_WRITER_FONT_SIZE_PT,
  computeSteppedFontSizePt,
  formatFontSizePtDisplay,
  validateAndParseFontSizeInput
} from "./FontSizeScale";
import {
  applyChineseTypographyExtras,
  applyInsertRichModalCommands,
  applyParagraphAdvancedActions,
  applyReviewAndViewExtras,
  handleWriterCutCopyPaste
} from "./WriterAdvancedCommands";
import {
  buildWriterFindReplacePanel,
  openWriterFindBarAndFocus,
  refreshActiveWriterSearchIfOpen,
  registerWriterTrackChangesStateGetter
} from "./WriterFindReplaceEngine";
import { getActiveRevisionAuthorName } from "./WriterReviewConfigStore";
import {
  applyContextualObjectCommand,
  bindWriterContextualObjectObserver,
  clearWriterObjectSelectionOverlays,
  disposeWriterObjectListeners,
  focusWriterObjectFromPageView,
  applyObjectColorCommand,
  getActiveDrawingElement,
  getActiveTableCellElement,
  type ContextualFocusState
} from "./WriterObjectAndTableEngine";
import { applyArrangeOrSelectCommand } from "./WriterArrangeEngine";
import { applyExtendedHeaderFooterCommand } from "./WriterHeaderFooterExtras";
import { syncWriterSelectionPane } from "./WriterSelectionPane";
import { toggleDrawTableMode } from "./WriterTableToolsDialogs";
import {
  executeRealImportFromDevice,
  executeRealProofDocNumber,
  executeRealScreenGrab
} from "./WriterProofingAndMacroCommands";
import { removeTableResizeGuides } from "./WriterTableResizer";
import { removeRulerGuideLine } from "./WriterRulerTabStops";
import {
  applyUiHeaderFooterCommand,
  removeAllPageNumbers,
  applyMarginPresetByKey,
  buildHorzRulerView,
  clearVerticalRulerGuide,
  getCurrentPagePaddingCss,
  getHeaderFooterSnapshot,
  getLastCustomMarginsTwips,
  getPageMarginsTwips,
  registerHeaderFooterBandMutateListener,
  renderMultiPageGapAndHeaderFooterOverlay,
  resetHeaderFooterVariants,
  restoreSectionHeaderFooterMaps,
  saveCustomMarginsTwips,
  setHeaderFooterSeekMode,
  setHeaderFooterText,
  setPageMarginsTwips,
  syncRulerSlidersFromActiveParagraph,
  updateHeaderFooterOptions
} from "./WriterPaginationAndRuler";
import type { WriterTabUiExtra } from "./DocumentPersistence";
import { WriterTextTableConvertEngine } from "./WriterTextTableConvertEngine";
import { encodeZipStoreArchive } from "./ZipArchiveCodec";
import { exportWriterPageToVectorPdfBytes, openWriterTypoPrintPreview } from "./WriterTypoPrintPreview";
import {
  importDocxBytesToHtml,
  type DocxCustomXmlPart,
  type DocxDigitalSignatureSummary,
  type DocxEmbeddingEntry,
  type DocxExportOptions,
  type DocxHeaderFooterData,
  type DocxImportedDocument,
  type DocxSignatureFileEntry
} from "./DocxCodec";
import {
  MIME_OLE_OBJECT,
  PAPER_TWIPS_BY_KEY,
  type DocxDocGridSetup,
  type DocxDocumentProtection,
  type DocxNotesSettings,
  type DocxPageBordersSpec,
  type DocxWatermarkSpec
} from "./docx/DocxTypes";
import {
  buildChartHtml,
  defaultChartData,
  getChartOptionLabel,
  getChartTypeLabel,
  isChartOptionUnsupported,
  quickLayoutOptions,
  readChartData,
  readChartType,
  type WriterChartData,
  type WriterChartOptionKey,
  type WriterChartType
} from "./WriterChart";
import { getActiveChartElement, getActivePictureElement, setActiveChartElement } from "./WriterObjectAndTableEngine";
import {
  openChangeChartTypeDialog,
  openChartDataEditorDialog,
  openChartStylesDialog,
  openFormatChartElementDialog,
  resetChartStyleToDefault
} from "./WriterChartDialogs";
import { applyInkCommand, setInkToolColor } from "./WriterInk";
import { applySmartArtCommand } from "./WriterSmartArt";
import { runAiParaTidy, runAiProofread, runAiRefine, runAiTidySymbol } from "../ai/ProofreadWithModel";
import { runAiAllSelect } from "../ai/SelectWithModel";
import { runAiConvertToTable } from "../ai/ConvertToTableWithModel";
import { runAiWriteFormula } from "../ai/WriteFormulaWithModel";
import { runAiTableOfContents } from "../ai/TableOfContentsWithModel";
import { runAiContractReview } from "../ai/ContractReviewWithModel";
import { runAiTableStyle } from "../ai/TableStyleWithModel";
import { runAiAutoSeparatePage } from "../ai/AutoSeparatePageWithModel";
import { runAiEquationRecognition } from "../ai/EquationRecognitionWithModel";
import {
  resolveImageEditAction,
  runAiPictureEdit,
  runAiSummaryLongImage,
  runAiTextToImage
} from "../ai/ImageGenerateAndEditWithModel";
import { runAiAudioNote, runAiGenerateBid } from "../ai/AudioAndBidWithModel";
import {
  canMutateDocumentWithEmbeddedAi,
  isEmbeddedAiAllowedInCurrentSession,
  registerAiEditorWriteHooks
} from "../ai/ModelBackedControls";
import {
  canActiveEditorDownload,
  canActiveEditorPrint,
  checkActiveEditorCommandAllowed,
  getActiveEditorGranularRole,
  isWriterBodyEditLockedByPolicy,
  isWriterStructureLockedByPolicy,
  purgeResidualWriterOverlayDom
} from "../docspace/editorWatermarkAndGuards";
import {
  captureImportedDocxStylesCacheSnapshot,
  clearImportedDocxStylesCache,
  decodeBase64ToBytes,
  restoreImportedDocxStylesCacheSnapshot
} from "./docx/DocxStylesAndNumberingCodec";
import type { DocxStyleResolved } from "./docx/DocxTypes";
import { openInsertNumberDialog } from "./WriterInsertNumberDialog";
import { openInsertPageNumberDialog } from "./WriterInsertPageNumberDialog";
import { DEFAULT_LINE_NUMBERING, applyLineNumberMenuCommand, type LineNumberingState } from "./LineNumbering";
import { insertWriterBreak, resolveBreakKind } from "./WriterBreaks";
import {
  SINGLE_COLUMN,
  buildEqualColumns,
  buildPresetColumns,
  getColumnCountOf,
  resolveColumnPresetCommand,
  toTypoColumnLayout,
  type ColumnSettings
} from "./ColumnSettings";
import { openColumnsDialog } from "./WriterColumnsDialog";
import { getLineNumberingState, setLineNumberingState, toggleLineNumberSuppressAtSelection } from "./LineNumberingStore";
import { openLineNumberOptionsDialog } from "./WriterLineNumberDialog";
import { syncWriterSourceDocumentsPane } from "./WriterDocumentHost";
import { dispatchCompareAndSourceCommand } from "./WriterMergeCompareDialog";
import { getUnavailableReason } from "./WriterCommandStatus";
import {
  exportActiveOrPickedPhotoToPdf,
  getDrawingGridConfig,
  openDrawingGridDialog,
  openInsertEmbeddedObjectDialog,
  openTextToVoiceExportDialog,
  toggleTextToSpeechToolbar
} from "./WriterDrawingAndObjectDialogs";
import { applyHomeAndInsertExtraCommand } from "./WriterHomeAndInsertExtras";
import { applyEquationToolCommand } from "./WriterEquationExtras";
import { applyDevelopToolsCommand } from "./WriterDevelopToolsEngine";
import { applyMailMergeCommand } from "./WriterMailMergeEngine";
import { applyOutlineAndParaLayoutCommand } from "./WriterOutlineAndParaLayoutEngine";
import { applyPhotoLocalAndMiscCommand } from "./WriterPhotoLocalTools";
import { applyThesaurusAndSectionCommand } from "./WriterThesaurusAndSectionFeatures";
import {
  applyAutoCorrectOnSelectionInDom,
  refreshAllFieldsInPage,
  toggleAllFieldsCodeDisplay
} from "./WriterAutoCorrectAndFields";
import {
  createWriterTypoPageView,
  type HeaderFooterZone,
  type WriterTypoPageView,
  type WriterTypoPageViewHost
} from "./WriterTypoPageView";
import {
  buildTypoSectionFromPageSetup,
  getBodyWidthTw,
  type TypoGenkoConfig,
  type TypoPageBorderConfig,
  type TypoPageBorderSide,
  type TypoPageDecorations,
  type TypoPageSetupInput,
  type TypoViewPosition,
  type TypoWatermarkConfig
} from "./typo";
import {
  applyWoAlignmentOrIndentCommand,
  applyWoLineSpacingCommand,
  applyWoListCommand,
  applyWoOutlineLevelCommand,
  openParagraphSettingsDialog,
  openTabsSettingsModalDialog
} from "./WriterListAndParagraphEngine";
import {
  MAX_GRID_CHARS_PER_LINE,
  MAX_GRID_LINES_PER_PAGE,
  cmToTwips,
  createDefaultPageSetupState,
  getPresetPaperSizeCm,
  toTypoDocGrid,
  twipsToCm,
  type PageSetupDialogState,
  type PageSetupTabKey
} from "./PageSetupSettings";
import {
  isCollapsedRangeAtContainerStart,
  tryHandleStructuredWriterDelete,
  tryHandleStructuredWriterEnter
} from "./WriterKeyboardStateMachine";
import { openWriterPageSetupDialog } from "./WriterPageSetupDialog";
import { openWriterBordersAndShadingDialog } from "./WriterBordersAndShadingDialog";
import {
  applyStyleDefinitionToPage,
  captureStyleRegistrySnapshot,
  findStyleByAlias,
  findStyleDefinitionById,
  resetStyleRegistryToDefault,
  restoreStyleRegistrySnapshot,
  type WriterStyleRegistrySnapshot
} from "./StyleRegistry";
import {
  openNewOrModifyStyleDialog,
  refreshStylePaneIfOpen,
  toggleWriterStylePane
} from "./WriterStylesPaneAndDialog";
import {
  applyCaseModeToSelection,
  cycleSelectionCaseByShortcut,
  openWriterChangeCaseDialog
} from "./WriterChangeCaseDialog";
import { openWriterSortDialog } from "./WriterSortDialog";
import { registerWriterNavigationBridge } from "./WriterFindReplaceEngine";
import {
  compressOversizedPasteDataImagesInHtml,
  sanitizeUntrustedRichHtml
} from "./HtmlSanitizer";
import {
  applyUiReviewOrDocMapCommand,
  applyWriterTrackedEdit,
  bindWriterTrackChangesInterceptor,
  forceEnableWriterTrackChanges,
  isWriterShowingReviewMarkup,
  isWriterTrackChangesActive,
  registerReviewPageJumpHandler,
  setWriterTrackChangesActive,
  syncWriterReviewAndDocMapPanes
} from "./WriterReviewAndOutlineEngine";
import {
  applyUiWordToolsCommand,
  applyOfficialThmxToWriterPage,
  ensureChineseDictAndThemesLoaded,
  findOfficialThmxById,
  sortWriterTableOrParagraphs
} from "./WoWordToolsAndChineseEngine";
import {
  DEFAULT_WORDART_PALETTE,
  buildEditableWordArtHtml,
  ensureWordArtAndSegmentLoaded,
  insertInteractiveEndnoteCitation,
  segmentChineseByUnigramViterbi
} from "./WoWordArtAndSegmentEngine";
import { ensureUiEntriesMenusLoaded } from "./UiEntriesContextMenuEngine";
import {
  convertElementDomTcsc,
  ensureTcscAndSpellLoaded,
  markMisspelledEnglishWordsInDom
} from "./WoTcscAndSpellEngine";
import {
  buildInteractiveOmathNodeHtml,
  cycleOrSetEquationFont,
  ensureOmathGalleryLoaded,
  openOmathInteractiveEditorModal,
  setPageEquationsExplicitFormat,
  togglePageEquationsDisplayFormat,
  togglePageEquationsNumbering
} from "./WoOmathEquationEngine";
import { ensureRecognizeContentLoaded } from "./WoContentRecognizeAndPdfStream";
import {
  applyInlineCssToSelection,
  bindWriterSelectionTracker,
  clearFormattingInSelection,
  getCurrentWriterRange,
  insertBlockHtmlAtActiveCaret,
  insertHtmlAtActiveCaret,
  inspectActiveTypography,
  peekWriterRange,
  restoreWriterSelection,
  sanitizeLegacyNestedSpansInPage,
  setSavedWriterRange,
  unbindWriterSelectionTracker
} from "./WriterSelectionEngine";
import { exitWriterBookReadingMode } from "./WriterBookReadingModeEngine";
import {
  applyTextDirectionCss,
  readElementTextDirection,
  type TextDirectionMode,
  type TextDirectionScope
} from "./TextDirectionSettings";
import { openTextDirectionDialog } from "./WriterTextDirectionDialog";
import { applyWriterSplitWindowCommand, syncWriterSplitWindowPane } from "./WriterSplitWindow";
import { triggerInsertFileAttachment, triggerInsertTextFromFile } from "./WriterInsertFileAndAttachment";
import { openWriterFontDialogForSelection } from "./WriterFontDialogBridge";
import { openWriterTextEffectsDialog } from "./WriterTextEffectsDialog";
import {
  applyCharacterScalingPercent,
  openWriterCombineCharactersDialog,
  openWriterEncloseCharactersDialog,
  openWriterFitTextDialog,
  openWriterPhoneticGuideDialog,
  openWriterTwoLinesDialog
} from "./WriterAsianLayoutDialogs";
import { dispatchThemeAndNavigationCommands } from "./WriterThemeAndNavigationDispatch";
import { findBookmarkOrAnchorTarget } from "./WriterBookmarkAndCommentDialogs";
import { dispatchReferenceAndReviewCommands, isShowingWriterComments } from "./WriterReferenceAndReviewDispatch";
import { dispatchDeepParityCommands } from "./WriterDeepParityDispatch";
import {
  applyProtectionToPage,
  getDocProtectionFullState,
  getDocProtectionSnapshot,
  isCommandAllowedUnderProtection,
  isEditActionBlockedByProtection,
  resetDocProtectionState,
  restoreDocProtectionFromImported
} from "./WriterDocProtectionPane";
import {
  getNotesGlobalSettings,
  isNoteSeparatorVisible,
  noteFormatToOpenXml,
  numberingRuleToOpenXml,
  openXmlToNoteFormat,
  openXmlToNumberingRule,
  renumberAllNotesInPage,
  resetNotesGlobalSettings,
  updateNotesGlobalSettings
} from "./WriterFootnotesEngine";
import {
  buildFormattedTocBlockHtml,
  insertOrReplaceTocWithRealLayout,
  registerTocRealPageNumberResolver,
  registerTocSyncRelayoutTrigger
} from "./WriterTocDialog";
import {
  exitWriterComposeMode,
  getActiveComposePaperBackground,
  isBorderlessTableGridlinesEnabled,
  isWriterFullScreenActive,
  refreshComposeBarWordCount,
  setDisplayForReviewMode,
  toggleWriterComposeMode,
  toggleWriterFullScreenMode,
  type DisplayForReviewMode
} from "./WriterViewModesEngine";
import {
  clampZoomPercent,
  computeAdaptiveZoomPercent,
  getWriterZoomSnapshot,
  openWriterZoomDialog,
  updateWriterZoomSnapshot,
  type AdaptiveZoomResult,
  type ZoomFitMode
} from "./WriterZoomDialog";

const DEFAULT_TABLE_ROWS = 3;
const DEFAULT_TABLE_COLS = 4;
const MAX_SPEECH_CHARS = 240;
const TWIPS_PER_CSS_PX = 15;
const PAPER_SIZE_WIDTHS: Record<string, { widthPx: number; minHeightPx: number }> = {
  a4: { widthPx: 794, minHeightPx: 1123 },
  a3: { widthPx: 1123, minHeightPx: 1587 },
  a5: { widthPx: 559, minHeightPx: 794 },
  b4: { widthPx: Math.round(PAPER_TWIPS_BY_KEY.b4.widthTw / TWIPS_PER_CSS_PX), minHeightPx: Math.round(PAPER_TWIPS_BY_KEY.b4.heightTw / TWIPS_PER_CSS_PX) },
  b5: { widthPx: 665, minHeightPx: 945 },
  "16k": { widthPx: 695, minHeightPx: 982 },
  "32k": { widthPx: Math.round(PAPER_TWIPS_BY_KEY["32k"].widthTw / TWIPS_PER_CSS_PX), minHeightPx: Math.round(PAPER_TWIPS_BY_KEY["32k"].heightTw / TWIPS_PER_CSS_PX) },
  letter: { widthPx: Math.round(PAPER_TWIPS_BY_KEY.letter.widthTw / TWIPS_PER_CSS_PX), minHeightPx: Math.round(PAPER_TWIPS_BY_KEY.letter.heightTw / TWIPS_PER_CSS_PX) },
  legal: { widthPx: Math.round(PAPER_TWIPS_BY_KEY.legal.widthTw / TWIPS_PER_CSS_PX), minHeightPx: Math.round(PAPER_TWIPS_BY_KEY.legal.heightTw / TWIPS_PER_CSS_PX) },
  tabloid: { widthPx: Math.round(PAPER_TWIPS_BY_KEY.tabloid.widthTw / TWIPS_PER_CSS_PX), minHeightPx: Math.round(PAPER_TWIPS_BY_KEY.tabloid.heightTw / TWIPS_PER_CSS_PX) },
  executive: { widthPx: Math.round(PAPER_TWIPS_BY_KEY.executive.widthTw / TWIPS_PER_CSS_PX), minHeightPx: Math.round(PAPER_TWIPS_BY_KEY.executive.heightTw / TWIPS_PER_CSS_PX) }
};
const PAPER_BG_PRESETS = ["#ffffff", "#fdfbf2", "#f0f7ff", "#f3faf5"];

/** 标尺的显示状态：标尺会随分页重建，状态记在这里，重建后恢复。 */
let isRulerHidden = false;
let unsubscribeCanvasLocale: (() => void) | null = null;

function applyRulerVisibility(): void {
  const ruler = document.getElementById("wo-writer-ruler");
  if (ruler) ruler.style.display = isRulerHidden ? "none" : "";
  activeTypoPageView?.syncRulerVisibility();
}

function createSafeInitialWriterPageSetupState(): PageSetupDialogState {
  if (typeof createDefaultPageSetupState === "function") {
    return createDefaultPageSetupState();
  }
  return {
    marginTopCm: 2.54,
    marginBottomCm: 2.54,
    marginLeftCm: 3.18,
    marginRightCm: 3.18,
    gutterCm: 0,
    gutterPosition: "left",
    orientation: "portrait",
    multiPageMode: "normal",
    paperKey: "a4",
    paperWidthCm: 21,
    paperHeightCm: 29.7,
    firstPageTray: "default",
    otherPagesTray: "default",
    sectionStart: "newPage",
    isOddEvenDifferent: false,
    isFirstPageDifferent: false,
    headerDistCm: 1.5,
    footerDistCm: 1.75,
    verticalAlign: "top",
    gridDirection: "horizontal",
    columnsCount: 1,
    gridMode: "lines",
    charsPerLine: 39,
    linesPerPage: 44,
    applyTo: "all"
  };
}

let isLandscapeMode = false;
let isEyeCareGreen = false;
let activePageBorderConfig: TypoPageBorderConfig | null = null;
let defaultPageSetupState: PageSetupDialogState = createSafeInitialWriterPageSetupState();
let activePageSetupState: PageSetupDialogState = createSafeInitialWriterPageSetupState();
let isGridlineVisible = false;
let isGenkoEnabled = false;
let activeWatermarkConfig: TypoWatermarkConfig | undefined;
let activeGenkoConfig: TypoGenkoConfig | undefined;
let isHeaderFooterEditorOpen = false;
let isTrackChangesOn = false;

export function isWriterCanvasTrackChangesOn(): boolean {
  return isTrackChangesOn || isWriterTrackChangesActive();
}

export function setWriterCanvasTrackChangesOn(enabled: boolean): void {
  isTrackChangesOn = enabled;
}

if (typeof registerWriterTrackChangesStateGetter === "function") {
  registerWriterTrackChangesStateGetter(() => isTrackChangesOn || isWriterTrackChangesActive());
}
let customPaperBackgroundCss = "";
let activeTextDirection: TextDirectionMode = "horizontal";
let activeMarginKey = "normal";
let activePaperKey = "a4";
let currentBgIndex = 0;
let activeColumnSettings: ColumnSettings = { ...SINGLE_COLUMN };
let activeDocxCustomXmlParts: DocxCustomXmlPart[] | undefined;
let activeDocxEmbeddings: Map<string, Uint8Array> | undefined;
let activeDocxSignatures: DocxDigitalSignatureSummary[] | undefined;
let activeDocxSignatureFiles: DocxSignatureFileEntry[] | undefined;

let activeContextCallback: ((state: ContextualFocusState) => void) | undefined;

/** 视图模式：page = 排版引擎绘制的页面视图；web = contenteditable 直接编辑 (Web 版式)。 */
export type WriterViewMode = "page" | "web";
const VIEW_MODE_STORAGE_KEY = "wo.writer.viewMode";
const DEFAULT_VIEW_MODE: WriterViewMode = "page";
const PAGE_VIEW_ON_CLASS = "wo-typo-pageview-on";
let activeTypoPageView: WriterTypoPageView | null = null;
/** 当前文字画布的“内容已改动”通知 (保存、刷新状态栏)；页面视图直接改样式后调用。 */
let activeEmitMutation: (() => void) | null = null;
let activeBeforeUserMutate: (() => void) | null = null;
let activeRawBeforeUserMutate: (() => void) | null = null;
const DEFAULT_ZOOM_PERCENT = 100;
/** 页面视图的显示比例 (%)，跨重新渲染保留。 */
let pageViewZoomPercent = DEFAULT_ZOOM_PERCENT;
/** 上一个页面视图的光标 (同一文档重新渲染后恢复)。 */
let lastPageViewCaret: TypoViewPosition | null = null;
let lastPageViewCaretDocKey = "";
/** 当前画布对应的文档 (标签页 id)；光标只在同一文档内恢复。 */
let activeCanvasDocKey = "";

function readStoredViewMode(): WriterViewMode {
  try {
    const stored = window.localStorage.getItem(VIEW_MODE_STORAGE_KEY);
    return stored === "page" || stored === "web" ? stored : DEFAULT_VIEW_MODE;
  } catch {
    return DEFAULT_VIEW_MODE;
  }
}

let activeViewMode: WriterViewMode = readStoredViewMode();

const INITIAL_WRITER_HTML = `
<h1 style="text-align:center;color:#1f2329;font-size:22pt;margin-bottom:14px;">欢迎使用 Web Office 文字</h1>
<p>这是一份示例文档。正文按中文默认版式排版：A4 纸张、五号字、两端对齐，每页 44 行文档网格。可以直接在此编辑，也可以通过「文件」导入 .docx 文档。</p>
<hr style="margin:14px 0;border:none;border-top:1px solid #d9dfe8;" />
<h3 style="font-size:15pt;color:#1d4ed8;margin:10px 0 6px;">可以试试：</h3>
<ul>
  <li><strong>表格工具：</strong>点击下方表格任意单元格，顶栏会出现「表格工具 + 表格样式」选项卡；拖动单元格右边框可调整列宽，右键可打开表格菜单。</li>
  <li><strong>页眉页脚：</strong>双击纸张顶部或底部进入页眉页脚编辑。</li>
  <li><strong>标尺：</strong>拖动页面上方标尺的左右边距柄与首行缩进滑块，正文会实时重排。</li>
  <li><strong>打印预览：</strong>按 Ctrl+Alt+P 查看按页排版后的纸张。</li>
</ul>
<table style="width:100%;border-collapse:collapse;margin:12px 0;">
  <tr>
    <th style="border:1px solid #cbd5e1;padding:7px 10px;background:#f2f6ff;text-align:left;">项目</th>
    <th style="border:1px solid #cbd5e1;padding:7px 10px;background:#f2f6ff;text-align:right;">一季度</th>
    <th style="border:1px solid #cbd5e1;padding:7px 10px;background:#f2f6ff;text-align:right;">二季度</th>
    <th style="border:1px solid #cbd5e1;padding:7px 10px;background:#f2f6ff;text-align:left;">备注</th>
  </tr>
  <tr>
    <td style="border:1px solid #cbd5e1;padding:7px 10px;">销售额 (万元)</td>
    <td style="border:1px solid #cbd5e1;padding:7px 10px;text-align:right;">342</td>
    <td style="border:1px solid #cbd5e1;padding:7px 10px;text-align:right;">418</td>
    <td style="border:1px solid #cbd5e1;padding:7px 10px;">同比增长</td>
  </tr>
  <tr>
    <td style="border:1px solid #cbd5e1;padding:7px 10px;">成本 (万元)</td>
    <td style="border:1px solid #cbd5e1;padding:7px 10px;text-align:right;">289</td>
    <td style="border:1px solid #cbd5e1;padding:7px 10px;text-align:right;">301</td>
    <td style="border:1px solid #cbd5e1;padding:7px 10px;">持平</td>
  </tr>
  <tr>
    <td style="border:1px solid #cbd5e1;padding:7px 10px;">快速求和演示行 (右键点快速求和)</td>
    <td style="border:1px solid #cbd5e1;padding:7px 10px;text-align:right;"></td>
    <td style="border:1px solid #cbd5e1;padding:7px 10px;text-align:right;"></td>
    <td style="border:1px solid #cbd5e1;padding:7px 10px;">合计</td>
  </tr>
</table>
`;

const INITIAL_WRITER_HTML_EN = `
<h1 style="text-align:center;color:#1f2329;font-size:22pt;margin-bottom:14px;">Welcome to Web Office Writer</h1>
<p>This is a sample document formatted with A4 paper, 10.5 pt body text, justified alignment, and a 44-line document grid per page. Type directly here, or use File to import a .docx document.</p>
<hr style="margin:14px 0;border:none;border-top:1px solid #d9dfe8;" />
<h3 style="font-size:15pt;color:#1d4ed8;margin:10px 0 6px;">Things to try:</h3>
<ul>
  <li><strong>Table Tools:</strong> Click any cell in the table below to reveal the Table Tools &amp; Table Styles tabs; drag right cell borders to resize columns, or right-click for the table menu.</li>
  <li><strong>Header &amp; Footer:</strong> Double-click the top or bottom margin of the sheet to edit headers and footers.</li>
  <li><strong>Ruler:</strong> Drag the left/right margin handles and first-line indent slider on the ruler above to reflow body text in real time.</li>
  <li><strong>Print Preview:</strong> Press Ctrl+Alt+P to inspect the paginated sheets.</li>
</ul>
<table style="width:100%;border-collapse:collapse;margin:12px 0;">
  <tr>
    <th style="border:1px solid #cbd5e1;padding:7px 10px;background:#f2f6ff;text-align:left;">Item</th>
    <th style="border:1px solid #cbd5e1;padding:7px 10px;background:#f2f6ff;text-align:right;">Q1</th>
    <th style="border:1px solid #cbd5e1;padding:7px 10px;background:#f2f6ff;text-align:right;">Q2</th>
    <th style="border:1px solid #cbd5e1;padding:7px 10px;background:#f2f6ff;text-align:left;">Notes</th>
  </tr>
  <tr>
    <td style="border:1px solid #cbd5e1;padding:7px 10px;">Revenue ($K)</td>
    <td style="border:1px solid #cbd5e1;padding:7px 10px;text-align:right;">342</td>
    <td style="border:1px solid #cbd5e1;padding:7px 10px;text-align:right;">418</td>
    <td style="border:1px solid #cbd5e1;padding:7px 10px;">YoY Growth</td>
  </tr>
  <tr>
    <td style="border:1px solid #cbd5e1;padding:7px 10px;">Cost ($K)</td>
    <td style="border:1px solid #cbd5e1;padding:7px 10px;text-align:right;">289</td>
    <td style="border:1px solid #cbd5e1;padding:7px 10px;text-align:right;">301</td>
    <td style="border:1px solid #cbd5e1;padding:7px 10px;">Flat</td>
  </tr>
  <tr>
    <td style="border:1px solid #cbd5e1;padding:7px 10px;">Quick Sum Demo Row (Right-click Quick Sum)</td>
    <td style="border:1px solid #cbd5e1;padding:7px 10px;text-align:right;"></td>
    <td style="border:1px solid #cbd5e1;padding:7px 10px;text-align:right;"></td>
    <td style="border:1px solid #cbd5e1;padding:7px 10px;">Total</td>
  </tr>
</table>
`;

export function getInitialWriterHtml(): string {
  return isEnglishLocale() ? INITIAL_WRITER_HTML_EN : INITIAL_WRITER_HTML;
}

function getActiveSinglePageHeightPx(): number {
  if (activePaperKey === "custom") {
    return Math.max(120, Math.round(cmToTwips(activePageSetupState.paperHeightCm) / TWIPS_PER_CSS_PX));
  }
  const paperDim = PAPER_SIZE_WIDTHS[activePaperKey] ?? PAPER_SIZE_WIDTHS.a4;
  return isLandscapeMode ? paperDim.widthPx : paperDim.minHeightPx;
}

function getActiveSinglePageWidthPx(): number {
  if (activePaperKey === "custom") {
    return Math.max(120, Math.round(cmToTwips(activePageSetupState.paperWidthCm) / TWIPS_PER_CSS_PX));
  }
  const paperDim = PAPER_SIZE_WIDTHS[activePaperKey] ?? PAPER_SIZE_WIDTHS.a4;
  return isLandscapeMode ? paperDim.minHeightPx : paperDim.widthPx;
}

function formatBorderSideCss(side: TypoPageBorderSide | undefined): string {
  if (!side || !side.enabled) return "none";
  const cssStyle = side.style === "art" ? "double" : side.style;
  const rawPx = Math.max(1, Math.round((side.widthPt * 4) / 3));
  const widthPx = cssStyle === "double" ? Math.max(3, rawPx) : rawPx;
  return `${widthPx}px ${cssStyle} ${side.color || "#3662ec"}`;
}

/**
 * 网页版式用 CSS 多栏近似显示（只能等宽）。页面视图由排版引擎逐栏排版，编辑器本身必须保持单栏，
 * 否则段落宽度按 CSS 栏宽读取，排版时会被当作缩进。
 */
function applyWebLayoutColumnCss(page: HTMLElement): void {
  const columnCount = getColumnCountOf(activeColumnSettings);
  if (columnCount > 1 && activeViewMode === "web") {
    page.style.columnCount = String(columnCount);
    page.style.columnGap = `${Math.round((activeColumnSettings.spacingsTw[0] ?? 0) / TWIPS_PER_CSS_PX)}px`;
    page.style.columnRule = activeColumnSettings.hasLineBetween ? "1px solid #000000" : "none";
    return;
  }
  page.style.removeProperty("column-count");
  page.style.removeProperty("column-gap");
  page.style.removeProperty("column-rule");
}

function syncPageLayoutStyles(page: HTMLElement): void {
  const widthPx = getActiveSinglePageWidthPx();
  const heightPx = getActiveSinglePageHeightPx();
  page.style.width = activeViewMode === "web" ? "min(92%, 1080px)" : `${widthPx}px`;
  page.style.minHeight = `${heightPx}px`;
  page.style.height = "auto";
  page.style.padding = getCurrentPagePaddingCss();
  applyWebLayoutColumnCss(page);
  page.style.fontSize = `${DEFAULT_FONT_SIZE_PT}pt`;
  const borderCfg = activePageBorderConfig?.enabled ? activePageBorderConfig : null;
  page.style.borderTop = borderCfg ? formatBorderSideCss(borderCfg.top) : "none";
  page.style.borderBottom = borderCfg ? formatBorderSideCss(borderCfg.bottom) : "none";
  page.style.borderLeft = borderCfg ? formatBorderSideCss(borderCfg.left) : "none";
  page.style.borderRight = borderCfg ? formatBorderSideCss(borderCfg.right) : "none";
  page.style.boxShadow = borderCfg?.mode === "shadow" ? "4px 4px 0 rgba(15,23,42,0.22)" : "";
  page.style.textDecoration = "none";
  applyTextDirectionCss(page, activeViewMode === "web" ? activeTextDirection : "horizontal");

  const composeBg = getActiveComposePaperBackground(page);
  const isComplexBg = customPaperBackgroundCss.includes("gradient") || customPaperBackgroundCss.includes("url(");
  if (!composeBg && !isEyeCareGreen && isComplexBg) {
    page.style.background = customPaperBackgroundCss;
    return;
  }
  const baseBg = composeBg ?? (isEyeCareGreen ? "#c7edcc" : (customPaperBackgroundCss || "#ffffff"));
  page.style.background = "";
  page.style.backgroundColor = baseBg;
  if (activeViewMode === "web" && !isGridlineVisible) {
    page.style.backgroundImage = "none";
    page.style.removeProperty("background-size");
    return;
  }
  page.style.backgroundImage = isGridlineVisible
    ? "linear-gradient(to bottom, transparent 27px, #e2e8f0 28px)"
    : `repeating-linear-gradient(to bottom, transparent 0px, transparent ${heightPx - 8}px, #dce2ec ${heightPx - 8}px, #eef1f6 ${heightPx}px)`;
  page.style.backgroundSize = isGridlineVisible ? "100% 28px" : `100% ${heightPx}px`;
}

function syncRulerZoomScale(): void {
  const ruler = document.getElementById("wo-writer-ruler");
  if (!ruler) return;
  const scale = pageViewZoomPercent / 100;
  ruler.style.transformOrigin = "center top";
  ruler.style.transform = scale === 1 ? "" : `scaleX(${scale})`;
}

function refreshPagePaginationAndRuler(page: HTMLElement): void {
  const widthPx = getActiveSinglePageWidthPx();
  const existingRuler = document.getElementById("wo-writer-ruler");
  if (existingRuler) {
    existingRuler.replaceWith(
      buildHorzRulerView(widthPx, () => {
        page.style.padding = getCurrentPagePaddingCss();
        if (activeViewMode === "page") {
          activeTypoPageView?.requestRelayout();
        } else {
          renderMultiPageGapAndHeaderFooterOverlay(page, getActiveSinglePageHeightPx(), (enter) =>
            setHeaderFooterSeekMode(page, enter, getActiveSinglePageHeightPx(), emitHeaderFooterContextState)
          );
        }
        activeEmitMutation?.();
      })
    );
  }
  renderMultiPageGapAndHeaderFooterOverlay(page, getActiveSinglePageHeightPx(), (enter) =>
    setHeaderFooterSeekMode(page, enter, getActiveSinglePageHeightPx(), emitHeaderFooterContextState)
  );
  applyRulerVisibility();
  syncRulerZoomScale();
}

function computeCaretStatsInWriter(pageEl: HTMLElement, totalPages: number): {
  curPage: number;
  secNum: number;
  lineNum: number;
  colNum: number;
  selectedChars: number;
} {
  let curPage = 1;
  let secNum = 1;
  let lineNum = 1;
  let colNum = 1;
  let selectedChars = 0;
  const sel = typeof window !== "undefined" ? window.getSelection() : null;
  if (sel && sel.rangeCount > 0) {
    const rng = sel.getRangeAt(0);
    if (pageEl.contains(rng.commonAncestorContainer)) {
      selectedChars = rng.toString().replace(/\s+/g, "").length;
      const anchorEl = rng.startContainer instanceof HTMLElement ? rng.startContainer : rng.startContainer.parentElement;
      const topChild = anchorEl ? Array.from(pageEl.children).find((ch) => ch === anchorEl || ch.contains(anchorEl)) : undefined;
      if (topChild) {
        const blocks = Array.from(pageEl.children);
        const hitIdx = blocks.indexOf(topChild);
        secNum = blocks.slice(0, Math.max(0, hitIdx)).filter((el) => el.hasAttribute("data-wo-section-break")).length + 1;
        lineNum = Math.max(1, blocks.slice(0, hitIdx + 1).filter((el) => !el.hasAttribute("data-wo-section-break")).length);
        const mappedPage = activeTypoPageView?.getPageNumberOfNode(topChild as HTMLElement);
        if (mappedPage && mappedPage >= 1) curPage = Math.min(totalPages, mappedPage);
      }
      colNum = Math.max(1, rng.startOffset + 1);
    }
  }
  const pvCaret = activeTypoPageView?.getCaretPosition();
  if (pvCaret && !selectedChars) {
    lineNum = Math.max(1, pvCaret.block + 1);
    colNum = Math.max(1, pvCaret.offset + 1);
  }
  return { curPage, secNum, lineNum, colNum, selectedChars };
}

export function computeWriterDocumentSummary(fallbackHtml: string, _docTitle = ""): string {
  const pageEl = document.getElementById("wo-writer-active-page");
  if (!pageEl) {
    const stripped = fallbackHtml.replace(/<[^>]+>/g, "").replace(/\s+/g, "");
    return t("writer.summary.fallback", { chars: stripped.length });
  }
  const enginePages = activeTypoPageView?.getPageCount() ?? 0;
  const pageCount = enginePages > 0 ? enginePages : Math.max(1, Math.ceil(pageEl.scrollHeight / getActiveSinglePageHeightPx()));
  const plain = (pageEl.innerText || "").replace(/\u200B/g, "");
  const nonSpaceChars = plain.replace(/\s+/g, "").length;
  const caretStats = computeCaretStatsInWriter(pageEl, pageCount);
  const charsDisplay = caretStats.selectedChars > 0 ? `${caretStats.selectedChars}/${nonSpaceChars}` : String(nonSpaceChars);
  return t("writer.summary.full", {
    curPage: caretStats.curPage,
    pages: pageCount,
    section: caretStats.secNum,
    line: caretStats.lineNum,
    col: caretStats.colNum,
    chars: charsDisplay
  });
}

function buildEffectiveActiveTypoDocGrid(): ReturnType<typeof toTypoDocGrid> {
  const baseGrid = toTypoDocGrid(activePageSetupState);
  const isCharGrid = activePageSetupState.gridMode === "linesAndChars" || activePageSetupState.gridMode === "snapToChars";
  const colCount = getColumnCountOf(activeColumnSettings);
  if (!isCharGrid || colCount <= 1 || activeColumnSettings.isEqualWidth) {
    return baseGrid;
  }
  const firstColWidthTw = Math.max(360, activeColumnSettings.widthsTw[0] ?? 360);
  const charPitchTw = Math.max(40, Math.floor(firstColWidthTw / Math.max(1, activePageSetupState.charsPerLine)));
  const charSpaceDxt = Math.round((charPitchTw / 20 - 10.5) * 4096);
  return {
    ...baseGrid,
    charSpace: charPitchTw,
    charsPerLine: activePageSetupState.charsPerLine,
    charSpaceDxt
  };
}

function buildActiveTypoPageSetup(): TypoPageSetupInput {
  const margins = getPageMarginsTwips();
  const hf = getHeaderFooterSnapshot();
  const isCustomPaper = activePaperKey === "custom";
  const notesCfg = getNotesGlobalSettings();
  return {
    paperKey: activePaperKey,
    landscape: isLandscapeMode,
    marginTopTw: margins.topTwips,
    marginBottomTw: margins.bottomTwips,
    marginLeftTw: margins.leftTwips,
    marginRightTw: margins.rightTwips,
    headerTw: hf.headerDistanceTw,
    footerTw: hf.footerDistanceTw,
    gutterTw: cmToTwips(activePageSetupState.gutterCm),
    gutterPosition: activePageSetupState.gutterPosition,
    mirrorMargins: activePageSetupState.multiPageMode === "mirror" || activePageSetupState.multiPageMode === "bookFold",
    customWidthTw: isCustomPaper
      ? cmToTwips(isLandscapeMode ? activePageSetupState.paperHeightCm : activePageSetupState.paperWidthCm)
      : undefined,
    customHeightTw: isCustomPaper
      ? cmToTwips(isLandscapeMode ? activePageSetupState.paperWidthCm : activePageSetupState.paperHeightCm)
      : undefined,
    docGrid: buildEffectiveActiveTypoDocGrid(),
    columns: toTypoColumnLayout(activeColumnSettings, getActiveBodyWidthTw()),
    writingDirection: activeTextDirection,
    notesConfig: {
      footnoteFormat: notesCfg.footnoteFormat,
      startAt: notesCfg.startAt,
      numberingRule: notesCfg.numberingRule,
      footnotePos: notesCfg.footnotePos,
      endnotePos: notesCfg.endnotePos
    }
  };
}

export async function exportActiveWriterToVectorPdf(): Promise<Uint8Array | null> {
  const page = document.getElementById("wo-writer-active-page");
  if (!page) return null;
  return exportWriterPageToVectorPdfBytes(page, {
    pageSetup: buildActiveTypoPageSetup(),
    decorations: buildActiveTypoDecorations()
  });
}

function buildExportNotesSettings(): DocxNotesSettings {
  const cfg = getNotesGlobalSettings();
  const enStart = cfg.endnoteStartAt ?? cfg.startAt;
  const enRule = cfg.endnoteNumberingRule ?? cfg.numberingRule;
  return {
    footnotePr: {
      pos: cfg.footnotePos === "belowText" ? "beneathText" : "pageBottom",
      numFmt: noteFormatToOpenXml(cfg.footnoteFormat) as NonNullable<DocxNotesSettings["footnotePr"]>["numFmt"],
      numStart: cfg.startAt,
      numRestart: numberingRuleToOpenXml(cfg.numberingRule) as NonNullable<DocxNotesSettings["footnotePr"]>["numRestart"]
    },
    endnotePr: {
      pos: cfg.endnotePos === "endOfSection" ? "sectEnd" : "docEnd",
      numFmt: noteFormatToOpenXml(cfg.endnoteFormat) as NonNullable<DocxNotesSettings["endnotePr"]>["numFmt"],
      numStart: enStart,
      numRestart: numberingRuleToOpenXml(enRule) as NonNullable<DocxNotesSettings["endnotePr"]>["numRestart"]
    }
  };
}

function buildExportWatermarkAndBorders(): {
  watermark?: DocxWatermarkSpec;
  pageBorders?: DocxPageBordersSpec;
  pageBackgroundHex?: string;
  protection?: DocxDocumentProtection;
} {
  const wmCfg = activeWatermarkConfig;
  const watermark: DocxWatermarkSpec | undefined = wmCfg && wmCfg.mode === "text" && wmCfg.text
    ? { text: wmCfg.text, color: wmCfg.color, rotateDeg: wmCfg.rotateDeg ?? (wmCfg.diagonal ? -35 : 0), opacity: wmCfg.opacity }
    : undefined;
  const bdrCfg = activePageBorderConfig?.enabled && activePageBorderConfig.mode !== "none" ? activePageBorderConfig : null;
  const side = bdrCfg ? ([bdrCfg.top, bdrCfg.bottom, bdrCfg.left, bdrCfg.right].find((sideItem) => sideItem.enabled) ?? bdrCfg.top) : null;
  const pageBorders: DocxPageBordersSpec | undefined = side
    ? { style: side.style === "solid" ? "single" : side.style === "art" ? "double" : side.style, colorHex: (side.color || "#3662ec").replace(/^#/, "").toUpperCase(), widthPt: side.widthPt }
    : undefined;
  const bgMatch = customPaperBackgroundCss.trim().match(/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/);
  const rawBg = bgMatch ? bgMatch[1] : "";
  const pageBackgroundHex = rawBg ? (rawBg.length === 3 ? rawBg.split("").map((ch) => ch + ch).join("") : rawBg).toUpperCase() : undefined;
  const protSnap = getDocProtectionSnapshot();
  const protection: DocxDocumentProtection | undefined = protSnap.isEnforced
    ? { edit: protSnap.mode === "fillingForms" ? "forms" : protSnap.mode, enforcement: true }
    : undefined;
  return { watermark, pageBorders, pageBackgroundHex, protection };
}

function coerceDocxBinaryPayload(rawBytes: unknown): Uint8Array | null {
  if (rawBytes instanceof Uint8Array) return rawBytes;
  if (ArrayBuffer.isView(rawBytes)) {
    return new Uint8Array(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength);
  }
  if (Array.isArray(rawBytes) && rawBytes.every((item) => typeof item === "number")) {
    return Uint8Array.from(rawBytes);
  }
  if (typeof rawBytes !== "object" || rawBytes === null) return null;
  const rec = rawBytes as Record<string, unknown>;
  if (rec.__woBoxKind === "Uint8Array" && typeof rec.base64 === "string") {
    return decodeBase64ToBytes(rec.base64);
  }
  const keys = Object.keys(rec);
  if (keys.length === 0 || !keys.every((keyName) => /^\d+$/.test(keyName))) return null;
  const restored = new Uint8Array(keys.length);
  for (let i = 0; i < keys.length; i += 1) {
    const byteNum = rec[String(i)];
    if (typeof byteNum !== "number") return null;
    restored[i] = byteNum & 255;
  }
  return restored;
}

export function normalizeDocxEmbeddingsMap(rawMap: unknown): Map<string, Uint8Array> | undefined {
  if (!rawMap || typeof rawMap !== "object") return undefined;
  const normalized = new Map<string, Uint8Array>();
  if (rawMap instanceof Map) {
    for (const [partName, byteData] of rawMap.entries()) {
      const bytes = coerceDocxBinaryPayload(byteData);
      if (typeof partName === "string" && partName && bytes) normalized.set(partName, bytes);
    }
    return normalized;
  }
  if (Array.isArray(rawMap)) {
    for (const item of rawMap) {
      if (Array.isArray(item) && typeof item[0] === "string") {
        const bytes = coerceDocxBinaryPayload(item[1]);
        if (bytes) normalized.set(item[0], bytes);
      }
    }
    return normalized;
  }
  const rec = rawMap as Record<string, unknown>;
  if (rec.__woBoxKind === "Map" && Array.isArray(rec.entries)) {
    return normalizeDocxEmbeddingsMap(rec.entries);
  }
  for (const [partName, byteData] of Object.entries(rec)) {
    const bytes = coerceDocxBinaryPayload(byteData);
    if (partName && bytes) normalized.set(partName, bytes);
  }
  return normalized;
}

function normalizeDocxSignatureFilesList(
  rawFiles: readonly DocxSignatureFileEntry[] | undefined
): DocxSignatureFileEntry[] | undefined {
  if (!Array.isArray(rawFiles)) return undefined;
  const cleaned: DocxSignatureFileEntry[] = [];
  for (const item of rawFiles) {
    const bytes = coerceDocxBinaryPayload(item?.bytes);
    if (item?.fileName && bytes) cleaned.push({ fileName: item.fileName, bytes });
  }
  return cleaned;
}

export function convertDocxEmbeddingsMapToEntries(
  embeddingsMap?: ReadonlyMap<string, Uint8Array> | unknown
): DocxEmbeddingEntry[] | undefined {
  const safeMap = normalizeDocxEmbeddingsMap(embeddingsMap);
  if (!safeMap || safeMap.size === 0) return undefined;
  const entries: DocxEmbeddingEntry[] = [];
  let seq = 1;
  for (const [partName, bytes] of safeMap.entries()) {
    const slashIdx = partName.lastIndexOf("/");
    const fileName = slashIdx >= 0 ? partName.slice(slashIdx + 1) : partName;
    const lower = fileName.toLowerCase();
    const progId = lower.endsWith(".xlsx") || lower.endsWith(".xls")
      ? "Excel.Sheet.12"
      : lower.endsWith(".docx") || lower.endsWith(".doc")
        ? "Word.Document.12"
        : lower.endsWith(".pptx") || lower.endsWith(".ppt")
          ? "PowerPoint.Show.12"
          : lower.endsWith(".pdf")
            ? "AcroExch.Document"
            : "Package";
    entries.push({
      relId: `rIdEmb${seq++}`,
      partName,
      fileName,
      progId,
      bytes,
      contentType: MIME_OLE_OBJECT
    });
  }
  return entries;
}

export function getWriterDocxExportOptions(): DocxExportOptions {
  const snap = captureActiveWriterTabSetup();
  const extras = buildExportWatermarkAndBorders();
  return {
    section: snap.section,
    headerFooter: snap.headerFooter,
    notesSettings: buildExportNotesSettings(),
    watermark: extras.watermark,
    pageBackgroundHex: extras.pageBackgroundHex,
    pageBorders: extras.pageBorders,
    protection: extras.protection,
    customXmlParts: activeDocxCustomXmlParts,
    embeddings: convertDocxEmbeddingsMapToEntries(activeDocxEmbeddings),
    signatureFiles: activeDocxSignatureFiles
  };
}

function resolveActivePaperTwipsSpec(): { widthTw: number; heightTw: number } {
  if (activePaperKey === "custom") {
    return {
      widthTw: Math.max(1440, Math.round(activePageSetupState.paperWidthCm * (1440 / 2.54))),
      heightTw: Math.max(1440, Math.round(activePageSetupState.paperHeightCm * (1440 / 2.54)))
    };
  }
  return PAPER_TWIPS_BY_KEY[activePaperKey] ?? PAPER_TWIPS_BY_KEY.a4;
}

function buildTabProtectionSnapshot(): DocxDocumentProtection | undefined {
  const prot = getDocProtectionFullState();
  if (!prot.isEnforced) return undefined;
  return {
    edit: prot.mode === "fillingForms" ? "forms" : prot.mode,
    enforcement: true,
    isFormatLimited: prot.isFormatLimited,
    isEditLimited: prot.isEditLimited,
    password: prot.password
  };
}

let activeRawHeaderParts: DocxHeaderFooterData["rawHeaderParts"] | undefined;
let activeRawFooterParts: DocxHeaderFooterData["rawFooterParts"] | undefined;
let activeSectionPageNumberFormat: string | undefined;
let activeSectionPageNumberStart: number | undefined;
let activeHeadingOutlineSpec: string | undefined;
let writerTabSessionEpoch = 0;

function extractOuterHeadingOutlineArticle(rawHtml: string): { spec?: string; innerHtml: string } {
  const match = rawHtml.match(
    /^\s*<(article|div)\b[^>]*\bdata-wo-heading-outline-spec=(?:"([^"]*)"|'([^']*)')[^>]*>([\s\S]*)<\/\1>\s*$/i
  );
  if (!match) return { innerHtml: rawHtml };
  const rawAttr = match[2] ?? match[3] ?? "";
  const decodedSpec = rawAttr
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
  return { spec: decodedSpec, innerHtml: match[4] ?? "" };
}

export function wrapWriterHtmlWithHeadingOutlineSpec(
  rawHtml: string,
  pageEl?: HTMLElement | null,
  fallbackSpec?: string
): string {
  if (/^\s*<(?:article|div)\b[^>]*\bdata-wo-heading-outline-spec=/i.test(rawHtml)) return rawHtml;
  const spec = pageEl ? pageEl.dataset.woHeadingOutlineSpec : (fallbackSpec ?? activeHeadingOutlineSpec);
  if (!spec) return rawHtml;
  const safeSpec = spec.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
  return `<article data-wo-heading-outline-spec="${safeSpec}">${rawHtml}</article>`;
}

function buildActiveSectionSetupSnapshot(
  hf: ReturnType<typeof getHeaderFooterSnapshot>,
  pageBorders: DocxPageBordersSpec | undefined
): DocxImportedDocument["section"] {
  const margins = getPageMarginsTwips();
  const paperSpec = resolveActivePaperTwipsSpec();
  const typoGrid = buildEffectiveActiveTypoDocGrid();
  const docGrid: DocxDocGridSetup = {
    type: typoGrid.type,
    linePitchTw: typoGrid.linePitchTw,
    ...(typoGrid.charSpaceDxt !== undefined ? { charSpace: typoGrid.charSpaceDxt } : {})
  };
  return {
    paperKey: activePaperKey,
    widthTw: paperSpec.widthTw,
    heightTw: paperSpec.heightTw,
    isLandscape: isLandscapeMode,
    marginTopTw: margins.topTwips,
    marginBottomTw: margins.bottomTwips,
    marginLeftTw: margins.leftTwips,
    marginRightTw: margins.rightTwips,
    gutterTw: Math.round((activePageSetupState.gutterCm ?? 0) * (1440 / 2.54)),
    isMirrorMargins: activePageSetupState.multiPageMode === "mirror" || activePageSetupState.multiPageMode === "bookFold",
    headerDistanceTw: hf.headerDistanceTw,
    footerDistanceTw: hf.footerDistanceTw,
    columns: {
      isEqualWidth: activeColumnSettings.isEqualWidth,
      widthsTw: [...activeColumnSettings.widthsTw],
      spacingsTw: [...activeColumnSettings.spacingsTw],
      hasLineBetween: activeColumnSettings.hasLineBetween
    },
    lineNumbering: getLineNumberingState(),
    docGrid,
    pageBorders,
    ...(activeTextDirection !== "horizontal" ? { textDirection: activeTextDirection } : {}),
    ...(activeSectionPageNumberFormat ? { pageNumberFormat: activeSectionPageNumberFormat } : {}),
    ...(activeSectionPageNumberStart !== undefined ? { pageNumberStart: activeSectionPageNumberStart } : {})
  };
}

export function captureActiveWriterTabSetup(): DocxImportedDocument {
  const hf = getHeaderFooterSnapshot();
  const extras = buildExportWatermarkAndBorders();
  return {
    html: "",
    hasCustomHeaderFooter: true,
    section: buildActiveSectionSetupSnapshot(hf, extras.pageBorders),
    headerFooter: {
      ...hf,
      ...(activeRawHeaderParts ? { rawHeaderParts: activeRawHeaderParts } : {}),
      ...(activeRawFooterParts ? { rawFooterParts: activeRawFooterParts } : {})
    },
    notesSettings: buildExportNotesSettings(),
    watermark: extras.watermark,
    pageBackgroundHex: extras.pageBackgroundHex,
    pageBorders: extras.pageBorders,
    protection: buildTabProtectionSnapshot(),
    customXmlParts: activeDocxCustomXmlParts,
    embeddings: activeDocxEmbeddings,
    signatures: activeDocxSignatures,
    signatureFiles: activeDocxSignatureFiles
  };
}

function resolveEffectiveGridColumnWidthTw(doc: DocxImportedDocument, bodyWidthTw: number): number {
  const cols = doc.section.columns;
  const colCount = cols?.widthsTw?.length ?? 1;
  if (!cols || colCount <= 1) return bodyWidthTw;
  if (!cols.isEqualWidth && (cols.widthsTw[0] ?? 0) > 0) {
    return Math.max(360, cols.widthsTw[0]!);
  }
  const totalSpacings = cols.spacingsTw
    .slice(0, colCount - 1)
    .reduce((sum, spVal) => sum + (spVal > 0 ? spVal : 425), 0);
  return Math.max(360, (bodyWidthTw - totalSpacings) / colCount);
}

function buildPageSetupFromImportedDoc(doc: DocxImportedDocument, paperKey: string, isLand: boolean): PageSetupDialogState {
  const importedSize = paperKey === "custom"
    ? { widthCm: Number((doc.section.widthTw / 566.929).toFixed(2)), heightCm: Number((doc.section.heightTw / 566.929).toFixed(2)) }
    : getPresetPaperSizeCm(paperKey, isLand);
  const grid = doc.section.docGrid;
  const bodyHeightTw = Math.max(720, doc.section.heightTw - doc.section.marginTopTw - doc.section.marginBottomTw);
  const bodyWidthTw = Math.max(720, doc.section.widthTw - doc.section.marginLeftTw - doc.section.marginRightTw - (doc.section.gutterTw ?? 0));
  const linesPerPage = grid && grid.linePitchTw > 0
    ? (grid.linePitchTw === 312 && Math.abs(bodyHeightTw - 13958) <= 60 ? 44 : Math.max(1, Math.min(MAX_GRID_LINES_PER_PAGE, Math.round(bodyHeightTw / grid.linePitchTw))))
    : defaultPageSetupState.linesPerPage;
  let charsPerLine = defaultPageSetupState.charsPerLine;
  if (grid?.charSpace !== undefined && (grid.type === "linesAndChars" || grid.type === "snapToChars")) {
    const pitchTw = Math.max(40, Math.round((10.5 + grid.charSpace / 4096) * 20));
    const colWidthTw = resolveEffectiveGridColumnWidthTw(doc, bodyWidthTw);
    charsPerLine = Math.max(1, Math.min(MAX_GRID_CHARS_PER_LINE, Math.floor((colWidthTw + 4) / pitchTw)));
  }
  return {
    ...defaultPageSetupState,
    paperKey,
    orientation: isLand ? "landscape" : "portrait",
    paperWidthCm: importedSize.widthCm,
    paperHeightCm: importedSize.heightCm,
    marginTopCm: twipsToCm(doc.section.marginTopTw),
    marginBottomCm: twipsToCm(doc.section.marginBottomTw),
    marginLeftCm: twipsToCm(doc.section.marginLeftTw),
    marginRightCm: twipsToCm(doc.section.marginRightTw),
    gutterCm: twipsToCm(doc.section.gutterTw ?? 0),
    multiPageMode: doc.section.isMirrorMargins ? "mirror" : "normal",
    headerDistCm: twipsToCm(doc.section.headerDistanceTw),
    footerDistCm: twipsToCm(doc.section.footerDistanceTw),
    isFirstPageDifferent: doc.headerFooter.isFirstPageDifferent,
    isOddEvenDifferent: doc.headerFooter.isOddEvenDifferent,
    columnsCount: Math.max(1, doc.section.columns?.widthsTw?.length || 1),
    columnsHasLineBetween: Boolean(doc.section.columns?.hasLineBetween),
    gridMode: grid?.type ?? defaultPageSetupState.gridMode,
    linesPerPage,
    charsPerLine
  };
}

function restoreImportedNotesAndDecorations(doc: DocxImportedDocument): void {
  const activePageEl = typeof document !== "undefined" ? document.getElementById("wo-writer-active-page") : null;
  restoreDocProtectionFromImported(doc.protection, activePageEl);
  resetNotesGlobalSettings();
  const notes = doc.notesSettings ?? doc.section.notesSettings;
  if (notes) {
    updateNotesGlobalSettings({
      ...(notes.footnotePr?.pos ? { footnotePos: notes.footnotePr.pos === "beneathText" ? "belowText" : "bottomOfPage" } : {}),
      ...(notes.footnotePr?.numFmt ? { footnoteFormat: openXmlToNoteFormat(notes.footnotePr.numFmt) } : {}),
      ...(notes.footnotePr?.numStart !== undefined ? { startAt: notes.footnotePr.numStart } : {}),
      ...(notes.footnotePr?.numRestart ? { numberingRule: openXmlToNumberingRule(notes.footnotePr.numRestart) } : {}),
      ...(notes.endnotePr?.pos ? { endnotePos: notes.endnotePr.pos === "sectEnd" ? "endOfSection" : "endOfDoc" } : {}),
      ...(notes.endnotePr?.numFmt ? { endnoteFormat: openXmlToNoteFormat(notes.endnotePr.numFmt) } : {}),
      ...(notes.endnotePr?.numStart !== undefined ? { endnoteStartAt: notes.endnotePr.numStart } : {}),
      ...(notes.endnotePr?.numRestart ? { endnoteNumberingRule: openXmlToNumberingRule(notes.endnotePr.numRestart) } : {})
    });
  }
  activeWatermarkConfig = doc.watermark?.text
    ? { mode: "text", text: doc.watermark.text, fontFamily: '"Songti SC", SimSun, serif', fontSizePt: 48, color: doc.watermark.color ?? "rgba(192,192,192,0.5)", diagonal: (doc.watermark.rotateDeg ?? -35) !== 0, rotateDeg: doc.watermark.rotateDeg, opacity: doc.watermark.opacity ?? 0.5 }
    : undefined;
  customPaperBackgroundCss = doc.pageBackgroundHex ? `#${doc.pageBackgroundHex.replace(/^#/, "").toLowerCase()}` : "";
  const bdr = doc.pageBorders ?? doc.section.pageBorders;
  if (!bdr) { activePageBorderConfig = null; return; }
  const sideStyle: TypoPageBorderSide["style"] = bdr.style === "double" ? "double" : bdr.style === "dashed" ? "dashed" : bdr.style === "dotted" ? "dotted" : "solid";
  const side: TypoPageBorderSide = { enabled: true, style: sideStyle, widthPt: bdr.widthPt, color: `#${bdr.colorHex.replace(/^#/, "").toLowerCase()}` };
  activePageBorderConfig = { enabled: true, mode: "box", top: { ...side }, bottom: { ...side }, left: { ...side }, right: { ...side }, applyScope: "all" };
}

function restoreImportedHeaderFooterState(doc: DocxImportedDocument): void {
  updateHeaderFooterOptions({
    headerDistanceTw: doc.section.headerDistanceTw,
    footerDistanceTw: doc.section.footerDistanceTw,
    isFirstPageDifferent: doc.headerFooter.isFirstPageDifferent,
    isOddEvenDifferent: doc.headerFooter.isOddEvenDifferent,
    hasHeaderBottomRule: doc.hasCustomHeaderFooter ? doc.headerFooter.hasHeaderBottomRule : undefined
  });
  if (doc.hasCustomHeaderFooter) {
    setHeaderFooterText("header", doc.headerFooter.headerText);
    setHeaderFooterText("footer", doc.headerFooter.footerTemplate);
    if (doc.headerFooter.firstHeaderText !== undefined) setHeaderFooterText("header", doc.headerFooter.firstHeaderText, "first");
    if (doc.headerFooter.firstFooterTemplate !== undefined) setHeaderFooterText("footer", doc.headerFooter.firstFooterTemplate, "first");
    if (doc.headerFooter.evenHeaderText !== undefined) setHeaderFooterText("header", doc.headerFooter.evenHeaderText, "even");
    if (doc.headerFooter.evenFooterTemplate !== undefined) setHeaderFooterText("footer", doc.headerFooter.evenFooterTemplate, "even");
  }
  restoreSectionHeaderFooterMaps(doc.headerFooter.sectionHeaderByIdx, doc.headerFooter.sectionFooterByIdx);
  activeRawHeaderParts = doc.headerFooter.rawHeaderParts;
  activeRawFooterParts = doc.headerFooter.rawFooterParts;
}

export function applyImportedDocxSetup(doc: DocxImportedDocument): void {
  resetHeaderFooterVariants();
  activePaperKey = doc.section.paperKey || "a4";
  isLandscapeMode = doc.section.isLandscape;
  activeTextDirection = doc.section.textDirection ?? "horizontal";
  activePageSetupState = buildPageSetupFromImportedDoc(doc, activePaperKey, isLandscapeMode);
  setPageMarginsTwips({
    topTwips: doc.section.marginTopTw,
    bottomTwips: doc.section.marginBottomTw,
    leftTwips: doc.section.marginLeftTw,
    rightTwips: doc.section.marginRightTw
  });
  activeColumnSettings = {
    isEqualWidth: doc.section.columns.isEqualWidth,
    widthsTw: [...doc.section.columns.widthsTw],
    spacingsTw: [...doc.section.columns.spacingsTw],
    hasLineBetween: doc.section.columns.hasLineBetween
  };
  setLineNumberingState(doc.section.lineNumbering);
  restoreImportedHeaderFooterState(doc);
  activeSectionPageNumberFormat = doc.section.pageNumberFormat;
  activeSectionPageNumberStart = doc.section.pageNumberStart;
  const unwrapped = extractOuterHeadingOutlineArticle(doc.html || "");
  activeHeadingOutlineSpec = unwrapped.spec;
  activeDocxCustomXmlParts = doc.customXmlParts;
  activeDocxEmbeddings = normalizeDocxEmbeddingsMap(doc.embeddings);
  activeDocxSignatures = doc.signatures;
  activeDocxSignatureFiles = normalizeDocxSignatureFilesList(doc.signatureFiles);
  restoreImportedNotesAndDecorations(doc);
}

export function refreshMountedWriterPageSetup(): void {
  const pageEl = typeof document !== "undefined" ? document.getElementById("wo-writer-active-page") : null;
  if (!pageEl) return;
  syncPageLayoutStyles(pageEl);
  refreshPagePaginationAndRuler(pageEl);
  activeTypoPageView?.requestRelayout();
  syncRibbonWithPageState(pageEl);
}

interface IsolatedWriterTabUiExtra extends WriterTabUiExtra {
  styleRegistryJson?: string;
  importedStylesCacheJson?: string;
  lineNumberingJson?: string;
}

export function captureWriterUiExtraState(): WriterTabUiExtra {
  const hf = getHeaderFooterSnapshot();
  const mountedPageEl = typeof document !== "undefined" ? document.getElementById("wo-writer-active-page") : null;
  const liveOutlineSpec = mountedPageEl ? mountedPageEl.dataset.woHeadingOutlineSpec : activeHeadingOutlineSpec;
  if (mountedPageEl) {
    activeHeadingOutlineSpec = liveOutlineSpec;
  }
  const extraSnapshot: IsolatedWriterTabUiExtra = {
    isTrackChangesOn: Boolean(isTrackChangesOn || isWriterTrackChangesActive()),
    isEyeCareGreen,
    isGridlineVisible,
    isGenkoEnabled,
    customPaperBackgroundCss,
    zoomPercent: pageViewZoomPercent,
    textDirection: activeTextDirection,
    customPaperWidthCm: activePaperKey === "custom" ? activePageSetupState.paperWidthCm : undefined,
    customPaperHeightCm: activePaperKey === "custom" ? activePageSetupState.paperHeightCm : undefined,
    watermarkJson: activeWatermarkConfig ? JSON.stringify(activeWatermarkConfig) : undefined,
    pageBorderJson: activePageBorderConfig ? JSON.stringify(activePageBorderConfig) : undefined,
    genkoJson: activeGenkoConfig ? JSON.stringify(activeGenkoConfig) : undefined,
    sectionHeadersJson: Object.keys(hf.sectionHeaderByIdx).length > 0 ? JSON.stringify(hf.sectionHeaderByIdx) : undefined,
    sectionFootersJson: Object.keys(hf.sectionFooterByIdx).length > 0 ? JSON.stringify(hf.sectionFooterByIdx) : undefined,
    notesSettingsJson: JSON.stringify(getNotesGlobalSettings()),
    activeThmxThemeId,
    headingOutlineSpec: liveOutlineSpec,
    styleRegistryJson: JSON.stringify(captureStyleRegistrySnapshot()),
    importedStylesCacheJson: JSON.stringify(captureImportedDocxStylesCacheSnapshot()),
    lineNumberingJson: JSON.stringify(getLineNumberingState())
  };
  return extraSnapshot;
}

function safeParseJsonOrUndefined<T>(raw?: string): T | undefined {
  if (!raw) return undefined;
  try {
    return JSON.parse(raw) as T;
  } catch (err: unknown) {
    return err instanceof Error ? undefined : undefined;
  }
}

function restoreIsolatedStyleAndLineNumberingState(isolatedExtra?: IsolatedWriterTabUiExtra): void {
  const savedStyleSnap = safeParseJsonOrUndefined<WriterStyleRegistrySnapshot>(isolatedExtra?.styleRegistryJson);
  if (savedStyleSnap) restoreStyleRegistrySnapshot(savedStyleSnap);
  else resetStyleRegistryToDefault();
  const savedDocxStyles = safeParseJsonOrUndefined<Array<[string, DocxStyleResolved]>>(
    isolatedExtra?.importedStylesCacheJson
  );
  if (savedDocxStyles) restoreImportedDocxStylesCacheSnapshot(savedDocxStyles);
  else clearImportedDocxStylesCache();
  const savedLineNum = safeParseJsonOrUndefined<LineNumberingState>(isolatedExtra?.lineNumberingJson);
  if (savedLineNum) setLineNumberingState(savedLineNum);
  else if (!isolatedExtra) setLineNumberingState({ ...DEFAULT_LINE_NUMBERING });
}

export function restoreWriterUiExtraState(extra?: WriterTabUiExtra): void {
  const nextTrackChanges = Boolean(extra?.isTrackChangesOn);
  isTrackChangesOn = nextTrackChanges;
  setWriterTrackChangesActive(nextTrackChanges);
  isEyeCareGreen = Boolean(extra?.isEyeCareGreen);
  isGridlineVisible = Boolean(extra?.isGridlineVisible);
  isGenkoEnabled = Boolean(extra?.isGenkoEnabled);
  customPaperBackgroundCss = extra?.customPaperBackgroundCss ?? "";
  pageViewZoomPercent = extra?.zoomPercent ?? DEFAULT_ZOOM_PERCENT;
  activeTextDirection = extra?.textDirection ?? "horizontal";
  activeThmxThemeId = extra?.activeThmxThemeId ?? "Office";
  activeHeadingOutlineSpec = extra?.headingOutlineSpec;
  if (extra?.customPaperWidthCm && extra?.customPaperHeightCm) {
    activePageSetupState = {
      ...activePageSetupState,
      paperWidthCm: extra.customPaperWidthCm,
      paperHeightCm: extra.customPaperHeightCm
    };
  }
  activeWatermarkConfig = safeParseJsonOrUndefined<TypoWatermarkConfig>(extra?.watermarkJson);
  activePageBorderConfig = safeParseJsonOrUndefined<TypoPageBorderConfig>(extra?.pageBorderJson) ?? null;
  activeGenkoConfig = safeParseJsonOrUndefined<TypoGenkoConfig>(extra?.genkoJson);
  restoreSectionHeaderFooterMaps(
    safeParseJsonOrUndefined<Record<number, string>>(extra?.sectionHeadersJson),
    safeParseJsonOrUndefined<Record<number, string>>(extra?.sectionFootersJson)
  );
  const savedNotes = safeParseJsonOrUndefined<ReturnType<typeof getNotesGlobalSettings>>(extra?.notesSettingsJson);
  resetNotesGlobalSettings();
  if (savedNotes) updateNotesGlobalSettings(savedNotes);
  restoreIsolatedStyleAndLineNumberingState(extra as IsolatedWriterTabUiExtra | undefined);
}

export function resetWriterTabSetupToDefault(): void {
  writerTabSessionEpoch += 1;
  activePaperKey = "a4";
  isLandscapeMode = false;
  activeTextDirection = "horizontal";
  activePageSetupState = createDefaultPageSetupState();
  activeColumnSettings = { ...SINGLE_COLUMN };
  activeRawHeaderParts = undefined;
  activeRawFooterParts = undefined;
  activeSectionPageNumberFormat = undefined;
  activeSectionPageNumberStart = undefined;
  activeHeadingOutlineSpec = undefined;
  activeDocxCustomXmlParts = undefined;
  activeDocxEmbeddings = undefined;
  activeDocxSignatures = undefined;
  activeDocxSignatureFiles = undefined;
  setPageMarginsTwips({ topTwips: 1440, bottomTwips: 1440, leftTwips: 1800, rightTwips: 1800 });
  setLineNumberingState({ ...DEFAULT_LINE_NUMBERING });
  resetHeaderFooterVariants();
  restoreWriterUiExtraState(undefined);
  resetDocProtectionState(typeof document !== "undefined" ? document.getElementById("wo-writer-active-page") : null);
}

const INSERT_PAGE_NUMBER_COMMANDS = new Set(["insertpagenumininserttab", "insertpagenuminheaderfootertab"]);
const DELETE_PAGE_NUMBER_COMMANDS = new Set(["deletepagenumtab", "pagelayout_deletepagenumtab"]);

/** 插入页码对话框与删除页码，依据见 docs/writer-provenance.json。 */
const LINE_NUMBERS_ON_CLASS = "wo-line-numbers-on";

/** 行号菜单与行编号选项，依据见 docs/writer-provenance.json。 */
function dispatchLineNumberCommand(page: HTMLElement, norm: string, finishHandled: () => boolean): boolean {
  const applyState = (next: ReturnType<typeof getLineNumberingState>): boolean => {
    setLineNumberingState(next);
    page.classList.toggle(LINE_NUMBERS_ON_CLASS, next.isEnabled);
    return finishHandled();
  };
  const menuState = applyLineNumberMenuCommand(getLineNumberingState(), norm);
  if (menuState) return applyState(menuState);
  if (norm === "linenumsuppress") {
    restoreWriterSelection(page);
    if (!toggleLineNumberSuppressAtSelection(page)) showCommandExecutionToast(t("writer.lineNumber.noParagraphToast"));
    return finishHandled();
  }
  if (norm === "setlinenumbering") {
    openLineNumberOptionsDialog(getLineNumberingState(), (next) => {
      applyState(next);
    });
    return true;
  }
  return false;
}

function dispatchPageNumberCommand(norm: string, finishHandled: () => boolean): boolean {
  if (INSERT_PAGE_NUMBER_COMMANDS.has(norm)) {
    openInsertPageNumberDialog(() => {
      finishHandled();
    });
    return true;
  }
  if (DELETE_PAGE_NUMBER_COMMANDS.has(norm)) {
    removeAllPageNumbers();
    return finishHandled();
  }
  return false;
}

function buildActivePageBorderConfig(): TypoPageBorderConfig | undefined {
  return activePageBorderConfig?.enabled ? activePageBorderConfig : undefined;
}

const MARGIN_SUBITEM_BY_KEY: Readonly<Record<string, string>> = {
  normal: "Margin_Normal",
  narrow: "Margin_Narrow",
  moderate: "Margin_Moderate",
  wide: "Margin_Wide",
  official: "Margin_Official",
  lastcustom: "Margin_LastCustom"
};

const PAPER_SUBITEM_BY_KEY: Readonly<Record<string, string>> = {
  a4: "PageSize_A4",
  a3: "PageSize_A3",
  a5: "PageSize_A5",
  b4: "PageSize_B4",
  b5: "PageSize_B5",
  "16k": "PageSize_16K",
  "32k": "PageSize_32K",
  letter: "PageSize_Letter",
  legal: "PageSize_Legal"
};

const MONITORED_RIBBON_TOGGLE_IDS = new Set([
  "RB_ViewPrintLayoutView",
  "WebLayoutView",
  "OutLine",
  "RB_FullScreenModeOnMenu",
  "app_kcomposeassist_ctview",
  "ViewRulerWord",
  "ViewGridlinesWord",
  "TableGridlines",
  "CommentOrTrackingChangeMarkup",
  "TaskPaneInViewTab",
  "ProtectEyes",
  "sp_TrackChanges",
  "ShowMailingsContext",
  "HeaderAndFooterInInsertTab",
  "m_HeaderAndFooter"
]);

function collectActiveRibbonToggleSet(page: HTMLElement): Set<string> {
  const activeIds = new Set<string>();
  const isOutline = page.classList.contains("wo-outline-mode");
  if (isOutline) activeIds.add("OutLine");
  else if (activeViewMode === "page") activeIds.add("RB_ViewPrintLayoutView");
  else activeIds.add("WebLayoutView");
  if (isWriterFullScreenActive()) activeIds.add("RB_FullScreenModeOnMenu");
  if (page.classList.contains("wo-focus-compose-mode")) activeIds.add("app_kcomposeassist_ctview");
  if (!isRulerHidden) activeIds.add("ViewRulerWord");
  if (isGridlineVisible) activeIds.add("ViewGridlinesWord");
  if (isBorderlessTableGridlinesEnabled()) activeIds.add("TableGridlines");
  if (isWriterShowingReviewMarkup() && !page.classList.contains("wo-hide-review-markup")) activeIds.add("CommentOrTrackingChangeMarkup");
  if (document.getElementById("wo-writer-task-pane")) activeIds.add("TaskPaneInViewTab");
  if (isEyeCareGreen) activeIds.add("ProtectEyes");
  if (isWriterTrackChangesActive() || isTrackChangesOn) activeIds.add("sp_TrackChanges");
  if (page.dataset.woMailingsActive === "1") activeIds.add("ShowMailingsContext");
  if (isHeaderFooterEditorOpen) {
    activeIds.add("HeaderAndFooterInInsertTab");
    activeIds.add("m_HeaderAndFooter");
  }
  return activeIds;
}

function syncRibbonWithPageState(
  page: HTMLElement,
  overrides?: Partial<ReturnType<typeof inspectActiveTypography>>
): void {
  const checkedIds: string[] = [
    isLandscapeMode ? "Orientation_Landscape" : "Orientation_Portrait",
    MARGIN_SUBITEM_BY_KEY[activeMarginKey] ?? "",
    PAPER_SUBITEM_BY_KEY[activePaperKey] ?? "",
    isShowingWriterComments() ? "ShowComments" : "",
    isWriterTrackChangesActive() || isTrackChangesOn ? "RbTrackChangesToolBar" : ""
  ];
  syncCheckedSubitemIds(checkedIds);
  const dynamicDisabled = new Set<string>();
  if (!document.getElementById("wo-writer-side-by-side")) {
    dynamicDisabled.add("LockSideBySide");
    dynamicDisabled.add("VerbSideBySide");
  }
  syncRibbonToggleAndDynamicStates(collectActiveRibbonToggleSet(page), MONITORED_RIBBON_TOGGLE_IDS, dynamicDisabled);
  refreshComposeBarWordCount(page);
  syncRibbonTypographyState({
    ...inspectActiveTypography(page),
    activeMarginKey,
    activePaperKey,
    isLandscape: isLandscapeMode,
    ...overrides
  });
}

function buildActiveTypoDecorations(): Omit<TypoPageDecorations, "watermarkText" | "showCropMarks"> {
  const hf = getHeaderFooterSnapshot();
  const pageEl = document.getElementById("wo-writer-active-page");
  const showMarks = Boolean(
    pageEl && (pageEl.classList.contains("wo-show-formatting-marks") || pageEl.classList.contains("wo-para-layout-mode"))
  );
  const gridCfg = getDrawingGridConfig();
  const composeBg = pageEl ? getActiveComposePaperBackground(pageEl) : undefined;
  return {
    headerText: hf.headerText,
    footerTemplate: hf.footerTemplate,
    firstHeaderText: hf.firstHeaderText,
    firstFooterTemplate: hf.firstFooterTemplate,
    evenHeaderText: hf.evenHeaderText,
    evenFooterTemplate: hf.evenFooterTemplate,
    sectionHeaderByIdx: hf.sectionHeaderByIdx,
    sectionFooterByIdx: hf.sectionFooterByIdx,
    headerBottomRule: hf.hasHeaderBottomRule,
    isFirstPageDifferent: hf.isFirstPageDifferent,
    isOddEvenDifferent: hf.isOddEvenDifferent,
    pageNumbering: hf.pageNumbering,
    pageNumberFrame: hf.pageNumberFrame,
    lineNumbering: getLineNumberingState(),
    showFormattingMarks: showMarks,
    paperBackgroundCss: composeBg ?? (customPaperBackgroundCss || undefined),
    isEyeCareMode: !composeBg && isEyeCareGreen,
    pageBorder: buildActivePageBorderConfig(),
    watermarkConfig: activeWatermarkConfig,
    genkoConfig: activeGenkoConfig ?? (isGenkoEnabled ? { enabled: true, style: "square", rows: 20, cols: 20, color: "#16a34a" } : undefined),
    drawingGrid: { ...gridCfg, visible: isGridlineVisible },
    hideNoteSeparator: !isNoteSeparatorVisible()
  };
}

/** 快速访问工具栏「打印预览」(Print / Ctrl+Alt+P)：按当前页面设置由 排版引擎 排版分页。 */
export function openWriterPrintPreview(): boolean {
  const page = document.getElementById("wo-writer-active-page");
  if (!page) return false;
  void openWriterTypoPrintPreview(page, {
    pageSetup: buildActiveTypoPageSetup(),
    decorations: { ...buildActiveTypoDecorations(), isEyeCareMode: false }
  }).catch((err: unknown) => {
    const detail = err instanceof Error ? err.message : String(err);
    showCommandExecutionToast(t("writer.canvas.printPreviewFailed", { detail }));
  });
  return true;
}

function applyGuardedPageViewVerticalMargins(page: HTMLElement, topTw: number, bottomTw: number): void {
  if (isWriterStructureLockedByPolicy()) {
    const marginGate = checkActiveEditorCommandAllowed("writer", "margins", false);
    if (marginGate.toastMessage) showCommandExecutionToast(marginGate.toastMessage);
    return;
  }
  activeBeforeUserMutate?.();
  const cur = getPageMarginsTwips();
  setPageMarginsTwips({ topTwips: topTw, bottomTwips: bottomTw, leftTwips: cur.leftTwips, rightTwips: cur.rightTwips });
  page.style.padding = getCurrentPagePaddingCss();
  activeEmitMutation?.();
}

function executeGuardedPageViewCommand(cmdId: string, payload?: string): boolean {
  const normCmd = cmdId.trim().toLowerCase();
  const isPrintPreviewCmd = normCmd === "printpreview" || normCmd === "fileprintpreview";
  if (isPrintPreviewCmd && !canActiveEditorPrint()) {
    showCommandExecutionToast(t("docspace.editor.copyBlockedToast"));
    return false;
  }
  const isPureBrowse = isPrintPreviewCmd || normCmd === "goto" || normCmd === "find" || normCmd === "copy";
  const gate = checkActiveEditorCommandAllowed("writer", cmdId, isPureBrowse);
  if (!gate.allowed) {
    if (gate.toastMessage) showCommandExecutionToast(gate.toastMessage);
    return false;
  }
  if (!isPureBrowse) activeRawBeforeUserMutate?.();
  const applied = applyCommandToWriterPage(cmdId, payload, cmdId);
  if (applied && !isPureBrowse) activeEmitMutation?.();
  return applied;
}

function createTypoPageViewHost(page: HTMLElement): WriterTypoPageViewHost {
  let lastContextSignature = "";
  const hostSpec = {
    getPageSetup: buildActiveTypoPageSetup,
    getDecorations: buildActiveTypoDecorations,
    onSelectionChange: (range: Range | null) => {
      setSavedWriterRange(range);
      syncRibbonWithPageState(page);
      syncRulerSlidersFromActiveParagraph(page);
      refreshStylePaneIfOpen(page, () => commitExternalDialogMutation(page));
    },
    onObjectFocus: (target: HTMLElement | null) => {
      const state = focusWriterObjectFromPageView(page, target);
      const sig = `${state.contextKind}:${state.contextualTabIds.join(",")}`;
      if (sig === lastContextSignature) return;
      lastContextSignature = sig;
      activeContextCallback?.(state);
    },
    onContentMutated: () => activeEmitMutation?.(),
    setHeaderFooterText,
    onHeaderFooterEditingChange: (active: boolean) => {
      isSyncingHeaderFooterFromPageView = true;
      try {
        setHeaderFooterSeekMode(page, active, getActiveSinglePageHeightPx(), emitHeaderFooterContextState);
      } finally {
        isSyncingHeaderFooterFromPageView = false;
      }
    },
    isRulerVisible: () => !isRulerHidden,
    onVerticalMarginsChanged: (topTw: number, bottomTw: number) => applyGuardedPageViewVerticalMargins(page, topTw, bottomTw),
    onExecuteCommand: (cmdId: string, payload?: string) => executeGuardedPageViewCommand(cmdId, payload),
    onBeforeUserMutate: () => activeBeforeUserMutate?.(),
    onRawBeforeUserMutate: () => activeRawBeforeUserMutate?.(),
    onCompositionEnd: () => notifyWriterImeCompositionEnd()
  };
  return hostSpec;
}

function commitExternalDialogMutation(page: HTMLElement): void {
  activeEmitMutation?.();
  refreshPagePaginationAndRuler(page);
  syncRibbonWithPageState(page);
  refreshStylePaneIfOpen(page, () => commitExternalDialogMutation(page));
  activeTypoPageView?.requestRelayout();
}

function mountTypoPageView(page: HTMLElement, viewport: HTMLElement): void {
  activeTypoPageView?.destroy();
  const initialCaret = lastPageViewCaretDocKey === activeCanvasDocKey ? lastPageViewCaret : null;
  const view = createWriterTypoPageView(page, createTypoPageViewHost(page), { initialCaret });
  activeTypoPageView = view;
  registerWriterNavigationBridge(view);
  registerTocRealPageNumberResolver((node) => view.getPageNumberOfNode(node));
  registerTocSyncRelayoutTrigger(() => view.flushLayoutNow());
  registerReviewPageJumpHandler((node) => view.jumpToSourceNode(node));
  viewport.classList.add(PAGE_VIEW_ON_CLASS);
  viewport.appendChild(view.element);
  const sourceZoom = Number.parseFloat(page.style.zoom);
  if (Number.isFinite(sourceZoom) && sourceZoom > 0) pageViewZoomPercent = sourceZoom;
  page.style.removeProperty("zoom");
  view.setGridColumns(getWriterZoomSnapshot().columns);
  view.setZoom(pageViewZoomPercent / 100);
  if (page.isConnected) view.start();
  else window.setTimeout(() => view.start(), 0);
}

function unmountTypoPageView(viewport: HTMLElement | null): void {
  if (activeTypoPageView) {
    lastPageViewCaret = activeTypoPageView.getCaretPosition();
    lastPageViewCaretDocKey = activeCanvasDocKey;
  }
  registerWriterNavigationBridge(null);
  registerTocRealPageNumberResolver(null);
  registerTocSyncRelayoutTrigger(null);
  registerReviewPageJumpHandler(null);
  activeTypoPageView?.destroy();
  activeTypoPageView = null;
  viewport?.classList.remove(PAGE_VIEW_ON_CLASS);
  const page = viewport?.querySelector<HTMLElement>("#wo-writer-active-page");
  if (page && pageViewZoomPercent !== DEFAULT_ZOOM_PERCENT) page.style.zoom = `${pageViewZoomPercent}%`;
}

let isWebViewImeComposing = false;
const writerImeCompositionEndHooks = new Set<() => void>();

function notifyWriterImeCompositionEnd(): void {
  for (const hookFn of [...writerImeCompositionEndHooks]) {
    hookFn();
  }
}

export function isWriterImeComposing(): boolean {
  return isWebViewImeComposing || Boolean(activeTypoPageView?.isImeComposing());
}

export function onWriterImeCompositionEnd(listener: () => void): () => void {
  writerImeCompositionEndHooks.add(listener);
  return () => {
    writerImeCompositionEndHooks.delete(listener);
  };
}

export function getActiveWriterPageSourceBlock(pageOverride?: HTMLElement | null): Element | null {
  const pageEl = pageOverride ?? (typeof document !== "undefined" ? document.getElementById("wo-writer-active-page") : null);
  if (!pageEl) return null;
  if (activeTypoPageView) {
    return activeTypoPageView.getActiveSourceBlockElement();
  }
  const selAnchor = typeof window !== "undefined" ? window.getSelection()?.anchorNode ?? null : null;
  let curBlock: Element | null = selAnchor instanceof Element ? selAnchor : selAnchor?.parentElement ?? null;
  while (curBlock && curBlock.parentElement !== pageEl) {
    curBlock = curBlock.parentElement;
  }
  return curBlock && curBlock.parentElement === pageEl ? curBlock : null;
}

export function requestActiveWriterTypoRelayout(): void {
  activeTypoPageView?.requestRelayout();
}

let retainedWriterBlobUrlChecker: ((blobUrl: string) => boolean) | null = null;

export function registerRetainedWriterBlobUrlChecker(checker: ((blobUrl: string) => boolean) | null): void {
  retainedWriterBlobUrlChecker = checker;
}

export function extractBlobUrlsFromWriterHtml(writerHtml: string | undefined): string[] {
  if (!writerHtml) return [];
  const uniqueUrls = new Set<string>();
  for (const match of writerHtml.matchAll(/blob:[^\s"'<>)]+/g)) {
    if (match[0]) uniqueUrls.add(match[0]);
  }
  return [...uniqueUrls];
}

export function revokeWriterHtmlBlobUrls(
  writerHtml: string | undefined,
  shouldSkipUrl?: (blobUrl: string) => boolean
): number {
  const urls = extractBlobUrlsFromWriterHtml(writerHtml);
  let revokedCount = 0;
  for (const blobUrl of urls) {
    if (shouldSkipUrl?.(blobUrl)) continue;
    if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
      URL.revokeObjectURL(blobUrl);
      revokedCount += 1;
    }
  }
  return revokedCount;
}

export function getActiveWriterTypoPageViewForTest(): unknown {
  return activeTypoPageView;
}

function shouldKeepMediaBlobUrlOnUnmount(blobUrl: string, forcePreserve: boolean): boolean {
  if (!blobUrl.startsWith("blob:")) return true;
  if (forcePreserve) return true;
  return Boolean(retainedWriterBlobUrlChecker?.(blobUrl));
}

function stopWriterCanvasMediaAndSpeech(scopeEl: ParentNode | null, preserveBlobUrls: boolean): void {
  if (typeof window !== "undefined") {
    try {
      window.speechSynthesis?.cancel();
    } catch (speechErr: unknown) {
      if (speechErr instanceof Error && speechErr.message.length < 0) return;
    }
  }
  if (!scopeEl) return;
  scopeEl.querySelectorAll<HTMLMediaElement>("audio, video").forEach((mediaEl) => {
    const rawSrc = mediaEl.getAttribute("src") || mediaEl.currentSrc || "";
    try {
      mediaEl.pause();
    } catch (pauseErr: unknown) {
      if (pauseErr instanceof Error && pauseErr.message.length < 0) return;
    }
    mediaEl.querySelectorAll<HTMLSourceElement>("source[src]").forEach((sourceNode) => {
      const childSrc = sourceNode.getAttribute("src") ?? "";
      if (!shouldKeepMediaBlobUrlOnUnmount(childSrc, preserveBlobUrls)) {
        if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
          URL.revokeObjectURL(childSrc);
        }
        sourceNode.removeAttribute("src");
      }
    });
    if (!shouldKeepMediaBlobUrlOnUnmount(rawSrc, preserveBlobUrls)) {
      if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
        URL.revokeObjectURL(rawSrc);
      }
      mediaEl.removeAttribute("src");
      try {
        mediaEl.load();
      } catch (loadErr: unknown) {
        if (loadErr instanceof Error && loadErr.message.length < 0) return;
      }
    }
  });
}

export function unmountActiveWriterCanvas(options?: { preserveBlobUrls?: boolean }): void {
  writerTabSessionEpoch += 1;
  isWebViewImeComposing = false;
  activeRawBeforeUserMutate = null;
  registerAiEditorWriteHooks(null);
  closeWriterFloatingOverlays();
  clearFormatPainterState();
  clearWriterObjectSelectionOverlays();
  clearVerticalRulerGuide();
  removeRulerGuideLine();
  removeTableResizeGuides();
  purgeResidualWriterOverlayDom();
  const pageEl = typeof document !== "undefined" ? document.getElementById("wo-writer-active-page") : null;
  const viewportEl = pageEl?.parentElement ?? (typeof document !== "undefined" ? document.querySelector(".writer-viewport") : null);
  stopWriterCanvasMediaAndSpeech(viewportEl ?? pageEl, Boolean(options?.preserveBlobUrls));
  unmountTypoPageView(pageEl?.parentElement ?? null);
  exitWriterBookReadingMode();
  disposeWriterObjectListeners();
  unbindWriterSelectionTracker();
  unsubscribeCanvasLocale?.();
  unsubscribeCanvasLocale = null;
}

function applyResolvedZoomResult(page: HTMLElement, result: AdaptiveZoomResult): void {
  pageViewZoomPercent = clampZoomPercent(result.percent);
  updateWriterZoomSnapshot({ ...result, percent: pageViewZoomPercent });
  if (activeTypoPageView) {
    activeTypoPageView.setGridColumns(result.columns);
    activeTypoPageView.setZoom(pageViewZoomPercent / 100);
    page.style.removeProperty("zoom");
  } else {
    page.style.zoom = `${pageViewZoomPercent}%`;
  }
  syncRulerZoomScale();
}

function computeFitZoomForPage(page: HTMLElement, mode: ZoomFitMode, cols = 2): AdaptiveZoomResult {
  const viewport = page.parentElement;
  const viewW = viewport?.clientWidth || window.innerWidth || 1400;
  const viewH = viewport?.clientHeight || window.innerHeight || 900;
  const pageW = getActiveSinglePageWidthPx();
  const pageH = getActiveSinglePageHeightPx();
  const margins = getPageMarginsTwips();
  const contentW = Math.max(120, pageW - Math.round((margins.leftTwips + margins.rightTwips) / TWIPS_PER_CSS_PX));
  return computeAdaptiveZoomPercent({
    mode,
    customPercent: pageViewZoomPercent,
    viewportWidthPx: viewW,
    viewportHeightPx: viewH,
    pageWidthPx: pageW,
    pageHeightPx: pageH,
    contentWidthPx: contentW,
    gridCols: cols,
    gapPx: 16
  });
}

export function setWriterZoomPercentDirect(percent: number): void {
  const page = document.getElementById("wo-writer-active-page");
  if (!page) return;
  applyResolvedZoomResult(page, { percent: clampZoomPercent(percent), columns: 1, mode: "percent" });
}

export function openWriterZoomModalFromStatusBar(): void {
  const page = document.getElementById("wo-writer-active-page");
  if (!page) return;
  openWriterZoomDialog(
    { ...getWriterZoomSnapshot(), percent: pageViewZoomPercent },
    (mode, cols) => computeFitZoomForPage(page, mode, cols).percent,
    (res) => {
      applyResolvedZoomResult(page, res);
      showCommandExecutionToast(t("writer.zoomDlg.appliedToast", { percent: res.percent }));
    }
  );
}

export function isWriterEyeCareEnabled(): boolean {
  return isEyeCareGreen;
}

export function toggleWriterEyeCareFromStatusBar(): void {
  const page = document.getElementById("wo-writer-active-page");
  if (!page) return;
  isEyeCareGreen = !isEyeCareGreen;
  syncPageLayoutStyles(page);
  activeTypoPageView?.requestRelayout();
  syncRibbonWithPageState(page);
}

export function toggleWriterOutlineFromStatusBar(): void {
  const page = document.getElementById("wo-writer-active-page");
  if (!page) return;
  toggleOutlineView(page);
  activeTypoPageView?.requestRelayout();
  syncRibbonWithPageState(page);
}

/**
 * 「显示比例」命令写的是编辑器的 CSS zoom。页面视图里编辑器是排版依据，不能缩放 (提取到的几何会跟着变)：
 * 把比例转给页面视图，并清掉编辑器上的 zoom。
 */
function moveSourceZoomToPageView(page: HTMLElement): void {
  if (!activeTypoPageView) return;
  const percent = Number.parseFloat(page.style.zoom);
  if (!Number.isFinite(percent) || percent <= 0) return;
  pageViewZoomPercent = percent;
  page.style.removeProperty("zoom");
  activeTypoPageView.setZoom(percent / 100);
}

export function getWriterViewMode(): WriterViewMode {
  return activeViewMode;
}

function exitOutlineViewIfActive(page: HTMLElement): void {
  if (!page.classList.contains("wo-outline-mode")) return;
  page.classList.remove("wo-outline-mode");
  activeContextCallback?.({
    contextualTabIds: [],
    shouldRaiseFirstTab: false,
    contextKind: "modeExit"
  });
  document.querySelectorAll<HTMLElement>("[data-wo-status-action='outline']").forEach((btn) => {
    btn.classList.remove("is-active");
  });
}

/** 切换视图 (视图 → 页面 / Web 版式，状态栏视图按钮)；选择会记住。 */
export function setWriterViewMode(mode: WriterViewMode): void {
  activeViewMode = mode;
  try {
    window.localStorage.setItem(VIEW_MODE_STORAGE_KEY, mode);
  } catch (err: unknown) {
    // 隐私模式等禁用 localStorage 时只在本次会话生效。
    console.warn(t("writer.canvas.viewModeSaveWarn", { detail: String(err) }));
  }
  const page = document.getElementById("wo-writer-active-page");
  const viewport = page?.parentElement ?? null;
  if (!page || !viewport) return;
  exitOutlineViewIfActive(page);
  syncPageLayoutStyles(page);
  if (mode === "page") {
    if (!activeTypoPageView) mountTypoPageView(page, viewport);
    activeTypoPageView?.requestRelayout();
    activeTypoPageView?.focus();
  } else {
    unmountTypoPageView(viewport);
    page.focus({ preventScroll: true });
  }
  syncRibbonWithPageState(page);
  document.querySelectorAll<HTMLElement>("[data-wo-view-mode]").forEach((btn) => {
    btn.classList.toggle("is-active", btn.dataset.woViewMode === mode);
  });
}

/** 功能区页眉页脚命令要编辑的区域 (插入页脚、页码 → 页脚)，供页面视图打开对应输入框。 */
let pendingHeaderFooterZone: HeaderFooterZone = "header";
/** 页面视图自己发起的进入/退出 (双击、Esc) 同步到编辑器时，不再回调页面视图。 */
let isSyncingHeaderFooterFromPageView = false;

function emitHeaderFooterContextState(isSeekActive: boolean): void {
  isHeaderFooterEditorOpen = isSeekActive;
  if (!isSyncingHeaderFooterFromPageView) activeTypoPageView?.editHeaderFooter(isSeekActive ? pendingHeaderFooterZone : null);
  activeContextCallback?.({
    contextualTabIds: isSeekActive ? ["CT_HeaderFooter"] : [],
    shouldRaiseFirstTab: isSeekActive,
    contextKind: isSeekActive ? "headerFooter" : "none"
  });
}

function navigateOrAppendWebTableCell(
  tableEl: HTMLTableElement,
  cell: HTMLTableCellElement,
  backward: boolean,
  sel: Selection,
  emitMutation: () => void
): void {
  const cells = Array.from(tableEl.querySelectorAll<HTMLTableCellElement>("td, th"));
  const curIdx = cells.indexOf(cell);
  let targetCell = cells[backward ? curIdx - 1 : curIdx + 1];
  if (!targetCell && !backward && curIdx === cells.length - 1 && !isWriterStructureLockedByPolicy()) {
    const lastRow = tableEl.rows[tableEl.rows.length - 1];
    if (lastRow) {
      activeRawBeforeUserMutate?.();
      const newRow = lastRow.cloneNode(true) as HTMLTableRowElement;
      Array.from(newRow.cells).forEach((cellEl) => { cellEl.innerHTML = "<br/>"; delete cellEl.dataset.woFormula; });
      lastRow.after(newRow);
      targetCell = newRow.cells[0];
      emitMutation();
    }
  }
  if (targetCell) {
    const nextRng = document.createRange();
    nextRng.selectNodeContents(targetCell);
    nextRng.collapse(true);
    sel.removeAllRanges();
    sel.addRange(nextRng);
  }
}

function ensureWebPageHasEditableParagraph(page: HTMLElement, sel?: Selection | null): void {
  if (activeTypoPageView) return;
  const hasAnyElement = page.children.length > 0;
  const rawText = (page.textContent ?? "").replace(/\u200b/g, "");
  if (hasAnyElement || rawText.length > 0) return;
  const fallbackPara = document.createElement("p");
  fallbackPara.appendChild(document.createElement("br"));
  page.innerHTML = "";
  page.appendChild(fallbackPara);
  const activeSel = sel ?? (typeof window !== "undefined" ? window.getSelection() : null);
  if (activeSel && (typeof document === "undefined" || page.contains(document.activeElement) || document.activeElement === page)) {
    const nextRng = document.createRange();
    nextRng.setStart(fallbackPara, 0);
    nextRng.collapse(true);
    activeSel.removeAllRanges();
    activeSel.addRange(nextRng);
  }
}

function handleWebParagraphOrMidListTab(
  page: HTMLElement,
  ev: KeyboardEvent,
  rng: Range,
  sel: Selection,
  startEl: HTMLElement,
  emitMutation: () => void
): boolean {
  const insideForm = isActiveWebSelectionInsideFormControl(page);
  if (isWriterBodyEditLockedByPolicy(insideForm) || isEditActionBlockedByProtection(getDocProtectionSnapshot(), insideForm)) {
    ev.preventDefault();
    return true;
  }
  const blockEl = startEl.closest<HTMLElement>("p, h1, h2, h3, h4, h5, h6, blockquote, li, div");
  if (ev.shiftKey) {
    ev.preventDefault();
    if (!blockEl || blockEl === page || blockEl.tagName === "LI" || !isCollapsedRangeAtContainerStart(rng, blockEl)) {
      return true;
    }
    activeRawBeforeUserMutate?.();
    const curIndent = Number.parseFloat(blockEl.style.textIndent || "0");
    if (Number.isFinite(curIndent) && curIndent > 0) {
      blockEl.style.textIndent = "0pt";
    } else {
      applyCommandToWriterPage("DecreaseIndent");
    }
    emitMutation();
    return true;
  }
  ev.preventDefault();
  activeRawBeforeUserMutate?.();
  if (!rng.collapsed) rng.deleteContents();
  if (blockEl && blockEl !== page && !blockEl.style.whiteSpace) {
    blockEl.style.whiteSpace = "pre-wrap";
  }
  const tabNode = document.createTextNode("\t");
  const curRng = sel.rangeCount > 0 ? sel.getRangeAt(0) : rng;
  curRng.insertNode(tabNode);
  const afterRng = document.createRange();
  afterRng.setStartAfter(tabNode);
  afterRng.collapse(true);
  sel.removeAllRanges();
  sel.addRange(afterRng);
  emitMutation();
  return true;
}

function willStructuredDeleteMutateDom(page: HTMLElement, rng: Range, forward: boolean, startEl: HTMLElement): boolean {
  const startCell = startEl.closest<HTMLTableCellElement>("td, th");
  const endNode = rng.endContainer instanceof HTMLElement ? rng.endContainer : rng.endContainer.parentElement;
  const endCell = endNode?.closest<HTMLTableCellElement>("td, th") ?? null;
  if (startCell && endCell && startCell !== endCell && startCell.closest("table") === endCell.closest("table")) {
    return true;
  }
  if (startCell || forward || !rng.collapsed) return false;
  const liEl = startEl.closest<HTMLElement>("li");
  if (liEl && page.contains(liEl) && isCollapsedRangeAtContainerStart(rng, liEl)) return true;
  const headingEl = startEl.closest<HTMLElement>("[data-wo-heading-marker]");
  return Boolean(headingEl && page.contains(headingEl) && isCollapsedRangeAtContainerStart(rng, headingEl));
}

function willStructuredEnterMutateDom(page: HTMLElement, rng: Range, startEl: HTMLElement): boolean {
  const cellEl = startEl.closest<HTMLTableCellElement>("td, th");
  const tableEl = cellEl?.closest("table") ?? null;
  if (cellEl && tableEl) {
    return rng.collapsed && page.firstElementChild === tableEl && tableEl.rows[0]?.cells[0] === cellEl && isCollapsedRangeAtContainerStart(rng, cellEl);
  }
  const liEl = startEl.closest<HTMLElement>("li");
  if (liEl && page.contains(liEl)) return true;
  const blockEl = startEl.closest<HTMLElement>("h1, h2, h3, h4, h5, h6, p, blockquote");
  if (!blockEl || !page.contains(blockEl)) return false;
  if (/^H[1-6]$/.test(blockEl.tagName)) return true;
  return Boolean(blockEl.dataset.woStyleId && blockEl.dataset.woStyleId !== "normal");
}

type StructuredEnterCompatFn = (
  pageElement: HTMLElement,
  selectionObj: Selection,
  onBeforeMutate?: () => void
) => boolean;

function handleWebStructuredDeleteKey(
  page: HTMLElement,
  ev: KeyboardEvent,
  rng: Range,
  sel: Selection,
  startEl: HTMLElement,
  emitMutation: () => void
): boolean {
  const insideForm = isActiveWebSelectionInsideFormControl(page);
  if (isWriterBodyEditLockedByPolicy(insideForm) || isEditActionBlockedByProtection(getDocProtectionSnapshot(), insideForm)) {
    ev.preventDefault();
    return true;
  }
  let snapFired = false;
  const fireRawSnap = (): void => { if (!snapFired) { snapFired = true; activeRawBeforeUserMutate?.(); } };
  if (tryHandleStructuredWriterDelete.length < 5 && willStructuredDeleteMutateDom(page, rng, ev.key === "Delete", startEl)) {
    const hasFifthParam = /\([^)]*,[^)]*,[^)]*,[^)]*,/.test(Function.prototype.toString.call(tryHandleStructuredWriterDelete));
    if (!hasFifthParam) fireRawSnap();
  }
  const outcome = tryHandleStructuredWriterDelete(page, sel, ev.key === "Delete", false, fireRawSnap);
  if (outcome === "blocked") { ev.preventDefault(); return true; }
  if (outcome === "mutated") {
    ev.preventDefault();
    ensureWebPageHasEditableParagraph(page, sel);
    emitMutation();
    return true;
  }
  return false;
}

function handleWebStructuredEnterKey(
  page: HTMLElement,
  ev: KeyboardEvent,
  rng: Range,
  sel: Selection,
  startEl: HTMLElement,
  emitMutation: () => void
): boolean {
  const insideForm = isActiveWebSelectionInsideFormControl(page);
  if (isWriterBodyEditLockedByPolicy(insideForm) || isEditActionBlockedByProtection(getDocProtectionSnapshot(), insideForm)) {
    ev.preventDefault();
    return true;
  }
  let snapFired = false;
  const fireRawSnap = (): void => { if (!snapFired) { snapFired = true; activeRawBeforeUserMutate?.(); } };
  const hasThirdParam = /\([^)]*,[^)]*,/.test(Function.prototype.toString.call(tryHandleStructuredWriterEnter));
  if (!hasThirdParam && willStructuredEnterMutateDom(page, rng, startEl)) {
    fireRawSnap();
  }
  const enterHandler: StructuredEnterCompatFn = tryHandleStructuredWriterEnter;
  if (enterHandler(page, sel, fireRawSnap)) {
    ev.preventDefault();
    emitMutation();
    return true;
  }
  return false;
}

function handleWebViewTableTabAndEnter(page: HTMLElement, ev: KeyboardEvent, emitMutation: () => void): boolean {
  if (activeTypoPageView || ev.isComposing || ev.ctrlKey || ev.metaKey || ev.altKey) return false;
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return false;
  const rng = sel.getRangeAt(0);
  const startEl = rng.startContainer instanceof HTMLElement ? rng.startContainer : rng.startContainer.parentElement;
  if (!startEl || !page.contains(startEl)) return false;

  if (ev.key === "Tab") {
    const cell = startEl.closest<HTMLTableCellElement>("td, th");
    const tableEl = cell?.closest("table");
    if (cell && tableEl) {
      ev.preventDefault();
      navigateOrAppendWebTableCell(tableEl, cell, ev.shiftKey, sel, emitMutation);
      return true;
    }
    const liEl = startEl.closest<HTMLElement>("li");
    if (liEl && page.contains(liEl) && (!rng.collapsed || isCollapsedRangeAtContainerStart(rng, liEl))) {
      ev.preventDefault();
      if (isWriterBodyEditLockedByPolicy(false)) return true;
      activeRawBeforeUserMutate?.();
      applyCommandToWriterPage(ev.shiftKey ? "DecreaseIndent" : "IncreaseIndent");
      emitMutation();
      return true;
    }
    return handleWebParagraphOrMidListTab(page, ev, rng, sel, startEl, emitMutation);
  }
  if (ev.key === "Backspace" || ev.key === "Delete") {
    return handleWebStructuredDeleteKey(page, ev, rng, sel, startEl, emitMutation);
  }
  if (ev.key === "Enter" && !ev.shiftKey) {
    return handleWebStructuredEnterKey(page, ev, rng, sel, startEl, emitMutation);
  }
  return false;
}

const WEB_FORMAT_KEY_CMD_MAP: Readonly<Record<string, string>> = {
  b: "Bold",
  i: "Italic",
  u: "Underline"
};

const WEB_BEFOREINPUT_CMD_MAP: Readonly<Record<string, string>> = {
  formatBold: "Bold",
  formatItalic: "Italic",
  formatUnderline: "Underline"
};

function handleWebFormattingShortcutKeyDown(ev: KeyboardEvent): boolean {
  if (activeTypoPageView || ev.altKey || ev.shiftKey) return false;
  if (!ev.ctrlKey && !ev.metaKey) return false;
  const mappedCmd = WEB_FORMAT_KEY_CMD_MAP[ev.key.toLowerCase()];
  if (!mappedCmd) return false;
  const gate = checkActiveEditorCommandAllowed("writer", mappedCmd, false);
  if (!gate.allowed || !isCommandAllowedUnderProtection(mappedCmd)) {
    ev.preventDefault();
    ev.stopPropagation?.();
    if (!gate.allowed && gate.toastMessage) showCommandExecutionToast(gate.toastMessage);
    return true;
  }
  activeBeforeUserMutate?.();
  return false;
}

function isActiveWebSelectionInsideFormControl(pageEl: HTMLElement | null): boolean {
  if (!pageEl || typeof window === "undefined") return false;
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return false;
  const rng = sel.getRangeAt(0);
  const startEl = rng.startContainer instanceof Element ? rng.startContainer : rng.startContainer.parentElement;
  const endEl = rng.endContainer instanceof Element ? rng.endContainer : rng.endContainer.parentElement;
  const startCtrl = startEl?.closest<HTMLElement>("[data-wo-cc], [data-wo-form-field]") ?? null;
  const endCtrl = endEl?.closest<HTMLElement>("[data-wo-cc], [data-wo-form-field]") ?? null;
  return Boolean(startCtrl && startCtrl === endCtrl && pageEl.contains(startCtrl));
}

function handlePageBeforeInput(ev: Event): void {
  const pageEl = typeof document !== "undefined" ? document.getElementById("wo-writer-active-page") : null;
  const insideForm = isActiveWebSelectionInsideFormControl(pageEl);
  if (isWriterBodyEditLockedByPolicy(insideForm)) {
    ev.preventDefault();
    return;
  }
  const inputType = (ev as InputEvent).inputType ?? "";
  const mappedCmd = WEB_BEFOREINPUT_CMD_MAP[inputType];
  if (mappedCmd) {
    const gate = checkActiveEditorCommandAllowed("writer", mappedCmd, false);
    if (!gate.allowed || !isCommandAllowedUnderProtection(mappedCmd)) {
      ev.preventDefault();
      return;
    }
  } else if (isEditActionBlockedByProtection(getDocProtectionSnapshot(), insideForm)) {
    ev.preventDefault();
    return;
  }
  if (inputType === "insertParagraph" || inputType === "insertLineBreak") {
    activeRawBeforeUserMutate?.();
  } else {
    activeBeforeUserMutate?.();
  }
}

function handleFieldKeyDown(page: HTMLElement, ev: KeyboardEvent, emitMutation: () => void): void {
  if (handleWebFormattingShortcutKeyDown(ev)) return;
  if (handleWebViewTableTabAndEnter(page, ev, emitMutation)) return;
  if (ev.key !== "F9") return;
  ev.preventDefault();
  const totalPages = activeTypoPageView?.getPageCount() ?? 1;
  if (ev.altKey) {
    const res = toggleAllFieldsCodeDisplay(page, totalPages);
    showCommandExecutionToast(
      t(res.isShowingCode ? "writer.deepFeatures.fieldsToggledCodeToast" : "writer.deepFeatures.fieldsToggledResultToast", { count: res.count })
    );
  } else {
    const count = refreshAllFieldsInPage(page, totalPages);
    showCommandExecutionToast(t("writer.deepFeatures.fieldsRefreshedToast", { count }));
  }
  emitMutation();
}

function extractPlainTextFromRichClipboard(rawHtml: string, rawPlain: string): string {
  if (rawPlain) return rawPlain;
  const sanitized = sanitizeUntrustedRichHtml(rawHtml);
  if (typeof DOMParser !== "undefined") {
    const parsedDoc = new DOMParser().parseFromString(sanitized, "text/html");
    return parsedDoc.body.textContent ?? "";
  }
  return sanitized.replace(/<[^>]*>/g, "");
}

function escapePlainTextAsSafeHtml(plainText: string): string {
  return plainText
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\r?\n/g, "<br/>");
}

export function normalizeSingleLineFormPasteText(rawPlain: string): string {
  return rawPlain.replace(/[\r\n]+/g, " ");
}

function asClosestCapableElement(candidate: unknown): HTMLElement | null {
  if (!candidate || typeof candidate !== "object") return null;
  if (typeof (candidate as HTMLElement).closest === "function") return candidate as HTMLElement;
  const parentEl = (candidate as { parentElement?: unknown }).parentElement;
  return parentEl && typeof (parentEl as HTMLElement).closest === "function" ? (parentEl as HTMLElement) : null;
}

function resolveTargetFormControlForPaste(page: HTMLElement, eventTarget: EventTarget | null): HTMLElement | null {
  const sel = typeof window !== "undefined" ? window.getSelection() : null;
  if (sel && sel.rangeCount > 0) {
    const rng = sel.getRangeAt(0);
    if (page.contains(rng.startContainer) || page.contains(rng.endContainer)) {
      const startCtrl = asClosestCapableElement(rng.startContainer)?.closest<HTMLElement>("[data-wo-cc], [data-wo-form-field]") ?? null;
      const endCtrl = asClosestCapableElement(rng.endContainer)?.closest<HTMLElement>("[data-wo-cc], [data-wo-form-field]") ?? null;
      if (startCtrl && startCtrl === endCtrl && page.contains(startCtrl)) return startCtrl;
      return null;
    }
  }
  const targetCtrl = asClosestCapableElement(eventTarget)?.closest<HTMLElement>("[data-wo-cc], [data-wo-form-field]") ?? null;
  return targetCtrl && page.contains(targetCtrl) ? targetCtrl : null;
}

function insertSingleLinePlainIntoFormControl(ctrlEl: HTMLElement, plainText: string): void {
  const sel = typeof window !== "undefined" ? window.getSelection() : null;
  if (sel && sel.rangeCount > 0) {
    const rng = sel.getRangeAt(0);
    if (ctrlEl.contains(rng.startContainer) && ctrlEl.contains(rng.endContainer)) {
      rng.deleteContents();
      const textNode = document.createTextNode(plainText);
      rng.insertNode(textNode);
      rng.setStartAfter(textNode);
      rng.collapse(true);
      sel.removeAllRanges();
      sel.addRange(rng);
      return;
    }
  }
  ctrlEl.appendChild(document.createTextNode(plainText));
}

function applyTrackedWriterPaste(page: HTMLElement, rawHtml: string, rawPlain: string, emitMutation: () => void): void {
  const plainFallback = extractPlainTextFromRichClipboard(rawHtml, rawPlain);
  if (!plainFallback) return;
  if (!applyWriterTrackedEdit(page, "insertFromPaste", plainFallback, emitMutation)) {
    insertHtmlAtActiveCaret(page, `<ins class="wo-rev-ins">${escapePlainTextAsSafeHtml(plainFallback)}</ins>`);
    emitMutation();
  }
  syncRibbonWithPageState(page);
}

export function handleWriterActivePagePaste(
  page: HTMLElement,
  pasteEv: ClipboardEvent,
  emitMutation: () => void
): void {
  if (getActiveEditorGranularRole() === "fill_forms_only") {
    pasteEv.preventDefault();
    const ctrlEl = resolveTargetFormControlForPaste(page, pasteEv.target);
    const singleLinePlain = ctrlEl ? normalizeSingleLineFormPasteText(pasteEv.clipboardData?.getData("text/plain") ?? "") : "";
    if (!ctrlEl || !singleLinePlain) return;
    activeBeforeUserMutate?.();
    insertSingleLinePlainIntoFormControl(ctrlEl, singleLinePlain);
    emitMutation();
    syncRibbonWithPageState(page);
    return;
  }
  if (isWriterBodyEditLockedByPolicy(false) || isEditActionBlockedByProtection(getDocProtectionSnapshot(), false)) {
    pasteEv.preventDefault();
    return;
  }
  activeBeforeUserMutate?.();
  const rawHtml = pasteEv.clipboardData?.getData("text/html") ?? "";
  if (!rawHtml.trim()) return;
  pasteEv.preventDefault();
  if (isWriterTrackChangesActive() || isTrackChangesOn) {
    applyTrackedWriterPaste(page, rawHtml, pasteEv.clipboardData?.getData("text/plain") ?? "", emitMutation);
    return;
  }
  const safeHtml = sanitizeUntrustedRichHtml(compressOversizedPasteDataImagesInHtml(rawHtml));
  if (safeHtml) {
    insertHtmlAtActiveCaret(page, safeHtml);
    emitMutation();
    syncRibbonWithPageState(page);
  }
}

function findAncestorWithAttr(startNode: unknown, stopRoot: HTMLElement, attrName: string, expectedVal?: string): HTMLElement | null {
  let cursor = startNode as HTMLElement | null | undefined;
  while (cursor && cursor !== stopRoot) {
    const val = cursor.getAttribute?.(attrName);
    if (val !== null && val !== undefined && (expectedVal === undefined || val === expectedVal)) {
      return cursor;
    }
    cursor = cursor.parentElement;
  }
  return null;
}

export function handleWriterOleDownloadClick(page: HTMLElement, clickEv: Pick<MouseEvent, "target" | "preventDefault" | "stopPropagation">): boolean {
  const btnEl = findAncestorWithAttr(clickEv.target, page, "data-wo-ole-download", "1");
  if (!btnEl) return false;
  clickEv.preventDefault?.();
  clickEv.stopPropagation?.();
  if (!canActiveEditorDownload()) {
    showCommandExecutionToast(t("docspace.editor.copyBlockedToast"));
    return true;
  }
  const hostEl = findAncestorWithAttr(btnEl, page, "data-wo-ole-object", "1") ?? btnEl;
  const fileName = hostEl.getAttribute?.("data-file-name") || btnEl.getAttribute?.("data-file-name") || "attachment.bin";
  const base64Str = hostEl.getAttribute?.("data-wo-embed-base64") || "";
  const embedTarget = hostEl.getAttribute?.("data-wo-embed-target") || "";
  const rawBytes = base64Str
    ? decodeBase64ToBytes(base64Str)
    : (embedTarget ? activeDocxEmbeddings?.get(embedTarget) : undefined);
  if (!rawBytes || typeof document === "undefined" || typeof Blob === "undefined" || typeof URL?.createObjectURL !== "function") {
    return true;
  }
  const blobUrl = URL.createObjectURL(new Blob([new Uint8Array(rawBytes)], { type: MIME_OLE_OBJECT }));
  const tempLink = document.createElement("a");
  tempLink.setAttribute("href", blobUrl);
  tempLink.setAttribute("download", fileName);
  tempLink.style.display = "none";
  document.body?.appendChild(tempLink);
  tempLink.click();
  tempLink.remove();
  URL.revokeObjectURL?.(blobUrl);
  return true;
}

function handleWriterCanvasAnchorClick(page: HTMLElement, clickEv: MouseEvent): void {
  if (handleWriterOleDownloadClick(page, clickEv)) return;
  const targetNode = clickEv.target instanceof Element ? clickEv.target : null;
  const anchorEl = targetNode?.closest<HTMLAnchorElement>('a[href^="#"]');
  if (!anchorEl || !page.contains(anchorEl)) return;
  const rawHref = anchorEl.getAttribute("href") ?? "";
  if (!rawHref.startsWith("#")) return;
  clickEv.preventDefault();
  const destEl = findBookmarkOrAnchorTarget(page, rawHref.slice(1));
  if (!destEl) return;
  if (!activeTypoPageView?.jumpToSourceNode(destEl)) {
    destEl.scrollIntoView({ behavior: "smooth", block: "center" });
  }
}

function bindWriterImeAndInputListeners(page: HTMLElement, emitMutation: () => void): void {
  page.addEventListener("compositionstart", () => {
    isWebViewImeComposing = true;
  });
  page.addEventListener("compositionend", () => {
    isWebViewImeComposing = false;
    emitMutation();
    syncRibbonWithPageState(page);
    notifyWriterImeCompositionEnd();
  });
  page.addEventListener("input", (ev) => {
    const inputEv = ev as InputEvent;
    if (isWebViewImeComposing || inputEv.isComposing) return;
    ensureWebPageHasEditableParagraph(page);
    if (inputEv.inputType === "insertText" && (inputEv.data ?? "").length === 1) {
      applyAutoCorrectOnSelectionInDom(page);
    }
    emitMutation();
    syncRibbonWithPageState(page);
  });
}

function bindWriterPageObservers(
  page: HTMLElement,
  emitMutation: () => void,
  onContextChange?: (state: ContextualFocusState) => void
): void {
  bindWriterSelectionTracker((snapshot) => {
    syncRibbonTypographyState({
      ...snapshot,
      activeMarginKey,
      activePaperKey,
      isLandscape: isLandscapeMode
    });
    syncRulerSlidersFromActiveParagraph(page);
  });
  bindWriterTrackChangesInterceptor(page, emitMutation);
  page.addEventListener("beforeinput", handlePageBeforeInput);
  page.addEventListener("click", (ev) => handleWriterCanvasAnchorClick(page, ev));
  page.addEventListener("paste", (ev) => handleWriterActivePagePaste(page, ev, emitMutation));
  page.addEventListener("cut", () => activeBeforeUserMutate?.());
  bindWriterImeAndInputListeners(page, emitMutation);
  page.addEventListener("keydown", (ev) => handleFieldKeyDown(page, ev, emitMutation));
  page.addEventListener("dblclick", () => {
    if (page.style.opacity === "0.52") {
      setHeaderFooterSeekMode(page, false, getActiveSinglePageHeightPx(), emitHeaderFooterContextState);
    }
  });
  const triggerCmd = (cmdId: string, payload?: string, lbl?: string): void => {
    const isPureCopy = cmdId.trim().toLowerCase() === "copy";
    const gate = checkActiveEditorCommandAllowed("writer", cmdId, isPureCopy);
    if (!gate.allowed) {
      if (gate.toastMessage) showCommandExecutionToast(gate.toastMessage);
      return;
    }
    activeBeforeUserMutate?.();
    applyCommandToWriterPage(cmdId, payload, lbl);
    if (!isPureCopy) emitMutation();
  };
  bindWriterInteractiveOverlays(page, triggerCmd, emitMutation);
  bindWriterContextualObjectObserver(page, triggerCmd, emitMutation, onContextChange);
}

function preloadWriterReverseDataBundles(): void {
  void ensureChineseDictAndThemesLoaded();
  void ensureWordArtAndSegmentLoaded();
  void ensureUiEntriesMenusLoaded();
  void ensureTcscAndSpellLoaded();
  void ensureOmathGalleryLoaded();
  void ensureRecognizeContentLoaded();
}

function bindCanvasLocaleRefresh(
  page: HTMLElement,
  onContentChange: (nextHtml: string, charCount: number) => void,
  emitMutation: () => void
): void {
  unsubscribeCanvasLocale?.();
  unsubscribeCanvasLocale = onLocaleChange(() => {
    if (!page.isConnected) return;
    const oldFindBar = document.getElementById("wo-writer-find-bar");
    if (oldFindBar) {
      oldFindBar.replaceWith(buildWriterFindReplacePanel(page, onContentChange, () => activeRawBeforeUserMutate?.()));
    }
    refreshPagePaginationAndRuler(page);
    syncWriterReviewAndDocMapPanes(page, emitMutation);
    syncWriterSourceDocumentsPane(page);
    syncWriterSplitWindowPane(page);
    refreshStylePaneIfOpen(page, () => commitExternalDialogMutation(page));
    syncRibbonWithPageState(page);
    activeTypoPageView?.requestRelayout();
  });
}

function refreshCanvasOverlays(page: HTMLElement, emitMutation: () => void): void {
  renderMultiPageGapAndHeaderFooterOverlay(page, getActiveSinglePageHeightPx(), (enter) =>
    setHeaderFooterSeekMode(page, enter, getActiveSinglePageHeightPx(), emitHeaderFooterContextState)
  );
  syncWriterReviewAndDocMapPanes(page, emitMutation);
  syncWriterSourceDocumentsPane(page);
  syncWriterSplitWindowPane(page);
}

const WRITER_WEB_CENTER_INDENT_STYLE_ID = "wo-writer-web-center-indent-style";

function ensureWriterWebCenterIndentStyle(): void {
  if (typeof document === "undefined" || document.getElementById(WRITER_WEB_CENTER_INDENT_STYLE_ID)) return;
  const styleEl = document.createElement("style");
  styleEl.id = WRITER_WEB_CENTER_INDENT_STYLE_ID;
  styleEl.textContent = [
    '#wo-writer-active-page :is(p,h1,h2,h3,h4,h5,h6,div,blockquote)[style*="text-align: center"]:not([style*="text-indent: -"]):not([style*="text-indent:-"]),',
    '#wo-writer-active-page :is(p,h1,h2,h3,h4,h5,h6,div,blockquote)[style*="text-align:center"]:not([style*="text-indent: -"]):not([style*="text-indent:-"]),',
    '#wo-writer-active-page :is(p,h1,h2,h3,h4,h5,h6,div,blockquote)[align="center"]:not([style*="text-indent: -"]):not([style*="text-indent:-"]) {',
    "  text-indent: 0px !important;",
    "}"
  ].join("\n");
  (document.head ?? document.body ?? document.documentElement)?.appendChild(styleEl);
}

function createInitialPageArticle(currentHtml: string): HTMLElement {
  ensureWriterWebCenterIndentStyle();
  const unwrapped = extractOuterHeadingOutlineArticle(currentHtml || "");
  if (unwrapped.spec) activeHeadingOutlineSpec = unwrapped.spec;
  const page = Object.assign(document.createElement("article"), {
    className: "writer-a4-page",
    id: "wo-writer-active-page",
    contentEditable: "true",
    innerHTML: unwrapped.innerHtml || getInitialWriterHtml()
  });
  if (activeHeadingOutlineSpec) {
    page.dataset.woHeadingOutlineSpec = activeHeadingOutlineSpec;
  }
  page.style.position = "relative";
  syncPageLayoutStyles(page);
  if (getDocProtectionSnapshot().isEnforced) applyProtectionToPage(page);
  return page;
}

function syncNoteRefsCleanupIfChanged(page: HTMLElement, prevCounts: { fn: number; en: number }): void {
  const curFn = page.querySelectorAll("sup[data-wo-footnote-ref]").length;
  const curEn = page.querySelectorAll("sup[data-wo-endnote-ref]").length;
  const hasOrphan = (curFn === 0 && Boolean(page.querySelector("section.wo-footnote-store"))) ||
    (curEn === 0 && Boolean(page.querySelector("section.wo-endnote-section")));
  if (curFn !== prevCounts.fn || curEn !== prevCounts.en || hasOrphan) {
    prevCounts.fn = curFn;
    prevCounts.en = curEn;
    renumberAllNotesInPage(page);
  }
}

function createDebouncedBeforeMutateHook(cb?: () => void): () => void {
  let lastSnapAt = 0;
  return () => {
    const now = Date.now();
    if (now - lastSnapAt > 650) {
      lastSnapAt = now;
      cb?.();
    }
  };
}

export function renderWoWriterCanvas(
  currentHtml: string,
  onContentChange: (nextHtml: string, charCount: number) => void,
  onContextChange?: (state: ContextualFocusState) => void,
  docKey = "",
  onBeforeUserMutate?: () => void
): HTMLElement {
  writerTabSessionEpoch += 1;
  activeContextCallback = onContextChange;
  unmountTypoPageView(null);
  activeCanvasDocKey = docKey;
  preloadWriterReverseDataBundles();
  const outerHost = Object.assign(document.createElement("div"), { className: "wpp-viewport" });
  const viewport = Object.assign(document.createElement("div"), { className: "writer-viewport" });
  viewport.style.position = "relative";
  const page = createInitialPageArticle(currentHtml);
  const noteRefCounts = { fn: page.querySelectorAll("sup[data-wo-footnote-ref]").length, en: page.querySelectorAll("sup[data-wo-endnote-ref]").length };
  activeRawBeforeUserMutate = onBeforeUserMutate ?? null;
  activeBeforeUserMutate = createDebouncedBeforeMutateHook(onBeforeUserMutate);

  const emitMutation = (): void => {
    syncNoteRefsCleanupIfChanged(page, noteRefCounts);
    onContentChange(page.innerHTML, (page.innerText || "").length);
    refreshActiveWriterSearchIfOpen(page);
    refreshCanvasOverlays(page, emitMutation);
  };
  activeEmitMutation = emitMutation;
  registerAiEditorWriteHooks({
    canMutate: () => !isEditActionBlockedByProtection(getDocProtectionSnapshot(), false),
    beforeWrite: () => activeRawBeforeUserMutate?.(),
    afterWrite: () => emitMutation()
  });
  registerHeaderFooterBandMutateListener(() => emitMutation());
  bindWriterPageObservers(page, emitMutation, onContextChange);
  bindCanvasLocaleRefresh(page, onContentChange, emitMutation);
  const rulerEl = buildHorzRulerView(getActiveSinglePageWidthPx(), () => {
    activeBeforeUserMutate?.(); page.style.padding = getCurrentPagePaddingCss();
    refreshCanvasOverlays(page, emitMutation); emitMutation();
  });
  viewport.append(buildWriterFindReplacePanel(page, onContentChange, () => activeRawBeforeUserMutate?.()), rulerEl, page);
  outerHost.appendChild(viewport);
  applyRulerVisibility();
  if (activeViewMode === "page") mountTypoPageView(page, viewport);
  window.setTimeout(() => { sanitizeLegacyNestedSpansInPage(page); refreshCanvasOverlays(page, emitMutation); }, 0);
  return outerHost;
}

export function applyRemoteCollabHtmlToWriterCanvas(safeHtml: string): void {
  const pageEl = typeof document !== "undefined" ? document.getElementById("wo-writer-active-page") : null;
  if (!pageEl) return;
  if (pageEl.innerHTML === safeHtml) return;
  pageEl.innerHTML = safeHtml;
  activeTypoPageView?.requestRelayout();
}

function buildDynamicHtmlTable(gridSpec?: string): string {
  const cleanSpec = (gridSpec ?? "3x4").split("|")[0];
  const match = cleanSpec.match(/^(\d+)x(\d+)$/);
  const rowCount = match ? Math.max(1, Number.parseInt(match[1], 10)) : DEFAULT_TABLE_ROWS;
  const colCount = match ? Math.max(1, Number.parseInt(match[2], 10)) : DEFAULT_TABLE_COLS;
  const rowHtmlList: string[] = [];
  for (let i = 1; i <= rowCount; i += 1) {
    const cellHtmlList: string[] = [];
    for (let j = 1; j <= colCount; j += 1) {
      const headCss = i === 1 ? "background:#f2f4f8;font-weight:600;" : "";
      const cellText = i === 1 ? t("writer.object.tableColN", { index: j }) : "";
      cellHtmlList.push(
        `<td style="border:1px solid #94a3b8;padding:6px;${headCss}">${cellText}</td>`
      );
    }
    rowHtmlList.push(`<tr>${cellHtmlList.join("")}</tr>`);
  }
  return `<table style="width:100%;border-collapse:collapse;margin:12px 0;">${rowHtmlList.join("")}</table><p><br/></p>`;
}

function triggerLocalImageInsert(page: HTMLElement): void {
  const originEpoch = writerTabSessionEpoch;
  const input = document.createElement("input");
  input.type = "file";
  input.accept = "image/*";
  input.addEventListener("change", () => {
    const file = input.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (originEpoch !== writerTabSessionEpoch || !page.isConnected) return;
      const dataUrl = String(reader.result ?? "");
      if (!dataUrl || isWriterBodyEditLockedByPolicy(false)) return;
      activeRawBeforeUserMutate?.();
      insertHtmlAtActiveCaret(
        page,
        `<img src="${dataUrl}" alt="${file.name.replace(/"/g, "&quot;")}" style="max-width:85%;height:auto;display:inline-block;" />`
      );
      activeEmitMutation?.();
      activeTypoPageView?.requestRelayout();
    };
    reader.readAsDataURL(file);
  });
  input.click();
}

function buildFontSizeInlineCssMap(targetPt: number): Record<string, string> {
  return { "font-size": `${targetPt}pt` };
}

function syncParentLiFontSizeIfWholeItemSelected(page: HTMLElement, targetPt: number): void {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return;
  const anchorNode = sel.anchorNode;
  const hostEl = anchorNode?.nodeType === Node.ELEMENT_NODE ? (anchorNode as HTMLElement) : anchorNode?.parentElement;
  const liEl = hostEl?.closest<HTMLElement>("li");
  if (!liEl || !page.contains(liEl)) return;
  const selectedLen = sel.toString().replace(/\s+/g, "").length;
  const totalLiLen = (liEl.textContent ?? "").replace(/\s+/g, "").length;
  if (totalLiLen > 0 && selectedLen >= totalLiLen) {
    liEl.style.fontSize = `${targetPt}pt`;
    if (targetPt > 26 && (!liEl.style.lineHeight || liEl.dataset.woAutoTightLh === "1")) {
      liEl.style.lineHeight = "1.22";
      liEl.dataset.woAutoTightLh = "1";
    } else if (
      liEl.dataset.woAutoTightLh === "1" ||
      liEl.style.lineHeight === "1.25" ||
      liEl.style.lineHeight === "1.22"
    ) {
      liEl.style.removeProperty("line-height");
      delete liEl.dataset.woAutoTightLh;
    }
  }
}

function applyFontSizeAndStepCommand(
  page: HTMLElement,
  norm: string,
  payloadValue?: string
): boolean {
  if (norm === "fontsize" && payloadValue !== undefined) {
    const parsed = validateAndParseFontSizeInput(payloadValue, MAX_WRITER_FONT_SIZE_PT);
    if (!parsed.isValid) {
      showNativeDialogModal(t("writer.common.appTitle"), `<p>${parsed.errorMessage}</p>`);
      syncRibbonTypographyState(inspectActiveTypography(page));
      return true;
    }
    syncParentLiFontSizeIfWholeItemSelected(page, parsed.ptValue);
    applyInlineCssToSelection(page, buildFontSizeInlineCssMap(parsed.ptValue), ["font-size"]);
    const trimmedSizeLabel = payloadValue.trim();
    const isChineseSizeName = CHINESE_FONT_SIZE_LIST.some((item) => item.label === trimmedSizeLabel);
    syncRibbonTypographyState({
      ...inspectActiveTypography(page),
      fontSizeDisplay: isChineseSizeName ? trimmedSizeLabel : formatFontSizePtDisplay(parsed.ptValue)
    });
    return true;
  }
  const isGrow = norm.includes("growfont") || norm.includes("increasefont");
  const isShrink = norm.includes("shrinkfont") || norm.includes("decreasefont");
  if (isGrow || isShrink) {
    const currentSnap = inspectActiveTypography(page);
    const nextPt = computeSteppedFontSizePt(currentSnap.fontSizePt, isGrow, MAX_WRITER_FONT_SIZE_PT);
    syncParentLiFontSizeIfWholeItemSelected(page, nextPt);
    applyInlineCssToSelection(page, buildFontSizeInlineCssMap(nextPt), ["font-size"]);
    syncRibbonTypographyState({
      ...inspectActiveTypography(page),
      fontSizeDisplay: formatFontSizePtDisplay(nextPt)
    });
    return true;
  }
  return false;
}

function openFontDialogSynced(page: HTMLElement): boolean {
  openWriterFontDialogForSelection(page, () => {
    activeEmitMutation?.();
    activeTypoPageView?.requestRelayout();
    syncRibbonTypographyState(inspectActiveTypography(page));
  });
  return true;
}

function resolveUnderlineStyleSpec(combined: string): { css: string; styleTag?: string } {
  if (combined.includes("none") || combined.includes("无下划线")) return { css: "none" };
  if (combined.includes("dashdotdot") || combined.includes("双点划")) return { css: "underline dashed", styleTag: "dashDotDot" };
  if (combined.includes("dashdot") || combined.includes("点划")) return { css: "underline dashed", styleTag: "dashDot" };
  if (combined.includes("double") || combined.includes("双下划线")) return { css: "underline double", styleTag: "double" };
  if (combined.includes("wavy") || combined.includes("波浪")) return { css: "underline wavy", styleTag: "wavy" };
  if (combined.includes("dotted") || combined.includes("点式")) return { css: "underline dotted", styleTag: "dotted" };
  if (combined.includes("dashed") || combined.includes("虚线")) return { css: "underline dashed", styleTag: "dashed" };
  if (combined.includes("thick") || combined.includes("粗")) return { css: "underline solid 3px", styleTag: "thick" };
  return { css: "underline solid", styleTag: "solid" };
}

function applyFontEffectCss(page: HTMLElement, combined: string): boolean {
  if (combined.includes("none") || combined.includes("无")) {
    applyInlineCssToSelection(page, { "text-shadow": "" }, ["text-shadow"]);
    return true;
  }
  if (combined.includes("glow") || combined.includes("发光")) {
    applyInlineCssToSelection(page, { "text-shadow": "0 0 8px rgba(54,98,236,0.75)" }, ["text-shadow"]);
    return true;
  }
  if (combined.includes("wordart") || combined.includes("艺术字")) {
    applyInlineCssToSelection(
      page,
      { background: "linear-gradient(90deg,#3662ec,#ec5b2b)", "-webkit-background-clip": "text", color: "transparent", "font-weight": "700" },
      ["color", "background"]
    );
    return true;
  }
  applyInlineCssToSelection(page, { "text-shadow": "2px 2px 4px rgba(15,23,42,0.36)" }, ["text-shadow"]);
  return true;
}

function applyUnderlineAndEffectsCommand(
  page: HTMLElement,
  norm: string,
  payloadValue = ""
): boolean {
  const combined = `${norm} ${payloadValue.toLowerCase()}`;
  if (norm === "morefonteffects" || norm.endsWith("__morefonteffects")) {
    openWriterTextEffectsDialog(page, () => commitExternalDialogMutation(page));
    return true;
  }
  if (norm === "moreunderlines" || norm.endsWith("__moreunderlines")) {
    return openFontDialogSynced(page);
  }
  if (norm === "" || norm === "underline__") {
    restoreWriterSelection(page);
    document.execCommand("underline");
    return true;
  }
  if (norm.startsWith("underline__") || norm.startsWith("underline_")) {
    const spec = resolveUnderlineStyleSpec(combined);
    applyInlineCssToSelection(page, { "text-decoration": spec.css }, ["text-decoration"]);
    const activeRange = getCurrentWriterRange(page);
    const startNode = activeRange?.startContainer;
    const targetEl = startNode?.nodeType === Node.ELEMENT_NODE ? (startNode as HTMLElement) : startNode?.parentElement;
    if (targetEl && page.contains(targetEl) && targetEl.tagName === "SPAN") {
      if (spec.styleTag) targetEl.dataset.woUnderlineStyle = spec.styleTag;
      else delete targetEl.dataset.woUnderlineStyle;
    }
    return true;
  }
  if (norm.includes("fonteffects") || norm.includes("fontshadow") || norm.includes("fontglow")) {
    return applyFontEffectCss(page, combined);
  }
  return false;
}

function applyStylePresetToActiveBlock(
  page: HTMLElement,
  payloadValue: string,
  labelText: string
): void {
  const [styleOrTag, aliasName] = payloadValue.split("|");
  const matched =
    findStyleDefinitionById(styleOrTag) ??
    findStyleByAlias(aliasName || labelText || styleOrTag) ??
    findStyleDefinitionById("normal");
  if (matched) applyStyleDefinitionToPage(page, matched);
  syncRibbonWithPageState(page);
  refreshStylePaneIfOpen(page, () => commitExternalDialogMutation(page));
}

function applyColorOrStyleCommand(
  page: HTMLElement,
  norm: string,
  payloadValue?: string,
  labelText = ""
): boolean {
  if (norm.includes("underlinecolor")) {
    const lineHex = payloadValue === "transparent" ? "" : payloadValue?.startsWith("#") ? payloadValue : "#d93026";
    applyInlineCssToSelection(page, { "text-decoration-line": "underline", "text-decoration-color": lineHex }, ["text-decoration-color"]);
    return true;
  }
  if (norm.includes("fontcolor")) {
    const colorHex = payloadValue === "transparent" ? "#1f2329" : payloadValue?.startsWith("#") ? payloadValue : "#d93026";
    applyInlineCssToSelection(page, { color: colorHex }, ["color"]);
    return true;
  }
  if (norm.includes("highlight") || (norm.includes("shading") && !norm.includes("borders"))) {
    const bgHex = payloadValue === "transparent" ? "" : payloadValue?.startsWith("#") ? payloadValue : "#ffec3d";
    applyInlineCssToSelection(page, { "background-color": bgHex }, ["background-color"]);
    return true;
  }
  if (norm.startsWith("style_") && payloadValue) {
    applyStylePresetToActiveBlock(page, payloadValue, labelText);
    return true;
  }
  if (/^heading[1-9]$/.test(norm)) {
    applyStylePresetToActiveBlock(page, norm, labelText);
    return true;
  }
  if (norm === "tpnewstyle" || norm.endsWith("__tpnewstyle")) {
    openNewOrModifyStyleDialog(page, undefined, () => commitExternalDialogMutation(page));
    return true;
  }
  if (norm === "tpstyleformat" || norm === "styleformat" || norm.endsWith("__tpstyleformat")) {
    toggleWriterStylePane(page, () => commitExternalDialogMutation(page));
    return true;
  }
  return false;
}

function applyAsianAndScalingCommand(page: HTMLElement, norm: string, payloadValue = ""): boolean {
  const onDone = (): void => commitExternalDialogMutation(page);
  if (norm.includes("phoneticguide")) { openWriterPhoneticGuideDialog(page, onDone); return true; }
  if (norm.includes("enclosecharacters")) { openWriterEncloseCharactersDialog(page, onDone); return true; }
  if (norm.includes("combinecharacters")) { openWriterCombineCharactersDialog(page, onDone); return true; }
  if (norm.includes("twolinesinone")) { openWriterTwoLinesDialog(page, onDone); return true; }
  if (norm.includes("fittext")) { openWriterFitTextDialog(page, onDone); return true; }
  if (norm === "characterscalingmore" || norm.endsWith("__characterscalingmore")) {
    openWriterFontDialogForSelection(page, onDone, 1);
    return true;
  }
  if (norm.includes("characterscaling")) {
    const numMatch = `${norm} ${payloadValue}`.match(/(\d{2,3})/);
    const pct = numMatch ? Number.parseInt(numMatch[1], 10) : 100;
    applyCharacterScalingPercent(page, pct);
    onDone();
    return true;
  }
  return false;
}

function applyTypographyCommand(
  page: HTMLElement,
  norm: string,
  payloadValue?: string,
  labelText = ""
): boolean {
  if (applyFontSizeAndStepCommand(page, norm, payloadValue)) return true;
  if (applyAsianAndScalingCommand(page, norm, payloadValue ?? "")) return true;
  if (applyChineseTypographyExtras(page, norm)) return true;
  if (applyUnderlineAndEffectsCommand(page, norm, payloadValue)) return true;
  if (norm.includes("fontname") && payloadValue) {
    const cleanFont = payloadValue.split("|")[0] || payloadValue;
    applyInlineCssToSelection(page, { "font-family": `"${cleanFont}", sans-serif` }, ["font-family"]);
    syncRibbonWithPageState(page, { fontFamily: cleanFont });
    return true;
  }
  if (norm === "shiftf3changecase") {
    const isApplied = cycleSelectionCaseByShortcut(page);
    if (isApplied) activeEmitMutation?.();
    return isApplied;
  }
  if (norm === "font1" || norm === "changecase" || norm === "changecaserainbow" || norm.endsWith("__changecaserainbow")) {
    openWriterChangeCaseDialog(page, () => commitExternalDialogMutation(page));
    return true;
  }
  if (norm.includes("changecase")) {
    const mode = norm.includes("lower") ? "lower" : norm.includes("upper") ? "upper" : norm.includes("sentence") ? "sentence" : norm.includes("title") ? "title" : "toggle";
    return applyCaseModeToSelection(page, mode);
  }
  return applyColorOrStyleCommand(page, norm, payloadValue, labelText);
}

function applyListAndParagraphCommand(
  page: HTMLElement,
  norm: string,
  payloadValue = "",
  labelText = ""
): boolean {
  if (norm.includes("find") || norm.includes("replace") || norm === "goto" || norm.endsWith("__goto")) {
    const findMode = norm.includes("goto") ? "goto" : norm.includes("replace") ? "replace" : "find";
    openWriterFindBarAndFocus(page, findMode);
    return true;
  }
  if (handleWriterCutCopyPaste(page, norm, () => activeEmitMutation?.())) return true;
  if (applyWoListCommand(page, norm, payloadValue, labelText)) return true;
  if (applyWoAlignmentOrIndentCommand(page, norm)) return true;
  if (applyWoLineSpacingCommand(page, norm, payloadValue)) return true;
  if (applyWoOutlineLevelCommand(page, norm, payloadValue)) return true;
  if (norm === "tabs" || norm.endsWith("__tabs")) {
    openTabsSettingsModalDialog(page, () => commitExternalDialogMutation(page));
    return true;
  }
  if (norm === "paragraph" || norm.endsWith("__paragraph")) {
    openParagraphSettingsDialog(page, () => commitExternalDialogMutation(page));
    return true;
  }
  if (norm === "sort" || norm.endsWith("__sort")) {
    openWriterSortDialog(page, () => commitExternalDialogMutation(page));
    return true;
  }
  if (norm === "bordersandshading" || norm.endsWith("__bordersandshading") || norm === "bordersandshadingindesigntab" || norm.endsWith("__bordersandshadingindesigntab")) {
    openWriterBordersAndShadingDialog(page, "border", activePageBorderConfig, (nextCfg) => applyPageBorderUpdate(page, nextCfg));
    return true;
  }
  return applyParagraphAdvancedActions(page, norm, payloadValue);
}

function buildInsertedShapeSvgHtml(norm: string): string {
  if (norm.includes("textboxvertical")) {
    return `<div data-wo-shape="1" data-wo-textbox="vertical" style="margin:12px 0;padding:12px 14px;border:1.5px solid #3662ec;border-radius:4px;background:#ffffff;display:inline-block;writing-mode:vertical-rl;min-height:160px;min-width:56px;">${t("writer.canvas.editableShapeText")}</div>`;
  }
  if (norm.includes("textbox")) {
    return `<div data-wo-shape="1" data-wo-textbox="horizontal" style="margin:12px 0;padding:12px 16px;border:1.5px solid #3662ec;border-radius:4px;background:#ffffff;display:inline-block;min-width:220px;">${t("writer.canvas.editableShapeText")}</div>`;
  }
  if (norm.includes("oval")) {
    return `<div data-wo-shape="1" style="margin:12px 0;text-align:center;display:inline-block;"><svg width="180" height="90"><ellipse cx="90" cy="45" rx="82" ry="38" fill="#dbeafe" stroke="#3662ec" stroke-width="2.5"/></svg></div>`;
  }
  if (norm.includes("roundrect")) {
    return `<div data-wo-shape="1" style="margin:12px 0;text-align:center;display:inline-block;"><svg width="180" height="84"><rect x="6" y="6" width="168" height="72" rx="18" ry="18" fill="#dbeafe" stroke="#3662ec" stroke-width="2.5"/></svg></div>`;
  }
  if (norm.includes("star")) {
    return `<div data-wo-shape="1" style="margin:12px 0;text-align:center;display:inline-block;"><svg width="120" height="114"><polygon points="60,6 76,42 114,46 86,72 94,108 60,89 26,108 34,72 6,46 44,42" fill="#fef3c7" stroke="#d97706" stroke-width="2"/></svg></div>`;
  }
  if (norm.includes("callout")) {
    return `<div data-wo-shape="1" style="margin:12px 0;text-align:center;display:inline-block;"><svg width="200" height="100"><path d="M16,10 H184 A10,10 0 0 1 194,20 V66 A10,10 0 0 1 184,76 H76 L44,96 L52,76 H16 A10,10 0 0 1 6,66 V20 A10,10 0 0 1 16,10 Z" fill="#eff6ff" stroke="#3662ec" stroke-width="2"/></svg></div>`;
  }
  if (norm.includes("flowprocess")) {
    return `<div data-wo-shape="1" style="margin:12px 0;text-align:center;display:inline-block;"><svg width="184" height="80"><rect x="6" y="6" width="172" height="68" fill="#eff6ff" stroke="#2563eb" stroke-width="2"/></svg></div>`;
  }
  if (norm.includes("arrow")) {
    return `<div data-wo-shape="1" style="margin:12px 0;text-align:center;display:inline-block;"><svg width="200" height="60"><path d="M10,22 L145,22 L145,8 L190,30 L145,52 L145,38 L10,38 Z" fill="#dbeafe" stroke="#3662ec" stroke-width="2"/></svg></div>`;
  }
  if (norm.includes("decision")) {
    return `<div data-wo-shape="1" style="margin:12px 0;text-align:center;display:inline-block;"><svg width="180" height="100"><polygon points="90,6 172,50 90,94 8,50" fill="#eff6ff" stroke="#3662ec" stroke-width="2"/></svg></div>`;
  }
  return `<div data-wo-shape="1" style="margin:12px 0;padding:12px 16px;border:2px solid #3662ec;border-radius:2px;background:#f8fafc;display:inline-block;min-width:200px;">${t("writer.canvas.editableShapeText")}</div>`;
}

function insertCoverPageBlock(page: HTMLElement): void {
  const localeTag = isEnglishLocale() ? "en-US" : "zh-CN";
  const badge = t("writer.canvas.coverBadge");
  const heading = t("writer.canvas.coverHeading");
  const dateStr = t("writer.canvas.coverDatePrefix", { date: new Date().toLocaleDateString(localeTag) });
  page.insertAdjacentHTML(
    "afterbegin",
    `<div style="padding:36px 24px;margin-bottom:24px;background:linear-gradient(135deg,#eff6ff,#dbeafe);border-left:6px solid #3662ec;border-radius:6px;"><div style="font-size:10pt;color:#3662ec;font-weight:700;">${badge}</div><h1 style="font-size:24pt;margin:10px 0;">${heading}</h1><p style="color:#475569;">${dateStr}</p></div>`
  );
}

function insertPageBreakBlock(page: HTMLElement): void {
  const breakSpacerPx = Math.max(240, Math.round(getActiveSinglePageHeightPx() * 0.65));
  const marker = t("writer.canvas.pageBreakMarker");
  const nextPara = t("writer.canvas.newPageParagraph");
  insertHtmlAtActiveCaret(
    page,
    `<div contenteditable="false" data-wo-page-break="1" style="margin:18px 0 ${breakSpacerPx}px 0;padding:6px 0;border-top:2px dashed #94a3b8;text-align:center;font-size:9pt;color:#646a73;">${marker}</div><p>${nextPara}</p>`
  );
}

function applyHeaderFooterOrFileInsert(page: HTMLElement, norm: string): boolean {
  if (norm === "rbinsertobjecttoolbar") {
    openInsertEmbeddedObjectDialog((html) => {
      insertHtmlAtActiveCaret(page, html);
      activeEmitMutation?.();
    });
    return true;
  }
  if (norm === "photo2pdf" || norm === "app_photo2pdf") {
    exportActiveOrPickedPhotoToPdf(getActivePictureElement(page));
    return true;
  }
  if (norm === "rbinsertfiletoolbar" || norm === "insertfile") {
    triggerInsertTextFromFile((html) => insertHtmlAtActiveCaret(page, html), () => activeEmitMutation?.());
    return true;
  }
  if (norm === "insertfileobjectininsert") {
    triggerInsertFileAttachment((html) => insertHtmlAtActiveCaret(page, html), () => activeEmitMutation?.());
    return true;
  }
  const refreshHf = (): void => {
    refreshPagePaginationAndRuler(page);
    activeTypoPageView?.requestRelayout();
  };
  if (applyExtendedHeaderFooterCommand(page, norm, activeTypoPageView, getActiveSinglePageHeightPx(), emitHeaderFooterContextState, refreshHf)) {
    return true;
  }
  return applyUiHeaderFooterCommand(page, norm, getActiveSinglePageHeightPx(), emitHeaderFooterContextState);
}

function applyInsertObjectsCommand(page: HTMLElement, norm: string, payloadValue?: string): boolean {
  if (applyHeaderFooterOrFileInsert(page, norm)) return true;
  if (applyInsertRichModalCommands(page, norm)) return true;
  if ((norm === "inserttable" || norm === "table" || norm === "rb_table") && !norm.includes("tabletool")) {
    insertHtmlAtActiveCaret(page, buildDynamicHtmlTable(payloadValue));
    return true;
  }
  if (norm === "insertcurpospagenumtab") {
    insertHtmlAtActiveCaret(page, `<span data-wo-field-code="PAGE">1</span>`);
    return true;
  }
  if (norm === "headerandfooterininserttab") {
    setHeaderFooterSeekMode(page, !isHeaderFooterEditorOpen, getActiveSinglePageHeightPx(), emitHeaderFooterContextState);
    return true;
  }
  if (norm.includes("picture") || norm.includes("image") || norm.includes("clipart")) {
    triggerLocalImageInsert(page);
    return true;
  }
  if (norm.includes("coverpage")) { insertCoverPageBlock(page); return true; }
  const breakKind = resolveBreakKind(norm);
  if (breakKind) { insertWriterBreak(page, breakKind); return true; }
  if (norm.includes("blankpage")) { insertPageBreakBlock(page); return true; }
  if (norm.includes("header") || norm.includes("footer") || norm.includes("pagenumber")) {
    setHeaderFooterSeekMode(page, true, getActiveSinglePageHeightPx(), emitHeaderFooterContextState);
    return true;
  }
  if (norm.includes("shape") || norm.includes("textbox") || norm.includes("wordart") || norm.includes("icon")) {
    insertHtmlAtActiveCaret(page, buildInsertedShapeSvgHtml(norm));
    return true;
  }
  return false;
}

function applyPageBorderUpdate(page: HTMLElement, nextPageBorder: TypoPageBorderConfig | null): void {
  activePageBorderConfig = nextPageBorder;
  syncPageLayoutStyles(page);
  commitExternalDialogMutation(page);
}

function applyMarginPresetSubCmd(page: HTMLElement, norm: string): void {
  if (norm.includes("lastcustom")) {
    const lastCustom = getLastCustomMarginsTwips();
    if (lastCustom) {
      activeMarginKey = "lastcustom";
      setPageMarginsTwips(lastCustom);
      syncPageLayoutStyles(page);
      syncRibbonWithPageState(page);
    }
    return;
  }
  if (norm.includes("narrow")) activeMarginKey = "narrow";
  else if (norm.includes("moderate")) activeMarginKey = "moderate";
  else if (norm.includes("wide")) activeMarginKey = "wide";
  else if (norm.includes("official")) activeMarginKey = "official";
  else activeMarginKey = "normal";
  applyMarginPresetByKey(activeMarginKey);
  syncPageLayoutStyles(page);
  syncRibbonWithPageState(page);
}

function getActiveBodyWidthTw(): number {
  const margins = getPageMarginsTwips();
  const isCustomPaper = activePaperKey === "custom";
  return getBodyWidthTw(buildTypoSectionFromPageSetup({
    paperKey: activePaperKey,
    landscape: isLandscapeMode,
    marginTopTw: margins.topTwips,
    marginBottomTw: margins.bottomTwips,
    marginLeftTw: margins.leftTwips,
    marginRightTw: margins.rightTwips,
    gutterTw: cmToTwips(activePageSetupState.gutterCm),
    gutterPosition: activePageSetupState.gutterPosition,
    customWidthTw: isCustomPaper ? cmToTwips(activePageSetupState.paperWidthCm) : undefined,
    customHeightTw: isCustomPaper ? cmToTwips(activePageSetupState.paperHeightCm) : undefined
  }));
}

/** 分栏：一栏 / 两栏 / 三栏与更多分栏对话框，依据见 docs/writer-provenance.json。 */
function applyColumnsCommand(page: HTMLElement, norm: string): boolean {
  const applySettings = (next: ColumnSettings): void => {
    activeColumnSettings = next;
    activePageSetupState = {
      ...activePageSetupState,
      columnsCount: getColumnCountOf(next),
      columnsHasLineBetween: next.hasLineBetween
    };
    syncPageLayoutStyles(page);
    activeTypoPageView?.requestRelayout();
  };
  const preset = resolveColumnPresetCommand(norm);
  if (preset) {
    applySettings(buildPresetColumns(preset, getActiveBodyWidthTw(), activeColumnSettings.hasLineBetween));
    return true;
  }
  if (norm === "columnsmore") {
    openColumnsDialog(activeColumnSettings, getActiveBodyWidthTw(), applySettings);
    return true;
  }
  return false;
}

function findActiveBlockInPage(page: HTMLElement): HTMLElement | null {
  const activeRange = getCurrentWriterRange(page);
  if (!activeRange) return null;
  const anchorNode = activeRange.startContainer;
  const startEl = anchorNode.nodeType === Node.ELEMENT_NODE ? (anchorNode as HTMLElement) : anchorNode.parentElement;
  const matched = startEl?.closest<HTMLElement>("p, h1, h2, h3, h4, h5, h6, blockquote, pre, li, div") ?? null;
  return matched && matched !== page && page.contains(matched) ? matched : null;
}

function applyWholeTextDirection(page: HTMLElement, mode: TextDirectionMode): void {
  activeTextDirection = mode;
  syncPageLayoutStyles(page);
  activeEmitMutation?.();
  activeTypoPageView?.requestRelayout();
}

function applyTextDirectionChoice(
  page: HTMLElement,
  mode: TextDirectionMode,
  scope: TextDirectionScope,
  cellEl: HTMLTableCellElement | null,
  blockEl: HTMLElement | null
): void {
  if (scope === "selectedCells" && cellEl) {
    applyTextDirectionCss(cellEl, mode);
    activeEmitMutation?.();
    activeTypoPageView?.requestRelayout();
    return;
  }
  if (scope === "selectedText" && blockEl) {
    applyTextDirectionCss(blockEl, mode);
    activeEmitMutation?.();
    activeTypoPageView?.requestRelayout();
    return;
  }
  applyWholeTextDirection(page, mode);
}

/** 文字方向主按钮与「文字方向选项」对话框，依据见 docs/writer-provenance.json。 */
function applyTextDirectionCommand(page: HTMLElement, norm: string): boolean {
  const activeCell = getActiveTableCellElement(page);
  if (norm === "textdirectionoptions" || norm === "textdirectionoptionsintabletooltab") {
    const activeRange = getCurrentWriterRange(page);
    const activeBlock = findActiveBlockInPage(page);
    const hasSelection = Boolean(activeRange && !activeRange.collapsed);
    const initialMode = activeCell ? readElementTextDirection(activeCell) : activeTextDirection;
    openTextDirectionDialog({
      initialMode,
      hasTableCell: Boolean(activeCell),
      hasSelection,
      onApply: (mode, scope) => applyTextDirectionChoice(page, mode, scope, activeCell, activeBlock)
    });
    return true;
  }
  if (norm === "m_tabletextdirection" && activeCell) {
    const nextMode: TextDirectionMode = readElementTextDirection(activeCell) === "horizontal" ? "verticalRl" : "horizontal";
    applyTextDirectionChoice(page, nextMode, "selectedCells", activeCell, null);
    return true;
  }
  if (norm.includes("textdirection")) {
    const nextMode: TextDirectionMode = activeTextDirection === "horizontal" ? "verticalRl" : "horizontal";
    applyWholeTextDirection(page, nextMode);
    return true;
  }
  return false;
}

const PAPER_COMMAND_MAP: ReadonlyArray<readonly [string, string]> = [
  ["tabloid", "tabloid"],
  ["executive", "executive"],
  ["letter", "letter"],
  ["legal", "legal"],
  ["32k", "32k"],
  ["16k", "16k"],
  ["b4", "b4"],
  ["b5", "b5"],
  ["a3", "a3"],
  ["a5", "a5"],
  ["a4", "a4"]
];

function resolvePaperKeyFromCommand(norm: string): string {
  for (const [token, key] of PAPER_COMMAND_MAP) {
    if (norm.includes(token)) return key;
  }
  return "a4";
}

function buildDialogPageSetupState(): PageSetupDialogState {
  const margins = getPageMarginsTwips();
  const hf = getHeaderFooterSnapshot();
  const sizeCm = activePaperKey === "custom"
    ? { widthCm: activePageSetupState.paperWidthCm, heightCm: activePageSetupState.paperHeightCm }
    : getPresetPaperSizeCm(activePaperKey, isLandscapeMode);
  return {
    ...activePageSetupState,
    marginTopCm: twipsToCm(margins.topTwips),
    marginBottomCm: twipsToCm(margins.bottomTwips),
    marginLeftCm: twipsToCm(margins.leftTwips),
    marginRightCm: twipsToCm(margins.rightTwips),
    orientation: isLandscapeMode ? "landscape" : "portrait",
    paperKey: activePaperKey,
    paperWidthCm: sizeCm.widthCm,
    paperHeightCm: sizeCm.heightCm,
    headerDistCm: twipsToCm(hf.headerDistanceTw),
    footerDistCm: twipsToCm(hf.footerDistanceTw),
    isFirstPageDifferent: hf.isFirstPageDifferent,
    isOddEvenDifferent: hf.isOddEvenDifferent,
    columnsCount: getColumnCountOf(activeColumnSettings),
    columnsHasLineBetween: activeColumnSettings.hasLineBetween
  };
}

function applyDialogPageSetupState(page: HTMLElement, nextState: PageSetupDialogState): void {
  activePageSetupState = { ...nextState };
  isLandscapeMode = nextState.orientation === "landscape";
  activePaperKey = nextState.paperKey;
  activeMarginKey = "lastcustom";
  const nextMargins = {
    topTwips: cmToTwips(nextState.marginTopCm),
    bottomTwips: cmToTwips(nextState.marginBottomCm),
    leftTwips: cmToTwips(nextState.marginLeftCm),
    rightTwips: cmToTwips(nextState.marginRightCm)
  };
  saveCustomMarginsTwips(nextMargins);
  setPageMarginsTwips(nextMargins);
  updateHeaderFooterOptions({
    headerDistanceTw: cmToTwips(nextState.headerDistCm),
    footerDistanceTw: cmToTwips(nextState.footerDistCm),
    isFirstPageDifferent: nextState.isFirstPageDifferent,
    isOddEvenDifferent: nextState.isOddEvenDifferent
  });
  activeTextDirection = nextState.gridDirection === "vertical" ? "verticalRl" : "horizontal";
  activeColumnSettings = buildEqualColumns(
    Math.max(1, nextState.columnsCount || 1),
    425,
    getActiveBodyWidthTw(),
    Boolean(nextState.columnsHasLineBetween)
  );
  syncPageLayoutStyles(page);
  commitExternalDialogMutation(page);
}

function openPageSetupWithCallbacks(page: HTMLElement, initialTab: PageSetupTabKey): void {
  openWriterPageSetupDialog(buildDialogPageSetupState(), initialTab, {
    onApply: (nextState) => applyDialogPageSetupState(page, nextState),
    onSaveAsDefault: (defState) => { defaultPageSetupState = { ...defState }; },
    onOpenLineNumbers: () => openLineNumberOptionsDialog(getLineNumberingState(), (next) => {
      setLineNumberingState(next);
      page.classList.toggle(LINE_NUMBERS_ON_CLASS, next.isEnabled);
      commitExternalDialogMutation(page);
    }),
    onOpenPageBorders: () => openWriterBordersAndShadingDialog(page, "pageBorder", activePageBorderConfig, (cfg) => applyPageBorderUpdate(page, cfg)),
    onOpenDrawingGrid: () => openDrawingGridDialog(page),
    onOpenFontDialog: () => openFontDialogSynced(page)
  });
}

function applyPaperSetupSubCommand(page: HTMLElement, norm: string): boolean {
  if (norm.startsWith("pagesetup") || norm.includes("moremargins") || norm.includes("otherpagesize")) {
    openPageSetupWithCallbacks(page, norm.includes("otherpagesize") ? "paper" : "margins");
    return true;
  }
  if (norm.includes("orientation")) {
    isLandscapeMode = norm.includes("landscape") ? true : norm.includes("portrait") ? false : !isLandscapeMode;
    syncPageLayoutStyles(page);
    syncRibbonWithPageState(page);
    return true;
  }
  if (norm.includes("margin")) { applyMarginPresetSubCmd(page, norm); return true; }
  if (norm.includes("pagesize")) {
    activePaperKey = resolvePaperKeyFromCommand(norm);
    const dims = getPresetPaperSizeCm(activePaperKey, isLandscapeMode);
    activePageSetupState = { ...activePageSetupState, paperKey: activePaperKey, paperWidthCm: dims.widthCm, paperHeightCm: dims.heightCm };
    syncPageLayoutStyles(page);
    syncRibbonWithPageState(page);
    return true;
  }
  if (applyTextDirectionCommand(page, norm)) return true;
  if (applyColumnsCommand(page, norm)) return true;
  return false;
}

function applyPageSurfaceToggleCmd(page: HTMLElement, norm: string, payloadValue?: string): boolean {
  if (norm.includes("pageborder")) {
    openWriterBordersAndShadingDialog(page, "pageBorder", activePageBorderConfig, (nextCfg) => applyPageBorderUpdate(page, nextCfg));
    return true;
  }
  const isBgCommand =
    norm === "deletebackground" ||
    norm === "rbnewbackgroundcolor" ||
    (norm.includes("background") && !norm.includes("watermark"));
  if (isBgCommand) {
    if (norm === "deletebackground" || payloadValue === "transparent" || payloadValue === "none") {
      customPaperBackgroundCss = "";
    } else if (payloadValue?.startsWith("#")) {
      customPaperBackgroundCss = payloadValue;
    } else {
      currentBgIndex = (currentBgIndex + 1) % PAPER_BG_PRESETS.length;
      const preset = PAPER_BG_PRESETS[currentBgIndex] ?? "#ffffff";
      customPaperBackgroundCss = preset === "#ffffff" ? "" : preset;
    }
    syncPageLayoutStyles(page);
    return true;
  }
  if (norm.includes("protecteyes")) {
    isEyeCareGreen = !isEyeCareGreen;
    syncPageLayoutStyles(page);
    return true;
  }
  if (norm.includes("genko")) {
    isGenkoEnabled = !isGenkoEnabled;
    syncPageLayoutStyles(page);
    return true;
  }
  if (norm.includes("gridline")) {
    isGridlineVisible = !isGridlineVisible;
    syncPageLayoutStyles(page);
    return true;
  }
  return false;
}

function applyPageLayoutAndViewCommand(
  page: HTMLElement,
  norm: string,
  payloadValue?: string
): boolean {
  if (applyWriterSplitWindowCommand(page, norm)) return true;
  if (applyReviewAndViewExtras(page, norm)) return true;
  if (applyPaperSetupSubCommand(page, norm)) return true;
  if (applyPageSurfaceToggleCmd(page, norm, payloadValue)) return true;
  if (norm.includes("ruler")) {
    const ruler = document.getElementById("wo-writer-ruler");
    if (ruler) ruler.style.display = ruler.style.display === "none" ? "flex" : "none";
    return true;
  }
  if (norm.includes("fullscreen")) {
    toggleWriterFullScreenMode();
    return true;
  }
  return false;
}

let activeThmxThemeId = "Office";

function applyReferenceInsertSubCommand(page: HTMLElement, norm: string): boolean {
  if (norm !== "dotmatrixwatermark" && norm.includes("watermark")) {
    page.querySelectorAll("[data-wo-watermark], [data-wo-security-watermark-layer]").forEach((node) => node.remove());
    if (norm.includes("deletewatermark") || norm.includes("removewatermark") || norm.includes("nowatermark")) {
      return true;
    }
    const wmText = t("writer.canvas.watermarkConfidential");
    page.insertAdjacentHTML(
      "afterbegin",
      `<div data-wo-watermark="1" contenteditable="false" style="text-align:center;color:rgba(217,48,38,0.18);font-size:26pt;font-weight:800;transform:rotate(-15deg);pointer-events:none;margin:8px 0;">${wmText}</div>`
    );
    return true;
  }
  if (norm === "removetableofcontents" || norm.includes("removetoc") || norm.includes("deletetoc")) {
    page.querySelectorAll("[data-wo-toc]").forEach((node) => node.remove());
    return true;
  }
  if (norm.includes("contents") || norm.includes("toc") || norm.includes("index")) {
    const defaultOpts = {
      presetId: "classic" as const,
      showPageNumbers: true,
      rightAlignPageNumbers: true,
      tabLeader: "." as const,
      maxLevel: 3,
      shouldPageBreakAfter: false,
      tagLevelOverrides: { h1: 1, h2: 2, h3: 3, h4: 4, h5: 5, h6: 6 }
    };
    if (page.querySelector("[data-wo-toc]")) {
      insertOrReplaceTocWithRealLayout(page, defaultOpts, (html) => insertHtmlAtActiveCaret(page, html));
    } else {
      const built = buildFormattedTocBlockHtml(page, defaultOpts);
      insertOrReplaceTocWithRealLayout(page, defaultOpts, () => insertHtmlAtActiveCaret(page, built.html));
    }
    return true;
  }
  if (norm.includes("footnote") || norm.includes("endnote") || norm.includes("citation") || norm.includes("crossreference")) {
    const num = insertInteractiveEndnoteCitation(page, t("writer.canvas.endnoteDefaultCitation"));
    showCommandExecutionToast(t("writer.canvas.endnoteInsertedToast", { num }));
    return true;
  }
  return false;
}

function showWriterWordCountModal(page: HTMLElement): void {
  const plain = page.innerText || "";
  const paras = page.querySelectorAll("p, h1, h2, h3, h4, h5, h6, li").length;
  const pages = Math.max(1, Math.ceil(page.scrollHeight / 1123));
  const seg = segmentChineseByUnigramViterbi(plain);
  const rows = [
    `<p><strong>${t("writer.wordCount.pagesLabel")}</strong> ${t("writer.wordCount.pagesValue", { pages })}</p>`,
    `<p><strong>${t("writer.wordCount.charsNoSpacesLabel")}</strong> ${plain.replace(/\s+/g, "").length}</p>`,
    `<p><strong>${t("writer.wordCount.cjkWordsLabel")}</strong> ${t("writer.wordCount.cjkWordsValue", { words: seg.chineseWordCount })}</p>`,
    `<p><strong>${t("writer.wordCount.charsWithSpacesLabel")}</strong> ${plain.length}</p>`,
    `<p><strong>${t("writer.wordCount.paragraphsLabel")}</strong> ${paras}</p>`
  ];
  showNativeDialogModal(t("writer.wordCount.dialogTitle"), rows.join(""));
}

function runViterbiSpellAndProofCheck(page: HTMLElement): void {
  page.querySelectorAll("span.wo-spell-suspect").forEach((el) => {
    el.replaceWith(document.createTextNode(el.textContent ?? ""));
  });
  const enErrors = markMisspelledEnglishWordsInDom(page);
  const seg = segmentChineseByUnigramViterbi(page.innerText || "");
  const suspectTip = t("writer.canvas.cjkSuspectTip").replace(/"/g, "&quot;");
  for (const frag of seg.suspectFragments.slice(0, 6)) {
    const safeFrag = frag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    page.querySelectorAll("p, li").forEach((block) => {
      if ((block.textContent ?? "").includes(frag) && !block.querySelector(".wo-spell-suspect")) {
        block.innerHTML = block.innerHTML.replace(
          new RegExp(safeFrag),
          `<span class="wo-spell-suspect" title="${suspectTip}">${frag}</span>`
        );
      }
    });
  }
  showCommandExecutionToast(
    t("writer.canvas.proofCompleteToast", { enErrors, cjkWords: seg.chineseWordCount })
  );
}

function applySpeechSubCommand(page: HTMLElement, norm: string): boolean {
  if (norm === "texttospeechtoolbar") { toggleTextToSpeechToolbar(page); return true; }
  if (norm === "texttospeechoutput" || norm === "texttovoice") { openTextToVoiceExportDialog(page); return true; }
  if (norm.includes("speech") || norm.includes("tts") || norm.includes("speaker")) {
    if ("speechSynthesis" in window) {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance((page.innerText || "").slice(0, MAX_SPEECH_CHARS));
      utter.lang = isEnglishLocale() ? "en-US" : "zh-CN";
      window.speechSynthesis.speak(utter);
    }
    return true;
  }
  return false;
}

function applyReferenceAndReviewCommand(page: HTMLElement, norm: string, labelText: string): boolean {
  if (applyReferenceInsertSubCommand(page, norm)) return true;
  if (norm.includes("wordcount")) { showWriterWordCountModal(page); return true; }
  if (applySpeechSubCommand(page, norm)) return true;
  if (norm.includes("trackchanges") || norm.includes("acceptchange") || norm.includes("rejectrevision")) {
    isTrackChangesOn = norm.includes("accept") || norm.includes("reject") ? false : !isTrackChangesOn;
    syncPageLayoutStyles(page);
    return true;
  }
  if (norm.includes("deletecomment")) {
    page.querySelectorAll("[data-wo-comment='1']").forEach((el) => el.remove());
    return true;
  }
  if (norm.includes("comment")) {
    const commentText = t("writer.canvas.inlineCommentBadge", { label: labelText });
    const safeComment = escapePlainTextAsSafeHtml(commentText).replace(/"/g, "&quot;");
    const safeAuthor = escapePlainTextAsSafeHtml(getActiveRevisionAuthorName()).replace(/"/g, "&quot;");
    const nowIso = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
    insertHtmlAtActiveCaret(
      page,
      `<span data-wo-comment="1" data-comment-author="${safeAuthor}" data-rev-author="${safeAuthor}" data-comment-date="${nowIso}" data-rev-time="${nowIso}" data-comment-text="${safeComment}" style="background:#fff3cd;border-bottom:2px solid #f59e0b;padding:1px 6px;margin-left:4px;font-size:10pt;">${safeComment}</span>`
    );
    return true;
  }
  if (norm.includes("checkspell") || norm.includes("proof") || norm.includes("polish")) {
    runViterbiSpellAndProofCheck(page);
    return true;
  }
  return false;
}

function resolveStandardExecCommand(norm: string): string | null {
  if (norm === "bold") return "bold";
  if (norm === "italic") return "italic";
  if (norm === "underline") return "underline";
  if (norm === "font2" || norm.includes("strikethough") || norm.includes("strikethrough")) {
    return "strikeThrough";
  }
  if (norm.includes("subscript")) return "subscript";
  if (norm === "font4" || norm.includes("superscript")) return "superscript";
  if (norm.includes("clearformat") || norm.includes("clearstyle")) return "removeFormat";
  if (norm.includes("selectall")) return "selectAll";
  return null;
}

function applyWordDicTcscCommand(page: HTMLElement, norm: string): boolean {
  if (norm.includes("translatetotraditional") || norm === "sc2tc") {
    const res = convertElementDomTcsc(page, "sc2tc", true);
    showCommandExecutionToast(t("writer.canvas.scToTcDoneToast", { count: res.changedCount }));
    return true;
  }
  if (norm.includes("translatetosimplified") || norm === "tc2sc") {
    const res = convertElementDomTcsc(page, "tc2sc", true);
    showCommandExecutionToast(t("writer.canvas.tcToScDoneToast", { count: res.changedCount }));
    return true;
  }
  if (norm.includes("switchsimplifiedandtraditional") || norm === "translate") {
    const res = convertElementDomTcsc(page, "auto", true);
    const dirLabel = res.resolvedDirection === "sc2tc" ? t("writer.canvas.dirScToTc") : t("writer.canvas.dirTcToSc");
    showCommandExecutionToast(t("writer.canvas.autoTcscDoneToast", { dir: dirLabel, count: res.changedCount }));
    return true;
  }
  return false;
}

function applyEquationToolsAction(page: HTMLElement, norm: string): boolean {
  if (norm === "equationtransfer") {
    showCommandExecutionToast(t("writer.canvas.equationFormatToggledToast", { count: togglePageEquationsDisplayFormat(page) }));
    return true;
  }
  if (norm.endsWith("omml2latex")) {
    showCommandExecutionToast(t("writer.equationTools.convertedToLatexToast", { count: setPageEquationsExplicitFormat(page, "linear") }));
    return true;
  }
  if (norm.endsWith("latex2omml")) {
    showCommandExecutionToast(t("writer.equationTools.convertedToProfToast", { count: setPageEquationsExplicitFormat(page, "professional") }));
    return true;
  }
  if (norm === "formulafont") {
    showCommandExecutionToast(t("writer.equationTools.fontAppliedToast", { font: cycleOrSetEquationFont(page) }));
    return true;
  }
  if (norm === "formulanumber") {
    showCommandExecutionToast(t("writer.equationTools.numberedToast", { count: togglePageEquationsNumbering(page) }));
    return true;
  }
  return false;
}

function applyOmathAndTcscCommand(
  page: HTMLElement,
  norm: string,
  payloadValue?: string
): boolean {
  if (applyWordDicTcscCommand(page, norm)) return true;
  if (norm === "insertofficialomathequation" && payloadValue) {
    insertHtmlAtActiveCaret(page, buildInteractiveOmathNodeHtml(payloadValue, "professional"));
    activeContextCallback?.({ contextualTabIds: ["CT_EquationTools"], shouldRaiseFirstTab: true, contextKind: "equation" });
    return true;
  }
  if (norm === "insertofficialomathsymbol" && payloadValue) {
    insertHtmlAtActiveCaret(page, `<span style="font-family:'DejaVu Math TeX Gyre',serif;">${payloadValue}</span>`);
    return true;
  }
  if (applyEquationToolsAction(page, norm)) return true;
  if (norm === "equationformat" || norm.startsWith("equationinsert") || norm === "insertequation" || norm === "mathequationinsert") {
    openOmathInteractiveEditorModal(null, (htmlFrag) => {
      if (htmlFrag) insertHtmlAtActiveCaret(page, htmlFrag);
      activeContextCallback?.({ contextualTabIds: ["CT_EquationTools"], shouldRaiseFirstTab: true, contextKind: "equation" });
    });
    return true;
  }
  return false;
}

function applyNativeDictAndReviewAction(
  page: HTMLElement,
  norm: string,
  payloadValue?: string
): boolean {
  void ensureWordArtAndSegmentLoaded();
  if (applyOmathAndTcscCommand(page, norm, payloadValue)) return true;
  if (norm === "applyofficialwordart") {
    const typeNum = Number.parseInt(payloadValue ?? "1", 10) || 1;
    const thmx = findOfficialThmxById(activeThmxThemeId);
    const selText = peekWriterRange(page)?.toString().replace(/\u200B/g, "").trim() || t("writer.canvas.wordArtSampleText", { num: typeNum });
    insertHtmlAtActiveCaret(page, buildEditableWordArtHtml(typeNum, selText, thmx.colors ?? DEFAULT_WORDART_PALETTE));
    return true;
  }
  if (norm === "applyofficialthmxtheme" && payloadValue) {
    activeThmxThemeId = payloadValue;
    applyOfficialThmxToWriterPage(page, payloadValue);
    return true;
  }
  if (applyUiReviewOrDocMapCommand(page, norm, () => commitExternalDialogMutation(page))) return true;
  if (applyUiWordToolsCommand(page, norm)) return true;
  if (norm.startsWith("sort_")) {
    return sortWriterTableOrParagraphs(page, norm);
  }
  return false;
}

function handleContextualTabSwitchInWriter(page: HTMLElement, norm: string): boolean {
  if (norm === "closeparalayout" || norm === "closemailingtab" || norm === "closeoutlineview") {
    page.classList.remove("wo-para-layout-mode", "wo-outline-mode");
    activeContextCallback?.({ contextualTabIds: [], shouldRaiseFirstTab: false, contextKind: "modeExit" });
    return true;
  }
  return false;
}

/** 朗读：选中文字时读选区，否则读整篇；再次点击停止。依赖浏览器的语音合成 (不使用云端语音)。 */
function toggleReadAloud(page: HTMLElement): void {
  if (!("speechSynthesis" in window)) {
    showCommandExecutionToast(t("writer.canvas.speechUnsupportedToast"));
    return;
  }
  if (window.speechSynthesis.speaking) {
    window.speechSynthesis.cancel();
    showCommandExecutionToast(t("writer.canvas.speechStoppedToast"));
    return;
  }
  const sel = window.getSelection();
  const selected = sel && sel.rangeCount > 0 && page.contains(sel.anchorNode) ? sel.toString().trim() : "";
  const text = (selected || page.innerText || "").replace(/\u200B/g, "").trim();
  if (!text) {
    showCommandExecutionToast(t("writer.canvas.speechEmptyToast"));
    return;
  }
  const utter = new SpeechSynthesisUtterance(text);
  utter.lang = isEnglishLocale() ? "en-US" : "zh-CN";
  window.speechSynthesis.speak(utter);
  showCommandExecutionToast(
    selected ? t("writer.canvas.speechReadingSelectionToast") : t("writer.canvas.speechReadingDocToast")
  );
}

/** 大纲视图：只显示标题段落并展开大纲上下文选项卡。 */
function toggleOutlineView(page: HTMLElement): void {
  const isOutlineOn = page.classList.toggle("wo-outline-mode");
  activeContextCallback?.({
    contextualTabIds: isOutlineOn ? ["CT_Outline"] : [],
    shouldRaiseFirstTab: false,
    contextKind: isOutlineOn ? "none" : "modeExit"
  });
  showCommandExecutionToast(
    isOutlineOn ? t("writer.canvas.outlineEnteredToast") : t("writer.canvas.outlineExitedToast")
  );
}

/** 图表选项卡的控件 id (小写)。这些命令只作用于当前选中的图表，不能走插入分支。 */
const CHART_TAB_COMMANDS = new Set(
  [
    "ChartColumn", "ChartBar", "ChartLine", "ChartPie", "ChartRadar", "ChartStock", "ChartArea",
    "ChartCombination", "ChartScatter", "ChartBubble", "ChangeChartType", "ChartStyles",
    "ChartElements", "FormatChartElement", "AddChartElements", "SpeedLayout", "ChooseDataSource",
    "EditDataSource", "AddAxis", "AddAxisTitle", "AddChartTitle", "AddDataLabels", "AddDataTable",
    "AddErrorBar", "AddGridLine", "AddLegend", "AddChartLines", "AddTrendLine", "AddUpDownBar",
    "ResetToFitStyle"
  ].map((id) => id.toLowerCase())
);
const CHART_TYPE_BY_COMMAND: Readonly<Record<string, WriterChartType>> = {
  chartcolumn: "column",
  chartbar: "bar",
  chartline: "line",
  chartpie: "pie",
  chartarea: "area",
  chartscatter: "scatter",
  chartbubble: "bubble",
  chartradar: "radar",
  chartcombination: "combination",
  chartstock: "stock"
};
/** 图表元素开关：命令 id (小写) 对应要切换的选项。 */
const CHART_TOGGLE_BY_COMMAND: Readonly<Record<string, WriterChartOptionKey>> = {
  addcharttitle: "title",
  addlegend: "legend",
  adddatalabels: "dataLabels",
  addgridline: "gridlines",
  addaxis: "axes",
  addaxistitle: "axisTitle",
  adddatatable: "dataTable",
  addtrendline: "trendline",
  adderrorbar: "errorBars",
  addupdownbar: "upDownBars",
  addchartlines: "dropLines"
};

/** 用新的 HTML 替换当前选中的图表，并保持其为选中对象。 */
function replaceActiveChart(el: HTMLElement, data: WriterChartData, type: WriterChartType): HTMLElement | null {
  const template = document.createElement("template");
  template.innerHTML = buildChartHtml(data, type);
  const replacement = template.content.firstElementChild as HTMLElement | null;
  if (!replacement) return null;
  el.replaceWith(replacement);
  setActiveChartElement(replacement);
  return replacement;
}

function applyChartSpeedLayout(el: HTMLElement): void {
  const data = readChartData(el);
  if (!data) {
    showCommandExecutionToast(t("writer.chart.unreadableDataToast"));
    return;
  }
  const type = readChartType(el);
  const next = quickLayoutOptions(type);
  if (JSON.stringify(next) === JSON.stringify(data.options)) {
    showCommandExecutionToast(t("writer.chart.alreadyQuickLayoutToast"));
    return;
  }
  data.options = next;
  if (replaceActiveChart(el, data, type)) {
    showCommandExecutionToast(t("writer.chart.appliedQuickLayoutToast"));
  }
}

function applyChartElementToggle(el: HTMLElement, toggleKey: WriterChartOptionKey): void {
  const data = readChartData(el);
  if (!data) {
    showCommandExecutionToast(t("writer.chart.unreadableDataToast"));
    return;
  }
  const type = readChartType(el);
  const optLabel = getChartOptionLabel(toggleKey);
  if (isChartOptionUnsupported(type, toggleKey)) {
    showCommandExecutionToast(
      t("writer.chart.unsupportedOptionToast", { chartType: getChartTypeLabel(type), option: optLabel })
    );
    return;
  }
  data.options = { ...data.options, [toggleKey]: !data.options[toggleKey] };
  if (!replaceActiveChart(el, data, type)) return;
  showCommandExecutionToast(
    data.options[toggleKey]
      ? t("writer.chart.optionShownToast", { option: optLabel })
      : t("writer.chart.optionHiddenToast", { option: optLabel })
  );
}

export function resolveWriterChartTypeByCmd(norm: string): WriterChartType | null {
  const direct = CHART_TYPE_BY_COMMAND[norm];
  if (direct) return direct;
  if (!norm.includes("chart") && !norm.includes("doughnut")) return null;
  if (norm.includes("doughnut") || norm.includes("pie")) return "pie";
  if (norm.includes("column")) return "column";
  if (norm.includes("bar") && !norm.includes("errorbar") && !norm.includes("updownbar") && !norm.includes("toolbar")) return "bar";
  if (norm.includes("scatter")) return "scatter";
  if (norm.includes("bubble")) return "bubble";
  if (norm.includes("radar")) return "radar";
  if (norm.includes("area")) return "area";
  if (norm.includes("combo") || norm.includes("combination")) return "combination";
  if (norm.includes("stock")) return "stock";
  if (norm.includes("line") && !norm.includes("gridline") && !norm.includes("trendline") && !norm.includes("chartlines")) return "line";
  return null;
}

function dispatchChartDialogOrReset(el: HTMLElement, norm: string): boolean {
  const commit = (nextData: WriterChartData, nextType: WriterChartType): void => {
    replaceActiveChart(el, nextData, nextType);
  };
  if (norm === "editdatasource" || norm === "choosedatasource") {
    openChartDataEditorDialog(el, norm === "choosedatasource", commit);
    return true;
  }
  if (norm === "changecharttype" || norm === "changecharttypeincharttooltab") { openChangeChartTypeDialog(el, commit); return true; }
  if (norm === "chartstyles" || norm === "changechartstyles") { openChartStylesDialog(el, commit); return true; }
  if (norm === "chartelements" || norm === "formatchartelement" || norm === "addchartelements") {
    openFormatChartElementDialog(el, commit);
    return true;
  }
  if (norm === "resettofitstyle") { resetChartStyleToDefault(el, commit); return true; }
  return false;
}

/** 图表选项卡：类型切换、元素开关、数据编辑、样式与元素格式设置。返回 true 表示已处理。 */
function applyChartTabCommand(norm: string, labelText: string): boolean {
  const inferredType = resolveWriterChartTypeByCmd(norm);
  if (!CHART_TAB_COMMANDS.has(norm) && !inferredType) return false;
  const label = labelText || norm;
  const el = getActiveChartElement();
  if (!el) {
    showCommandExecutionToast(t("writer.chart.selectFirstToast"));
    return true;
  }
  if (norm === "speedlayout" || norm === "chartquicklayout") {
    applyChartSpeedLayout(el);
    return true;
  }
  if (dispatchChartDialogOrReset(el, norm)) return true;
  const toggleKey = CHART_TOGGLE_BY_COMMAND[norm];
  if (toggleKey) {
    applyChartElementToggle(el, toggleKey);
    return true;
  }
  const targetType = inferredType ?? CHART_TYPE_BY_COMMAND[norm];
  if (!targetType) return false;
  if (readChartType(el) === targetType) {
    showCommandExecutionToast(t("writer.chart.alreadyTypeToast", { label }));
    return true;
  }
  const data = readChartData(el);
  if (!data) {
    showCommandExecutionToast(t("writer.chart.unreadableDataToast"));
    return true;
  }
  if (replaceActiveChart(el, data, targetType)) {
    showCommandExecutionToast(t("writer.chart.changedTypeToast", { label }));
  }
  return true;
}

/** 插入文档：选择一个 .docx，解析后在插入点插入其内容 (与打开文档使用同一导入器)。 */
function insertDocxFromFile(page: HTMLElement): void {
  const originEpoch = writerTabSessionEpoch;
  const input = document.createElement("input");
  input.type = "file";
  input.accept = ".docx";
  input.addEventListener("change", () => {
    const file = input.files?.[0];
    if (!file) return;
    file
      .arrayBuffer()
      .then((buf) => importDocxBytesToHtml(new Uint8Array(buf)))
      .then((html) => {
        if (originEpoch !== writerTabSessionEpoch || !page.isConnected || isWriterBodyEditLockedByPolicy(false)) return;
        const unwrapped = extractOuterHeadingOutlineArticle(html);
        activeRawBeforeUserMutate?.();
        insertHtmlAtActiveCaret(page, unwrapped.innerHtml);
        activeEmitMutation?.();
        activeTypoPageView?.requestRelayout();
        showCommandExecutionToast(t("writer.canvas.insertedDocToast", { name: file.name }));
      })
      .catch((err: unknown) => {
        const detail = err instanceof Error ? err.message : String(err);
        showCommandExecutionToast(t("writer.canvas.insertDocFailedToast", { detail }));
      });
  });
  input.click();
}

/** 插入音频、视频：读入为 data URL 嵌入文档 (随文档保存)，限制大小以免文档过大。 */
const MAX_EMBED_MEDIA_BYTES = 20 * 1024 * 1024;

function triggerLocalMediaInsert(page: HTMLElement, kind: "audio" | "video"): void {
  const originEpoch = writerTabSessionEpoch;
  const input = document.createElement("input");
  input.type = "file";
  input.accept = kind === "audio" ? "audio/*" : "video/*";
  input.addEventListener("change", () => {
    const file = input.files?.[0];
    if (!file) return;
    if (file.size > MAX_EMBED_MEDIA_BYTES) {
      showCommandExecutionToast(t("writer.canvas.mediaTooLargeToast"));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (originEpoch !== writerTabSessionEpoch || !page.isConnected || isWriterBodyEditLockedByPolicy(false)) return;
      const src = String(reader.result ?? "");
      if (!src) return;
      const tag =
        kind === "audio"
          ? `<audio controls src="${src}" style="width:100%;margin:8px 0;"></audio>`
          : `<video controls src="${src}" style="max-width:100%;margin:8px 0;"></video>`;
      activeRawBeforeUserMutate?.();
      insertHtmlAtActiveCaret(page, tag);
      activeEmitMutation?.();
      activeTypoPageView?.requestRelayout();
    };
    reader.readAsDataURL(file);
  });
  input.click();
}

function isEmptyRevisionAction(page: HTMLElement, flat: string): boolean {
  const isRevCmd =
    flat.includes("acceptchange") ||
    flat.includes("rejectrevision") ||
    flat.includes("reviewpreviouschange") ||
    flat.includes("reviewnextchange") ||
    flat.includes("acceptall") ||
    flat.includes("rejectall");
  return isRevCmd && page.querySelector("ins.wo-rev-ins, del.wo-rev-del") === null;
}

/**
 * 修复批次：分发时按控件 id 与标签匹配，先于其他分支处理。
 * 返回 true 表示已处理；返回 false 时继续走原有分支 (如修订命令在有修订时仍由原处理函数完成)。
 */
function insertAndActivateChartBlock(page: HTMLElement): void {
  insertBlockHtmlAtActiveCaret(page, buildChartHtml(defaultChartData()));
  const chartEl = page.querySelector<HTMLElement>("[data-wo-chart]:last-of-type") ?? page.querySelector<HTMLElement>("[data-wo-chart]");
  if (chartEl) setActiveChartElement(chartEl);
  activeContextCallback?.({ contextualTabIds: ["CT_ChartTools"], shouldRaiseFirstTab: true, contextKind: "chart" });
  showCommandExecutionToast(t("writer.chart.insertedChartToast"));
}

function applyRepairBatchCommand(page: HTMLElement, norm: string, labelText: string): boolean {
  const flat = norm.replace(/[_\s-]/g, "");
  const label = labelText.trim();
  const lowerLabel = label.toLowerCase();
  if (applyChartTabCommand(norm, label)) return true;
  if (applyInkCommand(norm, (html) => insertBlockHtmlAtActiveCaret(page, html))) {
    if (norm === "inkdrawenter") activeContextCallback?.({ contextualTabIds: ["CT_InkDraw"], shouldRaiseFirstTab: true, contextKind: "ink" });
    return true;
  }
  if (flat.includes("insertchartrainbow")) { insertAndActivateChartBlock(page); return true; }
  if (flat.includes("viewrulerword") || label === "标尺" || lowerLabel === "ruler") { isRulerHidden = !isRulerHidden; applyRulerVisibility(); return true; }
  if (norm === "outline" || label === "大纲" || lowerLabel === "outline") { toggleOutlineView(page); return true; }
  if (flat.includes("pageborder")) { openWriterBordersAndShadingDialog(page, "pageBorder", activePageBorderConfig, (nextCfg) => applyPageBorderUpdate(page, nextCfg)); return true; }
  if (norm === "app_kcomposeassist_ctview") { toggleWriterComposeMode(page, () => { syncPageLayoutStyles(page); activeTypoPageView?.requestRelayout(); }); return true; }
  if (flat.includes("readaloud") || lowerLabel === "read aloud") { toggleReadAloud(page); return true; }
  if (norm === "insertdocument") { insertDocxFromFile(page); return true; }
  if (norm === "insertsound" || norm === "insertmovie") { triggerLocalMediaInsert(page, norm === "insertsound" ? "audio" : "video"); return true; }
  if (isEmptyRevisionAction(page, flat)) { showCommandExecutionToast(t("writer.canvas.noRevisionsToast")); return true; }
  return false;
}

const AI_PROOFREAD_CMD_IDS = new Set([
  "checkspellingtoolbar_home_aiproofread",
  "checkspelltoolbarlist_home",
  "checkspellingtoolbar_review_aiproofread",
  "checkspelltoolbarlist_review",
  "checkspellingtoolbar_home_spell",
  "checkspellingtoolbar_ai",
  "workspace_aiproofread",
  "proxyproofreadaicmd",
  "proofreadaiappcommandinquickmenu"
]);

function blockMutatingAiIfUnauthorized(): boolean {
  if (!isEmbeddedAiAllowedInCurrentSession() || !canMutateDocumentWithEmbeddedAi()) {
    showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
    return true;
  }
  return false;
}

function dispatchMultimodalModelCommand(
  page: HTMLElement,
  cmdId: string,
  norm: string,
  labelText: string,
  syncAfterApply: () => void
): boolean {
  const isMultimodalHit =
    /equationrecognition$/.test(norm) ||
    /text2image_(insert|pictool_addimage)$/.test(norm) ||
    norm === "app_photoailongchart" ||
    norm === "kappcommand" ||
    norm === "app_ct_workspace_ak20250819vffera_" ||
    Boolean(resolveImageEditAction(cmdId, labelText));
  if (!isMultimodalHit) return false;
  if (blockMutatingAiIfUnauthorized()) return true;
  if (/equationrecognition$/.test(norm)) {
    runAiEquationRecognition(page, () => {
      activeContextCallback?.({ contextualTabIds: ["CT_EquationTools"], shouldRaiseFirstTab: true, contextKind: "equation" });
      syncAfterApply();
    });
    return true;
  }
  if (/text2image_(insert|pictool_addimage)$/.test(norm)) { void runAiTextToImage(page, syncAfterApply); return true; }
  if (norm === "app_photoailongchart") { void runAiSummaryLongImage(page, syncAfterApply); return true; }
  if (norm === "kappcommand") { runAiAudioNote(page, syncAfterApply); return true; }
  if (norm === "app_ct_workspace_ak20250819vffera_") { void runAiGenerateBid(page, syncAfterApply); return true; }
  void runAiPictureEdit(page, cmdId, labelText, syncAfterApply);
  return true;
}

function dispatchReadOnlyModelCommand(page: HTMLElement, norm: string): boolean {
  if (!/aiallselect(list)?$/.test(norm) && !/contractreviewmenu$/.test(norm)) {
    return false;
  }
  if (!isEmbeddedAiAllowedInCurrentSession()) {
    showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
    return true;
  }
  if (/aiallselect(list)?$/.test(norm)) void runAiAllSelect(page);
  else void runAiContractReview(page);
  return true;
}

function isTextMutatingModelCommand(norm: string): boolean {
  return (
    AI_PROOFREAD_CMD_IDS.has(norm) ||
    /proofreadquickmenucmd$/.test(norm) ||
    norm === "checkspellingtoolbar_home_refine" ||
    norm === "checkspellingtoolbar_refine" ||
    /aiparatidy$/.test(norm) ||
    /aitidysymbol$/.test(norm) ||
    /aiconverttotablerainbow$/.test(norm) ||
    /aiwriteformula$/.test(norm) ||
    norm === "aitableofcontents" ||
    norm === "aitablestyleintool" ||
    norm === "aitablestyleinstyle" ||
    /aiautoseparatepage$/.test(norm)
  );
}

function dispatchModelBackedCommand(
  page: HTMLElement,
  cmdId: string,
  norm: string,
  labelText: string,
  finishHandled: () => boolean
): boolean {
  if (dispatchReadOnlyModelCommand(page, norm)) return true;
  const syncAfterApply = (): void => {
    activeEmitMutation?.();
    finishHandled();
  };
  if (isTextMutatingModelCommand(norm) && blockMutatingAiIfUnauthorized()) return true;
  if (AI_PROOFREAD_CMD_IDS.has(norm) || /proofreadquickmenucmd$/.test(norm)) { void runAiProofread(page, syncAfterApply); return true; }
  if (norm === "checkspellingtoolbar_home_refine" || norm === "checkspellingtoolbar_refine") { void runAiRefine(page, syncAfterApply); return true; }
  if (/aiparatidy$/.test(norm)) { void runAiParaTidy(page, syncAfterApply); return true; }
  if (/aitidysymbol$/.test(norm)) { void runAiTidySymbol(page, syncAfterApply); return true; }
  if (/aiconverttotablerainbow$/.test(norm)) { void runAiConvertToTable(page, syncAfterApply); return true; }
  if (/aiwriteformula$/.test(norm)) {
    void runAiWriteFormula(page, () => {
      activeContextCallback?.({ contextualTabIds: ["CT_EquationTools"], shouldRaiseFirstTab: true, contextKind: "equation" });
      syncAfterApply();
    });
    return true;
  }
  if (norm === "aitableofcontents") { void runAiTableOfContents(page, syncAfterApply); return true; }
  if (norm === "aitablestyleintool" || norm === "aitablestyleinstyle") { void runAiTableStyle(page, syncAfterApply); return true; }
  if (/aiautoseparatepage$/.test(norm)) { void runAiAutoSeparatePage(page, syncAfterApply); return true; }
  return dispatchMultimodalModelCommand(page, cmdId, norm, labelText, syncAfterApply);
}

/** 颜色下拉（含「其他颜色」对话框）选定颜色后：文本填充、文本轮廓、表格边框颜色与墨迹画笔颜色。 */
function applyColorTargetCommand(page: HTMLElement, norm: string, payloadValue?: string): boolean {
  if (norm === "inkdrawcolorgallery" && payloadValue && /^#[0-9a-fA-F]{6}$/.test(payloadValue)) {
    setInkToolColor(payloadValue);
    return true;
  }
  return applyObjectColorCommand(page, norm, payloadValue);
}

function applyShapeScriptFallback(page: HTMLElement, execCmd: string): boolean {
  if (execCmd !== "subscript" && execCmd !== "superscript") return false;
  const sel = window.getSelection();
  if (sel && sel.rangeCount > 0 && !sel.isCollapsed && page.contains(sel.anchorNode)) return false;
  const shapeBox = getActiveDrawingElement(page);
  if (!shapeBox || !shapeBox.hasAttribute("data-wo-shape") || shapeBox.hasAttribute("data-wo-group")) return false;
  const tagName = execCmd === "subscript" ? "sub" : "sup";
  const oppositeTag = execCmd === "subscript" ? "sup" : "sub";
  const existingSame = shapeBox.querySelector(`:scope > ${tagName}`);
  const existingOpp = shapeBox.querySelector(`:scope > ${oppositeTag}`);
  if (existingSame) {
    while (existingSame.firstChild) shapeBox.insertBefore(existingSame.firstChild, existingSame);
    existingSame.remove();
    return true;
  }
  if (existingOpp) {
    while (existingOpp.firstChild) shapeBox.insertBefore(existingOpp.firstChild, existingOpp);
    existingOpp.remove();
  }
  const wrapper = document.createElement(tagName);
  while (shapeBox.firstChild) wrapper.appendChild(shapeBox.firstChild);
  shapeBox.appendChild(wrapper);
  return true;
}

function dispatchOutlineMailAndExtraCmd(page: HTMLElement, norm: string, payloadValue?: string): boolean {
  const setTabs = (tabs: string[]): void => {
    activeContextCallback?.({
      contextualTabIds: tabs,
      shouldRaiseFirstTab: tabs.length > 0,
      contextKind: tabs.length === 0 ? "modeExit" : "none"
    });
  };
  const insertAtCaret = (html: string): void => {
    insertHtmlAtActiveCaret(page, html);
    activeEmitMutation?.();
  };
  if (applyOutlineAndParaLayoutCommand(page, norm, payloadValue, setTabs)) return true;
  if (applyMailMergeCommand(page, norm, insertAtCaret, setTabs)) return true;
  if (applyDevelopToolsCommand(page, norm, insertAtCaret)) return true;
  if (applyPhotoLocalAndMiscCommand(page, norm)) return true;
  if (applyThesaurusAndSectionCommand(page, norm, insertAtCaret)) return true;
  return applyHomeAndInsertExtraCommand(page, norm, insertAtCaret);
}

function runThemeAndNavigationDispatch(page: HTMLElement, norm: string, payloadValue = ""): boolean {
  return dispatchThemeAndNavigationCommands({
    page,
    norm,
    payloadValue,
    isLandscapeDoc: isLandscapeMode,
    watermarkConfig: activeWatermarkConfig,
    genkoConfig: activeGenkoConfig,
    onSetWatermark: (cfg) => { activeWatermarkConfig = cfg; },
    onSetGenko: (res) => {
      activeGenkoConfig = res;
      isGenkoEnabled = res.enabled;
      isLandscapeMode = res.orientation === "landscape";
      syncPageLayoutStyles(page);
    },
    onSetBackgroundCss: (bgCss) => {
      customPaperBackgroundCss = bgCss;
      syncPageLayoutStyles(page);
    },
    onToggleHeaderFooter: () => {
      setHeaderFooterSeekMode(page, !isHeaderFooterEditorOpen, getActiveSinglePageHeightPx(), emitHeaderFooterContextState);
    },
    onInsertHtml: (html) => insertHtmlAtActiveCaret(page, html),
    onNavigateSourceNode: (node) => {
      if (!activeTypoPageView?.jumpToSourceNode(node)) node.scrollIntoView({ block: "center" });
    },
    onCommitMutation: () => commitExternalDialogMutation(page)
  });
}

function applyInlineMarginOrZoomOrReviewMode(page: HTMLElement, norm: string, payloadValue = ""): boolean {
  if (norm.startsWith("inlinemargin_")) {
    const side = norm.replace("inlinemargin_", "");
    const cmVal = Number.parseFloat(payloadValue);
    if (!Number.isFinite(cmVal) || cmVal < 0 || cmVal > 15) return true;
    const nextState = { ...activePageSetupState };
    if (side === "top") nextState.marginTopCm = cmVal;
    else if (side === "bottom") nextState.marginBottomCm = cmVal;
    else if (side === "left") nextState.marginLeftCm = cmVal;
    else if (side === "right") nextState.marginRightCm = cmVal;
    applyDialogPageSetupState(page, nextState);
    syncPageLayoutStyles(page);
    return true;
  }
  if (norm === "displayforreview") {
    const validModes = new Set<DisplayForReviewMode>(["final_markup", "final", "original_markup", "original"]);
    const picked = validModes.has(payloadValue as DisplayForReviewMode) ? (payloadValue as DisplayForReviewMode) : "final_markup";
    setDisplayForReviewMode(page, picked);
    return true;
  }
  if (norm === "zoomtoolbar") { openWriterZoomModalFromStatusBar(); return true; }
  if (norm === "100%") { applyResolvedZoomResult(page, { percent: 100, columns: 1, mode: "percent" }); return true; }
  if (norm === "zoompagewidth") { applyResolvedZoomResult(page, computeFitZoomForPage(page, "pageWidth")); return true; }
  if (norm === "zoomonepage") { applyResolvedZoomResult(page, computeFitZoomForPage(page, "wholePage")); return true; }
  if (norm === "zoomtwopages") { applyResolvedZoomResult(page, computeFitZoomForPage(page, "manyPages", 2)); return true; }
  return false;
}

function exportWriterDocumentAsOfdArchive(page: HTMLElement): void {
  const encoder = new TextEncoder();
  const plainText = (page.innerText || page.textContent || "").trim();
  const safeXml = plainText.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const ofdXml = `<?xml version="1.0" encoding="UTF-8"?><ofd:OFD xmlns:ofd="http://www.ofdspec.org/2016" DocType="OFD" Version="1.1"><ofd:DocBody><ofd:DocInfo><ofd:Title>Web Office Document</ofd:Title></ofd:DocInfo><ofd:DocRoot>Doc_0/Document.xml</ofd:DocRoot></ofd:DocBody></ofd:OFD>`;
  const docXml = `<?xml version="1.0" encoding="UTF-8"?><ofd:Document xmlns:ofd="http://www.ofdspec.org/2016"><ofd:CommonData><ofd:PageArea><ofd:PhysicalBox>0 0 210 297</ofd:PhysicalBox></ofd:PageArea></ofd:CommonData><ofd:Pages><ofd:Page ID="1" BaseLoc="Pages/Page_0/Content.xml"/></ofd:Pages></ofd:Document>`;
  const pageXml = `<?xml version="1.0" encoding="UTF-8"?><ofd:Page xmlns:ofd="http://www.ofdspec.org/2016"><ofd:Content><ofd:Layer ID="2"><ofd:TextObject ID="3" Boundary="25 25 160 247" Size="4"><ofd:TextCode X="0" Y="5">${safeXml}</ofd:TextCode></ofd:TextObject></ofd:Layer></ofd:Content></ofd:Page>`;
  const bytes = encodeZipStoreArchive([
    { fileName: "OFD.xml", content: encoder.encode(ofdXml) },
    { fileName: "Doc_0/Document.xml", content: encoder.encode(docXml) },
    { fileName: "Doc_0/Pages/Page_0/Content.xml", content: encoder.encode(pageXml) }
  ]);
  const blob = new Blob([new Uint8Array(bytes)], { type: "application/ofd" });
  const url = URL.createObjectURL(blob);
  const downloadLink = Object.assign(document.createElement("a"), { href: url, download: "document.ofd" });
  downloadLink.click();
  URL.revokeObjectURL(url);
  showCommandExecutionToast(t("writer.ruler.exportedOfdToast"));
}

function handleUnlockedWindowAndScreenCommands(page: HTMLElement, norm: string): boolean {
  if (norm === "rnewwindow" || norm === "windowsarrangeall" || norm === "horizontaltileinviewtab" || norm === "verticaltileinviewtab" || norm === "cascadeinviewtab") {
    page.parentElement?.classList.toggle("wo-writer-side-by-side");
    syncWriterSplitWindowPane(page);
    return true;
  }
  if (norm === "proofdocnumber") {
    activeRawBeforeUserMutate?.();
    executeRealProofDocNumber(page, () => commitExternalDialogMutation(page));
    return true;
  }
  if (norm === "importfromdevice") {
    executeRealImportFromDevice(page, () => activeRawBeforeUserMutate?.(), () => commitExternalDialogMutation(page));
    return true;
  }
  if (norm.includes("screengrab")) {
    executeRealScreenGrab(page, () => activeRawBeforeUserMutate?.(), () => commitExternalDialogMutation(page));
    return true;
  }
  return false;
}

function applyHyperlinkAndTextTableMissingCommands(page: HTMLElement, norm: string, payloadValue?: string): boolean {
  if (norm === "removehyperlink" || norm === "deletehyperlink") {
    const rng = getCurrentWriterRange(page);
    const startEl = rng ? (rng.startContainer instanceof Element ? rng.startContainer : rng.startContainer.parentElement) : null;
    const anchor = startEl?.closest("a") ?? page.querySelector("a[href]");
    if (anchor && page.contains(anchor)) {
      while (anchor.firstChild) anchor.parentNode?.insertBefore(anchor.firstChild, anchor);
      anchor.remove();
      commitExternalDialogMutation(page);
    }
    return true;
  }
  if (norm === "edithyperlink") return applyInsertRichModalCommands(page, "inserthyperlink");
  if (norm === "converttexttotable" || norm === "converttexttotablerainbow") {
    const rng = peekWriterRange(page);
    const selText = rng && !rng.collapsed ? rng.toString().trim() : (page.innerText || "").trim();
    const res = WriterTextTableConvertEngine.textToTable(selText || t("writer.ruler.defaultTableSeed"));
    if (rng && !rng.collapsed) insertHtmlAtActiveCaret(page, res.html);
    else page.innerHTML = res.html;
    commitExternalDialogMutation(page);
    return true;
  }
  if (norm === "setcontentslevel") return applyWoOutlineLevelCommand(page, "toclevel1", payloadValue);
  if (norm === "saveselectiontoautotextgallery") {
    const txt = peekWriterRange(page)?.toString().trim() || (page.innerText || "").slice(0, 60).trim();
    page.dataset.woSavedAutoText = txt;
    showCommandExecutionToast(t("writer.ruler.savedAutoTextToast", { count: txt.length }));
    return true;
  }
  if (norm === "bordershading") {
    openWriterBordersAndShadingDialog(page, "border", activePageBorderConfig, (cfg) => applyPageBorderUpdate(page, cfg));
    return true;
  }
  if (norm === "bulletsnumber") return applyWoListCommand(page, "bullet_disc", payloadValue ?? "", "");
  if (norm === "exportofdpackage" || norm === "exportofd") { exportWriterDocumentAsOfdArchive(page); return true; }
  return false;
}

function applyMissingWriterParityCommands(page: HTMLElement, norm: string, payloadValue?: string): boolean {
  if (norm === "splittableorcolumnbreak") {
    const inTable = Boolean(getActiveTableCellElement(page));
    return applyCommandToWriterPage(inTable ? "SplitTable" : "InsertColumnBreakInInsertTab");
  }
  if (handleUnlockedWindowAndScreenCommands(page, norm)) return true;
  if (norm.endsWith("formulainsert")) {
    insertHtmlAtActiveCaret(page, `<span data-wo-equation="1" data-wo-latex="E = mc^2" contenteditable="false">E = mc²</span>`);
    commitExternalDialogMutation(page);
    return true;
  }
  if (norm === "converttabletotext" || norm === "converttabletotextrainbow") {
    const tbl = getActiveTableCellElement(page)?.closest("table") ?? page.querySelector("table");
    if (tbl) {
      tbl.outerHTML = Array.from(tbl.rows).map((rowEl) => `<p>${Array.from(rowEl.cells).map((cellEl) => cellEl.textContent ?? "").join("\t")}</p>`).join("");
      commitExternalDialogMutation(page);
    }
    return true;
  }
  if (norm === "insert_signature_web") {
    insertHtmlAtActiveCaret(page, `<span data-wo-signature="1" style="font-family:cursive;font-size:16pt;color:#1e3a8a;border-bottom:1px solid #94a3b8;padding:0 8px;">Web Office Sign</span>`);
    commitExternalDialogMutation(page);
    return true;
  }
  if (norm === "onlinedocumenttheme") {
    page.style.fontFamily = '"HYQiHei-55J", sans-serif';
    commitExternalDialogMutation(page);
    return true;
  }
  if (norm === "reviewacceptandmovenext" || norm === "reviewrejectandmovenext") {
    return applyNativeDictAndReviewAction(page, norm.includes("accept") ? "acceptchange" : "rejectrevision", payloadValue);
  }
  if (norm.startsWith("pastepreviouscontent")) {
    const saved = page.dataset.woSavedAutoText || "";
    if (saved) insertHtmlAtActiveCaret(page, saved);
    return true;
  }
  return applyHyperlinkAndTextTableMissingCommands(page, norm, payloadValue);
}

function runReferenceAndReviewDispatch(page: HTMLElement, norm: string): boolean {
  const activeObj = getActiveDrawingElement(page) ?? (getActiveTableCellElement(page)?.closest("table") as HTMLElement | null);
  return dispatchReferenceAndReviewCommands({
    pageEl: page,
    norm,
    activeTargetEl: activeObj,
    getRealPageCount: () => activeTypoPageView?.getPageCount() ?? Math.max(1, Math.ceil(page.scrollHeight / getActiveSinglePageHeightPx())),
    onForceTrackChanges: () => {
      isTrackChangesOn = true;
      forceEnableWriterTrackChanges(page, () => commitExternalDialogMutation(page));
      syncPageLayoutStyles(page);
    },
    onActivateTableTab: () => {
      activeContextCallback?.({ contextualTabIds: ["CT_TableTools", "CT_Design"], shouldRaiseFirstTab: true, contextKind: "table" });
    },
    onJumpNode: (target) => {
      if (!activeTypoPageView?.jumpToSourceNode(target)) target.scrollIntoView({ block: "center" });
    },
    onInsertDynamicChart: () => {
      insertBlockHtmlAtActiveCaret(page, buildChartHtml(defaultChartData()));
      const chartEl = page.querySelector<HTMLElement>("[data-wo-chart]:last-of-type") ?? page.querySelector<HTMLElement>("[data-wo-chart]");
      if (chartEl) setActiveChartElement(chartEl);
      activeContextCallback?.({ contextualTabIds: ["CT_ChartTools"], shouldRaiseFirstTab: true, contextKind: "chart" });
      commitExternalDialogMutation(page);
      showCommandExecutionToast(t("writer.chart.insertedChartToast"));
    },
    onCommitted: () => commitExternalDialogMutation(page)
  });
}

function dispatchWriterExtensionAndColorGroups(page: HTMLElement, norm: string, payloadValue?: string, labelText = ""): boolean {
  return (
    applyInlineMarginOrZoomOrReviewMode(page, norm, payloadValue) ||
    applyMissingWriterParityCommands(page, norm, payloadValue) ||
    runReferenceAndReviewDispatch(page, norm) ||
    dispatchOutlineMailAndExtraCmd(page, norm, payloadValue) ||
    applySmartArtCommand(norm, payloadValue, (html) => insertHtmlAtActiveCaret(page, html)) ||
    runThemeAndNavigationDispatch(page, norm, payloadValue) ||
    applyRepairBatchCommand(page, norm, labelText) ||
    applyNativeDictAndReviewAction(page, norm, payloadValue) ||
    applyColorTargetCommand(page, norm, payloadValue) ||
    applyArrangeOrSelectCommand(page, norm) ||
    applyEquationToolCommand(page, norm) ||
    applyContextualObjectCommand(page, norm, payloadValue)
  );
}

function dispatchCoreFormattingAndEditing(
  page: HTMLElement,
  norm: string,
  cmdId: string,
  payloadValue?: string,
  labelText = ""
): boolean {
  if (dispatchWriterExtensionAndColorGroups(page, norm, payloadValue, labelText)) return true;
  const execCmd = resolveStandardExecCommand(norm);
  if (execCmd) {
    if (execCmd === "removeFormat") clearFormattingInSelection(page);
    else if (!applyShapeScriptFallback(page, execCmd)) {
      restoreWriterSelection(page);
      document.execCommand(execCmd);
    }
    syncRibbonWithPageState(page);
    return true;
  }
  if (applyTypographyCommand(page, norm, payloadValue, labelText)) return true;
  if (applyListAndParagraphCommand(page, norm, payloadValue, labelText)) return true;
  if (applyInsertObjectsCommand(page, norm, payloadValue)) return true;
  if (applyPageLayoutAndViewCommand(page, norm, payloadValue)) return true;
  if (applyReferenceAndReviewCommand(page, norm, labelText || cmdId)) return true;
  if (norm === "drawtableintoolbar" || norm === "tabletool_drawtableintoolbar") { toggleDrawTableMode(page); return true; }
  if (norm === "font" || norm === "font_tabletool" || norm.includes("fontdlg")) {
    openWriterFontDialogForSelection(page, () => commitExternalDialogMutation(page));
    return true;
  }
  return dispatchDeepParityCommands({
    page, norm, payloadValue,
    onCommitMutation: () => commitExternalDialogMutation(page),
    onInsertHtml: (html) => insertHtmlAtActiveCaret(page, html)
  });
}

function switchWriterLayoutView(page: HTMLElement, targetView: "page" | "web"): void {
  page.classList.remove("wo-outline-mode");
  exitWriterComposeMode(page, () => activeTypoPageView?.requestRelayout());
  activeContextCallback?.({ contextualTabIds: [], shouldRaiseFirstTab: false, contextKind: "modeExit" });
  setWriterViewMode(targetView);
  syncPageLayoutStyles(page);
}

export function normalizeWriterCommandSuffix(rawNorm: string): string {
  let cleaned = rawNorm.trim().toLowerCase();
  const suffixPattern =
    /(?:_rightmenu|_popupmenu|popupmenu|_popup|popup|_intablecellmenu|intablecellmenu|_intabletooltab|intabletooltab|_inhometab|inhometab|_ininserttab|ininserttab|_inpagelayouttab|inpagelayouttab|_inviewtab|inviewtab|_rainbow|rainbow)$/;
  while (suffixPattern.test(cleaned)) {
    cleaned = cleaned.replace(suffixPattern, "");
  }
  return cleaned;
}

let lastRepeatableWriterCommand: { cmdId: string; payloadValue?: string } | null = null;

function finalizeWriterCommandRefresh(page: HTMLElement): boolean {
  refreshPagePaginationAndRuler(page);
  syncWriterReviewAndDocMapPanes(page, () => { });
  syncWriterSelectionPane(page);
  syncWriterSplitWindowPane(page);
  refreshStylePaneIfOpen(page, () => commitExternalDialogMutation(page));
  syncRibbonWithPageState(page);
  activeTypoPageView?.requestRelayout();
  moveSourceZoomToPageView(page);
  return true;
}

export function applyCommandToWriterPage(
  cmdId: string,
  payloadValue?: string,
  labelText = ""
): boolean {
  const page = document.getElementById("wo-writer-active-page");
  if (!page) return false;
  const norm = cmdId.toLowerCase();
  if (norm === "printpreview" || norm === "fileprintpreview") return openWriterPrintPreview();
  if (norm === "repeatlastaction") {
    return lastRepeatableWriterCommand ? applyCommandToWriterPage(lastRepeatableWriterCommand.cmdId, lastRepeatableWriterCommand.payloadValue) : false;
  }
  const unavailableReason = getUnavailableReason(cmdId);
  if (unavailableReason) {
    showCommandExecutionToast(t("writer.canvas.unavailableWithReason", { label: labelText || cmdId, reason: unavailableReason }));
    return true;
  }
  if (!isCommandAllowedUnderProtection(cmdId)) return true;
  if (!norm.includes("undo") && !norm.includes("redo") && !norm.includes("find") && !norm.includes("goto")) {
    lastRepeatableWriterCommand = { cmdId, payloadValue };
  }
  if (handleContextualTabSwitchInWriter(page, norm)) return true;
  if (norm.includes("formatpainter")) { activateWriterFormatPainter(page, norm.includes("lock")); return true; }
  if (norm.includes("printlayout") || norm.includes("weblayout")) { switchWriterLayoutView(page, norm.includes("printlayout") ? "page" : "web"); return true; }
  pendingHeaderFooterZone = norm.includes("footer") || norm.includes("pagenumber") ? "footer" : "header";
  const finishHandled = (): boolean => finalizeWriterCommandRefresh(page);
  if (dispatchPageNumberCommand(norm, finishHandled)) return true;
  if (dispatchLineNumberCommand(page, norm, finishHandled)) return true;
  if (dispatchCompareAndSourceCommand(page, norm, () => void finishHandled())) return true;
  if (dispatchModelBackedCommand(page, cmdId, norm, labelText, finishHandled)) return true;
  if (norm === "insertnumber") { openInsertNumberDialog(page, () => { finishHandled(); }); return true; }
  if (dispatchCoreFormattingAndEditing(page, norm, cmdId, payloadValue, labelText)) return finishHandled();
  const strippedNorm = normalizeWriterCommandSuffix(norm);
  if (strippedNorm && strippedNorm !== norm && dispatchCoreFormattingAndEditing(page, strippedNorm, cmdId, payloadValue, labelText)) {
    return finishHandled();
  }
  showCommandExecutionToast(t("writer.canvas.notImplemented", { label: labelText || cmdId }));
  return finishHandled();
}
