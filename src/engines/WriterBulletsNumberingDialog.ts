/**
 * 「项目符号和编号」对话框（含项目符号、编号、多级编号三页）与「自定义项目符号列表」对话框。
 * 控件对象名与界面原文依据见 docs/writer-provenance.json 的 MoreBullets 条目。
 */

import { showNativeDialogModal } from "../components/RibbonPopupMenu";
import { escapeHtmlText, openWriterFormDialog } from "../components/WriterFormDialog";
import { t } from "../i18n";
import {
  ORIGINAL_OUTLINE_PRESETS,
  TWIPS_PER_CM,
  cloneOutlineLevels,
  computeOutlineSequence,
  type CustomNumberedSpec,
  type NumberStyleId,
  type OutlineLevelSpec,
  type OutlinePresetSpec
} from "./OutlineNumberingModel";
import { openCustomizeNumberedListDialog, openCustomizeOutlineDialog } from "./WriterCustomizeListDialogs";

export type BulletsNumberingTab = "bulleted" | "numbered" | "outline" | "custom";

export interface ListFormatChoice {
  listTag: "ul" | "ol";
  /** 列表样式代码；"none" 为取消列表，"bullet-custom" 为自定义符号，"num-custom" 为自定义编号，"outline" 为多级编号。 */
  styleCode: string;
  labelKey: string;
  bulletText?: string;
  textIndentCm?: number;
  leftIndentTw?: number;
  firstLineIndentTw?: number;
  isContinue: boolean;
  outlinePresetId?: string;
  outlineLevels?: OutlineLevelSpec[];
  customNumbered?: CustomNumberedSpec;
  applyScope?: "wholeList" | "thisPointForward" | "selectedText";
  customBulletFont?: string;
}

export interface CurrentListState {
  listTag: "ul" | "ol" | null;
  styleCode: string;
  bulletText: string;
  textIndentCm: number;
  outlinePresetId?: string;
  outlineLevels?: OutlineLevelSpec[];
  customNumbered?: CustomNumberedSpec;
}

interface PresetItem {
  styleCode: string;
  labelKey: string;
  sample: string;
  bulletText?: string;
  leftIndentTw?: number;
  firstLineIndentTw?: number;
  numberStyle?: NumberStyleId;
  formatTemplate?: string;
}

const DIALOG_WIDTH_PX = 580;
const CUSTOM_DIALOG_ID = "wo-customize-bullet-dialog";
const MIN_INDENT_CM = 0;
const MAX_INDENT_CM = 55.87;
/** 原版项目符号库：7 个 Wingdings 符号的等价 Unicode 字符，左缩进 420 缇、悬挂 420 缇。 */
export const ORIGINAL_BULLET_GLYPHS: readonly string[] = ["●", "■", "◆", "❖", "➢", "✔", "✧"];
const BULLET_LEFT_TW = 420;
const BULLET_HANGING_TW = -420;
const DEFAULT_TEXT_INDENT_CM = Math.round((BULLET_LEFT_TW / TWIPS_PER_CM) * 100) / 100;
export const DEFAULT_CUSTOM_BULLETS: readonly string[] = ORIGINAL_BULLET_GLYPHS.slice(0, 6);
const BULLET_PRESETS: readonly PresetItem[] = [
  { styleCode: "none", labelKey: "writer.bulletsNumbering.none", sample: "" },
  ...ORIGINAL_BULLET_GLYPHS.map((glyph) => ({
    styleCode: "bullet-custom",
    labelKey: "writer.bulletsNumbering.customBullet",
    sample: glyph,
    bulletText: glyph,
    leftIndentTw: BULLET_LEFT_TW,
    firstLineIndentTw: BULLET_HANGING_TW
  }))
];
/** 原版编号库（9 项）：格式、编号样式与缩进（缇）。 */
const NUMBER_PRESETS: readonly PresetItem[] = [
  { styleCode: "none", labelKey: "writer.bulletsNumbering.none", sample: "" },
  { styleCode: "num-chinese", labelKey: "writer.listAndParagraph.numChinese", sample: "一、|二、|三、", leftIndentTw: 0, firstLineIndentTw: 420, numberStyle: 37, formatTemplate: "%1、" },
  { styleCode: "num-cn-fullparen", labelKey: "writer.bulletsNumbering.numCnFullParen", sample: "（一）|（二）|（三）", leftIndentTw: 0, firstLineIndentTw: 420, numberStyle: 37, formatTemplate: "（%1）" },
  { styleCode: "num-arabic", labelKey: "writer.listAndParagraph.numArabic", sample: "1.|2.|3.", leftIndentTw: 425, firstLineIndentTw: -425, numberStyle: 0, formatTemplate: "%1." },
  { styleCode: "num-both-paren", labelKey: "writer.bulletsNumbering.numBothParen", sample: "(1)|(2)|(3)", leftIndentTw: 425, firstLineIndentTw: -425, numberStyle: 0, formatTemplate: "(%1)" },
  { styleCode: "num-circle-ideo", labelKey: "writer.listAndParagraph.numCircle", sample: "①|②|③", leftIndentTw: 0, firstLineIndentTw: 400, numberStyle: 28, formatTemplate: "%1\u3000" },
  { styleCode: "num-paren", labelKey: "writer.listAndParagraph.numParen", sample: "1)|2)|3)", leftIndentTw: 425, firstLineIndentTw: -425, numberStyle: 0, formatTemplate: "%1)" },
  { styleCode: "num-full-stop", labelKey: "writer.bulletsNumbering.numFullStop", sample: "1．|2．|3．", leftIndentTw: 0, firstLineIndentTw: 400, numberStyle: 0, formatTemplate: "%1．" },
  { styleCode: "num-upper-alpha", labelKey: "writer.listAndParagraph.numUpperAlpha", sample: "A.|B.|C.", leftIndentTw: 425, firstLineIndentTw: -425, numberStyle: 3, formatTemplate: "%1." },
  { styleCode: "num-lower-alpha", labelKey: "writer.listAndParagraph.numLowerAlpha", sample: "a.|b.|c.", leftIndentTw: 425, firstLineIndentTw: -425, numberStyle: 4, formatTemplate: "%1." }
];

