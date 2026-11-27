import { describe, it, expect } from "vitest";
import {
  WriterOfficialStampEngine
} from "../WriterOfficialStampEngine";

describe("WriterOfficialStampEngine - 电子公章与多页合同骑缝章切片引擎", () => {
  it("生成标准红头圆形公章 SVG 矢量图案", () => {
    const svg = WriterOfficialStampEngine.generateStampSvg({
      companyName: "北京金山办公软件股份有限公司",
      subText: "合同专用章",
      sizePx: 160
    });

    expect(svg).toContain("<svg");
    expect(svg).toContain("<circle");
    expect(svg).toContain("<polygon"); // 五角星
    expect(svg).toContain("北京金山办公软件股份有限公司");
    expect(svg).toContain("合同专用章");
    expect(svg).toContain("mix-blend-mode:multiply");
  });

  it("generateCrossPageSlices 针对多页合同精准生成骑缝切片", () => {
    const slices = WriterOfficialStampEngine.generateCrossPageSlices(
      {
        companyName: "某某集团有限公司",
        subText: "骑缝印章",
        sizePx: 150
      },
      3 // 3页合同
    );

    expect(slices.length).toBe(3);
    expect(slices[0].pageIndex).toBe(0);
    expect(slices[0].sliceSvgXml).toContain("viewBox=\"0 0 50 150\""); // 150/3 = 50
    expect(slices[1].pageIndex).toBe(1);
    expect(slices[1].sliceSvgXml).toContain("viewBox=\"50 0 50 150\"");
    expect(slices[2].pageIndex).toBe(2);
    expect(slices[2].sliceSvgXml).toContain("viewBox=\"100 0 50 150\"");
    expect(slices[0].sliceHtml).toContain("wo-contract-sealing-stamp");
  });
});
