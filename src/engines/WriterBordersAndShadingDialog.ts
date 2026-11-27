import { openColorDialog } from "../components/ColorDialog";
import { showCommandExecutionToast, showNativeDialogModal } from "../components/RibbonPopupMenu";
import { openWriterFormDialog } from "../components/WriterFormDialog";
import { t } from "../i18n";
import type { TypoPageBorderConfig } from "./typo";
import {
  BORDER_WIDTH_OPTIONS,
  QUICK_COLOR_SWATCHES,
  applyBordersAndShadingToDocument,
  createInitialBorderState,
  createInitialPageBorderState,
  createInitialShadingState,
  formatBorderCss,
  toTypoPageBorderConfig,
  type BorderApplyScope,
  type BorderLineStyleKey,
  type BorderPresetMode,
  type BorderTabState,
  type BordersTabKey,
  type InnerBorderOptions,
  type PageBorderApplyScope,
  type PageBorderTabState,
  type ShadingTabState
} from "./BordersShadingModel";

const DIALOG_WIDTH_PX = 560;
const TAB_IDLE_CSS = "padding:6px 14px;border:none;border-bottom:2px solid transparent;background:transparent;font-size:12px;cursor:pointer;color:var(--text-secondary, #64748b);";
const TAB_ACTIVE_CSS = "padding:6px 14px;border:none;border-bottom:2px solid #3662ec;background:var(--surface-bg, #ffffff);font-size:12px;font-weight:600;cursor:pointer;color:var(--text-primary, #1e293b);";
const SELECT_CSS = "width:100%;height:24px;padding:0 6px;border:1px solid var(--border-color, #cbd5e1);border-radius:3px;box-sizing:border-box;font-size:12px;background:var(--shell-bg, #ffffff);color:var(--text-primary, #1e293b);";
const MAX_OFFSET_PT = 31;

function buildInnerOffsetInput(objName: string, labelKey: string, initialVal: number): { wrap: HTMLLabelElement; input: HTMLInputElement } {
  const input = Object.assign(document.createElement("input"), { type: "number", min: "0", max: String(MAX_OFFSET_PT), step: "1", value: String(initialVal), style: `${SELECT_CSS}margin-top:3px;` });
  input.dataset.objectName = objName;
  const wrap = Object.assign(document.createElement("label"), { style: "display:flex;flex-direction:column;" });
  wrap.append(document.createTextNode(t(labelKey)), input);
  return { wrap, input };
}

function commitInnerOptions(
  inputs: HTMLInputElement[],
  measureSel: HTMLSelectElement,
  options: InnerBorderOptions,
  onUpdated: () => void
): boolean {
  const vals = inputs.map((inp) => Number.parseFloat(inp.value));
  if (vals.some((num) => !Number.isFinite(num) || num < 0 || num > MAX_OFFSET_PT)) {
    showNativeDialogModal(t("writer.bordersDialog.innerOptionsTitle"), t("writer.bordersDialog.errOffsetRange", { min: 0, max: MAX_OFFSET_PT }));
    return false;
  }
  options.topPt = vals[0];
  options.bottomPt = vals[1];
  options.leftPt = vals[2];
  options.rightPt = vals[3];
  options.measureFrom = measureSel.value === "page" ? "page" : "margin";
  onUpdated();
  return true;
}

