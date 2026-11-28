import { t } from "../i18n";
import { mutateElementTransform } from "./WriterArrangeEngine";
import { applyExtendedDrawingAndTextToolCommand } from "./WriterDrawingAndObjectDialogs";
import { isInkDrawing, setActiveInk } from "./WriterInk";
import { setActiveSmartArt } from "./WriterSmartArt";
import { setSavedWriterRange } from "./WriterSelectionEngine";
import { bindTableGridResize } from "./WriterTableResizer";
import { applyExtendedTableToolCommand } from "./WriterTableToolsDialogs";

/** 最近选中的图表元素；选中其他对象时清空。 */
let activeChartElement: HTMLElement | null = null;

export function getActiveChartElement(): HTMLElement | null {
  return activeChartElement && activeChartElement.isConnected ? activeChartElement : null;
}

export function setActiveChartElement(el: HTMLElement | null): void {
  activeChartElement = el;
}

export interface ContextualFocusState {
  contextualTabIds: string[];
  shouldRaiseFirstTab: boolean;
  contextKind: "none" | "modeExit" | "table" | "picture" | "shape" | "headerFooter" | "equation" | "chart" | "ink" | "smartart";
}

const OBJECT_FRAME_ID = "wo-doc-object-frame";
const MIN_OBJECT_PX = 32;
const CONTRAST_DELTA_PCT = 15;

let activeCellElement: HTMLTableCellElement | null = null;
let activeDrawingElement: HTMLElement | null = null;

export function getActiveTableCellElement(pageEl: HTMLElement): HTMLTableCellElement | null {
  if (activeCellElement && pageEl.contains(activeCellElement)) {
    return activeCellElement;
  }
  const selection = window.getSelection();
  if (selection && selection.anchorNode && pageEl.contains(selection.anchorNode)) {
    const anchorEl =
      selection.anchorNode.nodeType === Node.ELEMENT_NODE
        ? (selection.anchorNode as HTMLElement)
        : selection.anchorNode.parentElement;
    const foundCell = anchorEl?.closest<HTMLTableCellElement>("td, th") ?? null;
    if (foundCell && pageEl.contains(foundCell)) return foundCell;
  }
  return null;
}

export function getActiveTableElement(pageEl: HTMLElement): HTMLTableElement | null {
  const cellEl = getActiveTableCellElement(pageEl);
  if (cellEl) return cellEl.closest("table");
  return pageEl.querySelector("table");
}

export function getActivePictureElement(pageEl: HTMLElement): HTMLImageElement | null {
  if (
    activeDrawingElement &&
    activeDrawingElement.tagName.toLowerCase() === "img" &&
    pageEl.contains(activeDrawingElement)
  ) {
    return activeDrawingElement as HTMLImageElement;
  }
  return pageEl.querySelector("img");
}

export function getActiveDrawingElement(pageEl: HTMLElement): HTMLElement | null {
  if (activeDrawingElement && pageEl.contains(activeDrawingElement)) {
    return activeDrawingElement;
  }
  return pageEl.querySelector<HTMLElement>("[data-wo-group], [data-wo-shape], img, [data-wo-chart]");
}

export function selectWriterDrawingObject(pageEl: HTMLElement, targetEl: HTMLElement | null): void {
  activeDrawingElement = targetEl && pageEl.contains(targetEl) ? targetEl : null;
  if (!activeDrawingElement) {
    clearWriterObjectSelectionOverlays();
    return;
  }
  const noop = (): void => {};
  renderUiObjectSelectionFrame(pageEl, activeDrawingElement, noop, noop);
}

export function getActiveWriterContextKind(): ContextualFocusState["contextKind"] {
  if (activeCellElement && document.contains(activeCellElement)) return "table";
  if (activeDrawingElement && document.contains(activeDrawingElement)) {
    return activeDrawingElement.tagName.toLowerCase() === "img" ? "picture" : "shape";
  }
  return "none";
}

export function clearWriterObjectSelectionOverlays(): void {
  document.getElementById(OBJECT_FRAME_ID)?.remove();
}

export interface LogicalCellBox {
  cell: HTMLTableCellElement;
  startRow: number;
  endRow: number;
  startCol: number;
  endCol: number;
}

export function buildLogicalTableGridMap(tableEl: HTMLTableElement): {
  boxes: LogicalCellBox[];
  byCell: Map<HTMLTableCellElement, LogicalCellBox>;
  rowCount: number;
  colCount: number;
} {
  const occupied = new Set<string>();
  const boxes: LogicalCellBox[] = [];
  const byCell = new Map<HTMLTableCellElement, LogicalCellBox>();
  let maxColPlusOne = 0;
  Array.from(tableEl.rows).forEach((rowEl, rIdx) => {
    let logicCol = 0;
    for (const cell of Array.from(rowEl.cells)) {
      while (occupied.has(`${rIdx}:${logicCol}`)) logicCol += 1;
      const rSpan = Math.max(1, cell.rowSpan || 1);
      const cSpan = Math.max(1, cell.colSpan || 1);
      for (let dr = 0; dr < rSpan; dr += 1) {
        for (let dc = 0; dc < cSpan; dc += 1) occupied.add(`${rIdx + dr}:${logicCol + dc}`);
      }
      const box: LogicalCellBox = { cell, startRow: rIdx, endRow: rIdx + rSpan - 1, startCol: logicCol, endCol: logicCol + cSpan - 1 };
      boxes.push(box);
      byCell.set(cell, box);
      logicCol += cSpan;
      if (logicCol > maxColPlusOne) maxColPlusOne = logicCol;
    }
  });
  return { boxes, byCell, rowCount: tableEl.rows.length, colCount: maxColPlusOne };
}

function insertCellAtLogicalColumnInRow(
  targetRow: HTMLTableRowElement,
  newCell: HTMLTableCellElement,
  targetCol: number,
  byCell: ReadonlyMap<HTMLTableCellElement, LogicalCellBox>
): void {
  const beforeCell = Array.from(targetRow.cells).find((existingCell) => {
    const existingBox = byCell.get(existingCell);
    return existingBox ? existingBox.startCol >= targetCol : false;
  });
  if (beforeCell) targetRow.insertBefore(newCell, beforeCell);
  else targetRow.appendChild(newCell);
}

