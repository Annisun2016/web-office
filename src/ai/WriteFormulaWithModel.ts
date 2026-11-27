/**
 * AI 写公式 (B 类功能，docs/08 第 8.4 节)：
 * 用户输入自然语言描述，模型生成 LaTeX 数学表达式，经本地 OMML 引擎渲染预览，
 * 用户确认后作为可交互公式对象插入文档并保留浏览器撤销栈。
 */
import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { confirmAsyncModal, promptAsyncModal } from "../engines/AsyncModalDialog";
import {
  buildInteractiveOmathNodeHtml,
  renderProfessionalOmathInnerHtml
} from "../engines/WoOmathEquationEngine";
import { insertHtmlAtActiveCaret } from "../engines/WriterSelectionEngine";
import { t } from "../i18n";
import {
  canMutateDocumentWithEmbeddedAi,
  guardAndPrepareAiDomWrite,
  isEmbeddedAiAllowedInCurrentSession
} from "./ModelBackedControls";
import { ModelGatewayError, chatCompletion, getModelStatus, type ChatMessage } from "./ModelGateway";

const PANEL_ID = "wo-ai-proofread-panel";
const MAX_FORMULA_LATEX_LEN = 1200;

/** 剥离模型可能附带的包装符号并校验 LaTeX 合法性。 */
export function parseFormulaLatex(rawText: string): string {
  let cleaned = rawText.trim();
  cleaned = cleaned.replace(/^```(?:latex|tex|math)?\s*/i, "").replace(/\s*```$/, "").trim();
  if (cleaned.startsWith("$$") && cleaned.endsWith("$$") && cleaned.length >= 4) {
    cleaned = cleaned.slice(2, -2).trim();
  } else if (cleaned.startsWith("$") && cleaned.endsWith("$") && cleaned.length >= 2) {
    cleaned = cleaned.slice(1, -1).trim();
  } else if (cleaned.startsWith("\\[") && cleaned.endsWith("\\]") && cleaned.length >= 4) {
    cleaned = cleaned.slice(2, -2).trim();
  } else if (cleaned.startsWith("\\(") && cleaned.endsWith("\\)") && cleaned.length >= 4) {
    cleaned = cleaned.slice(2, -2).trim();
  }
  if (!cleaned) {
    throw new ModelGatewayError("format", t("ai.formula.write.errEmptyFormula"));
  }
  if (cleaned.length > MAX_FORMULA_LATEX_LEN) {
    throw new ModelGatewayError("format", t("ai.formula.write.errFormulaTooLong"));
  }
  return cleaned;
}

function describeFormulaError(err: unknown): string {
  if (err instanceof ModelGatewayError) return err.message;
  return err instanceof Error ? err.message : String(err);
}

function captureActiveCaretRange(article: HTMLElement): Range | null {
  const selection = window.getSelection();
  if (selection && selection.rangeCount > 0 && article.contains(selection.anchorNode)) {
    return selection.getRangeAt(0).cloneRange();
  }
  return null;
}

function commitFormulaIntoArticle(
  article: HTMLElement,
  latexSource: string,
  savedRange: Range | null,
  onInserted: (latex: string) => void
): void {
  if (!guardAndPrepareAiDomWrite()) return;
  const formulaHtml = buildInteractiveOmathNodeHtml(latexSource, "professional");
  article.focus({ preventScroll: true });
  if (savedRange && article.contains(savedRange.commonAncestorContainer)) {
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(savedRange);
  }
  const beforeHtml = article.innerHTML;
  const isInsertedByExec = document.execCommand("insertHTML", false, formulaHtml);
  if (!isInsertedByExec && article.innerHTML === beforeHtml) {
    insertHtmlAtActiveCaret(article, formulaHtml);
  }
  onInserted(latexSource);
  showCommandExecutionToast(t("ai.formula.write.insertedToast"));
}

