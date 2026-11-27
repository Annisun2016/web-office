/**
 * Ribbon 悬浮三级级联子菜单 + 8 个可视化画廊网格组件：
 * - Home_Arrange / CharacterScalingNumber / Numbering_Level / BackGround 级联子菜单
 * - DocerBullets（4×2 网格）、Numbering（5×2 网格）、FontEffects、WaterMarkMenuInInsertTab、
 *   InsertTableOfContentsPage、PageLayout_CoverPageInsert、ThemeColors/ThemeFonts/ThemeEffects、PageLayout_InsertPageNumbers
 */

import { t } from "../i18n";
import type { UiRibbonControl } from "../types/woBundle";
import { CHARACTER_SCALE_OPTIONS } from "../engines/AsianLayoutModel";
import { PAGE_NUMBER_POSITIONS } from "../engines/PageNumberFormat";
import { isAutoNumberingEnabled } from "../engines/WriterAutoCorrectAndFields";
import {
  COVER_PAGE_PRESETS,
  THEME_COLOR_PRESETS,
  THEME_EFFECT_PRESETS,
  THEME_FONT_PRESETS
} from "../engines/WriterCoverAndThemeDialogs";

export interface CascadeSubItem {
  id: string;
  label: string;
}

const CASCADE_ITEM_SPECS: Readonly<Record<string, ReadonlyArray<{ id: string; key: string }>>> = {
  Home_Wrapping: [
    { id: "WrappingInLineWithText", key: "writer.selectionAndArrange.wrapInLine" },
    { id: "WrappingSquare", key: "writer.selectionAndArrange.wrapSquare" },
    { id: "WrappingTight", key: "writer.selectionAndArrange.wrapTight" },
    { id: "WrappingBehindText", key: "writer.selectionAndArrange.wrapBehind" },
    { id: "WrappingInFrontOfText", key: "writer.selectionAndArrange.wrapInFront" },
    { id: "WrappingTopAndBottom", key: "writer.selectionAndArrange.wrapTopBottom" },
    { id: "WrappingThrough", key: "writer.selectionAndArrange.wrapThrough" }
  ],
  Home_Align: [
    { id: "DrawAlignLeft", key: "writer.selectionAndArrange.alignLeft" },
    { id: "DrawAlignCenter", key: "writer.selectionAndArrange.alignCenter" },
    { id: "DrawAlignRight", key: "writer.selectionAndArrange.alignRight" },
    { id: "DrawAlignTop", key: "writer.selectionAndArrange.alignTop" },
    { id: "DrawAlignMiddle", key: "writer.selectionAndArrange.alignMiddle" },
    { id: "DrawAlignBottom", key: "writer.selectionAndArrange.alignBottom" },
    { id: "DistributeHorizontally", key: "writer.selectionAndArrange.distributeHorz" },
    { id: "DistributeVertically", key: "writer.selectionAndArrange.distributeVert" },
    { id: "AlignmentControl", key: "writer.selectionAndArrange.toggleAlignRef" }
  ],
  Home_Rotate: [
    { id: "RotateRight", key: "shell.builtinSubItems.RotateRightPopup" },
    { id: "RotateLeft", key: "shell.builtinSubItems.RotateLeftPopup" },
    { id: "FlipVertical", key: "shell.builtinSubItems.FlipVerticalPopup" },
    { id: "FlipHorizontal", key: "shell.builtinSubItems.FlipHorizontalPopup" },
    { id: "FreeRotate", key: "writer.selectionAndArrange.freeRotateOption" }
  ],
  Home_BringForward: [
    { id: "RbBringForwardInToolBar", key: "writer.selectionAndArrange.bringForward" },
    { id: "RbBringToFrontInToolBar", key: "writer.selectionAndArrange.bringToFront" },
    { id: "RbBringInFrontOfText", key: "writer.selectionAndArrange.bringInFrontOfText" }
  ],
  Home_SendBackward: [
    { id: "RbSendBackwardInToolBar", key: "writer.selectionAndArrange.sendBackward" },
    { id: "RbSendToBackInToolBar", key: "writer.selectionAndArrange.sendToBack" },
    { id: "RbSendBehindText", key: "writer.selectionAndArrange.sendBehindText" }
  ]
};

