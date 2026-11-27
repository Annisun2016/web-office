import { describe, it, expect, beforeEach } from "vitest";
import { EtSparseMatrixEngine } from "../EtSparseMatrixEngine";
import { EtCellCursorEnumerator } from "../EtCellCursorEnumerator";
import { EtCellAtomVariety } from "../EtCellAtomVariety";
import { EtMergeCellMatrix } from "../EtMergeCellMatrix";

describe("ET 表格核心存储与网格枚举测试 (1.2, 1.3, 1.4)", () => {
  let matrix: EtSparseMatrixEngine;

  beforeEach(() => {
    matrix = new EtSparseMatrixEngine();
  });

  describe("1.2 EtCellCursorEnumerator", () => {
    it("应正确跳过隐藏行与隐藏列", () => {
      matrix.setCell(0, 0, { value: "A1" });
      matrix.setCell(0, 1, { value: "B1" });
      matrix.setCell(1, 0, { value: "A2" });
      matrix.setCell(1, 1, { value: "B2" });

      const hiddenRows = new Set([0]); // 隐藏第 0 行
      const hiddenCols = new Set([1]); // 隐藏第 1 列
      const enumerator = new EtCellCursorEnumerator(matrix, hiddenRows, hiddenCols);

      const visited: string[] = [];
      enumerator.forEachVisibleNonEmpty({}, (atom) => {
        visited.push(String(atom.value));
      });

      expect(visited).toEqual(["A2"]);
    });

    it("应支持向下和向右查找下一个可见非空单元格", () => {
      matrix.setCell(5, 2, { value: "TargetDown" });
      matrix.setCell(2, 8, { value: "TargetRight" });

      const enumerator = new EtCellCursorEnumerator(matrix);
      const nextDown = enumerator.findNextVisibleNonEmpty(2, 2, "down");
      const nextRight = enumerator.findNextVisibleNonEmpty(2, 2, "right");

      expect(nextDown?.value).toBe("TargetDown");
      expect(nextRight?.value).toBe("TargetRight");
    });
  });

  describe("1.3 EtCellAtomVariety", () => {
    it("应独立管理批注、迷你图与富文本属性", () => {
      const variety = new EtCellAtomVariety();
      variety.setComment(1, 1, {
        author: "审核员",
        text: "金额有误",
        createdAt: 1700000000
      });
      variety.setSparkline(1, 2, {
        type: "line",
        sourceRange: "A1:A10"
      });
      variety.setRichTextRuns(1, 3, [
        { text: "重要", bold: true, fontColor: "#FF0000" },
        { text: "说明" }
      ]);

      expect(variety.getComment(1, 1)?.author).toBe("审核员");
      expect(variety.getSparkline(1, 2)?.type).toBe("line");
      expect(variety.getRichTextRuns(1, 3)?.length).toBe(2);

      expect(variety.clearCellVariety(1, 1)).toBe(true);
      expect(variety.hasVariety(1, 1)).toBe(false);
    });
  });

  describe("1.4 EtMergeCellMatrix", () => {
    it("应正确添加、检测重叠与命中主/从属单元格", () => {
      const merge = new EtMergeCellMatrix();

      // 合并 B2:D4 (row 1..3, col 1..3)
      const success = merge.addMergedRange({
        startRow: 1,
        endRow: 3,
        startCol: 1,
        endCol: 3
      });
      expect(success).toBe(true);

      // 重叠区域应被拦截
      const overlap = merge.addMergedRange({
        startRow: 2,
        endRow: 5,
        startCol: 2,
        endCol: 5
      });
      expect(overlap).toBe(false);

      // 主单元格与从属单元格校验
      expect(merge.isMasterCell(1, 1)).toBe(true);
      expect(merge.isSlaveCell(1, 1)).toBe(false);
      expect(merge.isMasterCell(2, 2)).toBe(false);
      expect(merge.isSlaveCell(2, 2)).toBe(true);
      expect(merge.getMasterCell(3, 3)).toEqual({ row: 1, col: 1 });

      // 解除合并
      expect(merge.removeMergedRange(2, 2)).toBe(true);
      expect(merge.getMergedRangeAt(1, 1)).toBeNull();
    });
  });
});
