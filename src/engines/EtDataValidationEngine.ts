/**
 * 电子表格 (ET) 数据有效性/数据验证核心引擎
 * 对齐电子表格核心 DataValidation 架构与 OOXML dataValidations 规范
 * 支持整数、小数、序列下拉列表 (List)、文本长度、日期及错误警告提示样式
 */

import { isEnglishLocale } from "../i18n";

export type DataValidationType =
  | "ANY"
  | "WHOLE_NUMBER"
  | "DECIMAL"
  | "LIST"
  | "DATE"
  | "TEXT_LENGTH"
  | "CUSTOM";

export type ValidationOperator =
  | "BETWEEN"
  | "NOT_BETWEEN"
  | "EQUAL"
  | "NOT_EQUAL"
  | "GREATER_THAN"
  | "LESS_THAN"
  | "GREATER_EQUAL"
  | "LESS_EQUAL";

export type ErrorAlertStyle = "STOP" | "WARNING" | "INFORMATION";

export interface IDataValidationRule {
  type: DataValidationType;
  operator?: ValidationOperator;
  formula1?: string; // 阈值1、起始值或下拉列表项 (逗号分隔)
  formula2?: string; // 阈值2、终止值
  sqrefAnchor?: string; // 批量区域首格左上锚点，用于相对引用公式偏移
  allowBlank?: boolean;
  showDropDown?: boolean;
  showInputMessage?: boolean;
  inputTitle?: string;
  inputMessage?: string;
  showErrorMessage?: boolean;
  errorStyle?: ErrorAlertStyle;
  errorTitle?: string;
  errorMessage?: string;
}

export interface IValidationResult {
  isValid: boolean;
  errorTitle?: string;
  errorMessage?: string;
  errorStyle?: ErrorAlertStyle;
}

export class EtDataValidationEngine {
  private readonly rules = new Map<string, IDataValidationRule>();

  public setRule(cellKey: string, rule: IDataValidationRule): void {
    this.rules.set(cellKey.toUpperCase(), rule);
  }

  public getRule(cellKey: string): Readonly<IDataValidationRule> | undefined {
    return this.rules.get(cellKey.toUpperCase());
  }

  public removeRule(cellKey: string): boolean {
    return this.rules.delete(cellKey.toUpperCase());
  }

  public validateCell(
    cellKey: string,
    cellValue: string | number | null,
    resolvedListOptions?: readonly string[],
    customFormulaResult?: boolean
  ): IValidationResult {
    const rule = this.getRule(cellKey);
    if (!rule || rule.type === "ANY") {
      return { isValid: true };
    }

    if (cellValue === null || cellValue === "" || cellValue === undefined) {
      return { isValid: Boolean(rule.allowBlank ?? true) };
    }

    switch (rule.type) {
      case "WHOLE_NUMBER":
        return this.validateInteger(cellValue, rule);
      case "DECIMAL":
        return this.validateDecimal(cellValue, rule);
      case "LIST":
        return this.validateList(cellValue, rule, resolvedListOptions);
      case "DATE":
        return this.validateDate(cellValue, rule);
      case "TEXT_LENGTH":
        return this.validateTextLength(cellValue, rule);
      case "CUSTOM":
        return this.validateCustom(rule, customFormulaResult);
      default:
        return { isValid: true };
    }
  }

  private validateCustom(rule: IDataValidationRule, customFormulaResult?: boolean): IValidationResult {
    const defaultMsg = isEnglishLocale()
      ? "The value entered does not satisfy the custom validation formula"
      : "输入的值不满足自定义数据验证公式";
    if (customFormulaResult !== undefined) {
      return customFormulaResult ? { isValid: true } : this.buildFailureResult(rule, defaultMsg);
    }
    const rawF1 = (rule.formula1 ?? "").trim().toUpperCase();
    if (rawF1 === "FALSE" || rawF1 === "0") {
      return this.buildFailureResult(rule, defaultMsg);
    }
    return { isValid: true };
  }

  private validateInteger(val: string | number, rule: IDataValidationRule): IValidationResult {
    const wholeMsg = isEnglishLocale() ? "The value entered must be a whole number" : "输入的值必须是整数";
    if (typeof val === "string" && val.trim() === "") {
      return this.buildFailureResult(rule, wholeMsg);
    }
    const num = Number(val);
    if (!Number.isInteger(num)) {
      return this.buildFailureResult(rule, wholeMsg);
    }
    return this.compareNumericRange(num, rule);
  }

  private validateDecimal(val: string | number, rule: IDataValidationRule): IValidationResult {
    const decMsg = isEnglishLocale() ? "The value entered must be a valid number" : "输入的值必须是有效数字";
    if (typeof val === "string" && val.trim() === "") {
      return this.buildFailureResult(rule, decMsg);
    }
    const num = Number(val);
    if (!Number.isFinite(num)) {
      return this.buildFailureResult(rule, decMsg);
    }
    return this.compareNumericRange(num, rule);
  }

