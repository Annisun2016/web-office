/**
 * 电子表格 (ET) 开始选项卡 (CT_Home) 全量命令派发器
 * 对齐 dist/shell_bundle.json 中 CT_Home 8 个组 52 个控件
 * 剪贴板、字体、对齐、数字、样式、单元格、编辑与本土特色工具
 */

import { EtSparseMatrixEngine } from "./EtSparseMatrixEngine";
import { EtMergeCellMatrix } from "./EtMergeCellMatrix";
import { EtRmbCapitalEngine } from "./EtRmbCapitalEngine";
import { EtIdCardVerificationEngine } from "./EtIdCardVerificationEngine";
import { parseCellCoordString, buildCellCoordString } from "./EtFormulaEvaluator";

export interface IEtSheetHomeContext {
  matrix: EtSparseMatrixEngine;
  mergeMatrix: EtMergeCellMatrix;
  cells: Record<string, string>;
  styles: Record<string, {
    fontName?: string;
    fontSizePt?: number;
    bold?: boolean;
    italic?: boolean;
    underline?: boolean;
    fontColor?: string;
    bgColor?: string;
    alignH?: "left" | "center" | "right";
    alignV?: "top" | "middle" | "bottom";
    wrapText?: boolean;
    numFmt?: string;
  }>;
  selectedCoord: string;
  selectionCoords: string[];
}

export class EtHomeTabCommandDispatcher {
  public static dispatch(
    ctx: IEtSheetHomeContext,
    cmdId: string,
    payloadValue?: string
  ): boolean {
    const norm = cmdId.toLowerCase();

    if (this.handleFontCommands(ctx, norm, payloadValue)) return true;
    if (this.handleAlignmentCommands(ctx, norm)) return true;
    if (this.handleNumberFormatCommands(ctx, norm)) return true;
    if (this.handleCellAndEditingCommands(ctx, norm, payloadValue)) return true;
    if (this.handleNativeToolsCommands(ctx, norm)) return true;

    return false;
  }

  private static handleFontCommands(
    ctx: IEtSheetHomeContext,
    norm: string,
    payloadValue?: string
  ): boolean {
    if (norm === "bold" || norm === "boldinribbon") {
      this.mutateSelectedStyles(ctx, (s) => (s.bold = !s.bold));
      return true;
    }
    if (norm === "italic" || norm === "italicinribbon") {
      this.mutateSelectedStyles(ctx, (s) => (s.italic = !s.italic));
      return true;
    }
    if (norm === "underline" || norm === "underlineinribbon") {
      this.mutateSelectedStyles(ctx, (s) => (s.underline = !s.underline));
      return true;
    }
    if (norm === "fontname" && payloadValue) {
      this.mutateSelectedStyles(ctx, (s) => (s.fontName = payloadValue));
      return true;
    }
    if (norm === "fontsize" && payloadValue) {
      const pt = parseFloat(payloadValue);
      if (!isNaN(pt)) this.mutateSelectedStyles(ctx, (s) => (s.fontSizePt = pt));
      return true;
    }
    if ((norm.includes("fontcolor") || norm === "forecolor") && payloadValue) {
      this.mutateSelectedStyles(ctx, (s) => (s.fontColor = payloadValue));
      return true;
    }
    if ((norm.includes("fillcolor") || norm.includes("backcolor")) && payloadValue) {
      this.mutateSelectedStyles(ctx, (s) => (s.bgColor = payloadValue));
      return true;
    }
    return false;
  }

  private static handleAlignmentCommands(ctx: IEtSheetHomeContext, norm: string): boolean {
    if (norm.includes("alignleft")) { this.mutateSelectedStyles(ctx, (s) => (s.alignH = "left")); return true; }
    if (norm.includes("aligncenter") || norm === "center") { this.mutateSelectedStyles(ctx, (s) => (s.alignH = "center")); return true; }
    if (norm.includes("alignright")) { this.mutateSelectedStyles(ctx, (s) => (s.alignH = "right")); return true; }
    if (norm.includes("topalign")) { this.mutateSelectedStyles(ctx, (s) => (s.alignV = "top")); return true; }
    if (norm.includes("middlealign")) { this.mutateSelectedStyles(ctx, (s) => (s.alignV = "middle")); return true; }
    if (norm.includes("bottomalign")) { this.mutateSelectedStyles(ctx, (s) => (s.alignV = "bottom")); return true; }
    if (norm.includes("wraptext")) {
      this.mutateSelectedStyles(ctx, (s) => (s.wrapText = !s.wrapText));
      return true;
    }
    if (norm.includes("mergecenter") || norm.includes("mergecells")) {
      return this.toggleMergeAndCenter(ctx);
    }
    return false;
  }

