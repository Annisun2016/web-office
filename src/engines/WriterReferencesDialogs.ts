/**
 * 「引用」选项卡专业对话框集（B2-R3）：
 * - DlgCaption（题注对话框 + DlgNewLabel 新建标签 + DlgCaptionNumber 题注编号 + SEQ 域重排）
 * - DlgCrossReference（标题/书签/脚注/尾注/公式/图/表交叉引用 + 真实页码与上下方判定）
 * - DlgInsertIndex（缩进式/接排式、1~4 栏、前导符、拼音排序聚合与真实页码更新）
 */

import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { openWriterFormDialog } from "../components/WriterFormDialog";
import { t } from "../i18n";
import { compareChineseStringsByMode } from "./WoWordToolsAndChineseEngine";
import {
  insertBlockHtmlAtActiveCaret,
  insertHtmlAtActiveCaret,
  peekWriterRange
} from "./WriterSelectionEngine";
import { resolveElementPageNumber } from "./WriterTocDialog";

export type CaptionNumFormat = "arabic" | "cjk" | "alphaUpper";
export type CrossRefTargetKind = "heading" | "bookmark" | "footnote" | "endnote" | "equation" | "figure" | "table";
export type CrossRefContentKind = "text" | "page" | "number" | "aboveBelow";

export interface IndexLayoutConfig {
  styleMode: "indented" | "runIn";
  columns: number;
  rightAlignPage: boolean;
  leader: "none" | "." | "-" | "_";
}

const CJK_DIGITS = ["一", "二", "三", "四", "五", "六", "七", "八", "九", "十", "十一", "十二", "十三", "十四", "十五", "十六", "十七", "十八", "十九", "二十"];
const customCaptionLabels: string[] = [];
let activeCaptionNumFormat: CaptionNumFormat = "arabic";
let shouldIncludeChapterInCaption = false;