function insertTableRowByUiCmd(cellEl: HTMLTableCellElement, isInsertAbove: boolean): void {
  const tableEl = cellEl.closest("table");
  const rowEl = cellEl.parentElement as HTMLTableRowElement | null;
  if (!tableEl || !rowEl) return;
  const { boxes, byCell, colCount } = buildLogicalTableGridMap(tableEl);
  const activeBox = byCell.get(cellEl);
  const boundaryRowIdx = isInsertAbove ? (activeBox?.startRow ?? rowEl.rowIndex) : (activeBox?.endRow ?? rowEl.rowIndex);
  const anchorRow = tableEl.rows[boundaryRowIdx] ?? rowEl;
  const coveredCols = new Set<number>();
  for (const box of boxes) {
    const crossesSeam = isInsertAbove
      ? box.startRow < boundaryRowIdx && box.endRow >= boundaryRowIdx
      : box.startRow <= boundaryRowIdx && box.endRow > boundaryRowIdx;
    if (!crossesSeam) continue;
    box.cell.rowSpan = (box.cell.rowSpan || 1) + 1;
    for (let col = box.startCol; col <= box.endCol; col += 1) coveredCols.add(col);
  }
  const createdRow = document.createElement("tr");
  const templateCell = anchorRow.cells[0] ?? cellEl;
  const shouldUseHeader = templateCell.tagName.toLowerCase() === "th" && isInsertAbove;
  for (let col = 0; col < Math.max(1, colCount); col += 1) {
    if (coveredCols.has(col)) continue;
    const colSample = boxes.find((box) => box.startRow === boundaryRowIdx && box.startCol <= col && col <= box.endCol)?.cell ?? templateCell;
    const nextCell = document.createElement(shouldUseHeader ? "th" : "td");
    nextCell.style.cssText = colSample.style.cssText;
    nextCell.style.background = "";
    nextCell.innerHTML = "<br/>";
    createdRow.appendChild(nextCell);
  }
  if (isInsertAbove) anchorRow.before(createdRow);
  else anchorRow.after(createdRow);
}

function insertTableColumnByUiCmd(cellEl: HTMLTableCellElement, isInsertLeft: boolean): void {
  const tableEl = cellEl.closest("table");
  if (!tableEl) return;
  const { boxes, byCell, rowCount } = buildLogicalTableGridMap(tableEl);
  const activeBox = byCell.get(cellEl);
  const seamCol = activeBox ? (isInsertLeft ? activeBox.startCol : activeBox.endCol + 1) : cellEl.cellIndex + (isInsertLeft ? 0 : 1);
  const coveredRows = new Set<number>();
  for (const box of boxes) {
    if (box.startCol < seamCol && box.endCol >= seamCol) {
      box.cell.colSpan = (box.cell.colSpan || 1) + 1;
      for (let rowIdx = box.startRow; rowIdx <= box.endRow; rowIdx += 1) coveredRows.add(rowIdx);
    }
  }
  for (let rowIdx = 0; rowIdx < rowCount; rowIdx += 1) {
    if (coveredRows.has(rowIdx)) continue;
    const rowItem = tableEl.rows[rowIdx];
    const refCell = rowItem.cells[Math.min(cellEl.cellIndex, Math.max(0, rowItem.cells.length - 1))] ?? cellEl;
    const isHeader = refCell.tagName.toLowerCase() === "th";
    const newCell = document.createElement(isHeader ? "th" : "td");
    newCell.style.cssText = refCell.style.cssText;
    newCell.innerHTML = isHeader ? t("writer.object.columnHeader") : "<br/>";
    insertCellAtLogicalColumnInRow(rowItem, newCell, seamCol, byCell);
  }
}

function deleteTableRowLogical(tableEl: HTMLTableElement, rowEl: HTMLTableRowElement): void {
  if (tableEl.rows.length <= 1) {
    tableEl.remove();
    return;
  }
  const targetRow = rowEl.rowIndex;
  const { boxes, byCell } = buildLogicalTableGridMap(tableEl);
  const nextRow = tableEl.rows[targetRow + 1] ?? null;
  const migratingBoxes = boxes
    .filter((box) => box.startRow === targetRow && box.endRow > targetRow)
    .sort((leftBox, rightBox) => leftBox.startCol - rightBox.startCol);
  for (const box of boxes) {
    if (box.startRow < targetRow && box.endRow >= targetRow) {
      box.cell.rowSpan = Math.max(1, (box.cell.rowSpan || 1) - 1);
    }
  }
  if (nextRow) {
    for (const anchorBox of migratingBoxes) {
      anchorBox.cell.rowSpan = Math.max(1, (anchorBox.cell.rowSpan || 1) - 1);
      insertCellAtLogicalColumnInRow(nextRow, anchorBox.cell, anchorBox.startCol, byCell);
    }
  }
  rowEl.remove();
  if (tableEl.querySelectorAll("td, th").length === 0) tableEl.remove();
}

function deleteTableColumnLogical(tableEl: HTMLTableElement, cellEl: HTMLTableCellElement): void {
  const { boxes, byCell, colCount } = buildLogicalTableGridMap(tableEl);
  if (colCount <= 1) {
    tableEl.remove();
    return;
  }
  const activeBox = byCell.get(cellEl);
  const targetCol = activeBox ? activeBox.startCol : cellEl.cellIndex;
  const handledCells = new Set<HTMLTableCellElement>();
  for (const box of boxes) {
    if (handledCells.has(box.cell) || box.startCol > targetCol || box.endCol < targetCol) continue;
    handledCells.add(box.cell);
    const curColSpan = Math.max(1, box.cell.colSpan || 1);
    if (curColSpan > 1) {
      box.cell.colSpan = curColSpan - 1;
    } else {
      box.cell.remove();
    }
  }
  const refreshed = buildLogicalTableGridMap(tableEl);
  Array.from(tableEl.rows).forEach((rowItem, rowIdx) => {
    const hasCoveringBox = refreshed.boxes.some((box) => box.startRow <= rowIdx && box.endRow >= rowIdx);
    if (rowItem.cells.length === 0 && !hasCoveringBox) rowItem.remove();
  });
  if (refreshed.colCount <= 0 || tableEl.querySelectorAll("td, th").length === 0) {
    tableEl.remove();
  }
}

function deleteTablePartByUiCmd(
  cellEl: HTMLTableCellElement,
  targetPart: "row" | "column" | "table" | "cell"
): void {
  const tableEl = cellEl.closest("table");
  const rowEl = cellEl.parentElement as HTMLTableRowElement | null;
  if (!tableEl || !rowEl) return;
  if (targetPart === "table") {
    tableEl.remove();
  } else if (targetPart === "row") {
    deleteTableRowLogical(tableEl, rowEl);
  } else if (targetPart === "cell") {
    cellEl.remove();
    if (tableEl.querySelectorAll("td, th").length === 0) tableEl.remove();
  } else {
    deleteTableColumnLogical(tableEl, cellEl);
  }
  activeCellElement = null;
}

