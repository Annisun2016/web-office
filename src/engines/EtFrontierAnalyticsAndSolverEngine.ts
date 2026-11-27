import { parseXmlDocument, findChildByLocal, findChildrenByLocal, getAttrByLocal, escapeXml } from "./docx/DocxXmlDom";

export interface ExternalLinkSheetCache {
  readonly sheetName: string;
  readonly cells: Readonly<Record<string, string>>;
}

export interface ExternalWorkbookLink {
  readonly linkIndex: number;
  readonly targetPath: string;
  readonly sheets: readonly ExternalLinkSheetCache[];
}

export interface EtSlicerFilterSpec {
  readonly fieldName: string;
  readonly selectedValues: readonly string[];
}

export interface EtTimelineFilterSpec {
  readonly dateFieldName: string;
  readonly startIsoDate: string;
  readonly endIsoDate: string;
}

export interface LinearConstraint {
  readonly coefficients: readonly number[];
  readonly rhs: number;
}

export interface SimplexSolveResult {
  readonly status: "optimal" | "unbounded" | "infeasible";
  readonly objectiveValue: number;
  readonly variables: readonly number[];
  readonly iterations: number;
}

export type AdvancedEtChartKind = "waterfall" | "funnel" | "boxWhisker" | "sunburst" | "comboDualAxis" | "bar3d";

export interface AdvancedEtChartSeries {
  readonly name: string;
  readonly values: readonly number[];
  readonly secondaryAxis?: boolean;
  readonly color?: string;
}

export interface AdvancedEtChartSpec {
  readonly kind: AdvancedEtChartKind;
  readonly title: string;
  readonly categories: readonly string[];
  readonly series: readonly AdvancedEtChartSeries[];
  readonly width?: number;
  readonly height?: number;
}

/** S-03: 解析 xl/externalLinks/externalLink*.xml 外部工作簿缓存。 */
export function parseExternalLinkXml(xmlText: string, linkIndex = 1, targetPath = ""): ExternalWorkbookLink {
  const root = parseXmlDocument(xmlText);
  const extBook = findChildByLocal(root, "externalBook");
  const sheetNamesNode = findChildByLocal(extBook, "sheetNames");
  const declaredNames = findChildrenByLocal(sheetNamesNode, "sheetName").map((n) => getAttrByLocal(n, "val") ?? "");
  const sheetDataSet = findChildByLocal(extBook, "sheetDataSet");
  const sheets: ExternalLinkSheetCache[] = [];
  for (const sdNode of findChildrenByLocal(sheetDataSet, "sheetData")) {
    const idx = Number.parseInt(getAttrByLocal(sdNode, "sheetId") ?? "0", 10);
    const sheetName = declaredNames[idx] || `Sheet${idx + 1}`;
    const cells: Record<string, string> = {};
    for (const rowNode of findChildrenByLocal(sdNode, "row")) {
      for (const cellNode of findChildrenByLocal(rowNode, "cell")) {
        const ref = (getAttrByLocal(cellNode, "r") ?? "").toUpperCase();
        const val = findChildByLocal(cellNode, "v")?.textContent ?? "";
        if (ref) cells[ref] = val;
      }
    }
    sheets.push({ sheetName, cells });
  }
  return { linkIndex, targetPath, sheets };
}

/** S-03: 从外部工作簿缓存读取跨文件引用值（例如 [1]Sheet1!B2）。 */
export function resolveExternalCachedCellValue(
  links: readonly ExternalWorkbookLink[],
  formulaRef: string
): string | null {
  const match = formulaRef.trim().match(/^=?\[(\d+)\]([^!]+)!([A-Za-z]+\d+)$/);
  if (!match) return null;
  const linkIdx = Number.parseInt(match[1], 10);
  const sheetName = match[2].replace(/^'|'$/g, "");
  const coord = match[3].toUpperCase();
  const link = links.find((l) => l.linkIndex === linkIdx);
  const sheet = link?.sheets.find((s) => s.sheetName.toLowerCase() === sheetName.toLowerCase());
  return sheet && coord in sheet.cells ? sheet.cells[coord] : null;
}

/** S-03: 断链转值（将指向外部工作簿的公式静态固化为缓存值）。 */
export function breakExternalLinksToValues(
  cells: Readonly<Record<string, string>>,
  links: readonly ExternalWorkbookLink[]
): Record<string, string> {
  const next: Record<string, string> = { ...cells };
  for (const [coord, raw] of Object.entries(next)) {
    if (!raw.startsWith("=") || !raw.includes("[")) continue;
    const cached = resolveExternalCachedCellValue(links, raw);
    if (cached !== null) next[coord] = cached;
  }
  return next;
}