const EXTRA_CASCADE_SPECS: Readonly<Record<string, ReadonlyArray<{ id: string; key: string }>>> = {
  RB_FormsToolbox: [
    { id: "FormTextField", key: "writer.galleries.formTextField" },
    { id: "FormCheckboxField", key: "writer.galleries.formCheckboxField" },
    { id: "FormDropdownField", key: "writer.galleries.formDropdownField" },
    { id: "FormFieldShading", key: "writer.galleries.formFieldShading" },
    { id: "FormResetFields", key: "writer.galleries.formResetFields" }
  ],
  AutoText: [
    { id: "AutoText_PageXOfY", key: "writer.galleries.autoTextPageXOfY" },
    { id: "AutoText_Confidential", key: "writer.galleries.autoTextConfidential" },
    { id: "SaveSelectionToAutoTextGallery", key: "writer.galleries.autoTextSaveSelection" }
  ],
  ReviewPane: [
    { id: "VerticalReviewPane", key: "writer.galleries.reviewPaneVertical" },
    { id: "HorizontalReviewPane", key: "writer.galleries.reviewPaneHorizontal" }
  ],
  ReviewersMenu: [{ id: "AllReviewers", key: "writer.galleries.reviewersAll" }],
  UsingBalloons: [
    { id: "ShowAllRevisionsInBalloons", key: "writer.galleries.balloonsAll" },
    { id: "ShowAllRevisionsInline", key: "writer.galleries.balloonsInline" },
    { id: "ShowOnlyCommentsAndFormattingInBalloons", key: "writer.galleries.balloonsCommentsOnly" }
  ]
};

function resolveThemeCascadeItems(subId: string): CascadeSubItem[] | null {
  if (subId === "ThemeColors" || subId === "ThemeColorsInPageLayout") {
    return [
      ...THEME_COLOR_PRESETS.map((scheme) => ({ id: `ThemeColorPreset_${scheme.id}`, label: t(scheme.nameKey) })),
      { id: "CusThemeColors", label: t("writer.coverTheme.customColorBtn") }
    ];
  }
  if (subId === "ThemeFonts" || subId === "ThemeFontsInPageLayout") {
    return [
      ...THEME_FONT_PRESETS.map((preset) => ({ id: `ThemeFontPreset_${preset.id}`, label: t(preset.labelKey) })),
      { id: "CusThemeFonts", label: t("writer.coverTheme.customFontsBtn") }
    ];
  }
  if (subId === "ThemeEffects" || subId === "ThemeEffectsInPageLayout") {
    return THEME_EFFECT_PRESETS.map((preset) => ({ id: `ThemeEffectPreset_${preset.id}`, label: t(preset.labelKey) }));
  }
  return null;
}

const ARRANGE_SUBMENU_ALIAS_SPECS: Readonly<Record<string, string>> = {
  AlignMenuInHomeTab: "Home_Align",
  RotateMenuInHomeTab: "Home_Rotate",
  BringForwardMenuInHomeTab: "Home_BringForward",
  SendBackwardMenuInHomeTab: "Home_SendBackward",
  OrderObjectMenuInHomeTab: "Home_BringForward"
};

/** 返回指定父命令项的三级级联菜单条目（null 表示无三级面板）。 */
export function resolveCascadeSubmenuItems(parentCtrlId: string, subId: string): CascadeSubItem[] | null {
  const arrangeSpecKey = CASCADE_ITEM_SPECS[subId] ? subId : ARRANGE_SUBMENU_ALIAS_SPECS[subId];
  const isArrangeParent = parentCtrlId === "Home_Arrange" || parentCtrlId === "ArrangeInHomeTab";
  if ((isArrangeParent || Boolean(ARRANGE_SUBMENU_ALIAS_SPECS[subId])) && arrangeSpecKey) {
    return CASCADE_ITEM_SPECS[arrangeSpecKey].map((item) => ({ id: item.id, label: t(item.key) }));
  }
  if (EXTRA_CASCADE_SPECS[subId]) {
    return EXTRA_CASCADE_SPECS[subId].map((item) => ({ id: item.id, label: t(item.key) }));
  }
  const themeItems = resolveThemeCascadeItems(subId);
  if (themeItems) return themeItems;
  if (subId === "CharacterScalingNumber" || subId === "m_CharacterScaling") {
    return [
      ...CHARACTER_SCALE_OPTIONS.map((pct) => ({ id: `CharacterScaling_${pct}`, label: `${pct}%` })),
      { id: "CharacterScalingMore", label: t("writer.asianLayout.scalingMore") }
    ];
  }
  if (subId === "ChangeListLevel") {
    return Array.from({ length: 9 }, (_item, idx) => ({
      id: `ChangeListLevel_${idx + 1}`,
      label: t("writer.bulletsNumbering.listLevelItem", { level: idx + 1 })
    }));
  }
  if (subId === "OtherBackGroundInPageLayoutTab") {
    return [{ id: "FillEffectsPageBg", label: t("writer.fillEffectsDlg.title") }];
  }
  return null;
}

