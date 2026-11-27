import { describe, expect, it } from "vitest";
import { evaluateFormulaCellWithAst } from "../EtFormulaEvaluator";
import {
  applyCommandToEtSpreadsheet,
  createInitialEtState,
  evaluateCellDisplayValue,
  getActiveWorksheet
} from "../EtSpreadsheetCanvas";
import { applyCommandToWppSlides, createInitialWppSlides } from "../WppPresentationCanvas";
import { transformPageTextNodesInPlace } from "../WriterDeepParityDispatch";

describe("P0 阶段破坏性缺陷止血与原版一致性专项回归", () => {
  it("P0-1: transformPageTextNodesInPlace 原地修改文本节点并完整保留嵌套 DOM 元素结构", () => {
    const fakeSpan = {
      nodeType: 1,
      tagName: "SPAN",
      childNodes: [{ nodeType: 3, nodeValue: "hello,world" }]
    };
    const fakeTable = {
      nodeType: 1,
      tagName: "TABLE",
      childNodes: [{ nodeType: 3, nodeValue: "cell1" }]
    };
    const fakeRoot = {
      childNodes: [fakeSpan, fakeTable]
    } as unknown as HTMLElement;

    transformPageTextNodesInPlace(fakeRoot, (txt) => txt.toUpperCase());
    expect(fakeSpan.childNodes[0].nodeValue).toBe("HELLO,WORLD");
    expect(fakeTable.childNodes[0].nodeValue).toBe("CELL1");
  });

  it("P0-3: ET 排序保持整行记录对应关系并自动重定位公式相对行引用", () => {
    const state = createInitialEtState();
    const sheet = getActiveWorksheet(state);
    sheet.cells = {
      A1: "区域", B1: "销量", C1: "双倍",
      A2: "华南", B2: "300", C2: "=B2*2",
      A3: "华东", B3: "100", C3: "=B3*2",
      A4: "华北", B4: "200", C4: "=B4*2"
    };
    state.selectedCoord = "B2";
    state.selectionEndCoord = "B4";
    applyCommandToEtSpreadsheet(state, "SortAscending");

    expect(sheet.cells.B2).toBe("100");
    expect(sheet.cells.A2).toBe("华东");
    expect(sheet.cells.C2).toBe("=B2*2");
    expect(evaluateCellDisplayValue("C2", sheet.cells, state)).toBe("200");

    expect(sheet.cells.B4).toBe("300");
    expect(sheet.cells.A4).toBe("华南");
    expect(sheet.cells.C4).toBe("=B4*2");
    expect(evaluateCellDisplayValue("C4", sheet.cells, state)).toBe("600");
  });

  it("P0-3: SUBTOTAL 严格区分 9 与 109（筛选隐藏 vs 手工隐藏）且自动忽略嵌套 SUBTOTAL", () => {
    const cells: Record<string, string> = {
      B2: "10",
      B3: "20",
      B4: "30",
      B5: "=SUBTOTAL(9,B2:B4)",
      B6: "=SUBTOTAL(9,B2:B5)",
      B7: "=SUBTOTAL(109,B2:B5)",
      A2: "甲", A3: "乙", A4: "",
      A5: "=SUBTOTAL(3,A2:A4)"
    };
    const filterHidden = new Set([2]);
    const manualHidden = new Set([3]);

    // B2 被筛选隐藏：9 与 109 均忽略 B2(10)，且 B6/B7 自动跳过嵌套的 B5(SUBTOTAL)
    // B3 被手工隐藏：9 仍计入 B3(20) -> 20+30=50；109 忽略 B3(20) -> 仅剩 B4(30)
    expect(
      evaluateFormulaCellWithAst("B6", cells, false, 0, undefined, undefined, {
        filterHiddenRows: filterHidden,
        manualHiddenRows: manualHidden
      })
    ).toBe("50");
    expect(
      evaluateFormulaCellWithAst("B7", cells, false, 0, undefined, undefined, {
        filterHiddenRows: filterHidden,
        manualHiddenRows: manualHidden
      })
    ).toBe("30");
    expect(evaluateFormulaCellWithAst("A5", cells)).toBe("2");
  });

  it("P0-4: RbClearFormula 将选区公式转为求值结果静态值；精确分布与贝塞尔函数无失真求值", () => {
    const state = createInitialEtState();
    const sheet = getActiveWorksheet(state);
    sheet.cells.D2 = "=15+25";
    state.selectedCoord = "D2";
    state.selectionEndCoord = "D2";
    applyCommandToEtSpreadsheet(state, "RbClearFormula");
    expect(sheet.cells.D2).toBe("40");

    const fnCells: Record<string, string> = {
      A1: "=BESSELJ(0,0)",
      A2: '=NUMBERVALUE("2,500.50%", ".", ",")',
      A3: '=ENCODEURL("电子表格")',
      A4: '=WEBSERVICE("http://localhost")'
    };
    expect(evaluateFormulaCellWithAst("A1", fnCells)).toBe("1");
    expect(evaluateFormulaCellWithAst("A2", fnCells)).toBe("25.005");
    expect(evaluateFormulaCellWithAst("A3", fnCells)).toBe("%E7%94%B5%E5%AD%90%E8%A1%A8%E6%A0%BC");
    expect(evaluateFormulaCellWithAst("A4", fnCells)).toBe("#N/A");
  });

  it("P0-5: WPP 上下文选项卡属性按钮不再误插新图层，幻灯片增删作用于真实列表", () => {
    const slides = createInitialWppSlides();
    const beforeLayers = slides[0].stageLayers?.length ?? 0;
    applyCommandToWppSlides(slides, 0, "PictureCrop");
    applyCommandToWppSlides(slides, 0, "TableStyleGallery");
    expect(slides[0].stageLayers?.length ?? 0).toBe(beforeLayers);

    const beforeCount = slides.length;
    const nextIdx = applyCommandToWppSlides(slides, 0, "NewSlide");
    expect(slides.length).toBe(beforeCount + 1);
    expect(nextIdx).toBe(1);
  });
});
