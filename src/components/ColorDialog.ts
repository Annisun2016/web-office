/**
 * 通用「颜色」对话框（「颜色」与「高级」两页）：「其他颜色」「其他填充颜色」「其他轮廓颜色」等入口共用。
 * 控件对象名与界面原文依据见 docs/writer-provenance.json 的 ColorDialog 条目。
 */

import { t } from "../i18n";
import {
  buildHexPaletteRows,
  colorToModeValues,
  formatHexColor,
  getModeChannelMax,
  hslToRgb,
  modeValuesToColor,
  parseCssColor,
  parseHexColor,
  rgbToHsl,
  type ColorModeKind,
  type RgbColor
} from "./ColorModel";
import { openWriterFormDialog } from "./WriterFormDialog";

const DIALOG_WIDTH_PX = 480;
const COLOR_DIALOG_ID = "wo-color-dialog";
const HS_PICKER_WIDTH_PX = 240;
const HS_PICKER_HEIGHT_PX = 160;
const CHANNEL_MAX = 255;
const INPUT_CSS = "height:24px;padding:0 4px;border:1px solid var(--ribbon-border);border-radius:3px;box-sizing:border-box;font-size:12px;width:72px;";
const MODE_FIELDS: Readonly<Record<ColorModeKind, readonly string[]>> = {
  rgb: ["shell.colorDialog.red", "shell.colorDialog.green", "shell.colorDialog.blue"],
  hsl: ["shell.colorDialog.hue", "shell.colorDialog.saturation", "shell.colorDialog.luminance"],
  cmyk: ["shell.colorDialog.cyan", "shell.colorDialog.magenta", "shell.colorDialog.yellow", "shell.colorDialog.black"]
};
const FIELD_OBJECT_NAMES = ["csbFirstValue", "csbSecondValue", "csbThirdValue", "csbFourthValue"];

interface ColorDialogContext {
  current: RgbColor;
  next: RgbColor;
  mode: ColorModeKind;
  newSwatch: HTMLElement | null;
  hexInput: HTMLInputElement | null;
  fieldsHost: HTMLElement | null;
  lumSlider: HTMLInputElement | null;
  hsMarker: HTMLElement | null;
}

export interface ColorDialogOptions {
  /** 当前颜色（CSS 颜色或 #rrggbb）；缺省为黑色。 */
  initialColor?: string;
  onApply: (hexColor: string) => void;
}

function buildCaption(labelKey: string): HTMLElement {
  const caption = document.createElement("span");
  caption.style.cssText = "display:inline-block;min-width:72px;font-size:12px;color:var(--text-primary);";
  caption.textContent = t(labelKey);
  return caption;
}

function buildNumberField(objectName: string, value: number, maxValue: number, onCommit: (value: number) => void): HTMLInputElement {
  const input = document.createElement("input");
  input.type = "number";
  input.name = objectName;
  input.dataset.objectName = objectName;
  input.min = "0";
  input.max = String(maxValue);
  input.value = String(value);
  input.style.cssText = INPUT_CSS;
  input.addEventListener("change", () => onCommit(Number(input.value)));
  return input;
}

function renderModeFields(ctx: ColorDialogContext): void {
  const host = ctx.fieldsHost;
  if (!host) return;
  host.replaceChildren();
  const values = colorToModeValues(ctx.next, ctx.mode);
  const maxValue = getModeChannelMax(ctx.mode);
  MODE_FIELDS[ctx.mode].forEach((labelKey, index) => {
    const row = document.createElement("label");
    row.style.cssText = "display:flex;align-items:center;gap:6px;margin-bottom:6px;";
    const field = buildNumberField(FIELD_OBJECT_NAMES[index], values[index] ?? 0, maxValue, (value) => {
      const nextValues = colorToModeValues(ctx.next, ctx.mode);
      nextValues[index] = value;
      setNextColor(ctx, modeValuesToColor(nextValues, ctx.mode));
    });
    row.append(buildCaption(labelKey), field);
    host.appendChild(row);
  });
}

function syncDialogControls(ctx: ColorDialogContext): void {
  const hex = formatHexColor(ctx.next);
  if (ctx.newSwatch) ctx.newSwatch.style.background = hex;
  if (ctx.hexInput && ctx.hexInput.value.toLowerCase() !== hex.slice(1)) ctx.hexInput.value = hex.slice(1);
  const hsl = rgbToHsl(ctx.next);
  if (ctx.lumSlider) ctx.lumSlider.value = String(hsl.luminance);
  if (ctx.hsMarker) {
    ctx.hsMarker.style.left = `${(hsl.hue / CHANNEL_MAX) * HS_PICKER_WIDTH_PX - 4}px`;
    ctx.hsMarker.style.top = `${(1 - hsl.saturation / CHANNEL_MAX) * HS_PICKER_HEIGHT_PX - 4}px`;
  }
  renderModeFields(ctx);
}

