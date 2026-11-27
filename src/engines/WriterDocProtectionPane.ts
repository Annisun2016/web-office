/**
 * 右侧「限制编辑（TpDocProtectionWidget）」停靠任务窗格与文档写保护门卫（B2-R4）：
 * - 支持格式限制 + 只读 / 修订 / 批注 / 填写窗体 4 类编辑限制
 * - 支持密码启停对话框（#wo-start-protection-dialog / #wo-stop-protection-dialog）
 * - 提供命令入口与页面视图键盘输入层的写保护统一判定
 */

import { showCommandExecutionToast, showNativeDialogModal } from "../components/RibbonPopupMenu";
import { openWriterFormDialog } from "../components/WriterFormDialog";
import { t } from "../i18n";

export type DocProtectionMode = "readOnly" | "trackedChanges" | "comments" | "fillingForms";

export interface DocProtectionSnapshot {
  isEnforced: boolean;
  isFormattingLimited: boolean;
  isEditingLimited: boolean;
  mode: DocProtectionMode;
  hasPassword: boolean;
}

export interface DocProtectionFullState {
  isEnforced: boolean;
  isFormatLimited: boolean;
  isEditLimited: boolean;
  mode: DocProtectionMode;
  password: string;
}

export interface ImportedDocProtectionSpec {
  edit?: string;
  enforcement?: boolean;
  isFormatLimited?: boolean;
  isEditLimited?: boolean;
  password?: string;
}

const PROTECTION_PANE_ID = "wo-doc-protection-pane";
const ALWAYS_ALLOWED_CMD_KEYWORDS = [
  "zoom", "view", "print", "ruler", "gridline", "fullscreen", "composeassist",
  "protecteyes", "find", "goto", "wordcount", "speech", "tts", "restrictediting",
  "docmap", "taskpane", "outline", "copy"
] as const;

let isProtectionEnforced = false;
let isFormatLimited = false;
let isEditLimited = true;
let activeMode: DocProtectionMode = "readOnly";
let protectionPassword = "";

export function getDocProtectionSnapshot(): DocProtectionSnapshot {
  return {
    isEnforced: isProtectionEnforced,
    isFormattingLimited: isFormatLimited,
    isEditingLimited: isEditLimited,
    mode: activeMode,
    hasPassword: protectionPassword.length > 0
  };
}

export function getDocProtectionFullState(): DocProtectionFullState {
  return {
    isEnforced: isProtectionEnforced,
    isFormatLimited,
    isEditLimited,
    mode: activeMode,
    password: protectionPassword
  };
}

/** 将当前保护状态同步应用到激活页面元素。 */
export function applyProtectionToPage(pageEl?: HTMLElement | null): void {
  if (!pageEl) return;
  if (isProtectionEnforced) {
    pageEl.dataset.woProtectedMode = activeMode;
    const shouldLockDom = isEditLimited && (activeMode === "readOnly" || activeMode === "comments");
    pageEl.contentEditable = shouldLockDom ? "false" : "true";
    return;
  }
  if (pageEl.dataset.woProtectedMode !== undefined) {
    delete pageEl.dataset.woProtectedMode;
  }
  pageEl.contentEditable = "true";
}

/** 供单测重置或标签页切换初始化保护状态。 */
export function resetDocProtectionState(pageEl?: HTMLElement | null): void {
  isProtectionEnforced = false;
  isFormatLimited = false;
  isEditLimited = true;
  activeMode = "readOnly";
  protectionPassword = "";
  applyProtectionToPage(pageEl);
}

