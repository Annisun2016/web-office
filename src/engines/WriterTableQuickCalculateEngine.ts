export type TableCalcFormula = "SUM" | "AVERAGE" | "MAX" | "MIN" | "COUNT";
export type TableCalcDirection = "ABOVE" | "LEFT" | "RIGHT" | "BELOW";

export interface QuickCalculateResult {
  formula: TableCalcFormula;
  direction: TableCalcDirection;
  calculatedValue: number;
  displayText: string;
  fieldCode: string;
}

export class WriterTableQuickCalculateEngine {
  public static parseNumericCell(raw: string): number | null {
    if (!raw) return null;
    const clean = raw.trim().replace(/[¥$,\s%]/g, "");
    if (clean.length === 0) return null;
    const parsed = Number(clean);
    return Number.isNaN(parsed) ? null : parsed;
  }

  public static inferDirection(
    grid: readonly (readonly string[])[],
    row: number,
    col: number
  ): TableCalcDirection {
    if (row > 0 && WriterTableQuickCalculateEngine.parseNumericCell(grid[row - 1]?.[col] ?? "") !== null) {
      return "ABOVE";
    }
    if (col > 0 && WriterTableQuickCalculateEngine.parseNumericCell(grid[row]?.[col - 1] ?? "") !== null) {
      return "LEFT";
    }
    if (row + 1 < grid.length && WriterTableQuickCalculateEngine.parseNumericCell(grid[row + 1]?.[col] ?? "") !== null) {
      return "BELOW";
    }
    if (col + 1 < (grid[row]?.length ?? 0) && WriterTableQuickCalculateEngine.parseNumericCell(grid[row]?.[col + 1] ?? "") !== null) {
      return "RIGHT";
    }
    return "ABOVE";
  }

  public static collectValues(
    grid: readonly (readonly string[])[],
    row: number,
    col: number,
    dir: TableCalcDirection
  ): number[] {
    const vals: number[] = [];
    if (dir === "ABOVE") {
      for (let rowIdx = row - 1; rowIdx >= 0; rowIdx--) {
        const num = WriterTableQuickCalculateEngine.parseNumericCell(grid[rowIdx]?.[col] ?? "");
        if (num === null) break;
        vals.unshift(num);
      }
      return vals;
    }
    if (dir === "BELOW") {
      for (let rowIdx = row + 1; rowIdx < grid.length; rowIdx++) {
        const num = WriterTableQuickCalculateEngine.parseNumericCell(grid[rowIdx]?.[col] ?? "");
        if (num === null) break;
        vals.push(num);
      }
      return vals;
    }
    if (dir === "LEFT") {
      for (let colIdx = col - 1; colIdx >= 0; colIdx--) {
        const num = WriterTableQuickCalculateEngine.parseNumericCell(grid[row]?.[colIdx] ?? "");
        if (num === null) break;
        vals.unshift(num);
      }
      return vals;
    }
    const rowCells = grid[row] ?? [];
    for (let colIdx = col + 1; colIdx < rowCells.length; colIdx++) {
      const num = WriterTableQuickCalculateEngine.parseNumericCell(rowCells[colIdx] ?? "");
      if (num === null) break;
      vals.push(num);
    }
    return vals;
  }

  public static compute(values: readonly number[], formula: TableCalcFormula): number {
    if (values.length === 0) return 0;
    if (formula === "SUM") return values.reduce((acc, cur) => acc + cur, 0);
    if (formula === "AVERAGE") {
      const sum = values.reduce((acc, cur) => acc + cur, 0);
      return Math.round((sum / values.length) * 100) / 100;
    }
    if (formula === "MAX") return Math.max(...values);
    if (formula === "MIN") return Math.min(...values);
    return values.length;
  }

  public static quickCalculate(
    grid: readonly (readonly string[])[],
    row: number,
    col: number,
    formula: TableCalcFormula = "SUM",
    customDir?: TableCalcDirection
  ): QuickCalculateResult {
    const dir = customDir ?? WriterTableQuickCalculateEngine.inferDirection(grid, row, col);
    const values = WriterTableQuickCalculateEngine.collectValues(grid, row, col, dir);
    const calculatedValue = WriterTableQuickCalculateEngine.compute(values, formula);
    const displayText = String(calculatedValue);
    const fieldCode = `= ${formula}(${dir})`;
    return { formula, direction: dir, calculatedValue, displayText, fieldCode };
  }
}
