/**
 * 文字处理组件 (Word / Writer) 统一架构入口
 */

// 1. 画布与排版视图
export {
  renderWoWriterCanvas
} from "../../engines/WoWriterCanvas";

export {
  createWriterTypoPageView
} from "../../engines/WriterTypoPageView";

// 2. 排版引擎流水线 (TypoLib)
export * as typo from "../../engines/typo";

// 3. 原生 DOCX 编解码器
export {
  exportWriterDocToDocxBytes,
  importDocxBytesToWriterDoc,
  evaluateSimpleXPath,
  updateXmlByXPath,
  computeSha1Base64,
  parseSignaturesFromArchive,
  buildSignatureBannerHtml,
  type DocxExportOptions,
  type DocxEmbeddingEntry,
  type DocxCustomXmlPart,
  type DocxDigitalSignatureSummary,
  type DocxSignatureFileEntry,
  type DocxSignatureReference
} from "../../engines/DocxCodec";

// 4. 交互式物理标尺系统
export {
  buildHorzRulerView,
  computeRulerSliderCoordinates,
  isValidRulerTabStopClick,
  type RulerSliderCoordinates,
  type RulerGripsBundle
} from "../../engines/WriterPaginationAndRuler";

export {
  createWriterVerticalRuler
} from "../../engines/WriterVerticalRuler";

// 5. 域代码与公式求值引擎
export {
  evaluateWriterFieldCode,
  refreshAllFieldsInPage,
  toggleAllFieldsCodeDisplay,
  resolveAnyElementPageNumber,
  type FieldEvalEnvironment
} from "../../engines/WriterAutoCorrectAndFields";

export {
  tokenizeFieldCode,
  unwrapNestedFields,
  evaluateSimpleArithmetic
} from "../../engines/WriterFieldEvaluator";

// 6. 核心参数对话框
export {
  openWriterParagraphDialog
} from "../../engines/WriterParagraphDialog";

export {
  openWriterPageSetupDialog
} from "../../engines/WriterPageSetupDialog";

export {
  openWriterTabsDialog
} from "../../engines/WriterTabsDialog";

export {
  getRulerActiveTabStopAlign,
  setRulerActiveTabStopAlign,
  cycleRulerTabStopAlign,
  parseParagraphTabStops,
  serializeParagraphTabStops,
  addTabStopToParagraph,
  removeTabStopFromParagraph,
  updateTabStopInParagraph,
  handleRulerClickAddTabStop,
  syncRulerTabStopsDisplay,
  type TabStopAlign
} from "../../engines/WriterRulerTabStops";

export {
  openColumnsDialog
} from "../../engines/WriterColumnsDialog";

// 7. 专项对象与上下文工具
export {
  bindTableGridResize,
  applyColumnWidthToTable,
  applyRowHeightToTableRow,
  findResizableBorderAt,
  getLogicalColumnIndex,
  type BorderResizeTarget
} from "../../engines/WriterTableResizer";

export {
  evaluateTableFormula,
  splitTableCellIntoGrid,
  openSplitCellsDialog,
  apply9GridCellAlignment,
  applyDiagonalCellHeader
} from "../../engines/WriterTableToolsDialogs";

export {
  applyPhotoLocalAndMiscCommand
} from "../../engines/WriterPhotoLocalTools";

export {
  applyPictureBrightnessAndContrast,
  applyPictureCropModes,
  applyPictureQuickStyle,
  applyPictureSizeAndRatio,
  applyPictureTransform,
  applyShapeStylesAndPresets,
  applyShapeVisualEffects,
  applyTextBoxLayoutDirection,
  applyTextBoxLinkingSystem,
  makeColorTransparentOnCanvas
} from "../../engines/WriterDrawingAndPhotoExtras";

export {
  applyEquationToolCommand
} from "../../engines/WriterEquationExtras";

export {
  applySmartArtCommand
} from "../../engines/WriterSmartArt";

export {
  applyInkCommand
} from "../../engines/WriterInk";

