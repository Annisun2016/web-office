import { t } from "../i18n";

export interface ZipFileEntryInput {
  fileName: string;
  content: Uint8Array;
}

interface ZipCentralEntryMeta {
  fileName: string;
  gpFlag: number;
  compressionMethod: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

interface ZipLocalEntrySpan {
  meta: ZipCentralEntryMeta;
  spanStart: number;
  dataStart: number;
  spanEnd: number;
}

interface ZipUncompressBudget {
  totalUncompressedBytes: number;
}

export const MAX_ZIP_ENTRY_COUNT = 4096;
export const MAX_SINGLE_ENTRY_UNCOMPRESSED_BYTES = 64 * 1024 * 1024;
export const MAX_TOTAL_ARCHIVE_UNCOMPRESSED_BYTES = 160 * 1024 * 1024;
export const MAX_COMPRESSION_INFLATION_RATIO = 200;
const INFLATION_RATIO_EXEMPT_BYTES = 64 * 1024;

const ZIP_LOCAL_HEADER_SIG = 0x04034b50;
const ZIP_CENTRAL_HEADER_SIG = 0x02014b50;
const ZIP_EOCD_SIG = 0x06054b50;
const ZIP64_EOCD_RECORD_SIG = 0x06064b50;
const ZIP64_EOCD_LOCATOR_SIG = 0x07064b50;
const ZIP64_EXTRA_HEADER_ID = 0x0001;
const ZIP_VERSION_NEEDED = 20;
const ZIP_ENCRYPTED_FLAG = 0x0001;
const ZIP_UTF8_FLAG = 0x0800;
const ZIP_METHOD_STORE = 0;
const ZIP_METHOD_DEFLATE = 8;
const LOCAL_HEADER_FIXED_LEN = 30;
const CENTRAL_HEADER_FIXED_LEN = 46;
const EOCD_FIXED_LEN = 22;
const ZIP64_LOCATOR_FIXED_LEN = 20;
const ZIP64_EOCD_MIN_LEN = 56;
const UINT16_MAX_SENTINEL = 0xffff;
const UINT32_MAX_SENTINEL = 0xffffffff;
const TWO_POW_32 = 4294967296;
const MAX_SAFE_HIGH_U32 = 0x1fffff;
const MAX_EOCD_COMMENT_SEARCH = 65557;
const CRC32_POLYNOMIAL = 0xedb88320;
const BYTE_LEN_256 = 256;
const BITS_PER_BYTE = 8;
const DOS_VALID_TIME = 0x4000;
const DOS_VALID_DATE = 0x5c21;
const STREAM_INFLATE_CHUNK_BYTES = 16 * 1024;

const CRC32_LOOKUP_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(BYTE_LEN_256);
  for (let i = 0; i < BYTE_LEN_256; i += 1) {
    let crc = i;
    for (let j = 0; j < BITS_PER_BYTE; j += 1) {
      crc = (crc & 1) !== 0 ? (crc >>> 1) ^ CRC32_POLYNOMIAL : crc >>> 1;
    }
    table[i] = crc >>> 0;
  }
  return table;
})();

export function computeCrc32Checksum(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    const lookupIdx = (crc ^ bytes[i]) & 0xff;
    crc = (crc >>> BITS_PER_BYTE) ^ CRC32_LOOKUP_TABLE[lookupIdx];
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function normalizeZipEntryPath(rawFileName: string): string {
  const slashNormalized = rawFileName.replace(/\\/g, "/").replace(/^\/+/, "");
  const isDir = slashNormalized.endsWith("/");
  const cleanSegments: string[] = [];
  for (const seg of slashNormalized.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      if (cleanSegments.length === 0) {
        throw new Error(`ZIP 安全拦截：检测到非法路径穿越条目 "${rawFileName}"`);
      }
      cleanSegments.pop();
      continue;
    }
    cleanSegments.push(seg);
  }
  const joined = cleanSegments.join("/");
  return isDir && joined ? `${joined}/` : joined;
}

function deduplicateZipInputEntries(entries: readonly ZipFileEntryInput[]): ZipFileEntryInput[] {
  const latestByPath = new Map<string, Uint8Array>();
  for (const entry of entries) {
    const normPath = normalizeZipEntryPath(entry.fileName);
    if (!normPath) continue;
    latestByPath.set(normPath, entry.content);
  }
  const deduplicated: ZipFileEntryInput[] = [];
  for (const [fileName, content] of latestByPath.entries()) {
    deduplicated.push({ fileName, content });
  }
  return deduplicated;
}

