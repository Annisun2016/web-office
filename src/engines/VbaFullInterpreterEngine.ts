import { detectForbiddenMacroSyntax, MAX_MACRO_OPS } from "./MacroDrawer";
import {
  createSandboxComObject,
  createWin32ApiShimRuntime,
  parseVbaDeclareStatement,
  type SandboxAuditEvent
} from "./Win32ComActiveXSandboxEngine";

export interface VbaRuntimeExecResult {
  readonly success: boolean;
  readonly logs: readonly string[];
  readonly cells: Readonly<Record<string, string>>;
  readonly auditEvents?: readonly SandboxAuditEvent[];
  readonly error?: string;
}

/** P2-02: VBA 内置标准函数运行时库（字符串 / 数学 / 类型转换 / 数组 / 日期）。 */
export const VBA_STDLIB_RUNTIME = Object.freeze({
  Len: (text: unknown): number => String(text ?? "").length,
  Left: (text: unknown, count: number): string => String(text ?? "").slice(0, Math.max(0, Math.trunc(count))),
  Right: (text: unknown, count: number): string => {
    const str = String(text ?? "");
    const len = Math.max(0, Math.trunc(count));
    return len === 0 ? "" : str.slice(-len);
  },
  Mid: (text: unknown, start1Based: number, length?: number): string => {
    const str = String(text ?? "");
    const startIdx = Math.max(0, Math.trunc(start1Based) - 1);
    return length === undefined ? str.slice(startIdx) : str.slice(startIdx, startIdx + Math.max(0, Math.trunc(length)));
  },
  InStr: (startOrStr: number | string, strOrFind: string, maybeFind?: string): number => {
    const startIdx = typeof startOrStr === "number" ? Math.max(0, Math.trunc(startOrStr) - 1) : 0;
    const haystack = typeof startOrStr === "number" ? String(strOrFind ?? "") : String(startOrStr ?? "");
    const needle = typeof startOrStr === "number" ? String(maybeFind ?? "") : String(strOrFind ?? "");
    const found = haystack.indexOf(needle, startIdx);
    return found >= 0 ? found + 1 : 0;
  },
  Replace: (text: unknown, find: string, repl: string): string => String(text ?? "").split(find).join(repl),
  Trim: (text: unknown): string => String(text ?? "").trim(),
  LTrim: (text: unknown): string => String(text ?? "").trimStart(),
  RTrim: (text: unknown): string => String(text ?? "").trimEnd(),
  UCase: (text: unknown): string => String(text ?? "").toUpperCase(),
  LCase: (text: unknown): string => String(text ?? "").toLowerCase(),
  Split: (text: unknown, delim = " "): string[] => String(text ?? "").split(delim),
  Join: (arr: readonly unknown[], delim = " "): string => arr.map(String).join(delim),
  Abs: (num: number): number => Math.abs(Number(num)),
  Round: (num: number, digits = 0): number => {
    const factor = Math.pow(10, Math.trunc(digits));
    return Math.round(Number(num) * factor) / factor;
  },
  Int: (num: number): number => Math.floor(Number(num)),
  Sqr: (num: number): number => Math.sqrt(Number(num)),
  CStr: (val: unknown): string => String(val ?? ""),
  CInt: (val: unknown): number => Math.round(Number(val) || 0),
  CDbl: (val: unknown): number => Number(val) || 0,
  IsNumeric: (val: unknown): boolean => val !== "" && val !== null && val !== undefined && Number.isFinite(Number(val)),
  IsEmpty: (val: unknown): boolean => val === undefined || val === null || val === "",
  UBound: (arr: readonly unknown[]): number => Math.max(0, arr.length - 1),
  LBound: (): number => 0,
  Array: (...items: unknown[]): unknown[] => items,
  Now: (): string => new Date().toISOString(),
  Date: (): string => new Date().toISOString().slice(0, 10),
  Year: (iso: string): number => new Date(iso).getFullYear(),
  Month: (iso: string): number => new Date(iso).getMonth() + 1,
  Day: (iso: string): number => new Date(iso).getDate()
});

function normalizeVbaCondition(rawCond: string): string {
  return rawCond
    .replace(/\bAnd\b/gi, "&&")
    .replace(/\bOr\b/gi, "||")
    .replace(/\bNot\b/gi, "!")
    .replace(/<>/g, "!==")
    .replace(/(?<![<>!=])=(?!=)/g, "===");
}

