import { describe, it, expect } from "vitest";
import { EtConditionalFormatEngine } from "../EtConditionalFormatEngine";
import { EtDataBarAndColorScale } from "../EtDataBarAndColorScale";
import { EtIconSetAndFormulaRule } from "../EtIconSetAndFormulaRule";

describe("ET 条件格式动态规则、数据条与色阶引擎 (板块六)", () => {
  describe("6.1 EtConditionalFormatEngine", () => {
    const list = [10, 20, 30, 40, 50, 50];

    it("应正确判断大于指定值的单元格", () => {
      const match = EtConditionalFormatEngine.evaluateRule(
        35,
        {
          type: "CELL_VALUE",
          operator: "GREATER_THAN",
          operands: [30],
          formatStyle: { textColor: "#FF0000" }
        },
        list
      );
      expect(match).toBe(true);
    });

    it("应正确检测重复值", () => {
      const isDup = EtConditionalFormatEngine.evaluateRule(
        50,
        {
          type: "DUPLICATE_VALUES",
          formatStyle: { backgroundColor: "#FFFF00" }
        },
        list
      );
      expect(isDup).toBe(true);

      const notDup = EtConditionalFormatEngine.evaluateRule(
        10,
        {
          type: "DUPLICATE_VALUES",
          formatStyle: { backgroundColor: "#FFFF00" }
        },
        list
      );
      expect(notDup).toBe(false);
    });

    it("应正确计算高于平均值 (平均值约为 33.3)", () => {
      const above = EtConditionalFormatEngine.evaluateRule(
        40,
        {
          type: "ABOVE_AVERAGE",
          formatStyle: { bold: true }
        },
        list
      );
      expect(above).toBe(true);
    });
  });

  describe("6.2 EtDataBarAndColorScale", () => {
    it("数据条正负值比例计算", () => {
      const posBar = EtDataBarAndColorScale.computeDataBar(50, 0, 100);
      expect(posBar.fillPercentage).toBe(50);
      expect(posBar.isNegative).toBe(false);

      const negBar = EtDataBarAndColorScale.computeDataBar(-25, -100, 100);
      expect(negBar.fillPercentage).toBe(25);
      expect(negBar.isNegative).toBe(true);
    });

    it("三色渐变色阶插值", () => {
      const minColorStr = EtDataBarAndColorScale.compute3ColorScale(0, 0, 50, 100);
      expect(minColorStr).toBe("rgb(248, 105, 107)");

      const midColorStr = EtDataBarAndColorScale.compute3ColorScale(50, 0, 50, 100);
      expect(midColorStr).toBe("rgb(255, 235, 132)");
    });
  });

  describe("6.3 EtIconSetAndFormulaRule", () => {
    it("三级红黄绿交通灯判定", () => {
      expect(EtIconSetAndFormulaRule.evaluate3TrafficLights(80, 0, 100)).toBe("GREEN");
      expect(EtIconSetAndFormulaRule.evaluate3TrafficLights(50, 0, 100)).toBe("YELLOW");
      expect(EtIconSetAndFormulaRule.evaluate3TrafficLights(20, 0, 100)).toBe("RED");
    });
  });
});
