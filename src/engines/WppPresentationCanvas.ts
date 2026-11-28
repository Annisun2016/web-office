import { showCommandExecutionToast, showNativeDialogModal } from "../components/RibbonPopupMenu";
import {
  mountWppSmartArtFloatingToolbar,
  openWppAnimationPathAndMediaModal
} from "./FrontierAdvancedUiPanels";
import {
  createPresenterDualScreenSync,
  openWppAnimationTimelineModal
} from "./WppFrontierAnimationAndMediaEngine";
import { syncRibbonTypographyState } from "../components/WoEditableComboBox";
import {
  checkActiveEditorCommandAllowed,
  getActiveEditorGranularRole,
  isActiveEditorReadOnly
} from "../docspace/editorWatermarkAndGuards";
import { isEnglishLocale, t } from "../i18n";
import {
  MAX_WPP_FONT_SIZE_PT,
  computeSteppedFontSizePt,
  formatFontSizePtDisplay,
  validateAndParseFontSizeInput
} from "./FontSizeScale";
import { findOfficialThmxById } from "./WoWordToolsAndChineseEngine";
import {
  computeWordArtInlineCss,
  ensureWordArtAndSegmentLoaded,
  getLoadedWordArtPresets
} from "./WoWordArtAndSegmentEngine";
import {
  ensureUiEntriesMenusLoaded,
  showOfficialUiContextMenu
} from "./UiEntriesContextMenuEngine";
import {
  applyWppSlideTransitionAnimation,
  bindWppPresenterPointerAndInkEvents,
  buildWppPresenterBottomHud,
  ensureWppTransitionKeyframesStyle,
  exportWppSlidesToVectorPdfBytes as exportWppSlidesToVectorPdfBytesRaw,
  formatPresenterSlideIndicator,
  mountWppPresenterConsolePane,
  mountWppRehearseHudBar,
  recordRehearsedSlideTimings,
  resolveWppTableAxisSizes,
  resolveWppTableMergeGrid,
  resolveWppTransitionCommand,
  restoreSlideInkOntoPresenterCanvas,
  type WppPresenterPointerMode,
  type WppTransitionType
} from "./WppVectorPdfAndShowExtras";
import {
  appendWppSlideAnnotationsAndMasterOverlays,
  applyWppDeepCommand,
  buildWppTaskPaneElement,
  disposeWppCountdownWidget,
  getWppAnimationPainterState,
  getWppCustomShows,
  getWppFormatPainterState,
  isPriorityWppDeepCommand,
  isWppTaskPaneVisible,
  resetWppDeepRuntimeState,
  setWppCustomShows,
  setWppDeepMutationNotifier,
  type WppAnimPainterSnapshot,
  type WppCustomShowItem,
  type WppFormatPainterSnapshot
} from "./WppDeepCommandsEngine";
import type { WppDeepCommandHost } from "./WppDeepMediaTablePicEngine";
import type { WppChartSeriesEntry, WppSmartArtPartsSnapshot } from "./PptxChartAndSmartArtCodec";
import type { EmbeddedMediaTrack } from "./WppFrontierAnimationAndMediaEngine";
import { normalizeShowJumpKeyword } from "./PptxHyperlinkAndLayoutCodec";
import {
  applyNestedGroupOrUngroupToggle,
  applyRigidLayerZOrderCommand,
  bindInverseTransformResizeGrip,
  bindWppStageMarqueeSelect,
  buildStageChartVisualPreviewElement,
  buildStageLayerTransformCssValue,
  computeSmartAlignSnapForLayer,
  createAndBindLayerRotateGrip,
  remapClonedLayerNestedGroups,
  renderWppSmartGuidesOverlay,
  type WppResizeGripDir
} from "./WppGeometryAndArrangeEngine";
import {
  buildWppExtendedShapeSvgElement,
  deleteWppTableColUnified,
  deleteWppTableRowUnified,
  extractRichParagraphsFromEditableDom,
  flattenRichParagraphsToPlainText,
  inferWppShapePresetFromCommand,
  insertWppTableColUnified,
  insertWppTableRowUnified,
  isExtendedSvgShapePreset,
  mergeWppTableCellsUnified,
  populateDomWithRichParagraphs,
  resolveEffectiveRichParagraphsForText,
  splitWppTableCellUnified,
  type WppBulletMode,
  type WppConnectorEndType,
  type WppRichParagraph,
  type WppRichRun,
  type WppShapePreset
} from "./WppTableAndShapePresetsCodec";

export {
  ensureWppTransitionKeyframesStyle,
  getWppAnimationPainterState,
  getWppCustomShows,
  getWppFormatPainterState,
  isWppTaskPaneVisible,
  recordRehearsedSlideTimings,
  type WppAnimPainterSnapshot,
  type WppBulletMode,
  type WppConnectorEndType,
  type WppCustomShowItem,
  type WppFormatPainterSnapshot,
  type WppPresenterPointerMode,
  type WppRichParagraph,
  type WppRichRun,
  type WppShapePreset,
  type WppTransitionType
};

export function exportWppSlidesToVectorPdfBytes(
  slides: readonly WppSlideData[],
  aspectRatio?: "16:9" | "4:3"
): Uint8Array {
  return exportWppSlidesToVectorPdfBytesRaw(slides, aspectRatio ?? slideMasterConfig.aspectRatio ?? "16:9");
}

type DemoSlidePresetKey = "slide1" | "slide2" | "slide3" | "newSlide";

export interface WppSlideComment {
  id: string;
  author: string;
  text: string;
  createdAt: string;
}

export interface WppStageLayer {
  layerId: string;
  layerKind: "textbox" | "shape" | "table" | "picture";
  leftPx: number;
  topPx: number;
  widthPx: number;
  heightPx: number;
  origWidthPx?: number;
  origHeightPx?: number;
  textContent?: string;
  richParagraphs?: WppRichParagraph[];
  tableMatrix?: string[][];
  imageUrl?: string;
  fillHex?: string;
  borderHex?: string;
  textColor?: string;
  highlightHex?: string;
  fontFamily?: string;
  fontSizePt?: number;
  isBold?: boolean;
  isItalic?: boolean;
  isUnderline?: boolean;
  isStrikethrough?: boolean;
  hasTextShadow?: boolean;
  scriptMode?: "super" | "sub";
  textAlign?: "left" | "center" | "right";
  justifyMode?: "justify" | "distribute";
  verticalAlign?: "top" | "middle" | "bottom";
  indentLevel?: number;
  lineSpacingRatio?: number;
  textDirection?: "ltr" | "rtl" | "vertical-rl" | "vertical-lr";
  columnCount?: number;
  shapePreset?: WppShapePreset;
  rawOoxmlPreset?: string;
  isConnector?: boolean;
  headEndType?: WppConnectorEndType;
  tailEndType?: WppConnectorEndType;
  rotationDeg?: number;
  flipX?: boolean;
  flipY?: boolean;
  animationType?: "none" | "appear" | "fadeIn" | "flyIn" | "zoomIn";
  animationDurationSec?: number;
  animationDelaySec?: number;
  animationTextMode?: "mixed" | "paragraph" | "word";
  actionTarget?: string;
  objectFileName?: string;
  controlKind?: string;
  brightnessPct?: number;
  contrastPct?: number;
  opacityPct?: number;
  lockAspectRatio?: boolean;
  cropPreset?: string;
  cropInsetsPct?: { left: number; top: number; right: number; bottom: number };
  tableStyleId?: string;
  tableHeaderBand?: boolean;
  tableApplyScope?: string;
  cellPaddingPx?: number;
  mergedCells?: string[];
  rowHeightsPx?: number[];
  colWidthsPx?: number[];
  mediaKind?: "video" | "audio" | "chart";
  mediaPlaying?: boolean;
  mediaStartMode?: "auto" | "click";
  mediaLoop?: boolean;
  mediaHideWhenStopped?: boolean;
  mediaRewind?: boolean;
  mediaVolume?: "high" | "mid" | "low" | "mute";
  mediaTrimRange?: string;
  audioFadeInSec?: number;
  audioFadeOutSec?: number;
  audioPlayAcrossPages?: boolean;
  audioStopAfterSlide?: number;
  isBackgroundMusic?: boolean;
  mediaDataUrl?: string;
  mediaFileName?: string;
  mediaMimeType?: string;
  chartType?: string;
  chartTitle?: string;
  chartCategories?: string[];
  chartSeriesList?: WppChartSeriesEntry[];
  chartStyleIndex?: number;
  chartElements?: string[];
  chartDataSeries?: number[];
  rawChartXml?: string;
  smartArtKind?: "drawing" | "data";
  smartArtNodes?: string[];
  rawSmartArtParts?: WppSmartArtPartsSnapshot;
  groupId?: string;
  parentGroupStack?: string[];
  recolorHex?: string;
  wordArtTypeId?: number;
  demoLayerKey?: "slide1Layer" | "newFreeLayer" | "wordArt";
}

export type WppSlideLayoutType = "title" | "titleAndContent" | "twoColumn" | "titleOnly" | "blank";

export interface WppSlideMasterConfig {
  themeBgColor?: string;
  fontFamily?: string;
  bodyFontSizePt?: number;
  textColor?: string;
  accentColor?: string;
  aspectRatio?: "16:9" | "4:3";
  sldCxEmu?: number;
  sldCyEmu?: number;
  emuPerPxX?: number;
  emuPerPxY?: number;
  customShows?: WppCustomShowItem[];
  showGridlines?: boolean;
  showGuides?: boolean;
  masterLayouts?: string[];
  isMasterProtected?: boolean;
  masterName?: string;
  showHeaderPh?: boolean;
  showDatePh?: boolean;
  showFooterPh?: boolean;
  showSlideNumberPh?: boolean;
  showNotesSlideImagePh?: boolean;
  showNotesBodyPh?: boolean;
  headerText?: string;
  footerText?: string;
  handoutOrientation?: "portrait" | "landscape";
  slidesPerHandoutPage?: number;
  defaultTableStyleId?: string;
}

export interface WppSlideData {
  slideId: string;
  headline: string;
  subtitle: string;
  bullets: string[];
  speakerNotes: string;
  layoutType?: WppSlideLayoutType;
  themeBgColor?: string;
  titleFontFamily?: string;
  titleFontSizePt?: number;
  titleTextColor?: string;
  titleIsBold?: boolean;
  titleIsItalic?: boolean;
  titleTextAlign?: "left" | "center" | "right";
  bodyRichParagraphs?: WppRichParagraph[];
  fontFamily?: string;
  bodyFontSizePt?: number;
  textColor?: string;
  highlightHex?: string;
  textAlign?: "left" | "center" | "right";
  justifyMode?: "justify" | "distribute";
  verticalAlign?: "top" | "middle" | "bottom";
  indentLevel?: number;
  lineSpacingRatio?: number;
  textDirection?: "ltr" | "rtl" | "vertical-rl" | "vertical-lr";
  columnCount?: number;
  listStyleType?: string;
  sectionTitle?: string;
  comments?: WppSlideComment[];
  isBold?: boolean;
  isItalic?: boolean;
  isUnderline?: boolean;
  isStrikethrough?: boolean;
  hasTextShadow?: boolean;
  isHidden?: boolean;
  transitionType?: WppTransitionType;
  transitionDurationSec?: number;
  advanceAfterSec?: number;
  isInkMode?: boolean;
  inkDataUrl?: string;
  stageLayers?: WppStageLayer[];
  embeddedMediaTracks?: EmbeddedMediaTrack[];
  demoSlideKey?: DemoSlidePresetKey;
  demoSlideNumber?: number;
}

const DEFAULT_WPP_BODY_PT = 16;
const TITLE_SCALE_RATIO = 1.65;
const MIN_LAYER_DIM_PX = 48;
const MIN_BLEED_COORD_PX = -480;
const SLIDE_THEME_COLORS = ["#ffffff", "#f0f4ff", "#fff7ed", "#f0fdf4", "#1e293b"];
const PRESENTER_OVERLAY_ID = "wo-wpp-presenter-overlay";

let isSlideTransitionTriggered = false;
let isWppFindOpen = false;
let wppSearchKeyword = "";
let selectedLayerId = "";
let editingLayerId = "";
const selectedLayerIds = new Set<string>();
let draggedSlideSourceIdx: number | null = null;
let focusedTableCell: { row: number; col: number } = { row: 0, col: 0 };
let activeInkColor = "#ef4444";
let isInkEraser = false;
let activeWppViewMode: "normal" | "sorter" = "normal";
let isEditingSlideMaster = false;
let slideMasterConfig: WppSlideMasterConfig = { aspectRatio: "16:9" };
let wppZoomPercent = 100;
let wppTabSessionEpoch = 0;

export function getWppTabSessionEpoch(): number {
  return wppTabSessionEpoch;
}

export function getWppSlideMasterConfig(): Readonly<WppSlideMasterConfig> {
  const shows = getWppCustomShows();
  slideMasterConfig.customShows = shows.length > 0 ? shows.map((item) => ({ ...item, slideIds: [...item.slideIds] })) : undefined;
  return slideMasterConfig;
}

export function setWppSlideMasterConfig(nextCfg?: WppSlideMasterConfig): void {
  slideMasterConfig = nextCfg ? { ...nextCfg, aspectRatio: nextCfg.aspectRatio ?? "16:9" } : { aspectRatio: "16:9" };
  setWppCustomShows(slideMasterConfig.customShows);
}

export function selectWppStageLayers(ids: readonly string[]): void {
  selectedLayerIds.clear();
  for (const id of ids) if (id) selectedLayerIds.add(id);
  selectedLayerId = ids[ids.length - 1] ?? "";
  if (!selectedLayerIds.has(editingLayerId)) editingLayerId = "";
  if (activeRenderedSlideRef) syncSlideTypographyToRibbon(activeRenderedSlideRef);
}

export function getEditingWppLayerId(): string {
  return editingLayerId;
}

export function enterWppLayerTextEditing(layerId: string): boolean {
  if (!layerId || isWppSlideEditingLocked()) return false;
  if (!selectedLayerIds.has(layerId)) {
    selectedLayerIds.clear();
    selectedLayerIds.add(layerId);
    selectedLayerId = layerId;
  }
  editingLayerId = layerId;
  wppStageRebuildHook?.();
  if (typeof document !== "undefined") {
    const editableEl = document.querySelector<HTMLElement>(`.wpp-free-layer[data-layer-id="${layerId}"] [data-wpp-free-editable="1"]`);
    editableEl?.focus();
  }
  return true;
}

export function getSelectedWppLayerIds(): string[] {
  if (selectedLayerIds.size > 0) return Array.from(selectedLayerIds);
  return selectedLayerId ? [selectedLayerId] : [];
}

export function reorderSlideInDeck(slides: WppSlideData[], fromIdx: number, toIdx: number, activeIdx: number): number {
  if (isWppSlideEditingLocked()) {
    showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
    return activeIdx;
  }
  if (fromIdx < 0 || fromIdx >= slides.length || toIdx < 0 || toIdx >= slides.length || fromIdx === toIdx) return activeIdx;
  const [moved] = slides.splice(fromIdx, 1);
  slides.splice(toIdx, 0, moved);
  if (activeIdx === fromIdx) return toIdx;
  if (fromIdx < activeIdx && toIdx >= activeIdx) return activeIdx - 1;
  if (fromIdx > activeIdx && toIdx <= activeIdx) return activeIdx + 1;
  return activeIdx;
}
let copiedSlideSnapshot: WppSlideData | null = null;
let copiedLayersSnapshot: WppStageLayer[] = [];
let nextWppCloneSeq = 1;
let wppContextListener: ((tabIds: string[], shouldRaise: boolean) => void) | undefined;
let wppMutationListener: (() => void) | undefined;
let wppBeforeMutateListener: (() => void) | undefined;
let wppStageRebuildHook: (() => void) | undefined;

function scheduleFocusWppFindInput(delayMs: number): void {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  window.setTimeout(() => {
    if (typeof document !== "undefined") document.getElementById("wo-wpp-find-input")?.focus();
  }, delayMs);
}

export function openWppFindBarAndFocus(): void {
  isWppFindOpen = true;
  wppStageRebuildHook?.();
  scheduleFocusWppFindInput(0);
}

export function getWppViewMode(): "normal" | "sorter" {
  return activeWppViewMode;
}

export function setWppViewMode(mode: "normal" | "sorter"): void {
  activeWppViewMode = mode;
}

export function getWppZoomPercent(): number {
  return wppZoomPercent;
}

export function setWppZoomPercent(nextPct: number): number {
  wppZoomPercent = Math.max(25, Math.min(400, Math.round(nextPct)));
  wppStageRebuildHook?.();
  return wppZoomPercent;
}

export function getFocusedWppTableCell(): Readonly<{ row: number; col: number }> {
  return focusedTableCell;
}

export function setFocusedWppTableCell(row: number, col: number): void {
  focusedTableCell = { row: Math.max(0, row), col: Math.max(0, col) };
}

export function restoreWppTabUiState(viewMode?: "normal" | "sorter", zoomPct?: number, masterJson?: string): void {
  wppTabSessionEpoch += 1;
  selectedLayerId = "";
  editingLayerId = "";
  selectedLayerIds.clear();
  focusedTableCell = { row: 0, col: 0 };
  isEditingSlideMaster = false;
  isWppFindOpen = false;
  wppSearchKeyword = "";
  isInkEraser = false;
  activeInkColor = "#ef4444";
  activeWppViewMode = viewMode ?? "normal";
  wppZoomPercent = zoomPct ?? 100;
  resetWppDeepRuntimeState();
  if (masterJson) {
    try {
      setWppSlideMasterConfig(JSON.parse(masterJson) as WppSlideMasterConfig);
    } catch (mErr: unknown) {
      if (mErr instanceof Error && mErr.message.length >= 0) setWppSlideMasterConfig();
    }
  } else {
    setWppSlideMasterConfig();
  }
}

function createFirstDemoSlide(): WppSlideData {
  return {
    slideId: "slide-1",
    demoSlideKey: "slide1",
    headline: t("wpp.demo.slide1Headline"),
    subtitle: t("wpp.demo.slide1Subtitle"),
    bullets: [t("wpp.demo.slide1Bullet1"), t("wpp.demo.slide1Bullet2")],
    speakerNotes: t("wpp.demo.slide1Notes"),
    stageLayers: [
      {
        layerId: "layer-init-1",
        layerKind: "shape",
        leftPx: 42,
        topPx: 388,
        widthPx: 360,
        heightPx: 66,
        textContent: t("wpp.demo.slide1LayerText"),
        demoLayerKey: "slide1Layer",
        fillHex: "#eff6ff",
        borderHex: "#3662ec"
      }
    ]
  };
}

export function createInitialWppSlides(): WppSlideData[] {
  return [
    createFirstDemoSlide(),
    {
      slideId: "slide-2",
      demoSlideKey: "slide2",
      headline: t("wpp.demo.slide2Headline"),
      subtitle: t("wpp.demo.slide2Subtitle"),
      bullets: [t("wpp.demo.slide2Bullet1"), t("wpp.demo.slide2Bullet2")],
      speakerNotes: t("wpp.demo.slide2Notes")
    },
    {
      slideId: "slide-3",
      demoSlideKey: "slide3",
      headline: t("wpp.demo.slide3Headline"),
      subtitle: t("wpp.demo.slide3Subtitle"),
      bullets: [t("wpp.demo.slide3Bullet1"), t("wpp.demo.slide3Bullet2")],
      speakerNotes: t("wpp.demo.slide3Notes")
    }
  ];
}

function refreshDemoLayerLocale(layer: WppStageLayer): void {
  if (layer.demoLayerKey === "slide1Layer") {
    layer.textContent = t("wpp.demo.slide1LayerText");
  } else if (layer.demoLayerKey === "newFreeLayer") {
    layer.textContent = t("wpp.layer.newFreeLayerText");
  } else if (layer.demoLayerKey === "wordArt" && layer.wordArtTypeId !== undefined) {
    layer.textContent = t("wpp.layer.wordArtDefaultText", { id: layer.wordArtTypeId });
  }
}

function refreshDemoSlideLocale(slide: WppSlideData): void {
  for (const layerItem of slide.stageLayers ?? []) {
    refreshDemoLayerLocale(layerItem);
  }
  if (slide.demoSlideKey === "slide1") {
    slide.headline = t("wpp.demo.slide1Headline");
    slide.subtitle = t("wpp.demo.slide1Subtitle");
    slide.bullets = [t("wpp.demo.slide1Bullet1"), t("wpp.demo.slide1Bullet2")];
    slide.speakerNotes = t("wpp.demo.slide1Notes");
  } else if (slide.demoSlideKey === "slide2") {
    slide.headline = t("wpp.demo.slide2Headline");
    slide.subtitle = t("wpp.demo.slide2Subtitle");
    slide.bullets = [t("wpp.demo.slide2Bullet1"), t("wpp.demo.slide2Bullet2")];
    slide.speakerNotes = t("wpp.demo.slide2Notes");
  } else if (slide.demoSlideKey === "slide3") {
    slide.headline = t("wpp.demo.slide3Headline");
    slide.subtitle = t("wpp.demo.slide3Subtitle");
    slide.bullets = [t("wpp.demo.slide3Bullet1"), t("wpp.demo.slide3Bullet2")];
    slide.speakerNotes = t("wpp.demo.slide3Notes");
  } else if (slide.demoSlideKey === "newSlide" && slide.demoSlideNumber !== undefined) {
    const idxParam = { index: slide.demoSlideNumber };
    slide.headline = t("wpp.deck.newSlideHeadline", idxParam);
    slide.subtitle = t("wpp.deck.newSlideSubtitle");
    slide.bullets = [t("wpp.deck.newSlideBullet1"), t("wpp.deck.newSlideBullet2")];
    slide.speakerNotes = t("wpp.deck.newSlideNotes", idxParam);
  }
}

let activeRenderedSlideRef: WppSlideData | undefined;

function syncSlideTypographyToRibbon(slide: WppSlideData | undefined): void {
  if (!slide || typeof document === "undefined" || typeof document.querySelectorAll !== "function") return;
  const activeLayer = selectedLayerId
    ? (slide.stageLayers ?? []).find((ly) => ly.layerId === selectedLayerId && ly.layerKind !== "picture")
    : undefined;
  const defaultLayerPt = activeLayer?.layerKind === "table" ? 11 : 12;
  const ptVal = activeLayer
    ? (activeLayer.fontSizePt ?? defaultLayerPt)
    : (slide.bodyFontSizePt ?? slideMasterConfig.bodyFontSizePt ?? DEFAULT_WPP_BODY_PT);
  const resolvedFont = activeLayer?.fontFamily ?? slide.fontFamily ?? slideMasterConfig.fontFamily ?? t("wpp.typography.defaultFont");
  const resolvedBold = activeLayer ? (activeLayer.isBold ?? (activeLayer.layerKind !== "table")) : Boolean(slide.isBold);
  syncRibbonTypographyState({
    fontFamily: resolvedFont,
    fontSizeDisplay: formatFontSizePtDisplay(ptVal),
    isBold: Boolean(resolvedBold),
    isItalic: Boolean(activeLayer ? activeLayer.isItalic : slide.isItalic),
    isUnderline: Boolean(activeLayer ? activeLayer.isUnderline : slide.isUnderline)
  });
}

export function syncWppTypographyToRibbon(slides: readonly WppSlideData[], activeIdx: number): void {
  const targetSlide = slides[activeIdx] ?? slides[0];
  syncSlideTypographyToRibbon(targetSlide);
}

