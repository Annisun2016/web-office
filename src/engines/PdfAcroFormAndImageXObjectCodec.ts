import {
  buildBinaryXrefStreamSuffixBytes,
  inflateZlibBytesSync,
  inspectPdfObjectGraph,
  readBalancedDictInner,
  resolveEffectiveOrigPageBox,
  resolveEffectiveOrigPageRotateDeg,
  resolvePdfVisualPageSizePt,
  unfilterPngPredictorBytes,
  type ActivePdfObjectGraph,
  type ExtendedPdfTailInfo,
  type PdfBoxTuple
} from "./PdfIncrementalXrefAndMatrixCodec";

export interface BinaryPdfObjectSpec {
  objId: number;
  dictInnerText?: string;
  streamBytes?: Uint8Array;
  fullObjectText?: string;
}

export interface EncodedPdfImageXObject {
  width: number;
  height: number;
  mainDictInnerWithoutLength: string;
  mainStreamBytes: Uint8Array;
  smaskDictInnerWithoutLength?: string;
  smaskStreamBytes?: Uint8Array;
}

export interface ExtractedAcroFormWidgetRecord {
  tool: "freetext" | "note" | "highlight" | "underline" | "strikeout" | "rect";
  subVariant?: "form_field";
  formFieldKey?: string;
  formFieldValue?: string;
  formFieldType?: string;
  origFieldObjId: number;
  origParentFieldObjId?: number;
  origPdfRect: [number, number, number, number];
  points: Array<{ x: number; y: number }>;
  basisSideways?: boolean;
  freeText?: string;
  labelText?: string;
  fontSizePt?: number;
  colorHex?: string;
  fillColorHex?: string;
  borderColorHex?: string;
  borderStyle?: "solid";
  lineWidth?: number;
}

const PDF_CANVAS_W_PX = 794;
const PDF_CANVAS_H_PX = 1123;
const ADLER32_MOD = 65521;
const MAX_ZLIB_STORE_CHUNK = 65535;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export function concatPdfByteArrays(parts: readonly Uint8Array[]): Uint8Array {
  let totalLen = 0;
  for (const part of parts) totalLen += part.byteLength;
  const out = new Uint8Array(totalLen);
  let pos = 0;
  for (const part of parts) {
    out.set(part, pos);
    pos += part.byteLength;
  }
  return out;
}

export function computeAdler32Checksum(bytes: Uint8Array): number {
  let sumA = 1;
  let sumB = 0;
  for (let i = 0; i < bytes.length; i += 1) {
    sumA = (sumA + bytes[i]) % ADLER32_MOD;
    sumB = (sumB + sumA) % ADLER32_MOD;
  }
  return ((sumB << 16) | sumA) >>> 0;
}

export function encodeZlibStoredBytes(rawBytes: Uint8Array): Uint8Array {
  const blockCount = Math.max(1, Math.ceil(rawBytes.byteLength / MAX_ZLIB_STORE_CHUNK));
  const out = new Uint8Array(2 + blockCount * 5 + rawBytes.byteLength + 4);
  out[0] = 0x78;
  out[1] = 0x01;
  let dst = 2;
  for (let idx = 0; idx < blockCount; idx += 1) {
    const start = idx * MAX_ZLIB_STORE_CHUNK;
    const end = Math.min(rawBytes.byteLength, start + MAX_ZLIB_STORE_CHUNK);
    const chunkLen = end - start;
    const nlen = (~chunkLen) & 0xffff;
    out[dst] = idx === blockCount - 1 ? 0x01 : 0x00;
    out[dst + 1] = chunkLen & 0xff;
    out[dst + 2] = (chunkLen >>> 8) & 0xff;
    out[dst + 3] = nlen & 0xff;
    out[dst + 4] = (nlen >>> 8) & 0xff;
    dst += 5;
    if (chunkLen > 0) {
      out.set(rawBytes.subarray(start, end), dst);
      dst += chunkLen;
    }
  }
  const adler = computeAdler32Checksum(rawBytes);
  out[dst] = (adler >>> 24) & 0xff;
  out[dst + 1] = (adler >>> 16) & 0xff;
  out[dst + 2] = (adler >>> 8) & 0xff;
  out[dst + 3] = adler & 0xff;
  return out;
}

export function decodeBase64ImageDataUrl(imageDataUrl: string): { mime: string; bytes: Uint8Array } | null {
  const match = imageDataUrl.trim().match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,([\s\S]+)$/i);
  if (!match) return null;
  try {
    const cleanB64 = match[2].replace(/\s+/g, "");
    const binStr = atob(cleanB64);
    const bytes = new Uint8Array(binStr.length);
    for (let i = 0; i < binStr.length; i += 1) {
      bytes[i] = binStr.charCodeAt(i) & 0xff;
    }
    return { mime: match[1].toLowerCase(), bytes };
  } catch (err: unknown) {
    return err instanceof Error ? null : null;
  }
}

function isJpegSofMarker(marker: number): boolean {
  return (
    (marker >= 0xc0 && marker <= 0xc3) ||
    (marker >= 0xc5 && marker <= 0xc7) ||
    (marker >= 0xc9 && marker <= 0xcb) ||
    (marker >= 0xcd && marker <= 0xcf)
  );
}

