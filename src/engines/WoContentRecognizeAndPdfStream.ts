import { t } from "../i18n";
import { resolvePublicAssetUrl } from "../utils/publicAssetUrl";
import { extractPdfAcroFormWidgetsByPage } from "./PdfAcroFormAndImageXObjectCodec";
import {
  extractPositionedRunsWithCtmStack,
  reconstructMultiColumnPdfLayout,
  type PositionedPdfTextRun
} from "./PdfContentLayoutEngine";
import {
  decodePdfStreamPayload,
  inflateZlibBytesSync,
  inspectPdfForIncrementalSave,
  inspectPdfObjectGraph,
  readBalancedDictInner,
  resolveEffectiveOrigPageRotateDeg,
  resolveObjStreamSlice,
  scanTopLevelPdfPrimitives,
  type ActivePdfObjectGraph
} from "./PdfIncrementalXrefAndMatrixCodec";
import { attachNonEnumerableExternalBytes, registerPdfSourceBytes } from "./PdfLosslessPageTreeAndMergeCodec";

interface TopicKeywordRule {
  text: string;
  confidence: number;
  lang: string;
}

interface TopicClassifyRule {
  typeId: string;
  nameKeywords?: TopicKeywordRule[];
  excludeKeywords?: string[];
  pattern?: string;
  patternConfidence?: number;
}

interface RoleSignalEntry {
  text: string;
  boost: number;
  lang: string;
}

interface DimensionSignature {
  dimension: number;
  topTokens: string[];
}

interface WoRecognizeContentBundle {
  vocabCount: number;
  weightTermCount: number;
  numDimensions: number;
  vocabIdf?: Record<string, number>;
  dimensionSignatures: DimensionSignature[];
  termWeights: Record<string, number[]>;
  topicRules: TopicClassifyRule[];
  roleSignals: Record<string, RoleSignalEntry[]>;
  functionFamilies: Record<string, { displayName: string; functionIds: string[] }>;
}

export interface DocumentRecognitionReport {
  genreId: string;
  genreLabelZh: string;
  confidencePercent: number;
  peakDimension: number;
  peakDimensionScore: number;
  peakTokens: string[];
  matchedSignals: string[];
}

export interface ExtractedPdfStrokeData {
  tool: string;
  points: Array<{ x: number; y: number }>;
  basisSideways?: boolean;
  labelText?: string;
  isDefaultLabel?: boolean;
  noteTimeText?: string;
  freeText?: string;
  fontSizePt?: number;
  colorHex?: string;
  subVariant?: string;
  formFieldKey?: string;
  formFieldValue?: string;
  formFieldType?: string;
  origFieldObjId?: number;
  origParentFieldObjId?: number;
  origPdfRect?: [number, number, number, number];
}

export interface ExtractedPdfPageData {
  pageNumber: number;
  sourcePageIndex?: number;
  sourceDocId?: string;
  externalSourcePdfBytes?: Uint8Array;
  title: string;
  paragraphs: string[];
  rawParagraphs?: string[];
  tableRows: string[][];
  strokes?: ExtractedPdfStrokeData[];
  importedOrigAnnotObjIds?: number[];
  watermarkText?: string;
  rotationDeg?: number;
  isBlankSeed?: boolean;
}

export interface PdfFontCMapInfo {
  cmapTable: Map<number, string>;
  codeUnitBytes: 1 | 2 | 0;
  twoByteRanges: Array<{ lo: number; hi: number }>;
}

const RECOGNIZE_BUNDLE_URL = resolvePublicAssetUrl("wo_recognize_content.json");
const NUM_TFIDF_DIMS = 36;
const MAX_ANALYZED_TEXT_LEN = 6000;

const KNOWN_GENRE_IDS = new Set<string>([
  "invoice", "contract", "resume", "paper", "financial_report",
  "meeting", "notice", "policy", "plan", "report",
  "bid", "legal", "manual", "form", "general_office"
]);

const NATIVE_36_CLASS_GENRE_MAP: ReadonlyArray<string> = [
  "bid", "contract", "financial_report", "manual", "manual", "notice",
  "bid", "manual", "policy", "manual", "invoice", "report",
  "bid", "plan", "policy", "contract", "paper", "manual",
  "report", "bid", "plan", "report", "form", "policy",
  "manual", "bid", "financial_report", "paper", "report", "bid",
  "contract", "manual", "financial_report", "form", "invoice", "bid"
];

let cachedRecognizeBundle: WoRecognizeContentBundle | null = null;
let pendingRecognizePromise: Promise<WoRecognizeContentBundle> | null = null;

export function resolveDocumentGenreLabel(genreId: string): string {
  if (!KNOWN_GENRE_IDS.has(genreId)) return genreId;
  return t(`pdf.genre.${genreId}`);
}

export function ensureRecognizeContentLoaded(): Promise<WoRecognizeContentBundle> {
  if (cachedRecognizeBundle) return Promise.resolve(cachedRecognizeBundle);
  if (pendingRecognizePromise) return pendingRecognizePromise;
  pendingRecognizePromise = fetch(RECOGNIZE_BUNDLE_URL)
    .then((response) => {
      if (!response.ok) {
        throw new Error(t("pdf.recognize.loadFailed", { url: RECOGNIZE_BUNDLE_URL, status: response.status }));
      }
      return response.json() as Promise<WoRecognizeContentBundle>;
    })
    .then((bundleData) => {
      cachedRecognizeBundle = bundleData;
      return bundleData;
    })
    .catch((loadError: unknown) => {
      const errorDetail = loadError instanceof Error ? loadError.message : String(loadError);
      console.warn(t("pdf.recognize.fallbackWarn", { detail: errorDetail }));
      const fallback: WoRecognizeContentBundle = {
        vocabCount: 0, weightTermCount: 0, numDimensions: NUM_TFIDF_DIMS,
        dimensionSignatures: [], termWeights: {}, topicRules: [], roleSignals: {}, functionFamilies: {}
      };
      cachedRecognizeBundle = fallback;
      return fallback;
    });
  return pendingRecognizePromise;
}

function computeAuthenticTfIdf36Scores(
  sampleText: string,
  vocabIdf: Record<string, number>,
  termWeights: Record<string, number[]>
): { scores: number[]; softmaxPeakProb: number; peakDim: number } {
  const scores = new Array<number>(NUM_TFIDF_DIMS).fill(0);
  const rawCounts: Record<string, number> = {};
  for (const ch of Array.from(sampleText)) {
    if (vocabIdf[ch] !== undefined || termWeights[ch] !== undefined) {
      rawCounts[ch] = (rawCounts[ch] ?? 0) + 1;
    }
  }
  const tfidfVec: Record<string, number> = {};
  let sumSquares = 0;
  for (const [token, count] of Object.entries(rawCounts)) {
    const idfVal = vocabIdf[token] ?? 2.5;
    const weighted = (1 + Math.log(count)) * idfVal;
    tfidfVec[token] = weighted;
    sumSquares += weighted * weighted;
  }
  const l2Norm = Math.sqrt(sumSquares) || 1;
  for (const [token, rawVal] of Object.entries(tfidfVec)) {
    const weights = termWeights[token];
    if (!weights) continue;
    const unitVal = rawVal / l2Norm;
    for (let i = 0; i < NUM_TFIDF_DIMS && i < weights.length; i += 1) {
      scores[i] += unitVal * weights[i];
    }
  }
  let peakDim = 0;
  for (let i = 1; i < scores.length; i += 1) {
    if (scores[i] > scores[peakDim]) peakDim = i;
  }
  const maxLogit = scores[peakDim];
  const expSum = scores.reduce((acc, val) => acc + Math.exp(val - maxLogit), 0) || 1;
  return { scores, softmaxPeakProb: 1 / expSum, peakDim };
}

