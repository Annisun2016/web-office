import { buildCfbfArchive, isCfbfSignature, parseCfbfArchive } from "./Ole2CfbfCodec";
import {
  convertLegacyDocRawTextToHtml,
  decodeBiff8RkNumber,
  decompileBiff8FormulaRpn,
  scanEmbeddedImagesFromStream,
  type ExtractedBinaryImage
} from "./LegacyOfficeDeepRecordHelpers";
import {
  parseBiff8ArrayAndExternRecords,
  parseEquation3MtefBytes,
  parseLegacyWordArtFromEscher
} from "./LegacyOfficeLongtailCodec";

export interface LegacyDocParseResult {
  readonly paragraphs: readonly string[];
  readonly html: string;
  readonly embeddedImages: readonly ExtractedBinaryImage[];
}

export interface LegacyXlsSheetResult {
  readonly sheetName: string;
  readonly cells: Readonly<Record<string, string>>;
  readonly merges: readonly string[];
  readonly colWidths?: Readonly<Record<number, number>>;
  readonly freezeRow?: number;
  readonly freezeCol?: number;
}

export interface LegacyPptSlideResult {
  readonly slideIndex: number;
  readonly texts: readonly string[];
  readonly notes?: string;
  readonly embeddedImages?: readonly ExtractedBinaryImage[];
}

function readU16(bytes: Uint8Array, off: number): number {
  return bytes[off] | (bytes[off + 1] << 8);
}

function readU32(bytes: Uint8Array, off: number): number {
  return (bytes[off] | (bytes[off + 1] << 8) | (bytes[off + 2] << 16) | (bytes[off + 3] << 24)) >>> 0;
}

function parsePieceTableText(wordDoc: Uint8Array, tableStream: Uint8Array, fcClx: number, lcbClx: number): string {
  let pos = fcClx;
  const end = Math.min(tableStream.length, fcClx + lcbClx);
  while (pos < end && tableStream[pos] === 0x01) {
    const grpLen = readU16(tableStream, pos + 1);
    pos += 3 + grpLen;
  }
  if (pos >= end || tableStream[pos] !== 0x02) return "";
  const pcdtLen = readU32(tableStream, pos + 1);
  const plcStart = pos + 5;
  const pieceCount = Math.floor((pcdtLen - 4) / 12);
  if (pieceCount <= 0) return "";
  const cpArray: number[] = [];
  for (let i = 0; i <= pieceCount; i += 1) cpArray.push(readU32(tableStream, plcStart + i * 4));
  const pcdBase = plcStart + (pieceCount + 1) * 4;
  let out = "";
  for (let i = 0; i < pieceCount; i += 1) {
    const charCount = Math.max(0, cpArray[i + 1] - cpArray[i]);
    const fcRaw = readU32(tableStream, pcdBase + i * 8 + 2);
    const isCompressedAnsi = (fcRaw & 0x40000000) !== 0;
    const byteOffset = isCompressedAnsi ? (fcRaw & 0x3fffffff) >>> 1 : (fcRaw & 0x3fffffff);
    if (isCompressedAnsi) {
      for (let k = 0; k < charCount && byteOffset + k < wordDoc.length; k += 1) {
        out += String.fromCharCode(wordDoc[byteOffset + k]);
      }
    } else {
      for (let k = 0; k < charCount && byteOffset + k * 2 + 1 < wordDoc.length; k += 1) {
        out += String.fromCharCode(readU16(wordDoc, byteOffset + k * 2));
      }
    }
  }
  return out;
}

function encodeBinaryImageToDataUrl(img: ExtractedBinaryImage): string {
  let bin = "";
  for (let i = 0; i < img.bytes.length; i += 1) bin += String.fromCharCode(img.bytes[i]);
  const b64 = typeof btoa === "function" ? btoa(bin) : "";
  return `data:${img.mimeType};base64,${b64}`;
}

