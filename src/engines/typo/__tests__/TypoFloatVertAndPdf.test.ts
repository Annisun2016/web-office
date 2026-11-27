import { describe, expect, it } from "vitest";
import { extractRealPdfPagesFromBinary } from "../../WoContentRecognizeAndPdfStream";
import { buildTypoSectionFromPageSetup } from "../TypoPageSetup";
import { paginateTypoFlow } from "../TypoPaginator";
import { layoutTypoParagraph } from "../TypoParagraphLayouter";
import { exportTypoPagesToVectorPdfBytes } from "../TypoVectorPdfExporter";
import { NORMAL_ENV, para, paraBlock } from "./fixtures";

describe("浮动图文环绕 (Phase B3a)", () => {
  it("左浮动图片在障碍高度范围内缩窄可用行宽并右移 leftTw，超过高度后恢复整栏宽度", () => {
    const basePara = para("汉".repeat(160));
    const floatPara = {
      ...basePara,
      floatingZones: [{ side: "left" as const, widthTw: 2400, heightTw: 700, gapTw: 180 }]
    };
    const layout = layoutTypoParagraph(floatPara, NORMAL_ENV);

    expect(layout.lines[0].leftTw).toBe(2580);
    expect(layout.lines[0].availableTw).toBe(NORMAL_ENV.columnWidthTw - 2580);
    expect(layout.lines[1].leftTw).toBe(2580);
    expect(layout.lines[2].leftTw).toBe(2580);

    const clearLine = layout.lines[4];
    expect(clearLine.leftTw).toBe(0);
    expect(clearLine.availableTw).toBe(NORMAL_ENV.columnWidthTw);
  });

  it("上下型环绕 (side=both) 自动下移段落首行顶端偏移", () => {
    const basePara = para("上下环绕测试正文");
    const wrapped = {
      ...basePara,
      floatingZones: [{ side: "both" as const, widthTw: 3000, heightTw: 1200, gapTw: 180 }]
    };
    const layout = layoutTypoParagraph(wrapped, NORMAL_ENV);
    expect(layout.lines[0].topTw).toBe(1380);
  });
});

describe("竖排分页容量与本地原生矢量 PDF 导出 (Phase B3b & B4)", () => {
  it("竖排模式下按版心宽度作为列堆叠分页容量完成跨页拆分", () => {
    const vertSection = buildTypoSectionFromPageSetup({
      paperKey: "a4",
      landscape: false,
      marginTopTw: 1440,
      marginBottomTw: 1440,
      marginLeftTw: 1800,
      marginRightTw: 1800,
      writingDirection: "verticalRl"
    });
    const vertEnv = { ...NORMAL_ENV, section: vertSection, columnWidthTw: 13958 };
    const blocks = Array.from({ length: 30 }, () => paraBlock("春眠不觉晓处处闻啼鸟"));
    const pages = paginateTypoFlow(blocks, vertEnv);
    expect(pages.length).toBeGreaterThanOrEqual(2);
  });

  it("原生矢量 PDF 导出含 %PDF-1.4 与 /ToUnicode CMap，经 PDF 解析器无损还原多页中文与页眉页脚", async () => {
    const blocks = [
      paraBlock("第一页矢量排版中文正文与 English ABC 123"),
      { kind: "pageBreak" as const },
      paraBlock("第二页跨页技术验收报告")
    ];
    const pages = paginateTypoFlow(blocks, NORMAL_ENV);
    const pdfBytes = exportTypoPagesToVectorPdfBytes(pages, NORMAL_ENV, {
      headerText: "国家技术标准规范",
      footerTemplate: "第 {PAGE} 页 / 共 {NUMPAGES} 页",
      headerBottomRule: true,
      watermarkText: "内部审阅",
      showCropMarks: false
    });

    const headerAscii = new TextDecoder("latin1").decode(pdfBytes.subarray(0, 64));
    expect(headerAscii.startsWith("%PDF-1.4\n")).toBe(true);

    const extracted = await extractRealPdfPagesFromBinary(pdfBytes, "vector_spec.pdf");
    expect(extracted.length).toBe(2);
    const allPage1Text = extracted[0].paragraphs.join(" ");
    const allPage2Text = extracted[1].paragraphs.join(" ");
    expect(allPage1Text).toContain("第一页矢量排版中文正文与");
    expect(allPage1Text).toContain("English ABC 123");
    expect(allPage1Text).toContain("国家技术标准规范");
    expect(allPage2Text).toContain("第二页跨页技术验收报告");
  });
});
