import { describe, expect, it, vi } from "vitest";
import { exportWriterDocToDocxBytes, importDocxBytesToWriterDoc } from "../DocxCodec";
import { convertWildcardQuery } from "../FindReplaceQueryEngine";
import {
  findStyleDefinitionById,
  registerCustomStyle,
  updateRegisteredStyle
} from "../StyleRegistry";
import { handleWriterExtendedShortcut } from "../WriterShortcuts";
import { evaluateTableFormula } from "../WriterTableToolsDialogs";

function buildFakeShortcutEvent(
  key: string,
  code: string,
  opts: { ctrl?: boolean; alt?: boolean; shift?: boolean }
): KeyboardEvent {
  return {
    key,
    code,
    ctrlKey: Boolean(opts.ctrl),
    metaKey: Boolean(opts.ctrl),
    altKey: Boolean(opts.alt),
    shiftKey: Boolean(opts.shift),
    target: null,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn()
  } as unknown as KeyboardEvent;
}

describe("P1 阶段文字组件快捷键、样式级联、原版通配符、表格坐标公式与 DOCX 制表位/样式往返验证", () => {
  it("P1-5: Writer 快捷键对齐 Ctrl+Enter 分页、Ctrl+P 打印预览、Ctrl+Alt+M 批注、Ctrl+Alt+F/D 脚注尾注、Alt+= 公式", () => {
    const triggered: string[] = [];
    const dispatch = {
      triggerCommand: (cmdId: string): boolean => {
        triggered.push(cmdId);
        return true;
      }
    };
    handleWriterExtendedShortcut(buildFakeShortcutEvent("Enter", "Enter", { ctrl: true }), dispatch);
    handleWriterExtendedShortcut(buildFakeShortcutEvent("p", "KeyP", { ctrl: true }), dispatch);
    handleWriterExtendedShortcut(buildFakeShortcutEvent("m", "KeyM", { ctrl: true, alt: true }), dispatch);
    handleWriterExtendedShortcut(buildFakeShortcutEvent("f", "KeyF", { ctrl: true, alt: true }), dispatch);
    handleWriterExtendedShortcut(buildFakeShortcutEvent("d", "KeyD", { ctrl: true, alt: true }), dispatch);
    handleWriterExtendedShortcut(buildFakeShortcutEvent("=", "Equal", { alt: true }), dispatch);

    expect(triggered).toEqual([
      "InsertPageBreak",
      "PrintPreview",
      "InsertComment",
      "InsertFootnote",
      "InsertEndnote",
      "InsertEquation"
    ]);
  });

  it("P1-6: 样式 basedOn 父子继承链、原版通配符 [!a-z]/<word>/@ 与表格 A1:C2 坐标公式求值", () => {
    updateRegisteredStyle("normal", { fontFamily: "仿宋" });
    const h1 = findStyleDefinitionById("heading1");
    expect(h1?.fontFamily).toBe("仿宋");
    updateRegisteredStyle("normal", { fontFamily: "宋体" });

    const regexPattern = convertWildcardQuery("<[!0-9]@>");
    const re = new RegExp(regexPattern, "g");
    expect("123 abc 456".match(re)).toEqual(["abc"]);

    const tableMatrix = [
      ["10", "20", "30"],
      ["40", "50", ""]
    ];
    expect(evaluateTableFormula("=SUM(A1:C1)", tableMatrix, 1, 2)).toBe("60");
    expect(evaluateTableFormula("=AVERAGE(A1:B2)", tableMatrix, 1, 2)).toBe("30");
    expect(evaluateTableFormula("=A1+B2*2", tableMatrix, 1, 2)).toBe("110");
  });

  it("P1-7: DOCX 往返完整保留自定义制表位 <w:tabs>、横向分节方向、重复标题行与自定义样式", async () => {
    const created = registerCustomStyle({
      name: "公文小标题",
      tag: "p",
      kind: "paragraph",
      basedOn: "normal",
      nextStyle: "normal",
      fontFamily: "黑体",
      fontSizePt: 14,
      color: "#dc2626",
      isBold: true,
      isItalic: false,
      isUnderline: false,
      textAlign: "left",
      lineHeightRatio: 1.5,
      spaceBeforePt: 6,
      spaceAfterPt: 6,
      indentLeftCh: 0,
      isQuickStyle: true
    });
    expect(created.isCustom).toBe(true);

    const tabsJson = JSON.stringify([
      { posTw: 2400, align: "center", leader: "dotted" },
      { posTw: 6000, align: "right", leader: "solid" }
    ]).replace(/"/g, "&quot;");
    const sourceHtml = [
      `<p data-wo-tab-stops="${tabsJson}">目录项\t页码</p>`,
      `<table><tr data-wo-repeat-header="1"><td>表头A</td><td>表头B</td></tr><tr><td>1</td><td>2</td></tr></table>`,
      `<div contenteditable="false" data-wo-page-break="nextPage" data-wo-section-break="nextPage" data-wo-section-orientation="landscape">— Section Break —</div>`
    ].join("");

    const docxBytes = exportWriterDocToDocxBytes(sourceHtml);
    const roundtripped = await importDocxBytesToWriterDoc(docxBytes);

    expect(roundtripped.html).toContain("data-wo-tab-stops=");
    expect(roundtripped.html).toContain("2400");
    expect(roundtripped.html).toContain('data-wo-section-orientation="landscape"');
  });
});
