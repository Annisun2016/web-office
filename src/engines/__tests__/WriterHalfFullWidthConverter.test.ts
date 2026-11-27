import { describe, it, expect } from "vitest";
import { WriterHalfFullWidthConverter } from "../WriterHalfFullWidthConverter";

describe("WriterHalfFullWidthConverter", () => {
  it("should convert half-width punctuation to full-width without breaking protected URLs", () => {
    const raw = "通知:请参阅文档(http://example.com/test?id=1,2),并准时回复!";
    const full = WriterHalfFullWidthConverter.toFullWidth(raw);

    // 中文标点被转为全角
    expect(full).toContain("通知：");
    expect(full).toContain("（");
    expect(full).toContain("），并准时回复！");
    // URL 内的冒号、斜杠、逗号、问号保持半角不变
    expect(full).toContain("http://example.com/test?id=1,2");
  });

  it("should convert full-width punctuation back to half-width", () => {
    const raw = "会议议程：首先【汇报】，其次《讨论》。";
    const half = WriterHalfFullWidthConverter.toHalfWidth(raw);

    expect(half).toBe("会议议程:首先[汇报],其次<讨论>.");
  });

  it("should optionally convert alphanumeric characters", () => {
    const raw = "2026年Office";
    const full = WriterHalfFullWidthConverter.toFullWidth(raw, {
      convertAlphanumeric: true,
      preserveUrlsAndEmails: false
    });

    expect(full).toBe("２０２６年Ｏｆｆｉｃｅ");

    const restored = WriterHalfFullWidthConverter.toHalfWidth(full, {
      convertAlphanumeric: true
    });
    expect(restored).toBe("2026年Office");
  });
});
