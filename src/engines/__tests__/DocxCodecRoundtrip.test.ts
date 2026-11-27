import { describe, expect, it } from "vitest";
import { exportWriterDocToDocxBytes, importDocxBytesToWriterDoc } from "../DocxCodec";
import { decodeZipArchive } from "../ZipArchiveCodec";

const SAMPLE_1X1_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

describe("DocxCodec OOXML 高保真双向往返", () => {
  it("普通段落不注入硬编码 margin:6px 0，显式间距、缩进、行距与对齐精准往返", async () => {
    const srcHtml = [
      "<p>标准正文第一段</p>",
      '<p style="text-align:justify;margin-top:12pt;margin-bottom:6pt;line-height:1.5;margin-left:21pt;text-indent:21pt;" data-wo-line-num-suppress="1">带缩进与行距段落</p>',
      '<h2 style="text-align:center;">二级标题示例</h2>',
      "<blockquote>引用块内容</blockquote>"
    ].join("\n");

    const bytes = exportWriterDocToDocxBytes(srcHtml);
    const imported = await importDocxBytesToWriterDoc(bytes);

    expect(imported.html).toContain("<p>标准正文第一段</p>");
    expect(imported.html).not.toContain("margin:6px 0");
    expect(imported.html).toContain("margin-top:12pt");
    expect(imported.html).toContain("margin-bottom:6pt");
    expect(imported.html).toContain("line-height:1.5");
    expect(imported.html).toContain("margin-left:21pt");
    expect(imported.html).toContain("text-indent:21pt");
    expect(imported.html).toContain('data-wo-line-num-suppress="1"');
    expect(imported.html).toContain("<h2");
    expect(imported.html).toContain("<blockquote");
  });

  it("字符全属性（双删除线、波浪彩色下划线、上下标、高亮、字间距、着重号）往返保留", async () => {
    const srcHtml = `<p><span style="font-family:'KaiTi';font-size:14pt;font-weight:700;font-style:italic;color:#d93026;background-color:#ffff00;text-decoration-line:underline;text-decoration-style:wavy;text-decoration-color:#2563eb;letter-spacing:2pt;text-emphasis:dot;">重点装饰</span><span style="text-decoration-line:line-through;text-decoration-style:double;">双删</span><sup>上标</sup><sub>下标</sub></p>`;
    const bytes = exportWriterDocToDocxBytes(srcHtml);
    const imported = await importDocxBytesToWriterDoc(bytes);

    expect(imported.html).toContain("font-weight:700");
    expect(imported.html).toContain("font-style:italic");
    expect(imported.html).toContain("text-decoration-style:wavy");
    expect(imported.html).toContain("text-decoration-color:#2563EB");
    expect(imported.html).toContain("color:#D93026");
    expect(imported.html).toContain("background-color:#FFFF00");
    expect(imported.html).toContain("letter-spacing:2pt");
    expect(imported.html).toContain("text-emphasis:dot");
    expect(imported.html).toContain("text-decoration-style:double");
    expect(imported.html).toContain("<sup>");
    expect(imported.html).toContain("<sub>");
  });

  it("版面 sectPr（横向纸张、页边距、不等宽多栏、行号）与页眉页脚域往返一致", async () => {
    const bytes = exportWriterDocToDocxBytes("<p>版面测试</p>", {
      section: {
        paperKey: "a3",
        widthTw: 16838,
        heightTw: 23811,
        isLandscape: true,
        marginTopTw: 1080,
        marginBottomTw: 1200,
        marginLeftTw: 1440,
        marginRightTw: 1440,
        headerDistanceTw: 720,
        footerDistanceTw: 840,
        columns: { isEqualWidth: false, widthsTw: [5000, 9000], spacingsTw: [480], hasLineBetween: true },
        lineNumbering: { isEnabled: true, startAt: 5, countBy: 5, distanceMm: 10, restartMode: "continuous", isBlankLineSkipped: false }
      },
      headerFooter: {
        headerText: "机密技术规范",
        footerTemplate: "第 {PAGE} 页 / 共 {NUMPAGES} 页",
        hasHeaderBottomRule: true,
        isFirstPageDifferent: true,
        isOddEvenDifferent: true
      }
    });

    const imported = await importDocxBytesToWriterDoc(bytes);
    expect(imported.section.paperKey).toBe("a3");
    expect(imported.section.isLandscape).toBe(true);
    expect(imported.section.marginTopTw).toBe(1080);
    expect(imported.section.marginLeftTw).toBe(1440);
    expect(imported.section.columns.isEqualWidth).toBe(false);
    expect(imported.section.columns.widthsTw).toEqual([5000, 9000]);
    expect(imported.section.columns.hasLineBetween).toBe(true);
    expect(imported.section.lineNumbering.isEnabled).toBe(true);
    expect(imported.section.lineNumbering.startAt).toBe(5);
    expect(imported.section.lineNumbering.countBy).toBe(5);
    expect(imported.section.lineNumbering.restartMode).toBe("continuous");
    expect(imported.hasCustomHeaderFooter).toBe(true);
    expect(imported.headerFooter.headerText).toBe("机密技术规范");
    expect(imported.headerFooter.footerTemplate).toBe("第 {PAGE} 页 / 共 {NUMPAGES} 页");
    expect(imported.headerFooter.isFirstPageDifferent).toBe(true);
    expect(imported.headerFooter.isOddEvenDifferent).toBe(true);
  });

  it("高阶表格（colspan、rowspan 纵向合并、thead 重复表头、底纹与对齐）无损往返", async () => {
    const tableHtml = `
      <table data-repeat-header="1" style="width:100%;border-collapse:collapse;">
        <thead>
          <tr>
            <th style="background-color:#EFF6FF;">大类</th>
            <th colspan="2" style="background-color:#EFF6FF;">指标明细</th>
          </tr>
        </thead>
        <tbody>
          <tr style="height:28pt;">
            <td rowspan="2" style="vertical-align:middle;background-color:#F8FAFC;">核心业务</td>
            <td>收入</td>
            <td>1200</td>
          </tr>
          <tr>
            <td>利润</td>
            <td>360</td>
          </tr>
        </tbody>
      </table>
    `;
    const bytes = exportWriterDocToDocxBytes(tableHtml);
    const imported = await importDocxBytesToWriterDoc(bytes);

    expect(imported.html).toContain('data-repeat-header="1"');
    expect(imported.html).toContain("<thead>");
    expect(imported.html).toContain('colspan="2"');
    expect(imported.html).toContain('rowspan="2"');
    expect(imported.html).toContain("vertical-align:middle");
    expect(imported.html).toContain("background-color:#EFF6FF");
    expect(imported.html).toContain("height:28pt");
    const tdCountInLastRow = imported.html.split("<tr").pop() ?? "";
    expect((tdCountInLastRow.match(/<td/g) ?? []).length).toBe(2);
  });

  it("列表多级编号、内嵌图片媒体包、修订批注、尾注、超链接、合并域、内容控件与公式全量往返", async () => {
    const complexHtml = [
      `<ul><li>无序项 A</li><li>无序项 B</li></ul>`,
      `<ol data-wo-list="outline"><li data-wo-list-level="0">一级纲要</li><li data-wo-list-level="1">二级纲要</li></ol>`,
      `<p>图片：<img src="${SAMPLE_1X1_PNG_DATA_URL}" style="width:120px;height:80px;float:right;" data-wo-wrap="square"/></p>`,
      `<p><img src="${SAMPLE_1X1_PNG_DATA_URL}" style="width:96px;height:64px;" data-wo-wrap="inline"/></p>`,
      `<p>审阅：<ins class="wo-rev-ins" data-rev-author="张三">新增词</ins><del class="wo-rev-del" data-rev-author="李四">旧词</del><span data-wo-comment="1" data-rev-author="王五" data-wo-comment-text="请核实数据">请核实数据</span></p>`,
      `<p>引用尾注<sup id="wo-en-ref-1" class="wo-endnote-sup" data-wo-endnote-ref="1">[1]</sup>与<a href="https://example.org/spec">外部链接</a>及<span id="bm_intro" data-wo-bookmark="bm_intro">书签</span></p>`,
      `<p>域与控件：<span data-wo-merge-field="CustomerName">«CustomerName»</span> <span data-wo-cc="plainText" data-wo-cc-title="客户简称">示例公司</span> <span data-wo-equation="1" data-wo-latex="\\frac{a}{b}">a/b</span></p>`,
      `<div contenteditable="false" data-wo-section-break="oddPage" data-wo-page-break="oddPage">— 分节符 —</div>`,
      `<section class="wo-endnote-section"><hr class="wo-endnote-divider"/><div id="wo-en-note-1" class="wo-endnote-item"><span class="wo-endnote-back">[1] ↑</span> <span contenteditable="true">国家标准 GB/T 9704</span></div></section>`
    ].join("\n");

    const bytes = exportWriterDocToDocxBytes(complexHtml);
    const archive = await decodeZipArchive(bytes);
    expect(archive.has("word/numbering.xml")).toBe(true);
    expect(archive.has("word/comments.xml")).toBe(true);
    expect(archive.has("word/endnotes.xml")).toBe(true);
    expect(archive.has("word/media/image1.png")).toBe(true);

    const imported = await importDocxBytesToWriterDoc(bytes);
    expect(imported.html).toContain("<ul>");
    expect(imported.html).toContain('data-wo-list="outline"');
    expect(imported.html).toContain('data-wo-list-level="1"');
    expect(imported.html).toContain("data:image/png;base64,");
    expect(imported.html).toContain("width:120px;height:80px");
    expect(imported.html).toContain('data-wo-wrap="square"');
    expect(imported.html).toContain('data-wo-wrap="inline"');
    expect(imported.html).toContain("width:96px;height:64px");
    expect(imported.html).toContain('class="wo-rev-ins"');
    expect(imported.html).toContain('class="wo-rev-del"');
    expect(imported.html).toContain('data-wo-comment="1"');
    expect(imported.html).toContain("请核实数据");
    expect(imported.html).toContain('data-wo-endnote-ref="1"');
    expect(imported.html).toContain("国家标准 GB/T 9704");
    expect(imported.html).toContain('href="https://example.org/spec"');
    expect(imported.html).toContain('data-wo-bookmark="bm_intro"');
    expect(imported.html).toContain('data-wo-merge-field="CustomerName"');
    expect(imported.html).toContain('data-wo-cc="plainText"');
    expect(imported.html).toContain('data-wo-equation="1"');
    expect(imported.html).toContain('data-wo-section-break="oddPage"');
  });

  it("表格禁止跨页断行 cantSplit 与浮动环绕 tblpPr 双向往返保真", async () => {
    const tableHtml = [
      '<table data-wo-tbl-floating="1" style="width:100%;">',
      '  <tr data-repeat-header="1"><th>标题栏 A</th><th>标题栏 B</th></tr>',
      '  <tr data-wo-cant-split="1"><td>不可拆分行</td><td>数据内容</td></tr>',
      '</table>'
    ].join("\n");

    const bytes = exportWriterDocToDocxBytes(tableHtml);
    const archive = await decodeZipArchive(bytes);
    const docXml = new TextDecoder().decode(archive.get("word/document.xml") ?? new Uint8Array());
    expect(docXml).toContain("<w:cantSplit/>");
    expect(docXml).toContain("<w:tblpPr");
    expect(docXml).toContain("<w:tblHeader/>");

    const imported = await importDocxBytesToWriterDoc(bytes);
    expect(imported.html).toContain('data-wo-cant-split="1"');
    expect(imported.html).toContain('data-wo-tbl-floating="1"');
    expect(imported.html).toContain('data-repeat-header="1"');
  });

  it("连续分节符与节内多栏设置（data-wo-cols 与 data-wo-col-space）精准往返", async () => {
    const srcHtml = [
      "<p>单栏引言内容</p>",
      '<div data-wo-section-break="continuous" data-wo-cols="2" data-wo-col-space="720">分节符</div>',
      "<p>双栏排版主体内容</p>"
    ].join("\n");

    const bytes = exportWriterDocToDocxBytes(srcHtml);
    const archive = await decodeZipArchive(bytes);
    const docXml = new TextDecoder().decode(archive.get("word/document.xml") ?? new Uint8Array());
    expect(docXml).toContain('<w:type w:val="continuous"/>');
    expect(docXml).toContain('<w:cols w:num="2" w:space="720"/>');

    const imported = await importDocxBytesToWriterDoc(bytes);
    expect(imported.html).toContain('data-wo-section-break="continuous"');
    expect(imported.html).toContain('data-wo-cols="2"');
    expect(imported.html).toContain('data-wo-col-space="720"');
  });

  it("链接文本框链条（data-wo-tb-id, data-wo-tb-next, data-wo-tb-prev）通过 OOXML drawingML txbxContent 往返保留", async () => {
    const srcHtml = [
      '<div data-wo-shape="1" data-wo-textbox="1" data-wo-tb-id="tb_story_1" data-wo-tb-next="tb_story_2">第一文本框内容</div>',
      '<div data-wo-shape="1" data-wo-textbox="1" data-wo-tb-id="tb_story_2" data-wo-tb-prev="tb_story_1">第二文本框内容</div>'
    ].join("\n");

    const bytes = exportWriterDocToDocxBytes(srcHtml);
    const archive = await decodeZipArchive(bytes);
    const docXml = new TextDecoder().decode(archive.get("word/document.xml") ?? new Uint8Array());
    expect(docXml).toContain('w14:id="tb_story_1"');
    expect(docXml).toContain('w14:next="tb_story_2"');
    expect(docXml).toContain('w14:id="tb_story_2"');
    expect(docXml).toContain('w14:prev="tb_story_1"');

    const imported = await importDocxBytesToWriterDoc(bytes);
    expect(imported.html).toContain('data-wo-tb-id="tb_story_1"');
    expect(imported.html).toContain('data-wo-tb-next="tb_story_2"');
    expect(imported.html).toContain('data-wo-tb-id="tb_story_2"');
    expect(imported.html).toContain('data-wo-tb-prev="tb_story_1"');
  });

  it("公文红头排版与文档网格设置（<w:docGrid> linesAndChars/linePitch/charSpace）高保真双向往返", async () => {
    const srcHtml = [
      '<div data-wo-section-break="continuous" data-wo-doc-grid-type="linesAndChars" data-wo-doc-grid-line-pitch="360" data-wo-doc-grid-char-space="240">节一分节符</div>',
      '<p data-wo-paragraph="1">公文红头正文第一段，每行28字等宽网格排版</p>'
    ].join("\n");

    const bytes = exportWriterDocToDocxBytes(srcHtml, {
      section: {
        docGrid: {
          type: "linesAndChars",
          linePitchTw: 312,
          charSpace: 420
        }
      }
    });

    const archive = await decodeZipArchive(bytes);
    const docXml = new TextDecoder().decode(archive.get("word/document.xml") ?? new Uint8Array());
    // 连续分节符节设置中包含网格定义
    expect(docXml).toContain('<w:docGrid w:type="linesAndChars" w:linePitch="360" w:charSpace="240"/>');
    // 全局节设置中包含网格定义
    expect(docXml).toContain('<w:docGrid w:type="linesAndChars" w:linePitch="312" w:charSpace="420"/>');

    const imported = await importDocxBytesToWriterDoc(bytes);
    expect(imported.section.docGrid?.type).toBe("linesAndChars");
    expect(imported.section.docGrid?.linePitchTw).toBe(312);
    expect(imported.section.docGrid?.charSpace).toBe(420);
    expect(imported.html).toContain('data-wo-doc-grid-type="linesAndChars"');
    expect(imported.html).toContain('data-wo-doc-grid-line-pitch="360"');
    expect(imported.html).toContain('data-wo-doc-grid-char-space="240"');
  });

  it("段落文字对齐基线（data-wo-text-alignment 与 <w:textAlignment>）高保真往返保留", async () => {
    const srcHtml = '<p data-wo-paragraph="1" data-wo-text-alignment="center">大字与小字居中对齐段落</p>';
    const bytes = exportWriterDocToDocxBytes(srcHtml);
    const archive = await decodeZipArchive(bytes);
    const docXml = new TextDecoder().decode(archive.get("word/document.xml") ?? new Uint8Array());
    expect(docXml).toContain('<w:textAlignment w:val="center"/>');

    const imported = await importDocxBytesToWriterDoc(bytes);
    expect(imported.html).toContain('data-wo-text-alignment="center"');
  });

  it("文档保护设置（<w:documentProtection>）与只读区域例外（<w:permStart>/<w:permEnd>）高保真往返", async () => {
    const srcHtml = [
      '<div data-wo-doc-protection="readOnly" data-wo-protection-enforced="1" data-wo-protection-provider="rsaAES" data-wo-protection-alg-class="hash" data-wo-protection-alg-type="typeAny" data-wo-protection-algorithm-sid="14" data-wo-protection-spin-count="100000" data-wo-protection-hash="dGVzdEhhc2g=" data-wo-protection-salt="dGVzdFNhbHQ=" style="display:none;"></div>',
      '<p>受保护只读段落 <span data-wo-perm-start="0" data-wo-perm-group="everyone"></span>可编辑区域内容<span data-wo-perm-end="0"></span> 继续受保护正文</p>'
    ].join("\n");

    const bytes = exportWriterDocToDocxBytes(srcHtml, {
      protection: {
        edit: "readOnly",
        enforcement: true,
        cryptProviderType: "rsaAES",
        cryptAlgorithmClass: "hash",
        cryptAlgorithmType: "typeAny",
        cryptAlgorithmSid: 14,
        cryptSpinCount: 100000,
        hash: "dGVzdEhhc2g=",
        salt: "dGVzdFNhbHQ="
      }
    });

    const archive = await decodeZipArchive(bytes);
    const settingsXml = new TextDecoder().decode(archive.get("word/settings.xml") ?? new Uint8Array());
    expect(settingsXml).toContain('<w:documentProtection');
    expect(settingsXml).toContain('w:edit="readOnly"');
    expect(settingsXml).toContain('w:enforcement="1"');
    expect(settingsXml).toContain('w:cryptProviderType="rsaAES"');
    expect(settingsXml).toContain('w:cryptAlgorithmClass="hash"');
    expect(settingsXml).toContain('w:cryptAlgorithmType="typeAny"');
    expect(settingsXml).toContain('w:cryptAlgorithmSid="14"');
    expect(settingsXml).toContain('w:cryptSpinCount="100000"');
    expect(settingsXml).toContain('w:hash="dGVzdEhhc2g="');
    expect(settingsXml).toContain('w:salt="dGVzdFNhbHQ="');

    const docXml = new TextDecoder().decode(archive.get("word/document.xml") ?? new Uint8Array());
    expect(docXml).toContain('<w:permStart w:id="0" w:edGroup="everyone"/>');
    expect(docXml).toContain('<w:permEnd w:id="0"/>');

    const imported = await importDocxBytesToWriterDoc(bytes);
    expect(imported.protection).toBeDefined();
    expect(imported.protection?.edit).toBe("readOnly");
    expect(imported.protection?.enforcement).toBe(true);
    expect(imported.protection?.cryptAlgorithmSid).toBe(14);
    expect(imported.protection?.hash).toBe("dGVzdEhhc2g=");
    expect(imported.protection?.salt).toBe("dGVzdFNhbHQ=");

    expect(imported.html).toContain('data-wo-doc-protection="readOnly"');
    expect(imported.html).toContain('data-wo-protection-enforced="1"');
    expect(imported.html).toContain('data-wo-perm-start="0"');
    expect(imported.html).toContain('data-wo-perm-group="everyone"');
    expect(imported.html).toContain('data-wo-perm-end="0"');
  });
});
