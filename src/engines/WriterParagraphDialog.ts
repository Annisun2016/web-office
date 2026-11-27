import { showCommandExecutionToast, showNativeDialogModal } from "../components/RibbonPopupMenu";
import { openWriterFormDialog } from "../components/WriterFormDialog";
import { t } from "../i18n";
import {
  applyParagraphDialogStateToBlock,
  createDefaultParagraphState,
  readParagraphDialogState,
  validateParagraphDialogState,
  type ParagraphAlignMode,
  type ParagraphBaselineAlign,
  type ParagraphDialogState,
  type ParagraphLineRule,
  type ParagraphSpaceUnit,
  type ParagraphSpecialIndent
} from "./ParagraphDialogSettings";
import { getSelectedBlockElements, mutateSelectedBlocksCss } from "./WriterSelectionEngine";

export interface ParagraphDialogCallbacks {
  onApply: () => void;
  onOpenTabsDialog: () => void;
  onSaveAsDefault?: (state: ParagraphDialogState) => void;
}

const DIALOG_WIDTH_PX = 560;
const TAB_IDLE_CSS = "padding:6px 14px;border:none;border-bottom:2px solid transparent;background:transparent;font-size:12px;cursor:pointer;color:var(--text-secondary,#475569);";
const TAB_ACTIVE_CSS = "padding:6px 14px;border:none;border-bottom:2px solid #3662ec;background:transparent;font-size:12px;font-weight:600;cursor:pointer;color:#3b82f6;";
const INPUT_CSS = "width:100%;height:24px;padding:0 6px;border:1px solid var(--ribbon-border,#cbd5e1);border-radius:3px;box-sizing:border-box;font-size:12px;margin-top:3px;";
const GROUP_TITLE_CSS = "font-size:12px;font-weight:600;color:var(--text-primary,#1f2329);margin:8px 0 5px;border-bottom:1px solid var(--ribbon-border,#eef0f4);padding-bottom:2px;";

function makeLabelField(captionText: string, controlEl: HTMLElement): HTMLLabelElement {
  const wrap = document.createElement("label");
  wrap.style.cssText = "display:flex;flex-direction:column;font-size:12px;color:var(--text-primary,#1f2329);";
  wrap.append(Object.assign(document.createElement("span"), { textContent: captionText }), controlEl);
  return wrap;
}

function makeSelectCtrl(
  objectName: string,
  options: ReadonlyArray<{ value: string; label: string }>,
  current: string,
  onChangeVal: (val: string) => void
): HTMLSelectElement {
  const select = document.createElement("select");
  select.name = objectName;
  select.dataset.objectName = objectName;
  select.style.cssText = INPUT_CSS;
  for (const item of options) {
    select.appendChild(Object.assign(document.createElement("option"), { value: item.value, textContent: item.label }));
  }
  select.value = current;
  select.addEventListener("change", () => onChangeVal(select.value));
  return select;
}

function makeNumCtrl(
  objectName: string,
  value: number,
  stepVal: string,
  onChangeVal: (numVal: number) => void
): HTMLInputElement {
  const input = document.createElement("input");
  input.type = "number";
  input.name = objectName;
  input.dataset.objectName = objectName;
  input.step = stepVal;
  input.value = String(value);
  input.style.cssText = INPUT_CSS;
  const syncVal = (): void => {
    const parsed = Number.parseFloat(input.value);
    onChangeVal(Number.isFinite(parsed) ? parsed : Number.NaN);
  };
  input.addEventListener("input", syncVal);
  input.addEventListener("change", syncVal);
  return input;
}

function makeCheckCtrl(
  objectName: string,
  labelText: string,
  isChecked: boolean,
  onToggle: (checked: boolean) => void
): HTMLLabelElement {
  const lbl = document.createElement("label");
  lbl.style.cssText = "display:flex;align-items:center;gap:6px;font-size:12px;color:var(--text-primary,#1f2329);cursor:pointer;";
  const chk = Object.assign(document.createElement("input"), { type: "checkbox", checked: isChecked });
  chk.dataset.objectName = objectName;
  chk.addEventListener("change", () => onToggle(chk.checked));
  lbl.append(chk, document.createTextNode(labelText));
  return lbl;
}

