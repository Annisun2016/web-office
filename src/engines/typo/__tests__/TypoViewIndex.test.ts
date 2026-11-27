import { describe, expect, it } from "vitest";
import type { TypoFlowBlock } from "../TypoModel";
import { paginateTypoFlow } from "../TypoPaginator";
import { mapCollapsedText, mapPreservedText, rawOffsetToModelOffset, truncateMappedOffsets } from "../TypoSourceOffsets";
import {
  buildTypoViewIndex,
  caretGeometry,
  caretPageX,
  documentEnd,
  hitTestPage,
  lineBoundary,
  moveByChar,
  moveByLine,
  moveByWord,
  resolveCaretLine,
  selectionRects,
  wordRangeAt,
  type TypoViewIndex
} from "../TypoViewIndex";
import { FULL_LINE_HAN, NORMAL_ENV, para, paraBlock, run } from "./fixtures";

const HAN_TW = 210;
const LATIN_TW = 105;
const MARGIN_LEFT_TW = NORMAL_ENV.section.marginLeftTw;

function indexOf(blocks: TypoFlowBlock[]): TypoViewIndex {
  return buildTypoViewIndex(paginateTypoFlow(blocks, NORMAL_ENV), NORMAL_ENV);
}

describe("DOM 文本偏移映射", () => {
  it("空白折叠：去掉开头空格、连续空白合为一个，记录每个字符的原始偏移", () => {
    const mapped = mapCollapsedText("  a \n b", true);
    expect(mapped.text).toBe("a b");
    expect(mapped.offsets).toEqual([2, 3, 6, 7]);
    expect([0, 2, 3, 6, 7].map((raw) => rawOffsetToModelOffset(mapped.offsets, raw))).toEqual([0, 0, 1, 2, 3]);
  });

  it("前文不以空格结尾时保留开头空格；零宽空格不进入文本", () => {
    const mapped = mapCollapsedText(" x\u200by", false);
    expect(mapped.text).toBe(" xy");
    expect(mapped.offsets).toEqual([0, 1, 3, 4]);
  });

  it("pre 文本只去掉零宽空格，截断时偏移同步截断", () => {
    const mapped = mapPreservedText("a\u200b  b");
    expect(mapped.text).toBe("a  b");
    expect(mapped.offsets).toEqual([0, 2, 3, 4, 5]);
    expect(truncateMappedOffsets(mapped.offsets, 2)).toEqual([0, 2, 3]);
  });
});

describe("视图索引：行表", () => {
  it("45 个汉字分两行 (39 + 6)，行的偏移区间首尾相接", () => {
    const index = indexOf([paraBlock("汉".repeat(45))]);
    expect(index.lines.map((l) => [l.startOffset, l.endOffset, l.caretEndOffset])).toEqual([
      [0, 39, 39],
      [39, 45, 45]
    ]);
    expect(index.paragraphBlocks).toEqual([0]);
  });

  it("手动换行符所在行的光标上限在换行符之前", () => {
    const index = indexOf([paraBlock("一\n二")]);
    expect(index.lines.map((l) => [l.startOffset, l.endOffset, l.caretEndOffset])).toEqual([
      [0, 2, 1],
      [2, 3, 3]
    ]);
  });

  it("空段落有一行空行，偏移为 0", () => {
    const index = indexOf([paraBlock(""), paraBlock("尾")]);
    expect(index.linesByBlock.get(0)?.map((l) => [l.startOffset, l.endOffset])).toEqual([[0, 0]]);
  });
});

