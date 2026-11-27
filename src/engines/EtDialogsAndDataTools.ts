import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { isEnglishLocale, t } from "../i18n";
import {
  buildCellCoordString,
  parseCellCoordString,
  type EtNumberFormatKind
} from "./EtFormulaEvaluator";
import {
  createSheetProtectionPasswordMeta,
  verifySheetProtectionPassword
} from "./EtSheetProtectionEngine";
import {
  getWorkbookProtectedErrorMessage,
  moveOrCopyWorksheetInState,
  pasteClipboardIntoSheet,
  renameWorksheetAndFixReferences,
  shiftCellsInSingleRowOrCol
} from "./EtWorksheetActions";
import type {
  EtCellStyle,
  EtNormalizedRect,
  EtSpreadsheetState,
  EtWorksheetData
} from "./EtSpreadsheetCanvas";

const ET_DIALOG_DOM_ID = "et-native-business-dialog";
const TAB_COLOR_SWATCHES = [
  "#ef4444", "#f97316", "#f59e0b", "#16a34a", "#0d9488",
  "#2563eb", "#4f46e5", "#7c3aed", "#db2777", "#475569"
];

function createEtBusinessModal(titleText: string, widthPx = 420): {
  backdrop: HTMLElement;
  body: HTMLElement;
  closeModal: () => void;
} {
  document.getElementById(ET_DIALOG_DOM_ID)?.remove();
  const backdrop = Object.assign(document.createElement("div"), {
    id: ET_DIALOG_DOM_ID,
    className: "wo-modal-backdrop"
  });
  const card = Object.assign(document.createElement("div"), { className: "wo-modal-dialog" });
  card.style.cssText = `width:${widthPx}px;max-width:94vw;`;

  const closeModal = (): void => backdrop.remove();
  const header = document.createElement("div");
  header.className = "wo-modal-header";
  header.style.cssText =
    "display:flex;justify-content:space-between;align-items:center;padding:10px 16px;background:var(--ribbon-bg);border-bottom:1px solid var(--ribbon-border);";
  const titleEl = Object.assign(document.createElement("strong"), { textContent: titleText });
  titleEl.style.cssText = "font-size:13px;color:var(--text-primary);";
  const closeBtn = Object.assign(document.createElement("button"), {
    type: "button",
    className: "shell-action-pill",
    textContent: "✕"
  });
  closeBtn.addEventListener("click", closeModal);
  header.append(titleEl, closeBtn);

  const body = document.createElement("div");
  body.className = "wo-modal-body";
  body.style.cssText = "padding:16px;font-size:12px;color:var(--text-primary);display:flex;flex-direction:column;gap:12px;";
  card.append(header, body);
  backdrop.appendChild(card);
  backdrop.addEventListener("click", (ev) => {
    if (ev.target === backdrop) closeModal();
  });
  document.body.appendChild(backdrop);
  return { backdrop, body, closeModal };
}

function createModalFooterButtons(onConfirm: () => void, onCancel: () => void, confirmText?: string): HTMLElement {
  const row = document.createElement("div");
  row.style.cssText = "display:flex;justify-content:flex-end;gap:8px;margin-top:4px;";
  const cancelBtn = Object.assign(document.createElement("button"), {
    type: "button",
    className: "shell-action-pill",
    textContent: t("et.common.cancel")
  });
  cancelBtn.addEventListener("click", onCancel);
  const okBtn = Object.assign(document.createElement("button"), {
    type: "button",
    className: "shell-action-pill",
    textContent: confirmText ?? t("et.common.ok")
  });
  okBtn.style.cssText = "background:#16a34a;color:#fff;border:none;padding:5px 16px;cursor:pointer;";
  okBtn.addEventListener("click", onConfirm);
  row.append(cancelBtn, okBtn);
  return row;
}

function submitSheetProtectionModalInput(
  sheet: EtWorksheetData,
  isUnprotect: boolean,
  rawPwd: string,
  errHint: HTMLElement,
  closeModal: () => void,
  onDone: () => void
): void {
  if (isUnprotect) {
    if (!verifySheetProtectionPassword(rawPwd, sheet.sheetProtection)) {
      errHint.textContent = isEnglishLocale() ? "Incorrect password. Cannot unprotect worksheet." : "密码不正确，无法撤销工作表保护。";
      errHint.style.display = "block";
      return;
    }
    sheet.isProtected = false;
    delete sheet.sheetProtection;
    closeModal();
    showCommandExecutionToast(t("et.sheets.protectDisabledToast", { sheetName: sheet.sheetName }));
    onDone();
    return;
  }
  sheet.isProtected = true;
  sheet.sheetProtection = rawPwd ? createSheetProtectionPasswordMeta(rawPwd) : undefined;
  closeModal();
  showCommandExecutionToast(t("et.sheets.protectEnabledToast", { sheetName: sheet.sheetName }));
  onDone();
}

