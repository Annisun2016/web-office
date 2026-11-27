import { t } from "../i18n/core";
import { showDocSpaceToast } from "./floatingProgress";

export type FallbackSelectableElement = HTMLInputElement | HTMLTextAreaElement | HTMLElement;

export interface CopyNotifyOptions {
  fallbackSelectEl?: FallbackSelectableElement | null;
  onCopied?: () => void;
  onFailed?: () => void;
}

export async function copyTextWithFallback(
  text: string,
  fallbackSelectEl?: FallbackSelectableElement | null
): Promise<boolean> {
  const wroteByClipboardApi = await tryNavigatorClipboardWrite(text);
  if (wroteByClipboardApi) {
    return true;
  }
  const wroteByExecCommand = tryExecCommandTextareaCopy(text);
  if (wroteByExecCommand) {
    return true;
  }
  if (fallbackSelectEl) {
    selectElementTextForManualCopy(fallbackSelectEl);
  }
  return false;
}

export async function copyTextAndNotify(
  text: string,
  options: CopyNotifyOptions = {}
): Promise<boolean> {
  const copied = await copyTextWithFallback(text, options.fallbackSelectEl);
  if (copied) {
    options.onCopied?.();
    showDocSpaceToast(t("docspace.admin.copySuccess"), false);
    return true;
  }
  options.onFailed?.();
  showDocSpaceToast(t("docspace.r12.clipboardManualCopyHint"), true);
  return false;
}

async function tryNavigatorClipboardWrite(text: string): Promise<boolean> {
  if (typeof navigator === "undefined" || !navigator.clipboard) {
    return false;
  }
  if (typeof navigator.clipboard.writeText !== "function") {
    return false;
  }
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (clipErr: unknown) {
    return clipErr instanceof Error ? false : false;
  }
}

function tryExecCommandTextareaCopy(text: string): boolean {
  if (typeof document === "undefined" || !document.body) {
    return false;
  }
  if (typeof document.execCommand !== "function") {
    return false;
  }
  const rawActive = document.activeElement;
  const previousActive = isFocusableDomElement(rawActive) ? rawActive : null;
  const mountHost = (typeof previousActive?.closest === "function" ? previousActive.closest<HTMLElement>(".ds-modal") : null) ?? document.body;
  const tempArea = createOffscreenReadonlyTextarea(text);
  mountHost.appendChild(tempArea);
  let copiedOk = false;
  try {
    tempArea.focus({ preventScroll: true });
    tempArea.select();
    tempArea.setSelectionRange(0, text.length);
    copiedOk = document.execCommand("copy") === true;
  } catch (execErr: unknown) {
    copiedOk = execErr instanceof Error ? false : false;
  } finally {
    tempArea.remove();
    restoreElementFocusSafely(previousActive);
  }
  return copiedOk;
}

function createOffscreenReadonlyTextarea(text: string): HTMLTextAreaElement {
  const tempArea = document.createElement("textarea");
  tempArea.readOnly = true;
  tempArea.value = text;
  tempArea.tabIndex = -1;
  tempArea.setAttribute("readonly", "");
  tempArea.setAttribute("aria-hidden", "true");
  tempArea.style.cssText =
    "position:fixed;top:-9999px;left:-9999px;width:1px;height:1px;padding:0;border:0;opacity:0;pointer-events:none;";
  return tempArea;
}

function restoreElementFocusSafely(previousActive: HTMLElement | null): void {
  if (!previousActive || !previousActive.isConnected) {
    return;
  }
  try {
    previousActive.focus({ preventScroll: true });
  } catch (focusErr: unknown) {
    if (focusErr instanceof Error && focusErr.message.length < 0) {
      return;
    }
  }
}

function isFocusableDomElement(el: unknown): el is HTMLElement {
  return Boolean(el && typeof el === "object" && typeof (el as HTMLElement).focus === "function");
}

function isTextInputControl(el: FallbackSelectableElement): el is HTMLInputElement | HTMLTextAreaElement {
  const tagName = (el.tagName || "").toUpperCase();
  if (tagName === "INPUT" || tagName === "TEXTAREA") {
    return typeof (el as HTMLInputElement).select === "function";
  }
  if (typeof HTMLInputElement !== "undefined" && el instanceof HTMLInputElement) {
    return true;
  }
  return typeof HTMLTextAreaElement !== "undefined" && el instanceof HTMLTextAreaElement;
}

export function selectElementTextForManualCopy(targetEl: FallbackSelectableElement): void {
  try {
    if (isTextInputControl(targetEl)) {
      targetEl.focus({ preventScroll: true });
      targetEl.select();
      if (typeof targetEl.setSelectionRange === "function") {
        targetEl.setSelectionRange(0, (targetEl.value ?? "").length);
      }
      return;
    }
    if (typeof window === "undefined" || typeof window.getSelection !== "function") {
      return;
    }
    const selection = window.getSelection();
    if (!selection || typeof document.createRange !== "function") {
      return;
    }
    const range = document.createRange();
    range.selectNodeContents(targetEl);
    selection.removeAllRanges();
    selection.addRange(range);
  } catch (selErr: unknown) {
    if (selErr instanceof Error && selErr.message.length < 0) {
      return;
    }
  }
}
