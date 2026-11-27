import { describe, it, expect } from "vitest";
import { EtPivotContextTabDispatcher, IEtPivotContextState } from "../EtPivotContextTabDispatcher";
import { EtTableToolTabDispatcher, IEtTableToolContext } from "../EtTableToolTabDispatcher";
import { EtSlicerOptionsTabDispatcher, IEtSlicerOptionsContext } from "../EtSlicerOptionsTabDispatcher";
import { EtSparklineToolsTabDispatcher, IEtSparklineToolsContext } from "../EtSparklineToolsTabDispatcher";
import { EtChartToolsTabDispatcher, IEtChartToolsContext } from "../EtChartToolsTabDispatcher";

describe("ET 数据可视化与透视上下文选项卡派发器 (13.1 ~ 13.5)", () => {
  it("13.1 正确覆盖 CT_PivotTableOptions 与 CT_PivotTableDesign (35 控件)", () => {
    const ctx: IEtPivotContextState = {
      pivotName: "数据透视表1",
      activeField: "区域",
      sourceRange: "A1:F100",
      isExpanded: true,
      isGrouped: false,
      showFieldList: true,
      showCollapseButtons: true,
      showFieldCaptions: true,
      showFilterButtons: true,
      showSubtotals: true,
      showGrandTotals: true,
      reportLayout: "compact",
      insertBlankRows: false,
      rowHeader: true,
      colHeader: true,
      bandedRows: false,
      bandedCols: false,
      styleName: "PivotStyleLight16",
      refreshCount: 0,
      connectedSlicers: [],
      isDeleted: false
    };

    EtPivotContextTabDispatcher.dispatch(ctx, "PivotTableName", "销售透视表");
    EtPivotContextTabDispatcher.dispatch(ctx, "PTGroup");
    EtPivotContextTabDispatcher.dispatch(ctx, "PTRefresh");
    EtPivotContextTabDispatcher.dispatch(ctx, "ReportLayout", "tabular");
    EtPivotContextTabDispatcher.dispatch(ctx, "PivotBandedRows");
    EtPivotContextTabDispatcher.dispatch(ctx, "PivotTableStyleGallery", "PivotStyleDark2");

    expect(ctx.pivotName).toBe("销售透视表");
    expect(ctx.isGrouped).toBe(true);
    expect(ctx.refreshCount).toBe(1);
    expect(ctx.reportLayout).toBe("tabular");
    expect(ctx.bandedRows).toBe(true);
    expect(ctx.styleName).toBe("PivotStyleDark2");
  });

  it("13.2 正确覆盖 CT_TableTool 表格工具 (14 控件)", () => {
    const ctx: IEtTableToolContext = {
      tableName: "表1",
      tableRange: "A1:E20",
      isConvertedToRange: false,
      headerRow: true,
      totalRow: false,
      firstColumn: false,
      lastColumn: false,
      bandedRows: true,
      bandedColumns: false,
      styleName: "TableStyleMedium2",
      slicersInserted: []
    };

    EtTableToolTabDispatcher.dispatch(ctx, "TableName", "订单明细表");
    EtTableToolTabDispatcher.dispatch(ctx, "ResizeTable", "A1:G50");
    EtTableToolTabDispatcher.dispatch(ctx, "TotalRow");
    EtTableToolTabDispatcher.dispatch(ctx, "InsertSlicer", "状态");
    EtTableToolTabDispatcher.dispatch(ctx, "ConvertToRange");

    expect(ctx.tableName).toBe("订单明细表");
    expect(ctx.tableRange).toBe("A1:G50");
    expect(ctx.totalRow).toBe(true);
    expect(ctx.slicersInserted).toContain("状态");
    expect(ctx.isConvertedToRange).toBe(true);
  });

  it("13.3 正确覆盖 CT_SlicerOptions 切片器工具 (17 控件)", () => {
    const ctx: IEtSlicerOptionsContext = {
      caption: "省份",
      connectedReports: [],
      styleName: "SlicerStyleLight1",
      columns: 1,
      itemHeightPx: 24,
      itemWidthPx: 120,
      shapeHeightPx: 180,
      shapeWidthPx: 160,
      zIndex: 1,
      isGrouped: false
    };

    EtSlicerOptionsTabDispatcher.dispatch(ctx, "ChangeSlicerCaption", "销售大区");
    EtSlicerOptionsTabDispatcher.dispatch(ctx, "SlicerColumn", "3");
    EtSlicerOptionsTabDispatcher.dispatch(ctx, "Slicer_sp_BringForward");
    EtSlicerOptionsTabDispatcher.dispatch(ctx, "SlicerReportConnection", "PivotTable1");

    expect(ctx.caption).toBe("销售大区");
    expect(ctx.columns).toBe(3);
    expect(ctx.zIndex).toBe(2);
    expect(ctx.connectedReports).toContain("PivotTable1");
  });

  it("13.4 正确覆盖 CT_SparklineTools 迷你图工具 (17 控件)", () => {
    const ctx: IEtSparklineToolsContext = {
      dataRange: "B2:M2",
      kind: "line",
      highPoint: false,
      lowPoint: false,
      negativePoint: false,
      firstPoint: false,
      lastPoint: false,
      markers: false,
      styleName: "SparklineStyleAccent1",
      seriesColor: "#2563EB",
      markerColor: "#DC2626",
      showAxis: false,
      isGrouped: false,
      isCleared: false
    };

    EtSparklineToolsTabDispatcher.dispatch(ctx, "ConvertToColumn");
    EtSparklineToolsTabDispatcher.dispatch(ctx, "HighPoint");
    EtSparklineToolsTabDispatcher.dispatch(ctx, "NegativePoint");
    EtSparklineToolsTabDispatcher.dispatch(ctx, "SparkAxis");
    EtSparklineToolsTabDispatcher.dispatch(ctx, "GroupSparkline");

    expect(ctx.kind).toBe("column");
    expect(ctx.highPoint).toBe(true);
    expect(ctx.negativePoint).toBe(true);
    expect(ctx.showAxis).toBe(true);
    expect(ctx.isGrouped).toBe(true);
  });

  it("13.5 正确覆盖 CT_ChartTools 图表工具 (11 控件)", () => {
    const ctx: IEtChartToolsContext = {
      chartType: "column",
      dataSourceRange: "A1:D10",
      rowColSwitched: false,
      quickLayoutId: "Layout1",
      styleId: "Style1",
      elements: [],
      targetSheetName: "Sheet1",
      selectedElement: "PlotArea",
      isStyleReset: false
    };

    EtChartToolsTabDispatcher.dispatch(ctx, "AddChartElements", "Trendline");
    EtChartToolsTabDispatcher.dispatch(ctx, "SwitchRowCol");
    EtChartToolsTabDispatcher.dispatch(ctx, "ChangeChartTypeInChartToolTab", "pie");
    EtChartToolsTabDispatcher.dispatch(ctx, "rbMoveChart", "图表汇总页");
    EtChartToolsTabDispatcher.dispatch(ctx, "ResetToFitStyleInChartToolTab");

    expect(ctx.elements).toContain("Trendline");
    expect(ctx.rowColSwitched).toBe(true);
    expect(ctx.chartType).toBe("pie");
    expect(ctx.targetSheetName).toBe("图表汇总页");
    expect(ctx.isStyleReset).toBe(true);
  });
});
