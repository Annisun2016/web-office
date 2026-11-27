import { escapeXml } from "./docx/DocxXmlDom";

export interface PdfEncryptDictionaryInfo {
  readonly isEncrypted: boolean;
  readonly version: number;
  readonly revision: number;
  readonly keyLengthBits: number;
  readonly permissionsMask: number;
  readonly algorithm: "RC4" | "AES-128" | "AES-256" | "unknown";
}

export interface PdfDecodedPermissions {
  readonly canPrint: boolean;
  readonly canModify: boolean;
  readonly canCopyText: boolean;
  readonly canAnnotate: boolean;
  readonly canFillForms: boolean;
  readonly canExtractAccessible: boolean;
  readonly canAssemble: boolean;
  readonly canPrintHighRes: boolean;
}

export interface PdfSignatureRecord {
  readonly byteRange: readonly [number, number, number, number];
  readonly subFilter: string;
  readonly reason: string;
  readonly signedAt: string;
  readonly coversEntireDocument: boolean;
  readonly signedByteLength: number;
  readonly contentsHexLength: number;
}

export type PdfBlendModeName =
  | "Normal" | "Multiply" | "Screen" | "Overlay" | "Darken" | "Lighten"
  | "ColorDodge" | "ColorBurn" | "HardLight" | "SoftLight" | "Difference" | "Exclusion";

export interface OcrWordBox {
  readonly text: string;
  readonly xPct: number;
  readonly yPct: number;
  readonly widthPct: number;
  readonly heightPct: number;
  readonly fontSizePt?: number;
}

/** D-01: 解析 PDF /Encrypt 字典核心元数据（对齐 pdfcore@0x15f3146）。 */
export function parsePdfEncryptDict(pdfText: string): PdfEncryptDictionaryInfo {
  const encMatch = pdfText.match(/\/Encrypt\s+(\d+)\s+\d+\s+R|\/Filter\s*\/Standard[\s\S]{0,600}>>/i);
  if (!encMatch) {
    return { isEncrypted: false, version: 0, revision: 0, keyLengthBits: 0, permissionsMask: -1, algorithm: "unknown" };
  }
  const vNum = Number.parseInt(pdfText.match(/\/V\s+(\d+)/)?.[1] ?? "2", 10);
  const rNum = Number.parseInt(pdfText.match(/\/R\s+(\d+)/)?.[1] ?? "3", 10);
  const lenBits = Number.parseInt(pdfText.match(/\/Length\s+(\d+)/)?.[1] ?? (vNum === 1 ? "40" : vNum === 5 ? "256" : "128"), 10);
  const pMask = Number.parseInt(pdfText.match(/\/P\s+(-?\d+)/)?.[1] ?? "-4", 10);
  const hasAesV3 = /\/CFM\s*\/AESV3/i.test(pdfText) || vNum === 5;
  const hasAesV2 = /\/CFM\s*\/AESV2/i.test(pdfText) || vNum === 4;
  const algorithm = hasAesV3 ? "AES-256" : hasAesV2 ? "AES-128" : "RC4";
  return { isEncrypted: true, version: vNum, revision: rNum, keyLengthBits: lenBits, permissionsMask: pMask, algorithm };
}

/** D-01: 按 ISO 32000-1 Table 22 解码 PDF /P 32 位权限掩码。 */
export function decodePdfPermissionsMask(pMask: number): PdfDecodedPermissions {
  const u = pMask >>> 0;
  return {
    canPrint: (u & (1 << 2)) !== 0,
    canModify: (u & (1 << 3)) !== 0,
    canCopyText: (u & (1 << 4)) !== 0,
    canAnnotate: (u & (1 << 5)) !== 0,
    canFillForms: (u & (1 << 8)) !== 0,
    canExtractAccessible: (u & (1 << 9)) !== 0,
    canAssemble: (u & (1 << 10)) !== 0,
    canPrintHighRes: (u & (1 << 11)) !== 0
  };
}

