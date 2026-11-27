/**
 * Writer 同义词库、分节管理、图表目录与并排比较能力：
 * - DeleteSection（删除本节：按 [data-wo-section-break] 边界删除光标所在分节）
 * - ShowOrHideNoteSeparatorInReferenceTab（显示/隐藏脚注与尾注分隔线）
 * - InsertTableofFiguresToolBar（对照原版 DlgTableOfFigures 插入图表目录）
 * - Thesaurus（内置中英双语同义词库查询与替换）
 * - TaskPaneInViewTab（右侧综合任务窗格）
 * - CmpSideBySideRibbon / LockSideBySide / VerbSideBySide（并排比较、同步滚动、重设位置）
 */

import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { openWriterFormDialog } from "../components/WriterFormDialog";
import { isEnglishLocale, t } from "../i18n";
import { sanitizeImportedHtml } from "./HtmlSanitizer";
import { toggleNoteSeparatorInPage } from "./WriterFootnotesEngine";
import { peekWriterRange, restoreWriterSelection } from "./WriterSelectionEngine";
import { resolveElementPageNumber } from "./WriterTocDialog";

const TASK_PANE_ID = "wo-writer-task-pane";
const SIDE_BY_SIDE_ID = "wo-writer-side-by-side";
const NOTE_SEP_ATTR = "data-wo-note-sep";

let isSyncScrollLocked = true;

const BUILTIN_THESAURUS_LEXICON: Readonly<Record<string, readonly string[]>> = {
  重要: ["关键", "核心", "紧要", "至关重要"],
  推进: ["推动", "落实", "开展", "促进"],
  方案: ["计划", "规划", "提案", "策略"],
  分析: ["剖析", "研判", "解析", "探讨"],
  完成: ["达成", "实现", "竣工", "办结"],
  提升: ["提高", "增强", "改善", "优化"],
  明显: ["显著", "突出", "鲜明", "清晰"],
  快速: ["迅速", "高效", "敏捷", "即刻"],
  合同: ["协议", "契约", "约定", "文书"],
  修订: ["修改", "订正", "审改", "勘误"],
  严谨: ["严密", "周密", "慎重", "审慎"],
  规范: ["准则", "标准", "规程", "范式"],
  important: ["crucial", "vital", "significant", "essential"],
  improve: ["enhance", "refine", "upgrade", "boost"],
  plan: ["strategy", "proposal", "roadmap", "scheme"],
  analyze: ["examine", "evaluate", "investigate", "assess"],
  complete: ["accomplish", "fulfill", "achieve", "conclude"],
  fast: ["rapid", "swift", "prompt", "expeditious"],
  review: ["inspect", "audit", "evaluate", "scrutinize"],
  document: ["manuscript", "record", "report", "specification"]
};

/** 在内置中英同义词词表中查找近义词列表（纯函数，支持精确与子串模糊匹配）。 */
export function lookupSynonymsInLexicon(query: string): string[] {
  const clean = query.trim().toLowerCase();
  if (!clean) return [];
  if (BUILTIN_THESAURUS_LEXICON[clean]) return [...BUILTIN_THESAURUS_LEXICON[clean]];
  for (const [key, list] of Object.entries(BUILTIN_THESAURUS_LEXICON)) {
    if (key.includes(clean) || clean.includes(key) || list.some((wordItem) => wordItem.toLowerCase() === clean)) {
      return [key, ...list].filter((wordItem) => wordItem.toLowerCase() !== clean);
    }
  }
  return [];
}

function findActiveTopChild(pageEl: HTMLElement): HTMLElement | null {
  const activeRange = peekWriterRange(pageEl) ?? restoreWriterSelection(pageEl);
  let node: Node | null = activeRange && pageEl.contains(activeRange.startContainer) ? activeRange.startContainer : null;
  if (!node) {
    const sel = window.getSelection();
    node = sel && pageEl.contains(sel.anchorNode) ? sel.anchorNode : null;
  }
  while (node && node.parentNode !== pageEl) node = node.parentNode;
  return node instanceof HTMLElement ? node : (pageEl.firstElementChild as HTMLElement | null);
}

