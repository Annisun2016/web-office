/**
 * 开始 → 设置 → 字体 对话框（「字体」与「字符间距」两页）。
 * 控件对象名与界面原文依据见 docs/writer-provenance.json 的 Font 条目。
 */

import { showNativeDialogModal } from "../components/RibbonPopupMenu";
import { openColorDialog } from "../components/ColorDialog";
import { escapeHtmlText, openWriterFormDialog } from "../components/WriterFormDialog";
import { t } from "../i18n";
import {
  EFFECT_KEYS,
  EMPHASIS_KINDS,
  FONT_DIALOG_MAX_MEASURE_PT,
  FONT_DIALOG_MIN_MEASURE_PT,
  POSITION_KINDS,
  SPACING_KINDS,
  UNDERLINE_KINDS,
  USE_ASIAN_FONT,
  buildFontCssMap,
  isMeasureInRange,
  splitFontFamilies,
  toggleFontEffect,
  type FontDialogState,
  type FontEffectKey
} from "./FontDialogSettings";
import { FULL_WO_FONT_FAMILIES, formatFontSizePtDisplay, getLocalizedFontSizeOptions, validateAndParseFontSizeInput } from "./FontSizeScale";

const DIALOG_WIDTH_PX = 560;
const ROW_CSS = "display:flex;gap:12px;margin-bottom:10px;font-size:12px;color:var(--text-primary,#1f2329);";
const FIELD_CSS = "display:flex;flex-direction:column;gap:4px;flex:1;min-width:0;";
const INPUT_CSS = "height:24px;padding:0 4px;border:1px solid var(--ribbon-border,#cbd5e1);border-radius:3px;box-sizing:border-box;font-size:12px;width:100%;";
const GROUP_TITLE_CSS = "font-size:12px;font-weight:600;margin:8px 0 6px;color:var(--text-primary,#1f2329);";
const PREVIEW_CSS = "height:64px;border:1px solid #cbd5e1;border-radius:4px;background:#ffffff;color:#1f2329;display:flex;align-items:center;justify-content:center;overflow:hidden;";
const STYLE_OPTIONS: ReadonlyArray<{ value: string; labelKey: string }> = [
  { value: "regular", labelKey: "writer.fontDialog.styleRegular" },
  { value: "italic", labelKey: "writer.fontDialog.styleItalic" },
  { value: "bold", labelKey: "writer.fontDialog.styleBold" },
  { value: "boldItalic", labelKey: "writer.fontDialog.styleBoldItalic" }
];
const EFFECT_META: Readonly<Record<FontEffectKey, { objectName: string; labelKey: string }>> = {
  isAllCaps: { objectName: "allCapChk", labelKey: "writer.fontDialog.allCaps" },
  isStrike: { objectName: "strikeChk", labelKey: "writer.fontDialog.strike" },
  isShadow: { objectName: "shadowChk", labelKey: "writer.fontDialog.shadow" },
  isSmallCaps: { objectName: "smallCapChk", labelKey: "writer.fontDialog.smallCaps" },
  isDoubleStrike: { objectName: "dbStrikeChk", labelKey: "writer.fontDialog.doubleStrike" },
  isOutline: { objectName: "outlineChk", labelKey: "writer.fontDialog.outline" },
  isSuperscript: { objectName: "superscriptChk", labelKey: "writer.fontDialog.superscript" },
  isEmboss: { objectName: "embossChk", labelKey: "writer.fontDialog.emboss" },
  isSubscript: { objectName: "subscriptChk", labelKey: "writer.fontDialog.subscript" },
  isEngrave: { objectName: "engraveChk", labelKey: "writer.fontDialog.engrave" }
};

interface FontDialogContext {
  state: FontDialogState;
  previews: HTMLElement[];
  effectInputs: Map<FontEffectKey, HTMLInputElement>;
  sizeInput: HTMLInputElement | null;
}

function buildField(labelKey: string, control: HTMLElement): HTMLElement {
  const field = document.createElement("label");
  field.style.cssText = FIELD_CSS;
  const caption = document.createElement("span");
  caption.textContent = t(labelKey);
  field.append(caption, control);
  return field;
}

function buildRow(...children: HTMLElement[]): HTMLElement {
  const row = document.createElement("div");
  row.style.cssText = ROW_CSS;
  row.append(...children);
  return row;
}

