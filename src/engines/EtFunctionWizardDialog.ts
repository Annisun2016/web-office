import { t } from "../i18n";
import { evaluateFormulaCellWithAst } from "./EtFormulaEvaluator";
import {
  ensureEtOfficialFunctionsLoaded,
  getLoadedEtFunctionsCatalog,
  getLocalizedFunctionCategory,
  getLocalizedFunctionDescription,
  normalizeFunctionCategoryKey,
  type EtOfficialFunctionEntry
} from "./EtFormulaAutoCompleteAndTip";
import { openEtCombineFormulaDialog } from "./EtCombineFormulaAndFilter";
import type { EtSpreadsheetState } from "./EtSpreadsheetCanvas";

const WIZARD_MODAL_ID = "et-official-function-wizard-modal";
const CATEGORY_VAL_COMMON = "__COMMON__";
const CATEGORY_VAL_ALL = "__ALL__";
const COMMON_TOP_NAMES = [
  "SUM", "AVERAGE", "IF", "VLOOKUP", "XLOOKUP", "SUMIF", "SUMIFS",
  "COUNTIF", "INDEX", "MATCH", "ROUND", "MAX", "MIN", "TEXT", "DATEDIF"
];

function createWizardHeaderElement(
  coordText: string,
  onSwitchCombine: () => void,
  onClose: () => void
): HTMLElement {
  const header = document.createElement("div");
  header.className = "wo-modal-header";
  header.style.cssText =
    "display:flex;justify-content:space-between;align-items:center;padding:10px 16px;background:var(--ribbon-bg);border-bottom:1px solid var(--ribbon-border);";
  const titleSpan = Object.assign(document.createElement("strong"), {
    textContent: t("et.wizard.headerTitle", { coord: coordText })
  });
  titleSpan.style.cssText = "font-size:13px;color:var(--text-primary);";
  const rightBtns = document.createElement("div");
  rightBtns.style.cssText = "display:flex;gap:8px;align-items:center;";
  const combineBtn = Object.assign(document.createElement("button"), {
    type: "button",
    className: "shell-action-pill",
    textContent: t("et.wizard.switchCombineBtn")
  });
  combineBtn.addEventListener("click", onSwitchCombine);
  const closeBtn = Object.assign(document.createElement("button"), {
    type: "button",
    className: "shell-action-pill",
    textContent: t("et.common.close")
  });
  closeBtn.addEventListener("click", onClose);
  rightBtns.append(combineBtn, closeBtn);
  header.append(titleSpan, rightBtns);
  return header;
}

function createWizardModalShell(state: EtSpreadsheetState, onInsert: (coord: string, expr: string) => void): {
  backdrop: HTMLElement;
  bodyHost: HTMLElement;
} {
  document.getElementById(WIZARD_MODAL_ID)?.remove();
  const backdrop = Object.assign(document.createElement("div"), { id: WIZARD_MODAL_ID, className: "wo-modal-backdrop" });
  const dialog = Object.assign(document.createElement("div"), { className: "wo-modal-dialog" });
  dialog.style.cssText = "width:680px;max-width:94vw;";
  const bodyHost = document.createElement("div");
  bodyHost.className = "wo-modal-body";
  bodyHost.style.cssText = "padding:14px 16px;font-size:12px;color:var(--text-primary);";
  dialog.append(
    createWizardHeaderElement(
      state.selectedCoord,
      () => { backdrop.remove(); openEtCombineFormulaDialog(state, onInsert); },
      () => backdrop.remove()
    ),
    bodyHost
  );
  backdrop.appendChild(dialog);
  backdrop.addEventListener("click", (ev) => { if (ev.target === backdrop) backdrop.remove(); });
  document.body.appendChild(backdrop);
  return { backdrop, bodyHost };
}

function createSingleArgInputRow(
  argName: string,
  isFirst: boolean,
  onInput: () => void
): { row: HTMLElement; inp: HTMLInputElement } {
  const row = document.createElement("div");
  row.style.cssText = "display:flex;align-items:center;gap:8px;";
  const lbl = Object.assign(document.createElement("label"), { textContent: `${argName}:` });
  lbl.style.cssText = "width:130px;font-family:monospace;font-weight:600;color:var(--text-primary);overflow:hidden;text-overflow:ellipsis;";
  const inp = Object.assign(document.createElement("input"), {
    type: "text",
    placeholder: isFirst ? t("et.wizard.firstArgPlaceholder") : t("et.wizard.otherArgPlaceholder")
  });
  inp.style.cssText = "flex:1;padding:4px 8px;border:1px solid var(--ribbon-border);border-radius:4px;font-size:12px;";
  inp.addEventListener("input", onInput);
  row.append(lbl, inp);
  return { row, inp };
}

