export type DiagonalHeaderKind = "single" | "double" | "triple";

export interface DiagonalHeaderConfig {
  kind: DiagonalHeaderKind;
  widthPx: number;
  heightPx: number;
  lineColor?: string;
  lineWidth?: number;
  labels: string[];
}

export interface DiagonalLine {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface DiagonalLabelPosition {
  text: string;
  x: number;
  y: number;
  textAnchor: "start" | "middle" | "end";
}

export interface DiagonalHeaderRenderResult {
  svgXml: string;
  html: string;
  lines: DiagonalLine[];
  labelsPositions: DiagonalLabelPosition[];
}

export class WriterDiagonalHeaderEngine {
  private static calculateSingleLines(w: number, h: number): DiagonalLine[] {
    return [{ x1: 0, y1: 0, x2: w, y2: h }];
  }

  private static calculateDoubleLines(w: number, h: number): DiagonalLine[] {
    return [
      { x1: 0, y1: 0, x2: w, y2: Math.round(h * 0.55) },
      { x1: 0, y1: 0, x2: Math.round(w * 0.55), y2: h }
    ];
  }

  private static calculateTripleLines(w: number, h: number): DiagonalLine[] {
    return [
      { x1: 0, y1: 0, x2: w, y2: Math.round(h * 0.4) },
      { x1: 0, y1: 0, x2: w, y2: Math.round(h * 0.75) },
      { x1: 0, y1: 0, x2: Math.round(w * 0.5), y2: h }
    ];
  }

  public static calculateLines(kind: DiagonalHeaderKind, w: number, h: number): DiagonalLine[] {
    if (kind === "single") return WriterDiagonalHeaderEngine.calculateSingleLines(w, h);
    if (kind === "double") return WriterDiagonalHeaderEngine.calculateDoubleLines(w, h);
    return WriterDiagonalHeaderEngine.calculateTripleLines(w, h);
  }

  private static calculateSingleLabels(labels: string[], w: number, h: number): DiagonalLabelPosition[] {
    return [
      { text: labels[0] || "列标题", x: w - 8, y: 18, textAnchor: "end" },
      { text: labels[1] || "行标题", x: 8, y: h - 8, textAnchor: "start" }
    ];
  }

  private static calculateDoubleLabels(labels: string[], w: number, h: number): DiagonalLabelPosition[] {
    return [
      { text: labels[0] || "列标题", x: w - 8, y: 16, textAnchor: "end" },
      { text: labels[1] || "项目", x: Math.round(w * 0.65), y: Math.round(h * 0.7), textAnchor: "middle" },
      { text: labels[2] || "行标题", x: 8, y: h - 8, textAnchor: "start" }
    ];
  }

  private static calculateTripleLabels(labels: string[], w: number, h: number): DiagonalLabelPosition[] {
    return [
      { text: labels[0] || "类别", x: w - 8, y: 14, textAnchor: "end" },
      { text: labels[1] || "项目", x: Math.round(w * 0.75), y: Math.round(h * 0.55), textAnchor: "middle" },
      { text: labels[2] || "属性", x: Math.round(w * 0.4), y: Math.round(h * 0.8), textAnchor: "middle" },
      { text: labels[3] || "行标题", x: 8, y: h - 8, textAnchor: "start" }
    ];
  }

  public static calculateLabels(
    kind: DiagonalHeaderKind,
    labels: string[],
    w: number,
    h: number
  ): DiagonalLabelPosition[] {
    if (kind === "single") return WriterDiagonalHeaderEngine.calculateSingleLabels(labels, w, h);
    if (kind === "double") return WriterDiagonalHeaderEngine.calculateDoubleLabels(labels, w, h);
    return WriterDiagonalHeaderEngine.calculateTripleLabels(labels, w, h);
  }

  public static renderDiagonalHeader(config: DiagonalHeaderConfig): DiagonalHeaderRenderResult {
    const { kind, widthPx, heightPx, lineColor = "#334155", lineWidth = 1, labels } = config;
    const lines = WriterDiagonalHeaderEngine.calculateLines(kind, widthPx, heightPx);
    const labelsPositions = WriterDiagonalHeaderEngine.calculateLabels(kind, labels, widthPx, heightPx);

    const lineElements = lines.map(
      (l) => `<line x1="${l.x1}" y1="${l.y1}" x2="${l.x2}" y2="${l.y2}" stroke="${lineColor}" stroke-width="${lineWidth}" />`
    ).join("");

    const textElements = labelsPositions.map(
      (p) => `<text x="${p.x}" y="${p.y}" text-anchor="${p.textAnchor}" font-size="12" fill="#0f172a" font-family="sans-serif">${p.text}</text>`
    ).join("");

    const svgXml = `<svg xmlns="http://www.w3.org/2000/svg" width="${widthPx}" height="${heightPx}" viewBox="0 0 ${widthPx} ${heightPx}" class="wo-diagonal-header-svg">${lineElements}${textElements}</svg>`;

    const html = `<div class="wo-diagonal-header-cell" style="position:relative;width:${widthPx}px;height:${heightPx}px;overflow:hidden;">${svgXml}</div>`;

    return { svgXml, html, lines, labelsPositions };
  }
}
