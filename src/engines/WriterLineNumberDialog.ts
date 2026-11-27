/**
 * 页面布局 → 行号 → 行编号选项 对话框。控件对象名与界面原文依据见 docs/writer-provenance.json 的 SetLineNumbering 条目。
 */
import { escapeHtmlText, openWriterFormDialog } from "../components/WriterFormDialog";
import { showNativeDialogModal } from "../components/RibbonPopupMenu";
import { t } from "../i18n";
import {
  MAX_LINE_NUMBER_COUNT_BY,
  MAX_LINE_NUMBER_DISTANCE_MM,
  MAX_LINE_NUMBER_START,
  MIN_LINE_NUMBER_COUNT_BY,
  MIN_LINE_NUMBER_DISTANCE_MM,
  MIN_LINE_NUMBER_START,
  type LineNumberRestartMode,
  type LineNumberingState
} from "./LineNumbering";

const DIALOG_WIDTH_PX = 360;
const CONTROL_CSS = "height:26px;padding:0 6px;border:1px solid var(--border-color, #cbd5e1);border-radius:3px;box-sizing:border-box;font-size:12px;width:90px;background:var(--shell-bg, #ffffff);color:var(--text-primary, #1e293b);";
const ROW_CSS = "display:flex;align-items:center;gap:8px;font-size:12px;color:var(--text-primary, #1e293b);margin-bottom:10px;";
const RESTART_OPTIONS: ReadonlyArray<{ mode: LineNumberRestartMode; objectName: string; labelKey: string }> = [
  { mode: "page", objectName: "radioButton_page", labelKey: "writer.lineNumber.restartPage" },
  { mode: "section", objectName: "radioButton_section", labelKey: "writer.lineNumber.restartSection" },
  { mode: "continuous", objectName: "radioButton_continue", labelKey: "writer.lineNumber.continuous" }
];

interface LineNumberDialogControls {
  body: HTMLElement;
  enableCheck: HTMLInputElement;
  startInput: HTMLInputElement;
  distanceInput: HTMLInputElement;
  stepInput: HTMLInputElement;
  restartRadios: Map<LineNumberRestartMode, HTMLInputElement>;
}

function buildRow(captionText: string, ...controls: HTMLElement[]): HTMLElement {
  const row = document.createElement("div");
  row.style.cssText = ROW_CSS;
  const caption = document.createElement("span");
  caption.style.minWidth = "96px";
  caption.textContent = captionText;
  row.append(caption, ...controls);
  return row;
}

function buildTextInput(name: string, value: string): HTMLInputElement {
  const input = document.createElement("input");
  input.type = "text";
  input.name = name;
  input.value = value;
  input.style.cssText = CONTROL_CSS;
  return input;
}

function buildRestartGroup(current: LineNumberRestartMode): { group: HTMLElement; radios: Map<LineNumberRestartMode, HTMLInputElement> } {
  const group = document.createElement("div");
  group.dataset.objectName = "buttonGroup_mode";
  group.style.cssText = "display:flex;flex-direction:column;gap:6px;margin-left:104px;font-size:12px;color:var(--text-primary, #1e293b);";
  const radios = new Map<LineNumberRestartMode, HTMLInputElement>();
  for (const option of RESTART_OPTIONS) {
    const label = document.createElement("label");
    label.style.cssText = "display:inline-flex;align-items:center;gap:4px;";
    const radio = document.createElement("input");
    radio.type = "radio";
    radio.name = "lineNumRestartMode";
    radio.dataset.objectName = option.objectName;
    radio.checked = option.mode === current;
    label.append(radio, document.createTextNode(t(option.labelKey)));
    radios.set(option.mode, radio);
    group.appendChild(label);
  }
  return { group, radios };
}

