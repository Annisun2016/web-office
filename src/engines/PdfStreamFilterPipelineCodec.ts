const MAX_STREAM_OUTPUT_BYTES = 16 * 1024 * 1024;
const LZW_CLEAR_CODE = 256;
const LZW_EOD_CODE = 257;
const LZW_FIRST_NEW_CODE = 258;
const LZW_MAX_DICT_SIZE = 4096;
const ASCII85_POW4 = 52200625;
const ASCII85_POW3 = 614125;
const ASCII85_POW2 = 7225;
const ASCII85_POW1 = 85;

export interface PdfFilterParmsSpec {
  predictor: number;
  columns: number;
  bpp: number;
  earlyChange: number;
  colors?: number;
  bitsPerComponent?: number;
}

function isPdfWhitespaceByte(byteVal: number): boolean {
  return (
    byteVal === 0x00 ||
    byteVal === 0x09 ||
    byteVal === 0x0a ||
    byteVal === 0x0c ||
    byteVal === 0x0d ||
    byteVal === 0x20
  );
}

function parseHexNibbleValue(byteVal: number): number {
  if (byteVal >= 0x30 && byteVal <= 0x39) return byteVal - 0x30;
  if (byteVal >= 0x41 && byteVal <= 0x46) return byteVal - 0x41 + 10;
  if (byteVal >= 0x61 && byteVal <= 0x66) return byteVal - 0x61 + 10;
  return -1;
}

export function decodeAsciiHexPdfBytes(inputBytes: Uint8Array, maxOutBytes = MAX_STREAM_OUTPUT_BYTES): Uint8Array | null {
  const outBytes: number[] = [];
  let pendingHighNibble = -1;
  for (let i = 0; i < inputBytes.length; i += 1) {
    const curByte = inputBytes[i]!;
    if (isPdfWhitespaceByte(curByte)) continue;
    if (curByte === 0x3e) break;
    const nibble = parseHexNibbleValue(curByte);
    if (nibble < 0) return null;
    if (pendingHighNibble < 0) {
      pendingHighNibble = nibble;
    } else {
      if (outBytes.length + 1 > maxOutBytes) return null;
      outBytes.push((pendingHighNibble << 4) | nibble);
      pendingHighNibble = -1;
    }
  }
  if (pendingHighNibble >= 0) {
    if (outBytes.length + 1 > maxOutBytes) return null;
    outBytes.push(pendingHighNibble << 4);
  }
  return Uint8Array.from(outBytes);
}

function pushAscii85TupleBytes(tuple: readonly number[], validLen: number, outBytes: number[]): void {
  const combined =
    tuple[0]! * ASCII85_POW4 +
    tuple[1]! * ASCII85_POW3 +
    tuple[2]! * ASCII85_POW2 +
    tuple[3]! * ASCII85_POW1 +
    tuple[4]!;
  const outCount = validLen - 1;
  if (outCount >= 1) outBytes.push((combined >>> 24) & 0xff);
  if (outCount >= 2) outBytes.push((combined >>> 16) & 0xff);
  if (outCount >= 3) outBytes.push((combined >>> 8) & 0xff);
  if (outCount >= 4) outBytes.push(combined & 0xff);
}

