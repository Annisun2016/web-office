/**
 * 模型修订类功能 (B 类，docs/08 第 8.4 节)：AI 校对、AI 整理符号共用这一流程。
 * 逐段把文字交给用户配置的模型，结果只进入预览面板，用户逐段接受或拒绝后才写回文档。
 * 写回使用 execCommand，保留浏览器的撤销栈。含行内格式 (加粗、链接等) 的段落不自动替换，
 * 避免丢失格式，只提示用户手动修改。
 */
import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { confirmAsyncModal } from "../engines/AsyncModalDialog";
import { t } from "../i18n";
import { canMutateDocumentWithEmbeddedAi, guardAndPrepareAiDomWrite, isEmbeddedAiAllowedInCurrentSession } from "./ModelBackedControls";
import { ModelGatewayError, chatCompletion, getModelStatus, type ChatMessage } from "./ModelGateway";

const MAX_PARAGRAPHS = 200;
const PANEL_ID = "wo-ai-proofread-panel";

export interface RevisionTask {
  /** 预览面板标题前缀。 */
  readonly title: string;
  /** 进行中的提示文字，后面接段落数。 */
  readonly busyText: string;
  /** 模型没有提出修改时的提示。 */
  readonly emptyText: string;
  /** 确认对话框中描述用途的词。 */
  readonly purpose: string;
  readonly systemPrompt: string;
}

interface RevisionTaskKeys {
  titleKey: string;
  busyKey: string;
  purposeKey: string;
  systemPromptKey: string;
}

function createDynamicRevisionTask(keys: RevisionTaskKeys): RevisionTask {
  return {
    get title(): string {
      return t(keys.titleKey);
    },
    get busyText(): string {
      return t(keys.busyKey);
    },
    get emptyText(): string {
      return t("ai.proofread.emptyText");
    },
    get purpose(): string {
      return t(keys.purposeKey);
    },
    get systemPrompt(): string {
      return t(keys.systemPromptKey);
    }
  };
}

export const PROOFREAD_TASK: RevisionTask = createDynamicRevisionTask({
  titleKey: "ai.proofread.proofreadTitle",
  busyKey: "ai.proofread.proofreadBusy",
  purposeKey: "ai.proofread.proofreadPurpose",
  systemPromptKey: "ai.proofread.proofreadSystemPrompt"
});

export const TIDY_SYMBOL_TASK: RevisionTask = createDynamicRevisionTask({
  titleKey: "ai.proofread.tidySymbolTitle",
  busyKey: "ai.proofread.tidySymbolBusy",
  purposeKey: "ai.proofread.tidySymbolPurpose",
  systemPromptKey: "ai.proofread.tidySymbolSystemPrompt"
});

export const PARA_TIDY_TASK: RevisionTask = createDynamicRevisionTask({
  titleKey: "ai.proofread.paraTidyTitle",
  busyKey: "ai.proofread.paraTidyBusy",
  purposeKey: "ai.proofread.paraTidyPurpose",
  systemPromptKey: "ai.proofread.paraTidySystemPrompt"
});

export const REFINE_TASK: RevisionTask = createDynamicRevisionTask({
  titleKey: "ai.proofread.refineTitle",
  busyKey: "ai.proofread.refineBusy",
  purposeKey: "ai.proofread.refinePurpose",
  systemPromptKey: "ai.proofread.refineSystemPrompt"
});

export interface ProofreadItem {
  paragraph: HTMLElement;
  original: string;
  proposed: string;
}

/** 本次处理的对象：有非折叠选区时为选区内的段落，否则为全文段落。只取含文字的段落。 */
export function targetParagraphs(article: HTMLElement): HTMLElement[] {
  const blocks = Array.from(
    article.querySelectorAll<HTMLElement>(":scope > p, :scope > h1, :scope > h2, :scope > h3, :scope > h4, :scope > h5, :scope > h6")
  );
  const selection = window.getSelection();
  const scopedBlocks =
    selection && !selection.isCollapsed && selection.rangeCount > 0 && article.contains(selection.anchorNode)
      ? blocks.filter((blockEl) => selection.containsNode(blockEl, true))
      : blocks;
  return scopedBlocks.filter((blockEl) => (blockEl.textContent ?? "").trim().length > 0);
}

function gatewayErrorHint(kind: ModelGatewayError["kind"]): string {
  const hintKeyByKind: Record<ModelGatewayError["kind"], string> = {
    "not-configured": "ai.proofread.hintNotConfigured",
    network: "ai.proofread.hintNetwork",
    endpoint: "ai.proofread.hintEndpoint",
    format: "ai.proofread.hintFormat",
    timeout: "ai.proofread.hintTimeout",
    "bad-request": "ai.proofread.hintBadRequest"
  };
  return t(hintKeyByKind[kind]);
}

function describeRevisionError(err: unknown): string {
  if (err instanceof ModelGatewayError) {
    return t("ai.proofread.errorWithHint", {
      hint: gatewayErrorHint(err.kind),
      message: err.message
    });
  }
  return err instanceof Error ? err.message : String(err);
}

