import { expect, it } from "vitest";
import { exportWriterDocToDocxBytes, importDocxBytesToWriterDoc } from "../DocxCodec";
import { ORIGINAL_OUTLINE_PRESETS } from "../OutlineNumberingModel";
import { decodeZipArchive, encodeZipStoreArchive } from "../ZipArchiveCodec";
import { formatSingleOoxmlCounter } from "../docx/DocxStylesAndNumberingCodec";

const SAMPLE_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

function packMinimalDocx(parts: Readonly<Record<string, string | Uint8Array>>): Uint8Array {
  const encoder = new TextEncoder();
  const baseCt =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Default Extension="png" ContentType="image/png"/></Types>`;
  const baseRootRels =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`;
  const merged: Record<string, string | Uint8Array> = {
    "[Content_Types].xml": baseCt,
    "_rels/.rels": baseRootRels,
    ...parts
  };
  return encodeZipStoreArchive(
    Object.entries(merged).map(([fileName, val]) => ({
      fileName,
      content: typeof val === "string" ? encoder.encode(val) : val
    }))
  );
}

it("R2-12: strips invalidated digital signatures by default and skips .rels Override when preserveSignatures=true", async () => {
  const encoder = new TextEncoder();
  const sigFiles = [
    { fileName: "_xmlsignatures/origin.sigs", bytes: encoder.encode("") },
    { fileName: "_xmlsignatures/_rels/origin.sigs.rels", bytes: encoder.encode("<Relationships/>") },
    { fileName: "_xmlsignatures/sig1.xml", bytes: encoder.encode("<Signature/>") }
  ];
  const defaultExport = exportWriterDocToDocxBytes("<p>重打包正文</p>", { signatureFiles: sigFiles });
  const defaultZip = await decodeZipArchive(defaultExport);
  expect(defaultZip.has("_xmlsignatures/origin.sigs")).toBe(false);
  expect(defaultZip.has("_xmlsignatures/sig1.xml")).toBe(false);
  const defaultRootRels = new TextDecoder().decode(defaultZip.get("_rels/.rels")!);
  expect(defaultRootRels).not.toContain("_xmlsignatures/origin.sigs");

  const keptExport = exportWriterDocToDocxBytes("<p>显式保留签名</p>", {
    signatureFiles: sigFiles,
    preserveSignatures: true
  });
  const keptZip = await decodeZipArchive(keptExport);
  expect(keptZip.has("_xmlsignatures/origin.sigs")).toBe(true);
  expect(keptZip.has("_xmlsignatures/_rels/origin.sigs.rels")).toBe(true);
  expect(keptZip.has("_xmlsignatures/sig1.xml")).toBe(true);
  const keptCt = new TextDecoder().decode(keptZip.get("[Content_Types].xml")!);
  expect(keptCt).toContain('PartName="/_xmlsignatures/origin.sigs"');
  expect(keptCt).toContain('PartName="/_xmlsignatures/sig1.xml"');
  expect(keptCt).not.toContain("origin.sigs.rels");
});

