import { describe, expect, it } from "vitest";
import { encodeZipStoreArchive } from "../ZipArchiveCodec";
import { importDocxBytesToWriterDoc } from "../DocxCodec";
import { resolveTypoMarkerPlacement } from "../typo/TypoListMarker";
import { computeTypoLineMetrics, resolveCharPitchTw } from "../typo/TypoDocGrid";
import { resolvePageFieldText, templateHasPageField } from "../PageNumberFormat";
import { NORMAL_DOTM_SECTION, NORMAL_PARAGRAPH_PROPS, NORMAL_RUN_PROPS } from "../typo/TypoNormalDotmBaseline";
import type { TypoFontFace, TypoListMarker } from "../typo/TypoModel";
import type { TypoTextMeasurer } from "../typo/TypoFontMetrics";

const ENCODER = new TextEncoder();

function createMockMeasurer(): TypoTextMeasurer {
  return {
    measureAdvanceTw(text: string, _face: TypoFontFace, fontSizeTw: number): number {
      let totalTw = 0;
      for (const ch of Array.from(text)) {
        if (ch === " ") {
          totalTw += Math.round(fontSizeTw * 0.3);
        } else if (ch.charCodeAt(0) > 0x2e80) {
          totalTw += fontSizeTw;
        } else {
          totalTw += Math.round(fontSizeTw * 0.55);
        }
      }
      return totalTw;
    },
    measureExtentsTw(_face: TypoFontFace, fontSizeTw: number) {
      return { ascentTw: Math.round(fontSizeTw * 0.85), descentTw: Math.round(fontSizeTw * 0.15) };
    },
    measureLayoutExtentsTw(_face: TypoFontFace, fontSizeTw: number) {
      return { ascentTw: Math.round(fontSizeTw * 0.85), descentTw: Math.round(fontSizeTw * 0.15), lineGapTw: 0, isCjkFont: true };
    }
  };
}

