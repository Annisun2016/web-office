/**
 * 电子表格 (ET) 智能快速填充 (Flash Fill)、序列对话框 (Fill Series)、同组工作表填充与定位条件 (Go To Special) 引擎
 */

import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { isEnglishLocale, t } from "../i18n";
import {
  buildCellCoordString,
  evaluateFormulaCellWithAst,
  parseCellCoordString
} from "./EtFormulaEvaluator";
import { computeDynamicSheetGridBounds } from "./EtSelectionAndKeyNavEngine";
import type {
  EtNormalizedRect,
  EtSpreadsheetState,
  EtWorksheetData
} from "./EtSpreadsheetCanvas";

export type EtSeriesType = "linear" | "growth" | "date";
export type EtDateUnit = "day" | "weekday" | "month" | "year";
export type EtGoToSpecialKind =
  | "constants"
  | "formulas"
  | "blanks"
  | "errors"
  | "visible"
  | "conditionalFormats"
  | "validations";

function escapeGoToHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export interface EtFillSeriesOptions {
  direction: "columns" | "rows";
  seriesType: EtSeriesType;
  dateUnit?: EtDateUnit;
  stepValue: number;
  stopValue?: number;
}

type FlashPatternFn = (rowIdx: number) => string;

function inferFlashPatternFromPair(
  sheet: EtWorksheetData,
  srcCol: number,
  sampleSrc: string,
  sampleOut: string,
  adjRightSrc: string
): FlashPatternFn | null {
  if (!sampleSrc || !sampleOut) return null;
  if (adjRightSrc && sampleOut.includes(sampleSrc) && sampleOut.includes(adjRightSrc)) {
    const mid = sampleOut.slice(sampleOut.indexOf(sampleSrc) + sampleSrc.length, sampleOut.lastIndexOf(adjRightSrc));
    const prefix = sampleOut.slice(0, sampleOut.indexOf(sampleSrc));
    const suffix = sampleOut.slice(sampleOut.lastIndexOf(adjRightSrc) + adjRightSrc.length);
    return (r) => {
      const left = (sheet.cells[buildCellCoordString(r, srcCol)] ?? "").trim();
      const right = (sheet.cells[buildCellCoordString(r, srcCol + 1)] ?? "").trim();
      return left || right ? `${prefix}${left}${mid}${right}${suffix}` : "";
    };
  }
  for (const sep of ["-", "_", "/", " ", "·", ":", "：", "|", ","]) {
    if (!sampleSrc.includes(sep)) continue;
    const parts = sampleSrc.split(sep).map((s) => s.trim());
    const hitIdx = parts.indexOf(sampleOut);
    if (hitIdx >= 0) {
      return (r) => ((sheet.cells[buildCellCoordString(r, srcCol)] ?? "").split(sep)[hitIdx] ?? "").trim();
    }
  }
  const subPos = sampleSrc.indexOf(sampleOut);
  if (subPos >= 0) {
    const len = sampleOut.length;
    const isSuffix = subPos + len === sampleSrc.length;
    return (r) => {
      const raw = (sheet.cells[buildCellCoordString(r, srcCol)] ?? "").trim();
      if (!raw) return "";
      return isSuffix ? raw.slice(Math.max(0, raw.length - len)) : raw.slice(subPos, subPos + len);
    };
  }
  if (sampleSrc.toUpperCase() === sampleOut) return (r) => (sheet.cells[buildCellCoordString(r, srcCol)] ?? "").toUpperCase();
  if (sampleSrc.toLowerCase() === sampleOut) return (r) => (sheet.cells[buildCellCoordString(r, srcCol)] ?? "").toLowerCase();
  return (r) => {
    const raw = (sheet.cells[buildCellCoordString(r, srcCol)] ?? "").trim();
    return raw ? sampleOut.replace(sampleSrc, raw) : "";
  };
}

