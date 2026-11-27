import type { FieldEvalEnvironment } from "./WriterAutoCorrectAndFields";

const DATE_FORMAT_SWITCH = "\\@";
const NUMBER_FORMAT_SWITCH = "\\#";

export interface ParsedFieldTokens {
  readonly head: string;
  readonly argumentsList: readonly string[];
  readonly switches: ReadonlyMap<string, string>;
}

export function unwrapNestedFields(
  rawCode: string,
  evaluator: (innerCode: string) => string
): string {
  let expanded = rawCode;
  const nestedPattern = /\{([^{}]+)\}/;
  let safetyLoopCount = 0;
  while (nestedPattern.test(expanded) && safetyLoopCount < 10) {
    expanded = expanded.replace(nestedPattern, (_match, innerGroup: string) => {
      return evaluator(innerGroup);
    });
    safetyLoopCount += 1;
  }
  return expanded;
}

export function evaluateSimpleArithmetic(expression: string): number | null {
  const sanitized = expression.replace(/\s+/g, "");
  if (!/^[-+*/()0-9.]+$/.test(sanitized)) return null;
  try {
    const computeResult = Function(`"use strict"; return (${sanitized});`)();
    return typeof computeResult === "number" && Number.isFinite(computeResult)
      ? computeResult
      : null;
  } catch {
    return null;
  }
}

export function tokenizeFieldCode(rawCode: string): ParsedFieldTokens {
  const trimmed = rawCode.trim();
  const rawTokens = trimmed.match(/"[^"]*"|'[^']*'|\S+/g) ?? [];
  const cleanedTokens = rawTokens.map((tokenItem) =>
    tokenItem.startsWith('"') && tokenItem.endsWith('"')
      ? tokenItem.slice(1, -1)
      : tokenItem.startsWith("'") && tokenItem.endsWith("'")
        ? tokenItem.slice(1, -1)
        : tokenItem
  );
  const head = (cleanedTokens[0] ?? "").toUpperCase();
  const argumentsList: string[] = [];
  const switches = new Map<string, string>();

  let currentIndex = 1;
  while (currentIndex < cleanedTokens.length) {
    const currentToken = cleanedTokens[currentIndex];
    if (currentToken.startsWith("\\") && currentToken.length >= 2) {
      const switchKey = currentToken.slice(0, 2);
      const switchVal = currentToken.length > 2
        ? currentToken.slice(2)
        : cleanedTokens[currentIndex + 1] ?? "";
      switches.set(switchKey, switchVal);
      currentIndex += currentToken.length > 2 ? 1 : 2;
    } else {
      argumentsList.push(currentToken);
      currentIndex += 1;
    }
  }
  return { head, argumentsList, switches };
}

function evalOrderedComparison<T extends number | string>(left: T, operator: string, right: T): boolean {
  if (operator === "=" || operator === "==") return left === right;
  if (operator === "<>" || operator === "!=") return left !== right;
  if (operator === ">") return left > right;
  if (operator === ">=") return left >= right;
  if (operator === "<") return left < right;
  if (operator === "<=") return left <= right;
  return false;
}

function compareOperands(leftOperand: string, operator: string, rightOperand: string): boolean {
  const leftNumber = Number(leftOperand);
  const rightNumber = Number(rightOperand);
  if (Number.isFinite(leftNumber) && Number.isFinite(rightNumber)) {
    return evalOrderedComparison(leftNumber, operator, rightNumber);
  }
  return evalOrderedComparison(leftOperand, operator, rightOperand);
}

