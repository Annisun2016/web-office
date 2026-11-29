import {
  getActiveEditorGranularRole,
  isActiveEditorReadOnly
} from "../docspace/editorWatermarkAndGuards";
import { t } from "../i18n";
import { resolvePublicAssetUrl } from "../utils/publicAssetUrl";

const MACRO_ENUMS_ENDPOINT = resolvePublicAssetUrl("macro_enums.json");
const MAX_ENUM_SEARCH_HITS = 8;
const MAX_EXPANDED_RANGE_CELLS = 10_000;
export const MACRO_WORKER_TIMEOUT_MS = 3000;
export const MAX_MACRO_OPS = 2000;
export const MAX_MACRO_TABLE_ROWS = 128;
export const MAX_MACRO_TABLE_COLS = 32;

type MacroPresetKind = "writer" | "et" | "wpp";
export type MacroCommandScope = "writer" | "et" | "wpp" | "active";

interface MacroEnumBundle {
  totalUniqueEnums: number;
  enums: Record<string, number>;
}

export type MacroRecordedOperation =
  | { kind: "insertParagraph"; text: string }
  | { kind: "insertTable"; rows: number; cols: number }
  | { kind: "executeCommand"; cmdId: string; payload?: string; scope: MacroCommandScope }
  | { kind: "setCell"; coord: string; value: string }
  | { kind: "addSlide"; headline: string };

interface MacroSandboxInitialContext {
  initialParagraphCount: number;
  initialSlideCount: number;
  defaultSlideTitle: string;
  enums: Record<string, number>;
}

interface MacroSandboxRunOutcome {
  ok: boolean;
  ops: MacroRecordedOperation[];
  logs: string[];
  returnValue?: string;
  errorMessage?: string;
}

const FALLBACK_CORE_ENUMS: Record<string, number> = {
  wdAlignParagraphLeft: 0,
  wdAlignParagraphCenter: 1,
  wdAlignParagraphRight: 2,
  wdAlignParagraphJustify: 3,
  wdSeekMainDocument: 0,
  wdSeekCurrentPageHeader: 9,
  wdSeekCurrentPageFooter: 10,
  xlCalculationAutomatic: -4105,
  xlCalculationManual: -4135,
  xlSum: -4157,
  ppLayoutTitle: 1,
  ppLayoutText: 2,
  ppEffectFade: 1793
};

let loadedOfficialEnums: Record<string, number> = { ...FALLBACK_CORE_ENUMS };
let loadedEnumTotalCount = Object.keys(FALLBACK_CORE_ENUMS).length;
let hasRequestedEnumJson = false;
let isMacroRecording = false;
let activePresetKind: MacroPresetKind = "writer";
let lastPresetRenderedText = "";
let lastRecordingStatusInfo: { statusKey: "recordingStarted" | "recordingStopped"; text: string } | null = null;
const recordedMacroLines: string[] = [];

export interface MacroExecutionHost {
  onInsertWriterParagraph: (text: string) => void;
  onInsertWriterTable: (rows: number, cols: number) => void;
  onExecuteWriterCmd: (cmdId: string, payload?: string) => void;
  onExecuteScopedCommand?: (scope: MacroCommandScope, cmdId: string, payload?: string) => void;
  onSetSpreadsheetCell: (coord: string, value: string) => void;
  onAddPresentationSlide: (headline: string) => number;
  getPresentationSlideCount: () => number;
  getWriterParagraphCount?: () => number;
  canMutateDocument?: () => boolean;
  onBeforeMacroMutate?: () => void;
  onAfterMacroMutate?: () => void;
}

export function clampMacroTableDimensions(rawRows: unknown, rawCols: unknown, defRows = 3, defCols = 4): { rows: number; cols: number } {
  const parsedRows = Math.trunc(Number(rawRows) || defRows);
  const parsedCols = Math.trunc(Number(rawCols) || defCols);
  return {
    rows: Math.min(MAX_MACRO_TABLE_ROWS, Math.max(1, parsedRows)),
    cols: Math.min(MAX_MACRO_TABLE_COLS, Math.max(1, parsedCols))
  };
}

