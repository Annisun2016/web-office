/**
 * 电子表格 (ET) 合并计算 (Consolidate) 与模拟分析 (方案管理器 / 单双变量模拟运算表) 引擎
 */

import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { isEnglishLocale, t } from "../i18n";
import {
  findLastUnquotedBangIndex,
  quoteSheetNameIfNeeded,
  unquoteAndUnescapeSheetName
} from "./EtSheetNameAndTableRefHelper";
import {
  buildCellCoordString,
  evaluateFormulaCellWithAst,
  parseCellCoordString
} from "./EtFormulaEvaluator";
import type {
  EtNormalizedRect,
  EtSpreadsheetState,
  EtWorksheetData
} from "./EtSpreadsheetCanvas";

export type EtConsolidateFnName = "SUM" | "COUNT" | "AVERAGE" | "MAX" | "MIN";

export interface IEtWhatIfScenario {
  name: string;
  changingCells: Record<string, string>;
  comment?: string;
}

export interface IEtConsolidateResult {
  rowsWritten: number;
  colsWritten: number;
  targetRange: string;
}

interface IResolvedSheetRange {
  sheet: EtWorksheetData;
  rect: EtNormalizedRect;
}

function buildWorkbookCellsMap(state: EtSpreadsheetState): Record<string, Record<string, string>> {
  const map: Record<string, Record<string, string>> = {};
  for (const sh of state.sheets) {
    map[sh.sheetName] = sh.cells;
  }
  return map;
}

function aggregateNumericBucket(nums: number[], fnName: string): number {
  const upper = fnName.trim().toUpperCase();
  if (upper === "COUNT") return nums.length;
  if (nums.length === 0) return 0;
  if (upper === "MAX") return Math.max(...nums);
  if (upper === "MIN") return Math.min(...nums);
  const sum = nums.reduce((acc, cur) => acc + cur, 0);
  return upper === "AVERAGE" ? sum / nums.length : sum;
}

function formatAggregatedNumber(val: number): string {
  if (!Number.isFinite(val)) return "0";
  return Number.isInteger(val) ? String(val) : String(Number(val.toFixed(8)));
}

function parseFiniteCellNumber(disp: string): number | null {
  const trimmed = disp.trim();
  if (!trimmed) return null;
  const num = Number(trimmed.replace(/,/g, ""));
  return Number.isFinite(num) ? num : null;
}

function resolveRangeReference(state: EtSpreadsheetState, rawRef: string): IResolvedSheetRange | null {
  const trimmed = rawRef.trim().replace(/^=/, "");
  if (!trimmed) return null;
  const bangIdx = findLastUnquotedBangIndex(trimmed);
  let sheet = state.sheets[state.activeSheetIndex] ?? state.sheets[0];
  let coordPart = trimmed;
  if (bangIdx > 0) {
    const rawSheetName = unquoteAndUnescapeSheetName(trimmed.slice(0, bangIdx));
    const matched = state.sheets.find((sh) => sh.sheetName.toLowerCase() === rawSheetName.toLowerCase());
    if (!matched) return null;
    sheet = matched;
    coordPart = trimmed.slice(bangIdx + 1);
  }
  const cleanCoords = coordPart.replace(/\$/g, "").toUpperCase().split(":");
  const p1 = parseCellCoordString(cleanCoords[0] ?? "");
  const p2 = parseCellCoordString(cleanCoords[1] ?? cleanCoords[0] ?? "");
  if (!p1 || !p2 || !sheet) return null;
  return {
    sheet,
    rect: {
      minRow: Math.min(p1.row, p2.row),
      maxRow: Math.max(p1.row, p2.row),
      minCol: Math.min(p1.col, p2.col),
      maxCol: Math.max(p1.col, p2.col)
    }
  };
}

