/**
 * 电子表格 (ET) 图标集 (Icon Set) 与自定义公式条件格式规则引擎
 * 支持 3-5 级红黄绿交通灯/箭头分级与自定义布尔公式判定
 */

export type EtIconSetType = "3_TRAFFIC_LIGHTS" | "3_ARROWS" | "4_RATINGS" | "5_ARROWS";

export interface IEtIconThreshold {
  value: number;
  isPercent: boolean;
  operator: ">=" | ">";
}

export class EtIconSetAndFormulaRule {
  public static evaluate3TrafficLights(
    value: number,
    minVal: number,
    maxVal: number
  ): "GREEN" | "YELLOW" | "RED" {
    if (minVal >= maxVal) return "YELLOW";
    const range = maxVal - minVal;
    const ratio = (value - minVal) / range;

    if (ratio >= 0.67) return "GREEN";
    if (ratio >= 0.33) return "YELLOW";
    return "RED";
  }

  public static evaluate3Arrows(
    value: number,
    minVal: number,
    maxVal: number
  ): "UP" | "FLAT" | "DOWN" {
    const light = this.evaluate3TrafficLights(value, minVal, maxVal);
    if (light === "GREEN") return "UP";
    if (light === "YELLOW") return "FLAT";
    return "DOWN";
  }

  public static evaluateCustomFormula(
    cellValue: number | string | null,
    formulaPredicate: (val: number | string | null) => boolean
  ): boolean {
    try {
      return formulaPredicate(cellValue);
    } catch {
      return false;
    }
  }
}
