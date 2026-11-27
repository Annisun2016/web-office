import { isEnglishLocale, t, tRibbonControl, tRibbonGroup, tRibbonTab } from "../i18n";
import type {
  ComponentRibbonShell,
  UiRibbonControl,
  UiRibbonGroup,
  UiRibbonTab,
  WoComponentKind
} from "../types/woBundle";
import { isExcludedHardwareOrPluginId } from "../engines/WriterCommandStatus";
import {
  isEmbeddedAiAllowedInCurrentSession,
  isModelBackedControlId,
  isModelBackedSubItemId
} from "../ai/ModelBackedControls";
import {
  getLocalizedStylePresets,
  hasControlDropdownMenu,
  showColorPalettePopup,
  showCommandExecutionToast,
  showControlSubmenuPopup,
  showFileDropdownMenu,
  showOfficialThemeGalleryPopup,
  showOfficialWordArtGalleryPopup,
  showStyleGalleryPopup,
  showTableGridPickerPopup
} from "./RibbonPopupMenu";
import { tryOpenWriterVisualGallery } from "./RibbonCascadeAndGalleries";
import { isMoreColorItemId, isSnapColorItemId, openColorDialog, pickScreenColor } from "./ColorDialog";
import { subscribeStyleRegistry } from "../engines/StyleRegistry";
import { getLastBorderSubCommand } from "../engines/WriterParagraphBorders";
import {
  isOmathGalleryOrSymbolControl,
  showOfficialOmathGalleryPopup
} from "../engines/WoOmathEquationEngine";
import {
  createFontFamilyComboBox,
  createFontSizeComboBox,
  createLineSpacingComboBox,
  createNumberFormatComboBox,
  createTocLevelSelectBox
} from "./WoEditableComboBox";
import { createOfficeIconNode } from "./OfficeIconResolver";
import { getLastRenderedPdfZoom, getPdfPageStatusSnapshot } from "../engines/PdfReaderCanvas";

export interface RibbonCallbacks {
  onSelectRibbonTab: (tabId: string) => void;
  onExecuteCommand: (control: UiRibbonControl, payloadValue?: string) => void;
  onExecuteFileAction: (actionId: string, label: string) => void;
}

const DEFAULT_LARGE_ICON_PX = 24;
const COMPACT_ICON_PX = 16;
const TWO_ROW_GROUP_IDS = new Set([
  "RB_Font",
  "RB_Paragraph",
  "RB_Alignment",
  "RB_Number",
  "Paragraph_RB_Font",
  "RB_Table_Font"
]);
const COLOR_CONTROL_IDS = new Set([
  "FontColor",
  "HighlightColor",
  "TableShadingColor",
  "UnderLineColor",
  "CellFillColorInHomeTab",
  "FontColorInHomeTab",
  "FontColorGallery",
  "HighlightColor_Home",
  "HighlightColor_Paragraph",
  "RbNewBackGroundColor"
]);
const TABLE_PICKER_CONTROL_IDS = new Set(["InsertTable", "Table", "RB_Table", "InsertTablePalette"]);
const THEME_GALLERY_CONTROL_IDS = new Set([
  "PageLayout_Theme",
  "WppChangeThemeInline",
  "moretheme",
  "ThemesTotal",
  "OnlineDocumentTheme"
]);
const SPLIT_ACTION_CONTROL_IDS = new Set([
  "sp_Paste",
  "PasteInHomeTab",
  "Underline",
  "Underline_xa",
  "FontColor",
  "FontColorInHomeTab",
  "CellFillColorInHomeTab",
  "HighlightColor",
  "HighlightColor_Home",
  "HighlightColor_Paragraph",
  "TableShadingColor",
  "Font1",
  "Font2",
  "Font4",
  "FontSuperscript",
  "DocerBullets",
  "Bullets",
  "Numbering",
  "SmartArtUnderline",
  "SmartArtNodeAlign",
  "SmartArtTextDirection",
  "ShapeStyles",
  "GraphicStylesInDrawingToolTab",
  "GraphicEffectsInDrawingToolTab",
  "TextWrappingMenuInGraphicTool",
  "RbGroupInGraphicTool",
  "m_RotateInGraphicTool",
  "m_AlignInGraphicTool",
  "Draw_sp_BringForwardInGraphicTool",
  "Draw_sp_SendBackwardInGraphicTool",
  "sp_OpenDataSource",
  "ContentControlsGroupMenu",
  "app_photoeditapp_menu",
  "app_photoconvert_menu",
  "sp_Find",
  "m_Find_Select",
  "WppFind",
  "NewSlide",
  "NewSlideMenu",
  "InsertNewSlideMenu",
  "sp_AutoSum_Home",
  "sp_AutoSum_01",
  "sp_Merge",
  "RbTableOutsideBorder",
  "TableOutsideBorder",
  "sp_RbBorderAndDrawBorder",
  "sp_AcceptChange",
  "sp_RejectRevision",
  "sp_DeleteComment",
  "sp_ReviewPane",
  "CheckSpellingToolBar",
  "InsertTextbox",
  "InsertBlankPage",
  "EquationInsert",
  "m_Symbols"
]);

const DEFAULT_SPLIT_COLORS: Readonly<Record<string, string>> = {
  FontColor: "#d93026",
  FontColorInHomeTab: "#d93026",
  CellFillColorInHomeTab: "#ffec3d",
  HighlightColor: "#ffec3d",
  HighlightColor_Home: "#ffec3d",
  HighlightColor_Paragraph: "#ffec3d",
  TableShadingColor: "#f2f4f8",
  UnderLineColor: "#d93026"
};

const recentSplitColors: Record<string, string> = { ...DEFAULT_SPLIT_COLORS };

const SHORTCUT_HINTS_BY_CTRL_ID: Readonly<Record<string, string>> = {
  Bold: "Ctrl+B",
  Italic: "Ctrl+I",
  Underline: "Ctrl+U",
  Cut: "Ctrl+X",
  Copy: "Ctrl+C",
  sp_Paste: "Ctrl+V",
  FormatPainter: "Ctrl+Shift+C",
  FormatAlignLeft: "Ctrl+L",
  FormatAlignCenter: "Ctrl+E",
  FormatAlignRight: "Ctrl+R",
  FormatAlignJustify: "Ctrl+J",
  FormatAlignDistributed: "Ctrl+Shift+J",
  Strikethought: "Ctrl+Shift+X",
  Font2: "Ctrl+Shift+X",
  Subscript: "Ctrl+=",
  Superscript: "Ctrl+Shift+=",
  Font4: "Ctrl+Shift+=",
  GrowFontRainbow: "Ctrl+]",
  ShrinkFontRainbow: "Ctrl+[",
  sp_Find: "Ctrl+F",
  GoTo: "Ctrl+G",
  Paragraph: "Ctrl+Alt+M"
};

