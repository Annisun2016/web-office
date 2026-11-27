import { getLocale, t } from "../i18n/core";
import { renderMarkdownToFragment } from "./aiMarkdownRenderer";
import type { DocSpaceApiClient } from "./apiClient";
import { copyTextAndNotify } from "./clipboardFallback";
import { confirmDangerAsyncModal } from "./fileDialogs";
import { notifyRequestError, showDocSpaceToast } from "./floatingProgress";
import type { FileEntry } from "./types";

export type MediaPreviewCategory = "office" | "image" | "video" | "audio" | "text" | "binary";

export const TEXT_PREVIEW_OVERSIZE_BYTES = 2 * 1024 * 1024;
export const TEXT_PREVIEW_TRUNCATE_BYTES = 512 * 1024;
export const TEXT_PREVIEW_TRUNCATE_LINES = 4000;

const OFFICE_KERNEL_EXTENSIONS = new Set([
  "docx", "doc", "odt", "rtf",
  "xlsx", "xls", "ods", "csv",
  "pptx", "ppt", "odp",
  "pdf"
]);

const IMAGE_EXTENSIONS = new Set([
  "png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico"
]);

const VIDEO_EXTENSIONS = new Set(["mp4", "webm"]);
const AUDIO_EXTENSIONS = new Set(["mp3", "wav", "ogg", "m4a"]);

const TEXT_CODE_EXTENSIONS = new Set([
  "txt", "md", "markdown", "json", "xml", "yaml", "yml",
  "log", "ini", "conf", "sql", "sh", "py", "go",
  "ts", "tsx", "js", "jsx", "css", "html"
]);

const ARCHIVE_BINARY_EXTENSIONS = new Set([
  "zip", "tar", "gz", "7z", "rar", "exe", "dmg"
]);

function trMediaText(key: string, zhFallback: string, enFallback: string): string {
  const val = t(key);
  if (val !== key) return val;
  return getLocale() === "en-US" ? enFallback : zhFallback;
}

export function resolveNormalizedFileExtension(file: Pick<FileEntry, "title" | "ext">): string {
  const explicitExt = (file.ext ?? "").trim().replace(/^\.+/, "").toLowerCase();
  if (explicitExt) return explicitExt;
  const cleanTitle = (file.title ?? "").trim();
  const dotIdx = cleanTitle.lastIndexOf(".");
  if (dotIdx <= 0 || dotIdx === cleanTitle.length - 1) return "";
  return cleanTitle.slice(dotIdx + 1).toLowerCase();
}

export function classifyFilePreviewCategory(
  file: Pick<FileEntry, "title" | "ext" | "componentKind">
): MediaPreviewCategory {
  const ext = resolveNormalizedFileExtension(file);
  if (IMAGE_EXTENSIONS.has(ext)) return "image";
  if (VIDEO_EXTENSIONS.has(ext)) return "video";
  if (AUDIO_EXTENSIONS.has(ext)) return "audio";
  if (TEXT_CODE_EXTENSIONS.has(ext)) return "text";
  if (ARCHIVE_BINARY_EXTENSIONS.has(ext)) return "binary";
  if (OFFICE_KERNEL_EXTENSIONS.has(ext)) return "office";
  if (!ext && file.componentKind !== "binary") return "office";
  return "binary";
}

export function isNonOfficePreviewFile(
  file: Pick<FileEntry, "title" | "ext" | "componentKind">
): boolean {
  return classifyFilePreviewCategory(file) !== "office";
}

export function isMarkdownPreviewFile(file: Pick<FileEntry, "title" | "ext">): boolean {
  const ext = resolveNormalizedFileExtension(file);
  return ext === "md" || ext === "markdown";
}

export function renderSafeAiMarkdown(markdownText: string): DocumentFragment {
  return renderMarkdownToFragment(markdownText);
}

export interface TextPreviewMountOptions {
  api: DocSpaceApiClient;
  file: FileEntry;
  initialBytes: Uint8Array;
  isHistoricalPreview: boolean;
  canEdit: boolean;
  canCopy: boolean;
  onSaved?: (updatedFile: FileEntry) => void;
  registerUnsavedHooks?: (hooks: {
    hasUnsavedChanges: () => boolean;
    confirmDiscardChanges: () => Promise<boolean>;
  }) => void;
}

