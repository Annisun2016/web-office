import { describe, expect, it } from "vitest";
import { exportWriterDocToDocxBytes, importDocxBytesToWriterDoc } from "../DocxCodec";
import {
  detectAutoListLinePrefix,
  evaluateInlineAutoCorrect,
  evaluateWriterFieldCode
} from "../WriterAutoCorrectAndFields";
import { defaultSmartArtData } from "../WriterSmartArt";
import {
  addSmartArtChild,
  addSmartArtSibling,
  computeSmartArtGeometry,
  deleteSmartArtNodeById,
  demoteSmartArtNode,
  promoteSmartArtNode,
  SMARTART_LAYOUT_OPTIONS
} from "../WriterSmartArtLayouts";

describe("SmartArt 7 类布局与节点树增删升降级 (Phase C1)", () => {
  it("支持全部 7 类几何布局计算，棱锥图生成梯形 polygonPoints", () => {
    const data = defaultSmartArtData();
    for (const opt of SMARTART_LAYOUT_OPTIONS) {
      data.layout = opt.kind;
      const geo = computeSmartArtGeometry(data);
      expect(geo.boxes.length).toBe(data.nodes.length);
      expect(geo.totalHeight).toBeGreaterThan(100);
      if (opt.kind === "pyramid") {
        expect(geo.boxes[0].polygonPoints).toBeTruthy();
      }
    }
  });

  it("节点增删、升级、降级保持树结构合法且至少保留一个根节点", () => {
    const data = defaultSmartArtData();
    const sibId = addSmartArtSibling(data, "n1", "并列部门");
    expect(data.nodes.find((nd) => nd.id === sibId)?.parent).toBe("n0");

    const childId = addSmartArtChild(data, sibId, "下属小组");
    expect(data.nodes.find((nd) => nd.id === childId)?.parent).toBe(sibId);

    expect(promoteSmartArtNode(data, childId)).toBe(true);
    expect(data.nodes.find((nd) => nd.id === childId)?.parent).toBe("n0");

    expect(demoteSmartArtNode(data, childId)).toBe(true);
    expect(data.nodes.find((nd) => nd.id === childId)?.parent).toBe(sibId);

    expect(deleteSmartArtNodeById(data, sibId)).toBe(true);
    expect(data.nodes.find((nd) => nd.id === childId)?.parent).toBe("n0");
  });
});

describe("键入自动更正与通用域代码引擎 (Phase C2)", () => {
  it("识别破折号、箭头、省略号、版权号、智能引号与行首自动列表前缀", () => {
    expect(evaluateInlineAutoCorrect("前缀--")).toEqual({ deleteCount: 2, insertText: "——" });
    expect(evaluateInlineAutoCorrect("流程-->")).toEqual({ deleteCount: 3, insertText: "→" });
    expect(evaluateInlineAutoCorrect("回退<--")).toEqual({ deleteCount: 3, insertText: "←" });
    expect(evaluateInlineAutoCorrect("等等...")).toEqual({ deleteCount: 3, insertText: "…" });
    expect(evaluateInlineAutoCorrect("版权(c)")).toEqual({ deleteCount: 3, insertText: "©" });
    expect(evaluateInlineAutoCorrect('他说 "')).toEqual({ deleteCount: 1, insertText: "“" });
    expect(evaluateInlineAutoCorrect('他说 “好"')).toEqual({ deleteCount: 1, insertText: "”" });

    expect(detectAutoListLinePrefix("*")).toBe("bullet");
    expect(detectAutoListLinePrefix("-")).toBe("bullet");
    expect(detectAutoListLinePrefix("1.")).toBe("ordered");
    expect(detectAutoListLinePrefix("abc")).toBeNull();
  });

  it("求值 PAGE / NUMPAGES / SEQ / REF / TOC / CHARS / = 域，且经 .docx 导出导入无损往返", async () => {
    const seqMap = new Map<string, number>();
    const bookmarks = new Map<string, string>([["sec_target", "第三章 总体架构"]]);
    const env = {
      pageNumber: 3,
      totalPages: 10,
      plainBodyText: "Hello 世界",
      headings: ["1 引言", "2 方案"],
      bookmarks,
      seqCounters: seqMap
    };

    expect(evaluateWriterFieldCode("PAGE", env)).toBe("3");
    expect(evaluateWriterFieldCode("NUMPAGES", env)).toBe("10");
    expect(evaluateWriterFieldCode("SEQ Figure", env)).toBe("1");
    expect(evaluateWriterFieldCode("SEQ Figure", env)).toBe("2");
    expect(evaluateWriterFieldCode("REF sec_target", env)).toBe("第三章 总体架构");
    expect(evaluateWriterFieldCode("TOC", env)).toBe("1 引言 / 2 方案");
    expect(evaluateWriterFieldCode("CHARS", env)).toBe("7");
    expect(evaluateWriterFieldCode("= 45 \\* CHINESENUM3", env)).toBe("肆拾伍");

    const htmlWithField = `<p>详见 <span data-wo-field-code="REF sec_target">第三章 总体架构</span></p>`;
    const bytes = exportWriterDocToDocxBytes(htmlWithField);
    const imported = await importDocxBytesToWriterDoc(bytes);
    expect(imported.html).toContain('data-wo-field-code="REF sec_target"');
    expect(imported.html).toContain("第三章 总体架构");
  });
});
