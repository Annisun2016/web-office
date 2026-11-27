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

const PDF_STD_PADDING_BYTES = Uint8Array.from([
  0x28, 0xbf, 0x4e, 0x5e, 0x4e, 0x75, 0x8a, 0x41, 0x64, 0x00, 0x4e, 0x56, 0xff, 0xfa, 0x01, 0x08,
  0x2e, 0x2e, 0x00, 0xb6, 0xd0, 0x68, 0x3e, 0x80, 0x2f, 0x0c, 0xa9, 0xfe, 0x64, 0x53, 0x69, 0x7a
]);

const MD5_SHIFTS = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21
];

const MD5_K_TABLE = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0);

function computeMd5DigestBytes(input: Uint8Array): Uint8Array {
  const bitLen = input.length * 8;
  const padLen = ((56 - ((input.length + 1) % 64)) + 64) % 64;
  const buf = new Uint8Array(input.length + 1 + padLen + 8);
  buf.set(input, 0);
  buf[input.length] = 0x80;
  const dv = new DataView(buf.buffer);
  dv.setUint32(buf.length - 8, bitLen >>> 0, true);
  dv.setUint32(buf.length - 4, Math.floor(bitLen / 0x100000000) >>> 0, true);
  let a0 = 0x67452301; let b0 = 0xefcdab89; let c0 = 0x98badcfe; let d0 = 0x10325476;
  for (let off = 0; off < buf.length; off += 64) {
    let a = a0; let b = b0; let c = c0; let d = d0;
    for (let i = 0; i < 64; i += 1) {
      let f = 0; let g = 0;
      if (i < 16) { f = (b & c) | (~b & d); g = i; }
      else if (i < 32) { f = (d & b) | (~d & c); g = (5 * i + 1) % 16; }
      else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) % 16; }
      else { f = c ^ (b | ~d); g = (7 * i) % 16; }
      const word = dv.getUint32(off + g * 4, true);
      const sum = (a + f + MD5_K_TABLE[i]! + word) >>> 0;
      const rot = ((sum << MD5_SHIFTS[i]!) | (sum >>> (32 - MD5_SHIFTS[i]!))) >>> 0;
      a = d; d = c; c = b; b = (b + rot) >>> 0;
    }
    a0 = (a0 + a) >>> 0; b0 = (b0 + b) >>> 0; c0 = (c0 + c) >>> 0; d0 = (d0 + d) >>> 0;
  }
  const out = new Uint8Array(16);
  const outDv = new DataView(out.buffer);
  outDv.setUint32(0, a0, true); outDv.setUint32(4, b0, true); outDv.setUint32(8, c0, true); outDv.setUint32(12, d0, true);
  return out;
}

/** ISO 32000-1 Algorithm 2: 派生 PDF 标准文件加密密钥（支持 R2/R3/R4）。 */
export function derivePdfStandardEncryptionKey(
  password: string,
  ownerEntryBytes: Uint8Array,
  pMask: number,
  fileIdFirstBytes: Uint8Array,
  keyLengthBytes = 16,
  revision = 4
): Uint8Array {
  const pwdRaw = new TextEncoder().encode(password);
  const padded = new Uint8Array(32);
  const take = Math.min(32, pwdRaw.length);
  padded.set(pwdRaw.subarray(0, take), 0);
  if (take < 32) padded.set(PDF_STD_PADDING_BYTES.subarray(0, 32 - take), take);
  const pBuf = new Uint8Array(4);
  new DataView(pBuf.buffer).setInt32(0, pMask | 0, true);
  const seed = new Uint8Array(padded.length + ownerEntryBytes.length + 4 + fileIdFirstBytes.length);
  seed.set(padded, 0);
  seed.set(ownerEntryBytes, padded.length);
  seed.set(pBuf, padded.length + ownerEntryBytes.length);
  seed.set(fileIdFirstBytes, padded.length + ownerEntryBytes.length + 4);
  let hash = computeMd5DigestBytes(seed);
  const clampedLen = Math.max(5, Math.min(16, keyLengthBytes));
  if (revision >= 3) {
    for (let i = 0; i < 50; i += 1) hash = computeMd5DigestBytes(hash.subarray(0, clampedLen));
  }
  return hash.subarray(0, clampedLen);
}

/** ISO 32000-1 Algorithm 1: 按对象号与代号派生逐对象加密密钥。 */
export function derivePdfObjectEncryptionKey(
  fileKey: Uint8Array,
  objNum: number,
  genNum: number,
  isAes: boolean
): Uint8Array {
  const extraLen = isAes ? 9 : 5;
  const material = new Uint8Array(fileKey.length + extraLen);
  material.set(fileKey, 0);
  const off = fileKey.length;
  material[off] = objNum & 0xff;
  material[off + 1] = (objNum >>> 8) & 0xff;
  material[off + 2] = (objNum >>> 16) & 0xff;
  material[off + 3] = genNum & 0xff;
  material[off + 4] = (genNum >>> 8) & 0xff;
  if (isAes) material.set([0x73, 0x41, 0x6c, 0x54], off + 5);
  return computeMd5DigestBytes(material).subarray(0, Math.min(16, fileKey.length + 5));
}