interface DialogState {
  tab: BulletsNumberingTab;
  choice: ListFormatChoice;
}

function buildPresetCell(preset: PresetItem, listTag: "ul" | "ol", onPick: (preset: PresetItem) => void): HTMLButtonElement {
  const cell = document.createElement("button");
  cell.type = "button";
  cell.className = "wo-list-preset-cell";
  cell.dataset.styleCode = preset.styleCode;
  cell.dataset.presetKey = preset.bulletText ? `${preset.styleCode}:${preset.bulletText}` : preset.styleCode;
  cell.title = t(preset.labelKey);
  cell.style.cssText = "height:72px;border:1px solid var(--border-color, #cbd5e1);border-radius:4px;background:var(--shell-bg, #ffffff);display:flex;flex-direction:column;justify-content:center;gap:4px;padding:6px 8px;cursor:pointer;font-size:12px;color:var(--text-primary, #1e293b);";
  if (preset.styleCode === "none") {
    cell.textContent = t("writer.bulletsNumbering.none");
    cell.style.alignItems = "center";
  } else {
    const markers = listTag === "ol" ? preset.sample.split("|") : [preset.sample, preset.sample, preset.sample];
    for (const marker of markers) {
      const line = document.createElement("div");
      line.style.cssText = "display:flex;align-items:center;gap:6px;";
      line.innerHTML = `<span style="min-width:22px;text-align:right;"></span><span style="flex:1;height:2px;background:var(--border-color, #cbd5e1);"></span>`;
      (line.firstElementChild as HTMLElement).textContent = marker;
      cell.appendChild(line);
    }
  }
  cell.addEventListener("click", () => onPick(preset));
  return cell;
}

function presetKeyOf(choice: ListFormatChoice): string {
  if (choice.styleCode === "outline") return choice.outlinePresetId ?? "outline-1";
  return choice.bulletText ? `${choice.styleCode}:${choice.bulletText}` : choice.styleCode;
}

function highlightCells(grid: HTMLElement, presetKey: string): void {
  grid.querySelectorAll<HTMLElement>(".wo-list-preset-cell").forEach((cell) => {
    const isSelected = cell.dataset.presetKey === presetKey;
    cell.classList.toggle("is-selected", isSelected);
    cell.style.borderColor = isSelected ? "#3b82f6" : "var(--border-color, #cbd5e1)";
    cell.style.background = isSelected ? "rgba(59, 130, 246, 0.18)" : "var(--shell-bg, #ffffff)";
    cell.style.outline = isSelected ? "2px solid #3b82f6" : "none";
  });
}

function buildPresetGrid(presets: readonly PresetItem[], listTag: "ul" | "ol", state: DialogState, objectName: string): HTMLElement {
  const grid = document.createElement("div");
  grid.dataset.objectName = objectName;
  grid.style.cssText = "display:grid;grid-template-columns:repeat(5,1fr);gap:8px;margin-bottom:10px;";
  for (const preset of presets) {
    grid.appendChild(buildPresetCell(preset, listTag, (picked) => {
      state.choice = {
        ...state.choice,
        listTag,
        styleCode: picked.styleCode,
        labelKey: picked.labelKey,
        bulletText: picked.bulletText,
        textIndentCm: undefined,
        leftIndentTw: picked.leftIndentTw,
        firstLineIndentTw: picked.firstLineIndentTw,
        outlineLevels: undefined,
        outlinePresetId: undefined,
        customNumbered: undefined
      };
      highlightCells(grid, presetKeyOf(state.choice));
    }));
  }
  if (state.choice.listTag === listTag && state.choice.styleCode !== "outline") {
    highlightCells(grid, presetKeyOf(state.choice));
  }
  return grid;
}

