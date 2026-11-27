/**
 * 电子表格 (ET) 深度补齐运行态桥接器
 * 承载：浮动对象独立排版隔离、结构化表镶边/汇总行网格渲染、水印/分页预览、公式追踪箭头与逐步求值、分类汇总与分级折叠、专属右键菜单扩展
 */

import { showCommandExecutionToast, showNativeDialogModal } from "../components/RibbonPopupMenu";
import { isEnglishLocale } from "../i18n";
import {
  ensureWorksheetRuntimeObjects,
  isCoordInsideRangeString,
  mapObjectKindToContextualTabs,
  type EtFloatingObjectKind
} from "./EtContextualTabActivator";
import {
  isPivotTargetRangeProtectedLocked,
  materializePivotTableIntoSheet,
  openDataValidationDialog
} from "./EtCoreDialogsAndTaskPanes";
import {
  buildCellCoordString,
  evaluateFormulaCellWithAst,
  parseCellCoordString
} from "./EtFormulaEvaluator";
import { ensureSheetPrintSetup } from "./EtPrintAndVectorPdfEngine";
import {
  removeWorksheetSubtotalsInRange,
  runWorksheetSubtotalCore,
  type IEtSubtotalOptions
} from "./EtSubtotalAndFilterHelper";
import { convertTextByOfficialWordDic, ensureTcscAndSpellLoaded } from "./WoTcscAndSpellEngine";
import type { EtNormalizedRect, EtSpreadsheetState, EtWorksheetData } from "./EtSpreadsheetCanvas";

export function normalizeTableRangeFromPayload(
  selectedCoord: string,
  selectionRangeStr: string,
  payload?: string
): string {
  const dimMatch = (payload ?? "").trim().match(/^(\d+)\s*[xX×]\s*(\d+)$/);
  if (dimMatch) {
    const anchor = parseCellCoordString(selectedCoord) ?? { row: 1, col: 0 };
    const rows = Math.max(1, Number.parseInt(dimMatch[1], 10));
    const cols = Math.max(1, Number.parseInt(dimMatch[2], 10));
    const start = buildCellCoordString(anchor.row, anchor.col);
    const end = buildCellCoordString(anchor.row + rows - 1, anchor.col + cols - 1);
    return `${start}:${end}`;
  }
  if (payload && /^[A-Za-z]+\d+:[A-Za-z]+\d+$/.test(payload.trim())) {
    return payload.trim().toUpperCase();
  }
  if (selectionRangeStr.includes(":")) return selectionRangeStr;
  const anchor = parseCellCoordString(selectedCoord) ?? { row: 1, col: 0 };
  return `${buildCellCoordString(anchor.row, anchor.col)}:${buildCellCoordString(anchor.row + 4, anchor.col + 3)}`;
}

export function applyFocusedFloatingObjectStyling(
  sheet: EtWorksheetData,
  focusedKind: EtFloatingObjectKind | "slicer" | null,
  norm: string,
  payloadValue?: string
): boolean {
  if (!focusedKind || focusedKind === "slicer" || focusedKind === "chart") return false;
  const objs = sheet.runtimeObjects?.floatingObjects;
  if (!objs || objs.length === 0) return false;
  const target = objs[objs.length - 1];
  if (norm === "bold") { target.isBold = !target.isBold; return true; }
  if (norm.includes("fontcolor") && payloadValue) { target.textColor = payloadValue; return true; }
  if ((norm.includes("fill") || norm.includes("shading")) && payloadValue) { target.fillColor = payloadValue; return true; }
  if (norm === "fontsize" && payloadValue) {
    const pt = Number.parseFloat(payloadValue);
    if (!Number.isNaN(pt) && pt > 0) target.fontSizePt = pt;
    return true;
  }
  if (norm.includes("alignleft")) { target.align = "left"; return true; }
  if (norm.includes("aligncenter")) { target.align = "center"; return true; }
  if (norm.includes("alignright")) { target.align = "right"; return true; }
  return false;
}

