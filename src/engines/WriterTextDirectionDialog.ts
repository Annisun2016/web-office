/**
 * 文字方向对话框。控件对象名与界面原文依据见 docs/writer-provenance.json 的 TextDirectionOptions 条目。
 */

import { openWriterFormDialog } from "../components/WriterFormDialog";
import { t } from "../i18n";
import {
  TEXT_DIRECTION_SPECS,
  applyTextDirectionCss,
  getTextDirectionSpec,
  type TextDirectionMode,
  type TextDirectionScope
} from "./TextDirectionSettings";

const DIALOG_WIDTH_PX = 480;
const BASE_BTN_CSS = "display:flex;align-items:center;justify-content:center;min-height:46px;padding:6px 8px;text-align:center;font-size:12px;line-height:1.3;";

export interface TextDirectionDialogOptions {
  initialMode: TextDirectionMode;
  hasTableCell: boolean;
  hasSelection: boolean;
  onApply: (mode: TextDirectionMode, scope: TextDirectionScope) => void;
}

interface TextDirectionDialogState {
  selectedMode: TextDirectionMode;
  selectedScope: TextDirectionScope;
}

function buildSectionTitle(labelKey: string): HTMLElement {
  const titleEl = document.createElement("div");
  titleEl.style.cssText = "font-size:12px;font-weight:600;color:var(--text-primary,#1f2329);margin-bottom:6px;";
  titleEl.textContent = t(labelKey);
  return titleEl;
}

function buildOrientationGrid(
  state: TextDirectionDialogState,
  onSelect: (mode: TextDirectionMode) => void,
  onDoubleConfirm: (mode: TextDirectionMode) => void
): { grid: HTMLElement; buttons: Map<TextDirectionMode, HTMLButtonElement> } {
  const grid = document.createElement("div");
  grid.style.cssText = "display:grid;grid-template-columns:1fr 1fr;gap:8px;";
  const buttons = new Map<TextDirectionMode, HTMLButtonElement>();
  for (const spec of TEXT_DIRECTION_SPECS) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "shell-action-pill";
    button.dataset.objectName = spec.objectName;
    button.style.cssText = BASE_BTN_CSS;
    button.textContent = t(spec.labelKey);
    button.addEventListener("click", () => onSelect(spec.mode));
    button.addEventListener("dblclick", () => onDoubleConfirm(spec.mode));
    if (spec.mode === state.selectedMode) button.dataset.selected = "1";
    buttons.set(spec.mode, button);
    grid.appendChild(button);
  }
  return { grid, buttons };
}

function buildPreviewPanel(): { panel: HTMLElement; sampleBox: HTMLElement } {
  const panel = document.createElement("div");
  panel.dataset.objectName = "groupBox_2";
  panel.style.cssText = "width:150px;flex-shrink:0;display:flex;flex-direction:column;";
  const previewBox = document.createElement("div");
  previewBox.dataset.objectName = "igPreview";
  previewBox.style.cssText = "height:154px;border:1px solid #cbd5e1;border-radius:4px;background:#ffffff;display:flex;align-items:center;justify-content:center;padding:8px;overflow:hidden;";
  const sampleBox = document.createElement("div");
  sampleBox.style.cssText = "font-size:13px;color:#1f2329;line-height:1.5;max-height:100%;max-width:100%;";
  sampleBox.textContent = t("writer.textDirection.previewSample");
  previewBox.appendChild(sampleBox);
  panel.append(buildSectionTitle("writer.textDirection.preview"), previewBox);
  return { panel, sampleBox };
}

function appendApplyOption(
  selectEl: HTMLSelectElement,
  value: string,
  labelKey: string,
  isEnabled: boolean
): void {
  const option = document.createElement("option");
  option.value = value;
  option.textContent = t(labelKey);
  option.disabled = !isEnabled;
  selectEl.appendChild(option);
}

