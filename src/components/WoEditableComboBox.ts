import { t, tRibbonControl } from "../i18n";
import type { UiRibbonControl } from "../types/woBundle";
import {
  CHINESE_FONT_SIZE_LIST,
  FULL_WO_FONT_FAMILIES,
  MAX_ET_FONT_SIZE_PT,
  MAX_WRITER_FONT_SIZE_PT,
  getLocalizedFontSizeOptions,
  validateAndParseFontSizeInput,
  type FontSizeOptionItem
} from "../engines/FontSizeScale";
import { closeActiveRibbonPopup, syncCheckedSubitemIds } from "./RibbonPopupMenu";

export interface RibbonTypographySyncState {
  fontFamily: string;
  fontSizeDisplay: string;
  isBold: boolean;
  isItalic: boolean;
  isUnderline: boolean;
  isStrike?: boolean;
  isSuperscript?: boolean;
  isSubscript?: boolean;
  isEmphasis?: boolean;
  isCharBorder?: boolean;
  isCharShading?: boolean;
  alignment?: "left" | "center" | "right" | "justify" | "distribute";
  verticalAlignment?: "top" | "middle" | "bottom";
  isWrapText?: boolean;
  numFmtKind?: string;
  direction?: "ltr" | "rtl";
  outlineLevel?: number;
  lineSpacingDisplay?: string;
  hasSelection?: boolean;
  activeStyleId?: string;
  activeMarginKey?: string;
  activePaperKey?: string;
  isLandscape?: boolean;
}

const FONT_FAMILY_ATTR = "font-family";
const FONT_SIZE_ATTR = "font-size";
const LINE_SPACING_ATTR = "line-spacing";
const TOC_LEVEL_ATTR = "toc-level";
const NUM_FMT_ATTR = "num-fmt";
const LINE_SPACING_PRESETS = ["1.0", "1.15", "1.5", "2.0", "2.5", "3.0"];
const POPUP_OFFSET_PX = 4;
const POPUP_VIEWPORT_PADDING_PX = 16;
const POPUP_MAX_BOTTOM_MARGIN_PX = 340;
const OUTSIDE_LISTENER_DELAY_MS = 10;

let cachedFontFamily = "";
let cachedFontSizeDisplay = "12";
let cachedLineSpacingDisplay = "1.0";
let cachedTocLevel = 0;
let cachedNumFmtKind = "general";

function resolveInitialFontFamily(): string {
  return cachedFontFamily || t("shell.combo.defaultFontName");
}

function openComboDropdownContainer(anchorEl: HTMLElement, widthPx: number): HTMLElement {
  closeActiveRibbonPopup();
  const rect = anchorEl.getBoundingClientRect();
  const menu = document.createElement("div");
  menu.id = "wo-active-popup-menu";
  menu.className = "wo-popup-menu";
  menu.style.minWidth = `${widthPx}px`;
  menu.style.maxWidth = `${widthPx + 40}px`;
  menu.style.top = `${Math.min(rect.bottom + POPUP_OFFSET_PX, window.innerHeight - POPUP_MAX_BOTTOM_MARGIN_PX)}px`;
  menu.style.left = `${Math.min(rect.left, window.innerWidth - widthPx - POPUP_VIEWPORT_PADDING_PX)}px`;

  const handleOutsideMouseDown = (ev: MouseEvent): void => {
    if (!menu.contains(ev.target as Node)) {
      closeActiveRibbonPopup();
      window.removeEventListener("mousedown", handleOutsideMouseDown);
    }
  };
  window.setTimeout(
    () => window.addEventListener("mousedown", handleOutsideMouseDown),
    OUTSIDE_LISTENER_DELAY_MS
  );
  return menu;
}

