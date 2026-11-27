export interface ConvertedTableResult {
  rows: string[][];
  columnCount: number;
  html: string;
}

export class WriterTextTableConvertEngine {
  public static textToTable(
    text: string,
    customDelimiter?: string
  ): ConvertedTableResult {
    const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (lines.length === 0) {
      return { rows: [], columnCount: 0, html: "" };
    }

    const delimiter = customDelimiter ?? this.detectDelimiter(lines[0]);
    const rows = lines.map((line) => line.split(delimiter).map((c) => c.trim()));
    const columnCount = Math.max(...rows.map((r) => r.length));

    // 补齐缺漏的单元格
    for (const row of rows) {
      while (row.length < columnCount) {
        row.push("");
      }
    }

    const html = this.renderTableHtml(rows);
    return { rows, columnCount, html };
  }

  public static tableToText(rows: string[][], delimiter: string = "\t"): string {
    return rows.map((r) => r.join(delimiter)).join("\n");
  }

  private static detectDelimiter(sampleLine: string): string | RegExp {
    if (sampleLine.includes("\t")) return "\t";
    if (sampleLine.includes(",")) return ",";
    if (sampleLine.includes("，")) return "，";
    if (sampleLine.includes(";")) return ";";
    if (/\s{2,}/.test(sampleLine)) return /\s{2,}/;
    return " ";
  }

  private static renderTableHtml(rows: string[][]): string {
    const trs = rows
      .map((row, rIdx) => {
        const isHeader = rIdx === 0;
        const tag = isHeader ? "th" : "td";
        const cells = row.map((c) => `<${tag} style="border:1px solid #cbd5e1;padding:6px 10px;">${c}</${tag}>`).join("");
        return `<tr>${cells}</tr>`;
      })
      .join("");

    return `<table class="wo-converted-table" style="border-collapse:collapse;width:100%;border:1px solid #cbd5e1;">${trs}</table>`;
  }
}