function openInnerBorderOptionsDialog(options: InnerBorderOptions, isPageMode: boolean, onUpdated: () => void): void {
  const body = document.createElement("div");
  body.dataset.objectName = "DlgInnerOptions";
  const grid = Object.assign(document.createElement("div"), { style: "display:grid;grid-template-columns:1fr 1fr;gap:8px 12px;font-size:12px;" });
  const topF = buildInnerOffsetInput("spb_top", "writer.bordersDialog.optTop", options.topPt);
  const botF = buildInnerOffsetInput("spb_bottom", "writer.bordersDialog.optBottom", options.bottomPt);
  const leftF = buildInnerOffsetInput("spb_left", "writer.bordersDialog.optLeft", options.leftPt);
  const rightF = buildInnerOffsetInput("spb_right", "writer.bordersDialog.optRight", options.rightPt);
  grid.append(topF.wrap, botF.wrap, leftF.wrap, rightF.wrap);
  body.appendChild(grid);
  const measureSel = Object.assign(document.createElement("select"), { style: `${SELECT_CSS}margin-top:3px;` });
  measureSel.dataset.objectName = "cmb_from";
  measureSel.append(
    Object.assign(document.createElement("option"), { value: "margin", textContent: t("writer.bordersDialog.measureMargin") }),
    Object.assign(document.createElement("option"), { value: "page", textContent: t("writer.bordersDialog.measurePage") })
  );
  measureSel.value = options.measureFrom;
  if (isPageMode) {
    const mWrap = Object.assign(document.createElement("label"), { style: "display:flex;flex-direction:column;font-size:12px;margin-top:8px;" });
    mWrap.append(document.createTextNode(t("writer.bordersDialog.measureFrom")), measureSel);
    body.appendChild(mWrap);
  }
  openWriterFormDialog({
    title: t("writer.bordersDialog.innerOptionsTitle"),
    dialogId: "wo-border-inner-options-dialog",
    body,
    widthPx: 340,
    onConfirm: () => commitInnerOptions([topF.input, botF.input, leftF.input, rightF.input], measureSel, options, onUpdated)
  });
}

function buildPresetColumn(
  objPrefix: string,
  items: ReadonlyArray<{ obj: string; mode: BorderPresetMode; key: string }>,
  current: BorderPresetMode,
  onPick: (mode: BorderPresetMode) => void
): { col: HTMLElement; syncActive: (mode: BorderPresetMode) => void } {
  const col = Object.assign(document.createElement("div"), { style: "display:flex;flex-direction:column;gap:5px;min-width:92px;color:var(--text-primary, #1e293b);" });
  col.appendChild(Object.assign(document.createElement("div"), { textContent: t("writer.bordersDialog.settingLabel"), style: "font-size:12px;font-weight:600;color:var(--text-primary, #1e293b);" }));
  const buttons = new Map<BorderPresetMode, HTMLButtonElement>();
  const syncActive = (mode: BorderPresetMode): void => {
    buttons.forEach((btn, key) => {
      const isSelected = key === mode;
      btn.classList.toggle("is-selected", isSelected);
      btn.style.borderColor = isSelected ? "#3b82f6" : "var(--border-color, #cbd5e1)";
      btn.style.background = isSelected ? "rgba(59, 130, 246, 0.18)" : "var(--shell-bg, #ffffff)";
      btn.style.color = "var(--text-primary, #1e293b)";
    });
  };
  for (const item of items) {
    const btn = Object.assign(document.createElement("button"), { type: "button", className: "wo-border-toggle-card", textContent: t(item.key) });
    btn.dataset.objectName = `${objPrefix}_${item.obj}`;
    btn.style.cssText = "padding:5px 8px;border:1px solid var(--border-color, #cbd5e1);border-radius:4px;background:var(--shell-bg, #ffffff);color:var(--text-primary, #1e293b);font-size:12px;text-align:left;cursor:pointer;";
    btn.addEventListener("click", () => { onPick(item.mode); syncActive(item.mode); });
    buttons.set(item.mode, btn);
    col.appendChild(btn);
  }
  syncActive(current);
  return { col, syncActive };
}