function hasSlideKeywordMatch(slide: WppSlideData, keyword: string): boolean {
  if (!keyword) return false;
  const lowerNeedle = keyword.toLowerCase();
  const layerTexts: string[] = [];
  for (const ly of slide.stageLayers ?? []) {
    if (ly.textContent) layerTexts.push(ly.textContent);
    if (ly.richParagraphs) layerTexts.push(flattenRichParagraphsToPlainText(ly.richParagraphs));
    for (const rowCells of ly.tableMatrix ?? []) {
      for (const cellVal of rowCells) {
        if (cellVal) layerTexts.push(cellVal);
      }
    }
  }
  const fullText = [slide.headline, slide.subtitle, ...slide.bullets, slide.speakerNotes, ...layerTexts]
    .join(" ")
    .toLowerCase();
  return fullText.includes(lowerNeedle);
}

function resolveWppContextualTabsForLayer(layer: WppStageLayer | undefined): string[] {
  if (!layer) return [];
  if (layer.layerKind === "table") return ["CT_TableTool", "CT_DesignTable"];
  if (layer.layerKind === "picture") return ["CT_PictureTool"];
  return ["CT_DrawingTool", "CT_TextTool"];
}

export function isWppSlideEditingLocked(): boolean {
  if (isActiveEditorReadOnly()) return true;
  const roleMode = getActiveEditorGranularRole();
  return roleMode === "strict_readonly" || roleMode === "comment_only" || roleMode === "custom_filter_only";
}

function getEffectiveWppStageZoomScale(): number {
  return Math.max(0.25, wppZoomPercent / 100);
}

function applySnappedLayerDragOffset(
  layerDom: HTMLElement,
  origins: ReadonlyArray<{ ly: WppStageLayer; origX: number; origY: number }>,
  allLayers: readonly WppStageLayer[],
  rawDx: number,
  rawDy: number
): void {
  const zoomScale = getEffectiveWppStageZoomScale();
  const baseDx = Math.round(rawDx / zoomScale);
  const baseDy = Math.round(rawDy / zoomScale);
  const stageW = slideMasterConfig.aspectRatio === "4:3" ? 720 : 960;
  const movingIds = new Set(origins.map((item) => item.ly.layerId));
  const snap = computeSmartAlignSnapForLayer(
    { leftPx: origins[0].origX + baseDx, topPx: origins[0].origY + baseDy, widthPx: origins[0].ly.widthPx, heightPx: origins[0].ly.heightPx },
    allLayers.filter((ly) => !movingIds.has(ly.layerId)),
    stageW,
    540
  );
  const stageDx = baseDx + snap.snapDx;
  const stageDy = baseDy + snap.snapDy;
  renderWppSmartGuidesOverlay(layerDom.parentElement, snap.guideX, snap.guideY);
  for (const item of origins) {
    item.ly.leftPx = Math.max(MIN_BLEED_COORD_PX, item.origX + stageDx);
    item.ly.topPx = Math.max(MIN_BLEED_COORD_PX, item.origY + stageDy);
    const dom = layerDom.parentElement?.querySelector<HTMLElement>(`[data-layer-id="${item.ly.layerId}"]`);
    if (dom) { dom.style.left = `${item.ly.leftPx}px`; dom.style.top = `${item.ly.topPx}px`; }
  }
}

function bindLayerMoveDrag(
  layerDom: HTMLElement,
  layerModel: WppStageLayer,
  allLayers: WppStageLayer[],
  onSelectLayer: (shiftKey: boolean) => void
): void {
  layerDom.addEventListener("mousedown", (downEv) => {
    const targetEl = downEv.target as HTMLElement | null;
    if (targetEl?.closest?.(".writer-obj-grip")) return;
    downEv.stopPropagation();
    onSelectLayer(downEv.shiftKey);
    if (isWppSlideEditingLocked()) return;
    const [startX, startY] = [downEv.clientX, downEv.clientY];
    const peerGroup = layerModel.groupId ? allLayers.filter((ly) => ly.groupId === layerModel.groupId) : [layerModel];
    const movingSet = selectedLayerIds.has(layerModel.layerId) && selectedLayerIds.size > 1
      ? allLayers.filter((ly) => selectedLayerIds.has(ly.layerId) || (layerModel.groupId && ly.groupId === layerModel.groupId))
      : peerGroup;
    const origins = movingSet.map((ly) => ({ ly, origX: ly.leftPx, origY: ly.topPx }));
    let hasMoved = false;
    const onMove = (moveEv: MouseEvent): void => {
      if (isWppSlideEditingLocked()) return;
      const [rawDx, rawDy] = [moveEv.clientX - startX, moveEv.clientY - startY];
      if (!hasMoved && Math.abs(rawDx) < 1 && Math.abs(rawDy) < 1) return;
      if (!hasMoved) { hasMoved = true; wppBeforeMutateListener?.(); }
      applySnappedLayerDragOffset(layerDom, origins, allLayers, rawDx, rawDy);
    };
    const onUp = (): void => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      renderWppSmartGuidesOverlay(layerDom.parentElement, null, null);
      if (hasMoved) wppMutationListener?.();
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  });
}

function bindLayerResizeGrip(
  layerDom: HTMLElement,
  gripDom: HTMLElement,
  layerModel: WppStageLayer,
  allLayers: readonly WppStageLayer[],
  dir: WppResizeGripDir = "se"
): void {
  bindInverseTransformResizeGrip({
    layerDom,
    gripDom,
    layerModel,
    peerLayers: allLayers,
    minDimPx: MIN_LAYER_DIM_PX,
    dir,
    isLocked: () => isWppSlideEditingLocked(),
    getZoomScale: () => getEffectiveWppStageZoomScale(),
    onBeforeMutate: () => wppBeforeMutateListener?.(),
    onMutate: () => wppMutationListener?.()
  });
}

function appendWppEightDirectionResizeGrips(
  box: HTMLElement,
  layer: WppStageLayer,
  allLayers: readonly WppStageLayer[],
  isLocked: boolean
): void {
  const gripSpecs: ReadonlyArray<readonly [WppResizeGripDir, string, string]> = [
    ["se", "grip-se", ""],
    ["nw", "grip-nw", "left:-4px;top:-4px;right:auto;bottom:auto;cursor:nwse-resize;"],
    ["ne", "grip-ne", "right:-4px;top:-4px;bottom:auto;cursor:nesw-resize;"],
    ["sw", "grip-sw", "left:-4px;bottom:-4px;right:auto;cursor:nesw-resize;"],
    ["n", "grip-n", "left:calc(50% - 4px);top:-4px;right:auto;bottom:auto;cursor:ns-resize;"],
    ["s", "grip-s", "left:calc(50% - 4px);bottom:-4px;right:auto;cursor:ns-resize;"],
    ["w", "grip-w", "left:-4px;top:calc(50% - 4px);right:auto;bottom:auto;cursor:ew-resize;"],
    ["e", "grip-e", "right:-4px;top:calc(50% - 4px);bottom:auto;cursor:ew-resize;"]
  ];
  for (const [dir, cls, posCss] of gripSpecs) {
    const grip = document.createElement("div");
    grip.className = `writer-obj-grip ${cls}`;
    if (posCss) grip.style.cssText = posCss;
    if (isLocked) grip.style.display = "none";
    bindLayerResizeGrip(box, grip, layer, allLayers, dir);
    box.appendChild(grip);
  }
}

function resolveCssAlignPair(
  textAlign?: "left" | "center" | "right",
  justifyMode?: "justify" | "distribute"
): string {
  if (justifyMode === "distribute") return "text-align:justify;text-align-last:justify;";
  if (justifyMode === "justify") return "text-align:justify;";
  return `text-align:${textAlign ?? "left"};`;
}

function applyTextDirectionOntoElement(el: HTMLElement, textDir?: WppStageLayer["textDirection"]): void {
  if (!textDir) return;
  if (textDir === "rtl" || textDir === "ltr") {
    el.dir = textDir;
    el.setAttribute("dir", textDir);
  } else {
    el.style.writingMode = textDir;
  }
}

function createEditableSlideTableCell(
  layer: WppStageLayer,
  cellVal: string,
  rIdx: number,
  cIdx: number,
  bdrColor: string
): HTMLTableCellElement {
  const cellEl = document.createElement(rIdx === 0 ? "th" : "td");
  const locked = isWppSlideEditingLocked();
  cellEl.contentEditable = locked ? "false" : "true";
  const bgCss = layer.fillHex ? layer.fillHex : rIdx === 0 ? "#e2e8f0" : "transparent";
  const padPx = layer.cellPaddingPx ?? 4;
  const vAlign = layer.verticalAlign ?? "middle";
  const fWeight = layer.isBold ? "700" : "";
  cellEl.style.cssText = `border:1px solid ${bdrColor};background:${bgCss};padding:${padPx}px;vertical-align:${vAlign};outline:none;cursor:${locked ? "default" : "text"};${fWeight ? `font-weight:${fWeight};` : ""}`;
  cellEl.textContent = cellVal;
  cellEl.addEventListener("mousedown", (ev) => {
    ev.stopPropagation();
    focusedTableCell = { row: rIdx, col: cIdx };
    if (selectedLayerId !== layer.layerId || selectedLayerIds.size > 1) {
      selectWppStageLayers([layer.layerId]);
      cellEl.closest(".wpp-slide-canvas")?.querySelectorAll<HTMLElement>(".wpp-free-layer").forEach((boxEl) => {
        boxEl.classList.toggle("selected", boxEl.dataset.layerId === layer.layerId);
      });
      wppContextListener?.(["CT_TableTool", "CT_DesignTable"], false);
    }
  });
  cellEl.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopPropagation();
      cellEl.blur();
      cellEl.closest<HTMLElement>(".wpp-viewport")?.focus({ preventScroll: true });
    }
  });
  cellEl.addEventListener("dblclick", (ev) => {
    if (isWppSlideEditingLocked()) { ev.preventDefault(); ev.stopPropagation(); }
  });
  cellEl.addEventListener("focus", () => { if (!isWppSlideEditingLocked()) wppBeforeMutateListener?.(); });
  cellEl.addEventListener("input", () => {
    if (isWppSlideEditingLocked()) { cellEl.textContent = layer.tableMatrix?.[rIdx]?.[cIdx] ?? cellVal; return; }
    if (layer.tableMatrix?.[rIdx]) layer.tableMatrix[rIdx][cIdx] = cellEl.textContent ?? "";
    wppMutationListener?.();
  });
  return cellEl;
}

function appendCustomTableColGroup(tbl: HTMLTableElement, layer: WppStageLayer, cols: number): void {
  const colSizes = resolveWppTableAxisSizes(layer.widthPx, cols, layer.colWidthsPx, 1);
  const colgroup = document.createElement("colgroup");
  for (const colW of colSizes) {
    const colEl = document.createElement("col");
    colEl.style.width = `${Math.round(colW)}px`;
    colgroup.appendChild(colEl);
  }
  tbl.appendChild(colgroup);
}

function buildEditableSlideTableDom(layer: WppStageLayer): HTMLTableElement {
  layer.tableMatrix = layer.tableMatrix ?? [
    [t("wpp.layer.tableColModule"), t("wpp.layer.tableColStatus")],
    [t("wpp.layer.tableSampleName"), "100%"]
  ];
  const rows = layer.tableMatrix.length;
  const cols = Math.max(1, layer.tableMatrix[0]?.length ?? 1);
  const tbl = document.createElement("table");
  const fSize = layer.fontSizePt ?? 11;
  const bdrColor = layer.borderHex ?? "#94a3b8";
  const alignCss = resolveCssAlignPair(layer.textAlign, layer.justifyMode);
  const lineCss = layer.lineSpacingRatio ? `line-height:${layer.lineSpacingRatio};` : "";
  const hasCustomCols = Boolean(layer.colWidthsPx && layer.colWidthsPx.some((val) => val > 0));
  const tblFontCss = layer.fontFamily ? `font-family:"${layer.fontFamily}",sans-serif;` : "";
  const tblDecors = [layer.isUnderline ? "underline" : "", layer.isStrikethrough ? "line-through" : ""].filter(Boolean);
  const tblDecorVal = tblDecors.length > 0 ? tblDecors.join(" ") : "none";
  tbl.style.cssText = `width:100%;height:100%;border-collapse:collapse;${hasCustomCols ? "table-layout:fixed;" : ""}${tblFontCss}font-size:${fSize}pt;font-style:${layer.isItalic ? "italic" : "normal"};text-decoration:${tblDecorVal};${alignCss}${lineCss}${layer.textColor ? `color:${layer.textColor};` : ""}`;
  applyTextDirectionOntoElement(tbl, layer.textDirection);
  if (hasCustomCols) appendCustomTableColGroup(tbl, layer, cols);
  const mergeGrid = resolveWppTableMergeGrid(rows, cols, layer.mergedCells);
  layer.tableMatrix.forEach((rowCells, rIdx) => {
    const tr = document.createElement("tr");
    const customRowH = layer.rowHeightsPx?.[rIdx];
    if (customRowH !== undefined && Number.isFinite(customRowH) && customRowH > 0) tr.style.height = `${Math.round(customRowH)}px`;
    rowCells.forEach((cellVal, cIdx) => {
      const meta = mergeGrid[rIdx]?.[cIdx];
      if (meta && !meta.isAnchor) return;
      const cellEl = createEditableSlideTableCell(layer, cellVal, rIdx, cIdx, bdrColor);
      if (meta && meta.rowSpan > 1) cellEl.rowSpan = meta.rowSpan;
      if (meta && meta.colSpan > 1) cellEl.colSpan = meta.colSpan;
      tr.appendChild(cellEl);
    });
    tbl.appendChild(tr);
  });
  return tbl;
}

function buildEditableFreeTextCss(layer: WppStageLayer): string {
  const pt = layer.fontSizePt ?? 12;
  const wt = layer.isBold === false ? "400" : "600";
  const fs = layer.isItalic ? "italic" : "normal";
  const decors = [layer.isUnderline ? "underline" : "", layer.isStrikethrough ? "line-through" : ""].filter(Boolean);
  const td = decors.length > 0 ? decors.join(" ") : "none";
  const alignCss = resolveCssAlignPair(layer.textAlign, layer.justifyMode);
  const col = layer.textColor ?? slideMasterConfig.textColor ?? "#1e3a8a";
  const lhCss = layer.lineSpacingRatio ? `line-height:${layer.lineSpacingRatio};` : "";
  const bgCss = layer.highlightHex ? `background:${layer.highlightHex};` : "";
  const shCss = layer.hasTextShadow ? "text-shadow:1px 2px 3px rgba(0,0,0,0.25);" : "";
  const effFont = layer.fontFamily ?? slideMasterConfig.fontFamily;
  const ffCss = effFont ? `font-family:"${effFont}",sans-serif;` : "";
  const colCntCss = layer.columnCount && layer.columnCount > 1 ? `columns:${layer.columnCount};column-gap:16px;` : "";
  return `${ffCss}font-size:${pt}pt;font-weight:${wt};font-style:${fs};text-decoration:${td};${alignCss}color:${col};${lhCss}${bgCss}${shCss}${colCntCss}outline:none;cursor:text;`;
}

function appendLazyStagePictureNodes(box: HTMLElement, layer: WppStageLayer): void {
  const img = document.createElement("img");
  img.src = layer.imageUrl ?? "";
  img.loading = "lazy";
  img.decoding = "async";
  img.setAttribute("loading", "lazy");
  img.setAttribute("decoding", "async");
  const crop = layer.cropInsetsPct;
  const hasCrop = Boolean(crop && (crop.left !== 0 || crop.right !== 0 || crop.top !== 0 || crop.bottom !== 0));
  if (hasCrop && crop) {
    const visW = Math.max(0.02, 1 - (crop.left + crop.right) / 100);
    const visH = Math.max(0.02, 1 - (crop.top + crop.bottom) / 100);
    const wrap = document.createElement("div");
    wrap.dataset.wppCropWrap = "1";
    wrap.style.cssText = "position:relative;width:100%;height:100%;overflow:hidden;pointer-events:none;border-radius:inherit;";
    img.style.cssText = `position:absolute;width:${(100 / visW).toFixed(3)}%;height:${(100 / visH).toFixed(3)}%;left:${(-crop.left / visW).toFixed(3)}%;top:${(-crop.top / visH).toFixed(3)}%;max-width:none;max-height:none;object-fit:fill;pointer-events:none;`;
    wrap.appendChild(img);
    box.appendChild(wrap);
  } else {
    img.style.cssText = "width:100%;height:100%;object-fit:contain;pointer-events:none;";
    box.appendChild(img);
  }
  if (layer.recolorHex) {
    const tint = document.createElement("div");
    tint.style.cssText = `position:absolute;inset:0;background:${layer.recolorHex};opacity:0.36;mix-blend-mode:color;pointer-events:none;border-radius:inherit;`;
    box.appendChild(tint);
  }
}

function shouldPersistExtractedRichParas(
  prevParas: readonly WppRichParagraph[] | undefined,
  extracted: readonly WppRichParagraph[]
): boolean {
  if (prevParas && prevParas.length > 0) return true;
  if (extracted.length > 1) return true;
  return extracted.some(
    (para) =>
      para.bulletMode !== undefined ||
      para.runs.some(
        (run) =>
          Boolean(run.fontFamily) ||
          run.fontSizePt !== undefined ||
          Boolean(run.textColor) ||
          Boolean(run.highlightHex) ||
          run.isBold !== undefined ||
          run.isItalic !== undefined ||
          run.isUnderline !== undefined ||
          run.isStrikethrough !== undefined ||
          Boolean(run.hyperlinkUrl)
      )
  );
}

function populateStageLayerContent(box: HTMLElement, layer: WppStageLayer, isPresenterMode = false): void {
  if (layer.layerKind === "picture" && layer.imageUrl) {
    appendLazyStagePictureNodes(box, layer);
    return;
  }
  if (layer.layerKind === "table") {
    box.appendChild(buildEditableSlideTableDom(layer));
    return;
  }
  if (layer.mediaKind === "chart") {
    box.appendChild(buildStageChartVisualPreviewElement(layer));
  } else if (isExtendedSvgShapePreset(layer.shapePreset, layer.isConnector)) {
    box.appendChild(buildWppExtendedShapeSvgElement(layer));
  }
  const editable = document.createElement("div");
  const isActivelyEditing = !isPresenterMode && !isWppSlideEditingLocked() && editingLayerId === layer.layerId;
  editable.dataset.wppFreeEditable = "1";
  editable.contentEditable = isActivelyEditing ? "true" : "false";
  const ptrCss = `${isActivelyEditing ? "cursor:text;user-select:text;" : "cursor:inherit;user-select:none;"}position:relative;z-index:1;`;
  if (layer.wordArtTypeId) {
    const presets = getLoadedWordArtPresets();
    const matched = presets.find((item) => item.typeId === layer.wordArtTypeId) ?? presets[0];
    editable.style.cssText = `font-size:24pt;outline:none;${ptrCss}${computeWordArtInlineCss(matched)}`;
  } else {
    editable.style.cssText = `${buildEditableFreeTextCss(layer)}${ptrCss}`;
  }
  applyTextDirectionOntoElement(editable, layer.textDirection);
  const effRich = resolveEffectiveRichParagraphsForText(layer.richParagraphs, layer.textContent);
  if (effRich && effRich.length > 0) {
    populateDomWithRichParagraphs(editable, effRich);
  } else if (isActivelyEditing || (layer.textContent ?? "").includes("\n")) {
    const plainLines = (layer.textContent ?? "").replace(/\r\n/g, "\n").split("\n");
    populateDomWithRichParagraphs(editable, plainLines.map((lineStr) => ({ runs: [{ text: lineStr }] })));
  } else {
    editable.textContent = layer.textContent ?? "";
  }
  bindEditableFreeLayerInputEvents(editable, layer);
  box.appendChild(editable);
}

function bindEditableFreeLayerInputEvents(editable: HTMLElement, layer: WppStageLayer): void {
  editable.addEventListener("mousedown", (ev) => { if (editingLayerId === layer.layerId) ev.stopPropagation(); });
  editable.addEventListener("focus", () => { if (!isWppSlideEditingLocked()) wppBeforeMutateListener?.(); });
  editable.addEventListener("input", () => {
    if (isWppSlideEditingLocked()) {
      const prevRich = resolveEffectiveRichParagraphsForText(layer.richParagraphs, layer.textContent);
      if (prevRich && prevRich.length > 0) populateDomWithRichParagraphs(editable, prevRich);
      else editable.textContent = layer.textContent ?? "";
      return;
    }
    layer.demoLayerKey = undefined;
    const extractedParas = extractRichParagraphsFromEditableDom(editable, layer.richParagraphs);
    layer.textContent = flattenRichParagraphsToPlainText(extractedParas);
    if (shouldPersistExtractedRichParas(layer.richParagraphs, extractedParas)) {
      layer.richParagraphs = extractedParas;
    }
    wppMutationListener?.();
  });
}

function applyStageLayerBoxStylesAndMeta(box: HTMLElement, layer: WppStageLayer, isPresenterMode: boolean): void {
  if (layer.groupId) box.dataset.groupId = layer.groupId;
  if (layer.actionTarget) box.dataset.wppAction = layer.actionTarget;
  if (layer.shapePreset) box.dataset.wppShapePreset = layer.shapePreset;
  if (layer.isConnector) box.dataset.wppConnector = "1";
  if (layer.animationType && layer.animationType !== "none") {
    box.dataset.wppAnim = layer.animationType;
    box.dataset.wppAnimDur = String(layer.animationDurationSec ?? 0.6);
    if (layer.animationDelaySec) box.dataset.wppAnimDelay = String(layer.animationDelaySec);
    const trig = (layer as { animationTrigger?: string }).animationTrigger;
    if (trig) box.dataset.wppAnimTrigger = trig;
  }
  const usesSvg = layer.layerKind === "shape" && isExtendedSvgShapePreset(layer.shapePreset, layer.isConnector);
  const radius = usesSvg ? "0" : layer.shapePreset === "oval" ? "50%" : layer.shapePreset === "roundRect" ? "18px" : "6px";
  const tfValue = buildStageLayerTransformCssValue(layer);
  const tfCss = tfValue ? `transform:${tfValue};` : "";
  const padLeft = 10 + (layer.indentLevel ?? 0) * 18;
  const paddingCss = layer.layerKind === "picture" || layer.isConnector ? "0" : `8px 10px 8px ${padLeft}px`;
  const borderCss = usesSvg
    ? "none"
    : layer.layerKind === "picture"
      ? (layer.borderHex ? `1.5px solid ${layer.borderHex}` : "none")
      : `1.5px solid ${layer.borderHex ?? "#3662ec"}`;
  const bgVal = usesSvg ? "transparent" : (layer.fillHex ?? "transparent");
  const cursorCss = isPresenterMode ? (layer.actionTarget ? "pointer" : "default") : "move";
  const bPct = layer.brightnessPct ?? 100;
  const cPct = layer.contrastPct ?? 100;
  const filterStr = bPct !== 100 || cPct !== 100 ? `brightness(${bPct}%) contrast(${cPct}%)` : "";
  const opStr = layer.opacityPct !== undefined && layer.opacityPct !== 100 ? String(layer.opacityPct / 100) : "";
  box.style.cssText = `position:absolute;left:${layer.leftPx}px;top:${layer.topPx}px;width:${layer.widthPx}px;height:${layer.heightPx}px;background:${bgVal};border:${borderCss};border-radius:${radius};padding:${paddingCss};cursor:${cursorCss};box-sizing:border-box;${tfCss}${filterStr ? `filter:${filterStr};` : ""}${opStr ? `opacity:${opStr};` : ""}`;
  if (filterStr) box.style.filter = filterStr;
  if (opStr) box.style.opacity = opStr;
  applyTextDirectionOntoElement(box, layer.textDirection);
}