export function executeFlashFillOnColumn(sheet: EtWorksheetData, rect: EtNormalizedRect): number {
  const targetCol = rect.minCol;
  const srcCol = targetCol > 0 ? targetCol - 1 : targetCol + 1;
  const bounds = computeDynamicSheetGridBounds(sheet);
  let startRow = 2;
  let endRow = Math.max(rect.maxRow, bounds.rowCount);
  if (rect.maxRow > rect.minRow) {
    startRow = rect.minRow;
    endRow = rect.maxRow;
  }
  let sampleRow = -1;
  for (let r = 1; r <= endRow; r += 1) {
    const outVal = (sheet.cells[buildCellCoordString(r, targetCol)] ?? "").trim();
    const inVal = (sheet.cells[buildCellCoordString(r, srcCol)] ?? "").trim();
    if (outVal && inVal && (r >= startRow || r > 1)) {
      sampleRow = r;
      break;
    }
  }
  if (sampleRow < 1) return 0;
  const sampleSrc = (sheet.cells[buildCellCoordString(sampleRow, srcCol)] ?? "").trim();
  const sampleOut = (sheet.cells[buildCellCoordString(sampleRow, targetCol)] ?? "").trim();
  const adjRight = (sheet.cells[buildCellCoordString(sampleRow, srcCol + 1)] ?? "").trim();
  const mapper = inferFlashPatternFromPair(sheet, srcCol, sampleSrc, sampleOut, adjRight !== sampleOut ? adjRight : "");
  if (!mapper) return 0;

  let filled = 0;
  for (let r = Math.min(startRow, sampleRow + 1); r <= endRow; r += 1) {
    if (r === sampleRow) continue;
    const dstCoord = buildCellCoordString(r, targetCol);
    if ((sheet.cells[dstCoord] ?? "").trim()) continue;
    const nextVal = mapper(r);
    if (nextVal) {
      sheet.cells[dstCoord] = nextVal;
      filled += 1;
    }
  }
  return filled;
}

