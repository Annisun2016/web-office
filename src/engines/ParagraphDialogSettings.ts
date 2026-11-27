export type ParagraphAlignMode = "left" | "center" | "right" | "justify" | "distribute";
export type ParagraphSpecialIndent = "none" | "firstLine" | "hanging";
export type ParagraphSpaceUnit = "pt" | "line" | "auto";
export type ParagraphLineRule = "single" | "1.5" | "double" | "atLeast" | "exact" | "multiple";
export type ParagraphBaselineAlign = "auto" | "top" | "center" | "baseline" | "bottom";

export interface ParagraphDialogState {
  alignment: ParagraphAlignMode;
  outlineLevel: number;
  direction: "ltr" | "rtl";
  leftIndentCh: number;
  rightIndentCh: number;
  specialIndent: ParagraphSpecialIndent;
  specialByCh: number;
  isAutoAdjustRightIndent: boolean;
  spaceBeforeVal: number;
  spaceBeforeUnit: ParagraphSpaceUnit;
  spaceAfterVal: number;
  spaceAfterUnit: ParagraphSpaceUnit;
  lineRule: ParagraphLineRule;
  lineValue: number;
  isSnapToGrid: boolean;
  isWidowControl: boolean;
  isKeepWithNext: boolean;
  isKeepLinesTogether: boolean;
  isPageBreakBefore: boolean;
  isAsianControlFLChar: boolean;
  isWordWrapLatin: boolean;
  isHangingPunctuation: boolean;
  isHalfWidthPunctOnTop: boolean;
  isAutoSpaceAlpha: boolean;
  isAutoSpaceDigit: boolean;
  baselineAlignment: ParagraphBaselineAlign;
}

export interface ParagraphValidationIssue {
  key: string;
  params?: Record<string, string | number>;
}

export const PT_PER_CH = 10.5;
export const PX_PER_CH = 14;
export const LINE_PITCH_PT = 15.6;
export const MAX_INDENT_CH = 316.8;
export const MAX_SPACE_PT = 1584;
export const MIN_EXACT_LINE_PT = 0.7;
export const MIN_MULTIPLE_LINE = 0.06;
export const MAX_MULTIPLE_LINE = 132;
const PX_PER_PT = 96 / 72;

export function createDefaultParagraphState(): ParagraphDialogState {
  return {
    alignment: "justify",
    outlineLevel: 0,
    direction: "ltr",
    leftIndentCh: 0,
    rightIndentCh: 0,
    specialIndent: "none",
    specialByCh: 0,
    isAutoAdjustRightIndent: true,
    spaceBeforeVal: 0,
    spaceBeforeUnit: "pt",
    spaceAfterVal: 0,
    spaceAfterUnit: "pt",
    lineRule: "single",
    lineValue: 1,
    isSnapToGrid: true,
    isWidowControl: false,
    isKeepWithNext: false,
    isKeepLinesTogether: false,
    isPageBreakBefore: false,
    isAsianControlFLChar: true,
    isWordWrapLatin: false,
    isHangingPunctuation: true,
    isHalfWidthPunctOnTop: false,
    isAutoSpaceAlpha: true,
    isAutoSpaceDigit: true,
    baselineAlignment: "auto"
  };
}

function parseLengthToCh(rawCss: string): number {
  const val = rawCss.trim().toLowerCase();
  if (!val) return 0;
  const num = Number.parseFloat(val);
  if (!Number.isFinite(num)) return 0;
  if (val.endsWith("em") || val.endsWith("rem") || val.endsWith("ch")) return Number(num.toFixed(2));
  if (val.endsWith("pt")) return Number((num / PT_PER_CH).toFixed(2));
  return Number((num / PX_PER_CH).toFixed(2));
}

function parseLengthToPt(rawCss: string): number {
  const val = rawCss.trim().toLowerCase();
  if (!val) return 0;
  const num = Number.parseFloat(val);
  if (!Number.isFinite(num)) return 0;
  if (val.endsWith("pt")) return Number(num.toFixed(2));
  if (val.endsWith("em") || val.endsWith("ch")) return Number((num * PT_PER_CH).toFixed(2));
  return Number((num / PX_PER_PT).toFixed(2));
}