function refreshParaPreviews(state: ParagraphDialogState, previewBoxes: HTMLElement[]): void {
  const alignCss = state.alignment === "distribute" ? "justify" : state.alignment;
  const indentEm = state.specialIndent === "firstLine" ? `${Math.min(4, state.specialByCh)}em` : state.specialIndent === "hanging" ? `-${Math.min(4, state.specialByCh)}em` : "0";
  const lineH = state.lineRule === "1.5" ? "1.5" : state.lineRule === "double" ? "2" : state.lineRule === "multiple" ? String(Math.min(3, Math.max(0.7, state.lineValue))) : "1.2";
  for (const box of previewBoxes) {
    box.innerHTML = "";
    const topLine = Object.assign(document.createElement("div"), {
      textContent: t("writer.paragraphDialog.previewContextLine"),
      style: "font-size:10px;color:#94a3b8;white-space:nowrap;overflow:hidden;"
    });
    const samplePara = Object.assign(document.createElement("div"), {
      textContent: t("writer.paragraphDialog.previewSampleLine"),
      style: `font-size:11px;color:#1f2329;text-align:${alignCss};direction:${state.direction};text-indent:${indentEm};padding-left:${Math.min(28, Math.max(0, state.leftIndentCh * 4))}px;line-height:${lineH};margin:4px 0;`
    });
    const bottomLine = Object.assign(document.createElement("div"), {
      textContent: t("writer.paragraphDialog.previewContextLine"),
      style: "font-size:10px;color:#94a3b8;white-space:nowrap;overflow:hidden;"
    });
    box.append(topLine, samplePara, bottomLine);
  }
}

function buildGeneralSection(state: ParagraphDialogState, onPreview: () => void): HTMLElement {
  const wrap = document.createElement("div");
  const outlineOpts = [{ value: "0", label: t("writer.paragraphDialog.outlineBody") }];
  for (let i = 1; i <= 9; i += 1) {
    outlineOpts.push({ value: String(i), label: t("writer.paragraphDialog.outlineLevelN", { level: i }) });
  }
  const topGrid = Object.assign(document.createElement("div"), { style: "display:grid;grid-template-columns:1fr 1fr;gap:8px 12px;" });
  topGrid.append(
    makeLabelField(t("writer.paragraphDialog.alignLabel"), makeSelectCtrl("cbxAlignment", [
      { value: "left", label: t("writer.paragraphDialog.alignLeft") },
      { value: "center", label: t("writer.paragraphDialog.alignCenter") },
      { value: "right", label: t("writer.paragraphDialog.alignRight") },
      { value: "justify", label: t("writer.paragraphDialog.alignJustify") },
      { value: "distribute", label: t("writer.paragraphDialog.alignDistribute") }
    ], state.alignment, (val) => { state.alignment = val as ParagraphAlignMode; onPreview(); })),
    makeLabelField(t("writer.paragraphDialog.outlineLabel"), makeSelectCtrl("cbxOutLineLevel", outlineOpts, String(state.outlineLevel), (val) => {
      state.outlineLevel = Number.parseInt(val, 10) || 0;
    }))
  );
  const dirRow = Object.assign(document.createElement("div"), { style: "display:flex;gap:14px;align-items:center;margin-top:6px;font-size:12px;" });
  const makeDirBtn = (obj: string, dir: "ltr" | "rtl", key: string): HTMLLabelElement => {
    const lbl = Object.assign(document.createElement("label"), { style: "display:flex;align-items:center;gap:4px;cursor:pointer;" });
    const radio = Object.assign(document.createElement("input"), { type: "radio", name: "woParaDir", checked: state.direction === dir });
    radio.dataset.objectName = obj;
    radio.addEventListener("change", () => { state.direction = dir; onPreview(); });
    lbl.append(radio, document.createTextNode(t(key)));
    return lbl;
  };
  dirRow.append(
    Object.assign(document.createElement("span"), { textContent: t("writer.paragraphDialog.directionLabel") }),
    makeDirBtn("rbLeftToRight", "ltr", "writer.paragraphDialog.dirLtr"),
    makeDirBtn("rbRightToLeft", "rtl", "writer.paragraphDialog.dirRtl")
  );
  wrap.append(Object.assign(document.createElement("div"), { textContent: t("writer.paragraphDialog.sectionGeneral"), style: GROUP_TITLE_CSS }), topGrid, dirRow);
  return wrap;
}