export function stripJsCommentsAndLiteralsForMacroScan(sourceText: string): string {
  const outChars: string[] = [];
  const tplBraceStack: number[] = [];
  let mode: "code" | "lineComment" | "blockComment" | "singleQuote" | "doubleQuote" | "templateText" = "code";
  for (let i = 0; i < sourceText.length; i += 1) {
    const curCh = sourceText[i]!;
    const nextCh = sourceText[i + 1] ?? "";
    if (mode === "lineComment") {
      if (curCh === "\n") { mode = "code"; outChars.push("\n"); } else outChars.push(" ");
      continue;
    }
    if (mode === "blockComment") {
      if (curCh === "*" && nextCh === "/") { mode = "code"; outChars.push("  "); i += 1; } else outChars.push(" ");
      continue;
    }
    if (mode === "singleQuote" || mode === "doubleQuote") {
      const quoteCh = mode === "singleQuote" ? "'" : '"';
      if (curCh === "\\") { outChars.push("  "); i += 1; } else if (curCh === quoteCh) { mode = "code"; outChars.push(" "); } else outChars.push(" ");
      continue;
    }
    if (mode === "templateText") {
      if (curCh === "\\") { outChars.push("  "); i += 1; } else if (curCh === "`") { mode = "code"; outChars.push(" "); } else if (curCh === "$" && nextCh === "{") { tplBraceStack.push(1); mode = "code"; outChars.push("  "); i += 1; } else outChars.push(" ");
      continue;
    }
    if (curCh === "/" && nextCh === "/") { mode = "lineComment"; outChars.push("  "); i += 1; continue; }
    if (curCh === "/" && nextCh === "*") { mode = "blockComment"; outChars.push("  "); i += 1; continue; }
    if (curCh === "'" || curCh === '"') { mode = curCh === "'" ? "singleQuote" : "doubleQuote"; outChars.push(" "); continue; }
    if (curCh === "`") { mode = "templateText"; outChars.push(" "); continue; }
    if (tplBraceStack.length > 0 && curCh === "{") tplBraceStack[tplBraceStack.length - 1]! += 1;
    if (tplBraceStack.length > 0 && curCh === "}") {
      tplBraceStack[tplBraceStack.length - 1]! -= 1;
      if (tplBraceStack[tplBraceStack.length - 1] === 0) { tplBraceStack.pop(); mode = "templateText"; outChars.push(" "); continue; }
    }
    outChars.push(curCh);
  }
  return outChars.join("");
}