let isContextualVisible = false;

const EXCLUDED_TAB_IDS = new Set([
  "CT_WorkSpace",
  "CT_PremiumServices",
  "CT_Security",
  "CT_Proofread",
  "CT_OfdPrintPreview",
  "CT_StudentTools",
  "CT_Invoice",
  "CT_ScannedEditPro"
]);

const CLOUD_TAB_TITLE_KEYWORDS = ["会员", "云服务", "增值服务", "特色功能", "协作", "稻壳", "团队"];

const EXCLUDED_CTRL_LABEL_REGEX = /ai|云文档|云剪贴板|在线|会员|稻壳|协作|手机|素材中心|更多素材|对照翻译|全文翻译|图片翻译|智能排版|我的权限|权限列表|保护区域|文档定稿|营销助手|合同助手|批改服务|网上打印|发票查验/i;

const EXCLUDED_CTRL_ID_REGEX = /^(ai_|aitypeset|aitable|aispeaker|aismart|app_|checkspelltoolbarlist_|translationmenu_)|copilot|weboffice|processon|ciba|shareworkbook|openmarketassistant|correctionservice|doctranslate|cooplimitarea|checkminepermission|checkuserspermissions|checkmypermission|accountencryption|digoutpicturebackground|jumpeducationtools|screengrabocr/i;

function isPureOfflineRibbonTab(tabItem: UiRibbonTab): boolean {
  if (EXCLUDED_TAB_IDS.has(tabItem.id)) return false;
  const lowTitle = (tabItem.title || "").toLowerCase();
  return !CLOUD_TAB_TITLE_KEYWORDS.some((kw) => lowTitle.includes(kw));
}

const ALLOWED_LOCAL_APP_IDS = new Set([
  "app_photobatchcompress",
  "app_photonewbatchapp_picturetools_allrotation",
  "app_photofilter",
  "app_photoconvert_menu",
  "app_photoeditapp_menu",
  "app_photoprintapp",
  "app_kcomposeassist_ctview"
]);

function isPureOfflineRibbonControl(ctrl: UiRibbonControl): boolean {
  if (isExcludedHardwareOrPluginId(ctrl.id)) return false;
  if (isModelBackedControlId(ctrl.id)) return isEmbeddedAiAllowedInCurrentSession();
  const lowId = ctrl.id.toLowerCase();
  if (lowId === "rb_morecomplexobj") return Boolean(ctrl.subItems && ctrl.subItems.length > 0);
  if (ALLOWED_LOCAL_APP_IDS.has(lowId)) return true;
  if (
    lowId === "docerbullets" ||
    lowId === "onlinedocumenttheme" ||
    lowId.startsWith("app_kpdf2word") ||
    lowId.startsWith("translatetotraditional") ||
    lowId.startsWith("translatetosimplified") ||
    lowId === "switchsimplifiedandtraditionalchinese"
  ) {
    return true;
  }
  if (lowId.includes("docer") || lowId.includes("online")) return false;
  if (EXCLUDED_CTRL_ID_REGEX.test(lowId)) return false;
  return !EXCLUDED_CTRL_LABEL_REGEX.test(ctrl.label || "");
}

function isColorPickerControl(ctrl: UiRibbonControl): boolean {
  if (ctrl.id === "CharacterShadingRainbow") return false;
  // 墨迹的画笔与颜色按钮直接执行命令 (固定颜色、固定笔型)，不弹出调色板。
  if (ctrl.id.startsWith("InkDraw") || ctrl.id === "InkColor") return false;
  return COLOR_CONTROL_IDS.has(ctrl.id) || ctrl.id.toLowerCase().includes("color");
}

function updateColorIndicatorBars(ctrlId: string, hexColor: string): void {
  const displayBg = hexColor === "transparent" ? "linear-gradient(135deg,#fff,#cbd5e1)" : hexColor;
  document.querySelectorAll<HTMLElement>(`[data-wo-ctrl-id="${ctrlId}"] .ribbon-color-bar`).forEach((bar) => {
    bar.style.background = displayBg;
  });
}

function buildControlTooltip(ctrl: UiRibbonControl): string {
  if (ctrl.id.includes("FormatPainter")) return t("shell.ribbon.formatPainterTip");
  const shortcut = SHORTCUT_HINTS_BY_CTRL_ID[ctrl.id];
  return shortcut ? `${ctrl.label} (${shortcut})` : `${ctrl.label} (${ctrl.id})`;
}

function isTablePickerControl(ctrl: UiRibbonControl): boolean {
  return TABLE_PICKER_CONTROL_IDS.has(ctrl.id) || ctrl.id.toLowerCase() === "inserttable";
}

function isThemeGalleryControl(ctrl: UiRibbonControl): boolean {
  return THEME_GALLERY_CONTROL_IDS.has(ctrl.id);
}

function isWordArtGalleryControl(ctrl: UiRibbonControl): boolean {
  // SmartArt 的文本颜色 (SmartArtTextFontColor) 小写后含 "arttext"，不是艺术字库入口。
  if (ctrl.id.startsWith("SmartArt")) return false;
  const lowId = ctrl.id.toLowerCase();
  return lowId.includes("wordart") || lowId.includes("arttext");
}

function execSubItemFromGallery(
  parentCtrl: UiRibbonControl,
  subItem: { id?: string; label?: string },
  onExecute: (control: UiRibbonControl, payloadValue?: string) => void
): void {
  const cleanSubId = subItem.id || `${parentCtrl.id}__${subItem.label ?? ""}`;
  const cleanLabel = subItem.label || parentCtrl.label;
  onExecute({ ...parentCtrl, id: cleanSubId, label: cleanLabel }, `${cleanSubId}|${subItem.label ?? ""}`);
}

