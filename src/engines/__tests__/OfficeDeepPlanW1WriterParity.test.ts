import { describe, expect, it } from "vitest";
import { importDocxBytesToWriterDoc } from "../DocxCodec";
import { parseNumberingXml } from "../docx/DocxStylesAndNumberingCodec";
import { encodeZipStoreArchive } from "../ZipArchiveCodec";

const ENCODER = new TextEncoder();

function buildTestDocx(documentXml: string, numberingXml: string, stylesXml: string): Uint8Array {
  return encodeZipStoreArchive([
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
  ]);
}

describe("W-01 桌面办公多级列表与样式继承链深度核对", () => {
  it("hybridMultilevel 中文多级编号应识别为多级列表而非降级为单级列表", () => {
    const numberingXml =
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      '<w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="hybridMultilevel"/>' +
      '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="chineseCounting"/><w:lvlText w:val="%1、"/></w:lvl>' +
      '<w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="chineseCounting"/><w:lvlText w:val="（%2）"/></w:lvl>' +
      "</w:abstractNum>" +
      '<w:num w:numId="5"><w:abstractNumId w:val="1"/></w:num>' +
      "</w:numbering>";
    const map = parseNumberingXml(numberingXml);
    expect(map.get(5)?.isMultiLevel).toBe(true);
  });

  it("子样式显式 numId=0 应抑制从 basedOn 父样式继承的列表编号", async () => {
    const stylesXml =
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      '<w:style w:type="paragraph" w:styleId="ParentList"><w:name w:val="ParentList"/><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="3"/></w:numPr></w:pPr></w:style>' +
      '<w:style w:type="paragraph" w:styleId="ChildNoList"><w:name w:val="ChildNoList"/><w:basedOn w:val="ParentList"/><w:pPr><w:numPr><w:numId w:val="0"/></w:numPr></w:pPr></w:style>' +
      "</w:styles>";
    const numberingXml =
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      '<w:abstractNum w:abstractNumId="3"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl></w:abstractNum>' +
      '<w:num w:numId="3"><w:abstractNumId w:val="3"/></w:num>' +
      "</w:numbering>";
    const documentXml =
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
      '<w:p><w:pPr><w:pStyle w:val="ParentList"/></w:pPr><w:r><w:t>有编号父样式</w:t></w:r></w:p>' +
      '<w:p><w:pPr><w:pStyle w:val="ChildNoList"/></w:pPr><w:r><w:t>无编号子样式</w:t></w:r></w:p>' +
      "</w:body></w:document>";
    const res = await importDocxBytesToWriterDoc(buildTestDocx(documentXml, numberingXml, stylesXml));
    expect(res.html).toContain("<li");
    expect(res.html).toMatch(/<p[^>]*>无编号子样式<\/p>/);
  });

  it("仅在 numbering.xml lvl 中通过 pStyle 反向绑定 Heading1 时也应自动挂接标题编号", async () => {
    const stylesXml =
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style>' +
      "</w:styles>";
    const numberingXml =
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      '<w:abstractNum w:abstractNumId="7"><w:multiLevelType w:val="hybridMultilevel"/>' +
      '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="chineseCounting"/><w:pStyle w:val="Heading1"/><w:suff w:val="nothing"/><w:lvlText w:val="第%1章 "/></w:lvl>' +
      "</w:abstractNum>" +
      '<w:num w:numId="7"><w:abstractNumId w:val="7"/></w:num>' +
      "</w:numbering>";
    const documentXml =
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
      '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>总则</w:t></w:r></w:p>' +
      "</w:body></w:document>";
    const res = await importDocxBytesToWriterDoc(buildTestDocx(documentXml, numberingXml, stylesXml));
    expect(res.html).toContain('data-wo-heading-marker="第一章 "');
    expect(res.html).toContain("<h1");
  });
});

describe("W-02 桌面办公wordml12w@0x191800 表格布局、左缩进、禁止换行与斜线表头核对", () => {
  it("应精确解析 tblLayout=fixed、tblInd 左缩进、tcPr noWrap 与 tl2br 斜线表头", async () => {
    const emptyStyles = '<?xml version="1.0" encoding="UTF-8"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>';
    const emptyNum = '<?xml version="1.0" encoding="UTF-8"?><w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>';
    const documentXml =
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
      '<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="dxa"/><w:tblInd w:w="420" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>' +
      '<w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="3000"/></w:tblGrid>' +
      '<w:tr><w:tc><w:tcPr><w:noWrap/><w:tcBorders><w:tl2br w:val="single" w:sz="4" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:r><w:t>项目/月份</w:t></w:r></w:p></w:tc>' +
      '<w:tc><w:p><w:r><w:t>一月</w:t></w:r></w:p></w:tc></w:tr>' +
      "</w:tbl>" +
      "</w:body></w:document>";
    const res = await importDocxBytesToWriterDoc(buildTestDocx(documentXml, emptyNum, emptyStyles));
    expect(res.html).toContain("table-layout:fixed");
    expect(res.html).toContain("margin:12px 0 12px 21pt");
    expect(res.html).toContain("white-space:nowrap");
    expect(res.html).toContain("linear-gradient");
  });
});

