/**
 * 电子表格 (ET) 页面布局选项卡 (CT_Layout) 全量命令派发器
 * 对齐 dist/shell_bundle.json 中 CT_Layout 5 个功能组 18 个控件
 * 打印设置、分页设置、工作表主题与背景水印、页面详细设置与智能整理
 */

export type PageOrientationType = "portrait" | "landscape";
export type PageSizeType = "A4" | "A3" | "Letter" | "Legal" | "B5";

export interface IPageMargins {
  topCm: number;
  bottomCm: number;
  leftCm: number;
  rightCm: number;
  headerCm: number;
  footerCm: number;
}

export interface IEtSheetLayoutSettings {
  orientation: PageOrientationType;
  pageSize: PageSizeType;
  margins: IPageMargins;
  printArea?: string;
  pageZoomPercent: number;
  printTitles?: {
    rowsRepeat?: string;
    colsRepeat?: string;
  };
  headerFooter?: {
    headerCenter?: string;
    footerCenter?: string;
  };
  printGridlines: boolean;
  printHeadings: boolean;
  showGridlines: boolean;
  showHeadings: boolean;
}

export interface IEtSheetPaginationSettings {
  pageBreakPreview: boolean;
  showPageBreaks: boolean;
  horizontalPageBreaks: number[];
  verticalPageBreaks: number[];
}

export interface IEtSheetThemeSettings {
  themeName: string;
  backgroundImageUrl?: string;
  watermarkText?: string;
}

export interface IEtSheetLayoutContext {
  activeSheetName: string;
  selectedCoord: string;
  selectionCoords: string[];
  layout: IEtSheetLayoutSettings;
  pagination: IEtSheetPaginationSettings;
  theme: IEtSheetThemeSettings;
  isPreviewingPrint: boolean;
  smartOrganizeTriggered: boolean;
}

export class EtLayoutTabCommandDispatcher {
  public static dispatch(
    ctx: IEtSheetLayoutContext,
    cmdId: string,
    payloadValue?: string
  ): boolean {
    const norm = cmdId.toLowerCase();
    if (this.isPageSetupCommand(norm)) {
      return this.handlePageSetup(ctx, norm, payloadValue);
    }
    if (this.isPaginationCommand(norm)) {
      return this.handlePagination(ctx, norm, payloadValue);
    }
    if (this.isThemeCommand(norm)) {
      return this.handleTheme(ctx, norm, payloadValue);
    }
    return this.handleAdvancedAndSmart(ctx, norm, payloadValue);
  }

  private static isPageSetupCommand(id: string): boolean {
    return (
      id.includes("printpreview") ||
      id.includes("margins") ||
      id.includes("pageorientation") ||
      id.includes("pagesize") ||
      id.includes("printarea") ||
      id.includes("pagezoom") ||
      id.includes("printtitle") ||
      id.includes("printheaderfooter") ||
      id.includes("printgridlines") ||
      id.includes("printheadings")
    );
  }

  private static isPaginationCommand(id: string): boolean {
    return (
      id.includes("pagepreviewswitch") ||
      id.includes("viewpagebreak") ||
      id.includes("breaks")
    );
  }

  private static isThemeCommand(id: string): boolean {
    return (
      id.includes("themes") ||
      id.includes("sheetbackground") ||
      id.includes("watermark")
    );
  }

  private static handlePageSetup(
    ctx: IEtSheetLayoutContext,
    id: string,
    payload?: string
  ): boolean {
    if (id.includes("printpreview")) {
      ctx.isPreviewingPrint = payload === "false" ? false : !ctx.isPreviewingPrint;
      return true;
    }
    if (id.includes("margins")) {
      return this.applyMargins(ctx, payload);
    }
    if (id.includes("pageorientation")) {
      ctx.layout.orientation = payload === "landscape" ? "landscape" : "portrait";
      return true;
    }
    if (id.includes("pagesize")) {
      ctx.layout.pageSize = (payload as PageSizeType) || "A4";
      return true;
    }
    return this.handlePrintAreaAndTitles(ctx, id, payload);
  }

