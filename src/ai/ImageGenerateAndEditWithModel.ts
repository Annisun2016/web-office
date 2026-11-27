/**
 * AI 图像生成与编辑 (B 类功能，docs/08 第 8.4 节)：
 * 涵盖 AI 生成图片、AI 总结生图、以及图片工具选项卡中的抠图、变清晰、放大、人像美颜、
 * 消除（水印/字迹/阴影/屏纹）、扩图、局部改图、无痕改字、商品图、海报图、形象照。
 * 所有结果先在右侧预览面板展示，用户确认后插入或替换原图（保留原图到撤销栈）。
 */
import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { confirmAsyncModal, promptAsyncModal } from "../engines/AsyncModalDialog";
import { getActivePictureElement } from "../engines/WriterObjectAndTableEngine";
import { insertHtmlAtActiveCaret } from "../engines/WriterSelectionEngine";
import { t } from "../i18n";
import {
  canMutateDocumentWithEmbeddedAi,
  guardAndPrepareAiDomWrite,
  isEmbeddedAiAllowedInCurrentSession
} from "./ModelBackedControls";
import { ModelGatewayError, chatCompletion, getModelStatus, imageGeneration, type ChatMessage } from "./ModelGateway";
import { allParagraphs } from "./SelectWithModel";

const PANEL_ID = "wo-ai-proofread-panel";
const MIN_EDIT_CANVAS_PX = 384;
const MAX_SUMMARY_CHARS = 8000;

export interface ImageEditActionSpec {
  title: string;
  baseInstruction: string;
  needsUserPrompt: boolean;
  promptHint?: string;
}

interface ImageEditRuleConfig {
  pattern: RegExp;
  titleKey: string;
  instructionKey: string;
  needsUserPrompt: boolean;
  promptHintKey?: string;
}

const IMAGE_EDIT_RULES: ReadonlyArray<ImageEditRuleConfig> = [
  {
    pattern: /digoutpicture|photomatting/,
    titleKey: "ai.image.actions.mattingTitle",
    instructionKey: "ai.image.actions.mattingInstruction",
    needsUserPrompt: false
  },
  {
    pattern: /enlarge/,
    titleKey: "ai.image.actions.enlargeTitle",
    instructionKey: "ai.image.actions.enlargeInstruction",
    needsUserPrompt: false
  },
  {
    pattern: /portraitbeauty/,
    titleKey: "ai.image.actions.portraitBeautyTitle",
    instructionKey: "ai.image.actions.portraitBeautyInstruction",
    needsUserPrompt: false
  },
  {
    pattern: /enhance/,
    titleKey: "ai.image.actions.textEnhanceTitle",
    instructionKey: "ai.image.actions.textEnhanceInstruction",
    needsUserPrompt: false
  },
  {
    pattern: /photorepair|clarity/,
    titleKey: "ai.image.actions.clarityTitle",
    instructionKey: "ai.image.actions.clarityInstruction",
    needsUserPrompt: false
  },
  {
    pattern: /removewatermark/,
    titleKey: "ai.image.actions.removeWatermarkTitle",
    instructionKey: "ai.image.actions.removeWatermarkInstruction",
    needsUserPrompt: false
  },
  {
    pattern: /removehandwriting/,
    titleKey: "ai.image.actions.removeHandwritingTitle",
    instructionKey: "ai.image.actions.removeHandwritingInstruction",
    needsUserPrompt: false
  },
  {
    pattern: /removeshadow/,
    titleKey: "ai.image.actions.removeShadowTitle",
    instructionKey: "ai.image.actions.removeShadowInstruction",
    needsUserPrompt: false
  },
  {
    pattern: /removenoise/,
    titleKey: "ai.image.actions.removeNoiseTitle",
    instructionKey: "ai.image.actions.removeNoiseInstruction",
    needsUserPrompt: false
  },
  {
    pattern: /magicmodify/,
    titleKey: "ai.image.actions.magicModifyTitle",
    instructionKey: "ai.image.actions.magicModifyInstruction",
    needsUserPrompt: true,
    promptHintKey: "ai.image.actions.magicModifyHint"
  },
  {
    pattern: /photoenchant/,
    titleKey: "ai.image.actions.photoEnchantTitle",
    instructionKey: "ai.image.actions.photoEnchantInstruction",
    needsUserPrompt: true,
    promptHintKey: "ai.image.actions.photoEnchantHint"
  },
  {
    pattern: /photoerase|eraserclear/,
    titleKey: "ai.image.actions.smartEraseTitle",
    instructionKey: "ai.image.actions.smartEraseInstruction",
    needsUserPrompt: false
  },
  {
    pattern: /photoexpand/,
    titleKey: "ai.image.actions.photoExpandTitle",
    instructionKey: "ai.image.actions.photoExpandInstruction",
    needsUserPrompt: false
  },
  {
    pattern: /photoportrait/,
    titleKey: "ai.image.actions.portraitPhotoTitle",
    instructionKey: "ai.image.actions.portraitPhotoInstruction",
    needsUserPrompt: false
  },
  {
    pattern: /photoaiproduct/,
    titleKey: "ai.image.actions.productImageTitle",
    instructionKey: "ai.image.actions.productImageInstruction",
    needsUserPrompt: false
  },
  {
    pattern: /photoaiposter/,
    titleKey: "ai.image.actions.posterImageTitle",
    instructionKey: "ai.image.actions.posterImageInstruction",
    needsUserPrompt: false
  },
  {
    pattern: /^app_photoai_menu$/,
    titleKey: "ai.image.actions.photoOptimizeTitle",
    instructionKey: "ai.image.actions.photoOptimizeInstruction",
    needsUserPrompt: false
  }
];

