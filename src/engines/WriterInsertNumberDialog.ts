/**
 * 插入 → 符号 → 数字 对话框：窗口标题「数字」、输入框「数字(N):」、列表「数字类型(T):」，
 * 提示「要求输入正确的数字。」「数字必须介于%1和%2之间。」。依据见 docs/writer-provenance.json 的 InsertNumber 条目。
 * 插入结果带域代码属性 data-wo-field-code（"= 数值 \* 开关"）。
 */
import { escapeHtmlText, openWriterFormDialog } from "../components/WriterFormDialog";
import { showNativeDialogModal } from "../components/RibbonPopupMenu";
import { t } from "../i18n";
import {
  FieldNumberInputError,
  INSERT_NUMBER_SWITCHES,
  buildFieldCode,
  buildSwitchListLabel,
  formatFieldNumber,
  type FieldNumberSwitch
} from "./FieldNumberFormat";
import { insertHtmlAtActiveCaret } from "./WriterSelectionEngine";

const NUMBER_LIST_ROWS = 10;

interface InsertNumberControls {
  body: HTMLElement;
  numberInput: HTMLInputElement;
  typeList: HTMLSelectElement;
}

function buildLabeledRow(labelText: string, control: HTMLElement): HTMLElement {
  const row = document.createElement("label");
  row.style.cssText = "display:block;font-size:12px;color:var(--text-primary, #1e293b);margin-bottom:10px;";
  const caption = document.createElement("div");
  caption.style.marginBottom = "4px";
  caption.textContent = labelText;
  row.append(caption, control);
  return row;
}

function buildInsertNumberControls(): InsertNumberControls {
  const numberInput = document.createElement("input");
  numberInput.type = "text";
  numberInput.name = "edtNum";
  numberInput.style.cssText = "width:100%;height:26px;padding:0 6px;border:1px solid var(--border-color, #cbd5e1);border-radius:3px;box-sizing:border-box;background:var(--shell-bg, #ffffff);color:var(--text-primary, #1e293b);";
  const typeList = document.createElement("select");
  typeList.name = "lwNumType";
  typeList.size = NUMBER_LIST_ROWS;
  typeList.style.cssText = "width:100%;border:1px solid var(--border-color, #cbd5e1);border-radius:3px;font-size:12px;background:var(--shell-bg, #ffffff);color:var(--text-primary, #1e293b);";
  INSERT_NUMBER_SWITCHES.forEach((formatSwitch, idx) => {
    const option = document.createElement("option");
    option.value = formatSwitch;
    option.textContent = buildSwitchListLabel(formatSwitch);
    option.selected = idx === 0;
    typeList.appendChild(option);
  });
  const body = document.createElement("div");
  body.append(
    buildLabeledRow(t("writer.insertNumber.numberLabel"), numberInput),
    buildLabeledRow(t("writer.insertNumber.numberTypeLabel"), typeList)
  );
  return { body, numberInput, typeList };
}

function parseNumberInput(rawText: string): number {
  const trimmed = rawText.trim();
  if (!/^\d+(\.\d+)?$/.test(trimmed)) throw new FieldNumberInputError(t("writer.insertNumber.invalidNumber"));
  return Number(trimmed);
}

function insertFormattedNumber(page: HTMLElement, controls: InsertNumberControls, onApplied: () => void): boolean {
  const formatSwitch = controls.typeList.value as FieldNumberSwitch;
  try {
    const numberValue = parseNumberInput(controls.numberInput.value);
    const resultText = formatFieldNumber(numberValue, formatSwitch);
    const fieldCode = escapeHtmlText(buildFieldCode(numberValue, formatSwitch));
    insertHtmlAtActiveCaret(page, `<span data-wo-field-code="${fieldCode}">${escapeHtmlText(resultText)}</span>`);
    onApplied();
    return true;
  } catch (err) {
    const message =
      err instanceof FieldNumberInputError
        ? err.message
        : t("writer.insertNumber.insertFailed", { detail: String(err) });
    showNativeDialogModal(t("writer.common.appTitle"), `<p>${escapeHtmlText(message)}</p>`);
    controls.numberInput.focus();
    return false;
  }
}

export function openInsertNumberDialog(page: HTMLElement, onApplied: () => void): void {
  const controls = buildInsertNumberControls();
  openWriterFormDialog({
    title: t("writer.insertNumber.title"),
    body: controls.body,
    widthPx: 320,
    onConfirm: () => insertFormattedNumber(page, controls, onApplied)
  });
  controls.numberInput.focus();
}
