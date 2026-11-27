import { describe, expect, it } from "vitest";
import {
  findHyphenationBreakPoints,
  SOFT_HYPHEN,
  tryHyphenateAtom
} from "../TypoHyphenation";
import { FIXED_MEASURER, NORMAL_ENV, para } from "./fixtures";
import type { TypoAtom } from "../TypoModel";
import { layoutTypoParagraph } from "../TypoParagraphLayouter";

function createLatinAtom(text: string): TypoAtom {
  return {
    text,
    runIndex: 0,
    charOffset: 0,
    kind: "latin",
    lastKind: "latin",
    isEastAsian: false,
    fontSizeTw: 220,
    face: { cssFamily: "Calibri", weight: 400, italic: false },
    advanceTw: FIXED_MEASURER.measureAdvanceTw(text, { cssFamily: "Calibri", weight: 400, italic: false }, 220),
    compressLeadTw: 0,
    compressTrailTw: 0,
    autoSpaceBeforeTw: 0,
    glueToNext: false,
    noLineStart: false,
    noLineEnd: false,
    hangable: false
  };
}

describe("TypoHyphenation Engine", () => {
  it("identifies soft hyphen positions as primary break points", () => {
    const wordWithSoftHyphen = `super${SOFT_HYPHEN}cali${SOFT_HYPHEN}fragilistic`;
    const points = findHyphenationBreakPoints(wordWithSoftHyphen);
    expect(points).toContain(5); // "super"
    expect(points).toContain(9); // "supercali"
  });

  it("extracts valid syllable and affix cut points for english words", () => {
    const pointsInter = findHyphenationBreakPoints("international");
    expect(pointsInter).toContain(5); // "inter-"

    const pointsLetter = findHyphenationBreakPoints("letter");
    expect(pointsLetter).toContain(3); // "let-ter" 双辅音切分

    const shortWordPoints = findHyphenationBreakPoints("cat");
    expect(shortWordPoints).toHaveLength(0); // 长度不足 4 不断字
  });

  it("splits atom into prefix with hyphen and suffix when available space fits", () => {
    const atom = createLatinAtom("international");
    // "inter-" 为 6 个字符 (6 * 0.5 * 220 = 660tw)
    const availableTw = 700;
    const split = tryHyphenateAtom(atom, availableTw, FIXED_MEASURER);

    expect(split).not.toBeNull();
    if (split) {
      expect(split[0].text).toBe("inter-");
      expect(split[1].text).toBe("national");
      expect(split[0].advanceTw).toBeLessThanOrEqual(availableTw);
    }
  });

  it("integrates with paragraph layout: autoHyphenation breaks word across lines", () => {
    // 构造版面宽度只够容纳部分西文字符的段落
    const text = "Prefix word international longtext";
    const paraWithHyphen = para(text, { autoHyphenation: true });
    const paraWithoutHyphen = para(text, { autoHyphenation: false });

    // 版心宽度设定为只能容纳 "Prefix word inter-"，容不下整个 "international"
    const narrowEnv = {
      ...NORMAL_ENV,
      columnWidthTw: 2000
    };

    const layoutHyphen = layoutTypoParagraph(paraWithHyphen, narrowEnv);
    const layoutNoHyphen = layoutTypoParagraph(paraWithoutHyphen, narrowEnv);

    // 开启断字时，第一行末尾包含带有 "-" 的连字符断词
    const firstLineTextHyphen = layoutHyphen.lines[0]?.glyphs.map((g) => g.text).join("") ?? "";
    const firstLineTextNoHyphen = layoutNoHyphen.lines[0]?.glyphs.map((g) => g.text).join("") ?? "";

    expect(firstLineTextHyphen.includes("-")).toBe(true);
    expect(firstLineTextNoHyphen.includes("-")).toBe(false);
  });
});