/** 删除当前光标所在分节（DeleteSection）。 */
export function deleteActiveSectionInPage(pageEl: HTMLElement): void {
  const breaks = Array.from(pageEl.querySelectorAll<HTMLElement>("[data-wo-section-break]"));
  if (breaks.length === 0) {
    showCommandExecutionToast(t("writer.stage3And4.sectionSingleOnlyToast"));
    return;
  }
  const activeTop = findActiveTopChild(pageEl);
  const children = Array.from(pageEl.children) as HTMLElement[];
  const curIdx = activeTop ? Math.max(0, children.indexOf(activeTop)) : 0;
  let prevBreakIdx = -1;
  let nextBreakIdx = children.length;
  for (let i = 0; i < children.length; i += 1) {
    if (children[i].hasAttribute("data-wo-section-break")) {
      if (i < curIdx) prevBreakIdx = i;
      else if (i >= curIdx && nextBreakIdx === children.length) nextBreakIdx = i;
    }
  }
  const startRemove = nextBreakIdx < children.length ? Math.max(0, prevBreakIdx + 1) : prevBreakIdx;
  const endRemove = nextBreakIdx < children.length ? nextBreakIdx : children.length - 1;
  for (let i = startRemove; i <= endRemove; i += 1) children[i]?.remove();
  if (pageEl.children.length === 0) pageEl.innerHTML = "<p><br/></p>";
  showCommandExecutionToast(t("writer.stage3And4.sectionDeletedToast"));
}

/** 显示或隐藏脚注/尾注分隔线（ShowOrHideNoteSeparatorInReferenceTab）。 */
export function toggleFootnoteSeparatorInPage(pageEl: HTMLElement): void {
  const endnoteDivider = pageEl.querySelector<HTMLElement>(".wo-endnote-divider");
  if (endnoteDivider) {
    const isNowHidden = endnoteDivider.style.display !== "none";
    endnoteDivider.style.display = isNowHidden ? "none" : "";
    showCommandExecutionToast(t(isNowHidden ? "writer.stage3And4.noteSepHiddenToast" : "writer.stage3And4.noteSepShownToast"));
    return;
  }
  const standalone = pageEl.querySelector<HTMLElement>(`[${NOTE_SEP_ATTR}]`);
  if (standalone) {
    standalone.remove();
    showCommandExecutionToast(t("writer.stage3And4.noteSepHiddenToast"));
    return;
  }
  const sep = document.createElement("hr");
  sep.setAttribute(NOTE_SEP_ATTR, "1");
  sep.style.cssText = "width:34%;margin:24px auto 8px 0;border:none;border-top:1.5px solid #475569;";
  pageEl.appendChild(sep);
  showCommandExecutionToast(t("writer.stage3And4.noteSepShownToast"));
}

function buildTofEntriesHtml(pageEl: HTMLElement, showNum: boolean, rightAlign: boolean, useLink: boolean, leader: string): { html: string; count: number } {
  const nodes = Array.from(pageEl.querySelectorAll<HTMLElement>("[data-wo-caption], figure figcaption"));
  if (nodes.length === 0) {
    return { html: `<div style="color:#64748b;">${t("writer.stage3And4.tofEmptyItem")}</div>`, count: 0 };
  }
  const rows = nodes.map((node, idx) => {
    const capId = node.id || `wo-cap-${idx + 1}`;
    node.id = capId;
    const text = (node.textContent ?? "").trim() || `Figure ${idx + 1}`;
    const labelHtml = useLink ? `<a href="#${capId}" style="color:#1d4ed8;text-decoration:none;">${text}</a>` : `<span>${text}</span>`;
    if (!showNum) return `<div style="line-height:1.7;">${labelHtml}</div>`;
    const fillLeader = rightAlign && leader ? `<span style="flex:1;overflow:hidden;white-space:nowrap;color:#94a3b8;margin:0 6px;">${leader.repeat(40)}</span>` : `<span style="margin:0 8px;">${leader}</span>`;
    const realPageNum = resolveElementPageNumber(pageEl, node);
    return `<div style="display:flex;align-items:baseline;line-height:1.7;">${labelHtml}${fillLeader}<span>${realPageNum}</span></div>`;
  });
  return { html: rows.join(""), count: nodes.length };
}

