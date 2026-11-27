/**
 * 排版引擎 度量单位换算。排版内部统一使用 twips (1/20 pt, 1/1440 inch)，
 * 与 OpenXML `w:pgSz` / `w:pgMar` / `w:docGrid` / `w:spacing` 的存储单位一致。
 */
export const TWIPS_PER_PT = 20;
export const TWIPS_PER_INCH = 1440;
export const CSS_PX_PER_INCH = 96;
export const TWIPS_PER_CSS_PX = TWIPS_PER_INCH / CSS_PX_PER_INCH;
export const LINE_SPACING_SINGLE_240THS = 240;
export const TYPO_EPSILON_TW = 0.01;

export function twipsToCssPx(twips: number): number {
  return twips / TWIPS_PER_CSS_PX;
}

export function cssPxToTwips(px: number): number {
  return px * TWIPS_PER_CSS_PX;
}

export function ptToTwips(pt: number): number {
  return pt * TWIPS_PER_PT;
}

export function twipsToPt(twips: number): number {
  return twips / TWIPS_PER_PT;
}

export function halfPtToTwips(halfPt: number): number {
  return (halfPt * TWIPS_PER_PT) / 2;
}
