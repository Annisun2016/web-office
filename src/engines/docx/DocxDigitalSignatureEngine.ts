import { isEnglishLocale } from "../../i18n";
import {
  MIME_SIGNATURE_ORIGIN,
  MIME_SIGNATURE_XML,
  REL_TYPE_SIGNATURE,
  REL_TYPE_SIGNATURE_ORIGIN,
  type DocxDigitalSignatureSummary,
  type DocxSignatureFileEntry,
  type DocxSignatureReference,
  type LiteElement
} from "./DocxTypes";
import { escapeXml, findChildByLocal, findDescendantsByLocal, getAttrByLocal, parseXmlDocument } from "./DocxXmlDom";

function rotateLeft(n: number, s: number): number {
  return ((n << s) | (n >>> (32 - s))) >>> 0;
}

function compressSha1Chunk(view: DataView, offset: number, words: Uint32Array, state: Uint32Array): void {
  for (let i = 0; i < 16; i++) words[i] = view.getUint32(offset + i * 4);
  for (let i = 16; i < 80; i++) words[i] = rotateLeft(words[i - 3] ^ words[i - 8] ^ words[i - 14] ^ words[i - 16], 1);
  let [a, b, c, d, e] = [state[0], state[1], state[2], state[3], state[4]];
  for (let i = 0; i < 80; i++) {
    const f = i < 20 ? ((b & c) | (~b & d)) : i < 40 ? (b ^ c ^ d) : i < 60 ? ((b & c) | (b & d) | (c & d)) : (b ^ c ^ d);
    const k = i < 20 ? 0x5a827999 : i < 40 ? 0x6ed9eba1 : i < 60 ? 0x8f1bbcdc : 0xca62c1d6;
    const temp = (rotateLeft(a, 5) + f + e + k + words[i]) >>> 0;
    [e, d, c, b, a] = [d, c, rotateLeft(b, 30), a, temp];
  }
  state[0] = (state[0] + a) >>> 0;
  state[1] = (state[1] + b) >>> 0;
  state[2] = (state[2] + c) >>> 0;
  state[3] = (state[3] + d) >>> 0;
  state[4] = (state[4] + e) >>> 0;
}

export function computeSha1Bytes(data: Uint8Array): Uint8Array {
  const byteLen = data.length;
  const bitLen = byteLen * 8;
  const extraLen = (56 - ((byteLen + 1) % 64) + 64) % 64;
  const totalLen = byteLen + 1 + extraLen + 8;
  const buffer = new Uint8Array(totalLen);
  buffer.set(data, 0);
  buffer[byteLen] = 0x80;
  const view = new DataView(buffer.buffer);
  view.setUint32(totalLen - 4, bitLen >>> 0);
  view.setUint32(totalLen - 8, Math.floor(bitLen / 0x100000000));
  const state = new Uint32Array([0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0]);
  const words = new Uint32Array(80);
  for (let offset = 0; offset < totalLen; offset += 64) compressSha1Chunk(view, offset, words, state);
  const result = new Uint8Array(20);
  const outView = new DataView(result.buffer);
  for (let idx = 0; idx < 5; idx++) outView.setUint32(idx * 4, state[idx]);
  return result;
}

const B64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export function encodeBase64(bytes: Uint8Array): string {
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;
    parts.push(
      B64_CHARS[(triple >> 18) & 63],
      B64_CHARS[(triple >> 12) & 63],
      i + 1 < bytes.length ? B64_CHARS[(triple >> 6) & 63] : "=",
      i + 2 < bytes.length ? B64_CHARS[triple & 63] : "="
    );
  }
  return parts.join("");
}

export function computeSha1Base64(data: Uint8Array): string {
  return encodeBase64(computeSha1Bytes(data));
}

