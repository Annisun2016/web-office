/**
 * 「自定义编号列表」与「自定义多级编号列表」对话框。
 * 控件对象名与译文依据见 docs/writer-provenance.json 的 MoreBullets 条目。
 */

import { showNativeDialogModal } from "../components/RibbonPopupMenu";
import { escapeHtmlText, openWriterFormDialog } from "../components/WriterFormDialog";
import { t } from "../i18n";
import {
  MAX_START_AT,
  MIN_START_AT,
  NUMBER_STYLE_OPTIONS,
  OUTLINE_LEVEL_COUNT,
  TWIPS_PER_CM,
  cloneOutlineLevels,
  computeOutlineSequence,
  formatCustomNumberedItem,
  isStartAtValid,
  type CustomNumberedSpec,
  type FollowNumberWith,
  type NumberAlignment,
  type NumberStyleId,
  type OutlineLevelSpec
} from "./OutlineNumberingModel";

const CUSTOM_NUMBERED_DIALOG_ID = "wo-customize-numbered-dialog";
const CUSTOM_OUTLINE_DIALOG_ID = "wo-customize-outline-dialog";
const MIN_INDENT_CM = 0;
const MAX_INDENT_CM = 55.87;

function cmFromTw(twips: number): number {
  return Math.round((Math.max(0, twips) / TWIPS_PER_CM) * 100) / 100;
}

function twFromCm(valueCm: number): number {
  return Math.round(valueCm * TWIPS_PER_CM);
}

function isCmValid(valueCm: number): boolean {
  return Number.isFinite(valueCm) && valueCm >= MIN_INDENT_CM && valueCm <= MAX_INDENT_CM;
}

function showValidationError(message: string): false {
  showNativeDialogModal(t("writer.common.appTitle"), `<p>${escapeHtmlText(message)}</p>`);
  return false;
}

function buildSectionTitle(labelKey: string): HTMLElement {
  const heading = document.createElement("div");
  heading.style.cssText = "font-size:12px;font-weight:600;margin:8px 0 4px;color:var(--text-primary,#1f2329);";
  heading.textContent = t(labelKey);
  return heading;
}

function buildLabeledRow(labelText: string, control: HTMLElement, unitText?: string): HTMLLabelElement {
  const row = document.createElement("label");
  row.style.cssText = "display:flex;align-items:center;gap:6px;font-size:12px;margin-bottom:6px;";
  const span = document.createElement("span");
  span.style.cssText = "min-width:104px;color:var(--text-primary,#1f2329);";
  span.textContent = labelText;
  row.append(span, control);
  if (unitText) {
    const unit = document.createElement("span");
    unit.textContent = unitText;
    row.appendChild(unit);
  }
  return row;
}

function buildStyleSelect(objectName: string, initial: NumberStyleId, onChange: (next: NumberStyleId) => void): HTMLSelectElement {
  const select = document.createElement("select");
  select.name = objectName;
  select.dataset.objectName = objectName;
  select.style.cssText = "height:24px;border:1px solid #cbd5e1;border-radius:3px;font-size:12px;flex:1;";
  for (const opt of NUMBER_STYLE_OPTIONS) {
    const option = document.createElement("option");
    option.value = String(opt.id);
    option.textContent = opt.id === 255 ? t("writer.bulletsNumbering.styleNone") : opt.sample;
    if (opt.id === initial) option.selected = true;
    select.appendChild(option);
  }
  select.addEventListener("change", () => onChange(Number(select.value) as NumberStyleId));
  return select;
}

