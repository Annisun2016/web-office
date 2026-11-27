/**
 * 「审阅」校对与简繁转换专业对话框集（B2-R4）：
 * - WordCountDlg（真实物理页数、选区统计、自动排除批注与删除修订、含脚注尾注复选框）
 * - ChineseTranslationDlg（简转繁 / 繁转简 + 按词 / 逐字转换，保留选区内联标签格式）
 * - DlgCheckSpelling（TextNode 逐词扫描英文拼写与中文疑似错别字，支持忽略/添加词典/更改/全部更改）
 */

import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { openWriterFormDialog } from "../components/WriterFormDialog";
import { t } from "../i18n";
import {
  convertElementDomTcsc,
  ensureTcscAndSpellLoaded,
  markMisspelledEnglishWordsInDom,
  suggestEnglishCorrections
} from "./WoTcscAndSpellEngine";
import { isPureCommentBadgeNode, unwrapOrRemoveCommentNode } from "./WriterCommentThreadEngine";
import { peekWriterRange } from "./WriterSelectionEngine";

export interface WordCountMetrics {
  pages: number;
  words: number;
  charsNoSpaces: number;
  charsWithSpaces: number;
  paragraphs: number;
  lines: number;
  nonAsianWords: number;
  asianChars: number;
}

const CJK_CHAR_RE = /[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff\u3001-\u303f\ufe30-\ufe4f\uff01-\uff60\u2014\u2018\u2019\u201c\u201d\u2026\u{20000}-\u{2fa1f}]/gu;
const LATIN_WORD_RE = /[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g;
const COUNT_BLOCK_TAGS = new Set(["P", "H1", "H2", "H3", "H4", "H5", "H6", "LI", "BLOCKQUOTE", "PRE", "DIV", "TR"]);
const CN_TYPO_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ["既使", "即使"],
  ["按装", "安装"],
  ["再接再励", "再接再厉"],
  ["一愁莫展", "一筹莫展"],
  ["迫不急待", "迫不及待"],
  ["走头无路", "走投无路"],
  ["川流不息", "川流不息"],
  ["穿流不息", "川流不息"],
  ["默守成规", "墨守成规"],
  ["相形见拙", "相形见绌"]
];
const userCustomDictionary = new Set<string>();
const sessionIgnoredWords = new Set<string>();

/** 纯函数：计算文本统计指标（字数 = 中文字符数 + 非中文单词数）。 */
export function computeWordCountMetrics(
  bodyText: string,
  notesText: string,
  pageCount: number,
  shouldIncludeNotes: boolean
): WordCountMetrics {
  const combined = shouldIncludeNotes && notesText ? `${bodyText}\n${notesText}` : bodyText;
  const normalized = combined.replace(/\u200B/g, "");
  const asianChars = (normalized.match(CJK_CHAR_RE) ?? []).length;
  const nonAsianWords = (normalized.replace(CJK_CHAR_RE, " ").match(LATIN_WORD_RE) ?? []).length;
  const nonEmptyParas = normalized.split(/\r?\n/).filter((line) => line.trim().length > 0);
  const charsNoSpaces = normalized.replace(/\s+/g, "").length;
  const charsWithSpaces = normalized.replace(/\r?\n/g, "").length;
  const estimatedLines = Math.max(nonEmptyParas.length, Math.ceil(charsNoSpaces / 38));
  return {
    pages: Math.max(1, pageCount),
    words: asianChars + nonAsianWords,
    charsNoSpaces,
    charsWithSpaces,
    paragraphs: nonEmptyParas.length,
    lines: charsNoSpaces === 0 ? 0 : estimatedLines,
    nonAsianWords,
    asianChars
  };
}

function serializeDomWithBlockBreaks(rootEl: HTMLElement): string {
  const chunks: string[] = [];
  const walk = (curNode: Node): void => {
    if (curNode.nodeType === 3) {
      chunks.push(curNode.nodeValue ?? "");
      return;
    }
    if (curNode.nodeType !== 1) return;
    const elem = curNode as HTMLElement;
    const tag = (elem.tagName ?? "").toUpperCase();
    if (tag === "BR") {
      chunks.push("\n");
      return;
    }
    Array.from(elem.childNodes).forEach(walk);
    if (COUNT_BLOCK_TAGS.has(tag)) {
      if (chunks.length > 0 && !chunks[chunks.length - 1]!.endsWith("\n")) {
        chunks.push("\n");
      }
    }
  };
  walk(rootEl);
  return chunks.join("").replace(/\n+$/, "");
}

