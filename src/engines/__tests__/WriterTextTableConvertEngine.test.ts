import { describe, it, expect } from "vitest";
import { WriterTextTableConvertEngine } from "../WriterTextTableConvertEngine";

describe("WriterTextTableConvertEngine", () => {
  it("should convert tab-delimited text to structured table", () => {
    const rawText = "姓名\t年龄\t城市\n张三\t28\t北京\n李四\t32\t上海";
    const res = WriterTextTableConvertEngine.textToTable(rawText);

    expect(res.columnCount).toBe(3);
    expect(res.rows.length).toBe(3);
    expect(res.rows[1][0]).toBe("张三");
    expect(res.rows[1][2]).toBe("北京");
    expect(res.html).toContain("<table");
    expect(res.html).toContain("张三");
  });

  it("should convert table matrix back to delimited text", () => {
    const rows = [
      ["产品", "单价"],
      ["Office", "199"]
    ];
    const text = WriterTextTableConvertEngine.tableToText(rows, ",");
    expect(text).toBe("产品,单价\nOffice ,199");
  });
});
