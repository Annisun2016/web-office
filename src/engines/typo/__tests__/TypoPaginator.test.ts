import { describe, expect, it } from "vitest";
import { formatListMarkerText } from "../TypoListMarker";
import type { TypoFlowBlock } from "../TypoModel";
import { buildTypoSectionFromPageSetup } from "../TypoPageSetup";
import { resolveFooterText } from "../TypoPageRenderer";
import { paginateTypoFlow, type TypoPage } from "../TypoPaginator";
import { FULL_LINE_HAN, NORMAL_ENV, paraBlock, repeatBlocks } from "./fixtures";

const paginate = (blocks: TypoFlowBlock[]): TypoPage[] => paginateTypoFlow(blocks, NORMAL_ENV);
const lineCount = (page: TypoPage): number => page.items.filter((i) => i.kind === "line").length;
const NORMAL_MARGINS = { marginTopTw: 1440, marginBottomTw: 1440, marginLeftTw: 1800, marginRightTw: 1800 };

describe("物理分页", () => {
  it("每页 44 行：45 个单行段落分成 44 + 1", () => {
    const pages = paginate(repeatBlocks(45, "单行"));
    expect(pages.map(lineCount)).toEqual([44, 1]);
    expect(pages[1].items[0].topTw).toBe(0);
  });

  it("50 行的长段落在行间拆成 44 + 6，续页首行不是段落首行", () => {
    const pages = paginate([paraBlock(FULL_LINE_HAN.repeat(50))]);
    expect(pages.map(lineCount)).toEqual([44, 6]);
    expect(pages.map((p) => p.items[0].kind === "line" && p.items[0].isParagraphFirstLine)).toEqual([true, false]);
  });
});

describe("段前间距", () => {
  it("自然分页后的页首段落不计段前", () => {
    const pages = paginate([...repeatBlocks(44), paraBlock("下页", { spacingBeforeTw: 240 })]);
    expect(pages[1].items[0].topTw).toBe(0);
  });

  it("分页符强制换页，其后段落保留段前", () => {
    const pages = paginate([paraBlock("前"), { kind: "pageBreak" }, paraBlock("后", { spacingBeforeTw: 240 })]);
    expect(pages).toHaveLength(2);
    expect(pages[1].items[0].topTw).toBe(240);
  });

  it("首页首段保留段前", () => {
    expect(paginate([paraBlock("首", { spacingBeforeTw: 240 })])[0].items[0].topTw).toBe(240);
  });

  it("奇数页分节符从第 1 页换到第 3 页（第 2 页空白），偶数页分节符从第 1 页换到第 2 页", () => {
    const oddPages = paginate([paraBlock("前"), { kind: "pageBreak", parity: "odd" }, paraBlock("后")]);
    expect(oddPages.map(lineCount)).toEqual([1, 0, 1]);
    const evenPages = paginate([paraBlock("前"), { kind: "pageBreak", parity: "even" }, paraBlock("后")]);
    expect(evenPages.map(lineCount)).toEqual([1, 1]);
  });
});

describe("不透明块 (表格/图片)", () => {
  it("放不下时整体移到下一页顶端，其后段落紧随", () => {
    const table: TypoFlowBlock = { kind: "opaque", heightTw: 3000, spacingBeforeTw: 0, spacingAfterTw: 0 };
    const pages = paginate([...repeatBlocks(40), table, paraBlock("表后")]);
    expect(pages).toHaveLength(2);
    expect(pages[1].items[0]).toMatchObject({ kind: "opaque", topTw: 0 });
    expect(pages[1].items[1].topTw).toBe(3000);
  });
});

describe("孤行控制 (widowControl)", () => {
  it("页尾只能放 1 行时整段移到下一页", () => {
    const pages = paginate([...repeatBlocks(43), paraBlock(FULL_LINE_HAN.repeat(3), { widowControl: true })]);
    expect(pages.map(lineCount)).toEqual([43, 3]);
  });

  it("下一页只剩 1 行时多移 1 行，两页各 2 行", () => {
    const pages = paginate([...repeatBlocks(41), paraBlock(FULL_LINE_HAN.repeat(4), { widowControl: true })]);
    expect(pages.map(lineCount)).toEqual([43, 2]);
  });

  it("Normal 样式默认关闭：页尾可以只留 1 行", () => {
    const pages = paginate([...repeatBlocks(43), paraBlock(FULL_LINE_HAN.repeat(3))]);
    expect(pages.map(lineCount)).toEqual([44, 2]);
  });
});

describe("与下段同页与段中不拆开 (keepNext & keepLines)", () => {
  it("段中不拆开 (keepLines)：页尾无法容纳全段时整段推移至下一页", () => {
    const pages = paginate([
      ...repeatBlocks(43),
      paraBlock(FULL_LINE_HAN.repeat(3), { keepLines: true })
    ]);
    expect(pages.map(lineCount)).toEqual([43, 3]);
  });

  it("与下段同页 (keepNext)：页尾孤立标题段自动推移至下一页与内容同页", () => {
    const pages = paginate([
      ...repeatBlocks(43),
      paraBlock("标题段落", { keepNext: true }),
      paraBlock(FULL_LINE_HAN.repeat(2))
    ]);
    expect(pages.map(lineCount)).toEqual([43, 3]);
  });
});

describe("段落排版缓存", () => {
  it("同内容段落复用缓存，分页结果与不用缓存一致；内容变化的段落重新排版", () => {
    const cache = new Map();
    const env = { ...NORMAL_ENV, paragraphLayoutCache: cache };
    const blocks = [paraBlock(FULL_LINE_HAN.repeat(2)), paraBlock("尾")];
    const plain = paginateTypoFlow(blocks, NORMAL_ENV);
    expect(paginateTypoFlow(blocks, env)).toEqual(plain);
    expect(cache.size).toBe(2);
    paginateTypoFlow([...blocks, paraBlock("新")], env);
    expect(cache.size).toBe(3);
  });
});

describe("页面设置与装饰", () => {
  it("A4 纵向等于 Normal.dotm 的 pgSz，横向宽高互换", () => {
    const portrait = buildTypoSectionFromPageSetup({ paperKey: "a4", landscape: false, ...NORMAL_MARGINS });
    const landscape = buildTypoSectionFromPageSetup({ paperKey: "a4", landscape: true, ...NORMAL_MARGINS });
    expect([portrait.pageWidthTw, portrait.pageHeightTw]).toEqual([11906, 16838]);
    expect([landscape.pageWidthTw, landscape.pageHeightTw]).toEqual([16838, 11906]);
  });

  it("页脚 {PAGE} / {NUMPAGES} 占位符", () => {
    expect(resolveFooterText("第 {PAGE} 页 / 共 {NUMPAGES} 页", 2, 5)).toBe("第 2 页 / 共 5 页");
  });

  it("列表编号与编辑器 list-style-type 一致", () => {
    const styles = ["decimal", "wo-num-chinese", "wo-num-circle", "wo-num-paren", "upper-roman", "disc", '"◆  "'];
    expect(styles.map((s) => formatListMarkerText(s, 4))).toEqual(["4.", "四、", "④", "4)", "IV.", "\u2022", "◆"]);
  });
});