// 8. 邮件合并批处理与样式级联
export {
  expandTemplateWithMailRecords,
  executeBatchMailMerge,
  parseCsvToMailRecords
} from "../../engines/WriterMailMergeEngine";

export {
  cascadeUpdateAllStyleInstances,
  applyStyleDefinitionToPage,
  findBlocksMatchingStyleId
} from "../../engines/StyleRegistry";

// 9. 稿纸网格排版系统
export {
  generateGenkoSheetSvg,
  formatGenkoSvgDataUrl,
  alignGenkoCellGlyphs,
  parseGenkoDimensions,
  type GenkoSheetConfig
} from "../../engines/WriterGenkoSheetEngine";

// 10. 审阅修订气泡、批注回复树与图文环绕顶点
export {
  computeRevisionBalloonTops
} from "../../engines/WriterReviewAndOutlineEngine";

export {
  collectReviewerStatistics,
  isRevisionNodeActiveByFilter,
  applyReviewFilterToDom,
  filterDocumentHtmlForView,
  acceptReviewerRevisions,
  rejectReviewerRevisions,
  type ReviewDisplayMode,
  type ReviewerStats,
  type ReviewFilterOptions
} from "../../engines/WriterReviewFilterEngine";

export {
  formatWatermarkTemplate,
  calcTileGridCoordinates,
  generateTileTextSvg,
  stringToBitArray,
  bitArrayToString,
  encodeStringToDotMatrix,
  decodeDotMatrixToString,
  generateDotMatrixSvg,
  buildSecurityWatermarkSvg,
  applySecurityWatermarkToElement,
  applySecurityWatermarkToDocument,
  removeSecurityWatermarks,
  attachAntiTamperObserver,
  type SecurityWatermarkMode,
  type SecurityWatermarkOptions
} from "../../engines/WriterSecurityWatermarkEngine";

export {
  inspectCommentsAndRevisions,
  inspectPersonalInfo,
  inspectHiddenText,
  inspectCustomXml,
  inspectHeadersFootersWatermarks,
  inspectInvisibleCharacters,
  inspectDocumentDom,
  sanitizeCommentsAndRevisions,
  sanitizePersonalInfo,
  sanitizeHiddenText,
  sanitizeCustomXml,
  sanitizeHeadersFootersWatermarks,
  sanitizeInvisibleCharacters,
  sanitizeDocumentCategory,
  sanitizeAllDocumentData,
  sanitizeCorePropertiesXml,
  sanitizeAppPropertiesXml,
  type InspectionCategory,
  type InspectionItem,
  type DocumentInspectionReport,
  type DocumentMetadata
} from "../../engines/WriterDocumentInspectorEngine";

export {
  getHeadingLevel,
  extractHeadingTitle,
  collectOutlineNodes,
  isDescendantSection,
  reorderDocumentSection,
  promoteHeadingLevel,
  demoteHeadingLevel,
  renderOutlineTreeHtml,
  toggleInteractiveOutlinePane,
  flattenOutlineNodes,
  type OutlineNode,
  type OutlineReorderResult
} from "../../engines/WriterNavigationOutlineEngine";

export {
  renderWysiwygSlot,
  renderOmmlAstToWysiwygHtml,
  handleMathSlot2DNavigation,
  updateAstNodeBySlotPath,
  createFractionAst,
  createRadicalAst,
  createSuperSubAst,
  syncWysiwygFormulaToElement,
  initWysiwygMathElement,
  type MathSlotType,
  type MathSlotMeta
} from "../../engines/WriterWysiwygMathEngine";

export {
  calcSpreadPageIndices,
  formatSpreadPageIndicator,
  renderBookThemeCss,
  renderBookPageCard,
  renderBookModeHtml,
  extractPageContentsFromContainer,
  enterWriterBookReadingMode,
  exitWriterBookReadingMode,
  type BookPageTheme,
  type BookSpreadMode,
  type BookReadingState,
  type BookReadingController
} from "../../engines/WriterBookReadingModeEngine";

