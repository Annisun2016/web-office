import { isEnglishLocale, t } from "../i18n";
import { resolvePublicAssetUrl } from "../utils/publicAssetUrl";
import {
  buildCellCoordString,
  evaluateFormulaCellWithAst,
  parseCellCoordString,
  shiftFormulaReferences
} from "./EtFormulaEvaluator";
import type { EtSpreadsheetState, EtWorksheetData } from "./EtSpreadsheetCanvas";
import {
  formatSheetCellForAutoFilter,
  parseComparableFilterScalar,
  resolveSheetAutoFilterBounds
} from "./EtAutoFilterFormatHelper";

interface CombineFormulaParam {
  name: string;
  paramType: string;
  labelText: string;
  referMode: string;
  options: string[];
}

interface CombineFormulaItem {
  id: string;
  name: string;
  description: string;
  operatorMap: Record<string, string>;
  paramRows: CombineFormulaParam[][];
  subExpressions: Array<{ canDelete: boolean; formulaPart: string }>;
}

interface CombineFormulaBundle {
  count: number;
  formulas: CombineFormulaItem[];
}

export type EtChartKind = "column" | "bar" | "line" | "pie" | "scatter";
export type EtFreezeMode = "none" | "topRow" | "firstCol" | "both";

export interface EtWorksheetChartConfig {
  kind: EtChartKind;
  dataRange?: string;
  rowColSwitched?: boolean;
  showDataLabels?: boolean;
  showLegend?: boolean;
  styleTheme?: string;
  title?: string;
}

const COMBINE_FORMULA_ENDPOINT = resolvePublicAssetUrl("et_combine_formulas.json");
const DIALOG_BACKDROP_ID = "wo-et-combine-formula-modal";
const FILTER_POPUP_ID = "wo-et-autofilter-popup";
const CHART_COLORS = ["#3662ec", "#189e59", "#ec5b2b", "#722ed1", "#0591e2", "#eab308"];
const CHART_THEME_PALETTES: Readonly<Record<string, readonly string[]>> = {
  Default: CHART_COLORS,
  Style1: CHART_COLORS,
  Style2: ["#ea580c", "#dc2626", "#d97706", "#ca8a04", "#e11d48", "#9333ea"],
  Style3: ["#059669", "#10b981", "#0d9488", "#0284c7", "#65a30d", "#14b8a6"],
  Style4: ["#1e293b", "#334155", "#475569", "#0f172a", "#2563eb", "#64748b"],
  Style5: ["#7c3aed", "#db2777", "#2563eb", "#0891b2", "#4f46e5", "#c026d3"]
};
let filterRadioGroupSeq = 0;
const OPERATOR_KEY_BY_SYMBOL: Readonly<Record<string, string>> = {
  "=": "et.combineFormula.operators.eq",
  "<>": "et.combineFormula.operators.ne",
  ">": "et.combineFormula.operators.gt",
  "<": "et.combineFormula.operators.lt",
  ">=": "et.combineFormula.operators.ge",
  "<=": "et.combineFormula.operators.le"
};

let loadedFormulas: CombineFormulaItem[] = [];
let hasFetchedCombineXml = false;

export function ensureCombineFormulasLoaded(onReady?: () => void): void {
  if (hasFetchedCombineXml) {
    onReady?.();
    return;
  }
  hasFetchedCombineXml = true;
  fetch(COMBINE_FORMULA_ENDPOINT)
    .then((resp) => (resp.ok ? (resp.json() as Promise<CombineFormulaBundle>) : null))
    .then((bundle) => {
      if (bundle?.formulas) loadedFormulas = bundle.formulas;
      onReady?.();
    })
    .catch((err: unknown) => {
      console.warn(t("et.combineFormula.loadFailedWarn", { reason: String(err) }));
      onReady?.();
    });
}

function resolveCombineFormulaName(item: CombineFormulaItem): string {
  const dotKey = `et.combineFormula.formulas.f${item.id}`;
  const translated = t(dotKey);
  return translated === dotKey ? item.name : translated;
}

function resolveCombineParamLabel(formulaId: string, param: CombineFormulaParam): string {
  if (!param.labelText || /^[0-9.%+-]+$/.test(param.labelText)) {
    return param.labelText;
  }
  const dotKey = `et.combineFormula.params.f${formulaId}_${param.name}`;
  const translated = t(dotKey);
  return translated === dotKey ? param.labelText : translated;
}

function resolveCombineOperatorLabel(item: CombineFormulaItem, rawOpt: string): string {
  const opSymbol = item.operatorMap[rawOpt] ?? "";
  const opKey = OPERATOR_KEY_BY_SYMBOL[opSymbol];
  return opKey ? t(opKey) : rawOpt;
}

function synthesizeCombineExpression(
  item: CombineFormulaItem,
  valuesByName: Record<string, string>
): string {
  const parts: string[] = [];
  for (const sub of item.subExpressions) {
    let hasMissingOptional = false;
    const text = sub.formulaPart.replace(/\[([a-zA-Z0-9_]+)\]/g, (_matched, keyStr: string) => {
      const rawInput = (valuesByName[keyStr] ?? "").trim();
      if (!rawInput) {
        hasMissingOptional = true;
        return "0";
      }
      if (item.operatorMap[rawInput]) return item.operatorMap[rawInput];
      if (/^[\u4e00-\u9fa5]+$/.test(rawInput) && !rawInput.startsWith('"')) {
        return `"${rawInput}"`;
      }
      return rawInput;
    });
    if (sub.canDelete && hasMissingOptional) continue;
    parts.push(text);
  }
  return parts.join("");
}