function buildColorPickerRow(objName: string, curColor: string, onColor: (hex: string) => void): HTMLElement {
  const colorRow = Object.assign(document.createElement("div"), { style: "display:flex;gap:4px;align-items:center;" });
  const colorSel = Object.assign(document.createElement("select"), { style: `${SELECT_CSS}flex:1;` });
  colorSel.dataset.objectName = objName;
  QUICK_COLOR_SWATCHES.forEach((hex) => colorSel.appendChild(Object.assign(document.createElement("option"), { value: hex, textContent: hex })));
  if (curColor && !QUICK_COLOR_SWATCHES.includes(curColor)) {
    colorSel.appendChild(Object.assign(document.createElement("option"), { value: curColor, textContent: curColor }));
  }
  colorSel.value = curColor || "#1f2329";
  colorSel.addEventListener("change", () => onColor(colorSel.value));
  const moreBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: "..." });
  moreBtn.addEventListener("click", () => {
    openColorDialog({
      initialColor: colorSel.value,
      onApply: (hex: string) => {
        if (!QUICK_COLOR_SWATCHES.includes(hex)) {
          colorSel.appendChild(Object.assign(document.createElement("option"), { value: hex, textContent: hex }));
        }
        colorSel.value = hex;
        onColor(hex);
      }
    });
  });
  colorRow.append(colorSel, moreBtn);
  return colorRow;
}

function buildStyleColorWidthCol(
  objSuffix: string,
  curStyle: BorderLineStyleKey,
  curColor: string,
  curWidthPt: number,
  onStyle: (style: BorderLineStyleKey) => void,
  onColor: (color: string) => void,
  onWidth: (pt: number) => void
): HTMLElement {
  const col = Object.assign(document.createElement("div"), { style: "display:flex;flex-direction:column;gap:6px;flex:1;color:var(--text-primary, #1e293b);" });
  const styleList = Object.assign(document.createElement("select"), { size: 4, style: "width:100%;height:76px;border:1px solid var(--border-color, #cbd5e1);border-radius:3px;font-size:12px;background:var(--shell-bg, #ffffff);color:var(--text-primary, #1e293b);" });
  styleList.dataset.objectName = `list_line_${objSuffix}`;
  const styles: ReadonlyArray<{ val: BorderLineStyleKey; key: string }> = [
    { val: "solid", key: "writer.bordersDialog.styleSolid" },
    { val: "dotted", key: "writer.bordersDialog.styleDotted" },
    { val: "dashed", key: "writer.bordersDialog.styleDashed" },
    { val: "double", key: "writer.bordersDialog.styleDouble" }
  ];
  for (const item of styles) {
    styleList.appendChild(Object.assign(document.createElement("option"), { value: item.val, textContent: t(item.key) }));
  }
  styleList.value = curStyle;
  styleList.addEventListener("change", () => onStyle(styleList.value as BorderLineStyleKey));

  const widthSel = Object.assign(document.createElement("select"), { style: SELECT_CSS });
  widthSel.dataset.objectName = `cmb_width_${objSuffix}`;
  BORDER_WIDTH_OPTIONS.forEach((ptVal) => widthSel.appendChild(Object.assign(document.createElement("option"), { value: String(ptVal), textContent: `${ptVal} pt` })));
  widthSel.value = String(curWidthPt);
  widthSel.addEventListener("change", () => onWidth(Number.parseFloat(widthSel.value) || 1));

  col.append(
    Object.assign(document.createElement("div"), { textContent: t("writer.bordersDialog.styleLabel"), style: "font-size:12px;" }),
    styleList,
    Object.assign(document.createElement("div"), { textContent: t("writer.bordersDialog.colorLabel"), style: "font-size:12px;" }),
    buildColorPickerRow(`cmb_color_${objSuffix}`, curColor, onColor),
    Object.assign(document.createElement("div"), { textContent: t("writer.bordersDialog.widthLabel"), style: "font-size:12px;" }),
    widthSel
  );
  return col;
}

