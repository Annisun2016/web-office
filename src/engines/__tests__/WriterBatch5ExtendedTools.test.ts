import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyExtendedHeaderFooterCommand } from "../WriterHeaderFooterExtras";
import { getHeaderFooterSnapshot, updateHeaderFooterOptions } from "../WriterPaginationAndRuler";
import { applyEquationToolCommand } from "../WriterEquationExtras";
import {
  applyMailMergeCommand,
  expandTemplateWithMailRecords,
  parseCsvToMailRecords
} from "../WriterMailMergeEngine";
import { defaultSmartArtData, readSmartArtData, writeSmartArtData } from "../WriterSmartArt";
import { applyExtendedSmartArtCommand } from "../WriterSmartArtExtras";

class MockDomNode {
  public tagName = "div";
  public style: Record<string, string> = {};
  public dataset: Record<string, string | undefined> = {};
  public textContent = "";
  public innerHTML = "";
  public children: MockDomNode[] = [];
  public parentNode: MockDomNode | null = null;
  public parentElement: MockDomNode | null = null;
  public contentEditable = "true";
  private attrs: Record<string, string> = {};

  public setAttribute(name: string, value: string): void {
    this.attrs[name] = value;
  }

  public getAttribute(name: string): string | null {
    return this.attrs[name] ?? null;
  }

  public remove(): void {
    if (this.parentElement) {
      this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
      this.parentElement = null;
    }
  }

  public querySelector<T extends HTMLElement>(_selector: string): T | null {
    return null;
  }

  public querySelectorAll(_selector: string): MockDomNode[] {
    return [];
  }

  public appendChild(child: MockDomNode): MockDomNode {
    this.children.push(child);
    child.parentNode = this;
    child.parentElement = this;
    return child;
  }

  public replaceWith(newNode: MockDomNode | string): void {
    if (typeof newNode === "string") {
      this.textContent = newNode;
    } else {
      this.textContent = newNode.textContent;
    }
  }

  public contains(target: unknown): boolean {
    if (target === this) return true;
    return this.children.some((child) => child.contains(target));
  }
}