function showFontFamilyDropdown(
  wrapperEl: HTMLElement,
  currentValue: string,
  onPickFamily: (familyName: string) => void
): void {
  const menu = openComboDropdownContainer(wrapperEl, 196);
  for (const familyName of FULL_WO_FONT_FAMILIES) {
    const itemBtn = document.createElement("button");
    itemBtn.type = "button";
    const isCurrent = familyName.toLowerCase() === currentValue.trim().toLowerCase();
    itemBtn.className = isCurrent ? "wo-popup-item active" : "wo-popup-item";
    itemBtn.style.fontFamily = `"${familyName}", sans-serif`;
    itemBtn.textContent = familyName;
    itemBtn.addEventListener("mousedown", (ev) => {
      ev.preventDefault();
      closeActiveRibbonPopup();
      onPickFamily(familyName);
    });
    menu.appendChild(itemBtn);
  }
  document.body.appendChild(menu);
}

function createFontSizeOptionButton(
  option: FontSizeOptionItem,
  currentValue: string,
  onPickSize: (labelValue: string) => void
): HTMLButtonElement {
  const itemBtn = document.createElement("button");
  itemBtn.type = "button";
  const isMatched =
    currentValue.trim() === option.label || currentValue.trim() === String(option.ptValue);
  itemBtn.className = isMatched ? "wo-popup-item active" : "wo-popup-item";

  const leftSpan = document.createElement("span");
  leftSpan.textContent = option.label;
  const rightSpan = document.createElement("span");
  rightSpan.className = "wo-popup-shortcut";
  rightSpan.textContent =
    option.label === String(option.ptValue)
      ? `${option.ptValue} pt`
      : t("shell.combo.ptUnit", { pt: option.ptValue });
  itemBtn.append(leftSpan, rightSpan);

  itemBtn.addEventListener("mousedown", (ev) => {
    ev.preventDefault();
    closeActiveRibbonPopup();
    onPickSize(option.label);
  });
  return itemBtn;
}

function showFontSizeDropdown(
  wrapperEl: HTMLElement,
  currentValue: string,
  onPickSize: (sizeLabel: string) => void
): void {
  const menu = openComboDropdownContainer(wrapperEl, 148);
  const hintDiv = document.createElement("div");
  hintDiv.className = "wo-combo-popup-hint";
  hintDiv.textContent = t("shell.combo.fontSizeHint");
  menu.appendChild(hintDiv);

  for (const option of getLocalizedFontSizeOptions()) {
    menu.appendChild(createFontSizeOptionButton(option, currentValue, onPickSize));
  }
  document.body.appendChild(menu);
}

function bindEditableInputCommitEvents(
  inputEl: HTMLInputElement,
  onCommit: (committedText: string) => void
): void {
  let snapshotBeforeFocus = inputEl.value;
  inputEl.addEventListener("focus", () => {
    snapshotBeforeFocus = inputEl.value;
    closeActiveRibbonPopup();
    inputEl.select();
  });
  inputEl.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") {
      ev.preventDefault();
      const nextVal = inputEl.value.trim();
      if (nextVal) {
        onCommit(nextVal);
        snapshotBeforeFocus = inputEl.value.trim();
      }
      inputEl.blur();
    } else if (ev.key === "Escape") {
      inputEl.value = snapshotBeforeFocus;
      inputEl.blur();
    }
  });
  inputEl.addEventListener("blur", () => {
    const nextVal = inputEl.value.trim();
    if (nextVal && nextVal !== snapshotBeforeFocus) {
      onCommit(nextVal);
      snapshotBeforeFocus = inputEl.value.trim();
    } else if (!nextVal) {
      inputEl.value = snapshotBeforeFocus;
    }
  });
}