function consolidateByPosition(
  sources: IResolvedSheetRange[],
  allMap: Record<string, Record<string, string>>,
  definedNames: Readonly<Record<string, string>> | undefined,
  fnName: string,
  targetSheet: EtWorksheetData,
  anchor: { row: number; col: number }
): IEtConsolidateResult {
  let maxRows = 0;
  let maxCols = 0;
  for (const src of sources) {
    maxRows = Math.max(maxRows, src.rect.maxRow - src.rect.minRow + 1);
    maxCols = Math.max(maxCols, src.rect.maxCol - src.rect.minCol + 1);
  }
  for (let rOff = 0; rOff < maxRows; rOff += 1) {
    for (let cOff = 0; cOff < maxCols; cOff += 1) {
      const nums: number[] = [];
      let fallbackLabel = "";
      for (const src of sources) {
        const rowNum = src.rect.minRow + rOff;
        const colNum = src.rect.minCol + cOff;
        if (rowNum > src.rect.maxRow || colNum > src.rect.maxCol) continue;
        const disp = evaluateFormulaCellWithAst(buildCellCoordString(rowNum, colNum), src.sheet.cells, false, 0, allMap, definedNames);
        const parsed = parseFiniteCellNumber(disp);
        if (parsed !== null) nums.push(parsed);
        else if (!fallbackLabel && disp.trim()) fallbackLabel = disp.trim();
      }
      const dstCoord = buildCellCoordString(anchor.row + rOff, anchor.col + cOff);
      if (nums.length > 0 || fnName.trim().toUpperCase() === "COUNT") {
        targetSheet.cells[dstCoord] = formatAggregatedNumber(aggregateNumericBucket(nums, fnName));
      } else if (fallbackLabel) {
        targetSheet.cells[dstCoord] = fallbackLabel;
      }
    }
  }
  const endCoord = buildCellCoordString(anchor.row + Math.max(0, maxRows - 1), anchor.col + Math.max(0, maxCols - 1));
  return { rowsWritten: maxRows, colsWritten: maxCols, targetRange: `${buildCellCoordString(anchor.row, anchor.col)}:${endCoord}` };
}

function collectCategoryBucketsForSource(
  src: IResolvedSheetRange,
  allMap: Record<string, Record<string, string>>,
  definedNames: Readonly<Record<string, string>> | undefined,
  useTopRow: boolean,
  useLeftCol: boolean,
  rowKeys: string[],
  colKeys: string[],
  buckets: Map<string, number[]>
): string {
  const { minRow, maxRow, minCol, maxCol } = src.rect;
  const evalAt = (rowNum: number, colNum: number): string =>
    evaluateFormulaCellWithAst(buildCellCoordString(rowNum, colNum), src.sheet.cells, false, 0, allMap, definedNames).trim();
  const corner = useTopRow && useLeftCol ? evalAt(minRow, minCol) : "";
  const dataStartRow = useTopRow ? minRow + 1 : minRow;
  const dataStartCol = useLeftCol ? minCol + 1 : minCol;

  for (let rowNum = dataStartRow; rowNum <= maxRow; rowNum += 1) {
    const rKey = useLeftCol ? evalAt(rowNum, minCol) : `__R_${rowNum - dataStartRow}`;
    if (!rKey) continue;
    if (!rowKeys.includes(rKey)) rowKeys.push(rKey);
    for (let colNum = dataStartCol; colNum <= maxCol; colNum += 1) {
      const cKey = useTopRow ? evalAt(minRow, colNum) : `__C_${colNum - dataStartCol}`;
      if (!cKey) continue;
      if (!colKeys.includes(cKey)) colKeys.push(cKey);
      const parsed = parseFiniteCellNumber(evalAt(rowNum, colNum));
      const mapKey = `${rKey}\u0000${cKey}`;
      const list = buckets.get(mapKey) ?? [];
      if (parsed !== null) list.push(parsed);
      buckets.set(mapKey, list);
    }
  }
  return corner;
}

