import { t } from "../i18n";
import type {
  FindFormatFilter,
  FindScopeKind,
  FindSearchDirection,
  GoToTargetKind,
  WriterFindOptions
} from "./FindReplaceQueryEngine";

export type FindDialogTabKey = "find" | "replace" | "goto";

export interface FindReplaceDialogHooks {
  options: WriterFindOptions;
  onQueryChanged: (queryText: string) => void;
  onReplaceChanged: (replaceText: string) => void;
  onOptionsChanged: () => void;
  onFindStep: (delta: -1 | 1) => void;
  onReplaceOne: () => void;
  onReplaceAll: () => void;
  onHighlightAll: (shouldClear: boolean) => void;
  onExecuteGoTo: (kind: GoToTargetKind, rawVal: string, direction: -1 | 0 | 1) => void;
  onClose: () => void;
}

export interface FindReplacePanelHandle {
  root: HTMLElement;
  setActiveTab: (tab: FindDialogTabKey) => void;
  setBadgeText: (text: string, modeClass: string) => void;
  syncFromOptions: () => void;
  focusInputForTab: (tab: FindDialogTabKey) => void;
}

const TAB_IDLE_CSS = "padding:6px 12px;border:none;border-bottom:2px solid transparent;background:transparent;font-size:12px;cursor:pointer;color:var(--text-secondary, #64748b);";
const TAB_ACTIVE_CSS = "padding:6px 12px;border:none;border-bottom:2px solid #3662ec;background:var(--surface-bg, #ffffff);font-size:12px;font-weight:600;cursor:pointer;color:var(--text-primary, #1e293b);";
const POPUP_MENU_CSS = "position:absolute;z-index:80;background:var(--surface-bg, #ffffff);color:var(--text-primary, #1e293b);border:1px solid var(--border-color, #cbd5e1);border-radius:4px;box-shadow:0 6px 18px rgba(15,23,42,0.22);padding:4px 0;min-width:168px;display:flex;flex-direction:column;";

const GOTO_TARGET_META: ReadonlyArray<{ kind: GoToTargetKind; labelKey: string; promptKey: string }> = [
  { kind: "page", labelKey: "writer.findReplace.gotoPage", promptKey: "writer.findReplace.enterPage" },
  { kind: "section", labelKey: "writer.findReplace.gotoSection", promptKey: "writer.findReplace.enterSection" },
  { kind: "line", labelKey: "writer.findReplace.gotoLine", promptKey: "writer.findReplace.enterLine" },
  { kind: "bookmark", labelKey: "writer.findReplace.gotoBookmark", promptKey: "writer.findReplace.enterBookmark" },
  { kind: "comment", labelKey: "writer.findReplace.gotoComment", promptKey: "writer.findReplace.enterComment" },
  { kind: "footnote", labelKey: "writer.findReplace.gotoFootnote", promptKey: "writer.findReplace.enterFootnote" },
  { kind: "endnote", labelKey: "writer.findReplace.gotoEndnote", promptKey: "writer.findReplace.enterEndnote" },
  { kind: "field", labelKey: "writer.findReplace.gotoField", promptKey: "writer.findReplace.enterField" },
  { kind: "table", labelKey: "writer.findReplace.gotoTable", promptKey: "writer.findReplace.enterTable" },
  { kind: "graphic", labelKey: "writer.findReplace.gotoGraphic", promptKey: "writer.findReplace.enterGraphic" },
  { kind: "equation", labelKey: "writer.findReplace.gotoEquation", promptKey: "writer.findReplace.enterEquation" },
  { kind: "object", labelKey: "writer.findReplace.gotoObject", promptKey: "writer.findReplace.enterObject" },
  { kind: "heading", labelKey: "writer.findReplace.gotoHeading", promptKey: "writer.findReplace.enterHeading" }
];

function closeInlinePopover(host: HTMLElement): void {
  host.querySelectorAll(".wo-fr-inline-menu").forEach((el) => el.remove());
}

