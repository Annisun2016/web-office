/**
 * 中文版式 5 项对话框 + 字符缩放：
 * 带圈字符（EncloseCharactersDlg）、拼音指南（DlgPhoneticGuide）、
 * 合并字符（DlgCombineCharacters）、双行合一（DlgTwoLinesInOne）、调整宽度（DlgFitText）。
 */

import { showCommandExecutionToast, showNativeDialogModal } from "../components/RibbonPopupMenu";
import { openWriterFormDialog } from "../components/WriterFormDialog";
import { isEnglishLocale, t } from "../i18n";
import { applyOfficialToneSandhi } from "./WoWordArtAndSegmentEngine";
import { ensureChineseDictAndThemesLoaded, resolveCharContextualPinyin } from "./WoWordToolsAndChineseEngine";
import {
  buildCombineCharsHtml,
  buildEncloseCharHtml,
  buildPhoneticRubyHtml,
  buildTwoLinesHtml,
  COMBINE_CHAR_MAX_COUNT,
  ENCLOSE_SHAPES,
  escapeAsianHtml,
  parseAndValidateFitWidthPt,
  validateCombineCharsText,
  validateEncloseText,
  validatePhoneticOffsetPt,
  type EncloseShapeKind,
  type EncloseSizeMode,
  type FitWidthUnit,
  type PhoneticAlignKind,
  type PhoneticCharEntry,
  type TwoLinesBracketKind
} from "./AsianLayoutModel";
import {
  applyInlineCssToSelection,
  insertHtmlAtActiveCaret,
  peekWriterRange
} from "./WriterSelectionEngine";

function getSelectedTextTrimmed(pageEl: HTMLElement): string {
  const active = peekWriterRange(pageEl);
  return active ? active.toString().replace(/\u200B/g, "").trim() : "";
}

function makeLabeledRow(labelText: string, ctrl: HTMLElement): HTMLDivElement {
  const row = document.createElement("div");
  row.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:10px;font-size:12px;";
  const label = document.createElement("span");
  label.textContent = labelText;
  row.append(label, ctrl);
  return row;
}

function buildSelectBox(name: string, options: ReadonlyArray<readonly [string, string]>, current: string): HTMLSelectElement {
  const sel = document.createElement("select");
  sel.dataset.objectName = name;
  sel.style.cssText = "width:160px;height:26px;border:1px solid #cbd5e1;border-radius:3px;font-size:12px;padding:0 6px;";
  for (const [val, text] of options) {
    sel.appendChild(Object.assign(document.createElement("option"), { value: val, textContent: text, selected: val === current }));
  }
  sel.value = current;
  return sel;
}

function buildInputBox(name: string, value: string, widthPx = 156): HTMLInputElement {
  const input = Object.assign(document.createElement("input"), { type: "text", value });
  input.dataset.objectName = name;
  input.style.cssText = `width:${widthPx}px;height:26px;border:1px solid #cbd5e1;border-radius:3px;font-size:12px;padding:0 6px;box-sizing:border-box;`;
  return input;
}

function buildEncloseDialogBody(
  textInput: HTMLInputElement,
  onStateChange: (mode: EncloseSizeMode, shape: EncloseShapeKind) => void
): HTMLElement {
  let mode: EncloseSizeMode = "shrink";
  let shape: EncloseShapeKind = "circle";
  const modeSel = buildSelectBox(
    "encloseStyle",
    [["none", t("writer.asianLayout.encloseNone")], ["shrink", t("writer.asianLayout.encloseShrink")], ["enlarge", t("writer.asianLayout.encloseEnlarge")]],
    mode
  );
  const shapeSel = buildSelectBox("encloseShape", ENCLOSE_SHAPES.map((item) => [item, t(`writer.asianLayout.shape_${item}`)]), shape);
  const preview = Object.assign(document.createElement("div"), { style: "padding:10px;border:1px solid #e2e8f0;border-radius:4px;text-align:center;min-height:36px;" });
  const refresh = (): void => { preview.innerHTML = buildEncloseCharHtml(textInput.value || "1", shape, mode); };
  textInput.addEventListener("input", refresh);
  modeSel.addEventListener("change", () => { mode = modeSel.value as EncloseSizeMode; onStateChange(mode, shape); refresh(); });
  shapeSel.addEventListener("change", () => { shape = shapeSel.value as EncloseShapeKind; onStateChange(mode, shape); refresh(); });
  refresh();
  const body = document.createElement("div");
  body.dataset.objectName = "EncloseCharactersDlg";
  body.style.cssText = "display:flex;flex-direction:column;gap:8px;";
  body.append(makeLabeledRow(t("writer.asianLayout.encloseTextLabel"), textInput), makeLabeledRow(t("writer.asianLayout.encloseStyleLabel"), modeSel), makeLabeledRow(t("writer.asianLayout.encloseShapeLabel"), shapeSel), preview);
  return body;
}