function buildSelect(name: string, options: ReadonlyArray<{ value: string; labelKey: string }>, value: string): HTMLSelectElement {
  const select = document.createElement("select");
  select.name = name;
  select.dataset.objectName = name;
  select.style.cssText = INPUT_CSS;
  for (const item of options) {
    const option = document.createElement("option");
    option.value = item.value;
    option.textContent = t(item.labelKey);
    select.appendChild(option);
  }
  select.value = value;
  return select;
}

function buildComboInput(name: string, values: readonly string[], current: string): HTMLInputElement {
  const listId = `wo-font-dlg-${name}-list`;
  const input = document.createElement("input");
  input.type = "text";
  input.name = name;
  input.dataset.objectName = name;
  input.setAttribute("list", listId);
  input.style.cssText = INPUT_CSS;
  input.value = current;
  const dataList = document.createElement("datalist");
  dataList.id = listId;
  for (const value of values) {
    const option = document.createElement("option");
    option.value = value;
    dataList.appendChild(option);
  }
  input.appendChild(dataList);
  return input;
}

function refreshPreviews(ctx: FontDialogContext): void {
  const css = buildFontCssMap(ctx.state);
  for (const preview of ctx.previews) {
    preview.removeAttribute("style");
    for (const [prop, value] of Object.entries(css)) preview.style.setProperty(prop, value);
  }
}

function buildPreviewBox(ctx: FontDialogContext, objectName: string): HTMLElement {
  const box = document.createElement("div");
  box.dataset.objectName = objectName;
  box.style.cssText = PREVIEW_CSS;
  const sample = document.createElement("span");
  sample.dataset.role = "font-preview-sample";
  sample.textContent = t("writer.fontDialog.previewSample");
  box.appendChild(sample);
  ctx.previews.push(sample);
  const wrap = document.createElement("div");
  const title = document.createElement("div");
  title.style.cssText = GROUP_TITLE_CSS;
  title.textContent = t("writer.fontDialog.preview");
  wrap.append(title, box);
  return wrap;
}

function styleValueOf(state: FontDialogState): string {
  if (state.isBold && state.isItalic) return "boldItalic";
  if (state.isBold) return "bold";
  return state.isItalic ? "italic" : "regular";
}

function buildFontNameRows(ctx: FontDialogContext): HTMLElement[] {
  const families = splitFontFamilies(FULL_WO_FONT_FAMILIES);
  const asianInput = buildComboInput("firstFontCb", families.asian, ctx.state.asianFont);
  const latinInput = buildComboInput("secondFontCb", [t("writer.fontDialog.useAsianFont"), ...families.latin], ctx.state.latinFont === USE_ASIAN_FONT ? t("writer.fontDialog.useAsianFont") : ctx.state.latinFont);
  const styleSelect = buildSelect("fontStyleCb", STYLE_OPTIONS, styleValueOf(ctx.state));
  const sizeInput = buildComboInput("fontSizeCb", getLocalizedFontSizeOptions().map((item) => item.label), formatFontSizePtDisplay(ctx.state.sizePt));
  ctx.sizeInput = sizeInput;
  asianInput.addEventListener("change", () => { if (asianInput.value.trim()) ctx.state.asianFont = asianInput.value.trim(); refreshPreviews(ctx); });
  latinInput.addEventListener("change", () => {
    const raw = latinInput.value.trim();
    if (raw) ctx.state.latinFont = raw === t("writer.fontDialog.useAsianFont") ? USE_ASIAN_FONT : raw;
    refreshPreviews(ctx);
  });
  styleSelect.addEventListener("change", () => {
    ctx.state.isBold = styleSelect.value.startsWith("bold");
    ctx.state.isItalic = styleSelect.value.toLowerCase().includes("italic");
    refreshPreviews(ctx);
  });
  sizeInput.addEventListener("change", () => {
    const parsed = validateAndParseFontSizeInput(sizeInput.value);
    if (parsed.isValid) ctx.state.sizePt = parsed.ptValue;
    refreshPreviews(ctx);
  });
  return [
    buildRow(buildField("writer.fontDialog.asianFont", asianInput), buildField("writer.fontDialog.fontStyle", styleSelect), buildField("writer.fontDialog.size", sizeInput)),
    buildRow(buildField("writer.fontDialog.latinFont", latinInput))
  ];
}

function cssColorToHex(cssColor: string): string {
  const match = cssColor.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  if (!match) return cssColor.startsWith("#") ? cssColor : "#000000";
  return `#${[match[1], match[2], match[3]].map((part) => Number(part).toString(16).padStart(2, "0")).join("")}`;
}