interface TextViewerState {
  currentText: string;
  viewMode: "rendered" | "source" | "edit";
  isMarkdown: boolean;
  isTruncated: boolean;
  isSaving: boolean;
  isConfirmingDiscard: boolean;
}

interface TextEditorRuntime {
  state: TextViewerState;
  options: TextPreviewMountOptions;
  getTextarea: () => HTMLTextAreaElement | null;
  getSaveBtn: () => HTMLButtonElement | null;
  rerender: () => void;
  hasUnsavedChanges: () => boolean;
  confirmDiscardChanges: () => Promise<boolean>;
}

function decodeAndTruncateTextPreview(initialBytes: Uint8Array): { text: string; isTruncated: boolean } {
  const isByteTruncated = initialBytes.byteLength > TEXT_PREVIEW_TRUNCATE_BYTES;
  const sliceBytes = isByteTruncated ? initialBytes.subarray(0, TEXT_PREVIEW_TRUNCATE_BYTES) : initialBytes;
  let decoded = new TextDecoder("utf-8", { fatal: false }).decode(sliceBytes);
  if (isByteTruncated && decoded.endsWith("\uFFFD")) {
    decoded = decoded.slice(0, -1);
  }
  const normalized = decoded.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  if (lines.length > TEXT_PREVIEW_TRUNCATE_LINES) {
    return { text: lines.slice(0, TEXT_PREVIEW_TRUNCATE_LINES).join("\n"), isTruncated: true };
  }
  return { text: decoded, isTruncated: isByteTruncated };
}

export function mountTextAndCodePreviewView(
  stageHost: HTMLElement,
  toolbarSlot: HTMLElement,
  options: TextPreviewMountOptions
): void {
  const prepared = decodeAndTruncateTextPreview(options.initialBytes);
  const isMarkdown = isMarkdownPreviewFile(options.file);
  const state: TextViewerState = {
    currentText: prepared.text,
    viewMode: isMarkdown ? "rendered" : "source",
    isMarkdown,
    isTruncated: prepared.isTruncated,
    isSaving: false,
    isConfirmingDiscard: false
  };
  let activeTextarea: HTMLTextAreaElement | null = null;
  let activeSaveBtn: HTMLButtonElement | null = null;

  const hasUnsavedChanges = (): boolean =>
    state.viewMode === "edit" && activeTextarea !== null && activeTextarea.value !== state.currentText;

  const confirmDiscardChanges = (): Promise<boolean> =>
    promptDiscardUnsavedText(state, hasUnsavedChanges, () => activeTextarea?.focus());

  const runtime: TextEditorRuntime = {
    state,
    options,
    getTextarea: () => activeTextarea,
    getSaveBtn: () => activeSaveBtn,
    rerender: () => {
      activeTextarea = renderTextStageContent(stageHost, runtime);
      activeSaveBtn = renderTextToolbarButtons(toolbarSlot, runtime);
    },
    hasUnsavedChanges,
    confirmDiscardChanges
  };
  options.registerUnsavedHooks?.({ hasUnsavedChanges, confirmDiscardChanges });
  runtime.rerender();
}

async function promptDiscardUnsavedText(
  state: TextViewerState,
  hasUnsaved: () => boolean,
  refocusEditor: () => void
): Promise<boolean> {
  if (!hasUnsaved()) return true;
  if (state.isConfirmingDiscard) return false;
  state.isConfirmingDiscard = true;
  try {
    const title = trMediaText("docspace.r8.unsavedTextConfirmTitle", "放弃未保存的修改？", "Discard unsaved changes?");
    const desc = trMediaText(
      "docspace.r8.unsavedTextConfirmDesc",
      "当前文本存在未保存的修改，关闭或退出编辑将丢失这些更改。",
      "You have unsaved text edits. Closing or exiting will discard your changes."
    );
    const discardBtn = trMediaText("docspace.r8.discardChangesBtn", "放弃修改", "Discard Changes");
    const confirmed = await confirmDangerAsyncModal(title, desc, discardBtn);
    if (!confirmed) {
      queueMicrotask(refocusEditor);
    }
    return confirmed;
  } finally {
    state.isConfirmingDiscard = false;
  }
}