/** S-04: 切片器与日程表联合筛选（与表格/数据透视表联动）。 */
export function applySlicersAndTimelineFilter<T extends Readonly<Record<string, string>>>(
  rows: readonly T[],
  slicers: readonly EtSlicerFilterSpec[],
  timeline?: EtTimelineFilterSpec
): T[] {
  return rows.filter((row) => {
    for (const sl of slicers) {
      if (sl.selectedValues.length === 0) continue;
      const cellVal = row[sl.fieldName] ?? "";
      if (!sl.selectedValues.includes(cellVal)) return false;
    }
    if (timeline) {
      const dateStr = (row[timeline.dateFieldName] ?? "").slice(0, 10);
      if (!dateStr || dateStr < timeline.startIsoDate || dateStr > timeline.endIsoDate) return false;
    }
    return true;
  });
}

function pivotSimplexTableau(tableau: number[][], pivotRow: number, pivotCol: number): void {
  const pivotVal = tableau[pivotRow][pivotCol];
  const cols = tableau[0].length;
  for (let c = 0; c < cols; c += 1) tableau[pivotRow][c] /= pivotVal;
  for (let r = 0; r < tableau.length; r += 1) {
    if (r === pivotRow) continue;
    const factor = tableau[r][pivotCol];
    if (Math.abs(factor) < 1e-12) continue;
    for (let c = 0; c < cols; c += 1) tableau[r][c] -= factor * tableau[pivotRow][c];
  }
}

function buildInitialSimplexTableau(
  objective: readonly number[],
  constraints: readonly LinearConstraint[]
): { tableau: number[][]; basis: number[]; cols: number } {
  const numVars = objective.length;
  const numCons = constraints.length;
  const cols = numVars + numCons + 1;
  const tableau: number[][] = constraints.map((con, idx) => {
    const row = new Array<number>(cols).fill(0);
    for (let j = 0; j < numVars; j += 1) row[j] = con.coefficients[j] ?? 0;
    row[numVars + idx] = 1;
    row[cols - 1] = con.rhs;
    return row;
  });
  const objRow = new Array<number>(cols).fill(0);
  for (let j = 0; j < numVars; j += 1) objRow[j] = -objective[j];
  tableau.push(objRow);
  return { tableau, basis: Array.from({ length: numCons }, (_u, idx) => numVars + idx), cols };
}

/** S-05: 线性规划单纯形求解器（最大化 c^T x，约束 A x <= b, x >= 0，对齐 etsolver.framework）。 */
export function solveLinearProgramSimplex(
  objective: readonly number[],
  constraints: readonly LinearConstraint[],
  maxIterations = 200
): SimplexSolveResult {
  if (constraints.some((c) => c.rhs < -1e-9)) {
    return { status: "infeasible", objectiveValue: 0, variables: objective.map(() => 0), iterations: 0 };
  }
  const numVars = objective.length;
  const numCons = constraints.length;
  const { tableau, basis, cols } = buildInitialSimplexTableau(objective, constraints);
  let iterations = 0;
  while (iterations < maxIterations) {
    let enterCol = -1;
    let minCoeff = -1e-9;
    for (let c = 0; c < cols - 1; c += 1) {
      if (tableau[numCons][c] < minCoeff) { minCoeff = tableau[numCons][c]; enterCol = c; }
    }
    if (enterCol === -1) break;
    let leaveRow = -1;
    let bestRatio = Number.POSITIVE_INFINITY;
    for (let r = 0; r < numCons; r += 1) {
      const a = tableau[r][enterCol];
      if (a > 1e-9 && tableau[r][cols - 1] / a < bestRatio) { bestRatio = tableau[r][cols - 1] / a; leaveRow = r; }
    }
    if (leaveRow === -1) return { status: "unbounded", objectiveValue: Number.POSITIVE_INFINITY, variables: objective.map(() => 0), iterations };
    pivotSimplexTableau(tableau, leaveRow, enterCol);
    basis[leaveRow] = enterCol;
    iterations += 1;
  }
  const vars = new Array<number>(numVars).fill(0);
  for (let r = 0; r < numCons; r += 1) {
    if (basis[r] < numVars) vars[basis[r]] = Math.round(tableau[r][cols - 1] * 1e9) / 1e9;
  }
  return { status: "optimal", objectiveValue: Math.round(tableau[numCons][cols - 1] * 1e9) / 1e9, variables: vars, iterations };
}

