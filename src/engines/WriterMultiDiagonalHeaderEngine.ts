export interface MultiDiagonalHeaderConfig {
  widthPx: number;
  heightPx: number;
  type: "two-quadrant" | "three-quadrant";
  colTitle: string; // 列标题（右上）
  rowTitle: string; // 行标题（左下）
  diagTitle?: string; // 对角/中间标题（仅三栏模式）
}

export interface HeaderTextSlot {
  text: string;
  x: number;
  y: number;
  anchor: "left" | "right" | "center";
}

export interface MultiDiagonalHeaderResult {
  svgLinesXml: string;
  slots: HeaderTextSlot[];
  html: string;
}

export class WriterMultiDiagonalHeaderEngine {
  public static layoutHeader(config: MultiDiagonalHeaderConfig): MultiDiagonalHeaderResult {
    const { widthPx: w, heightPx: h, type, colTitle, rowTitle, diagTitle } = config;
    const isThree = type === "three-quadrant";

    const lines = isThree ? this.buildThreeLines(w, h) : this.buildTwoLines(w, h);
    const slots = isThree
      ? this.buildThreeSlots(w, h, colTitle, rowTitle, diagTitle ?? "项目")
      : this.buildTwoSlots(w, h, colTitle, rowTitle);

    const svgLinesXml = `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" style="position:absolute;top:0;left:0;pointer-events:none;">${lines}</svg>`;
    const html = this.renderHtml(w, h, svgLinesXml, slots);

    return { svgLinesXml, slots, html };
  }

  private static buildTwoLines(w: number, h: number): string {
    return `<line x1="0" y1="0" x2="${w}" y2="${h}" stroke="#64748b" stroke-width="1"/>`;
  }

  private static buildThreeLines(w: number, h: number): string {
    // 从左上角引出两条射线：一条射向右边缘下部，一条射向底边缘右部
    return `<line x1="0" y1="0" x2="${w}" y2="${Math.round(h * 0.45)}" stroke="#64748b" stroke-width="1"/><line x1="0" y1="0" x2="${Math.round(w * 0.45)}" y2="${h}" stroke="#64748b" stroke-width="1"/>`;
  }

  private static buildTwoSlots(w: number, h: number, colTitle: string, rowTitle: string): HeaderTextSlot[] {
    return [
      { text: colTitle, x: w - 8, y: 16, anchor: "right" },
      { text: rowTitle, x: 8, y: h - 8, anchor: "left" }
    ];
  }

  private static buildThreeSlots(
    w: number,
    h: number,
    colTitle: string,
    rowTitle: string,
    diagTitle: string
  ): HeaderTextSlot[] {
    return [
      { text: colTitle, x: w - 6, y: 14, anchor: "right" },
      { text: diagTitle, x: Math.round(w * 0.55), y: Math.round(h * 0.6), anchor: "center" },
      { text: rowTitle, x: 6, y: h - 6, anchor: "left" }
    ];
  }

  private static renderHtml(
    w: number,
    h: number,
    svgXml: string,
    slots: HeaderTextSlot[]
  ): string {
    const textDivs = slots
      .map(
        (s) =>
          `<div style="position:absolute;left:${s.anchor === "right" ? "auto" : s.x + "px"};right:${s.anchor === "right" ? w - s.x + "px" : "auto"};top:${s.y - 12}px;font-size:12px;font-family:sans-serif;color:#1e293b;">${s.text}</div>`
      )
      .join("");

    return `<div class="wo-diagonal-cell-header" style="position:relative;width:${w}px;height:${h}px;overflow:hidden;box-sizing:border-box;">${svgXml}${textDivs}</div>`;
  }
}
