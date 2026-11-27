/**
 * 页面布局 → 分栏 → 更多分栏 对话框。控件对象名与界面原文依据见 docs/writer-provenance.json 的 ColumnsMore 条目。
 * 宽度与间距以“字符”为单位（五号字 1 字符 = 210 twips）。
 */
import { escapeHtmlText, openWriterFormDialog } from "../components/WriterFormDialog";
import { showNativeDialogModal } from "../components/RibbonPopupMenu";
import { t } from "../i18n";
import {
  DEFAULT_COLUMN_SPACING_TW,
  TWIPS_PER_CHAR,
  buildEqualColumns,
  buildPresetColumns,
  detectColumnPreset,
  fitColumnsToBody,
  getColumnCountOf,
  getMaxColumnCount,
  validateColumns,
  type ColumnPreset,
  type ColumnSettings
} from "./ColumnSettings";

const DIALOG_WIDTH_PX = 460;
const INPUT_CSS = "height:24px;padding:0 4px;border:1px solid #cbd5e1;border-radius:3px;box-sizing:border-box;font-size:12px;width:80px;";
const ROW_CSS = "display:flex;align-items:center;gap:8px;font-size:12px;color:var(--text-primary,#1f2329);margin-bottom:8px;";
const PRESET_ITEMS: ReadonlyArray<{ preset: ColumnPreset; objectName: string; labelKey: string }> = [
  { preset: "one", objectName: "rcOne", labelKey: "writer.columns.presetOne" },
  { preset: "two", objectName: "rcTwo", labelKey: "writer.columns.presetTwo" },
  { preset: "three", objectName: "rcThree", labelKey: "writer.columns.presetThree" },
  { preset: "left", objectName: "rcLeft", labelKey: "writer.columns.presetLeft" },
  { preset: "right", objectName: "rcRight", labelKey: "writer.columns.presetRight" }
];

interface ColumnsDialogState {
  settings: ColumnSettings;
  bodyTw: number;
}

interface ColumnsDialogControls {
  body: HTMLElement;
  presetButtons: Map<ColumnPreset, HTMLButtonElement>;
  countInput: HTMLInputElement;
  lineCheck: HTMLInputElement;
  equalCheck: HTMLInputElement;
  manager: HTMLElement;
}

function charsText(valueTw: number): string {
  return (valueTw / TWIPS_PER_CHAR).toFixed(2);
}

function parseChars(rawText: string): number | null {
  const value = Number(rawText.trim());
  return Number.isFinite(value) ? Math.round(value * TWIPS_PER_CHAR) : null;
}

function buildCheck(objectName: string, labelKey: string, isChecked: boolean): { label: HTMLLabelElement; input: HTMLInputElement } {
  const label = document.createElement("label");
  label.style.cssText = "display:inline-flex;align-items:center;gap:4px;font-size:12px;";
  const input = document.createElement("input");
  input.type = "checkbox";
  input.dataset.objectName = objectName;
  input.checked = isChecked;
  label.append(input, document.createTextNode(t(labelKey)));
  return { label, input };
}

function buildPresetRow(): { row: HTMLElement; buttons: Map<ColumnPreset, HTMLButtonElement> } {
  const row = document.createElement("div");
  row.dataset.objectName = "groupBox_17";
  row.style.cssText = "display:flex;gap:8px;margin-bottom:10px;";
  const buttons = new Map<ColumnPreset, HTMLButtonElement>();
  for (const item of PRESET_ITEMS) {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.objectName = item.objectName;
    button.className = "shell-action-pill";
    button.textContent = t(item.labelKey);
    buttons.set(item.preset, button);
    row.appendChild(button);
  }
  return { row, buttons };
}

function buildManagerCell(text: string): HTMLElement {
  const cell = document.createElement("span");
  cell.style.cssText = "display:inline-block;width:80px;";
  cell.textContent = text;
  return cell;
}

function buildManagerInput(name: string, valueTw: number, isEnabled: boolean): HTMLInputElement {
  const input = document.createElement("input");
  input.type = "text";
  input.name = name;
  input.value = charsText(valueTw);
  input.disabled = !isEnabled;
  input.style.cssText = INPUT_CSS;
  return input;
}

