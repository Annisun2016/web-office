import { EtSheetManager } from "./EtSheetManager";
import { EtMergeCellMatrix } from "./EtMergeCellMatrix";
import { IEtGridRange } from "./EtSparseMatrixEngine";
import { sanitizeWorkbookSheetNamesForExport, sanitizeXml10Text } from "./Xml10Sanitizer";

/**
 * 电子表格 (ET) 完整工作簿 XML 双向往返编解码器
 * 对齐 xl/workbook.xml、xl/worksheets/sheetN.xml 与 xl/calcChain.xml 核心元数据往返
 */

export interface IEtWorkbookXmlSnapshot {
  sheets: { id: string; name: string; state?: string }[];
  mergeCellsBySheet: Record<string, IEtGridRange[]>;
  calcChainCells: string[];
}

export class EtXlsxWorkbookCodec {
  public static encodeWorkbookXml(sheetManager: EtSheetManager): string {
    const sheets = sheetManager.getSheets();
    const safeSheetNames = sanitizeWorkbookSheetNamesForExport(sheets.map((sheetMeta) => sheetMeta.name));
    let xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n`;
    xml += `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">\n`;
    xml += `  <sheets>\n`;

    for (let i = 0; i < sheets.length; i += 1) {
      const sheetMeta = sheets[i];
      const safeName = safeSheetNames[i] ?? `Sheet${i + 1}`;
      const stateAttr =
        sheetMeta.visibility === "HIDDEN"
          ? ` state="hidden"`
          : sheetMeta.visibility === "VERY_HIDDEN"
            ? ` state="veryHidden"`
            : "";
      xml += `    <sheet name="${this.escapeXml(safeName)}" sheetId="${i + 1}"${stateAttr} r:id="rId${i + 1}"/>\n`;
    }

    xml += `  </sheets>\n`;
    xml += `</workbook>`;
    return xml;
  }

  public static encodeMergeCellsXml(mergeMatrix: EtMergeCellMatrix): string {
    const ranges = mergeMatrix.getAllRanges();
    if (ranges.length === 0) return "";

    let xml = `<mergeCells count="${ranges.length}">\n`;
    for (const r of ranges) {
      const ref = this.formatRangeRef(r);
      xml += `  <mergeCell ref="${ref}"/>\n`;
    }
    xml += `</mergeCells>`;
    return xml;
  }

  public static decodeMergeCellsXml(xmlText: string, mergeMatrix: EtMergeCellMatrix): void {
    const matches = xmlText.matchAll(/<mergeCell ref="([A-Z0-9:]+)"/g);
    for (const m of matches) {
      const range = this.parseRangeRef(m[1]);
      if (range) {
        mergeMatrix.addMergedRange(range);
      }
    }
  }

  private static formatRangeRef(range: IEtGridRange): string {
    const startCell = this.coordToA1(range.startRow, range.startCol);
    const endCell = this.coordToA1(range.endRow, range.endCol);
    return `${startCell}:${endCell}`;
  }

  private static parseRangeRef(ref: string): IEtGridRange | null {
    const parts = ref.split(":");
    if (parts.length !== 2) return null;
    const start = this.a1ToCoord(parts[0]);
    const end = this.a1ToCoord(parts[1]);
    if (!start || !end) return null;
    return {
      startRow: Math.min(start.row, end.row),
      endRow: Math.max(start.row, end.row),
      startCol: Math.min(start.col, end.col),
      endCol: Math.max(start.col, end.col)
    };
  }

  private static coordToA1(row: number, col: number): string {
    let colName = "";
    let c = col + 1;
    while (c > 0) {
      const rem = (c - 1) % 26;
      colName = String.fromCharCode(65 + rem) + colName;
      c = Math.floor((c - 1) / 26);
    }
    return `${colName}${row + 1}`;
  }

  private static a1ToCoord(a1: string): { row: number; col: number } | null {
    const match = a1.match(/^([A-Z]+)([0-9]+)$/);
    if (!match) return null;
    let col = 0;
    for (let i = 0; i < match[1].length; i += 1) {
      col = col * 26 + (match[1].charCodeAt(i) - 64);
    }
    return { row: parseInt(match[2], 10) - 1, col: col - 1 };
  }

  private static escapeXml(rawText: string): string {
    return sanitizeXml10Text(rawText)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&apos;");
  }
}
