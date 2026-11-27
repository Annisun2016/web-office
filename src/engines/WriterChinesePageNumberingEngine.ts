export type PageNumberFormat = "hyphen" | "chinese-ratio" | "dot" | "bracket";

export interface ChinesePageNumberConfig {
  currentPage: number;
  totalPages: number;
  format?: PageNumberFormat;
  alignment?: "center" | "left" | "right" | "mirror-outside";
}

export class WriterChinesePageNumberingEngine {
  public static formatPageString(currentPage: number, totalPages: number, format: PageNumberFormat): string {
    switch (format) {
      case "hyphen":
        return `— ${currentPage} —`;
      case "chinese-ratio":
        return `第 ${currentPage} 页，共 ${totalPages} 页`;
      case "dot":
        return `· ${currentPage} ·`;
      case "bracket":
        return `（${currentPage}）`;
      default:
        return String(currentPage);
    }
  }

  public static resolveAlignment(
    currentPage: number,
    alignment: "center" | "left" | "right" | "mirror-outside"
  ): "left" | "right" | "center" {
    if (alignment === "mirror-outside") {
      // 奇数页靠右（外侧），偶数页靠左（外侧）
      return currentPage % 2 !== 0 ? "right" : "left";
    }
    return alignment;
  }

  public static renderPageNumberFooter(config: ChinesePageNumberConfig): string {
    const format = config.format ?? "hyphen";
    const alignMode = config.alignment ?? "center";

    const text = this.formatPageString(config.currentPage, config.totalPages, format);
    const resolvedAlign = this.resolveAlignment(config.currentPage, alignMode);

    return `<div class="wo-chinese-page-footer" style="width:100%;text-align:${resolvedAlign};font-size:14px;font-family:sans-serif;color:#334155;padding:8px 0;">${text}</div>`;
  }
}
