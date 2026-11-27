import { describe, expect, it } from "vitest";
import { evaluateTableFormula } from "../WriterTableToolsDialogs";

describe("WriterTableToolsDialogs", () => {
  const sampleMatrix = [
    ["项目", "一季度", "二季度"],
    ["收入", "120", "180"],
    ["成本", "50", "70"],
    ["合计", "", ""]
  ];

  it("计算 SUM / AVERAGE / COUNT / MAX / MIN / PRODUCT 公式", () => {
    expect(evaluateTableFormula("=SUM(ABOVE)", sampleMatrix, 3, 1)).toBe("170");
    expect(evaluateTableFormula("=AVERAGE(ABOVE)", sampleMatrix, 3, 2)).toBe("125");
    expect(evaluateTableFormula("=COUNT(ABOVE)", sampleMatrix, 3, 1)).toBe("2");
    expect(evaluateTableFormula("=MAX(LEFT)", sampleMatrix, 1, 2)).toBe("120");
    expect(evaluateTableFormula("=MIN(ABOVE)", sampleMatrix, 3, 1)).toBe("50");
    expect(evaluateTableFormula("=PRODUCT(ABOVE)", sampleMatrix, 3, 1)).toBe("6000");
  });

  it("支持数字格式与四则运算表达式，无数值时安全返回 0", () => {
    expect(evaluateTableFormula("=SUM(ABOVE)", sampleMatrix, 3, 1, "0.00")).toBe("170.00");
    expect(evaluateTableFormula("=SUM(ABOVE)", sampleMatrix, 3, 0)).toBe("0");
    expect(evaluateTableFormula("=15 + 25 * 2", sampleMatrix, 0, 0)).toBe("65");
  });
});