function handleStageFreeLayerSelect(layer: WppStageLayer, isShift: boolean, onRefreshSelection: () => void): void {
  if (isShift) {
    if (selectedLayerIds.has(layer.layerId)) selectedLayerIds.delete(layer.layerId);
    else selectedLayerIds.add(layer.layerId);
    if (selectedLayerId && !selectedLayerIds.has(selectedLayerId)) selectedLayerIds.add(selectedLayerId);
    selectedLayerId = layer.layerId;
    onRefreshSelection();
  } else if (selectedLayerId !== layer.layerId || selectedLayerIds.size > 1) {
    selectWppStageLayers([layer.layerId]);
    wppContextListener?.(resolveWppContextualTabsForLayer(layer), false);
    onRefreshSelection();
  }
}

function bindFreeLayerDoubleClickEdit(box: HTMLElement, layer: WppStageLayer): void {
  box.addEventListener("dblclick", (ev) => {
    if (isWppSlideEditingLocked()) {
      ev.preventDefault();
      ev.stopPropagation();
      box.querySelectorAll<HTMLElement>("[contenteditable]").forEach((el) => { el.contentEditable = "false"; });
      showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
      return;
    }
    if (layer.layerKind === "shape" || layer.layerKind === "textbox") {
      ev.stopPropagation();
      editingLayerId = layer.layerId;
      const editableEl = box.querySelector<HTMLElement>('[data-wpp-free-editable="1"]');
      if (editableEl) {
        if (editableEl.children.length === 0) {
          const effRich = resolveEffectiveRichParagraphsForText(layer.richParagraphs, layer.textContent);
          const initParas = effRich && effRich.length > 0
            ? effRich
            : (layer.textContent ?? "").replace(/\r\n/g, "\n").split("\n").map((lineStr) => ({ runs: [{ text: lineStr }] }));
          populateDomWithRichParagraphs(editableEl, initParas);
        }
        editableEl.contentEditable = "true";
        editableEl.style.cursor = "text";
        editableEl.style.userSelect = "text";
        editableEl.focus();
      }
    }
  });
}

function createStageFreeLayerElement(
  layer: WppStageLayer,
  allLayers: WppStageLayer[],
  onRefreshSelection: () => void,
  isPresenterMode = false
): HTMLElement {
  const isSelected = !isPresenterMode && (layer.layerId === selectedLayerId || selectedLayerIds.has(layer.layerId));
  const box = document.createElement("div");
  box.className = isSelected ? "wpp-free-layer selected" : "wpp-free-layer";
  box.dataset.layerId = layer.layerId;
  applyStageLayerBoxStylesAndMeta(box, layer, isPresenterMode);
  populateStageLayerContent(box, layer, isPresenterMode);
  if (isPresenterMode) {
    box.querySelectorAll<HTMLElement>("[contenteditable]").forEach((el) => { el.contentEditable = "false"; });
    return box;
  }
  const isLocked = isWppSlideEditingLocked();
  if (isLocked) {
    box.style.cursor = "default";
    box.querySelectorAll<HTMLElement>("[contenteditable]").forEach((el) => { el.contentEditable = "false"; });
  }
  const rotateGrip = createAndBindLayerRotateGrip({
    layerDom: box,
    layerModel: layer,
    peerLayers: allLayers,
    isLocked: () => isWppSlideEditingLocked(),
    getZoomScale: () => getEffectiveWppStageZoomScale(),
    onBeforeMutate: () => wppBeforeMutateListener?.(),
    onMutate: () => wppMutationListener?.()
  });
  appendWppEightDirectionResizeGrips(box, layer, allLayers, isLocked);
  box.appendChild(rotateGrip);
  bindLayerMoveDrag(box, layer, allLayers, (isShift) => handleStageFreeLayerSelect(layer, isShift, onRefreshSelection));
  bindFreeLayerDoubleClickEdit(box, layer);
  return box;
}

function bindSlideDragReorderEvents(
  itemEl: HTMLElement,
  slides: WppSlideData[],
  idx: number,
  activeSlideIndex: number,
  onSelectSlide: (nextIdx: number) => void
): void {
  itemEl.draggable = !isWppSlideEditingLocked();
  itemEl.addEventListener("dragstart", (ev) => {
    if (isWppSlideEditingLocked()) {
      ev.preventDefault();
      return;
    }
    draggedSlideSourceIdx = idx;
    ev.dataTransfer?.setData("text/plain", String(idx));
  });
  itemEl.addEventListener("dragover", (ev) => {
    if (isWppSlideEditingLocked()) return;
    ev.preventDefault();
  });
  itemEl.addEventListener("drop", (ev) => {
    ev.preventDefault();
    if (isWppSlideEditingLocked()) {
      draggedSlideSourceIdx = null;
      return;
    }
    const fromIdx = draggedSlideSourceIdx ?? Number.parseInt(ev.dataTransfer?.getData("text/plain") ?? "-1", 10);
    draggedSlideSourceIdx = null;
    if (fromIdx >= 0 && fromIdx !== idx) {
      wppBeforeMutateListener?.();
      const nextActive = reorderSlideInDeck(slides, fromIdx, idx, activeSlideIndex);
      wppMutationListener?.();
      onSelectSlide(nextActive);
    }
  });
}

function bindSlideThumbSelectionAndContext(
  itemEl: HTMLElement,
  slides: WppSlideData[],
  idx: number,
  onSelectSlide: (idx: number) => void
): void {
  const clearLayerSel = (): void => {
    if (selectedLayerId || selectedLayerIds.size > 0) {
      selectWppStageLayers([]);
      wppContextListener?.([], false);
    }
  };
  itemEl.addEventListener("click", () => {
    clearLayerSel();
    onSelectSlide(idx);
  });
  itemEl.addEventListener("contextmenu", (ctxEv) => {
    ctxEv.preventDefault();
    clearLayerSel();
    if (isWppSlideEditingLocked()) {
      showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
      return;
    }
    showOfficialUiContextMenu("wpp_slide_thumb", ctxEv.clientX, ctxEv.clientY, (cmdId, lbl) => {
      if (isWppSlideEditingLocked()) return;
      wppBeforeMutateListener?.();
      const nextIdx = applyCommandToWppSlides(slides, idx, cmdId, undefined, lbl);
      wppMutationListener?.();
      onSelectSlide(nextIdx);
    });
  });
}

function createSlideThumbLayersMiniMap(slide: WppSlideData): HTMLElement | null {
  const layers = slide.stageLayers;
  if (!layers || layers.length === 0) return null;
  const stageW = slideMasterConfig.aspectRatio === "4:3" ? 720 : 960;
  const stageH = 540;
  const miniMap = document.createElement("div");
  miniMap.className = "wpp-slide-thumb-minimap";
  miniMap.style.cssText =
    "position:relative;width:100%;height:42px;margin-top:4px;border-radius:3px;overflow:hidden;pointer-events:none;border:1px solid rgba(148,163,184,0.28);background:rgba(148,163,184,0.06);";
  for (const ly of layers.slice(0, 12)) {
    const block = document.createElement("div");
    const leftPct = Math.max(0, Math.min(96, (ly.leftPx / stageW) * 100));
    const topPct = Math.max(0, Math.min(92, (ly.topPx / stageH) * 100));
    const widthPct = Math.max(6, Math.min(100 - leftPct, (ly.widthPx / stageW) * 100));
    const heightPct = Math.max(10, Math.min(100 - topPct, (ly.heightPx / stageH) * 100));
    const bgHex = ly.fillHex || (ly.layerKind === "picture" ? "rgba(59,130,246,0.28)" : "rgba(100,116,139,0.22)");
    block.style.cssText = `position:absolute;left:${leftPct.toFixed(1)}%;top:${topPct.toFixed(1)}%;width:${widthPct.toFixed(1)}%;height:${heightPct.toFixed(1)}%;background:${bgHex};border:1px solid rgba(100,116,139,0.35);border-radius:1px;font-size:6px;line-height:1;overflow:hidden;color:inherit;`;
    if (ly.textContent) block.textContent = ly.textContent.slice(0, 14);
    miniMap.appendChild(block);
  }
  return miniMap;
}

function createLazySlideThumbImage(slide: WppSlideData): HTMLImageElement | null {
  const picLayer = slide.stageLayers?.find((layerItem) => layerItem.layerKind === "picture" && Boolean(layerItem.imageUrl));
  const thumbSrc = picLayer?.imageUrl || slide.inkDataUrl || "";
  if (!thumbSrc) return null;
  const thumbImg = document.createElement("img");
  thumbImg.className = "wpp-slide-thumb-img";
  thumbImg.src = thumbSrc;
  thumbImg.alt = slide.headline || "";
  thumbImg.loading = "lazy";
  thumbImg.decoding = "async";
  thumbImg.setAttribute("loading", "lazy");
  thumbImg.setAttribute("decoding", "async");
  thumbImg.style.cssText = "width:100%;max-height:48px;object-fit:contain;margin-top:4px;pointer-events:none;border-radius:3px;";
  return thumbImg;
}

const collapsedWppSections = new Set<string>();

function countSlidesInSection(slides: readonly WppSlideData[], startIdx: number, sectionTitle: string): number {
  let count = 0;
  for (let i = startIdx; i < slides.length; i += 1) {
    const nextSec = (slides[i].sectionTitle ?? "").trim();
    if (i > startIdx && nextSec && nextSec !== sectionTitle) break;
    count += 1;
  }
  return count;
}

function startInlineSectionRename(
  secBar: HTMLElement,
  slides: readonly WppSlideData[],
  curSection: string,
  onToggleRefresh: () => void
): void {
  if (isWppSlideEditingLocked()) return;
  const input = document.createElement("input");
  input.type = "text";
  input.value = curSection;
  input.style.cssText = "width:100%;font-size:11px;padding:1px 4px;border:1px solid #3b82f6;border-radius:3px;outline:none;";
  secBar.textContent = "";
  secBar.appendChild(input);
  input.focus();
  input.select();
  const commit = (): void => {
    const nextTitle = input.value.trim();
    if (nextTitle && nextTitle !== curSection) {
      wppBeforeMutateListener?.();
      for (const sld of slides) {
        if ((sld.sectionTitle ?? "").trim() === curSection) sld.sectionTitle = nextTitle;
      }
      if (collapsedWppSections.delete(curSection)) collapsedWppSections.add(nextTitle);
      wppMutationListener?.();
    }
    onToggleRefresh();
  };
  input.addEventListener("blur", commit);
  input.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") { ev.preventDefault(); input.blur(); }
    if (ev.key === "Escape") { ev.preventDefault(); input.value = curSection; input.blur(); }
  });
}

function appendSectionHeaderIfChanged(
  sidebarEl: HTMLElement,
  slides: readonly WppSlideData[],
  slideIdx: number,
  prevSection: string,
  onToggleRefresh: () => void
): string {
  const curSection = (slides[slideIdx].sectionTitle ?? "").trim();
  if (!curSection || curSection === prevSection) return curSection || prevSection;
  const isCollapsed = collapsedWppSections.has(curSection);
  const secCount = countSlidesInSection(slides, slideIdx, curSection);
  const secBar = document.createElement("div");
  secBar.className = isCollapsed ? "wpp-section-header is-collapsed" : "wpp-section-header";
  secBar.dataset.wppSection = curSection;
  secBar.style.cssText = "font-size:11px;font-weight:600;color:var(--text-secondary,#64748b);padding:6px 4px 2px;display:flex;align-items:center;gap:4px;cursor:pointer;user-select:none;";
  secBar.textContent = `${isCollapsed ? "▸" : "▾"} ${curSection} (${secCount})`;
  secBar.addEventListener("click", (ev) => {
    if ((ev.target as HTMLElement)?.tagName === "INPUT") return;
    if (collapsedWppSections.has(curSection)) collapsedWppSections.delete(curSection);
    else collapsedWppSections.add(curSection);
    onToggleRefresh();
  });
  secBar.addEventListener("dblclick", (ev) => {
    ev.stopPropagation();
    startInlineSectionRename(secBar, slides, curSection, onToggleRefresh);
  });
  sidebarEl.appendChild(secBar);
  return curSection;
}

function buildSlideSidebar(
  slides: WppSlideData[],
  activeSlideIndex: number,
  onSelectSlide: (idx: number) => void
): HTMLElement {
  const sidebarEl = document.createElement("aside");
  sidebarEl.className = "wpp-slides-sidebar";
  let lastSection = "";
  slides.forEach((slide, idx) => {
    lastSection = appendSectionHeaderIfChanged(sidebarEl, slides, idx, lastSection, () => onSelectSlide(activeSlideIndex));
    if (lastSection && collapsedWppSections.has(lastSection)) return;
    const thumbEl = document.createElement("div");
    thumbEl.className = idx === activeSlideIndex ? "wpp-slide-thumb active" : "wpp-slide-thumb";
    const effBg = slide.themeBgColor ?? slideMasterConfig.themeBgColor;
    const effFont = slide.fontFamily ?? slideMasterConfig.fontFamily;
    const effCol = slide.textColor ?? slideMasterConfig.textColor ?? (effBg ? (effBg === "#1e293b" ? "#f8fafc" : "#1f2329") : undefined);
    if (effBg) thumbEl.style.background = effBg;
    if (effFont) thumbEl.style.fontFamily = `"${effFont}", sans-serif`;
    if (effCol) thumbEl.style.color = effCol;
    if (slide.isHidden) thumbEl.style.opacity = "0.45";
    if (isWppFindOpen && hasSlideKeywordMatch(slide, wppSearchKeyword)) {
      thumbEl.classList.add("is-search-hit");
      thumbEl.style.boxShadow = "0 0 0 2px #f97316";
      thumbEl.style.background = "rgba(249, 115, 22, 0.18)";
    }
    const numTitle = document.createElement("div");
    numTitle.style.cssText = "font-weight:600;margin-bottom:4px;";
    numTitle.textContent = `${idx + 1}. ${slide.headline}`;
    const subEl = document.createElement("div");
    subEl.style.cssText = `font-size:10px;color:${effCol ?? "var(--text-secondary, #64748b)"};`;
    subEl.textContent = slide.subtitle;
    thumbEl.append(numTitle, subEl);
    const previewImg = createLazySlideThumbImage(slide);
    if (previewImg) thumbEl.appendChild(previewImg);
    const layersMiniMap = createSlideThumbLayersMiniMap(slide);
    if (layersMiniMap) thumbEl.appendChild(layersMiniMap);
    bindSlideDragReorderEvents(thumbEl, slides, idx, activeSlideIndex, onSelectSlide);
    bindSlideThumbSelectionAndContext(thumbEl, slides, idx, onSelectSlide);
    sidebarEl.appendChild(thumbEl);
    if (idx === activeSlideIndex) queueMicrotask(() => thumbEl.scrollIntoView?.({ block: "nearest" }));
  });
  return sidebarEl;
}

function buildWppFindBar(
  slides: WppSlideData[],
  activeSlideIndex: number,
  onSelectSlide: (idx: number) => void
): HTMLElement {
  const barEl = document.createElement("div");
  barEl.id = "wo-wpp-find-bar";
  barEl.className = "et-find-bar";
  barEl.style.display = isWppFindOpen ? "flex" : "none";

  const findInput = document.createElement("input");
  findInput.id = "wo-wpp-find-input";
  findInput.className = "writer-find-input";
  findInput.placeholder = t("wpp.find.placeholder");
  findInput.value = wppSearchKeyword;

  const badgeEl = document.createElement("span");
  badgeEl.className = "writer-find-count-badge";
  const hitCount = slides.filter((item) => hasSlideKeywordMatch(item, wppSearchKeyword)).length;
  badgeEl.textContent = wppSearchKeyword
    ? t("wpp.find.hitCount", { count: hitCount })
    : t("wpp.find.idleHint");

  findInput.addEventListener("input", () => {
    wppSearchKeyword = findInput.value;
    const firstHit = slides.findIndex((item) => hasSlideKeywordMatch(item, wppSearchKeyword));
    onSelectSlide(firstHit >= 0 ? firstHit : activeSlideIndex);
  });
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "shell-action-pill";
  closeBtn.textContent = t("wpp.find.close");
  closeBtn.addEventListener("click", () => {
    isWppFindOpen = false;
    wppSearchKeyword = "";
    onSelectSlide(activeSlideIndex);
  });
  barEl.append(findInput, badgeEl, closeBtn);
  return barEl;
}

export function findNextVisibleSlideIndex(slides: WppSlideData[], fromIdx: number, step: -1 | 0 | 1): number {
  if (slides.length === 0) return 0;
  const clamped = Math.max(0, Math.min(fromIdx, slides.length - 1));
  if (step === 0) {
    if (!slides[clamped]?.isHidden) return clamped;
    const after = slides.findIndex((slideItem, idx) => idx > clamped && !slideItem.isHidden);
    if (after >= 0) return after;
    const before = slides.findIndex((slideItem) => !slideItem.isHidden);
    return before >= 0 ? before : clamped;
  }
  let probe = clamped + step;
  while (probe >= 0 && probe < slides.length) {
    if (!slides[probe]?.isHidden) return probe;
    probe += step;
  }
  return clamped;
}

function resetWppLayerEntranceInitialState(el: HTMLElement): void {
  const origTf = el.dataset.origTransform ?? "";
  const kind = el.dataset.wppAnim;
  el.style.transition = "none";
  el.style.transitionDelay = "0s";
  el.style.opacity = "0";
  if (kind === "flyIn") el.style.transform = `${origTf} translateY(36px)`.trim();
  else if (kind === "zoomIn") el.style.transform = `${origTf} scale(0.65)`.trim();
  else el.style.transform = origTf;
}

function triggerWppLayerEntranceAnim(el: HTMLElement, extraDelaySec = 0): number {
  const animKind = el.dataset.wppAnim ?? "appear";
  const dur = Number.parseFloat(el.dataset.wppAnimDur ?? "0.5") || 0.5;
  const baseDelay = Math.max(0, Number.parseFloat(el.dataset.wppAnimDelay ?? "0") || 0);
  const delaySec = Math.round((baseDelay + extraDelaySec) * 1000) / 1000;
  if (animKind === "appear") {
    el.style.transition = delaySec > 0 ? `opacity 0s linear ${delaySec}s` : "none";
  } else {
    el.style.transition = `opacity ${dur}s ease ${delaySec}s, transform ${dur}s ease ${delaySec}s`;
  }
  el.style.transitionDelay = `${delaySec}s`;
  el.style.opacity = "1";
  el.style.transform = el.dataset.origTransform ?? "";
  return delaySec + (animKind === "appear" ? 0 : dur);
}

function prepareSlideAnimatedElements(stageDom: HTMLElement, revealAll = false): HTMLElement[] {
  const animEls = Array.from(stageDom.querySelectorAll<HTMLElement>("[data-wpp-anim]"));
  for (const el of animEls) {
    el.dataset.origTransform = el.style.transform || "";
    if (revealAll) {
      el.style.opacity = "1";
    } else {
      resetWppLayerEntranceInitialState(el);
    }
  }
  return animEls;
}

function togglePresenterScreenVeil(overlay: HTMLElement, veilMode: "black" | "white"): void {
  const existing = overlay.querySelector<HTMLElement>("[data-wpp-screen-veil]");
  if (existing && existing.dataset.wppScreenVeil === veilMode) {
    existing.remove();
    return;
  }
  existing?.remove();
  const veil = document.createElement("div");
  veil.dataset.wppScreenVeil = veilMode;
  veil.style.cssText = `position:fixed;inset:0;z-index:20020;background:${veilMode === "black" ? "#000000" : "#ffffff"};cursor:pointer;`;
  veil.addEventListener("click", (ev) => { ev.stopPropagation(); veil.remove(); });
  overlay.appendChild(veil);
}

interface PresenterHotkeyHooks {
  overlay: HTMLElement;
  setPointerMode?: (mode: WppPresenterPointerMode) => void;
  clearInk?: () => void;
}

function handlePresenterVeilAndPointerKeys(ev: KeyboardEvent, hooks?: PresenterHotkeyHooks): boolean {
  if (!hooks) return false;
  const activeVeil = hooks.overlay.querySelector<HTMLElement>("[data-wpp-screen-veil]");
  const keyLow = ev.key.toLowerCase();
  if ((ev.ctrlKey || ev.metaKey) && !ev.altKey && !ev.shiftKey) {
    const modeMap: Record<string, WppPresenterPointerMode> = { l: "laser", p: "highlighter", h: "highlighter", a: "arrow", u: "arrow" };
    const chosenMode = modeMap[keyLow];
    if (chosenMode && hooks.setPointerMode) {
      ev.preventDefault?.();
      ev.stopImmediatePropagation?.();
      hooks.setPointerMode(chosenMode);
      return true;
    }
  }
  if (!ev.ctrlKey && !ev.metaKey && !ev.altKey) {
    if (keyLow === "b" || ev.key === ".") {
      ev.preventDefault?.(); ev.stopImmediatePropagation?.();
      togglePresenterScreenVeil(hooks.overlay, "black");
      return true;
    }
    if (keyLow === "w" || ev.key === ",") {
      ev.preventDefault?.(); ev.stopImmediatePropagation?.();
      togglePresenterScreenVeil(hooks.overlay, "white");
      return true;
    }
    if (keyLow === "e" && hooks.clearInk) {
      ev.preventDefault?.(); ev.stopImmediatePropagation?.();
      hooks.clearInk();
      return true;
    }
    if (activeVeil && ev.key !== "Escape") {
      ev.preventDefault?.(); ev.stopImmediatePropagation?.();
      activeVeil.remove();
      return true;
    }
  }
  return false;
}

function dispatchPresenterNavKeyAction(
  ev: KeyboardEvent,
  totalSlides: number,
  stepShow: (delta: -1 | 1) => void,
  jumpToSlide: (zeroBasedIdx: number, preferBackward?: boolean) => void,
  exitShow: () => void,
  hotkeyHooks?: PresenterHotkeyHooks
): boolean {
  if (handlePresenterVeilAndPointerKeys(ev, hotkeyHooks)) return true;
  if (ev.key === "Escape") {
    ev.preventDefault?.();
    ev.stopImmediatePropagation?.();
    exitShow();
    return true;
  }
  if (ev.key === "ArrowRight" || ev.key === "ArrowDown" || ev.key === "PageDown" || ev.key === " " || ev.key === "Enter") {
    ev.preventDefault?.();
    ev.stopImmediatePropagation?.();
    stepShow(1);
    return true;
  }
  if (ev.key === "ArrowLeft" || ev.key === "ArrowUp" || ev.key === "PageUp" || ev.key === "Backspace") {
    ev.preventDefault?.();
    ev.stopImmediatePropagation?.();
    stepShow(-1);
    return true;
  }
  if (ev.key === "Home") {
    ev.preventDefault?.();
    ev.stopImmediatePropagation?.();
    jumpToSlide(0, false);
    return true;
  }
  if (ev.key === "End") {
    ev.preventDefault?.();
    ev.stopImmediatePropagation?.();
    jumpToSlide(Math.max(0, totalSlides - 1), true);
    return true;
  }
  if (ev.ctrlKey || ev.metaKey) {
    ev.preventDefault?.();
    ev.stopImmediatePropagation?.();
    return true;
  }
  return false;
}