function escapeHtml(raw: string): string {
  return raw.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function makeRow(labelText: string, ctrlEl: HTMLElement): HTMLDivElement {
  const row = document.createElement("div");
  row.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;";
  row.append(Object.assign(document.createElement("span"), { textContent: labelText }), ctrlEl);
  return row;
}

/** 格式化题注 SEQ 编号（纯函数）。 */
export function formatCaptionSeqNumber(seqOneBased: number, fmt: CaptionNumFormat, chapterPrefix = ""): string {
  const safeNum = Math.max(1, Math.round(seqOneBased));
  let body = String(safeNum);
  if (fmt === "cjk") body = CJK_DIGITS[safeNum - 1] ?? String(safeNum);
  else if (fmt === "alphaUpper") body = String.fromCharCode(((safeNum - 1) % 26) + 65);
  return chapterPrefix ? `${chapterPrefix}-${body}` : body;
}

function getBuiltinCaptionLabels(): string[] {
  return [t("writer.captionDlg.labelFigure"), t("writer.captionDlg.labelTable"), t("writer.captionDlg.labelEquation")];
}

/** 重新计算并更新文档内所有题注段落中的 SEQ 域序号。 */
export function renumberAllCaptionSeqFields(pageEl: HTMLElement): void {
  const counters = new Map<string, number>();
  let currentChapter = 0;
  for (const el of Array.from(pageEl.querySelectorAll<HTMLElement>("h1, [data-wo-caption]"))) {
    if (el.tagName === "H1") {
      currentChapter += 1;
      continue;
    }
    const label = el.dataset.woCaption ?? "";
    if (!label) continue;
    const nextVal = (counters.get(label) ?? 0) + 1;
    counters.set(label, nextVal);
    const seqSpan = el.querySelector<HTMLElement>("[data-wo-caption-seq]");
    if (seqSpan) {
      const fmt = (seqSpan.dataset.woSeqFormat as CaptionNumFormat | undefined) ?? activeCaptionNumFormat;
      const chap = seqSpan.dataset.woIncludeChap === "1" ? String(Math.max(1, currentChapter)) : "";
      seqSpan.textContent = formatCaptionSeqNumber(nextVal, fmt, chap);
    }
  }
}

function openNewCaptionLabelSubDialog(onCreated: (newLabel: string) => void): void {
  const input = Object.assign(document.createElement("input"), { type: "text", value: "" });
  input.dataset.objectName = "edNewLabel";
  input.style.cssText = "width:180px;height:26px;border:1px solid #cbd5e1;border-radius:4px;padding:0 6px;font-size:12px;";
  const body = document.createElement("div");
  body.dataset.objectName = "DlgNewLabel";
  body.appendChild(makeRow(t("writer.captionDlg.newLabelPrompt"), input));
  openWriterFormDialog({
    title: t("writer.captionDlg.newLabelTitle"),
    dialogId: "wo-new-label-dialog",
    widthPx: 300,
    body,
    onConfirm: () => {
      const trimmed = input.value.trim();
      if (!trimmed) return false;
      if (!customCaptionLabels.includes(trimmed) && !getBuiltinCaptionLabels().includes(trimmed)) {
        customCaptionLabels.push(trimmed);
      }
      onCreated(trimmed);
      return true;
    }
  });
}

function openCaptionNumberingSubDialog(onChanged: () => void): void {
  const fmtSelect = document.createElement("select");
  fmtSelect.dataset.objectName = "cbCaptionFormat";
  fmtSelect.style.cssText = "width:160px;height:26px;border:1px solid #cbd5e1;border-radius:4px;font-size:12px;";
  const opts: ReadonlyArray<readonly [CaptionNumFormat, string]> = [
    ["arabic", "1, 2, 3, ..."],
    ["cjk", "一, 二, 三, ..."],
    ["alphaUpper", "A, B, C, ..."]
  ];
  for (const [val, label] of opts) {
    fmtSelect.appendChild(Object.assign(document.createElement("option"), { value: val, textContent: label, selected: val === activeCaptionNumFormat }));
  }
  const chapChk = Object.assign(document.createElement("input"), { type: "checkbox", checked: shouldIncludeChapterInCaption });
  chapChk.dataset.objectName = "chkIncludeChapter";
  const chapRow = document.createElement("label");
  chapRow.style.cssText = "display:flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;";
  chapRow.append(chapChk, document.createTextNode(t("writer.captionDlg.includeChapterChk")));
  const body = document.createElement("div");
  body.dataset.objectName = "DlgCaptionNumber";
  body.style.cssText = "display:flex;flex-direction:column;gap:8px;";
  body.append(makeRow(t("writer.captionDlg.numberingFormatLabel"), fmtSelect), chapRow);
  openWriterFormDialog({
    title: t("writer.captionDlg.numberingTitle"),
    dialogId: "wo-caption-number-dialog",
    widthPx: 320,
    body,
    onConfirm: () => {
      activeCaptionNumFormat = fmtSelect.value as CaptionNumFormat;
      shouldIncludeChapterInCaption = chapChk.checked;
      onChanged();
      return true;
    }
  });
}

function insertCaptionRelativeToTarget(
  pageEl: HTMLElement,
  anchorTarget: HTMLElement | null,
  pos: "above" | "below",
  captionHtml: string
): void {
  if (anchorTarget && pageEl.contains(anchorTarget)) {
    const topBlock = anchorTarget.closest("table, figure, p, div") as HTMLElement | null;
    const refEl = topBlock && topBlock !== pageEl ? topBlock : anchorTarget;
    refEl.insertAdjacentHTML(pos === "above" ? "beforebegin" : "afterend", captionHtml);
    return;
  }
  insertBlockHtmlAtActiveCaret(pageEl, captionHtml);
}

interface CaptionFormWidgets {
  body: HTMLElement;
  previewInput: HTMLInputElement;
  labelSelect: HTMLSelectElement;
  posSelect: HTMLSelectElement;
  excludeChk: HTMLInputElement;
}

function buildCaptionDialogWidgets(pageEl: HTMLElement, hasTargetObject: boolean): CaptionFormWidgets {
  const previewInput = Object.assign(document.createElement("input"), { type: "text", value: "" });
  previewInput.dataset.objectName = "edCaptionText";
  previewInput.style.cssText = "width:210px;height:26px;border:1px solid #cbd5e1;border-radius:4px;padding:0 6px;font-size:12px;";
  const labelSelect = document.createElement("select");
  labelSelect.dataset.objectName = "cbLabel";
  labelSelect.style.cssText = "width:160px;height:26px;border:1px solid #cbd5e1;border-radius:4px;font-size:12px;";
  const posSelect = document.createElement("select");
  posSelect.dataset.objectName = "cbPosition";
  posSelect.style.cssText = labelSelect.style.cssText;
  posSelect.append(
    Object.assign(document.createElement("option"), { value: "above", textContent: t("writer.captionDlg.posAbove") }),
    Object.assign(document.createElement("option"), { value: "below", textContent: t("writer.captionDlg.posBelow"), selected: true })
  );
  posSelect.disabled = !hasTargetObject;
  const excludeChk = Object.assign(document.createElement("input"), { type: "checkbox", checked: false });
  excludeChk.dataset.objectName = "chkExcludeLabel";
  const delBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("writer.captionDlg.deleteLabelBtn") });
  delBtn.dataset.objectName = "pbDeleteLabel";
  const newBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("writer.captionDlg.newLabelBtn") });
  newBtn.dataset.objectName = "pbNewLabel";
  const numBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("writer.captionDlg.numberingBtn") });
  numBtn.dataset.objectName = "pbNumbering";
  wireCaptionWidgetSync(pageEl, previewInput, labelSelect, excludeChk, delBtn, newBtn, numBtn);
  const chkRow = document.createElement("label");
  chkRow.style.cssText = "display:flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;";
  chkRow.append(excludeChk, document.createTextNode(t("writer.captionDlg.excludeLabelChk")));
  const btnBar = document.createElement("div");
  btnBar.style.cssText = "display:flex;gap:6px;justify-content:flex-end;";
  btnBar.append(newBtn, delBtn, numBtn);
  const body = document.createElement("div");
  body.dataset.objectName = "DlgCaption";
  body.style.cssText = "display:flex;flex-direction:column;gap:8px;";
  body.append(makeRow(t("writer.captionDlg.captionPreviewLabel"), previewInput), makeRow(t("writer.captionDlg.labelSelectLabel"), labelSelect), makeRow(t("writer.captionDlg.positionSelectLabel"), posSelect), chkRow, btnBar);
  return { body, previewInput, labelSelect, posSelect, excludeChk };
}