export function openSheetProtectionPasswordDialog(
  sheet: EtWorksheetData,
  mode: "protect" | "unprotect",
  onDone: () => void
): void {
  if (typeof document === "undefined") return;
  const isEn = isEnglishLocale();
  const isUnprotect = mode === "unprotect";
  const modalTitle = isUnprotect
    ? (isEn ? "Unprotect Worksheet" : "撤销工作表保护")
    : (isEn ? "Protect Worksheet" : "保护工作表");
  const { body, closeModal } = createEtBusinessModal(modalTitle, 380);
  const promptLabel = document.createTextNode(
    isUnprotect
      ? (isEn ? "Enter password to unprotect worksheet:" : "请输入工作表保护密码以解除保护：")
      : (isEn ? "Optional password to unprotect worksheet (leave blank for none):" : "取消工作表保护时使用的密码（可选，留空则无密码）：")
  );
  const pwdInput = Object.assign(document.createElement("input"), {
    type: "password",
    placeholder: isUnprotect ? (isEn ? "Password required" : "请输入密码") : (isEn ? "Optional password" : "可选密码")
  });
  pwdInput.dataset.etProtectPwd = "1";
  pwdInput.style.cssText = "width:100%;padding:6px 10px;border:1px solid #cbd5e1;border-radius:4px;font-size:13px;box-sizing:border-box;";
  const errHint = Object.assign(document.createElement("div"), { className: "et-protect-pwd-error" });
  errHint.style.cssText = "color:#dc2626;font-size:11px;display:none;";
  const submitProtection = (): void => {
    submitSheetProtectionModalInput(sheet, isUnprotect, pwdInput.value, errHint, closeModal, onDone);
  };
  pwdInput.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") submitProtection();
  });
  body.append(promptLabel, pwdInput, errHint, createModalFooterButtons(submitProtection, closeModal));
  pwdInput.focus();
}

export function openRenameWorksheetDialog(state: EtSpreadsheetState, onDone: () => void): void {
  if (state.isBookProtected) {
    showCommandExecutionToast(getWorkbookProtectedErrorMessage());
    return;
  }
  const curSheet = state.sheets[state.activeSheetIndex];
  if (!curSheet) return;
  const { body, closeModal } = createEtBusinessModal(t("et.dialogs.renameSheetTitle"), 380);
  const input = Object.assign(document.createElement("input"), {
    type: "text",
    value: curSheet.sheetName
  });
  input.style.cssText = "width:100%;padding:6px 10px;border:1px solid #cbd5e1;border-radius:4px;font-size:13px;";
  const errHint = document.createElement("div");
  errHint.style.cssText = "color:#dc2626;font-size:11px;display:none;";

  const submitRename = (): void => {
    const res = renameWorksheetAndFixReferences(state, state.activeSheetIndex, input.value);
    if (!res.ok) {
      errHint.textContent = res.message;
      errHint.style.display = "block";
      return;
    }
    closeModal();
    showCommandExecutionToast(res.message);
    onDone();
  };
  input.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") submitRename();
  });
  body.append(
    document.createTextNode(t("et.dialogs.renameSheetPrompt")),
    input,
    errHint,
    createModalFooterButtons(submitRename, closeModal)
  );
  input.focus();
  input.select();
}

function buildMoveTargetSelectControl(state: EtSpreadsheetState): HTMLSelectElement {
  const listSel = document.createElement("select");
  listSel.size = Math.min(6, state.sheets.length + 1);
  listSel.style.cssText = "width:100%;padding:4px;border:1px solid #cbd5e1;border-radius:4px;";
  state.sheets.forEach((sheetItem, idx) => {
    const opt = Object.assign(document.createElement("option"), {
      value: String(idx),
      textContent: t("et.dialogs.moveBeforeOption", { sheetName: sheetItem.sheetName })
    });
    if (idx === state.activeSheetIndex) opt.selected = true;
    listSel.appendChild(opt);
  });
  listSel.appendChild(
    Object.assign(document.createElement("option"), { value: "END", textContent: t("et.dialogs.moveToEndOption") })
  );
  return listSel;
}