describe("光标几何", () => {
  const index = indexOf([paraBlock("汉".repeat(45))]);

  it("软折行处默认在下一行行首，upstream 在上一行行尾", () => {
    const down = caretGeometry(index, { block: 0, offset: 39 });
    const up = caretGeometry(index, { block: 0, offset: 39, upstream: true });
    expect(down?.line.lineIndex).toBe(1);
    expect(down?.leftTw).toBe(MARGIN_LEFT_TW);
    expect(up?.line.lineIndex).toBe(0);
    const firstLine = index.lines[0].line;
    const last = firstLine.glyphs[firstLine.glyphs.length - 1];
    expect(up?.leftTw).toBeCloseTo(MARGIN_LEFT_TW + last.xTw + last.widthTw, 6);
  });

  it("光标高度取字体 ascent + descent，顶端 = 基线 − ascent", () => {
    const geo = caretGeometry(index, { block: 0, offset: 0 });
    const l = index.lines[0];
    expect(geo?.heightTw).toBeCloseTo(HAN_TW, 6);
    expect(geo?.topTw).toBeCloseTo(l.topTw + l.line.baselineTw - 0.86 * HAN_TW, 6);
  });

  it("西文词内部按前缀宽度定位；汉字前的光标紧贴汉字 (在中西文间距之后)", () => {
    const idx = indexOf([{ kind: "paragraph", paragraph: para([run("ab汉")], { jc: "left" }) }]);
    const autoSpaceTw = HAN_TW / 4;
    expect(caretPageX(idx, { block: 0, offset: 1 })).toBeCloseTo(MARGIN_LEFT_TW + LATIN_TW, 6);
    expect(caretPageX(idx, { block: 0, offset: 2 })).toBeCloseTo(MARGIN_LEFT_TW + 2 * LATIN_TW + autoSpaceTw, 6);
  });

  it("居中的空段落光标在行中间", () => {
    const idx = indexOf([paraBlock("", { jc: "center" })]);
    const l = idx.lines[0];
    expect(caretPageX(idx, { block: 0, offset: 0 })).toBeCloseTo(l.leftTw + l.line.availableTw / 2, 6);
  });
});

describe("命中测试", () => {
  const index = indexOf([paraBlock("汉".repeat(45)), paraBlock("尾段")]);
  const midY = (lineIdx: number): number => index.lines[lineIdx].topTw + index.lines[lineIdx].line.heightTw / 2;

  it("点在字的左半边落在字前，右半边落在字后", () => {
    const left = MARGIN_LEFT_TW + HAN_TW * 2 + 50;
    const right = MARGIN_LEFT_TW + HAN_TW * 2 + 160;
    expect(hitTestPage(index, 0, left, midY(0))?.offset).toBe(2);
    expect(hitTestPage(index, 0, right, midY(0))?.offset).toBe(3);
  });

  it("点在软折行行尾右侧：停在上一行行尾 (upstream)", () => {
    expect(hitTestPage(index, 0, 20000, midY(0))).toEqual({ block: 0, offset: 39, upstream: true });
  });

  it("点在段落末行右侧：段末，不带 upstream", () => {
    expect(hitTestPage(index, 0, 20000, midY(1))).toEqual({ block: 0, offset: 45 });
  });

  it("点在版心上方取首行，下方取末行", () => {
    expect(hitTestPage(index, 0, MARGIN_LEFT_TW, 0)).toEqual({ block: 0, offset: 0 });
    expect(hitTestPage(index, 0, 20000, 16000)).toEqual({ block: 1, offset: 2 });
  });

  it("西文词内部命中到最近的字符边界", () => {
    const idx = indexOf([{ kind: "paragraph", paragraph: para([run("abcd")], { jc: "left" }) }]);
    const y = idx.lines[0].topTw + 10;
    expect(hitTestPage(idx, 0, MARGIN_LEFT_TW + LATIN_TW * 1.4, y)?.offset).toBe(1);
    expect(hitTestPage(idx, 0, MARGIN_LEFT_TW + LATIN_TW * 2.6, y)?.offset).toBe(3);
  });
});

