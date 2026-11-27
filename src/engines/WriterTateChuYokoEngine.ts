function escapeTcyXml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export interface TateChuYokoSegment {
  isTateChuYoko: boolean;
  text: string;
  scaleX?: number;
}

export class WriterTateChuYokoEngine {
  public static calculateScaleX(text: string): number {
    const len = text.length;
    if (len <= 2) return 1.0;
    if (len === 3) return 0.72;
    if (len === 4) return 0.54;
    return Math.max(0.4, 2.0 / len);
  }

  public static autoSegmentVerticalText(text: string, maxDigits = 4): TateChuYokoSegment[] {
    const segments: TateChuYokoSegment[] = [];
    const regex = new RegExp(`(\\b\\d{2,${maxDigits}}\\b|[A-Za-z0-9]{2,${maxDigits}})`, "g");
    let lastIndex = 0;
    let match: RegExpExecArray | null = regex.exec(text);
    while (match !== null) {
      const start = match.index;
      if (start > lastIndex) {
        segments.push({ isTateChuYoko: false, text: text.substring(lastIndex, start) });
      }
      const matchText = match[0]!;
      segments.push({
        isTateChuYoko: true,
        text: matchText,
        scaleX: WriterTateChuYokoEngine.calculateScaleX(matchText)
      });
      lastIndex = start + matchText.length;
      match = regex.exec(text);
    }
    if (lastIndex < text.length) {
      segments.push({ isTateChuYoko: false, text: text.substring(lastIndex) });
    }
    return segments;
  }

  public static renderTateChuYokoHtml(text: string, maxDigits = 4): string {
    const segments = WriterTateChuYokoEngine.autoSegmentVerticalText(text, maxDigits);
    const spans = segments
      .map((seg) => {
        const safeText = escapeTcyXml(seg.text);
        if (!seg.isTateChuYoko) return safeText;
        const scaleX = seg.scaleX ?? 1.0;
        const transformStyle = scaleX < 1.0 ? `display:inline-block;transform:scaleX(${scaleX});transform-origin:center;` : "";
        return `<span class="wo-tate-chu-yoko" data-wo-tcy="1" data-wo-tcy-compress="1" style="text-combine-upright:all;-webkit-text-combine:horizontal;${transformStyle}">${safeText}</span>`;
      })
      .join("");
    return `<div class="wo-vertical-writing-container" style="writing-mode:vertical-rl;text-orientation:mixed;font-family:SimSun,serif;line-height:1.6;">${spans}</div>`;
  }

  public static renderOpenXmlVerticalRun(text: string, maxDigits = 4): string {
    const segments = WriterTateChuYokoEngine.autoSegmentVerticalText(text, maxDigits);
    return segments
      .map((seg) => {
        const safeText = escapeTcyXml(seg.text);
        if (!seg.isTateChuYoko) {
          return `<w:r><w:t>${safeText}</w:t></w:r>`;
        }
        return `<w:r><w:rPr><w:eastAsianLayout w:id="1" w:vert="1" w:vertCompress="1"/></w:rPr><w:t>${safeText}</w:t></w:r>`;
      })
      .join("");
  }
}
