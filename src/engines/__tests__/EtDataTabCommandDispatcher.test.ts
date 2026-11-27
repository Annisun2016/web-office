import { describe, it, expect, beforeEach } from "vitest";
import { EtSparseMatrixEngine } from "../EtSparseMatrixEngine";
import {
  EtDataTabCommandDispatcher,
  IEtSheetDataContext
} from "../EtDataTabCommandDispatcher";

describe("EtDataTabCommandDispatcher - CT_Data 数据选项卡全量命令派发", () => {
  let ctx: IEtSheetDataContext;

  beforeEach(() => {
    ctx = {
      matrix: new EtSparseMatrixEngine(),
      activeFilter: null,
      showAllFiltered: true,
      dataValidations: new Map(),
      rowOutlines: [],
      colOutlines: [],
      externalSources: [],
      highlightedDuplicates: [],
      selectedCoord: "B2",
      selectionCoords: ["B2", "F50"],
      activeSheetName: "Sheet1"
    };
  });

  describe("透视表向导与排序筛选组", () => {
    it("正确触发透视表向导", () => {
      const res = EtDataTabCommandDispatcher.dispatch(ctx, "PivotTableWizardInDataTab");
      expect(res).toBe(true);
      expect(ctx.lastAnalysisReport).toContain("透视表数据向导已就绪");
    });

    it("正确开启与关闭自动筛选及排序", () => {
      EtDataTabCommandDispatcher.dispatch(ctx, "AutoFilterClassic");
      expect(ctx.activeFilter?.range).toBe("B2:F50");

      EtDataTabCommandDispatcher.dispatch(ctx, "rAutoFilterAgain");
      expect(ctx.showAllFiltered).toBe(false);

      EtDataTabCommandDispatcher.dispatch(ctx, "rShowAll");
      expect(ctx.showAllFiltered).toBe(true);

      EtDataTabCommandDispatcher.dispatch(ctx, "m_Sort_Filter_Data", "DESC");
      expect(ctx.lastAnalysisReport).toContain("DESC");
    });
  });

  describe("数据工具组 (重复项高亮/去重对比/分列/数据有效性/下拉列表/合并计算)", () => {
    it("正确高亮重复项与执行数据对比清洗", () => {
      EtDataTabCommandDispatcher.dispatch(ctx, "data_HilightRepeatItems");
      expect(ctx.highlightedDuplicates).toContain("B2");

      EtDataTabCommandDispatcher.dispatch(ctx, "data_DuplicateMgrItems");
      expect(ctx.lastAnalysisReport).toContain("去重清理检查");
    });

    it("正确执行分列与设置数据有效性下拉序列", () => {
      EtDataTabCommandDispatcher.dispatch(ctx, "RbSplitColumns", "逗号定界");
      expect(ctx.lastAnalysisReport).toContain("分列引擎执行完成");

      EtDataTabCommandDispatcher.dispatch(ctx, "rInsertDropDownList", "北京,上海,广州,深圳");
      const rule = ctx.dataValidations.get("B2");
      expect(rule?.type).toBe("LIST");
      expect(rule?.formula1).toBe("北京,上海,广州,深圳");
    });

    it("正确响应合并计算与快速填充", () => {
      EtDataTabCommandDispatcher.dispatch(ctx, "rConsolidate", "AVERAGE");
      expect(ctx.lastAnalysisReport).toContain("合并计算完成");

      const rFill = EtDataTabCommandDispatcher.dispatch(ctx, "m_Fill_data");
      expect(rFill).toBe(true);
    });
  });

  describe("分级显示大纲组 (分类汇总/组合/取消组合/展开/折叠)", () => {
    it("正确添加大纲组合与多级分类汇总", () => {
      EtDataTabCommandDispatcher.dispatch(ctx, "DataGroup");
      expect(ctx.rowOutlines).toHaveLength(1);
      expect(ctx.rowOutlines[0].collapsed).toBe(false);

      EtDataTabCommandDispatcher.dispatch(ctx, "rHideDetail");
      expect(ctx.rowOutlines[0].collapsed).toBe(true);

      EtDataTabCommandDispatcher.dispatch(ctx, "rShowDetail");
      expect(ctx.rowOutlines[0].collapsed).toBe(false);

      EtDataTabCommandDispatcher.dispatch(ctx, "sp_UnGroup");
      expect(ctx.rowOutlines).toHaveLength(0);
    });
  });

  describe("数据管理与 AI 数据分析组", () => {
    it("正确添加外部数据源并执行全部刷新", () => {
      EtDataTabCommandDispatcher.dispatch(ctx, "rImportData", "http://api.finance/data.csv");
      expect(ctx.externalSources).toHaveLength(1);
      const oldTime = ctx.externalSources[0].lastRefreshedTime;

      EtDataTabCommandDispatcher.dispatch(ctx, "RefreshAndAll");
      expect(ctx.externalSources[0].lastRefreshedTime).toBeGreaterThanOrEqual(oldTime);
    });

    it("正确派发模拟分析与 AI 智能数据分析", () => {
      EtDataTabCommandDispatcher.dispatch(ctx, "rWhat-If Analysis", "单变量求解");
      expect(ctx.lastAnalysisReport).toContain("AI智能分析与模拟求解就绪");

      EtDataTabCommandDispatcher.dispatch(ctx, "AIDaAys");
      expect(ctx.lastAnalysisReport).toContain("aidaays");

      const rSettings = EtDataTabCommandDispatcher.dispatch(ctx, "DetailedSettingsList_Data");
      const rSearch = EtDataTabCommandDispatcher.dispatch(ctx, "QuickSearch");
      expect(rSettings && rSearch).toBe(true);
    });
  });
});
