export interface CellFormulaNode {
  coord: string;
  formula: string;
  dependencies: string[];
  evaluatedValue: number | string;
  hasError?: boolean;
}

interface ArithmeticParserState {
  readonly source: string;
  pos: number;
}

function indexToColLabel(colIndex: number): string {
  let rem = colIndex + 1;
  let label = "";
  while (rem > 0) {
    const mod = (rem - 1) % 26;
    label = String.fromCharCode(65 + mod) + label;
    rem = Math.floor((rem - 1) / 26);
  }
  return label;
}

function skipWhitespace(state: ArithmeticParserState): void {
  while (state.pos < state.source.length && /\s/.test(state.source[state.pos])) {
    state.pos += 1;
  }
}

function parseArithmeticExpression(state: ArithmeticParserState): number {
  let value = parseArithmeticTerm(state);
  while (true) {
    skipWhitespace(state);
    const ch = state.source[state.pos];
    if (ch !== "+" && ch !== "-") break;
    state.pos += 1;
    const right = parseArithmeticTerm(state);
    value = ch === "+" ? value + right : value - right;
  }
  return value;
}

function parseArithmeticTerm(state: ArithmeticParserState): number {
  let value = parseArithmeticFactor(state);
  while (true) {
    skipWhitespace(state);
    const ch = state.source[state.pos];
    if (ch !== "*" && ch !== "/") break;
    state.pos += 1;
    const right = parseArithmeticFactor(state);
    if (ch === "/") {
      value = right === 0 ? 0 : value / right;
    } else {
      value *= right;
    }
  }
  return value;
}

function parseArithmeticFactor(state: ArithmeticParserState): number {
  skipWhitespace(state);
  const ch = state.source[state.pos];
  if (ch === "+") {
    state.pos += 1;
    return parseArithmeticFactor(state);
  }
  if (ch === "-") {
    state.pos += 1;
    return -parseArithmeticFactor(state);
  }
  if (ch === "(") {
    state.pos += 1;
    const inner = parseArithmeticExpression(state);
    skipWhitespace(state);
    if (state.source[state.pos] === ")") state.pos += 1;
    return inner;
  }
  const rest = state.source.slice(state.pos);
  const numMatch = rest.match(/^\d+(?:\.\d+)?/);
  if (!numMatch) {
    throw new Error(`Invalid token in formula at position ${state.pos}`);
  }
  state.pos += numMatch[0].length;
  return Number(numMatch[0]);
}

function evaluateSafeArithmetic(expr: string): number {
  const cleaned = expr.replace(/^=/, "").trim();
  if (!cleaned) return 0;
  try {
    const parserState: ArithmeticParserState = { source: cleaned, pos: 0 };
    const result = parseArithmeticExpression(parserState);
    skipWhitespace(parserState);
    if (parserState.pos < cleaned.length || !Number.isFinite(result)) return 0;
    return Math.round(result * 100) / 100;
  } catch (err: unknown) {
    console.warn("Writer table formula evaluation fallback:", err);
    return 0;
  }
}

function collectAggregateValues(
  innerArgs: string,
  cellValues: ReadonlyMap<string, number>
): number[] {
  const values: number[] = [];
  for (const part of innerArgs.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    if (trimmed.includes(":")) {
      const [startRef, endRef] = trimmed.split(":");
      for (const coord of WriterTableFormulaDependencyEngine.expandRange(startRef, endRef)) {
        values.push(cellValues.get(coord.toUpperCase()) ?? 0);
      }
    } else if (/^[A-Z]+\d+$/i.test(trimmed)) {
      values.push(cellValues.get(trimmed.toUpperCase()) ?? 0);
    } else {
      const literalNum = Number(trimmed);
      if (Number.isFinite(literalNum)) values.push(literalNum);
    }
  }
  return values;
}

function computeAggregateFunction(fnName: string, values: readonly number[]): number {
  if (values.length === 0) return 0;
  const upperFn = fnName.toUpperCase();
  if (upperFn === "SUM") return values.reduce((acc, item) => acc + item, 0);
  if (upperFn === "PRODUCT") return values.reduce((acc, item) => acc * item, 1);
  if (upperFn === "AVERAGE") return values.reduce((acc, item) => acc + item, 0) / values.length;
  if (upperFn === "MAX") return Math.max(...values);
  if (upperFn === "MIN") return Math.min(...values);
  return values.length;
}

function evaluateScalarMathFunctionsInExpr(expr: string): string {
  return expr.replace(/\b(ABS|INT|ROUND)\(([^()]+)\)/gi, (_match, fnName: string, inner: string) => {
    const upper = fnName.toUpperCase();
    const parts = inner.split(",").map((part) => evaluateSafeArithmetic(part.trim()));
    const first = parts[0] ?? 0;
    if (upper === "ABS") return String(Math.abs(first));
    if (upper === "INT") return String(Math.floor(first));
    const digits = Math.max(-6, Math.min(10, Math.trunc(parts[1] ?? 0)));
    const factor = 10 ** digits;
    return String(Math.round(first * factor) / factor);
  });
}

