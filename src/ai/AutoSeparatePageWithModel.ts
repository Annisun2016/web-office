/**
 * AI 自动分页 (B 类功能，插入 / 页面布局 > 分页与空白页下拉)：
 * 将全文编号段落发给用户配置的模型识别合理的章节或主题分页位置，
 * 在预览面板展示建议分页点，用户确认后插入标准分页符并保留撤销栈。
 */
import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { confirmAsyncModal } from "../engines/AsyncModalDialog";
import { t } from "../i18n";
import {
  canMutateDocumentWithEmbeddedAi,
  guardAndPrepareAiDomWrite,
  isEmbeddedAiAllowedInCurrentSession
} from "./ModelBackedControls";
import { ModelGatewayError, chatCompletion, getModelStatus, type ChatMessage } from "./ModelGateway";
import { allParagraphs } from "./SelectWithModel";

const MAX_PARAGRAPHS = 200;
const PANEL_ID = "wo-ai-proofread-panel";

export interface PageBreakSuggestion {
  beforeIndex: number;
  reason: string;
}

function buildPageBreakHtml(): string {
  return `<div contenteditable="false" data-wo-page-break="1" style="margin:18px 0;padding:6px 0;border-top:2px dashed #94a3b8;text-align:center;font-size:9pt;color:#646a73;">${t("ai.autoPage.pageBreakMarker")}</div>`;
}

/** 解析并校验模型返回的分页位置建议 JSON。 */
export function parsePageBreakSuggestions(rawText: string, paragraphCount: number): PageBreakSuggestion[] {
  const cleaned = rawText.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  let parsedData: unknown;
  try {
    parsedData = JSON.parse(cleaned);
  } catch {
    throw new ModelGatewayError("format", t("ai.autoPage.errNotJson"));
  }
  const rawList =
    parsedData && typeof parsedData === "object" ? (parsedData as { breaks?: unknown }).breaks : undefined;
  if (!Array.isArray(rawList)) {
    throw new ModelGatewayError("format", t("ai.autoPage.errInvalidStructure"));
  }
  const byIndex = new Map<number, string>();
  for (const item of rawList) {
    if (!item || typeof item !== "object") {
      throw new ModelGatewayError("format", t("ai.autoPage.errInvalidItem"));
    }
    const rec = item as { beforeIndex?: unknown; reason?: unknown };
    const idx = rec.beforeIndex;
    if (typeof idx !== "number" || !Number.isInteger(idx) || idx < 1 || idx >= paragraphCount) {
      throw new ModelGatewayError("format", t("ai.autoPage.errInvalidIndex"));
    }
    const reasonText =
      typeof rec.reason === "string" && rec.reason.trim() ? rec.reason.trim() : t("ai.autoPage.defaultReason");
    if (!byIndex.has(idx)) {
      byIndex.set(idx, reasonText);
    }
  }
  return [...byIndex.entries()]
    .sort((left, right) => left[0] - right[0])
    .map(([beforeIndex, reason]) => ({ beforeIndex, reason }));
}

function describeBreakError(err: unknown): string {
  if (err instanceof ModelGatewayError) return err.message;
  return err instanceof Error ? err.message : String(err);
}

function insertBreakBeforeParagraph(article: HTMLElement, targetPara: HTMLElement): boolean {
  if (!article.contains(targetPara)) return false;
  const prevEl = targetPara.previousElementSibling as HTMLElement | null;
  if (prevEl && prevEl.hasAttribute("data-wo-page-break")) return false;
  const pageBreakHtml = buildPageBreakHtml();
  article.focus({ preventScroll: true });
  const range = document.createRange();
  range.setStartBefore(targetPara);
  range.collapse(true);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  const beforeHtml = article.innerHTML;
  const isInserted = document.execCommand("insertHTML", false, pageBreakHtml);
  if (!isInserted && article.innerHTML === beforeHtml) {
    targetPara.insertAdjacentHTML("beforebegin", pageBreakHtml);
  }
  return true;
}

function applySuggestedPageBreaks(
  article: HTMLElement,
  paragraphs: HTMLElement[],
  suggestions: PageBreakSuggestion[],
  onApplied: () => void
): void {
  if (!guardAndPrepareAiDomWrite()) return;
  let insertedCount = 0;
  for (let i = suggestions.length - 1; i >= 0; i -= 1) {
    const targetPara = paragraphs[suggestions[i].beforeIndex];
    if (targetPara && insertBreakBeforeParagraph(article, targetPara)) insertedCount += 1;
  }
  onApplied();
  showCommandExecutionToast(t("ai.autoPage.insertedToast", { count: insertedCount }));
}

