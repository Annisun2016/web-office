/**
 * 图表工具对话框引擎：编辑数据/选择数据、更改图表类型、图表样式、图表元素选择与格式设置、重置样式。
 */

import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { openWriterFormDialog } from "../components/WriterFormDialog";
import { t } from "../i18n";
import {
  SUPPORTED_CHART_TYPES,
  getChartTypeLabel,
  readChartData,
  readChartType,
  type WriterChartData,
  type WriterChartStylePreset,
  type WriterChartType
} from "./WriterChart";

interface DataRowDraft {
  category: string;
  value: number;
}

function renderDataEditorRows(tbody: HTMLElement, rows: DataRowDraft[], onMutate: () => void): void {
  tbody.replaceChildren();
  rows.forEach((rowDraft, idx) => {
    const tr = document.createElement("tr");
    const catTd = document.createElement("td");
    const catInput = Object.assign(document.createElement("input"), { type: "text", name: `chartCat_${idx}`, value: rowDraft.category });
    catInput.style.cssText = "width:100%;height:24px;border:1px solid #cbd5e1;border-radius:3px;padding:0 4px;font-size:12px;";
    catInput.addEventListener("input", () => { rowDraft.category = catInput.value; });
    catTd.appendChild(catInput);
    const valTd = document.createElement("td");
    const valInput = Object.assign(document.createElement("input"), { type: "number", name: `chartVal_${idx}`, value: String(rowDraft.value), step: "0.5" });
    valInput.style.cssText = "width:90px;height:24px;border:1px solid #cbd5e1;border-radius:3px;padding:0 4px;font-size:12px;";
    valInput.addEventListener("input", () => { rowDraft.value = Number(valInput.value) || 0; });
    valTd.appendChild(valInput);
    const actTd = document.createElement("td");
    const delBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("writer.chartDialogs.removeRowBtn") });
    delBtn.disabled = rows.length <= 1;
    delBtn.addEventListener("click", () => {
      if (rows.length <= 1) return;
      rows.splice(idx, 1);
      onMutate();
    });
    actTd.appendChild(delBtn);
    tr.append(catTd, valTd, actTd);
    tbody.appendChild(tr);
  });
}

/** 打开「编辑图表数据 / 选择数据源」对话框。 */
export function openChartDataEditorDialog(
  chartEl: HTMLElement,
  isSelectDataTitle: boolean,
  onCommit: (nextData: WriterChartData, curType: WriterChartType) => void
): void {
  const data = readChartData(chartEl);
  if (!data) return;
  const curType = readChartType(chartEl);
  let titleText = data.title;
  const rows: DataRowDraft[] = data.categories.map((cat, idx) => ({ category: cat, value: data.values[idx] ?? 0 }));
  const body = document.createElement("div");
  body.dataset.objectName = "ChartDataEditorDlg";
  body.style.cssText = "display:flex;flex-direction:column;gap:8px;font-size:12px;";
  const titleInput = Object.assign(document.createElement("input"), { type: "text", name: "chartTitleInput", value: titleText });
  titleInput.style.cssText = "flex:1;height:24px;border:1px solid #cbd5e1;border-radius:3px;padding:0 6px;font-size:12px;";
  titleInput.addEventListener("input", () => { titleText = titleInput.value; });
  const titleRow = document.createElement("label");
  titleRow.style.cssText = "display:flex;align-items:center;gap:8px;";
  titleRow.append(document.createTextNode(t("writer.chartDialogs.chartTitleField")), titleInput);
  const table = document.createElement("table");
  table.style.cssText = "width:100%;border-collapse:collapse;";
  const tbody = document.createElement("tbody");
  const refresh = (): void => renderDataEditorRows(tbody, rows, refresh);
  refresh();
  table.appendChild(tbody);
  const addBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("writer.chartDialogs.addRowBtn") });
  addBtn.addEventListener("click", () => { rows.push({ category: `#${rows.length + 1}`, value: 10 }); refresh(); });
  body.append(titleRow, table, addBtn);
  openWriterFormDialog({
    title: t(isSelectDataTitle ? "writer.chartDialogs.selectDataTitle" : "writer.chartDialogs.editDataTitle"),
    dialogId: "wo-chart-data-dialog",
    body,
    widthPx: 420,
    onConfirm: () => {
      data.title = titleText;
      data.categories = rows.map((r) => r.category.trim() || "-");
      data.values = rows.map((r) => (Number.isFinite(r.value) ? r.value : 0));
      onCommit(data, curType);
      showCommandExecutionToast(t("writer.chartDialogs.dataUpdatedToast"));
      return true;
    }
  });
}

