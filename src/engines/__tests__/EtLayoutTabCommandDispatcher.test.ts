import { describe, it, expect, beforeEach } from "vitest";
import {
  EtLayoutTabCommandDispatcher,
  IEtSheetLayoutContext
} from "../EtLayoutTabCommandDispatcher";

describe("EtLayoutTabCommandDispatcher - CT_Layout 页面布局选项卡全量命令派发", () => {
  let ctx: IEtSheetLayoutContext;

  beforeEach(() => {
    ctx = {
      activeSheetName: "Sheet1",
      selectedCoord: "A1",
      selectionCoords: ["A1", "H50"],
      layout: {
        orientation: "portrait",
        pageSize: "A4",
        margins: { topCm: 1.91, bottomCm: 1.91, leftCm: 1.78, rightCm: 1.78, headerCm: 0.76, footerCm: 0.76 },
        pageZoomPercent: 100,
        printGridlines: false,
        printHeadings: false,
        showGridlines: true,
        showHeadings: true
      },
      pagination: {
        pageBreakPreview: false,
        showPageBreaks: false,
        horizontalPageBreaks: [],
        verticalPageBreaks: []
      },
      theme: {
        themeName: "Office"
      },
      isPreviewingPrint: false,
      smartOrganizeTriggered: false
    };
  });

  describe("打印设置组 (PrintPreview, Margins, Orientation, Size, Area, Zoom, Title, Headings)", () => {
    it("正确切换打印预览状态", () => {
      const res = EtLayoutTabCommandDispatcher.dispatch(ctx, "PrintPreview");
      expect(res).toBe(true);
      expect(ctx.isPreviewingPrint).toBe(true);

      EtLayoutTabCommandDispatcher.dispatch(ctx, "PrintPreview");
      expect(ctx.isPreviewingPrint).toBe(false);
    });

    it("正确设置页边距、纸张方向与大小", () => {
      EtLayoutTabCommandDispatcher.dispatch(ctx, "Margins", "wide");
      expect(ctx.layout.margins.leftCm).toBe(2.54);

      EtLayoutTabCommandDispatcher.dispatch(ctx, "Margins", "narrow");
      expect(ctx.layout.margins.leftCm).toBe(1.27);

      EtLayoutTabCommandDispatcher.dispatch(ctx, "PageOrientation", "landscape");
      expect(ctx.layout.orientation).toBe("landscape");

      EtLayoutTabCommandDispatcher.dispatch(ctx, "PageSize", "A3");
      expect(ctx.layout.pageSize).toBe("A3");
    });

    it("正确设置打印区域、缩放比例与打印标题", () => {
      EtLayoutTabCommandDispatcher.dispatch(ctx, "m_SetPrintArea");
      expect(ctx.layout.printArea).toBe("A1:H50");

      EtLayoutTabCommandDispatcher.dispatch(ctx, "m_PageZoom", "85");
      expect(ctx.layout.pageZoomPercent).toBe(85);

      EtLayoutTabCommandDispatcher.dispatch(ctx, "PrintTitle", "$1:$2");
      expect(ctx.layout.printTitles?.rowsRepeat).toBe("$1:$2");

      EtLayoutTabCommandDispatcher.dispatch(ctx, "PrintHeaderFooter", "机密报表");
      expect(ctx.layout.headerFooter?.headerCenter).toBe("机密报表");
    });

    it("正确切换打印网格线与行号列标", () => {
      expect(ctx.layout.printGridlines).toBe(false);
      EtLayoutTabCommandDispatcher.dispatch(ctx, "PrintGridlines");
      expect(ctx.layout.printGridlines).toBe(true);

      expect(ctx.layout.printHeadings).toBe(false);
      EtLayoutTabCommandDispatcher.dispatch(ctx, "PrintHeadings");
      expect(ctx.layout.printHeadings).toBe(true);
    });
  });

  describe("分页设置组 (PagePreviewSwitch, ViewPageBreak, Breaks)", () => {
    it("正确切换分页预览与显示分页符", () => {
      EtLayoutTabCommandDispatcher.dispatch(ctx, "PagePreviewSwitch");
      expect(ctx.pagination.pageBreakPreview).toBe(true);

      EtLayoutTabCommandDispatcher.dispatch(ctx, "ViewPageBreak");
      expect(ctx.pagination.showPageBreaks).toBe(true);
    });

    it("正确插入水平分页符", () => {
      EtLayoutTabCommandDispatcher.dispatch(ctx, "m_Breaks", "25");
      expect(ctx.pagination.horizontalPageBreaks).toContain(25);
    });
  });

  describe("主题组与智能整理 (ThemesTotal, SheetBackground, Watermark, SmartOrganize)", () => {
    it("正确配置主题名称、背景图与水印", () => {
      EtLayoutTabCommandDispatcher.dispatch(ctx, "ThemesTotal", "商务深蓝");
      expect(ctx.theme.themeName).toBe("商务深蓝");

      EtLayoutTabCommandDispatcher.dispatch(ctx, "SheetBackground", "https://img.office.cn/bg.png");
      expect(ctx.theme.backgroundImageUrl).toBe("https://img.office.cn/bg.png");

      EtLayoutTabCommandDispatcher.dispatch(ctx, "EtWaterMarkMenu", "内部评审");
      expect(ctx.theme.watermarkText).toBe("内部评审");
    });

    it("正确触发智能整理并调整打印版式", () => {
      const res = EtLayoutTabCommandDispatcher.dispatch(ctx, "LayoutSmartOrganize");
      expect(res).toBe(true);
      expect(ctx.smartOrganizeTriggered).toBe(true);
      expect(ctx.layout.orientation).toBe("landscape");
      expect(ctx.layout.printGridlines).toBe(true);
    });

    it("正确响应详细设置指令", () => {
      const res = EtLayoutTabCommandDispatcher.dispatch(ctx, "DetailedSettingsList_Layout");
      expect(res).toBe(true);
    });
  });
});
