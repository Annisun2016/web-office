/**
 * 电子表格 (ET) 冻结窗格与 4 象限视口裁剪引擎
 * 对齐电子表格核心 KxEtView::FreezeInvisibleCheck 架构
 * 支持首行/首列/任意行列冻结拆分，视口可见性与重叠裁剪
 */

export interface IQuadrantRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface IFreezeConfig {
  freezeRows: number;
  freezeCols: number;
  rowHeights: readonly number[];
  colWidths: readonly number[];
}

export class EtFreezePanesEngine {
  private freezeRows = 0;
  private freezeCols = 0;

  public setFreeze(rows: number, cols: number): void {
    this.freezeRows = Math.max(0, rows);
    this.freezeCols = Math.max(0, cols);
  }

  public getFreeze(): { freezeRows: number; freezeCols: number } {
    return { freezeRows: this.freezeRows, freezeCols: this.freezeCols };
  }

  public isRowFrozen(row: number): boolean {
    return row < this.freezeRows;
  }

  public isColFrozen(col: number): boolean {
    return col < this.freezeCols;
  }

  public computeFrozenHeaderDimensions(
    rowHeights: readonly number[],
    colWidths: readonly number[]
  ): { frozenWidth: number; frozenHeight: number } {
    let frozenWidth = 0;
    for (let c = 0; c < this.freezeCols && c < colWidths.length; c += 1) {
      frozenWidth += colWidths[c];
    }
    let frozenHeight = 0;
    for (let r = 0; r < this.freezeRows && r < rowHeights.length; r += 1) {
      frozenHeight += rowHeights[r];
    }
    return { frozenWidth, frozenHeight };
  }

  public isCellInvisibleInScroll(
    row: number,
    col: number,
    scrollRowOffset: number,
    scrollColOffset: number
  ): boolean {
    // 冻结区域始终可见
    if (this.isRowFrozen(row) && this.isColFrozen(col)) {
      return false;
    }
    if (this.isRowFrozen(row)) {
      return col < scrollColOffset && !this.isColFrozen(col);
    }
    if (this.isColFrozen(col)) {
      return row < scrollRowOffset && !this.isRowFrozen(row);
    }
    return row < scrollRowOffset || col < scrollColOffset;
  }

  public getQuadrant(row: number, col: number): "TOP_LEFT" | "TOP_RIGHT" | "BOTTOM_LEFT" | "BOTTOM_RIGHT" {
    const isR = this.isRowFrozen(row);
    const isC = this.isColFrozen(col);

    if (isR && isC) return "TOP_LEFT";
    if (isR && !isC) return "TOP_RIGHT";
    if (!isR && isC) return "BOTTOM_LEFT";
    return "BOTTOM_RIGHT";
  }
}