function showInlineActionPopover(
  host: HTMLElement,
  anchorEl: HTMLElement,
  items: ReadonlyArray<{ label: string; onPick: () => void }>
): void {
  closeInlinePopover(host);
  const pop = Object.assign(document.createElement("div"), { className: "wo-fr-inline-menu", style: POPUP_MENU_CSS });
  const hostRect = host.getBoundingClientRect();
  const btnRect = anchorEl.getBoundingClientRect();
  pop.style.left = `${Math.max(8, btnRect.left - hostRect.left)}px`;
  pop.style.top = `${Math.max(24, btnRect.bottom - hostRect.top + 2)}px`;
  items.forEach((item) => {
    const row = Object.assign(document.createElement("button"), { type: "button", className: "wo-popup-item", textContent: item.label });
    row.style.color = "var(--text-primary, #1e293b)";
    row.addEventListener("click", () => {
      closeInlinePopover(host);
      item.onPick();
    });
    pop.appendChild(row);
  });
  host.appendChild(pop);
}

function bindDialogHeaderDrag(barEl: HTMLElement, handleEl: HTMLElement): void {
  handleEl.addEventListener("mousedown", (downEv) => {
    if ((downEv.target as HTMLElement).closest("button")) return;
    downEv.preventDefault();
    const rect = barEl.getBoundingClientRect();
    const offsetX = downEv.clientX - rect.left;
    const offsetY = downEv.clientY - rect.top;
    const onMove = (moveEv: MouseEvent): void => {
      barEl.style.left = `${Math.max(8, Math.min(window.innerWidth - rect.width - 8, moveEv.clientX - offsetX))}px`;
      barEl.style.top = `${Math.max(8, Math.min(window.innerHeight - 120, moveEv.clientY - offsetY))}px`;
      barEl.style.right = "auto";
    };
    const onUp = (): void => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  });
}

function buildAdvancedCheckGrid(opts: WriterFindOptions, onChanged: () => void): { box: HTMLElement; sync: () => void } {
  const box = Object.assign(document.createElement("div"), { style: "display:grid;grid-template-columns:1fr 1fr;gap:4px 10px;padding-top:6px;border-top:1px solid var(--border-color, #cbd5e1);font-size:12px;color:var(--text-primary, #1e293b);" });
  box.dataset.objectName = "gbFindOption";
  const dirSel = Object.assign(document.createElement("select"), { style: "height:22px;border:1px solid var(--border-color, #cbd5e1);border-radius:3px;font-size:12px;margin-left:6px;background:var(--surface-bg, #ffffff);color:var(--text-primary, #1e293b);" });
  dirSel.dataset.objectName = "cbxFindSearch";
  (["all", "down", "up"] as FindSearchDirection[]).forEach((dir) => {
    dirSel.appendChild(Object.assign(document.createElement("option"), { value: dir, textContent: t(`writer.findReplace.dir_${dir}`) }));
  });
  dirSel.value = opts.direction;
  dirSel.addEventListener("change", () => { opts.direction = dirSel.value as FindSearchDirection; onChanged(); });
  const dirWrap = Object.assign(document.createElement("label"), { style: "grid-column:span 2;display:flex;align-items:center;" });
  dirWrap.append(document.createTextNode(t("writer.findReplace.searchDirLabel")), dirSel);
  box.appendChild(dirWrap);

  const pairs: Array<{ obj: string; key: keyof WriterFindOptions; labelKey: string; input?: HTMLInputElement }> = [
    { obj: "cbFindMatchCase", key: "isCaseSensitive", labelKey: "writer.findReplace.optMatchCase" },
    { obj: "cbFindWholeWords", key: "isWholeWord", labelKey: "writer.findReplace.optWholeWords" },
    { obj: "cbFindUseWildcards", key: "isUseWildcards", labelKey: "writer.findReplace.optWildcards" },
    { obj: "cbFindMatchPrefix", key: "isMatchPrefix", labelKey: "writer.findReplace.optPrefix" },
    { obj: "cbFindMatchSuffix", key: "isMatchSuffix", labelKey: "writer.findReplace.optSuffix" },
    { obj: "cbFindMatchhalffull", key: "isMatchHalfFull", labelKey: "writer.findReplace.optHalfFull" },
    { obj: "cbFindIgnorePunct", key: "isIgnorePunct", labelKey: "writer.findReplace.optIgnorePunct" },
    { obj: "cbFindIgnoreSpace", key: "isIgnoreSpace", labelKey: "writer.findReplace.optIgnoreSpace" }
  ];
  for (const item of pairs) {
    const chk = Object.assign(document.createElement("input"), { type: "checkbox", checked: Boolean(opts[item.key]) });
    chk.dataset.objectName = item.obj;
    chk.addEventListener("change", () => {
      (opts[item.key] as boolean) = chk.checked;
      onChanged();
    });
    item.input = chk;
    const lbl = Object.assign(document.createElement("label"), { style: "display:flex;align-items:center;gap:5px;cursor:pointer;" });
    lbl.append(chk, document.createTextNode(t(item.labelKey)));
    box.appendChild(lbl);
  }
  const sync = (): void => {
    dirSel.value = opts.direction;
    pairs.forEach((item) => { if (item.input) item.input.checked = Boolean(opts[item.key]); });
  };
  return { box, sync };
}