/** 颜色下拉：「自动」或指定颜色；选「更多颜色」时打开通用颜色对话框，右侧色块显示当前颜色。 */
function buildColorControl(name: string, current: string, onChange: (cssColor: string) => void): HTMLElement {
  const wrap = document.createElement("div");
  wrap.style.cssText = "display:flex;gap:6px;align-items:center;";
  const select = buildSelect(name, [{ value: "auto", labelKey: "writer.fontDialog.automatic" }, { value: "custom", labelKey: "writer.fontDialog.customColor" }], current ? "custom" : "auto");
  const swatch = document.createElement("button");
  swatch.type = "button";
  swatch.name = `${name}Swatch`;
  swatch.dataset.objectName = `${name}Swatch`;
  swatch.style.cssText = `width:32px;height:24px;padding:0;border:1px solid #cbd5e1;background:${current ? cssColorToHex(current) : "transparent"};`;
  let pickedColor = current;
  const pickColor = (): void => openColorDialog({
    initialColor: pickedColor || "#000000",
    onApply: (hexColor) => { pickedColor = hexColor; select.value = "custom"; swatch.style.background = hexColor; onChange(hexColor); }
  });
  select.addEventListener("change", () => {
    if (select.value === "custom") { pickColor(); return; }
    swatch.style.background = "transparent";
    onChange("");
  });
  swatch.addEventListener("click", pickColor);
  wrap.append(select, swatch);
  return wrap;
}

const UNDERLINE_SAMPLE_CSS: Readonly<Record<FontDialogState["underline"], string>> = {
  none: "",
  wordsOnly: "",
  single: "border-bottom:1px solid currentColor;",
  double: "border-bottom:3px double currentColor;",
  thick: "border-bottom:2px solid currentColor;",
  dotted: "border-bottom:1px dotted currentColor;",
  dash: "border-bottom:1px dashed currentColor;",
  wave: ""
};

/** 下划线样本：原版下拉中除「字下加线」外均以线条样本表示（无文字标签）。 */
function buildUnderlineSample(kind: FontDialogState["underline"]): HTMLElement {
  const sample = document.createElement("span");
  sample.dataset.role = "underline-sample";
  sample.style.cssText = "display:inline-block;width:100%;height:12px;box-sizing:border-box;font-size:12px;line-height:12px;color:var(--text-primary,#1f2329);";
  if (kind === "none" || kind === "wordsOnly") sample.textContent = t(`writer.fontDialog.underline_${kind}`);
  else if (kind === "wave") sample.style.cssText += "text-decoration:underline wavy currentColor;text-decoration-skip-ink:none;";
  else sample.style.cssText += UNDERLINE_SAMPLE_CSS[kind];
  if (kind === "wave") sample.textContent = "\u00a0".repeat(40);
  return sample;
}

/** 「下划线类型」下拉：按钮显示当前样本，点开列出全部样本。 */
function buildUnderlineCombo(current: FontDialogState["underline"], onPick: (kind: FontDialogState["underline"]) => void): HTMLElement {
  const wrap = document.createElement("div");
  wrap.style.cssText = "position:relative;";
  const button = document.createElement("button");
  button.type = "button";
  button.dataset.objectName = "underlineCb";
  button.dataset.value = current;
  button.style.cssText = `${INPUT_CSS}text-align:left;background:var(--shell-bg,#ffffff);color:var(--text-primary,#1f2329);cursor:pointer;overflow:hidden;`;
  button.appendChild(buildUnderlineSample(current));
  const list = document.createElement("div");
  list.dataset.role = "underline-list";
  list.style.cssText = "display:none;position:absolute;left:0;right:0;top:26px;z-index:5;background:var(--ribbon-bg,#ffffff);border:1px solid var(--ribbon-border,#cbd5e1);border-radius:3px;box-shadow:0 4px 12px rgba(15,23,42,0.24);padding:4px;";
  for (const kind of UNDERLINE_KINDS) {
    const item = document.createElement("button");
    item.type = "button";
    item.dataset.underlineKind = kind;
    item.title = t(`writer.fontDialog.underline_${kind}`);
    item.style.cssText = "display:block;width:100%;padding:4px 6px;border:none;background:transparent;cursor:pointer;text-align:left;";
    item.appendChild(buildUnderlineSample(kind));
    item.addEventListener("click", () => {
      button.dataset.value = kind;
      button.replaceChildren(buildUnderlineSample(kind));
      list.style.display = "none";
      onPick(kind);
    });
    list.appendChild(item);
  }
  button.addEventListener("click", () => { list.style.display = list.style.display === "none" ? "" : "none"; });
  wrap.append(button, list);
  return wrap;
}

