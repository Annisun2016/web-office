/**
 * 政务公文政治性表述与敏感规范词汇合规校对引擎（35.2）
 * 内置涉台港澳规范称谓、国家机构全称、公文规范用语与易错字词库
 */

export type ComplianceSeverity = "critical" | "warning" | "suggestion";

export interface IComplianceRule {
  wrongPattern: string;
  recommendedText: string;
  category: "sovereignty" | "institution" | "official_term" | "typo";
  severity: ComplianceSeverity;
  reason: string;
}

export interface IComplianceFinding {
  matchedText: string;
  recommendedText: string;
  offset: number;
  length: number;
  category: IComplianceRule["category"];
  severity: ComplianceSeverity;
  reason: string;
}

export interface IComplianceCheckReport {
  isCompliant: boolean;
  totalIssues: number;
  criticalCount: number;
  warningCount: number;
  findings: IComplianceFinding[];
}

const BUILTIN_COMPLIANCE_RULES: readonly IComplianceRule[] = [
  {
    wrongPattern: "中台关系",
    recommendedText: "两岸关系",
    category: "sovereignty",
    severity: "critical",
    reason: "涉台表述不得将大陆与台湾并列称为“中台”，应规范使用“两岸关系”"
  },
  {
    wrongPattern: "中港合作",
    recommendedText: "内地与香港合作",
    category: "sovereignty",
    severity: "critical",
    reason: "涉港表述应使用“内地与香港”，不得使用“中港”"
  },
  {
    wrongPattern: "中澳交流",
    recommendedText: "内地与澳门交流",
    category: "sovereignty",
    severity: "critical",
    reason: "涉澳表述应使用“内地与澳门”，避免与“中澳（澳大利亚）”混淆"
  },
  {
    wrongPattern: "台港澳地区",
    recommendedText: "港澳台地区",
    category: "sovereignty",
    severity: "warning",
    reason: "国家公文规范排序为“港澳台地区”"
  },
  {
    wrongPattern: "国院办公厅",
    recommendedText: "国务院办公厅",
    category: "institution",
    severity: "critical",
    reason: "国家机关名称遗漏关键字，应使用规范全称“国务院办公厅”"
  },
  {
    wrongPattern: "发改委",
    recommendedText: "国家发展改革委",
    category: "institution",
    severity: "suggestion",
    reason: "正式公文首次提及建议使用规范简称“国家发展改革委”"
  },
  {
    wrongPattern: "帐号",
    recommendedText: "账号",
    category: "typo",
    severity: "warning",
    reason: "依据《第一批异形词整理表》，公文应统一使用“账号”"
  },
  {
    wrongPattern: "做为",
    recommendedText: "作为",
    category: "typo",
    severity: "warning",
    reason: "公文规范词形应为“作为”"
  },
  {
    wrongPattern: "既使",
    recommendedText: "即使",
    category: "typo",
    severity: "warning",
    reason: "表示假设让步关系应使用“即使”"
  }
];

export class WriterPoliticalComplianceEngine {
  public static inspectText(
    documentText: string,
    customRules: readonly IComplianceRule[] = []
  ): IComplianceCheckReport {
    const activeRules = [...BUILTIN_COMPLIANCE_RULES, ...customRules];
    const findings: IComplianceFinding[] = [];

    for (const rule of activeRules) {
      this.scanRuleMatches(documentText, rule, findings);
    }

    findings.sort((left, right) => left.offset - right.offset);
    const criticalCount = findings.filter((item) => item.severity === "critical").length;
    const warningCount = findings.filter((item) => item.severity === "warning").length;

    return {
      isCompliant: findings.length === 0,
      totalIssues: findings.length,
      criticalCount,
      warningCount,
      findings
    };
  }

  public static autoFixText(
    documentText: string,
    onlyCritical = false,
    customRules: readonly IComplianceRule[] = []
  ): { fixedText: string; fixedCount: number } {
    const activeRules = [...BUILTIN_COMPLIANCE_RULES, ...customRules];
    let current = documentText;
    let fixedCount = 0;

    for (const rule of activeRules) {
      if (onlyCritical && rule.severity !== "critical") continue;
      if (!current.includes(rule.wrongPattern)) continue;
      const parts = current.split(rule.wrongPattern);
      fixedCount += parts.length - 1;
      current = parts.join(rule.recommendedText);
    }
    return { fixedText: current, fixedCount };
  }

  private static scanRuleMatches(
    text: string,
    rule: IComplianceRule,
    findings: IComplianceFinding[]
  ): void {
    if (!rule.wrongPattern) return;
    let searchStart = 0;
    while (searchStart < text.length) {
      const hitIndex = text.indexOf(rule.wrongPattern, searchStart);
      if (hitIndex === -1) break;
      findings.push({
        matchedText: rule.wrongPattern,
        recommendedText: rule.recommendedText,
        offset: hitIndex,
        length: rule.wrongPattern.length,
        category: rule.category,
        severity: rule.severity,
        reason: rule.reason
      });
      searchStart = hitIndex + rule.wrongPattern.length;
    }
  }
}