function readBlockAlignment(blockEl: HTMLElement): ParagraphAlignMode {
  const align = blockEl.style.textAlign.trim().toLowerCase();
  const alignLast = blockEl.style.getPropertyValue("text-align-last").trim().toLowerCase();
  if (align === "justify") return alignLast === "justify" ? "distribute" : "justify";
  if (align === "left") return "left";
  if (align === "center") return "center";
  if (align === "right" || align === "end") return "right";
  return "justify";
}

function readBlockOutlineLevel(blockEl: HTMLElement): number {
  const attr = Number.parseInt(blockEl.dataset.woOutlineLevel ?? "", 10);
  if (Number.isFinite(attr) && attr >= 1 && attr <= 9) return attr;
  const match = /^H([1-6])$/i.exec(blockEl.tagName);
  return match ? Number.parseInt(match[1], 10) : 0;
}

function readBlockLineSpacing(blockEl: HTMLElement): { lineRule: ParagraphLineRule; lineValue: number } {
  const raw = blockEl.style.lineHeight.trim().toLowerCase();
  if (!raw || raw === "1" || raw === "normal") return { lineRule: "single", lineValue: 1 };
  if (raw === "1.5") return { lineRule: "1.5", lineValue: 1.5 };
  if (raw === "2") return { lineRule: "double", lineValue: 2 };
  if (raw.endsWith("pt") || raw.endsWith("px")) {
    const ptVal = parseLengthToPt(raw);
    const rule = blockEl.dataset.woLineRule === "atLeast" ? "atLeast" : "exact";
    return { lineRule: rule, lineValue: Math.max(MIN_EXACT_LINE_PT, ptVal || 12) };
  }
  const ratio = Number.parseFloat(raw);
  if (Number.isFinite(ratio) && ratio > 0) return { lineRule: "multiple", lineValue: Number(ratio.toFixed(2)) };
  return { lineRule: "single", lineValue: 1 };
}

function readBlockSpacingValue(blockEl: HTMLElement, side: "before" | "after"): { val: number; unit: ParagraphSpaceUnit } {
  const autoFlag = side === "before" ? blockEl.dataset.woSpaceBeforeAuto : blockEl.dataset.woSpaceAfterAuto;
  if (autoFlag === "1") return { val: 0, unit: "auto" };
  const lineRaw = side === "before" ? blockEl.dataset.woSpaceBeforeLine : blockEl.dataset.woSpaceAfterLine;
  if (lineRaw && Number.isFinite(Number.parseFloat(lineRaw))) {
    return { val: Number(Number.parseFloat(lineRaw).toFixed(2)), unit: "line" };
  }
  const rawCss = side === "before" ? blockEl.style.marginTop : blockEl.style.marginBottom;
  return { val: Math.max(0, parseLengthToPt(rawCss)), unit: "pt" };
}

function readSpecialAndLeftIndent(blockEl: HTMLElement): {
  leftIndentCh: number;
  specialIndent: ParagraphSpecialIndent;
  specialByCh: number;
} {
  const rawIndentCh = parseLengthToCh(blockEl.style.textIndent);
  const specialIndent: ParagraphSpecialIndent = rawIndentCh > 0 ? "firstLine" : rawIndentCh < 0 ? "hanging" : "none";
  const rawMarginLeftCh = parseLengthToCh(blockEl.style.marginLeft);
  const leftIndentCh =
    specialIndent === "hanging" && blockEl.dataset.woHangingPadApplied !== "1"
      ? Number((rawMarginLeftCh - Math.abs(rawIndentCh)).toFixed(2))
      : rawMarginLeftCh;
  return { leftIndentCh, specialIndent, specialByCh: Math.abs(rawIndentCh) };
}

