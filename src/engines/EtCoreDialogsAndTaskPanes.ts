/**
 * 电子表格 (ET) 核心交互对话框与侧边任务窗格集合
 * 对齐 16.4：条件格式管理、数据验证、分列向导（分隔符/定宽）、单变量求解、透视表字段列表任务窗格、名称管理器与打印设置对话框
 */

import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { isEnglishLocale, t } from "../i18n";
import type { EtCanvasEngineBridge } from "./EtCanvasEngineBridge";
import { resolveListValidationOptions } from "./EtCanvasRuntimeWidgets";
import {
  ensureWorksheetRuntimeObjects,
  lookupWorksheetValidationRule,
  type EtVisualCondRuleMode,
  type IEtRuntimePivotEntry
} from "./EtContextualTabActivator";
import {
  EtDataValidationEngine,
  type DataValidationType,
  type IDataValidationRule,
  type ValidationOperator
} from "./EtDataValidationEngine";
import { buildCellCoordString, evaluateFormulaCellWithAst, parseCellCoordString } from "./EtFormulaEvaluator";
import { EtPivotCache, type PivotScalarValue } from "./EtPivotCache";
import { EtPivotTableEngine, type PivotSummaryType } from "./EtPivotTableEngine";
import { clearPreviousPivotTargetRange, type IEtExtendedPivotEntry } from "./EtPivotOoxmlCodec";
import {
  ensureSheetPrintSetup,
  normalizePrintAreaRef,
  normalizePrintTitleRowsInput
} from "./EtPrintAndVectorPdfEngine";
import {
  buildResolvedValidationRuleForCell,
  evaluateCustomValidationFormula,
  resolveValidationRuleAnchorCoord
} from "./EtValidationAndTransposeHelper";
import { EtTextToColumnsEngine } from "./EtTextToColumnsEngine";
import { pruneValidationRangesForCoords } from "./EtWorksheetActions";
import type { EtNormalizedRect, EtSpreadsheetState, EtWorksheetData } from "./EtSpreadsheetCanvas";

const ET_CORE_MODAL_ID = "et-core-interactive-modal";