function buildOutlineCell(preset: OutlinePresetSpec | null, onPick: () => void): HTMLButtonElement {
  const cell = document.createElement("button");
  cell.type = "button";
  cell.className = "wo-list-preset-cell";
  cell.dataset.styleCode = preset ? "outline" : "none";
  cell.dataset.presetKey = preset ? preset.id : "none";
  cell.style.cssText = "height:78px;border:1px solid var(--border-color, #cbd5e1);border-radius:4px;background:var(--shell-bg, #ffffff);display:flex;flex-direction:column;justify-content:center;gap:3px;padding:5px 6px;cursor:pointer;font-size:11px;color:var(--text-primary, #1e293b);overflow:hidden;";
  if (!preset) {
    cell.textContent = t("writer.bulletsNumbering.none");
    cell.style.alignItems = "center";
  } else {
    const seq = computeOutlineSequence(preset.levels, [0, 1, 2], false);
    for (let i = 0; i < 3; i += 1) {
      const line = document.createElement("div");
      line.style.cssText = `display:flex;align-items:center;gap:4px;padding-left:${i * 8}px;white-space:nowrap;`;
      const marker = document.createElement("span");
      marker.textContent = seq[i].trim();
      const tail = document.createElement("span");
      const linked = preset.levels[i].linkedHeadingLevel;
      if (linked > 0) {
        tail.textContent = t("writer.bulletsNumbering.headingStyleN", { level: linked });
        tail.style.cssText = "font-size:10px;color:var(--text-secondary, #64748b);overflow:hidden;text-overflow:ellipsis;";
      } else {
        tail.style.cssText = "flex:1;height:2px;background:var(--border-color, #cbd5e1);";
      }
      line.append(marker, tail);
      cell.appendChild(line);
    }
  }
  cell.addEventListener("click", onPick);
  return cell;
}

function buildOutlineGrid(state: DialogState): HTMLElement {
  const grid = document.createElement("div");
  grid.dataset.objectName = "grid_out";
  grid.style.cssText = "display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-bottom:10px;";
  grid.appendChild(buildOutlineCell(null, () => {
    state.choice = { ...state.choice, listTag: "ol", styleCode: "none", labelKey: "writer.bulletsNumbering.none", outlineLevels: undefined, outlinePresetId: undefined };
    highlightCells(grid, "none");
  }));
  for (const preset of ORIGINAL_OUTLINE_PRESETS) {
    grid.appendChild(buildOutlineCell(preset, () => {
      state.choice = {
        ...state.choice,
        listTag: "ol",
        styleCode: "outline",
        labelKey: "writer.bulletsNumbering.outlinePreset",
        outlinePresetId: preset.id,
        outlineLevels: cloneOutlineLevels(preset.levels),
        customNumbered: undefined
      };
      highlightCells(grid, preset.id);
    }));
  }
  if (state.choice.styleCode === "outline" || state.tab === "outline") {
    highlightCells(grid, presetKeyOf(state.choice));
  }
  return grid;
}

function buildRadio(name: string, objectName: string, labelKey: string, isChecked: boolean, onSelect: () => void): HTMLLabelElement {
  const label = document.createElement("label");
  label.style.cssText = "display:inline-flex;align-items:center;gap:4px;font-size:12px;margin-right:16px;";
  const input = document.createElement("input");
  input.type = "radio";
  input.name = name;
  input.dataset.objectName = objectName;
  input.checked = isChecked;
  input.addEventListener("change", () => { if (input.checked) onSelect(); });
  label.append(input, document.createTextNode(t(labelKey)));
  return label;
}

function buildCustomizeButton(objectName: string, isEnabled: boolean, onClick: () => void): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "shell-action-pill";
  button.dataset.objectName = objectName;
  button.textContent = t("writer.bulletsNumbering.customize");
  button.disabled = !isEnabled;
  button.addEventListener("click", onClick);
  return button;
}

function buildBulletTab(state: DialogState, onCustomized: () => void): HTMLElement {
  const panel = document.createElement("div");
  panel.dataset.objectName = "tab_bul";
  const grid = buildPresetGrid(BULLET_PRESETS, "ul", state, "grid_bul");
  const customize = buildCustomizeButton("btn_custom_bul", true, () => {
    openCustomizeBulletedListDialog(state.choice, (next) => {
      state.choice = next;
      highlightCells(grid, presetKeyOf(next));
      onCustomized();
    });
  });
  const footer = document.createElement("div");
  footer.style.cssText = "display:flex;justify-content:flex-end;";
  footer.appendChild(customize);
  panel.append(grid, footer);
  return panel;
}

function resolveInitialCustomNumbered(choice: ListFormatChoice): CustomNumberedSpec {
  if (choice.customNumbered) return { ...choice.customNumbered };
  const matched = NUMBER_PRESETS.find((item) => item.styleCode === choice.styleCode) ?? NUMBER_PRESETS[3];
  const leftTw = matched.leftIndentTw ?? 425;
  const firstTw = matched.firstLineIndentTw ?? -425;
  return {
    startAt: 1,
    numberStyle: matched.numberStyle ?? 0,
    formatTemplate: matched.formatTemplate ?? "%1.",
    numberAlignment: "left",
    alignedAtTw: Math.max(0, leftTw + firstTw),
    tabSpaceTw: Math.max(400, leftTw),
    textIndentTw: leftTw > 0 ? leftTw : Math.max(0, firstTw)
  };
}