export {
  calculatePageOffsets,
  findVisiblePageRange,
  VirtualPageNodePool,
  mountVirtualPagingPipeline,
  type VirtualPageMetrics,
  type VirtualPagingState,
  type VirtualPagingOptions,
  type VirtualPagingController
} from "../../engines/typo/TypoVirtualPagingPipeline";

export {
  isExcelOleObject,
  convertBase64ToUint8Array,
  convertUint8ArrayToBase64,
  extractXlsxBytesFromOleElement,
  createFallbackWorksheetData,
  evaluateSheetCellDisplay,
  buildInPlaceSpreadsheetEditorHtml,
  openInPlaceOleSpreadsheetEditor,
  commitInPlaceOleSpreadsheet,
  attachInPlaceOleListeners,
  type InPlaceOleSession,
  type InPlaceOleCommitResult
} from "../../engines/WriterInPlaceOleActivationEngine";

export {
  parseCommentThreadFromNode,
  syncCommentThreadToNode,
  addCommentReplyToThread,
  deleteCommentReplyFromThread,
  toggleCommentResolvedInThread,
  buildThreadedCommentCardElement,
  bindCommentAnchorInteractions,
  type WriterCommentReply,
  type WriterCommentThread
} from "../../engines/WriterCommentThreadEngine";

export {
  parseWrapPolygon,
  serializeWrapPolygon,
  computePolygonShapeOutside,
  buildWrapPolygonXml,
  parseWrapPolygonXml,
  applyWrapPolygonToElement,
  toggleEditWrapPointsOverlay,
  type WrapPoint
} from "../../engines/WriterWrapPolygonEngine";

// 11. 文档网格字符吸附与列表连续性控制
export {
  computeCharGridPitchTw,
  snapGlyphAdvanceToCharGrid,
  isCharGridSnapActive,
  resolveCharPitchTw
} from "../../engines/typo/TypoDocGrid";

export {
  applyRestartNumberingAt,
  applyContinuePreviousList,
  openSetNumberingValueDialog,
  findEnclosingListAndItem,
  type ListContinuationResult
} from "../../engines/WriterListContinuationEngine";

// 12. 页面对称页边距与目录流式生成
export {
  resolveSectionMarginsForPage,
  type TypoPageEffectiveMargins
} from "../../engines/typo/TypoNormalDotmBaseline";

export {
  buildFormattedTocBlockHtml,
  resolveElementPageNumber,
  registerTocRealPageNumberResolver,
  type TocGenerationOptions
} from "../../engines/WriterTocDialog";

// 13. 多栏末页平衡与链接文本框跨容器自动排版流
export {
  balancePageColumns
} from "../../engines/typo/TypoPaginator";

export {
  linkTextBoxes,
  unlinkTextBox,
  getLinkedTextBoxChain,
  isTextBoxOverflowing,
  flowTextForward,
  pullTextBackward,
  synchronizeTextBoxChain,
  type TextBoxFlowOptions
} from "../../engines/WriterTextBoxFlowEngine";

// 14. 西文自动断字与软连字符排版
export {
  findHyphenationBreakPoints,
  tryHyphenateAtom,
  SOFT_HYPHEN
} from "../../engines/typo/TypoHyphenation";

// 15. 双行合一与字符合并
export {
  splitCombineCharactersText,
  measureCombineCharactersAdvance,
  type CombineBracketType,
  type CombineCharactersSplit
} from "../../engines/typo/TypoCombineCharacters";

// 16. 图表题注与交叉引用引擎
export {
  formatCaptionLabel,
  extractCaptionsFromDom,
  refreshCrossReferencesInDom,
  buildCaptionHtml,
  buildCrossReferenceHtml,
  type CaptionItem,
  type CrossReferenceRef
} from "../../engines/WriterCaptionAndCrossReferenceEngine";

