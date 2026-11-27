/**
 * Writer 引用、审阅、校对与插入专业对话框命令精确拦截分发器：
 * 按精确控件 ID 处理批注、脚注/尾注插入与跳转及对话框、题注、交叉引用、目录/索引、
 * 书签、格式纠错、字数统计、简繁转换、拼写检查、限制编辑、朗读、动态图表与窗体域。
 */

import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { isEnglishLocale, t } from "../i18n";
import { toggleDocProtectionTaskPane } from "./WriterDocProtectionPane";
import { openWriterDropCapDialog, openWriterInsertTableDialog } from "./WriterDropCapAndTableDialogs";
import { openWriterDateTimeDialog, openWriterHyperlinkDialog, openWriterSymbolDialog } from "./WriterHyperlinkDateSymbolDialogs";
import {
  openWriterBarcodeDialog,
  openWriterDocumentFieldsDialog,
  openWriterEnvelopesDialog
} from "./WriterSmartChartBarcodeEnvelopeDialogs";
import {
  insertWriterEndnoteAtSelection,
  insertWriterFootnoteAtSelection,
  openFootnoteAndEndnoteDialog,
  toggleNoteSeparatorInPage
} from "./WriterFootnotesEngine";
import {
  openChineseTranslationDialog,
  openInteractiveSpellcheckDialog,
  openWriterWordCountDialog
} from "./WriterProofingAndTcscDialogs";
import {
  buildFormattedIndexBlockHtml,
  openCaptionDialog,
  openFullCrossReferenceDialog,
  openFullInsertIndexDialog,
  type IndexLayoutConfig
} from "./WriterReferencesDialogs";
import {
  insertBlockHtmlAtActiveCaret,
  insertHtmlAtActiveCaret,
  peekWriterRange
} from "./WriterSelectionEngine";
import { openWriterTocDialog } from "./WriterTocDialog";
import {
  isWriterCommentMutationBlocked,
  triggerWriterCommentBeforeMutate,
  unwrapOrRemoveCommentNode
} from "./WriterCommentThreadEngine";
import {
  openMarkIndexEntryDialog,
  openNonDestructiveCommentDialog,
  openUpdateTocChoiceDialog,
  openWriterBookmarksDialog,
  runParagraphFormatConsistencyProof
} from "./WriterBookmarkAndCommentDialogs";

export interface ReferenceAndReviewDispatchContext {
  pageEl: HTMLElement;
  norm: string;
  activeTargetEl: HTMLElement | null;
  getRealPageCount: () => number;
  onForceTrackChanges: () => void;
  onActivateTableTab: () => void;
  onJumpNode: (target: HTMLElement) => void;
  onInsertDynamicChart: () => void;
  onCommitted: () => void;
}

let activeCommentCursor = -1;
let activeNoteCursor = -1;
let isShowingCommentsState = true;
let isFormShadingOn = true;

export function isShowingWriterComments(): boolean {
  return isShowingCommentsState;
}

function stepThroughNodes(
  nodes: HTMLElement[],
  currentIdx: number,
  delta: 1 | -1,
  onJumpNode: (target: HTMLElement) => void
): number {
  const total = nodes.length;
  const nextIdx = currentIdx < 0 ? (delta > 0 ? 0 : total - 1) : (currentIdx + delta + total) % total;
  onJumpNode(nodes[nextIdx]);
  return nextIdx;
}