function escapeEtDialogHtml(rawValue: string): string {
  return String(rawValue)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function openEtCoreModalShell(title: string, widthPx = 460): { body: HTMLElement; close: () => void } {
  document.getElementById(ET_CORE_MODAL_ID)?.remove();
  const backdrop = Object.assign(document.createElement("div"), {
    id: ET_CORE_MODAL_ID,
    className: "wo-modal-backdrop"
  });
  const dialog = Object.assign(document.createElement("div"), { className: "wo-modal-dialog" });
  dialog.style.cssText = `width:${widthPx}px;max-width:94vw;`;

  const close = (): void => backdrop.remove();
  const head = document.createElement("div");
  head.className = "wo-modal-header";
  head.style.cssText =
    "display:flex;justify-content:space-between;align-items:center;padding:10px 16px;background:var(--ribbon-bg);border-bottom:1px solid var(--ribbon-border);";
  const titleNode = Object.assign(document.createElement("strong"), { textContent: title });
  titleNode.style.cssText = "font-size:13px;color:var(--text-primary);";
  const closeBtn = Object.assign(document.createElement("button"), {
    type: "button",
    className: "shell-action-pill",
    textContent: "✕"
  });
  closeBtn.addEventListener("click", close);
  head.append(titleNode, closeBtn);

  const body = document.createElement("div");
  body.className = "wo-modal-body";
  body.style.cssText = "padding:16px;font-size:12px;color:var(--text-primary);display:flex;flex-direction:column;gap:10px;";
  dialog.append(head, body);
  backdrop.appendChild(dialog);
  backdrop.addEventListener("click", (ev) => {
    if (ev.target === backdrop) close();
  });
  document.body.appendChild(backdrop);
  return { body, close };
}

function buildDialogActionsRow(onConfirm: () => void, onCancel: () => void, okLabel?: string): HTMLElement {
  const row = document.createElement("div");
  row.style.cssText = "display:flex;justify-content:flex-end;gap:8px;margin-top:6px;";
  const cancelBtn = Object.assign(document.createElement("button"), {
    type: "button",
    className: "shell-action-pill",
    textContent: t("et.common.cancel")
  });
  cancelBtn.addEventListener("click", onCancel);
  const okBtn = Object.assign(document.createElement("button"), {
    type: "button",
    className: "shell-action-pill",
    textContent: okLabel ?? t("et.common.ok")
  });
  okBtn.style.cssText = "background:#16a34a;color:#ffffff;border:none;padding:5px 16px;cursor:pointer;";
  okBtn.addEventListener("click", onConfirm);
  row.append(cancelBtn, okBtn);
  return row;
}

function buildConditionalFormatFormHtml(defaultRange: string, count: number): string {
  const en = isEnglishLocale();
  const safeRange = escapeEtDialogHtml(defaultRange);
  return `
    <div style="display:grid;grid-template-columns:110px 1fr;gap:8px;align-items:center;">
      <label>${en ? "Applies to" : "应用区域"}</label>
      <input id="et-cf-range" type="text" value="${safeRange}" style="padding:5px 8px;border:1px solid var(--ribbon-border);border-radius:4px;"/>
      <label>${en ? "Rule Type" : "规则类型"}</label>
      <select id="et-cf-mode" style="padding:5px 8px;border:1px solid var(--ribbon-border);border-radius:4px;">
        <option value="dataBar">${en ? "Gradient Data Bar" : "水平渐变数据条 (Data Bar)"}</option>
        <option value="colorScale">${en ? "Red-Yellow-Green Color Scale" : "红-黄-绿三色色阶 (Color Scale)"}</option>
        <option value="trafficLights">${en ? "3 Traffic Lights Icon Set" : "三色交通灯图标集 (Icon Set)"}</option>
        <option value="arrows3">${en ? "3 Arrows Icon Set" : "三向趋势箭头图标集"}</option>
        <option value="greaterThan">${en ? "Greater Than Highlight" : "大于阈值高亮"}</option>
        <option value="lessThan">${en ? "Less Than Highlight" : "小于阈值高亮"}</option>
        <option value="duplicate">${en ? "Duplicate Values Highlight" : "重复值高亮"}</option>
        <option value="formula">${en ? "Use a Formula" : "使用公式确定单元格"}</option>
      </select>
      <label>${en ? "Value / Formula" : "阈值 / 公式"}</label>
      <input id="et-cf-param" type="text" value="13500" placeholder="${en ? "Threshold or e.g. =B2>10000" : "数值阈值或如 =B2>10000"}" style="padding:5px 8px;border:1px solid var(--ribbon-border);border-radius:4px;"/>
    </div>
    <div style="font-size:11px;color:var(--text-secondary);">${en ? `Active rules: ${count}` : `当前已生效规则数：${count} 条`}</div>
  `;
}

export function openConditionalFormatManagerDialog(
  sheet: EtWorksheetData,
  defaultRange: string,
  onApplied: () => void
): void {
  const en = isEnglishLocale();
  const runtime = ensureWorksheetRuntimeObjects(sheet);
  const { body, close } = openEtCoreModalShell(en ? "Conditional Formatting Rules Manager" : "条件格式规则管理器", 480);
  body.innerHTML = buildConditionalFormatFormHtml(defaultRange, runtime.conditionalRules.length);
  const clearBtn = Object.assign(document.createElement("button"), {
    type: "button",
    className: "shell-action-pill",
    textContent: en ? "Clear Rules from Entire Sheet" : "清除工作表全部条件格式"
  });
  clearBtn.addEventListener("click", () => {
    runtime.conditionalRules.length = 0;
    close();
    onApplied();
  });
  const confirmRule = (): void => {
    const rangeVal = body.querySelector<HTMLInputElement>("#et-cf-range")?.value.trim() || defaultRange;
    const modeVal = (body.querySelector<HTMLSelectElement>("#et-cf-mode")?.value ?? "dataBar") as EtVisualCondRuleMode;
    const paramRaw = body.querySelector<HTMLInputElement>("#et-cf-param")?.value.trim() ?? "0";
    runtime.conditionalRules.push({
      id: `cf_${Date.now()}`,
      range: rangeVal,
      mode: modeVal,
      threshold: Number.parseFloat(paramRaw) || 0,
      formulaExpr: modeVal === "formula" ? paramRaw : undefined,
      barColor: modeVal === "dataBar" ? "#3b82f6" : undefined
    });
    close();
    showCommandExecutionToast(en ? `Applied conditional format (${modeVal}) to ${rangeVal}` : `已应用条件格式 (${modeVal}) 至 ${rangeVal}`);
    onApplied();
  };
  body.append(clearBtn, buildDialogActionsRow(confirmRule, close, en ? "Add & Apply" : "添加并应用"));
}

const DV_TYPE_OPTIONS: ReadonlyArray<{ value: DataValidationType; en: string; zh: string }> = [
  { value: "LIST", en: "List (Dropdown)", zh: "序列 (下拉列表)" },
  { value: "WHOLE_NUMBER", en: "Whole number", zh: "整数区间" },
  { value: "DECIMAL", en: "Decimal", zh: "小数区间" },
  { value: "TEXT_LENGTH", en: "Text length", zh: "文本长度" },
  { value: "DATE", en: "Date", zh: "日期区间" },
  { value: "CUSTOM", en: "Custom (Formula)", zh: "自定义 (公式)" },
  { value: "ANY", en: "Any value (Clear validation)", zh: "任何值 (清除限制)" }
];

const DV_OPERATOR_OPTIONS: ReadonlyArray<{ value: ValidationOperator; en: string; zh: string }> = [
  { value: "BETWEEN", en: "between", zh: "介于" },
  { value: "NOT_BETWEEN", en: "not between", zh: "未介于" },
  { value: "EQUAL", en: "equal to", zh: "等于" },
  { value: "NOT_EQUAL", en: "not equal to", zh: "不等于" },
  { value: "GREATER_THAN", en: "greater than", zh: "大于" },
  { value: "LESS_THAN", en: "less than", zh: "小于" },
  { value: "GREATER_EQUAL", en: "greater than or equal to", zh: "大于或等于" },
  { value: "LESS_EQUAL", en: "less than or equal to", zh: "小于或等于" }
];

interface DataValidationFormElements {
  grid: HTMLElement;
  typeSel: HTMLSelectElement;
  opLabel: HTMLElement;
  opSel: HTMLSelectElement;
  v1Label: HTMLElement;
  v1Input: HTMLInputElement;
  v2Label: HTMLElement;
  v2Input: HTMLInputElement;
  msgInput: HTMLInputElement;
}

function buildSelectWithOptions(
  id: string,
  items: ReadonlyArray<{ value: string; en: string; zh: string }>,
  selectedValue: string
): HTMLSelectElement {
  const en = isEnglishLocale();
  const sel = Object.assign(document.createElement("select"), { id });
  sel.style.cssText = "padding:5px 8px;border:1px solid #cbd5e1;border-radius:4px;";
  for (const item of items) {
    const opt = Object.assign(document.createElement("option"), {
      value: item.value,
      textContent: en ? item.en : item.zh,
      selected: item.value === selectedValue
    });
    sel.appendChild(opt);
  }
  sel.value = selectedValue;
  return sel;
}

function buildDataValidationFormControls(existing?: IDataValidationRule): DataValidationFormElements {
  const en = isEnglishLocale();
  const defaultList = en ? "Key Region,Standard,Watchlist" : "重点区域,标准区域,待观察";
  const defaultErr = en ? "The value entered does not match cell data validation rules!" : "输入值不符合单元格数据有效性规则！";
  const inputCss = "padding:5px 8px;border:1px solid #cbd5e1;border-radius:4px;";
  const grid = document.createElement("div");
  grid.style.cssText = "display:grid;grid-template-columns:110px 1fr;gap:8px;align-items:center;";
  const allowLabel = Object.assign(document.createElement("label"), { textContent: en ? "Allow" : "允许条件" });
  const typeSel = buildSelectWithOptions("et-dv-type", DV_TYPE_OPTIONS, existing?.type ?? "LIST");
  const opLabel = Object.assign(document.createElement("label"), { textContent: en ? "Data" : "比较条件" });
  const opSel = buildSelectWithOptions("et-dv-op", DV_OPERATOR_OPTIONS, existing?.operator ?? "BETWEEN");
  opSel.className = "et-dv-operator";
  (opSel as { setAttribute?: (attrKey: string, attrVal: string) => void }).setAttribute?.("data-dv-operator", "1");
  const v1Label = Object.assign(document.createElement("label"), { textContent: en ? "Source / Minimum" : "来源 / 最小值" });
  const v1Input = Object.assign(document.createElement("input"), { id: "et-dv-v1", type: "text", value: existing?.formula1 ?? defaultList });
  v1Input.style.cssText = inputCss;
  const v2Label = Object.assign(document.createElement("label"), { textContent: en ? "Maximum" : "最大值" });
  const v2Input = Object.assign(document.createElement("input"), { id: "et-dv-v2", type: "text", value: existing?.formula2 ?? "100" });
  v2Input.style.cssText = inputCss;
  const msgLabel = Object.assign(document.createElement("label"), { textContent: en ? "Error Alert" : "出错警告" });
  const msgInput = Object.assign(document.createElement("input"), { id: "et-dv-msg", type: "text", value: existing?.errorMessage ?? defaultErr });
  msgInput.style.cssText = inputCss;
  grid.append(allowLabel, typeSel, opLabel, opSel, v1Label, v1Input, v2Label, v2Input, msgLabel, msgInput);
  return { grid, typeSel, opLabel, opSel, v1Label, v1Input, v2Label, v2Input, msgInput };
}

function syncDataValidationFormVisibility(els: DataValidationFormElements): void {
  const en = isEnglishLocale();
  const dvType = els.typeSel.value as DataValidationType;
  const opVal = (els.opSel.value || "BETWEEN") as ValidationOperator;
  const isRangeOpSupported = dvType !== "LIST" && dvType !== "CUSTOM" && dvType !== "ANY";
  const isTwoBoundOp = isRangeOpSupported && (opVal === "BETWEEN" || opVal === "NOT_BETWEEN");
  els.opLabel.style.display = isRangeOpSupported ? "" : "none";
  els.opSel.style.display = isRangeOpSupported ? "" : "none";
  els.opSel.disabled = !isRangeOpSupported;
  els.v1Label.style.display = dvType === "ANY" ? "none" : "";
  els.v1Input.style.display = dvType === "ANY" ? "none" : "";
  els.v1Input.disabled = dvType === "ANY";
  els.v1Label.textContent = dvType === "LIST"
    ? (en ? "Source" : "来源")
    : dvType === "CUSTOM"
      ? (en ? "Formula" : "公式")
      : isTwoBoundOp ? (en ? "Minimum" : "最小值") : (en ? "Value" : "阈值");
  els.v2Label.style.display = isTwoBoundOp ? "" : "none";
  els.v2Input.style.display = isTwoBoundOp ? "" : "none";
  els.v2Input.disabled = !isTwoBoundOp;
}

export function applyDataValidationToCoords(
  sheet: EtWorksheetData,
  coords: string[],
  dvType: DataValidationType,
  formula1 = "",
  formula2 = "",
  errorMessage = "",
  operator: ValidationOperator = "BETWEEN"
): void {
  const runtime = ensureWorksheetRuntimeObjects(sheet);
  pruneValidationRangesForCoords(sheet, coords);
  const isTwoBound = operator === "BETWEEN" || operator === "NOT_BETWEEN";
  const sqrefAnchor = coords[0]?.toUpperCase();
  for (const coord of coords) {
    const upper = coord.toUpperCase();
    delete runtime.validationRules[coord];
    if (dvType === "ANY") {
      delete runtime.validationRules[upper];
    } else {
      runtime.validationRules[upper] = {
        type: dvType,
        operator: dvType === "LIST" || dvType === "CUSTOM" ? undefined : operator,
        formula1,
        formula2: dvType !== "LIST" && dvType !== "CUSTOM" && isTwoBound ? formula2 : undefined,
        ...(sqrefAnchor ? { sqrefAnchor } : {}),
        allowBlank: true,
        errorStyle: "STOP",
        errorMessage
      };
    }
  }
}

export function openDataValidationDialog(
  sheet: EtWorksheetData,
  coords: string[],
  onApplied: () => void
): void {
  const en = isEnglishLocale();
  ensureWorksheetRuntimeObjects(sheet);
  const existing = lookupWorksheetValidationRule(sheet, coords[0]);
  const title = en ? `Data Validation (${coords.length} cells)` : `数据有效性设置 (${coords.length} 个单元格)`;
  const { body, close } = openEtCoreModalShell(title, 440);
  const els = buildDataValidationFormControls(existing);
  syncDataValidationFormVisibility(els);
  els.typeSel.addEventListener("change", () => syncDataValidationFormVisibility(els));
  els.opSel.addEventListener("change", () => syncDataValidationFormVisibility(els));
  const saveValidation = (): void => {
    const dvType = els.typeSel.value as DataValidationType;
    const operator = (els.opSel.value || "BETWEEN") as ValidationOperator;
    const val1 = els.v1Input.value.trim();
    const val2 = operator === "BETWEEN" || operator === "NOT_BETWEEN" ? els.v2Input.value.trim() : "";
    const errMsg = els.msgInput.value.trim();
    applyDataValidationToCoords(sheet, coords, dvType, val1, val2, errMsg, operator);
    close();
    showCommandExecutionToast(en ? "Data validation rules updated" : "数据有效性规则已更新");
    onApplied();
  };
  body.append(els.grid, buildDialogActionsRow(saveValidation, close));
}

export function checkCellDataValidationBeforeCommit(
  sheet: EtWorksheetData,
  coord: string,
  nextValue: string,
  allSheetsMap?: Record<string, Record<string, string>>,
  definedNames?: Readonly<Record<string, string>>
): { allowed: boolean; isWarning?: boolean; message?: string; dropdownOptions?: string[] } {
  const rule: IDataValidationRule | undefined = lookupWorksheetValidationRule(sheet, coord);
  if (!rule || rule.type === "ANY" || nextValue.startsWith("=")) return { allowed: true };
  const cellStyle = sheet.styles?.[coord.toUpperCase()] ?? sheet.styles?.[coord];
  let candidate: string | number;
  if (nextValue.startsWith("'")) {
    candidate = nextValue.slice(1);
  } else if (cellStyle?.numFmt === "text") {
    candidate = nextValue;
  } else {
    const trimmed = nextValue.trim();
    const numVal = trimmed !== "" ? Number(trimmed) : Number.NaN;
    candidate = Number.isFinite(numVal) ? numVal : nextValue;
  }
  const anchorCoord = rule.sqrefAnchor ?? resolveValidationRuleAnchorCoord(sheet, coord);
  const resolvedList = rule.type === "LIST"
    ? resolveListValidationOptions(rule.formula1, sheet, allSheetsMap, definedNames)
    : undefined;
  const resolvedRule = buildResolvedValidationRuleForCell(rule, sheet, coord, nextValue, allSheetsMap, definedNames);
  const customOk = rule.type === "CUSTOM" && nextValue !== ""
    ? evaluateCustomValidationFormula(rule.formula1, anchorCoord, coord, nextValue, sheet, allSheetsMap, definedNames)
    : undefined;
  const dvEngine = new EtDataValidationEngine();
  dvEngine.setRule(coord, resolvedRule);
  const res = dvEngine.validateCell(coord, candidate, resolvedList, customOk);
  if (!res.isValid && (res.errorStyle === "WARNING" || res.errorStyle === "INFORMATION")) {
    return { allowed: true, isWarning: true, message: res.errorMessage, dropdownOptions: resolvedList };
  }
  return {
    allowed: res.isValid,
    message: res.errorMessage,
    dropdownOptions: resolvedList
  };
}

function computeSplitLinesMatrix(lines: string[], mode: string, spec: string): string[][] {
  if (mode === "FIXED_WIDTH") {
    return EtTextToColumnsEngine.splitLines(lines, {
      mode: "FIXED_WIDTH",
      cutOffsets: spec.split(",").map((seg) => Number.parseInt(seg.trim(), 10)).filter((numVal) => !Number.isNaN(numVal))
    });
  }
  return EtTextToColumnsEngine.splitLines(lines, {
    mode: "DELIMITED",
    delimiters: {
      comma: spec.includes(","),
      semicolon: spec.includes(";"),
      space: spec.includes(" "),
      tab: spec.includes("\t"),
      customChar: spec.replace(/[,;\s\t]/g, "") || undefined
    },
    treatConsecutiveAsOne: true
  });
}

function hasProtectedLockedCellInCoords(sheet: EtWorksheetData, coords: readonly string[]): boolean {
  if (!sheet.isProtected) return false;
  return coords.some((coord) => sheet.styles?.[coord.toUpperCase()]?.isLocked !== false && sheet.styles?.[coord]?.isLocked !== false);
}

function buildTextToColumnsWizardHtml(en: boolean): string {
  return `<div style="display:grid;grid-template-columns:110px 1fr;gap:8px;align-items:center;">
    <label>${en ? "Split Mode" : "分列模式"}</label>
    <select id="et-ttc-mode" style="padding:5px 8px;border:1px solid #cbd5e1;border-radius:4px;">
      <option value="DELIMITED">${en ? "Delimited (Comma/Space/Tab/Custom)" : "分隔符号 (逗号/空格/制表符/自定义)"}</option>
      <option value="FIXED_WIDTH">${en ? "Fixed width" : "固定宽度断点"}</option>
    </select>
    <label>${en ? "Delimiters / Breaks" : "分隔符 / 断点"}</label>
    <input id="et-ttc-spec" type="text" value="," placeholder="${en ? "Delimiters e.g. ,;| or offsets e.g. 2,5" : "分隔符如 ,;| 或固定宽度索引如 2,5"}" style="padding:5px 8px;border:1px solid #cbd5e1;border-radius:4px;"/>
  </div>`;
}

export function openAdvancedTextToColumnsWizardDialog(
  sheet: EtWorksheetData,
  rect: EtNormalizedRect,
  onApplied: () => void
): void {
  const en = isEnglishLocale();
  const srcCoords: string[] = [];
  for (let i = rect.minRow; i <= rect.maxRow; i += 1) srcCoords.push(buildCellCoordString(i, rect.minCol));
  if (hasProtectedLockedCellInCoords(sheet, srcCoords)) {
    showCommandExecutionToast(t("et.sheets.protectedCannotModifyToast", { sheetName: sheet.sheetName }));
    return;
  }
  const { body, close } = openEtCoreModalShell(en ? "Convert Text to Columns Wizard" : "文本分列向导 (分隔符 / 固定宽度)", 440);
  body.innerHTML = buildTextToColumnsWizardHtml(en);
  const runWizard = (): void => {
    const mode = body.querySelector<HTMLSelectElement>("#et-ttc-mode")!.value;
    const spec = body.querySelector<HTMLInputElement>("#et-ttc-spec")!.value;
    const matrix = computeSplitLinesMatrix(srcCoords.map((coord) => sheet.cells[coord] ?? ""), mode, spec);
    const dstCoords: string[] = [];
    matrix.forEach((cols, rOff) => cols.forEach((_unusedVal, cOff) => dstCoords.push(buildCellCoordString(rect.minRow + rOff, rect.minCol + cOff))));
    if (hasProtectedLockedCellInCoords(sheet, dstCoords)) {
      close();
      showCommandExecutionToast(t("et.sheets.protectedCannotModifyToast", { sheetName: sheet.sheetName }));
      return;
    }
    matrix.forEach((cols, rOff) => cols.forEach((cellVal, cOff) => { sheet.cells[buildCellCoordString(rect.minRow + rOff, rect.minCol + cOff)] = cellVal; }));
    close();
    showCommandExecutionToast(en ? "Text split across adjacent columns" : "分列向导已将文本拆分至相邻列");
    onApplied();
  };
  body.appendChild(buildDialogActionsRow(runWizard, close, en ? "Finish" : "完成分列"));
}

export function openGoalSeekDialog(
  sheet: EtWorksheetData,
  defaultTargetCoord: string,
  bridge: EtCanvasEngineBridge,
  onSolved: () => void
): void {
  const en = isEnglishLocale();
  const { body, close } = openEtCoreModalShell(en ? "Goal Seek" : "单变量求解 (Goal Seek)", 400);
  const safeTargetCoord = escapeEtDialogHtml(defaultTargetCoord);
  body.innerHTML = `
    <div style="display:grid;grid-template-columns:115px 1fr;gap:8px;align-items:center;">
      <label>${en ? "Set cell:" : "目标单元格 (公式)"}</label>
      <input id="et-gs-target" type="text" value="${safeTargetCoord}" style="padding:5px 8px;border:1px solid var(--ribbon-border);border-radius:4px;"/>
      <label>${en ? "To value:" : "目标值"}</label>
      <input id="et-gs-val" type="number" step="any" value="60000" style="padding:5px 8px;border:1px solid var(--ribbon-border);border-radius:4px;"/>
      <label>${en ? "By changing cell:" : "可变单元格"}</label>
      <input id="et-gs-var" type="text" value="B2" style="padding:5px 8px;border:1px solid var(--ribbon-border);border-radius:4px;"/>
    </div>
  `;
  const runSolve = (): void => {
    const targetCoord = body.querySelector<HTMLInputElement>("#et-gs-target")!.value.trim().toUpperCase();
    const targetVal = Number.parseFloat(body.querySelector<HTMLInputElement>("#et-gs-val")!.value);
    const varCoord = body.querySelector<HTMLInputElement>("#et-gs-var")!.value.trim().toUpperCase();
    const isOk = bridge.runGoalSeek(targetCoord, varCoord, targetVal, sheet);
    close();
    showCommandExecutionToast(
      isOk
        ? (en ? `Goal Seek converged: ${varCoord} = ${sheet.cells[varCoord]}` : `单变量求解收敛：${varCoord} = ${sheet.cells[varCoord]}`)
        : (en ? "Goal Seek could not find a converging solution" : "未找到满足目标值的收敛解")
    );
    onSolved();
  };
  body.appendChild(buildDialogActionsRow(runSolve, close, en ? "Solve" : "开始求解"));
}

export function openNameManagerDialog(state: EtSpreadsheetState, defaultRef: string, onSaved: () => void): void {
  const en = isEnglishLocale();
  state.definedNames = state.definedNames ?? {};
  const { body, close } = openEtCoreModalShell(en ? "Name Manager" : "名称管理器 (Defined Names)", 460);
  const listSummary = Object.entries(state.definedNames)
    .map(([kName, vRef]) => `${kName} = ${vRef}`)
    .join("; ") || (en ? "No defined names" : "暂无已定义名称");
  body.innerHTML = `
    <div style="font-size:11px;color:var(--text-secondary);background:var(--ribbon-bg);padding:6px 8px;border-radius:4px;">${en ? "Defined: " : "已定义："}${escapeEtDialogHtml(listSummary)}</div>
    <div style="display:grid;grid-template-columns:95px 1fr;gap:8px;align-items:center;">
      <label>${en ? "Name" : "名称"}</label>
      <input id="et-nm-key" type="text" value="SalesData" style="padding:5px 8px;border:1px solid var(--ribbon-border);border-radius:4px;"/>
      <label>${en ? "Refers to" : "引用位置"}</label>
      <input id="et-nm-ref" type="text" value="${escapeEtDialogHtml(defaultRef)}" style="padding:5px 8px;border:1px solid var(--ribbon-border);border-radius:4px;"/>
    </div>
  `;
  const confirmName = (): void => {
    const key = body.querySelector<HTMLInputElement>("#et-nm-key")!.value.trim();
    const ref = body.querySelector<HTMLInputElement>("#et-nm-ref")!.value.trim();
    if (/^[A-Za-z_\u4e00-\u9fa5][A-Za-z0-9_.\u4e00-\u9fa5]*$/.test(key) && ref) {
      state.definedNames![key.toUpperCase()] = ref;
      showCommandExecutionToast(en ? `Saved defined name ${key} -> ${ref}` : `已保存名称 ${key} -> ${ref}`);
    }
    close();
    onSaved();
  };
  body.appendChild(buildDialogActionsRow(confirmName, close, en ? "New / Update" : "新建 / 更新"));
}

function buildPrintSetupFormHtml(printArea: string, titleRows: string, zoomPercent: number, printGridlines: boolean): string {
  const en = isEnglishLocale();
  const safeArea = escapeEtDialogHtml(printArea);
  const safeTitleRows = escapeEtDialogHtml(titleRows);
  const safeZoom = Number.isFinite(zoomPercent) ? zoomPercent : 100;
  return `
    <div style="display:grid;grid-template-columns:110px 1fr;gap:8px;align-items:center;">
      <label>${en ? "Orientation" : "纸张方向"}</label>
      <select id="et-pr-orient" style="padding:5px 8px;border:1px solid var(--ribbon-border);border-radius:4px;">
        <option value="portrait">${en ? "Portrait" : "纵向 (Portrait)"}</option><option value="landscape">${en ? "Landscape" : "横向 (Landscape)"}</option>
      </select>
      <label>${en ? "Paper Size" : "纸张大小"}</label>
      <select id="et-pr-size" style="padding:5px 8px;border:1px solid var(--ribbon-border);border-radius:4px;">
        <option value="A4">A4 (210 × 297 mm)</option><option value="A3">A3</option><option value="Letter">Letter</option>
      </select>
      <label>${en ? "Print Area" : "打印区域"}</label>
      <input id="et-pr-area" type="text" value="${safeArea}" style="padding:5px 8px;border:1px solid var(--ribbon-border);border-radius:4px;"/>
      <label>${en ? "Rows to repeat" : "顶端标题行"}</label>
      <input id="et-pr-titles" type="text" value="${safeTitleRows}" style="padding:5px 8px;border:1px solid var(--ribbon-border);border-radius:4px;"/>
      <label>${en ? "Scaling (%)" : "缩放比例 (%)"}</label>
      <input id="et-pr-zoom" type="number" min="10" max="400" value="${safeZoom}" style="padding:5px 8px;border:1px solid var(--ribbon-border);border-radius:4px;"/>
      <label>${en ? "Gridlines" : "网格线打印"}</label>
      <label><input id="et-pr-grid" type="checkbox" ${printGridlines ? "checked" : ""}/> ${en ? "Print cell gridlines" : "打印单元格网格线"}</label>
    </div>
  `;
}

export function openPageAndPrintSetupDialog(sheet: EtWorksheetData, defaultArea: string, onSaved: () => void): void {
  const en = isEnglishLocale();
  const runtime = ensureWorksheetRuntimeObjects(sheet);
  const stdSetup = sheet.printSetup;
  const legacy = runtime.printSettings;
  const curOrient = stdSetup?.orientation ?? legacy?.orientation ?? "portrait";
  const curSize = stdSetup?.pageSize ?? legacy?.pageSize ?? "A4";
  const curArea = stdSetup?.printArea ?? legacy?.printArea ?? defaultArea;
  const curTitles = stdSetup?.printTitleRows ?? legacy?.titleRows ?? "";
  const curScale = stdSetup?.scale ?? legacy?.zoomPercent ?? 100;
  const curGrid = stdSetup?.printGridlines ?? legacy?.printGridlines ?? true;
  const { body, close } = openEtCoreModalShell(en ? "Page & Print Area Setup" : "页面与打印区域设置", 440);
  body.innerHTML = buildPrintSetupFormHtml(curArea, curTitles, curScale, curGrid);
  const orientSel = body.querySelector<HTMLSelectElement>("#et-pr-orient");
  const sizeSel = body.querySelector<HTMLSelectElement>("#et-pr-size");
  if (orientSel) orientSel.value = curOrient;
  if (sizeSel) sizeSel.value = curSize;
  const savePrint = (): void => {
    const orientation = body.querySelector<HTMLSelectElement>("#et-pr-orient")!.value as "portrait" | "landscape";
    const pageSize = body.querySelector<HTMLSelectElement>("#et-pr-size")!.value as "A4" | "A3" | "Letter";
    const rawArea = body.querySelector<HTMLInputElement>("#et-pr-area")!.value.trim();
    const rawTitles = body.querySelector<HTMLInputElement>("#et-pr-titles")!.value.trim();
    const zoomPercent = Math.max(10, Math.min(400, Number.parseInt(body.querySelector<HTMLInputElement>("#et-pr-zoom")!.value, 10) || 100));
    const printGridlines = body.querySelector<HTMLInputElement>("#et-pr-grid")!.checked;
    const setup = ensureSheetPrintSetup(sheet);
    setup.orientation = orientation;
    setup.pageSize = pageSize;
    setup.printArea = rawArea ? (normalizePrintAreaRef(rawArea) ?? rawArea) : undefined;
    setup.printTitleRows = rawTitles ? (normalizePrintTitleRowsInput(rawTitles) ?? rawTitles) : undefined;
    setup.scale = zoomPercent;
    setup.printGridlines = printGridlines;
    runtime.printSettings = { orientation, pageSize, printArea: setup.printArea, titleRows: setup.printTitleRows, zoomPercent, printGridlines };
    close();
    showCommandExecutionToast(en ? `Page setup applied (${pageSize} ${orientation})` : `页面设置已应用 (${pageSize} ${orientation})`);
    onSaved();
  };
  body.appendChild(buildDialogActionsRow(savePrint, close));
}

function buildWorkbookSheetsCellMap(state: EtSpreadsheetState): Record<string, Record<string, string>> {
  const sheetsMap: Record<string, Record<string, string>> = {};
  for (const sheetItem of state.sheets) {
    sheetsMap[sheetItem.sheetName] = sheetItem.cells;
  }
  return sheetsMap;
}

function parsePivotSourceBounds(sourceRange: string): EtNormalizedRect {
  const cleanRange = (sourceRange.includes("!") ? sourceRange.split("!").pop()! : sourceRange)
    .replace(/\$/g, "")
    .trim()
    .toUpperCase();
  const parts = cleanRange.split(":");
  const startPos = parseCellCoordString(parts[0] ?? "A1") ?? { row: 1, col: 0 };
  const endPos = parseCellCoordString(parts[1] ?? parts[0] ?? "D5") ?? { row: 5, col: 3 };
  return {
    minRow: Math.min(startPos.row, endPos.row),
    maxRow: Math.max(startPos.row, endPos.row),
    minCol: Math.min(startPos.col, endPos.col),
    maxCol: Math.max(startPos.col, endPos.col)
  };
}

function coerceEvaluatedPivotCellValue(
  coord: string,
  srcSheet: EtWorksheetData,
  allSheetsMap?: Record<string, Record<string, string>>,
  definedNames?: Record<string, string>
): PivotScalarValue {
  const rawCell = srcSheet.cells[coord] ?? "";
  const cellStyle = srcSheet.styles?.[coord.toUpperCase()] ?? srcSheet.styles?.[coord];
  const disp = evaluateFormulaCellWithAst(coord, srcSheet.cells, false, 0, allSheetsMap, definedNames);
  if (rawCell.startsWith("'") || cellStyle?.numFmt === "text") {
    return disp;
  }
  const trimmed = disp.trim();
  if (trimmed === "") return "";
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed)) {
    const parsedNum = Number(trimmed);
    if (Number.isFinite(parsedNum)) return parsedNum;
  }
  return disp;
}

