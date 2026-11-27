import { describe, it, expect } from "vitest";
import {
  WriterExamSealingLineEngine,
  type ExamSealingLineConfig
} from "../WriterExamSealingLineEngine";

describe("WriterExamSealingLineEngine - 考卷密封线与装订线排版引擎", () => {
  it("生成左侧垂直考卷装订线与默认考生信息填空项", () => {
    const config: ExamSealingLineConfig = {
      position: "left",
      pageWidthPx: 794,
      pageHeightPx: 1123,
      showHoles: true
    };

    const html = WriterExamSealingLineEngine.generateSealingLineHtml(config);

    expect(html).toContain("wo-exam-sealing-line");
    expect(html).toContain("border-right:1px dashed");
    expect(html).toContain("准考证号");
    expect(html).toContain("姓名");
    expect(html).toContain("班级");
    expect(html).toContain("密 封 线 内 不 要 答 题");
    expect(html).toContain("border-radius:50%"); // 打孔辅助圆点
  });

  it("生成上方横向考卷装订线并支持自定义填空插槽与警示语", () => {
    const config: ExamSealingLineConfig = {
      position: "top",
      pageWidthPx: 1123,
      pageHeightPx: 794,
      warningText: "密封线内严禁作答",
      fields: [
        { label: "学号", lineLengthPx: 120 },
        { label: "考籍号", lineLengthPx: 100 }
      ]
    };

    const html = WriterExamSealingLineEngine.generateSealingLineHtml(config);

    expect(html).toContain("border-bottom:1px dashed");
    expect(html).toContain("学号");
    expect(html).toContain("考籍号");
    expect(html).toContain("密 封 线 内 严 禁 作 答");
  });
});