function deleteTargetOrAllCommentsInDoc(
  pageEl: HTMLElement,
  norm: string,
  comments: HTMLElement[],
  onCommitted: () => void
): boolean {
  if (norm === "deleteallcommentsindoc") {
    if (isWriterCommentMutationBlocked()) return true;
    if (comments.length > 0) triggerWriterCommentBeforeMutate();
    comments.forEach((node) => unwrapOrRemoveCommentNode(node));
    activeCommentCursor = -1;
    onCommitted();
    showCommandExecutionToast(t("writer.batch2R1.allCommentsDeletedToast", { count: comments.length }));
    return true;
  }
  if (norm === "deletecomment" || norm === "sp_deletecomment") {
    if (isWriterCommentMutationBlocked()) return true;
    if (comments.length === 0) { showCommandExecutionToast(t("writer.batch2R1.noCommentsToast")); return true; }
    const range = peekWriterRange(pageEl);
    const anchorEl = range?.startContainer instanceof Element ? range.startContainer : range?.startContainer.parentElement;
    const hitComment = anchorEl?.closest<HTMLElement>("[data-wo-comment]") ?? comments[Math.max(0, Math.min(activeCommentCursor, comments.length - 1))];
    triggerWriterCommentBeforeMutate();
    unwrapOrRemoveCommentNode(hitComment);
    onCommitted();
    showCommandExecutionToast(t("writer.batch2R1.commentDeletedToast"));
    return true;
  }
  return false;
}

function handleCommentExactCommands(ctx: ReferenceAndReviewDispatchContext): boolean {
  const { pageEl, norm, onJumpNode, onCommitted } = ctx;
  if (norm === "insertcommentintoolbar" || norm === "m_insertcommentintoolbar" || norm === "insertcomment") {
    if (isWriterCommentMutationBlocked()) return true;
    openNonDestructiveCommentDialog(pageEl, onCommitted);
    return true;
  }
  if (norm === "showcomments" || norm === "rshoworhidecomment") {
    isShowingCommentsState = !isShowingCommentsState;
    pageEl.classList.toggle("wo-hide-comments", !isShowingCommentsState);
    onCommitted();
    showCommandExecutionToast(t(isShowingCommentsState ? "writer.batch2R1.commentsShownToast" : "writer.batch2R1.commentsHiddenToast"));
    return true;
  }
  const comments = Array.from(pageEl.querySelectorAll<HTMLElement>("[data-wo-comment]"));
  if (norm === "previouscomment" || norm === "nextcomment") {
    if (comments.length === 0) { showCommandExecutionToast(t("writer.batch2R1.noCommentsToast")); return true; }
    activeCommentCursor = stepThroughNodes(comments, activeCommentCursor, norm === "nextcomment" ? 1 : -1, onJumpNode);
    showCommandExecutionToast(t("writer.batch2R1.commentJumpedToast", { index: activeCommentCursor + 1, total: comments.length }));
    return true;
  }
  return deleteTargetOrAllCommentsInDoc(pageEl, norm, comments, onCommitted);
}

function handleFootnoteAndEndnoteCommands(ctx: ReferenceAndReviewDispatchContext): boolean {
  const { pageEl, norm, onJumpNode, onCommitted } = ctx;
  if (norm === "footnoteinsert" || norm === "insertfootnote") {
    const num = insertWriterFootnoteAtSelection(pageEl);
    onCommitted();
    showCommandExecutionToast(t("writer.canvas.endnoteInsertedToast", { num }));
    return true;
  }
  if (norm === "endnoteinsertword" || norm === "insertendnote") {
    const num = insertWriterEndnoteAtSelection(pageEl);
    onCommitted();
    showCommandExecutionToast(t("writer.canvas.endnoteInsertedToast", { num }));
    return true;
  }
  if (norm === "detailedsettingslist_references" || norm === "insertfootnoteinreftab" || norm === "footandendnote") {
    openFootnoteAndEndnoteDialog(pageEl, onCommitted);
    return true;
  }
  if (norm === "showorhidenoteseparatorinreferencetab") {
    toggleNoteSeparatorInPage(pageEl);
    onCommitted();
    return true;
  }
  if (norm === "footnotepreviousword" || norm === "footnotenextword" || norm === "endnotepreviousword" || norm === "endnotenextword") {
    const isFoot = norm.startsWith("footnote");
    const notes = Array.from(pageEl.querySelectorAll<HTMLElement>(isFoot ? "sup[data-wo-footnote-ref]" : "sup[data-wo-endnote-ref]"));
    const kindName = t(isFoot ? "writer.batch2R1.kindFootnote" : "writer.batch2R1.kindEndnote");
    if (notes.length === 0) { showCommandExecutionToast(t("writer.batch2R1.noNotesToast", { kind: kindName })); return true; }
    activeNoteCursor = stepThroughNodes(notes, activeNoteCursor, norm.includes("next") ? 1 : -1, onJumpNode);
    showCommandExecutionToast(t("writer.batch2R1.noteJumpedToast", { kind: kindName, index: activeNoteCursor + 1, total: notes.length }));
    return true;
  }
  return false;
}

