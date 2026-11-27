/**
 * 电子表格 (ET) 画布运行态可视化挂件与剪贴板事件绑定器
 * 承载 Layer 1 数据条/色阶/图标集/迷你图 SVG、数据有效性下拉框、切片器/浮动对象卡片与跨应用剪贴板监听
 */

import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { isEnglishLocale, t } from "../i18n";
import type { IEtCellVisualOverlay } from "./EtCanvasEngineBridge";
import {
  applyInterchangeGridToSheet,
  buildRichClipboardPayloadFromRange,
  convertPlainClipboardTextToGrid,
  parseHtmlClipboardToGrid
} from "./EtClipboardRichInterop";
import {
  getActiveClipboardAnts,
  isSheetRangeLockedByProtection,
  pasteClipboardIntoSheet,
  setExternalClipboardAnts,
  syncExternalCellsToInternalClipboard
} from "./EtWorksheetActions";
import {
  lookupWorksheetValidationRule,
  mapObjectKindToContextualTabs,
  type EtFloatingObjectKind,
  type IEtRuntimeFloatingObject,
  type IEtRuntimeSlicerEntry,
  type IEtRuntimeSparklineEntry
} from "./EtContextualTabActivator";
import {
  buildCellCoordString,
  evaluateAdhocFormulaExpression,
  evaluateFormulaCellWithAst,
  lookupDefinedNameExpression,
  parseCellCoordString
} from "./EtFormulaEvaluator";
import {
  isFormulaLikeListValidationExpr,
  isQuotedStaticValidationList
} from "./EtXlsxValidationAndCfCodec";
import {
  isEtCellEditLockedBySessionRole,
  type EtSpreadsheetState,
  type EtWorksheetData
} from "./EtSpreadsheetCanvas";

export interface EtWidgetMutationHooks {
  onBeforeMutate?: () => void;
  onMutate?: () => void;
}

export function applyVisualOverlayToCellTd(
  td: HTMLTableCellElement,
  formattedText: string,
  overlay: IEtCellVisualOverlay
): void {
  if (overlay.colorScaleBg) td.style.background = overlay.colorScaleBg;
  if (overlay.highlightBg) td.style.background = overlay.highlightBg;
  if (overlay.highlightTextColor) td.style.color = overlay.highlightTextColor;

  if (overlay.dataBarPercent === undefined && !overlay.iconBadge) {
    td.textContent = formattedText;
    return;
  }
  td.textContent = "";
  if (overlay.dataBarPercent !== undefined && overlay.dataBarPercent > 0) {
    const barEl = Object.assign(document.createElement("span"), { className: "et-cond-databar" });
    barEl.style.cssText = `position:absolute;left:2px;top:2px;bottom:2px;width:${Math.min(96, overlay.dataBarPercent)}%;background:${overlay.dataBarColor ?? "#3b82f6"};opacity:0.28;border-radius:2px;pointer-events:none;`;
    td.appendChild(barEl);
  }
  const contentSpan = Object.assign(document.createElement("span"), { className: "et-cell-overlay-text" });
  contentSpan.style.cssText = "position:relative;z-index:1;display:inline-flex;align-items:center;gap:4px;";
  if (overlay.iconBadge) {
    const iconSpan = Object.assign(document.createElement("span"), {
      className: "et-cond-icon",
      textContent: overlay.iconBadge
    });
    iconSpan.style.fontSize = "10px";
    contentSpan.appendChild(iconSpan);
  }
  contentSpan.appendChild(document.createTextNode(formattedText));
  td.appendChild(contentSpan);
}

