import { describe, it, expect } from "vitest";
import {
  WriterDiagonalHeaderEngine,
  type DiagonalHeaderConfig
} from "../WriterDiagonalHeaderEngine";

describe("WriterDiagonalHeaderEngine - 电子表格多斜线表头向导引擎", () => {
  it("单斜线模式生成 1 条对角分割线与 2 处角标签锚点", () => {
    const config: DiagonalHeaderConfig = {
      kind: "single",
      widthPx: 120,
      heightPx: 80,
      labels: ["科目", "姓名"]
    };

    const result = WriterDiagonalHeaderEngine.renderDiagonalHeader(config);

    expect(result.lines.length).toBe(1);
    expect(result.lines[0]).toEqual({ x1: 0, y1: 0, x2: 120, y2: 80 });
    expect(result.labelsPositions.length).toBe(2);
    expect(result.labelsPositions[0].text).toBe("科目");
    expect(result.labelsPositions[0].textAnchor).toBe("end");
    expect(result.labelsPositions[1].text).toBe("姓名");
    expect(result.labelsPositions[1].textAnchor).toBe("start");
    expect(result.svgXml).toContain("<line");
    expect(result.html).toContain("wo-diagonal-header-cell");
  });

  it("双斜线模式生成 2 条扇形分割线与 3 处标题定位点", () => {
    const config: DiagonalHeaderConfig = {
      kind: "double",
      widthPx: 150,
      heightPx: 90,
      labels: ["日期", "项目", "人员"]
    };

    const result = WriterDiagonalHeaderEngine.renderDiagonalHeader(config);

    expect(result.lines.length).toBe(2);
    expect(result.labelsPositions.length).toBe(3);
    expect(result.labelsPositions[0].text).toBe("日期");
    expect(result.labelsPositions[1].text).toBe("项目");
    expect(result.labelsPositions[2].text).toBe("人员");
    expect(result.svgXml).toContain("x2=\"150\"");
  });

  it("三斜线模式生成 3 条分割线与 4 处多维复合分类标签", () => {
    const config: DiagonalHeaderConfig = {
      kind: "triple",
      widthPx: 180,
      heightPx: 100,
      labels: ["类别", "指标", "单位", "负责人"]
    };

    const result = WriterDiagonalHeaderEngine.renderDiagonalHeader(config);

    expect(result.lines.length).toBe(3);
    expect(result.labelsPositions.length).toBe(4);
    expect(result.labelsPositions[0].text).toBe("类别");
    expect(result.labelsPositions[3].text).toBe("负责人");
  });
});
