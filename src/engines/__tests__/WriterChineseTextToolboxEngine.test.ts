import { describe, it, expect } from "vitest";
import {
  WriterChineseTextToolboxEngine
} from "../WriterChineseTextToolboxEngine";

describe("WriterChineseTextToolboxEngine - 中文排版文字工具箱与一键规整", () => {
  it("removeEmptyParagraphs 清除纯空白与全角空格段落", () => {
    const raw = ["段落一", "", "   ", "\u3000\u3000", "段落二", ""];
    const { cleaned, removedCount } = WriterChineseTextToolboxEngine.removeEmptyParagraphs(raw);

    expect(cleaned).toEqual(["段落一", "段落二"]);
    expect(removedCount).toBe(4);
  });

  it("applyFirstLineIndent 自动规范正文首行缩进 2 字符", () => {
    const raw = ["段落没有缩进", "  已经有半角空格", "\u3000\u3000已经符合规范的段落"];
    const { cleaned, modifiedCount } = WriterChineseTextToolboxEngine.applyFirstLineIndent(raw, 2);

    expect(cleaned[0]).toBe("\u3000\u3000段落没有缩进");
    expect(cleaned[1]).toBe("\u3000\u3000已经有半角空格");
    expect(cleaned[2]).toBe("\u3000\u3000已经符合规范的段落");
    expect(modifiedCount).toBe(2);
  });

  it("convertPunctuation 准确进行半角全角互转且保护数字小数位", () => {
    const half = "注意:当前数值为 3.14, 请核实(已确认)!";
    const toFull = WriterChineseTextToolboxEngine.convertPunctuation(half, true);
    expect(toFull.result).toBe("注意：当前数值为 3.14， 请核实（已确认）！");
    expect(toFull.count).toBeGreaterThan(0);

    const full = "注意：当前数值为 3.14， 请核实（已确认）！";
    const toHalf = WriterChineseTextToolboxEngine.convertPunctuation(full, false);
    expect(toHalf.result).toBe("注意:当前数值为 3.14, 请核实(已确认)!");
  });

  it("oneClickFormatChineseDocument 复合一键排版规整并返回清洗统计", () => {
    const raw = [
      "",
      "这是一篇测试文章, 需要进行规范化排版.",
      "   ",
      "第二段包含多余的   空格\v以及软换行符!"
    ];

    const result = WriterChineseTextToolboxEngine.oneClickFormatChineseDocument(raw);

    expect(result.paragraphs.length).toBe(2);
    expect(result.paragraphs[0]).toBe("\u3000\u3000这是一篇测试文章， 需要进行规范化排版。");
    expect(result.paragraphs[1]).toContain("\u3000\u3000第二段包含多余的 空格\n以及软换行符！");
    expect(result.stats.removedEmptyParagraphsCount).toBe(2);
    expect(result.stats.indentedParagraphsCount).toBe(2);
    expect(result.stats.convertedPunctuationCount).toBeGreaterThan(0);
  });
});
