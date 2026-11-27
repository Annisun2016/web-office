/**
 * 「字体」对话框的数据模型：从计算样式读取字符格式、把对话框状态转换为行内 CSS。
 * 控件对象名与界面原文依据见 docs/writer-provenance.json 的 Font 条目。
 */

export type FontUnderlineKind = "none" | "wordsOnly" | "single" | "double" | "thick" | "dotted" | "dash" | "wave";
export type FontEmphasisKind = "none" | "dot";
export type FontSpacingKind = "standard" | "expanded" | "condensed";
export type FontPositionKind = "standard" | "raised" | "lowered";

export interface FontEffectFlags {
  isStrike: boolean;
  isDoubleStrike: boolean;
  isSuperscript: boolean;
  isSubscript: boolean;
  isSmallCaps: boolean;
  isAllCaps: boolean;
  isShadow: boolean;
  isOutline: boolean;
  isEmboss: boolean;
  isEngrave: boolean;
}

export type FontEffectKey = keyof FontEffectFlags;

export interface FontDialogState {
  asianFont: string;
  /** 西文字体；USE_ASIAN_FONT 表示「(使用中文字体)」。 */
  latinFont: string;
  isBold: boolean;
  isItalic: boolean;
  sizePt: number;
  /** 空串表示「自动」。 */
  fontColor: string;
  underline: FontUnderlineKind;
  /** 空串表示「自动」（与文字颜色相同）。 */
  underlineColor: string;
  emphasis: FontEmphasisKind;
  effects: FontEffectFlags;
  spacing: FontSpacingKind;
  spacingPt: number;
  position: FontPositionKind;
  positionPt: number;
  hasKerning: boolean;
  kerningMinPt: number;
  /** 字符缩放比例（百分比，默认 100）。 */
  scalePercent?: number;
}

/** 计算样式中本模型需要的字段（便于在 Node 单元测试中构造）。 */
export interface FontComputedSnapshot {
  fontFamily: string;
  fontWeight: string;
  fontStyle: string;
  fontSizePx: number;
  color: string;
  textDecorationLine: string;
  textDecorationStyle: string;
  textDecorationColor: string;
  textDecorationThickness: string;
  textEmphasisStyle: string;
  verticalAlign: string;
  fontVariantCaps: string;
  textTransform: string;
  textShadow: string;
  textStroke: string;
  letterSpacing: string;
  fontKerning: string;
  transform?: string;
}

export const USE_ASIAN_FONT = "__use_asian__";
export const DEFAULT_ASIAN_FONT = "宋体";
export const DEFAULT_LATIN_FONT = "Times New Roman";
export const FONT_DIALOG_MIN_MEASURE_PT = 0;
export const FONT_DIALOG_MAX_MEASURE_PT = 1584;
export const DEFAULT_KERNING_MIN_PT = 1;
/** 上标 / 下标按通行规则缩小为原字号的三分之二。 */
export const SCRIPT_SIZE_RATIO = 2 / 3;
const PX_PER_PT = 96 / 72;
const AUTO_COLOR = "rgb(0, 0, 0)";
const GENERIC_FAMILIES = new Set(["serif", "sans-serif", "monospace", "cursive", "fantasy", "system-ui", "-apple-system"]);
const CJK_REGEX = /[\u3400-\u9fff\uf900-\ufaff]/;
const ASIAN_FONT_NAMES = new Set(["PingFang SC", "SimSun", "SimHei", "Microsoft YaHei"]);

export const UNDERLINE_KINDS: readonly FontUnderlineKind[] = ["none", "wordsOnly", "single", "double", "thick", "dotted", "dash", "wave"];
export const EMPHASIS_KINDS: readonly FontEmphasisKind[] = ["none", "dot"];
export const SPACING_KINDS: readonly FontSpacingKind[] = ["standard", "expanded", "condensed"];
export const POSITION_KINDS: readonly FontPositionKind[] = ["standard", "raised", "lowered"];
export const EFFECT_KEYS: readonly FontEffectKey[] = [
  "isAllCaps", "isStrike", "isShadow", "isSmallCaps", "isDoubleStrike",
  "isOutline", "isSuperscript", "isEmboss", "isSubscript", "isEngrave"
];

