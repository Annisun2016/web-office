import { getSelectedBlockElements, peekWriterRange, restoreWriterSelection } from "./WriterSelectionEngine";

const BLOCK_OR_CELL_SELECTOR = "td, th, p, h1, h2, h3, h4, h5, h6, li, blockquote, pre";
const DEFAULT_BORDER_CSS = "1px solid #1f2329";
let activePenBorderCss = DEFAULT_BORDER_CSS;
let lastBorderSubCmd = "RbTableOutsideBorder";

export function setActiveBorderPenCss(borderCss: string): void {
  if (borderCss && borderCss !== "none") activePenBorderCss = borderCss;
}

export function getLastBorderSubCommand(): string {
  return lastBorderSubCmd;
}

type BorderCommandKind =
  | "none"
  | "top"
  | "bottom"
  | "left"
  | "right"
  | "all"
  | "outside"
  | "cross"
  | "hmiddle"
  | "vmiddle";

function resolveBorderKind(normCmd: string): BorderCommandKind {
  if (normCmd.includes("noborder")) return "none";
  if (normCmd.includes("topborder")) return "top";
  if (normCmd.includes("bottomborder")) return "bottom";
  if (normCmd.includes("leftborder")) return "left";
  if (normCmd.includes("rightborder")) return "right";
  if (normCmd.includes("allborder")) return "all";
  if (normCmd.includes("hmiddle")) return "hmiddle";
  if (normCmd.includes("vmiddle")) return "vmiddle";
  if (normCmd.includes("cross")) return "cross";
  return "outside";
}

function collectSelectedTableCells(pageEl: HTMLElement): HTMLTableCellElement[] {
  const range = peekWriterRange(pageEl) ?? restoreWriterSelection(pageEl);
  const startEl =
    range.startContainer.nodeType === Node.ELEMENT_NODE
      ? (range.startContainer as HTMLElement)
      : range.startContainer.parentElement;
  const startCell = startEl?.closest<HTMLTableCellElement>("td, th");
  if (!startCell || !pageEl.contains(startCell)) return [];
  const tableEl = startCell.closest("table");
  if (!tableEl) return [startCell];
  if (range.collapsed) {
    const marked = Array.from(tableEl.querySelectorAll<HTMLTableCellElement>("td[data-wo-table-sel], th[data-wo-table-sel]"));
    return marked.length > 0 ? marked : [startCell];
  }
  const hit = Array.from(tableEl.querySelectorAll<HTMLTableCellElement>("td, th")).filter((cell) => range.intersectsNode(cell));
  return hit.length > 0 ? hit : [startCell];
}

function resolvePenBorderCss(targetEl: HTMLElement): string {
  const tableEl = targetEl.closest("table");
  const width = tableEl?.dataset.woBorderWidth || "";
  const style = tableEl?.dataset.woBorderStyle || "";
  const color = tableEl?.dataset.woBorderColor || "";
  if (tableEl && (width || style || color)) {
    return `${width || "1px"} ${style || "solid"} ${color || "#1f2329"}`;
  }
  return activePenBorderCss;
}

function clearCellAdjacentEdges(cellEl: HTMLTableCellElement): void {
  const rowEl = cellEl.parentElement as HTMLTableRowElement | null;
  const tableEl = cellEl.closest("table");
  if (!rowEl || !tableEl) return;
  const rIdx = rowEl.rowIndex;
  const cIdx = cellEl.cellIndex;
  const prevCol = rowEl.cells[cIdx - 1];
  const nextCol = rowEl.cells[cIdx + 1];
  const prevRowCell = tableEl.rows[rIdx - 1]?.cells[cIdx];
  const nextRowCell = tableEl.rows[rIdx + 1]?.cells[cIdx];
  if (prevCol) prevCol.style.borderRight = "none";
  if (nextCol) nextCol.style.borderLeft = "none";
  if (prevRowCell) prevRowCell.style.borderBottom = "none";
  if (nextRowCell) nextRowCell.style.borderTop = "none";
}

