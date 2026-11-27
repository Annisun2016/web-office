import { visionCompletion } from "../ai/ModelGateway";
import {
  binarizeGrayscaleImage,
  convertRgbaToGrayscale,
  recognizeOfflineOcrFromRgba,
  type OfflineOcrImageInput,
  type OfflineOcrRecognitionResult
} from "./OfflineLocalOcrEngine";
import {
  buildOcrOverlayLayerHtml,
  buildPdfInvisibleOcrTextStream,
  type OcrWordBox
} from "./PdfFrontierSecurityColorOcrEngine";

export interface OcrFeaturePrototype {
  readonly label: string;
  readonly vector: Float32Array;
}

export interface LocalOcrModelWeightBundle {
  readonly version: string;
  readonly modelName: string;
  readonly featureDim: number;
  readonly entries: ReadonlyArray<{ readonly label: string; readonly vector: readonly number[] }>;
}

const FEATURE_DIM = 256 + 16 + 16 + 16;

export const COMMON_GOV_CJK_CHARSET =
  "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz" +
  "的一是在不了有和人这中大为上个国我以要他时来用们生到作地于出就分对成会可主发年动同工也能下过子说产种面而方后多定行学法所民得经十三之进着等部度家电力里如水化高自二理起小物现实加量都两体制机当使点从业本去把性好应开它合还因由其些然前外天政四日那社义事平形相全表间样与关各重新线内数正心反你明看原又么利比或但质气第向道命此变条只没结解问意建月公无系军很情者最立代想已通并提直题党程展五果料象员革位入常文总次品式活设及管特件长求老头基资边流路级少图山统接知较将组见计别她手角期根论运农指几九区强放决西被干做必战先回则任取据处队南给色光门即保治北造百规热领七海口东导器压志世金增争济阶油思术极交受联什认六共权收证改清己美再采转更单风切打白教速花带安场身车例真务具万每目至达走积示议声报斗完类八离华名确才科张信马节话米整空元况今集温传土许步群广石记需段研界拉林律叫且究观越织装影算低持音众书布复容儿须际商非验连断深难近矿千周委素技备半办青省列习响约支般史感劳便团往酸历市克何除消构府称太准精值号率族维划选标写存候毛亲快效斯院查江型眼王按格养易置派层片始却专状育厂京识适属圆包火住调满县局照参红细引听该铁价严合同审批签章附件报告通知决定";

/** O-01: 从任意二值化字框提取 304 维多通道归一化特征向量（16x16 轮廓 + 4x4 密度 + 水平/垂直投影）。 */
export function extractGlyph16x16FeatureVector(
  bin: Uint8Array,
  imgWidth: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number
): Float32Array {
  const vec = new Float32Array(FEATURE_DIM);
  const boxW = Math.max(1, x1 - x0 + 1);
  const boxH = Math.max(1, y1 - y0 + 1);
  for (let gy = 0; gy < 16; gy += 1) {
    const sy = y0 + Math.min(boxH - 1, Math.floor(((gy + 0.5) * boxH) / 16));
    for (let gx = 0; gx < 16; gx += 1) {
      const sx = x0 + Math.min(boxW - 1, Math.floor(((gx + 0.5) * boxW) / 16));
      const val = bin[sy * imgWidth + sx] ? 1 : 0;
      vec[gy * 16 + gx] = val;
      const cellIdx = Math.floor(gy / 4) * 4 + Math.floor(gx / 4);
      vec[256 + cellIdx] += val / 16;
      vec[272 + gy] += val / 16;
      vec[288 + gx] += val / 16;
    }
  }
  let normSq = 0;
  for (let i = 0; i < FEATURE_DIM; i += 1) normSq += vec[i] * vec[i];
  const invNorm = normSq > 1e-9 ? 1 / Math.sqrt(normSq) : 1;
  for (let i = 0; i < FEATURE_DIM; i += 1) vec[i] *= invNorm;
  return vec;
}

/** O-01: 计算两个单位特征向量的余弦相似度。 */
export function cosineSimilarityFeatureVectors(leftVec: Float32Array, rightVec: Float32Array): number {
  const len = Math.min(leftVec.length, rightVec.length);
  let dot = 0;
  for (let i = 0; i < len; i += 1) dot += leftVec[i] * rightVec[i];
  return dot;
}

