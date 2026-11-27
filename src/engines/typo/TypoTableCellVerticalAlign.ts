export type CellVerticalAlign = "top" | "middle" | "bottom";

export function resolveCellVerticalAlign(cellEl: Element | null | undefined): CellVerticalAlign {
  if (!cellEl) return "top";
  const inlineValign = cellEl.getAttribute("style");
  const match = inlineValign?.match(/vertical-align\s*:\s*([a-z]+)/i);
  const cssAlign = (match?.[1] ?? "").toLowerCase();
  if (cssAlign === "middle" || cssAlign === "center") return "middle";
  if (cssAlign === "bottom") return "bottom";
  if (cssAlign === "top") return "top";

  const attrValign = (cellEl.getAttribute("valign") ?? "").toLowerCase();
  if (attrValign === "middle" || attrValign === "center") return "middle";
  if (attrValign === "bottom") return "bottom";
  if (attrValign === "top") return "top";

  return "top";
}

export function computeCellVerticalOffsetTw(
  cellHeightTw: number,
  contentHeightTw: number,
  align: CellVerticalAlign
): number {
  if (cellHeightTw <= contentHeightTw) return 0;
  const availableSpaceTw = cellHeightTw - contentHeightTw;
  switch (align) {
    case "middle":
      return Math.floor(availableSpaceTw / 2);
    case "bottom":
      return availableSpaceTw;
    case "top":
    default:
      return 0;
  }
}

export function computeCellVerticalOffsetPt(
  cellHeightPt: number,
  contentHeightPt: number,
  align: CellVerticalAlign
): number {
  if (cellHeightPt <= contentHeightPt) return 0;
  const availableSpacePt = cellHeightPt - contentHeightPt;
  switch (align) {
    case "middle":
      return Math.round((availableSpacePt / 2) * 100) / 100;
    case "bottom":
      return Math.round(availableSpacePt * 100) / 100;
    case "top":
    default:
      return 0;
  }
}

export function applyCellVerticalAlignmentStyles(tableEl: HTMLTableElement): void {
  for (const row of Array.from(tableEl.rows)) {
    for (const cell of Array.from(row.cells)) {
      const align = resolveCellVerticalAlign(cell);
      cell.style.verticalAlign = align;
    }
  }
}