export function applyStructuredTableCellStyling(
  td: HTMLTableCellElement,
  rowNumber: number,
  colIdx: number,
  coord: string,
  sheet: EtWorksheetData
): void {
  const tables = sheet.runtimeObjects?.tables;
  if (!tables || tables.length === 0) return;
  for (const tbl of tables) {
    if (!isCoordInsideRangeString(coord, tbl.range)) continue;
    const parts = tbl.range.toUpperCase().split(":");
    const pStart = parseCellCoordString(parts[0] ?? "");
    const pEnd = parseCellCoordString(parts[1] ?? parts[0] ?? "");
    if (!pStart || !pEnd) continue;
    const minRow = Math.min(pStart.row, pEnd.row);
    const maxRow = Math.max(pStart.row, pEnd.row);
    if (tbl.hasHeaderRow && rowNumber === minRow) {
      td.style.background = "#2563eb";
      td.style.color = "#ffffff";
      td.style.fontWeight = "700";
    } else if (tbl.hasTotalRow && rowNumber === maxRow) {
      td.style.background = "#eff6ff";
      td.style.fontWeight = "700";
      td.style.borderTop = "1px solid #2563eb";
      td.style.borderBottom = "3px double #1e40af";
      if (colIdx === Math.min(pStart.col, pEnd.col) && !sheet.cells[coord]) {
        td.textContent = isEnglishLocale() ? "Total" : "总计";
      }
    } else if (tbl.bandedRows && (rowNumber - minRow) % 2 === 1 && !sheet.styles[coord]?.bgColor) {
      td.style.background = "#f1f5f9";
    }
    break;
  }
}

export function extractFormulaReferencedCoords(formulaRaw: string): string[] {
  if (!formulaRaw.startsWith("=")) return [];
  const refs = new Set<string>();
  const rangePattern = /\b([A-Za-z]{1,3}\d+)(?::([A-Za-z]{1,3}\d+))?\b/g;
  for (const match of formulaRaw.slice(1).matchAll(rangePattern)) {
    const p1 = parseCellCoordString(match[1].toUpperCase());
    const p2 = match[2] ? parseCellCoordString(match[2].toUpperCase()) : p1;
    if (!p1 || !p2) continue;
    for (let rowNum = Math.min(p1.row, p2.row); rowNum <= Math.max(p1.row, p2.row); rowNum += 1) {
      for (let colNum = Math.min(p1.col, p2.col); colNum <= Math.max(p1.col, p2.col); colNum += 1) {
        refs.add(buildCellCoordString(rowNum, colNum));
      }
    }
  }
  return Array.from(refs);
}

export function handleFormulaTraceAndEvalCommands(
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  norm: string,
  allSheetsMap?: Record<string, Record<string, string>>
): boolean {
  const runtime = ensureWorksheetRuntimeObjects(sheet);
  const curCoord = state.selectedCoord.toUpperCase();
  if (norm.includes("traceprecedents") || norm.includes("showprecedents")) {
    const refs = extractFormulaReferencedCoords(sheet.cells[curCoord] ?? "");
    runtime.traceArrows = refs.map((src) => ({ fromCoord: src, toCoord: curCoord }));
    return true;
  }
  if (norm.includes("tracedependents") || norm.includes("showdependents")) {
    const arrows: Array<{ fromCoord: string; toCoord: string }> = [];
    for (const [cellKey, rawExpr] of Object.entries(sheet.cells)) {
      if (extractFormulaReferencedCoords(rawExpr).includes(curCoord)) {
        arrows.push({ fromCoord: curCoord, toCoord: cellKey.toUpperCase() });
      }
    }
    runtime.traceArrows = arrows;
    return true;
  }
  if (norm.includes("removearrows") || norm.includes("cleararrows") || norm === "removeprecedents" || norm === "removedependents") {
    runtime.traceArrows = [];
    return true;
  }
  if (norm === "revaluateformula" || norm === "evaluateformula") {
    openEvaluateFormulaStepDialog(curCoord, sheet.cells, allSheetsMap);
    return true;
  }
  if (norm === "data_hilightrepeatitems" || norm === "highlightduplicates") {
    runtime.conditionalRules.push({
      id: `dup-${Date.now()}`,
      range: `${buildCellCoordString(1, 0)}:${buildCellCoordString(200, 25)}`,
      mode: "duplicate",
      barColor: "#ef4444"
    });
    return true;
  }
  return false;
}

function escapeEvalDialogHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function openEvaluateFormulaStepDialog(
  coord: string,
  cells: Record<string, string>,
  allSheetsMap?: Record<string, Record<string, string>>
): void {
  const en = isEnglishLocale();
  const rawExpr = cells[coord] ?? "";
  const finalVal = evaluateFormulaCellWithAst(coord, cells, false, 0, allSheetsMap);
  const refs = extractFormulaReferencedCoords(rawExpr);
  const refSteps = refs
    .map((ref) => {
      const refVal = evaluateFormulaCellWithAst(ref, cells, false, 0, allSheetsMap) || "0";
      return `<li><code>${escapeEvalDialogHtml(ref)}</code> = <b>${escapeEvalDialogHtml(refVal)}</b></li>`;
    })
    .join("");
  const emptyLabel = en ? "(Constant / Blank)" : "(常量/空)";
  const precLabel = en ? "Precedent references:" : "前导引用展开：";
  const safeCoord = escapeEvalDialogHtml(coord);
  showNativeDialogModal(
    en ? `Evaluate Formula — ${safeCoord}` : `公式求值器 — ${safeCoord}`,
    `<div style="font-size:13px;line-height:1.6;">
      <p>${en ? "Evaluation:" : "当前表达式："} <code>${escapeEvalDialogHtml(rawExpr || emptyLabel)}</code></p>
      ${refSteps ? `<p>${precLabel}</p><ul style="margin:4px 0 8px 18px;">${refSteps}</ul>` : ""}
      <p>${en ? "Result:" : "求值结果："} <strong style="color:#2563eb;">${escapeEvalDialogHtml(finalVal)}</strong></p>
    </div>`
  );
}

export { removeWorksheetSubtotalsInRange, type IEtSubtotalOptions };

export function executeWorksheetSubtotalInsertion(
  sheet: EtWorksheetData,
  rect: EtNormalizedRect,
  state?: EtSpreadsheetState,
  options?: IEtSubtotalOptions
): void {
  runWorksheetSubtotalCore(sheet, rect, state, options);
}

function handleTableAndPivotBusSync(state: EtSpreadsheetState, sheet: EtWorksheetData, norm: string): boolean {
  const runtime = ensureWorksheetRuntimeObjects(sheet);
  if (norm === "ptrefresh" || norm === "ptrefreshdata" || norm === "ptrefreshall" || norm === "pivottablerefresh") {
    if (sheet.isProtected && runtime.pivotTables.some((pt) => isPivotTargetRangeProtectedLocked(sheet, pt.targetRange))) {
      showCommandExecutionToast(isEnglishLocale() ? "PivotTable range is protected" : "透视表所在单元格区域受保护，禁止刷新");
      return true;
    }
    for (const pt of runtime.pivotTables) {
      pt.targetRange = materializePivotTableIntoSheet(state, sheet, pt, pt.targetRange.split(":")[0] || "A1");
    }
    return true;
  }
  if (norm === "converttorange" || norm === "tableconverttorange") {
    if (sheet.isProtected) return false;
    runtime.tables = runtime.tables.filter((tbl) => !isCoordInsideRangeString(state.selectedCoord, tbl.range));
    return true;
  }
  if (norm === "headerrow" || norm === "tableheaderrow") {
    const tbl = runtime.tables.find((tItem) => isCoordInsideRangeString(state.selectedCoord, tItem.range)) ?? runtime.tables[0];
    if (tbl) tbl.hasHeaderRow = !tbl.hasHeaderRow;
    return true;
  }
  if (norm === "bandedrows" || norm === "tablerowbanded" || norm === "totalrow" || norm === "tabletotalrow") {
    const tbl = runtime.tables[0];
    if (tbl) {
      if (norm.includes("banded")) tbl.bandedRows = !tbl.bandedRows;
      else tbl.hasTotalRow = !tbl.hasTotalRow;
    }
    return true;
  }
  return false;
}