export function readParagraphDialogState(blockEl: HTMLElement): ParagraphDialogState {
  const defaults = createDefaultParagraphState();
  const indents = readSpecialAndLeftIndent(blockEl);
  const spacing = readBlockLineSpacing(blockEl);
  const before = readBlockSpacingValue(blockEl, "before");
  const after = readBlockSpacingValue(blockEl, "after");
  return {
    ...defaults,
    ...indents,
    alignment: readBlockAlignment(blockEl),
    outlineLevel: readBlockOutlineLevel(blockEl),
    direction: blockEl.style.direction === "rtl" ? "rtl" : "ltr",
    rightIndentCh: parseLengthToCh(blockEl.style.marginRight),
    isAutoAdjustRightIndent: blockEl.dataset.woAutoAdjustRightIndent !== "0",
    spaceBeforeVal: before.val,
    spaceBeforeUnit: before.unit,
    spaceAfterVal: after.val,
    spaceAfterUnit: after.unit,
    lineRule: spacing.lineRule,
    lineValue: spacing.lineValue,
    isSnapToGrid: blockEl.dataset.woSnapToGrid !== "0",
    isWidowControl: blockEl.dataset.woWidowControl === "1",
    isKeepWithNext: blockEl.dataset.woKeepNext === "1",
    isKeepLinesTogether: blockEl.dataset.woKeepLines === "1",
    isPageBreakBefore: blockEl.dataset.woPageBreakBefore === "1" || blockEl.style.pageBreakBefore === "always" || blockEl.style.breakBefore === "page",
    isAsianControlFLChar: blockEl.dataset.woKinsoku !== "0",
    isWordWrapLatin: blockEl.dataset.woWordWrapLatin === "1",
    isHangingPunctuation: blockEl.dataset.woOverflowPunct !== "0",
    isHalfWidthPunctOnTop: blockEl.dataset.woHalfWidthPunctTop === "1",
    isAutoSpaceAlpha: blockEl.dataset.woAutoSpaceDe !== "0",
    isAutoSpaceDigit: blockEl.dataset.woAutoSpaceDn !== "0",
    baselineAlignment: ((blockEl.dataset.woTextAlignment || blockEl.dataset.woBaselineAlign) as ParagraphBaselineAlign) || "auto"
  };
}

function isInRange(val: number, minVal: number, maxVal: number): boolean {
  return Number.isFinite(val) && val >= minVal && val <= maxVal;
}

export function validateParagraphDialogState(state: ParagraphDialogState): ParagraphValidationIssue | null {
  if (!isInRange(state.leftIndentCh, -MAX_INDENT_CH, MAX_INDENT_CH) || !isInRange(state.rightIndentCh, -MAX_INDENT_CH, MAX_INDENT_CH)) {
    return { key: "writer.paragraphDialog.errMeasureRange", params: { min: -MAX_INDENT_CH, max: MAX_INDENT_CH, unit: "ch" } };
  }
  if (!isInRange(state.specialByCh, 0, MAX_INDENT_CH)) {
    return { key: "writer.paragraphDialog.errMeasureRange", params: { min: 0, max: MAX_INDENT_CH, unit: "ch" } };
  }
  const spaceCheck = (val: number, unit: ParagraphSpaceUnit): boolean =>
    unit === "auto" ? isInRange(val, -10, 10) : unit === "line" ? isInRange(val, 0, MAX_INDENT_CH) : isInRange(val, 0, MAX_SPACE_PT);
  if (!spaceCheck(state.spaceBeforeVal, state.spaceBeforeUnit) || !spaceCheck(state.spaceAfterVal, state.spaceAfterUnit)) {
    return { key: "writer.paragraphDialog.errMeasureRange", params: { min: 0, max: MAX_SPACE_PT, unit: "pt" } };
  }
  if (state.lineRule === "atLeast" || state.lineRule === "exact") {
    if (!Number.isFinite(state.lineValue) || state.lineValue < MIN_EXACT_LINE_PT || state.lineValue > MAX_SPACE_PT) {
      return { key: "writer.paragraphDialog.errLineMinPt", params: { min: MIN_EXACT_LINE_PT, unit: "pt" } };
    }
  } else if (state.lineRule === "multiple") {
    if (!isInRange(state.lineValue, MIN_MULTIPLE_LINE, MAX_MULTIPLE_LINE)) {
      return { key: "writer.paragraphDialog.errMeasureRange", params: { min: MIN_MULTIPLE_LINE, max: MAX_MULTIPLE_LINE, unit: "" } };
    }
  }
  return null;
}

function applyBlockSpaceCss(blockEl: HTMLElement, side: "before" | "after", val: number, unit: ParagraphSpaceUnit): void {
  const marginProp = side === "before" ? "marginTop" : "marginBottom";
  const autoKey = side === "before" ? "woSpaceBeforeAuto" : "woSpaceAfterAuto";
  const lineKey = side === "before" ? "woSpaceBeforeLine" : "woSpaceAfterLine";
  delete blockEl.dataset[autoKey];
  delete blockEl.dataset[lineKey];
  if (unit === "auto") {
    blockEl.dataset[autoKey] = "1";
    blockEl.style[marginProp] = "6pt";
    return;
  }
  if (unit === "line") {
    blockEl.dataset[lineKey] = String(val);
    blockEl.style[marginProp] = `${Number((val * LINE_PITCH_PT).toFixed(2))}pt`;
    return;
  }
  blockEl.style[marginProp] = val > 0 ? `${val}pt` : "0pt";
}