export function openMoveCopyWorksheetDialog(state: EtSpreadsheetState, onDone: () => void): void {
  if (state.isBookProtected) {
    showCommandExecutionToast(getWorkbookProtectedErrorMessage());
    return;
  }
  const curSheet = state.sheets[state.activeSheetIndex];
  if (!curSheet) return;
  const { body, closeModal } = createEtBusinessModal(
    t("et.dialogs.moveCopySheetTitle", { sheetName: curSheet.sheetName }),
    400
  );
  const listSel = buildMoveTargetSelectControl(state);
  const copyWrap = document.createElement("label");
  copyWrap.style.cssText = "display:flex;align-items:center;gap:6px;cursor:pointer;";
  const copyCheck = Object.assign(document.createElement("input"), { type: "checkbox" });
  copyWrap.append(copyCheck, document.createTextNode(t("et.dialogs.createCopyLabel")));

  const confirmMove = (): void => {
    const destIdx = listSel.value === "END" ? state.sheets.length : Number.parseInt(listSel.value, 10);
    const didMutate = moveOrCopyWorksheetInState(state, state.activeSheetIndex, destIdx, copyCheck.checked);
    closeModal();
    if (didMutate) onDone();
  };
  body.append(document.createTextNode(t("et.dialogs.moveBeforePrompt")), listSel, copyWrap, createModalFooterButtons(confirmMove, closeModal));
}

export function openSheetTabColorDialog(sheet: EtWorksheetData, onDone: () => void): void {
  const { body, closeModal } = createEtBusinessModal(
    t("et.dialogs.tabColorTitle", { sheetName: sheet.sheetName }),
    360
  );
  const swatchRow = document.createElement("div");
  swatchRow.style.cssText = "display:flex;flex-wrap:wrap;gap:8px;";
  for (const hex of TAB_COLOR_SWATCHES) {
    const swatch = Object.assign(document.createElement("button"), { type: "button" });
    swatch.style.cssText = `width:28px;height:28px;border-radius:4px;background:${hex};border:2px solid ${sheet.tabColor === hex ? "#0f172a" : "transparent"};cursor:pointer;`;
    swatch.addEventListener("click", () => {
      sheet.tabColor = hex;
      closeModal();
      onDone();
    });
    swatchRow.appendChild(swatch);
  }
  const clearBtn = Object.assign(document.createElement("button"), {
    type: "button",
    className: "shell-action-pill",
    textContent: t("et.dialogs.noTabColorReset")
  });
  clearBtn.addEventListener("click", () => {
    delete sheet.tabColor;
    closeModal();
    onDone();
  });
  body.append(swatchRow, clearBtn);
}

export function openUnhideWorksheetDialog(state: EtSpreadsheetState, onDone: () => void): void {
  if (state.isBookProtected) {
    showCommandExecutionToast(getWorkbookProtectedErrorMessage());
    return;
  }
  const hiddenList = state.sheets
    .map((sheetItem, idx) => ({ sheetItem, idx }))
    .filter((entry) => entry.sheetItem.isHidden && entry.sheetItem.sheetVisibility !== "veryHidden");
  if (hiddenList.length === 0) {
    showCommandExecutionToast(t("et.dialogs.noHiddenSheetsToast"));
    return;
  }
  const { body, closeModal } = createEtBusinessModal(t("et.dialogs.unhideSheetTitle"), 360);
  const sel = document.createElement("select");
  sel.size = Math.min(5, hiddenList.length);
  sel.style.cssText = "width:100%;padding:4px;border:1px solid #cbd5e1;border-radius:4px;";
  hiddenList.forEach((item, i) => {
    const opt = Object.assign(document.createElement("option"), { value: String(item.idx), textContent: item.sheetItem.sheetName });
    if (i === 0) opt.selected = true;
    sel.appendChild(opt);
  });
  const confirmUnhide = (): void => {
    const idx = Number.parseInt(sel.value, 10);
    if (state.sheets[idx]) {
      state.sheets[idx].isHidden = false;
      state.sheets[idx].sheetVisibility = "visible";
      state.activeSheetIndex = idx;
    }
    closeModal();
    onDone();
  };
  body.append(document.createTextNode(t("et.dialogs.unhideSheetPrompt")), sel, createModalFooterButtons(confirmUnhide, closeModal));
}

