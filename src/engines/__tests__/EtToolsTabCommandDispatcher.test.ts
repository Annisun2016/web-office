import { describe, it, expect, beforeEach } from "vitest";
import {
  EtToolsTabCommandDispatcher,
  IEtSheetToolsContext
} from "../EtToolsTabCommandDispatcher";

describe("EtToolsTabCommandDispatcher - CT_Tools 工具选项卡全量命令派发", () => {
  let ctx: IEtSheetToolsContext;

  beforeEach(() => {
    ctx = {
      macros: [],
      macroSecurityLevel: "medium",
      activeEditor: "none",
      installedAddIns: [],
      selectedCoord: "B2",
      selectionCoords: ["B2", "D10"],
      activeSheetName: "Sheet1"
    };
  });

  describe("开发工具与脚本组", () => {
    it("正确切换宏编辑器与 Python 编辑器", () => {
      EtToolsTabCommandDispatcher.dispatch(ctx, "DevelopEditorInDevelopToolsTab");
      expect(ctx.activeEditor).toBe("js");

      EtToolsTabCommandDispatcher.dispatch(ctx, "PyEditor_ToolTab");
      expect(ctx.activeEditor).toBe("python");
    });

    it("正确运行宏、调整宏安全级别与注册加载项", () => {
      EtToolsTabCommandDispatcher.dispatch(ctx, "RunMacro_ToolTab", "AutoSummaryMacro");
      expect(ctx.lastToolReport).toContain("AutoSummaryMacro");

      EtToolsTabCommandDispatcher.dispatch(ctx, "MacroSecurity_ToolTab", "high");
      expect(ctx.macroSecurityLevel).toBe("high");

      EtToolsTabCommandDispatcher.dispatch(ctx, "RB_JSAddIns_ToolTab", "FinancePlugin");
      expect(ctx.installedAddIns).toContain("FinancePlugin");

      const rDev = EtToolsTabCommandDispatcher.dispatch(ctx, "rDevelopTool_ToolTab");
      expect(rDev).toBe(true);
    });
  });

  describe("应用组 (数据查询与票据助手)", () => {
    it("正确响应数据查询与票据助手", () => {
      EtToolsTabCommandDispatcher.dispatch(ctx, "QuickSearch", "发票代码");
      expect(ctx.lastToolReport).toContain("发票代码");

      EtToolsTabCommandDispatcher.dispatch(ctx, "BillassistantCommands");
      expect(ctx.lastToolReport).toContain("票据助手");
      expect(ctx.lastToolReport).toContain("人行大写");
    });
  });

  describe("数据处理与多维表格导出组", () => {
    it("正确执行工作表拆分、多表合并与智能美化整理", () => {
      EtToolsTabCommandDispatcher.dispatch(ctx, "SplitSheet_ettool", "部门");
      expect(ctx.lastToolReport).toContain("部门");

      EtToolsTabCommandDispatcher.dispatch(ctx, "MergeSheet_ettool");
      expect(ctx.lastToolReport).toContain("多表合并");

      EtToolsTabCommandDispatcher.dispatch(ctx, "AiSmartOrganizeTool");
      expect(ctx.lastToolReport).toContain("智能美化整理");

      EtToolsTabCommandDispatcher.dispatch(ctx, "app_kformulaassistant_tool");
      expect(ctx.lastToolReport).toContain("便捷公式助手");
    });

    it("正确导出为多维表格", () => {
      EtToolsTabCommandDispatcher.dispatch(ctx, "ExportToDbSheet", "项目预算多维表");
      expect(ctx.dbExportConfig?.isExported).toBe(true);
      expect(ctx.dbExportConfig?.targetTableName).toBe("项目预算多维表");
    });
  });
});
