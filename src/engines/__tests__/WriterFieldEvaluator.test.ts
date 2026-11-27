import { describe, expect, it } from "vitest";
import {
  evaluateWriterFieldCode,
  type FieldEvalEnvironment
} from "../WriterAutoCorrectAndFields";
import {
  formatCustomDate,
  formatCustomNumber,
  tokenizeFieldCode
} from "../WriterFieldEvaluator";

describe("WriterFieldEvaluator 高级 Word 域代码求值引擎", () => {
  it("应正确解析带引号参数与开关的域代码标记", () => {
    const rawCode = 'IF PAGE > 1 "第 2 页之后" "第一页" \\# "0.00"';
    const tokens = tokenizeFieldCode(rawCode);

    expect(tokens.head).toBe("IF");
    expect(tokens.argumentsList).toEqual(["PAGE", ">", "1", "第 2 页之后", "第一页"]);
    expect(tokens.switches.get("\\#")).toBe("0.00");
  });

  it("应支持条件分支域 IF 的数值与文本求值", () => {
    const env: FieldEvalEnvironment = {
      pageNumber: 2,
      totalPages: 10,
      docTitle: "年度报告"
    };

    const resultTrue = evaluateWriterFieldCode('IF PAGE > 1 "多页文档" "单页文档"', env);
    expect(resultTrue).toBe("多页文档");

    const resultFalse = evaluateWriterFieldCode('IF PAGE = 1 "封面" "正文"', env);
    expect(resultFalse).toBe("正文");

    const resultString = evaluateWriterFieldCode('IF TITLE = "年度报告" "已命名" "未命名"', env);
    expect(resultString).toBe("已命名");
  });

  it("应支持样式引用域 STYLEREF 查找最近标题", () => {
    const env: FieldEvalEnvironment = {
      headings: ["第 1 章 引言", "第 2 章 核心原理", "第 3 章 总结"]
    };

    const matchedHeading = evaluateWriterFieldCode("STYLEREF 核心原理", env);
    expect(matchedHeading).toBe("第 2 章 核心原理");

    const fallbackHeading = evaluateWriterFieldCode("STYLEREF 不存在的内容", env);
    expect(fallbackHeading).toBe("第 1 章 引言");
  });

  it("应支持文件名域 FILENAME 及其路径开关", () => {
    const env: FieldEvalEnvironment = { docTitle: "架构规范" };

    const baseName = evaluateWriterFieldCode("FILENAME", env);
    expect(baseName).toBe("架构规范.docx");

    const fullPath = evaluateWriterFieldCode("FILENAME \\p", env);
    expect(fullPath).toBe("/workspace/架构规范.docx");
  });

  it("应支持日期格式开关与数字格式开关", () => {
    const fixedDate = new Date(2026, 10, 20, 14, 30, 15);
    const dateFormatted = formatCustomDate(fixedDate, "yyyy-MM-dd HH:mm:ss");
    expect(dateFormatted).toBe("2026-11-20 14:30:15");

    const numberFormattedDecimal = formatCustomNumber(42, "0.00");
    expect(numberFormattedDecimal).toBe("42.00");

    const numberFormattedPercent = formatCustomNumber(0.85, "0%");
    expect(numberFormattedPercent).toBe("85%");

    const numberFormattedPad = formatCustomNumber(7, "0000");
    expect(numberFormattedPad).toBe("0007");
  });

  it("应支持 PAGE 域结合数字格式开关格式化输出", () => {
    const env: FieldEvalEnvironment = { pageNumber: 5 };
    const result = evaluateWriterFieldCode('PAGE \\# "000"', env);
    expect(result).toBe("005");
  });

  it("应支持嵌套大括号嵌套域递归求值", () => {
    const env: FieldEvalEnvironment = { pageNumber: 3 };
    const nestedCode = 'IF { PAGE } > 1 "多页正文" "第一页"';
    const result = evaluateWriterFieldCode(nestedCode, env);
    expect(result).toBe("多页正文");
  });

  it("应支持基本算术公式域表达式计算", () => {
    const sumResult = evaluateWriterFieldCode("= 12 + 28");
    expect(sumResult).toBe("40");

    const complexResult = evaluateWriterFieldCode("= (10 + 20) * 3");
    expect(complexResult).toBe("90");
  });
});
