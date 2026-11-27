import { describe, it, expect } from "vitest";
import { EtDeepParityDispatch } from "../EtDeepParityDispatch";

describe("EtDeepParityDispatch 门面调度引擎", () => {
  it("应成功初始化多工作表并提供统一矩阵访问", () => {
    const dispatch = new EtDeepParityDispatch(["主表", "分析表"]);
    expect(dispatch.sheetManager.getSheetCount()).toBe(2);

    const m0 = dispatch.getActiveSheetMatrix(0);
    expect(m0).toBeDefined();
    m0?.setCell(0, 0, { value: "数据" });
    expect(m0?.getCell(0, 0)?.value).toBe("数据");
  });

  it("应统一调度公式 RPN 编译与 DAG 依赖注册", () => {
    const dispatch = new EtDeepParityDispatch();
    const tokens = dispatch.compileAndRegisterFormula("B1", "=A1*2", ["A1"]);
    expect(tokens.length).toBeGreaterThan(0);

    const affected = dispatch.formulaDag.getAffectedCellsInOrder(["A1"]);
    expect(affected).toContain("B1");
  });

  it("应统一派发本土财务转换与身份证校验", () => {
    const dispatch = new EtDeepParityDispatch();
    const rmb = dispatch.convertRmbCapital(100.5);
    expect(rmb).toBe("壹佰元伍角整");

    const id = dispatch.verifyIdCard("11010519491231002X");
    expect(id.isValid).toBe(true);
    expect(id.gender).toBe("女");
  });

  it("应集成透视表与条件格式求值", () => {
    const dispatch = new EtDeepParityDispatch();
    const pivot = dispatch.buildPivotEngine([
      { 分类: "A", 数量: 10 },
      { 分类: "B", 数量: 20 }
    ]);
    const res = pivot.tableEngine.computePivot({
      rowField: "分类",
      valueField: "数量",
      summaryType: "SUM"
    });
    expect(res.grandTotal).toBe(30);

    const match = dispatch.evaluateConditionalFormatting(50, {
      type: "CELL_VALUE",
      operator: "GREATER_THAN",
      operands: [40],
      formatStyle: { bold: true }
    }, [10, 20, 50]);
    expect(match).toBe(true);
  });
});
