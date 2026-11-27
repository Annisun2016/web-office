import { describe, it, expect } from "vitest";
import { EtStylesCascadeResolver } from "../EtStylesCascadeResolver";
import { EtSharedStringsCodec } from "../EtSharedStringsCodec";
import { EtXlsxWorkbookCodec } from "../EtXlsxWorkbookCodec";
import { EtSheetManager } from "../EtSheetManager";
import { EtMergeCellMatrix } from "../EtMergeCellMatrix";

describe("ET 原生 XLSX 样式层叠池、SST 与工作簿编解码器 (板块八)", () => {
  describe("8.1 EtStylesCascadeResolver", () => {
    it("层叠解析字体、填充与数字格式", () => {
      const resolver = new EtStylesCascadeResolver();
      const fontId = resolver.addFont({ name: "宋体", size: 12, bold: true, color: "#333333" });
      const fillId = resolver.addFill({ fillColor: "#EEEEEE" });
      resolver.registerCustomNumFmt(164, '¥#,##0.00;[Red]¥-#,##0.00');

      const xfId = resolver.addCellXf({ fontId, fillId, numFmtId: 164 });
      const style = resolver.resolveComputedStyle(xfId);

      expect(style.fontName).toBe("宋体");
      expect(style.fontSize).toBe(12);
      expect(style.bold).toBe(true);
      expect(style.fillColor).toBe("#EEEEEE");
      expect(style.numFmtCode).toBe('¥#,##0.00;[Red]¥-#,##0.00');
    });
  });

  describe("8.2 EtSharedStringsCodec", () => {
    it("字符串去重与 XML 往返编解码", () => {
      const sst = new EtSharedStringsCodec();
      const idx1 = sst.addString("金山办公");
      const idx2 = sst.addString("电子表格");
      const idx3 = sst.addString("金山办公"); // 重复添加

      expect(idx1).toBe(idx3);
      expect(idx2).toBe(1);
      expect(sst.getCount()).toBe(2);

      const xml = sst.encodeToXml();
      expect(xml).toContain("<t>金山办公</t>");
      expect(xml).toContain("<t>电子表格</t>");

      const sst2 = new EtSharedStringsCodec();
      sst2.decodeFromXml(xml);
      expect(sst2.getCount()).toBe(2);
      expect(sst2.getStringByIndex(0)?.text).toBe("金山办公");
    });
  });

  describe("8.3 EtXlsxWorkbookCodec", () => {
    it("工作簿定义与合并单元格往返编解码", () => {
      const sheetMgr = new EtSheetManager(["主页", "附表"]);
      sheetMgr.setVisibility(1, "HIDDEN");

      const wbXml = EtXlsxWorkbookCodec.encodeWorkbookXml(sheetMgr);
      expect(wbXml).toContain('name="主页"');
      expect(wbXml).toContain('state="hidden"');

      const mergeMatrix = new EtMergeCellMatrix();
      mergeMatrix.addMergedRange({
        startRow: 0,
        endRow: 1,
        startCol: 0,
        endCol: 2
      }); // A1:C2

      const mergeXml = EtXlsxWorkbookCodec.encodeMergeCellsXml(mergeMatrix);
      expect(mergeXml).toContain('<mergeCell ref="A1:C2"/>');

      const newMergeMatrix = new EtMergeCellMatrix();
      EtXlsxWorkbookCodec.decodeMergeCellsXml(mergeXml, newMergeMatrix);
      expect(newMergeMatrix.getAllRanges().length).toBe(1);
      expect(newMergeMatrix.isMasterCell(0, 0)).toBe(true);
      expect(newMergeMatrix.isSlaveCell(1, 2)).toBe(true);
    });
  });
});
