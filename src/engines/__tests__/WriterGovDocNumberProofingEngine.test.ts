import { describe, it, expect } from "vitest";
import { WriterGovDocNumberProofingEngine } from "../WriterGovDocNumberProofingEngine";

describe("WriterGovDocNumberProofingEngine", () => {
  it("should validate perfectly compliant official document number", () => {
    const raw = "国办发〔2026〕15号";
    const res = WriterGovDocNumberProofingEngine.proofDocNumber(raw);

    expect(res.isValid).toBe(true);
    expect(res.errors.length).toBe(0);
    expect(res.normalizedText).toBe("国办发〔2026〕15号");
  });

  it("should detect and correct non-standard brackets and leading zeros", () => {
    // 错误包括：使用普通中括号、包含前导零 '08号'
    const raw = "国发[2026]08号";
    const res = WriterGovDocNumberProofingEngine.proofDocNumber(raw);

    expect(res.isValid).toBe(false);
    expect(res.errors.some((e) => e.includes("六角括号"))).toBe(true);
    expect(res.errors.some((e) => e.includes("编虚位"))).toBe(true);
    // 自动纠正为标准六角括号和无前导零
    expect(res.normalizedText).toBe("国发〔2026〕8号");
  });

  it("should fix 2-digit years and remove illegal '第' character", () => {
    const raw = "厅字（26）第3号";
    const res = WriterGovDocNumberProofingEngine.proofDocNumber(raw);

    expect(res.isValid).toBe(false);
    expect(res.errors.some((e) => e.includes("4位完整年份"))).toBe(true);
    expect(res.errors.some((e) => e.includes("严禁加'第'字"))).toBe(true);
    expect(res.normalizedText).toBe("厅字〔2026〕3号");
  });
});
