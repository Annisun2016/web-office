import { isEnglishLocale } from "../i18n";

const ASYNC_MODAL_ROOT_ID = "wo-async-modal-backdrop";

interface AsyncModalElements {
  backdrop: HTMLDivElement;
  dialogBox: HTMLDivElement;
  confirmBtn: HTMLButtonElement;
  cancelBtn: HTMLButtonElement;
}

interface AsyncModalPalette {
  surfaceCss: string;
  inputBgCss: string;
  textCss: string;
  borderCss: string;
  cancelBgCss: string;
}

export function isDarkAsyncModalTheme(): boolean {
  if (typeof document === "undefined") return false;
  const rootEl = document.documentElement;
  if (!rootEl) return false;
  if (rootEl.dataset?.theme === "dark" || rootEl.dataset?.dsTheme === "dark") {
    return true;
  }
  return Boolean(rootEl.classList?.contains("dark"));
}

function resolveAsyncModalPalette(): AsyncModalPalette {
  if (isDarkAsyncModalTheme()) {
    return {
      surfaceCss: "#1e293b",
      inputBgCss: "#0f172a",
      textCss: "#f8fafc",
      borderCss: "#475569",
      cancelBgCss: "#334155"
    };
  }
  return {
    surfaceCss: "#ffffff",
    inputBgCss: "#f8fafc",
    textCss: "#0f172a",
    borderCss: "#cbd5e1",
    cancelBgCss: "#f1f5f9"
  };
}

function buildModalActionButton(
  labelText: string,
  isPrimary: boolean,
  palette: AsyncModalPalette
): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.textContent = labelText;
  btn.style.cssText = isPrimary
    ? "padding:6px 14px;border-radius:6px;border:1px solid #2563eb;background:#2563eb;color:#ffffff;font-size:12.5px;font-weight:500;cursor:pointer;"
    : `padding:6px 14px;border-radius:6px;border:1px solid ${palette.borderCss};background:${palette.cancelBgCss};color:${palette.textCss};font-size:12.5px;cursor:pointer;`;
  return btn;
}

function createAsyncModalShell(message: string, titleText?: string): AsyncModalElements {
  document.getElementById(ASYNC_MODAL_ROOT_ID)?.remove();
  const isEn = isEnglishLocale();
  const palette = resolveAsyncModalPalette();
  const backdrop = Object.assign(document.createElement("div"), { id: ASYNC_MODAL_ROOT_ID });
  backdrop.style.cssText =
    "position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;background:rgba(15,23,42,0.52);padding:16px;box-sizing:border-box;";
  const dialogBox = document.createElement("div");
  dialogBox.setAttribute("role", "dialog");
  dialogBox.setAttribute("aria-modal", "true");
  dialogBox.setAttribute("aria-label", titleText || (isEn ? "Dialog" : "提示"));
  dialogBox.style.cssText =
    `width:min(420px,92vw);background:${palette.surfaceCss};color:${palette.textCss};border:1px solid ${palette.borderCss};border-radius:10px;box-shadow:0 16px 40px rgba(15,23,42,0.32);padding:18px;display:flex;flex-direction:column;gap:12px;font-size:13px;`;
  if (titleText) {
    const headingEl = Object.assign(document.createElement("h4"), { textContent: titleText });
    headingEl.style.cssText = `margin:0;font-size:14px;font-weight:600;color:${palette.textCss};`;
    dialogBox.appendChild(headingEl);
  }
  const msgEl = Object.assign(document.createElement("div"), { textContent: message });
  msgEl.style.cssText = `line-height:1.55;white-space:pre-wrap;word-break:break-word;color:${palette.textCss};`;
  dialogBox.appendChild(msgEl);
  const cancelBtn = buildModalActionButton(isEn ? "Cancel" : "取消", false, palette);
  const confirmBtn = buildModalActionButton(isEn ? "Confirm" : "确定", true, palette);
  backdrop.appendChild(dialogBox);
  return { backdrop, dialogBox, confirmBtn, cancelBtn };
}

