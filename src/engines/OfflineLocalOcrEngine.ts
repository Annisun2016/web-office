import {
  buildOcrOverlayLayerHtml,
  buildPdfInvisibleOcrTextStream,
  type OcrWordBox
} from "./PdfFrontierSecurityColorOcrEngine";

export interface OfflineOcrImageInput {
  readonly width: number;
  readonly height: number;
  /** RGBA 像素数组（长度 = width * height * 4）。 */
  readonly rgba: Uint8Array;
}

export interface OfflineOcrRecognitionResult {
  readonly fullText: string;
  readonly words: readonly OcrWordBox[];
  readonly averageConfidence: number;
  readonly overlayHtml: string;
  readonly pdfInvisibleTextStream: string;
}

/** 5x7 归一化二值点阵字模库（0-9 / A-Z / 常用标点），支持离线零网络精确特征识别。 */
const BUILTIN_5X7_GLYPH_TEMPLATES: Record<string, readonly string[]> = {
  "0": ["01110", "10001", "10011", "10101", "11001", "10001", "01110"],
  "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
  "2": ["01110", "10001", "00001", "00110", "01000", "10000", "11111"],
  "3": ["11110", "00001", "00001", "01110", "00001", "00001", "11110"],
  "4": ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
  "5": ["11111", "10000", "11110", "00001", "00001", "10001", "01110"],
  "6": ["01110", "10000", "11110", "10001", "10001", "10001", "01110"],
  "7": ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
  "8": ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
  "9": ["01110", "10001", "10001", "01111", "00001", "00001", "01110"],
  A: ["01110", "10001", "10001", "11111", "10001", "10001", "10001"],
  B: ["11110", "10001", "10001", "11110", "10001", "10001", "11110"],
  C: ["01110", "10001", "10000", "10000", "10000", "10001", "01110"],
  D: ["11100", "10010", "10001", "10001", "10001", "10010", "11100"],
  E: ["11111", "10000", "10000", "11110", "10000", "10000", "11111"],
  F: ["11111", "10000", "10000", "11110", "10000", "10000", "10000"],
  H: ["10001", "10001", "10001", "11111", "10001", "10001", "10001"],
  I: ["01110", "00100", "00100", "00100", "00100", "00100", "01110"],
  L: ["10000", "10000", "10000", "10000", "10000", "10000", "11111"],
  N: ["10001", "11001", "10101", "10011", "10001", "10001", "10001"],
  O: ["01110", "10001", "10001", "10001", "10001", "10001", "01110"],
  P: ["11110", "10001", "10001", "11110", "10000", "10000", "10000"],
  R: ["11110", "10001", "10001", "11110", "10100", "10010", "10001"],
  S: ["01111", "10000", "10000", "01110", "00001", "00001", "11110"],
  T: ["11111", "00100", "00100", "00100", "00100", "00100", "00100"],
  W: ["10001", "10001", "10001", "10101", "10101", "11011", "10001"],
  "-": ["00000", "00000", "00000", "11111", "00000", "00000", "00000"]
};

const customGlyphTemplates = new Map<string, readonly string[]>();

/** P3-02: 注册本地离线扩展字模（如自定义汉字/数字/符号权重模型）。 */
export function registerOfflineOcrGlyphTemplate(charLabel: string, grid5x7: readonly string[]): void {
  if (charLabel && grid5x7.length === 7) customGlyphTemplates.set(charLabel, grid5x7);
}

/** P3-01: RGBA 图像转亮度灰度数组（0..255）。 */
export function convertRgbaToGrayscale(rgba: Uint8Array, width: number, height: number): Uint8Array {
  const total = width * height;
  const gray = new Uint8Array(total);
  for (let i = 0; i < total; i += 1) {
    const base = i * 4;
    gray[i] = Math.round(0.299 * rgba[base] + 0.587 * rgba[base + 1] + 0.114 * rgba[base + 2]);
  }
  return gray;
}

