import { describe, it, expect } from "vitest";
import { EtGridLayerRenderer } from "../EtGridLayerRenderer";
import { EtFreezePanesEngine } from "../EtFreezePanesEngine";
import { EtAutoFillEngine } from "../EtAutoFillEngine";
import { EtColumnAutoFitEngine } from "../EtColumnAutoFitEngine";

describe("ET 网格渲染器、冻结窗格与智能填充 (板块九)", () => {
  describe("9.1 EtGridLayerRenderer", () => {
    it("应正确记录并管理脏矩形队列", () => {
      const renderer = new EtGridLayerRenderer();
      renderer.markDirty(0, { startRow: 0, endRow: 5, startCol: 0, endCol: 2 });
      renderer.markDirty(2, { startRow: 1, endRow: 1, startCol: 1, endCol: 1 });

      const dirty = renderer.getDirtyRegions();
      expect(dirty.length).toBe(2);
      expect(dirty[0].layer).toBe(0);
      expect(dirty[1].layer).toBe(2);

      renderer.clearDirtyRegions();
      expect(renderer.getDirtyRegions().length).toBe(0);
    });
  });

  describe("9.2 EtFreezePanesEngine", () => {
    it("应正确划分 4 个象限并判定滚动不可见单元格", () => {
      const freeze = new EtFreezePanesEngine();
      freeze.setFreeze(1, 1); // 冻结首行、首列

      expect(freeze.getQuadrant(0, 0)).toBe("TOP_LEFT");
      expect(freeze.getQuadrant(0, 5)).toBe("TOP_RIGHT");
      expect(freeze.getQuadrant(5, 0)).toBe("BOTTOM_LEFT");
      expect(freeze.getQuadrant(5, 5)).toBe("BOTTOM_RIGHT");

      // 视口滚动至第 10 行、第 10 列
      // 冻结行/列（如 row 0 或 col 0）始终可见
      expect(freeze.isCellInvisibleInScroll(0, 0, 10, 10)).toBe(false);
      expect(freeze.isCellInvisibleInScroll(0, 15, 10, 10)).toBe(false);
      expect(freeze.isCellInvisibleInScroll(5, 5, 10, 10)).toBe(true); // 已滚出视口
    });
  });

  describe("9.3 EtAutoFillEngine", () => {
    it("应自动识别等差数列步长并扩展", () => {
      const seq = EtAutoFillEngine.generateExtendedValues([10, 20], 3);
      expect(seq).toEqual([30, 40, 50]);
    });

    it("应自动识别带编号文本并自增", () => {
      const seq = EtAutoFillEngine.generateExtendedValues(["第1季度", "第2季度"], 2);
      expect(seq).toEqual(["第3季度", "第4季度"]);
    });

    it("单值文本应按复制模式填充", () => {
      const seq = EtAutoFillEngine.generateExtendedValues(["北京"], 3);
      expect(seq).toEqual(["北京", "北京", "北京"]);
    });
  });

  describe("9.4 EtColumnAutoFitEngine", () => {
    it("应根据列中文本长度自动计算最适列宽", () => {
      const colTexts = ["ID", "姓名", "北京市朝阳区高新产业园区科技大厦"];
      const width = EtColumnAutoFitEngine.calculateAutoFitColumnWidth(colTexts);
      expect(width).toBeGreaterThan(150);
      expect(width).toBeLessThan(600);
    });
  });
});