function renderTextStageContent(stageHost: HTMLElement, runtime: TextEditorRuntime): HTMLTextAreaElement | null {
  stageHost.innerHTML = "";
  applyExfiltrationGuardsIfNeeded(stageHost, runtime.options.canCopy, true);
  if (runtime.state.isTruncated) {
    stageHost.appendChild(buildTruncatedPreviewBanner());
  }
  if (runtime.state.viewMode === "edit" && !runtime.state.isTruncated) {
    const editorArea = buildPlainTextEditorElement(runtime.state.currentText, () => triggerCloudSaveText(runtime));
    applyExfiltrationGuardsIfNeeded(editorArea, runtime.options.canCopy, false);
    stageHost.appendChild(editorArea);
    queueMicrotask(() => editorArea.focus());
    return editorArea;
  }
  if (runtime.state.isMarkdown && runtime.state.viewMode === "rendered") {
    stageHost.appendChild(buildMarkdownPreviewContainer(runtime.state.currentText, runtime.options.canCopy));
    return null;
  }
  stageHost.appendChild(buildLineNumberedCodeBlock(runtime.state.currentText));
  return null;
}

function buildTruncatedPreviewBanner(): HTMLElement {
  const banner = Object.assign(document.createElement("div"), {
    className: "ds-auth-banner ds-preview-truncate-banner",
    textContent: t("docspace.r14.previewTextTruncatedBanner")
  });
  banner.dataset.previewTruncated = "1";
  banner.setAttribute("role", "status");
  return banner;
}

function buildMarkdownPreviewContainer(markdownSource: string, canCopy: boolean): HTMLElement {
  const mdContainer = document.createElement("div");
  mdContainer.className = "ds-md-rendered-view ds-ai-bubble-text";
  mdContainer.style.cssText = "padding:16px 20px;line-height:1.65;overflow:auto;max-height:66vh;";
  mdContainer.appendChild(renderSafeAiMarkdown(markdownSource));
  if (canCopy) {
    bindMarkdownCodeCopyDelegation(mdContainer);
  } else {
    mdContainer.querySelectorAll(".ds-ai-code-copy-btn").forEach((btn) => btn.remove());
  }
  return mdContainer;
}

function bindMarkdownCodeCopyDelegation(containerEl: HTMLElement): void {
  containerEl.addEventListener("click", (clickEv: MouseEvent) => {
    const rawTarget = clickEv.target as { closest?: <T extends Element>(selector: string) => T | null } | null;
    const copyBtn = typeof rawTarget?.closest === "function"
      ? rawTarget.closest<HTMLButtonElement>("[data-ai-copy-code='1']")
      : null;
    if (!copyBtn) return;
    const codeWrap = copyBtn.closest<HTMLElement>(".ds-ai-code-wrap");
    const codeEl = codeWrap?.querySelector<HTMLElement>("pre code") ?? codeWrap?.querySelector<HTMLElement>("pre");
    const codeText = codeEl?.textContent ?? "";
    void copyTextAndNotify(codeText, {
      fallbackSelectEl: codeEl,
      onCopied: () => {
        copyBtn.textContent = t("docspace.admin.copySuccess");
        window.setTimeout(() => {
          if (copyBtn.isConnected) copyBtn.textContent = t("docspace.r12.copyCodeBtn");
        }, 1800);
      }
    });
  });
}

function applyExfiltrationGuardsIfNeeded(
  targetEl: HTMLElement,
  canCopy: boolean,
  disableUserSelect: boolean
): void {
  if (canCopy) {
    targetEl.style.userSelect = "";
    targetEl.oncopy = null;
    targetEl.oncut = null;
    targetEl.ondragstart = null;
    targetEl.oncontextmenu = null;
    delete targetEl.dataset.exfiltrationLocked;
    return;
  }
  if (disableUserSelect) {
    targetEl.style.userSelect = "none";
  }
  const blockIfLocked = (ev: Event): void => {
    if (targetEl.dataset.exfiltrationLocked === "1") {
      ev.preventDefault();
    }
  };
  targetEl.dataset.exfiltrationLocked = "1";
  targetEl.oncopy = blockIfLocked;
  targetEl.oncut = blockIfLocked;
  targetEl.ondragstart = blockIfLocked;
  targetEl.oncontextmenu = blockIfLocked;
  if (targetEl.dataset.exfiltrationListenerBound !== "1") {
    targetEl.dataset.exfiltrationListenerBound = "1";
    for (const evName of ["copy", "cut", "dragstart", "contextmenu"] as const) {
      targetEl.addEventListener(evName, blockIfLocked);
    }
  }
}