function extractPivotSourceRecords(
  srcSheet: EtWorksheetData,
  sourceRange: string,
  allSheetsMap?: Record<string, Record<string, string>>,
  definedNames?: Record<string, string>
): { headers: string[]; records: Array<Record<string, PivotScalarValue>> } {
  const en = isEnglishLocale();
  const bounds = parsePivotSourceBounds(sourceRange);
  const headers: string[] = [];
  for (let j = bounds.minCol; j <= bounds.maxCol; j += 1) {
    const hdrCoord = buildCellCoordString(bounds.minRow, j);
    const evalHdr = evaluateFormulaCellWithAst(hdrCoord, srcSheet.cells, false, 0, allSheetsMap, definedNames).trim();
    headers.push(evalHdr || (en ? `Col${j + 1}` : `列${j + 1}`));
  }
  const records: Array<Record<string, PivotScalarValue>> = [];
  for (let i = bounds.minRow + 1; i <= bounds.maxRow; i += 1) {
    const rowObj: Record<string, PivotScalarValue> = {};
    headers.forEach((hdr, colOffset) => {
      const coord = buildCellCoordString(i, bounds.minCol + colOffset);
      rowObj[hdr] = coerceEvaluatedPivotCellValue(coord, srcSheet, allSheetsMap, definedNames);
    });
    records.push(rowObj);
  }
  return { headers, records };
}

