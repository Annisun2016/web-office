import { IEtGridRange } from "./EtSparseMatrixEngine";
import { EtSpillRangeEngine } from "./EtSpillRangeEngine";

/**
 * 电子表格 (ET) 溢出范围引用操作符 (#)
 * 支持语法解析如 A1#，自动映射到源动态数组实际占据的矩形区域
 */

export class EtSpillReferenceOperator {
  private readonly spillEngine: EtSpillRangeEngine;

  constructor(spillEngine: EtSpillRangeEngine) {
    this.spillEngine = spillEngine;
  }

  public isSpillReference(refText: string): boolean {
    return /^[A-Za-z]+[0-9]+#$/.test(refText.trim());
  }

  public parseCellCoordinate(cellRef: string): { row: number; col: number } | null {
    const clean = cellRef.replace("#", "").toUpperCase();
    const match = clean.match(/^([A-Z]+)([0-9]+)$/);
    if (!match) return null;

    const colLetters = match[1];
    const rowNum = parseInt(match[2], 10) - 1;

    let colNum = 0;
    for (let i = 0; i < colLetters.length; i += 1) {
      colNum = colNum * 26 + (colLetters.charCodeAt(i) - 64);
    }
    return { row: rowNum, col: colNum - 1 };
  }

  public resolveSpillRange(refText: string): IEtGridRange | null {
    if (!this.isSpillReference(refText)) {
      return null;
    }
    const coord = this.parseCellCoordinate(refText);
    if (!coord) return null;

    return this.spillEngine.getSpillRange(coord.row, coord.col);
  }
}