function buildNumberTab(state: DialogState, onCustomized: () => void): HTMLElement {
  const panel = document.createElement("div");
  panel.dataset.objectName = "tab_numb";
  const grid = buildPresetGrid(NUMBER_PRESETS, "ol", state, "grid_numb");
  const title = document.createElement("div");
  title.style.cssText = "font-size:12px;font-weight:600;margin:4px 0 6px;";
  title.textContent = t("writer.bulletsNumbering.listNumbering");
  const radios = document.createElement("div");
  radios.dataset.objectName = "verticalLayout_0";
  radios.append(
    buildRadio("listNumbering", "rdbtn_restar_numb", "writer.bulletsNumbering.restart", !state.choice.isContinue, () => { state.choice = { ...state.choice, isContinue: false }; }),
    buildRadio("listNumbering", "rdbtn_continue_numb", "writer.bulletsNumbering.continuePrevious", state.choice.isContinue, () => { state.choice = { ...state.choice, isContinue: true }; })
  );
  const customBtn = buildCustomizeButton("btn_custom_numb", true, () => {
    openCustomizeNumberedListDialog(resolveInitialCustomNumbered(state.choice), (customSpec) => {
      state.choice = {
        ...state.choice,
        listTag: "ol",
        styleCode: "num-custom",
        labelKey: "writer.bulletsNumbering.customNumbered",
        customNumbered: customSpec,
        outlineLevels: undefined,
        outlinePresetId: undefined
      };
      onCustomized();
    });
  });
  const footer = document.createElement("div");
  footer.style.cssText = "display:flex;justify-content:space-between;align-items:center;margin-top:8px;";
  footer.append(radios, customBtn);
  panel.append(grid, title, footer);
  return panel;
}

function buildOutlineTab(state: DialogState, onCustomized: () => void): HTMLElement {
  const panel = document.createElement("div");
  panel.dataset.objectName = "tab_out";
  const grid = buildOutlineGrid(state);
  const title = document.createElement("div");
  title.style.cssText = "font-size:12px;font-weight:600;margin:4px 0 6px;";
  title.textContent = t("writer.bulletsNumbering.listNumbering");
  const radios = document.createElement("div");
  radios.append(
    buildRadio("outlineNumbering", "rdbtn_restar_out", "writer.bulletsNumbering.restart", !state.choice.isContinue, () => { state.choice = { ...state.choice, isContinue: false }; }),
    buildRadio("outlineNumbering", "rdbtn_continue_out", "writer.bulletsNumbering.continuePrevious", state.choice.isContinue, () => { state.choice = { ...state.choice, isContinue: true }; })
  );
  const customBtn = buildCustomizeButton("btn_custom_out", true, () => {
    const baseLevels = state.choice.outlineLevels ?? ORIGINAL_OUTLINE_PRESETS[4].levels;
    openCustomizeOutlineDialog(baseLevels, (nextLevels) => {
      state.choice = {
        ...state.choice,
        listTag: "ol",
        styleCode: "outline",
        labelKey: "writer.bulletsNumbering.outlinePreset",
        outlinePresetId: state.choice.outlinePresetId ?? "outline-custom",
        outlineLevels: nextLevels,
        customNumbered: undefined
      };
      onCustomized();
    });
  });
  const footer = document.createElement("div");
  footer.style.cssText = "display:flex;justify-content:space-between;align-items:center;margin-top:8px;";
  footer.append(radios, customBtn);
  panel.append(grid, title, footer);
  return panel;
}

const CUSTOM_TEMPLATES_STORAGE_KEY = "wo_custom_list_templates_v1";

interface SavedCustomListTemplate {
  id: string;
  label: string;
  spec: CustomNumberedSpec;
}

function loadSavedCustomListTemplates(): SavedCustomListTemplate[] {
  try {
    const raw = window.localStorage.getItem(CUSTOM_TEMPLATES_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as SavedCustomListTemplate[];
      if (Array.isArray(parsed)) return parsed;
    }
  } catch (err: unknown) {
    if (err instanceof Error && err.message.length === 0) return [];
  }
  return [
    {
      id: "custom-default-1",
      label: "1) · 1.",
      spec: resolveInitialCustomNumbered({ listTag: "ol", styleCode: "num-paren", labelKey: "", isContinue: false })
    }
  ];
}

function saveCustomListTemplates(items: readonly SavedCustomListTemplate[]): void {
  try {
    window.localStorage.setItem(CUSTOM_TEMPLATES_STORAGE_KEY, JSON.stringify(items));
  } catch (err: unknown) {
    if (err instanceof Error && err.message.length === 0) return;
  }
}

function renderCustomTemplateGrid(
  listBox: HTMLElement,
  templates: readonly SavedCustomListTemplate[],
  selectedId: string,
  onSelect: (tpl: SavedCustomListTemplate) => void
): void {
  listBox.replaceChildren();
  for (const tpl of templates) {
    const isSelected = tpl.id === selectedId;
    const itemBtn = document.createElement("button");
    itemBtn.type = "button";
    itemBtn.className = isSelected ? "wo-list-preset-cell is-selected" : "wo-list-preset-cell";
    itemBtn.dataset.templateId = tpl.id;
    itemBtn.style.cssText = `width:100%;padding:6px 10px;border:1px solid ${isSelected ? "#3b82f6" : "var(--border-color, #cbd5e1)"};border-radius:4px;background:${isSelected ? "rgba(59, 130, 246, 0.18)" : "var(--shell-bg, #ffffff)"};color:var(--text-primary, #1e293b);text-align:left;cursor:pointer;font-size:12px;`;
    itemBtn.style.outline = isSelected ? "2px solid #3b82f6" : "none";
    itemBtn.textContent = `${tpl.label}  (${tpl.spec.formatTemplate})`;
    itemBtn.addEventListener("click", () => onSelect(tpl));
    listBox.appendChild(itemBtn);
  }
}

