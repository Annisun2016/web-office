import { isWriterStructureLockedByPolicy } from "../docspace/editorWatermarkAndGuards";

export const TABLE_RESIZE_HIT_PX = 4;
export const MIN_TABLE_COL_WIDTH_PX = 20;
export const MIN_TABLE_ROW_HEIGHT_PX = 16;
export const TABLE_RESIZE_COL_GUIDE_ID = "wo-table-resize-guide-col";
export const TABLE_RESIZE_ROW_GUIDE_ID = "wo-table-resize-guide-row";

export interface BorderResizeTarget {
  cell: HTMLTableCellElement;
  table: HTMLTableElement;
  row: HTMLTableRowElement;
  direction: "col" | "row";
  colIndex: number;
  startWidthPx: number;
  startHeightPx: number;
}

export function getLogicalColumnIndex(cell: HTMLTableCellElement): number {
  const row = cell.parentElement as HTMLTableRowElement | null;
  if (!row) return cell.cellIndex;
  let logicalIndex = 0;
  for (const sibling of Array.from(row.cells)) {
    if (sibling === cell) return logicalIndex;
    logicalIndex += sibling.colSpan || 1;
  }
  return logicalIndex;
}

export function applyColumnWidthToTable(
  table: HTMLTableElement,
  targetColIndex: number,
  newWidthPx: number
): void {
  const safeWidthPx = Math.max(MIN_TABLE_COL_WIDTH_PX, Math.round(newWidthPx));
  for (const row of Array.from(table.rows)) {
    let currentLogicalIndex = 0;
    for (const cell of Array.from(row.cells)) {
      const span = cell.colSpan || 1;
      if (currentLogicalIndex === targetColIndex && span === 1) {
        cell.style.width = `${safeWidthPx}px`;
        break;
      }
      currentLogicalIndex += span;
    }
  }
}

export function applyRowHeightToTableRow(
  row: HTMLTableRowElement,
  newHeightPx: number
): void {
  const safeHeightPx = Math.max(MIN_TABLE_ROW_HEIGHT_PX, Math.round(newHeightPx));
  row.style.height = `${safeHeightPx}px`;
  for (const cell of Array.from(row.cells)) {
    cell.style.height = `${safeHeightPx}px`;
  }
}

export function findResizableBorderAt(
  target: EventTarget | null,
  clientX: number,
  clientY: number
): BorderResizeTarget | null {
  const cell = (target as HTMLElement | null)?.closest<HTMLTableCellElement>("td, th");
  if (!cell) return null;
  const row = cell.parentElement as HTMLTableRowElement | null;
  const table = cell.closest<HTMLTableElement>("table");
  if (!row || !table) return null;

  const rect = cell.getBoundingClientRect();
  const isNearRight = Math.abs(rect.right - clientX) <= TABLE_RESIZE_HIT_PX;
  const isNearBottom = Math.abs(rect.bottom - clientY) <= TABLE_RESIZE_HIT_PX;
  if (!isNearRight && !isNearBottom) return null;

  const direction: "col" | "row" = isNearRight ? "col" : "row";
  return {
    cell,
    table,
    row,
    direction,
    colIndex: getLogicalColumnIndex(cell),
    startWidthPx: rect.width,
    startHeightPx: rect.height
  };
}

function ensureResizeGuide(guideId: string, className: string, hostEl: HTMLElement): HTMLElement {
  let guide = document.getElementById(guideId);
  if (!guide) {
    guide = document.createElement("div");
    guide.id = guideId;
    guide.className = className;
    hostEl.appendChild(guide);
  }
  guide.style.display = "block";
  return guide;
}

function updateResizeGuidePosition(
  guide: HTMLElement,
  direction: "col" | "row",
  clientX: number,
  clientY: number,
  pageRect: DOMRect
): void {
  if (direction === "col") {
    guide.style.left = `${clientX - pageRect.left}px`;
    guide.style.top = "0px";
    guide.style.height = `${pageRect.height}px`;
  } else {
    guide.style.top = `${clientY - pageRect.top}px`;
    guide.style.left = "0px";
    guide.style.width = `${pageRect.width}px`;
  }
}

function hideResizeGuides(): void {
  const colGuide = document.getElementById(TABLE_RESIZE_COL_GUIDE_ID);
  if (colGuide) colGuide.style.display = "none";
  const rowGuide = document.getElementById(TABLE_RESIZE_ROW_GUIDE_ID);
  if (rowGuide) rowGuide.style.display = "none";
}