export function detectForbiddenMacroSyntax(sourceText: string): string | null {
  const stripped = stripJsCommentsAndLiteralsForMacroScan(sourceText);
  if (/\bimport\s*\(/.test(stripped) || /\bimportScripts\s*\(/.test(stripped)) {
    return "Dynamic import() and importScripts() are forbidden in JSA macro sandbox";
  }
  return null;
}

export function canExecuteOrRecordMacroInActiveSession(host?: MacroExecutionHost): boolean {
  if (host?.canMutateDocument && !host.canMutateDocument()) {
    return false;
  }
  if (isActiveEditorReadOnly()) {
    return false;
  }
  return getActiveEditorGranularRole() === "full_edit";
}

function buildMacroPresetTemplate(presetKind: MacroPresetKind): string {
  if (presetKind === "et") {
    return [
      t("macro.preset.etComment"),
      `function main() {`,
      `  Console.log("xlCalculationAutomatic =", xlCalculationAutomatic, "xlSum =", xlSum);`,
      `  Application.ActiveSheet.Range("E1").Value = ${JSON.stringify(t("macro.preset.etHeaderValue"))};`,
      `  Application.ActiveSheet.Cells(2, 5).Value = "=SUM(B2:C2)";`,
      `  Application.ActiveSheet.Cells(3, 5).Value = "=SUM(B3:C3)";`,
      `  return ${JSON.stringify(t("macro.preset.etReturnMsg"))};`,
      `}`,
      `main();`
    ].join("\n");
  }
  if (presetKind === "wpp") {
    return [
      t("macro.preset.wppComment"),
      `function main() {`,
      `  Console.log("ppLayoutTitle =", ppLayoutTitle, "ppEffectFade =", ppEffectFade);`,
      `  const slideObj = Application.ActivePresentation.Slides.Add(Application.ActivePresentation.Slides.Count + 1, ppLayoutTitle);`,
      `  slideObj.Title = ${JSON.stringify(t("macro.preset.wppSlideTitle"))};`,
      `  return ${JSON.stringify(t("macro.preset.wppReturnPrefix"))} + Application.ActivePresentation.Slides.Count;`,
      `}`,
      `main();`
    ].join("\n");
  }
  return [
    t("macro.preset.writerComment"),
    `function main() {`,
    `  Console.log("wdAlignParagraphCenter =", wdAlignParagraphCenter, "wdSeekCurrentPageHeader =", wdSeekCurrentPageHeader);`,
    `  Application.ActiveDocument.Paragraphs.Add(${JSON.stringify(t("macro.preset.writerSampleParagraph"))});`,
    `  Application.ActiveDocument.Tables.Add(null, 2, 3);`,
    `  return ${JSON.stringify(t("macro.preset.writerReturnPrefix"))} + Application.ActiveDocument.Paragraphs.Count + ")";`,
    `}`,
    `main();`
  ].join("\n");
}

function resolveInitialEditorScript(currentScript: string): string {
  if (!currentScript || currentScript === lastPresetRenderedText) {
    const freshPreset = buildMacroPresetTemplate(activePresetKind);
    lastPresetRenderedText = freshPreset;
    return freshPreset;
  }
  return currentScript;
}

export function preloadMacroDrawerScript(scriptText: string): void {
  const clean = scriptText.trim();
  if (!clean) return;
  lastPresetRenderedText = clean;
  if (typeof document === "undefined") return;
  const editor = document.querySelector<HTMLTextAreaElement>("#macro-code-editor");
  if (editor) editor.value = clean;
}

export function isMacroRecorderActive(): boolean {
  return isMacroRecording;
}

export function toggleMacroRecording(shouldForceState?: boolean): boolean {
  const desiredState = shouldForceState !== undefined ? shouldForceState : !isMacroRecording;
  if (desiredState && !canExecuteOrRecordMacroInActiveSession()) {
    isMacroRecording = false;
    return false;
  }
  isMacroRecording = desiredState;
  if (isMacroRecording) {
    recordedMacroLines.length = 0;
  }
  return isMacroRecording;
}

function appendBoundedMacroRecorderLine(codeLine: string): string {
  if (recordedMacroLines.length < MAX_MACRO_OPS) {
    recordedMacroLines.push(codeLine);
  }
  const commentLine = t("macro.recorder.autoGeneratedComment", {
    time: new Date().toLocaleTimeString()
  });
  return [
    commentLine,
    `function RecordedMacro() {`,
    ...recordedMacroLines,
    `}`,
    `RecordedMacro();`
  ].join("\n");
}

export function appendRecordedCellEditToJsa(coord: string, cellVal: string): string | null {
  if (!isMacroRecording || !canExecuteOrRecordMacroInActiveSession()) return null;
  return appendBoundedMacroRecorderLine(
    `  Application.ActiveSheet.Range(${JSON.stringify(coord)}).Value = ${JSON.stringify(cellVal)};`
  );
}

export function appendRecordedCommandToJsa(
  componentKind: string,
  cmdId: string,
  payloadValue?: string
): string | null {
  if (!isMacroRecording || !canExecuteOrRecordMacroInActiveSession()) return null;
  const norm = cmdId.toLowerCase();
  if (componentKind === "writer" && norm === "fontsize" && payloadValue) {
    return appendBoundedMacroRecorderLine(`  Application.Selection.Font.Size = ${Number.parseFloat(payloadValue) || 12};`);
  }
  if (componentKind === "writer" && norm === "bold") {
    return appendBoundedMacroRecorderLine(`  Application.Selection.Font.Bold = true;`);
  }
  if (componentKind === "writer" && norm.includes("formataligncenter")) {
    return appendBoundedMacroRecorderLine(`  Application.Selection.ParagraphFormat.Alignment = wdAlignParagraphCenter;`);
  }
  const safeVal = payloadValue ? JSON.stringify(payloadValue) : "undefined";
  const receiverExpr =
    componentKind === "writer"
      ? "Application.ActiveDocument"
      : componentKind === "et"
        ? "Application.ActiveSheet"
        : componentKind === "wpp"
          ? "Application.ActivePresentation"
          : "Application";
  return appendBoundedMacroRecorderLine(`  ${receiverExpr}.ExecuteCommand(${JSON.stringify(cmdId)}, ${safeVal});`);
}

function ensureOfficialEnumsLoaded(onLoaded?: () => void): void {
  if (hasRequestedEnumJson || typeof fetch !== "function") return;
  hasRequestedEnumJson = true;
  fetch(MACRO_ENUMS_ENDPOINT)
    .then((resp) => (resp.ok ? (resp.json() as Promise<MacroEnumBundle>) : null))
    .then((data) => {
      if (data?.enums) {
        loadedOfficialEnums = { ...FALLBACK_CORE_ENUMS, ...data.enums };
        loadedEnumTotalCount = data.totalUniqueEnums;
        onLoaded?.();
      }
    })
    .catch((errObj: unknown) => {
      console.warn(t("macro.enums.loadFallbackWarn", { error: String(errObj) }));
    });
}

function colIndexOneBasedToLetters(colOneBased: number): string {
  let num = Math.max(1, Math.trunc(colOneBased));
  let letters = "";
  while (num > 0) {
    const rem = (num - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    num = Math.floor((num - 1) / 26);
  }
  return letters;
}

function colLettersToOneBasedIndex(colLetters: string): number {
  let result = 0;
  const upper = colLetters.toUpperCase();
  for (let i = 0; i < upper.length; i += 1) {
    result = result * 26 + (upper.charCodeAt(i) - 64);
  }
  return Math.max(1, result);
}

function parseSingleA1Coord(rawToken: string): { col: number; row: number; normalized: string } | null {
  const cleaned = rawToken.replace(/\$/g, "").trim().toUpperCase();
  const matchObj = cleaned.match(/^([A-Z]{1,3})(\d{1,6})$/);
  if (!matchObj) return null;
  const col = colLettersToOneBasedIndex(matchObj[1]!);
  const row = Math.max(1, Number.parseInt(matchObj[2]!, 10) || 1);
  return { col, row, normalized: `${colIndexOneBasedToLetters(col)}${row}` };
}

export function expandSpreadsheetRangeCoords(rawAddress: string): string[] {
  const trimmed = rawAddress.trim();
  if (!trimmed) return [];
  const parts = trimmed.split(":");
  if (parts.length === 1) {
    const single = parseSingleA1Coord(parts[0]!);
    return [single ? single.normalized : parts[0]!.replace(/\$/g, "").trim().toUpperCase()];
  }
  const startCell = parseSingleA1Coord(parts[0]!);
  const endCell = parseSingleA1Coord(parts[1]!);
  if (!startCell || !endCell) {
    const fallbackFirst = parts[0]!.replace(/\$/g, "").trim().toUpperCase();
    return fallbackFirst ? [fallbackFirst] : [];
  }
  const minCol = Math.min(startCell.col, endCell.col);
  const maxCol = Math.max(startCell.col, endCell.col);
  const minRow = Math.min(startCell.row, endCell.row);
  const maxRow = Math.max(startCell.row, endCell.row);
  const coords: string[] = [];
  for (let rowIdx = minRow; rowIdx <= maxRow; rowIdx += 1) {
    for (let colIdx = minCol; colIdx <= maxCol; colIdx += 1) {
      coords.push(`${colIndexOneBasedToLetters(colIdx)}${rowIdx}`);
      if (coords.length >= MAX_EXPANDED_RANGE_CELLS) return coords;
    }
  }
  return coords;
}

function collectSandboxInitialContext(host: MacroExecutionHost): MacroSandboxInitialContext {
  const writerPage = typeof document !== "undefined" ? document.getElementById?.("wo-writer-active-page") : null;
  const domParaCount = writerPage?.querySelectorAll ? writerPage.querySelectorAll("p,h1,h2,h3,h4,li").length : 1;
  const initialParagraphCount = host.getWriterParagraphCount ? host.getWriterParagraphCount() : domParaCount;
  return {
    initialParagraphCount: Math.max(0, initialParagraphCount),
    initialSlideCount: Math.max(0, host.getPresentationSlideCount()),
    defaultSlideTitle: t("macro.runtime.newSlideDefaultTitle"),
    enums: { ...loadedOfficialEnums }
  };
}

function dispatchSingleMacroOperation(opItem: MacroRecordedOperation, host: MacroExecutionHost): void {
  if (opItem.kind === "insertParagraph") {
    host.onInsertWriterParagraph(opItem.text);
    return;
  }
  if (opItem.kind === "insertTable") {
    const clamped = clampMacroTableDimensions(opItem.rows, opItem.cols);
    host.onInsertWriterTable(clamped.rows, clamped.cols);
    return;
  }
  if (opItem.kind === "executeCommand") {
    const targetScope: MacroCommandScope = opItem.scope ?? "active";
    if (host.onExecuteScopedCommand) {
      host.onExecuteScopedCommand(targetScope, opItem.cmdId, opItem.payload);
    } else if (targetScope === "writer" || targetScope === "active") {
      host.onExecuteWriterCmd(opItem.cmdId, opItem.payload);
    }
    return;
  }
  if (opItem.kind === "setCell") {
    host.onSetSpreadsheetCell(opItem.coord, opItem.value);
    return;
  }
  if (opItem.kind === "addSlide") {
    host.onAddPresentationSlide(opItem.headline);
  }
}

export function replayMacroOperationsToHost(ops: readonly MacroRecordedOperation[], host: MacroExecutionHost): void {
  if (ops.length === 0) return;
  const boundedOps = ops.slice(0, MAX_MACRO_OPS);
  host.onBeforeMacroMutate?.();
  for (const opItem of boundedOps) {
    dispatchSingleMacroOperation(opItem, host);
  }
  host.onAfterMacroMutate?.();
}

function finalizeSandboxOutcome(outcome: MacroSandboxRunOutcome, host: MacroExecutionHost): string {
  if (!outcome.ok) {
    return t("macro.output.runtimeError", { message: outcome.errorMessage ?? "Macro execution failed" });
  }
  if (outcome.ops.length > MAX_MACRO_OPS) {
    return t("macro.output.runtimeError", { message: `Macro exceeded MAX_MACRO_OPS (${MAX_MACRO_OPS})` });
  }
  if (outcome.ops.length > 0 && !canExecuteOrRecordMacroInActiveSession(host)) {
    return t("macro.output.runtimeError", { message: t("docspace.editor.readOnlyBadge") });
  }
  replayMacroOperationsToHost(outcome.ops, host);
  const finalLogs = [...outcome.logs];
  if (outcome.returnValue !== undefined) {
    finalLogs.push(t("macro.output.returnValue", { value: outcome.returnValue }));
  }
  return finalLogs.join("\n") || t("macro.output.completedNoOutput");
}

export function executeMacroScriptInSandbox(scriptText: string, host: MacroExecutionHost): string {
  if (!canExecuteOrRecordMacroInActiveSession(host)) {
    return t("macro.output.runtimeError", { message: t("docspace.editor.readOnlyBadge") });
  }
  const syntaxErr = detectForbiddenMacroSyntax(scriptText);
  if (syntaxErr) {
    return t("macro.output.runtimeError", { message: syntaxErr });
  }
  return t("macro.output.runtimeError", {
    message: "Synchronous main-thread macro execution is disabled for security; isolated Web Worker is required"
  });
}

function buildWorkerGlobalLockdownPrelude(): string {
  return [
    `  const blockedNames = ["fetch","XMLHttpRequest","WebSocket","EventSource","BroadcastChannel","SharedWorker","ServiceWorker","ServiceWorkerContainer","importScripts","indexedDB","caches","CacheStorage","WebTransport","RTCPeerConnection"];`,
    `  for (let i = 0; i < blockedNames.length; i++) {`,
    `    try { Object.defineProperty(self, blockedNames[i], { value: undefined, configurable: false, writable: false }); } catch (errObj) { void errObj; try { self[blockedNames[i]] = undefined; } catch (assignErr) { void assignErr; } }`,
    `  }`,
    `  if (self.navigator && typeof self.navigator === "object") {`,
    `    const navKeys = ["sendBeacon","serviceWorker","locks","storage","credentials","usb","hid","serial","bluetooth"];`,
    `    for (let j = 0; j < navKeys.length; j++) {`,
    `      try { Object.defineProperty(self.navigator, navKeys[j], { value: undefined, configurable: false, writable: false }); } catch (navErr) { void navErr; }`,
    `    }`,
    `  }`,
    `  try { Object.defineProperty(self, "navigator", { value: Object.freeze({ sendBeacon: undefined, serviceWorker: undefined }), configurable: false, writable: false }); } catch (navSelfErr) { void navSelfErr; }`
  ].join("\n");
}

function buildIsolatedMacroWorkerSource(): string {
  return [
    `(function() {`,
    buildWorkerGlobalLockdownPrelude(),
    `  const MAX_OPS = ${MAX_MACRO_OPS}; const MAX_ROWS = ${MAX_MACRO_TABLE_ROWS}; const MAX_COLS = ${MAX_MACRO_TABLE_COLS};`,
    `  function clampDim(val, fallback, upper) { const num = Math.trunc(Number(val) || fallback); return Math.min(upper, Math.max(1, num)); }`,
    `  function colToLetters(colNum) { let num = Math.max(1, Math.trunc(colNum)); let outStr = ""; while (num > 0) { const rem = (num - 1) % 26; outStr = String.fromCharCode(65 + rem) + outStr; num = Math.floor((num - 1) / 26); } return outStr; }`,
    `  function lettersToCol(txt) { let res = 0; const up = txt.toUpperCase(); for (let i = 0; i < up.length; i++) { res = res * 26 + (up.charCodeAt(i) - 64); } return Math.max(1, res); }`,
    `  function parseCoord(tok) { const cl = String(tok).replace(/\\$/g, "").trim().toUpperCase(); const mt = cl.match(/^([A-Z]{1,3})(\\d{1,6})$/); if (!mt) return null; const col = lettersToCol(mt[1]); const row = Math.max(1, parseInt(mt[2], 10) || 1); return { col: col, row: row, norm: colToLetters(col) + row }; }`,
    `  function expandRange(addr) { const tr = String(addr || "").trim(); if (!tr) return []; const pts = tr.split(":"); if (pts.length === 1) { const one = parseCoord(pts[0]); return [one ? one.norm : pts[0].replace(/\\$/g, "").trim().toUpperCase()]; } const st = parseCoord(pts[0]); const ed = parseCoord(pts[1]); if (!st || !ed) return [pts[0].replace(/\\$/g, "").trim().toUpperCase()]; const out = []; for (let rIdx = Math.min(st.row, ed.row); rIdx <= Math.max(st.row, ed.row); rIdx++) { for (let cIdx = Math.min(st.col, ed.col); cIdx <= Math.max(st.col, ed.col); cIdx++) { out.push(colToLetters(cIdx) + rIdx); if (out.length >= 10000) return out; } } return out; }`,
    `  self.onmessage = function(ev) {`,
    `    const data = ev.data || {}; const ops = []; const logs = [];`,
    `    function pushOp(entry) { if (ops.length >= MAX_OPS) { throw new Error("Macro exceeded maximum allowed operations (" + MAX_OPS + ")"); } ops.push(entry); }`,
    `    let paraCount = data.initialParagraphCount || 0; let slideCount = data.initialSlideCount || 0;`,
    `    const app = {`,
    `      Version: "1.0",`,
    `      ExecuteCommand: function(cmd, val) { pushOp({ kind: "executeCommand", scope: "active", cmdId: String(cmd), payload: val !== undefined ? String(val) : undefined }); },`,
    `      Selection: { TypeText: function(tx) { const str = String(tx ?? ""); pushOp({ kind: "insertParagraph", text: str }); paraCount++; logs.push("[Selection.TypeText] " + str); }, Font: { set Size(pt) { pushOp({ kind: "executeCommand", scope: "writer", cmdId: "FontSize", payload: String(pt) }); }, set Bold(flag) { if (flag) pushOp({ kind: "executeCommand", scope: "writer", cmdId: "Bold" }); } }, ParagraphFormat: { set Alignment(al) { pushOp({ kind: "executeCommand", scope: "writer", cmdId: al === 1 ? "FormatAlignCenter" : al === 2 ? "FormatAlignRight" : "FormatAlignLeft" }); } } },`,
    `      ActiveWindow: { ActivePane: { View: { set SeekView(sk) { pushOp({ kind: "executeCommand", scope: "writer", cmdId: sk === 9 ? "InsertHeader" : sk === 10 ? "InsertFooter" : "CloseHeaderAndFooter" }); } } } },`,
    `      ActiveDocument: { InsertParagraph: function(tx) { const str = String(tx ?? ""); pushOp({ kind: "insertParagraph", text: str }); paraCount++; logs.push(str); }, ExecuteCommand: function(cmd, val) { pushOp({ kind: "executeCommand", scope: "writer", cmdId: String(cmd), payload: val !== undefined ? String(val) : undefined }); }, Paragraphs: { get Count() { return paraCount; }, Add: function(tx) { const str = String(tx ?? ""); pushOp({ kind: "insertParagraph", text: str }); paraCount++; logs.push("[Paragraphs.Add] " + str); } }, Tables: { Add: function(_rg, rows, cols) { const safeRows = clampDim(rows, 3, MAX_ROWS); const safeCols = clampDim(cols, 4, MAX_COLS); pushOp({ kind: "insertTable", rows: safeRows, cols: safeCols }); logs.push("[Tables.Add] " + safeRows + "x" + safeCols); } } },`,
    `      ActiveSheet: { SetCell: function(cd, vl) { const sv = String(vl ?? ""); expandRange(cd).forEach(function(item) { pushOp({ kind: "setCell", coord: item, value: sv }); }); logs.push("[ActiveSheet] " + cd + " = " + sv); }, ExecuteCommand: function(cmd, val) { pushOp({ kind: "executeCommand", scope: "et", cmdId: String(cmd), payload: val !== undefined ? String(val) : undefined }); }, Range: function(ad) { return { set Value(vl) { const sv = String(vl); expandRange(ad).forEach(function(item) { pushOp({ kind: "setCell", coord: item, value: sv }); }); logs.push('[Range("' + ad + '").Value] = ' + sv); } }; }, Cells: function(ri, ci) { const cd = colToLetters(ci) + Math.max(1, Math.trunc(ri)); return { set Value(vl) { const sv = String(vl); pushOp({ kind: "setCell", coord: cd, value: sv }); logs.push("[Cells(" + ri + "," + ci + ") -> " + cd + "] = " + sv); } }; } },`,
    `      ActivePresentation: { ExecuteCommand: function(cmd, val) { pushOp({ kind: "executeCommand", scope: "wpp", cmdId: String(cmd), payload: val !== undefined ? String(val) : undefined }); }, Slides: { get Count() { return slideCount; }, Add: function() { const op = { kind: "addSlide", headline: data.defaultSlideTitle || "Slide" }; pushOp(op); slideCount++; logs.push("[Slides.Add]"); return { get Title() { return op.headline; }, set Title(nt) { op.headline = String(nt ?? ""); } }; } } }`,
    `    };`,
    `    const mockConsole = { log: function() { const arr = []; for (let i = 0; i < arguments.length; i++) arr.push(String(arguments[i])); logs.push(arr.join(" ")); } };`,
    `    try {`,
    `      const fn = new Function("window","document","localStorage","sessionStorage","fetch","XMLHttpRequest","WebSocket","BroadcastChannel","SharedWorker","ServiceWorker","navigator","importScripts","globalThis","self","Application","Console","Enum","with (Enum) {\\n" + String(data.scriptText || "") + "\\n}");`,
    `      const ret = fn(undefined,undefined,undefined,undefined,undefined,undefined,undefined,undefined,undefined,undefined,undefined,undefined,undefined,undefined,app,mockConsole,data.enums || {});`,
    `      self.postMessage({ ok: true, ops: ops, logs: logs, returnValue: ret !== undefined ? String(ret) : undefined });`,
    `    } catch (runErr) {`,
    `      self.postMessage({ ok: false, ops: [], logs: logs, errorMessage: runErr && runErr.message ? runErr.message : String(runErr) });`,
    `    }`,
    `  };`,
    `})();`
  ].join("\n");
}

function canSpawnBrowserMacroWorker(): boolean {
  return typeof Worker === "function" && typeof Blob === "function";
}

function runWorkerWithHardTimeout(
  scriptText: string,
  initCtx: MacroSandboxInitialContext,
  timeoutMs: number
): Promise<MacroSandboxRunOutcome> {
  return new Promise<MacroSandboxRunOutcome>((resolve) => {
    const blobObj = new Blob([buildIsolatedMacroWorkerSource()], { type: "application/javascript" });
    const blobUrl = typeof URL !== "undefined" && typeof URL.createObjectURL === "function"
      ? URL.createObjectURL(blobObj)
      : "blob:wo-macro-sandbox";
    let workerInstance: Worker;
    try {
      workerInstance = new Worker(blobUrl);
    } catch (spawnErr: unknown) {
      if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function" && blobUrl.startsWith("blob:")) {
        URL.revokeObjectURL(blobUrl);
      }
      const errDetail = spawnErr instanceof Error ? spawnErr.message : String(spawnErr);
      resolve({ ok: false, ops: [], logs: [], errorMessage: `Macro Worker sandbox initialization failed: ${errDetail}` });
      return;
    }
    let settled = false;
    const finalize = (outcome: MacroSandboxRunOutcome): void => {
      if (settled) return;
      settled = true;
      globalThis.clearTimeout(timerId);
      workerInstance.terminate();
      if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function" && blobUrl.startsWith("blob:")) {
        URL.revokeObjectURL(blobUrl);
      }
      resolve(outcome);
    };
    const timerId = globalThis.setTimeout(() => {
      finalize({ ok: false, ops: [], logs: [], errorMessage: `Macro execution timed out after ${timeoutMs}ms` });
    }, Math.max(20, timeoutMs));
    workerInstance.onmessage = (msgEv: MessageEvent<MacroSandboxRunOutcome>) => finalize(msgEv.data);
    workerInstance.onerror = (errEv: ErrorEvent) => {
      finalize({ ok: false, ops: [], logs: [], errorMessage: errEv.message || "Macro Worker error" });
    };
    workerInstance.postMessage({ ...initCtx, scriptText });
  });
}

function isVbaMacroSource(scriptText: string): boolean {
  return /^\s*(?:Public\s+|Private\s+)?(?:Sub|Function|Declare\s+(?:PtrSafe\s+)?(?:Sub|Function))\s+\w+/im.test(scriptText);
}

async function executeVbaSourceViaFullSandbox(scriptText: string, host: MacroExecutionHost): Promise<string> {
  const [{ evaluateMacroSecurityPolicy }, { executeFullVbaInSandbox }] = await Promise.all([
    import("./OfficeMacroRuntimeAndVbaCodec"),
    import("./VbaFullInterpreterEngine")
  ]);
  const decision = evaluateMacroSecurityPolicy("prompt_untrusted", true, true);
  if (!decision.allowed) {
    return t("macro.output.runtimeError", { message: decision.reason });
  }
  const result = executeFullVbaInSandbox(scriptText);
  if (!result.success) {
    return t("macro.output.runtimeError", { message: result.error ?? "VBA execution failed" });
  }
  host.onBeforeMacroMutate?.();
  try {
    for (const [coord, cellVal] of Object.entries(result.cells)) {
      host.onSetSpreadsheetCell(coord, cellVal);
    }
  } finally {
    host.onAfterMacroMutate?.();
  }
  return result.logs.join("\n") || t("macro.output.completedNoOutput");
}

export async function executeMacroScriptInWorkerSandbox(
  scriptText: string,
  host: MacroExecutionHost,
  timeoutMs = MACRO_WORKER_TIMEOUT_MS
): Promise<string> {
  if (!canExecuteOrRecordMacroInActiveSession(host)) {
    return t("macro.output.runtimeError", { message: t("docspace.editor.readOnlyBadge") });
  }
  if (isVbaMacroSource(scriptText)) {
    return executeVbaSourceViaFullSandbox(scriptText, host);
  }
  const syntaxViolation = detectForbiddenMacroSyntax(scriptText);
  if (syntaxViolation) {
    return t("macro.output.runtimeError", { message: syntaxViolation });
  }
  if (!canSpawnBrowserMacroWorker()) {
    return t("macro.output.runtimeError", {
      message: "Web Worker sandbox is unavailable: macro execution refused for security"
    });
  }
  const initCtx = collectSandboxInitialContext(host);
  const outcome = await runWorkerWithHardTimeout(scriptText, initCtx, timeoutMs);
  return finalizeSandboxOutcome(outcome, host);
}

function createEnumLookupStrip(onPickEnum: (enumName: string) => void): HTMLElement {
  const wrap = document.createElement("div");
  wrap.style.cssText = "padding:6px 10px;border-bottom:1px solid #2e3440;display:flex;flex-direction:column;gap:4px;";
  const searchInput = document.createElement("input");
  searchInput.className = "writer-find-input";
  searchInput.style.cssText = "width:100%;background:#1e222a;color:#e5e9f0;border-color:#3b4252;font-size:11px;";
  searchInput.placeholder = t("macro.enums.searchPlaceholder", {
    count: loadedEnumTotalCount.toLocaleString()
  });

  const resultRow = document.createElement("div");
  resultRow.style.cssText = "display:flex;flex-wrap:wrap;gap:4px;";

  searchInput.addEventListener("input", () => {
    resultRow.innerHTML = "";
    const kw = searchInput.value.trim().toLowerCase();
    if (kw.length < 2) return;
    const matches = Object.entries(loadedOfficialEnums)
      .filter(([key]) => key.toLowerCase().includes(kw))
      .slice(0, MAX_ENUM_SEARCH_HITS);
    for (const [enumKey, enumVal] of matches) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "writer-find-chip";
      chip.style.cssText = "background:#2e3440;color:#88c0d0;border-color:#434c5e;font-size:10px;";
      chip.textContent = `${enumKey} = ${enumVal}`;
      chip.addEventListener("click", () => onPickEnum(enumKey));
      resultRow.appendChild(chip);
    }
  });
  wrap.append(searchInput, resultRow);
  return wrap;
}

