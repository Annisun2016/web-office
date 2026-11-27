import {
  PDF_A4_HEIGHT_PT,
  PDF_A4_WIDTH_PT,
  PDF_CANVAS_HEIGHT_PX,
  PDF_CANVAS_WIDTH_PX,
  type PdfPageModel,
  type PdfStreamResourceNames,
  type PdfStrokeRecord
} from "./PdfAdvancedToolsEngine";
import type { PdfArrowEndKind, PdfLineDashKind, PdfRichStrokeRecord } from "./PdfContextMeasureAndOverlays";
import {
  decodeAscii85PdfBytes,
  decodeAsciiHexPdfBytes,
  decodeLzwPdfBytes,
  decodeRunLengthPdfBytes,
  extractOrderedPdfDecodeParms,
  extractOrderedPdfFilterNames,
  type PdfFilterParmsSpec
} from "./PdfStreamFilterPipelineCodec";

export type PdfBoxTuple = readonly [number, number, number, number];

export interface PdfVisualSizePt {
  widthPt: number;
  heightPt: number;
}

export interface ParsedPdfObjDict {
  objId: number;
  dictInner: string;
}

export interface ExtendedPdfTailInfo {
  prevXrefOffset: number;
  isXrefStream: boolean;
  rootRef: string;
  infoRef?: string;
  idArrayRaw?: string;
  maxObjId: number;
  pageObjects: ParsedPdfObjDict[];
  objDictById: Map<number, string>;
}

const FIXED_LIT_CODES = (() => {
  const lengths = new Uint8Array(288);
  for (let i = 0; i <= 143; i += 1) lengths[i] = 8;
  for (let i = 144; i <= 255; i += 1) lengths[i] = 9;
  for (let i = 256; i <= 279; i += 1) lengths[i] = 7;
  for (let i = 280; i <= 287; i += 1) lengths[i] = 8;
  return buildHuffmanLookup(lengths);
})();

const FIXED_DIST_CODES = (() => {
  const lengths = new Uint8Array(32);
  lengths.fill(5);
  return buildHuffmanLookup(lengths);
})();

const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

interface HuffmanTable {
  counts: Uint16Array;
  symbols: Uint16Array;
}

function buildHuffmanLookup(codeLengths: Uint8Array): HuffmanTable {
  const counts = new Uint16Array(16);
  for (let i = 0; i < codeLengths.length; i += 1) {
    if (codeLengths[i] > 0 && codeLengths[i] < 16) counts[codeLengths[i]] += 1;
  }
  const offsets = new Uint16Array(16);
  let total = 0;
  for (let i = 1; i < 16; i += 1) {
    offsets[i] = total;
    total += counts[i];
  }
  const symbols = new Uint16Array(codeLengths.length);
  for (let i = 0; i < codeLengths.length; i += 1) {
    const len = codeLengths[i];
    if (len > 0 && len < 16) {
      symbols[offsets[len]] = i;
      offsets[len] += 1;
    }
  }
  return { counts, symbols };
}

interface BitReaderState {
  data: Uint8Array;
  pos: number;
  bitBuf: number;
  bitCnt: number;
}

function readBits(reader: BitReaderState, numBits: number): number {
  while (reader.bitCnt < numBits) {
    if (reader.pos >= reader.data.length) throw new Error("Unexpected EOF in deflate stream");
    reader.bitBuf |= reader.data[reader.pos] << reader.bitCnt;
    reader.pos += 1;
    reader.bitCnt += 8;
  }
  const val = reader.bitBuf & ((1 << numBits) - 1);
  reader.bitBuf >>>= numBits;
  reader.bitCnt -= numBits;
  return val;
}

function decodeSymbol(reader: BitReaderState, table: HuffmanTable): number {
  let code = 0;
  let first = 0;
  let index = 0;
  for (let i = 1; i < 16; i += 1) {
    code |= readBits(reader, 1);
    const count = table.counts[i];
    if (code - count < first) return table.symbols[index + (code - first)];
    index += count;
    first += count;
    first <<= 1;
    code <<= 1;
  }
  throw new Error("Invalid Huffman code in PDF stream");
}

function decodeDynamicTables(reader: BitReaderState): { litTable: HuffmanTable; distTable: HuffmanTable } {
  const hlit = readBits(reader, 5) + 257;
  const hdist = readBits(reader, 5) + 1;
  const hclen = readBits(reader, 4) + 4;
  const clLengths = new Uint8Array(19);
  for (let i = 0; i < hclen; i += 1) clLengths[CL_ORDER[i]] = readBits(reader, 3);
  const clTable = buildHuffmanLookup(clLengths);
  const allLengths = new Uint8Array(hlit + hdist);
  let idx = 0;
  while (idx < allLengths.length) {
    const sym = decodeSymbol(reader, clTable);
    if (sym < 16) {
      allLengths[idx++] = sym;
    } else if (sym === 16) {
      const prev = idx > 0 ? allLengths[idx - 1] : 0;
      const rep = readBits(reader, 2) + 3;
      for (let k = 0; k < rep && idx < allLengths.length; k += 1) allLengths[idx++] = prev;
    } else {
      const zeroRep = sym === 17 ? readBits(reader, 3) + 3 : readBits(reader, 7) + 11;
      idx += zeroRep;
    }
  }
  return {
    litTable: buildHuffmanLookup(allLengths.subarray(0, hlit)),
    distTable: buildHuffmanLookup(allLengths.subarray(hlit))
  };
}

export const MAX_PDF_INFLATE_BLOCK_BYTES = 16 * 1024 * 1024;

export class PdfStreamInflationLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PdfStreamInflationLimitError";
  }
}

export function inflateCompressedBlock(
  reader: BitReaderState,
  litTable: HuffmanTable,
  distTable: HuffmanTable,
  out: number[]
): void {
  while (true) {
    const sym = decodeSymbol(reader, litTable);
    if (sym === 256) return;
    if (sym < 256) {
      if (out.length + 1 > MAX_PDF_INFLATE_BLOCK_BYTES) {
        throw new PdfStreamInflationLimitError(
          `PDF 安全拦截：Flate 流解压输出超过 16MB 上限 (${MAX_PDF_INFLATE_BLOCK_BYTES} 字节)`
        );
      }
      out.push(sym);
      continue;
    }
    const lenIdx = sym - 257;
    const copyLen = LEN_BASE[lenIdx] + readBits(reader, LEN_EXTRA[lenIdx]);
    if (out.length + copyLen > MAX_PDF_INFLATE_BLOCK_BYTES) {
      throw new PdfStreamInflationLimitError(
        `PDF 安全拦截：Flate 流解压输出超过 16MB 上限 (${MAX_PDF_INFLATE_BLOCK_BYTES} 字节)`
      );
    }
    const distSym = decodeSymbol(reader, distTable);
    const copyDist = DIST_BASE[distSym] + readBits(reader, DIST_EXTRA[distSym]);
    for (let i = 0; i < copyLen; i += 1) {
      out.push(out[out.length - copyDist] ?? 0);
    }
  }
}

function readUncompressedDeflateBlock(reader: BitReaderState, out: number[]): boolean {
  reader.bitBuf = 0;
  reader.bitCnt = 0;
  if (reader.pos + 4 > reader.data.length) return false;
  const blockLen = reader.data[reader.pos] | (reader.data[reader.pos + 1] << 8);
  reader.pos += 4;
  if (reader.pos + blockLen > reader.data.length) return false;
  if (out.length + blockLen > MAX_PDF_INFLATE_BLOCK_BYTES) {
    throw new PdfStreamInflationLimitError(
      `PDF 安全拦截：Flate 未压缩块累计输出超过 16MB 上限 (${MAX_PDF_INFLATE_BLOCK_BYTES} 字节)`
    );
  }
  for (let i = 0; i < blockLen; i += 1) {
    out.push(reader.data[reader.pos++]);
  }
  return true;
}

