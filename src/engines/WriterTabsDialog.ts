import { showCommandExecutionToast, showNativeDialogModal } from "../components/RibbonPopupMenu";
import { openWriterFormDialog } from "../components/WriterFormDialog";
import { t } from "../i18n";
import type { TypoTabStop } from "./typo";
import { mutateSelectedBlocksCss, getSelectedBlockElements } from "./WriterSelectionEngine";

export type TabStopAlign = NonNullable<TypoTabStop["align"]>;
export type TabStopLeader = NonNullable<TypoTabStop["leader"]>;

export interface ParsedTabMeasure {
  twips?: number;
  errorKey?: string;
  errorParams?: Record<string, string | number>;
}

const TWIPS_PER_PT = 20;
const TWIPS_PER_CH = 210;
const DEFAULT_TAB_TWIPS = 420;
const DIALOG_WIDTH_PX = 430;
const MIN_STOP_PT = -1538;
const MAX_STOP_PT = 1584;
const MIN_STOP_CH = -150.86;
const MAX_STOP_CH = 150.86;

export function parseTabMeasureInput(rawText: string, isDefaultStop: boolean): ParsedTabMeasure {
  const trimmed = rawText.trim();
  if (!trimmed) return { errorKey: "writer.tabsDialog.errEmpty" };
  const match = trimmed.match(/^(-?\d+(?:\.\d+)?)\s*(pt|磅|ch|字符)?$/i);
  if (!match) return { errorKey: "writer.tabsDialog.errInvalidNumber" };
  const numericVal = Number.parseFloat(match[1]);
  const unitRaw = (match[2] ?? "").toLowerCase();
  const isPointUnit = unitRaw === "pt" || unitRaw === "磅";
  if (isPointUnit) {
    const minPt = isDefaultStop ? 0 : MIN_STOP_PT;
    const maxPt = isDefaultStop ? 1538 : MAX_STOP_PT;
    if (numericVal < minPt || numericVal > maxPt) {
      return { errorKey: "writer.tabsDialog.errRange", errorParams: { min: minPt, max: maxPt, unit: "pt" } };
    }
    return { twips: Math.round(numericVal * TWIPS_PER_PT) };
  }
  const minCh = isDefaultStop ? 0 : MIN_STOP_CH;
  if (numericVal < minCh || numericVal > MAX_STOP_CH) {
    return { errorKey: "writer.tabsDialog.errRange", errorParams: { min: minCh, max: MAX_STOP_CH, unit: "ch" } };
  }
  return { twips: Math.round(numericVal * TWIPS_PER_CH) };
}

export function formatTabTwipsDisplay(posTw: number): string {
  const chVal = Number((posTw / TWIPS_PER_CH).toFixed(2));
  return t("writer.tabsDialog.charUnitValue", { value: chVal });
}

function readBlockTabStops(blockEl: HTMLElement | undefined): TypoTabStop[] {
  const raw = blockEl?.dataset.woTabStops;
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is TypoTabStop => typeof item === "object" && item !== null && typeof (item as TypoTabStop).posTw === "number")
      .map((item) => ({ posTw: item.posTw, align: item.align ?? "left", leader: item.leader ?? "none" }))
      .sort((first, second) => first.posTw - second.posTw);
  } catch (err) {
    console.warn("解析制表位失败:", err);
    return [];
  }
}

interface TabsUiState {
  stops: TypoTabStop[];
  clearedLabels: string[];
  selectedIndex: number;
  currentAlign: TabStopAlign;
  currentLeader: TabStopLeader;
}

interface TabsControlsRef {
  posInput: HTMLInputElement;
  defaultInput: HTMLInputElement;
  listBox: HTMLSelectElement;
  clearedLabelEl: HTMLElement;
  alignRadios: Map<TabStopAlign, HTMLInputElement>;
  leaderRadios: Map<TabStopLeader, HTMLInputElement>;
}