it("R2-06: inherits docDefaults & default style on bare <w:p>, resolves char indents/互斥清零 & avoids 10.5pt on custom char style", async () => {
  const stylesXml =
    `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
    `<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:eastAsia="仿宋"/><w:sz w:val="28"/></w:rPr></w:rPrDefault>` +
    `<w:pPrDefault><w:pPr><w:spacing w:beforeLines="50" w:line="360" w:lineRule="auto"/><w:ind w:firstLineChars="200"/></w:pPr></w:pPrDefault></w:docDefaults>` +
    `<w:style w:type="paragraph" w:styleId="ParentHang"><w:name w:val="ParentHang"/><w:pPr><w:ind w:leftChars="100" w:hangingChars="200"/></w:pPr></w:style>` +
    `<w:style w:type="paragraph" w:customStyle="1" w:styleId="ChildZero"><w:name w:val="ChildZero"/><w:basedOn w:val="ParentHang"/><w:pPr><w:ind w:firstLine="0"/></w:pPr></w:style>` +
    `<w:style w:type="character" w:customStyle="1" w:styleId="PureBoldChar"><w:name w:val="PureBoldChar"/><w:rPr><w:b/></w:rPr></w:style>` +
    `<w:style w:type="paragraph" w:styleId="Subtitle"><w:name w:val="Subtitle"/><w:rPr><w:i/></w:rPr></w:style>` +
    `</w:styles>`;
  const docXml =
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>` +
    `<w:p><w:r><w:t>无pStyle裸正文</w:t></w:r></w:p>` +
    `<w:p><w:pPr><w:pStyle w:val="ChildZero"/></w:pPr><w:r><w:t>清零悬挂子样式</w:t></w:r></w:p>` +
    `<w:p><w:pPr><w:pStyle w:val="Subtitle"/></w:pPr><w:r><w:rPr><w:rStyle w:val="PureBoldChar"/></w:rPr><w:t>内置与字符样式</w:t></w:r></w:p>` +
    `</w:body></w:document>`;
  const imported = await importDocxBytesToWriterDoc(packMinimalDocx({ "word/styles.xml": stylesXml, "word/document.xml": docXml }));
  expect(imported.html).toContain("font-family:'仿宋',sans-serif");
  expect(imported.html).toContain("font-size:14pt");
  expect(imported.html).toContain("text-indent:28pt");
  expect(imported.html).toContain("line-height:1.5");
  expect(imported.html).not.toContain("text-indent:-28pt");

  const reExported = await decodeZipArchive(exportWriterDocToDocxBytes(imported.html));
  const outStyles = new TextDecoder().decode(reExported.get("word/styles.xml")!);
  const charMatch = outStyles.match(/<w:style[^>]*w:styleId="PureBoldChar"[\s\S]*?<\/w:style>/)?.[0] ?? "";
  expect(charMatch).toContain("<w:b/>");
  expect(charMatch).not.toContain('w:sz w:val="21"');
  expect(charMatch).not.toContain("1F2329");
  expect(outStyles).toContain('w:styleId="Subtitle"');
});

