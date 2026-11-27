import { describe, expect, it, vi } from "vitest";
import {
  applyCommandToEtSpreadsheet,
  createInitialEtState,
  evaluateCellDisplayValue,
  getActiveWorksheet
} from "../EtSpreadsheetCanvas";
import { handleWriterExtendedShortcut } from "../WriterShortcuts";
import { applyDirectionalBordersToSelection } from "../EtWorksheetActions";

function createMockKeyEvent(key: string, code: string, isShift: boolean): KeyboardEvent {
  return {
    key,
    code,
    ctrlKey: true,
    metaKey: true,
    shiftKey: isShift,
    altKey: false,
    target: null,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn()
  } as unknown as KeyboardEvent;
}

describe("文字文档与表格交互指令原版一致性校验", () => {
  it("Writer 快捷键对齐：Ctrl+D 唤起字体对话框 (Font)，Ctrl+Shift+F5 插入书签", () => {
    const triggered: string[] = [];
    const dispatch = {
      triggerCommand: (cmdId: string): boolean => {
        triggered.push(cmdId);
        return true;
      }
    };
    expect(handleWriterExtendedShortcut(createMockKeyEvent("d", "KeyD", false), dispatch)).toBe(true);
    expect(triggered).toContain("Font");
    expect(handleWriterExtendedShortcut(createMockKeyEvent("F5", "F5", true), dispatch)).toBe(true);
    expect(triggered).toContain("m_rbInsertBookmark");
  });

  it("ET 边框历史拼写兼容：原版 KUI 的 ButtomBorder 仅设置下框线而非全框线", () => {
    const state = createInitialEtState();
    const sheet = getActiveWorksheet(state);
    applyDirectionalBordersToSelection(sheet, 2, 3, 1, 2, "buttomborder");
    expect(sheet.styles.B2?.borderTop).toBeUndefined();
    expect(sheet.styles.B3?.borderBottom).toBe("1px solid #1f2329");
  });

  it("ET 合并单元格全套模式：清理被覆盖子格、拆分填充、合并相同格、合并内容", () => {
    const state = createInitialEtState();
    const sheet = getActiveWorksheet(state);
    sheet.cells.G1 = "100";
    sheet.cells.G2 = "200";
    sheet.cells.G3 = "=SUM(G1:G2)";
    state.selectedCoord = "G1";
    state.selectionEndCoord = "G2";
    applyCommandToEtSpreadsheet(state, "RbMergeCenter");
    expect(sheet.cells.G2).toBeUndefined();
    expect(evaluateCellDisplayValue("G3", sheet.cells, state)).toBe("100");

    applyCommandToEtSpreadsheet(state, "UnMergeFill");
    state.selectedCoord = "G1";
    state.selectionEndCoord = "G2";
    applyCommandToEtSpreadsheet(state, "RbMergeCenter");
    state.selectedCoord = "G1";
    state.selectionEndCoord = "G2";
    applyCommandToEtSpreadsheet(state, "UnMergeFill");
    expect(sheet.cells.G2).toBe("100");

    sheet.cells.H1 = "华东";
    sheet.cells.H2 = "华东";
    sheet.cells.H3 = "华南";
    state.selectedCoord = "H1";
    state.selectionEndCoord = "H3";
    applyCommandToEtSpreadsheet(state, "MergeSame");
    expect(sheet.merges?.H1).toEqual({ rowSpan: 2, colSpan: 1 });

    sheet.cells.I1 = "2026年";
    sheet.cells.I2 = "第四季度";
    state.selectedCoord = "I1";
    state.selectionEndCoord = "I2";
    applyCommandToEtSpreadsheet(state, "MergeContent");
    expect(sheet.cells.I1).toBe("2026年 第四季度");
  });
});

describe("电子表格行列位移与公式引擎原版一致性校验", () => {
  it("ET 插入/删除整行整列时自动重定位全表公式引用与合并区域", () => {
    const state = createInitialEtState();
    const sheet = getActiveWorksheet(state);
    expect(sheet.cells.B6).toBe("=SUM(B2:B5)");
    state.selectedCoord = "B3";
    state.selectionEndCoord = "B3";
    applyCommandToEtSpreadsheet(state, "InsertRowsUp");
    expect(sheet.cells.B7).toBe("=SUM(B2:B6)");
    expect(evaluateCellDisplayValue("B7", sheet.cells, state)).toBe("56426");
  });

  it("ET 公式引擎：支持后缀百分号 %、3D 跨表连续切片、动态数组溢出与 #SPILL! 阻塞及 A1#", () => {
    const state = createInitialEtState();
    state.sheets = [
      { sheetName: "Jan", cells: { B2: "100", B3: "200" }, styles: {} },
      { sheetName: "Feb", cells: { B2: "300", B3: "400" }, styles: {} },
      {
        sheetName: "Summary",
        cells: {
          A1: "50",
          A2: "=A1%",
          A3: "=(20+30)%",
          B1: "=SUM(Jan:Feb!B2:B3)",
          D1: "=SEQUENCE(3,1,10,10)",
          E1: "=SUM(D1#)",
          F1: "=SEQUENCE(2,1)",
          F2: "阻塞内容"
        },
        styles: {}
      }
    ];
    state.activeSheetIndex = 2;
    const summarySheet = getActiveWorksheet(state);
    expect(evaluateCellDisplayValue("A2", summarySheet.cells, state)).toBe("0.5");
    expect(evaluateCellDisplayValue("A3", summarySheet.cells, state)).toBe("0.5");
    expect(evaluateCellDisplayValue("B1", summarySheet.cells, state)).toBe("1000");
    expect(evaluateCellDisplayValue("D2", summarySheet.cells, state)).toBe("20");
    expect(evaluateCellDisplayValue("D3", summarySheet.cells, state)).toBe("30");
    expect(evaluateCellDisplayValue("E1", summarySheet.cells, state)).toBe("60");
    expect(evaluateCellDisplayValue("F1", summarySheet.cells, state)).toBe("#SPILL!");
  });
});