function buildPlainTextEditorElement(initialValue: string, onShortcutSave: () => void): HTMLTextAreaElement {
  const textarea = document.createElement("textarea");
  textarea.className = "ds-input ds-text-editor-area";
  textarea.spellcheck = false;
  textarea.value = initialValue;
  textarea.style.cssText =
    "width:100%;min-height:56vh;font-family:var(--ds-font-mono,monospace);font-size:13px;line-height:1.6;padding:12px 14px;resize:vertical;box-sizing:border-box;";
  textarea.addEventListener("keydown", (keyEv: KeyboardEvent) => {
    if ((keyEv.metaKey || keyEv.ctrlKey) && keyEv.key.toLowerCase() === "s") {
      keyEv.preventDefault();
      keyEv.stopPropagation();
      onShortcutSave();
      return;
    }
    if (keyEv.key === "Tab" && !keyEv.metaKey && !keyEv.ctrlKey && !keyEv.altKey) {
      keyEv.preventDefault();
      keyEv.stopPropagation();
      insertSpacesAtTextareaCaret(textarea, "  ");
    }
  });
  return textarea;
}

function insertSpacesAtTextareaCaret(textarea: HTMLTextAreaElement, indentText: string): void {
  const caretTarget = textarea as HTMLTextAreaElement & { selectionStart?: number; selectionEnd?: number };
  const rawStart = typeof caretTarget.selectionStart === "number" ? caretTarget.selectionStart : textarea.value.length;
  const rawEnd = typeof caretTarget.selectionEnd === "number" ? caretTarget.selectionEnd : rawStart;
  const before = textarea.value.slice(0, rawStart);
  const after = textarea.value.slice(rawEnd);
  textarea.value = `${before}${indentText}${after}`;
  const nextCaret = rawStart + indentText.length;
  if (typeof textarea.setSelectionRange === "function") {
    textarea.setSelectionRange(nextCaret, nextCaret);
  } else {
    caretTarget.selectionStart = nextCaret;
    caretTarget.selectionEnd = nextCaret;
  }
  textarea.focus();
}

function buildLineNumberedCodeBlock(sourceText: string): HTMLElement {
  const wrapper = document.createElement("div");
  wrapper.className = "ds-text-preview-shell";
  wrapper.style.cssText =
    "display:grid;grid-template-columns:auto 1fr;max-height:66vh;overflow:auto;border:1px solid var(--ds-rule);border-radius:6px;background:var(--ds-surface-subtle);font-family:var(--ds-font-mono,monospace);font-size:12.5px;line-height:1.6;";
  const normalized = sourceText.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  const gutter = document.createElement("div");
  gutter.className = "ds-code-gutter";
  gutter.setAttribute("aria-hidden", "true");
  gutter.style.cssText =
    "padding:12px 10px;text-align:right;user-select:none;color:var(--ds-ink-muted);border-right:1px solid var(--ds-rule);white-space:pre;";
  const lineNums: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    lineNums.push(String(i + 1));
  }
  gutter.textContent = lineNums.join("\n");
  const codePre = document.createElement("pre");
  codePre.className = "ds-code-preview ds-code-lines";
  codePre.style.cssText =
    "margin:0;padding:12px 14px;max-height:none;overflow-x:auto;overflow-y:visible;border:0;background:transparent;white-space:pre;word-break:normal;font-size:12.5px;line-height:1.6;";
  codePre.textContent = normalized;
  wrapper.append(gutter, codePre);
  return wrapper;
}

