/**
 * PDF 版面几何重建引擎：
 * 1. 多栏阅读顺序自动聚类（按 X 轴垂直空白沟槽分栏，先左栏后右栏）
 * 2. 网格对齐表格结构自动检测与二维单元格矩阵重建
 * 3. 软换行段落自动重连与标题字号层级还原
 */

export interface PdfGeometricTextSpan {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly fontSize: number;
}

export interface ReconstructedPdfLayout {
  readonly readingOrderLines: readonly string[];
  readonly detectedTables: readonly string[][][];
  readonly reconstructedHtml: string;
}

function escapeHtml(raw: string): string {
  return raw.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function groupSpansIntoRows(spans: readonly PdfGeometricTextSpan[], yTolerance = 4): PdfGeometricTextSpan[][] {
  const sorted = [...spans].sort((a, b) => a.y - b.y || a.x - b.x);
  const rows: PdfGeometricTextSpan[][] = [];
  for (const sp of sorted) {
    const lastRow = rows[rows.length - 1];
    if (lastRow && Math.abs(lastRow[0]!.y - sp.y) <= yTolerance) {
      lastRow.push(sp);
    } else {
      rows.push([sp]);
    }
  }
  for (const row of rows) row.sort((a, b) => a.x - b.x);
  return rows;
}

function detectTwoColumnSplitX(spans: readonly PdfGeometricTextSpan[], pageWidth: number): number | null {
  if (spans.length < 6) return null;
  const midStart = pageWidth * 0.4;
  const midEnd = pageWidth * 0.6;
  const hasCrossing = spans.some((s) => s.x < midStart && s.x + s.width > midEnd);
  if (hasCrossing) return null;
  const leftCount = spans.filter((s) => s.x + s.width <= midEnd).length;
  const rightCount = spans.filter((s) => s.x >= midStart).length;
  return leftCount >= 3 && rightCount >= 3 ? pageWidth * 0.5 : null;
}

function extractAlignedTables(rows: readonly PdfGeometricTextSpan[][]): {
  tables: string[][][];
  nonTableRows: PdfGeometricTextSpan[][];
} {
  const tables: string[][][] = [];
  const nonTableRows: PdfGeometricTextSpan[][] = [];
  let curTable: string[][] = [];
  let expectedCols = 0;

  const flushTable = (): void => {
    if (curTable.length >= 2) tables.push(curTable);
    else if (curTable.length === 1) {
      // 单行不够成表，退回正文
    }
    curTable = [];
    expectedCols = 0;
  };

  for (const row of rows) {
    if (row.length >= 2 && (expectedCols === 0 || row.length === expectedCols)) {
      expectedCols = row.length;
      curTable.push(row.map((c) => c.text.trim()));
    } else {
      if (curTable.length === 1) nonTableRows.push(rows[rows.indexOf(row) - 1]!);
      flushTable();
      nonTableRows.push(row);
    }
  }
  if (curTable.length === 1) nonTableRows.push(rows[rows.length - 1]!);
  flushTable();
  return { tables, nonTableRows };
}

function joinSoftWrappedParagraphs(rows: readonly PdfGeometricTextSpan[][]): string[] {
  const htmlParts: string[] = [];
  let buffer = "";
  let prevY: number | null = null;
  let prevSize = 11;

  const flushBuf = (): void => {
    const clean = buffer.trim();
    if (!clean) return;
    const tag = prevSize >= 15 ? "h2" : "p";
    htmlParts.push(`<${tag}>${escapeHtml(clean)}</${tag}>`);
    buffer = "";
  };

  for (const row of rows) {
    const lineText = row.map((s) => s.text).join(" ").trim();
    if (!lineText) continue;
    const curY = row[0]!.y;
    const curSize = row[0]!.fontSize;
    const isLargeGap = prevY !== null && Math.abs(curY - prevY) > Math.max(curSize * 1.8, 18);
    const endsSentence = /[。！？.!?;；:：]$/.test(buffer.trim());
    if (buffer && (isLargeGap || endsSentence || Math.abs(curSize - prevSize) >= 3)) flushBuf();
    buffer = buffer ? `${buffer}${/[\u4e00-\u9fff]$/.test(buffer) ? "" : " "}${lineText}` : lineText;
    prevY = curY;
    prevSize = curSize;
  }
  flushBuf();
  return htmlParts;
}

/** E3-01: 对 PDF 几何文本块执行多栏重排、表格重建与软换行段落重连。 */
export function reconstructPdfGeometricLayout(
  spans: readonly PdfGeometricTextSpan[],
  pageWidth = 595
): ReconstructedPdfLayout {
  if (spans.length === 0) {
    return { readingOrderLines: [], detectedTables: [], reconstructedHtml: "" };
  }
  const splitX = detectTwoColumnSplitX(spans, pageWidth);
  const columnGroups: PdfGeometricTextSpan[][] = splitX !== null
    ? [spans.filter((s) => s.x + s.width * 0.5 < splitX), spans.filter((s) => s.x + s.width * 0.5 >= splitX)]
    : [[...spans]];

  const readingOrderLines: string[] = [];
  const allTables: string[][][] = [];
  const htmlBlocks: string[] = [];

  for (const colSpans of columnGroups) {
    const rows = groupSpansIntoRows(colSpans);
    for (const r of rows) readingOrderLines.push(r.map((s) => s.text).join(" ").trim());
    const { tables, nonTableRows } = extractAlignedTables(rows);
    allTables.push(...tables);
    htmlBlocks.push(...joinSoftWrappedParagraphs(nonTableRows));
    for (const tbl of tables) {
      const trHtml = tbl.map((r) => `<tr>${r.map((c) => `<td>${escapeHtml(c)}</td>`).join("")}</tr>`).join("");
      htmlBlocks.push(`<table border="1" style="border-collapse:collapse;"><tbody>${trHtml}</tbody></table>`);
    }
  }
  return { readingOrderLines, detectedTables: allTables, reconstructedHtml: htmlBlocks.join("") };
}