function createParamSelectControl(
  item: CombineFormulaItem,
  param: CombineFormulaParam,
  valuesByName: Record<string, string>,
  onInputChanged: () => void
): HTMLSelectElement {
  const selectEl = document.createElement("select");
  selectEl.className = "writer-find-input";
  selectEl.style.width = "108px";
  for (const optText of param.options) {
    const opt = document.createElement("option");
    opt.value = optText;
    opt.textContent = resolveCombineOperatorLabel(item, optText);
    selectEl.appendChild(opt);
  }
  const defaultEqualOpt = param.options.find((optItem) => item.operatorMap[optItem] === "=");
  valuesByName[param.name] = valuesByName[param.name] || defaultEqualOpt || param.options[5] || param.options[0] || "";
  selectEl.value = valuesByName[param.name];
  selectEl.addEventListener("change", () => {
    valuesByName[param.name] = selectEl.value;
    onInputChanged();
  });
  return selectEl;
}

function createParamTextControl(
  formulaId: string,
  param: CombineFormulaParam,
  valuesByName: Record<string, string>,
  onInputChanged: () => void
): HTMLInputElement {
  const inp = document.createElement("input");
  inp.type = "text";
  inp.className = "writer-find-input";
  inp.style.flex = "1";
  const hasPresetText = Boolean(param.labelText && !param.labelText.startsWith("("));
  if (valuesByName[param.name] === undefined) {
    valuesByName[param.name] = hasPresetText ? param.labelText : "";
  }
  const localizedHint = resolveCombineParamLabel(formulaId, param);
  inp.placeholder = localizedHint || t("et.combineFormula.defaultParamPlaceholder");
  inp.value = valuesByName[param.name];
  inp.addEventListener("input", () => {
    valuesByName[param.name] = inp.value;
    onInputChanged();
  });
  return inp;
}

function renderParamEditorRow(
  item: CombineFormulaItem,
  rowParams: CombineFormulaParam[],
  valuesByName: Record<string, string>,
  onInputChanged: () => void
): HTMLElement {
  const rowDiv = document.createElement("div");
  rowDiv.className = "et-cf-param-row";
  for (const param of rowParams) {
    if (param.paramType === "statictext") {
      const lbl = document.createElement("label");
      lbl.className = "et-cf-param-label";
      lbl.textContent = resolveCombineParamLabel(item.id, param);
      rowDiv.appendChild(lbl);
    } else if (param.paramType === "combobox") {
      rowDiv.appendChild(createParamSelectControl(item, param, valuesByName, onInputChanged));
    } else {
      rowDiv.appendChild(createParamTextControl(item.id, param, valuesByName, onInputChanged));
    }
  }
  return rowDiv;
}

function buildCombineWizardRightPane(
  selectedItem: CombineFormulaItem,
  state: EtSpreadsheetState,
  onCommitAndClose: (formulaStr: string) => void
): HTMLElement {
  const rightPane = Object.assign(document.createElement("div"), { className: "et-cf-right-pane" });
  const valuesMap: Record<string, string> = {};
  const sheet = state.sheets[state.activeSheetIndex] ?? state.sheets[0];

  const descTitle = document.createElement("div");
  descTitle.style.cssText = "font-weight:700;font-size:13px;color:var(--text-primary);margin-bottom:8px;";
  descTitle.textContent = t("et.combineFormula.paramSettingsTitle", { name: resolveCombineFormulaName(selectedItem) });
  rightPane.appendChild(descTitle);

  const previewCode = Object.assign(document.createElement("div"), { className: "et-cf-formula-preview" });
  const resultPreview = document.createElement("div");
  resultPreview.style.cssText = "font-size:12px;color:#189e59;font-weight:600;margin-top:6px;";

  const refreshPreview = (): void => {
    const expr = synthesizeCombineExpression(selectedItem, valuesMap);
    previewCode.textContent = expr;
    const tempCells = { ...sheet.cells, __PREVIEW__: expr };
    resultPreview.textContent = t("et.combineFormula.livePreviewResult", {
      result: evaluateFormulaCellWithAst("__PREVIEW__", tempCells)
    });
  };

  for (const paramRow of selectedItem.paramRows) {
    rightPane.appendChild(renderParamEditorRow(selectedItem, paramRow, valuesMap, refreshPreview));
  }
  refreshPreview();

  const insertBtn = Object.assign(document.createElement("button"), {
    type: "button",
    className: "shell-action-pill active",
    textContent: t("et.combineFormula.insertToCoord", { coord: state.selectedCoord })
  });
  insertBtn.style.cssText = "margin-top:12px;align-self:flex-end;padding:6px 16px;";
  insertBtn.addEventListener("click", () => onCommitAndClose(synthesizeCombineExpression(selectedItem, valuesMap)));
  rightPane.append(previewCode, resultPreview, insertBtn);
  return rightPane;
}

function createCombineWizardTopBar(backdrop: HTMLElement): HTMLElement {
  const topBar = document.createElement("div");
  topBar.className = "wo-modal-header";
  topBar.style.cssText =
    "display:flex;justify-content:space-between;align-items:center;padding:10px 16px;background:var(--ribbon-bg);border-bottom:1px solid var(--ribbon-border);";
  const titleStrong = Object.assign(document.createElement("strong"), {
    textContent: t("et.combineFormula.dialogTitle")
  });
  titleStrong.style.cssText = "font-size:13px;color:var(--text-primary);";
  const closeBtn = Object.assign(document.createElement("button"), {
    type: "button",
    className: "shell-action-pill",
    textContent: t("et.common.close")
  });
  closeBtn.addEventListener("click", () => backdrop.remove());
  topBar.append(titleStrong, closeBtn);
  return topBar;
}

