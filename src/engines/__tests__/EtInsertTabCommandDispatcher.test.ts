import { describe, it, expect, beforeEach } from "vitest";
import { EtSparseMatrixEngine } from "../EtSparseMatrixEngine";
import { EtCellAtomVariety } from "../EtCellAtomVariety";
import { parseCellCoordString } from "../EtFormulaEvaluator";
import {
  EtInsertTabCommandDispatcher,
  IEtSheetInsertContext
} from "../EtInsertTabCommandDispatcher";

describe("EtInsertTabCommandDispatcher - CT_Insert 插入选项卡全量命令派发", () => {
  let ctx: IEtSheetInsertContext;

  beforeEach(() => {
    ctx = {
      matrix: new EtSparseMatrixEngine(),
      varietyStorage: new EtCellAtomVariety(),
      shapes: [],
      charts: [],
      pivotTables: [],
      tables: [],
      selectedCoord: "B2",
      selectionCoords: ["B2", "D10"],
      activeSheetName: "Sheet1"
    };
  });

  describe("表格组 (PivotTable, PivotChart, Table)", () => {
    it("正确创建数据透视表和透视图", () => {
      const res1 = EtInsertTabCommandDispatcher.dispatch(ctx, "PivotTableInsert");
      expect(res1).toBe(true);
      expect(ctx.pivotTables).toHaveLength(1);
      expect(ctx.pivotTables[0].sourceRange).toBe("B2:D10");
      expect(ctx.pivotTables[0].targetCoord).toBe("B2");

      const res2 = EtInsertTabCommandDispatcher.dispatch(ctx, "PivotChartWizardInInsertTab");
      expect(res2).toBe(true);
      expect(ctx.charts).toHaveLength(1);
      expect(ctx.charts[0].title).toBe("数据透视图");
    });

    it("正确创建原生结构化表格", () => {
      const res = EtInsertTabCommandDispatcher.dispatch(ctx, "InsertTable");
      expect(res).toBe(true);
      expect(ctx.tables).toHaveLength(1);
      expect(ctx.tables[0].range).toBe("B2:D10");
      expect(ctx.tables[0].hasHeaderRow).toBe(true);
    });
  });

  describe("常用对象组 (图片/截图/形状/图标/文本框/流程图/水印)", () => {
    it("正确插入图片与屏幕截图", () => {
      const r1 = EtInsertTabCommandDispatcher.dispatch(ctx, "Insert_InsertPictureFromFile", "demo.png");
      const r2 = EtInsertTabCommandDispatcher.dispatch(ctx, "InsertScreenGrab_MAC");
      expect(r1 && r2).toBe(true);
      expect(ctx.shapes).toHaveLength(2);
      expect(ctx.shapes[0].type).toBe("picture");
      expect(ctx.shapes[1].type).toBe("picture");
    });

    it("正确插入文本框、艺术字、形状与图标", () => {
      EtInsertTabCommandDispatcher.dispatch(ctx, "InsertTextbox", "说明文本");
      EtInsertTabCommandDispatcher.dispatch(ctx, "InsertWordArtInInsertTab", "标题特效");
      EtInsertTabCommandDispatcher.dispatch(ctx, "Shape", "矩形");
      EtInsertTabCommandDispatcher.dispatch(ctx, "onlineiconInsert", "财务图标");

      expect(ctx.shapes).toHaveLength(4);
      expect(ctx.shapes[0].type).toBe("textbox");
      expect(ctx.shapes[1].type).toBe("wordart");
      expect(ctx.shapes[2].type).toBe("rect");
      expect(ctx.shapes[3].type).toBe("icon");
    });

    it("正确设置水印和流程图/思维导图", () => {
      const rWater = EtInsertTabCommandDispatcher.dispatch(ctx, "EtWaterMarkMenu", "绝密材料");
      expect(rWater).toBe(true);
      expect(ctx.watermarkText).toBe("绝密材料");

      EtInsertTabCommandDispatcher.dispatch(ctx, "InsertProcessonFlow");
      EtInsertTabCommandDispatcher.dispatch(ctx, "InsertProcessonMind");
      expect(ctx.shapes).toHaveLength(2);
      expect(ctx.shapes[0].type).toBe("flowchart");
      expect(ctx.shapes[1].type).toBe("mindmap");
    });
  });

  describe("图表族与仪表盘", () => {
    it("正确派发柱形/折线/饼图/散点图/仪表盘", () => {
      EtInsertTabCommandDispatcher.dispatch(ctx, "ChartColumn");
      EtInsertTabCommandDispatcher.dispatch(ctx, "ChartLine");
      EtInsertTabCommandDispatcher.dispatch(ctx, "ChartPie");
      EtInsertTabCommandDispatcher.dispatch(ctx, "ChartScatter");
      EtInsertTabCommandDispatcher.dispatch(ctx, "DashBoardInInsertTab");

      expect(ctx.charts).toHaveLength(5);
      expect(ctx.charts[0].type).toBe("column");
      expect(ctx.charts[1].type).toBe("line");
      expect(ctx.charts[2].type).toBe("pie");
      expect(ctx.charts[3].type).toBe("scatter");
      expect(ctx.charts[4].type).toBe("dashboard");
    });
  });

  describe("迷你图、超链接、符号与多媒体", () => {
    it("正确创建迷你图与超链接", () => {
      const rSpark = EtInsertTabCommandDispatcher.dispatch(ctx, "RB_Sparks_02", "column");
      expect(rSpark).toBe(true);
      const coord = parseCellCoordString("B2")!;
      const spark = ctx.varietyStorage.getSparkline(coord.row, coord.col);
      expect(spark?.type).toBe("column");

      const rLink = EtInsertTabCommandDispatcher.dispatch(ctx, "InsertOrEditHyperlinkInInsertTab", "https://kdocs.cn");
      expect(rLink).toBe(true);
      const link = ctx.varietyStorage.getHyperlink(coord.row, coord.col);
      expect(link?.target).toBe("https://kdocs.cn");
    });

    it("正确插入公式/符号与音视频媒体", () => {
      const coord = parseCellCoordString("B2")!;
      EtInsertTabCommandDispatcher.dispatch(ctx, "EquationInsertGallery", "∫ f(x)dx");
      expect(ctx.matrix.getCell(coord.row, coord.col)?.value).toBe("∫ f(x)dx");

      EtInsertTabCommandDispatcher.dispatch(ctx, "DocerSymbol", "√");
      expect(ctx.matrix.getCell(coord.row, coord.col)?.value).toBe("√");

      EtInsertTabCommandDispatcher.dispatch(ctx, "InsertSound", "bgm.mp3");
      EtInsertTabCommandDispatcher.dispatch(ctx, "InsertMovie", "video.mp4");
      expect(ctx.shapes).toHaveLength(2);
    });

    it("正确处理附件和扩展控件", () => {
      const rApp = EtInsertTabCommandDispatcher.dispatch(ctx, "sp_Appendix_Pop", "spec.pdf");
      const rCam = EtInsertTabCommandDispatcher.dispatch(ctx, "CameraInInsertTab");
      expect(rApp && rCam).toBe(true);
      expect(ctx.shapes).toHaveLength(2);
    });
  });
});
