/**
 * 「设置文本效果格式」双页签对话框（DlgTextEffects）：
 * 页签 1：文本填充与轮廓（FormatProperty_FillLine）
 * 页签 2：文本效果（FormatProperty_Effects：阴影、倒影、发光、柔化边缘、三维旋转）
 */

import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { openWriterFormDialog } from "../components/WriterFormDialog";
import { t } from "../i18n";
import { applyInlineCssToSelection } from "./WriterSelectionEngine";

interface TextEffectsFormState {
  fillMode: "none" | "solid" | "gradient";
  fillColor: string;
  gradientColor: string;
  lineMode: "none" | "solid";
  lineColor: string;
  lineWidthPt: number;
  lineDash: "solid" | "dashed" | "dotted";
  hasShadow: boolean;
  hasReflection: boolean;
  hasGlow: boolean;
  glowColor: string;
  softEdgePx: number;
  hasThreeD: boolean;
}

const DEFAULT_EFFECTS_STATE: Readonly<TextEffectsFormState> = {
  fillMode: "solid",
  fillColor: "#1f2329",
  gradientColor: "#3662ec",
  lineMode: "none",
  lineColor: "#2563eb",
  lineWidthPt: 0.75,
  lineDash: "solid",
  hasShadow: false,
  hasReflection: false,
  hasGlow: false,
  glowColor: "#3662ec",
  softEdgePx: 0,
  hasThreeD: false
};

function makeFieldRow(labelText: string, control: HTMLElement): HTMLDivElement {
  const row = document.createElement("div");
  row.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:10px;font-size:12px;";
  const label = document.createElement("span");
  label.textContent = labelText;
  row.append(label, control);
  return row;
}

function makeSelect(name: string, options: ReadonlyArray<readonly [string, string]>, value: string): HTMLSelectElement {
  const sel = document.createElement("select");
  sel.dataset.objectName = name;
  sel.style.cssText = "width:160px;height:26px;border:1px solid #cbd5e1;border-radius:3px;font-size:12px;padding:0 6px;";
  for (const [val, text] of options) {
    sel.appendChild(Object.assign(document.createElement("option"), { value: val, textContent: text }));
  }
  sel.value = value;
  return sel;
}

function makeCheckRow(name: string, labelText: string, checked: boolean): { row: HTMLLabelElement; input: HTMLInputElement } {
  const row = document.createElement("label");
  row.style.cssText = "display:flex;align-items:center;gap:8px;font-size:12px;cursor:pointer;";
  const input = Object.assign(document.createElement("input"), { type: "checkbox", checked });
  input.dataset.objectName = name;
  row.append(input, document.createTextNode(labelText));
  return { row, input };
}

function buildFillSectionControls(state: TextEffectsFormState): HTMLElement[] {
  const fillModeSel = makeSelect(
    "textFillMode",
    [
      ["none", t("writer.textEffectsDlg.fillNone")],
      ["solid", t("writer.textEffectsDlg.fillSolid")],
      ["gradient", t("writer.textEffectsDlg.fillGradient")]
    ],
    state.fillMode
  );
  const fillColorInput = Object.assign(document.createElement("input"), { type: "color", value: state.fillColor });
  fillColorInput.dataset.objectName = "textFillColor";
  const gradColorInput = Object.assign(document.createElement("input"), { type: "color", value: state.gradientColor });
  gradColorInput.dataset.objectName = "textGradientColor";
  fillModeSel.addEventListener("change", () => { state.fillMode = fillModeSel.value as TextEffectsFormState["fillMode"]; });
  fillColorInput.addEventListener("input", () => { state.fillColor = fillColorInput.value; });
  gradColorInput.addEventListener("input", () => { state.gradientColor = gradColorInput.value; });
  return [
    makeFieldRow(t("writer.textEffectsDlg.fillTypeLabel"), fillModeSel),
    makeFieldRow(t("writer.textEffectsDlg.fillColorLabel"), fillColorInput),
    makeFieldRow(t("writer.textEffectsDlg.gradientColorLabel"), gradColorInput)
  ];
}