function buildCombineFormulaLeftList(
  activeIdx: number,
  onSelectIndex: (nextIdx: number) => void
): HTMLElement {
  const leftList = Object.assign(document.createElement("div"), { className: "et-cf-left-list" });
  loadedFormulas.forEach((fnItem, idx) => {
    const itemBtn = Object.assign(document.createElement("button"), {
      type: "button",
      className: idx === activeIdx ? "et-cf-func-item active" : "et-cf-func-item",
      textContent: resolveCombineFormulaName(fnItem)
    });
    itemBtn.addEventListener("click", () => onSelectIndex(idx));
    leftList.appendChild(itemBtn);
  });
  return leftList;
}

export function openEtCombineFormulaDialog(
  state: EtSpreadsheetState,
  onCommitFormula: (coord: string, formulaStr: string) => void
): void {
  ensureCombineFormulasLoaded(() => {
    document.getElementById(DIALOG_BACKDROP_ID)?.remove();
    if (loadedFormulas.length === 0) return;
    let activeIdx = 0;
    const backdrop = Object.assign(document.createElement("div"), { id: DIALOG_BACKDROP_ID, className: "wo-modal-backdrop" });
    const dialog = Object.assign(document.createElement("div"), { className: "wo-modal-dialog" });
    dialog.style.width = "680px";
    const bodySplit = Object.assign(document.createElement("div"), { className: "et-cf-modal-split" });

    const renderSplit = (): void => {
      bodySplit.innerHTML = "";
      const leftList = buildCombineFormulaLeftList(activeIdx, (nextIdx) => {
        activeIdx = nextIdx;
        renderSplit();
      });
      const rightPane = buildCombineWizardRightPane(loadedFormulas[activeIdx], state, (expr) => {
        backdrop.remove();
        onCommitFormula(state.selectedCoord, expr);
      });
      bodySplit.append(leftList, rightPane);
    };

    renderSplit();
    dialog.append(createCombineWizardTopBar(backdrop), bodySplit);
    backdrop.appendChild(dialog);
    document.body.appendChild(backdrop);
  });
}

export type EtAutoFilterCompareOp =
  | "eq"
  | "neq"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "contains"
  | "notContains"
  | "startsWith"
  | "endsWith";

export interface EtCustomColumnFilterRule {
  op1: EtAutoFilterCompareOp;
  val1: string;
  join?: "and" | "or";
  op2?: EtAutoFilterCompareOp;
  val2?: string;
}

function evalSingleFilterClause(cellText: string, op: EtAutoFilterCompareOp, targetRaw: string): boolean {
  const leftTrim = cellText.trim();
  const rightTrim = targetRaw.trim();
  const lLower = leftTrim.toLowerCase();
  const rLower = rightTrim.toLowerCase();
  if (op === "contains") return lLower.includes(rLower);
  if (op === "notContains") return !lLower.includes(rLower);
  if (op === "startsWith") return lLower.startsWith(rLower);
  if (op === "endsWith") return lLower.endsWith(rLower);
  const lParsed = parseComparableFilterScalar(leftTrim);
  const rParsed = parseComparableFilterScalar(rightTrim);
  const bothComparable = lParsed.kind !== "none" && rParsed.kind !== "none";
  if (op === "eq") return bothComparable ? Math.abs(lParsed.value - rParsed.value) < 1e-12 : lLower === rLower;
  if (op === "neq") return bothComparable ? Math.abs(lParsed.value - rParsed.value) >= 1e-12 : lLower !== rLower;
  if (bothComparable) {
    if (op === "gt") return lParsed.value > rParsed.value;
    if (op === "gte") return lParsed.value >= rParsed.value;
    if (op === "lt") return lParsed.value < rParsed.value;
    return lParsed.value <= rParsed.value;
  }
  if (rParsed.kind !== "none" && rightTrim !== "") return false;
  if (leftTrim === "") return false;
  if (op === "gt") return lLower > rLower;
  if (op === "gte") return lLower >= rLower;
  if (op === "lt") return lLower < rLower;
  return lLower <= rLower;
}

export function matchesEtCustomFilterRule(cellDisp: string, rule?: EtCustomColumnFilterRule): boolean {
  if (!rule || rule.val1.trim() === "") return true;
  const firstOk = evalSingleFilterClause(cellDisp, rule.op1, rule.val1);
  if (!rule.op2 || rule.val2 === undefined || rule.val2.trim() === "") return firstOk;
  const secondOk = evalSingleFilterClause(cellDisp, rule.op2, rule.val2);
  return rule.join === "or" ? firstOk || secondOk : firstOk && secondOk;
}

function createFilterClauseInputs(
  selectedOp: EtAutoFilterCompareOp,
  initialValue: string,
  clauseClass: string
): { opSel: HTMLSelectElement; valInput: HTMLInputElement } {
  const opSel = Object.assign(document.createElement("select"), { className: clauseClass });
  opSel.style.cssText = "height:22px;font-size:11px;border:1px solid var(--ribbon-border);border-radius:3px;";
  const ops: ReadonlyArray<readonly [EtAutoFilterCompareOp, string]> = [
    ["contains", t("et.autoFilter.opContains")],
    ["notContains", isEnglishLocale() ? "Does Not Contain" : "不包含"],
    ["eq", "="],
    ["neq", "<>"],
    ["gt", ">"],
    ["gte", ">="],
    ["lt", "<"],
    ["lte", "<="],
    ["startsWith", t("et.autoFilter.opStartsWith")],
    ["endsWith", t("et.autoFilter.opEndsWith")]
  ];
  for (const [val, label] of ops) {
    opSel.appendChild(Object.assign(document.createElement("option"), { value: val, textContent: label, selected: val === selectedOp }));
  }
  const valInput = Object.assign(document.createElement("input"), {
    type: "text",
    value: initialValue,
    placeholder: t("et.autoFilter.customPlaceholder")
  });
  valInput.style.cssText = "height:22px;font-size:11px;padding:0 5px;border:1px solid var(--ribbon-border);border-radius:3px;";
  return { opSel, valInput };
}