it("R2-11: preserves 50% cell width & 100% pct table width without 750tw collapse, tblCellMar and individual cell padding", async () => {
  const docXml =
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>` +
    `<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/><w:jc w:val="center"/>` +
    `<w:tblCellMar><w:top w:w="120" w:type="dxa"/><w:left w:w="160" w:type="dxa"/><w:bottom w:w="120" w:type="dxa"/><w:right w:w="160" w:type="dxa"/></w:tblCellMar></w:tblPr>` +
    `<w:tblGrid><w:gridCol w:w="4153"/><w:gridCol w:w="4153"/></w:tblGrid>` +
    `<w:tr><w:tc><w:tcPr><w:tcW w:w="2500" w:type="pct"/></w:tcPr><w:p><w:r><w:t>左半列</w:t></w:r></w:p></w:tc>` +
    `<w:tc><w:tcPr><w:tcW w:w="2500" w:type="pct"/></w:tcPr><w:p><w:r><w:t>右半列</w:t></w:r></w:p></w:tc></w:tr></w:tbl>` +
    `</w:body></w:document>`;
  const imported = await importDocxBytesToWriterDoc(packMinimalDocx({ "word/document.xml": docXml }));
  expect(imported.html).toContain('data-wo-tbl-w-type="pct"');
  expect(imported.html).toContain('data-wo-tc-w-pct="2500"');
  expect(imported.html).toContain("width:50%");

  const customPadHtml = `${imported.html}<table style="width:100%"><tr><td style="width:50%;padding-top:10pt;padding-left:15pt">独立内边距</td><td style="width:50%">右格</td></tr></table>`;
  const reZip = await decodeZipArchive(exportWriterDocToDocxBytes(customPadHtml, { section: imported.section }));
  const outDoc = new TextDecoder().decode(reZip.get("word/document.xml")!);
  expect(outDoc).toContain('<w:tblW w:w="5000" w:type="pct"/>');
  expect(outDoc).toContain('<w:tcW w:w="2500" w:type="pct"/>');
  expect(outDoc).toContain('<w:gridCol w:w="4153"/>');
  expect(outDoc).not.toContain('w:w="750"');
  expect(outDoc).toContain('<w:tblCellMar><w:top w:w="120" w:type="dxa"/>');
  expect(outDoc).toContain('<w:tcMar><w:top w:w="200" w:type="dxa"/><w:left w:w="300" w:type="dxa"/></w:tcMar>');
});

it("R2-05: shares numId across body-interrupted <ol> groups, supports <article> host & idempotent heading outline roundtrip", async () => {
  const numXml =
    `<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
    `<w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="multilevel"/>` +
    `<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl>` +
    `<w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1.%2"/></w:lvl></w:abstractNum>` +
    `<w:num w:numId="5"><w:abstractNumId w:val="0"/></w:num></w:numbering>`;
  const docXml =
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>` +
    `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="5"/></w:numPr></w:pPr><w:r><w:t>一章</w:t></w:r></w:p>` +
    `<w:p><w:r><w:t>插在中间的说明段</w:t></w:r></w:p>` +
    `<w:p><w:pPr><w:numPr><w:ilvl w:val="1"/><w:numId w:val="5"/></w:numPr></w:pPr><w:r><w:t>一章一节</w:t></w:r></w:p>` +
    `<w:p><w:r><w:t>第二段说明</w:t></w:r></w:p>` +
    `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="5"/></w:numPr></w:pPr><w:r><w:t>二章</w:t></w:r></w:p>` +
    `</w:body></w:document>`;
  const imported = await importDocxBytesToWriterDoc(packMinimalDocx({ "word/numbering.xml": numXml, "word/document.xml": docXml }));
  expect(imported.html).toContain('data-wo-num-group-id="5"');
  const secondImported = await importDocxBytesToWriterDoc(exportWriterDocToDocxBytes(imported.html));
  expect(secondImported.html).toContain('data-wo-list-marker="1.1"');
  expect(secondImported.html).toContain('data-wo-list-marker="2."');

  const specStr = JSON.stringify(ORIGINAL_OUTLINE_PRESETS[9]!.levels);
  const articleHtml = `<article class="wo-page" data-wo-heading-outline-spec="${specStr.replace(/"/g, "&quot;")}"><h1>总则</h1><p>条文</p><h2>细则</h2></article>`;
  const hRound1 = await importDocxBytesToWriterDoc(exportWriterDocToDocxBytes(articleHtml));
  expect(hRound1.html).toContain("<h1");
  expect(hRound1.html).toContain("<h2");
  expect(hRound1.html).toContain("data-wo-heading-outline-spec=");
  const optBytes = exportWriterDocToDocxBytes("<h1>标题一</h1>", { headingOutlineSpec: specStr });
  const optZip = await decodeZipArchive(optBytes);
  expect(new TextDecoder().decode(optZip.get("word/document.xml")!)).toContain("<w:numPr>");
});

it("R2-09: merges trailing <w:sectPr> on non-empty paragraph without extra blank <w:p> and keeps multi-section rich headers", async () => {
  const docRels =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rIdH1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>` +
    `<Relationship Id="rIdH2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header2.xml"/></Relationships>`;
  const hdr1 = `<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:pPr><w:jc w:val="right"/></w:pPr><w:r><w:t>第一节富页眉</w:t></w:r></w:p></w:hdr>`;
  const hdr2 = `<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:tbl><w:tr><w:tc><w:p><w:r><w:t>第二节表格页眉</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:hdr>`;
  const docXml =
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>` +
    `<w:p><w:pPr><w:sectPr><w:headerReference w:type="default" r:id="rIdH1"/><w:type w:val="nextPage"/></w:sectPr></w:pPr><w:r><w:t>第一段尾随分节</w:t></w:r></w:p>` +
    `<w:p><w:r><w:t>第二节正文</w:t></w:r></w:p>` +
    `<w:sectPr><w:headerReference w:type="default" r:id="rIdH2"/><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body></w:document>`;
  const imported = await importDocxBytesToWriterDoc(
    packMinimalDocx({ "word/_rels/document.xml.rels": docRels, "word/header1.xml": hdr1, "word/header2.xml": hdr2, "word/document.xml": docXml })
  );
  expect(imported.html).toContain('data-wo-sect-inline-prev="1"');
  const reZip = await decodeZipArchive(exportWriterDocToDocxBytes(imported.html, { section: imported.section, headerFooter: imported.headerFooter }));
  const outDoc = new TextDecoder().decode(reZip.get("word/document.xml")!);
  const paraCount = (outDoc.match(/<w:p\b/g) ?? []).length;
  expect(paraCount).toBe(2);
  expect(new TextDecoder().decode(reZip.get("word/header1.xml")!)).toContain('w:val="right"');
  expect(new TextDecoder().decode(reZip.get("word/header2.xml")!)).toContain("<w:tbl>");
});

