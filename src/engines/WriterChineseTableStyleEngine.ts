export interface ChineseTableStyleOptions {
  enableZebra?: boolean;
  zebraColor?: string;
  hasSummaryRow?: boolean;
  headerBgColor?: string;
}

export class WriterChineseTableStyleEngine {
  public static generateThreeLineTableCss(options?: ChineseTableStyleOptions): string {
    const zebraBg = options?.zebraColor ?? "#f8fafc";
    const headerBg = options?.headerBgColor ?? "transparent";
    const hasZebra = options?.enableZebra ?? false;

    return `
      .wo-chinese-three-line-table {
        border-collapse: collapse;
        width: 100%;
        border-top: 1.5pt solid #000000;
        border-bottom: 1.5pt solid #000000;
      }
      .wo-chinese-three-line-table th {
        border-bottom: 0.75pt solid #000000;
        background-color: ${headerBg};
        padding: 6px 10px;
        font-weight: bold;
        text-align: center;
      }
      .wo-chinese-three-line-table td {
        padding: 6px 10px;
        border: none;
      }
      ${hasZebra ? `.wo-chinese-three-line-table tr:nth-child(even) td { background-color: ${zebraBg}; }` : ""}
      .wo-chinese-three-line-table tr.wo-table-summary-row td {
        border-top: 0.75pt solid #000000;
        border-bottom: 2pt double #000000;
        font-weight: bold;
      }
    `.trim();
  }

  public static applyTableClasses(html: string, options?: ChineseTableStyleOptions): string {
    let result = html.replace(/<table\b([^>]*)>/i, '<table class="wo-chinese-three-line-table" $1>');
    if (options?.hasSummaryRow) {
      result = result.replace(/<tr\b([^>]*>)\s*<td[^>]*>(?:合计|总计|Summary)/i, '<tr class="wo-table-summary-row" $1<td>合计');
    }
    return result;
  }
}