function buildLocalHeaderChunk(nameBytes: Uint8Array, dataLen: number, crc32: number): Uint8Array {
  const buf = new Uint8Array(LOCAL_HEADER_FIXED_LEN + nameBytes.length);
  const view = new DataView(buf.buffer);
  view.setUint32(0, ZIP_LOCAL_HEADER_SIG, true);
  view.setUint16(4, ZIP_VERSION_NEEDED, true);
  view.setUint16(6, ZIP_UTF8_FLAG, true);
  view.setUint16(8, ZIP_METHOD_STORE, true);
  view.setUint16(10, DOS_VALID_TIME, true);
  view.setUint16(12, DOS_VALID_DATE, true);
  view.setUint32(14, crc32, true);
  view.setUint32(18, dataLen, true);
  view.setUint32(22, dataLen, true);
  view.setUint16(26, nameBytes.length, true);
  view.setUint16(28, 0, true);
  buf.set(nameBytes, LOCAL_HEADER_FIXED_LEN);
  return buf;
}

function buildCentralHeaderChunk(
  nameBytes: Uint8Array,
  dataLen: number,
  crc32: number,
  localOffset: number
): Uint8Array {
  const buf = new Uint8Array(CENTRAL_HEADER_FIXED_LEN + nameBytes.length);
  const view = new DataView(buf.buffer);
  view.setUint32(0, ZIP_CENTRAL_HEADER_SIG, true);
  view.setUint16(4, ZIP_VERSION_NEEDED, true);
  view.setUint16(6, ZIP_VERSION_NEEDED, true);
  view.setUint16(8, ZIP_UTF8_FLAG, true);
  view.setUint16(10, ZIP_METHOD_STORE, true);
  view.setUint16(12, DOS_VALID_TIME, true);
  view.setUint16(14, DOS_VALID_DATE, true);
  view.setUint32(16, crc32, true);
  view.setUint32(20, dataLen, true);
  view.setUint32(24, dataLen, true);
  view.setUint16(28, nameBytes.length, true);
  view.setUint16(30, 0, true);
  view.setUint16(32, 0, true);
  view.setUint16(34, 0, true);
  view.setUint16(36, 0, true);
  view.setUint32(38, 0, true);
  view.setUint32(42, localOffset, true);
  buf.set(nameBytes, CENTRAL_HEADER_FIXED_LEN);
  return buf;
}

function concatUint8Chunks(chunks: Uint8Array[], totalByteLength: number): Uint8Array {
  const merged = new Uint8Array(totalByteLength);
  let cursor = 0;
  for (const chunk of chunks) {
    merged.set(chunk, cursor);
    cursor += chunk.length;
  }
  return merged;
}

export function encodeZipStoreArchive(entries: ZipFileEntryInput[]): Uint8Array {
  const uniqueEntries = deduplicateZipInputEntries(entries);
  const encoder = new TextEncoder();
  const localChunks: Uint8Array[] = [];
  const centralChunks: Uint8Array[] = [];
  let localOffset = 0;
  let centralSize = 0;

  for (const entry of uniqueEntries) {
    const nameBytes = encoder.encode(entry.fileName);
    const crc32 = computeCrc32Checksum(entry.content);
    const localHeader = buildLocalHeaderChunk(nameBytes, entry.content.length, crc32);
    const centralHeader = buildCentralHeaderChunk(nameBytes, entry.content.length, crc32, localOffset);
    localChunks.push(localHeader, entry.content);
    centralChunks.push(centralHeader);
    localOffset += localHeader.length + entry.content.length;
    centralSize += centralHeader.length;
  }

  const eocd = new Uint8Array(EOCD_FIXED_LEN);
  const eocdView = new DataView(eocd.buffer);
  eocdView.setUint32(0, ZIP_EOCD_SIG, true);
  eocdView.setUint16(8, uniqueEntries.length, true);
  eocdView.setUint16(10, uniqueEntries.length, true);
  eocdView.setUint32(12, centralSize, true);
  eocdView.setUint32(16, localOffset, true);

  return concatUint8Chunks(
    [...localChunks, ...centralChunks, eocd],
    localOffset + centralSize + EOCD_FIXED_LEN
  );
}

interface ZipResolvedDirectoryBounds {
  totalEntries: number;
  centralDirSize: number;
  centralDirOffset: number;
  centralDirLimitPos: number;
}

function readUint64LeSafe(view: DataView, bytePos: number): number {
  const lowWord = view.getUint32(bytePos, true);
  const highWord = view.getUint32(bytePos + 4, true);
  if (highWord > MAX_SAFE_HIGH_U32) return Number.MAX_SAFE_INTEGER;
  return highWord * TWO_POW_32 + lowWord;
}

