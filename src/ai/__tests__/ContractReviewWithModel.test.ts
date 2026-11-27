import { describe, expect, it } from "vitest";
import { parseContractReviewResult } from "../ContractReviewWithModel";

describe("ContractReviewWithModel", () => {
  it("解析含多条风险等级的合同审查 JSON", () => {
    const raw =
      '```json\n{"summary":"发现两处主要履约风险","findings":[{"severity":"高","clause":"第三条付款","risk":"未约定逾期违约金","suggestion":"补充日万分之五违约金"},{"severity":"低","clause":"第七条通知","risk":"缺少电子送达地址","suggestion":"补充双方指定邮箱"}]}\n```';
    const report = parseContractReviewResult(raw);
    expect(report.summary).toBe("发现两处主要履约风险");
    expect(report.findings).toHaveLength(2);
    expect(report.findings[0].severity).toBe("高");
  });

  it("支持非合同文本返回空风险数组但拒绝非法风险等级", () => {
    const cleanReport = parseContractReviewResult('{"summary":"本文为普通记叙文，无合同条款","findings":[]}');
    expect(cleanReport.findings).toEqual([]);
    expect(() => parseContractReviewResult('{"summary":"x","findings":[{"severity":"极高","risk":"a"}]}')).toThrow(/风险等级/);
    expect(() => parseContractReviewResult('{"summary":"","findings":[]}')).toThrow(/概述/);
  });
});