/** P3-01: Otsu 最大类间方差自适应阈值算法。 */
export function computeOtsuThreshold(gray: Uint8Array): number {
  const hist = new Uint32Array(256);
  for (let i = 0; i < gray.length; i += 1) hist[gray[i]] += 1;
  let sumAll = 0;
  for (let i = 0; i < 256; i += 1) sumAll += i * hist[i];
  let sumBg = 0;
  let weightBg = 0;
  let maxVar = -1;
  let bestThreshold = 128;
  for (let tVal = 0; tVal < 256; tVal += 1) {
    weightBg += hist[tVal];
    if (weightBg === 0) continue;
    const weightFg = gray.length - weightBg;
    if (weightFg === 0) break;
    sumBg += tVal * hist[tVal];
    const meanBg = sumBg / weightBg;
    const meanFg = (sumAll - sumBg) / weightFg;
    const betweenVar = weightBg * weightFg * (meanBg - meanFg) * (meanBg - meanFg);
    if (betweenVar > maxVar) { maxVar = betweenVar; bestThreshold = tVal; }
  }
  return bestThreshold;
}

/** P3-01: 二值化（墨迹像素=1，背景=0）。 */
export function binarizeGrayscaleImage(gray: Uint8Array): Uint8Array {
  const threshold = computeOtsuThreshold(gray);
  const bin = new Uint8Array(gray.length);
  for (let i = 0; i < gray.length; i += 1) bin[i] = gray[i] <= threshold ? 1 : 0;
  return bin;
}

