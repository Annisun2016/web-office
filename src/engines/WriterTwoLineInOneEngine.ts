export type TwoLineBracketKind = "none" | "parentheses" | "square" | "curly" | "angle";

export interface TwoLineInOneConfig {
  firstLineText: string;
  secondLineText: string;
  brackets?: TwoLineBracketKind;
  baseFontSizePt?: number;
}

export interface TwoLineRenderResult {
  html: string;
  openXmlSnippet: string;
  effectiveHeightPx: number;
}

export class WriterTwoLineInOneEngine {
  private static renderBracketSvg(
    bracket: TwoLineBracketKind,
    height: number,
    isLeft: boolean
  ): string {
    if (bracket === "none") return "";
    const stroke = "#0f172a";
    const w = 8;
    const h = height;

    if (bracket === "curly") {
      const mid = h / 2;
      const path = isLeft
        ? `M ${w - 1} 1 Q 2 1 2 ${mid / 2} Q 2 ${mid - 2} 1 ${mid} Q 2 ${mid + 2} 2 ${mid + mid / 2} Q 2 ${h - 1} ${w - 1} ${h - 1}`
        : `M 1 1 Q ${w - 2} 1 ${w - 2} ${mid / 2} Q ${w - 2} ${mid - 2} ${w - 1} ${mid} Q ${w - 2} ${mid + 2} ${w - 2} ${mid + mid / 2} Q ${w - 2} ${h - 1} 1 ${h - 1}`;
      return `<svg width="${w}" height="${h}" style="vertical-align:middle;"><path d="${path}" fill="none" stroke="${stroke}" stroke-width="1.2" /></svg>`;
    }

    if (bracket === "parentheses") {
      const path = isLeft
        ? `M ${w - 1} 1 Q 1 ${h / 2} ${w - 1} ${h - 1}`
        : `M 1 1 Q ${w - 1} ${h / 2} 1 ${h - 1}`;
      return `<svg width="${w}" height="${h}" style="vertical-align:middle;"><path d="${path}" fill="none" stroke="${stroke}" stroke-width="1.2" /></svg>`;
    }

    if (bracket === "square") {
      const path = isLeft
        ? `M ${w - 1} 1 L 2 1 L 2 ${h - 1} L ${w - 1} ${h - 1}`
        : `M 1 1 L ${w - 2} 1 L ${w - 2} ${h - 1} L 1 ${h - 1}`;
      return `<svg width="${w}" height="${h}" style="vertical-align:middle;"><path d="${path}" fill="none" stroke="${stroke}" stroke-width="1.2" /></svg>`;
    }

    // angle
    const path = isLeft
      ? `M ${w - 1} 1 L 2 ${h / 2} L ${w - 1} ${h - 1}`
      : `M 1 1 L ${w - 2} ${h / 2} L 1 ${h - 1}`;
    return `<svg width="${w}" height="${h}" style="vertical-align:middle;"><path d="${path}" fill="none" stroke="${stroke}" stroke-width="1.2" /></svg>`;
  }

  public static renderTwoLineInOne(config: TwoLineInOneConfig): TwoLineRenderResult {
    const basePt = config.baseFontSizePt ?? 12;
    const subPt = Math.max(6, Math.round(basePt * 0.5));
    const totalHeightPx = Math.round(basePt * 1.8);
    const bracketKind = config.brackets ?? "none";

    const leftBracket = WriterTwoLineInOneEngine.renderBracketSvg(bracketKind, totalHeightPx, true);
    const rightBracket = WriterTwoLineInOneEngine.renderBracketSvg(bracketKind, totalHeightPx, false);

    const html = `<span class="wo-two-line-in-one" style="display:inline-flex;align-items:center;vertical-align:middle;line-height:1;margin:0 2px;">
      ${leftBracket}
      <span style="display:inline-flex;flex-direction:column;font-size:${subPt}pt;line-height:1.1;text-align:center;padding:0 1px;">
        <span>${config.firstLineText}</span>
        <span>${config.secondLineText}</span>
      </span>
      ${rightBracket}
    </span>`;

    const openXmlBracketVal = bracketKind === "none" ? "none" : bracketKind === "curly" ? "curly" : bracketKind === "square" ? "square" : bracketKind === "angle" ? "angle" : "round";

    const openXmlSnippet = `<w:r>
      <w:rPr><w:eastAsianLayout w:id="1" w:combine="1" w:combineBrackets="${openXmlBracketVal}"/></w:rPr>
      <w:t>${config.firstLineText}${config.secondLineText}</w:t>
    </w:r>`;

    return { html, openXmlSnippet, effectiveHeightPx: totalHeightPx };
  }
}