function buildAlignmentSelect(objectName: string, initial: NumberAlignment, onChange: (next: NumberAlignment) => void): HTMLSelectElement {
  const select = document.createElement("select");
  select.name = objectName;
  select.dataset.objectName = objectName;
  select.style.cssText = "height:24px;border:1px solid #cbd5e1;border-radius:3px;font-size:12px;width:110px;";
  const items: ReadonlyArray<[NumberAlignment, string]> = [
    ["left", "writer.bulletsNumbering.alignLeft"],
    ["center", "writer.bulletsNumbering.alignCenter"],
    ["right", "writer.bulletsNumbering.alignRight"]
  ];
  for (const [val, key] of items) {
    const option = document.createElement("option");
    option.value = val;
    option.textContent = t(key);
    if (val === initial) option.selected = true;
    select.appendChild(option);
  }
  select.addEventListener("change", () => onChange(select.value as NumberAlignment));
  return select;
}

function buildCmInput(objectName: string, initialCm: number, onCommit: (valCm: number) => void): HTMLInputElement {
  const input = document.createElement("input");
  input.type = "number";
  input.name = objectName;
  input.dataset.objectName = objectName;
  input.step = "0.01";
  input.min = String(MIN_INDENT_CM);
  input.max = String(MAX_INDENT_CM);
  input.value = initialCm.toFixed(2);
  input.style.cssText = "width:84px;height:24px;border:1px solid #cbd5e1;border-radius:3px;font-size:12px;padding:0 4px;";
  input.addEventListener("input", () => onCommit(Number(input.value)));
  input.addEventListener("change", () => onCommit(Number(input.value)));
  return input;
}

function buildStartAtInput(objectName: string, initialVal: number, onCommit: (val: number) => void): HTMLInputElement {
  const input = document.createElement("input");
  input.type = "number";
  input.name = objectName;
  input.dataset.objectName = objectName;
  input.step = "1";
  input.min = String(MIN_START_AT);
  input.max = String(MAX_START_AT);
  input.value = String(initialVal);
  input.style.cssText = "width:84px;height:24px;border:1px solid #cbd5e1;border-radius:3px;font-size:12px;padding:0 4px;";
  input.addEventListener("input", () => onCommit(Number(input.value)));
  input.addEventListener("change", () => onCommit(Number(input.value)));
  return input;
}

function buildNumberedPreview(spec: CustomNumberedSpec): { box: HTMLElement; refresh: () => void } {
  const box = document.createElement("div");
  box.dataset.objectName = "previewFrame";
  box.style.cssText = "height:84px;border:1px solid #cbd5e1;border-radius:4px;background:#ffffff;padding:8px 10px;display:flex;flex-direction:column;justify-content:center;gap:8px;";
  const refresh = (): void => {
    box.replaceChildren();
    const indentCm = cmFromTw(spec.textIndentTw);
    for (let i = 0; i < 3; i += 1) {
      const line = document.createElement("div");
      line.style.cssText = `display:flex;align-items:center;gap:6px;padding-left:${cmFromTw(spec.alignedAtTw)}cm;`;
      const marker = document.createElement("span");
      marker.textContent = formatCustomNumberedItem(spec, i).trim();
      marker.style.cssText = `min-width:${Math.max(0.4, indentCm)}cm;font-size:12px;text-align:${spec.numberAlignment};`;
      const bar = document.createElement("span");
      bar.style.cssText = "flex:1;height:2px;background:#cbd5e1;";
      line.append(marker, bar);
      box.appendChild(line);
    }
  };
  return { box, refresh };
}

function buildNumberedIndentRows(spec: CustomNumberedSpec, onRefresh: () => void): HTMLElement[] {
  const unit = t("writer.bulletsNumbering.cmUnit");
  const alignSelect = buildAlignmentSelect("numberAlignmentComboBox", spec.numberAlignment, (next) => { spec.numberAlignment = next; onRefresh(); });
  const alignPos = buildCmInput("numberPositionUnitCtrl", cmFromTw(spec.alignedAtTw), (cm) => { spec.alignedAtTw = twFromCm(cm); onRefresh(); });
  const tabPos = buildCmInput("tabPositionUnitCtrl", cmFromTw(spec.tabSpaceTw), (cm) => { spec.tabSpaceTw = twFromCm(cm); });
  const textPos = buildCmInput("textPositionUnitCtrl", cmFromTw(spec.textIndentTw), (cm) => { spec.textIndentTw = twFromCm(cm); onRefresh(); });
  return [
    buildSectionTitle("writer.bulletsNumbering.numberPosition"),
    buildLabeledRow(t("writer.bulletsNumbering.numberPosition"), alignSelect),
    buildLabeledRow(t("writer.bulletsNumbering.alignedAt"), alignPos, unit),
    buildSectionTitle("writer.bulletsNumbering.textPosition"),
    buildLabeledRow(t("writer.bulletsNumbering.tabSpaceAfter"), tabPos, unit),
    buildLabeledRow(t("writer.bulletsNumbering.textIndentAt"), textPos, unit)
  ];
}