function buildSparklineSvgMarkup(spark: IEtRuntimeSparklineEntry, values: number[]): string {
  const strokeCol = spark.color || "#2563eb";
  const minVal = Math.min(...values);
  const maxVal = Math.max(...values);
  const span = Math.max(1, maxVal - minVal);
  if (spark.kind === "column") {
    const barW = Math.max(3, Math.floor(68 / values.length) - 2);
    const rects = values.map((val, idx) => {
      const posX = Math.round(4 + idx * (72 / values.length));
      const barH = Math.max(2, Math.round((Math.abs(val - Math.min(0, minVal)) / Math.max(1, maxVal - Math.min(0, minVal))) * 16));
      const fill = val < 0 ? "#dc2626" : strokeCol;
      return `<rect x="${posX}" y="${18 - barH}" width="${barW}" height="${barH}" fill="${fill}" rx="1"/>`;
    });
    return `<svg width="80" height="20" viewBox="0 0 80 20" data-spark-kind="column" style="display:block;">${rects.join("")}</svg>`;
  }
  if (spark.kind === "win_loss") {
    const barW = Math.max(3, Math.floor(68 / values.length) - 2);
    const rects = values.map((val, idx) => {
      if (val === 0) return "";
      const posX = Math.round(4 + idx * (72 / values.length));
      const posY = val > 0 ? 2 : 11;
      const fill = val > 0 ? strokeCol : "#dc2626";
      return `<rect x="${posX}" y="${posY}" width="${barW}" height="7" fill="${fill}" rx="1"/>`;
    });
    return `<svg width="80" height="20" viewBox="0 0 80 20" data-spark-kind="win_loss" style="display:block;">${rects.join("")}</svg>`;
  }
  const points = values
    .map((val, idx) => `${Math.round((idx / (values.length - 1)) * 72 + 4)},${Math.round(18 - ((val - minVal) / span) * 14)}`)
    .join(" ");
  return `<svg width="80" height="20" viewBox="0 0 80 20" data-spark-kind="line" style="display:block;"><polyline fill="none" stroke="${strokeCol}" stroke-width="1.6" points="${points}"/></svg>`;
}

export function appendInlineSparklineSvgIfPresent(
  td: HTMLTableCellElement,
  coord: string,
  sheet: EtWorksheetData,
  allSheetsMap?: Record<string, Record<string, string>>
): void {
  const spark: IEtRuntimeSparklineEntry | undefined = sheet.runtimeObjects?.sparklines[coord];
  if (!spark) return;
  const parts = spark.sourceRange.toUpperCase().split(":");
  const p1 = parseCellCoordString(parts[0] ?? "");
  const p2 = parseCellCoordString(parts[1] ?? parts[0] ?? "");
  if (!p1 || !p2) return;
  const values: number[] = [];
  for (let i = Math.min(p1.row, p2.row); i <= Math.max(p1.row, p2.row); i += 1) {
    for (let j = Math.min(p1.col, p2.col); j <= Math.max(p1.col, p2.col); j += 1) {
      const numVal = Number.parseFloat(evaluateFormulaCellWithAst(buildCellCoordString(i, j), sheet.cells, false, 0, allSheetsMap));
      if (!Number.isNaN(numVal)) values.push(numVal);
    }
  }
  if (values.length < 2) return;
  const svgWrap = document.createElement("span");
  svgWrap.className = "et-sparkline-host";
  svgWrap.innerHTML = buildSparklineSvgMarkup(spark, values);
  td.prepend(svgWrap);
}

function collectListItemsFromEvaluatedValue(
  rawExpr: string,
  sheet: EtWorksheetData,
  allSheetsMap?: Record<string, Record<string, string>>,
  definedNames?: Readonly<Record<string, string>>
): string[] {
  const evaluated = evaluateAdhocFormulaExpression(rawExpr, sheet.cells, allSheetsMap, definedNames, {
    currentSheetName: sheet.sheetName
  });
  if (typeof evaluated === "string" && evaluated.startsWith("#")) return [];
  const flatItems = Array.isArray(evaluated)
    ? evaluated.flatMap((rowOrItem) => (Array.isArray(rowOrItem) ? rowOrItem : [rowOrItem]))
    : [evaluated];
  const collected: string[] = [];
  for (const scalarItem of flatItems) {
    if (scalarItem === "" || (typeof scalarItem === "string" && scalarItem.startsWith("#"))) continue;
    const textVal = typeof scalarItem === "boolean"
      ? (scalarItem ? "TRUE" : "FALSE")
      : String(scalarItem).trim();
    if (textVal) collected.push(textVal);
  }
  return collected;
}

export function resolveListValidationOptions(
  formula1Raw: string | undefined,
  sheet: EtWorksheetData,
  allSheetsMap?: Record<string, Record<string, string>>,
  definedNames?: Readonly<Record<string, string>>
): string[] {
  const raw = (formula1Raw ?? "").trim();
  if (!raw) return [];
  if (isQuotedStaticValidationList(raw)) {
    const innerLiteral = raw.slice(1, -1).replace(/""/g, '"');
    return innerLiteral.split(",").map((seg) => seg.trim()).filter((seg) => seg.length > 0);
  }
  const bareExpr = raw.replace(/^=/, "").trim();
  const hasNamedMatch = lookupDefinedNameExpression(definedNames, bareExpr, sheet.sheetName) !== undefined;
  if (isFormulaLikeListValidationExpr(raw) || hasNamedMatch) {
    return collectListItemsFromEvaluatedValue(raw, sheet, allSheetsMap, definedNames);
  }
  return raw.split(",").map((seg) => seg.trim()).filter((seg) => seg.length > 0);
}

