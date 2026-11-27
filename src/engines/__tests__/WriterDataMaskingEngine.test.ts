import { describe, it, expect } from "vitest";
import { WriterDataMaskingEngine } from "../WriterDataMaskingEngine";

describe("WriterDataMaskingEngine", () => {
  it("should validate ID card checksum correctly", () => {
    // 11010519491231002X (标准合法身份证)
    expect(WriterDataMaskingEngine.isValidIdCardChecksum("11010519491231002X")).toBe(true);
    expect(WriterDataMaskingEngine.isValidIdCardChecksum("110105194912310020")).toBe(false);
  });

  it("should mask valid ID cards, phones, and bank cards in text", () => {
    const text = "客户张三，身份证11010519491231002X，联系电话13812345678，银行卡6222020200001235。";
    const res = WriterDataMaskingEngine.maskDocumentText(text);

    expect(res.idCardCount).toBe(1);
    expect(res.phoneCount).toBe(1);
    expect(res.bankCardCount).toBe(1);
    expect(res.maskedText).toContain("1101**********002X");
    expect(res.maskedText).toContain("138****5678");
    expect(res.maskedText).toContain("6222********1235");
  });

  it("should support redact strategy to completely remove sensitive data", () => {
    const text = "请致电13987654321处理。";
    const res = WriterDataMaskingEngine.maskDocumentText(text, {
      strategy: "redact"
    });

    expect(res.maskedText).toBe("请致电[已脱敏手机号]处理。");
  });
});
