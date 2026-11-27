import { describe, expect, it } from "vitest";
import { buildSingleImagePdfBytes } from "../WriterDrawingAndObjectDialogs";
import { buildGeometryStrokePoints, eraseStrokePointsNear, type InkStroke } from "../WriterInk";

describe("WriterInk 几何绘制与点橡皮擦纯函数测试", () => {
  it("支持生成直线、闭合五点矩形与正弦波浪采样点", () => {
    const linePts = buildGeometryStrokePoints("line", [10, 20], [110, 20]);
    expect(linePts).toEqual([[10, 20], [110, 20]]);

    const rectPts = buildGeometryStrokePoints("rect", [10, 20], [60, 80]);
    expect(rectPts).toHaveLength(5);
    expect(rectPts[0]).toEqual(rectPts[4]);

    const wavePts = buildGeometryStrokePoints("wave", [0, 50], [80, 50]);
    expect(wavePts.length).toBeGreaterThanOrEqual(5);
    expect(wavePts.some(([, py]) => Math.abs(py - 50) > 0.5)).toBe(true);
  });

  it("点橡皮擦仅擦除命中半径内的局部采样点并将笔画拆分为两段", () => {
    const stroke: InkStroke = {
      points: [[0, 0], [10, 0], [20, 0], [50, 0], [80, 0], [90, 0], [100, 0]],
      color: "#1f2329",
      width: 2,
      opacity: 1,
      pen: "ball"
    };
    const split = eraseStrokePointsNear([stroke], [50, 0], 12);
    expect(split).toHaveLength(2);
    expect(split[0].points).toEqual([[0, 0], [10, 0], [20, 0]]);
    expect(split[1].points).toEqual([[80, 0], [90, 0], [100, 0]]);
  });
});

describe("Photo2Pdf 单页 PDF 1.4 字节组装测试", () => {
  it("输出带 %PDF-1.4 头、DCTDecode 图像流与 %%EOF 尾的有效字节数组", () => {
    const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
    const pdf = buildSingleImagePdfBytes(fakeJpeg, 320, 240);
    const text = new TextDecoder().decode(pdf);
    expect(text.startsWith("%PDF-1.4\n")).toBe(true);
    expect(text).toContain("/Filter /DCTDecode");
    expect(text.trimEnd().endsWith("%%EOF")).toBe(true);
  });
});