function buildLineSectionControls(state: TextEffectsFormState): HTMLElement[] {
  const lineModeSel = makeSelect(
    "textLineMode",
    [["none", t("writer.textEffectsDlg.lineNone")], ["solid", t("writer.textEffectsDlg.lineSolid")]],
    state.lineMode
  );
  const lineColorInput = Object.assign(document.createElement("input"), { type: "color", value: state.lineColor });
  lineColorInput.dataset.objectName = "textLineColor";
  const lineWidthInput = Object.assign(document.createElement("input"), {
    type: "number", value: String(state.lineWidthPt), min: "0.25", max: "6", step: "0.25"
  });
  lineWidthInput.dataset.objectName = "textLineWidth";
  lineWidthInput.style.cssText = "width:100px;height:26px;border:1px solid #cbd5e1;border-radius:3px;padding:0 6px;";
  lineModeSel.addEventListener("change", () => { state.lineMode = lineModeSel.value as TextEffectsFormState["lineMode"]; });
  lineColorInput.addEventListener("input", () => { state.lineColor = lineColorInput.value; });
  lineWidthInput.addEventListener("input", () => { state.lineWidthPt = Number(lineWidthInput.value) || 0.75; });
  return [
    makeFieldRow(t("writer.textEffectsDlg.lineTypeLabel"), lineModeSel),
    makeFieldRow(t("writer.textEffectsDlg.lineColorLabel"), lineColorInput),
    makeFieldRow(t("writer.textEffectsDlg.lineWidthLabel"), lineWidthInput)
  ];
}

function buildFillLineTab(state: TextEffectsFormState): HTMLElement {
  const panel = document.createElement("div");
  panel.dataset.objectName = "FormatProperty_FillLine";
  panel.style.cssText = "display:flex;flex-direction:column;gap:8px;padding:8px 0;";
  panel.append(...buildFillSectionControls(state), ...buildLineSectionControls(state));
  return panel;
}

function buildEffectsTab(state: TextEffectsFormState): HTMLElement {
  const panel = document.createElement("div");
  panel.dataset.objectName = "FormatProperty_Effects";
  panel.style.cssText = "display:none;flex-direction:column;gap:8px;padding:8px 0;";
  const shadowChk = makeCheckRow("effectShadowChk", t("writer.textEffectsDlg.shadowCheck"), state.hasShadow);
  const reflectChk = makeCheckRow("effectReflectionChk", t("writer.textEffectsDlg.reflectionCheck"), state.hasReflection);
  const glowChk = makeCheckRow("effectGlowChk", t("writer.textEffectsDlg.glowCheck"), state.hasGlow);
  const glowColorInput = Object.assign(document.createElement("input"), { type: "color", value: state.glowColor });
  glowColorInput.dataset.objectName = "effectGlowColor";
  const softEdgeInput = Object.assign(document.createElement("input"), { type: "number", value: String(state.softEdgePx), min: "0", max: "12", step: "1" });
  softEdgeInput.dataset.objectName = "effectSoftEdgePx";
  softEdgeInput.style.cssText = "width:100px;height:26px;border:1px solid #cbd5e1;border-radius:3px;padding:0 6px;";
  const threeDChk = makeCheckRow("effectThreeDChk", t("writer.textEffectsDlg.threeDCheck"), state.hasThreeD);
  shadowChk.input.addEventListener("change", () => { state.hasShadow = shadowChk.input.checked; });
  reflectChk.input.addEventListener("change", () => { state.hasReflection = reflectChk.input.checked; });
  glowChk.input.addEventListener("change", () => { state.hasGlow = glowChk.input.checked; });
  glowColorInput.addEventListener("input", () => { state.glowColor = glowColorInput.value; });
  softEdgeInput.addEventListener("input", () => { state.softEdgePx = Math.max(0, Number(softEdgeInput.value) || 0); });
  threeDChk.input.addEventListener("change", () => { state.hasThreeD = threeDChk.input.checked; });
  panel.append(
    shadowChk.row,
    reflectChk.row,
    glowChk.row,
    makeFieldRow(t("writer.textEffectsDlg.glowColorLabel"), glowColorInput),
    makeFieldRow(t("writer.textEffectsDlg.softEdgeLabel"), softEdgeInput),
    threeDChk.row
  );
  return panel;
}

