export type TextAlignmentType = "auto" | "top" | "center" | "baseline" | "bottom";

export function computeGlyphVerticalOffsetTw(
  textAlignment: TextAlignmentType | undefined,
  lineHeightTw: number,
  lineBaselineTw: number,
  glyphAscentTw: number,
  glyphDescentTw: number
): number {
  if (!textAlignment || textAlignment === "auto" || textAlignment === "baseline") {
    return 0;
  }

  if (textAlignment === "top") {
    return Math.round(glyphAscentTw - lineBaselineTw);
  }

  if (textAlignment === "center") {
    const currentCenterY = lineBaselineTw - (glyphAscentTw - glyphDescentTw) / 2;
    const targetCenterY = lineHeightTw / 2;
    return Math.round(targetCenterY - currentCenterY);
  }

  if (textAlignment === "bottom") {
    const currentBottomY = lineBaselineTw + glyphDescentTw;
    return Math.round(lineHeightTw - currentBottomY);
  }

  return 0;
}

export function parseTextAlignmentAttr(raw: string | null | undefined): TextAlignmentType | undefined {
  if (!raw) return undefined;
  const lower = raw.trim().toLowerCase();
  if (lower === "top" || lower === "center" || lower === "baseline" || lower === "bottom" || lower === "auto") {
    return lower as TextAlignmentType;
  }
  return undefined;
}