function handleReferencesAndBookmarkCommands(ctx: ReferenceAndReviewDispatchContext): boolean {
  const { pageEl, norm, activeTargetEl, onJumpNode, onCommitted } = ctx;
  if (norm === "insertcaptiontoolbar" || norm === "insertcaption") {
    openCaptionDialog(pageEl, activeTargetEl, onCommitted);
    return true;
  }
  if (norm === "r_crossreferencerainbow") { openFullCrossReferenceDialog(pageEl, onCommitted); return true; }
  if (norm === "insertindextablestoolbar") {
    openWriterTocDialog(pageEl, false, (html) => { insertBlockHtmlAtActiveCaret(pageEl, html); onCommitted(); });
    return true;
  }
  if (norm === "updatetocrainbow") { openUpdateTocChoiceDialog(pageEl, onCommitted); return true; }
  if (norm === "indexmarkentry") { openMarkIndexEntryDialog(pageEl, onCommitted); return true; }
  if (norm === "insertindex") { openFullInsertIndexDialog(pageEl, onCommitted); return true; }
  if (norm === "updateindex") {
    const existing = pageEl.querySelector<HTMLElement>("[data-wo-index]");
    const cfg: IndexLayoutConfig = {
      styleMode: existing?.dataset.idxStyle === "runIn" ? "runIn" : "indented",
      columns: Number.parseInt(existing?.dataset.idxCols ?? "2", 10) || 2,
      rightAlignPage: existing?.dataset.idxRight !== "0",
      leader: (existing?.dataset.idxLeader as IndexLayoutConfig["leader"] | undefined) ?? "."
    };
    const built = buildFormattedIndexBlockHtml(pageEl, cfg);
    if (existing) existing.outerHTML = built.html;
    else insertBlockHtmlAtActiveCaret(pageEl, built.html);
    onCommitted();
    showCommandExecutionToast(t("writer.batch2R1.indexUpdatedToast", { count: built.count }));
    return true;
  }
  if (norm === "m_rbinsertbookmark" || norm === "insertbookmark") {
    openWriterBookmarksDialog(pageEl, onJumpNode, onCommitted);
    return true;
  }
  return false;
}

function handleProofingTcscAndProtectionCommands(ctx: ReferenceAndReviewDispatchContext): boolean {
  const { pageEl, norm, getRealPageCount, onForceTrackChanges, onCommitted } = ctx;
  if (norm === "wordcounttoolbar" || norm === "wordcount") {
    openWriterWordCountDialog(pageEl, getRealPageCount());
    return true;
  }
  if (norm === "switchsimplifiedandtraditionalchinese") {
    openChineseTranslationDialog(pageEl, onCommitted);
    return true;
  }
  if (norm === "checkspelling" || norm === "checkspellingtoolbar") {
    openInteractiveSpellcheckDialog(pageEl, onCommitted);
    return true;
  }
  if (norm === "restricteditingrainbow" || norm === "restrictediting") {
    toggleDocProtectionTaskPane(pageEl, onForceTrackChanges, onCommitted);
    return true;
  }
  return false;
}

