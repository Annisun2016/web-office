/**
 * 电子表格 (ET) 插入选项卡 (CT_Insert) 全量命令派发器
 * 对齐 dist/shell_bundle.json 中 CT_Insert 8 个功能组 40 个控件
 * 数据透视表、推荐图表族、浮动对象(形状/图片/文本框)、迷你图、超链接与媒体附件
 */

import { isEnglishLocale } from "../i18n";
import { EtSparseMatrixEngine } from "./EtSparseMatrixEngine";
import {
  EtCellAtomVariety,
  IEtHyperlinkAtom,
  IEtSparklineAtom
} from "./EtCellAtomVariety";
import { parseCellCoordString } from "./EtFormulaEvaluator";

export interface IEtInsertedShape {
  id: string;
  type: "rect" | "circle" | "arrow" | "textbox" | "wordart" | "picture" | "icon" | "flowchart" | "mindmap";
  anchorCoord: string;
  title: string;
  payload?: string;
}

export interface IEtInsertedChart {
  id: string;
  type: "column" | "bar" | "line" | "pie" | "scatter" | "dashboard";
  dataRange: string;
  title: string;
}

export interface IEtInsertedPivotTable {
  id: string;
  sourceRange: string;
  targetCoord: string;
  name: string;
}

export interface IEtInsertedTable {
  id: string;
  range: string;
  displayName: string;
  hasHeaderRow: boolean;
}

export interface IEtSheetInsertContext {
  matrix: EtSparseMatrixEngine;
  varietyStorage: EtCellAtomVariety;
  shapes: IEtInsertedShape[];
  charts: IEtInsertedChart[];
  pivotTables: IEtInsertedPivotTable[];
  tables: IEtInsertedTable[];
  selectedCoord: string;
  selectionCoords: string[];
  activeSheetName: string;
  watermarkText?: string;
}

export class EtInsertTabCommandDispatcher {
  public static dispatch(
    ctx: IEtSheetInsertContext,
    cmdId: string,
    payloadValue?: string
  ): boolean {
    const norm = cmdId.toLowerCase();
    if (this.isTableGroupCommand(norm)) {
      return this.handleTableGroup(ctx, norm, payloadValue);
    }
    if (this.isCommonObjectCommand(norm)) {
      return this.handleCommonObjectGroup(ctx, norm, payloadValue);
    }
    if (this.isChartCommand(norm)) {
      return this.handleChartGroup(ctx, norm, payloadValue);
    }
    if (this.isSparklineOrLink(norm)) {
      return this.handleSparklineAndLink(ctx, norm, payloadValue);
    }
    if (this.isSymbolOrMedia(norm)) {
      return this.handleSymbolAndMedia(ctx, norm, payloadValue);
    }
    return this.handleMoreObjects(ctx, norm, payloadValue);
  }

  private static isTableGroupCommand(id: string): boolean {
    return id.includes("pivottable") || id.includes("pivotchart") || id === "inserttable";
  }

  private static isCommonObjectCommand(id: string): boolean {
    return (
      id.includes("picture") ||
      id.includes("document") ||
      id.includes("watermark") ||
      id.includes("screengrab") ||
      id.includes("shape") ||
      id.includes("icon") ||
      id.includes("wordart") ||
      id.includes("clipart") ||
      id.includes("textbox") ||
      id.includes("processon")
    );
  }

  private static isChartCommand(id: string): boolean {
    return id.includes("chart") || id.includes("dashboard");
  }

  private static isSparklineOrLink(id: string): boolean {
    return id.includes("sparks") || id.includes("hyperlink");
  }

  private static isSymbolOrMedia(id: string): boolean {
    return (
      id.includes("equation") ||
      id.includes("symbol") ||
      id.includes("sound") ||
      id.includes("movie")
    );
  }

  private static handleTableGroup(
    ctx: IEtSheetInsertContext,
    id: string,
    payload?: string
  ): boolean {
    const en = isEnglishLocale();
    if (id === "pivottableinsert" || id.includes("pivottable")) {
      const sourceRange = payload || this.resolveSelectionRange(ctx);
      ctx.pivotTables.push({
        id: `pivot_${Date.now()}_${ctx.pivotTables.length + 1}`,
        sourceRange,
        targetCoord: ctx.selectedCoord,
        name: en ? `PivotTable${ctx.pivotTables.length + 1}` : `数据透视表${ctx.pivotTables.length + 1}`
      });
      return true;
    }
    if (id.includes("pivotchart")) {
      const sourceRange = payload || this.resolveSelectionRange(ctx);
      ctx.charts.push({
        id: `chart_pivot_${Date.now()}`,
        type: "column",
        dataRange: sourceRange,
        title: en ? "PivotChart" : "数据透视图"
      });
      return true;
    }
    if (id === "inserttable") {
      const range = payload || this.resolveSelectionRange(ctx);
      ctx.tables.push({
        id: `tbl_${Date.now()}_${ctx.tables.length + 1}`,
        range,
        displayName: en ? `Table${ctx.tables.length + 1}` : `表${ctx.tables.length + 1}`,
        hasHeaderRow: true
      });
      return true;
    }
    return false;
  }

