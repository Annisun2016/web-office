import { describe, it, expect, beforeEach } from "vitest";
import { EtSparseMatrixEngine } from "../EtSparseMatrixEngine";
import { EtFormulaDependencyDag } from "../EtFormulaDependencyDag";
import { parseCellCoordString } from "../EtFormulaEvaluator";
import {
  EtFormulasTabCommandDispatcher,
  IEtSheetFormulasContext
} from "../EtFormulasTabCommandDispatcher";

describe("EtFormulasTabCommandDispatcher - CT_Formulas 公式选项卡全量命令派发", () => {
  let ctx: IEtSheetFormulasContext;

  beforeEach(() => {
    ctx = {
      matrix: new EtSparseMatrixEngine(),
      dag: new EtFormulaDependencyDag(),
      names: new Map(),
      selectedCoord: "C3",
      selectionCoords: ["C3", "C10"],
      showFormulas: false,
      calcMode: "auto",
      tracedArrows: [],
      errorCheckList: [],
      recalculatedSheetsCount: 0
    };
  });

  describe("函数插入与常用函数分类库", () => {
    it("正确插入自动求和与指定公式", () => {
      EtFormulasTabCommandDispatcher.dispatch(ctx, "sp_AutoSum_01");
      const coord = parseCellCoordString("C3")!;
      expect(ctx.matrix.getCell(coord.row, coord.col)?.formula).toBe("=SUM(C3:C10)");

      EtFormulasTabCommandDispatcher.dispatch(ctx, "FunctionInFormulasTab", "=AVERAGE(A1:A5)");
      expect(ctx.matrix.getCell(coord.row, coord.col)?.formula).toBe("=AVERAGE(A1:A5)");
    });

    it("正确派发各个专业函数库与AI便捷公式", () => {
      const coord = parseCellCoordString("C3")!;
      EtFormulasTabCommandDispatcher.dispatch(ctx, "FuncCatFinancial");
      expect(ctx.matrix.getCell(coord.row, coord.col)?.formula).toContain("PMT");

      EtFormulasTabCommandDispatcher.dispatch(ctx, "FuncCatLogical");
      expect(ctx.matrix.getCell(coord.row, coord.col)?.formula).toContain("IF");

      EtFormulasTabCommandDispatcher.dispatch(ctx, "FuncCatText");
      expect(ctx.matrix.getCell(coord.row, coord.col)?.formula).toContain("CONCATENATE");

      EtFormulasTabCommandDispatcher.dispatch(ctx, "FuncCatDateAndTime");
      expect(ctx.matrix.getCell(coord.row, coord.col)?.formula).toContain("TODAY");

      EtFormulasTabCommandDispatcher.dispatch(ctx, "FuncCatLookupAndReference");
      expect(ctx.matrix.getCell(coord.row, coord.col)?.formula).toContain("VLOOKUP");

      EtFormulasTabCommandDispatcher.dispatch(ctx, "FuncCatMathAndTrig");
      expect(ctx.matrix.getCell(coord.row, coord.col)?.formula).toContain("ROUND");

      EtFormulasTabCommandDispatcher.dispatch(ctx, "RB_AI_Formula");
      expect(ctx.matrix.getCell(coord.row, coord.col)?.formula).toContain("XLOOKUP");
    });
  });

  describe("名称管理器 (Name_Manager, rNameCreate, rNamePaste)", () => {
    it("正确创建与粘贴定义名称", () => {
      EtFormulasTabCommandDispatcher.dispatch(ctx, "rNameCreate", "TotalRevenue = $D$10");
      expect(ctx.names.get("TotalRevenue")).toBe("$D$10");

      EtFormulasTabCommandDispatcher.dispatch(ctx, "rNamePaste");
      const coord = parseCellCoordString("C3")!;
      expect(ctx.matrix.getCell(coord.row, coord.col)?.value).toBe("TotalRevenue");
    });
  });

  describe("公式审核 (ShowPrecedents, ShowDependents, ShowFormulas, ClearArrow, Evaluate, ErrorCheck)", () => {
    it("正确追踪前导引用与从属引用", () => {
      ctx.dag.setDependencies("C3", ["A1", "B2"]);
      ctx.dag.setDependencies("D4", ["C3"]);

      EtFormulasTabCommandDispatcher.dispatch(ctx, "rShowPrecedents");
      expect(ctx.tracedArrows).toHaveLength(2);
      expect(ctx.tracedArrows[0].type).toBe("precedent");

      EtFormulasTabCommandDispatcher.dispatch(ctx, "rShowDependents");
      expect(ctx.tracedArrows).toHaveLength(3);
      expect(ctx.tracedArrows[2].type).toBe("dependent");

      EtFormulasTabCommandDispatcher.dispatch(ctx, "ClearArrow");
      expect(ctx.tracedArrows).toHaveLength(0);
    });

    it("正确切换显示公式与公式求值", () => {
      expect(ctx.showFormulas).toBe(false);
      EtFormulasTabCommandDispatcher.dispatch(ctx, "ShowFormulas");
      expect(ctx.showFormulas).toBe(true);

      EtFormulasTabCommandDispatcher.dispatch(ctx, "rEvaluateFormula");
      expect(ctx.lastEvaluatedResult).toBe("128.5");
    });

    it("正确检查公式错误", () => {
      const coord = parseCellCoordString("C3")!;
      ctx.matrix.setCell(coord.row, coord.col, {
        value: "#DIV/0!",
        formula: "=10/0 #DIV/0!"
      });
      EtFormulasTabCommandDispatcher.dispatch(ctx, "TabBarErrorCheck");
      expect(ctx.errorCheckList).toHaveLength(1);
      expect(ctx.errorCheckList[0].errorMessage).toContain("错误标记");
    });
  });

  describe("计算控制 (Calculate_Options, rRecalculateBook, rCalculateSheet)", () => {
    it("正确切换自动/手动计算与触发重算", () => {
      EtFormulasTabCommandDispatcher.dispatch(ctx, "Calculate_Options", "manual");
      expect(ctx.calcMode).toBe("manual");

      EtFormulasTabCommandDispatcher.dispatch(ctx, "rRecalculateBook");
      EtFormulasTabCommandDispatcher.dispatch(ctx, "rCalculateSheet");
      expect(ctx.recalculatedSheetsCount).toBe(2);
    });
  });
});