function formatPivotOutputScalar(cellVal: number | null, summaryType: PivotSummaryType): string | number {
  if (cellVal !== null) return cellVal;
  return summaryType === "SUM" || summaryType === "COUNT" ? 0 : "";
}

function formatPivotGridMatrixAndTotals(
  result: ReturnType<EtPivotTableEngine["computePivot"]>,
  pivotConfig: IEtRuntimePivotEntry,
  extPivot: IEtExtendedPivotEntry,
  rowFieldName: string,
  valFieldName: string,
  totalLbl: string
): { gridHeaders: string[]; gridRows: (string | number)[][] } {
  const hasCrossCols = Boolean(pivotConfig.colField || (extPivot.colFields && extPivot.colFields.length > 0));
  const hasMultiVals = Boolean(extPivot.valueFields && extPivot.valueFields.length > 1);
  const valCount = extPivot.valueFields?.length || 1;
  const sumAt = (cIdx: number): PivotSummaryType => extPivot.valueFields?.[cIdx % valCount]?.summaryType ?? pivotConfig.summaryType;
  const rowTitle = extPivot.rowFields && extPivot.rowFields.length > 1 ? extPivot.rowFields.join(" / ") : rowFieldName;
  const gridHeaders = hasCrossCols
    ? [rowTitle, ...result.colHeaders.map(String), totalLbl]
    : hasMultiVals ? [rowTitle, ...result.colHeaders.map(String)] : [rowTitle, valFieldName];
  const gridRows: (string | number)[][] = result.rowHeaders.map((rowHdr, rIdx) => {
    const valCells = result.matrix[rIdx]!.map((cellNum, cIdx) => formatPivotOutputScalar(cellNum, sumAt(cIdx)));
    return hasCrossCols
      ? [String(rowHdr), ...valCells, formatPivotOutputScalar(result.rowTotals[rIdx] ?? null, pivotConfig.summaryType)]
      : [String(rowHdr), ...valCells];
  });
  const colTotalCells = result.colTotals.map((colSum, cIdx) => formatPivotOutputScalar(colSum, sumAt(cIdx)));
  const totalRow: (string | number)[] = hasCrossCols
    ? [totalLbl, ...colTotalCells, formatPivotOutputScalar(result.grandTotal, pivotConfig.summaryType)]
    : hasMultiVals ? [totalLbl, ...colTotalCells] : [totalLbl, formatPivotOutputScalar(result.grandTotal, pivotConfig.summaryType)];
  gridRows.push(totalRow);
  return { gridHeaders, gridRows };
}