export function clearActiveCascadeSubmenus(): void {
  if (typeof document === "undefined") return;
  document.querySelectorAll(".wo-cascade-submenu").forEach((el) => el.remove());
}

/** 在一级菜单项右侧悬浮弹出三级命令列表。 */
export function showHoverCascadeSubmenu(
  rowBtn: HTMLElement,
  items: readonly CascadeSubItem[],
  onPick: (item: CascadeSubItem) => void
): void {
  clearActiveCascadeSubmenus();
  const rect = rowBtn.getBoundingClientRect();
  const box = document.createElement("div");
  box.className = "wo-cascade-submenu";
  box.style.left = `${Math.min(rect.right - 2, window.innerWidth - 200)}px`;
  box.style.top = `${Math.min(rect.top, window.innerHeight - 280)}px`;
  box.addEventListener("mousedown", (ev) => ev.preventDefault());
  for (const item of items) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "wo-popup-item";
    btn.dataset.woSubId = item.id;
    btn.textContent = item.label;
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      clearActiveCascadeSubmenus();
      onPick(item);
    });
    box.appendChild(btn);
  }
  document.body.appendChild(box);
}

export type RibbonExecuteHandler = (ctrl: UiRibbonControl, payloadValue?: string) => void;

function createGalleryPopupShell(anchorEl: HTMLElement, widthPx: number): HTMLDivElement {
  document.getElementById("wo-active-popup-menu")?.remove();
  clearActiveCascadeSubmenus();
  const anchorRect = anchorEl.getBoundingClientRect();
  const menu = document.createElement("div");
  menu.id = "wo-active-popup-menu";
  menu.className = "wo-popup-menu";
  menu.style.maxWidth = `${widthPx}px`;
  menu.style.minWidth = `${widthPx}px`;
  menu.style.top = `${Math.min(anchorRect.bottom + 4, window.innerHeight - 360)}px`;
  menu.style.left = `${Math.min(anchorRect.left, window.innerWidth - widthPx - 16)}px`;
  menu.addEventListener("mousedown", (ev) => ev.preventDefault());
  const dismiss = (ev: MouseEvent): void => {
    const target = ev.target as Node;
    if (!menu.contains(target) && !(target instanceof Element && target.closest(".wo-cascade-submenu"))) {
      menu.remove();
      clearActiveCascadeSubmenus();
      window.removeEventListener("mousedown", dismiss);
    }
  };
  window.setTimeout(() => window.addEventListener("mousedown", dismiss), 0);
  return menu;
}

function appendGalleryFooterButton(
  menu: HTMLElement,
  ctrl: UiRibbonControl,
  subId: string,
  label: string,
  onExecute: RibbonExecuteHandler,
  cascadeItems?: readonly CascadeSubItem[]
): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = cascadeItems ? "wo-popup-item ribbon-popup-item has-submenu" : "wo-popup-item";
  btn.dataset.woSubId = subId;
  btn.textContent = label;
  if (cascadeItems) {
    btn.addEventListener("mouseenter", () => {
      showHoverCascadeSubmenu(btn, cascadeItems, (sub) => {
        menu.remove();
        onExecute({ ...ctrl, id: sub.id, label: sub.label }, `${sub.id}|${sub.label}`);
      });
    });
  }
  btn.addEventListener("click", () => {
    menu.remove();
    clearActiveCascadeSubmenus();
    onExecute({ ...ctrl, id: subId, label }, `${subId}|${label}`);
  });
  menu.appendChild(btn);
  return btn;
}

