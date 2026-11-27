/**
 * 电子表格 (ET) 超大网格稀疏非空原子存储引擎
 * 对齐电子表格核心 OmitNullAtomTable 架构
 * 支持 1,048,576 行 x 16,384 列空间，空单元格零内存占用
 */

export const MAX_ET_ROWS = 1048576;
export const MAX_ET_COLS = 16384;

export type EtCellValue = string | number | boolean | null;

export interface IEtCellAtom {
  row: number;
  col: number;
  value: EtCellValue;
  formula?: string;
  formattedText?: string;
  styleId?: number;
  comment?: string;
}

export interface IEtGridRange {
  startRow: number;
  endRow: number;
  startCol: number;
  endCol: number;
}

export class EtSparseMatrixEngine {
  private readonly rowMap: Map<number, Map<number, IEtCellAtom>> = new Map();
  private cellCount = 0;

  private validateCoordinates(row: number, col: number): void {
    if (row < 0 || row >= MAX_ET_ROWS || col < 0 || col >= MAX_ET_COLS) {
      throw new RangeError(
        `单元格坐标越界: (${row}, ${col})，允许范围: [0, ${MAX_ET_ROWS - 1}] x [0, ${MAX_ET_COLS - 1}]`
      );
    }
  }

  private isAtomEmpty(atom: IEtCellAtom): boolean {
    const isValEmpty = atom.value === null || atom.value === "" || atom.value === undefined;
    const hasFormula = Boolean(atom.formula && atom.formula.trim().length > 0);
    const hasStyle = typeof atom.styleId === "number" && atom.styleId > 0;
    const hasComment = Boolean(atom.comment && atom.comment.trim().length > 0);
    return isValEmpty && !hasFormula && !hasStyle && !hasComment;
  }

  public setCell(row: number, col: number, atomInput: Partial<IEtCellAtom>): void {
    this.validateCoordinates(row, col);
    const atom: IEtCellAtom = {
      row,
      col,
      value: atomInput.value ?? null,
      formula: atomInput.formula,
      formattedText: atomInput.formattedText,
      styleId: atomInput.styleId,
      comment: atomInput.comment
    };

    if (this.isAtomEmpty(atom)) {
      this.deleteCell(row, col);
      return;
    }

    let colMap = this.rowMap.get(row);
    if (!colMap) {
      colMap = new Map<number, IEtCellAtom>();
      this.rowMap.set(row, colMap);
    }

    if (!colMap.has(col)) {
      this.cellCount += 1;
    }
    colMap.set(col, atom);
  }

  public getCell(row: number, col: number): Readonly<IEtCellAtom> | undefined {
    this.validateCoordinates(row, col);
    const colMap = this.rowMap.get(row);
    return colMap ? colMap.get(col) : undefined;
  }

  public hasCell(row: number, col: number): boolean {
    this.validateCoordinates(row, col);
    const colMap = this.rowMap.get(row);
    return colMap ? colMap.has(col) : false;
  }

  public deleteCell(row: number, col: number): boolean {
    this.validateCoordinates(row, col);
    const colMap = this.rowMap.get(row);
    if (!colMap || !colMap.has(col)) {
      return false;
    }
    colMap.delete(col);
    this.cellCount -= 1;
    if (colMap.size === 0) {
      this.rowMap.delete(row);
    }
    return true;
  }

  public clear(): void {
    this.rowMap.clear();
    this.cellCount = 0;
  }

  public countNonEmptyCells(): number {
    return this.cellCount;
  }

  public getUsedRange(): IEtGridRange | null {
    if (this.cellCount === 0) {
      return null;
    }
    let minRow = MAX_ET_ROWS;
    let maxRow = -1;
    let minCol = MAX_ET_COLS;
    let maxCol = -1;

    for (const [r, colMap] of this.rowMap.entries()) {
      if (colMap.size === 0) continue;
      if (r < minRow) minRow = r;
      if (r > maxRow) maxRow = r;
      for (const c of colMap.keys()) {
        if (c < minCol) minCol = c;
        if (c > maxCol) maxCol = c;
      }
    }

    return {
      startRow: minRow,
      endRow: maxRow,
      startCol: minCol,
      endCol: maxCol
    };
  }

  public getCellsInRange(range: IEtGridRange): IEtCellAtom[] {
    const result: IEtCellAtom[] = [];
    const minRow = Math.max(0, Math.min(range.startRow, range.endRow));
    const maxRow = Math.min(MAX_ET_ROWS - 1, Math.max(range.startRow, range.endRow));
    const minCol = Math.max(0, Math.min(range.startCol, range.endCol));
    const maxCol = Math.min(MAX_ET_COLS - 1, Math.max(range.startCol, range.endCol));

    for (const [r, colMap] of this.rowMap.entries()) {
      if (r < minRow || r > maxRow) continue;
      for (const [c, atom] of colMap.entries()) {
        if (c >= minCol && c <= maxCol) {
          result.push(atom);
        }
      }
    }
    return result;
  }

  public iterateRowCells(row: number, visitor: (atom: Readonly<IEtCellAtom>) => void): void {
    this.validateCoordinates(row, 0);
    const colMap = this.rowMap.get(row);
    if (!colMap) return;
    for (const atom of colMap.values()) {
      visitor(atom);
    }
  }

  public exportSparseSnapshot(): IEtCellAtom[] {
    const snapshot: IEtCellAtom[] = [];
    for (const colMap of this.rowMap.values()) {
      for (const atom of colMap.values()) {
        snapshot.push({ ...atom });
      }
    }
    return snapshot;
  }

  public importSparseSnapshot(atoms: readonly IEtCellAtom[]): void {
    this.clear();
    for (const atom of atoms) {
      this.setCell(atom.row, atom.col, atom);
    }
  }
}
