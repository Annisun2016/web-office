import { describe, it, expect } from "vitest";
import {
  WriterJointSealAlignmentEngine
} from "../WriterJointSealAlignmentEngine";

describe("WriterJointSealAlignmentEngine - 联合行文多发文机关印章网格排布引擎", () => {
  it("calculateRowDistribution 符合 GB/T 9704-2012 联合行文多印章排布规范", () => {
    expect(WriterJointSealAlignmentEngine.calculateRowDistribution(2)).toEqual([2]); // 2家同行并列
    expect(WriterJointSealAlignmentEngine.calculateRowDistribution(3)).toEqual([2, 1]); // 3家上2下1居中
    expect(WriterJointSealAlignmentEngine.calculateRowDistribution(4)).toEqual([2, 2]); // 4家2行各2个
    expect(WriterJointSealAlignmentEngine.calculateRowDistribution(5)).toEqual([3, 2]); // 5家上3下2居中
  });

  it("layoutJointSeals 精准计算印章坐标与成文日期骑印位置", () => {
    const outcome = WriterJointSealAlignmentEngine.layoutJointSeals({
      authorities: [
        { name: "教育部" },
        { name: "科学技术部" },
        { name: "财政部" }
      ],
      containerWidthPx: 600,
      sealSizePx: 100,
      dateText: "2026年11月21日"
    });

    expect(outcome.rowsCount).toBe(2);
    expect(outcome.seals.length).toBe(3);

    // 第一排 2 个：左右并列
    expect(outcome.seals[0].y).toBe(outcome.seals[1].y);
    expect(outcome.seals[1].x).toBeGreaterThan(outcome.seals[0].x);

    // 第二排 1 个：在下方居中
    expect(outcome.seals[2].y).toBeGreaterThan(outcome.seals[0].y);

    // 成文日期位置下压最后一个印章
    expect(outcome.datePos.y).toBeGreaterThan(outcome.seals[2].y);
    expect(outcome.datePos.text).toBe("2026年11月21日");
    expect(outcome.html).toContain("wo-joint-seals-container");
    expect(outcome.html).toContain("教育部");
  });
});
