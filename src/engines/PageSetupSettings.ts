import { WO_PAPER_SIZES_MM, type TypoDocGrid } from "./typo";

export type PageSetupTabKey = "margins" | "paper" | "layout" | "grid" | "columns";
export type PageSetupMultiPageMode = "normal" | "mirror" | "twoOnOne" | "bookFold";
export type PageSetupApplyScope = "all" | "forward" | "thisSection";
export type PageSetupSectionStart = "continuous" | "newColumn" | "newPage" | "evenPage" | "oddPage";
export type PageSetupVerticalAlign = "top" | "center" | "justified" | "bottom";
export type PageSetupGridMode = "default" | "lines" | "linesAndChars" | "snapToChars";

export interface PageSetupDialogState {
  marginTopCm: number;
  marginBottomCm: number;
  marginLeftCm: number;
  marginRightCm: number;
  gutterCm: number;
  gutterPosition: "left" | "top";
  orientation: "portrait" | "landscape";
  multiPageMode: PageSetupMultiPageMode;
  paperKey: string;
  paperWidthCm: number;
  paperHeightCm: number;
  firstPageTray: string;
  otherPagesTray: string;
  sectionStart: PageSetupSectionStart;
  isOddEvenDifferent: boolean;
  isFirstPageDifferent: boolean;
  headerDistCm: number;
  footerDistCm: number;
  verticalAlign: PageSetupVerticalAlign;
  gridDirection: "horizontal" | "vertical";
  columnsCount: number;
  columnsHasLineBetween?: boolean;
  gridMode: PageSetupGridMode;
  charsPerLine: number;
  linesPerPage: number;
  applyTo: PageSetupApplyScope;
}

export interface PageSetupValidationIssue {
  key: string;
  params?: Record<string, string | number>;
}

export const TWIPS_PER_CM = 1440 / 2.54;
export const MAX_MARGIN_CM = 55.88;
export const MIN_PAPER_CM = 0.26;
export const MAX_PAPER_CM = 55.88;
export const MIN_GRID_CHARS_PER_LINE = 1;
export const MAX_GRID_CHARS_PER_LINE = 160;
export const MIN_GRID_LINES_PER_PAGE = 1;
export const MAX_GRID_LINES_PER_PAGE = 160;
const MIN_BODY_SPAN_TW = 720;
const STANDARD_A4_BODY_HEIGHT_TW = 13958;
const STANDARD_A4_PITCH_TW = 312;

export const PAPER_OPTION_KEYS: readonly string[] = [
  "a4",
  "a3",
  "a5",
  "b4",
  "b5",
  "16k",
  "32k",
  "letter",
  "legal",
  "tabloid",
  "executive",
  "custom"
];

export function cmToTwips(cmVal: number): number {
  return Math.round(cmVal * TWIPS_PER_CM);
}

export function twipsToCm(twipsVal: number): number {
  return Number((twipsVal / TWIPS_PER_CM).toFixed(2));
}

export function getPresetPaperSizeCm(paperKey: string, isLandscape: boolean): { widthCm: number; heightCm: number } {
  const [widthMm, heightMm] = WO_PAPER_SIZES_MM[paperKey] ?? WO_PAPER_SIZES_MM.a4;
  const portraitWidthCm = Number((widthMm / 10).toFixed(2));
  const portraitHeightCm = Number((heightMm / 10).toFixed(2));
  return isLandscape
    ? { widthCm: portraitHeightCm, heightCm: portraitWidthCm }
    : { widthCm: portraitWidthCm, heightCm: portraitHeightCm };
}

export function createDefaultPageSetupState(): PageSetupDialogState {
  const size = getPresetPaperSizeCm("a4", false);
  return {
    marginTopCm: 2.54,
    marginBottomCm: 2.54,
    marginLeftCm: 3.18,
    marginRightCm: 3.18,
    gutterCm: 0,
    gutterPosition: "left",
    orientation: "portrait",
    multiPageMode: "normal",
    paperKey: "a4",
    paperWidthCm: size.widthCm,
    paperHeightCm: size.heightCm,
    firstPageTray: "default",
    otherPagesTray: "default",
    sectionStart: "newPage",
    isOddEvenDifferent: false,
    isFirstPageDifferent: false,
    headerDistCm: 1.5,
    footerDistCm: 1.75,
    verticalAlign: "top",
    gridDirection: "horizontal",
    columnsCount: 1,
    gridMode: "lines",
    charsPerLine: 39,
    linesPerPage: 44,
    applyTo: "all"
  };
}

export function computeGridLinePitchTw(state: PageSetupDialogState): number {
  const topTw = cmToTwips(state.marginTopCm);
  const bottomTw = cmToTwips(state.marginBottomCm);
  const gutterTopTw = state.gutterPosition === "top" ? cmToTwips(state.gutterCm) : 0;
  const pageHeightTw = cmToTwips(state.paperHeightCm);
  const bodyHeightTw = Math.max(MIN_BODY_SPAN_TW, pageHeightTw - topTw - bottomTw - gutterTopTw);
  if (state.linesPerPage === 44 && Math.abs(bodyHeightTw - STANDARD_A4_BODY_HEIGHT_TW) <= 30) {
    return STANDARD_A4_PITCH_TW;
  }
  return Math.max(100, Math.floor(bodyHeightTw / Math.max(1, state.linesPerPage)));
}

