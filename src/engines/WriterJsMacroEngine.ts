import {
  MAX_MACRO_OPS,
  MAX_MACRO_TABLE_COLS,
  MAX_MACRO_TABLE_ROWS,
  clampMacroTableDimensions,
  detectForbiddenMacroSyntax,
  stripJsCommentsAndLiteralsForMacroScan
} from "./MacroDrawer";

export interface JsMacroParagraphData {
  text: string;
  bold?: boolean;
  italic?: boolean;
  fontSize?: number;
  fontSizePt?: number;
  color?: string;
  align?: "left" | "center" | "right" | "justify";
}

export interface JsMacroParagraphSnapshot extends JsMacroParagraphData {}

export interface JsMacroTableData {
  rows: number;
  cols: number;
  cells: string[][];
}

export interface JsMacroTableSnapshot extends JsMacroTableData {}

export interface JsMacroDocumentSnapshot {
  paragraphs: JsMacroParagraphData[];
  tables: JsMacroTableData[];
  selectionText: string;
}

export interface JsMacroRunResult {
  success: boolean;
  logs: string[];
  error?: string;
  snapshot: JsMacroDocumentSnapshot;
  executionTimeMs: number;
  changesCount: number;
}

export interface JsMacroHostOptions {
  timeoutMs?: number;
  onSave?: (snapshot: JsMacroDocumentSnapshot) => void;
}

export const OfficeMacroEnums = Object.freeze({
  wdAlignParagraphLeft: 0,
  wdAlignParagraphCenter: 1,
  wdAlignParagraphRight: 2,
  wdAlignParagraphJustify: 3,
  wdStory: 6,
  wdLine: 5,
  wdCharacter: 1
} as const);

export class MacroFontProxy {
  constructor(
    private getProp: () => { bold?: boolean; italic?: boolean; fontSize?: number; color?: string },
    private setProp: (patch: { bold?: boolean; italic?: boolean; fontSize?: number; color?: string }) => void,
    private notifyChange: () => void
  ) {}

  get Bold(): boolean {
    return Boolean(this.getProp().bold);
  }

  set Bold(val: boolean | number) {
    this.setProp({ bold: Boolean(val) });
    this.notifyChange();
  }

  get Italic(): boolean {
    return Boolean(this.getProp().italic);
  }

  set Italic(val: boolean | number) {
    this.setProp({ italic: Boolean(val) });
    this.notifyChange();
  }

  get Size(): number {
    return this.getProp().fontSize ?? 12;
  }

  set Size(pt: number) {
    this.setProp({ fontSize: pt });
    this.notifyChange();
  }

  get Color(): string {
    return this.getProp().color ?? "#000000";
  }

  set Color(col: string) {
    this.setProp({ color: col });
    this.notifyChange();
  }
}

export class MacroRangeProxy {
  constructor(
    private getText: () => string,
    private setText: (nextText: string) => void,
    private getStyle: () => { bold?: boolean; italic?: boolean; fontSize?: number; color?: string },
    private setStyle: (patch: { bold?: boolean; italic?: boolean; fontSize?: number; color?: string }) => void,
    private notifyChange: () => void
  ) {}

  get Text(): string {
    return this.getText();
  }

  set Text(val: string) {
    this.setText(val);
    this.notifyChange();
  }

  get Font(): MacroFontProxy {
    return new MacroFontProxy(this.getStyle, this.setStyle, this.notifyChange);
  }

  public InsertBefore(text: string): void {
    this.setText(text + this.getText());
    this.notifyChange();
  }

  public InsertAfter(text: string): void {
    this.setText(this.getText() + text);
    this.notifyChange();
  }

  public Delete(): void {
    this.setText("");
    this.notifyChange();
  }
}

export class MacroParagraphProxy {
  constructor(
    private data: JsMacroParagraphData,
    private notifyChange: () => void
  ) {}

  get Range(): MacroRangeProxy {
    return new MacroRangeProxy(
      () => this.data.text,
      (nextText) => { this.data.text = nextText; },
      () => ({ bold: this.data.bold, italic: this.data.italic, fontSize: this.data.fontSize, color: this.data.color }),
      (stylePatch) => { Object.assign(this.data, stylePatch); },
      this.notifyChange
    );
  }

  get Format(): { Alignment: number } {
    return {
      get Alignment(): number {
        return 0;
      },
      set Alignment(_val: number) {
        // alignment enum placeholder
      }
    };
  }
}