export function handleLayoutDataAndTableBusSync(
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  rect: EtNormalizedRect,
  norm: string,
  payloadValue?: string
): boolean {
  const runtime = ensureWorksheetRuntimeObjects(sheet);
  if (norm === "orientation_portrait" || norm === "orientation_landscape" || norm.includes("pageorientation")) {
    const isLand = norm.includes("landscape") || (payloadValue ?? "").toLowerCase().includes("landscape");
    const nextOrient = isLand ? "landscape" : "portrait";
    ensureSheetPrintSetup(sheet).orientation = nextOrient;
    runtime.printSettings = { ...(runtime.printSettings ?? { orientation: nextOrient, pageSize: "A4", zoomPercent: 100, printGridlines: false }), orientation: nextOrient, pageBreakPreview: true } as NonNullable<typeof runtime.printSettings>;
    runtime.pageBreakPreview = true;
    return true;
  }
  if (norm.includes("insertwatermark") || (norm.includes("watermark") && !norm.includes("delete") && !norm.includes("remove"))) {
    runtime.watermarkText = payloadValue || (isEnglishLocale() ? "CONFIDENTIAL" : "内部资料");
    return true;
  }
  if (norm.includes("deletewatermark") || norm.includes("removewatermark")) { runtime.watermarkText = undefined; return true; }
  if (norm === "normal" || norm === "normalview" || norm === "viewnormal") { runtime.pageBreakPreview = false; return true; }
  if (norm.includes("pagebreakpreview")) { runtime.pageBreakPreview = !runtime.pageBreakPreview; return true; }
  if (handleTableAndPivotBusSync(state, sheet, norm)) return true;
  return handleDataSubtotalAndOutlineSync(state, sheet, rect, norm, payloadValue);
}

function toggleOutlineDetailRows(sheet: EtWorksheetData, rect: EtNormalizedRect, shouldHide: boolean): void {
  const runtime = ensureWorksheetRuntimeObjects(sheet);
  sheet.hiddenRows = sheet.hiddenRows ?? {};
  const targetGroups = runtime.groupedRowRanges?.length
    ? runtime.groupedRowRanges
    : [{ startRow: rect.minRow, endRow: rect.maxRow, collapsed: false }];
  for (const grp of targetGroups) {
    grp.collapsed = shouldHide;
    for (let rowNum = grp.startRow; rowNum <= grp.endRow; rowNum += 1) {
      if (shouldHide) sheet.hiddenRows[rowNum] = true;
      else delete sheet.hiddenRows[rowNum];
    }
  }
}

function handleDataSubtotalAndOutlineSync(
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  rect: EtNormalizedRect,
  norm: string,
  payloadValue?: string
): boolean {
  const runtime = ensureWorksheetRuntimeObjects(sheet);
  if (norm === "removesubtotal" || norm === "removesubtotals" || norm === "clearsubtotals" || (norm.includes("subtotal") && (payloadValue ?? "").trim().toLowerCase() === "remove")) {
    if (sheet.isProtected) {
      showCommandExecutionToast(isEnglishLocale() ? "Sheet is protected; cannot remove subtotals" : "工作表已受保护，无法删除分类汇总");
      return true;
    }
    removeWorksheetSubtotalsInRange(sheet, undefined, state);
    return true;
  }
  if (norm === "rsubtotals" || norm === "subtotals") {
    if (sheet.isProtected) {
      showCommandExecutionToast(isEnglishLocale() ? "Sheet is protected; cannot insert subtotals" : "工作表已受保护，无法执行分类汇总");
      return true;
    }
    const fnNum = payloadValue ? Number.parseInt(payloadValue, 10) : Number.NaN;
    const opts: IEtSubtotalOptions | undefined = Number.isFinite(fnNum) && fnNum >= 1 && fnNum <= 11 ? { functionCode: fnNum } : undefined;
    executeWorksheetSubtotalInsertion(sheet, rect, state, opts);
    return true;
  }
  if (norm === "datagroup" || norm === "group") {
    runtime.groupedRowRanges = runtime.groupedRowRanges ?? [];
    runtime.groupedRowRanges.push({ startRow: rect.minRow, endRow: rect.maxRow, collapsed: false });
    return true;
  }
  if (norm.includes("ungroup")) {
    runtime.groupedRowRanges = [];
    return true;
  }
  if (norm === "rhidedetail" || norm === "hidedetail" || norm === "rshowdetail" || norm === "showdetail") {
    toggleOutlineDetailRows(sheet, rect, norm.includes("hide"));
    return true;
  }
  return false;
}