function buildNumberedDialogBody(spec: CustomNumberedSpec): HTMLElement {
  const preview = buildNumberedPreview(spec);
  const formatInput = document.createElement("input");
  formatInput.type = "text";
  formatInput.name = "numberFormatEdit";
  formatInput.dataset.objectName = "numberFormatEdit";
  formatInput.value = spec.formatTemplate;
  formatInput.style.cssText = "height:24px;border:1px solid #cbd5e1;border-radius:3px;font-size:12px;flex:1;padding:0 6px;";
  formatInput.addEventListener("input", () => { spec.formatTemplate = formatInput.value; preview.refresh(); });
  const styleSelect = buildStyleSelect("numberStyleComboBox", spec.numberStyle, (next) => {
    spec.numberStyle = next;
    if (next !== 255 && !spec.formatTemplate.includes("%1")) {
      spec.formatTemplate = `%1.${spec.formatTemplate}`;
      formatInput.value = spec.formatTemplate;
    }
    preview.refresh();
  });
  const startSpin = buildStartAtInput("startAtSpinBox", spec.startAt, (val) => { spec.startAt = val; if (isStartAtValid(val)) preview.refresh(); });
  const fontBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("writer.bulletsNumbering.fontButton") });
  fontBtn.dataset.objectName = "fontButton";
  fontBtn.addEventListener("click", () => {
    spec.formatTemplate = spec.formatTemplate || "%1.";
    showValidationError(t("writer.bulletsNumbering.fontButtonAppliedToast"));
  });
  const fmtWrap = Object.assign(document.createElement("div"), { style: "display:flex;gap:6px;flex:1;align-items:center;" });
  fmtWrap.append(formatInput, fontBtn);
  const body = document.createElement("div");
  body.dataset.objectName = "CustomizeNumberedList";
  body.append(
    buildSectionTitle("writer.bulletsNumbering.numberFormatGroup"),
    buildLabeledRow(t("writer.bulletsNumbering.numberFormat"), fmtWrap),
    buildLabeledRow(t("writer.bulletsNumbering.numberStyle"), styleSelect),
    buildLabeledRow(t("writer.bulletsNumbering.startAt"), startSpin),
    ...buildNumberedIndentRows(spec, preview.refresh),
    buildSectionTitle("writer.bulletsNumbering.preview"),
    preview.box
  );
  preview.refresh();
  return body;
}

function validateNumberedSpec(spec: CustomNumberedSpec): boolean {
  if (!isStartAtValid(spec.startAt)) {
    return showValidationError(t("writer.bulletsNumbering.startAtRangeError", { min: MIN_START_AT, max: MAX_START_AT }));
  }
  const cmValues = [cmFromTw(spec.alignedAtTw), cmFromTw(spec.tabSpaceTw), cmFromTw(spec.textIndentTw)];
  if (!cmValues.every((val) => isCmValid(val))) {
    return showValidationError(t("writer.bulletsNumbering.indentRangeError", { min: MIN_INDENT_CM, max: MAX_INDENT_CM }));
  }
  return true;
}