function exitBrowserFullscreenIfOwned(overlay: HTMLElement): void {
  if (typeof document === "undefined") return;
  const docWithFs = document as Document & { exitFullscreen?: () => Promise<void> };
  if (document.fullscreenElement === overlay && typeof docWithFs.exitFullscreen === "function") {
    void docWithFs.exitFullscreen().catch(() => undefined);
  }
}

function bindPresenterKeyboardNav(
  overlay: HTMLElement,
  totalSlides: number,
  stepShow: (delta: -1 | 1) => void,
  jumpToSlide: (zeroBasedIdx: number, preferBackward?: boolean) => void,
  onBeforeExit?: () => void,
  hotkeyHooks?: PresenterHotkeyHooks
): () => void {
  let numBuffer = "";
  let isExited = false;
  const onFullscreenChange = (): void => {
    if (overlay.isConnected === false || (typeof document !== "undefined" && !document.fullscreenElement)) exitShow();
  };
  const exitShow = (): void => {
    if (isExited) return;
    isExited = true;
    if (typeof window !== "undefined") window.removeEventListener?.("keydown", onKeyNav, true);
    if (typeof document !== "undefined") document.removeEventListener?.("fullscreenchange", onFullscreenChange);
    exitBrowserFullscreenIfOwned(overlay);
    onBeforeExit?.();
    overlay.remove();
  };
  const onKeyNav = (ev: KeyboardEvent): void => {
    if (overlay.isConnected === false) { exitShow(); return; }
    if (!ev.ctrlKey && !ev.metaKey && !ev.altKey && /^[0-9]$/.test(ev.key)) {
      ev.preventDefault(); ev.stopImmediatePropagation?.(); numBuffer += ev.key; return;
    }
    if (ev.key === "Enter" && numBuffer.length > 0) {
      ev.preventDefault(); ev.stopImmediatePropagation?.();
      const targetNo = Number.parseInt(numBuffer, 10);
      numBuffer = "";
      if (targetNo >= 1) jumpToSlide(targetNo - 1, false);
      return;
    }
    numBuffer = "";
    dispatchPresenterNavKeyAction(ev, totalSlides, stepShow, jumpToSlide, exitShow, hotkeyHooks);
  };
  if (typeof window !== "undefined") window.addEventListener?.("keydown", onKeyNav, true);
  if (typeof document !== "undefined") document.addEventListener?.("fullscreenchange", onFullscreenChange);
  return exitShow;
}

function createPresenterDomParts(): {
  overlay: HTMLDivElement;
  slideHost: HTMLDivElement;
  inkCanvas: HTMLCanvasElement;
  laserDot: HTMLDivElement;
  pageLabel: HTMLSpanElement;
} {
  const laserDot = Object.assign(document.createElement("div"), { className: "wpp-presenter-laser-dot wpp-laser-dot" });
  laserDot.style.display = "none";
  const stageW = slideMasterConfig.aspectRatio === "4:3" ? 720 : 960;
  const inkCanvas = Object.assign(document.createElement("canvas"), { width: stageW, height: 540, className: "wpp-presenter-ink-canvas" });
  inkCanvas.style.pointerEvents = "none";
  return {
    overlay: Object.assign(document.createElement("div"), { id: PRESENTER_OVERLAY_ID, className: "wpp-presenter-fullscreen" }),
    slideHost: Object.assign(document.createElement("div"), { className: "wpp-presenter-stage-wrap" }),
    inkCanvas,
    laserDot,
    pageLabel: document.createElement("span")
  };
}

function syncPresenterPointerVisuals(
  mode: WppPresenterPointerMode,
  laserDot: HTMLElement,
  inkCanvas: HTMLCanvasElement,
  overlay?: ParentNode
): void {
  laserDot.style.display = mode === "laser" ? "block" : "none";
  inkCanvas.style.pointerEvents = mode === "highlighter" ? "auto" : "none";
  inkCanvas.style.cursor = mode === "highlighter" ? "crosshair" : "default";
  overlay?.querySelectorAll<HTMLElement>("[data-pointer-mode]").forEach((btn) => {
    btn.classList.toggle("active", btn.getAttribute("data-pointer-mode") === mode);
  });
}

function scheduleSlideAutoAdvance(
  slide: WppSlideData | undefined,
  isRehearseMode: boolean,
  onFire: () => void
): number | null {
  if (isRehearseMode || !slide?.advanceAfterSec || slide.advanceAfterSec <= 0 || typeof window === "undefined") {
    return null;
  }
  return window.setTimeout(onFire, Math.round(slide.advanceAfterSec * 1000));
}

function appendPresenterRehearseAndBottomHuds(
  overlay: HTMLElement,
  stageContainer: HTMLElement,
  inkCanvas: HTMLCanvasElement,
  laserDot: HTMLElement,
  pageLabel: HTMLElement,
  slides: WppSlideData[],
  isRehearseMode: boolean,
  hooks: {
    getCurIdx: () => number;
    advanceRehearse: () => boolean;
    stepShow: (delta: -1 | 1) => void;
    setPointerMode: (mode: WppPresenterPointerMode) => void;
    exitShow: () => void;
  }
): ReturnType<typeof mountWppRehearseHudBar> | null {
  let rehearseCtrl: ReturnType<typeof mountWppRehearseHudBar> | null = null;
  if (isRehearseMode) {
    rehearseCtrl = mountWppRehearseHudBar({
      slides,
      getCurrentIdx: hooks.getCurIdx,
      onAdvanceSlide: hooks.advanceRehearse,
      onSaveAndClose: () => { wppMutationListener?.(); hooks.exitShow(); }
    });
    overlay.appendChild(rehearseCtrl.bar);
  }
  overlay.append(stageContainer, buildWppPresenterBottomHud(pageLabel, "arrow", {
    onPrev: () => hooks.stepShow(-1),
    onNext: () => hooks.stepShow(1),
    onSelectPointerMode: (nextMode) => { hooks.setPointerMode(nextMode); syncPresenterPointerVisuals(nextMode, laserDot, inkCanvas, overlay); },
    onClearInk: () => {
      inkCanvas.getContext("2d")?.clearRect(0, 0, inkCanvas.width, inkCanvas.height);
      const cur = slides[hooks.getCurIdx()];
      if (cur) { cur.inkDataUrl = undefined; wppMutationListener?.(); }
    },
    onExit: hooks.exitShow
  }));
  return rehearseCtrl;
}

function renderPresenterSlideFrame(
  slides: WppSlideData[],
  curIdx: number,
  revealAll: boolean,
  parts: { slideHost: HTMLElement; inkCanvas: HTMLCanvasElement; laserDot: HTMLElement; pageLabel: HTMLElement }
): { animQueue: HTMLElement[]; animCursor: number } {
  isSlideTransitionTriggered = true;
  parts.slideHost.innerHTML = "";
  const curSlide = slides[curIdx];
  const stageDom = createSlideStageElement(slides, curIdx, curSlide, () => {}, () => {}, true);
  const animQueue = prepareSlideAnimatedElements(stageDom, revealAll);
  parts.inkCanvas.style.cssText += ";position:absolute;inset:0;width:100%;height:100%;z-index:12;";
  parts.laserDot.style.zIndex = "13";
  restoreSlideInkOntoPresenterCanvas(parts.inkCanvas, curSlide);
  stageDom.append(parts.inkCanvas, parts.laserDot);
  parts.slideHost.appendChild(stageDom);
  parts.pageLabel.textContent = formatPresenterSlideIndicator(curIdx, slides.length);
  return { animQueue, animCursor: revealAll ? animQueue.length : 0 };
}

let activePresenterExitCleanup: (() => void) | null = null;

export function disposeActiveWppPresenterOverlay(): void {
  activePresenterExitCleanup?.();
  activePresenterExitCleanup = null;
  if (typeof document !== "undefined") {
    document.getElementById(PRESENTER_OVERLAY_ID)?.remove();
  }
}

function resolveInitialPresenterSlideIndex(slides: WppSlideData[], startIdx: number, allowStartOnHidden: boolean): number {
  const clamped = Math.max(0, Math.min(startIdx, slides.length - 1));
  return allowStartOnHidden ? clamped : findNextVisibleSlideIndex(slides, clamped, 0);
}

function wrapPresenterConsoleLayout(
  overlay: HTMLElement,
  slideHost: HTMLElement,
  slides: WppSlideData[],
  getCurIdx: () => number,
  onOrphaned: () => void
): { stageContainer: HTMLElement; consoleCtrl: ReturnType<typeof mountWppPresenterConsolePane> } {
  overlay.classList.add("is-presenter-console");
  overlay.dataset.presenterMode = "console";
  const splitBody = Object.assign(document.createElement("div"), { className: "wpp-presenter-split-body" });
  const leftStagePane = Object.assign(document.createElement("div"), { className: "wpp-presenter-console-stage" });
  leftStagePane.appendChild(slideHost);
  const consoleCtrl = mountWppPresenterConsolePane({
    overlay,
    slides,
    getCurIdx,
    findNextVisibleIdx: (fromIdx) => findNextVisibleSlideIndex(slides, fromIdx, 1),
    onOrphanedOverlay: onOrphaned
  });
  splitBody.append(leftStagePane, consoleCtrl.pane);
  return { stageContainer: splitBody, consoleCtrl };
}

function resolveVisiblePresenterJumpIndex(
  slides: readonly WppSlideData[],
  targetIdx: number,
  preferBackward = false
): number | null {
  if (slides.length === 0) return null;
  const clamped = Math.max(0, Math.min(slides.length - 1, targetIdx));
  if (!slides[clamped]?.isHidden) return clamped;
  if (preferBackward) {
    for (let i = clamped - 1; i >= 0; i -= 1) {
      if (!slides[i]?.isHidden) return i;
    }
    for (let i = clamped + 1; i < slides.length; i += 1) {
      if (!slides[i]?.isHidden) return i;
    }
    return clamped;
  }
  for (let i = clamped + 1; i < slides.length; i += 1) {
    if (!slides[i]?.isHidden) return i;
  }
  for (let i = clamped - 1; i >= 0; i -= 1) {
    if (!slides[i]?.isHidden) return i;
  }
  return clamped;
}

function findNextCycledVisibleSlideIndex(slides: readonly WppSlideData[], curIdx: number): number | null {
  for (let i = curIdx + 1; i < slides.length; i += 1) {
    if (!slides[i]?.isHidden) return i;
  }
  for (let i = 0; i <= curIdx && i < slides.length; i += 1) {
    if (!slides[i]?.isHidden) return i;
  }
  return null;
}

function isSafeExternalPresenterUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === "http:" || parsed.protocol === "https:" || parsed.protocol === "mailto:";
  } catch (urlErr: unknown) {
    return urlErr instanceof Error ? false : false;
  }
}

function tryExecuteKeywordPresenterAction(
  lower: string,
  slides: WppSlideData[],
  curIdx: number,
  jumpToSlide: (targetIdx: number, preferBackward?: boolean) => void,
  exitShow: () => void
): boolean {
  const normJump = normalizeShowJumpKeyword(lower);
  if (normJump === "nextslide") {
    const nxt = findNextVisibleSlideIndex(slides, curIdx, 1);
    if (nxt !== curIdx) jumpToSlide(nxt, false);
    return true;
  }
  if (normJump === "previousslide") {
    const prv = findNextVisibleSlideIndex(slides, curIdx, -1);
    if (prv !== curIdx) jumpToSlide(prv, true);
    return true;
  }
  if (normJump === "firstslide") {
    jumpToSlide(0, false);
    return true;
  }
  if (normJump === "lastslide") {
    jumpToSlide(Math.max(0, slides.length - 1), true);
    return true;
  }
  if (normJump === "endshow") {
    exitShow();
    return true;
  }
  return false;
}

