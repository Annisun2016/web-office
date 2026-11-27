import { describe, it, expect, beforeEach } from "vitest";
import {
  EtSparseMatrixEngine,
  MAX_ET_ROWS,
  MAX_ET_COLS
} from "../EtSparseMatrixEngine";

describe("EtSparseMatrixEngine - 超大网格稀疏存储引擎", () => {
  let matrix: EtSparseMatrixEngine;

  beforeEach(() => {
    matrix = new EtSparseMatrixEngine();
  });

  it("应支持超大边界坐标且不产生内存溢出", () => {
    matrix.setCell(0, 0, { value: "TopLeft" });
    matrix.setCell(MAX_ET_ROWS - 1, MAX_ET_COLS - 1, { value: "BottomRight" });

    expect(matrix.countNonEmptyCells()).toBe(2);
    expect(matrix.getCell(0, 0)?.value).toBe("TopLeft");
    expect(matrix.getCell(MAX_ET_ROWS - 1, MAX_ET_COLS - 1)?.value).toBe("BottomRight");
  });

  it("坐标越界时应抛出 RangeError 异常", () => {
    expect(() => matrix.setCell(-1, 0, { value: 1 })).toThrow(RangeError);
    expect(() => matrix.setCell(0, -1, { value: 1 })).toThrow(RangeError);
    expect(() => matrix.setCell(MAX_ET_ROWS, 0, { value: 1 })).toThrow(RangeError);
    expect(() => matrix.setCell(0, MAX_ET_COLS, { value: 1 })).toThrow(RangeError);
  });

  it("写入空值且无公式样式时应自动清除稀疏节点", () => {
    matrix.setCell(10, 20, { value: 100 });
    expect(matrix.hasCell(10, 20)).toBe(true);

    matrix.setCell(10, 20, { value: "" });
    expect(matrix.hasCell(10, 20)).toBe(false);
    expect(matrix.countNonEmptyCells()).toBe(0);
  });

  it("空值但包含样式或批注时应保留原子节点", () => {
    matrix.setCell(5, 5, { value: null, styleId: 2, comment: "待核验" });
    expect(matrix.hasCell(5, 5)).toBe(true);
    expect(matrix.getCell(5, 5)?.comment).toBe("待核验");
  });

  it("应正确计算已用非空区域 (UsedRange)", () => {
    expect(matrix.getUsedRange()).toBeNull();

    matrix.setCell(10, 5, { value: "A" });
    matrix.setCell(50, 100, { value: "B" });
    matrix.setCell(2, 80, { value: "C" });

    const used = matrix.getUsedRange();
    expect(used).toEqual({
      startRow: 2,
      endRow: 50,
      startCol: 5,
      endCol: 100
    });
  });

  it("应精确提取指定矩形范围内的所有非空单元格", () => {
    matrix.setCell(1, 1, { value: 10 });
    matrix.setCell(2, 2, { value: 20 });
    matrix.setCell(3, 3, { value: 30 });
    matrix.setCell(10, 10, { value: 100 });

    const cells = matrix.getCellsInRange({
      startRow: 1,
      endRow: 2,
      startCol: 1,
      endCol: 2
    });

    expect(cells.length).toBe(2);
    expect(cells.map((c) => c.value).sort()).toEqual([10, 20]);
  });

  it("应支持单行遍历与快照导入导出往返", () => {
    matrix.setCell(7, 1, { value: "Col1" });
    matrix.setCell(7, 3, { value: "Col3" });

    const rowItems: string[] = [];
    matrix.iterateRowCells(7, (atom) => {
      rowItems.push(String(atom.value));
    });
    expect(rowItems).toEqual(["Col1", "Col3"]);

    const snapshot = matrix.exportSparseSnapshot();
    const newMatrix = new EtSparseMatrixEngine();
    newMatrix.importSparseSnapshot(snapshot);

    expect(newMatrix.countNonEmptyCells()).toBe(2);
    expect(newMatrix.getCell(7, 1)?.value).toBe("Col1");
    expect(newMatrix.getCell(7, 3)?.value).toBe("Col3");
  });
});
