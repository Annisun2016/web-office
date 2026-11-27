import { describe, expect, it } from "vitest";
import {
  COMMON_GOV_CJK_CHARSET,
  extractGlyph16x16FeatureVector,
  loadLocalOcrModelWeightBundle,
  recognizeCjkOfflineOcrFromRgba
} from "../OfflineCjkOcrModelEngine";
import { binarizeGrayscaleImage, convertRgbaToGrayscale } from "../OfflineLocalOcrEngine";
import {
  isFullwidthSquareCjkGlyph,
  isSquareCjkMetricFamily,
  quantizeLineAdvancesWithErrorDiffusion
} from "../typo/TypoFontMetrics";

function drawBinaryPatternToRgba(pattern: readonly string[], scale = 2): { width: number; height: number; rgba: Uint8Array } {
  const rows = pattern.length;
  const cols = pattern[0].length;
  const pad = 4;
  const width = cols * scale + pad * 2;
  const height = rows * scale + pad * 2;
  const rgba = new Uint8Array(width * height * 4).fill(255);
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      if (pattern[r][c] !== "1") continue;
      for (let dy = 0; dy < scale; dy += 1) {
        for (let dx = 0; dx < scale; dx += 1) {
          const p = ((pad + r * scale + dy) * width + (pad + c * scale + dx)) * 4;
          rgba[p] = 10; rgba[p + 1] = 10; rgba[p + 2] = 10; rgba[p + 3] = 255;
        }
      }
    }
  }
  return { width, height, rgba };
}

describe("离线中文 16x16 多特征 OCR 模型与亚像素排版校准实证 (O-01..O-02, T-01..T-02)", () => {
  it("O-01 & O-02: 304 维多通道特征提取、本地权重包热挂载与离线中文扫描识别双层输出", () => {
    expect(COMMON_GOV_CJK_CHARSET.length).toBeGreaterThan(400);
    const zhongPat = [
      "00011000",
      "00011000",
      "11111111",
      "10011001",
      "10011001",
      "11111111",
      "00011000",
      "00011000"
    ];
    const wenPat = [
      "00011000",
      "11111111",
      "00100100",
      "00100100",
      "00011000",
      "00100100",
      "01000010",
      "10000001"
    ];
    const imgZhong = drawBinaryPatternToRgba(zhongPat, 2);
    const imgWen = drawBinaryPatternToRgba(wenPat, 2);
    const binZ = binarizeGrayscaleImage(convertRgbaToGrayscale(imgZhong.rgba, imgZhong.width, imgZhong.height));
    const binW = binarizeGrayscaleImage(convertRgbaToGrayscale(imgWen.rgba, imgWen.width, imgWen.height));
    const vecZ = extractGlyph16x16FeatureVector(binZ, imgZhong.width, 4, 4, imgZhong.width - 5, imgZhong.height - 5);
    const vecW = extractGlyph16x16FeatureVector(binW, imgWen.width, 4, 4, imgWen.width - 5, imgWen.height - 5);

    const prototypes = loadLocalOcrModelWeightBundle({
      version: "1.0",
      modelName: "office-offline-cjk-16x16",
      featureDim: 304,
      entries: [
        { label: "中", vector: Array.from(vecZ) },
        { label: "文", vector: Array.from(vecW) }
      ]
    });
    const ocrZ = recognizeCjkOfflineOcrFromRgba(imgZhong, prototypes);
    expect(ocrZ.fullText).toBe("中");
    expect(ocrZ.averageConfidence).toBeGreaterThan(0.95);
    expect(ocrZ.pdfInvisibleTextStream).toContain("(中) Tj");

    const ocrW = recognizeCjkOfflineOcrFromRgba(imgWen, prototypes);
    expect(ocrW.fullText).toBe("文");
  });

  it("T-01 & T-02: 全角 CJK 字符严格 1.0em 锁定与亚像素误差扩散消除累计断行漂移", () => {
    expect(isFullwidthSquareCjkGlyph("中")).toBe(true);
    expect(isFullwidthSquareCjkGlyph("。")).toBe(true);
    expect(isFullwidthSquareCjkGlyph("A")).toBe(false);
    expect(isSquareCjkMetricFamily('SimSun, "Songti SC", serif')).toBe(true);
    expect(isSquareCjkMetricFamily("Calibri, Carlito, sans-serif")).toBe(false);

    // 40 个 10.4 twips 的西文字符：真实总宽 = 416.0；逐字 Math.round 会漂移成 400（误差 16 twips ≈ 1.1px）
    // 经过误差扩散量化器后，总宽严格等于 416（误差 0 twips）
    const rawAdvances = Array.from({ length: 40 }, () => 10.4);
    const quantized = quantizeLineAdvancesWithErrorDiffusion(rawAdvances);
    const totalQuantized = quantized.reduce((acc, val) => acc + val, 0);
    expect(totalQuantized).toBe(416);
  });
});
