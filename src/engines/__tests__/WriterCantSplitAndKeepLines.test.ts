import { describe, expect, it } from "vitest";
import { paginateTypoFlow } from "../typo/TypoPaginator";
import { exportWriterDocToDocxBytes, importDocxBytesToWriterDoc } from "../DocxCodec";
import { decodeZipArchive } from "../ZipArchiveCodec";
import { NORMAL_ENV, paraBlock, repeatBlocks } from "../typo/__tests__/fixtures";

const FULL_LINE_HAN = "一二三四五六七八九十一二三四五六七八九十";

describe("7.2 段落跨页孤行控制与段中不分页 (cantSplit / keepLines / keepNext / widowControl)", () => {
  it("表格设置 cantSplit 时整表禁止切片，作为原子块完整迁移至下一页", () => {
    // 基础页面每页容纳约 44 行 (各 360tw)。前置 41 行，剩余约 3 行高度。
    // 表格高度 1800tw (约 5 行)，超过当前页剩余空间。
    const preBlocks = repeatBlocks(41);
    const tableBlockSplit = {
      kind: "opaque" as const,
      heightTw: 1800,
      spacingBeforeTw: 0,
      spacingAfterTw: 0,
      cantSplit: false,
      tableRows: {
        rowHeightsTw: [360, 360, 360, 360, 360],
        headerRowCount: 0
      }
    };

    const pagesSplit = paginateTypoFlow([...preBlocks, tableBlockSplit], NORMAL_ENV);
    // 未设置 cantSplit: 第一页容纳部分切片，第二页容纳剩余切片
    expect(pagesSplit.length).toBeGreaterThanOrEqual(2);
    const page1OpaqueItems = pagesSplit[0].items.filter((item) => item.kind === "opaque");
    expect(page1OpaqueItems.length).toBe(1);

    // 设置 cantSplit: true: 整表不被切断，必须完整推移到第 2 页
    const tableBlockCantSplit = { ...tableBlockSplit, cantSplit: true };
    const pagesCantSplit = paginateTypoFlow([...preBlocks, tableBlockCantSplit], NORMAL_ENV);
    const p1OpaqueCantSplit = pagesCantSplit[0].items.filter((item) => item.kind === "opaque");
    const p2OpaqueCantSplit = pagesCantSplit[1].items.filter((item) => item.kind === "opaque");

    expect(p1OpaqueCantSplit.length).toBe(0);
    expect(p2OpaqueCantSplit.length).toBe(1);
    expect(p2OpaqueCantSplit[0].heightTw).toBe(1800);
  });

  it("段落设置 keepLines 时在页尾空间不足以容纳全段时整段推移至下一页", () => {
    // 前置 43 行，剩余 1 行高度。紧随一段 3 行的段落
    const preBlocks = repeatBlocks(43);
    const threeLinePara = paraBlock(FULL_LINE_HAN.repeat(3), { keepLines: true });
    const pages = paginateTypoFlow([...preBlocks, threeLinePara], NORMAL_ENV);

    expect(pages.length).toBe(2);
    // 第 1 页仅有前置 43 行，不包含 threeLinePara 的任何行
    const p1ParaLines = pages[0].items.filter((it) => it.kind === "line" && it.blockIndex === 43);
    const p2ParaLines = pages[1].items.filter((it) => it.kind === "line" && it.blockIndex === 43);

    expect(p1ParaLines.length).toBe(0);
    expect(p2ParaLines.length).toBe(2);
  });

  it("段落设置 keepNext 时页尾孤立标题段自动推移至下一页与正文同页", () => {
    // 前置 43 行，剩余 1 行高度刚发放得下标题。紧随的正文在当前页放不下。
    const preBlocks = repeatBlocks(43);
    const heading = paraBlock("章节大标题", { keepNext: true });
    const content = paraBlock(FULL_LINE_HAN.repeat(3));

    const pages = paginateTypoFlow([...preBlocks, heading, content], NORMAL_ENV);
    expect(pages.length).toBe(2);

    // 标题不得留在第 1 页孤立，必须推移到第 2 页
    const p1HeadingLines = pages[0].items.filter((it) => it.kind === "line" && it.blockIndex === 43);
    const p2HeadingLines = pages[1].items.filter((it) => it.kind === "line" && it.blockIndex === 43);

    expect(p1HeadingLines.length).toBe(0);
    expect(p2HeadingLines.length).toBe(1);
  });

  it("DocxBlock 编解码器支持 keepLines / keepNext / widowControl 双向往返保真", async () => {
    const srcHtml = [
      '<p data-wo-keep-lines="1" data-wo-keep-next="1" data-wo-widow-control="1">不可断开的标题与正文首部</p>',
      '<table data-wo-cant-split="1" style="width:100%;">',
      '  <tr data-wo-cant-split="1"><td>表格第一行不可拆分</td></tr>',
      '</table>'
    ].join("\n");

    const bytes = exportWriterDocToDocxBytes(srcHtml);
    const archive = await decodeZipArchive(bytes);
    const docXml = new TextDecoder().decode(archive.get("word/document.xml") ?? new Uint8Array());

    expect(docXml).toContain("<w:keepLines/>");
    expect(docXml).toContain("<w:keepNext/>");
    expect(docXml).toContain("<w:widowControl/>");
    expect(docXml).toContain("<w:cantSplit/>");

    const imported = await importDocxBytesToWriterDoc(bytes);
    expect(imported.html).toContain('data-wo-keep-lines="1"');
    expect(imported.html).toContain('data-wo-keep-next="1"');
    expect(imported.html).toContain('data-wo-widow-control="1"');
    expect(imported.html).toContain('data-wo-cant-split="1"');
    expect(imported.html).toContain("break-inside:avoid");
    expect(imported.html).toContain("break-after:avoid");
  });

  it("DocxBlock 编解码器支持显式关闭孤行控制 <w:widowControl w:val='0'/> 往返", async () => {
    const srcHtml = '<p data-wo-widow-control="0">明确关闭孤行控制的段落</p>';
    const bytes = exportWriterDocToDocxBytes(srcHtml);
    const archive = await decodeZipArchive(bytes);
    const docXml = new TextDecoder().decode(archive.get("word/document.xml") ?? new Uint8Array());

    expect(docXml).toContain('<w:widowControl w:val="0"/>');

    const imported = await importDocxBytesToWriterDoc(bytes);
    expect(imported.html).toContain('data-wo-widow-control="0"');
  });
});