function createFilterJoinRadioRow(initialJoin?: "and" | "or"): {
  joinRow: HTMLElement;
  readJoin: () => "and" | "or";
} {
  filterRadioGroupSeq += 1;
  const groupName = `et_af_join_${filterRadioGroupSeq}`;
  const en = isEnglishLocale();
  const joinRow = document.createElement("div");
  joinRow.style.cssText = "display:flex;align-items:center;gap:12px;font-size:11px;padding:2px 0;color:var(--text-secondary);";
  const andRadio = Object.assign(document.createElement("input"), {
    type: "radio",
    name: groupName,
    value: "and",
    checked: initialJoin !== "or"
  });
  const orRadio = Object.assign(document.createElement("input"), {
    type: "radio",
    name: groupName,
    value: "or",
    checked: initialJoin === "or"
  });
  const andLbl = document.createElement("label");
  andLbl.style.cssText = "display:inline-flex;align-items:center;gap:3px;cursor:pointer;";
  andLbl.append(andRadio, document.createTextNode(en ? "And" : "与"));
  const orLbl = document.createElement("label");
  orLbl.style.cssText = "display:inline-flex;align-items:center;gap:3px;cursor:pointer;";
  orLbl.append(orRadio, document.createTextNode(en ? "Or" : "或"));
  joinRow.append(andLbl, orLbl);
  return { joinRow, readJoin: () => (orRadio.checked ? "or" : "and") };
}

export function buildCustomFilterConditionBox(initialRule?: EtCustomColumnFilterRule): {
  boxEl: HTMLElement;
  readCustomRule: () => EtCustomColumnFilterRule | undefined;
} {
  const boxEl = document.createElement("div");
  boxEl.style.cssText = "margin-bottom:6px;padding-bottom:6px;border-bottom:1px solid var(--ribbon-border);display:flex;flex-direction:column;gap:4px;";
  const clause1 = createFilterClauseInputs(initialRule?.op1 ?? "contains", initialRule?.val1 ?? "", "et-af-op-1");
  const joinCtrl = createFilterJoinRadioRow(initialRule?.join);
  const clause2 = createFilterClauseInputs(initialRule?.op2 ?? "contains", initialRule?.val2 ?? "", "et-af-op-2");
  boxEl.append(clause1.opSel, clause1.valInput, joinCtrl.joinRow, clause2.opSel, clause2.valInput);
  return {
    boxEl,
    readCustomRule: () => {
      const valFirst = clause1.valInput.value.trim();
      const valSecond = clause2.valInput.value.trim();
      if (!valFirst && !valSecond) return undefined;
      if (!valFirst) return { op1: clause2.opSel.value as EtAutoFilterCompareOp, val1: valSecond };
      if (!valSecond) return { op1: clause1.opSel.value as EtAutoFilterCompareOp, val1: valFirst };
      return {
        op1: clause1.opSel.value as EtAutoFilterCompareOp,
        val1: valFirst,
        join: joinCtrl.readJoin(),
        op2: clause2.opSel.value as EtAutoFilterCompareOp,
        val2: valSecond
      };
    }
  };
}

function createAutoFilterFooterBar(
  popup: HTMLElement,
  draftHidden: Set<string>,
  readCustom: () => EtCustomColumnFilterRule | undefined,
  onApplyFilter: (nextHidden: Set<string>, nextCustom?: EtCustomColumnFilterRule) => void
): HTMLElement {
  const btnBar = document.createElement("div");
  btnBar.style.cssText = "display:flex;justify-content:space-between;margin-top:8px;padding-top:6px;border-top:1px solid var(--ribbon-border);";
  const clearBtn = Object.assign(document.createElement("button"), {
    type: "button",
    className: "shell-action-pill",
    textContent: t("et.autoFilter.showAll")
  });
  clearBtn.addEventListener("click", () => {
    popup.remove();
    onApplyFilter(new Set(), undefined);
  });
  const okBtn = Object.assign(document.createElement("button"), {
    type: "button",
    className: "shell-action-pill active",
    textContent: t("et.common.ok")
  });
  okBtn.addEventListener("click", () => {
    popup.remove();
    onApplyFilter(draftHidden, readCustom());
  });
  btnBar.append(clearBtn, okBtn);
  return btnBar;
}