/** 打开「自定义编号列表」对话框。 */
export function openCustomizeNumberedListDialog(initial: CustomNumberedSpec, onConfirmSpec: (next: CustomNumberedSpec) => void): void {
  const working: CustomNumberedSpec = { ...initial };
  openWriterFormDialog({
    title: t("writer.bulletsNumbering.customizeNumberedTitle"),
    dialogId: CUSTOM_NUMBERED_DIALOG_ID,
    body: buildNumberedDialogBody(working),
    widthPx: 440,
    onConfirm: () => {
      if (!validateNumberedSpec(working)) return false;
      onConfirmSpec(working);
      return true;
    }
  });
}

interface OutlineDialogState {
  levels: OutlineLevelSpec[];
  selectedIndex: number;
  isExpanded: boolean;
  rawAlignedCm: number;
  rawIndentCm: number;
  rawStartAt: number;
}

function buildLevelListBox(state: OutlineDialogState, onSelectLevel: (idx: number) => void): { box: HTMLElement; refresh: () => void } {
  const box = document.createElement("div");
  box.dataset.objectName = "lswLevel";
  box.style.cssText = "display:flex;flex-direction:column;gap:2px;width:68px;border:1px solid #cbd5e1;border-radius:4px;padding:4px;background:#ffffff;";
  const buttons: HTMLButtonElement[] = [];
  for (let i = 0; i < OUTLINE_LEVEL_COUNT; i += 1) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.dataset.levelIndex = String(i);
    btn.textContent = String(i + 1);
    btn.style.cssText = "height:20px;border:none;border-radius:3px;font-size:12px;cursor:pointer;text-align:center;";
    btn.addEventListener("click", () => onSelectLevel(i));
    buttons.push(btn);
    box.appendChild(btn);
  }
  const refresh = (): void => {
    buttons.forEach((btn, idx) => {
      const isSelected = idx === state.selectedIndex;
      btn.style.background = isSelected ? "#3662ec" : "transparent";
      btn.style.color = isSelected ? "#ffffff" : "#1f2329";
      btn.style.fontWeight = isSelected ? "600" : "400";
    });
  };
  return { box, refresh };
}

function buildOutlinePreview(state: OutlineDialogState): { box: HTMLElement; refresh: () => void } {
  const box = document.createElement("div");
  box.dataset.objectName = "previewFrame";
  box.style.cssText = "height:124px;border:1px solid #cbd5e1;border-radius:4px;background:#ffffff;padding:6px 10px;display:flex;flex-direction:column;justify-content:space-between;overflow:hidden;";
  const refresh = (): void => {
    box.replaceChildren();
    const seq = computeOutlineSequence(state.levels, [0, 1, 2, 3, 4], false);
    for (let i = 0; i < 5; i += 1) {
      const line = document.createElement("div");
      const isActive = i === state.selectedIndex;
      line.style.cssText = `display:flex;align-items:center;gap:6px;padding-left:${i * 12}px;font-size:11px;font-weight:${isActive ? "700" : "400"};color:${isActive ? "#1d4ed8" : "#334155"};`;
      const marker = document.createElement("span");
      marker.textContent = seq[i];
      const bar = document.createElement("span");
      bar.style.cssText = `flex:1;height:2px;background:${isActive ? "#3662ec" : "#cbd5e1"};`;
      line.append(marker, bar);
      box.appendChild(line);
    }
  };
  return { box, refresh };
}

function buildFollowSelect(onChange: (val: FollowNumberWith) => void): HTMLSelectElement {
  const select = document.createElement("select");
  select.name = "cbxFollow";
  select.dataset.objectName = "cbxFollow";
  select.style.cssText = "height:24px;border:1px solid #cbd5e1;border-radius:3px;font-size:12px;flex:1;";
  const entries: ReadonlyArray<[FollowNumberWith, string]> = [
    ["tab", "writer.bulletsNumbering.followTab"],
    ["space", "writer.bulletsNumbering.followSpace"],
    ["none", "writer.bulletsNumbering.followNothing"]
  ];
  for (const [val, key] of entries) {
    const opt = document.createElement("option");
    opt.value = val;
    opt.textContent = t(key);
    select.appendChild(opt);
  }
  select.addEventListener("change", () => onChange(select.value as FollowNumberWith));
  return select;
}