function tryReadZip64DirectoryBounds(view: DataView, eocdCandidate: number): ZipResolvedDirectoryBounds | null {
  if (eocdCandidate < ZIP64_LOCATOR_FIXED_LEN + ZIP64_EOCD_MIN_LEN) return null;
  const minLocSearch = Math.max(0, eocdCandidate - 64);
  let locatorPos = -1;
  for (let pos = eocdCandidate - ZIP64_LOCATOR_FIXED_LEN; pos >= minLocSearch; pos -= 1) {
    if (view.getUint32(pos, true) === ZIP64_EOCD_LOCATOR_SIG) {
      locatorPos = pos;
      break;
    }
  }
  if (locatorPos < 0) return null;
  const zip64EocdOffset = readUint64LeSafe(view, locatorPos + 8);
  if (zip64EocdOffset < 0 || zip64EocdOffset + ZIP64_EOCD_MIN_LEN > locatorPos) return null;
  if (view.getUint32(zip64EocdOffset, true) !== ZIP64_EOCD_RECORD_SIG) return null;
  return {
    totalEntries: readUint64LeSafe(view, zip64EocdOffset + 32),
    centralDirSize: readUint64LeSafe(view, zip64EocdOffset + 40),
    centralDirOffset: readUint64LeSafe(view, zip64EocdOffset + 48),
    centralDirLimitPos: zip64EocdOffset
  };
}

function resolveZipDirectoryBoundsAtEocd(view: DataView, eocdCandidate: number): ZipResolvedDirectoryBounds | null {
  const rawTotalEntries = view.getUint16(eocdCandidate + 10, true);
  const rawCdSize = view.getUint32(eocdCandidate + 12, true);
  const rawCdOffset = view.getUint32(eocdCandidate + 16, true);
  const zip64Bounds = tryReadZip64DirectoryBounds(view, eocdCandidate);
  if (zip64Bounds) return zip64Bounds;
  if (
    rawTotalEntries === UINT16_MAX_SENTINEL ||
    rawCdSize === UINT32_MAX_SENTINEL ||
    rawCdOffset === UINT32_MAX_SENTINEL
  ) {
    return null;
  }
  return {
    totalEntries: rawTotalEntries,
    centralDirSize: rawCdSize,
    centralDirOffset: rawCdOffset,
    centralDirLimitPos: eocdCandidate
  };
}

function hasValidCentralDirSignatureAt(view: DataView, eocdCandidate: number): boolean {
  const bounds = resolveZipDirectoryBoundsAtEocd(view, eocdCandidate);
  if (!bounds) return false;
  const { totalEntries, centralDirSize, centralDirOffset, centralDirLimitPos } = bounds;
  if (centralDirOffset > centralDirLimitPos || centralDirOffset + centralDirSize > centralDirLimitPos) return false;
  if (totalEntries === 0) return centralDirSize === 0;
  return centralDirOffset + 4 <= centralDirLimitPos && view.getUint32(centralDirOffset, true) === ZIP_CENTRAL_HEADER_SIG;
}

function locateEndOfCentralDirectory(zipBytes: Uint8Array): number {
  if (zipBytes.length < EOCD_FIXED_LEN) {
    throw new Error(t("writer.codec.zipMissingEocd", { length: zipBytes.length }));
  }
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  const minPos = Math.max(0, zipBytes.length - MAX_EOCD_COMMENT_SEARCH);
  let fallbackCentralValidPos = -1;
  let fallbackRawSigPos = -1;
  for (let i = zipBytes.length - EOCD_FIXED_LEN; i >= minPos; i -= 1) {
    if (view.getUint32(i, true) !== ZIP_EOCD_SIG) continue;
    if (fallbackRawSigPos < 0) fallbackRawSigPos = i;
    const commentLen = view.getUint16(i + 20, true);
    const isCentralValid = hasValidCentralDirSignatureAt(view, i);
    if (i + EOCD_FIXED_LEN + commentLen === zipBytes.length && isCentralValid) {
      return i;
    }
    if (isCentralValid && fallbackCentralValidPos < 0) {
      fallbackCentralValidPos = i;
    }
  }
  if (fallbackCentralValidPos >= 0) return fallbackCentralValidPos;
  if (fallbackRawSigPos >= 0) return fallbackRawSigPos;
  throw new Error(t("writer.codec.zipMissingEocd", { length: zipBytes.length }));
}

function decodeZipEntryFileName(
  nameSlice: Uint8Array,
  gpFlag: number,
  utf8Decoder: TextDecoder
): string {
  let rawDecoded: string;
  if ((gpFlag & ZIP_UTF8_FLAG) !== 0) {
    rawDecoded = utf8Decoder.decode(nameSlice);
  } else {
    try {
      const strictUtf8 = new TextDecoder("utf-8", { fatal: true });
      rawDecoded = strictUtf8.decode(nameSlice);
    } catch (utf8Err: unknown) {
      if (utf8Err instanceof Error && utf8Err.message.length < 0) return "";
      rawDecoded = new TextDecoder("gb18030").decode(nameSlice);
    }
  }
  return normalizeZipEntryPath(rawDecoded);
}

function assertEntryNotEncrypted(entryName: string, gpFlag: number): void {
  if ((gpFlag & ZIP_ENCRYPTED_FLAG) !== 0) {
    throw new Error(
      `ZIP 安全拦截：压缩包条目 "${entryName || "<encrypted>"}" 受密码加密保护 (gpFlag=0x${gpFlag.toString(16)})，不支持直接解压`
    );
  }
}