function scoreTopicRulesAgainstContent(
  docTitle: string,
  bodyText: string,
  bundle: WoRecognizeContentBundle,
  tfidfGenreFallback: string
): { bestTypeId: string; bestScore: number; matchedSignals: string[] } {
  const combinedLower = `${docTitle}\n${bodyText}`.toLowerCase();
  let bestTypeId = tfidfGenreFallback;
  let bestScore = 0;
  const matchedSignals: string[] = [];
  for (const rule of bundle.topicRules) {
    const isExcluded = (rule.excludeKeywords ?? []).some((ex) => combinedLower.includes(ex.toLowerCase()));
    if (isExcluded) continue;
    let ruleScore = 0;
    for (const kw of rule.nameKeywords ?? []) {
      if (combinedLower.includes(kw.text.toLowerCase())) {
        const weight = docTitle.toLowerCase().includes(kw.text.toLowerCase()) ? kw.confidence : kw.confidence * 0.72;
        ruleScore = Math.max(ruleScore, weight);
        if (matchedSignals.length < 6 && !matchedSignals.includes(kw.text)) matchedSignals.push(kw.text);
      }
    }
    if (ruleScore > bestScore) { bestScore = ruleScore; bestTypeId = rule.typeId; }
  }
  for (const signalGroup of Object.values(bundle.roleSignals)) {
    for (const sig of signalGroup) {
      if (combinedLower.includes(sig.text.toLowerCase()) && matchedSignals.length < 6) {
        bestScore = Math.min(0.99, bestScore + sig.boost * 0.25);
        if (!matchedSignals.includes(sig.text)) matchedSignals.push(sig.text);
      }
    }
  }
  return { bestTypeId, bestScore, matchedSignals };
}

export function recognizeDocumentGenreSync(docTitle: string, rawBodyText: string): DocumentRecognitionReport {
  void ensureRecognizeContentLoaded();
  const sample = rawBodyText.slice(0, MAX_ANALYZED_TEXT_LEN);
  if (!cachedRecognizeBundle || cachedRecognizeBundle.weightTermCount === 0) {
    return {
      genreId: "general_office", genreLabelZh: resolveDocumentGenreLabel("general_office"),
      confidencePercent: 68, peakDimension: 0, peakDimensionScore: 0, peakTokens: [], matchedSignals: []
    };
  }
  const tfidfRes = computeAuthenticTfIdf36Scores(sample, cachedRecognizeBundle.vocabIdf ?? {}, cachedRecognizeBundle.termWeights);
  const matrixMappedGenre = NATIVE_36_CLASS_GENRE_MAP[tfidfRes.peakDim] ?? "general_office";
  const topicRes = scoreTopicRulesAgainstContent(docTitle, sample, cachedRecognizeBundle, matrixMappedGenre);
  const blendedConf = topicRes.bestScore > 0
    ? Math.max(topicRes.bestScore, 0.55 + tfidfRes.softmaxPeakProb * 0.4)
    : 0.58 + Math.min(0.38, tfidfRes.softmaxPeakProb * 1.4);
  const sigInfo = cachedRecognizeBundle.dimensionSignatures[tfidfRes.peakDim];
  return {
    genreId: topicRes.bestTypeId,
    genreLabelZh: resolveDocumentGenreLabel(topicRes.bestTypeId),
    confidencePercent: Math.round(Math.min(99, Math.max(56, blendedConf * 100))),
    peakDimension: tfidfRes.peakDim,
    peakDimensionScore: Number(tfidfRes.scores[tfidfRes.peakDim].toFixed(4)),
    peakTokens: sigInfo?.topTokens ?? [],
    matchedSignals: topicRes.matchedSignals
  };
}

export const MAX_PDF_FLATE_STREAM_UNCOMPRESSED_BYTES = 32 * 1024 * 1024;
const MIN_FLATE_STREAM_LEN = 2;

class PdfFlateStreamLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PdfFlateStreamLimitError";
  }
}

function mergeInflatedPdfChunks(chunks: readonly Uint8Array[], totalBytes: number): Uint8Array {
  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

async function readBoundedDecompressedStream(
  compressedBytes: Uint8Array,
  format: CompressionFormat,
  maxBytes: number
): Promise<Uint8Array> {
  const stream = new DecompressionStream(format);
  const writer = stream.writable.getWriter();
  const payload = new Uint8Array(compressedBytes.byteLength);
  payload.set(compressedBytes);
  const writePromise = writer.write(payload).then(() => writer.close());
  writePromise.catch(() => undefined);

  const reader = stream.readable.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const step = await reader.read();
      if (step.done) break;
      totalBytes += step.value.byteLength;
      if (totalBytes > maxBytes) {
        throw new PdfFlateStreamLimitError(`PDF 安全拦截：FlateDecode 单流解压体积超过安全上限 (${maxBytes} 字节)`);
      }
      chunks.push(step.value);
    }
  } catch (readErr: unknown) {
    await reader.cancel().catch(() => undefined);
    throw readErr;
  }
  await writePromise;
  return mergeInflatedPdfChunks(chunks, totalBytes);
}

function isValidRfc1950ZlibHeader(bytes: Uint8Array): boolean {
  if (bytes.length < 2) return false;
  return (bytes[0] & 0x0f) === 8 && ((bytes[0] << 8) + bytes[1]) % 31 === 0;
}

export async function tryInflateFlateStream(
  compressedBytes: Uint8Array,
  maxUncompressedBytes = MAX_PDF_FLATE_STREAM_UNCOMPRESSED_BYTES
): Promise<string> {
  if (compressedBytes.length < MIN_FLATE_STREAM_LEN) return "";
  if (typeof DecompressionStream !== "undefined") {
    const preferredFormat: CompressionFormat = isValidRfc1950ZlibHeader(compressedBytes) ? "deflate" : "deflate-raw";
    try {
      const outBuf = await readBoundedDecompressedStream(compressedBytes, preferredFormat, maxUncompressedBytes);
      return new TextDecoder("latin1").decode(outBuf);
    } catch (inflateErr: unknown) {
      if (inflateErr instanceof PdfFlateStreamLimitError) throw inflateErr;
    }
  }
  const syncInflated = inflateZlibBytesSync(compressedBytes);
  if (!syncInflated) return "";
  if (syncInflated.byteLength > maxUncompressedBytes) {
    throw new PdfFlateStreamLimitError(`PDF 安全拦截：FlateDecode 单流解压体积超过安全上限 (${maxUncompressedBytes} 字节)`);
  }
  return new TextDecoder("latin1").decode(syncInflated);
}

