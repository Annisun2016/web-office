/**
 * 「选择窗格」任务窗格与「选择」菜单子命令（选择对象、虚框选择表格、选择格式相似的文本）。
 * 控件对象名与译文依据见 docs/writer-provenance.json 的 HomeObjectSelect 条目。
 */

import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { t } from "../i18n";
import {
  clearWriterObjectSelectionOverlays,
  getActiveDrawingElement,
  selectWriterDrawingObject
} from "./WriterObjectAndTableEngine";
import { getSelectedBlockElements, selectNodeAndSaveRange } from "./WriterSelectionEngine";

const SELECTION_PANE_ID = "wo-writer-selection-pane";
const OBJECT_SELECTOR = "[data-wo-group], [data-wo-shape], img, [data-wo-chart], [data-wo-smartart], [data-wo-ink]";

let isPaneVisible = false;

export function isWriterSelectionPaneOpen(): boolean {
  return isPaneVisible;
}

/** 收集页面中的顶层可管理图形/图片/图表对象（排除已被包裹在组合容器内的子元素）。 */
export function listPageManagedObjects(pageEl: HTMLElement): HTMLElement[] {
  const raw = Array.from(pageEl.querySelectorAll<HTMLElement>(OBJECT_SELECTOR));
  return raw.filter((el) => {
    if (!pageEl.contains(el)) return false;
    const parentGroup = el.parentElement?.closest<HTMLElement>("[data-wo-group]");
    return !parentGroup || parentGroup === el;
  });
}

function defaultObjectName(el: HTMLElement, indexOneBased: number): string {
  if (el.hasAttribute("data-wo-group")) return t("writer.selectionAndArrange.typeGroup", { index: indexOneBased });
  if (el.tagName.toLowerCase() === "img") return t("writer.selectionAndArrange.typePicture", { index: indexOneBased });
  if (el.hasAttribute("data-wo-chart")) return t("writer.selectionAndArrange.typeChart", { index: indexOneBased });
  if (el.hasAttribute("data-wo-smartart")) return t("writer.selectionAndArrange.typeSmartArt", { index: indexOneBased });
  if (el.hasAttribute("data-wo-ink")) return t("writer.selectionAndArrange.typeInk", { index: indexOneBased });
  return t("writer.selectionAndArrange.typeShape", { index: indexOneBased });
}

export function getManagedObjectName(el: HTMLElement, indexOneBased: number): string {
  const custom = (el.dataset.woObjectName ?? "").trim();
  return custom || defaultObjectName(el, indexOneBased);
}

export function isManagedObjectHidden(el: HTMLElement): boolean {
  return el.dataset.woHidden === "1";
}

export function setManagedObjectHidden(el: HTMLElement, shouldHide: boolean): void {
  if (shouldHide) {
    if (el.dataset.woPrevDisplay === undefined) el.dataset.woPrevDisplay = el.style.display || "";
    el.dataset.woHidden = "1";
    el.style.display = "none";
  } else {
    delete el.dataset.woHidden;
    el.style.display = el.dataset.woPrevDisplay ?? "";
    delete el.dataset.woPrevDisplay;
  }
}

export function adjustObjectStackingOrder(pageEl: HTMLElement, targetEl: HTMLElement, delta: number): void {
  const curZ = Number.parseInt(targetEl.dataset.woZ ?? "1", 10) || 1;
  const nextZ = Math.max(0, curZ + delta);
  targetEl.dataset.woZ = String(nextZ);
  if (!targetEl.style.position || targetEl.style.position === "static") {
    targetEl.style.position = "relative";
  }
  targetEl.style.zIndex = String(nextZ);
  const siblings = listPageManagedObjects(pageEl);
  const idx = siblings.indexOf(targetEl);
  if (delta > 0 && idx >= 0 && idx < siblings.length - 1 && targetEl.parentElement === siblings[idx + 1].parentElement) {
    siblings[idx + 1].after(targetEl);
  } else if (delta < 0 && idx > 0 && targetEl.parentElement === siblings[idx - 1].parentElement) {
    siblings[idx - 1].before(targetEl);
  }
}