function buildPresetSelectElement(editor: HTMLTextAreaElement): HTMLSelectElement {
  const presetSelect = document.createElement("select");
  presetSelect.className = "ribbon-font-select";
  presetSelect.style.cssText = "background:#2e3440;color:#e5e9f0;max-width:138px;";
  const options: Array<[MacroPresetKind, string]> = [
    ["writer", t("macro.preset.optionWriter")],
    ["et", t("macro.preset.optionEt")],
    ["wpp", t("macro.preset.optionWpp")]
  ];
  for (const [kindVal, label] of options) {
    const optEl = document.createElement("option");
    optEl.value = kindVal;
    optEl.textContent = label;
    optEl.selected = kindVal === activePresetKind;
    presetSelect.appendChild(optEl);
  }
  presetSelect.addEventListener("change", () => {
    const selectedKind = (presetSelect.value as MacroPresetKind) || "writer";
    activePresetKind = selectedKind;
    const nextPreset = buildMacroPresetTemplate(selectedKind);
    lastPresetRenderedText = nextPreset;
    editor.value = nextPreset;
  });
  return presetSelect;
}

function createMacroDrawerTopBar(
  editor: HTMLTextAreaElement,
  host: MacroExecutionHost,
  onUpdateState: (nextScript: string, nextOutput: string) => void
): HTMLElement {
  const topBar = document.createElement("div");
  topBar.style.cssText = "display:flex;justify-content:space-between;align-items:center;padding:8px 10px;border-bottom:1px solid #2e3440;gap:4px;flex-wrap:wrap;";
  const presetSelect = buildPresetSelectElement(editor);
  const recBtn = document.createElement("button");
  recBtn.type = "button";
  recBtn.className = "shell-action-pill";
  recBtn.style.cssText = `background:${isMacroRecording ? "#d93026" : "#3b4252"};color:#fff;border:none;font-size:11px;`;
  recBtn.textContent = isMacroRecording ? t("macro.toolbar.stopRecord") : t("macro.toolbar.startRecord");
  recBtn.addEventListener("click", () => {
    if (!isMacroRecording && !canExecuteOrRecordMacroInActiveSession(host)) {
      onUpdateState(editor.value, t("macro.output.runtimeError", { message: t("docspace.editor.readOnlyBadge") }));
      return;
    }
    toggleMacroRecording();
    const statusKey = isMacroRecording ? "recordingStarted" : "recordingStopped";
    const statusMsg = t(`macro.output.${statusKey}`);
    lastRecordingStatusInfo = { statusKey, text: statusMsg };
    onUpdateState(editor.value, statusMsg);
  });

  const runBtn = document.createElement("button");
  runBtn.type = "button";
  runBtn.className = "shell-action-pill";
  runBtn.style.cssText = "background:#189e59;color:#fff;border:none;font-size:11px;";
  runBtn.textContent = t("macro.toolbar.run");
  runBtn.addEventListener("click", () => {
    lastRecordingStatusInfo = null;
    void executeMacroScriptInWorkerSandbox(editor.value, host).then((outputText) => {
      onUpdateState(editor.value, outputText);
    });
  });

  topBar.append(presetSelect, recBtn, runBtn);
  return topBar;
}