function executePresenterShapeAction(
  rawAction: string,
  slides: WppSlideData[],
  curIdx: number,
  jumpToSlide: (targetIdx: number, preferBackward?: boolean) => void,
  exitShow: () => void
): void {
  const trimmed = rawAction.trim();
  if (!trimmed || tryExecuteKeywordPresenterAction(trimmed.toLowerCase(), slides, curIdx, jumpToSlide, exitShow)) return;
  const cleanId = trimmed.replace(/^#/, "");
  const byIdIdx = slides.findIndex((slideItem) => slideItem.slideId === trimmed || slideItem.slideId === cleanId);
  if (byIdIdx >= 0) {
    jumpToSlide(byIdIdx, false);
    return;
  }
  const pageMatch = trimmed.match(/^(?:slide:|#slide-|slide-|#)?(\d+)$/i);
  if (pageMatch) {
    const pageOneBased = Number.parseInt(pageMatch[1], 10);
    if (pageOneBased >= 1) jumpToSlide(pageOneBased - 1, false);
    return;
  }
  if (isSafeExternalPresenterUrl(trimmed) && typeof window !== "undefined") {
    window.open(trimmed, "_blank", "noopener,noreferrer");
  }
}

function isChainedWppAnimTrigger(el: HTMLElement): "with" | "after" | null {
  const trig = el.dataset.wppAnimTrigger ?? "";
  if (trig === "withPrevious" || trig === "withPrev") return "with";
  if (trig === "afterPrevious" || trig === "afterPrev") return "after";
  return null;
}

function stepPresenterSlideOrAnim(
  slides: WppSlideData[],
  curIdx: number,
  delta: -1 | 1,
  animState: { animQueue: HTMLElement[]; animCursor: number },
  onMoveToSlide: (nextIdx: number, revealAll: boolean) => void
): boolean {
  if (delta === 1 && animState.animCursor < animState.animQueue.length) {
    let chainEndSec = triggerWppLayerEntranceAnim(animState.animQueue[animState.animCursor++], 0);
    while (animState.animCursor < animState.animQueue.length) {
      const nextEl = animState.animQueue[animState.animCursor];
      const chainMode = isChainedWppAnimTrigger(nextEl);
      if (!chainMode) break;
      animState.animCursor += 1;
      const startOffset = chainMode === "after" ? chainEndSec : 0;
      chainEndSec = Math.max(chainEndSec, triggerWppLayerEntranceAnim(nextEl, startOffset));
    }
    return false;
  }
  if (delta === -1 && animState.animCursor > 0) {
    while (animState.animCursor > 0) {
      const targetEl = animState.animQueue[--animState.animCursor];
      resetWppLayerEntranceInitialState(targetEl);
      if (!isChainedWppAnimTrigger(targetEl)) break;
    }
    return false;
  }
  const next = findNextVisibleSlideIndex(slides, curIdx, delta);
  if (next !== curIdx) {
    onMoveToSlide(next, delta === -1);
    return true;
  }
  return false;
}

function wirePresenterStageClickAndLabel(
  parts: ReturnType<typeof createPresenterDomParts>,
  slides: WppSlideData[],
  getPointerMode: () => WppPresenterPointerMode,
  getCurIdx: () => number,
  stepShow: (delta: -1 | 1) => void,
  jumpToSlide: (targetIdx: number, preferBackward?: boolean) => void,
  getExitShow: () => () => void
): void {
  parts.overlay.dataset.editorModal = "true";
  parts.slideHost.addEventListener("click", (ev) => {
    if (getPointerMode() === "highlighter" || getPointerMode() === "laser" || ev.button !== 0) return;
    const actionEl = (ev.target as HTMLElement | null)?.closest<HTMLElement>("[data-wpp-action]");
    const actionTarget = actionEl?.dataset.wppAction?.trim() ?? "";
    if (actionTarget) {
      ev.preventDefault();
      ev.stopPropagation();
      executePresenterShapeAction(actionTarget, slides, getCurIdx(), jumpToSlide, getExitShow());
      return;
    }
    stepShow(1);
  });
  parts.pageLabel.style.cssText = "cursor:pointer;color:#f8fafc;font-size:12px;padding:0 6px;";
  parts.pageLabel.addEventListener("click", () => {
    const nextVis = findNextCycledVisibleSlideIndex(slides, getCurIdx());
    if (nextVis !== null) jumpToSlide(nextVis, false);
  });
}

function createPresenterAutoTimerController(
  overlay: HTMLElement,
  slides: WppSlideData[],
  isRehearseMode: boolean,
  getCurIdx: () => number,
  getAnimState: () => { animQueue: HTMLElement[]; animCursor: number },
  onAdvanceSlide: (nextIdx: number) => void,
  onExit: () => void
): { clear: () => void; arm: () => void } {
  let autoTimerId: number | null = null;
  const clear = (): void => {
    if (autoTimerId !== null && typeof window !== "undefined") {
      window.clearTimeout(autoTimerId);
      autoTimerId = null;
    }
  };
  const arm = (): void => {
    clear();
    const curIdx = getCurIdx();
    autoTimerId = scheduleSlideAutoAdvance(slides[curIdx], isRehearseMode, () => {
      autoTimerId = null;
      if (overlay.isConnected === false) { onExit(); return; }
      const animState = getAnimState();
      if (animState.animCursor < animState.animQueue.length) {
        triggerWppLayerEntranceAnim(animState.animQueue[animState.animCursor++]);
        arm();
        return;
      }
      const nxt = findNextVisibleSlideIndex(slides, curIdx, 1);
      if (nxt !== curIdx) onAdvanceSlide(nxt);
    });
  };
  return { clear, arm };
}

function clearPresenterSlideInk(inkCanvas: HTMLCanvasElement, slides: WppSlideData[], curIdx: number): void {
  inkCanvas.getContext("2d")?.clearRect(0, 0, inkCanvas.width, inkCanvas.height);
  const cur = slides[curIdx];
  if (cur) { cur.inkDataUrl = undefined; wppMutationListener?.(); }
}

export function launchSlideShowPresenterOverlay(
  slides: WppSlideData[],
  startIdx: number,
  allowStartOnHidden = false,
  isRehearseMode = false,
  isPresenterView = false
): void {
  if (typeof document === "undefined" || slides.length === 0) return;
  slides.forEach((slideItem) => refreshDemoSlideLocale(slideItem));
  disposeActiveWppPresenterOverlay();
  let curIdx = resolveInitialPresenterSlideIndex(slides, startIdx, allowStartOnHidden);
  let pointerMode: WppPresenterPointerMode = "arrow";
  let animState = { animQueue: [] as HTMLElement[], animCursor: 0 };
  let rehearseCtrl: ReturnType<typeof mountWppRehearseHudBar> | null = null;
  let consoleCtrl: ReturnType<typeof mountWppPresenterConsolePane> | null = null;
  const parts = createPresenterDomParts();
  let exitShow: () => void = () => undefined;
  const autoCtrl = createPresenterAutoTimerController(parts.overlay, slides, isRehearseMode, () => curIdx, () => animState, (nxt) => { curIdx = nxt; renderCurrent(false); }, () => exitShow());
  const renderCurrent = (revealAll = false): void => {
    autoCtrl.clear();
    animState = renderPresenterSlideFrame(slides, curIdx, revealAll, parts);
    consoleCtrl?.syncConsoleSlide();
    autoCtrl.arm();
  };
  const disposePointer = bindWppPresenterPointerAndInkEvents(parts.slideHost, parts.inkCanvas, parts.laserDot, () => pointerMode, () => slides[curIdx], () => wppMutationListener?.());
  const stepShow = (delta: -1 | 1): void => {
    autoCtrl.clear();
    if (!stepPresenterSlideOrAnim(slides, curIdx, delta, animState, (nxt, rev) => { curIdx = nxt; renderCurrent(rev); rehearseCtrl?.notifySlideChanged(); })) autoCtrl.arm();
  };
  const jumpToSlide = (targetIdx: number, preferBackward = false): void => {
    const resolved = resolveVisiblePresenterJumpIndex(slides, targetIdx, preferBackward);
    if (resolved !== null) { curIdx = resolved; renderCurrent(false); rehearseCtrl?.notifySlideChanged(); }
  };
  wirePresenterStageClickAndLabel(parts, slides, () => pointerMode, () => curIdx, stepShow, jumpToSlide, () => exitShow);
  const hotkeys: PresenterHotkeyHooks = { overlay: parts.overlay, setPointerMode: (nextMode) => { pointerMode = nextMode; syncPresenterPointerVisuals(nextMode, parts.laserDot, parts.inkCanvas, parts.overlay); }, clearInk: () => clearPresenterSlideInk(parts.inkCanvas, slides, curIdx) };
  exitShow = bindPresenterKeyboardNav(parts.overlay, slides.length, stepShow, jumpToSlide, () => { if (activePresenterExitCleanup === exitShow) activePresenterExitCleanup = null; autoCtrl.clear(); disposePointer(); rehearseCtrl?.dispose(); consoleCtrl?.dispose(); }, hotkeys);
  (parts.overlay as HTMLElement & { __dsCleanupModal?: () => void }).__dsCleanupModal = exitShow;
  activePresenterExitCleanup = exitShow;
  const wrapped = isPresenterView ? wrapPresenterConsoleLayout(parts.overlay, parts.slideHost, slides, () => curIdx, () => exitShow()) : null;
  consoleCtrl = wrapped?.consoleCtrl ?? null;
  rehearseCtrl = appendPresenterRehearseAndBottomHuds(parts.overlay, wrapped?.stageContainer ?? parts.slideHost, parts.inkCanvas, parts.laserDot, parts.pageLabel, slides, isRehearseMode, { getCurIdx: () => curIdx, advanceRehearse: () => { const nxt = findNextVisibleSlideIndex(slides, curIdx, 1); if (nxt === curIdx) return false; curIdx = nxt; renderCurrent(false); return true; }, stepShow, setPointerMode: (nextMode) => { pointerMode = nextMode; }, exitShow });
  document.body.appendChild(parts.overlay);
  renderCurrent(false);
}

function cloneWppLayersWithRemappedGroups(
  srcLayers: readonly WppStageLayer[],
  offsetPx = 18
): WppStageLayer[] {
  const stamp = Date.now();
  const clonedList = srcLayers.map((srcItem) => {
    const cloned = JSON.parse(JSON.stringify(srcItem)) as WppStageLayer;
    cloned.layerId = `ly-${stamp}-${nextWppCloneSeq++}`;
    cloned.leftPx = srcItem.leftPx + offsetPx;
    cloned.topPx = srcItem.topPx + offsetPx;
    return cloned;
  });
  remapClonedLayerNestedGroups(srcLayers, clonedList, () => `grp_${stamp}_${nextWppCloneSeq++}`);
  return clonedList;
}

function cloneWppSlideWithFreshIds(srcSlide: WppSlideData): WppSlideData {
  const cloned = JSON.parse(JSON.stringify(srcSlide)) as WppSlideData;
  cloned.slideId = `slide-${Date.now()}-${nextWppCloneSeq++}`;
  if (cloned.stageLayers && cloned.stageLayers.length > 0) {
    cloned.stageLayers = cloneWppLayersWithRemappedGroups(cloned.stageLayers, 0);
  }
  return cloned;
}

function cloneAndInsertWppLayersOrSlide(
  srcLayers: readonly WppStageLayer[],
  srcSlide: WppSlideData | undefined,
  slides: WppSlideData[],
  activeSlideIndex: number,
  currentSlide: WppSlideData
): { didInsertSlide: boolean; nextSlideIndex: number } {
  if (srcLayers.length > 0) {
    const clonedList = cloneWppLayersWithRemappedGroups(srcLayers, 18);
    currentSlide.stageLayers = [...(currentSlide.stageLayers ?? []), ...clonedList];
    selectWppStageLayers(clonedList.map((item) => item.layerId));
    return { didInsertSlide: false, nextSlideIndex: activeSlideIndex };
  }
  if (srcSlide) {
    const insertIdx = Math.min(slides.length, activeSlideIndex + 1);
    slides.splice(insertIdx, 0, cloneWppSlideWithFreshIds(srcSlide));
    return { didInsertSlide: true, nextSlideIndex: insertIdx };
  }
  return { didInsertSlide: false, nextSlideIndex: activeSlideIndex };
}

function syncSidebarAndSelectSlide(
  viewportEl: HTMLElement | null,
  slides: WppSlideData[],
  nextSlideIndex: number,
  onSelectSlide: (idx: number) => void
): void {
  const oldSidebar = viewportEl?.querySelector(".wpp-slides-sidebar");
  if (oldSidebar) {
    oldSidebar.replaceWith(buildSlideSidebar(slides, nextSlideIndex, onSelectSlide));
  }
  onSelectSlide(nextSlideIndex);
}

let copiedLayerStyleSnapshot: Pick<
  WppStageLayer,
  "fillHex" | "borderHex" | "textColor" | "fontFamily" | "fontSizePt" | "isBold" | "isItalic" | "isUnderline" | "textAlign" | "opacityPct"
> | null = null;

function tryHandleWppLayerStyleBrushShortcut(
  ev: KeyboardEvent,
  activeTargets: readonly WppStageLayer[],
  rebuildStage: () => void
): boolean {
  if (!(ev.ctrlKey || ev.metaKey) || !ev.shiftKey || ev.altKey || activeTargets.length === 0) return false;
  const keyLower = ev.key.toLowerCase();
  if (keyLower === "c") {
    ev.preventDefault();
    const src = activeTargets[0]!;
    copiedLayerStyleSnapshot = {
      fillHex: src.fillHex, borderHex: src.borderHex, textColor: src.textColor,
      fontFamily: src.fontFamily, fontSizePt: src.fontSizePt, isBold: src.isBold,
      isItalic: src.isItalic, isUnderline: src.isUnderline, textAlign: src.textAlign, opacityPct: src.opacityPct
    };
    return true;
  }
  if (keyLower === "v" && copiedLayerStyleSnapshot) {
    if (isWppSlideEditingLocked()) return false;
    ev.preventDefault();
    wppBeforeMutateListener?.();
    for (const target of activeTargets) Object.assign(target, copiedLayerStyleSnapshot);
    wppMutationListener?.();
    rebuildStage();
    return true;
  }
  return false;
}

function handleWppClipboardAndDuplicateKeys(
  ev: KeyboardEvent,
  viewportEl: HTMLElement,
  slides: WppSlideData[],
  activeSlideIndex: number,
  currentSlide: WppSlideData,
  rebuildStage: () => void,
  onSelectSlide: (idx: number) => void
): boolean {
  const activeTargets = resolveTargetLayersForArrange(currentSlide.stageLayers ?? []);
  if (tryHandleWppLayerStyleBrushShortcut(ev, activeTargets, rebuildStage)) return true;
  if (!(ev.ctrlKey || ev.metaKey) || ev.altKey || ev.shiftKey) return false;
  const keyLower = ev.key.toLowerCase();
  if (keyLower === "c") {
    ev.preventDefault();
    if (activeTargets.length > 0) {
      copiedLayersSnapshot = JSON.parse(JSON.stringify(activeTargets)) as WppStageLayer[];
      copiedSlideSnapshot = null;
    } else {
      copiedSlideSnapshot = JSON.parse(JSON.stringify(currentSlide)) as WppSlideData;
      copiedLayersSnapshot = [];
    }
    return true;
  }
  if (keyLower === "x" && activeTargets.length > 0) {
    if (isWppSlideEditingLocked()) return false;
    ev.preventDefault();
    wppBeforeMutateListener?.();
    copiedLayersSnapshot = JSON.parse(JSON.stringify(activeTargets)) as WppStageLayer[];
    copiedSlideSnapshot = null;
    deleteSelectedOrGroupedLayers(currentSlide);
    wppMutationListener?.();
    rebuildStage();
    return true;
  }
  if ((keyLower === "v" && (copiedLayersSnapshot.length > 0 || copiedSlideSnapshot)) || keyLower === "d") {
    if (isWppSlideEditingLocked()) return false;
    ev.preventDefault();
    wppBeforeMutateListener?.();
    const outcome = keyLower === "v"
      ? cloneAndInsertWppLayersOrSlide(copiedLayersSnapshot, copiedSlideSnapshot ?? undefined, slides, activeSlideIndex, currentSlide)
      : cloneAndInsertWppLayersOrSlide(activeTargets, activeTargets.length > 0 ? undefined : currentSlide, slides, activeSlideIndex, currentSlide);
    wppMutationListener?.();
    if (outcome.didInsertSlide) syncSidebarAndSelectSlide(viewportEl, slides, outcome.nextSlideIndex, onSelectSlide);
    else rebuildStage();
    return true;
  }
  return false;
}

function executeViewportGroupKeyToggle(currentSlide: WppSlideData, isUngroup: boolean, rebuildStage: () => void): void {
  const layers = currentSlide.stageLayers ?? [];
  const canMutate = isUngroup
    ? resolveTargetLayersForArrange(layers).some((ly) => Boolean(ly.groupId))
    : selectedLayerIds.size >= 2;
  if (!canMutate) return;
  wppBeforeMutateListener?.();
  applyLayerGroupToggle(layers, isUngroup ? "ungroup" : "group");
  wppMutationListener?.();
  rebuildStage();
}

function handleWppKuipModifierShortcuts(
  ev: KeyboardEvent,
  viewportEl: HTMLElement,
  slides: WppSlideData[],
  activeSlideIndex: number,
  currentSlide: WppSlideData,
  rebuildStage: () => void,
  onSelectSlide: (idx: number) => void
): boolean {
  const isMod = ev.ctrlKey || ev.metaKey;
  const keyLow = ev.key.toLowerCase();
  if (ev.altKey && !isMod && (ev.key === "F5" || ev.key === "Enter")) {
    ev.preventDefault();
    launchSlideShowPresenterOverlay(slides, activeSlideIndex, false, false, true);
    return true;
  }
  if (!isMod || ev.altKey) return false;
  if (ev.key === "Enter" && !ev.shiftKey) {
    ev.preventDefault();
    launchSlideShowPresenterOverlay(slides, activeSlideIndex, false);
    return true;
  }
  if (isWppSlideEditingLocked()) return false;
  if ((keyLow === "m" && !ev.shiftKey) || (keyLow === "n" && ev.shiftKey)) {
    ev.preventDefault();
    wppBeforeMutateListener?.();
    const insertPos = Math.min(slides.length, activeSlideIndex + 1);
    slides.splice(insertPos, 0, createBlankNewSlide(slides.length + 1));
    wppMutationListener?.();
    syncSidebarAndSelectSlide(viewportEl, slides, insertPos, onSelectSlide);
    return true;
  }
  if (keyLow === "d" && ev.shiftKey) {
    ev.preventDefault();
    wppBeforeMutateListener?.();
    slides.splice(activeSlideIndex + 1, 0, cloneWppSlideWithFreshIds(currentSlide));
    wppMutationListener?.();
    syncSidebarAndSelectSlide(viewportEl, slides, activeSlideIndex + 1, onSelectSlide);
    return true;
  }
  if (keyLow === "g") {
    ev.preventDefault();
    executeViewportGroupKeyToggle(currentSlide, ev.shiftKey, rebuildStage);
    return true;
  }
  return false;
}

function handleWppUnselectedSlideDeckKeys(
  ev: KeyboardEvent,
  viewportEl: HTMLElement,
  slides: WppSlideData[],
  activeSlideIndex: number,
  onSelectSlide: (idx: number) => void
): boolean {
  if (ev.ctrlKey || ev.metaKey || ev.altKey) return false;
  if (ev.key === "ArrowUp" || ev.key === "ArrowLeft" || ev.key === "PageUp") {
    ev.preventDefault();
    onSelectSlide(Math.max(0, activeSlideIndex - 1));
    return true;
  }
  if (ev.key === "ArrowDown" || ev.key === "ArrowRight" || ev.key === "PageDown") {
    ev.preventDefault();
    onSelectSlide(Math.min(slides.length - 1, activeSlideIndex + 1));
    return true;
  }
  if (ev.key === "Home") { ev.preventDefault(); onSelectSlide(0); return true; }
  if (ev.key === "End") { ev.preventDefault(); onSelectSlide(Math.max(0, slides.length - 1)); return true; }
  if (isWppSlideEditingLocked()) return false;
  if (ev.key === "Enter") {
    ev.preventDefault();
    wppBeforeMutateListener?.();
    const pos = Math.min(slides.length, activeSlideIndex + 1);
    slides.splice(pos, 0, createBlankNewSlide(slides.length + 1));
    wppMutationListener?.();
    syncSidebarAndSelectSlide(viewportEl, slides, pos, onSelectSlide);
    return true;
  }
  if ((ev.key === "Delete" || ev.key === "Backspace") && slides.length > 1) {
    ev.preventDefault();
    wppBeforeMutateListener?.();
    slides.splice(activeSlideIndex, 1);
    wppMutationListener?.();
    syncSidebarAndSelectSlide(viewportEl, slides, Math.max(0, activeSlideIndex - 1), onSelectSlide);
    return true;
  }
  return false;
}

function handleWppEscapeTwoStage(
  ev: KeyboardEvent,
  viewportEl: HTMLElement,
  targetEl: HTMLElement | null,
  isEditingText: boolean,
  rebuildStage: () => void
): boolean {
  if (ev.key !== "Escape") return false;
  if (editingLayerId || targetEl?.dataset?.wppFreeEditable === "1") {
    ev.preventDefault();
    editingLayerId = "";
    targetEl?.blur?.();
    rebuildStage();
    viewportEl.focus?.({ preventScroll: true });
    return true;
  }
  if (isEditingText && targetEl) {
    ev.preventDefault();
    targetEl.blur?.();
    viewportEl.focus?.({ preventScroll: true });
    return true;
  }
  if (!isEditingText && (selectedLayerId || selectedLayerIds.size > 0)) {
    ev.preventDefault();
    selectWppStageLayers([]);
    wppContextListener?.([], false);
    rebuildStage();
    viewportEl.focus?.({ preventScroll: true });
    return true;
  }
  return false;
}

function handleSelectedLayerDeleteOrNudgeKey(ev: KeyboardEvent, currentSlide: WppSlideData, rebuildStage: () => void): void {
  if (isWppSlideEditingLocked()) return;
  if (ev.key === "Delete" || ev.key === "Backspace") {
    if (resolveTargetLayersForArrange(currentSlide.stageLayers ?? []).length === 0) return;
    ev.preventDefault();
    wppBeforeMutateListener?.();
    deleteSelectedOrGroupedLayers(currentSlide);
    wppMutationListener?.();
    rebuildStage();
    return;
  }
  const nudgeMap: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  const dir = nudgeMap[ev.key];
  if (dir && resolveTargetLayersForArrange(currentSlide.stageLayers ?? []).length > 0) {
    ev.preventDefault();
    wppBeforeMutateListener?.();
    nudgeSelectedOrGroupedLayers(currentSlide, dir[0] * (ev.shiftKey ? 10 : 2), dir[1] * (ev.shiftKey ? 10 : 2));
    wppMutationListener?.();
    rebuildStage();
  }
}

function bindWppViewportKeyboardShortcuts(
  viewportEl: HTMLElement,
  slides: WppSlideData[],
  activeSlideIndex: number,
  currentSlide: WppSlideData,
  rebuildStage: () => void,
  onSelectSlide: (idx: number) => void
): void {
  viewportEl.addEventListener("keydown", (ev) => {
    const targetEl = ev.target as HTMLElement | null;
    const isEditingText = targetEl?.tagName === "INPUT" || targetEl?.tagName === "TEXTAREA" || Boolean(targetEl?.isContentEditable);
    if (handleWppEscapeTwoStage(ev, viewportEl, targetEl, isEditingText, rebuildStage)) return;
    if (ev.key === "F5" && !ev.altKey) {
      ev.preventDefault();
      launchSlideShowPresenterOverlay(slides, ev.shiftKey ? activeSlideIndex : 0, false);
      return;
    }
    if (!isEditingText && ev.key === "F2" && selectedLayerId) {
      ev.preventDefault();
      enterWppLayerTextEditing(selectedLayerId);
      return;
    }
    if (!isEditingText && (ev.ctrlKey || ev.metaKey) && !ev.altKey && !ev.shiftKey && ev.key.toLowerCase() === "a") {
      if (activeWppViewMode !== "sorter" && (currentSlide.stageLayers?.length ?? 0) > 0) {
        ev.preventDefault();
        applySelectAllStageLayers(currentSlide, "selectall");
        rebuildStage();
        return;
      }
    }
    if (!isEditingText && handleWppKuipModifierShortcuts(ev, viewportEl, slides, activeSlideIndex, currentSlide, rebuildStage, onSelectSlide)) return;
    if (!isEditingText && handleWppClipboardAndDuplicateKeys(ev, viewportEl, slides, activeSlideIndex, currentSlide, rebuildStage, onSelectSlide)) return;
    if (isEditingText) return;
    const hasLayerSel = activeWppViewMode !== "sorter" && Boolean(selectedLayerId || selectedLayerIds.size > 0);
    if (!hasLayerSel) {
      handleWppUnselectedSlideDeckKeys(ev, viewportEl, slides, activeSlideIndex, onSelectSlide);
      return;
    }
    handleSelectedLayerDeleteOrNudgeKey(ev, currentSlide, rebuildStage);
  });
}

function buildSlideSorterGridView(
  slides: WppSlideData[],
  activeSlideIndex: number,
  onSelectSlide: (idx: number) => void
): HTMLElement {
  const grid = Object.assign(document.createElement("div"), { className: "wpp-slide-sorter-grid" });
  grid.style.cssText = "display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:18px;padding:24px;flex:1;overflow:auto;background:var(--canvas-bg, #f1f5f9);align-content:start;";
  slides.forEach((slide, idx) => {
    const isHit = isWppFindOpen && hasSlideKeywordMatch(slide, wppSearchKeyword);
    const card = Object.assign(document.createElement("div"), {
      className: idx === activeSlideIndex ? "wpp-sorter-card active" : "wpp-sorter-card"
    });
    if (isHit) card.classList.add("is-search-hit");
    card.dataset.slideIndex = String(idx);
    const borderCol = idx === activeSlideIndex ? "#d93026" : isHit ? "#f97316" : "var(--border-color, #cbd5e1)";
    const effBg = slide.themeBgColor ?? slideMasterConfig.themeBgColor ?? "#ffffff";
    const effFont = slide.fontFamily ?? slideMasterConfig.fontFamily;
    const isDarkSlideBg = effBg === "#1e293b";
    const effCol = slide.textColor ?? slideMasterConfig.textColor ?? (isDarkSlideBg ? "#f8fafc" : "#0f172a");
    card.style.cssText = `background:${effBg};color:${effCol};border:2px solid ${borderCol};border-radius:8px;padding:14px;min-height:142px;cursor:pointer;opacity:${slide.isHidden ? "0.48" : "1"};box-shadow:${isHit ? "0 0 0 2px #f97316" : "0 4px 12px rgba(15,23,42,0.14)"};display:flex;flex-direction:column;justify-content:space-between;${effFont ? `font-family:"${effFont}",sans-serif;` : ""}`;
    const bodyBox = document.createElement("div");
    const hEl = Object.assign(document.createElement("div"), { textContent: slide.headline });
    hEl.style.cssText = `font-weight:700;font-size:13px;margin-bottom:6px;color:${effCol};`;
    const subEl = Object.assign(document.createElement("div"), { textContent: slide.subtitle });
    subEl.style.cssText = "font-size:11px;color:#ec5b2b;margin-bottom:6px;";
    bodyBox.append(hEl, subEl);
    const sorterThumbImg = createLazySlideThumbImage(slide);
    if (sorterThumbImg) bodyBox.appendChild(sorterThumbImg);
    const metaBar = document.createElement("div");
    metaBar.style.cssText = `display:flex;justify-content:space-between;font-size:11px;color:${isDarkSlideBg ? "#94a3b8" : "#475569"};border-top:1px solid ${isDarkSlideBg ? "#334155" : "#cbd5e1"};padding-top:6px;`;
    const badges = [slide.isHidden ? `🚫 ${t("wpp.sorter.hiddenBadge")}` : "", slide.transitionType && slide.transitionType !== "none" ? `✨ ${slide.transitionType}` : ""].filter(Boolean).join(" · ");
    metaBar.append(Object.assign(document.createElement("span"), { textContent: `#${idx + 1}` }), Object.assign(document.createElement("span"), { textContent: badges }));
    card.append(bodyBox, metaBar);
    bindSlideDragReorderEvents(card, slides, idx, activeSlideIndex, onSelectSlide);
    bindSlideThumbSelectionAndContext(card, slides, idx, onSelectSlide);
    card.addEventListener("dblclick", () => { activeWppViewMode = "normal"; onSelectSlide(idx); });
    grid.appendChild(card);
  });
  return grid;
}

function buildNotesInputBar(currentSlide: WppSlideData): HTMLTextAreaElement {
  const notesInput = Object.assign(document.createElement("textarea"), {
    id: "wo-wpp-notes-input",
    className: "et-formula-input",
    value: currentSlide.speakerNotes,
    placeholder: t("wpp.notes.placeholder"),
    readOnly: isWppSlideEditingLocked()
  });
  notesInput.setAttribute?.("rows", "2");
  notesInput.style.cssText =
    "min-height:44px;max-height:112px;resize:vertical;border-radius:0;border-left:none;border-right:none;line-height:1.4;padding:6px 10px;font-family:inherit;";
  const rejectNotesMutateIfLocked = (ev: Event): boolean => {
    notesInput.readOnly = isWppSlideEditingLocked();
    if (!notesInput.readOnly) return false;
    ev.preventDefault();
    notesInput.value = currentSlide.speakerNotes;
    showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
    return true;
  };
  notesInput.addEventListener("focus", () => {
    notesInput.readOnly = isWppSlideEditingLocked();
    if (!notesInput.readOnly) wppBeforeMutateListener?.();
  });
  notesInput.addEventListener("beforeinput", (ev) => { rejectNotesMutateIfLocked(ev); });
  notesInput.addEventListener("paste", (ev) => { rejectNotesMutateIfLocked(ev); });
  notesInput.addEventListener("drop", (ev) => { rejectNotesMutateIfLocked(ev); });
  notesInput.addEventListener("input", (ev) => {
    if (rejectNotesMutateIfLocked(ev)) return;
    currentSlide.demoSlideKey = undefined;
    currentSlide.speakerNotes = notesInput.value;
    wppMutationListener?.();
  });
  return notesInput;
}

export function triggerGlobalWppSlideShow(
  slides: WppSlideData[],
  activeSlideIndex: number,
  fromCurrent: boolean
): void {
  launchSlideShowPresenterOverlay(slides, fromCurrent ? activeSlideIndex : 0, false);
}

function restoreWppViewportFocusAfterRebuild(viewportEl: HTMLElement, wasInsideStage: boolean): void {
  if (editingLayerId || !viewportEl.isConnected || typeof document === "undefined") return;
  const curActive = document.activeElement;
  if (wasInsideStage || curActive === document.body || curActive === null) {
    viewportEl.focus({ preventScroll: true });
  }
}

export function renderWppPresentationCanvas(
  slides: WppSlideData[],
  activeSlideIndex: number,
  onSelectSlide: (idx: number) => void,
  onContextChange?: (tabIds: string[], shouldRaise: boolean) => void,
  onMutate?: () => void,
  onBeforeMutate?: () => void
): HTMLElement {
  void ensureUiEntriesMenusLoaded();
  [wppContextListener, wppMutationListener, wppBeforeMutateListener] = [onContextChange, onMutate, onBeforeMutate];
  setWppDeepMutationNotifier(onMutate);
  slides.forEach((slideItem) => refreshDemoSlideLocale(slideItem));
  const currentSlide = slides[activeSlideIndex] ?? slides[0];
  activeRenderedSlideRef = currentSlide;
  syncSlideTypographyToRibbon(currentSlide);

  const viewportEl = Object.assign(document.createElement("div"), { className: "wpp-viewport", tabIndex: 0 });
  if (activeWppViewMode === "sorter") {
    viewportEl.appendChild(buildSlideSorterGridView(slides, activeSlideIndex, onSelectSlide));
    bindWppViewportKeyboardShortcuts(viewportEl, slides, activeSlideIndex, currentSlide, () => onSelectSlide(activeSlideIndex), onSelectSlide);
    return viewportEl;
  }
  viewportEl.appendChild(buildSlideSidebar(slides, activeSlideIndex, onSelectSlide));
  const rightColumn = document.createElement("div");
  rightColumn.style.cssText = "display:flex;flex-direction:column;flex:1;overflow:hidden;";
  rightColumn.appendChild(buildWppFindBar(slides, activeSlideIndex, onSelectSlide));
  const stageRow = document.createElement("div");
  stageRow.style.cssText = "display:flex;flex:1;overflow:hidden;";
  const stageArea = Object.assign(document.createElement("div"), { className: "wpp-stage-area" });
  const rebuildStage = (): void => {
    const activeBefore = typeof document !== "undefined" ? document.activeElement : null;
    const wasInsideStage = Boolean(
      activeBefore && (activeBefore === viewportEl || (typeof stageArea.contains === "function" && stageArea.contains(activeBefore)))
    );
    stageArea.innerHTML = "";
    const stageEl = createSlideStageElement(slides, activeSlideIndex, currentSlide, onSelectSlide, rebuildStage);
    if (wppZoomPercent !== 100) stageEl.style.cssText += `;transform:scale(${wppZoomPercent / 100});transform-origin:center top;`;
    stageArea.appendChild(stageEl);
    stageRow.querySelector("#wo-wpp-task-pane")?.remove();
    if (isWppTaskPaneVisible()) stageRow.appendChild(buildWppTaskPaneElement(slides, activeSlideIndex, rebuildStage));
    restoreWppViewportFocusAfterRebuild(viewportEl, wasInsideStage);
  };
  stageRow.appendChild(stageArea);
  wppStageRebuildHook = rebuildStage;
  rebuildStage();
  bindWppViewportKeyboardShortcuts(viewportEl, slides, activeSlideIndex, currentSlide, rebuildStage, onSelectSlide);
  rightColumn.append(stageRow, buildNotesInputBar(currentSlide));
  viewportEl.appendChild(rightColumn);
  return viewportEl;
}

function applySelectedTableStructureCommand(curSlide: WppSlideData, normCmd: string, payloadValue?: string): boolean {
  if (!selectedLayerId) return false;
  const layer = (curSlide.stageLayers ?? []).find((ly) => ly.layerId === selectedLayerId && ly.layerKind === "table");
  if (!layer || !layer.tableMatrix || layer.tableMatrix.length === 0) return false;
  const colCount = Math.max(1, layer.tableMatrix[0]?.length ?? 1);
  if (normCmd.startsWith("insertrowsabove") || normCmd === "insertrowaboveintabletooltab") {
    insertWppTableRowUnified(layer, focusedTableCell.row, "above");
    return true;
  }
  if (normCmd.startsWith("insertrowsbelow") || normCmd === "insertrowbelowintabletooltab") {
    insertWppTableRowUnified(layer, focusedTableCell.row, "below");
    return true;
  }
  if (normCmd.startsWith("insertcolumnsleft") || normCmd === "insertcolumnleftintabletooltab") {
    const colHdr = isEnglishLocale() ? `Col ${colCount + 1}` : `列 ${colCount + 1}`;
    insertWppTableColUnified(layer, focusedTableCell.col, "left", colHdr);
    return true;
  }
  if (normCmd.startsWith("insertcolumnsright") || normCmd === "insertcolumnrightintabletooltab") {
    const colHdr = isEnglishLocale() ? `Col ${colCount + 1}` : `列 ${colCount + 1}`;
    insertWppTableColUnified(layer, focusedTableCell.col, "right", colHdr);
    return true;
  }
  if (normCmd.includes("deleterows") || normCmd.startsWith("rbdeleterows") || normCmd === "deletecellsintabletooltab") {
    return deleteWppTableRowUnified(layer, focusedTableCell.row);
  }
  if (normCmd.includes("deletecolumns")) {
    return deleteWppTableColUnified(layer, focusedTableCell.col);
  }
  if (normCmd === "mergecells") {
    const explicitRange = payloadValue && !payloadValue.includes("|") ? payloadValue.trim() : undefined;
    return mergeWppTableCellsUnified(layer, focusedTableCell.row, focusedTableCell.col, explicitRange);
  }
  if (normCmd === "splitcellsintabletooltab") {
    const splitHdr = isEnglishLocale() ? `Split ${colCount + 1}` : `拆分列 ${colCount + 1}`;
    splitWppTableCellUnified(layer, focusedTableCell.row, focusedTableCell.col, splitHdr);
    return true;
  }
  return false;
}

function isHorizontalTextAlignMatch(normCmd: string, dir: "left" | "center" | "right"): boolean {
  return normCmd.includes(`align${dir}`) || normCmd === `paragraph${dir}` || normCmd === dir;
}

function applySingleLayerTypographyProp(targetLayer: WppStageLayer, normCmd: string, payloadValue?: string, toggleState?: boolean): boolean {
  if ((normCmd.includes("picturerecolor") || normCmd === "picture_color") && targetLayer.layerKind === "picture") {
    targetLayer.recolorHex = payloadValue && payloadValue !== "transparent" ? payloadValue : undefined;
    return true;
  }
  if (normCmd.includes("fontname") && payloadValue) { targetLayer.fontFamily = payloadValue; return true; }
  if (normCmd === "bold") { targetLayer.isBold = toggleState ?? !(targetLayer.isBold ?? true); return true; }
  if (normCmd === "italic") { targetLayer.isItalic = toggleState ?? !targetLayer.isItalic; return true; }
  if (normCmd.includes("underline")) { targetLayer.isUnderline = toggleState ?? !targetLayer.isUnderline; return true; }
  if (normCmd.includes("strike")) { targetLayer.isStrikethrough = toggleState ?? !targetLayer.isStrikethrough; return true; }
  if (normCmd.includes("shadow")) { targetLayer.hasTextShadow = toggleState ?? !targetLayer.hasTextShadow; return true; }
  if (normCmd.includes("fontcolor") && payloadValue) { targetLayer.textColor = payloadValue; return true; }
  if ((normCmd.includes("fill") || normCmd.includes("shading")) && payloadValue) { targetLayer.fillHex = payloadValue; return true; }
  if ((normCmd.includes("line") || normCmd.includes("border") || normCmd.includes("outline")) && payloadValue) { targetLayer.borderHex = payloadValue; return true; }
  if (isHorizontalTextAlignMatch(normCmd, "left")) { targetLayer.textAlign = "left"; return true; }
  if (isHorizontalTextAlignMatch(normCmd, "center")) { targetLayer.textAlign = "center"; return true; }
  if (isHorizontalTextAlignMatch(normCmd, "right")) { targetLayer.textAlign = "right"; return true; }
  if (normCmd.includes("increasefont") || normCmd.includes("decreasefont")) {
    const basePt = targetLayer.fontSizePt ?? (targetLayer.layerKind === "table" ? 11 : 12);
    targetLayer.fontSizePt = computeSteppedFontSizePt(basePt, normCmd.includes("increasefont"), MAX_WPP_FONT_SIZE_PT);
    return true;
  }
  if (normCmd === "fontsize" && payloadValue !== undefined) {
    const parsed = validateAndParseFontSizeInput(payloadValue, MAX_WPP_FONT_SIZE_PT);
    if (parsed.isValid) targetLayer.fontSizePt = parsed.ptValue;
    return true;
  }
  return false;
}

function applySelectedLayerTypography(curSlide: WppSlideData, normCmd: string, payloadValue?: string): boolean {
  const targets = resolveTargetLayersForArrange(curSlide.stageLayers ?? []);
  if (targets.length === 0) return false;
  const primary = targets.find((ly) => ly.layerId === selectedLayerId) ?? targets[0]!;
  const toggleFlag =
    normCmd === "bold" ? !(primary.isBold ?? true) :
    normCmd === "italic" ? !primary.isItalic :
    normCmd.includes("underline") ? !primary.isUnderline :
    normCmd.includes("strike") ? !primary.isStrikethrough :
    normCmd.includes("shadow") ? !primary.hasTextShadow : undefined;
  let didApply = false;
  for (const ly of targets) {
    if (applySingleLayerTypographyProp(ly, normCmd, payloadValue, toggleFlag)) didApply = true;
  }
  return didApply;
}

function applySlideTypographyCommand(
  curSlide: WppSlideData,
  normCmd: string,
  payloadValue?: string
): boolean {
  if (applySelectedLayerTypography(curSlide, normCmd, payloadValue)) return true;
  if (normCmd.includes("fontname") && payloadValue) { curSlide.fontFamily = payloadValue; return true; }
  if (normCmd === "fontsize" && payloadValue !== undefined) {
    const parsed = validateAndParseFontSizeInput(payloadValue, MAX_WPP_FONT_SIZE_PT);
    if (!parsed.isValid) {
      showNativeDialogModal(t("wpp.dialog.title"), `<p>${parsed.errorMessage}</p>`);
      return true;
    }
    curSlide.bodyFontSizePt = parsed.ptValue;
    return true;
  }
  if (normCmd.includes("increasefont") || normCmd.includes("decreasefont")) {
    const basePt = curSlide.bodyFontSizePt ?? DEFAULT_WPP_BODY_PT;
    curSlide.bodyFontSizePt = computeSteppedFontSizePt(basePt, normCmd.includes("increasefont"), MAX_WPP_FONT_SIZE_PT);
    return true;
  }
  if (normCmd === "bold") { curSlide.isBold = !curSlide.isBold; return true; }
  if (normCmd === "italic") { curSlide.isItalic = !curSlide.isItalic; return true; }
  if (normCmd.includes("underline")) { curSlide.isUnderline = !curSlide.isUnderline; return true; }
  if (normCmd.includes("strike")) { curSlide.isStrikethrough = !curSlide.isStrikethrough; return true; }
  if (normCmd.includes("shadow")) { curSlide.hasTextShadow = !curSlide.hasTextShadow; return true; }
  if (normCmd.includes("fontcolor") && payloadValue) { curSlide.textColor = payloadValue; return true; }
  if (isHorizontalTextAlignMatch(normCmd, "left")) { curSlide.textAlign = "left"; return true; }
  if (isHorizontalTextAlignMatch(normCmd, "center")) { curSlide.textAlign = "center"; return true; }
  if (isHorizontalTextAlignMatch(normCmd, "right")) { curSlide.textAlign = "right"; return true; }
  return false;
}

function triggerSlidePictureUpload(curSlide: WppSlideData, nextOffset: number): void {
  const originSlidesRef = curSlide;
  const originEpoch = getWppTabSessionEpoch();
  const fileInput = document.createElement("input");
  fileInput.type = "file";
  fileInput.accept = "image/*";
  fileInput.addEventListener("change", () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.addEventListener("load", () => {
      if (originEpoch !== getWppTabSessionEpoch()) return;
      const dataUrl = typeof reader.result === "string" ? reader.result : "";
      if (!dataUrl || isWppSlideEditingLocked()) return;
      wppBeforeMutateListener?.();
      const newId = `layer-pic-${Date.now()}`;
      originSlidesRef.stageLayers = originSlidesRef.stageLayers ?? [];
      originSlidesRef.stageLayers.push({
        layerId: newId,
        layerKind: "picture",
        leftPx: 120 + nextOffset,
        topPx: 140 + nextOffset,
        widthPx: 240,
        heightPx: 160,
        imageUrl: dataUrl,
        borderHex: undefined
      });
      selectWppStageLayers([newId]);
      wppContextListener?.(["CT_PictureTool"], false);
      wppMutationListener?.();
      wppStageRebuildHook?.();
    });
    reader.readAsDataURL(file);
  });
  fileInput.click();
}

function insertSlideTableLayer(curSlide: WppSlideData, nextOffset: number, payloadValue?: string): void {
  const dimMatch = (payloadValue ?? "").trim().match(/^(\d+)\s*[xX×]\s*(\d+)$/);
  const rows = dimMatch ? Math.max(1, Math.min(20, Number.parseInt(dimMatch[1], 10))) : 2;
  const cols = dimMatch ? Math.max(1, Math.min(12, Number.parseInt(dimMatch[2], 10))) : 2;
  const isEn = isEnglishLocale();
  const matrix: string[][] = Array.from({ length: rows }, (_unusedRow, rowIdx) =>
    Array.from({ length: cols }, (_unusedCol, colIdx) => (rowIdx === 0 ? (isEn ? `Col ${colIdx + 1}` : `列 ${colIdx + 1}`) : ""))
  );
  const newId = `layer-tbl-${Date.now()}`;
  curSlide.stageLayers = curSlide.stageLayers ?? [];
  curSlide.stageLayers.push({
    layerId: newId,
    layerKind: "table",
    leftPx: 80 + nextOffset,
    topPx: 220 + nextOffset,
    widthPx: Math.max(240, cols * 110),
    heightPx: Math.max(76, rows * 36),
    tableMatrix: matrix,
    fillHex: "#ffffff",
    borderHex: "#cbd5e1"
  });
  selectWppStageLayers([newId]);
  wppContextListener?.(["CT_TableTool", "CT_DesignTable"], false);
}

function isObjectPropertyEditCmd(normCmd: string): boolean {
  return (
    normCmd.includes("crop") ||
    normCmd.includes("reset") ||
    normCmd.includes("contrast") ||
    normCmd.includes("bright") ||
    normCmd.includes("rotate") ||
    normCmd.includes("height") ||
    normCmd.includes("width") ||
    normCmd.includes("style") ||
    normCmd.includes("layout") ||
    normCmd.includes("element") ||
    normCmd.includes("design") ||
    normCmd.includes("border") ||
    normCmd.includes("shading") ||
    normCmd.includes("delete") ||
    normCmd.includes("merge") ||
    normCmd.includes("split") ||
    normCmd.includes("align") ||
    normCmd.includes("fill")
  );
}

function applySlideLayerInsertCommand(curSlide: WppSlideData, normCmd: string, payloadValue?: string): boolean {
  if (isObjectPropertyEditCmd(normCmd)) return false;
  curSlide.stageLayers = curSlide.stageLayers ?? [];
  const nextOffset = (curSlide.stageLayers.length % 5) * 24;
  if (normCmd.includes("insertpicture") || normCmd === "picture" || normCmd.includes("picturefromfile")) {
    triggerSlidePictureUpload(curSlide, nextOffset);
    return true;
  }
  if (normCmd === "inserttable" || normCmd === "inserttablepalette" || normCmd === "rbdatatable" || normCmd === "table" || normCmd === "rbtable") {
    insertSlideTableLayer(curSlide, nextOffset, payloadValue);
    return true;
  }
  const isShapeCmd =
    normCmd.includes("insertshape") || normCmd === "dynamicshapeinhometab" || normCmd === "shape" || normCmd.startsWith("shape_") || normCmd.includes("connector");
  if (isShapeCmd || normCmd.includes("textbox") || normCmd.includes("chart") || normCmd.includes("smartart") || normCmd.includes("equation") || normCmd.includes("omath")) {
    const newId = `layer-shp-${Date.now()}`;
    const isTxtBox = normCmd.includes("textbox");
    const inferred = isTxtBox ? { shapePreset: "rect" as WppShapePreset } : inferWppShapePresetFromCommand(normCmd, payloadValue);
    const isConn = Boolean(inferred.isConnector);
    curSlide.stageLayers.push({
      layerId: newId,
      layerKind: isTxtBox ? "textbox" : "shape",
      shapePreset: inferred.shapePreset,
      ...(isConn ? { isConnector: true, headEndType: inferred.headEndType, tailEndType: inferred.tailEndType } : {}),
      leftPx: 90 + nextOffset,
      topPx: 250 + nextOffset,
      widthPx: isConn ? 220 : 290,
      heightPx: isConn ? 48 : 68,
      textContent: isConn ? "" : t("wpp.layer.newFreeLayerText"),
      demoLayerKey: isConn ? undefined : "newFreeLayer",
      fillHex: isConn ? "transparent" : "#eff6ff",
      borderHex: "#3662ec"
    });
    selectWppStageLayers([newId]);
    wppContextListener?.(["CT_DrawingTool", "CT_TextTool"], false);
    return true;
  }
  return false;
}

function createBlankNewSlide(nextNum: number): WppSlideData {
  return {
    slideId: `slide-${nextNum}`,
    demoSlideKey: "newSlide",
    demoSlideNumber: nextNum,
    headline: t("wpp.deck.newSlideHeadline", { index: nextNum }),
    subtitle: t("wpp.deck.newSlideSubtitle"),
    bullets: [t("wpp.deck.newSlideBullet1"), t("wpp.deck.newSlideBullet2")],
    speakerNotes: t("wpp.deck.newSlideNotes", { index: nextNum })
  };
}

function handleDeckOrLayerClipboardCmd(
  slides: WppSlideData[],
  activeIndex: number,
  curSlide: WppSlideData,
  normCmd: string
): number | null {
  const activeTargets = resolveTargetLayersForArrange(curSlide.stageLayers ?? []);
  if (normCmd === "copy" || normCmd === "cut") {
    if (activeTargets.length > 0) {
      copiedLayersSnapshot = JSON.parse(JSON.stringify(activeTargets)) as WppStageLayer[];
      copiedSlideSnapshot = null;
      if (normCmd === "cut") deleteSelectedOrGroupedLayers(curSlide);
      return activeIndex;
    }
    copiedSlideSnapshot = JSON.parse(JSON.stringify(curSlide)) as WppSlideData;
    copiedLayersSnapshot = [];
    if (normCmd === "cut" && slides.length > 1) {
      slides.splice(activeIndex, 1);
      return Math.max(0, activeIndex - 1);
    }
    showCommandExecutionToast(t("wpp.toast.slideCopied"));
    return activeIndex;
  }
  if (normCmd.includes("paste")) {
    if (copiedLayersSnapshot.length > 0) {
      cloneAndInsertWppLayersOrSlide(copiedLayersSnapshot, undefined, slides, activeIndex, curSlide);
      return activeIndex;
    }
    if (copiedSlideSnapshot) {
      const outcome = cloneAndInsertWppLayersOrSlide([], copiedSlideSnapshot, slides, activeIndex, curSlide);
      return outcome.nextSlideIndex;
    }
  }
  if (normCmd === "duplicate") {
    const outcome = cloneAndInsertWppLayersOrSlide(activeTargets, activeTargets.length > 0 ? undefined : curSlide, slides, activeIndex, curSlide);
    return outcome.nextSlideIndex;
  }
  return null;
}

function applyDeckLifecycleCommand(
  slides: WppSlideData[],
  activeIndex: number,
  curSlide: WppSlideData,
  normCmd: string
): number | null {
  const clipIdx = handleDeckOrLayerClipboardCmd(slides, activeIndex, curSlide, normCmd);
  if (clipIdx !== null) return clipIdx;
  if (normCmd.includes("duplicateslide") || normCmd === "newfromduplicate") {
    const dupSlide = cloneWppSlideWithFreshIds(curSlide);
    slides.splice(activeIndex + 1, 0, dupSlide);
    return activeIndex + 1;
  }
  if (normCmd === "skipslide" || normCmd === "hideslide") { curSlide.isHidden = !curSlide.isHidden; return activeIndex; }
  if (!normCmd.includes("replacelayout") && (normCmd.includes("newslide") || normCmd.includes("insertslide") || normCmd.includes("generateslide"))) {
    const insertPos = Math.min(slides.length, activeIndex + 1);
    slides.splice(insertPos, 0, createBlankNewSlide(slides.length + 1));
    return insertPos;
  }
  const hasLayerSel = Boolean(selectedLayerId || selectedLayerIds.size > 0);
  if ((normCmd === "delete" || normCmd === "deleteshape") && hasLayerSel) {
    deleteSelectedOrGroupedLayers(curSlide);
    return activeIndex;
  }
  if ((normCmd === "deleteslide" || (normCmd === "delete" && !hasLayerSel)) && slides.length > 1) {
    slides.splice(activeIndex, 1);
    return Math.max(0, activeIndex - 1);
  }
  return null;
}

function applyThmxToAllSlides(slides: WppSlideData[], themeId: string): void {
  const thmx = findOfficialThmxById(themeId);
  slideMasterConfig.themeBgColor = thmx.colors.lt2;
  slideMasterConfig.textColor = thmx.colors.dk1;
  slideMasterConfig.fontFamily = thmx.majorFont;
  slides.forEach((sld) => {
    sld.themeBgColor = thmx.colors.lt2;
    sld.textColor = thmx.colors.dk1;
    sld.fontFamily = thmx.majorFont;
    (sld.stageLayers ?? []).forEach((ly) => {
      ly.borderHex = thmx.colors.accent1;
      ly.fillHex = `${thmx.colors.accent1}1c`;
    });
  });
}

function insertOfficialWordArtLayer(curSlide: WppSlideData, payloadValue?: string): void {
  void ensureWordArtAndSegmentLoaded();
  const typeId = Number.parseInt(payloadValue ?? "1", 10) || 1;
  curSlide.stageLayers = curSlide.stageLayers ?? [];
  const newId = `layer-wa-${Date.now()}`;
  curSlide.stageLayers.push({
    layerId: newId,
    layerKind: "textbox",
    leftPx: 140,
    topPx: 230,
    widthPx: 380,
    heightPx: 82,
    textContent: t("wpp.layer.wordArtDefaultText", { id: typeId }),
    demoLayerKey: "wordArt",
    fillHex: "transparent",
    borderHex: "rgba(54,98,236,0.35)",
    wordArtTypeId: typeId
  });
  selectWppStageLayers([newId]);
  wppContextListener?.(["CT_TextTool", "CT_DrawingTool"], false);
}

function resolveTargetLayersForArrange(layers: WppStageLayer[]): WppStageLayer[] {
  if (selectedLayerIds.size > 1) {
    const pickedGroups = new Set<string>();
    for (const ly of layers) {
      if (selectedLayerIds.has(ly.layerId) && ly.groupId) pickedGroups.add(ly.groupId);
    }
    return layers.filter((ly) => selectedLayerIds.has(ly.layerId) || Boolean(ly.groupId && pickedGroups.has(ly.groupId)));
  }
  const singleId = selectedLayerId || Array.from(selectedLayerIds)[0] || "";
  const single = layers.find((ly) => ly.layerId === singleId);
  if (!single) return [];
  if (single.groupId) return layers.filter((ly) => ly.groupId === single.groupId);
  return [single];
}

function deleteSelectedOrGroupedLayers(curSlide: WppSlideData): boolean {
  const layers = curSlide.stageLayers ?? [];
  const targets = resolveTargetLayersForArrange(layers);
  if (targets.length === 0) return false;
  const removeIds = new Set(targets.map((ly) => ly.layerId));
  curSlide.stageLayers = layers.filter((ly) => !removeIds.has(ly.layerId));
  selectedLayerId = "";
  selectedLayerIds.clear();
  return true;
}

function nudgeSelectedOrGroupedLayers(curSlide: WppSlideData, dx: number, dy: number): boolean {
  const targets = resolveTargetLayersForArrange(curSlide.stageLayers ?? []);
  if (targets.length === 0) return false;
  for (const ly of targets) {
    ly.leftPx = Math.max(MIN_BLEED_COORD_PX, ly.leftPx + dx);
    ly.topPx = Math.max(MIN_BLEED_COORD_PX, ly.topPx + dy);
  }
  return true;
}

function applyLayerEqualSizeCommand(targets: WppStageLayer[], cleanCmd: string): boolean {
  if (targets.length < 2) return false;
  const refLayer = targets.find((ly) => ly.layerId === selectedLayerId) ?? targets[0];
  if (cleanCmd.includes("equalheight")) {
    targets.forEach((ly) => { ly.heightPx = refLayer.heightPx; });
    return true;
  }
  if (cleanCmd.includes("equalwidth")) {
    targets.forEach((ly) => { ly.widthPx = refLayer.widthPx; });
    return true;
  }
  if (cleanCmd === "rbequalsize" || cleanCmd.includes("equalsize")) {
    targets.forEach((ly) => {
      ly.widthPx = refLayer.widthPx;
      ly.heightPx = refLayer.heightPx;
    });
    return true;
  }
  return false;
}

interface RigidArrangeUnit {
  members: WppStageLayer[];
  leftPx: number;
  topPx: number;
  widthPx: number;
  heightPx: number;
}

function buildRigidArrangeUnits(targets: readonly WppStageLayer[]): RigidArrangeUnit[] {
  const groupedMap = new Map<string, WppStageLayer[]>();
  const units: RigidArrangeUnit[] = [];
  for (const ly of targets) {
    if (!ly.groupId) {
      units.push({ members: [ly], leftPx: ly.leftPx, topPx: ly.topPx, widthPx: ly.widthPx, heightPx: ly.heightPx });
      continue;
    }
    let bucket = groupedMap.get(ly.groupId);
    if (!bucket) {
      bucket = [];
      groupedMap.set(ly.groupId, bucket);
    }
    bucket.push(ly);
  }
  for (const members of groupedMap.values()) {
    const minLeft = Math.min(...members.map((mItem) => mItem.leftPx));
    const minTop = Math.min(...members.map((mItem) => mItem.topPx));
    const maxRight = Math.max(...members.map((mItem) => mItem.leftPx + mItem.widthPx));
    const maxBottom = Math.max(...members.map((mItem) => mItem.topPx + mItem.heightPx));
    units.push({ members, leftPx: minLeft, topPx: minTop, widthPx: maxRight - minLeft, heightPx: maxBottom - minTop });
  }
  return units;
}

function shiftRigidUnitTo(unit: RigidArrangeUnit, nextLeft?: number, nextTop?: number): void {
  const dx = nextLeft !== undefined ? nextLeft - unit.leftPx : 0;
  const dy = nextTop !== undefined ? nextTop - unit.topPx : 0;
  for (const member of unit.members) {
    if (dx !== 0) member.leftPx = Math.round(member.leftPx + dx);
    if (dy !== 0) member.topPx = Math.round(member.topPx + dy);
  }
  if (nextLeft !== undefined) unit.leftPx = nextLeft;
  if (nextTop !== undefined) unit.topPx = nextTop;
}

function applyLayerDistributeCommand(
  units: RigidArrangeUnit[],
  cleanCmd: string,
  minX: number,
  maxX: number,
  minY: number,
  maxY: number
): boolean {
  if (units.length < 3) return false;
  if (cleanCmd.includes("distributehori")) {
    const sorted = [...units].sort((leftU, rightU) => leftU.leftPx - rightU.leftPx);
    const totalW = sorted.reduce((acc, item) => acc + item.widthPx, 0);
    const gap = (maxX - minX - totalW) / (sorted.length - 1);
    let cursorX = minX;
    for (const unit of sorted) { shiftRigidUnitTo(unit, Math.round(cursorX), undefined); cursorX += unit.widthPx + gap; }
    return true;
  }
  if (cleanCmd.includes("distributevert")) {
    const sorted = [...units].sort((topU, bottomU) => topU.topPx - bottomU.topPx);
    const totalH = sorted.reduce((acc, item) => acc + item.heightPx, 0);
    const gap = (maxY - minY - totalH) / (sorted.length - 1);
    let cursorY = minY;
    for (const unit of sorted) { shiftRigidUnitTo(unit, undefined, Math.round(cursorY)); cursorY += unit.heightPx + gap; }
    return true;
  }
  return false;
}

function applyLayerAlignOrDistribute(layers: WppStageLayer[], normCmd: string): boolean {
  const targets = resolveTargetLayersForArrange(layers);
  if (targets.length === 0) return false;
  const clean = normCmd.replace(/_/g, "");
  if (applyLayerEqualSizeCommand(targets, clean)) return true;
  const units = buildRigidArrangeUnits(targets);
  const stageW = slideMasterConfig.aspectRatio === "4:3" ? 720 : 960;
  const stageH = 540;
  const multiUnits = units.length > 1;
  const minX = multiUnits ? Math.min(...units.map((uItem) => uItem.leftPx)) : 0;
  const maxX = multiUnits ? Math.max(...units.map((uItem) => uItem.leftPx + uItem.widthPx)) : stageW;
  const minY = multiUnits ? Math.min(...units.map((uItem) => uItem.topPx)) : 0;
  const maxY = multiUnits ? Math.max(...units.map((uItem) => uItem.topPx + uItem.heightPx)) : stageH;
  if (clean === "drawalignleft" || clean === "alignselectedleft") { units.forEach((unit) => shiftRigidUnitTo(unit, minX, undefined)); return true; }
  if (clean === "drawaligncenter" || clean === "alignselectedcenter") { units.forEach((unit) => shiftRigidUnitTo(unit, Math.round((minX + maxX - unit.widthPx) / 2), undefined)); return true; }
  if (clean === "drawalignright" || clean === "alignselectedright") { units.forEach((unit) => shiftRigidUnitTo(unit, Math.max(0, maxX - unit.widthPx), undefined)); return true; }
  if (clean.includes("aligntop")) { units.forEach((unit) => shiftRigidUnitTo(unit, undefined, minY)); return true; }
  if (clean.includes("alignmiddle")) { units.forEach((unit) => shiftRigidUnitTo(unit, undefined, Math.round((minY + maxY - unit.heightPx) / 2))); return true; }
  if (clean.includes("alignbottom")) { units.forEach((unit) => shiftRigidUnitTo(unit, undefined, Math.max(0, maxY - unit.heightPx))); return true; }
  return applyLayerDistributeCommand(units, clean, minX, maxX, minY, maxY);
}

function applyLayerGroupToggle(layers: WppStageLayer[], normCmd: string): boolean {
  const targets = resolveTargetLayersForArrange(layers);
  return applyNestedGroupOrUngroupToggle(
    layers,
    targets,
    selectedLayerIds.size,
    normCmd,
    () => `grp_${Date.now()}_${nextWppCloneSeq++}`
  );
}

function applySelectAllStageLayers(curSlide: WppSlideData, normCmd: string): boolean {
  if (normCmd !== "selectallinhometab" && normCmd !== "selectall") return false;
  const layers = curSlide.stageLayers ?? [];
  selectedLayerIds.clear();
  for (const ly of layers) {
    if (ly.layerId) selectedLayerIds.add(ly.layerId);
  }
  selectedLayerId = layers[0]?.layerId ?? "";
  wppContextListener?.(resolveWppContextualTabsForLayer(layers[0]), false);
  return true;
}

function applyLayerRotateOrFlipCommand(layers: WppStageLayer[], normCmd: string): boolean {
  const targets = resolveTargetLayersForArrange(layers);
  if (targets.length === 0) return false;
  const clean = normCmd.replace(/_/g, "");
  const isRightRot =
    clean.includes("rotateright") ||
    clean === "rotate90" ||
    clean === "objectsrotate90" ||
    (clean.startsWith("objectsrotate") && clean.includes("right"));
  if (isRightRot) {
    targets.forEach((ly) => { ly.rotationDeg = ((ly.rotationDeg ?? 0) + 90) % 360; });
    return true;
  }
  if (clean.includes("rotateleft") || (clean.startsWith("objectsrotate") && clean.includes("left"))) {
    targets.forEach((ly) => { ly.rotationDeg = ((ly.rotationDeg ?? 0) + 270) % 360; });
    return true;
  }
  if (clean.includes("fliphorizontal")) {
    targets.forEach((ly) => { ly.flipX = !ly.flipX; });
    return true;
  }
  if (clean.includes("flipvertical")) {
    targets.forEach((ly) => { ly.flipY = !ly.flipY; });
    return true;
  }
  return false;
}

function applySelectedLayerArrangeAndTransform(curSlide: WppSlideData, normCmd: string): boolean {
  if (applySelectAllStageLayers(curSlide, normCmd)) return true;
  const layers = curSlide.stageLayers;
  if (!layers || (!selectedLayerId && selectedLayerIds.size === 0)) return false;
  if (
    applyLayerGroupToggle(layers, normCmd) ||
    applyLayerAlignOrDistribute(layers, normCmd) ||
    applyLayerRotateOrFlipCommand(layers, normCmd)
  ) {
    return true;
  }
  const targets = resolveTargetLayersForArrange(layers);
  if (applyRigidLayerZOrderCommand(layers, targets, normCmd)) {
    return true;
  }
  const layer = layers.find((ly) => ly.layerId === selectedLayerId) ?? targets[0];
  if (!layer) return false;
  if (normCmd.includes("changeshape")) {
    const order: WppShapePreset[] = ["rect", "roundRect", "oval", "triangle", "diamond", "star5", "rightArrow", "quadArrow", "flowchartProcess"];
    layer.shapePreset = order[(order.indexOf(layer.shapePreset ?? "rect") + 1) % order.length];
    return true;
  }
  return false;
}

function rescaleSlideLayersForAspectRatio(
  slides: WppSlideData[],
  prevRatio: "16:9" | "4:3",
  nextRatio: "16:9" | "4:3"
): void {
  if (prevRatio === nextRatio) return;
  const prevWidth = prevRatio === "4:3" ? 720 : 960;
  const nextWidth = nextRatio === "4:3" ? 720 : 960;
  const scaleX = nextWidth / prevWidth;
  for (const slideItem of slides) {
    for (const layer of slideItem.stageLayers ?? []) {
      const scaledWidth = Math.max(24, Math.round(layer.widthPx * scaleX));
      const scaledLeft = Math.round(layer.leftPx * scaleX);
      layer.widthPx = Math.min(scaledWidth, nextWidth);
      layer.leftPx = Math.max(0, Math.min(scaledLeft, nextWidth - layer.widthPx));
    }
  }
}

function setMasterAspectRatioCleanly(nextRatio: "16:9" | "4:3", slides?: WppSlideData[]): void {
  const prevRatio = slideMasterConfig.aspectRatio ?? "16:9";
  if (slides) rescaleSlideLayersForAspectRatio(slides, prevRatio, nextRatio);
  slideMasterConfig.aspectRatio = nextRatio;
  slideMasterConfig.sldCxEmu = undefined;
  slideMasterConfig.sldCyEmu = undefined;
  slideMasterConfig.emuPerPxX = undefined;
  slideMasterConfig.emuPerPxY = undefined;
}

function applySlideSizeCommand(slides: WppSlideData[], normCmd: string, payloadValue?: string): boolean {
  const combined = `${normCmd} ${(payloadValue ?? "").toLowerCase()}`;
  if (normCmd === "standscreen4:3" || combined.includes("standscreen4:3") || normCmd === "slidesize4:3") {
    setMasterAspectRatioCleanly("4:3", slides);
    return true;
  }
  if (normCmd === "widescreen16:9" || combined.includes("widescreen16:9") || normCmd === "slidesize16:9") {
    setMasterAspectRatioCleanly("16:9", slides);
    return true;
  }
  if (normCmd.includes("slidesize") || normCmd === "changeslideaspectratio" || normCmd === "customsize") {
    setMasterAspectRatioCleanly(slideMasterConfig.aspectRatio === "4:3" ? "16:9" : "4:3", slides);
    return true;
  }
  return false;
}

function isEnterSlideMasterCommand(normCmd: string): boolean {
  return (
    normCmd === "slidemaster" ||
    normCmd === "slidemasterview" ||
    normCmd === "slidemasterinviewtab" ||
    normCmd === "handoutmaster" ||
    normCmd === "notesmaster"
  );
}

function isCloseSlideMasterCommand(normCmd: string): boolean {
  return (
    normCmd === "closeslidemastertab" ||
    normCmd === "closeslidemaster" ||
    normCmd === "closemasterview" ||
    normCmd === "handoutmasterclose" ||
    normCmd === "notesmasterclose"
  );
}

function handleWppSlideShowAndRehearseCommand(
  slides: WppSlideData[],
  activeIndex: number,
  normCmd: string,
  payloadValue?: string
): boolean {
  if (normCmd.includes("rehearse") || normCmd.includes("playtiming")) {
    if (payloadValue && !payloadValue.includes("|")) {
      const nums = payloadValue.split(",").map((rawSeg) => Number.parseFloat(rawSeg.trim()));
      recordRehearsedSlideTimings(slides, nums);
    }
    if (typeof document !== "undefined") {
      const startFrom = normCmd.includes("curslide") ? activeIndex : 0;
      launchSlideShowPresenterOverlay(slides, startFrom, false, true);
    }
    return true;
  }
  if (normCmd.includes("frombeginning")) { launchSlideShowPresenterOverlay(slides, 0); return true; }
  if (normCmd.includes("presenterview")) {
    launchSlideShowPresenterOverlay(slides, activeIndex, false, false, true);
    return true;
  }
  if (!normCmd.includes("slidetransition") && (normCmd.includes("slideshow") || normCmd.includes("fromcurrent") || normCmd.includes("fullscreen"))) {
    launchSlideShowPresenterOverlay(slides, activeIndex);
    return true;
  }
  return false;
}

function applyPresentationViewCommand(slides: WppSlideData[], activeIndex: number, normCmd: string, payloadValue?: string): boolean {
  if (isCloseSlideMasterCommand(normCmd)) {
    isEditingSlideMaster = false;
    wppContextListener?.([], false);
    return true;
  }
  if (normCmd.includes("slidesorter")) {
    activeWppViewMode = activeWppViewMode === "sorter" ? "normal" : "sorter";
    return true;
  }
  if (normCmd === "normal" || normCmd === "normalview" || normCmd.includes("viewnormal") || normCmd === "notespage") {
    activeWppViewMode = "normal";
    return true;
  }
  if (normCmd === "zoomin") { setWppZoomPercent(wppZoomPercent + 10); return true; }
  if (normCmd === "zoomout") { setWppZoomPercent(wppZoomPercent - 10); return true; }
  if (normCmd === "zoom100" || normCmd === "fitwindow" || normCmd === "zoomfitinviewtab" || normCmd === "zoominviewtab") { setWppZoomPercent(100); return true; }
  if (normCmd.includes("showorhidegrid") || normCmd === "rbshowhidegrid" || normCmd.includes("showhidegrid") || normCmd === "gridlines") {
    slideMasterConfig.showGridlines = !slideMasterConfig.showGridlines;
    return true;
  }
  if (normCmd.includes("showorhideguides") || normCmd === "guides" || normCmd.includes("ruler")) { slideMasterConfig.showGuides = !slideMasterConfig.showGuides; return true; }
  if (applySlideSizeCommand(slides, normCmd, payloadValue)) return true;
  if (!normCmd.includes("replacelayout") && (normCmd.includes("find") || normCmd.includes("replace"))) {
    isWppFindOpen = true;
    scheduleFocusWppFindInput(20);
    return true;
  }
  if (isEnterSlideMasterCommand(normCmd)) {
    isEditingSlideMaster = true;
    wppContextListener?.(["CT_SlideMaster"], true);
    return true;
  }
  return handleWppSlideShowAndRehearseCommand(slides, activeIndex, normCmd, payloadValue);
}

function handleSlideInkDrawCommands(curSlide: WppSlideData, normCmd: string, payloadValue?: string): boolean {
  if (normCmd === "inkdrawenter") {
    curSlide.isInkMode = !curSlide.isInkMode;
    isInkEraser = false;
    wppContextListener?.(curSlide.isInkMode ? ["CT_InkDraw"] : [], Boolean(curSlide.isInkMode));
    return true;
  }
  if (normCmd === "inkdrawexit" || normCmd === "closeinkdraw") {
    curSlide.isInkMode = false;
    wppContextListener?.([], false);
    return true;
  }
  if (!normCmd.includes("inkdraw") && !(curSlide.isInkMode && payloadValue?.startsWith("#"))) return false;
  if (normCmd.includes("eraserall")) { curSlide.inkDataUrl = undefined; return true; }
  if (normCmd.includes("eraser")) { isInkEraser = !isInkEraser; curSlide.isInkMode = true; return true; }
  if (payloadValue?.startsWith("#")) { activeInkColor = payloadValue; isInkEraser = false; curSlide.isInkMode = true; return true; }
  if (normCmd.includes("red")) activeInkColor = "#ef4444";
  else if (normCmd.includes("blue")) activeInkColor = "#2563eb";
  else if (normCmd.includes("green")) activeInkColor = "#16a34a";
  else if (normCmd.includes("black")) activeInkColor = "#0f172a";
  isInkEraser = false;
  curSlide.isInkMode = true;
  wppContextListener?.(["CT_InkDraw"], true);
  return true;
}

function applyActiveSlideMasterEditCommand(normCmd: string, payloadValue?: string): boolean {
  if (!isEditingSlideMaster) return false;
  const isBgCmd = normCmd.includes("background") || normCmd.includes("backdrop");
  const isFontCmd = normCmd.includes("fontname") || normCmd.includes("fontsize") || normCmd.includes("fontcolor");
  if (!isBgCmd && !isFontCmd) return false;
  if (normCmd.includes("fontname") && payloadValue) slideMasterConfig.fontFamily = payloadValue;
  if (normCmd.includes("fontsize") && payloadValue) slideMasterConfig.bodyFontSizePt = Number.parseFloat(payloadValue) || 18;
  if (normCmd.includes("fontcolor")) slideMasterConfig.textColor = payloadValue || "#d93026";
  if (isBgCmd) {
    const trimmedHex = (payloadValue ?? "").trim();
    if (/^#[0-9a-f]{3,8}$/i.test(trimmedHex)) {
      slideMasterConfig.themeBgColor = trimmedHex;
    } else {
      const curIdx = SLIDE_THEME_COLORS.indexOf(slideMasterConfig.themeBgColor ?? "#ffffff");
      slideMasterConfig.themeBgColor = SLIDE_THEME_COLORS[(curIdx + 1) % SLIDE_THEME_COLORS.length];
    }
  }
  return true;
}

function clearSlideTypographyOverrides(curSlide: WppSlideData): void {
  curSlide.themeBgColor = undefined;
  curSlide.textColor = undefined;
  curSlide.fontFamily = undefined;
  curSlide.bodyFontSizePt = undefined;
  curSlide.textAlign = undefined;
  curSlide.isBold = undefined;
  curSlide.isItalic = undefined;
  curSlide.isUnderline = undefined;
  curSlide.isStrikethrough = undefined;
  curSlide.hasTextShadow = undefined;
}

function applyWppAnimationAndMasterCommands(slides: WppSlideData[], curSlide: WppSlideData, normCmd: string, payloadValue?: string): boolean {
  if (normCmd === "slidetransapplytoall") {
    const [tr, dur, adv] = [curSlide.transitionType ?? "fade", curSlide.transitionDurationSec, curSlide.advanceAfterSec];
    slides.forEach((slideItem) => { slideItem.transitionType = tr; slideItem.transitionDurationSec = dur; slideItem.advanceAfterSec = adv; });
    return true;
  }
  if (normCmd.includes("advanceafter") || normCmd === "slidetransadvanceafter") {
    const sec = Number.parseFloat((payloadValue ?? "").trim());
    curSlide.advanceAfterSec = Number.isFinite(sec) && sec > 0 ? Math.round(sec * 100) / 100 : undefined;
    return true;
  }
  if (normCmd.includes("animaform") || normCmd.includes("customanimation") || normCmd === "animationstartplay" || normCmd === "previewsection") {
    const target = (curSlide.stageLayers ?? []).find((ly) => ly.layerId === selectedLayerId) ?? curSlide.stageLayers?.[0];
    if (target) {
      const cycle: Array<NonNullable<WppStageLayer["animationType"]>> = ["appear", "fadeIn", "flyIn", "zoomIn"];
      target.animationType = cycle[(cycle.indexOf(target.animationType ?? "none") + 1) % cycle.length];
      target.animationDurationSec = target.animationDurationSec ?? 0.6;
    }
    return true;
  }
  if (normCmd === "animatondelete" || normCmd === "animationdelete") {
    const target = (curSlide.stageLayers ?? []).find((ly) => ly.layerId === selectedLayerId);
    if (target) target.animationType = "none";
    return true;
  }
  if (normCmd === "resetslide" || normCmd === "resetslidepopup") {
    clearSlideTypographyOverrides(curSlide);
    return true;
  }
  return applyActiveSlideMasterEditCommand(normCmd, payloadValue);
}

function resolveExplicitSlideLayout(normCmd: string, payloadValue?: string): WppSlideLayoutType | undefined {
  const pLow = (payloadValue ?? "").trim().toLowerCase();
  const combined = `${normCmd} ${pLow}`;
  if (combined.includes("slidelayout_titleandcontent") || pLow === "titleandcontent") return "titleAndContent";
  if (combined.includes("slidelayout_twocolumn") || pLow.includes("two")) return "twoColumn";
  if (combined.includes("slidelayout_titleonly") || pLow.includes("only")) return "titleOnly";
  if (combined.includes("slidelayout_blank") || pLow.includes("blank")) return "blank";
  if (combined.includes("slidelayout_title") || pLow === "title") return "title";
  return undefined;
}

function applySlideDesignOrLayoutCommand(slides: WppSlideData[], curSlide: WppSlideData, normCmd: string, payloadValue?: string): boolean {
  if (normCmd === "deletebackgroundpicture") { curSlide.themeBgColor = undefined; return true; }
  if (normCmd === "applyofficialwordart") { insertOfficialWordArtLayer(curSlide, payloadValue); return true; }
  if (normCmd === "applyofficialthmxtheme" && payloadValue) { applyThmxToAllSlides(slides, payloadValue); return true; }
  if (normCmd.includes("layout") && !normCmd.includes("chart")) {
    const order: WppSlideLayoutType[] = ["titleAndContent", "twoColumn", "titleOnly", "blank", "title"];
    const explicit = resolveExplicitSlideLayout(normCmd, payloadValue);
    curSlide.layoutType = explicit ?? order[(order.indexOf(curSlide.layoutType ?? "titleAndContent") + 1) % order.length];
    return true;
  }
  if (normCmd.includes("design") || normCmd.includes("theme") || normCmd.includes("background") || normCmd.includes("backdrop")) {
    const curIdx = SLIDE_THEME_COLORS.indexOf(curSlide.themeBgColor ?? "#ffffff");
    curSlide.themeBgColor = SLIDE_THEME_COLORS[(curIdx + 1) % SLIDE_THEME_COLORS.length];
    return true;
  }
  return false;
}

function buildDeepCommandHost(
  slides: WppSlideData[],
  activeIndex: number,
  curSlide: WppSlideData,
  normCmd: string,
  cmdId: string,
  payloadValue?: string,
  labelText = ""
): WppDeepCommandHost {
  return {
    slides,
    activeIndex,
    curSlide,
    normCmd,
    rawCmdId: cmdId,
    payloadValue,
    labelText,
    getSelectedLayerId: () => selectedLayerId,
    getSelectedLayerIds: () => getSelectedWppLayerIds(),
    selectLayers: (ids) => selectWppStageLayers(ids),
    getFocusedCell: () => focusedTableCell,
    setFocusedCell: (row, col) => setFocusedWppTableCell(row, col),
    getMasterConfig: () => slideMasterConfig,
    notifyContextTabs: (tabIds, shouldRaise) => wppContextListener?.(tabIds, shouldRaise),
    rebuildStage: () => wppStageRebuildHook?.(),
    launchSlideShow: (deck, startIdx) => launchSlideShowPresenterOverlay(deck, startIdx)
  };
}

const WPP_COMMENT_ALLOWED_CMDS = new Set([
  "insertcommentininserttab",
  "insertcommentinreviewtab",
  "insertcomment",
  "newcomment",
  "deletecommentinreviewtab",
  "delslidecomment",
  "precomment",
  "nextcomment",
  "commentsgroup",
  "comments pane",
  "show tags",
  "show advanced tags"
]);

function isWppPureBrowseCommand(normCmd: string): boolean {
  if (
    normCmd === "copy" ||
    normCmd === "normal" ||
    normCmd === "normalview" ||
    normCmd === "notespage" ||
    normCmd === "zoomin" ||
    normCmd === "zoomout" ||
    normCmd === "zoom100" ||
    normCmd === "fitwindow" ||
    normCmd === "zoomfitinviewtab" ||
    normCmd === "zoominviewtab" ||
    normCmd === "precomment" ||
    normCmd === "nextcomment" ||
    normCmd === "commentsgroup" ||
    normCmd === "comments pane" ||
    normCmd === "show tags" ||
    normCmd === "show advanced tags" ||
    normCmd === "speakernotes" ||
    normCmd === "speakernotescmd"
  ) {
    return true;
  }
  if (normCmd.includes("slidesorter") || normCmd.includes("viewnormal")) return true;
  if (!normCmd.includes("replacelayout") && !normCmd.includes("replacefont") && normCmd.includes("find")) return true;
  if (normCmd.includes("frombeginning") || normCmd.includes("presenterview")) return true;
  return !normCmd.includes("slidetransition") && (normCmd.includes("slideshow") || normCmd.includes("fromcurrent") || normCmd.includes("fullscreen"));
}

function isWppCommandBlockedByRole(cmdId: string, normCmd: string): boolean {
  const isPureBrowse = isWppPureBrowseCommand(normCmd);
  const gate = checkActiveEditorCommandAllowed("wpp", cmdId, isPureBrowse);
  if (!gate.allowed) {
    showCommandExecutionToast(gate.toastMessage || t("docspace.editor.readOnlyBadge"));
    return true;
  }
  if (isPureBrowse || !isWppSlideEditingLocked()) return false;
  if (getActiveEditorGranularRole() === "comment_only" && WPP_COMMENT_ALLOWED_CMDS.has(normCmd)) {
    return false;
  }
  showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
  return true;
}

function tryDispatchWppFrontierPanelCmd(curSlide: WppSlideData | undefined, normCmd: string): boolean {
  if (!curSlide || typeof document === "undefined") return false;
  if (normCmd === "smartarttoolbar" || normCmd === "smartartedit") {
    const items = curSlide.bullets.length > 0 ? curSlide.bullets : ["步骤一", "步骤二", "步骤三"];
    mountWppSmartArtFloatingToolbar(document.body, items, "process", (nextItems, nextKind) => {
      curSlide.bullets = nextItems;
      showCommandExecutionToast(`SmartArt 已切换为 ${nextKind}（${nextItems.length} 节点）`);
      wppStageRebuildHook?.();
    });
    return true;
  }
  if (normCmd === "animpathmedia" || normCmd === "motionpathmodal" || normCmd === "mediatrimmodal") {
    openWppAnimationPathAndMediaModal((cfg) => {
      curSlide.speakerNotes = `${curSlide.speakerNotes ? `${curSlide.speakerNotes}\n` : ""}[AnimPath:${cfg.motionPath} Trim:${cfg.trimStartMs}-${cfg.trimEndMs}ms]`;
      showCommandExecutionToast(`动作路径与媒体裁剪已应用 (${cfg.trimStartMs}ms ~ ${cfg.trimEndMs}ms)`);
      wppStageRebuildHook?.();
    });
    return true;
  }
  if (normCmd === "animtimeline") {
    openWppAnimationTimelineModal(
      [{ id: "t-1", label: curSlide.headline || "标题", trigger: "onClick", delayMs: 0, durationMs: 600 }],
      (tracks) => {
        showCommandExecutionToast(`动画时间轴已更新 (${tracks.length} 条轨道)`);
        wppStageRebuildHook?.();
      }
    );
    return true;
  }
  if (normCmd === "presenterdualscreen") {
    const sync = createPresenterDualScreenSync();
    sync.broadcast({ slideIndex: 0, totalSlides: 1, headline: curSlide.headline, speakerNotes: curSlide.speakerNotes, elapsedSec: 0 });
    showCommandExecutionToast("已向双屏演讲者视图同步当前幻灯片与备注");
    sync.close();
    return true;
  }
  return false;
}

export function applyCommandToWppSlides(
  slides: WppSlideData[],
  activeIndex: number,
  cmdId: string,
  payloadValue?: string,
  labelText = ""
): number {
  const normCmd = cmdId.toLowerCase();
  if (isWppCommandBlockedByRole(cmdId, normCmd)) return activeIndex;
  const curSlide = slides[activeIndex] ?? slides[0];
  if (tryDispatchWppFrontierPanelCmd(curSlide, normCmd)) return activeIndex;
  isSlideTransitionTriggered = true;
  const deepHost = buildDeepCommandHost(slides, activeIndex, curSlide, normCmd, cmdId, payloadValue, labelText);

  if (isPriorityWppDeepCommand(normCmd)) {
    const prioRes = applyWppDeepCommand(deepHost);
    if (prioRes.handled) return prioRes.nextSlideIndex ?? activeIndex;
  }
  if (applyPresentationViewCommand(slides, activeIndex, normCmd, payloadValue)) return activeIndex;
  if (handleSlideInkDrawCommands(curSlide, normCmd, payloadValue)) return activeIndex;
  if (applyWppAnimationAndMasterCommands(slides, curSlide, normCmd, payloadValue)) return activeIndex;
  if (!normCmd.includes("splitcell")) {
    const transRes = resolveWppTransitionCommand(curSlide.transitionType, curSlide.transitionDurationSec, normCmd, payloadValue);
    if (transRes.handled) {
      curSlide.transitionType = transRes.nextType;
      curSlide.transitionDurationSec = transRes.nextDurSec;
      if (transRes.previewOnly) wppStageRebuildHook?.();
      return activeIndex;
    }
  }
  if (applySelectedTableStructureCommand(curSlide, normCmd, payloadValue)) return activeIndex;
  if (applySelectedLayerArrangeAndTransform(curSlide, normCmd)) return activeIndex;
  if (applySlideTypographyCommand(curSlide, normCmd, payloadValue)) {
    syncSlideTypographyToRibbon(curSlide);
    return activeIndex;
  }
  if (applySlideLayerInsertCommand(curSlide, normCmd, payloadValue)) return activeIndex;

  const nextSlideIdx = applyDeckLifecycleCommand(slides, activeIndex, curSlide, normCmd);
  if (nextSlideIdx !== null) return nextSlideIdx;
  if (applySlideDesignOrLayoutCommand(slides, curSlide, normCmd, payloadValue)) return activeIndex;
  const deepFallback = applyWppDeepCommand(deepHost);
  if (deepFallback.handled) return deepFallback.nextSlideIndex ?? activeIndex;
  showCommandExecutionToast(t("wpp.toast.commandApplied", { command: labelText || cmdId }));
  return activeIndex;
}

function applySlideContainerVisuals(canvasEl: HTMLElement, slide: WppSlideData): string {
  const effectiveBg = slide.themeBgColor ?? slideMasterConfig.themeBgColor;
  const isDarkTheme = effectiveBg === "#1e293b";
  const resolvedColor = slide.textColor ?? slideMasterConfig.textColor ?? (isDarkTheme ? "#f8fafc" : "#1f2329");
  if (effectiveBg) canvasEl.style.background = effectiveBg;
  const stageWidthCss = slideMasterConfig.aspectRatio === "4:3" ? "720px" : "960px";
  canvasEl.style.width = stageWidthCss;
  canvasEl.style.maxWidth = stageWidthCss;
  canvasEl.style.height = "540px";
  canvasEl.style.minHeight = "540px";
  canvasEl.style.color = resolvedColor;
  canvasEl.style.position = "relative";
  canvasEl.style.overflow = "hidden";
  if (slide.justifyMode === "distribute") {
    canvasEl.style.textAlign = "justify";
    canvasEl.style.textAlignLast = "justify";
  } else if (slide.justifyMode === "justify") {
    canvasEl.style.textAlign = "justify";
  } else {
    canvasEl.style.textAlign = slide.textAlign ?? "left";
  }
  applyTextDirectionOntoElement(canvasEl, slide.textDirection);
  const effectiveFont = slide.fontFamily ?? slideMasterConfig.fontFamily;
  if (effectiveFont) canvasEl.style.fontFamily = `"${effectiveFont}", sans-serif`;
  canvasEl.style.fontWeight = slide.isBold ? "700" : "400";
  canvasEl.style.fontStyle = slide.isItalic ? "italic" : "normal";
  const decorations: string[] = [];
  if (slide.isUnderline) decorations.push("underline");
  if (slide.isStrikethrough) decorations.push("line-through");
  canvasEl.style.textDecoration = decorations.length > 0 ? decorations.join(" ") : "none";
  canvasEl.style.textShadow = slide.hasTextShadow ? "1px 2px 4px rgba(0,0,0,0.28)" : "none";
  return resolvedColor;
}

function bindStageCanvasContextMenu(
  canvasEl: HTMLElement,
  slides: WppSlideData[],
  activeSlideIndex: number,
  onSelectSlide: (idx: number) => void,
  onRefreshStage: () => void
): void {
  bindWppStageMarqueeSelect(
    canvasEl,
    () => slides[activeSlideIndex]?.stageLayers ?? [],
    () => getEffectiveWppStageZoomScale(),
    () => isWppSlideEditingLocked(),
    (hitIds) => {
      selectWppStageLayers(hitIds);
      wppContextListener?.(["CT_DrawingTools", "CT_TextTools"], false);
      onRefreshStage();
    }
  );
  canvasEl.addEventListener("contextmenu", (ctxEv) => {
    ctxEv.preventDefault();
    const layerHitEl = (ctxEv.target as HTMLElement | null)?.closest<HTMLElement>(".wpp-free-layer");
    const hitId = layerHitEl?.dataset.layerId ?? "";
    if (layerHitEl) {
      if (hitId && !selectedLayerIds.has(hitId) && selectedLayerId !== hitId) {
        selectWppStageLayers([hitId]);
      }
    } else if (selectedLayerId || selectedLayerIds.size > 0) {
      selectWppStageLayers([]);
      wppContextListener?.([], false);
    }
    const menuKey = layerHitEl ? "wpp_shape" : "wpp_slide_bg";
    if (isWppSlideEditingLocked()) return;
    showOfficialUiContextMenu(menuKey, ctxEv.clientX, ctxEv.clientY, (cmdId, lbl) => {
      if (isWppSlideEditingLocked()) return;
      wppBeforeMutateListener?.();
      const nextIdx = applyCommandToWppSlides(slides, activeSlideIndex, cmdId, undefined, lbl);
      wppMutationListener?.();
      if (nextIdx !== activeSlideIndex) onSelectSlide(nextIdx);
      else onRefreshStage();
    });
  });
}

function bindMainSlideBlockFocusAndEscape(el: HTMLElement, canvasEl: HTMLElement): void {
  const clearFreeLayerSelection = (): void => {
    if (selectedLayerId || selectedLayerIds.size > 0) {
      selectWppStageLayers([]);
      canvasEl.querySelectorAll<HTMLElement>(".wpp-free-layer.selected").forEach((boxEl) => boxEl.classList.remove("selected"));
      wppContextListener?.([], false);
    }
  };
  el.addEventListener("mousedown", clearFreeLayerSelection);
  el.addEventListener("focus", () => {
    clearFreeLayerSelection();
    if (!isWppSlideEditingLocked()) wppBeforeMutateListener?.();
  });
  el.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopPropagation();
      el.blur();
      canvasEl.closest<HTMLElement>(".wpp-viewport")?.focus({ preventScroll: true });
    }
  });
}