/** 带圈字符对话框：支持无/缩小文字/增大圈号 + 4 种圈号及实时预览。 */
export function openWriterEncloseCharactersDialog(pageEl: HTMLElement, onApplied: () => void): void {
  let mode: EncloseSizeMode = "shrink";
  let shape: EncloseShapeKind = "circle";
  const initialText = Array.from(getSelectedTextTrimmed(pageEl)).slice(0, 2).join("") || "1";
  const textInput = buildInputBox("txtText", initialText, 120);
  const body = buildEncloseDialogBody(textInput, (nextMode, nextShape) => {
    mode = nextMode;
    shape = nextShape;
  });
  openWriterFormDialog({
    title: t("writer.asianLayout.encloseTitle"),
    dialogId: "wo-enclose-dialog",
    body,
    widthPx: 340,
    onConfirm: () => {
      const check = validateEncloseText(textInput.value);
      if (!check.isValid) {
        showNativeDialogModal(t("writer.common.appTitle"), `<p>${escapeAsianHtml(t("writer.asianLayout.encloseLenError"))}</p>`);
        return false;
      }
      insertHtmlAtActiveCaret(pageEl, buildEncloseCharHtml(check.chars, shape, mode));
      onApplied();
      return true;
    }
  });
}

function buildDefaultPhoneticEntries(text: string, isGroupMode: boolean): PhoneticCharEntry[] {
  const chars = Array.from(text);
  const pinyins = applyOfficialToneSandhi(chars, chars.map((_char, idx) => resolveCharContextualPinyin(text, idx)));
  if (isGroupMode) return [{ base: text, ruby: pinyins.join(" ") }];
  return chars.map((ch, idx) => ({ base: ch, ruby: pinyins[idx] ?? "" }));
}

function renderPhoneticRowsTable(
  container: HTMLElement,
  entries: PhoneticCharEntry[],
  onFocusRuby: (input: HTMLInputElement) => void
): void {
  if (typeof document === "undefined") return;
  container.replaceChildren();
  entries.forEach((entry, idx) => {
    const row = document.createElement("div");
    row.style.cssText = "display:flex;gap:8px;align-items:center;";
    const baseInput = buildInputBox(`baseChar_${idx}`, entry.base, 110);
    const rubyInput = buildInputBox(`rubyChar_${idx}`, entry.ruby, 150);
    baseInput.addEventListener("input", () => { entry.base = baseInput.value; });
    rubyInput.addEventListener("input", () => { entry.ruby = rubyInput.value; });
    rubyInput.addEventListener("focus", () => onFocusRuby(rubyInput));
    row.append(baseInput, rubyInput);
    container.appendChild(row);
  });
}

function buildPhoneticSideButtons(
  onToggleGroup: () => void,
  onClearAll: () => void,
  onResetDefault: () => void,
  onAppendTone: () => void
): HTMLElement {
  const box = document.createElement("div");
  box.style.cssText = "display:flex;flex-wrap:wrap;gap:6px;";
  const specs: ReadonlyArray<readonly [string, string, () => void]> = [
    ["btnGroupOrMono", "writer.asianLayout.phoneticGroupBtn", onToggleGroup],
    ["btnClearAll", "writer.asianLayout.phoneticClearBtn", onClearAll],
    ["btnDefaultReading", "writer.asianLayout.phoneticDefaultBtn", onResetDefault],
    ["btnTone", "writer.asianLayout.phoneticToneBtn", onAppendTone]
  ];
  for (const [objName, labelKey, handler] of specs) {
    const btn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t(labelKey) });
    btn.dataset.objectName = objName;
    btn.addEventListener("click", handler);
    box.appendChild(btn);
  }
  return box;
}