it("R2-10 & R1-02 & R1-16: deduplicates <mc:Fallback>, pierces <w:sdt> PAGE field, keeps <w:tab/>, table bottom rule & negative charSpace", async () => {
  const docRels =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rIdHdr" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>` +
    `<Relationship Id="rIdFtr" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/></Relationships>`;
  const hdrXml =
    `<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:tbl><w:tblPr><w:tblBorders><w:bottom w:val="single" w:sz="6" w:color="000000"/></w:tblBorders></w:tblPr>` +
    `<w:tr><w:tc><w:p><w:r><w:t>左栏</w:t><w:tab/><w:t>右栏</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:hdr>`;
  const ftrXml =
    `<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006">` +
    `<w:p><w:sdt><w:sdtContent><w:r><w:t>页码:</w:t><w:tab/></w:r>` +
    `<mc:AlternateContent><mc:Choice Requires="office"><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></mc:Choice>` +
    `<mc:Fallback><w:r><w:fldSimple w:instr=" PAGE "><w:r><w:t>1</w:t></w:r></w:fldSimple></w:r></mc:Fallback></mc:AlternateContent>` +
    `</w:sdtContent></w:sdt></w:p></w:ftr>`;
  const docXml =
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>` +
    `<w:p><w:r><w:t>正文</w:t></w:r></w:p>` +
    `<w:sectPr><w:headerReference w:type="default" r:id="rIdHdr"/><w:footerReference w:type="default" r:id="rIdFtr"/><w:cols w:num="2"/><w:docGrid w:type="linesAndChars" w:linePitch="312" w:charSpace="-1542"/></w:sectPr></w:body></w:document>`;
  const imported = await importDocxBytesToWriterDoc(
    packMinimalDocx({ "word/_rels/document.xml.rels": docRels, "word/header1.xml": hdrXml, "word/footer1.xml": ftrXml, "word/document.xml": docXml })
  );
  expect(imported.headerFooter.headerText).toBe("左栏\t右栏");
  expect(imported.headerFooter.hasHeaderBottomRule).toBe(true);
  expect(imported.headerFooter.footerTemplate).toBe("页码:\t{PAGE}");
  expect(imported.section.docGrid?.charSpace).toBe(-1542);
  expect(imported.section.columns.spacingsTw[0]).toBe(425);

  const editedHf = { ...imported.headerFooter, rawFooterParts: undefined, footerTemplate: "左\t第 {PAGE} 页" };
  const reZip = await decodeZipArchive(exportWriterDocToDocxBytes(imported.html, { section: imported.section, headerFooter: editedHf }));
  const outDoc = new TextDecoder().decode(reZip.get("word/document.xml")!);
  const outFtr = new TextDecoder().decode(reZip.get("word/footer1.xml")!);
  expect(outDoc).toContain('w:charSpace="-1542"');
  expect(outFtr).toContain("<w:tab/>");
});

it("R2-08: emits XSD-ordered <wp:anchor> with distT/B/L/R & wrapPolygon, keeps inline ellipse across multiple roundtrips & VML o:relid", async () => {
  const html =
    `<p><img src="${SAMPLE_PNG_DATA_URL}" style="width:100px;height:80px;float:left;" data-wo-wrap-mode="tight"/>` +
    `<span data-wo-shape="ellipse" style="width:120px;height:60px;background-color:#ffeedd;">椭圆标签</span></p>`;
  const round1Bytes = exportWriterDocToDocxBytes(html);
  const zip1 = await decodeZipArchive(round1Bytes);
  const docXml1 = new TextDecoder().decode(zip1.get("word/document.xml")!);
  const wrapIdx = docXml1.indexOf("<wp:wrapTight");
  const docPrIdx = docXml1.indexOf('<wp:docPr id="1"');
  expect(wrapIdx).toBeGreaterThan(0);
  expect(wrapIdx).toBeLessThan(docPrIdx);
  expect(docXml1).toContain('distL="114300" distR="114300"');
  expect(docXml1).toContain('<wp:wrapPolygon edited="0">');
  expect(docXml1).toContain('name="Shape_ellipse"');

  const imp1 = await importDocxBytesToWriterDoc(round1Bytes);
  expect(imp1.html).toContain('data-wo-shape="ellipse"');
  const round2Bytes = exportWriterDocToDocxBytes(imp1.html);
  const docXml2 = new TextDecoder().decode((await decodeZipArchive(round2Bytes)).get("word/document.xml")!);
  expect(docXml2).toContain('<a:prstGeom prst="ellipse">');

  const pngRaw = Uint8Array.from(atob(SAMPLE_PNG_DATA_URL.split(",")[1]!), (ch) => ch.charCodeAt(0));
  const vmlRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdVml1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/vml1.png"/></Relationships>`;
  const vmlDoc = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office"><w:body><w:p><w:r><w:pict><v:shape style="width:90pt;height:60pt"><v:imagedata o:relid="rIdVml1"/></v:shape></w:pict></w:r></w:p></w:body></w:document>`;
  const vmlImp = await importDocxBytesToWriterDoc(packMinimalDocx({ "word/_rels/document.xml.rels": vmlRels, "word/media/vml1.png": pngRaw, "word/document.xml": vmlDoc }));
  expect(vmlImp.html).toContain('<img src="data:image/png;base64,');
});