function buildLinkStyleSelect(onChange: (headingLevel: number) => void): HTMLSelectElement {
  const select = document.createElement("select");
  select.name = "cbxLinkto";
  select.dataset.objectName = "cbxLinkto";
  select.style.cssText = "height:24px;border:1px solid #cbd5e1;border-radius:3px;font-size:12px;flex:1;";
  const noneOpt = document.createElement("option");
  noneOpt.value = "0";
  noneOpt.textContent = t("writer.bulletsNumbering.noStyle");
  select.appendChild(noneOpt);
  for (let lv = 1; lv <= OUTLINE_LEVEL_COUNT; lv += 1) {
    const opt = document.createElement("option");
    opt.value = String(lv);
    opt.textContent = t("writer.bulletsNumbering.headingStyleN", { level: lv });
    select.appendChild(opt);
  }
  select.addEventListener("change", () => onChange(Number(select.value)));
  return select;
}

interface AdvancedPanelRefs {
  container: HTMLElement;
  syncFromLevel: () => void;
}

interface RestartControlRefs {
  row: HTMLElement;
  sync: (selectedIndex: number, spec: OutlineLevelSpec) => void;
}

function buildRestartControls(state: OutlineDialogState, onMutate: () => void): RestartControlRefs {
  const checkbox = Object.assign(document.createElement("input"), { type: "checkbox" });
  checkbox.dataset.objectName = "cbRestarNumbering";
  const select = document.createElement("select");
  select.dataset.objectName = "cbxPrevious";
  select.style.cssText = "height:24px;border:1px solid #cbd5e1;border-radius:3px;font-size:12px;";
  checkbox.addEventListener("change", () => {
    const fallback = Math.max(1, Number(select.value) || state.selectedIndex);
    state.levels[state.selectedIndex].restartAfterLevel = checkbox.checked ? fallback : 0;
    select.disabled = !checkbox.checked;
    onMutate();
  });
  select.addEventListener("change", () => { state.levels[state.selectedIndex].restartAfterLevel = Number(select.value); onMutate(); });
  const row = document.createElement("div");
  row.style.cssText = "display:flex;align-items:center;gap:6px;font-size:12px;";
  const label = document.createElement("label");
  label.style.cssText = "display:inline-flex;align-items:center;gap:6px;";
  label.append(checkbox, document.createTextNode(t("writer.bulletsNumbering.restartNumberingAfter")));
  row.append(label, select);
  const sync = (selectedIndex: number, spec: OutlineLevelSpec): void => {
    select.replaceChildren();
    for (let prev = 1; prev <= selectedIndex; prev += 1) {
      const opt = Object.assign(document.createElement("option"), { value: String(prev), textContent: t("writer.bulletsNumbering.levelItem", { level: prev }) });
      select.appendChild(opt);
    }
    const canRestart = selectedIndex > 0;
    checkbox.disabled = !canRestart;
    checkbox.checked = canRestart && spec.restartAfterLevel > 0;
    select.disabled = !checkbox.checked;
    if (canRestart && spec.restartAfterLevel > 0) select.value = String(spec.restartAfterLevel);
  };
  return { row, sync };
}