function appendEditableSlideBulletList(
  canvasEl: HTMLElement,
  slide: WppSlideData,
  layout: WppSlideLayoutType,
  bodyPt: number,
  editableFlag: string
): void {
  const listEl = document.createElement("ul");
  const padLeftPx = 22 + (slide.indentLevel ?? 0) * 24;
  const lineRatio = slide.lineSpacingRatio ?? 1.75;
  const colCnt = slide.columnCount ?? (layout === "twoColumn" ? 2 : 1);
  const colCss = colCnt > 1 ? `columns:${colCnt};column-gap:32px;` : "";
  const lstCss = slide.listStyleType ? `list-style-type:${slide.listStyleType};` : "";
  listEl.style.cssText = `padding-left:${padLeftPx}px;font-size:${bodyPt}pt;line-height:${lineRatio};${colCss}${lstCss}`;
  listEl.style.lineHeight = String(lineRatio);
  listEl.style.paddingLeft = `${padLeftPx}px`;
  slide.bullets.forEach((bulletText, idx) => {
    const itemEl = document.createElement("li");
    itemEl.contentEditable = editableFlag;
    itemEl.style.outline = "none";
    const richPara = slide.bodyRichParagraphs?.[idx];
    if (richPara && richPara.runs.some((run) => Boolean(run.hyperlinkUrl))) {
      richPara.runs.forEach((run) => {
        const spanEl = document.createElement("span");
        spanEl.textContent = run.text;
        if (run.hyperlinkUrl) {
          spanEl.dataset.wppAction = run.hyperlinkUrl;
          spanEl.dataset.wppHlink = run.hyperlinkUrl;
          spanEl.style.cssText = "text-decoration:underline;cursor:pointer;";
        }
        itemEl.appendChild(spanEl);
      });
    } else {
      itemEl.textContent = bulletText;
    }
    itemEl.addEventListener("dblclick", (ev) => { if (isWppSlideEditingLocked()) ev.preventDefault(); });
    bindMainSlideBlockFocusAndEscape(itemEl, canvasEl);
    itemEl.addEventListener("input", () => {
      if (isWppSlideEditingLocked()) { itemEl.textContent = slide.bullets[idx] ?? bulletText; return; }
      slide.demoSlideKey = undefined;
      slide.bullets[idx] = itemEl.textContent ?? "";
      wppMutationListener?.();
    });
    listEl.appendChild(itemEl);
  });
  canvasEl.appendChild(listEl);
}