interface PhoneticFormOptions {
  alignMode: PhoneticAlignKind;
  fontName: string;
  sizePt: number;
  offsetPt: number;
}

function buildPhoneticOptionsRows(opts: PhoneticFormOptions): { rows: HTMLElement[]; offsetInput: HTMLInputElement } {
  const alignSel = buildSelectBox(
    "cmbAlign",
    [["center", t("writer.asianLayout.alignCenter")], ["left", t("writer.asianLayout.alignLeft")], ["right", t("writer.asianLayout.alignRight")], ["justify", t("writer.asianLayout.alignJustify")]],
    opts.alignMode
  );
  const fontOpts: ReadonlyArray<readonly [string, string]> = isEnglishLocale()
    ? [["Calibri", "Calibri"], ["Arial", "Arial"], ["Times New Roman", "Times New Roman"]]
    : [["宋体", "宋体"], ["黑体", "黑体"], ["微软雅黑", "微软雅黑"], ["Arial", "Arial"]];
  const fontSel = buildSelectBox("cmbFont", fontOpts, opts.fontName);
  const sizeInput = buildInputBox("cmbSize", String(opts.sizePt), 72);
  const offsetInput = buildInputBox("txtOffset", String(opts.offsetPt), 72);
  alignSel.addEventListener("change", () => { opts.alignMode = alignSel.value as PhoneticAlignKind; });
  fontSel.addEventListener("change", () => { opts.fontName = fontSel.value; });
  sizeInput.addEventListener("input", () => { opts.sizePt = Math.max(4, Number.parseFloat(sizeInput.value) || 6); });
  offsetInput.addEventListener("input", () => { opts.offsetPt = Number.parseFloat(offsetInput.value) || 0; });
  return {
    rows: [
      makeLabeledRow(t("writer.asianLayout.phoneticAlignLabel"), alignSel),
      makeLabeledRow(t("writer.asianLayout.phoneticFontLabel"), fontSel),
      makeLabeledRow(t("writer.asianLayout.phoneticSizeLabel"), sizeInput),
      makeLabeledRow(t("writer.asianLayout.phoneticOffsetLabel"), offsetInput)
    ],
    offsetInput
  };
}

function buildPhoneticDialogBody(selectedText: string, opts: PhoneticFormOptions, onGetEntries: (getter: () => PhoneticCharEntry[]) => void): { body: HTMLElement; offsetInput: HTMLInputElement } {
  let isGroupMode = false;
  let entries: PhoneticCharEntry[] = Array.from(selectedText).map((ch) => ({ base: ch, ruby: "" }));
  let focusedRubyInput: HTMLInputElement | null = null;
  onGetEntries(() => entries);
  const listHost = document.createElement("div");
  listHost.dataset.objectName = "phoneticTable";
  listHost.style.cssText = "max-height:140px;overflow-y:auto;display:flex;flex-direction:column;gap:6px;padding:6px;border:1px solid #e2e8f0;border-radius:4px;";
  const repaint = (): void => { renderPhoneticRowsTable(listHost, entries, (inp) => { focusedRubyInput = inp; }); };
  repaint();
  void ensureChineseDictAndThemesLoaded().then(() => { entries = buildDefaultPhoneticEntries(selectedText, isGroupMode); repaint(); });
  const sideActions = buildPhoneticSideButtons(
    () => { isGroupMode = !isGroupMode; entries = buildDefaultPhoneticEntries(selectedText, isGroupMode); repaint(); },
    () => { entries.forEach((item) => { item.ruby = ""; }); repaint(); },
    () => { entries = buildDefaultPhoneticEntries(selectedText, isGroupMode); repaint(); },
    () => { if (focusedRubyInput) { focusedRubyInput.value += "ˉ"; focusedRubyInput.dispatchEvent(new Event("input")); } }
  );
  const optControls = buildPhoneticOptionsRows(opts);
  const body = document.createElement("div");
  body.dataset.objectName = "DlgPhoneticGuide";
  body.style.cssText = "display:flex;flex-direction:column;gap:8px;";
  body.append(listHost, sideActions, ...optControls.rows);
  return { body, offsetInput: optControls.offsetInput };
}

