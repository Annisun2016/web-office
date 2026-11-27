/**
 * AI 图片识别公式 (B 类功能，插入 > 公式 下拉 与 公式助手选项卡)：
 * 用户选择包含数学/物理/化学公式的图片，经视觉模型识别为标准 LaTeX，
 * 在预览面板渲染专业排版公式，用户确认后插入文档并保留撤销栈。
 */
import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { confirmAsyncModal } from "../engines/AsyncModalDialog";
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
import { ModelGatewayError, getModelStatus, visionCompletion } from "./ModelGateway";
import { parseFormulaLatex } from "./WriteFormulaWithModel";

const PANEL_ID = "wo-ai-proofread-panel";
const MAX_IMAGE_FILE_BYTES = 10 * 1024 * 1024;

function describeOcrError(err: unknown): string {
  if (err instanceof ModelGatewayError) return err.message;
  return err instanceof Error ? err.message : String(err);
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(new Error(t("ai.formula.ocr.readImageFailed")));
    reader.readAsDataURL(file);
  });
}

function commitRecognizedEquation(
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
  const isInserted = document.execCommand("insertHTML", false, formulaHtml);
  if (!isInserted && article.innerHTML === beforeHtml) {
    insertHtmlAtActiveCaret(article, formulaHtml);
  }
  onInserted(latexSource);
  showCommandExecutionToast(t("ai.formula.ocr.insertedToast"));
}

function createOcrPreviewShell(): HTMLElement {
  document.getElementById(PANEL_ID)?.remove();
  const panel = document.createElement("div");
  panel.id = PANEL_ID;
  panel.style.cssText =
    "position:fixed;right:16px;top:96px;width:410px;max-height:74vh;overflow:auto;z-index:10000;" +
    "background:var(--surface-bg, #ffffff);border:1px solid var(--border-color, #cbd5e1);border-radius:6px;box-shadow:0 8px 24px rgba(15,23,42,.18);" +
    "font:13px/1.5 system-ui,sans-serif;color:var(--text-primary, #1f2329);padding:12px;";
  const headerBar = document.createElement("div");
  headerBar.style.cssText = "display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;font-weight:600;";
  const titleSpan = Object.assign(document.createElement("span"), { textContent: t("ai.formula.ocr.previewTitle") });
  const closeBtn = Object.assign(document.createElement("button"), { type: "button", textContent: t("ai.common.close") });
  closeBtn.addEventListener("click", () => panel.remove());
  headerBar.append(titleSpan, closeBtn);
  panel.appendChild(headerBar);
  return panel;
}

function showEquationOcrPreview(
  article: HTMLElement,
  imageDataUrl: string,
  latexSource: string,
  savedRange: Range | null,
  onInserted: (latex: string) => void
): void {
  const panel = createOcrPreviewShell();
  const srcImg = Object.assign(document.createElement("img"), {
    src: imageDataUrl,
    alt: t("ai.formula.ocr.sourceImageAlt")
  });
  srcImg.style.cssText = "max-width:100%;max-height:110px;display:block;margin:0 auto 8px;border:1px solid #e2e8f0;border-radius:4px;";

  const mathBox = document.createElement("div");
  mathBox.style.cssText =
    "border-top:1px solid #e5e7eb;padding:12px 10px;text-align:center;font-size:16pt;" +
    'font-family:"DejaVu Math TeX Gyre","Cambria Math",serif;background:#f8fafc;border-radius:4px;';
  mathBox.innerHTML = renderProfessionalOmathInnerHtml(latexSource);

  const codeBox = Object.assign(document.createElement("pre"), { textContent: latexSource });
  codeBox.style.cssText = "margin:8px 0 0;padding:6px 8px;background:#f1f5f9;border-radius:4px;font-size:12px;overflow-x:auto;";

  const footerBar = document.createElement("div");
  footerBar.style.cssText = "margin-top:10px;display:flex;justify-content:flex-end;gap:8px;";
  const insertBtn = Object.assign(document.createElement("button"), { type: "button", textContent: t("ai.formula.ocr.insertBtn") });
  insertBtn.addEventListener("click", () => {
    commitRecognizedEquation(article, latexSource, savedRange, onInserted);
    panel.remove();
  });
  footerBar.appendChild(insertBtn);
  panel.append(srcImg, mathBox, codeBox, footerBar);
  document.body.appendChild(panel);
}

async function confirmEquationOcrSubmission(fileName: string): Promise<boolean> {
  let statusInfo;
  try {
    statusInfo = await getModelStatus();
  } catch (err) {
    showCommandExecutionToast(t("ai.formula.ocr.failedToast", { error: describeOcrError(err) }));
    return false;
  }
  if (!statusInfo.configured) {
    showCommandExecutionToast(t("ai.common.notConfiguredToast"));
    return false;
  }
  const modelLabel = statusInfo.visionModel || statusInfo.model;
  const hasConsent = await confirmAsyncModal(
    t("ai.formula.ocr.confirmSend", {
      fileName,
      baseUrl: statusInfo.baseUrl,
      model: modelLabel
    })
  );
  if (!hasConsent) {
    showCommandExecutionToast(t("ai.formula.ocr.cancelledToast"));
    return false;
  }
  return true;
}

async function recognizeSelectedFormulaFile(
  article: HTMLElement,
  file: File,
  savedRange: Range | null,
  onInserted: (latex: string) => void
): Promise<void> {
  if (file.size > MAX_IMAGE_FILE_BYTES) {
    showCommandExecutionToast(t("ai.formula.ocr.fileTooLargeToast"));
    return;
  }
  if (!(await confirmEquationOcrSubmission(file.name))) return;
  showCommandExecutionToast(t("ai.formula.ocr.recognizingToast"));
  try {
    const dataUrl = await readFileAsDataUrl(file);
    const rawReply = await visionCompletion({ imageDataUrl: dataUrl, prompt: t("ai.formula.ocr.prompt") });
    const latexSource = parseFormulaLatex(rawReply);
    showEquationOcrPreview(article, dataUrl, latexSource, savedRange, onInserted);
  } catch (err) {
    showCommandExecutionToast(t("ai.formula.ocr.failedToast", { error: describeOcrError(err) }));
  }
}

/** 入口：打开图片文件选择框，选定后交由视觉模型识别公式。 */
export function runAiEquationRecognition(
  article: HTMLElement,
  onInserted: (latex: string) => void = () => {}
): void {
  if (!isEmbeddedAiAllowedInCurrentSession() || !canMutateDocumentWithEmbeddedAi()) {
    showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
    return;
  }
  const selection = window.getSelection();
  const savedRange =
    selection && selection.rangeCount > 0 && article.contains(selection.anchorNode)
      ? selection.getRangeAt(0).cloneRange()
      : null;
  const fileInput = document.createElement("input");
  fileInput.type = "file";
  fileInput.accept = "image/*";
  fileInput.addEventListener("change", () => {
    const picked = fileInput.files?.[0];
    if (!picked) return;
    void recognizeSelectedFormulaFile(article, picked, savedRange, onInserted);
  });
  fileInput.click();
}