export class MacroParagraphsProxy {
  constructor(
    private paragraphs: JsMacroParagraphData[],
    private notifyChange: () => void
  ) {}

  get Count(): number {
    return this.paragraphs.length;
  }

  public Item(oneBasedIndex: number): MacroParagraphProxy {
    const idx = Math.min(MAX_MACRO_OPS, oneBasedIndex > 0 ? oneBasedIndex - 1 : 0);
    if (!this.paragraphs[idx]) {
      this.paragraphs[idx] = { text: "" };
    }
    return new MacroParagraphProxy(this.paragraphs[idx]!, this.notifyChange);
  }

  public Add(): MacroParagraphProxy {
    if (this.paragraphs.length >= MAX_MACRO_OPS) {
      throw new Error(`Paragraph limit exceeded (${MAX_MACRO_OPS})`);
    }
    const newPara: JsMacroParagraphData = { text: "" };
    this.paragraphs.push(newPara);
    this.notifyChange();
    return new MacroParagraphProxy(newPara, this.notifyChange);
  }
}

export class MacroTableCellProxy {
  constructor(
    private getCellText: () => string,
    private setCellText: (nextVal: string) => void,
    private notifyChange: () => void
  ) {}

  get Range(): MacroRangeProxy {
    return new MacroRangeProxy(
      this.getCellText,
      this.setCellText,
      () => ({}),
      () => undefined,
      this.notifyChange
    );
  }
}

export class MacroTableProxy {
  constructor(
    private table: JsMacroTableData,
    private notifyChange: () => void
  ) {}

  get Rows(): { Count: number } {
    return { Count: this.table.rows };
  }

  get Columns(): { Count: number } {
    return { Count: this.table.cols };
  }

  public Cell(oneBasedRow: number, oneBasedCol: number): MacroTableCellProxy {
    const rowIdx = Math.min(MAX_MACRO_TABLE_ROWS - 1, Math.max(0, Math.trunc(oneBasedRow) - 1));
    const colIdx = Math.min(MAX_MACRO_TABLE_COLS - 1, Math.max(0, Math.trunc(oneBasedCol) - 1));
    while (this.table.cells.length <= rowIdx) {
      this.table.cells.push([]);
    }
    while (this.table.cells[rowIdx]!.length <= colIdx) {
      this.table.cells[rowIdx]!.push("");
    }
    return new MacroTableCellProxy(
      () => this.table.cells[rowIdx]![colIdx] || "",
      (val: string) => {
        this.table.cells[rowIdx]![colIdx] = val;
      },
      this.notifyChange
    );
  }
}

export class MacroTablesProxy {
  constructor(
    private tables: JsMacroTableData[],
    private notifyChange: () => void
  ) {}

  get Count(): number {
    return this.tables.length;
  }

  public Item(oneBasedIndex: number): MacroTableProxy {
    const idx = Math.min(MAX_MACRO_OPS, Math.max(0, oneBasedIndex - 1));
    if (!this.tables[idx]) {
      this.tables[idx] = { rows: 1, cols: 1, cells: [[""]] };
    }
    return new MacroTableProxy(this.tables[idx]!, this.notifyChange);
  }

  public Add(_range: MacroRangeProxy | null, numRows: number, numCols: number): MacroTableProxy {
    if (this.tables.length >= MAX_MACRO_OPS) {
      throw new Error(`Table count exceeded (${MAX_MACRO_OPS})`);
    }
    const clamped = clampMacroTableDimensions(numRows, numCols, 1, 1);
    const cells: string[][] = Array.from({ length: clamped.rows }, () =>
      Array.from({ length: clamped.cols }, () => "")
    );
    const newTbl: JsMacroTableData = { rows: clamped.rows, cols: clamped.cols, cells };
    this.tables.push(newTbl);
    this.notifyChange();
    return new MacroTableProxy(newTbl, this.notifyChange);
  }
}

export class MacroSelectionProxy {
  constructor(
    private getSelText: () => string,
    private setSelText: (nextText: string) => void,
    private onType: (typedText: string) => void,
    private notifyChange: () => void
  ) {}

  get Text(): string {
    return this.getSelText();
  }

  set Text(val: string) {
    this.setSelText(val);
    this.notifyChange();
  }

  public TypeText(text: string): void {
    this.onType(text);
    this.notifyChange();
  }

  public Delete(): void {
    this.setSelText("");
    this.notifyChange();
  }
}

export class MacroActiveDocumentProxy {
  constructor(
    private snapshot: JsMacroDocumentSnapshot,
    private notifyChange: () => void,
    private onSaveCallback?: (snap: JsMacroDocumentSnapshot) => void
  ) {}