it("R2-02 / R2-03 / R2-04: supports 0.25pt border, 3-line rowspan bottom border, lvl num-tab/lvlRestart=0, Trad Legal, Symbol/Webdings/<w:sym> & 16 highlights", async () => {
  expect(formatSingleOoxmlCounter(23060, "ideographLegalTraditional")).toBe("貳萬參仟零陸拾");
  expect(formatSingleOoxmlCounter(108, "ideographDigital")).toBe("一〇八");

  const numXml =
    `<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
    `<w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="multilevel"/>` +
    `<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl>` +
    `<w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlRestart w:val="0"/><w:lvlText w:val="(%2)"/></w:lvl></w:abstractNum>` +
    `<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`;
  const docXml =
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>` +
    `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>A</w:t></w:r></w:p>` +
    `<w:p><w:pPr><w:numPr><w:ilvl w:val="1"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>A1</w:t></w:r></w:p>` +
    `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>B</w:t></w:r></w:p>` +
    `<w:p><w:pPr><w:numPr><w:ilvl w:val="1"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>B2不重置</w:t></w:r></w:p>` +
    `<w:p><w:r><w:rPr><w:rFonts w:ascii="Symbol" w:hAnsi="Symbol"/></w:rPr><w:t>ab</w:t></w:r>` +
    `<w:r><w:sym w:font="Webdings" w:char="F061"/></w:r>` +
    `<w:r><w:sym w:font="CustomSym" w:char="F099"/></w:r></w:p>` +
    `<w:tbl><w:tblPr><w:tblBorders><w:top w:val="single" w:sz="2" w:color="000000"/><w:bottom w:val="single" w:sz="12" w:color="000000"/><w:insideH w:val="none"/></w:tblBorders></w:tblPr>` +
    `<w:tr><w:tc><w:tcPr><w:vMerge w:val="restart"/></w:tcPr><w:p><w:r><w:t>跨到末行</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>R1</w:t></w:r></w:p></w:tc></w:tr>` +
    `<w:tr><w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p/></w:tc><w:tc><w:p><w:r><w:t>R2</w:t></w:r></w:p></w:tc></w:tr></w:tbl>` +
    `</w:body></w:document>`;
  const imp = await importDocxBytesToWriterDoc(packMinimalDocx({ "word/numbering.xml": numXml, "word/document.xml": docXml }));
  expect(imp.html).toContain('data-wo-list-marker="(2)"');
  expect(imp.html).toContain("αβ");
  expect(imp.html).toContain('data-wo-sym-font="Webdings" data-wo-sym-char="F061">✓</span>');
  expect(imp.html).toContain("\uF099");
  expect(imp.html).toContain("border-top:0.25pt solid #000000");
  expect(imp.html).toContain("border-bottom:1.5pt solid #000000");

  const extraHtml =
    `${imp.html}<ol data-wo-list="num-cn-fullparen"><li>括弧中文</li></ol>` +
    `<p><span style="background-color:#00ff00" data-wo-highlight="yellow">改绿荧光</span>` +
    `<span style="color:#111111" data-wo-highlight="yellow">已清荧光</span></p>`;
  const reZip = await decodeZipArchive(exportWriterDocToDocxBytes(extraHtml));
  const outDoc = new TextDecoder().decode(reZip.get("word/document.xml")!);
  const outNum = new TextDecoder().decode(reZip.get("word/numbering.xml")!);
  expect(outDoc).toContain('<w:sym w:font="Webdings" w:char="F061"/>');
  expect(outDoc).toContain('<w:highlight w:val="green"/>');
  expect(outDoc).not.toContain('<w:highlight w:val="yellow"/>');
  expect(outNum).toContain('<w:tab w:val="num"');
  expect(outNum).toContain('w:lvlText w:val="（%1）"');
});