export function decodeAscii85PdfBytes(inputBytes: Uint8Array, maxOutBytes = MAX_STREAM_OUTPUT_BYTES): Uint8Array | null {
  const outBytes: number[] = [];
  const tuple: number[] = [];
  let cursor = 0;
  while (cursor < inputBytes.length && isPdfWhitespaceByte(inputBytes[cursor]!)) cursor += 1;
  if (cursor + 1 < inputBytes.length && inputBytes[cursor] === 0x3c && inputBytes[cursor + 1] === 0x7e) {
    cursor += 2;
  }
  for (; cursor < inputBytes.length; cursor += 1) {
    const curByte = inputBytes[cursor]!;
    if (isPdfWhitespaceByte(curByte)) continue;
    if (curByte === 0x7e) {
      if (cursor + 1 < inputBytes.length && inputBytes[cursor + 1] === 0x3e) break;
      break;
    }
    if (curByte === 0x7a) {
      if (tuple.length !== 0 || outBytes.length + 4 > maxOutBytes) return null;
      outBytes.push(0, 0, 0, 0);
      continue;
    }
    if (curByte < 0x21 || curByte > 0x75) return null;
    tuple.push(curByte - 0x21);
    if (tuple.length === 5) {
      if (outBytes.length + 4 > maxOutBytes) return null;
      pushAscii85TupleBytes(tuple, 5, outBytes);
      tuple.length = 0;
    }
  }
  if (tuple.length === 1) return null;
  if (tuple.length >= 2) {
    const validLen = tuple.length;
    while (tuple.length < 5) tuple.push(84);
    if (outBytes.length + validLen - 1 > maxOutBytes) return null;
    pushAscii85TupleBytes(tuple, validLen, outBytes);
  }
  return Uint8Array.from(outBytes);
}

export function decodeRunLengthPdfBytes(inputBytes: Uint8Array, maxOutBytes = MAX_STREAM_OUTPUT_BYTES): Uint8Array | null {
  const outBytes: number[] = [];
  let pos = 0;
  while (pos < inputBytes.length) {
    const lenByte = inputBytes[pos++]!;
    if (lenByte === 128) break;
    if (lenByte < 128) {
      const copyCount = lenByte + 1;
      if (pos + copyCount > inputBytes.length || outBytes.length + copyCount > maxOutBytes) return null;
      for (let i = 0; i < copyCount; i += 1) outBytes.push(inputBytes[pos++]!);
    } else {
      if (pos >= inputBytes.length) return null;
      const repeatVal = inputBytes[pos++]!;
      const repeatCount = 257 - lenByte;
      if (outBytes.length + repeatCount > maxOutBytes) return null;
      for (let i = 0; i < repeatCount; i += 1) outBytes.push(repeatVal);
    }
  }
  return Uint8Array.from(outBytes);
}

interface LzwMsbBitReader {
  data: Uint8Array;
  pos: number;
  bitBuf: number;
  bitCnt: number;
}

function readLzwMsbCode(reader: LzwMsbBitReader, codeWidth: number): number {
  while (reader.bitCnt < codeWidth) {
    if (reader.pos >= reader.data.length) return -1;
    reader.bitBuf = (reader.bitBuf << 8) | reader.data[reader.pos++]!;
    reader.bitCnt += 8;
  }
  const shift = reader.bitCnt - codeWidth;
  const code = (reader.bitBuf >>> shift) & ((1 << codeWidth) - 1);
  reader.bitCnt = shift;
  reader.bitBuf &= (1 << shift) - 1;
  return code;
}

function createInitialLzwTable(): Uint8Array[] {
  const table: Uint8Array[] = new Array<Uint8Array>(LZW_FIRST_NEW_CODE);
  for (let i = 0; i < 256; i += 1) {
    table[i] = Uint8Array.of(i);
  }
  table[LZW_CLEAR_CODE] = new Uint8Array(0);
  table[LZW_EOD_CODE] = new Uint8Array(0);
  return table;
}

function concatSingleByteToSeq(prefix: Uint8Array, tailByte: number): Uint8Array {
  const joined = new Uint8Array(prefix.length + 1);
  joined.set(prefix, 0);
  joined[prefix.length] = tailByte;
  return joined;
}

function joinLzwOutputChunks(chunks: readonly Uint8Array[], totalLen: number): Uint8Array {
  const merged = new Uint8Array(totalLen);
  let writeOffset = 0;
  for (const part of chunks) {
    merged.set(part, writeOffset);
    writeOffset += part.length;
  }
  return merged;
}