function buildRadioGroupColumn<T extends string>(
  titleText: string,
  groupName: string,
  items: ReadonlyArray<{ objName: string; value: T; label: string }>,
  initialValue: T,
  onSelect: (val: T) => void
): { container: HTMLElement; map: Map<T, HTMLInputElement> } {
  const container = document.createElement("fieldset");
  container.style.cssText = "border:1px solid #dfe3ec;border-radius:4px;padding:6px 8px;margin:0;flex:1;";
  container.appendChild(Object.assign(document.createElement("legend"), { textContent: titleText, style: "font-size:12px;font-weight:600;padding:0 4px;" }));
  const map = new Map<T, HTMLInputElement>();
  for (const item of items) {
    const lbl = Object.assign(document.createElement("label"), { style: "display:flex;align-items:center;gap:6px;font-size:12px;margin:3px 0;cursor:pointer;" });
    const radio = Object.assign(document.createElement("input"), { type: "radio", name: groupName, value: item.value, checked: item.value === initialValue });
    radio.dataset.objectName = item.objName;
    radio.addEventListener("change", () => { if (radio.checked) onSelect(item.value); });
    lbl.append(radio, document.createTextNode(item.label));
    container.appendChild(lbl);
    map.set(item.value, radio);
  }
  return { container, map };
}

function refreshTabsListUi(uiState: TabsUiState, refs: TabsControlsRef): void {
  refs.listBox.innerHTML = "";
  uiState.stops.forEach((stop, idx) => {
    const opt = document.createElement("option");
    opt.value = String(idx);
    opt.textContent = formatTabTwipsDisplay(stop.posTw);
    if (idx === uiState.selectedIndex) opt.selected = true;
    refs.listBox.appendChild(opt);
  });
  refs.clearedLabelEl.textContent = uiState.clearedLabels.length > 0 ? uiState.clearedLabels.join(", ") : "-";
}

function syncFieldsFromSelectedStop(uiState: TabsUiState, refs: TabsControlsRef): void {
  const active = uiState.stops[uiState.selectedIndex];
  if (!active) return;
  refs.posInput.value = String(Number((active.posTw / TWIPS_PER_CH).toFixed(2)));
  uiState.currentAlign = active.align ?? "left";
  uiState.currentLeader = active.leader ?? "none";
  refs.alignRadios.forEach((radio, key) => { radio.checked = key === uiState.currentAlign; });
  refs.leaderRadios.forEach((radio, key) => { radio.checked = key === uiState.currentLeader; });
}

function upsertTabStopFromInput(uiState: TabsUiState, refs: TabsControlsRef, isSilentEmpty: boolean): boolean {
  const raw = refs.posInput.value.trim();
  if (!raw && isSilentEmpty) return true;
  const parsed = parseTabMeasureInput(raw, false);
  if (parsed.errorKey || parsed.twips === undefined) {
    showNativeDialogModal(t("writer.tabsDialog.title"), t(parsed.errorKey ?? "writer.tabsDialog.errInvalidNumber", parsed.errorParams));
    return false;
  }
  const existingIdx = uiState.stops.findIndex((item) => Math.abs(item.posTw - parsed.twips!) < 5);
  const nextStop: TypoTabStop = { posTw: parsed.twips, align: uiState.currentAlign, leader: uiState.currentLeader };
  if (existingIdx >= 0) uiState.stops[existingIdx] = nextStop;
  else uiState.stops.push(nextStop);
  uiState.stops.sort((first, second) => first.posTw - second.posTw);
  uiState.selectedIndex = uiState.stops.findIndex((item) => item.posTw === nextStop.posTw);
  refreshTabsListUi(uiState, refs);
  return true;
}