function tryOpenSpecializedGalleryPopup(
  anchorEl: HTMLElement,
  ctrl: UiRibbonControl,
  onExecute: (control: UiRibbonControl, payloadValue?: string) => void
): boolean {
  if (isOmathGalleryOrSymbolControl(ctrl.id)) {
    showOfficialOmathGalleryPopup(
      anchorEl,
      ctrl.id,
      (latexOrSym, itemTitle, isSymbol) => {
        const cmdName = isSymbol ? "InsertOfficialOmathSymbol" : "InsertOfficialOmathEquation";
        onExecute({ ...ctrl, id: cmdName, label: t("shell.ribbon.equationItem", { title: itemTitle }) }, latexOrSym);
      },
      ctrl,
      (subItem) => execSubItemFromGallery(ctrl, subItem, onExecute)
    );
    return true;
  }
  if (isWordArtGalleryControl(ctrl)) {
    showOfficialWordArtGalleryPopup(anchorEl, (typeId) =>
      onExecute({ ...ctrl, id: "ApplyOfficialWordArt", label: t("shell.ribbon.insertWordArt", { typeId }) }, String(typeId))
    );
    return true;
  }
  if (isThemeGalleryControl(ctrl)) {
    showOfficialThemeGalleryPopup(
      anchorEl,
      (themeId, themeName) => onExecute({ ...ctrl, id: "ApplyOfficialThmxTheme", label: t("shell.ribbon.applyTheme", { name: themeName }) }, themeId),
      ctrl,
      (parentCtrl, subItem) => execSubItemFromGallery(parentCtrl, subItem, onExecute)
    );
    return true;
  }
  if (ctrl.id === "RainbowStyle") {
    showStyleGalleryPopup(
      anchorEl,
      (selected) => onExecute({ ...ctrl, id: `Style_${selected.id}`, label: selected.name }, `${selected.id}|${selected.canonicalName}`),
      ctrl,
      (parentCtrl, subItem) => execSubItemFromGallery(parentCtrl, subItem, onExecute)
    );
    return true;
  }
  return false;
}

function openColorDropdownWithMemory(
  anchorEl: HTMLElement,
  ctrl: UiRibbonControl,
  onExecute: (control: UiRibbonControl, payloadValue?: string) => void
): void {
  showColorPalettePopup(
    anchorEl,
    ctrl,
    (targetCtrl, hexColor) => {
      recentSplitColors[targetCtrl.id] = hexColor;
      updateColorIndicatorBars(targetCtrl.id, hexColor);
      onExecute(targetCtrl, hexColor);
    },
    (parentCtrl, subItem) => execSubItemFromGallery(parentCtrl, subItem, onExecute)
  );
}

function handleDropdownSubItemSelect(
  anchorEl: HTMLElement,
  parentCtrl: UiRibbonControl,
  subItem: { id?: string; label?: string },
  onExecute: (control: UiRibbonControl, payloadValue?: string) => void
): void {
  if (subItem.id === "UnderLineColor") {
    openColorDropdownWithMemory(
      anchorEl,
      { ...parentCtrl, id: "UnderLineColor", label: subItem.label || parentCtrl.label },
      onExecute
    );
    return;
  }
  if (isMoreColorItemId(subItem.id || "", parentCtrl.id)) {
    openColorDialog({ onApply: (hexColor) => onExecute(parentCtrl, hexColor) });
    return;
  }
  if (isSnapColorItemId(subItem.id || "", parentCtrl.id)) {
    pickScreenColor((hexColor) => onExecute(parentCtrl, hexColor), showCommandExecutionToast);
    return;
  }
  const cleanSubId = subItem.id || `${parentCtrl.id}__${subItem.label ?? ""}`;
  const cleanLabel = subItem.label || parentCtrl.label;
  onExecute({ ...parentCtrl, id: cleanSubId, label: cleanLabel }, `${cleanSubId}|${subItem.label ?? ""}`);
}

function openControlDropdownForAnchor(
  anchorEl: HTMLElement,
  ctrl: UiRibbonControl,
  onExecute: (control: UiRibbonControl, payloadValue?: string) => void
): void {
  if (tryOpenWriterVisualGallery(anchorEl, ctrl, onExecute)) return;
  if (tryOpenSpecializedGalleryPopup(anchorEl, ctrl, onExecute)) return;
  if (isTablePickerControl(ctrl)) {
    showTableGridPickerPopup(
      anchorEl,
      ctrl,
      (targetCtrl, gridSpec) => onExecute(targetCtrl, gridSpec),
      (parentCtrl, subItem) => execSubItemFromGallery(parentCtrl, subItem, onExecute)
    );
    return;
  }
  if (isColorPickerControl(ctrl)) {
    openColorDropdownWithMemory(anchorEl, ctrl, onExecute);
    return;
  }
  if (hasControlDropdownMenu(ctrl)) {
    showControlSubmenuPopup(anchorEl, ctrl, (parentCtrl, subItem) =>
      handleDropdownSubItemSelect(anchorEl, parentCtrl, subItem, onExecute)
    );
    return;
  }
  onExecute(ctrl);
}

function handlePrimaryControlClick(
  btnEl: HTMLElement,
  ctrl: UiRibbonControl,
  onExecute: (control: UiRibbonControl, payloadValue?: string) => void
): void {
  if (SPLIT_ACTION_CONTROL_IDS.has(ctrl.id)) {
    if (isColorPickerControl(ctrl)) {
      const remembered = recentSplitColors[ctrl.id] ?? DEFAULT_SPLIT_COLORS[ctrl.id] ?? "#d93026";
      onExecute(ctrl, remembered);
    } else if (ctrl.id === "RbTableOutsideBorder" || ctrl.id === "TableOutsideBorder") {
      onExecute({ ...ctrl, id: getLastBorderSubCommand() });
    } else {
      onExecute(ctrl);
    }
    return;
  }
  openControlDropdownForAnchor(btnEl, ctrl, onExecute);
}

function createControlIconElement(ctrl: UiRibbonControl, sizePx = DEFAULT_LARGE_ICON_PX): HTMLElement | SVGSVGElement {
  return createOfficeIconNode({
    iconUrl: ctrl.iconUrl,
    commandId: ctrl.id,
    iconName: ctrl.iconName,
    label: ctrl.label || ctrl.id,
    sizePx,
    className: sizePx === DEFAULT_LARGE_ICON_PX ? "ribbon-ctrl-icon" : undefined
  });
}

function hasAnyControlPopup(ctrl: UiRibbonControl): boolean {
  return (
    hasControlDropdownMenu(ctrl) ||
    isColorPickerControl(ctrl) ||
    isTablePickerControl(ctrl) ||
    isThemeGalleryControl(ctrl) ||
    isWordArtGalleryControl(ctrl) ||
    ctrl.id === "RainbowStyle" ||
    isOmathGalleryOrSymbolControl(ctrl.id)
  );
}

const INLINE_MARGIN_DEFAULTS_CM: Readonly<Record<string, number>> = {
  "@Top": 2.54,
  "@Bottom": 2.54,
  "@Left": 3.17,
  "@Right": 3.17
};

