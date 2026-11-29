import { isEnglishLocale, t } from "../i18n";
import { resolvePublicAssetUrl } from "../utils/publicAssetUrl";
import { buildCellCoordString, parseCellCoordString } from "./EtFormulaEvaluator";

export interface EtOfficialFunctionEntry {
  name: string;
  category: string;
  signature: string;
  args: string[];
  descriptionZh: string;
}

interface EtOfficialFunctionsBundle {
  totalFunctions: number;
  aliases: Record<string, string>;
  functions: EtOfficialFunctionEntry[];
}

interface FormulaCaretAnalysis {
  prefixText: string;
  prefixStartIdx: number;
  activeFunctionName: string;
  activeArgIndex: number;
}

import type { EtCommitMoveDirection } from "./EtSelectionAndKeyNavEngine";

interface ActiveFormulaEditSession {
  primaryInput: HTMLInputElement;
  mirrorInput?: HTMLInputElement;
  tableElement: HTMLTableElement;
  onSyncText: (nextText: string) => void;
  onCommitEdit: (finalText: string, moveDir: EtCommitMoveDirection) => void;
  onCancelEdit: () => void;
  pointedRangeSpan: { startIdx: number; endIdx: number } | null;
}

const FUNCTIONS_JSON_URL = resolvePublicAssetUrl("et_official_functions.json");
const AUTOCOMPLETE_POPUP_ID = "et-formula-autocomplete-popup";
const ARG_SCREENTIP_POPUP_ID = "et-formula-arg-screentip";
const MAX_AUTOCOMPLETE_VISIBLE = 12;
const REF_HIGHLIGHT_PALETTE = ["#2563eb", "#dc2626", "#7c3aed", "#16a34a", "#d97706"];

const CATEGORY_I18N_KEY_BY_RAW: Readonly<Record<string, string>> = {
  "数学与三角函数": "mathTrig",
  "统计函数": "statistical",
  "逻辑函数": "logical",
  "查找与引用函数": "lookupRef",
  "文本函数": "text",
  "日期与时间函数": "dateTime",
  "财务函数": "financial",
  "信息函数": "information",
  "数据库函数": "database",
  "工程函数": "engineering",
  "宏表函数": "macroSheet"
};

const BOOTSTRAP_CORE_FUNCTIONS: EtOfficialFunctionEntry[] = [
  { name: "SUM", category: "mathTrig", signature: "SUM(number1,number2, ...)", args: ["number1", "number2"], descriptionZh: "" },
  { name: "SUMIF", category: "mathTrig", signature: "SUMIF(range,criteria,sum_range)", args: ["range", "criteria", "sum_range"], descriptionZh: "" },
  { name: "SUMIFS", category: "mathTrig", signature: "SUMIFS(sum_range, criteria_range1, criteria1, ...)", args: ["sum_range", "criteria_range1", "criteria1"], descriptionZh: "" },
  { name: "AVERAGE", category: "statistical", signature: "AVERAGE(number1,number2,...)", args: ["number1", "number2"], descriptionZh: "" },
  { name: "COUNT", category: "statistical", signature: "COUNT(value1,value2,...)", args: ["value1", "value2"], descriptionZh: "" },
  { name: "COUNTA", category: "statistical", signature: "COUNTA(value1,value2,...)", args: ["value1", "value2"], descriptionZh: "" },
  { name: "COUNTIF", category: "statistical", signature: "COUNTIF(range,criteria)", args: ["range", "criteria"], descriptionZh: "" },
  { name: "IF", category: "logical", signature: "IF(logical_test,value_if_true,value_if_false)", args: ["logical_test", "value_if_true", "value_if_false"], descriptionZh: "" },
  { name: "IFS", category: "logical", signature: "IFS(logical_test,value_if_true,...)", args: ["logical_test", "value_if_true"], descriptionZh: "" },
  { name: "IFERROR", category: "logical", signature: "IFERROR(value,value_if_error)", args: ["value", "value_if_error"], descriptionZh: "" },
  { name: "VLOOKUP", category: "lookupRef", signature: "VLOOKUP(lookup_value,table_array,col_index_num,range_lookup)", args: ["lookup_value", "table_array", "col_index_num", "range_lookup"], descriptionZh: "" },
  { name: "XLOOKUP", category: "lookupRef", signature: "XLOOKUP(lookup_value,lookup_array,return_array,[if_not_found])", args: ["lookup_value", "lookup_array", "return_array", "if_not_found"], descriptionZh: "" },
  { name: "INDEX", category: "lookupRef", signature: "INDEX(array,row_num,column_num)", args: ["array", "row_num", "column_num"], descriptionZh: "" },
  { name: "MATCH", category: "lookupRef", signature: "MATCH(lookup_value,lookup_array,match_type)", args: ["lookup_value", "lookup_array", "match_type"], descriptionZh: "" },
  { name: "MAX", category: "statistical", signature: "MAX(number1,number2,...)", args: ["number1", "number2"], descriptionZh: "" },
  { name: "MIN", category: "statistical", signature: "MIN(number1,number2,...)", args: ["number1", "number2"], descriptionZh: "" },
  { name: "ROUND", category: "mathTrig", signature: "ROUND(number,num_digits)", args: ["number", "num_digits"], descriptionZh: "" }
];