function resolveDisplayOutputText(lastOutput: string): string {
  if (!lastOutput) {
    return t("macro.output.ready", { count: loadedEnumTotalCount.toLocaleString() });
  }
  if (lastRecordingStatusInfo && lastOutput === lastRecordingStatusInfo.text) {
    const localized = t(`macro.output.${lastRecordingStatusInfo.statusKey}`);
    lastRecordingStatusInfo = { statusKey: lastRecordingStatusInfo.statusKey, text: localized };
    return localized;
  }
  return lastOutput;
}

export function renderMacroDrawer(
  currentScript: string,
  lastOutput: string,
  host: MacroExecutionHost,
  onUpdateState: (nextScript: string, nextOutput: string) => void
): HTMLElement {
  const drawer = document.createElement("aside");
  drawer.className = "macro-drawer";

  ensureOfficialEnumsLoaded(() => {
    const inputEl = drawer.querySelector<HTMLInputElement>("input");
    if (inputEl) {
      inputEl.placeholder = t("macro.enums.searchPlaceholder", {
        count: loadedEnumTotalCount.toLocaleString()
      });
    }
  });

  const editor = document.createElement("textarea");
  editor.className = "macro-editor-textarea";
  editor.value = resolveInitialEditorScript(currentScript);

  const topBar = createMacroDrawerTopBar(editor, host, onUpdateState);
  const enumStrip = createEnumLookupStrip((enumName) => {
    editor.value = `${editor.value}\nConsole.log("${enumName} =", ${enumName});`;
  });

  const outputBox = document.createElement("pre");
  outputBox.style.cssText = "height:145px;padding:10px 12px;background:#0f1117;border-top:1px solid #2e3440;font-size:11px;color:#88c0d0;overflow:auto;";
  outputBox.textContent = resolveDisplayOutputText(lastOutput);

  drawer.append(topBar, enumStrip, editor, outputBox);
  return drawer;
}