function materializeImageEditSpec(rule: ImageEditRuleConfig): ImageEditActionSpec {
  return {
    title: t(rule.titleKey),
    baseInstruction: t(rule.instructionKey),
    needsUserPrompt: rule.needsUserPrompt,
    promptHint: rule.promptHintKey ? t(rule.promptHintKey) : undefined
  };
}

/** 根据图片工具的命令 ID 与标签解析具体的图像编辑指令。 */
export function resolveImageEditAction(cmdId: string, labelText = ""): ImageEditActionSpec | null {
  const loweredId = cmdId.toLowerCase();
  const textEnhanceLabel = t("ai.image.actions.textEnhanceTitle");
  if (labelText && labelText.includes(textEnhanceLabel)) {
    return materializeImageEditSpec(IMAGE_EDIT_RULES[3]);
  }
  const matched = IMAGE_EDIT_RULES.find((rule) => rule.pattern.test(loweredId));
  return matched ? materializeImageEditSpec(matched) : null;
}

function describeImageError(err: unknown): string {
  if (err instanceof ModelGatewayError) return err.message;
  return err instanceof Error ? err.message : String(err);
}

function rasterizeImageForModel(imgEl: HTMLImageElement): string {
  const natWidth = imgEl.naturalWidth || imgEl.width || 120;
  const natHeight = imgEl.naturalHeight || imgEl.height || 80;
  const scale = Math.max(1, MIN_EDIT_CANVAS_PX / Math.min(natWidth, natHeight));
  const targetWidth = Math.min(1280, Math.max(MIN_EDIT_CANVAS_PX, Math.round(natWidth * scale)));
  const targetHeight = Math.min(1280, Math.max(MIN_EDIT_CANVAS_PX, Math.round(natHeight * scale)));
  const canvas = document.createElement("canvas");
  canvas.width = targetWidth;
  canvas.height = targetHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) return imgEl.src;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, targetWidth, targetHeight);
  try {
    ctx.drawImage(imgEl, 0, 0, targetWidth, targetHeight);
    return canvas.toDataURL("image/png");
  } catch {
    return imgEl.src;
  }
}