function buildCustomTabActions(
  onDelete: () => void,
  onCustom: () => void,
  isContinue: boolean,
  onContinueChange: (nextContinue: boolean) => void
): HTMLElement {
  const radios = document.createElement("div");
  radios.append(
    buildRadio("customNumbering", "rdbtn_restar_custom", "writer.bulletsNumbering.restart", !isContinue, () => onContinueChange(false)),
    buildRadio("customNumbering", "rdbtn_continue_custom", "writer.bulletsNumbering.continuePrevious", isContinue, () => onContinueChange(true))
  );
  const deleteBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("writer.bulletsNumbering.deleteCustomBtn") });
  deleteBtn.dataset.objectName = "btn_delete_custom";
  deleteBtn.addEventListener("click", onDelete);
  const customBtn = buildCustomizeButton("btn_custom_custom", true, onCustom);
  const actions = document.createElement("div");
  actions.style.cssText = "display:flex;gap:6px;";
  actions.append(deleteBtn, customBtn);
  const footer = document.createElement("div");
  footer.style.cssText = "display:flex;justify-content:space-between;align-items:center;margin-top:8px;";
  footer.append(radios, actions);
  return footer;
}

function buildCustomTab(state: DialogState, onCustomized: () => void): HTMLElement {
  const panel = document.createElement("div");
  panel.dataset.objectName = "tab_custom";
  let templates = loadSavedCustomListTemplates();
  let selectedId = templates[0]?.id ?? "";
  const listBox = document.createElement("div");
  listBox.dataset.objectName = "list_custom";
  listBox.style.cssText = "display:flex;flex-direction:column;gap:6px;max-height:176px;overflow-y:auto;margin-bottom:10px;";
  const selectTpl = (tpl: SavedCustomListTemplate): void => {
    selectedId = tpl.id;
    state.choice = { ...state.choice, listTag: "ol", styleCode: "num-custom", labelKey: "writer.bulletsNumbering.customNumbered", customNumbered: tpl.spec };
    renderCustomTemplateGrid(listBox, templates, selectedId, selectTpl);
  };
  renderCustomTemplateGrid(listBox, templates, selectedId, selectTpl);
  const footer = buildCustomTabActions(
    () => {
      templates = templates.filter((item) => item.id !== selectedId);
      saveCustomListTemplates(templates);
      selectedId = templates[0]?.id ?? "";
      renderCustomTemplateGrid(listBox, templates, selectedId, selectTpl);
    },
    () => {
      openCustomizeNumberedListDialog(resolveInitialCustomNumbered(state.choice), (customSpec) => {
        const nextTpl: SavedCustomListTemplate = { id: `custom-${Date.now()}`, label: customSpec.formatTemplate || "%1.", spec: customSpec };
        templates = [...templates, nextTpl];
        saveCustomListTemplates(templates);
        selectTpl(nextTpl);
        onCustomized();
      });
    },
    state.choice.isContinue,
    (nextContinue) => { state.choice = { ...state.choice, isContinue: nextContinue }; }
  );
  panel.append(listBox, footer);
  return panel;
}

function ensureTabDefaultChoice(target: BulletsNumberingTab, state: DialogState): void {
  if (target === "outline" && state.choice.styleCode !== "outline" && state.choice.styleCode !== "none") {
    const preset = ORIGINAL_OUTLINE_PRESETS[4];
    state.choice = {
      ...state.choice,
      listTag: "ol",
      styleCode: "outline",
      labelKey: "writer.bulletsNumbering.outlinePreset",
      outlinePresetId: preset.id,
      outlineLevels: cloneOutlineLevels(preset.levels)
    };
  }
}

function buildTabStrip(panels: Map<BulletsNumberingTab, HTMLElement>, state: DialogState): HTMLElement {
  const strip = document.createElement("div");
  strip.style.cssText = "display:flex;gap:4px;border-bottom:1px solid var(--border-color, #cbd5e1);margin-bottom:10px;";
  const specs: ReadonlyArray<{ tab: BulletsNumberingTab; labelKey: string }> = [
    { tab: "bulleted", labelKey: "writer.bulletsNumbering.tabBulleted" },
    { tab: "numbered", labelKey: "writer.bulletsNumbering.tabNumbered" },
    { tab: "outline", labelKey: "writer.bulletsNumbering.tabOutline" },
    { tab: "custom", labelKey: "writer.bulletsNumbering.tabCustom" }
  ];
  const buttons: HTMLButtonElement[] = [];
  const activate = (target: BulletsNumberingTab): void => {
    state.tab = target;
    ensureTabDefaultChoice(target, state);
    for (const [tab, panel] of panels) panel.style.display = tab === target ? "" : "none";
    const activePanel = panels.get(target);
    const grid = activePanel?.querySelector<HTMLElement>("[data-object-name^='grid_']");
    if (grid) highlightCells(grid, presetKeyOf(state.choice));
    buttons.forEach((button) => { button.style.fontWeight = button.dataset.tab === target ? "700" : "400"; });
  };
  for (const spec of specs) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "shell-action-pill";
    button.textContent = t(spec.labelKey);
    button.dataset.tab = spec.tab;
    button.addEventListener("click", () => activate(spec.tab));
    buttons.push(button);
  }
  strip.append(...buttons);
  activate(state.tab);
  return strip;
}

