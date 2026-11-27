/**
 * Writer 书签、批注、目录更新与索引标记轻量对话框及结构扫描：
 * - 新建批注弹窗（非破坏性追加锚点，绝不删除用户所选正文）
 * - 更新目录弹窗（DlgUpdateTableOfContents：只更新页码 / 更新整个目录）
 * - 标记索引项与构建/更新索引块（分离 IndexMarkEntry / InsertIndex / UpdateIndex）
 * - 书签弹窗（合法标识符校验、添加/删除/定位跳转，分离超链接）
 * - 交叉引用弹窗（引用标题/书签并插入带页内跳转的 REF 域链接）
 * - 格式纠错扫描（ExtFormatProofCmd：检测正文字体/字号/行距偏离基准段落）
 */

import { showCommandExecutionToast, showNativeDialogModal } from "../components/RibbonPopupMenu";
import { openWriterFormDialog } from "../components/WriterFormDialog";
import { t } from "../i18n";
import { getActiveRevisionAuthorName } from "./WriterReviewConfigStore";
import {
  insertBlockHtmlAtActiveCaret,
  insertHtmlAfterSelectionWithoutDeleting,
  insertHtmlAtActiveCaret,
  peekWriterRange
} from "./WriterSelectionEngine";
import {
  buildFormattedTocBlockHtml,
  readTocOptionsFromElement,
  resolveElementPageNumber,
  triggerRegisteredTocSyncRelayout
} from "./WriterTocDialog";

