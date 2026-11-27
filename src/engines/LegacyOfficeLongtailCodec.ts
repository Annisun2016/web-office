import { decompileBiff8FormulaRpn, readU16 } from "./LegacyOfficeDeepRecordHelpers";
import { escapeXml } from "./docx/DocxXmlDom";

export interface Equation3ParseResult {
  readonly mtefVersion: number;
  readonly plainText: string;
  readonly mathMl: string;
}

export interface LegacyWordArtSpec {
  readonly text: string;
  readonly shapeId: number;
  readonly stylePreset: string;
}

export interface Biff8ArrayFormulaRecord {
  readonly rangeRef: string;
  readonly formula: string;
}

export interface Biff8ExternMacroName {
  readonly name: string;
  readonly isBuiltinOrExternal: boolean;
}

export interface NestedTablePageSlice {
  readonly pageIndex: number;
  readonly rowIndices: readonly number[];
  readonly repeatHeaderRow: boolean;
}

/** L3-01: 解析旧版 Equation 3.0 (MTEF) 二进制公式流并还原为可读表达式与 MathML。 */
export function parseEquation3MtefBytes(bytes: Uint8Array): Equation3ParseResult {
  if (bytes.length < 6) return { mtefVersion: 0, plainText: "", mathMl: "<math/>" };
  let start = 0;
  if (bytes[0] === 0x1c && bytes[1] === 0x00 && bytes.length >= 34) start = 28;
  const mtefVersion = bytes[start];
  const tokens: string[] = [];
  let pos = start + 5;
  while (pos < bytes.length) {
    const recTag = bytes[pos++] & 0x0f;
    if (recTag === 0) break;
    if (recTag === 2 && pos + 3 <= bytes.length) {
      const charCode = readU16(bytes, pos + 1);
      pos += 3;
      if (charCode >= 32 && charCode < 0xfffe) tokens.push(String.fromCharCode(charCode));
    } else if (recTag === 3 && pos + 2 <= bytes.length) {
      const selector = bytes[pos];
      pos += 2;
      if (selector === 11) tokens.push("/");
      else if (selector === 10) tokens.push("√");
      else if (selector === 27) tokens.push("^");
    }
  }
  const plainText = tokens.join("");
  return { mtefVersion, plainText, mathMl: `<math><mrow><mi>${escapeXml(plainText)}</mi></mrow></math>` };
}

/** L3-02: 解析旧版 Escher OfficeArtFOPT 中的 WordArt 艺术字文本（gtextUNICODE = 0x00C0）。 */
export function parseLegacyWordArtFromEscher(escherBytes: Uint8Array): LegacyWordArtSpec[] {
  const results: LegacyWordArtSpec[] = [];
  let pos = 0;
  while (pos + 8 <= escherBytes.length) {
    const verInst = readU16(escherBytes, pos);
    const recType = readU16(escherBytes, pos + 2);
    const recLen = (escherBytes[pos + 4] | (escherBytes[pos + 5] << 8) | (escherBytes[pos + 6] << 16) | (escherBytes[pos + 7] << 24)) >>> 0;
    const bodyStart = pos + 8;
    const bodyEnd = Math.min(escherBytes.length, bodyStart + recLen);
    pos = bodyEnd;
    if (recType !== 0xf00b) continue;
    const propCount = verInst >>> 4;
    let complexOffset = bodyStart + propCount * 6;
    for (let i = 0; i < propCount && bodyStart + (i + 1) * 6 <= bodyEnd; i += 1) {
      const propIdRaw = readU16(escherBytes, bodyStart + i * 6);
      const propId = propIdRaw & 0x3fff;
      const isComplex = (propIdRaw & 0x8000) !== 0;
      const val = (escherBytes[bodyStart + i * 6 + 2] | (escherBytes[bodyStart + i * 6 + 3] << 8) | (escherBytes[bodyStart + i * 6 + 4] << 16) | (escherBytes[bodyStart + i * 6 + 5] << 24)) >>> 0;
      if (isComplex && complexOffset + val <= bodyEnd) {
        if (propId === 0x00c0) {
          let txt = "";
          for (let p = complexOffset; p + 1 < complexOffset + val; p += 2) {
            const ch = readU16(escherBytes, p);
            if (ch !== 0) txt += String.fromCharCode(ch);
          }
          if (txt) results.push({ text: txt, shapeId: results.length + 1, stylePreset: "WordArtClassic" });
        }
        complexOffset += val;
      }
    }
  }
  return results;
}