function renderTextToolbarButtons(toolbarSlot: HTMLElement, runtime: TextEditorRuntime): HTMLButtonElement | null {
  toolbarSlot.innerHTML = "";
  if (runtime.state.isMarkdown && runtime.state.viewMode !== "edit") {
    appendMarkdownSwitchButtons(toolbarSlot, runtime.state, runtime.rerender);
  }
  if (!runtime.options.canEdit || runtime.options.isHistoricalPreview) return null;
  if (runtime.state.viewMode !== "edit" || runtime.state.isTruncated) {
    const editBtn = createToolbarActionBtn(t("docspace.r7.previewTextEdit"), "ds-btn-secondary", "edit-text", () => {
      if (runtime.state.isTruncated) return;
      runtime.state.viewMode = "edit";
      runtime.rerender();
    });
    if (runtime.state.isTruncated) {
      editBtn.disabled = true;
      editBtn.title = t("docspace.r14.previewTruncatedEditLockedTip");
    }
    toolbarSlot.appendChild(editBtn);
    return null;
  }
  return appendEditModeSaveButtons(toolbarSlot, runtime);
}

function appendMarkdownSwitchButtons(
  toolbarSlot: HTMLElement,
  state: TextViewerState,
  rerender: () => void
): void {
  const renderedVariant = state.viewMode === "rendered" ? "ds-btn-primary" : "ds-btn-secondary";
  const sourceVariant = state.viewMode === "source" ? "ds-btn-primary" : "ds-btn-secondary";
  const renderedBtn = createToolbarActionBtn(t("docspace.r7.previewMdRendered"), renderedVariant, "md-rendered", () => {
    state.viewMode = "rendered";
    rerender();
  });
  const sourceBtn = createToolbarActionBtn(t("docspace.r7.previewMdSource"), sourceVariant, "md-source", () => {
    state.viewMode = "source";
    rerender();
  });
  toolbarSlot.append(renderedBtn, sourceBtn);
}

function triggerCloudSaveText(runtime: TextEditorRuntime): void {
  const { state, options } = runtime;
  if (state.isSaving || state.viewMode !== "edit" || state.isTruncated) return;
  const nextText = runtime.getTextarea()?.value ?? state.currentText;
  state.isSaving = true;
  const saveBtn = runtime.getSaveBtn();
  if (saveBtn) saveBtn.disabled = true;
  const utf8Bytes = new TextEncoder().encode(nextText);
  void options.api
    .saveRawFileContent(options.file.id, utf8Bytes)
    .then((updatedFile) => {
      state.currentText = nextText;
      state.viewMode = state.isMarkdown ? "rendered" : "source";
      showDocSpaceToast(t("docspace.r7.previewTextSaved"), false);
      options.onSaved?.(updatedFile);
      runtime.rerender();
    })
    .catch((saveErr: unknown) => {
      if (saveBtn) saveBtn.disabled = false;
      notifyRequestError(saveErr);
    })
    .finally(() => {
      state.isSaving = false;
    });
}

function appendEditModeSaveButtons(toolbarSlot: HTMLElement, runtime: TextEditorRuntime): HTMLButtonElement {
  const saveBtn = createToolbarActionBtn(t("docspace.r7.previewTextSave"), "ds-btn-primary", "save-text", () => {
    triggerCloudSaveText(runtime);
  });
  const cancelBtn = createToolbarActionBtn(t("docspace.actions.cancel"), "ds-btn-ghost", "cancel-edit", () => {
    if (!runtime.hasUnsavedChanges()) {
      runtime.state.viewMode = runtime.state.isMarkdown ? "rendered" : "source";
      runtime.rerender();
      return;
    }
    void runtime.confirmDiscardChanges().then((confirmed) => {
      if (!confirmed) return;
      runtime.state.viewMode = runtime.state.isMarkdown ? "rendered" : "source";
      runtime.rerender();
    });
  });
  toolbarSlot.append(saveBtn, cancelBtn);
  return saveBtn;
}

function createToolbarActionBtn(
  label: string,
  variantClass: string,
  actionName: string,
  onClick: () => void
): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = `ds-btn ${variantClass} ds-btn-xs`;
  btn.dataset.previewAction = actionName;
  btn.textContent = label;
  btn.addEventListener("click", onClick);
  return btn;
}
