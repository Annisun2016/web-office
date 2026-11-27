import { describe, it, expect } from "vitest";
import {
  WriterEnclosedCharacterEngine
} from "../WriterEnclosedCharacterEngine";

describe("WriterEnclosedCharacterEngine - 多形状大数值带圈字符引擎", () => {
  it("支持 1~999 大数字自适应字宽压缩与圆形矢量排版", () => {
    const singleDigit = WriterEnclosedCharacterEngine.renderEnclosedCharacter({
      text: "5",
      shape: "circle"
    });
    expect(singleDigit.svgXml).toContain("<circle");
    expect(singleDigit.svgXml).toContain(">5</text>");
    expect(singleDigit.eqFieldFormula).toBe("EQ \\o\\ac(○,5)");

    const tripleDigits = WriterEnclosedCharacterEngine.renderEnclosedCharacter({
      text: "128",
      shape: "circle",
      sizePx: 32
    });
    // 3位数字应使用 scaleX 压缩以防止溢出外框
    expect(tripleDigits.svgXml).toContain("scale(0.58, 1)");
    expect(tripleDigits.svgXml).toContain(">128</text>");
  });

  it("支持正方形、菱形与三角形几何外框轮廓生成", () => {
    const square = WriterEnclosedCharacterEngine.renderEnclosedCharacter({
      text: "A",
      shape: "square"
    });
    expect(square.svgXml).toContain("<rect");

    const diamond = WriterEnclosedCharacterEngine.renderEnclosedCharacter({
      text: "B",
      shape: "diamond"
    });
    expect(diamond.svgXml).toContain("<polygon");

    const triangle = WriterEnclosedCharacterEngine.renderEnclosedCharacter({
      text: "C",
      shape: "triangle"
    });
    expect(triangle.svgXml).toContain("<polygon");
  });
});
