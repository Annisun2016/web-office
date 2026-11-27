/**
 * 脚注与尾注核心引擎：
 * - 拆分页底物理脚注（data-wo-footnote-ref）与文末尾注（data-wo-endnote-ref）模型
 * - 支持 5 种编号格式、起始编号、连续/每节/每页重编规则与自定义标记
 * - 实现原版 DlgFootAndEndnote 与 DlgConvertNotes（脚注/尾注互转）及注释分隔线显隐控制
 */

import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { openWriterFormDialog } from "../components/WriterFormDialog";
import { t } from "../i18n";
import { formatNoteSequenceMarker, type NoteNumberFormat } from "./FieldNumberFormat";
import { insertHtmlAfterSelectionWithoutDeleting } from "./WriterSelectionEngine";

export { formatNoteSequenceMarker, type NoteNumberFormat };

export type NoteKind = "footnote" | "endnote";
export type NoteNumberingRule = "continuous" | "eachSection" | "eachPage";
export type NoteConvertMode = "fnToEn" | "enToFn" | "swap";

export interface NotesGlobalSettings {
  defaultKind: NoteKind;
  footnotePos: "bottomOfPage" | "belowText";
  endnotePos: "endOfDoc" | "endOfSection";
  footnoteFormat: NoteNumberFormat;
  endnoteFormat: NoteNumberFormat;
  customMark: string;
  startAt: number;
  endnoteStartAt?: number;
  numberingRule: NoteNumberingRule;
  endnoteNumberingRule?: NoteNumberingRule;
  isSeparatorVisible: boolean;
}

export function createDefaultNotesGlobalSettings(): NotesGlobalSettings {
  return {
    defaultKind: "footnote",
    footnotePos: "bottomOfPage",
    endnotePos: "endOfDoc",
    footnoteFormat: "arabic",
    endnoteFormat: "romanLower",
    customMark: "",
    startAt: 1,
    endnoteStartAt: 1,
    numberingRule: "continuous",
    endnoteNumberingRule: "continuous",
    isSeparatorVisible: true
  };
}

let notesSettings: NotesGlobalSettings = createDefaultNotesGlobalSettings();