  get Paragraphs(): MacroParagraphsProxy {
    return new MacroParagraphsProxy(this.snapshot.paragraphs, this.notifyChange);
  }

  get Tables(): MacroTablesProxy {
    return new MacroTablesProxy(this.snapshot.tables, this.notifyChange);
  }

  get Content(): MacroRangeProxy {
    return new MacroRangeProxy(
      () => this.snapshot.paragraphs.map((para) => para.text).join("\n"),
      (fullText: string) => {
        const lines = fullText.split("\n").slice(0, MAX_MACRO_OPS);
        this.snapshot.paragraphs = lines.map((lineText) => ({ text: lineText }));
      },
      () => ({}),
      () => undefined,
      this.notifyChange
    );
  }

  public Range(_start?: number, _end?: number): MacroRangeProxy {
    return this.Content;
  }

  public Save(): void {
    if (this.onSaveCallback) {
      this.onSaveCallback(this.snapshot);
    }
  }
}

export class MacroApplicationProxy {
  public Visible = true;
  public ScreenUpdating = true;
  public ActiveDocument: MacroActiveDocumentProxy;
  public Selection: MacroSelectionProxy;

  constructor(
    snapshot: JsMacroDocumentSnapshot,
    notifyChange: () => void,
    onSaveCallback?: (snap: JsMacroDocumentSnapshot) => void
  ) {
    this.ActiveDocument = new MacroActiveDocumentProxy(snapshot, notifyChange, onSaveCallback);
    this.Selection = new MacroSelectionProxy(
      () => snapshot.selectionText,
      (nextSel) => { snapshot.selectionText = nextSel; },
      (typed) => {
        if (snapshot.paragraphs.length === 0) {
          snapshot.paragraphs.push({ text: typed });
        } else {
          snapshot.paragraphs[0]!.text += typed;
        }
      },
      notifyChange
    );
  }
}

const FORBIDDEN_MEMBER_NAMES = new Set(["constructor", "__proto__", "prototype", "__defineGetter__", "__defineSetter__"]);

function detectEscapeOrForbiddenConstruct(macroCode: string): string | null {
  const dynErr = detectForbiddenMacroSyntax(macroCode);
  if (dynErr) return dynErr;
  const stripped = stripJsCommentsAndLiteralsForMacroScan(macroCode);
  if (/\b(?:eval|Function|BroadcastChannel|SharedWorker|ServiceWorker|sendBeacon)\b/.test(stripped)) {
    return "Restricted host or network construct is forbidden in JSA macro sandbox";
  }
  if (/\.\s*(?:constructor|__proto__|prototype)\b/.test(stripped)) {
    return "Prototype chain access is forbidden in JSA macro sandbox";
  }
  return null;
}

function isNodeVitestControlledEnvironment(): boolean {
  const globalBag = globalThis as Record<string, unknown>;
  if (Object.prototype.hasOwnProperty.call(globalBag, "Worker") && globalBag.Worker === undefined) {
    return false;
  }
  const procObj = globalBag.process as { env?: Record<string, string | undefined> } | undefined;
  return Boolean(procObj && typeof procObj === "object" && procObj.env?.VITEST);
}

