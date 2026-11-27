/**
 * 颜色对话框的颜色换算：十六进制、RGB、HSL（0–255，与原版颜色对话框一致）、CMYK（0–100）。
 * 依据见 docs/writer-provenance.json 的 ColorDialog 条目。
 */

export interface RgbColor {
  red: number;
  green: number;
  blue: number;
}

export interface HslColor {
  hue: number;
  saturation: number;
  luminance: number;
}

export interface CmykColor {
  cyan: number;
  magenta: number;
  yellow: number;
  black: number;
}

export type ColorModeKind = "rgb" | "hsl" | "cmyk";

const CHANNEL_MAX = 255;
const PERCENT_MAX = 100;
const HEX_REGEX = /^#?([A-Fa-f0-9]{6})$/;
const CSS_RGB_REGEX = /rgba?\((\d+),\s*(\d+),\s*(\d+)/;

function clampChannel(value: number, maxValue: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(maxValue, Math.max(0, Math.round(value)));
}

export function parseHexColor(rawText: string): RgbColor | null {
  const match = rawText.trim().match(HEX_REGEX);
  if (!match) return null;
  const packed = Number.parseInt(match[1], 16);
  return { red: (packed >> 16) & 0xff, green: (packed >> 8) & 0xff, blue: packed & 0xff };
}

/** 接受 #rrggbb 或 rgb(r, g, b)，无法识别时返回黑色。 */
export function parseCssColor(cssColor: string): RgbColor {
  const fromHex = parseHexColor(cssColor);
  if (fromHex) return fromHex;
  const match = cssColor.match(CSS_RGB_REGEX);
  if (!match) return { red: 0, green: 0, blue: 0 };
  return { red: Number(match[1]), green: Number(match[2]), blue: Number(match[3]) };
}

export function formatHexColor(rgb: RgbColor): string {
  const parts = [rgb.red, rgb.green, rgb.blue].map((channel) => clampChannel(channel, CHANNEL_MAX).toString(16).padStart(2, "0"));
  return `#${parts.join("")}`;
}

export function rgbToHsl(rgb: RgbColor): HslColor {
  const red = rgb.red / CHANNEL_MAX;
  const green = rgb.green / CHANNEL_MAX;
  const blue = rgb.blue / CHANNEL_MAX;
  const maxValue = Math.max(red, green, blue);
  const minValue = Math.min(red, green, blue);
  const lightness = (maxValue + minValue) / 2;
  const delta = maxValue - minValue;
  if (delta === 0) return { hue: 0, saturation: 0, luminance: clampChannel(lightness * CHANNEL_MAX, CHANNEL_MAX) };
  const saturation = lightness > 0.5 ? delta / (2 - maxValue - minValue) : delta / (maxValue + minValue);
  let hueSixths: number;
  if (maxValue === red) hueSixths = (green - blue) / delta + (green < blue ? 6 : 0);
  else if (maxValue === green) hueSixths = (blue - red) / delta + 2;
  else hueSixths = (red - green) / delta + 4;
  return {
    hue: clampChannel((hueSixths / 6) * CHANNEL_MAX, CHANNEL_MAX),
    saturation: clampChannel(saturation * CHANNEL_MAX, CHANNEL_MAX),
    luminance: clampChannel(lightness * CHANNEL_MAX, CHANNEL_MAX)
  };
}

function hueToChannel(lowValue: number, highValue: number, hueFraction: number): number {
  let wrapped = hueFraction;
  if (wrapped < 0) wrapped += 1;
  if (wrapped > 1) wrapped -= 1;
  if (wrapped < 1 / 6) return lowValue + (highValue - lowValue) * 6 * wrapped;
  if (wrapped < 1 / 2) return highValue;
  if (wrapped < 2 / 3) return lowValue + (highValue - lowValue) * (2 / 3 - wrapped) * 6;
  return lowValue;
}

export function hslToRgb(hsl: HslColor): RgbColor {
  const hueFraction = clampChannel(hsl.hue, CHANNEL_MAX) / CHANNEL_MAX;
  const saturation = clampChannel(hsl.saturation, CHANNEL_MAX) / CHANNEL_MAX;
  const lightness = clampChannel(hsl.luminance, CHANNEL_MAX) / CHANNEL_MAX;
  if (saturation === 0) {
    const gray = clampChannel(lightness * CHANNEL_MAX, CHANNEL_MAX);
    return { red: gray, green: gray, blue: gray };
  }
  const highValue = lightness < 0.5 ? lightness * (1 + saturation) : lightness + saturation - lightness * saturation;
  const lowValue = 2 * lightness - highValue;
  return {
    red: clampChannel(hueToChannel(lowValue, highValue, hueFraction + 1 / 3) * CHANNEL_MAX, CHANNEL_MAX),
    green: clampChannel(hueToChannel(lowValue, highValue, hueFraction) * CHANNEL_MAX, CHANNEL_MAX),
    blue: clampChannel(hueToChannel(lowValue, highValue, hueFraction - 1 / 3) * CHANNEL_MAX, CHANNEL_MAX)
  };
}

export function rgbToCmyk(rgb: RgbColor): CmykColor {
  const red = rgb.red / CHANNEL_MAX;
  const green = rgb.green / CHANNEL_MAX;
  const blue = rgb.blue / CHANNEL_MAX;
  const black = 1 - Math.max(red, green, blue);
  if (black >= 1) return { cyan: 0, magenta: 0, yellow: 0, black: PERCENT_MAX };
  const scale = 1 - black;
  return {
    cyan: clampChannel(((1 - red - black) / scale) * PERCENT_MAX, PERCENT_MAX),
    magenta: clampChannel(((1 - green - black) / scale) * PERCENT_MAX, PERCENT_MAX),
    yellow: clampChannel(((1 - blue - black) / scale) * PERCENT_MAX, PERCENT_MAX),
    black: clampChannel(black * PERCENT_MAX, PERCENT_MAX)
  };
}

export function cmykToRgb(cmyk: CmykColor): RgbColor {
  const black = clampChannel(cmyk.black, PERCENT_MAX) / PERCENT_MAX;
  const toChannel = (ink: number): number => clampChannel(CHANNEL_MAX * (1 - clampChannel(ink, PERCENT_MAX) / PERCENT_MAX) * (1 - black), CHANNEL_MAX);
  return { red: toChannel(cmyk.cyan), green: toChannel(cmyk.magenta), blue: toChannel(cmyk.yellow) };
}

/** 按色彩模式把颜色拆成输入框数值（RGB / HSL 三项，CMYK 四项）。 */
export function colorToModeValues(rgb: RgbColor, mode: ColorModeKind): number[] {
  if (mode === "hsl") {
    const hsl = rgbToHsl(rgb);
    return [hsl.hue, hsl.saturation, hsl.luminance];
  }
  if (mode === "cmyk") {
    const cmyk = rgbToCmyk(rgb);
    return [cmyk.cyan, cmyk.magenta, cmyk.yellow, cmyk.black];
  }
  return [rgb.red, rgb.green, rgb.blue];
}

export function modeValuesToColor(values: readonly number[], mode: ColorModeKind): RgbColor {
  const [first = 0, second = 0, third = 0, fourth = 0] = values;
  if (mode === "hsl") return hslToRgb({ hue: first, saturation: second, luminance: third });
  if (mode === "cmyk") return cmykToRgb({ cyan: first, magenta: second, yellow: third, black: fourth });
  return { red: clampChannel(first, CHANNEL_MAX), green: clampChannel(second, CHANNEL_MAX), blue: clampChannel(third, CHANNEL_MAX) };
}

export function getModeChannelMax(mode: ColorModeKind): number {
  return mode === "cmyk" ? PERCENT_MAX : CHANNEL_MAX;
}

/**
 * 「颜色」页的色盘：首行白色，其后按亮度分行、每行按色相排列，最后一行为灰阶。
 * 行数与每行颜色按通行规则生成（原版蜂窝色盘的具体颜色值待核对）。
 */
export function buildHexPaletteRows(): string[][] {
  const ringLightness = [224, 192, 160, 128, 96, 64];
  const hueSteps = 12;
  const rows: string[][] = [["#ffffff"]];
  for (const luminance of ringLightness) {
    const row: string[] = [];
    for (let i = 0; i < hueSteps; i += 1) {
      row.push(formatHexColor(hslToRgb({ hue: Math.round((i / hueSteps) * CHANNEL_MAX), saturation: CHANNEL_MAX, luminance })));
    }
    rows.push(row);
  }
  const grays: string[] = [];
  for (let i = 0; i <= 10; i += 1) grays.push(formatHexColor({ red: 255 - i * 25.5, green: 255 - i * 25.5, blue: 255 - i * 25.5 }));
  rows.push(grays);
  return rows;
}