function buildOutlineAdvancedPanel(state: OutlineDialogState, onMutate: () => void): AdvancedPanelRefs {
  const container = document.createElement("div");
  container.dataset.objectName = "wtBottom";
  container.style.cssText = "border-top:1px solid #e2e8f0;margin-top:8px;padding-top:8px;";
  const linkSelect = buildLinkStyleSelect((hl) => { state.levels[state.selectedIndex].linkedHeadingLevel = hl; onMutate(); });
  const followSelect = buildFollowSelect((fw) => { state.levels[state.selectedIndex].followWith = fw; onMutate(); });
  const legalCheckbox = Object.assign(document.createElement("input"), { type: "checkbox" });
  legalCheckbox.dataset.objectName = "cbLegalStyle";
  legalCheckbox.addEventListener("change", () => { state.levels[state.selectedIndex].isLegalStyle = legalCheckbox.checked; onMutate(); });
  const legalRow = document.createElement("label");
  legalRow.style.cssText = "display:inline-flex;align-items:center;gap:6px;font-size:12px;margin-bottom:6px;";
  legalRow.append(legalCheckbox, document.createTextNode(t("writer.bulletsNumbering.legalStyleNumbering")));
  const restart = buildRestartControls(state, onMutate);
  container.append(
    buildLabeledRow(t("writer.bulletsNumbering.linkLevelToStyle"), linkSelect),
    buildLabeledRow(t("writer.bulletsNumbering.followNumberWith"), followSelect),
    legalRow,
    restart.row
  );
  const syncFromLevel = (): void => {
    const spec = state.levels[state.selectedIndex];
    linkSelect.value = String(spec.linkedHeadingLevel);
    followSelect.value = spec.followWith;
    legalCheckbox.checked = spec.isLegalStyle;
    legalCheckbox.disabled = state.selectedIndex === 0;
    restart.sync(state.selectedIndex, spec);
  };
  return { container, syncFromLevel };
}

interface FormatEditorRefs {
  section: HTMLElement;
  syncFromLevel: () => void;
}

interface PreLevelSelectRefs {
  select: HTMLSelectElement;
  sync: (selectedIndex: number) => void;
}

function buildPreviousLevelSelect(onPickPrev: (prevLevelNo: number) => void): PreLevelSelectRefs {
  const select = document.createElement("select");
  select.dataset.objectName = "cbxPreLevel";
  select.style.cssText = "height:24px;border:1px solid #cbd5e1;border-radius:3px;font-size:12px;flex:1;";
  select.addEventListener("change", () => {
    const picked = Number(select.value);
    if (picked >= 1) {
      onPickPrev(picked);
      select.value = "0";
    }
  });
  const sync = (selectedIndex: number): void => {
    select.replaceChildren();
    select.appendChild(Object.assign(document.createElement("option"), { value: "0", textContent: "" }));
    for (let prev = 1; prev <= selectedIndex; prev += 1) {
      select.appendChild(Object.assign(document.createElement("option"), { value: String(prev), textContent: t("writer.bulletsNumbering.levelItem", { level: prev }) }));
    }
    select.disabled = selectedIndex === 0;
  };
  return { select, sync };
}

function buildFormatLineEdit(onEdit: (nextVal: string) => void): HTMLInputElement {
  const input = document.createElement("input");
  input.type = "text";
  input.name = "ledNumberFormat";
  input.dataset.objectName = "ledNumberFormat";
  input.style.cssText = "height:24px;border:1px solid #cbd5e1;border-radius:3px;font-size:12px;flex:1;padding:0 6px;";
  input.addEventListener("input", () => onEdit(input.value));
  return input;
}

function composeFormatTopRow(
  levelBox: HTMLElement,
  formatInput: HTMLElement,
  styleSelect: HTMLElement,
  startSpin: HTMLElement,
  preSelect: HTMLElement
): HTMLElement {
  const rightCol = document.createElement("div");
  rightCol.style.cssText = "flex:1;";
  rightCol.append(
    buildLabeledRow(t("writer.bulletsNumbering.numberFormat"), formatInput),
    buildLabeledRow(t("writer.bulletsNumbering.numberStyle"), styleSelect),
    buildLabeledRow(t("writer.bulletsNumbering.startAt"), startSpin),
    buildLabeledRow(t("writer.bulletsNumbering.previousLevelNumber"), preSelect)
  );
  const leftCol = document.createElement("div");
  const lvlCaption = Object.assign(document.createElement("div"), { textContent: t("writer.bulletsNumbering.levelLabel") });
  lvlCaption.style.cssText = "font-size:12px;margin-bottom:4px;";
  leftCol.append(lvlCaption, levelBox);
  const topRow = document.createElement("div");
  topRow.style.cssText = "display:flex;gap:12px;align-items:flex-start;";
  topRow.append(leftCol, rightCol);
  return topRow;
}

