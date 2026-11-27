import { parseRelsXml } from "./DocxStylesAndNumberingCodec";
import { findDescendantsByLocal, getAttrByLocal, parseXmlDocument } from "./DocxXmlDom";

export interface OpenTypeFontMetrics {
  unitsPerEm: number;
  ascender: number;
  descender: number;
  lineGap: number;
  numberOfHMetrics: number;
  getCharWidthTw: (charText: string, fontSizePt: number) => number;
}

export interface TableRecord {
  tag: string;
  offset: number;
  length: number;
}

const FONT_EMBED_TAG_SUFFIXES: ReadonlyArray<{ localName: string; variantSuffix: string }> = [
  { localName: "embedRegular", variantSuffix: "" },
  { localName: "embedBold", variantSuffix: ":bold" },
  { localName: "embedItalic", variantSuffix: ":italic" },
  { localName: "embedBoldItalic", variantSuffix: ":boldItalic" }
];

function isAlreadyClearFontHeader(rawBytes: Uint8Array): boolean {
  if (rawBytes.length < 4) return false;
  const b0 = rawBytes[0] ?? 0;
  const b1 = rawBytes[1] ?? 0;
  const b2 = rawBytes[2] ?? 0;
  const b3 = rawBytes[3] ?? 0;
  const isTrueType = b0 === 0x00 && b1 === 0x01 && b2 === 0x00 && b3 === 0x00;
  const isOpenTypeCff = b0 === 0x4f && b1 === 0x54 && b2 === 0x54 && b3 === 0x4f;
  const isTrueTypeCollection = b0 === 0x74 && b1 === 0x74 && b2 === 0x63 && b3 === 0x66;
  return isTrueType || isOpenTypeCff || isTrueTypeCollection;
}

function resolveFontTargetPath(rawTarget: string): string {
  const cleanTarget = rawTarget.replace(/^\/+/, "");
  if (!cleanTarget) return "";
  if (cleanTarget.startsWith("word/")) return cleanTarget;
  return `word/${cleanTarget.replace(/^\.\//, "")}`;
}

export class DocxFontDeobfuscationEngine {
  public static parseGuidToKey(guidStr: string): Uint8Array {
    const cleanHex = guidStr.replace(/[{}-]/g, "").trim().toLowerCase();
    if (cleanHex.length !== 32 || !/^[0-9a-f]{32}$/.test(cleanHex)) {
      throw new Error(`Invalid GUID for font deobfuscation: ${guidStr}`);
    }
    const keyBytes = new Uint8Array(16);
    for (let i = 0; i < 16; i += 1) {
      const hexByte = cleanHex.substring(cleanHex.length - (i + 1) * 2, cleanHex.length - i * 2);
      keyBytes[i] = Number.parseInt(hexByte, 16);
    }
    return keyBytes;
  }

  public static deobfuscateFont(obfuscatedData: Uint8Array, guidStr: string): Uint8Array {
    const keyBytes = DocxFontDeobfuscationEngine.parseGuidToKey(guidStr);
    const result = new Uint8Array(obfuscatedData.length);
    result.set(obfuscatedData);
    const obfuscatedLength = Math.min(32, result.length);
    for (let i = 0; i < obfuscatedLength; i += 1) {
      result[i] = (result[i] ?? 0) ^ (keyBytes[i % 16] ?? 0);
    }
    return result;
  }

  public static obfuscateFont(fontData: Uint8Array, guidStr: string): Uint8Array {
    return DocxFontDeobfuscationEngine.deobfuscateFont(fontData, guidStr);
  }

  private static readUint16(view: DataView, offset: number): number {
    return view.getUint16(offset, false);
  }

  private static readInt16(view: DataView, offset: number): number {
    return view.getInt16(offset, false);
  }

  private static readUint32(view: DataView, offset: number): number {
    return view.getUint32(offset, false);
  }