function toggleCellSideBorder(cell: HTMLTableCellElement, prop: "borderTop" | "borderBottom" | "borderLeft" | "borderRight", borderCss: string): void {
  const cur = cell.style[prop];
  const hasVisible = Boolean(cur && cur !== "none" && !cur.startsWith("0"));
  cell.style[prop] = hasVisible ? "none" : borderCss;
}

function applyBorderToTableCells(cells: HTMLTableCellElement[], kind: BorderCommandKind): void {
  const borderCss = resolvePenBorderCss(cells[0]);
  const allRows = Array.from(new Set(cells.map((cell) => (cell.parentElement as HTMLTableRowElement).rowIndex))).sort(
    (leftIdx, rightIdx) => leftIdx - rightIdx
  );
  const allCols = Array.from(new Set(cells.map((cell) => cell.cellIndex))).sort(
    (leftIdx, rightIdx) => leftIdx - rightIdx
  );
  const minR = allRows[0];
  const maxR = allRows[allRows.length - 1];
  const minC = allCols[0];
  const maxC = allCols[allCols.length - 1];

  for (const cell of cells) {
    const rowIdx = (cell.parentElement as HTMLTableRowElement).rowIndex;
    const colIdx = cell.cellIndex;
    if (kind === "none") {
      cell.style.border = "none";
      clearCellAdjacentEdges(cell);
    } else if (kind === "top" && rowIdx === minR) toggleCellSideBorder(cell, "borderTop", borderCss);
    else if (kind === "bottom" && rowIdx === maxR) toggleCellSideBorder(cell, "borderBottom", borderCss);
    else if (kind === "left" && colIdx === minC) toggleCellSideBorder(cell, "borderLeft", borderCss);
    else if (kind === "right" && colIdx === maxC) toggleCellSideBorder(cell, "borderRight", borderCss);
    else if (kind === "all") cell.style.border = borderCss;
    else if (kind === "outside") {
      if (rowIdx === minR) cell.style.borderTop = borderCss;
      if (rowIdx === maxR) cell.style.borderBottom = borderCss;
      if (colIdx === minC) cell.style.borderLeft = borderCss;
      if (colIdx === maxC) cell.style.borderRight = borderCss;
    } else if (kind === "cross" || kind === "hmiddle" || kind === "vmiddle") {
      if ((kind === "cross" || kind === "hmiddle") && rowIdx > minR) cell.style.borderTop = borderCss;
      if ((kind === "cross" || kind === "hmiddle") && rowIdx < maxR) cell.style.borderBottom = borderCss;
      if ((kind === "cross" || kind === "vmiddle") && colIdx > minC) cell.style.borderLeft = borderCss;
      if ((kind === "cross" || kind === "vmiddle") && colIdx < maxC) cell.style.borderRight = borderCss;
    }
  }
}

function toggleBlockSideBorder(blk: HTMLElement, prop: "borderTop" | "borderBottom" | "borderLeft" | "borderRight", borderCss: string): void {
  const cur = blk.style[prop];
  const hasVisible = Boolean(cur && cur !== "none" && !cur.startsWith("0"));
  blk.style[prop] = hasVisible ? "" : borderCss;
}

function resolveParagraphTargets(pageEl: HTMLElement): HTMLElement[] {
  const blocks = getSelectedBlockElements(pageEl).filter((el) => el !== pageEl);
  if (blocks.length > 0) return blocks;
  const range = peekWriterRange(pageEl);
  const el = range?.startContainer instanceof HTMLElement ? range.startContainer : range?.startContainer.parentElement;
  const found = el?.closest<HTMLElement>(BLOCK_OR_CELL_SELECTOR);
  return found && found !== pageEl && pageEl.contains(found) ? [found] : [];
}