function createInlinePageMarginSpinner(
  ctrl: UiRibbonControl,
  onExecute: (control: UiRibbonControl, payloadValue?: string) => void
): HTMLElement {
  const dirKey = (ctrl.rawText || "@Top").slice(1).toLowerCase();
  const wrap = document.createElement("label");
  wrap.className = "ribbon-inline-margin-spin";
  wrap.dataset.woCtrlId = ctrl.id;
  wrap.dataset.marginSide = dirKey;
  wrap.style.cssText = "display:inline-flex;align-items:center;gap:4px;font-size:11px;color:var(--text-primary, #334155);height:24px;";
  const titleSpan = Object.assign(document.createElement("span"), { textContent: `${ctrl.label}:` });
  const input = Object.assign(document.createElement("input"), {
    type: "number",
    step: "0.1",
    min: "0",
    max: "15",
    value: String(INLINE_MARGIN_DEFAULTS_CM[ctrl.rawText || "@Top"] ?? 2.54)
  });
  input.style.cssText = "width:54px;height:22px;border:1px solid var(--border-color, #cbd5e1);border-radius:3px;padding:0 4px;font-size:11px;background:var(--shell-bg, #ffffff);color:var(--text-primary, #1e293b);";
  input.addEventListener("change", () => {
    onExecute({ ...ctrl, id: `InlineMargin_${dirKey}` }, input.value);
  });
  wrap.append(titleSpan, input);
  return wrap;
}

function createDisplayForReviewSelectBox(
  ctrl: UiRibbonControl,
  onExecute: (control: UiRibbonControl, payloadValue?: string) => void
): HTMLElement {
  const sel = document.createElement("select");
  sel.className = "ribbon-inline-select";
  sel.dataset.woCtrlId = ctrl.id;
  sel.title = ctrl.label || ctrl.id;
  const modes: ReadonlyArray<readonly [string, string]> = [
    ["final_markup", t("writer.viewModes.displayFinalMarkup")],
    ["final", t("writer.viewModes.displayFinal")],
    ["original_markup", t("writer.viewModes.displayOriginalMarkup")],
    ["original", t("writer.viewModes.displayOriginal")]
  ];
  for (const [val, labelText] of modes) {
    sel.appendChild(Object.assign(document.createElement("option"), { value: val, textContent: labelText }));
  }
  const pageEl = typeof document !== "undefined" ? document.getElementById("wo-writer-active-page") : null;
  if (pageEl?.dataset.woReviewDisplayMode) sel.value = pageEl.dataset.woReviewDisplayMode;
  sel.addEventListener("change", () => {
    onExecute({ ...ctrl, id: "DisplayForReview" }, sel.value);
  });
  return sel;
}

const PDF_ZOOM_PRESET_OPTIONS = ["50%", "75%", "100%", "125%", "150%", "200%", "400%"] as const;

function createPdfZoomInlineWidget(
  ctrl: UiRibbonControl,
  onExecute: (control: UiRibbonControl, payloadValue?: string) => void
): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "ribbon-inline-pdf-zoom";
  wrap.dataset.woCtrlId = ctrl.id;
  wrap.title = t("shell.ribbon.pdfZoomTitle");
  wrap.style.cssText = "display:inline-flex;align-items:center;gap:0;height:24px;";
  const curText = `${getLastRenderedPdfZoom()}%`;
  const input = Object.assign(document.createElement("input"), {
    type: "text",
    className: "ribbon-pdf-zoom-input",
    value: curText
  });
  input.dataset.woPdfZoomInput = "1";
  const select = document.createElement("select");
  select.className = "ribbon-pdf-zoom-select";
  for (const pct of PDF_ZOOM_PRESET_OPTIONS) {
    select.appendChild(Object.assign(document.createElement("option"), { value: pct, textContent: pct }));
  }
  if ((PDF_ZOOM_PRESET_OPTIONS as readonly string[]).includes(curText)) select.value = curText;
  const commitZoom = (rawVal: string): void => {
    const trimmed = rawVal.trim();
    if (trimmed) onExecute(ctrl, trimmed);
  };
  input.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") { ev.preventDefault(); commitZoom(input.value); }
  });
  input.addEventListener("change", () => commitZoom(input.value));
  select.addEventListener("change", (ev) => {
    ev.stopPropagation();
    input.value = select.value;
    commitZoom(select.value);
  });
  wrap.append(input, select);
  return wrap;
}

function createPdfPageJumpInlineWidget(
  ctrl: UiRibbonControl,
  onExecute: (control: UiRibbonControl, payloadValue?: string) => void
): HTMLElement {
  const { currentPage, totalPages } = getPdfPageStatusSnapshot();
  const wrap = document.createElement("div");
  wrap.className = "ribbon-inline-pdf-page";
  wrap.dataset.woCtrlId = ctrl.id;
  wrap.title = t("shell.ribbon.pdfPageJumpTitle");
  wrap.style.cssText = "display:inline-flex;align-items:center;gap:4px;height:24px;font-size:11px;color:var(--text-primary, #334155);";
  const input = Object.assign(document.createElement("input"), {
    type: "number",
    min: "1",
    max: String(Math.max(1, totalPages)),
    className: "ribbon-pdf-page-input",
    value: String(currentPage)
  });
  input.dataset.woPdfPageInput = "1";
  input.style.cssText = "width:42px;height:22px;border:1px solid var(--border-color, #cbd5e1);border-radius:3px;padding:0 4px;font-size:11px;text-align:center;background:var(--shell-bg, #ffffff);color:var(--text-primary, #1e293b);";
  const totalSpan = Object.assign(document.createElement("span"), {
    className: "ribbon-pdf-page-total",
    textContent: `/ ${totalPages}`
  });
  const commitPage = (): void => {
    const trimmed = input.value.trim();
    if (trimmed) onExecute(ctrl, trimmed);
  };
  input.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") { ev.preventDefault(); commitPage(); }
  });
  input.addEventListener("change", () => commitPage());
  wrap.append(input, totalSpan);
  return wrap;
}

function resolveInlineWidgetForControl(
  ctrl: UiRibbonControl,
  onExecute: (control: UiRibbonControl, payloadValue?: string) => void
): HTMLElement | null {
  if (ctrl.id === "Start_Zoom%") return createPdfZoomInlineWidget(ctrl, onExecute);
  if (ctrl.id === "Start_PageIndexChanged" || ctrl.id === "PageSelect") {
    return createPdfPageJumpInlineWidget(ctrl, onExecute);
  }
  if (ctrl.id.includes("FontName")) return createFontFamilyComboBox(ctrl, onExecute);
  if (ctrl.id === "FontSize" || ctrl.id === "SmartArt_FontSize" || ctrl.id === "TextTool_FontSize" || ctrl.id === "Text_Tool_FontSize") {
    return createFontSizeComboBox(ctrl, onExecute);
  }
  if (ctrl.id === "NumberFormatGallery") return createNumberFormatComboBox(ctrl, onExecute);
  if (ctrl.id === "ChangeLineSpacing") return createLineSpacingComboBox(ctrl, onExecute);
  if (ctrl.id === "TOCLevelCbx") return createTocLevelSelectBox(ctrl, onExecute);
  if (ctrl.id === "PageSetup" && ["@Top", "@Left", "@Bottom", "@Right"].includes(ctrl.rawText || "")) {
    return createInlinePageMarginSpinner(ctrl, onExecute);
  }
  if (ctrl.id === "DisplayForReview") return createDisplayForReviewSelectBox(ctrl, onExecute);
  return null;
}

