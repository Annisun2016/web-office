import type { TextDirectionMode } from "../TextDirectionSettings";
import type { TypoNotesConfig, TypoParagraphProps, TypoRunProps } from "./TypoModel";
import { LINE_SPACING_SINGLE_240THS } from "./TypoUnits";

/**
 * 简体中文默认文档模板 (Normal.dotm) 的版面基准参数：
 *   w:sectPr (pgSz / pgMar / cols / docGrid)、Normal 样式 (sz=21, jc=both, widowControl=0, kern=2)、
 *   Normal Table (tblCellMar)、settings.xml (defaultTabStop=420、compressPunctuation、compat)、
 *   主题 minorFont (latin=Calibri，Hans=宋体)。
 * 模板中未出现的段落属性取 ECMA-376 省略默认值 (kinsoku / overflowPunct / autoSpaceDE / autoSpaceDN / snapToGrid 均为 true)。
 */
export interface TypoDocGrid {
  type: "default" | "lines" | "linesAndChars" | "snapToChars";
  linePitchTw: number;
  charSpace: number;
  charsPerLine?: number;
  charSpaceDxt?: number;
}

export interface TypoSectionGeometry {
  pageWidthTw: number;
  pageHeightTw: number;
  marginTopTw: number;
  marginBottomTw: number;
  marginLeftTw: number;
  marginRightTw: number;
  headerTw: number;
  footerTw: number;
  gutterTw: number;
  colSpaceTw: number;
  docGrid: TypoDocGrid;
  writingDirection?: TextDirectionMode;
  gutterPosition?: "left" | "top";
  mirrorMargins?: boolean;
  notesConfig?: TypoNotesConfig;
}

export interface TypoPageEffectiveMargins {
  readonly leftTw: number;
  readonly rightTw: number;
  readonly topTw: number;
  readonly bottomTw: number;
}

export function resolveSectionMarginsForPage(
  section: TypoSectionGeometry,
  pageIndex: number
): TypoPageEffectiveMargins {
  const isTopGutter = section.gutterPosition === "top";
  const gutterOffsetTw = section.gutterTw > 0 ? section.gutterTw : 0;
  const topTw = section.marginTopTw + (isTopGutter ? gutterOffsetTw : 0);
  const bottomTw = section.marginBottomTw;

  if (!section.mirrorMargins) {
    const leftTw = section.marginLeftTw + (!isTopGutter ? gutterOffsetTw : 0);
    return { leftTw, rightTw: section.marginRightTw, topTw, bottomTw };
  }

  // 对称页边距：奇数页（0-based pageIndex 为偶数）内侧边距在左，偶数页内侧边距翻转到右
  const isOddPage = (pageIndex + 1) % 2 === 1;
  const insideMarginTw = section.marginLeftTw + (!isTopGutter ? gutterOffsetTw : 0);
  const outsideMarginTw = section.marginRightTw;

  const leftTw = isOddPage ? insideMarginTw : outsideMarginTw;
  const rightTw = isOddPage ? outsideMarginTw : insideMarginTw;
  return { leftTw, rightTw, topTw, bottomTw };
}

export interface TypoDocumentSettings {
  defaultTabStopTw: number;
  compressPunctuation: boolean;
  balanceSingleByteDoubleByteWidth: boolean;
  adjustLineHeightInTable: boolean;
  useFELayout: boolean;
  doNotExpandShiftReturn: boolean;
}

export interface TypoTableCellMargins {
  topTw: number;
  bottomTw: number;
  leftTw: number;
  rightTw: number;
}

export const NORMAL_DOTM_SECTION: Readonly<TypoSectionGeometry> = Object.freeze({
  pageWidthTw: 11906,
  pageHeightTw: 16838,
  marginTopTw: 1440,
  marginBottomTw: 1440,
  marginLeftTw: 1800,
  marginRightTw: 1800,
  headerTw: 851,
  footerTw: 992,
  gutterTw: 0,
  colSpaceTw: 425,
  docGrid: Object.freeze({ type: "lines", linePitchTw: 312, charSpace: 0 })
});

export const NORMAL_DOTM_SETTINGS: Readonly<TypoDocumentSettings> = Object.freeze({
  defaultTabStopTw: 420,
  compressPunctuation: true,
  balanceSingleByteDoubleByteWidth: true,
  adjustLineHeightInTable: true,
  useFELayout: true,
  doNotExpandShiftReturn: true
});

export const NORMAL_TABLE_CELL_MARGINS: Readonly<TypoTableCellMargins> = Object.freeze({
  topTw: 0,
  bottomTw: 0,
  leftTw: 108,
  rightTw: 108
});

/** 主题 minorEastAsia (Hans) 与 minorHAnsi。 */
export const NORMAL_THEME_EAST_ASIA_FONT = "宋体";
export const NORMAL_THEME_ASCII_FONT = "Calibri";
/** Normal 样式 w:sz=21 → 五号 10.5pt。 */
export const NORMAL_FONT_SIZE_HALF_PT = 21;

export const NORMAL_RUN_PROPS: Readonly<TypoRunProps> = Object.freeze({
  eastAsiaFont: NORMAL_THEME_EAST_ASIA_FONT,
  asciiFont: NORMAL_THEME_ASCII_FONT,
  fontSizeHalfPt: NORMAL_FONT_SIZE_HALF_PT,
  bold: false,
  italic: false,
  color: "#000000"
});

export const NORMAL_PARAGRAPH_PROPS: Readonly<TypoParagraphProps> = Object.freeze({
  jc: "both",
  indLeftTw: 0,
  indRightTw: 0,
  indFirstLineTw: 0,
  spacingBeforeTw: 0,
  spacingAfterTw: 0,
  lineRule: "auto",
  lineValue: LINE_SPACING_SINGLE_240THS,
  snapToGrid: true,
  kinsoku: true,
  overflowPunct: true,
  autoSpaceDE: true,
  autoSpaceDN: true,
  widowControl: false
});

export function getBodyWidthTw(section: TypoSectionGeometry): number {
  return section.pageWidthTw - section.marginLeftTw - section.marginRightTw - section.gutterTw;
}

export function getBodyHeightTw(section: TypoSectionGeometry): number {
  return section.pageHeightTw - section.marginTopTw - section.marginBottomTw;
}

/** docGrid type=lines 时每页可容纳的网格行数：版心净高 13958 / 312 = 44.73 → 44 行。 */
export function getGridLinesPerPage(section: TypoSectionGeometry): number {
  if (section.docGrid.type === "default" || section.docGrid.linePitchTw <= 0) return 0;
  return Math.floor(getBodyHeightTw(section) / section.docGrid.linePitchTw);
}