function colToLetter(col: number): string {
  let num = col + 1;
  let out = "";
  while (num > 0) {
    const rem = (num - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    num = Math.floor((num - 1) / 26);
  }
  return out;
}

/** L3-03: 解析 BIFF8 ARRAY (0x0221) 数组公式区间与 EXTERNNAME (0x0023) 外部宏表名。 */
export function parseBiff8ArrayAndExternRecords(wbStream: Uint8Array): {
  arrayFormulas: Biff8ArrayFormulaRecord[];
  externNames: Biff8ExternMacroName[];
} {
  const arrayFormulas: Biff8ArrayFormulaRecord[] = [];
  const externNames: Biff8ExternMacroName[] = [];
  let pos = 0;
  while (pos + 4 <= wbStream.length) {
    const recId = readU16(wbStream, pos);
    const recLen = readU16(wbStream, pos + 2);
    const payload = wbStream.subarray(pos + 4, Math.min(wbStream.length, pos + 4 + recLen));
    pos += 4 + recLen;
    if (recId === 0x0221 && payload.length >= 14) {
      const r1 = readU16(payload, 0);
      const r2 = readU16(payload, 2);
      const c1 = payload[4];
      const c2 = payload[5];
      const rpnLen = readU16(payload, 12);
      const expr = decompileBiff8FormulaRpn(payload.subarray(14, Math.min(payload.length, 14 + rpnLen))) ?? "=0";
      arrayFormulas.push({ rangeRef: `${colToLetter(c1)}${r1 + 1}:${colToLetter(c2)}${r2 + 1}`, formula: `{${expr}}` });
    } else if (recId === 0x0023 && payload.length >= 8) {
      const nameLen = payload[6];
      const isUtf16 = (payload[7] & 0x01) !== 0;
      let nm = "";
      for (let k = 0; k < nameLen; k += 1) nm += String.fromCharCode(isUtf16 ? readU16(payload, 8 + k * 2) : payload[8 + k]);
      if (nm) externNames.push({ name: nm, isBuiltinOrExternal: true });
    }
  }
  return { arrayFormulas, externNames };
}

/** L3-04: 复杂嵌套表格跨页拆分平衡（支持每续页自动重复表头行并防止单行越界溢出）。 */
export function computeNestedTablePageSplitRows(
  rowHeightsTw: readonly number[],
  pageBodyHeightTw: number,
  hasRepeatHeaderRow: boolean
): NestedTablePageSlice[] {
  if (rowHeightsTw.length === 0) return [];
  const headerH = hasRepeatHeaderRow ? Math.max(0, rowHeightsTw[0]) : 0;
  const pages: NestedTablePageSlice[] = [];
  let curRows: number[] = [];
  let curHeight = 0;
  for (let i = 0; i < rowHeightsTw.length; i += 1) {
    const rowH = Math.max(1, rowHeightsTw[i]);
    const limit = pages.length > 0 && hasRepeatHeaderRow ? Math.max(1, pageBodyHeightTw - headerH) : pageBodyHeightTw;
    if (curRows.length > 0 && curHeight + rowH > limit) {
      pages.push({ pageIndex: pages.length, rowIndices: [...curRows], repeatHeaderRow: pages.length > 0 && hasRepeatHeaderRow });
      curRows = [];
      curHeight = 0;
    }
    curRows.push(i);
    curHeight += rowH;
  }
  if (curRows.length > 0) {
    pages.push({ pageIndex: pages.length, rowIndices: [...curRows], repeatHeaderRow: pages.length > 0 && hasRepeatHeaderRow });
  }
  return pages;
}