export function decodeCMapHexToUnicodeString(hexToken: string): string {
  const clean = hexToken.replace(/\s+/g, "");
  if (!clean) return "";
  if (clean.length === 2) {
    const byteCode = Number.parseInt(clean, 16);
    return byteCode > 0 ? String.fromCodePoint(byteCode) : "";
  }
  const units: number[] = [];
  for (let i = 0; i + 3 < clean.length; i += 4) {
    units.push(Number.parseInt(clean.slice(i, i + 4), 16));
  }
  const codePoints: number[] = [];
  for (let i = 0; i < units.length; i += 1) {
    const hi = units[i]!;
    if (hi >= 0xd800 && hi <= 0xdbff && i + 1 < units.length) {
      const lo = units[i + 1]!;
      if (lo >= 0xdc00 && lo <= 0xdfff) {
        codePoints.push(((hi - 0xd800) << 10) + (lo - 0xdc00) + 0x10000);
        i += 1;
        continue;
      }
    }
    if (hi > 0 && hi !== 0xffff) codePoints.push(hi);
  }
  return codePoints.length > 0 ? String.fromCodePoint(...codePoints) : "";
}

function incrementUnicodeStringByOffset(baseStr: string, offset: number): string {
  if (!baseStr || offset === 0) return baseStr;
  const codePoints = Array.from(baseStr).map((ch) => ch.codePointAt(0) ?? 0x20);
  const lastIdx = codePoints.length - 1;
  const nextCp = Math.min(0x10ffff, Math.max(1, codePoints[lastIdx]! + offset));
  codePoints[lastIdx] = nextCp;
  return String.fromCodePoint(...codePoints);
}

function parseCodespaceRangesFromCMap(streamText: string): {
  codeUnitBytes: 1 | 2 | 0;
  twoByteRanges: Array<{ lo: number; hi: number }>;
  hasMixed: boolean;
} {
  let has1Byte = false;
  let has2Byte = false;
  const twoByteRanges: Array<{ lo: number; hi: number }> = [];
  const csBlockRe = /begincodespacerange([\s\S]*?)endcodespacerange/g;
  for (const blockHit of streamText.matchAll(csBlockRe)) {
    for (const pair of blockHit[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
      if (pair[1].length <= 2 && pair[2].length <= 2) has1Byte = true;
      else if (pair[1].length >= 4) {
        has2Byte = true;
        twoByteRanges.push({
          lo: Number.parseInt(pair[1].slice(0, 4), 16),
          hi: Number.parseInt(pair[2].slice(0, 4), 16)
        });
      }
    }
  }
  const hasMixed = has1Byte && has2Byte;
  const codeUnitBytes: 1 | 2 | 0 = has2Byte && !has1Byte ? 2 : has1Byte && !has2Byte ? 1 : 0;
  return { codeUnitBytes, twoByteRanges, hasMixed };
}

function parseSingleBfRangeSection(sectionBody: string, cmapTable: Map<number, string>): void {
  const entryRe = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(?:<([0-9A-Fa-f\s]+)>|\[([\s\S]*?)\])/g;
  for (const hit of sectionBody.matchAll(entryRe)) {
    const startCid = Number.parseInt(hit[1], 16);
    const endCid = Math.min(startCid + 4096, Number.parseInt(hit[2], 16));
    if (!Number.isFinite(startCid) || !Number.isFinite(endCid) || endCid < startCid) continue;
    if (hit[3] !== undefined) {
      const baseUnicodeStr = decodeCMapHexToUnicodeString(hit[3]);
      if (!baseUnicodeStr) continue;
      for (let cid = startCid; cid <= endCid; cid += 1) {
        cmapTable.set(cid, incrementUnicodeStringByOffset(baseUnicodeStr, cid - startCid));
      }
    } else if (hit[4] !== undefined) {
      const arrayTargets = Array.from(hit[4].matchAll(/<([0-9A-Fa-f\s]+)>/g), (tok) => decodeCMapHexToUnicodeString(tok[1]));
      const count = Math.min(endCid - startCid + 1, arrayTargets.length);
      for (let idx = 0; idx < count; idx += 1) {
        if (arrayTargets[idx]) cmapTable.set(startCid + idx, arrayTargets[idx]);
      }
    }
  }
}

export function parseToUnicodeCMapInfo(streamText: string): PdfFontCMapInfo {
  const cmapTable = new Map<number, string>();
  const { codeUnitBytes, twoByteRanges, hasMixed } = parseCodespaceRangesFromCMap(streamText);
  let inferredBytes: 1 | 2 | 0 = codeUnitBytes;

  for (const bfMatch of streamText.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const pair of bfMatch[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f\s]+)>/g)) {
      const srcCode = Number.parseInt(pair[1], 16);
      const dstStr = decodeCMapHexToUnicodeString(pair[2]);
      if (!hasMixed && inferredBytes === 0) inferredBytes = pair[1].length >= 4 ? 2 : 1;
      if (dstStr) cmapTable.set(srcCode, dstStr);
    }
  }
  for (const rgMatch of streamText.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    if (!hasMixed && inferredBytes === 0) {
      const firstHex = rgMatch[1].match(/<([0-9A-Fa-f]+)>/);
      if (firstHex) inferredBytes = firstHex[1].length >= 4 ? 2 : 1;
    }
    parseSingleBfRangeSection(rgMatch[1], cmapTable);
  }
  return { cmapTable, codeUnitBytes: inferredBytes, twoByteRanges };
}

function decodeTwoByteCidsWithCMap(rawBytes: Uint8Array, cmap?: ReadonlyMap<number, string>): string {
  const out: string[] = [];
  for (let i = 0; i + 1 < rawBytes.length; i += 2) {
    const cid = (rawBytes[i]! << 8) | rawBytes[i + 1]!;
    const mapped = cmap?.get(cid);
    if (mapped !== undefined) {
      out.push(mapped);
    } else if (cid >= 0xd800 && cid <= 0xdbff && i + 3 < rawBytes.length) {
      const lo = (rawBytes[i + 2]! << 8) | rawBytes[i + 3]!;
      if (lo >= 0xdc00 && lo <= 0xdfff) {
        out.push(String.fromCodePoint(((cid - 0xd800) << 10) + (lo - 0xdc00) + 0x10000));
        i += 2;
      }
    } else if (cid >= 0x20 && cid !== 0xffff) {
      out.push(String.fromCodePoint(cid));
    }
  }
  return out.join("");
}