  private static handleCommonObjectGroup(
    ctx: IEtSheetInsertContext,
    id: string,
    payload?: string
  ): boolean {
    if (id.includes("watermark")) {
      ctx.watermarkText = payload || (isEnglishLocale() ? "CONFIDENTIAL" : "CONFIDENTIAL 机密");
      return true;
    }
    const shapeType = this.resolveShapeType(id);
    ctx.shapes.push({
      id: `shape_${Date.now()}_${ctx.shapes.length + 1}`,
      type: shapeType,
      anchorCoord: ctx.selectedCoord,
      title: payload || shapeType,
      payload
    });
    return true;
  }

  private static resolveShapeType(id: string): IEtInsertedShape["type"] {
    if (id.includes("picture") || id.includes("screengrab") || id.includes("clipart")) {
      return "picture";
    }
    if (id.includes("textbox")) return "textbox";
    if (id.includes("wordart")) return "wordart";
    if (id.includes("icon")) return "icon";
    if (id.includes("processonflow")) return "flowchart";
    if (id.includes("processonmind")) return "mindmap";
    return "rect";
  }

  private static handleChartGroup(
    ctx: IEtSheetInsertContext,
    id: string,
    payload?: string
  ): boolean {
    const range = payload || this.resolveSelectionRange(ctx);
    let chartType: IEtInsertedChart["type"] = "column";
    if (id.includes("bar")) chartType = "bar";
    else if (id.includes("line")) chartType = "line";
    else if (id.includes("pie")) chartType = "pie";
    else if (id.includes("scatter")) chartType = "scatter";
    else if (id.includes("dashboard")) chartType = "dashboard";

    ctx.charts.push({
      id: `chart_${Date.now()}_${ctx.charts.length + 1}`,
      type: chartType,
      dataRange: range,
      title: payload || (isEnglishLocale() ? `${chartType.toUpperCase()} Chart` : `${chartType.toUpperCase()} 图表`)
    });
    return true;
  }

  private static handleSparklineAndLink(
    ctx: IEtSheetInsertContext,
    id: string,
    payload?: string
  ): boolean {
    const coord = parseCellCoordString(ctx.selectedCoord);
    if (!coord) return false;
    if (id.includes("sparks")) {
      const sparkAtom: IEtSparklineAtom = {
        type: payload === "column" ? "column" : payload === "win_loss" ? "win_loss" : "line",
        sourceRange: payload || this.resolveSelectionRange(ctx)
      };
      ctx.varietyStorage.setSparkline(coord.row, coord.col, sparkAtom);
      return true;
    }
    if (id.includes("hyperlink")) {
      const linkAtom: IEtHyperlinkAtom = {
        target: payload || "https://example.com",
        tooltip: isEnglishLocale() ? "Hyperlink Reference" : "超链接引用"
      };
      ctx.varietyStorage.setHyperlink(coord.row, coord.col, linkAtom);
      return true;
    }
    return false;
  }

  private static handleSymbolAndMedia(
    ctx: IEtSheetInsertContext,
    id: string,
    payload?: string
  ): boolean {
    const coord = parseCellCoordString(ctx.selectedCoord);
    if (!coord) return false;
    if (id.includes("equation") || id.includes("symbol")) {
      const symbolText = payload || "∑";
      ctx.matrix.setCell(coord.row, coord.col, {
        value: symbolText,
        formattedText: symbolText
      });
      return true;
    }
    if (id.includes("sound") || id.includes("movie")) {
      const en = isEnglishLocale();
      ctx.shapes.push({
        id: `media_${Date.now()}_${ctx.shapes.length + 1}`,
        type: "rect",
        anchorCoord: ctx.selectedCoord,
        title: id.includes("sound") ? (en ? "Audio Media Object" : "音频媒体对象") : (en ? "Video Media Object" : "视频多媒体对象"),
        payload
      });
      return true;
    }
    return false;
  }

  private static handleMoreObjects(
    ctx: IEtSheetInsertContext,
    id: string,
    payload?: string
  ): boolean {
    if (
      id.includes("appendix") ||
      id.includes("formstoolbox") ||
      id.includes("camera") ||
      id.includes("docerresource") ||
      id.includes("complexobj")
    ) {
      ctx.shapes.push({
        id: `obj_${Date.now()}_${ctx.shapes.length + 1}`,
        type: "rect",
        anchorCoord: ctx.selectedCoord,
        title: isEnglishLocale() ? `Extended Object: ${id}` : `扩展对象: ${id}`,
        payload
      });
      return true;
    }
    return false;
  }

  private static resolveSelectionRange(ctx: IEtSheetInsertContext): string {
    if (ctx.selectionCoords.length > 1) {
      return `${ctx.selectionCoords[0]}:${ctx.selectionCoords[ctx.selectionCoords.length - 1]}`;
    }
    return `${ctx.selectedCoord}:${ctx.selectedCoord}`;
  }
}