function applyBlockFlagsAndLineRule(blockEl: HTMLElement, state: ParagraphDialogState): void {
  delete blockEl.dataset.woLineRule;
  if (state.lineRule === "single") blockEl.style.lineHeight = "1";
  else if (state.lineRule === "1.5") blockEl.style.lineHeight = "1.5";
  else if (state.lineRule === "double") blockEl.style.lineHeight = "2";
  else if (state.lineRule === "multiple") blockEl.style.lineHeight = String(state.lineValue);
  else {
    blockEl.style.lineHeight = `${state.lineValue}pt`;
    blockEl.dataset.woLineRule = state.lineRule;
  }
  blockEl.dataset.woSnapToGrid = state.isSnapToGrid ? "1" : "0";
  blockEl.dataset.woWidowControl = state.isWidowControl ? "1" : "0";
  blockEl.dataset.woKeepNext = state.isKeepWithNext ? "1" : "0";
  blockEl.dataset.woKeepLines = state.isKeepLinesTogether ? "1" : "0";
  blockEl.dataset.woPageBreakBefore = state.isPageBreakBefore ? "1" : "0";
  blockEl.style.pageBreakBefore = state.isPageBreakBefore ? "always" : "";
  blockEl.dataset.woKinsoku = state.isAsianControlFLChar ? "1" : "0";
  blockEl.dataset.woWordWrapLatin = state.isWordWrapLatin ? "1" : "0";
  blockEl.dataset.woOverflowPunct = state.isHangingPunctuation ? "1" : "0";
  blockEl.dataset.woHalfWidthPunctTop = state.isHalfWidthPunctOnTop ? "1" : "0";
  blockEl.dataset.woAutoSpaceDe = state.isAutoSpaceAlpha ? "1" : "0";
  blockEl.dataset.woAutoSpaceDn = state.isAutoSpaceDigit ? "1" : "0";
  blockEl.dataset.woAutoAdjustRightIndent = state.isAutoAdjustRightIndent ? "1" : "0";
  blockEl.dataset.woTextAlignment = state.baselineAlignment;
  blockEl.dataset.woBaselineAlign = state.baselineAlignment;
}

export function applyParagraphDialogStateToBlock(blockEl: HTMLElement, state: ParagraphDialogState): void {
  blockEl.style.textAlign = state.alignment === "distribute" ? "justify" : state.alignment;
  blockEl.style.setProperty("text-align-last", state.alignment === "distribute" ? "justify" : "auto");
  blockEl.style.direction = state.direction;
  if (blockEl.dataset.woHangingPadApplied === "1") {
    blockEl.style.paddingLeft = "";
    delete blockEl.dataset.woHangingPadApplied;
  }
  const hangExtraCh = state.specialIndent === "hanging" && state.specialByCh > 0 ? state.specialByCh : 0;
  const totalLeftCh = state.leftIndentCh + hangExtraCh;
  blockEl.style.marginLeft = totalLeftCh !== 0 ? `${Number((totalLeftCh * PT_PER_CH).toFixed(2))}pt` : "";
  blockEl.style.marginRight = state.rightIndentCh !== 0 ? `${Number((state.rightIndentCh * PT_PER_CH).toFixed(2))}pt` : "";
  if (state.specialIndent === "firstLine" && state.specialByCh > 0) {
    blockEl.style.textIndent = `${Number((state.specialByCh * PT_PER_CH).toFixed(2))}pt`;
  } else if (hangExtraCh > 0) {
    blockEl.style.textIndent = `-${Number((hangExtraCh * PT_PER_CH).toFixed(2))}pt`;
  } else {
    blockEl.style.textIndent = "";
  }
  applyBlockSpaceCss(blockEl, "before", state.spaceBeforeVal, state.spaceBeforeUnit);
  applyBlockSpaceCss(blockEl, "after", state.spaceAfterVal, state.spaceAfterUnit);
  applyBlockFlagsAndLineRule(blockEl, state);
  if (state.outlineLevel > 0) blockEl.dataset.woOutlineLevel = String(state.outlineLevel);
  else delete blockEl.dataset.woOutlineLevel;
}