function buildTopologicalOrder(nodeMap: ReadonlyMap<string, CellFormulaNode>): {
  ordered: string[];
  cyclic: Set<string>;
} {
  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const coord of nodeMap.keys()) {
    inDegree.set(coord, 0);
    dependents.set(coord, []);
  }
  for (const [coord, node] of nodeMap.entries()) {
    const uniqueDeps = new Set(node.dependencies.filter((dep) => nodeMap.has(dep)));
    inDegree.set(coord, uniqueDeps.size);
    for (const dep of uniqueDeps) {
      dependents.get(dep)?.push(coord);
    }
  }
  const queue: string[] = [];
  for (const [coord, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(coord);
  }
  const ordered: string[] = [];
  while (queue.length > 0) {
    const current = queue.shift()!;
    ordered.push(current);
    for (const nextCoord of dependents.get(current) ?? []) {
      const nextDeg = (inDegree.get(nextCoord) ?? 1) - 1;
      inDegree.set(nextCoord, nextDeg);
      if (nextDeg === 0) queue.push(nextCoord);
    }
  }
  const orderedSet = new Set(ordered);
  const cyclic = new Set<string>();
  for (const coord of nodeMap.keys()) {
    if (!orderedSet.has(coord)) cyclic.add(coord);
  }
  return { ordered, cyclic };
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
    const minRow = Math.min(start.row, end.row);
    const maxRow = Math.max(start.row, end.row);
    const minCol = Math.min(start.col, end.col);
    const maxCol = Math.max(start.col, end.col);
    const result: string[] = [];
    for (let rowIdx = minRow; rowIdx <= maxRow; rowIdx++) {
      for (let colIdx = minCol; colIdx <= maxCol; colIdx++) {
        result.push(`${indexToColLabel(colIdx)}${rowIdx + 1}`);
      }
    }
    return result;
  }

  public static extractDependencies(formula: string): string[] {
    const deps = new Set<string>();
    const rangeRegex = /([A-Z]+\d+):([A-Z]+\d+)/gi;
    let rangeMatch: RegExpExecArray | null;
    while ((rangeMatch = rangeRegex.exec(formula)) !== null) {
      const expanded = WriterTableFormulaDependencyEngine.expandRange(rangeMatch[1], rangeMatch[2]);
      expanded.forEach((coord) => deps.add(coord));
    }
    const cellRegex = /\b([A-Z]+\d+)\b/gi;
    let cellMatch: RegExpExecArray | null;
    while ((cellMatch = cellRegex.exec(formula)) !== null) {
      deps.add(cellMatch[1].toUpperCase());
    }
    return Array.from(deps);
  }

  private static evaluateExpression(
    expr: string,
    cellValues: ReadonlyMap<string, number>
  ): number {
    let processed = expr.replace(/\b(SUM|PRODUCT|AVERAGE|MAX|MIN|COUNT)\(([^)]+)\)/gi, (_match, fnName: string, inner: string) => {
      const values = collectAggregateValues(inner, cellValues);
      return String(computeAggregateFunction(fnName, values));
    });
    processed = processed.replace(/\b([A-Z]+\d+)\b/gi, (_match, coord: string) => {
      const cellVal = cellValues.get(coord.toUpperCase()) ?? 0;
      return String(cellVal);
    });
    processed = evaluateScalarMathFunctionsInExpr(processed);
    return evaluateSafeArithmetic(processed);
  }

  public static recalculateGraph(
    rawGrid: Map<string, string>,
    formulaCells: Map<string, string>
  ): Map<string, CellFormulaNode> {
    const nodeMap = new Map<string, CellFormulaNode>();
    const cellValues = new Map<string, number>();
    for (const [coordKey, rawText] of rawGrid.entries()) {
      const parsedNum = Number(rawText.replace(/[¥$,\s%]/g, ""));
      cellValues.set(coordKey.toUpperCase(), Number.isNaN(parsedNum) ? 0 : parsedNum);
    }
    for (const [coord, form] of formulaCells.entries()) {
      const upCoord = coord.toUpperCase();
      nodeMap.set(upCoord, {
        coord: upCoord,
        formula: form,
        dependencies: WriterTableFormulaDependencyEngine.extractDependencies(form),
        evaluatedValue: 0
      });
    }
    const { ordered, cyclic } = buildTopologicalOrder(nodeMap);
    for (const coord of ordered) {
      const node = nodeMap.get(coord)!;
      const evaluated = WriterTableFormulaDependencyEngine.evaluateExpression(node.formula, cellValues);
      node.evaluatedValue = evaluated;
      cellValues.set(coord, evaluated);
    }
    for (const coord of cyclic) {
      const node = nodeMap.get(coord)!;
      node.hasError = true;
      node.evaluatedValue = "#CIRCULAR!";
    }
    return nodeMap;
  }
}