/** O-02: 加载本地离线 OCR 模型权重包为内存特征索引（支持离线热挂载）。 */
export function loadLocalOcrModelWeightBundle(bundle: LocalOcrModelWeightBundle): OcrFeaturePrototype[] {
  if (bundle.featureDim !== FEATURE_DIM) {
    throw new Error(`离线 OCR 权重维度不匹配：期望 ${FEATURE_DIM}，实际 ${bundle.featureDim}`);
  }
  return bundle.entries.map((entry) => {
    const vec = new Float32Array(FEATURE_DIM);
    let normSq = 0;
    for (let i = 0; i < FEATURE_DIM; i += 1) {
      const val = entry.vector[i] ?? 0;
      vec[i] = val;
      normSq += val * val;
    }
    const invNorm = normSq > 1e-9 ? 1 / Math.sqrt(normSq) : 1;
    for (let i = 0; i < FEATURE_DIM; i += 1) vec[i] *= invNorm;
    return { label: entry.label, vector: vec };
  });
}

/** O-02: 利用浏览器离屏 Canvas 动态光栅化本地字体，构建离线中文全字库 16x16 特征索引。 */
export function buildOfflineCjkCanvasFeatureIndex(
  charset: string = COMMON_GOV_CJK_CHARSET,
  fontCss = '28px SimSun, "Songti SC", "Microsoft YaHei", sans-serif'
): OcrFeaturePrototype[] {
  if (typeof document === "undefined") return [];
  const canvas = document.createElement("canvas");
  canvas.width = 36;
  canvas.height = 36;
  const ctx = canvas.getContext("2d");
  if (!ctx) return [];
  const prototypes: OcrFeaturePrototype[] = [];
  const seen = new Set<string>();
  for (const ch of Array.from(charset)) {
    if (!ch.trim() || seen.has(ch)) continue;
    seen.add(ch);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, 36, 36);
    ctx.fillStyle = "#000000";
    ctx.font = fontCss;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(ch, 18, 19);
    const imgData = ctx.getImageData(0, 0, 36, 36).data;
    const bin = binarizeGrayscaleImage(convertRgbaToGrayscale(new Uint8Array(imgData.buffer), 36, 36));
    prototypes.push({ label: ch, vector: extractGlyph16x16FeatureVector(bin, 36, 2, 2, 33, 33) });
  }
  return prototypes;
}

function findNonZeroRuns(counts: readonly number[]): Array<[number, number]> {
  const runs: Array<[number, number]> = [];
  let start = -1;
  for (let i = 0; i < counts.length; i += 1) {
    if (counts[i] > 0 && start === -1) start = i;
    else if (counts[i] === 0 && start !== -1) { runs.push([start, i - 1]); start = -1; }
  }
  if (start !== -1) runs.push([start, counts.length - 1]);
  return runs;
}

function matchPrototypeIndex(vec: Float32Array, index: readonly OcrFeaturePrototype[]): { label: string; score: number } {
  let bestLabel = "?";
  let bestScore = -1;
  for (const proto of index) {
    const score = cosineSimilarityFeatureVectors(vec, proto.vector);
    if (score > bestScore) { bestScore = score; bestLabel = proto.label; }
  }
  return { label: bestLabel, score: Math.max(0, bestScore) };
}

function recognizeSingleCjkLine(
  bin: Uint8Array,
  image: OfflineOcrImageInput,
  y0: number,
  y1: number,
  index: readonly OcrFeaturePrototype[]
): { text: string; box: OcrWordBox; scoreSum: number; count: number } | null {
  const colCounts = new Array<number>(image.width).fill(0);
  for (let row = y0; row <= y1; row += 1) {
    for (let col = 0; col < image.width; col += 1) colCounts[col] += bin[row * image.width + col];
  }
  const charSpans = findNonZeroRuns(colCounts);
  if (charSpans.length === 0) return null;
  let lineText = "";
  let scoreSum = 0;
  for (let i = 0; i < charSpans.length; i += 1) {
    const [x0, x1] = charSpans[i];
    if (i > 0 && x0 - charSpans[i - 1][1] > Math.max(5, (y1 - y0 + 1) * 0.65)) lineText += " ";
    const feat = extractGlyph16x16FeatureVector(bin, image.width, x0, y0, x1, y1);
    const hit = matchPrototypeIndex(feat, index);
    lineText += hit.label;
    scoreSum += hit.score;
  }
  const firstX = charSpans[0][0];
  const lastX = charSpans[charSpans.length - 1][1];
  return {
    text: lineText,
    scoreSum,
    count: charSpans.length,
    box: {
      text: lineText,
      xPct: (firstX / image.width) * 100,
      yPct: (y0 / image.height) * 100,
      widthPct: ((lastX - firstX + 1) / image.width) * 100,
      heightPct: ((y1 - y0 + 1) / image.height) * 100
    }
  };
}

