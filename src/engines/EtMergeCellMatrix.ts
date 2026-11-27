import { IEtGridRange } from "./EtSparseMatrixEngine";

/**
 * 电子表格 (ET) 跨行跨列合并单元格矩阵
 * 对齐电子表格核心 合并单元格管理与 OOXML mergeCells 规范
 */

export class EtMergeCellMatrix {
  private readonly mergedRanges: IEtGridRange[] = [];
  private readonly cellToRangeIndex = new Map<string, number>();

  private makeCoordKey(row: number, col: number): string {
    return `${row}:${col}`;
  }

  private normalizeRange(range: IEtGridRange): IEtGridRange {
    return {
      startRow: Math.min(range.startRow, range.endRow),
      endRow: Math.max(range.startRow, range.endRow),
      startCol: Math.min(range.startCol, range.endCol),
      endCol: Math.max(range.startCol, range.endCol)
    };
  }

  public checkOverlap(range: IEtGridRange): boolean {
    const norm = this.normalizeRange(range);
    for (let r = norm.startRow; r <= norm.endRow; r += 1) {
      for (let c = norm.startCol; c <= norm.endCol; c += 1) {
        if (this.cellToRangeIndex.has(this.makeCoordKey(r, c))) {
          return true;
        }
      }
    }
    return false;
  }

  public addMergedRange(range: IEtGridRange): boolean {
    const norm = this.normalizeRange(range);
    if (norm.startRow === norm.endRow && norm.startCol === norm.endCol) {
      return false; // 单个单元格不构成合并
    }
    if (this.checkOverlap(norm)) {
      return false;
    }

    const rangeIndex = this.mergedRanges.length;
    this.mergedRanges.push(norm);

    for (let r = norm.startRow; r <= norm.endRow; r += 1) {
      for (let c = norm.startCol; c <= norm.endCol; c += 1) {
        this.cellToRangeIndex.set(this.makeCoordKey(r, c), rangeIndex);
      }
    }
    return true;
  }

  public removeMergedRange(row: number, col: number): boolean {
    const rangeIndex = this.cellToRangeIndex.get(this.makeCoordKey(row, col));
    if (rangeIndex === undefined) {
      return false;
    }

    const targetRange = this.mergedRanges[rangeIndex];
    if (!targetRange) return false;

    for (let r = targetRange.startRow; r <= targetRange.endRow; r += 1) {
      for (let c = targetRange.startCol; c <= targetRange.endCol; c += 1) {
        this.cellToRangeIndex.delete(this.makeCoordKey(r, c));
      }
    }
    this.mergedRanges.splice(rangeIndex, 1);
    this.rebuildIndex();
    return true;
  }

  private rebuildIndex(): void {
    this.cellToRangeIndex.clear();
    for (let idx = 0; idx < this.mergedRanges.length; idx += 1) {
      const rng = this.mergedRanges[idx];
      for (let r = rng.startRow; r <= rng.endRow; r += 1) {
        for (let c = rng.startCol; c <= rng.endCol; c += 1) {
          this.cellToRangeIndex.set(this.makeCoordKey(r, c), idx);
        }
      }
    }
  }

  public getMergedRangeAt(row: number, col: number): Readonly<IEtGridRange> | null {
    const rangeIndex = this.cellToRangeIndex.get(this.makeCoordKey(row, col));
    if (rangeIndex === undefined) return null;
    return this.mergedRanges[rangeIndex] ?? null;
  }

  public isMasterCell(row: number, col: number): boolean {
    const range = this.getMergedRangeAt(row, col);
    if (!range) return false;
    return range.startRow === row && range.startCol === col;
  }

  public isSlaveCell(row: number, col: number): boolean {
    const range = this.getMergedRangeAt(row, col);
    if (!range) return false;
    return range.startRow !== row || range.startCol !== col;
  }

  public getMasterCell(row: number, col: number): { row: number; col: number } | null {
    const range = this.getMergedRangeAt(row, col);
    if (!range) return null;
    return { row: range.startRow, col: range.startCol };
  }

  public getAllRanges(): readonly Readonly<IEtGridRange>[] {
    return this.mergedRanges;
  }

  public clear(): void {
    this.mergedRanges.length = 0;
    this.cellToRangeIndex.clear();
  }
}
