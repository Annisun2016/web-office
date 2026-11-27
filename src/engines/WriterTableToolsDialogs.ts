/**
 * 表格工具扩展引擎与对话框：「表格属性」（四页签）、「插入单元格」、「公式」、选择/拆分/分布与绘制表格模式。
 * 控件对象名与译文依据见 docs/writer-provenance.json 的 TableProperties、InsertCells_TableTool 条目。
 */

import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { openWriterFormDialog } from "../components/WriterFormDialog";
import { isEnglishLocale, t } from "../i18n";
import { buildLogicalTableGridMap, type LogicalCellBox } from "./WriterObjectAndTableEngine";
import { selectNodeAndSaveRange } from "./WriterSelectionEngine";
import { applySelectMenuCommand } from "./WriterSelectionPane";

export type TablePropTab = "table" | "row" | "column" | "cell";

type InsertCellsMode = "shiftRight" | "shiftDown" | "entireRow" | "entireCol";

function collectRangeNumbers(
  matrix: readonly (readonly string[])[],
  rowIdx: number,
  colIdx: number,
  dir: "above" | "below" | "left" | "right"
): number[] {
  const rawCells: string[] = [];
  if (dir === "above") {
    for (let i = 0; i < rowIdx; i += 1) rawCells.push(matrix[i]?.[colIdx] ?? "");
  } else if (dir === "below") {
    for (let i = rowIdx + 1; i < matrix.length; i += 1) rawCells.push(matrix[i]?.[colIdx] ?? "");
  } else if (dir === "left") {
    for (let j = 0; j < colIdx; j += 1) rawCells.push(matrix[rowIdx]?.[j] ?? "");
  } else {
    const row = matrix[rowIdx] ?? [];
    for (let j = colIdx + 1; j < row.length; j += 1) rawCells.push(row[j] ?? "");
  }
  const nums: number[] = [];
  for (const txt of rawCells) {
    const cleaned = txt.replace(/[,¥$%\s]/g, "");
    if (!cleaned) continue;
    const val = Number.parseFloat(cleaned);
    if (Number.isFinite(val)) nums.push(val);
  }
  return nums;
}

function formatFormulaNumber(val: number, numberFormat: string): string {
  if (!Number.isFinite(val)) return "0";
  if (numberFormat === "0.00") return val.toFixed(2);
  if (numberFormat === "0%") return `${Math.round(val * 100)}%`;
  if (numberFormat === "#,##0.00") {
    return val.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  return Number.isInteger(val) ? String(val) : String(Math.round(val * 100) / 100);
}

function parseTableCoordRef(refText: string): { row: number; col: number } | null {
  const mCoord = refText.trim().toUpperCase().match(/^([A-Z]+)(\d+)$/);
  if (!mCoord) return null;
  let colIdx = 0;
  for (const ch of mCoord[1]) colIdx = colIdx * 26 + (ch.charCodeAt(0) - 64);
  const rowIdx = Number.parseInt(mCoord[2], 10) - 1;
  return rowIdx >= 0 && colIdx >= 1 ? { row: rowIdx, col: colIdx - 1 } : null;
}

function collectCoordOrDirectionNumbers(
  argSpec: string,
  matrix: readonly (readonly string[])[],
  rowIdx: number,
  colIdx: number
): number[] {
  const upper = argSpec.trim().toUpperCase();
  if (upper === "ABOVE" || upper === "BELOW" || upper === "LEFT" || upper === "RIGHT") {
    return collectRangeNumbers(matrix, rowIdx, colIdx, upper.toLowerCase() as "above" | "below" | "left" | "right");
  }
  const rawTexts: string[] = [];
  for (const part of upper.split(",")) {
    const token = part.trim();
    if (token.includes(":")) {
      const [startRef, endRef] = token.split(":");
      const p1 = parseTableCoordRef(startRef ?? "");
      const p2 = parseTableCoordRef(endRef ?? "");
      if (!p1 || !p2) continue;
      for (let i = Math.min(p1.row, p2.row); i <= Math.max(p1.row, p2.row); i += 1) {
        for (let j = Math.min(p1.col, p2.col); j <= Math.max(p1.col, p2.col); j += 1) {
          rawTexts.push(matrix[i]?.[j] ?? "");
        }
      }
    } else {
      const singlePos = parseTableCoordRef(token);
      if (singlePos) rawTexts.push(matrix[singlePos.row]?.[singlePos.col] ?? "");
      else rawTexts.push(token);
    }
  }
  return rawTexts
    .map((txt) => Number.parseFloat(txt.replace(/[,¥$%\s]/g, "")))
    .filter((val) => Number.isFinite(val));
}

/** 纯函数：计算表格单元格公式（支持 ABOVE/BELOW/LEFT/RIGHT、A1:C3 区间引用及单元格四则表达式）。 */
export function evaluateTableFormula(
  formulaInput: string,
  matrix: readonly (readonly string[])[],
  rowIdx: number,
  colIdx: number,
  numberFormat = ""
): string {
  const expr = formulaInput.trim().replace(/^=/, "").trim();
  const fnMatch = expr.match(/^(SUM|AVERAGE|COUNT|MAX|MIN|PRODUCT)\s*\(([^)]+)\)$/i);
  if (fnMatch) {
    const fnName = fnMatch[1].toUpperCase();
    const nums = collectCoordOrDirectionNumbers(fnMatch[2], matrix, rowIdx, colIdx);
    if (fnName === "COUNT") return formatFormulaNumber(nums.length, numberFormat);
    if (nums.length === 0) return formatFormulaNumber(0, numberFormat);
    const sum = nums.reduce((acc, cur) => acc + cur, 0);
    const out =
      fnName === "AVERAGE" ? sum / nums.length :
      fnName === "MAX" ? Math.max(...nums) :
      fnName === "MIN" ? Math.min(...nums) :
      fnName === "PRODUCT" ? nums.reduce((acc, cur) => acc * cur, 1) : sum;
    return formatFormulaNumber(out, numberFormat);
  }
  const coordExpanded = expr.replace(/\b([A-Za-z]+\d+)\b/g, (refTok) => {
    const pos = parseTableCoordRef(refTok);
    if (!pos) return "0";
    const cellVal = Number.parseFloat((matrix[pos.row]?.[pos.col] ?? "").replace(/[,¥$%\s]/g, ""));
    return Number.isFinite(cellVal) ? String(cellVal) : "0";
  });
  if (/^[0-9+\-*/().\s]+$/.test(coordExpanded)) {
    try {
      const val = Number(Function(`"use strict"; return (${coordExpanded});`)());
      return formatFormulaNumber(val, numberFormat);
    } catch (arithErr: unknown) {
      return arithErr instanceof Error ? "0" : "0";
    }
  }
  return "0";
}