function buildFunctionArgsForm(
  fnEntry: EtOfficialFunctionEntry,
  cellsMap: Record<string, string>,
  onFormulaBuilt: (formulaStr: string) => void
): HTMLElement {
  const wrap = document.createElement("div");
  wrap.style.cssText = "border:1px solid var(--ribbon-border);border-radius:6px;padding:10px 12px;background:var(--ribbon-bg);display:flex;flex-direction:column;gap:8px;";
  const sigHeader = document.createElement("div");
  const sigLine = Object.assign(document.createElement("div"), { textContent: fnEntry.signature });
  sigLine.style.cssText = "font-family:monospace;font-weight:700;color:#3b82f6;";
  const descLine = Object.assign(document.createElement("div"), { textContent: getLocalizedFunctionDescription(fnEntry) });
  descLine.style.cssText = "color:var(--text-secondary);margin-top:2px;";
  sigHeader.append(sigLine, descLine);
  wrap.appendChild(sigHeader);

  const argInputs: HTMLInputElement[] = [];
  const previewLine = document.createElement("div");
  previewLine.style.cssText = "font-weight:600;color:#16a34a;padding-top:4px;border-top:1px dashed var(--ribbon-border);";

  const recomputePreview = (): string => {
    const filledArgs = argInputs.map((inp) => inp.value.trim());
    while (filledArgs.length > 0 && filledArgs[filledArgs.length - 1] === "") filledArgs.pop();
    const expr = `=${fnEntry.name}(${filledArgs.join(",")})`;
    const resultVal = evaluateFormulaCellWithAst("__PREVIEW__", { ...cellsMap, __PREVIEW__: expr }, false);
    const displayResult = resultVal || t("et.wizard.pendingArgs");
    previewLine.textContent = t("et.wizard.liveFormulaPreview", { expr, result: displayResult });
    return expr;
  };

  fnEntry.args.slice(0, 5).forEach((argName, idx) => {
    const built = createSingleArgInputRow(argName, idx === 0, recomputePreview);
    argInputs.push(built.inp);
    wrap.appendChild(built.row);
  });
  recomputePreview();

  const submitBtn = Object.assign(document.createElement("button"), {
    type: "button",
    className: "shell-action-pill",
    textContent: t("et.wizard.confirmInsertBtn", { name: fnEntry.name })
  });
  submitBtn.style.cssText = "align-self:flex-end;background:#16a34a;color:#fff;border:none;padding:6px 14px;cursor:pointer;";
  submitBtn.addEventListener("click", () => onFormulaBuilt(recomputePreview()));
  wrap.append(previewLine, submitBtn);
  return wrap;
}

function filterCatalogEntries(
  catalog: EtOfficialFunctionEntry[],
  categoryVal: string,
  searchKeyword: string
): EtOfficialFunctionEntry[] {
  const kw = searchKeyword.trim().toUpperCase();
  return catalog.filter((entry) => {
    if (categoryVal === CATEGORY_VAL_COMMON && !COMMON_TOP_NAMES.includes(entry.name)) return false;
    if (
      categoryVal !== CATEGORY_VAL_ALL
      && categoryVal !== CATEGORY_VAL_COMMON
      && normalizeFunctionCategoryKey(entry.category) !== categoryVal
    ) {
      return false;
    }
    if (!kw) return true;
    const localizedDesc = getLocalizedFunctionDescription(entry).toUpperCase();
    return entry.name.includes(kw) || localizedDesc.includes(kw) || entry.descriptionZh.toUpperCase().includes(kw);
  });
}