function buildMinimalDocx(documentXml: string, numberingXml: string, stylesXml: string): Uint8Array {
  const entries = [
    {
      fileName: "[Content_Types].xml",
      content: ENCODER.encode(
        '<?xml version="1.0" encoding="UTF-8"?>' +
          '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
          '<Default Extension="xml" ContentType="application/xml"/>' +
          '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
          '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>' +
          '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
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
    {
      fileName: "word/_rels/document.xml.rels",
      content: ENCODER.encode(
        '<?xml version="1.0" encoding="UTF-8"?>' +
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>' +
          '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
          "</Relationships>"
      )
    },
    { fileName: "word/document.xml", content: ENCODER.encode(documentXml) },
    { fileName: "word/numbering.xml", content: ENCODER.encode(numberingXml) },
    { fileName: "word/styles.xml", content: ENCODER.encode(stylesXml) }
  ];
  return encodeZipStoreArchive(entries);
}

describe("M1-01 桌面办公列表编号、大纲标题与制表位防碰撞对齐", () => {
  it("wdTrailingTab 下编号宽于悬挂位时应自动推进至下一默认制表位(420tw 网格)", () => {
    const measurer = createMockMeasurer();
    const marker: TypoListMarker = {
      text: "1.1.10.",
      props: { ...NORMAL_RUN_PROPS, fontSizeHalfPt: 24 },
      numberPositionTw: 0,
      tabPosTw: 420,
      followWith: "tab"
    };
    const placement = resolveTypoMarkerPlacement(marker, 420, -420, measurer, { defaultTabStopTw: 420 });
    expect(placement.markerLeftTw).toBe(0);
    expect(placement.widthTw).toBeGreaterThan(420);
    expect(placement.firstLineTextLeftTw).toBeGreaterThan(placement.widthTw);
    expect(placement.firstLineTextLeftTw % 420).toBe(0);
  });

  it("wdTrailingSpace 与 wdTrailingNone 应严格区分单空格宽度与零间隙紧贴", () => {
    const measurer = createMockMeasurer();
    const baseMarker: TypoListMarker = {
      text: "一、",
      props: { ...NORMAL_RUN_PROPS, fontSizeHalfPt: 24 },
      numberPositionTw: 0,
      isInside: true
    };
    const nonePlacement = resolveTypoMarkerPlacement({ ...baseMarker, followWith: "none" }, 0, 0, measurer);
    const spacePlacement = resolveTypoMarkerPlacement({ ...baseMarker, followWith: "space" }, 0, 0, measurer);
    expect(nonePlacement.firstLineTextLeftTw).toBe(nonePlacement.markerLeftTw + nonePlacement.widthTw);
    expect(spacePlacement.firstLineTextLeftTw).toBe(
      spacePlacement.markerLeftTw + spacePlacement.widthTw + measurer.measureAdvanceTw(" ", spacePlacement.face, spacePlacement.fontSizeTw)
    );
  });

  it("DOCX 导入带编号大纲标题应完整保留 tabPosTw、followWith、numberAlign 与 numberPositionTw", async () => {
    const stylesXml =
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:pPr><w:outlineLvl w:val="0"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="9"/></w:numPr></w:pPr></w:style>' +
      "</w:styles>";
    const numberingXml =
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      '<w:abstractNum w:abstractNumId="9"><w:multiLevelType w:val="multilevel"/>' +
      '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:pStyle w:val="Heading1"/><w:suff w:val="tab"/><w:lvlText w:val="%1."/><w:lvlJc w:val="right"/><w:pPr><w:tabs><w:tab w:val="num" w:pos="560"/></w:tabs><w:ind w:left="560" w:hanging="420"/></w:pPr></w:lvl>' +
      '<w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:pStyle w:val="Heading2"/><w:lvlText w:val="%1.%2"/></w:lvl>' +
      '<w:lvl w:ilvl="2"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:pStyle w:val="Heading3"/><w:lvlText w:val="%1.%2.%3"/></w:lvl>' +
      '<w:lvl w:ilvl="3"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:pStyle w:val="Heading4"/><w:lvlText w:val="%1.%2.%3.%4"/></w:lvl>' +
      '<w:lvl w:ilvl="4"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:pStyle w:val="Heading5"/><w:lvlText w:val="%1.%2.%3.%4.%5"/></w:lvl>' +
      '<w:lvl w:ilvl="5"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:pStyle w:val="Heading6"/><w:lvlText w:val="%1.%2.%3.%4.%5.%6"/></w:lvl>' +
      "</w:abstractNum>" +
      '<w:num w:numId="9"><w:abstractNumId w:val="9"/></w:num>' +
      "</w:numbering>";
    const documentXml =
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
      '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>总体方案</w:t></w:r></w:p>' +
      "</w:body></w:document>";
    const docxBytes = buildMinimalDocx(documentXml, numberingXml, stylesXml);
    const imported = await importDocxBytesToWriterDoc(docxBytes);
    expect(imported.html).toContain('data-wo-heading-marker="1."');
    expect(imported.html).toContain('data-wo-number-tab-pos-tw="560"');
    expect(imported.html).toContain('data-wo-follow-with="tab"');
    expect(imported.html).toContain('data-wo-number-align="right"');
    expect(imported.html).toContain('data-wo-number-position-tw="140"');
  });
});

describe("M1-02 桌面办公字符单位缩进优先级对齐", () => {
  it("非零 firstLineChars/leftChars 应优先于绝对回退值并按当前有效字号换算，chars=0 时回退绝对值", async () => {
    const stylesXml =
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      '<w:style w:type="paragraph" w:styleId="OfficialBody"><w:name w:val="OfficialBody"/><w:rPr><w:sz w:val="32"/></w:rPr></w:style>' +
      "</w:styles>";
    const numberingXml = '<?xml version="1.0" encoding="UTF-8"?><w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>';
    const documentXml =
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
      '<w:p><w:pPr><w:pStyle w:val="OfficialBody"/><w:ind w:left="420" w:leftChars="200" w:firstLine="420" w:firstLineChars="200"/></w:pPr><w:r><w:t>公文正文三号字两字符缩进</w:t></w:r></w:p>' +
      '<w:p><w:pPr><w:pStyle w:val="OfficialBody"/><w:ind w:firstLine="420" w:firstLineChars="0"/></w:pPr><w:r><w:t>显式清除字符单位回退绝对值</w:t></w:r></w:p>' +
      "</w:body></w:document>";
    const docxBytes = buildMinimalDocx(documentXml, numberingXml, stylesXml);
    const imported = await importDocxBytesToWriterDoc(docxBytes);
    expect(imported.html).toContain("margin-left:32pt");
    expect(imported.html).toContain("text-indent:32pt");
    expect(imported.html).toContain("text-indent:21pt");
  });
});

describe("M1-03 桌面办公文档字符网格 (1/4096 pt) 换算对齐", () => {
  it("OOXML w:charSpace 4096 (+1pt) 与 -2048 (-0.5pt) 应精确换算为 230tw 与 200tw", () => {
    const plus1PtSec = {
      ...NORMAL_DOTM_SECTION,
      docGrid: { type: "linesAndChars" as const, linePitchTw: 312, charSpace: 4096 }
    };
    const minusHalfPtSec = {
      ...NORMAL_DOTM_SECTION,
      docGrid: { type: "linesAndChars" as const, linePitchTw: 312, charSpace: -2048 }
    };
    expect(resolveCharPitchTw(plus1PtSec, 8306)).toBe(230);
    expect(resolveCharPitchTw(minusHalfPtSec, 8306)).toBe(200);
  });
});

describe("M1-03 桌面办公文档网格最小行距对齐", () => {
  it("snapToGrid 开启时 lineRule=atLeast 应向上吸附至网格行高(312tw)整数倍，关闭时保留原值", () => {
    const measurer = createMockMeasurer();
    const sample = [{ face: { cssFamily: "SimSun", weight: 400, italic: false }, fontSizeTw: 210, isEastAsian: true }];
    const snapped = computeTypoLineMetrics(
      sample,
      { ...NORMAL_PARAGRAPH_PROPS, lineRule: "atLeast", lineValue: 400, snapToGrid: true },
      NORMAL_DOTM_SECTION,
      measurer
    );
    expect(snapped.heightTw).toBe(624);
    const unsnapped = computeTypoLineMetrics(
      sample,
      { ...NORMAL_PARAGRAPH_PROPS, lineRule: "atLeast", lineValue: 400, snapToGrid: false },
      NORMAL_DOTM_SECTION,
      measurer
    );
    expect(unsnapped.heightTw).toBe(400);
  });
});

describe("M1-04 桌面办公表格 gridBefore 逻辑网格与垂直合并对齐", () => {
  it("含 w:gridBefore=1 的行应插入透明占位列并保持右侧列 vMerge 归属准确", async () => {
    const stylesXml = '<?xml version="1.0" encoding="UTF-8"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>';
    const numberingXml = '<?xml version="1.0" encoding="UTF-8"?><w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>';
    const documentXml =
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
      "<w:tbl><w:tblGrid><w:gridCol w:w=\"2000\"/><w:gridCol w:w=\"3000\"/></w:tblGrid>" +
      '<w:tr><w:tc><w:p><w:r><w:t>A1</w:t></w:r></w:p></w:tc><w:tc><w:tcPr><w:vMerge w:val="restart"/></w:tcPr><w:p><w:r><w:t>B1合并</w:t></w:r></w:p></w:tc></w:tr>' +
      '<w:tr><w:trPr><w:gridBefore w:val="1"/></w:trPr><w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p/></w:tc></w:tr>' +
      "</w:tbl></w:body></w:document>";
    const docxBytes = buildMinimalDocx(documentXml, numberingXml, stylesXml);
    const imported = await importDocxBytesToWriterDoc(docxBytes);
    expect(imported.html).toContain('data-wo-grid-before="1"');
    expect(imported.html).toContain('data-wo-grid-spacer="before"');
    expect(imported.html).toContain('rowspan="2"');
  });
});

describe("M1-05 桌面办公动态域与大小写/空白容忍对齐", () => {
  it("页眉页脚模板含 { page } 与 { SECTIONPAGES } 时应正确解析并受首页隐藏控制", () => {
    const numbering = { styleId: 0 as const, startAt: 1, isFirstPageShown: true };
    expect(templateHasPageField("第 { page } 页 / 本节共 { SECTIONPAGES } 页")).toBe(true);
    expect(resolvePageFieldText("第 { page } 页 / 本节共 { SECTIONPAGES } 页", 0, 10, numbering, 2, 4)).toBe("第 2 页 / 本节共 4 页");
  });
});