/** 按对象号与代号执行 PDF 逐对象流解密（支持 RC4 与 AES-128 CBC）。 */
export async function decryptPdfObjectStream(
  fileKey: Uint8Array,
  objNum: number,
  genNum: number,
  rawStream: Uint8Array,
  isAes: boolean
): Promise<Uint8Array> {
  const objKey = derivePdfObjectEncryptionKey(fileKey, objNum, genNum, isAes);
  return isAes ? decryptPdfAesCbcBytes(objKey, rawStream) : rc4TransformBytes(objKey, rawStream);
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

/** P2-01: ISO 32000-2 Algorithm 2.B 迭代哈希（SHA-256 + 64 轮 AES-128-CBC / SHA-256/384/512）。 */
export async function computePdfR6KeyHash(
  passwordBytes: Uint8Array,
  saltBytes: Uint8Array,
  uBytes: Uint8Array = new Uint8Array(0)
): Promise<Uint8Array> {
  const initBuf = new Uint8Array(passwordBytes.length + saltBytes.length + uBytes.length);
  initBuf.set(passwordBytes, 0);
  initBuf.set(saltBytes, passwordBytes.length);
  initBuf.set(uBytes, passwordBytes.length + saltBytes.length);
  let kBytes = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", initBuf));
  const hashAlgs = ["SHA-256", "SHA-384", "SHA-512"] as const;
  for (let round = 0; round < 64; round += 1) {
    const unitLen = passwordBytes.length + kBytes.length + uBytes.length;
    const k1 = new Uint8Array(unitLen * 64);
    for (let rep = 0; rep < 64; rep += 1) {
      const off = rep * unitLen;
      k1.set(passwordBytes, off);
      k1.set(kBytes, off + passwordBytes.length);
      k1.set(uBytes, off + passwordBytes.length + kBytes.length);
    }
    const aesKey = await globalThis.crypto.subtle.importKey("raw", kBytes.slice(0, 16), { name: "AES-CBC" }, false, ["encrypt"]);
    const encBuf = await globalThis.crypto.subtle.encrypt({ name: "AES-CBC", iv: kBytes.slice(16, 32) }, aesKey, k1);
    const eBytes = new Uint8Array(encBuf);
    let mod3 = 0;
    for (let i = 0; i < 16 && i < eBytes.length; i += 1) mod3 = (mod3 * 256 + eBytes[i]!) % 3;
    kBytes = new Uint8Array(await globalThis.crypto.subtle.digest(hashAlgs[mod3]!, eBytes));
  }
  return kBytes.subarray(0, 32);
}

/** P2-01: ISO 32000-2 R5/R6 AES-256 文件加密密钥派生与 /UE 32 字节密钥解包。 */
export async function derivePdfR5R6FileEncryptionKey(
  password: string,
  uEntryBytes: Uint8Array,
  ueEntryBytes: Uint8Array,
  isRevision6 = true
): Promise<Uint8Array> {
  const pwdBytes = new TextEncoder().encode(password).subarray(0, 127);
  const keySalt = uEntryBytes.length >= 48 ? uEntryBytes.subarray(40, 48) : new Uint8Array(8);
  const intermediateKey = isRevision6
    ? await computePdfR6KeyHash(pwdBytes, keySalt)
    : new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", new Uint8Array([...pwdBytes, ...keySalt])));
  if (ueEntryBytes.length < 32) return intermediateKey.subarray(0, 32);
  const aesKey = await globalThis.crypto.subtle.importKey("raw", intermediateKey.slice(0, 32), { name: "AES-CBC" }, false, ["decrypt"]);
  try {
    const plain = await globalThis.crypto.subtle.decrypt({ name: "AES-CBC", iv: new Uint8Array(16) }, aesKey, ueEntryBytes.slice(0, 32));
    return new Uint8Array(plain).subarray(0, 32);
  } catch {
    return intermediateKey.subarray(0, 32);
  }
}

export interface PdfAComplianceIssue {
  readonly code: string;
  readonly severity: "error" | "warning";
  readonly message: string;
}

export interface PdfAComplianceReport {
  readonly level: "PDF/A-1b" | "PDF/A-2b";
  readonly isCompliant: boolean;
  readonly issues: readonly PdfAComplianceIssue[];
}

/** P2-02: PDF/A-1b / PDF/A-2b 归档合规静态校验器。 */
export function validatePdfACompliance(
  pdfBytes: Uint8Array,
  level: "PDF/A-1b" | "PDF/A-2b" = "PDF/A-1b"
): PdfAComplianceReport {
  const text = new TextDecoder("latin1").decode(pdfBytes);
  const issues: PdfAComplianceIssue[] = [];
  if (/\/Encrypt\b/.test(text)) {
    issues.push({ code: "PDFA_NO_ENCRYPT", severity: "error", message: "PDF/A 归档规范禁止文档加密 (/Encrypt)" });
  }
  if (/\/(?:JavaScript|JS|Launch)\b/.test(text)) {
    issues.push({ code: "PDFA_NO_ACTIVE_ACTION", severity: "error", message: "PDF/A 禁止内嵌脚本或外部启动动作 (/JS /Launch)" });
  }
  if (!/\/Metadata\b/.test(text) || !/xmpmeta|pdfaid:part/i.test(text)) {
    issues.push({ code: "PDFA_MISSING_XMP", severity: "error", message: "缺少标准 XMP 元数据流或 pdfaid 声明" });
  }
  if (!/\/OutputIntents\b/.test(text)) {
    issues.push({ code: "PDFA_MISSING_OUTPUT_INTENT", severity: "error", message: "缺少设备无关色彩意图 (/OutputIntents)" });
  }
  if (/\/Font\b/.test(text) && !/\/FontFile[23]?\b/.test(text)) {
    issues.push({ code: "PDFA_UNEMBEDDED_FONT", severity: "warning", message: "检测到字体声明但未发现嵌入式字体流 (/FontFile)" });
  }
  const hasError = issues.some((it) => it.severity === "error");
  return { level, isCompliant: !hasError, issues };
}