function buildApplyToRow(state: DialogState): HTMLElement {
  const row = document.createElement("label");
  row.style.cssText = "display:flex;align-items:center;gap:8px;font-size:12px;margin-top:10px;color:var(--text-primary, #1e293b);";
  const select = document.createElement("select");
  select.name = "cmb_apply";
  select.dataset.objectName = "cmb_apply";
  select.style.cssText = "height:24px;font-size:12px;border:1px solid var(--border-color, #cbd5e1);border-radius:3px;background:var(--shell-bg, #ffffff);color:var(--text-primary, #1e293b);";
  const scopeOptions: ReadonlyArray<readonly [NonNullable<ListFormatChoice["applyScope"]>, string]> = [
    ["wholeList", "writer.bulletsNumbering.wholeList"],
    ["thisPointForward", "writer.bulletsNumbering.thisPointForward"],
    ["selectedText", "writer.bulletsNumbering.selectedText"]
  ];
  for (const [val, labelKey] of scopeOptions) {
    const option = Object.assign(document.createElement("option"), { value: val, textContent: t(labelKey) });
    if ((state.choice.applyScope ?? "wholeList") === val) option.selected = true;
    select.appendChild(option);
  }
  select.addEventListener("change", () => {
    state.choice.applyScope = select.value as ListFormatChoice["applyScope"];
  });
  row.append(document.createTextNode(t("writer.bulletsNumbering.applyTo")), select);
  return row;
}

function initialChoice(tab: BulletsNumberingTab, current: CurrentListState): ListFormatChoice {
  if (tab === "outline" || (tab === "numbered" && current.styleCode === "outline" && current.outlineLevels)) {
    const levels = current.outlineLevels ? cloneOutlineLevels(current.outlineLevels) : cloneOutlineLevels(ORIGINAL_OUTLINE_PRESETS[4].levels);
    return {
      listTag: "ol",
      styleCode: "outline",
      labelKey: "writer.bulletsNumbering.outlinePreset",
      outlinePresetId: current.outlinePresetId ?? ORIGINAL_OUTLINE_PRESETS[4].id,
      outlineLevels: levels,
      isContinue: false
    };
  }
  const wantedTag = tab === "numbered" ? "ol" : "ul";
  if (current.listTag === wantedTag) {
    return {
      listTag: wantedTag,
      styleCode: current.styleCode,
      labelKey: "writer.bulletsNumbering.customBullet",
      bulletText: current.bulletText || undefined,
      textIndentCm: current.textIndentCm,
      customNumbered: current.customNumbered,
      isContinue: false
    };
  }
  const fallback = wantedTag === "ol" ? NUMBER_PRESETS[1] : BULLET_PRESETS[1];
  return {
    listTag: wantedTag,
    styleCode: fallback.styleCode,
    labelKey: fallback.labelKey,
    bulletText: fallback.bulletText,
    leftIndentTw: fallback.leftIndentTw,
    firstLineIndentTw: fallback.firstLineIndentTw,
    isContinue: false
  };
}

/** 打开「项目符号和编号」对话框，初始停在 tab 指定的页签。 */
export function openBulletsNumberingDialog(tab: BulletsNumberingTab, current: CurrentListState, onApply: (choice: ListFormatChoice) => void): void {
  const effectiveTab: BulletsNumberingTab = tab === "numbered" && current.styleCode === "outline" ? "outline" : tab;
  const state: DialogState = { tab: effectiveTab, choice: initialChoice(effectiveTab, current) };
  if (current.textIndentCm > 0 && state.choice.textIndentCm === undefined && state.choice.styleCode !== "outline") {
    state.choice.textIndentCm = current.textIndentCm;
  }
  let closeDialog = (): void => {};
  const finishWithChoice = (): void => { onApply(state.choice); closeDialog(); };
  const bulletTab = buildBulletTab(state, finishWithChoice);
  const numberTab = buildNumberTab(state, finishWithChoice);
  const outlineTab = buildOutlineTab(state, finishWithChoice);
  const customTab = buildCustomTab(state, finishWithChoice);
  const panels = new Map<BulletsNumberingTab, HTMLElement>([
    ["bulleted", bulletTab],
    ["numbered", numberTab],
    ["outline", outlineTab],
    ["custom", customTab]
  ]);
  const body = document.createElement("div");
  body.dataset.objectName = "BulletsNumberingDlg";
  body.append(buildTabStrip(panels, state), bulletTab, numberTab, outlineTab, customTab, buildApplyToRow(state));
  closeDialog = openWriterFormDialog({
    title: t("writer.bulletsNumbering.title"),
    body,
    widthPx: DIALOG_WIDTH_PX,
    onConfirm: () => { onApply(state.choice); }
  });
}

