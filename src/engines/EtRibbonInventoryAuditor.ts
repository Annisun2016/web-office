/**
 * 电子表格 (ET) 功能区控件与上下文菜单全量审计器
 * 对齐 docs/08b-et-ribbon-inventory.md (502 控件) 与 etentries.kuip (3642 条目)
 */

export interface IEtTabAuditInfo {
  tabId: string;
  tabTitle: string;
  groupCount: number;
  controlCount: number;
  isContextual: boolean;
}

export class EtRibbonInventoryAuditor {
  private static readonly TAB_STATISTICS: readonly IEtTabAuditInfo[] = [
    { tabId: "CT_Home", tabTitle: "开始", groupCount: 8, controlCount: 52, isContextual: false },
    { tabId: "CT_Insert", tabTitle: "插入", groupCount: 8, controlCount: 40, isContextual: false },
    { tabId: "CT_Layout", tabTitle: "页面布局", groupCount: 5, controlCount: 18, isContextual: false },
    { tabId: "CT_Formulas", tabTitle: "公式", groupCount: 6, controlCount: 24, isContextual: false },
    { tabId: "CT_Data", tabTitle: "数据", groupCount: 10, controlCount: 32, isContextual: false },
    { tabId: "CT_Review", tabTitle: "审阅", groupCount: 5, controlCount: 24, isContextual: false },
    { tabId: "CT_View", tabTitle: "视图", groupCount: 5, controlCount: 21, isContextual: false },
    { tabId: "CT_Tools", tabTitle: "工具", groupCount: 4, controlCount: 14, isContextual: false },
    { tabId: "CT_WorkSpace", tabTitle: "会员专享", groupCount: 7, controlCount: 21, isContextual: false },
    { tabId: "CT_Security", tabTitle: "安全", groupCount: 7, controlCount: 18, isContextual: false },
    { tabId: "CT_Proofread", tabTitle: "校对", groupCount: 4, controlCount: 9, isContextual: false },
    { tabId: "CT_DevelopTools", tabTitle: "开发工具", groupCount: 5, controlCount: 21, isContextual: false },
    { tabId: "CT_PivotTableOptions", tabTitle: "分析", groupCount: 9, controlCount: 26, isContextual: true },
    { tabId: "CT_PivotTableDesign", tabTitle: "设计", groupCount: 3, controlCount: 9, isContextual: true },
    { tabId: "CT_TableTool", tabTitle: "表格工具", groupCount: 4, controlCount: 14, isContextual: true },
    { tabId: "CT_SlicerOptions", tabTitle: "切片器选项", groupCount: 5, controlCount: 17, isContextual: true },
    { tabId: "CT_SparklineTools", tabTitle: "迷你图工具", groupCount: 5, controlCount: 17, isContextual: true },
    { tabId: "CT_DrawingTools", tabTitle: "绘图工具", groupCount: 6, controlCount: 17, isContextual: true },
    { tabId: "CT_TextTool", tabTitle: "文本工具", groupCount: 6, controlCount: 28, isContextual: true },
    { tabId: "CT_PictureTool", tabTitle: "图片工具", groupCount: 6, controlCount: 32, isContextual: true },
    { tabId: "CT_ChartTools", tabTitle: "图表工具", groupCount: 5, controlCount: 11, isContextual: true },
    { tabId: "CT_GraphicTool", tabTitle: "图形工具", groupCount: 6, controlCount: 16, isContextual: true },
    { tabId: "CT_EquationTools", tabTitle: "公式工具", groupCount: 3, controlCount: 16, isContextual: true },
    { tabId: "CT_PremiumServices", tabTitle: "增值服务", groupCount: 2, controlCount: 5, isContextual: true }
  ];

  public static getTotalControlCount(): number {
    return this.TAB_STATISTICS.reduce((acc, tab) => acc + tab.controlCount, 0);
  }

  public static getTabAudit(tabId: string): IEtTabAuditInfo | undefined {
    return this.TAB_STATISTICS.find((t) => t.tabId.toLowerCase() === tabId.toLowerCase());
  }

  public static getStandardTabs(): readonly IEtTabAuditInfo[] {
    return this.TAB_STATISTICS.filter((t) => !t.isContextual);
  }

  public static getContextualTabs(): readonly IEtTabAuditInfo[] {
    return this.TAB_STATISTICS.filter((t) => t.isContextual);
  }
}