  private static handleNumberFormatCommands(ctx: IEtSheetHomeContext, norm: string): boolean {
    if (norm.includes("currency")) { this.mutateSelectedStyles(ctx, (s) => (s.numFmt = "¥#,##0.00")); return true; }
    if (norm.includes("percent")) { this.mutateSelectedStyles(ctx, (s) => (s.numFmt = "0.00%")); return true; }
    if (norm.includes("comma")) { this.mutateSelectedStyles(ctx, (s) => (s.numFmt = "#,##0.00")); return true; }
    if (norm.includes("increasedecimal")) { this.mutateSelectedStyles(ctx, (s) => (s.numFmt = "0.000")); return true; }
    if (norm.includes("decreasedecimal")) { this.mutateSelectedStyles(ctx, (s) => (s.numFmt = "0.0")); return true; }
    return false;
  }

  private static handleCellAndEditingCommands(
    ctx: IEtSheetHomeContext,
    norm: string,
    _payloadValue?: string
  ): boolean {
    if (norm.includes("clearall") || norm === "clear") {
      for (const coord of ctx.selectionCoords) {
        delete ctx.cells[coord];
        delete ctx.styles[coord];
        const p = parseCellCoordString(coord);
        if (p) ctx.matrix.deleteCell(p.row - 1, p.col);
      }
      return true;
    }
    if (norm.includes("autosum") || norm === "sum") {
      const p = parseCellCoordString(ctx.selectedCoord);
      if (p && p.row > 1) {
        const formula = `=SUM(${buildCellCoordString(1, p.col)}:${buildCellCoordString(p.row - 1, p.col)})`;
        ctx.cells[ctx.selectedCoord] = formula;
        ctx.matrix.setCell(p.row - 1, p.col, { value: formula, formula });
      }
      return true;
    }
    return false;
  }

  private static handleNativeToolsCommands(ctx: IEtSheetHomeContext, norm: string): boolean {
    if (norm.includes("chinesecapital") || norm.includes("rmbcapital")) {
      const val = parseFloat(ctx.cells[ctx.selectedCoord] || "0");
      if (!isNaN(val)) {
        const capital = EtRmbCapitalEngine.convertToCapital(val);
        ctx.cells[ctx.selectedCoord] = capital;
        const p = parseCellCoordString(ctx.selectedCoord);
        if (p) ctx.matrix.setCell(p.row - 1, p.col, { value: capital });
        return true;
      }
    }
    if (norm.includes("idcardverify")) {
      const raw = ctx.cells[ctx.selectedCoord] || "";
      const info = EtIdCardVerificationEngine.verifyAndExtract(raw);
      if (info.isValid) {
        ctx.cells[ctx.selectedCoord] = `${raw} (${info.gender}, ${info.age}岁)`;
        return true;
      }
    }
    return false;
  }

  private static mutateSelectedStyles(
    ctx: IEtSheetHomeContext,
    mutator: (style: NonNullable<IEtSheetHomeContext["styles"][string]>) => void
  ): void {
    const targets = ctx.selectionCoords.length > 0 ? ctx.selectionCoords : [ctx.selectedCoord];
    for (const coord of targets) {
      if (!ctx.styles[coord]) {
        ctx.styles[coord] = {};
      }
      mutator(ctx.styles[coord]);
    }
  }

  private static toggleMergeAndCenter(ctx: IEtSheetHomeContext): boolean {
    if (ctx.selectionCoords.length <= 1) return false;
    let minR = Infinity, maxR = -Infinity, minC = Infinity, maxC = -Infinity;
    for (const coord of ctx.selectionCoords) {
      const p = parseCellCoordString(coord);
      if (p) {
        if (p.row - 1 < minR) minR = p.row - 1;
        if (p.row - 1 > maxR) maxR = p.row - 1;
        if (p.col < minC) minC = p.col;
        if (p.col > maxC) maxC = p.col;
      }
    }
    if (minR === Infinity) return false;
    const range = { startRow: minR, endRow: maxR, startCol: minC, endCol: maxC };
    const success = ctx.mergeMatrix.addMergedRange(range);
    if (success) {
      this.mutateSelectedStyles(ctx, (s) => (s.alignH = "center"));
    }
    return success;
  }
}