function isEtRuntimeWidgetMutationLocked(sheet?: EtWorksheetData): boolean {
  if (isEtCellEditLockedBySessionRole()) {
    showCommandExecutionToast(isEnglishLocale() ? "Read-only permission; cannot modify worksheet" : "当前为只读权限，无法修改工作表");
    return true;
  }
  if (sheet?.isProtected) {
    showCommandExecutionToast(isEnglishLocale() ? "Sheet is protected; cannot modify cells" : "工作表已受保护，无法修改单元格");
    return true;
  }
  return false;
}

function isEtRuntimeCellValidationWriteLocked(sheet: EtWorksheetData, coord: string): boolean {
  if (isEtCellEditLockedBySessionRole()) {
    showCommandExecutionToast(isEnglishLocale() ? "Read-only permission; cannot modify worksheet" : "当前为只读权限，无法修改工作表");
    return true;
  }
  if (sheet.isProtected && sheet.styles?.[coord]?.isLocked !== false) {
    showCommandExecutionToast(isEnglishLocale() ? "Cell is locked on protected sheet" : "工作表已受保护，无法修改锁定的单元格");
    return true;
  }
  return false;
}

export function appendValidationDropdownIfPresent(
  td: HTMLTableCellElement,
  coord: string,
  sheet: EtWorksheetData,
  onPickOption: (coord: string, pickedVal: string) => void,
  allSheetsMap?: Record<string, Record<string, string>>,
  mutationHooks?: EtWidgetMutationHooks,
  definedNames?: Readonly<Record<string, string>>
): void {
  const rule = lookupWorksheetValidationRule(sheet, coord);
  if (!rule || rule.type !== "LIST" || rule.showDropDown === false) return;
  const options = resolveListValidationOptions(rule.formula1, sheet, allSheetsMap, definedNames);
  if (options.length === 0) return;

  const selBtn = Object.assign(document.createElement("select"), { className: "et-dv-dropdown" });
  selBtn.style.cssText =
    "position:absolute;right:2px;top:2px;width:18px;height:18px;font-size:10px;border:1px solid #cbd5e1;border-radius:2px;background:#f8fafc;cursor:pointer;";
  selBtn.appendChild(Object.assign(document.createElement("option"), { value: "", textContent: "▾" }));
  for (const optVal of options) {
    selBtn.appendChild(Object.assign(document.createElement("option"), { value: optVal, textContent: optVal }));
  }
  selBtn.addEventListener("mousedown", (ev) => ev.stopPropagation());
  selBtn.addEventListener("click", (ev) => ev.stopPropagation());
  selBtn.addEventListener("change", () => {
    if (isEtRuntimeCellValidationWriteLocked(sheet, coord)) {
      selBtn.value = "";
      return;
    }
    const picked = selBtn.value;
    if (!picked) return;
    mutationHooks?.onBeforeMutate?.();
    onPickOption(coord, picked);
    mutationHooks?.onMutate?.();
  });
  td.appendChild(selBtn);
}

function resolveSlicerColumnIndex(sheet: EtWorksheetData, slicer: IEtRuntimeSlicerEntry): number {
  const targetField = slicer.field.trim();
  if (!targetField) return 0;
  for (const [coord, val] of Object.entries(sheet.cells)) {
    const pos = parseCellCoordString(coord);
    if (pos && pos.row === 1 && val.trim() === targetField) {
      return pos.col;
    }
  }
  return 0;
}

function isSlicerActionBlockedByProtection(sheet: EtWorksheetData, slicer: IEtRuntimeSlicerEntry, colIdx: number): boolean {
  if (!sheet.isProtected) return false;
  const anchorUpper = slicer.anchorCoord.trim().toUpperCase();
  if (sheet.styles?.[anchorUpper]?.isLocked !== false && sheet.styles?.[slicer.anchorCoord]?.isLocked !== false) {
    return true;
  }
  for (const coord of Object.keys(sheet.cells)) {
    const pos = parseCellCoordString(coord);
    if (pos && pos.col === colIdx && pos.row >= 2 && sheet.styles?.[coord]?.isLocked !== false) {
      return true;
    }
  }
  return false;
}

