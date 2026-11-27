import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  apply9GridCellAlignment,
  applyDiagonalCellHeader,
  applyExtendedTableToolCommand,
  evaluateTableFormula,
  splitTableCellIntoGrid
} from "../WriterTableToolsDialogs";

describe("WriterBatch3Tables - 表格公式与快速计算纯函数测试", () => {
  const sampleMatrix: readonly (readonly string[])[] = [
    ["10", "20", "30"],
    ["40", "50", "60"],
    ["", "", ""]
  ];

  it("SUM(ABOVE) 与 SUM(LEFT) 准确求和并支持格式化", () => {
    const sumAbove = evaluateTableFormula("=SUM(ABOVE)", sampleMatrix, 2, 0);
    expect(sumAbove).toBe("50");

    const sumLeft = evaluateTableFormula("=SUM(LEFT)", sampleMatrix, 1, 2);
    expect(sumLeft).toBe("90");

    const sumFormatted = evaluateTableFormula("=SUM(ABOVE)", sampleMatrix, 2, 1, "#,##0.00");
    expect(sumFormatted).toBe("70.00");
  });

  it("AVERAGE(ABOVE), MAX(LEFT), MIN(ABOVE) 准确聚合", () => {
    const avgVal = evaluateTableFormula("=AVERAGE(ABOVE)", sampleMatrix, 2, 1);
    expect(avgVal).toBe("35");

    const maxVal = evaluateTableFormula("=MAX(LEFT)", sampleMatrix, 0, 2);
    expect(maxVal).toBe("20");

    const minVal = evaluateTableFormula("=MIN(ABOVE)", sampleMatrix, 2, 0);
    expect(minVal).toBe("10");
  });
});

describe("WriterBatch3Tables - COUNT, PRODUCT 与通用表达式计算", () => {
  const sampleMatrix: readonly (readonly string[])[] = [
    ["2", "3", "4"],
    ["5", "6", "7"],
    ["", "", ""]
  ];

  it("COUNT 与 PRODUCT 乘积与计数统计", () => {
    const countVal = evaluateTableFormula("=COUNT(ABOVE)", sampleMatrix, 2, 0);
    expect(countVal).toBe("2");

    const productVal = evaluateTableFormula("=PRODUCT(ABOVE)", sampleMatrix, 2, 1);
    expect(productVal).toBe("18");
  });

  it("支持标准四则混合运算表达式解析", () => {
    const calcVal = evaluateTableFormula("= 12.5 * 2 + 15 / 3", sampleMatrix, 0, 0);
    expect(calcVal).toBe("30");

    const invalidVal = evaluateTableFormula("= INVALID(XYZ)", sampleMatrix, 0, 0);
    expect(invalidVal).toBe("0");
  });
});

describe("WriterBatch3Tables - 单元格拆分、9宫格对齐与斜线表头", () => {
  class MockCell {
    public tagName = "td";
    public style: Record<string, string> = {};
    public colSpan = 1;
    public rowSpan = 1;
    public innerHTML = "内容";
    public parentElement: MockRow | null = null;

    public closest(selector: string): MockTable | null {
      if (selector === "table") return this.parentElement?.parentElement ?? null;
      return null;
    }

    public after(newCell: MockCell): void {
      if (!this.parentElement) return;
      const idx = this.parentElement.cells.indexOf(this);
      newCell.parentElement = this.parentElement;
      this.parentElement.cells.splice(idx + 1, 0, newCell);
    }
  }

  class MockRow {
    public rowIndex = 0;
    public cells: MockCell[] = [];
    public parentElement: MockTable | null = null;

    public appendChild(cell: MockCell): void {
      cell.parentElement = this;
      this.cells.push(cell);
    }
  }

  class MockTable {
    public rows: MockRow[] = [];
  }

  beforeEach(() => {
    vi.stubGlobal("document", {
      createElement: (tag: string) => {
        if (tag === "td" || tag === "th") return new MockCell();
        if (tag === "tr") return new MockRow();
        return new MockCell();
      },
      getElementById: (_id: string) => null,
      body: {
        appendChild: (_el: unknown) => {}
      }
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("splitTableCellIntoGrid 将单元格水平拆分为 2 列", () => {
    const table = new MockTable();
    const row = new MockRow();
    row.parentElement = table;
    table.rows.push(row);

    const cell = new MockCell();
    cell.style.width = "100px";
    row.appendChild(cell);

    const outCells = splitTableCellIntoGrid(cell as unknown as HTMLTableCellElement, 2, 1);
    expect(outCells.length).toBe(2);
    expect(row.cells.length).toBe(2);
    expect(cell.style.width).toBe("50.0px");
    expect(outCells[1].style.width).toBe("50.0px");
  });

  it("apply9GridCellAlignment 准确设置垂直与水平组合对齐", () => {
    const cell = new MockCell();
    expect(apply9GridCellAlignment(cell as unknown as HTMLTableCellElement, "topleft")).toBe(true);
    expect(cell.style.verticalAlign).toBe("top");
    expect(cell.style.textAlign).toBe("left");

    expect(apply9GridCellAlignment(cell as unknown as HTMLTableCellElement, "middleright")).toBe(true);
    expect(cell.style.verticalAlign).toBe("middle");
    expect(cell.style.textAlign).toBe("right");

    expect(apply9GridCellAlignment(cell as unknown as HTMLTableCellElement, "bottomcenter")).toBe(true);
    expect(cell.style.verticalAlign).toBe("bottom");
    expect(cell.style.textAlign).toBe("center");
  });

  it("applyDiagonalCellHeader 渲染复合斜线表头与背景渐变", () => {
    const cell = new MockCell();
    applyDiagonalCellHeader(cell as unknown as HTMLTableCellElement, "single", "指标", "", "类别");
    expect(cell.style.background).toContain("linear-gradient");
    expect(cell.innerHTML).toContain("指标");
    expect(cell.innerHTML).toContain("类别");

    applyDiagonalCellHeader(cell as unknown as HTMLTableCellElement, "double", "项目", "标准", "分类");
    expect(cell.innerHTML).toContain("标准");
  });

  it("applyExtendedTableToolCommand 分发 9 宫格与斜线表头命令", () => {
    const table = new MockTable();
    const row = new MockRow();
    row.parentElement = table;
    table.rows.push(row);

    const cell = new MockCell();
    row.appendChild(cell);
    const pageEl = new MockCell() as unknown as HTMLElement;

    const handledAlign = applyExtendedTableToolCommand(pageEl, cell as unknown as HTMLTableCellElement, "cellaligntopcenter");
    expect(handledAlign).toBe(true);
    expect(cell.style.verticalAlign).toBe("top");
    expect(cell.style.textAlign).toBe("center");

    const handledDiag = applyExtendedTableToolCommand(pageEl, cell as unknown as HTMLTableCellElement, "insertmutidiagonalcell");
    expect(handledDiag).toBe(true);
    expect(cell.style.background).toContain("linear-gradient");
  });
});
