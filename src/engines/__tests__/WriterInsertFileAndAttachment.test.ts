import { describe, expect, it } from "vitest";
import {
  buildFileAttachmentCardHtml,
  convertPlainTextToParagraphHtml,
  formatAttachmentSize,
  parseTextFromUploadedFile
} from "../WriterInsertFileAndAttachment";

describe("WriterInsertFileAndAttachment", () => {
  it("格式化附件大小覆盖 B / KB / MB 区间", () => {
    expect(formatAttachmentSize(512)).toBe("512 B");
    expect(formatAttachmentSize(2048)).toBe("2.0 KB");
    expect(formatAttachmentSize(3 * 1024 * 1024)).toBe("3.0 MB");
  });

  it("纯文本按行拆分为段落并转义 HTML 特殊字符，空文本返回空串", () => {
    expect(convertPlainTextToParagraphHtml("   \r\n  ")).toBe("");
    const html = convertPlainTextToParagraphHtml("第一行 <tag>\r\n\r\n第二行 & \"引号\"");
    expect(html).toBe("<p>第一行 &lt;tag&gt;</p><p><br></p><p>第二行 &amp; &quot;引号&quot;</p>");
  });

  it("按文件扩展名路由解析 .txt / .html / .docx", async () => {
    const encoder = new TextEncoder();
    const txtResult = await parseTextFromUploadedFile("notes.md", encoder.encode("正文首行\n正文次行"));
    expect(txtResult).toBe("<p>正文首行</p><p>正文次行</p>");

    const htmlResult = await parseTextFromUploadedFile("snippet.HTM", encoder.encode("<p>段落</p><script>bad()</script>"), {
      sanitizeHtml: (raw) => raw.replace(/<script[\s\S]*?<\/script>/gi, "")
    });
    expect(htmlResult).toBe("<p>段落</p>");

    const docxResult = await parseTextFromUploadedFile("report.docx", encoder.encode("stub"), {
      parseDocx: async () => "<p onclick='evil()'>导入内容</p>",
      sanitizeHtml: (raw) => raw.replace(/\s+onclick='[^']*'/gi, "")
    });
    expect(docxResult).toBe("<p>导入内容</p>");
  });

  it("生成带扩展名徽标、大小与转义下载链接的附件卡片", () => {
    const cardHtml = buildFileAttachmentCardHtml('需求"文档".pdf', 1536, "blob:http://localhost/file-1");
    expect(cardHtml).toContain('data-wo-file-attachment="1"');
    expect(cardHtml).toContain("PDF");
    expect(cardHtml).toContain("1.5 KB");
    expect(cardHtml).toContain("需求&quot;文档&quot;.pdf");
    expect(cardHtml).toContain('href="blob:http://localhost/file-1"');
  });
});
