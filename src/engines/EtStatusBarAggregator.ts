/**
 * 电子表格 (ET) 状态栏多选区实时聚合汇总器
 * 对齐 17.3：实时计算平均值、计数、数值计数、最小值、最大值、求和，并支持自定义显隐状态
 */

import { isEnglishLocale } from "../i18n";

export type EtStatusMetricKey =
  | "average"
  | "count"
  | "numericalCount"
  | "min"
  | "max"
  | "sum";

export interface IEtStatusAggregateMetrics {
  nonEmptyCount: number;
  numericalCount: number;
  sum: number | null;
  average: number | null;
  min: number | null;
  max: number | null;
}

export interface IEtStatusMetricVisibility {
  average: boolean;
  count: boolean;
  numericalCount: boolean;
  min: boolean;
  max: boolean;
  sum: boolean;
}

const visibilityState: IEtStatusMetricVisibility = {
  average: true,
  count: true,
  numericalCount: true,
  min: true,
  max: true,
  sum: true
};

export function getEtStatusMetricVisibility(): Readonly<IEtStatusMetricVisibility> {
  return { ...visibilityState };
}

export function toggleEtStatusMetricVisibility(metricKey: EtStatusMetricKey): boolean {
  visibilityState[metricKey] = !visibilityState[metricKey];
  return visibilityState[metricKey];
}

export function computeSelectionAggregateMetrics(
  evaluatedValues: readonly string[]
): IEtStatusAggregateMetrics {
  let nonEmptyCount = 0;
  const numericList: number[] = [];

  for (const rawText of evaluatedValues) {
    const trimmed = rawText.trim();
    if (!trimmed) continue;
    nonEmptyCount += 1;
    if (trimmed.startsWith("#")) continue;
    const cleaned = trimmed.replace(/,/g, "").replace(/^[¥$]\s*/, "");
    if (cleaned.endsWith("%")) {
      const pctVal = Number.parseFloat(cleaned.slice(0, -1));
      if (!Number.isNaN(pctVal)) numericList.push(pctVal / 100);
      continue;
    }
    const parsedNum = Number.parseFloat(cleaned);
    if (/^-?\d+(\.\d+)?(e[+-]?\d+)?$/i.test(cleaned) && !Number.isNaN(parsedNum)) {
      numericList.push(parsedNum);
    }
  }

  if (numericList.length === 0) {
    return {
      nonEmptyCount,
      numericalCount: 0,
      sum: null,
      average: null,
      min: null,
      max: null
    };
  }
  const sum = numericList.reduce((acc, cur) => acc + cur, 0);
  return {
    nonEmptyCount,
    numericalCount: numericList.length,
    sum: Number(sum.toFixed(4)),
    average: Number((sum / numericList.length).toFixed(4)),
    min: Math.min(...numericList),
    max: Math.max(...numericList)
  };
}

export function formatAggregateBadgesText(
  metrics: IEtStatusAggregateMetrics,
  visibility: Readonly<IEtStatusMetricVisibility> = visibilityState
): string {
  const isEn = isEnglishLocale();
  const parts: string[] = [];
  if (visibility.average && metrics.average !== null) {
    parts.push(`${isEn ? "Average" : "平均值"}: ${Number(metrics.average.toFixed(2))}`);
  }
  if (visibility.count) {
    parts.push(`${isEn ? "Count" : "计数"}: ${metrics.nonEmptyCount}`);
  }
  if (visibility.numericalCount && metrics.numericalCount > 0) {
    parts.push(`${isEn ? "Numerical Count" : "数值计数"}: ${metrics.numericalCount}`);
  }
  if (visibility.min && metrics.min !== null) {
    parts.push(`${isEn ? "Min" : "最小值"}: ${metrics.min}`);
  }
  if (visibility.max && metrics.max !== null) {
    parts.push(`${isEn ? "Max" : "最大值"}: ${metrics.max}`);
  }
  if (visibility.sum && metrics.sum !== null) {
    parts.push(`${isEn ? "Sum" : "求和"}: ${Number(metrics.sum.toFixed(2))}`);
  }
  return parts.join("   ");
}