/** 对照原版 DlgTableOfFigures 打开「图表目录」对话框（InsertTableofFiguresToolBar）。 */
export function openTableOfFiguresDialog(pageEl: HTMLElement, onInsertHtml: (html: string) => void): void {
  const chkShow = Object.assign(document.createElement("input"), { type: "checkbox", name: "cbbtnShowPageNum", checked: true });
  const chkRight = Object.assign(document.createElement("input"), { type: "checkbox", name: "cbbtnRightAlignNum", checked: true });
  const chkLink = Object.assign(document.createElement("input"), { type: "checkbox", name: "cbbtnHypeLink", checked: true });
  const cmbLeader = document.createElement("select");
  cmbLeader.name = "cmbLeader";
  cmbLeader.style.cssText = "width:120px;height:24px;border:1px solid var(--border-color, #cbd5e1);border-radius:3px;background:var(--shell-bg, #ffffff);color:var(--text-primary, #1e293b);";
  for (const [val, txt] of [[".", "……"], ["-", "----"], ["_", "____"], ["", "None"]] as const) {
    cmbLeader.appendChild(Object.assign(document.createElement("option"), { value: val, textContent: txt }));
  }
  const body = Object.assign(document.createElement("div"), { style: "display:flex;flex-direction:column;gap:8px;font-size:12px;color:var(--text-primary, #1e293b);" });
  body.dataset.objectName = "DlgTableOfFigures";
  for (const [chk, key] of [[chkShow, "tofShowPageNum"], [chkRight, "tofRightAlignNum"], [chkLink, "tofUseHyperlink"]] as const) {
    const row = Object.assign(document.createElement("label"), { style: "display:flex;align-items:center;gap:6px;cursor:pointer;" });
    row.append(chk, document.createTextNode(t(`writer.stage3And4.${key}`)));
    body.appendChild(row);
  }
  const leaderRow = Object.assign(document.createElement("label"), { style: "display:flex;justify-content:space-between;align-items:center;" });
  leaderRow.append(document.createTextNode(t("writer.stage3And4.tofTabLeader")), cmbLeader);
  body.appendChild(leaderRow);
  openWriterFormDialog({
    title: t("writer.stage3And4.tofTitle"),
    dialogId: "wo-table-of-figures-dialog",
    body,
    widthPx: 360,
    onConfirm: () => {
      const built = buildTofEntriesHtml(pageEl, chkShow.checked, chkRight.checked, chkLink.checked, cmbLeader.value);
      const existing = pageEl.querySelector<HTMLElement>("[data-wo-tof='1']");
      const inner = `<div style="font-weight:700;margin-bottom:4px;">${t("writer.stage3And4.tofHeading")}</div>${built.html}`;
      if (existing) existing.innerHTML = inner;
      else onInsertHtml(`<div contenteditable="false" data-wo-tof="1" style="margin:10px 0;padding:10px 14px;border:1px solid #cbd5e1;border-radius:4px;background:#f8fafc;font-size:12px;">${inner}</div>`);
      showCommandExecutionToast(t("writer.stage3And4.tofInsertedToast", { count: built.count }));
      return true;
    }
  });
}

/** 打开内置双语「同义词库」查询与替换对话框（Thesaurus），优先从页面视图 peekWriterRange 取选词。 */
export function openThesaurusDialog(onReplaceWord: (word: string) => void, pageEl?: HTMLElement): void {
  const pickedFromPage = pageEl ? peekWriterRange(pageEl)?.toString().trim() : "";
  const initialSel = pickedFromPage || window.getSelection()?.toString().trim() || (isEnglishLocale() ? "important" : "重要");
  let selectedWord = "";
  const searchInp = Object.assign(document.createElement("input"), { type: "text", name: "thesaurusQuery", value: initialSel, style: "width:100%;box-sizing:border-box;height:26px;padding:0 8px;border:1px solid var(--border-color, #cbd5e1);border-radius:4px;background:var(--shell-bg, #ffffff);color:var(--text-primary, #1e293b);" });
  const listWrap = Object.assign(document.createElement("div"), { style: "display:flex;flex-wrap:wrap;gap:6px;min-height:48px;padding:6px;border:1px solid var(--border-color, #cbd5e1);border-radius:4px;background:var(--shell-bg, #f8fafc);color:var(--text-primary, #1e293b);" });
  const renderList = (): void => {
    listWrap.replaceChildren();
    const hits = lookupSynonymsInLexicon(searchInp.value);
    if (hits.length === 0) {
      listWrap.appendChild(Object.assign(document.createElement("span"), { textContent: t("writer.stage3And4.thesaurusNoMatch"), style: "color:var(--text-secondary, #64748b);font-size:11px;" }));
      return;
    }
    selectedWord = hits[0];
    hits.forEach((word) => {
      const btn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: word });
      btn.addEventListener("click", () => { selectedWord = word; searchInp.value = word; });
      listWrap.appendChild(btn);
    });
  };
  searchInp.addEventListener("input", renderList);
  renderList();
  const body = Object.assign(document.createElement("div"), { style: "display:flex;flex-direction:column;gap:8px;font-size:12px;color:var(--text-primary, #1e293b);" });
  body.dataset.objectName = "TpThesaurus";
  body.append(Object.assign(document.createElement("div"), { textContent: t("writer.stage3And4.thesaurusSearchLabel") }), searchInp, Object.assign(document.createElement("div"), { textContent: t("writer.stage3And4.thesaurusResultLabel") }), listWrap);
  openWriterFormDialog({
    title: t("writer.stage3And4.thesaurusTitle"),
    dialogId: "wo-thesaurus-dialog",
    body,
    widthPx: 360,
    onConfirm: () => {
      const word = selectedWord || searchInp.value.trim();
      if (word) {
        onReplaceWord(word);
        showCommandExecutionToast(t("writer.stage3And4.thesaurusReplacedToast", { word }));
      }
      return true;
    }
  });
}

