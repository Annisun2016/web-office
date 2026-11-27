/**
 * 电子表格 (ET) 双击自动列宽自适应度量引擎
 * 对齐桌面表格双击列头分割线自适应列宽机制，精确测量文本宽度与安全边距
 */

export const MIN_AUTO_COL_WIDTH = 48;
export const MAX_AUTO_COL_WIDTH = 600;
export const DEFAULT_CELL_HORIZONTAL_PADDING = 16; // 左右 padding 合计 16px

export class EtColumnAutoFitEngine {
  public static measureTextWidth(text: string, font = "11pt sans-serif"): number {
    if (!text || text.length === 0) return 0;
    const ptMatch = font.match(/(\d+(?:\.\d+)?)pt/);
    const fontSizePt = ptMatch ? parseFloat(ptMatch[1]) : 11;
    const scaleFactor = fontSizePt / 11;

    let approxWidth = 0;
    for (let i = 0; i < text.length; i += 1) {
      const code = text.charCodeAt(i);
      approxWidth += code > 255 ? 14.5 * scaleFactor : 7.5 * scaleFactor;
    }
    return Math.ceil(approxWidth);
  }

  public static calculateAutoFitColumnWidth(
    cellTextsInColumn: readonly string[],
    font = "11pt sans-serif",
    padding = DEFAULT_CELL_HORIZONTAL_PADDING
  ): number {
    let maxWidth = 0;
    for (const text of cellTextsInColumn) {
      const width = this.measureTextWidth(text, font);
      if (width > maxWidth) {
        maxWidth = width;
      }
    }

    const calculated = maxWidth + padding;
    return Math.max(MIN_AUTO_COL_WIDTH, Math.min(MAX_AUTO_COL_WIDTH, calculated));
  }
}