export function inflateZlibBytesSync(rawBytes: Uint8Array): Uint8Array | null {
  try {
    let startOffset = 0;
    if (rawBytes.length >= 2 && (rawBytes[0] & 0x0f) === 8 && ((rawBytes[0] << 8) + rawBytes[1]) % 31 === 0) {
      startOffset = (rawBytes[1] & 0x20) !== 0 ? 6 : 2;
    }
    const reader: BitReaderState = { data: rawBytes, pos: startOffset, bitBuf: 0, bitCnt: 0 };
    const out: number[] = [];
    let isFinal = 0;
    while (isFinal === 0) {
      isFinal = readBits(reader, 1);
      const bType = readBits(reader, 2);
      if (bType === 0) {
        if (!readUncompressedDeflateBlock(reader, out)) return null;
      } else if (bType === 1) {
        inflateCompressedBlock(reader, FIXED_LIT_CODES, FIXED_DIST_CODES, out);
      } else if (bType === 2) {
        const dyn = decodeDynamicTables(reader);
        inflateCompressedBlock(reader, dyn.litTable, dyn.distTable, out);
      } else {
        return null;
      }
    }
    return Uint8Array.from(out);
  } catch (err: unknown) {
    if (err instanceof PdfStreamInflationLimitError) throw err;
    return err instanceof Error ? null : null;
  }
}

function paethPredictorByte(left: number, up: number, upLeft: number): number {
  const est = left + up - upLeft;
  const dLeft = Math.abs(est - left);
  const dUp = Math.abs(est - up);
  const dUpLeft = Math.abs(est - upLeft);
  if (dLeft <= dUp && dLeft <= dUpLeft) return left;
  return dUp <= dUpLeft ? up : upLeft;
}

function unfilterSinglePngRow(
  filterType: number,
  src: Uint8Array,
  srcOffset: number,
  rowBytes: number,
  prevRow: Uint8Array,
  dstRow: Uint8Array,
  bytesPerPixel: number
): void {
  const normFilter = filterType >= 10 && filterType <= 14 ? filterType - 10 : filterType;
  for (let i = 0; i < rowBytes; i += 1) {
    const rawVal = src[srcOffset + i] ?? 0;
    const left = i >= bytesPerPixel ? dstRow[i - bytesPerPixel] : 0;
    const up = prevRow[i] ?? 0;
    const upLeft = i >= bytesPerPixel ? prevRow[i - bytesPerPixel] : 0;
    if (normFilter === 1) dstRow[i] = (rawVal + left) & 0xff;
    else if (normFilter === 2) dstRow[i] = (rawVal + up) & 0xff;
    else if (normFilter === 3) dstRow[i] = (rawVal + ((left + up) >> 1)) & 0xff;
    else if (normFilter === 4) dstRow[i] = (rawVal + paethPredictorByte(left, up, upLeft)) & 0xff;
    else dstRow[i] = rawVal;
  }
}

function unfilterTiffPredictorBytes(raw: Uint8Array, rowBytes: number, bytesPerPixel: number): Uint8Array {
  const out = new Uint8Array(raw.length);
  for (let rowStart = 0; rowStart < raw.length; rowStart += rowBytes) {
    const limit = Math.min(rowBytes, raw.length - rowStart);
    for (let i = 0; i < limit; i += 1) {
      const prev = i >= bytesPerPixel ? out[rowStart + i - bytesPerPixel] : 0;
      out[rowStart + i] = (raw[rowStart + i] + prev) & 0xff;
    }
  }
  return out;
}

export function unfilterPngPredictorBytes(
  raw: Uint8Array,
  predictor: number,
  columns: number,
  bytesPerPixel = 1,
  colors = 1,
  bitsPerComponent = 8
): Uint8Array {
  const bpp = Math.max(1, bytesPerPixel);
  const rowBytes =
    bitsPerComponent < 8
      ? Math.max(1, Math.ceil((Math.max(1, columns) * Math.max(1, colors) * Math.max(1, bitsPerComponent)) / 8))
      : Math.max(1, columns) * bpp;
  if (predictor <= 1 || columns <= 0 || raw.length === 0) return raw;
  if (predictor === 2) return unfilterTiffPredictorBytes(raw, rowBytes, bpp);
  if (predictor < 10 || predictor > 15) return raw;
  const stride = rowBytes + 1;
  const fullRows = Math.floor(raw.length / stride);
  const remData = raw.length % stride > 1 ? (raw.length % stride) - 1 : 0;
  const out = new Uint8Array(fullRows * rowBytes + remData);
  let prevRow = new Uint8Array(rowBytes);
  let outPos = 0;
  for (let rowIdx = 0; rowIdx < fullRows; rowIdx += 1) {
    const rowStart = rowIdx * stride;
    const curRow = new Uint8Array(rowBytes);
    unfilterSinglePngRow(raw[rowStart], raw, rowStart + 1, rowBytes, prevRow, curRow, bpp);
    out.set(curRow, outPos);
    outPos += rowBytes;
    prevRow = curRow;
  }
  if (remData > 0) {
    const tailStart = fullRows * stride;
    const curRow = new Uint8Array(rowBytes);
    unfilterSinglePngRow(raw[tailStart], raw, tailStart + 1, remData, prevRow, curRow, bpp);
    out.set(curRow.subarray(0, remData), outPos);
  }
  return out;
}

export function readBalancedDictInner(source: string, openOffset: number): { inner: string; endOffset: number } | null {
  if (source.slice(openOffset, openOffset + 2) !== "<<") return null;
  let depth = 0;
  let cursor = openOffset;
  while (cursor < source.length - 1) {
    const pair = source.slice(cursor, cursor + 2);
    if (pair === "<<") {
      depth += 1;
      cursor += 2;
      continue;
    }
    if (pair === ">>") {
      depth -= 1;
      if (depth === 0) return { inner: source.slice(openOffset + 2, cursor), endOffset: cursor + 2 };
      cursor += 2;
      continue;
    }
    cursor += 1;
  }
  return null;
}

function applySinglePdfStreamFilterStage(
  filterName: string,
  stageInput: Uint8Array,
  parms: PdfFilterParmsSpec
): Uint8Array | null {
  const norm = filterName.trim();
  if (norm === "FlateDecode" || norm === "Fl") {
    const inflated = inflateZlibBytesSync(stageInput);
    if (!inflated) return null;
    return parms.predictor > 1
      ? unfilterPngPredictorBytes(inflated, parms.predictor, parms.columns, parms.bpp, parms.colors ?? 1, parms.bitsPerComponent ?? 8)
      : inflated;
  }
  if (norm === "LZWDecode" || norm === "LZW") {
    const lzwDecoded = decodeLzwPdfBytes(stageInput, parms.earlyChange, MAX_PDF_INFLATE_BLOCK_BYTES);
    if (!lzwDecoded) return null;
    return parms.predictor > 1
      ? unfilterPngPredictorBytes(lzwDecoded, parms.predictor, parms.columns, parms.bpp, parms.colors ?? 1, parms.bitsPerComponent ?? 8)
      : lzwDecoded;
  }
  if (norm === "ASCII85Decode" || norm === "A85") {
    return decodeAscii85PdfBytes(stageInput, MAX_PDF_INFLATE_BLOCK_BYTES);
  }
  if (norm === "ASCIIHexDecode" || norm === "AHx") {
    return decodeAsciiHexPdfBytes(stageInput, MAX_PDF_INFLATE_BLOCK_BYTES);
  }
  if (norm === "RunLengthDecode" || norm === "RL") {
    return decodeRunLengthPdfBytes(stageInput, MAX_PDF_INFLATE_BLOCK_BYTES);
  }
  if (norm === "Crypt") return stageInput;
  return stageInput;
}