function buildSideTogglePreview(
  objSuffix: string,
  getSides: () => { top: boolean; bottom: boolean; left: boolean; right: boolean; borderCss: string; isShadow: boolean },
  onToggleSide: (side: "top" | "bottom" | "left" | "right") => void
): { box: HTMLElement; refresh: () => void } {
  const box = Object.assign(document.createElement("div"), { style: "display:flex;flex-direction:column;gap:6px;width:144px;color:var(--text-primary, #1e293b);" });
  const canvas = Object.assign(document.createElement("div"), { style: "height:82px;border:1px solid var(--border-color, #cbd5e1);border-radius:4px;background:#ffffff;color:#1f2329;display:flex;align-items:center;justify-content:center;padding:10px;" });
  canvas.dataset.objectName = `w_preview_${objSuffix}`;
  const sampleBox = Object.assign(document.createElement("div"), { textContent: "AaBb", style: "width:96px;height:52px;display:flex;align-items:center;justify-content:center;font-size:12px;color:#334155;" });
  canvas.appendChild(sampleBox);
  const btnRow = Object.assign(document.createElement("div"), { style: "display:grid;grid-template-columns:repeat(4,1fr);gap:4px;" });
  const sideBtns = new Map<"top" | "bottom" | "left" | "right", HTMLButtonElement>();
  const refresh = (): void => {
    const info = getSides();
    sampleBox.style.borderTop = info.top ? info.borderCss : "none";
    sampleBox.style.borderBottom = info.bottom ? info.borderCss : "none";
    sampleBox.style.borderLeft = info.left ? info.borderCss : "none";
    sampleBox.style.borderRight = info.right ? info.borderCss : "none";
    sampleBox.style.boxShadow = info.isShadow ? "2px 2px 0 rgba(15,23,42,0.3)" : "none";
    sideBtns.forEach((btn, key) => {
      const isSideActive = info[key];
      btn.classList.toggle("is-selected", isSideActive);
      btn.style.borderColor = isSideActive ? "#3b82f6" : "var(--border-color, #cbd5e1)";
      btn.style.background = isSideActive ? "rgba(59, 130, 246, 0.18)" : "var(--shell-bg, #ffffff)";
      btn.style.color = "var(--text-primary, #1e293b)";
    });
  };
  (["top", "bottom", "left", "right"] as const).forEach((side) => {
    const labelMap = { top: "sideTop", bottom: "sideBottom", left: "sideLeft", right: "sideRight" } as const;
    const btn = Object.assign(document.createElement("button"), { type: "button", className: "wo-border-toggle-card", textContent: t(`writer.bordersDialog.${labelMap[side]}`), style: "height:24px;border:1px solid var(--border-color, #cbd5e1);border-radius:3px;font-size:11px;cursor:pointer;background:var(--shell-bg, #ffffff);color:var(--text-primary, #1e293b);" });
    btn.dataset.objectName = `btn_${objSuffix}_${side}`;
    btn.addEventListener("click", () => { onToggleSide(side); refresh(); });
    sideBtns.set(side, btn);
    btnRow.appendChild(btn);
  });
  refresh();
  box.append(Object.assign(document.createElement("div"), { textContent: t("writer.bordersDialog.previewLabel"), style: "font-size:12px;" }), canvas, btnRow);
  return { box, refresh };
}

function buildScopeAndOptionsFooter(
  selectName: string,
  optName: string,
  optionsList: ReadonlyArray<{ value: string; label: string }>,
  currentValue: string,
  onSelect: (val: string) => void,
  onOptions: () => void
): HTMLElement {
  const footer = Object.assign(document.createElement("div"), { style: "display:flex;justify-content:space-between;align-items:center;margin-top:10px;font-size:12px;color:var(--text-primary, #1e293b);" });
  const scopeSel = Object.assign(document.createElement("select"), { style: "height:24px;border:1px solid var(--border-color, #cbd5e1);border-radius:3px;font-size:12px;margin-left:6px;background:var(--shell-bg, #ffffff);color:var(--text-primary, #1e293b);" });
  scopeSel.dataset.objectName = selectName;
  optionsList.forEach((item) => scopeSel.appendChild(Object.assign(document.createElement("option"), { value: item.value, textContent: item.label })));
  scopeSel.value = currentValue;
  scopeSel.addEventListener("change", () => onSelect(scopeSel.value));
  const optBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("writer.bordersDialog.optionsBtn") });
  optBtn.dataset.objectName = optName;
  optBtn.addEventListener("click", onOptions);
  const scopeWrap = document.createElement("label");
  scopeWrap.append(document.createTextNode(t("writer.bordersDialog.applyToLabel")), scopeSel);
  footer.append(scopeWrap, optBtn);
  return footer;
}

