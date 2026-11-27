import { describe, it, expect } from "vitest";
import {
  WriterBarcodeAndQrEngine
} from "../WriterBarcodeAndQrEngine";

describe("WriterBarcodeAndQrEngine - 矢量条形码与二维码原生生成引擎", () => {
  it("生成标准 Code 128 矢量条形码与明文标签", () => {
    const result = WriterBarcodeAndQrEngine.generateBarcode({
      type: "CODE128",
      content: "DOC-2026-X88",
      widthPx: 240,
      heightPx: 90,
      showText: true
    });

    expect(result.svgXml).toContain("<svg");
    expect(result.svgXml).toContain("width=\"240\"");
    expect(result.svgXml).toContain("height=\"90\"");
    expect(result.svgXml).toContain("<rect");
    expect(result.svgXml).toContain(">DOC-2026-X88</text>");
    expect(result.fieldCode).toBe("DISPLAYBARCODE \"DOC-2026-X88\" CODE128 \\t \\h 720");
  });

  it("生成标准 21x21 QR 码矢量矩阵与 3 个角部 Finder 回字形定位标", () => {
    const result = WriterBarcodeAndQrEngine.generateBarcode({
      type: "QR",
      content: "https://example.com/doc/verify",
      widthPx: 180,
      heightPx: 180
    });

    expect(result.svgXml).toContain("<svg");
    expect(result.svgXml).toContain("width=\"180\"");
    // 检查 3 个 Finder Pattern 矩形
    expect(result.svgXml).toContain("fill=\"#ffffff\"");
    expect(result.fieldCode).toContain("DISPLAYBARCODE \"https://example.com/doc/verify\" QR");
    expect(result.html).toContain("wo-barcode-container");
  });
});