  private static parseTableRecords(view: DataView): Map<string, TableRecord> {
    if (view.byteLength < 12) return new Map<string, TableRecord>();
    const numTables = DocxFontDeobfuscationEngine.readUint16(view, 4);
    const tables = new Map<string, TableRecord>();
    for (let i = 0; i < numTables; i += 1) {
      const recOffset = 12 + i * 16;
      if (recOffset + 16 > view.byteLength) break;
      let tag = "";
      for (let j = 0; j < 4; j += 1) {
        tag += String.fromCharCode(view.getUint8(recOffset + j));
      }
      const offset = DocxFontDeobfuscationEngine.readUint32(view, recOffset + 8);
      const length = DocxFontDeobfuscationEngine.readUint32(view, recOffset + 12);
      tables.set(tag, { tag, offset, length });
    }
    return tables;
  }

  private static parseCmapFormat4(view: DataView, subtableOffset: number): (codePoint: number) => number {
    const segCountX2 = DocxFontDeobfuscationEngine.readUint16(view, subtableOffset + 6);
    const segCount = segCountX2 >> 1;
    const endCodeOffset = subtableOffset + 14;
    const startCodeOffset = endCodeOffset + segCountX2 + 2;
    const idDeltaOffset = startCodeOffset + segCountX2;
    const idRangeOffsetOffset = idDeltaOffset + segCountX2;
    return (codePoint: number): number => {
      for (let segIdx = 0; segIdx < segCount; segIdx += 1) {
        const endCode = DocxFontDeobfuscationEngine.readUint16(view, endCodeOffset + segIdx * 2);
        if (codePoint > endCode) continue;
        const startCode = DocxFontDeobfuscationEngine.readUint16(view, startCodeOffset + segIdx * 2);
        if (codePoint < startCode) return 0;
        const idDelta = DocxFontDeobfuscationEngine.readInt16(view, idDeltaOffset + segIdx * 2);
        const roPos = idRangeOffsetOffset + segIdx * 2;
        const rangeOffset = DocxFontDeobfuscationEngine.readUint16(view, roPos);
        if (rangeOffset === 0) return (codePoint + idDelta) & 0xffff;
        const glyphOffset = roPos + rangeOffset + (codePoint - startCode) * 2;
        if (glyphOffset + 2 <= view.byteLength) {
          const glyph = DocxFontDeobfuscationEngine.readUint16(view, glyphOffset);
          return glyph !== 0 ? (glyph + idDelta) & 0xffff : 0;
        }
        return 0;
      }
      return 0;
    };
  }

  private static parseCmapTable(view: DataView, cmapOffset: number): (codePoint: number) => number {
    const numSubtables = DocxFontDeobfuscationEngine.readUint16(view, cmapOffset + 2);
    for (let i = 0; i < numSubtables; i += 1) {
      const rec = cmapOffset + 4 + i * 8;
      if (rec + 8 > view.byteLength) break;
      const subOffset = cmapOffset + DocxFontDeobfuscationEngine.readUint32(view, rec + 4);
      if (subOffset + 2 > view.byteLength) continue;
      const format = DocxFontDeobfuscationEngine.readUint16(view, subOffset);
      if (format === 4) {
        return DocxFontDeobfuscationEngine.parseCmapFormat4(view, subOffset);
      }
    }
    return () => 0;
  }

  public static parseOpenTypeMetrics(fontBytes: Uint8Array): OpenTypeFontMetrics {
    const view = new DataView(fontBytes.buffer, fontBytes.byteOffset, fontBytes.byteLength);
    const tables = DocxFontDeobfuscationEngine.parseTableRecords(view);
    const head = tables.get("head");
    const hhea = tables.get("hhea");
    const hmtx = tables.get("hmtx");
    const cmap = tables.get("cmap");
    const rawUnitsPerEm = head ? DocxFontDeobfuscationEngine.readUint16(view, head.offset + 18) : 1000;
    const unitsPerEm = rawUnitsPerEm > 0 ? rawUnitsPerEm : 1000;
    const ascender = hhea ? DocxFontDeobfuscationEngine.readInt16(view, hhea.offset + 4) : 800;
    const descender = hhea ? DocxFontDeobfuscationEngine.readInt16(view, hhea.offset + 6) : -200;
    const lineGap = hhea ? DocxFontDeobfuscationEngine.readInt16(view, hhea.offset + 8) : 200;
    const numHMetrics = hhea ? DocxFontDeobfuscationEngine.readUint16(view, hhea.offset + 34) : 1;
    const charToGlyph = cmap ? DocxFontDeobfuscationEngine.parseCmapTable(view, cmap.offset) : () => 0;
    return {
      unitsPerEm,
      ascender,
      descender,
      lineGap,
      numberOfHMetrics: numHMetrics,
      getCharWidthTw: (charText: string, fontSizePt: number): number => {
        const codePoint = charText.codePointAt(0) ?? 32;
        const glyphId = charToGlyph(codePoint);
        let advanceWidth = unitsPerEm / 2;
        if (hmtx && numHMetrics > 0) {
          const metricOffset = hmtx.offset + Math.min(glyphId, numHMetrics - 1) * 4;
          if (metricOffset + 2 <= view.byteLength) {
            advanceWidth = DocxFontDeobfuscationEngine.readUint16(view, metricOffset);
          }
        }
        return Math.round((advanceWidth / unitsPerEm) * fontSizePt * 20);
      }
    };
  }

