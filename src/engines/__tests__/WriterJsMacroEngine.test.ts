import { describe, it, expect } from "vitest";
import {
  WriterJsMacroEngine,
  OfficeMacroEnums,
  type JsMacroDocumentSnapshot
} from "../WriterJsMacroEngine";

describe("WriterJsMacroEngine - JS 宏沙箱执行引擎与对象模型", () => {
  const createInitialSnapshot = (): JsMacroDocumentSnapshot => ({
    paragraphs: [
      { text: "第一段正文", bold: false, fontSize: 12 },
      { text: "第二段标题", bold: true, fontSize: 16 }
    ],
    tables: [],
    selectionText: "当前选区"
  });

  it("支持通过 Paragraphs.Item 与 Range 修改段落文本和字体样式", () => {
    const snapshot = createInitialSnapshot();
    const macroCode = `
      var para = ActiveDocument.Paragraphs.Item(1);
      para.Range.Text = "经宏脚本修改的第一段";
      para.Range.Font.Bold = true;
      para.Range.Font.Size = 14;
      para.Range.Font.Color = "#ff0000";

      var newPara = ActiveDocument.Paragraphs.Add();
      newPara.Range.Text = "这是动态添加的第三段";
    `;

    const result = WriterJsMacroEngine.executeMacro(macroCode, snapshot);

    expect(result.success).toBe(true);
    expect(result.snapshot.paragraphs.length).toBe(3);
    expect(result.snapshot.paragraphs[0].text).toBe("经宏脚本修改的第一段");
    expect(result.snapshot.paragraphs[0].bold).toBe(true);
    expect(result.snapshot.paragraphs[0].fontSize).toBe(14);
    expect(result.snapshot.paragraphs[0].color).toBe("#ff0000");
    expect(result.snapshot.paragraphs[2].text).toBe("这是动态添加的第三段");
    expect(result.changesCount).toBeGreaterThan(0);
  });

  it("支持通过 Tables.Add 与 Cell.Range 动态插入并填写二维表格", () => {
    const snapshot = createInitialSnapshot();
    const macroCode = `
      var tbl = ActiveDocument.Tables.Add(null, 3, 2);
      tbl.Cell(1, 1).Range.Text = "姓名";
      tbl.Cell(1, 2).Range.Text = "得分";
      tbl.Cell(2, 1).Range.Text = "张三";
      tbl.Cell(2, 2).Range.Text = "98";
      tbl.Cell(3, 1).Range.Text = "李四";
      tbl.Cell(3, 2).Range.Text = "100";
    `;

    const result = WriterJsMacroEngine.executeMacro(macroCode, snapshot);

    expect(result.success).toBe(true);
    expect(result.snapshot.tables.length).toBe(1);
    const table = result.snapshot.tables[0];
    expect(table.rows).toBe(3);
    expect(table.cols).toBe(2);
    expect(table.cells[0][0]).toBe("姓名");
    expect(table.cells[1][1]).toBe("98");
    expect(table.cells[2][0]).toBe("李四");
    expect(table.cells[2][1]).toBe("100");
  });

  it("支持 Selection.TypeText 模拟光标键入并支持 console.log 日志截获", () => {
    const snapshot = createInitialSnapshot();
    const macroCode = `
      console.log("启动宏执行，当前段落数:", ActiveDocument.Paragraphs.Count);
      Selection.TypeText("【前缀】");
      console.warn("警示消息示例");
    `;

    const result = WriterJsMacroEngine.executeMacro(macroCode, snapshot);

    expect(result.success).toBe(true);
    expect(result.logs.length).toBe(2);
    expect(result.logs[0]).toContain("启动宏执行，当前段落数: 2");
    expect(result.logs[1]).toContain("[WARN] 警示消息示例");
    expect(result.snapshot.paragraphs[0].text).toContain("【前缀】");
  });

  it("严格沙箱隔离：拦截访问 window/document/fetch 等宿主危险对象", () => {
    const snapshot = createInitialSnapshot();
    const macroCode = `
      if (typeof window !== "undefined" && window !== undefined) {
        throw new Error("window 对象未被隔离");
      }
      if (typeof document !== "undefined" && document !== undefined) {
        throw new Error("document 对象未被隔离");
      }
      if (typeof fetch !== "undefined" && fetch !== undefined) {
        throw new Error("fetch 对象未被隔离");
      }
    `;

    const result = WriterJsMacroEngine.executeMacro(macroCode, snapshot);
    expect(result.success).toBe(true);
  });

  it("代码语法或运行时异常时优雅返回错误信息而不会崩溃进程", () => {
    const snapshot = createInitialSnapshot();
    const brokenCode = `
      var p = ActiveDocument.Paragraphs.Item(99);
      throw new Error("用户脚本手动抛出异常");
    `;

    const result = WriterJsMacroEngine.executeMacro(brokenCode, snapshot);
    expect(result.success).toBe(false);
    expect(result.error).toContain("用户脚本手动抛出异常");
  });

  it("内置提供 OfficeMacroEnums 枚举常量支持对齐等操作", () => {
    expect(OfficeMacroEnums.wdAlignParagraphCenter).toBe(1);
    expect(OfficeMacroEnums.wdAlignParagraphJustify).toBe(3);
    expect(OfficeMacroEnums.wdStory).toBe(6);
  });
});
