import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  formatNoteSequenceMarker,
  noteFormatToOpenXml,
  openXmlToNoteFormat,
  numberingRuleToOpenXml,
  openXmlToNumberingRule,
  renumberAllNotesInDocument
} from "../WriterFootnotesEngine";
import {
  buildNotePrXml,
  parseNotePrEl,
  buildSettingsXml,
  parseSettingsXml,
  buildSectPrXml,
  parseSectPrSetup,
  createDefaultDocxSection
} from "../docx/DocxAuxPartsCodec";
import { parseXmlDocument } from "../docx/DocxXmlDom";
import { paginateTypoFlow } from "../typo/TypoPaginator";
import type { TypoFlowBlock, TypoFootnoteEntry } from "../typo/TypoModel";
import { NORMAL_ENV, para, run } from "../typo/__tests__/fixtures";

class MockDomNode {
  public tagName: string;
  public className = "";
  public id = "";
  public textContent = "";
  public innerHTML = "";
  public dataset: Record<string, string | undefined> = {};
  public children: MockDomNode[] = [];
  public parentElement: MockDomNode | null = null;

  public constructor(tag = "div") {
    this.tagName = tag.toUpperCase();
  }

  public appendChild(child: MockDomNode): MockDomNode {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  public remove(): void {
    if (this.parentElement) {
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
    }
  }

  public querySelectorAll<T extends MockDomNode>(selector: string): T[] {
    const tokens = selector.split(",").map((s) => s.trim());
    const matched: T[] = [];
    const check = (node: MockDomNode): void => {
      const isMatch = tokens.some((tok) => {
        if (tok === ".wo-page-item") return node.className.includes("wo-page-item");
        if (tok === "[data-wo-page]") return Boolean(node.dataset.woPage);
        if (tok === ".wo-page-container") return node.className.includes("wo-page-container");
        if (tok === "sup[data-wo-footnote-ref]") return node.tagName === "SUP" && Boolean(node.dataset.woFootnoteRef);
        if (tok === ".wo-footnote-item") return node.className.includes("wo-footnote-item");
        return false;
      });
      if (isMatch) matched.push(node as unknown as T);
      for (const child of node.children) check(child);
    };
    for (const child of this.children) check(child);
    return matched;
  }

  public querySelector<T extends MockDomNode>(selector: string): T | null {
    const all = this.querySelectorAll<T>(selector);
    return all.length > 0 ? all[0] : null;
  }
}

describe("Writer Footnote & Endnote Numbering Modes", () => {
  beforeEach(() => {
    vi.stubGlobal("document", {
      createElement: (tag: string) => new MockDomNode(tag),
      getElementById: () => null
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });
  it("formats markers across all supported numbering schemes", () => {
    // 1. 阿拉伯数字
    expect(formatNoteSequenceMarker(1, "arabic")).toBe("[1]");
    expect(formatNoteSequenceMarker(5, "arabic")).toBe("[5]");

    // 2. 带圈数字
    expect(formatNoteSequenceMarker(1, "circled")).toBe("①");
    expect(formatNoteSequenceMarker(2, "circled")).toBe("②");
    expect(formatNoteSequenceMarker(20, "circled")).toBe("⑳");

    // 3. 罗马数字（小写与大写）
    expect(formatNoteSequenceMarker(4, "romanLower")).toBe("iv");
    expect(formatNoteSequenceMarker(9, "romanLower")).toBe("ix");
    expect(formatNoteSequenceMarker(4, "romanUpper")).toBe("IV");
    expect(formatNoteSequenceMarker(9, "romanUpper")).toBe("IX");

    // 4. 英文字母（小写与大写）
    expect(formatNoteSequenceMarker(1, "alphaLower")).toBe("a");
    expect(formatNoteSequenceMarker(26, "alphaLower")).toBe("z");
    expect(formatNoteSequenceMarker(1, "alphaUpper")).toBe("A");
    expect(formatNoteSequenceMarker(26, "alphaUpper")).toBe("Z");

    // 5. 符号与自定义标记
    expect(formatNoteSequenceMarker(1, "symbol")).toBe("*");
    expect(formatNoteSequenceMarker(2, "symbol")).toBe("†");
    expect(formatNoteSequenceMarker(1, "arabic", "★")).toBe("★");
  });

  it("converts between internal numbering formats and OpenXML attributes", () => {
    expect(noteFormatToOpenXml("arabic")).toBe("decimal");
    expect(noteFormatToOpenXml("circled")).toBe("decimalEnclosedCircle");
    expect(noteFormatToOpenXml("romanLower")).toBe("lowerRoman");
    expect(noteFormatToOpenXml("romanUpper")).toBe("upperRoman");
    expect(noteFormatToOpenXml("alphaLower")).toBe("lowerLetter");
    expect(noteFormatToOpenXml("alphaUpper")).toBe("upperLetter");
    expect(noteFormatToOpenXml("symbol")).toBe("symbol");

    expect(openXmlToNoteFormat("decimal")).toBe("arabic");
    expect(openXmlToNoteFormat("decimalEnclosedCircle")).toBe("circled");
    expect(openXmlToNoteFormat("upperRoman")).toBe("romanUpper");

    expect(numberingRuleToOpenXml("continuous")).toBe("continuous");
    expect(numberingRuleToOpenXml("eachSection")).toBe("eachSect");
    expect(numberingRuleToOpenXml("eachPage")).toBe("eachPage");

    expect(openXmlToNumberingRule("eachPage")).toBe("eachPage");
    expect(openXmlToNumberingRule("eachSect")).toBe("eachSection");

    const rawFnPr = buildNotePrXml("w:footnotePr", { pos: "beneathText", numFmt: "lowerLetter", numStart: 2, numRestart: "eachSect" });
    expect(rawFnPr).toBe('<w:footnotePr><w:pos w:val="beneathText"/><w:numFmt w:val="lowerLetter"/><w:numStart w:val="2"/><w:numRestart w:val="eachSect"/></w:footnotePr>');
    const parsedPr = parseNotePrEl(parseXmlDocument(rawFnPr));
    expect(parsedPr?.pos).toBe("beneathText");
    expect(parsedPr?.numFmt).toBe("lowerLetter");
    expect(parsedPr?.numStart).toBe(2);
    expect(parsedPr?.numRestart).toBe("eachSect");
  });

  it("encodes and decodes footnotePr and endnotePr roundtrip in settings.xml", () => {
    const xml = buildSettingsXml(false, undefined, {
      footnotePr: {
        pos: "pageBottom",
        numFmt: "decimalEnclosedCircle",
        numStart: 1,
        numRestart: "eachPage"
      },
      endnotePr: {
        pos: "docEnd",
        numFmt: "lowerRoman",
        numStart: 1,
        numRestart: "continuous"
      }
    });

    const parsed = parseSettingsXml(xml);
    expect(parsed.notesSettings).toBeDefined();
    expect(parsed.notesSettings?.footnotePr?.pos).toBe("pageBottom");
    expect(parsed.notesSettings?.footnotePr?.numFmt).toBe("decimalEnclosedCircle");
    expect(parsed.notesSettings?.footnotePr?.numRestart).toBe("eachPage");
    expect(parsed.notesSettings?.footnotePr?.numStart).toBe(1);

    expect(parsed.notesSettings?.endnotePr?.pos).toBe("docEnd");
    expect(parsed.notesSettings?.endnotePr?.numFmt).toBe("lowerRoman");
    expect(parsed.notesSettings?.endnotePr?.numRestart).toBe("continuous");
  });

  it("encodes and decodes section-level footnotePr and endnotePr in sectPr", () => {
    const sec = createDefaultDocxSection();
    sec.notesSettings = {
      footnotePr: {
        numFmt: "upperRoman",
        numRestart: "eachSect",
        numStart: 1
      }
    };

    const sectPrXml = buildSectPrXml(sec, {}, false);
    expect(sectPrXml).toContain("<w:footnotePr>");
    expect(sectPrXml).toContain('<w:numFmt w:val="upperRoman"/>');
    expect(sectPrXml).toContain('<w:numRestart w:val="eachSect"/>');

    const root = parseXmlDocument(sectPrXml);
    const setup = parseSectPrSetup(root, new Map(), new Map(), false);
    expect(setup.section.notesSettings?.footnotePr?.numFmt).toBe("upperRoman");
    expect(setup.section.notesSettings?.footnotePr?.numRestart).toBe("eachSect");
  });

  it("renumbers footnotes per page when numberingRule is eachPage in DOM", () => {
    const container = new MockDomNode("div");

    // 页面 1，内含两个脚注
    const page1 = new MockDomNode("div");
    page1.className = "wo-page-item";
    const sup1 = new MockDomNode("sup");
    sup1.dataset.woFootnoteRef = "1";
    sup1.dataset.woFootnoteText = "注释1";
    const sup2 = new MockDomNode("sup");
    sup2.dataset.woFootnoteRef = "2";
    sup2.dataset.woFootnoteText = "注释2";
    page1.appendChild(sup1);
    page1.appendChild(sup2);

    // 页面 2，内含一个脚注
    const page2 = new MockDomNode("div");
    page2.className = "wo-page-item";
    const sup3 = new MockDomNode("sup");
    sup3.dataset.woFootnoteRef = "3";
    sup3.dataset.woFootnoteText = "注释3";
    page2.appendChild(sup3);

    container.appendChild(page1);
    container.appendChild(page2);

    renumberAllNotesInDocument(container as unknown as HTMLElement, {
      footnoteFormat: "circled",
      numberingRule: "eachPage",
      startAt: 1
    });

    expect(sup1.textContent).toBe("①");
    expect(sup2.textContent).toBe("②");
    // 每页重新编号模式下，第 2 页的第 1 个脚注重置从 ① 开始
    expect(sup3.textContent).toBe("①");
  });

  it("resets footnote markers per page in TypoPaginator when numberingRule is eachPage", () => {
    // 假设版心高度 1000 twips，强制分到两页
    const envWithNotes = {
      ...NORMAL_ENV,
      section: {
        ...NORMAL_ENV.section,
        pageHeightTw: NORMAL_ENV.section.marginTopTw + 1000 + 1440,
        marginBottomTw: 1440,
        notesConfig: {
          footnoteFormat: "circled" as const,
          numberingRule: "eachPage" as const,
          startAt: 1
        }
      }
    };

    const fn1: TypoFootnoteEntry = { id: "fn-p1-1", marker: "1", text: "第一页注释1" };
    const fn2: TypoFootnoteEntry = { id: "fn-p1-2", marker: "2", text: "第一页注释2" };
    const fn3: TypoFootnoteEntry = { id: "fn-p2-1", marker: "3", text: "第二页注释1" };

    const page1Block: TypoFlowBlock = {
      kind: "paragraph",
      paragraph: para([
        run("第一页文本1", { footnoteEntry: fn1 }),
        run("第一页文本2", { footnoteEntry: fn2 })
      ])
    };

    const pageBreakBlock: TypoFlowBlock = {
      kind: "pageBreak"
    };

    const page2Block: TypoFlowBlock = {
      kind: "paragraph",
      paragraph: para([
        run("第二页文本", { footnoteEntry: fn3 })
      ])
    };

    const pages = paginateTypoFlow([page1Block, pageBreakBlock, page2Block], envWithNotes);
    expect(pages.length).toBe(2);

    // 第 1 页的两个脚注
    expect(pages[0].footnotes?.length).toBe(2);
    expect(pages[0].footnotes?.[0].marker).toBe("①");
    expect(pages[0].footnotes?.[1].marker).toBe("②");

    // 第 2 页的脚注应从 ① 重新编号
    expect(pages[1].footnotes?.length).toBe(1);
    expect(pages[1].footnotes?.[0].marker).toBe("①");
  });
});
