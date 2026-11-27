import { isEnglishLocale, t } from "../i18n";

export interface FontSizeOptionItem {
  label: string;
  ptValue: number;
}

export interface FontSizeValidationResult {
  isValid: boolean;
  ptValue: number;
  errorMessage: string;
}

export const MIN_FONT_SIZE_PT = 1;
export const MAX_WRITER_FONT_SIZE_PT = 1638;
export const MAX_ET_FONT_SIZE_PT = 409;
export const MAX_WPP_FONT_SIZE_PT = 1000;
/** zh_CN/Normal.dotm 的 Normal 样式 w:sz=21 → 五号 10.5pt。 */
export const DEFAULT_FONT_SIZE_PT = 10.5;
export const PX_PER_PT = 96 / 72;

const HALF_PT_PRECISION_FACTOR = 2;
const STEP_EPSILON_PT = 0.1;
const LARGE_STEP_THRESHOLD_PT = 72;
const HUGE_STEP_THRESHOLD_PT = 200;
const LARGE_FONT_STEP_PT = 12;
const HUGE_FONT_STEP_PT = 24;

export const CHINESE_FONT_SIZE_LIST: FontSizeOptionItem[] = [
  { label: "初号", ptValue: 42 },
  { label: "小初", ptValue: 36 },
  { label: "一号", ptValue: 26 },
  { label: "小一", ptValue: 24 },
  { label: "二号", ptValue: 22 },
  { label: "小二", ptValue: 18 },
  { label: "三号", ptValue: 16 },
  { label: "小三", ptValue: 15 },
  { label: "四号", ptValue: 14 },
  { label: "小四", ptValue: 12 },
  { label: "五号", ptValue: 10.5 },
  { label: "小五", ptValue: 9 },
  { label: "六号", ptValue: 7.5 },
  { label: "小六", ptValue: 6.5 },
  { label: "七号", ptValue: 5.5 },
  { label: "八号", ptValue: 5 }
];

export const STANDARD_NUMERIC_PT_STEPS: number[] = [
  5, 5.5, 6.5, 7.5, 8, 9, 10, 10.5, 11, 12, 14, 16, 18, 20, 22, 24, 26, 28, 36, 48, 56, 72
];

export const FULL_WO_FONT_SIZE_OPTIONS: FontSizeOptionItem[] = [
  ...CHINESE_FONT_SIZE_LIST,
  ...STANDARD_NUMERIC_PT_STEPS.map((ptVal) => ({ label: String(ptVal), ptValue: ptVal }))
];

export function getLocalizedFontSizeOptions(): FontSizeOptionItem[] {
  if (isEnglishLocale()) {
    return STANDARD_NUMERIC_PT_STEPS.map((ptVal) => ({ label: String(ptVal), ptValue: ptVal }));
  }
  return FULL_WO_FONT_SIZE_OPTIONS;
}

export const WO_BUNDLED_TTF_FAMILIES: string[] = [
  "方正仿宋 (FangS-SC)",
  "方正书宋 (ShuS-SC)",
  "汉仪楷体 (HYKaiTiJ)",
  "汉仪旗黑 (HYQiHei-55J)",
  "汉仪中简黑 (HYZhongJianHeiJ)",
  "DejaVu Math TeX Gyre",
];

export const FULL_WO_FONT_FAMILIES: string[] = [
  ...WO_BUNDLED_TTF_FAMILIES,
  "思源黑体",
  "PingFang SC",
  "宋体",
  "仿宋",
  "楷体",
  "黑体",
  "微软雅黑",
  "华文细黑",
  "华文宋体",
  "华文仿宋",
  "华文楷体",
  "华文行楷",
  "Times New Roman",
  "Arial",
  "Calibri",
  "Cambria",
  "Georgia",
  "Helvetica Neue",
  "Menlo"
];

export function clampFontSizePt(ptValue: number, maxPt = MAX_WRITER_FONT_SIZE_PT): number {
  const rounded = Math.round(ptValue * HALF_PT_PRECISION_FACTOR) / HALF_PT_PRECISION_FACTOR;
  return Math.min(maxPt, Math.max(MIN_FONT_SIZE_PT, rounded));
}

