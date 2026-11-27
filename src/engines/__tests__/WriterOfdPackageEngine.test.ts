import { describe, it, expect } from "vitest";
import {
  WriterOfdPackageEngine,
  type OfdDocumentMeta,
  type OfdPage
} from "../WriterOfdPackageEngine";

describe("WriterOfdPackageEngine", () => {
  const meta: OfdDocumentMeta = {
    docId: "OFD-2026-DOC01",
    title: "国家版式电子公文标准测试",
    author: "国务院办公厅",
    creationDate: "2026-03-20"
  };

  const pages: OfdPage[] = [
    {
      pageId: 1,
      widthMm: 210,
      heightMm: 297,
      textObjects: [
        {
          id: "txt1",
          x: 30,
          y: 40,
          size: 16,
          font: "SimSun",
          text: "国家标准版式公文正文第一页"
        }
      ]
    },
    {
      pageId: 2,
      widthMm: 210,
      heightMm: 297,
      textObjects: [
        {
          id: "txt2",
          x: 30,
          y: 40,
          size: 14,
          text: "国家标准版式公文正文第二页"
        }
      ]
    }
  ];

  it("should generate root OFD.xml complying with GB/T 33190 standard", () => {
    const ofdXml = WriterOfdPackageEngine.buildOfdXml(meta);
    expect(ofdXml).toContain('<ofd:OFD xmlns:ofd="http://www.ofdspec.org/2016" Version="1.0" DocType="OFD">');
    expect(ofdXml).toContain("<ofd:DocID>OFD-2026-DOC01</ofd:DocID>");
    expect(ofdXml).toContain("<ofd:DocRoot>Doc_0/Document.xml</ofd:DocRoot>");
  });

  it("should generate Document.xml with page references", () => {
    const docXml = WriterOfdPackageEngine.buildDocumentXml(pages);
    expect(docXml).toContain('<ofd:Document xmlns:ofd="http://www.ofdspec.org/2016">');
    expect(docXml).toContain('<ofd:Page ID="1" BaseLoc="Pages/Page_1/Content.xml"/>');
    expect(docXml).toContain('<ofd:Page ID="2" BaseLoc="Pages/Page_2/Content.xml"/>');
  });

  it("should generate Content.xml with text primitives", () => {
    const contentXml = WriterOfdPackageEngine.buildPageContentXml(pages[0]);
    expect(contentXml).toContain('<ofd:Page xmlns:ofd="http://www.ofdspec.org/2016">');
    expect(contentXml).toContain('<ofd:Layer Type="Body">');
    expect(contentXml).toContain('<ofd:TextObject ID="txt1"');
    expect(contentXml).toContain("<ofd:TextCode X=\"30\" Y=\"40\">国家标准版式公文正文第一页</ofd:TextCode>");
  });

  it("should generate full package manifest files dictionary", () => {
    const pkg = WriterOfdPackageEngine.generateOfdPackage(meta, pages);
    expect(pkg.pageCount).toBe(2);
    expect(pkg.files["OFD.xml"]).toBeDefined();
    expect(pkg.files["Doc_0/Document.xml"]).toBeDefined();
    expect(pkg.files["Doc_0/Pages/Page_1/Content.xml"]).toBeDefined();
    expect(pkg.files["Doc_0/Pages/Page_2/Content.xml"]).toBeDefined();
  });
});
