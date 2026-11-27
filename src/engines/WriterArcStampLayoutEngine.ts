/**
 * 印章弧形扇形排列与艺术字极坐标排版引擎（35.3）
 * 基于极坐标几何模型计算环绕圆弧各字符的中心坐标与切线旋转角，输出原生矢量 SVG
 */

export interface IArcGlyphPlacement {
  char: string;
  x: number;
  y: number;
  angleDeg: number;
}

export interface IArcStampLayoutConfig {
  text: string;
  radiusPx: number;
  centerX?: number;
  centerY?: number;
  arcSpanDeg?: number;
  startAngleDeg?: number;
  fontSizePx?: number;
  color?: string;
  includeOuterBorder?: boolean;
  includeCenterStar?: boolean;
}

export interface IArcStampLayoutResult {
  glyphs: IArcGlyphPlacement[];
  svgMarkup: string;
  diameterPx: number;
}

export class WriterArcStampLayoutEngine {
  public static computeGlyphPlacements(
    config: IArcStampLayoutConfig
  ): IArcGlyphPlacement[] {
    const chars = Array.from(config.text.trim());
    if (chars.length === 0) return [];

    const radius = Math.max(16, config.radiusPx);
    const centerX = config.centerX ?? radius + 20;
    const centerY = config.centerY ?? radius + 20;
    const spanDeg = Math.min(320, Math.max(30, config.arcSpanDeg ?? 230));
    const startDeg = config.startAngleDeg ?? -90 - spanDeg / 2;
    const stepDeg = chars.length > 1 ? spanDeg / (chars.length - 1) : 0;

    return chars.map((char, index) => {
      const polarDeg = chars.length === 1 ? -90 : startDeg + index * stepDeg;
      const rad = (polarDeg * Math.PI) / 180;
      return {
        char,
        x: Number((centerX + radius * Math.cos(rad)).toFixed(2)),
        y: Number((centerY + radius * Math.sin(rad)).toFixed(2)),
        angleDeg: Number((polarDeg + 90).toFixed(2))
      };
    });
  }

  public static renderArcStampSvg(config: IArcStampLayoutConfig): IArcStampLayoutResult {
    const radius = Math.max(16, config.radiusPx);
    const diameterPx = (radius + 20) * 2;
    const centerX = config.centerX ?? radius + 20;
    const centerY = config.centerY ?? radius + 20;
    const color = config.color ?? "#D32F2F";
    const fontSize = config.fontSizePx ?? Math.max(12, Math.round(radius * 0.24));

    const glyphs = this.computeGlyphPlacements({ ...config, centerX, centerY });
    const parts: string[] = [
      `<svg xmlns="http://www.w3.org/2000/svg" width="${diameterPx}" height="${diameterPx}" viewBox="0 0 ${diameterPx} ${diameterPx}">`
    ];

    if (config.includeOuterBorder !== false) {
      parts.push(
        `<circle cx="${centerX}" cy="${centerY}" r="${radius + 14}" fill="none" stroke="${color}" stroke-width="3.5" />`
      );
    }
    if (config.includeCenterStar !== false) {
      parts.push(this.buildFivePointStar(centerX, centerY, radius * 0.34, color));
    }
    for (const glyph of glyphs) {
      const safeChar = this.escapeXml(glyph.char);
      parts.push(
        `<text x="${glyph.x}" y="${glyph.y}" fill="${color}" font-size="${fontSize}" font-family="SimSun, STSong, serif" font-weight="bold" text-anchor="middle" dominant-baseline="central" transform="rotate(${glyph.angleDeg} ${glyph.x} ${glyph.y})">${safeChar}</text>`
      );
    }
    parts.push("</svg>");

    return { glyphs, svgMarkup: parts.join(""), diameterPx };
  }

  private static buildFivePointStar(
    cx: number,
    cy: number,
    outerR: number,
    color: string
  ): string {
    const innerR = outerR * 0.382;
    const points: string[] = [];
    for (let index = 0; index < 10; index += 1) {
      const r = index % 2 === 0 ? outerR : innerR;
      const deg = -90 + index * 36;
      const rad = (deg * Math.PI) / 180;
      const px = (cx + r * Math.cos(rad)).toFixed(2);
      const py = (cy + r * Math.sin(rad)).toFixed(2);
      points.push(`${px},${py}`);
    }
    return `<polygon points="${points.join(" ")}" fill="${color}" />`;
  }

  private static escapeXml(raw: string): string {
    return raw
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }
}
