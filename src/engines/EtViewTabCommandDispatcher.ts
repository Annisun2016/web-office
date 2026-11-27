/**
 * 电子表格 (ET) 视图选项卡 (CT_View) 全量命令派发器
 * 对齐 dist/shell_bundle.json 中 CT_View 5 个功能组 21 个控件
 * 视口视图模式、显示元素切换、缩放比例、冻结/拆分/并排窗口以及多维表甘特视图
 */

import { parseCellCoordString } from "./EtFormulaEvaluator";

export type EtSheetViewMode = "normal" | "pageBreak" | "form" | "gantt";
export type EtWindowArrangement = "tiled" | "horizontal" | "vertical" | "cascade" | "sideBySide";

export interface IEtFreezeState {
  frozenRow: number;
  frozenCol: number;
  splitPanes: boolean;
}

export interface IEtSheetViewContext {
  viewMode: EtSheetViewMode;
  isEyeProtectionMode: boolean;
  isReadingHighlight: boolean;
  isFullScreen: boolean;
  showFormulaBar: boolean;
  showGridlines: boolean;
  showHeadings: boolean;
  showTaskPane: boolean;
  zoomPercent: number;
  freezeState: IEtFreezeState;
  windowArrangement: EtWindowArrangement;
  syncScroll: boolean;
  windowCount: number;
  selectedCoord: string;
  selectionCoords: string[];
  activeSheetName: string;
}

export class EtViewTabCommandDispatcher {
  public static dispatch(
    ctx: IEtSheetViewContext,
    cmdId: string,
    payloadValue?: string
  ): boolean {
    const norm = cmdId.toLowerCase();
    if (this.isWorkbookViewCommand(norm)) {
      return this.handleWorkbookView(ctx, norm, payloadValue);
    }
    if (this.isShowHideCommand(norm)) {
      return this.handleShowHide(ctx, norm, payloadValue);
    }
    if (this.isZoomCommand(norm)) {
      return this.handleZoom(ctx, norm, payloadValue);
    }
    if (this.isWindowCommand(norm)) {
      return this.handleWindow(ctx, norm, payloadValue);
    }
    return this.handleDatabaseView(ctx, norm, payloadValue);
  }

  private static isWorkbookViewCommand(id: string): boolean {
    return (
      id.includes("normal") ||
      id.includes("pagebreakpreview") ||
      id.includes("protecteyes") ||
      id.includes("readinglayout") ||
      id.includes("fullscreen")
    );
  }

  private static isShowHideCommand(id: string): boolean {
    return (
      id.includes("viewformulabar") ||
      id.includes("gridlinesexcel") ||
      id.includes("viewheadings") ||
      id.includes("showorhide")
    );
  }

  private static isZoomCommand(id: string): boolean {
    return id.includes("zoom");
  }

  private static isWindowCommand(id: string): boolean {
    return (
      id.includes("freeze") ||
      id.includes("windowreset") ||
      id.includes("splitpanes") ||
      id.includes("newwindow") ||
      id.includes("unhidewindow") ||
      id.includes("cmpsidebyside") ||
      id.includes("syncscrollsidebyside") ||
      id.includes("resetpositionsidebyside")
    );
  }

  private static handleWorkbookView(
    ctx: IEtSheetViewContext,
    id: string,
    _payload?: string
  ): boolean {
    if (id === "normal") {
      ctx.viewMode = "normal";
      return true;
    }
    if (id.includes("pagebreakpreview")) {
      ctx.viewMode = "pageBreak";
      return true;
    }
    if (id.includes("protecteyes")) {
      ctx.isEyeProtectionMode = !ctx.isEyeProtectionMode;
      return true;
    }
    if (id.includes("readinglayout")) {
      ctx.isReadingHighlight = !ctx.isReadingHighlight;
      return true;
    }
    if (id.includes("fullscreen")) {
      ctx.isFullScreen = !ctx.isFullScreen;
      return true;
    }
    return false;
  }

  private static handleShowHide(
    ctx: IEtSheetViewContext,
    id: string,
    payload?: string
  ): boolean {
    if (id.includes("viewformulabar")) {
      ctx.showFormulaBar = payload !== undefined ? payload === "true" : !ctx.showFormulaBar;
      return true;
    }
    if (id.includes("gridlinesexcel")) {
      ctx.showGridlines = payload !== undefined ? payload === "true" : !ctx.showGridlines;
      return true;
    }
    if (id.includes("viewheadings")) {
      ctx.showHeadings = payload !== undefined ? payload === "true" : !ctx.showHeadings;
      return true;
    }
    if (id.includes("showorhide")) {
      ctx.showTaskPane = payload !== undefined ? payload === "true" : !ctx.showTaskPane;
      return true;
    }
    return false;
  }