function summarizeFormatLabel(fmt: FindFormatFilter): string {
  const parts: string[] = [];
  if (fmt.isBold) parts.push(t("writer.findReplace.fmtBold"));
  if (fmt.isItalic) parts.push(t("writer.findReplace.fmtItalic"));
  if (fmt.isUnderline) parts.push(t("writer.findReplace.fmtUnderline"));
  if (fmt.isHighlight) parts.push(t("writer.findReplace.fmtHighlight"));
  return parts.length > 0 ? `${t("writer.findReplace.formatPrefix")}${parts.join(", ")}` : "";
}

function insertTokenIntoInput(inputEl: HTMLInputElement, token: string, onSync: () => void): void {
  const pos = inputEl.selectionStart ?? inputEl.value.length;
  inputEl.value = `${inputEl.value.slice(0, pos)}${token}${inputEl.value.slice(pos)}`;
  inputEl.dispatchEvent(new Event("input"));
  onSync();
  inputEl.focus();
}

function buildSpecialMenuItems(host: HTMLElement, targetInput: HTMLInputElement, isReplaceField: boolean, onSync: () => void): Array<{ label: string; onPick: () => void }> {
  const items: Array<{ label: string; onPick: () => void }> = [
    { label: t("writer.findReplace.specParaMark"), onPick: () => insertTokenIntoInput(targetInput, "^p", onSync) },
    { label: t("writer.findReplace.specTabChar"), onPick: () => insertTokenIntoInput(targetInput, "^t", onSync) },
    { label: t("writer.findReplace.specAnyChar"), onPick: () => insertTokenIntoInput(targetInput, "^?", onSync) },
    { label: t("writer.findReplace.specAnyDigit"), onPick: () => insertTokenIntoInput(targetInput, "^#", onSync) },
    { label: t("writer.findReplace.specAnyLetter"), onPick: () => insertTokenIntoInput(targetInput, "^$", onSync) }
  ];
  if (isReplaceField) {
    items.unshift(
      { label: t("writer.findReplace.specFindWhat"), onPick: () => insertTokenIntoInput(targetInput, "^&", onSync) },
      { label: t("writer.findReplace.specClipboard"), onPick: () => insertTokenIntoInput(targetInput, "^c", onSync) }
    );
  }
  void host;
  return items;
}

function buildFormatMenuItems(fmt: FindFormatFilter, onUpdated: () => void): Array<{ label: string; onPick: () => void }> {
  const mark = (active: boolean | undefined, key: string): string => `${active ? "✓ " : ""}${t(key)}`;
  return [
    { label: mark(fmt.isBold, "writer.findReplace.fmtBold"), onPick: () => { fmt.isBold = !fmt.isBold; if (!fmt.isBold) delete fmt.isBold; onUpdated(); } },
    { label: mark(fmt.isItalic, "writer.findReplace.fmtItalic"), onPick: () => { fmt.isItalic = !fmt.isItalic; if (!fmt.isItalic) delete fmt.isItalic; onUpdated(); } },
    { label: mark(fmt.isUnderline, "writer.findReplace.fmtUnderline"), onPick: () => { fmt.isUnderline = !fmt.isUnderline; if (!fmt.isUnderline) delete fmt.isUnderline; onUpdated(); } },
    { label: mark(fmt.isHighlight, "writer.findReplace.fmtHighlight"), onPick: () => { fmt.isHighlight = !fmt.isHighlight; if (!fmt.isHighlight) delete fmt.isHighlight; onUpdated(); } },
    { label: t("writer.findReplace.fmtClear"), onPick: () => { delete fmt.isBold; delete fmt.isItalic; delete fmt.isUnderline; delete fmt.isHighlight; onUpdated(); } }
  ];
}