function createSingleSlicerCardElement(
  sheet: EtWorksheetData,
  slicer: IEtRuntimeSlicerEntry,
  onRaiseContextTabs: (tabIds: string[], kind: EtFloatingObjectKind | "slicer") => void,
  onFilterBySlicer: (colIndex: number, hiddenValues: Set<string>) => void
): HTMLElement {
  const card = Object.assign(document.createElement("div"), { className: "et-slicer-card" });
  card.style.cssText =
    "background:#ffffff;border:1px solid #93c5fd;border-radius:6px;padding:8px;box-shadow:0 4px 12px rgba(15,23,42,0.08);min-width:136px;font-size:12px;";
  const titleEl = Object.assign(document.createElement("div"), { textContent: `🎛️ ${slicer.caption}` });
  titleEl.style.cssText = "font-weight:600;margin-bottom:6px;color:#1e40af;cursor:pointer;";
  card.addEventListener("click", () => onRaiseContextTabs(mapObjectKindToContextualTabs("slicer"), "slicer"));
  card.appendChild(titleEl);
  const boundColIndex = resolveSlicerColumnIndex(sheet, slicer);
  for (const opt of slicer.options) {
    const isSelected = slicer.selectedValues.includes(opt);
    const pill = Object.assign(document.createElement("button"), { type: "button", textContent: opt });
    pill.style.cssText = `display:block;width:100%;text-align:left;margin-bottom:3px;padding:3px 6px;border-radius:3px;border:1px solid #cbd5e1;cursor:pointer;background:${isSelected ? "#dbeafe" : "#f8fafc"};`;
    pill.addEventListener("click", (ev) => {
      ev.stopPropagation();
      if (isSlicerActionBlockedByProtection(sheet, slicer, boundColIndex)) {
        showCommandExecutionToast(t("et.sheets.protectedCannotModifyToast", { sheetName: sheet.sheetName }));
        return;
      }
      if (isSelected && slicer.selectedValues.length > 1) {
        slicer.selectedValues = slicer.selectedValues.filter((item) => item !== opt);
      } else if (!isSelected) {
        slicer.selectedValues.push(opt);
      }
      const hiddenSet = new Set(slicer.options.filter((cand) => !slicer.selectedValues.includes(cand)));
      onRaiseContextTabs(mapObjectKindToContextualTabs("slicer"), "slicer");
      onFilterBySlicer(boundColIndex, hiddenSet);
    });
    card.appendChild(pill);
  }
  return card;
}

function startPictureMoveSession(
  downEv: MouseEvent,
  box: HTMLElement,
  obj: IEtRuntimeFloatingObject,
  sheet?: EtWorksheetData,
  hooks?: EtWidgetMutationHooks
): void {
  if (isEtRuntimeWidgetMutationLocked(sheet)) return;
  const [startX, startY, origX, origY] = [downEv.clientX, downEv.clientY, obj.leftPx ?? 140, obj.topPx ?? 96];
  let hasMoved = false;
  const onMove = (moveEv: MouseEvent): void => {
    const deltaX = moveEv.clientX - startX;
    const deltaY = moveEv.clientY - startY;
    if (!hasMoved && Math.abs(deltaX) < 1 && Math.abs(deltaY) < 1) return;
    if (!hasMoved) { hasMoved = true; hooks?.onBeforeMutate?.(); }
    obj.leftPx = Math.max(8, origX + deltaX);
    obj.topPx = Math.max(8, origY + deltaY);
    box.style.left = `${obj.leftPx}px`;
    box.style.top = `${obj.topPx}px`;
  };
  const onUp = (): void => {
    window.removeEventListener("mousemove", onMove);
    window.removeEventListener("mouseup", onUp);
    if (hasMoved) hooks?.onMutate?.();
  };
  window.addEventListener("mousemove", onMove);
  window.addEventListener("mouseup", onUp);
}