function buildLabeledLine(labelText: string, control: HTMLElement, unitText?: string): HTMLLabelElement {
  const row = document.createElement("label");
  row.style.cssText = "display:flex;align-items:center;gap:8px;font-size:12px;margin-bottom:8px;";
  const lbl = Object.assign(document.createElement("span"), { textContent: labelText });
  lbl.style.minWidth = "110px";
  row.append(lbl, control);
  if (unitText) row.appendChild(Object.assign(document.createElement("span"), { textContent: unitText }));
  return row;
}

function buildGroupHeader(key: string): HTMLElement {
  const el = Object.assign(document.createElement("div"), { textContent: t(key) });
  el.style.cssText = "font-size:12px;font-weight:600;margin:8px 0 6px;color:var(--text-primary,#1f2329);";
  return el;
}

interface TablePropsState {
  tab: TablePropTab;
  hasTableWidth: boolean;
  tableWidthPct: number;
  tableAlign: "left" | "center" | "right";
  indentLeftPt: number;
  isWrapAround: boolean;
  rowIndex: number;
  hasRowHeight: boolean;
  rowHeightPt: number;
  rowHeightRule: "atLeast" | "exact";
  allowBreakPages: boolean;
  repeatHeader: boolean;
  colIndex: number;
  hasColWidth: boolean;
  colWidthPx: number;
  hasCellWidth: boolean;
  cellWidthPx: number;
  cellVertAlign: "top" | "middle" | "bottom";
}

function buildRadioPair<T extends string>(
  name: string,
  items: ReadonlyArray<readonly [T, string, string]>,
  initial: T,
  onPick: (val: T) => void
): HTMLElement {
  const row = document.createElement("div");
  row.style.cssText = "display:flex;gap:14px;font-size:12px;margin-bottom:8px;";
  for (const [val, objectName, key] of items) {
    const lbl = document.createElement("label");
    lbl.style.cssText = "display:inline-flex;align-items:center;gap:4px;cursor:pointer;";
    const input = Object.assign(document.createElement("input"), { type: "radio", name, checked: val === initial });
    input.dataset.objectName = objectName;
    input.addEventListener("change", () => { if (input.checked) onPick(val); });
    lbl.append(input, document.createTextNode(t(key)));
    row.appendChild(lbl);
  }
  return row;
}

function buildNumberSpin(objectName: string, value: number, min: number, max: number, onEdit: (val: number) => void): HTMLInputElement {
  const input = Object.assign(document.createElement("input"), {
    type: "number",
    name: objectName,
    value: String(value),
    min: String(min),
    max: String(max)
  });
  input.dataset.objectName = objectName;
  input.style.cssText = "width:84px;height:24px;border:1px solid #cbd5e1;border-radius:3px;font-size:12px;padding:0 4px;";
  input.addEventListener("input", () => onEdit(Number(input.value) || 0));
  return input;
}

function buildTableTabPanel(state: TablePropsState): HTMLElement {
  const panel = document.createElement("div");
  panel.dataset.objectName = "table";
  const chkWidth = Object.assign(document.createElement("input"), { type: "checkbox", checked: state.hasTableWidth });
  chkWidth.dataset.objectName = "cbTableWidth";
  const widthSpin = buildNumberSpin("ucPreferTableSize", state.tableWidthPct, 10, 100, (nextVal) => { state.tableWidthPct = nextVal; });
  widthSpin.disabled = !state.hasTableWidth;
  chkWidth.addEventListener("change", () => { state.hasTableWidth = chkWidth.checked; widthSpin.disabled = !chkWidth.checked; });
  const sizeRow = document.createElement("div");
  sizeRow.style.cssText = "display:flex;align-items:center;gap:8px;font-size:12px;margin-bottom:8px;";
  const chkLabel = document.createElement("label");
  chkLabel.style.cssText = "display:inline-flex;align-items:center;gap:4px;";
  chkLabel.append(chkWidth, document.createTextNode(t("writer.tableTools.preferredWidth")));
  sizeRow.append(chkLabel, widthSpin, document.createTextNode(t("writer.tableTools.pctUnit")));
  const alignRadios = buildRadioPair(
    "tableAlign",
    [["left", "rcAlignLeft", "writer.tableTools.alignLeft"], ["center", "rcAlignCenter", "writer.tableTools.alignCenter"], ["right", "rcAlignRight", "writer.tableTools.alignRight"]],
    state.tableAlign,
    (val) => { state.tableAlign = val; }
  );
  const indentSpin = buildNumberSpin("ucIndentLeft", state.indentLeftPt, -1080, 1080, (nextVal) => { state.indentLeftPt = nextVal; });
  const wrapRadios = buildRadioPair(
    "tableWrap",
    [["none", "rcWrapNone", "writer.tableTools.wrapNone"], ["around", "rcWrapAround", "writer.tableTools.wrapAround"]],
    state.isWrapAround ? "around" : "none",
    (val) => { state.isWrapAround = val === "around"; }
  );
  panel.append(
    buildGroupHeader("writer.tableTools.sizeGroup"),
    sizeRow,
    buildGroupHeader("writer.tableTools.alignmentGroup"),
    alignRadios,
    buildLabeledLine(t("writer.tableTools.indentFromLeft"), indentSpin, t("writer.tableTools.ptUnit")),
    buildGroupHeader("writer.tableTools.textWrappingGroup"),
    wrapRadios
  );
  return panel;
}

function buildRowOptionsAndNav(tableEl: HTMLTableElement, state: TablePropsState, updateTitle: () => void): DocumentFragment {
  const frag = document.createDocumentFragment();
  const chkBreak = Object.assign(document.createElement("input"), { type: "checkbox", checked: state.allowBreakPages });
  chkBreak.dataset.objectName = "cbBreakPages";
  chkBreak.addEventListener("change", () => { state.allowBreakPages = chkBreak.checked; });
  const chkRepeat = Object.assign(document.createElement("input"), { type: "checkbox", checked: state.repeatHeader });
  chkRepeat.dataset.objectName = "cbHeadingFormat";
  chkRepeat.addEventListener("change", () => { state.repeatHeader = chkRepeat.checked; });
  const navBar = document.createElement("div");
  navBar.style.cssText = "display:flex;gap:8px;margin-top:10px;";
  const prevBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("writer.tableTools.prevRow") });
  prevBtn.dataset.objectName = "btnPrevRow";
  prevBtn.addEventListener("click", () => { state.rowIndex = Math.max(0, state.rowIndex - 1); updateTitle(); });
  const nextBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("writer.tableTools.nextRow") });
  nextBtn.dataset.objectName = "btnNextRow";
  nextBtn.addEventListener("click", () => { state.rowIndex = Math.min(Math.max(0, tableEl.rows.length - 1), state.rowIndex + 1); updateTitle(); });
  navBar.append(prevBtn, nextBtn);
  const optWrap = document.createElement("div");
  optWrap.style.cssText = "display:flex;flex-direction:column;gap:6px;font-size:12px;";
  const brkLbl = document.createElement("label"); brkLbl.append(chkBreak, " ", t("writer.tableTools.allowBreakAcrossPages"));
  const rptLbl = document.createElement("label"); rptLbl.append(chkRepeat, " ", t("writer.tableTools.repeatHeaderRow"));
  optWrap.append(brkLbl, rptLbl);
  frag.append(optWrap, navBar);
  return frag;
}