function writeCategoryConsolidationResult(
  targetSheet: EtWorksheetData,
  anchor: { row: number; col: number },
  fnName: string,
  useTopRow: boolean,
  useLeftCol: boolean,
  rowKeys: string[],
  colKeys: string[],
  buckets: Map<string, number[]>,
  cornerLabel: string
): IEtConsolidateResult {
  const rowOffsetBase = useTopRow ? 1 : 0;
  const colOffsetBase = useLeftCol ? 1 : 0;
  if (useTopRow && useLeftCol && cornerLabel) {
    targetSheet.cells[buildCellCoordString(anchor.row, anchor.col)] = cornerLabel;
  }
  if (useTopRow) {
    colKeys.forEach((cKey, cIdx) => {
      targetSheet.cells[buildCellCoordString(anchor.row, anchor.col + colOffsetBase + cIdx)] = cKey;
    });
  }
  rowKeys.forEach((rKey, rIdx) => {
    const dstRow = anchor.row + rowOffsetBase + rIdx;
    if (useLeftCol) targetSheet.cells[buildCellCoordString(dstRow, anchor.col)] = rKey;
    colKeys.forEach((cKey, cIdx) => {
      const nums = buckets.get(`${rKey}\u0000${cKey}`) ?? [];
      const dstCoord = buildCellCoordString(dstRow, anchor.col + colOffsetBase + cIdx);
      targetSheet.cells[dstCoord] = formatAggregatedNumber(aggregateNumericBucket(nums, fnName));
    });
  });
  const totalRows = rowKeys.length + rowOffsetBase;
  const totalCols = colKeys.length + colOffsetBase;
  const endCoord = buildCellCoordString(anchor.row + Math.max(0, totalRows - 1), anchor.col + Math.max(0, totalCols - 1));
  return { rowsWritten: totalRows, colsWritten: totalCols, targetRange: `${buildCellCoordString(anchor.row, anchor.col)}:${endCoord}` };
}

export function consolidateSheetRanges(
  state: EtSpreadsheetState,
  sourceRefs: string[],
  fnName: EtConsolidateFnName | string = "SUM",
  useTopRow = false,
  useLeftCol = false,
  targetAnchorCoord = "A1"
): IEtConsolidateResult {
  const targetSheet = state.sheets[state.activeSheetIndex] ?? state.sheets[0];
  const anchor = parseCellCoordString(targetAnchorCoord) ?? { row: 1, col: 0 };
  const resolved = sourceRefs
    .map((ref) => resolveRangeReference(state, ref))
    .filter((item): item is IResolvedSheetRange => item !== null);
  if (!targetSheet || resolved.length === 0) {
    const start = buildCellCoordString(anchor.row, anchor.col);
    return { rowsWritten: 0, colsWritten: 0, targetRange: `${start}:${start}` };
  }
  const allMap = buildWorkbookCellsMap(state);
  if (!useTopRow && !useLeftCol) {
    return consolidateByPosition(resolved, allMap, state.definedNames, fnName, targetSheet, anchor);
  }
  const rowKeys: string[] = [];
  const colKeys: string[] = [];
  const buckets = new Map<string, number[]>();
  let cornerLabel = "";
  for (const src of resolved) {
    const corner = collectCategoryBucketsForSource(src, allMap, state.definedNames, useTopRow, useLeftCol, rowKeys, colKeys, buckets);
    if (!cornerLabel && corner) cornerLabel = corner;
  }
  return writeCategoryConsolidationResult(targetSheet, anchor, fnName, useTopRow, useLeftCol, rowKeys, colKeys, buckets, cornerLabel);
}

export function applyScenarioToWorksheet(sheet: EtWorksheetData, scenario: IEtWhatIfScenario): number {
  sheet.scenarios = sheet.scenarios ?? [];
  const existingIdx = sheet.scenarios.findIndex((item) => item.name === scenario.name);
  const normalizedCells: Record<string, string> = {};
  let appliedCount = 0;
  for (const [rawCoord, val] of Object.entries(scenario.changingCells)) {
    const cleanCoord = rawCoord.replace(/\$/g, "").trim().toUpperCase();
    if (!parseCellCoordString(cleanCoord)) continue;
    normalizedCells[cleanCoord] = String(val);
    sheet.cells[cleanCoord] = String(val);
    appliedCount += 1;
  }
  const savedScenario: IEtWhatIfScenario = {
    name: scenario.name,
    changingCells: normalizedCells,
    comment: scenario.comment
  };
  if (existingIdx >= 0) sheet.scenarios[existingIdx] = savedScenario;
  else sheet.scenarios.push(savedScenario);
  return appliedCount;
}