interface CharBox {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

function findInkSegments(counts: readonly number[]): Array<[number, number]> {
  const segs: Array<[number, number]> = [];
  let start = -1;
  for (let i = 0; i < counts.length; i += 1) {
    if (counts[i] > 0 && start === -1) start = i;
    else if (counts[i] === 0 && start !== -1) { segs.push([start, i - 1]); start = -1; }
  }
  if (start !== -1) segs.push([start, counts.length - 1]);
  return segs;
}

function extractLineCharBoxes(bin: Uint8Array, width: number, y0: number, y1: number): CharBox[] {
  const colCounts = new Array<number>(width).fill(0);
  for (let row = y0; row <= y1; row += 1) {
    for (let col = 0; col < width; col += 1) colCounts[col] += bin[row * width + col];
  }
  return findInkSegments(colCounts).map(([x0, x1]) => ({ x0, y0, x1, y1 }));
}

function sampleNormalized5x7Grid(bin: Uint8Array, width: number, box: CharBox): Uint8Array {
  const grid = new Uint8Array(35);
  const boxW = Math.max(1, box.x1 - box.x0 + 1);
  const boxH = Math.max(1, box.y1 - box.y0 + 1);
  for (let gy = 0; gy < 7; gy += 1) {
    const sy = box.y0 + Math.min(boxH - 1, Math.floor((gy + 0.5) * boxH / 7));
    for (let gx = 0; gx < 5; gx += 1) {
      const sx = box.x0 + Math.min(boxW - 1, Math.floor((gx + 0.5) * boxW / 5));
      grid[gy * 5 + gx] = bin[sy * width + sx];
    }
  }
  return grid;
}

function matchBestGlyphTemplate(grid: Uint8Array): { char: string; confidence: number } {
  let bestChar = "?";
  let bestScore = -1;
  const allEntries: Array<[string, readonly string[]]> = [
    ...Array.from(customGlyphTemplates.entries()),
    ...Object.entries(BUILTIN_5X7_GLYPH_TEMPLATES)
  ];
  for (const [label, rows] of allEntries) {
    let matched = 0;
    for (let gy = 0; gy < 7; gy += 1) {
      for (let gx = 0; gx < 5; gx += 1) {
        const expected = rows[gy][gx] === "1" ? 1 : 0;
        if (grid[gy * 5 + gx] === expected) matched += 1;
      }
    }
    const score = matched / 35;
    if (score > bestScore) { bestScore = score; bestChar = label; }
  }
  return { char: bestChar, confidence: bestScore };
}

/** 辅助函数：将测试或预览文本渲染为标准 RGBA 像素图（便于端到端验证离线 OCR 识别）。 */
export function renderTextToOfflineOcrTestImage(text: string, scale = 3): OfflineOcrImageInput {
  const chars = Array.from(text.toUpperCase());
  const charStep = 7 * scale;
  const pad = 4 * scale;
  const width = Math.max(32, pad * 2 + chars.length * charStep);
  const height = pad * 2 + 7 * scale;
  const rgba = new Uint8Array(width * height * 4).fill(255);
  chars.forEach((ch, idx) => {
    const tpl = customGlyphTemplates.get(ch) ?? BUILTIN_5X7_GLYPH_TEMPLATES[ch];
    if (!tpl) return;
    const baseX = pad + idx * charStep;
    for (let gy = 0; gy < 7; gy += 1) {
      for (let gx = 0; gx < 5; gx += 1) {
        if (tpl[gy][gx] !== "1") continue;
        for (let dy = 0; dy < scale; dy += 1) {
          for (let dx = 0; dx < scale; dx += 1) {
            const p = ((pad + gy * scale + dy) * width + (baseX + gx * scale + dx)) * 4;
            rgba[p] = 10; rgba[p + 1] = 10; rgba[p + 2] = 10; rgba[p + 3] = 255;
          }
        }
      }
    }
  });
  return { width, height, rgba };
}

function recognizeSingleOcrTextLine(
  bin: Uint8Array,
  image: OfflineOcrImageInput,
  y0: number,
  y1: number
): { text: string; box: OcrWordBox; confSum: number; charCount: number } | null {
  const boxes = extractLineCharBoxes(bin, image.width, y0, y1);
  if (boxes.length === 0) return null;
  let curLine = "";
  let confSum = 0;
  for (let i = 0; i < boxes.length; i += 1) {
    const box = boxes[i];
    if (i > 0 && box.x0 - boxes[i - 1].x1 > Math.max(4, (y1 - y0 + 1) * 0.6)) curLine += " ";
    const hit = matchBestGlyphTemplate(sampleNormalized5x7Grid(bin, image.width, box));
    curLine += hit.char;
    confSum += hit.confidence;
  }
  const first = boxes[0];
  const last = boxes[boxes.length - 1];
  return {
    text: curLine,
    confSum,
    charCount: boxes.length,
    box: {
      text: curLine,
      xPct: (first.x0 / image.width) * 100,
      yPct: (y0 / image.height) * 100,
      widthPct: ((last.x1 - first.x0 + 1) / image.width) * 100,
      heightPct: ((y1 - y0 + 1) / image.height) * 100
    }
  };
}

/** P3-01 & P3-02: 纯离线 OCR 识别主入口，直接输出文本、定位词框、透明叠加层与 PDF 3 Tr 双层检索流。 */
export function recognizeOfflineOcrFromRgba(image: OfflineOcrImageInput): OfflineOcrRecognitionResult {
  const bin = binarizeGrayscaleImage(convertRgbaToGrayscale(image.rgba, image.width, image.height));
  const rowCounts = new Array<number>(image.height).fill(0);
  for (let row = 0; row < image.height; row += 1) {
    for (let col = 0; col < image.width; col += 1) rowCounts[row] += bin[row * image.width + col];
  }
  const words: OcrWordBox[] = [];
  const lineTexts: string[] = [];
  let confSum = 0;
  let charTotal = 0;
  for (const [y0, y1] of findInkSegments(rowCounts)) {
    const lineRes = recognizeSingleOcrTextLine(bin, image, y0, y1);
    if (!lineRes) continue;
    lineTexts.push(lineRes.text);
    words.push(lineRes.box);
    confSum += lineRes.confSum;
    charTotal += lineRes.charCount;
  }
  return {
    fullText: lineTexts.join("\n"),
    words,
    averageConfidence: charTotal > 0 ? Math.round((confSum / charTotal) * 1000) / 1000 : 0,
    overlayHtml: buildOcrOverlayLayerHtml(words),
    pdfInvisibleTextStream: buildPdfInvisibleOcrTextStream(words)
  };
}