function buildRowTabPanel(tableEl: HTMLTableElement, state: TablePropsState): HTMLElement {
  const panel = document.createElement("div");
  panel.dataset.objectName = "row";
  const rowTitle = document.createElement("div");
  rowTitle.dataset.objectName = "lbRows";
  rowTitle.style.cssText = "font-size:12px;font-weight:600;margin-bottom:8px;";
  const updateTitle = (): void => { rowTitle.textContent = t("writer.tableTools.rowLabel", { index: state.rowIndex + 1 }); };
  updateTitle();
  const chkHeight = Object.assign(document.createElement("input"), { type: "checkbox", checked: state.hasRowHeight });
  chkHeight.dataset.objectName = "cbSpecifyHeight";
  const heightSpin = buildNumberSpin("ucRowSize", state.rowHeightPt, 1, 1584, (nextVal) => { state.rowHeightPt = nextVal; });
  heightSpin.disabled = !state.hasRowHeight;
  chkHeight.addEventListener("change", () => { state.hasRowHeight = chkHeight.checked; heightSpin.disabled = !chkHeight.checked; });
  const ruleSelect = document.createElement("select");
  ruleSelect.dataset.objectName = "cbxRowHeight";
  ruleSelect.style.cssText = "height:24px;border:1px solid #cbd5e1;border-radius:3px;font-size:12px;";
  ruleSelect.append(
    Object.assign(document.createElement("option"), { value: "atLeast", textContent: t("writer.tableTools.ruleAtLeast") }),
    Object.assign(document.createElement("option"), { value: "exact", textContent: t("writer.tableTools.ruleExactly") })
  );
  ruleSelect.value = state.rowHeightRule;
  ruleSelect.addEventListener("change", () => { state.rowHeightRule = ruleSelect.value as "atLeast" | "exact"; });
  const heightRow = document.createElement("div");
  heightRow.style.cssText = "display:flex;align-items:center;gap:8px;font-size:12px;margin-bottom:8px;";
  const chkLbl = document.createElement("label");
  chkLbl.style.cssText = "display:inline-flex;align-items:center;gap:4px;";
  chkLbl.append(chkHeight, document.createTextNode(t("writer.tableTools.specifyHeight")));
  heightRow.append(chkLbl, heightSpin, document.createTextNode(t("writer.tableTools.ptUnit")), ruleSelect);
  panel.append(rowTitle, heightRow, buildRowOptionsAndNav(tableEl, state, updateTitle));
  return panel;
}

function buildColumnTabPanel(tableEl: HTMLTableElement, state: TablePropsState): HTMLElement {
  const panel = document.createElement("div");
  panel.dataset.objectName = "column";
  const colTitle = document.createElement("div");
  colTitle.dataset.objectName = "lbColumns";
  colTitle.style.cssText = "font-size:12px;font-weight:600;margin-bottom:8px;";
  const maxCols = Math.max(1, tableEl.rows[0]?.cells.length ?? 1);
  const updateTitle = (): void => { colTitle.textContent = t("writer.tableTools.colLabel", { index: state.colIndex + 1 }); };
  updateTitle();
  const chkCol = Object.assign(document.createElement("input"), { type: "checkbox", checked: state.hasColWidth });
  chkCol.dataset.objectName = "cbColumnWidth";
  const colSpin = buildNumberSpin("ucColumnSize", state.colWidthPx, 24, 1200, (nextVal) => { state.colWidthPx = nextVal; });
  colSpin.disabled = !state.hasColWidth;
  chkCol.addEventListener("change", () => { state.hasColWidth = chkCol.checked; colSpin.disabled = !chkCol.checked; });
  const widthRow = document.createElement("div");
  widthRow.style.cssText = "display:flex;align-items:center;gap:8px;font-size:12px;margin-bottom:10px;";
  const chkLbl = document.createElement("label"); chkLbl.append(chkCol, " ", t("writer.tableTools.preferredWidth"));
  widthRow.append(chkLbl, colSpin, document.createTextNode(t("writer.tableTools.pxUnit")));
  const navBar = document.createElement("div");
  navBar.style.cssText = "display:flex;gap:8px;";
  const prevBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("writer.tableTools.prevCol") });
  prevBtn.dataset.objectName = "btnPreColumn";
  prevBtn.addEventListener("click", () => { state.colIndex = Math.max(0, state.colIndex - 1); updateTitle(); });
  const nextBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("writer.tableTools.nextCol") });
  nextBtn.dataset.objectName = "btnNextColumn";
  nextBtn.addEventListener("click", () => { state.colIndex = Math.min(maxCols - 1, state.colIndex + 1); updateTitle(); });
  navBar.append(prevBtn, nextBtn);
  panel.append(colTitle, widthRow, navBar);
  return panel;
}

function buildCellTabPanel(state: TablePropsState): HTMLElement {
  const panel = document.createElement("div");
  panel.dataset.objectName = "cell";
  const chkCell = Object.assign(document.createElement("input"), { type: "checkbox", checked: state.hasCellWidth });
  chkCell.dataset.objectName = "cbCellWidth";
  const cellSpin = buildNumberSpin("ucCellWidth", state.cellWidthPx, 24, 1200, (nextVal) => { state.cellWidthPx = nextVal; });
  cellSpin.disabled = !state.hasCellWidth;
  chkCell.addEventListener("change", () => { state.hasCellWidth = chkCell.checked; cellSpin.disabled = !chkCell.checked; });
  const sizeRow = document.createElement("div");
  sizeRow.style.cssText = "display:flex;align-items:center;gap:8px;font-size:12px;margin-bottom:8px;";
  const chkLbl = document.createElement("label"); chkLbl.append(chkCell, " ", t("writer.tableTools.preferredWidth"));
  sizeRow.append(chkLbl, cellSpin, document.createTextNode(t("writer.tableTools.pxUnit")));
  const vertRadios = buildRadioPair(
    "cellVertAlign",
    [
      ["top", "rcVertAlignmentTop", "writer.tableTools.vertTop"],
      ["middle", "rcVertAlignmentCenter", "writer.tableTools.vertCenter"],
      ["bottom", "rcVertAlignmentBottom", "writer.tableTools.vertBottom"]
    ],
    state.cellVertAlign,
    (val) => { state.cellVertAlign = val; }
  );
  panel.append(buildGroupHeader("writer.tableTools.sizeGroup"), sizeRow, buildGroupHeader("writer.tableTools.vertAlignmentGroup"), vertRadios);
  return panel;
}

