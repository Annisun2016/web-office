/**
 * AI 全选 (B 类功能，docs/08 第 8.4 节)：用户描述要选中的内容，模型从编号段落中返回符合的段落编号，
 * 然后选中从第一段到最后一段的范围。只改变选区，不改变文档内容。
 * 浏览器的一个选区是连续的：符合的段落之间若有不符合的段落，它们也会被选中，提示中会说明数量。
 */
import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { confirmAsyncModal, promptAsyncModal } from "../engines/AsyncModalDialog";
import { t } from "../i18n";
import { isEmbeddedAiAllowedInCurrentSession } from "./ModelBackedControls";
import { ModelGatewayError, chatCompletion, getModelStatus, type ChatMessage } from "./ModelGateway";

const MAX_PARAGRAPHS = 200;

/** 全文中含文字的段落 (按文档顺序)。 */
export function allParagraphs(article: HTMLElement): HTMLElement[] {
  return Array.from(
    article.querySelectorAll<HTMLElement>(":scope > p, :scope > h1, :scope > h2, :scope > h3, :scope > h4, :scope > h5, :scope > h6")
  ).filter((paragraphEl) => (paragraphEl.textContent ?? "").trim().length > 0);
}

/** 解析模型返回的编号：必须是 JSON 对象且 indexes 为范围内的整数数组。 */
export function parseIndexes(rawText: string, paragraphCount: number): number[] {
  const cleaned = rawText.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  let parsedData: unknown;
  try {
    parsedData = JSON.parse(cleaned);
  } catch {
    throw new ModelGatewayError("format", t("ai.select.errNotJson"));
  }
  const rawArr = parsedData && typeof parsedData === "object" ? (parsedData as { indexes?: unknown }).indexes : undefined;
  if (!Array.isArray(rawArr) || rawArr.some((indexVal) => !Number.isInteger(indexVal) || indexVal < 0 || indexVal >= paragraphCount)) {
    throw new ModelGatewayError("format", t("ai.select.errInvalidIndexes"));
  }
  return [...new Set(rawArr as number[])].sort((leftIdx, rightIdx) => leftIdx - rightIdx);
}

function describeSelectError(err: unknown): string {
  if (err instanceof ModelGatewayError) return err.message;
  return err instanceof Error ? err.message : String(err);
}

/** 选中从 firstPara 段开头到 lastPara 段末尾的范围。 */
function selectParagraphSpan(article: HTMLElement, firstPara: HTMLElement, lastPara: HTMLElement): void {
  const range = document.createRange();
  range.setStart(firstPara, 0);
  range.setEnd(lastPara, lastPara.childNodes.length);
  article.focus({ preventScroll: true });
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  firstPara.scrollIntoView({ block: "nearest" });
}

async function promptSelectQueryAndConfirm(paragraphCount: number): Promise<string | null> {
  let statusInfo;
  try {
    statusInfo = await getModelStatus();
  } catch (err) {
    showCommandExecutionToast(t("ai.select.failedToast", { error: describeSelectError(err) }));
    return null;
  }
  if (!statusInfo.configured) {
    showCommandExecutionToast(t("ai.common.notConfiguredToast"));
    return null;
  }
  const queryText = await promptAsyncModal(t("ai.select.promptDescription"));
  if (queryText === null || queryText.trim() === "") {
    showCommandExecutionToast(t("ai.select.cancelledToast"));
    return null;
  }
  const hasConsent = await confirmAsyncModal(
    t("ai.select.confirmSend", {
      count: paragraphCount,
      baseUrl: statusInfo.baseUrl,
      model: statusInfo.model
    })
  );
  if (!hasConsent) {
    showCommandExecutionToast(t("ai.select.cancelledToast"));
    return null;
  }
  return queryText.trim();
}

function applyMatchedSelection(article: HTMLElement, paragraphs: HTMLElement[], indexes: number[]): void {
  const firstIdx = indexes[0];
  const lastIdx = indexes[indexes.length - 1];
  selectParagraphSpan(article, paragraphs[firstIdx], paragraphs[lastIdx]);
  const gapCount = lastIdx - firstIdx + 1 - indexes.length;
  showCommandExecutionToast(
    gapCount === 0
      ? t("ai.select.selectedExactToast", { count: indexes.length })
      : t("ai.select.selectedWithGapToast", {
          start: firstIdx + 1,
          end: lastIdx + 1,
          matched: indexes.length,
          gap: gapCount
        })
  );
}

/** 入口：询问描述、确认、请求模型、选中范围。 */
export async function runAiAllSelect(article: HTMLElement): Promise<void> {
  if (!isEmbeddedAiAllowedInCurrentSession()) {
    showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
    return;
  }
  const paragraphs = allParagraphs(article);
  if (paragraphs.length === 0) {
    showCommandExecutionToast(t("ai.select.noParagraphsToast"));
    return;
  }
  if (paragraphs.length > MAX_PARAGRAPHS) {
    showCommandExecutionToast(t("ai.select.tooManyParagraphsToast", { max: MAX_PARAGRAPHS }));
    return;
  }
  const queryText = await promptSelectQueryAndConfirm(paragraphs.length);
  if (!queryText) return;
  const numberedText = paragraphs.map((paragraphEl, i) => `[${i}] ${(paragraphEl.textContent ?? "").trim()}`).join("\n");
  const messages: ChatMessage[] = [
    { role: "system", content: t("ai.select.systemPrompt") },
    { role: "user", content: t("ai.select.userPromptTemplate", { query: queryText, paragraphs: numberedText }) }
  ];
  showCommandExecutionToast(t("ai.select.filteringToast"));
  let indexes: number[];
  try {
    indexes = parseIndexes(await chatCompletion(messages), paragraphs.length);
  } catch (err) {
    showCommandExecutionToast(t("ai.select.failedToast", { error: describeSelectError(err) }));
    return;
  }
  if (indexes.length === 0) {
    showCommandExecutionToast(t("ai.select.noMatchesToast"));
    return;
  }
  applyMatchedSelection(article, paragraphs, indexes);
}