export function parseJpegHeaderMeta(jpegBytes: Uint8Array): {
  width: number;
  height: number;
  bpc: number;
  colorSpace: "/DeviceGray" | "/DeviceRGB" | "/DeviceCMYK";
} | null {
  if (jpegBytes.byteLength < 12 || jpegBytes[0] !== 0xff || jpegBytes[1] !== 0xd8) return null;
  let pos = 2;
  while (pos + 4 < jpegBytes.byteLength) {
    if (jpegBytes[pos] !== 0xff) {
      pos += 1;
      continue;
    }
    while (pos < jpegBytes.byteLength && jpegBytes[pos] === 0xff) pos += 1;
    if (pos >= jpegBytes.byteLength) break;
    const marker = jpegBytes[pos++];
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (marker === 0xd9 || marker === 0xda) break;
    if (pos + 2 > jpegBytes.byteLength) break;
    const segLen = (jpegBytes[pos] << 8) | jpegBytes[pos + 1];
    if (segLen < 2 || pos + segLen > jpegBytes.byteLength) break;
    if (isJpegSofMarker(marker) && segLen >= 8) {
      const bpc = jpegBytes[pos + 2] || 8;
      const height = (jpegBytes[pos + 3] << 8) | jpegBytes[pos + 4];
      const width = (jpegBytes[pos + 5] << 8) | jpegBytes[pos + 6];
      const comps = jpegBytes[pos + 7] || 3;
      const colorSpace = comps === 1 ? "/DeviceGray" : comps === 4 ? "/DeviceCMYK" : "/DeviceRGB";
      if (width > 0 && height > 0) return { width, height, bpc, colorSpace };
    }
    pos += segLen;
  }
  return null;
}

interface ParsedPngChunks {
  width: number;
  height: number;
  bitDepth: number;
  colorType: number;
  interlace: number;
  plte?: Uint8Array;
  trns?: Uint8Array;
  idatParts: Uint8Array[];
}

function readU32Be(buf: Uint8Array, offset: number): number {
  return (((buf[offset] << 24) >>> 0) + ((buf[offset + 1] << 16) | (buf[offset + 2] << 8) | buf[offset + 3])) >>> 0;
}

function parsePngChunksFromBytes(pngBytes: Uint8Array): ParsedPngChunks | null {
  if (pngBytes.byteLength < 33) return null;
  for (let i = 0; i < PNG_SIGNATURE.length; i += 1) {
    if (pngBytes[i] !== PNG_SIGNATURE[i]) return null;
  }
  let pos = 8;
  let meta: ParsedPngChunks | null = null;
  const idatParts: Uint8Array[] = [];
  while (pos + 12 <= pngBytes.byteLength) {
    const chunkLen = readU32Be(pngBytes, pos);
    const typeStr = String.fromCharCode(pngBytes[pos + 4], pngBytes[pos + 5], pngBytes[pos + 6], pngBytes[pos + 7]);
    const dataStart = pos + 8;
    const dataEnd = dataStart + chunkLen;
    if (dataEnd + 4 > pngBytes.byteLength) break;
    const slice = pngBytes.subarray(dataStart, dataEnd);
    if (typeStr === "IHDR" && chunkLen >= 13) {
      meta = { width: readU32Be(slice, 0), height: readU32Be(slice, 4), bitDepth: slice[8], colorType: slice[9], interlace: slice[12], idatParts };
    } else if (typeStr === "PLTE" && meta) meta.plte = slice;
    else if (typeStr === "tRNS" && meta) meta.trns = slice;
    else if (typeStr === "IDAT") idatParts.push(slice);
    else if (typeStr === "IEND") break;
    pos = dataEnd + 4;
  }
  return meta && meta.width > 0 && meta.height > 0 && idatParts.length > 0 ? meta : null;
}

function unfilterPngScanlinesSubByte(
  inflated: Uint8Array,
  width: number,
  height: number,
  bitsPerPixel: number
): Uint8Array | null {
  const rowDataBytes = Math.ceil((width * bitsPerPixel) / 8);
  const bpp = Math.max(1, Math.ceil(bitsPerPixel / 8));
  if (inflated.byteLength < height * (rowDataBytes + 1)) return null;
  if (bitsPerPixel >= 8 && (width * bitsPerPixel) % 8 === 0) {
    return unfilterPngPredictorBytes(inflated, 15, width, bpp);
  }
  return unfilterPngPredictorBytes(inflated, 15, rowDataBytes, 1);
}

function unpackSubByteIndex(rowSlice: Uint8Array, colIdx: number, bitDepth: number): number {
  const bitPos = colIdx * bitDepth;
  const byteVal = rowSlice[bitPos >> 3] ?? 0;
  const shift = 8 - bitDepth - (bitPos & 7);
  const mask = (1 << bitDepth) - 1;
  return (byteVal >> shift) & mask;
}

function splitPngPixelsToRgbAndAlpha(
  meta: ParsedPngChunks,
  unfiltered: Uint8Array
): { colorSpace: "/DeviceRGB" | "/DeviceGray"; colorBytes: Uint8Array; alphaBytes?: Uint8Array } | null {
  const pixelCount = meta.width * meta.height;
  if (meta.colorType === 2 && meta.bitDepth === 8) {
    return { colorSpace: "/DeviceRGB", colorBytes: unfiltered.subarray(0, pixelCount * 3) };
  }
  if (meta.colorType === 0 && meta.bitDepth === 8) {
    return { colorSpace: "/DeviceGray", colorBytes: unfiltered.subarray(0, pixelCount) };
  }
  if (meta.colorType === 6 && meta.bitDepth === 8) {
    const rgb = new Uint8Array(pixelCount * 3);
    const alpha = new Uint8Array(pixelCount);
    let hasNonOpaque = false;
    for (let i = 0; i < pixelCount; i += 1) {
      rgb[i * 3] = unfiltered[i * 4] ?? 0;
      rgb[i * 3 + 1] = unfiltered[i * 4 + 1] ?? 0;
      rgb[i * 3 + 2] = unfiltered[i * 4 + 2] ?? 0;
      const al = unfiltered[i * 4 + 3] ?? 255;
      alpha[i] = al;
      if (al < 255) hasNonOpaque = true;
    }
    return { colorSpace: "/DeviceRGB", colorBytes: rgb, ...(hasNonOpaque ? { alphaBytes: alpha } : {}) };
  }
  if (meta.colorType === 4 && meta.bitDepth === 8) {
    const gray = new Uint8Array(pixelCount);
    const alpha = new Uint8Array(pixelCount);
    let hasNonOpaque = false;
    for (let i = 0; i < pixelCount; i += 1) {
      gray[i] = unfiltered[i * 2] ?? 0;
      const al = unfiltered[i * 2 + 1] ?? 255;
      alpha[i] = al;
      if (al < 255) hasNonOpaque = true;
    }
    return { colorSpace: "/DeviceGray", colorBytes: gray, ...(hasNonOpaque ? { alphaBytes: alpha } : {}) };
  }
  return splitIndexedOr16BitPngPixels(meta, unfiltered, pixelCount);
}