function buildApplyToSelectRow(options: TextDirectionDialogOptions, state: TextDirectionDialogState): HTMLElement {
  const row = document.createElement("div");
  row.style.cssText = "display:flex;align-items:center;gap:8px;margin-top:12px;font-size:12px;color:var(--text-primary,#1f2329);";
  const caption = document.createElement("span");
  caption.textContent = t("writer.textDirection.applyTo");
  const selectEl = document.createElement("select");
  selectEl.name = "cbxRange";
  selectEl.dataset.objectName = "TextDirectionDlg_cbx_ApplyTo";
  selectEl.style.cssText = "height:26px;font-size:12px;flex:1;";
  if (options.hasTableCell) {
    appendApplyOption(selectEl, "selectedCells", "writer.textDirection.applySelectedCells", true);
    appendApplyOption(selectEl, "whole", "writer.textDirection.applyWhole", true);
  } else {
    appendApplyOption(selectEl, "whole", "writer.textDirection.applyWhole", true);
    appendApplyOption(selectEl, "forward", "writer.textDirection.applyForward", false);
    appendApplyOption(selectEl, "selectedText", "writer.textDirection.applySelectedText", options.hasSelection);
    appendApplyOption(selectEl, "sections", "writer.textDirection.applySelectedSections", false);
  }
  selectEl.value = state.selectedScope;
  selectEl.addEventListener("change", () => {
    state.selectedScope = selectEl.value as TextDirectionScope;
  });
  row.append(caption, selectEl);
  return row;
}

function syncDialogVisualState(
  buttons: Map<TextDirectionMode, HTMLButtonElement>,
  sampleBox: HTMLElement,
  selectedMode: TextDirectionMode
): void {
  for (const [mode, button] of buttons) {
    const isSelected = mode === selectedMode;
    button.style.outline = isSelected ? "2px solid #3662ec" : "none";
    button.style.backgroundColor = isSelected ? "#eff6ff" : "";
    if (isSelected) button.dataset.selected = "1";
    else delete button.dataset.selected;
  }
  const spec = getTextDirectionSpec(selectedMode);
  applyTextDirectionCss(sampleBox, spec.mode);
}

export function openTextDirectionDialog(options: TextDirectionDialogOptions): void {
  const state: TextDirectionDialogState = {
    selectedMode: options.initialMode,
    selectedScope: options.hasTableCell ? "selectedCells" : "whole"
  };
  let closeDialog = (): void => {};
  const preview = buildPreviewPanel();
  let buttonMap = new Map<TextDirectionMode, HTMLButtonElement>();
  const handleSelect = (mode: TextDirectionMode): void => {
    state.selectedMode = mode;
    syncDialogVisualState(buttonMap, preview.sampleBox, mode);
  };
  const handleDoubleConfirm = (mode: TextDirectionMode): void => {
    state.selectedMode = mode;
    options.onApply(state.selectedMode, state.selectedScope);
    closeDialog();
  };
  const orientation = buildOrientationGrid(state, handleSelect, handleDoubleConfirm);
  buttonMap = orientation.buttons;
  syncDialogVisualState(buttonMap, preview.sampleBox, state.selectedMode);
  const leftColumn = document.createElement("div");
  leftColumn.style.cssText = "flex:1;min-width:0;";
  leftColumn.append(buildSectionTitle("writer.textDirection.orientation"), orientation.grid);
  const splitRow = document.createElement("div");
  splitRow.style.cssText = "display:flex;gap:14px;align-items:flex-start;";
  splitRow.append(leftColumn, preview.panel);
  const body = document.createElement("div");
  body.dataset.objectName = "TextDirectionDlg";
  body.append(splitRow, buildApplyToSelectRow(options, state));
  closeDialog = openWriterFormDialog({
    title: t("writer.textDirection.title"),
    body,
    widthPx: DIALOG_WIDTH_PX,
    onConfirm: () => options.onApply(state.selectedMode, state.selectedScope)
  });
}