interface CustomBulletState {
  chars: string[];
  selectedIndex: number;
  textIndentCm: number;
  numberPositionCm: number;
  tabSpaceCm: number;
  customFont?: string;
}

function buildBulletCharRow(state: CustomBulletState, onChange: () => void): { row: HTMLElement; refresh: () => void } {
  const row = document.createElement("div");
  row.dataset.objectName = "gboxBullet";
  row.style.cssText = "display:flex;gap:6px;align-items:center;margin-bottom:10px;";
  const buttons = state.chars.map((charText, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "wo-bullet-char-btn";
    button.textContent = charText;
    button.dataset.objectName = `radioControl_${index + 1}`;
    button.style.cssText = "width:40px;height:40px;border:1px solid var(--border-color, #cbd5e1);border-radius:4px;background:var(--shell-bg, #ffffff);color:var(--text-primary, #1e293b);font-size:18px;cursor:pointer;";
    button.addEventListener("click", () => { state.selectedIndex = index; onChange(); });
    row.appendChild(button);
    return button;
  });
  const refresh = (): void => {
    buttons.forEach((button, index) => {
      const isSelected = index === state.selectedIndex;
      button.textContent = state.chars[index];
      button.classList.toggle("is-selected", isSelected);
      button.style.borderColor = isSelected ? "#3b82f6" : "var(--border-color, #cbd5e1)";
      button.style.background = isSelected ? "rgba(59, 130, 246, 0.18)" : "var(--shell-bg, #ffffff)";
      button.style.outline = isSelected ? "2px solid #3b82f6" : "none";
    });
  };
  return { row, refresh };
}

/** 「字符(C)...」：展开一个输入框，输入的第一个字符替换当前选中的候选符号。 */
function buildCharacterButton(state: CustomBulletState, onChange: () => void): HTMLElement {
  const wrap = document.createElement("div");
  wrap.style.cssText = "display:flex;align-items:center;gap:8px;font-size:12px;margin-bottom:10px;";
  const button = document.createElement("button");
  button.type = "button";
  button.className = "shell-action-pill";
  button.dataset.objectName = "btnCharacter";
  button.textContent = t("writer.bulletsNumbering.characterButton");
  const input = document.createElement("input");
  input.type = "text";
  input.name = "bulletCharacterInput";
  input.maxLength = 2;
  input.style.cssText = "display:none;width:56px;height:24px;border:1px solid var(--border-color, #cbd5e1);border-radius:3px;text-align:center;font-size:14px;background:var(--shell-bg, #ffffff);color:var(--text-primary, #1e293b);";
  button.addEventListener("click", () => { input.style.display = ""; input.focus(); });
  input.addEventListener("input", () => {
    const glyph = Array.from(input.value.trim())[0];
    if (!glyph) return;
    state.chars[state.selectedIndex] = glyph;
    onChange();
  });
  wrap.append(button, input);
  return wrap;
}

function buildGroupTitle(labelKey: string): HTMLElement {
  const title = document.createElement("div");
  title.style.cssText = "font-size:12px;font-weight:600;margin:10px 0 6px;color:var(--text-primary, #1e293b);";
  title.textContent = t(labelKey);
  return title;
}

function buildIndentField(objectName: string, labelKey: string, valueCm: number, isEnabled: boolean, onCommit: (valueCm: number) => void): HTMLElement {
  const row = document.createElement("label");
  row.style.cssText = "display:flex;align-items:center;gap:8px;font-size:12px;margin-bottom:6px;color:var(--text-primary, #1e293b);";
  const input = document.createElement("input");
  input.type = "number";
  input.name = objectName;
  input.dataset.objectName = objectName;
  input.step = "0.01";
  input.min = String(MIN_INDENT_CM);
  input.max = String(MAX_INDENT_CM);
  input.value = valueCm.toFixed(2);
  input.disabled = !isEnabled;
  input.style.cssText = "width:80px;height:24px;border:1px solid var(--border-color, #cbd5e1);border-radius:3px;font-size:12px;background:var(--shell-bg, #ffffff);color:var(--text-primary, #1e293b);";
  input.addEventListener("change", () => onCommit(Number(input.value)));
  const unit = document.createElement("span");
  unit.textContent = t("writer.bulletsNumbering.cmUnit");
  row.append(document.createTextNode(t(labelKey)), input, unit);
  return row;
}

function buildCustomPreview(state: CustomBulletState): { box: HTMLElement; refresh: () => void } {
  const box = document.createElement("div");
  box.dataset.objectName = "framePreview";
  box.style.cssText = "height:90px;border:1px solid var(--border-color, #cbd5e1);border-radius:4px;background:var(--shell-bg, #ffffff);color:var(--text-primary, #1e293b);padding:8px 10px;display:flex;flex-direction:column;justify-content:center;gap:8px;";
  const refresh = (): void => {
    box.replaceChildren();
    for (let i = 0; i < 3; i += 1) {
      const line = document.createElement("div");
      line.style.cssText = "display:flex;align-items:center;";
      const marker = document.createElement("span");
      marker.textContent = state.chars[state.selectedIndex];
      marker.style.cssText = `display:inline-block;width:${Math.max(0.4, state.textIndentCm)}cm;font-size:12px;`;
      const bar = document.createElement("span");
      bar.style.cssText = "flex:1;height:2px;background:var(--border-color, #cbd5e1);";
      line.append(marker, bar);
      box.appendChild(line);
    }
  };
  return { box, refresh };
}