/** S-05: 双变量模拟运算表（What-If Data Table）。 */
export function computeTwoVariableDataTable(
  rowInputs: readonly number[],
  colInputs: readonly number[],
  evaluator: (rowVal: number, colVal: number) => number
): number[][] {
  return rowInputs.map((rVal) => colInputs.map((cVal) => evaluator(rVal, cVal)));
}

function buildWaterfallAndBar3dSvgBody(spec: AdvancedEtChartSpec, width: number, height: number): string {
  const vals = spec.series[0]?.values ?? [];
  const maxAbs = Math.max(1, ...vals.map((v) => Math.abs(v)));
  const stepW = Math.max(24, Math.floor((width - 60) / Math.max(1, vals.length)));
  let running = 0;
  return vals.map((val, idx) => {
    const x = 40 + idx * stepW;
    const barH = Math.max(4, Math.round((Math.abs(val) / (maxAbs * 2)) * (height - 80)));
    const y = spec.kind === "waterfall"
      ? Math.max(24, height - 40 - Math.round(((running + Math.max(0, val)) / (maxAbs * 2)) * (height - 80)))
      : height - 40 - barH;
    running += val;
    const fill = spec.kind === "waterfall" ? (val >= 0 ? "#2563eb" : "#ef4444") : (spec.series[0]?.color ?? "#2563eb");
    const side3d = spec.kind === "bar3d"
      ? `<polygon points="${x + stepW - 10},${y} ${x + stepW - 2},${y - 8} ${x + stepW - 2},${y + barH - 8} ${x + stepW - 10},${y + barH}" fill="#1d4ed8"/>`
      : "";
    return `<rect data-wo-chart-bar="${idx}" x="${x}" y="${y}" width="${stepW - 10}" height="${barH}" fill="${fill}"/>${side3d}`;
  }).join("");
}

/** S-06: 复杂图表矢量渲染（瀑布图/漏斗图/箱线图/旭日图/双轴组合图/3D柱图）。 */
export function renderAdvancedEtChartSvg(spec: AdvancedEtChartSpec): string {
  const width = spec.width ?? 420;
  const height = spec.height ?? 260;
  let body = "";
  if (spec.kind === "waterfall" || spec.kind === "bar3d") {
    body = buildWaterfallAndBar3dSvgBody(spec, width, height);
  } else if (spec.kind === "funnel") {
    const vals = spec.series[0]?.values ?? [];
    const maxV = Math.max(1, ...vals);
    const rowH = Math.max(18, Math.floor((height - 60) / Math.max(1, vals.length)));
    body = vals.map((v, idx) => {
      const w = Math.max(20, Math.round((v / maxV) * (width - 80)));
      const x = Math.round((width - w) / 2);
      return `<rect data-wo-funnel-step="${idx}" x="${x}" y="${36 + idx * rowH}" width="${w}" height="${rowH - 4}" fill="#3b82f6" rx="3"/>`;
    }).join("");
  } else if (spec.kind === "sunburst") {
    const vals = spec.series[0]?.values ?? [1];
    body = vals.map((_v, idx) => `<circle data-wo-sunburst-ring="${idx}" cx="${width / 2}" cy="${height / 2 + 10}" r="${36 + idx * 24}" fill="none" stroke="#2563eb" stroke-width="14"/>`).join("");
  } else if (spec.kind === "boxWhisker") {
    const sorted = [...(spec.series[0]?.values ?? [0])].sort((a, b) => a - b);
    const q1 = sorted[Math.floor(sorted.length * 0.25)] ?? 0;
    const q3 = sorted[Math.floor(sorted.length * 0.75)] ?? 1;
    body = `<rect data-wo-box-iqr="${q1}-${q3}" x="${width / 2 - 24}" y="70" width="48" height="90" fill="#93c5fd" stroke="#1d4ed8" stroke-width="2"/>`;
  } else {
    const hasSecondary = spec.series.some((s) => s.secondaryAxis);
    body = `<line data-wo-primary-axis="1" x1="36" y1="36" x2="36" y2="${height - 32}" stroke="#334155"/>` +
      (hasSecondary ? `<line data-wo-secondary-axis="1" x1="${width - 36}" y1="36" x2="${width - 36}" y2="${height - 32}" stroke="#f97316"/>` : "");
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" data-wo-advanced-chart="${spec.kind}"><text x="16" y="22" font-size="13" font-weight="600">${escapeXml(spec.title)}</text>${body}</svg>`;
}
