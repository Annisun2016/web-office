import { describe, it, expect } from "vitest";
import {
  WriterTableQuickCalculateEngine
} from "../WriterTableQuickCalculateEngine";

describe("WriterTableQuickCalculateEngine - 表格快速计算与智能填充柄", () => {
  const tableData = [
    ["品名", "Q1销量", "Q2销量", "单价"],
    ["键盘", "1,200", "1,500", "¥199.00"],
    ["鼠标", "800", "950", "¥89.00"],
    ["显示器", "300", "450", "¥1,299.00"],
    ["合计", "", "", ""]
  ];

  it("自动推断上方单元格并执行求和计算（SUM ABOVE）", () => {
    // 针对第 4 行第 1 列（Q1销量合计，row=4, col=1）
    const result = WriterTableQuickCalculateEngine.quickCalculate(tableData, 4, 1, "SUM");

    expect(result.direction).toBe("ABOVE");
    expect(result.calculatedValue).toBe(2300); // 1200 + 800 + 300
    expect(result.displayText).toBe("2300");
    expect(result.fieldCode).toBe("= SUM(ABOVE)");
  });

  it("自动计算平均值（AVERAGE）并保留两位小数", () => {
    // 针对第 4 行第 2 列（Q2销量平均值，row=4, col=2）
    const result = WriterTableQuickCalculateEngine.quickCalculate(tableData, 4, 2, "AVERAGE");

    expect(result.direction).toBe("ABOVE");
    // (1500 + 950 + 450) / 3 = 2900 / 3 ≈ 966.67
    expect(result.calculatedValue).toBe(966.67);
    expect(result.fieldCode).toBe("= AVERAGE(ABOVE)");
  });

  it("支持左侧数据统计（LEFT）与货币符号千分位兼容", () => {
    const rowTable = [
      ["硬件成本", "1,000", "2,500", "500", ""]
    ];

    const result = WriterTableQuickCalculateEngine.quickCalculate(rowTable, 0, 4, "SUM");
    expect(result.direction).toBe("LEFT");
    expect(result.calculatedValue).toBe(4000); // 1000 + 2500 + 500
    expect(result.fieldCode).toBe("= SUM(LEFT)");
  });
});