/** D-01: 标准 RC4 流加密/解密（用于 PDF RC4-40/128 对象流解密）。 */
export function rc4TransformBytes(key: Uint8Array, data: Uint8Array): Uint8Array {
  const s = new Uint8Array(256);
  for (let i = 0; i < 256; i += 1) s[i] = i;
  let j = 0;
  for (let i = 0; i < 256; i += 1) {
    j = (j + s[i] + key[i % key.length]) & 0xff;
    const tmp = s[i];
    s[i] = s[j];
    s[j] = tmp;
  }
  const out = new Uint8Array(data.length);
  let x = 0;
  let y = 0;
  for (let k = 0; k < data.length; k += 1) {
    x = (x + 1) & 0xff;
    y = (y + s[x]) & 0xff;
    const tmp = s[x];
    s[x] = s[y];
    s[y] = tmp;
    out[k] = data[k] ^ s[(s[x] + s[y]) & 0xff];
  }
  return out;
}

/** D-02: 解析 PDF 数字签名域（/ByteRange /SubFilter /Reason /Contents，对齐 pdfcore@0x1a8ca51）。 */
export function extractPdfDigitalSignatures(pdfBytes: Uint8Array): PdfSignatureRecord[] {
  const text = new TextDecoder("latin1").decode(pdfBytes);
  const results: PdfSignatureRecord[] = [];
  const regex = /\/ByteRange\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*\]/g;
  let match: RegExpExecArray | null = regex.exec(text);
  while (match) {
    const r0 = Number.parseInt(match[1], 10);
    const l0 = Number.parseInt(match[2], 10);
    const r1 = Number.parseInt(match[3], 10);
    const l1 = Number.parseInt(match[4], 10);
    const windowText = text.slice(Math.max(0, match.index - 240), Math.min(text.length, match.index + 600));
    const subFilter = windowText.match(/\/SubFilter\s*\/([^\s/<>\[\]]+)/)?.[1] ?? "adbe.pkcs7.detached";
    const reason = windowText.match(/\/Reason\s*\(([^)]*)\)/)?.[1] ?? "";
    const signedAt = windowText.match(/\/M\s*\(([^)]*)\)/)?.[1] ?? "";
    const contentsHex = windowText.match(/\/Contents\s*<([0-9A-Fa-f\s]+)>/)?.[1]?.replace(/\s+/g, "") ?? "";
    results.push({
      byteRange: [r0, l0, r1, l1],
      subFilter,
      reason,
      signedAt,
      coversEntireDocument: r0 === 0 && r1 + l1 === pdfBytes.length,
      signedByteLength: l0 + l1,
      contentsHexLength: contentsHex.length
    });
    match = regex.exec(text);
  }
  return results;
}

/** D-03: DeviceCMYK / Separation / DeviceN 到 sRGB [0..255] 准确色域转换。 */
export function convertCmykToSrgb(c: number, m: number, y: number, k: number): [number, number, number] {
  const cc = Math.max(0, Math.min(1, c));
  const mm = Math.max(0, Math.min(1, m));
  const yy = Math.max(0, Math.min(1, y));
  const kk = Math.max(0, Math.min(1, k));
  const r = Math.round(255 * (1 - cc) * (1 - kk));
  const g = Math.round(255 * (1 - mm) * (1 - kk));
  const b = Math.round(255 * (1 - yy) * (1 - kk));
  return [r, g, b];
}

export function convertSeparationTintToSrgb(
  tint: number,
  spotCmyk: readonly [number, number, number, number]
): [number, number, number] {
  const t = Math.max(0, Math.min(1, tint));
  return convertCmykToSrgb(spotCmyk[0] * t, spotCmyk[1] * t, spotCmyk[2] * t, spotCmyk[3] * t);
}

/** D-04: PDF 透明混合模式（ISO 32000-1 §11.3.5）单通道计算与软遮罩亮度提取。 */
export function blendPdfChannel(backdrop: number, source: number, mode: PdfBlendModeName): number {
  const b = Math.max(0, Math.min(1, backdrop));
  const s = Math.max(0, Math.min(1, source));
  switch (mode) {
    case "Multiply": return b * s;
    case "Screen": return b + s - b * s;
    case "Overlay": return b <= 0.5 ? 2 * b * s : 1 - 2 * (1 - b) * (1 - s);
    case "Darken": return Math.min(b, s);
    case "Lighten": return Math.max(b, s);
    case "ColorDodge": return b === 0 ? 0 : s >= 1 ? 1 : Math.min(1, b / (1 - s));
    case "ColorBurn": return b === 1 ? 1 : s <= 0 ? 0 : 1 - Math.min(1, (1 - b) / s);
    case "HardLight": return s <= 0.5 ? 2 * b * s : 1 - 2 * (1 - b) * (1 - s);
    case "SoftLight": return s <= 0.5 ? b - (1 - 2 * s) * b * (1 - b) : b + (2 * s - 1) * (Math.sqrt(b) - b);
    case "Difference": return Math.abs(b - s);
    case "Exclusion": return b + s - 2 * b * s;
    default: return s;
  }
}