function buildBorderTabPane(state: BorderTabState): HTMLElement {
  const pane = document.createElement("div");
  pane.dataset.objectName = "tab_border";
  const layout = Object.assign(document.createElement("div"), { style: "display:flex;gap:12px;align-items:flex-start;" });
  const preview = buildSideTogglePreview(
    "border",
    () => ({ top: state.top, bottom: state.bottom, left: state.left, right: state.right, borderCss: formatBorderCss(state.style, state.widthPt, state.color), isShadow: state.preset === "shadow" }),
    (side) => {
      state[side] = !state[side];
      state.preset = state.top && state.bottom && state.left && state.right ? "box" : !state.top && !state.bottom && !state.left && !state.right ? "none" : "custom";
      presets.syncActive(state.preset);
    }
  );
  const applyPreset = (mode: BorderPresetMode): void => {
    state.preset = mode;
    state.top = state.bottom = state.left = state.right = mode !== "none";
    preview.refresh();
  };
  const presets = buildPresetColumn("Borders", [
    { obj: "None", mode: "none", key: "writer.bordersDialog.presetNone" },
    { obj: "Box", mode: "box", key: "writer.bordersDialog.presetBox" },
    { obj: "Shadow", mode: "shadow", key: "writer.bordersDialog.presetShadow" },
    { obj: "3D", mode: "threeD", key: "writer.bordersDialog.preset3d" },
    { obj: "Custom", mode: "custom", key: "writer.bordersDialog.presetCustom" }
  ], state.preset, applyPreset);
  const midCol = buildStyleColorWidthCol("border", state.style, state.color, state.widthPt, (nextStyle) => {
    state.style = nextStyle;
    if (state.preset === "none") applyPreset("box");
    presets.syncActive(state.preset);
    preview.refresh();
  }, (nextColor) => { state.color = nextColor; preview.refresh(); }, (nextWidth) => { state.widthPt = nextWidth; preview.refresh(); });
  layout.append(presets.col, midCol, preview.box);
  const scopeOpts = (["paragraph", "text", "cell", "table"] as BorderApplyScope[]).map((val) => ({ value: val, label: t(`writer.bordersDialog.apply_${val}`) }));
  const footer = buildScopeAndOptionsFooter("cmb_apply_border", "btn_option_border", scopeOpts, state.applyTo, (val) => { state.applyTo = val as BorderApplyScope; }, () => openInnerBorderOptionsDialog(state.options, false, () => preview.refresh()));
  pane.append(layout, footer);
  return pane;
}