function buildIndentSection(state: ParagraphDialogState, onPreview: () => void): HTMLElement {
  const wrap = document.createElement("div");
  const grid = Object.assign(document.createElement("div"), { style: "display:grid;grid-template-columns:1fr 1fr;gap:8px 12px;" });
  const byInput = makeNumCtrl("ucFirstLineIndent", state.specialByCh, "0.5", (val) => {
    state.specialByCh = val;
    onPreview();
  });
  byInput.disabled = state.specialIndent === "none";
  const specialSel = makeSelectCtrl("cbxIndentSpecial", [
    { value: "none", label: t("writer.paragraphDialog.specialNone") },
    { value: "firstLine", label: t("writer.paragraphDialog.specialFirstLine") },
    { value: "hanging", label: t("writer.paragraphDialog.specialHanging") }
  ], state.specialIndent, (val) => {
    state.specialIndent = val as ParagraphSpecialIndent;
    byInput.disabled = val === "none";
    if (val !== "none" && (!Number.isFinite(state.specialByCh) || state.specialByCh === 0)) {
      state.specialByCh = 2;
      byInput.value = "2";
    } else if (val === "none") {
      state.specialByCh = 0;
      byInput.value = "0";
    }
    onPreview();
  });
  grid.append(
    makeLabelField(t("writer.paragraphDialog.beforeText"), makeNumCtrl("ucLeftIndent", state.leftIndentCh, "0.5", (val) => { state.leftIndentCh = val; onPreview(); })),
    makeLabelField(t("writer.paragraphDialog.afterText"), makeNumCtrl("ucRightIndent", state.rightIndentCh, "0.5", (val) => { state.rightIndentCh = val; onPreview(); })),
    makeLabelField(t("writer.paragraphDialog.specialLabel"), specialSel),
    makeLabelField(t("writer.paragraphDialog.specialByLabel"), byInput)
  );
  const autoAdj = makeCheckCtrl("chkAutoAdjustRightIndent", t("writer.paragraphDialog.autoAdjustRightIndent"), state.isAutoAdjustRightIndent, (checked) => { state.isAutoAdjustRightIndent = checked; });
  autoAdj.style.marginTop = "6px";
  wrap.append(Object.assign(document.createElement("div"), { textContent: t("writer.paragraphDialog.sectionIndent"), style: GROUP_TITLE_CSS }), grid, autoAdj);
  return wrap;
}

function makeSpaceRowCtrl(
  objVal: string,
  objUnit: string,
  valNow: number,
  unitNow: ParagraphSpaceUnit,
  onVal: (numVal: number) => void,
  onUnit: (unit: ParagraphSpaceUnit) => void
): HTMLElement {
  const unitOptions = [
    { value: "pt", label: t("writer.paragraphDialog.unitPt") },
    { value: "line", label: t("writer.paragraphDialog.unitLine") },
    { value: "auto", label: t("writer.paragraphDialog.unitAuto") }
  ];
  const row = Object.assign(document.createElement("div"), { style: "display:flex;gap:4px;" });
  const numEl = makeNumCtrl(objVal, valNow, "6", onVal);
  numEl.style.flex = "1";
  const unitEl = makeSelectCtrl(objUnit, unitOptions, unitNow, (str) => onUnit(str as ParagraphSpaceUnit));
  unitEl.style.width = "64px";
  row.append(numEl, unitEl);
  return row;
}

