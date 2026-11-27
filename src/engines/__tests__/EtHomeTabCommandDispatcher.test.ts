import { describe, it, expect, beforeEach } from "vitest";
import { EtHomeTabCommandDispatcher, IEtSheetHomeContext } from "../EtHomeTabCommandDispatcher";
import { EtSparseMatrixEngine } from "../EtSparseMatrixEngine";
import { EtMergeCellMatrix } from "../EtMergeCellMatrix";

describe("EtHomeTabCommandDispatcher 开始选项卡派发测试 (12.1)", () => {
  let ctx: IEtSheetHomeContext;

  beforeEach(() => {
    ctx = {
      matrix: new EtSparseMatrixEngine(),
      mergeMatrix: new EtMergeCellMatrix(),
      cells: { A1: "100", A2: "200", B1: "11010519491231002X" },
      styles: {},
      selectedCoord: "A1",
      selectionCoords: ["A1"]
    };
  });

  it("应成功派发加粗、字号与背景颜色命令", () => {
    const boldHandled = EtHomeTabCommandDispatcher.dispatch(ctx, "boldinribbon");
    expect(boldHandled).toBe(true);
    expect(ctx.styles["A1"]?.bold).toBe(true);

    EtHomeTabCommandDispatcher.dispatch(ctx, "fontsize", "14");
    expect(ctx.styles["A1"]?.fontSizePt).toBe(14);

    EtHomeTabCommandDispatcher.dispatch(ctx, "fillcolor", "#FFCCCC");
    expect(ctx.styles["A1"]?.bgColor).toBe("#FFCCCC");
  });

  it("应成功派发合并居中命令", () => {
    ctx.selectionCoords = ["A1", "A2", "B1", "B2"];
    const merged = EtHomeTabCommandDispatcher.dispatch(ctx, "mergecenter");
    expect(merged).toBe(true);
    expect(ctx.styles["A1"]?.alignH).toBe("center");
    expect(ctx.mergeMatrix.isMasterCell(0, 0)).toBe(true);
  });

  it("应成功派发本土中文大写与身份证验证工具", () => {
    ctx.selectedCoord = "A1";
    ctx.selectionCoords = ["A1"];
    const rmbHandled = EtHomeTabCommandDispatcher.dispatch(ctx, "chinesecapital");
    expect(rmbHandled).toBe(true);
    expect(ctx.cells["A1"]).toBe("壹佰元整");

    ctx.selectedCoord = "B1";
    ctx.selectionCoords = ["B1"];
    const idHandled = EtHomeTabCommandDispatcher.dispatch(ctx, "idcardverify");
    expect(idHandled).toBe(true);
    expect(ctx.cells["B1"]).toContain("女");
    expect(ctx.cells["B1"]).toContain("岁");
  });
});