// 17. 党政机关公文格式规范（GB/T 9704-2012）
export {
  generateOfficialDocumentTemplateHtml,
  applyOfficialDocumentGridSetup,
  validateOfficialDocumentMetrics,
  GBT_9704_METRICS,
  type OfficialDocConfig,
  type OfficialDocMetrics
} from "../../engines/WriterOfficialDocumentEngine";

// 18. 脚注尾注编号模式与重编号控制
export {
  formatNoteSequenceMarker,
  renumberAllNotesInDocument,
  renumberAllNotesInPage,
  noteFormatToOpenXml,
  openXmlToNoteFormat,
  numberingRuleToOpenXml,
  openXmlToNumberingRule,
  getNotesGlobalSettings,
  updateNotesGlobalSettings,
  type NoteKind,
  type NoteNumberFormat,
  type NoteNumberingRule,
  type NotesGlobalSettings
} from "../../engines/WriterFootnotesEngine";

// 19. 文档版本对比与原生修订合并流
export {
  myersDiff,
  myersDiffSequences,
  alignSequences,
  diffText,
  diffParagraphs,
  type DiffOp,
  type DiffOpKind,
  type ParagraphDiffEntry
} from "../../engines/TextDiff";

export {
  compareDocumentsWithMyers,
  compareWriterHtmlDocuments,
  extractRevisionsFromHtml,
  acceptRevision,
  rejectRevision,
  acceptAllRevisions,
  rejectAllRevisions,
  type DocumentCompareSettings,
  type DocumentCompareOutcome,
  type DocumentRevisionItem
} from "../../engines/DocumentComparer";

// 20. 西文字偶间距微调（Kerning）
export {
  DEFAULT_KERNING_PAIRS,
  getKerningPairTightness,
  calculateKerningAdjustmentTw,
  calculateTextKerningSavingsTw
} from "../../engines/typo/TypoKerningTable";

// 21. 中文版式拼音指南与注音（Ruby Text / <w:ruby>）
export {
  buildPhoneticRubyHtml,
  type PhoneticAlignKind,
  type PhoneticCharEntry
} from "../../engines/AsianLayoutModel";

// 22. 中文字符宽度压缩与公文标点挤压规则
export {
  isPunctuationCompressible,
  calculateCharCompression,
  applyPunctuationCompression,
  type PunctuationCompressionResult
} from "../../engines/typo/TypoPunctuationCompression";// 23. 原生桌面级极致对齐 - JS 宏沙箱执行引擎与对象模型
export {
  WriterJsMacroEngine,
  OfficeMacroEnums,
  type JsMacroParagraphData,
  type JsMacroTableData,
  type JsMacroDocumentSnapshot,
  type JsMacroRunResult,
  type JsMacroHostOptions
} from "../../engines/WriterJsMacroEngine";

// 24. 原生桌面级极致对齐 - DOCX 内嵌混淆字体还原与 OpenType 物理排版度量
export {
  DocxFontDeobfuscationEngine,
  type OpenTypeFontMetrics,
  type TableRecord
} from "../../engines/docx/DocxFontDeobfuscationEngine";

// 25. 特色能力 - 表格多斜线表头向导引擎
export {
  WriterDiagonalHeaderEngine,
  type DiagonalHeaderKind,
  type DiagonalHeaderConfig,
  type DiagonalLine,
  type DiagonalLabelPosition,
  type DiagonalHeaderRenderResult
} from "../../engines/WriterDiagonalHeaderEngine";

// 26. 特色能力 - 考卷密封线与装订线填空排版引擎
export {
  WriterExamSealingLineEngine,
  DEFAULT_EXAM_FIELDS,
  DEFAULT_WARNING_TEXT,
  type ExamSealingLinePosition,
  type ExamFieldSlot,
  type ExamSealingLineConfig
} from "../../engines/WriterExamSealingLineEngine";

// 27. 特色能力 - 中文公文多级大写序号智能识别与级联引擎
export {
  WriterChineseNumberingCascadeEngine,
  type ChineseNumberingLevel,
  type ParsedNumberingInfo
} from "../../engines/WriterChineseNumberingCascadeEngine";

