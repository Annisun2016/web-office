import { openColorDialog } from "../components/ColorDialog";
import { showCommandExecutionToast, showNativeDialogModal } from "../components/RibbonPopupMenu";
import { openWriterFormDialog } from "../components/WriterFormDialog";
import { isEnglishLocale, t } from "../i18n";
import { FULL_WO_FONT_FAMILIES } from "./FontSizeScale";
import {
  applyStyleDefinitionToPage,
  cascadeUpdateAllStyleInstances,
  clearInstancesByStyleId,
  deleteRegisteredStyle,
  describeStyleFormatting,
  findBlocksMatchingStyleId,
  findStyleDefinitionById,
  generateNextCustomStyleName,
  getAllStyleDefinitions,
  refreshCascadedStyleBlocksInPage,
  registerCustomStyle,
  resolveBlockStyleId,
  selectAllStyleInstances,
  updateRegisteredStyle,
  updateStyleToMatchBlock,
  validateStyleName,
  type StyleDefinition,
  type StyleKind
} from "./StyleRegistry";
import { openWriterFontDialogForSelection } from "./WriterFontDialogBridge";
import { openWriterBordersAndShadingDialog } from "./WriterBordersAndShadingDialog";
import { openWriterParagraphDialog } from "./WriterParagraphDialog";
import { openWriterTabsDialog } from "./WriterTabsDialog";
import { clearFormattingInSelection, getSelectedBlockElements } from "./WriterSelectionEngine";

const STYLE_PANE_ID = "wo-writer-style-pane";
let isStylePaneOpen = false;
let isPreviewEnabled = true;
let styleShowMode: "all" | "valid" | "inUse" = "all";

export interface NewStyleFormState {
  editingId?: string;
  name: string;
  kind: StyleKind;
  basedOn: string;
  nextStyle: string;
  fontFamily: string;
  fontSizePt: number;
  color: string;
  isBold: boolean;
  isItalic: boolean;
  isUnderline: boolean;
  textAlign: "left" | "center" | "right" | "justify";
  lineHeightRatio: number;
  spaceBeforePt: number;
  spaceAfterPt: number;
  indentLeftCh: number;
  addToTemplate: boolean;
}

function createInitialStyleForm(baseStyle?: StyleDefinition): NewStyleFormState {
  if (baseStyle) {
    return {
      editingId: baseStyle.id,
      name: baseStyle.name,
      kind: baseStyle.kind,
      basedOn: baseStyle.basedOn,
      nextStyle: baseStyle.nextStyle,
      fontFamily: baseStyle.fontFamily,
      fontSizePt: baseStyle.fontSizePt,
      color: baseStyle.color,
      isBold: baseStyle.isBold,
      isItalic: baseStyle.isItalic,
      isUnderline: baseStyle.isUnderline,
      textAlign: baseStyle.textAlign,
      lineHeightRatio: baseStyle.lineHeightRatio,
      spaceBeforePt: baseStyle.spaceBeforePt,
      spaceAfterPt: baseStyle.spaceAfterPt,
      indentLeftCh: baseStyle.indentLeftCh,
      addToTemplate: Boolean(baseStyle.addToTemplate)
    };
  }
  return {
    name: generateNextCustomStyleName(),
    kind: "paragraph",
    basedOn: "normal",
    nextStyle: "normal",
    fontFamily: isEnglishLocale() ? "Calibri" : "宋体",
    fontSizePt: 10.5,
    color: "#1f2329",
    isBold: false,
    isItalic: false,
    isUnderline: false,
    textAlign: "justify",
    lineHeightRatio: 1.5,
    spaceBeforePt: 0,
    spaceAfterPt: 6,
    indentLeftCh: 0,
    addToTemplate: false
  };
}