export function computeSoftMaskFactor(
  r: number,
  g: number,
  b: number,
  alpha: number,
  subtype: "Alpha" | "Luminosity"
): number {
  if (subtype === "Alpha") return Math.max(0, Math.min(1, alpha));
  return Math.max(0, Math.min(1, (0.3 * r + 0.59 * g + 0.11 * b) / 255));
}

/** D-05: 生成扫描件 OCR 透明可检索叠加层 HTML 与 PDF 不可见文本层指令（3 Tr）。 */
export function buildOcrOverlayLayerHtml(words: readonly OcrWordBox[]): string {
  const spans = words.map((w) =>
    `<span data-wo-ocr-word="1" style="position:absolute;left:${w.xPct.toFixed(2)}%;top:${w.yPct.toFixed(2)}%;` +
    `width:${w.widthPct.toFixed(2)}%;height:${w.heightPct.toFixed(2)}%;color:transparent;user-select:text;">${escapeXml(w.text)}</span>`
  ).join("");
  return `<div data-wo-ocr-layer="1" style="position:absolute;inset:0;pointer-events:auto;">${spans}</div>`;
}

export function buildPdfInvisibleOcrTextStream(words: readonly OcrWordBox[], pageWidthPt = 595, pageHeightPt = 842): string {
  const cmds = words.map((w) => {
    const xPt = ((w.xPct / 100) * pageWidthPt).toFixed(2);
    const yPt = (pageHeightPt - ((w.yPct + w.heightPct) / 100) * pageHeightPt).toFixed(2);
    const sz = (w.fontSizePt ?? 10).toFixed(1);
    const safe = w.text.replace(/[\\()]/g, (ch) => `\\${ch}`);
    return `BT /F1 ${sz} Tf 3 Tr 1 0 0 1 ${xPt} ${yPt} Tm (${safe}) Tj ET`;
  });
  return cmds.join("\n");
}

/** I-02: 按 /ByteRange 拼接真实被签字节并计算 SHA-256 十六进制摘要。 */
export async function computePdfByteRangeSha256Hex(
  pdfBytes: Uint8Array,
  byteRange: readonly [number, number, number, number]
): Promise<string> {
  const [r0, l0, r1, l1] = byteRange;
  const part1 = pdfBytes.subarray(Math.max(0, r0), Math.min(pdfBytes.length, r0 + l0));
  const part2 = pdfBytes.subarray(Math.max(0, r1), Math.min(pdfBytes.length, r1 + l1));
  const merged = new Uint8Array(part1.length + part2.length);
  merged.set(part1, 0);
  merged.set(part2, part1.length);
  const digestBuf = await globalThis.crypto.subtle.digest("SHA-256", merged);
  return Array.from(new Uint8Array(digestBuf), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** I-02: 使用 Web Crypto AES-CBC 解密 PDF AES-128/256 对象流（前 16 字节为 IV）。 */
export async function decryptPdfAesCbcBytes(
  keyBytes: Uint8Array,
  ivAndCipherBytes: Uint8Array
): Promise<Uint8Array> {
  if (ivAndCipherBytes.length < 32) {
    throw new Error("PDF AES-CBC 解密失败：密文长度不足（缺少 16 字节 IV 与块数据）");
  }
  const iv = new Uint8Array(ivAndCipherBytes.subarray(0, 16));
  const cipher = new Uint8Array(ivAndCipherBytes.subarray(16));
  const rawKey = new Uint8Array(keyBytes);
  const cryptoKey = await globalThis.crypto.subtle.importKey("raw", rawKey, { name: "AES-CBC" }, false, ["decrypt"]);
  const plainBuf = await globalThis.crypto.subtle.decrypt({ name: "AES-CBC", iv }, cryptoKey, cipher);
  return new Uint8Array(plainBuf);
}