function commitTableProperties(tableEl: HTMLTableElement, cellEl: HTMLTableCellElement, state: TablePropsState): void {
  if (state.hasTableWidth) tableEl.style.width = `${Math.min(100, Math.max(10, state.tableWidthPct))}%`;
  if (state.isWrapAround) {
    tableEl.style.float = state.tableAlign === "right" ? "right" : "left";
    tableEl.style.margin = state.tableAlign === "right" ? "4px 0 8px 12px" : "4px 12px 8px 0";
  } else {
    tableEl.style.float = "none";
    tableEl.style.marginLeft = state.tableAlign === "center" ? "auto" : state.tableAlign === "right" ? "auto" : `${state.indentLeftPt}pt`;
    tableEl.style.marginRight = state.tableAlign === "center" ? "auto" : state.tableAlign === "right" ? "0" : "";
  }
  const targetRow = tableEl.rows[state.rowIndex];
  if (targetRow) {
    if (state.hasRowHeight) {
      targetRow.style.height = `${Math.max(1, state.rowHeightPt)}pt`;
      targetRow.dataset.woHeightRule = state.rowHeightRule;
    }
    targetRow.style.breakInside = state.allowBreakPages ? "auto" : "avoid";
    targetRow.dataset.woRepeatHeader = state.repeatHeader ? "1" : "0";
  }
  if (state.hasColWidth) {
    Array.from(tableEl.rows).forEach((rowItem) => {
      const colCell = rowItem.cells[state.colIndex];
      if (colCell) colCell.style.width = `${Math.max(24, state.colWidthPx)}px`;
    });
  }
  if (state.hasCellWidth) cellEl.style.width = `${Math.max(24, state.cellWidthPx)}px`;
  cellEl.style.verticalAlign = state.cellVertAlign;
  showCommandExecutionToast(t("writer.tableTools.propertiesAppliedToast"));
}

function createInitialTablePropsState(
  tableEl: HTMLTableElement,
  rowEl: HTMLTableRowElement,
  cellEl: HTMLTableCellElement,
  initialTab: TablePropTab
): TablePropsState {
  const rect = cellEl.getBoundingClientRect();
  const isCentered = tableEl.style.marginLeft === "auto" && tableEl.style.marginRight === "auto";
  return {
    tab: initialTab,
    hasTableWidth: Boolean(tableEl.style.width),
    tableWidthPct: Number.parseInt(tableEl.style.width, 10) || 100,
    tableAlign: isCentered ? "center" : tableEl.style.marginLeft === "auto" ? "right" : "left",
    indentLeftPt: Number.parseInt(tableEl.style.marginLeft, 10) || 0,
    isWrapAround: tableEl.style.float === "left" || tableEl.style.float === "right",
    rowIndex: rowEl.rowIndex,
    hasRowHeight: initialTab === "row" || Boolean(rowEl.style.height),
    rowHeightPt: Number.parseInt(rowEl.style.height, 10) || 24,
    rowHeightRule: (rowEl.dataset.woHeightRule as "atLeast" | "exact" | undefined) ?? "atLeast",
    allowBreakPages: rowEl.style.breakInside !== "avoid",
    repeatHeader: rowEl.dataset.woRepeatHeader === "1",
    colIndex: cellEl.cellIndex,
    hasColWidth: initialTab === "column",
    colWidthPx: Math.max(48, Math.round(rect.width) || 120),
    hasCellWidth: Boolean(cellEl.style.width),
    cellWidthPx: Math.max(48, Math.round(rect.width) || 120),
    cellVertAlign: (cellEl.style.verticalAlign as "top" | "middle" | "bottom" | "") || "middle"
  };
}

function buildTablePropsTabStrip(panels: Map<TablePropTab, HTMLElement>, state: TablePropsState): HTMLElement {
  const strip = document.createElement("div");
  strip.style.cssText = "display:flex;gap:4px;border-bottom:1px solid #dfe3ec;margin-bottom:10px;";
  const tabs: ReadonlyArray<readonly [TablePropTab, string]> = [
    ["table", "writer.tableTools.tabTable"], ["row", "writer.tableTools.tabRow"],
    ["column", "writer.tableTools.tabColumn"], ["cell", "writer.tableTools.tabCell"]
  ];
  const btns: HTMLButtonElement[] = [];
  const activate = (target: TablePropTab): void => {
    state.tab = target;
    panels.forEach((panelEl, tabKey) => { panelEl.style.display = tabKey === target ? "" : "none"; });
    btns.forEach((btnEl) => { btnEl.style.fontWeight = btnEl.dataset.tab === target ? "700" : "400"; });
  };
  for (const [tabKey, labelKey] of tabs) {
    const btn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t(labelKey) });
    btn.dataset.tab = tabKey;
    btn.addEventListener("click", () => activate(tabKey));
    btns.push(btn);
    strip.appendChild(btn);
  }
  activate(state.tab);
  return strip;
}

/** 打开「表格属性」四页签对话框。 */
export function openTablePropertiesDialog(cellEl: HTMLTableCellElement, initialTab: TablePropTab = "table"): void {
  const tableEl = cellEl.closest("table");
  const rowEl = cellEl.parentElement as HTMLTableRowElement | null;
  if (!tableEl || !rowEl) return;
  const state = createInitialTablePropsState(tableEl, rowEl, cellEl, initialTab);
  const panels = new Map<TablePropTab, HTMLElement>([
    ["table", buildTableTabPanel(state)],
    ["row", buildRowTabPanel(tableEl, state)],
    ["column", buildColumnTabPanel(tableEl, state)],
    ["cell", buildCellTabPanel(state)]
  ]);
  const body = document.createElement("div");
  body.dataset.objectName = "DlgTableProperties";
  body.append(buildTablePropsTabStrip(panels, state), ...panels.values());
  openWriterFormDialog({
    title: t("writer.tableTools.propertiesTitle"),
    dialogId: "wo-table-properties-dialog",
    body,
    widthPx: 460,
    onConfirm: () => { commitTableProperties(tableEl, cellEl, state); return true; }
  });
}