export function decodePdfStreamPayload(
  dictInner: string,
  streamSlice: Uint8Array,
  dictById?: ReadonlyMap<number, string>,
  scalarById?: ReadonlyMap<number, string>
): Uint8Array | null {
  const filterNames = extractOrderedPdfFilterNames(dictInner, scalarById);
  if (filterNames.length === 0) return streamSlice;
  const parmsList = extractOrderedPdfDecodeParms(dictInner, filterNames.length, dictById, scalarById);
  let currentBytes: Uint8Array | null = streamSlice;
  for (let i = 0; i < filterNames.length; i += 1) {
    if (!currentBytes) return null;
    const stageParms = parmsList[i] ?? { predictor: 1, columns: 1, bpp: 1, earlyChange: 1 };
    currentBytes = applySinglePdfStreamFilterStage(filterNames[i]!, currentBytes, stageParms);
  }
  return currentBytes;
}

export interface RawScannedTopObj {
  objId: number;
  offset: number;
  dictInner: string;
  streamStart: number;
  endstreamOffset: number;
}

export interface ScannedPdfPrimitives {
  objectsAtOffset: Map<number, RawScannedTopObj>;
  latestObjById: Map<number, RawScannedTopObj>;
  rawDictById: Map<number, string>;
  scalarById: Map<number, string>;
  maxFoundId: number;
}

function extractStreamBoundsAfterDict(
  latinRaw: string,
  afterDictOffset: number,
  ownDictInner: string
): { streamStart: number; endstreamOffset: number } {
  const tailSlice = latinRaw.slice(afterDictOffset, Math.min(latinRaw.length, afterDictOffset + 64));
  const streamHead = tailSlice.match(/^\s*stream(?:\r\n|\n|\r)/);
  if (!streamHead) return { streamStart: -1, endstreamOffset: -1 };
  const streamStart = afterDictOffset + streamHead[0].length;
  const directLenHit = ownDictInner.match(/\/Length\s+(\d+)\b(?![\s\d]*R\b)/);
  const searchFrom = directLenHit
    ? Math.min(latinRaw.length, streamStart + Math.max(0, Number.parseInt(directLenHit[1], 10)))
    : streamStart;
  let endPos = latinRaw.indexOf("endstream", searchFrom);
  if (endPos < 0 && searchFrom > streamStart) endPos = latinRaw.indexOf("endstream", streamStart);
  if (endPos < 0) return { streamStart, endstreamOffset: -1 };
  let trimmedEnd = endPos;
  if (latinRaw[trimmedEnd - 1] === "\n") trimmedEnd -= 1;
  if (latinRaw[trimmedEnd - 1] === "\r") trimmedEnd -= 1;
  return { streamStart, endstreamOffset: Math.max(streamStart, trimmedEnd) };
}

function findLeadingDictOffsetAfterObjHeader(latinRaw: string, bodyStart: number): number {
  let cursor = bodyStart;
  const scanLimit = Math.min(latinRaw.length, bodyStart + 512);
  while (cursor < scanLimit) {
    const ch = latinRaw[cursor];
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n" || ch === "\f" || ch === "\0") {
      cursor += 1;
      continue;
    }
    if (ch === "%") {
      while (cursor < scanLimit && latinRaw[cursor] !== "\r" && latinRaw[cursor] !== "\n") {
        cursor += 1;
      }
      continue;
    }
    break;
  }
  return latinRaw.slice(cursor, cursor + 2) === "<<" ? cursor : -1;
}

export function scanTopLevelPdfPrimitives(latinRaw: string): ScannedPdfPrimitives {
  const objectsAtOffset = new Map<number, RawScannedTopObj>();
  const latestObjById = new Map<number, RawScannedTopObj>();
  const rawDictById = new Map<number, string>();
  const scalarById = new Map<number, string>();
  let maxFoundId = 5;
  const headerRe = /(?:^|[\r\n\s])(\d+)\s+(\d+)\s+obj\b/g;
  for (let hit = headerRe.exec(latinRaw); hit !== null; hit = headerRe.exec(latinRaw)) {
    const objId = Number.parseInt(hit[1], 10);
    if (!Number.isFinite(objId)) continue;
    if (objId >= maxFoundId) maxFoundId = objId + 1;
    const tokenLead = hit[0].search(/\d/);
    const exactOffset = hit.index + Math.max(0, tokenLead);
    const bodyStart = hit.index + hit[0].length;
    const dictOffset = findLeadingDictOffsetAfterObjHeader(latinRaw, bodyStart);
    if (dictOffset >= 0) {
      const balanced = readBalancedDictInner(latinRaw, dictOffset);
      if (!balanced) continue;
      const dictInner = balanced.inner.trim();
      const bounds = extractStreamBoundsAfterDict(latinRaw, balanced.endOffset, dictInner);
      const rec: RawScannedTopObj = { objId, offset: exactOffset, dictInner, ...bounds };
      objectsAtOffset.set(exactOffset, rec);
      latestObjById.set(objId, rec);
      rawDictById.set(objId, dictInner);
      if (bounds.streamStart >= 0 && bounds.endstreamOffset >= bounds.streamStart) {
        const endstreamPos = latinRaw.indexOf("endstream", bounds.endstreamOffset);
        const resumeAt = endstreamPos >= 0 ? endstreamPos + 9 : bounds.endstreamOffset;
        if (resumeAt > headerRe.lastIndex) headerRe.lastIndex = resumeAt;
      }
    } else {
      const endObjIdx = latinRaw.indexOf("endobj", bodyStart);
      if (endObjIdx > bodyStart) {
        scalarById.set(objId, latinRaw.slice(bodyStart, endObjIdx).trim());
        if (endObjIdx + 6 > headerRe.lastIndex) headerRe.lastIndex = endObjIdx + 6;
      }
    }
  }
  return { objectsAtOffset, latestObjById, rawDictById, scalarById, maxFoundId };
}

export function resolveObjStreamSlice(
  rec: RawScannedTopObj,
  originalBytes: Uint8Array,
  scalarById: ReadonlyMap<number, string>
): Uint8Array | null {
  if (rec.streamStart < 0) return null;
  let dataLen = -1;
  const refLenHit = rec.dictInner.match(/\/Length\s+(\d+)\s+\d+\s+R\b/);
  if (refLenHit) {
    const resolvedStr = scalarById.get(Number.parseInt(refLenHit[1], 10)) ?? "";
    const parsedRefLen = Number.parseInt(resolvedStr, 10);
    if (Number.isFinite(parsedRefLen) && parsedRefLen >= 0) dataLen = parsedRefLen;
  } else {
    const directHit = rec.dictInner.match(/\/Length\s+(\d+)\b/);
    if (directHit) dataLen = Number.parseInt(directHit[1], 10);
  }
  if (dataLen < 0 && rec.endstreamOffset >= rec.streamStart) {
    dataLen = rec.endstreamOffset - rec.streamStart;
  }
  if (dataLen < 0 || rec.streamStart + dataLen > originalBytes.byteLength) return null;
  return originalBytes.subarray(rec.streamStart, rec.streamStart + dataLen);
}

interface XrefResolvedRecord {
  status: "free" | "inuse" | "compressed";
  field2: number;
  field3: number;
}

interface ParsedXrefChainState {
  entries: Map<number, XrefResolvedRecord>;
  isTopXrefStream: boolean;
  rootRef: string;
  infoRef?: string;
  idArrayRaw?: string;
  maxSize: number;
}