/** 宽度和间距表：每栏一行（栏 / 宽度 / 间距），栏宽相等时只有第一行可编辑。 */
function renderColumnManager(manager: HTMLElement, state: ColumnsDialogState, onEdit: (row: number, field: "width" | "spacing", valueTw: number) => void): void {
  manager.replaceChildren();
  const header = document.createElement("div");
  header.style.cssText = "display:flex;gap:8px;font-size:12px;color:#646a73;margin-bottom:4px;";
  header.append(buildManagerCell(t("writer.columns.colNumber")), buildManagerCell(t("writer.columns.width")), buildManagerCell(t("writer.columns.spacing")));
  manager.appendChild(header);
  const { settings } = state;
  settings.widthsTw.forEach((widthTw, row) => {
    const isEditable = !settings.isEqualWidth || row === 0;
    const line = document.createElement("div");
    line.style.cssText = "display:flex;gap:8px;align-items:center;margin-bottom:4px;";
    const widthInput = buildManagerInput(`colWidth${row}`, widthTw, isEditable && getColumnCountOf(settings) > 1);
    const spacingTw = settings.spacingsTw[row];
    const spacingInput = buildManagerInput(`colSpacing${row}`, spacingTw ?? 0, isEditable && spacingTw !== undefined);
    if (spacingTw === undefined) spacingInput.value = "";
    widthInput.addEventListener("change", () => { const valueTw = parseChars(widthInput.value); if (valueTw !== null) onEdit(row, "width", valueTw); });
    spacingInput.addEventListener("change", () => { const valueTw = parseChars(spacingInput.value); if (valueTw !== null) onEdit(row, "spacing", valueTw); });
    line.append(buildManagerCell(`${row + 1}:`), widthInput, spacingInput);
    manager.appendChild(line);
  });
}

/** 栏宽相等时，编辑宽度会重算间距，编辑间距会重算宽度；不等宽时最后一栏吸收差额。 */
function applyManagerEdit(state: ColumnsDialogState, row: number, field: "width" | "spacing", valueTw: number): ColumnSettings {
  const { settings, bodyTw } = state;
  const count = getColumnCountOf(settings);
  if (settings.isEqualWidth) {
    if (field === "spacing") return buildEqualColumns(count, valueTw, bodyTw, settings.hasLineBetween);
    const spacingTw = count > 1 ? Math.round((bodyTw - valueTw * count) / (count - 1)) : 0;
    return { ...buildEqualColumns(count, spacingTw, bodyTw, settings.hasLineBetween), widthsTw: settings.widthsTw.map(() => valueTw) };
  }
  const widths = [...settings.widthsTw];
  const spacings = [...settings.spacingsTw];
  if (field === "width") widths[row] = valueTw;
  else spacings[row] = valueTw;
  const othersTw = widths.slice(0, -1).reduce((sum, widthTw) => sum + widthTw, 0) + spacings.reduce((sum, spacingTw) => sum + spacingTw, 0);
  widths[count - 1] = bodyTw - othersTw;
  return { ...settings, widthsTw: widths, spacingsTw: spacings };
}

function buildApplyToRow(): HTMLElement {
  const select = document.createElement("select");
  select.name = "cbxApplyTo";
  select.style.cssText = "height:24px;font-size:12px;";
  for (const [value, labelKey, isEnabled] of [["whole", "writer.columns.applyWhole", true], ["forward", "writer.columns.applyForward", false]] as const) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = t(labelKey);
    option.disabled = !isEnabled;
    select.appendChild(option);
  }
  const newColumn = buildCheck("cbNewColumn", "writer.columns.startNewColumn", false);
  newColumn.input.disabled = true;
  const row = document.createElement("div");
  row.style.cssText = ROW_CSS;
  const caption = document.createElement("span");
  caption.textContent = t("writer.columns.applyTo");
  row.append(caption, select, newColumn.label);
  return row;
}

function buildCountRow(state: ColumnsDialogState): { row: HTMLElement; countInput: HTMLInputElement; lineCheck: HTMLInputElement } {
  const row = document.createElement("div");
  row.style.cssText = ROW_CSS;
  const caption = document.createElement("span");
  caption.textContent = t("writer.columns.numberOfColumns");
  const countInput = document.createElement("input");
  countInput.type = "number";
  countInput.name = "cbedtColumnsNum";
  countInput.min = "1";
  countInput.max = String(getMaxColumnCount(state.bodyTw));
  countInput.value = String(getColumnCountOf(state.settings));
  countInput.style.cssText = INPUT_CSS;
  const line = buildCheck("cbLinebetween", "writer.columns.lineBetween", state.settings.hasLineBetween);
  row.append(caption, countInput, line.label);
  return { row, countInput, lineCheck: line.input };
}