function applyInsertCellsChoice(cellEl: HTMLTableCellElement, mode: InsertCellsMode): void {
  const tableEl = cellEl.closest("table");
  const rowEl = cellEl.parentElement as HTMLTableRowElement | null;
  if (!tableEl || !rowEl) return;
  if (mode === "shiftRight") {
    const clone = document.createElement(cellEl.tagName.toLowerCase());
    clone.style.cssText = cellEl.style.cssText;
    clone.innerHTML = "<br/>";
    cellEl.before(clone);
  } else if (mode === "shiftDown" || mode === "entireRow") {
    const tr = document.createElement("tr");
    for (let i = 0; i < rowEl.cells.length; i += 1) {
      const td = document.createElement("td");
      td.style.cssText = rowEl.cells[i].style.cssText;
      td.innerHTML = "<br/>";
      tr.appendChild(td);
    }
    rowEl.before(tr);
  } else {
    const colIdx = cellEl.cellIndex;
    Array.from(tableEl.rows).forEach((rowItem) => {
      const ref = rowItem.cells[Math.min(colIdx, rowItem.cells.length - 1)];
      if (!ref) return;
      const td = document.createElement(ref.tagName.toLowerCase());
      td.style.cssText = ref.style.cssText;
      td.innerHTML = "<br/>";
      ref.before(td);
    });
  }
  showCommandExecutionToast(t("writer.tableTools.cellsInsertedToast"));
}

/** 打开「插入单元格」对话框（原版 DlgInsertCells）。 */
export function openInsertCellsDialog(cellEl: HTMLTableCellElement): void {
  let chosen: InsertCellsMode = "shiftDown";
  const body = document.createElement("div");
  body.dataset.objectName = "InsertCellsDlg";
  body.style.cssText = "display:flex;flex-direction:column;gap:8px;font-size:12px;";
  const options: ReadonlyArray<readonly [InsertCellsMode, string, string]> = [
    ["shiftRight", "rbInsertCellsShiftRight", "writer.tableTools.shiftRight"],
    ["shiftDown", "rbInsertCellsShiftDown", "writer.tableTools.shiftDown"],
    ["entireRow", "rbInsertCellsEntireRow", "writer.tableTools.insertEntireRow"],
    ["entireCol", "rbInsertCellsEntireColumn", "writer.tableTools.insertEntireCol"]
  ];
  for (const [val, objName, key] of options) {
    const lbl = document.createElement("label");
    lbl.style.cssText = "display:flex;align-items:center;gap:6px;cursor:pointer;";
    const radio = Object.assign(document.createElement("input"), { type: "radio", name: "insertCellsMode", checked: val === chosen });
    radio.dataset.objectName = objName;
    radio.addEventListener("change", () => { if (radio.checked) chosen = val; });
    lbl.append(radio, document.createTextNode(t(key)));
    body.appendChild(lbl);
  }
  openWriterFormDialog({
    title: t("writer.tableTools.insertCellsTitle"),
    dialogId: "wo-insert-cells-dialog",
    body,
    widthPx: 320,
    onConfirm: () => { applyInsertCellsChoice(cellEl, chosen); return true; }
  });
}

function distributeSpanSegments(totalSpan: number, bucketCount: number): number[] {
  const baseSpan = Math.max(1, Math.floor(totalSpan / bucketCount));
  const remainder = totalSpan >= bucketCount ? totalSpan % bucketCount : 0;
  return Array.from({ length: bucketCount }, (_unused, i) => baseSpan + (i < remainder ? 1 : 0));
}

function insertNewRowAfterTarget(tableEl: HTMLTableElement, anchorRow: HTMLTableRowElement): HTMLTableRowElement {
  const newTr = document.createElement("tr") as HTMLTableRowElement;
  if (typeof anchorRow.after === "function") {
    anchorRow.after(newTr);
  } else {
    const rowsArr = tableEl.rows as unknown as HTMLTableRowElement[];
    const anchorIdx = rowsArr.indexOf(anchorRow);
    rowsArr.splice(anchorIdx >= 0 ? anchorIdx + 1 : rowsArr.length, 0, newTr);
  }
  return newTr;
}

function insertSplitSubCellIntoRow(
  targetRow: HTMLTableRowElement,
  subCell: HTMLTableCellElement,
  afterLogicalCol: number,
  byCell: ReadonlyMap<HTMLTableCellElement, LogicalCellBox>
): void {
  if (typeof targetRow.insertBefore === "function") {
    const beforeCell = Array.from(targetRow.cells).find((existing) => {
      const box = byCell.get(existing);
      return box ? box.startCol > afterLogicalCol : false;
    });
    if (beforeCell) {
      targetRow.insertBefore(subCell, beforeCell);
      return;
    }
  }
  targetRow.appendChild(subCell);
}

function createSplitSubCellElement(
  templateCell: HTMLTableCellElement,
  colSpanVal: number,
  rowSpanVal: number,
  splitWidthStr: string
): HTMLTableCellElement {
  const subCell = document.createElement(templateCell.tagName.toLowerCase()) as HTMLTableCellElement;
  subCell.style.cssText = templateCell.style.cssText;
  if (splitWidthStr) subCell.style.width = splitWidthStr;
  subCell.colSpan = colSpanVal;
  subCell.rowSpan = rowSpanVal;
  subCell.innerHTML = "<br/>";
  return subCell;
}

function appendSplitRowSubCells(
  tableEl: HTMLTableElement,
  cellEl: HTMLTableCellElement,
  origBox: LogicalCellBox,
  colSpans: readonly number[],
  rowSpans: readonly number[],
  splitWidthStr: string,
  boxes: readonly LogicalCellBox[],
  byCell: ReadonlyMap<HTMLTableCellElement, LogicalCellBox>,
  outCells: HTMLTableCellElement[]
): void {
  const existingRowSpan = origBox.endRow - origBox.startRow + 1;
  const targetRows = rowSpans.length;
  const extraRows = Math.max(0, targetRows - existingRowSpan);
  if (extraRows > 0) {
    for (const box of boxes) {
      if (box.cell !== cellEl && box.startRow <= origBox.endRow && box.endRow >= origBox.endRow) {
        box.cell.rowSpan = (box.cell.rowSpan || 1) + extraRows;
      }
    }
    let prevRow = tableEl.rows[origBox.endRow];
    for (let i = 0; i < extraRows; i += 1) {
      prevRow = insertNewRowAfterTarget(tableEl, prevRow);
    }
  }
  let cursorRowIdx = origBox.startRow + rowSpans[0];
  for (let i = 1; i < targetRows; i += 1) {
    const targetRow = tableEl.rows[cursorRowIdx];
    cursorRowIdx += rowSpans[i];
    if (!targetRow) continue;
    for (let j = 0; j < colSpans.length; j += 1) {
      const subCell = createSplitSubCellElement(cellEl, colSpans[j], rowSpans[i], splitWidthStr);
      insertSplitSubCellIntoRow(targetRow, subCell, origBox.endCol, byCell);
      outCells.push(subCell);
    }
  }
}