function applyTrailerMetaIfUnset(
  dictStr: string,
  state: ParsedXrefChainState
): { prevOffset: number | null; xrefStmOffset: number | null } {
  if (!state.rootRef) {
    const rootHit = dictStr.match(/\/Root\s+(\d+\s+\d+\s+R)/);
    if (rootHit) state.rootRef = rootHit[1].replace(/\s+/g, " ");
  }
  if (!state.infoRef) {
    const infoHit = dictStr.match(/\/Info\s+(\d+\s+\d+\s+R)/);
    if (infoHit) state.infoRef = infoHit[1].replace(/\s+/g, " ");
  }
  if (!state.idArrayRaw) {
    const idHit = dictStr.match(/\/ID\s*(\[[^\]]*\])/);
    if (idHit) state.idArrayRaw = idHit[1].trim();
  }
  const sizeHit = dictStr.match(/\/Size\s+(\d+)/);
  if (sizeHit) state.maxSize = Math.max(state.maxSize, Number.parseInt(sizeHit[1], 10) || 0);
  const prevHit = dictStr.match(/\/Prev\s+(\d+)/);
  const xrefStmHit = dictStr.match(/\/XRefStm\s+(\d+)/);
  return {
    prevOffset: prevHit ? Number.parseInt(prevHit[1], 10) : null,
    xrefStmOffset: xrefStmHit ? Number.parseInt(xrefStmHit[1], 10) : null
  };
}

function readBigEndianUint(buf: Uint8Array, pos: number, width: number): number {
  let val = 0;
  for (let i = 0; i < width; i += 1) {
    val = val * 256 + (buf[pos + i] ?? 0);
  }
  return val;
}

function decodeXrefStreamRowsToMap(
  rec: RawScannedTopObj,
  originalBytes: Uint8Array,
  prims: ScannedPdfPrimitives
): Map<number, XrefResolvedRecord> {
  const rowMap = new Map<number, XrefResolvedRecord>();
  const wHit = rec.dictInner.match(/\/W\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s*\]/);
  const slice = resolveObjStreamSlice(rec, originalBytes, prims.scalarById);
  if (!wHit || !slice) return rowMap;
  const decoded = decodePdfStreamPayload(rec.dictInner, slice, prims.rawDictById, prims.scalarById);
  if (!decoded) return rowMap;
  const [w0, w1, w2] = [Number.parseInt(wHit[1], 10), Number.parseInt(wHit[2], 10), Number.parseInt(wHit[3], 10)];
  const stride = w0 + w1 + w2;
  if (stride <= 0) return rowMap;
  const sizeVal = Number.parseInt(rec.dictInner.match(/\/Size\s+(\d+)/)?.[1] ?? "0", 10) || 0;
  const idxHit = rec.dictInner.match(/\/Index\s*\[([^\]]+)\]/);
  const idxNums = idxHit ? idxHit[1].trim().split(/\s+/).map((tok) => Number.parseInt(tok, 10)) : [0, sizeVal];
  const totalExpected = idxNums.reduce((acc, val, i) => (i % 2 === 1 ? acc + val : acc), 0);
  if (!idxHit && totalExpected > 1 && decoded.length < totalExpected * stride) return rowMap;
  let cursor = 0;
  for (let subIdx = 0; subIdx + 1 < idxNums.length; subIdx += 2) {
    const [startId, count] = [idxNums[subIdx]!, idxNums[subIdx + 1]!];
    for (let k = 0; k < count && cursor + stride <= decoded.length; k += 1) {
      const fType = w0 === 0 ? 1 : readBigEndianUint(decoded, cursor, w0);
      const f2 = readBigEndianUint(decoded, cursor + w0, w1);
      const f3 = readBigEndianUint(decoded, cursor + w0 + w1, w2);
      cursor += stride;
      const status = fType === 1 ? "inuse" : fType === 2 ? "compressed" : "free";
      rowMap.set(startId + k, { status, field2: f2, field3: f3 });
    }
  }
  return rowMap;
}

function mergeHybridXrefStmIntoSection(
  sectionEntries: Map<number, XrefResolvedRecord>,
  xrefStmOffset: number | null,
  originalBytes: Uint8Array,
  latinRaw: string,
  prims: ScannedPdfPrimitives,
  state: ParsedXrefChainState
): void {
  if (xrefStmOffset === null || xrefStmOffset <= 0 || xrefStmOffset >= originalBytes.byteLength) return;
  const stmObj = findXrefStreamObjNearOffset(xrefStmOffset, latinRaw, prims);
  if (!stmObj) return;
  applyTrailerMetaIfUnset(stmObj.dictInner, state);
  const stmRows = decodeXrefStreamRowsToMap(stmObj, originalBytes, prims);
  for (const [objId, stmRec] of stmRows.entries()) {
    const existing = sectionEntries.get(objId);
    if (!existing || existing.status === "free" || stmRec.status !== "free") {
      sectionEntries.set(objId, stmRec);
    }
  }
}

function parseClassicXrefSectionAt(
  latinRaw: string,
  sectionOffset: number,
  originalBytes: Uint8Array,
  prims: ScannedPdfPrimitives,
  state: ParsedXrefChainState
): number | null {
  const trailerIdx = latinRaw.indexOf("trailer", sectionOffset);
  if (trailerIdx < 0) return null;
  const tableText = latinRaw.slice(sectionOffset + 4, trailerIdx);
  const lines = tableText.split(/\r\n|\n|\r/).map((ln) => ln.trim()).filter(Boolean);
  const sectionEntries = new Map<number, XrefResolvedRecord>();
  let curObjId = 0;
  for (const ln of lines) {
    const subHit = ln.match(/^(\d+)\s+(\d+)$/);
    if (subHit) {
      curObjId = Number.parseInt(subHit[1], 10);
      continue;
    }
    const rowHit = ln.match(/^(\d{1,10})\s+(\d{1,5})\s+([nf])$/);
    if (rowHit) {
      sectionEntries.set(curObjId, {
        status: rowHit[3] === "n" ? "inuse" : "free",
        field2: Number.parseInt(rowHit[1], 10),
        field3: Number.parseInt(rowHit[2], 10)
      });
      curObjId += 1;
    }
  }
  const openDict = latinRaw.indexOf("<<", trailerIdx);
  const bal = openDict >= 0 ? readBalancedDictInner(latinRaw, openDict) : null;
  const trailerMeta = bal ? applyTrailerMetaIfUnset(bal.inner, state) : { prevOffset: null, xrefStmOffset: null };
  mergeHybridXrefStmIntoSection(sectionEntries, trailerMeta.xrefStmOffset, originalBytes, latinRaw, prims, state);
  for (const [objId, rec] of sectionEntries.entries()) {
    if (!state.entries.has(objId)) state.entries.set(objId, rec);
  }
  return trailerMeta.prevOffset;
}

function parseXrefStreamSectionObj(
  rec: RawScannedTopObj,
  originalBytes: Uint8Array,
  prims: ScannedPdfPrimitives,
  state: ParsedXrefChainState
): number | null {
  const { prevOffset } = applyTrailerMetaIfUnset(rec.dictInner, state);
  const rowMap = decodeXrefStreamRowsToMap(rec, originalBytes, prims);
  for (const [targetId, rowRec] of rowMap.entries()) {
    if (!state.entries.has(targetId)) {
      state.entries.set(targetId, rowRec);
    }
  }
  return prevOffset;
}

function findXrefStreamObjNearOffset(
  offset: number,
  latinRaw: string,
  prims: ScannedPdfPrimitives
): RawScannedTopObj | null {
  const exact = prims.objectsAtOffset.get(offset);
  if (exact) return exact;
  const nearText = latinRaw.slice(offset, Math.min(latinRaw.length, offset + 64));
  const idHit = nearText.match(/^\s*(\d+)\s+\d+\s+obj\b/);
  if (!idHit) return null;
  return prims.latestObjById.get(Number.parseInt(idHit[1], 10)) ?? null;
}

