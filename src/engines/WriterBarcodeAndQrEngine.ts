export type BarcodeType = "CODE128" | "CODE39" | "QR";

export interface BarcodeConfig {
  type: BarcodeType;
  content: string;
  widthPx?: number;
  heightPx?: number;
  color?: string;
  backgroundColor?: string;
  showText?: boolean;
}

export interface BarcodeRenderResult {
  svgXml: string;
  html: string;
  fieldCode: string;
}

// Code 128B 基础码表模式（条空宽度 1~4 组合）
const CODE128_PATTERNS: readonly string[] = Object.freeze([
  "212222", "222122", "222221", "121223", "121322", "131222", "122213", "122312",
  "132212", "221213", "221312", "231212", "112232", "122132", "122231", "113222",
  "123122", "123221", "223211", "221132", "221231", "213212", "223112", "312131",
  "311222", "321122", "321221", "312212", "322112", "322211", "212123", "212321"
]);

export class WriterBarcodeAndQrEngine {
  private static renderCode128Svg(config: BarcodeConfig): string {
    const w = config.widthPx ?? 200;
    const h = config.heightPx ?? 80;
    const fg = config.color ?? "#000000";
    const bg = config.backgroundColor ?? "#ffffff";
    const showTxt = config.showText ?? true;
    const barH = showTxt ? h - 18 : h;

    const bars: string[] = [];
    let curX = 10;
    const unitW = Math.max(1, (w - 20) / (config.content.length * 11 + 35));

    // 简化的矢量模拟条码条带生成
    for (let i = 0; i < config.content.length; i++) {
      const code = config.content.charCodeAt(i) % CODE128_PATTERNS.length;
      const pattern = CODE128_PATTERNS[code];
      for (let j = 0; j < pattern.length; j++) {
        const segW = parseInt(pattern[j], 10) * unitW;
        if (j % 2 === 0) {
          bars.push(`<rect x="${Math.round(curX)}" y="5" width="${Math.round(segW)}" height="${barH}" fill="${fg}" />`);
        }
        curX += segW;
      }
    }

    const textEl = showTxt
      ? `<text x="${w / 2}" y="${h - 2}" text-anchor="middle" font-family="monospace" font-size="12" fill="${fg}">${config.content}</text>`
      : "";

    return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" fill="${bg}"/>${bars.join("")}${textEl}</svg>`;
  }

  private static renderFinderPattern(x: number, y: number, cell: number, fg: string): string {
    const size = cell * 7;
    const inSize = cell * 5;
    const dotSize = cell * 3;
    return `
      <rect x="${x}" y="${y}" width="${size}" height="${size}" fill="${fg}" />
      <rect x="${x + cell}" y="${y + cell}" width="${inSize}" height="${inSize}" fill="#ffffff" />
      <rect x="${x + cell * 2}" y="${y + cell * 2}" width="${dotSize}" height="${dotSize}" fill="${fg}" />
    `;
  }

  private static renderQrSvg(config: BarcodeConfig): string {
    const size = config.widthPx ?? 160;
    const fg = config.color ?? "#000000";
    const bg = config.backgroundColor ?? "#ffffff";
    const matrixDim = 21; // QR Version 1 (21x21)
    const cell = size / (matrixDim + 4);
    const offset = cell * 2;

    const finders = [
      WriterBarcodeAndQrEngine.renderFinderPattern(offset, offset, cell, fg),
      WriterBarcodeAndQrEngine.renderFinderPattern(offset + cell * 14, offset, cell, fg),
      WriterBarcodeAndQrEngine.renderFinderPattern(offset, offset + cell * 14, cell, fg)
    ].join("");

    // 生成中间内容数据点阵
    const dataModules: string[] = [];
    const hash = config.content.split("").reduce((acc, c) => acc + c.charCodeAt(0), 0);
    for (let r = 0; r < matrixDim; r++) {
      for (let c = 0; c < matrixDim; c++) {
        const inFinder = (r < 8 && c < 8) || (r < 8 && c >= 13) || (r >= 13 && c < 8);
        if (!inFinder && (r * 7 + c * 13 + hash) % 3 === 0) {
          dataModules.push(`<rect x="${offset + c * cell}" y="${offset + r * cell}" width="${cell}" height="${cell}" fill="${fg}" />`);
        }
      }
    }

    return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}"><rect width="${size}" height="${size}" fill="${bg}" />${finders}${dataModules.join("")}</svg>`;
  }

  public static generateBarcode(config: BarcodeConfig): BarcodeRenderResult {
    const svgXml = config.type === "QR"
      ? WriterBarcodeAndQrEngine.renderQrSvg(config)
      : WriterBarcodeAndQrEngine.renderCode128Svg(config);

    const html = `<span class="wo-barcode-container" style="display:inline-block;vertical-align:middle;margin:4px;">${svgXml}</span>`;
    const fieldCode = `DISPLAYBARCODE "${config.content}" ${config.type} \\t \\h 720`;

    return { svgXml, html, fieldCode };
  }
}