function stripInlineNoteRefsAndShapes(
  clone: HTMLElement,
  seenFnIds: ReadonlySet<string>,
  seenEnIds: ReadonlySet<string>,
  notesParts: string[]
): void {
  clone.querySelectorAll<HTMLElement>("sup[data-wo-footnote-ref]").forEach((sup) => {
    const refId = sup.dataset.woFootnoteRef ?? "";
    if (!seenFnIds.has(refId) && sup.dataset.woFootnoteText?.trim()) {
      notesParts.push(sup.dataset.woFootnoteText.trim());
    }
    sup.remove();
  });
  clone.querySelectorAll<HTMLElement>("sup[data-wo-endnote-ref]").forEach((sup) => {
    const refId = sup.dataset.woEndnoteRef ?? "";
    if (!seenEnIds.has(refId) && sup.dataset.woEndnoteText?.trim()) {
      notesParts.push(sup.dataset.woEndnoteText.trim());
    }
    sup.remove();
  });
  clone.querySelectorAll<HTMLElement>("[data-wo-shape], [data-wo-textbox]").forEach((shapeEl) => {
    const shapeTxt = serializeDomWithBlockBreaks(shapeEl).trim();
    if (shapeTxt) notesParts.push(shapeTxt);
    shapeEl.remove();
  });
}

function collectDeduplicatedNotesFromClone(clone: HTMLElement): string {
  const notesParts: string[] = [];
  const seenFnIds = new Set<string>();
  const seenEnIds = new Set<string>();
  clone.querySelectorAll(".wo-footnote-back, .wo-endnote-back, hr.wo-footnote-divider, hr.wo-endnote-divider").forEach((el) => el.remove());
  clone.querySelectorAll<HTMLElement>("section.wo-footnote-store, [data-wo-footnote-store]").forEach((storeEl) => {
    storeEl.querySelectorAll<HTMLElement>(".wo-footnote-item, [data-wo-footnote-id]").forEach((itemEl) => {
      const idMatch = (itemEl.id || "").match(/wo-fn-note-(\d+)/);
      const fnId = itemEl.dataset.woFootnoteId ?? idMatch?.[1] ?? "";
      if (fnId) seenFnIds.add(fnId);
      const cleanTxt = (itemEl.textContent ?? "").trim();
      if (cleanTxt) notesParts.push(cleanTxt);
    });
    storeEl.remove();
  });
  clone.querySelectorAll<HTMLElement>("section.wo-endnote-section").forEach((storeEl) => {
    storeEl.querySelectorAll<HTMLElement>(".wo-endnote-item").forEach((itemEl) => {
      const idMatch = (itemEl.id || "").match(/wo-en-note-(\d+)/);
      if (idMatch?.[1]) seenEnIds.add(idMatch[1]);
      const cleanTxt = (itemEl.textContent ?? "").trim();
      if (cleanTxt) notesParts.push(cleanTxt);
    });
    storeEl.remove();
  });
  stripInlineNoteRefsAndShapes(clone, seenFnIds, seenEnIds, notesParts);
  return notesParts.join("\n");
}

export function extractCleanCountTexts(pageEl: HTMLElement): { bodyText: string; notesText: string; isSelection: boolean } {
  const selRange = peekWriterRange(pageEl);
  if (selRange && !selRange.collapsed) {
    const frag = selRange.cloneContents();
    const holder = document.createElement("div");
    holder.appendChild(frag);
    holder.querySelectorAll("[data-wo-comment]").forEach((el) => unwrapOrRemoveCommentNode(el));
    holder.querySelectorAll("rt, rp, del.wo-rev-del, [data-wo-find-ignore], [data-wo-ui-chrome]").forEach((el) => el.remove());
    const selNotes = collectDeduplicatedNotesFromClone(holder);
    return { bodyText: serializeDomWithBlockBreaks(holder), notesText: selNotes, isSelection: true };
  }
  const clone = pageEl.cloneNode(true) as HTMLElement;
  clone.querySelectorAll("[data-wo-comment]").forEach((el) => unwrapOrRemoveCommentNode(el));
  clone.querySelectorAll("rt, rp, del.wo-rev-del, [data-wo-find-ignore], [data-wo-watermark], [data-wo-ui-chrome]").forEach((el) => el.remove());
  const notesText = collectDeduplicatedNotesFromClone(clone);
  return { bodyText: serializeDomWithBlockBreaks(clone), notesText, isSelection: false };
}

