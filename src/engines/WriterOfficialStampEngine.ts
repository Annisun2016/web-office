export type StampShape = "round" | "oval";

export interface OfficialStampConfig {
  companyName: string;
  subText?: string; // 如 "合同专用章" 或防伪码
  shape?: StampShape;
  sizePx?: number;
  color?: string;
  opacity?: number;
}

export interface CrossPageStampSlice {
  pageIndex: number;
  totalPageCount: number;
  sliceSvgXml: string;
  sliceHtml: string;
}

export class WriterOfficialStampEngine {
  private static renderStarSvg(cx: number, cy: number, r: number, color: string): string {
    const points: string[] = [];
    for (let i = 0; i < 5; i++) {
      const outerAngle = (i * 72 - 90) * (Math.PI / 180);
      const innerAngle = ((i * 72 + 36) - 90) * (Math.PI / 180);
      points.push(`${cx + r * Math.cos(outerAngle)},${cy + r * Math.sin(outerAngle)}`);
      points.push(`${cx + (r * 0.4) * Math.cos(innerAngle)},${cy + (r * 0.4) * Math.sin(innerAngle)}`);
    }
    return `<polygon points="${points.join(" ")}" fill="${color}" />`;
  }

  public static generateStampSvg(config: OfficialStampConfig): string {
    const size = config.sizePx ?? 160;
    const color = config.color ?? "#dc2626"; // 印泥朱红
    const opacity = config.opacity ?? 0.88;
    const half = size / 2;
    const borderR = half - 4;

    const star = WriterOfficialStampEngine.renderStarSvg(half, half, size * 0.16, color);
    const subText = config.subText
      ? `<text x="${half}" y="${half + size * 0.28}" text-anchor="middle" font-size="${Math.round(size * 0.09)}" fill="${color}" font-family="SimSun,serif" font-weight="700">${config.subText}</text>`
      : "";

    // 沿弧线排列单位名（生成 SVG textPath）
    const pathId = `stamp-arc-${Math.random().toString(36).substring(2, 8)}`;
    const arcR = half * 0.72;
    const arcPath = `M ${half - arcR} ${half} A ${arcR} ${arcR} 0 1 1 ${half + arcR} ${half}`;

    return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" class="wo-official-stamp" style="mix-blend-mode:multiply;opacity:${opacity};">
      <defs><path id="${pathId}" d="${arcPath}" fill="none"/></defs>
      <circle cx="${half}" cy="${half}" r="${borderR}" fill="none" stroke="${color}" stroke-width="3.5" />
      ${star}
      <text fill="${color}" font-size="${Math.round(size * 0.11)}" font-family="SimSun,serif" font-weight="bold">
        <textPath href="#${pathId}" startOffset="50%" text-anchor="middle">${config.companyName}</textPath>
      </text>
      ${subText}
    </svg>`;
  }

  public static generateCrossPageSlices(
    config: OfficialStampConfig,
    totalPages: number
  ): CrossPageStampSlice[] {
    const size = config.sizePx ?? 160;
    const fullSvg = WriterOfficialStampEngine.generateStampSvg(config);
    const sliceWidth = size / totalPages;
    const slices: CrossPageStampSlice[] = [];

    for (let i = 0; i < totalPages; i++) {
      const minX = i * sliceWidth;
      const sliceSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.round(sliceWidth)}" height="${size}" viewBox="${minX} 0 ${sliceWidth} ${size}" class="wo-cross-stamp-slice" style="mix-blend-mode:multiply;">${fullSvg}</svg>`;

      const sliceHtml = `<div class="wo-contract-sealing-stamp" style="position:absolute;right:0;top:45%;transform:translateY(-50%);width:${Math.round(sliceWidth)}px;height:${size}px;overflow:hidden;pointer-events:none;z-index:90;">${sliceSvg}</div>`;

      slices.push({
        pageIndex: i,
        totalPageCount: totalPages,
        sliceSvgXml: sliceSvg,
        sliceHtml
      });
    }
    return slices;
  }
}