/** 同步功能区切换型/复选型按钮的 active 高亮状态及上下文依赖按钮的动态禁用状态。 */
export function syncRibbonToggleAndDynamicStates(
  activeCtrlIds: ReadonlySet<string>,
  monitoredToggleIds: ReadonlySet<string>,
  dynamicDisabledIds: ReadonlySet<string> = new Set()
): void {
  if (typeof document === "undefined") return;
  document.querySelectorAll<HTMLElement>(".ribbon-groups-band [data-wo-ctrl-id]").forEach((el) => {
    const id = el.dataset.woCtrlId ?? "";
    if (monitoredToggleIds.has(id)) {
      const isOn = activeCtrlIds.has(id);
      el.classList.toggle("active", isOn);
      el.setAttribute("aria-pressed", isOn ? "true" : "false");
    }
    if (el instanceof HTMLButtonElement && !el.classList.contains("is-unavailable")) {
      if (dynamicDisabledIds.has(id)) {
        el.disabled = true;
      } else if (id === "LockSideBySide" || id === "VerbSideBySide" || id === "ShowOrHideNoteSeparatorInReferenceTab") {
        el.disabled = false;
      }
    }
  });
}

function appendColorSplitIndicatorBar(btn: HTMLElement, ctrl: UiRibbonControl): void {
  if (!isColorPickerControl(ctrl)) return;
  const bar = document.createElement("span");
  bar.className = "ribbon-color-bar";
  const initialColor = recentSplitColors[ctrl.id] ?? DEFAULT_SPLIT_COLORS[ctrl.id] ?? "#d93026";
  bar.style.background = initialColor === "transparent" ? "linear-gradient(135deg,#fff,#cbd5e1)" : initialColor;
  btn.appendChild(bar);
}

function createLargeControlButton(
  ctrl: UiRibbonControl,
  onExecute: (control: UiRibbonControl, payloadValue?: string) => void
): HTMLElement {
  if (ctrl.controlType === "separator") {
    return Object.assign(document.createElement("div"), { className: "ribbon-ctrl-sep" });
  }
  const inlineWidget = resolveInlineWidgetForControl(ctrl, onExecute);
  if (inlineWidget) return inlineWidget;

  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "ribbon-ctrl-btn";
  btn.dataset.woCtrlId = ctrl.id;
  btn.title = buildControlTooltip(ctrl);
  btn.appendChild(createControlIconElement(ctrl, DEFAULT_LARGE_ICON_PX));
  appendColorSplitIndicatorBar(btn, ctrl);

  const labelSpan = Object.assign(document.createElement("span"), {
    className: "ribbon-ctrl-label",
    textContent: ctrl.label || ctrl.id
  });
  if (hasAnyControlPopup(ctrl)) {
    const arrowSpan = Object.assign(document.createElement("span"), {
      className: "ribbon-split-arrow-zone",
      textContent: " ▾",
      title: t("shell.ribbon.expandMoreOptions", { label: ctrl.label })
    });
    arrowSpan.addEventListener("click", (ev) => {
      ev.stopPropagation();
      openControlDropdownForAnchor(btn, ctrl, onExecute);
    });
    labelSpan.appendChild(arrowSpan);
  }
  btn.appendChild(labelSpan);
  btn.addEventListener("mousedown", (ev) => ev.preventDefault());
  btn.addEventListener("click", () => handlePrimaryControlClick(btn, ctrl, onExecute));
  if (ctrl.id.includes("FormatPainter")) {
    btn.addEventListener("dblclick", () => onExecute({ ...ctrl, id: "FormatPainterLock" }));
  }
  return btn;
}

function createCompactControlWidget(
  ctrl: UiRibbonControl,
  onExecute: (control: UiRibbonControl, payloadValue?: string) => void
): HTMLElement {
  const inlineWidget = resolveInlineWidgetForControl(ctrl, onExecute);
  if (inlineWidget) return inlineWidget;

  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "ribbon-compact-icon-btn";
  btn.dataset.woCtrlId = ctrl.id;
  btn.title = buildControlTooltip(ctrl);
  btn.appendChild(createControlIconElement(ctrl, COMPACT_ICON_PX));
  appendColorSplitIndicatorBar(btn, ctrl);

  if (hasControlDropdownMenu(ctrl) || isColorPickerControl(ctrl) || isOmathGalleryOrSymbolControl(ctrl.id)) {
    const caret = Object.assign(document.createElement("span"), {
      className: "ribbon-compact-caret",
      textContent: "▾",
      title: t("shell.ribbon.expandDropdown", { label: ctrl.label })
    });
    caret.addEventListener("click", (ev) => {
      ev.stopPropagation();
      openControlDropdownForAnchor(btn, ctrl, onExecute);
    });
    btn.appendChild(caret);
  }
  btn.addEventListener("mousedown", (ev) => ev.preventDefault());
  btn.addEventListener("click", () => handlePrimaryControlClick(btn, ctrl, onExecute));
  if (ctrl.id.includes("FormatPainter")) {
    btn.addEventListener("dblclick", () => onExecute({ ...ctrl, id: "FormatPainterLock" }));
  }
  return btn;
}

function renderClipboardGroupBody(
  controls: UiRibbonControl[],
  onExecute: (control: UiRibbonControl, payloadValue?: string) => void
): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "ribbon-clipboard-layout";
  const pasteCtrl =
    controls.find((ctrlItem) => ctrlItem.id.toLowerCase().includes("paste")) ?? controls[0];
  const otherCtrls = controls.filter(
    (ctrlItem) => ctrlItem !== pasteCtrl && ctrlItem.controlType !== "separator"
  );
  if (pasteCtrl) {
    wrap.appendChild(createLargeControlButton(pasteCtrl, onExecute));
  }
  const stack = document.createElement("div");
  stack.className = "ribbon-clipboard-stack";
  for (const itemCtrl of otherCtrls) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "ribbon-small-row-btn";
    btn.dataset.woCtrlId = itemCtrl.id;
    btn.title = itemCtrl.id.includes("FormatPainter")
      ? t("shell.ribbon.formatPainterTip")
      : itemCtrl.label;
    btn.appendChild(createControlIconElement(itemCtrl, COMPACT_ICON_PX));
    const span = document.createElement("span");
    span.textContent = itemCtrl.label;
    btn.appendChild(span);
    btn.addEventListener("mousedown", (ev) => ev.preventDefault());
    btn.addEventListener("click", () => handlePrimaryControlClick(btn, itemCtrl, onExecute));
    if (itemCtrl.id.includes("FormatPainter")) {
      btn.addEventListener("dblclick", () => onExecute({ ...itemCtrl, id: "FormatPainterLock" }));
    }
    stack.appendChild(btn);
  }
  wrap.appendChild(stack);
  return wrap;
}