export function decodeLzwPdfBytes(
  inputBytes: Uint8Array,
  earlyChange = 1,
  maxOutBytes = MAX_STREAM_OUTPUT_BYTES
): Uint8Array | null {
  const reader: LzwMsbBitReader = { data: inputBytes, pos: 0, bitBuf: 0, bitCnt: 0 };
  let dict = createInitialLzwTable();
  let codeBits = 9;
  let prevEntry: Uint8Array | null = null;
  const outChunks: Uint8Array[] = [];
  let totalOutLen = 0;
  const thresholdDelta = earlyChange !== 0 ? 1 : 0;

  while (true) {
    const code = readLzwMsbCode(reader, codeBits);
    if (code < 0 || code === LZW_EOD_CODE) break;
    if (code === LZW_CLEAR_CODE) {
      dict = createInitialLzwTable();
      codeBits = 9;
      prevEntry = null;
      continue;
    }
    const curEntry: Uint8Array | undefined =
      code < dict.length
        ? dict[code]
        : code === dict.length && prevEntry && prevEntry.length > 0
          ? concatSingleByteToSeq(prevEntry, prevEntry[0]!)
          : undefined;
    if (!curEntry) return null;
    totalOutLen += curEntry.length;
    if (totalOutLen > maxOutBytes) return null;
    outChunks.push(curEntry);
    if (prevEntry && prevEntry.length > 0 && dict.length < LZW_MAX_DICT_SIZE) {
      dict.push(concatSingleByteToSeq(prevEntry, curEntry[0]!));
      if (dict.length === (1 << codeBits) - thresholdDelta && codeBits < 12) codeBits += 1;
    }
    prevEntry = curEntry;
  }
  return joinLzwOutputChunks(outChunks, totalOutLen);
}

function readBalancedSubDict(source: string, openOffset: number): { inner: string; endOffset: number } | null {
  if (source.slice(openOffset, openOffset + 2) !== "<<") return null;
  let depth = 0;
  let idx = openOffset;
  while (idx < source.length - 1) {
    const pair = source.slice(idx, idx + 2);
    if (pair === "<<") { depth += 1; idx += 2; continue; }
    if (pair === ">>") {
      depth -= 1;
      if (depth === 0) return { inner: source.slice(openOffset + 2, idx), endOffset: idx + 2 };
      idx += 2;
      continue;
    }
    idx += 1;
  }
  return null;
}

export function extractOrderedPdfFilterNames(
  dictInner: string,
  scalarById?: ReadonlyMap<number, string>
): string[] {
  const keyMatch = /\/(?:Filter|F)\b(?![A-Za-z0-9_])\s*/.exec(dictInner);
  if (!keyMatch) return [];
  let rest = dictInner.slice(keyMatch.index + keyMatch[0].length).trimStart();
  const refHit = rest.match(/^(\d+)\s+\d+\s+R\b/);
  if (refHit && scalarById) {
    rest = (scalarById.get(Number.parseInt(refHit[1]!, 10)) ?? "").trimStart();
  }
  if (rest.startsWith("[")) {
    const closeIdx = rest.indexOf("]");
    const arrBody = closeIdx >= 0 ? rest.slice(1, closeIdx) : rest.slice(1);
    return Array.from(arrBody.matchAll(/\/([^\s/<>[\]()%]+)/g), (tok) => tok[1]!);
  }
  const singleHit = rest.match(/^\/([^\s/<>[\]()%]+)/);
  return singleHit ? [singleHit[1]!] : [];
}