function buildAllTextGroup(ctx: FontDialogContext): HTMLElement[] {
  const title = document.createElement("div");
  title.style.cssText = GROUP_TITLE_CSS;
  title.textContent = t("writer.fontDialog.allText");
  const colorCtl = buildColorControl("fontColorCb", ctx.state.fontColor, (value) => { ctx.state.fontColor = value; refreshPreviews(ctx); });
  const underlineSelect = buildUnderlineCombo(ctx.state.underline, (kind) => { ctx.state.underline = kind; refreshPreviews(ctx); });
  const underlineColorCtl = buildColorControl("underlineColorCb", ctx.state.underlineColor, (value) => { ctx.state.underlineColor = value; refreshPreviews(ctx); });
  const emphasisSelect = buildSelect("emphasisCb", EMPHASIS_KINDS.map((kind) => ({ value: kind, labelKey: `writer.fontDialog.emphasis_${kind}` })), ctx.state.emphasis);
  emphasisSelect.addEventListener("change", () => { ctx.state.emphasis = emphasisSelect.value as FontDialogState["emphasis"]; refreshPreviews(ctx); });
  return [
    title,
    buildRow(buildField("writer.fontDialog.fontColor", colorCtl), buildField("writer.fontDialog.underlineStyle", underlineSelect)),
    buildRow(buildField("writer.fontDialog.underlineColor", underlineColorCtl), buildField("writer.fontDialog.emphasisMark", emphasisSelect))
  ];
}

function buildCheckbox(objectName: string, labelKey: string, isChecked: boolean): { label: HTMLLabelElement; input: HTMLInputElement } {
  const label = document.createElement("label");
  label.style.cssText = "display:inline-flex;align-items:center;gap:4px;font-size:12px;";
  const input = document.createElement("input");
  input.type = "checkbox";
  input.dataset.objectName = objectName;
  input.checked = isChecked;
  label.append(input, document.createTextNode(t(labelKey)));
  return { label, input };
}

function syncEffectInputs(ctx: FontDialogContext): void {
  for (const [key, input] of ctx.effectInputs) input.checked = ctx.state.effects[key];
}

function buildEffectsGroup(ctx: FontDialogContext): HTMLElement[] {
  const title = document.createElement("div");
  title.style.cssText = GROUP_TITLE_CSS;
  title.textContent = t("writer.fontDialog.effects");
  const grid = document.createElement("div");
  grid.style.cssText = "display:grid;grid-template-columns:repeat(3,1fr);gap:6px 12px;";
  for (const key of EFFECT_KEYS) {
    const meta = EFFECT_META[key];
    const box = buildCheckbox(meta.objectName, meta.labelKey, ctx.state.effects[key]);
    box.input.addEventListener("change", () => {
      ctx.state.effects = toggleFontEffect(ctx.state.effects, key, box.input.checked);
      syncEffectInputs(ctx);
      refreshPreviews(ctx);
    });
    ctx.effectInputs.set(key, box.input);
    grid.appendChild(box.label);
  }
  const hidden = buildCheckbox("hiddenChk", "writer.fontDialog.hidden", false);
  hidden.input.disabled = true;
  grid.appendChild(hidden.label);
  return [title, grid];
}

function buildFontTab(ctx: FontDialogContext): HTMLElement {
  const panel = document.createElement("div");
  panel.dataset.objectName = "fontTab";
  const prompt = document.createElement("div");
  prompt.dataset.objectName = "promptLabel";
  prompt.style.cssText = "font-size:11px;color:#646a73;margin-top:6px;";
  prompt.textContent = t("writer.fontDialog.trueTypeHint");
  panel.append(...buildFontNameRows(ctx), ...buildAllTextGroup(ctx), ...buildEffectsGroup(ctx), buildPreviewBox(ctx, "previewGroup"), prompt);
  return panel;
}

