import { describe, expect, it } from "vitest";
import {
  measureCombineCharactersAdvance,
  splitCombineCharactersText
} from "../TypoCombineCharacters";
import { FIXED_MEASURER, NORMAL_ENV, para } from "./fixtures";
import { buildTypoAtoms } from "../TypoAtomizer";
import { exportWriterDocToDocxBytes, importDocxBytesToWriterDoc } from "../../DocxCodec";
import { decodeZipArchive } from "../../ZipArchiveCodec";

describe("TypoCombineCharacters Engine", () => {
  it("splits text into balanced top and bottom strings with optional brackets", () => {
    const split4 = splitCombineCharactersText("发文字号", "round");
    expect(split4.topText).toBe("发文");
    expect(split4.bottomText).toBe("字号");
    expect(split4.leftBracket).toBe("(");
    expect(split4.rightBracket).toBe(")");

    const split3 = splitCombineCharactersText("年月日", "square");
    expect(split3.topText).toBe("年月");
    expect(split3.bottomText).toBe("日");
    expect(split3.leftBracket).toBe("[");
    expect(split3.rightBracket).toBe("]");
  });

  it("measures advance width using half font size for stacked characters", () => {
    const face = { cssFamily: "SimSun", weight: 400, italic: false };
    const fontSizeTw = 240; // 12pt
    // 4个汉字：上下各 2 字。在 FIXED_MEASURER 中东亚字为 1em。
    // 半字号为 120tw，2 个汉字各 120tw = 240tw。
    const advanceWithoutBrackets = measureCombineCharactersAdvance("发文字号", face, fontSizeTw, FIXED_MEASURER, "none");
    expect(advanceWithoutBrackets).toBe(240);

    // 带括号 (round)：左括号和右括号按全字号度量 (西文半角 0.5em = 120tw * 2 = 240tw)
    const advanceWithBrackets = measureCombineCharactersAdvance("发文字号", face, fontSizeTw, FIXED_MEASURER, "round");
    expect(advanceWithBrackets).toBeGreaterThan(advanceWithoutBrackets);
  });

  it("treats combineCharacters run as a single indivisible atom during atomization", () => {
    const testPara = para([
      {
        text: "前置",
        props: {
          eastAsiaFont: "SimSun",
          asciiFont: "Calibri",
          fontSizeHalfPt: 24,
          bold: false,
          italic: false,
          color: "#000000"
        }
      },
      {
        text: "发文字号",
        props: {
          eastAsiaFont: "SimSun",
          asciiFont: "Calibri",
          fontSizeHalfPt: 24,
          bold: false,
          italic: false,
          color: "#000000",
          combineCharacters: { enabled: true, brackets: "round" }
        }
      },
      {
        text: "后置",
        props: {
          eastAsiaFont: "SimSun",
          asciiFont: "Calibri",
          fontSizeHalfPt: 24,
          bold: false,
          italic: false,
          color: "#000000"
        }
      }
    ]);

    const atoms = buildTypoAtoms(testPara, FIXED_MEASURER, {
      kinsoku: NORMAL_ENV.kinsokuRules,
      compressPunctuation: false
    });

    // "发文字号" 应作为单个原子，而不是 4 个独立原子
    const combineAtom = atoms.find((a) => a.text === "发文字号");
    expect(combineAtom).toBeDefined();
    expect(combineAtom?.isEastAsian).toBe(true);
  });

  it("roundtrips combine characters through DocxCodec OOXML eastAsianLayout", async () => {
    const srcHtml = '<p>公文编号：<span data-wo-combine="1" data-wo-combine-brackets="round">发文字号</span>续文</p>';
    const bytes = exportWriterDocToDocxBytes(srcHtml);

    const archive = await decodeZipArchive(bytes);
    const docXml = new TextDecoder().decode(archive.get("word/document.xml") ?? new Uint8Array());
    expect(docXml).toContain('<w:eastAsianLayout w:combine="true" w:combineBrackets="round"/>');

    const imported = await importDocxBytesToWriterDoc(bytes);
    expect(imported.html).toContain('data-wo-combine="1"');
    expect(imported.html).toContain('data-wo-combine-brackets="round"');
    expect(imported.html).toContain("发文字号");
  });
});