function normalizeVbaExpression(rawExpr: string): string {
  const escapedStrings = rawExpr.replace(/"([^"]*)"/g, (_full, inner: string) => `"${inner.replace(/\\/g, "\\\\")}"`);
  return escapedStrings
    .replace(/\s+&\s+/g, " + ")
    .replace(/\bMod\b/gi, "%")
    .replace(/\bTrue\b/g, "true")
    .replace(/\bFalse\b/g, "false");
}

interface VbaTranspileState {
  currentFnName: string | null;
  withTarget: string | null;
  selectVarStack: string[];
  selectHasFirstCase: boolean[];
  ignoreError: boolean;
}

function transpileControlFlowLine(line: string, state: VbaTranspileState): string | null {
  const subMatch = line.match(/^Sub\s+([A-Za-z_]\w*)\s*\(([^)]*)\)/i);
  if (subMatch) {
    state.currentFnName = null;
    const params = subMatch[2].split(",").map((part) => part.trim().replace(/^(?:ByVal|ByRef)\s+/i, "").replace(/\s+As\s+\w+$/i, "").trim()).filter(Boolean);
    return `function ${subMatch[1]}(${params.join(", ")}) {`;
  }
  const fnMatch = line.match(/^Function\s+([A-Za-z_]\w*)\s*\(([^)]*)\)(?:\s+As\s+\w+)?/i);
  if (fnMatch) {
    state.currentFnName = fnMatch[1];
    const params = fnMatch[2].split(",").map((part) => part.trim().replace(/^(?:ByVal|ByRef)\s+/i, "").replace(/\s+As\s+\w+$/i, "").trim()).filter(Boolean);
    return `function ${fnMatch[1]}(${params.join(", ")}) { let __vbaRet_${fnMatch[1]} = undefined;`;
  }
  if (/^End\s+Function$/i.test(line)) {
    const retName = state.currentFnName;
    state.currentFnName = null;
    return retName ? `return __vbaRet_${retName}; }` : "}";
  }
  if (/^End\s+Sub$/i.test(line)) return "}";
  if (/^On\s+Error\s+Resume\s+Next$/i.test(line)) { state.ignoreError = true; return ""; }
  if (/^On\s+Error\s+GoTo\s+0$/i.test(line)) { state.ignoreError = false; return ""; }
  const withMatch = line.match(/^With\s+(.+)$/i);
  if (withMatch) { state.withTarget = withMatch[1].trim(); return ""; }
  if (/^End\s+With$/i.test(line)) { state.withTarget = null; return ""; }
  return null;
}

function transpileSelectCaseLine(line: string, state: VbaTranspileState): string | null {
  const selMatch = line.match(/^Select\s+Case\s+(.+)$/i);
  if (selMatch) {
    const varName = `__vbaSel_${state.selectVarStack.length}`;
    state.selectVarStack.push(varName);
    state.selectHasFirstCase.push(false);
    return `const ${varName} = (${normalizeVbaExpression(selMatch[1])});`;
  }
  if (/^Case\s+Else$/i.test(line) && state.selectVarStack.length > 0) return "} else {";
  const caseMatch = line.match(/^Case\s+(.+)$/i);
  if (caseMatch && state.selectVarStack.length > 0) {
    const selVar = state.selectVarStack[state.selectVarStack.length - 1];
    const hasFirst = state.selectHasFirstCase[state.selectHasFirstCase.length - 1];
    state.selectHasFirstCase[state.selectHasFirstCase.length - 1] = true;
    const conds = caseMatch[1].split(",").map((item) => `(${selVar} === ${normalizeVbaExpression(item.trim())})`).join(" || ");
    return `${hasFirst ? "} else " : ""}if (${conds}) {`;
  }
  if (/^End\s+Select$/i.test(line) && state.selectVarStack.length > 0) {
    state.selectVarStack.pop();
    return state.selectHasFirstCase.pop() ? "}" : "";
  }
  return null;
}