let loadedFunctionCatalog: EtOfficialFunctionEntry[] = BOOTSTRAP_CORE_FUNCTIONS;
let catalogLoadPromise: Promise<EtOfficialFunctionEntry[]> | null = null;
let currentSession: ActiveFormulaEditSession | null = null;
let selectedCandidateIndex = 0;
let currentCandidates: EtOfficialFunctionEntry[] = [];

export function normalizeFunctionCategoryKey(rawCategory: string): string {
  return CATEGORY_I18N_KEY_BY_RAW[rawCategory] ?? rawCategory;
}

export function getLocalizedFunctionCategory(rawCategory: string): string {
  const catKey = normalizeFunctionCategoryKey(rawCategory);
  const dotKey = `et.functionCategories.${catKey}`;
  const translated = t(dotKey);
  return translated === dotKey ? rawCategory : translated;
}

export function getLocalizedFunctionDescription(entry: EtOfficialFunctionEntry): string {
  const fnKey = entry.name.replace(/\./g, "__DOT__");
  const dotKey = `et.functionDescriptions.${fnKey}`;
  const translated = t(dotKey);
  if (translated !== dotKey) {
    return isEnglishLocale() ? translated : (entry.descriptionZh || translated);
  }
  return entry.descriptionZh;
}

export function ensureEtOfficialFunctionsLoaded(): Promise<EtOfficialFunctionEntry[]> {
  if (loadedFunctionCatalog.length > BOOTSTRAP_CORE_FUNCTIONS.length) {
    return Promise.resolve(loadedFunctionCatalog);
  }
  if (catalogLoadPromise) return catalogLoadPromise;
  catalogLoadPromise = fetch(FUNCTIONS_JSON_URL)
    .then((resp) => {
      if (!resp.ok) {
        throw new Error(t("et.formulaTip.loadFunctionsFailed", { url: FUNCTIONS_JSON_URL, status: resp.status }));
      }
      return resp.json() as Promise<EtOfficialFunctionsBundle>;
    })
    .then((bundle) => {
      if (bundle.functions?.length) {
        loadedFunctionCatalog = bundle.functions;
      }
      return loadedFunctionCatalog;
    })
    .catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(t("et.formulaTip.fallbackCoreFunctionsWarn", { reason: msg }));
      return loadedFunctionCatalog;
    });
  return catalogLoadPromise;
}

export function getLoadedEtFunctionsCatalog(): EtOfficialFunctionEntry[] {
  return loadedFunctionCatalog;
}

export function closeEtFormulaPopupsAndSession(shouldClearHighlights = true): void {
  document.getElementById(AUTOCOMPLETE_POPUP_ID)?.remove();
  document.getElementById(ARG_SCREENTIP_POPUP_ID)?.remove();
  currentCandidates = [];
  selectedCandidateIndex = 0;
  if (shouldClearHighlights && currentSession) {
    clearFormulaReferenceHighlights(currentSession.tableElement);
    currentSession = null;
  }
}

function clearFormulaReferenceHighlights(tableEl: HTMLTableElement): void {
  tableEl.querySelectorAll<HTMLTableCellElement>("td[data-ref-highlight]").forEach((td) => {
    delete td.dataset.refHighlight;
    td.style.outline = "";
    td.style.outlineOffset = "";
  });
}

