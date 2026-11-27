import { describe, it, expect } from "vitest";
import {
  WriterTwoLineInOneEngine
} from "../WriterTwoLineInOneEngine";

describe("WriterTwoLineInOneEngine - 双行合一与自适应括号包裹排版", () => {
  it("无括号模式生成上下双行排版与 ECMA-376 XML", () => {
    const result = WriterTwoLineInOneEngine.renderTwoLineInOne({
      firstLineText: "甲方案",
      secondLineText: "补充注记",
      brackets: "none",
      baseFontSizePt: 12
    });

    expect(result.html).toContain("wo-two-line-in-one");
    expect(result.html).toContain("甲方案");
    expect(result.html).toContain("补充注记");
    expect(result.html).not.toContain("<path");
    expect(result.openXmlSnippet).toContain("w:combineBrackets=\"none\"");
    expect(result.effectiveHeightPx).toBeGreaterThan(15);
  });

  it("支持自适应大括号（curly）矢量包裹与平滑曲线渲染", () => {
    const result = WriterTwoLineInOneEngine.renderTwoLineInOne({
      firstLineText: "第一批",
      secondLineText: "已审核",
      brackets: "curly",
      baseFontSizePt: 14
    });

    expect(result.html).toContain("<svg");
    expect(result.html).toContain("<path");
    expect(result.openXmlSnippet).toContain("w:combineBrackets=\"curly\"");
  });

  it("支持圆括号、方括号与尖括号模式", () => {
    const roundRes = WriterTwoLineInOneEngine.renderTwoLineInOne({
      firstLineText: "A",
      secondLineText: "B",
      brackets: "parentheses"
    });
    expect(roundRes.openXmlSnippet).toContain("w:combineBrackets=\"round\"");

    const squareRes = WriterTwoLineInOneEngine.renderTwoLineInOne({
      firstLineText: "A",
      secondLineText: "B",
      brackets: "square"
    });
    expect(squareRes.openXmlSnippet).toContain("w:combineBrackets=\"square\"");

    const angleRes = WriterTwoLineInOneEngine.renderTwoLineInOne({
      firstLineText: "A",
      secondLineText: "B",
      brackets: "angle"
    });
    expect(angleRes.openXmlSnippet).toContain("w:combineBrackets=\"angle\"");
  });
});
