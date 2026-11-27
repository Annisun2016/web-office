import { describe, expect, it } from "vitest";
import { decodeZipArchive, encodeZipStoreArchive } from "../ZipArchiveCodec";
import { exportWriterDocToDocxBytes } from "../docx/DocxBlockExporter";
import { importDocxBytesToWriterDoc } from "../docx/DocxBlockImporter";
import {
  evaluateSimpleXPath,
  parseXPathSteps,
  updateXmlByXPath
} from "../docx/DocxCustomXmlBindingEngine";
import type { DocxCustomXmlPart } from "../docx/DocxTypes";

describe("Writer 8.2 自定义 XML 数据部件与表单内容控件绑定", () => {
  const SAMPLE_XML =
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<invoice xmlns:ns="http://schemas.example.com/inv">` +
    `<id>INV-2026-999</id>` +
    `<customer>阿里巴巴网络技术有限公司</customer>` +
    `<amount>128000.50</amount>` +
    `</invoice>`;

  const ITEM_ID = "{B46E719A-E7FF-4E61-A125-9C4148B96603}";

  it("能够正确解析与通过 XPath 提取和原地更新 XML 节点", () => {
    const steps = parseXPathSteps("/ns:invoice[1]/ns:customer[1]");
    expect(steps).toHaveLength(2);
    expect(steps[0].tag).toBe("invoice");
    expect(steps[1].tag).toBe("customer");

    const customer = evaluateSimpleXPath(SAMPLE_XML, "/invoice/customer");
    expect(customer).toBe("阿里巴巴网络技术有限公司");

    const amount = evaluateSimpleXPath(SAMPLE_XML, "/ns:invoice[1]/ns:amount[1]");
    expect(amount).toBe("128000.50");

    const updatedXml = updateXmlByXPath(SAMPLE_XML, "/invoice/customer", "蚂蚁科技集团股份有限公司");
    expect(updatedXml).toContain("<customer>蚂蚁科技集团股份有限公司</customer>");
    expect(updatedXml).toContain("<id>INV-2026-999</id>");
    expect(updatedXml).toContain("<amount>128000.50</amount>");
  });

  it("能够从带有 customXml/ 的 DOCX 中导入并解析绑定到表单内容控件的数据", async () => {
    const encoder = new TextEncoder();
    const docXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
      `<w:body>` +
      `<w:p>` +
      `<w:r><w:t>客户名称：</w:t></w:r>` +
      `<w:sdt>` +
      `<w:sdtPr>` +
      `<w:alias w:val="客户名称"/>` +
      `<w:tag w:val="customer_name"/>` +
      `<w:dataBinding w:xpath="/invoice/customer" w:storeItemID="${ITEM_ID}"/>` +
      `</w:sdtPr>` +
      `<w:sdtContent><w:r><w:t></w:t></w:r></w:sdtContent>` +
      `</w:sdt>` +
      `</w:p>` +
      `<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>` +
      `</w:body></w:document>`;

    const propsXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<ds:datastoreItem ds:itemID="${ITEM_ID}" xmlns:ds="http://schemas.openxmlformats.org/officeDocument/2006/customXml"/>`;

    const rootRelsXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>` +
      `<Relationship Id="rIdCustom1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXml" Target="customXml/item1.xml"/>` +
      `</Relationships>`;

    const docxBytes = encodeZipStoreArchive([
      { fileName: "[Content_Types].xml", content: encoder.encode('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>') },
      { fileName: "_rels/.rels", content: encoder.encode(rootRelsXml) },
      { fileName: "word/document.xml", content: encoder.encode(docXml) },
      { fileName: "customXml/item1.xml", content: encoder.encode(SAMPLE_XML) },
      { fileName: "customXml/itemProps1.xml", content: encoder.encode(propsXml) }
    ]);

    const imported = await importDocxBytesToWriterDoc(docxBytes);
    expect(imported.customXmlParts).toHaveLength(1);
    expect(imported.customXmlParts![0].itemId).toBe(ITEM_ID);

    expect(imported.html).toContain('data-wo-binding-xpath="/invoice/customer"');
    expect(imported.html).toContain(`data-wo-binding-store-id="${ITEM_ID}"`);
    expect(imported.html).toContain("阿里巴巴网络技术有限公司");
  });

  it("当用户在前端编辑绑定控件内容时，导出 DOCX 能够双向回写同步更新 Custom XML 数据部件", async () => {
    const customXmlPart: DocxCustomXmlPart = {
      itemId: ITEM_ID,
      xmlContent: SAMPLE_XML,
      partName: "customXml/item1.xml",
      propsPartName: "customXml/itemProps1.xml"
    };

    const editedHtml =
      `<p>客户名称：` +
      `<span data-wo-cc="richText" data-wo-cc-title="客户名称" data-wo-cc-tag="customer_name" ` +
      `data-wo-binding-xpath="/invoice/customer" data-wo-binding-store-id="${ITEM_ID}">` +
      `华为技术有限公司` +
      `</span></p>`;

    const exportedBytes = exportWriterDocToDocxBytes(editedHtml, {
      customXmlParts: [customXmlPart]
    });

    const zipFiles = await decodeZipArchive(exportedBytes);

    const updatedItemXml = new TextDecoder().decode(zipFiles.get("customXml/item1.xml")!);
    expect(updatedItemXml).toContain("<customer>华为技术有限公司</customer>");
    expect(updatedItemXml).toContain("<id>INV-2026-999</id>");

    const rootRels = new TextDecoder().decode(zipFiles.get("_rels/.rels")!);
    expect(rootRels).toContain("http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXml");
    expect(rootRels).toContain('Target="customXml/item1.xml"');

    const contentTypes = new TextDecoder().decode(zipFiles.get("[Content_Types].xml")!);
    expect(contentTypes).toContain("application/vnd.openxmlformats-officedocument.customXmlProperties+xml");

    const reimported = await importDocxBytesToWriterDoc(exportedBytes);
    expect(reimported.html).toContain("华为技术有限公司");
    expect(reimported.customXmlParts![0].xmlContent).toContain("<customer>华为技术有限公司</customer>");
  });
});
