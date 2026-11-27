import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  inspectDocumentDom,
  sanitizeAllDocumentData,
  sanitizeCorePropertiesXml,
  sanitizeAppPropertiesXml,
  type DocumentMetadata
} from "../WriterDocumentInspectorEngine";

type MockChild = MockDomNode | MockTextNode;

class MockTextNode {
  public nodeType = 3;
  public parentNode: MockDomNode | null = null;
  public nodeValue: string;

  constructor(text: string) {
    this.nodeValue = text;
  }

  get textContent(): string {
    return this.nodeValue;
  }

  public remove(): void {
    if (this.parentNode) {
      const idx = this.parentNode.childNodes.indexOf(this);
      if (idx !== -1) this.parentNode.childNodes.splice(idx, 1);
      this.parentNode = null;
    }
  }
}

class MockDomNode {
  public tagName: string;
  public attributes: Map<string, string> = new Map();
  public childNodes: MockChild[] = [];
  public parentNode: MockDomNode | null = null;
  public nodeType = 1;

  constructor(tagName: string, text = "") {
    this.tagName = tagName.toUpperCase();
    if (text) {
      this.appendChild(new MockTextNode(text));
    }
  }

  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join("");
  }

  get firstChild(): MockChild | null {
    return this.childNodes[0] ?? null;
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name.toLowerCase()) ?? null;
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name.toLowerCase(), value);
  }

  public removeAttribute(name: string): void {
    this.attributes.delete(name.toLowerCase());
  }

  public hasAttribute(name: string): boolean {
    return this.attributes.has(name.toLowerCase());
  }

  public appendChild<T extends MockChild>(child: T): T {
    child.remove();
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }

  public insertBefore<T extends MockChild>(newChild: T, refChild: MockChild): T {
    newChild.remove();
    const idx = this.childNodes.indexOf(refChild);
    newChild.parentNode = this;
    if (idx !== -1) {
      this.childNodes.splice(idx, 0, newChild);
    } else {
      this.childNodes.push(newChild);
    }
    return newChild;
  }

  public remove(): void {
    if (this.parentNode) {
      const idx = this.parentNode.childNodes.indexOf(this);
      if (idx !== -1) {
        this.parentNode.childNodes.splice(idx, 1);
      }
      this.parentNode = null;
    }
  }

  public querySelectorAll<T = Element>(selector: string): T[] {
    const tokens = selector.split(",").map((s) => s.trim());
    const matched: MockDomNode[] = [];

    const testMatch = (node: MockDomNode): boolean => {
      for (const token of tokens) {
        if (token === "[data-wo-comment]" && node.hasAttribute("data-wo-comment")) return true;
        if (token === "ins.wo-rev-ins" && node.tagName === "INS" && (node.getAttribute("class") || "").includes("wo-rev-ins")) return true;
        if (token === "del.wo-rev-del" && node.tagName === "DEL" && (node.getAttribute("class") || "").includes("wo-rev-del")) return true;
        if (token === "[data-rev-author]" && node.hasAttribute("data-rev-author")) return true;
        if (token === "[data-comment-author]" && node.hasAttribute("data-comment-author")) return true;
        if (token === "[data-wo-hidden='1']" && node.getAttribute("data-wo-hidden") === "1") return true;
        if (token === "[style*='display: none']" && (node.getAttribute("style") || "").includes("display: none")) return true;
        if (token === "[style*='display:none']" && (node.getAttribute("style") || "").includes("display:none")) return true;
        if (token === "[data-custom-xml-id]" && node.hasAttribute("data-custom-xml-id")) return true;
        if (token === "[data-databound='1']" && node.getAttribute("data-databound") === "1") return true;
        if (token === "[data-wo-watermark]" && node.hasAttribute("data-wo-watermark")) return true;
        if (token === "[data-wo-security-watermark-layer]" && node.hasAttribute("data-wo-security-watermark-layer")) return true;
        if (token === "[data-wo-security-watermark]" && node.hasAttribute("data-wo-security-watermark")) return true;
      }
      return false;
    };

    const traverse = (parent: MockDomNode): void => {
      for (const child of parent.childNodes) {
        if (child instanceof MockDomNode) {
          if (testMatch(child)) matched.push(child);
          traverse(child);
        }
      }
    };

    traverse(this);
    return matched as unknown as T[];
  }
}