function wireCaptionWidgetSync(
  pageEl: HTMLElement,
  previewInput: HTMLInputElement,
  labelSelect: HTMLSelectElement,
  excludeChk: HTMLInputElement,
  delBtn: HTMLButtonElement,
  newBtn: HTMLButtonElement,
  numBtn: HTMLButtonElement
): void {
  const refreshOptions = (preferred?: string): void => {
    const builtins = getBuiltinCaptionLabels();
    const allLabels = [...builtins, ...customCaptionLabels];
    const current = preferred && allLabels.includes(preferred) ? preferred : (labelSelect.value || builtins[0]);
    labelSelect.innerHTML = "";
    for (const lbl of allLabels) {
      labelSelect.appendChild(Object.assign(document.createElement("option"), { value: lbl, textContent: lbl, selected: lbl === current }));
    }
    delBtn.disabled = builtins.includes(labelSelect.value);
    const existingCount = pageEl.querySelectorAll(`[data-wo-caption="${CSS.escape(labelSelect.value)}"]`).length;
    const seqStr = formatCaptionSeqNumber(existingCount + 1, activeCaptionNumFormat, shouldIncludeChapterInCaption ? "1" : "");
    previewInput.value = excludeChk.checked ? `${seqStr} ` : `${labelSelect.value} ${seqStr} `;
  };
  labelSelect.addEventListener("change", () => refreshOptions());
  excludeChk.addEventListener("change", () => refreshOptions());
  newBtn.addEventListener("click", () => openNewCaptionLabelSubDialog((created) => refreshOptions(created)));
  delBtn.addEventListener("click", () => {
    const idx = customCaptionLabels.indexOf(labelSelect.value);
    if (idx >= 0) customCaptionLabels.splice(idx, 1);
    refreshOptions();
  });
  numBtn.addEventListener("click", () => openCaptionNumberingSubDialog(() => refreshOptions()));
  refreshOptions();
}

