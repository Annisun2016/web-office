import { describe, it, expect } from "vitest";
import { EtSheetManager } from "../EtSheetManager";
import { Et3DReferenceResolver } from "../Et3DReferenceResolver";
import { EtSheetProtectionEngine } from "../EtSheetProtectionEngine";

describe("ET 多工作表元数据管理、3D 跨表引用与保护状态机 (板块七)", () => {
  describe("7.1 EtSheetManager", () => {
    it("应支持新增、改名、标签颜色与隐藏保护", () => {
      const manager = new EtSheetManager(["Sheet1"]);
      const s2 = manager.addSheet("Sheet2", "#FF0000");

      expect(manager.getSheetCount()).toBe(2);
      expect(s2.tabColor).toBe("#FF0000");

      expect(manager.renameSheet(1, "DataSheet")).toBe(true);
      expect(manager.getSheet(1)?.name).toBe("DataSheet");

      // 不能隐藏最后一个可见表
      expect(manager.setVisibility(0, "HIDDEN")).toBe(true);
      expect(manager.setVisibility(1, "HIDDEN")).toBe(false);
    });
  });

  describe("7.2 Et3DReferenceResolver", () => {
    it("应正确解析并跨连续工作表聚合切片范围", () => {
      const manager = new EtSheetManager(["Sheet1"]);
      manager.addSheet("Sheet2");
      manager.addSheet("Sheet3");

      const sheets = manager.getSheets();
      sheets[0].matrix.setCell(0, 0, { value: 10 }); // Sheet1!A1
      sheets[1].matrix.setCell(0, 0, { value: 20 }); // Sheet2!A1
      sheets[2].matrix.setCell(0, 0, { value: 30 }); // Sheet3!A1

      const resolver = new Et3DReferenceResolver(manager);
      const sum = resolver.aggregate3D("Sheet1:Sheet3!A1", "SUM");
      expect(sum).toBe(60);

      const count = resolver.aggregate3D("Sheet1:Sheet3!A1", "COUNT");
      expect(count).toBe(3);

      const avg = resolver.aggregate3D("Sheet1:Sheet3!A1", "AVERAGE");
      expect(avg).toBe(20);
    });
  });

  describe("7.3 EtSheetProtectionEngine", () => {
    it("加密码保护后未锁定单元格可编辑，锁定单元格禁止编辑", () => {
      const protection = new EtSheetProtectionEngine();
      expect(protection.isSheetProtected()).toBe(false);
      expect(protection.canEditCell(true)).toBe(true);

      protection.protectSheet("secret123");
      expect(protection.isSheetProtected()).toBe(true);
      expect(protection.canEditCell(true)).toBe(false);  // 锁定单元格不可编辑
      expect(protection.canEditCell(false)).toBe(true);  // 未锁定单元格可编辑

      // 密码错误解保护失败
      expect(protection.unprotectSheet("wrong")).toBe(false);
      expect(protection.isSheetProtected()).toBe(true);

      // 正确密码解保护成功
      expect(protection.unprotectSheet("secret123")).toBe(true);
      expect(protection.isSheetProtected()).toBe(false);
    });
  });
});