  private static applyMargins(ctx: IEtSheetLayoutContext, payload?: string): boolean {
    if (payload === "wide") {
      ctx.layout.margins = { topCm: 2.54, bottomCm: 2.54, leftCm: 2.54, rightCm: 2.54, headerCm: 1.27, footerCm: 1.27 };
    } else if (payload === "narrow") {
      ctx.layout.margins = { topCm: 1.27, bottomCm: 1.27, leftCm: 1.27, rightCm: 1.27, headerCm: 0.76, footerCm: 0.76 };
    } else {
      ctx.layout.margins = { topCm: 1.91, bottomCm: 1.91, leftCm: 1.78, rightCm: 1.78, headerCm: 0.76, footerCm: 0.76 };
    }
    return true;
  }

  private static handlePrintAreaAndTitles(
    ctx: IEtSheetLayoutContext,
    id: string,
    payload?: string
  ): boolean {
    if (id.includes("printarea")) {
      ctx.layout.printArea = payload || this.resolveSelectionRange(ctx);
      return true;
    }
    if (id.includes("pagezoom")) {
      const zoom = parseInt(payload || "100", 10);
      ctx.layout.pageZoomPercent = isNaN(zoom) ? 100 : Math.min(400, Math.max(10, zoom));
      return true;
    }
    if (id.includes("printtitle")) {
      ctx.layout.printTitles = { rowsRepeat: payload || "$1:$1" };
      return true;
    }
    if (id.includes("printheaderfooter")) {
      ctx.layout.headerFooter = { headerCenter: payload || "&[Page] / &[Pages]" };
      return true;
    }
    return this.handlePrintToggles(ctx, id);
  }

  private static handlePrintToggles(
    ctx: IEtSheetLayoutContext,
    id: string
  ): boolean {
    if (id.includes("printgridlines")) {
      ctx.layout.printGridlines = !ctx.layout.printGridlines;
      return true;
    }
    if (id.includes("printheadings")) {
      ctx.layout.printHeadings = !ctx.layout.printHeadings;
      return true;
    }
    return false;
  }

  private static handlePagination(
    ctx: IEtSheetLayoutContext,
    id: string,
    payload?: string
  ): boolean {
    if (id.includes("pagepreviewswitch")) {
      ctx.pagination.pageBreakPreview = !ctx.pagination.pageBreakPreview;
      return true;
    }
    if (id.includes("viewpagebreak")) {
      ctx.pagination.showPageBreaks = !ctx.pagination.showPageBreaks;
      return true;
    }
    if (id.includes("breaks")) {
      const rowIdx = parseInt(payload || "10", 10);
      if (!ctx.pagination.horizontalPageBreaks.includes(rowIdx)) {
        ctx.pagination.horizontalPageBreaks.push(rowIdx);
      }
      return true;
    }
    return false;
  }

  private static handleTheme(
    ctx: IEtSheetLayoutContext,
    id: string,
    payload?: string
  ): boolean {
    if (id.includes("themes")) {
      ctx.theme.themeName = payload || "Web Office";
      return true;
    }
    if (id.includes("sheetbackground")) {
      ctx.theme.backgroundImageUrl = payload;
      return true;
    }
    if (id.includes("watermark")) {
      ctx.theme.watermarkText = payload || "内部资料 请勿外传";
      return true;
    }
    return false;
  }

  private static handleAdvancedAndSmart(
    ctx: IEtSheetLayoutContext,
    id: string,
    _payload?: string
  ): boolean {
    if (id.includes("layoutsmartorganize")) {
      ctx.smartOrganizeTriggered = true;
      ctx.layout.orientation = "landscape";
      ctx.layout.pageSize = "A4";
      ctx.layout.printGridlines = true;
      return true;
    }
    if (id.includes("settings")) {
      return true;
    }
    return false;
  }

  private static resolveSelectionRange(ctx: IEtSheetLayoutContext): string {
    if (ctx.selectionCoords.length > 1) {
      return `${ctx.selectionCoords[0]}:${ctx.selectionCoords[ctx.selectionCoords.length - 1]}`;
    }
    return `${ctx.selectedCoord}:${ctx.selectedCoord}`;
  }
}