function transpileBranchAndLoopLine(line: string, state: VbaTranspileState): string | null {
  const selOut = transpileSelectCaseLine(line, state);
  if (selOut !== null) return selOut;
  const forEachMatch = line.match(/^For\s+Each\s+([A-Za-z_]\w*)\s+In\s+(.+)$/i);
  if (forEachMatch) return `for (const ${forEachMatch[1]} of ${normalizeVbaExpression(forEachMatch[2])}) {`;
  const forMatch = line.match(/^For\s+([A-Za-z_]\w*)\s*=\s*(.+?)\s+To\s+(.+?)(?:\s+Step\s+(.+))?$/i);
  if (forMatch) {
    const step = forMatch[4]?.trim() || "1";
    const cmp = step.startsWith("-") ? ">=" : "<=";
    return `for (let ${forMatch[1]} = ${forMatch[2].trim()}; ${forMatch[1]} ${cmp} ${forMatch[3].trim()}; ${forMatch[1]} += ${step}) {`;
  }
  if (/^Next(?:\s+[A-Za-z_]\w*)?$/i.test(line)) return "}";
  const doWhile = line.match(/^Do\s+While\s+(.+)$/i) ?? line.match(/^While\s+(.+)$/i);
  if (doWhile) return `while (${normalizeVbaCondition(doWhile[1])}) {`;
  const doUntil = line.match(/^Do\s+Until\s+(.+)$/i);
  if (doUntil) return `while (!(${normalizeVbaCondition(doUntil[1])})) {`;
  if (/^(?:Loop|Wend)$/i.test(line)) return "}";
  if (/^Exit\s+(?:For|Do)$/i.test(line)) return "break;";
  if (/^Exit\s+Sub$/i.test(line)) return "return;";
  if (/^Exit\s+Function$/i.test(line)) return state.currentFnName ? `return __vbaRet_${state.currentFnName};` : "return;";
  const ifMatch = line.match(/^If\s+(.+?)\s+Then$/i);
  if (ifMatch) return `if (${normalizeVbaCondition(ifMatch[1])}) {`;
  const elseIfMatch = line.match(/^ElseIf\s+(.+?)\s+Then$/i);
  if (elseIfMatch) return `} else if (${normalizeVbaCondition(elseIfMatch[1])}) {`;
  if (/^Else$/i.test(line)) return "} else {";
  if (/^End\s+If$/i.test(line)) return "}";
  return null;
}

function transpileStatementBody(line: string, state: VbaTranspileState): string {
  const expanded = state.withTarget && line.startsWith(".") ? `${state.withTarget}${line}` : line;
  const setMatch = expanded.match(/^Set\s+([A-Za-z_]\w*)\s*=\s*(.+)$/i);
  if (setMatch) return `${setMatch[1]} = ${normalizeVbaExpression(setMatch[2])};`;
  const dimMatch = expanded.match(/^Dim\s+([A-Za-z_]\w*)(?:\s+As\s+[A-Za-z_]\w*)?$/i);
  if (dimMatch) return `let ${dimMatch[1]} = 0;`;
  const constMatch = expanded.match(/^Const\s+([A-Za-z_]\w*)(?:\s+As\s+\w+)?\s*=\s*(.+)$/i);
  if (constMatch) return `const ${constMatch[1]} = ${normalizeVbaExpression(constMatch[2])};`;
  const rangeAssign = expanded.match(/^(?:Application\.ActiveSheet\.)?Range\(\s*(.+?)\s*\)\.(?:Value|Value2)\s*=\s*(.+)$/i);
  if (rangeAssign) return `Application.ActiveSheet.Range(${normalizeVbaExpression(rangeAssign[1])}).Value2 = ${normalizeVbaExpression(rangeAssign[2])};`;
  const cellsAssign = expanded.match(/^(?:Application\.ActiveSheet\.)?Cells\(\s*(.+?)\s*,\s*(.+?)\s*\)\.(?:Value|Value2)\s*=\s*(.+)$/i);
  if (cellsAssign) return `Application.ActiveSheet.Cells(${normalizeVbaExpression(cellsAssign[1])}, ${normalizeVbaExpression(cellsAssign[2])}).Value2 = ${normalizeVbaExpression(cellsAssign[3])};`;
  const msgMatch = expanded.match(/^(?:MsgBox|Debug\.Print)\s+(.+)$/i);
  if (msgMatch) return `console.log(${normalizeVbaExpression(msgMatch[1])});`;
  const varAssign = expanded.match(/^([A-Za-z_]\w*)\s*=\s*(.+)$/);
  if (varAssign) {
    const lhs = state.currentFnName && varAssign[1] === state.currentFnName ? `__vbaRet_${state.currentFnName}` : varAssign[1];
    return `${lhs} = ${normalizeVbaExpression(varAssign[2])};`;
  }
  const callStmt = expanded.match(/^Call\s+(.+)$/i);
  if (callStmt) return `${normalizeVbaExpression(callStmt[1])};`;
  return `${normalizeVbaExpression(expanded)};`;
}