  public static async registerFontFace(fontFamily: string, fontBytes: Uint8Array): Promise<boolean> {
    if (typeof FontFace === "undefined" || typeof document === "undefined" || !document.fonts) {
      return false;
    }
    try {
      const buffer = fontBytes.buffer.slice(
        fontBytes.byteOffset,
        fontBytes.byteOffset + fontBytes.byteLength
      ) as ArrayBuffer;
      const face = new FontFace(fontFamily, buffer);
      const loadedFace = await face.load();
      document.fonts.add(loadedFace);
      return true;
    } catch (fontLoadError: unknown) {
      return fontLoadError instanceof Error ? false : false;
    }
  }

  public static extractDeobfuscatedFontsFromArchive(files: ReadonlyMap<string, Uint8Array>): Map<string, Uint8Array> {
    const extracted = new Map<string, Uint8Array>();
    const fontTableBytes = files.get("word/fontTable.xml");
    const fontRelsBytes = files.get("word/_rels/fontTable.xml.rels");
    if (!fontTableBytes || !fontRelsBytes) return extracted;
    const decoder = new TextDecoder();
    const relsMap = parseRelsXml(decoder.decode(fontRelsBytes));
    const rootEl = parseXmlDocument(decoder.decode(fontTableBytes));
    for (const fontEl of findDescendantsByLocal(rootEl, "font")) {
      const fontName = (getAttrByLocal(fontEl, "name") ?? "").trim();
      if (!fontName) continue;
      DocxFontDeobfuscationEngine.decodeSingleFontVariants(fontEl, fontName, relsMap, files, extracted);
    }
    return extracted;
  }

  private static decodeSingleFontVariants(
    fontEl: ReturnType<typeof parseXmlDocument>,
    fontName: string,
    relsMap: ReturnType<typeof parseRelsXml>,
    files: ReadonlyMap<string, Uint8Array>,
    extracted: Map<string, Uint8Array>
  ): void {
    for (const spec of FONT_EMBED_TAG_SUFFIXES) {
      const embedEl = findDescendantsByLocal(fontEl, spec.localName)[0];
      if (!embedEl) continue;
      const relId = getAttrByLocal(embedEl, "id") ?? "";
      const relEntry = relId ? relsMap.get(relId) : undefined;
      const partPath = relEntry ? resolveFontTargetPath(relEntry.target) : "";
      const rawFontBytes = partPath ? files.get(partPath) : undefined;
      if (!rawFontBytes || rawFontBytes.length === 0) continue;
      const fontKey = (getAttrByLocal(embedEl, "fontKey") ?? "").trim();
      const shouldDeobfuscate = Boolean(fontKey) && (partPath.toLowerCase().endsWith(".odttf") || !isAlreadyClearFontHeader(rawFontBytes));
      let clearBytes = rawFontBytes;
      if (shouldDeobfuscate) {
        try {
          clearBytes = DocxFontDeobfuscationEngine.deobfuscateFont(rawFontBytes, fontKey);
        } catch (decodeError: unknown) {
          if (decodeError instanceof Error) clearBytes = rawFontBytes;
        }
      }
      const mapKey = `${fontName}${spec.variantSuffix}`;
      extracted.set(mapKey, clearBytes);
      if (!extracted.has(fontName)) extracted.set(fontName, clearBytes);
      void DocxFontDeobfuscationEngine.registerFontFace(fontName, clearBytes);
    }
  }
}
