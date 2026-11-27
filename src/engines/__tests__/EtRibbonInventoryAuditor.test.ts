import { describe, it, expect } from "vitest";
import { EtRibbonInventoryAuditor } from "../EtRibbonInventoryAuditor";

describe("EtRibbonInventoryAuditor 功能区全量清单审计器", () => {
  it("应准确审计 24 个选项卡共 502 个控件", () => {
    expect(EtRibbonInventoryAuditor.getTotalControlCount()).toBe(502);
  });

  it("应正确划分基础选项卡 (12个) 与上下文工具选项卡 (12个)", () => {
    const std = EtRibbonInventoryAuditor.getStandardTabs();
    const ctx = EtRibbonInventoryAuditor.getContextualTabs();
    expect(std.length).toBe(12);
    expect(ctx.length).toBe(12);
  });

  it("应精确查询开始选项卡 (CT_Home) 的规格属性", () => {
    const home = EtRibbonInventoryAuditor.getTabAudit("CT_Home");
    expect(home).toBeDefined();
    expect(home?.controlCount).toBe(52);
    expect(home?.groupCount).toBe(8);
  });
});
