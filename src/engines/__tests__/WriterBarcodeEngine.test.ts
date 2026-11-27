import { describe, it, expect } from "vitest";
import { WriterBarcodeEngine } from "../WriterBarcodeEngine";

describe("WriterBarcodeEngine", () => {
  it("should encode Code 128B with correct start and checksum values", () => {
    const codes = WriterBarcodeEngine.encodeCode128B("ABC");
    // Start B = 104, 'A'=33, 'B'=34, 'C'=35
    // Checksum = (104 + 33*1 + 34*2 + 35*3) % 103 = (104 + 33 + 68 + 105) % 103 = 310 % 103 = 1
    expect(codes[0]).toBe(104);
    expect(codes[1]).toBe(33);
    expect(codes[2]).toBe(34);
    expect(codes[3]).toBe(35);
    expect(codes[4]).toBe(1);
  });

  it("should generate vector SVG barcode with crisp paths and embedded text", () => {
    const svg = WriterBarcodeEngine.generateBarcodeSvg("Office-2026", {
      heightMm: 20,
      showText: true
    });

    expect(svg).toContain('<svg xmlns="http://www.w3.org/2000/svg"');
    expect(svg).toContain('height="24.0mm"'); // 20 + 4
    expect(svg).toContain('<path d="M');
    expect(svg).toContain('<text');
    expect(svg).toContain("Office-2026");
  });
});
