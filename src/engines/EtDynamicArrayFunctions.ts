/**
 * 电子表格 (ET) 现代动态数组核心函数族
 * 支持 FILTER, UNIQUE, SORT, SEQUENCE, RANDARRAY
 */

export type DynamicArrayValue = string | number | boolean | null;

export class EtDynamicArrayFunctions {
  public static filter(
    data: DynamicArrayValue[][],
    includeFlags: boolean[],
    ifEmpty: DynamicArrayValue = "#CALC!"
  ): DynamicArrayValue[][] {
    const result = data.filter((_, idx) => Boolean(includeFlags[idx]));
    if (result.length === 0) {
      return [[ifEmpty]];
    }
    return result;
  }

  public static unique(data: DynamicArrayValue[][], byCol = false): DynamicArrayValue[][] {
    if (byCol) {
      return this.uniqueByColumn(data);
    }
    const seen = new Set<string>();
    const result: DynamicArrayValue[][] = [];

    for (const row of data) {
      const key = JSON.stringify(row);
      if (!seen.has(key)) {
        seen.add(key);
        result.push(row);
      }
    }
    return result;
  }

  private static uniqueByColumn(data: DynamicArrayValue[][]): DynamicArrayValue[][] {
    if (data.length === 0) return [];
    const colCount = data[0].length;
    const seenCols = new Set<string>();
    const validColIndices: number[] = [];

    for (let c = 0; c < colCount; c += 1) {
      const colSlice = data.map((row) => row[c]);
      const key = JSON.stringify(colSlice);
      if (!seenCols.has(key)) {
        seenCols.add(key);
        validColIndices.push(c);
      }
    }

    return data.map((row) => validColIndices.map((ci) => row[ci]));
  }

  public static sort(
    data: DynamicArrayValue[][],
    sortIndex = 0,
    sortOrder: 1 | -1 = 1
  ): DynamicArrayValue[][] {
    const copy = [...data];
    copy.sort((rowA, rowB) => {
      const valA = rowA[sortIndex];
      const valB = rowB[sortIndex];
      if (valA === valB) return 0;
      if (valA === null || valA === undefined) return 1;
      if (valB === null || valB === undefined) return -1;
      const compare = valA > valB ? 1 : -1;
      return compare * sortOrder;
    });
    return copy;
  }

  public static sequence(
    rows = 1,
    columns = 1,
    start = 1,
    step = 1
  ): number[][] {
    const grid: number[][] = [];
    let current = start;

    for (let r = 0; r < rows; r += 1) {
      const rowArr: number[] = [];
      for (let c = 0; c < columns; c += 1) {
        rowArr.push(current);
        current += step;
      }
      grid.push(rowArr);
    }
    return grid;
  }

  public static randArray(
    rows = 1,
    columns = 1,
    min = 0,
    max = 1,
    wholeNumber = false
  ): number[][] {
    const grid: number[][] = [];
    for (let r = 0; r < rows; r += 1) {
      const rowArr: number[] = [];
      for (let c = 0; c < columns; c += 1) {
        let val = min + Math.random() * (max - min);
        if (wholeNumber) {
          val = Math.floor(val);
        }
        rowArr.push(val);
      }
      grid.push(rowArr);
    }
    return grid;
  }
}
