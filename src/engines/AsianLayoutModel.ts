/**
 * 中文版式纯模型与 HTML 构建器：
 * 带圈字符、拼音指南、合并字符、双行合一、调整宽度、字符缩放。
 */

export type EncloseShapeKind = "circle" | "square" | "triangle" | "rhombus";
export type EncloseSizeMode = "none" | "shrink" | "enlarge";
export type PhoneticAlignKind = "center" | "left" | "right" | "justify" | "distributeSpace";
export type TwoLinesBracketKind = "none" | "paren" | "square" | "angle" | "curly";
export type FitWidthUnit = "pt" | "cm" | "mm" | "ch";

export interface PhoneticCharEntry {
  base: string;
  ruby: string;
}

export const ENCLOSE_SHAPES: readonly EncloseShapeKind[] = ["circle", "square", "triangle", "rhombus"];
export const CHARACTER_SCALE_OPTIONS: readonly number[] = [200, 150, 100, 90, 80, 66, 50, 33];
export const COMBINE_CHAR_MAX_COUNT = 6;
export const ENCLOSE_MAX_CHAR_COUNT = 2;
export const PHONETIC_OFFSET_MAX_PT = 100;

export function escapeAsianHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function validateEncloseText(rawText: string): { isValid: boolean; chars: string } {
  const chars = Array.from(rawText.trim()).join("");
  const count = Array.from(chars).length;
  return { isValid: count >= 1 && count <= ENCLOSE_MAX_CHAR_COUNT, chars };
}

/** 生成带圈字符行内标记，使 DOM 编辑器与排版引擎共用 `data-wo-enclose-shape` 进行渲染。 */
export function buildEncloseCharHtml(
  text: string,
  shape: EncloseShapeKind,
  mode: EncloseSizeMode
): string {
  const safeText = escapeAsianHtml(text);
  if (mode === "none") return safeText;
  const radius = shape === "circle" ? "50%" : shape === "rhombus" ? "4px" : "2px";
  const fontScale = mode === "shrink" ? "0.78em" : "1em";
  const pad = mode === "enlarge" ? "2px 6px" : "0 3px";
  const clip = shape === "triangle" ? "border-bottom-width:2px;border-radius:0;" : "";
  return `<span class="wo-enclosed-char" data-wo-enclose-shape="${shape}" data-wo-enclose-mode="${mode}" style="display:inline-block;border:1.5px solid currentColor;border-radius:${radius};padding:${pad};font-size:${fontScale};line-height:1.15;text-align:center;vertical-align:middle;${clip}">${safeText}</span>`;
}

export function validatePhoneticOffsetPt(offsetPt: number): boolean {
  return Number.isFinite(offsetPt) && offsetPt >= 0 && offsetPt <= PHONETIC_OFFSET_MAX_PT;
}

function resolveRubyAlignCss(align: PhoneticAlignKind): string {
  if (align === "left") return "start";
  if (align === "right") return "end";
  if (align === "justify" || align === "distributeSpace") return "space-between";
  return "center";
}

/** 生成结构化 `<ruby>` 拼音注释节点，保留逐字或组合映射、字号、字体及偏移量。 */
export function buildPhoneticRubyHtml(
  entries: readonly PhoneticCharEntry[],
  align: PhoneticAlignKind,
  fontFamily: string,
  fontSizePt: number,
  offsetPt: number
): string {
  const cleanEntries = entries.filter((item) => item.base.length > 0);
  if (cleanEntries.length === 0) return "";
  const rubyAlignCss = resolveRubyAlignCss(align);
  const safeFont = escapeAsianHtml(fontFamily || "宋体");
  const hps = Math.max(4, Math.round(fontSizePt * 2));
  const raise = Math.max(8, Math.round((10.5 + offsetPt) * 2));
  const ooxmlAlign = align === "justify" ? "distributeSpace" : align;
  const rtStyle = `font-family:'${safeFont}',sans-serif;font-size:${fontSizePt}pt;line-height:1;padding-bottom:${offsetPt}pt;color:#1e293b;`;
  const inner = cleanEntries
    .map((item) => `${escapeAsianHtml(item.base)}<rt style="${rtStyle}">${escapeAsianHtml(item.ruby)}</rt>`)
    .join("");
  return `<ruby class="wo-ruby-phonetic" data-wo-ruby="1" data-wo-ruby-align="${ooxmlAlign}" data-wo-ruby-hps="${hps}" data-wo-ruby-raise="${raise}" style="ruby-align:${rubyAlignCss};display:inline-ruby;">${inner}</ruby>`;
}