function evalFormulaWithSubstitutions(
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  formulaCoord: string,
  substitutions: Record<string, string>
): string {
  const tempCells: Record<string, string> = { ...sheet.cells, ...substitutions };
  const allMap = buildWorkbookCellsMap(state);
  allMap[sheet.sheetName] = tempCells;
  return evaluateFormulaCellWithAst(formulaCoord, tempCells, false, 0, allMap, state.definedNames);
}

function computeTwoVarDataTable(
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  rangeRect: EtNormalizedRect,
  colCoord: string,
  rowCoord: string
): number {
  const baseFormulaCoord = buildCellCoordString(rangeRect.minRow, rangeRect.minCol);
  const allMap = buildWorkbookCellsMap(state);
  let written = 0;
  for (let rowNum = rangeRect.minRow + 1; rowNum <= rangeRect.maxRow; rowNum += 1) {
    const colVal = evaluateFormulaCellWithAst(buildCellCoordString(rowNum, rangeRect.minCol), sheet.cells, false, 0, allMap, state.definedNames);
    for (let colNum = rangeRect.minCol + 1; colNum <= rangeRect.maxCol; colNum += 1) {
      const rowVal = evaluateFormulaCellWithAst(buildCellCoordString(rangeRect.minRow, colNum), sheet.cells, false, 0, allMap, state.definedNames);
      sheet.cells[buildCellCoordString(rowNum, colNum)] = evalFormulaWithSubstitutions(state, sheet, baseFormulaCoord, {
        [colCoord]: colVal,
        [rowCoord]: rowVal
      });
      written += 1;
    }
  }
  return written;
}

export function computeOneVarDataTable(
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  rangeRect: EtNormalizedRect,
  colInputCoord?: string,
  rowInputCoord?: string
): number {
  const cleanCol = (colInputCoord ?? "").replace(/\$/g, "").trim().toUpperCase();
  const cleanRow = (rowInputCoord ?? "").replace(/\$/g, "").trim().toUpperCase();
  if (rangeRect.maxRow <= rangeRect.minRow || rangeRect.maxCol <= rangeRect.minCol) return 0;
  if (cleanCol && cleanRow) {
    return computeTwoVarDataTable(state, sheet, rangeRect, cleanCol, cleanRow);
  }
  const allMap = buildWorkbookCellsMap(state);
  const cornerCoord = buildCellCoordString(rangeRect.minRow, rangeRect.minCol);
  let written = 0;
  if (cleanCol) {
    for (let rowNum = rangeRect.minRow + 1; rowNum <= rangeRect.maxRow; rowNum += 1) {
      const inputVal = evaluateFormulaCellWithAst(buildCellCoordString(rowNum, rangeRect.minCol), sheet.cells, false, 0, allMap, state.definedNames);
      for (let colNum = rangeRect.minCol + 1; colNum <= rangeRect.maxCol; colNum += 1) {
        const hdrCoord = buildCellCoordString(rangeRect.minRow, colNum);
        const formulaCoord = (sheet.cells[hdrCoord] ?? "").startsWith("=") ? hdrCoord : cornerCoord;
        sheet.cells[buildCellCoordString(rowNum, colNum)] = evalFormulaWithSubstitutions(state, sheet, formulaCoord, { [cleanCol]: inputVal });
        written += 1;
      }
    }
    return written;
  }
  if (!cleanRow) return 0;
  for (let colNum = rangeRect.minCol + 1; colNum <= rangeRect.maxCol; colNum += 1) {
    const inputVal = evaluateFormulaCellWithAst(buildCellCoordString(rangeRect.minRow, colNum), sheet.cells, false, 0, allMap, state.definedNames);
    for (let rowNum = rangeRect.minRow + 1; rowNum <= rangeRect.maxRow; rowNum += 1) {
      const leftCoord = buildCellCoordString(rowNum, rangeRect.minCol);
      const formulaCoord = (sheet.cells[leftCoord] ?? "").startsWith("=") ? leftCoord : cornerCoord;
      sheet.cells[buildCellCoordString(rowNum, colNum)] = evalFormulaWithSubstitutions(state, sheet, formulaCoord, { [cleanRow]: inputVal });
      written += 1;
    }
  }
  return written;
}

