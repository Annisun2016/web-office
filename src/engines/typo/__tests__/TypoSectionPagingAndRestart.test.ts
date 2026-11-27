import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { exportWriterDocToDocxBytes, importDocxBytesToWriterDoc } from "../../DocxCodec";
import type { TypoFlowBlock } from "../TypoModel";
import { paginateTypoFlow } from "../TypoPaginator";
import { renderTypoPage } from "../TypoPageRenderer";
import { NORMAL_ENV, paraBlock } from "./fixtures";

class MockDomElement {
  public tagName = "div";
  public style: Record<string, string> = {};
  public dataset: Record<string, string | undefined> = {};
  public textContent = "";
  public className = "";
  public children: MockDomElement[] = [];

  public appendChild(child: MockDomElement): MockDomElement {
    this.children.push(child);
    return child;
  }

  public querySelectorAll(): MockDomElement[] {
    return [];
  }
}

describe("TypoSectionPagingAndRestart 多节独立纸张横纵混排与节页码重置测试", () => {
  beforeEach(() => {
    vi.stubGlobal("document", {
      createElement: () => new MockDomElement(),
      querySelector: () => null,
      querySelectorAll: () => []
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("分节符设置横向与指定尺寸且页码从 1 重新开始", () => {
    const blocks: TypoFlowBlock[] = [
      paraBlock("第一节第一页正文，纵向封面。"),
      {
        kind: "pageBreak",
        sectionOrientation: "landscape",
        sectionWidthTw: 16838,
        sectionHeightTw: 11906,
        pageNumberStart: 1
      },
      paraBlock("第二节正文，横向纸张，页码重新编号从第 1 页开始。")
    ];

    const pages = paginateTypoFlow(blocks, NORMAL_ENV);
    expect(pages).toHaveLength(2);

    // 第 1 页：常规纵向，页码 1
    expect(pages[0].orientationOverride).toBeUndefined();
    expect(pages[0].pageNumberDisplay).toBe(1);

    // 第 2 页：横向，尺寸 16838x11906，页码重置为 1
    expect(pages[1].orientationOverride).toBe("landscape");
    expect(pages[1].sectionWidthTw).toBe(16838);
    expect(pages[1].sectionHeightTw).toBe(11906);
    expect(pages[1].pageNumberDisplay).toBe(1);

    // DOM 渲染验证
    const renderedPage2 = renderTypoPage(pages[1], 2, NORMAL_ENV, {
      headerText: "",
      footerTemplate: "第 {PAGE} 页",
      headerBottomRule: false,
      watermarkText: "",
      showCropMarks: false
    });
    expect(renderedPage2.dataset.pageNumber).toBe("1");
    expect(renderedPage2.dataset.orientation).toBe("landscape");
  });

  it("DOCX 编解码器无损往返分节符页码起始值与独立纸张尺寸", async () => {
    const html = `<p>第一节</p><div contenteditable="false" data-wo-section-break="nextPage" data-wo-section-orient="landscape" data-wo-section-width-tw="16838" data-wo-section-height-tw="11906" data-wo-page-number-start="1">— Section Break —</div><p>第二节横向表格</p>`;
    const docxBytes = exportWriterDocToDocxBytes(html);
    const imported = await importDocxBytesToWriterDoc(docxBytes);

    expect(imported.html).toContain('data-wo-section-break="nextPage"');
    expect(imported.html).toContain('data-wo-section-orient="landscape"');
    expect(imported.html).toContain('data-wo-section-width-tw="16838"');
    expect(imported.html).toContain('data-wo-section-height-tw="11906"');
    expect(imported.html).toContain('data-wo-page-number-start="1"');
  });
});
