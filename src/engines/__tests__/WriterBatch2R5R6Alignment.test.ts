import { describe, expect, it } from "vitest";
import { buildCleanBlankTableHtml, validateInsertTableDimensions } from "../WriterDropCapAndTableDialogs";
import { formatDateTimePresets, sanitizeSafeHyperlinkHref } from "../WriterHyperlinkDateSymbolDialogs";
import {
  buildAspectPreservingMultiImagePdfBytes,
  buildCode128BarcodeSvgHtml,
  buildPdf417DocBarcodeSvgHtml,
  buildStandardQrSvgHtml
} from "../WriterSmartChartBarcodeEnvelopeDialogs";
import {
  DEFAULT_KINSOKU,
  NORMAL_DOTM_SECTION,
  NORMAL_DOTM_SETTINGS,
  NORMAL_PARAGRAPH_PROPS,
  NORMAL_RUN_PROPS,
  layoutTypoParagraph,
  type TypoLayoutEnvironment,
  type TypoParagraph
} from "../typo";

function buildMockEnv(): TypoLayoutEnvironment {
  return {
    section: { ...NORMAL_DOTM_SECTION },
    settings: { ...NORMAL_DOTM_SETTINGS },
    kinsokuRules: DEFAULT_KINSOKU,
    measurer: {
      measureAdvanceTw: (text) => text.length * 210,
      measureExtentsTw: () => ({ ascentTw: 200, descentTw: 60 }),
      measureLayoutExtentsTw: () => ({ ascentTw: 200, descentTw: 60, isCjkFont: true })
    },
    columnWidthTw: 4200
  };
}

describe("Writer Batch-2 R5 Table & Hyperlink/DateTime Pure Models", () => {
  it("validates 1..63 columns and 1..600 rows and builds blank table HTML", () => {
    expect(validateInsertTableDimensions("0", "2").isValid).toBe(false);
    expect(validateInsertTableDimensions("64", "2").isValid).toBe(false);
    expect(validateInsertTableDimensions("5", "601").isValid).toBe(false);
    expect(validateInsertTableDimensions("63", "600")).toEqual({ isValid: true, cols: 63, rows: 600 });
    const blankHtml = buildCleanBlankTableHtml(3, 2, "fixed");
    expect(blankHtml).toContain('data-wo-autofit="fixed"');
    expect((blankHtml.match(/<td /g) ?? []).length).toBe(6);
  });

  it("sanitizes unsafe hyperlink protocols and formats Chinese/full-width dates", () => {
    expect(sanitizeSafeHyperlinkHref("javascript:alert(1)")).toBe("https://example.com");
    expect(sanitizeSafeHyperlinkHref("data:text/html,hi")).toBe("https://example.com");
    expect(sanitizeSafeHyperlinkHref("#sectionIntro")).toBe("#sectionIntro");
    expect(sanitizeSafeHyperlinkHref("mailto:a@b.com")).toBe("mailto:a@b.com");
    expect(sanitizeSafeHyperlinkHref("docs.example.org")).toBe("https://docs.example.org");

    const sampleDate = new Date(2026, 10, 19, 14, 30, 0);
    const zhFormats = formatDateTimePresets(sampleDate, "zh", false);
    const fwFormats = formatDateTimePresets(sampleDate, "zh", true);
    expect(zhFormats[0]).toBe("2026年11月19日");
    expect(zhFormats[1]).toBe("二〇二六年十一月十九日");
    expect(fwFormats[0]).toContain("２０２６");
  });
});

describe("Writer Batch-2 R5 DropCap Exclusion & Barcode/Multi-Image PDF", () => {
  it("indents leading N lines for dropped cap and restores full width afterwards", () => {
    const env = buildMockEnv();
    const longText = "首字下沉排版引擎测试文本内容连续折行验证自动回绕到首字下方正常展开满宽段落文字测试补充长句内容确保超过四行以上折行";
    const para: TypoParagraph = {
      props: { ...NORMAL_PARAGRAPH_PROPS, indFirstLineTw: 0 },
      markProps: { ...NORMAL_RUN_PROPS },
      runs: [{ text: longText, props: { ...NORMAL_RUN_PROPS } }],
      dropCap: { mode: "dropped", charText: "首", lines: 2, distTw: 60, fontFamily: "SimSun" },
      floatingZones: [{ side: "left", widthTw: 520, heightTw: 560, gapTw: 60 }]
    };
    const layout = layoutTypoParagraph(para, env);
    expect(layout.lines.length).toBeGreaterThanOrEqual(4);
    expect(layout.lines[0]?.leftTw).toBe(580);
    expect(layout.lines[1]?.leftTw).toBe(580);
    expect(layout.lines[3]?.leftTw).toBe(0);
  });

  it("generates QR, Code128, PDF417 SVGs and aspect-ratio multi-page PDF bytes", () => {
    expect(buildStandardQrSvgHtml("https://example.com")).toContain('data-wo-barcode="qr"');
    expect(buildCode128BarcodeSvgHtml("690123456789")).toContain('data-wo-barcode="code128"');
    expect(buildPdf417DocBarcodeSvgHtml("GB0626-01")).toContain('data-wo-barcode="pdf417"');

    const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
    const pdfBytes = buildAspectPreservingMultiImagePdfBytes([
      { jpegBytes: fakeJpeg, widthPx: 1600, heightPx: 800 },
      { jpegBytes: fakeJpeg, widthPx: 600, heightPx: 1200 }
    ]);
    const pdfText = new TextDecoder().decode(pdfBytes);
    expect(pdfText.startsWith("%PDF-1.4")).toBe(true);
    expect(pdfText).toContain("/Count 2");
    expect(pdfText).toContain("523 0 0 261.5");
  });
});