/** 只有纯文本子节点的段落可以安全替换。 */
function isPlainParagraph(paragraphEl: HTMLElement): boolean {
  return Array.from(paragraphEl.childNodes).every((childNode) => childNode.nodeType === Node.TEXT_NODE);
}

/** 用新文本替换段落内容；execCommand 会进入浏览器的撤销栈。 */
export function replaceParagraphText(article: HTMLElement, paragraphEl: HTMLElement, nextText: string): boolean {
  if (!isPlainParagraph(paragraphEl)) return false;
  article.focus({ preventScroll: true });
  const range = document.createRange();
  range.selectNodeContents(paragraphEl);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  return document.execCommand("insertText", false, nextText);
}

async function confirmRevisionSubmission(paragraphCount: number, task: RevisionTask): Promise<boolean> {
  let statusInfo;
  try {
    statusInfo = await getModelStatus();
  } catch (err) {
    showCommandExecutionToast(t("ai.proofread.taskFailedToast", { purpose: task.purpose, error: describeRevisionError(err) }));
    return false;
  }
  if (!statusInfo.configured) {
    showCommandExecutionToast(t("ai.common.notConfiguredToast"));
    return false;
  }
  const hasConsent = await confirmAsyncModal(
    t("ai.proofread.confirmSend", {
      count: paragraphCount,
      baseUrl: statusInfo.baseUrl,
      model: statusInfo.model,
      purpose: task.purpose
    })
  );
  if (!hasConsent) {
    showCommandExecutionToast(t("ai.proofread.cancelledToast", { purpose: task.purpose }));
    return false;
  }
  return true;
}

async function collectRevisionItems(
  paragraphs: HTMLElement[],
  systemPrompt: string
): Promise<{ items: ProofreadItem[]; failureMessage: string | null }> {
  const items: ProofreadItem[] = [];
  for (const paragraphEl of paragraphs) {
    const original = paragraphEl.textContent ?? "";
    const messages: ChatMessage[] = [
      { role: "system", content: systemPrompt },
      { role: "user", content: original }
    ];
    try {
      const proposed = (await chatCompletion(messages)).trim();
      if (proposed && proposed !== original.trim()) {
        items.push({ paragraph: paragraphEl, original, proposed });
      }
    } catch (err) {
      return { items, failureMessage: describeRevisionError(err) };
    }
  }
  return { items, failureMessage: null };
}

/** 通用流程：确认、逐段请求、打开预览面板。 */
export async function runRevisionTask(
  article: HTMLElement,
  task: RevisionTask,
  onApplied: () => void = () => {}
): Promise<void> {
  if (!isEmbeddedAiAllowedInCurrentSession() || !canMutateDocumentWithEmbeddedAi()) {
    showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
    return;
  }
  const paragraphs = targetParagraphs(article);
  if (paragraphs.length === 0) {
    showCommandExecutionToast(t("ai.proofread.noTextToast"));
    return;
  }
  if (paragraphs.length > MAX_PARAGRAPHS) {
    showCommandExecutionToast(t("ai.proofread.tooManyParagraphsToast", { max: MAX_PARAGRAPHS }));
    return;
  }
  if (!(await confirmRevisionSubmission(paragraphs.length, task))) return;
  showCommandExecutionToast(t("ai.proofread.progressToast", { busyText: task.busyText, count: paragraphs.length }));
  const { items, failureMessage } = await collectRevisionItems(paragraphs, task.systemPrompt);
  if (failureMessage) {
    showCommandExecutionToast(t("ai.proofread.interruptedToast", { purpose: task.purpose, error: failureMessage }));
  }
  if (items.length === 0) {
    if (!failureMessage) showCommandExecutionToast(task.emptyText);
    return;
  }
  showProofreadPanel(article, items, task.title, onApplied);
}

/** AI 校对 (B 类)。 */
export function runAiProofread(article: HTMLElement, onApplied: () => void = () => {}): Promise<void> {
  return runRevisionTask(article, PROOFREAD_TASK, onApplied);
}

/** AI 段落整理 (B 类)。 */
export function runAiParaTidy(article: HTMLElement, onApplied: () => void = () => {}): Promise<void> {
  return runRevisionTask(article, PARA_TIDY_TASK, onApplied);
}

/** AI 整理符号 (B 类)。 */
export function runAiTidySymbol(article: HTMLElement, onApplied: () => void = () => {}): Promise<void> {
  return runRevisionTask(article, TIDY_SYMBOL_TASK, onApplied);
}

/** 全文润色 (B 类)。 */
export function runAiRefine(article: HTMLElement, onApplied: () => void = () => {}): Promise<void> {
  return runRevisionTask(article, REFINE_TASK, onApplied);
}