function buildPageBorderTabPane(state: PageBorderTabState): HTMLElement {
  const pane = document.createElement("div");
  pane.dataset.objectName = "tab_pageborder";
  const layout = Object.assign(document.createElement("div"), { style: "display:flex;gap:12px;align-items:flex-start;" });
  const preview = buildSideTogglePreview(
    "page",
    () => ({ top: state.top, bottom: state.bottom, left: state.left, right: state.right, borderCss: formatBorderCss(state.style, state.widthPt, state.color), isShadow: state.preset === "shadow" }),
    (side) => {
      state[side] = !state[side];
      state.preset = state.top && state.bottom && state.left && state.right ? "box" : !state.top && !state.bottom && !state.left && !state.right ? "none" : "custom";
      presets.syncActive(state.preset);
    }
  );
  const applyPreset = (mode: BorderPresetMode): void => {
    state.preset = mode;
    state.top = state.bottom = state.left = state.right = mode !== "none";
    preview.refresh();
  };
  const presets = buildPresetColumn("PageBorder", [
    { obj: "rdbtn_page_none", mode: "none", key: "writer.bordersDialog.presetNone" },
    { obj: "rdbtn_page_box", mode: "box", key: "writer.bordersDialog.presetBox" },
    { obj: "rdbtn_page_shadow", mode: "shadow", key: "writer.bordersDialog.presetShadow" },
    { obj: "rdbtn_page_custom", mode: "custom", key: "writer.bordersDialog.presetCustom" }
  ], state.preset, applyPreset);
  const midCol = buildStyleColorWidthCol("page", state.style, state.color, state.widthPt, (nextStyle) => {
    state.style = nextStyle;
    if (state.preset === "none") applyPreset("box");
    presets.syncActive(state.preset);
    preview.refresh();
  }, (nextColor) => { state.color = nextColor; preview.refresh(); }, (nextWidth) => { state.widthPt = nextWidth; preview.refresh(); });
  layout.append(presets.col, midCol, preview.box);
  const scopeOpts = (["all", "firstOnly", "exceptFirst"] as PageBorderApplyScope[]).map((val) => ({ value: val, label: t(`writer.bordersDialog.pageApply_${val}`) }));
  const footer = buildScopeAndOptionsFooter("cmb_apply_page", "btn_option_page", scopeOpts, state.applyTo, (val) => { state.applyTo = val as PageBorderApplyScope; }, () => openInnerBorderOptionsDialog(state.options, true, () => preview.refresh()));
  pane.append(layout, footer);
  return pane;
}

function buildShadingTabPane(state: ShadingTabState): HTMLElement {
  const pane = document.createElement("div");
  pane.dataset.objectName = "tab_shading";
  const grid = Object.assign(document.createElement("div"), { style: "display:grid;grid-template-columns:1fr 1fr;gap:10px 12px;font-size:12px;color:var(--text-primary, #1e293b);" });
  const preview = Object.assign(document.createElement("div"), { textContent: t("writer.bordersDialog.shadingPreviewSample"), style: "height:68px;border:1px solid var(--border-color, #cbd5e1);border-radius:4px;display:flex;align-items:center;justify-content:center;font-size:12px;background:#ffffff;color:#1f2329;" });
  preview.dataset.objectName = "w_preview_shade";
  const refreshShade = (): void => { preview.style.backgroundColor = state.fillColor && state.fillColor !== "none" ? state.fillColor : "#ffffff"; };

  const fillSel = Object.assign(document.createElement("select"), { style: `${SELECT_CSS}margin-top:3px;` });
  fillSel.dataset.objectName = "cmb_color_fill_shade";
  fillSel.appendChild(Object.assign(document.createElement("option"), { value: "none", textContent: t("writer.bordersDialog.noFill") }));
  QUICK_COLOR_SWATCHES.forEach((hex) => fillSel.appendChild(Object.assign(document.createElement("option"), { value: hex, textContent: hex })));
  if (state.fillColor && !QUICK_COLOR_SWATCHES.includes(state.fillColor)) {
    fillSel.appendChild(Object.assign(document.createElement("option"), { value: state.fillColor, textContent: state.fillColor }));
  }
  fillSel.value = state.fillColor || "none";
  fillSel.addEventListener("change", () => { state.fillColor = fillSel.value; refreshShade(); });

  const patSel = Object.assign(document.createElement("select"), { style: `${SELECT_CSS}margin-top:3px;` });
  patSel.dataset.objectName = "cmb_style";
  ["clear", "solid", "10%", "25%", "50%", "75%"].forEach((pat) => {
    patSel.appendChild(Object.assign(document.createElement("option"), { value: pat, textContent: pat === "clear" ? t("writer.bordersDialog.patClear") : pat === "solid" ? t("writer.bordersDialog.patSolid") : pat }));
  });
  patSel.value = state.patternStyle;
  patSel.addEventListener("change", () => { state.patternStyle = patSel.value; refreshShade(); });

  const fillWrap = Object.assign(document.createElement("label"), { style: "display:flex;flex-direction:column;" });
  fillWrap.append(document.createTextNode(t("writer.bordersDialog.fillLabel")), fillSel);
  const patWrap = Object.assign(document.createElement("label"), { style: "display:flex;flex-direction:column;" });
  patWrap.append(document.createTextNode(t("writer.bordersDialog.patternLabel")), patSel);
  grid.append(fillWrap, patWrap);
  refreshShade();
  pane.append(grid, Object.assign(document.createElement("div"), { style: "margin-top:12px;" }));
  pane.lastElementChild?.appendChild(preview);
  return pane;
}

