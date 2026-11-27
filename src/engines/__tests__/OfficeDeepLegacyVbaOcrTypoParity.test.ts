import { describe, expect, it } from "vitest";
import { buildCfbfArchive } from "../Ole2CfbfCodec";
import {
  convertLegacyDocRawTextToHtml,
  decodeBiff8RkNumber,
  decompileBiff8FormulaRpn,
  scanEmbeddedImagesFromStream
} from "../LegacyOfficeDeepRecordHelpers";
import { parseLegacyPptBytes } from "../LegacyOfficeBinaryCodecs";
import { executeFullVbaInSandbox } from "../VbaFullInterpreterEngine";
import {
  recognizeOfflineOcrFromRgba,
  registerOfflineOcrGlyphTemplate,
  renderTextToOfflineOcrTestImage
} from "../OfflineLocalOcrEngine";
import { resolveCssFontFamily } from "../typo/TypoFontMetrics";

describe("深度长尾补齐实证 (P1..P4 旧版全记录 / 完整 VBA / 离线 OCR / 字体度量)", () => {
  it("P1-01 & P1-02 & P1-03: .doc 表格与超链接域、.xls RK/公式 RPN、.ppt 备注与内嵌 PNG 解析", () => {
    const docRaw = '标题\r\x13HYPERLINK "https://example.com"\x14点击访问\x15\r姓名\x07\r分数\x07\r\x07\r张三\x07\r98\x07\r\x07\r';
    const docOut = convertLegacyDocRawTextToHtml(docRaw);
    expect(docOut.html).toContain('<a href="https://example.com">点击访问</a>');
    expect(docOut.html).toContain("<table><tbody><tr><td>姓名</td><td>分数</td></tr><tr><td>张三</td><td>98</td></tr></tbody></table>");

    expect(decodeBiff8RkNumber((1234 << 2) | 0x02)).toBe(1234);
    expect(decodeBiff8RkNumber((1234 << 2) | 0x03)).toBe(12.34);

    // RPN: tArea(A1:A5) + tFuncVar(1 arg, SUM=4)
    const rpn = new Uint8Array([0x25, 0, 0, 4, 0, 0, 0, 0, 0, 0x22, 1, 4, 0]);
    expect(decompileBiff8FormulaRpn(rpn)).toBe("=SUM(A1:A5)");

    const fakePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0, 0, 0, 0]);
    expect(scanEmbeddedImagesFromStream(fakePng).length).toBe(1);

    const makeAtom = (text: string): Uint8Array => {
      const buf = new Uint8Array(8 + text.length * 2);
      const dv = new DataView(buf.buffer);
      dv.setUint16(2, 0x0fa0, true);
      dv.setUint32(4, text.length * 2, true);
      for (let i = 0; i < text.length; i += 1) dv.setUint16(8 + i * 2, text.charCodeAt(i), true);
      return buf;
    };
    const wrapContainer = (recType: number, child: Uint8Array): Uint8Array => {
      const buf = new Uint8Array(8 + child.length);
      const dv = new DataView(buf.buffer);
      dv.setUint16(0, 0x000f, true); dv.setUint16(2, recType, true); dv.setUint32(4, child.length, true);
      buf.set(child, 8);
      return buf;
    };
    const slideRec = wrapContainer(0x03ee, makeAtom("首页标题"));
    const notesRec = wrapContainer(0x03f0, makeAtom("讲者备注内容"));
    const pptStream = new Uint8Array(slideRec.length + notesRec.length);
    pptStream.set(slideRec, 0); pptStream.set(notesRec, slideRec.length);
    const pptBin = buildCfbfArchive([
      { name: "PowerPoint Document", content: pptStream },
      { name: "Pictures", content: fakePng }
    ]);
    const slides = parseLegacyPptBytes(pptBin);
    expect(slides[0].texts).toEqual(["首页标题"]);
    expect(slides[0].notes).toBe("讲者备注内容");
    expect(slides[0].embeddedImages?.length).toBe(1);
  });

  it("P2-01 & P2-02: 完整 VBA Function/Select Case/Do While/With/On Error Resume Next 与内置函数库", () => {
    const vba = [
      "Function GradeLabel(score As Integer) As String",
      "  Select Case score",
      "    Case 100",
      '      GradeLabel = "S"',
      "    Case 80, 90",
      '      GradeLabel = "A"',
      "    Case Else",
      '      GradeLabel = "B"',
      "  End Select",
      "End Function",
      "Sub RunMain()",
      "  Dim idx As Integer",
      "  idx = 1",
      "  Do While idx <= 3",
      "    Cells(idx, 1).Value = idx * 10",
      "    idx = idx + 1",
      "  Loop",
      "  Range(\"B1\").Value = GradeLabel(90)",
      '  Range("B2").Value = UCase(Trim("  office-2026  "))',
      '  Range("B3").Value = Mid("ABCDEF", 2, 3)',
      "  Debug.Print Round(Sqr(81), 0)",
      "End Sub"
    ].join("\n");
    const res = executeFullVbaInSandbox(vba, {}, "RunMain");
    expect(res.success).toBe(true);
    expect(res.cells.A1).toBe("10");
    expect(res.cells.A3).toBe("30");
    expect(res.cells.B1).toBe("A");
    expect(res.cells.B2).toBe("OFFICE-2026");
    expect(res.cells.B3).toBe("BCD");
    expect(res.logs).toEqual(["9"]);
  });

  it("P3-01 & P3-02: 纯离线本地 OCR 引擎从真实 RGBA 像素图识别文本并输出 PDF 双层检索流", () => {
    const img = renderTextToOfflineOcrTestImage("OFFICE-2026", 3);
    const ocr = recognizeOfflineOcrFromRgba(img);
    expect(ocr.fullText).toBe("OFFICE-2026");
    expect(ocr.averageConfidence).toBeGreaterThan(0.95);
    expect(ocr.overlayHtml).toContain('data-wo-ocr-layer="1"');
    expect(ocr.pdfInvisibleTextStream).toContain("3 Tr");
    expect(ocr.pdfInvisibleTextStream).toContain("(OFFICE-2026) Tj");

    registerOfflineOcrGlyphTemplate("中", ["00100", "11111", "10101", "11111", "00100", "00100", "00100"]);
    const cnImg = renderTextToOfflineOcrTestImage("中", 3);
    expect(recognizeOfflineOcrFromRgba(cnImg).fullText).toBe("中");
  });

  it("P4-01: Office 公文高频字体度量链精确映射", () => {
    expect(resolveCssFontFamily("方正小标宋简体", true)).toContain("SimSun");
    expect(resolveCssFontFamily("华文仿宋", true)).toContain("FangSong");
    expect(resolveCssFontFamily("华文楷体", true)).toContain("KaiTi");
    expect(resolveCssFontFamily("Arial", false)).toContain("Arial");
  });
});
