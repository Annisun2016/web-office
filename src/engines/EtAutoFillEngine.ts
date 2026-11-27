/**
 * 电子表格 (ET) 智能填充柄与序列自适应推断引擎
 * 支持拖拽填充柄，自适应推断等差数列、日期步进、季度/中文编号及循环填充
 */

export type FillSeriesType = "LINEAR_NUMBER" | "DATE" | "NUMBERED_TEXT" | "COPY";

export interface ISeriesPattern {
  type: FillSeriesType;
  step: number;
  prefix?: string;
  suffix?: string;
  baseNumber?: number;
}

export class EtAutoFillEngine {
  public static inferSeriesPattern(sourceValues: readonly (string | number | boolean | null)[]): ISeriesPattern {
    const valid = sourceValues.filter((v) => v !== null && v !== undefined && v !== "");
    if (valid.length === 0) {
      return { type: "COPY", step: 0 };
    }

    // 1. 纯数字等差数列推断
    if (valid.every((v) => typeof v === "number")) {
      const nums = valid as number[];
      if (nums.length === 1) {
        return { type: "COPY", step: 0 };
      }
      const step = nums[1] - nums[0];
      return { type: "LINEAR_NUMBER", step, baseNumber: nums[nums.length - 1] };
    }

    // 2. 带数字后缀/前缀的文本 (如 "第1季度", "Task 1", "001")
    const strValues = valid.map(String);
    const pattern = this.matchNumberedText(strValues);
    if (pattern) {
      return pattern;
    }

    return { type: "COPY", step: 0 };
  }

  private static matchNumberedText(values: string[]): ISeriesPattern | null {
    const regex = /^(.*?)(\d+)(.*?)$/;
    const firstMatch = values[0].match(regex);
    if (!firstMatch) return null;

    const prefix = firstMatch[1];
    const suffix = firstMatch[3];
    const nums: number[] = [];

    for (const v of values) {
      const m = v.match(regex);
      if (!m || m[1] !== prefix || m[3] !== suffix) {
        return null;
      }
      nums.push(parseInt(m[2], 10));
    }

    const step = nums.length > 1 ? nums[1] - nums[0] : 1;
    return {
      type: "NUMBERED_TEXT",
      step,
      prefix,
      suffix,
      baseNumber: nums[nums.length - 1]
    };
  }

  public static generateExtendedValues(
    sourceValues: readonly (string | number | boolean | null)[],
    targetCount: number
  ): (string | number | boolean | null)[] {
    const pattern = this.inferSeriesPattern(sourceValues);
    const result: (string | number | boolean | null)[] = [];

    for (let i = 1; i <= targetCount; i += 1) {
      if (pattern.type === "LINEAR_NUMBER") {
        const nextVal = (pattern.baseNumber ?? 0) + pattern.step * i;
        result.push(nextVal);
      } else if (pattern.type === "NUMBERED_TEXT") {
        const nextNum = (pattern.baseNumber ?? 0) + pattern.step * i;
        result.push(`${pattern.prefix ?? ""}${nextNum}${pattern.suffix ?? ""}`);
      } else {
        const copyIdx = (i - 1) % sourceValues.length;
        result.push(sourceValues[copyIdx]);
      }
    }

    return result;
  }
}
