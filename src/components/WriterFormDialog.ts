/**
 * 文字组件通用表单对话框：标题栏、内容区、取消 / 确定按钮。
 * onConfirm 返回 false 时保留对话框（用于输入校验失败），其余情况关闭。
 */

import { t } from "../i18n";

export interface WriterFormDialogOptions {
  title: string;
  body: HTMLElement;
  confirmLabel?: string;
  widthPx?: number;
  /** 不显示“取消 / 确定”，只显示“关闭”（信息类对话框）。 */
  isInfoOnly?: boolean;
  onConfirm?: () => boolean | void;
  onClose?: () => void;
  /** 对话框元素 id；嵌套打开（如在字体对话框中打开颜色对话框）时使用不同的 id，避免关闭外层对话框。 */
  dialogId?: string;
}

const DIALOG_BACKDROP_ID = "wo-writer-form-dialog";
const DEFAULT_DIALOG_WIDTH_PX = 440;

function createDialogButton(labelText: string, isPrimary: boolean): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = isPrimary ? "ribbon-file-menu-btn" : "shell-action-pill";
  btn.textContent = labelText;
  return btn;
}

function buildDialogHeader(titleText: string, onClose: () => void): HTMLElement {
  const header = document.createElement("div");
  header.className = "wo-modal-header";
  header.style.cssText =
    "display:flex;justify-content:space-between;align-items:center;padding:10px 16px;background:var(--ribbon-bg);border-bottom:1px solid var(--ribbon-border);";
  const titleEl = document.createElement("strong");
  titleEl.style.cssText = "font-size:13px;color:var(--text-primary);";
  titleEl.textContent = titleText;
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.setAttribute("aria-label", t("shell.common.close"));
  closeBtn.style.cssText = "border:none;background:transparent;font-size:16px;cursor:pointer;color:var(--text-secondary);";
  closeBtn.textContent = "×";
  closeBtn.addEventListener("click", onClose);
  header.append(titleEl, closeBtn);
  return header;
}

function buildDialogFooter(options: WriterFormDialogOptions, onClose: () => void): HTMLElement {
  const footer = document.createElement("div");
  footer.className = "wo-modal-footer";
  footer.style.cssText = "display:flex;justify-content:flex-end;gap:8px;padding:10px 16px;border-top:1px solid var(--ribbon-border);";
  if (options.isInfoOnly) {
    const okBtn = createDialogButton(t("shell.common.close"), true);
    okBtn.addEventListener("click", onClose);
    footer.appendChild(okBtn);
    return footer;
  }
  const cancelBtn = createDialogButton(t("shell.common.cancel"), false);
  cancelBtn.addEventListener("click", onClose);
  const okBtn = createDialogButton(options.confirmLabel ?? t("shell.common.confirm"), true);
  okBtn.dataset.role = "confirm";
  okBtn.addEventListener("click", () => {
    if (options.onConfirm?.() === false) return;
    onClose();
  });
  footer.append(cancelBtn, okBtn);
  return footer;
}

/** 打开对话框，返回关闭函数。 */
export function openWriterFormDialog(options: WriterFormDialogOptions): () => void {
  const backdropId = options.dialogId ?? DIALOG_BACKDROP_ID;
  document.getElementById(backdropId)?.remove();
  const backdrop = document.createElement("div");
  backdrop.id = backdropId;
  backdrop.className = "wo-modal-backdrop";
  const dialog = document.createElement("div");
  dialog.className = "wo-modal-dialog";
  dialog.setAttribute("role", "dialog");
  dialog.style.width = `${options.widthPx ?? DEFAULT_DIALOG_WIDTH_PX}px`;
  dialog.style.maxWidth = "92vw";
  const closeDialog = (): void => {
    backdrop.remove();
    options.onClose?.();
  };
  options.body.classList.add("wo-modal-body");
  options.body.style.padding = options.body.style.padding || "14px 16px";
  options.body.style.maxHeight = options.body.style.maxHeight || "70vh";
  options.body.style.overflow = options.body.style.overflow || "auto";
  options.body.style.color = options.body.style.color || "var(--text-primary)";
  dialog.append(buildDialogHeader(options.title, closeDialog), options.body, buildDialogFooter(options, closeDialog));
  backdrop.appendChild(dialog);
  backdrop.addEventListener("mousedown", (ev) => {
    if (ev.target === backdrop) closeDialog();
  });
  document.body.appendChild(backdrop);
  return closeDialog;
}

/** 选择一个本地文件（文件选择框），取消时不回调。 */
export function pickLocalFile(acceptPattern: string, onPicked: (file: File) => void): void {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = acceptPattern;
  input.addEventListener("change", () => {
    const picked = input.files?.[0];
    if (picked) onPicked(picked);
  });
  input.click();
}

export function escapeHtmlText(rawText: string): string {
  return rawText.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function formatFileSize(byteCount: number): string {
  const KIB = 1024;
  if (byteCount < KIB) return `${byteCount} B`;
  if (byteCount < KIB * KIB) return `${(byteCount / KIB).toFixed(1)} KB`;
  return `${(byteCount / KIB / KIB).toFixed(1)} MB`;
}
