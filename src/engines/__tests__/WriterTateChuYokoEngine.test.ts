import { describe, it, expect } from "vitest";
import {
  WriterTateChuYokoEngine
} from "../WriterTateChuYokoEngine";

describe("WriterTateChuYokoEngine - 竖排文本“纵中横”自适应排版引擎", () => {
  it("autoSegmentVerticalText 自动识别 2~4 位连续数字与西文并计算挤压比", () => {
    const text = "公元2026年第12期公文，编号No.1发布";
    const segments = WriterTateChuYokoEngine.autoSegmentVerticalText(text);

    const seg2026 = segments.find((seg) => seg.text === "2026");
    expect(seg2026?.isTateChuYoko).toBe(true);
    expect(seg2026?.scaleX).toBe(0.54);

    const seg12 = segments.find((seg) => seg.text === "12");
    expect(seg12?.isTateChuYoko).toBe(true);
    expect(seg12?.scaleX).toBe(1.0);
  });

  it("renderTateChuYokoHtml 输出标准 text-combine-upright 与 vertical-rl 容器", () => {
    const html = WriterTateChuYokoEngine.renderTateChuYokoHtml("二〇二六年10月");

    expect(html).toContain("writing-mode:vertical-rl");
    expect(html).toContain("wo-tate-chu-yoko");
    expect(html).toContain("text-combine-upright:all");
    expect(html).toContain(`data-wo-tcy="1"`);
    expect(html).toContain(">10</span>");
  });

  it("renderOpenXmlVerticalRun 导出符合 ECMA-376 的 <w:eastAsianLayout w:vert=\"1\" w:vertCompress=\"1\"/>", () => {
    const xml = WriterTateChuYokoEngine.renderOpenXmlVerticalRun("年份2026");

    expect(xml).toContain(`<w:eastAsianLayout w:id="1" w:vert="1" w:vertCompress="1"/>`);
    expect(xml).toContain("<w:t>2026</w:t>");
    expect(xml).toContain("<w:t>年份</w:t>");
  });
});