function appendEditableSlideBodyNodes(
  canvasEl: HTMLElement,
  slide: WppSlideData,
  resolvedColor: string,
  titlePt: number,
  bodyPt: number
): void {
  const layout = slide.layoutType ?? "titleAndContent";
  if (layout === "blank") return;
  const editableFlag = isWppSlideEditingLocked() ? "false" : "true";
  const headingEl = document.createElement("h1");
  headingEl.contentEditable = editableFlag;
  const effTitlePt = slide.titleFontSizePt ?? titlePt;
  const effTitleCol = slide.titleTextColor ?? resolvedColor;
  const effTitleAlign = layout === "title" ? "center" : (slide.titleTextAlign ?? "");
  const hAlignCss = effTitleAlign ? `text-align:${effTitleAlign};` : "";
  const hMarginTop = layout === "title" ? "margin-top:110px;" : "";
  const hFontCss = slide.titleFontFamily ? `font-family:"${slide.titleFontFamily}",sans-serif;` : "";
  const hWeightCss = slide.titleIsBold !== undefined ? `font-weight:${slide.titleIsBold ? "700" : "400"};` : "";
  const hStyleCss = slide.titleIsItalic !== undefined ? `font-style:${slide.titleIsItalic ? "italic" : "normal"};` : "";
  headingEl.style.cssText = `font-size:${effTitlePt}pt;color:${effTitleCol};margin-bottom:10px;outline:none;${hMarginTop}${hAlignCss}${hFontCss}${hWeightCss}${hStyleCss}`;
  headingEl.textContent = slide.headline;
  headingEl.addEventListener("dblclick", (ev) => { if (isWppSlideEditingLocked()) ev.preventDefault(); });
  bindMainSlideBlockFocusAndEscape(headingEl, canvasEl);
  headingEl.addEventListener("input", () => { if (isWppSlideEditingLocked()) { headingEl.textContent = slide.headline; return; } slide.demoSlideKey = undefined; slide.headline = headingEl.textContent ?? ""; wppMutationListener?.(); });
  canvasEl.appendChild(headingEl);
  if (layout === "titleOnly") return;

  const subtitleEl = document.createElement("p");
  subtitleEl.contentEditable = editableFlag;
  subtitleEl.style.cssText = `font-size:${bodyPt}pt;color:#ec5b2b;font-weight:600;margin-bottom:18px;outline:none;${layout === "title" ? "text-align:center;" : ""}`;
  subtitleEl.textContent = slide.subtitle;
  subtitleEl.addEventListener("dblclick", (ev) => { if (isWppSlideEditingLocked()) ev.preventDefault(); });
  bindMainSlideBlockFocusAndEscape(subtitleEl, canvasEl);
  subtitleEl.addEventListener("input", () => { if (isWppSlideEditingLocked()) { subtitleEl.textContent = slide.subtitle; return; } slide.demoSlideKey = undefined; slide.subtitle = subtitleEl.textContent ?? ""; wppMutationListener?.(); });
  canvasEl.appendChild(subtitleEl);
  if (layout === "title") return;
  appendEditableSlideBulletList(canvasEl, slide, layout, bodyPt, editableFlag);
}

