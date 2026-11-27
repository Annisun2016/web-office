/**
 * AI 听记（语音转写与纪要提炼）与 AI 生成标书 (B 类功能，docs/08 第 8.4 节)：
 * - AI 听记：选择本地音频文件发送至语音模型，生成转写正文与要点摘要，预览确认后写入文档。
 * - AI 生成标书：结合项目需求与文档上下文生成结构化标书章节草案，预览面板展示，确认后写入文档。
 */
import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { confirmAsyncModal, promptAsyncModal } from "../engines/AsyncModalDialog";
import { insertHtmlAtActiveCaret } from "../engines/WriterSelectionEngine";
import { t } from "../i18n";
import {
  canMutateDocumentWithEmbeddedAi,
  guardAndPrepareAiDomWrite,
  isEmbeddedAiAllowedInCurrentSession
} from "./ModelBackedControls";
import { ModelGatewayError, audioCompletion, chatCompletion, getModelStatus, type ChatMessage } from "./ModelGateway";
import { allParagraphs } from "./SelectWithModel";

const PANEL_ID = "wo-ai-proofread-panel";
const MAX_AUDIO_FILE_BYTES = 10 * 1024 * 1024;
const MAX_CONTEXT_CHARS = 6000;

export interface AudioNoteResult {
  transcript: string;
  summary: string;
  todos: string[];
}

export interface BidDocumentSection {
  heading: string;
  paragraphs: string[];
}

export interface BidDocumentDraft {
  title: string;
  sections: BidDocumentSection[];
}

