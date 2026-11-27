import { describe, expect, it } from "vitest";
import { parseTableStyleSpec } from "../TableStyleWithModel";

describe("TableStyleWithModel", () => {
  it("解析合法十六进制配色并过滤越界数值列", () => {
    const raw =
      '```json\n{"themeName":"商务蓝","headerBg":"#1e40af","headerColor":"#ffffff","stripeBg":"#f8fafc","borderColor":"#cbd5e1","threeLine":false,"numericCols":[1,9]}\n```';
    const spec = parseTableStyleSpec(raw, 3);
    expect(spec.themeName).toBe("商务蓝");
    expect(spec.headerBg).toBe("#1e40af");
    expect(spec.numericCols).toEqual([1]);
    expect(spec.isThreeLine).toBe(false);
  });

  it("拒绝非十六进制颜色以防止样式注入", () => {
    expect(() =>
      parseTableStyleSpec(
        '{"themeName":"危险","headerBg":"red;background:url(x)","headerColor":"#ffffff","stripeBg":"#f8fafc","borderColor":"#cbd5e1"}',
        2
      )
    ).toThrow(/颜色/);
  });
});
