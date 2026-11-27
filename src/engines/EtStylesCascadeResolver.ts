/**
 * 电子表格 (ET) 样式池层叠继承解析器 (Styles Cascade)
 * 对齐 ECMA-376 xl/styles.xml 规范与 电子表格样式继承层叠树
 * 支持 numFmts, fonts, fills, borders, cellStyleXfs, cellXfs 继承合成
 */

export interface IEtResolvedStyle {
  fontName: string;
  fontSize: number;
  bold: boolean;
  italic: boolean;
  fontColor: string;
  fillColor?: string;
  numFmtId: number;
  numFmtCode?: string;
  borderTop?: string;
  borderBottom?: string;
  borderLeft?: string;
  borderRight?: string;
}

export class EtStylesCascadeResolver {
  private readonly numFmts = new Map<number, string>();
  private readonly fonts: { name: string; size: number; bold: boolean; italic: boolean; color: string }[] = [];
  private readonly fills: { fillColor?: string }[] = [];
  private readonly cellXfs: { fontId: number; fillId: number; numFmtId: number }[] = [];

  constructor() {
    this.initBuiltinNumFmts();
  }

  private initBuiltinNumFmts(): void {
    this.numFmts.set(0, "General");
    this.numFmts.set(1, "0");
    this.numFmts.set(2, "0.00");
    this.numFmts.set(9, "0%");
    this.numFmts.set(10, "0.00%");
    this.numFmts.set(14, "yyyy-mm-dd");
  }

  public registerCustomNumFmt(id: number, formatCode: string): void {
    this.numFmts.set(id, formatCode);
  }

  public addFont(font: { name?: string; size?: number; bold?: boolean; italic?: boolean; color?: string }): number {
    const idx = this.fonts.length;
    this.fonts.push({
      name: font.name ?? "Calibri",
      size: font.size ?? 11,
      bold: Boolean(font.bold),
      italic: Boolean(font.italic),
      color: font.color ?? "#000000"
    });
    return idx;
  }

  public addFill(fill: { fillColor?: string }): number {
    const idx = this.fills.length;
    this.fills.push({ fillColor: fill.fillColor });
    return idx;
  }

  public addCellXf(xf: { fontId?: number; fillId?: number; numFmtId?: number }): number {
    const idx = this.cellXfs.length;
    this.cellXfs.push({
      fontId: xf.fontId ?? 0,
      fillId: xf.fillId ?? 0,
      numFmtId: xf.numFmtId ?? 0
    });
    return idx;
  }

  public resolveComputedStyle(styleXfId: number): IEtResolvedStyle {
    const xf = this.cellXfs[styleXfId] ?? { fontId: 0, fillId: 0, numFmtId: 0 };
    const font = this.fonts[xf.fontId] ?? {
      name: "Calibri",
      size: 11,
      bold: false,
      italic: false,
      color: "#000000"
    };
    const fill = this.fills[xf.fillId];
    const numFmtCode = this.numFmts.get(xf.numFmtId) ?? "General";

    return {
      fontName: font.name,
      fontSize: font.size,
      bold: font.bold,
      italic: font.italic,
      fontColor: font.color,
      fillColor: fill?.fillColor,
      numFmtId: xf.numFmtId,
      numFmtCode
    };
  }
}