function buildFormatCellsGridHtml(): string {
  return `
    <div style="display:grid;grid-template-columns:130px 1fr;gap:8px;align-items:center;">
      <label>${t("et.formatCells.numberCategoryLabel")}</label>
      <select id="et-fmt-numkind" style="padding:4px 8px;border:1px solid #cbd5e1;border-radius:4px;">
        <option value="general">${t("et.formatCells.numGeneral")}</option><option value="number">${t("et.formatCells.numNumber")}</option>
        <option value="comma">${t("et.formatCells.numComma")}</option><option value="currency">${t("et.formatCells.numCurrency")}</option>
        <option value="accounting">${t("et.formatCells.numAccounting")}</option><option value="percent">${t("et.formatCells.numPercent")}</option>
        <option value="scientific">${t("et.formatCells.numScientific")}</option><option value="text">${t("et.formatCells.numText")}</option>
      </select>
      <label>${t("et.formatCells.decimalPlacesLabel")}</label>
      <input id="et-fmt-dec" type="number" min="0" max="8" value="2" style="padding:4px 8px;border:1px solid #cbd5e1;border-radius:4px;"/>
      <label>${t("et.formatCells.horizontalAlignLabel")}</label>
      <select id="et-fmt-halign" style="padding:4px 8px;border:1px solid #cbd5e1;border-radius:4px;">
        <option value="">${t("et.formatCells.alignAuto")}</option><option value="left">${t("et.formatCells.alignLeft")}</option>
        <option value="center">${t("et.formatCells.alignCenter")}</option><option value="right">${t("et.formatCells.alignRight")}</option>
      </select>
      <label>${t("et.formatCells.verticalAlignLabel")}</label>
      <select id="et-fmt-valign" style="padding:4px 8px;border:1px solid #cbd5e1;border-radius:4px;">
        <option value="middle">${t("et.formatCells.vAlignMiddle")}</option><option value="top">${t("et.formatCells.vAlignTop")}</option><option value="bottom">${t("et.formatCells.vAlignBottom")}</option>
      </select>
      <label>${t("et.formatCells.textControlLabel")}</label>
      <label style="display:flex;align-items:center;gap:6px;"><input id="et-fmt-wrap" type="checkbox"/> ${t("et.formatCells.wrapTextLabel")}</label>
    </div>
  `;
}

export function openFormatCellsDialog(
  sheet: EtWorksheetData,
  coords: string[],
  onDone: () => void
): void {
  const firstStyle = sheet.styles[coords[0]] ?? {};
  const { body, closeModal } = createEtBusinessModal(t("et.formatCells.title", { count: coords.length }), 480);
  body.innerHTML = buildFormatCellsGridHtml();
  const numSel = body.querySelector<HTMLSelectElement>("#et-fmt-numkind")!;
  const decInput = body.querySelector<HTMLInputElement>("#et-fmt-dec")!;
  const hSel = body.querySelector<HTMLSelectElement>("#et-fmt-halign")!;
  const vSel = body.querySelector<HTMLSelectElement>("#et-fmt-valign")!;
  const wrapInput = body.querySelector<HTMLInputElement>("#et-fmt-wrap")!;

  numSel.value = firstStyle.numFmt ?? "general";
  decInput.value = String(firstStyle.decimalPlaces ?? 2);
  hSel.value = firstStyle.align ?? "";
  vSel.value = firstStyle.vAlign ?? "middle";
  wrapInput.checked = Boolean(firstStyle.isWrapText);

  const applyFmt = (): void => {
    const dec = Number.parseInt(decInput.value, 10);
    for (const coord of coords) {
      const styleDraft: EtCellStyle = { ...(sheet.styles[coord] ?? {}) };
      const nextNumFmt = numSel.value as EtNumberFormatKind;
      const nextDec = Number.isNaN(dec) ? 2 : dec;
      if (styleDraft.numFmt !== nextNumFmt || styleDraft.decimalPlaces !== nextDec) {
        delete styleDraft.rawNumFmtCode;
      }
      styleDraft.numFmt = nextNumFmt;
      styleDraft.decimalPlaces = nextDec;
      if (hSel.value) styleDraft.align = hSel.value as "left" | "center" | "right";
      else delete styleDraft.align;
      styleDraft.vAlign = vSel.value as "top" | "middle" | "bottom";
      styleDraft.isWrapText = wrapInput.checked;
      sheet.styles[coord] = styleDraft;
    }
    closeModal();
    onDone();
  };
  body.appendChild(createModalFooterButtons(applyFmt, closeModal));
}