function renderTwoRowCompactGroupBody(
  controls: UiRibbonControl[],
  onExecute: (control: UiRibbonControl, payloadValue?: string) => void
): HTMLElement {
  const validCtrls = controls.filter((ctrlItem) => ctrlItem.controlType !== "separator");
  const halfIndex = Math.ceil(validCtrls.length / 2);
  const wrap = document.createElement("div");
  wrap.className = "ribbon-two-row-layout";

  const firstRow = document.createElement("div");
  firstRow.className = "ribbon-compact-row";
  for (const ctrlItem of validCtrls.slice(0, halfIndex)) {
    firstRow.appendChild(createCompactControlWidget(ctrlItem, onExecute));
  }
  const secondRow = document.createElement("div");
  secondRow.className = "ribbon-compact-row";
  for (const ctrlItem of validCtrls.slice(halfIndex)) {
    secondRow.appendChild(createCompactControlWidget(ctrlItem, onExecute));
  }
  wrap.append(firstRow, secondRow);
  return wrap;
}

let unsubscribeRibbonStyleGallery: (() => void) | null = null;
const MAX_INLINE_STYLE_CARDS = 6;

function createInlineStylePresetCard(
  styleId: string,
  presetName: string,
  presetTag: string,
  presetSize: string,
  presetWeight: string,
  presetColor: string,
  isDefaultActive: boolean,
  onSelect: () => void
): HTMLButtonElement {
  const card = document.createElement("button");
  card.type = "button";
  card.className = isDefaultActive ? "ribbon-style-card active" : "ribbon-style-card";
  card.dataset.woStyleId = styleId;
  card.dataset.styleTag = presetTag;
  const sample = document.createElement("span");
  sample.style.fontSize = presetSize;
  sample.style.fontWeight = presetWeight;
  sample.style.color = presetColor;
  sample.textContent = "AaBbCc";
  const labelSpan = document.createElement("span");
  labelSpan.style.fontSize = "10px";
  labelSpan.style.color = "#646a73";
  labelSpan.textContent = presetName;
  card.append(sample, labelSpan);
  card.addEventListener("mousedown", (ev) => ev.preventDefault());
  card.addEventListener("click", () => onSelect());
  return card;
}

function createMoreStylesPopupTrigger(
  baseCtrl: UiRibbonControl | undefined,
  onExecute: (control: UiRibbonControl, payloadValue?: string) => void
): HTMLButtonElement {
  const moreBtn = document.createElement("button");
  moreBtn.type = "button";
  moreBtn.className = "wo-style-more-btn";
  moreBtn.title = t("shell.ribbon.moreStylesTitle");
  moreBtn.innerHTML = `<span>${t("shell.ribbon.moreWord")}</span><span>${t("shell.ribbon.stylesWord")}</span>`;
  moreBtn.addEventListener("mousedown", (ev) => ev.preventDefault());
  moreBtn.addEventListener("click", () => {
    showStyleGalleryPopup(
      moreBtn,
      (selected) => {
        if (baseCtrl) {
          onExecute({ ...baseCtrl, id: `Style_${selected.id}`, label: selected.name }, `${selected.id}|${selected.canonicalName}`);
        }
      },
      baseCtrl,
      (parentCtrl, subItem) => execSubItemFromGallery(parentCtrl, subItem, onExecute)
    );
  });
  return moreBtn;
}

function populateStyleGalleryCards(
  wrap: HTMLElement,
  baseCtrl: UiRibbonControl | undefined,
  onExecute: (control: UiRibbonControl, payloadValue?: string) => void
): void {
  wrap.innerHTML = "";
  const allPresets = getLocalizedStylePresets();
  const customFirst = [
    ...allPresets.filter((item) => item.id.startsWith("custom_")),
    ...allPresets.filter((item) => !item.id.startsWith("custom_"))
  ].slice(0, MAX_INLINE_STYLE_CARDS);
  customFirst.forEach((preset, idx) => {
    const card = createInlineStylePresetCard(
      preset.id,
      preset.name,
      preset.tag,
      preset.size,
      preset.weight,
      preset.color,
      idx === 0 && !preset.id.startsWith("custom_"),
      () => {
        if (baseCtrl) {
          onExecute({ ...baseCtrl, id: `Style_${preset.id}`, label: preset.name }, `${preset.id}|${preset.canonicalName}`);
        }
      }
    );
    wrap.appendChild(card);
  });
  wrap.appendChild(createMoreStylesPopupTrigger(baseCtrl, onExecute));
}

function renderStyleGalleryGroupBody(
  controls: UiRibbonControl[],
  onExecute: (control: UiRibbonControl, payloadValue?: string) => void
): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "ribbon-style-gallery";
  const baseCtrl = controls[0];
  populateStyleGalleryCards(wrap, baseCtrl, onExecute);
  unsubscribeRibbonStyleGallery?.();
  unsubscribeRibbonStyleGallery = subscribeStyleRegistry(() => {
    if (wrap.isConnected) populateStyleGalleryCards(wrap, baseCtrl, onExecute);
  });
  return wrap;
}

function deduplicateGroupControls(controls: UiRibbonControl[]): UiRibbonControl[] {
  const seenKeys = new Set<string>();
  const result: UiRibbonControl[] = [];
  for (const item of controls) {
    if (item.controlType === "separator") {
      result.push(item);
      continue;
    }
    const key = `${item.id}|${item.label || item.id}`.trim();
    const visibleLabel = (item.label || "").trim();
    const labelKey = visibleLabel ? `lbl:${visibleLabel}` : "";
    if ((key && seenKeys.has(key)) || (labelKey && seenKeys.has(labelKey))) continue;
    if (key) seenKeys.add(key);
    if (labelKey) seenKeys.add(labelKey);
    result.push(item);
  }
  return result;
}

const GROUP_DIALOG_LAUNCHER_CMD: Readonly<Record<string, string>> = {
  RB_Font: "Font",
  RB_Paragraph: "Paragraph",
  RB_Style: "StyleFormat",
  RB_PageSetup: "PageSetup",
  RB_Footnotes: "FootAndEndNote"
};

