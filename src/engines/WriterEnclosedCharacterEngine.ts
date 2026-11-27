export type EnclosedShape = "circle" | "square" | "diamond" | "triangle";

export interface EnclosedCharConfig {
  text: string;
  shape: EnclosedShape;
  sizePx?: number;
  color?: string;
  strokeWidth?: number;
}

export interface EnclosedCharRenderResult {
  svgXml: string;
  html: string;
  eqFieldFormula: string;
}

export class WriterEnclosedCharacterEngine {
  private static calculateFontScaling(textLen: number): { scaleX: number; fontRatio: number } {
    if (textLen <= 1) return { scaleX: 1, fontRatio: 0.62 };
    if (textLen === 2) return { scaleX: 0.78, fontRatio: 0.56 };
    return { scaleX: 0.58, fontRatio: 0.48 };
  }

  private static renderShapeSvg(shape: EnclosedShape, size: number, color: string, strokeW: number): string {
    const half = size / 2;
    const r = half - strokeW;

    if (shape === "circle") {
      return `<circle cx="${half}" cy="${half}" r="${r}" fill="none" stroke="${color}" stroke-width="${strokeW}" />`;
    }
    if (shape === "square") {
      const inset = strokeW;
      const w = size - inset * 2;
      return `<rect x="${inset}" y="${inset}" width="${w}" height="${w}" fill="none" stroke="${color}" stroke-width="${strokeW}" />`;
    }
    if (shape === "diamond") {
      const pad = strokeW;
      const pts = `${half},${pad} ${size - pad},${half} ${half},${size - pad} ${pad},${half}`;
      return `<polygon points="${pts}" fill="none" stroke="${color}" stroke-width="${strokeW}" />`;
    }
    // triangle
    const topY = strokeW + 2;
    const btmY = size - strokeW;
    const pts = `${half},${topY} ${size - strokeW},${btmY} ${strokeW},${btmY}`;
    return `<polygon points="${pts}" fill="none" stroke="${color}" stroke-width="${strokeW}" />`;
  }

  public static renderEnclosedCharacter(config: EnclosedCharConfig): EnclosedCharRenderResult {
    const size = config.sizePx ?? 24;
    const color = config.color ?? "#0f172a";
    const strokeW = config.strokeWidth ?? 1.2;
    const text = String(config.text);

    const { scaleX, fontRatio } = WriterEnclosedCharacterEngine.calculateFontScaling(text.length);
    const fontSize = Math.round(size * fontRatio);
    const half = size / 2;
    const shapeSvg = WriterEnclosedCharacterEngine.renderShapeSvg(config.shape, size, color, strokeW);

    const transform = scaleX < 1 ? `transform="scale(${scaleX}, 1)" transform-origin="${half} ${half}"` : "";
    const textSvg = `<text x="${half}" y="${half + fontSize * 0.35}" text-anchor="middle" font-size="${fontSize}" fill="${color}" font-family="sans-serif" font-weight="500" ${transform}>${text}</text>`;

    const svgXml = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" class="wo-enclosed-char">${shapeSvg}${textSvg}</svg>`;

    const html = `<span class="wo-enclosed-char-inline" style="display:inline-flex;align-items:center;vertical-align:middle;margin:0 1px;">${svgXml}</span>`;

    const shapeSymbol = config.shape === "circle" ? "○" : config.shape === "square" ? "□" : "◇";
    const eqFieldFormula = `EQ \\o\\ac(${shapeSymbol},${text})`;

    return { svgXml, html, eqFieldFormula };
  }
}