function assertEntryInflationRatioSafe(
  entryName: string,
  compressedBytes: number,
  uncompressedBytes: number
): void {
  if (uncompressedBytes <= INFLATION_RATIO_EXEMPT_BYTES) return;
  const effectiveCompressed = Math.max(1, compressedBytes);
  const ratio = uncompressedBytes / effectiveCompressed;
  if (ratio > MAX_COMPRESSION_INFLATION_RATIO) {
    throw new Error(
      `ZIP 安全拦截：条目 "${entryName}" 压缩膨胀比 (${Math.round(ratio)}:1) 超过安全上限 (${MAX_COMPRESSION_INFLATION_RATIO}:1)`
    );
  }
}

function assertDeclaredEntrySizesSafe(
  entryName: string,
  compressedSize: number,
  uncompressedSize: number,
  declaredTotalBytes: number
): void {
  if (uncompressedSize > MAX_SINGLE_ENTRY_UNCOMPRESSED_BYTES) {
    throw new Error(
      `ZIP 安全拦截：条目 "${entryName}" 声明未压缩大小 (${uncompressedSize} 字节) 超过单文件上限 (${MAX_SINGLE_ENTRY_UNCOMPRESSED_BYTES} 字节)`
    );
  }
  if (declaredTotalBytes > MAX_TOTAL_ARCHIVE_UNCOMPRESSED_BYTES) {
    throw new Error(
      `ZIP 安全拦截：压缩包声明累计未压缩大小 (${declaredTotalBytes} 字节) 超过整包安全上限 (${MAX_TOTAL_ARCHIVE_UNCOMPRESSED_BYTES} 字节)`
    );
  }
  assertEntryInflationRatioSafe(entryName, compressedSize, uncompressedSize);
}

function resolveZip64ExtraFieldOverrides(
  view: DataView,
  extraStart: number,
  extraLen: number,
  rawUncompressedSize: number,
  rawCompressedSize: number,
  rawLocalOffset: number,
  rawDiskStart: number
): { uncompressedSize: number; compressedSize: number; localHeaderOffset: number } {
  let uncompressedSize = rawUncompressedSize;
  let compressedSize = rawCompressedSize;
  let localHeaderOffset = rawLocalOffset;
  const needUncomp = rawUncompressedSize === UINT32_MAX_SENTINEL;
  const needComp = rawCompressedSize === UINT32_MAX_SENTINEL;
  const needOffset = rawLocalOffset === UINT32_MAX_SENTINEL;
  const needDisk = rawDiskStart === UINT16_MAX_SENTINEL;
  if (!needUncomp && !needComp && !needOffset && !needDisk) {
    return { uncompressedSize, compressedSize, localHeaderOffset };
  }
  const extraEnd = extraStart + extraLen;
  let blockCursor = extraStart;
  while (blockCursor + 4 <= extraEnd) {
    const headerId = view.getUint16(blockCursor, true);
    const dataSize = view.getUint16(blockCursor + 2, true);
    const fieldStart = blockCursor + 4;
    const fieldEnd = Math.min(extraEnd, fieldStart + dataSize);
    if (headerId === ZIP64_EXTRA_HEADER_ID) {
      let valPos = fieldStart;
      if (needUncomp && valPos + 8 <= fieldEnd) { uncompressedSize = readUint64LeSafe(view, valPos); valPos += 8; }
      if (needComp && valPos + 8 <= fieldEnd) { compressedSize = readUint64LeSafe(view, valPos); valPos += 8; }
      if (needOffset && valPos + 8 <= fieldEnd) { localHeaderOffset = readUint64LeSafe(view, valPos); valPos += 8; }
      break;
    }
    blockCursor = fieldStart + dataSize;
  }
  return { uncompressedSize, compressedSize, localHeaderOffset };
}

function readSingleCentralDirectoryEntry(
  zipBytes: Uint8Array,
  view: DataView,
  cursor: number,
  centralLimitPos: number,
  utf8Decoder: TextDecoder
): { meta: ZipCentralEntryMeta; nextCursor: number } {
  if (cursor < 0 || cursor + CENTRAL_HEADER_FIXED_LEN > centralLimitPos) {
    throw new Error(`ZIP 安全拦截：中央目录条目偏移越界 (offset=${cursor}, limit=${centralLimitPos})`);
  }
  if (view.getUint32(cursor, true) !== ZIP_CENTRAL_HEADER_SIG) {
    throw new Error(t("writer.codec.zipBadCentralSig", { offset: cursor }));
  }
  const gpFlag = view.getUint16(cursor + 8, true);
  const compressionMethod = view.getUint16(cursor + 10, true);
  const rawCompressedSize = view.getUint32(cursor + 20, true);
  const rawUncompressedSize = view.getUint32(cursor + 24, true);
  const nameLen = view.getUint16(cursor + 28, true);
  const extraLen = view.getUint16(cursor + 30, true);
  const commentLen = view.getUint16(cursor + 32, true);
  const rawDiskStart = view.getUint16(cursor + 34, true);
  const rawLocalOffset = view.getUint32(cursor + 42, true);
  const extraStart = cursor + CENTRAL_HEADER_FIXED_LEN + nameLen;
  const nextCursor = extraStart + extraLen + commentLen;
  if (nextCursor > centralLimitPos) {
    throw new Error(`ZIP 安全拦截：中央目录可变字段越界 (offset=${cursor}, end=${nextCursor})`);
  }
  const nameSlice = zipBytes.subarray(cursor + CENTRAL_HEADER_FIXED_LEN, extraStart);
  const fileName = decodeZipEntryFileName(nameSlice, gpFlag, utf8Decoder);
  assertEntryNotEncrypted(fileName, gpFlag);
  const resolved64 = resolveZip64ExtraFieldOverrides(
    view, extraStart, extraLen, rawUncompressedSize, rawCompressedSize, rawLocalOffset, rawDiskStart
  );
  return {
    meta: { fileName, gpFlag, compressionMethod, ...resolved64 },
    nextCursor
  };
}