function buildMiniGridContainer(cols: number): HTMLDivElement {
  const grid = document.createElement("div");
  grid.style.cssText = `display:grid;grid-template-columns:repeat(${cols},1fr);gap:6px;padding:8px;`;
  return grid;
}

function showBulletsVisualGallery(anchorEl: HTMLElement, ctrl: UiRibbonControl, onExecute: RibbonExecuteHandler): void {
  const menu = createGalleryPopupShell(anchorEl, 290);
  const grid = buildMiniGridContainer(4);
  const specs = [
    ["Bullet_None", t("writer.bulletsNumbering.none"), ""],
    ["Bullet_Disc", "●", "●"],
    ["Bullet_Circle", "○", "○"],
    ["Bullet_Square", "■", "■"],
    ["Bullet_Diamond", "◆", "◆"],
    ["Bullet_Arrow", "➢", "➢"],
    ["Bullet_Check", "✓", "✓"],
    ["Bullet_Star", "★", "★"]
  ] as const;
  for (const [subId, label, glyph] of specs) {
    const cell = document.createElement("button");
    cell.type = "button";
    cell.className = "wo-list-preset-cell";
    cell.dataset.woSubId = subId;
    cell.title = label;
    cell.style.cssText = "height:54px;font-size:11px;display:flex;flex-direction:column;justify-content:center;align-items:center;gap:2px;";
    cell.innerHTML = glyph ? `<span>${glyph} —</span><span>${glyph} —</span>` : `<span>${label}</span>`;
    cell.addEventListener("click", () => { menu.remove(); onExecute({ ...ctrl, id: subId, label }, `${subId}|${label}`); });
    grid.appendChild(cell);
  }
  menu.appendChild(grid);
  menu.appendChild(Object.assign(document.createElement("div"), { className: "wo-popup-divider" }));
  appendGalleryFooterButton(menu, ctrl, "AITidySymbol", t("shell.builtinSubItems.AITidySymbol"), onExecute);
  const levels = resolveCascadeSubmenuItems("DocerBullets", "ChangeListLevel") ?? undefined;
  appendGalleryFooterButton(menu, ctrl, "ChangeListLevel", t("shell.builtinSubItems.ChangeListLevel"), onExecute, levels);
  appendGalleryFooterButton(menu, ctrl, "MoreBullets", t("shell.builtinSubItems.MoreBullets"), onExecute);
  document.body.appendChild(menu);
}

function showNumberingVisualGallery(anchorEl: HTMLElement, ctrl: UiRibbonControl, onExecute: RibbonExecuteHandler): void {
  const menu = createGalleryPopupShell(anchorEl, 340);
  const grid = buildMiniGridContainer(5);
  const specs = [
    ["Numbering_None", t("writer.bulletsNumbering.none"), t("writer.bulletsNumbering.none")],
    ["Numbering_Arabic", "1. 2. 3.", "1. —\n2. —"],
    ["Numbering_Paren", "1) 2) 3)", "1) —\n2) —"],
    ["Numbering_Circle", "① ② ③", "① —\n② —"],
    ["Numbering_Chinese", "一、二、三、", "一、\n二、"],
    ["Numbering_FullParen", "(1) (2)", "(1) —\n(2) —"],
    ["Numbering_CnParen", "（一）", "（一）\n（二）"],
    ["Numbering_Roman", "I. II. III.", "I. —\nII. —"],
    ["Numbering_UpperAlpha", "A. B. C.", "A. —\nB. —"],
    ["Numbering_LowerAlpha", "a. b. c.", "a. —\nb. —"]
  ] as const;
  for (const [subId, label, sample] of specs) {
    const cell = document.createElement("button");
    cell.type = "button";
    cell.className = "wo-list-preset-cell";
    cell.dataset.woSubId = subId;
    cell.style.cssText = "height:54px;font-size:10px;white-space:pre-line;display:flex;align-items:center;justify-content:center;";
    cell.textContent = sample;
    cell.addEventListener("click", () => { menu.remove(); onExecute({ ...ctrl, id: subId, label }, `${subId}|${label}`); });
    grid.appendChild(cell);
  }
  menu.appendChild(grid);
  menu.appendChild(Object.assign(document.createElement("div"), { className: "wo-popup-divider" }));
  const levels = resolveCascadeSubmenuItems("Numbering", "ChangeListLevel") ?? undefined;
  appendGalleryFooterButton(menu, ctrl, "ChangeListLevel", t("shell.builtinSubItems.ChangeListLevel"), onExecute, levels);
  const autoLabel = isAutoNumberingEnabled() ? t("writer.bulletsNumbering.disableAutoNumber") : t("shell.builtinSubItems.AutoNumberingSwitch");
  appendGalleryFooterButton(menu, ctrl, "AutoNumberingSwitch", autoLabel, onExecute);
  appendGalleryFooterButton(menu, ctrl, "MoreNumbering", t("shell.builtinSubItems.MoreNumbering"), onExecute);
  document.body.appendChild(menu);
}