function parseSingleParmsInnerToSpec(parmsInner: string): PdfFilterParmsSpec {
  if (!parmsInner.trim()) return { predictor: 1, columns: 1, bpp: 1, earlyChange: 1 };
  const pred = Number.parseInt(parmsInner.match(/\/Predictor\s+(\d+)/)?.[1] ?? "1", 10) || 1;
  const cols = Number.parseInt(parmsInner.match(/\/Columns\s+(\d+)/)?.[1] ?? "1", 10) || 1;
  const colors = Math.max(1, Number.parseInt(parmsInner.match(/\/Colors\s+(\d+)/)?.[1] ?? "1", 10) || 1);
  const bpc = Math.max(1, Number.parseInt(parmsInner.match(/\/BitsPerComponent\s+(\d+)/)?.[1] ?? "8", 10) || 8);
  const earlyMatch = parmsInner.match(/\/EarlyChange\s+(\d+)/);
  const earlyChange = earlyMatch ? Number.parseInt(earlyMatch[1]!, 10) : 1;
  return {
    predictor: pred,
    columns: cols,
    bpp: Math.max(1, Math.ceil((colors * bpc) / 8)),
    earlyChange,
    colors,
    bitsPerComponent: bpc
  };
}

function parseParmsArrayItems(
  arrSource: string,
  dictById?: ReadonlyMap<number, string>,
  scalarById?: ReadonlyMap<number, string>
): PdfFilterParmsSpec[] {
  const items: PdfFilterParmsSpec[] = [];
  let pos = 1;
  while (pos < arrSource.length) {
    while (pos < arrSource.length && arrSource[pos]! <= " ") pos += 1;
    if (pos >= arrSource.length || arrSource[pos] === "]") break;
    if (arrSource.slice(pos, pos + 2) === "<<") {
      const bal = readBalancedSubDict(arrSource, pos);
      if (!bal) break;
      items.push(parseSingleParmsInnerToSpec(bal.inner));
      pos = bal.endOffset;
      continue;
    }
    if (arrSource.slice(pos, pos + 4) === "null") {
      items.push(parseSingleParmsInnerToSpec(""));
      pos += 4;
      continue;
    }
    const refHit = arrSource.slice(pos).match(/^(\d+)\s+\d+\s+R\b/);
    if (refHit) {
      const refId = Number.parseInt(refHit[1]!, 10);
      const refDict = dictById?.get(refId) ?? scalarById?.get(refId) ?? "";
      items.push(parseSingleParmsInnerToSpec(refDict));
      pos += refHit[0].length;
      continue;
    }
    pos += 1;
  }
  return items;
}

export function extractOrderedPdfDecodeParms(
  dictInner: string,
  filterCount: number,
  dictById?: ReadonlyMap<number, string>,
  scalarById?: ReadonlyMap<number, string>
): PdfFilterParmsSpec[] {
  const defaultSpec = parseSingleParmsInnerToSpec("");
  if (filterCount <= 0) return [];
  const keyMatch = /\/(?:DecodeParms|DP)\b(?![A-Za-z0-9_])\s*/.exec(dictInner);
  if (!keyMatch) return Array.from({ length: filterCount }, () => defaultSpec);
  let rest = dictInner.slice(keyMatch.index + keyMatch[0].length).trimStart();
  const refHit = rest.match(/^(\d+)\s+\d+\s+R\b/);
  if (refHit) {
    const targetId = Number.parseInt(refHit[1]!, 10);
    const direct = dictById?.get(targetId);
    if (direct !== undefined) {
      const single = parseSingleParmsInnerToSpec(direct);
      return Array.from({ length: filterCount }, () => single);
    }
    rest = (scalarById?.get(targetId) ?? "").trimStart();
  }
  if (rest.startsWith("<<")) {
    const bal = readBalancedSubDict(rest, 0);
    const single = parseSingleParmsInnerToSpec(bal?.inner ?? "");
    return Array.from({ length: filterCount }, () => single);
  }
  if (rest.startsWith("[")) {
    const parsedList = parseParmsArrayItems(rest, dictById, scalarById);
    return Array.from({ length: filterCount }, (_unused, idx) => parsedList[idx] ?? defaultSpec);
  }
  return Array.from({ length: filterCount }, () => defaultSpec);
}