function escapeSafeHtml(raw: string): string {
  return raw.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function describeTaskError(err: unknown): string {
  if (err instanceof ModelGatewayError) return err.message;
  return err instanceof Error ? err.message : String(err);
}

/** 解析语音听记 JSON。 */
export function parseAudioNoteResult(rawText: string): AudioNoteResult {
  const cleaned = rawText.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  let parsedData: unknown;
  try {
    parsedData = JSON.parse(cleaned);
  } catch {
    throw new ModelGatewayError("format", t("ai.audio.errNotJson"));
  }
  if (!parsedData || typeof parsedData !== "object") {
    throw new ModelGatewayError("format", t("ai.audio.errInvalidStructure"));
  }
  const rec = parsedData as { transcript?: unknown; summary?: unknown; todos?: unknown };
  const transcript = typeof rec.transcript === "string" ? rec.transcript.trim() : "";
  const summary = typeof rec.summary === "string" ? rec.summary.trim() : "";
  if (!transcript && !summary) {
    throw new ModelGatewayError("format", t("ai.audio.errEmptyContent"));
  }
  const todos = Array.isArray(rec.todos)
    ? rec.todos.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    : [];
  return {
    transcript: transcript || t("ai.audio.emptyTranscript"),
    summary: summary || t("ai.audio.emptySummary"),
    todos
  };
}

/** 解析标书草案 JSON。 */
export function parseBidDocumentResult(rawText: string): BidDocumentDraft {
  const cleaned = rawText.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  let parsedData: unknown;
  try {
    parsedData = JSON.parse(cleaned);
  } catch {
    throw new ModelGatewayError("format", t("ai.bid.errNotJson"));
  }
  if (!parsedData || typeof parsedData !== "object") {
    throw new ModelGatewayError("format", t("ai.bid.errInvalidStructure"));
  }
  const rec = parsedData as { title?: unknown; sections?: unknown };
  const title = typeof rec.title === "string" ? rec.title.trim() : "";
  if (!title || !Array.isArray(rec.sections) || rec.sections.length === 0) {
    throw new ModelGatewayError("format", t("ai.bid.errMissingTitleOrSections"));
  }
  const sections: BidDocumentSection[] = [];
  for (const rawSec of rec.sections) {
    if (!rawSec || typeof rawSec !== "object") throw new ModelGatewayError("format", t("ai.bid.errInvalidSection"));
    const secObj = rawSec as { heading?: unknown; paragraphs?: unknown };
    const heading = typeof secObj.heading === "string" ? secObj.heading.trim() : "";
    const paras = Array.isArray(secObj.paragraphs)
      ? secObj.paragraphs.filter((line): line is string => typeof line === "string" && line.trim().length > 0)
      : [];
    if (!heading || paras.length === 0) throw new ModelGatewayError("format", t("ai.bid.errEmptySectionContent"));
    sections.push({ heading, paragraphs: paras });
  }
  return { title, sections };
}

export function buildAudioNoteHtml(note: AudioNoteResult): string {
  const todosHtml =
    note.todos.length > 0
      ? `<p><strong>${escapeSafeHtml(t("ai.audio.todosLabel"))}</strong></p><ul>${note.todos.map((todo) => `<li>${escapeSafeHtml(todo)}</li>`).join("")}</ul>`
      : "";
  const heading = escapeSafeHtml(t("ai.audio.heading"));
  const summaryLabel = escapeSafeHtml(t("ai.audio.summaryLabel"));
  const transcriptLabel = escapeSafeHtml(t("ai.audio.transcriptLabel"));
  return `<h3>${heading}</h3><p><strong>${summaryLabel}</strong>${escapeSafeHtml(note.summary)}</p>${todosHtml}<p><strong>${transcriptLabel}</strong>${escapeSafeHtml(note.transcript)}</p>`;
}

export function buildBidDraftHtml(draft: BidDocumentDraft): string {
  const secHtml = draft.sections
    .map(
      (sec) =>
        `<h2>${escapeSafeHtml(sec.heading)}</h2>${sec.paragraphs.map((para) => `<p>${escapeSafeHtml(para)}</p>`).join("")}`
    )
    .join("");
  return `<h1>${escapeSafeHtml(draft.title)}</h1>${secHtml}`;
}

function commitHtmlBlockIntoArticle(
  article: HTMLElement,
  htmlContent: string,
  toastMsg: string,
  onApplied: () => void
): void {
  if (!guardAndPrepareAiDomWrite()) return;
  article.focus({ preventScroll: true });
  const beforeHtml = article.innerHTML;
  const isInserted = document.execCommand("insertHTML", false, htmlContent);
  if (!isInserted && article.innerHTML === beforeHtml) {
    insertHtmlAtActiveCaret(article, htmlContent);
  }
  onApplied();
  showCommandExecutionToast(toastMsg);
}

function createDraftPreviewShell(titleText: string): HTMLElement {
  document.getElementById("wo-command-toast")?.remove();
  document.getElementById(PANEL_ID)?.remove();
  const panel = document.createElement("div");
  panel.id = PANEL_ID;
  panel.style.cssText =
    "position:fixed;right:16px;top:96px;width:430px;max-height:74vh;overflow:auto;z-index:10000;" +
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

function showHtmlDraftPreviewPanel(options: {
  title: string;
  previewHtml: string;
  confirmLabel: string;
  onConfirm: () => void;
}): void {
  const panel = createDraftPreviewShell(options.title);
  const previewBox = document.createElement("div");
  previewBox.style.cssText = "border-top:1px solid #e5e7eb;padding:8px 0;font-size:12.5px;";
  previewBox.innerHTML = options.previewHtml;

  const footerBar = document.createElement("div");
  footerBar.style.cssText = "margin-top:8px;display:flex;justify-content:flex-end;gap:8px;";
  const confirmBtn = Object.assign(document.createElement("button"), { type: "button", textContent: options.confirmLabel });
  confirmBtn.addEventListener("click", () => {
    options.onConfirm();
    panel.remove();
  });
  footerBar.appendChild(confirmBtn);
  panel.append(previewBox, footerBar);
  document.body.appendChild(panel);
}

function readAudioFileAsDataUrl(file: File): Promise<{ dataUrl: string; format: string }> {
  const extMatch = file.name.toLowerCase().match(/\.([a-z0-9]+)$/);
  const format = extMatch ? extMatch[1] : "wav";
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve({ dataUrl: String(reader.result ?? ""), format });
    reader.onerror = () => reject(new Error(t("ai.audio.readAudioFailed")));
    reader.readAsDataURL(file);
  });
}

async function confirmAudioNoteSubmission(fileName: string): Promise<boolean> {
  let statusInfo;
  try {
    statusInfo = await getModelStatus();
  } catch (err) {
    showCommandExecutionToast(t("ai.audio.failedToast", { error: describeTaskError(err) }));
    return false;
  }
  if (!statusInfo.configured) {
    showCommandExecutionToast(t("ai.common.notConfiguredToast"));
    return false;
  }
  const modelLabel = statusInfo.audioModel || statusInfo.model;
  const hasConsent = await confirmAsyncModal(t("ai.audio.confirmSend", { fileName, model: modelLabel }));
  if (!hasConsent) {
    showCommandExecutionToast(t("ai.audio.cancelledToast"));
    return false;
  }
  return true;
}

