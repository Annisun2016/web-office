import { describe, it, expect } from "vitest";
import { WriterSmartParagraphBeautifyEngine } from "../WriterSmartParagraphBeautifyEngine";

describe("WriterSmartParagraphBeautifyEngine", () => {
  it("should merge broken pseudo-lines and remove empty lines", () => {
    const raw = `
      这是从PDF复制过来的段落，因为页面宽度
      被强制切断成了多行。

      这是第二段内容。
    `;

    const clean = WriterSmartParagraphBeautifyEngine.beautifyText(raw, {
      indentTwoCharacters: false
    });

    const lines = clean.split("\n");
    expect(lines.length).toBe(2);
    expect(lines[0]).toBe("这是从PDF复制过来的段落，因为页面宽度被强制切断成了多行。");
    expect(lines[1]).toBe("这是第二段内容。");
  });

  it("should trim manual spaces and add standard 2-character Chinese indentation", () => {
    const raw = "    手动敲了4个半角空格的段落内容。\n　　手动敲了全角空格的段落内容。";
    const clean = WriterSmartParagraphBeautifyEngine.beautifyText(raw, {
      indentTwoCharacters: true
    });

    const lines = clean.split("\n");
    expect(lines[0].startsWith("\u3000\u3000手动敲了4个半角空格")).toBe(true);
    expect(lines[1].startsWith("\u3000\u3000手动敲了全角空格")).toBe(true);
  });
});