function decodeRawBytesWithCMapInfo(rawBytes: Uint8Array, cmapInfo: PdfFontCMapInfo | undefined, isHexToken: boolean): string {
  const cmap = cmapInfo?.cmapTable;
  const unitMode = cmapInfo?.codeUnitBytes ?? 0;
  const useTwoByte = unitMode === 2 || (unitMode === 0 && isHexToken && rawBytes.length % 2 === 0 && rawBytes.length >= 2 && Boolean(cmap && cmap.size > 0));
  if (useTwoByte && rawBytes.length >= 2) {
    return decodeTwoByteCidsWithCMap(rawBytes, cmap);
  }
  if (cmap && cmap.size > 0) {
    const out1: string[] = [];
    for (let i = 0; i < rawBytes.length; i += 1) {
      const bVal = rawBytes[i]!;
      const mapped = cmap.get(bVal);
      if (mapped !== undefined) out1.push(mapped);
      else if (bVal >= 0x20) out1.push(String.fromCharCode(bVal));
    }
    return out1.join("");
  }
  if (isHexToken && rawBytes.length % 2 === 0 && rawBytes.some((bVal, idx) => idx % 2 === 0 && bVal > 0)) {
    const u16: number[] = [];
    for (let i = 0; i + 1 < rawBytes.length; i += 2) u16.push((rawBytes[i]! << 8) | rawBytes[i + 1]!);
    return decodeCMapHexToUnicodeString(u16.map((uVal) => uVal.toString(16).padStart(4, "0")).join(""));
  }
  const chars: string[] = [];
  for (let i = 0; i < rawBytes.length; i += 1) {
    const bVal = rawBytes[i]!;
    if (bVal === 0x09 || bVal === 0x0a) chars.push(" ");
    else if (bVal >= 0x20) chars.push(String.fromCharCode(bVal));
  }
  return chars.join("");
}

function extractRunsFromFullPageStream(
  contentStream: string,
  fontCMaps: ReadonlyMap<string, PdfFontCMapInfo>,
  fallbackCMap?: PdfFontCMapInfo
): { runs: PositionedPdfTextRun[]; watermarkText?: string; hasVectorGrid: boolean } {
  return extractPositionedRunsWithCtmStack(contentStream, (rawBytes, fontName, isHex) => {
    const activeCMap = fontName
      ? (fontCMaps.get(fontName) ?? (fontCMaps.size === 0 ? fallbackCMap : undefined))
      : fallbackCMap;
    return decodeRawBytesWithCMapInfo(rawBytes, activeCMap, isHex);
  });
}

function reconstructLayoutFromPositionedRuns(
  runs: PositionedPdfTextRun[],
  hasVectorGrid = false
): { paragraphs: string[]; tableRows: string[][] } {
  return reconstructMultiColumnPdfLayout(runs, hasVectorGrid);
}

function decodeIndirectStreamAsLatin1(objId: number, pdfBytes: Uint8Array, graph: ActivePdfObjectGraph): string {
  const stmRec = graph.activeStreamObjById.get(objId);
  if (!stmRec) return "";
  const rawSlice = resolveObjStreamSlice(stmRec, pdfBytes, graph.scalarById);
  if (!rawSlice) return "";
  const decodedBytes = decodePdfStreamPayload(stmRec.dictInner, rawSlice, graph.objDictById, graph.scalarById);
  return decodedBytes ? new TextDecoder("latin1").decode(decodedBytes) : "";
}

function resolvePageFontSubDictText(pageDictInner: string, graph: ActivePdfObjectGraph): string {
  let curDict = pageDictInner;
  const visited = new Set<number>();
  for (let depth = 0; depth < 12; depth += 1) {
    let resInner = "";
    const resInline = /\/Resources\s*<</.exec(curDict);
    if (resInline) {
      resInner = readBalancedDictInner(curDict, resInline.index + resInline[0].length - 2)?.inner ?? "";
    } else {
      const resRef = curDict.match(/\/Resources\s+(\d+)\s+\d+\s+R\b/);
      if (resRef) resInner = graph.objDictById.get(Number.parseInt(resRef[1], 10)) ?? "";
    }
    if (resInner) {
      const fontInline = /\/Font\s*<</.exec(resInner);
      if (fontInline) return readBalancedDictInner(resInner, fontInline.index + fontInline[0].length - 2)?.inner ?? "";
      const fontRef = resInner.match(/\/Font\s+(\d+)\s+\d+\s+R\b/);
      if (fontRef) return graph.objDictById.get(Number.parseInt(fontRef[1], 10)) ?? "";
    }
    const parentHit = curDict.match(/\/Parent\s+(\d+)\s+\d+\s+R\b/);
    if (!parentHit) break;
    const pid = Number.parseInt(parentHit[1], 10);
    if (visited.has(pid)) break;
    visited.add(pid);
    curDict = graph.objDictById.get(pid) ?? "";
    if (!curDict) break;
  }
  return "";
}

function buildFontCMapMapForPage(
  pageDictInner: string,
  pdfBytes: Uint8Array,
  graph: ActivePdfObjectGraph,
  cmapCacheByStreamId: Map<number, PdfFontCMapInfo>
): Map<string, PdfFontCMapInfo> {
  const fontMap = new Map<string, PdfFontCMapInfo>();
  const fontSubDict = resolvePageFontSubDictText(pageDictInner, graph);
  if (!fontSubDict) return fontMap;

  for (const entryHit of fontSubDict.matchAll(/\/([^\s/<>[\]()]+)\s+(\d+)\s+\d+\s+R\b/g)) {
    const resourceName = entryHit[1];
    const fontObjId = Number.parseInt(entryHit[2], 10);
    const fontDict = graph.objDictById.get(fontObjId) ?? "";
    let toUniId = Number.parseInt(fontDict.match(/\/ToUnicode\s+(\d+)\s+\d+\s+R\b/)?.[1] ?? "", 10);
    if (!Number.isFinite(toUniId)) {
      const descHit = fontDict.match(/\/DescendantFonts\s*\[\s*(\d+)\s+\d+\s+R/);
      if (descHit) {
        const descDict = graph.objDictById.get(Number.parseInt(descHit[1], 10)) ?? "";
        toUniId = Number.parseInt(descDict.match(/\/ToUnicode\s+(\d+)\s+\d+\s+R\b/)?.[1] ?? "", 10);
      }
    }
    if (!Number.isFinite(toUniId)) continue;
    let cmapInfo = cmapCacheByStreamId.get(toUniId);
    if (!cmapInfo) {
      const cmapText = decodeIndirectStreamAsLatin1(toUniId, pdfBytes, graph);
      if (cmapText) {
        cmapInfo = parseToUnicodeCMapInfo(cmapText);
        cmapCacheByStreamId.set(toUniId, cmapInfo);
      }
    }
    if (cmapInfo) fontMap.set(resourceName, cmapInfo);
  }
  return fontMap;
}

function resolvePageContentStreamIds(pageDictInner: string, graph: ActivePdfObjectGraph): number[] {
  const arrHit = pageDictInner.match(/\/Contents\s*\[([^\]]*)\]/);
  if (arrHit) {
    return Array.from(arrHit[1].matchAll(/(\d+)\s+\d+\s+R\b/g), (hit) => Number.parseInt(hit[1], 10));
  }
  const singleHit = pageDictInner.match(/\/Contents\s+(\d+)\s+\d+\s+R\b/);
  if (!singleHit) return [];
  const refId = Number.parseInt(singleHit[1], 10);
  const indirectArr = graph.scalarById.get(refId);
  if (indirectArr && indirectArr.startsWith("[")) {
    return Array.from(indirectArr.matchAll(/(\d+)\s+\d+\s+R\b/g), (hit) => Number.parseInt(hit[1], 10));
  }
  return [refId];
}