export function markTableRectSelectionBetweenCells(
  tableEl: HTMLTableElement,
  anchorCell: HTMLTableCellElement | null,
  focusCell: HTMLTableCellElement | null
): void {
  tableEl.querySelectorAll("[data-wo-cell-selected]").forEach((el) => el.removeAttribute("data-wo-cell-selected"));
  if (!anchorCell || !focusCell || anchorCell === focusCell || !tableEl.contains(anchorCell) || !tableEl.contains(focusCell)) return;
  const { boxes, byCell } = buildLogicalTableGridMap(tableEl);
  const b1 = byCell.get(anchorCell);
  const b2 = byCell.get(focusCell);
  if (!b1 || !b2) return;
  let minR = Math.min(b1.startRow, b2.startRow);
  let maxR = Math.max(b1.endRow, b2.endRow);
  let minC = Math.min(b1.startCol, b2.startCol);
  let maxC = Math.max(b1.endCol, b2.endCol);
  for (const box of boxes) {
    if (box.startRow <= maxR && box.endRow >= minR && box.startCol <= maxC && box.endCol >= minC) {
      minR = Math.min(minR, box.startRow);
      maxR = Math.max(maxR, box.endRow);
      minC = Math.min(minC, box.startCol);
      maxC = Math.max(maxC, box.endCol);
    }
  }
  for (const box of boxes) {
    if (box.startRow <= maxR && box.endRow >= minR && box.startCol <= maxC && box.endCol >= minC) {
      box.cell.setAttribute("data-wo-cell-selected", "1");
    }
  }
}

function expandLogicalRectClosure(
  boxes: ReturnType<typeof buildLogicalTableGridMap>["boxes"],
  initial: { minRow: number; maxRow: number; minCol: number; maxCol: number }
): { minRow: number; maxRow: number; minCol: number; maxCol: number } {
  let { minRow, maxRow, minCol, maxCol } = initial;
  let expanded = true;
  while (expanded) {
    expanded = false;
    for (const boxItem of boxes) {
      const overlaps = boxItem.startRow <= maxRow && boxItem.endRow >= minRow && boxItem.startCol <= maxCol && boxItem.endCol >= minCol;
      if (!overlaps) continue;
      if (boxItem.startRow < minRow) { minRow = boxItem.startRow; expanded = true; }
      if (boxItem.endRow > maxRow) { maxRow = boxItem.endRow; expanded = true; }
      if (boxItem.startCol < minCol) { minCol = boxItem.startCol; expanded = true; }
      if (boxItem.endCol > maxCol) { maxCol = boxItem.endCol; expanded = true; }
    }
  }
  return { minRow, maxRow, minCol, maxCol };
}

export function mergeSelectedTableCellsRect(tableEl: HTMLTableElement, selectedCells: HTMLTableCellElement[]): boolean {
  if (selectedCells.length < 2) return false;
  const { boxes, byCell } = buildLogicalTableGridMap(tableEl);
  let minRow = Number.POSITIVE_INFINITY;
  let maxRow = -1;
  let minCol = Number.POSITIVE_INFINITY;
  let maxCol = -1;
  for (const cell of selectedCells) {
    const box = byCell.get(cell);
    if (!box) continue;
    minRow = Math.min(minRow, box.startRow);
    maxRow = Math.max(maxRow, box.endRow);
    minCol = Math.min(minCol, box.startCol);
    maxCol = Math.max(maxCol, box.endCol);
  }
  const closed = expandLogicalRectClosure(boxes, { minRow, maxRow, minCol, maxCol });
  const hitBoxes = boxes.filter(
    (boxItem) => boxItem.startRow <= closed.maxRow && boxItem.endRow >= closed.minRow && boxItem.startCol <= closed.maxCol && boxItem.endCol >= closed.minCol
  );
  const anchorBox = hitBoxes.find((boxItem) => boxItem.startRow === closed.minRow && boxItem.startCol === closed.minCol) ?? hitBoxes[0];
  if (!anchorBox || hitBoxes.length < 2) return false;

  const htmlParts: string[] = [];
  for (const box of hitBoxes) {
    const cleaned = box.cell.innerHTML.trim();
    if (cleaned && cleaned !== "<br>" && cleaned !== "<br/>") htmlParts.push(cleaned);
    if (box.cell !== anchorBox.cell) box.cell.remove();
  }
  anchorBox.cell.rowSpan = closed.maxRow - closed.minRow + 1;
  anchorBox.cell.colSpan = closed.maxCol - closed.minCol + 1;
  anchorBox.cell.innerHTML = htmlParts.join(" ") || "<br/>";
  tableEl.querySelectorAll("[data-wo-cell-selected]").forEach((el) => el.removeAttribute("data-wo-cell-selected"));
  return true;
}

function widenOtherRowsForSplitColumn(tableEl: HTMLTableElement, targetCell: HTMLTableCellElement): void {
  const { boxes, byCell } = buildLogicalTableGridMap(tableEl);
  const targetBox = byCell.get(targetCell);
  if (!targetBox) return;
  const splitCol = targetBox.startCol;
  const widened = new Set<HTMLTableCellElement>();
  for (const boxItem of boxes) {
    if (boxItem.cell === targetCell || widened.has(boxItem.cell)) continue;
    const isSameRowSpan = boxItem.startRow <= targetBox.endRow && boxItem.endRow >= targetBox.startRow;
    if (!isSameRowSpan && boxItem.startCol <= splitCol && boxItem.endCol >= splitCol) {
      boxItem.cell.colSpan = (boxItem.cell.colSpan || 1) + 1;
      widened.add(boxItem.cell);
    }
  }
}

function mergeOrSplitCellByUiCmd(cellEl: HTMLTableCellElement, isMergeOp: boolean): void {
  if (isMergeOp) {
    const tableEl = cellEl.closest("table");
    const multiSelected = tableEl
      ? Array.from(tableEl.querySelectorAll<HTMLTableCellElement>("td[data-wo-cell-selected='1'], th[data-wo-cell-selected='1']"))
      : [];
    if (tableEl && multiSelected.length >= 2 && mergeSelectedTableCellsRect(tableEl, multiSelected)) {
      return;
    }
    const rightNeighbor = cellEl.nextElementSibling as HTMLTableCellElement | null;
    if (!rightNeighbor) return;
    cellEl.colSpan = (cellEl.colSpan || 1) + (rightNeighbor.colSpan || 1);
    const neighborHtml = rightNeighbor.innerHTML.trim();
    if (neighborHtml && neighborHtml !== "<br>" && neighborHtml !== "<br/>") {
      cellEl.innerHTML = `${cellEl.innerHTML} ${neighborHtml}`;
    }
    rightNeighbor.remove();
    return;
  }
  const siblingCell = document.createElement(cellEl.tagName.toLowerCase()) as HTMLTableCellElement;
  siblingCell.style.cssText = cellEl.style.cssText;
  siblingCell.rowSpan = cellEl.rowSpan || 1;
  siblingCell.innerHTML = "<br/>";
  if ((cellEl.colSpan || 1) > 1) {
    cellEl.colSpan -= 1;
  } else {
    const hostTable = cellEl.closest("table");
    if (hostTable) widenOtherRowsForSplitColumn(hostTable, cellEl);
  }
  cellEl.after(siblingCell);
}