function insertGeneratedFigure(
  article: HTMLElement,
  imageDataUrl: string,
  captionText: string,
  savedRange: Range | null,
  onApplied: () => void
): void {
  if (!guardAndPrepareAiDomWrite()) return;
  const safeCaption = captionText.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const fullCaption = t("ai.image.figureCaption", { caption: safeCaption });
  const figureHtml = `<figure style="margin:14px 0;text-align:center;"><img src="${imageDataUrl}" style="max-width:85%;border-radius:6px;box-shadow:0 2px 8px rgba(0,0,0,0.12);" /><figcaption style="font-size:10.5pt;color:#646a73;margin-top:4px;">${fullCaption}</figcaption></figure><p><br/></p>`;
  article.focus({ preventScroll: true });
  if (savedRange && article.contains(savedRange.commonAncestorContainer)) {
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(savedRange);
  }
  const beforeHtml = article.innerHTML;
  const isInserted = document.execCommand("insertHTML", false, figureHtml);
  if (!isInserted && article.innerHTML === beforeHtml) {
    insertHtmlAtActiveCaret(article, figureHtml);
  }
  onApplied();
  showCommandExecutionToast(t("ai.image.insertedGeneratedToast"));
}

function replaceSourceImageWithResult(
  article: HTMLElement,
  sourceImg: HTMLImageElement,
  resultDataUrl: string,
  actionTitle: string,
  onApplied: () => void
): void {
  if (!article.contains(sourceImg)) {
    showCommandExecutionToast(t("ai.image.sourceImageMissingToast"));
    return;
  }
  if (!guardAndPrepareAiDomWrite()) return;
  const cloneImg = sourceImg.cloneNode(false) as HTMLImageElement;
  cloneImg.src = resultDataUrl;
  article.focus({ preventScroll: true });
  const range = document.createRange();
  range.selectNode(sourceImg);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  const beforeHtml = article.innerHTML;
  const isReplaced = document.execCommand("insertHTML", false, cloneImg.outerHTML);
  if (!isReplaced && article.innerHTML === beforeHtml) {
    sourceImg.src = resultDataUrl;
  }
  onApplied();
  showCommandExecutionToast(t("ai.image.replacedImageToast", { title: actionTitle }));
}

function buildImageComparisonBox(resultDataUrl: string, originalDataUrl?: string): HTMLElement {
  const bodyBox = document.createElement("div");
  bodyBox.style.cssText = "border-top:1px solid #e5e7eb;padding:10px 0;text-align:center;";
  if (originalDataUrl) {
    const beforeImg = Object.assign(document.createElement("img"), {
      src: originalDataUrl,
      alt: t("ai.image.originalAlt")
    });
    beforeImg.style.cssText =
      "max-width:45%;max-height:140px;border:1px solid #e2e8f0;border-radius:4px;margin-right:6px;vertical-align:middle;";
    bodyBox.appendChild(beforeImg);
  }
  const afterImg = Object.assign(document.createElement("img"), {
    src: resultDataUrl,
    alt: t("ai.image.resultAlt")
  });
  const sizeCss = originalDataUrl ? "max-width:48%;max-height:160px;" : "max-width:96%;max-height:240px;";
  afterImg.style.cssText = `${sizeCss}border:1px solid #cbd5e1;border-radius:4px;vertical-align:middle;`;
  bodyBox.appendChild(afterImg);
  return bodyBox;
}

function createImagePreviewShell(panelTitle: string): HTMLElement {
  document.getElementById("wo-command-toast")?.remove();
  document.getElementById(PANEL_ID)?.remove();
  const panel = document.createElement("div");
  panel.id = PANEL_ID;
  panel.style.cssText =
    "position:fixed;right:16px;top:96px;width:420px;max-height:76vh;overflow:auto;z-index:10000;" +
    "background:var(--surface-bg, #ffffff);border:1px solid var(--border-color, #cbd5e1);border-radius:6px;box-shadow:0 8px 24px rgba(15,23,42,.18);" +
    "font:13px/1.5 system-ui,sans-serif;color:var(--text-primary, #1f2329);padding:12px;";
  const headerBar = document.createElement("div");
  headerBar.style.cssText = "display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;font-weight:600;";
  const titleSpan = Object.assign(document.createElement("span"), { textContent: panelTitle });
  const closeBtn = Object.assign(document.createElement("button"), {
    type: "button",
    textContent: t("ai.common.close")
  });
  closeBtn.addEventListener("click", () => panel.remove());
  headerBar.append(titleSpan, closeBtn);
  panel.appendChild(headerBar);
  return panel;
}