function parseFullXrefChain(
  startOffset: number,
  originalBytes: Uint8Array,
  latinRaw: string,
  prims: ScannedPdfPrimitives
): ParsedXrefChainState {
  const probe = latinRaw.slice(startOffset, Math.min(latinRaw.length, startOffset + 128)).trimStart();
  const state: ParsedXrefChainState = {
    entries: new Map<number, XrefResolvedRecord>(),
    isTopXrefStream: !probe.startsWith("xref"),
    rootRef: "",
    maxSize: prims.maxFoundId
  };
  const visited = new Set<number>();
  let curOffset: number | null = startOffset;
  while (curOffset !== null && curOffset >= 0 && curOffset < originalBytes.byteLength && !visited.has(curOffset)) {
    visited.add(curOffset);
    const head = latinRaw.slice(curOffset, Math.min(latinRaw.length, curOffset + 64)).trimStart();
    if (head.startsWith("xref")) {
      const rel = latinRaw.indexOf("xref", curOffset);
      curOffset = rel >= 0 ? parseClassicXrefSectionAt(latinRaw, rel, originalBytes, prims, state) : null;
    } else {
      const xrefObj = findXrefStreamObjNearOffset(curOffset, latinRaw, prims);
      curOffset = xrefObj ? parseXrefStreamSectionObj(xrefObj, originalBytes, prims, state) : null;
    }
  }
  return state;
}

function parseObjectStreamEntriesIntoMap(
  stmObjId: number,
  dictInner: string,
  streamSlice: Uint8Array,
  prims: ScannedPdfPrimitives,
  xrefEntries: ReadonlyMap<number, XrefResolvedRecord>,
  objDictById: Map<number, string>,
  scalarById: Map<number, string>,
  fallbackPageIds: number[]
): void {
  const countMatch = dictInner.match(/\/N\s+(\d+)/);
  const firstMatch = dictInner.match(/\/First\s+(\d+)/);
  if (!countMatch || !firstMatch) return;
  const objCount = Number.parseInt(countMatch[1], 10);
  const firstOffset = Number.parseInt(firstMatch[1], 10);
  const decodedBytes = decodePdfStreamPayload(dictInner, streamSlice, prims.rawDictById, scalarById);
  if (!decodedBytes || firstOffset > decodedBytes.length) return;
  const fullText = new TextDecoder("latin1").decode(decodedBytes);
  const headerTokens = fullText.slice(0, firstOffset).trim().split(/\s+/).map((tok) => Number.parseInt(tok, 10));
  const pairs: Array<{ id: number; relOff: number }> = [];
  for (let i = 0; i + 1 < headerTokens.length && pairs.length < objCount; i += 2) {
    if (Number.isFinite(headerTokens[i]) && Number.isFinite(headerTokens[i + 1])) {
      pairs.push({ id: headerTokens[i], relOff: headerTokens[i + 1] });
    }
  }
  const bodyStr = fullText.slice(firstOffset);
  pairs.forEach((pairItem, idx) => {
    const xr = xrefEntries.get(pairItem.id);
    if (xr && (xr.status === "free" || xr.status === "inuse" || (xr.status === "compressed" && xr.field2 !== stmObjId))) return;
    const endRel = idx + 1 < pairs.length ? pairs[idx + 1].relOff : bodyStr.length;
    const chunk = bodyStr.slice(pairItem.relOff, endRel).trim();
    const dictPos = chunk.indexOf("<<");
    if (dictPos < 0) {
      if (chunk) scalarById.set(pairItem.id, chunk);
      return;
    }
    const balanced = readBalancedDictInner(chunk, dictPos);
    if (!balanced) return;
    objDictById.set(pairItem.id, balanced.inner.trim());
    if (/\/Type\s*\/Page\b(?!s)/.test(balanced.inner) && !fallbackPageIds.includes(pairItem.id)) {
      fallbackPageIds.push(pairItem.id);
    }
  });
}

function collectActiveObjectsWithXref(
  originalBytes: Uint8Array,
  prims: ScannedPdfPrimitives,
  xrefEntries: ReadonlyMap<number, XrefResolvedRecord>
): { objDictById: Map<number, string>; scalarById: Map<number, string>; fallbackPageIds: number[] } {
  const objDictById = new Map<number, string>();
  const scalarById = new Map<number, string>(prims.scalarById);
  const fallbackPageIds: number[] = [];
  const activeObjStms: RawScannedTopObj[] = [];
  for (const [objId, latestRec] of prims.latestObjById.entries()) {
    const xr = xrefEntries.get(objId);
    if (xr && (xr.status === "free" || xr.status === "compressed")) continue;
    const chosen = xr?.status === "inuse" ? (prims.objectsAtOffset.get(xr.field2) ?? latestRec) : latestRec;
    objDictById.set(objId, chosen.dictInner);
    if (/\/Type\s*\/Page\b(?!s)/.test(chosen.dictInner) && !fallbackPageIds.includes(objId)) {
      fallbackPageIds.push(objId);
    } else if (/\/Type\s*\/ObjStm\b/.test(chosen.dictInner)) {
      activeObjStms.push(chosen);
    }
  }
  for (const stmRec of activeObjStms) {
    const slice = resolveObjStreamSlice(stmRec, originalBytes, scalarById);
    if (slice) {
      parseObjectStreamEntriesIntoMap(stmRec.objId, stmRec.dictInner, slice, prims, xrefEntries, objDictById, scalarById, fallbackPageIds);
    }
  }
  return { objDictById, scalarById, fallbackPageIds };
}

function readKidsRefIdsFromPagesDict(dictInner: string, scalarById: ReadonlyMap<number, string>): number[] {
  let kidsBody = "";
  const inlineHit = dictInner.match(/\/Kids\s*\[([^\]]*)\]/);
  if (inlineHit) {
    kidsBody = inlineHit[1];
  } else {
    const refHit = dictInner.match(/\/Kids\s+(\d+)\s+\d+\s+R\b/);
    if (refHit) {
      const arrRaw = scalarById.get(Number.parseInt(refHit[1], 10)) ?? "";
      const arrHit = arrRaw.match(/\[([^\]]*)\]/);
      if (arrHit) kidsBody = arrHit[1];
    }
  }
  const ids: number[] = [];
  for (const refMatch of kidsBody.matchAll(/(\d+)\s+\d+\s+R\b/g)) {
    const kidId = Number.parseInt(refMatch[1], 10);
    if (Number.isFinite(kidId)) ids.push(kidId);
  }
  return ids;
}

function collectPagesFromCatalogTree(
  rootRef: string,
  objDictById: ReadonlyMap<number, string>,
  scalarById: ReadonlyMap<number, string>
): number[] {
  const rootId = Number.parseInt(rootRef.match(/^(\d+)/)?.[1] ?? "", 10);
  const catalogDict = Number.isFinite(rootId) ? objDictById.get(rootId) : undefined;
  const pagesRefHit = catalogDict?.match(/\/Pages\s+(\d+)\s+\d+\s+R\b/);
  if (!pagesRefHit) return [];
  const orderedIds: number[] = [];
  const visited = new Set<number>();
  const walkNode = (nodeId: number): void => {
    if (visited.has(nodeId) || visited.size > 4096) return;
    visited.add(nodeId);
    const dict = objDictById.get(nodeId);
    if (!dict) return;
    if (/\/Type\s*\/Page\b(?!s)/.test(dict)) {
      orderedIds.push(nodeId);
      return;
    }
    for (const kidId of readKidsRefIdsFromPagesDict(dict, scalarById)) {
      walkNode(kidId);
    }
  };
  walkNode(Number.parseInt(pagesRefHit[1], 10));
  return orderedIds;
}