function placeCaretAtStartOfElement(targetEl: HTMLElement): void {
  const rng = document.createRange();
  rng.setStart(targetEl, 0);
  rng.collapse(true);
  const sel = window.getSelection();
  if (sel) {
    sel.removeAllRanges();
    sel.addRange(rng);
  }
  setSavedWriterRange(rng);
}

function splitTableAtActiveRow(cellEl: HTMLTableCellElement): void {
  const tableEl = cellEl.closest("table");
  const rowEl = cellEl.parentElement as HTMLTableRowElement | null;
  if (!tableEl || !rowEl) return;
  if (rowEl.rowIndex === 0) {
    const leadingPara = document.createElement("p");
    leadingPara.innerHTML = "<br/>";
    tableEl.before(leadingPara);
    activeCellElement = null;
    placeCaretAtStartOfElement(leadingPara);
    return;
  }
  const lowerTable = tableEl.cloneNode(false) as HTMLTableElement;
  const lowerTbody = document.createElement("tbody");
  const trailingRows = Array.from(tableEl.rows).slice(rowEl.rowIndex);
  trailingRows.forEach((movingRow) => lowerTbody.appendChild(movingRow));
  lowerTable.appendChild(lowerTbody);
  const gapPara = document.createElement("p");
  gapPara.innerHTML = "<br/>";
  tableEl.after(gapPara, lowerTable);
  const focusTarget = lowerTable.contains(cellEl) ? cellEl : (lowerTable.rows[0]?.cells[0] ?? gapPara);
  activeCellElement = focusTarget instanceof HTMLTableCellElement ? focusTarget : null;
  placeCaretAtStartOfElement(focusTarget);
}

function splitTableAtActiveColumn(cellEl: HTMLTableCellElement): void {
  const tableEl = cellEl.closest("table");
  const colIdx = cellEl.cellIndex;
  if (!tableEl || colIdx <= 0) return;
  const rightTable = tableEl.cloneNode(false) as HTMLTableElement;
  const rightTbody = document.createElement("tbody");
  for (const rowEl of Array.from(tableEl.rows)) {
    const newRow = document.createElement("tr");
    newRow.style.cssText = rowEl.style.cssText;
    const movingCells = Array.from(rowEl.cells).slice(colIdx);
    movingCells.forEach((movingCell) => newRow.appendChild(movingCell));
    if (newRow.cells.length > 0) rightTbody.appendChild(newRow);
  }
  if (rightTbody.rows.length === 0) return;
  rightTable.appendChild(rightTbody);
  tableEl.style.width = "48%";
  tableEl.style.display = "inline-table";
  tableEl.style.verticalAlign = "top";
  tableEl.style.marginRight = "4%";
  rightTable.style.width = "48%";
  rightTable.style.display = "inline-table";
  rightTable.style.verticalAlign = "top";
  tableEl.after(rightTable);
}