function showFontEffectsGallery(anchorEl: HTMLElement, ctrl: UiRibbonControl, onExecute: RibbonExecuteHandler): void {
  const menu = createGalleryPopupShell(anchorEl, 310);
  const grid = buildMiniGridContainer(5);
  const presets = [
    ["FontEffects_None", t("shell.palette.noEffect"), "color:var(--text-primary);"],
    ["FontShadow", t("writer.galleries.fxShadow"), "color:var(--text-primary);text-shadow:2px 2px 3px rgba(0,0,0,0.4);"],
    ["FontGlow", t("writer.galleries.fxGlow"), "color:#3b82f6;text-shadow:0 0 6px #3b82f6;"],
    ["FontEffects_WordArt1", t("writer.galleries.fxGradient"), "background:linear-gradient(90deg,#2563eb,#9333ea);-webkit-background-clip:text;color:transparent;font-weight:700;"],
    ["FontEffects_Outline", t("writer.galleries.fxOutline"), "-webkit-text-stroke:1px #3662ec;color:transparent;font-weight:700;"]
  ] as const;
  for (const [subId, label, css] of presets) {
    const card = document.createElement("button");
    card.type = "button";
    card.className = "wo-list-preset-cell";
    card.dataset.woSubId = subId;
    card.innerHTML = `<span style="font-size:18px;${css}">A</span>`;
    card.style.cssText = "height:44px;";
    card.title = label;
    card.addEventListener("click", () => { menu.remove(); onExecute({ ...ctrl, id: subId, label }, `${subId}|${label}`); });
    grid.appendChild(card);
  }
  menu.appendChild(grid);
  menu.appendChild(Object.assign(document.createElement("div"), { className: "wo-popup-divider" }));
  appendGalleryFooterButton(menu, ctrl, "FontShadow", t("writer.galleries.fxShadow"), onExecute, [{ id: "FontShadow", label: t("writer.galleries.fxShadowOuter") }, { id: "FontEffects_None", label: t("shell.palette.noEffect") }]);
  appendGalleryFooterButton(menu, ctrl, "FontReflection", t("writer.galleries.fxReflection"), onExecute, [{ id: "FontReflection", label: t("writer.galleries.fxReflectionHalf") }, { id: "FontEffects_None", label: t("shell.palette.noEffect") }]);
  appendGalleryFooterButton(menu, ctrl, "FontGlow", t("writer.galleries.fxGlow"), onExecute, [{ id: "FontGlow", label: t("writer.galleries.fxGlowBlue") }, { id: "FontEffects_None", label: t("shell.palette.noEffect") }]);
  appendGalleryFooterButton(menu, ctrl, "MoreFontEffects", t("writer.galleries.moreTextEffects"), onExecute);
  document.body.appendChild(menu);
}

