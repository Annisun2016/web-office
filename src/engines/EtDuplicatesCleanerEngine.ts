/**
 * 电子表格 (ET) 数据重复项清洗与高阶多列去重引擎
 * 对齐电子表格核心 删除重复项向导：支持按任意多列组合键去重并生成清洗报告
 */

export type CleanScalarValue = string | number | boolean | null;

export interface IDuplicateCleanReport {
  originalRowCount: number;
  duplicateCountRemoved: number;
  uniqueCountRemaining: number;
  cleanedRows: CleanScalarValue[][];
}

export class EtDuplicatesCleanerEngine {
  public static removeDuplicates(
    rows: readonly CleanScalarValue[][],
    keyColumnIndices: readonly number[]
  ): IDuplicateCleanReport {
    const originalRowCount = rows.length;
    if (originalRowCount === 0) {
      return {
        originalRowCount: 0,
        duplicateCountRemoved: 0,
        uniqueCountRemaining: 0,
        cleanedRows: []
      };
    }

    const seenKeys = new Set<string>();
    const cleanedRows: CleanScalarValue[][] = [];

    for (const row of rows) {
      const keyParts = keyColumnIndices.map((colIdx) => {
        const val = row[colIdx];
        return val === null || val === undefined ? "" : String(val);
      });
      const compositeKey = keyParts.join("\u0000");

      if (!seenKeys.has(compositeKey)) {
        seenKeys.add(compositeKey);
        cleanedRows.push([...row]);
      }
    }

    const duplicateCountRemoved = originalRowCount - cleanedRows.length;

    return {
      originalRowCount,
      duplicateCountRemoved,
      uniqueCountRemaining: cleanedRows.length,
      cleanedRows
    };
  }
}