export function buildSheetWatermarkAndTraceOverlays(
  viewport: HTMLElement,
  tableEl: HTMLTableElement,
  sheet: EtWorksheetData
): void {
  const runtime = sheet.runtimeObjects;
  if (!runtime) return;
  if (runtime.watermarkText) {
    const wm = Object.assign(document.createElement("div"), {
      className: "et-sheet-watermark",
      textContent: runtime.watermarkText
    });
    viewport.appendChild(wm);
  }
  if (!runtime.traceArrows || runtime.traceArrows.length === 0) return;
  window.requestAnimationFrame(() => {
    const svgNS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("class", "et-trace-arrows-svg");
    svg.style.cssText = "position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:9;";
    const hostRect = tableEl.getBoundingClientRect();
    for (const edge of runtime.traceArrows ?? []) {
      const fromTd = tableEl.querySelector<HTMLElement>(`td[data-coord="${edge.fromCoord}"]`);
      const toTd = tableEl.querySelector<HTMLElement>(`td[data-coord="${edge.toCoord}"]`);
      if (!fromTd || !toTd) continue;
      const r1 = fromTd.getBoundingClientRect();
      const r2 = toTd.getBoundingClientRect();
      const line = document.createElementNS(svgNS, "line");
      line.setAttribute("x1", String(Math.round(r1.left - hostRect.left + r1.width / 2)));
      line.setAttribute("y1", String(Math.round(r1.top - hostRect.top + r1.height / 2)));
      line.setAttribute("x2", String(Math.round(r2.left - hostRect.left + r2.width / 2)));
      line.setAttribute("y2", String(Math.round(r2.top - hostRect.top + r2.height / 2)));
      line.setAttribute("stroke", "#2563eb");
      line.setAttribute("stroke-width", "2");
      svg.appendChild(line);
    }
    const parentScroll = tableEl.parentElement;
    if (parentScroll) {
      parentScroll.style.position = "relative";
      parentScroll.appendChild(svg);
    }
  });
}

const FALLBACK_SC_TO_TC: Readonly<Record<string, string>> = {
  销: "銷", 售: "售", 统: "統", 计: "計", 额: "額", 区: "區", 域: "域", 华: "華", 东: "東",
  总: "總", 财: "財", 务: "務", 测: "測", 数: "數", 据: "據", 重: "重", 点: "點", 标: "標", 准: "準", 实: "實", 际: "際"
};

function convertEtCellTextScTc(raw: string, dir: "sc2tc" | "tc2sc"): string {
  if (!raw || raw.startsWith("=")) return raw;
  const official = convertTextByOfficialWordDic(raw, dir, true);
  if (official.changedCount > 0) return official.convertedText;
  const map: Record<string, string> = {};
  for (const [sc, tc] of Object.entries(FALLBACK_SC_TO_TC)) {
    if (dir === "sc2tc") map[sc] = tc;
    else map[tc] = sc;
  }
  return Array.from(raw).map((ch) => map[ch] ?? ch).join("");
}

