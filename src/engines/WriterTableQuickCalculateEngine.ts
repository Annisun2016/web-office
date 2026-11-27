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
    const val = Number(clean);
    return isNaN(val) ? null : val;
  }

  public static inferDirection(
    grid: readonly (readonly string[])[],
    row: number,
    col: number
  ): TableCalcDirection {
    // 检查上方是否有数字
    let hasAbove = false;
    if (row > 0 && WriterTableQuickCalculateEngine.parseNumericCell(grid[row - 1][col]) !== null) {
      hasAbove = true;
    }
    // 检查左侧是否有数字
    let hasLeft = false;
    if (col > 0 && WriterTableQuickCalculateEngine.parseNumericCell(grid[row][col - 1]) !== null) {
      hasLeft = true;
    }

    if (hasAbove) return "ABOVE";
    if (hasLeft) return "LEFT";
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
      for (let r = row - 1; r >= 0; r--) {
        const v = WriterTableQuickCalculateEngine.parseNumericCell(grid[r][col]);
        if (v === null) break;
        vals.unshift(v);
      }
    } else if (dir === "LEFT") {
      for (let c = col - 1; c >= 0; c--) {
        const v = WriterTableQuickCalculateEngine.parseNumericCell(grid[row][c]);
        if (v === null) break;
        vals.unshift(v);
      }
    }
    return vals;
  }

  public static compute(values: readonly number[], formula: TableCalcFormula): number {
    if (values.length === 0) return 0;
    if (formula === "SUM") {
      return values.reduce((acc, cur) => acc + cur, 0);
    }
    if (formula === "AVERAGE") {
      const sum = values.reduce((acc, cur) => acc + cur, 0);
      return Math.round((sum / values.length) * 100) / 100;
    }
    if (formula === "MAX") {
      return Math.max(...values);
    }
    if (formula === "MIN") {
      return Math.min(...values);
    }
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