function buildGoToTabPane(hooks: FindReplaceDialogHooks): { pane: HTMLElement; focusGoToInput: () => void } {
  const pane = Object.assign(document.createElement("div"), { style: "display:flex;gap:10px;font-size:12px;color:var(--text-primary, #1e293b);" });
  pane.dataset.objectName = "tab_goto";
  let selectedKind: GoToTargetKind = "page";
  const listBox = Object.assign(document.createElement("select"), { size: 7, style: "width:128px;height:142px;border:1px solid var(--border-color, #cbd5e1);border-radius:3px;font-size:12px;background:var(--surface-bg, #ffffff);color:var(--text-primary, #1e293b);" });
  listBox.dataset.objectName = "lswGotoWhat";
  GOTO_TARGET_META.forEach((meta) => listBox.appendChild(Object.assign(document.createElement("option"), { value: meta.kind, textContent: t(meta.labelKey) })));
  listBox.value = "page";

  const rightCol = Object.assign(document.createElement("div"), { style: "flex:1;display:flex;flex-direction:column;gap:8px;" });
  const promptLbl = Object.assign(document.createElement("div"), { textContent: t("writer.findReplace.enterPage"), style: "font-weight:600;color:var(--text-primary, #1e293b);" });
  const gotoInput = Object.assign(document.createElement("input"), { type: "text", className: "writer-find-input", style: "width:100%;", placeholder: "1 / +1 / -1" });
  gotoInput.dataset.objectName = "edtGotoPage";
  const tipEl = Object.assign(document.createElement("div"), { textContent: t("writer.findReplace.gotoRelativeTip"), style: "font-size:11px;color:var(--text-secondary, #64748b);line-height:1.4;" });
  listBox.addEventListener("change", () => {
    selectedKind = listBox.value as GoToTargetKind;
    const found = GOTO_TARGET_META.find((item) => item.kind === selectedKind);
    if (found) promptLbl.textContent = t(found.promptKey);
  });
  const btnRow = Object.assign(document.createElement("div"), { style: "display:flex;justify-content:flex-end;gap:6px;margin-top:auto;" });
  const prevBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("writer.findReplace.gotoPrevBtn") });
  prevBtn.dataset.objectName = "btnGotoPrevious";
  prevBtn.addEventListener("click", () => hooks.onExecuteGoTo(selectedKind, "", -1));
  const nextBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("writer.findReplace.gotoNextBtn") });
  nextBtn.dataset.objectName = "btnGotoNext";
  nextBtn.addEventListener("click", () => hooks.onExecuteGoTo(selectedKind, "", 1));
  const goBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", style: "background:#3662ec;color:#ffffff;border-color:#3662ec;", textContent: t("writer.findReplace.gotoGoBtn") });
  goBtn.dataset.objectName = "btnGotoGo";
  goBtn.addEventListener("click", () => hooks.onExecuteGoTo(selectedKind, gotoInput.value, 0));
  gotoInput.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") { ev.preventDefault(); hooks.onExecuteGoTo(selectedKind, gotoInput.value, 0); }
    else if (ev.key === "Escape") hooks.onClose();
  });
  btnRow.append(prevBtn, nextBtn, goBtn);
  rightCol.append(promptLbl, gotoInput, tipEl, btnRow);
  pane.append(listBox, rightCol);
  return { pane, focusGoToInput: () => { gotoInput.focus(); gotoInput.select(); } };
}

function makeToolButton(objName: string, labelText: string, onClick: (btn: HTMLButtonElement) => void): HTMLButtonElement {
  const btn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: labelText });
  btn.dataset.objectName = objName;
  btn.addEventListener("mousedown", (ev) => ev.preventDefault());
  btn.addEventListener("click", () => onClick(btn));
  return btn;
}