function appendGroupLauncherIfSupported(
  titleDiv: HTMLElement,
  groupId: string,
  titleText: string,
  onExecute: (control: UiRibbonControl, payloadValue?: string) => void
): void {
  const launcherCmd = GROUP_DIALOG_LAUNCHER_CMD[groupId];
  if (!launcherCmd) return;
  const launcherBtn = Object.assign(document.createElement("button"), {
    type: "button",
    className: "ribbon-group-launcher",
    textContent: "↘",
    title: t("shell.overlays.launcherTip", { title: titleText })
  });
  launcherBtn.style.cssText =
    "border:none;background:transparent;color:var(--text-secondary, #64748b);font-size:10px;line-height:1;padding:0 2px;cursor:pointer;";
  launcherBtn.addEventListener("mousedown", (ev) => ev.preventDefault());
  launcherBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    onExecute({ id: launcherCmd, xmlTag: "button", nativeCmd: launcherCmd, idMso: "", controlType: "0", label: titleText, rawText: titleText, iconName: "", iconUrl: "", rbHotKey: "", shortcutHint: "", fontSizeList: [], targetModule: "", subItems: [] });
  });
  titleDiv.appendChild(launcherBtn);
}

function sanitizeSubItemsForAiPolicy(ctrl: UiRibbonControl, aiAllowed: boolean): UiRibbonControl["subItems"] {
  if (aiAllowed || !ctrl.subItems || ctrl.subItems.length === 0) {
    return ctrl.subItems;
  }
  return ctrl.subItems.filter((sub) => {
    const subId = sub.id ?? "";
    return !isModelBackedControlId(subId) && !isModelBackedSubItemId(subId);
  });
}

function createRibbonGroupElement(
  tabId: string,
  group: UiRibbonGroup,
  onExecute: (control: UiRibbonControl, payloadValue?: string) => void
): HTMLElement | null {
  const aiAllowed = isEmbeddedAiAllowedInCurrentSession();
  const translatedControls = group.controls
    .map((ctrl, idx) => ({ ctrl, idx }))
    .filter(({ ctrl }) => isPureOfflineRibbonControl(ctrl))
    .map(({ ctrl, idx }) => ({
      ...ctrl,
      label: tRibbonControl(group.id, ctrl.id, idx, ctrl.label),
      subItems: sanitizeSubItemsForAiPolicy(ctrl, aiAllowed)
    }));
  const localControls = deduplicateGroupControls(translatedControls);
  if (localControls.length === 0) return null;

  const grpEl = document.createElement("div");
  grpEl.className = "ribbon-group";
  if (group.id === "RB_ClipboardWrapper") {
    grpEl.appendChild(renderClipboardGroupBody(localControls, onExecute));
  } else if (TWO_ROW_GROUP_IDS.has(group.id)) {
    grpEl.appendChild(renderTwoRowCompactGroupBody(localControls, onExecute));
  } else if (group.id === "RB_Style") {
    grpEl.appendChild(renderStyleGalleryGroupBody(localControls, onExecute));
  } else {
    const ctrlsRow = document.createElement("div");
    ctrlsRow.className = "ribbon-group-controls";
    for (const ctrl of localControls) {
      ctrlsRow.appendChild(createLargeControlButton(ctrl, onExecute));
    }
    grpEl.appendChild(ctrlsRow);
  }

  const titleDiv = document.createElement("div");
  titleDiv.className = "ribbon-group-title";
  titleDiv.style.cssText = "display:flex;align-items:center;justify-content:center;gap:4px;position:relative;";
  const titleText =
    group.id === "RB_ModelSmartTools"
      ? t("shell.ribbon.smartToolsGroup")
      : tRibbonGroup(tabId, group.id, group.title);
  titleDiv.appendChild(document.createTextNode(titleText));
  appendGroupLauncherIfSupported(titleDiv, group.id, titleText, onExecute);
  grpEl.appendChild(titleDiv);
  return grpEl;
}

let isRibbonBodyCollapsed = false;

export function toggleRibbonCollapsed(): boolean {
  isRibbonBodyCollapsed = !isRibbonBodyCollapsed;
  const band = document.querySelector<HTMLElement>(".ribbon-groups-band");
  if (band) band.style.display = isRibbonBodyCollapsed ? "none" : "";
  return isRibbonBodyCollapsed;
}

function createRibbonCollapseToggleBtn(
  activeTabId: string,
  onSelectTab: (tabId: string) => void
): HTMLButtonElement {
  const collapseBtn = document.createElement("button");
  collapseBtn.type = "button";
  collapseBtn.className = "shell-action-pill ribbon-collapse-btn";
  collapseBtn.style.cssText = "margin-left:auto;font-size:11px;padding:2px 8px;cursor:pointer;";
  collapseBtn.title = t("shell.overlays.collapseRibbonTip");
  collapseBtn.textContent = isRibbonBodyCollapsed ? "⌄" : "⌃";
  collapseBtn.addEventListener("click", () => {
    isRibbonBodyCollapsed = !isRibbonBodyCollapsed;
    onSelectTab(activeTabId);
  });
  return collapseBtn;
}

function buildRibbonTabButton(
  compKind: WoComponentKind,
  tab: UiRibbonTab,
  activeTabId: string,
  onSelectRibbonTab: (tabId: string) => void
): HTMLButtonElement {
  const localTitle = tRibbonTab(compKind, tab.id, tab.title);
  const btn = Object.assign(document.createElement("button"), { type: "button", textContent: localTitle, title: localTitle });
  const isActive = tab.id === activeTabId;
  btn.className = ["ribbon-tab-btn", "ribbon-tab", isActive ? "active" : "", tab.isContextual ? "contextual" : ""].filter(Boolean).join(" ");
  if (tab.isContextual && tab.contextColor) {
    btn.style.borderTop = `3px solid ${tab.contextColor}`;
    btn.style.background = isActive ? "var(--surface-bg, #ffffff)" : `${tab.contextColor}22`;
  }
  btn.addEventListener("click", () => {
    if (isRibbonBodyCollapsed && !isActive) isRibbonBodyCollapsed = false;
    onSelectRibbonTab(tab.id);
  });
  btn.addEventListener("dblclick", () => {
    isRibbonBodyCollapsed = !isRibbonBodyCollapsed;
    onSelectRibbonTab(tab.id);
  });
  return btn;
}

