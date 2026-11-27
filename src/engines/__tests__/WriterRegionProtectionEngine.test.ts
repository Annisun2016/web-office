import { describe, it, expect } from "vitest";
import {
  WriterRegionProtectionEngine
} from "../WriterRegionProtectionEngine";

describe("WriterRegionProtectionEngine - 分节与多区域独立密码编辑权限控制", () => {
  it("支持多区域独立配置密码并执行权限校验", () => {
    const engine = new WriterRegionProtectionEngine();
    engine.addRegion("r_finance", "财务条款", "fin123");
    engine.addRegion("r_legal", "法务审批", "leg456");
    engine.addRegion("r_public", "公开说明", undefined, true);

    engine.setGlobalEnforcement(true);

    // 默认锁定状态
    expect(engine.isRegionEditable("r_finance")).toBe(false);
    expect(engine.isRegionEditable("r_legal")).toBe(false);
    expect(engine.isRegionEditable("r_public")).toBe(true); // allowEveryone

    // 输入错误密码
    const wrongAttempt = engine.unlockRegion("r_finance", "wrongpass");
    expect(wrongAttempt).toBe(false);
    expect(engine.isRegionEditable("r_finance")).toBe(false);

    // 输入正确密码解锁
    const okAttempt = engine.unlockRegion("r_finance", "fin123");
    expect(okAttempt).toBe(true);
    expect(engine.isRegionEditable("r_finance")).toBe(true);
    expect(engine.isRegionEditable("r_legal")).toBe(false); // 其他区域依旧受保护
  });

  it("exportOpenXmlProtection 导出符合 ECMA-376 规范的保护标记", () => {
    const engine = new WriterRegionProtectionEngine();
    engine.addRegion("101", "编辑区1", undefined, true);
    engine.setGlobalEnforcement(true);

    const xml = engine.exportOpenXmlProtection("globalSecret");
    expect(xml).toContain("<w:documentProtection w:edit=\"readOnly\" w:enforcement=\"1\"");
    expect(xml).toContain("<w:permStart w:id=\"101\" w:edGrp=\"everyone\"/>");
    expect(xml).toContain("<w:permEnd w:id=\"101\"/>");
  });
});