function startPictureResizeSession(
  downEv: MouseEvent,
  box: HTMLElement,
  obj: IEtRuntimeFloatingObject,
  sheet?: EtWorksheetData,
  hooks?: EtWidgetMutationHooks
): void {
  downEv.preventDefault();
  downEv.stopPropagation();
  if (isEtRuntimeWidgetMutationLocked(sheet)) return;
  const [startX, startY, origW, origH] = [downEv.clientX, downEv.clientY, obj.widthPx ?? 220, obj.heightPx ?? 148];
  let hasResized = false;
  const onResize = (moveEv: MouseEvent): void => {
    const deltaX = moveEv.clientX - startX;
    const deltaY = moveEv.clientY - startY;
    if (!hasResized && Math.abs(deltaX) < 1 && Math.abs(deltaY) < 1) return;
    if (!hasResized) { hasResized = true; hooks?.onBeforeMutate?.(); }
    obj.widthPx = Math.max(48, origW + deltaX);
    obj.heightPx = Math.max(36, origH + deltaY);
    box.style.width = `${obj.widthPx}px`;
    box.style.height = `${obj.heightPx}px`;
  };
  const onUp = (): void => {
    window.removeEventListener("mousemove", onResize);
    window.removeEventListener("mouseup", onUp);
    if (hasResized) hooks?.onMutate?.();
  };
  window.addEventListener("mousemove", onResize);
  window.addEventListener("mouseup", onUp);
}

export function bindPictureBoxDragAndResize(
  box: HTMLElement,
  grip: HTMLElement,
  obj: IEtRuntimeFloatingObject,
  onRaiseContextTabs: (tabIds: string[], kind: EtFloatingObjectKind | "slicer") => void,
  sheet?: EtWorksheetData,
  mutationHooks?: EtWidgetMutationHooks
): void {
  box.addEventListener("mousedown", (ev) => {
    if (ev.target === grip) return;
    ev.stopPropagation();
    onRaiseContextTabs(mapObjectKindToContextualTabs("picture"), "picture");
    startPictureMoveSession(ev, box, obj, sheet, mutationHooks);
  });
  grip.addEventListener("mousedown", (ev) => {
    startPictureResizeSession(ev, box, obj, sheet, mutationHooks);
  });
}

function createResizablePictureFloatingNode(
  obj: IEtRuntimeFloatingObject,
  idx: number,
  onRaiseContextTabs: (tabIds: string[], kind: EtFloatingObjectKind | "slicer") => void,
  sheet?: EtWorksheetData,
  mutationHooks?: EtWidgetMutationHooks
): HTMLElement {
  const box = Object.assign(document.createElement("div"), { className: "et-floating-picture-box kind-picture" });
  obj.leftPx = obj.leftPx ?? 140 + idx * 24;
  obj.topPx = obj.topPx ?? 96 + idx * 24;
  obj.widthPx = obj.widthPx ?? 220;
  obj.heightPx = obj.heightPx ?? 148;
  box.style.cssText = `position:absolute;left:${obj.leftPx}px;top:${obj.topPx}px;width:${obj.widthPx}px;height:${obj.heightPx}px;border:1.5px solid #2563eb;border-radius:4px;background:#ffffff;box-shadow:0 4px 12px rgba(15,23,42,0.12);cursor:move;z-index:14;box-sizing:border-box;`;
  const img = Object.assign(document.createElement("img"), { src: obj.imageUrl ?? "", alt: obj.title || "picture", className: "et-floating-picture-img" });
  img.style.cssText = "width:100%;height:100%;object-fit:contain;pointer-events:none;display:block;";
  const grip = Object.assign(document.createElement("span"), { className: "writer-obj-grip grip-se" });
  grip.style.cssText = "position:absolute;right:-5px;bottom:-5px;width:10px;height:10px;background:#2563eb;border:1px solid #fff;cursor:nwse-resize;";
  box.append(img, grip);
  bindPictureBoxDragAndResize(box, grip, obj, onRaiseContextTabs, sheet, mutationHooks);
  return box;
}

