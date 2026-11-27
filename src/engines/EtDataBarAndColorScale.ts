/**
 * 电子表格 (ET) 数据条 (Data Bar) 与色阶 (Color Scale) 计算渲染器
 * 支持双色/三色渐变色阶 RGB 线性插值与正负值水平数据条比例计算
 */

export interface IRgbColor {
  r: number;
  g: number;
  b: number;
}

export interface IEtDataBarResult {
  fillPercentage: number; // 0..100
  isNegative: boolean;
  barColor: string;
}

export class EtDataBarAndColorScale {
  public static computeDataBar(
    value: number,
    minVal: number,
    maxVal: number,
    positiveColor = "#638EC6",
    negativeColor = "#E06666"
  ): IEtDataBarResult {
    if (minVal >= maxVal) {
      return { fillPercentage: 0, isNegative: false, barColor: positiveColor };
    }

    const isNegative = value < 0;
    const barColor = isNegative ? negativeColor : positiveColor;

    if (minVal >= 0) {
      const pct = Math.max(0, Math.min(100, ((value - minVal) / (maxVal - minVal)) * 100));
      return { fillPercentage: pct, isNegative: false, barColor };
    }

    const maxAbs = Math.max(Math.abs(minVal), Math.abs(maxVal));
    const pct = Math.min(100, (Math.abs(value) / maxAbs) * 100);
    return { fillPercentage: pct, isNegative, barColor };
  }

  public static compute3ColorScale(
    value: number,
    minVal: number,
    midVal: number,
    maxVal: number,
    minColor: IRgbColor = { r: 248, g: 105, b: 107 }, // 红
    midColor: IRgbColor = { r: 255, g: 235, b: 132 }, // 黄
    maxColor: IRgbColor = { r: 99, g: 190, b: 123 }   // 绿
  ): string {
    if (value <= minVal) return this.rgbToString(minColor);
    if (value >= maxVal) return this.rgbToString(maxColor);

    if (value < midVal) {
      const factor = (value - minVal) / (midVal - minVal);
      return this.interpolateRgb(minColor, midColor, factor);
    } else {
      const factor = (value - midVal) / (maxVal - midVal);
      return this.interpolateRgb(midColor, maxColor, factor);
    }
  }

  private static interpolateRgb(c1: IRgbColor, c2: IRgbColor, factor: number): string {
    const f = Math.max(0, Math.min(1, factor));
    const r = Math.round(c1.r + (c2.r - c1.r) * f);
    const g = Math.round(c1.g + (c2.g - c1.g) * f);
    const b = Math.round(c1.b + (c2.b - c1.b) * f);
    return `rgb(${r}, ${g}, ${b})`;
  }

  private static rgbToString(c: IRgbColor): string {
    return `rgb(${c.r}, ${c.g}, ${c.b})`;
  }
}
