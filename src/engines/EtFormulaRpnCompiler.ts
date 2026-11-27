/**
 * 电子表格 (ET) 词法分析与 RPN 逆波兰表达式编译器
 * 对齐电子表格核心 compileFormula 与 IFormula* 规范
 */

export type RpnTokenType =
  | "NUMBER"
  | "STRING"
  | "BOOLEAN"
  | "ERROR"
  | "CELL_REF"
  | "RANGE_REF"
  | "FUNCTION"
  | "OPERATOR";

export interface IRpnToken {
  type: RpnTokenType;
  value: string;
  argCount?: number;
}

interface RawLexToken {
  value: string;
  wsBefore: boolean;
}

type ParenScopeKind = "FUNC" | "GROUP";

const NUMBER_TOKEN_RE = /^(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/;
const ERROR_LITERAL_PREFIX_RE = /^#(?:NULL!|DIV\/0!|VALUE!|REF!|NAME\?|NUM!|N\/A|SPILL!|CALC!|CIRCULAR!)/i;
const ERROR_TOKEN_EXACT_RE = /^#(?:NULL!|DIV\/0!|VALUE!|REF!|NAME\?|NUM!|N\/A|SPILL!|CALC!|CIRCULAR!)$/i;
const RANGE_COORD_BODY_RE = /^(?:\$?[A-Za-z]{1,3}\$?\d+:\$?[A-Za-z]{1,3}\$?\d+|\$?[A-Za-z]{1,3}:\$?[A-Za-z]{1,3}|\$?\d+:\$?\d+)$/;
const SINGLE_CELL_COORD_RE = /^\$?[A-Za-z]{1,3}\$?\d+$/;
const BARE_IDENT_RE = /^[A-Za-z_$\u4e00-\u9fa5][A-Za-z0-9_$.\u4e00-\u9fa5]*$/;

function readQuotedSegment(text: string, startIdx: number, quoteChar: string): { raw: string; nextIdx: number } {
  let end = startIdx + 1;
  while (end < text.length) {
    if (text[end] === quoteChar) {
      if (text[end + 1] === quoteChar) {
        end += 2;
        continue;
      }
      return { raw: text.slice(startIdx, end + 1), nextIdx: end + 1 };
    }
    end += 1;
  }
  return { raw: text.slice(startIdx), nextIdx: text.length };
}

function splitSheetQualifiedRef(token: string): { sheetPrefix: string; refBody: string } | null {
  if (token.startsWith('"')) return null;
  if (token.startsWith("'")) {
    const quoted = readQuotedSegment(token, 0, "'");
    if (token[quoted.nextIdx] === "!" && quoted.nextIdx + 1 < token.length) {
      return { sheetPrefix: `${quoted.raw}!`, refBody: token.slice(quoted.nextIdx + 1) };
    }
    return null;
  }
  const bangIdx = token.indexOf("!");
  if (bangIdx > 0 && bangIdx + 1 < token.length) {
    return { sheetPrefix: token.slice(0, bangIdx + 1), refBody: token.slice(bangIdx + 1) };
  }
  return null;
}

function normalizeRefTokenValue(token: string): string {
  const qualified = splitSheetQualifiedRef(token);
  if (qualified) {
    return `${qualified.sheetPrefix}${qualified.refBody.toUpperCase()}`;
  }
  return token.toUpperCase();
}

function isRangeRefToken(token: string): boolean {
  const qualified = splitSheetQualifiedRef(token);
  const body = qualified ? qualified.refBody : token;
  return RANGE_COORD_BODY_RE.test(body);
}

function isSheetCellRefToken(token: string): boolean {
  const qualified = splitSheetQualifiedRef(token);
  if (!qualified) return false;
  return SINGLE_CELL_COORD_RE.test(qualified.refBody) || BARE_IDENT_RE.test(qualified.refBody);
}

export class EtFormulaRpnCompiler {
  private static readonly OPERATOR_PRECEDENCE: Record<string, number> = {
    " ": 8,
    ",": 7,
    "%": 6,
    "u-": 5,
    "u+": 5,
    "^": 4,
    "*": 3,
    "/": 3,
    "+": 2,
    "-": 2,
    "&": 1.5,
    "=": 1,
    ">": 1,
    "<": 1,
    ">=": 1,
    "<=": 1,
    "<>": 1
  };

  public tokenize(formulaText: string): string[] {
    const text = formulaText.trim().replace(/^=/, "");
    const rawTokens: RawLexToken[] = [];
    let idx = 0;
    let wsBefore = false;
    while (idx < text.length) {
      if (/\s/.test(text[idx])) {
        wsBefore = true;
        idx += 1;
        continue;
      }
      const next = this.readSingleRawToken(text, idx);
      rawTokens.push({ value: next.token, wsBefore });
      wsBefore = false;
      idx = next.nextIdx;
    }
    return this.injectIntersectionSpaces(rawTokens);
  }

  private readSingleRawToken(text: string, idx: number): { token: string; nextIdx: number } {
    const ch = text[idx];
    if (ch === '"') {
      const strSeg = readQuotedSegment(text, idx, '"');
      return { token: strSeg.raw, nextIdx: strSeg.nextIdx };
    }
    if (ch === "'") {
      const sheetSeg = readQuotedSegment(text, idx, "'");
      if (text[sheetSeg.nextIdx] === "!") {
        let end = sheetSeg.nextIdx + 1;
        while (end < text.length && !/\s/.test(text[end]) && !this.isOperatorOrDelimiter(text[end]) && text[end] !== '"') {
          end += 1;
        }
        return { token: text.slice(idx, end), nextIdx: end };
      }
      return { token: sheetSeg.raw, nextIdx: sheetSeg.nextIdx };
    }
    if (ch === "#") {
      const errMatch = text.slice(idx).match(ERROR_LITERAL_PREFIX_RE);
      if (errMatch) return { token: errMatch[0].toUpperCase(), nextIdx: idx + errMatch[0].length };
    }
    const twoChar = text.slice(idx, idx + 2);
    if (twoChar === ">=" || twoChar === "<=" || twoChar === "<>") {
      return { token: twoChar, nextIdx: idx + 2 };
    }
    const numMatch = /[0-9.]/.test(ch) ? text.slice(idx).match(/^(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?/) : null;
    if (numMatch) return { token: numMatch[0], nextIdx: idx + numMatch[0].length };
    if (this.isOperatorOrDelimiter(ch)) return { token: ch, nextIdx: idx + 1 };
    let end = idx;
    while (end < text.length && !/\s/.test(text[end]) && !this.isOperatorOrDelimiter(text[end]) && text[end] !== '"') {
      end += 1;
    }
    return { token: text.slice(idx, end), nextIdx: end };
  }

  private injectIntersectionSpaces(rawTokens: RawLexToken[]): string[] {
    const result: string[] = [];
    for (let i = 0; i < rawTokens.length; i += 1) {
      const cur = rawTokens[i];
      if (i > 0 && cur.wsBefore) {
        const prevVal = rawTokens[i - 1].value;
        const nextVal = rawTokens[i + 1]?.value;
        if (this.canEndReference(prevVal, cur.value) && this.canStartReference(cur.value, nextVal)) {
          result.push(" ");
        }
      }
      result.push(cur.value);
    }
    return result;
  }

  private canEndReference(prev: string, cur: string): boolean {
    if (prev === ")" || isRangeRefToken(prev) || isSheetCellRefToken(prev)) return true;
    return (SINGLE_CELL_COORD_RE.test(prev) || BARE_IDENT_RE.test(prev)) && cur !== "(" && !/^(?:TRUE|FALSE)$/i.test(prev);
  }

  private canStartReference(cur: string, afterCur?: string): boolean {
    if (cur === "(" || isRangeRefToken(cur) || isSheetCellRefToken(cur)) return true;
    return (SINGLE_CELL_COORD_RE.test(cur) || BARE_IDENT_RE.test(cur)) && afterCur !== "(" && !/^(?:TRUE|FALSE)$/i.test(cur);
  }

  private isOperatorOrDelimiter(ch: string): boolean {
    return "+-*/^&=><%(),".includes(ch);
  }

  public compileToRpn(formulaText: string): IRpnToken[] {
    const rawTokens = this.tokenize(formulaText);
    const outputQueue: IRpnToken[] = [];
    const operatorStack: string[] = [];
    const argCountStack: number[] = [];
    const parenKindStack: ParenScopeKind[] = [];

    for (let idx = 0; idx < rawTokens.length; idx += 1) {
      const prev = rawTokens[idx - 1];
      let token = rawTokens[idx];
      const isUnaryCtx = idx === 0 || prev === "(" || prev === "," || (prev !== "%" && this.isOperator(prev ?? ""));
      if ((token === "-" || token === "+") && isUnaryCtx) {
        token = token === "-" ? "u-" : "u+";
      }
      this.processToken(token, prev, rawTokens[idx + 1], rawTokens[idx + 2], outputQueue, operatorStack, argCountStack, parenKindStack);
    }

    while (operatorStack.length > 0) {
      outputQueue.push({ type: "OPERATOR", value: operatorStack.pop()! });
    }
    return outputQueue;
  }

  private emitIdentifierOrRef(
    token: string,
    nextToken: string | undefined,
    afterNextToken: string | undefined,
    output: IRpnToken[],
    opStack: string[],
    argStack: number[]
  ): void {
    if (isRangeRefToken(token)) {
      output.push({ type: "RANGE_REF", value: normalizeRefTokenValue(token) });
    } else if (isSheetCellRefToken(token)) {
      output.push({ type: "CELL_REF", value: normalizeRefTokenValue(token) });
    } else if (nextToken === "(") {
      opStack.push(token.toUpperCase());
      argStack.push(afterNextToken === ")" ? 0 : 1);
    } else {
      output.push({ type: "CELL_REF", value: token.toUpperCase() });
    }
  }

  private processToken(
    token: string,
    prevToken: string | undefined,
    nextToken: string | undefined,
    afterNextToken: string | undefined,
    output: IRpnToken[],
    opStack: string[],
    argStack: number[],
    parenStack: ParenScopeKind[]
  ): void {
    if (NUMBER_TOKEN_RE.test(token)) {
      output.push({ type: "NUMBER", value: token });
    } else if (token.startsWith('"')) {
      output.push({ type: "STRING", value: token.slice(1, -1).replace(/""/g, '"') });
    } else if (/^(?:TRUE|FALSE)$/i.test(token) && nextToken !== "(") {
      output.push({ type: "BOOLEAN", value: token.toUpperCase() });
    } else if (ERROR_TOKEN_EXACT_RE.test(token)) {
      output.push({ type: "ERROR", value: token.toUpperCase() });
    } else if (isRangeRefToken(token) || isSheetCellRefToken(token) || BARE_IDENT_RE.test(token)) {
      this.emitIdentifierOrRef(token, nextToken, afterNextToken, output, opStack, argStack);
    } else if (token === "(") {
      const isFuncCall = Boolean(prevToken && BARE_IDENT_RE.test(prevToken) && !isRangeRefToken(prevToken) && !isSheetCellRefToken(prevToken));
      parenStack.push(isFuncCall ? "FUNC" : "GROUP");
      opStack.push(token);
    } else if (token === ",") {
      this.handleComma(output, opStack, argStack, parenStack);
    } else if (token === ")") {
      this.handleCloseParen(output, opStack, argStack, parenStack);
    } else if (this.isOperator(token)) {
      this.handleOperator(token, output, opStack);
    }
  }

  private isOperator(token: string): boolean {
    return token in EtFormulaRpnCompiler.OPERATOR_PRECEDENCE;
  }

  private handleComma(
    output: IRpnToken[],
    opStack: string[],
    argStack: number[],
    parenStack: ParenScopeKind[]
  ): void {
    if (parenStack[parenStack.length - 1] === "FUNC") {
      while (opStack.length > 0 && opStack[opStack.length - 1] !== "(") {
        output.push({ type: "OPERATOR", value: opStack.pop()! });
      }
      if (argStack.length > 0) {
        argStack[argStack.length - 1] += 1;
      }
      return;
    }
    this.handleOperator(",", output, opStack);
  }

  private handleCloseParen(
    output: IRpnToken[],
    opStack: string[],
    argStack: number[],
    parenStack: ParenScopeKind[]
  ): void {
    while (opStack.length > 0 && opStack[opStack.length - 1] !== "(") {
      output.push({ type: "OPERATOR", value: opStack.pop()! });
    }
    if (opStack[opStack.length - 1] === "(") opStack.pop();
    const scopeKind = parenStack.pop();
    if (scopeKind === "FUNC") {
      const funcName = opStack.pop();
      const args = argStack.pop() ?? 0;
      if (funcName) {
        output.push({ type: "FUNCTION", value: funcName, argCount: args });
      }
    }
  }

  private handleOperator(token: string, output: IRpnToken[], opStack: string[]): void {
    const prec = EtFormulaRpnCompiler.OPERATOR_PRECEDENCE[token] ?? 0;
    const isRightAssoc = token === "u-" || token === "u+";
    while (opStack.length > 0 && opStack[opStack.length - 1] !== "(") {
      const topPrec = EtFormulaRpnCompiler.OPERATOR_PRECEDENCE[opStack[opStack.length - 1]] ?? 0;
      if (isRightAssoc ? topPrec > prec : topPrec >= prec) {
        output.push({ type: "OPERATOR", value: opStack.pop()! });
      } else {
        break;
      }
    }
    opStack.push(token);
  }
}