function buildStyleDialogMetaGrid(form: NewStyleFormState, allStyles: readonly StyleDefinition[]): HTMLElement {
  const grid = Object.assign(document.createElement("div"), { style: "display:grid;grid-template-columns:110px 1fr;gap:6px 10px;align-items:center;font-size:12px;color:var(--text-primary, #1f2329);" });
  const nameInput = Object.assign(document.createElement("input"), { type: "text", value: form.name, style: "height:24px;padding:0 6px;border:1px solid var(--border-color, #d0d7de);border-radius:3px;background:var(--shell-bg, #ffffff);color:var(--text-primary, #1f2329);" });
  nameInput.dataset.objectName = "leStyleName";
  nameInput.readOnly = Boolean(form.editingId && !findStyleDefinitionById(form.editingId)?.isCustom);
  nameInput.addEventListener("input", () => { form.name = nameInput.value; });

  const makeSel = (objName: string, opts: Array<{ val: string; lbl: string }>, cur: string, onPick: (val: string) => void): HTMLSelectElement => {
    const sel = Object.assign(document.createElement("select"), { style: "height:24px;padding:0 4px;border:1px solid var(--border-color, #d0d7de);border-radius:3px;font-size:12px;background:var(--shell-bg, #ffffff);color:var(--text-primary, #1f2329);" });
    sel.dataset.objectName = objName;
    opts.forEach((opt) => sel.appendChild(Object.assign(document.createElement("option"), { value: opt.val, textContent: opt.lbl })));
    sel.value = cur;
    sel.addEventListener("change", () => onPick(sel.value));
    return sel;
  };
  const typeSel = makeSel("cbStyleType", [
    { val: "paragraph", lbl: t("writer.stylesPane.typeParagraph") },
    { val: "character", lbl: t("writer.stylesPane.typeCharacter") },
    { val: "linked", lbl: t("writer.stylesPane.typeLinked") }
  ], form.kind, (val) => { form.kind = val as StyleKind; });
  const styleOpts = [{ val: "", lbl: t("writer.stylesPane.noBasedStyle") }, ...allStyles.map((item) => ({ val: item.id, lbl: item.name }))];
  const baseSel = makeSel("cbStyleBasedOn", styleOpts, form.basedOn, (val) => { form.basedOn = val; });
  const nextSel = makeSel("cbNextStyle", allStyles.map((item) => ({ val: item.id, lbl: item.name })), form.nextStyle, (val) => { form.nextStyle = val; });
  grid.append(
    Object.assign(document.createElement("span"), { textContent: t("writer.stylesPane.nameLabel") }), nameInput,
    Object.assign(document.createElement("span"), { textContent: t("writer.stylesPane.typeLabel") }), typeSel,
    Object.assign(document.createElement("span"), { textContent: t("writer.stylesPane.basedOnLabel") }), baseSel,
    Object.assign(document.createElement("span"), { textContent: t("writer.stylesPane.nextStyleLabel") }), nextSel
  );
  return grid;
}

function makeToggleToolBtn(objName: string, textVal: string, isOn: boolean, onToggle: () => boolean): HTMLButtonElement {
  const btn = Object.assign(document.createElement("button"), { type: "button", textContent: textVal });
  btn.dataset.objectName = objName;
  const paintBtn = (active: boolean): void => {
    btn.style.cssText = `height:24px;min-width:26px;padding:0 6px;border:1px solid ${active ? "#3b82f6" : "var(--border-color, #d0d7de)"};border-radius:3px;background:${active ? "rgba(59, 130, 246, 0.18)" : "var(--surface-bg, #ffffff)"};color:var(--text-primary, #1f2329);font-size:12px;cursor:pointer;`;
  };
  paintBtn(isOn);
  btn.addEventListener("click", () => paintBtn(onToggle()));
  return btn;
}