function buildSpacingSection(state: ParagraphDialogState, onPreview: () => void): HTMLElement {
  const wrap = document.createElement("div");
  const grid = Object.assign(document.createElement("div"), { style: "display:grid;grid-template-columns:1fr 1fr;gap:8px 12px;" });
  const atInput = makeNumCtrl("ucLineSpacingAt", state.lineValue, state.lineRule === "multiple" ? "0.25" : "1", (val) => { state.lineValue = val; onPreview(); });
  atInput.disabled = state.lineRule === "single" || state.lineRule === "1.5" || state.lineRule === "double";
  const ruleSel = makeSelectCtrl("cbxLineSpacing", [
    { value: "single", label: t("writer.paragraphDialog.lineSingle") },
    { value: "1.5", label: t("writer.paragraphDialog.line15") },
    { value: "double", label: t("writer.paragraphDialog.lineDouble") },
    { value: "atLeast", label: t("writer.paragraphDialog.lineAtLeast") },
    { value: "exact", label: t("writer.paragraphDialog.lineExact") },
    { value: "multiple", label: t("writer.paragraphDialog.lineMultiple") }
  ], state.lineRule, (val) => {
    state.lineRule = val as ParagraphLineRule;
    atInput.disabled = val === "single" || val === "1.5" || val === "double";
    state.lineValue = val === "exact" || val === "atLeast" ? 12 : val === "1.5" ? 1.5 : val === "double" ? 2 : val === "multiple" ? 3 : 1;
    atInput.value = String(state.lineValue);
    atInput.step = val === "multiple" ? "0.5" : "1";
    onPreview();
  });
  grid.append(
    makeLabelField(t("writer.paragraphDialog.spaceBefore"), makeSpaceRowCtrl("ucSpaceBefore", "ucSpaceBeforeUnit", state.spaceBeforeVal, state.spaceBeforeUnit, (val) => { state.spaceBeforeVal = val; }, (unit) => { state.spaceBeforeUnit = unit; })),
    makeLabelField(t("writer.paragraphDialog.spaceAfter"), makeSpaceRowCtrl("ucSpaceAfter", "ucSpaceAfterUnit", state.spaceAfterVal, state.spaceAfterUnit, (val) => { state.spaceAfterVal = val; }, (unit) => { state.spaceAfterUnit = unit; })),
    makeLabelField(t("writer.paragraphDialog.lineSpacingRule"), ruleSel),
    makeLabelField(t("writer.paragraphDialog.lineSpacingAt"), atInput)
  );
  const snapChk = makeCheckCtrl("cbDisableLineHeightGrid", t("writer.paragraphDialog.snapToGrid"), state.isSnapToGrid, (checked) => { state.isSnapToGrid = checked; });
  snapChk.style.marginTop = "6px";
  wrap.append(Object.assign(document.createElement("div"), { textContent: t("writer.paragraphDialog.sectionSpacing"), style: GROUP_TITLE_CSS }), grid, snapChk);
  return wrap;
}