export function escapeSelectorIdentSafe(rawIdent: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
    return CSS.escape(rawIdent);
  }
  return rawIdent.replace(/([!"#$%&'()*+,./:;<=>?@[\\\]^`{|}~])/g, "\\$1");
}

export function findBookmarkOrAnchorTarget(rootEl: ParentNode, rawAnchorName: string): HTMLElement | null {
  const stripped = rawAnchorName.replace(/^#/, "").trim();
  if (!stripped) return null;
  let decodedName = stripped;
  try {
    decodedName = decodeURIComponent(stripped);
  } catch (decodeErr: unknown) {
    if (decodeErr instanceof Error && decodeErr.message.length === 0) decodedName = stripped;
  }
  const candidates = decodedName !== stripped ? [decodedName, stripped] : [stripped];
  for (const nameItem of candidates) {
    const escaped = escapeSelectorIdentSafe(nameItem);
    const hit =
      rootEl.querySelector<HTMLElement>(`[data-wo-bookmark="${escaped}"]`) ??
      rootEl.querySelector<HTMLElement>(`#${escaped}`) ??
      rootEl.querySelector<HTMLElement>(`a[name="${escaped}"]`);
    if (hit) return hit;
  }
  return null;
}

const VALID_BOOKMARK_RE = /^[A-Za-z_\u4e00-\u9fa5][A-Za-z0-9_\u4e00-\u9fa5]{0,39}$/;

function escapeHtmlSafe(raw: string): string {
  return raw.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function makeLabeledField(labelText: string, controlEl: HTMLElement): HTMLDivElement {
  const row = document.createElement("div");
  row.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:10px;font-size:12px;";
  const labelEl = Object.assign(document.createElement("span"), { textContent: labelText });
  row.append(labelEl, controlEl);
  return row;
}

/** 打开新建批注弹窗，确认后在选区末尾插入批注标记而不删除所选正文。 */
export function openNonDestructiveCommentDialog(pageEl: HTMLElement, onCommitted: () => void): void {
  const input = Object.assign(document.createElement("input"), {
    type: "text",
    value: t("writer.batch2R1.insertCommentDefault")
  });
  input.dataset.objectName = "commentTextInput";
  input.style.cssText = "width:210px;height:26px;border:1px solid #cbd5e1;border-radius:4px;padding:0 8px;font-size:12px;";
  const body = document.createElement("div");
  body.appendChild(makeLabeledField(t("writer.batch2R1.insertCommentLabel"), input));

  openWriterFormDialog({
    title: t("writer.batch2R1.insertCommentTitle"),
    dialogId: "wo-insert-comment-dialog",
    widthPx: 350,
    body,
    onConfirm: () => {
      const cleanNote = escapeHtmlSafe(input.value.trim() || t("writer.batch2R1.insertCommentDefault"));
      const safeAuthor = escapeHtmlSafe(getActiveRevisionAuthorName());
      const nowIso = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
      const badgeHtml =
        `<span data-wo-comment="1" data-comment-author="${safeAuthor}" data-rev-author="${safeAuthor}" ` +
        `data-comment-date="${nowIso}" data-rev-time="${nowIso}" data-comment-text="${cleanNote}" ` +
        `style="background:#fff3cd;border-bottom:2px solid #f59e0b;padding:1px 6px;margin-left:3px;font-size:9.5pt;border-radius:3px;">[${cleanNote}]</span>`;
      insertHtmlAfterSelectionWithoutDeleting(pageEl, badgeHtml);
      onCommitted();
      showCommandExecutionToast(t("writer.batch2R1.commentInsertedToast"));
      return true;
    }
  });
}

function applyTocUpdateByMode(pageEl: HTMLElement, existingToc: HTMLElement, isEntireTable: boolean): void {
  triggerRegisteredTocSyncRelayout();
  if (!isEntireTable) {
    existingToc.querySelectorAll<HTMLElement>("[data-toc-target]").forEach((itemRow) => {
      const targetId = itemRow.dataset.tocTarget || "";
      const targetNode = targetId ? findBookmarkOrAnchorTarget(pageEl, targetId) : null;
      const pageSpan = itemRow.querySelector<HTMLElement>("[data-toc-page='1']");
      if (targetNode && pageSpan) pageSpan.textContent = String(resolveElementPageNumber(pageEl, targetNode));
    });
    triggerRegisteredTocSyncRelayout();
    return;
  }
  const savedOpts = readTocOptionsFromElement(existingToc);
  const rebuilt = buildFormattedTocBlockHtml(pageEl, { ...savedOpts, shouldPageBreakAfter: false });
  existingToc.outerHTML = rebuilt.html;
  triggerRegisteredTocSyncRelayout();
  const updatedToc = pageEl.querySelector<HTMLElement>("[data-wo-toc]");
  if (updatedToc) {
    const secondPass = buildFormattedTocBlockHtml(pageEl, { ...savedOpts, shouldPageBreakAfter: false });
    updatedToc.outerHTML = secondPass.html;
    triggerRegisteredTocSyncRelayout();
  }
}

/** 打开「更新目录」弹窗（只更新页码 / 更新整个目录），无目录时弹提示且不乱插新块。 */
export function openUpdateTocChoiceDialog(pageEl: HTMLElement, onCommitted: () => void): void {
  const existingToc = pageEl.querySelector<HTMLElement>("[data-wo-toc]");
  if (!existingToc) {
    showCommandExecutionToast(t("writer.batch2R1.noTocToUpdateToast"));
    return;
  }
  let isEntireTable = true;
  const rbPageOnly = Object.assign(document.createElement("input"), { type: "radio", name: "woUpdateTocMode", checked: false });
  rbPageOnly.dataset.objectName = "rbPageNumbersOnly";
  const rbEntire = Object.assign(document.createElement("input"), { type: "radio", name: "woUpdateTocMode", checked: true });
  rbEntire.dataset.objectName = "rbEntireTable";
  rbPageOnly.addEventListener("change", () => { if (rbPageOnly.checked) isEntireTable = false; });
  rbEntire.addEventListener("change", () => { if (rbEntire.checked) isEntireTable = true; });
  const row1 = document.createElement("label");
  row1.style.cssText = "display:flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;";
  row1.append(rbPageOnly, document.createTextNode(t("writer.batch2R1.updatePageNumbersOnly")));
  const row2 = document.createElement("label");
  row2.style.cssText = "display:flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;";
  row2.append(rbEntire, document.createTextNode(t("writer.batch2R1.updateEntireTable")));
  const body = document.createElement("div");
  body.dataset.objectName = "DlgUpdateTableOfContents";
  body.style.cssText = "display:flex;flex-direction:column;gap:8px;";
  body.append(row1, row2);
  openWriterFormDialog({
    title: t("writer.batch2R1.updateTocTitle"),
    dialogId: "wo-update-toc-dialog",
    widthPx: 320,
    body,
    onConfirm: () => {
      applyTocUpdateByMode(pageEl, existingToc, isEntireTable);
      onCommitted();
      return true;
    }
  });
}

/** 打开「标记索引项」弹窗，在选区后写入 XE 隐藏域标记。 */
export function openMarkIndexEntryDialog(pageEl: HTMLElement, onCommitted: () => void): void {
  const selRange = peekWriterRange(pageEl);
  const initialMain = selRange ? selRange.toString().replace(/\u200B/g, "").trim() : "";
  const mainInput = Object.assign(document.createElement("input"), { type: "text", value: initialMain });
  mainInput.dataset.objectName = "xeMainInput";
  mainInput.style.cssText = "width:180px;height:26px;border:1px solid #cbd5e1;border-radius:4px;padding:0 6px;font-size:12px;";
  const subInput = Object.assign(document.createElement("input"), { type: "text", value: "" });
  subInput.dataset.objectName = "xeSubInput";
  subInput.style.cssText = "width:180px;height:26px;border:1px solid #cbd5e1;border-radius:4px;padding:0 6px;font-size:12px;";
  const body = document.createElement("div");
  body.dataset.objectName = "DlgIndexMarkEntry";
  body.style.cssText = "display:flex;flex-direction:column;gap:8px;";
  body.append(
    makeLabeledField(t("writer.batch2R1.mainEntryLabel"), mainInput),
    makeLabeledField(t("writer.batch2R1.subEntryLabel"), subInput)
  );

  openWriterFormDialog({
    title: t("writer.batch2R1.markIndexTitle"),
    dialogId: "wo-mark-index-dialog",
    widthPx: 340,
    body,
    onConfirm: () => {
      const mainVal = mainInput.value.trim();
      if (!mainVal) return false;
      const subVal = subInput.value.trim();
      const spec = subVal ? `${mainVal}:${subVal}` : mainVal;
      const safeSpec = escapeHtmlSafe(spec);
      insertHtmlAfterSelectionWithoutDeleting(
        pageEl,
        `<span data-wo-xe="${safeSpec}" class="wo-xe-mark" style="font-size:8.5pt;color:#64748b;border:1px dotted #94a3b8;padding:0 3px;margin:0 2px;">{XE "${safeSpec}"}</span>`
      );
      onCommitted();
      showCommandExecutionToast(t("writer.batch2R1.indexMarkedToast", { entry: spec }));
      return true;
    }
  });
}

/** 汇总全篇 [data-wo-xe] 索引标记与真实物理页码，插入或原地更新索引块。 */
export function insertOrUpdateDocumentIndexBlock(pageEl: HTMLElement, isUpdateOnly: boolean, onCommitted: () => void): void {
  const xeNodes = Array.from(pageEl.querySelectorAll<HTMLElement>("[data-wo-xe]"));
  const pageByTerm = new Map<string, Set<number>>();
  for (const xe of xeNodes) {
    const term = (xe.dataset.woXe ?? "").trim();
    if (!term) continue;
    const pageNum = resolveElementPageNumber(pageEl, xe);
    const set = pageByTerm.get(term) ?? new Set<number>();
    set.add(pageNum);
    pageByTerm.set(term, set);
  }
  const sortedTerms = Array.from(pageByTerm.keys()).sort((first, second) => first.localeCompare(second, "zh-CN"));
  const rowsHtml = sortedTerms.length > 0
    ? sortedTerms.map((term) => {
        const pages = Array.from(pageByTerm.get(term) ?? [1]).sort((numA, numB) => numA - numB).join(", ");
        return `<div style="display:flex;justify-content:space-between;font-size:11.5px;line-height:1.7;"><span>${escapeHtmlSafe(term)}</span><span>${pages}</span></div>`;
      }).join("")
    : `<div style="font-size:11.5px;color:#64748b;">A — 1</div>`;
  const indexHtml = `<div data-wo-index="1" contenteditable="false" style="margin:12px 0;padding:12px 16px;border-top:2px solid #334155;border-bottom:1px solid #cbd5e1;background:#f8fafc;"><div style="font-weight:700;font-size:14px;margin-bottom:6px;">${t("writer.batch2R1.indexHeading")}</div>${rowsHtml}</div>`;
  const existing = pageEl.querySelector<HTMLElement>("[data-wo-index='1']");
  if (existing) existing.outerHTML = indexHtml;
  else if (!isUpdateOnly) insertBlockHtmlAtActiveCaret(pageEl, indexHtml);
  onCommitted();
  showCommandExecutionToast(
    sortedTerms.length > 0
      ? t("writer.batch2R1.indexUpdatedToast", { count: sortedTerms.length })
      : t("writer.batch2R1.indexEmptyToast")
  );
}

function buildBookmarkListArea(
  pageEl: HTMLElement,
  nameInput: HTMLInputElement,
  onJumpNode: (target: HTMLElement) => void,
  onCloseDialog: () => void,
  onCommitted: () => void
): HTMLElement {
  const listWrap = document.createElement("div");
  listWrap.style.cssText = "display:flex;flex-direction:column;gap:6px;";
  const selectBox = document.createElement("select");
  selectBox.size = 5;
  selectBox.dataset.objectName = "bookmarkList";
  selectBox.style.cssText = "width:100%;border:1px solid #cbd5e1;border-radius:4px;padding:4px;font-size:12px;";
  const refreshList = (): void => {
    selectBox.replaceChildren();
    const seenNames = new Set<string>();
    pageEl.querySelectorAll<HTMLElement>("[data-wo-bookmark], .wo-bookmark-anchor[id], a[name]").forEach((bm) => {
      const bmName = (bm.dataset.woBookmark || bm.getAttribute("name") || bm.id || "").trim();
      if (!bmName || seenNames.has(bmName)) return;
      seenNames.add(bmName);
      selectBox.appendChild(Object.assign(document.createElement("option"), { value: bmName, textContent: bmName }));
    });
  };
  refreshList();
  selectBox.addEventListener("change", () => { if (selectBox.value) nameInput.value = selectBox.value; });
  const btnBar = document.createElement("div");
  btnBar.style.cssText = "display:flex;gap:8px;justify-content:flex-end;";
  const gotoBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("writer.batch2R1.bookmarkGotoBtn") });
  gotoBtn.addEventListener("click", () => {
    const targetName = selectBox.value || nameInput.value.trim();
    const found = targetName ? findBookmarkOrAnchorTarget(pageEl, targetName) : null;
    if (found) { onJumpNode(found); onCloseDialog(); }
  });
  const delBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("writer.batch2R1.bookmarkDeleteBtn") });
  delBtn.addEventListener("click", () => {
    const targetName = selectBox.value || nameInput.value.trim();
    if (!targetName) return;
    const escaped = escapeSelectorIdentSafe(targetName);
    pageEl.querySelectorAll(`[data-wo-bookmark="${escaped}"], .wo-bookmark-anchor#${escaped}`).forEach((node) => node.remove());
    refreshList();
    onCommitted();
  });
  btnBar.append(gotoBtn, delBtn);
  listWrap.append(selectBox, btnBar);
  return listWrap;
}