/** B-02: 解析旧版 Word 97-2003 (.doc) FIB + Clx Piece Table 文本段落。 */
export function parseLegacyDocBytes(bytes: Uint8Array): LegacyDocParseResult {
  if (!isCfbfSignature(bytes)) throw new Error(".doc 解析失败：非有效 OLE2 复合文档");
  const archive = parseCfbfArchive(bytes);
  const wordDoc = archive.streams.get("WordDocument");
  if (!wordDoc || wordDoc.length < 0x1aa) throw new Error(".doc 解析失败：缺少 WordDocument 流或 FIB 截断");
  const flags = readU16(wordDoc, 0x000a);
  const tableName = (flags & 0x0200) !== 0 ? "1Table" : "0Table";
  const tableStream = archive.streams.get(tableName) ?? new Uint8Array(0);
  const fcClx = readU32(wordDoc, 0x01a2);
  const lcbClx = readU32(wordDoc, 0x01a6);
  const rawText = parsePieceTableText(wordDoc, tableStream, fcClx, lcbClx);
  const { paragraphs, html: baseHtml } = convertLegacyDocRawTextToHtml(rawText);
  const dataStream = archive.streams.get("Data");
  const embeddedImages = dataStream ? scanEmbeddedImagesFromStream(dataStream) : [];
  const eqStream = archive.streams.get("Equation Native");
  const eqHtml = eqStream ? parseEquation3MtefBytes(eqStream).mathMl : "";
  const wordArtHtml = dataStream
    ? parseLegacyWordArtFromEscher(dataStream).map((wa) => `<p data-wo-wordart="1">${wa.text}</p>`).join("")
    : "";
  const imagesHtml = embeddedImages
    .map((img, idx) => `<p><img src="${encodeBinaryImageToDataUrl(img)}" alt="legacy-doc-img-${idx + 1}" style="max-width:100%;height:auto;"/></p>`)
    .join("");
  const html = `${baseHtml}${imagesHtml}${eqHtml}${wordArtHtml}`;
  return { paragraphs, html, embeddedImages };
}

