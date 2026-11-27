import {
  EtSparseMatrixEngine,
  IEtGridRange,
  MAX_ET_ROWS,
  MAX_ET_COLS
} from "./EtSparseMatrixEngine";

/**
 * 电子表格 (ET) 动态数组溢出区域管理器
 * 对齐电子表格核心 SpillRangeAcpt
 * 负责动态数组展开、目标区域非空拦截与 #SPILL! 错误检测
 */

export interface IEtSpillResult {
  originRow: number;
  originCol: number;
  rowCount: number;
  colCount: number;
  values: (string | number | boolean | null)[][];
  isBlocked: boolean;
  blockedAt?: { row: number; col: number };
}

export class EtSpillRangeEngine {
  private readonly matrix: EtSparseMatrixEngine;
  private readonly activeSpills = new Map<string, IEtGridRange>();

  constructor(matrix: EtSparseMatrixEngine) {
    this.matrix = matrix;
  }

  private makeKey(row: number, col: number): string {
    return `${row}:${col}`;
  }

  public registerSpill(
    originRow: number,
    originCol: number,
    values: (string | number | boolean | null)[][]
  ): IEtSpillResult {
    const rowCount = values.length;
    const colCount = rowCount > 0 ? values[0].length : 0;

    const targetRange: IEtGridRange = {
      startRow: originRow,
      endRow: originRow + rowCount - 1,
      startCol: originCol,
      endCol: originCol + colCount - 1
    };

    if (targetRange.endRow >= MAX_ET_ROWS || targetRange.endCol >= MAX_ET_COLS) {
      return { originRow, originCol, rowCount, colCount, values, isBlocked: true };
    }

    // 检查是否有现有非空单元格阻挡（排除自身原点）
    for (let r = targetRange.startRow; r <= targetRange.endRow; r += 1) {
      for (let c = targetRange.startCol; c <= targetRange.endCol; c += 1) {
        if (r === originRow && c === originCol) continue;
        if (this.matrix.hasCell(r, c)) {
          return {
            originRow,
            originCol,
            rowCount,
            colCount,
            values,
            isBlocked: true,
            blockedAt: { row: r, col: c }
          };
        }
      }
    }

    // 无阻塞，填充矩阵
    this.activeSpills.set(this.makeKey(originRow, originCol), targetRange);
    for (let r = 0; r < rowCount; r += 1) {
      for (let c = 0; c < colCount; c += 1) {
        this.matrix.setCell(originRow + r, originCol + c, {
          value: values[r][c]
        });
      }
    }

    return { originRow, originCol, rowCount, colCount, values, isBlocked: false };
  }

  public getSpillRange(originRow: number, originCol: number): Readonly<IEtGridRange> | null {
    return this.activeSpills.get(this.makeKey(originRow, originCol)) ?? null;
  }

  public clearSpill(originRow: number, originCol: number): void {
    const range = this.activeSpills.get(this.makeKey(originRow, originCol));
    if (!range) return;

    for (let r = range.startRow; r <= range.endRow; r += 1) {
      for (let c = range.startCol; c <= range.endCol; c += 1) {
        this.matrix.deleteCell(r, c);
      }
    }
    this.activeSpills.delete(this.makeKey(originRow, originCol));
  }
}
