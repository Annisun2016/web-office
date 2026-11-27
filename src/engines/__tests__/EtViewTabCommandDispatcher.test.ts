import { describe, it, expect, beforeEach } from "vitest";
import {
  EtViewTabCommandDispatcher,
  IEtSheetViewContext
} from "../EtViewTabCommandDispatcher";

describe("EtViewTabCommandDispatcher - CT_View 视图选项卡全量命令派发", () => {
  let ctx: IEtSheetViewContext;

  beforeEach(() => {
    ctx = {
      viewMode: "normal",
      isEyeProtectionMode: false,
      isReadingHighlight: false,
      isFullScreen: false,
      showFormulaBar: true,
      showGridlines: true,
      showHeadings: true,
      showTaskPane: false,
      zoomPercent: 100,
      freezeState: {
        frozenRow: 0,
        frozenCol: 0,
        splitPanes: false
      },
      windowArrangement: "tiled",
      syncScroll: false,
      windowCount: 1,
      selectedCoord: "C4",
      selectionCoords: ["C4", "C4"],
      activeSheetName: "Sheet1"
    };
  });

  describe("工作簿视图模式 (Normal, PageBreakPreview, EyeProtection, ReadingLayout, FullScreen)", () => {
    it("正确切换视图模式与护眼/高亮/全屏", () => {
      EtViewTabCommandDispatcher.dispatch(ctx, "PageBreakPreviewInViewTab");
      expect(ctx.viewMode).toBe("pageBreak");

      EtViewTabCommandDispatcher.dispatch(ctx, "Normal");
      expect(ctx.viewMode).toBe("normal");

      EtViewTabCommandDispatcher.dispatch(ctx, "ProtectEyesInViewTab");
      expect(ctx.isEyeProtectionMode).toBe(true);

      EtViewTabCommandDispatcher.dispatch(ctx, "ReadingLayoutAndColor");
      expect(ctx.isReadingHighlight).toBe(true);

      EtViewTabCommandDispatcher.dispatch(ctx, "RB_FullScreenModeOnMenu");
      expect(ctx.isFullScreen).toBe(true);
    });
  });

  describe("显示与隐藏元素 (编辑栏/网格线/行号列标/任务窗格)", () => {
    it("正确切换编辑栏、网格线与行号列标显示开关", () => {
      EtViewTabCommandDispatcher.dispatch(ctx, "ViewFormulaBar");
      expect(ctx.showFormulaBar).toBe(false);

      EtViewTabCommandDispatcher.dispatch(ctx, "GridlinesExcel");
      expect(ctx.showGridlines).toBe(false);

      EtViewTabCommandDispatcher.dispatch(ctx, "ViewHeadings");
      expect(ctx.showHeadings).toBe(false);

      EtViewTabCommandDispatcher.dispatch(ctx, "ShowOrHideTaskPane");
      expect(ctx.showTaskPane).toBe(true);
    });
  });

  describe("缩放比例 (ZoomDialog, ZoomFixed100)", () => {
    it("正确设置自定义缩放与恢复100%", () => {
      EtViewTabCommandDispatcher.dispatch(ctx, "ZoomDialog", "150");
      expect(ctx.zoomPercent).toBe(150);

      EtViewTabCommandDispatcher.dispatch(ctx, "ZoomFixed100");
      expect(ctx.zoomPercent).toBe(100);
    });
  });

  describe("窗口管理 (冻结窗格/拆分/新建窗口/重排/并排比较/同步滚动)", () => {
    it("正确冻结首行、首列与选区当前单元格", () => {
      EtViewTabCommandDispatcher.dispatch(ctx, "rFreezeOptionsInView", "topRow");
      expect(ctx.freezeState.frozenRow).toBe(1);
      expect(ctx.freezeState.frozenCol).toBe(0);

      EtViewTabCommandDispatcher.dispatch(ctx, "rFreezeOptionsInView", "firstCol");
      expect(ctx.freezeState.frozenRow).toBe(0);
      expect(ctx.freezeState.frozenCol).toBe(1);

      EtViewTabCommandDispatcher.dispatch(ctx, "rFreezeOptionsInView");
      expect(ctx.freezeState.frozenRow).toBe(4); // C4 -> 1-based row 4
      expect(ctx.freezeState.frozenCol).toBe(2); // C4 -> 0-based col 2

      EtViewTabCommandDispatcher.dispatch(ctx, "rFreezeOptionsInView", "unfreeze");
      expect(ctx.freezeState.frozenRow).toBe(0);
      expect(ctx.freezeState.frozenCol).toBe(0);
    });

    it("正确拆分窗口与新建窗口", () => {
      EtViewTabCommandDispatcher.dispatch(ctx, "rSplitPanes");
      expect(ctx.freezeState.splitPanes).toBe(true);

      EtViewTabCommandDispatcher.dispatch(ctx, "rNewWindow");
      expect(ctx.windowCount).toBe(2);
    });

    it("正确配置并排比较与同步滚动", () => {
      EtViewTabCommandDispatcher.dispatch(ctx, "rCmpSideBySide");
      expect(ctx.windowArrangement).toBe("sideBySide");

      EtViewTabCommandDispatcher.dispatch(ctx, "rSyncScrollSideBySide");
      expect(ctx.syncScroll).toBe(true);

      EtViewTabCommandDispatcher.dispatch(ctx, "rWindowReset", "cascade");
      expect(ctx.windowArrangement).toBe("cascade");

      const rUnhide = EtViewTabCommandDispatcher.dispatch(ctx, "rUnhideWindow");
      expect(rUnhide).toBe(true);
    });
  });

  describe("多维表表单视图与甘特视图", () => {
    it("正确切换表单视图与甘特视图", () => {
      EtViewTabCommandDispatcher.dispatch(ctx, "DbFormView");
      expect(ctx.viewMode).toBe("form");

      EtViewTabCommandDispatcher.dispatch(ctx, "DbGantView");
      expect(ctx.viewMode).toBe("gantt");
    });
  });
});