/** 从导入的 .docx 保护配置或标签页内存快照恢复保护状态并同步到页面 DOM。 */
export function restoreDocProtectionFromImported(
  prot: ImportedDocProtectionSpec | undefined,
  pageEl?: HTMLElement | null
): void {
  const hasExplicitLimits = prot?.isFormatLimited !== undefined || prot?.isEditLimited !== undefined;
  if (!prot || prot.enforcement === false || (!hasExplicitLimits && (!prot.edit || prot.edit === "none"))) {
    resetDocProtectionState(pageEl);
    return;
  }
  const mappedMode: DocProtectionMode =
    prot.edit === "forms" || prot.edit === "fillingForms"
      ? "fillingForms"
      : prot.edit === "comments" || prot.edit === "trackedChanges" || prot.edit === "readOnly"
        ? prot.edit
        : "readOnly";
  isProtectionEnforced = true;
  isFormatLimited = hasExplicitLimits ? Boolean(prot.isFormatLimited) : false;
  isEditLimited = hasExplicitLimits ? (prot.isEditLimited ?? true) : true;
  activeMode = mappedMode;
  protectionPassword = prot.password ?? "";
  applyProtectionToPage(pageEl);
}

export function getProtectionModeLabel(mode: DocProtectionMode): string {
  if (mode === "trackedChanges") return t("writer.protectionPane.modeTrackedChanges");
  if (mode === "comments") return t("writer.protectionPane.modeComments");
  if (mode === "fillingForms") return t("writer.protectionPane.modeFillingForms");
  return t("writer.protectionPane.modeReadOnly");
}

/** 纯函数：判断页面视图键盘编辑行为是否被当前保护模式禁止。 */
export function isEditActionBlockedByProtection(
  snap: DocProtectionSnapshot,
  isInsideFormControl = false
): boolean {
  if (!snap.isEnforced || !snap.isEditingLimited) return false;
  if (snap.mode === "trackedChanges") return false;
  if (snap.mode === "fillingForms") return !isInsideFormControl;
  return true;
}

/** 检查功能区/快捷键命令在当前保护状态下是否允许执行；被拒时弹出提示并返回 false。 */
export function isCommandAllowedUnderProtection(cmdId: string): boolean {
  if (!isProtectionEnforced) return true;
  const norm = cmdId.toLowerCase();
  if (ALWAYS_ALLOWED_CMD_KEYWORDS.some((kw) => norm.includes(kw))) return true;
  if (isEditLimited && activeMode === "comments" && norm.includes("comment")) return true;
  if (isEditLimited && activeMode === "trackedChanges") {
    const isToggleOffOrResolve =
      norm.includes("trackchanges") || norm.includes("accept") || norm.includes("reject");
    if (isToggleOffOrResolve) {
      showCommandExecutionToast(t("writer.protectionPane.blockedToast", { mode: getProtectionModeLabel(activeMode) }));
      return false;
    }
    if (!isFormatLimited) return true;
  }
  if (!isEditLimited && isFormatLimited) {
    const isStyleCmd =
      norm.includes("bold") ||
      norm.includes("italic") ||
      norm.includes("underline") ||
      norm.includes("strike") ||
      norm.includes("subscript") ||
      norm.includes("superscript") ||
      norm.includes("font") ||
      norm.includes("color") ||
      norm.includes("style");
    if (!isStyleCmd) return true;
  }
  showCommandExecutionToast(t("writer.protectionPane.blockedToast", { mode: getProtectionModeLabel(activeMode) }));
  return false;
}

function makePwdFieldRow(labelText: string, inputEl: HTMLInputElement): HTMLDivElement {
  const row = document.createElement("div");
  row.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;";
  row.append(Object.assign(document.createElement("span"), { textContent: labelText }), inputEl);
  return row;
}

function openStartProtectionPasswordDialog(onConfirmedStart: (pwd: string) => void): void {
  const pwd1 = Object.assign(document.createElement("input"), { type: "password", value: "" });
  pwd1.dataset.objectName = "edPassword1";
  pwd1.style.cssText = "width:170px;height:26px;border:1px solid #cbd5e1;border-radius:4px;padding:0 6px;";
  const pwd2 = Object.assign(document.createElement("input"), { type: "password", value: "" });
  pwd2.dataset.objectName = "edPassword2";
  pwd2.style.cssText = pwd1.style.cssText;
  const body = document.createElement("div");
  body.dataset.objectName = "DlgStartProtection";
  body.style.cssText = "display:flex;flex-direction:column;gap:8px;";
  body.append(makePwdFieldRow(t("writer.protectionPane.pwdLabel"), pwd1), makePwdFieldRow(t("writer.protectionPane.pwdConfirmLabel"), pwd2));
  openWriterFormDialog({
    title: t("writer.protectionPane.startPwdTitle"),
    dialogId: "wo-start-protection-dialog",
    widthPx: 350,
    body,
    onConfirm: () => {
      if (pwd1.value !== pwd2.value) {
        showNativeDialogModal(t("writer.protectionPane.startPwdTitle"), `<p>${t("writer.protectionPane.pwdMismatchError")}</p>`);
        return false;
      }
      onConfirmedStart(pwd1.value);
      return true;
    }
  });
}