function buildColumnsControls(state: ColumnsDialogState): ColumnsDialogControls {
  const presets = buildPresetRow();
  const countRow = buildCountRow(state);
  const groupTitle = document.createElement("div");
  groupTitle.style.cssText = "font-size:12px;font-weight:600;margin:6px 0;";
  groupTitle.textContent = t("writer.columns.widthAndSpacing");
  const manager = document.createElement("div");
  manager.dataset.objectName = "columnsManager";
  const equal = buildCheck("cbEqualwidth", "writer.columns.equalWidth", state.settings.isEqualWidth);
  const presetTitle = document.createElement("div");
  presetTitle.style.cssText = "font-size:12px;font-weight:600;margin-bottom:6px;";
  presetTitle.textContent = t("writer.columns.presets");
  const body = document.createElement("div");
  body.append(presetTitle, presets.row, countRow.row, groupTitle, manager, equal.label, buildApplyToRow());
  return { body, presetButtons: presets.buttons, countInput: countRow.countInput, lineCheck: countRow.lineCheck, equalCheck: equal.input, manager };
}

function refreshColumnsControls(controls: ColumnsDialogControls, state: ColumnsDialogState): void {
  const activePreset = detectColumnPreset(state.settings, state.bodyTw);
  for (const [preset, button] of controls.presetButtons) button.style.outline = preset === activePreset ? "2px solid #3662ec" : "none";
  controls.countInput.value = String(getColumnCountOf(state.settings));
  controls.lineCheck.checked = state.settings.hasLineBetween;
  controls.equalCheck.checked = state.settings.isEqualWidth;
  controls.equalCheck.disabled = getColumnCountOf(state.settings) <= 1;
  renderColumnManager(controls.manager, state, (row, field, valueTw) => {
    state.settings = applyManagerEdit(state, row, field, valueTw);
    refreshColumnsControls(controls, state);
  });
}

function bindColumnsControls(controls: ColumnsDialogControls, state: ColumnsDialogState): void {
  const update = (next: ColumnSettings): void => {
    state.settings = next;
    refreshColumnsControls(controls, state);
  };
  for (const [preset, button] of controls.presetButtons) {
    button.addEventListener("click", () => update(buildPresetColumns(preset, state.bodyTw, state.settings.hasLineBetween)));
  }
  controls.countInput.addEventListener("change", () => {
    const count = Math.round(Number(controls.countInput.value));
    if (Number.isFinite(count) && count >= 1) update(buildEqualColumns(count, state.settings.spacingsTw[0] ?? DEFAULT_COLUMN_SPACING_TW, state.bodyTw, state.settings.hasLineBetween));
  });
  controls.lineCheck.addEventListener("change", () => update({ ...state.settings, hasLineBetween: controls.lineCheck.checked }));
  controls.equalCheck.addEventListener("change", () => {
    const count = getColumnCountOf(state.settings);
    if (controls.equalCheck.checked) update(buildEqualColumns(count, state.settings.spacingsTw[0] ?? DEFAULT_COLUMN_SPACING_TW, state.bodyTw, state.settings.hasLineBetween));
    else update({ ...state.settings, isEqualWidth: false });
  });
}

function confirmColumns(state: ColumnsDialogState, onApply: (next: ColumnSettings) => void): boolean {
  const problem = validateColumns(state.settings, state.bodyTw);
  if (problem) {
    showNativeDialogModal(t("writer.common.appTitle"), `<p>${escapeHtmlText(t(`writer.columns.error.${problem}`))}</p>`);
    return false;
  }
  onApply(state.settings);
  return true;
}

export function openColumnsDialog(current: ColumnSettings, bodyTw: number, onApply: (next: ColumnSettings) => void): void {
  const state: ColumnsDialogState = { settings: fitColumnsToBody(current, bodyTw), bodyTw };
  const controls = buildColumnsControls(state);
  bindColumnsControls(controls, state);
  refreshColumnsControls(controls, state);
  openWriterFormDialog({
    title: t("writer.columns.title"),
    body: controls.body,
    widthPx: DIALOG_WIDTH_PX,
    onConfirm: () => confirmColumns(state, onApply)
  });
}