function showImageResultPreviewPanel(options: {
  panelTitle: string;
  buttonLabel: string;
  resultDataUrl: string;
  originalDataUrl?: string;
  onConfirm: () => void;
}): void {
  const panel = createImagePreviewShell(options.panelTitle);
  const bodyBox = buildImageComparisonBox(options.resultDataUrl, options.originalDataUrl);
  const footerBar = document.createElement("div");
  footerBar.style.cssText = "margin-top:8px;display:flex;justify-content:flex-end;gap:8px;";
  const confirmBtn = Object.assign(document.createElement("button"), {
    type: "button",
    textContent: options.buttonLabel
  });
  confirmBtn.addEventListener("click", () => {
    options.onConfirm();
    panel.remove();
  });
  footerBar.appendChild(confirmBtn);
  panel.append(bodyBox, footerBar);
  document.body.appendChild(panel);
}

async function promptAndConfirmTextToImage(): Promise<string | null> {
  let statusInfo;
  try {
    statusInfo = await getModelStatus();
  } catch (err) {
    showCommandExecutionToast(t("ai.image.textToImageFailedToast", { error: describeImageError(err) }));
    return null;
  }
  if (!statusInfo.configured) {
    showCommandExecutionToast(t("ai.common.notConfiguredToast"));
    return null;
  }
  const promptDesc = await promptAsyncModal(t("ai.image.textToImagePrompt"));
  if (!promptDesc || !promptDesc.trim()) {
    showCommandExecutionToast(t("ai.image.textToImageCancelledToast"));
    return null;
  }
  const modelLabel = statusInfo.imageModel || statusInfo.model;
  const hasConsent = await confirmAsyncModal(t("ai.image.textToImageConfirm", { model: modelLabel }));
  if (!hasConsent) {
    showCommandExecutionToast(t("ai.image.textToImageCancelledToast"));
    return null;
  }
  return promptDesc.trim();
}

/** AI 生成图片 (文生图)：输入描述，生成图片预览后插入文档。 */
export async function runAiTextToImage(article: HTMLElement, onApplied: () => void = () => {}): Promise<void> {
  if (!isEmbeddedAiAllowedInCurrentSession() || !canMutateDocumentWithEmbeddedAi()) {
    showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
    return;
  }
  const selection = window.getSelection();
  const savedRange =
    selection && selection.rangeCount > 0 && article.contains(selection.anchorNode)
      ? selection.getRangeAt(0).cloneRange()
      : null;
  const promptDesc = await promptAndConfirmTextToImage();
  if (!promptDesc) return;
  showCommandExecutionToast(t("ai.image.textToImageGeneratingToast"));
  try {
    const resultDataUrl = await imageGeneration({ prompt: promptDesc });
    showImageResultPreviewPanel({
      panelTitle: t("ai.image.textToImagePreviewTitle"),
      buttonLabel: t("ai.image.insertImageBtn"),
      resultDataUrl,
      onConfirm: () => insertGeneratedFigure(article, resultDataUrl, promptDesc.slice(0, 32), savedRange, onApplied)
    });
  } catch (err) {
    showCommandExecutionToast(t("ai.image.textToImageFailedToast", { error: describeImageError(err) }));
  }
}

async function confirmSummaryImageSubmission(): Promise<boolean> {
  let statusInfo;
  try {
    statusInfo = await getModelStatus();
  } catch (err) {
    showCommandExecutionToast(t("ai.image.summaryFailedToast", { error: describeImageError(err) }));
    return false;
  }
  if (!statusInfo.configured) {
    showCommandExecutionToast(t("ai.common.notConfiguredToast"));
    return false;
  }
  const modelLabel = statusInfo.imageModel || statusInfo.model;
  const hasConsent = await confirmAsyncModal(t("ai.image.summaryConfirm", { model: modelLabel }));
  if (!hasConsent) {
    showCommandExecutionToast(t("ai.image.summaryCancelledToast"));
    return false;
  }
  return true;
}