function appendModalFooterRow(
  dialogBox: HTMLDivElement,
  cancelBtn: HTMLButtonElement,
  confirmBtn: HTMLButtonElement
): void {
  const footerRow = document.createElement("div");
  footerRow.style.cssText = "display:flex;justify-content:flex-end;gap:8px;margin-top:4px;";
  cancelBtn.dataset.asyncModalAction = "cancel";
  confirmBtn.dataset.asyncModalAction = "confirm";
  footerRow.append(cancelBtn, confirmBtn);
  dialogBox.appendChild(footerRow);
}

function isCancelButtonFocused(ev: KeyboardEvent, cancelBtn: HTMLButtonElement): boolean {
  if (ev.target === cancelBtn) return true;
  return typeof document !== "undefined" && document.activeElement === cancelBtn;
}

function stopModalKeyEvent(ev: KeyboardEvent): void {
  ev.preventDefault();
  if (typeof ev.stopPropagation === "function") {
    ev.stopPropagation();
  }
}

/** 非阻塞异步输入模态对话框。 */
export function promptAsyncModal(
  message: string,
  defaultValue = "",
  titleText?: string
): Promise<string | null> {
  if (typeof document === "undefined" || !document.body) {
    return Promise.resolve(null);
  }
  return new Promise<string | null>((resolve) => {
    const palette = resolveAsyncModalPalette();
    const { backdrop, dialogBox, confirmBtn, cancelBtn } = createAsyncModalShell(message, titleText);
    const inputEl = Object.assign(document.createElement("input"), { type: "text", value: defaultValue });
    inputEl.dataset.asyncModalInput = "1";
    inputEl.style.cssText =
      `width:100%;height:34px;padding:0 10px;box-sizing:border-box;border-radius:6px;border:1px solid ${palette.borderCss};background:${palette.inputBgCss};color:${palette.textCss};font-size:13px;outline:none;`;
    dialogBox.appendChild(inputEl);
    appendModalFooterRow(dialogBox, cancelBtn, confirmBtn);
    let isSettled = false;
    const finishPrompt = (result: string | null): void => {
      if (isSettled) return;
      isSettled = true;
      window.removeEventListener("keydown", onKeyDown, true);
      backdrop.remove();
      resolve(result);
    };
    const onKeyDown = (ev: KeyboardEvent): void => {
      if (ev.key === "Escape") { stopModalKeyEvent(ev); finishPrompt(null); }
      else if (ev.key === "Enter" && !ev.isComposing) {
        stopModalKeyEvent(ev);
        finishPrompt(isCancelButtonFocused(ev, cancelBtn) ? null : inputEl.value);
      }
    };
    cancelBtn.addEventListener("click", () => finishPrompt(null));
    confirmBtn.addEventListener("click", () => finishPrompt(inputEl.value));
    backdrop.addEventListener("click", (ev) => { if (ev.target === backdrop) finishPrompt(null); });
    window.addEventListener("keydown", onKeyDown, true);
    document.body.appendChild(backdrop);
    inputEl.focus();
    inputEl.select();
  });
}

/** 非阻塞异步确认模态对话框。 */
export function confirmAsyncModal(message: string, titleText?: string): Promise<boolean> {
  if (typeof document === "undefined" || !document.body) {
    return Promise.resolve(false);
  }
  return new Promise<boolean>((resolve) => {
    const { backdrop, dialogBox, confirmBtn, cancelBtn } = createAsyncModalShell(message, titleText);
    appendModalFooterRow(dialogBox, cancelBtn, confirmBtn);
    let isSettled = false;
    const finishConfirm = (accepted: boolean): void => {
      if (isSettled) return;
      isSettled = true;
      window.removeEventListener("keydown", onKeyDown, true);
      backdrop.remove();
      resolve(accepted);
    };
    const onKeyDown = (ev: KeyboardEvent): void => {
      if (ev.key === "Escape") { stopModalKeyEvent(ev); finishConfirm(false); }
      else if (ev.key === "Enter" && !ev.isComposing) {
        stopModalKeyEvent(ev);
        finishConfirm(!isCancelButtonFocused(ev, cancelBtn));
      }
    };
    cancelBtn.addEventListener("click", () => finishConfirm(false));
    confirmBtn.addEventListener("click", () => finishConfirm(true));
    backdrop.addEventListener("click", (ev) => { if (ev.target === backdrop) finishConfirm(false); });
    window.addEventListener("keydown", onKeyDown, true);
    document.body.appendChild(backdrop);
    confirmBtn.focus();
  });
}