// 28. 特色能力 - 中文拼音词组多音字智能切分与注音引擎
export {
  WriterPhoneticPolyphoneEngine,
  type PhoneticWordEntry,
  type PhoneticRubySegment,
  type PolyphoneEngineOptions
} from "../../engines/WriterPhoneticPolyphoneEngine";

// 29. 特色能力 - 中文排版文字工具箱与一键智能规整
export {
  WriterChineseTextToolboxEngine,
  type FormatStats,
  type FormatResult
} from "../../engines/WriterChineseTextToolboxEngine";

// 30. 特色能力 - 多形状大数值带圈字符引擎
export {
  WriterEnclosedCharacterEngine,
  type EnclosedShape,
  type EnclosedCharConfig,
  type EnclosedCharRenderResult
} from "../../engines/WriterEnclosedCharacterEngine";

// 31. 特色能力 - 双行合一与自适应括号包裹排版
export {
  WriterTwoLineInOneEngine,
  type TwoLineBracketKind,
  type TwoLineInOneConfig,
  type TwoLineRenderResult
} from "../../engines/WriterTwoLineInOneEngine";

// 32. 特色能力 - 表格末端快速求和与平均值智能填充柄
export {
  WriterTableQuickCalculateEngine,
  type TableCalcFormula,
  type TableCalcDirection,
  type QuickCalculateResult
} from "../../engines/WriterTableQuickCalculateEngine";

// 33. 特色能力 - 表格单元格数据联动与依赖拓扑重算引擎
export {
  WriterTableFormulaDependencyEngine,
  type CellFormulaNode
} from "../../engines/WriterTableFormulaDependencyEngine";

// 34. 特色能力 - 矢量条形码与二维码原生生成引擎
export {
  WriterBarcodeAndQrEngine,
  type BarcodeType,
  type BarcodeConfig,
  type BarcodeRenderResult
} from "../../engines/WriterBarcodeAndQrEngine";

// 35. 特色能力 - 公章与多页合同骑缝印章防伪叠层引擎
export {
  WriterOfficialStampEngine,
  type StampShape,
  type OfficialStampConfig,
  type CrossPageStampSlice
} from "../../engines/WriterOfficialStampEngine";

// 36. 特色能力 - 分节与多区域独立密码编辑权限控制
export {
  WriterRegionProtectionEngine,
  type ProtectedRegion
} from "../../engines/WriterRegionProtectionEngine";

// 37. 特色能力 - 协同办公免密扫码鉴权与防复制打印控制
export {
  WriterCollaborationSecurityEngine,
  type CollaborationPolicy,
  type AuthQrSession
} from "../../engines/WriterCollaborationSecurityEngine";

// 38. 极高阶长尾排版 - 竖排文本“纵中横”自适应排版引擎（Tate-chu-yoko）
export {
  WriterTateChuYokoEngine,
  type TateChuYokoSegment
} from "../../engines/WriterTateChuYokoEngine";

// 39. 极高阶长尾排版 - 公文物理字符网格中心线吸附引擎
export {
  WriterDocGridSnappingEngine,
  GBT9704_OFFICIAL_GRID,
  type DocGridConfig,
  type GridCellPosition,
  type DocGridAlignedPage
} from "../../engines/WriterDocGridSnappingEngine";

// 40. 极高阶长尾排版 - 复杂公式 MathML 与原生 DOCX OMML 双向转译引擎
export {
  WriterOmmlMathMLTranslator
} from "../../engines/WriterOmmlMathMLTranslator";

// 41. 终极深度对齐 - 联合行文多发文机关印章网格排布引擎
export {
  WriterJointSealAlignmentEngine,
  type JointAuthority,
  type JointSealLayoutConfig,
  type JointSealPosition,
  type JointSealLayoutOutcome
} from "../../engines/WriterJointSealAlignmentEngine";

// 42. 终极深度对齐 - 预印红头公文套打模式引擎
export {
  WriterPreprintedOverlayEngine,
  type PreprintedMode,
  type PreprintedEngineOptions
} from "../../engines/WriterPreprintedOverlayEngine";