export function computeGridCharPitchTw(state: PageSetupDialogState): number {
  const gutterLeftTw = state.gutterPosition === "left" ? cmToTwips(state.gutterCm) : 0;
  const pageWidthTw = cmToTwips(state.paperWidthCm);
  const bodyWidthTw = Math.max(
    MIN_BODY_SPAN_TW,
    pageWidthTw - cmToTwips(state.marginLeftCm) - cmToTwips(state.marginRightCm) - gutterLeftTw
  );
  const cols = Math.max(1, state.columnsCount || 1);
  const colWidthTw = cols > 1 ? Math.max(360, Math.floor((bodyWidthTw - 425 * (cols - 1)) / cols)) : bodyWidthTw;
  return Math.max(40, Math.floor(colWidthTw / Math.max(1, state.charsPerLine)));
}

export function toTypoDocGrid(state: PageSetupDialogState): TypoDocGrid {
  const isCharGrid = state.gridMode === "linesAndChars" || state.gridMode === "snapToChars";
  const charPitchTw = isCharGrid ? computeGridCharPitchTw(state) : 0;
  const charSpaceDxt = isCharGrid ? Math.round((charPitchTw / 20 - 10.5) * 4096) : undefined;
  return {
    type: state.gridMode,
    linePitchTw: state.gridMode === "default" ? 0 : computeGridLinePitchTw(state),
    charSpace: charPitchTw,
    ...(isCharGrid ? { charsPerLine: state.charsPerLine, charSpaceDxt } : {})
  };
}

function isFiniteInRange(val: number, minVal: number, maxVal: number): boolean {
  return Number.isFinite(val) && val >= minVal && val <= maxVal;
}

function validateMarginsAndPaperNumbers(state: PageSetupDialogState): PageSetupValidationIssue | null {
  const marginFields = [state.marginTopCm, state.marginBottomCm, state.marginLeftCm, state.marginRightCm, state.gutterCm];
  if (marginFields.some((item) => !isFiniteInRange(item, 0, MAX_MARGIN_CM))) {
    return { key: "writer.pageSetupDialog.errRange", params: { min: 0, max: MAX_MARGIN_CM } };
  }
  if (!isFiniteInRange(state.headerDistCm, 0, MAX_MARGIN_CM) || !isFiniteInRange(state.footerDistCm, 0, MAX_MARGIN_CM)) {
    return { key: "writer.pageSetupDialog.errRange", params: { min: 0, max: MAX_MARGIN_CM } };
  }
  if (!isFiniteInRange(state.paperWidthCm, MIN_PAPER_CM, MAX_PAPER_CM) || !isFiniteInRange(state.paperHeightCm, MIN_PAPER_CM, MAX_PAPER_CM)) {
    return { key: "writer.pageSetupDialog.errRange", params: { min: MIN_PAPER_CM, max: MAX_PAPER_CM } };
  }
  return null;
}

export function validatePageSetupState(state: PageSetupDialogState): PageSetupValidationIssue | null {
  const numIssue = validateMarginsAndPaperNumbers(state);
  if (numIssue) return numIssue;
  if (!isFiniteInRange(state.charsPerLine, MIN_GRID_CHARS_PER_LINE, MAX_GRID_CHARS_PER_LINE)) {
    return { key: "writer.pageSetupDialog.errRange", params: { min: MIN_GRID_CHARS_PER_LINE, max: MAX_GRID_CHARS_PER_LINE } };
  }
  if (!isFiniteInRange(state.linesPerPage, MIN_GRID_LINES_PER_PAGE, MAX_GRID_LINES_PER_PAGE)) {
    return { key: "writer.pageSetupDialog.errRange", params: { min: MIN_GRID_LINES_PER_PAGE, max: MAX_GRID_LINES_PER_PAGE } };
  }
  const pageWTW = cmToTwips(state.paperWidthCm);
  const pageHTW = cmToTwips(state.paperHeightCm);
  const gutterLeftTw = state.gutterPosition === "left" ? cmToTwips(state.gutterCm) : 0;
  const gutterTopTw = state.gutterPosition === "top" ? cmToTwips(state.gutterCm) : 0;
  if (cmToTwips(state.marginLeftCm) + cmToTwips(state.marginRightCm) + gutterLeftTw >= pageWTW - MIN_BODY_SPAN_TW) {
    return { key: "writer.pageSetupDialog.errHorzMarginsTooLarge" };
  }
  if (cmToTwips(state.marginTopCm) + cmToTwips(state.marginBottomCm) + gutterTopTw >= pageHTW - MIN_BODY_SPAN_TW) {
    return { key: "writer.pageSetupDialog.errVertMarginsTooLarge" };
  }
  return null;
}