function stepIsoDateString(isoBase: string, stepOffset: number, unit: EtDateUnit): string {
  const parsed = new Date(`${isoBase}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return isoBase;
  const d = new Date(parsed.getTime());
  if (unit === "year") d.setFullYear(d.getFullYear() + stepOffset);
  else if (unit === "month") d.setMonth(d.getMonth() + stepOffset);
  else if (unit === "weekday") {
    let rem = stepOffset;
    const dir = rem >= 0 ? 1 : -1;
    while (rem !== 0) {
      d.setDate(d.getDate() + dir);
      if (d.getDay() !== 0 && d.getDay() !== 6) rem -= dir;
    }
  } else {
    d.setDate(d.getDate() + stepOffset);
  }
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function applyFillSeriesToSheet(
  sheet: EtWorksheetData,
  rect: EtNormalizedRect,
  options: EtFillSeriesOptions
): number {
  const step = options.stepValue === 0 ? 1 : options.stepValue;
  let written = 0;
  const isCols = options.direction === "columns";
  const outerMin = isCols ? rect.minCol : rect.minRow;
  const outerMax = isCols ? rect.maxCol : rect.maxRow;
  const innerStart = isCols ? rect.minRow : rect.minCol;
  let innerEnd = isCols ? rect.maxRow : rect.maxCol;
  if (innerEnd === innerStart && options.stopValue !== undefined) innerEnd = innerStart + 200;

  for (let outer = outerMin; outer <= outerMax; outer += 1) {
    const seedCoord = isCols ? buildCellCoordString(innerStart, outer) : buildCellCoordString(outer, innerStart);
    const seedRaw = (sheet.cells[seedCoord] ?? "1").trim();
    const seedNum = Number.parseFloat(seedRaw);
    for (let idx = 1; innerStart + idx <= innerEnd; idx += 1) {
      const dstCoord = isCols ? buildCellCoordString(innerStart + idx, outer) : buildCellCoordString(outer, innerStart + idx);
      if (options.seriesType === "date") {
        sheet.cells[dstCoord] = stepIsoDateString(seedRaw, idx * Math.round(step), options.dateUnit ?? "day");
        written += 1;
        continue;
      }
      const base = Number.isNaN(seedNum) ? 1 : seedNum;
      const val = options.seriesType === "growth" ? base * (step ** idx) : base + idx * step;
      if (options.stopValue !== undefined) {
        if ((step > 0 && val > options.stopValue) || (step < 0 && val < options.stopValue)) break;
      }
      sheet.cells[dstCoord] = Number.isInteger(val) ? String(val) : String(Number(val.toFixed(8)));
      written += 1;
    }
  }
  return written;
}

export function executeFillAcrossWorksheets(state: EtSpreadsheetState, rect: EtNormalizedRect): number {
  const srcSheet = state.sheets[state.activeSheetIndex];
  if (!srcSheet) return 0;
  let syncedSheets = 0;
  state.sheets.forEach((targetSheet, sIdx) => {
    if (sIdx === state.activeSheetIndex || targetSheet.isHidden || targetSheet.isProtected) return;
    for (let r = rect.minRow; r <= rect.maxRow; r += 1) {
      for (let c = rect.minCol; c <= rect.maxCol; c += 1) {
        const coord = buildCellCoordString(r, c);
        if (srcSheet.cells[coord] !== undefined) targetSheet.cells[coord] = srcSheet.cells[coord];
        else delete targetSheet.cells[coord];
        if (srcSheet.styles[coord]) targetSheet.styles[coord] = { ...srcSheet.styles[coord] };
      }
    }
    syncedSheets += 1;
  });
  return syncedSheets;
}

export function findGoToSpecialCoords(
  sheet: EtWorksheetData,
  kind: EtGoToSpecialKind,
  rect?: EtNormalizedRect,
  allSheetsMap?: Record<string, Record<string, string>>
): string[] {
  const bounds = computeDynamicSheetGridBounds(sheet);
  const searchRect =
    rect && (rect.maxRow > rect.minRow || rect.maxCol > rect.minCol)
      ? rect
      : { minRow: 1, maxRow: Math.max(10, bounds.rowCount), minCol: 0, maxCol: Math.max(5, bounds.colCount - 1) };
  if (kind === "conditionalFormats") {
    const out: string[] = [];
    for (const rule of sheet.runtimeObjects?.conditionalRules ?? []) {
      const p1 = parseCellCoordString(rule.range.split(":")[0] ?? "");
      if (p1) out.push(buildCellCoordString(p1.row, p1.col));
    }
    return out;
  }
  if (kind === "validations") {
    return Object.keys(sheet.runtimeObjects?.validationRules ?? {});
  }
  const matched: string[] = [];
  for (let r = searchRect.minRow; r <= searchRect.maxRow; r += 1) {
    const isHiddenRow = Boolean(sheet.filterHiddenRows?.[r] || sheet.hiddenRows?.[r]);
    if (kind === "visible" && isHiddenRow) continue;
    for (let c = searchRect.minCol; c <= searchRect.maxCol; c += 1) {
      if (kind === "visible") {
        if (!sheet.hiddenCols?.[c]) matched.push(buildCellCoordString(r, c));
        continue;
      }
      const coord = buildCellCoordString(r, c);
      const raw = (sheet.cells[coord] ?? "").trim();
      if (kind === "blanks" && !raw) matched.push(coord);
      else if (kind === "constants" && raw && !raw.startsWith("=")) matched.push(coord);
      else if (kind === "formulas" && raw.startsWith("=")) matched.push(coord);
      else if (kind === "errors" && raw) {
        const disp = evaluateFormulaCellWithAst(coord, sheet.cells, false, 0, allSheetsMap);
        if (disp.startsWith("#")) matched.push(coord);
      }
    }
  }
  return matched;
}

export function selectVisibleCellsInSelection(
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  rect: EtNormalizedRect
): number {
  const hits = findGoToSpecialCoords(sheet, "visible", rect);
  if (hits.length === 0) return 0;
  state.selectedCoord = hits[0]!;
  state.selectionAnchorCoord = hits[0]!;
  state.selectionEndCoord = hits[hits.length - 1]!;
  return hits.length;
}

function buildFillSeriesDialogHtml(defaultDir: "columns" | "rows"): string {
  const en = isEnglishLocale();
  return `<div class="wo-modal-dialog" style="width:360px;padding:16px;font-size:12px;">
    <strong style="display:block;font-size:13px;margin-bottom:10px;">${en ? "Fill Series" : "序列填充 (Series)"}</strong>
    <div style="display:grid;grid-template-columns:90px 1fr;gap:8px;align-items:center;">
      <label>${en ? "Series in" : "序列产生在"}</label><select id="et-fs-dir" style="padding:4px;"><option value="columns" ${defaultDir === "columns" ? "selected" : ""}>${en ? "Columns" : "列 (纵向)"}</option><option value="rows" ${defaultDir === "rows" ? "selected" : ""}>${en ? "Rows" : "行 (横向)"}</option></select>
      <label>${en ? "Type" : "类型"}</label><select id="et-fs-type" style="padding:4px;"><option value="linear">${en ? "Linear" : "等差序列"}</option><option value="growth">${en ? "Growth" : "等比序列"}</option><option value="date">${en ? "Date" : "日期序列"}</option></select>
      <label>${en ? "Date unit" : "日期单位"}</label><select id="et-fs-unit" style="padding:4px;"><option value="day">${en ? "Day" : "日"}</option><option value="weekday">${en ? "Weekday" : "工作日"}</option><option value="month">${en ? "Month" : "月"}</option><option value="year">${en ? "Year" : "年"}</option></select>
      <label>${en ? "Step value" : "步长值"}</label><input id="et-fs-step" type="number" step="any" value="1" style="padding:4px;border:1px solid #cbd5e1;"/>
      <label>${en ? "Stop value" : "终止值 (可选)"}</label><input id="et-fs-stop" type="number" step="any" placeholder="${en ? "Unlimited" : "不限"}" style="padding:4px;border:1px solid #cbd5e1;"/>
    </div>
    <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:14px;">
      <button id="et-fs-cancel" type="button" class="shell-action-pill">${t("et.common.cancel")}</button>
      <button id="et-fs-ok" type="button" class="shell-action-pill" style="background:#16a34a;color:#fff;border:none;">${t("et.common.ok")}</button>
    </div>
  </div>`;
}

export function openEtFillSeriesDialog(
  sheet: EtWorksheetData,
  rect: EtNormalizedRect,
  onApplied: () => void
): void {
  if (typeof document === "undefined") return;
  document.getElementById("et-fill-series-modal")?.remove();
  const backdrop = Object.assign(document.createElement("div"), { id: "et-fill-series-modal", className: "wo-modal-backdrop" });
  const defaultDir = rect.maxCol > rect.minCol && rect.maxRow === rect.minRow ? "rows" : "columns";
  backdrop.innerHTML = buildFillSeriesDialogHtml(defaultDir);
  document.body.appendChild(backdrop);
  backdrop.querySelector("#et-fs-cancel")?.addEventListener("click", () => backdrop.remove());
  backdrop.querySelector("#et-fs-ok")?.addEventListener("click", () => {
    const dir = (backdrop.querySelector<HTMLSelectElement>("#et-fs-dir")?.value ?? "columns") as "columns" | "rows";
    const sType = (backdrop.querySelector<HTMLSelectElement>("#et-fs-type")?.value ?? "linear") as EtSeriesType;
    const dUnit = (backdrop.querySelector<HTMLSelectElement>("#et-fs-unit")?.value ?? "day") as EtDateUnit;
    const step = Number.parseFloat(backdrop.querySelector<HTMLInputElement>("#et-fs-step")?.value ?? "1") || 1;
    const stopRaw = backdrop.querySelector<HTMLInputElement>("#et-fs-stop")?.value.trim() ?? "";
    const stopVal = stopRaw ? Number.parseFloat(stopRaw) : undefined;
    const count = applyFillSeriesToSheet(sheet, rect, { direction: dir, seriesType: sType, dateUnit: dUnit, stepValue: step, stopValue: stopVal });
    backdrop.remove();
    showCommandExecutionToast(isEnglishLocale() ? `Fill Series completed (${count} cells written)` : `已完成序列填充（共写入 ${count} 个单元格）`);
    onApplied();
  });
}

function executeGoToDialogConfirm(
  backdrop: HTMLElement,
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  rect: EtNormalizedRect,
  allSheetsMap: Record<string, Record<string, string>> | undefined,
  onNavigate: (startCoord: string, endCoord: string) => void
): void {
  const en = isEnglishLocale();
  const refInput = backdrop.querySelector<HTMLInputElement>("#et-goto-ref");
  const sp = backdrop.querySelector<HTMLSelectElement>("#et-goto-special")?.value as EtGoToSpecialKind | "";
  if (sp) {
    const hits = findGoToSpecialCoords(sheet, sp, rect, allSheetsMap);
    backdrop.remove();
    if (hits.length === 0) {
      showCommandExecutionToast(en ? "No matching cells found" : "未找到符合条件的单元格");
      return;
    }
    showCommandExecutionToast(
      en ? `Located ${hits.length} matching cells (first: ${hits[0]})` : `已定位到 ${hits.length} 个符合条件的单元格（首项 ${hits[0]}）`
    );
    onNavigate(hits[0], hits[hits.length - 1]);
    return;
  }
  const rawRef = (refInput?.value ?? "").trim();
  const mapped = state.definedNames?.[rawRef]?.replace(/^=/, "") ?? rawRef;
  const cleanRange = mapped.includes("!") ? mapped.split("!").pop()! : mapped;
  const parts = cleanRange.replace(/\$/g, "").toUpperCase().split(":");
  const p1 = parseCellCoordString(parts[0] ?? "");
  const p2 = parseCellCoordString(parts[1] ?? parts[0] ?? "");
  backdrop.remove();
  if (p1 && p2) onNavigate(buildCellCoordString(p1.row, p1.col), buildCellCoordString(p2.row, p2.col));
  else showCommandExecutionToast(en ? "Invalid cell reference" : "无效的引用地址");
}

function buildGoToDialogHtml(selectedCoord: string, nameOpts: string): string {
  const en = isEnglishLocale();
  const safeCoord = escapeGoToHtml(selectedCoord);
  const nameSelectHtml = nameOpts
    ? `<select id="et-goto-names" style="max-width:130px;"><option value="">${en ? "Defined names..." : "已定义名称..."}</option>${nameOpts}</select>`
    : "";
  return `<div class="wo-modal-dialog" style="width:380px;padding:16px;font-size:12px;">
    <strong style="display:block;font-size:13px;margin-bottom:10px;">${en ? "Go To / Go To Special (Ctrl+G)" : "定位 / 定位条件 (Ctrl+G)"}</strong>
    <div style="display:flex;gap:6px;margin-bottom:10px;">
      <input id="et-goto-ref" type="text" value="${safeCoord}" placeholder="${en ? "e.g. B6, A2:D5, or Name" : "如 B6 或 A2:D5 或名称"}" style="flex:1;padding:5px 8px;border:1px solid #cbd5e1;border-radius:4px;"/>${nameSelectHtml}
    </div>
    <div style="border-top:1px solid #e2e8f0;padding-top:8px;margin-bottom:10px;">
      <div style="font-weight:600;margin-bottom:6px;">${en ? "Go To Special:" : "定位条件 (Go To Special)："}</div>
      <select id="et-goto-special" style="width:100%;padding:5px;">
        <option value="">${en ? "-- Jump directly to reference above --" : "-- 按上方引用位置直接跳转 --"}</option>
        <option value="visible">${en ? "Visible cells only" : "可见单元格 (Visible cells only)"}</option>
        <option value="constants">${en ? "Constants" : "常量 (Constants)"}</option>
        <option value="formulas">${en ? "Formulas" : "公式 (Formulas)"}</option>
        <option value="blanks">${en ? "Blanks" : "空值 (Blanks)"}</option>
        <option value="errors">${en ? "Formula Errors" : "公式错误值 (Errors)"}</option>
        <option value="conditionalFormats">${en ? "Conditional Formats" : "条件格式 (Conditional Formats)"}</option>
        <option value="validations">${en ? "Data Validation" : "数据有效性 (Data Validation)"}</option>
      </select>
    </div>
    <div style="display:flex;justify-content:flex-end;gap:8px;">
      <button id="et-gt-cancel" type="button" class="shell-action-pill">${t("et.common.cancel")}</button>
      <button id="et-gt-ok" type="button" class="shell-action-pill" style="background:#2563eb;color:#fff;border:none;">${en ? "Go To" : "定位"}</button>
    </div>
  </div>`;
}

export function openEtGoToDialog(
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  rect: EtNormalizedRect,
  allSheetsMap: Record<string, Record<string, string>> | undefined,
  onNavigate: (startCoord: string, endCoord: string) => void
): void {
  if (typeof document === "undefined") return;
  document.getElementById("et-goto-modal")?.remove();
  const backdrop = Object.assign(document.createElement("div"), { id: "et-goto-modal", className: "wo-modal-backdrop" });
  const nameOpts = Object.entries(state.definedNames ?? {})
    .map(([k, v]) => `<option value="${escapeGoToHtml(v)}">${escapeGoToHtml(k)} (${escapeGoToHtml(v)})</option>`)
    .join("");
  backdrop.innerHTML = buildGoToDialogHtml(state.selectedCoord, nameOpts);
  document.body.appendChild(backdrop);
  const refInput = backdrop.querySelector<HTMLInputElement>("#et-goto-ref");
  backdrop.querySelector<HTMLSelectElement>("#et-goto-names")?.addEventListener("change", (ev) => {
    const val = (ev.target as HTMLSelectElement).value;
    if (val && refInput) refInput.value = val.replace(/^=/, "");
  });
  backdrop.querySelector("#et-gt-cancel")?.addEventListener("click", () => backdrop.remove());
  backdrop.querySelector("#et-gt-ok")?.addEventListener("click", () =>
    executeGoToDialogConfirm(backdrop, state, sheet, rect, allSheetsMap, onNavigate)
  );
}
