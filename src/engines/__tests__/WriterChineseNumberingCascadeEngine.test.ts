import { describe, it, expect } from "vitest";
import {
  WriterChineseNumberingCascadeEngine
} from "../WriterChineseNumberingCascadeEngine";

describe("WriterChineseNumberingCascadeEngine - 中文公文多级大写序号智能识别与级联引擎", () => {
  it("精准解析 GB/T 9704-2012 四级序号与圆圈序号", () => {
    const l1 = WriterChineseNumberingCascadeEngine.parseNumbering("一、总体要求与指导思想");
    expect(l1).toEqual({
      level: 1,
      numberValue: 1,
      prefix: "一、",
      contentText: "总体要求与指导思想"
    });

    const l2 = WriterChineseNumberingCascadeEngine.parseNumbering("（二）重点任务分解");
    expect(l2).toEqual({
      level: 2,
      numberValue: 2,
      prefix: "（二）",
      contentText: "重点任务分解"
    });

    const l3 = WriterChineseNumberingCascadeEngine.parseNumbering("3. 严格落实主体责任");
    expect(l3).toEqual({
      level: 3,
      numberValue: 3,
      prefix: "3.",
      contentText: "严格落实主体责任"
    });

    const l4 = WriterChineseNumberingCascadeEngine.parseNumbering("（4）强化监督考核");
    expect(l4).toEqual({
      level: 4,
      numberValue: 4,
      prefix: "（4）",
      contentText: "强化监督考核"
    });

    const l5 = WriterChineseNumberingCascadeEngine.parseNumbering("⑤ 具体实施细则");
    expect(l5).toEqual({
      level: 5,
      numberValue: 5,
      prefix: "⑤",
      contentText: "具体实施细则"
    });
  });

  it("handleEnterKey 支持同级智能递增与中文大写数字换算", () => {
    const enterFromL1 = WriterChineseNumberingCascadeEngine.handleEnterKey("一、起草背景");
    expect(enterFromL1.insertPrefix).toBe("二、 ");
    expect(enterFromL1.shouldClear).toBe(false);

    const enterFromL1Tenth = WriterChineseNumberingCascadeEngine.handleEnterKey("十、保障措施");
    expect(enterFromL1Tenth.insertPrefix).toBe("十一、 ");

    const enterFromL2 = WriterChineseNumberingCascadeEngine.handleEnterKey("（三）实施步骤");
    expect(enterFromL2.insertPrefix).toBe("（四） ");

    const enterFromL3 = WriterChineseNumberingCascadeEngine.handleEnterKey("9. 预算分配");
    expect(enterFromL3.insertPrefix).toBe("10. ");
  });

  it("空序号行再次回车时触发 shouldClear 退出列表", () => {
    const emptyL1 = WriterChineseNumberingCascadeEngine.handleEnterKey("三、 ");
    expect(emptyL1.shouldClear).toBe(true);
    expect(emptyL1.insertPrefix).toBe("");
  });

  it("adjustLevel 支持 Tab 降级与 Shift+Tab 升级", () => {
    expect(WriterChineseNumberingCascadeEngine.adjustLevel(1, 1)).toBe(2);
    expect(WriterChineseNumberingCascadeEngine.adjustLevel(2, -1)).toBe(1);
    expect(WriterChineseNumberingCascadeEngine.adjustLevel(1, -1)).toBe(1); // 边界
    expect(WriterChineseNumberingCascadeEngine.adjustLevel(5, 1)).toBe(5); // 边界
  });
});