function splitIndexedOr16BitPngPixels(
  meta: ParsedPngChunks,
  unfiltered: Uint8Array,
  pixelCount: number
): { colorSpace: "/DeviceRGB"; colorBytes: Uint8Array; alphaBytes?: Uint8Array } | null {
  if (meta.colorType === 3 && meta.plte) {
    const rgb = new Uint8Array(pixelCount * 3);
    const alpha = new Uint8Array(pixelCount);
    let hasAlpha = false;
    const rowBytes = Math.ceil((meta.width * meta.bitDepth) / 8);
    for (let rIdx = 0; rIdx < meta.height; rIdx += 1) {
      const rowSlice = unfiltered.subarray(rIdx * rowBytes, (rIdx + 1) * rowBytes);
      for (let cIdx = 0; cIdx < meta.width; cIdx += 1) {
        const pIdx = rIdx * meta.width + cIdx;
        const palIdx = meta.bitDepth === 8 ? (rowSlice[cIdx] ?? 0) : unpackSubByteIndex(rowSlice, cIdx, meta.bitDepth);
        rgb[pIdx * 3] = meta.plte[palIdx * 3] ?? 0;
        rgb[pIdx * 3 + 1] = meta.plte[palIdx * 3 + 1] ?? 0;
        rgb[pIdx * 3 + 2] = meta.plte[palIdx * 3 + 2] ?? 0;
        const al = meta.trns && palIdx < meta.trns.length ? meta.trns[palIdx] : 255;
        alpha[pIdx] = al;
        if (al < 255) hasAlpha = true;
      }
    }
    return { colorSpace: "/DeviceRGB", colorBytes: rgb, ...(hasAlpha ? { alphaBytes: alpha } : {}) };
  }
  if ((meta.colorType === 2 || meta.colorType === 6) && meta.bitDepth === 16) {
    const stride = meta.colorType === 6 ? 8 : 6;
    const rgb = new Uint8Array(pixelCount * 3);
    const alpha = new Uint8Array(pixelCount);
    let hasAlpha = false;
    for (let i = 0; i < pixelCount; i += 1) {
      rgb[i * 3] = unfiltered[i * stride] ?? 0;
      rgb[i * 3 + 1] = unfiltered[i * stride + 2] ?? 0;
      rgb[i * 3 + 2] = unfiltered[i * stride + 4] ?? 0;
      const al = meta.colorType === 6 ? (unfiltered[i * stride + 6] ?? 255) : 255;
      alpha[i] = al;
      if (al < 255) hasAlpha = true;
    }
    return { colorSpace: "/DeviceRGB", colorBytes: rgb, ...(hasAlpha ? { alphaBytes: alpha } : {}) };
  }
  return null;
}

export function encodeImageBytesToPdfXObject(rawBytes: Uint8Array): EncodedPdfImageXObject | null {
  const jpegMeta = parseJpegHeaderMeta(rawBytes);
  if (jpegMeta) {
    return {
      width: jpegMeta.width,
      height: jpegMeta.height,
      mainDictInnerWithoutLength: `/Type /XObject /Subtype /Image /Width ${jpegMeta.width} /Height ${jpegMeta.height} /ColorSpace ${jpegMeta.colorSpace} /BitsPerComponent ${jpegMeta.bpc} /Filter /DCTDecode`,
      mainStreamBytes: rawBytes
    };
  }
  const pngMeta = parsePngChunksFromBytes(rawBytes);
  if (!pngMeta || pngMeta.interlace !== 0) return null;
  const channels = pngMeta.colorType === 6 ? 4 : pngMeta.colorType === 2 ? 3 : pngMeta.colorType === 4 ? 2 : 1;
  const bitsPerPixel = channels * pngMeta.bitDepth;
  const inflated = inflateZlibBytesSync(concatPdfByteArrays(pngMeta.idatParts));
  if (!inflated) return null;
  const unfiltered = unfilterPngScanlinesSubByte(inflated, pngMeta.width, pngMeta.height, bitsPerPixel);
  if (!unfiltered) return null;
  const split = splitPngPixelsToRgbAndAlpha(pngMeta, unfiltered);
  if (!split) return null;
  const mainFlate = encodeZlibStoredBytes(split.colorBytes);
  const smaskFlate = split.alphaBytes ? encodeZlibStoredBytes(split.alphaBytes) : undefined;
  return {
    width: pngMeta.width,
    height: pngMeta.height,
    mainDictInnerWithoutLength: `/Type /XObject /Subtype /Image /Width ${pngMeta.width} /Height ${pngMeta.height} /ColorSpace ${split.colorSpace} /BitsPerComponent 8 /Filter /FlateDecode`,
    mainStreamBytes: mainFlate,
    ...(smaskFlate
      ? {
          smaskDictInnerWithoutLength: `/Type /XObject /Subtype /Image /Width ${pngMeta.width} /Height ${pngMeta.height} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode`,
          smaskStreamBytes: smaskFlate
        }
      : {})
  };
}