function handleSparklineOrDropdownBusCmd(
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  coords: string[],
  norm: string,
  payloadValue: string | undefined,
  onRaiseTabs: (tabs: string[]) => void,
  onRefresh: () => void
): boolean {
  const runtime = ensureWorksheetRuntimeObjects(sheet);
  if (norm === "rinsertdropdownlist" || norm === "insertdropdownlist") {
    const defaultFormula = isEnglishLocale() ? "Key Region,Standard,Watchlist" : "重点区域,标准区域,待观察";
    for (const coordItem of coords) {
      runtime.validationRules[coordItem] ??= { type: "LIST", formula1: defaultFormula, allowBlank: true, errorStyle: "STOP" };
    }
    openDataValidationDialog(sheet, coords, onRefresh);
    return true;
  }
  if (norm === "clearselectedsparkline" || norm === "clearsparklinegroup") {
    if (norm === "clearsparklinegroup") runtime.sparklines = {};
    else for (const coordItem of coords) delete runtime.sparklines[coordItem];
    return true;
  }
  if (norm === "sparkline" || norm === "sparkcolumn" || norm === "sparkwinloss" || norm === "rb_sparks_02" || norm.startsWith("insertsparkline")) {
    const pos = parseCellCoordString(state.selectedCoord) ?? { row: 2, col: 4 };
    const srcRange = payloadValue && payloadValue.includes(":")
      ? payloadValue.toUpperCase()
      : pos.col >= 3 ? `${buildCellCoordString(pos.row, 1)}:${buildCellCoordString(pos.row, pos.col - 1)}` : "B2:D2";
    const kind = norm.includes("column") ? "column" : norm.includes("winloss") ? "win_loss" : "line";
    runtime.sparklines[state.selectedCoord] = { kind, sourceRange: srcRange, color: "#2563eb" };
    onRaiseTabs(mapObjectKindToContextualTabs("sparkline"));
    return true;
  }
  return false;
}

export function handleEtBusIslandBridgeCommands(
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  coords: string[],
  norm: string,
  payloadValue: string | undefined,
  onRaiseTabs: (tabs: string[]) => void,
  onRefresh: () => void
): boolean {
  if (handleSparklineOrDropdownBusCmd(state, sheet, coords, norm, payloadValue, onRaiseTabs, onRefresh)) return true;
  if (norm === "docersymbol" || norm === "insertsymbol") {
    const sym = payloadValue && payloadValue.length <= 4 ? payloadValue : "✓";
    sheet.cells[state.selectedCoord] = `${sheet.cells[state.selectedCoord] ?? ""}${sym}`;
    return true;
  }
  if (norm === "rnamepaste" || norm === "pasteinname") {
    const firstName = Object.keys(state.definedNames ?? {})[0];
    if (firstName) sheet.cells[state.selectedCoord] = `=${firstName}`;
    else showCommandExecutionToast(isEnglishLocale() ? "No defined names in the current workbook" : "当前工作簿暂无已定义名称");
    return true;
  }
  if (norm.includes("translatetotraditional") || norm.includes("translatetosimplified")) {
    void ensureTcscAndSpellLoaded();
    const dir = norm.includes("traditional") ? "sc2tc" : "tc2sc";
    for (const coordItem of coords) {
      if (sheet.cells[coordItem]) sheet.cells[coordItem] = convertEtCellTextScTc(sheet.cells[coordItem], dir);
    }
    return true;
  }
  return false;
}

export function resolveContextExtraMenuItemsForCell(
  sheet: EtWorksheetData,
  coord: string
): Array<{ cmdId: string; label: string }> | undefined {
  const runtime = sheet.runtimeObjects;
  if (!runtime) return undefined;
  const en = isEnglishLocale();
  if (runtime.pivotTables.some((pt) => isCoordInsideRangeString(coord, pt.targetRange))) {
    return [
      { cmdId: "PTRefresh", label: en ? "Refresh PivotTable" : "刷新数据透视表" },
      { cmdId: "PivotTableShowFieldList", label: en ? "Show Field List" : "显示字段列表" }
    ];
  }
  if (runtime.tables.some((tbl) => isCoordInsideRangeString(coord, tbl.range))) {
    return [
      { cmdId: "TotalRow", label: en ? "Toggle Total Row" : "切换表格汇总行" },
      { cmdId: "BandedRows", label: en ? "Toggle Banded Rows" : "切换镶边行" }
    ];
  }
  return undefined;
}