/** 打开原版规格「题注（DlgCaption）」对话框。 */
export function openCaptionDialog(
  pageEl: HTMLElement,
  activeTargetEl: HTMLElement | null,
  onCommitted: () => void
): void {
  const widgets = buildCaptionDialogWidgets(pageEl, Boolean(activeTargetEl));
  openWriterFormDialog({
    title: t("writer.captionDlg.title"),
    dialogId: "wo-caption-dialog",
    widthPx: 390,
    body: widgets.body,
    onConfirm: () => {
      const label = widgets.labelSelect.value;
      const existingCount = pageEl.querySelectorAll(`[data-wo-caption="${CSS.escape(label)}"]`).length + 1;
      const seqStr = formatCaptionSeqNumber(existingCount, activeCaptionNumFormat, shouldIncludeChapterInCaption ? "1" : "");
      const prefix = widgets.excludeChk.checked ? `${seqStr} ` : `${label} ${seqStr} `;
      const rawInput = widgets.previewInput.value;
      const userSuffix = rawInput.startsWith(prefix) ? rawInput.slice(prefix.length) : rawInput;
      const captionId = `_RefCap_${Date.now()}_${existingCount}`;
      const labelHead = widgets.excludeChk.checked ? "" : `${escapeHtml(label)} `;
      const seqHtml = `<span data-wo-caption-seq="1" data-wo-seq-format="${activeCaptionNumFormat}" data-wo-include-chap="${shouldIncludeChapterInCaption ? "1" : "0"}" data-wo-field-code="SEQ ${escapeHtml(label)}">${escapeHtml(seqStr)}</span>`;
      const pHtml = `<p id="${captionId}" class="wo-caption-line" data-wo-caption="${escapeHtml(label)}" data-wo-bookmark="${captionId}" style="text-align:center;font-size:9.5pt;color:#334155;margin:6px 0;">${labelHead}${seqHtml}${userSuffix ? ` ${escapeHtml(userSuffix.trim())}` : ""}</p>`;
      insertCaptionRelativeToTarget(pageEl, activeTargetEl, widgets.posSelect.value as "above" | "below", pHtml);
      renumberAllCaptionSeqFields(pageEl);
      onCommitted();
      showCommandExecutionToast(t("writer.captionDlg.insertedToast", { caption: `${label} ${seqStr}` }));
      return true;
    }
  });
}

interface CrossRefCandidate {
  id: string;
  label: string;
  numberText: string;
  element: HTMLElement;
}

function collectCrossRefCandidates(pageEl: HTMLElement, kind: CrossRefTargetKind): CrossRefCandidate[] {
  const out: CrossRefCandidate[] = [];
  const figLabel = t("writer.captionDlg.labelFigure");
  const tblLabel = t("writer.captionDlg.labelTable");
  const eqLabel = t("writer.captionDlg.labelEquation");
  let selector = "h1, h2, h3, h4, h5, h6";
  if (kind === "bookmark") selector = "[data-wo-bookmark]";
  else if (kind === "footnote") selector = "sup[data-wo-footnote-ref]";
  else if (kind === "endnote") selector = "sup[data-wo-endnote-ref]";
  else if (kind === "figure") selector = `[data-wo-caption="${CSS.escape(figLabel)}"], [data-wo-caption="Figure"]`;
  else if (kind === "table") selector = `[data-wo-caption="${CSS.escape(tblLabel)}"], [data-wo-caption="Table"]`;
  else if (kind === "equation") selector = `[data-wo-caption="${CSS.escape(eqLabel)}"], [data-wo-caption="Equation"]`;

  pageEl.querySelectorAll<HTMLElement>(selector).forEach((el, idx) => {
    const rawId = el.dataset.woBookmark || el.id || `_Ref_${kind}_${idx + 1}`;
    const safeBookmark = rawId.replace(/[^A-Za-z0-9_]/g, "_");
    el.id = safeBookmark;
    el.dataset.woBookmark = safeBookmark;
    const label = (el.textContent || el.dataset.woBookmark || "").trim().slice(0, 60);
    const numSpan = el.querySelector("[data-wo-caption-seq]")?.textContent ?? el.dataset.woFootnoteRef ?? el.dataset.woEndnoteRef ?? String(idx + 1);
    if (label) out.push({ id: safeBookmark, label, numberText: numSpan, element: el });
  });
  return out;
}