function showWatermarkGallery(anchorEl: HTMLElement, ctrl: UiRibbonControl, onExecute: RibbonExecuteHandler): void {
  const menu = createGalleryPopupShell(anchorEl, 280);
  const grid = buildMiniGridContainer(2);
  const presets = [
    ["WatermarkPreset_Confidential", t("writer.galleries.wmConfidential")],
    ["WatermarkPreset_Secret", t("writer.galleries.wmSecret")],
    ["WatermarkPreset_DoNotCopy", t("writer.galleries.wmDoNotCopy")],
    ["WatermarkPreset_Draft", t("writer.galleries.wmDraft")]
  ] as const;
  for (const [subId, label] of presets) {
    const card = document.createElement("button");
    card.type = "button";
    card.className = "wo-list-preset-cell";
    card.dataset.woSubId = subId;
    card.style.cssText = "height:52px;font-size:12px;color:var(--text-secondary);";
    card.textContent = label;
    card.addEventListener("click", () => { menu.remove(); onExecute({ ...ctrl, id: subId, label }, label); });
    grid.appendChild(card);
  }
  menu.appendChild(grid);
  menu.appendChild(Object.assign(document.createElement("div"), { className: "wo-popup-divider" }));
  appendGalleryFooterButton(menu, ctrl, "CustomWaterMarkInInsertTab", t("writer.galleries.customWatermark"), onExecute);
  appendGalleryFooterButton(menu, ctrl, "DeleteWaterMarkInInsertTab", t("writer.galleries.deleteWatermark"), onExecute);
  document.body.appendChild(menu);
}

function showTocGallery(anchorEl: HTMLElement, ctrl: UiRibbonControl, onExecute: RibbonExecuteHandler): void {
  const menu = createGalleryPopupShell(anchorEl, 270);
  const grid = buildMiniGridContainer(1);
  for (const [subId, key] of [["TocPreset_classic", "tocClassic"], ["TocPreset_modern", "tocModern"], ["TocPreset_simple", "tocSimple"]] as const) {
    const label = t(`writer.galleries.${key}`);
    const card = document.createElement("button");
    card.type = "button";
    card.className = "wo-list-preset-cell";
    card.dataset.woSubId = subId;
    card.style.cssText = "padding:8px 10px;text-align:left;font-size:12px;";
    const titleDiv = Object.assign(document.createElement("div"), { textContent: label });
    titleDiv.style.cssText = "font-weight:700;margin-bottom:2px;";
    const subDiv = Object.assign(document.createElement("div"), { textContent: t("writer.ruler.tocSampleLine") });
    subDiv.style.cssText = "font-size:10px;color:var(--text-secondary);";
    card.append(titleDiv, subDiv);
    card.addEventListener("click", () => { menu.remove(); onExecute({ ...ctrl, id: subId, label }, subId); });
    grid.appendChild(card);
  }
  menu.appendChild(grid);
  menu.appendChild(Object.assign(document.createElement("div"), { className: "wo-popup-divider" }));
  appendGalleryFooterButton(menu, ctrl, "CustomTableOfContents", t("writer.galleries.customToc"), onExecute);
  appendGalleryFooterButton(menu, ctrl, "RemoveTableOfContents", t("writer.galleries.removeToc"), onExecute);
  document.body.appendChild(menu);
}

function showCoverGallery(anchorEl: HTMLElement, ctrl: UiRibbonControl, onExecute: RibbonExecuteHandler): void {
  const menu = createGalleryPopupShell(anchorEl, 310);
  const grid = buildMiniGridContainer(3);
  for (const preset of COVER_PAGE_PRESETS) {
    const label = t(preset.titleKey);
    const card = document.createElement("button");
    card.type = "button";
    card.className = "wo-list-preset-cell wo-cover-preset-card";
    card.dataset.woSubId = `CoverPreset_${preset.id}`;
    card.style.cssText = `height:64px;border-left:4px solid ${preset.accentHex};background:${preset.bgCss};font-size:11px;padding:4px;`;
    card.textContent = label;
    card.addEventListener("click", () => { menu.remove(); onExecute({ ...ctrl, id: `CoverPreset_${preset.id}`, label }, preset.id); });
    grid.appendChild(card);
  }
  menu.appendChild(grid);
  menu.appendChild(Object.assign(document.createElement("div"), { className: "wo-popup-divider" }));
  appendGalleryFooterButton(menu, ctrl, "DeleteCoverPage", t("writer.galleries.deleteCoverPage"), onExecute);
  document.body.appendChild(menu);
}