function expandCrossRowColSpansForHorizontalSplit(
  tableEl: HTMLTableElement,
  cellEl: HTMLTableCellElement,
  origBox: LogicalCellBox,
  boxes: readonly LogicalCellBox[],
  targetCols: number
): void {
  const existingColSpan = origBox.endCol - origBox.startCol + 1;
  const extraCols = Math.max(0, targetCols - existingColSpan);
  if (extraCols <= 0 || tableEl.rows.length <= 1) return;
  for (const box of boxes) {
    if (box.cell !== cellEl && box.startCol <= origBox.endCol && box.endCol >= origBox.endCol) {
      box.cell.colSpan = (box.cell.colSpan || 1) + extraCols;
    }
  }
}

export function splitTableCellIntoGrid(
  cellEl: HTMLTableCellElement,
  cols = 2,
  rows = 1
): HTMLTableCellElement[] {
  const tableEl = cellEl.closest("table");
  const rowEl = cellEl.parentElement as HTMLTableRowElement | null;
  if (!tableEl || !rowEl) return [cellEl];
  const targetCols = Math.max(1, cols);
  const targetRows = Math.max(1, rows);
  const { boxes, byCell } = buildLogicalTableGridMap(tableEl);
  const origBox: LogicalCellBox = byCell.get(cellEl) ?? {
    cell: cellEl,
    startRow: rowEl.rowIndex ?? 0,
    endRow: (rowEl.rowIndex ?? 0) + Math.max(1, cellEl.rowSpan || 1) - 1,
    startCol: 0,
    endCol: Math.max(1, cellEl.colSpan || 1) - 1
  };
  expandCrossRowColSpansForHorizontalSplit(tableEl, cellEl, origBox, boxes, targetCols);
  const colSpans = distributeSpanSegments(origBox.endCol - origBox.startCol + 1, targetCols);
  const rowSpans = distributeSpanSegments(origBox.endRow - origBox.startRow + 1, targetRows);
  const cellWidth = cellEl.style.width ? Number.parseFloat(cellEl.style.width) : 0;
  const splitWidthStr = targetCols > 1 && cellWidth > 0 ? `${(cellWidth / targetCols).toFixed(1)}px` : "";
  cellEl.colSpan = colSpans[0];
  cellEl.rowSpan = rowSpans[0];
  if (splitWidthStr) cellEl.style.width = splitWidthStr;
  const outCells: HTMLTableCellElement[] = [cellEl];
  let prevHorizontal = cellEl;
  for (let j = 1; j < targetCols; j += 1) {
    const rightCell = createSplitSubCellElement(cellEl, colSpans[j], rowSpans[0], splitWidthStr);
    prevHorizontal.after(rightCell);
    prevHorizontal = rightCell;
    outCells.push(rightCell);
  }
  if (targetRows > 1) {
    appendSplitRowSubCells(tableEl, cellEl, origBox, colSpans, rowSpans, splitWidthStr, boxes, byCell, outCells);
  }
  showCommandExecutionToast(t("writer.tableTools.cellsSplitToast"));
  return outCells;
}

export function openSplitCellsDialog(cellEl: HTMLTableCellElement): void {
  const body = document.createElement("div");
  body.dataset.objectName = "DlgSplitCells";
  body.style.cssText = "display:flex;flex-direction:column;gap:8px;font-size:12px;";

  const colInput = Object.assign(document.createElement("input"), { type: "number", min: "1", max: "64", value: "2" });
  colInput.style.cssText = "width:60px;height:24px;border:1px solid #cbd5e1;border-radius:3px;padding:0 6px;";

  const rowInput = Object.assign(document.createElement("input"), { type: "number", min: "1", max: "64", value: "1" });
  rowInput.style.cssText = "width:60px;height:24px;border:1px solid #cbd5e1;border-radius:3px;padding:0 6px;";

  body.append(
    buildLabeledLine(t("writer.tableTools.splitColsLabel"), colInput),
    buildLabeledLine(t("writer.tableTools.splitRowsLabel"), rowInput)
  );

  openWriterFormDialog({
    title: t("writer.tableTools.splitCellsTitle"),
    dialogId: "wo-split-cells-dialog",
    body,
    widthPx: 280,
    onConfirm: () => {
      const cols = Math.max(1, Number.parseInt(colInput.value, 10) || 2);
      const rows = Math.max(1, Number.parseInt(rowInput.value, 10) || 1);
      splitTableCellIntoGrid(cellEl, cols, rows);
      return true;
    }
  });
}

export function apply9GridCellAlignment(cellEl: HTMLTableCellElement, alignKey: string): boolean {
  const norm = alignKey.toLowerCase().replace(/[^a-z]/g, "");
  const alignEntries: Array<readonly [string, { v: "top" | "middle" | "bottom"; h: "left" | "center" | "right" }]> = [
    ["bottomcenter", { v: "bottom", h: "center" }],
    ["bottomright", { v: "bottom", h: "right" }],
    ["bottomleft", { v: "bottom", h: "left" }],
    ["topcenter", { v: "top", h: "center" }],
    ["topright", { v: "top", h: "right" }],
    ["topleft", { v: "top", h: "left" }],
    ["middleleft", { v: "middle", h: "left" }],
    ["middleright", { v: "middle", h: "right" }],
    ["center", { v: "middle", h: "center" }]
  ];
  for (const [key, rule] of alignEntries) {
    if (norm.includes(key)) {
      cellEl.style.verticalAlign = rule.v;
      cellEl.style.textAlign = rule.h;
      return true;
    }
  }
  return false;
}

export function applyDiagonalCellHeader(
  cellEl: HTMLTableCellElement,
  kind: "single" | "double" = "single",
  topText?: string,
  midText?: string,
  bottomText?: string
): void {
  const isEn = isEnglishLocale();
  const resolvedTop = topText ?? (isEn ? "Item" : "项目");
  const resolvedMid = midText ?? (isEn ? "Metric" : "标准");
  const resolvedBottom = bottomText ?? (isEn ? "Category" : "类别");
  cellEl.style.position = "relative";
  cellEl.style.padding = "6px 8px";
  if (kind === "single") {
    cellEl.style.background =
      "linear-gradient(to top right, transparent 49%, #94a3b8 50%, transparent 51%)";
    cellEl.innerHTML = `<div style="text-align:right;font-size:9pt;margin-bottom:12px;">${resolvedTop}</div><div style="text-align:left;font-size:9pt;">${resolvedBottom}</div>`;
  } else {
    cellEl.style.background =
      "linear-gradient(to top right, transparent 49%, #94a3b8 50%, transparent 51%), linear-gradient(135deg, transparent 49%, #94a3b8 50%, transparent 51%)";
    cellEl.innerHTML = `<div style="display:flex;justify-content:space-between;font-size:8.5pt;"><span>${resolvedBottom}</span><span>${resolvedTop}</span></div><div style="text-align:center;font-size:8.5pt;margin-top:4px;">${resolvedMid}</div>`;
  }
}