export function validateCombineCharsText(rawText: string): { isValid: boolean; chars: string } {
  const chars = Array.from(rawText.trim()).join("");
  const len = Array.from(chars).length;
  return { isValid: len >= 1 && len <= COMBINE_CHAR_MAX_COUNT, chars };
}

/** 将不超过 6 字文本上下双排组合为合并字符块。 */
export function buildCombineCharsHtml(text: string, fontFamily: string, fontSizePt: number): string {
  const arr = Array.from(text.trim());
  const mid = Math.ceil(arr.length / 2);
  const topLine = escapeAsianHtml(arr.slice(0, mid).join(""));
  const bottomLine = escapeAsianHtml(arr.slice(mid).join(""));
  const safeFont = escapeAsianHtml(fontFamily || "宋体");
  const subSize = Math.max(5, Math.round(fontSizePt * 0.55 * 10) / 10);
  return `<span class="wo-combine-chars" data-wo-combine-chars="1" data-wo-combine="1" data-wo-combine-brackets="none" data-wo-combine-font="${safeFont}" data-wo-combine-size="${fontSizePt}" style="display:inline-flex;flex-direction:column;align-items:center;justify-content:center;line-height:1;vertical-align:middle;font-family:'${safeFont}',serif;font-size:${subSize}pt;margin:0 1px;"><span>${topLine}</span>${bottomLine ? `<span>${bottomLine}</span>` : ""}</span>`;
}

const BRACKET_PAIRS: Readonly<Record<TwoLinesBracketKind, readonly [string, string]>> = {
  none: ["", ""],
  paren: ["(", ")"],
  square: ["[", "]"],
  angle: ["<", ">"],
  curly: ["{", "}"]
};

export function mapUiBracketToCombineBracket(bracket: TwoLinesBracketKind | string | undefined): "none" | "round" | "square" | "angle" | "curly" {
  if (bracket === "paren" || bracket === "round") return "round";
  if (bracket === "square" || bracket === "angle" || bracket === "curly") return bracket;
  return "none";
}

/** 将选定文字拆为上下两行，并按需附加外侧括号。 */
export function buildTwoLinesHtml(text: string, bracket: TwoLinesBracketKind): string {
  const chars = Array.from(text.trim());
  const mid = Math.ceil(chars.length / 2);
  const topText = escapeAsianHtml(chars.slice(0, mid).join(""));
  const bottomText = escapeAsianHtml(chars.slice(mid).join(""));
  const [openChar, closeChar] = BRACKET_PAIRS[bracket];
  const ooxmlBracket = mapUiBracketToCombineBracket(bracket);
  const bracketHtml = openChar
    ? `<span style="font-size:1.4em;line-height:1;padding:0 1px;">${escapeAsianHtml(openChar)}</span>`
    : "";
  const closeHtml = closeChar
    ? `<span style="font-size:1.4em;line-height:1;padding:0 1px;">${escapeAsianHtml(closeChar)}</span>`
    : "";
  return `<span class="wo-two-lines" data-wo-two-lines="1" data-wo-combine="1" data-wo-bracket="${bracket}" data-wo-combine-brackets="${ooxmlBracket}" style="display:inline-flex;align-items:center;vertical-align:middle;margin:0 2px;">${bracketHtml}<span style="display:inline-flex;flex-direction:column;line-height:1.05;font-size:0.65em;text-align:center;"><span>${topText}</span>${bottomText ? `<span>${bottomText}</span>` : ""}</span>${closeHtml}</span>`;
}

export function parseAndValidateFitWidthPt(
  rawValue: string,
  unit: FitWidthUnit
): { isValid: boolean; widthPt: number } {
  const num = Number.parseFloat(rawValue.trim());
  if (!Number.isFinite(num) || num <= 0) return { isValid: false, widthPt: 0 };
  const factorByUnit: Readonly<Record<FitWidthUnit, number>> = { pt: 1, cm: 28.3465, mm: 2.83465, ch: 10.5 };
  const widthPt = Math.round(num * factorByUnit[unit] * 10) / 10;
  return { isValid: widthPt >= 4 && widthPt <= 1584, widthPt };
}
