import { describe, expect, it } from "vitest";
import { unfilterPngPredictorBytes } from "../PdfIncrementalXrefAndMatrixCodec";
import { exportWppSlidesToPptxBytes } from "../PptxCodec";
import { parseToUnicodeCMapInfo } from "../WoContentRecognizeAndPdfStream";
import { decodeZipArchive } from "../ZipArchiveCodec";
import type { WppSlideData } from "../WppPresentationCanvas";

const DECODER = new TextDecoder("utf-8");

describe("P-04 桌面办公pptxrw@0xee422 标准 <p:timing> 动画时间轴导出核对", () => {
  it("带动画图层应导出含 mainSeq、clickEffect/withEffect/afterEffect 与 spTgt 的完整时间轴", async () => {
    const slides: WppSlideData[] = [
      {
        slideId: "s1",
        headline: "动画测试页",
        subtitle: "",
        bullets: [],
        speakerNotes: "",
        stageLayers: [
          {
            layerId: "l1",
            layerKind: "shape",
            leftPx: 100,
            topPx: 120,
            widthPx: 200,
            heightPx: 80,
            textContent: "元素1",
            animationType: "fade",
            animationTrigger: "onClick"
          } as WppSlideData["stageLayers"] extends Array<infer T> ? T : never,
          {
            layerId: "l2",
            layerKind: "shape",
            leftPx: 340,
            topPx: 120,
            widthPx: 200,
            heightPx: 80,
            textContent: "元素2",
            animationType: "flyIn",
            animationTrigger: "withPrev"
          } as WppSlideData["stageLayers"] extends Array<infer T> ? T : never
        ]
      }
    ];
    const pptxBytes = await exportWppSlidesToPptxBytes(slides);
    const entries = await decodeZipArchive(pptxBytes);
    const slide1Bytes = entries.get("ppt/slides/slide1.xml");
    expect(slide1Bytes).toBeDefined();
    const xml = DECODER.decode(slide1Bytes!);
    expect(xml).toContain('nodeType="mainSeq"');
    expect(xml).toContain('nodeType="clickEffect"');
    expect(xml).toContain('nodeType="withEffect"');
    expect(xml).toContain("<p:spTgt spid=");
  });
});

describe("F-02 & F-03 桌面办公pdfcore@0x1a97e0e 混合 CMap 与 @0x169b34a 亚字节 PNG Predictor 核对", () => {
  it("混合 1/2 字节 codespacerange 不应被 bfchar 覆写为固定字节，且 bfrange 应容忍十六进制空白", () => {
    const cmapStream = [
      "2 begincodespacerange",
      "<00> <7F>",
      "<8140> <FEFE>",
      "endcodespacerange",
      "1 beginbfchar",
      "<41> <0041>",
      "endbfchar",
      "1 beginbfrange",
      "<8140> <8141> < 4E 2D >",
      "endbfrange"
    ].join("\n");
    const info = parseToUnicodeCMapInfo(cmapStream);
    expect(info.codeUnitBytes).toBe(0);
    expect(info.cmapTable.get(0x41)).toBe("A");
    expect(info.cmapTable.get(0x8140)).toBe("中");
    expect(info.cmapTable.get(0x8141)).toBe(String.fromCharCode(0x4e2e));
  });

  it("1-bit 16 列亚字节 PNG Predictor 应按真实 2 字节/行解滤而非错误膨胀为 16 字节", () => {
    // 2 rows, each row = 1 filter byte (Up=2) + 2 data bytes (16 cols * 1 bpc / 8 = 2 bytes)
    const encoded = new Uint8Array([
      0, 0xaa, 0x55, // row 0: None -> [0xaa, 0x55]
      2, 0x01, 0x02  // row 1: Up   -> [0xab, 0x57]
    ]);
    const decoded = unfilterPngPredictorBytes(encoded, 12, 16, 1, 1, 1);
    expect(Array.from(decoded)).toEqual([0xaa, 0x55, 0xab, 0x57]);
  });
});