function buildMeasureInput(name: string, valuePt: number, isEnabled: boolean): HTMLInputElement {
  const input = document.createElement("input");
  input.type = "number";
  input.name = name;
  input.dataset.objectName = name;
  input.step = "0.1";
  input.min = String(FONT_DIALOG_MIN_MEASURE_PT);
  input.max = String(FONT_DIALOG_MAX_MEASURE_PT);
  input.value = String(valuePt);
  input.disabled = !isEnabled;
  input.style.cssText = INPUT_CSS;
  return input;
}

function buildSpacingRow(ctx: FontDialogContext): HTMLElement {
  const select = buildSelect("spacingCb", SPACING_KINDS.map((kind) => ({ value: kind, labelKey: `writer.fontDialog.spacing_${kind}` })), ctx.state.spacing);
  const valueInput = buildMeasureInput("spacingValueSpin", ctx.state.spacingPt, ctx.state.spacing !== "standard");
  select.addEventListener("change", () => {
    ctx.state.spacing = select.value as FontDialogState["spacing"];
    valueInput.disabled = ctx.state.spacing === "standard";
    if (!valueInput.disabled && ctx.state.spacingPt === 0) { ctx.state.spacingPt = 1; valueInput.value = "1"; }
    refreshPreviews(ctx);
  });
  valueInput.addEventListener("change", () => { ctx.state.spacingPt = Number(valueInput.value); refreshPreviews(ctx); });
  return buildRow(buildField("writer.fontDialog.spacing", select), buildField("writer.fontDialog.by", valueInput));
}

function buildPositionRow(ctx: FontDialogContext): HTMLElement {
  const select = buildSelect("positionCb", POSITION_KINDS.map((kind) => ({ value: kind, labelKey: `writer.fontDialog.position_${kind}` })), ctx.state.position);
  const valueInput = buildMeasureInput("positionValueSpin", ctx.state.positionPt, ctx.state.position !== "standard");
  select.addEventListener("change", () => {
    ctx.state.position = select.value as FontDialogState["position"];
    valueInput.disabled = ctx.state.position === "standard";
    if (!valueInput.disabled && ctx.state.positionPt === 0) { ctx.state.positionPt = 3; valueInput.value = "3"; }
    refreshPreviews(ctx);
  });
  valueInput.addEventListener("change", () => { ctx.state.positionPt = Number(valueInput.value); refreshPreviews(ctx); });
  return buildRow(buildField("writer.fontDialog.position", select), buildField("writer.fontDialog.by", valueInput));
}

function buildKerningRow(ctx: FontDialogContext): HTMLElement {
  const kerning = buildCheckbox("kerningChk", "writer.fontDialog.kerning", ctx.state.hasKerning);
  const spin = buildMeasureInput("kerningSpin", ctx.state.kerningMinPt, ctx.state.hasKerning);
  spin.style.width = "72px";
  kerning.input.addEventListener("change", () => { ctx.state.hasKerning = kerning.input.checked; spin.disabled = !kerning.input.checked; refreshPreviews(ctx); });
  spin.addEventListener("change", () => { ctx.state.kerningMinPt = Number(spin.value); refreshPreviews(ctx); });
  const suffix = document.createElement("span");
  suffix.textContent = t("writer.fontDialog.kerningSuffix");
  const row = buildRow(kerning.label, spin, suffix);
  row.style.alignItems = "center";
  return row;
}

const SCALE_OPTIONS: ReadonlyArray<{ value: string; labelKey: string }> = [
  { value: "200", labelKey: "writer.fontDialog.scale200" },
  { value: "150", labelKey: "writer.fontDialog.scale150" },
  { value: "100", labelKey: "writer.fontDialog.scale100" },
  { value: "90", labelKey: "writer.fontDialog.scale90" },
  { value: "80", labelKey: "writer.fontDialog.scale80" },
  { value: "66", labelKey: "writer.fontDialog.scale66" },
  { value: "50", labelKey: "writer.fontDialog.scale50" },
  { value: "33", labelKey: "writer.fontDialog.scale33" }
];

function buildSpacingTab(ctx: FontDialogContext): HTMLElement {
  const panel = document.createElement("div");
  panel.dataset.objectName = "spacingTab";
  panel.style.display = "none";
  const currentScale = String(ctx.state.scalePercent ?? 100);
  const scaleSelect = buildSelect("scaleCb", SCALE_OPTIONS, currentScale);
  scaleSelect.addEventListener("change", () => {
    ctx.state.scalePercent = Number.parseInt(scaleSelect.value, 10) || 100;
    refreshPreviews(ctx);
  });
  const snapGrid = buildCheckbox("snapGridChk", "writer.fontDialog.snapGrid", false);
  snapGrid.input.disabled = true;
  panel.append(
    buildRow(buildField("writer.fontDialog.scale", scaleSelect)),
    buildSpacingRow(ctx),
    buildPositionRow(ctx),
    buildKerningRow(ctx),
    buildRow(snapGrid.label),
    buildPreviewBox(ctx, "spacingPreviewGroup")
  );
  return panel;
}