function buildStyleFormattingToolbar(form: NewStyleFormState, onRefresh: () => void): HTMLElement {
  const bar = Object.assign(document.createElement("div"), { style: "display:flex;flex-wrap:wrap;gap:4px;margin:10px 0;padding:6px;background:var(--shell-bg, #f8f9fb);border:1px solid var(--border-color, #d0d7de);border-radius:4px;" });
  const fontSel = Object.assign(document.createElement("select"), { style: "height:24px;width:116px;border:1px solid var(--border-color, #d0d7de);border-radius:3px;font-size:12px;background:var(--surface-bg, #ffffff);color:var(--text-primary, #1f2329);" });
  fontSel.dataset.objectName = "Fontn";
  const fontFamilies = isEnglishLocale() ? FULL_WO_FONT_FAMILIES.filter((fam) => !/[\u4e00-\u9fa5]/.test(fam)) : FULL_WO_FONT_FAMILIES;
  fontFamilies.forEach((fam) => fontSel.appendChild(Object.assign(document.createElement("option"), { value: fam, textContent: fam })));
  fontSel.value = form.fontFamily;
  fontSel.addEventListener("change", () => { form.fontFamily = fontSel.value; onRefresh(); });

  const sizeSel = Object.assign(document.createElement("select"), { style: "height:24px;width:62px;border:1px solid var(--border-color, #d0d7de);border-radius:3px;font-size:12px;background:var(--surface-bg, #ffffff);color:var(--text-primary, #1f2329);" });
  sizeSel.dataset.objectName = "FontSizen";
  [9, 10.5, 12, 14, 15, 16, 18, 22, 26].forEach((ptVal) => sizeSel.appendChild(Object.assign(document.createElement("option"), { value: String(ptVal), textContent: String(ptVal) })));
  sizeSel.value = String(form.fontSizePt);
  sizeSel.addEventListener("change", () => { form.fontSizePt = Number.parseFloat(sizeSel.value) || 10.5; onRefresh(); });

  const colorBtn = Object.assign(document.createElement("button"), { type: "button", textContent: t("writer.stylesPane.colorBtn"), style: `height:24px;padding:0 8px;border:1px solid var(--border-color, #d0d7de);border-bottom:3px solid ${form.color};border-radius:3px;background:var(--surface-bg, #ffffff);color:var(--text-primary, #1f2329);font-size:12px;cursor:pointer;` });
  colorBtn.addEventListener("click", () => {
    openColorDialog({
      initialColor: form.color,
      onApply: (hex: string) => {
        form.color = hex;
        colorBtn.style.borderBottomColor = hex;
        onRefresh();
      }
    });
  });

  bar.append(
    fontSel,
    sizeSel,
    makeToggleToolBtn("Boldn", "B", form.isBold, () => { form.isBold = !form.isBold; onRefresh(); return form.isBold; }),
    makeToggleToolBtn("Itaticn", "I", form.isItalic, () => { form.isItalic = !form.isItalic; onRefresh(); return form.isItalic; }),
    makeToggleToolBtn("Underlinen", "U", form.isUnderline, () => { form.isUnderline = !form.isUnderline; onRefresh(); return form.isUnderline; }),
    colorBtn,
    makeToggleToolBtn("AlignLeftn", t("writer.stylesPane.alignShortL"), form.textAlign === "left", () => { form.textAlign = "left"; onRefresh(); return true; }),
    makeToggleToolBtn("AlignCentern", t("writer.stylesPane.alignShortC"), form.textAlign === "center", () => { form.textAlign = "center"; onRefresh(); return true; }),
    makeToggleToolBtn("AlignRightn", t("writer.stylesPane.alignShortR"), form.textAlign === "right", () => { form.textAlign = "right"; onRefresh(); return true; }),
    makeToggleToolBtn("AlignJustifyn", t("writer.stylesPane.alignShortJ"), form.textAlign === "justify", () => { form.textAlign = "justify"; onRefresh(); return true; }),
    makeToggleToolBtn("IncreaseSpacen", "↕+", false, () => { form.spaceAfterPt = Math.min(36, form.spaceAfterPt + 4); onRefresh(); return false; }),
    makeToggleToolBtn("IncreaseIndentn", "→|", false, () => { form.indentLeftCh = Math.min(8, form.indentLeftCh + 2); onRefresh(); return false; })
  );
  return bar;
}

