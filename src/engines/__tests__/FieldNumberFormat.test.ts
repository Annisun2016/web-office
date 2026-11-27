import { describe, expect, it } from "vitest";
import {
  FieldNumberInputError,
  INSERT_NUMBER_SWITCHES,
  buildFieldCode,
  buildSwitchListLabel,
  formatFieldNumber
} from "../FieldNumberFormat";

describe("FieldNumberFormat（插入数字）", () => {
  it("14 个格式开关及其顺序", () => {
    expect(INSERT_NUMBER_SWITCHES).toEqual([
      "Arabic", "ALPHABETIC", "alphabetic", "ROMAN", "roman", "ZODIAC1", "ZODIAC2",
      "CHINESENUM2", "CHINESENUM3", "CHINESENUM4", "GB1", "GB2", "GB3", "GB4"
    ]);
  });

  it("中文大写数字为“一”类，中文大写数字2为“壹”类，人民币大写以元整结尾", () => {
    expect(formatFieldNumber(123, "CHINESENUM2")).toBe("一百二十三");
    expect(formatFieldNumber(123, "CHINESENUM3")).toBe("壹佰贰拾叁");
    expect(formatFieldNumber(123, "CHINESENUM4")).toBe("壹佰贰拾叁元整");
    expect(formatFieldNumber(12.5, "CHINESENUM4")).toBe("壹拾贰元伍角");
  });

  it("字母、罗马、天干地支与带圈数字", () => {
    expect(formatFieldNumber(28, "ALPHABETIC")).toBe("BB");
    expect(formatFieldNumber(3, "alphabetic")).toBe("c");
    expect(formatFieldNumber(1994, "ROMAN")).toBe("MCMXCIV");
    expect(formatFieldNumber(4, "roman")).toBe("iv");
    expect(formatFieldNumber(3, "ZODIAC1")).toBe("丙");
    expect(formatFieldNumber(12, "ZODIAC2")).toBe("亥");
    expect(formatFieldNumber(20, "GB2")).toBe("⒇");
    expect(formatFieldNumber(10, "GB3")).toBe("⑩");
    expect(formatFieldNumber(1, "GB4")).toBe("㈠");
  });

  it("非法输入与超出范围给出对话框提示文字", () => {
    expect(() => formatFieldNumber(1.5, "Arabic")).toThrow(FieldNumberInputError);
    expect(() => formatFieldNumber(1.5, "Arabic")).toThrow("要求输入正确的数字。");
    expect(() => formatFieldNumber(11, "GB3")).toThrow("数字必须介于1和10之间。");
  });

  it("列表文字与域代码", () => {
    expect(buildSwitchListLabel("ZODIAC1")).toBe("甲,乙,丙 ...");
    expect(buildSwitchListLabel("ROMAN")).toBe("I,II,III,...");
    expect(buildSwitchListLabel("CHINESENUM4")).toBe("壹元整,贰元整,叁元整 ...");
    expect(buildFieldCode(123, "CHINESENUM3")).toBe("= 123 \\* CHINESENUM3");
  });
});