function buildFormulaDialogFields(
  initialFormula: string,
  defaultDir: string
): { body: HTMLElement; formulaEdit: HTMLInputElement; fmtSelect: HTMLSelectElement } {
  const formulaEdit = Object.assign(document.createElement("input"), { type: "text", name: "tableFormulaEdit", value: initialFormula });
  formulaEdit.style.cssText = "flex:1;height:24px;border:1px solid #cbd5e1;border-radius:3px;font-size:12px;padding:0 6px;";
  const fmtSelect = document.createElement("select");
  fmtSelect.name = "tableNumberFormat";
  fmtSelect.style.cssText = "flex:1;height:24px;border:1px solid #cbd5e1;border-radius:3px;font-size:12px;";
  for (const fmt of ["", "0.00", "#,##0.00", "0%"]) {
    fmtSelect.appendChild(Object.assign(document.createElement("option"), { value: fmt, textContent: fmt || "0" }));
  }
  const fnSelect = document.createElement("select");
  fnSelect.name = "tablePasteFunc";
  fnSelect.style.cssText = "flex:1;height:24px;border:1px solid #cbd5e1;border-radius:3px;font-size:12px;";
  fnSelect.appendChild(Object.assign(document.createElement("option"), { value: "", textContent: "" }));
  for (const fn of ["SUM", "AVERAGE", "COUNT", "MAX", "MIN", "PRODUCT"]) {
    fnSelect.appendChild(Object.assign(document.createElement("option"), { value: fn, textContent: fn }));
  }
  fnSelect.addEventListener("change", () => {
    if (fnSelect.value) formulaEdit.value = `=${fnSelect.value}(${defaultDir})`;
  });
  const body = document.createElement("div");
  body.dataset.objectName = "DlgTableFormula";
  body.append(
    buildLabeledLine(t("writer.tableTools.formulaLabel"), formulaEdit),
    buildLabeledLine(t("writer.tableTools.numberFormatLabel"), fmtSelect),
    buildLabeledLine(t("writer.tableTools.pasteFunctionLabel"), fnSelect)
  );
  return { body, formulaEdit, fmtSelect };
}

export function refreshAllTableFormulasInPage(pageEl: HTMLElement): number {
  const formulaCells = Array.from(pageEl.querySelectorAll<HTMLTableCellElement>("td[data-wo-formula], th[data-wo-formula]"));
  let refreshed = 0;
  for (const cellEl of formulaCells) {
    const tableEl = cellEl.closest("table");
    const rowEl = cellEl.parentElement as HTMLTableRowElement | null;
    const expr = cellEl.dataset.woFormula ?? "";
    if (!tableEl || !rowEl || !expr) continue;
    const matrix = Array.from(tableEl.rows).map((rowItem) =>
      Array.from(rowItem.cells).map((cellItem) => cellItem.textContent?.trim() ?? "")
    );
    cellEl.textContent = evaluateTableFormula(expr, matrix, rowEl.rowIndex, cellEl.cellIndex, "");
    refreshed += 1;
  }
  return refreshed;
}

/** 打开「公式」对话框并在确认后将计算结果写入当前单元格。 */
export function openTableFormulaDialog(cellEl: HTMLTableCellElement): void {
  const tableEl = cellEl.closest("table");
  const rowEl = cellEl.parentElement as HTMLTableRowElement | null;
  if (!tableEl || !rowEl) return;
  const dir = rowEl.rowIndex > 0 ? "ABOVE" : "LEFT";
  const fields = buildFormulaDialogFields(cellEl.dataset.woFormula ?? `=SUM(${dir})`, dir);
  openWriterFormDialog({
    title: t("writer.tableTools.formulaTitle"),
    dialogId: "wo-table-formula-dialog",
    body: fields.body,
    widthPx: 380,
    onConfirm: () => {
      const matrix = Array.from(tableEl.rows).map((rowItem) =>
        Array.from(rowItem.cells).map((cellItem) => cellItem.innerText.trim())
      );
      const result = evaluateTableFormula(fields.formulaEdit.value, matrix, rowEl.rowIndex, cellEl.cellIndex, fields.fmtSelect.value);
      cellEl.dataset.woFormula = fields.formulaEdit.value.trim();
      cellEl.textContent = result;
      showCommandExecutionToast(t("writer.tableTools.formulaAppliedToast", { result }));
      return true;
    }
  });
}

function splitTableByColumn(cellEl: HTMLTableCellElement): boolean {
  const tableEl = cellEl.closest("table");
  if (!tableEl) return false;
  const maxCols = Math.max(...Array.from(tableEl.rows).map((rowItem) => rowItem.cells.length));
  if (maxCols < 2) return false;
  const splitCol = cellEl.cellIndex > 0 ? cellEl.cellIndex : 1;
  const rightTable = tableEl.cloneNode(false) as HTMLTableElement;
  const rightTbody = document.createElement("tbody");
  Array.from(tableEl.rows).forEach((rowItem) => {
    const newRow = document.createElement("tr");
    Array.from(rowItem.cells).slice(splitCol).forEach((movingCell) => newRow.appendChild(movingCell));
    if (newRow.cells.length > 0) rightTbody.appendChild(newRow);
  });
  rightTable.appendChild(rightTbody);
  const gapPara = document.createElement("p");
  gapPara.innerHTML = "<br/>";
  tableEl.after(gapPara, rightTable);
  showCommandExecutionToast(t("writer.tableTools.splitByColToast"));
  return true;
}

function splitTableByRowSmart(cellEl: HTMLTableCellElement): boolean {
  const tableEl = cellEl.closest("table");
  const rowEl = cellEl.parentElement as HTMLTableRowElement | null;
  if (!tableEl || !rowEl || tableEl.rows.length < 2) return false;
  const splitIdx = rowEl.rowIndex > 0 ? rowEl.rowIndex : 1;
  const lowerTable = tableEl.cloneNode(false) as HTMLTableElement;
  const lowerTbody = document.createElement("tbody");
  Array.from(tableEl.rows).slice(splitIdx).forEach((rowItem) => lowerTbody.appendChild(rowItem));
  lowerTable.appendChild(lowerTbody);
  const gapPara = document.createElement("p");
  gapPara.innerHTML = "<br/>";
  tableEl.after(gapPara, lowerTable);
  showCommandExecutionToast(t("writer.tableTools.splitByRowToast"));
  return true;
}