// 43. 终极深度对齐 - 公文发文字号与多签发人对称排布引擎
export {
  WriterDocSignOffAlignEngine,
  type SignOffPerson,
  type DocSignOffConfig,
  type SignerSlotPosition,
  type DocSignOffLayoutResult
} from "../../engines/WriterDocSignOffAlignEngine";

// 44. 终极深度对齐 - 电子公文防伪追溯二维码标准生成引擎
export {
  WriterOfficialDocQrTrackerEngine,
  type OfficialDocQrPayload,
  type OfficialDocQrConfig,
  type OfficialDocQrResult
} from "../../engines/WriterOfficialDocQrTrackerEngine";

// 45. 终极深度对齐 - 跨页长表格“（续表）”提示行自动接续引擎
export {
  WriterTableContinuationEngine,
  type TableRowData,
  type TableContinuationConfig,
  type PaginatedTableSlice
} from "../../engines/WriterTableContinuationEngine";

// 46. 终极深度对齐 - 表格人民币大写金额智能转换引擎
export {
  WriterChineseCurrencyEngine
} from "../../engines/WriterChineseCurrencyEngine";

// 47. 终极深度对齐 - 正文大纲标题悬停交互折叠展开引擎
export {
  WriterHeadingCollapseEngine,
  type OutlineItem,
  type HeadingCollapseState
} from "../../engines/WriterHeadingCollapseEngine";

// 48. 终极深度对齐 - 国家版式文档 OFD（GB/T 33190-2016）标准包生成引擎
export {
  WriterOfdPackageEngine,
  type OfdDocumentMeta,
  type OfdTextObject,
  type OfdPage,
  type OfdPackageManifest
} from "../../engines/WriterOfdPackageEngine";

// 49. 智能办公与数据脱敏 - 中文标点与全角半角字符双向智能规整引擎
export {
  WriterHalfFullWidthConverter,
  type WidthConvertOptions
} from "../../engines/WriterHalfFullWidthConverter";

// 50. 智能办公与数据脱敏 - 文档敏感隐私信息智能脱敏引擎
export {
  WriterDataMaskingEngine,
  type MaskingStrategy,
  type DataMaskingOptions,
  type MaskingResult
} from "../../engines/WriterDataMaskingEngine";

// 51. 智能办公与数据脱敏 - 工业级条形码 Code128 原生矢量排版引擎
export {
  WriterBarcodeEngine,
  type BarcodeRenderOptions
} from "../../engines/WriterBarcodeEngine";

// 52. 智能办公与数据脱敏 - 学术论文段落重复度查重标记引擎
export {
  WriterDuplicateDetectionEngine,
  type DuplicateMatch,
  type DuplicateDetectionOptions
} from "../../engines/WriterDuplicateDetectionEngine";

// 53. 特种出版与公文规范 - 发文字号六角括号与公文文号智能规范引擎
export {
  WriterGovDocNumberProofingEngine,
  type DocNumberDiagnosis
} from "../../engines/WriterGovDocNumberProofingEngine";

// 54. 特种出版与公文规范 - 中文生僻字基线对齐与 PUA 字体保真渲染引擎
export {
  WriterRareCharacterEngine,
  type RareCharOccurrence
} from "../../engines/WriterRareCharacterEngine";

// 55. 特种出版与公文规范 - 多维斜线表头象限自适应排版引擎
export {
  WriterMultiDiagonalHeaderEngine,
  type MultiDiagonalHeaderConfig,
  type HeaderTextSlot,
  type MultiDiagonalHeaderResult
} from "../../engines/WriterMultiDiagonalHeaderEngine";

// 56. 特种出版与公文规范 - 书籍出版骑马订拼版与装订爬移补偿排版引擎
export {
  WriterBookletImpositionEngine,
  type BookletImpositionOptions,
  type ImposedSheet,
  type BookletImpositionResult
} from "../../engines/WriterBookletImpositionEngine";