export function openRowHeightOrColWidthDialog(
  sheet: EtWorksheetData,
  rect: EtNormalizedRect,
  mode: "row" | "col",
  onDone: () => void
): void {
  const isRow = mode === "row";
  const curVal = isRow ? (sheet.rowHeights?.[rect.minRow] ?? 24) : (sheet.colWidths?.[rect.minCol] ?? 96);
  const { body, closeModal } = createEtBusinessModal(
    isRow ? t("et.dialogs.rowHeightTitle") : t("et.dialogs.colWidthTitle"),
    340
  );
  const input = Object.assign(document.createElement("input"), { type: "number", min: "16", max: "480", value: String(curVal) });
  input.style.cssText = "width:100%;padding:6px 10px;border:1px solid #cbd5e1;border-radius:4px;";
  const confirmSize = (): void => {
    const px = Math.max(18, Math.min(480, Number.parseInt(input.value, 10) || curVal));
    if (isRow) {
      sheet.rowHeights = sheet.rowHeights ?? {};
      for (let i = rect.minRow; i <= rect.maxRow; i += 1) sheet.rowHeights[i] = px;
    } else {
      sheet.colWidths = sheet.colWidths ?? {};
      for (let j = rect.minCol; j <= rect.maxCol; j += 1) sheet.colWidths[j] = px;
    }
    closeModal();
    onDone();
  };
  const promptText = isRow ? t("et.dialogs.rowHeightPrompt") : t("et.dialogs.colWidthPrompt");
  body.append(document.createTextNode(promptText), input, createModalFooterButtons(confirmSize, closeModal));
  input.focus();
  input.select();
}

export function openDeleteCellsOptionDialog(
  sheet: EtWorksheetData,
  primaryCoord: string,
  onDeleteWholeRowOrCol: (kind: "row" | "col") => void,
  onDone: () => void
): void {
  const pos = parseCellCoordString(primaryCoord) ?? { row: 1, col: 0 };
  if (typeof document === "undefined") {
    shiftCellsInSingleRowOrCol(sheet, pos.row, pos.col, "up");
    onDone();
    return;
  }
  const { body, closeModal } = createEtBusinessModal(t("et.dialogs.deleteCellsTitle", { coord: primaryCoord }), 340);
  body.innerHTML = `
    <label style="display:flex;gap:8px;cursor:pointer;"><input type="radio" name="et-del-opt" value="up" checked/> ${t("et.dialogs.shiftCellsUp")}</label>
    <label style="display:flex;gap:8px;cursor:pointer;"><input type="radio" name="et-del-opt" value="left"/> ${t("et.dialogs.shiftCellsLeft")}</label>
    <label style="display:flex;gap:8px;cursor:pointer;"><input type="radio" name="et-del-opt" value="row"/> ${t("et.dialogs.entireRow")}</label>
    <label style="display:flex;gap:8px;cursor:pointer;"><input type="radio" name="et-del-opt" value="col"/> ${t("et.dialogs.entireCol")}</label>
  `;
  const confirmDel = (): void => {
    const chosen = body.querySelector<HTMLInputElement>('input[name="et-del-opt"]:checked')?.value ?? "up";
    if (chosen === "row" || chosen === "col") onDeleteWholeRowOrCol(chosen);
    else shiftCellsInSingleRowOrCol(sheet, pos.row, pos.col, chosen as "up" | "left");
    closeModal();
    onDone();
  };
  body.appendChild(createModalFooterButtons(confirmDel, closeModal));
}