function setNextColor(ctx: ColorDialogContext, color: RgbColor): void {
  ctx.next = color;
  syncDialogControls(ctx);
}

function buildPaletteTab(ctx: ColorDialogContext, onConfirmColor: () => void): HTMLElement {
  const panel = document.createElement("div");
  panel.dataset.objectName = "HexPicker";
  panel.style.cssText = "display:flex;flex-direction:column;align-items:center;gap:3px;padding:6px 0;";
  for (const rowColors of buildHexPaletteRows()) {
    const row = document.createElement("div");
    row.style.cssText = "display:flex;gap:3px;";
    for (const hex of rowColors) {
      const swatch = document.createElement("button");
      swatch.type = "button";
      swatch.className = "wo-color-dialog-swatch";
      swatch.dataset.color = hex;
      swatch.title = hex;
      swatch.style.cssText = `width:18px;height:18px;border:1px solid #cbd5e1;border-radius:50%;background:${hex};cursor:pointer;padding:0;`;
      swatch.addEventListener("click", () => setNextColor(ctx, parseCssColor(hex)));
      swatch.addEventListener("dblclick", () => { setNextColor(ctx, parseCssColor(hex)); onConfirmColor(); });
      row.appendChild(swatch);
    }
    panel.appendChild(row);
  }
  return panel;
}

function buildHsPicker(ctx: ColorDialogContext): HTMLElement {
  const picker = document.createElement("div");
  picker.dataset.objectName = "HsPicker";
  picker.style.cssText = `position:relative;width:${HS_PICKER_WIDTH_PX}px;height:${HS_PICKER_HEIGHT_PX}px;cursor:crosshair;border:1px solid #cbd5e1;` +
    "background:linear-gradient(to bottom, rgba(128,128,128,0), #808080), linear-gradient(to right, #f00, #ff0, #0f0, #0ff, #00f, #f0f, #f00);";
  const marker = document.createElement("div");
  marker.style.cssText = "position:absolute;width:8px;height:8px;border:1px solid #ffffff;border-radius:50%;box-shadow:0 0 0 1px #000000;pointer-events:none;";
  picker.appendChild(marker);
  ctx.hsMarker = marker;
  picker.addEventListener("mousedown", (event) => {
    const rect = picker.getBoundingClientRect();
    const hue = Math.round(((event.clientX - rect.left) / rect.width) * CHANNEL_MAX);
    const saturation = Math.round((1 - (event.clientY - rect.top) / rect.height) * CHANNEL_MAX);
    const luminance = rgbToHsl(ctx.next).luminance || CHANNEL_MAX / 2;
    setNextColor(ctx, hslToRgb({ hue, saturation, luminance }));
  });
  return picker;
}

function buildLumSlider(ctx: ColorDialogContext): HTMLInputElement {
  const slider = document.createElement("input");
  slider.type = "range";
  slider.name = "LPicker";
  slider.dataset.objectName = "LPicker";
  slider.min = "0";
  slider.max = String(CHANNEL_MAX);
  slider.style.cssText = `writing-mode:vertical-lr;direction:rtl;height:${HS_PICKER_HEIGHT_PX}px;`;
  slider.addEventListener("input", () => {
    const hsl = rgbToHsl(ctx.next);
    setNextColor(ctx, hslToRgb({ ...hsl, luminance: Number(slider.value) }));
  });
  ctx.lumSlider = slider;
  return slider;
}

function buildModeSelect(ctx: ColorDialogContext): HTMLElement {
  const row = document.createElement("label");
  row.style.cssText = "display:flex;align-items:center;gap:6px;margin-bottom:8px;";
  const select = document.createElement("select");
  select.name = "cbColorMode";
  select.dataset.objectName = "cbColorMode";
  select.style.cssText = "height:24px;font-size:12px;";
  for (const mode of ["rgb", "hsl", "cmyk"] as const) {
    const option = document.createElement("option");
    option.value = mode;
    option.textContent = t(`shell.colorDialog.mode_${mode}`);
    select.appendChild(option);
  }
  select.value = ctx.mode;
  select.addEventListener("change", () => { ctx.mode = select.value as ColorModeKind; renderModeFields(ctx); });
  row.append(buildCaption("shell.colorDialog.colorMode"), select);
  return row;
}