/** O-01 & O-02: 使用 16x16 多特征索引执行离线中文 OCR 识别并输出双层 PDF 检索流。 */
export function recognizeCjkOfflineOcrFromRgba(
  image: OfflineOcrImageInput,
  prototypeIndex: readonly OcrFeaturePrototype[]
): OfflineOcrRecognitionResult {
  const bin = binarizeGrayscaleImage(convertRgbaToGrayscale(image.rgba, image.width, image.height));
  const rowCounts = new Array<number>(image.height).fill(0);
  for (let row = 0; row < image.height; row += 1) {
    for (let col = 0; col < image.width; col += 1) rowCounts[row] += bin[row * image.width + col];
  }
  const words: OcrWordBox[] = [];
  const lineTexts: string[] = [];
  let scoreSum = 0;
  let totalChars = 0;
  for (const [y0, y1] of findNonZeroRuns(rowCounts)) {
    const lineRes = recognizeSingleCjkLine(bin, image, y0, y1, prototypeIndex);
    if (!lineRes) continue;
    lineTexts.push(lineRes.text);
    words.push(lineRes.box);
    scoreSum += lineRes.scoreSum;
    totalChars += lineRes.count;
  }
  return {
    fullText: lineTexts.join("\n"),
    words,
    averageConfidence: totalChars > 0 ? Math.round((scoreSum / totalChars) * 1000) / 1000 : 0,
    overlayHtml: buildOcrOverlayLayerHtml(words),
    pdfInvisibleTextStream: buildPdfInvisibleOcrTextStream(words)
  };
}

export interface HybridOcrResult extends OfflineOcrRecognitionResult {
  readonly engineUsed: "vision-model" | "offline-cjk" | "offline-basic";
  readonly fallbackReason?: string;
}

function encodeRgbaToPngDataUrl(input: OfflineOcrImageInput): string | null {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = input.width;
  canvas.height = input.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const imgData = ctx.createImageData(input.width, input.height);
  imgData.data.set(input.rgba);
  ctx.putImageData(imgData, 0, 0);
  return canvas.toDataURL("image/png");
}

function buildWordsFromVisionLines(rawText: string): OcrWordBox[] {
  const lines = rawText.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  const stepPct = lines.length > 0 ? Math.min(8, 84 / lines.length) : 6;
  return lines.map((text, idx) => ({
    text,
    xPct: 6,
    yPct: Number((6 + idx * stepPct).toFixed(2)),
    widthPct: 88,
    heightPct: Number((stepPct * 0.85).toFixed(2)),
    fontSizePt: 11
  }));
}

/** P1-01/02: 视觉模型优先 + 纯离线 OCR 自动降级双轨识别引擎。 */
export async function recognizeHybridVisionOrOfflineOcr(
  input: OfflineOcrImageInput,
  options: {
    preferVisionModel?: boolean;
    imageDataUrl?: string;
    customVisionFn?: (imageDataUrl: string) => Promise<string>;
  } = {}
): Promise<HybridOcrResult> {
  let fallbackReason: string | undefined;
  if (options.preferVisionModel) {
    const dataUrl = options.imageDataUrl ?? encodeRgbaToPngDataUrl(input);
    if (dataUrl) {
      try {
        const recognized = options.customVisionFn
          ? await options.customVisionFn(dataUrl)
          : await visionCompletion({
              imageDataUrl: dataUrl,
              prompt: "请逐行精确提取图片中的全部中英文与数字文字，保持原有换行，不要添加任何解释。"
            });
        const words = buildWordsFromVisionLines(recognized);
        if (words.length > 0) {
          return {
            words,
            fullText: words.map((w) => w.text).join("\n"),
            averageConfidence: 0.98,
            overlayHtml: buildOcrOverlayLayerHtml(words),
            pdfInvisibleTextStream: buildPdfInvisibleOcrTextStream(words),
            engineUsed: "vision-model"
          };
        }
      } catch (err) {
        fallbackReason = err instanceof Error ? err.message : String(err);
      }
    }
  }
  const baseResult = recognizeOfflineOcrFromRgba(input);
  const cjkIndex = typeof document !== "undefined" ? buildOfflineCjkCanvasFeatureIndex() : [];
  const cjkResult = cjkIndex.length > 0 ? recognizeCjkOfflineOcrFromRgba(input, cjkIndex) : null;
  if (cjkResult && cjkResult.averageConfidence > baseResult.averageConfidence + 0.08) {
    return { ...cjkResult, engineUsed: "offline-cjk", fallbackReason };
  }
  return { ...baseResult, engineUsed: "offline-basic", fallbackReason };
}