/** 打开对照原版的拼音指南对话框，异步加载词库推算逐字注音并生成 `<ruby>` 标记。 */
export function openWriterPhoneticGuideDialog(pageEl: HTMLElement, onApplied: () => void): void {
  const selectedText = getSelectedTextTrimmed(pageEl);
  if (!selectedText) {
    showNativeDialogModal(t("writer.common.appTitle"), `<p>${escapeAsianHtml(t("writer.asianLayout.phoneticEmptyError"))}</p>`);
    return;
  }
  const defaultFont = isEnglishLocale() ? "Calibri" : "宋体";
  const opts: PhoneticFormOptions = { alignMode: "center", fontName: defaultFont, sizePt: 6, offsetPt: 0 };
  let readEntries = (): PhoneticCharEntry[] => [];
  const { body, offsetInput } = buildPhoneticDialogBody(selectedText, opts, (getter) => { readEntries = getter; });
  openWriterFormDialog({
    title: t("writer.asianLayout.phoneticTitle"),
    dialogId: "wo-phonetic-dialog",
    body,
    widthPx: 380,
    onConfirm: () => {
      const parsedOffset = Number.parseFloat(offsetInput.value);
      if (!validatePhoneticOffsetPt(parsedOffset)) {
        showNativeDialogModal(t("writer.common.appTitle"), `<p>${escapeAsianHtml(t("writer.asianLayout.phoneticOffsetError"))}</p>`);
        return false;
      }
      const rubyHtml = buildPhoneticRubyHtml(readEntries(), opts.alignMode, opts.fontName, opts.sizePt, parsedOffset);
      if (rubyHtml) insertHtmlAtActiveCaret(pageEl, rubyHtml);
      onApplied();
      return true;
    }
  });
}

/** 合并字符对话框（不超过 6 字上下双排紧凑排布）。 */
export function openWriterCombineCharactersDialog(pageEl: HTMLElement, onApplied: () => void): void {
  const isEn = isEnglishLocale();
  const initial = Array.from(getSelectedTextTrimmed(pageEl)).slice(0, COMBINE_CHAR_MAX_COUNT).join("") || (isEn ? "AB" : "合并");
  const textInput = buildInputBox("txtCombineText", initial, 160);
  const fontOptions: ReadonlyArray<readonly [string, string]> = isEn
    ? [["Calibri", "Calibri"], ["Arial", "Arial"], ["Times New Roman", "Times New Roman"]]
    : [["宋体", "宋体"], ["黑体", "黑体"], ["楷体", "楷体"]];
  const fontSel = buildSelectBox("cmbCombineFont", fontOptions, isEn ? "Calibri" : "宋体");
  const sizeInput = buildInputBox("cmbCombineSize", "10.5", 80);
  const body = document.createElement("div");
  body.dataset.objectName = "DlgCombineCharacters";
  body.style.cssText = "display:flex;flex-direction:column;gap:8px;";
  body.append(
    makeLabeledRow(t("writer.asianLayout.combineTextLabel"), textInput),
    makeLabeledRow(t("writer.asianLayout.phoneticFontLabel"), fontSel),
    makeLabeledRow(t("writer.asianLayout.phoneticSizeLabel"), sizeInput)
  );
  openWriterFormDialog({
    title: t("writer.asianLayout.combineTitle"),
    dialogId: "wo-combine-chars-dialog",
    body,
    widthPx: 340,
    onConfirm: () => {
      const check = validateCombineCharsText(textInput.value);
      if (!check.isValid) {
        showNativeDialogModal(t("writer.common.appTitle"), `<p>${escapeAsianHtml(t("writer.asianLayout.combineLenError", { max: COMBINE_CHAR_MAX_COUNT }))}</p>`);
        return false;
      }
      const ptVal = Math.max(6, Number.parseFloat(sizeInput.value) || 10.5);
      insertHtmlAtActiveCaret(pageEl, buildCombineCharsHtml(check.chars, fontSel.value, ptVal));
      onApplied();
      return true;
    }
  });
}

