import { describe, expect, it } from "vitest";
import {
  alignGenkoCellGlyphs,
  formatGenkoSvgDataUrl,
  generateGenkoSheetSvg,
  parseGenkoDimensions,
  DEFAULT_GENKO_CONFIG
} from "../WriterGenkoSheetEngine";
import {
  executeBatchMailMerge,
  parseCsvToMailRecords
} from "../WriterMailMergeEngine";

describe("WriterGenkoSheetEngine 稿纸排版与网格生成", () => {
  it("应准确解析稿纸行列规格并生成标准网格 SVG", () => {
    const dim400 = parseGenkoDimensions("20x20");
    expect(dim400).toEqual({ columns: 20, rows: 20 });

    const dim500 = parseGenkoDimensions("20x25");
    expect(dim500).toEqual({ columns: 20, rows: 25 });

    const svgXml = generateGenkoSheetSvg(DEFAULT_GENKO_CONFIG, 24, 24);
    expect(svgXml).toContain('<svg xmlns="http://www.w3.org/2000/svg"');
    expect(svgXml).toContain('stroke="#d93026"');
    expect(svgXml).toContain('width="480"');
    expect(svgXml).toContain('height="480"');

    const dataUrl = formatGenkoSvgDataUrl(svgXml);
    expect(dataUrl.startsWith("data:image/svg+xml;utf8,")).toBe(true);
  });

  it("应执行中文标点避头尾禁则，标点自动吸附上一行末尾格", () => {
    // 构造刚好 20 个汉字 + 一个句号
    const twentyChars = "一二三四五六七八九十一二三四五六七八九十";
    const textWithPunctuation = `${twentyChars}。新行开始`;
    const rows = alignGenkoCellGlyphs(textWithPunctuation, 20);

    expect(rows.length).toBe(2);
    // 第一行末尾应吸附句号 "十。"
    expect(rows[0][19]).toBe("十。");
    // 第二行首格应为 "新"
    expect(rows[1][0]).toBe("新");
  });
});

describe("WriterMailMergeEngine 邮件合并批量数据驱动批处理", () => {
  it("应同时支持跨多格式占位符并按记录生成带分页符的连续文档", () => {
    const template = '<p>尊敬的 «姓名»（<<工号>>）：您的业绩评分为 <span data-wo-merge-field="评分">90</span> 分。</p>';
    const dataRecords = [
      { 姓名: "张三", 工号: "EMP001", 评分: "98" },
      { 姓名: "李四", 工号: "EMP002", 评分: "95" }
    ];

    const mergedHtml = executeBatchMailMerge(template, dataRecords);

    expect(mergedHtml).toContain("尊敬的 张三（EMP001）：您的业绩评分为 98 分。");
    expect(mergedHtml).toContain("data-wo-page-break=\"1\"");
    expect(mergedHtml).toContain("尊敬的 李四（EMP002）：您的业绩评分为 95 分。");
  });

  it("应正确解析带引号的 CSV 收件人记录", () => {
    const csvContent = [
      "姓名,职务,部门",
      '"王五","高级工程师","研发部"',
      '"赵六","产品总监","业务部"'
    ].join("\n");

    const parsed = parseCsvToMailRecords(csvContent);
    expect(parsed.columns).toEqual(["姓名", "职务", "部门"]);
    expect(parsed.records.length).toBe(2);
    expect(parsed.records[0].values["姓名"]).toBe("王五");
    expect(parsed.records[0].values["职务"]).toBe("高级工程师");
    expect(parsed.records[1].values["部门"]).toBe("业务部");
  });
});