export function createFontFamilyComboBox(
  ctrl: UiRibbonControl,
  onExecute: (control: UiRibbonControl, payloadValue?: string) => void
): HTMLElement {
  const wrapper = document.createElement("div");
  const localCtrlLabel = tRibbonControl("", ctrl.id, 0, ctrl.label);
  wrapper.className = "ribbon-editable-combo";
  wrapper.dataset.woCtrlId = ctrl.id;
  wrapper.style.width = "136px";
  wrapper.title = t("shell.combo.fontFamilyTitle", { label: localCtrlLabel });

  const inputEl = document.createElement("input");
  inputEl.type = "text";
  inputEl.dataset.woCombo = FONT_FAMILY_ATTR;
  inputEl.className = "ribbon-combo-input";
  inputEl.value = resolveInitialFontFamily();
  inputEl.spellcheck = false;

  const commitFamily = (familyValue: string): void => {
    cachedFontFamily = familyValue;
    inputEl.value = familyValue;
    onExecute(ctrl, familyValue);
  };
  bindEditableInputCommitEvents(inputEl, commitFamily);

  const arrowBtn = document.createElement("button");
  arrowBtn.type = "button";
  arrowBtn.className = "ribbon-combo-arrow";
  arrowBtn.textContent = "▾";
  arrowBtn.addEventListener("mousedown", (ev) => {
    ev.preventDefault();
    showFontFamilyDropdown(wrapper, inputEl.value, commitFamily);
  });

  wrapper.append(inputEl, arrowBtn);
  return wrapper;
}

export function createFontSizeComboBox(
  ctrl: UiRibbonControl,
  onExecute: (control: UiRibbonControl, payloadValue?: string) => void
): HTMLElement {
  const wrapper = document.createElement("div");
  const localCtrlLabel = tRibbonControl("", ctrl.id, 0, ctrl.label);
  wrapper.className = "ribbon-editable-combo";
  wrapper.dataset.woCtrlId = ctrl.id;
  wrapper.style.width = "76px";
  wrapper.title = t("shell.combo.fontSizeTitle", { label: localCtrlLabel });

  const inputEl = document.createElement("input");
  inputEl.type = "text";
  inputEl.dataset.woCombo = FONT_SIZE_ATTR;
  inputEl.className = "ribbon-combo-input";
  inputEl.value = cachedFontSizeDisplay;
  inputEl.spellcheck = false;

  const commitSize = (sizeValue: string): void => {
    const activeMaxPt = typeof document !== "undefined" && document.querySelector(".et-viewport")
      ? MAX_ET_FONT_SIZE_PT
      : MAX_WRITER_FONT_SIZE_PT;
    const check = validateAndParseFontSizeInput(sizeValue, activeMaxPt);
    if (!check.isValid) {
      inputEl.value = cachedFontSizeDisplay;
      onExecute(ctrl, sizeValue);
      return;
    }
    cachedFontSizeDisplay = sizeValue;
    inputEl.value = sizeValue;
    onExecute(ctrl, sizeValue);
  };
  bindEditableInputCommitEvents(inputEl, commitSize);

  const arrowBtn = document.createElement("button");
  arrowBtn.type = "button";
  arrowBtn.className = "ribbon-combo-arrow";
  arrowBtn.textContent = "▾";
  arrowBtn.addEventListener("mousedown", (ev) => {
    ev.preventDefault();
    showFontSizeDropdown(wrapper, inputEl.value, commitSize);
  });

  wrapper.append(inputEl, arrowBtn);
  return wrapper;
}

function showLineSpacingDropdown(
  wrapperEl: HTMLElement,
  currentValue: string,
  onPickValue: (val: string) => void,
  onMoreOptions: () => void
): void {
  const menu = openComboDropdownContainer(wrapperEl, 128);
  for (const preset of LINE_SPACING_PRESETS) {
    const itemBtn = Object.assign(document.createElement("button"), {
      type: "button",
      className: currentValue.trim() === preset ? "wo-popup-item active" : "wo-popup-item",
      textContent: `${preset}x`
    });
    itemBtn.addEventListener("mousedown", (ev) => {
      ev.preventDefault();
      closeActiveRibbonPopup();
      onPickValue(preset);
    });
    menu.appendChild(itemBtn);
  }
  menu.appendChild(Object.assign(document.createElement("div"), { className: "wo-popup-divider" }));
  const moreBtn = Object.assign(document.createElement("button"), {
    type: "button",
    className: "wo-popup-item",
    textContent: t("shell.builtinSubItems.LineSpacingMore")
  });
  moreBtn.addEventListener("mousedown", (ev) => {
    ev.preventDefault();
    closeActiveRibbonPopup();
    onMoreOptions();
  });
  menu.appendChild(moreBtn);
  document.body.appendChild(menu);
}