function transposeHtmlTableMatrix(tableEl: HTMLTableElement): void {
  const rowList = Array.from(tableEl.rows);
  if (rowList.length === 0) return;
  const maxCols = Math.max(...rowList.map((rowItem) => rowItem.cells.length));
  const tbody = document.createElement("tbody");
  for (let j = 0; j < maxCols; j += 1) {
    const tr = document.createElement("tr");
    for (let i = 0; i < rowList.length; i += 1) {
      const srcCell = rowList[i].cells[j];
      const td = document.createElement(j === 0 ? "th" : "td");
      td.style.cssText = srcCell?.style.cssText ?? "border:1px solid #cbd5e1;padding:6px 10px;";
      td.innerHTML = srcCell ? srcCell.innerHTML : "<br/>";
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  }
  tableEl.innerHTML = "";
  tableEl.appendChild(tbody);
}

function executeTableFastCalc(cellEl: HTMLTableCellElement, normCmd: string): void {
  const tableEl = cellEl.closest("table");
  const rowEl = cellEl.parentElement as HTMLTableRowElement | null;
  if (!tableEl || !rowEl) return;

  const colIdx = cellEl.cellIndex;
  const rowIdx = rowEl.rowIndex;
  const numericVals: number[] = [];
  for (let i = 0; i < rowIdx; i += 1) {
    const rawTxt = tableEl.rows[i]?.cells[colIdx]?.innerText.replace(/[,¥$%\s]/g, "") ?? "";
    const parsed = Number.parseFloat(rawTxt);
    if (Number.isFinite(parsed)) numericVals.push(parsed);
  }
  if (numericVals.length === 0) {
    for (let j = 0; j < colIdx; j += 1) {
      const rawTxt = rowEl.cells[j]?.innerText.replace(/[,¥$%\s]/g, "") ?? "";
      const parsed = Number.parseFloat(rawTxt);
      if (Number.isFinite(parsed)) numericVals.push(parsed);
    }
  }
  if (numericVals.length === 0) return;
  const sumVal = numericVals.reduce((acc, cur) => acc + cur, 0);
  let resultVal = sumVal;
  if (normCmd.includes("average")) resultVal = sumVal / numericVals.length;
  else if (normCmd.includes("max")) resultVal = Math.max(...numericVals);
  else if (normCmd.includes("min")) resultVal = Math.min(...numericVals);
  cellEl.textContent = Number.isInteger(resultVal) ? String(resultVal) : resultVal.toFixed(2);
}

function convertActiveTableToParagraphs(tableEl: HTMLTableElement): void {
  const frag = document.createDocumentFragment();
  Array.from(tableEl.rows).forEach((rowItem) => {
    const para = document.createElement("p");
    para.textContent = Array.from(rowItem.cells)
      .map((cellItem) => cellItem.innerText.trim())
      .join("\t");
    frag.appendChild(para);
  });
  tableEl.replaceWith(frag);
  activeCellElement = null;
}

function applyBuiltInWoTableStyle(tableEl: HTMLTableElement, isClearStyle: boolean): void {
  tableEl.style.borderCollapse = "collapse";
  Array.from(tableEl.rows).forEach((rowItem, rowIdx) => {
    const isHead = rowIdx === 0;
    const bgHex = isClearStyle ? "" : isHead ? "#3662ec" : rowIdx % 2 === 1 ? "#ffffff" : "#f2f6ff";
    Array.from(rowItem.cells).forEach((cellItem) => {
      cellItem.style.background = bgHex;
      cellItem.style.color = !isClearStyle && isHead ? "#ffffff" : "#1f2329";
      cellItem.style.fontWeight = isHead ? "700" : "400";
      cellItem.style.border = "1px solid #cbd5e1";
      cellItem.style.padding = "7px 10px";
    });
  });
}

function applyCellAlignmentCommand(cellEl: HTMLTableCellElement, normCmd: string): boolean {
  if (normCmd === "tablecellalignment") {
    const ring: Array<["left" | "center" | "right", "top" | "middle" | "bottom"]> = [
      ["left", "top"], ["center", "middle"], ["right", "bottom"]
    ];
    const curIdx = ring.findIndex(([h, v]) => cellEl.style.textAlign === h && cellEl.style.verticalAlign === v);
    const [nextH, nextV] = ring[(curIdx + 1) % ring.length];
    cellEl.style.textAlign = nextH;
    cellEl.style.verticalAlign = nextV;
    return true;
  }
  if (normCmd.includes("aligntop")) { cellEl.style.verticalAlign = "top"; return true; }
  if (normCmd.includes("alignvcenter")) { cellEl.style.verticalAlign = "middle"; return true; }
  if (normCmd.includes("alignbottom")) { cellEl.style.verticalAlign = "bottom"; return true; }
  if (normCmd.includes("tabletoolsalignleft")) { cellEl.style.textAlign = "left"; return true; }
  if (normCmd.includes("tabletoolsalignhcenter")) { cellEl.style.textAlign = "center"; return true; }
  if (normCmd.includes("tabletoolsalignright")) { cellEl.style.textAlign = "right"; return true; }
  return false;
}

function applyTableRowColMutation(cellEl: HTMLTableCellElement, normCmd: string): boolean {
  if (normCmd.includes("insertrowabove") || normCmd.includes("insertrowsabove")) {
    insertTableRowByUiCmd(cellEl, true);
    return true;
  }
  if (normCmd.includes("insertrowbelow") || normCmd.includes("insertrowsbelow") || normCmd === "tabletools_insert") {
    insertTableRowByUiCmd(cellEl, false);
    return true;
  }
  if (normCmd.includes("insertcolumnleft") || normCmd.includes("insertcolumnsleft")) {
    insertTableColumnByUiCmd(cellEl, true);
    return true;
  }
  if (normCmd.includes("insertcolumnright") || normCmd.includes("insertcolumnsright")) {
    insertTableColumnByUiCmd(cellEl, false);
    return true;
  }
  if (normCmd.includes("deleterows")) { deleteTablePartByUiCmd(cellEl, "row"); return true; }
  if (normCmd.includes("deletecolumns")) { deleteTablePartByUiCmd(cellEl, "column"); return true; }
  if (normCmd.includes("deletecells")) { openDeleteCellsFourWayDialog(cellEl); return true; }
  if (normCmd.includes("deletetable") || normCmd === "deleteintabletooltab") {
    deleteTablePartByUiCmd(cellEl, "table");
    return true;
  }
  return false;
}

function openDeleteCellsFourWayDialog(cellEl: HTMLTableCellElement): void {
  if (typeof document === "undefined") { deleteTablePartByUiCmd(cellEl, "row"); return; }
  let chosen: "left" | "up" | "row" | "column" = "left";
  const wrap = document.createElement("div");
  wrap.style.cssText = "display:flex;flex-direction:column;gap:8px;font-size:13px;";
  const opts: Array<["left" | "up" | "row" | "column", string]> = [
    ["left", t("writer.miscUi.deleteCellsShiftLeft")],
    ["up", t("writer.miscUi.deleteCellsShiftUp")],
    ["row", t("writer.miscUi.deleteCellsEntireRow")],
    ["column", t("writer.miscUi.deleteCellsEntireCol")]
  ];
  for (const [val, text] of opts) {
    const lbl = document.createElement("label");
    lbl.style.cssText = "display:flex;align-items:center;gap:6px;cursor:pointer;";
    const radio = Object.assign(document.createElement("input"), { type: "radio", name: "wo-del-cells", value: val, checked: val === "left" });
    radio.addEventListener("change", () => { if (radio.checked) chosen = val; });
    lbl.append(radio, document.createTextNode(text));
    wrap.appendChild(lbl);
  }
  const backdrop = Object.assign(document.createElement("div"), { className: "wo-modal-backdrop" });
  const box = Object.assign(document.createElement("div"), { className: "wo-modal-dialog" });
  box.style.cssText = "width:280px;padding:16px;";
  const footer = document.createElement("div");
  footer.style.cssText = "display:flex;justify-content:flex-end;gap:8px;margin-top:14px;";
  const cancelBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("shell.common.cancel") });
  const okBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("shell.common.confirm") });
  okBtn.style.cssText = "background:#2563eb;color:#fff;border-color:#2563eb;";
  cancelBtn.addEventListener("click", () => backdrop.remove());
  okBtn.addEventListener("click", () => {
    backdrop.remove();
    if (chosen === "row" || chosen === "column") deleteTablePartByUiCmd(cellEl, chosen);
    else if (chosen === "left") cellEl.remove();
    else cellEl.innerHTML = "<p><br/></p>";
  });
  footer.append(cancelBtn, okBtn);
  box.append(wrap, footer);
  backdrop.appendChild(box);
  document.body.appendChild(backdrop);
}

