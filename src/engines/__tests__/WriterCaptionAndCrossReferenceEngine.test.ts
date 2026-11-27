import { describe, expect, it } from "vitest";
import {
  buildCaptionHtml,
  buildCrossReferenceHtml,
  extractCaptionsFromDom,
  formatCaptionLabel,
  refreshCrossReferencesInDom
} from "../WriterCaptionAndCrossReferenceEngine";

class MockDomElement {
  public tagName = "div";
  public style: Record<string, string> = {};
  public dataset: Record<string, string | undefined> = {};
  public textContent = "";
  public children: MockDomElement[] = [];

  constructor(tagName = "div") {
    this.tagName = tagName;
  }

  public querySelectorAll<T extends HTMLElement>(selector: string): T[] {
    const matched: MockDomElement[] = [];
    const check = (el: MockDomElement): void => {
      if (selector === "[data-wo-caption]" && el.dataset.woCaption) matched.push(el);
      if (selector === "[data-wo-cross-ref]" && el.dataset.woCrossRef) matched.push(el);
      for (const c of el.children) check(c);
    };
    check(this);
    return matched as unknown as T[];
  }

  public appendChild(child: MockDomElement): void {
    this.children.push(child);
  }
}

describe("WriterCaptionAndCrossReferenceEngine 题注与交叉引用测试", () => {
  it("formatCaptionLabel 按类别与章节生成标准化序号标签", () => {
    expect(formatCaptionLabel("figure", 1, undefined, "系统流程架构")).toBe("图 1 系统流程架构");
    expect(formatCaptionLabel("figure", 2, 3, "核心模块拓扑")).toBe("图 3-2 核心模块拓扑");
    expect(formatCaptionLabel("table", 1, 2, "性能基准测试")).toBe("表 2-1 性能基准测试");
    expect(formatCaptionLabel("equation", 3, 4)).toBe("公式 4-3");
  });

  it("extractCaptionsFromDom 自动顺序分配序号并回填 dataset", () => {
    const container = new MockDomElement();
    const cap1 = new MockDomElement("p");
    cap1.dataset.woCaption = "1";
    cap1.dataset.woCaptionCategory = "figure";
    cap1.dataset.woCaptionText = "第一张示意图";
    container.appendChild(cap1);

    const cap2 = new MockDomElement("p");
    cap2.dataset.woCaption = "1";
    cap2.dataset.woCaptionCategory = "figure";
    cap2.dataset.woChapter = "2";
    cap2.dataset.woCaptionText = "第二张示意图";
    container.appendChild(cap2);

    const captions = extractCaptionsFromDom(container as unknown as HTMLElement);
    expect(captions).toHaveLength(2);
    expect(captions[0].label).toBe("图 1 第一张示意图");
    expect(captions[1].label).toBe("图 2-2 第二张示意图");
    expect(cap1.dataset.woCaptionSeq).toBe("1");
    expect(cap2.dataset.woCaptionSeq).toBe("2");
  });

  it("refreshCrossReferencesInDom 级联更新正文中的所有引用标签", () => {
    const container = new MockDomElement();

    // 题注
    const capFig = new MockDomElement("p");
    capFig.dataset.woCaption = "1";
    capFig.dataset.woCaptionId = "fig_sys_arch";
    capFig.dataset.woCaptionCategory = "figure";
    capFig.dataset.woChapter = "1";
    capFig.dataset.woCaptionText = "总体架构图";
    container.appendChild(capFig);

    // 完整引用
    const refFull = new MockDomElement("span");
    refFull.dataset.woCrossRef = "1";
    refFull.dataset.woTargetCaptionId = "fig_sys_arch";
    refFull.dataset.woRefMode = "full";
    refFull.textContent = "旧题注文本";
    container.appendChild(refFull);

    // 仅标签与编号引用
    const refLabelOnly = new MockDomElement("span");
    refLabelOnly.dataset.woCrossRef = "1";
    refLabelOnly.dataset.woTargetCaptionId = "fig_sys_arch";
    refLabelOnly.dataset.woRefMode = "labelOnly";
    container.appendChild(refLabelOnly);

    // 刷新
    const updated = refreshCrossReferencesInDom(container as unknown as HTMLElement);
    expect(updated).toBe(2);
    expect(refFull.textContent).toBe("图 1-1 总体架构图");
    expect(refLabelOnly.textContent).toBe("图 1-1");
  });

  it("buildCaptionHtml 与 buildCrossReferenceHtml 生成合法语义 DOM 结构", () => {
    const capHtml = buildCaptionHtml("cap_1", "table", "实验参数表", 2, 3);
    expect(capHtml).toContain('data-wo-caption="1"');
    expect(capHtml).toContain('data-wo-caption-id="cap_1"');
    expect(capHtml).toContain("表 3-2 实验参数表");

    const refHtml = buildCrossReferenceHtml("cap_1", "表 3-2", "labelOnly");
    expect(refHtml).toContain('data-wo-cross-ref="1"');
    expect(refHtml).toContain('data-wo-target-caption-id="cap_1"');
    expect(refHtml).toContain("表 3-2");
  });
});
