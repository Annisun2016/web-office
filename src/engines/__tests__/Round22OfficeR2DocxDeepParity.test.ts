import { describe, expect, it } from "vitest";
import { exportWriterDocToDocxBytes, importDocxBytesToWriterDoc } from "../DocxCodec";
import { ORIGINAL_OUTLINE_PRESETS } from "../OutlineNumberingModel";
import { decodeZipArchive, encodeZipStoreArchive } from "../ZipArchiveCodec";
import { formatSingleOoxmlCounter } from "../docx/DocxStylesAndNumberingCodec";

function buildOfficeStyleNumericAndBulletDocx(): Uint8Array {
  const encoder = new TextEncoder();
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>`;
  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`;
  const docRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/><Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/></Relationships>`;
  const themeXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:themeElements><a:clrScheme name="Office"><a:dk1><a:srgbClr val="112233"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:accent1><a:srgbClr val="C00000"/></a:accent1></a:clrScheme><a:fontScheme name="Office"><a:majorFont><a:latin typeface="Calibri Light"/><a:ea typeface="黑体"/></a:majorFont><a:minorFont><a:latin typeface="Calibri"/><a:ea typeface="仿宋"/></a:minorFont></a:fontScheme></a:themeElements></a:theme>`;
  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:asciiTheme="minorHAnsi" w:eastAsiaTheme="minorEastAsia"/><w:sz w:val="24"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="1"><w:name w:val="Normal"/><w:pPr><w:ind w:firstLine="480"/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="2"><w:name w:val="heading 1"/><w:basedOn w:val="1"/><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr><w:outlineLvl w:val="0"/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="4"><w:name w:val="header"/><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:color="auto"/></w:pBdr></w:pPr></w:style></w:styles>`;
  const numberingXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="\uF06C"/></w:lvl></w:abstractNum><w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="multilevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="chineseCounting"/><w:suff w:val="nothing"/><w:lvlText w:val="第%1章"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num></w:numbering>`;
  const headerXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:tbl><w:tblPr><w:tblBorders><w:top w:val="none"/><w:bottom w:val="none"/></w:tblBorders></w:tblPr><w:tr><w:tc><w:p><w:pPr><w:pStyle w:val="4"/></w:pPr><w:r><w:t>表内页眉标题</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:hdr>`;
  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><w:body>` +
    `<w:p><w:pPr><w:pStyle w:val="1"/></w:pPr><w:r><w:rPr><w:color w:themeColor="accent1"/><w:u w:val="dash"/><w:highlight w:val="yellow"/></w:rPr><w:t>原版数字样式正文</w:t><w:sym w:font="Wingdings" w:char="F0FE"/></w:r></w:p>` +
    `<w:p><w:pPr><w:pStyle w:val="1"/><w:ind w:firstLine="0"/></w:pPr><w:r><w:t>显式零首行覆盖</w:t></w:r></w:p>` +
    `<w:p><w:pPr><w:pStyle w:val="2"/></w:pPr><w:r><w:t>总则</w:t></w:r></w:p>` +
    `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>项目符号项</w:t></w:r></w:p>` +
    `<w:tbl><w:tblPr><w:tblW w:w="4000" w:type="pct"/><w:jc w:val="center"/></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid><w:tr><w:trPr><w:trHeight w:val="600" w:hRule="exact"/></w:trPr><w:tc><w:p><w:r><w:t>无边框定位格</w:t></w:r></w:p></w:tc></w:tr></w:tbl>` +
    `<w:p><w:r><w:t>前文</w:t></w:r><w:r><w:drawing><wp:inline><wp:extent cx="1000000" cy="500000"/><wp:docPr id="1" name="TB1"/><a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:wsp><wps:cNvSpPr txBox="1"/><wps:txbx><w:txbxContent><w:p><w:r><w:t>框内字</w:t></w:r></w:p></w:txbxContent></wps:txbx></wps:wsp></a:graphicData></a:graphic></wp:inline></w:drawing></w:r><w:r><w:t>后文不断裂</w:t></w:r></w:p>` +
    `<w:p><w:pPr><w:sectPr><w:type w:val="nextPage"/><w:pgMar w:top="1000" w:bottom="1000" w:left="1200" w:right="1200" w:header="720" w:footer="720" w:gutter="0"/><w:pgNumType w:fmt="upperRoman" w:start="3"/></w:sectPr></w:pPr></w:p>` +
    `<w:sectPr><w:headerReference w:type="default" r:id="rId4"/><w:pgSz w:w="11906" w:h="16838"/><w:pgNumType w:fmt="decimal" w:start="1"/></w:sectPr>` +
    `</w:body></w:document>`;
  return encodeZipStoreArchive([
    { fileName: "[Content_Types].xml", content: encoder.encode(contentTypes) },
    { fileName: "_rels/.rels", content: encoder.encode(rootRels) },
    { fileName: "word/_rels/document.xml.rels", content: encoder.encode(docRels) },
    { fileName: "word/theme/theme1.xml", content: encoder.encode(themeXml) },
    { fileName: "word/styles.xml", content: encoder.encode(stylesXml) },
    { fileName: "word/numbering.xml", content: encoder.encode(numberingXml) },
    { fileName: "word/header1.xml", content: encoder.encode(headerXml) },
    { fileName: "word/document.xml", content: encoder.encode(documentXml) }
  ]);
}