function normalizeTargetPartName(uri: string): string {
  const clean = uri.split("?")[0].replace(/^\/+/, "");
  return clean.replace(/^word\/\.\.\//, "");
}

function parseSignatureReferences(
  signedInfoEl: LiteElement,
  files: ReadonlyMap<string, Uint8Array>
): DocxSignatureReference[] {
  const refs: DocxSignatureReference[] = [];
  const refEls = findDescendantsByLocal(signedInfoEl, "Reference");
  for (const refEl of refEls) {
    const uri = getAttrByLocal(refEl, "URI") ?? "";
    const digestMethodEl = findDescendantsByLocal(refEl, "DigestMethod")[0];
    const digestMethod = getAttrByLocal(digestMethodEl, "Algorithm") ?? "";
    const digestValEl = findDescendantsByLocal(refEl, "DigestValue")[0];
    const digestValue = (digestValEl?.textContent ?? "").trim();
    const targetPart = normalizeTargetPartName(uri);
    const targetBytes = files.get(targetPart);
    let isValid: boolean | undefined;
    if (targetBytes) {
      const actualDigest = computeSha1Base64(targetBytes);
      isValid = actualDigest === digestValue;
    }
    refs.push({ uri, digestMethod, digestValue, isValid });
  }
  return refs;
}

function extractKeyInfoSummary(sigEl: LiteElement): {
  subjectName?: string;
  issuerName?: string;
  certBase64?: string;
} {
  const subjectEl = findDescendantsByLocal(sigEl, "X509SubjectName")[0];
  const issuerEl = findDescendantsByLocal(sigEl, "X509IssuerName")[0];
  const certEl = findDescendantsByLocal(sigEl, "X509Certificate")[0];
  return {
    subjectName: subjectEl?.textContent.trim() || undefined,
    issuerName: issuerEl?.textContent.trim() || undefined,
    certBase64: certEl?.textContent.trim().replace(/\s+/g, "") || undefined
  };
}

function extractOfficeSignatureProperties(sigEl: LiteElement): {
  signingTime?: string;
  comments?: string;
} {
  const timeEl = findDescendantsByLocal(sigEl, "SignatureTime")[0] ?? findDescendantsByLocal(sigEl, "signingTime")[0];
  const commentsEl = findDescendantsByLocal(sigEl, "SignatureComments")[0] ?? findDescendantsByLocal(sigEl, "comments")[0];
  return {
    signingTime: timeEl?.textContent.trim() || undefined,
    comments: commentsEl?.textContent.trim() || undefined
  };
}

export function parseSingleSignatureXml(
  xmlContent: string,
  files: ReadonlyMap<string, Uint8Array>
): DocxDigitalSignatureSummary | null {
  try {
    const root = parseXmlDocument(xmlContent);
    const sigEl = root.localName === "Signature" ? root : findDescendantsByLocal(root, "Signature")[0];
    if (!sigEl) return null;
    const id = getAttrByLocal(sigEl, "Id") ?? "DocxSignature";
    const signedInfoEl = findChildByLocal(sigEl, "SignedInfo");
    const references = signedInfoEl ? parseSignatureReferences(signedInfoEl, files) : [];
    const hasInvalid = references.some((r) => r.isValid === false);
    const hasUnchecked = references.length === 0 || references.some((r) => r.isValid === undefined);
    const isValid = references.length > 0 && !hasInvalid && !hasUnchecked;
    const status: DocxDigitalSignatureSummary["status"] = hasInvalid ? "TAMPERED" : isValid ? "VALID" : "CORRUPTED";
    const keyInfo = extractKeyInfoSummary(sigEl);
    const props = extractOfficeSignatureProperties(sigEl);
    return {
      id,
      subjectName: keyInfo.subjectName,
      issuerName: keyInfo.issuerName,
      certificateBase64: keyInfo.certBase64,
      signingTime: props.signingTime,
      comments: props.comments,
      references,
      isValid,
      status
    };
  } catch {
    return null;
  }
}

export function parseSignaturesFromArchive(files: ReadonlyMap<string, Uint8Array>): {
  signatures: DocxDigitalSignatureSummary[];
  signatureFiles: DocxSignatureFileEntry[];
} {
  const decoder = new TextDecoder("utf-8");
  const signatures: DocxDigitalSignatureSummary[] = [];
  const signatureFiles: DocxSignatureFileEntry[] = [];
  for (const [name, bytes] of files.entries()) {
    if (name.startsWith("_xmlsignatures/")) {
      signatureFiles.push({ fileName: name, bytes });
      if (name.endsWith(".xml")) {
        const xmlContent = decoder.decode(bytes);
        const sig = parseSingleSignatureXml(xmlContent, files);
        if (sig) signatures.push(sig);
      }
    }
  }
  return { signatures, signatureFiles };
}

export function buildSignatureBannerHtml(signatures: readonly DocxDigitalSignatureSummary[]): string {
  if (signatures.length === 0) return "";
  const isEn = isEnglishLocale();
  const allValid = signatures.every((s) => s.isValid);
  const bgColor = allValid ? "#fefce8" : "#fef2f2";
  const borderColor = allValid ? "#facc15" : "#f87171";
  const iconColor = allValid ? "#ca8a04" : "#dc2626";
  const statusTitle = isEn
    ? (allValid ? "Protected by Digital Signature (Content Verified)" : "Invalid Digital Signature or Document Tampered!")
    : (allValid ? "文档已由数字签名保护（内容未被篡改）" : "数字签名失效或文档已被篡改！");
  const signerNames = signatures.map((s) => s.subjectName || s.id).join(isEn ? ", " : "、");
  const timeInfo = signatures[0]?.signingTime
    ? (isEn ? `Signed: ${signatures[0].signingTime}` : `签署时间：${signatures[0].signingTime}`)
    : "";
  const signerLabel = isEn ? "Signer: " : "签署人：";
  const badgeLabel = isEn ? (allValid ? "Verified" : "Invalid") : (allValid ? "已验证" : "已失效");
  return (
    `<div class="wo-digital-signature-banner" data-wo-signature-banner="1" data-wo-signature-valid="${allValid ? "1" : "0"}" ` +
    `style="display:flex;align-items:center;justify-content:space-between;padding:8px 16px;background:${bgColor};border-bottom:1px solid ${borderColor};font-size:12px;color:#1e293b;position:sticky;top:0;z-index:99;">` +
    `<div style="display:flex;align-items:center;gap:10px;">` +
    `<span style="color:${iconColor};font-size:16px;font-weight:700;">${allValid ? "🔒" : "⚠️"}</span>` +
    `<div>` +
    `<span style="font-weight:700;color:${iconColor};">${escapeXml(statusTitle)}</span>` +
    `<span style="margin-left:8px;color:#475569;">${signerLabel}${escapeXml(signerNames)} ${escapeXml(timeInfo)}</span>` +
    `</div>` +
    `</div>` +
    `<span style="padding:2px 8px;border-radius:4px;background:#fff;border:1px solid ${borderColor};font-size:11px;color:${iconColor};font-weight:600;">` +
    `${badgeLabel}` +
    `</span>` +
    `</div>`
  );
}

export function buildOriginSigsRelsXml(signaturePartNames: readonly string[]): string {
  const items = signaturePartNames
    .map((name, idx) => {
      const target = name.replace(/^_xmlsignatures\//, "");
      return `<Relationship Id="rId${idx + 1}" Type="${REL_TYPE_SIGNATURE}" Target="${escapeXml(target)}"/>`;
    })
    .join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items}</Relationships>`;
}

export {
  MIME_SIGNATURE_ORIGIN,
  MIME_SIGNATURE_XML,
  REL_TYPE_SIGNATURE,
  REL_TYPE_SIGNATURE_ORIGIN
};
