export interface DynamicSecurityWatermarkOptions {
  userName: string;
  userCode: string;
  timestamp?: string;
  opacity?: number;
  rotationDeg?: number;
  tileWidthPx?: number;
  tileHeightPx?: number;
}

export class WriterDynamicSecurityWatermarkEngine {
  public static generateWatermarkOverlay(options: DynamicSecurityWatermarkOptions): string {
    const opacity = options.opacity ?? 0.12;
    const rotation = options.rotationDeg ?? -30;
    const tileW = options.tileWidthPx ?? 240;
    const tileH = options.tileHeightPx ?? 160;
    const time = options.timestamp ?? new Date().toISOString().replace("T", " ").substring(0, 19);

    const line1 = `${options.userName} ${options.userCode}`;
    const line2 = time;

    const svgPattern = this.buildPatternSvg(tileW, tileH, rotation, line1, line2, opacity);
    const base64Svg = this.toBase64(svgPattern);

    return `<div class="wo-security-watermark-overlay" style="position:fixed;top:0;left:0;width:100vw;height:100vh;pointer-events:none;user-select:none;z-index:99999;background-image:url('data:image/svg+xml;base64,${base64Svg}');background-repeat:repeat;"></div>`;
  }

  private static buildPatternSvg(
    w: number,
    h: number,
    rot: number,
    line1: string,
    line2: string,
    opacity: number
  ): string {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
      <text x="${w / 2}" y="${h / 2 - 8}" text-anchor="middle" transform="rotate(${rot} ${w / 2} ${h / 2})" font-family="sans-serif" font-size="12px" fill="rgba(15,23,42,${opacity})">${line1}</text>
      <text x="${w / 2}" y="${h / 2 + 10}" text-anchor="middle" transform="rotate(${rot} ${w / 2} ${h / 2})" font-family="sans-serif" font-size="10px" fill="rgba(15,23,42,${opacity})">${line2}</text>
    </svg>`;
  }

  private static toBase64(str: string): string {
    // 纯无依赖 Base64 编码，兼容 Node 与浏览器环境
    const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=";
    const utf8Str = unescape(encodeURIComponent(str));
    let output = "";

    for (let i = 0; i < utf8Str.length; i += 3) {
      const c1 = utf8Str.charCodeAt(i);
      const c2 = i + 1 < utf8Str.length ? utf8Str.charCodeAt(i + 1) : NaN;
      const c3 = i + 2 < utf8Str.length ? utf8Str.charCodeAt(i + 2) : NaN;

      const e1 = c1 >> 2;
      const e2 = ((c1 & 3) << 4) | (isNaN(c2) ? 0 : c2 >> 4);
      const e3 = isNaN(c2) ? 64 : ((c2 & 15) << 2) | (isNaN(c3) ? 0 : c3 >> 6);
      const e4 = isNaN(c3) ? 64 : c3 & 63;

      output += chars.charAt(e1) + chars.charAt(e2) + chars.charAt(e3) + chars.charAt(e4);
    }

    return output;
  }
}