function buildHexRow(ctx: ColorDialogContext): HTMLElement {
  const row = document.createElement("label");
  row.style.cssText = "display:flex;align-items:center;gap:6px;";
  const input = document.createElement("input");
  input.type = "text";
  input.name = "editHex";
  input.dataset.objectName = "editHex";
  input.maxLength = 6;
  input.style.cssText = INPUT_CSS;
  input.addEventListener("input", () => {
    const parsed = parseHexColor(input.value);
    if (parsed) setNextColor(ctx, parsed);
  });
  ctx.hexInput = input;
  row.append(buildCaption("shell.colorDialog.hex"), input);
  return row;
}

function buildAdvancedTab(ctx: ColorDialogContext): HTMLElement {
  const panel = document.createElement("div");
  panel.dataset.objectName = "KColorCircleHsv";
  panel.style.display = "none";
  const pickerRow = document.createElement("div");
  pickerRow.style.cssText = "display:flex;gap:10px;margin-bottom:10px;";
  pickerRow.append(buildHsPicker(ctx), buildLumSlider(ctx));
  const fieldsHost = document.createElement("div");
  ctx.fieldsHost = fieldsHost;
  panel.append(pickerRow, buildModeSelect(ctx), fieldsHost, buildHexRow(ctx));
  return panel;
}

function buildDualSwatch(ctx: ColorDialogContext): HTMLElement {
  const box = document.createElement("div");
  box.dataset.objectName = "DualColors";
  box.style.cssText = "display:flex;flex-direction:column;align-items:center;gap:2px;font-size:12px;color:var(--text-primary);";
  const newLabel = document.createElement("span");
  newLabel.textContent = t("shell.colorDialog.newColor");
  const newSwatch = document.createElement("div");
  newSwatch.dataset.role = "new-color";
  newSwatch.style.cssText = "width:56px;height:28px;border:1px solid #94a3b8;";
  const currentSwatch = document.createElement("div");
  currentSwatch.dataset.role = "current-color";
  currentSwatch.style.cssText = `width:56px;height:28px;border:1px solid #94a3b8;background:${formatHexColor(ctx.current)};`;
  const currentLabel = document.createElement("span");
  currentLabel.textContent = t("shell.colorDialog.current");
  ctx.newSwatch = newSwatch;
  box.append(newLabel, newSwatch, currentSwatch, currentLabel);
  return box;
}

function buildTabStrip(panels: HTMLElement[]): HTMLElement {
  const strip = document.createElement("div");
  strip.style.cssText = "display:flex;gap:4px;border-bottom:1px solid var(--ribbon-border);margin-bottom:8px;";
  const buttons = ["shell.colorDialog.tabColors", "shell.colorDialog.tabAdvanced"].map((labelKey, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "shell-action-pill";
    button.dataset.tabIndex = String(index);
    button.textContent = t(labelKey);
    return button;
  });
  const activate = (activeIndex: number): void => {
    panels.forEach((panel, index) => { panel.style.display = index === activeIndex ? "" : "none"; });
    buttons.forEach((button, index) => { button.style.fontWeight = index === activeIndex ? "700" : "400"; });
  };
  buttons.forEach((button, index) => button.addEventListener("click", () => activate(index)));
  activate(0);
  strip.append(...buttons);
  return strip;
}

export function openColorDialog(options: ColorDialogOptions): void {
  const start = parseCssColor(options.initialColor ?? "#000000");
  const ctx: ColorDialogContext = { current: start, next: start, mode: "rgb", newSwatch: null, hexInput: null, fieldsHost: null, lumSlider: null, hsMarker: null };
  let closeDialog = (): void => {};
  const confirmColor = (): void => { options.onApply(formatHexColor(ctx.next)); closeDialog(); };
  const paletteTab = buildPaletteTab(ctx, confirmColor);
  const advancedTab = buildAdvancedTab(ctx);
  const tabsHost = document.createElement("div");
  tabsHost.style.cssText = "flex:1;min-width:0;";
  tabsHost.append(buildTabStrip([paletteTab, advancedTab]), paletteTab, advancedTab);
  const body = document.createElement("div");
  body.dataset.objectName = "KColorDialog";
  body.style.cssText = "display:flex;gap:12px;align-items:flex-start;";
  body.append(tabsHost, buildDualSwatch(ctx));
  syncDialogControls(ctx);
  closeDialog = openWriterFormDialog({
    title: t("shell.colorDialog.title"),
    dialogId: COLOR_DIALOG_ID,
    body,
    widthPx: DIALOG_WIDTH_PX,
    onConfirm: () => { options.onApply(formatHexColor(ctx.next)); }
  });
}