function resolveCrossRefRenderedText(
  pageEl: HTMLElement,
  cand: CrossRefCandidate,
  contentKind: CrossRefContentKind
): { display: string; fieldCode: string } {
  if (contentKind === "page") {
    const pg = resolveElementPageNumber(pageEl, cand.element);
    return { display: String(pg), fieldCode: `PAGEREF ${cand.id} \\h` };
  }
  if (contentKind === "number") {
    return { display: cand.numberText, fieldCode: `REF ${cand.id} \\n \\h` };
  }
  if (contentKind === "aboveBelow") {
    const curRange = peekWriterRange(pageEl);
    let isAbove = true;
    if (curRange) {
      const cmp = cand.element.compareDocumentPosition(curRange.startContainer);
      isAbove = Boolean(cmp & Node.DOCUMENT_POSITION_FOLLOWING);
    }
    return {
      display: t(isAbove ? "writer.captionDlg.xrefAbove" : "writer.captionDlg.xrefBelow"),
      fieldCode: `REF ${cand.id} \\p \\h`
    };
  }
  return { display: cand.label, fieldCode: `REF ${cand.id} \\h` };
}

/** 打开完整版「交叉引用（DlgCrossReference）」对话框。 */
export function openFullCrossReferenceDialog(pageEl: HTMLElement, onCommitted: () => void): void {
  const typeSelect = document.createElement("select");
  typeSelect.dataset.objectName = "cbCrossRefType";
  typeSelect.style.cssText = "width:170px;height:26px;border:1px solid #cbd5e1;border-radius:4px;font-size:12px;";
  const typeSpecs: ReadonlyArray<readonly [CrossRefTargetKind, string]> = [
    ["heading", t("writer.captionDlg.xrefTypeHeading")],
    ["bookmark", t("writer.captionDlg.xrefTypeBookmark")],
    ["footnote", t("writer.captionDlg.xrefTypeFootnote")],
    ["endnote", t("writer.captionDlg.xrefTypeEndnote")],
    ["equation", t("writer.captionDlg.xrefTypeEquation")],
    ["figure", t("writer.captionDlg.xrefTypeFigure")],
    ["table", t("writer.captionDlg.xrefTypeTable")]
  ];
  for (const [val, lbl] of typeSpecs) typeSelect.appendChild(Object.assign(document.createElement("option"), { value: val, textContent: lbl }));

  const contentSelect = document.createElement("select");
  contentSelect.dataset.objectName = "cbCrossRefContent";
  contentSelect.style.cssText = typeSelect.style.cssText;
  const contentSpecs: ReadonlyArray<readonly [CrossRefContentKind, string]> = [
    ["text", t("writer.captionDlg.xrefContentText")],
    ["page", t("writer.captionDlg.xrefContentPage")],
    ["number", t("writer.captionDlg.xrefContentNumber")],
    ["aboveBelow", t("writer.captionDlg.xrefContentAboveBelow")]
  ];
  for (const [val, lbl] of contentSpecs) contentSelect.appendChild(Object.assign(document.createElement("option"), { value: val, textContent: lbl }));

  const listBox = document.createElement("select");
  listBox.dataset.objectName = "crossRefTargetSelect";
  listBox.size = 5;
  listBox.style.cssText = "width:100%;border:1px solid #cbd5e1;border-radius:4px;padding:4px;font-size:12px;";
  const linkChk = Object.assign(document.createElement("input"), { type: "checkbox", checked: true });
  linkChk.dataset.objectName = "chkInsertAsHyperlink";
  mountCrossRefDialogModal(pageEl, typeSelect, contentSelect, listBox, linkChk, onCommitted);
}