function buildLinePageBreaksPane(state: ParagraphDialogState, previewEl: HTMLElement): HTMLElement {
  const pane = document.createElement("div");
  pane.dataset.objectName = "tsLineAndPageBreaks";
  const pageChecks = Object.assign(document.createElement("div"), { style: "display:grid;grid-template-columns:1fr 1fr;gap:6px 12px;" });
  pageChecks.append(
    makeCheckCtrl("cbWidowControl", t("writer.paragraphDialog.widowControl"), state.isWidowControl, (checked) => { state.isWidowControl = checked; }),
    makeCheckCtrl("cbKeepWithNext", t("writer.paragraphDialog.keepWithNext"), state.isKeepWithNext, (checked) => { state.isKeepWithNext = checked; }),
    makeCheckCtrl("cbKeepTogether", t("writer.paragraphDialog.keepTogether"), state.isKeepLinesTogether, (checked) => { state.isKeepLinesTogether = checked; }),
    makeCheckCtrl("cbPageBreakBefore", t("writer.paragraphDialog.pageBreakBefore"), state.isPageBreakBefore, (checked) => { state.isPageBreakBefore = checked; })
  );
  const asianChecks = Object.assign(document.createElement("div"), { style: "display:flex;flex-direction:column;gap:5px;" });
  asianChecks.append(
    makeCheckCtrl("cbUseAsianControlFLChar", t("writer.paragraphDialog.asianControl"), state.isAsianControlFLChar, (checked) => { state.isAsianControlFLChar = checked; }),
    makeCheckCtrl("cbWordWrapLatinText", t("writer.paragraphDialog.wordWrapLatin"), state.isWordWrapLatin, (checked) => { state.isWordWrapLatin = checked; }),
    makeCheckCtrl("chkHangingPunctuation", t("writer.paragraphDialog.hangingPunct"), state.isHangingPunctuation, (checked) => { state.isHangingPunctuation = checked; }),
    makeCheckCtrl("chkHalfWidthPunctuationOnTopOfLine", t("writer.paragraphDialog.halfWidthTop"), state.isHalfWidthPunctOnTop, (checked) => { state.isHalfWidthPunctOnTop = checked; }),
    makeCheckCtrl("cbAddSpaceBetweenFarEastAndAlpha", t("writer.paragraphDialog.autoSpaceAlpha"), state.isAutoSpaceAlpha, (checked) => { state.isAutoSpaceAlpha = checked; }),
    makeCheckCtrl("cbAddSpaceBetweenFarEastAndDigit", t("writer.paragraphDialog.autoSpaceDigit"), state.isAutoSpaceDigit, (checked) => { state.isAutoSpaceDigit = checked; })
  );
  const baseAlignSel = makeSelectCtrl("cbxBaselineAlignment", [
    { value: "auto", label: t("writer.paragraphDialog.baseAuto") },
    { value: "top", label: t("writer.paragraphDialog.baseTop") },
    { value: "center", label: t("writer.paragraphDialog.baseCenter") },
    { value: "baseline", label: t("writer.paragraphDialog.baseBaseline") },
    { value: "bottom", label: t("writer.paragraphDialog.baseBottom") }
  ], state.baselineAlignment, (val) => { state.baselineAlignment = val as ParagraphBaselineAlign; });
  pane.append(
    Object.assign(document.createElement("div"), { textContent: t("writer.paragraphDialog.sectionPagination"), style: GROUP_TITLE_CSS }),
    pageChecks,
    Object.assign(document.createElement("div"), { textContent: t("writer.paragraphDialog.sectionAsian"), style: GROUP_TITLE_CSS }),
    asianChecks,
    Object.assign(makeLabelField(t("writer.paragraphDialog.baselineAlign"), baseAlignSel), { style: "margin-top:8px;display:flex;flex-direction:column;font-size:12px;" }),
    Object.assign(previewEl, { style: "height:64px;border:1px solid #cbd5e1;border-radius:4px;background:#ffffff;padding:6px 10px;margin-top:8px;overflow:hidden;" })
  );
  return pane;
}

function buildParagraphActionFooterRow(
  state: ParagraphDialogState,
  callbacks: ParagraphDialogCallbacks
): HTMLElement {
  const row = Object.assign(document.createElement("div"), { style: "display:flex;gap:8px;margin-top:10px;" });
  const tabsBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("writer.paragraphDialog.tabsBtn") });
  tabsBtn.dataset.objectName = "bnTab";
  tabsBtn.addEventListener("click", () => callbacks.onOpenTabsDialog());
  const defaultBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("writer.paragraphDialog.setDefaultBtn") });
  defaultBtn.dataset.objectName = "bnSetAsDef";
  defaultBtn.addEventListener("click", () => {
    const issue = validateParagraphDialogState(state);
    if (issue) {
      showNativeDialogModal(t("writer.paragraphDialog.title"), t(issue.key, issue.params));
      return;
    }
    callbacks.onSaveAsDefault?.({ ...state });
    showCommandExecutionToast(t("writer.paragraphDialog.savedDefaultToast"));
  });
  row.append(tabsBtn, defaultBtn);
  return row;
}

