/**
 * 插入 AI 目录 (B 类功能，docs/08 第 8.4 节)：
 * 将全文编号段落发给用户配置的模型提炼多级目录结构，
 * 在预览面板展示目录层级，用户确认后在插入点写入目录块并保留撤销栈。
 */
import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { confirmAsyncModal } from "../engines/AsyncModalDialog";
import { insertHtmlAtActiveCaret } from "../engines/WriterSelectionEngine";
import { t } from "../i18n";
import { canMutateDocumentWithEmbeddedAi, guardAndPrepareAiDomWrite } from "./ModelBackedControls";
import { ModelGatewayError, chatCompletion, getModelStatus, type ChatMessage } from "./ModelGateway";
import { allParagraphs } from "./SelectWithModel";

const MAX_PARAGRAPHS = 200;
const PANEL_ID = "wo-ai-proofread-panel";

export interface TocEntry {
  level: 1 | 2 | 3;
  title: string;
  paragraphIndex: number;
}

function escapeTocHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** 解析并校验模型返回的目录条目 JSON。 */
export function parseTocEntries(rawText: string, paragraphCount: number): TocEntry[] {
  const cleaned = rawText.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  let parsedData: unknown;
  try {
    parsedData = JSON.parse(cleaned);
  } catch {
    throw new ModelGatewayError("format", t("ai.toc.errNotJson"));
  }
  const rawEntries =
    parsedData && typeof parsedData === "object" ? (parsedData as { entries?: unknown }).entries : undefined;
  if (!Array.isArray(rawEntries) || rawEntries.length === 0) {
    throw new ModelGatewayError("format", t("ai.toc.errEmptyEntries"));
  }
  const result: TocEntry[] = [];
  for (const item of rawEntries) {
    if (!item || typeof item !== "object") {
      throw new ModelGatewayError("format", t("ai.toc.errInvalidEntryStructure"));
    }
    const rec = item as { level?: unknown; title?: unknown; paragraphIndex?: unknown };
    const levelNum = rec.level;
    const paraIdx = rec.paragraphIndex;
    const titleStr = typeof rec.title === "string" ? rec.title.trim() : "";
    const isValidLevel = levelNum === 1 || levelNum === 2 || levelNum === 3;
    const isValidIndex =
      typeof paraIdx === "number" && Number.isInteger(paraIdx) && paraIdx >= 0 && paraIdx < paragraphCount;
    if (!isValidLevel || !isValidIndex || !titleStr) {
      throw new ModelGatewayError("format", t("ai.toc.errInvalidEntryFields"));
    }
    result.push({ level: levelNum, title: titleStr, paragraphIndex: paraIdx });
  }
  return result;
}

/** 生成写入文档的结构化目录块 HTML。 */
export function buildTocBlockHtml(entries: TocEntry[]): string {
  const itemsHtml = entries
    .map((entry) => {
      const indentPx = (entry.level - 1) * 18;
      const weightVal = entry.level === 1 ? "600" : "400";
      return `<li style="margin:3px 0;padding-left:${indentPx}px;font-weight:${weightVal};list-style:none;">${escapeTocHtml(entry.title)}</li>`;
    })
    .join("");
  const headingText = escapeTocHtml(t("ai.toc.heading"));
  return `<div data-wo-toc="1" style="padding:12px 16px;margin:12px 0;background:#f8fafc;border:1px solid #cbd5e1;border-radius:6px;"><strong>${headingText}</strong><ul style="margin:6px 0 0;padding:0;font-size:10.5pt;">${itemsHtml}</ul></div><p><br/></p>`;
}

function describeTocError(err: unknown): string {
  if (err instanceof ModelGatewayError) return err.message;
  return err instanceof Error ? err.message : String(err);
}

function captureCaretOrStartRange(article: HTMLElement): Range {
  const selection = window.getSelection();
  if (selection && selection.rangeCount > 0 && article.contains(selection.anchorNode)) {
    return selection.getRangeAt(0).cloneRange();
  }
  const startRange = document.createRange();
  if (article.firstChild) {
    startRange.setStartBefore(article.firstChild);
  } else {
    startRange.setStart(article, 0);
  }
  startRange.collapse(true);
  return startRange;
}

function commitTocIntoArticle(
  article: HTMLElement,
  entries: TocEntry[],
  savedRange: Range,
  onApplied: () => void
): void {
  if (!guardAndPrepareAiDomWrite()) return;
  const tocHtml = buildTocBlockHtml(entries);
  article.focus({ preventScroll: true });
  if (article.contains(savedRange.commonAncestorContainer)) {
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(savedRange);
  }
  const beforeHtml = article.innerHTML;
  const isInsertedByExec = document.execCommand("insertHTML", false, tocHtml);
  if (!isInsertedByExec && article.innerHTML === beforeHtml) {
    insertHtmlAtActiveCaret(article, tocHtml);
  }
  onApplied();
  showCommandExecutionToast(t("ai.toc.insertedToast", { count: entries.length }));
}