function showThemeColorsGallery(anchorEl: HTMLElement, ctrl: UiRibbonControl, onExecute: RibbonExecuteHandler): void {
  const menu = createGalleryPopupShell(anchorEl, 260);
  for (const scheme of THEME_COLOR_PRESETS) {
    const label = t(scheme.nameKey);
    const row = document.createElement("button");
    row.type = "button";
    row.className = "wo-popup-item";
    row.dataset.woSubId = `ThemeColorPreset_${scheme.id}`;
    const swatches = [scheme.dk1, scheme.dk2, scheme.accent1, scheme.accent2].map((hex) => `<span style="display:inline-block;width:11px;height:11px;background:${hex};border:1px solid #cbd5e1;"></span>`).join("");
    row.innerHTML = `<span>${swatches}</span><span style="margin-left:8px;">${label}</span>`;
    row.addEventListener("click", () => { menu.remove(); onExecute({ ...ctrl, id: `ThemeColorPreset_${scheme.id}`, label }, scheme.id); });
    menu.appendChild(row);
  }
  menu.appendChild(Object.assign(document.createElement("div"), { className: "wo-popup-divider" }));
  appendGalleryFooterButton(menu, ctrl, "CusThemeColors", t("writer.coverTheme.customColorBtn"), onExecute);
  document.body.appendChild(menu);
}

function showThemeFontsGallery(anchorEl: HTMLElement, ctrl: UiRibbonControl, onExecute: RibbonExecuteHandler): void {
  const menu = createGalleryPopupShell(anchorEl, 250);
  for (const preset of THEME_FONT_PRESETS) {
    const localFontLabel = t(preset.labelKey);
    const row = document.createElement("button");
    row.type = "button";
    row.className = "wo-popup-item";
    row.dataset.woSubId = `ThemeFontPreset_${preset.id}`;
    row.textContent = localFontLabel;
    row.addEventListener("click", () => { menu.remove(); onExecute({ ...ctrl, id: `ThemeFontPreset_${preset.id}`, label: localFontLabel }, preset.id); });
    menu.appendChild(row);
  }
  menu.appendChild(Object.assign(document.createElement("div"), { className: "wo-popup-divider" }));
  appendGalleryFooterButton(menu, ctrl, "CusThemeFonts", t("writer.coverTheme.customFontsBtn"), onExecute);
  document.body.appendChild(menu);
}

function showThemeEffectsGallery(anchorEl: HTMLElement, ctrl: UiRibbonControl, onExecute: RibbonExecuteHandler): void {
  const menu = createGalleryPopupShell(anchorEl, 260);
  const grid = buildMiniGridContainer(3);
  for (const preset of THEME_EFFECT_PRESETS) {
    const label = t(preset.labelKey);
    const card = document.createElement("button");
    card.type = "button";
    card.className = "wo-list-preset-cell";
    card.dataset.woSubId = `ThemeEffectPreset_${preset.id}`;
    card.style.cssText = `height:48px;border-radius:${preset.borderRadius};box-shadow:${preset.boxShadow};font-size:11px;`;
    card.textContent = label;
    card.addEventListener("click", () => { menu.remove(); onExecute({ ...ctrl, id: `ThemeEffectPreset_${preset.id}`, label }, preset.id); });
    grid.appendChild(card);
  }
  menu.appendChild(grid);
  document.body.appendChild(menu);
}

const QUICK_GALLERY_SYMBOLS = [
  "©", "®", "™", "§", "¶", "•", "★", "☆",
  "✓", "✕", "→", "←", "↑", "↓", "±", "×",
  "÷", "≠", "≈", "≤", "≥", "∞", "∑", "√"
] as const;

function showSymbolsQuickGallery(anchorEl: HTMLElement, ctrl: UiRibbonControl, onExecute: RibbonExecuteHandler): void {
  const menu = createGalleryPopupShell(anchorEl, 280);
  const grid = buildMiniGridContainer(8);
  for (const sym of QUICK_GALLERY_SYMBOLS) {
    const cell = document.createElement("button");
    cell.type = "button";
    cell.className = "wo-list-preset-cell";
    cell.dataset.woSubId = `QuickSym_${sym}`;
    cell.style.cssText = "height:28px;border-radius:3px;font-size:14px;";
    cell.textContent = sym;
    cell.addEventListener("click", () => {
      menu.remove();
      onExecute({ ...ctrl, id: "insertofficialomathsymbol", label: sym }, sym);
    });
    grid.appendChild(cell);
  }
  menu.appendChild(grid);
  menu.appendChild(Object.assign(document.createElement("div"), { className: "wo-popup-divider" }));
  appendGalleryFooterButton(menu, ctrl, "OtherSymbol", t("writer.galleries.otherSymbolBtn"), onExecute);
  appendGalleryFooterButton(menu, ctrl, "InsertNumber", t("writer.galleries.insertNumberBtn"), onExecute);
  document.body.appendChild(menu);
}