function createTabsTopSection(pageEl: HTMLElement, uiState: TabsUiState): { topRow: HTMLElement; posInput: HTMLInputElement; defaultInput: HTMLInputElement; listBox: HTMLSelectElement; clearedLabelEl: HTMLElement } {
  const topRow = Object.assign(document.createElement("div"), { style: "display:grid;grid-template-columns:1fr 1fr;gap:8px 12px;" });
  const posInput = Object.assign(document.createElement("input"), { type: "text", value: uiState.stops[0] ? String(Number((uiState.stops[0].posTw / TWIPS_PER_CH).toFixed(2))) : "", style: "width:100%;height:24px;padding:0 6px;border:1px solid #cbd5e1;border-radius:3px;box-sizing:border-box;font-size:12px;" });
  posInput.dataset.objectName = "TabStopPosEdit";
  const defaultTw = Number.parseInt(pageEl.dataset.woDefaultTabStopTw ?? String(DEFAULT_TAB_TWIPS), 10) || DEFAULT_TAB_TWIPS;
  const defaultInput = Object.assign(document.createElement("input"), { type: "text", value: String(Number((defaultTw / TWIPS_PER_CH).toFixed(2))), style: "width:100%;height:24px;padding:0 6px;border:1px solid #cbd5e1;border-radius:3px;box-sizing:border-box;font-size:12px;" });
  defaultInput.dataset.objectName = "DefaultTabStopsEdit";
  const listBox = document.createElement("select");
  listBox.size = 5;
  listBox.dataset.objectName = "TabStopsListBox";
  listBox.style.cssText = "width:100%;height:88px;border:1px solid #cbd5e1;border-radius:3px;font-size:12px;margin-top:4px;";
  const leftCol = document.createElement("div");
  leftCol.append(Object.assign(document.createElement("div"), { textContent: t("writer.tabsDialog.posLabel"), style: "font-size:12px;margin-bottom:3px;" }), posInput, listBox);
  const clearedLabelEl = Object.assign(document.createElement("div"), { textContent: "-", style: "font-size:12px;color:#475569;margin-top:4px;" });
  clearedLabelEl.dataset.objectName = "TabStopsClearedLabel";
  const rightCol = document.createElement("div");
  rightCol.append(Object.assign(document.createElement("div"), { textContent: t("writer.tabsDialog.defaultStopsLabel"), style: "font-size:12px;margin-bottom:3px;" }), defaultInput, Object.assign(document.createElement("div"), { textContent: t("writer.tabsDialog.clearedLabel"), style: "font-size:12px;margin-top:10px;" }), clearedLabelEl);
  topRow.append(leftCol, rightCol);
  return { topRow, posInput, defaultInput, listBox, clearedLabelEl };
}

function createTabsActionButtons(uiState: TabsUiState, refs: TabsControlsRef): HTMLElement {
  const row = Object.assign(document.createElement("div"), { style: "display:flex;gap:8px;margin-top:10px;" });
  const setBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("writer.tabsDialog.setBtn") });
  setBtn.dataset.objectName = "SetButton";
  setBtn.addEventListener("click", () => upsertTabStopFromInput(uiState, refs, false));
  const clearBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("writer.tabsDialog.clearBtn") });
  clearBtn.dataset.objectName = "ClearButton";
  clearBtn.addEventListener("click", () => {
    const idx = refs.listBox.selectedIndex >= 0 ? refs.listBox.selectedIndex : uiState.selectedIndex;
    const removed = idx >= 0 && idx < uiState.stops.length ? uiState.stops.splice(idx, 1)[0] : null;
    if (removed) uiState.clearedLabels.push(formatTabTwipsDisplay(removed.posTw));
    uiState.selectedIndex = Math.min(idx, uiState.stops.length - 1);
    refreshTabsListUi(uiState, refs);
  });
  const clearAllBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("writer.tabsDialog.clearAllBtn") });
  clearAllBtn.dataset.objectName = "ClearAllButton";
  clearAllBtn.addEventListener("click", () => {
    if (uiState.stops.length > 0) uiState.clearedLabels = [t("writer.tabsDialog.allClearedMark")];
    uiState.stops = [];
    uiState.selectedIndex = -1;
    refs.posInput.value = "";
    refreshTabsListUi(uiState, refs);
  });
  row.append(setBtn, clearBtn, clearAllBtn);
  return row;
}