function buildSixLevelHeadingNumberingXml(): string {
  const lvlItems = ["%1.", "%1.%2", "%1.%2.%3", "%4.", "%5.", "%6."].map(
    (tpl, idx) => `<w:lvl w:ilvl="${idx}"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:pStyle w:val="Heading${idx + 1}"/><w:lvlText w:val="${tpl}"/></w:lvl>`
  );
  return (
    `<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
    `<w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="multilevel"/>${lvlItems.join("")}</w:abstractNum>` +
    `<w:num w:numId="9"><w:abstractNumId w:val="0"/></w:num></w:numbering>`
  );
}

it("R2-A: wraps full imported HTML in outer <article data-wo-heading-outline-spec>, emits dual heading markers & never flattens sibling blocks", async () => {
  const settingsXml =
    `<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
    `<w:footnotePr><w:numFmt w:val="upperRoman"/></w:footnotePr>` +
    `<w:documentProtection w:edit="readOnly" w:enforcement="1"/></w:settings>`;
  const docXml =
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>` +
    `<w:p><w:pPr><w:pStyle w:val="Heading1"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="9"/></w:numPr></w:pPr><w:r><w:t>第一章</w:t></w:r></w:p>` +
    `<w:p><w:r><w:t>说明段落</w:t></w:r></w:p>` +
    `<w:tbl><w:tr><w:tc><w:p><w:r><w:t>表格单元</w:t></w:r></w:p></w:tc></w:tr></w:tbl>` +
    `</w:body></w:document>`;
  const imported = await importDocxBytesToWriterDoc(
    packMinimalDocx({ "word/numbering.xml": buildSixLevelHeadingNumberingXml(), "word/settings.xml": settingsXml, "word/document.xml": docXml })
  );
  expect(imported.html.startsWith("<article data-wo-heading-outline-spec=")).toBe(true);
  expect(imported.html.endsWith("</article>")).toBe(true);
  expect(imported.html).toContain('data-wo-list-marker="1."');
  expect(imported.html).toContain('data-wo-heading-marker="1."');

  const reZip = await decodeZipArchive(exportWriterDocToDocxBytes(imported.html));
  const outDoc = new TextDecoder().decode(reZip.get("word/document.xml")!);
  expect(outDoc).toContain('<w:pStyle w:val="Heading1"/>');
  expect(outDoc).toContain("<w:numPr>");
  expect(outDoc).toContain("<w:tbl>");
  expect(new TextDecoder().decode(reZip.get("word/settings.xml")!)).toContain('w:val="upperRoman"');

  const specStr = JSON.stringify(ORIGINAL_OUTLINE_PRESETS[9]!.levels).replace(/"/g, "&quot;");
  const siblingWrappedHtml =
    `<div class="wo-notes-config-meta" style="display:none;" data-wo-footnote-format="upperRoman"></div>` +
    `<div data-wo-heading-outline-spec="${specStr}"><h1>首章</h1><p>正文</p><table><tr><td>单元格</td></tr></table></div>`;
  const sibZip = await decodeZipArchive(exportWriterDocToDocxBytes(siblingWrappedHtml));
  const sibDoc = new TextDecoder().decode(sibZip.get("word/document.xml")!);
  expect(sibDoc).toContain('<w:pStyle w:val="Heading1"/>');
  expect(sibDoc).toContain("<w:numPr>");
  expect(sibDoc).toContain("<w:tbl>");
  expect((sibDoc.match(/<w:p\b/g) ?? []).length).toBe(3);
});