function createTocPreviewShell(titleText: string): HTMLElement {
  document.getElementById(PANEL_ID)?.remove();
  const panel = document.createElement("div");
  panel.id = PANEL_ID;
  panel.style.cssText =
    "position:fixed;right:16px;top:96px;width:400px;max-height:70vh;overflow:auto;z-index:10000;" +
    "background:var(--surface-bg, #ffffff);border:1px solid var(--border-color, #cbd5e1);border-radius:6px;box-shadow:0 8px 24px rgba(15,23,42,.18);" +
    "font:13px/1.5 system-ui,sans-serif;color:var(--text-primary, #1f2329);padding:12px;";
  const headerBar = document.createElement("div");
  headerBar.style.cssText = "display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;font-weight:600;";
  const titleSpan = Object.assign(document.createElement("span"), { textContent: titleText });
  const closeBtn = Object.assign(document.createElement("button"), { type: "button", textContent: t("ai.common.close") });
  closeBtn.addEventListener("click", () => panel.remove());
  headerBar.append(titleSpan, closeBtn);
  panel.appendChild(headerBar);
  return panel;
}

function showTocPreviewPanel(
  article: HTMLElement,
  entries: TocEntry[],
  savedRange: Range,
  onApplied: () => void
): void {
  const panel = createTocPreviewShell(t("ai.toc.previewTitle", { count: entries.length }));
  const previewList = document.createElement("div");
  previewList.style.cssText = "border-top:1px solid #e5e7eb;padding:8px 0;font-size:13px;";
  previewList.innerHTML = buildTocBlockHtml(entries);

  const footerBar = document.createElement("div");
  footerBar.style.cssText = "margin-top:8px;display:flex;justify-content:flex-end;gap:8px;";
  const insertBtn = Object.assign(document.createElement("button"), { type: "button", textContent: t("ai.toc.insertBtn") });
  insertBtn.addEventListener("click", () => {
    commitTocIntoArticle(article, entries, savedRange, onApplied);
    panel.remove();
  });
  footerBar.appendChild(insertBtn);
  panel.append(previewList, footerBar);
  document.body.appendChild(panel);
}

async function confirmTocModelSubmission(paragraphCount: number): Promise<boolean> {
  let statusInfo;
  try {
    statusInfo = await getModelStatus();
  } catch (err) {
    showCommandExecutionToast(t("ai.toc.failedToast", { error: describeTocError(err) }));
    return false;
  }
  if (!statusInfo.configured) {
    showCommandExecutionToast(t("ai.common.notConfiguredToast"));
    return false;
  }
  const hasConsent = await confirmAsyncModal(
    t("ai.toc.confirmSend", {
      count: paragraphCount,
      baseUrl: statusInfo.baseUrl,
      model: statusInfo.model
    })
  );
  if (!hasConsent) {
    showCommandExecutionToast(t("ai.toc.cancelledToast"));
    return false;
  }
  return true;
}

/** 入口：检查模型配置、确认发送全文段落、生成并预览多级目录。 */
export async function runAiTableOfContents(article: HTMLElement, onApplied: () => void = () => {}): Promise<void> {
  if (!canMutateDocumentWithEmbeddedAi()) {
    showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
    return;
  }
  const paragraphs = allParagraphs(article);
  if (paragraphs.length === 0) {
    showCommandExecutionToast(t("ai.toc.noParagraphsToast"));
    return;
  }
  if (paragraphs.length > MAX_PARAGRAPHS) {
    showCommandExecutionToast(t("ai.toc.tooManyParagraphsToast", { max: MAX_PARAGRAPHS }));
    return;
  }
  const savedRange = captureCaretOrStartRange(article);
  if (!(await confirmTocModelSubmission(paragraphs.length))) return;
  const numberedLines = paragraphs
    .map((paraEl, i) => `[${i}](${paraEl.tagName}) ${(paraEl.textContent ?? "").trim()}`)
    .join("\n");
  const messages: ChatMessage[] = [
    { role: "system", content: t("ai.toc.systemPrompt") },
    { role: "user", content: numberedLines }
  ];
  showCommandExecutionToast(t("ai.toc.generatingToast"));
  let entries: TocEntry[];
  try {
    entries = parseTocEntries(await chatCompletion(messages), paragraphs.length);
  } catch (err) {
    showCommandExecutionToast(t("ai.toc.failedToast", { error: describeTocError(err) }));
    return;
  }
  showTocPreviewPanel(article, entries, savedRange, onApplied);
}