/** P2-01: 完整 VBA 源码转译为受控沙箱可执行 JS 代码。 */
export function compileFullVbaToSandboxJs(vbaSource: string, entrySubName?: string): string {
  const state: VbaTranspileState = { currentFnName: null, withTarget: null, selectVarStack: [], selectHasFirstCase: [], ignoreError: false };
  const outLines: string[] = [];
  let firstSubName = "";
  for (const rawLine of vbaSource.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("'") || /^(?:Option|Attribute)\b/i.test(line)) continue;
    const declSpec = parseVbaDeclareStatement(line);
    if (declSpec) {
      outLines.push(`const ${declSpec.fnName} = __win32Api.resolve(${JSON.stringify(declSpec.aliasName)});`);
      continue;
    }
    const subProbe = line.match(/^Sub\s+([A-Za-z_]\w*)\s*\(/i);
    if (subProbe && !firstSubName) firstSubName = subProbe[1];
    const ctrl = transpileControlFlowLine(line, state);
    if (ctrl !== null) { if (ctrl) outLines.push(ctrl); continue; }
    const branch = transpileBranchAndLoopLine(line, state);
    if (branch !== null) { if (branch) outLines.push(branch); continue; }
    const stmt = transpileStatementBody(line, state);
    outLines.push(state.ignoreError ? `try { ${stmt} } catch (__vbaErr) { void __vbaErr; }` : stmt);
  }
  const invokeTarget = entrySubName ?? firstSubName;
  if (invokeTarget) outLines.push(`${invokeTarget}();`);
  return outLines.join("\n");
}

function indexToColName(colIndex: number): string {
  let num = Math.max(1, colIndex);
  let out = "";
  while (num > 0) {
    const rem = (num - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    num = Math.floor((num - 1) / 26);
  }
  return out;
}

function createVbaActiveSheetProxy(cells: Record<string, string>, bump: () => void) {
  return {
    Range: (coord: string) => {
      const key = String(coord).trim().toUpperCase();
      return {
        get Value2(): string { bump(); return cells[key] ?? ""; },
        set Value2(val: unknown) { bump(); cells[key] = String(val ?? ""); },
        get Value(): string { bump(); return cells[key] ?? ""; },
        set Value(val: unknown) { bump(); cells[key] = String(val ?? ""); }
      };
    },
    Cells: (row: number, col: number) => {
      const key = `${indexToColName(col)}${Math.max(1, Math.trunc(row))}`;
      return {
        get Value2(): string { bump(); return cells[key] ?? ""; },
        set Value2(val: unknown) { bump(); cells[key] = String(val ?? ""); }
      };
    }
  };
}

/** P2-01 & P2-02: 在受控沙箱中直接执行完整 VBA 脚本（注入全部 VBA 内置标准函数、COM 与 Win32 垫片）。 */
export function executeFullVbaInSandbox(
  vbaSource: string,
  initialCells: Readonly<Record<string, string>> = {},
  entrySubName?: string
): VbaRuntimeExecResult {
  const cells: Record<string, string> = { ...initialCells };
  const logs: string[] = [];
  const auditEvents: SandboxAuditEvent[] = [];
  const virtualFiles = new Map<string, string>();
  const win32Api = createWin32ApiShimRuntime(auditEvents);
  const createObjectFn = (progId: string): Record<string, unknown> => createSandboxComObject(progId, virtualFiles, auditEvents);
  const jsBody = compileFullVbaToSandboxJs(vbaSource, entrySubName);
  const forbidden = detectForbiddenMacroSyntax(jsBody);
  if (forbidden) return { success: false, logs, cells, auditEvents, error: `VBA 安全拦截：禁止使用 ${forbidden}` };
  let ops = 0;
  const activeSheet = createVbaActiveSheetProxy(cells, () => {
    ops += 1;
    if (ops > MAX_MACRO_OPS) throw new Error(`VBA 执行超出最大步数限制 (${MAX_MACRO_OPS})`);
  });
  const stdNames = Object.keys(VBA_STDLIB_RUNTIME);
  const stdVals = Object.values(VBA_STDLIB_RUNTIME);
  try {
    const runner = new Function("Application", "console", "CreateObject", "__win32Api", ...stdNames, `"use strict";\n${jsBody}`);
    runner({ ActiveSheet: activeSheet }, { log: (...args: unknown[]) => logs.push(args.map(String).join(" ")) }, createObjectFn, win32Api, ...stdVals);
    return { success: true, logs, cells, auditEvents };
  } catch (execErr: unknown) {
    return { success: false, logs, cells, auditEvents, error: execErr instanceof Error ? execErr.message : String(execErr) };
  }
}
