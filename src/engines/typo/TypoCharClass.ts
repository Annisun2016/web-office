import type { TypoCharKind } from "./TypoModel";

/**
 * 字符分类：东亚 / 西文分段。
 * 东亚判定按 Unicode 区段；中文排版中 ‘’“”…—· 按简体中文惯例使用东亚字体、全角占位。
 */

interface CodeRange {
  lo: number;
  hi: number;
}

const IDEOGRAPH_RANGES: CodeRange[] = [
  { lo: 0x1100, hi: 0x11ff },
  { lo: 0x2e80, hi: 0x2fdf },
  { lo: 0x3040, hi: 0x30ff },
  { lo: 0x3100, hi: 0x31ff },
  { lo: 0x3200, hi: 0x33ff },
  { lo: 0x3400, hi: 0x4dbf },
  { lo: 0x4e00, hi: 0x9fff },
  { lo: 0xa960, hi: 0xa97f },
  { lo: 0xac00, hi: 0xd7af },
  { lo: 0xf900, hi: 0xfaff },
  { lo: 0xff10, hi: 0xff19 },
  { lo: 0xff21, hi: 0xff3a },
  { lo: 0xff41, hi: 0xff5a },
  { lo: 0x20000, hi: 0x3134f }
];

const FULLWIDTH_PUNCT_RANGES: CodeRange[] = [
  { lo: 0x3001, hi: 0x303f },
  { lo: 0xfe10, hi: 0xfe1f },
  { lo: 0xfe30, hi: 0xfe6f },
  { lo: 0xff01, hi: 0xff0f },
  { lo: 0xff1a, hi: 0xff20 },
  { lo: 0xff3b, hi: 0xff40 },
  { lo: 0xff5b, hi: 0xff65 },
  { lo: 0xffe0, hi: 0xffee }
];

/** 简体中文排版中按东亚全角处理的通用标点。 */
const CJK_CONVENTION_PUNCT = new Set(["\u2018", "\u2019", "\u201c", "\u201d", "\u2026", "\u2014", "\u2015", "\u00b7", "\u2236", "\u2016"]);

const LINE_BREAK_CHARS = new Set(["\n", "\u000b", "\u2028"]);
const NARROW_SPACE_CHARS = new Set([" ", "\u00a0", "\u2002", "\u2003", "\u2009"]);
export const IDEOGRAPHIC_SPACE = "\u3000";

function inRanges(cp: number, ranges: CodeRange[]): boolean {
  for (const r of ranges) {
    if (cp >= r.lo && cp <= r.hi) return true;
  }
  return false;
}

function isLatinLetter(cp: number): boolean {
  return (
    (cp >= 0x41 && cp <= 0x5a) ||
    (cp >= 0x61 && cp <= 0x7a) ||
    (cp >= 0xc0 && cp <= 0x24f && cp !== 0xd7 && cp !== 0xf7) ||
    (cp >= 0x370 && cp <= 0x52f)
  );
}

export function classifyTypoChar(ch: string): TypoCharKind {
  if (LINE_BREAK_CHARS.has(ch)) return "lineBreak";
  if (ch === "\t") return "tab";
  if (ch === IDEOGRAPHIC_SPACE) return "fullwidthPunct";
  if (NARROW_SPACE_CHARS.has(ch)) return "space";
  const cp = ch.codePointAt(0) ?? 0;
  if (cp >= 0x30 && cp <= 0x39) return "digit";
  if (isLatinLetter(cp)) return "latin";
  if (CJK_CONVENTION_PUNCT.has(ch) || inRanges(cp, FULLWIDTH_PUNCT_RANGES)) return "fullwidthPunct";
  if (inRanges(cp, IDEOGRAPH_RANGES)) return "ideograph";
  return "other";
}

export function isEastAsianKind(kind: TypoCharKind): boolean {
  return kind === "ideograph" || kind === "fullwidthPunct";
}

/** 西文“词内”字符：连续出现时组成一个不可断开的原子。 */
export function isNarrowWordKind(kind: TypoCharKind): boolean {
  return kind === "latin" || kind === "digit" || kind === "other";
}

/** UAX #14 HY/BA：西文词内允许在其后断行的连字符。 */
export function allowsBreakAfterInWord(ch: string): boolean {
  return ch === "-" || ch === "\u2010" || ch === "\u00ad";
}