function createWizardFilterControls(catalog: EtOfficialFunctionEntry[]): {
  filterBar: HTMLElement;
  catSelect: HTMLSelectElement;
  searchInput: HTMLInputElement;
} {
  const filterBar = document.createElement("div");
  filterBar.style.cssText = "display:flex;gap:8px;margin-bottom:10px;";
  const searchInput = Object.assign(document.createElement("input"), {
    type: "text",
    placeholder: t("et.wizard.searchPlaceholder")
  });
  searchInput.style.cssText = "flex:1;padding:5px 10px;border:1px solid #cbd5e1;border-radius:4px;";
  const catSelect = document.createElement("select");
  catSelect.style.cssText = "padding:5px 8px;border:1px solid #cbd5e1;border-radius:4px;";

  catSelect.appendChild(Object.assign(document.createElement("option"), {
    value: CATEGORY_VAL_COMMON,
    textContent: t("et.wizard.categoryCommon")
  }));
  catSelect.appendChild(Object.assign(document.createElement("option"), {
    value: CATEGORY_VAL_ALL,
    textContent: t("et.wizard.categoryAll")
  }));
  const uniqueCatKeys = Array.from(new Set(catalog.map((fnItem) => normalizeFunctionCategoryKey(fnItem.category))));
  for (const catKey of uniqueCatKeys) {
    catSelect.appendChild(Object.assign(document.createElement("option"), {
      value: catKey,
      textContent: getLocalizedFunctionCategory(catKey)
    }));
  }
  filterBar.append(catSelect, searchInput);
  return { filterBar, catSelect, searchInput };
}

function populateWizardFunctionList(
  listSelect: HTMLSelectElement,
  filtered: EtOfficialFunctionEntry[]
): void {
  listSelect.innerHTML = "";
  filtered.forEach((fnItem, idx) => {
    const descPreview = getLocalizedFunctionDescription(fnItem).slice(0, 46);
    const opt = Object.assign(document.createElement("option"), {
      value: fnItem.name,
      textContent: `${fnItem.name.padEnd(16, " ")} — ${descPreview}`
    });
    if (idx === 0) opt.selected = true;
    listSelect.appendChild(opt);
  });
}

function mountWizardCatalogBody(
  bodyHost: HTMLElement,
  backdrop: HTMLElement,
  state: EtSpreadsheetState,
  onInsertFormula: (targetCoord: string, formulaExpr: string) => void
): void {
  const catalog = getLoadedEtFunctionsCatalog();
  const activeSheet = state.sheets[state.activeSheetIndex] ?? state.sheets[0];
  bodyHost.innerHTML = "";
  const { filterBar, catSelect, searchInput } = createWizardFilterControls(catalog);

  const listSelect = Object.assign(document.createElement("select"), { size: 7 });
  listSelect.style.cssText = "width:100%;padding:4px;border:1px solid #cbd5e1;border-radius:4px;font-family:monospace;margin-bottom:10px;";
  const argsMount = document.createElement("div");

  const renderSelectedArgs = (chosen: EtOfficialFunctionEntry | undefined): void => {
    argsMount.innerHTML = "";
    if (!chosen) return;
    argsMount.appendChild(buildFunctionArgsForm(chosen, activeSheet.cells, (expr) => { backdrop.remove(); onInsertFormula(state.selectedCoord, expr); }));
  };

  const refreshList = (): void => {
    const filtered = filterCatalogEntries(catalog, catSelect.value, searchInput.value);
    populateWizardFunctionList(listSelect, filtered);
    renderSelectedArgs(filtered[0]);
  };

  listSelect.addEventListener("change", () => renderSelectedArgs(catalog.find((fnItem) => fnItem.name === listSelect.value)));
  catSelect.addEventListener("change", refreshList);
  searchInput.addEventListener("input", () => {
    if (searchInput.value.trim() && catSelect.value === CATEGORY_VAL_COMMON) catSelect.value = CATEGORY_VAL_ALL;
    refreshList();
  });
  bodyHost.append(filterBar, listSelect, argsMount);
  refreshList();
  searchInput.focus();
}

export function openOfficialEtFunctionWizard(
  state: EtSpreadsheetState,
  onInsertFormula: (targetCoord: string, formulaExpr: string) => void
): void {
  const { backdrop, bodyHost } = createWizardModalShell(state, onInsertFormula);
  bodyHost.textContent = t("et.wizard.loadingCatalog");
  void ensureEtOfficialFunctionsLoaded().then(() => {
    if (typeof document === "undefined" || !backdrop.parentElement) return;
    mountWizardCatalogBody(bodyHost, backdrop, state, onInsertFormula);
  });
}