function applyUiTableCommand(
  pageEl: HTMLElement,
  cellEl: HTMLTableCellElement,
  normCmd: string,
  payloadValue?: string
): boolean {
  const tableEl = cellEl.closest("table");
  if (!tableEl) return false;
  if (applyExtendedTableToolCommand(pageEl, cellEl, normCmd)) return true;
  if (applyCellAlignmentCommand(cellEl, normCmd)) return true;
  if (applyTableRowColMutation(cellEl, normCmd)) return true;

  if (normCmd.includes("mergecells")) { mergeOrSplitCellByUiCmd(cellEl, true); return true; }
  if (normCmd.includes("splitcells")) { mergeOrSplitCellByUiCmd(cellEl, false); return true; }
  if (normCmd.includes("splittablebycolumn")) { splitTableAtActiveColumn(cellEl); return true; }
  if (normCmd.includes("splittable")) { splitTableAtActiveRow(cellEl); return true; }
  if (normCmd.includes("transposetable")) { transposeHtmlTableMatrix(tableEl); return true; }
  if (normCmd.includes("autofitwindow")) { tableEl.style.width = "100%"; return true; }
  if (normCmd.includes("autofitcontent")) { tableEl.style.width = "auto"; return true; }
  if (normCmd.includes("showgridlines")) { tableEl.classList.toggle("wo-table-dashed-grid"); return true; }
  if (normCmd.includes("mutidiagonal")) {
    cellEl.style.background = "linear-gradient(to top right, transparent 49%, #64748b 50%, transparent 51%)";
    cellEl.innerHTML = `<div style="text-align:right;font-size:9pt;">${t("writer.object.diagMetric")}</div><div style="text-align:left;font-size:9pt;">${t("writer.object.diagCategory")}</div>`;
    return true;
  }
  if (normCmd.includes("fastcalc") || normCmd.includes("formulaintable")) {
    executeTableFastCalc(cellEl, normCmd);
    return true;
  }
  if (normCmd.includes("converttabletotext")) { convertActiveTableToParagraphs(tableEl); return true; }
  if (normCmd.includes("tableshading") && payloadValue?.startsWith("#")) {
    cellEl.style.backgroundColor = payloadValue;
    return true;
  }
  if (normCmd.includes("aitablestyle") || normCmd.includes("tablestylegallery")) {
    applyBuiltInWoTableStyle(tableEl, false);
    return true;
  }
  if (normCmd.includes("cleartablestyle") || normCmd.includes("tableeraser")) {
    applyBuiltInWoTableStyle(tableEl, true);
    return true;
  }
  return false;
}

function bindObjectHandleDrag(
  handleNode: HTMLElement,
  targetEl: HTMLElement,
  pageEl: HTMLElement,
  onTriggerCmd: (cmdId: string, payload?: string, label?: string) => void,
  onMutated: () => void
): void {
  handleNode.addEventListener("mousedown", (downEv) => {
    downEv.preventDefault();
    downEv.stopPropagation();
    const startX = downEv.clientX;
    const startY = downEv.clientY;
    const startRect = targetEl.getBoundingClientRect();

    const onMove = (moveEv: MouseEvent): void => {
      const nextWidth = Math.max(MIN_OBJECT_PX, Math.round(startRect.width + (moveEv.clientX - startX)));
      const nextHeight = Math.max(MIN_OBJECT_PX, Math.round(startRect.height + (moveEv.clientY - startY)));
      targetEl.style.width = `${nextWidth}px`;
      targetEl.style.maxWidth = "100%";
      targetEl.style.height =
        targetEl.tagName.toLowerCase() === "img" && !moveEv.shiftKey ? "auto" : `${nextHeight}px`;
      renderUiObjectSelectionFrame(pageEl, targetEl, onTriggerCmd, onMutated);
    };
    const onUp = (): void => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      onMutated();
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  });
}

function createQuickbarIconBtn(titleText: string, glyph: string, onClick: () => void): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "wo-ui-quickbar-btn";
  btn.title = titleText;
  btn.textContent = glyph;
  btn.addEventListener("mousedown", (ev) => ev.preventDefault());
  btn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    onClick();
  });
  return btn;
}

function buildObjectQuickRail(
  onTriggerCmd: (cmdId: string, payload?: string, label?: string) => void
): HTMLElement {
  const quickRail = document.createElement("div");
  quickRail.className = "wo-ui-vertical-quickbar";
  quickRail.append(
    createQuickbarIconBtn(t("writer.object.wrapTextQuickTip"), "⇄", () =>
      onTriggerCmd("TextWrappingMenuInPictureTool", undefined, t("writer.object.wrapTextLabel"))
    ),
    createQuickbarIconBtn(t("writer.object.rotateRightQuickTip"), "↻", () =>
      onTriggerCmd("RotateInPictureTool", undefined, t("writer.object.rotateLabel"))
    ),
    createQuickbarIconBtn(t("writer.object.cropQuickTip"), "✂", () =>
      onTriggerCmd("PictureCrop", undefined, t("writer.object.cropLabel"))
    )
  );
  return quickRail;
}

function renderUiObjectSelectionFrame(
  pageEl: HTMLElement,
  targetEl: HTMLElement,
  onTriggerCmd: (cmdId: string, payload?: string, label?: string) => void,
  onMutated: () => void
): void {
  clearWriterObjectSelectionOverlays();
  if (pageEl.classList.contains("wo-typo-source")) return;
  const hostEl = pageEl.parentElement;
  if (!hostEl) return;

  const hostRect = hostEl.getBoundingClientRect();
  const objRect = targetEl.getBoundingClientRect();
  const frameEl = Object.assign(document.createElement("div"), {
    id: OBJECT_FRAME_ID,
    className: "writer-object-frame"
  });
  frameEl.dataset.woFindIgnore = "1";
  frameEl.style.top = `${objRect.top - hostRect.top + hostEl.scrollTop - 2}px`;
  frameEl.style.left = `${objRect.left - hostRect.left + hostEl.scrollLeft - 2}px`;
  frameEl.style.width = `${objRect.width + 4}px`;
  frameEl.style.height = `${objRect.height + 4}px`;

  for (const posClass of ["nw", "ne", "sw", "se"]) {
    const handle = document.createElement("div");
    handle.className = `writer-obj-grip grip-${posClass}`;
    bindObjectHandleDrag(handle, targetEl, pageEl, onTriggerCmd, onMutated);
    frameEl.appendChild(handle);
  }
  frameEl.appendChild(buildObjectQuickRail(onTriggerCmd));
  hostEl.appendChild(frameEl);
}

function bindTableColumnBorderResize(pageEl: HTMLElement, onMutated: () => void): void {
  bindTableGridResize(pageEl, onMutated);
}

function resolveSpecialEmbeddedFocus(pageEl: HTMLElement, targetNode: HTMLElement): ContextualFocusState | null {
  if (targetNode.closest("[data-wo-hf-zone]")) {
    clearWriterObjectSelectionOverlays();
    return { contextualTabIds: ["CT_HeaderFooter"], shouldRaiseFirstTab: true, contextKind: "headerFooter" };
  }
  const smartEl = targetNode.closest<HTMLElement>("[data-wo-smartart]");
  if (!smartEl) setActiveSmartArt(null);
  if (smartEl && pageEl.contains(smartEl)) {
    clearWriterObjectSelectionOverlays();
    setActiveSmartArt(smartEl);
    return { contextualTabIds: ["CT_SmartArtFormatTool", "CT_GraphicTool"], shouldRaiseFirstTab: true, contextKind: "smartart" };
  }
  const inkEl = targetNode.closest<HTMLElement>("[data-wo-ink]");
  if (inkEl && pageEl.contains(inkEl)) {
    clearWriterObjectSelectionOverlays();
    setActiveInk(inkEl);
    return { contextualTabIds: [isInkDrawing() ? "CT_InkDraw" : "CT_InkTools"], shouldRaiseFirstTab: true, contextKind: "ink" };
  }
  const chartEl = targetNode.closest<HTMLElement>("[data-wo-chart]");
  if (chartEl && pageEl.contains(chartEl)) {
    clearWriterObjectSelectionOverlays();
    activeChartElement = chartEl;
    return { contextualTabIds: ["CT_ChartTools"], shouldRaiseFirstTab: true, contextKind: "chart" };
  }
  return null;
}

