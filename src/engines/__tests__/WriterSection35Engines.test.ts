import { describe, it, expect } from "vitest";
import { WriterTraditionalSimplifiedEngine } from "../WriterTraditionalSimplifiedEngine";
import { WriterPoliticalComplianceEngine } from "../WriterPoliticalComplianceEngine";
import { WriterArcStampLayoutEngine } from "../WriterArcStampLayoutEngine";
import { WriterFormFieldProtectionEngine } from "../WriterFormFieldProtectionEngine";

describe("Writer 第 35 节本土深度语言、合规、极坐标印章与表单保护引擎", () => {
  it("35.1 支持简繁字形与两岸政务/IT 术语双向转译", () => {
    const toTw = WriterTraditionalSimplifiedEngine.convert(
      "请使用默认软件在计算机上打印文件信息",
      { targetVariant: "zh-TW", convertRegionalTerms: true }
    );
    expect(toTw.convertedText).toContain("預設");
    expect(toTw.convertedText).toContain("軟體");
    expect(toTw.convertedText).toContain("電腦");
    expect(toTw.convertedText).toContain("列印");
    expect(toTw.convertedText).toContain("檔案");
    expect(toTw.termReplacements).toBeGreaterThanOrEqual(5);

    const backCn = WriterTraditionalSimplifiedEngine.convert(toTw.convertedText, {
      targetVariant: "zh-CN",
      convertRegionalTerms: true
    });
    expect(backCn.convertedText).toContain("默认");
    expect(backCn.convertedText).toContain("软件");
    expect(backCn.convertedText).toContain("计算机");
  });

  it("35.2 支持政务公文敏感表述与规范词库检测及自动修正", () => {
    const sample = "关于中台关系与中港合作中国院办公厅帐号管理规定";
    const report = WriterPoliticalComplianceEngine.inspectText(sample);
    expect(report.isCompliant).toBe(false);
    expect(report.criticalCount).toBe(3);
    expect(report.totalIssues).toBe(4);

    const fixed = WriterPoliticalComplianceEngine.autoFixText(sample);
    expect(fixed.fixedCount).toBe(4);
    expect(fixed.fixedText).toContain("两岸关系");
    expect(fixed.fixedText).toContain("内地与香港合作");
    expect(fixed.fixedText).toContain("国务院办公厅");
    expect(fixed.fixedText).toContain("账号");
  });

  it("35.3 支持极坐标印章弧形扇形字符排布与 SVG 矢量输出", () => {
    const res = WriterArcStampLayoutEngine.renderArcStampSvg({
      text: "中华人民共和国示范机关",
      radiusPx: 60,
      arcSpanDeg: 240
    });
    expect(res.glyphs).toHaveLength(11);
    expect(res.svgMarkup).toContain("<svg");
    expect(res.svgMarkup).toContain("<polygon");
    expect(res.svgMarkup).toContain("transform=\"rotate(");
    expect(res.glyphs[0].angleDeg).toBeLessThan(0);
    expect(res.glyphs[res.glyphs.length - 1].angleDeg).toBeGreaterThan(0);
  });

  it("35.4 支持结构化表单保护模式物理锁定与口令解保护", () => {
    const mockFieldAttrs = new Map<string, string>();
    const mockPageAttrs = new Map<string, string>();

    const mockField = {
      id: "applicantName",
      tagName: "SPAN",
      nodeType: 1,
      getAttribute: (k: string) => mockFieldAttrs.get(k) ?? null,
      setAttribute: (k: string, v: string) => mockFieldAttrs.set(k, v),
      closest: (sel: string) => (sel.includes("data-wo-form-field") ? mockField : null)
    } as unknown as HTMLElement;

    const mockBodyPara = {
      tagName: "P",
      nodeType: 1,
      closest: () => null
    } as unknown as HTMLElement;

    const mockPage = {
      children: [mockBodyPara, mockField],
      getAttribute: (k: string) => mockPageAttrs.get(k) ?? null,
      setAttribute: (k: string, v: string) => mockPageAttrs.set(k, v),
      removeAttribute: (k: string) => mockPageAttrs.delete(k),
      querySelectorAll: () => [mockField]
    } as unknown as HTMLElement;

    const state = WriterFormFieldProtectionEngine.enableFormProtection(mockPage, "sec2026");
    expect(state.isFormProtected).toBe(true);
    expect(state.editableFieldIds).toEqual(["applicantName"]);
    expect(mockPage.getAttribute("contenteditable")).toBe("false");
    expect(mockField.getAttribute("contenteditable")).toBe("true");

    expect(WriterFormFieldProtectionEngine.canEditTarget(mockPage, mockField).allowed).toBe(true);
    expect(WriterFormFieldProtectionEngine.canEditTarget(mockPage, mockBodyPara).allowed).toBe(false);

    const wrongUnlock = WriterFormFieldProtectionEngine.disableFormProtection(mockPage, "wrong");
    expect(wrongUnlock.unlocked).toBe(false);

    const okUnlock = WriterFormFieldProtectionEngine.disableFormProtection(mockPage, "sec2026");
    expect(okUnlock.unlocked).toBe(true);
    expect(mockPage.getAttribute("contenteditable")).toBe("true");
  });
});
