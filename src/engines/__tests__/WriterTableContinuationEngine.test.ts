import { describe, it, expect } from "vitest";
import {
  WriterTableContinuationEngine,
  type TableRowData,
  type TableContinuationConfig
} from "../WriterTableContinuationEngine";

describe("WriterTableContinuationEngine", () => {
  const config: TableContinuationConfig = {
    tableId: "tbl-01",
    title: "表1 2026年重点攻坚项目进度清单",
    continuationLabel: "（续表）",
    headerRowCount: 1,
    repeatHeader: true,
    totalColumns: 3
  };

  const rows: TableRowData[] = [
    { id: "h1", cells: ["项目名称", "责任人", "状态"] },
    { id: "r1", cells: ["印章网格排布", "李工", "完成"] },
    { id: "r2", cells: ["预印套打引擎", "王工", "完成"] },
    { id: "r3", cells: ["签发人对称排布", "张工", "完成"] },
    { id: "r4", cells: ["公文防伪二维码", "赵工", "完成"] },
    { id: "r5", cells: ["表格续表接续", "孙工", "进行中"] },
    { id: "r6", cells: ["OFD归档生成", "周工", "待启动"] }
  ];

  it("should generate correct continuation banner HTML", () => {
    const banner = WriterTableContinuationEngine.renderContinuationBanner(config);
    expect(banner).toContain("表1 2026年重点攻坚项目进度清单 （续表）");
    expect(banner).toContain("wo-table-continuation-banner");
  });

  it("should paginate table across multiple pages with repeated header and continuation banner", () => {
    // 假设每页高度仅能容纳表头 + 3 行数据 (高度 120px，每行 30px)
    // 第 1 页可用 120px，第 2 页可用 120px
    const slices = WriterTableContinuationEngine.paginateTable(
      rows,
      [120, 150],
      30,
      config
    );

    expect(slices.length).toBe(2);
    // 第一页没有续表横幅
    expect(slices[0].isFirstPage).toBe(true);
    expect(slices[0].continuationBannerHtml).toBeUndefined();
    expect(slices[0].headerRows.length).toBe(1);
    expect(slices[0].bodyRows.length).toBe(3);

    // 第二页必须有续表横幅并重复表头
    expect(slices[1].isFirstPage).toBe(false);
    expect(slices[1].continuationBannerHtml).toContain("（续表）");
    expect(slices[1].headerRows.length).toBe(1);
    expect(slices[1].bodyRows.length).toBe(3);
    expect(slices[1].bodyRows[0].id).toBe("r4");
  });
});