/** 打开原版语义「书签（DlgBookmarks）」对话框（独立于超链接，支持校验/添加/定位/删除）。 */
export function openWriterBookmarksDialog(
  pageEl: HTMLElement,
  onJumpNode: (target: HTMLElement) => void,
  onCommitted: () => void
): void {
  const nameInput = Object.assign(document.createElement("input"), { type: "text", value: "" });
  nameInput.dataset.objectName = "bookmarkNameInput";
  nameInput.style.cssText = "width:190px;height:26px;border:1px solid #cbd5e1;border-radius:4px;padding:0 6px;font-size:12px;";
  const closeDialog = (): void => { document.getElementById("wo-bookmark-dialog")?.remove(); };
  const listArea = buildBookmarkListArea(pageEl, nameInput, onJumpNode, closeDialog, onCommitted);
  const body = document.createElement("div");
  body.dataset.objectName = "DlgBookmarks";
  body.style.cssText = "display:flex;flex-direction:column;gap:8px;";
  body.append(makeLabeledField(t("writer.batch2R1.bookmarkNameLabel"), nameInput), listArea);

  openWriterFormDialog({
    title: t("writer.batch2R1.bookmarkTitle"),
    dialogId: "wo-bookmark-dialog",
    widthPx: 350,
    body,
    onConfirm: () => {
      const bmName = nameInput.value.trim();
      if (!VALID_BOOKMARK_RE.test(bmName)) {
        showNativeDialogModal(t("writer.batch2R1.bookmarkTitle"), `<p>${t("writer.batch2R1.bookmarkInvalidError")}</p>`);
        return false;
      }
      pageEl.querySelectorAll(`[data-wo-bookmark="${escapeSelectorIdentSafe(bmName)}"]`).forEach((old) => old.remove());
      const safeName = escapeHtmlSafe(bmName);
      insertHtmlAfterSelectionWithoutDeleting(pageEl, `<span id="${safeName}" data-wo-bookmark="${safeName}" class="wo-bookmark-anchor"></span>`);
      onCommitted();
      showCommandExecutionToast(t("writer.batch2R1.bookmarkAddedToast", { name: bmName }));
      return true;
    }
  });
}

