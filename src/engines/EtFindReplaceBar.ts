import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { isEnglishLocale, t } from "../i18n";
import { checkCellDataValidationBeforeCommit } from "./EtCoreDialogsAndTaskPanes";
import { buildCellCoordString, formatEtCellDisplayByNumFmt } from "./EtFormulaEvaluator";
import {
  evaluateCellDisplayValue,
  getActiveWorksheet,
  isEtCellEditLockedBySessionRole,
  isEtCellLockedForActiveRole,
  type EtSpreadsheetState,
  type EtWorksheetData
} from "./EtSpreadsheetCanvas";

export type EtFindLookInMode = "formulas" | "values";

export interface EtFindReplaceOptions {
  lookIn?: EtFindLookInMode;
  matchEntireCell?: boolean;
}

let isEtFindOpen = false;
let etFindQuery = "";
let etReplaceVal = "";
let isEtCaseSensitive = false;
let etLookInMode: EtFindLookInMode = "values";
let isEtMatchEntireCell = false;
let etActiveMatchIdx = 0;

function buildSheetsMapForValidation(state: EtSpreadsheetState): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  for (const sh of state.sheets) out[sh.sheetName] = sh.cells;
  return out;
}

function readCellFormattedDisplayText(coord: string, sheet: EtWorksheetData, state: EtSpreadsheetState): string {
  const rawEval = evaluateCellDisplayValue(coord, sheet.cells, state);
  const st = sheet.styles?.[coord.toUpperCase()] ?? sheet.styles?.[coord];
  if (!st || (!st.numFmt && !st.rawNumFmtCode)) return rawEval;
  return formatEtCellDisplayByNumFmt(rawEval, st.numFmt, st.decimalPlaces, st.rawNumFmtCode).formattedText;
}

function doesTextMatchFindCriteria(
  candidateText: string,
  queryText: string,
  caseSensitive: boolean,
  matchEntireCell: boolean
): boolean {
  if (!candidateText || !queryText) return false;
  const normCand = caseSensitive ? candidateText : candidateText.toLowerCase();
  const normQuery = caseSensitive ? queryText : queryText.toLowerCase();
  return matchEntireCell ? normCand === normQuery : normCand.includes(normQuery);
}

export function findEtMatchingCells(
  state: EtSpreadsheetState,
  rowCount: number,
  colCount: number,
  queryOverride = etFindQuery,
  caseSensitive = isEtCaseSensitive,
  options?: EtFindReplaceOptions
): string[] {
  if (!queryOverride) return [];
  const activeSheet = getActiveWorksheet(state);
  const lookIn = options?.lookIn;
  const entireCell = options?.matchEntireCell ?? isEtMatchEntireCell;
  const matchedCoords: string[] = [];

  for (let i = 1; i <= rowCount; i += 1) {
    for (let j = 0; j < colCount; j += 1) {
      const cellCoord = buildCellCoordString(i, j);
      const rawText = activeSheet.cells[cellCoord] ?? "";
      if (lookIn === "formulas") {
        if (doesTextMatchFindCriteria(rawText, queryOverride, caseSensitive, entireCell)) matchedCoords.push(cellCoord);
      } else if (lookIn === "values") {
        const dispText = readCellFormattedDisplayText(cellCoord, activeSheet, state);
        if (doesTextMatchFindCriteria(dispText, queryOverride, caseSensitive, entireCell)) matchedCoords.push(cellCoord);
      } else {
        const dispText = readCellFormattedDisplayText(cellCoord, activeSheet, state);
        if (
          doesTextMatchFindCriteria(rawText, queryOverride, caseSensitive, entireCell) ||
          doesTextMatchFindCriteria(dispText, queryOverride, caseSensitive, entireCell)
        ) {
          matchedCoords.push(cellCoord);
        }
      }
    }
  }
  return matchedCoords;
}

function collectMatchingCoords(
  state: EtSpreadsheetState,
  rowCount: number,
  colCount: number,
  queryOverride = etFindQuery,
  caseSensitive = isEtCaseSensitive,
  options?: EtFindReplaceOptions
): string[] {
  return findEtMatchingCells(state, rowCount, colCount, queryOverride, caseSensitive, options);
}