function buildInlineRenameInput(el: HTMLElement, initialName: string, onDone: () => void): HTMLInputElement {
  const input = document.createElement("input");
  input.type = "text";
  input.value = initialName;
  input.dataset.objectName = "ShapesPanel_textEdit";
  input.style.cssText = "flex:1;height:22px;border:1px solid #3b82f6;border-radius:3px;font-size:12px;padding:0 4px;background:var(--shell-bg, #ffffff);color:var(--text-primary, #1e293b);";
  let isFinished = false;
  const finish = (shouldSave: boolean): void => {
    if (isFinished) return;
    isFinished = true;
    const trimmed = input.value.trim();
    if (shouldSave && trimmed) el.dataset.woObjectName = trimmed;
    onDone();
  };
  input.addEventListener("blur", () => finish(true));
  input.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") { ev.preventDefault(); finish(true); }
    if (ev.key === "Escape") { ev.preventDefault(); finish(false); }
  });
  return input;
}

function updateSelectedRowStyles(treeContainer: HTMLElement | null, selectedRow: HTMLElement): void {
  if (!treeContainer) return;
  treeContainer.querySelectorAll<HTMLElement>(".wo-selection-pane-item").forEach((item) => {
    const isCurrent = item === selectedRow;
    item.style.background = isCurrent ? "rgba(59, 130, 246, 0.18)" : "var(--shell-bg, #ffffff)";
    item.style.borderColor = isCurrent ? "#3b82f6" : "var(--border-color, #cbd5e1)";
  });
}

function buildShapeTreeRow(
  pageEl: HTMLElement,
  objEl: HTMLElement,
  idx: number,
  isSelected: boolean,
  onRefresh: () => void
): HTMLElement {
  const row = document.createElement("div");
  row.className = "wo-selection-pane-item";
  row.style.cssText = `display:flex;align-items:center;justify-content:space-between;gap:6px;padding:5px 8px;border-radius:4px;cursor:pointer;font-size:12px;background:${isSelected ? "rgba(59, 130, 246, 0.18)" : "var(--shell-bg, #ffffff)"};border:1px solid ${isSelected ? "#3b82f6" : "var(--border-color, #cbd5e1)"};`;
  const nameText = getManagedObjectName(objEl, idx + 1);
  const nameSpan = Object.assign(document.createElement("span"), { textContent: nameText });
  nameSpan.style.cssText = `flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:${isManagedObjectHidden(objEl) ? "var(--text-secondary, #64748b)" : "var(--text-primary, #1e293b)"};`;
  nameSpan.addEventListener("click", () => {
    if (!isManagedObjectHidden(objEl)) selectWriterDrawingObject(pageEl, objEl);
    updateSelectedRowStyles(row.parentElement, row);
  });
  nameSpan.addEventListener("dblclick", (ev) => {
    ev.stopPropagation();
    const editor = buildInlineRenameInput(objEl, nameText, onRefresh);
    nameSpan.replaceWith(editor);
    editor.focus();
    editor.select();
  });
  const visBtn = document.createElement("button");
  visBtn.type = "button";
  visBtn.className = "shell-action-pill";
  const hiddenNow = isManagedObjectHidden(objEl);
  visBtn.textContent = hiddenNow ? "◯" : "👁";
  visBtn.title = t(hiddenNow ? "writer.selectionAndArrange.showItem" : "writer.selectionAndArrange.hideItem");
  visBtn.style.cssText = "padding:1px 6px;font-size:11px;";
  visBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    setManagedObjectHidden(objEl, !hiddenNow);
    if (!hiddenNow) clearWriterObjectSelectionOverlays();
    onRefresh();
  });
  row.append(nameSpan, visBtn);
  return row;
}

function buildSelectionPaneHeader(onClose: () => void): HTMLElement {
  const header = document.createElement("div");
  header.style.cssText = "display:flex;justify-content:space-between;align-items:center;padding:8px 12px;background:var(--shell-bg, #f8fafc);border-bottom:1px solid var(--border-color, #cbd5e1);color:var(--text-primary, #1e293b);font-size:12px;";
  const title = Object.assign(document.createElement("strong"), { textContent: t("writer.selectionAndArrange.paneTitle") });
  const closeBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: "×" });
  closeBtn.addEventListener("click", onClose);
  header.append(title, closeBtn);
  return header;
}

