import { describe, it, expect } from "vitest";
import {
  WriterTableFormulaDependencyEngine
} from "../WriterTableFormulaDependencyEngine";

describe("WriterTableFormulaDependencyEngine - 表格公式依赖图与数据联动重算", () => {
  it("expandRange 正确展开矩形范围单元格坐标", () => {
    const cells = WriterTableFormulaDependencyEngine.expandRange("A1", "B2");
    expect(cells).toEqual(["A1", "B1", "A2", "B2"]);
  });

  it("extractDependencies 提取范围与单独引用的单元格", () => {
    const deps = WriterTableFormulaDependencyEngine.extractDependencies("= SUM(A1:A3) + B2 * 2");
    expect(deps).toContain("A1");
    expect(deps).toContain("A2");
    expect(deps).toContain("A3");
    expect(deps).toContain("B2");
  });

  it("recalculateGraph 级联求值并实现下游公式自动更新", () => {
    const rawGrid = new Map<string, string>([
      ["A1", "100"],
      ["A2", "200"],
      ["A3", "300"]
    ]);

    const formulaCells = new Map<string, string>([
      ["A4", "= SUM(A1:A3)"],
      ["B4", "= A4 * 1.1"] // 依赖 A4 的税后合计
    ]);

    const graph = WriterTableFormulaDependencyEngine.recalculateGraph(rawGrid, formulaCells);

    const nodeA4 = graph.get("A4");
    expect(nodeA4?.evaluatedValue).toBe(600);

    const nodeB4 = graph.get("B4");
    expect(nodeB4?.evaluatedValue).toBe(660); // 600 * 1.1
  });

  it("循环依赖检测并标记 #CIRCULAR! 错误", () => {
    const rawGrid = new Map<string, string>();
    const formulaCells = new Map<string, string>([
      ["A1", "= A1 + 10"]
    ]);

    const graph = WriterTableFormulaDependencyEngine.recalculateGraph(rawGrid, formulaCells);
    const nodeA1 = graph.get("A1");

    expect(nodeA1?.hasError).toBe(true);
    expect(nodeA1?.evaluatedValue).toBe("#CIRCULAR!");
  });
});