async function processPickedAudioFile(article: HTMLElement, file: File, onApplied: () => void): Promise<void> {
  if (file.size > MAX_AUDIO_FILE_BYTES) {
    showCommandExecutionToast(t("ai.audio.fileTooLargeToast"));
    return;
  }
  if (!(await confirmAudioNoteSubmission(file.name))) return;
  showCommandExecutionToast(t("ai.audio.transcribingToast"));
  try {
    const { dataUrl, format } = await readAudioFileAsDataUrl(file);
    const rawReply = await audioCompletion({ audioDataUrl: dataUrl, format, prompt: t("ai.audio.prompt") });
    const note = parseAudioNoteResult(rawReply);
    const htmlBlock = buildAudioNoteHtml(note);
    showHtmlDraftPreviewPanel({
      title: t("ai.audio.previewTitle"),
      previewHtml: htmlBlock,
      confirmLabel: t("ai.audio.insertBtn"),
      onConfirm: () => commitHtmlBlockIntoArticle(article, htmlBlock, t("ai.audio.insertedToast"), onApplied)
    });
  } catch (err) {
    showCommandExecutionToast(t("ai.audio.failedToast", { error: describeTaskError(err) }));
  }
}

/** AI 听记入口：打开本地音频文件选择框并转写提炼纪要。 */
export function runAiAudioNote(article: HTMLElement, onApplied: () => void = () => {}): void {
  if (!isEmbeddedAiAllowedInCurrentSession() || !canMutateDocumentWithEmbeddedAi()) {
    showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
    return;
  }
  const audioInput = document.createElement("input");
  audioInput.type = "file";
  audioInput.accept = "audio/*,.wav,.mp3,.m4a,.ogg,.webm";
  audioInput.addEventListener("change", () => {
    const picked = audioInput.files?.[0];
    if (!picked) return;
    void processPickedAudioFile(article, picked, onApplied);
  });
  audioInput.click();
}

async function promptAndConfirmBidRequirement(): Promise<string | null> {
  let statusInfo;
  try {
    statusInfo = await getModelStatus();
  } catch (err) {
    showCommandExecutionToast(t("ai.bid.failedToast", { error: describeTaskError(err) }));
    return null;
  }
  if (!statusInfo.configured) {
    showCommandExecutionToast(t("ai.common.notConfiguredToast"));
    return null;
  }
  const requirement = await promptAsyncModal(t("ai.bid.promptRequirement"));
  if (!requirement || !requirement.trim()) {
    showCommandExecutionToast(t("ai.bid.cancelledToast"));
    return null;
  }
  const hasConsent = await confirmAsyncModal(t("ai.bid.confirmSend", { model: statusInfo.model }));
  if (!hasConsent) {
    showCommandExecutionToast(t("ai.bid.cancelledToast"));
    return null;
  }
  return requirement.trim();
}

/** AI 生成标书入口：输入招标主题要求并结合当前文档内容生成标书方案草案。 */
export async function runAiGenerateBid(article: HTMLElement, onApplied: () => void = () => {}): Promise<void> {
  if (!isEmbeddedAiAllowedInCurrentSession() || !canMutateDocumentWithEmbeddedAi()) {
    showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
    return;
  }
  const requirement = await promptAndConfirmBidRequirement();
  if (!requirement) return;
  const existingContext = allParagraphs(article)
    .map((paraEl) => (paraEl.textContent ?? "").trim())
    .join("\n")
    .slice(0, MAX_CONTEXT_CHARS);
  showCommandExecutionToast(t("ai.bid.generatingToast"));
  try {
    const userContent = existingContext
      ? t("ai.bid.userWithContext", { requirement, context: existingContext })
      : t("ai.bid.userOnlyRequirement", { requirement });
    const messages: ChatMessage[] = [
      { role: "system", content: t("ai.bid.systemPrompt") },
      { role: "user", content: userContent }
    ];
    const draft = parseBidDocumentResult(await chatCompletion(messages));
    const draftHtml = buildBidDraftHtml(draft);
    showHtmlDraftPreviewPanel({
      title: t("ai.bid.previewTitle", { count: draft.sections.length }),
      previewHtml: draftHtml,
      confirmLabel: t("ai.bid.insertBtn"),
      onConfirm: () => commitHtmlBlockIntoArticle(article, draftHtml, t("ai.bid.insertedToast"), onApplied)
    });
  } catch (err) {
    showCommandExecutionToast(t("ai.bid.failedToast", { error: describeTaskError(err) }));
  }
}