function buildSelectionPaneToolbar(pageEl: HTMLElement, onRefresh: () => void): HTMLElement {
  const bar = document.createElement("div");
  bar.style.cssText = "padding:8px 12px;border-top:1px solid var(--border-color, #cbd5e1);color:var(--text-primary, #1e293b);display:flex;flex-direction:column;gap:8px;font-size:12px;";
  const reorderRow = document.createElement("div");
  reorderRow.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:6px;";
  const reorderLbl = Object.assign(document.createElement("span"), { textContent: t("writer.selectionAndArrange.reorderLabel") });
  reorderLbl.dataset.objectName = "reSortLabel";
  const orderBtns = document.createElement("div");
  orderBtns.style.cssText = "display:flex;gap:4px;";
  const upBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: "▲", title: t("writer.selectionAndArrange.bringForward") });
  upBtn.dataset.objectName = "upButton";
  upBtn.addEventListener("click", () => {
    const active = getActiveDrawingElement(pageEl);
    if (active) { adjustObjectStackingOrder(pageEl, active, 1); onRefresh(); }
  });
  const downBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: "▼", title: t("writer.selectionAndArrange.sendBackward") });
  downBtn.dataset.objectName = "downButton";
  downBtn.addEventListener("click", () => {
    const active = getActiveDrawingElement(pageEl);
    if (active) { adjustObjectStackingOrder(pageEl, active, -1); onRefresh(); }
  });
  orderBtns.append(upBtn, downBtn);
  reorderRow.append(reorderLbl, orderBtns);
  const visRow = document.createElement("div");
  visRow.style.cssText = "display:flex;gap:6px;";
  const showAllBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("writer.selectionAndArrange.showAll") });
  showAllBtn.dataset.objectName = "showAllButton";
  showAllBtn.style.flex = "1";
  showAllBtn.addEventListener("click", () => { listPageManagedObjects(pageEl).forEach((el) => setManagedObjectHidden(el, false)); onRefresh(); });
  const hideAllBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("writer.selectionAndArrange.hideAll") });
  hideAllBtn.dataset.objectName = "hideAllButton";
  hideAllBtn.style.flex = "1";
  hideAllBtn.addEventListener("click", () => { listPageManagedObjects(pageEl).forEach((el) => setManagedObjectHidden(el, true)); clearWriterObjectSelectionOverlays(); onRefresh(); });
  visRow.append(showAllBtn, hideAllBtn);
  bar.append(reorderRow, visRow);
  return bar;
}

/** 渲染或刷新右侧停靠的「选择窗格」。 */
export function syncWriterSelectionPane(pageEl: HTMLElement): void {
  document.getElementById(SELECTION_PANE_ID)?.remove();
  pageEl.classList.toggle("has-selection-pane", isPaneVisible);
  if (!isPaneVisible) return;
  const viewportEl = pageEl.parentElement;
  const outerHost = viewportEl?.parentElement;
  if (!viewportEl || !outerHost) return;
  const pane = document.createElement("aside");
  pane.id = SELECTION_PANE_ID;
  pane.dataset.objectName = "TpSelectShape";
  pane.dataset.woFindIgnore = "1";
  pane.style.cssText = "width:250px;min-width:230px;border-left:1px solid var(--border-color, #cbd5e1);background:var(--surface-bg, #ffffff);color:var(--text-primary, #1e293b);display:flex;flex-direction:column;overflow:hidden;";
  const subTitle = Object.assign(document.createElement("div"), { textContent: t("writer.selectionAndArrange.shapesOnPage") });
  subTitle.dataset.objectName = "currentShapesLabel";
  subTitle.style.cssText = "padding:8px 12px 4px;font-size:12px;color:var(--text-secondary, #64748b);font-weight:600;";
  const treeBox = document.createElement("div");
  treeBox.dataset.objectName = "shapeTreePanel";
  treeBox.style.cssText = "flex:1;overflow:auto;padding:6px 12px;display:flex;flex-direction:column;gap:4px;";
  const objects = listPageManagedObjects(pageEl);
  const activeObj = getActiveDrawingElement(pageEl);
  if (objects.length === 0) {
    const empty = Object.assign(document.createElement("div"), { textContent: t("writer.selectionAndArrange.emptyShapes") });
    empty.style.cssText = "font-size:12px;color:var(--text-secondary, #64748b);padding:12px 0;";
    treeBox.appendChild(empty);
  } else {
    objects.forEach((objEl, idx) => {
      treeBox.appendChild(buildShapeTreeRow(pageEl, objEl, idx, objEl === activeObj, () => syncWriterSelectionPane(pageEl)));
    });
  }
  const closePane = (): void => { isPaneVisible = false; syncWriterSelectionPane(pageEl); };
  pane.append(buildSelectionPaneHeader(closePane), subTitle, treeBox, buildSelectionPaneToolbar(pageEl, () => syncWriterSelectionPane(pageEl)));
  outerHost.appendChild(pane);
}

