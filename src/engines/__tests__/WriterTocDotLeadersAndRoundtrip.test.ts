import { describe, expect, it } from "vitest";
import { exportWriterDocToDocxBytes, importDocxBytesToWriterDoc } from "../DocxCodec";
import { buildFormattedTocBlockHtml } from "../WriterTocDialog";

class MockElement {
  public tagName = "div";
  public id = "";
  public textContent = "";
  public dataset: Record<string, string | undefined> = {};
  public children: MockElement[] = [];
  public parentNode: MockElement | null = null;

  constructor(tagName = "div") {
    this.tagName = tagName;
  }

  public appendChild(child: MockElement): MockElement {
    this.children.push(child);
    child.parentNode = this;
    return child;
  }

  public hasAttribute(name: string): boolean {
    return this.dataset[name] !== undefined;
  }

  public getAttribute(name: string): string | null {
    return this.dataset[name] ?? null;
  }

  public matches(selector: string): boolean {
    const tag = this.tagName.toLowerCase();
    if (selector.includes(tag)) return true;
    if (selector.includes("data-wo-outline-level") && this.dataset.woOutlineLevel) return true;
    return false;
  }

  public contains(target: unknown): boolean {
    if (target === this) return true;
    return this.children.some((c) => c.contains(target));
  }

  public querySelectorAll<T extends HTMLElement>(selector: string): T[] {
    const list: MockElement[] = [];
    const check = (el: MockElement): void => {
      const tag = el.tagName.toLowerCase();
      if ((selector.includes("h1") && /^h[1-6]$/.test(tag)) || el.dataset.woOutlineLevel) {
        list.push(el);
      }
      for (const c of el.children) check(c);
    };
    check(this);
    return list as unknown as T[];
  }
}

describe("WriterTocDotLeadersAndRoundtrip 复合目录点状前导符与 DOCX 往返测试", () => {
  it("buildFormattedTocBlockHtml 生成包含点状前导符与右对齐页码的目录行", () => {
    const root = new MockElement();
    const h1 = new MockElement("h1");
    h1.id = "sec_intro";
    h1.textContent = "第一章 系统架构概述";
    root.appendChild(h1);

    const h2 = new MockElement("h2");
    h2.id = "sec_detail";
    h2.textContent = "1.1 核心服务总线";
    root.appendChild(h2);

    const result = buildFormattedTocBlockHtml(root as unknown as HTMLElement, {
      presetId: "classic",
      showPageNumbers: true,
      rightAlignPageNumbers: true,
      tabLeader: ".",
      maxLevel: 3,
      shouldPageBreakAfter: false,
      tagLevelOverrides: { h1: 1, h2: 2, h3: 3 }
    });

    expect(result.count).toBe(2);
    expect(result.html).toContain('data-wo-toc="1"');
    expect(result.html).toContain('data-toc-target="sec_intro"');
    expect(result.html).toContain('data-toc-target="sec_detail"');
    expect(result.html).toContain("第一章 系统架构概述");
    expect(result.html).toContain("1.1 核心服务总线");
    expect(result.html).toContain('data-toc-page="1"');
    expect(result.html).toContain("flex:1;overflow:hidden;white-space:nowrap");
  });

  it("DOCX 编解码器支持目录结构与点状前导符无损往返", async () => {
    const sampleTocHtml = `
      <div data-wo-toc="1" data-toc-max-level="3" contenteditable="false">
        <div data-toc-target="ch1" data-toc-level="1">
          <a href="#ch1">第1章 背景与意义</a>
          <span>................</span>
          <span data-toc-page="1">1</span>
        </div>
        <div data-toc-target="ch2" data-toc-level="2">
          <a href="#ch2">2.1 整体架构设计</a>
          <span>................</span>
          <span data-toc-page="1">5</span>
        </div>
      </div>
      <h1 id="ch1">第1章 背景与意义</h1>
      <p>正文内容...</p>
      <h2 id="ch2">2.1 整体架构设计</h2>
      <p>架构图表说明...</p>
    `;

    // 导出到 DOCX
    const docxBytes = exportWriterDocToDocxBytes(sampleTocHtml);
    expect(docxBytes.byteLength).toBeGreaterThan(100);

    // 重新导入
    const imported = await importDocxBytesToWriterDoc(docxBytes);
    expect(imported.html).toContain('data-wo-toc="1"');
    expect(imported.html).toContain('data-toc-target="ch1"');
    expect(imported.html).toContain('data-toc-target="ch2"');
    expect(imported.html).toContain("第1章 背景与意义");
    expect(imported.html).toContain("2.1 整体架构设计");
    expect(imported.html).toContain('data-toc-page="1">1<');
    expect(imported.html).toContain('data-toc-page="1">5<');
  });
});