/** AI 总结生图：先提炼文档要点生成视觉描述，再调用图像模型生成配图。 */
export async function runAiSummaryLongImage(article: HTMLElement, onApplied: () => void = () => {}): Promise<void> {
  if (!isEmbeddedAiAllowedInCurrentSession() || !canMutateDocumentWithEmbeddedAi()) {
    showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
    return;
  }
  const paragraphs = allParagraphs(article);
  const fullText = paragraphs.map((paraEl) => (paraEl.textContent ?? "").trim()).join("\n").slice(0, MAX_SUMMARY_CHARS);
  if (!fullText) {
    showCommandExecutionToast(t("ai.image.summaryNoTextToast"));
    return;
  }
  if (!(await confirmSummaryImageSubmission())) return;
  showCommandExecutionToast(t("ai.image.summaryGeneratingToast"));
  try {
    const messages: ChatMessage[] = [
      { role: "system", content: t("ai.image.summarySystemPrompt") },
      { role: "user", content: fullText }
    ];
    const visualPrompt = (await chatCompletion(messages)).trim();
    const resultDataUrl = await imageGeneration({ prompt: visualPrompt });
    showImageResultPreviewPanel({
      panelTitle: t("ai.image.summaryPreviewTitle"),
      buttonLabel: t("ai.image.insertImageBtn"),
      resultDataUrl,
      onConfirm: () =>
        insertGeneratedFigure(article, resultDataUrl, t("ai.image.summaryDefaultCaption"), null, onApplied)
    });
  } catch (err) {
    showCommandExecutionToast(t("ai.image.summaryFailedToast", { error: describeImageError(err) }));
  }
}

async function prepareImageEditInstruction(spec: ImageEditActionSpec): Promise<string | null> {
  let statusInfo;
  try {
    statusInfo = await getModelStatus();
  } catch (err) {
    showCommandExecutionToast(t("ai.image.editFailedToast", { title: spec.title, error: describeImageError(err) }));
    return null;
  }
  if (!statusInfo.configured) {
    showCommandExecutionToast(t("ai.common.notConfiguredToast"));
    return null;
  }
  let finalInstruction = spec.baseInstruction;
  if (spec.needsUserPrompt) {
    const extraInput = await promptAsyncModal(spec.promptHint ?? t("ai.image.defaultEditPrompt", { title: spec.title }));
    if (!extraInput || !extraInput.trim()) {
      showCommandExecutionToast(t("ai.image.editCancelledToast", { title: spec.title }));
      return null;
    }
    finalInstruction = `${spec.baseInstruction}${extraInput.trim()}`;
  }
  const modelLabel = statusInfo.imageModel || statusInfo.model;
  const hasConsent = await confirmAsyncModal(t("ai.image.editConfirm", { model: modelLabel, title: spec.title }));
  if (!hasConsent) {
    showCommandExecutionToast(t("ai.image.editCancelledToast", { title: spec.title }));
    return null;
  }
  return finalInstruction;
}

/** 图片工具 AI 图像编辑统一入口：读取当前选中图片，按功能指令生成新图并对比预览。 */
export async function runAiPictureEdit(
  article: HTMLElement,
  cmdId: string,
  labelText: string,
  onApplied: () => void = () => {}
): Promise<void> {
  if (!isEmbeddedAiAllowedInCurrentSession() || !canMutateDocumentWithEmbeddedAi()) {
    showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
    return;
  }
  const spec = resolveImageEditAction(cmdId, labelText);
  if (!spec) return;
  const sourceImg = getActivePictureElement(article);
  if (!sourceImg) {
    showCommandExecutionToast(t("ai.image.selectImageFirstToast"));
    return;
  }
  const finalInstruction = await prepareImageEditInstruction(spec);
  if (!finalInstruction) return;
  showCommandExecutionToast(t("ai.image.processingImageToast", { title: spec.title }));
  try {
    const sourceDataUrl = rasterizeImageForModel(sourceImg);
    const resultDataUrl = await imageGeneration({ prompt: finalInstruction, sourceImageDataUrl: sourceDataUrl });
    showImageResultPreviewPanel({
      panelTitle: t("ai.image.editPreviewTitle", { title: spec.title }),
      buttonLabel: t("ai.image.replaceImageBtn"),
      originalDataUrl: sourceDataUrl,
      resultDataUrl,
      onConfirm: () => replaceSourceImageWithResult(article, sourceImg, resultDataUrl, spec.title, onApplied)
    });
  } catch (err) {
    showCommandExecutionToast(t("ai.image.editFailedToast", { title: spec.title, error: describeImageError(err) }));
  }
}
