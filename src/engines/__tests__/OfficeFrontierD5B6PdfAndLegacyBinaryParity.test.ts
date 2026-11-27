import { describe, expect, it } from "vitest";
import { buildCfbfArchive } from "../Ole2CfbfCodec";
import {
  blendPdfChannel,
  buildOcrOverlayLayerHtml,
  buildPdfInvisibleOcrTextStream,
  computeSoftMaskFactor,
  convertCmykToSrgb,
  convertSeparationTintToSrgb,
  decodePdfPermissionsMask,
  extractPdfDigitalSignatures,
  parsePdfEncryptDict,
  rc4TransformBytes
} from "../PdfFrontierSecurityColorOcrEngine";
import {
  buildLegacyXlsBiff8Bytes,
  parseLegacyDocBytes,
  parseLegacyPptBytes,
  parseLegacyXlsBiff8Bytes
} from "../LegacyOfficeBinaryCodecs";

const ENCODER = new TextEncoder();

describe("第五阶段 D-01..D-05 PDF 高阶安全、色彩、混合组与 OCR 实证", () => {
  it("D-01: 加密字典解析、权限掩码解码与 RC4 加解密对称无损", () => {
    const encPdf = "%PDF-1.7\n1 0 obj << /Filter /Standard /V 4 /R 4 /Length 128 /CFM /AESV2 /P -3904 >> endobj";
    const info = parsePdfEncryptDict(encPdf);
    expect(info.isEncrypted).toBe(true);
    expect(info.algorithm).toBe("AES-128");
    expect(info.keyLengthBits).toBe(128);

    const perms = decodePdfPermissionsMask(0xfffff0c4);
    expect(perms.canPrint).toBe(true);
    expect(perms.canModify).toBe(false);
    expect(perms.canCopyText).toBe(false);

    const key = ENCODER.encode("office-secret-key");
    const plain = ENCODER.encode("Confidential PDF Stream Payload");
    const cipher = rc4TransformBytes(key, plain);
    expect(cipher).not.toEqual(plain);
    expect(rc4TransformBytes(key, cipher)).toEqual(plain);
  });

  it("D-02: 数字签名 /ByteRange /SubFilter 提取与文档范围覆盖校验", () => {
    const fakePdf = "%PDF-1.7\n<< /Type /Sig /SubFilter /adbe.pkcs7.detached /Reason (Approved) /M (D:20261127100000+08'00') /ByteRange [0 20 30 120] /Contents <AABBCCDD> >>";
    const bytes = ENCODER.encode(fakePdf);
    const fixedPdf = fakePdf.replace("120", String(bytes.length - 30 + (String(bytes.length - 30).length - 3)));
    const fixedBytes = ENCODER.encode(fixedPdf);
    const sigs = extractPdfDigitalSignatures(fixedBytes);
    expect(sigs.length).toBe(1);
    expect(sigs[0].subFilter).toBe("adbe.pkcs7.detached");
    expect(sigs[0].reason).toBe("Approved");
    expect(sigs[0].coversEntireDocument).toBe(true);
    expect(sigs[0].contentsHexLength).toBe(8);
  });

  it("D-03 & D-04: DeviceCMYK/Separation 色域转换、16 种混合模式与 Luminosity 软遮罩", () => {
    expect(convertCmykToSrgb(0, 1, 1, 0)).toEqual([255, 0, 0]);
    expect(convertSeparationTintToSrgb(0.5, [1, 0, 0, 0])).toEqual([128, 255, 255]);
    expect(blendPdfChannel(0.5, 0.5, "Multiply")).toBeCloseTo(0.25, 5);
    expect(blendPdfChannel(0.5, 0.5, "Screen")).toBeCloseTo(0.75, 5);
    expect(blendPdfChannel(0.8, 0.3, "Difference")).toBeCloseTo(0.5, 5);
    expect(computeSoftMaskFactor(255, 255, 255, 0.4, "Luminosity")).toBeCloseTo(1, 3);
    expect(computeSoftMaskFactor(255, 255, 255, 0.4, "Alpha")).toBeCloseTo(0.4, 3);
  });

  it("D-05: OCR 透明可检索 HTML 叠加层与双层 PDF 3 Tr 不可见文本流", () => {
    const words = [{ text: "合同编号", xPct: 10, yPct: 12, widthPct: 18, heightPct: 4, fontSizePt: 12 }];
    const html = buildOcrOverlayLayerHtml(words);
    expect(html).toContain('data-wo-ocr-layer="1"');
    expect(html).toContain("合同编号");
    const stream = buildPdfInvisibleOcrTextStream(words);
    expect(stream).toContain("3 Tr");
    expect(stream).toContain("(合同编号) Tj");
  });
});