function createTabStripElement(
  compKind: WoComponentKind,
  tabs: UiRibbonTab[],
  activeTabId: string,
  activeContextualIds: Set<string>,
  callbacks: RibbonCallbacks
): HTMLElement {
  const strip = Object.assign(document.createElement("div"), { className: "ribbon-tab-strip" });
  const fileBtn = Object.assign(document.createElement("button"), {
    type: "button",
    className: "ribbon-file-menu-btn",
    textContent: t("shell.ribbon.fileButton")
  });
  fileBtn.addEventListener("click", () => showFileDropdownMenu(fileBtn, callbacks.onExecuteFileAction, compKind));
  strip.appendChild(fileBtn);
  const visibleTabs = tabs.filter((tabItem) => !tabItem.isContextual || isContextualVisible || activeContextualIds.has(tabItem.id));
  for (const tab of visibleTabs) {
    strip.appendChild(buildRibbonTabButton(compKind, tab, activeTabId, callbacks.onSelectRibbonTab));
  }
  strip.appendChild(createRibbonCollapseToggleBtn(activeTabId, callbacks.onSelectRibbonTab));
  return strip;
}

function buildToolsModelGroup(allTabs: UiRibbonTab[]): UiRibbonGroup | null {
  if (!isEmbeddedAiAllowedInCurrentSession()) return null;
  const wsTab = allTabs.find((tabItem) => tabItem.id === "CT_WorkSpace");
  if (!wsTab) return null;
  const pickedControls: UiRibbonControl[] = [];
  for (const grp of wsTab.groups) {
    for (const ctrl of grp.controls) {
      if ((ctrl.id === "KAppCommand" && ctrl.label === "AI听记") || ctrl.id === "app_CT_WorkSpace_AK20250819VFFERA_") {
        pickedControls.push(ctrl);
      }
    }
  }
  if (pickedControls.length === 0) return null;
  return {
    id: "RB_ModelSmartTools",
    xmlTag: "group",
    title: "智能工具",
    rawTitle: "智能工具",
    iconUrl: "",
    controls: pickedControls
  };
}

function makeRibbonActionControl(id: string, label: string, targetModule: string): UiRibbonControl {
  return {
    id,
    xmlTag: "button",
    nativeCmd: id,
    idMso: id,
    controlType: "button",
    label,
    rawText: label,
    iconName: "",
    iconUrl: "",
    rbHotKey: "",
    shortcutHint: "",
    fontSizeList: [],
    targetModule,
    subItems: []
  };
}

function buildFrontierAdvancedToolsGroup(compKind: WoComponentKind, activeTabId: string): UiRibbonGroup | null {
  const isTargetTab = activeTabId === "CT_Tools" || activeTabId === "CT_DevelopTools" || activeTabId === "CT_Home" || activeTabId === "CT_Start";
  if (!isTargetTab) return null;
  const isEn = isEnglishLocale();
  const controlsByComp: Record<WoComponentKind, UiRibbonControl[]> = {
    writer: [
      makeRibbonActionControl("macrorecorderpanel", isEn ? "Macro Recorder" : "宏录制器", "writer"),
      makeRibbonActionControl("mailmergemapping", isEn ? "Mail Merge Map" : "邮件合并映射", "writer"),
      makeRibbonActionControl("docslimbatch", isEn ? "Slim & Batch" : "文档瘦身", "writer")
    ],
    et: [
      makeRibbonActionControl("slicerfloatingcard", isEn ? "Slicer Card" : "切片器卡片", "et"),
      makeRibbonActionControl("pivotcalculatedfield", isEn ? "Calc Field" : "透视计算字段", "et"),
      makeRibbonActionControl("powerquery", isEn ? "Power Query" : "数据清洗管道", "et")
    ],
    wpp: [
      makeRibbonActionControl("smartarttoolbar", isEn ? "SmartArt Bar" : "SmartArt 工具栏", "wpp"),
      makeRibbonActionControl("animpathmedia", isEn ? "Path & Media" : "路径与媒体裁剪", "wpp"),
      makeRibbonActionControl("animtimeline", isEn ? "Anim Timeline" : "动画时间轴", "wpp"),
      makeRibbonActionControl("presenterdualscreen", isEn ? "Presenter View" : "双屏演讲者视图", "wpp")
    ],
    pdf: [
      makeRibbonActionControl("pdfocr", isEn ? "Offline OCR" : "离线 OCR", "pdf"),
      makeRibbonActionControl("pdfreflow", isEn ? "Paragraph Reflow" : "段落图文重排", "pdf")
    ]
  };
  const controls = controlsByComp[compKind];
  if (!controls || controls.length === 0) return null;
  return {
    id: `RB_FrontierTools_${compKind}`,
    xmlTag: "group",
    title: isEn ? "Advanced Tools" : "高阶工具",
    rawTitle: isEn ? "Advanced Tools" : "高阶工具",
    iconUrl: "",
    controls
  };
}

export function renderRibbon(
  shell: ComponentRibbonShell,
  activeRibbonTabId: string,
  callbacks: RibbonCallbacks,
  activeContextualTabIds: string[] = [],
  compKind: WoComponentKind = "writer"
): HTMLElement {
  const wrapper = document.createElement("section");
  wrapper.className = "ribbon-ribbon-wrapper";
  const activeContextSet = new Set(activeContextualTabIds);

  const offlineTabs = shell.ribbonTabs.filter(isPureOfflineRibbonTab);
  const candidateTab = offlineTabs.find((item) => item.id === activeRibbonTabId);
  const isCandidateVisible =
    candidateTab &&
    (!candidateTab.isContextual || isContextualVisible || activeContextSet.has(candidateTab.id));
  const activeTab = isCandidateVisible ? candidateTab : offlineTabs[0];
  const resolvedTabId = activeTab ? activeTab.id : "";

  wrapper.appendChild(createTabStripElement(compKind, offlineTabs, resolvedTabId, activeContextSet, callbacks));

  const groupsBand = document.createElement("div");
  groupsBand.className = "ribbon-groups-band";
  if (isRibbonBodyCollapsed) groupsBand.style.display = "none";
  if (activeTab) {
    const extraGroup = activeTab.id === "CT_Tools" ? buildToolsModelGroup(shell.ribbonTabs) : null;
    const frontierGroup = buildFrontierAdvancedToolsGroup(compKind, activeTab.id);
    const allGroups = [
      ...activeTab.groups,
      ...(extraGroup ? [extraGroup] : []),
      ...(frontierGroup ? [frontierGroup] : [])
    ];
    for (const grp of allGroups) {
      const grpNode = createRibbonGroupElement(activeTab.id, grp, callbacks.onExecuteCommand);
      if (grpNode) groupsBand.appendChild(grpNode);
    }
  }
  wrapper.appendChild(groupsBand);
  return wrapper;
}