const BOX_SCALAR_MAP_BY_DICT = new WeakMap<ReadonlyMap<number, string>, ReadonlyMap<number, string>>();

export interface ActivePdfObjectGraph {
  tailInfo: ExtendedPdfTailInfo | null;
  prims: ScannedPdfPrimitives;
  objDictById: Map<number, string>;
  scalarById: Map<number, string>;
  activeStreamObjById: Map<number, RawScannedTopObj>;
}

function buildTailInfoFromActiveGraph(
  prevXrefOffset: number,
  prims: ScannedPdfPrimitives,
  xrefState: ParsedXrefChainState,
  objDictById: Map<number, string>,
  scalarById: Map<number, string>,
  fallbackPageIds: number[]
): ExtendedPdfTailInfo {
  const treePageIds = collectPagesFromCatalogTree(xrefState.rootRef, objDictById, scalarById);
  const finalPageIds = treePageIds.length > 0 ? treePageIds : fallbackPageIds;
  let maxObjId = Math.max(prims.maxFoundId, xrefState.maxSize);
  for (const idVal of objDictById.keys()) {
    if (idVal >= maxObjId) maxObjId = idVal + 1;
  }
  const pageObjects = finalPageIds
    .filter((pid) => objDictById.has(pid))
    .map((pid) => ({ objId: pid, dictInner: objDictById.get(pid)! }));
  return {
    prevXrefOffset,
    isXrefStream: xrefState.isTopXrefStream,
    rootRef: xrefState.rootRef,
    infoRef: xrefState.infoRef,
    idArrayRaw: xrefState.idArrayRaw,
    maxObjId,
    pageObjects,
    objDictById
  };
}

export function inspectPdfObjectGraph(originalBytes: Uint8Array): ActivePdfObjectGraph {
  const latinRaw = new TextDecoder("latin1").decode(originalBytes);
  const prims = scanTopLevelPdfPrimitives(latinRaw);
  const startXrefMatches = Array.from(latinRaw.matchAll(/startxref\s+(\d+)\s*%%EOF/g));
  const lastXrefMatch = startXrefMatches[startXrefMatches.length - 1];
  const prevXrefOffset = lastXrefMatch ? Number.parseInt(lastXrefMatch[1], 10) : -1;
  const hasValidXref =
    originalBytes.byteLength >= 16 &&
    originalBytes[0] === 0x25 &&
    originalBytes[1] === 0x50 &&
    Number.isFinite(prevXrefOffset) &&
    prevXrefOffset > 0 &&
    prevXrefOffset < originalBytes.byteLength;
  const xrefState: ParsedXrefChainState = hasValidXref
    ? parseFullXrefChain(prevXrefOffset, originalBytes, latinRaw, prims)
    : { entries: new Map<number, XrefResolvedRecord>(), isTopXrefStream: false, rootRef: "", maxSize: prims.maxFoundId };
  if (!xrefState.rootRef) {
    const rootMatches = Array.from(latinRaw.matchAll(/\/Root\s+(\d+\s+\d+\s+R)/g));
    xrefState.rootRef = rootMatches[rootMatches.length - 1]?.[1]?.replace(/\s+/g, " ") ?? "";
  }
  const { objDictById, scalarById, fallbackPageIds } = collectActiveObjectsWithXref(originalBytes, prims, xrefState.entries);
  BOX_SCALAR_MAP_BY_DICT.set(objDictById, scalarById);
  const activeStreamObjById = new Map<number, RawScannedTopObj>();
  for (const [objId, latestRec] of prims.latestObjById.entries()) {
    const xr = xrefState.entries.get(objId);
    if (xr && (xr.status === "free" || xr.status === "compressed")) continue;
    const chosen = xr?.status === "inuse" ? (prims.objectsAtOffset.get(xr.field2) ?? latestRec) : latestRec;
    if (chosen.streamStart >= 0) activeStreamObjById.set(objId, chosen);
  }
  const tailInfo = hasValidXref && xrefState.rootRef
    ? buildTailInfoFromActiveGraph(prevXrefOffset, prims, xrefState, objDictById, scalarById, fallbackPageIds)
    : null;
  return { tailInfo, prims, objDictById, scalarById, activeStreamObjById };
}

export function getScalarMapForPdfDictMap(objDictById: ReadonlyMap<number, string>): ReadonlyMap<number, string> | undefined {
  return BOX_SCALAR_MAP_BY_DICT.get(objDictById);
}

export function inspectPdfForIncrementalSave(originalBytes: Uint8Array): ExtendedPdfTailInfo | null {
  return inspectPdfObjectGraph(originalBytes).tailInfo;
}

const PDF_BOX_NUM_PATTERN = "[+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)";
const PDF_RECT_ARRAY_RE = new RegExp(
  `\\[\\s*(${PDF_BOX_NUM_PATTERN})\\s+(${PDF_BOX_NUM_PATTERN})\\s+(${PDF_BOX_NUM_PATTERN})\\s+(${PDF_BOX_NUM_PATTERN})\\s*\\]`
);

function parseRectTupleFromBracketText(bracketSource: string): PdfBoxTuple | null {
  const hit = bracketSource.match(PDF_RECT_ARRAY_RE);
  if (!hit) return null;
  const llx = Number.parseFloat(hit[1]);
  const lly = Number.parseFloat(hit[2]);
  const urx = Number.parseFloat(hit[3]);
  const ury = Number.parseFloat(hit[4]);
  if (![llx, lly, urx, ury].every(Number.isFinite) || urx <= llx || ury <= lly) return null;
  return [llx, lly, urx, ury];
}

function parsePdfRectBoxArray(
  dictStr: string,
  boxKey: "/CropBox" | "/MediaBox",
  scalarById?: ReadonlyMap<number, string>
): PdfBoxTuple | null {
  const inlineHit = dictStr.match(new RegExp(`${boxKey}\\s*(\\[[^\\]]*\\])`));
  if (inlineHit) return parseRectTupleFromBracketText(inlineHit[1]);
  const refHit = dictStr.match(new RegExp(`${boxKey}\\s+(\\d+)\\s+\\d+\\s+R\\b`));
  if (refHit && scalarById) {
    const targetRaw = scalarById.get(Number.parseInt(refHit[1], 10)) ?? "";
    return parseRectTupleFromBracketText(targetRaw);
  }
  return null;
}

export function resolveEffectiveOrigPageBox(
  pageDictInner: string,
  objDictById: ReadonlyMap<number, string>
): PdfBoxTuple {
  const scalarById = BOX_SCALAR_MAP_BY_DICT.get(objDictById);
  const ownBox = parsePdfRectBoxArray(pageDictInner, "/CropBox", scalarById) ?? parsePdfRectBoxArray(pageDictInner, "/MediaBox", scalarById);
  if (ownBox) return ownBox;
  const visited = new Set<number>();
  let curDict = pageDictInner;
  for (let depth = 0; depth < 16; depth += 1) {
    const parentHit = curDict.match(/\/Parent\s+(\d+)\s+\d+\s+R/);
    if (!parentHit) break;
    const parentId = Number.parseInt(parentHit[1], 10);
    if (!Number.isFinite(parentId) || visited.has(parentId)) break;
    visited.add(parentId);
    const nextDict = objDictById.get(parentId);
    if (!nextDict) break;
    const inherited = parsePdfRectBoxArray(nextDict, "/CropBox", scalarById) ?? parsePdfRectBoxArray(nextDict, "/MediaBox", scalarById);
    if (inherited) return inherited;
    curDict = nextDict;
  }
  return [0, 0, PDF_A4_WIDTH_PT, PDF_A4_HEIGHT_PT];
}