function syncSandboxBackToStyleForm(sandboxEl: HTMLElement, form: NewStyleFormState, refreshPreview: () => void): void {
  const sample = sandboxEl.firstElementChild as HTMLElement | null;
  if (sample) {
    if (sample.style.fontFamily) form.fontFamily = sample.style.fontFamily.replace(/["']/g, "").split(",")[0].trim();
    if (sample.style.fontSize) form.fontSizePt = Number.parseFloat(sample.style.fontSize) || form.fontSizePt;
    if (sample.style.color) form.color = sample.style.color;
    if (sample.style.fontWeight) form.isBold = sample.style.fontWeight === "700" || sample.style.fontWeight === "bold";
    if (sample.style.fontStyle) form.isItalic = sample.style.fontStyle === "italic";
    if (sample.style.textAlign === "left" || sample.style.textAlign === "center" || sample.style.textAlign === "right" || sample.style.textAlign === "justify") {
      form.textAlign = sample.style.textAlign;
    }
    if (sample.style.lineHeight) form.lineHeightRatio = Number.parseFloat(sample.style.lineHeight) || form.lineHeightRatio;
  }
  sandboxEl.remove();
  refreshPreview();
}

function createSandboxStyleHost(form: NewStyleFormState): HTMLElement {
  const host = Object.assign(document.createElement("div"), { style: "position:fixed;left:-9999px;top:0;" });
  const samplePara = document.createElement("p");
  samplePara.textContent = isEnglishLocale() ? "Preview" : "预览";
  samplePara.style.cssText = `font-family:"${form.fontFamily}";font-size:${form.fontSizePt}pt;color:${form.color};text-align:${form.textAlign};line-height:${form.lineHeightRatio};`;
  host.appendChild(samplePara);
  document.body.appendChild(host);
  const rng = document.createRange();
  rng.selectNodeContents(samplePara);
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(rng);
  return host;
}

function buildStyleFormatPopupBtn(form: NewStyleFormState, refreshPreview: () => void): HTMLElement {
  const wrap = Object.assign(document.createElement("div"), { style: "position:relative;display:inline-block;" });
  const fmtBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("writer.stylesPane.formatDropdownBtn") });
  fmtBtn.dataset.objectName = "pmbFormatn";
  fmtBtn.addEventListener("click", () => {
    wrap.querySelector(".wo-style-fmt-menu")?.remove();
    const pop = Object.assign(document.createElement("div"), { className: "wo-style-fmt-menu", style: "position:absolute;bottom:28px;left:0;background:var(--surface-bg, #ffffff);color:var(--text-primary, #1f2329);border:1px solid var(--border-color, #d0d7de);border-radius:4px;box-shadow:0 4px 12px rgba(0,0,0,0.18);z-index:90;min-width:128px;padding:4px 0;" });
    const runIsolated = (invoke: (sb: HTMLElement, done: () => void) => void): void => {
      const sb = createSandboxStyleHost(form);
      invoke(sb, () => syncSandboxBackToStyleForm(sb, form, refreshPreview));
    };
    const actions = [
      { label: t("writer.stylesPane.fmtFont"), run: () => runIsolated((sb, done) => openWriterFontDialogForSelection(sb, done)) },
      { label: t("writer.stylesPane.fmtParagraph"), run: () => runIsolated((sb, done) => openWriterParagraphDialog(sb, { onApply: done, onOpenTabsDialog: () => openWriterTabsDialog(sb, done) })) },
      { label: t("writer.stylesPane.fmtTabs"), run: () => runIsolated((sb, done) => openWriterTabsDialog(sb, done)) },
      { label: t("writer.stylesPane.fmtBorders"), run: () => runIsolated((sb, done) => openWriterBordersAndShadingDialog(sb, "border", null, done)) }
    ];
    actions.forEach((act) => {
      const btn = Object.assign(document.createElement("button"), { type: "button", className: "wo-popup-item", textContent: act.label });
      btn.style.color = "var(--text-primary, #1f2329)";
      btn.addEventListener("click", () => { pop.remove(); act.run(); });
      pop.appendChild(btn);
    });
    wrap.appendChild(pop);
  });
  wrap.appendChild(fmtBtn);
  return wrap;
}