function escapeHtmlAttr(raw: string): string {
  return raw.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function noteFormatToOpenXml(format: NoteNumberFormat): string {
  switch (format) {
    case "arabic": return "decimal";
    case "circled": return "decimalEnclosedCircle";
    case "romanLower": return "lowerRoman";
    case "romanUpper": return "upperRoman";
    case "alphaLower": return "lowerLetter";
    case "alphaUpper": return "upperLetter";
    case "symbol": return "symbol";
  }
}

export function openXmlToNoteFormat(val: string | undefined): NoteNumberFormat {
  switch (val) {
    case "decimal": return "arabic";
    case "decimalEnclosedCircle": return "circled";
    case "lowerRoman": return "romanLower";
    case "upperRoman": return "romanUpper";
    case "lowerLetter": return "alphaLower";
    case "upperLetter": return "alphaUpper";
    case "symbol": return "symbol";
    default: return "arabic";
  }
}

export function numberingRuleToOpenXml(rule: NoteNumberingRule): string {
  switch (rule) {
    case "continuous": return "continuous";
    case "eachSection": return "eachSect";
    case "eachPage": return "eachPage";
  }
}

export function openXmlToNumberingRule(val: string | undefined): NoteNumberingRule {
  switch (val) {
    case "continuous": return "continuous";
    case "eachSect": return "eachSection";
    case "eachPage": return "eachPage";
    default: return "continuous";
  }
}

export function getNotesGlobalSettings(): NotesGlobalSettings {
  return { ...notesSettings };
}

export function updateNotesGlobalSettings(patch: Partial<NotesGlobalSettings>): void {
  const next: NotesGlobalSettings = { ...notesSettings, ...patch };
  if (patch.startAt !== undefined && patch.endnoteStartAt === undefined) {
    next.endnoteStartAt = patch.startAt;
  }
  if (patch.numberingRule !== undefined && patch.endnoteNumberingRule === undefined) {
    next.endnoteNumberingRule = patch.numberingRule;
  }
  notesSettings = next;
}

export function resetNotesGlobalSettings(): void {
  notesSettings = createDefaultNotesGlobalSettings();
}

export function isNoteSeparatorVisible(): boolean {
  return notesSettings.isSeparatorVisible;
}

export function hasAnyNotesInPage(pageEl: HTMLElement): boolean {
  return Boolean(pageEl.querySelector("sup[data-wo-footnote-ref], sup[data-wo-endnote-ref]"));
}

/** 切换脚注/尾注分隔线显示状态（兼顾页面视图当页脚注分隔线与 Web 视图独立分隔线）。 */
export function toggleNoteSeparatorInPage(pageEl: HTMLElement): void {
  if (!hasAnyNotesInPage(pageEl)) {
    const standalone = pageEl.querySelector<HTMLElement>("[data-wo-note-sep]");
    if (standalone) {
      standalone.remove();
      showCommandExecutionToast(t("writer.notesDlg.separatorHiddenToast"));
      return;
    }
    const sep = document.createElement("hr");
    sep.dataset.woNoteSep = "1";
    sep.dataset.woFindIgnore = "1";
    sep.style.cssText = "width:34%;margin:24px auto 8px 0;border:none;border-top:1.5px solid #475569;";
    pageEl.appendChild(sep);
    showCommandExecutionToast(t("writer.notesDlg.separatorShownToast"));
    return;
  }
  notesSettings.isSeparatorVisible = !notesSettings.isSeparatorVisible;
  pageEl.classList.toggle("wo-hide-note-separator", !notesSettings.isSeparatorVisible);
  const enDiv = pageEl.querySelector<HTMLElement>(".wo-endnote-divider");
  if (enDiv) enDiv.style.display = notesSettings.isSeparatorVisible ? "" : "none";
  showCommandExecutionToast(
    t(notesSettings.isSeparatorVisible ? "writer.notesDlg.separatorShownToast" : "writer.notesDlg.separatorHiddenToast")
  );
}

function ensureNoteStoreSection(pageEl: HTMLElement, kind: NoteKind): HTMLElement {
  const cls = kind === "footnote" ? "wo-footnote-store" : "wo-endnote-section";
  let sec = pageEl.querySelector<HTMLElement>(`section.${cls}`);
  if (!sec) {
    sec = document.createElement("section");
    sec.className = cls;
    if (kind === "footnote") sec.dataset.woFootnoteStore = "1";
    const divider = document.createElement("hr");
    divider.className = kind === "footnote" ? "wo-footnote-divider" : "wo-endnote-divider";
    sec.appendChild(divider);
    pageEl.appendChild(sec);
  }
  return sec;
}

function extractEditableTextFromNoteItem(itemEl: HTMLElement, isEndnote: boolean): string {
  const editableEl = itemEl.querySelector?.("[contenteditable]");
  if (editableEl) {
    return (editableEl.textContent ?? "").trim();
  }
  const rawFull = itemEl.textContent ?? "";
  if (isEndnote) {
    return rawFull.replace(/^(?:\[\d+\]|\(\d+\)|[ivxlcdmIVXLCDM]+|[①-⑳]|[a-zA-Z]+|[*†‡§‖¶]+)\s*↑?\s*/, "").trim();
  }
  return rawFull.replace(/^(?:\[\d+\]|\(\d+\)|[ivxlcdmIVXLCDM]+|[①-⑳]|[a-zA-Z]+|[*†‡§‖¶]+)\s*/, "").trim();
}

export function syncEditedNoteItemsBackToSupRefs(container: HTMLElement): void {
  container.querySelectorAll<HTMLElement>(".wo-footnote-item").forEach((itemEl) => {
    const idNum = (itemEl.id || "").replace("wo-fn-note-", "").trim();
    if (!idNum) return;
    const editedText = extractEditableTextFromNoteItem(itemEl, false);
    const targetSup =
      container.querySelector<HTMLElement>(`#wo-fn-ref-${idNum}`) ??
      container.querySelector<HTMLElement>(`sup[data-wo-footnote-ref="${idNum}"]`);
    if (targetSup) {
      setNoteMetaAttr(targetSup, "data-wo-footnote-text", "woFootnoteText", editedText);
    }
  });
  container.querySelectorAll<HTMLElement>(".wo-endnote-item").forEach((itemEl) => {
    const idNum = (itemEl.id || "").replace("wo-en-note-", "").trim();
    if (!idNum) return;
    const editedText = extractEditableTextFromNoteItem(itemEl, true);
    const targetSup =
      container.querySelector<HTMLElement>(`#wo-en-ref-${idNum}`) ??
      container.querySelector<HTMLElement>(`sup[data-wo-endnote-ref="${idNum}"]`);
    if (targetSup) {
      setNoteMetaAttr(targetSup, "data-wo-endnote-text", "woEndnoteText", editedText);
    }
  });
}

function renumberFootnotesInGroup(container: HTMLElement, startAt: number): void {
  syncEditedNoteItemsBackToSupRefs(container);
  const fnRefs = Array.from(container.querySelectorAll<HTMLElement>("sup[data-wo-footnote-ref]"));
  if (fnRefs.length === 0) return;
  const fnStore = ensureNoteStoreSection(container, "footnote");
  fnStore.querySelectorAll(".wo-footnote-item").forEach((el) => el.remove());
  fnRefs.forEach((sup, idx) => {
    const num = startAt + idx;
    const marker = formatNoteSequenceMarker(num, notesSettings.footnoteFormat, notesSettings.customMark);
    const noteText = sup.getAttribute?.("data-wo-footnote-text") ?? sup.dataset.woFootnoteText ?? t("writer.notesDlg.defaultFootnoteText");
    sup.id = `wo-fn-ref-${idx + 1}`;
    setNoteMetaAttr(sup, "data-wo-footnote-ref", "woFootnoteRef", String(idx + 1));
    setNoteMetaAttr(sup, "data-wo-footnote-marker", "woFootnoteMarker", marker);
    setNoteMetaAttr(sup, "data-wo-footnote-text", "woFootnoteText", noteText);
    sup.textContent = marker;
    const row = document.createElement("div");
    row.id = `wo-fn-note-${idx + 1}`;
    row.className = "wo-footnote-item";
    row.innerHTML = `<span class="wo-footnote-back">${escapeHtmlAttr(marker)}</span> <span contenteditable="true">${escapeHtmlAttr(noteText)}</span>`;
    fnStore.appendChild(row);
  });
}

/**
 * 跨容器/跨文档执行全量重编号（支持连续、每节重排与每页重排）。
 */
export function renumberAllNotesInDocument(
  rootEl: HTMLElement,
  options?: Partial<NotesGlobalSettings>
): void {
  if (options) updateNotesGlobalSettings(options);
  const rule = notesSettings.numberingRule;
  if (rule === "eachPage") {
    const pages = Array.from(rootEl.querySelectorAll<HTMLElement>(".wo-page-item, [data-wo-page], .wo-page-container"));
    if (pages.length > 0) {
      for (const p of pages) renumberFootnotesInGroup(p, notesSettings.startAt);
      renumberEndnotesInPage(rootEl);
      return;
    }
  } else if (rule === "eachSection") {
    const sects = Array.from(rootEl.querySelectorAll<HTMLElement>("section[data-wo-section], .wo-section-container"));
    if (sects.length > 0) {
      for (const s of sects) renumberFootnotesInGroup(s, notesSettings.startAt);
      renumberEndnotesInPage(rootEl);
      return;
    }
  }
  renumberAllNotesInPage(rootEl);
}

/** 根据当前设置重新计算并同步全篇脚注与尾注编号及底部列表。 */
export function renumberAllNotesInPage(pageEl: HTMLElement): void {
  syncEditedNoteItemsBackToSupRefs(pageEl);
  const fnRefs = Array.from(pageEl.querySelectorAll<HTMLElement>("sup[data-wo-footnote-ref]"));
  const fnStore = fnRefs.length > 0 ? ensureNoteStoreSection(pageEl, "footnote") : pageEl.querySelector<HTMLElement>("section.wo-footnote-store");
  if (fnStore) {
    fnStore.querySelectorAll(".wo-footnote-item").forEach((el) => el.remove());
    fnRefs.forEach((sup, idx) => {
      const num = notesSettings.startAt + idx;
      const marker = formatNoteSequenceMarker(num, notesSettings.footnoteFormat, notesSettings.customMark);
      const noteText = sup.getAttribute?.("data-wo-footnote-text") ?? sup.dataset.woFootnoteText ?? t("writer.notesDlg.defaultFootnoteText");
      sup.id = `wo-fn-ref-${idx + 1}`;
      setNoteMetaAttr(sup, "data-wo-footnote-ref", "woFootnoteRef", String(idx + 1));
      setNoteMetaAttr(sup, "data-wo-footnote-marker", "woFootnoteMarker", marker);
      setNoteMetaAttr(sup, "data-wo-footnote-text", "woFootnoteText", noteText);
      sup.textContent = marker;
      const row = document.createElement("div");
      row.id = `wo-fn-note-${idx + 1}`;
      row.className = "wo-footnote-item";
      row.innerHTML = `<span class="wo-footnote-back">${escapeHtmlAttr(marker)}</span> <span contenteditable="true">${escapeHtmlAttr(noteText)}</span>`;
      fnStore.appendChild(row);
    });
    if (fnRefs.length === 0) fnStore.remove();
  }
  renumberEndnotesInPage(pageEl);
}

function setNoteMetaAttr(el: HTMLElement, attr: string, camelKey: string, val: string): void {
  if (typeof el.setAttribute === "function") el.setAttribute(attr, val);
  else if (el.dataset) el.dataset[camelKey] = val;
}

export function syncNotesMetaAttributesInPage(pageEl: HTMLElement): void {
  let meta = pageEl.querySelector<HTMLElement>(".wo-notes-config-meta");
  if (!meta) {
    if (typeof document === "undefined") return;
    meta = document.createElement("div");
    meta.className = "wo-notes-config-meta";
    if (typeof meta.setAttribute === "function") {
      meta.setAttribute("style", "display:none;");
      meta.setAttribute("contenteditable", "false");
    } else if (meta.style) {
      meta.style.display = "none";
    }
    if (typeof pageEl.prepend === "function") pageEl.prepend(meta);
    else pageEl.appendChild(meta);
  }
  const enStart = notesSettings.endnoteStartAt ?? notesSettings.startAt;
  const enRule = notesSettings.endnoteNumberingRule ?? notesSettings.numberingRule;
  setNoteMetaAttr(meta, "data-wo-footnote-pos", "woFootnotePos", notesSettings.footnotePos === "belowText" ? "beneathText" : "pageBottom");
  setNoteMetaAttr(meta, "data-wo-footnote-format", "woFootnoteFormat", noteFormatToOpenXml(notesSettings.footnoteFormat));
  setNoteMetaAttr(meta, "data-wo-footnote-start", "woFootnoteStart", String(notesSettings.startAt));
  setNoteMetaAttr(meta, "data-wo-footnote-restart", "woFootnoteRestart", numberingRuleToOpenXml(notesSettings.numberingRule));
  setNoteMetaAttr(meta, "data-wo-endnote-pos", "woEndnotePos", notesSettings.endnotePos === "endOfSection" ? "sectEnd" : "docEnd");
  setNoteMetaAttr(meta, "data-wo-endnote-format", "woEndnoteFormat", noteFormatToOpenXml(notesSettings.endnoteFormat));
  setNoteMetaAttr(meta, "data-wo-endnote-start", "woEndnoteStart", String(enStart));
  setNoteMetaAttr(meta, "data-wo-endnote-restart", "woEndnoteRestart", numberingRuleToOpenXml(enRule));
}

function renderEndnotesBySection(
  pageEl: HTMLElement,
  enRefs: HTMLElement[],
  oldTexts: ReadonlyMap<string, string>
): void {
  pageEl.querySelectorAll(".wo-section-endnote-block").forEach((el) => el.remove());
  const secBreaks = Array.from(pageEl.querySelectorAll<HTMLElement>(":scope > [data-wo-section-break]"));
  if (notesSettings.endnotePos !== "endOfSection" || secBreaks.length === 0) return;
  const enStart = notesSettings.endnoteStartAt ?? notesSettings.startAt;
  const buckets = new Map<HTMLElement | null, HTMLElement[]>();
  enRefs.forEach((sup, idx) => {
    const oldId = sup.dataset.woEndnoteRef ?? String(idx + 1);
    const text = sup.dataset.woEndnoteText || oldTexts.get(oldId) || t("writer.notesDlg.defaultEndnoteText");
    const marker = formatNoteSequenceMarker(enStart + idx, notesSettings.endnoteFormat);
    sup.id = `wo-en-ref-${idx + 1}`;
    sup.dataset.woEndnoteRef = String(idx + 1);
    sup.dataset.woEndnoteText = text;
    sup.textContent = marker;
    const targetBreak = secBreaks.find((brk) => Boolean(sup.compareDocumentPosition(brk) & Node.DOCUMENT_POSITION_FOLLOWING)) ?? null;
    const itemDiv = Object.assign(document.createElement("div"), { id: `wo-en-note-${idx + 1}`, className: "wo-endnote-item" });
    itemDiv.innerHTML = `<span class="wo-endnote-back">${escapeHtmlAttr(marker)} ↑</span> <span contenteditable="true">${escapeHtmlAttr(text)}</span>`;
    const list = buckets.get(targetBreak) ?? [];
    list.push(itemDiv);
    buckets.set(targetBreak, list);
  });
  pageEl.querySelector("section.wo-endnote-section")?.remove();
  for (const [brkEl, items] of buckets.entries()) {
    const secWrap = Object.assign(document.createElement("section"), { className: "wo-endnote-section wo-section-endnote-block" });
    secWrap.append(Object.assign(document.createElement("hr"), { className: "wo-endnote-divider" }), ...items);
    if (brkEl) brkEl.before(secWrap);
    else pageEl.appendChild(secWrap);
  }
}

function renumberEndnotesInPage(pageEl: HTMLElement): void {
  syncEditedNoteItemsBackToSupRefs(pageEl);
  syncNotesMetaAttributesInPage(pageEl);
  const enRefs = Array.from(pageEl.querySelectorAll<HTMLElement>("sup[data-wo-endnote-ref]"));
  const oldTexts = new Map<string, string>();
  pageEl.querySelectorAll<HTMLElement>(".wo-endnote-item").forEach((item) => {
    const idNum = (item.id || "").replace("wo-en-note-", "");
    oldTexts.set(idNum, extractEditableTextFromNoteItem(item, true));
    item.remove();
  });
  pageEl.querySelectorAll(".wo-section-endnote-block").forEach((el) => el.remove());
  if (enRefs.length === 0) {
    pageEl.querySelector("section.wo-endnote-section")?.remove();
    return;
  }
  const hasSecBreaks = pageEl.querySelector(":scope > [data-wo-section-break]") !== null;
  if (notesSettings.endnotePos === "endOfSection" && hasSecBreaks) {
    renderEndnotesBySection(pageEl, enRefs, oldTexts);
    return;
  }
  const enSec = ensureNoteStoreSection(pageEl, "endnote");
  const enStart = notesSettings.endnoteStartAt ?? notesSettings.startAt;
  enRefs.forEach((sup, idx) => {
    const oldId = sup.dataset.woEndnoteRef ?? String(idx + 1);
    const text = oldTexts.get(oldId) ?? sup.getAttribute?.("data-wo-endnote-text") ?? sup.dataset.woEndnoteText ?? t("writer.notesDlg.defaultEndnoteText");
    const num = enStart + idx;
    const marker = formatNoteSequenceMarker(num, notesSettings.endnoteFormat);
    sup.id = `wo-en-ref-${idx + 1}`;
    setNoteMetaAttr(sup, "data-wo-endnote-ref", "woEndnoteRef", String(idx + 1));
    setNoteMetaAttr(sup, "data-wo-endnote-text", "woEndnoteText", text);
    sup.textContent = marker;
    const itemDiv = Object.assign(document.createElement("div"), { id: `wo-en-note-${idx + 1}`, className: "wo-endnote-item" });
    itemDiv.innerHTML = `<span class="wo-endnote-back">${escapeHtmlAttr(marker)} ↑</span> <span contenteditable="true">${escapeHtmlAttr(text)}</span>`;
    enSec.appendChild(itemDiv);
  });
}

/** 在当前选区后插入一条页底物理脚注。 */
export function insertWriterFootnoteAtSelection(pageEl: HTMLElement, customText?: string): number {
  const nextIdx = pageEl.querySelectorAll("sup[data-wo-footnote-ref]").length + 1;
  const noteText = customText ?? t("writer.notesDlg.defaultFootnoteText");
  const marker = formatNoteSequenceMarker(notesSettings.startAt + nextIdx - 1, notesSettings.footnoteFormat, notesSettings.customMark);
  const safeText = escapeHtmlAttr(noteText);
  const supHtml = `<sup id="wo-fn-ref-${nextIdx}" class="wo-footnote-sup" data-wo-footnote-ref="${nextIdx}" data-wo-footnote-marker="${escapeHtmlAttr(marker)}" data-wo-footnote-text="${safeText}" style="color:#1d4ed8;cursor:pointer;">${escapeHtmlAttr(marker)}</sup>`;
  insertHtmlAfterSelectionWithoutDeleting(pageEl, supHtml);
  renumberAllNotesInPage(pageEl);
  return nextIdx;
}

/** 在当前选区后插入一条文末尾注。 */
export function insertWriterEndnoteAtSelection(pageEl: HTMLElement, customText?: string): number {
  const nextIdx = pageEl.querySelectorAll("sup[data-wo-endnote-ref]").length + 1;
  const noteText = customText ?? t("writer.notesDlg.defaultEndnoteText");
  const enStart = notesSettings.endnoteStartAt ?? notesSettings.startAt;
  const marker = formatNoteSequenceMarker(enStart + nextIdx - 1, notesSettings.endnoteFormat);
  const safeText = escapeHtmlAttr(noteText);
  const supHtml = `<sup id="wo-en-ref-${nextIdx}" class="wo-endnote-sup" data-wo-endnote-ref="${nextIdx}" data-wo-endnote-text="${safeText}" style="color:#7e22ce;cursor:pointer;">${escapeHtmlAttr(marker)}</sup>`;
  insertHtmlAfterSelectionWithoutDeleting(pageEl, supHtml);
  renumberAllNotesInPage(pageEl);
  return nextIdx;
}

/** 执行脚注与尾注批量互转（fnToEn / enToFn / swap）。 */
export function convertNotesInDocument(pageEl: HTMLElement, mode: NoteConvertMode): number {
  syncEditedNoteItemsBackToSupRefs(pageEl);
  const fnNodes = Array.from(pageEl.querySelectorAll<HTMLElement>("sup[data-wo-footnote-ref]"));
  const enNodes = Array.from(pageEl.querySelectorAll<HTMLElement>("sup[data-wo-endnote-ref]"));
  const promoteFnToEn = (sup: HTMLElement): void => {
    const txt = sup.dataset.woFootnoteText ?? t("writer.notesDlg.defaultEndnoteText");
    delete sup.dataset.woFootnoteRef;
    delete sup.dataset.woFootnoteText;
    delete sup.dataset.woFootnoteMarker;
    sup.className = "wo-endnote-sup";
    sup.dataset.woEndnoteRef = "1";
    sup.dataset.woEndnoteText = txt;
  };
  const demoteEnToFn = (sup: HTMLElement): void => {
    const txt = sup.dataset.woEndnoteText ?? t("writer.notesDlg.defaultFootnoteText");
    delete sup.dataset.woEndnoteRef;
    delete sup.dataset.woEndnoteText;
    sup.className = "wo-footnote-sup";
    sup.dataset.woFootnoteRef = "1";
    sup.dataset.woFootnoteText = txt;
  };
  if (mode === "fnToEn" || mode === "swap") fnNodes.forEach(promoteFnToEn);
  if (mode === "enToFn" || mode === "swap") enNodes.forEach(demoteEnToFn);
  renumberAllNotesInPage(pageEl);
  return (mode === "fnToEn" ? fnNodes.length : mode === "enToFn" ? enNodes.length : fnNodes.length + enNodes.length);
}

/** 打开编辑单条脚注或尾注文本的轻量对话框（供页面视图点击注释时修改内容）。 */
export function openEditNoteContentDialog(pageEl: HTMLElement, supEl: HTMLElement, onCommitted: () => void): void {
  const isFn = supEl.hasAttribute("data-wo-footnote-ref");
  const curText = (isFn ? supEl.dataset.woFootnoteText : supEl.dataset.woEndnoteText) ?? "";
  const input = Object.assign(document.createElement("textarea"), { rows: 3, value: curText });
  input.dataset.objectName = "noteContentTextarea";
  input.style.cssText = "width:100%;border:1px solid #cbd5e1;border-radius:4px;padding:6px;font-size:12px;box-sizing:border-box;";
  const body = document.createElement("div");
  body.style.cssText = "display:flex;flex-direction:column;gap:6px;font-size:12px;";
  body.append(Object.assign(document.createElement("div"), { textContent: t("writer.notesDlg.editNoteLabel") }), input);
  openWriterFormDialog({
    title: t("writer.notesDlg.editNoteTitle"),
    dialogId: "wo-edit-note-dialog",
    widthPx: 360,
    body,
    onConfirm: () => {
      if (isFn) supEl.dataset.woFootnoteText = input.value.trim();
      else supEl.dataset.woEndnoteText = input.value.trim();
      renumberAllNotesInPage(pageEl);
      onCommitted();
      return true;
    }
  });
}

function openConvertNotesSubDialog(pageEl: HTMLElement, onCommitted: () => void): void {
  let pickedMode: NoteConvertMode = "fnToEn";
  const modes: ReadonlyArray<readonly [NoteConvertMode, string, string]> = [
    ["fnToEn", "rbFnToEn", t("writer.notesDlg.convertFnToEn")],
    ["enToFn", "rbEnToFn", t("writer.notesDlg.convertEnToFn")],
    ["swap", "rbSwapNotes", t("writer.notesDlg.convertSwap")]
  ];
  const body = document.createElement("div");
  body.dataset.objectName = "DlgConvertNotes";
  body.style.cssText = "display:flex;flex-direction:column;gap:8px;font-size:12px;";
  modes.forEach(([mode, objName, labelText], idx) => {
    const row = document.createElement("label");
    row.style.cssText = "display:flex;align-items:center;gap:6px;cursor:pointer;";
    const rb = Object.assign(document.createElement("input"), { type: "radio", name: "woConvertNotes", checked: idx === 0 });
    rb.dataset.objectName = objName;
    rb.addEventListener("change", () => { if (rb.checked) pickedMode = mode; });
    row.append(rb, document.createTextNode(labelText));
    body.appendChild(row);
  });
  openWriterFormDialog({
    title: t("writer.notesDlg.convertTitle"),
    dialogId: "wo-convert-notes-dialog",
    widthPx: 320,
    body,
    onConfirm: () => {
      const count = convertNotesInDocument(pageEl, pickedMode);
      onCommitted();
      showCommandExecutionToast(t("writer.notesDlg.convertedToast", { count }));
      return true;
    }
  });
}

function buildFieldRow(labelText: string, ctrlEl: HTMLElement): HTMLDivElement {
  const row = document.createElement("div");
  row.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;";
  row.append(Object.assign(document.createElement("span"), { textContent: labelText }), ctrlEl);
  return row;
}

interface FootnoteDialogControls {
  body: HTMLElement;
  readDraft: () => Partial<NotesGlobalSettings> & { kind: NoteKind };
}

function createNoteFormatSelect(initialFmt: NoteNumberFormat): HTMLSelectElement {
  const fmtSelect = document.createElement("select");
  fmtSelect.dataset.objectName = "cbNumberFormat";
  fmtSelect.style.cssText = "width:170px;height:26px;border:1px solid #cbd5e1;border-radius:4px;font-size:12px;";
  const fmtList: ReadonlyArray<readonly [NoteNumberFormat, string]> = [
    ["arabic", t("writer.notesDlg.fmtArabic")],
    ["circled", t("writer.notesDlg.fmtCircled")],
    ["romanLower", t("writer.notesDlg.fmtRomanLower")],
    ["romanUpper", "I, II, III..."],
    ["alphaLower", t("writer.notesDlg.fmtAlphaLower")],
    ["alphaUpper", "A, B, C..."],
    ["symbol", t("writer.notesDlg.fmtSymbol")]
  ];
  for (const [val, label] of fmtList) {
    fmtSelect.appendChild(Object.assign(document.createElement("option"), { value: val, textContent: label, selected: val === initialFmt }));
  }
  return fmtSelect;
}

function createNumberingRuleSelect(initialRule: NoteNumberingRule): HTMLSelectElement {
  const ruleSelect = document.createElement("select");
  ruleSelect.dataset.objectName = "cbNumberingRule";
  ruleSelect.style.cssText = "width:170px;height:26px;border:1px solid #cbd5e1;border-radius:4px;font-size:12px;";
  const ruleList: ReadonlyArray<readonly [NoteNumberingRule, string]> = [
    ["continuous", t("writer.notesDlg.ruleContinuous")],
    ["eachSection", t("writer.notesDlg.ruleEachSection")],
    ["eachPage", t("writer.notesDlg.ruleEachPage")]
  ];
  for (const [val, label] of ruleList) {
    ruleSelect.appendChild(Object.assign(document.createElement("option"), { value: val, textContent: label, selected: val === initialRule }));
  }
  return ruleSelect;
}

function populatePositionOptions(posSelect: HTMLSelectElement, kind: NoteKind, selectedPos?: string): void {
  posSelect.innerHTML = "";
  const opts: ReadonlyArray<readonly [string, string]> = kind === "footnote"
    ? [["bottomOfPage", t("writer.notesDlg.posBottomOfPage")], ["belowText", t("writer.notesDlg.posBelowText")]]
    : [["endOfDoc", t("writer.notesDlg.posEndOfDoc")], ["endOfSection", t("writer.notesDlg.posEndOfSection")]];
  const curVal = selectedPos ?? (kind === "footnote" ? notesSettings.footnotePos : notesSettings.endnotePos);
  for (const [val, label] of opts) {
    posSelect.appendChild(Object.assign(document.createElement("option"), { value: val, textContent: label, selected: val === curVal }));
  }
}

function buildNoteKindRow(
  pageEl: HTMLElement,
  initialKind: NoteKind,
  onPickKind: (picked: NoteKind) => void,
  onCommitted: () => void
): HTMLDivElement {
  const rbFn = Object.assign(document.createElement("input"), { type: "radio", name: "woNoteKind", checked: initialKind === "footnote" });
  rbFn.dataset.objectName = "rbFootnotes";
  const rbEn = Object.assign(document.createElement("input"), { type: "radio", name: "woNoteKind", checked: initialKind === "endnote" });
  rbEn.dataset.objectName = "rbEndnotes";
  rbFn.addEventListener("change", () => { if (rbFn.checked) onPickKind("footnote"); });
  rbEn.addEventListener("change", () => { if (rbEn.checked) onPickKind("endnote"); });
  const convBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("writer.notesDlg.convertBtn") });
  convBtn.dataset.objectName = "pbConvert";
  convBtn.addEventListener("click", () => openConvertNotesSubDialog(pageEl, onCommitted));
  const kindRow = document.createElement("div");
  kindRow.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:10px;font-size:12px;";
  const fnLbl = document.createElement("label"); fnLbl.append(rbFn, " ", t("writer.notesDlg.rbFootnotes"));
  const enLbl = document.createElement("label"); enLbl.append(rbEn, " ", t("writer.notesDlg.rbEndnotes"));
  kindRow.append(fnLbl, enLbl, convBtn);
  return kindRow;
}

