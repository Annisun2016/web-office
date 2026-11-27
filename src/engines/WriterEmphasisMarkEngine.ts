export type EmphasisStyle = "dot" | "proper-noun" | "wavy-underline";

export interface EmphasisSegment {
  text: string;
  style: EmphasisStyle;
}

export class WriterEmphasisMarkEngine {
  public static renderEmphasisText(text: string, style: EmphasisStyle): string {
    if (!text) return "";

    if (style === "dot") {
      return this.renderEmphasisDots(text);
    }
    if (style === "proper-noun") {
      return this.renderProperNoun(text);
    }
    return this.renderWavyUnderline(text);
  }

  private static renderEmphasisDots(text: string): string {
    // GB/T 15834-2011: 汉字下方居中着重号小圆点
    const spans = Array.from(text)
      .map(
        (ch) =>
          `<span class="wo-emphasis-char" style="display:inline-block;position:relative;text-align:center;"><span style="position:relative;z-index:1;">${ch}</span><span class="wo-emphasis-dot" style="position:absolute;left:50%;bottom:-4px;transform:translateX(-50%);font-size:10px;line-height:1;pointer-events:none;">•</span></span>`
      )
      .join("");

    return `<span class="wo-emphasis-mark-group" style="text-emphasis:dot;text-emphasis-position:under;">${spans}</span>`;
  }

  private static renderProperNoun(text: string): string {
    // 专名号：文字下方连续直线
    return `<span class="wo-proper-noun-mark" style="border-bottom:1.5px solid currentColor;padding-bottom:1px;display:inline;">${text}</span>`;
  }

  private static renderWavyUnderline(text: string): string {
    return `<span class="wo-wavy-underline-mark" style="text-decoration:underline wavy currentColor;text-underline-offset:3px;">${text}</span>`;
  }
}