function buildOutlineFormatSection(state: OutlineDialogState, onMutate: () => void, onPickLevel: (idx: number) => void): FormatEditorRefs {
  const levelList = buildLevelListBox(state, onPickLevel);
  const formatInput = buildFormatLineEdit((val) => { state.levels[state.selectedIndex].formatTemplate = val; onMutate(); });
  const styleSelect = buildStyleSelect("cbxNumberStyle", 0, (next) => {
    const spec = state.levels[state.selectedIndex];
    spec.numberStyle = next;
    const token = `%${state.selectedIndex + 1}`;
    if (next !== 255 && !spec.formatTemplate.includes(token)) {
      spec.formatTemplate = `${spec.formatTemplate}${token}.`;
      formatInput.value = spec.formatTemplate;
    }
    onMutate();
  });
  const startSpin = buildStartAtInput("sbStartAt", 1, (val) => {
    state.rawStartAt = val;
    if (isStartAtValid(val)) { state.levels[state.selectedIndex].startAt = val; onMutate(); }
  });
  const preSelect = buildPreviousLevelSelect((picked) => {
    const spec = state.levels[state.selectedIndex];
    spec.formatTemplate = `%${picked}.${spec.formatTemplate}`;
    formatInput.value = spec.formatTemplate;
    onMutate();
  });
  const topRow = composeFormatTopRow(levelList.box, formatInput, styleSelect, startSpin, preSelect.select);
  const syncFromLevel = (): void => {
    const spec = state.levels[state.selectedIndex];
    levelList.refresh();
    formatInput.value = spec.formatTemplate;
    styleSelect.value = String(spec.numberStyle);
    startSpin.value = String(spec.startAt);
    state.rawStartAt = spec.startAt;
    preSelect.sync(state.selectedIndex);
  };
  return { section: topRow, syncFromLevel };
}

interface PositionSectionRefs {
  section: HTMLElement;
  syncFromLevel: () => void;
}

function buildOutlinePositionSection(state: OutlineDialogState, onMutate: () => void): PositionSectionRefs {
  const unit = t("writer.bulletsNumbering.cmUnit");
  const applyPos = (alignedCm: number, indentCm: number): void => {
    state.rawAlignedCm = alignedCm;
    state.rawIndentCm = indentCm;
    if (!isCmValid(alignedCm) || !isCmValid(indentCm)) return;
    const spec = state.levels[state.selectedIndex];
    spec.leftIndentTw = twFromCm(indentCm);
    spec.firstLineIndentTw = twFromCm(alignedCm) - spec.leftIndentTw;
    onMutate();
  };
  const alignInput = buildCmInput("ucAlignAt", 0, (cm) => applyPos(cm, state.rawIndentCm));
  const tabInput = buildCmInput("ucTabspace", 0, () => undefined);
  const indentInput = buildCmInput("ucIndent", 0, (cm) => applyPos(state.rawAlignedCm, cm));
  const section = document.createElement("div");
  section.style.cssText = "display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:6px;";
  const numPosCol = document.createElement("div");
  numPosCol.append(buildSectionTitle("writer.bulletsNumbering.numberPosition"), buildLabeledRow(t("writer.bulletsNumbering.alignedAt"), alignInput, unit));
  const txtPosCol = document.createElement("div");
  txtPosCol.append(
    buildSectionTitle("writer.bulletsNumbering.textPosition"),
    buildLabeledRow(t("writer.bulletsNumbering.tabSpaceAfter"), tabInput, unit),
    buildLabeledRow(t("writer.bulletsNumbering.textIndentAt"), indentInput, unit)
  );
  section.append(numPosCol, txtPosCol);
  const syncFromLevel = (): void => {
    const spec = state.levels[state.selectedIndex];
    const alignedCm = cmFromTw(Math.max(0, spec.leftIndentTw + spec.firstLineIndentTw));
    const indentCm = cmFromTw(Math.max(0, spec.leftIndentTw));
    state.rawAlignedCm = alignedCm;
    state.rawIndentCm = indentCm;
    alignInput.value = alignedCm.toFixed(2);
    tabInput.value = indentCm.toFixed(2);
    indentInput.value = indentCm.toFixed(2);
  };
  return { section, syncFromLevel };
}