/** 打开「更改图表类型」对话框。 */
export function openChangeChartTypeDialog(
  chartEl: HTMLElement,
  onCommit: (nextData: WriterChartData, nextType: WriterChartType) => void
): void {
  const data = readChartData(chartEl);
  if (!data) return;
  let chosenType = readChartType(chartEl);
  const body = document.createElement("div");
  body.dataset.objectName = "ChangeChartTypeDlg";
  body.style.cssText = "display:grid;grid-template-columns:1fr 1fr;gap:8px;font-size:12px;";
  for (const typeKey of SUPPORTED_CHART_TYPES) {
    const lbl = document.createElement("label");
    lbl.style.cssText = "display:flex;align-items:center;gap:6px;padding:6px 8px;border:1px solid #e2e8f0;border-radius:4px;cursor:pointer;";
    const radio = Object.assign(document.createElement("input"), { type: "radio", name: "chartTypePick", value: typeKey, checked: typeKey === chosenType });
    radio.addEventListener("change", () => { if (radio.checked) chosenType = typeKey; });
    lbl.append(radio, document.createTextNode(getChartTypeLabel(typeKey)));
    body.appendChild(lbl);
  }
  openWriterFormDialog({
    title: t("writer.chartDialogs.changeTypeTitle"),
    dialogId: "wo-chart-type-dialog",
    body,
    widthPx: 380,
    onConfirm: () => {
      onCommit(data, chosenType);
      showCommandExecutionToast(t("writer.chart.changedTypeToast", { label: getChartTypeLabel(chosenType) }));
      return true;
    }
  });
}

const STYLE_PRESET_ITEMS: ReadonlyArray<readonly [WriterChartStylePreset, string, string]> = [
  ["classic", "writer.chartDialogs.styleClassic", "#3662ec"],
  ["vibrant", "writer.chartDialogs.styleVibrant", "#f59e0b"],
  ["emerald", "writer.chartDialogs.styleEmerald", "#10b981"],
  ["monochrome", "writer.chartDialogs.styleMonochrome", "#475569"],
  ["dark", "writer.chartDialogs.styleDark", "#0f172a"]
];

/** 打开「图表样式」对话框。 */
export function openChartStylesDialog(
  chartEl: HTMLElement,
  onCommit: (nextData: WriterChartData, curType: WriterChartType) => void
): void {
  const data = readChartData(chartEl);
  if (!data) return;
  const curType = readChartType(chartEl);
  let chosen: WriterChartStylePreset = data.stylePreset ?? "classic";
  const body = document.createElement("div");
  body.dataset.objectName = "ChartStylesDlg";
  body.style.cssText = "display:flex;flex-direction:column;gap:8px;font-size:12px;";
  for (const [preset, key, swatchHex] of STYLE_PRESET_ITEMS) {
    const lbl = document.createElement("label");
    lbl.style.cssText = "display:flex;align-items:center;gap:8px;padding:6px 10px;border:1px solid #e2e8f0;border-radius:4px;cursor:pointer;";
    const radio = Object.assign(document.createElement("input"), { type: "radio", name: "chartStylePreset", value: preset, checked: preset === chosen });
    radio.addEventListener("change", () => { if (radio.checked) chosen = preset; });
    const swatch = document.createElement("span");
    swatch.style.cssText = `width:14px;height:14px;border-radius:3px;background:${swatchHex};display:inline-block;`;
    lbl.append(radio, swatch, document.createTextNode(t(key)));
    body.appendChild(lbl);
  }
  openWriterFormDialog({
    title: t("writer.chartDialogs.stylesTitle"),
    dialogId: "wo-chart-styles-dialog",
    body,
    widthPx: 360,
    onConfirm: () => {
      data.stylePreset = chosen;
      data.customFill = undefined;
      onCommit(data, curType);
      const found = STYLE_PRESET_ITEMS.find((it) => it[0] === chosen);
      showCommandExecutionToast(t("writer.chartDialogs.styleAppliedToast", { style: found ? t(found[1]) : chosen }));
      return true;
    }
  });
}