function renderWordCountTableHtml(metrics: WordCountMetrics): string {
  const rows: ReadonlyArray<readonly [string, number, string]> = [
    [t("writer.proofingDlg.statPages"), metrics.pages, "valPages"],
    [t("writer.proofingDlg.statWords"), metrics.words, "valWords"],
    [t("writer.proofingDlg.statCharsNoSpaces"), metrics.charsNoSpaces, "valCharsNoSpaces"],
    [t("writer.proofingDlg.statCharsWithSpaces"), metrics.charsWithSpaces, "valCharsWithSpaces"],
    [t("writer.proofingDlg.statParagraphs"), metrics.paragraphs, "valParagraphs"],
    [t("writer.proofingDlg.statLines"), metrics.lines, "valLines"],
    [t("writer.proofingDlg.statNonAsianWords"), metrics.nonAsianWords, "valNonAsianWords"],
    [t("writer.proofingDlg.statAsianChars"), metrics.asianChars, "valAsianChars"]
  ];
  return rows
    .map(([lbl, val, name]) => `<div style="display:flex;justify-content:space-between;"><span>${lbl}</span><strong data-object-name="${name}">${val}</strong></div>`)
    .join("");
}

/** 打开原版规格「字数统计（WordCountDlg）」模态对话框。 */
export function openWriterWordCountDialog(pageEl: HTMLElement, realPageCount: number): void {
  const extracted = extractCleanCountTexts(pageEl);
  const chkNotes = Object.assign(document.createElement("input"), { type: "checkbox", checked: true, disabled: extracted.isSelection });
  chkNotes.dataset.objectName = "cbIncludeTextboxesAndNotes";
  const tableEl = document.createElement("div");
  tableEl.style.cssText = "display:flex;flex-direction:column;gap:5px;padding:8px 10px;background:var(--shell-bg, #f8fafc);border:1px solid var(--border-color, #cbd5e1);border-radius:4px;font-size:12px;color:var(--text-primary, #1e293b);";
  const renderRows = (): void => {
    tableEl.innerHTML = renderWordCountTableHtml(computeWordCountMetrics(extracted.bodyText, extracted.notesText, realPageCount, chkNotes.checked));
  };
  chkNotes.addEventListener("change", renderRows);
  renderRows();
  const chkWrap = document.createElement("label");
  chkWrap.style.cssText = "display:flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;color:var(--text-primary, #1e293b);";
  chkWrap.append(chkNotes, document.createTextNode(t("writer.proofingDlg.includeNotesChk")));
  const body = document.createElement("div");
  body.dataset.objectName = "WordCountDlg";
  body.style.cssText = "display:flex;flex-direction:column;gap:8px;color:var(--text-primary, #1e293b);";
  const headText = t("writer.proofingDlg.statHeader") + (extracted.isSelection ? ` ${t("writer.proofingDlg.selectionScopeHint")}` : "");
  body.append(Object.assign(document.createElement("div"), { style: "font-size:12px;font-weight:600;", textContent: headText }), tableEl, chkWrap);
  openWriterFormDialog({ title: t("writer.proofingDlg.wordCountTitle"), dialogId: "wo-word-count-dialog", isInfoOnly: true, widthPx: 350, body });
}

/** 打开原版规格「中文简繁转换（ChineseTranslationDlg）」对话框。 */
export function openChineseTranslationDialog(pageEl: HTMLElement, onCommitted: () => void): void {
  let dir: "sc2tc" | "tc2sc" = "sc2tc";
  let useTerms = true;
  const rbSc2Tc = Object.assign(document.createElement("input"), { type: "radio", name: "woTcscDir", checked: true });
  rbSc2Tc.dataset.objectName = "rbScToTc";
  const rbTc2Sc = Object.assign(document.createElement("input"), { type: "radio", name: "woTcscDir", checked: false });
  rbTc2Sc.dataset.objectName = "rbTcToSc";
  rbSc2Tc.addEventListener("change", () => { if (rbSc2Tc.checked) dir = "sc2tc"; });
  rbTc2Sc.addEventListener("change", () => { if (rbTc2Sc.checked) dir = "tc2sc"; });

  const chkTerms = Object.assign(document.createElement("input"), { type: "checkbox", checked: true });
  chkTerms.dataset.objectName = "chkCommonTerms";
  chkTerms.addEventListener("change", () => { useTerms = chkTerms.checked; });

  const body = document.createElement("div");
  body.dataset.objectName = "ChineseTranslationDlg";
  body.style.cssText = "display:flex;flex-direction:column;gap:8px;font-size:12px;color:var(--text-primary, #1e293b);";
  const row1 = document.createElement("label"); row1.append(rbSc2Tc, " ", t("writer.proofingDlg.tcscSc2Tc"));
  const row2 = document.createElement("label"); row2.append(rbTc2Sc, " ", t("writer.proofingDlg.tcscTc2Sc"));
  const row3 = document.createElement("label"); row3.append(chkTerms, " ", t("writer.proofingDlg.tcscCommonTermsChk"));
  body.append(Object.assign(document.createElement("strong"), { textContent: t("writer.proofingDlg.tcscDirGroup") }), row1, row2, row3);
  openWriterFormDialog({
    title: t("writer.proofingDlg.tcscTitle"),
    dialogId: "wo-chinese-translation-dialog",
    widthPx: 360,
    body,
    onConfirm: () => {
      void ensureTcscAndSpellLoaded().then(() => {
        convertElementDomTcsc(pageEl, dir, useTerms);
        onCommitted();
        showCommandExecutionToast(t("writer.proofingDlg.tcscAppliedToast"));
      });
      return true;
    }
  });
}