export function materializePivotTableIntoSheet(
  state: EtSpreadsheetState,
  targetSheet: EtWorksheetData,
  pivotConfig: IEtRuntimePivotEntry,
  anchorCoord = "A1"
): string {
  clearPreviousPivotTargetRange(targetSheet, pivotConfig.targetRange);
  const en = isEnglishLocale();
  if (!pivotConfig.sourceSheetName || pivotConfig.sourceSheetName === "#REF!") {
    return writePivotGridCells(targetSheet, ["#REF!"], [[en ? "Source sheet deleted" : "源工作表已删除"]], anchorCoord);
  }
  const srcSheet = state.sheets.find((sh) => sh.sheetName === pivotConfig.sourceSheetName);
  if (!srcSheet) {
    return writePivotGridCells(targetSheet, ["#REF!"], [[en ? "Source sheet missing" : "源工作表不存在"]], anchorCoord);
  }
  const extPivot = pivotConfig as IEtExtendedPivotEntry;
  const { headers, records } = extractPivotSourceRecords(srcSheet, pivotConfig.sourceRange, buildWorkbookSheetsCellMap(state), state.definedNames);
  const rowFieldName = pivotConfig.rowField || headers[0] || (en ? "Region" : "区域");
  const valFieldName = pivotConfig.valueField || headers[1] || (en ? "Sales" : "销售额");
  const result = new EtPivotTableEngine(new EtPivotCache(records)).computePivot({
    rowField: rowFieldName,
    rowFields: extPivot.rowFields,
    colField: pivotConfig.colField,
    colFields: extPivot.colFields,
    valueField: valFieldName,
    valueFields: extPivot.valueFields,
    summaryType: pivotConfig.summaryType
  });
  const { gridHeaders, gridRows } = formatPivotGridMatrixAndTotals(result, pivotConfig, extPivot, rowFieldName, valFieldName, en ? "Grand Total" : "总计");
  return writePivotGridCells(targetSheet, gridHeaders, gridRows, anchorCoord);
}