function openStopProtectionPasswordDialog(expectedPwd: string, onStopped: () => void): void {
  if (!expectedPwd) {
    onStopped();
    return;
  }
  const pwdInput = Object.assign(document.createElement("input"), { type: "password", value: "" });
  pwdInput.dataset.objectName = "edUnlockPassword";
  pwdInput.style.cssText = "width:180px;height:26px;border:1px solid #cbd5e1;border-radius:4px;padding:0 6px;";
  const body = document.createElement("div");
  body.dataset.objectName = "DlgUnprotectDocument";
  body.appendChild(makePwdFieldRow(t("writer.protectionPane.enterPwdLabel"), pwdInput));
  openWriterFormDialog({
    title: t("writer.protectionPane.stopPwdTitle"),
    dialogId: "wo-stop-protection-dialog",
    widthPx: 330,
    body,
    onConfirm: () => {
      if (pwdInput.value !== expectedPwd) {
        showNativeDialogModal(t("writer.protectionPane.stopPwdTitle"), `<p>${t("writer.protectionPane.wrongPwdError")}</p>`);
        return false;
      }
      onStopped();
      return true;
    }
  });
}

function buildProtectionPaneBody(
  pageEl: HTMLElement,
  onForceTrackChanges: () => void,
  onStateChanged: () => void
): HTMLElement {
  const wrap = document.createElement("div");
  wrap.style.cssText = "padding:12px;display:flex;flex-direction:column;gap:12px;font-size:12px;color:var(--text-primary);";
  const fmtChk = Object.assign(document.createElement("input"), { type: "checkbox", checked: isFormatLimited, disabled: isProtectionEnforced });
  fmtChk.dataset.objectName = "chkLimitFormatting";
  const editChk = Object.assign(document.createElement("input"), { type: "checkbox", checked: isEditLimited, disabled: isProtectionEnforced });
  editChk.dataset.objectName = "chkAllowOnlyEditing";
  const modeSel = createProtectionModeSelect();

  fmtChk.addEventListener("change", () => { isFormatLimited = fmtChk.checked; });
  editChk.addEventListener("change", () => { isEditLimited = editChk.checked; modeSel.disabled = !editChk.checked || isProtectionEnforced; });
  modeSel.addEventListener("change", () => { activeMode = modeSel.value as DocProtectionMode; });

  const sec1 = document.createElement("div");
  const lbl1 = document.createElement("label"); lbl1.append(fmtChk, " ", t("writer.protectionPane.limitFormattingChk"));
  sec1.append(Object.assign(document.createElement("strong"), { textContent: t("writer.protectionPane.sec1Title") }), document.createElement("br"), lbl1);
  const sec2 = document.createElement("div");
  sec2.style.cssText = "display:flex;flex-direction:column;gap:6px;";
  const lbl2 = document.createElement("label"); lbl2.append(editChk, " ", t("writer.protectionPane.allowOnlyChk"));
  sec2.append(Object.assign(document.createElement("strong"), { textContent: t("writer.protectionPane.sec2Title") }), lbl2, modeSel);
  const actionBtn = createEnforceOrStopButton(pageEl, onForceTrackChanges, onStateChanged);
  wrap.append(sec1, sec2, Object.assign(document.createElement("strong"), { textContent: t("writer.protectionPane.sec3Title") }), actionBtn);
  return wrap;
}

