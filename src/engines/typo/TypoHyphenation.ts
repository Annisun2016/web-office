/**
 * 西文自动断字与软连字符排版引擎 (Typo Hyphenation Engine)
 * 遵循 ECMA-376 / ISO/IEC 29500 规则：支持软连字符 (\u00AD) 与基于音节/词缀的西文断字。
 */

import type { TypoTextMeasurer } from "./TypoFontMetrics";
import type { TypoAtom } from "./TypoModel";
import { classifyTypoChar } from "./TypoCharClass";

export const SOFT_HYPHEN = "\u00AD";
const MIN_PREFIX_LEN = 2;
const MIN_SUFFIX_LEN = 2;

const COMMON_PREFIXES = ["inter", "trans", "dis", "mis", "pre", "sub", "con", "pro", "un", "re"];
const COMMON_SUFFIXES = ["tion", "sion", "ment", "able", "ible", "ness", "less", "ting", "ling", "ing", "ful"];

function isVowel(char: string): boolean {
  return "aeiouyAEIOUY".includes(char);
}

function findSoftHyphenPoints(word: string): number[] {
  const points: number[] = [];
  let cleanedLen = 0;
  for (let index = 0; index < word.length; index += 1) {
    if (word[index] === SOFT_HYPHEN) {
      if (cleanedLen >= MIN_PREFIX_LEN) {
        points.push(cleanedLen);
      }
    } else {
      cleanedLen += 1;
    }
  }
  return points;
}

function matchAffixCut(word: string, lower: string, points: Set<number>): void {
  for (const prefix of COMMON_PREFIXES) {
    if (lower.startsWith(prefix) && word.length - prefix.length >= MIN_SUFFIX_LEN) {
      points.add(prefix.length);
    }
  }
  for (const suffix of COMMON_SUFFIXES) {
    if (lower.endsWith(suffix) && word.length - suffix.length >= MIN_PREFIX_LEN) {
      points.add(word.length - suffix.length);
    }
  }
}

function matchDoubleConsonants(word: string, points: Set<number>): void {
  for (let index = MIN_PREFIX_LEN; index <= word.length - MIN_SUFFIX_LEN; index += 1) {
    const prevChar = word[index - 1].toLowerCase();
    const curChar = word[index].toLowerCase();
    if (prevChar === curChar && !isVowel(curChar)) {
      points.add(index);
    } else if (!isVowel(prevChar) && isVowel(curChar) && index >= 3) {
      points.add(index - 1);
    }
  }
}

export function findHyphenationBreakPoints(rawWord: string): number[] {
  if (rawWord.includes(SOFT_HYPHEN)) {
    return findSoftHyphenPoints(rawWord);
  }
  const cleanWord = rawWord.replace(/[^a-zA-Z]/g, "");
  if (cleanWord.length < MIN_PREFIX_LEN + MIN_SUFFIX_LEN) return [];

  const points = new Set<number>();
  const lower = cleanWord.toLowerCase();
  matchAffixCut(cleanWord, lower, points);
  matchDoubleConsonants(cleanWord, points);

  return Array.from(points)
    .filter((point) => point >= MIN_PREFIX_LEN && cleanWord.length - point >= MIN_SUFFIX_LEN)
    .sort((pointA, pointB) => pointA - pointB);
}

function createHyphenSplitAtoms(
  atom: TypoAtom,
  prefixText: string,
  suffixText: string,
  measurer: TypoTextMeasurer
): [TypoAtom, TypoAtom] {
  const headText = `${prefixText}-`;
  const headAtom: TypoAtom = {
    ...atom,
    text: headText,
    lastKind: "latin",
    glueToNext: false,
    noLineEnd: false,
    advanceTw: measurer.measureAdvanceTw(headText, atom.face, atom.fontSizeTw)
  };

  const tailAtom: TypoAtom = {
    ...atom,
    text: suffixText,
    charOffset: atom.charOffset + prefixText.length,
    kind: classifyTypoChar(suffixText[0] ?? "a"),
    autoSpaceBeforeTw: 0,
    noLineStart: false,
    advanceTw: measurer.measureAdvanceTw(suffixText, atom.face, atom.fontSizeTw)
  };

  return [headAtom, tailAtom];
}

export function tryHyphenateAtom(
  atom: TypoAtom,
  availableTw: number,
  measurer: TypoTextMeasurer
): [TypoAtom, TypoAtom] | null {
  if (atom.kind !== "latin" && !atom.text.includes(SOFT_HYPHEN)) {
    return null;
  }
  const cleanWord = atom.text.replaceAll(SOFT_HYPHEN, "");
  const breakPoints = findHyphenationBreakPoints(atom.text);
  if (breakPoints.length === 0) return null;

  // 贪心自右向左寻找能容纳在 availableTw 内的最长前缀
  for (let pointIndex = breakPoints.length - 1; pointIndex >= 0; pointIndex -= 1) {
    const cutPos = breakPoints[pointIndex];
    const prefix = cleanWord.slice(0, cutPos);
    const suffix = cleanWord.slice(cutPos);
    const candidateHead = `${prefix}-`;
    const headWidthTw = measurer.measureAdvanceTw(candidateHead, atom.face, atom.fontSizeTw);
    if (headWidthTw <= availableTw) {
      return createHyphenSplitAtoms(atom, prefix, suffix, measurer);
    }
  }
  return null;
}