let activeWppInkWindowMouseUp: (() => void) | null = null;

function detachWppInkWindowMouseUp(): void {
  if (activeWppInkWindowMouseUp && typeof window !== "undefined") {
    window.removeEventListener("mouseup", activeWppInkWindowMouseUp);
  }
  activeWppInkWindowMouseUp = null;
}

export function disposeWppPresentationListeners(): void {
  wppTabSessionEpoch += 1;
  detachWppInkWindowMouseUp();
  disposeWppCountdownWidget();
  if (activePresenterExitCleanup) {
    activePresenterExitCleanup();
    activePresenterExitCleanup = null;
  }
  if (typeof document !== "undefined") {
    document.getElementById(PRESENTER_OVERLAY_ID)?.remove();
  }
}

function bindInkCanvasPointerEvents(inkEl: HTMLCanvasElement, ctx: CanvasRenderingContext2D | null, slide: WppSlideData): void {
  let drawing = false;
  const toPt = (ev: MouseEvent): [number, number] => {
    const rect = inkEl.getBoundingClientRect();
    return [(ev.clientX - rect.left) * (inkEl.width / Math.max(1, rect.width)), (ev.clientY - rect.top) * (ev.clientY >= 0 ? inkEl.height / Math.max(1, rect.height) : 1)];
  };
  const onInkUp = (): void => {
    if (typeof window !== "undefined") window.removeEventListener("mouseup", onInkUp);
    if (activeWppInkWindowMouseUp === onInkUp) activeWppInkWindowMouseUp = null;
    if (!drawing) return;
    drawing = false;
    try { slide.inkDataUrl = inkEl.toDataURL("image/png"); } catch (err: unknown) { if (err instanceof Error && err.message.length === 0) return; }
    wppMutationListener?.();
  };
  inkEl.addEventListener("mousedown", (ev) => {
    if (isWppSlideEditingLocked()) return;
    ev.stopPropagation();
    wppBeforeMutateListener?.();
    drawing = true;
    const [px, py] = toPt(ev);
    ctx?.beginPath();
    ctx?.moveTo(px, py);
    detachWppInkWindowMouseUp();
    activeWppInkWindowMouseUp = onInkUp;
    if (typeof window !== "undefined") window.addEventListener("mouseup", onInkUp);
  });
  inkEl.addEventListener("mousemove", (ev) => {
    if (!drawing || !ctx) return;
    const [px, py] = toPt(ev);
    ctx.globalCompositeOperation = isInkEraser ? "destination-out" : "source-over";
    ctx.strokeStyle = activeInkColor;
    ctx.lineWidth = isInkEraser ? 18 : 3.5;
    ctx.lineCap = "round";
    ctx.lineTo(px, py);
    ctx.stroke();
  });
}

function appendSlideStageInkCanvas(canvasEl: HTMLElement, slide: WppSlideData): void {
  if (!slide.isInkMode && !slide.inkDataUrl) return;
  const stageWidthPx = slideMasterConfig.aspectRatio === "4:3" ? 720 : 960;
  const inkEl = Object.assign(document.createElement("canvas"), {
    width: stageWidthPx,
    height: 540,
    className: "wpp-stage-ink-canvas"
  });
  const ptr = slide.isInkMode ? "auto" : "none";
  inkEl.style.cssText = `position:absolute;inset:0;width:100%;height:100%;pointer-events:${ptr};cursor:${isInkEraser ? "cell" : "crosshair"};z-index:8;`;
  const ctx = inkEl.getContext("2d");
  if (slide.inkDataUrl && ctx) {
    const img = new Image();
    img.addEventListener("load", () => ctx.drawImage(img, 0, 0, inkEl.width, inkEl.height));
    img.src = slide.inkDataUrl;
  }
  if (slide.isInkMode) bindInkCanvasPointerEvents(inkEl, ctx, slide);
  canvasEl.appendChild(inkEl);
}

function appendWppSlideMasterBanner(canvasEl: HTMLElement, onRefreshStage: () => void): void {
  canvasEl.dataset.wppMasterView = "1";
  canvasEl.style.outline = "2px dashed #2563eb";
  const banner = document.createElement("div");
  banner.className = "wpp-master-view-banner";
  banner.style.cssText =
    "position:absolute;top:0;left:0;right:0;z-index:20;display:flex;align-items:center;justify-content:space-between;" +
    "padding:4px 12px;background:rgba(37,99,235,0.92);color:#ffffff;font-size:12px;font-weight:600;";
  const label = document.createElement("span");
  label.textContent = isEnglishLocale()
    ? "Slide Master View — Style edits sync to all slides"
    : "幻灯片母版视图 — 当前样式修改将同步应用于全部幻灯片";
  const exitBtn = document.createElement("button");
  exitBtn.type = "button";
  exitBtn.textContent = isEnglishLocale() ? "Close Master View" : "关闭母版视图";
  exitBtn.style.cssText =
    "border:1px solid rgba(255,255,255,0.55);background:rgba(255,255,255,0.16);color:#ffffff;" +
    "border-radius:4px;padding:2px 8px;font-size:11px;cursor:pointer;";
  exitBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    isEditingSlideMaster = false;
    wppContextListener?.([], false);
    onRefreshStage();
  });
  banner.append(label, exitBtn);
  canvasEl.appendChild(banner);
}

function appendWppGridAndGuidesOverlays(canvasEl: HTMLElement): void {
  if (slideMasterConfig.showGridlines) {
    const gridEl = document.createElement("div");
    gridEl.dataset.wppGridlinesOverlay = "1";
    gridEl.style.cssText =
      "position:absolute;inset:0;pointer-events:none;z-index:1;opacity:0.45;" +
      "background-image:radial-gradient(circle, rgba(100,116,139,0.55) 1px, transparent 1px);background-size:24px 24px;";
    canvasEl.appendChild(gridEl);
  }
  if (slideMasterConfig.showGuides) {
    const vGuide = document.createElement("div");
    vGuide.dataset.wppCenterGuide = "v";
    vGuide.style.cssText = "position:absolute;left:50%;top:0;bottom:0;width:1px;border-left:1px dashed rgba(37,99,235,0.55);pointer-events:none;z-index:1;";
    const hGuide = document.createElement("div");
    hGuide.dataset.wppCenterGuide = "h";
    hGuide.style.cssText = "position:absolute;top:50%;left:0;right:0;height:1px;border-top:1px dashed rgba(37,99,235,0.55);pointer-events:none;z-index:1;";
    canvasEl.append(vGuide, hGuide);
  }
}

function createSlideStageElement(
  slides: WppSlideData[],
  activeSlideIndex: number,
  slide: WppSlideData,
  onSelectSlide: (idx: number) => void,
  onRefreshStage: () => void,
  isPresenterMode = false
): HTMLElement {
  const canvasEl = document.createElement("div");
  const transCls = slide.transitionType && slide.transitionType !== "none" ? ` wpp-trans-${slide.transitionType}` : "";
  canvasEl.className = (isSlideTransitionTriggered ? "wpp-slide-canvas wpp-slide-animated" : "wpp-slide-canvas") + transCls;
  applyWppSlideTransitionAnimation(canvasEl, slide.transitionType, slide.transitionDurationSec, isSlideTransitionTriggered);
  const resolvedColor = applySlideContainerVisuals(canvasEl, slide);
  const bodyPt = slide.bodyFontSizePt ?? slideMasterConfig.bodyFontSizePt ?? DEFAULT_WPP_BODY_PT;
  const titlePt = Math.round(bodyPt * TITLE_SCALE_RATIO);

  if (!isPresenterMode) {
    canvasEl.addEventListener("mousedown", (ev) => {
      if (ev.target === canvasEl && (selectedLayerId || selectedLayerIds.size > 0)) {
        selectWppStageLayers([]);
        wppContextListener?.([], false);
        onRefreshStage();
      }
    });
  }

  appendEditableSlideBodyNodes(canvasEl, slide, resolvedColor, titlePt, bodyPt);
  if (isPresenterMode) {
    canvasEl.querySelectorAll<HTMLElement>("[contenteditable]").forEach((el) => { el.contentEditable = "false"; });
  } else {
    bindStageCanvasContextMenu(canvasEl, slides, activeSlideIndex, onSelectSlide, onRefreshStage);
    appendWppGridAndGuidesOverlays(canvasEl);
    if (isEditingSlideMaster) appendWppSlideMasterBanner(canvasEl, onRefreshStage);
  }
  const allLayers = slide.stageLayers ?? [];
  for (const layerItem of allLayers) {
    canvasEl.appendChild(createStageFreeLayerElement(layerItem, allLayers, onRefreshStage, isPresenterMode));
  }
  appendWppSlideAnnotationsAndMasterOverlays(canvasEl, slide, activeSlideIndex, slideMasterConfig);
  appendSlideStageInkCanvas(canvasEl, slide);
  return canvasEl;
}