/** 双行合一对话框：支持无/()/[]/<>/{} 五种括号包裹的双行堆叠。 */
export function openWriterTwoLinesDialog(pageEl: HTMLElement, onApplied: () => void): void {
  const initial = getSelectedTextTrimmed(pageEl) || (isEnglishLocale() ? "Two Lines" : "双行合一");
  const textInput = buildInputBox("txtTwoLinesText", initial, 160);
  const bracketSel = buildSelectBox(
    "cmbBracketStyle",
    [["none", t("writer.asianLayout.bracketNone")], ["paren", "()"], ["square", "[]"], ["angle", "<>"], ["curly", "{}"]],
    "none"
  );
  const body = document.createElement("div");
  body.dataset.objectName = "DlgTwoLinesInOne";
  body.style.cssText = "display:flex;flex-direction:column;gap:8px;";
  body.append(
    makeLabeledRow(t("writer.asianLayout.twoLinesTextLabel"), textInput),
    makeLabeledRow(t("writer.asianLayout.twoLinesBracketLabel"), bracketSel)
  );
  openWriterFormDialog({
    title: t("writer.asianLayout.twoLinesTitle"),
    dialogId: "wo-two-lines-dialog",
    body,
    widthPx: 340,
    onConfirm: () => {
      const clean = textInput.value.trim();
      if (!clean) return false;
      insertHtmlAtActiveCaret(pageEl, buildTwoLinesHtml(clean, bracketSel.value as TwoLinesBracketKind));
      onApplied();
      return true;
    }
  });
}

function buildFitTextDialogBody(): { body: HTMLElement; widthInput: HTMLInputElement; unitSel: HTMLSelectElement; clearBtn: HTMLButtonElement } {
  const widthInput = buildInputBox("txtNewWidth", "42", 100);
  const unitSel = buildSelectBox(
    "cmbFitUnit",
    [["pt", t("writer.asianLayout.unitPt")], ["ch", t("writer.asianLayout.unitCh")], ["mm", t("writer.asianLayout.unitMm")], ["cm", t("writer.asianLayout.unitCm")]],
    "pt"
  );
  const clearBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("writer.asianLayout.fitClearBtn") });
  clearBtn.dataset.objectName = "btnDeleteFit";
  const body = document.createElement("div");
  body.dataset.objectName = "DlgFitText";
  body.style.cssText = "display:flex;flex-direction:column;gap:8px;";
  body.append(makeLabeledRow(t("writer.asianLayout.fitNewWidthLabel"), widthInput), makeLabeledRow(t("writer.asianLayout.fitUnitLabel"), unitSel), clearBtn);
  return { body, widthInput, unitSel, clearBtn };
}

/** 调整宽度对话框：支持数值校验与清除既有宽度限制。 */
export function openWriterFitTextDialog(pageEl: HTMLElement, onApplied: () => void): void {
  const { body, widthInput, unitSel, clearBtn } = buildFitTextDialogBody();
  const closeDialog = openWriterFormDialog({
    title: t("writer.asianLayout.fitTitle"),
    dialogId: "wo-fit-text-dialog",
    body,
    widthPx: 330,
    onConfirm: () => {
      const parsed = parseAndValidateFitWidthPt(widthInput.value, unitSel.value as FitWidthUnit);
      if (!parsed.isValid) {
        showNativeDialogModal(t("writer.common.appTitle"), `<p>${escapeAsianHtml(t("writer.asianLayout.fitRangeError"))}</p>`);
        return false;
      }
      applyInlineCssToSelection(
        pageEl,
        { display: "inline-block", "min-width": `${parsed.widthPt}pt`, "text-align": "justify", "text-align-last": "justify" },
        ["min-width", "text-align", "text-align-last"]
      );
      onApplied();
      return true;
    }
  });
  clearBtn.addEventListener("click", () => {
    applyInlineCssToSelection(pageEl, {}, ["min-width", "text-align", "text-align-last", "display"]);
    closeDialog();
    onApplied();
  });
}

/** 字符缩放命令：设置所选文本横向比例（200% ~ 33%）。 */
export function applyCharacterScalingPercent(pageEl: HTMLElement, percent: number): void {
  const safePercent = Math.max(33, Math.min(200, Math.round(percent)));
  if (safePercent === 100) {
    applyInlineCssToSelection(pageEl, {}, ["transform", "display"]);
  } else {
    const scaleRatio = (safePercent / 100).toFixed(2);
    applyInlineCssToSelection(
      pageEl,
      { display: "inline-block", transform: `scaleX(${scaleRatio})`, "transform-origin": "left center" },
      ["transform", "transform-origin", "display"]
    );
  }
  showCommandExecutionToast(t("writer.asianLayout.charScaleAppliedToast", { percent: safePercent }));
}
