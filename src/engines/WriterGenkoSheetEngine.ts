export type GenkoGridMatrix = "20x20" | "20x25";
export type GenkoGridType = "squares" | "lines" | "cross";

export interface GenkoSheetConfig {
  readonly isEnabled: boolean;
  readonly gridMatrix: GenkoGridMatrix;
  readonly gridType: GenkoGridType;
  readonly gridColor: string;
}

export const DEFAULT_GENKO_CONFIG: GenkoSheetConfig = {
  isEnabled: false,
  gridMatrix: "20x20",
  gridType: "squares",
  gridColor: "#d93026"
};

const KINSOKU_TAIL_CHARS = new Set(["，", "。", "！", "？", "；", "：", "）", "】", "”", "’", "、"]);

export function parseGenkoDimensions(matrix: GenkoGridMatrix): { columns: number; rows: number } {
  return matrix === "20x25" ? { columns: 20, rows: 25 } : { columns: 20, rows: 20 };
}

export function generateGenkoSheetSvg(
  config: GenkoSheetConfig,
  cellWidth: number,
  cellHeight: number
): string {
  const { columns, rows } = parseGenkoDimensions(config.gridMatrix);
  const totalWidth = columns * cellWidth;
  const totalHeight = rows * cellHeight;
  const color = config.gridColor || "#d93026";
  const elementsList: string[] = [];

  elementsList.push(`<rect x="0" y="0" width="${totalWidth}" height="${totalHeight}" fill="none" stroke="${color}" stroke-width="2"/>`);

  if (config.gridType === "squares" || config.gridType === "cross") {
    for (let colIndex = 1; colIndex < columns; colIndex += 1) {
      const coordX = colIndex * cellWidth;
      elementsList.push(`<line x1="${coordX}" y1="0" x2="${coordX}" y2="${totalHeight}" stroke="${color}" stroke-width="0.8"/>`);
    }
  }

  for (let rowIndex = 1; rowIndex < rows; rowIndex += 1) {
    const coordY = rowIndex * cellHeight;
    elementsList.push(`<line x1="0" y1="${coordY}" x2="${totalWidth}" y2="${coordY}" stroke="${color}" stroke-width="0.8"/>`);
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${totalWidth}" height="${totalHeight}">${elementsList.join("")}</svg>`;
}

export function formatGenkoSvgDataUrl(svgXml: string): string {
  const encoded = encodeURIComponent(svgXml);
  return `data:image/svg+xml;utf8,${encoded}`;
}

export function alignGenkoCellGlyphs(
  plainText: string,
  columnsCount = 20
): readonly string[][] {
  const normalized = plainText.replace(/\r\n/g, "\n");
  const paragraphs = normalized.split("\n");
  const resultRows: string[][] = [];

  for (const paragraphItem of paragraphs) {
    const characters = Array.from(paragraphItem);
    let currentRow: string[] = [];

    for (let charIndex = 0; charIndex < characters.length; charIndex += 1) {
      const currentChar = characters[charIndex];

      if (currentRow.length >= columnsCount) {
        if (KINSOKU_TAIL_CHARS.has(currentChar) && currentRow.length === columnsCount) {
          const lastIndex = currentRow.length - 1;
          currentRow[lastIndex] = `${currentRow[lastIndex]}${currentChar}`;
          continue;
        }
        resultRows.push(currentRow);
        currentRow = [];
      }

      currentRow.push(currentChar);
    }

    if (currentRow.length > 0) {
      while (currentRow.length < columnsCount) {
        currentRow.push("");
      }
      resultRows.push(currentRow);
    }
  }

  return resultRows;
}