export function renderFloatingObjectsAndSlicersOverlay(
  sheet: EtWorksheetData,
  onRaiseContextTabs: (tabIds: string[], kind: EtFloatingObjectKind | "slicer") => void,
  onFilterBySlicer: (colIndex: number, hiddenValues: Set<string>) => void,
  mutationHooks?: EtWidgetMutationHooks
): HTMLElement | null {
  const runtime = sheet.runtimeObjects;
  if (!runtime || (runtime.floatingObjects.length === 0 && runtime.slicers.length === 0)) return null;

  const hostLayer = Object.assign(document.createElement("div"), { className: "et-floating-overlay-host" });
  hostLayer.style.cssText = "position:absolute;inset:0;pointer-events:none;z-index:12;";
  const tray = Object.assign(document.createElement("div"), { className: "et-floating-objects-tray" });
  tray.style.cssText =
    "position:absolute;right:18px;bottom:42px;display:flex;gap:10px;flex-wrap:wrap;z-index:12;max-width:520px;pointer-events:auto;";

  for (const slicer of runtime.slicers) {
    tray.appendChild(createSingleSlicerCardElement(sheet, slicer, onRaiseContextTabs, onFilterBySlicer));
  }

  runtime.floatingObjects.forEach((obj, idx) => {
    if (obj.kind === "picture" && obj.imageUrl) {
      const picNode = createResizablePictureFloatingNode(obj, idx, onRaiseContextTabs, sheet, mutationHooks);
      picNode.style.pointerEvents = "auto";
      hostLayer.appendChild(picNode);
      return;
    }
    const badge = Object.assign(document.createElement("button"), {
      type: "button",
      className: `et-floating-obj-card kind-${obj.kind}`,
      textContent: `${obj.kind === "picture" ? "🖼️" : obj.kind === "equation" ? "∑" : obj.kind === "textbox" ? "📝" : "⬢"} ${obj.title}${obj.payload ? `: ${obj.payload}` : ""}`
    });
    const bgCss = obj.fillColor ?? "#ffffff";
    const colCss = obj.textColor ?? "#0f172a";
    const wtCss = obj.isBold ? "700" : "400";
    const szCss = obj.fontSizePt ? `${obj.fontSizePt}pt` : "12px";
    const alignCss = obj.align ?? "left";
    badge.style.cssText =
      `background:${bgCss};color:${colCss};font-weight:${wtCss};font-size:${szCss};text-align:${alignCss};border:1px solid #cbd5e1;border-radius:6px;padding:6px 10px;box-shadow:0 2px 8px rgba(0,0,0,0.06);cursor:pointer;`;
    badge.addEventListener("click", () => onRaiseContextTabs(mapObjectKindToContextualTabs(obj.kind), obj.kind));
    tray.appendChild(badge);
  });
  if ((tray.childNodes ?? tray.children).length > 0) hostLayer.appendChild(tray);
  return hostLayer;
}

function mirrorRichPayloadToInternalBuffer(
  payload: ReturnType<typeof buildRichClipboardPayloadFromRange>
): void {
  const baseRow = payload.grid.sourceStartRow ?? 1;
  const baseCol = payload.grid.sourceStartCol ?? 0;
  syncExternalCellsToInternalClipboard(
    payload.grid.rowCount,
    payload.grid.colCount,
    payload.grid.cells.map((cellItem) => ({
      rowOffset: cellItem.rowOffset,
      colOffset: cellItem.colOffset,
      sourceRow: cellItem.sourceRow ?? (baseRow + cellItem.rowOffset),
      sourceCol: cellItem.sourceCol ?? (baseCol + cellItem.colOffset),
      rawFormulaOrVal: cellItem.rawTextOrFormula,
      evaluatedVal: cellItem.evaluatedText,
      style: { ...(cellItem.style ?? {}) },
      rowSpan: cellItem.rowSpan,
      colSpan: cellItem.colSpan
    })),
    baseRow,
    baseCol
  );
}

function handleGridCopyOrCutEvent(
  ev: ClipboardEvent,
  sheet: EtWorksheetData,
  rect: { minRow: number; maxRow: number; minCol: number; maxCol: number },
  allSheetsMap: Record<string, Record<string, string>> | undefined,
  isCut: boolean,
  onRefresh: () => void
): void {
  const payload = buildRichClipboardPayloadFromRange(sheet, rect.minRow, rect.maxRow, rect.minCol, rect.maxCol, allSheetsMap);
  mirrorRichPayloadToInternalBuffer(payload);
  setExternalClipboardAnts(sheet.sheetName, rect.minRow, rect.maxRow, rect.minCol, rect.maxCol, isCut);
  if (ev.clipboardData) {
    ev.preventDefault();
    ev.clipboardData.setData("text/plain", payload.tsvText);
    ev.clipboardData.setData("text/html", payload.htmlTable);
  }
  onRefresh();
}

