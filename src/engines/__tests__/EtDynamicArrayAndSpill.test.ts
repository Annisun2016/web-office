import { describe, it, expect, beforeEach } from "vitest";
import { EtSparseMatrixEngine } from "../EtSparseMatrixEngine";
import { EtSpillRangeEngine } from "../EtSpillRangeEngine";
import { EtDynamicArrayFunctions } from "../EtDynamicArrayFunctions";
import { EtSpillReferenceOperator } from "../EtSpillReferenceOperator";

describe("ET 动态数组与溢出区域引擎 (板块三)", () => {
  let matrix: EtSparseMatrixEngine;
  let spillEngine: EtSpillRangeEngine;

  beforeEach(() => {
    matrix = new EtSparseMatrixEngine();
    spillEngine = new EtSpillRangeEngine(matrix);
  });

  describe("3.1 EtSpillRangeEngine", () => {
    it("应成功展开动态数组并填充矩阵", () => {
      const values = [
        [1, 2],
        [3, 4]
      ];
      const result = spillEngine.registerSpill(0, 0, values);
      expect(result.isBlocked).toBe(false);
      expect(matrix.getCell(0, 0)?.value).toBe(1);
      expect(matrix.getCell(1, 1)?.value).toBe(4);

      const spillRange = spillEngine.getSpillRange(0, 0);
      expect(spillRange).toEqual({
        startRow: 0,
        endRow: 1,
        startCol: 0,
        endCol: 1
      });
    });

    it("当目标区域有现有非空单元格时应拦截并报出 isBlocked", () => {
      matrix.setCell(1, 1, { value: "Obstacle" });
      const values = [
        [1, 2],
        [3, 4]
      ];
      const result = spillEngine.registerSpill(0, 0, values);
      expect(result.isBlocked).toBe(true);
      expect(result.blockedAt).toEqual({ row: 1, col: 1 });
    });
  });

  describe("3.2 EtDynamicArrayFunctions", () => {
    it("FILTER 应按布尔掩码筛选数据", () => {
      const data = [
        ["苹果", 10],
        ["香蕉", 20],
        ["橙子", 5]
      ];
      const flags = [true, false, true];
      const filtered = EtDynamicArrayFunctions.filter(data, flags);
      expect(filtered).toEqual([
        ["苹果", 10],
        ["橙子", 5]
      ]);
    });

    it("UNIQUE 应去除重复行", () => {
      const data = [
        ["A", 1],
        ["B", 2],
        ["A", 1]
      ];
      const uniqueRows = EtDynamicArrayFunctions.unique(data);
      expect(uniqueRows).toEqual([
        ["A", 1],
        ["B", 2]
      ]);
    });

    it("SORT 应按指定列与升降序排序", () => {
      const data = [
        ["Alice", 85],
        ["Bob", 92],
        ["Charlie", 78]
      ];
      const sortedDesc = EtDynamicArrayFunctions.sort(data, 1, -1);
      expect(sortedDesc[0][0]).toBe("Bob");
      expect(sortedDesc[2][0]).toBe("Charlie");
    });

    it("SEQUENCE 应生成等差矩阵", () => {
      const seq = EtDynamicArrayFunctions.sequence(2, 3, 10, 5);
      expect(seq).toEqual([
        [10, 15, 20],
        [25, 30, 35]
      ]);
    });
  });

  describe("3.3 EtSpillReferenceOperator", () => {
    it("应正确识别 A1# 并解析对应的矩形溢出区域", () => {
      const op = new EtSpillReferenceOperator(spillEngine);
      expect(op.isSpillReference("A1#")).toBe(true);
      expect(op.isSpillReference("B2")).toBe(false);

      spillEngine.registerSpill(0, 0, [
        [10, 20],
        [30, 40]
      ]);

      const resolved = op.resolveSpillRange("A1#");
      expect(resolved).toEqual({
        startRow: 0,
        endRow: 1,
        startCol: 0,
        endCol: 1
      });
    });
  });
});