function decodePdfAnnotContentsText(dictInner: string): string {
  const hexHit = /\/Contents\s*<([0-9A-Fa-f\s]+)>/.exec(dictInner);
  if (hexHit) {
    const clean = hexHit[1].replace(/\s+/g, "");
    if (clean.toUpperCase().startsWith("FEFF")) {
      let decoded = "";
      for (let i = 4; i + 3 < clean.length; i += 4) {
        decoded += String.fromCharCode(Number.parseInt(clean.slice(i, i + 4), 16));
      }
      return decoded;
    }
  }
  const parenHit = /\/Contents\s*\(([^()]*)\)/.exec(dictInner);
  return parenHit ? parenHit[1].replace(/\\([()\\])/g, "$1") : "";
}

function parsePdfAnnotColorHex(dictInner: string, fallbackHex: string): string {
  const colorHit = /\/C\s*\[\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\]/.exec(dictInner);
  if (!colorHit) return fallbackHex;
  const toByteHex = (raw: string): string =>
    Math.max(0, Math.min(255, Math.round(Number.parseFloat(raw) * 255))).toString(16).padStart(2, "0");
  return `#${toByteHex(colorHit[1])}${toByteHex(colorHit[2])}${toByteHex(colorHit[3])}`;
}

function mapPdfAnnotSubtypeToTool(subtype: string): string | null {
  if (subtype === "Highlight") return "highlight";
  if (subtype === "Underline") return "underline";
  if (subtype === "StrikeOut") return "strikeout";
  if (subtype === "Text") return "note";
  if (subtype === "FreeText") return "freetext";
  if (subtype === "Stamp") return "stamp";
  if (subtype === "Ink") return "pen";
  return null;
}

function extractNativePageAnnotationStrokes(
  pageDictInner: string,
  objDictById: ReadonlyMap<number, string>,
  skipFieldIds: ReadonlySet<number>
): ExtractedPdfStrokeData[] {
  const arrHit = /\/Annots\s*\[([^\]]*)\]/.exec(pageDictInner);
  const refHit = arrHit ? null : /\/Annots\s+(\d+)\s+\d+\s+R\b/.exec(pageDictInner);
  const rawAnnotsBody = arrHit ? arrHit[1] : (refHit ? (objDictById.get(Number.parseInt(refHit[1], 10)) ?? "") : "");
  if (!rawAnnotsBody) return [];
  const results: ExtractedPdfStrokeData[] = [];
  const refRe = /(\d+)\s+\d+\s+R\b/g;
  let refMatch = refRe.exec(rawAnnotsBody);
  while (refMatch) {
    const annotId = Number.parseInt(refMatch[1], 10);
    refMatch = refRe.exec(rawAnnotsBody);
    if (skipFieldIds.has(annotId)) continue;
    const annotDict = objDictById.get(annotId);
    if (!annotDict) continue;
    const subHit = /\/Subtype\s*\/([A-Za-z]+)/.exec(annotDict);
    const tool = subHit ? mapPdfAnnotSubtypeToTool(subHit[1]) : null;
    const rectHit = /\/Rect\s*\[\s*(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s*\]/.exec(annotDict);
    if (!tool || !rectHit) continue;
    const [rx1, ry1, rx2, ry2] = [1, 2, 3, 4].map((idx) => Number.parseFloat(rectHit[idx]));
    const px1 = Math.round((Math.min(rx1, rx2) / 595) * 794);
    const px2 = Math.round((Math.max(rx1, rx2) / 595) * 794);
    const py1 = Math.round(((842 - Math.max(ry1, ry2)) / 842) * 1123);
    const py2 = Math.round(((842 - Math.min(ry1, ry2)) / 842) * 1123);
    const contents = decodePdfAnnotContentsText(annotDict);
    results.push({
      tool,
      points: [{ x: px1, y: py1 }, { x: px2, y: py2 }],
      colorHex: parsePdfAnnotColorHex(annotDict, tool === "highlight" ? "#fde047" : "#ef4444"),
      ...(contents ? (tool === "freetext" ? { freeText: contents } : { labelText: contents }) : {}),
      origFieldObjId: annotId,
      origPdfRect: [rx1, ry1, rx2, ry2]
    });
  }
  return results;
}

function collectPageStrokesWithNativeAnnots(
  pageDictInner: string,
  objDictById: ReadonlyMap<number, string>,
  acroStrokes: readonly ExtractedPdfStrokeData[]
): { mergedStrokes: ExtractedPdfStrokeData[]; origAnnotIds: number[] } {
  const acroFieldIds = new Set(
    acroStrokes.map((st) => st.origFieldObjId).filter((idVal): idVal is number => typeof idVal === "number")
  );
  const mergedStrokes = [...acroStrokes, ...extractNativePageAnnotationStrokes(pageDictInner, objDictById, acroFieldIds)];
  const origAnnotIds = mergedStrokes
    .map((st) => st.origFieldObjId)
    .filter((idVal): idVal is number => typeof idVal === "number" && Number.isFinite(idVal));
  return { mergedStrokes, origAnnotIds };
}

function extractStructuredTreePages(
  pdfBytes: Uint8Array,
  graph: ActivePdfObjectGraph,
  fileName: string,
  docRotation: number | undefined,
  sourceDocId: string,
  acroWidgetsByPage: ReadonlyMap<number, ExtractedPdfStrokeData[]>
): ExtractedPdfPageData[] | null {
  const pageObjs = graph.tailInfo?.pageObjects ?? [];
  if (pageObjs.length === 0) return null;
  const cmapCache = new Map<number, PdfFontCMapInfo>();
  const pagesOut: ExtractedPdfPageData[] = [];

  pageObjs.slice(0, 256).forEach((pageEntry, pageIdx) => {
    const fontCMaps = buildFontCMapMapForPage(pageEntry.dictInner, pdfBytes, graph, cmapCache);
    const firstCMap = fontCMaps.values().next().value as PdfFontCMapInfo | undefined;
    const streamIds = resolvePageContentStreamIds(pageEntry.dictInner, graph);
    const decodedStreams = streamIds.map((stmId) => decodeIndirectStreamAsLatin1(stmId, pdfBytes, graph)).filter(Boolean);
    const combinedStream = decodedStreams.join("\n");
    const { runs, watermarkText, hasVectorGrid } = combinedStream
      ? extractRunsFromFullPageStream(combinedStream, fontCMaps, fontCMaps.size === 1 ? firstCMap : undefined)
      : { runs: [], watermarkText: undefined, hasVectorGrid: false };
    const layout = reconstructLayoutFromPositionedRuns(runs, hasVectorGrid);
    const pageRotRaw = resolveEffectiveOrigPageRotateDeg(pageEntry.dictInner, graph.objDictById);
    const pageRot = (((pageRotRaw % 360) + 360) % 360);
    const { mergedStrokes, origAnnotIds } = collectPageStrokesWithNativeAnnots(
      pageEntry.dictInner, graph.objDictById, acroWidgetsByPage.get(pageIdx) ?? []
    );
    const pageData: ExtractedPdfPageData = {
      pageNumber: pageIdx + 1,
      sourcePageIndex: pageIdx,
      sourceDocId,
      title: t("pdf.stream.extractedPageTitle", { fileName, page: pageIdx + 1 }),
      paragraphs: layout.paragraphs,
      tableRows: layout.tableRows,
      ...(mergedStrokes.length > 0 ? { strokes: mergedStrokes } : {}),
      ...(origAnnotIds.length > 0 ? { importedOrigAnnotObjIds: origAnnotIds } : {}),
      watermarkText,
      rotationDeg: pageIdx === 0 ? (docRotation ?? pageRot) : pageRot
    };
    attachNonEnumerableExternalBytes(pageData, pdfBytes);
    pagesOut.push(pageData);
  });
  return pagesOut;
}