function isIndentInRange(valueCm: number): boolean {
  return Number.isFinite(valueCm) && valueCm >= MIN_INDENT_CM && valueCm <= MAX_INDENT_CM;
}

function buildCustomBulletActionButtons(state: CustomBulletState, onChange: () => void): HTMLElement {
  const row = document.createElement("div");
  row.style.cssText = "display:flex;align-items:center;gap:8px;margin-bottom:8px;";
  const fontBtn = Object.assign(document.createElement("button"), {
    type: "button",
    className: "shell-action-pill",
    textContent: t("writer.bulletsNumbering.fontButton")
  });
  fontBtn.dataset.objectName = "btnFont";
  fontBtn.addEventListener("click", () => {
    state.customFont = state.customFont === "Wingdings" ? "SimSun" : "Wingdings";
    onChange();
  });
  row.append(buildCharacterButton(state, onChange), fontBtn);
  return row;
}

function buildCustomBulletBody(state: CustomBulletState): HTMLElement {
  const preview = buildCustomPreview(state);
  const charRow = buildBulletCharRow(state, () => { charRow.refresh(); preview.refresh(); });
  const body = document.createElement("div");
  body.dataset.objectName = "CustomizeBulletedList";
  body.append(
    buildGroupTitle("writer.bulletsNumbering.bulletCharacter"),
    charRow.row,
    buildCustomBulletActionButtons(state, () => { charRow.refresh(); preview.refresh(); }),
    buildGroupTitle("writer.bulletsNumbering.preview"),
    preview.box,
    buildGroupTitle("writer.bulletsNumbering.bulletPosition"),
    buildIndentField("ucNumberPosition", "writer.bulletsNumbering.bulletIndentAt", state.numberPositionCm, true, (valueCm) => { state.numberPositionCm = valueCm; preview.refresh(); }),
    buildGroupTitle("writer.bulletsNumbering.textPosition"),
    buildIndentField("ucTabPosition", "writer.bulletsNumbering.tabSpaceAfter", state.tabSpaceCm, true, (valueCm) => { state.tabSpaceCm = valueCm; }),
    buildIndentField("ucTextPosition", "writer.bulletsNumbering.textIndentAt", state.textIndentCm, true, (valueCm) => { state.textIndentCm = valueCm; preview.refresh(); })
  );
  charRow.refresh();
  preview.refresh();
  return body;
}

function confirmCustomBullet(state: CustomBulletState, current: ListFormatChoice, onApply: (next: ListFormatChoice) => void): boolean {
  if (!isIndentInRange(state.textIndentCm) || !isIndentInRange(state.numberPositionCm)) {
    const message = t("writer.bulletsNumbering.indentRangeError", { min: MIN_INDENT_CM, max: MAX_INDENT_CM });
    showNativeDialogModal(t("writer.common.appTitle"), `<p>${escapeHtmlText(message)}</p>`);
    return false;
  }
  const indentTw = Math.round(state.textIndentCm * TWIPS_PER_CM);
  const alignedTw = Math.round(state.numberPositionCm * TWIPS_PER_CM);
  onApply({
    ...current,
    listTag: "ul",
    styleCode: "bullet-custom",
    labelKey: "writer.bulletsNumbering.customBullet",
    bulletText: state.chars[state.selectedIndex],
    textIndentCm: state.textIndentCm,
    leftIndentTw: indentTw,
    firstLineIndentTw: alignedTw - indentTw,
    customBulletFont: state.customFont
  });
  return true;
}

/** 「自定义项目符号列表」：6 个符号候选、字符替换、字体、预览与缩进位置。 */
export function openCustomizeBulletedListDialog(current: ListFormatChoice, onApply: (next: ListFormatChoice) => void): void {
  const chars = [...DEFAULT_CUSTOM_BULLETS];
  const currentGlyph = current.bulletText ?? "";
  const existingIndex = chars.indexOf(currentGlyph);
  const textIndentCm = current.textIndentCm ?? DEFAULT_TEXT_INDENT_CM;
  const state: CustomBulletState = {
    chars,
    selectedIndex: existingIndex >= 0 ? existingIndex : 0,
    textIndentCm,
    numberPositionCm: 0,
    tabSpaceCm: textIndentCm,
    customFont: current.customBulletFont
  };
  if (currentGlyph && existingIndex < 0) state.chars[0] = currentGlyph;
  openWriterFormDialog({
    title: t("writer.bulletsNumbering.customizeBulletedTitle"),
    dialogId: CUSTOM_DIALOG_ID,
    body: buildCustomBulletBody(state),
    widthPx: 420,
    onConfirm: () => confirmCustomBullet(state, current, onApply)
  });
}