export function paintFormulaReferenceHighlightsOnTable(
  tableEl: HTMLTableElement,
  formulaText: string
): void {
  clearFormulaReferenceHighlights(tableEl);
  if (!formulaText.startsWith("=")) return;
  const strippedQuotes = formulaText.replace(/"[^"]*"/g, '""');
  const refRegex = /(\$?[A-Za-z]+\$?\d+)(?::(\$?[A-Za-z]+\$?\d+))?(?!\s*\()/g;
  let match: RegExpExecArray | null;
  let colorIdx = 0;
  while ((match = refRegex.exec(strippedQuotes)) !== null) {
    const startPos = parseCellCoordString(match[1]);
    const endPos = parseCellCoordString(match[2] ?? match[1]);
    if (!startPos || !endPos) continue;
    const strokeColor = REF_HIGHLIGHT_PALETTE[colorIdx % REF_HIGHLIGHT_PALETTE.length];
    colorIdx += 1;
    for (let i = Math.min(startPos.row, endPos.row); i <= Math.max(startPos.row, endPos.row); i += 1) {
      for (let j = Math.min(startPos.col, endPos.col); j <= Math.max(startPos.col, endPos.col); j += 1) {
        const coord = buildCellCoordString(i, j);
        const cellTd = tableEl.querySelector<HTMLTableCellElement>(`td[data-coord="${coord}"]`);
        if (cellTd) {
          cellTd.dataset.refHighlight = strokeColor;
          cellTd.style.outline = `2px dashed ${strokeColor}`;
          cellTd.style.outlineOffset = "-2px";
        }
      }
    }
  }
}

function inspectFormulaCaretContext(formulaText: string, caretPos: number): FormulaCaretAnalysis {
  const emptyResult: FormulaCaretAnalysis = { prefixText: "", prefixStartIdx: -1, activeFunctionName: "", activeArgIndex: 0 };
  if (!formulaText.startsWith("=")) return emptyResult;
  const safeCaret = Math.max(1, Math.min(caretPos, formulaText.length));
  const headSlice = formulaText.slice(1, safeCaret);

  let isInsideQuotes = false;
  const callStack: Array<{ fnName: string; argIdx: number }> = [];
  for (let i = 0; i < headSlice.length; i += 1) {
    const ch = headSlice[i];
    if (ch === '"') {
      isInsideQuotes = !isInsideQuotes;
      continue;
    }
    if (isInsideQuotes) continue;
    if (ch === "(") {
      const fnMatch = headSlice.slice(0, i).match(/([A-Za-z][A-Za-z0-9._]*)\s*$/);
      callStack.push({ fnName: fnMatch ? fnMatch[1].toUpperCase() : "", argIdx: 0 });
    } else if (ch === ")") {
      callStack.pop();
    } else if ((ch === "," || ch === ";") && callStack.length > 0) {
      callStack[callStack.length - 1].argIdx += 1;
    }
  }
  if (isInsideQuotes) return emptyResult;

  const prefixMatch = headSlice.match(/(?:^|[=(,;+\-*/^&<>:\s])([A-Za-z][A-Za-z.]*)$/);
  const nextChar = formulaText[safeCaret] ?? "";
  const isPureFuncPrefix = Boolean(prefixMatch) && !/[0-9(]/.test(nextChar);
  const topCall = [...callStack].reverse().find((item) => item.fnName !== "");

  return {
    prefixText: isPureFuncPrefix && prefixMatch ? prefixMatch[1].toUpperCase() : "",
    prefixStartIdx: isPureFuncPrefix && prefixMatch ? safeCaret - prefixMatch[1].length : -1,
    activeFunctionName: topCall ? topCall.fnName : "",
    activeArgIndex: topCall ? topCall.argIdx : 0
  };
}

function queryMatchingEtFunctions(prefixUpper: string): EtOfficialFunctionEntry[] {
  if (!prefixUpper) return [];
  const exactStarts: EtOfficialFunctionEntry[] = [];
  const containsMatches: EtOfficialFunctionEntry[] = [];
  for (const entry of loadedFunctionCatalog) {
    if (entry.name.startsWith(prefixUpper)) exactStarts.push(entry);
    else if (entry.name.includes(prefixUpper)) containsMatches.push(entry);
  }
  return [...exactStarts, ...containsMatches].slice(0, 40);
}

function buildSignatureLineElement(
  fnEntry: EtOfficialFunctionEntry,
  activeArgIndex: number,
  onClickFunctionName?: () => void
): { sigLine: HTMLElement; activeArgName: string } {
  const sigLine = document.createElement("div");
  sigLine.style.fontFamily = '"SF Mono", Menlo, Consolas, monospace';
  const fnLink = Object.assign(document.createElement("span"), {
    className: "et-formula-tip-fnlink",
    textContent: fnEntry.name,
    title: t("et.formulaTip.openWizardTooltip")
  });
  if (onClickFunctionName) fnLink.addEventListener("click", onClickFunctionName);
  sigLine.append(fnLink, document.createTextNode("("));

  const displayArgs = fnEntry.args.length > 0 ? fnEntry.args : ["..."];
  const clampedIdx = Math.min(activeArgIndex, displayArgs.length - 1);
  displayArgs.forEach((argLabel, idx) => {
    if (idx > 0) sigLine.appendChild(document.createTextNode(", "));
    const argSpan = Object.assign(document.createElement("span"), { textContent: argLabel });
    if (idx === clampedIdx) {
      argSpan.style.cssText = "font-weight:800;color:#ffffff;background:#2563eb;padding:1px 5px;border-radius:3px;";
    }
    sigLine.appendChild(argSpan);
  });
  sigLine.appendChild(document.createTextNode(")"));
  return { sigLine, activeArgName: displayArgs[clampedIdx] ?? "" };
}

function renderArgScreenTipPopup(
  anchorRect: DOMRect,
  fnEntry: EtOfficialFunctionEntry,
  activeArgIndex: number,
  onClickFunctionName?: () => void
): void {
  document.getElementById(ARG_SCREENTIP_POPUP_ID)?.remove();
  const tipBox = document.createElement("div");
  tipBox.id = ARG_SCREENTIP_POPUP_ID;
  tipBox.className = "et-formula-arg-screentip";
  tipBox.style.cssText = `position:fixed;z-index:9998;left:${Math.max(8, Math.min(anchorRect.left, window.innerWidth - 460))}px;top:${Math.min(anchorRect.bottom + 4, window.innerHeight - 88)}px;max-width:520px;`;
  tipBox.addEventListener("mousedown", (ev) => ev.preventDefault());

  const { sigLine, activeArgName } = buildSignatureLineElement(fnEntry, activeArgIndex, onClickFunctionName);
  const descLine = document.createElement("div");
  descLine.className = "et-formula-tip-desc";
  const localizedDesc = getLocalizedFunctionDescription(fnEntry);
  descLine.textContent = activeArgName
    ? t("et.formulaTip.currentArgWithDesc", { arg: activeArgName, description: localizedDesc })
    : localizedDesc;

  tipBox.append(sigLine, descLine);
  document.body.appendChild(tipBox);
}

function createCandidateRowButton(
  entry: EtOfficialFunctionEntry,
  idx: number,
  selectedIndex: number,
  prefixUpper: string,
  onHoverIdx: (hoverIdx: number) => void,
  onAccept: (chosen: EtOfficialFunctionEntry) => void
): HTMLElement {
  const isSelected = idx === selectedIndex;
  const rowBtn = document.createElement("div");
  rowBtn.className = isSelected ? "et-ac-candidate-row is-selected" : "et-ac-candidate-row";
  const fxTag = Object.assign(document.createElement("span"), {
    className: "et-ac-fx-badge",
    textContent: "fx"
  });
  const nameSpan = document.createElement("span");
  nameSpan.style.fontFamily = '"SF Mono", Menlo, Consolas, monospace';
  if (entry.name.startsWith(prefixUpper)) {
    const matchedPart = Object.assign(document.createElement("strong"), { textContent: entry.name.slice(0, prefixUpper.length) });
    const restPart = Object.assign(document.createElement("span"), { textContent: entry.name.slice(prefixUpper.length) });
    nameSpan.append(matchedPart, restPart);
  } else {
    nameSpan.textContent = entry.name;
  }
  rowBtn.append(fxTag, nameSpan);
  rowBtn.addEventListener("mouseenter", () => onHoverIdx(idx));
  rowBtn.addEventListener("click", () => onAccept(entry));
  if (isSelected) window.requestAnimationFrame(() => rowBtn.scrollIntoView({ block: "nearest" }));
  return rowBtn;
}

function buildAutoCompleteDetailPane(activeEntry: EtOfficialFunctionEntry): HTMLElement {
  const bubblePane = document.createElement("div");
  bubblePane.className = "et-ac-detail-pane";
  const topBox = document.createElement("div");
  const catDiv = Object.assign(document.createElement("div"), {
    className: "et-ac-cat",
    textContent: getLocalizedFunctionCategory(activeEntry.category)
  });
  const sigDiv = Object.assign(document.createElement("div"), {
    className: "et-ac-sig",
    textContent: activeEntry.signature
  });
  const descDiv = Object.assign(document.createElement("div"), {
    className: "et-ac-desc",
    textContent: getLocalizedFunctionDescription(activeEntry)
  });
  topBox.append(catDiv, sigDiv, descDiv);
  const hintDiv = Object.assign(document.createElement("div"), {
    className: "et-ac-hint",
    textContent: t("et.formulaTip.popupShortcutHint")
  });
  bubblePane.append(topBox, hintDiv);
  return bubblePane;
}

function renderAutoCompleteDropdownPopup(
  anchorRect: DOMRect,
  prefixUpper: string,
  candidates: EtOfficialFunctionEntry[],
  selectedIndex: number,
  onAcceptCandidate: (entry: EtOfficialFunctionEntry) => void
): void {
  document.getElementById(AUTOCOMPLETE_POPUP_ID)?.remove();
  const container = Object.assign(document.createElement("div"), {
    id: AUTOCOMPLETE_POPUP_ID,
    className: "et-formula-autocomplete-popup"
  });
  container.style.cssText = `position:fixed;z-index:9999;left:${Math.max(8, Math.min(anchorRect.left, window.innerWidth - 540))}px;top:${Math.min(anchorRect.bottom + 4, window.innerHeight - 280)}px;`;
  container.addEventListener("mousedown", (ev) => ev.preventDefault());

  const listPane = Object.assign(document.createElement("div"), { className: "et-ac-list-pane" });
  candidates.slice(0, MAX_AUTOCOMPLETE_VISIBLE * 3).forEach((entry, idx) => {
    listPane.appendChild(
      createCandidateRowButton(entry, idx, selectedIndex, prefixUpper, (nextIdx) => {
        selectedCandidateIndex = nextIdx;
        renderAutoCompleteDropdownPopup(anchorRect, prefixUpper, candidates, nextIdx, onAcceptCandidate);
      }, onAcceptCandidate)
    );
  });

  const activeEntry = candidates[selectedIndex] ?? candidates[0];
  container.append(listPane, buildAutoCompleteDetailPane(activeEntry));
  document.body.appendChild(container);
}

function acceptAutoCompleteFunction(
  inputEl: HTMLInputElement,
  entry: EtOfficialFunctionEntry,
  prefixStartIdx: number,
  caretPos: number
): void {
  const curVal = inputEl.value;
  const inserted = `${entry.name}(`;
  const nextVal = curVal.slice(0, prefixStartIdx) + inserted + curVal.slice(caretPos);
  const nextCaret = prefixStartIdx + inserted.length;
  inputEl.value = nextVal;
  inputEl.focus();
  inputEl.setSelectionRange(nextCaret, nextCaret);
  if (currentSession) {
    currentSession.pointedRangeSpan = null;
    if (currentSession.mirrorInput && currentSession.mirrorInput !== inputEl) {
      currentSession.mirrorInput.value = nextVal;
    }
    currentSession.onSyncText(nextVal);
  }
  refreshPopupsForInput(inputEl);
}

function refreshPopupsForInput(inputEl: HTMLInputElement): void {
  const textVal = inputEl.value;
  const caretPos = inputEl.selectionStart ?? textVal.length;
  if (currentSession) {
    paintFormulaReferenceHighlightsOnTable(currentSession.tableElement, textVal);
  }
  if (!textVal.startsWith("=")) {
    closeEtFormulaPopupsAndSession(false);
    return;
  }

  const analysis = inspectFormulaCaretContext(textVal, caretPos);
  const anchorRect = inputEl.getBoundingClientRect();

  if (analysis.prefixText) {
    currentCandidates = queryMatchingEtFunctions(analysis.prefixText);
    if (currentCandidates.length > 0) {
      document.getElementById(ARG_SCREENTIP_POPUP_ID)?.remove();
      selectedCandidateIndex = Math.min(selectedCandidateIndex, currentCandidates.length - 1);
      renderAutoCompleteDropdownPopup(anchorRect, analysis.prefixText, currentCandidates, selectedCandidateIndex, (chosen) =>
        acceptAutoCompleteFunction(inputEl, chosen, analysis.prefixStartIdx, caretPos)
      );
      return;
    }
  }

  document.getElementById(AUTOCOMPLETE_POPUP_ID)?.remove();
  currentCandidates = [];
  if (analysis.activeFunctionName) {
    const matchedFn = loadedFunctionCatalog.find((fn) => fn.name === analysis.activeFunctionName);
    if (matchedFn) {
      renderArgScreenTipPopup(anchorRect, matchedFn, analysis.activeArgIndex);
      return;
    }
  }
  document.getElementById(ARG_SCREENTIP_POPUP_ID)?.remove();
}

function cycleCellReferenceAbsoluteMode(rawRef: string): string {
  const match = rawRef.match(/^(\$?)([A-Za-z]+)(\$?)(\d+)$/);
  if (!match) return rawRef;
  const [, colDollar, colLetters, rowDollar, rowDigits] = match;
  const upperCol = colLetters.toUpperCase();
  if (!colDollar && !rowDollar) return `$${upperCol}$${rowDigits}`;
  if (colDollar && rowDollar) return `${upperCol}$${rowDigits}`;
  if (!colDollar && rowDollar) return `$${upperCol}${rowDigits}`;
  return `${upperCol}${rowDigits}`;
}

function handleF4ToggleOnInput(inputEl: HTMLInputElement): boolean {
  const val = inputEl.value;
  if (!val.startsWith("=")) return false;
  const caret = inputEl.selectionStart ?? val.length;
  const refRegex = /\$?[A-Za-z]+\$?\d+(?::\$?[A-Za-z]+\$?\d+)?/g;
  let match: RegExpExecArray | null;
  while ((match = refRegex.exec(val)) !== null) {
    const start = match.index;
    const end = start + match[0].length;
    if (caret >= start && caret <= end) {
      const toggled = match[0].split(":").map(cycleCellReferenceAbsoluteMode).join(":");
      inputEl.value = val.slice(0, start) + toggled + val.slice(end);
      const nextCaret = start + toggled.length;
      inputEl.setSelectionRange(nextCaret, nextCaret);
      if (currentSession?.mirrorInput && currentSession.mirrorInput !== inputEl) {
        currentSession.mirrorInput.value = inputEl.value;
      }
      currentSession?.onSyncText(inputEl.value);
      refreshPopupsForInput(inputEl);
      return true;
    }
  }
  return false;
}

export function isFormulaExpectingCellReference(): boolean {
  if (!currentSession) return false;
  const activeInput = currentSession.primaryInput;
  const val = activeInput.value;
  if (!val.startsWith("=")) return false;
  if (currentSession.pointedRangeSpan) return true;
  const caret = activeInput.selectionStart ?? val.length;
  const beforeTrimmed = val.slice(0, caret).trimEnd();
  const lastChar = beforeTrimmed[beforeTrimmed.length - 1] ?? "";
  return ["=", "(", ",", ";", "+", "-", "*", "/", "^", "&", ">", "<", ":"].includes(lastChar);
}

function formatCrossSheetPrefix(sheetName?: string): string {
  const clean = (sheetName ?? "").trim();
  if (!clean) return "";
  if (/^[A-Za-z0-9_\u4e00-\u9fa5]+$/.test(clean)) return `${clean}!`;
  return `'${clean.replace(/'/g, "''")}'!`;
}

export function injectPointedRangeIntoActiveFormula(
  startCoord: string,
  endCoord: string,
  sheetName?: string
): boolean {
  if (!currentSession || !isFormulaExpectingCellReference()) return false;
  const inputEl = currentSession.primaryInput;
  const sheetPrefix = formatCrossSheetPrefix(sheetName);
  const rawRange = startCoord === endCoord ? startCoord : `${startCoord}:${endCoord}`;
  const rangeToken = `${sheetPrefix}${rawRange}`;
  const curVal = inputEl.value;
  const span = currentSession.pointedRangeSpan;
  const insertStart = span ? span.startIdx : (inputEl.selectionStart ?? curVal.length);
  const insertEnd = span ? span.endIdx : (inputEl.selectionEnd ?? insertStart);

  const nextVal = curVal.slice(0, insertStart) + rangeToken + curVal.slice(insertEnd);
  const nextEnd = insertStart + rangeToken.length;
  currentSession.pointedRangeSpan = { startIdx: insertStart, endIdx: nextEnd };
  inputEl.value = nextVal;
  if (currentSession.mirrorInput && currentSession.mirrorInput !== inputEl) {
    currentSession.mirrorInput.value = nextVal;
  }
  currentSession.onSyncText(nextVal);
  inputEl.focus();
  inputEl.setSelectionRange(nextEnd, nextEnd);
  refreshPopupsForInput(inputEl);
  return true;
}

function handlePopupCandidateKeyNavigation(ev: KeyboardEvent, inputEl: HTMLInputElement): boolean {
  if (currentCandidates.length === 0 || !document.getElementById(AUTOCOMPLETE_POPUP_ID)) return false;
  if (ev.key === "ArrowDown") {
    ev.preventDefault();
    selectedCandidateIndex = (selectedCandidateIndex + 1) % currentCandidates.length;
    refreshPopupsForInput(inputEl);
    return true;
  }
  if (ev.key === "ArrowUp") {
    ev.preventDefault();
    selectedCandidateIndex = (selectedCandidateIndex - 1 + currentCandidates.length) % currentCandidates.length;
    refreshPopupsForInput(inputEl);
    return true;
  }
  if (ev.key === "Tab" || ev.key === "Enter") {
    ev.preventDefault();
    const caret = inputEl.selectionStart ?? inputEl.value.length;
    const analysis = inspectFormulaCaretContext(inputEl.value, caret);
    const chosen = currentCandidates[selectedCandidateIndex] ?? currentCandidates[0];
    if (chosen && analysis.prefixStartIdx >= 0) {
      acceptAutoCompleteFunction(inputEl, chosen, analysis.prefixStartIdx, caret);
    }
    return true;
  }
  return false;
}

function handleSessionEditorKeydown(ev: KeyboardEvent, session: ActiveFormulaEditSession): void {
  if (ev.isComposing || ev.keyCode === 229) return;
  const inputEl = session.primaryInput;
  ev.stopPropagation();
  if (handlePopupCandidateKeyNavigation(ev, inputEl)) return;
  if (ev.key === "F4" && handleF4ToggleOnInput(inputEl)) {
    ev.preventDefault();
    return;
  }
  if (ev.key === "Escape") {
    ev.preventDefault();
    if (document.getElementById(AUTOCOMPLETE_POPUP_ID)) {
      document.getElementById(AUTOCOMPLETE_POPUP_ID)?.remove();
      currentCandidates = [];
      return;
    }
    closeEtFormulaPopupsAndSession(true);
    session.onCancelEdit();
    return;
  }
  if (ev.key === "Enter" || ev.key === "Tab") {
    if (ev.key === "Enter" && ev.altKey) return;
    ev.preventDefault();
    const finalVal = inputEl.value;
    closeEtFormulaPopupsAndSession(true);
    const moveDir: EtCommitMoveDirection =
      ev.key === "Enter" && (ev.ctrlKey || ev.metaKey)
        ? "fillSelection"
        : ev.key === "Enter"
          ? (ev.shiftKey ? "up" : "down")
          : (ev.shiftKey ? "left" : "right");
    session.onCommitEdit(finalVal, moveDir);
  }
}

export function attachFormulaAutoCompleteSession(session: ActiveFormulaEditSession): void {
  void ensureEtOfficialFunctionsLoaded().then(() => {
    if (currentSession?.primaryInput === session.primaryInput) refreshPopupsForInput(session.primaryInput);
  });
  currentSession = session;
  const inputEl = session.primaryInput;

  inputEl.addEventListener("input", (inputEv) => {
    session.pointedRangeSpan = null;
    if (session.mirrorInput && session.mirrorInput !== inputEl) session.mirrorInput.value = inputEl.value;
    session.onSyncText(inputEl.value);
    if ((inputEv as InputEvent).isComposing) return;
    refreshPopupsForInput(inputEl);
  });
  inputEl.addEventListener("compositionend", () => {
    if (session.mirrorInput && session.mirrorInput !== inputEl) session.mirrorInput.value = inputEl.value;
    session.onSyncText(inputEl.value);
    refreshPopupsForInput(inputEl);
  });
  inputEl.addEventListener("click", () => {
    session.pointedRangeSpan = null;
    refreshPopupsForInput(inputEl);
  });
  inputEl.addEventListener("keydown", (ev) => handleSessionEditorKeydown(ev, session));
  refreshPopupsForInput(inputEl);
}