async function collectFallbackStreamsWithoutXref(
  pdfBytes: Uint8Array,
  graph: ActivePdfObjectGraph
): Promise<{ contentStreams: string[]; fallbackCMap?: PdfFontCMapInfo }> {
  const contentStreams: string[] = [];
  const mergedCMap: PdfFontCMapInfo = { cmapTable: new Map(), codeUnitBytes: 0, twoByteRanges: [] };
  for (const stmRec of graph.activeStreamObjById.values()) {
    const slice = resolveObjStreamSlice(stmRec, pdfBytes, graph.scalarById);
    if (!slice) continue;
    const hasFilter = /\/(?:Filter|F)\b/.test(stmRec.dictInner);
    let decoded = "";
    if (hasFilter) {
      const payload = decodePdfStreamPayload(stmRec.dictInner, slice, graph.objDictById, graph.scalarById);
      decoded = payload ? new TextDecoder("latin1").decode(payload) : await tryInflateFlateStream(slice);
    } else {
      decoded = new TextDecoder("latin1").decode(slice);
    }
    if (!decoded) continue;
    if (decoded.includes("beginbfchar") || decoded.includes("beginbfrange")) {
      const parsed = parseToUnicodeCMapInfo(decoded);
      for (const [kCid, vStr] of parsed.cmapTable.entries()) mergedCMap.cmapTable.set(kCid, vStr);
      if (mergedCMap.codeUnitBytes === 0) mergedCMap.codeUnitBytes = parsed.codeUnitBytes;
    } else if (decoded.includes("BT") && !/\/Type\s*\/(?:XObject|ObjStm|XRef)\b/.test(stmRec.dictInner)) {
      contentStreams.push(decoded);
    }
  }
  return { contentStreams, fallbackCMap: mergedCMap.cmapTable.size > 0 ? mergedCMap : undefined };
}

function buildScannedPdfFallbackPage(
  fileName: string,
  byteLength: number,
  rotationDeg: number | undefined,
  sourceDocId: string,
  pdfBytes: Uint8Array
): ExtractedPdfPageData {
  const pg: ExtractedPdfPageData = {
    pageNumber: 1,
    sourcePageIndex: 0,
    sourceDocId,
    title: t("pdf.stream.scannedPreviewTitle", { fileName }),
    paragraphs: [t("pdf.stream.binaryLoadedDesc", { fileName, bytes: byteLength.toLocaleString() })],
    tableRows: [
      [t("pdf.stream.colFileName"), fileName],
      [t("pdf.stream.colByteSize"), `${byteLength}`]
    ],
    rotationDeg
  };
  attachNonEnumerableExternalBytes(pg, pdfBytes);
  return pg;
}

interface EmbeddedPdfStructuredPayload {
  rotationDeg?: number;
  watermarkText?: string;
  pages?: Array<{
    sourcePageIndex?: number;
    pageRotationDeg?: number;
    pageTitle?: string;
    plainParagraphs?: string[];
    tableRows?: string[][];
    strokes?: ExtractedPdfStrokeData[];
  }>;
}

function decodeBase64Utf8Json(base64Payload: string): EmbeddedPdfStructuredPayload | null {
  try {
    const binStr = atob(base64Payload.trim());
    const bytes = new Uint8Array(binStr.length);
    for (let i = 0; i < binStr.length; i += 1) bytes[i] = binStr.charCodeAt(i) & 0xff;
    return JSON.parse(new TextDecoder("utf-8").decode(bytes)) as EmbeddedPdfStructuredPayload;
  } catch (decodeErr: unknown) {
    return decodeErr instanceof Error ? null : null;
  }
}

function mergeNativeAcroIntoEmbeddedStrokes(
  embeddedStrokes: readonly ExtractedPdfStrokeData[],
  nativeAcro: readonly ExtractedPdfStrokeData[]
): ExtractedPdfStrokeData[] {
  const out: ExtractedPdfStrokeData[] = embeddedStrokes.map((st) => ({ ...st }));
  for (const acroItem of nativeAcro) {
    const existing = out.find((st) => st.subVariant === "form_field" && st.formFieldKey === acroItem.formFieldKey);
    if (existing) {
      existing.origFieldObjId = acroItem.origFieldObjId;
      existing.origParentFieldObjId = acroItem.origParentFieldObjId;
      existing.origPdfRect = acroItem.origPdfRect;
      existing.formFieldValue = acroItem.formFieldValue;
      existing.freeText = acroItem.freeText;
      existing.labelText = acroItem.labelText;
    } else {
      out.push({ ...acroItem });
    }
  }
  return out;
}

