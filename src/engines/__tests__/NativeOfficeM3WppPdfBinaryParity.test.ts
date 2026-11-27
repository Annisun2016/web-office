import { describe, expect, it } from "vitest";
import { extractPositionedRunsWithCtmStack } from "../PdfContentLayoutEngine";
import { importPptxBytesToWppSlides } from "../PptxCodec";
import { encodeZipStoreArchive } from "../ZipArchiveCodec";

const ENCODER = new TextEncoder();

describe("M3-01 桌面办公WPP 占位符继承与自闭合表格单元格对齐", () => {
  it("空 <p:spPr/> 占位符应从 slideLayout 继承几何坐标，且自闭合 <a:tc hMerge=1/> 不吞并后续单元格", async () => {
    const slideLayoutXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" type="title">' +
      '<p:cSld name="标题幻灯片"><p:spTree>' +
      '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>' +
      '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>' +
      '<p:sp><p:nvSpPr><p:cNvPr id="2" name="标题 1"/><p:cNvSpPr/><p:nvPr><p:ph type="ctrTitle"/></p:nvPr></p:nvSpPr>' +
      '<p:spPr><a:xfrm><a:off x="685800" y="2130425"/><a:ext cx="7772400" cy="1470025"/></a:xfrm></p:spPr>' +
      '<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr/></a:p></p:txBody></p:sp>' +
      "</p:spTree></p:cSld></p:sldLayout>";
    const slideXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">' +
      '<p:cSld><p:spTree>' +
      '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>' +
      '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>' +
      '<p:sp><p:nvSpPr><p:cNvPr id="2" name="标题 1"/><p:cNvSpPr/><p:nvPr><p:ph type="ctrTitle"/></p:nvPr></p:nvSpPr>' +
      '<p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>桌面办公标题</a:t></a:r></a:p></p:txBody></p:sp>' +
      '<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="5" name="Table 1"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>' +
      '<p:xfrm><a:off x="914400" y="3800000"/><a:ext cx="7000000" cy="1500000"/></p:xfrm>' +
      '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl>' +
      '<a:tblGrid><a:gridCol w="2000000"/><a:gridCol w="2000000"/><a:gridCol w="3000000"/></a:tblGrid>' +
      '<a:tr h="500000"><a:tc gridSpan="2"><a:txBody><a:bodyPr/><a:p><a:r><a:t>合并列</a:t></a:r></a:p></a:txBody></a:tc><a:tc hMerge="1"/><a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>第三列</a:t></a:r></a:p></a:txBody></a:tc></a:tr>' +
      "</a:tbl></a:graphicData></a:graphic></p:graphicFrame>" +
      "</p:spTree></p:cSld></p:sld>";
    const pptxBytes = encodeZipStoreArchive([
      {
        fileName: "ppt/presentation.xml",
        content: ENCODER.encode(
          '<?xml version="1.0" encoding="UTF-8"?>' +
            '<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
            '<p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst>' +
            '<p:sldSz cx="9144000" cy="6858000"/>' +
            "</p:presentation>"
        )
      },
      {
        fileName: "ppt/_rels/presentation.xml.rels",
        content: ENCODER.encode(
          '<?xml version="1.0" encoding="UTF-8"?>' +
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
            '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>' +
            "</Relationships>"
        )
      },
      {
        fileName: "ppt/slides/_rels/slide1.xml.rels",
        content: ENCODER.encode(
          '<?xml version="1.0" encoding="UTF-8"?>' +
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
            '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>' +
            "</Relationships>"
        )
      },
      { fileName: "ppt/slideLayouts/slideLayout1.xml", content: ENCODER.encode(slideLayoutXml) },
      { fileName: "ppt/slides/slide1.xml", content: ENCODER.encode(slideXml) }
    ]);
    const slides = await importPptxBytesToWppSlides(pptxBytes);
    expect(slides.length).toBe(1);
    expect(slides[0]?.headline).toContain("桌面办公标题");
    const tableEl = slides[0]?.stageLayers?.find((layer) => layer.layerKind === "table");
    expect(tableEl?.tableMatrix?.[0]?.[0]).toBe("合并列");
    expect(tableEl?.tableMatrix?.[0]?.[2]).toBe("第三列");
  });
});

describe("M3-03 桌面办公PDF 内容流 Tc/Tw/Tz/Ts/\" 文本状态与初始 TL=0 对齐", () => {
  it("初始 TL=0、Ts 上标偏移、Tz 水平缩放与双引号三参数算子应精确生效且受 q/Q 栈保护", () => {
    const decoder = (bytes: Uint8Array): string => new TextDecoder("latin1").decode(bytes);
    const stream = [
      "BT",
      "/F1 12 Tf",
      "100 700 Td",
      "(Line0) Tj",
      "T*",
      "(SameY) Tj",
      "q",
      "18 TL",
      "5 Ts",
      "150 Tz",
      "2 1 (WideText) \"",
      "Q",
      "T*",
      "(BackToTL0) Tj",
      "ET"
    ].join("\n");
    const res = extractPositionedRunsWithCtmStack(stream, decoder);
    expect(res.runs.length).toBe(4);
    expect(res.runs[0]?.y).toBeCloseTo(700, 2);
    expect(res.runs[1]?.y).toBeCloseTo(700, 2);
    expect(res.runs[2]?.y).toBeCloseTo(700 - 18 + 5, 2);
    expect(res.runs[2]!.endX - res.runs[2]!.x).toBeGreaterThan(res.runs[0]!.endX - res.runs[0]!.x);
    expect(res.runs[3]?.y).toBeCloseTo(700 - 18, 2);
  });
});