export function evaluateIfField(
  args: readonly string[],
  environment: FieldEvalEnvironment
): string {
  if (args.length < 4) return "";
  const rawLeft = args[0];
  const operator = args[1];
  const rawRight = args[2];
  const trueResult = args[3];
  const falseResult = args[4] ?? "";

  const resolveValue = (operand: string): string => {
    const upperOperand = operand.toUpperCase();
    if (upperOperand === "PAGE") return String(environment.pageNumber ?? 1);
    if (upperOperand === "NUMPAGES") return String(environment.totalPages ?? 1);
    if (upperOperand === "TITLE") return environment.docTitle ?? "";
    if (upperOperand === "AUTHOR") return environment.author ?? "";
    return operand;
  };

  const leftValue = resolveValue(rawLeft);
  const rightValue = resolveValue(rawRight);
  const isConditionMet = compareOperands(leftValue, operator, rightValue);
  return isConditionMet ? trueResult : falseResult;
}

export function evaluateStyleRefField(
  args: readonly string[],
  environment: FieldEvalEnvironment
): string {
  const targetStyle = (args[0] ?? "").toLowerCase();
  if (!targetStyle || !environment.headings || environment.headings.length === 0) {
    return "";
  }
  const matchedHeading = environment.headings.find((headingItem) =>
    headingItem.toLowerCase().includes(targetStyle)
  );
  return matchedHeading ?? environment.headings[0] ?? "";
}

export function evaluateFileNameField(
  parsedTokens: ParsedFieldTokens,
  environment: FieldEvalEnvironment
): string {
  const baseName = environment.docTitle ? `${environment.docTitle}.docx` : "Document1.docx";
  const hasFullPathSwitch = parsedTokens.switches.has("\\p");
  return hasFullPathSwitch ? `/workspace/${baseName}` : baseName;
}

export function formatCustomDate(targetDate: Date, formatPattern: string): string {
  const yearFull = String(targetDate.getFullYear());
  const monthNum = targetDate.getMonth() + 1;
  const monthPadded = String(monthNum).padStart(2, "0");
  const dayNum = targetDate.getDate();
  const dayPadded = String(dayNum).padStart(2, "0");
  const hourNum = targetDate.getHours();
  const hourPadded = String(hourNum).padStart(2, "0");
  const minuteNum = targetDate.getMinutes();
  const minutePadded = String(minuteNum).padStart(2, "0");
  const secondNum = targetDate.getSeconds();
  const secondPadded = String(secondNum).padStart(2, "0");

  return formatPattern
    .replace(/yyyy/gi, yearFull)
    .replace(/MM/g, monthPadded)
    .replace(/M/g, String(monthNum))
    .replace(/dd/gi, dayPadded)
    .replace(/d/gi, String(dayNum))
    .replace(/HH/g, hourPadded)
    .replace(/mm/g, minutePadded)
    .replace(/ss/g, secondPadded);
}

export function formatCustomNumber(numericValue: number, formatPattern: string): string {
  if (formatPattern.includes("%")) {
    return `${(numericValue * 100).toFixed(0)}%`;
  }
  const decimalMatch = formatPattern.match(/\.(0+)/);
  if (decimalMatch) {
    const decimalPlaces = decimalMatch[1].length;
    return numericValue.toFixed(decimalPlaces);
  }
  const zeroPadMatch = formatPattern.match(/^(0+)/);
  if (zeroPadMatch) {
    const padLength = zeroPadMatch[1].length;
    return String(Math.round(numericValue)).padStart(padLength, "0");
  }
  return String(numericValue);
}

export function applyFieldSwitches(
  evaluatedValue: string,
  parsedTokens: ParsedFieldTokens,
  environment: FieldEvalEnvironment
): string {
  let resultValue = evaluatedValue;
  const dateSwitchPattern = parsedTokens.switches.get(DATE_FORMAT_SWITCH);
  if (dateSwitchPattern) {
    const targetDate = environment.now ?? new Date();
    resultValue = formatCustomDate(targetDate, dateSwitchPattern);
  }

  const numberSwitchPattern = parsedTokens.switches.get(NUMBER_FORMAT_SWITCH);
  if (numberSwitchPattern) {
    const numericCandidate = Number(resultValue);
    if (Number.isFinite(numericCandidate)) {
      resultValue = formatCustomNumber(numericCandidate, numberSwitchPattern);
    }
  }

  return resultValue;
}