function colIdxToRef(col: number, row: number): string {
  let n = col + 1;
  let letters = "";
  while (n > 0) {
    const r = (n - 1) % 26;
    letters = String.fromCharCode(65 + r) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return `${letters}${row + 1}`;
}

function parseBiff8SstRecord(payload: Uint8Array): string[] {
  if (payload.length < 8) return [];
  const uniqueCount = readU32(payload, 4);
  const strings: string[] = [];
  let off = 8;
  for (let i = 0; i < uniqueCount && off + 3 <= payload.length; i += 1) {
    const charCount = readU16(payload, off);
    const flags = payload[off + 2];
    off += 3;
    const isUtf16 = (flags & 0x01) !== 0;
    let str = "";
    if (isUtf16) {
      for (let k = 0; k < charCount && off + 1 < payload.length; k += 1, off += 2) str += String.fromCharCode(readU16(payload, off));
    } else {
      for (let k = 0; k < charCount && off < payload.length; k += 1, off += 1) str += String.fromCharCode(payload[off]);
    }
    strings.push(str);
  }
  return strings;
}

function applyExtendedBiff8Record(
  recId: number,
  payload: Uint8Array,
  curSheet: { sheetName: string; cells: Record<string, string>; merges: string[]; colWidths: Record<number, number>; freezeRow?: number; freezeCol?: number }
): void {
  if (recId === 0x027e && payload.length >= 10) {
    curSheet.cells[colIdxToRef(readU16(payload, 2), readU16(payload, 0))] = String(decodeBiff8RkNumber(readU32(payload, 6)));
  } else if (recId === 0x00bd && payload.length >= 6) {
    const row = readU16(payload, 0);
    const firstCol = readU16(payload, 2);
    const count = Math.floor((payload.length - 6) / 6);
    for (let i = 0; i < count; i += 1) {
      curSheet.cells[colIdxToRef(firstCol + i, row)] = String(decodeBiff8RkNumber(readU32(payload, 4 + i * 6 + 2)));
    }
  } else if (recId === 0x0006 && payload.length >= 22) {
    const rpnLen = readU16(payload, 20);
    const formula = decompileBiff8FormulaRpn(payload.subarray(22, Math.min(payload.length, 22 + rpnLen)));
    if (formula) curSheet.cells[colIdxToRef(readU16(payload, 2), readU16(payload, 0))] = formula;
  } else if (recId === 0x007d && payload.length >= 6) {
    const firstCol = readU16(payload, 0); const lastCol = readU16(payload, 2);
    const widthPx = Math.round((readU16(payload, 4) / 256) * 8);
    for (let c = firstCol; c <= Math.min(lastCol, firstCol + 64); c += 1) curSheet.colWidths[c] = widthPx;
  } else if (recId === 0x0041 && payload.length >= 4) {
    curSheet.freezeCol = readU16(payload, 0);
    curSheet.freezeRow = readU16(payload, 2);
  }
}

function readBiff8BoundSheetName(payload: Uint8Array, fallbackIndex: number): string {
  const len = payload[6];
  const isUtf16 = (payload[7] & 0x01) !== 0;
  let sheetName = "";
  for (let k = 0; k < len; k += 1) {
    sheetName += String.fromCharCode(isUtf16 ? readU16(payload, 8 + k * 2) : payload[8 + k]);
  }
  return sheetName || `Sheet${fallbackIndex}`;
}

/** B-03 / P1-02: 解析旧版 Excel 97-2003 (.xls) BIFF8 记录流（含 RK/MULRK/FORMULA RPN/COLINFO/PANE）。 */
export function parseLegacyXlsBiff8Bytes(bytes: Uint8Array): LegacyXlsSheetResult[] {
  if (!isCfbfSignature(bytes)) throw new Error(".xls 解析失败：非有效 OLE2 复合文档");
  const archive = parseCfbfArchive(bytes);
  const wb = archive.streams.get("Workbook") ?? archive.streams.get("Book");
  if (!wb) throw new Error(".xls 解析失败：缺少 Workbook 流");
  const sheetNames: string[] = [];
  let sst: string[] = [];
  const sheets: Array<{ sheetName: string; cells: Record<string, string>; merges: string[]; colWidths: Record<number, number>; freezeRow?: number; freezeCol?: number }> = [];
  let curSheet: typeof sheets[number] | null = null;
  const view = new DataView(wb.buffer, wb.byteOffset, wb.byteLength);
  let pos = 0;
  while (pos + 4 <= wb.length) {
    const recId = readU16(wb, pos);
    const recLen = readU16(wb, pos + 2);
    const payload = wb.subarray(pos + 4, Math.min(wb.length, pos + 4 + recLen));
    pos += 4 + recLen;
    if (recId === 0x0085 && payload.length >= 8) {
      sheetNames.push(readBiff8BoundSheetName(payload, sheetNames.length + 1));
    } else if (recId === 0x00fc) {
      const sstParts: Uint8Array[] = [payload];
      while (pos + 4 <= wb.length && readU16(wb, pos) === 0x003c) {
        const contLen = readU16(wb, pos + 2);
        sstParts.push(wb.subarray(pos + 4, Math.min(wb.length, pos + 4 + contLen)));
        pos += 4 + contLen;
      }
      const combinedSst = new Uint8Array(sstParts.reduce((acc, part) => acc + part.length, 0));
      let sstOff = 0;
      for (const part of sstParts) { combinedSst.set(part, sstOff); sstOff += part.length; }
      sst = parseBiff8SstRecord(combinedSst);
    } else if (recId === 0x0809 && payload.length >= 4 && readU16(payload, 2) === 0x0010) {
      curSheet = { sheetName: sheetNames[sheets.length] ?? `Sheet${sheets.length + 1}`, cells: {}, merges: [], colWidths: {} };
      sheets.push(curSheet);
    } else if (curSheet && recId === 0x00fd && payload.length >= 10) {
      curSheet.cells[colIdxToRef(readU16(payload, 2), readU16(payload, 0))] = sst[readU32(payload, 6)] ?? "";
    } else if (curSheet && recId === 0x0203 && payload.length >= 14) {
      curSheet.cells[colIdxToRef(readU16(payload, 2), readU16(payload, 0))] = String(view.getFloat64(payload.byteOffset - wb.byteOffset + 6, true));
    } else if (curSheet && recId === 0x00e5 && payload.length >= 2) {
      const cnt = readU16(payload, 0);
      for (let i = 0; i < cnt && 2 + (i + 1) * 8 <= payload.length; i += 1) {
        const base = 2 + i * 8;
        curSheet.merges.push(`${colIdxToRef(readU16(payload, base + 4), readU16(payload, base))}:${colIdxToRef(readU16(payload, base + 6), readU16(payload, base + 2))}`);
      }
    } else if (curSheet) {
      applyExtendedBiff8Record(recId, payload, curSheet);
    }
  }
  if (sheets.length > 0) {
    const { arrayFormulas } = parseBiff8ArrayAndExternRecords(wb);
    for (const af of arrayFormulas) {
      const topLeft = af.rangeRef.split(":")[0];
      if (topLeft && !sheets[0].cells[topLeft]) sheets[0].cells[topLeft] = af.formula;
    }
  }
  return sheets;
}

function makeBiff8Record(recId: number, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(4 + payload.length);
  out[0] = recId & 0xff;
  out[1] = (recId >>> 8) & 0xff;
  out[2] = payload.length & 0xff;
  out[3] = (payload.length >>> 8) & 0xff;
  out.set(payload, 4);
  return out;
}

function parseA1Coord(ref: string): { row: number; col: number } | null {
  const m = ref.trim().toUpperCase().match(/^([A-Z]+)(\d+)$/);
  if (!m) return null;
  let col = 0;
  for (let i = 0; i < m[1].length; i += 1) col = col * 26 + (m[1].charCodeAt(i) - 64);
  return { row: Number.parseInt(m[2], 10) - 1, col: col - 1 };
}

const BIFF8_MAX_RECORD_PAYLOAD = 8224;

function encodeBiff8SstStringEntry(rawStr: string): number[] {
  const bytes: number[] = [rawStr.length & 0xff, (rawStr.length >>> 8) & 0xff, 1];
  for (let i = 0; i < rawStr.length; i += 1) {
    const code = rawStr.charCodeAt(i);
    bytes.push(code & 0xff, (code >>> 8) & 0xff);
  }
  return bytes;
}

function buildBiff8SstTable(cells: Readonly<Record<string, string>>): {
  sstRecord: Uint8Array;
  strIndex: Map<string, number>;
} {
  const strList: string[] = [];
  const strIndex = new Map<string, number>();
  for (const val of Object.values(cells)) {
    if (val !== "" && Number.isNaN(Number(val)) && !strIndex.has(val)) {
      strIndex.set(val, strList.length);
      strList.push(val);
    }
  }
  const records: Uint8Array[] = [];
  let currentBytes: number[] = [
    strList.length & 0xff, (strList.length >>> 8) & 0xff, (strList.length >>> 16) & 0xff, (strList.length >>> 24) & 0xff,
    strList.length & 0xff, (strList.length >>> 8) & 0xff, (strList.length >>> 16) & 0xff, (strList.length >>> 24) & 0xff
  ];
  for (const itemStr of strList) {
    const entryBytes = encodeBiff8SstStringEntry(itemStr);
    if (currentBytes.length > 0 && currentBytes.length + entryBytes.length > BIFF8_MAX_RECORD_PAYLOAD) {
      records.push(makeBiff8Record(records.length === 0 ? 0x00fc : 0x003c, Uint8Array.from(currentBytes)));
      currentBytes = [];
    }
    currentBytes.push(...entryBytes);
  }
  records.push(makeBiff8Record(records.length === 0 ? 0x00fc : 0x003c, Uint8Array.from(currentBytes)));
  const merged = new Uint8Array(records.reduce((acc, rec) => acc + rec.length, 0));
  let offset = 0;
  for (const rec of records) { merged.set(rec, offset); offset += rec.length; }
  return { sstRecord: merged, strIndex };
}

function buildBiff8BoundSheetRecord(sheetName: string, bofByteOffset: number): Uint8Array {
  const safeName = (sheetName || "Sheet1").slice(0, 31);
  let hasWideChar = false;
  for (let i = 0; i < safeName.length; i += 1) {
    if (safeName.charCodeAt(i) > 0xff) {
      hasWideChar = true;
      break;
    }
  }
  const nameByteLen = hasWideChar ? safeName.length * 2 : safeName.length;
  const bsPayload = new Uint8Array(8 + nameByteLen);
  const dv = new DataView(bsPayload.buffer);
  dv.setUint32(0, bofByteOffset, true);
  bsPayload[6] = safeName.length;
  bsPayload[7] = hasWideChar ? 0x01 : 0x00;
  for (let i = 0; i < safeName.length; i += 1) {
    const code = safeName.charCodeAt(i);
    if (hasWideChar) {
      bsPayload[8 + i * 2] = code & 0xff;
      bsPayload[8 + i * 2 + 1] = (code >>> 8) & 0xff;
    } else {
      bsPayload[8 + i] = code & 0xff;
    }
  }
  return makeBiff8Record(0x0085, bsPayload);
}

export interface LegacyXlsExportSheetInput {
  readonly sheetName: string;
  readonly cells: Readonly<Record<string, string>>;
  readonly merges?: Readonly<Record<string, { readonly rowSpan: number; readonly colSpan: number }>>;
  readonly colWidths?: Readonly<Record<number, number>>;
}

function buildBiff8ColInfoRecords(colWidths?: Readonly<Record<number, number>>): Uint8Array[] {
  if (!colWidths) return [];
  const out: Uint8Array[] = [];
  for (const [colKey, widthPx] of Object.entries(colWidths)) {
    const colIdx = Number.parseInt(colKey, 10);
    if (!Number.isFinite(colIdx) || colIdx < 0 || !Number.isFinite(widthPx) || widthPx <= 0) continue;
    const buf = new Uint8Array(12);
    const dv = new DataView(buf.buffer);
    dv.setUint16(0, colIdx, true);
    dv.setUint16(2, colIdx, true);
    dv.setUint16(4, Math.max(256, Math.min(65280, Math.round((widthPx / 8) * 256))), true);
    out.push(makeBiff8Record(0x007d, buf));
  }
  return out;
}

function buildBiff8MergedCellsRecord(
  merges?: Readonly<Record<string, { readonly rowSpan: number; readonly colSpan: number }>>
): Uint8Array | null {
  if (!merges) return null;
  const entries: Array<[number, number, number, number]> = [];
  for (const [anchor, span] of Object.entries(merges)) {
    const pos = parseA1Coord(anchor);
    if (!pos) continue;
    const r2 = pos.row + Math.max(1, span.rowSpan) - 1;
    const c2 = pos.col + Math.max(1, span.colSpan) - 1;
    if (r2 > pos.row || c2 > pos.col) entries.push([pos.row, r2, pos.col, c2]);
  }
  if (entries.length === 0) return null;
  const buf = new Uint8Array(2 + entries.length * 8);
  const dv = new DataView(buf.buffer);
  dv.setUint16(0, entries.length, true);
  entries.forEach(([r1, r2, c1, c2], idx) => {
    const base = 2 + idx * 8;
    dv.setUint16(base, r1, true);
    dv.setUint16(base + 2, r2, true);
    dv.setUint16(base + 4, c1, true);
    dv.setUint16(base + 6, c2, true);
  });
  return makeBiff8Record(0x00e5, buf);
}

function buildBiff8SingleSheetSubstream(
  sheet: LegacyXlsExportSheetInput,
  strIndex: ReadonlyMap<string, number>,
  eofRec: Uint8Array
): Uint8Array {
  const shBof = new Uint8Array(16);
  shBof[1] = 0x06; shBof[2] = 0x10;
  const subRecs: Uint8Array[] = [makeBiff8Record(0x0809, shBof), ...buildBiff8ColInfoRecords(sheet.colWidths)];
  for (const [ref, val] of Object.entries(sheet.cells)) {
    const pos = parseA1Coord(ref);
    if (!pos) continue;
    const numVal = Number(val);
    if (val !== "" && Number.isFinite(numVal)) {
      const numBuf = new Uint8Array(14);
      const dv = new DataView(numBuf.buffer);
      dv.setUint16(0, pos.row, true); dv.setUint16(2, pos.col, true); dv.setFloat64(6, numVal, true);
      subRecs.push(makeBiff8Record(0x0203, numBuf));
    } else if (strIndex.has(val)) {
      const strBuf = new Uint8Array(10);
      const dv = new DataView(strBuf.buffer);
      dv.setUint16(0, pos.row, true); dv.setUint16(2, pos.col, true); dv.setUint32(6, strIndex.get(val)!, true);
      subRecs.push(makeBiff8Record(0x00fd, strBuf));
    }
  }
  const mergeRec = buildBiff8MergedCellsRecord(sheet.merges);
  if (mergeRec) subRecs.push(mergeRec);
  subRecs.push(eofRec);
  const subStream = new Uint8Array(subRecs.reduce((acc, rec) => acc + rec.length, 0));
  let offset = 0;
  for (const rec of subRecs) { subStream.set(rec, offset); offset += rec.length; }
  return subStream;
}

export function buildLegacyXlsMultiSheetBiff8Bytes(sheets: ReadonlyArray<LegacyXlsExportSheetInput>): Uint8Array {
  const safeSheets: ReadonlyArray<LegacyXlsExportSheetInput> =
    sheets.length > 0 ? sheets : [{ sheetName: "Sheet1", cells: {} }];
  const mergedCellsForSst: Record<string, string> = {};
  let seq = 0;
  for (const sh of safeSheets) {
    for (const val of Object.values(sh.cells)) mergedCellsForSst[`k${seq++}`] = val;
  }
  const { sstRecord, strIndex } = buildBiff8SstTable(mergedCellsForSst);
  const wbBof = new Uint8Array(16);
  wbBof[1] = 0x06; wbBof[2] = 0x05;
  const wbBofRec = makeBiff8Record(0x0809, wbBof);
  const eofRec = makeBiff8Record(0x000a, new Uint8Array(0));
  const subStreams = safeSheets.map((sh) => buildBiff8SingleSheetSubstream(sh, strIndex, eofRec));
  const bsTotalLen = safeSheets.reduce((acc, sh) => acc + buildBiff8BoundSheetRecord(sh.sheetName, 0).length, 0);
  let cursorOffset = wbBofRec.length + bsTotalLen + sstRecord.length + eofRec.length;
  const boundSheetRecs = safeSheets.map((sh, idx) => {
    const rec = buildBiff8BoundSheetRecord(sh.sheetName, cursorOffset);
    cursorOffset += subStreams[idx].length;
    return rec;
  });
  const allParts: Uint8Array[] = [wbBofRec, ...boundSheetRecs, sstRecord, eofRec, ...subStreams];
  const wbStream = new Uint8Array(allParts.reduce((acc, part) => acc + part.length, 0));
  let off = 0;
  for (const part of allParts) { wbStream.set(part, off); off += part.length; }
  return buildCfbfArchive([{ name: "Workbook", content: wbStream }]);
}

/** B-03: 构建标准 BIFF8 (.xls) CFBF 二进制工作簿（支持中文表名 UTF-16LE、真实 BOUNDSHEET 偏移与文本/数值往返）。 */
export function buildLegacyXlsBiff8Bytes(sheetName: string, cells: Readonly<Record<string, string>>): Uint8Array {
  return buildLegacyXlsMultiSheetBiff8Bytes([{ sheetName, cells }]);
}

function collectPptTextsInRange(stream: Uint8Array, start: number, end: number, out: string[]): void {
  let pos = start;
  while (pos + 8 <= end) {
    const verInst = readU16(stream, pos);
    const recVer = verInst & 0x0f;
    const recType = readU16(stream, pos + 2);
    const recLen = readU32(stream, pos + 4);
    const bodyStart = pos + 8;
    const bodyEnd = Math.min(end, bodyStart + recLen);
    pos = bodyEnd;
    if (recVer === 0x0f) {
      collectPptTextsInRange(stream, bodyStart, bodyEnd, out);
    } else if (recType === 0x0fa0) {
      let s = "";
      for (let p = bodyStart; p + 1 < bodyEnd; p += 2) s += String.fromCharCode(readU16(stream, p));
      if (s.trim()) out.push(s.trim());
    } else if (recType === 0x0fa8) {
      let s = "";
      for (let p = bodyStart; p < bodyEnd; p += 1) s += String.fromCharCode(stream[p]);
      if (s.trim()) out.push(s.trim());
    }
  }
}

function collectSlideListWithTextEntries(
  stream: Uint8Array,
  start: number,
  end: number,
  slidesOut: Array<{ slideIndex: number; texts: string[]; notes?: string; embeddedImages?: readonly ExtractedBinaryImage[] }>,
  embeddedImages: readonly ExtractedBinaryImage[]
): void {
  let pos = start;
  let currentTexts: string[] | null = null;
  while (pos + 8 <= end) {
    const recType = readU16(stream, pos + 2);
    const recLen = readU32(stream, pos + 4);
    const bodyStart = pos + 8;
    const bodyEnd = Math.min(end, bodyStart + recLen);
    pos = bodyEnd;
    if (recType === 0x03f3) {
      if (currentTexts && currentTexts.length > 0) {
        slidesOut.push({
          slideIndex: slidesOut.length,
          texts: currentTexts,
          ...(slidesOut.length === 0 && embeddedImages.length > 0 ? { embeddedImages } : {})
        });
      }
      currentTexts = [];
    } else if (recType === 0x0fa0 || recType === 0x0fa8 || recType === 0x0fba) {
      const bucket: string[] = currentTexts ?? [];
      collectPptTextsInRange(stream, bodyStart - 8, bodyEnd, bucket);
      currentTexts = bucket;
    }
  }
  if (currentTexts && currentTexts.length > 0) {
    slidesOut.push({
      slideIndex: slidesOut.length,
      texts: currentTexts,
      ...(slidesOut.length === 0 && embeddedImages.length > 0 ? { embeddedImages } : {})
    });
  }
}

/** B-04 / P1-03: 解析旧版 PowerPoint 97-2003 (.ppt) 幻灯片文本、SlideListWithText 分片、演讲者备注(Notes)与 Pictures 内嵌图。 */
export function parseLegacyPptBytes(bytes: Uint8Array): LegacyPptSlideResult[] {
  if (!isCfbfSignature(bytes)) throw new Error(".ppt 解析失败：非有效 OLE2 复合文档");
  const archive = parseCfbfArchive(bytes);
  const pptStream = archive.streams.get("PowerPoint Document");
  if (!pptStream) throw new Error(".ppt 解析失败：缺少 PowerPoint Document 流");
  const picStream = archive.streams.get("Pictures");
  const embeddedImages = picStream ? scanEmbeddedImagesFromStream(picStream) : [];
  const slides: Array<{ slideIndex: number; texts: string[]; notes?: string; embeddedImages?: readonly ExtractedBinaryImage[] }> = [];
  const notesList: string[] = [];
  let pos = 0;
  while (pos + 8 <= pptStream.length) {
    const recType = readU16(pptStream, pos + 2);
    const recLen = readU32(pptStream, pos + 4);
    const bodyStart = pos + 8;
    const bodyEnd = Math.min(pptStream.length, bodyStart + recLen);
    pos = bodyEnd;
    if (recType === 0x03ee) {
      const texts: string[] = [];
      collectPptTextsInRange(pptStream, bodyStart, bodyEnd, texts);
      slides.push({ slideIndex: slides.length, texts, ...(slides.length === 0 && embeddedImages.length > 0 ? { embeddedImages } : {}) });
    } else if (recType === 0x03f0) {
      const noteTexts: string[] = [];
      collectPptTextsInRange(pptStream, bodyStart, bodyEnd, noteTexts);
      notesList.push(noteTexts.join("\n"));
    } else if (recType === 0x0ff0 && slides.length === 0) {
      collectSlideListWithTextEntries(pptStream, bodyStart, bodyEnd, slides, embeddedImages);
    }
  }
  for (let i = 0; i < Math.min(slides.length, notesList.length); i += 1) {
    if (notesList[i]) slides[i].notes = notesList[i];
  }
  return slides;
}

/** P3-01: 构建标准 Word 97-2003 (.doc) OLE2 复合文档（FIB + UTF-16LE + 1Table Clx Piece Table）。 */
export function buildLegacyDocBytes(paragraphs: readonly string[]): Uint8Array {
  const fullText = `${paragraphs.join("\r")}\r`;
  const textOffset = 0x0200;
  const wordDoc = new Uint8Array(textOffset + fullText.length * 2);
  const wdv = new DataView(wordDoc.buffer);
  wdv.setUint16(0x0000, 0xa5ec, true);
  wdv.setUint16(0x000a, 0x0200, true);
  const pcdtLen = 4 + 8 + 8;
  const tableStream = new Uint8Array(1 + 4 + pcdtLen);
  const tdv = new DataView(tableStream.buffer);
  tableStream[0] = 0x02;
  tdv.setUint32(1, pcdtLen, true);
  tdv.setUint32(5, 0, true);
  tdv.setUint32(9, fullText.length, true);
  tdv.setUint32(15, textOffset, true);
  wdv.setUint32(0x01a2, 0, true);
  wdv.setUint32(0x01a6, tableStream.length, true);
  for (let i = 0; i < fullText.length; i += 1) {
    wdv.setUint16(textOffset + i * 2, fullText.charCodeAt(i), true);
  }
  return buildCfbfArchive([
    { name: "WordDocument", content: wordDoc },
    { name: "1Table", content: tableStream }
  ]);
}

function makePptRecord(recVerInst: number, recType: number, body: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + body.length);
  const dv = new DataView(out.buffer);
  dv.setUint16(0, recVerInst, true);
  dv.setUint16(2, recType, true);
  dv.setUint32(4, body.length, true);
  out.set(body, 8);
  return out;
}

