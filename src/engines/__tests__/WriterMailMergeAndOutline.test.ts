import { describe, expect, it } from "vitest";
import { buildBarcodeOrQrSvgHtml } from "../WriterHomeAndInsertExtras";
import { expandTemplateWithMailRecords, parseCsvToMailRecords } from "../WriterMailMergeEngine";

describe("WriterMailMergeEngine 数据解析与模板展开纯函数测试", () => {
  it("正确解析 CSV 文本为邮件合并列与记录数组", () => {
    const csv = `姓名,部门,城市\n张三,研发部,北京\n"李四","市场部","上海"`;
    const parsed = parseCsvToMailRecords(csv);
    expect(parsed.columns).toEqual(["姓名", "部门", "城市"]);
    expect(parsed.records).toHaveLength(2);
    expect(parsed.records[1].values).toEqual({ 姓名: "李四", 部门: "市场部", 城市: "上海" });
  });

  it("按勾选状态与字段映射逐条展开合并域并插入分页符", () => {
    const tpl = `<p>尊敬的 <span data-wo-merge-field="LastName">«LastName»</span>（<span data-wo-merge-field="城市">«城市»</span>）</p>`;
    const records = [
      { isIncluded: true, values: { 姓名: "张明", 城市: "北京" } },
      { isIncluded: false, values: { 姓名: "跳过者", 城市: "广州" } },
      { isIncluded: true, values: { 姓名: "李华", 城市: "上海" } }
    ];
    const merged = expandTemplateWithMailRecords(tpl, records, { LastName: "姓名" });
    expect(merged).toContain("尊敬的 张明（北京）");
    expect(merged).not.toContain("跳过者");
    expect(merged).toContain("尊敬的 李华（上海）");
    expect(merged).toContain("data-wo-page-break");
  });
});

describe("WriterHomeAndInsertExtras 条码与二维码生成纯函数测试", () => {
  it("确定性生成包含定位角标的二维码与条形码 SVG", () => {
    const qrHtml = buildBarcodeOrQrSvgHtml("qr", "https://example.org");
    expect(qrHtml).toContain("data-wo-qrcode");
    expect(qrHtml).toContain("<svg");

    const barHtml = buildBarcodeOrQrSvgHtml("bar", "690123456");
    expect(barHtml).toContain('data-wo-barcode="bar"');
    expect(barHtml).toContain("690123456");
  });
});
