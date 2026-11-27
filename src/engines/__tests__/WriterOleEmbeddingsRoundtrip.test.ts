import { describe, expect, it } from "vitest";
import { decodeZipArchive, encodeZipStoreArchive } from "../ZipArchiveCodec";
import { exportWriterDocToDocxBytes } from "../docx/DocxBlockExporter";
import { importDocxBytesToWriterDoc } from "../docx/DocxBlockImporter";
import { decodeBase64ToBytes, encodeBytesToBase64 } from "../docx/DocxStylesAndNumberingCodec";
import { buildFileAttachmentCardHtml } from "../WriterInsertFileAndAttachment";

describe("Writer 8.1 OLE 嵌入式对象与附件包无损往返", () => {
  const MOCK_EXCEL_BYTES = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x06, 0x00, 0xee, 0xff]);
  const MOCK_PDF_BYTES = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 0x0a, 0x25]);

  it("能够正确解析带有 word/embeddings/ 的 DOCX 并保留嵌入包二进制", async () => {
    const encoder = new TextEncoder();
    const docXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ` +
      `xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ` +
      `xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">` +
      `<w:body>` +
      `<w:p>` +
      `<w:r><w:t>请查阅附件报告：</w:t></w:r>` +
      `<w:r>` +
      `<w:object>` +
      `<v:shape id="_x0000_i1025" style="width:120pt;height:40pt"><v:imagedata o:title="财务预算.xlsx"/></v:shape>` +
      `<o:OLEObject Type="Embed" ProgID="Excel.Sheet.12" ShapeID="_x0000_i1025" DrawAspect="Icon" r:id="rIdEmbed1"/>` +
      `</w:object>` +
      `</w:r>` +
      `</w:p>` +
      `<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>` +
      `</w:body></w:document>`;

    const relsXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rIdEmbed1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/oleObject" Target="embeddings/oleObject1.bin"/>` +
      `</Relationships>`;

    const docxBytes = encodeZipStoreArchive([
      { fileName: "[Content_Types].xml", content: encoder.encode('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/></Types>') },
      { fileName: "_rels/.rels", content: encoder.encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>') },
      { fileName: "word/document.xml", content: encoder.encode(docXml) },
      { fileName: "word/_rels/document.xml.rels", content: encoder.encode(relsXml) },
      { fileName: "word/embeddings/oleObject1.bin", content: MOCK_EXCEL_BYTES }
    ]);

    const imported = await importDocxBytesToWriterDoc(docxBytes);
    expect(imported.html).toContain('data-wo-ole-object="1"');
    expect(imported.html).toContain('data-wo-file-attachment="1"');
    expect(imported.html).toContain('data-wo-embed-target="word/embeddings/oleObject1.bin"');
    expect(imported.html).toContain("财务预算.xlsx");
    expect(imported.html).toContain('data-wo-embed-base64="');
    expect(imported.html).toContain('data-wo-ole-download="1"');

    expect(imported.embeddings).toBeDefined();
    const storedBytes = imported.embeddings?.get("word/embeddings/oleObject1.bin");
    expect(storedBytes).toBeDefined();
    expect(Array.from(storedBytes!)).toEqual(Array.from(MOCK_EXCEL_BYTES));
  });

  it("能够将带嵌入式对象和 base64 的 HTML 导出为标准 DOCX 并包含 word/embeddings/", async () => {
    const base64Data = encodeBytesToBase64(MOCK_PDF_BYTES);
    const html =
      `<p>文档规范见下：` +
      `<span contenteditable="false" data-wo-ole-object="1" data-wo-file-attachment="1" ` +
      `data-file-name="规范文档.pdf" data-wo-prog-id="AcroExch.Document" ` +
      `data-wo-embed-base64="${base64Data}">` +
      `<span>PDF</span><span>规范文档.pdf</span>` +
      `<a href="data:application/pdf;base64,${base64Data}" download="规范文档.pdf">下载</a>` +
      `</span></p>`;

    const docxBytes = exportWriterDocToDocxBytes(html);
    const zipFiles = await decodeZipArchive(docxBytes);

    const relsContent = new TextDecoder().decode(zipFiles.get("word/_rels/document.xml.rels")!);
    expect(relsContent).toContain("http://schemas.openxmlformats.org/officeDocument/2006/relationships/oleObject");
    expect(relsContent).toContain("embeddings/oleObject1.pdf");

    const embedFileBytes = zipFiles.get("word/embeddings/oleObject1.pdf");
    expect(embedFileBytes).toBeDefined();
    expect(Array.from(embedFileBytes!)).toEqual(Array.from(MOCK_PDF_BYTES));

    const contentTypes = new TextDecoder().decode(zipFiles.get("[Content_Types].xml")!);
    expect(contentTypes).toContain('/word/embeddings/oleObject1.pdf"');
  });

  it("支持从 buildFileAttachmentCardHtml 插入的附件无损导出并往返", async () => {
    const base64Data = encodeBytesToBase64(MOCK_EXCEL_BYTES);
    const cardHtml = buildFileAttachmentCardHtml(
      "年度统计.xlsx",
      MOCK_EXCEL_BYTES.length,
      `data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,${base64Data}`,
      base64Data,
      "Excel.Sheet.12"
    );
    const initialHtml = `<p>附表：${cardHtml}</p>`;

    const exportedBytes = exportWriterDocToDocxBytes(initialHtml);
    const importedDoc = await importDocxBytesToWriterDoc(exportedBytes);

    expect(importedDoc.html).toContain('data-wo-ole-object="1"');
    expect(importedDoc.html).toContain("年度统计.xlsx");

    const roundtripBytes = importedDoc.embeddings?.get("word/embeddings/oleObject1.xlsx");
    expect(roundtripBytes).toBeDefined();
    expect(Array.from(roundtripBytes!)).toEqual(Array.from(MOCK_EXCEL_BYTES));
  });

  it("端到端往返（Round-trip）保持嵌入对象二进制无损", async () => {
    const originalBase64 = encodeBytesToBase64(MOCK_PDF_BYTES);
    const initialHtml =
      `<p>项目企划书：` +
      `<span contenteditable="false" data-wo-ole-object="1" data-wo-file-attachment="1" ` +
      `data-file-name="企划书.pdf" data-wo-embed-base64="${originalBase64}">` +
      `<a href="data:application/pdf;base64,${originalBase64}" download="企划书.pdf">下载</a>` +
      `</span></p>`;

    const docx1 = exportWriterDocToDocxBytes(initialHtml);
    const imported1 = await importDocxBytesToWriterDoc(docx1);

    const docx2 = exportWriterDocToDocxBytes(imported1.html);
    const imported2 = await importDocxBytesToWriterDoc(docx2);

    expect(imported2.html).toContain("企划书.pdf");
    const finalBytes = imported2.embeddings?.get("word/embeddings/oleObject1.pdf");
    expect(finalBytes).toBeDefined();
    expect(decodeBase64ToBytes(originalBase64)).toEqual(finalBytes);
  });
});