export function toggleWriterSelectionPane(pageEl: HTMLElement): void {
  isPaneVisible = !isPaneVisible;
  syncWriterSelectionPane(pageEl);
}

function computeBlockFormatSignature(el: HTMLElement): string {
  const cs = window.getComputedStyle(el);
  return `${cs.fontFamily}|${cs.fontSize}|${cs.fontWeight}|${cs.fontStyle}|${cs.color}`;
}

function selectSimilarFormattedBlocks(pageEl: HTMLElement): void {
  const activeBlock = getSelectedBlockElements(pageEl)[0] ?? pageEl.querySelector<HTMLElement>("p, h1, h2, h3, h4, h5, h6, li");
  pageEl.querySelectorAll<HTMLElement>("[data-wo-similar-selected]").forEach((el) => delete el.dataset.woSimilarSelected);
  if (!activeBlock) return;
  const targetSig = computeBlockFormatSignature(activeBlock);
  const candidates = Array.from(pageEl.querySelectorAll<HTMLElement>("p, h1, h2, h3, h4, h5, h6, li"));
  const matched = candidates.filter((blk) => (blk.textContent ?? "").trim().length > 0 && computeBlockFormatSignature(blk) === targetSig);
  matched.forEach((blk) => { blk.dataset.woSimilarSelected = "1"; });
  if (matched.length === 1) {
    const range = document.createRange();
    range.selectNodeContents(matched[0]);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
  }
  pageEl.dataset.woSimilarStamp = String(Date.now());
  showCommandExecutionToast(t("writer.selectionAndArrange.similarSelectedToast", { count: matched.length }));
}

function toggleSelectObjectsMode(pageEl: HTMLElement): void {
  const isNowActive = pageEl.classList.toggle("wo-select-objects-mode");
  if (isNowActive) {
    const firstObj = listPageManagedObjects(pageEl).find((el) => !isManagedObjectHidden(el)) ?? null;
    if (firstObj) selectWriterDrawingObject(pageEl, firstObj);
    showCommandExecutionToast(t("writer.selectionAndArrange.selectObjectsEntered"));
  } else {
    clearWriterObjectSelectionOverlays();
    showCommandExecutionToast(t("writer.selectionAndArrange.selectObjectsExited"));
  }
}

function toggleTableDashedSelection(pageEl: HTMLElement): void {
  const isNowActive = pageEl.classList.toggle("wo-table-dashed-selection");
  const firstTable = pageEl.querySelector("table");
  if (isNowActive && firstTable) selectNodeAndSaveRange(firstTable);
  showCommandExecutionToast(
    t(isNowActive ? "writer.selectionAndArrange.tableSelectionEntered" : "writer.selectionAndArrange.tableSelectionExited")
  );
}

const SELECTION_PANE_CMD_IDS = new Set([
  "homeobjectselect",
  "rbobjectselect",
  "objectselect",
  "objectselect_picturetool",
  "objectselect_drawingtool",
  "objectselect_drawingtoolingraphictool",
  "rbobjectselectingraphictool"
]);

/** 分发「选择」菜单与各工具选项卡中的「选择窗格」命令。 */
export function applySelectMenuCommand(pageEl: HTMLElement, normCmd: string): boolean {
  if (SELECTION_PANE_CMD_IDS.has(normCmd)) {
    toggleWriterSelectionPane(pageEl);
    return true;
  }
  if (normCmd === "rbselectobjects" || normCmd === "selectobjects") {
    toggleSelectObjectsMode(pageEl);
    return true;
  }
  if (normCmd === "rbtableselection" || normCmd === "tableselection") {
    toggleTableDashedSelection(pageEl);
    return true;
  }
  if (normCmd === "selectsimilarformat") {
    selectSimilarFormattedBlocks(pageEl);
    return true;
  }
  return false;
}