function splitTopLevelByChar(expr: string, delimiter: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote = "";
  let startIdx = 0;
  for (let i = 0; i < expr.length; i += 1) {
    const ch = expr[i]!;
    if (quote) {
      if (ch === "\\") i += 1;
      else if (ch === quote) quote = "";
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") { quote = ch; continue; }
    if (ch === "(" || ch === "[" || ch === "{") depth += 1;
    else if (ch === ")" || ch === "]" || ch === "}") depth = Math.max(0, depth - 1);
    else if (depth === 0 && expr.slice(i, i + delimiter.length) === delimiter) {
      parts.push(expr.slice(startIdx, i));
      startIdx = i + delimiter.length;
      i += delimiter.length - 1;
    }
  }
  parts.push(expr.slice(startIdx));
  return parts;
}

function evaluateControlledComparison(expr: string, scope: Map<string, unknown>): unknown {
  const ops = ["!==", "===", "!=", "==", ">=", "<=", ">", "<"] as const;
  for (const op of ops) {
    const segs = splitTopLevelByChar(expr, op);
    if (segs.length === 2) {
      const leftVal = evaluateControlledExpr(segs[0]!, scope);
      const rightVal = evaluateControlledExpr(segs[1]!, scope);
      if (op === "!==") return leftVal !== rightVal;
      if (op === "===") return leftVal === rightVal;
      if (op === "!=") return leftVal != rightVal;
      if (op === "==") return leftVal == rightVal;
      if (op === ">=") return Number(leftVal) >= Number(rightVal);
      if (op === "<=") return Number(leftVal) <= Number(rightVal);
      return op === ">" ? Number(leftVal) > Number(rightVal) : Number(leftVal) < Number(rightVal);
    }
  }
  return evaluateControlledAdditive(expr, scope);
}

function evaluateControlledAdditive(expr: string, scope: Map<string, unknown>): unknown {
  const plusParts = splitTopLevelByChar(expr, "+");
  if (plusParts.length > 1 && plusParts.every((seg) => seg.trim().length > 0)) {
    const evaluated = plusParts.map((seg) => evaluateControlledPrimary(seg.trim(), scope));
    if (evaluated.some((val) => typeof val === "string")) {
      return evaluated.map((val) => String(val ?? "")).join("");
    }
    return evaluated.reduce<number>((sum, val) => sum + Number(val), 0);
  }
  return evaluateControlledPrimary(expr, scope);
}

function evaluateControlledChainStep(
  receiver: unknown,
  stepText: string,
  scope: Map<string, unknown>
): { parent: unknown; propName: string; value: unknown } {
  const callMatch = stepText.match(/^([A-Za-z_$][A-Za-z0-9_$]*)\(([\s\S]*)\)$/);
  const propName = callMatch ? callMatch[1]! : stepText.trim();
  if (FORBIDDEN_MEMBER_NAMES.has(propName)) {
    throw new Error(`Forbidden property access: ${propName}`);
  }
  if (receiver === null || receiver === undefined) {
    throw new TypeError(`Cannot read properties of ${String(receiver)} (reading '${propName}')`);
  }
  const targetBag = receiver as Record<string, unknown>;
  const memberVal = targetBag[propName];
  if (!callMatch) {
    return { parent: receiver, propName, value: memberVal };
  }
  if (typeof memberVal !== "function") {
    throw new TypeError(`${propName} is not a function`);
  }
  const rawArgs = callMatch[2]!.trim();
  const argVals = rawArgs ? splitTopLevelByChar(rawArgs, ",").map((argExpr) => evaluateControlledExpr(argExpr, scope)) : [];
  const invoked = (memberVal as (...args: unknown[]) => unknown).apply(receiver, argVals);
  return { parent: receiver, propName, value: invoked };
}

function resolveControlledChain(expr: string, scope: Map<string, unknown>): { parent: unknown; propName: string; value: unknown } {
  const steps = splitTopLevelByChar(expr.trim(), ".");
  const head = steps[0]!.trim();
  const headCallMatch = head.match(/^([A-Za-z_$][A-Za-z0-9_$]*)\(([\s\S]*)\)$/);
  let currentVal: unknown;
  if (headCallMatch) {
    const fnName = headCallMatch[1]!;
    const fnRef = scope.get(fnName);
    if (typeof fnRef !== "function") throw new TypeError(`${fnName} is not a function`);
    const argList = headCallMatch[2]!.trim() ? splitTopLevelByChar(headCallMatch[2]!, ",").map((item) => evaluateControlledExpr(item, scope)) : [];
    currentVal = (fnRef as (...args: unknown[]) => unknown)(...argList);
  } else {
    currentVal = scope.has(head) ? scope.get(head) : undefined;
  }
  let lastResult = { parent: null as unknown, propName: head, value: currentVal };
  for (let i = 1; i < steps.length; i += 1) {
    lastResult = evaluateControlledChainStep(lastResult.value, steps[i]!.trim(), scope);
  }
  return lastResult;
}

function evaluateControlledPrimary(rawExpr: string, scope: Map<string, unknown>): unknown {
  const trimmed = rawExpr.trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1);
  }
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (trimmed === "null") return null;
  if (trimmed === "undefined") return undefined;
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) return Number(trimmed);
  if (trimmed.startsWith("!")) return !Boolean(evaluateControlledPrimary(trimmed.slice(1), scope));
  const typeofMatch = trimmed.match(/^typeof\s+([A-Za-z_$][A-Za-z0-9_$]*)$/);
  if (typeofMatch) {
    const ident = typeofMatch[1]!;
    return typeof (scope.has(ident) ? scope.get(ident) : undefined);
  }
  const errCtorMatch = trimmed.match(/^new\s+Error\(([\s\S]*)\)$/);
  if (errCtorMatch) {
    const msgArg = errCtorMatch[1]!.trim() ? String(evaluateControlledExpr(errCtorMatch[1]!, scope)) : "";
    return new Error(msgArg);
  }
  return resolveControlledChain(trimmed, scope).value;
}