function isGridSessionReadOnlyLocked(checkSessionLocked?: () => boolean): boolean {
  if (isEtCellEditLockedBySessionRole()) return true;
  if (typeof document !== "undefined" && document.body) {
    if (document.body.getAttribute("data-ds-editor-readonly") === "true") return true;
    const roleMode = document.body.dataset.dsRoleMode ?? "";
    if (roleMode === "comment_only" || roleMode === "custom_filter_only" || roleMode === "strict_readonly") return true;
  }
  return Boolean(checkSessionLocked && !document?.body && checkSessionLocked());
}

function handleGridPasteEvent(
  ev: ClipboardEvent,
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  onRefresh: () => void,
  onBeforeMutate?: () => void,
  onAfterMutate?: () => void,
  checkSessionLocked?: () => boolean
): void {
  if ((ev.target as HTMLElement)?.tagName === "INPUT") return;
  if (isGridSessionReadOnlyLocked(checkSessionLocked)) { ev.preventDefault(); return; }
  const htmlData = ev.clipboardData?.getData("text/html") ?? "";
  const plainData = ev.clipboardData?.getData("text/plain") ?? "";
  if (!htmlData && !plainData && !getActiveClipboardAnts()) return;
  ev.preventDefault();
  if (getActiveClipboardAnts()?.isCut) {
    onBeforeMutate?.();
    if (pasteClipboardIntoSheet(sheet, state.selectedCoord, "all", false, state.sheets, state.definedNames)) onAfterMutate?.();
    onRefresh();
    return;
  }
  const grid = (htmlData ? parseHtmlClipboardToGrid(htmlData) : null) ?? convertPlainClipboardTextToGrid(plainData);
  const anchorPos = parseCellCoordString(state.selectedCoord) ?? { row: 1, col: 0 };
  const dstRect = { minRow: anchorPos.row, maxRow: anchorPos.row + Math.max(1, grid.rowCount) - 1, minCol: anchorPos.col, maxCol: anchorPos.col + Math.max(1, grid.colCount) - 1 };
  if (isSheetRangeLockedByProtection(sheet, dstRect)) {
    showCommandExecutionToast(isEnglishLocale() ? "Sheet is protected; cannot paste into locked cells" : "工作表已受保护，无法粘贴到锁定单元格");
    return;
  }
  const allSheetsMap = Object.fromEntries(state.sheets.map((sh) => [sh.sheetName, sh.cells]));
  const count = applyInterchangeGridToSheet(sheet, state.selectedCoord, grid, "all", false, allSheetsMap, state.definedNames, onBeforeMutate);
  if (count < 0) return;
  if (count > 0) onAfterMutate?.();
  showCommandExecutionToast(isEnglishLocale() ? `Pasted ${count} cells from clipboard` : `已从剪贴板粘贴 ${count} 个单元格`);
  onRefresh();
}

export function bindRichClipboardEventsOnGrid(
  scrollWrap: HTMLElement,
  state: EtSpreadsheetState,
  sheet: EtWorksheetData,
  getNormalizedRect: () => { minRow: number; maxRow: number; minCol: number; maxCol: number },
  allSheetsMap: Record<string, Record<string, string>> | undefined,
  onRefresh: () => void,
  onBeforeMutate?: () => void,
  onAfterMutate?: () => void,
  checkSessionLocked?: () => boolean
): void {
  scrollWrap.addEventListener("copy", (ev: ClipboardEvent) => {
    if ((ev.target as HTMLElement)?.tagName === "INPUT") return;
    handleGridCopyOrCutEvent(ev, sheet, getNormalizedRect(), allSheetsMap, false, onRefresh);
  });
  scrollWrap.addEventListener("cut", (ev: ClipboardEvent) => {
    if ((ev.target as HTMLElement)?.tagName === "INPUT") return;
    const selRect = getNormalizedRect();
    if (isGridSessionReadOnlyLocked(checkSessionLocked) || isSheetRangeLockedByProtection(sheet, selRect)) {
      ev.preventDefault();
      if (sheet.isProtected) showCommandExecutionToast(isEnglishLocale() ? "Sheet is protected; cannot cut locked cells" : "工作表已受保护，无法剪切锁定单元格");
      return;
    }
    handleGridCopyOrCutEvent(ev, sheet, selRect, allSheetsMap, true, onRefresh);
  });
  scrollWrap.addEventListener("paste", (ev: ClipboardEvent) => {
    handleGridPasteEvent(ev, state, sheet, onRefresh, onBeforeMutate, onAfterMutate, checkSessionLocked);
  });
}