function concatUint8Chunks(chunks: readonly Uint8Array[]): Uint8Array {
  const total = chunks.reduce((acc, c) => acc + c.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.length; }
  return out;
}

/** P3-02: 构建标准 PowerPoint 97-2003 (.ppt) OLE2 复合文档（含幻灯片文本与演讲者备注）。 */
export function buildLegacyPptBytes(
  slides: ReadonlyArray<{ readonly texts: readonly string[]; readonly notes?: string }>
): Uint8Array {
  const docChunks: Uint8Array[] = [];
  for (const sl of slides) {
    const textAtoms = sl.texts.map((txt) => {
      const buf = new Uint8Array(txt.length * 2);
      const dv = new DataView(buf.buffer);
      for (let i = 0; i < txt.length; i += 1) dv.setUint16(i * 2, txt.charCodeAt(i), true);
      return makePptRecord(0x0000, 0x0fa0, buf);
    });
    docChunks.push(makePptRecord(0x000f, 0x03ee, concatUint8Chunks(textAtoms)));
    if (sl.notes) {
      const nBuf = new Uint8Array(sl.notes.length * 2);
      const ndv = new DataView(nBuf.buffer);
      for (let i = 0; i < sl.notes.length; i += 1) ndv.setUint16(i * 2, sl.notes.charCodeAt(i), true);
      docChunks.push(makePptRecord(0x000f, 0x03f0, makePptRecord(0x0000, 0x0fa0, nBuf)));
    }
  }
  const currentUser = new Uint8Array(32);
  return buildCfbfArchive([
    { name: "Current User", content: currentUser },
    { name: "PowerPoint Document", content: concatUint8Chunks(docChunks) }
  ]);
}