function buildActionFooterTools(
  barEl: HTMLElement,
  hooks: FindReplaceDialogHooks,
  findInput: HTMLInputElement,
  replaceInput: HTMLInputElement,
  advBox: HTMLElement,
  onSyncLabels: () => void
): HTMLElement {
  let isExpanded = false;
  let lastFocusedField: "find" | "replace" = "find";
  findInput.addEventListener("focus", () => { lastFocusedField = "find"; });
  replaceInput.addEventListener("focus", () => { lastFocusedField = "replace"; });
  const row = Object.assign(document.createElement("div"), { style: "display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-top:8px;" });
  const moreBtn = makeToolButton("btnFindLessMore", t("writer.findReplace.moreBtn"), (btn) => {
    isExpanded = !isExpanded;
    advBox.style.display = isExpanded ? "grid" : "none";
    btn.textContent = t(isExpanded ? "writer.findReplace.lessBtn" : "writer.findReplace.moreBtn");
  });
  const fmtBtn = makeToolButton("btnFindFormat", t("writer.findReplace.formatBtn"), (btn) => {
    const isRep = document.activeElement === replaceInput || lastFocusedField === "replace";
    const targetFmt = isRep ? hooks.options.replaceFormat : hooks.options.findFormat;
    showInlineActionPopover(barEl, btn, buildFormatMenuItems(targetFmt, () => { onSyncLabels(); hooks.onOptionsChanged(); }));
  });
  const specBtn = makeToolButton("btnFindSpecial", t("writer.findReplace.specialBtn"), (btn) => {
    const isReplaceFocus = document.activeElement === replaceInput || lastFocusedField === "replace";
    showInlineActionPopover(barEl, btn, buildSpecialMenuItems(barEl, isReplaceFocus ? replaceInput : findInput, isReplaceFocus, onSyncLabels));
  });
  const hlBtn = makeToolButton("btnFindHighlight", t("writer.findReplace.highlightBtn"), (btn) => {
    showInlineActionPopover(barEl, btn, [
      { label: t("writer.findReplace.highlightAllItem"), onPick: () => hooks.onHighlightAll(false) },
      { label: t("writer.findReplace.highlightClearItem"), onPick: () => hooks.onHighlightAll(true) }
    ]);
  });
  const scopeBtn = makeToolButton("btnFindScope", t("writer.findReplace.scopeBtn"), (btn) => {
    const scopes: FindScopeKind[] = ["main", "selection", "headerFooter"];
    showInlineActionPopover(barEl, btn, scopes.map((sc) => ({
      label: t(`writer.findReplace.scope_${sc}`),
      onPick: () => { hooks.options.scope = sc; hooks.onOptionsChanged(); }
    })));
  });
  row.append(moreBtn, fmtBtn, specBtn, hlBtn, scopeBtn);
  return row;
}

function buildDialogHeaderBar(hooks: FindReplaceDialogHooks, barEl: HTMLElement): { header: HTMLElement; countBadge: HTMLElement } {
  const header = Object.assign(document.createElement("div"), { style: "width:100%;display:flex;justify-content:space-between;align-items:center;padding-bottom:6px;border-bottom:1px solid var(--border-color, #cbd5e1);cursor:move;" });
  const titleEl = Object.assign(document.createElement("strong"), { textContent: t("writer.findReplace.dialogTitle"), style: "font-size:13px;color:var(--text-primary, #1e293b);" });
  const countBadge = Object.assign(document.createElement("span"), { id: "wo-writer-find-badge", className: "writer-find-count-badge", textContent: t("writer.findReplace.idleBadge") });
  const closeBtn = Object.assign(document.createElement("button"), { type: "button", textContent: "×", style: "border:none;background:transparent;font-size:16px;cursor:pointer;color:var(--text-secondary, #64748b);" });
  closeBtn.addEventListener("click", hooks.onClose);
  const headRight = Object.assign(document.createElement("div"), { style: "display:flex;align-items:center;gap:8px;" });
  headRight.append(countBadge, closeBtn);
  header.append(titleEl, headRight);
  bindDialogHeaderDrag(barEl, header);
  return { header, countBadge };
}