function commitNewOrModifiedStyle(pageEl: HTMLElement, form: NewStyleFormState, onMutated: () => void): boolean {
  const errKey = validateStyleName(form.name, form.editingId);
  if (errKey) {
    showNativeDialogModal(t("writer.stylesPane.newStyleTitle"), t(errKey));
    return false;
  }
  const tag = form.editingId ? (findStyleDefinitionById(form.editingId)?.tag ?? "p") : "p";
  const trimmedName = form.name.trim();
  const savedStyle = form.editingId
    ? updateRegisteredStyle(form.editingId, { ...form, name: trimmedName })
    : registerCustomStyle({ ...form, name: trimmedName, tag, isQuickStyle: true });
  if (savedStyle) {
    if (form.editingId) {
      cascadeUpdateAllStyleInstances(pageEl, savedStyle);
      refreshCascadedStyleBlocksInPage(pageEl);
    } else {
      applyStyleDefinitionToPage(pageEl, savedStyle);
    }
    onMutated();
    syncWriterStylePane(pageEl, onMutated);
    showCommandExecutionToast(t("writer.stylesPane.styleSavedToast", { name: savedStyle.name }));
  }
  return true;
}

export function openNewOrModifyStyleDialog(
  pageEl: HTMLElement,
  editingStyleId: string | undefined,
  onMutated: () => void
): void {
  const existing = editingStyleId ? findStyleDefinitionById(editingStyleId) : undefined;
  const form = createInitialStyleForm(existing);
  const allStyles = getAllStyleDefinitions();
  const previewBox = Object.assign(document.createElement("div"), { className: "wo-style-preview-box", textContent: t("writer.stylesPane.previewText"), style: "height:56px;border:1px solid var(--border-color, #d0d7de);border-radius:4px;background:#ffffff;color:#1f2329;padding:8px;overflow:hidden;display:flex;align-items:center;" });
  const summaryEl = Object.assign(document.createElement("div"), { style: "font-size:11px;color:var(--text-secondary, #5f6672);margin:6px 0;" });
  const refreshPreview = (): void => {
    const previewStyle: StyleDefinition = { ...form, id: form.editingId ?? "preview", key: "preview", canonicalName: form.name, tag: "p", isCustom: true, isQuickStyle: true };
    previewBox.style.fontFamily = `"${form.fontFamily}", sans-serif`;
    previewBox.style.fontSize = `${Math.min(20, form.fontSizePt)}pt`;
    previewBox.style.color = form.color || "#1f2329";
    previewBox.style.fontWeight = form.isBold ? "700" : "400";
    previewBox.style.fontStyle = form.isItalic ? "italic" : "normal";
    previewBox.style.textDecoration = form.isUnderline ? "underline" : "none";
    previewBox.style.justifyContent = form.textAlign === "center" ? "center" : form.textAlign === "right" ? "flex-end" : "flex-start";
    summaryEl.textContent = describeStyleFormatting(previewStyle);
  };
  refreshPreview();
  const tmplChk = Object.assign(document.createElement("input"), { type: "checkbox", checked: form.addToTemplate });
  tmplChk.dataset.objectName = "cbxAddToTemplaten";
  tmplChk.addEventListener("change", () => { form.addToTemplate = tmplChk.checked; });
  const tmplLbl = Object.assign(document.createElement("label"), { style: "display:flex;align-items:center;gap:6px;font-size:12px;margin-top:8px;cursor:pointer;color:var(--text-primary, #1f2329);" });
  tmplLbl.append(tmplChk, document.createTextNode(t("writer.stylesPane.addToTemplate")));
  const bottomBar = Object.assign(document.createElement("div"), { style: "display:flex;justify-content:space-between;align-items:center;margin-top:8px;" });
  bottomBar.append(buildStyleFormatPopupBtn(form, refreshPreview), tmplLbl);
  const body = document.createElement("div");
  body.dataset.objectName = "DlgNewStyle";
  body.append(buildStyleDialogMetaGrid(form, allStyles), buildStyleFormattingToolbar(form, refreshPreview), previewBox, summaryEl, bottomBar);
  openWriterFormDialog({
    title: t(existing ? "writer.stylesPane.modifyStyleTitle" : "writer.stylesPane.newStyleTitle"),
    dialogId: "wo-custom-style-dialog",
    body,
    widthPx: 480,
    onConfirm: () => commitNewOrModifiedStyle(pageEl, form, onMutated)
  });
}

