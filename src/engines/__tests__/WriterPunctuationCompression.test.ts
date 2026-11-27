import { describe, expect, it } from "vitest";
import {
  isPunctuationCompressible,
  calculateCharCompression,
  applyPunctuationCompression
} from "../typo/TypoPunctuationCompression";
import { layoutTypoParagraph } from "../typo/TypoParagraphLayouter";
import { exportWriterDocToDocxBytes, importDocxBytesToWriterDoc } from "../DocxCodec";
import { decodeZipArchive } from "../ZipArchiveCodec";
import { NORMAL_ENV, para } from "../typo/__tests__/fixtures";
import type { TypoAtom } from "../typo/TypoModel";

describe("7.4 中文字符宽度压缩与公文标点挤压规则", () => {
  it("正确识别可压缩标点并计算行首、行尾及相邻挤压比例", () => {
    expect(isPunctuationCompressible("。")).toBe(true);
    expect(isPunctuationCompressible("《")).toBe(true);
    expect(isPunctuationCompressible("中")).toBe(false);

    // 行首前置标点挤压前半 0.5
    const headRes = calculateCharCompression("《", undefined, true, false);
    expect(headRes.compressLeadRatio).toBe(0.5);
    expect(headRes.compressTrailRatio).toBe(0);

    // 行尾后置标点挤压后半 0.5
    const tailRes = calculateCharCompression("》", undefined, false, true);
    expect(tailRes.compressLeadRatio).toBe(0);
    expect(tailRes.compressTrailRatio).toBe(0.5);

    // 相邻标点：句号接右单引号，句号挤压后半 0.5
    const pairRes = calculateCharCompression("。", "」", false, false);
    expect(pairRes.compressTrailRatio).toBe(0.5);
  });

  it("applyPunctuationCompression 对原子序列正确注入半角挤压数值", () => {
    const dummyFace = { cssFamily: "SimSun", weight: 400, italic: false };
    const atoms: TypoAtom[] = [
      {
        text: "“",
        runIndex: 0,
        charOffset: 0,
        kind: "ideograph",
        lastKind: "ideograph",
        isEastAsian: true,
        fontSizeTw: 210,
        face: dummyFace,
        advanceTw: 210,
        compressLeadTw: 0,
        compressTrailTw: 0,
        autoSpaceBeforeTw: 0,
        glueToNext: false,
        noLineStart: false,
        noLineEnd: true,
        hangable: false
      },
      {
        text: "中",
        runIndex: 0,
        charOffset: 1,
        kind: "ideograph",
        lastKind: "ideograph",
        isEastAsian: true,
        fontSizeTw: 210,
        face: dummyFace,
        advanceTw: 210,
        compressLeadTw: 0,
        compressTrailTw: 0,
        autoSpaceBeforeTw: 0,
        glueToNext: false,
        noLineStart: false,
        noLineEnd: false,
        hangable: false
      },
      {
        text: "。",
        runIndex: 0,
        charOffset: 2,
        kind: "ideograph",
        lastKind: "ideograph",
        isEastAsian: true,
        fontSizeTw: 210,
        face: dummyFace,
        advanceTw: 210,
        compressLeadTw: 0,
        compressTrailTw: 0,
        autoSpaceBeforeTw: 0,
        glueToNext: false,
        noLineStart: true,
        noLineEnd: false,
        hangable: true
      },
      {
        text: "”",
        runIndex: 0,
        charOffset: 3,
        kind: "ideograph",
        lastKind: "ideograph",
        isEastAsian: true,
        fontSizeTw: 210,
        face: dummyFace,
        advanceTw: 210,
        compressLeadTw: 0,
        compressTrailTw: 0,
        autoSpaceBeforeTw: 0,
        glueToNext: false,
        noLineStart: true,
        noLineEnd: false,
        hangable: false
      }
    ];

    applyPunctuationCompression(atoms);

    // 开头前置标点 “ 挤压前半 105tw
    expect(atoms[0].compressLeadTw).toBe(105);
    // 句号紧邻右引号，句号挤压后半 105tw
    expect(atoms[2].compressTrailTw).toBe(105);
    // 结尾右引号 ” 挤压后半 105tw
    expect(atoms[3].compressTrailTw).toBe(105);
  });

  it("排版引擎在启用 noPunctuationKerning 时禁止标点挤压，保持全角占宽", () => {
    const text = "说。」好";
    // 默认启用挤压：句号宽度从 210tw 挤压为 105tw
    const layoutCompressed = layoutTypoParagraph(para(text), NORMAL_ENV);
    const glyphsComp = layoutCompressed.lines[0].glyphs;
    expect(glyphsComp[1].widthTw).toBe(105);

    // 设置 noPunctuationKerning: true：句号禁止挤压，维持 210tw 全宽
    const layoutNoKern = layoutTypoParagraph(para(text, { noPunctuationKerning: true }), NORMAL_ENV);
    const glyphsNoKern = layoutNoKern.lines[0].glyphs;
    expect(glyphsNoKern[1].widthTw).toBe(210);
  });

  it("Docx 编解码器支持 noPunctuationKerning 双向无损往返", async () => {
    const srcHtml = '<p data-wo-no-punct-kerning="1">禁止标点压缩的公文段落</p>';
    const bytes = exportWriterDocToDocxBytes(srcHtml);
    const archive = await decodeZipArchive(bytes);
    const docXml = new TextDecoder().decode(archive.get("word/document.xml") ?? new Uint8Array());

    expect(docXml).toContain("<w:noPunctuationKerning/>");

    const imported = await importDocxBytesToWriterDoc(bytes);
    expect(imported.html).toContain('data-wo-no-punct-kerning="1"');
  });
});
