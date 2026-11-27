/**
 * 电子表格 (ET) 工作表保护、OOXML 密码哈希往返与单元格锁定状态机
 * 对齐 ECMA-376 SpreadsheetML sheetProtection 规范（支持 SHA-256 加盐迭代哈希与 16-bit Legacy 哈希兼容校验）
 */

export interface IEtProtectionOptions {
  allowSelectLockedCells: boolean;
  allowSelectUnlockedCells: boolean;
  allowFormatCells: boolean;
  allowInsertRows: boolean;
  allowInsertColumns: boolean;
  allowDeleteRows: boolean;
  allowDeleteColumns: boolean;
}

export interface EtSheetProtectionMeta {
  algorithmName?: string;
  hashValue?: string;
  saltValue?: string;
  spinCount?: number;
  password?: string;
}

const DEFAULT_PROTECTION_SPIN_COUNT = 1000;
const SALT_BYTE_LENGTH = 16;

const SHA256_ROUND_CONSTANTS: ReadonlyArray<number> = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
];

const SHA256_INIT_STATE: ReadonlyArray<number> = [
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
  0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
];

function rotateRight32(wordVal: number, shiftBits: number): number {
  return (wordVal >>> shiftBits) | (wordVal << (32 - shiftBits));
}

function padSha256Message(inputBytes: Uint8Array): Uint8Array {
  const bitLen = inputBytes.byteLength * 8;
  const totalLen = Math.ceil((inputBytes.byteLength + 9) / 64) * 64;
  const padded = new Uint8Array(totalLen);
  padded.set(inputBytes, 0);
  padded[inputBytes.byteLength] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(totalLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(totalLen - 4, bitLen >>> 0, false);
  return padded;
}

function compressSha256Block(state: Uint32Array, blockView: DataView, byteOffset: number): void {
  const words = new Uint32Array(64);
  for (let i = 0; i < 16; i += 1) {
    words[i] = blockView.getUint32(byteOffset + i * 4, false);
  }
  for (let i = 16; i < 64; i += 1) {
    const sig0 = rotateRight32(words[i - 15], 7) ^ rotateRight32(words[i - 15], 18) ^ (words[i - 15] >>> 3);
    const sig1 = rotateRight32(words[i - 2], 17) ^ rotateRight32(words[i - 2], 19) ^ (words[i - 2] >>> 10);
    words[i] = (words[i - 16] + sig0 + words[i - 7] + sig1) >>> 0;
  }
  let [regA, regB, regC, regD, regE, regF, regG, regH] = state;
  for (let i = 0; i < 64; i += 1) {
    const sum1 = rotateRight32(regE, 6) ^ rotateRight32(regE, 11) ^ rotateRight32(regE, 25);
    const chooseVal = (regE & regF) ^ (~regE & regG);
    const temp1 = (regH + sum1 + chooseVal + SHA256_ROUND_CONSTANTS[i] + words[i]) >>> 0;
    const sum0 = rotateRight32(regA, 2) ^ rotateRight32(regA, 13) ^ rotateRight32(regA, 22);
    const majVal = (regA & regB) ^ (regA & regC) ^ (regB & regC);
    const temp2 = (sum0 + majVal) >>> 0;
    regH = regG; regG = regF; regF = regE; regE = (regD + temp1) >>> 0;
    regD = regC; regC = regB; regB = regA; regA = (temp1 + temp2) >>> 0;
  }
  const deltas = [regA, regB, regC, regD, regE, regF, regG, regH];
  for (let i = 0; i < 8; i += 1) state[i] = (state[i] + deltas[i]) >>> 0;
}

export function computeSha256BytesSync(inputBytes: Uint8Array): Uint8Array {
  const padded = padSha256Message(inputBytes);
  const state = new Uint32Array(SHA256_INIT_STATE);
  const blockView = new DataView(padded.buffer);
  for (let offset = 0; offset < padded.byteLength; offset += 64) {
    compressSha256Block(state, blockView, offset);
  }
  const digest = new Uint8Array(32);
  const outView = new DataView(digest.buffer);
  for (let i = 0; i < 8; i += 1) {
    outView.setUint32(i * 4, state[i], false);
  }
  return digest;
}

function encodeBytesBase64(bytes: Uint8Array): string {
  let binaryStr = "";
  for (let i = 0; i < bytes.byteLength; i += 1) {
    binaryStr += String.fromCharCode(bytes[i]);
  }
  return btoa(binaryStr);
}

function decodeBase64Bytes(encoded: string): Uint8Array | null {
  try {
    const binaryStr = atob(encoded.trim());
    const bytes = new Uint8Array(binaryStr.length);
    for (let i = 0; i < binaryStr.length; i += 1) {
      bytes[i] = binaryStr.charCodeAt(i) & 0xff;
    }
    return bytes;
  } catch (err: unknown) {
    return err instanceof Error ? null : null;
  }
}

function encodeUtf16LeBytes(rawStr: string): Uint8Array {
  const out = new Uint8Array(rawStr.length * 2);
  for (let i = 0; i < rawStr.length; i += 1) {
    const codeUnit = rawStr.charCodeAt(i);
    out[i * 2] = codeUnit & 0xff;
    out[i * 2 + 1] = (codeUnit >>> 8) & 0xff;
  }
  return out;
}

function generateSaltBytes(): Uint8Array {
  const salt = new Uint8Array(SALT_BYTE_LENGTH);
  if (typeof globalThis.crypto !== "undefined" && typeof globalThis.crypto.getRandomValues === "function") {
    globalThis.crypto.getRandomValues(salt);
    return salt;
  }
  let seedVal = (Date.now() ^ 0x9e3779b9) >>> 0;
  for (let i = 0; i < SALT_BYTE_LENGTH; i += 1) {
    seedVal = (Math.imul(seedVal, 1664525) + 1013904223) >>> 0;
    salt[i] = (seedVal >>> 16) & 0xff;
  }
  return salt;
}

function computeOoxmlIteratedSha256Base64(plainPassword: string, saltBytes: Uint8Array, spinCount: number): string {
  const pwdBytes = encodeUtf16LeBytes(plainPassword);
  const initialBuf = new Uint8Array(saltBytes.byteLength + pwdBytes.byteLength);
  initialBuf.set(saltBytes, 0);
  initialBuf.set(pwdBytes, saltBytes.byteLength);
  let digest = computeSha256BytesSync(initialBuf);
  const iterBuf = new Uint8Array(4 + 32);
  const iterView = new DataView(iterBuf.buffer);
  const safeSpins = Math.max(0, Math.min(200_000, Math.trunc(spinCount)));
  for (let i = 0; i < safeSpins; i += 1) {
    iterView.setUint32(0, i, true);
    iterBuf.set(digest, 4);
    digest = computeSha256BytesSync(iterBuf);
  }
  return encodeBytesBase64(digest);
}

export function computeLegacyOoxmlPasswordHex(plainPassword: string): string {
  let hashVal = 0;
  for (let i = plainPassword.length - 1; i >= 0; i -= 1) {
    hashVal = (((hashVal >>> 14) & 0x01) | ((hashVal << 1) & 0x7fff)) ^ plainPassword.charCodeAt(i);
  }
  hashVal = (((hashVal >>> 14) & 0x01) | ((hashVal << 1) & 0x7fff)) ^ plainPassword.length ^ 0xce4b;
  return (hashVal & 0xffff).toString(16).toUpperCase().padStart(4, "0");
}

function constantTimeStringEqual(leftStr: string, rightStr: string): boolean {
  if (leftStr.length !== rightStr.length) return false;
  let diffMask = 0;
  for (let i = 0; i < leftStr.length; i += 1) {
    diffMask |= leftStr.charCodeAt(i) ^ rightStr.charCodeAt(i);
  }
  return diffMask === 0;
}

export function hasSheetProtectionPassword(meta?: EtSheetProtectionMeta): boolean {
  if (!meta) return false;
  return Boolean((meta.hashValue && meta.hashValue.trim() !== "") || (meta.password && meta.password.trim() !== ""));
}

export function createSheetProtectionPasswordMeta(
  plainPassword: string,
  customSaltBytes?: Uint8Array,
  spinCount = DEFAULT_PROTECTION_SPIN_COUNT
): EtSheetProtectionMeta {
  const saltBytes = customSaltBytes ?? generateSaltBytes();
  const safeSpins = Math.max(1, Math.min(100_000, Math.trunc(spinCount)));
  return {
    algorithmName: "SHA-256",
    saltValue: encodeBytesBase64(saltBytes),
    spinCount: safeSpins,
    hashValue: computeOoxmlIteratedSha256Base64(plainPassword, saltBytes, safeSpins)
  };
}

export function verifySheetProtectionPassword(plainPassword: string, meta?: EtSheetProtectionMeta): boolean {
  if (!hasSheetProtectionPassword(meta)) return true;
  if (!plainPassword) return false;
  if (meta?.hashValue && meta.saltValue) {
    const algUpper = (meta.algorithmName ?? "SHA-256").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (algUpper === "SHA256") {
      const saltBytes = decodeBase64Bytes(meta.saltValue);
      if (!saltBytes) return false;
      const computed = computeOoxmlIteratedSha256Base64(plainPassword, saltBytes, meta.spinCount ?? 0);
      return constantTimeStringEqual(computed, meta.hashValue.trim());
    }
    return false;
  }
  if (meta?.password) {
    const expectedUpper = meta.password.trim().toUpperCase();
    return constantTimeStringEqual(computeLegacyOoxmlPasswordHex(plainPassword), expectedUpper);
  }
  return false;
}

export class EtSheetProtectionEngine {
  private isProtected = false;
  private protectionMeta?: EtSheetProtectionMeta;
  private options: IEtProtectionOptions = {
    allowSelectLockedCells: true,
    allowSelectUnlockedCells: true,
    allowFormatCells: false,
    allowInsertRows: false,
    allowInsertColumns: false,
    allowDeleteRows: false,
    allowDeleteColumns: false
  };

  public protectSheet(password?: string, customOptions?: Partial<IEtProtectionOptions>): void {
    this.isProtected = true;
    this.protectionMeta = password ? createSheetProtectionPasswordMeta(password) : undefined;
    if (customOptions) {
      this.options = { ...this.options, ...customOptions };
    }
  }

  public setProtectionMeta(meta?: EtSheetProtectionMeta, isProtectedFlag = true): void {
    this.isProtected = isProtectedFlag;
    this.protectionMeta = meta ? { ...meta } : undefined;
  }

  public getProtectionMeta(): Readonly<EtSheetProtectionMeta> | undefined {
    return this.protectionMeta ? { ...this.protectionMeta } : undefined;
  }

  public unprotectSheet(password?: string): boolean {
    if (!this.isProtected) return true;
    if (hasSheetProtectionPassword(this.protectionMeta)) {
      if (!password || !verifySheetProtectionPassword(password, this.protectionMeta)) {
        return false;
      }
    }
    this.isProtected = false;
    this.protectionMeta = undefined;
    return true;
  }

  public isSheetProtected(): boolean {
    return this.isProtected;
  }

  public canEditCell(isCellLocked: boolean): boolean {
    if (!this.isProtected) return true;
    return !isCellLocked;
  }

  public getProtectionOptions(): Readonly<IEtProtectionOptions> {
    return this.options;
  }
}