export function encodeImageDataUrlToPdfXObject(imageSource?: string | Uint8Array): EncodedPdfImageXObject | null {
  if (!imageSource) return null;
  if (imageSource instanceof Uint8Array) return encodeImageBytesToPdfXObject(imageSource);
  const decoded = decodeBase64ImageDataUrl(imageSource);
  return decoded ? encodeImageBytesToPdfXObject(decoded.bytes) : null;
}

export function serializeBinaryPdfObjectRecord(spec: BinaryPdfObjectSpec, encoder: TextEncoder): Uint8Array {
  if (spec.streamBytes !== undefined) {
    const cleanDict = (spec.dictInnerText ?? "").trim();
    const head = encoder.encode(
      `${spec.objId} 0 obj\n<< ${cleanDict} /Length ${spec.streamBytes.byteLength} >>\nstream\n`
    );
    const tail = encoder.encode("\nendstream\nendobj\n");
    return concatPdfByteArrays([head, spec.streamBytes, tail]);
  }
  const fullTxt = spec.fullObjectText
    ? (spec.fullObjectText.endsWith("\n") ? spec.fullObjectText : `${spec.fullObjectText}\n`)
    : `${spec.objId} 0 obj << ${(spec.dictInnerText ?? "").trim()} >> endobj\n`;
  return encoder.encode(fullTxt);
}

