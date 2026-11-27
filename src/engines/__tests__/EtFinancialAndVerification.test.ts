import { describe, it, expect } from "vitest";
import { EtRmbCapitalEngine } from "../EtRmbCapitalEngine";
import { EtIdCardVerificationEngine } from "../EtIdCardVerificationEngine";
import { EtCrossTableVerification } from "../EtCrossTableVerification";

describe("ET 本土财务函数与高级数据核对 (板块四)", () => {
  describe("4.1 EtRmbCapitalEngine", () => {
    it("应正确转换常规金额为中文大写", () => {
      expect(EtRmbCapitalEngine.convertToCapital(1234.56)).toBe("壹仟贰佰叁拾肆元伍角陆分");
      expect(EtRmbCapitalEngine.convertToCapital(1005.0)).toBe("壹仟零伍元整");
      expect(EtRmbCapitalEngine.convertToCapital(0.5)).toBe("伍角整");
      expect(EtRmbCapitalEngine.convertToCapital(0)).toBe("零元整");
      expect(EtRmbCapitalEngine.convertToCapital(-88.8)).toBe("负捌拾捌元捌角整");
    });
  });

  describe("4.2 EtIdCardVerificationEngine", () => {
    it("应正确校验合法 18 位身份证并提取出生年月、性别与年龄", () => {
      // 构造合法的身份证号: 11010119900307237X 或类似
      // 测试 11010519491231002X (权重校验: 110105 19491231 002 -> 1*7+1*9+0*10+1*5+0*8+5*4 + 1*2+9*1+4*6+9*3+1*7+2*9+3*10+1*5 + 0*8+0*4+2*2 = 7+9+0+5+0+20 + 2+9+24+27+7+18+30+5 + 0+0+4 = 41 + 122 + 4 = 167 % 11 = 2 -> 'X')
      const info = EtIdCardVerificationEngine.verifyAndExtract("11010519491231002X", 2024);
      expect(info.isValid).toBe(true);
      expect(info.birthDate).toBe("1949-12-31");
      expect(info.gender).toBe("女");
      expect(info.age).toBe(75);
    });

    it("非法校验码应被拦截", () => {
      const invalid = EtIdCardVerificationEngine.verifyAndExtract("110105194912310020");
      expect(invalid.isValid).toBe(false);
      expect(invalid.errorMessage).toContain("校验码不匹配");
    });
  });

  describe("4.3 EtCrossTableVerification", () => {
    it("XLOOKUP 应支持精确与通配符查找", () => {
      const names = ["张三", "李四", "王五丰"];
      const scores = [88, 92, 95];

      const exact = EtCrossTableVerification.xlookup("李四", names, scores);
      expect(exact).toBe(92);

      const wildcard = EtCrossTableVerification.xlookup("王*", names, scores, "#N/A", "wildcard");
      expect(wildcard).toBe(95);

      const notFound = EtCrossTableVerification.xlookup("赵六", names, scores, "无此人");
      expect(notFound).toBe("无此人");
    });

    it("compareTables 应准确提取两表差异", () => {
      const source = [
        { id: "001", name: "商品A", price: 100 },
        { id: "002", name: "商品B", price: 200 }
      ];
      const target = [
        { id: "001", name: "商品A", price: 120 }, // 价格不匹配
        { id: "003", name: "商品C", price: 300 }  // 仅在目标表
      ];

      const diffs = EtCrossTableVerification.compareTables(source, target, "id", ["price"]);
      expect(diffs.length).toBe(3);

      const mismatch = diffs.find((d) => d.type === "VALUE_MISMATCH");
      expect(mismatch?.key).toBe("001");
      expect(mismatch?.diffColumns).toEqual(["price"]);
    });
  });
});