function parseCentralDirectoryEntries(zipBytes: Uint8Array): {
  metas: ZipCentralEntryMeta[];
  centralDirOffset: number;
} {
  const eocdPos = locateEndOfCentralDirectory(zipBytes);
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  const bounds = resolveZipDirectoryBoundsAtEocd(view, eocdPos);
  if (!bounds) {
    throw new Error(`ZIP 安全拦截：缺失有效的 ZIP64 中央目录结尾记录 (eocd=${eocdPos})`);
  }
  const { totalEntries, centralDirSize, centralDirOffset, centralDirLimitPos } = bounds;
  if (totalEntries > MAX_ZIP_ENTRY_COUNT) {
    throw new Error(`ZIP 安全拦截：压缩包条目总数 (${totalEntries}) 超过安全上限 (${MAX_ZIP_ENTRY_COUNT})`);
  }
  if (centralDirOffset > centralDirLimitPos || centralDirOffset + centralDirSize > centralDirLimitPos) {
    throw new Error(`ZIP 安全拦截：中央目录区间越界 (offset=${centralDirOffset}, size=${centralDirSize})`);
  }
  const utf8Decoder = new TextDecoder("utf-8");
  const metas: ZipCentralEntryMeta[] = [];
  let cursor = centralDirOffset;
  let declaredTotalBytes = 0;

  for (let i = 0; i < totalEntries; i += 1) {
    const parsed = readSingleCentralDirectoryEntry(zipBytes, view, cursor, centralDirLimitPos, utf8Decoder);
    declaredTotalBytes += parsed.meta.uncompressedSize;
    assertDeclaredEntrySizesSafe(
      parsed.meta.fileName,
      parsed.meta.compressedSize,
      parsed.meta.uncompressedSize,
      declaredTotalBytes
    );
    metas.push(parsed.meta);
    cursor = parsed.nextCursor;
  }
  return { metas, centralDirOffset };
}

function resolveAndValidateLocalSpans(
  zipBytes: Uint8Array,
  metas: readonly ZipCentralEntryMeta[],
  centralDirOffset: number
): ZipLocalEntrySpan[] {
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  const spans: ZipLocalEntrySpan[] = [];
  for (const meta of metas) {
    const locPos = meta.localHeaderOffset;
    if (locPos < 0 || locPos + LOCAL_HEADER_FIXED_LEN > centralDirOffset) {
      throw new Error(`ZIP 安全拦截：条目 "${meta.fileName}" 本地文件头偏移越界 (offset=${locPos})`);
    }
    if (view.getUint32(locPos, true) !== ZIP_LOCAL_HEADER_SIG) {
      throw new Error(t("writer.codec.zipBadLocalSig", { name: meta.fileName, offset: locPos }));
    }
    const localGpFlag = view.getUint16(locPos + 6, true);
    assertEntryNotEncrypted(meta.fileName, localGpFlag);
    const localNameLen = view.getUint16(locPos + 26, true);
    const localExtraLen = view.getUint16(locPos + 28, true);
    const dataStart = locPos + LOCAL_HEADER_FIXED_LEN + localNameLen + localExtraLen;
    const spanEnd = dataStart + meta.compressedSize;
    if (dataStart < locPos || spanEnd < dataStart || spanEnd > centralDirOffset || spanEnd > zipBytes.length) {
      throw new Error(`ZIP 安全拦截：条目 "${meta.fileName}" 压缩数据区间越界 (${dataStart}..${spanEnd})`);
    }
    spans.push({ meta, spanStart: locPos, dataStart, spanEnd });
  }
  assertNoOverlappingLocalSpans(spans);
  return spans;
}

