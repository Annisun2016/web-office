import { describe, it, expect } from "vitest";
import { EtPivotCache } from "../EtPivotCache";
import { EtPivotTableEngine } from "../EtPivotTableEngine";
import { EtPivotSlicerEngine } from "../EtPivotSlicerEngine";

describe("ET 内存列式聚合数据透视表引擎 (板块五)", () => {
  const sampleData = [
    { 部门: "销售部", 地区: "华北", 业绩: 100 },
    { 部门: "销售部", 地区: "华东", 业绩: 150 },
    { 部门: "技术部", 地区: "华北", 业绩: 200 },
    { 部门: "销售部", 地区: "华北", 业绩: 80 }
  ];

  it("5.1 EtPivotCache 应正确构建列式字典索引", () => {
    const cache = new EtPivotCache(sampleData);
    expect(cache.getRecordCount()).toBe(4);
    expect(cache.getUniqueValues("部门")).toEqual(["销售部", "技术部"]);
    expect(cache.getUniqueValues("地区")).toEqual(["华北", "华东"]);
  });

  it("5.2 EtPivotTableEngine 应正确汇总交叉矩阵与总计", () => {
    const cache = new EtPivotCache(sampleData);
    const engine = new EtPivotTableEngine(cache);

    const result = engine.computePivot({
      rowField: "部门",
      colField: "地区",
      valueField: "业绩",
      summaryType: "SUM"
    });

    expect(result.rowHeaders).toEqual(["销售部", "技术部"]);
    expect(result.colHeaders).toEqual(["华北", "华东"]);
    // 销售部: 华北 100+80=180, 华东 150
    expect(result.matrix[0]).toEqual([180, 150]);
    // 技术部: 华北 200, 华东 null
    expect(result.matrix[1]).toEqual([200, null]);
    // 总计: 180+150+200 = 530
    expect(result.grandTotal).toBe(530);
  });

  it("5.3 EtPivotSlicerEngine 切片器过滤联动透视表汇总", () => {
    const cache = new EtPivotCache(sampleData);
    const slicer = new EtPivotSlicerEngine(cache);
    const engine = new EtPivotTableEngine(cache);

    // 筛选仅看华北
    slicer.setFilter("地区", ["华北"]);
    const activeIndices = slicer.getFilteredRecordIndices();
    expect(activeIndices.size).toBe(3);

    const filteredResult = engine.computePivot(
      {
        rowField: "部门",
        valueField: "业绩",
        summaryType: "SUM"
      },
      activeIndices
    );

    // 华北销售部 180，技术部 200，总计 380
    expect(filteredResult.grandTotal).toBe(380);
  });
});
