import { describe, it, expect } from "vitest";
import { WriterChineseCurrencyEngine } from "../WriterChineseCurrencyEngine";

describe("WriterChineseCurrencyEngine", () => {
  it("should convert zero and small decimals accurately", () => {
    expect(WriterChineseCurrencyEngine.convertToChineseCurrency(0)).toBe("零元整");
    expect(WriterChineseCurrencyEngine.convertToChineseCurrency(0.5)).toBe("伍角");
    expect(WriterChineseCurrencyEngine.convertToChineseCurrency(0.08)).toBe("零捌分");
    expect(WriterChineseCurrencyEngine.convertToChineseCurrency(0.58)).toBe("伍角捌分");
  });

  it("should convert integer amounts with correct unit suffixes", () => {
    expect(WriterChineseCurrencyEngine.convertToChineseCurrency(100)).toBe("壹佰元整");
    expect(WriterChineseCurrencyEngine.convertToChineseCurrency(1000)).toBe("壹仟元整");
    expect(WriterChineseCurrencyEngine.convertToChineseCurrency(10000)).toBe("壹万元整");
    expect(WriterChineseCurrencyEngine.convertToChineseCurrency(100000000)).toBe("壹亿元整");
  });

  it("should convert complex numbers with consecutive zeros and fractions", () => {
    expect(WriterChineseCurrencyEngine.convertToChineseCurrency(1005.02)).toBe("壹仟零伍元零贰分");
    expect(WriterChineseCurrencyEngine.convertToChineseCurrency(1234567.89)).toBe(
      "壹佰贰拾叁万肆仟伍佰陆拾柒元捌角玖分"
    );
  });

  it("should handle negative numbers and string inputs", () => {
    expect(WriterChineseCurrencyEngine.convertToChineseCurrency("-123.45")).toBe("负壹佰贰拾叁元肆角伍分");
    expect(WriterChineseCurrencyEngine.convertToChineseCurrency("invalid")).toBe("零元整");
  });
});
