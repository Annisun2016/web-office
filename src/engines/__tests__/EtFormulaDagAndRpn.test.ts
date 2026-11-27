import { describe, it, expect } from "vitest";
import { EtFormulaRpnCompiler } from "../EtFormulaRpnCompiler";
import { EtFormulaDependencyDag } from "../EtFormulaDependencyDag";
import { EtCalcBreakManager, IEtCalcTask } from "../EtCalcBreakManager";
import { EtHugeSheetDependencyMode } from "../EtHugeSheetDependencyMode";

describe("ET 公式 RPN 编译、拓扑 DAG 与分时重算调度 (板块二)", () => {
  describe("2.1 EtFormulaRpnCompiler", () => {
    const compiler = new EtFormulaRpnCompiler();

    it("应将四则运算表达式准确编译为逆波兰表达式", () => {
      // =A1 + B2 * 3
      const rpn = compiler.compileToRpn("=A1 + B2 * 3");
      const tokens = rpn.map((t) => t.value);
      expect(tokens).toEqual(["A1", "B2", "3", "*", "+"]);
    });

    it("应正确解析嵌套函数与参数个数", () => {
      // =SUM(A1:A10, 20)
      const rpn = compiler.compileToRpn("=SUM(A1:A10, 20)");
      expect(rpn).toEqual([
        { type: "RANGE_REF", value: "A1:A10" },
        { type: "NUMBER", value: "20" },
        { type: "FUNCTION", value: "SUM", argCount: 2 }
      ]);
    });
  });

  describe("2.2 EtFormulaDependencyDag", () => {
    it("应检测直接自引用和间接循环引用", () => {
      const dag = new EtFormulaDependencyDag();
      // A1 = B1 + 1
      expect(dag.setDependencies("A1", ["B1"])).toBe(true);
      // B1 = C1 * 2
      expect(dag.setDependencies("B1", ["C1"])).toBe(true);
      // C1 = A1 (形成环路 A1 -> B1 -> C1 -> A1)
      const noCycle = dag.setDependencies("C1", ["A1"]);
      expect(noCycle).toBe(false);
      expect(dag.detectCycle("A1")).toBe(true);
    });

    it("变更单元格时应按拓扑层级顺序给出需要重算的受影响单元格", () => {
      const dag = new EtFormulaDependencyDag();
      // C1 依赖 B1，B1 依赖 A1
      dag.setDependencies("B1", ["A1"]);
      dag.setDependencies("C1", ["B1"]);

      const affected = dag.getAffectedCellsInOrder(["A1"]);
      expect(affected).toEqual(["B1", "C1"]);
    });
  });

  describe("2.3 EtCalcBreakManager", () => {
    it("支持时间片切片与中断挂起", () => {
      const manager = new EtCalcBreakManager();
      let sum = 0;
      const tasks: IEtCalcTask[] = [
        { cellKey: "A1", calculate: () => (sum += 1) },
        { cellKey: "A2", calculate: () => (sum += 2) },
        { cellKey: "A3", calculate: () => (sum += 3) }
      ];

      manager.enqueueTasks(tasks);
      manager.requestBreak();

      const result = manager.executeTimeSlice(50);
      expect(result.yieldedForBreak).toBe(true);
      expect(sum).toBe(0);

      manager.resetBreak();
      const finished = manager.executeTimeSlice(50);
      expect(finished.completed).toBe(3);
      expect(sum).toBe(6);
      expect(finished.hasRemaining).toBe(false);
    });
  });

  describe("2.4 EtHugeSheetDependencyMode", () => {
    it("数据规模超过阈值时自适应切换为 HUGE 粗粒度分块模式", () => {
      const modeSwitcher = new EtHugeSheetDependencyMode();
      expect(modeSwitcher.getMode()).toBe("NORMAL");

      modeSwitcher.evaluateMode(10000, 500);
      expect(modeSwitcher.getMode()).toBe("HUGE");

      modeSwitcher.markRangeDirty({
        startRow: 0,
        endRow: 10,
        startCol: 0,
        endCol: 10
      });

      expect(modeSwitcher.isBlockDirty(5, 5)).toBe(true);
      expect(modeSwitcher.isBlockDirty(500, 500)).toBe(false);
    });
  });
});