/** 互斥的效果：勾选一项时取消另一组（删除线 / 双删除线、上标 / 下标、大写字母、阳文 / 阴文与阴影 / 边框）。 */
const EXCLUSIVE_EFFECTS: Readonly<Record<FontEffectKey, readonly FontEffectKey[]>> = {
  isStrike: ["isDoubleStrike"],
  isDoubleStrike: ["isStrike"],
  isSuperscript: ["isSubscript"],
  isSubscript: ["isSuperscript"],
  isSmallCaps: ["isAllCaps"],
  isAllCaps: ["isSmallCaps"],
  isShadow: ["isEmboss", "isEngrave"],
  isOutline: ["isEmboss", "isEngrave"],
  isEmboss: ["isEngrave", "isShadow", "isOutline"],
  isEngrave: ["isEmboss", "isShadow", "isOutline"]
};

/** 本模型写入的全部 CSS 属性：应用前先从所选文字中去掉，避免与旧格式叠加。 */
export const FONT_DIALOG_MANAGED_PROPS: readonly string[] = [
  "font-family", "font-weight", "font-style", "font-size", "color",
  "text-decoration", "text-decoration-line", "text-decoration-style", "text-decoration-color", "text-decoration-thickness",
  "text-emphasis", "text-emphasis-style", "text-emphasis-position", "vertical-align", "font-variant-caps", "text-transform",
  "text-shadow", "-webkit-text-stroke", "-webkit-text-fill-color", "letter-spacing", "font-kerning", "transform"
];

export function isAsianFontName(fontName: string): boolean {
  return CJK_REGEX.test(fontName) || ASIAN_FONT_NAMES.has(fontName);
}

export function splitFontFamilies(names: readonly string[]): { asian: string[]; latin: string[] } {
  return { asian: names.filter(isAsianFontName), latin: names.filter((name) => !isAsianFontName(name)) };
}

export function toggleFontEffect(flags: FontEffectFlags, key: FontEffectKey, isChecked: boolean): FontEffectFlags {
  const next: FontEffectFlags = { ...flags, [key]: isChecked };
  if (isChecked) for (const other of EXCLUSIVE_EFFECTS[key]) next[other] = false;
  return next;
}