export function openPasteSpecialDialog(
  sheet: EtWorksheetData,
  anchorCoord: string,
  onDone: () => void,
  allSheets?: EtWorksheetData[],
  definedNames?: Record<string, string>
): void {
  const { body, closeModal } = createEtBusinessModal(t("et.pasteSpecial.title"), 360);
  body.innerHTML = `
    <label style="display:flex;gap:8px;"><input type="radio" name="et-ps-mode" value="all" checked/> ${t("et.pasteSpecial.modeAll")}</label>
    <label style="display:flex;gap:8px;"><input type="radio" name="et-ps-mode" value="values"/> ${t("et.pasteSpecial.modeValues")}</label>
    <label style="display:flex;gap:8px;"><input type="radio" name="et-ps-mode" value="formulas"/> ${t("et.pasteSpecial.modeFormulas")}</label>
    <label style="display:flex;gap:8px;"><input type="radio" name="et-ps-mode" value="formats"/> ${t("et.pasteSpecial.modeFormats")}</label>
    <hr style="border:none;border-top:1px solid #e2e8f0;width:100%;"/>
    <label style="display:flex;gap:8px;"><input id="et-ps-transpose" type="checkbox"/> ${t("et.pasteSpecial.transpose")}</label>
  `;
  const confirmPaste = (): void => {
    const mode = (body.querySelector<HTMLInputElement>('input[name="et-ps-mode"]:checked')?.value ?? "all") as "all" | "values" | "formulas" | "formats";
    const shouldTranspose = body.querySelector<HTMLInputElement>("#et-ps-transpose")?.checked ?? false;
    const isPasted = pasteClipboardIntoSheet(sheet, anchorCoord, mode, shouldTranspose, allSheets, definedNames);
    closeModal();
    if (!isPasted) showCommandExecutionToast(t("et.clipboard.emptyToast"));
    onDone();
  };
  body.appendChild(createModalFooterButtons(confirmPaste, closeModal));
}

function saveCommentOrHyperlinkToSheet(
  sheet: EtWorksheetData,
  coord: string,
  isComment: boolean,
  trimmedVal: string
): void {
  if (isComment) {
    sheet.comments = sheet.comments ?? {};
    if (trimmedVal) sheet.comments[coord] = trimmedVal;
    else delete sheet.comments[coord];
    return;
  }
  sheet.hyperlinks = sheet.hyperlinks ?? {};
  if (trimmedVal) {
    sheet.hyperlinks[coord] = trimmedVal;
    if (!sheet.cells[coord]) sheet.cells[coord] = trimmedVal;
  } else {
    delete sheet.hyperlinks[coord];
  }
}

export function openCellCommentOrHyperlinkDialog(
  sheet: EtWorksheetData,
  coord: string,
  kind: "comment" | "hyperlink",
  onDone: () => void
): void {
  const isComment = kind === "comment";
  const currentVal = isComment ? (sheet.comments?.[coord] ?? "") : (sheet.hyperlinks?.[coord] ?? "");
  const dialogTitle = isComment
    ? t("et.dialogs.editCommentTitle", { coord })
    : t("et.dialogs.insertHyperlinkTitle", { coord });
  const { body, closeModal } = createEtBusinessModal(dialogTitle, 380);
  const input = Object.assign(document.createElement("input"), {
    type: "text",
    value: currentVal,
    placeholder: isComment ? t("et.dialogs.commentPlaceholder") : t("et.dialogs.hyperlinkPlaceholder")
  });
  input.style.cssText = "width:100%;padding:6px 10px;border:1px solid #cbd5e1;border-radius:4px;";
  const confirmSave = (): void => {
    saveCommentOrHyperlinkToSheet(sheet, coord, isComment, input.value.trim());
    closeModal();
    onDone();
  };
  body.append(input, createModalFooterButtons(confirmSave, closeModal));
  input.focus();
}

function hasProtectedLockedCellsInSubRect(
  sheet: EtWorksheetData,
  startRow: number,
  endRow: number,
  minCol: number,
  maxCol: number
): boolean {
  if (!sheet.isProtected) return false;
  for (let i = startRow; i <= endRow; i += 1) {
    for (let j = minCol; j <= maxCol; j += 1) {
      if (sheet.styles?.[buildCellCoordString(i, j)]?.isLocked !== false) return true;
    }
  }
  return false;
}