async function verifyNumericStyleIdAndSymbolMapping(): Promise<void> {
  const imported = await importDocxBytesToWriterDoc(buildOfficeStyleNumericAndBulletDocx());
  expect(imported.html).not.toContain("<h1 data-wo-style-id");
  expect(imported.html).toContain("原版数字样式正文");
  expect(imported.html).toContain("☑");
  expect(imported.html).toContain("color:#C00000");
  expect(imported.html).toContain("text-decoration-style:dashed");
  expect(imported.html).toContain('data-wo-highlight="yellow"');
  expect(imported.html).toContain('data-wo-list-marker="●"');
  expect(imported.html).toContain('data-wo-list-marker="第一章"');
  expect(imported.html).toContain(`<p style="font-family:'仿宋',sans-serif;font-size:12pt">显式零首行覆盖</p>`);
}

async function verifyBorderlessTableAndRichHeaderRoundtrip(): Promise<void> {
  const imported = await importDocxBytesToWriterDoc(buildOfficeStyleNumericAndBulletDocx());
  expect(imported.html).toContain('data-wo-borderless="1"');
  expect(imported.html).not.toContain("#cbd5e1");
  expect(imported.html).toContain("width:80%");
  expect(imported.html).toContain('data-wo-tr-hrule="exact"');
  expect(imported.headerFooter.headerText).toBe("表内页眉标题");
  expect(imported.headerFooter.hasHeaderBottomRule).toBe(true);

  const reExported = exportWriterDocToDocxBytes(imported.html, {
    section: imported.section,
    headerFooter: imported.headerFooter
  });
  const zip = await decodeZipArchive(reExported);
  const decoder = new TextDecoder();
  const docXml = decoder.decode(zip.get("word/document.xml")!);
  const numXml = decoder.decode(zip.get("word/numbering.xml")!);
  const stylesXml = decoder.decode(zip.get("word/styles.xml")!);
  const settingsXml = decoder.decode(zip.get("word/settings.xml")!);
  const hdrXml = decoder.decode(zip.get("word/header1.xml")!);

  expect(docXml).toContain('<w:u w:val="dash"/>');
  expect(docXml).toContain('<w:highlight w:val="yellow"/>');
  expect(docXml).toContain('<w:pStyle w:val="Heading1"/><w:outlineLvl w:val="0"/>');
  expect(docXml).toContain('<w:tblW w:w="4000" w:type="pct"/><w:jc w:val="center"/>');
  expect(docXml).toContain('w:hRule="exact"');
  expect(docXml).toContain('<w:pgNumType w:fmt="upperRoman" w:start="3"/>');
  expect(docXml).toContain("后文不断裂");
  expect(numXml).toContain('w:lvlText w:val="第%1章"');
  expect(stylesXml).toContain('<w:widowControl w:val="0"/>');
  expect(settingsXml).toContain("<w:useFELayout/>");
  expect(hdrXml).toContain("<w:tbl>");
}

async function verifyChineseCountersAndPageOutlineExport(): Promise<void> {
  expect(formatSingleOoxmlCounter(1, "ideographTraditional")).toBe("甲");
  expect(formatSingleOoxmlCounter(2, "ideographZodiac")).toBe("丑");
  expect(formatSingleOoxmlCounter(1, "ideographZodiacTraditional")).toBe("甲子");
  expect(formatSingleOoxmlCounter(3, "ideographEnclosedCircle")).toBe("㊂");
  expect(formatSingleOoxmlCounter(5, "decimalEnclosedFullstop")).toBe("⒌");
  expect(formatSingleOoxmlCounter(105, "chineseCountingThousand")).toBe("一百零五");
  expect(formatSingleOoxmlCounter(10020, "chineseLegalSimplified")).toBe("壹万零贰拾");

  const preset = ORIGINAL_OUTLINE_PRESETS[9].levels;
  const specJson = JSON.stringify(preset).replace(/"/g, "&quot;");
  const html = `<div data-wo-heading-outline-spec="${specJson}"><h1>第一章标题</h1><h2>第一节标题</h2></div>`;
  const bytes = exportWriterDocToDocxBytes(html);
  const zip = await decodeZipArchive(bytes);
  const docXml = new TextDecoder().decode(zip.get("word/document.xml")!);
  const numXml = new TextDecoder().decode(zip.get("word/numbering.xml")!);
  expect(docXml).toContain('<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>');
  expect(docXml).toContain('<w:numPr><w:ilvl w:val="1"/><w:numId w:val="1"/></w:numPr>');
  expect(numXml).toContain('<w:pStyle w:val="Heading1"/>');
}

describe("Round 22 Office-R2 DOCX Deep Fidelity & Presets Parity", () => {
  it("Office-R2-01, R2-04, R2-05, R2-06: keeps numeric styleId='1' as <p>, maps Wingdings PUA/w:sym, resolves theme & style numPr", verifyNumericStyleIdAndSymbolMapping);
  it("Office-R2-02, R2-08, R2-09, R2-10, R2-11, R2-12: preserves borderless table, inline textbox span, pure sectPr & rich header roundtrip", verifyBorderlessTableAndRichHeaderRoundtrip);
  it("Office-R2-03, R2-05, R2-07: formats full Chinese ST_NumberFormat counters and exports page heading outline specs", verifyChineseCountersAndPageOutlineExport);
});