function createBreakPreviewShell(titleText: string): HTMLElement {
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

function showPageBreakPreviewPanel(
  article: HTMLElement,
  paragraphs: HTMLElement[],
  suggestions: PageBreakSuggestion[],
  onApplied: () => void
): void {
  const panel = createBreakPreviewShell(t("ai.autoPage.panelTitle", { count: suggestions.length }));
  for (const sug of suggestions) {
    const row = document.createElement("div");
    row.style.cssText = "border-top:1px solid #e5e7eb;padding:8px 0;font-size:12.5px;";
    const previewTxt = (paragraphs[sug.beforeIndex]?.textContent ?? "").trim().slice(0, 36);
    row.textContent = t("ai.autoPage.suggestionRow", { index: sug.beforeIndex + 1, preview: previewTxt, reason: sug.reason });
    panel.appendChild(row);
  }
  const footerBar = document.createElement("div");
  footerBar.style.cssText = "margin-top:8px;display:flex;justify-content:flex-end;gap:8px;";
  const applyBtn = Object.assign(document.createElement("button"), { type: "button", textContent: t("ai.autoPage.applyBtn") });
  applyBtn.addEventListener("click", () => {
    applySuggestedPageBreaks(article, paragraphs, suggestions, onApplied);
    panel.remove();
  });
  footerBar.appendChild(applyBtn);
  panel.appendChild(footerBar);
  document.body.appendChild(panel);
}

async function confirmPageBreakSubmission(paragraphCount: number): Promise<boolean> {
  let statusInfo;
  try {
    statusInfo = await getModelStatus();
  } catch (err) {
    showCommandExecutionToast(t("ai.autoPage.failedToast", { error: describeBreakError(err) }));
    return false;
  }
  if (!statusInfo.configured) {
    showCommandExecutionToast(t("ai.common.notConfiguredToast"));
    return false;
  }
  const hasConsent = await confirmAsyncModal(
    t("ai.autoPage.confirmSend", {
      count: paragraphCount,
      baseUrl: statusInfo.baseUrl,
      model: statusInfo.model
    })
  );
  if (!hasConsent) {
    showCommandExecutionToast(t("ai.autoPage.cancelledToast"));
    return false;
  }
  return true;
}

/** 入口：检查段落数量与模型配置、请求分页位置并打开预览面板。 */
export async function runAiAutoSeparatePage(article: HTMLElement, onApplied: () => void = () => {}): Promise<void> {
  if (!isEmbeddedAiAllowedInCurrentSession() || !canMutateDocumentWithEmbeddedAi()) {
    showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
    return;
  }
  const paragraphs = allParagraphs(article);
  if (paragraphs.length < 2) {
    showCommandExecutionToast(t("ai.autoPage.tooFewParagraphsToast"));
    return;
  }
  if (paragraphs.length > MAX_PARAGRAPHS) {
    showCommandExecutionToast(t("ai.autoPage.tooManyParagraphsToast", { max: MAX_PARAGRAPHS }));
    return;
  }
  if (!(await confirmPageBreakSubmission(paragraphs.length))) return;
  const numberedLines = paragraphs
    .map((paraEl, i) => `[${i}](${paraEl.tagName}) ${(paraEl.textContent ?? "").trim()}`)
    .join("\n");
  const messages: ChatMessage[] = [
    { role: "system", content: t("ai.autoPage.systemPrompt") },
    { role: "user", content: numberedLines }
  ];
  showCommandExecutionToast(t("ai.autoPage.analyzingToast"));
  let suggestions: PageBreakSuggestion[];
  try {
    suggestions = parsePageBreakSuggestions(await chatCompletion(messages), paragraphs.length);
  } catch (err) {
    showCommandExecutionToast(t("ai.autoPage.failedToast", { error: describeBreakError(err) }));
    return;
  }
  if (suggestions.length === 0) {
    showCommandExecutionToast(t("ai.autoPage.noBreaksToast"));
    return;
  }
  showPageBreakPreviewPanel(article, paragraphs, suggestions, onApplied);
}