type FormatElemKind = "series" | "title" | "legend" | "axes" | "gridlines";

function createFormatElemSelect(initialKind: FormatElemKind): HTMLSelectElement {
  const elemSelect = document.createElement("select");
  elemSelect.name = "chartElemSelect";
  elemSelect.style.cssText = "flex:1;height:24px;border:1px solid #cbd5e1;border-radius:3px;font-size:12px;";
  const elemItems: ReadonlyArray<readonly [FormatElemKind, string]> = [
    ["series", "writer.chartDialogs.elemSeries"],
    ["title", "writer.chartDialogs.elemTitle"],
    ["legend", "writer.chartDialogs.elemLegend"],
    ["axes", "writer.chartDialogs.elemAxes"],
    ["gridlines", "writer.chartDialogs.elemGrid"]
  ];
  for (const [val, key] of elemItems) {
    elemSelect.appendChild(Object.assign(document.createElement("option"), { value: val, textContent: t(key), selected: val === initialKind }));
  }
  return elemSelect;
}

function makeLabeledFieldRow(labelText: string, control: HTMLElement): HTMLLabelElement {
  const row = document.createElement("label");
  row.style.cssText = "display:flex;align-items:center;gap:8px;";
  row.append(document.createTextNode(labelText), control);
  return row;
}

/** 打开「设置图表元素格式 / 选择图表元素」对话框。 */
export function openFormatChartElementDialog(
  chartEl: HTMLElement,
  onCommit: (nextData: WriterChartData, curType: WriterChartType) => void
): void {
  const data = readChartData(chartEl);
  if (!data) return;
  const curType = readChartType(chartEl);
  let elemKind: FormatElemKind = (data.activeElement as FormatElemKind | undefined) ?? "series";
  let fillHex = data.customFill ?? "#3662ec";
  let isElemShown = true;
  const elemSelect = createFormatElemSelect(elemKind);
  const visChk = Object.assign(document.createElement("input"), { type: "checkbox", name: "chartElemVisible", checked: true });
  elemSelect.addEventListener("change", () => {
    elemKind = elemSelect.value as FormatElemKind;
    if (elemKind !== "series") visChk.checked = Boolean(data.options[elemKind]);
  });
  visChk.addEventListener("change", () => { isElemShown = visChk.checked; });
  const colorInput = Object.assign(document.createElement("input"), { type: "color", name: "chartSeriesColor", value: fillHex });
  colorInput.addEventListener("input", () => { fillHex = colorInput.value; });
  const body = Object.assign(document.createElement("div"), { style: "display:flex;flex-direction:column;gap:10px;font-size:12px;" });
  body.dataset.objectName = "FormatChartElementDlg";
  const visRow = Object.assign(document.createElement("label"), { style: "display:flex;align-items:center;gap:6px;" });
  visRow.append(visChk, document.createTextNode(t("writer.chartDialogs.elementVisibleLabel")));
  body.append(makeLabeledFieldRow(t("writer.chartDialogs.elementSelectLabel"), elemSelect), makeLabeledFieldRow(t("writer.chartDialogs.seriesColorLabel"), colorInput), visRow);
  openWriterFormDialog({
    title: t("writer.chartDialogs.formatElementTitle"),
    dialogId: "wo-format-chart-elem-dialog",
    body,
    widthPx: 360,
    onConfirm: () => {
      data.activeElement = elemKind;
      data.customFill = fillHex;
      if (elemKind !== "series") data.options[elemKind] = isElemShown;
      onCommit(data, curType);
      showCommandExecutionToast(t("writer.chartDialogs.elementFormattedToast"));
      return true;
    }
  });
}

/** 重置图表样式至默认状态。 */
export function resetChartStyleToDefault(
  chartEl: HTMLElement,
  onCommit: (nextData: WriterChartData, curType: WriterChartType) => void
): void {
  const data = readChartData(chartEl);
  if (!data) return;
  data.stylePreset = "classic";
  data.customFill = undefined;
  data.activeElement = undefined;
  onCommit(data, readChartType(chartEl));
  showCommandExecutionToast(t("writer.chartDialogs.styleResetToast"));
}
