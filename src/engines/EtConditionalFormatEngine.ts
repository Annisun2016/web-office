/**
 * 电子表格 (ET) 条件格式多规则求值引擎
 * 支持单元格数值比较、文本包含、重复值高亮、高于/低于平均值、前 N 项/前 N%
 */

export type EtConditionRuleType =
  | "CELL_VALUE"
  | "TEXT_CONTAINS"
  | "DUPLICATE_VALUES"
  | "ABOVE_AVERAGE"
  | "BELOW_AVERAGE"
  | "TOP_N"
  | "TOP_PERCENT";

export interface IEtConditionRule {
  type: EtConditionRuleType;
  operator?: "GREATER_THAN" | "LESS_THAN" | "EQUAL" | "BETWEEN";
  operands?: (number | string)[];
  textTarget?: string;
  n?: number;
  formatStyle: {
    backgroundColor?: string;
    textColor?: string;
    bold?: boolean;
  };
}

export class EtConditionalFormatEngine {
  public static parseStrictFiniteNumber(rawVal: number | string | null | undefined): number | null {
    if (rawVal === null || rawVal === undefined) return null;
    if (typeof rawVal === "number") {
      return Number.isFinite(rawVal) ? rawVal : null;
    }
    if (typeof rawVal !== "string") return null;
    const trimmed = rawVal.trim();
    if (!trimmed) return null;
    if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed)) {
      return null;
    }
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }

  private static collectStrictFiniteNumbers(allValues: readonly (number | string | null)[]): number[] {
    const validNumbers: number[] = [];
    for (const candidate of allValues) {
      const parsed = this.parseStrictFiniteNumber(candidate);
      if (parsed !== null) validNumbers.push(parsed);
    }
    return validNumbers;
  }

  public static evaluateRule(
    cellValue: number | string | null,
    rule: IEtConditionRule,
    allValues: (number | string | null)[]
  ): boolean {
    if (cellValue === null || cellValue === undefined) return false;

    switch (rule.type) {
      case "CELL_VALUE":
        return this.evaluateCellValue(cellValue, rule);
      case "TEXT_CONTAINS":
        return String(cellValue).includes(rule.textTarget ?? "");
      case "DUPLICATE_VALUES":
        return allValues.filter((itemVal) => itemVal === cellValue).length > 1;
      case "ABOVE_AVERAGE":
      case "BELOW_AVERAGE":
        return this.evaluateAverage(cellValue, allValues, rule.type === "ABOVE_AVERAGE");
      case "TOP_N":
      case "TOP_PERCENT":
        return this.evaluateTopRanking(cellValue, allValues, rule.n ?? 10, rule.type === "TOP_PERCENT");
      default:
        return false;
    }
  }

  private static evaluateCellValue(cellValue: number | string, rule: IEtConditionRule): boolean {
    const num = this.parseStrictFiniteNumber(cellValue);
    if (num === null) return false;
    const op1 = this.parseStrictFiniteNumber(rule.operands?.[0] ?? 0);
    if (op1 === null) return false;
    const op2 = this.parseStrictFiniteNumber(rule.operands?.[1] ?? 0) ?? 0;

    switch (rule.operator) {
      case "GREATER_THAN": return num > op1;
      case "LESS_THAN": return num < op1;
      case "EQUAL": return num === op1;
      case "BETWEEN": return num >= Math.min(op1, op2) && num <= Math.max(op1, op2);
      default: return false;
    }
  }

  private static evaluateAverage(
    cellValue: number | string,
    allValues: (number | string | null)[],
    isAbove: boolean
  ): boolean {
    const val = this.parseStrictFiniteNumber(cellValue);
    if (val === null) return false;
    const nums = this.collectStrictFiniteNumbers(allValues);
    if (nums.length === 0) return false;
    const avg = nums.reduce((sumAcc, curNum) => sumAcc + curNum, 0) / nums.length;
    return isAbove ? val > avg : val < avg;
  }

  private static evaluateTopRanking(
    cellValue: number | string,
    allValues: (number | string | null)[],
    rankCount: number,
    isPercent: boolean
  ): boolean {
    if (!Number.isFinite(rankCount) || rankCount <= 0) return false;
    const val = this.parseStrictFiniteNumber(cellValue);
    if (val === null) return false;
    const nums = this.collectStrictFiniteNumbers(allValues);
    if (nums.length === 0) return false;
    nums.sort((leftNum, rightNum) => rightNum - leftNum);

    const rawThreshold = isPercent ? Math.ceil((nums.length * rankCount) / 100) : Math.floor(rankCount);
    if (rawThreshold <= 0) return false;
    const thresholdCount = Math.min(rawThreshold, nums.length);
    const thresholdValue = nums[thresholdCount - 1];
    return val >= thresholdValue;
  }
}
