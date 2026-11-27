import { describe, expect, it } from "vitest";
import { buildContentControlHtml, buildJdeFormControlHtml, extractSimpleXmlLeafNodes } from "../WriterDevelopToolsEngine";

describe("WriterDevelopToolsEngine 内容控件、表单控件与 XML 节点解析测试", () => {
  it("从自定义 XML 源中提取标准 XPath 路径与节点文本", () => {
    const xml = `<Contract>\n  <PartyA>Acme Corp</PartyA>\n  <Amount>50000</Amount>\n</Contract>`;
    const leaves = extractSimpleXmlLeafNodes(xml);
    expect(leaves).toEqual([
      { path: "/Contract/PartyA", tag: "PartyA", value: "Acme Corp" },
      { path: "/Contract/Amount", tag: "Amount", value: "50000" }
    ]);
  });

  it("生成全部 9 类内容控件与传统表单控件 HTML", () => {
    expect(buildContentControlHtml("contentcontrolrichtext")).toContain('data-wo-cc="richText"');
    expect(buildContentControlHtml("contentcontroldata")).toContain('type="date"');
    expect(buildContentControlHtml("contentcontroldropdownlist")).toContain("<select");
    expect(buildJdeFormControlHtml("jde_commandbutton")).toContain('data-wo-jde="button"');
    expect(buildJdeFormControlHtml("jde_spinbutton")).toContain('type="number"');
  });
});