function buildFindTabStrip(onSwitchTab: (tab: FindDialogTabKey) => void): { tabBar: HTMLElement; tabBtns: Map<FindDialogTabKey, HTMLButtonElement> } {
  const tabBar = Object.assign(document.createElement("div"), { style: "width:100%;display:flex;border-bottom:1px solid var(--border-color, #cbd5e1);margin:2px 0 6px;" });
  const tabBtns = new Map<FindDialogTabKey, HTMLButtonElement>();
  ([
    { key: "find" as const, obj: "tab_find", text: t("writer.findReplace.tabFind") },
    { key: "replace" as const, obj: "tab_replace", text: t("writer.findReplace.tabReplace") },
    { key: "goto" as const, obj: "tab_goto", text: t("writer.findReplace.tabGoTo") }
  ]).forEach((item) => {
    const btn = Object.assign(document.createElement("button"), { type: "button", textContent: item.text });
    btn.dataset.objectName = item.obj;
    btn.addEventListener("click", () => onSwitchTab(item.key));
    tabBtns.set(item.key, btn);
    tabBar.appendChild(btn);
  });
  return { tabBar, tabBtns };
}

function createFindReplaceInputs(hooks: FindReplaceDialogHooks): {
  findInput: HTMLInputElement;
  replaceInput: HTMLInputElement;
  findFmtHint: HTMLElement;
  repFmtHint: HTMLElement;
  queryRow: HTMLElement;
  replaceRow: HTMLElement;
  syncFmtLabels: () => void;
} {
  const findInput = Object.assign(document.createElement("input"), { id: "wo-writer-find-input", className: "writer-find-input", style: "flex:1;", placeholder: t("writer.findReplace.findPlaceholder"), value: hooks.options.queryText });
  const replaceInput = Object.assign(document.createElement("input"), { id: "wo-writer-replace-input", className: "writer-find-input", style: "flex:1;", placeholder: t("writer.findReplace.replacePlaceholder"), value: hooks.options.replaceText });
  findInput.addEventListener("input", () => hooks.onQueryChanged(findInput.value));
  replaceInput.addEventListener("input", () => hooks.onReplaceChanged(replaceInput.value));
  findInput.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") { ev.preventDefault(); hooks.onFindStep(ev.shiftKey ? -1 : 1); }
    else if (ev.key === "Escape") hooks.onClose();
  });
  const findFmtHint = Object.assign(document.createElement("div"), { style: "font-size:11px;color:#3662ec;display:flex;align-items:center;gap:6px;margin-top:3px;" });
  const repFmtHint = Object.assign(document.createElement("div"), { style: "font-size:11px;color:#3662ec;display:flex;align-items:center;gap:6px;margin-top:3px;" });
  const renderFmtHintRow = (host: HTMLElement, fmt: FindFormatFilter): void => {
    if (typeof host.replaceChildren === "function") host.replaceChildren();
    else host.innerHTML = "";
    const labelText = summarizeFormatLabel(fmt);
    if (!labelText) return;
    host.appendChild(Object.assign(document.createElement("span"), { textContent: labelText }));
    const clearBtn = Object.assign(document.createElement("button"), {
      type: "button",
      textContent: `× ${t("writer.findReplace.fmtClear")}`,
      style: "border:none;background:transparent;color:#ef4444;font-size:11px;cursor:pointer;padding:0 4px;"
    });
    clearBtn.addEventListener("click", () => {
      delete fmt.isBold; delete fmt.isItalic; delete fmt.isUnderline; delete fmt.isHighlight;
      syncFmtLabels();
      hooks.onOptionsChanged();
    });
    host.appendChild(clearBtn);
  };
  const syncFmtLabels = (): void => {
    renderFmtHintRow(findFmtHint, hooks.options.findFormat);
    renderFmtHintRow(repFmtHint, hooks.options.replaceFormat);
  };
  const queryRow = Object.assign(document.createElement("div"), { style: "display:flex;align-items:center;gap:8px;width:100%;" });
  queryRow.append(Object.assign(document.createElement("span"), { textContent: t("writer.findReplace.findWhatLabel"), style: "font-size:12px;min-width:62px;color:var(--text-primary, #1e293b);" }), findInput);
  const replaceRow = Object.assign(document.createElement("div"), { style: "display:flex;align-items:center;gap:8px;width:100%;margin-top:6px;" });
  replaceRow.append(Object.assign(document.createElement("span"), { textContent: t("writer.findReplace.replaceWithLabel"), style: "font-size:12px;min-width:62px;color:var(--text-primary, #1e293b);" }), replaceInput);
  return { findInput, replaceInput, findFmtHint, repFmtHint, queryRow, replaceRow, syncFmtLabels };
}

