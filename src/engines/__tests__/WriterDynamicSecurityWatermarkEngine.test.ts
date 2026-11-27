import { describe, it, expect } from "vitest";
import { WriterDynamicSecurityWatermarkEngine } from "../WriterDynamicSecurityWatermarkEngine";

describe("WriterDynamicSecurityWatermarkEngine", () => {
  it("should generate full screen tiled watermark overlay with user metadata", () => {
    const overlayHtml = WriterDynamicSecurityWatermarkEngine.generateWatermarkOverlay({
      userName: "张三",
      userCode: "EMP0088",
      timestamp: "2026-03-25 14:00:00",
      opacity: 0.15,
      rotationDeg: -30
    });

    expect(overlayHtml).toContain("wo-security-watermark-overlay");
    expect(overlayHtml).toContain("data:image/svg+xml;base64,");
    expect(overlayHtml).toContain("background-repeat:repeat;");
    expect(overlayHtml).toContain("pointer-events:none;");
  });
});