describe("选区矩形", () => {
  it("跨段选区：首段从起点到段末 + 段落标记宽度，末段从行首到终点", () => {
    const index = indexOf([paraBlock("一二三"), paraBlock("四五六")]);
    const rects = selectionRects(index, { block: 1, offset: 1 }, { block: 0, offset: 1 });
    expect(rects).toHaveLength(2);
    expect(rects[0].leftTw).toBeCloseTo(MARGIN_LEFT_TW + HAN_TW, 6);
    expect(rects[0].widthTw).toBeCloseTo(HAN_TW * 2 + HAN_TW / 2, 6);
    expect(rects[1].leftTw).toBeCloseTo(MARGIN_LEFT_TW, 6);
    expect(rects[1].widthTw).toBeCloseTo(HAN_TW, 6);
  });

  it("夹在选区中间的表格整块高亮；折叠选区没有矩形", () => {
    const table: TypoFlowBlock = { kind: "opaque", heightTw: 600, spacingBeforeTw: 0, spacingAfterTw: 0 };
    const index = indexOf([paraBlock("前"), table, paraBlock("后")]);
    const rects = selectionRects(index, { block: 0, offset: 0 }, { block: 2, offset: 1 });
    expect(rects.some((r) => r.heightTw === 600 && r.widthTw === NORMAL_ENV.columnWidthTw)).toBe(true);
    expect(selectionRects(index, { block: 0, offset: 1 }, { block: 0, offset: 1 })).toEqual([]);
  });
});

describe("光标移动", () => {
  it("左右移动跨段，跳过表格，代理对一次移动两个码元", () => {
    const table: TypoFlowBlock = { kind: "opaque", heightTw: 600, spacingBeforeTw: 0, spacingAfterTw: 0 };
    const index = indexOf([paraBlock("前"), table, paraBlock("𠀀后")]);
    expect(moveByChar(index, { block: 0, offset: 1 }, 1)).toEqual({ block: 2, offset: 0 });
    expect(moveByChar(index, { block: 2, offset: 0 }, -1)).toEqual({ block: 0, offset: 1 });
    expect(moveByChar(index, { block: 2, offset: 0 }, 1)).toEqual({ block: 2, offset: 2 });
    expect(documentEnd(index)).toEqual({ block: 2, offset: 3 });
  });

  it("上下移动保持目标列", () => {
    const index = indexOf([paraBlock(FULL_LINE_HAN + "汉汉汉"), paraBlock("短")]);
    const start = { block: 0, offset: 2 };
    const goal = caretPageX(index, start) ?? 0;
    const down = moveByLine(index, start, 1, goal);
    expect(down).toEqual({ block: 0, offset: 41 });
    expect(moveByLine(index, down, 1, goal)).toEqual({ block: 1, offset: 1 });
    expect(moveByLine(index, down, -1, goal)).toEqual({ block: 0, offset: 2 });
  });

  it("Home / End：软折行行尾带 upstream，换行符行尾停在换行符之前", () => {
    const wrapped = indexOf([paraBlock("汉".repeat(45))]);
    expect(lineBoundary(wrapped, { block: 0, offset: 5 }, "end")).toEqual({ block: 0, offset: 39, upstream: true });
    expect(lineBoundary(wrapped, { block: 0, offset: 40 }, "start")).toEqual({ block: 0, offset: 39 });
    const broken = indexOf([paraBlock("一\n二")]);
    expect(lineBoundary(broken, { block: 0, offset: 0 }, "end")).toEqual({ block: 0, offset: 1 });
    expect(resolveCaretLine(broken, { block: 0, offset: 2 })?.lineIndex).toBe(1);
  });

  it("按词移动与双击选词", () => {
    const index = indexOf([paraBlock("hello world")]);
    expect(moveByWord(index, { block: 0, offset: 0 }, 1)).toEqual({ block: 0, offset: 6 });
    expect(moveByWord(index, { block: 0, offset: 8 }, -1)).toEqual({ block: 0, offset: 6 });
    expect(moveByWord(index, { block: 0, offset: 6 }, -1)).toEqual({ block: 0, offset: 0 });
    expect(wordRangeAt(index, { block: 0, offset: 2 })).toEqual([
      { block: 0, offset: 0 },
      { block: 0, offset: 5 }
    ]);
  });
});