describe("WriterBatch5ExtendedTools 扩展与专用选项卡深度测试", () => {
  beforeEach(() => {
    vi.stubGlobal("document", {
      createElement: () => new MockDomNode(),
      querySelector: () => null,
      querySelectorAll: () => [],
      getElementById: () => null,
      body: new MockDomNode()
    });
    vi.stubGlobal("window", {
      getSelection: () => ({
        rangeCount: 0,
        getRangeAt: () => null,
        removeAllRanges: () => {},
        addRange: () => {}
      }),
      setTimeout: (fn: () => void) => { fn(); return 1; },
      clearTimeout: () => {}
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("CT_HeaderFooterTools: 首页不同、奇偶页不同、同前节与页眉横线开关", () => {
    const pageEl = new MockDomNode() as unknown as HTMLElement;
    updateHeaderFooterOptions({
      isFirstPageDifferent: false,
      isOddEvenDifferent: false,
      hasHeaderBottomRule: true
    });

    // 启用首页不同
    expect(applyExtendedHeaderFooterCommand(pageEl, "firstpageisdifferent", null, 1000, () => {}, () => {})).toBe(true);
    expect(getHeaderFooterSnapshot().isFirstPageDifferent).toBe(true);

    // 启用奇偶页不同
    expect(applyExtendedHeaderFooterCommand(pageEl, "pagediffoddeven", null, 1000, () => {}, () => {})).toBe(true);
    expect(getHeaderFooterSnapshot().isOddEvenDifferent).toBe(true);

    // 同前节开关
    expect(applyExtendedHeaderFooterCommand(pageEl, "linktopreviousheader", null, 1000, () => {}, () => {})).toBe(true);
    expect(pageEl.dataset.woHfLinkPrev).toBe("0");

    // 切换页眉横线与删除页眉横线
    expect(applyExtendedHeaderFooterCommand(pageEl, "headerbottomborder", null, 1000, () => {}, () => {})).toBe(true);
    expect(getHeaderFooterSnapshot().hasHeaderBottomRule).toBe(false);

    expect(applyExtendedHeaderFooterCommand(pageEl, "deleteheaderbottomborder", null, 1000, () => {}, () => {})).toBe(true);
    expect(getHeaderFooterSnapshot().hasHeaderBottomRule).toBe(false);

    // 页码自动图文集
    expect(applyExtendedHeaderFooterCommand(pageEl, "pagenumberonheaderandfooter", null, 1000, () => {}, () => {})).toBe(true);
    expect(getHeaderFooterSnapshot().headerText).toContain("{PAGE}");

    // 删除页眉
    expect(applyExtendedHeaderFooterCommand(pageEl, "deleteheadermenu", null, 1000, () => {}, () => {})).toBe(true);
    expect(getHeaderFooterSnapshot().headerText).toBe("");
  });

  it("CT_SmartArtTools: 样式变动、字体、背景填充与边框扩展命令", () => {
    const smartArtEl = new MockDomNode() as unknown as HTMLElement;
    const initialData = defaultSmartArtData();
    writeSmartArtData(smartArtEl, initialData);

    // 下划线
    expect(applyExtendedSmartArtCommand(smartArtEl, "smartartunderline")).toBe(true);
    const afterUnderline = readSmartArtData(smartArtEl);
    expect(afterUnderline?.style.underline).toBe(true);

    // 改变填充色
    expect(applyExtendedSmartArtCommand(smartArtEl, "graphicfillcolor", "#10b981")).toBe(true);
    const afterFill = readSmartArtData(smartArtEl);
    expect(afterFill?.style.fill).toBe("#10b981");

    // 改变字号增大
    expect(applyExtendedSmartArtCommand(smartArtEl, "growfontrainbow")).toBe(true);
    const afterFont = readSmartArtData(smartArtEl);
    expect(afterFont?.style.fontSize).toBe(14);
  });

  it("CT_EquationTools: OMML/LaTeX 互转与公式模板符号库注入", () => {
    const pageEl = new MockDomNode() as unknown as HTMLElement;

    // OMML 互转（无选中元素时安全返回 false）
    expect(applyEquationToolCommand(pageEl, "rb_extmathor_omml2latex")).toBe(false);

    // 插入二维分式模板
    expect(applyEquationToolCommand(pageEl, "equationfractiongallery")).toBe(true);

    // 插入根式模板
    expect(applyEquationToolCommand(pageEl, "equationradicalgallery")).toBe(true);

    // 插入矩阵模板
    expect(applyEquationToolCommand(pageEl, "equationmatrixgallery")).toBe(true);

    // 插入希腊字母符号
    expect(applyEquationToolCommand(pageEl, "equationgreekletterssymbol")).toBe(true);
  });

  it("CT_Mailings: 邮件合并上下文打开、记录导航与模板展开生成", () => {
    const pageEl = new MockDomNode() as unknown as HTMLElement;
    const activeTabs: string[] = [];
    const setContextualTabs = (tabs: string[]) => {
      activeTabs.length = 0;
      activeTabs.push(...tabs);
    };

    // 打开邮件合并模式
    expect(applyMailMergeCommand(pageEl, "showmailingscontext", () => {}, setContextualTabs)).toBe(true);
    expect(pageEl.dataset.woMailingsActive).toBe("1");
    expect(activeTabs).toEqual(["CT_Mailings"]);

    // 记录跳转与下一条
    expect(applyMailMergeCommand(pageEl, "lastrecord", () => {}, setContextualTabs)).toBe(true);
    expect(applyMailMergeCommand(pageEl, "firstrecord", () => {}, setContextualTabs)).toBe(true);
    expect(applyMailMergeCommand(pageEl, "nextrecord", () => {}, setContextualTabs)).toBe(true);

    // 插入 Next Record 标记
    let insertedHtml = "";
    expect(applyMailMergeCommand(pageEl, "insertnextfieldinmailingtab", (html) => { insertedHtml = html; }, setContextualTabs)).toBe(true);
    expect(insertedHtml).toContain("data-wo-merge-next");

    // 批量数据模板展开
    const csvData = `Customer,City\nAlice,Shanghai\nBob,Beijing`;
    const parsed = parseCsvToMailRecords(csvData);
    expect(parsed.records).toHaveLength(2);

    const merged = expandTemplateWithMailRecords("<p>Hello «Customer» in «City»</p>", parsed.records, {});
    expect(merged).toContain("Hello Alice in Shanghai");
    expect(merged).toContain("Hello Bob in Beijing");
    expect(merged).toContain("data-wo-page-break");

    // 退出邮件合并模式
    expect(applyMailMergeCommand(pageEl, "closemailingtab", () => {}, setContextualTabs)).toBe(true);
    expect(pageEl.dataset.woMailingsActive).toBe("0");
    expect(activeTabs).toEqual([]);
  });
});