  private static handleZoom(
    ctx: IEtSheetViewContext,
    id: string,
    payload?: string
  ): boolean {
    if (id.includes("zoomfixed100")) {
      ctx.zoomPercent = 100;
      return true;
    }
    if (id.includes("zoomdialog") || id.includes("zoom")) {
      const parsed = parseInt(payload || "100", 10);
      ctx.zoomPercent = isNaN(parsed) ? 100 : Math.min(400, Math.max(10, parsed));
      return true;
    }
    return false;
  }

  private static handleWindow(
    ctx: IEtSheetViewContext,
    id: string,
    payload?: string
  ): boolean {
    if (id.includes("freeze")) {
      return this.applyFreezeOptions(ctx, payload, id);
    }
    if (id.includes("splitpanes")) {
      ctx.freezeState.splitPanes = !ctx.freezeState.splitPanes;
      return true;
    }
    if (id.includes("newwindow")) {
      ctx.windowCount += 1;
      return true;
    }
    return this.handleWindowArrangement(ctx, id, payload);
  }

  private static applyFreezeOptions(
    ctx: IEtSheetViewContext,
    payload?: string,
    cmdNorm = ""
  ): boolean {
    const head = ((payload ?? "") || cmdNorm).split("|")[0].trim().toLowerCase();
    if (head === "unfreeze" || head === "runfreezepanes" || head.includes("unfreeze") || cmdNorm.includes("unfreeze")) {
      ctx.freezeState.frozenRow = 0;
      ctx.freezeState.frozenCol = 0;
      return true;
    }
    if (head === "toprow" || head === "rfreezetoprow" || head === "rfreezehead" || head === "freezehead" || head.includes("toprow") || head.includes("freezehead") || cmdNorm.includes("freezetoprow") || cmdNorm.includes("freezehead")) {
      ctx.freezeState.frozenRow = 1;
      ctx.freezeState.frozenCol = 0;
      return true;
    }
    if (head === "firstcol" || head === "rfreezefirstcolumn" || head === "rfreezefirstcol" || head.includes("firstcol") || cmdNorm.includes("freezefirstcol")) {
      ctx.freezeState.frozenRow = 0;
      ctx.freezeState.frozenCol = 1;
      return true;
    }
    const coord = parseCellCoordString(ctx.selectedCoord);
    if (head === "rfreezerow" || head === "freezerow" || head.includes("freezerow")) {
      ctx.freezeState.frozenRow = coord ? coord.row : 1;
      ctx.freezeState.frozenCol = 0;
      return true;
    }
    if (head === "rfreezecolumn" || head === "freezecolumn" || head === "freezecol" || head.includes("freezecol")) {
      ctx.freezeState.frozenRow = 0;
      ctx.freezeState.frozenCol = coord ? coord.col : 1;
      return true;
    }
    ctx.freezeState.frozenRow = coord ? coord.row : 1;
    ctx.freezeState.frozenCol = coord ? coord.col : 1;
    return true;
  }

  private static handleWindowArrangement(
    ctx: IEtSheetViewContext,
    id: string,
    payload?: string
  ): boolean {
    if (id.includes("cmpsidebyside")) {
      ctx.windowArrangement = "sideBySide";
      return true;
    }
    if (id.includes("syncscrollsidebyside")) {
      ctx.syncScroll = !ctx.syncScroll;
      return true;
    }
    if (id.includes("windowreset") || id.includes("resetpositionsidebyside")) {
      ctx.windowArrangement = (payload as EtWindowArrangement) || "tiled";
      return true;
    }
    if (id.includes("unhidewindow")) {
      return true;
    }
    return false;
  }

  private static handleDatabaseView(
    ctx: IEtSheetViewContext,
    id: string,
    _payload?: string
  ): boolean {
    if (id.includes("dbformview")) {
      ctx.viewMode = "form";
      return true;
    }
    if (id.includes("dbgantview")) {
      ctx.viewMode = "gantt";
      return true;
    }
    return false;
  }
}
