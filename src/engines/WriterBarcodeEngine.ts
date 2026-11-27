export interface BarcodeRenderOptions {
  heightMm?: number;
  moduleWidthMm?: number;
  showText?: boolean;
  fontSizePx?: number;
}

export class WriterBarcodeEngine {
  private static readonly CODE128_PATTERNS: string[] = [
    "212222", "222122", "222221", "121223", "121322", "131222", "122213", "122312", "132212", "221213",
    "221312", "231212", "112232", "122132", "122231", "113222", "123122", "123221", "223211", "221132",
    "221231", "213212", "223112", "312131", "311222", "321122", "321221", "312212", "322112", "322211",
    "212123", "212321", "232121", "111323", "131123", "131321", "112313", "132113", "132311", "211313",
    "231113", "231311", "112133", "112331", "132131", "113123", "113321", "133121", "313121", "211331",
    "231131", "213113", "213311", "213131", "311123", "311321", "331121", "312113", "312311", "332111",
    "314111", "221411", "431111", "111224", "111422", "121124", "121421", "141122", "141221", "112214",
    "112412", "122114", "122411", "142112", "142211", "241211", "221114", "413111", "241112", "134111",
    "111242", "121142", "121241", "114212", "124112", "124211", "411212", "421112", "421211", "212141",
    "214121", "412121", "111143", "111341", "131141", "114113", "114311", "411113", "411311", "113141",
    "114131", "311141", "411131", "211412", "211214", "211232", "2331112"
  ];
  private static readonly START_CODE_B = 104;
  private static readonly STOP_CODE_PATTERN = "2331112";

  public static encodeCode128B(text: string): number[] {
    const codes: number[] = [this.START_CODE_B];
    let checksum = this.START_CODE_B;

    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i) - 32;
      codes.push(code);
      checksum += code * (i + 1);
    }

    codes.push(checksum % 103);
    return codes;
  }

  public static generateBarcodeSvg(text: string, options?: BarcodeRenderOptions): string {
    const codes = this.encodeCode128B(text);
    const patterns: string[] = codes.map((c) => this.CODE128_PATTERNS[c]);
    patterns.push(this.STOP_CODE_PATTERN);

    const bars = this.buildBarModules(patterns);
    const heightMm = options?.heightMm ?? 15;
    const moduleW = options?.moduleWidthMm ?? 0.3;
    const showText = options?.showText ?? true;
    const totalModules = bars.length;
    const totalWidthMm = totalModules * moduleW;

    const pathD = this.buildSvgPath(bars, heightMm, moduleW);
    const textHtml = showText ? this.buildSvgText(text, totalWidthMm, heightMm) : "";
    const totalHeightMm = showText ? heightMm + 4 : heightMm;

    return `<svg xmlns="http://www.w3.org/2000/svg" width="${totalWidthMm.toFixed(1)}mm" height="${totalHeightMm.toFixed(1)}mm" viewBox="0 0 ${totalWidthMm.toFixed(1)} ${totalHeightMm.toFixed(1)}">
      <path d="${pathD}" fill="#000000"/>
      ${textHtml}
    </svg>`;
  }

  private static buildBarModules(patterns: string[]): boolean[] {
    const modules: boolean[] = [];
    for (const pat of patterns) {
      let isBlack = true;
      for (const ch of pat) {
        const len = parseInt(ch, 10);
        for (let i = 0; i < len; i++) {
          modules.push(isBlack);
        }
        isBlack = !isBlack;
      }
    }
    return modules;
  }

  private static buildSvgPath(bars: boolean[], height: number, moduleW: number): string {
    let d = "";
    for (let i = 0; i < bars.length; i++) {
      if (bars[i]) {
        const x = (i * moduleW).toFixed(2);
        d += `M${x},0h${moduleW.toFixed(2)}v${height}h-${moduleW.toFixed(2)}z `;
      }
    }
    return d.trim();
  }

  private static buildSvgText(text: string, totalWidth: number, barcodeHeight: number): string {
    const centerX = (totalWidth / 2).toFixed(1);
    const y = (barcodeHeight + 3.2).toFixed(1);
    return `<text x="${centerX}" y="${y}" text-anchor="middle" font-family="monospace" font-size="2.8mm" fill="#000000">${text}</text>`;
  }
}