export function executeRemoveDuplicatesInRange(sheet: EtWorksheetData, rect: EtNormalizedRect): void {
  const startRow = rect.maxRow > rect.minRow ? rect.minRow : 2;
  const endRow = rect.maxRow > rect.minRow ? rect.maxRow : 20;
  if (hasProtectedLockedCellsInSubRect(sheet, startRow, endRow, rect.minCol, rect.maxCol)) {
    showCommandExecutionToast(t("et.sheets.protectedCannotModifyToast", { sheetName: sheet.sheetName }));
    return;
  }
  const seenSignatures = new Set<string>();
  const keptRows: Array<Record<number, { raw: string; cellStyle?: EtCellStyle }>> = [];
  let removedCount = 0;

  for (let i = startRow; i <= endRow; i += 1) {
    const sigParts: string[] = [];
    const rowSnapshot: Record<number, { raw: string; cellStyle?: EtCellStyle }> = {};
    let hasAny = false;
    for (let j = rect.minCol; j <= rect.maxCol; j += 1) {
      const coord = buildCellCoordString(i, j);
      const val = sheet.cells[coord] ?? "";
      if (val.trim()) hasAny = true;
      sigParts.push(val.trim());
      rowSnapshot[j] = { raw: val, cellStyle: sheet.styles[coord] };
      delete sheet.cells[coord];
    }
    if (!hasAny) continue;
    const sig = sigParts.join("\u0001");
    if (seenSignatures.has(sig)) removedCount += 1;
    else {
      seenSignatures.add(sig);
      keptRows.push(rowSnapshot);
    }
  }
  keptRows.forEach((snap, idx) => {
    for (let j = rect.minCol; j <= rect.maxCol; j += 1) {
      const coord = buildCellCoordString(startRow + idx, j);
      if (snap[j]?.raw) sheet.cells[coord] = snap[j].raw;
      if (snap[j]?.cellStyle) sheet.styles[coord] = snap[j].cellStyle!;
    }
  });
  showCommandExecutionToast(t("et.dataTools.removeDuplicatesToast", { removed: removedCount, kept: keptRows.length }));
}

function canWriteTextSplitTargets(sheet: EtWorksheetData, minRow: number, maxRow: number, minCol: number, delim: string): boolean {
  if (!sheet.isProtected) return true;
  for (let i = minRow; i <= maxRow; i += 1) {
    const srcCoord = buildCellCoordString(i, minCol);
    if (sheet.styles?.[srcCoord]?.isLocked !== false) return false;
    const rawText = sheet.cells[srcCoord] ?? "";
    if (!rawText || rawText.startsWith("=")) continue;
    const partCount = rawText.split(delim).length;
    for (let offset = 0; offset < partCount; offset += 1) {
      if (sheet.styles?.[buildCellCoordString(i, minCol + offset)]?.isLocked !== false) return false;
    }
  }
  return true;
}

export function openTextToColumnsDialog(sheet: EtWorksheetData, rect: EtNormalizedRect, onDone: () => void): void {
  if (hasProtectedLockedCellsInSubRect(sheet, rect.minRow, rect.maxRow, rect.minCol, rect.minCol)) {
    showCommandExecutionToast(t("et.sheets.protectedCannotModifyToast", { sheetName: sheet.sheetName }));
    return;
  }
  const { body, closeModal } = createEtBusinessModal(t("et.dataTools.textToColumnsTitle"), 360);
  body.innerHTML = `
    <div>${t("et.dataTools.textToColumnsPrompt")}</div>
    <select id="et-split-delim" style="padding:5px 8px;border:1px solid #cbd5e1;border-radius:4px;">
      <option value=",">${t("et.dataTools.delimComma")}</option>
      <option value=" ">${t("et.dataTools.delimSpace")}</option>
      <option value=";">${t("et.dataTools.delimSemicolon")}</option>
      <option value="|">${t("et.dataTools.delimPipe")}</option>
      <option value="-">${t("et.dataTools.delimHyphen")}</option>
    </select>
  `;
  const confirmSplit = (): void => {
    const delim = body.querySelector<HTMLSelectElement>("#et-split-delim")?.value ?? ",";
    if (!canWriteTextSplitTargets(sheet, rect.minRow, rect.maxRow, rect.minCol, delim)) {
      closeModal();
      showCommandExecutionToast(t("et.sheets.protectedCannotModifyToast", { sheetName: sheet.sheetName }));
      return;
    }
    for (let i = rect.minRow; i <= rect.maxRow; i += 1) {
      const srcCoord = buildCellCoordString(i, rect.minCol);
      const rawText = sheet.cells[srcCoord] ?? "";
      if (!rawText || rawText.startsWith("=")) continue;
      rawText.split(delim).map((seg) => seg.trim()).forEach((part, offset) => {
        sheet.cells[buildCellCoordString(i, rect.minCol + offset)] = part;
      });
    }
    closeModal();
    showCommandExecutionToast(t("et.dataTools.textToColumnsDoneToast"));
    onDone();
  };
  body.appendChild(createModalFooterButtons(confirmSplit, closeModal));
}
