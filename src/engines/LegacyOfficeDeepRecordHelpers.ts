import { escapeXml } from "./docx/DocxXmlDom";

export interface ExtractedBinaryImage {
  readonly mimeType: "image/png" | "image/jpeg";
  readonly offset: number;
  readonly bytes: Uint8Array;
}

const BIFF8_FUNC_NAMES: Readonly<Record<number, string>> = {
  4: "SUM",
  5: "AVERAGE",
  6: "MIN",
  7: "MAX",
  0: "COUNT",
  1: "IF"
};

function readU16(bytes: Uint8Array, off: number): number {
  return bytes[off] | (bytes[off + 1] << 8);
}

function readU32(bytes: Uint8Array, off: number): number {
  return (bytes[off] | (bytes[off + 1] << 8) | (bytes[off + 2] << 16) | (bytes[off + 3] << 24)) >>> 0;
}

function colIndexToLetters(col: number): string {
  let num = col + 1;
  let letters = "";
  while (num > 0) {
    const rem = (num - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    num = Math.floor((num - 1) / 26);
  }
  return letters;
}

/** P1-01: 将 Word 97-2003 原始 PieceTable 文本中的域代码（\x13..\x14..\x15）与表格边界（\x07）转为标准 HTML。 */
export function convertLegacyDocRawTextToHtml(rawText: string): { paragraphs: string[]; html: string } {
  const withFields = rawText.replace(/\x13([^\x14\x15]*)\x14([^\x15]*)\x15/g, (_full, code: string, display: string) => {
    const linkMatch = code.match(/HYPERLINK\s+"([^"]+)"/i);
    if (linkMatch) return `[[LINK:${linkMatch[1]}|${display.trim()}]]`;
    return display;
  });
  const blocks: string[] = [];
  const paragraphs: string[] = [];
  const tableRows: string[][] = [];
  let curCells: string[] = [];
  const flushTable = (): void => {
    if (tableRows.length === 0) return;
    const rowsHtml = tableRows.map((row) => `<tr>${row.map((c) => `<td>${escapeXml(c)}</td>`).join("")}</tr>`).join("");
    blocks.push(`<table><tbody>${rowsHtml}</tbody></table>`);
    tableRows.length = 0;
  };
  for (const seg of withFields.split(/\r/)) {
    if (seg.includes("\x07")) {
      const clean = seg.replace(/\x07/g, "").replace(/[\x00-\x1f]/g, "").trim();
      if (clean === "" && curCells.length > 0) { tableRows.push([...curCells]); curCells = []; }
      else if (clean !== "") { curCells.push(clean); paragraphs.push(clean); }
      continue;
    }
    if (curCells.length > 0) { tableRows.push([...curCells]); curCells = []; }
    flushTable();
    const cleanLine = seg.replace(/[\x00-\x1f]/g, "").trim();
    if (!cleanLine) continue;
    paragraphs.push(cleanLine);
    const rendered = escapeXml(cleanLine).replace(/\[\[LINK:([^|]+)\|([^\]]+)\]\]/g, '<a href="$1">$2</a>');
    blocks.push(`<p>${rendered}</p>`);
  }
  if (curCells.length > 0) tableRows.push([...curCells]);
  flushTable();
  return { paragraphs, html: blocks.join("") };
}

/** P1-01 & P1-03: 从 .doc Data 流或 .ppt Pictures 流扫描提取内嵌 PNG/JPEG 图片。 */
export function scanEmbeddedImagesFromStream(stream: Uint8Array): ExtractedBinaryImage[] {
  const images: ExtractedBinaryImage[] = [];
  for (let i = 0; i + 8 < stream.length; i += 1) {
    if (stream[i] === 0x89 && stream[i + 1] === 0x50 && stream[i + 2] === 0x4e && stream[i + 3] === 0x47) {
      let end = i + 8;
      while (end + 12 <= stream.length) {
        const chunkLen = ((stream[end] << 24) | (stream[end + 1] << 16) | (stream[end + 2] << 8) | stream[end + 3]) >>> 0;
        const isIend = stream[end + 4] === 0x49 && stream[end + 5] === 0x45 && stream[end + 6] === 0x4e && stream[end + 7] === 0x44;
        end += 12 + chunkLen;
        if (isIend) break;
      }
      images.push({ mimeType: "image/png", offset: i, bytes: stream.subarray(i, Math.min(stream.length, end)) });
      i = end - 1;
    } else if (stream[i] === 0xff && stream[i + 1] === 0xd8 && stream[i + 2] === 0xff) {
      let end = i + 3;
      while (end + 1 < stream.length && !(stream[end] === 0xff && stream[end + 1] === 0xd9)) end += 1;
      end = Math.min(stream.length, end + 2);
      images.push({ mimeType: "image/jpeg", offset: i, bytes: stream.subarray(i, end) });
      i = end - 1;
    }
  }
  return images;
}