/** 切换右侧综合「任务窗格」（TaskPaneInViewTab），支持实时字数与快捷打开各侧栏。 */
export function toggleWriterTaskPane(pageEl: HTMLElement): void {
  const existing = document.getElementById(TASK_PANE_ID);
  if (existing) {
    existing.remove();
    showCommandExecutionToast(t("writer.viewModes.taskPaneClosedToast"));
    return;
  }
  const outerHost = pageEl.parentElement?.parentElement;
  if (!outerHost) return;
  const pane = document.createElement("aside");
  pane.id = TASK_PANE_ID;
  pane.dataset.woFindIgnore = "1";
  pane.style.cssText = "width:230px;flex-shrink:0;border-left:1px solid var(--border-color, #cbd5e1);background:var(--surface-bg, #ffffff);color:var(--text-primary, #1e293b);padding:10px 12px;font-size:12px;display:flex;flex-direction:column;gap:8px;";
  const head = Object.assign(document.createElement("div"), { style: "display:flex;justify-content:space-between;align-items:center;font-weight:700;color:var(--text-primary, #1e293b);", textContent: t("writer.viewModes.taskPaneTitle") });
  const closeBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: "✕" });
  closeBtn.addEventListener("click", () => {
    pane.remove();
    showCommandExecutionToast(t("writer.viewModes.taskPaneClosedToast"));
  });
  head.appendChild(closeBtn);
  const paraCount = pageEl.querySelectorAll("p, h1, h2, h3, h4, h5, h6").length;
  const charCount = (pageEl.innerText || "").replace(/\s+/g, "").length;
  const infoCard = Object.assign(document.createElement("div"), { style: "padding:8px;background:var(--shell-bg, #f8fafc);border:1px solid var(--border-color, #cbd5e1);color:var(--text-primary, #1e293b);border-radius:4px;line-height:1.8;" });
  infoCard.innerHTML = `<div><strong>${t("writer.stage3And4.taskTabDocInfo")}</strong></div><div>${t("writer.stage3And4.taskDocParas", { count: paraCount })}</div><div>${t("writer.stage3And4.taskDocChars", { count: charCount })}</div>`;
  pane.append(head, infoCard);
  outerHost.appendChild(pane);
  showCommandExecutionToast(t("writer.viewModes.taskPaneOpenedToast"));
}

function bindSideBySideSyncScroll(viewportEl: HTMLElement, rightBody: HTMLElement): void {
  let isSyncing = false;
  const syncProportional = (fromEl: HTMLElement, toEl: HTMLElement): void => {
    const maxFrom = Math.max(1, fromEl.scrollHeight - fromEl.clientHeight);
    const maxTo = Math.max(0, toEl.scrollHeight - toEl.clientHeight);
    toEl.scrollTop = Math.round((fromEl.scrollTop / maxFrom) * maxTo);
  };
  viewportEl.addEventListener("scroll", () => {
    if (!isSyncScrollLocked || isSyncing) return;
    isSyncing = true;
    syncProportional(viewportEl, rightBody);
    isSyncing = false;
  });
  rightBody.addEventListener("scroll", () => {
    if (!isSyncScrollLocked || isSyncing) return;
    isSyncing = true;
    syncProportional(rightBody, viewportEl);
    isSyncing = false;
  });
}