function parseFamilyList(fontFamily: string): string[] {
  return fontFamily
    .split(",")
    .map((part) => part.trim().replace(/^["']|["']$/g, ""))
    .filter((part) => part.length > 0 && !GENERIC_FAMILIES.has(part));
}

function readFonts(fontFamily: string): Pick<FontDialogState, "asianFont" | "latinFont"> {
  const families = parseFamilyList(fontFamily);
  const firstName = families[0] ?? "";
  if (!firstName) return { asianFont: DEFAULT_ASIAN_FONT, latinFont: USE_ASIAN_FONT };
  if (isAsianFontName(firstName)) return { asianFont: firstName, latinFont: USE_ASIAN_FONT };
  const asianName = families.slice(1).find(isAsianFontName) ?? DEFAULT_ASIAN_FONT;
  return { asianFont: asianName, latinFont: firstName };
}

function readUnderline(snapshot: FontComputedSnapshot): FontUnderlineKind {
  if (!snapshot.textDecorationLine.includes("underline")) return "none";
  const thicknessPx = Number.parseFloat(snapshot.textDecorationThickness);
  if (Number.isFinite(thicknessPx) && thicknessPx >= 2) return "thick";
  const byStyle: Readonly<Record<string, FontUnderlineKind>> = { double: "double", dotted: "dotted", dashed: "dash", wavy: "wave" };
  return byStyle[snapshot.textDecorationStyle] ?? "single";
}

function readStrikes(snapshot: FontComputedSnapshot): Pick<FontEffectFlags, "isStrike" | "isDoubleStrike"> {
  const hasStrike = snapshot.textDecorationLine.includes("line-through");
  const isDouble = hasStrike && snapshot.textDecorationStyle === "double" && !snapshot.textDecorationLine.includes("underline");
  return { isStrike: hasStrike && !isDouble, isDoubleStrike: isDouble };
}

function readEffects(snapshot: FontComputedSnapshot): FontEffectFlags {
  const shadow = snapshot.textShadow === "none" ? "" : snapshot.textShadow;
  const isEmboss = shadow.includes("255, 255, 255") && shadow.startsWith("rgba(255");
  const isEngrave = shadow.includes("255, 255, 255") && !isEmboss;
  return {
    ...readStrikes(snapshot),
    isSuperscript: snapshot.verticalAlign === "super",
    isSubscript: snapshot.verticalAlign === "sub",
    isSmallCaps: snapshot.fontVariantCaps === "small-caps",
    isAllCaps: snapshot.textTransform === "uppercase",
    isShadow: shadow.length > 0 && !isEmboss && !isEngrave,
    isOutline: snapshot.textStroke.length > 0 && !snapshot.textStroke.startsWith("0px"),
    isEmboss,
    isEngrave
  };
}

function readSignedPt(rawCss: string): number {
  const valuePx = Number.parseFloat(rawCss);
  return Number.isFinite(valuePx) ? Math.round((valuePx / PX_PER_PT) * 10) / 10 : 0;
}

function readSpacingAndPosition(snapshot: FontComputedSnapshot): Pick<FontDialogState, "spacing" | "spacingPt" | "position" | "positionPt"> {
  const spacingPt = snapshot.letterSpacing === "normal" ? 0 : readSignedPt(snapshot.letterSpacing);
  const isNumericAlign = /^-?\d/.test(snapshot.verticalAlign);
  const positionPt = isNumericAlign ? readSignedPt(snapshot.verticalAlign) : 0;
  return {
    spacing: spacingPt > 0 ? "expanded" : spacingPt < 0 ? "condensed" : "standard",
    spacingPt: Math.abs(spacingPt),
    position: positionPt > 0 ? "raised" : positionPt < 0 ? "lowered" : "standard",
    positionPt: Math.abs(positionPt)
  };
}

export function readFontDialogState(snapshot: FontComputedSnapshot): FontDialogState {
  const effects = readEffects(snapshot);
  const isScript = effects.isSuperscript || effects.isSubscript;
  const sizePt = Math.round((snapshot.fontSizePx / PX_PER_PT / (isScript ? SCRIPT_SIZE_RATIO : 1)) * 2) / 2;
  const weight = Number.parseInt(snapshot.fontWeight, 10);
  const decorationColor = snapshot.textDecorationColor;
  return {
    ...readFonts(snapshot.fontFamily),
    isBold: snapshot.fontWeight === "bold" || (!Number.isNaN(weight) && weight >= 600),
    isItalic: snapshot.fontStyle === "italic",
    sizePt: sizePt > 0 ? sizePt : 10.5,
    fontColor: snapshot.color === AUTO_COLOR ? "" : snapshot.color,
    underline: readUnderline(snapshot),
    underlineColor: decorationColor && decorationColor !== snapshot.color ? decorationColor : "",
    emphasis: snapshot.textEmphasisStyle && snapshot.textEmphasisStyle !== "none" ? "dot" : "none",
    effects,
    ...readSpacingAndPosition(snapshot),
    hasKerning: snapshot.fontKerning === "normal",
    kerningMinPt: DEFAULT_KERNING_MIN_PT,
    scalePercent: readScalePercent(snapshot.transform)
  };
}

function readScalePercent(rawTransform?: string): number {
  if (!rawTransform || rawTransform === "none") return 100;
  const match = rawTransform.match(/scaleX\(\s*([\d.]+)\s*\)/i);
  if (!match) return 100;
  const parsed = Math.round(Number.parseFloat(match[1]) * 100);
  return Number.isFinite(parsed) && parsed >= 33 && parsed <= 200 ? parsed : 100;
}

function quoteFamily(name: string): string {
  return `"${name.replace(/"/g, "")}"`;
}

function buildDecorationCss(state: FontDialogState): Record<string, string> {
  const lines: string[] = [];
  if (state.underline !== "none") lines.push("underline");
  if (state.effects.isStrike || state.effects.isDoubleStrike) lines.push("line-through");
  if (lines.length === 0) return { "text-decoration-line": "none" };
  const styleByKind: Readonly<Record<FontUnderlineKind, string>> = {
    none: "solid", wordsOnly: "solid", single: "solid", double: "double", thick: "solid", dotted: "dotted", dash: "dashed", wave: "wavy"
  };
  const isOnlyDoubleStrike = state.underline === "none" && state.effects.isDoubleStrike;
  const css: Record<string, string> = {
    "text-decoration-line": lines.join(" "),
    "text-decoration-style": isOnlyDoubleStrike ? "double" : styleByKind[state.underline]
  };
  if (state.underline === "thick") css["text-decoration-thickness"] = "2px";
  if (state.underlineColor && state.underline !== "none") css["text-decoration-color"] = state.underlineColor;
  return css;
}

function buildEffectCss(state: FontDialogState): Record<string, string> {
  const { effects } = state;
  const css: Record<string, string> = {};
  if (effects.isSmallCaps) css["font-variant-caps"] = "small-caps";
  if (effects.isAllCaps) css["text-transform"] = "uppercase";
  if (effects.isShadow) css["text-shadow"] = "1px 1px 1px rgba(0, 0, 0, 0.45)";
  if (effects.isEmboss) css["text-shadow"] = "rgba(255, 255, 255, 0.9) -1px -1px 0px, rgba(0, 0, 0, 0.35) 1px 1px 0px";
  if (effects.isEngrave) css["text-shadow"] = "rgba(0, 0, 0, 0.35) -1px -1px 0px, rgba(255, 255, 255, 0.9) 1px 1px 0px";
  if (effects.isOutline) {
    css["-webkit-text-stroke"] = `0.6px ${state.fontColor || AUTO_COLOR}`;
    css["-webkit-text-fill-color"] = "#ffffff";
  }
  if (state.emphasis === "dot") {
    css["text-emphasis-style"] = "filled dot";
    css["-webkit-text-emphasis-style"] = "filled dot";
    css["text-emphasis-position"] = "under right";
  }
  return css;
}

function buildMetricsCss(state: FontDialogState): Record<string, string> {
  const isScript = state.effects.isSuperscript || state.effects.isSubscript;
  const sizePt = isScript ? Math.round(state.sizePt * SCRIPT_SIZE_RATIO * 2) / 2 : state.sizePt;
  const css: Record<string, string> = { "font-size": `${sizePt}pt` };
  if (state.effects.isSuperscript) css["vertical-align"] = "super";
  else if (state.effects.isSubscript) css["vertical-align"] = "sub";
  else if (state.position !== "standard" && state.positionPt > 0) {
    css["vertical-align"] = `${state.position === "raised" ? "" : "-"}${state.positionPt}pt`;
  }
  if (state.spacing !== "standard" && state.spacingPt > 0) {
    css["letter-spacing"] = `${state.spacing === "expanded" ? "" : "-"}${state.spacingPt}pt`;
  }
  const scalePct = state.scalePercent ?? 100;
  if (scalePct !== 100) {
    css.display = "inline-block";
    css.transform = `scaleX(${(scalePct / 100).toFixed(2)})`;
  }
  css["font-kerning"] = state.hasKerning && state.sizePt >= state.kerningMinPt ? "normal" : "none";
  return css;
}

/** 把对话框状态转换为行内 CSS（只含要设置的属性；「自动」颜色不写，由 FONT_DIALOG_MANAGED_PROPS 去掉旧值）。 */
export function buildFontCssMap(state: FontDialogState): Record<string, string> {
  const familyList = state.latinFont === USE_ASIAN_FONT
    ? `${quoteFamily(state.asianFont)}, sans-serif`
    : `${quoteFamily(state.latinFont)}, ${quoteFamily(state.asianFont)}, sans-serif`;
  const css: Record<string, string> = {
    "font-family": familyList,
    "font-weight": state.isBold ? "700" : "400",
    "font-style": state.isItalic ? "italic" : "normal",
    ...buildMetricsCss(state),
    ...buildDecorationCss(state),
    ...buildEffectCss(state)
  };
  if (state.fontColor) css.color = state.fontColor;
  return css;
}

export function isMeasureInRange(valuePt: number): boolean {
  return Number.isFinite(valuePt) && valuePt >= FONT_DIALOG_MIN_MEASURE_PT && valuePt <= FONT_DIALOG_MAX_MEASURE_PT;
}