function mountCrossRefDialogModal(
  pageEl: HTMLElement,
  typeSelect: HTMLSelectElement,
  contentSelect: HTMLSelectElement,
  listBox: HTMLSelectElement,
  linkChk: HTMLInputElement,
  onCommitted: () => void
): void {
  let candidates: CrossRefCandidate[] = [];
  const reloadList = (): void => {
    candidates = collectCrossRefCandidates(pageEl, typeSelect.value as CrossRefTargetKind);
    listBox.innerHTML = "";
    candidates.forEach((cand, idx) => {
      listBox.appendChild(Object.assign(document.createElement("option"), { value: cand.id, textContent: cand.label, selected: idx === 0 }));
    });
  };
  typeSelect.addEventListener("change", reloadList);
  reloadList();
  const chkRow = document.createElement("label");
  chkRow.style.cssText = "display:flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;";
  chkRow.append(linkChk, document.createTextNode(t("writer.captionDlg.xrefHyperlinkChk")));
  const body = document.createElement("div");
  body.dataset.objectName = "DlgCrossReference";
  body.style.cssText = "display:flex;flex-direction:column;gap:8px;font-size:12px;";
  body.append(makeRow(t("writer.batch2R1.crossRefTypeLabel"), typeSelect), makeRow(t("writer.captionDlg.xrefRefContentLabel"), contentSelect), chkRow, listBox);
  openWriterFormDialog({
    title: t("writer.batch2R1.crossRefTitle"),
    dialogId: "wo-cross-ref-dialog",
    confirmLabel: t("writer.notesDlg.insertBtn"),
    widthPx: 390,
    body,
    onConfirm: () => {
      const picked = candidates.find((item) => item.id === listBox.value) ?? candidates[0];
      if (!picked) {
        showCommandExecutionToast(t("writer.batch2R1.crossRefEmpty"));
        return false;
      }
      const res = resolveCrossRefRenderedText(pageEl, picked, contentSelect.value as CrossRefContentKind);
      picked.element.dataset.woBookmark = picked.id;
      const html = linkChk.checked
        ? `<a href="#${escapeHtml(picked.id)}" data-wo-ref-target="${escapeHtml(picked.id)}" data-wo-field-code="${escapeHtml(res.fieldCode)}" style="color:#2563eb;text-decoration:underline;">${escapeHtml(res.display)}</a>`
        : `<span data-wo-ref-target="${escapeHtml(picked.id)}" data-wo-field-code="${escapeHtml(res.fieldCode)}">${escapeHtml(res.display)}</span>`;
      insertHtmlAtActiveCaret(pageEl, html);
      onCommitted();
      showCommandExecutionToast(t("writer.batch2R1.crossRefInsertedToast"));
      return true;
    }
  });
}

/** 根据索引配置扫描文档 XE 标记并构建支持分栏、拼音排序、前导符与真实页码的索引块。 */
export function buildFormattedIndexBlockHtml(pageEl: HTMLElement, cfg: IndexLayoutConfig): { html: string; count: number } {
  const map = new Map<string, { subs: Set<string>; pages: Set<number> }>();
  pageEl.querySelectorAll<HTMLElement>("[data-wo-xe]").forEach((xeNode) => {
    const main = (xeNode.dataset.woXe || "").trim();
    if (!main) return;
    const sub = (xeNode.dataset.woXeSub || "").trim();
    const pg = resolveElementPageNumber(pageEl, xeNode);
    const rec = map.get(main) ?? { subs: new Set<string>(), pages: new Set<number>() };
    if (sub) rec.subs.add(sub);
    rec.pages.add(pg);
    map.set(main, rec);
  });
  const sortedKeys = Array.from(map.keys()).sort((keyA, keyB) => compareChineseStringsByMode(keyA, keyB, "pinyin", true));
  const leaderChar = cfg.leader === "none" ? " " : cfg.leader.repeat(12);
  const rows = sortedKeys.map((key) => {
    const item = map.get(key)!;
    const pgStr = Array.from(item.pages).sort((numA, numB) => numA - numB).join(", ");
    const subList = Array.from(item.subs);
    if (cfg.styleMode === "runIn" && subList.length > 0) {
      return `<div style="font-size:10.5pt;line-height:1.7;">${escapeHtml(key)}: ${escapeHtml(subList.join("; "))} ${leaderChar} ${pgStr}</div>`;
    }
    const alignCss = cfg.rightAlignPage ? "display:flex;justify-content:space-between;" : "";
    const subHtml = subList.map((sub) => `<div style="padding-left:18px;font-size:10pt;color:#475569;">${escapeHtml(sub)}</div>`).join("");
    return `<div style="margin-bottom:3px;"><div style="${alignCss}font-size:10.5pt;"><span>${escapeHtml(key)}</span><span>${cfg.rightAlignPage ? leaderChar : " "} ${pgStr}</span></div>${subHtml}</div>`;
  });
  const inner = rows.length > 0 ? rows.join("") : `<div style="font-size:10.5pt;color:#64748b;">—</div>`;
  const colCss = cfg.columns > 1 ? `column-count:${cfg.columns};column-gap:24px;` : "";
  const html = `<div data-wo-index="1" data-idx-style="${cfg.styleMode}" data-idx-cols="${cfg.columns}" data-idx-right="${cfg.rightAlignPage ? "1" : "0"}" data-idx-leader="${cfg.leader}" style="border-top:1px solid #94a3b8;border-bottom:1px solid #94a3b8;padding:10px 4px;margin:12px 0;"><div style="font-weight:700;font-size:13pt;margin-bottom:6px;">${escapeHtml(t("writer.batch2R1.indexHeading"))}</div><div style="${colCss}">${inner}</div></div>`;
  return { html, count: sortedKeys.length };
}