export function resolveEffectiveOrigPageRotateDeg(
  pageDictInner: string,
  objDictById: ReadonlyMap<number, string>
): number {
  const ownRotMatch = pageDictInner.match(/\/Rotate\s+(-?\d+)/);
  if (ownRotMatch) return Number.parseInt(ownRotMatch[1], 10) || 0;
  const visited = new Set<number>();
  let curDict = pageDictInner;
  for (let depth = 0; depth < 16; depth += 1) {
    const parentHit = curDict.match(/\/Parent\s+(\d+)\s+\d+\s+R/);
    if (!parentHit) break;
    const parentId = Number.parseInt(parentHit[1], 10);
    if (!Number.isFinite(parentId) || visited.has(parentId)) break;
    visited.add(parentId);
    const parentDict = objDictById.get(parentId);
    if (!parentDict) break;
    const parentRot = parentDict.match(/\/Rotate\s+(-?\d+)/);
    if (parentRot) return Number.parseInt(parentRot[1], 10) || 0;
    curDict = parentDict;
  }
  return 0;
}

export function collectCustomAlphaGsEntries(
  pages: readonly PdfPageModel[]
): Map<number, { gsName: string; alphaVal: number }> {
  const catalog = new Map<number, { gsName: string; alphaVal: number }>();
  for (const pg of pages) {
    for (const rawSt of pg.strokes) {
      const rich = rawSt as PdfRichStrokeRecord;
      if (typeof rich.opacity === "number" && rich.opacity > 0 && rich.opacity < 0.999) {
        const pct = Math.max(1, Math.min(99, Math.round(rich.opacity * 100)));
        if (!catalog.has(pct)) {
          catalog.set(pct, { gsName: `/WoGSa${pct}`, alphaVal: Number((pct / 100).toFixed(2)) });
        }
      }
    }
  }
  return catalog;
}

export function resolvePdfVisualPageSizePt(box: PdfBoxTuple, combinedRotDeg: number): PdfVisualSizePt {
  const [llx, lly, urx, ury] = box;
  const boxW = Math.max(1, urx - llx);
  const boxH = Math.max(1, ury - lly);
  const normRot = (((combinedRotDeg % 360) + 360) % 360);
  if (normRot === 90 || normRot === 270) {
    return { widthPt: boxH, heightPt: boxW };
  }
  return { widthPt: boxW, heightPt: boxH };
}

function fmtMatrixNum(val: number): string {
  const rounded = Number(val.toFixed(5));
  return Object.is(rounded, -0) ? "0" : String(rounded);
}

export function buildVisualA4ToPageUserSpaceMatrixOp(
  box: PdfBoxTuple,
  combinedRotDeg: number,
  visualSizePt?: PdfVisualSizePt
): string {
  const [llx, lly, urx, ury] = box;
  const boxW = Math.max(1, urx - llx);
  const boxH = Math.max(1, ury - lly);
  const refW = Math.max(1, visualSizePt?.widthPt ?? PDF_A4_WIDTH_PT);
  const refH = Math.max(1, visualSizePt?.heightPt ?? PDF_A4_HEIGHT_PT);
  const normRot = (((combinedRotDeg % 360) + 360) % 360);
  if (normRot === 90) {
    return `0 ${fmtMatrixNum(boxH / refW)} ${fmtMatrixNum(-boxW / refH)} 0 ${fmtMatrixNum(urx)} ${fmtMatrixNum(lly)} cm`;
  }
  if (normRot === 180) {
    return `${fmtMatrixNum(-boxW / refW)} 0 0 ${fmtMatrixNum(-boxH / refH)} ${fmtMatrixNum(urx)} ${fmtMatrixNum(ury)} cm`;
  }
  if (normRot === 270) {
    return `0 ${fmtMatrixNum(-boxH / refW)} ${fmtMatrixNum(boxW / refH)} 0 ${fmtMatrixNum(llx)} ${fmtMatrixNum(ury)} cm`;
  }
  const sx = boxW / refW;
  const sy = boxH / refH;
  if (llx === 0 && lly === 0 && Math.abs(sx - 1) < 0.0001 && Math.abs(sy - 1) < 0.0001) return "";
  return `${fmtMatrixNum(sx)} 0 0 ${fmtMatrixNum(sy)} ${fmtMatrixNum(llx)} ${fmtMatrixNum(lly)} cm`;
}

export function buildBinaryXrefStreamSuffixBytes(
  entries: ReadonlyArray<{ objId: number; offset: number }>,
  xrefObjId: number,
  xrefOffset: number,
  rootRef: string,
  prevXrefOffset: number,
  encoder: TextEncoder,
  extraMeta?: { infoRef?: string; idArrayRaw?: string }
): Uint8Array {
  const allEntries = [...entries, { objId: xrefObjId, offset: xrefOffset }].sort((left, right) => left.objId - right.objId);
  const indexTokens: number[] = [];
  const rowChunks: number[] = [];
  let idx = 0;
  while (idx < allEntries.length) {
    let runEnd = idx + 1;
    while (runEnd < allEntries.length && allEntries[runEnd].objId === allEntries[runEnd - 1].objId + 1) runEnd += 1;
    indexTokens.push(allEntries[idx].objId, runEnd - idx);
    for (let k = idx; k < runEnd; k += 1) {
      const off = allEntries[k].offset >>> 0;
      rowChunks.push(1, (off >>> 24) & 0xff, (off >>> 16) & 0xff, (off >>> 8) & 0xff, off & 0xff, 0);
    }
    idx = runEnd;
  }
  const streamBytes = Uint8Array.from(rowChunks);
  const nextSize = xrefObjId + 1;
  const infoPart = extraMeta?.infoRef ? ` /Info ${extraMeta.infoRef}` : "";
  const idPart = extraMeta?.idArrayRaw ? ` /ID ${extraMeta.idArrayRaw}` : "";
  const headStr = `${xrefObjId} 0 obj << /Type /XRef /Size ${nextSize} /Root ${rootRef}${infoPart}${idPart} /Prev ${prevXrefOffset} /Index [${indexTokens.join(" ")}] /W [1 4 1] /Length ${streamBytes.byteLength} >>\nstream\n`;
  const footStr = `\nendstream\nendobj\nstartxref\n${xrefOffset}\n%%EOF\n`;
  const headBytes = encoder.encode(headStr);
  const footBytes = encoder.encode(footStr);
  const out = new Uint8Array(headBytes.byteLength + streamBytes.byteLength + footBytes.byteLength);
  out.set(headBytes, 0);
  out.set(streamBytes, headBytes.byteLength);
  out.set(footBytes, headBytes.byteLength + streamBytes.byteLength);
  return out;
}