function assertNoOverlappingLocalSpans(spans: readonly ZipLocalEntrySpan[]): void {
  if (spans.length <= 1) return;
  const sorted = [...spans].sort((leftSpan, rightSpan) =>
    leftSpan.spanStart !== rightSpan.spanStart
      ? leftSpan.spanStart - rightSpan.spanStart
      : leftSpan.spanEnd - rightSpan.spanEnd
  );
  for (let i = 1; i < sorted.length; i += 1) {
    const prevSpan = sorted[i - 1]!;
    const currSpan = sorted[i]!;
    if (prevSpan.spanEnd > currSpan.spanStart) {
      throw new Error(
        `ZIP 安全拦截：检测到压缩条目区间重叠 ("${prevSpan.meta.fileName}" 与 "${currSpan.meta.fileName}")，疑似共享流压缩炸弹`
      );
    }
  }
}

function accountActualUncompressedChunk(
  entryName: string,
  compressedByteLen: number,
  entryUncompressedLen: number,
  budget: ZipUncompressBudget
): void {
  if (entryUncompressedLen > MAX_SINGLE_ENTRY_UNCOMPRESSED_BYTES) {
    throw new Error(
      `ZIP 安全拦截：条目 "${entryName}" 实际解压输出超过单文件安全上限 (${MAX_SINGLE_ENTRY_UNCOMPRESSED_BYTES} 字节)`
    );
  }
  if (budget.totalUncompressedBytes > MAX_TOTAL_ARCHIVE_UNCOMPRESSED_BYTES) {
    throw new Error(
      `ZIP 安全拦截：压缩包累计实际解压输出超过整包安全上限 (${MAX_TOTAL_ARCHIVE_UNCOMPRESSED_BYTES} 字节)`
    );
  }
  assertEntryInflationRatioSafe(entryName, compressedByteLen, entryUncompressedLen);
}

interface ZipHuffmanTable {
  counts: Uint16Array;
  symbols: Uint16Array;
}

interface ZipBitState {
  data: Uint8Array;
  pos: number;
  bitBuf: number;
  bitCnt: number;
}

const ZIP_LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const ZIP_LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const ZIP_DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const ZIP_DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const ZIP_CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

function buildZipHuffmanTable(lengths: Uint8Array): ZipHuffmanTable {
  const counts = new Uint16Array(16);
  for (let i = 0; i < lengths.length; i += 1) {
    if (lengths[i] > 0 && lengths[i] < 16) counts[lengths[i]] += 1;
  }
  const offsets = new Uint16Array(16);
  let running = 0;
  for (let i = 1; i < 16; i += 1) {
    offsets[i] = running;
    running += counts[i];
  }
  const symbols = new Uint16Array(lengths.length);
  for (let i = 0; i < lengths.length; i += 1) {
    const codeLen = lengths[i];
    if (codeLen > 0 && codeLen < 16) {
      symbols[offsets[codeLen]] = i;
      offsets[codeLen] += 1;
    }
  }
  return { counts, symbols };
}

const ZIP_FIXED_LIT = (() => {
  const arr = new Uint8Array(288);
  for (let i = 0; i <= 143; i += 1) arr[i] = 8;
  for (let i = 144; i <= 255; i += 1) arr[i] = 9;
  for (let i = 256; i <= 279; i += 1) arr[i] = 7;
  for (let i = 280; i <= 287; i += 1) arr[i] = 8;
  return buildZipHuffmanTable(arr);
})();

const ZIP_FIXED_DIST = (() => {
  const arr = new Uint8Array(32);
  arr.fill(5);
  return buildZipHuffmanTable(arr);
})();

function readZipBits(reader: ZipBitState, bitCount: number): number {
  while (reader.bitCnt < bitCount) {
    if (reader.pos >= reader.data.length) throw new Error("ZIP deflate 流意外提前结束 (EOF)");
    reader.bitBuf |= reader.data[reader.pos] << reader.bitCnt;
    reader.pos += 1;
    reader.bitCnt += 8;
  }
  const res = reader.bitBuf & ((1 << bitCount) - 1);
  reader.bitBuf >>>= bitCount;
  reader.bitCnt -= bitCount;
  return res;
}

function decodeZipHuffmanSym(reader: ZipBitState, table: ZipHuffmanTable): number {
  let code = 0;
  let first = 0;
  let idx = 0;
  for (let i = 1; i < 16; i += 1) {
    code |= readZipBits(reader, 1);
    const cnt = table.counts[i];
    if (code - cnt < first) return table.symbols[idx + (code - first)];
    idx += cnt;
    first = (first + cnt) << 1;
    code <<= 1;
  }
  throw new Error("ZIP deflate 流包含损坏的哈夫曼编码");
}