function buildBordersTabStrip(initialTab: BordersTabKey, panes: Record<BordersTabKey, HTMLElement>): HTMLElement {
  const strip = Object.assign(document.createElement("div"), { style: "display:flex;border-bottom:1px solid var(--border-color, #cbd5e1);margin:-6px -16px 10px;padding:0 12px;background:var(--shell-bg, #f8fafc);" });
  const btns = new Map<BordersTabKey, HTMLButtonElement>();
  const switchTab = (target: BordersTabKey): void => {
    (["border", "pageBorder", "shading"] as BordersTabKey[]).forEach((key) => {
      const btn = btns.get(key);
      if (btn) btn.style.cssText = key === target ? TAB_ACTIVE_CSS : TAB_IDLE_CSS;
      panes[key].style.display = key === target ? "block" : "none";
    });
  };
  ([
    { key: "border" as const, text: t("writer.bordersDialog.tabBorder") },
    { key: "pageBorder" as const, text: t("writer.bordersDialog.tabPageBorder") },
    { key: "shading" as const, text: t("writer.bordersDialog.tabShading") }
  ]).forEach((item) => {
    const btn = Object.assign(document.createElement("button"), { type: "button", textContent: item.text });
    btn.dataset.tabKey = item.key;
    btn.addEventListener("click", () => switchTab(item.key));
    btns.set(item.key, btn);
    strip.appendChild(btn);
  });
  switchTab(initialTab);
  return strip;
}

export function openWriterBordersAndShadingDialog(
  pageEl: HTMLElement,
  initialTab: BordersTabKey,
  currentPageBorder: TypoPageBorderConfig | null,
  onApplyAll: (nextPageBorder: TypoPageBorderConfig | null) => void
): void {
  const borderState = createInitialBorderState(pageEl);
  const pageBorderState = createInitialPageBorderState(currentPageBorder);
  const shadingState = createInitialShadingState(pageEl);
  const panes: Record<BordersTabKey, HTMLElement> = {
    border: buildBorderTabPane(borderState),
    pageBorder: buildPageBorderTabPane(pageBorderState),
    shading: buildShadingTabPane(shadingState)
  };
  const body = document.createElement("div");
  body.dataset.objectName = "DlgBordersAndShading";
  body.append(buildBordersTabStrip(initialTab, panes), panes.border, panes.pageBorder, panes.shading);
  openWriterFormDialog({
    title: t("writer.bordersDialog.title"),
    dialogId: "wo-borders-shading-dialog",
    body,
    widthPx: DIALOG_WIDTH_PX,
    onConfirm: () => {
      applyBordersAndShadingToDocument(pageEl, borderState, shadingState);
      onApplyAll(toTypoPageBorderConfig(pageBorderState));
      showCommandExecutionToast(t("writer.bordersDialog.appliedToast"));
      return true;
    }
  });
}
