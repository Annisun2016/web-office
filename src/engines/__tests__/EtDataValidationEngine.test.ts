import { describe, it, expect } from "vitest";
import { EtDataValidationEngine } from "../EtDataValidationEngine";

describe("EtDataValidationEngine 数据有效性验证测试", () => {
  it("应验证整数区间有效性", () => {
    const engine = new EtDataValidationEngine();
    engine.setRule("A1", {
      type: "WHOLE_NUMBER",
      operator: "BETWEEN",
      formula1: "1",
      formula2: "100"
    });

    expect(engine.validateCell("A1", 50).isValid).toBe(true);
    expect(engine.validateCell("A1", 101).isValid).toBe(false);
    expect(engine.validateCell("A1", 3.14).isValid).toBe(false);
  });

  it("应验证下拉序列列表 (List) 有效性", () => {
    const engine = new EtDataValidationEngine();
    engine.setRule("B1", {
      type: "LIST",
      formula1: "已付款, 待审核, 已驳回"
    });

    expect(engine.validateCell("B1", "待审核").isValid).toBe(true);
    expect(engine.validateCell("B1", "未知状态").isValid).toBe(false);
  });

  it("应验证文本长度有效性", () => {
    const engine = new EtDataValidationEngine();
    engine.setRule("C1", {
      type: "TEXT_LENGTH",
      operator: "LESS_THAN",
      formula1: "6"
    });

    expect(engine.validateCell("C1", "12345").isValid).toBe(true);
    expect(engine.validateCell("C1", "123456").isValid).toBe(false);
  });
});