describe("WriterDocumentInspectorEngine - 文档检查器与敏感元数据清洗", () => {
  beforeEach(() => {
    vi.stubGlobal("document", {
      createElement: (tag: string) => new MockDomNode(tag)
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("inspectDocumentDom 应全面检测 6 大敏感分类", () => {
    const doc = new MockDomNode("DIV");

    const commentSpan = new MockDomNode("SPAN", "待修改");
    commentSpan.setAttribute("data-wo-comment", "1");
    commentSpan.setAttribute("data-comment-author", "张三");
    doc.appendChild(commentSpan);

    const insNode = new MockDomNode("INS", "新增条款");
    insNode.setAttribute("class", "wo-rev-ins");
    insNode.setAttribute("data-rev-author", "李四");
    doc.appendChild(insNode);

    const delNode = new MockDomNode("DEL", "废弃条款");
    delNode.setAttribute("class", "wo-rev-del");
    delNode.setAttribute("data-rev-author", "李四");
    doc.appendChild(delNode);

    const hiddenP = new MockDomNode("P", "内部底价信息");
    hiddenP.setAttribute("data-wo-hidden", "1");
    doc.appendChild(hiddenP);

    const customXmlEl = new MockDomNode("DIV");
    customXmlEl.setAttribute("data-custom-xml-id", "item1");
    doc.appendChild(customXmlEl);

    const watermarkEl = new MockDomNode("DIV");
    watermarkEl.setAttribute("data-wo-watermark", "1");
    doc.appendChild(watermarkEl);

    const zeroWidthSpan = new MockDomNode("SPAN", "正常\u200B内容\uFEFF测试");
    doc.appendChild(zeroWidthSpan);

    const meta: DocumentMetadata = {
      author: "张三",
      lastModifiedBy: "王五",
      company: "某高密科研所"
    };

    const report = inspectDocumentDom(doc as unknown as Element, meta);

    expect(report.totalIssues).toBeGreaterThan(5);
    const commRev = report.items.find((i) => i.category === "comments_and_revisions");
    expect(commRev?.hasIssues).toBe(true);
    expect(commRev?.itemCount).toBe(3);

    const personal = report.items.find((i) => i.category === "personal_info");
    expect(personal?.hasIssues).toBe(true);

    const hidden = report.items.find((i) => i.category === "hidden_text");
    expect(hidden?.hasIssues).toBe(true);
    expect(hidden?.itemCount).toBe(1);

    const invis = report.items.find((i) => i.category === "invisible_characters");
    expect(invis?.hasIssues).toBe(true);
    expect(invis?.itemCount).toBe(2);
  });

  it("sanitizeAllDocumentData 应一键清洗并移除所有敏感内容", () => {
    const doc = new MockDomNode("DIV");

    const ins = new MockDomNode("INS", "保密条款更新");
    ins.setAttribute("class", "wo-rev-ins");
    ins.setAttribute("data-rev-author", "赵六");
    doc.appendChild(ins);

    const del = new MockDomNode("DEL", "旧条款");
    del.setAttribute("class", "wo-rev-del");
    doc.appendChild(del);

    const hidden = new MockDomNode("P", "隐藏数据");
    hidden.setAttribute("style", "display: none;");
    doc.appendChild(hidden);

    const textNodeWithZero = new MockDomNode("P", "测试\u200C文本");
    doc.appendChild(textNodeWithZero);

    const meta: DocumentMetadata = {
      author: "赵六",
      company: "保密单位"
    };

    const { totalCleaned } = sanitizeAllDocumentData(doc as unknown as Element, meta);
    expect(totalCleaned).toBeGreaterThan(0);

    expect(meta.author).toBe("");
    expect(meta.company).toBe("");

    expect(doc.textContent).toContain("保密条款更新");
    expect(doc.textContent).not.toContain("旧条款");
    expect(doc.textContent).not.toContain("隐藏数据");
    expect(doc.textContent).toBe("保密条款更新测试文本");

    const reReport = inspectDocumentDom(doc as unknown as Element, meta);
    expect(reReport.totalIssues).toBe(0);
  });

  it("sanitizeCorePropertiesXml 与 sanitizeAppPropertiesXml 能够清洗 OpenXML 元数据文件", () => {
    const rawCoreXml = `<?xml version="1.0" encoding="UTF-8"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <dc:creator>内部高级工程师张三</dc:creator>
  <cp:lastModifiedBy>审查员李四</cp:lastModifiedBy>
  <cp:revision>42</cp:revision>
</cp:coreProperties>`;

    const cleanedCoreXml = sanitizeCorePropertiesXml(rawCoreXml);
    expect(cleanedCoreXml).toContain("<dc:creator></dc:creator>");
    expect(cleanedCoreXml).toContain("<cp:lastModifiedBy></cp:lastModifiedBy>");
    expect(cleanedCoreXml).toContain("<cp:revision>1</cp:revision>");
    expect(cleanedCoreXml).not.toContain("张三");
    expect(cleanedCoreXml).not.toContain("李四");

    const rawAppXml = `<?xml version="1.0" encoding="UTF-8"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">
  <Company>涉密科研单位</Company>
  <Manager>项目总监王五</Manager>
</Properties>`;

    const cleanedAppXml = sanitizeAppPropertiesXml(rawAppXml);
    expect(cleanedAppXml).toContain("<Company></Company>");
    expect(cleanedAppXml).toContain("<Manager></Manager>");
    expect(cleanedAppXml).not.toContain("涉密科研单位");
  });
});
