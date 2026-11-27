/**
 * 电子表格 (ET) 共享字符串表 (Shared Strings Table, SST) 紧凑编解码器
 * 对齐 ECMA-376 xl/sharedStrings.xml 规范
 * 支持纯文本与富文本 run 片段去重、双向索引映射、空白保留与 XML 实体编解码
 */

import { sanitizeXml10Text } from "./Xml10Sanitizer";

export interface ISstEntry {
  text: string;
  hasFormatting?: boolean;
}

const PRESERVE_WHITESPACE_RE = /^\s|\s$|[\r\n]/;

export class EtSharedStringsCodec {
  private readonly stringList: ISstEntry[] = [];
  private readonly stringToIndexMap = new Map<string, number>();

  public addString(text: string, hasFormatting = false): number {
    const key = `${hasFormatting ? "1" : "0"}:${text}`;
    let idx = this.stringToIndexMap.get(key);
    if (idx === undefined) {
      idx = this.stringList.length;
      this.stringList.push({ text, hasFormatting });
      this.stringToIndexMap.set(key, idx);
    }
    return idx;
  }

  public getStringByIndex(index: number): ISstEntry | undefined {
    return this.stringList[index];
  }

  public getCount(): number {
    return this.stringList.length;
  }

  public encodeToXml(): string {
    let xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n`;
    xml += `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${this.stringList.length}" uniqueCount="${this.stringList.length}">\n`;
    for (const item of this.stringList) {
      const cleanText = sanitizeXml10Text(item.text);
      const preserveAttr = PRESERVE_WHITESPACE_RE.test(cleanText) ? ' xml:space="preserve"' : "";
      xml += `  <si><t${preserveAttr}>${this.escapeXml(cleanText)}</t></si>\n`;
    }
    xml += `</sst>`;
    return xml;
  }

  public decodeFromXml(xmlText: string): void {
    this.stringList.length = 0;
    this.stringToIndexMap.clear();

    for (const siMatch of xmlText.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/gi)) {
      const siBody = (siMatch[1] ?? "").replace(/<rPh\b[\s\S]*?<\/rPh>/gi, "");
      const segments: string[] = [];
      for (const tMatch of siBody.matchAll(/<t\b([^>]*?)(?:\/>|>([\s\S]*?)<\/t>)/gi)) {
        segments.push(this.unescapeXml(tMatch[2] ?? ""));
      }
      const text = segments.join("");
      const idx = this.stringList.length;
      this.stringList.push({ text, hasFormatting: false });
      const key = `0:${text}`;
      if (!this.stringToIndexMap.has(key)) {
        this.stringToIndexMap.set(key, idx);
      }
    }
  }

  private escapeXml(str: string): string {
    return sanitizeXml10Text(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&apos;");
  }

  private unescapeXml(str: string): string {
    return decodeSstXmlAndOoxmlEscapes(str);
  }
}

function isValidUnicodeXmlCodePoint(codePoint: number): boolean {
  if (!Number.isInteger(codePoint) || codePoint < 0 || codePoint > 0x10ffff) return false;
  if (codePoint >= 0xd800 && codePoint <= 0xdfff) return false;
  return codePoint === 0x09 || codePoint === 0x0a || codePoint === 0x0d || codePoint >= 0x20;
}

function resolveSingleXmlEntityToken(
  fullMatch: string,
  decDigits: string | undefined,
  hexDigits: string | undefined,
  namedEntity: string | undefined
): string {
  if (decDigits !== undefined) {
    const decCode = Number.parseInt(decDigits, 10);
    return isValidUnicodeXmlCodePoint(decCode) ? String.fromCodePoint(decCode) : fullMatch;
  }
  if (hexDigits !== undefined) {
    const hexCode = Number.parseInt(hexDigits, 16);
    return isValidUnicodeXmlCodePoint(hexCode) ? String.fromCodePoint(hexCode) : fullMatch;
  }
  const lowerEntity = (namedEntity ?? "").toLowerCase();
  if (lowerEntity === "quot") return '"';
  if (lowerEntity === "apos") return "'";
  if (lowerEntity === "lt") return "<";
  if (lowerEntity === "gt") return ">";
  if (lowerEntity === "amp") return "&";
  return fullMatch;
}

export function decodeSstXmlAndOoxmlEscapes(rawText: string): string {
  const afterEntities = rawText.replace(
    /&(?:#(\d+)|#x([0-9a-fA-F]+)|(quot|apos|lt|gt|amp));/gi,
    (fullMatch, decDigits?: string, hexDigits?: string, namedEntity?: string) =>
      resolveSingleXmlEntityToken(fullMatch, decDigits, hexDigits, namedEntity)
  );
  const afterSurrogates = afterEntities.replace(
    /_x(d[89ab][0-9a-f]{2})__x(d[c-f][0-9a-f]{2})_/gi,
    (_pairMatch, highHex: string, lowHex: string) => {
      const highUnit = Number.parseInt(highHex, 16);
      const lowUnit = Number.parseInt(lowHex, 16);
      const combined = ((highUnit - 0xd800) << 10) + (lowUnit - 0xdc00) + 0x10000;
      return String.fromCodePoint(combined);
    }
  );
  return afterSurrogates.replace(/_x([0-9a-fA-F]{4})_/g, (fullSeq, hexFour: string) => {
    const ooxmlCode = Number.parseInt(hexFour, 16);
    return isValidUnicodeXmlCodePoint(ooxmlCode) ? String.fromCodePoint(ooxmlCode) : fullSeq;
  });
}