// 57. 中式出版标点 - 中文着重号与专名号自适应排版引擎
export {
  WriterEmphasisMarkEngine,
  type EmphasisStyle,
  type EmphasisSegment
} from "../../engines/WriterEmphasisMarkEngine";

// 58. 中式出版标点 - 中文天干地支与大写章节序号编号引擎
export {
  WriterChineseListNumberingEngine,
  type ChineseNumberingType
} from "../../engines/WriterChineseListNumberingEngine";

// 59. 报刊排版体系 - 多文本框链式串联排版与文字溢流引擎
export {
  WriterLinkedTextBoxEngine,
  type LinkedTextBoxDef,
  type BoxAllocatedContent,
  type LinkedTextBoxFlowResult
} from "../../engines/WriterLinkedTextBoxEngine";

// 60. 中式财务表格 - 中式财务三线表与斑马纹自适应样式引擎
export {
  WriterChineseTableStyleEngine,
  type ChineseTableStyleOptions
} from "../../engines/WriterChineseTableStyleEngine";

// 61. 公文与出版页码 - 中文“第X页共Y页”与对称页码域求值引擎
export {
  WriterChinesePageNumberingEngine,
  type PageNumberFormat,
  type ChinesePageNumberConfig
} from "../../engines/WriterChinesePageNumberingEngine";

// 62. 企业级数据安全 - 屏幕防截屏翻拍动态密集点阵安全水印引擎
export {
  WriterDynamicSecurityWatermarkEngine,
  type DynamicSecurityWatermarkOptions
} from "../../engines/WriterDynamicSecurityWatermarkEngine";

// 63. 排版工具箱 - 文本智能排版与空行首行缩进规整引擎
export {
  WriterSmartParagraphBeautifyEngine,
  type SmartBeautifyOptions
} from "../../engines/WriterSmartParagraphBeautifyEngine";

// 64. 国家公文标准 - 公文版记抄送机关回行顶格与印发线排版引擎
export {
  WriterGovDocSignetBoardEngine,
  type GovDocSignetBoardConfig
} from "../../engines/WriterGovDocSignetBoardEngine";

// 65. 学术出版标准 - GB/T 7714 参考文献连续引用范围化压缩引擎
export {
  WriterReferenceCitationEngine
} from "../../engines/WriterReferenceCitationEngine";

// 66. 核心交互 - 文本与多维表格智能双向转译引擎
export {
  WriterTextTableConvertEngine,
  type ConvertedTableResult
} from "../../engines/WriterTextTableConvertEngine";

// 67. 核心架构收敛 - 全量本土特长与深水区功能区命令统一分发器
export {
  dispatchDeepParityCommands,
  type DeepParityDispatchHost
} from "../../engines/WriterDeepParityDispatch";

// 68. 两岸语言 - 中文简繁体与海峡两岸词汇双向智能转译引擎
export {
  WriterTraditionalSimplifiedEngine,
  type ChineseScriptVariant,
  type IScriptConversionOptions,
  type IScriptConversionResult
} from "../../engines/WriterTraditionalSimplifiedEngine";

// 69. 政务合规 - 政务公文政治性表述与敏感规范词汇合规校对引擎
export {
  WriterPoliticalComplianceEngine,
  type ComplianceSeverity,
  type IComplianceRule,
  type IComplianceFinding,
  type IComplianceCheckReport
} from "../../engines/WriterPoliticalComplianceEngine";

// 70. 极坐标排版 - 印章弧形扇形排列与艺术字极坐标排版引擎
export {
  WriterArcStampLayoutEngine,
  type IArcGlyphPlacement,
  type IArcStampLayoutConfig,
  type IArcStampLayoutResult
} from "../../engines/WriterArcStampLayoutEngine";

// 71. 表单安全 - 结构化表单保护模式与受限字段输入锁定引擎
export {
  WriterFormFieldProtectionEngine,
  type IFormProtectionState,
  type IFormFieldEditCheck
} from "../../engines/WriterFormFieldProtectionEngine";









