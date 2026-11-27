import { describe, it, expect } from "vitest";
import { WriterBookletImpositionEngine } from "../WriterBookletImpositionEngine";

describe("WriterBookletImpositionEngine", () => {
  it("should calculate exact 4-page imposition for 8-page document", () => {
    const res = WriterBookletImpositionEngine.calculateImposition(8, {
      paperThicknessMm: 0.1,
      creepCompensation: true
    });

    expect(res.totalInputPages).toBe(8);
    expect(res.totalImposedPages).toBe(8);
    expect(res.blankPagesAdded).toBe(0);
    expect(res.sheetCount).toBe(2);

    // Sheet 1 (外层): 正面 8, 1; 反面 2, 7
    expect(res.sheets[0].frontSide.leftPage).toBe(8);
    expect(res.sheets[0].frontSide.rightPage).toBe(1);
    expect(res.sheets[0].backSide.leftPage).toBe(2);
    expect(res.sheets[0].backSide.rightPage).toBe(7);
    expect(res.sheets[0].innerCreepOffsetMm).toBe(0);

    // Sheet 2 (内层): 正面 6, 3; 反面 4, 5
    expect(res.sheets[1].frontSide.leftPage).toBe(6);
    expect(res.sheets[1].frontSide.rightPage).toBe(3);
    expect(res.sheets[1].backSide.leftPage).toBe(4);
    expect(res.sheets[1].backSide.rightPage).toBe(5);
    expect(res.sheets[1].innerCreepOffsetMm).toBe(0.1);
  });

  it("should add blank pages when input pages is not a multiple of 4", () => {
    // 5 页输入，应填充 3 个空白页至 8 页
    const res = WriterBookletImpositionEngine.calculateImposition(5);

    expect(res.totalInputPages).toBe(5);
    expect(res.totalImposedPages).toBe(8);
    expect(res.blankPagesAdded).toBe(3);
    expect(res.sheetCount).toBe(2);

    // 页码 6, 7, 8 超出实际 5 页，应为 null 表示空白页
    expect(res.sheets[0].frontSide.leftPage).toBeNull(); // 8 -> null
    expect(res.sheets[0].backSide.rightPage).toBeNull(); // 7 -> null
    expect(res.sheets[1].frontSide.leftPage).toBeNull(); // 6 -> null
    expect(res.sheets[1].backSide.rightPage).toBe(5); // 5 -> 5
  });
});