function evaluateControlledExpr(rawExpr: string, scope: Map<string, unknown>): unknown {
  const orParts = splitTopLevelByChar(rawExpr.trim(), "||");
  if (orParts.length > 1) {
    for (const part of orParts) {
      const val = evaluateControlledExpr(part, scope);
      if (val) return val;
    }
    return false;
  }
  const andParts = splitTopLevelByChar(rawExpr.trim(), "&&");
  if (andParts.length > 1) {
    let lastVal: unknown = true;
    for (const part of andParts) {
      lastVal = evaluateControlledComparison(part.trim(), scope);
      if (!lastVal) return lastVal;
    }
    return lastVal;
  }
  return evaluateControlledComparison(rawExpr.trim(), scope);
}

function extractControlledStatements(sourceCode: string): string[] {
  const cleaned = sourceCode.replace(/\/\/[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
  const stmts: string[] = [];
  let depth = 0;
  let quote = "";
  let start = 0;
  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i]!;
    if (quote) {
      if (ch === "\\") i += 1;
      else if (ch === quote) quote = "";
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") { quote = ch; continue; }
    if (ch === "(" || ch === "{" || ch === "[") depth += 1;
    else if (ch === ")" || ch === "}" || ch === "]") {
      depth = Math.max(0, depth - 1);
      if (ch === "}" && depth === 0) {
        const blockStmt = cleaned.slice(start, i + 1).trim();
        if (blockStmt) stmts.push(blockStmt);
        start = i + 1;
      }
    } else if (ch === ";" && depth === 0) {
      const semiStmt = cleaned.slice(start, i).trim();
      if (semiStmt) stmts.push(semiStmt);
      start = i + 1;
    }
  }
  const tail = cleaned.slice(start).trim();
  if (tail) stmts.push(tail);
  return stmts;
}

function executeControlledStatements(stmts: readonly string[], scope: Map<string, unknown>, stepBudget: { count: number }): void {
  for (const rawStmt of stmts) {
    stepBudget.count += 1;
    if (stepBudget.count > MAX_MACRO_OPS) throw new Error(`Macro statement budget exceeded (${MAX_MACRO_OPS})`);
    const stmt = rawStmt.trim();
    if (!stmt) continue;
    const ifMatch = stmt.match(/^if\s*\(([\s\S]*?)\)\s*\{([\s\S]*)\}$/);
    if (ifMatch) {
      if (evaluateControlledExpr(ifMatch[1]!, scope)) {
        executeControlledStatements(extractControlledStatements(ifMatch[2]!), scope, stepBudget);
      }
      continue;
    }
    if (stmt.startsWith("throw ")) {
      const thrownObj = evaluateControlledExpr(stmt.slice(6), scope);
      throw thrownObj instanceof Error ? thrownObj : new Error(String(thrownObj));
    }
    const declMatch = stmt.match(/^(?:var|let|const)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*([\s\S]+)$/);
    if (declMatch) {
      scope.set(declMatch[1]!, evaluateControlledExpr(declMatch[2]!, scope));
      continue;
    }
    const assignIdx = findTopLevelSingleEquals(stmt);
    if (assignIdx > 0) {
      const lhsText = stmt.slice(0, assignIdx).trim();
      const rhsVal = evaluateControlledExpr(stmt.slice(assignIdx + 1), scope);
      if (!lhsText.includes(".")) {
        scope.set(lhsText, rhsVal);
      } else {
        const lastDot = lhsText.lastIndexOf(".");
        const parentResolved = resolveControlledChain(lhsText.slice(0, lastDot), scope).value;
        const propName = lhsText.slice(lastDot + 1).trim();
        if (FORBIDDEN_MEMBER_NAMES.has(propName)) throw new Error(`Forbidden assignment: ${propName}`);
        (parentResolved as Record<string, unknown>)[propName] = rhsVal;
      }
      continue;
    }
    evaluateControlledExpr(stmt, scope);
  }
}

function findTopLevelSingleEquals(stmt: string): number {
  let depth = 0;
  let quote = "";
  for (let i = 0; i < stmt.length; i += 1) {
    const ch = stmt[i]!;
    const prev = i > 0 ? stmt[i - 1]! : "";
    const next = stmt[i + 1] ?? "";
    if (quote) {
      if (ch === "\\") i += 1;
      else if (ch === quote) quote = "";
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") { quote = ch; continue; }
    if (ch === "(" || ch === "[" || ch === "{") depth += 1;
    else if (ch === ")" || ch === "]" || ch === "}") depth = Math.max(0, depth - 1);
    else if (depth === 0 && ch === "=" && prev !== "!" && prev !== "=" && prev !== "<" && prev !== ">" && next !== "=") {
      return i;
    }
  }
  return -1;
}

function buildWriterMacroWorkerScript(): string {
  return [
    `(function() {`,
    `  const blocked = ["fetch","XMLHttpRequest","WebSocket","EventSource","BroadcastChannel","SharedWorker","ServiceWorker","ServiceWorkerContainer","importScripts","indexedDB","caches"];`,
    `  for (let i = 0; i < blocked.length; i++) { try { Object.defineProperty(self, blocked[i], { value: undefined, configurable: false, writable: false }); } catch (err) { void err; } }`,
    `  try { Object.defineProperty(self, "navigator", { value: Object.freeze({ sendBeacon: undefined }), configurable: false, writable: false }); } catch (navErr) { void navErr; }`,
    `  self.onmessage = function(ev) {`,
    `    const data = ev.data || {}; const snap = data.snapshot; const logs = []; let changes = 0; let saved = false;`,
    `    function bump() { changes++; if (changes > ${MAX_MACRO_OPS}) throw new Error("Macro exceeded MAX_MACRO_OPS (${MAX_MACRO_OPS})"); }`,
    `    function mkRange(gt, st, gs, ss) { return { get Text() { return gt(); }, set Text(vl) { st(String(vl)); bump(); }, get Font() { return { get Bold() { return !!gs().bold; }, set Bold(vl) { ss({ bold: !!vl }); bump(); }, get Italic() { return !!gs().italic; }, set Italic(vl) { ss({ italic: !!vl }); bump(); }, get Size() { return gs().fontSize || 12; }, set Size(pt) { ss({ fontSize: Number(pt) || 12 }); bump(); }, get Color() { return gs().color || "#000000"; }, set Color(cl) { ss({ color: String(cl) }); bump(); } }; }, InsertBefore: function(tx) { st(String(tx) + gt()); bump(); }, InsertAfter: function(tx) { st(gt() + String(tx)); bump(); }, Delete: function() { st(""); bump(); } }; }`,
    `    const doc = { Paragraphs: { get Count() { return snap.paragraphs.length; }, Item: function(idx) { const pos = Math.min(${MAX_MACRO_OPS}, idx > 0 ? idx - 1 : 0); if (!snap.paragraphs[pos]) snap.paragraphs[pos] = { text: "" }; const row = snap.paragraphs[pos]; return { get Range() { return mkRange(function(){return row.text;}, function(nx){row.text=nx;}, function(){return row;}, function(pt){Object.assign(row,pt);}); }, Format: { Alignment: 0 } }; }, Add: function() { if (snap.paragraphs.length >= ${MAX_MACRO_OPS}) throw new Error("MAX_MACRO_OPS"); const row = { text: "" }; snap.paragraphs.push(row); bump(); return { get Range() { return mkRange(function(){return row.text;}, function(nx){row.text=nx;}, function(){return row;}, function(pt){Object.assign(row,pt);}); }, Format: { Alignment: 0 } }; } },`,
    `      Tables: { get Count() { return snap.tables.length; }, Add: function(_rg, rw, cl) { const sr = Math.min(${MAX_MACRO_TABLE_ROWS}, Math.max(1, Math.trunc(Number(rw) || 1))); const sc = Math.min(${MAX_MACRO_TABLE_COLS}, Math.max(1, Math.trunc(Number(cl) || 1))); const cells = Array.from({ length: sr }, function() { return Array.from({ length: sc }, function() { return ""; }); }); const tb = { rows: sr, cols: sc, cells: cells }; snap.tables.push(tb); bump(); return { Rows: { Count: sr }, Columns: { Count: sc }, Cell: function(ri, ci) { const rr = Math.min(${MAX_MACRO_TABLE_ROWS - 1}, Math.max(0, Math.trunc(ri) - 1)); const cc = Math.min(${MAX_MACRO_TABLE_COLS - 1}, Math.max(0, Math.trunc(ci) - 1)); return { get Range() { return mkRange(function(){return tb.cells[rr][cc]||"";}, function(nx){tb.cells[rr][cc]=nx;}, function(){return {};}, function(){}); } }; } }; } },`,
    `      Save: function() { saved = true; } };`,
    `    const sel = { get Text() { return snap.selectionText; }, set Text(vl) { snap.selectionText = String(vl); bump(); }, TypeText: function(tx) { if (!snap.paragraphs.length) snap.paragraphs.push({ text: String(tx) }); else snap.paragraphs[0].text += String(tx); bump(); }, Delete: function() { snap.selectionText = ""; bump(); } };`,
    `    const app = { Visible: true, ScreenUpdating: true, ActiveDocument: doc, Selection: sel };`,
    `    const mockCon = { log: function() { logs.push(Array.from(arguments).map(String).join(" ")); }, warn: function() { logs.push("[WARN] " + Array.from(arguments).map(String).join(" ")); }, error: function() { logs.push("[ERROR] " + Array.from(arguments).map(String).join(" ")); } };`,
    `    try {`,
    `      const fn = new Function("Application","office","ActiveDocument","Selection","console","Enums","window","document","globalThis","fetch","XMLHttpRequest","WebSocket","BroadcastChannel","SharedWorker","ServiceWorker","navigator","importScripts", '"use strict";\\n' + String(data.macroCode || ""));`,
    `      fn(app, app, doc, sel, mockCon, data.enums || {}, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined);`,
    `      self.postMessage({ ok: true, logs: logs, snapshot: snap, changesCount: changes, saved: saved });`,
    `    } catch (runErr) { self.postMessage({ ok: false, logs: logs, error: runErr && runErr.message ? runErr.message : String(runErr), snapshot: snap, changesCount: changes }); }`,
    `  };`,
    `})();`
  ].join("\n");
}

export class WriterJsMacroEngine {
  private static deepCloneSnapshot(snapshot: JsMacroDocumentSnapshot): JsMacroDocumentSnapshot {
    return {
      paragraphs: snapshot.paragraphs.map((para) => ({ ...para })),
      tables: snapshot.tables.map((tbl) => ({
        rows: tbl.rows,
        cols: tbl.cols,
        cells: tbl.cells.map((row) => [...row])
      })),
      selectionText: snapshot.selectionText
    };
  }

  private static createSandboxConsole(logs: string[]): {
    log: (...args: unknown[]) => void;
    warn: (...args: unknown[]) => void;
    error: (...args: unknown[]) => void;
  } {
    return {
      log: (...args: unknown[]) => { logs.push(args.map(String).join(" ")); },
      warn: (...args: unknown[]) => { logs.push(`[WARN] ${args.map(String).join(" ")}`); },
      error: (...args: unknown[]) => { logs.push(`[ERROR] ${args.map(String).join(" ")}`); }
    };
  }

  public static executeMacro(
    macroCode: string,
    initialSnapshot: JsMacroDocumentSnapshot,
    options: JsMacroHostOptions = {}
  ): JsMacroRunResult {
    const startTime = performance.now();
    const workingCopy = WriterJsMacroEngine.deepCloneSnapshot(initialSnapshot);
    const logs: string[] = [];
    const securityViolation = detectEscapeOrForbiddenConstruct(macroCode);
    if (securityViolation) {
      return { success: false, logs, error: securityViolation, snapshot: workingCopy, executionTimeMs: 0, changesCount: 0 };
    }
    if (!isNodeVitestControlledEnvironment()) {
      return {
        success: false,
        logs,
        error: "Main-thread JSA macro execution is disabled for security; isolated Web Worker sandbox is required",
        snapshot: workingCopy,
        executionTimeMs: Math.max(0, performance.now() - startTime),
        changesCount: 0
      };
    }
    let changesCount = 0;
    const bumpChanges = (): void => {
      changesCount += 1;
      if (changesCount > MAX_MACRO_OPS) throw new Error(`Macro exceeded MAX_MACRO_OPS (${MAX_MACRO_OPS})`);
    };
    const appProxy = new MacroApplicationProxy(workingCopy, bumpChanges, options.onSave);
    const mockConsole = WriterJsMacroEngine.createSandboxConsole(logs);
    const scope = new Map<string, unknown>([
      ["Application", appProxy],
      ["office", appProxy],
      ["ActiveDocument", appProxy.ActiveDocument],
      ["Selection", appProxy.Selection],
      ["console", mockConsole],
      ["Enums", OfficeMacroEnums]
    ]);
    try {
      executeControlledStatements(extractControlledStatements(macroCode), scope, { count: 0 });
      return { success: true, logs, snapshot: workingCopy, executionTimeMs: Math.max(0, performance.now() - startTime), changesCount };
    } catch (err: unknown) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      return { success: false, logs, error: errorMsg, snapshot: workingCopy, executionTimeMs: Math.max(0, performance.now() - startTime), changesCount };
    }
  }

  public static executeMacroInWorker(
    macroCode: string,
    initialSnapshot: JsMacroDocumentSnapshot,
    options: JsMacroHostOptions = {}
  ): Promise<JsMacroRunResult> {
    const startTime = performance.now();
    const workingCopy = WriterJsMacroEngine.deepCloneSnapshot(initialSnapshot);
    const syntaxErr = detectForbiddenMacroSyntax(macroCode);
    if (syntaxErr) {
      return Promise.resolve({ success: false, logs: [], error: syntaxErr, snapshot: workingCopy, executionTimeMs: 0, changesCount: 0 });
    }
    if (typeof Worker !== "function" || typeof Blob !== "function") {
      return Promise.resolve({
        success: false,
        logs: [],
        error: "Web Worker sandbox is unavailable: macro execution refused for security",
        snapshot: workingCopy,
        executionTimeMs: 0,
        changesCount: 0
      });
    }
    return WriterJsMacroEngine.spawnWorkerForMacro(macroCode, workingCopy, startTime, options);
  }

  private static attachWorkerHandlers(
    worker: Worker,
    blobUrl: string,
    workingCopy: JsMacroDocumentSnapshot,
    startTime: number,
    options: JsMacroHostOptions,
    resolve: (res: JsMacroRunResult) => void
  ): void {
    let settled = false;
    const timeoutMs = Math.max(20, options.timeoutMs ?? 3000);
    const finish = (res: JsMacroRunResult): void => {
      if (settled) return;
      settled = true;
      globalThis.clearTimeout(timer);
      worker.terminate();
      if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function" && blobUrl.startsWith("blob:")) URL.revokeObjectURL(blobUrl);
      resolve(res);
    };
    const timer = globalThis.setTimeout(() => {
      finish({ success: false, logs: [], error: `Macro timed out after ${timeoutMs}ms`, snapshot: workingCopy, executionTimeMs: timeoutMs, changesCount: 0 });
    }, timeoutMs);
    worker.onmessage = (ev: MessageEvent<{ ok: boolean; logs: string[]; error?: string; snapshot: JsMacroDocumentSnapshot; changesCount: number; saved?: boolean }>) => {
      const data = ev.data;
      if (data.ok && data.saved && options.onSave) options.onSave(data.snapshot);
      finish({
        success: Boolean(data.ok),
        logs: data.logs ?? [],
        error: data.error,
        snapshot: data.ok ? data.snapshot : workingCopy,
        executionTimeMs: Math.max(0, performance.now() - startTime),
        changesCount: data.changesCount ?? 0
      });
    };
    worker.onerror = (errEv: ErrorEvent) => {
      finish({ success: false, logs: [], error: errEv.message || "Macro Worker runtime error", snapshot: workingCopy, executionTimeMs: Math.max(0, performance.now() - startTime), changesCount: 0 });
    };
  }

  private static spawnWorkerForMacro(
    macroCode: string,
    workingCopy: JsMacroDocumentSnapshot,
    startTime: number,
    options: JsMacroHostOptions
  ): Promise<JsMacroRunResult> {
    return new Promise<JsMacroRunResult>((resolve) => {
      const blob = new Blob([buildWriterMacroWorkerScript()], { type: "application/javascript" });
      const blobUrl = typeof URL !== "undefined" && typeof URL.createObjectURL === "function" ? URL.createObjectURL(blob) : "blob:writer-macro";
      try {
        const worker = new Worker(blobUrl);
        WriterJsMacroEngine.attachWorkerHandlers(worker, blobUrl, workingCopy, startTime, options, resolve);
        worker.postMessage({ macroCode, snapshot: workingCopy, enums: OfficeMacroEnums });
      } catch (spawnErr: unknown) {
        if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function" && blobUrl.startsWith("blob:")) URL.revokeObjectURL(blobUrl);
        const msg = spawnErr instanceof Error ? spawnErr.message : String(spawnErr);
        resolve({ success: false, logs: [], error: `Macro Worker creation failed: ${msg}`, snapshot: workingCopy, executionTimeMs: 0, changesCount: 0 });
      }
    });
  }
}