function escapeWhatIfHtml(rawValue: string): string {
  return String(rawValue)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function openWhatIfModalShell(modalId: string, title: string, widthPx = 460): { body: HTMLElement; close: () => void } {
  document.getElementById(modalId)?.remove();
  const backdrop = Object.assign(document.createElement("div"), { id: modalId, className: "wo-modal-backdrop" });
  const dialog = Object.assign(document.createElement("div"), { className: "wo-modal-dialog" });
  dialog.style.cssText = `width:${widthPx}px;max-width:94vw;`;
  const close = (): void => backdrop.remove();
  const head = document.createElement("div");
  head.className = "wo-modal-header";
  head.style.cssText =
    "display:flex;justify-content:space-between;align-items:center;padding:10px 16px;background:var(--ribbon-bg);border-bottom:1px solid var(--ribbon-border);";
  const titleNode = Object.assign(document.createElement("strong"), { textContent: title });
  titleNode.style.cssText = "font-size:13px;color:var(--text-primary);";
  head.append(
    titleNode,
    Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: "✕", onclick: close })
  );
  const body = document.createElement("div");
  body.className = "wo-modal-body";
  body.style.cssText = "padding:16px;font-size:12px;color:var(--text-primary);display:flex;flex-direction:column;gap:10px;";
  dialog.append(head, body);
  backdrop.appendChild(dialog);
  backdrop.addEventListener("click", (ev) => { if (ev.target === backdrop) close(); });
  document.body.appendChild(backdrop);
  return { body, close };
}

function buildConsolidateDialogHtml(defaultRefs: string, targetCoord: string): string {
  const en = isEnglishLocale();
  return `<div style="display:grid;grid-template-columns:110px 1fr;gap:8px;align-items:center;">
    <label>${en ? "Function:" : "函数："}</label>
    <select id="et-cons-fn" style="padding:5px 8px;border:1px solid var(--ribbon-border);border-radius:4px;">
      <option value="SUM">${en ? "Sum (SUM)" : "求和 (SUM)"}</option>
      <option value="COUNT">${en ? "Count (COUNT)" : "计数 (COUNT)"}</option>
      <option value="AVERAGE">${en ? "Average (AVERAGE)" : "平均值 (AVERAGE)"}</option>
      <option value="MAX">${en ? "Max (MAX)" : "最大值 (MAX)"}</option>
      <option value="MIN">${en ? "Min (MIN)" : "最小值 (MIN)"}</option>
    </select>
    <label>${en ? "References:" : "所有引用位置："}</label>
    <textarea id="et-cons-refs" rows="3" style="padding:5px 8px;border:1px solid var(--ribbon-border);border-radius:4px;font-family:monospace;">${escapeWhatIfHtml(defaultRefs)}</textarea>
    <label>${en ? "Destination:" : "目标起始位置："}</label>
    <input id="et-cons-dst" type="text" value="${escapeWhatIfHtml(targetCoord)}" style="padding:5px 8px;border:1px solid var(--ribbon-border);border-radius:4px;"/>
    <label>${en ? "Use labels in:" : "标签位置："}</label>
    <div style="display:flex;gap:14px;">
      <label><input id="et-cons-top" type="checkbox" checked/> ${en ? "Top row" : "首行"}</label>
      <label><input id="et-cons-left" type="checkbox" checked/> ${en ? "Left column" : "最左列"}</label>
    </div>
  </div>`;
}