function createCompactNoteInput(objName: string, attrs: Record<string, string>): HTMLInputElement {
  const inp = Object.assign(document.createElement("input"), attrs);
  inp.dataset.objectName = objName;
  inp.style.cssText = "width:80px;height:24px;border:1px solid #cbd5e1;border-radius:4px;padding:0 6px;";
  return inp;
}

interface NoteKindDraft {
  pos: string;
  fmt: NoteNumberFormat;
  start: number;
  rule: NoteNumberingRule;
}

function createDraftByKind(): Record<NoteKind, NoteKindDraft> {
  return {
    footnote: {
      pos: notesSettings.footnotePos,
      fmt: notesSettings.footnoteFormat,
      start: notesSettings.startAt,
      rule: notesSettings.numberingRule
    },
    endnote: {
      pos: notesSettings.endnotePos,
      fmt: notesSettings.endnoteFormat,
      start: notesSettings.endnoteStartAt ?? notesSettings.startAt,
      rule: notesSettings.endnoteNumberingRule ?? notesSettings.numberingRule
    }
  };
}

function composeDraftSettings(
  kind: NoteKind,
  drafts: Record<NoteKind, NoteKindDraft>,
  customMark: string
): Partial<NotesGlobalSettings> & { kind: NoteKind } {
  return {
    kind,
    defaultKind: kind,
    footnotePos: drafts.footnote.pos as NotesGlobalSettings["footnotePos"],
    endnotePos: drafts.endnote.pos as NotesGlobalSettings["endnotePos"],
    footnoteFormat: drafts.footnote.fmt,
    endnoteFormat: drafts.endnote.fmt,
    startAt: drafts.footnote.start,
    endnoteStartAt: drafts.endnote.start,
    numberingRule: drafts.footnote.rule,
    endnoteNumberingRule: drafts.endnote.rule,
    customMark: customMark.trim()
  };
}

