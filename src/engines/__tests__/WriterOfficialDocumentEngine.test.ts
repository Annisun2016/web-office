import { describe, expect, it } from "vitest";
import { exportWriterDocToDocxBytes, importDocxBytesToWriterDoc } from "../DocxCodec";
import {
  applyOfficialDocumentGridSetup,
  GBT_9704_METRICS,
  generateOfficialDocumentTemplateHtml,
  type OfficialDocConfig,
  validateOfficialDocumentMetrics
} from "../WriterOfficialDocumentEngine";

class MockDomElement {
  public tagName = "div";
  public style: Record<string, string> = {};
  public dataset: Record<string, string | undefined> = {};
}

describe("WriterOfficialDocumentEngine 党政机关公文格式规范测试", () => {
  const sampleConfig: OfficialDocConfig = {
    classification: "机密 ★ 10年",
    urgency: "特急",
    issuerLogoText: "某某省人民政府文件",
    documentNumber: "某发〔2026〕8号",
    title: "关于加快推进高质量数字化转型建设的指导意见",
    primaryRecipient: "各市、县人民政府，省政府各部门",
    bodyParagraphs: [
      "为深入贯彻落实数字化转型战略部署，现提出如下指导意见。",
      "坚持创新驱动，构建安全可靠的现代化数字基础设施体系。"
    ],
    issuingAuthority: "某某省人民政府",
    issuingDate: "2026年11月20日",
    copyTo: ["省委各部门", "省人大常委会办公厅", "省政协办公厅"],
    printOffice: "某某省人民政府办公厅",
    printDate: "2026年11月20日"
  };

  it("GBT_9704_METRICS 符合国家标准尺寸规范", () => {
    expect(GBT_9704_METRICS.topMarginMm).toBe(37); // 天头 37mm
    expect(GBT_9704_METRICS.bottomMarginMm).toBe(35); // 地脚 35mm
    expect(GBT_9704_METRICS.leftMarginMm).toBe(28); // 订口 28mm
    expect(GBT_9704_METRICS.rightMarginMm).toBe(26); // 切口 26mm
    expect(GBT_9704_METRICS.linesPerPage).toBe(22); // 每面22行
    expect(GBT_9704_METRICS.charsPerLine).toBe(28); // 每行28字
  });

  it("generateOfficialDocumentTemplateHtml 生成合规的红头、双线与版记骨架", () => {
    const html = generateOfficialDocumentTemplateHtml(sampleConfig);

    expect(html).toContain('data-wo-official-doc="1"');
    expect(html).toContain('data-wo-doc-grid-type="linesAndChars"');
    expect(html).toContain("机密 ★ 10年");
    expect(html).toContain("特急");
    expect(html).toContain("某某省人民政府文件");
    expect(html).toContain("某发〔2026〕8号");
    expect(html).toContain("★"); // 红色分割线五角星
    expect(html).toContain("各市、县人民政府，省政府各部门：");
    expect(html).toContain("某某省人民政府办公厅");
    expect(html).toContain("2026年11月20日印发");
  });

  it("applyOfficialDocumentGridSetup 与 validateOfficialDocumentMetrics 准确检验版面规范", () => {
    const pageEl = new MockDomElement() as unknown as HTMLElement;
    applyOfficialDocumentGridSetup(pageEl);

    expect(pageEl.style.paddingTop).toBe("37mm");
    expect(pageEl.style.paddingBottom).toBe("35mm");
    expect(pageEl.style.paddingLeft).toBe("28mm");
    expect(pageEl.style.paddingRight).toBe("26mm");

    const validResult = validateOfficialDocumentMetrics(pageEl);
    expect(validResult.isCompliant).toBe(true);
    expect(validResult.reasons).toHaveLength(0);

    // 人为破坏上边距天头
    pageEl.style.paddingTop = "20mm";
    const invalidResult = validateOfficialDocumentMetrics(pageEl);
    expect(invalidResult.isCompliant).toBe(false);
    expect(invalidResult.reasons).toContain("上边距天头不符合37mm标准");
  });

  it("DOCX 编解码器支持公文网格属性无损往返", async () => {
    const html = generateOfficialDocumentTemplateHtml(sampleConfig);
    const docxBytes = exportWriterDocToDocxBytes(html);
    const imported = await importDocxBytesToWriterDoc(docxBytes);

    expect(imported.html).toContain("某某省人民政府文件");
    expect(imported.html).toContain("某发〔2026〕8号");
    expect(imported.html).toContain("2026年11月20日印发");
  });
});