/** 打开「交叉引用（DlgCrossReference）」对话框，插入带页内锚点跳转的 REF 引用。 */
export function openCrossReferenceQuickDialog(pageEl: HTMLElement, onCommitted: () => void): void {
  const candidates: Array<{ id: string; label: string }> = [];
  pageEl.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6, [data-wo-bookmark], [data-wo-caption]").forEach((el, idx) => {
    if (!el.id) el.id = `wo-xref-target-${idx + 1}`;
    const label = (el.dataset.woBookmark || el.textContent || "").trim().slice(0, 48);
    if (label) candidates.push({ id: el.id, label });
  });
  if (candidates.length === 0) {
    showCommandExecutionToast(t("writer.batch2R1.crossRefEmpty"));
    return;
  }
  const targetSel = document.createElement("select");
  targetSel.dataset.objectName = "crossRefTargetSelect";
  targetSel.size = Math.min(6, Math.max(3, candidates.length));
  targetSel.style.cssText = "width:100%;border:1px solid #cbd5e1;border-radius:4px;padding:4px;font-size:12px;";
  candidates.forEach((item, idx) => {
    const opt = Object.assign(document.createElement("option"), { value: item.id, textContent: item.label, selected: idx === 0 });
    targetSel.appendChild(opt);
  });
  const body = document.createElement("div");
  body.dataset.objectName = "DlgCrossReference";
  body.style.cssText = "display:flex;flex-direction:column;gap:8px;font-size:12px;";
  body.append(Object.assign(document.createElement("div"), { textContent: t("writer.batch2R1.crossRefTargetLabel") }), targetSel);

  openWriterFormDialog({
    title: t("writer.batch2R1.crossRefTitle"),
    dialogId: "wo-cross-ref-dialog",
    widthPx: 360,
    body,
    onConfirm: () => {
      const picked = candidates.find((cand) => cand.id === targetSel.value) ?? candidates[0];
      const safeId = escapeHtmlSafe(picked.id);
      const safeText = escapeHtmlSafe(picked.label);
      insertHtmlAtActiveCaret(
        pageEl,
        `<a href="#${safeId}" data-wo-field-code="REF ${safeId} \\h" style="color:#2563eb;text-decoration:underline;">${safeText}</a>`
      );
      onCommitted();
      showCommandExecutionToast(t("writer.batch2R1.crossRefInsertedToast"));
      return true;
    }
  });
}