function parseHexToRgbExpr(hexStr: string | undefined, fallbackRgb: string): string {
  if (!hexStr) return fallbackRgb;
  const clean = hexStr.trim().replace(/^#/, "");
  if (!/^[0-9A-Fa-f]{6}/.test(clean)) return fallbackRgb;
  const rVal = (Number.parseInt(clean.slice(0, 2), 16) / 255).toFixed(2);
  const gVal = (Number.parseInt(clean.slice(2, 4), 16) / 255).toFixed(2);
  const bVal = (Number.parseInt(clean.slice(4, 6), 16) / 255).toFixed(2);
  return `${rVal} ${gVal} ${bVal}`;
}

function formatLineDashPdfOp(dashKind?: PdfLineDashKind): string {
  if (dashKind === "dashed") return "[6 4] 0 d ";
  if (dashKind === "dotted") return "[1.5 3] 0 d ";
  return "";
}

function buildArrowEndDecorationPdfOp(
  arrowKind: PdfArrowEndKind | undefined,
  prevX: number,
  prevY: number,
  tipX: number,
  tipY: number,
  strokeRgb: string,
  lineWidthPt: number
): string {
  if (!arrowKind || arrowKind === "none") return "";
  const dx = tipX - prevX;
  const dy = tipY - prevY;
  const dist = Math.hypot(dx, dy) || 1;
  const ux = dx / dist;
  const uy = dy / dist;
  const size = Math.max(5, lineWidthPt * 3.2);
  if (arrowKind === "arrow") {
    const baseX = tipX - ux * size;
    const baseY = tipY - uy * size;
    const wing = size * 0.48;
    const lx = Number((baseX - uy * wing).toFixed(2));
    const ly = Number((baseY + ux * wing).toFixed(2));
    const rx = Number((baseX + uy * wing).toFixed(2));
    const ry = Number((baseY - ux * wing).toFixed(2));
    return ` ${strokeRgb} rg ${tipX} ${tipY} m ${lx} ${ly} l ${rx} ${ry} l h f`;
  }
  const rad = Math.max(3, lineWidthPt * 1.8);
  if (arrowKind === "diamond") {
    return ` ${strokeRgb} rg ${Number((tipX + rad).toFixed(2))} ${tipY} m ${tipX} ${Number((tipY + rad).toFixed(2))} l ${Number((tipX - rad).toFixed(2))} ${tipY} l ${tipX} ${Number((tipY - rad).toFixed(2))} l h f`;
  }
  const kap = Number((rad * 0.5523).toFixed(2));
  const xMin = Number((tipX - rad).toFixed(2));
  const xMax = Number((tipX + rad).toFixed(2));
  const yMin = Number((tipY - rad).toFixed(2));
  const yMax = Number((tipY + rad).toFixed(2));
  return ` ${strokeRgb} rg ${xMax} ${tipY} m ${xMax} ${Number((tipY + kap).toFixed(2))} ${Number((tipX + kap).toFixed(2))} ${yMax} ${tipX} ${yMax} c ${Number((tipX - kap).toFixed(2))} ${yMax} ${xMin} ${Number((tipY + kap).toFixed(2))} ${xMin} ${tipY} c ${xMin} ${Number((tipY - kap).toFixed(2))} ${Number((tipX - kap).toFixed(2))} ${yMin} ${tipX} ${yMin} c ${Number((tipX + kap).toFixed(2))} ${yMin} ${xMax} ${Number((tipY - kap).toFixed(2))} ${xMax} ${tipY} c f`;
}

function serializeGraffitiStrokeWithArrowOp(
  rich: PdfRichStrokeRecord,
  gsPrefix: string,
  dashOp: string,
  strokeRgb: string,
  effW: number,
  scaleX: number,
  scaleY: number,
  visHeightPt: number
): string {
  const ptsPt = rich.points.map((pt) => ({
    px: Number((pt.x * scaleX).toFixed(2)),
    py: Number((visHeightPt - pt.y * scaleY).toFixed(2))
  }));
  const segs = ptsPt.map((pt, idx) => `${pt.px} ${pt.py} ${idx === 0 ? "m" : "l"}`).join(" ");
  const prevPt = ptsPt.length >= 2 ? ptsPt[ptsPt.length - 2] : ptsPt[0];
  const lastPt = ptsPt[ptsPt.length - 1];
  const arrowOp = buildArrowEndDecorationPdfOp(rich.arrowEndStyle, prevPt.px, prevPt.py, lastPt.px, lastPt.py, strokeRgb, effW);
  return `q ${gsPrefix}${dashOp}${strokeRgb} RG ${effW} w ${segs} S${arrowOp} Q`;
}

function serializeRectShapeStrokeOp(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  gsPrefix: string,
  dashOp: string,
  strokeHex: string | undefined,
  fillColorHex: string | undefined,
  widthPt: number
): string {
  const rx = Math.min(x0, x1);
  const ry = Math.min(y0, y1);
  const rw = Math.max(2, Number(Math.abs(x1 - x0).toFixed(2)));
  const rh = Math.max(2, Number(Math.abs(y1 - y0).toFixed(2)));
  const bdRgb = parseHexToRgbExpr(strokeHex, "0.94 0.27 0.27");
  const fillHex = fillColorHex?.trim();
  if (fillHex && fillHex !== "transparent") {
    const flRgb = parseHexToRgbExpr(fillHex, "1 1 1");
    return `q ${gsPrefix}${dashOp}${bdRgb} RG ${flRgb} rg ${widthPt} w ${rx} ${ry} ${rw} ${rh} re B Q`;
  }
  return `q ${gsPrefix}${dashOp}${bdRgb} RG ${widthPt} w ${rx} ${ry} ${rw} ${rh} re S Q`;
}

export function serializeRichMarkupOrShapeStrokeOp(
  rawStroke: PdfStrokeRecord,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  resNames: PdfStreamResourceNames,
  registerCustomAlphaGs?: (alpha: number) => string,
  visualSizePt?: PdfVisualSizePt
): string | null {
  const rich = rawStroke as PdfRichStrokeRecord;
  const visW = visualSizePt?.widthPt ?? PDF_A4_WIDTH_PT;
  const visH = visualSizePt?.heightPt ?? PDF_A4_HEIGHT_PT;
  const denomW = rawStroke.basisSideways ? PDF_CANVAS_HEIGHT_PX : PDF_CANVAS_WIDTH_PX;
  const denomH = rawStroke.basisSideways ? PDF_CANVAS_WIDTH_PX : PDF_CANVAS_HEIGHT_PX;
  const scaleX = visW / denomW;
  const scaleY = visH / denomH;
  const customAlpha = typeof rich.opacity === "number" && rich.opacity > 0 && rich.opacity < 0.999 ? rich.opacity : undefined;
  const gsPrefix = customAlpha !== undefined && registerCustomAlphaGs ? `${registerCustomAlphaGs(customAlpha)} gs ` : "";
  const dashOp = formatLineDashPdfOp(rich.borderStyle);
  const strokeHex = rich.borderColorHex ?? rich.colorHex;
  const uniformScale = Math.min(scaleX, scaleY);
  const widthPt = rich.lineWidth ? Math.max(0.5, Number((rich.lineWidth * uniformScale).toFixed(2))) : undefined;
  if (rich.tool === "highlight") {
    const hlRgb = parseHexToRgbExpr(rich.colorHex, "0.99 0.88 0.28");
    const alphaSetup = gsPrefix || `${resNames.gs1} gs `;
    return `q\n${alphaSetup}${hlRgb} RG ${widthPt ?? 10} w\n${x0} ${y0} m ${x1} ${y0} l S\nQ`;
  }
  if (rich.tool === "underline" || rich.tool === "strikeout") {
    const defRgb = rich.tool === "underline" ? "0.09 0.64 0.29" : "0.86 0.15 0.15";
    const lineRgb = parseHexToRgbExpr(strokeHex, defRgb);
    return `q\n${gsPrefix}${dashOp}${lineRgb} RG ${widthPt ?? 1.5} w\n${x0} ${y0} m ${x1} ${y0} l S\nQ`;
  }
  if (rich.tool === "graffiti") {
    const gfRgb = parseHexToRgbExpr(strokeHex, "0.15 0.39 0.92");
    return serializeGraffitiStrokeWithArrowOp(rich, gsPrefix, dashOp, gfRgb, widthPt ?? 2, scaleX, scaleY, visH);
  }
  if (rich.tool === "rect") {
    return serializeRectShapeStrokeOp(x0, y0, x1, y1, gsPrefix, dashOp, strokeHex, rich.fillColorHex, widthPt ?? 1.5);
  }
  return null;
}