function buildStepActionRow(hooks: FindReplaceDialogHooks): { stepRow: HTMLElement; repOneBtn: HTMLButtonElement; repAllBtn: HTMLButtonElement } {
  const stepRow = Object.assign(document.createElement("div"), { style: "display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end;margin-top:8px;" });
  const prevBtn = makeToolButton("btnFindLast", t("writer.findReplace.prevMatchTip"), () => hooks.onFindStep(-1));
  const nextBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", style: "background:#3662ec;color:#ffffff;border-color:#3662ec;", textContent: t("writer.findReplace.nextMatchTip") });
  nextBtn.dataset.objectName = "btnFindNext";
  nextBtn.addEventListener("click", () => hooks.onFindStep(1));
  const repOneBtn = makeToolButton("btnReplace", t("writer.findReplace.replaceBtn"), hooks.onReplaceOne);
  const repAllBtn = makeToolButton("btnReplaceAll", t("writer.findReplace.replaceAllBtn"), hooks.onReplaceAll);
  stepRow.append(prevBtn, nextBtn, repOneBtn, repAllBtn);
  return { stepRow, repOneBtn, repAllBtn };
}

export function buildFindReplaceDialogPanel(hooks: FindReplaceDialogHooks): FindReplacePanelHandle {
  const barEl = Object.assign(document.createElement("div"), { id: "wo-writer-find-bar", className: "writer-find-bar", style: "display:none;" });
  barEl.dataset.objectName = "DlgFindReplace";
  const { header, countBadge } = buildDialogHeaderBar(hooks, barEl);
  const fields = createFindReplaceInputs(hooks);
  const actions = buildStepActionRow(hooks);
  const adv = buildAdvancedCheckGrid(hooks.options, hooks.onOptionsChanged);
  adv.box.style.display = "none";
  const findReplaceBody = Object.assign(document.createElement("div"), { style: "width:100%;display:flex;flex-direction:column;" });
  findReplaceBody.append(fields.queryRow, fields.findFmtHint, fields.replaceRow, fields.repFmtHint, actions.stepRow, buildActionFooterTools(barEl, hooks, fields.findInput, fields.replaceInput, adv.box, fields.syncFmtLabels), adv.box);
  const goTo = buildGoToTabPane(hooks);
  goTo.pane.style.width = "100%";
  let currentTab: FindDialogTabKey = "find";
  const tabsRef = buildFindTabStrip((tab) => setActiveTab(tab));
  const setActiveTab = (tab: FindDialogTabKey): void => {
    currentTab = tab;
    closeInlinePopover(barEl);
    tabsRef.tabBtns.forEach((btn, key) => { btn.style.cssText = key === tab ? TAB_ACTIVE_CSS : TAB_IDLE_CSS; });
    findReplaceBody.style.display = tab === "goto" ? "none" : "flex";
    fields.replaceRow.style.display = tab === "replace" ? "flex" : "none";
    fields.repFmtHint.style.display = tab === "replace" ? "block" : "none";
    actions.repOneBtn.style.display = tab === "replace" ? "" : "none";
    actions.repAllBtn.style.display = tab === "replace" ? "" : "none";
    goTo.pane.style.display = tab === "goto" ? "flex" : "none";
  };
  setActiveTab("find");
  barEl.append(header, tabsRef.tabBar, findReplaceBody, goTo.pane);
  return {
    root: barEl,
    setActiveTab,
    setBadgeText: (text, modeClass) => { countBadge.textContent = text; countBadge.className = modeClass; },
    syncFromOptions: () => { fields.findInput.value = hooks.options.queryText; fields.replaceInput.value = hooks.options.replaceText; adv.sync(); fields.syncFmtLabels(); },
    focusInputForTab: (tab) => {
      if (tab === "goto") goTo.focusGoToInput();
      else { if (tab === "replace" && currentTab === "replace") fields.replaceInput.focus(); else fields.findInput.focus(); fields.findInput.select(); }
    }
  };
}