export function createLineSpacingComboBox(
  ctrl: UiRibbonControl,
  onExecute: (control: UiRibbonControl, payloadValue?: string) => void
): HTMLElement {
  const wrapper = document.createElement("div");
  wrapper.className = "ribbon-editable-combo";
  wrapper.dataset.woCtrlId = ctrl.id;
  wrapper.style.width = "74px";
  wrapper.title = tRibbonControl("", ctrl.id, 0, ctrl.label);

  const inputEl = Object.assign(document.createElement("input"), {
    type: "text",
    className: "ribbon-combo-input",
    value: cachedLineSpacingDisplay,
    spellcheck: false
  });
  inputEl.dataset.woCombo = LINE_SPACING_ATTR;
  const commitSpacing = (rawVal: string): void => {
    cachedLineSpacingDisplay = rawVal;
    inputEl.value = rawVal;
    onExecute(ctrl, rawVal);
  };
  bindEditableInputCommitEvents(inputEl, commitSpacing);

  const arrowBtn = Object.assign(document.createElement("button"), {
    type: "button",
    className: "ribbon-combo-arrow",
    textContent: "▾"
  });
  arrowBtn.addEventListener("mousedown", (ev) => {
    ev.preventDefault();
    showLineSpacingDropdown(wrapper, inputEl.value, commitSpacing, () =>
      onExecute({ ...ctrl, id: "LineSpacingMore" }, "LineSpacingMore")
    );
  });
  wrapper.append(inputEl, arrowBtn);
  return wrapper;
}

export function createTocLevelSelectBox(
  ctrl: UiRibbonControl,
  onExecute: (control: UiRibbonControl, payloadValue?: string) => void
): HTMLElement {
  const wrapper = document.createElement("div");
  wrapper.className = "ribbon-editable-combo";
  wrapper.dataset.woCtrlId = ctrl.id;
  wrapper.style.width = "112px";
  wrapper.title = tRibbonControl("", ctrl.id, 0, ctrl.label);

  const selectEl = Object.assign(document.createElement("select"), { className: "ribbon-combo-input" });
  selectEl.dataset.woCombo = TOC_LEVEL_ATTR;
  const bodyKey = "TOCLevelBody";
  selectEl.appendChild(Object.assign(document.createElement("option"), {
    value: "0",
    textContent: t(`shell.builtinSubItems.${bodyKey}`)
  }));
  for (let level = 1; level <= 9; level += 1) {
    selectEl.appendChild(Object.assign(document.createElement("option"), {
      value: String(level),
      textContent: t(`shell.builtinSubItems.TOCLevel${level}`)
    }));
  }
  selectEl.value = String(cachedTocLevel);
  selectEl.addEventListener("change", () => {
    const levelNum = Number.parseInt(selectEl.value, 10) || 0;
    cachedTocLevel = levelNum;
    const subKey = levelNum === 0 ? "TOCLevelBody" : `TOCLevel${levelNum}`;
    onExecute(ctrl, subKey);
  });
  wrapper.appendChild(selectEl);
  return wrapper;
}

export function createNumberFormatComboBox(
  ctrl: UiRibbonControl,
  onExecute: (control: UiRibbonControl, payloadValue?: string) => void
): HTMLElement {
  const wrapper = document.createElement("div");
  wrapper.className = "ribbon-editable-combo";
  wrapper.dataset.woCtrlId = ctrl.id;
  wrapper.style.width = "108px";
  wrapper.title = tRibbonControl("", ctrl.id, 0, ctrl.label);

  const selectEl = Object.assign(document.createElement("select"), { className: "ribbon-combo-input" });
  selectEl.dataset.woCombo = NUM_FMT_ATTR;
  const options: ReadonlyArray<readonly [string, string]> = [
    ["general", t("shell.combo.numFmt_general")],
    ["number", t("shell.combo.numFmt_number")],
    ["currency", t("shell.combo.numFmt_currency")],
    ["accounting", t("shell.combo.numFmt_accounting")],
    ["comma", t("shell.combo.numFmt_comma")],
    ["percent", t("shell.combo.numFmt_percent")],
    ["scientific", t("shell.combo.numFmt_scientific")],
    ["text", t("shell.combo.numFmt_text")]
  ];
  for (const [valKey, textLabel] of options) {
    selectEl.appendChild(Object.assign(document.createElement("option"), { value: valKey, textContent: textLabel }));
  }
  selectEl.value = cachedNumFmtKind;
  selectEl.addEventListener("change", () => {
    cachedNumFmtKind = selectEl.value;
    onExecute({ ...ctrl, id: `numfmt_${selectEl.value}` }, `numfmt_${selectEl.value}`);
  });
  wrapper.appendChild(selectEl);
  return wrapper;
}