describe("第六阶段 B-02..B-04 旧版 .doc / .xls / .ppt 二进制格式深度兼容实证", () => {
  it("B-02: Word 97-2003 (.doc) FIB + Clx Piece Table 解析 UTF-16LE 中文段落", () => {
    const text = "第一段正文\r第二段总结\r";
    const textOffset = 0x200;
    const wordDoc = new Uint8Array(textOffset + text.length * 2 + 16);
    const wdView = new DataView(wordDoc.buffer);
    wdView.setUint16(0, 0xa5ec, true);
    wdView.setUint16(0x000a, 0x0200, true); // fWhichTblStm = 1Table
    for (let i = 0; i < text.length; i += 1) wdView.setUint16(textOffset + i * 2, text.charCodeAt(i), true);

    const pcdtLen = 4 + 4 + 8;
    const tableStream = new Uint8Array(5 + pcdtLen);
    const tbView = new DataView(tableStream.buffer);
    tableStream[0] = 0x02;
    tbView.setUint32(1, pcdtLen, true);
    tbView.setUint32(5, 0, true);
    tbView.setUint32(9, text.length, true);
    tbView.setUint32(13 + 2, textOffset, true); // bit30=0 => UTF-16LE

    wdView.setUint32(0x01a2, 0, true);
    wdView.setUint32(0x01a6, tableStream.length, true);

    const docBin = buildCfbfArchive([
      { name: "WordDocument", content: wordDoc },
      { name: "1Table", content: tableStream }
    ]);
    const parsed = parseLegacyDocBytes(docBin);
    expect(parsed.paragraphs).toEqual(["第一段正文", "第二段总结"]);
    expect(parsed.html).toContain("<p>第一段正文</p>");
  });

  it("B-03: Excel 97-2003 (.xls) BIFF8 构建与解析双向无损往返", () => {
    const xlsBin = buildLegacyXlsBiff8Bytes("Sales", { A1: "华东区", B1: "1280.5", A2: "总计" });
    const sheets = parseLegacyXlsBiff8Bytes(xlsBin);
    expect(sheets.length).toBe(1);
    expect(sheets[0].sheetName).toBe("Sales");
    expect(sheets[0].cells.A1).toBe("华东区");
    expect(sheets[0].cells.B1).toBe("1280.5");
    expect(sheets[0].cells.A2).toBe("总计");
  });

  it("B-04: PowerPoint 97-2003 (.ppt) SlideContainer 与 TextCharsAtom 解析", () => {
    const title = "季度汇报";
    const textAtom = new Uint8Array(8 + title.length * 2);
    const taView = new DataView(textAtom.buffer);
    taView.setUint16(0, 0x0000, true);
    taView.setUint16(2, 0x0fa0, true); // TextCharsAtom
    taView.setUint32(4, title.length * 2, true);
    for (let i = 0; i < title.length; i += 1) taView.setUint16(8 + i * 2, title.charCodeAt(i), true);

    const slideContainer = new Uint8Array(8 + textAtom.length);
    const scView = new DataView(slideContainer.buffer);
    scView.setUint16(0, 0x000f, true); // container recVer=0x0F
    scView.setUint16(2, 0x03ee, true); // SlideContainer
    scView.setUint32(4, textAtom.length, true);
    slideContainer.set(textAtom, 8);

    const pptBin = buildCfbfArchive([{ name: "PowerPoint Document", content: slideContainer }]);
    const slides = parseLegacyPptBytes(pptBin);
    expect(slides.length).toBe(1);
    expect(slides[0].texts).toEqual(["季度汇报"]);
  });
});