function buildStyleRowMenu(pageEl: HTMLElement, style: StyleDefinition, rowEl: HTMLElement, onMutated: () => void): void {
  document.querySelectorAll(".wo-style-row-menu, .wo-style-item-menu").forEach((el) => el.remove());
  const menu = Object.assign(document.createElement("div"), { className: "wo-style-row-menu wo-style-item-menu", style: "position:fixed;z-index:95;background:var(--surface-bg, #ffffff);color:var(--text-primary, #1f2329);border:1px solid var(--border-color, #d0d7de);border-radius:4px;box-shadow:0 4px 12px rgba(0,0,0,0.18);padding:4px 0;min-width:170px;" });
  const rect = rowEl.getBoundingClientRect();
  menu.style.top = `${Math.min(window.innerHeight - 160, rect.bottom + 2)}px`;
  menu.style.left = `${Math.max(12, rect.right - 172)}px`;
  const count = findBlocksMatchingStyleId(pageEl, style.id).length;
  const items: Array<{ label: string; run: () => void }> = [
    {
      label: t("writer.stylesPane.actUpdateMatch"),
      run: () => {
        const blk = getSelectedBlockElements(pageEl)[0];
        if (blk) {
          const updated = updateStyleToMatchBlock(style.id, blk);
          if (updated) cascadeUpdateAllStyleInstances(pageEl, updated);
          onMutated();
          syncWriterStylePane(pageEl, onMutated);
        }
      }
    },
    { label: t("writer.stylesPane.actModify"), run: () => openNewOrModifyStyleDialog(pageEl, style.id, onMutated) },
    { label: t("writer.stylesPane.actSelectInstances", { count }), run: () => selectAllStyleInstances(pageEl, style.id) },
    { label: t("writer.stylesPane.actClearInstances", { count }), run: () => { clearInstancesByStyleId(pageEl, style.id); onMutated(); syncWriterStylePane(pageEl, onMutated); } }
  ];
  if (style.isCustom) {
    items.push({ label: t("writer.stylesPane.actDelete"), run: () => { deleteRegisteredStyle(style.id); syncWriterStylePane(pageEl, onMutated); } });
  }
  items.forEach((act) => {
    const btn = Object.assign(document.createElement("button"), { type: "button", className: "wo-popup-item", textContent: act.label });
    btn.style.color = "var(--text-primary, #1f2329)";
    btn.addEventListener("click", () => { menu.remove(); act.run(); });
    menu.appendChild(btn);
  });
  document.body.appendChild(menu);
}

function resolveStylePreviewColor(rawColor: string | undefined): string {
  if (!isPreviewEnabled || !rawColor) {
    return "var(--text-primary, #1f2329)";
  }
  const cleanHex = rawColor.trim().toLowerCase();
  if (cleanHex === "#1f2329" || cleanHex === "#000000" || cleanHex === "#000") {
    return "var(--text-primary, #1f2329)";
  }
  const isDarkTheme = typeof document !== "undefined" && document.documentElement.dataset.dsTheme === "dark";
  if (isDarkTheme && /^#[0-9a-f]{6}$/.test(cleanHex)) {
    const redCh = parseInt(cleanHex.slice(1, 3), 16);
    const greenCh = parseInt(cleanHex.slice(3, 5), 16);
    const blueCh = parseInt(cleanHex.slice(5, 7), 16);
    const maxChannel = Math.max(redCh, greenCh, blueCh);
    if (maxChannel < 95) return "var(--text-primary, #f1f5f9)";
    if (maxChannel < 135 && Math.max(redCh, greenCh, blueCh) - Math.min(redCh, greenCh, blueCh) < 28) {
      return "var(--text-secondary, #cbd5e1)";
    }
  }
  return rawColor;
}