export function removeTableResizeGuides(): void {
  if (typeof document === "undefined") return;
  document.getElementById(TABLE_RESIZE_COL_GUIDE_ID)?.remove();
  document.getElementById(TABLE_RESIZE_ROW_GUIDE_ID)?.remove();
}

interface ActiveResizeSession {
  target: BorderResizeTarget;
  startX: number;
  startY: number;
  guideEl: HTMLElement;
}

function applyResizeDragMove(pageEl: HTMLElement, session: ActiveResizeSession, moveEv: MouseEvent): void {
  const pageRect = pageEl.getBoundingClientRect();
  if (session.target.direction === "col") {
    applyColumnWidthToTable(session.target.table, session.target.colIndex, session.target.startWidthPx + (moveEv.clientX - session.startX));
  } else {
    applyRowHeightToTableRow(session.target.row, session.target.startHeightPx + (moveEv.clientY - session.startY));
  }
  updateResizeGuidePosition(session.guideEl, session.target.direction, moveEv.clientX, moveEv.clientY, pageRect);
}

function handleTableResizeHoverOrDrag(
  pageEl: HTMLElement,
  moveEv: MouseEvent,
  getSession: () => ActiveResizeSession | null,
  clearSession: () => void
): void {
  if (isWriterStructureLockedByPolicy()) {
    if (getSession()) {
      clearSession();
      hideResizeGuides();
    }
    pageEl.style.cursor = "";
    return;
  }
  const activeSession = getSession();
  if (activeSession) {
    applyResizeDragMove(pageEl, activeSession, moveEv);
    return;
  }
  const hoverTarget = findResizableBorderAt(moveEv.target, moveEv.clientX, moveEv.clientY);
  if (!hoverTarget || !pageEl.contains(hoverTarget.table)) {
    pageEl.style.cursor = "";
    return;
  }
  pageEl.style.cursor = hoverTarget.direction === "col" ? "col-resize" : "row-resize";
}

function startTableResizeDragSession(
  pageEl: HTMLElement,
  downEv: MouseEvent,
  setSession: (nextSession: ActiveResizeSession | null) => void,
  onMutated: () => void
): void {
  if (isWriterStructureLockedByPolicy()) {
    pageEl.style.cursor = "";
    return;
  }
  const hit = findResizableBorderAt(downEv.target, downEv.clientX, downEv.clientY);
  if (!hit || !pageEl.contains(hit.table)) return;
  downEv.preventDefault();
  const guideId = hit.direction === "col" ? TABLE_RESIZE_COL_GUIDE_ID : TABLE_RESIZE_ROW_GUIDE_ID;
  const guideClass = hit.direction === "col" ? "wo-table-resize-guide col" : "wo-table-resize-guide row";
  const guideEl = ensureResizeGuide(guideId, guideClass, pageEl.parentElement ?? pageEl);
  updateResizeGuidePosition(guideEl, hit.direction, downEv.clientX, downEv.clientY, pageEl.getBoundingClientRect());
  setSession({ target: hit, startX: downEv.clientX, startY: downEv.clientY, guideEl });
  const onMouseUp = (): void => {
    setSession(null);
    hideResizeGuides();
    pageEl.style.cursor = "";
    window.removeEventListener("mouseup", onMouseUp);
    if (!isWriterStructureLockedByPolicy()) onMutated();
  };
  window.addEventListener("mouseup", onMouseUp);
}

export function bindTableGridResize(pageEl: HTMLElement, onMutated: () => void): () => void {
  let session: ActiveResizeSession | null = null;
  const onMouseMove = (moveEv: MouseEvent): void =>
    handleTableResizeHoverOrDrag(pageEl, moveEv, () => session, () => { session = null; });
  const onMouseDown = (downEv: MouseEvent): void =>
    startTableResizeDragSession(pageEl, downEv, (nextVal) => { session = nextVal; }, onMutated);

  pageEl.addEventListener("mousemove", onMouseMove);
  pageEl.addEventListener("mousedown", onMouseDown);
  return () => {
    pageEl.removeEventListener("mousemove", onMouseMove);
    pageEl.removeEventListener("mousedown", onMouseDown);
    removeTableResizeGuides();
  };
}
