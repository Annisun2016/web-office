import { describe, expect, it } from "vitest";
import { parseFormulaLatex } from "../WriteFormulaWithModel";

describe("WriteFormulaWithModel", () => {
  it("剥离代码块与数学定界符", () => {
    expect(parseFormulaLatex("```latex\n\\frac{-b \\pm \\sqrt{b^2-4ac}}{2a}\n```")).toBe(
      "\\frac{-b \\pm \\sqrt{b^2-4ac}}{2a}"
    );
    expect(parseFormulaLatex("$$E = mc^2$$")).toBe("E = mc^2");
    expect(parseFormulaLatex("\\[a^2 + b^2 = c^2\\]")).toBe("a^2 + b^2 = c^2");
  });

  it("拒绝空白响应", () => {
    expect(() => parseFormulaLatex("   ")).toThrow(/公式/);
    expect(() => parseFormulaLatex("$$$$")).toThrow(/公式/);
  });
});
