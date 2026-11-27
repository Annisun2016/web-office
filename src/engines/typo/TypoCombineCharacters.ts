/**
 * 双行合一与字符合并排版引擎 (Typo Combine Characters Engine)
 * 对应 Word 中东亚排版特性 (w:eastAsianLayout w:combine="true")
 */

import type { TypoFontFace } from "./TypoModel";
import type { TypoTextMeasurer } from "./TypoFontMetrics";

export type CombineBracketType = "none" | "round" | "curly" | "square" | "angle";

export interface CombineCharactersSplit {
  topText: string;
  bottomText: string;
  leftBracket: string;
  rightBracket: string;
}

const BRACKET_PAIRS: Record<CombineBracketType, [string, string]> = {
  none: ["", ""],
  round: ["(", ")"],
  curly: ["{", "}"],
  square: ["[", "]"],
  angle: ["<", ">"]
};

export function splitCombineCharactersText(
  text: string,
  bracketType: CombineBracketType = "none"
): CombineCharactersSplit {
  const chars = Array.from(text);
  const mid = Math.ceil(chars.length / 2);
  const topText = chars.slice(0, mid).join("");
  const bottomText = chars.slice(mid).join("");
  const [leftBracket, rightBracket] = BRACKET_PAIRS[bracketType] ?? ["", ""];
  return { topText, bottomText, leftBracket, rightBracket };
}

export function measureCombineCharactersAdvance(
  text: string,
  face: TypoFontFace,
  fontSizeTw: number,
  measurer: TypoTextMeasurer,
  bracketType: CombineBracketType = "none"
): number {
  const { topText, bottomText, leftBracket, rightBracket } = splitCombineCharactersText(text, bracketType);
  const halfFontSizeTw = Math.round(fontSizeTw / 2);

  const topWidthTw = measurer.measureAdvanceTw(topText, face, halfFontSizeTw);
  const bottomWidthTw = measurer.measureAdvanceTw(bottomText, face, halfFontSizeTw);
  const innerContentWidthTw = Math.max(topWidthTw, bottomWidthTw);

  let bracketsWidthTw = 0;
  if (leftBracket) {
    bracketsWidthTw += measurer.measureAdvanceTw(leftBracket, face, fontSizeTw);
  }
  if (rightBracket) {
    bracketsWidthTw += measurer.measureAdvanceTw(rightBracket, face, fontSizeTw);
  }

  return innerContentWidthTw + bracketsWidthTw;
}