function commitTabsDialogConfirm(
  pageEl: HTMLElement,
  uiState: TabsUiState,
  refs: TabsControlsRef,
  onApply: () => void
): boolean {
  const defParsed = parseTabMeasureInput(refs.defaultInput.value, true);
  if (defParsed.errorKey || defParsed.twips === undefined) {
    showNativeDialogModal(t("writer.tabsDialog.title"), t(defParsed.errorKey ?? "writer.tabsDialog.errInvalidNumber", defParsed.errorParams));
    return false;
  }
  if (!upsertTabStopFromInput(uiState, refs, true)) return false;
  pageEl.dataset.woDefaultTabStopTw = String(Math.max(120, defParsed.twips));
  mutateSelectedBlocksCss(pageEl, (blk) => {
    if (uiState.stops.length > 0) blk.dataset.woTabStops = JSON.stringify(uiState.stops);
    else delete blk.dataset.woTabStops;
  });
  onApply();
  showCommandExecutionToast(t("writer.tabsDialog.appliedToast", { count: uiState.stops.length }));
  return true;
}

export function openWriterTabsDialog(pageEl: HTMLElement, onApply: () => void): void {
  const firstBlock = getSelectedBlockElements(pageEl)[0];
  const initialStops = readBlockTabStops(firstBlock);
  const uiState: TabsUiState = {
    stops: initialStops,
    clearedLabels: [],
    selectedIndex: initialStops.length > 0 ? 0 : -1,
    currentAlign: initialStops[0]?.align ?? "left",
    currentLeader: initialStops[0]?.leader ?? "none"
  };
  const top = createTabsTopSection(pageEl, uiState);
  const alignGrp = buildRadioGroupColumn<TabStopAlign>(t("writer.tabsDialog.alignGroup"), "woTabAlign", [
    { objName: "LeftRadioButton", value: "left", label: t("writer.tabsDialog.alignLeft") },
    { objName: "CenterRadioButton", value: "center", label: t("writer.tabsDialog.alignCenter") },
    { objName: "RightRadioButton", value: "right", label: t("writer.tabsDialog.alignRight") },
    { objName: "DecimalRadioButton", value: "decimal", label: t("writer.tabsDialog.alignDecimal") }
  ], uiState.currentAlign, (val) => { uiState.currentAlign = val; });
  const leaderGrp = buildRadioGroupColumn<TabStopLeader>(t("writer.tabsDialog.leaderGroup"), "woTabLeader", [
    { objName: "NoneRadioButton", value: "none", label: t("writer.tabsDialog.leaderNone") },
    { objName: "DotRadioButton", value: "dotted", label: t("writer.tabsDialog.leaderDot") },
    { objName: "DashedRadioButton", value: "dashed", label: t("writer.tabsDialog.leaderDashed") },
    { objName: "UnderlineRadioButton", value: "solid", label: t("writer.tabsDialog.leaderSolid") },
    { objName: "MiddleDotRadioButton", value: "middleDot", label: t("writer.tabsDialog.leaderMiddleDot") }
  ], uiState.currentLeader, (val) => { uiState.currentLeader = val; });
  const refs: TabsControlsRef = { posInput: top.posInput, defaultInput: top.defaultInput, listBox: top.listBox, clearedLabelEl: top.clearedLabelEl, alignRadios: alignGrp.map, leaderRadios: leaderGrp.map };
  top.listBox.addEventListener("change", () => { uiState.selectedIndex = top.listBox.selectedIndex; syncFieldsFromSelectedStop(uiState, refs); });
  refreshTabsListUi(uiState, refs);
  const midRow = Object.assign(document.createElement("div"), { style: "display:flex;gap:10px;margin-top:10px;" });
  midRow.append(alignGrp.container, leaderGrp.container);
  const body = document.createElement("div");
  body.dataset.objectName = "DlgTabs";
  body.append(top.topRow, midRow, createTabsActionButtons(uiState, refs));
  openWriterFormDialog({
    title: t("writer.tabsDialog.title"),
    dialogId: "wo-tabs-dialog",
    body,
    widthPx: DIALOG_WIDTH_PX,
    onConfirm: () => commitTabsDialogConfirm(pageEl, uiState, refs, onApply)
  });
}
