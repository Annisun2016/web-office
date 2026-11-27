import { describe, expect, it } from "vitest";
import { computeRevisionBalloonTops } from "../WriterReviewAndOutlineEngine";

describe("WriterReviewAndOutlineEngine Balloons Layout", () => {
  it("aligns revision cards directly when no vertical overlap occurs", () => {
    const targetTops = [100, 250, 400];
    const cardHeights = [60, 60, 60];
    const computedTops = computeRevisionBalloonTops(targetTops, cardHeights, 8);
    expect(computedTops).toEqual([100, 250, 400]);
  });

  it("shifts overlapping cards downward gracefully using collision avoidance", () => {
    // 两个紧挨着的修订：第 1 个在 100px (高 60px，底部到 160px)，第 2 个在 120px（发生重叠）
    const targetTops = [100, 120, 130];
    const cardHeights = [60, 60, 60];
    const computedTops = computeRevisionBalloonTops(targetTops, cardHeights, 10);
    expect(computedTops[0]).toBe(100);
    // 第 2 个应下推到 100 + 60 + 10 = 170
    expect(computedTops[1]).toBe(170);
    // 第 3 个应下推到 170 + 60 + 10 = 240
    expect(computedTops[2]).toBe(240);
  });

  it("handles empty and single element inputs without crashing", () => {
    expect(computeRevisionBalloonTops([], [])).toEqual([]);
    expect(computeRevisionBalloonTops([50], [70])).toEqual([50]);
  });
});