function buildStyleListRow(pageEl: HTMLElement, style: StyleDefinition, isActive: boolean, onMutated: () => void): HTMLElement {
  const row = Object.assign(document.createElement("div"), { style: `display:flex;align-items:center;justify-content:space-between;padding:4px 6px;border-radius:4px;border:1px solid ${isActive ? "#3b82f6" : "transparent"};background:${isActive ? "rgba(59, 130, 246, 0.18)" : "var(--surface-bg, #ffffff)"};cursor:pointer;` });
  row.dataset.woStyleRow = style.id;
  const resolvedLabelColor = resolveStylePreviewColor(style.color);
  const labelBtn = Object.assign(document.createElement("button"), { type: "button", textContent: style.name, style: `border:none;background:transparent;text-align:left;flex:1;cursor:pointer;padding:2px 4px;font-size:${isPreviewEnabled ? Math.min(16, style.fontSizePt) : 12}px;font-weight:${isPreviewEnabled && style.isBold ? "700" : "400"};font-style:${isPreviewEnabled && style.isItalic ? "italic" : "normal"};color:${resolvedLabelColor};` });
  labelBtn.addEventListener("click", () => {
    applyStyleDefinitionToPage(pageEl, style);
    onMutated();
    syncWriterStylePane(pageEl, onMutated);
  });
  const menuBtn = Object.assign(document.createElement("button"), { type: "button", textContent: "▾", style: "border:none;background:transparent;cursor:pointer;color:var(--text-secondary, #5f6672);padding:0 4px;" });
  menuBtn.addEventListener("click", (ev) => { ev.stopPropagation(); buildStyleRowMenu(pageEl, style, row, onMutated); });
  row.append(labelBtn, menuBtn);
  return row;
}

function buildStylePaneHeader(pageEl: HTMLElement, onMutated: () => void): HTMLElement {
  const head = Object.assign(document.createElement("div"), { style: "display:flex;justify-content:space-between;align-items:center;padding:8px 12px;border-bottom:1px solid var(--border-color, #d0d7de);background:var(--shell-bg, #f8f9fb);" });
  head.appendChild(Object.assign(document.createElement("strong"), { textContent: t("writer.stylesPane.paneTitle"), style: "font-size:13px;color:var(--text-primary, #1f2329);" }));
  const closeBtn = Object.assign(document.createElement("button"), { type: "button", textContent: "×", style: "border:none;background:transparent;font-size:16px;cursor:pointer;color:var(--text-secondary, #5f6672);" });
  closeBtn.dataset.role = "close-style-pane";
  closeBtn.addEventListener("click", () => { isStylePaneOpen = false; syncWriterStylePane(pageEl, onMutated); });
  head.appendChild(closeBtn);
  return head;
}

function buildStylePaneTopActions(pageEl: HTMLElement, activeStyleId: string, onMutated: () => void): HTMLElement {
  const activeStyle = findStyleDefinitionById(activeStyleId);
  const topBox = Object.assign(document.createElement("div"), { style: "padding:8px 12px;border-bottom:1px solid var(--border-color, #d0d7de);display:flex;flex-direction:column;gap:6px;" });
  topBox.append(
    Object.assign(document.createElement("div"), { textContent: t("writer.stylesPane.selectedFormatLabel"), style: "font-size:11px;color:var(--text-secondary, #5f6672);" }),
    Object.assign(document.createElement("div"), { textContent: activeStyle?.name ?? t("shell.stylePresets.normal"), style: "padding:4px 8px;border:1px solid var(--border-color, #d0d7de);border-radius:3px;font-size:12px;background:var(--shell-bg, #f8f9fb);color:var(--text-primary, #1f2329);" })
  );
  const btnRow = Object.assign(document.createElement("div"), { style: "display:flex;gap:6px;" });
  const newBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("writer.stylesPane.newStyleBtn"), style: "flex:1;background:#3662ec;color:#ffffff;border-color:#3662ec;" });
  newBtn.dataset.objectName = "TPNewStyleBtn";
  newBtn.addEventListener("click", () => openNewOrModifyStyleDialog(pageEl, undefined, onMutated));
  const clearBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("writer.stylesPane.clearFormatBtn"), style: "flex:1;" });
  clearBtn.dataset.objectName = "TPClearFormattingBtn";
  clearBtn.addEventListener("click", () => { clearFormattingInSelection(pageEl); onMutated(); syncWriterStylePane(pageEl, onMutated); });
  btnRow.append(newBtn, clearBtn);
  topBox.appendChild(btnRow);
  return topBox;
}