function writePivotGridCells(
  targetSheet: EtWorksheetData,
  headers: string[],
  rows: (string | number)[][],
  anchorCoord: string
): string {
  const anchor = parseCellCoordString(anchorCoord) ?? { row: 1, col: 0 };
  headers.forEach((hdr, j) => {
    const coord = buildCellCoordString(anchor.row, anchor.col + j);
    targetSheet.cells[coord] = hdr;
    targetSheet.styles[coord] = { isBold: true, bgColor: "#dcfce7", color: "#166534" };
  });
  rows.forEach((rowCells, i) => {
    rowCells.forEach((val, j) => {
      const coord = buildCellCoordString(anchor.row + 1 + i, anchor.col + j);
      targetSheet.cells[coord] = String(val);
      if (i === rows.length - 1) targetSheet.styles[coord] = { isBold: true, bgColor: "#f0fdf4" };
    });
  });
  const endCoord = buildCellCoordString(anchor.row + rows.length, anchor.col + Math.max(0, headers.length - 1));
  return `${anchorCoord}:${endCoord}`;
}

function buildPivotTaskPaneHtml(): string {
  const en = isEnglishLocale();
  return `
    <div style="display:flex;justify-content:space-between;align-items:center;font-weight:600;border-bottom:1px solid var(--ribbon-border);padding-bottom:6px;">
      <span>📊 ${en ? "PivotTable Fields" : "数据透视表字段"}</span>
      <button type="button" class="shell-action-pill et-pivot-pane-close">✕</button>
    </div>
    <label>${en ? "Row Field" : "行维度字段"}</label>
    <select class="et-pt-row-sel" style="padding:4px 6px;border:1px solid var(--ribbon-border);border-radius:4px;"></select>
    <label>${en ? "Values Field" : "值汇总字段"}</label>
    <select class="et-pt-val-sel" style="padding:4px 6px;border:1px solid var(--ribbon-border);border-radius:4px;"></select>
    <label>${en ? "Summarize Values By" : "聚合计算方式"}</label>
    <select class="et-pt-agg-sel" style="padding:4px 6px;border:1px solid var(--ribbon-border);border-radius:4px;">
      <option value="SUM">${en ? "Sum (SUM)" : "求和 (SUM)"}</option><option value="AVERAGE">${en ? "Average (AVERAGE)" : "平均值 (AVERAGE)"}</option>
      <option value="COUNT">${en ? "Count (COUNT)" : "计数 (COUNT)"}</option><option value="MAX">${en ? "Max (MAX)" : "最大值 (MAX)"}</option><option value="MIN">${en ? "Min (MIN)" : "最小值 (MIN)"}</option>
    </select>
    <button type="button" class="shell-action-pill et-pt-apply-btn" style="background:#16a34a;color:#fff;border:none;padding:6px;cursor:pointer;margin-top:4px;">${en ? "Refresh PivotTable" : "刷新透视聚合"}</button>
  `;
}

