import { describe, expect, it } from "vitest";
import {
  computeCharGridPitchTw,
  isCharGridSnapActive,
  snapGlyphAdvanceToCharGrid
} from "../TypoDocGrid";
import { NORMAL_ENV, para } from "./fixtures";
import { layoutTypoParagraph } from "../TypoParagraphLayouter";

describe("TypoDocGrid Lines and Chars Support", () => {
  it("computes character grid pitch twips from column width and char count", () => {
    // 8400 twips 宽度，28 个字/行 → 300 twips/字
    const pitchTw = computeCharGridPitchTw(8400, 28);
    expect(pitchTw).toBe(300);
  });

  it("snaps glyph advances correctly for east Asian and non-east Asian characters", () => {
    const pitchTw = 300;
    // 东亚汉字 240 twips 吸附到 1 个网格 (300 twips)
    expect(snapGlyphAdvanceToCharGrid(240, pitchTw, true)).toBe(300);
    // 西文字符 120 twips 吸附到半个网格 (150 twips)
    expect(snapGlyphAdvanceToCharGrid(120, pitchTw, false)).toBe(150);
  });

  it("applies char grid pitch during paragraph layout under linesAndChars docGrid", () => {
    const charGridEnv = {
      ...NORMAL_ENV,
      columnWidthTw: 8400,
      section: {
        ...NORMAL_ENV.section,
        docGrid: {
          type: "linesAndChars" as const,
          linePitchTw: 312,
          charSpace: 300
        }
      }
    };
    const testPara = para("一二三四五六七八九十", { snapToGrid: true });
    expect(isCharGridSnapActive({ ...testPara.props, snapToGrid: true }, charGridEnv.section)).toBe(true);

    const layout = layoutTypoParagraph(testPara, charGridEnv);
    expect(layout.lines.length).toBeGreaterThan(0);
    const firstLine = layout.lines[0];
    // 每个汉字按 300 twips 计步，10 个汉字排版占用 3000 twips
    expect(firstLine.naturalWidthTw).toBe(3000);
  });
});
