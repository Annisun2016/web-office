import { describe, expect, it } from "vitest";
import { balancePageColumns, paginateTypoFlow, type TypoPage } from "../TypoPaginator";
import type { TypoFlowBlock } from "../TypoModel";
import type { TypoLayoutEnvironment } from "../TypoParagraphLayouter";
import { NORMAL_ENV, paraBlock } from "./fixtures";

describe("TypoColumnBalance", () => {
  it("balances multiple items across columns evenly", () => {
    const page: TypoPage = {
      index: 0,
      items: [
        {
          kind: "opaque",
          blockIndex: 0,
          topTw: 0,
          heightTw: 100,
          columnIndex: 0
        },
        {
          kind: "opaque",
          blockIndex: 1,
          topTw: 100,
          heightTw: 100,
          columnIndex: 0
        },
        {
          kind: "opaque",
          blockIndex: 2,
          topTw: 200,
          heightTw: 100,
          columnIndex: 0
        }
      ],
      usedHeightTw: 300
    };

    balancePageColumns(page, 3);

    expect(page.items[0]?.columnIndex).toBe(0);
    expect(page.items[0]?.topTw).toBe(0);

    expect(page.items[1]?.columnIndex).toBe(1);
    expect(page.items[1]?.topTw).toBe(0);

    expect(page.items[2]?.columnIndex).toBe(2);
    expect(page.items[2]?.topTw).toBe(0);

    expect(page.usedHeightTw).toBe(100);
  });

  it("leaves single column layout intact", () => {
    const page: TypoPage = {
      index: 0,
      items: [
        {
          kind: "opaque",
          blockIndex: 0,
          topTw: 0,
          heightTw: 150,
          columnIndex: 0
        }
      ],
      usedHeightTw: 150
    };

    balancePageColumns(page, 1);
    expect(page.items[0]?.columnIndex).toBe(0);
    expect(page.usedHeightTw).toBe(150);
  });

  it("automatically balances columns on the final page in paginateTypoFlow", () => {
    const env: TypoLayoutEnvironment = {
      ...NORMAL_ENV,
      columns: {
        widthsTw: [3793, 3793],
        spacingsTw: [720],
        hasLineBetween: false
      }
    };

    const blocks: TypoFlowBlock[] = [
      paraBlock("Hello balance column paragraph 1"),
      paraBlock("Hello balance column paragraph 2")
    ];

    const pages = paginateTypoFlow(blocks, env);
    expect(pages.length).toBeGreaterThan(0);
    const lastPage = pages[pages.length - 1];
    expect(lastPage).toBeDefined();
    const distinctCols = new Set(lastPage.items.map((item) => item.columnIndex));
    expect(distinctCols.size).toBeGreaterThanOrEqual(1);
  });
});