describe("W-03 桌面办公wordml12w@0x194a8e 浮动图文绕排与 srcRect 图片裁剪核对", () => {
  it("anchor wrapSquare wrapText=left 应右浮动且 a:srcRect 裁剪应转为 clip-path inset", async () => {
    const emptyStyles = '<?xml version="1.0" encoding="UTF-8"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>';
    const emptyNum = '<?xml version="1.0" encoding="UTF-8"?><w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>';
    const documentXml =
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
      'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
      'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
      'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
      'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>' +
      '<w:p><w:r><w:drawing><wp:anchor behindDoc="0"><wp:extent cx="952500" cy="952500"/>' +
      '<wp:wrapSquare wrapText="left"/>' +
      '<a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="rIdImg1"/><a:srcRect l="10000" t="5000" r="15000" b="20000"/></pic:blipFill></pic:pic></a:graphicData></a:graphic>' +
      "</wp:anchor></w:drawing></w:r></w:p></w:body></w:document>";
    const png1x1 = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const docxBytes = encodeZipStoreArchive([
      {
        fileName: "[Content_Types].xml",
        content: ENCODER.encode(
          '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
            '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
            '<Default Extension="xml" ContentType="application/xml"/>' +
            '<Default Extension="png" ContentType="image/png"/>' +
            '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
            "</Types>"
        )
      },
      {
        fileName: "_rels/.rels",
        content: ENCODER.encode(
          '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
            '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
            "</Relationships>"
        )
      },
      {
        fileName: "word/_rels/document.xml.rels",
        content: ENCODER.encode(
          '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
            '<Relationship Id="rIdImg1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/>' +
            "</Relationships>"
        )
      },
      { fileName: "word/document.xml", content: ENCODER.encode(documentXml) },
      { fileName: "word/numbering.xml", content: ENCODER.encode(emptyNum) },
      { fileName: "word/styles.xml", content: ENCODER.encode(emptyStyles) },
      { fileName: "word/media/image1.png", content: png1x1 }
    ]);
    const res = await importDocxBytesToWriterDoc(docxBytes);
    expect(res.html).toContain('data-wo-wrap-text="left"');
    expect(res.html).toContain("float:right");
    expect(res.html).toContain('data-wo-crop-rect="10000,5000,15000,20000"');
    expect(res.html).toContain("clip-path:inset(5% 15% 20% 10%)");
  });
});

describe("W-06 & W-07 桌面办公移动修订 moveFrom/moveTo 与 wordml12w@0x193220 内容控件核对", () => {
  it("应完整保留 moveFrom/moveTo 移动修订以及 dropDownList/checkbox/date SDT 控件元数据", async () => {
    const emptyStyles = '<?xml version="1.0" encoding="UTF-8"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>';
    const emptyNum = '<?xml version="1.0" encoding="UTF-8"?><w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>';
    const documentXml =
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
      'xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"><w:body>' +
      '<w:p><w:moveFrom w:id="10" w:author="张三"><w:r><w:t>旧位置文本</w:t></w:r></w:moveFrom>' +
      '<w:moveTo w:id="11" w:author="张三"><w:r><w:t>新位置文本</w:t></w:r></w:moveTo></w:p>' +
      '<w:p><w:sdt><w:sdtPr><w:alias w:val="审批状态"/><w:dropDownList><w:listItem w:displayText="通过" w:value="pass"/><w:listItem w:displayText="驳回" w:value="reject"/></w:dropDownList></w:sdtPr>' +
      '<w:sdtContent><w:r><w:t>通过</w:t></w:r></w:sdtContent></w:sdt>' +
      '<w:sdt><w:sdtPr><w:alias w:val="已确认"/><w14:checkbox><w14:checked w14:val="1"/></w14:checkbox></w:sdtPr>' +
      '<w:sdtContent><w:r><w:t>☑</w:t></w:r></w:sdtContent></w:sdt>' +
      '<w:sdt><w:sdtPr><w:alias w:val="签约日期"/><w:date w:fullDate="2026-11-27T00:00:00Z"><w:dateFormat w:val="yyyy-MM-dd"/></w:date></w:sdtPr>' +
      '<w:sdtContent><w:r><w:t>2026-11-27</w:t></w:r></w:sdtContent></w:sdt></w:p>' +
      "</w:body></w:document>";
    const res = await importDocxBytesToWriterDoc(buildTestDocx(documentXml, emptyNum, emptyStyles));
    expect(res.html).toContain('data-wo-rev-kind="moveFrom"');
    expect(res.html).toContain("旧位置文本");
    expect(res.html).toContain('data-wo-rev-kind="moveTo"');
    expect(res.html).toContain("新位置文本");
    expect(res.html).toContain('data-wo-cc="dropDownList"');
    expect(res.html).toContain('data-wo-cc-options="通过|驳回"');
    expect(res.html).toContain('data-wo-cc="checkbox"');
    expect(res.html).toContain('data-wo-cc-checked="1"');
    expect(res.html).toContain('data-wo-cc="date"');
    expect(res.html).toContain('data-wo-cc-date="2026-11-27T00:00:00Z"');
  });
});