function paintEtTableFindHighlights(
  tableEl: HTMLTableElement | null,
  matchedCoords: string[],
  activeCoord: string | undefined
): void {
  if (!tableEl) return;
  const matchedSet = new Set(matchedCoords);
  tableEl.querySelectorAll<HTMLTableCellElement>("td[data-coord]").forEach((cellTd) => {
    const cellCoord = cellTd.dataset.coord ?? "";
    const isMatched = matchedSet.has(cellCoord);
    const isActiveMatch = isMatched && cellCoord === activeCoord;
    cellTd.classList.toggle("et-find-match", isMatched && !isActiveMatch);
    cellTd.classList.toggle("et-find-active", isActiveMatch);
    if (isActiveMatch) {
      cellTd.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  });
}

export function openEtFindBarAndFocus(): void {
  isEtFindOpen = true;
  const barEl = document.getElementById("wo-et-find-bar");
  if (!barEl) return;
  barEl.style.display = "flex";
  const findInput = barEl.querySelector<HTMLInputElement>("#wo-et-find-input");
  findInput?.focus();
  findInput?.select();
}

export function replaceTextByCaseSetting(
  sourceText: string,
  queryText: string,
  replacementText: string,
  caseSensitive = isEtCaseSensitive
): string {
  if (!queryText) return sourceText;
  const escapedQuery = queryText.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const matcher = new RegExp(escapedQuery, caseSensitive ? "g" : "gi");
  return sourceText.replace(matcher, () => replacementText);
}

function canReplaceCellUnderOptions(
  sheet: EtWorksheetData,
  state: EtSpreadsheetState,
  coord: string,
  queryText: string,
  caseSensitive: boolean,
  effectiveLookIn: EtFindLookInMode | undefined,
  matchEntireCell: boolean
): boolean {
  const rawVal = sheet.cells[coord];
  if (!rawVal || !queryText) return false;
  if (effectiveLookIn === "values") {
    if (rawVal.startsWith("=")) return false;
    const dispText = readCellFormattedDisplayText(coord, sheet, state);
    return (
      doesTextMatchFindCriteria(rawVal, queryText, caseSensitive, matchEntireCell) ||
      doesTextMatchFindCriteria(dispText, queryText, caseSensitive, matchEntireCell)
    );
  }
  return doesTextMatchFindCriteria(rawVal, queryText, caseSensitive, matchEntireCell);
}

export function tryReplaceSingleEtCellValue(
  state: EtSpreadsheetState,
  cellCoord: string,
  queryText: string,
  replacementText: string,
  caseSensitive = isEtCaseSensitive,
  options?: EtFindReplaceOptions
): boolean {
  const activeSheet = getActiveWorksheet(state);
  if (isEtCellLockedForActiveRole(activeSheet, cellCoord)) return false;
  const rawCellVal = activeSheet.cells[cellCoord];
  const entireCell = options?.matchEntireCell ?? false;
  if (!canReplaceCellUnderOptions(activeSheet, state, cellCoord, queryText, caseSensitive, options?.lookIn, entireCell) || rawCellVal === undefined) {
    return false;
  }
  const sourceBase =
    options?.lookIn === "values" && !doesTextMatchFindCriteria(rawCellVal, queryText, caseSensitive, entireCell)
      ? readCellFormattedDisplayText(cellCoord, activeSheet, state)
      : rawCellVal;
  const nextVal = entireCell
    ? replacementText
    : replaceTextByCaseSetting(sourceBase, queryText, replacementText, caseSensitive);
  const dvRes = checkCellDataValidationBeforeCommit(activeSheet, cellCoord, nextVal, buildSheetsMapForValidation(state), state.definedNames);
  if (!dvRes.allowed) {
    if (dvRes.message) showCommandExecutionToast(dvRes.message);
    return false;
  }
  activeSheet.cells[cellCoord] = nextVal;
  if (activeSheet.externalFormulaCache) delete activeSheet.externalFormulaCache[cellCoord];
  if (activeSheet.externalFormulaStrCoords) delete activeSheet.externalFormulaStrCoords[cellCoord];
  return true;
}

function showProtectedReplaceToast(): void {
  showCommandExecutionToast(isEnglishLocale() ? "Cell or sheet is protected; cannot replace" : "工作表或锁定单元格受保护，无法替换");
}

function checkSessionRoleReplaceBlockedAndToast(): boolean {
  if (!isEtCellEditLockedBySessionRole()) return false;
  showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
  return true;
}

export function executeEtReplaceSingleCell(
  state: EtSpreadsheetState,
  targetCoord: string | undefined,
  queryText: string,
  replacementText: string,
  caseSensitive = isEtCaseSensitive,
  onBeforeMutate?: () => void,
  onMutate?: () => void,
  options?: EtFindReplaceOptions
): boolean {
  if (checkSessionRoleReplaceBlockedAndToast() || !targetCoord) return false;
  const activeSheet = getActiveWorksheet(state);
  if (isEtCellLockedForActiveRole(activeSheet, targetCoord)) {
    showProtectedReplaceToast();
    return false;
  }
  const entireCell = options?.matchEntireCell ?? false;
  if (!canReplaceCellUnderOptions(activeSheet, state, targetCoord, queryText, caseSensitive, options?.lookIn, entireCell)) {
    return false;
  }
  const dvPreview = tryPreviewNextReplacedText(activeSheet, state, targetCoord, queryText, replacementText, caseSensitive, options);
  if (dvPreview === null) return false;
  onBeforeMutate?.();
  const didReplace = tryReplaceSingleEtCellValue(state, targetCoord, queryText, replacementText, caseSensitive, options);
  if (didReplace) onMutate?.();
  return didReplace;
}

function tryPreviewNextReplacedText(
  sheet: EtWorksheetData,
  state: EtSpreadsheetState,
  coord: string,
  queryText: string,
  replacementText: string,
  caseSensitive: boolean,
  options?: EtFindReplaceOptions
): string | null {
  const rawVal = sheet.cells[coord] ?? "";
  const entireCell = options?.matchEntireCell ?? false;
  const sourceBase =
    options?.lookIn === "values" && !doesTextMatchFindCriteria(rawVal, queryText, caseSensitive, entireCell)
      ? readCellFormattedDisplayText(coord, sheet, state)
      : rawVal;
  const nextVal = entireCell ? replacementText : replaceTextByCaseSetting(sourceBase, queryText, replacementText, caseSensitive);
  const dvRes = checkCellDataValidationBeforeCommit(sheet, coord, nextVal, buildSheetsMapForValidation(state), state.definedNames);
  if (!dvRes.allowed) {
    if (dvRes.message) showCommandExecutionToast(dvRes.message);
    return null;
  }
  return nextVal;
}

export function executeEtReplaceAllCells(
  state: EtSpreadsheetState,
  rowCount: number,
  colCount: number,
  queryText: string,
  replacementText: string,
  caseSensitive = isEtCaseSensitive,
  onBeforeMutate?: () => void,
  onMutate?: () => void,
  options?: EtFindReplaceOptions
): { replacedCount: number; firstCoord?: string } {
  if (checkSessionRoleReplaceBlockedAndToast()) return { replacedCount: 0 };
  const effectiveOpts: EtFindReplaceOptions = {
    lookIn: options?.lookIn ?? "values",
    matchEntireCell: options?.matchEntireCell ?? false
  };
  const matchedCoords = collectMatchingCoords(state, rowCount, colCount, queryText, caseSensitive, effectiveOpts);
  if (matchedCoords.length === 0) return { replacedCount: 0 };

  const activeSheet = getActiveWorksheet(state);
  const rawMatches = matchedCoords.filter((coordItem) =>
    canReplaceCellUnderOptions(activeSheet, state, coordItem, queryText, caseSensitive, effectiveOpts.lookIn, Boolean(effectiveOpts.matchEntireCell))
  );
  const replaceableCoords = rawMatches.filter((coordItem) => !isEtCellLockedForActiveRole(activeSheet, coordItem));
  if (replaceableCoords.length === 0) {
    if (rawMatches.length > 0) showProtectedReplaceToast();
    else showCommandExecutionToast(t("et.findReplace.replacedAllToast", { count: 0 }));
    return { replacedCount: 0, firstCoord: matchedCoords[0] };
  }

  const validCoords = replaceableCoords.filter(
    (coordItem) => tryPreviewNextReplacedText(activeSheet, state, coordItem, queryText, replacementText, caseSensitive, effectiveOpts) !== null
  );
  if (validCoords.length === 0) return { replacedCount: 0, firstCoord: matchedCoords[0] };

  onBeforeMutate?.();
  let replacedCount = 0;
  for (const cellCoord of validCoords) {
    if (tryReplaceSingleEtCellValue(state, cellCoord, queryText, replacementText, caseSensitive, effectiveOpts)) {
      replacedCount += 1;
    }
  }
  if (replacedCount > 0) onMutate?.();
  showCommandExecutionToast(t("et.findReplace.replacedAllToast", { count: replacedCount }));
  return { replacedCount, firstCoord: validCoords[0] };
}

function createPillButton(labelText: string, onClick: () => void): HTMLButtonElement {
  const buttonEl = document.createElement("button");
  buttonEl.type = "button";
  buttonEl.className = "shell-action-pill";
  buttonEl.textContent = labelText;
  buttonEl.addEventListener("click", onClick);
  return buttonEl;
}

function syncEtFindHighlights(
  state: EtSpreadsheetState,
  rowCount: number,
  colCount: number,
  tableEl: HTMLTableElement | null,
  badgeEl: HTMLElement
): string[] {
  if (!isEtFindOpen || !etFindQuery) {
    paintEtTableFindHighlights(tableEl, [], undefined);
    badgeEl.textContent = t("et.findReplace.idleBadge");
    badgeEl.className = "writer-find-count-badge";
    return [];
  }
  const matchedCoords = collectMatchingCoords(state, rowCount, colCount, etFindQuery, isEtCaseSensitive, {
    lookIn: etLookInMode,
    matchEntireCell: isEtMatchEntireCell
  });
  if (matchedCoords.length === 0) {
    paintEtTableFindHighlights(tableEl, [], undefined);
    badgeEl.textContent = t("et.findReplace.noMatchBadge");
    badgeEl.className = "writer-find-count-badge empty";
    return [];
  }
  const totalMatches = matchedCoords.length;
  etActiveMatchIdx = ((etActiveMatchIdx % totalMatches) + totalMatches) % totalMatches;
  const activeCoord = matchedCoords[etActiveMatchIdx];
  paintEtTableFindHighlights(tableEl, matchedCoords, activeCoord);
  badgeEl.textContent = t("et.findReplace.matchCountBadge", {
    current: etActiveMatchIdx + 1,
    total: totalMatches,
    coord: activeCoord
  });
  badgeEl.className = "writer-find-count-badge matched";
  return matchedCoords;
}

function createGuardedReplaceInput(): HTMLInputElement {
  const replaceInput = Object.assign(document.createElement("input"), {
    className: "writer-find-input",
    placeholder: t("et.findReplace.replacePlaceholder"),
    value: etReplaceVal,
    readOnly: isEtCellEditLockedBySessionRole()
  });
  replaceInput.addEventListener("input", () => {
    if (isEtCellEditLockedBySessionRole()) {
      replaceInput.value = etReplaceVal;
      return;
    }
    etReplaceVal = replaceInput.value;
  });
  return replaceInput;
}

function createLookInAndEntireCellControls(runSync: () => string[]): HTMLElement[] {
  const en = isEnglishLocale();
  const lookInSelect = Object.assign(document.createElement("select"), { className: "et-find-lookin-select" });
  lookInSelect.style.cssText = "height:24px;font-size:11px;border:1px solid var(--ribbon-border);border-radius:4px;padding:0 4px;";
  lookInSelect.append(
    Object.assign(document.createElement("option"), { value: "values", textContent: en ? "Look in: Values" : "范围: 值", selected: etLookInMode === "values" }),
    Object.assign(document.createElement("option"), { value: "formulas", textContent: en ? "Look in: Formulas" : "范围: 公式", selected: etLookInMode === "formulas" })
  );
  lookInSelect.addEventListener("change", () => {
    etLookInMode = lookInSelect.value === "formulas" ? "formulas" : "values";
    etActiveMatchIdx = 0;
    runSync();
  });
  const entireWrap = document.createElement("label");
  entireWrap.style.cssText = "display:inline-flex;align-items:center;gap:3px;font-size:11px;cursor:pointer;white-space:nowrap;";
  const entireChk = Object.assign(document.createElement("input"), { type: "checkbox", checked: isEtMatchEntireCell, className: "et-find-entire-cell-chk" });
  entireChk.addEventListener("change", () => {
    isEtMatchEntireCell = entireChk.checked;
    etActiveMatchIdx = 0;
    runSync();
  });
  const entireTextSpan = Object.assign(document.createElement("span"), {
    textContent: en ? "Entire cell" : "单元格匹配"
  });
  entireWrap.append(entireChk, entireTextSpan);
  return [lookInSelect, entireWrap];
}

function createEtReplaceControls(
  state: EtSpreadsheetState,
  rowCount: number,
  colCount: number,
  runSync: () => string[],
  onRefreshSheet: (focusCoord?: string) => void,
  onBeforeMutate?: () => void,
  onMutate?: () => void
): HTMLElement[] {
  const replaceInput = createGuardedReplaceInput();
  const replaceOneBtn = createPillButton(t("et.findReplace.replaceBtn"), () => {
    if (checkSessionRoleReplaceBlockedAndToast()) return;
    const matchedCoords = runSync();
    const targetCoord = matchedCoords[etActiveMatchIdx];
    if (!targetCoord) return;
    const didReplace = executeEtReplaceSingleCell(
      state,
      targetCoord,
      etFindQuery,
      replaceInput.value,
      isEtCaseSensitive,
      onBeforeMutate,
      onMutate,
      { lookIn: etLookInMode, matchEntireCell: isEtMatchEntireCell }
    );
    if (didReplace) onRefreshSheet(targetCoord);
  });
  const replaceAllBtn = createPillButton(t("et.findReplace.replaceAllBtn"), () => {
    const outcome = executeEtReplaceAllCells(
      state,
      rowCount,
      colCount,
      etFindQuery,
      replaceInput.value,
      isEtCaseSensitive,
      onBeforeMutate,
      onMutate,
      { lookIn: etLookInMode, matchEntireCell: isEtMatchEntireCell }
    );
    if (outcome.replacedCount > 0 && outcome.firstCoord) onRefreshSheet(outcome.firstCoord);
  });
  return [replaceInput, ...createLookInAndEntireCellControls(runSync), replaceOneBtn, replaceAllBtn];
}

function createEtFindQueryControls(
  runSync: () => string[],
  onClose: () => void
): HTMLElement[] {
  const findInput = Object.assign(document.createElement("input"), {
    id: "wo-et-find-input",
    className: "writer-find-input",
    placeholder: t("et.findReplace.findPlaceholder"),
    value: etFindQuery
  });
  findInput.addEventListener("input", () => {
    etFindQuery = findInput.value;
    etActiveMatchIdx = 0;
    runSync();
  });
  findInput.addEventListener("keydown", (keyEvent) => {
    if (keyEvent.key === "Enter") {
      keyEvent.preventDefault();
      etActiveMatchIdx += keyEvent.shiftKey ? -1 : 1;
      runSync();
    } else if (keyEvent.key === "Escape") {
      onClose();
    }
  });

  const prevBtn = createPillButton("↑", () => { etActiveMatchIdx -= 1; runSync(); });
  const nextBtn = createPillButton("↓", () => { etActiveMatchIdx += 1; runSync(); });
  const caseBtn = Object.assign(document.createElement("button"), {
    type: "button",
    className: isEtCaseSensitive ? "writer-find-chip active" : "writer-find-chip",
    textContent: "Aa",
    title: t("et.findReplace.matchCaseTooltip")
  });
  caseBtn.addEventListener("click", () => {
    isEtCaseSensitive = !isEtCaseSensitive;
    caseBtn.classList.toggle("active", isEtCaseSensitive);
    etActiveMatchIdx = 0;
    runSync();
  });
  return [findInput, prevBtn, nextBtn, caseBtn];
}

export function buildEtFindReplaceBar(
  state: EtSpreadsheetState,
  rowCount: number,
  colCount: number,
  getTableEl: () => HTMLTableElement | null,
  onRefreshSheet: (focusCoord?: string) => void,
  onBeforeMutate?: () => void,
  onMutate?: () => void
): HTMLElement {
  const barEl = Object.assign(document.createElement("div"), {
    id: "wo-et-find-bar",
    className: "et-find-bar"
  });
  barEl.style.display = isEtFindOpen ? "flex" : "none";

  const badgeEl = Object.assign(document.createElement("span"), {
    className: "writer-find-count-badge",
    textContent: t("et.findReplace.idleBadge")
  });

  const runSync = (): string[] =>
    syncEtFindHighlights(state, rowCount, colCount, getTableEl(), badgeEl);

  const closeBar = (): void => {
    isEtFindOpen = false;
    barEl.style.display = "none";
    paintEtTableFindHighlights(getTableEl(), [], undefined);
  };
  const closeBtn = createPillButton(t("et.common.close"), closeBar);
  const [findInput, prevBtn, nextBtn, caseBtn] = createEtFindQueryControls(runSync, closeBar);

  barEl.append(
    findInput,
    badgeEl,
    prevBtn,
    nextBtn,
    caseBtn,
    ...createEtReplaceControls(state, rowCount, colCount, runSync, onRefreshSheet, onBeforeMutate, onMutate),
    closeBtn
  );
  window.setTimeout(runSync, 0);
  return barEl;
}