/** 「其他颜色」类下拉项：打开颜色对话框而不是直接执行命令。 */
export const MORE_COLOR_ITEM_ID_REGEX = /^(?:(?:Graphic|SmartArt|InkDraw)?More(?:Font|Fill|Line|Table|Background|FontOutline)?\w*Colou?rs?|MoreFill|MoreOutline|Picture_?Colou?rs?|\w*More\w*Colou?rs?(?:In\w+Tab)?)$/i;

/** 父命令已能按「#rrggbb」参数设置颜色的控件；其余控件的「其他颜色」项暂按原样执行。 */
const COLOR_DIALOG_PARENT_IDS: ReadonlySet<string> = new Set([
  "FontColor",
  "FillColor",
  "UnderLineColor",
  "TableShadingColor",
  "TableShading",
  "RbNewBackGroundColor",
  "FillColorInDrawingToolTab",
  "LineColorInDrawingToolTab",
  "m_Style_LineColor_PictureStyle",
  "PictureReColor",
  "SmartArtTextFontColor",
  "SmartArtLineColorInDrawingToolTab",
  "GraphicFillColor",
  "GraphicLineColor",
  "TextFill",
  "FontOutLine",
  "TableBorderColor",
  "InkDrawColorGallery",
  "CellFillColorInHomeTab",
  "FontColorInHomeTab",
  "FontColorInTextToolTab",
  "SparklineSeriesColor",
  "ReadingLayoutAndColor",
  "m_rShapeFillColor",
  "m_rShapeLineColor",
  "m_rPictureLineColor",
  "FontColorGallery",
  "FillColorInHomeTab",
  "ShapeLine",
  "FontColorInSlideMasterTab",
  "FontColorInTableToolTab",
  "FillColorInDesignTableTab",
  "m_Style_FillColor_ShapeStyle",
  "m_Style_LineColor_ShapeStyle",
  "m_Style_FillColor_GraphicStyle",
  "m_Style_LineColor_GraphicStyle",
  "TextBoxBkColorSetting",
  "TextBoxBorderColorSetting",
  "TMBoxBkColorSetting",
  "TMBoxBorderColorSetting",
  "ShapeFillColorSetting",
  "ShapeBorderColorSetting",
  "EditText_HighLight",
  "EditText_FontColor",
  "Path_FillColorSetting",
  "Path_BorderColorSetting",
  "FormFontColorSetting",
  "FormBoxBkColorSetting",
  "FormBoxBorderColorSetting",
  "InkDrawColorSetting",
  "Graffiti_Color",
  "TableCellFillColorSetting"
]);

export function isMoreColorItemId(itemId: string, parentId: string): boolean {
  return MORE_COLOR_ITEM_ID_REGEX.test(itemId) && COLOR_DIALOG_PARENT_IDS.has(parentId);
}

/** 「取色器」下拉项：从屏幕取色后按所选颜色执行父命令（原版取色命令的命令名与父命令相同）。 */
const SNAP_COLOR_ITEM_ID_REGEX = /^(?:(?:Graphic|SmartArt|InkDraw|Rb)?Snap(?:per)?\w*|\w*Snap(?:per)?\w*Colou?rs?)$/i;

export function isSnapColorItemId(itemId: string, parentId: string): boolean {
  return SNAP_COLOR_ITEM_ID_REGEX.test(itemId) && COLOR_DIALOG_PARENT_IDS.has(parentId);
}

interface EyeDropperPickResult {
  sRGBHex: string;
}

interface EyeDropperInstance {
  open: () => Promise<EyeDropperPickResult>;
}

type EyeDropperConstructor = new () => EyeDropperInstance;

function getEyeDropperConstructor(): EyeDropperConstructor | null {
  const host = window as Window & { EyeDropper?: EyeDropperConstructor };
  return typeof host.EyeDropper === "function" ? host.EyeDropper : null;
}

/** 屏幕取色：使用浏览器的取色器接口；不支持或出错时通过 onError 提示，用户按 Esc 取消时不做任何操作。 */
export function pickScreenColor(onPicked: (hexColor: string) => void, onError: (message: string) => void): void {
  const EyeDropperCtor = getEyeDropperConstructor();
  if (!EyeDropperCtor) {
    onError(t("shell.colorDialog.eyeDropperUnsupported"));
    return;
  }
  new EyeDropperCtor()
    .open()
    .then((result) => onPicked(formatHexColor(parseCssColor(result.sRGBHex))))
    .catch((err: unknown) => {
      const isUserCancel = err instanceof DOMException && err.name === "AbortError";
      if (!isUserCancel) onError(t("shell.colorDialog.eyeDropperFailed", { detail: err instanceof Error ? err.message : String(err) }));
    });
}
