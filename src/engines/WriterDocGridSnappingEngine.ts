export interface DocGridConfig {
  linesPerPage: number;
  charsPerLine: number;
  pageWidthMm: number;
  pageHeightMm: number;
  marginTopMm: number;
  marginBottomMm: number;
  marginLeftMm: number;
  marginRightMm: number;
}

export const GBT9704_OFFICIAL_GRID: DocGridConfig = Object.freeze({
  linesPerPage: 22,
  charsPerLine: 28,
  pageWidthMm: 210,
  pageHeightMm: 297,
  marginTopMm: 37,
  marginBottomMm: 35,
  marginLeftMm: 28,
  marginRightMm: 26
});

export interface GridCellPosition {
  pageIndex: number;
  row: number;
  col: number;
  xMm: number;
  yMm: number;
  char: string;
}

export interface DocGridAlignedPage {
  pageIndex: number;
  cells: GridCellPosition[];
  linesCount: number;
}

export class WriterDocGridSnappingEngine {
  public static calculatePitches(config: DocGridConfig): {
    contentWidthMm: number;
    contentHeightMm: number;
    charPitchMm: number;
    linePitchMm: number;
  } {
    const contentWidthMm = config.pageWidthMm - config.marginLeftMm - config.marginRightMm;
    const contentHeightMm = config.pageHeightMm - config.marginTopMm - config.marginBottomMm;
    const charPitchMm = contentWidthMm / config.charsPerLine;
    const linePitchMm = contentHeightMm / config.linesPerPage;

    return { contentWidthMm, contentHeightMm, charPitchMm, linePitchMm };
  }

  public static getCellCoordinates(
    _pageIndex: number,
    row: number,
    col: number,
    config: DocGridConfig = GBT9704_OFFICIAL_GRID
  ): { xMm: number; yMm: number } {
    const { charPitchMm, linePitchMm } = WriterDocGridSnappingEngine.calculatePitches(config);
    const xMm = config.marginLeftMm + col * charPitchMm;
    const yMm = config.marginTopMm + row * linePitchMm;
    return {
      xMm: Math.round(xMm * 100) / 100,
      yMm: Math.round(yMm * 100) / 100
    };
  }

  public static alignTextToDocGrid(
    paragraphs: readonly string[],
    config: DocGridConfig = GBT9704_OFFICIAL_GRID
  ): DocGridAlignedPage[] {
    const pages: DocGridAlignedPage[] = [];
    let curPageIndex = 0;
    let curRow = 0;
    let curCells: GridCellPosition[] = [];

    const flushPage = () => {
      pages.push({ pageIndex: curPageIndex, cells: curCells, linesCount: curRow });
      curPageIndex++;
      curRow = 0;
      curCells = [];
    };

    for (const para of paragraphs) {
      let col = 0;
      for (const char of Array.from(para)) {
        if (col >= config.charsPerLine) {
          col = 0;
          curRow++;
          if (curRow >= config.linesPerPage) flushPage();
        }
        const { xMm, yMm } = WriterDocGridSnappingEngine.getCellCoordinates(curPageIndex, curRow, col, config);
        curCells.push({ pageIndex: curPageIndex, row: curRow, col, xMm, yMm, char });
        col++;
      }
      curRow++; // 段末硬换行
      if (curRow >= config.linesPerPage) flushPage();
    }

    if (curCells.length > 0 || pages.length === 0) {
      pages.push({ pageIndex: curPageIndex, cells: curCells, linesCount: curRow });
    }
    return pages;
  }

  public static renderGridPageHtml(page: DocGridAlignedPage, config: DocGridConfig = GBT9704_OFFICIAL_GRID): string {
    const { charPitchMm, linePitchMm } = WriterDocGridSnappingEngine.calculatePitches(config);
    const charsHtml = page.cells.map((c) => {
      return `<span style="position:absolute;left:${c.xMm}mm;top:${c.yMm}mm;width:${charPitchMm}mm;height:${linePitchMm}mm;display:flex;align-items:center;justify-content:center;font-size:16pt;font-family:'FangSong_GB2312',FangSong,serif;">${c.char}</span>`;
    }).join("");

    return `<div class="wo-docgrid-page" data-page-index="${page.pageIndex}" style="position:relative;width:${config.pageWidthMm}mm;height:${config.pageHeightMm}mm;background:#ffffff;box-sizing:border-box;">${charsHtml}</div>`;
  }
}
