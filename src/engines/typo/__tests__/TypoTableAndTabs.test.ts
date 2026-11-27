import { describe, expect, it } from "vitest";
import type { TypoFlowBlock } from "../TypoModel";
import { paginateTypoFlow } from "../TypoPaginator";
import { layoutTypoParagraph } from "../TypoParagraphLayouter";
import { mapCollapsedText } from "../TypoSourceOffsets";
import { NORMAL_ENV, para } from "./fixtures";

describe("长表格跨页拆行与重复表头 (Phase B1)", () => {
  it("超出单页版心高度的长表格按行跨页拆分，并在续页计入重复表头高度", () => {
    const rowHeightsTw = [600, ...Array.from({ length: 30 }, () => 1200)];
    const totalHeightTw = rowHeightsTw.reduce((acc, item) => acc + item, 0);
    const tableBlock: TypoFlowBlock = {
      kind: "opaque",
      heightTw: totalHeightTw,
      spacingBeforeTw: 0,
      spacingAfterTw: 0,
      tableRows: { rowHeightsTw, headerRowCount: 1 }
    };

    const pages = paginateTypoFlow([tableBlock], NORMAL_ENV);
    expect(pages.length).toBeGreaterThanOrEqual(3);

    const firstSlice = pages[0].items[0];
    expect(firstSlice.kind).toBe("opaque");
    if (firstSlice.kind === "opaque") {
      expect(firstSlice.tableSlice?.startRow).toBe(0);
      expect(firstSlice.tableSlice?.repeatHeaderCount).toBe(0);
      expect(firstSlice.tableSlice?.endRow).toBe(12);
    }

    const secondSlice = pages[1].items[0];
    expect(secondSlice.kind).toBe("opaque");
    if (secondSlice.kind === "opaque") {
      expect(secondSlice.tableSlice?.startRow).toBe(12);
      expect(secondSlice.tableSlice?.repeatHeaderCount).toBe(1);
      const bodyRowsInPage2 = (secondSlice.tableSlice?.endRow ?? 0) - 12;
      expect(secondSlice.heightTw).toBe(600 + bodyRowsInPage2 * 1200);
    }
  });

  it("未启用重复表头的长表格在续页不重复第 0 行", () => {
    const rowHeightsTw = Array.from({ length: 16 }, () => 1500);
    const tableBlock: TypoFlowBlock = {
      kind: "opaque",
      heightTw: 24000,
      spacingBeforeTw: 0,
      spacingAfterTw: 0,
      tableRows: { rowHeightsTw, headerRowCount: 0 }
    };
    const pages = paginateTypoFlow([tableBlock], NORMAL_ENV);
    expect(pages.length).toBe(2);
    const secondSlice = pages[1].items[0];
    if (secondSlice.kind === "opaque") {
      expect(secondSlice.tableSlice?.repeatHeaderCount).toBe(0);
      expect(secondSlice.tableSlice?.startRow).toBe(9);
      expect(secondSlice.tableSlice?.endRow).toBe(16);
    }
  });
});

describe("制表位排版与源文本偏移映射 (Phase B2)", () => {
  it("mapCollapsedText 原样保留制表符 \\t，同时折叠普通空格", () => {
    const mapped = mapCollapsedText("甲\t  乙", false);
    expect(mapped.text).toBe("甲\t 乙");
  });

  it("默认制表位按 420 twips 对齐，自定义右对齐点线制表位记录 leader 与精确右边界", () => {
    const defaultPara = para("A\tB");
    const defaultLayout = layoutTypoParagraph(defaultPara, NORMAL_ENV);
    const bGlyphDefault = defaultLayout.lines[0].glyphs.find((glyph) => glyph.text === "B");
    expect(bGlyphDefault?.xTw).toBe(420);

    const customPara = para("目录项\t12", {
      jc: "left",
      tabStops: [{ posTw: 4000, align: "right", leader: "dotted" }]
    });
    const customLayout = layoutTypoParagraph(customPara, NORMAL_ENV);
    const glyphs = customLayout.lines[0].glyphs;
    const tabGlyph = glyphs.find((glyph) => glyph.kind === "tab");
    const numGlyph = glyphs.find((glyph) => glyph.text === "12");
    expect(tabGlyph?.tabLeader).toBe("dotted");
    expect((numGlyph?.xTw ?? 0) + (numGlyph?.widthTw ?? 0)).toBeCloseTo(4000, 0);
  });
});
