import {
  EtSparseMatrixEngine,
  IEtCellAtom,
  IEtGridRange,
  MAX_ET_ROWS,
  MAX_ET_COLS
} from "./EtSparseMatrixEngine";

/**
 * 电子表格 (ET) 高速非空与跳跃游标枚举器
 * 对齐电子表格核心 KEnumCellValueNotNull 与 HiddenRowColsGetter
 */

export interface IEtCursorOptions {
  range?: IEtGridRange;
  hiddenRows?: ReadonlySet<number>;
  hiddenCols?: ReadonlySet<number>;
  order?: "row-first" | "col-first";
}

export class EtCellCursorEnumerator {
  private readonly matrix: EtSparseMatrixEngine;
  private readonly hiddenRows: ReadonlySet<number>;
  private readonly hiddenCols: ReadonlySet<number>;

  constructor(
    matrix: EtSparseMatrixEngine,
    hiddenRows: ReadonlySet<number> = new Set(),
    hiddenCols: ReadonlySet<number> = new Set()
  ) {
    this.matrix = matrix;
    this.hiddenRows = hiddenRows;
    this.hiddenCols = hiddenCols;
  }

  public isRowVisible(row: number): boolean {
    return !this.hiddenRows.has(row);
  }

  public isColVisible(col: number): boolean {
    return !this.hiddenCols.has(col);
  }

  private normalizeRange(range?: IEtGridRange): IEtGridRange {
    if (!range) {
      return {
        startRow: 0,
        endRow: MAX_ET_ROWS - 1,
        startCol: 0,
        endCol: MAX_ET_COLS - 1
      };
    }
    return {
      startRow: Math.max(0, Math.min(range.startRow, range.endRow)),
      endRow: Math.min(MAX_ET_ROWS - 1, Math.max(range.startRow, range.endRow)),
      startCol: Math.max(0, Math.min(range.startCol, range.endCol)),
      endCol: Math.min(MAX_ET_COLS - 1, Math.max(range.startCol, range.endCol))
    };
  }

  public forEachVisibleNonEmpty(
    options: IEtCursorOptions,
    callback: (atom: Readonly<IEtCellAtom>, row: number, col: number) => boolean | void
  ): void {
    const range = this.normalizeRange(options.range);
    const order = options.order ?? "row-first";

    if (order === "row-first") {
      this.enumerateRowFirst(range, callback);
    } else {
      this.enumerateColFirst(range, callback);
    }
  }

  private enumerateRowFirst(
    range: IEtGridRange,
    callback: (atom: Readonly<IEtCellAtom>, row: number, col: number) => boolean | void
  ): void {
    const cells = this.matrix.getCellsInRange(range);
    cells.sort((a, b) => (a.row === b.row ? a.col - b.col : a.row - b.row));

    for (const atom of cells) {
      if (!this.isRowVisible(atom.row) || !this.isColVisible(atom.col)) {
        continue;
      }
      const shouldStop = callback(atom, atom.row, atom.col);
      if (shouldStop === false) {
        break;
      }
    }
  }

  private enumerateColFirst(
    range: IEtGridRange,
    callback: (atom: Readonly<IEtCellAtom>, row: number, col: number) => boolean | void
  ): void {
    const cells = this.matrix.getCellsInRange(range);
    cells.sort((a, b) => (a.col === b.col ? a.row - b.row : a.col - b.col));

    for (const atom of cells) {
      if (!this.isRowVisible(atom.row) || !this.isColVisible(atom.col)) {
        continue;
      }
      const shouldStop = callback(atom, atom.row, atom.col);
      if (shouldStop === false) {
        break;
      }
    }
  }

  public findNextVisibleNonEmpty(
    startRow: number,
    startCol: number,
    direction: "down" | "right" = "down"
  ): Readonly<IEtCellAtom> | null {
    if (direction === "down") {
      for (let r = startRow + 1; r < MAX_ET_ROWS; r += 1) {
        if (!this.isRowVisible(r)) continue;
        const cell = this.matrix.getCell(r, startCol);
        if (cell) return cell;
      }
    } else {
      for (let c = startCol + 1; c < MAX_ET_COLS; c += 1) {
        if (!this.isColVisible(c)) continue;
        const cell = this.matrix.getCell(startRow, c);
        if (cell) return cell;
      }
    }
    return null;
  }
}