function speakTextWithSynthesis(text: string, isSelection: boolean): void {
  if (!("speechSynthesis" in window)) { showCommandExecutionToast(t("writer.canvas.speechUnsupportedToast")); return; }
  window.speechSynthesis.cancel();
  const cleanText = text.replace(/\u200B/g, "").trim();
  if (!cleanText) { showCommandExecutionToast(t("writer.canvas.speechEmptyToast")); return; }
  const utter = new SpeechSynthesisUtterance(cleanText);
  utter.lang = isEnglishLocale() ? "en-US" : "zh-CN";
  window.speechSynthesis.speak(utter);
  showCommandExecutionToast(t(isSelection ? "writer.canvas.speechReadingSelectionToast" : "writer.canvas.speechReadingDocToast"));
}

function readCleanDocumentSpeechText(pageEl: HTMLElement): string {
  const clone = pageEl.cloneNode(true) as HTMLElement;
  clone.querySelectorAll("[data-wo-comment]").forEach((el) => unwrapOrRemoveCommentNode(el));
  clone.querySelectorAll("del.wo-rev-del, [data-wo-ui-chrome], [data-wo-xe], [data-wo-footnote-store]").forEach((el) => el.remove());
  return (clone.innerText || clone.textContent || "").trim();
}

function handleSpeechProofAndChartCommands(ctx: ReferenceAndReviewDispatchContext): boolean {
  const { pageEl, norm, onInsertDynamicChart, onCommitted } = ctx;
  if (norm === "extformatproofcmd") { runParagraphFormatConsistencyProof(pageEl, onCommitted); return true; }
  if (norm === "insertdynamicchart") { onInsertDynamicChart(); return true; }
  if (norm === "texttospeechall") { speakTextWithSynthesis(readCleanDocumentSpeechText(pageEl), false); return true; }
  if (norm === "texttospeechselect") {
    const selText = peekWriterRange(pageEl)?.toString().replace(/\u200B/g, "").trim() ?? "";
    if (!selText) { showCommandExecutionToast(t("writer.batch2R1.speechNoSelectionToast")); return true; }
    speakTextWithSynthesis(selText, true);
    return true;
  }
  if (norm === "extttstool" || norm === "aispeaker" || norm === "oldtexttospeechoption") {
    if ("speechSynthesis" in window && window.speechSynthesis.speaking) {
      window.speechSynthesis.cancel();
      showCommandExecutionToast(t("writer.canvas.speechStoppedToast"));
      return true;
    }
    const selText = peekWriterRange(pageEl)?.toString().replace(/\u200B/g, "").trim() ?? "";
    speakTextWithSynthesis(selText || readCleanDocumentSpeechText(pageEl), selText.length > 0);
    return true;
  }
  return false;
}

function handleAutoTextAndCanvasCascadeCommands(pageEl: HTMLElement, norm: string, onCommitted: () => void): boolean {
  if (norm === "autotext_pagexofy") {
    insertHtmlAtActiveCaret(pageEl, `<span data-wo-field-code="PAGE">1</span> / <span data-wo-field-code="NUMPAGES">1</span>`);
    onCommitted();
    return true;
  }
  if (norm === "autotext_confidential") {
    insertHtmlAtActiveCaret(pageEl, `<strong>${t("writer.galleries.autoTextConfidential")}</strong>`);
    onCommitted();
    return true;
  }
  if (norm === "insertcanvas") {
    insertBlockHtmlAtActiveCaret(pageEl, `<div data-wo-canvas="1" style="margin:12px 0;padding:18px;min-height:110px;border:1.5px dashed #64748b;border-radius:6px;background:#f8fafc;text-align:center;color:#64748b;font-size:10.5pt;">${t("writer.batch2R1.canvasPlaceholder")}</div>`);
    onCommitted();
    return true;
  }
  return false;
}