/** P1-02: 解码 BIFF8 32 位压缩 RK 数值（兼容 fX100 与 fInt 双标志位）。 */
export function decodeBiff8RkNumber(rkValue: number): number {
  const div100 = (rkValue & 0x01) !== 0;
  const isInt = (rkValue & 0x02) !== 0;
  let num: number;
  if (isInt) {
    num = rkValue >> 2;
  } else {
    const buf = new ArrayBuffer(8);
    const view = new DataView(buf);
    view.setUint32(0, 0, true);
    view.setUint32(4, rkValue & 0xfffffffc, true);
    num = view.getFloat64(0, true);
  }
  return div100 ? num / 100 : num;
}

/** P1-02: 将 BIFF8 FORMULA 记录中的 RPN 字节码反编译为标准公式字符串（=A1+B1, =SUM(A1:A5) 等）。 */
export function decompileBiff8FormulaRpn(rpnBytes: Uint8Array): string | null {
  const stack: string[] = [];
  const view = new DataView(rpnBytes.buffer, rpnBytes.byteOffset, rpnBytes.byteLength);
  let pos = 0;
  while (pos < rpnBytes.length) {
    const ptg = rpnBytes[pos++];
    if (ptg === 0x1e && pos + 2 <= rpnBytes.length) {
      stack.push(String(readU16(rpnBytes, pos))); pos += 2;
    } else if (ptg === 0x1f && pos + 8 <= rpnBytes.length) {
      stack.push(String(view.getFloat64(pos, true))); pos += 8;
    } else if ((ptg === 0x24 || ptg === 0x44 || ptg === 0x64) && pos + 4 <= rpnBytes.length) {
      const row = readU16(rpnBytes, pos);
      const col = readU16(rpnBytes, pos + 2) & 0x3fff;
      stack.push(`${colIndexToLetters(col)}${row + 1}`); pos += 4;
    } else if ((ptg === 0x25 || ptg === 0x45 || ptg === 0x65) && pos + 8 <= rpnBytes.length) {
      const r1 = readU16(rpnBytes, pos); const r2 = readU16(rpnBytes, pos + 2);
      const c1 = readU16(rpnBytes, pos + 4) & 0x3fff; const c2 = readU16(rpnBytes, pos + 6) & 0x3fff;
      stack.push(`${colIndexToLetters(c1)}${r1 + 1}:${colIndexToLetters(c2)}${r2 + 1}`); pos += 8;
    } else if (ptg >= 0x03 && ptg <= 0x06) {
      const right = stack.pop() ?? "0"; const left = stack.pop() ?? "0";
      const op = ptg === 0x03 ? "+" : ptg === 0x04 ? "-" : ptg === 0x05 ? "*" : "/";
      stack.push(`(${left}${op}${right})`);
    } else if ((ptg === 0x22 || ptg === 0x42) && pos + 3 <= rpnBytes.length) {
      const argCount = rpnBytes[pos] & 0x7f;
      const fnIdx = readU16(rpnBytes, pos + 1) & 0x7fff;
      pos += 3;
      const args: string[] = [];
      for (let i = 0; i < argCount; i += 1) args.unshift(stack.pop() ?? "0");
      stack.push(`${BIFF8_FUNC_NAMES[fnIdx] ?? `FUNC_${fnIdx}`}(${args.join(",")})`);
    } else {
      break;
    }
  }
  return stack.length > 0 ? `=${stack[stack.length - 1]}` : null;
}

export { readU16, readU32 };