function buildOutlineDialogBody(state: OutlineDialogState): HTMLElement {
  const preview = buildOutlinePreview(state);
  const advanced = buildOutlineAdvancedPanel(state, () => preview.refresh());
  const position = buildOutlinePositionSection(state, () => preview.refresh());
  let syncAll = (): void => {};
  const format = buildOutlineFormatSection(state, () => preview.refresh(), (idx) => { state.selectedIndex = idx; syncAll(); });
  syncAll = (): void => { format.syncFromLevel(); position.syncFromLevel(); advanced.syncFromLevel(); preview.refresh(); };
  const toggleBtn = document.createElement("button");
  toggleBtn.type = "button";
  toggleBtn.className = "shell-action-pill";
  toggleBtn.dataset.objectName = "btnSwitch";
  const updateToggle = (): void => {
    advanced.container.style.display = state.isExpanded ? "" : "none";
    toggleBtn.textContent = t(state.isExpanded ? "writer.bulletsNumbering.lessButton" : "writer.bulletsNumbering.moreButton");
  };
  toggleBtn.addEventListener("click", () => { state.isExpanded = !state.isExpanded; updateToggle(); });
  const toggleBar = document.createElement("div");
  toggleBar.style.cssText = "display:flex;justify-content:flex-end;margin-top:6px;";
  toggleBar.appendChild(toggleBtn);
  const body = document.createElement("div");
  body.dataset.objectName = "DlgOutlineNumber";
  body.append(
    buildSectionTitle("writer.bulletsNumbering.numberFormatGroup"),
    format.section,
    position.section,
    buildSectionTitle("writer.bulletsNumbering.preview"),
    preview.box,
    toggleBar,
    advanced.container
  );
  updateToggle();
  syncAll();
  return body;
}

function validateOutlineState(state: OutlineDialogState): boolean {
  if (!isStartAtValid(state.rawStartAt)) {
    return showValidationError(t("writer.bulletsNumbering.startAtRangeError", { min: MIN_START_AT, max: MAX_START_AT }));
  }
  if (!isCmValid(state.rawAlignedCm) || !isCmValid(state.rawIndentCm)) {
    return showValidationError(t("writer.bulletsNumbering.indentRangeError", { min: MIN_INDENT_CM, max: MAX_INDENT_CM }));
  }
  return true;
}

/** 打开「自定义多级编号列表」对话框。 */
export function openCustomizeOutlineDialog(
  initialLevels: readonly OutlineLevelSpec[],
  onConfirmLevels: (nextLevels: OutlineLevelSpec[]) => void
): void {
  const state: OutlineDialogState = {
    levels: cloneOutlineLevels(initialLevels),
    selectedIndex: 0,
    isExpanded: true,
    rawAlignedCm: 0,
    rawIndentCm: 0,
    rawStartAt: initialLevels[0]?.startAt ?? 1
  };
  openWriterFormDialog({
    title: t("writer.bulletsNumbering.customizeOutlineTitle"),
    dialogId: CUSTOM_OUTLINE_DIALOG_ID,
    body: buildOutlineDialogBody(state),
    widthPx: 540,
    onConfirm: () => {
      if (!validateOutlineState(state)) return false;
      onConfirmLevels(state.levels);
      return true;
    }
  });
}