function tryExtractEmbeddedWoModelPages(
  latinRaw: string,
  fallbackRot: number | undefined,
  sourceDocId: string,
  pdfBytes: Uint8Array,
  acroWidgetsByPage: ReadonlyMap<number, ExtractedPdfStrokeData[]>
): ExtractedPdfPageData[] | null {
  const markerMatches = Array.from(latinRaw.matchAll(/%WO_MODEL_JSON:([A-Za-z0-9+/=]+)\r?\n/g));
  const markerMatch = markerMatches[markerMatches.length - 1];
  if (!markerMatch) return null;
  const parsed = decodeBase64Utf8Json(markerMatch[1]) as (ReturnType<typeof decodeBase64Utf8Json> & {
    bookmarks?: Array<{ title?: string; pageIdx?: number }>;
  }) | null;
  if (!parsed || !Array.isArray(parsed.pages) || parsed.pages.length === 0) return null;
  const effRot = typeof parsed.rotationDeg === "number" ? parsed.rotationDeg : fallbackRot;
  const effWm = parsed.watermarkText || undefined;
  const restoredBookmarks = Array.isArray(parsed.bookmarks)
    ? parsed.bookmarks
        .filter((item): item is { title: string; pageIdx: number } => typeof item?.title === "string" && typeof item?.pageIdx === "number")
        .map((item) => ({ title: item.title, pageIdx: item.pageIdx }))
    : undefined;
  return parsed.pages.map((pg, idx) => {
    const cleanTitle = pg.pageTitle ?? "";
    const rawParas = Array.isArray(pg.plainParagraphs) ? [...pg.plainParagraphs] : [];
    const strokes = mergeNativeAcroIntoEmbeddedStrokes(
      Array.isArray(pg.strokes) ? pg.strokes : [],
      acroWidgetsByPage.get(idx) ?? []
    );
    const freeTexts = strokes
      .map((st) => (st.tool === "freetext" ? (st.freeText ?? st.labelText ?? "").trim() : ""))
      .filter(Boolean);
    const pageItem: ExtractedPdfPageData & { bookmarks?: Array<{ title: string; pageIdx: number }> } = {
      pageNumber: idx + 1,
      sourcePageIndex: pg.sourcePageIndex ?? idx,
      sourceDocId,
      title: cleanTitle,
      paragraphs: [...(cleanTitle ? [cleanTitle] : []), ...rawParas, ...freeTexts],
      rawParagraphs: rawParas,
      tableRows: Array.isArray(pg.tableRows) ? pg.tableRows.map((row) => [...row]) : [],
      strokes,
      watermarkText: effWm,
      rotationDeg: typeof pg.pageRotationDeg === "number" ? pg.pageRotationDeg : effRot,
      ...(idx === 0 && restoredBookmarks && restoredBookmarks.length > 0 ? { bookmarks: restoredBookmarks } : {})
    };
    attachNonEnumerableExternalBytes(pageItem, pdfBytes);
    return pageItem;
  });
}

function hasPdfRasterImageResource(latinRaw: string): boolean {
  return /\/Subtype\s*\/Image\b|\/XObject\b/.test(latinRaw);
}

function buildBlankSeedPdfPage(rotationDeg: number | undefined, sourceDocId: string, pdfBytes: Uint8Array): ExtractedPdfPageData {
  const pg: ExtractedPdfPageData = {
    pageNumber: 1, sourcePageIndex: 0, sourceDocId, title: "", paragraphs: [], rawParagraphs: [],
    tableRows: [], strokes: [], rotationDeg, isBlankSeed: true
  };
  attachNonEnumerableExternalBytes(pg, pdfBytes);
  return pg;
}

function skipPdfNestedLiteralOrBracket(dictInner: string, startPos: number): number {
  const lead = dictInner[startPos];
  if (lead === "(") {
    let depth = 1;
    let cursor = startPos + 1;
    while (cursor < dictInner.length && depth > 0) {
      if (dictInner[cursor] === "\\") { cursor += 2; continue; }
      if (dictInner[cursor] === "(") depth += 1;
      else if (dictInner[cursor] === ")") depth -= 1;
      cursor += 1;
    }
    return cursor;
  }
  if (lead === "[") {
    let depth = 1;
    let cursor = startPos + 1;
    while (cursor < dictInner.length && depth > 0) {
      if (dictInner[cursor] === "(" || (dictInner[cursor] === "<" && dictInner[cursor + 1] !== "<")) {
        cursor = skipPdfNestedLiteralOrBracket(dictInner, cursor);
        continue;
      }
      if (dictInner[cursor] === "[") depth += 1;
      else if (dictInner[cursor] === "]") depth -= 1;
      cursor += 1;
    }
    return cursor;
  }
  const closeHex = dictInner.indexOf(">", startPos + 1);
  return closeHex >= 0 ? closeHex + 1 : dictInner.length;
}

function hasTopLevelEncryptKeyInPdfDict(dictInner: string): boolean {
  let depth = 0;
  let pos = 0;
  while (pos < dictInner.length) {
    const ch = dictInner[pos]!;
    if (ch <= " ") { pos += 1; continue; }
    if (ch === "%") {
      while (pos < dictInner.length && dictInner[pos] !== "\n" && dictInner[pos] !== "\r") pos += 1;
      continue;
    }
    const pair = dictInner.slice(pos, pos + 2);
    if (pair === "<<") { depth += 1; pos += 2; continue; }
    if (pair === ">>") { depth = Math.max(0, depth - 1); pos += 2; continue; }
    if (ch === "(" || ch === "[" || ch === "<") {
      pos = skipPdfNestedLiteralOrBracket(dictInner, pos);
      continue;
    }
    if (depth === 0 && ch === "/") {
      const nameHit = dictInner.slice(pos + 1).match(/^[^\s/<>[\]()%]+/);
      const keyName = nameHit ? nameHit[0] : "";
      pos += 1 + keyName.length;
      if (keyName === "Encrypt") {
        const valTail = dictInner.slice(pos).trimStart();
        if (!/^null\b/.test(valTail)) return true;
      }
      continue;
    }
    pos += 1;
  }
  return false;
}

function isOffsetInsideScannedStream(
  targetOffset: number,
  streamRanges: ReadonlyArray<{ start: number; end: number }>
): boolean {
  for (const range of streamRanges) {
    if (targetOffset >= range.start && targetOffset <= range.end) return true;
  }
  return false;
}

export function validateRawPdfBinaryIntegrity(pdfBytes: Uint8Array, latinRaw?: string): void {
  if (pdfBytes.byteLength === 0) return;
  const resolvedLatin = latinRaw ?? new TextDecoder("latin1").decode(pdfBytes);
  if (!resolvedLatin.slice(0, 1024).includes("%PDF-")) {
    throw new Error("PDF 文件头已损坏或非有效 PDF 格式（缺少 %PDF- 标识）");
  }
  const prims = scanTopLevelPdfPrimitives(resolvedLatin);
  const streamRanges: Array<{ start: number; end: number }> = [];
  for (const objRec of prims.objectsAtOffset.values()) {
    if (objRec.streamStart >= 0 && objRec.endstreamOffset >= objRec.streamStart) {
      streamRanges.push({ start: objRec.streamStart, end: objRec.endstreamOffset + 9 });
    }
    if (/\/Type\s*\/XRef\b/.test(objRec.dictInner) && hasTopLevelEncryptKeyInPdfDict(objRec.dictInner)) {
      throw new Error("该 PDF 文档受密码加密保护（检测到 /Encrypt 加密字典），无法直接解析或修改");
    }
  }
  const trailerRe = /(?:^|[\r\n\s])trailer\s*<</g;
  for (let trHit = trailerRe.exec(resolvedLatin); trHit !== null; trHit = trailerRe.exec(resolvedLatin)) {
    const dictOpen = trHit.index + trHit[0].length - 2;
    if (isOffsetInsideScannedStream(dictOpen, streamRanges)) continue;
    const bal = readBalancedDictInner(resolvedLatin, dictOpen);
    if (bal && hasTopLevelEncryptKeyInPdfDict(bal.inner)) {
      throw new Error("该 PDF 文档受密码加密保护（检测到 /Encrypt 加密字典），无法直接解析或修改");
    }
  }
}