export function openColumnAutoFilterPopup(
  anchorEl: HTMLElement,
  sheet: EtWorksheetData,
  colIndex: number,
  maxRows: number,
  hiddenValues: Set<string>,
  onApplyFilter: (nextHidden: Set<string>, nextCustom?: EtCustomColumnFilterRule) => void,
  allSheetsMap?: Record<string, Record<string, string>>,
  initialCustomRule?: EtCustomColumnFilterRule
): void {
  document.getElementById(FILTER_POPUP_ID)?.remove();
  const rect = anchorEl.getBoundingClientRect();
  const popup = Object.assign(document.createElement("div"), { id: FILTER_POPUP_ID, className: "wo-popup-menu" });
  popup.style.cssText = `top:${rect.bottom + 4}px;left:${Math.min(rect.left, window.innerWidth - 240)}px;width:220px;padding:8px;`;

  const afBounds = resolveSheetAutoFilterBounds(sheet, maxRows);
  const uniqueVals = new Set<string>();
  for (let i = afBounds.dataStartRow; i <= afBounds.dataEndRow; i += 1) {
    const disp = formatSheetCellForAutoFilter(buildCellCoordString(i, colIndex), sheet, allSheetsMap);
    uniqueVals.add(disp);
  }

  const draftHidden = new Set(hiddenValues);
  const titleEl = Object.assign(document.createElement("div"), { textContent: t("et.autoFilter.popupTitle") });
  titleEl.style.cssText = "font-size:11px;font-weight:700;margin-bottom:6px;color:var(--text-primary);";
  const customCtrl = buildCustomFilterConditionBox(initialCustomRule);
  popup.append(titleEl, customCtrl.boxEl);

  for (const valStr of uniqueVals) {
    const rowLbl = document.createElement("label");
    rowLbl.style.cssText = "display:flex;align-items:center;gap:6px;font-size:12px;padding:3px 4px;cursor:pointer;color:var(--text-primary);";
    const chk = Object.assign(document.createElement("input"), { type: "checkbox", checked: !draftHidden.has(valStr) });
    chk.addEventListener("change", () => {
      if (chk.checked) draftHidden.delete(valStr);
      else draftHidden.add(valStr);
    });
    const displayLabel = valStr === "" ? `(${t("et.dialogs.blankLabel")})` : valStr;
    rowLbl.append(chk, document.createTextNode(displayLabel));
    popup.appendChild(rowLbl);
  }

  popup.appendChild(createAutoFilterFooterBar(popup, draftHidden, customCtrl.readCustomRule, onApplyFilter));
  document.body.appendChild(popup);
}

export function applySeriesFillDown(
  sheet: EtWorksheetData,
  startRow: number,
  colIndex: number,
  endRow: number
): void {
  const srcCoord = buildCellCoordString(startRow, colIndex);
  const srcRaw = sheet.cells[srcCoord] ?? "";
  for (let rowIdx = startRow + 1; rowIdx <= endRow; rowIdx += 1) {
    const step = rowIdx - startRow;
    const dstCoord = buildCellCoordString(rowIdx, colIndex);
    if (srcRaw.startsWith("=")) {
      sheet.cells[dstCoord] = shiftFormulaReferences(srcRaw, step, 0);
    } else if (/^-?\d+(\.\d+)?$/.test(srcRaw.trim())) {
      sheet.cells[dstCoord] = String(Number.parseFloat(srcRaw) + step);
    } else {
      const suffixMatch = srcRaw.match(/^(.*?)(\d+)$/);
      sheet.cells[dstCoord] = suffixMatch
        ? `${suffixMatch[1]}${Number.parseInt(suffixMatch[2], 10) + step}`
        : srcRaw;
    }
  }
}

interface IChartPointItem {
  label: string;
  value: number;
  xValue: number;
  seriesName?: string;
}

function resolveChartPalette(styleTheme?: string): readonly string[] {
  if (!styleTheme) return CHART_COLORS;
  if (CHART_THEME_PALETTES[styleTheme]) return CHART_THEME_PALETTES[styleTheme];
  const keys = Object.keys(CHART_THEME_PALETTES);
  let hash = 0;
  for (let i = 0; i < styleTheme.length; i += 1) hash = (hash * 31 + styleTheme.charCodeAt(i)) >>> 0;
  return CHART_THEME_PALETTES[keys[hash % keys.length]];
}

function parseChartDataBounds(dataRange?: string): { minRow: number; maxRow: number; minCol: number; maxCol: number } {
  if (dataRange) {
    const clean = (dataRange.includes("!") ? dataRange.split("!").pop()! : dataRange).replace(/\$/g, "").toUpperCase();
    const parts = clean.split(":");
    const p1 = parseCellCoordString(parts[0] ?? "");
    const p2 = parseCellCoordString(parts[1] ?? parts[0] ?? "");
    if (p1 && p2) {
      return {
        minRow: Math.min(p1.row, p2.row),
        maxRow: Math.max(p1.row, p2.row),
        minCol: Math.min(p1.col, p2.col),
        maxCol: Math.max(p1.col, p2.col)
      };
    }
  }
  return { minRow: 1, maxRow: 10, minCol: 0, maxCol: 3 };
}