export function validateAndParseFontSizeInput(
  rawInput: string,
  maxPt = MAX_WRITER_FONT_SIZE_PT
): FontSizeValidationResult {
  const trimmed = rawInput.trim();
  const rangeMsg = t("shell.combo.rangeError", { min: MIN_FONT_SIZE_PT, max: maxPt });
  if (!trimmed) {
    return { isValid: false, ptValue: DEFAULT_FONT_SIZE_PT, errorMessage: rangeMsg };
  }
  const zhMatch = CHINESE_FONT_SIZE_LIST.find(
    (item) => item.label === trimmed || trimmed.startsWith(`${item.label} `)
  );
  if (zhMatch) {
    return { isValid: true, ptValue: zhMatch.ptValue, errorMessage: "" };
  }
  const normalized = trimmed.toLowerCase().replace(/磅|pt$/g, "").trim();
  const isPxInput = normalized.endsWith("px");
  const numericRaw = Number.parseFloat(isPxInput ? normalized.slice(0, -2) : normalized);
  if (!Number.isFinite(numericRaw)) {
    return {
      isValid: false,
      ptValue: DEFAULT_FONT_SIZE_PT,
      errorMessage: t("shell.combo.notValidNumber", { rangeMsg })
    };
  }
  const ptCandidate = isPxInput ? numericRaw / PX_PER_PT : numericRaw;
  if (ptCandidate < MIN_FONT_SIZE_PT || ptCandidate > maxPt) {
    return { isValid: false, ptValue: clampFontSizePt(ptCandidate, maxPt), errorMessage: rangeMsg };
  }
  const rounded = Math.round(ptCandidate * HALF_PT_PRECISION_FACTOR) / HALF_PT_PRECISION_FACTOR;
  return { isValid: true, ptValue: rounded, errorMessage: "" };
}

export function parseFontSizeInputToPt(
  rawInput: string,
  maxPt = MAX_WRITER_FONT_SIZE_PT
): number | null {
  const result = validateAndParseFontSizeInput(rawInput, maxPt);
  return result.isValid ? result.ptValue : null;
}

export function convertPxToPt(pxValue: number): number {
  if (!Number.isFinite(pxValue) || pxValue <= 0) {
    return DEFAULT_FONT_SIZE_PT;
  }
  return Math.round((pxValue / PX_PER_PT) * HALF_PT_PRECISION_FACTOR) / HALF_PT_PRECISION_FACTOR;
}

export function formatFontSizePtDisplay(ptValue: number): string {
  const cleanPt = Math.round(ptValue * HALF_PT_PRECISION_FACTOR) / HALF_PT_PRECISION_FACTOR;
  return Number.isInteger(cleanPt) ? String(cleanPt) : cleanPt.toFixed(1);
}

export function computeSteppedFontSizePt(
  currentPt: number,
  isGrowing: boolean,
  maxPt = MAX_WRITER_FONT_SIZE_PT
): number {
  if (isGrowing) {
    const nextStd = STANDARD_NUMERIC_PT_STEPS.find((step) => step > currentPt + STEP_EPSILON_PT);
    if (nextStd !== undefined) {
      return Math.min(maxPt, nextStd);
    }
    const growDelta = currentPt >= HUGE_STEP_THRESHOLD_PT ? HUGE_FONT_STEP_PT : LARGE_FONT_STEP_PT;
    return clampFontSizePt(currentPt + growDelta, maxPt);
  }
  const reversed = [...STANDARD_NUMERIC_PT_STEPS].reverse();
  if (currentPt <= LARGE_STEP_THRESHOLD_PT) {
    const prevStd = reversed.find((step) => step < currentPt - STEP_EPSILON_PT);
    return prevStd !== undefined ? prevStd : Math.max(MIN_FONT_SIZE_PT, currentPt - MIN_FONT_SIZE_PT);
  }
  const shrinkDelta = currentPt > HUGE_STEP_THRESHOLD_PT ? HUGE_FONT_STEP_PT : LARGE_FONT_STEP_PT;
  return clampFontSizePt(currentPt - shrinkDelta, maxPt);
}