function buildLineNumberControls(current: LineNumberingState): LineNumberDialogControls {
  const enableLabel = document.createElement("label");
  enableLabel.style.cssText = `${ROW_CSS}gap:4px;`;
  const enableCheck = document.createElement("input");
  enableCheck.type = "checkbox";
  enableCheck.dataset.objectName = "checkBox_setLineNum";
  enableCheck.checked = current.isEnabled;
  enableLabel.append(enableCheck, document.createTextNode(t("writer.lineNumber.addLineNumbering")));
  const startInput = buildTextInput("spinBox_start", String(current.startAt));
  const distanceInput = buildTextInput("kspin_distance", current.distanceMm === null ? t("writer.lineNumber.auto") : String(current.distanceMm));
  const unitLabel = document.createElement("span");
  unitLabel.textContent = t("writer.lineNumber.mmUnit");
  const stepInput = buildTextInput("spinBox_step", String(current.countBy));
  const restart = buildRestartGroup(current.restartMode);
  const body = document.createElement("div");
  body.append(
    enableLabel,
    buildRow(t("writer.lineNumber.startAt"), startInput),
    buildRow(t("writer.lineNumber.fromText"), distanceInput, unitLabel),
    buildRow(t("writer.lineNumber.countBy"), stepInput),
    buildRow(t("writer.lineNumber.numbering")),
    restart.group
  );
  return { body, enableCheck, startInput, distanceInput, stepInput, restartRadios: restart.radios };
}

function parseIntegerInRange(rawText: string, min: number, max: number): number | null {
  const trimmed = rawText.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return value >= min && value <= max ? value : null;
}

/** 距正文：空或“自动”为自动，否则为毫米数。返回 undefined 表示不合法。 */
function parseDistanceMm(rawText: string): number | null | undefined {
  const trimmed = rawText.trim();
  if (!trimmed || trimmed === t("writer.lineNumber.auto")) return null;
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value < MIN_LINE_NUMBER_DISTANCE_MM || value > MAX_LINE_NUMBER_DISTANCE_MM) return undefined;
  return value;
}

function reportRangeError(input: HTMLInputElement, min: number, max: number): false {
  showNativeDialogModal(t("writer.common.appTitle"), `<p>${escapeHtmlText(t("writer.lineNumber.rangeError", { "1": min, "2": max }))}</p>`);
  input.focus();
  return false;
}

function readSelectedRestartMode(controls: LineNumberDialogControls): LineNumberRestartMode {
  for (const [mode, radio] of controls.restartRadios) {
    if (radio.checked) return mode;
  }
  return "page";
}

function collectLineNumberState(controls: LineNumberDialogControls, current: LineNumberingState): LineNumberingState | false {
  const startAt = parseIntegerInRange(controls.startInput.value, MIN_LINE_NUMBER_START, MAX_LINE_NUMBER_START);
  if (startAt === null) return reportRangeError(controls.startInput, MIN_LINE_NUMBER_START, MAX_LINE_NUMBER_START);
  const countBy = parseIntegerInRange(controls.stepInput.value, MIN_LINE_NUMBER_COUNT_BY, MAX_LINE_NUMBER_COUNT_BY);
  if (countBy === null) return reportRangeError(controls.stepInput, MIN_LINE_NUMBER_COUNT_BY, MAX_LINE_NUMBER_COUNT_BY);
  const distanceMm = parseDistanceMm(controls.distanceInput.value);
  if (distanceMm === undefined) return reportRangeError(controls.distanceInput, MIN_LINE_NUMBER_DISTANCE_MM, MAX_LINE_NUMBER_DISTANCE_MM);
  return {
    ...current,
    isEnabled: controls.enableCheck.checked,
    startAt,
    countBy,
    distanceMm,
    restartMode: readSelectedRestartMode(controls)
  };
}

export function openLineNumberOptionsDialog(current: LineNumberingState, onApply: (next: LineNumberingState) => void): void {
  const controls = buildLineNumberControls(current);
  openWriterFormDialog({
    title: t("writer.lineNumber.title"),
    body: controls.body,
    widthPx: DIALOG_WIDTH_PX,
    onConfirm: () => {
      const next = collectLineNumberState(controls, current);
      if (next === false) return false;
      onApply(next);
      return true;
    }
  });
  controls.enableCheck.focus();
}
