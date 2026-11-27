import { describe, expect, it } from "vitest";
import { decodeZipArchive, encodeZipStoreArchive } from "../ZipArchiveCodec";
import { exportWriterDocToDocxBytes } from "../docx/DocxBlockExporter";
import { importDocxBytesToWriterDoc } from "../docx/DocxBlockImporter";
import {
  computeSha1Base64,
  MIME_SIGNATURE_ORIGIN,
  MIME_SIGNATURE_XML,
  REL_TYPE_SIGNATURE_ORIGIN
} from "../docx/DocxDigitalSignatureEngine";

describe("Writer 8.3 数字签名部件保留与防篡改验证", () => {
  it("SHA-1 摘要计算能够输出符合标准的 Base64 哈希", () => {
    const encoder = new TextEncoder();
    const digestEmpty = computeSha1Base64(encoder.encode(""));
    expect(digestEmpty).toBe("2jmj7l5rSw0yVb/vlWAYkK/YBwk=");

    const digestAbc = computeSha1Base64(encoder.encode("abc"));
    expect(digestAbc).toBe("qZk+NkcGgWq6PiVxeFDCbJzQ2J0=");
  });

  it("能够正确解析原版 DOCX 数字签名并执行完整性校验（有效签名）", async () => {
    const encoder = new TextEncoder();
    const docXmlContent =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
      `<w:body><w:p><w:r><w:t>保密决议正文内容</w:t></w:r></w:p></w:body></w:document>`;
    const docBytes = encoder.encode(docXmlContent);
    const expectedDigest = computeSha1Base64(docBytes);

    const sig1Xml =
      `<?xml version="1.0" encoding="UTF-8"?>` +
      `<Signature xmlns="http://www.w3.org/2000/09/xmldsig#" Id="PackageSignature">` +
      `<SignedInfo>` +
      `<CanonicalizationMethod Algorithm="http://www.w3.org/TR/2001/REC-xml-c14n-20010315"/>` +
      `<SignatureMethod Algorithm="http://www.w3.org/2000/09/xmldsig#rsa-sha1"/>` +
      `<Reference URI="/word/document.xml?ContentType=application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml">` +
      `<DigestMethod Algorithm="http://www.w3.org/2000/09/xmldsig#sha1"/>` +
      `<DigestValue>${expectedDigest}</DigestValue>` +
      `</Reference>` +
      `</SignedInfo>` +
      `<SignatureValue>MockSigVal</SignatureValue>` +
      `<KeyInfo>` +
      `<X509Data>` +
      `<X509SubjectName>CN=张三, O=研发部, C=CN</X509SubjectName>` +
      `<X509IssuerName>CN=GlobalSign, O=GlobalSign</X509IssuerName>` +
      `<X509Certificate>MIIBxxxx</X509Certificate>` +
      `</X509Data>` +
      `</KeyInfo>` +
      `<Object>` +
      `<SignatureProperties>` +
      `<SignatureTime>2026-11-20T12:00:00Z</SignatureTime>` +
      `<SignatureComments>经董事会批准确认</SignatureComments>` +
      `</SignatureProperties>` +
      `</Object>` +
      `</Signature>`;

    const rootRelsXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>` +
      `<Relationship Id="rIdOrigin" Type="${REL_TYPE_SIGNATURE_ORIGIN}" Target="_xmlsignatures/origin.sigs"/>` +
      `</Relationships>`;

    const docxBytes = encodeZipStoreArchive([
      { fileName: "[Content_Types].xml", content: encoder.encode('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>') },
      { fileName: "_rels/.rels", content: encoder.encode(rootRelsXml) },
      { fileName: "word/document.xml", content: docBytes },
      { fileName: "_xmlsignatures/origin.sigs", content: encoder.encode("") },
      { fileName: "_xmlsignatures/sig1.xml", content: encoder.encode(sig1Xml) }
    ]);

    const imported = await importDocxBytesToWriterDoc(docxBytes);
    expect(imported.signatures).toHaveLength(1);
    const sig = imported.signatures![0];
    expect(sig.isValid).toBe(true);
    expect(sig.status).toBe("VALID");
    expect(sig.subjectName).toBe("CN=张三, O=研发部, C=CN");
    expect(sig.issuerName).toBe("CN=GlobalSign, O=GlobalSign");
    expect(sig.signingTime).toBe("2026-11-20T12:00:00Z");
    expect(sig.comments).toBe("经董事会批准确认");

    expect(imported.html).toContain('class="wo-digital-signature-banner"');
    expect(imported.html).toContain('data-wo-signature-valid="1"');
    expect(imported.html).toContain("已验证");
    expect(imported.html).toContain("CN=张三, O=研发部, C=CN");
  });

  it("当被签名部件内容被篡改时，能够准确侦测并标记 TAMPERED 状态", async () => {
    const encoder = new TextEncoder();
    const tamperedDocXml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>已被篡改的正文</w:t></w:r></w:p></w:body></w:document>`;
    const wrongDigest = "WrongDigestValueDummy123=";

    const sig1Xml =
      `<?xml version="1.0" encoding="UTF-8"?>` +
      `<Signature xmlns="http://www.w3.org/2000/09/xmldsig#" Id="PackageSignature">` +
      `<SignedInfo>` +
      `<Reference URI="/word/document.xml">` +
      `<DigestMethod Algorithm="http://www.w3.org/2000/09/xmldsig#sha1"/>` +
      `<DigestValue>${wrongDigest}</DigestValue>` +
      `</Reference>` +
      `</SignedInfo>` +
      `<KeyInfo><X509Data><X509SubjectName>CN=李四</X509SubjectName></X509Data></KeyInfo>` +
      `</Signature>`;

    const docxBytes = encodeZipStoreArchive([
      { fileName: "[Content_Types].xml", content: encoder.encode('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>') },
      { fileName: "_rels/.rels", content: encoder.encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>') },
      { fileName: "word/document.xml", content: encoder.encode(tamperedDocXml) },
      { fileName: "_xmlsignatures/origin.sigs", content: encoder.encode("") },
      { fileName: "_xmlsignatures/sig1.xml", content: encoder.encode(sig1Xml) }
    ]);

    const imported = await importDocxBytesToWriterDoc(docxBytes);
    expect(imported.signatures).toHaveLength(1);
    const sig = imported.signatures![0];
    expect(sig.isValid).toBe(false);
    expect(sig.status).toBe("TAMPERED");
    expect(sig.references[0].isValid).toBe(false);

    expect(imported.html).toContain('data-wo-signature-valid="0"');
    expect(imported.html).toContain("数字签名失效或文档已被篡改");
    expect(imported.html).toContain("已失效");
  });

  it("重打包默认剥离失效签名，显式指定 preserveSignatures 时完整保留 _xmlsignatures/ 部件", async () => {
    const encoder = new TextEncoder();
    const mockSigBytes = encoder.encode("<Signature>MockXml</Signature>");
    const mockOriginBytes = encoder.encode("");

    const signatureFiles = [
      { fileName: "_xmlsignatures/origin.sigs", bytes: mockOriginBytes },
      { fileName: "_xmlsignatures/sig1.xml", bytes: mockSigBytes }
    ];

    const html = "<p>正文内容测试</p>";
    const defaultStrippedZip = await decodeZipArchive(exportWriterDocToDocxBytes(html, { signatureFiles }));
    expect(defaultStrippedZip.has("_xmlsignatures/sig1.xml")).toBe(false);

    const exportedBytes = exportWriterDocToDocxBytes(html, {
      signatureFiles,
      preserveSignatures: true
    });

    const zipFiles = await decodeZipArchive(exportedBytes);
    expect(zipFiles.has("_xmlsignatures/origin.sigs")).toBe(true);
    expect(zipFiles.has("_xmlsignatures/sig1.xml")).toBe(true);

    const rootRels = new TextDecoder().decode(zipFiles.get("_rels/.rels")!);
    expect(rootRels).toContain(REL_TYPE_SIGNATURE_ORIGIN);
    expect(rootRels).toContain('Target="_xmlsignatures/origin.sigs"');

    const contentTypes = new TextDecoder().decode(zipFiles.get("[Content_Types].xml")!);
    expect(contentTypes).toContain(MIME_SIGNATURE_ORIGIN);
    expect(contentTypes).toContain(MIME_SIGNATURE_XML);
  });
});
