import { describe, expect, it } from "vitest";
import {
  buildHexPaletteRows,
  cmykToRgb,
  colorToModeValues,
  formatHexColor,
  hslToRgb,
  modeValuesToColor,
  parseCssColor,
  parseHexColor,
  rgbToCmyk,
  rgbToHsl
} from "../ColorModel";

describe("ColorModel", () => {
  it("解析与格式化十六进制和 rgb() 颜色", () => {
    expect(parseHexColor("3662EC")).toEqual({ red: 54, green: 98, blue: 236 });
    expect(parseHexColor("#12345")).toBeNull();
    expect(parseCssColor("rgb(10, 20, 30)")).toEqual({ red: 10, green: 20, blue: 30 });
    expect(formatHexColor({ red: 255, green: 0, blue: 16 })).toBe("#ff0010");
  });

  it("HSL（0–255）与 RGB 往返换算", () => {
    expect(rgbToHsl({ red: 255, green: 0, blue: 0 })).toEqual({ hue: 0, saturation: 255, luminance: 128 });
    const blue = hslToRgb({ hue: 170, saturation: 255, luminance: 128 });
    expect(blue.blue).toBe(255);
    expect(Math.max(blue.red, blue.green)).toBeLessThanOrEqual(2);
    const source = { red: 54, green: 98, blue: 236 };
    const back = hslToRgb(rgbToHsl(source));
    expect(Math.abs(back.red - source.red)).toBeLessThanOrEqual(2);
    expect(Math.abs(back.blue - source.blue)).toBeLessThanOrEqual(2);
  });

  it("CMYK（0–100）与 RGB 往返换算", () => {
    expect(rgbToCmyk({ red: 0, green: 0, blue: 0 })).toEqual({ cyan: 0, magenta: 0, yellow: 0, black: 100 });
    expect(rgbToCmyk({ red: 255, green: 0, blue: 0 })).toEqual({ cyan: 0, magenta: 100, yellow: 100, black: 0 });
    expect(cmykToRgb({ cyan: 0, magenta: 100, yellow: 100, black: 0 })).toEqual({ red: 255, green: 0, blue: 0 });
  });

  it("按色彩模式拆分与合成输入框数值", () => {
    const color = { red: 255, green: 128, blue: 0 };
    expect(colorToModeValues(color, "rgb")).toEqual([255, 128, 0]);
    expect(colorToModeValues(color, "cmyk")).toHaveLength(4);
    expect(modeValuesToColor([300, -5, 20], "rgb")).toEqual({ red: 255, green: 0, blue: 20 });
  });

  it("色盘首行为白色，末行为灰阶", () => {
    const rows = buildHexPaletteRows();
    expect(rows[0]).toEqual(["#ffffff"]);
    expect(rows[rows.length - 1][0]).toBe("#ffffff");
    expect(rows[rows.length - 1].at(-1)).toBe("#000000");
  });
});