function showPageNumberQuickGallery(anchorEl: HTMLElement, ctrl: UiRibbonControl, onExecute: RibbonExecuteHandler): void {
  const menu = createGalleryPopupShell(anchorEl, 300);
  const grid = buildMiniGridContainer(2);
  PAGE_NUMBER_POSITIONS.slice(0, 9).forEach((posSpec, idx) => {
    const label = t(posSpec.labelKey);
    const cell = document.createElement("button");
    cell.type = "button";
    cell.className = "wo-list-preset-cell";
    cell.dataset.woSubId = `QuickPageNumPos_${idx}`;
    cell.style.cssText = "padding:6px 8px;font-size:11px;text-align:left;";
    cell.textContent = label;
    cell.addEventListener("click", () => { menu.remove(); onExecute({ ...ctrl, id: `QuickPageNumPos_${idx}`, label }, String(idx)); });
    grid.appendChild(cell);
  });
  menu.appendChild(grid);
  menu.appendChild(Object.assign(document.createElement("div"), { className: "wo-popup-divider" }));
  appendGalleryFooterButton(menu, ctrl, "InsertPageNumInInsertTab", t("writer.galleries.openPageNumDialog"), onExecute);
  appendGalleryFooterButton(menu, ctrl, "InsertCurPosPageNumTab", t("writer.galleries.curPosPageNum"), onExecute);
  appendGalleryFooterButton(menu, ctrl, "PageLayout_DeletePageNumTab", t("writer.galleries.deletePageNum"), onExecute);
  document.body.appendChild(menu);
}

/** 拦截需要展示可视化画廊网或级联菜单的核心功能区控件，返回 true 表示已自行开启。 */
export function tryOpenWriterVisualGallery(
  anchorEl: HTMLElement,
  ctrl: UiRibbonControl,
  onExecute: RibbonExecuteHandler
): boolean {
  if (ctrl.id === "DocerBullets" || ctrl.id === "Bullets") { showBulletsVisualGallery(anchorEl, ctrl, onExecute); return true; }
  if (ctrl.id === "Numbering") { showNumberingVisualGallery(anchorEl, ctrl, onExecute); return true; }
  if (ctrl.id === "FontEffects") { showFontEffectsGallery(anchorEl, ctrl, onExecute); return true; }
  if (ctrl.id === "WaterMarkMenuInInsertTab") { showWatermarkGallery(anchorEl, ctrl, onExecute); return true; }
  if (ctrl.id === "InsertTableOfContentsPage" || ctrl.id === "InsertTableOfContents") { showTocGallery(anchorEl, ctrl, onExecute); return true; }
  if (ctrl.id === "PageLayout_CoverPageInsert" || ctrl.id === "CoverPageInsert" || ctrl.id === "CoverPage") { showCoverGallery(anchorEl, ctrl, onExecute); return true; }
  if (ctrl.id === "ThemeColors" || ctrl.id === "ThemeColorsInPageLayout") { showThemeColorsGallery(anchorEl, ctrl, onExecute); return true; }
  if (ctrl.id === "ThemeFonts" || ctrl.id === "ThemeFontsInPageLayout") { showThemeFontsGallery(anchorEl, ctrl, onExecute); return true; }
  if (ctrl.id === "ThemeEffects" || ctrl.id === "ThemeEffectsInPageLayout") { showThemeEffectsGallery(anchorEl, ctrl, onExecute); return true; }
  if (ctrl.id === "PageLayout_InsertPageNumbers" || ctrl.id === "m_InsertPageNumbers" || ctrl.id === "HeaderFooter_InsertPageNumbers") {
    showPageNumberQuickGallery(anchorEl, ctrl, onExecute);
    return true;
  }
  if (ctrl.id === "m_Symbols") { showSymbolsQuickGallery(anchorEl, ctrl, onExecute); return true; }
  return false;
}