export function openConsolidateDialog(state: EtSpreadsheetState, onApplied: () => void, initialFn = "SUM"): void {
  if (typeof document === "undefined") return;
  const en = isEnglishLocale();
  const s0 = state.sheets[0]?.sheetName ?? "Sheet1";
  const defaultRefs = `${quoteSheetNameIfNeeded(s0)}!A1:C5`;
  const { body, close } = openWhatIfModalShell("et-consolidate-modal", en ? "Consolidate" : "合并计算", 480);
  body.innerHTML = buildConsolidateDialogHtml(defaultRefs, state.selectedCoord);
  const fnSel = body.querySelector<HTMLSelectElement>("#et-cons-fn");
  if (fnSel && ["SUM", "COUNT", "AVERAGE", "MAX", "MIN"].includes(initialFn.toUpperCase())) {
    fnSel.value = initialFn.toUpperCase();
  }
  const footer = document.createElement("div");
  footer.style.cssText = "display:flex;justify-content:flex-end;gap:8px;margin-top:6px;";
  const cancelBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("et.common.cancel"), onclick: close });
  const okBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill active", textContent: t("et.common.ok") });
  okBtn.addEventListener("click", () => {
    const refs = (body.querySelector<HTMLTextAreaElement>("#et-cons-refs")?.value ?? "").split(/[\n,;]+/).map((seg) => seg.trim()).filter(Boolean);
    const dst = body.querySelector<HTMLInputElement>("#et-cons-dst")?.value.trim() || state.selectedCoord;
    const top = Boolean(body.querySelector<HTMLInputElement>("#et-cons-top")?.checked);
    const left = Boolean(body.querySelector<HTMLInputElement>("#et-cons-left")?.checked);
    const res = consolidateSheetRanges(state, refs, fnSel?.value ?? initialFn, top, left, dst);
    close();
    showCommandExecutionToast(en ? `Consolidated into ${res.targetRange}` : `已完成合并计算，结果写入 ${res.targetRange}`);
    onApplied();
  });
  footer.append(cancelBtn, okBtn);
  body.appendChild(footer);
}

function parseChangingCellsSpec(coordsSpec: string, valuesSpec: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (valuesSpec.includes("=")) {
    for (const pair of valuesSpec.split(/[,;]+/)) {
      const [keyPart, valPart] = pair.split("=");
      if (keyPart && valPart !== undefined) out[keyPart.trim().toUpperCase()] = valPart.trim();
    }
    return out;
  }
  const coords = coordsSpec.split(/[,;]+/).map((seg) => seg.trim().toUpperCase()).filter(Boolean);
  const vals = valuesSpec.split(/[,;]+/).map((seg) => seg.trim());
  coords.forEach((coord, idx) => {
    out[coord] = vals[idx] ?? vals[0] ?? "0";
  });
  return out;
}

function buildScenarioDialogHtml(sheet: EtWorksheetData, selectedCoord: string): string {
  const en = isEnglishLocale();
  const existingSummary = (sheet.scenarios ?? [])
    .map((sc) => `${sc.name} (${Object.entries(sc.changingCells).map(([cellKey, cellVal]) => `${cellKey}=${cellVal}`).join(", ")})`)
    .join(" | ") || (en ? "No saved scenarios" : "暂无已保存方案");
  return `<div style="font-size:11px;color:var(--text-secondary);background:var(--ribbon-bg);padding:6px 8px;border-radius:4px;">${escapeWhatIfHtml(existingSummary)}</div>
  <div style="display:grid;grid-template-columns:115px 1fr;gap:8px;align-items:center;">
    <label>${en ? "Scenario name:" : "方案名称："}</label>
    <input id="et-sc-name" type="text" value="${en ? "Optimistic" : "乐观方案"}" style="padding:5px 8px;border:1px solid var(--ribbon-border);border-radius:4px;"/>
    <label>${en ? "Changing cells:" : "可变单元格："}</label>
    <input id="et-sc-coords" type="text" value="${escapeWhatIfHtml(selectedCoord)}" placeholder="B2,C2" style="padding:5px 8px;border:1px solid var(--ribbon-border);border-radius:4px;"/>
    <label>${en ? "Values:" : "方案值："}</label>
    <input id="et-sc-vals" type="text" value="18000" placeholder="18000,6500" style="padding:5px 8px;border:1px solid var(--ribbon-border);border-radius:4px;"/>
  </div>`;
}