function decodeZipDynamicTables(reader: ZipBitState): { lit: ZipHuffmanTable; dist: ZipHuffmanTable } {
  const hlit = readZipBits(reader, 5) + 257;
  const hdist = readZipBits(reader, 5) + 1;
  const hclen = readZipBits(reader, 4) + 4;
  const clLen = new Uint8Array(19);
  for (let i = 0; i < hclen; i += 1) clLen[ZIP_CL_ORDER[i]] = readZipBits(reader, 3);
  const clTab = buildZipHuffmanTable(clLen);
  const all = new Uint8Array(hlit + hdist);
  let pos = 0;
  while (pos < all.length) {
    const sym = decodeZipHuffmanSym(reader, clTab);
    if (sym < 16) all[pos++] = sym;
    else if (sym === 16) {
      const prev = pos > 0 ? all[pos - 1] : 0;
      const rep = readZipBits(reader, 2) + 3;
      for (let k = 0; k < rep && pos < all.length; k += 1) all[pos++] = prev;
    } else {
      pos += sym === 17 ? readZipBits(reader, 3) + 3 : readZipBits(reader, 7) + 11;
    }
  }
  return { lit: buildZipHuffmanTable(all.subarray(0, hlit)), dist: buildZipHuffmanTable(all.subarray(hlit)) };
}

function inflateZipBlockPureTs(
  reader: ZipBitState,
  litTab: ZipHuffmanTable,
  distTab: ZipHuffmanTable,
  outBytes: number[],
  entryName: string,
  compressedLen: number,
  budget: ZipUncompressBudget
): void {
  while (true) {
    const sym = decodeZipHuffmanSym(reader, litTab);
    if (sym === 256) return;
    if (sym < 256) {
      outBytes.push(sym);
      budget.totalUncompressedBytes += 1;
      if ((outBytes.length & 0xfff) === 0) {
        accountActualUncompressedChunk(entryName, compressedLen, outBytes.length, budget);
      }
      continue;
    }
    const lenIdx = sym - 257;
    const copyLen = ZIP_LEN_BASE[lenIdx] + readZipBits(reader, ZIP_LEN_EXTRA[lenIdx]);
    const distIdx = decodeZipHuffmanSym(reader, distTab);
    const copyDist = ZIP_DIST_BASE[distIdx] + readZipBits(reader, ZIP_DIST_EXTRA[distIdx]);
    budget.totalUncompressedBytes += copyLen;
    accountActualUncompressedChunk(entryName, compressedLen, outBytes.length + copyLen, budget);
    for (let i = 0; i < copyLen; i += 1) {
      const refIdx = outBytes.length - copyDist;
      if (refIdx < 0) throw new Error(`ZIP deflate 距离回溯越界 (${entryName})`);
      outBytes.push(outBytes[refIdx]);
    }
  }
}

function inflateRawViaPureTsBounded(
  compressedSlice: Uint8Array,
  entryName: string,
  budget: ZipUncompressBudget
): Uint8Array {
  const reader: ZipBitState = { data: compressedSlice, pos: 0, bitBuf: 0, bitCnt: 0 };
  const outBytes: number[] = [];
  let isFinal = 0;
  while (isFinal === 0) {
    isFinal = readZipBits(reader, 1);
    const bType = readZipBits(reader, 2);
    if (bType === 0) {
      reader.bitBuf = 0;
      reader.bitCnt = 0;
      if (reader.pos + 4 > reader.data.length) throw new Error(`ZIP 存储块头截断 (${entryName})`);
      const blockLen = reader.data[reader.pos] | (reader.data[reader.pos + 1] << 8);
      reader.pos += 4;
      if (reader.pos + blockLen > reader.data.length) throw new Error(`ZIP 存储块内容截断 (${entryName})`);
      budget.totalUncompressedBytes += blockLen;
      accountActualUncompressedChunk(entryName, compressedSlice.byteLength, outBytes.length + blockLen, budget);
      for (let i = 0; i < blockLen; i += 1) outBytes.push(reader.data[reader.pos++]);
    } else if (bType === 1) {
      inflateZipBlockPureTs(reader, ZIP_FIXED_LIT, ZIP_FIXED_DIST, outBytes, entryName, compressedSlice.byteLength, budget);
    } else if (bType === 2) {
      const dyn = decodeZipDynamicTables(reader);
      inflateZipBlockPureTs(reader, dyn.lit, dyn.dist, outBytes, entryName, compressedSlice.byteLength, budget);
    } else {
      throw new Error(`ZIP 非法 deflate 块类型 bType=3 (${entryName})`);
    }
  }
  accountActualUncompressedChunk(entryName, compressedSlice.byteLength, outBytes.length, budget);
  return Uint8Array.from(outBytes);
}

interface NodeInflateRawStreamLike {
  write: (chunk: Uint8Array) => boolean;
  end: () => void;
  destroy: () => void;
  [Symbol.asyncIterator]: () => AsyncIterator<Uint8Array>;
}

interface NodeZlibModuleLike {
  createInflateRaw: (opts?: { chunkSize?: number }) => NodeInflateRawStreamLike;
}

function isZipSecurityLimitError(err: unknown): boolean {
  return err instanceof Error && err.message.includes("ZIP 安全拦截");
}