function buildFootnoteDialogControls(pageEl: HTMLElement, onCommitted: () => void): FootnoteDialogControls {
  let kind: NoteKind = notesSettings.defaultKind;
  const drafts = createDraftByKind();
  const posSelect = Object.assign(document.createElement("select"), {
    style: "width:170px;height:26px;border:1px solid #cbd5e1;border-radius:4px;font-size:12px;"
  });
  posSelect.dataset.objectName = "cbNotePosition";
  populatePositionOptions(posSelect, kind, drafts[kind].pos);
  const fmtSelect = createNoteFormatSelect(drafts[kind].fmt);
  const ruleSelect = createNumberingRuleSelect(drafts[kind].rule);
  const startSpin = createCompactNoteInput("spStartAt", { type: "number", min: "1", max: "999", value: String(drafts[kind].start) });
  const customInput = createCompactNoteInput("edCustomMark", { type: "text", maxLength: "6", value: notesSettings.customMark });
  const captureActive = (): void => {
    drafts[kind] = { pos: posSelect.value, fmt: fmtSelect.value as NoteNumberFormat, start: Math.max(1, Number.parseInt(startSpin.value, 10) || 1), rule: ruleSelect.value as NoteNumberingRule };
  };
  const kindRow = buildNoteKindRow(pageEl, kind, (picked) => {
    captureActive();
    kind = picked;
    populatePositionOptions(posSelect, picked, drafts[picked].pos);
    fmtSelect.value = drafts[picked].fmt;
    startSpin.value = String(drafts[picked].start);
    ruleSelect.value = drafts[picked].rule;
  }, onCommitted);
  const body = Object.assign(document.createElement("div"), { style: "display:flex;flex-direction:column;gap:8px;" });
  body.dataset.objectName = "DlgFootAndEndnote";
  body.append(
    kindRow,
    buildFieldRow(t("writer.notesDlg.locationGroup"), posSelect),
    buildFieldRow(t("writer.notesDlg.numberFormatLabel"), fmtSelect),
    buildFieldRow(t("writer.notesDlg.numberingRuleLabel"), ruleSelect),
    buildFieldRow(t("writer.notesDlg.customMarkLabel"), customInput),
    buildFieldRow(t("writer.notesDlg.startAtLabel"), startSpin)
  );
  return { body, readDraft: () => { captureActive(); return composeDraftSettings(kind, drafts, customInput.value); } };
}

