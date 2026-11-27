import { describe, expect, it } from "vitest";
import {
  calculateKerningAdjustmentTw,
  calculateTextKerningSavingsTw,
  getKerningPairTightness
} from "../typo/TypoKerningTable";
import { buildTypoAtoms } from "../typo/TypoAtomizer";
import { parseXmlDocument } from "../docx/DocxXmlDom";
import { convertXmlRunToHtml } from "../docx/DocxInlineImporter";
import { buildRunPrXml, deriveElementRunStyle, createBaseRunStyle } from "../docx/DocxInlineExporter";
import type { DocxImportContext } from "../docx/DocxTypes";
import { FIXED_MEASURER, NORMAL_ENV, para } from "../typo/__tests__/fixtures";
import type { TypoAtom } from "../typo/TypoModel";

describe("7.1 西文字偶间距微调 (Kerning / <w:kern>)", () => {
  it("正确查询西文字偶对紧缩系数与 twips 调整量", () => {
    const avRatio = getKerningPairTightness("A", "V");
    expect(avRatio).toBeLessThan(0);
    expect(getKerningPairTightness("O", "O")).toBe(0);

    // 字号 32pt = 640twips。门限 32 (16pt)。实际字号 32 (16pt) 时触发微调
    const adj32Pt = calculateKerningAdjustmentTw("A", "V", 640, 32, 64);
    expect(adj32Pt).toBe(Math.round(avRatio * 640));

    // 实际字号低于门限 (实际 24 halfPt = 12pt < 门限 32) 时不紧缩
    const adjSmall = calculateKerningAdjustmentTw("A", "V", 240, 32, 24);
    expect(adjSmall).toBe(0);
  });

  it("计算整段西文文本的字偶紧缩节省宽度", () => {
    const text = "AVATAR";
    const savings = calculateTextKerningSavingsTw(text, 720, 32, 72);
    expect(savings).toBeGreaterThan(0);

    // 低于门限时不节省
    const noSavings = calculateTextKerningSavingsTw(text, 200, 32, 20);
    expect(noSavings).toBe(0);
  });

  it("排版引擎在启用字偶微调时有效收敛字符总 advance 宽度", () => {
    const paraNoKern = para([
      {
        text: "AV",
        props: {
          eastAsiaFont: "SimSun",
          asciiFont: "Calibri",
          fontSizeHalfPt: 48,
          bold: false,
          italic: false,
          color: "#000000"
        }
      }
    ]);

    const atomsNoKern = buildTypoAtoms(paraNoKern, FIXED_MEASURER, {
      kinsoku: NORMAL_ENV.kinsokuRules,
      compressPunctuation: false
    });
    const advanceNoKern = atomsNoKern.reduce((sum: number, a: TypoAtom) => sum + a.advanceTw, 0);

    const paraWithKern = para([
      {
        text: "AV",
        props: {
          eastAsiaFont: "SimSun",
          asciiFont: "Calibri",
          fontSizeHalfPt: 48,
          bold: false,
          italic: false,
          color: "#000000",
          kerningMinHalfPt: 32
        }
      }
    ]);

    const atomsWithKern = buildTypoAtoms(paraWithKern, FIXED_MEASURER, {
      kinsoku: NORMAL_ENV.kinsokuRules,
      compressPunctuation: false
    });
    const advanceWithKern = atomsWithKern.reduce((sum: number, a: TypoAtom) => sum + a.advanceTw, 0);

    expect(advanceWithKern).toBeLessThan(advanceNoKern);
    expect(advanceNoKern - advanceWithKern).toBeGreaterThan(0);
  });

  it("DocxInlineImporter 从 <w:rPr><w:kern w:val='36'/> 提取 HTML 属性与样式", () => {
    const xml = `<w:r xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:rPr>
        <w:rFonts w:ascii="Calibri"/>
        <w:sz w:val="48"/>
        <w:kern w:val="36"/>
      </w:rPr>
      <w:t>AV</w:t>
    </w:r>`;
    const doc = parseXmlDocument(xml);
    const mockCtx: DocxImportContext = {
      relsById: new Map(),
      mediaDataUrlsByPart: new Map(),
      embeddingsByPart: new Map(),
      embeddingDataUrlsByPart: new Map(),
      customXmlParts: [],
      customXmlPartsByItemId: new Map(),
      signatures: [],
      signatureFiles: [],
      stylesById: new Map(),
      numberingById: new Map(),
      commentsById: new Map(),
      endnotesById: new Map(),
      footnotesById: new Map(),
      referencedEndnotes: [],
      referencedFootnotes: []
    };

    const res = convertXmlRunToHtml(doc, mockCtx, 21);
    expect(res.html).toContain('data-wo-kern-half-pt="36"');
    expect(res.html).toContain("font-kerning:normal");
  });

  it("DocxInlineExporter 从 HTML 属性与样式无损导出 <w:kern>", () => {
    const spanXml = `<span data-wo-kern-half-pt="36" style="font-size:24pt;font-kerning:normal">AV</span>`;
    const doc = parseXmlDocument(spanXml);
    const baseStyle = createBaseRunStyle();
    const style = deriveElementRunStyle(doc, baseStyle);
    expect(style.kerningHalfPt).toBe(36);

    const rPrXml = buildRunPrXml(style);
    expect(rPrXml).toContain('<w:kern w:val="36"/>');
  });
});
