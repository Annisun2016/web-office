import { describe, expect, it } from "vitest";
import { NORMAL_DOTM_SECTION, NORMAL_RUN_PROPS, getBodyWidthTw, getGridLinesPerPage } from "../TypoNormalDotmBaseline";
import { layoutTypoParagraph } from "../TypoParagraphLayouter";
import type { TypoLineLayout, TypoParagraph } from "../TypoModel";
import { FULL_LINE_HAN, NORMAL_ENV, para, run } from "./fixtures";

const layout = (p: TypoParagraph) => layoutTypoParagraph(p, NORMAL_ENV);
const firstLine = (p: TypoParagraph): TypoLineLayout => layout(p).lines[0];
const lineTexts = (p: TypoParagraph): string[] => layout(p).lines.map((l) => l.glyphs.map((g) => g.text).join(""));
const gapAfter = (line: TypoLineLayout, i: number): number => line.glyphs[i + 1].xTw - (line.glyphs[i].xTw + line.glyphs[i].widthTw);

describe("Normal.dotm 版心与文档网格", () => {
  it("版心宽 8306tw，每页 44 个网格行", () => {
    expect(getBodyWidthTw(NORMAL_DOTM_SECTION)).toBe(8306);
    expect(getGridLinesPerPage(NORMAL_DOTM_SECTION)).toBe(44);
  });

  it("五号字每行 39 字", () => {
    expect(lineTexts(para("汉".repeat(80)))[0]).toHaveLength(39);
  });

  it("首行缩进 2 字符 (420tw) 后首行 37 字", () => {
    expect(lineTexts(para("汉".repeat(80), { indFirstLineTw: 420 }))[0]).toHaveLength(37);
  });
});

describe("行高与网格吸附 (TypoDocGrid)", () => {
  it("五号单倍行高 = 1 个网格 (312tw)", () => {
    expect(firstLine(para("汉字")).heightTw).toBe(312);
  });

  it("二号 22pt 占 2 个网格 (624tw)", () => {
    expect(firstLine(para([run("标题", { fontSizeHalfPt: 44 })])).heightTw).toBe(624);
  });

  it("小四 12pt × 1.3 = 15.6pt，恰好 1 个网格", () => {
    expect(firstLine(para([run("汉", { fontSizeHalfPt: 24 })])).heightTw).toBe(312);
  });

  it("1.5 倍行距 = 468tw (23.4pt)", () => {
    expect(firstLine(para("汉", { lineValue: 360 })).heightTw).toBe(468);
  });

  it("固定值 20pt = 400tw", () => {
    expect(firstLine(para("汉", { lineRule: "exact", lineValue: 400 })).heightTw).toBe(400);
  });

  it("关闭网格时五号单倍 = 10.5pt × 1.3 = 273tw", () => {
    expect(firstLine(para("汉", { snapToGrid: false })).heightTw).toBe(273);
  });

  it("空段落仍占 1 个网格", () => {
    const empty = layout(para(""));
    expect(empty.lines).toHaveLength(1);
    expect(empty.lines[0].heightTw).toBe(312);
  });
});

describe("行尾标点悬挂 (overflowPunct)", () => {
  it("溢出的句号悬挂在行尾，首行 40 个字形", () => {
    const line = firstLine(para(`${FULL_LINE_HAN}。后续`));
    expect(line.glyphs).toHaveLength(40);
    expect(line.hasHangingPunct).toBe(true);
  });

  it("关闭 overflowPunct 后句号连同前一字推到下一行", () => {
    expect(lineTexts(para(`${FULL_LINE_HAN}。后续`, { overflowPunct: false }))[0]).toHaveLength(38);
  });
});

describe("避头尾 (kinsoku)", () => {
  it("」不得在行首：连同前一字推到下一行", () => {
    expect(lineTexts(para(`${FULL_LINE_HAN}」后续`)).map((t) => t.slice(0, 2))).toEqual(["汉汉", "汉」"]);
  });

  it("「不得在行尾：推到下一行行首", () => {
    const lines = lineTexts(para(`${"汉".repeat(38)}「引」`));
    expect(lines.map((t) => `${t.slice(-1)}|${t.slice(0, 1)}`)).toEqual(["汉|汉", "」|「"]);
  });

  it("关闭 kinsoku 后 」 可以出现在行首", () => {
    expect(lineTexts(para(`${FULL_LINE_HAN}」后续`, { kinsoku: false }))[1].slice(0, 1)).toBe("」");
  });
});

describe("标点挤压 (compressPunctuation)", () => {
  it("。」相邻：句号挤掉后半 105tw", () => {
    const glyphs = firstLine(para("说。」好")).glyphs;
    expect(glyphs[1].widthTw).toBe(105);
    expect(glyphs[2].xTw - glyphs[1].xTw).toBe(105);
  });

  it("（「相邻：「 挤掉前半，绘制偏移 −105tw", () => {
    const glyphs = firstLine(para("（「好")).glyphs;
    expect(glyphs[1].drawOffsetTw).toBe(-105);
    expect(glyphs[1].widthTw).toBe(105);
  });
});

describe("中西文自动间距 (autoSpaceDE / autoSpaceDN)", () => {
  const line = firstLine(para("中ABC文2026年", { jc: "left" }));

  it("汉字 → 西文插入 1/4 字宽 52.5tw", () => expect(gapAfter(line, 0)).toBe(52.5));
  it("西文 → 汉字插入 52.5tw", () => expect(gapAfter(line, 1)).toBe(52.5));
  it("汉字 → 数字插入 52.5tw", () => expect(gapAfter(line, 2)).toBe(52.5));
});

describe("对齐 (jc)", () => {
  it("两端对齐：首行末字右边缘贴齐版心右边界", () => {
    const line = firstLine(para(`${FULL_LINE_HAN}」后续`));
    const last = line.glyphs[line.glyphs.length - 1];
    expect(last.xTw + last.widthTw).toBeCloseTo(8306, 3);
  });

  it("段落末行不扩展", () => {
    const last = layout(para(`${FULL_LINE_HAN}」后续`)).lines[1];
    expect(last.glyphs[1].xTw - last.glyphs[0].xTw).toBe(210);
  });

  it("doNotExpandShiftReturn：手动换行结束的行不扩展", () => {
    const line = firstLine(para("短行\n下一行"));
    expect(line.glyphs[1].xTw - line.glyphs[0].xTw).toBe(210);
  });

  it("居中：偏移 = (8306 − 420) / 2", () => {
    expect(firstLine(para("居中", { jc: "center" })).glyphs[0].xTw).toBe((8306 - 420) / 2);
  });
});

describe("西文折行", () => {
  it("只在词间断行", () => {
    const lines = lineTexts(para("alpha ".repeat(30).trim()));
    expect(lines.every((t) => /^alpha( alpha)*\s*$/.test(t))).toBe(true);
  });

  it("跨 run 的单词 (Ty|peset) 整体换行", () => {
    const p = para([run(`${"汉".repeat(37)}Ty`), { text: "peset", props: { ...NORMAL_RUN_PROPS, bold: true } }]);
    expect(lineTexts(p)[1]).toBe("Typeset");
  });

  it("宽于整行的西文词按字符紧急切分", () => {
    expect(lineTexts(para("x".repeat(400))).length).toBeGreaterThan(1);
  });
});