export function openScenarioManagerDialog(_state: EtSpreadsheetState, sheet: EtWorksheetData, onApplied: () => void): void {
  if (typeof document === "undefined") return;
  const en = isEnglishLocale();
  const { body, close } = openWhatIfModalShell("et-scenario-modal", en ? "Scenario Manager" : "方案管理器", 460);
  body.innerHTML = buildScenarioDialogHtml(sheet, _state.selectedCoord);
  const footer = document.createElement("div");
  footer.style.cssText = "display:flex;justify-content:flex-end;gap:8px;margin-top:6px;";
  const cancelBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("et.common.cancel"), onclick: close });
  const applyBtn = Object.assign(document.createElement("button"), {
    type: "button",
    className: "shell-action-pill active",
    textContent: en ? "Save & Show" : "保存并显示方案"
  });
  applyBtn.addEventListener("click", () => {
    const name = body.querySelector<HTMLInputElement>("#et-sc-name")?.value.trim() || (en ? "Scenario 1" : "方案1");
    const coordsRaw = body.querySelector<HTMLInputElement>("#et-sc-coords")?.value ?? "";
    const valsRaw = body.querySelector<HTMLInputElement>("#et-sc-vals")?.value ?? "";
    const count = applyScenarioToWorksheet(sheet, { name, changingCells: parseChangingCellsSpec(coordsRaw, valsRaw) });
    close();
    showCommandExecutionToast(en ? `Applied scenario "${name}" (${count} cells)` : `已应用方案「${name}」（更新 ${count} 个单元格）`);
    onApplied();
  });
  footer.append(cancelBtn, applyBtn);
  body.appendChild(footer);
}

export function openDataTableDialog(state: EtSpreadsheetState, sheet: EtWorksheetData, onApplied: () => void): void {
  if (typeof document === "undefined") return;
  const en = isEnglishLocale();
  const selStart = parseCellCoordString(state.selectedCoord) ?? { row: 1, col: 0 };
  const selEnd = parseCellCoordString(state.selectionEndCoord || state.selectedCoord) ?? selStart;
  const defaultRange = `${buildCellCoordString(Math.min(selStart.row, selEnd.row), Math.min(selStart.col, selEnd.col))}:${buildCellCoordString(Math.max(selStart.row, selEnd.row), Math.max(selStart.col, selEnd.col))}`;
  const { body, close } = openWhatIfModalShell("et-datatable-modal", en ? "Data Table" : "模拟运算表", 420);
  body.innerHTML = `<div style="display:grid;grid-template-columns:135px 1fr;gap:8px;align-items:center;">
    <label>${en ? "Table range:" : "运算表区域："}</label>
    <input id="et-dt-range" type="text" value="${defaultRange}" style="padding:5px 8px;border:1px solid #cbd5e1;border-radius:4px;"/>
    <label>${en ? "Row input cell:" : "输入引用行的单元格："}</label>
    <input id="et-dt-row" type="text" value="" placeholder="${en ? "Optional, e.g. B3" : "可选，如 B3"}" style="padding:5px 8px;border:1px solid #cbd5e1;border-radius:4px;"/>
    <label>${en ? "Column input cell:" : "输入引用列的单元格："}</label>
    <input id="et-dt-col" type="text" value="B2" placeholder="${en ? "e.g. B2" : "如 B2"}" style="padding:5px 8px;border:1px solid #cbd5e1;border-radius:4px;"/>
  </div>`;
  const footer = document.createElement("div");
  footer.style.cssText = "display:flex;justify-content:flex-end;gap:8px;margin-top:6px;";
  const cancelBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("et.common.cancel"), onclick: close });
  const okBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill active", textContent: t("et.common.ok") });
  okBtn.addEventListener("click", () => {
    const rangeTxt = body.querySelector<HTMLInputElement>("#et-dt-range")?.value ?? defaultRange;
    const resolved = resolveRangeReference(state, rangeTxt);
    const colIn = body.querySelector<HTMLInputElement>("#et-dt-col")?.value.trim();
    const rowIn = body.querySelector<HTMLInputElement>("#et-dt-row")?.value.trim();
    const count = resolved ? computeOneVarDataTable(state, sheet, resolved.rect, colIn, rowIn) : 0;
    close();
    showCommandExecutionToast(en ? `Data Table calculated (${count} cells)` : `模拟运算表已完成计算（填充 ${count} 个单元格）`);
    onApplied();
  });
  footer.append(cancelBtn, okBtn);
  body.appendChild(footer);
}
