import { describe, it, expect } from "vitest";
import { EtGoalSeekSolver } from "../EtGoalSeekSolver";
import { EtTextToColumnsEngine } from "../EtTextToColumnsEngine";
import { EtDuplicatesCleanerEngine } from "../EtDuplicatesCleanerEngine";

describe("ET 高级数据分析与统计求解工具 (板块十)", () => {
  describe("10.1 EtGoalSeekSolver", () => {
    it("单变量求解：线性方程 f(x) = 2*x + 10 = 50", () => {
      const result = EtGoalSeekSolver.solve((x) => 2 * x + 10, {
        targetValue: 50,
        initialGuess: 0
      });
      expect(result.converged).toBe(true);
      expect(result.solution).toBeCloseTo(20, 4);
    });

    it("单变量求解：非线性复利方程 f(x) = 1000 * (1 + x)^3 = 1331 -> x=0.1", () => {
      const result = EtGoalSeekSolver.solve((rate) => 1000 * Math.pow(1 + rate, 3), {
        targetValue: 1331,
        initialGuess: 0.05
      });
      expect(result.converged).toBe(true);
      expect(result.solution).toBeCloseTo(0.1, 4);
    });
  });

  describe("10.2 EtTextToColumnsEngine", () => {
    it("支持逗号或空格定界符分列", () => {
      const lines = ["北京市,海淀区,中关村", "上海市,浦东新区,陆家嘴"];
      const splitResult = EtTextToColumnsEngine.splitLines(lines, {
        mode: "DELIMITED",
        delimiters: { comma: true }
      });
      expect(splitResult).toEqual([
        ["北京市", "海淀区", "中关村"],
        ["上海市", "浦东新区", "陆家嘴"]
      ]);
    });

    it("支持固定宽度切分", () => {
      const lines = ["11010119900307237X", "310101198505051234"];
      // 按 [6, 14] 拆分为地区码(6)、出生年月(8)、末位(4)
      const splitResult = EtTextToColumnsEngine.splitLines(lines, {
        mode: "FIXED_WIDTH",
        cutOffsets: [6, 14]
      });
      expect(splitResult[0]).toEqual(["110101", "19900307", "237X"]);
    });
  });

  describe("10.3 EtDuplicatesCleanerEngine", () => {
    it("多列组合键删除重复项并生成统计报告", () => {
      const data = [
        ["张三", "财务部", 5000],
        ["李四", "研发部", 8000],
        ["张三", "财务部", 6000], // 姓名+部门 重复
        ["王五", "市场部", 7000]
      ];

      // 按列 0 (姓名) 和列 1 (部门) 联合去重
      const report = EtDuplicatesCleanerEngine.removeDuplicates(data, [0, 1]);
      expect(report.originalRowCount).toBe(4);
      expect(report.duplicateCountRemoved).toBe(1);
      expect(report.uniqueCountRemaining).toBe(3);
      expect(report.cleanedRows.map((r) => r[0])).toEqual(["张三", "李四", "王五"]);
    });
  });
});
