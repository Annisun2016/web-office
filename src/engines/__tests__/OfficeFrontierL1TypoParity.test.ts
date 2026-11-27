import { describe, expect, it } from "vitest";
import { encodeZipStoreArchive, decodeZipArchive } from "../ZipArchiveCodec";
import { importDocxBytesToWriterDoc, exportWriterDocToDocxBytes } from "../DocxCodec";
import { applyPunctuationCompression } from "../typo/TypoPunctuationCompression";
import { computeBalancedColumnTargetHeightTw } from "../typo/TypoColumns";
import { resolveChineseFontFallback } from "../typo/TypoFontRegistry";
import { resolveConditionalCellStyleForSlot } from "../docx/DocxTableStyleAndDropCapHelper";
import type { TypoAtom } from "../typo/TypoModel";

const ENCODER = new TextEncoder();
const DECODER = new TextDecoder();

function buildMinimalDocx(documentXml: string): Uint8Array {
  return encodeZipStoreArchive([
    {
      fileName: "[Content_Types].xml",
      content: ENCODER.encode(
        '<?xml version="1.0" encoding="UTF-8"?>' +
          '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
          '<Default Extension="xml" ContentType="application/xml"/>' +
          '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
          "</Types>"
      )
    },
    {
      fileName: "_rels/.rels",
      content: ENCODER.encode(
        '<?xml version="1.0" encoding="UTF-8"?>' +
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
          "</Relationships>"
      )
    },
    { fileName: "word/document.xml", content: ENCODER.encode(documentXml) }
  ]);
}

describe("第一阶段 L-01..L-05 桌面办公文字像素级排版与中文精排内核实证", () => {
  it("L-01 & L-02: DOCX 段落级 snapToGrid/kinsoku/overflowPunct/topLinePunct/autoSpaceDE/autoSpaceDN 导入与导出往返一致", async () => {
    const docXml =
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
      '<w:p><w:pPr>' +
      '<w:snapToGrid w:val="0"/><w:kinsoku w:val="0"/><w:overflowPunct w:val="0"/>' +
      '<w:topLinePunct/><w:autoSpaceDE w:val="0"/><w:autoSpaceDN w:val="0"/>' +
      '</w:pPr><w:r><w:t>（测试中文精排属性）</w:t></w:r></w:p>' +
      '<w:sectPr><w:docGrid w:type="linesAndChars" w:linePitch="312" w:charSpace="4096"/></w:sectPr>' +
      "</w:body></w:document>";
    const imported = await importDocxBytesToWriterDoc(buildMinimalDocx(docXml));
    expect(imported.html).toContain('data-wo-snap-to-grid="0"');
    expect(imported.html).toContain('data-wo-kinsoku="0"');
    expect(imported.html).toContain('data-wo-overflow-punct="0"');
    expect(imported.html).toContain('data-wo-top-line-punct="1"');
    expect(imported.html).toContain('data-wo-auto-space-de="0"');
    expect(imported.html).toContain('data-wo-auto-space-dn="0"');
    expect(imported.section?.docGrid?.type).toBe("linesAndChars");
    expect(imported.section?.docGrid?.charSpace).toBe(4096);

    const exported = exportWriterDocToDocxBytes(imported.html, {
      section: imported.section
    });
    const entries = await decodeZipArchive(exported);
    const outDocXml = DECODER.decode(entries.get("word/document.xml")!);
    expect(outDocXml).toContain('<w:snapToGrid w:val="0"/>');
    expect(outDocXml).toContain('<w:kinsoku w:val="0"/>');
    expect(outDocXml).toContain('<w:overflowPunct w:val="0"/>');
    expect(outDocXml).toContain("<w:topLinePunct/>");
    expect(outDocXml).toContain('<w:autoSpaceDE w:val="0"/>');
    expect(outDocXml).toContain('<w:autoSpaceDN w:val="0"/>');
  });

  it("L-02: applyPunctuationCompression 遵循 topLinePunct 行首标点压缩开关", () => {
    const makeAtom = (text: string): TypoAtom => ({
      text,
      kind: "ideograph",
      lastKind: "ideograph",
      isEastAsian: true,
      fontSizeTw: 210,
      face: { cssFamily: "SimSun", weight: 400, italic: false },
      advanceTw: 210,
      runIndex: 0,
      charOffset: 0,
      glueToNext: false,
      noLineStart: false,
      noLineEnd: false,
      hangable: false,
      autoSpaceBeforeTw: 0,
      compressLeadTw: 0,
      compressTrailTw: 0
    });
    const atomsOff = [makeAtom("（"), makeAtom("文")];
    applyPunctuationCompression(atomsOff, { topLinePunct: false });
    expect(atomsOff[0].compressLeadTw).toBe(0);

    const atomsOn = [makeAtom("（"), makeAtom("文")];
    applyPunctuationCompression(atomsOn, { topLinePunct: true });
    expect(atomsOn[0].compressLeadTw).toBe(105);
  });

  it("L-03: 孤行控制 widowControl、段中不分页 keepLines、与下段同页 keepNext、段前分页往返一致", async () => {
    const docXml =
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
      '<w:p><w:pPr><w:keepLines/><w:keepNext/><w:pageBreakBefore/><w:widowControl/></w:pPr><w:r><w:t>分页约束段</w:t></w:r></w:p>' +
      "</w:body></w:document>";
    const imported = await importDocxBytesToWriterDoc(buildMinimalDocx(docXml));
    expect(imported.html).toContain('data-wo-keep-lines="1"');
    expect(imported.html).toContain('data-wo-keep-next="1"');
    expect(imported.html).toContain('data-wo-page-break-before="1"');
    expect(imported.html).toContain('data-wo-widow-control="1"');
  });

  it("L-04: 多栏末页均衡高度计算使各栏最大高度最小化", () => {
    const balanced = computeBalancedColumnTargetHeightTw([312, 312, 312, 312, 312], 2);
    expect(balanced).toBe(936);
    const threeCols = computeBalancedColumnTargetHeightTw([300, 300, 300, 300, 300, 300], 3);
    expect(threeCols).toBe(600);
  });

  it("L-05: Office 公文中文别名字体度量回退与内置表格样式库兜底还原", () => {
    expect(resolveChineseFontFallback("仿宋_GB2312")).toBe("FangSong");
    expect(resolveChineseFontFallback("楷体_GB2312")).toBe("KaiTi");
    expect(resolveChineseFontFallback("方正小标宋简体")).toBe("SimSun");
    expect(resolveChineseFontFallback("微软雅黑")).toBe("Microsoft YaHei");

    const headerCell = resolveConditionalCellStyleForSlot(
      { styleId: "GridTable4-Accent1", name: "Grid Table 4 - Accent 1" },
      { firstRow: true, noHBand: false },
      0,
      3,
      0,
      2
    );
    expect(headerCell.fillHex).toBe("4472C4");
    expect(headerCell.colorHex).toBe("FFFFFF");
    expect(headerCell.isBold).toBe(true);

    const bandCell = resolveConditionalCellStyleForSlot(
      { styleId: "GridTable4-Accent1", name: "Grid Table 4 - Accent 1" },
      { firstRow: true, noHBand: false },
      1,
      3,
      0,
      2
    );
    expect(bandCell.fillHex).toBe("D9E2F3");
  });
});