function escapeXml(rawVal: string): string {
  return String(rawVal)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function resolveChartSourceWorksheet(
  ownerSheet: EtWorksheetData,
  dataRange: string | undefined,
  allSheets?: readonly EtWorksheetData[]
): EtWorksheetData {
  if (!dataRange || !dataRange.includes("!") || !allSheets || allSheets.length === 0) return ownerSheet;
  const rawHead = dataRange.slice(0, dataRange.lastIndexOf("!")).trim().replace(/^=+/, "").replace(/^'|'$/g, "").replace(/''/g, "'");
  return allSheets.find((sh) => sh.sheetName.toLowerCase() === rawHead.toLowerCase()) ?? ownerSheet;
}

function collectSwitchedChartSeries(
  srcSheet: EtWorksheetData,
  bounds: { minRow: number; maxRow: number; minCol: number; maxCol: number },
  evalCell: (coord: string) => string
): IChartPointItem[] {
  const series: IChartPointItem[] = [];
  for (let rowIdx = Math.min(bounds.maxRow, bounds.minRow + 1); rowIdx <= bounds.maxRow; rowIdx += 1) {
    if (srcSheet.filterHiddenRows?.[rowIdx] || srcSheet.hiddenRows?.[rowIdx]) continue;
    const sName = evalCell(buildCellCoordString(rowIdx, bounds.minCol)).trim();
    for (let colIdx = bounds.minCol + 1; colIdx <= bounds.maxCol; colIdx += 1) {
      const lbl = evalCell(buildCellCoordString(bounds.minRow, colIdx)).trim() || buildCellCoordString(bounds.minRow, colIdx);
      const rawNum = Number.parseFloat(evalCell(buildCellCoordString(rowIdx, colIdx)));
      if (Number.isFinite(rawNum)) {
        series.push({ label: sName && bounds.maxRow > bounds.minRow + 1 ? `${lbl}-${sName}` : lbl, value: rawNum, xValue: series.length + 1, seriesName: sName || undefined });
      }
    }
  }
  return series;
}

export function extractChartSeriesFromSheet(
  sheet: EtWorksheetData,
  allSheets?: readonly EtWorksheetData[],
  definedNames?: Readonly<Record<string, string>>
): IChartPointItem[] {
  const cfg = sheet.chartConfig;
  const srcSheet = resolveChartSourceWorksheet(sheet, cfg?.dataRange, allSheets);
  const allMap = allSheets ? Object.fromEntries(allSheets.map((sh) => [sh.sheetName, sh.cells])) : undefined;
  const evalCell = (coord: string): string => evaluateFormulaCellWithAst(coord, srcSheet.cells, false, 0, allMap, definedNames);
  const bounds = parseChartDataBounds(cfg?.dataRange);
  if (cfg?.rowColSwitched) {
    const switched = collectSwitchedChartSeries(srcSheet, bounds, evalCell);
    if (switched.length > 0) return switched;
  }
  const series: IChartPointItem[] = [];
  const hasHeader = bounds.maxRow > bounds.minRow;
  const startRow = hasHeader ? bounds.minRow + 1 : bounds.minRow;
  const endValCol = Math.max(bounds.minCol + 1, bounds.maxCol);
  const isMultiColSeries = bounds.maxCol > bounds.minCol + 1;
  for (let rowIdx = startRow; rowIdx <= bounds.maxRow; rowIdx += 1) {
    if (srcSheet.filterHiddenRows?.[rowIdx] || srcSheet.hiddenRows?.[rowIdx]) continue;
    const lbl = evalCell(buildCellCoordString(rowIdx, bounds.minCol)).trim();
    const isSummaryRow = lbl.includes("合计") || lbl.includes("总计") || lbl.includes("平均") || /total|average/i.test(lbl);
    if (!lbl || isSummaryRow) continue;
    for (let valCol = Math.min(bounds.maxCol, bounds.minCol + 1); valCol <= Math.min(bounds.maxCol, endValCol); valCol += 1) {
      const rawNum = Number.parseFloat(evalCell(buildCellCoordString(rowIdx, valCol)));
      if (!Number.isFinite(rawNum)) continue;
      const colHdr = hasHeader ? evalCell(buildCellCoordString(bounds.minRow, valCol)).trim() : "";
      const itemLabel = isMultiColSeries && colHdr ? `${lbl} (${colHdr})` : lbl;
      const parsedX = Number.parseFloat(lbl);
      series.push({ label: itemLabel, value: rawNum, xValue: Number.isFinite(parsedX) ? parsedX : series.length + 1, seriesName: colHdr || undefined });
    }
  }
  return series.length > 0 ? series : [{ label: "A2", value: 100, xValue: 1 }];
}

function buildPieChartSvgMarkup(items: IChartPointItem[], palette: readonly string[], showLabels: boolean, theme: string): string {
  const weights = items.map((item) => Math.abs(item.value));
  const totalSum = weights.reduce((acc, cur) => acc + cur, 0);
  let accDeg = 0;
  const slices = items.map((item, idx) => {
    const weight = weights[idx];
    const colorHex = escapeXml(palette[idx % palette.length]);
    const ratio = totalSum > 0 ? weight / totalSum : (idx === 0 ? 1 : 0);
    const pct = Math.round(ratio * 100);
    const valTag = showLabels ? ` [${escapeXml(String(item.value))}]` : "";
    const lblCls = showLabels ? ' class="et-chart-data-label"' : "";
    const textNode = `<text${lblCls} x="172" y="${28 + idx * 22}" font-size="11" fill="${colorHex}">● ${escapeXml(item.label.slice(0, 8))} (${pct}%)${valTag}</text>`;
    if (ratio >= 0.999999) {
      return `<circle cx="90" cy="76" r="56" fill="${colorHex}"/>${textNode}`;
    }
    if (ratio <= 0) return textNode;
    const sweep = ratio * 360;
    const rad1 = ((accDeg - 90) * Math.PI) / 180;
    const rad2 = ((accDeg + sweep - 90) * Math.PI) / 180;
    accDeg += sweep;
    const [xPos1, yPos1] = [90 + 56 * Math.cos(rad1), 76 + 56 * Math.sin(rad1)];
    const [xPos2, yPos2] = [90 + 56 * Math.cos(rad2), 76 + 56 * Math.sin(rad2)];
    return `<path d="M90,76 L${xPos1.toFixed(1)},${yPos1.toFixed(1)} A56,56 0 ${sweep > 180 ? 1 : 0},1 ${xPos2.toFixed(1)},${yPos2.toFixed(1)} Z" fill="${colorHex}"/>${textNode}`;
  });
  return `<svg width="320" height="154" viewBox="0 0 320 154" data-chart-kind="pie" data-style-theme="${escapeXml(theme)}">${slices.join("")}</svg>`;
}

function buildLineChartSvgMarkup(items: IChartPointItem[], palette: readonly string[], showLabels: boolean, theme: string): string {
  const minVal = Math.min(0, ...items.map((item) => item.value));
  const maxVal = Math.max(0, ...items.map((item) => item.value));
  const span = Math.max(1, maxVal - minVal);
  const zeroY = 128 - ((0 - minVal) / span) * 96;
  const strokeHex = escapeXml(palette[0]);
  const zeroLine = `<line class="et-chart-zero-axis" x1="28" y1="${zeroY.toFixed(1)}" x2="296" y2="${zeroY.toFixed(1)}" stroke="#cbd5e1" stroke-width="1"/>`;
  const pts = items
    .map((item, idx) => `${(36 + (idx * 250) / Math.max(1, items.length - 1)).toFixed(1)},${(128 - ((item.value - minVal) / span) * 96).toFixed(1)}`)
    .join(" ");
  const dots = items.map((item, idx) => {
    const xCoord = 36 + (idx * 250) / Math.max(1, items.length - 1);
    const yCoord = 128 - ((item.value - minVal) / span) * 96;
    const lblMarkup = showLabels ? `<text class="et-chart-data-label" x="${xCoord.toFixed(1)}" y="${(yCoord - 7).toFixed(1)}" font-size="9" text-anchor="middle" fill="#1e293b">${escapeXml(String(item.value))}</text>` : "";
    return `<circle cx="${xCoord.toFixed(1)}" cy="${yCoord.toFixed(1)}" r="4" fill="${strokeHex}"/>${lblMarkup}<text x="${xCoord.toFixed(1)}" y="146" font-size="10" text-anchor="middle" fill="#475569">${escapeXml(item.label.slice(0, 7))}</text>`;
  }).join("");
  return `<svg width="320" height="154" viewBox="0 0 320 154" data-chart-kind="line" data-style-theme="${escapeXml(theme)}">${zeroLine}<polyline fill="none" stroke="${strokeHex}" stroke-width="2.5" points="${pts}"/>${dots}</svg>`;
}

function buildHorizontalBarChartSvgMarkup(items: IChartPointItem[], palette: readonly string[], showLabels: boolean, theme: string): string {
  const minVal = Math.min(0, ...items.map((item) => item.value));
  const maxVal = Math.max(0, ...items.map((item) => item.value));
  const span = Math.max(1, maxVal - minVal);
  const zeroX = 74 + ((0 - minVal) / span) * 196;
  const zeroLine = `<line class="et-chart-zero-axis" x1="${zeroX.toFixed(1)}" y1="10" x2="${zeroX.toFixed(1)}" y2="144" stroke="#94a3b8" stroke-width="1"/>`;
  const barHeight = Math.min(20, Math.max(10, Math.floor(118 / items.length) - 4));
  const rows = items.map((item, idx) => {
    const valX = 74 + ((item.value - minVal) / span) * 196;
    const barLen = item.value === 0 ? 2 : Math.max(4, Math.round(Math.abs(valX - zeroX)));
    const rectX = item.value >= 0 ? zeroX : zeroX - barLen;
    const yCoord = 14 + idx * (barHeight + 8);
    const colorHex = escapeXml(palette[idx % palette.length]);
    const lblX = item.value >= 0 ? rectX + barLen + 4 : Math.max(74, rectX - 4);
    const lblAnchor = item.value >= 0 ? "start" : "end";
    const dataLbl = showLabels
      ? `<text class="et-chart-data-label" x="${lblX.toFixed(1)}" y="${yCoord + barHeight - 3}" font-size="9" text-anchor="${lblAnchor}" fill="#334155">${escapeXml(String(item.value))}</text>`
      : "";
    return `<text x="68" y="${yCoord + barHeight - 3}" font-size="10" text-anchor="end" fill="#475569">${escapeXml(item.label.slice(0, 7))}</text><rect class="et-chart-bar-horiz" x="${rectX.toFixed(1)}" y="${yCoord}" width="${barLen}" height="${barHeight}" rx="3" fill="${colorHex}"/>${dataLbl}`;
  });
  return `<svg width="320" height="154" viewBox="0 0 320 154" data-chart-kind="bar" data-style-theme="${escapeXml(theme)}">${zeroLine}${rows.join("")}</svg>`;
}

function buildScatterChartSvgMarkup(items: IChartPointItem[], palette: readonly string[], showLabels: boolean, theme: string): string {
  const minX = Math.min(...items.map((it) => it.xValue));
  const maxX = Math.max(minX + 1, ...items.map((it) => it.xValue));
  const minY = Math.min(0, ...items.map((it) => it.value));
  const maxY = Math.max(0, ...items.map((it) => it.value));
  const spanY = Math.max(1, maxY - minY);
  const zeroY = 128 - ((0 - minY) / spanY) * 96;
  const zeroX = minX <= 0 && maxX >= 0 ? 48 + ((0 - minX) / (maxX - minX)) * 232 : 34;
  const axes = `<line class="et-chart-zero-axis" x1="34" y1="${zeroY.toFixed(1)}" x2="300" y2="${zeroY.toFixed(1)}" stroke="#94a3b8" stroke-width="1"/><line x1="${zeroX.toFixed(1)}" y1="18" x2="${zeroX.toFixed(1)}" y2="132" stroke="#94a3b8" stroke-width="1"/>`;
  const circles = items.map((item, idx) => {
    const cx = items.length === 1 ? 160 : 48 + ((item.xValue - minX) / (maxX - minX)) * 232;
    const cy = 128 - ((item.value - minY) / spanY) * 96;
    const colorHex = escapeXml(palette[idx % palette.length]);
    const dataLbl = showLabels
      ? `<text class="et-chart-data-label" x="${cx.toFixed(1)}" y="${(cy - 7).toFixed(1)}" font-size="9" text-anchor="middle" fill="#334155">${escapeXml(String(item.value))}</text>`
      : "";
    return `<circle class="et-chart-scatter-pt" cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="4.5" fill="${colorHex}"/>${dataLbl}`;
  });
  return `<svg width="320" height="154" viewBox="0 0 320 154" data-chart-kind="scatter" data-style-theme="${escapeXml(theme)}">${axes}${circles.join("")}</svg>`;
}

function buildColumnChartSvgMarkup(items: IChartPointItem[], palette: readonly string[], showLabels: boolean, theme: string): string {
  const minVal = Math.min(0, ...items.map((item) => item.value));
  const maxVal = Math.max(0, ...items.map((item) => item.value));
  const span = Math.max(1, maxVal - minVal);
  const zeroY = 126 - ((0 - minVal) / span) * 96;
  const zeroLine = `<line class="et-chart-zero-axis" x1="18" y1="${zeroY.toFixed(1)}" x2="306" y2="${zeroY.toFixed(1)}" stroke="#94a3b8" stroke-width="1"/>`;
  const barWidth = Math.min(44, Math.floor(240 / items.length));
  const bars = items.map((item, idx) => {
    const valY = 126 - ((item.value - minVal) / span) * 96;
    const barHeight = item.value === 0 ? 2 : Math.max(4, Math.round(Math.abs(zeroY - valY)));
    const xCoord = 24 + idx * (barWidth + 20);
    const yCoord = item.value >= 0 ? zeroY - barHeight : zeroY;
    const colorHex = escapeXml(palette[idx % palette.length]);
    const lblY = item.value >= 0 ? yCoord - 4 : Math.min(134, yCoord + barHeight + 9);
    const valMarkup = showLabels ? `<text class="et-chart-data-label" x="${xCoord + barWidth / 2}" y="${lblY.toFixed(1)}" font-size="9" text-anchor="middle" fill="#334155">${escapeXml(String(item.value))}</text>` : "";
    return `<rect x="${xCoord}" y="${yCoord.toFixed(1)}" width="${barWidth}" height="${barHeight}" rx="3" fill="${colorHex}"/>${valMarkup}<text x="${xCoord + barWidth / 2}" y="144" font-size="10" text-anchor="middle" fill="#475569">${escapeXml(item.label.slice(0, 7))}</text>`;
  });
  return `<svg width="320" height="154" viewBox="0 0 320 154" data-chart-kind="column" data-style-theme="${escapeXml(theme)}">${zeroLine}${bars.join("")}</svg>`;
}

function buildSvgMarkupForChart(
  items: IChartPointItem[],
  chartKind: EtChartKind,
  cfg?: EtWorksheetChartConfig
): string {
  const palette = resolveChartPalette(cfg?.styleTheme);
  const theme = cfg?.styleTheme ?? "Default";
  const showLabels = cfg?.showDataLabels ?? false;
  if (chartKind === "pie") return buildPieChartSvgMarkup(items, palette, showLabels, theme);
  if (chartKind === "line") return buildLineChartSvgMarkup(items, palette, showLabels, theme);
  if (chartKind === "bar") return buildHorizontalBarChartSvgMarkup(items, palette, showLabels, theme);
  if (chartKind === "scatter") return buildScatterChartSvgMarkup(items, palette, showLabels, theme);
  return buildColumnChartSvgMarkup(items, palette, cfg?.showDataLabels ?? true, theme);
}

export function buildDynamicEtChartCard(
  sheet: EtWorksheetData,
  chartKind: EtChartKind,
  onFocusChartContext: () => void,
  onCloseChart: () => void,
  allSheets?: readonly EtWorksheetData[],
  definedNames?: Readonly<Record<string, string>>
): HTMLElement {
  const card = Object.assign(document.createElement("div"), { className: "et-floating-chart-card" });
  const cfg = sheet.chartConfig;
  const effectiveKind = cfg?.kind ?? chartKind;
  const items = extractChartSeriesFromSheet(sheet, allSheets, definedNames);
  const header = document.createElement("div");
  header.style.cssText = "display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;cursor:move;";
  const titleStrong = Object.assign(document.createElement("strong"), {
    textContent: cfg?.title || t("et.chart.cardTitle", { sheetName: sheet.sheetName, kind: effectiveKind.toUpperCase() })
  });
  titleStrong.style.cssText = "font-size:12px;color:#0591e2;";
  const closeBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: "✕" });
  closeBtn.addEventListener("click", (ev) => { ev.stopPropagation(); onCloseChart(); });
  header.append(titleStrong, closeBtn);

  const svgHost = document.createElement("div");
  svgHost.innerHTML = buildSvgMarkupForChart(items, effectiveKind, cfg);
  card.append(header, svgHost);
  if (cfg?.showLegend) {
    const palette = resolveChartPalette(cfg.styleTheme);
    const legendEl = Object.assign(document.createElement("div"), { className: "et-chart-legend" });
    legendEl.style.cssText = "display:flex;flex-wrap:wrap;gap:8px;font-size:10px;margin-top:4px;color:#475569;";
    legendEl.innerHTML = items.map((it, idx) => `<span style="color:${escapeXml(palette[idx % palette.length])};">■ ${escapeXml(it.label.slice(0, 8))}</span>`).join("");
    card.appendChild(legendEl);
  }
  card.addEventListener("mousedown", () => onFocusChartContext());
  return card;
}

export function parseCoordOrNull(coord: string): { row: number; col: number } | null {
  return parseCellCoordString(coord);
}