function resolveDrawingOrEquationFocus(
  pageEl: HTMLElement,
  targetNode: HTMLElement,
  showFrame: (el: HTMLElement) => void
): ContextualFocusState | null {
  const imgEl = targetNode.closest<HTMLElement>("img");
  if (imgEl && pageEl.contains(imgEl)) {
    activeDrawingElement = imgEl;
    activeCellElement = null;
    showFrame(imgEl);
    return { contextualTabIds: ["CT_PictureTools"], shouldRaiseFirstTab: false, contextKind: "picture" };
  }
  if (targetNode.closest("[data-wo-equation]")) {
    clearWriterObjectSelectionOverlays();
    return { contextualTabIds: ["CT_EquationTools"], shouldRaiseFirstTab: true, contextKind: "equation" };
  }
  const shapeEl = targetNode.closest<HTMLElement>("[data-wo-shape], svg");
  if (shapeEl && pageEl.contains(shapeEl)) {
    const hostBox = shapeEl.closest<HTMLElement>("[data-wo-shape]") ?? (shapeEl.parentElement as HTMLElement);
    activeDrawingElement = hostBox;
    activeCellElement = null;
    showFrame(hostBox);
    return { contextualTabIds: ["CT_DrawingTools", "CT_TextTool"], shouldRaiseFirstTab: false, contextKind: "shape" };
  }
  return null;
}

function resolveFocusStateFromTarget(
  pageEl: HTMLElement,
  targetNode: HTMLElement,
  onTriggerCmd: (cmdId: string, payload?: string, label?: string) => void,
  onMutated: () => void,
  shouldDrawFrame = true
): ContextualFocusState {
  activeChartElement = null;
  if (!targetNode.closest("[data-wo-ink]")) setActiveInk(null);
  const embeddedHit = resolveSpecialEmbeddedFocus(pageEl, targetNode);
  if (embeddedHit) return embeddedHit;

  const showFrame = (el: HTMLElement): void => {
    if (shouldDrawFrame) renderUiObjectSelectionFrame(pageEl, el, onTriggerCmd, onMutated);
    else clearWriterObjectSelectionOverlays();
  };
  const drawingHit = resolveDrawingOrEquationFocus(pageEl, targetNode, showFrame);
  if (drawingHit) return drawingHit;

  const cellEl = targetNode.closest<HTMLTableCellElement>("td, th");
  if (cellEl && pageEl.contains(cellEl)) {
    activeCellElement = cellEl;
    activeDrawingElement = null;
    clearWriterObjectSelectionOverlays();
    return { contextualTabIds: ["CT_TableTools", "CT_Design"], shouldRaiseFirstTab: false, contextKind: "table" };
  }
  activeCellElement = null;
  activeDrawingElement = null;
  clearWriterObjectSelectionOverlays();
  return { contextualTabIds: [], shouldRaiseFirstTab: false, contextKind: "none" };
}

/**
 * 页面视图：按编辑器 DOM 中被点中的节点设置当前表格单元格 / 图片 / 图形 (供上下文命令使用)，
 * 返回应显示的上下文选项卡。对象选框由页面视图在纸张上绘制，这里不画。
 */
export function focusWriterObjectFromPageView(pageEl: HTMLElement, targetNode: HTMLElement | null): ContextualFocusState {
  const noop = (): void => {};
  return resolveFocusStateFromTarget(pageEl, targetNode ?? pageEl, noop, noop, false);
}

/** 页面视图里可整体选中、缩放的对象 (与 resolveFocusStateFromTarget 的判断一致)。 */
export function findSelectableWriterObject(node: HTMLElement): HTMLElement | null {
  const img = node.closest<HTMLElement>("img");
  if (img) return img;
  const shape = node.closest<HTMLElement>("[data-wo-shape], svg");
  if (!shape) return null;
  return shape.closest<HTMLElement>("[data-wo-shape]") ?? (shape.parentElement as HTMLElement | null);
}

let activeWriterTableDragMouseUp: (() => void) | null = null;

export function disposeWriterObjectListeners(): void {
  if (activeWriterTableDragMouseUp && typeof window !== "undefined") {
    window.removeEventListener("mouseup", activeWriterTableDragMouseUp);
  }
  activeWriterTableDragMouseUp = null;
}

function attachOneShotTableDragMouseUp(onResetAnchor: () => void): void {
  if (typeof window === "undefined") return;
  disposeWriterObjectListeners();
  const onDragUp = (): void => {
    window.removeEventListener("mouseup", onDragUp);
    if (activeWriterTableDragMouseUp === onDragUp) activeWriterTableDragMouseUp = null;
    onResetAnchor();
  };
  activeWriterTableDragMouseUp = onDragUp;
  window.addEventListener("mouseup", onDragUp);
}

export function bindWriterContextualObjectObserver(
  pageEl: HTMLElement,
  onTriggerCmd: (cmdId: string, payload?: string, label?: string) => void,
  onMutated: () => void,
  onContextChange?: (state: ContextualFocusState) => void
): void {
  let prevSignature = "";
  let dragAnchorCell: HTMLTableCellElement | null = null;
  bindTableColumnBorderResize(pageEl, onMutated);

  pageEl.addEventListener("mousedown", (mouseEv) => {
    const targetNode = mouseEv.target as HTMLElement | null;
    if (!targetNode) return;
    if (mouseEv.button === 0) {
      const hitCell = targetNode.closest<HTMLTableCellElement>("td, th");
      if (hitCell && pageEl.contains(hitCell)) {
        dragAnchorCell = hitCell;
        hitCell.closest("table")?.querySelectorAll("[data-wo-cell-selected]").forEach((el) => el.removeAttribute("data-wo-cell-selected"));
        attachOneShotTableDragMouseUp(() => { dragAnchorCell = null; });
      } else {
        dragAnchorCell = null;
        pageEl.querySelectorAll("[data-wo-cell-selected]").forEach((el) => el.removeAttribute("data-wo-cell-selected"));
      }
    }
    const nextState = resolveFocusStateFromTarget(pageEl, targetNode, onTriggerCmd, onMutated);
    const sig = `${nextState.contextKind}:${nextState.contextualTabIds.join(",")}:${String(nextState.shouldRaiseFirstTab)}`;
    if (sig !== prevSignature) {
      prevSignature = sig;
      onContextChange?.(nextState);
    }
  });
  pageEl.addEventListener("mouseover", (overEv) => {
    if (!dragAnchorCell || !(overEv.buttons & 1)) return;
    const hoverCell = (overEv.target as HTMLElement | null)?.closest<HTMLTableCellElement>("td, th") ?? null;
    const tableEl = dragAnchorCell.closest("table");
    if (tableEl && hoverCell && tableEl.contains(hoverCell)) {
      markTableRectSelectionBetweenCells(tableEl, dragAnchorCell, hoverCell);
    }
  });
}