function collectParagraphFormatSignatures(paras: readonly HTMLElement[]): {
  signatures: Array<{ para: HTMLElement; key: string }>;
  baseline: [string, { count: number; font: string; size: string; line: string }];
} {
  const freqMap = new Map<string, { count: number; font: string; size: string; line: string }>();
  const signatures = paras.map((para) => {
    const cs = window.getComputedStyle(para);
    const font = cs.fontFamily.split(",")[0].replace(/['"]/g, "").trim();
    const size = `${Math.round(Number.parseFloat(cs.fontSize) * 0.75 * 2) / 2}pt`;
    const line = cs.lineHeight;
    const key = `${font}|${size}|${line}`;
    const prev = freqMap.get(key);
    freqMap.set(key, { count: (prev?.count ?? 0) + 1, font, size, line });
    return { para, key };
  });
  const baseline = Array.from(freqMap.entries()).sort((entryA, entryB) => entryB[1].count - entryA[1].count)[0];
  return { signatures, baseline };
}

/** 执行「格式纠错（ExtFormatProofCmd）」：对比全篇正文段落的字体、字号与行距一致性。 */
export function runParagraphFormatConsistencyProof(pageEl: HTMLElement, onCommitted: () => void): void {
  pageEl.querySelectorAll<HTMLElement>("[data-wo-format-suspect]").forEach((el) => {
    delete el.dataset.woFormatSuspect;
    el.style.removeProperty("outline");
  });
  const paras = Array.from(pageEl.querySelectorAll<HTMLElement>("p")).filter(
    (para) => (para.textContent ?? "").trim().length > 0 && !para.hasAttribute("data-wo-caption")
  );
  if (paras.length <= 1) {
    showCommandExecutionToast(t("writer.batch2R1.formatProofConsistentToast"));
    return;
  }
  const { signatures, baseline } = collectParagraphFormatSignatures(paras);
  let mismatchCount = 0;
  for (const item of signatures) {
    if (item.key !== baseline[0]) {
      item.para.dataset.woFormatSuspect = "1";
      item.para.style.outline = "1px dashed #2563eb";
      mismatchCount += 1;
    }
  }
  onCommitted();
  const msg = mismatchCount === 0
    ? t("writer.batch2R1.formatProofConsistentToast")
    : t("writer.batch2R1.formatProofFoundToast", { count: mismatchCount, baseFont: baseline[1].font, baseSize: baseline[1].size });
  showCommandExecutionToast(msg);
}
