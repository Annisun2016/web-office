import { describe, expect, it } from "vitest";
import { paginateTypoFlow, measureFootnotesReserveTw } from "../TypoPaginator";
import type { TypoFlowBlock, TypoFootnoteEntry } from "../TypoModel";
import { NORMAL_ENV, para, run } from "./fixtures";

function createMockEnvWithHeight(bodyHeightTw: number) {
  const sec = {
    ...NORMAL_ENV.section,
    pageHeightTw: NORMAL_ENV.section.marginTopTw + bodyHeightTw + 1440,
    marginBottomTw: 1440
  };
  return {
    ...NORMAL_ENV,
    section: sec
  };
}

function makeParaWithFootnote(text: string, footnoteId?: string) {
  const footnoteEntry: TypoFootnoteEntry | undefined = footnoteId
    ? { id: footnoteId, marker: "1", text: "测试脚注内容" }
    : undefined;
  return para([run(text, footnoteEntry ? { footnoteEntry } : {})]);
}

describe("TypoPaginator Footnote Reserve & Squeeze", () => {
  it("calculates footnote reserve twips accurately based on footnote count", () => {
    expect(measureFootnotesReserveTw(0)).toBe(0);
    expect(measureFootnotesReserveTw(1)).toBe(460); // 200 sep + 1 * 260
    expect(measureFootnotesReserveTw(2)).toBe(720); // 200 sep + 2 * 260
  });

  it("pushes opaque blocks to the next page when existing footnote squeezes remaining body height", () => {
    // 假设版心高度 1000 twips
    const env = createMockEnvWithHeight(1000);

    // 段落占用大约 360 twips（1行五号字单倍行距约 312-360 twips）并携带 1 个脚注（保留 460 twips）
    const paraBlock: TypoFlowBlock = {
      kind: "paragraph",
      paragraph: makeParaWithFootnote("测试带脚注的文本段落", "fn-opaque-test")
    };

    // 不透明块高 300 twips：
    // 若不扣减脚注，剩余空间为 1000 - 360 = 640 twips，放得下 300 twips 的 opaque；
    // 扣除脚注 460 twips 后，剩余空间仅 180 twips，opaque 放不下，必须推移到第 2 页！
    const opaqueBlock: TypoFlowBlock = {
      kind: "opaque",
      heightTw: 300,
      spacingBeforeTw: 0,
      spacingAfterTw: 0
    };

    const pages = paginateTypoFlow([paraBlock, opaqueBlock], env);
    expect(pages.length).toBe(2);
    expect(pages[0].footnotes?.length).toBe(1);
    expect(pages[0].footnotes?.[0].id).toBe("fn-opaque-test");
    // 第 1 页只放置段落
    expect(pages[0].items.some((item) => item.kind === "opaque")).toBe(false);
    // 第 2 页放置不透明块
    expect(pages[1].items.some((item) => item.kind === "opaque")).toBe(true);
  });

  it("slices table rows cleanly without overlapping page-bottom footnotes", () => {
    // 版心 1000 twips
    const env = createMockEnvWithHeight(1000);

    // 段落占约 360 twips，带 1 个脚注（460 twips），剩余空间约 180 twips
    const paraBlock: TypoFlowBlock = {
      kind: "paragraph",
      paragraph: makeParaWithFootnote("段落带脚注", "fn-table-test")
    };

    // 表格有 4 行，每行高 80 twips
    // 在约 180 twips 的剩余空间内，只能容纳 2 行（160 twips），剩下 2 行切片推移到第 2 页
    const tableBlock: TypoFlowBlock = {
      kind: "opaque",
      heightTw: 320,
      spacingBeforeTw: 0,
      spacingAfterTw: 0,
      tableRows: {
        rowHeightsTw: [80, 80, 80, 80],
        headerRowCount: 0
      }
    };

    const pages = paginateTypoFlow([paraBlock, tableBlock], env);
    expect(pages.length).toBe(2);
    expect(pages[0].footnotes?.length).toBe(1);

    const firstPageOpaque = pages[0].items.find((item) => item.kind === "opaque");
    expect(firstPageOpaque?.kind).toBe("opaque");
    if (firstPageOpaque?.kind === "opaque") {
      expect(firstPageOpaque.tableSlice?.startRow).toBe(0);
      expect(firstPageOpaque.tableSlice?.endRow).toBe(2);
    }

    const secondPageOpaque = pages[1].items.find((item) => item.kind === "opaque");
    expect(secondPageOpaque?.kind).toBe("opaque");
    if (secondPageOpaque?.kind === "opaque") {
      expect(secondPageOpaque.tableSlice?.startRow).toBe(2);
      expect(secondPageOpaque.tableSlice?.endRow).toBe(4);
    }
  });
});
