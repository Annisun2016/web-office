export interface CellFormulaNode {
  coord: string; // 如 "C1"
  formula: string; // 如 "= A1 + B1" 或 "= SUM(A1:A3)"
  dependencies: string[];
  evaluatedValue: number | string;
  hasError?: boolean;
}

export class WriterTableFormulaDependencyEngine {
  public static colLabelToIndex(colStr: string): number {
    let index = 0;
    const up = colStr.toUpperCase();
    for (let i = 0; i < up.length; i++) {
      index = index * 26 + (up.charCodeAt(i) - 64);
    }
    return index - 1;
  }

  public static parseCoord(coord: string): { row: number; col: number } | null {
    const match = coord.trim().toUpperCase().match(/^([A-Z]+)(\d+)$/);
    if (!match) return null;
    const col = WriterTableFormulaDependencyEngine.colLabelToIndex(match[1]);
    const row = parseInt(match[2], 10) - 1;
    return { row, col };
  }

  public static expandRange(startCoord: string, endCoord: string): string[] {
    const start = WriterTableFormulaDependencyEngine.parseCoord(startCoord);
    const end = WriterTableFormulaDependencyEngine.parseCoord(endCoord);
    if (!start || !end) return [];

    const minR = Math.min(start.row, end.row);
    const maxR = Math.max(start.row, end.row);
    const minC = Math.min(start.col, end.col);
    const maxC = Math.max(start.col, end.col);

    const result: string[] = [];
    for (let r = minR; r <= maxR; r++) {
      for (let c = minC; c <= maxC; c++) {
        const colLetter = String.fromCharCode(65 + c);
        result.push(`${colLetter}${r + 1}`);
      }
    }
    return result;
  }

  public static extractDependencies(formula: string): string[] {
    const deps = new Set<string>();
    // 匹配范围引用 A1:B3
    const rangeRegex = /([A-Z]+\d+):([A-Z]+\d+)/gi;
    let rMatch: RegExpExecArray | null;
    while ((rMatch = rangeRegex.exec(formula)) !== null) {
      const expanded = WriterTableFormulaDependencyEngine.expandRange(rMatch[1], rMatch[2]);
      expanded.forEach((c) => deps.add(c));
    }

    // 匹配单独单元格引用
    const cellRegex = /\b([A-Z]+\d+)\b/gi;
    let cMatch: RegExpExecArray | null;
    while ((cMatch = cellRegex.exec(formula)) !== null) {
      deps.add(cMatch[1].toUpperCase());
    }
    return Array.from(deps);
  }

  private static evaluateExpression(
    expr: string,
    cellValues: ReadonlyMap<string, number>
  ): number {
    // 替换 SUM(A1:A3)
    let processed = expr.replace(/SUM\(([^)]+)\)/gi, (_m, inner) => {
      const coords = inner.includes(":")
        ? WriterTableFormulaDependencyEngine.expandRange(...(inner.split(":") as [string, string]))
        : [inner.trim()];
      const sum = coords.reduce((acc: number, c: string) => acc + (cellValues.get(c.toUpperCase()) || 0), 0);
      return String(sum);
    });

    // 替换单个坐标
    processed = processed.replace(/\b([A-Z]+\d+)\b/gi, (_m, coord) => {
      const v = cellValues.get(coord.toUpperCase()) || 0;
      return String(v);
    });

    // 替换去除等号
    const cleanMath = processed.replace(/^=/, "").trim();
    try {
      const fn = new Function(`return (${cleanMath});`);
      const res = Number(fn());
      return isNaN(res) ? 0 : Math.round(res * 100) / 100;
    } catch {
      return 0;
    }
  }

  public static recalculateGraph(
    rawGrid: Map<string, string>,
    formulaCells: Map<string, string>
  ): Map<string, CellFormulaNode> {
    const nodeMap = new Map<string, CellFormulaNode>();
    const cellValues = new Map<string, number>();

    for (const [k, v] of rawGrid.entries()) {
      const num = Number(v.replace(/[¥$,\s%]/g, ""));
      cellValues.set(k.toUpperCase(), isNaN(num) ? 0 : num);
    }

    for (const [coord, form] of formulaCells.entries()) {
      const upCoord = coord.toUpperCase();
      const deps = WriterTableFormulaDependencyEngine.extractDependencies(form);
      nodeMap.set(upCoord, {
        coord: upCoord,
        formula: form,
        dependencies: deps,
        evaluatedValue: 0
      });
    }

    // 拓扑排序更新
    for (const [coord, node] of nodeMap.entries()) {
      if (node.dependencies.includes(coord)) {
        node.hasError = true;
        node.evaluatedValue = "#CIRCULAR!";
        continue;
      }
      const val = WriterTableFormulaDependencyEngine.evaluateExpression(node.formula, cellValues);
      node.evaluatedValue = val;
      cellValues.set(coord, val);
    }

    return nodeMap;
  }
}