function handleTableSelectSubCommand(pageEl: HTMLElement, cellEl: HTMLTableCellElement, normCmd: string): boolean {
  const tableEl = cellEl.closest("table");
  const rowEl = cellEl.parentElement as HTMLTableRowElement | null;
  if (!tableEl || !rowEl) return false;
  if (normCmd === "tabletoolstableselection") {
    return applySelectMenuCommand(pageEl, "rbtableselection");
  }
  tableEl.querySelectorAll<HTMLElement>("[data-wo-table-sel]").forEach((el) => delete el.dataset.woTableSel);
  if (normCmd === "selecttableintabletooltab") {
    tableEl.dataset.woTableSel = "table";
    selectNodeAndSaveRange(tableEl);
    showCommandExecutionToast(t("writer.tableTools.selectedPartToast", { part: t("writer.tableTools.partTable") }));
    return true;
  }
  if (normCmd === "selectrowintabletooltab") {
    rowEl.dataset.woTableSel = "row";
    selectNodeAndSaveRange(rowEl);
    showCommandExecutionToast(t("writer.tableTools.selectedPartToast", { part: t("writer.tableTools.partRow") }));
    return true;
  }
  if (normCmd === "selectcolumnintabletooltab") {
    const idx = cellEl.cellIndex;
    Array.from(tableEl.rows).forEach((rowItem) => { if (rowItem.cells[idx]) rowItem.cells[idx].dataset.woTableSel = "col"; });
    selectNodeAndSaveRange(cellEl);
    showCommandExecutionToast(t("writer.tableTools.selectedPartToast", { part: t("writer.tableTools.partColumn") }));
    return true;
  }
  if (normCmd === "selectcellintabletooltab") {
    cellEl.dataset.woTableSel = "cell";
    selectNodeAndSaveRange(cellEl);
    showCommandExecutionToast(t("writer.tableTools.selectedPartToast", { part: t("writer.tableTools.partCell") }));
    return true;
  }
  return false;
}

function handleTableAutoAdjustExtras(tableEl: HTMLTableElement, cellEl: HTMLTableCellElement, normCmd: string): boolean {
  if (normCmd === "adjusttabletocenterwidth" || normCmd === "smartadjusttableintool") {
    tableEl.style.width = "100%";
    tableEl.style.tableLayout = "fixed";
    return true;
  }
  if (normCmd === "distributerows") {
    Array.from(tableEl.rows).forEach((rowItem) => { rowItem.style.height = "32px"; });
    return true;
  }
  if (normCmd === "distributecolumns") {
    const cols = Math.max(1, tableEl.rows[0]?.cells.length ?? 1);
    const pct = `${(100 / cols).toFixed(2)}%`;
    Array.from(tableEl.rows).forEach((rowItem) =>
      Array.from(rowItem.cells).forEach((cellItem) => { cellItem.style.width = pct; })
    );
    return true;
  }
  if (normCmd === "repeatheaderrows") {
    const rowEl = (cellEl.parentElement as HTMLTableRowElement | null) ?? tableEl.rows[0];
    if (rowEl) rowEl.dataset.woRepeatHeader = rowEl.dataset.woRepeatHeader === "1" ? "0" : "1";
    return true;
  }
  return false;
}

/** 切换「绘制表格」模式（支持 CT_Insert 与 CT_TableTools）。 */
export function toggleDrawTableMode(pageEl: HTMLElement): void {
  const isNowActive = pageEl.classList.toggle("wo-draw-table-mode");
  if (isNowActive && !pageEl.dataset.woDrawTableBound) {
    pageEl.dataset.woDrawTableBound = "1";
    pageEl.addEventListener("click", (ev) => {
      if (!pageEl.classList.contains("wo-draw-table-mode")) return;
      if ((ev.target as HTMLElement | null)?.closest("table")) return;
      const tbl = document.createElement("table");
      tbl.style.cssText = "width:100%;border-collapse:collapse;margin:8px 0;";
      tbl.innerHTML = `<tbody><tr><td style="border:1px solid #64748b;padding:8px;"><br/></td><td style="border:1px solid #64748b;padding:8px;"><br/></td></tr></tbody>`;
      pageEl.appendChild(tbl);
      pageEl.classList.remove("wo-draw-table-mode");
    });
  }
  showCommandExecutionToast(
    t(isNowActive ? "writer.tableTools.drawTableEnteredToast" : "writer.tableTools.drawTableExitedToast")
  );
}

function openTableToolDialogByCommand(cellEl: HTMLTableCellElement, normCmd: string): boolean {
  if (normCmd === "tableproperties" || normCmd === "tablepropertiesintabletooltab" || normCmd === "detailedsettingslist_tabletool") {
    openTablePropertiesDialog(cellEl, "table");
    return true;
  }
  if (normCmd === "cellheight") { openTablePropertiesDialog(cellEl, "row"); return true; }
  if (normCmd === "cellwidth") { openTablePropertiesDialog(cellEl, "column"); return true; }
  if (normCmd === "insertcells_tabletool" || normCmd === "tabletools_insertcells") {
    openInsertCellsDialog(cellEl);
    return true;
  }
  if (normCmd === "splitcells" || normCmd === "splitcellsintabletooltab" || normCmd === "tabletools_splitcells") {
    openSplitCellsDialog(cellEl);
    return true;
  }
  if (normCmd === "formulaintabletooltab") { openTableFormulaDialog(cellEl); return true; }
  return false;
}

/** 分发 CT_TableTools 扩展命令，返回 true 表示已处理。 */
export function applyExtendedTableToolCommand(
  pageEl: HTMLElement,
  cellEl: HTMLTableCellElement,
  normCmd: string
): boolean {
  const tableEl = cellEl.closest("table");
  if (!tableEl) return false;
  if (openTableToolDialogByCommand(cellEl, normCmd)) return true;
  if (normCmd.includes("mutidiagonal")) {
    applyDiagonalCellHeader(cellEl, "single");
    return true;
  }
  if (apply9GridCellAlignment(cellEl, normCmd)) return true;
  if (normCmd === "splittablebycolumnintabletooltab") return splitTableByColumn(cellEl);
  if (normCmd === "splittablebyrowintabletooltab" || normCmd === "splittableintabletooltab") {
    return splitTableByRowSmart(cellEl);
  }
  if (handleTableSelectSubCommand(pageEl, cellEl, normCmd)) return true;
  return handleTableAutoAdjustExtras(tableEl, cellEl, normCmd);
}