/** 打开原版规格「脚注和尾注（DlgFootAndEndnote）」对话框。 */
export function openFootnoteAndEndnoteDialog(pageEl: HTMLElement, onCommitted: () => void): void {
  const ctrls = buildFootnoteDialogControls(pageEl, onCommitted);
  const applyOnlyBtn = Object.assign(document.createElement("button"), {
    type: "button",
    className: "shell-action-pill",
    textContent: t("writer.notesDlg.applyBtn")
  });
  applyOnlyBtn.dataset.objectName = "pbApply";
  applyOnlyBtn.style.alignSelf = "flex-end";
  applyOnlyBtn.addEventListener("click", () => {
    const draft = ctrls.readDraft();
    updateNotesGlobalSettings(draft);
    renumberAllNotesInPage(pageEl);
    onCommitted();
    document.getElementById("wo-footnote-endnote-dialog")?.remove();
  });
  ctrls.body.appendChild(applyOnlyBtn);
  openWriterFormDialog({
    title: t("writer.notesDlg.title"),
    dialogId: "wo-footnote-endnote-dialog",
    confirmLabel: t("writer.notesDlg.insertBtn"),
    widthPx: 390,
    body: ctrls.body,
    onConfirm: () => {
      const draft = ctrls.readDraft();
      updateNotesGlobalSettings(draft);
      if (draft.kind === "footnote") insertWriterFootnoteAtSelection(pageEl);
      else insertWriterEndnoteAtSelection(pageEl);
      onCommitted();
      return true;
    }
  });
}