function hasValidMinimalPdfStructure(latinRaw: string): boolean {
  if (!/%%EOF/.test(latinRaw)) return false;
  if (!/\b\d+\s+\d+\s+obj\b[\s\S]*?\bendobj\b/.test(latinRaw)) return false;
  return /\/Type\s*\/Page\b/.test(latinRaw) || /stream\r?\n[\s\S]*?\r?\nendstream/.test(latinRaw);
}

async function extractFallbackStreamPagesWithoutTree(
  pdfBytes: Uint8Array,
  latinRaw: string,
  graph: ActivePdfObjectGraph,
  fileName: string,
  docRotation: number | undefined,
  sourceDocId: string,
  hasRaster: boolean
): Promise<ExtractedPdfPageData[]> {
  const { contentStreams, fallbackCMap } = await collectFallbackStreamsWithoutXref(pdfBytes, graph);
  const fallbackPages: ExtractedPdfPageData[] = [];
  for (const stmText of contentStreams) {
    const { runs, watermarkText, hasVectorGrid } = extractRunsFromFullPageStream(stmText, new Map(), fallbackCMap);
    const layout = reconstructLayoutFromPositionedRuns(runs, hasVectorGrid);
    if (layout.paragraphs.length > 0 || watermarkText) {
      const nextNo = fallbackPages.length + 1;
      const pg: ExtractedPdfPageData = {
        pageNumber: nextNo, sourcePageIndex: nextNo - 1, sourceDocId,
        title: t("pdf.stream.extractedPageTitle", { fileName, page: nextNo }),
        paragraphs: layout.paragraphs, tableRows: layout.tableRows, watermarkText, rotationDeg: docRotation
      };
      attachNonEnumerableExternalBytes(pg, pdfBytes);
      fallbackPages.push(pg);
    }
  }
  if (fallbackPages.length > 0) return fallbackPages;
  if (!hasRaster) {
    if (!hasValidMinimalPdfStructure(latinRaw)) {
      throw new Error("PDF 字节流已截断或损坏：未检测到有效的页面对象或内容流");
    }
    return [buildBlankSeedPdfPage(docRotation, sourceDocId, pdfBytes)];
  }
  return [buildScannedPdfFallbackPage(fileName, pdfBytes.byteLength, docRotation, sourceDocId, pdfBytes)];
}

function decodePdfOutlineTitleToken(rawToken: string): string {
  const trimmed = rawToken.trim();
  if (trimmed.startsWith("<") && trimmed.endsWith(">")) {
    const hex = trimmed.slice(1, -1).replace(/\s+/g, "").toUpperCase();
    if (hex.startsWith("FEFF")) {
      let decoded = "";
      for (let i = 4; i + 3 < hex.length; i += 4) {
        decoded += String.fromCharCode(Number.parseInt(hex.slice(i, i + 4), 16));
      }
      return decoded.trim();
    }
  }
  if (trimmed.startsWith("(") && trimmed.endsWith(")")) {
    return trimmed.slice(1, -1).replace(/\\([()\\])/g, "$1").trim();
  }
  return "";
}

function extractNativePdfOutlineBookmarks(
  graph: ActivePdfObjectGraph,
  pageObjects: ReadonlyArray<{ objId: number }>
): Array<{ title: string; pageIdx: number }> {
  const pageIndexByObjId = new Map<number, number>();
  pageObjects.forEach((pgObj, idx) => pageIndexByObjId.set(pgObj.objId, idx));
  const out: Array<{ title: string; pageIdx: number }> = [];
  for (const dict of graph.objDictById.values()) {
    if (!/\/Title\s*(?:<|\()/.test(dict) || !/\/Parent\s+\d+\s+\d+\s+R/.test(dict)) continue;
    const titleMatch = dict.match(/\/Title\s*(<[0-9A-Fa-f\s]+>|\((?:\\.|[^\\)])*\))/);
    const title = titleMatch ? decodePdfOutlineTitleToken(titleMatch[1]) : "";
    if (!title) continue;
    const destMatch = dict.match(/\/Dest\s*\[\s*(\d+)\s+\d+\s+R/);
    const pageObjId = destMatch ? Number.parseInt(destMatch[1], 10) : -1;
    const pageIdx = pageIndexByObjId.get(pageObjId) ?? 0;
    out.push({ title, pageIdx });
  }
  return out;
}

export async function extractRealPdfPagesFromBinary(
  pdfBytes: Uint8Array,
  fileName: string
): Promise<ExtractedPdfPageData[]> {
  const latinRaw = new TextDecoder("latin1").decode(pdfBytes);
  validateRawPdfBinaryIntegrity(pdfBytes, latinRaw);
  const sourceDocId = pdfBytes.byteLength > 0 ? registerPdfSourceBytes(pdfBytes, false) : "";
  const graph = inspectPdfObjectGraph(pdfBytes);
  const inspected = inspectPdfForIncrementalSave(pdfBytes);
  const inspectedRot = inspected?.pageObjects[0]
    ? resolveEffectiveOrigPageRotateDeg(inspected.pageObjects[0].dictInner, inspected.objDictById)
    : undefined;
  const rotMatch = latinRaw.match(/\/Rotate\s+(-?\d+)/);
  const rawRot = inspectedRot ?? (rotMatch ? Number.parseInt(rotMatch[1], 10) : undefined);
  const docRotation = rawRot !== undefined ? (((rawRot % 360) + 360) % 360) : undefined;
  const acroWidgetsByPage = pdfBytes.byteLength > 0 ? extractPdfAcroFormWidgetsByPage(pdfBytes) : new Map();

  const embeddedPages = tryExtractEmbeddedWoModelPages(latinRaw, docRotation, sourceDocId, pdfBytes, acroWidgetsByPage);
  if (embeddedPages) return embeddedPages;

  const hasRaster = hasPdfRasterImageResource(latinRaw);
  const structuredPages = extractStructuredTreePages(pdfBytes, graph, fileName, docRotation, sourceDocId, acroWidgetsByPage);
  if (structuredPages && structuredPages.length > 0) {
    const allEmpty = structuredPages.every((pg) => pg.paragraphs.length === 0 && (pg.strokes?.length ?? 0) === 0 && !pg.watermarkText);
    if (allEmpty && structuredPages.length === 1) {
      return [hasRaster ? buildScannedPdfFallbackPage(fileName, pdfBytes.byteLength, docRotation, sourceDocId, pdfBytes) : buildBlankSeedPdfPage(docRotation, sourceDocId, pdfBytes)];
    }
    const nativeBookmarks = inspected ? extractNativePdfOutlineBookmarks(graph, inspected.pageObjects) : [];
    if (nativeBookmarks.length > 0) {
      (structuredPages[0] as ExtractedPdfPageData & { bookmarks?: Array<{ title: string; pageIdx: number }> }).bookmarks = nativeBookmarks;
    }
    return structuredPages;
  }
  return extractFallbackStreamPagesWithoutTree(pdfBytes, latinRaw, graph, fileName, docRotation, sourceDocId, hasRaster);
}
