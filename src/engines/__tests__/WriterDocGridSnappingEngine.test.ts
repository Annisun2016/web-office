import { describe, it, expect } from "vitest";
import {
  WriterDocGridSnappingEngine,
  GBT9704_OFFICIAL_GRID
} from "../WriterDocGridSnappingEngine";

describe("WriterDocGridSnappingEngine - 公文物理字符网格中心线吸附引擎", () => {
  it("严格计算 GB/T 9704-2012 版心尺寸与字距行距", () => {
    const pitches = WriterDocGridSnappingEngine.calculatePitches(GBT9704_OFFICIAL_GRID);

    // 210 - 28 - 26 = 156mm
    expect(pitches.contentWidthMm).toBe(156);
    // 297 - 37 - 35 = 225mm
    expect(pitches.contentHeightMm).toBe(225);

    // 每行 28 字：156 / 28 ≈ 5.571mm
    expect(pitches.charPitchMm).toBeCloseTo(5.571, 2);
    // 每页 22 行：225 / 22 ≈ 10.227mm
    expect(pitches.linePitchMm).toBeCloseTo(10.227, 2);
  });

  it("getCellCoordinates 准确计算网格单元绝对物理位置", () => {
    // 首字 (row=0, col=0)
    const first = WriterDocGridSnappingEngine.getCellCoordinates(0, 0, 0);
    expect(first.xMm).toBe(28); // marginLeft
    expect(first.yMm).toBe(37); // marginTop

    // 第 1 行第 28 字 (row=0, col=27)
    const lastInRow = WriterDocGridSnappingEngine.getCellCoordinates(0, 0, 27);
    expect(lastInRow.xMm).toBeGreaterThan(170);
    expect(lastInRow.yMm).toBe(37);
  });

  it("alignTextToDocGrid 逐字吸附网格并支持 28 字自动折行与 22 行分页", () => {
    // 构造一个包含 60 个字符的长段落（应占满 2 行，第 3 行有 4 个字）
    const longText = "一".repeat(60);
    const pages = WriterDocGridSnappingEngine.alignTextToDocGrid([longText]);

    expect(pages.length).toBe(1);
    expect(pages[0].cells.length).toBe(60);

    const cell27 = pages[0].cells[27];
    expect(cell27.row).toBe(0);
    expect(cell27.col).toBe(27);

    const cell28 = pages[0].cells[28];
    expect(cell28.row).toBe(1);
    expect(cell28.col).toBe(0); // 自动换到下一行第 0 列
  });

  it("renderGridPageHtml 输出包含绝对定位字方块的网格页面", () => {
    const pages = WriterDocGridSnappingEngine.alignTextToDocGrid(["中国公文"]);
    const html = WriterDocGridSnappingEngine.renderGridPageHtml(pages[0]);

    expect(html).toContain("wo-docgrid-page");
    expect(html).toContain("font-size:16pt");
    expect(html).toContain("FangSong_GB2312");
    expect(html).toContain(">中</span>");
  });
});