function applyPictureOrShapeWrapping(targetEl: HTMLElement, normCmd: string): void {
  if (normCmd.includes("square") || normCmd.includes("tight")) {
    targetEl.style.float = targetEl.style.float === "left" ? "right" : "left";
    targetEl.style.display = "inline-block";
    targetEl.style.margin = targetEl.style.float === "left" ? "4px 14px 8px 0" : "4px 0 8px 14px";
    return;
  }
  if (normCmd.includes("topandbottom")) {
    targetEl.style.float = "none";
    targetEl.style.display = "block";
    targetEl.style.margin = "12px auto";
    return;
  }
  if (normCmd.includes("inlinewithtext")) {
    targetEl.style.float = "none";
    targetEl.style.display = "inline-block";
    targetEl.style.margin = "4px";
    return;
  }
  const curFloat = targetEl.style.float;
  targetEl.style.float = curFloat === "left" ? "right" : curFloat === "right" ? "none" : "left";
  targetEl.style.margin = targetEl.style.float === "left" ? "4px 14px 8px 0" : targetEl.style.float === "right" ? "4px 0 8px 14px" : "4px";
}

function applyDrawingRotationOrFlip(targetEl: HTMLElement, normCmd: string): void {
  if (normCmd.includes("fliphorizontal")) {
    mutateElementTransform(targetEl, "flipX");
    return;
  }
  if (normCmd.includes("flipvertical")) {
    mutateElementTransform(targetEl, "flipY");
    return;
  }
  mutateElementTransform(targetEl, normCmd.includes("rotateleft") ? "left90" : "right90");
}

function applyDrawingVisualEffectsCommand(
  targetEl: HTMLElement,
  normCmd: string,
  payloadValue?: string
): boolean {
  if (normCmd.includes("contrast") || normCmd.includes("pictureeffect")) {
    const curVal = Number.parseInt(targetEl.dataset.woContrast ?? "100", 10) || 100;
    const nextVal = normCmd.includes("less") ? Math.max(50, curVal - CONTRAST_DELTA_PCT) : curVal + CONTRAST_DELTA_PCT;
    targetEl.dataset.woContrast = String(nextVal);
    targetEl.style.filter = `contrast(${nextVal}%)`;
    return true;
  }
  if (normCmd.includes("picturecrop")) {
    targetEl.style.borderRadius = targetEl.style.borderRadius === "12px" ? "0" : "12px";
    return true;
  }
  if (normCmd.includes("picturesettransparentcolor")) {
    targetEl.style.opacity = targetEl.style.opacity === "0.72" ? "1" : "0.72";
    return true;
  }
  if (normCmd.includes("fillcolor") && payloadValue?.startsWith("#")) {
    targetEl.style.backgroundColor = payloadValue;
    return true;
  }
  if (normCmd.includes("linecolor") && payloadValue?.startsWith("#")) {
    targetEl.style.border = `2px solid ${payloadValue}`;
    return true;
  }
  return false;
}

export function applyContextualObjectCommand(
  pageEl: HTMLElement,
  normCmd: string,
  payloadValue?: string
): boolean {
  if (activeCellElement && pageEl.contains(activeCellElement)) {
    if (applyUiTableCommand(pageEl, activeCellElement, normCmd, payloadValue)) return true;
  }
  const targetEl = activeDrawingElement && pageEl.contains(activeDrawingElement) ? activeDrawingElement : null;
  const syncSelection = (): void => {
    if (targetEl) selectWriterDrawingObject(pageEl, targetEl);
  };
  if (applyExtendedDrawingAndTextToolCommand(pageEl, targetEl, normCmd, payloadValue, syncSelection)) {
    return true;
  }
  if (!targetEl) return false;
  if (normCmd === "addtext" || normCmd === "edittext") {
    targetEl.contentEditable = "true";
    targetEl.focus();
    return true;
  }

  if (normCmd.includes("rotate") || normCmd.includes("flip")) {
    applyDrawingRotationOrFlip(targetEl, normCmd);
    return true;
  }
  if (normCmd.includes("resetsize")) {
    targetEl.style.width = "";
    targetEl.style.height = "";
    targetEl.style.transform = "";
    return true;
  }
  if (normCmd.includes("textwrapping") || normCmd.includes("wraptext")) {
    applyPictureOrShapeWrapping(targetEl, normCmd);
    return true;
  }
  return applyDrawingVisualEffectsCommand(targetEl, normCmd, payloadValue);
}

const HEX_COLOR_REGEX = /^#[0-9a-fA-F]{6}$/;

/**
 * 颜色类命令带「#rrggbb」参数时作用于当前对象：文本填充 / 文本轮廓作用于选中的形状或文本框中的文字，
 * 表格边框颜色作用于光标所在表格的全部单元格边框。返回 true 表示已处理。
 */
export function applyObjectColorCommand(pageEl: HTMLElement, normCmd: string, payloadValue?: string): boolean {
  if (!payloadValue || !HEX_COLOR_REGEX.test(payloadValue)) return false;
  if (normCmd === "tablebordercolor") {
    const tableEl = getActiveTableElement(pageEl);
    if (!tableEl) return false;
    tableEl.querySelectorAll<HTMLElement>("td, th").forEach((cellEl) => { cellEl.style.borderColor = payloadValue; });
    return true;
  }
  const drawingEl = activeDrawingElement && pageEl.contains(activeDrawingElement) ? activeDrawingElement : null;
  if (!drawingEl) return false;
  if (normCmd === "textfill") {
    drawingEl.style.color = payloadValue;
    return true;
  }
  if (normCmd === "fontoutline") {
    drawingEl.style.setProperty("-webkit-text-stroke", `1px ${payloadValue}`);
    return true;
  }
  return false;
}
