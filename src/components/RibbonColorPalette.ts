import { isEnglishLocale, t, tRibbonSubItem } from "../i18n";
import type { UiRibbonControl, UiSubmenuItem } from "../types/woBundle";
import { isMoreColorItemId, isSnapColorItemId, openColorDialog, pickScreenColor } from "./ColorDialog";
import { resolveCascadeSubmenuItems, showHoverCascadeSubmenu } from "./RibbonCascadeAndGalleries";

const HIGHLIGHT_15_COLORS = [
  "#ffff00", "#00ff00", "#00ffff", "#ff00ff", "#0000ff",
  "#ff0000", "#000080", "#008080", "#008000", "#800080",
  "#800000", "#808000", "#808080", "#c0c0c0", "#000000"
];

const THEME_COLOR_ROWS: readonly (readonly string[])[] = [
  ["#ffffff", "#000000", "#e7e6e6", "#44546a", "#4472c4", "#ed7d31", "#a5a5a5", "#ffc000", "#5b9bd5", "#70ad47"],
  ["#f2f2f2", "#808080", "#d0cece", "#d6dce4", "#d9e1f2", "#fce4d6", "#ededed", "#fff2cc", "#ddebf7", "#e2efda"],
  ["#d9d9d9", "#595959", "#aeaaaa", "#acb9ca", "#b4c6e7", "#f8cbad", "#dbdbdb", "#ffe699", "#bdd7ee", "#c6e0b4"],
  ["#bfbfbf", "#404040", "#757171", "#8497b0", "#8ea9db", "#f4b084", "#c9c9c9", "#ffd966", "#9bc2e6", "#a9d08e"],
  ["#a6a6a6", "#262626", "#3a3838", "#333f4f", "#305496", "#c65911", "#7b7b7b", "#bf8f00", "#2f75b5", "#548235"],
  ["#808080", "#0d0d0d", "#161616", "#222b35", "#203764", "#833c0c", "#525252", "#806000", "#1f4e78", "#375623"]
];

const STANDARD_10_COLORS = [
  "#c00000", "#ff0000", "#ffc000", "#ffff00", "#92d050",
  "#00b050", "#00b0f0", "#0070c0", "#002060", "#7030a0"
];

const MAX_RECENT_COLORS = 10;
const recentPickedColors: string[] = [];

function recordRecentColor(hexColor: string): void {
  if (!hexColor || hexColor === "transparent") return;
  const normalized = hexColor.toLowerCase();
  const existingIdx = recentPickedColors.indexOf(normalized);
  if (existingIdx >= 0) recentPickedColors.splice(existingIdx, 1);
  recentPickedColors.unshift(normalized);
  if (recentPickedColors.length > MAX_RECENT_COLORS) recentPickedColors.length = MAX_RECENT_COLORS;
}

function createPaletteSectionTitle(titleText: string): HTMLElement {
  const titleEl = document.createElement("div");
  titleEl.className = "wo-color-section-title";
  titleEl.textContent = titleText;
  return titleEl;
}

function createSwatchButton(hexColor: string, onSelectHex: (hex: string) => void): HTMLButtonElement {
  const swatchBtn = document.createElement("button");
  swatchBtn.type = "button";
  swatchBtn.className = "wo-color-swatch";
  swatchBtn.dataset.color = hexColor;
  swatchBtn.style.background = hexColor;
  swatchBtn.title = hexColor;
  swatchBtn.addEventListener("click", () => onSelectHex(hexColor));
  return swatchBtn;
}

function appendSwatchMatrix(
  container: HTMLElement,
  rows: readonly (readonly string[])[],
  columnsCount: number,
  onSelectHex: (hex: string) => void,
  isThemeStack = false
): void {
  const matrixEl = document.createElement("div");
  matrixEl.className = isThemeStack ? "wo-color-matrix is-theme-stack" : "wo-color-matrix";
  matrixEl.style.gridTemplateColumns = `repeat(${columnsCount}, 18px)`;
  for (const rowColors of rows) {
    for (const hexColor of rowColors) {
      matrixEl.appendChild(createSwatchButton(hexColor, onSelectHex));
    }
  }
  container.appendChild(matrixEl);
}

function createQuickActionButton(labelText: string, swatchColor: string, onTrigger: () => void): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "wo-popup-item wo-color-quick-btn";
  const left = document.createElement("span");
  left.className = "wo-popup-item-left";
  const box = document.createElement("span");
  box.className = swatchColor === "transparent" ? "wo-color-quick-box is-transparent" : "wo-color-quick-box";
  if (swatchColor !== "transparent") box.style.background = swatchColor;
  const txt = document.createElement("span");
  txt.textContent = labelText;
  left.append(box, txt);
  btn.appendChild(left);
  btn.addEventListener("click", onTrigger);
  return btn;
}