/** 切换「并排比较」双文档视图（CmpSideBySideRibbon）。 */
export function toggleSideBySideView(pageEl: HTMLElement): void {
  const existing = document.getElementById(SIDE_BY_SIDE_ID);
  if (existing) {
    existing.remove();
    showCommandExecutionToast(t("writer.stage3And4.sideBySideExitedToast"));
    return;
  }
  const viewportEl = pageEl.parentElement;
  const outerHost = viewportEl?.parentElement;
  if (!viewportEl || !outerHost) return;
  const pane = document.createElement("aside");
  pane.id = SIDE_BY_SIDE_ID;
  pane.dataset.woFindIgnore = "1";
  pane.style.cssText = "width:48%;min-width:300px;flex-shrink:0;border-left:3px solid #3b82f6;background:var(--shell-bg, #f8fafc);color:var(--text-primary, #1e293b);display:flex;flex-direction:column;overflow:hidden;";
  const header = Object.assign(document.createElement("div"), { style: "display:flex;justify-content:space-between;align-items:center;padding:6px 12px;background:var(--shell-bg, #f8fafc);border-bottom:1px solid var(--border-color, #cbd5e1);color:var(--text-primary, #1e293b);font-size:12px;font-weight:600;", textContent: t("writer.stage3And4.sideBySideTitle") });
  const closeBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: "✕" });
  closeBtn.addEventListener("click", () => pane.remove());
  header.appendChild(closeBtn);
  const rightBody = Object.assign(document.createElement("div"), { className: "wo-side-by-side-body", style: "flex:1;overflow:auto;padding:24px 32px;background:var(--surface-bg, #ffffff);color:var(--text-primary, #1e293b);line-height:1.6;" });
  rightBody.innerHTML = sanitizeImportedHtml(pageEl.innerHTML);
  pane.append(header, rightBody);
  bindSideBySideSyncScroll(viewportEl, rightBody);
  outerHost.insertBefore(pane, viewportEl.nextSibling);
  showCommandExecutionToast(t("writer.stage3And4.sideBySideEnteredToast"));
}

/** 分发阶段 3 / 阶段 4 解锁的全部 8 项命令。 */
export function applyThesaurusAndSectionCommand(pageEl: HTMLElement, norm: string, onInsertHtml: (html: string) => void): boolean {
  if (norm === "deletesection") { deleteActiveSectionInPage(pageEl); return true; }
  if (norm === "showorhidenoteseparatorinreferencetab") { toggleNoteSeparatorInPage(pageEl); return true; }
  if (norm === "inserttableoffigurestoolbar") { openTableOfFiguresDialog(pageEl, onInsertHtml); return true; }
  if (norm === "thesaurus") { openThesaurusDialog((word) => onInsertHtml(word), pageEl); return true; }
  if (norm === "taskpaneinviewtab") { toggleWriterTaskPane(pageEl); return true; }
  if (norm === "cmpsidebysideribbon") { toggleSideBySideView(pageEl); return true; }
  if (norm === "locksidebyside") {
    if (!document.getElementById(SIDE_BY_SIDE_ID)) {
      showCommandExecutionToast(t("writer.viewModes.sideBySideRequiredToast"));
      return true;
    }
    isSyncScrollLocked = !isSyncScrollLocked;
    pageEl.dataset.woSyncScroll = isSyncScrollLocked ? "1" : "0";
    showCommandExecutionToast(t(isSyncScrollLocked ? "writer.stage3And4.syncScrollOnToast" : "writer.stage3And4.syncScrollOffToast"));
    return true;
  }
  if (norm === "verbsidebyside") {
    const pane = document.getElementById(SIDE_BY_SIDE_ID);
    if (!pane) {
      showCommandExecutionToast(t("writer.viewModes.sideBySideRequiredToast"));
      return true;
    }
    pane.style.width = "50%";
    if (pageEl.parentElement) pageEl.parentElement.scrollTop = 0;
    const rightBody = pane.querySelector<HTMLElement>(".wo-side-by-side-body");
    if (rightBody) rightBody.scrollTop = 0;
    showCommandExecutionToast(t("writer.stage3And4.resetSidePositionToast"));
    return true;
  }
  return false;
}
