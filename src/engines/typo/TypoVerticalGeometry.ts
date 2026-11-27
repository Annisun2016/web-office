import type { TextDirectionMode } from "../TextDirectionSettings";
import type { TypoLineLayout, TypoPositionedGlyph } from "./TypoModel";
import type { TypoSectionGeometry } from "./TypoNormalDotmBaseline";

export interface VerticalColumnMetrics {
  colLeftTw: number;
  colWidthTw: number;
  colStartYTw: number;
  isBottomToTop: boolean;
  isRightToLeftCols: boolean;
}

export function isBottomToTopVerticalMode(mode: TextDirectionMode | undefined): boolean {
  return mode === "rotate270";
}

export function isRightToLeftVerticalCols(mode: TextDirectionMode | undefined): boolean {
  return mode === "verticalRl" || mode === "rotate90";
}

export function computeVerticalColumnMetrics(
  sec: TypoSectionGeometry,
  itemTopTw: number,
  line: TypoLineLayout
): VerticalColumnMetrics {
  const mode = sec.writingDirection;
  const isRightToLeftCols = isRightToLeftVerticalCols(mode);
  const isBottomToTop = isBottomToTopVerticalMode(mode);
  const colWidthTw = Math.max(120, line.heightTw);
  const bodyLeftTw = sec.marginLeftTw;
  const bodyRightTw = sec.pageWidthTw - sec.marginRightTw;
  const colLeftTw = isRightToLeftCols
    ? Math.max(bodyLeftTw, bodyRightTw - itemTopTw - colWidthTw)
    : bodyLeftTw + itemTopTw;
  const colStartYTw = isBottomToTop
    ? sec.pageHeightTw - sec.marginBottomTw - line.leftTw
    : sec.marginTopTw + line.leftTw;
  return {
    colLeftTw,
    colWidthTw,
    colStartYTw,
    isBottomToTop,
    isRightToLeftCols
  };
}

export function mapLogicalOffsetToVerticalBoundaryYTw(
  metrics: VerticalColumnMetrics,
  logicalXTw: number
): number {
  return metrics.isBottomToTop
    ? metrics.colStartYTw - logicalXTw
    : metrics.colStartYTw + logicalXTw;
}

export function mapGlyphToVerticalPhysicalTopTw(
  metrics: VerticalColumnMetrics,
  glyph: TypoPositionedGlyph,
  charIndex: number,
  stepHeightTw: number
): number {
  const startLogicalTw = glyph.xTw + charIndex * stepHeightTw;
  if (metrics.isBottomToTop) {
    return metrics.colStartYTw - startLogicalTw - stepHeightTw;
  }
  return metrics.colStartYTw + startLogicalTw;
}

export function mapVerticalClickYToLogicalXTw(
  metrics: VerticalColumnMetrics,
  clickYTw: number
): number {
  return metrics.isBottomToTop
    ? metrics.colStartYTw - clickYTw
    : clickYTw - metrics.colStartYTw;
}

export function computeVerticalColumnSpanYTw(
  metrics: VerticalColumnMetrics,
  lineAdvanceTw: number
): { minYTw: number; maxYTw: number } {
  const spanLen = Math.max(120, lineAdvanceTw);
  if (metrics.isBottomToTop) {
    return { minYTw: metrics.colStartYTw - spanLen, maxYTw: metrics.colStartYTw };
  }
  return { minYTw: metrics.colStartYTw, maxYTw: metrics.colStartYTw + spanLen };
}