function buildStylePaneBottomControls(pageEl: HTMLElement, onMutated: () => void): HTMLElement {
  const foot = Object.assign(document.createElement("div"), { style: "padding:8px 12px;border-top:1px solid var(--border-color, #d0d7de);background:var(--shell-bg, #f8f9fb);color:var(--text-primary, #1f2329);display:flex;flex-direction:column;gap:6px;font-size:12px;" });
  const prevChk = Object.assign(document.createElement("input"), { type: "checkbox", checked: isPreviewEnabled });
  prevChk.addEventListener("change", () => { isPreviewEnabled = prevChk.checked; syncWriterStylePane(pageEl, onMutated); });
  const prevLbl = Object.assign(document.createElement("label"), { style: "display:flex;align-items:center;gap:6px;cursor:pointer;color:var(--text-primary, #1f2329);" });
  prevLbl.append(prevChk, document.createTextNode(t("writer.stylesPane.showPreviews")));

  const showSel = Object.assign(document.createElement("select"), { style: "width:100%;height:24px;border:1px solid var(--border-color, #d0d7de);border-radius:3px;font-size:12px;background:var(--surface-bg, #ffffff);color:var(--text-primary, #1f2329);" });
  (["all", "valid", "inUse"] as const).forEach((mode) => {
    showSel.appendChild(Object.assign(document.createElement("option"), { value: mode, textContent: t(`writer.stylesPane.show_${mode}`) }));
  });
  showSel.value = styleShowMode;
  showSel.addEventListener("change", () => { styleShowMode = showSel.value as typeof styleShowMode; syncWriterStylePane(pageEl, onMutated); });
  foot.append(prevLbl, showSel);
  return foot;
}

export function syncWriterStylePane(pageEl: HTMLElement, onMutated: () => void): void {
  document.getElementById(STYLE_PANE_ID)?.remove();
  document.querySelectorAll(".wo-style-row-menu, .wo-style-item-menu").forEach((el) => el.remove());
  pageEl.classList.toggle("has-style-pane", isStylePaneOpen);
  if (!isStylePaneOpen) return;
  const outerHost = pageEl.parentElement?.parentElement;
  if (!outerHost) return;
  const pane = Object.assign(document.createElement("aside"), { id: STYLE_PANE_ID, style: "width:260px;min-width:240px;border-left:1px solid var(--border-color, #d0d7de);background:var(--surface-bg, #ffffff);color:var(--text-primary, #1f2329);display:flex;flex-direction:column;overflow:hidden;" });
  pane.dataset.objectName = "TpStyleFormatWidget";
  pane.dataset.woFindIgnore = "1";
  const activeStyleId = resolveBlockStyleId(getSelectedBlockElements(pageEl)[0] ?? null);
  const listWrap = Object.assign(document.createElement("div"), { style: "flex:1;overflow:auto;padding:6px 10px;display:flex;flex-direction:column;gap:2px;" });
  const allStyles = getAllStyleDefinitions().filter((style) => {
    if (styleShowMode === "inUse") return findBlocksMatchingStyleId(pageEl, style.id).length > 0;
    if (styleShowMode === "valid") return style.isQuickStyle || style.isCustom;
    return true;
  });
  allStyles.forEach((style) => listWrap.appendChild(buildStyleListRow(pageEl, style, style.id === activeStyleId, onMutated)));
  pane.append(buildStylePaneHeader(pageEl, onMutated), buildStylePaneTopActions(pageEl, activeStyleId, onMutated), listWrap, buildStylePaneBottomControls(pageEl, onMutated));
  outerHost.appendChild(pane);
}

export function toggleWriterStylePane(pageEl: HTMLElement, onMutated: () => void): void {
  isStylePaneOpen = !isStylePaneOpen;
  syncWriterStylePane(pageEl, onMutated);
}

export function refreshStylePaneIfOpen(pageEl: HTMLElement, onMutated: () => void): void {
  if (isStylePaneOpen) syncWriterStylePane(pageEl, onMutated);
}