function tryCreateWebRawDeflateStream(): DecompressionStream | null {
  if (typeof DecompressionStream === "undefined") return null;
  try {
    return new DecompressionStream("deflate-raw");
  } catch (err: unknown) {
    if (err instanceof Error && err.message.length >= 0) return null;
    return null;
  }
}

async function inflateViaNodeZlibBounded(
  compressedSlice: Uint8Array,
  entryName: string,
  budget: ZipUncompressBudget
): Promise<Uint8Array> {
  const baseBudget = budget.totalUncompressedBytes;
  let zlibMod: NodeZlibModuleLike;
  try {
    const zlibSpecifier = "node:zlib";
    zlibMod = (await import(/* @vite-ignore */ zlibSpecifier)) as unknown as NodeZlibModuleLike;
    if (typeof zlibMod?.createInflateRaw !== "function") {
      throw new Error("node:zlib unavailable");
    }
  } catch (importErr: unknown) {
    if (importErr instanceof Error && importErr.message.length < 0) throw importErr;
    budget.totalUncompressedBytes = baseBudget;
    return inflateRawViaPureTsBounded(compressedSlice, entryName, budget);
  }
  const rawStream = zlibMod.createInflateRaw({ chunkSize: STREAM_INFLATE_CHUNK_BYTES });
  const copyBuf = new Uint8Array(compressedSlice.byteLength);
  copyBuf.set(compressedSlice);
  rawStream.write(copyBuf);
  rawStream.end();
  const chunks: Uint8Array[] = [];
  let entryTotalLen = 0;
  try {
    for await (const chunk of rawStream) {
      const part = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
      entryTotalLen += part.byteLength;
      budget.totalUncompressedBytes += part.byteLength;
      accountActualUncompressedChunk(entryName, compressedSlice.byteLength, entryTotalLen, budget);
      chunks.push(new Uint8Array(part));
    }
  } catch (streamErr: unknown) {
    rawStream.destroy();
    throw streamErr;
  }
  return concatUint8Chunks(chunks, entryTotalLen);
}

async function inflateRawBytesBounded(
  compressedSlice: Uint8Array,
  entryName: string,
  budget: ZipUncompressBudget
): Promise<Uint8Array> {
  const stream = tryCreateWebRawDeflateStream();
  if (!stream) {
    return inflateViaNodeZlibBounded(compressedSlice, entryName, budget);
  }
  const savedTotalBefore = budget.totalUncompressedBytes;
  const writer = stream.writable.getWriter();
  const copyBuf = new Uint8Array(compressedSlice.byteLength);
  copyBuf.set(compressedSlice);
  const writeDone = writer.write(copyBuf).then(() => writer.close());
  writeDone.catch(() => undefined);

  const reader = stream.readable.getReader();
  const chunks: Uint8Array[] = [];
  let entryTotalLen = 0;
  try {
    while (true) {
      const step = await reader.read();
      if (step.done) break;
      entryTotalLen += step.value.byteLength;
      budget.totalUncompressedBytes += step.value.byteLength;
      accountActualUncompressedChunk(entryName, compressedSlice.byteLength, entryTotalLen, budget);
      chunks.push(step.value);
    }
    await writeDone;
    return concatUint8Chunks(chunks, entryTotalLen);
  } catch (inflateErr: unknown) {
    await reader.cancel().catch(() => undefined);
    if (isZipSecurityLimitError(inflateErr)) throw inflateErr;
    budget.totalUncompressedBytes = savedTotalBefore;
    return inflateViaNodeZlibBounded(compressedSlice, entryName, budget);
  }
}

export async function decodeZipArchive(zipBytes: Uint8Array): Promise<Map<string, Uint8Array>> {
  const { metas, centralDirOffset } = parseCentralDirectoryEntries(zipBytes);
  const spans = resolveAndValidateLocalSpans(zipBytes, metas, centralDirOffset);
  const budget: ZipUncompressBudget = { totalUncompressedBytes: 0 };
  const fileMap = new Map<string, Uint8Array>();

  for (const span of spans) {
    const { meta, dataStart, spanEnd } = span;
    if (!meta.fileName || meta.fileName.endsWith("/")) continue;
    const rawSlice = zipBytes.subarray(dataStart, spanEnd);
    if (meta.compressionMethod === ZIP_METHOD_STORE) {
      budget.totalUncompressedBytes += rawSlice.byteLength;
      accountActualUncompressedChunk(meta.fileName, rawSlice.byteLength, rawSlice.byteLength, budget);
      fileMap.set(meta.fileName, new Uint8Array(rawSlice));
    } else if (meta.compressionMethod === ZIP_METHOD_DEFLATE) {
      fileMap.set(meta.fileName, await inflateRawBytesBounded(rawSlice, meta.fileName, budget));
    } else {
      throw new Error(
        t("writer.codec.zipUnsupportedMethod", { name: meta.fileName, method: meta.compressionMethod })
      );
    }
  }
  return fileMap;
}