function createFormulaPreviewShell(): HTMLElement {
  document.getElementById(PANEL_ID)?.remove();
  const panel = document.createElement("div");
  panel.id = PANEL_ID;
  panel.style.cssText =
    "position:fixed;right:16px;top:96px;width:400px;max-height:70vh;overflow:auto;z-index:10000;" +
    "background:var(--surface-bg, #ffffff);border:1px solid var(--border-color, #cbd5e1);border-radius:6px;box-shadow:0 8px 24px rgba(15,23,42,.18);" +
    "font:13px/1.5 system-ui,sans-serif;color:var(--text-primary, #1f2329);padding:12px;";
  const headerBar = document.createElement("div");
  headerBar.style.cssText = "display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;font-weight:600;";
  const titleSpan = Object.assign(document.createElement("span"), { textContent: t("ai.formula.write.previewTitle") });
  const closeBtn = Object.assign(document.createElement("button"), { type: "button", textContent: t("ai.common.close") });
  closeBtn.addEventListener("click", () => panel.remove());
  headerBar.append(titleSpan, closeBtn);
  panel.appendChild(headerBar);
  return panel;
}

function showFormulaPreviewPanel(
  article: HTMLElement,
  latexSource: string,
  savedRange: Range | null,
  onInserted: (latex: string) => void
): void {
  const panel = createFormulaPreviewShell();
  const mathPreview = document.createElement("div");
  mathPreview.style.cssText =
    "border-top:1px solid #e5e7eb;padding:14px 10px;text-align:center;font-size:16pt;" +
    'font-family:"DejaVu Math TeX Gyre","Cambria Math",serif;background:#f8fafc;border-radius:4px;';
  mathPreview.innerHTML = renderProfessionalOmathInnerHtml(latexSource);

  const codeLine = Object.assign(document.createElement("pre"), { textContent: latexSource });
  codeLine.style.cssText = "margin:8px 0 0;padding:6px 8px;background:#f1f5f9;border-radius:4px;font-size:12px;overflow-x:auto;";

  const footerBar = document.createElement("div");
  footerBar.style.cssText = "margin-top:10px;display:flex;justify-content:flex-end;gap:8px;";
  const insertBtn = Object.assign(document.createElement("button"), { type: "button", textContent: t("ai.formula.write.insertBtn") });
  insertBtn.addEventListener("click", () => {
    commitFormulaIntoArticle(article, latexSource, savedRange, onInserted);
    panel.remove();
  });
  footerBar.appendChild(insertBtn);
  panel.append(mathPreview, codeLine, footerBar);
  document.body.appendChild(panel);
}

async function promptAndConfirmFormulaRequest(): Promise<string | null> {
  let statusInfo;
  try {
    statusInfo = await getModelStatus();
  } catch (err) {
    showCommandExecutionToast(t("ai.formula.write.failedToast", { error: describeFormulaError(err) }));
    return null;
  }
  if (!statusInfo.configured) {
    showCommandExecutionToast(t("ai.common.notConfiguredToast"));
    return null;
  }
  const promptDesc = await promptAsyncModal(t("ai.formula.write.promptDescription"));
  if (promptDesc === null || promptDesc.trim() === "") {
    showCommandExecutionToast(t("ai.formula.write.cancelledToast"));
    return null;
  }
  const hasConsent = await confirmAsyncModal(
    t("ai.formula.write.confirmSend", {
      baseUrl: statusInfo.baseUrl,
      model: statusInfo.model
    })
  );
  if (!hasConsent) {
    showCommandExecutionToast(t("ai.formula.write.cancelledToast"));
    return null;
  }
  return promptDesc.trim();
}

/** 入口：输入公式描述、确认发送、生成 LaTeX 并打开公式预览面板。 */
export async function runAiWriteFormula(
  article: HTMLElement,
  onInserted: (latex: string) => void = () => {}
): Promise<void> {
  if (!isEmbeddedAiAllowedInCurrentSession() || !canMutateDocumentWithEmbeddedAi()) {
    showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
    return;
  }
  const savedRange = captureActiveCaretRange(article);
  const promptDesc = await promptAndConfirmFormulaRequest();
  if (!promptDesc) return;
  const messages: ChatMessage[] = [
    { role: "system", content: t("ai.formula.write.systemPrompt") },
    { role: "user", content: promptDesc }
  ];
  showCommandExecutionToast(t("ai.formula.write.generatingToast"));
  let latexSource: string;
  try {
    latexSource = parseFormulaLatex(await chatCompletion(messages));
  } catch (err) {
    showCommandExecutionToast(t("ai.formula.write.failedToast", { error: describeFormulaError(err) }));
    return;
  }
  showFormulaPreviewPanel(article, latexSource, savedRange, onInserted);
}