function applyBorderToParagraphs(blocks: HTMLElement[], kind: BorderCommandKind): void {
  const borderCss = activePenBorderCss;
  const lastIdx = blocks.length - 1;
  blocks.forEach((blk, idx) => {
    if (kind === "none") {
      blk.style.border = "";
      delete blk.dataset.woBorderBetween;
    } else if (kind === "top") {
      if (idx === 0) toggleBlockSideBorder(blk, "borderTop", borderCss);
    } else if (kind === "bottom") {
      if (idx === lastIdx) toggleBlockSideBorder(blk, "borderBottom", borderCss);
    } else if (kind === "left") {
      toggleBlockSideBorder(blk, "borderLeft", borderCss);
    } else if (kind === "right") {
      toggleBlockSideBorder(blk, "borderRight", borderCss);
    } else if (kind === "all") {
      blk.style.border = borderCss;
    } else if (kind === "outside") {
      if (idx === 0) blk.style.borderTop = borderCss;
      if (idx === lastIdx) blk.style.borderBottom = borderCss;
      blk.style.borderLeft = borderCss;
      blk.style.borderRight = borderCss;
    } else if ((kind === "cross" || kind === "hmiddle") && blocks.length > 1) {
      if (idx > 0) blk.style.borderTop = borderCss;
      if (idx < lastIdx) blk.style.borderBottom = borderCss;
    }
  });
}

/** 处理表格线型、线宽与笔颜色工具命令。 */
export function handleTableBorderToolCommand(
  pageEl: HTMLElement,
  normCmd: string,
  payloadValue?: string
): boolean {
  const cells = collectSelectedTableCells(pageEl);
  const activeTable = cells[0]?.closest("table") ?? pageEl.querySelector("table");
  if (normCmd.startsWith("borderstyle_")) {
    const style = normCmd.replace("borderstyle_", "").toLowerCase();
    if (activeTable) activeTable.dataset.woBorderStyle = style;
    const curWidth = activeTable?.dataset.woBorderWidth || "1px";
    const curColor = activeTable?.dataset.woBorderColor || "#1f2329";
    setActiveBorderPenCss(`${curWidth} ${style} ${curColor}`);
    return true;
  }
  if (normCmd.startsWith("borderwidth_")) {
    const ptStr = normCmd.replace("borderwidth_", "").replace("_", ".");
    const widthCss = `${ptStr}pt`;
    if (activeTable) activeTable.dataset.woBorderWidth = widthCss;
    const curStyle = activeTable?.dataset.woBorderStyle || "solid";
    const curColor = activeTable?.dataset.woBorderColor || "#1f2329";
    setActiveBorderPenCss(`${widthCss} ${curStyle} ${curColor}`);
    return true;
  }
  if ((normCmd === "tablebordercolor" || normCmd === "moretablebordercolor") && payloadValue?.startsWith("#")) {
    if (activeTable) activeTable.dataset.woBorderColor = payloadValue;
    const curWidth = activeTable?.dataset.woBorderWidth || "1px";
    const curStyle = activeTable?.dataset.woBorderStyle || "solid";
    setActiveBorderPenCss(`${curWidth} ${curStyle} ${payloadValue}`);
    return true;
  }
  return false;
}

/** 统一执行段落与表格 11 类框线命令（上/下/左/右/无/所有/外侧/内部/内横/内竖）。 */
export function applyParagraphAndTableBorders(
  pageEl: HTMLElement,
  normCmd: string,
  payloadValue?: string
): boolean {
  if (handleTableBorderToolCommand(pageEl, normCmd, payloadValue)) return true;
  const effectiveCmd = normCmd === "rbtableoutsideborder" ? lastBorderSubCmd.toLowerCase() : normCmd;
  if (normCmd !== "rbtableoutsideborder") lastBorderSubCmd = normCmd;
  const kind = resolveBorderKind(effectiveCmd);
  const cells = collectSelectedTableCells(pageEl);
  if (cells.length > 0) {
    applyBorderToTableCells(cells, kind);
    return true;
  }
  const blocks = resolveParagraphTargets(pageEl);
  if (blocks.length === 0) return false;
  applyBorderToParagraphs(blocks, kind);
  return true;
}