function syncInlineComboInputs(syncState: RibbonTypographySyncState): void {
  document.querySelectorAll<HTMLInputElement>(`input[data-wo-combo="${FONT_FAMILY_ATTR}"]`).forEach((node) => {
    if (document.activeElement !== node) node.value = syncState.fontFamily;
  });
  document.querySelectorAll<HTMLInputElement>(`input[data-wo-combo="${FONT_SIZE_ATTR}"]`).forEach((node) => {
    if (document.activeElement !== node) node.value = syncState.fontSizeDisplay;
  });
  document.querySelectorAll<HTMLInputElement>(`input[data-wo-combo="${LINE_SPACING_ATTR}"]`).forEach((node) => {
    if (document.activeElement !== node) node.value = cachedLineSpacingDisplay;
  });
  document.querySelectorAll<HTMLSelectElement>(`select[data-wo-combo="${TOC_LEVEL_ATTR}"]`).forEach((node) => {
    if (document.activeElement !== node) node.value = String(cachedTocLevel);
  });
  document.querySelectorAll<HTMLSelectElement>(`select[data-wo-combo="${NUM_FMT_ATTR}"]`).forEach((node) => {
    if (document.activeElement !== node) node.value = cachedNumFmtKind;
  });
}

function buildButtonActiveMap(syncState: RibbonTypographySyncState): Record<string, boolean> {
  return {
    bold: syncState.isBold,
    italic: syncState.isItalic,
    underline: syncState.isUnderline,
    strikethought: Boolean(syncState.isStrike),
    strikethrough: Boolean(syncState.isStrike),
    font2: Boolean(syncState.isStrike),
    superscript: Boolean(syncState.isSuperscript),
    font4: Boolean(syncState.isSuperscript),
    subscript: Boolean(syncState.isSubscript),
    emphasismark: Boolean(syncState.isEmphasis),
    characterborder: Boolean(syncState.isCharBorder),
    charactershadingrainbow: Boolean(syncState.isCharShading),
    formatalignleft: syncState.alignment === "left",
    formataligncenter: syncState.alignment === "center",
    formatalignright: syncState.alignment === "right",
    formatalignjustify: syncState.alignment === "justify",
    formataligndistributed: syncState.alignment === "distribute",
    ralignleft: syncState.alignment === "left",
    raligncenter: syncState.alignment === "center",
    ralignright: syncState.alignment === "right",
    ralignjustify: syncState.alignment === "justify",
    raligndistributed: syncState.alignment === "distribute",
    valigntop: syncState.verticalAlignment === "top",
    valigncenter: syncState.verticalAlignment === "middle",
    valignbottom: syncState.verticalAlignment === "bottom",
    recentlinewrap: Boolean(syncState.isWrapText),
    ltrtextdirection: syncState.direction === "ltr",
    rtltextdirection: syncState.direction === "rtl"
  };
}