function populatePivotSelectSafeOptions(selectEl: HTMLSelectElement, fieldNames: readonly string[]): void {
  selectEl.replaceChildren();
  for (const fieldName of fieldNames) {
    const optEl = document.createElement("option");
    optEl.value = fieldName;
    optEl.textContent = fieldName;
    selectEl.appendChild(optEl);
  }
}

function extractPivotTaskPaneAvailableFields(state: EtSpreadsheetState, pivotEntry: IEtRuntimePivotEntry): string[] {
  if (!pivotEntry.sourceSheetName || pivotEntry.sourceSheetName === "#REF!") return [];
  const srcSheet = state.sheets.find((sh) => sh.sheetName === pivotEntry.sourceSheetName);
  if (!srcSheet) return [];
  const allSheetsMap = buildWorkbookSheetsCellMap(state);
  const bounds = parsePivotSourceBounds(pivotEntry.sourceRange);
  const fields: string[] = [];
  for (let j = bounds.minCol; j <= bounds.maxCol; j += 1) {
    const hdrCoord = buildCellCoordString(bounds.minRow, j);
    const hdrText = evaluateFormulaCellWithAst(hdrCoord, srcSheet.cells, false, 0, allSheetsMap, state.definedNames).trim();
    if (hdrText.length > 0) fields.push(hdrText);
  }
  return fields;
}