interface SpellIssueItem {
  textNode: Text;
  wrongWord: string;
  suggestions: string[];
}

function isNodeExcludedFromSpellScan(node: Node): boolean {
  const parentEl = node instanceof Element ? node : node.parentElement;
  if (!parentEl) return false;
  if (parentEl.closest("del.wo-rev-del, [data-wo-find-ignore], [data-wo-ui-chrome], section.wo-footnote-store, [data-wo-footnote-store]")) {
    return true;
  }
  const commentAnc = parentEl.closest("[data-wo-comment]");
  return Boolean(commentAnc && isPureCommentBadgeNode(commentAnc));
}

function scanDocumentSpellIssues(pageEl: HTMLElement): SpellIssueItem[] {
  markMisspelledEnglishWordsInDom(pageEl);
  const issues: SpellIssueItem[] = [];
  pageEl.querySelectorAll<HTMLElement>("span.wo-en-misspelled").forEach((span) => {
    if (isNodeExcludedFromSpellScan(span)) {
      span.replaceWith(document.createTextNode(span.textContent ?? ""));
      return;
    }
    const word = span.dataset.misspelled ?? span.textContent ?? "";
    if (!word || userCustomDictionary.has(word.toLowerCase()) || sessionIgnoredWords.has(word)) return;
    if (span.firstChild instanceof Text) {
      issues.push({ textNode: span.firstChild, wrongWord: word, suggestions: suggestEnglishCorrections(word) });
    }
  });
  const walker = document.createTreeWalker(pageEl, NodeFilter.SHOW_TEXT);
  for (let cur = walker.nextNode() as Text | null; cur; cur = walker.nextNode() as Text | null) {
    if (isNodeExcludedFromSpellScan(cur)) continue;
    const val = cur.nodeValue ?? "";
    for (const [wrongCn, rightCn] of CN_TYPO_PAIRS) {
      if (wrongCn !== rightCn && val.includes(wrongCn) && !userCustomDictionary.has(wrongCn) && !sessionIgnoredWords.has(wrongCn)) {
        issues.push({ textNode: cur, wrongWord: wrongCn, suggestions: [rightCn] });
      }
    }
  }
  return issues;
}

function replaceWordInTextNode(issue: SpellIssueItem, replacement: string): void {
  const parentSpan = issue.textNode.parentElement;
  if (parentSpan?.classList.contains("wo-en-misspelled")) {
    parentSpan.replaceWith(document.createTextNode(replacement));
    return;
  }
  const raw = issue.textNode.nodeValue ?? "";
  issue.textNode.nodeValue = raw.replace(issue.wrongWord, replacement);
}

function buildSpellDialogBody(
  wordBox: HTMLInputElement,
  suggSelect: HTMLSelectElement,
  actions: ReadonlyArray<readonly [string, string, () => void]>
): HTMLElement {
  const leftCol = document.createElement("div");
  leftCol.style.cssText = "flex:1;display:flex;flex-direction:column;gap:6px;font-size:12px;color:var(--text-primary, #1e293b);";
  leftCol.append(
    Object.assign(document.createElement("div"), { textContent: t("writer.proofingDlg.spellNotInDict") }),
    wordBox,
    Object.assign(document.createElement("div"), { textContent: t("writer.proofingDlg.spellSuggestions") }),
    suggSelect
  );
  const rightCol = document.createElement("div");
  rightCol.style.cssText = "width:108px;display:flex;flex-direction:column;gap:6px;padding-top:18px;";
  for (const [objName, label, handler] of actions) {
    const btn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: label });
    btn.dataset.objectName = objName;
    btn.addEventListener("click", handler);
    rightCol.appendChild(btn);
  }
  const body = document.createElement("div");
  body.dataset.objectName = "DlgCheckSpelling";
  body.style.cssText = "display:flex;gap:12px;";
  body.append(leftCol, rightCol);
  return body;
}