  private compareNumericRange(num: number, rule: IDataValidationRule): IValidationResult {
    const op = rule.operator ?? "BETWEEN";
    const minVal = parseFloat(rule.formula1 ?? "0");
    const maxVal = parseFloat(rule.formula2 ?? "0");

    let pass = false;
    switch (op) {
      case "BETWEEN": pass = num >= minVal && num <= maxVal; break;
      case "NOT_BETWEEN": pass = num < minVal || num > maxVal; break;
      case "EQUAL": pass = num === minVal; break;
      case "NOT_EQUAL": pass = num !== minVal; break;
      case "GREATER_THAN": pass = num > minVal; break;
      case "LESS_THAN": pass = num < minVal; break;
      case "GREATER_EQUAL": pass = num >= minVal; break;
      case "LESS_EQUAL": pass = num <= minVal; break;
    }
    const defaultMsg = isEnglishLocale() ? "The numeric value is outside the allowed range" : "数值不在允许范围内";
    return pass ? { isValid: true } : this.buildFailureResult(rule, defaultMsg);
  }

  private validateList(
    val: string | number,
    rule: IDataValidationRule,
    resolvedListOptions?: readonly string[]
  ): IValidationResult {
    const baseOpts = resolvedListOptions && resolvedListOptions.length > 0
      ? resolvedListOptions
      : (rule.formula1 ?? "").replace(/^"|"$/g, "").split(",");
    const options = baseOpts.map((s) => s.trim().toLowerCase()).filter(Boolean);
    const input = String(val).trim().toLowerCase();
    const pass = options.includes(input);
    const defaultMsg = isEnglishLocale() ? "The value entered is not in the allowed dropdown list" : "输入的内容不在下拉列表允许的选项中";
    return pass ? { isValid: true } : this.buildFailureResult(rule, defaultMsg);
  }

  private validateDate(val: string | number, rule: IDataValidationRule): IValidationResult {
    const toEpoch = (v: string | number | undefined): number => {
      if (v === undefined || v === "") return Number.NaN;
      const num = Number(v);
      if (!Number.isNaN(num) && num > 1000 && !String(v).includes("-")) return (num - 25569) * 86400000;
      return Date.parse(String(v).trim());
    };
    const ts = toEpoch(val);
    const invalidDateMsg = isEnglishLocale()
      ? "The value entered must be a valid date (e.g. 2026-05-01)"
      : "输入的值必须是有效日期 (如 2026-05-01)";
    if (Number.isNaN(ts)) return this.buildFailureResult(rule, invalidDateMsg);
    const d1 = toEpoch(rule.formula1);
    const d2 = toEpoch(rule.formula2);
    if (Number.isNaN(d1)) return { isValid: true };
    const op = rule.operator ?? "BETWEEN";
    const pass =
      op === "BETWEEN" ? ts >= d1 && (Number.isNaN(d2) || ts <= d2)
      : op === "NOT_BETWEEN" ? ts < d1 || (!Number.isNaN(d2) && ts > d2)
      : op === "GREATER_THAN" ? ts > d1
      : op === "GREATER_EQUAL" ? ts >= d1
      : op === "LESS_THAN" ? ts < d1
      : op === "LESS_EQUAL" ? ts <= d1
      : op === "NOT_EQUAL" ? ts !== d1 : ts === d1;
    const rangeMsg = isEnglishLocale() ? "The date entered is outside the allowed date range" : "输入的日期不在允许的日期范围内";
    return pass ? { isValid: true } : this.buildFailureResult(rule, rangeMsg);
  }

  private validateTextLength(val: string | number, rule: IDataValidationRule): IValidationResult {
    const len = String(val).length;
    const minLen = parseInt(rule.formula1 ?? "0", 10);
    const maxLen = parseInt(rule.formula2 ?? "0", 10);
    const op = rule.operator ?? "BETWEEN";

    let pass = false;
    switch (op) {
      case "BETWEEN": pass = len >= minLen && len <= maxLen; break;
      case "NOT_BETWEEN": pass = len < minLen || len > maxLen; break;
      case "EQUAL": pass = len === minLen; break;
      case "NOT_EQUAL": pass = len !== minLen; break;
      case "GREATER_THAN": pass = len > minLen; break;
      case "LESS_THAN": pass = len < minLen; break;
      case "GREATER_EQUAL": pass = len >= minLen; break;
      case "LESS_EQUAL": pass = len <= minLen; break;
      default: pass = len >= minLen && len <= maxLen; break;
    }
    const defaultMsg = isEnglishLocale() ? "The text length does not meet the validation criteria" : "文本长度不符合规范";
    return pass ? { isValid: true } : this.buildFailureResult(rule, defaultMsg);
  }

  private buildFailureResult(rule: IDataValidationRule, defaultMsg: string): IValidationResult {
    return {
      isValid: false,
      errorStyle: rule.errorStyle ?? "STOP",
      errorTitle: rule.errorTitle ?? (isEnglishLocale() ? "Data Validation Error" : "数据输入错误"),
      errorMessage: rule.errorMessage ?? defaultMsg
    };
  }
}