function appendColorFooterSubitems(
  menu: HTMLElement,
  ctrl: UiRibbonControl,
  onPickFinalColor: (hexColor: string) => void,
  onShowToast: (msg: string) => void,
  onSelectSubItem?: (parentCtrl: UiRibbonControl, subItem: UiSubmenuItem) => void
): void {
  const subs = ctrl.subItems ?? [];
  if (subs.length === 0) return;
  let hasAddedDivider = false;
  const seenLabels = new Set<string>();
  subs.forEach((subItem, idx) => {
    const subId = subItem.id || "";
    const isMoreColor = isMoreColorItemId(subId, ctrl.id);
    const isSnapColor = isSnapColorItemId(subId, ctrl.id);
    if (!isMoreColor && !isSnapColor && !onSelectSubItem) return;
    const localLabel = isEnglishLocale() ? tRibbonSubItem(ctrl.id, subId, idx, subItem.label || subId) : subItem.label || subId;
    if (seenLabels.has(localLabel)) return;
    seenLabels.add(localLabel);
    if (!hasAddedDivider) {
      menu.appendChild(Object.assign(document.createElement("div"), { className: "wo-popup-divider" }));
      hasAddedDivider = true;
    }
    const btn = Object.assign(document.createElement("button"), { type: "button", className: "wo-popup-item" });
    btn.dataset.woSubId = subId;
    btn.appendChild(Object.assign(document.createElement("span"), { className: "wo-popup-item-left", textContent: localLabel }));
    const cascadeItems = resolveCascadeSubmenuItems(ctrl.id, subId);
    if (cascadeItems) {
      btn.classList.add("ribbon-popup-item", "has-submenu");
      btn.addEventListener("mouseenter", () => {
        showHoverCascadeSubmenu(btn, cascadeItems, (picked) => {
          onSelectSubItem?.(ctrl, { id: picked.id, label: picked.label, iconUrl: "", shortcut: "" });
        });
      });
    }
    btn.addEventListener("click", () => {
      if (isMoreColor) openColorDialog({ onApply: onPickFinalColor });
      else if (isSnapColor) pickScreenColor(onPickFinalColor, onShowToast);
      else onSelectSubItem?.(ctrl, { ...subItem, label: localLabel });
    });
    menu.appendChild(btn);
  });
}

function renderHighlightPalette(
  menu: HTMLElement,
  onSelectColor: (hexColor: string) => void
): void {
  appendSwatchMatrix(menu, [
    HIGHLIGHT_15_COLORS.slice(0, 5),
    HIGHLIGHT_15_COLORS.slice(5, 10),
    HIGHLIGHT_15_COLORS.slice(10, 15)
  ], 5, onSelectColor);
  menu.appendChild(Object.assign(document.createElement("div"), { className: "wo-popup-divider" }));
  menu.appendChild(createQuickActionButton(t("shell.palette.noColor"), "transparent", () => onSelectColor("transparent")));
}

/** 根据控件类型渲染突出显示 15 色盘或原版 10×6 主题色+标准色+最近色面板。 */
export function populateStructuredColorPaletteMenu(
  menu: HTMLElement,
  ctrl: UiRibbonControl,
  onPickColor: (ctrl: UiRibbonControl, hexColor: string) => void,
  onClosePopup: () => void,
  onShowToast: (msg: string) => void,
  onSelectSubItem?: (parentCtrl: UiRibbonControl, subItem: UiSubmenuItem) => void
): void {
  const commitHex = (hexColor: string): void => {
    onClosePopup();
    recordRecentColor(hexColor);
    onPickColor(ctrl, hexColor);
  };
  if (/highlightcolor/i.test(ctrl.id)) {
    renderHighlightPalette(menu, commitHex);
    return;
  }
  const isFillTarget = /background|shading|fill/i.test(ctrl.id);
  const topLabel = isFillTarget ? t("shell.palette.noFillColor") : t("shell.palette.autoColor");
  const topColor = isFillTarget ? "transparent" : "#1f2329";
  menu.appendChild(createQuickActionButton(topLabel, topColor, () => commitHex(topColor)));
  menu.appendChild(createPaletteSectionTitle(t("shell.palette.themeColors")));
  appendSwatchMatrix(menu, THEME_COLOR_ROWS, 10, commitHex, true);
  menu.appendChild(createPaletteSectionTitle(t("shell.palette.standardColors")));
  appendSwatchMatrix(menu, [STANDARD_10_COLORS], 10, commitHex);
  if (recentPickedColors.length > 0) {
    menu.appendChild(createPaletteSectionTitle(t("shell.palette.recentColors")));
    appendSwatchMatrix(menu, [recentPickedColors], 10, commitHex);
  }
  appendColorFooterSubitems(menu, ctrl, commitHex, onShowToast, (parentCtrl, sub) => {
    onClosePopup();
    onSelectSubItem?.(parentCtrl, sub);
  });
}