/** 打开原版规格「拼写和语法检查（DlgCheckSpelling）」交互纠错对话框。 */
export function openInteractiveSpellcheckDialog(pageEl: HTMLElement, onCommitted: () => void): void {
  void ensureTcscAndSpellLoaded().then(() => {
    const issues = scanDocumentSpellIssues(pageEl);
    if (issues.length === 0) {
      showCommandExecutionToast(t("writer.proofingDlg.spellCleanToast"));
      return;
    }
    mountSpellcheckStepModal(pageEl, issues, onCommitted);
  });
}

function mountSpellcheckStepModal(_pageEl: HTMLElement, issues: SpellIssueItem[], onCommitted: () => void): void {
  let cursor = 0;
  let fixedCount = 0;
  const wordBox = Object.assign(document.createElement("input"), { type: "text", readOnly: true });
  wordBox.dataset.objectName = "edMisspelledWord";
  wordBox.style.cssText = "width:100%;height:28px;border:1px solid #ef4444;background:var(--shell-bg, #ffffff);color:#ef4444;font-weight:600;border-radius:4px;padding:0 8px;box-sizing:border-box;";
  const suggSelect = document.createElement("select");
  suggSelect.dataset.objectName = "lbSuggestions";
  suggSelect.size = 5;
  suggSelect.style.cssText = "width:100%;border:1px solid var(--border-color, #cbd5e1);background:var(--surface-bg, #ffffff);color:var(--text-primary, #1e293b);border-radius:4px;padding:4px;font-size:12px;";
  const advance = (): void => {
    while (cursor < issues.length && sessionIgnoredWords.has(issues[cursor].wrongWord)) cursor += 1;
    if (cursor >= issues.length) {
      document.getElementById("wo-spellcheck-dialog")?.remove();
      onCommitted();
      showCommandExecutionToast(t("writer.proofingDlg.spellFinishedToast", { count: fixedCount }));
      return;
    }
    const cur = issues[cursor];
    wordBox.value = cur.wrongWord;
    suggSelect.innerHTML = "";
    const list = cur.suggestions.length > 0 ? cur.suggestions : [cur.wrongWord];
    list.forEach((cand, idx) => suggSelect.appendChild(Object.assign(document.createElement("option"), { value: cand, textContent: cand, selected: idx === 0 })));
  };
  const changeAll = (): void => {
    const targetWord = issues[cursor].wrongWord;
    const rep = suggSelect.value || targetWord;
    for (let i = cursor; i < issues.length; i += 1) { if (issues[i].wrongWord === targetWord) { replaceWordInTextNode(issues[i], rep); fixedCount += 1; } }
    sessionIgnoredWords.add(targetWord);
    advance();
  };
  const body = buildSpellDialogBody(wordBox, suggSelect, [
    ["pbIgnoreOnce", t("writer.proofingDlg.spellIgnoreOnce"), () => { cursor += 1; advance(); }],
    ["pbIgnoreAll", t("writer.proofingDlg.spellIgnoreAll"), () => { sessionIgnoredWords.add(issues[cursor].wrongWord); cursor += 1; advance(); }],
    ["pbAddToDict", t("writer.proofingDlg.spellAddToDict"), () => { userCustomDictionary.add(issues[cursor].wrongWord.toLowerCase()); cursor += 1; advance(); }],
    ["pbChange", t("writer.proofingDlg.spellChange"), () => { replaceWordInTextNode(issues[cursor], suggSelect.value || issues[cursor].wrongWord); fixedCount += 1; cursor += 1; advance(); }],
    ["pbChangeAll", t("writer.proofingDlg.spellChangeAll"), changeAll]
  ]);
  advance();
  openWriterFormDialog({ title: t("writer.proofingDlg.spellTitle"), dialogId: "wo-spellcheck-dialog", isInfoOnly: true, widthPx: 420, body });
}