function resolveFontSizeDisplayPreserveZh(incomingDisplay: string): string {
  const existingParsed = validateAndParseFontSizeInput(cachedFontSizeDisplay, MAX_WRITER_FONT_SIZE_PT);
  const incomingParsed = validateAndParseFontSizeInput(incomingDisplay, MAX_WRITER_FONT_SIZE_PT);
  const isMatchingChineseSize =
    existingParsed.isValid &&
    incomingParsed.isValid &&
    Math.abs(existingParsed.ptValue - incomingParsed.ptValue) < 0.05 &&
    CHINESE_FONT_SIZE_LIST.some((item) => item.label === cachedFontSizeDisplay.trim());
  return isMatchingChineseSize ? cachedFontSizeDisplay : incomingDisplay;
}

const MARGIN_SUBID_BY_KEY: Readonly<Record<string, string>> = {
  normal: "Margin_Normal",
  narrow: "Margin_Narrow",
  moderate: "Margin_Moderate",
  wide: "Margin_Wide",
  official: "Margin_Official",
  lastcustom: "Margin_LastCustom"
};

const PAPER_SUBID_BY_KEY: Readonly<Record<string, string>> = {
  a4: "PageSize_A4",
  a3: "PageSize_A3",
  a5: "PageSize_A5",
  b4: "PageSize_B4",
  b5: "PageSize_B5",
  "16k": "PageSize_16K",
  "32k": "PageSize_32K",
  letter: "PageSize_Letter",
  legal: "PageSize_Legal"
};

function appendPageCheckedSubIds(checkedIds: string[], syncState: RibbonTypographySyncState): void {
  if (syncState.activeMarginKey && MARGIN_SUBID_BY_KEY[syncState.activeMarginKey]) {
    checkedIds.push(MARGIN_SUBID_BY_KEY[syncState.activeMarginKey]);
  }
  if (syncState.activePaperKey && PAPER_SUBID_BY_KEY[syncState.activePaperKey]) {
    checkedIds.push(PAPER_SUBID_BY_KEY[syncState.activePaperKey]);
  }
  if (syncState.isLandscape !== undefined) {
    checkedIds.push(syncState.isLandscape ? "Orientation_Landscape" : "Orientation_Portrait");
  }
}

function syncStyleCardHighlights(activeStyleId: string | undefined): void {
  if (!activeStyleId) return;
  document.querySelectorAll<HTMLElement>(".ribbon-style-card[data-wo-style-id]").forEach((cardEl) => {
    cardEl.classList.toggle("active", cardEl.dataset.woStyleId === activeStyleId);
  });
}

export function syncRibbonTypographyState(syncState: RibbonTypographySyncState): void {
  cachedFontFamily = syncState.fontFamily;
  cachedFontSizeDisplay = resolveFontSizeDisplayPreserveZh(syncState.fontSizeDisplay);
  if (syncState.lineSpacingDisplay !== undefined) cachedLineSpacingDisplay = syncState.lineSpacingDisplay;
  if (syncState.outlineLevel !== undefined) cachedTocLevel = syncState.outlineLevel;
  if (syncState.numFmtKind !== undefined) cachedNumFmtKind = syncState.numFmtKind;
  syncInlineComboInputs({ ...syncState, fontSizeDisplay: cachedFontSizeDisplay });

  const activeMap = buildButtonActiveMap(syncState);
  document.querySelectorAll<HTMLElement>("[data-wo-ctrl-id]").forEach((btnEl) => {
    const ctrlKey = (btnEl.dataset.woCtrlId ?? "").toLowerCase();
    if (ctrlKey in activeMap) btnEl.classList.toggle("active", activeMap[ctrlKey]);
    if (ctrlKey === "cut" || ctrlKey === "copy") {
      const isNoSel = syncState.hasSelection === false;
      btnEl.classList.toggle("is-disabled-visual", isNoSel);
      btnEl.setAttribute("aria-disabled", String(isNoSel));
    }
  });
  syncStyleCardHighlights(syncState.activeStyleId);
  const checkedIds: string[] = [];
  if (syncState.outlineLevel !== undefined) {
    checkedIds.push(syncState.outlineLevel === 0 ? "TOCLevelBody" : `TOCLevel${syncState.outlineLevel}`);
  }
  appendPageCheckedSubIds(checkedIds, syncState);
  syncCheckedSubitemIds(checkedIds);
}