function buildTabStrip(panels: HTMLElement[], initialTabIndex: 0 | 1): HTMLElement {
  const strip = document.createElement("div");
  strip.dataset.objectName = "mainTabWidget";
  strip.style.cssText = "display:flex;gap:4px;border-bottom:1px solid #dfe3ec;margin-bottom:10px;";
  const tabKeys = ["writer.fontDialog.tabFont", "writer.fontDialog.tabSpacing"];
  const buttons = tabKeys.map((labelKey, index) => {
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
  activate(initialTabIndex);
  strip.append(...buttons);
  return strip;
}

function buildFooterExtras(
  ctx: FontDialogContext,
  onSetDefault?: (next: FontDialogState) => void,
  onOpenTextEffects?: () => void
): HTMLElement {
  const row = buildRow();
  row.style.marginTop = "10px";
  const defaultBtn = Object.assign(document.createElement("button"), {
    type: "button",
    className: "shell-action-pill",
    textContent: t("writer.fontDialog.defaultButton")
  });
  defaultBtn.dataset.objectName = "defaultBtn";
  defaultBtn.addEventListener("click", () => {
    if (!validateFontDialog(ctx)) return;
    onSetDefault?.(ctx.state);
  });
  const effectsBtn = Object.assign(document.createElement("button"), {
    type: "button",
    className: "shell-action-pill",
    textContent: t("writer.fontDialog.textEffects")
  });
  effectsBtn.dataset.objectName = "buttonTextEffects";
  effectsBtn.addEventListener("click", () => {
    onOpenTextEffects?.();
  });
  row.append(defaultBtn, effectsBtn);
  return row;
}

function showMeasureError(): void {
  const message = t("writer.fontDialog.measureRangeError", { min: FONT_DIALOG_MIN_MEASURE_PT, max: FONT_DIALOG_MAX_MEASURE_PT });
  showNativeDialogModal(t("writer.common.appTitle"), `<p>${escapeHtmlText(message)}</p>`);
}

function validateFontDialog(ctx: FontDialogContext): boolean {
  const sizeResult = validateAndParseFontSizeInput(ctx.sizeInput?.value ?? "");
  if (!sizeResult.isValid) {
    showNativeDialogModal(t("writer.common.appTitle"), `<p>${escapeHtmlText(sizeResult.errorMessage)}</p>`);
    return false;
  }
  ctx.state.sizePt = sizeResult.ptValue;
  const measures = [ctx.state.spacingPt, ctx.state.positionPt, ctx.state.kerningMinPt];
  if (!measures.every(isMeasureInRange)) {
    showMeasureError();
    return false;
  }
  return true;
}

export interface FontDialogOpenOptions {
  initialTabIndex?: 0 | 1;
  onSetDefault?: (next: FontDialogState) => void;
  onOpenTextEffects?: () => void;
}

export function openFontDialog(
  initial: FontDialogState,
  onApply: (next: FontDialogState) => void,
  options: FontDialogOpenOptions = {}
): void {
  const ctx: FontDialogContext = { state: { ...initial, effects: { ...initial.effects } }, previews: [], effectInputs: new Map(), sizeInput: null };
  const fontTab = buildFontTab(ctx);
  const spacingTab = buildSpacingTab(ctx);
  const body = document.createElement("div");
  body.dataset.objectName = "FontDlg";
  const closeDialog = { current: (): void => {} };
  const footer = buildFooterExtras(ctx, options.onSetDefault, () => {
    closeDialog.current();
    options.onOpenTextEffects?.();
  });
  body.append(buildTabStrip([fontTab, spacingTab], options.initialTabIndex ?? 0), fontTab, spacingTab, footer);
  refreshPreviews(ctx);
  closeDialog.current = openWriterFormDialog({
    title: t("writer.fontDialog.title"),
    body,
    widthPx: DIALOG_WIDTH_PX,
    onConfirm: () => {
      if (!validateFontDialog(ctx)) return false;
      onApply(ctx.state);
      return true;
    }
  });
}
