import { describe, expect, it } from "vitest";
import { isExcludedHardwareOrPluginId } from "../WriterCommandStatus";
import { resolveWriterChartTypeByCmd } from "../WoWriterCanvas";
import { layoutTypoParagraph, paginateTypoFlow } from "../typo";
import { NORMAL_ENV, para, paraBlock, repeatBlocks } from "../typo/__tests__/fixtures";

describe("Stage P1: 伪离线 / 外部客户端 / 在线商城 / 增值发票入口过滤验证", () => {
  it("准确剔除录屏器、在线设计商城、电子发票与在线图表子项，保留离线文档主题", () => {
    expect(isExcludedHardwareOrPluginId("ScreenRecorder")).toBe(true);
    expect(isExcludedHardwareOrPluginId("ScreenRecording")).toBe(true);
    expect(isExcludedHardwareOrPluginId("moredesign")).toBe(true);
    expect(isExcludedHardwareOrPluginId("OnlineChart")).toBe(true);
    expect(isExcludedHardwareOrPluginId("kbillmgr_convertab_new")).toBe(true);
    expect(isExcludedHardwareOrPluginId("kbillprintv2_invoicetab")).toBe(true);
    expect(isExcludedHardwareOrPluginId("SpecialFunc_PDFZZ_ElectronicInvoicePrint")).toBe(true);
    expect(isExcludedHardwareOrPluginId("InsertOnlinePictureFromFileInInsertTab")).toBe(true);
    expect(isExcludedHardwareOrPluginId("OnlineTypeQuickChartColumn")).toBe(true);
    expect(isExcludedHardwareOrPluginId("OnlineDocumentTheme")).toBe(false);
    expect(isExcludedHardwareOrPluginId("OnlineDocumentThemeEffect")).toBe(false);
  });
});

describe("Stage P5: Writer 图表全子类型变体映射与 Normal.dotm 2.5 节排版基线核验", () => {
  it("所有图表子类型命令变体均准确映射到 10 种本地 SVG 图表类型", () => {
    expect(resolveWriterChartTypeByCmd("chartclusteredcolumn")).toBe("column");
    expect(resolveWriterChartTypeByCmd("chartstackedbar")).toBe("bar");
    expect(resolveWriterChartTypeByCmd("chartdoughnut")).toBe("pie");
    expect(resolveWriterChartTypeByCmd("chartstackedarea")).toBe("area");
    expect(resolveWriterChartTypeByCmd("chartsmoothline")).toBe("line");
    expect(resolveWriterChartTypeByCmd("chartscattermarkers")).toBe("scatter");
    expect(resolveWriterChartTypeByCmd("chartbubble3d")).toBe("bubble");
    expect(resolveWriterChartTypeByCmd("chartradarfilled")).toBe("radar");
    expect(resolveWriterChartTypeByCmd("chartcombo")).toBe("combination");
    expect(resolveWriterChartTypeByCmd("chartstockohlc")).toBe("stock");
    expect(resolveWriterChartTypeByCmd("addgridline")).toBeNull();
    expect(resolveWriterChartTypeByCmd("addtrendline")).toBeNull();
    expect(resolveWriterChartTypeByCmd("adderrorbar")).toBeNull();
  });

  it("核验 00-master-plan 2.5 节全部排版基线：中西文 1/4 字宽间距、1.5 倍行距、行首标点不挤压与分页段前", () => {
    const mixedLine = layoutTypoParagraph(para("中A", { jc: "left" }), NORMAL_ENV).lines[0];
    const gapTw = mixedLine.glyphs[1].xTw - (mixedLine.glyphs[0].xTw + mixedLine.glyphs[0].widthTw);
    expect(gapTw).toBe(52.5);

    const line15 = layoutTypoParagraph(para("测试多倍行距", { lineValue: 360 }), NORMAL_ENV).lines[0];
    expect(line15.heightTw).toBe(468);

    const openPunctCompressed = layoutTypoParagraph(para("《中文", { jc: "left" }), NORMAL_ENV).lines[0];
    expect(openPunctCompressed.glyphs[0].widthTw).toBe(105);
    expect(openPunctCompressed.glyphs[0].drawOffsetTw).toBe(-105);
    const openPunctRaw = layoutTypoParagraph(
      para("《中文", { jc: "left" }),
      { ...NORMAL_ENV, settings: { ...NORMAL_ENV.settings, compressPunctuation: false } }
    ).lines[0];
    expect(openPunctRaw.glyphs[0].widthTw).toBe(210);

    const pagesNat = paginateTypoFlow([...repeatBlocks(44), paraBlock("下页", { spacingBeforeTw: 240 })], NORMAL_ENV);
    expect(pagesNat[1].items[0].topTw).toBe(0);

    const pagesBrk = paginateTypoFlow(
      [paraBlock("首页"), { kind: "pageBreak" }, paraBlock("分页符后保留段前", { spacingBeforeTw: 240 })],
      NORMAL_ENV
    );
    expect(pagesBrk[1].items[0].topTw).toBe(240);
  });
});