export function isPivotTargetRangeProtectedLocked(sheet: EtWorksheetData, targetRange: string): boolean {
  if (!sheet.isProtected) return false;
  const bounds = parsePivotSourceBounds(targetRange || "A1:B2");
  for (let i = bounds.minRow; i <= bounds.maxRow; i += 1) {
    for (let j = bounds.minCol; j <= bounds.maxCol; j += 1) {
      const coord = buildCellCoordString(i, j);
      if (sheet.styles?.[coord]?.isLocked !== false) return true;
    }
  }
  return false;
}

export function renderPivotFieldListTaskPane(
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  pivotEntry: IEtRuntimePivotEntry,
  onRebuilt: () => void,
  onClose: () => void,
  onBeforeMutate?: () => void
): HTMLElement {
  const pane = Object.assign(document.createElement("aside"), { className: "et-pivot-taskpane" });
  const availableFields = extractPivotTaskPaneAvailableFields(state, pivotEntry);
  pane.innerHTML = buildPivotTaskPaneHtml();
  const rowSel = pane.querySelector<HTMLSelectElement>(".et-pt-row-sel")!;
  const valSel = pane.querySelector<HTMLSelectElement>(".et-pt-val-sel")!;
  const aggSel = pane.querySelector<HTMLSelectElement>(".et-pt-agg-sel")!;
  populatePivotSelectSafeOptions(rowSel, availableFields);
  populatePivotSelectSafeOptions(valSel, availableFields);
  rowSel.value = pivotEntry.rowField;
  valSel.value = pivotEntry.valueField;
  aggSel.value = pivotEntry.summaryType;
  pane.querySelector(".et-pivot-pane-close")?.addEventListener("click", onClose);
  pane.querySelector(".et-pt-apply-btn")?.addEventListener("click", () => {
    if (isPivotTargetRangeProtectedLocked(sheet, pivotEntry.targetRange)) {
      showCommandExecutionToast(t("et.sheets.protectedCannotModifyToast", { sheetName: sheet.sheetName }));
      return;
    }
    onBeforeMutate?.();
    pivotEntry.rowField = rowSel.value;
    pivotEntry.valueField = valSel.value;
    pivotEntry.summaryType = aggSel.value as PivotSummaryType;
    pivotEntry.targetRange = materializePivotTableIntoSheet(state, sheet, pivotEntry, pivotEntry.targetRange.split(":")[0] || "A1");
    onRebuilt();
  });
  return pane;
}