function createProtectionModeSelect(): HTMLSelectElement {
  const modeSel = document.createElement("select");
  modeSel.dataset.objectName = "cbEditingMode";
  modeSel.disabled = !isEditLimited || isProtectionEnforced;
  modeSel.style.cssText = "width:100%;height:28px;border:1px solid var(--ribbon-border);border-radius:4px;font-size:12px;";
  const opts: ReadonlyArray<readonly [DocProtectionMode, string]> = [
    ["readOnly", t("writer.protectionPane.modeReadOnly")],
    ["trackedChanges", t("writer.protectionPane.modeTrackedChanges")],
    ["comments", t("writer.protectionPane.modeComments")],
    ["fillingForms", t("writer.protectionPane.modeFillingForms")]
  ];
  for (const [val, txt] of opts) {
    modeSel.appendChild(Object.assign(document.createElement("option"), { value: val, textContent: txt, selected: val === activeMode }));
  }
  return modeSel;
}

function createEnforceOrStopButton(
  pageEl: HTMLElement,
  onForceTrackChanges: () => void,
  onStateChanged: () => void
): HTMLButtonElement {
  const btn = Object.assign(document.createElement("button"), {
    type: "button",
    className: "ribbon-file-menu-btn",
    textContent: isProtectionEnforced ? t("writer.protectionPane.stopProtectionBtn") : t("writer.protectionPane.startEnforcingBtn")
  });
  btn.dataset.objectName = isProtectionEnforced ? "pbStopProtection" : "pbStartEnforcing";
  btn.addEventListener("click", () => {
    if (!isProtectionEnforced) {
      openStartProtectionPasswordDialog((pwd) => {
        isProtectionEnforced = true;
        protectionPassword = pwd;
        applyProtectionToPage(pageEl);
        if (isEditLimited && activeMode === "trackedChanges") onForceTrackChanges();
        renderProtectionPane(pageEl, onForceTrackChanges, onStateChanged);
        onStateChanged();
        showCommandExecutionToast(t("writer.protectionPane.startedToast", { mode: getProtectionModeLabel(activeMode) }));
      });
    } else {
      openStopProtectionPasswordDialog(protectionPassword, () => {
        isProtectionEnforced = false;
        protectionPassword = "";
        applyProtectionToPage(pageEl);
        renderProtectionPane(pageEl, onForceTrackChanges, onStateChanged);
        onStateChanged();
        showCommandExecutionToast(t("writer.protectionPane.stoppedToast"));
      });
    }
  });
  return btn;
}

function renderProtectionPane(
  pageEl: HTMLElement,
  onForceTrackChanges: () => void,
  onStateChanged: () => void
): void {
  document.getElementById(PROTECTION_PANE_ID)?.remove();
  const outerHost = pageEl.parentElement?.parentElement;
  if (!outerHost) return;
  const pane = document.createElement("aside");
  pane.id = PROTECTION_PANE_ID;
  pane.dataset.objectName = "TpDocProtectionWidget";
  pane.dataset.woFindIgnore = "1";
  pane.style.cssText = "width:276px;min-width:260px;display:flex;flex-direction:column;z-index:14;";
  const header = document.createElement("div");
  header.className = "wo-protection-pane-header";
  const closeBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: "×" });
  closeBtn.addEventListener("click", () => pane.remove());
  header.append(Object.assign(document.createElement("strong"), { textContent: t("writer.protectionPane.paneTitle") }), closeBtn);
  pane.append(header, buildProtectionPaneBody(pageEl, onForceTrackChanges, onStateChanged));
  outerHost.appendChild(pane);
}

/** 切换右侧「限制编辑（TpDocProtectionWidget）」任务窗格显隐。 */
export function toggleDocProtectionTaskPane(
  pageEl: HTMLElement,
  onForceTrackChanges: () => void,
  onStateChanged: () => void
): void {
  const existing = document.getElementById(PROTECTION_PANE_ID);
  if (existing) {
    existing.remove();
    return;
  }
  renderProtectionPane(pageEl, onForceTrackChanges, onStateChanged);
}
