import { EtSheetManager } from "./EtSheetManager";
import { IEtGridRange } from "./EtSparseMatrixEngine";

/**
 * 电子表格 (ET) 三维跨表连续引用解析与聚合器
 * 支持解析并求值 Sheet1:Sheet3!A1:B10 格式的 3D 范围，支撑跨表连续切片聚合
 */

export interface IEt3DReferenceParsed {
  startSheetName: string;
  endSheetName: string;
  range: IEtGridRange;
}

export class Et3DReferenceResolver {
  private readonly sheetManager: EtSheetManager;

  constructor(sheetManager: EtSheetManager) {
    this.sheetManager = sheetManager;
  }

  public parse3DReference(refText: string): IEt3DReferenceParsed | null {
    // 匹配形如 Sheet1:Sheet3!A1:B10 或 Sheet1!A1:B10
    const match = refText.trim().match(/^([^!]+)!(.+)$/);
    if (!match) return null;

    const sheetsPart = match[1];
    const rangePart = match[2];

    const sheetNames = sheetsPart.split(":");
    const startSheet = sheetNames[0].trim();
    const endSheet = sheetNames.length > 1 ? sheetNames[1].trim() : startSheet;

    const range = this.parseRange(rangePart);
    if (!range) return null;

    return {
      startSheetName: startSheet,
      endSheetName: endSheet,
      range
    };
  }

  private parseRange(rangeText: string): IEtGridRange | null {
    const parts = rangeText.split(":");
    const startCell = this.parseCoord(parts[0].trim());
    if (!startCell) return null;

    const endCell = parts.length > 1 ? this.parseCoord(parts[1].trim()) : startCell;
    if (!endCell) return null;

    return {
      startRow: Math.min(startCell.row, endCell.row),
      endRow: Math.max(startCell.row, endCell.row),
      startCol: Math.min(startCell.col, endCell.col),
      endCol: Math.max(startCell.col, endCell.col)
    };
  }

  private parseCoord(cellStr: string): { row: number; col: number } | null {
    const m = cellStr.toUpperCase().match(/^([A-Z]+)([0-9]+)$/);
    if (!m) return null;
    let col = 0;
    for (let i = 0; i < m[1].length; i += 1) {
      col = col * 26 + (m[1].charCodeAt(i) - 64);
    }
    return { row: parseInt(m[2], 10) - 1, col: col - 1 };
  }

  public aggregate3D(
    refText: string,
    operation: "SUM" | "COUNT" | "AVERAGE" = "SUM"
  ): number {
    const parsed = this.parse3DReference(refText);
    if (!parsed) return 0;

    const sheets = this.sheetManager.getSheets();
    const startIdx = sheets.findIndex((s) => s.name.toLowerCase() === parsed.startSheetName.toLowerCase());
    const endIdx = sheets.findIndex((s) => s.name.toLowerCase() === parsed.endSheetName.toLowerCase());
    if (startIdx < 0 || endIdx < 0) return 0;

    const fromIdx = Math.min(startIdx, endIdx);
    const toIdx = Math.max(startIdx, endIdx);

    let sum = 0;
    let count = 0;

    for (let i = fromIdx; i <= toIdx; i += 1) {
      const sheet = sheets[i];
      const cells = sheet.matrix.getCellsInRange(parsed.range);
      for (const c of cells) {
        if (typeof c.value === "number") {
          sum += c.value;
          count += 1;
        }
      }
    }

    if (operation === "COUNT") return count;
    if (operation === "AVERAGE") return count > 0 ? sum / count : 0;
    return sum;
  }
}
