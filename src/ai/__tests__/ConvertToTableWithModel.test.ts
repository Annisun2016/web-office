import { describe, expect, it } from "vitest";
import { buildModelTableHtml, parseModelTableJson } from "../ConvertToTableWithModel";

describe("ConvertToTableWithModel", () => {
  it("解析标准表格 JSON 并对齐列宽", () => {
    const raw = '```json\n{"headers":["姓名","部门"],"rows":[["张三","研发","北京"],["李四"]]}\n```';
    const parsed = parseModelTableJson(raw);
    expect(parsed.headers).toEqual(["姓名", "部门", "列 3"]);
    expect(parsed.rows).toEqual([
      ["张三", "研发", "北京"],
      ["李四", "", ""]
    ]);
  });

  it("无表头时自动生成默认列标题并转义 HTML 特殊字符", () => {
    const parsed = parseModelTableJson('{"headers":[],"rows":[["<script>","100&200"]]}');
    expect(parsed.headers).toEqual(["列 1", "列 2"]);
    const html = buildModelTableHtml(parsed);
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("100&amp;200");
    expect(html).not.toContain("<script>");
  });

  it("拒绝非法 JSON 与空行数据", () => {
    expect(() => parseModelTableJson("不是JSON")).toThrow(/JSON/);
    expect(() => parseModelTableJson('{"headers":["A"],"rows":[]}')).toThrow(/表格行/);
  });
});