function buildInsertIndexFormBody(): {
  body: HTMLElement;
  readConfig: () => IndexLayoutConfig;
} {
  let styleMode: "indented" | "runIn" = "indented";
  const rbIndented = Object.assign(document.createElement("input"), { type: "radio", name: "woIdxStyle", checked: true });
  rbIndented.dataset.objectName = "rbIndented";
  const rbRunIn = Object.assign(document.createElement("input"), { type: "radio", name: "woIdxStyle", checked: false });
  rbRunIn.dataset.objectName = "rbRunIn";
  rbIndented.addEventListener("change", () => { if (rbIndented.checked) styleMode = "indented"; });
  rbRunIn.addEventListener("change", () => { if (rbRunIn.checked) styleMode = "runIn"; });
  const colSpin = Object.assign(document.createElement("input"), { type: "number", min: "1", max: "4", value: "2" });
  colSpin.dataset.objectName = "spIndexColumns";
  colSpin.style.cssText = "width:76px;height:24px;border:1px solid #cbd5e1;border-radius:4px;padding:0 6px;";
  const rightChk = Object.assign(document.createElement("input"), { type: "checkbox", checked: true });
  rightChk.dataset.objectName = "chkRightAlignPage";
  const leaderSel = document.createElement("select");
  leaderSel.dataset.objectName = "cbTabLeader";
  leaderSel.style.cssText = "width:130px;height:26px;border:1px solid #cbd5e1;border-radius:4px;font-size:12px;";
  for (const [val, txt] of [["none", t("writer.tocDlg.leaderNone")], [".", "......."], ["-", "-------"], ["_", "_______"]] as const) {
    leaderSel.appendChild(Object.assign(document.createElement("option"), { value: val, textContent: txt, selected: val === "." }));
  }
  const typeRow = document.createElement("div");
  typeRow.style.cssText = "display:flex;gap:16px;font-size:12px;";
  const lbl1 = document.createElement("label"); lbl1.append(rbIndented, " ", t("writer.indexDlg.typeIndented"));
  const lbl2 = document.createElement("label"); lbl2.append(rbRunIn, " ", t("writer.indexDlg.typeRunIn"));
  typeRow.append(lbl1, lbl2);
  const rightRow = document.createElement("label");
  rightRow.style.cssText = "display:flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;";
  rightRow.append(rightChk, document.createTextNode(t("writer.indexDlg.rightAlignPageChk")));
  const body = document.createElement("div");
  body.dataset.objectName = "DlgInsertIndex";
  body.style.cssText = "display:flex;flex-direction:column;gap:8px;";
  body.append(typeRow, makeRow(t("writer.indexDlg.columnsLabel"), colSpin), rightRow, makeRow(t("writer.indexDlg.tabLeaderLabel"), leaderSel));
  return {
    body,
    readConfig: () => ({
      styleMode,
      columns: Math.max(1, Math.min(4, Number.parseInt(colSpin.value, 10) || 2)),
      rightAlignPage: rightChk.checked,
      leader: leaderSel.value as IndexLayoutConfig["leader"]
    })
  };
}

/** 打开完整版「插入索引（DlgInsertIndex）」对话框。 */
export function openFullInsertIndexDialog(pageEl: HTMLElement, onCommitted: () => void): void {
  const form = buildInsertIndexFormBody();
  openWriterFormDialog({
    title: t("writer.indexDlg.title"),
    dialogId: "wo-insert-index-dialog",
    widthPx: 360,
    body: form.body,
    onConfirm: () => {
      const built = buildFormattedIndexBlockHtml(pageEl, form.readConfig());
      const existing = pageEl.querySelector<HTMLElement>("[data-wo-index]");
      if (existing) existing.outerHTML = built.html;
      else insertBlockHtmlAtActiveCaret(pageEl, built.html);
      onCommitted();
      showCommandExecutionToast(t("writer.batch2R1.indexUpdatedToast", { count: built.count }));
      return true;
    }
  });
}