export function assembleBinaryPdf14Document(
  objects: readonly BinaryPdfObjectSpec[],
  rootObjId: number,
  trailingCommentText = ""
): Uint8Array {
  const encoder = new TextEncoder();
  const sorted = [...objects].sort((leftObj, rightObj) => leftObj.objId - rightObj.objId);
  const maxId = sorted.length > 0 ? sorted[sorted.length - 1]!.objId : 1;
  const headerBytes = encoder.encode("%PDF-1.4\n");
  const chunks: Uint8Array[] = [headerBytes];
  const offsetById = new Map<number, number>();
  let cursor = headerBytes.byteLength;
  for (const spec of sorted) {
    offsetById.set(spec.objId, cursor);
    const encodedObj = serializeBinaryPdfObjectRecord(spec, encoder);
    chunks.push(encodedObj);
    cursor += encodedObj.byteLength;
  }
  if (trailingCommentText) {
    const cmtBytes = encoder.encode(trailingCommentText);
    chunks.push(cmtBytes);
    cursor += cmtBytes.byteLength;
  }
  const xrefPos = cursor;
  const rows: string[] = [`xref\n0 ${maxId + 1}\n`, "0000000000 65535 f \n"];
  for (let id = 1; id <= maxId; id += 1) {
    const off = offsetById.get(id);
    rows.push(off !== undefined ? `${String(off).padStart(10, "0")} 00000 n \n` : "0000000000 65535 f \n");
  }
  const footerStr = `${rows.join("")}trailer << /Size ${maxId + 1} /Root ${rootObjId} 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  chunks.push(encoder.encode(footerStr));
  return concatPdfByteArrays(chunks);
}

function formatClassicXrefSubsections(entries: ReadonlyArray<{ objId: number; offset: number }>): string {
  const sorted = [...entries].sort((leftItem, rightItem) => leftItem.objId - rightItem.objId);
  const lines: string[] = ["xref\n"];
  let idx = 0;
  while (idx < sorted.length) {
    let runEnd = idx + 1;
    while (runEnd < sorted.length && sorted[runEnd]!.objId === sorted[runEnd - 1]!.objId + 1) runEnd += 1;
    lines.push(`${sorted[idx]!.objId} ${runEnd - idx}\n`);
    for (let k = idx; k < runEnd; k += 1) {
      lines.push(`${String(sorted[k]!.offset).padStart(10, "0")} 00000 n \n`);
    }
    idx = runEnd;
  }
  return lines.join("");
}

export function appendIncrementalBinaryPdfUpdate(
  originalPdfBytes: Uint8Array,
  records: readonly BinaryPdfObjectSpec[],
  nextSize: number,
  tailInfo: ExtendedPdfTailInfo,
  trailingCommentText = ""
): Uint8Array {
  const encoder = new TextEncoder();
  const lastByte = originalPdfBytes[originalPdfBytes.byteLength - 1];
  const leadBytes = lastByte !== 0x0a && lastByte !== 0x0d ? encoder.encode("\n") : new Uint8Array(0);
  const chunks: Uint8Array[] = [originalPdfBytes, leadBytes];
  let cursor = originalPdfBytes.byteLength + leadBytes.byteLength;
  const xrefEntries: Array<{ objId: number; offset: number }> = [];
  for (const rec of records) {
    xrefEntries.push({ objId: rec.objId, offset: cursor });
    const bin = serializeBinaryPdfObjectRecord(rec, encoder);
    chunks.push(bin);
    cursor += bin.byteLength;
  }
  if (trailingCommentText) {
    const cmtBytes = encoder.encode(trailingCommentText);
    chunks.push(cmtBytes);
    cursor += cmtBytes.byteLength;
  }
  const extraMeta = { infoRef: tailInfo.infoRef, idArrayRaw: tailInfo.idArrayRaw };
  const classicExtra = `${tailInfo.infoRef ? ` /Info ${tailInfo.infoRef}` : ""}${tailInfo.idArrayRaw ? ` /ID ${tailInfo.idArrayRaw}` : ""}`;
  const footerBytes = tailInfo.isXrefStream
    ? buildBinaryXrefStreamSuffixBytes(xrefEntries, nextSize, cursor, tailInfo.rootRef, tailInfo.prevXrefOffset, encoder, extraMeta)
    : encoder.encode(
        `${formatClassicXrefSubsections(xrefEntries)}trailer << /Size ${nextSize} /Root ${tailInfo.rootRef}${classicExtra} /Prev ${tailInfo.prevXrefOffset} >>\nstartxref\n${cursor}\n%%EOF\n`
      );
  chunks.push(footerBytes);
  return concatPdfByteArrays(chunks);
}

export function encodePdfUtf16BeWithBomHex(rawText: string, glyphHexSink?: Set<string>): string {
  const hexParts: string[] = ["FEFF"];
  for (let i = 0; i < rawText.length; i += 1) {
    const codeUnit = rawText.charCodeAt(i);
    if (codeUnit >= 0xd800 && codeUnit <= 0xdbff && i + 1 < rawText.length) {
      const lowUnit = rawText.charCodeAt(i + 1);
      if (lowUnit >= 0xdc00 && lowUnit <= 0xdfff) {
        const pairHex = `${codeUnit.toString(16).toUpperCase().padStart(4, "0")}${lowUnit.toString(16).toUpperCase().padStart(4, "0")}`;
        glyphHexSink?.add(pairHex);
        hexParts.push(pairHex);
        i += 1;
        continue;
      }
    }
    const unitHex = codeUnit.toString(16).toUpperCase().padStart(4, "0");
    if (codeUnit >= 0x20 && codeUnit !== 0xfeff && codeUnit !== 0xffff) {
      glyphHexSink?.add(unitHex);
    }
    hexParts.push(unitHex);
  }
  return `<${hexParts.join("")}>`;
}

function unescapePdfLiteralBytes(literalInner: string): Uint8Array {
  const bytes: number[] = [];
  for (let i = 0; i < literalInner.length; i += 1) {
    const ch = literalInner[i];
    if (ch !== "\\") {
      bytes.push(literalInner.charCodeAt(i) & 0xff);
      continue;
    }
    i += 1;
    if (i >= literalInner.length) break;
    const nxt = literalInner[i];
    if (nxt >= "0" && nxt <= "7") {
      let oct = nxt;
      if (i + 1 < literalInner.length && literalInner[i + 1] >= "0" && literalInner[i + 1] <= "7") oct += literalInner[++i];
      if (i + 1 < literalInner.length && literalInner[i + 1] >= "0" && literalInner[i + 1] <= "7") oct += literalInner[++i];
      bytes.push(Number.parseInt(oct, 8) & 0xff);
    } else if (nxt === "n") bytes.push(0x0a);
    else if (nxt === "r") bytes.push(0x0d);
    else if (nxt === "t") bytes.push(0x09);
    else if (nxt === "b") bytes.push(0x08);
    else if (nxt === "f") bytes.push(0x0c);
    else if (nxt === "\r" || nxt === "\n") {
      if (nxt === "\r" && literalInner[i + 1] === "\n") i += 1;
    } else bytes.push(nxt.charCodeAt(0) & 0xff);
  }
  return Uint8Array.from(bytes);
}

function decodePdfRawBytesToText(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    const units: number[] = [];
    for (let i = 2; i + 1 < bytes.length; i += 2) {
      units.push((bytes[i] << 8) | bytes[i + 1]);
    }
    return String.fromCharCode(...units);
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    const units: number[] = [];
    for (let i = 2; i + 1 < bytes.length; i += 2) {
      units.push(bytes[i] | (bytes[i + 1] << 8));
    }
    return String.fromCharCode(...units);
  }
  return new TextDecoder("latin1").decode(bytes);
}

export function decodePdfDictStringOrNameValue(dictInner: string, keyName: string, graph?: ActivePdfObjectGraph): string | undefined {
  const keyRe = new RegExp(`${keyName}\\b(?![A-Za-z0-9_])\\s*`);
  const hit = keyRe.exec(dictInner);
  if (!hit) return undefined;
  let rest = dictInner.slice(hit.index + hit[0].length).trimStart();
  const refHit = rest.match(/^(\d+)\s+\d+\s+R\b/);
  if (refHit && graph) {
    rest = (graph.scalarById.get(Number.parseInt(refHit[1], 10)) ?? "").trimStart();
  }
  if (rest.startsWith("<") && !rest.startsWith("<<")) {
    const closeIdx = rest.indexOf(">");
    if (closeIdx < 0) return undefined;
    let cleanHex = rest.slice(1, closeIdx).replace(/\s+/g, "");
    if (cleanHex.length % 2 === 1) cleanHex += "0";
    const bytes = new Uint8Array(cleanHex.length / 2);
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Number.parseInt(cleanHex.slice(i * 2, i * 2 + 2), 16) || 0;
    }
    return decodePdfRawBytesToText(bytes);
  }
  if (rest.startsWith("(")) {
    let depth = 0;
    let endIdx = -1;
    for (let i = 0; i < rest.length; i += 1) {
      if (rest[i] === "\\") { i += 1; continue; }
      if (rest[i] === "(") depth += 1;
      else if (rest[i] === ")") {
        depth -= 1;
        if (depth === 0) { endIdx = i; break; }
      }
    }
    if (endIdx > 0) return decodePdfRawBytesToText(unescapePdfLiteralBytes(rest.slice(1, endIdx)));
  }
  const nameHit = rest.match(/^\/([^\s/<>[\]()]+)/);
  if (nameHit) return nameHit[1] === "Off" ? "" : nameHit[1];
  return undefined;
}

function readRefIdsFromKey(dictInner: string, keyName: string, graph: ActivePdfObjectGraph): number[] {
  let body = "";
  const arrHit = dictInner.match(new RegExp(`${keyName}\\b(?![A-Za-z0-9_])\\s*\\[([^\\]]*)\\]`));
  if (arrHit) {
    body = arrHit[1];
  } else {
    const refHit = dictInner.match(new RegExp(`${keyName}\\b(?![A-Za-z0-9_])\\s+(\\d+)\\s+\\d+\\s+R\\b`));
    if (refHit) {
      const targetId = Number.parseInt(refHit[1], 10);
      const scalarVal = graph.scalarById.get(targetId) ?? "";
      const bracket = scalarVal.match(/\[([^\]]*)\]/);
      body = bracket ? bracket[1] : `${targetId} 0 R`;
    }
  }
  const ids: number[] = [];
  for (const mItem of body.matchAll(/(\d+)\s+\d+\s+R\b/g)) {
    const parsed = Number.parseInt(mItem[1], 10);
    if (Number.isFinite(parsed)) ids.push(parsed);
  }
  return ids;
}

interface ResolvedPdfFieldMeta {
  objId: number;
  parentFieldObjId?: number;
  fieldName: string;
  fieldValue: string;
  fieldType: string;
  rect?: [number, number, number, number];
  pageObjId?: number;
}

function parseRectFourNums(dictInner: string, graph: ActivePdfObjectGraph): [number, number, number, number] | undefined {
  let rectRaw = dictInner.match(/\/Rect\s*\[([^\]]+)\]/)?.[1] ?? "";
  if (!rectRaw) {
    const refHit = dictInner.match(/\/Rect\s+(\d+)\s+\d+\s+R\b/);
    if (refHit) rectRaw = (graph.scalarById.get(Number.parseInt(refHit[1], 10)) ?? "").replace(/[[\]]/g, "");
  }
  if (!rectRaw) return undefined;
  const nums = rectRaw.trim().split(/\s+/).map((tok) => Number.parseFloat(tok));
  if (nums.length < 4 || !nums.slice(0, 4).every(Number.isFinite)) return undefined;
  return [nums[0], nums[1], nums[2], nums[3]];
}

function walkAcroFormFieldTree(
  fieldId: number,
  graph: ActivePdfObjectGraph,
  inherited: { prefix: string; ft: string; val: string; parentId?: number },
  visited: Set<number>,
  sink: Map<number, ResolvedPdfFieldMeta>
): void {
  if (visited.has(fieldId) || visited.size > 2048) return;
  visited.add(fieldId);
  const dict = graph.objDictById.get(fieldId);
  if (!dict) return;
  const ownT = decodePdfDictStringOrNameValue(dict, "/T", graph)?.trim() ?? "";
  const fullT = inherited.prefix && ownT ? `${inherited.prefix}.${ownT}` : (ownT || inherited.prefix);
  const ownFT = dict.match(/\/FT\s*\/([A-Za-z]+)/)?.[1] ?? inherited.ft;
  const ownVal = decodePdfDictStringOrNameValue(dict, "/V", graph) ?? inherited.val;
  const kids = readRefIdsFromKey(dict, "/Kids", graph);
  const rect = parseRectFourNums(dict, graph);
  const pRef = dict.match(/\/P\s+(\d+)\s+\d+\s+R\b/);
  if (rect || kids.length === 0 || /\/Subtype\s*\/Widget\b/.test(dict)) {
    sink.set(fieldId, {
      objId: fieldId,
      parentFieldObjId: ownT ? undefined : inherited.parentId,
      fieldName: fullT || `Field_${fieldId}`,
      fieldValue: ownVal,
      fieldType: ownFT || "Tx",
      rect,
      pageObjId: pRef ? Number.parseInt(pRef[1], 10) : undefined
    });
  }
  for (const kidId of kids) {
    walkAcroFormFieldTree(kidId, graph, { prefix: fullT, ft: ownFT, val: ownVal, parentId: fieldId }, visited, sink);
  }
}

function mapPdfRectToCanvasStrokePoints(
  rect: readonly [number, number, number, number],
  pageBox: PdfBoxTuple,
  origRotDeg: number
): { points: Array<{ x: number; y: number }>; basisSideways?: boolean } {
  const [boxLlx, boxLly, boxUrx, boxUry] = pageBox;
  const boxW = Math.max(1, boxUrx - boxLlx);
  const boxH = Math.max(1, boxUry - boxLly);
  const normRot = (((origRotDeg % 360) + 360) % 360);
  const isSideways = normRot === 90 || normRot === 270;
  const visSize = resolvePdfVisualPageSizePt(pageBox, normRot);
  const canvasW = isSideways ? PDF_CANVAS_H_PX : PDF_CANVAS_W_PX;
  const canvasH = isSideways ? PDF_CANVAS_W_PX : PDF_CANVAS_H_PX;
  const minX = Math.min(rect[0], rect[2]) - boxLlx;
  const maxX = Math.max(rect[0], rect[2]) - boxLlx;
  const minY = Math.min(rect[1], rect[3]) - boxLly;
  const maxY = Math.max(rect[1], rect[3]) - boxLly;
  const scaleX = canvasW / Math.max(1, isSideways ? visSize.widthPt : boxW);
  const scaleY = canvasH / Math.max(1, isSideways ? visSize.heightPt : boxH);
  const px0 = Math.round(Math.max(0, Math.min(canvasW, minX * scaleX)));
  const px1 = Math.round(Math.max(px0 + 24, Math.min(canvasW, maxX * scaleX)));
  const py0 = Math.round(Math.max(0, Math.min(canvasH, (boxH - maxY) * scaleY)));
  const py1 = Math.round(Math.max(py0 + 18, Math.min(canvasH, (boxH - minY) * scaleY)));
  return { points: [{ x: px0, y: py0 }, { x: px1, y: py1 }], ...(isSideways ? { basisSideways: true } : {}) };
}

function collectCatalogAcroFormFieldIds(graph: ActivePdfObjectGraph): number[] {
  const rootId = Number.parseInt(graph.tailInfo?.rootRef.match(/^(\d+)/)?.[1] ?? "", 10);
  const catalogDict = Number.isFinite(rootId) ? graph.objDictById.get(rootId) : undefined;
  if (!catalogDict) return [];
  const inlineHit = /\/AcroForm\s*<</.exec(catalogDict);
  if (inlineHit) {
    const bal = readBalancedDictInner(catalogDict, inlineHit.index + inlineHit[0].length - 2);
    return bal ? readRefIdsFromKey(bal.inner, "/Fields", graph) : [];
  }
  const refHit = catalogDict.match(/\/AcroForm\s+(\d+)\s+\d+\s+R\b/);
  if (!refHit) return [];
  const acroDict = graph.objDictById.get(Number.parseInt(refHit[1], 10)) ?? "";
  return acroDict ? readRefIdsFromKey(acroDict, "/Fields", graph) : [];
}

export function collectOrigPageImportedAnnotIds(pageDictInner: string, graph: ActivePdfObjectGraph): Set<number> {
  const result = new Set<number>();
  for (const annotId of readRefIdsFromKey(pageDictInner, "/Annots", graph)) {
    const annotDict = graph.objDictById.get(annotId) ?? "";
    if (/\/Subtype\s*\/(?:Widget|Text|FreeText|Highlight|Underline|StrikeOut|Square)\b/.test(annotDict)) {
      result.add(annotId);
    }
  }
  return result;
}

function tryExtractNativeNonWidgetAnnotRecord(
  annotId: number,
  annotDict: string,
  pageDictInner: string,
  graph: ActivePdfObjectGraph
): ExtractedAcroFormWidgetRecord | null {
  const subMatch = annotDict.match(/\/Subtype\s*\/(Text|FreeText|Highlight|Underline|StrikeOut|Square)\b/);
  if (!subMatch) return null;
  const subKind = subMatch[1]!;
  const rect = parseRectFourNums(annotDict, graph) ?? [72, 680, 220, 706];
  const pageBox = resolveEffectiveOrigPageBox(pageDictInner, graph.objDictById);
  const origRot = resolveEffectiveOrigPageRotateDeg(pageDictInner, graph.objDictById);
  const mapped = mapPdfRectToCanvasStrokePoints(rect, pageBox, origRot);
  const contents = decodePdfDictStringOrNameValue(annotDict, "/Contents", graph)?.trim() || subKind;
  const toolMap: Record<string, ExtractedAcroFormWidgetRecord["tool"]> = {
    Text: "note", FreeText: "freetext", Highlight: "highlight",
    Underline: "underline", StrikeOut: "strikeout", Square: "rect"
  };
  const tool = toolMap[subKind] ?? "note";
  return {
    tool,
    origFieldObjId: annotId,
    origPdfRect: rect,
    points: tool === "note" || tool === "freetext" ? [mapped.points[0]!] : mapped.points,
    ...(mapped.basisSideways ? { basisSideways: true } : {}),
    labelText: contents,
    ...(tool === "freetext" ? { freeText: contents, fontSizePt: 12 } : {})
  };
}

export function extractPdfAcroFormWidgetsByPage(pdfBytes: Uint8Array): Map<number, ExtractedAcroFormWidgetRecord[]> {
  const byPage = new Map<number, ExtractedAcroFormWidgetRecord[]>();
  const graph = inspectPdfObjectGraph(pdfBytes);
  const pageList = graph.tailInfo?.pageObjects ?? [];
  if (pageList.length === 0) return byPage;

  const fieldMap = new Map<number, ResolvedPdfFieldMeta>();
  const visited = new Set<number>();
  for (const rootFieldId of collectCatalogAcroFormFieldIds(graph)) {
    walkAcroFormFieldTree(rootFieldId, graph, { prefix: "", ft: "Tx", val: "" }, visited, fieldMap);
  }
  const pageIdxByObjId = new Map<number, number>();
  pageList.forEach((pgObj, idx) => pageIdxByObjId.set(pgObj.objId, idx));
  const placedIds = new Set<number>();

  pageList.forEach((pgObj, pageIdx) => {
    for (const annotId of readRefIdsFromKey(pgObj.dictInner, "/Annots", graph)) {
      const annotDict = graph.objDictById.get(annotId) ?? "";
      if (!fieldMap.has(annotId) && /\/Subtype\s*\/Widget\b/.test(annotDict)) {
        walkAcroFormFieldTree(annotId, graph, { prefix: "", ft: "Tx", val: "" }, visited, fieldMap);
      }
      const meta = fieldMap.get(annotId);
      if (meta) {
        placedIds.add(annotId);
        appendWidgetToPageMap(byPage, pageIdx, pgObj.dictInner, graph, meta);
        continue;
      }
      const nonWidget = tryExtractNativeNonWidgetAnnotRecord(annotId, annotDict, pgObj.dictInner, graph);
      if (nonWidget) {
        const list = byPage.get(pageIdx) ?? [];
        list.push(nonWidget);
        byPage.set(pageIdx, list);
      }
    }
  });
  for (const [fId, meta] of fieldMap.entries()) {
    if (placedIds.has(fId) || !meta.rect) continue;
    const pIdx = meta.pageObjId !== undefined ? (pageIdxByObjId.get(meta.pageObjId) ?? 0) : 0;
    const pgDict = pageList[pIdx]?.dictInner ?? "";
    appendWidgetToPageMap(byPage, pIdx, pgDict, graph, meta);
  }
  return byPage;
}

function appendWidgetToPageMap(
  byPage: Map<number, ExtractedAcroFormWidgetRecord[]>,
  pageIdx: number,
  pageDictInner: string,
  graph: ActivePdfObjectGraph,
  meta: ResolvedPdfFieldMeta
): void {
  const effectiveRect: [number, number, number, number] = meta.rect ?? [72, 680, 252, 706];
  const pageBox = resolveEffectiveOrigPageBox(pageDictInner, graph.objDictById);
  const origRot = resolveEffectiveOrigPageRotateDeg(pageDictInner, graph.objDictById);
  const mapped = mapPdfRectToCanvasStrokePoints(effectiveRect, pageBox, origRot);
  const display = `${meta.fieldName}: ${meta.fieldValue}`;
  const list = byPage.get(pageIdx) ?? [];
  list.push({
    tool: "freetext",
    subVariant: "form_field",
    formFieldKey: meta.fieldName,
    formFieldValue: meta.fieldValue,
    formFieldType: meta.fieldType,
    origFieldObjId: meta.objId,
    origParentFieldObjId: meta.parentFieldObjId,
    origPdfRect: effectiveRect,
    points: mapped.points,
    ...(mapped.basisSideways ? { basisSideways: true } : {}),
    freeText: display,
    labelText: display,
    fontSizePt: 12,
    colorHex: "#0f172a",
    fillColorHex: "#f8fafc",
    borderColorHex: "#2563eb",
    borderStyle: "solid",
    lineWidth: 1.5
  });
  byPage.set(pageIdx, list);
}

export function mapCanvasPointsToPdfUserRect(
  points: ReadonlyArray<{ x: number; y: number }>,
  basisSideways: boolean | undefined,
  pageBox: PdfBoxTuple
): [number, number, number, number] {
  const [boxLlx, boxLly, boxUrx, boxUry] = pageBox;
  const boxW = Math.max(1, boxUrx - boxLlx);
  const boxH = Math.max(1, boxUry - boxLly);
  const denomW = basisSideways ? PDF_CANVAS_H_PX : PDF_CANVAS_W_PX;
  const denomH = basisSideways ? PDF_CANVAS_W_PX : PDF_CANVAS_H_PX;
  const pt0 = points[0] ?? { x: 96, y: 160 };
  const pt1 = points.length > 1 ? points[points.length - 1]! : { x: pt0.x + 210, y: pt0.y + 34 };
  const xMin = boxLlx + (Math.min(pt0.x, pt1.x) / denomW) * boxW;
  const xMax = boxLlx + (Math.max(pt0.x + 24, pt1.x) / denomW) * boxW;
  const yTop = boxUry - (Math.min(pt0.y, pt1.y) / denomH) * boxH;
  const yBot = boxUry - (Math.max(pt0.y + 18, pt1.y) / denomH) * boxH;
  return [
    Number(Math.min(xMin, xMax).toFixed(2)),
    Number(Math.min(yTop, yBot).toFixed(2)),
    Number(Math.max(xMin, xMax).toFixed(2)),
    Number(Math.max(yTop, yBot).toFixed(2))
  ];
}

export function buildWidgetNormalAppearanceSpec(
  apObjId: number,
  rect: readonly [number, number, number, number],
  fieldValue: string,
  f1ObjId: number,
  f2ObjId: number,
  glyphHexSink: Set<string>,
  encoder: TextEncoder
): BinaryPdfObjectSpec {
  const widthPt = Math.max(24, Number(Math.abs(rect[2] - rect[0]).toFixed(2)));
  const heightPt = Math.max(14, Number(Math.abs(rect[3] - rect[1]).toFixed(2)));
  const fontSize = Math.min(12, Math.max(8, Math.floor(heightPt * 0.58)));
  const baselineY = Number(Math.max(3, (heightPt - fontSize) * 0.42).toFixed(2));
  const isAscii = /^[\x20-\x7E]*$/.test(fieldValue);
  const safeAscii = fieldValue.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
  const textCmd = fieldValue
    ? isAscii
      ? `BT /WoF1 ${fontSize} Tf 0.06 0.09 0.16 rg 4 ${baselineY} Td (${safeAscii}) Tj ET`
      : `BT /WoF2 ${fontSize} Tf 0.06 0.09 0.16 rg 4 ${baselineY} Td ${encodePdfUtf16BeWithBomHex(fieldValue, glyphHexSink).replace(/^<FEFF/, "<")} Tj ET`
    : "";
  const streamText = [
    `0.97 0.98 0.99 rg 0.15 0.39 0.92 RG 0.8 w 0.5 0.5 ${(widthPt - 1).toFixed(2)} ${(heightPt - 1).toFixed(2)} re B`,
    `/Tx BMC q 1 1 ${(widthPt - 2).toFixed(2)} ${(heightPt - 2).toFixed(2)} re W n ${textCmd} Q EMC`
  ].join("\n");
  return {
    objId: apObjId,
    dictInnerText: `/Type /XObject /Subtype /Form /FormType 1 /BBox [0 0 ${widthPt} ${heightPt}] /Resources << /Font << /WoF1 ${f1ObjId} 0 R /WoF2 ${f2ObjId} 0 R >> >>`,
    streamBytes: encoder.encode(streamText)
  };
}

export function stripPdfDictKeyEntry(dictInner: string, keyName: string): string {
  const inlineDictRe = new RegExp(`${keyName}\\b(?![A-Za-z0-9_])\\s*<<`);
  let current = dictInner;
  for (let guard = 0; guard < 4; guard += 1) {
    const inlineHit = inlineDictRe.exec(current);
    if (!inlineHit) break;
    const bal = readBalancedDictInner(current, inlineHit.index + inlineHit[0].length - 2);
    if (!bal) break;
    current = `${current.slice(0, inlineHit.index)} ${current.slice(bal.endOffset)}`;
  }
  return current
    .replace(new RegExp(`${keyName}\\b(?![A-Za-z0-9_])\\s*(?:\\[[^\\]]*\\]|<[^>]*>|\\([^()\\\\]*(?:\\\\.[^()\\\\]*)*\\)|\\d+\\s+\\d+\\s+R|\\/[^\\s/<>[\\]()]+|true|false|-?\\d+(?:\\.\\d+)?)`, "g"), " ")
    .replace(/\s+/g, " ")
    .trim();
}