function handleFormsAndAutoTextCascadeCommands(ctx: ReferenceAndReviewDispatchContext): boolean {
  const { pageEl, norm, onCommitted } = ctx;
  const shadeBg = isFormShadingOn ? "background:#e2e8f0;" : "";
  if (norm === "formtextfield") {
    insertHtmlAtActiveCaret(pageEl, `<span data-wo-form-field="text" style="padding:1px 8px;border-bottom:1px solid #64748b;${shadeBg}">[    ]</span>`);
    onCommitted();
    return true;
  }
  if (norm === "formcheckboxfield" || norm === "rb_formstoolbox") {
    insertHtmlAtActiveCaret(pageEl, `<label data-wo-form-field="checkbox" style="display:inline-flex;align-items:center;gap:3px;${shadeBg}"><input type="checkbox" /></label>`);
    onCommitted();
    return true;
  }
  if (norm === "formdropdownfield") {
    insertHtmlAtActiveCaret(pageEl, `<select data-wo-form-field="dropdown" style="font-size:10.5pt;${shadeBg}"><option>Option 1</option><option>Option 2</option></select>`);
    onCommitted();
    return true;
  }
  if (norm === "formfieldshading") {
    isFormShadingOn = !isFormShadingOn;
    pageEl.querySelectorAll<HTMLElement>("[data-wo-form-field]").forEach((el) => { el.style.background = isFormShadingOn ? "#e2e8f0" : "transparent"; });
    onCommitted();
    return true;
  }
  if (norm === "formresetfields") {
    pageEl.querySelectorAll<HTMLInputElement>("[data-wo-form-field] input[type='checkbox']").forEach((chk) => { chk.checked = false; });
    onCommitted();
    return true;
  }
  return handleAutoTextAndCanvasCascadeCommands(pageEl, norm, onCommitted);
}

function handleInsertProfessionalDialogs(ctx: ReferenceAndReviewDispatchContext): boolean {
  const { pageEl, norm, onActivateTableTab, onCommitted } = ctx;
  if (norm === "sdropcap" || norm === "dropcap") {
    openWriterDropCapDialog(pageEl, onCommitted);
    return true;
  }
  if (norm === "inserttableintoolbar" || norm === "tableinsertdialogword") {
    openWriterInsertTableDialog(pageEl, onActivateTableTab, onCommitted);
    return true;
  }
  if (norm === "m_rbhyperlink" || norm === "inserthyperlink" || norm === "hyperlink") {
    openWriterHyperlinkDialog(pageEl, onCommitted);
    return true;
  }
  if (norm === "insertdatetimetoolbar" || norm === "insertdatetime") {
    openWriterDateTimeDialog(pageEl, onCommitted);
    return true;
  }
  if (norm === "othersymbol") {
    openWriterSymbolDialog(pageEl, onCommitted);
    return true;
  }
  if (norm === "insertqrcode" || norm === "rb_morecomplexobj") { openWriterBarcodeDialog(pageEl, "qr", onCommitted); return true; }
  if (norm === "insertbarcode") { openWriterBarcodeDialog(pageEl, "code128", onCommitted); return true; }
  if (norm === "insertdocbarcode") { openWriterBarcodeDialog(pageEl, "pdf417", onCommitted); return true; }
  if (norm === "insertenvelopes") { openWriterEnvelopesDialog(pageEl, onCommitted); return true; }
  if (norm === "m_rbinsertdocumentfield") { openWriterDocumentFieldsDialog(pageEl, onCommitted); return true; }
  return false;
}

/** 分发 B2-R1 ~ B2-R5 高优先级命令，命中返回 true。 */
export function dispatchReferenceAndReviewCommands(ctx: ReferenceAndReviewDispatchContext): boolean {
  if (handleCommentExactCommands(ctx)) return true;
  if (handleFootnoteAndEndnoteCommands(ctx)) return true;
  if (handleReferencesAndBookmarkCommands(ctx)) return true;
  if (handleProofingTcscAndProtectionCommands(ctx)) return true;
  if (handleInsertProfessionalDialogs(ctx)) return true;
  if (handleSpeechProofAndChartCommands(ctx)) return true;
  return handleFormsAndAutoTextCascadeCommands(ctx);
}