function applyRevisionDecision(
  article: HTMLElement,
  item: ProofreadItem,
  rowEl: HTMLElement,
  shouldAccept: boolean,
  onApplied: () => void
): void {
  if (shouldAccept) {
    if (!guardAndPrepareAiDomWrite()) return;
    if (!replaceParagraphText(article, item.paragraph, item.proposed)) {
      showCommandExecutionToast(t("ai.proofread.formattedParagraphToast"));
      return;
    }
    onApplied();
  }
  rowEl.dataset.state = shouldAccept ? "accepted" : "rejected";
  rowEl.querySelectorAll("button").forEach((buttonEl) => {
    (buttonEl as HTMLButtonElement).disabled = true;
  });
  const markSpan = document.createElement("span");
  markSpan.textContent = shouldAccept ? t("ai.proofread.markAccepted") : t("ai.proofread.markRejected");
  markSpan.style.color = shouldAccept ? "#189e59" : "#646a73";
  rowEl.querySelector("[data-role=title]")?.appendChild(markSpan);
}

function createProofreadRowElement(
  item: ProofreadItem,
  indexNum: number,
  onDecide: (rowEl: HTMLElement, shouldAccept: boolean) => void
): HTMLElement {
  const rowEl = document.createElement("div");
  rowEl.style.cssText = "border-top:1px solid #e5e7eb;padding:8px 0;";
  const labelEl = document.createElement("div");
  labelEl.dataset.role = "title";
  labelEl.style.cssText = "font-size:12px;color:#646a73;margin-bottom:4px;";
  labelEl.textContent = t("ai.proofread.itemNumber", { index: indexNum + 1 });
  const beforeEl = document.createElement("div");
  beforeEl.style.cssText = "color:#646a73;text-decoration:line-through;white-space:pre-wrap;";
  beforeEl.textContent = item.original;
  const afterEl = document.createElement("div");
  afterEl.style.cssText = "color:var(--text-primary, #1f2329);white-space:pre-wrap;margin-top:2px;";
  afterEl.textContent = item.proposed;
  const buttonGroup = document.createElement("div");
  buttonGroup.style.cssText = "margin-top:6px;display:flex;gap:8px;";
  const acceptBtn = Object.assign(document.createElement("button"), {
    type: "button",
    textContent: t("ai.proofread.acceptBtn")
  });
  acceptBtn.addEventListener("click", () => onDecide(rowEl, true));
  const rejectBtn = Object.assign(document.createElement("button"), {
    type: "button",
    textContent: t("ai.proofread.rejectBtn")
  });
  rejectBtn.addEventListener("click", () => onDecide(rowEl, false));
  buttonGroup.append(acceptBtn, rejectBtn);
  rowEl.append(labelEl, beforeEl, afterEl, buttonGroup);
  return rowEl;
}

function createProofreadShell(headerTitle: string): HTMLElement {
  document.getElementById(PANEL_ID)?.remove();
  const panel = document.createElement("div");
  panel.id = PANEL_ID;
  panel.style.cssText =
    "position:fixed;right:16px;top:96px;width:400px;max-height:70vh;overflow:auto;z-index:10000;" +
    "background:var(--surface-bg, #ffffff);border:1px solid var(--border-color, #cbd5e1);border-radius:6px;box-shadow:0 8px 24px rgba(15,23,42,.18);" +
    "font:13px/1.5 system-ui,sans-serif;color:var(--text-primary, #1f2329);padding:12px;";
  const headerBar = document.createElement("div");
  headerBar.style.cssText = "display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;font-weight:600;";
  const titleEl = Object.assign(document.createElement("span"), { textContent: headerTitle });
  const closeBtn = Object.assign(document.createElement("button"), { type: "button", textContent: t("ai.common.close") });
  closeBtn.addEventListener("click", () => panel.remove());
  headerBar.append(titleEl, closeBtn);
  panel.appendChild(headerBar);
  return panel;
}

/** 预览面板：每条建议显示原文与建议文本，可逐条接受或拒绝。 */
function showProofreadPanel(
  article: HTMLElement,
  items: ProofreadItem[],
  panelTitle: string,
  onApplied: () => void
): void {
  const panel = createProofreadShell(t("ai.proofread.panelHeaderTitle", { title: panelTitle, count: items.length }));
  const rowRecords: Array<{ item: ProofreadItem; rowEl: HTMLElement }> = [];
  items.forEach((item, idx) => {
    const rowEl = createProofreadRowElement(item, idx, (targetRow, shouldAccept) =>
      applyRevisionDecision(article, item, targetRow, shouldAccept, onApplied)
    );
    panel.appendChild(rowEl);
    rowRecords.push({ item, rowEl });
  });
  const footerBar = document.createElement("div");
  footerBar.style.cssText = "margin-top:8px;text-align:right;";
  const acceptAllBtn = Object.assign(document.createElement("button"), { type: "button", textContent: t("ai.proofread.acceptAllBtn") });
  acceptAllBtn.addEventListener("click", () => {
    for (const { item, rowEl } of rowRecords) {
      if (rowEl.dataset.state === undefined) applyRevisionDecision(article, item, rowEl, true, onApplied);
    }
  });
  footerBar.appendChild(acceptAllBtn);
  panel.appendChild(footerBar);
  document.body.appendChild(panel);
}
