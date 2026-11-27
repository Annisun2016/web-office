import { isEnglishLocale } from "../i18n";

export interface TableRowData {
  id: string;
  cells: string[];
  heightPx?: number;
}

export interface TableContinuationConfig {
  tableId: string;
  title: string;
  continuationLabel?: string;
  headerRowCount?: number;
  repeatHeader?: boolean;
  totalColumns: number;
}

export interface PaginatedTableSlice {
  pageIndex: number;
  isFirstPage: boolean;
  continuationBannerHtml?: string;
  headerRows: TableRowData[];
  bodyRows: TableRowData[];
  totalRowsOnPage: number;
}

export class WriterTableContinuationEngine {
  public static renderContinuationBanner(config: TableContinuationConfig): string {
    const label = config.continuationLabel ?? (isEnglishLocale() ? "(Continued)" : "（续表）");
    const text = `${config.title} ${label}`.trim();
    return `<div class="wo-table-continuation-banner" style="font-size:14px;font-weight:bold;margin-bottom:6px;text-align:right;">${text}</div>`;
  }

  public static paginateTable(
    rows: TableRowData[],
    availableHeightPerPage: number[],
    defaultRowHeight: number,
    config: TableContinuationConfig
  ): PaginatedTableSlice[] {
    const headerCount = Math.max(1, config.headerRowCount ?? 1);
    const headerRows = rows.slice(0, headerCount);
    const bodyRows = rows.slice(headerCount);

    const slices: PaginatedTableSlice[] = [];
    let currentBodyIndex = 0;
    let pageIdx = 0;

    while (currentBodyIndex < bodyRows.length && pageIdx < availableHeightPerPage.length) {
      const isFirst = pageIdx === 0;
      const budget = availableHeightPerPage[pageIdx];
      const headerHeight = headerCount * defaultRowHeight;
      const bannerHeight = isFirst ? 0 : 28;
      let remaining = budget - headerHeight - bannerHeight;

      const pageBody: TableRowData[] = [];
      while (currentBodyIndex < bodyRows.length) {
        const row = bodyRows[currentBodyIndex];
        const rHeight = row.heightPx ?? defaultRowHeight;
        if (remaining >= rHeight || pageBody.length === 0) {
          pageBody.push(row);
          remaining -= rHeight;
          currentBodyIndex++;
        } else {
          break;
        }
      }

      slices.push({
        pageIndex: pageIdx,
        isFirstPage: isFirst,
        continuationBannerHtml: isFirst ? undefined : this.renderContinuationBanner(config),
        headerRows: isFirst || config.repeatHeader !== false ? headerRows : [],
        bodyRows: pageBody,
        totalRowsOnPage: (isFirst || config.repeatHeader !== false ? headerRows.length : 0) + pageBody.length
      });

      pageIdx++;
    }

    return slices;
  }
}