function buildTextEffectsCssMap(state: TextEffectsFormState): { css: Record<string, string>; attrs: Record<string, string> } {
  const css: Record<string, string> = {};
  const attrs: Record<string, string> = {};
  if (state.fillMode === "none") css.color = "transparent";
  else if (state.fillMode === "solid") css.color = state.fillColor;
  else {
    const grad = `linear-gradient(90deg, ${state.fillColor}, ${state.gradientColor})`;
    css["background-image"] = grad;
    css["-webkit-background-clip"] = "text";
    css.color = "transparent";
    attrs.woTextGradient = grad;
  }
  if (state.lineMode === "solid") css["-webkit-text-stroke"] = `${state.lineWidthPt}pt ${state.lineColor}`;
  const shadows: string[] = [];
  if (state.hasShadow) shadows.push("2px 2px 4px rgba(15, 23, 42, 0.36)");
  if (state.hasGlow) shadows.push(`0 0 8px ${state.glowColor}`);
  if (state.softEdgePx > 0) shadows.push(`0 0 ${state.softEdgePx}px currentColor`);
  if (shadows.length > 0) css["text-shadow"] = shadows.join(", ");
  if (state.hasThreeD) {
    css.transform = "perspective(240px) rotateY(-12deg)";
    css.display = "inline-block";
  }
  if (state.hasReflection) attrs.woReflection = "1";
  return { css, attrs };
}

function buildEffectsTabsHeader(fillPanel: HTMLElement, fxPanel: HTMLElement): HTMLElement {
  const strip = document.createElement("div");
  strip.style.cssText = "display:flex;gap:6px;border-bottom:1px solid #e2e8f0;padding-bottom:8px;margin-bottom:6px;";
  const btnFill = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("writer.textEffectsDlg.tabFillLine") });
  const btnFx = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("writer.textEffectsDlg.tabEffects") });
  btnFill.dataset.objectName = "tabFillLineBtn";
  btnFx.dataset.objectName = "tabEffectsBtn";
  const activate = (isFill: boolean): void => {
    fillPanel.style.display = isFill ? "flex" : "none";
    fxPanel.style.display = isFill ? "none" : "flex";
    btnFill.style.fontWeight = isFill ? "700" : "400";
    btnFx.style.fontWeight = isFill ? "400" : "700";
  };
  btnFill.addEventListener("click", () => activate(true));
  btnFx.addEventListener("click", () => activate(false));
  activate(true);
  strip.append(btnFill, btnFx);
  return strip;
}

/** 打开对照原版的「设置文本效果格式」双页签对话框，并将结果应用至当前选区。 */
export function openWriterTextEffectsDialog(pageEl: HTMLElement, onApplied: () => void): void {
  const state: TextEffectsFormState = { ...DEFAULT_EFFECTS_STATE };
  const fillPanel = buildFillLineTab(state);
  const fxPanel = buildEffectsTab(state);
  const body = document.createElement("div");
  body.dataset.objectName = "DlgTextEffects";
  body.append(buildEffectsTabsHeader(fillPanel, fxPanel), fillPanel, fxPanel);
  openWriterFormDialog({
    title: t("writer.textEffectsDlg.title"),
    dialogId: "wo-text-effects-dialog",
    body,
    widthPx: 380,
    onConfirm: () => {
      const { css } = buildTextEffectsCssMap(state);
      applyInlineCssToSelection(pageEl, css, [
        "color", "background-image", "-webkit-background-clip", "-webkit-text-stroke", "text-shadow", "transform", "display"
      ]);
      onApplied();
      showCommandExecutionToast(t("writer.textEffectsDlg.appliedToast"));
      return true;
    }
  });
}