function buildParagraphDialogTabs(indentsPane: HTMLElement, breaksPane: HTMLElement): HTMLElement {
  const tabBar = Object.assign(document.createElement("div"), { style: "display:flex;border-bottom:1px solid var(--border-color,#dfe3ec);margin:-6px -16px 8px;padding:0 12px;background:var(--surface-subtle,transparent);" });
  const tabBtn1 = Object.assign(document.createElement("button"), { type: "button", textContent: t("writer.paragraphDialog.tabIndentsSpacing") });
  const tabBtn2 = Object.assign(document.createElement("button"), { type: "button", textContent: t("writer.paragraphDialog.tabLinePageBreaks") });
  const switchTab = (tabIndex: 0 | 1): void => {
    tabBtn1.style.cssText = tabIndex === 0 ? TAB_ACTIVE_CSS : TAB_IDLE_CSS;
    tabBtn2.style.cssText = tabIndex === 1 ? TAB_ACTIVE_CSS : TAB_IDLE_CSS;
    indentsPane.style.display = tabIndex === 0 ? "block" : "none";
    breaksPane.style.display = tabIndex === 1 ? "block" : "none";
  };
  tabBtn1.addEventListener("click", () => switchTab(0));
  tabBtn2.addEventListener("click", () => switchTab(1));
  tabBar.append(tabBtn1, tabBtn2);
  switchTab(0);
  return tabBar;
}

export function openWriterParagraphDialog(
  pageEl: HTMLElement,
  callbacks: ParagraphDialogCallbacks
): void {
  const sampleBlock = getSelectedBlockElements(pageEl)[0];
  const state: ParagraphDialogState = sampleBlock ? readParagraphDialogState(sampleBlock) : createDefaultParagraphState();
  const preview0 = Object.assign(document.createElement("div"), { style: "height:64px;border:1px solid #cbd5e1;border-radius:4px;background:#ffffff;padding:6px 10px;margin-top:8px;overflow:hidden;" });
  preview0.dataset.objectName = "scPreView0";
  const preview1 = document.createElement("div");
  preview1.dataset.objectName = "scPreView1";
  const onPreview = (): void => refreshParaPreviews(state, [preview0, preview1]);
  const indentsPane = Object.assign(document.createElement("div"), {});
  indentsPane.dataset.objectName = "tsIndentsAndSpacing";
  indentsPane.append(buildGeneralSection(state, onPreview), buildIndentSection(state, onPreview), buildSpacingSection(state, onPreview), preview0);
  const breaksPane = buildLinePageBreaksPane(state, preview1);
  onPreview();
  const body = document.createElement("div");
  body.dataset.objectName = "DlgParagraph";
  body.append(buildParagraphDialogTabs(indentsPane, breaksPane), indentsPane, breaksPane, buildParagraphActionFooterRow(state, callbacks));
  openWriterFormDialog({
    title: t("writer.paragraphDialog.title"),
    dialogId: "wo-paragraph-dialog",
    body,
    widthPx: DIALOG_WIDTH_PX,
    onConfirm: () => {
      const issue = validateParagraphDialogState(state);
      if (issue) {
        showNativeDialogModal(t("writer.paragraphDialog.title"), t(issue.key, issue.params));
        return false;
      }
      mutateSelectedBlocksCss(pageEl, (blk) => applyParagraphDialogStateToBlock(blk, state));
      callbacks.onApply();
      showCommandExecutionToast(t("writer.paragraphDialog.appliedToast"));
      return true;
    }
  });
}
