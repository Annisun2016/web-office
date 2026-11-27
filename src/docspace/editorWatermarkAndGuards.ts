import { getLocale, t } from "../i18n/core";
import type { WoComponentKind } from "../types/woBundle";
import type { EditorPermissions } from "./types";

export type EditorGranularRoleMode =
  | "full_edit"
  | "comment_only"
  | "review_only"
  | "fill_forms_only"
  | "custom_filter_only"
  | "strict_readonly";

export interface EditorPolicyGuardOptions {
  isCustomFilterMode?: boolean;
  isSubmitOnly?: boolean;
}

export type ForceTrackChangesHook = (pageEl?: HTMLElement, onMutated?: () => void) => void;

const noopForceTrackChangesHook: ForceTrackChangesHook = () => undefined;

let activePolicyGuard: EditorPolicyGuard | null = null;
let activeWatermarkGuard: TamperProofWatermarkGuard | null = null;
let activeReviewMutateHook: (() => void) | null = null;
let activeWriterOverlayCleanupHook: (() => void) | null = null;
let activeForceTrackChangesHook: ForceTrackChangesHook = noopForceTrackChangesHook;
let activeEditorSessionProbe: (() => boolean) | null = null;

export function registerActiveEditorSessionProbe(probe: (() => boolean) | null): void {
  activeEditorSessionProbe = probe;
}

export function hasActiveDocSpaceEditorSession(): boolean {
  return activeEditorSessionProbe ? activeEditorSessionProbe() : activePolicyGuard !== null;
}

export function registerForceTrackChangesHook(hook: ForceTrackChangesHook | null): void {
  activeForceTrackChangesHook = hook ?? noopForceTrackChangesHook;
}

const TRANSIENT_WRITER_OVERLAY_SELECTORS = [
  "#wo-official-ui-context-menu",
  "#wo-official-ui-float-bar",
  "#wo-horz-ruler-guideline",
  "#wo-table-resize-guide-col",
  "#wo-table-resize-guide-row",
  "#wo-doc-object-frame",
  ".wo-ruler-guide-line",
  ".wo-vert-ruler-guide",
  ".wo-table-resize-guide"
].join(", ");

export function registerWriterOverlayCleanupHook(hook: (() => void) | null): void {
  activeWriterOverlayCleanupHook = hook;
}

export function purgeResidualWriterOverlayDom(): void {
  activeWriterOverlayCleanupHook?.();
  if (typeof document === "undefined") return;
  document.querySelectorAll(TRANSIENT_WRITER_OVERLAY_SELECTORS).forEach((nodeEl) => nodeEl.remove());
  const pageEl = document.getElementById("wo-writer-active-page");
  pageEl?.classList.remove("format-painter-active");
}

export function getActiveEditorWatermarkText(): string {
  return activeWatermarkGuard ? activeWatermarkGuard.getWatermarkText() : "";
}

export function setWriterReviewForceMutateHook(hook: (() => void) | null): void {
  activeReviewMutateHook = hook;
}

export function isActiveEditorReadOnly(): boolean {
  return Boolean(activePolicyGuard?.isReadOnly());
}

export function getActiveEditorGranularRole(): EditorGranularRoleMode {
  if (activePolicyGuard) return activePolicyGuard.getRoleMode();
  if (typeof document !== "undefined" && document.body) {
    const domRole = document.body.dataset?.dsRoleMode as EditorGranularRoleMode | undefined;
    if (domRole) return domRole;
    if (typeof document.body.getAttribute === "function" && document.body.getAttribute("data-ds-editor-readonly") === "true") {
      return "strict_readonly";
    }
  }
  return "full_edit";
}

export function isWriterStructureLockedByPolicy(): boolean {
  if (isActiveEditorReadOnly()) return true;
  if (typeof document !== "undefined" && typeof document.body?.getAttribute === "function" && document.body.getAttribute("data-ds-editor-readonly") === "true") {
    return true;
  }
  const roleMode = getActiveEditorGranularRole();
  return (
    roleMode === "strict_readonly" ||
    roleMode === "custom_filter_only" ||
    roleMode === "comment_only" ||
    roleMode === "fill_forms_only"
  );
}

export function isWriterBodyEditLockedByPolicy(isInsideFormField: boolean): boolean {
  if (isActiveEditorReadOnly()) return true;
  if (typeof document !== "undefined" && typeof document.body?.getAttribute === "function" && document.body.getAttribute("data-ds-editor-readonly") === "true") {
    return true;
  }
  const roleMode = getActiveEditorGranularRole();
  if (roleMode === "strict_readonly" || roleMode === "custom_filter_only" || roleMode === "comment_only") {
    return true;
  }
  if (roleMode === "fill_forms_only") {
    return !isInsideFormField;
  }
  return false;
}

export function reassertActiveEditorReadOnlyDomLock(): void {
  activePolicyGuard?.syncDomReadOnlyLock();
}

export function canActiveEditorDownload(): boolean {
  return activePolicyGuard ? activePolicyGuard.canDownload() : true;
}

export function canActiveEditorPrint(): boolean {
  return activePolicyGuard ? activePolicyGuard.canPrint() : true;
}

export function checkActiveEditorCommandAllowed(
  kind: WoComponentKind,
  cmdId: string,
  isPureBrowse: boolean
): { allowed: boolean; toastMessage?: string } {
  if (!activePolicyGuard) return { allowed: true };
  return activePolicyGuard.checkCommandAllowed(kind, cmdId, isPureBrowse);
}

function guardText(i18nKey: string, zhFallback: string, enFallback: string): string {
  const translated = t(i18nKey);
  if (translated && translated !== i18nKey) return translated;
  return getLocale() === "en-US" ? enFallback : zhFallback;
}

export class TamperProofWatermarkGuard {
  private overlayEl: HTMLDivElement | null = null;
  private observer: MutationObserver | null = null;
  private themeObserver: MutationObserver | null = null;
  private isDisposed = false;
  private isPrinting = false;
  private isPrintListenerBound = false;
  private readonly handleBeforePrint = (): void => {
    if (this.isDisposed) return;
    this.isPrinting = true;
    this.ensureWatermarkNode();
  };
  private readonly handleAfterPrint = (): void => {
    if (this.isDisposed) return;
    this.isPrinting = false;
    this.ensureWatermarkNode();
  };

  constructor(private watermarkText: string) {}

  getWatermarkText(): string {
    return this.isDisposed ? "" : this.watermarkText.trim();
  }

  updateWatermarkText(nextText: string): void {
    this.watermarkText = nextText;
    if (!this.watermarkText.trim()) {
      this.clearWatermarkResources();
      return;
    }
    this.mount();
  }

  mount(): void {
    if (!this.watermarkText.trim()) {
      this.clearWatermarkResources();
      return;
    }
    this.isDisposed = false;
    this.isPrinting = false;
    activeWatermarkGuard = this;
    if (typeof window !== "undefined" && !this.isPrintListenerBound) {
      window.addEventListener("beforeprint", this.handleBeforePrint);
      window.addEventListener("afterprint", this.handleAfterPrint);
      this.isPrintListenerBound = true;
    }
    if (typeof document === "undefined") return;
    this.ensureWatermarkNode();
    this.startSelfHealingObserver();
  }

  private clearWatermarkResources(): void {
    if (activeWatermarkGuard === this) {
      activeWatermarkGuard = null;
    }
    if (typeof window !== "undefined" && this.isPrintListenerBound) {
      window.removeEventListener("beforeprint", this.handleBeforePrint);
      window.removeEventListener("afterprint", this.handleAfterPrint);
      this.isPrintListenerBound = false;
    }
    this.observer?.disconnect();
    this.observer = null;
    this.themeObserver?.disconnect();
    this.themeObserver = null;
    if (this.overlayEl) {
      this.overlayEl.remove();
      this.overlayEl = null;
    }
    if (typeof document !== "undefined") {
      document.getElementById("ds-vdr-watermark-overlay")?.remove();
    }
  }

  dispose(): void {
    this.isDisposed = true;
    this.isPrinting = false;
    this.clearWatermarkResources();
  }

  private ensureWatermarkNode(): void {
    if (this.isDisposed || typeof document === "undefined") return;
    const existing = document.getElementById("ds-vdr-watermark-overlay") as HTMLDivElement | null;
    const target = existing ?? document.createElement("div");
    target.id = "ds-vdr-watermark-overlay";
    target.setAttribute("style", buildWatermarkInlineStyle(this.watermarkText, this.isPrinting));
    if (!target.parentElement) {
      document.body.appendChild(target);
    }
    this.overlayEl = target;
  }

  private startSelfHealingObserver(): void {
    if (typeof MutationObserver === "undefined" || typeof document === "undefined") return;
    const checkAndHeal = (): void => {
      if (this.isDisposed) return;
      const node = document.getElementById("ds-vdr-watermark-overlay");
      const expectedStyle = buildWatermarkInlineStyle(this.watermarkText, this.isPrinting);
      if (!node || node.getAttribute("style") !== expectedStyle) {
        this.ensureWatermarkNode();
      }
    };
    this.observer?.disconnect();
    this.observer = new MutationObserver(checkAndHeal);
    this.observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["style", "class", "hidden"]
    });
    this.themeObserver?.disconnect();
    if (document.documentElement) {
      this.themeObserver = new MutationObserver(checkAndHeal);
      this.themeObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["data-ds-theme", "class"]
      });
    }
  }
}

export function isDarkWatermarkThemeActive(): boolean {
  if (typeof document === "undefined") return false;
  const dsTheme = document.documentElement?.dataset?.dsTheme;
  return dsTheme === "dark" || dsTheme === "high-contrast";
}

export function buildWatermarkSvgDataUri(
  text: string,
  isDarkTheme = isDarkWatermarkThemeActive(),
  forcePrintInk = false
): string {
  const safeText = text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
  const fillColor = forcePrintInk
    ? "rgba(30,41,59,0.20)"
    : isDarkTheme
      ? "rgba(226,232,240,0.16)"
      : "rgba(30,41,59,0.14)";
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="380" height="220">` +
    `<text x="20" y="130" fill="${fillColor}" font-size="14" font-family="sans-serif" ` +
    `transform="rotate(-24 180 110)">${safeText}</text></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

function buildWatermarkInlineStyle(text: string, isPrinting = false): string {
  const bgUri = buildWatermarkSvgDataUri(text, isDarkWatermarkThemeActive(), isPrinting);
  return [
    "position:fixed",
    "inset:0",
    "z-index:21000",
    "pointer-events:none",
    "-webkit-print-color-adjust:exact",
    "print-color-adjust:exact",
    "background-repeat:repeat",
    `background-image:url("${bgUri}")`
  ].join(";");
}

function resolveInitialRoleMode(
  permissions: EditorPermissions,
  initialReadOnly: boolean,
  options?: EditorPolicyGuardOptions
): EditorGranularRoleMode {
  if (options?.isCustomFilterMode && !permissions.edit) return "custom_filter_only";
  if (initialReadOnly) return "strict_readonly";
  if (permissions.edit) return "full_edit";
  if (permissions.review) return "review_only";
  if (permissions.fillForms) return "fill_forms_only";
  if (permissions.comment) return "comment_only";
  return "strict_readonly";
}

export class EditorPolicyGuard {
  private roleMode: EditorGranularRoleMode;
  private isCustomFilterMode: boolean;
  private readonly copyBlocker: (ev: ClipboardEvent) => void;
  private readonly keyBlocker: (ev: KeyboardEvent) => void;
  private readonly mutationBlocker: (ev: Event) => void;

  constructor(
    private permissions: EditorPermissions,
    initialReadOnly: boolean,
    private readonly onNotify: (msg: string) => void,
    options?: EditorPolicyGuardOptions
  ) {
    this.isCustomFilterMode = Boolean(options?.isCustomFilterMode);
    this.roleMode = resolveInitialRoleMode(permissions, initialReadOnly, options);
    this.copyBlocker = (ev: ClipboardEvent): void => this.handleCopyOrCut(ev);
    this.keyBlocker = (ev: KeyboardEvent): void => this.handleKeydownGuard(ev);
    this.mutationBlocker = (ev: Event): void => this.handleMutationGuard(ev);
  }

  mount(): void {
    activePolicyGuard = this;
    if (typeof document === "undefined") return;
    document.addEventListener("copy", this.copyBlocker, true);
    document.addEventListener("cut", this.copyBlocker, true);
    document.addEventListener("keydown", this.keyBlocker, true);
    document.addEventListener("beforeinput", this.mutationBlocker, true);
    document.addEventListener("paste", this.mutationBlocker, true);
    document.addEventListener("drop", this.mutationBlocker, true);
    document.addEventListener("compositionstart", this.mutationBlocker, true);
    this.syncDomReadOnlyLock();
  }

  enforceReadOnlyNow(): void {
    this.roleMode = "strict_readonly";
    this.syncDomReadOnlyLock();
  }

  upgradeToEditableNow(nextPermissions: EditorPermissions, isCustomFilterMode = false, isReadOnlyMode = false): void {
    this.applyLivePolicyUpdate(nextPermissions, isReadOnlyMode, isCustomFilterMode);
  }

  applyLivePolicyUpdate(
    nextPermissions: EditorPermissions,
    isReadOnlyMode: boolean,
    isCustomFilterMode = false
  ): void {
    this.permissions = { ...nextPermissions };
    this.isCustomFilterMode = isCustomFilterMode;
    this.roleMode = resolveInitialRoleMode(this.permissions, isReadOnlyMode, { isCustomFilterMode });
    this.syncDomReadOnlyLock();
  }

  enterPendingUpgradeGuardNow(currentPermissions: EditorPermissions, isCustomFilterMode = false): void {
    this.permissions = { ...currentPermissions, edit: false };
    this.isCustomFilterMode = isCustomFilterMode;
    const hasGranularWriteRole = Boolean(
      currentPermissions.review || currentPermissions.fillForms || currentPermissions.comment || isCustomFilterMode
    );
    this.roleMode = hasGranularWriteRole
      ? resolveInitialRoleMode(this.permissions, false, { isCustomFilterMode })
      : "comment_only";
    this.syncDomReadOnlyLock();
  }

  getRoleMode(): EditorGranularRoleMode {
    return this.roleMode;
  }

  isReadOnly(): boolean {
    return this.roleMode === "strict_readonly" || this.roleMode === "custom_filter_only";
  }

  canDownload(): boolean {
    return Boolean(this.permissions.download);
  }

  canPrint(): boolean {
    return Boolean(this.permissions.print && this.permissions.download);
  }

  dispose(): void {
    if (activePolicyGuard === this) {
      activePolicyGuard = null;
    }
    purgeResidualWriterOverlayDom();
    if (typeof document === "undefined") return;
    document.removeEventListener("copy", this.copyBlocker, true);
    document.removeEventListener("cut", this.copyBlocker, true);
    document.removeEventListener("keydown", this.keyBlocker, true);
    document.removeEventListener("beforeinput", this.mutationBlocker, true);
    document.removeEventListener("paste", this.mutationBlocker, true);
    document.removeEventListener("drop", this.mutationBlocker, true);
    document.removeEventListener("compositionstart", this.mutationBlocker, true);
    document.body.removeAttribute("data-ds-editor-readonly");
    delete document.body.dataset.dsRoleMode;
    delete document.body.dataset.dsCustomFilter;
    releaseEditableNodesInWorkspace();
  }

  syncDomReadOnlyLock(): void {
    if (typeof document === "undefined") return;
    document.body.dataset.dsRoleMode = this.roleMode;
    if (this.isCustomFilterMode || this.roleMode === "custom_filter_only") {
      document.body.dataset.dsCustomFilter = "true";
    } else {
      delete document.body.dataset.dsCustomFilter;
    }
    if (this.isReadOnly()) {
      document.body.setAttribute("data-ds-editor-readonly", "true");
    } else {
      document.body.removeAttribute("data-ds-editor-readonly");
    }
    applyRoleDomLocksToWorkspace(this.roleMode);
    const inlineSlot = document.getElementById("ds-inline-collab-slot");
    if (inlineSlot) {
      inlineSlot.dataset.readonly = this.isReadOnly() ? "true" : "false";
    }
  }

  checkCommandAllowed(
    kind: WoComponentKind,
    cmdId: string,
    isPureBrowse: boolean
  ): { allowed: boolean; toastMessage?: string } {
    const normCmd = cmdId.trim().toLowerCase();
    const dlpVerdict = checkDlpCommandGuard(this.permissions, normCmd);
    if (!dlpVerdict.allowed) {
      return dlpVerdict;
    }
    return evaluateGranularCommandRule(this.roleMode, kind, normCmd, isPureBrowse);
  }

  private handleCopyOrCut(ev: ClipboardEvent): void {
    const isCutBlocked = ev.type === "cut" && (this.isReadOnly() || this.roleMode === "comment_only");
    if (!this.permissions.copy || isCutBlocked) {
      ev.preventDefault();
      ev.stopPropagation();
      this.onNotify(t(this.permissions.copy ? "docspace.editor.readOnlyBadge" : "docspace.editor.copyBlockedToast"));
    }
  }

  private blockDlpShortcutIfForbidden(ev: KeyboardEvent): boolean {
    if ((!ev.ctrlKey && !ev.metaKey) || ev.altKey) return false;
    const keyLower = ev.key.toLowerCase();
    if (!ev.shiftKey && keyLower === "p" && !this.canPrint()) {
      ev.preventDefault();
      ev.stopPropagation();
      this.onNotify(t("docspace.editor.copyBlockedToast"));
      return true;
    }
    if (ev.shiftKey && keyLower === "s" && !this.canDownload()) {
      ev.preventDefault();
      ev.stopPropagation();
      this.onNotify(t("docspace.editor.copyBlockedToast"));
      return true;
    }
    return false;
  }

  private handleKeydownGuard(ev: KeyboardEvent): void {
    if (this.blockDlpShortcutIfForbidden(ev)) return;
    const target = ev.target instanceof HTMLElement ? ev.target : null;
    if (!target || isAllowedAuxiliaryInput(target, this.roleMode)) return;
    if (!target.closest("#wo-app-root")) return;
    if (this.roleMode === "fill_forms_only") {
      if (shouldBlockFormFillKeydown(ev, target)) {
        ev.preventDefault();
        ev.stopPropagation();
      }
      return;
    }
    if ((this.isReadOnly() || this.roleMode === "comment_only") && isMutatingKeyboardEvent(ev)) {
      ev.preventDefault();
      ev.stopPropagation();
    }
  }

  private handleMutationGuard(ev: Event): void {
    const target = ev.target instanceof HTMLElement ? ev.target : null;
    if (!target || isAllowedAuxiliaryInput(target, this.roleMode)) return;
    if (!target.closest("#wo-app-root")) return;
    if (this.roleMode === "fill_forms_only") {
      if (shouldBlockFormFillMutation(target)) {
        ev.preventDefault();
        ev.stopPropagation();
      }
      return;
    }
    if (this.isReadOnly() || this.roleMode === "comment_only") {
      ev.preventDefault();
      ev.stopPropagation();
    }
  }
}

function applyRoleDomLocksToWorkspace(roleMode: EditorGranularRoleMode): void {
  const writerPage = document.getElementById("wo-writer-active-page");
  releaseEditableNodesInWorkspace();
  if (roleMode === "strict_readonly" || roleMode === "custom_filter_only") {
    if (writerPage) writerPage.setAttribute("contenteditable", "false");
    lockEditableNodesInWorkspace();
    return;
  }
  if (roleMode === "comment_only") {
    if (writerPage) writerPage.setAttribute("contenteditable", "false");
    lockEditableNodesInWorkspace(".wo-comment-card, #wo-writer-review-rail, [data-wo-comment-editor]");
    return;
  }
  if (roleMode === "fill_forms_only") {
    const formExempt =
      "[data-wo-cc], [data-wo-form-field], [data-pdf-form-field], [data-acroform-field], .wo-pdf-form-control, .wo-typo-input";
    if (writerPage) {
      writerPage.setAttribute("contenteditable", "false");
      lockEditableNodesInWorkspace(formExempt);
      writerPage.querySelectorAll<HTMLElement>("[data-wo-cc]").forEach((ctrlNode) => {
        ctrlNode.setAttribute("contenteditable", "true");
      });
    } else {
      lockEditableNodesInWorkspace(formExempt);
    }
    return;
  }
  if (writerPage) {
    writerPage.setAttribute("contenteditable", "true");
    if (roleMode === "review_only") {
      activeForceTrackChangesHook(writerPage, () => activeReviewMutateHook?.());
    }
  }
}

function isToggleOrSelectControl(ctrlEl: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement): boolean {
  if (ctrlEl.tagName === "SELECT") return true;
  if (ctrlEl instanceof HTMLInputElement) {
    const inputKind = ctrlEl.type.toLowerCase();
    return inputKind === "checkbox" || inputKind === "radio" || inputKind === "button" || inputKind === "reset";
  }
  return false;
}

function lockFormControlsInWorkspace(exemptSelector = ""): void {
  const controls = document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
    "#wo-app-root .wo-workspace-main input, #wo-app-root .wo-workspace-main textarea, #wo-app-root .wo-workspace-main select"
  );
  controls.forEach((ctrlEl) => {
    if (ctrlEl.id === "wo-pdf-find-input" || Boolean(ctrlEl.closest(".wo-find-bar, .writer-find-bar, .et-find-bar"))) {
      return;
    }
    if (exemptSelector && (ctrlEl.matches(exemptSelector) || Boolean(ctrlEl.closest(exemptSelector)))) {
      return;
    }
    if (isToggleOrSelectControl(ctrlEl)) {
      if (!ctrlEl.disabled) {
        ctrlEl.dataset.dsRoDisabledLocked = "1";
        ctrlEl.disabled = true;
      }
      return;
    }
    const textCtrl = ctrlEl as HTMLInputElement | HTMLTextAreaElement;
    if (!textCtrl.readOnly || textCtrl.id === "wo-wpp-notes-input") {
      textCtrl.dataset.dsRoInputLocked = "1";
      textCtrl.readOnly = true;
    }
  });
}

function lockEditableNodesInWorkspace(exemptSelector = ""): void {
  const nodes = document.querySelectorAll<HTMLElement>('#wo-app-root .wo-workspace-main [contenteditable="true"]');
  nodes.forEach((nodeEl) => {
    if (exemptSelector && (nodeEl.matches(exemptSelector) || Boolean(nodeEl.closest(exemptSelector)))) {
      return;
    }
    nodeEl.dataset.dsRoLocked = "1";
    nodeEl.setAttribute("contenteditable", "false");
  });
  lockFormControlsInWorkspace(exemptSelector);
}

function releaseEditableNodesInWorkspace(): void {
  const nodes = document.querySelectorAll<HTMLElement>('#wo-app-root .wo-workspace-main [data-ds-ro-locked="1"]');
  nodes.forEach((nodeEl) => {
    delete nodeEl.dataset.dsRoLocked;
    nodeEl.setAttribute("contenteditable", "true");
  });
  const inputs = document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
    '#wo-app-root .wo-workspace-main [data-ds-ro-input-locked="1"]'
  );
  inputs.forEach((ctrlEl) => {
    delete ctrlEl.dataset.dsRoInputLocked;
    ctrlEl.readOnly = false;
  });
  const disabledControls = document.querySelectorAll<HTMLInputElement | HTMLSelectElement>(
    '#wo-app-root .wo-workspace-main [data-ds-ro-disabled-locked="1"]'
  );
  disabledControls.forEach((ctrlEl) => {
    delete ctrlEl.dataset.dsRoDisabledLocked;
    ctrlEl.disabled = false;
  });
}

function isAllowedAuxiliaryInput(target: HTMLElement, roleMode: EditorGranularRoleMode): boolean {
  if (target.id === "wo-pdf-find-input" || Boolean(target.closest(".wo-find-bar, .writer-find-bar, .et-find-bar"))) {
    return true;
  }
  if (target.classList.contains("wo-typo-hf-field")) {
    return roleMode === "full_edit" || roleMode === "review_only";
  }
  if (target.closest(".wo-modal-dialog, .ds-modal, #wo-pdf-freetext-modal, #wo-pdf-signature-modal")) {
    return true;
  }
  if (roleMode === "comment_only" && target.closest(".wo-comment-card, #wo-writer-review-rail, [data-wo-comment-editor]")) {
    return true;
  }
  if (roleMode === "custom_filter_only" && target.closest(".et-autofilter-btn, .wo-popup-menu")) {
    return true;
  }
  if (roleMode === "fill_forms_only" && target.closest("[data-pdf-form-field], [data-acroform-field], .wo-pdf-form-control")) {
    return true;
  }
  return false;
}

function shouldBlockFormFillKeydown(ev: KeyboardEvent, target: HTMLElement): boolean {
  if (target.classList.contains("wo-typo-hf-field")) return isMutatingKeyboardEvent(ev);
  if (target.classList.contains("wo-typo-input")) return false;
  const writerPage = document.getElementById("wo-writer-active-page");
  if (!writerPage || !writerPage.contains(target)) return false;
  const ctrlEl = target.closest<HTMLElement>("[data-wo-cc], [data-wo-form-field]");
  if (!ctrlEl) return isMutatingKeyboardEvent(ev);
  if (ev.key === "Enter") return true;
  if (ev.key !== "Backspace" && ev.key !== "Delete") return false;
  const sel = typeof window !== "undefined" ? window.getSelection() : null;
  if (!sel || sel.rangeCount === 0) return false;
  const range = sel.getRangeAt(0);
  if (!ctrlEl.contains(range.startContainer) || !ctrlEl.contains(range.endContainer)) return true;
  const rawText = ctrlEl.textContent ?? "";
  if (rawText.length === 0) return true;
  if (!range.collapsed && range.toString().length >= rawText.length) {
    ctrlEl.textContent = "";
    return true;
  }
  return false;
}

function shouldBlockFormFillMutation(target: HTMLElement): boolean {
  if (target.classList.contains("wo-typo-hf-field")) return true;
  if (target.classList.contains("wo-typo-input")) return false;
  const writerPage = document.getElementById("wo-writer-active-page");
  if (!writerPage || !writerPage.contains(target)) return false;
  return !target.closest("[data-wo-cc], [data-wo-form-field]");
}

function isMutatingKeyboardEvent(ev: KeyboardEvent): boolean {
  if (ev.key === "Backspace" || ev.key === "Delete" || ev.key === "Enter" || ev.key === "Tab" || ev.key === "Process") {
    return true;
  }
  if ((ev.ctrlKey || ev.metaKey) && ["v", "x", "b", "i", "u", "z", "y", "h"].includes(ev.key.toLowerCase())) {
    return true;
  }
  return !ev.ctrlKey && !ev.metaKey && !ev.altKey && ev.key.length === 1;
}

function isCommentCommandAllowed(kind: WoComponentKind, normCmd: string): boolean {
  if (normCmd.includes("comment") || normCmd.includes("noteborder")) {
    return !normCmd.includes("clearall") && !normCmd.includes("deleteall") && normCmd !== "delpresentationmark";
  }
  if (kind === "wpp") {
    return normCmd === "show tags" || normCmd === "show advanced tags";
  }
  if (kind === "pdf") {
    if (normCmd.includes("postil_export") || normCmd.includes("exportcomments")) {
      return canActiveEditorDownload();
    }
    return ["highlight", "underline", "strikeout", "postil_hideall"].some((kw) => normCmd.includes(kw));
  }
  return false;
}

function isReviewerBlockedCommand(normCmd: string): boolean {
  if (
    normCmd === "trackchanges" ||
    normCmd === "trackchangesinreviewtab" ||
    normCmd === "sp_trackchanges" ||
    normCmd === "locktrackchanges" ||
    normCmd === "rbtrackchangestoolbar"
  ) {
    return true;
  }
  return (
    normCmd.includes("acceptchange") ||
    normCmd.includes("acceptall") ||
    normCmd.includes("reviewaccept") ||
    normCmd.includes("rejectrevision") ||
    normCmd.includes("rejectall") ||
    normCmd.includes("reviewreject")
  );
}

function isWriterFormLayoutDestructiveCmd(normCmd: string): boolean {
  const blockedTokens = [
    "contentcontrol", "insertbreak", "pagebreak", "sectionbreak", "margins", "pagesize",
    "orientation", "columns", "deletetable", "deleterows", "deletecolumns", "watermark",
    "pagecolor", "pageborders", "protect", "themegallery", "clearformatting",
    "inserttable", "insertpicture", "insertshape", "textbox", "wordart",
    "header", "footer", "pagenumber", "dropcap", "equation",
    "footnote", "endnote", "style", "formatpainter", "cut"
  ];
  return blockedTokens.some((tok) => normCmd.includes(tok));
}

function isEtFormStructureDestructiveCmd(normCmd: string): boolean {
  const blockedTokens = [
    "insertrow", "insertcol", "deleterow", "deletecol", "deletecmdrow", "deletecmdcolumn",
    "insertsheet", "deletesheet", "renamesheet", "movesheet", "copysheet", "sheetrename",
    "mergecenter", "rbmerge", "unmerge", "mergesame", "mergecontent",
    "inserttable", "pivottable", "protectsheet", "protectbook",
    "texttocolumns", "removeblankrows", "removeduplicates", "consolidate", "subtotal",
    "rowsheight", "columnwidth", "autofitselection", "autofitcolwidth", "autofitinpop",
    "hiderow", "unhiderow", "hidecolumn", "unhidecolumn"
  ];
  return blockedTokens.some((tok) => normCmd.includes(tok));
}

function isPdfFormStructureDestructiveCmd(normCmd: string): boolean {
  const blockedTokens = [
    "deletepage", "removepage", "importblankpages", "insertpage", "extractpage", "pageextract",
    "replacepage", "splitpage", "pagesplit", "splitpdf", "pdfsplit", "mergeorsplitpage", "mergepage", "pagemerge", "mergepdf",
    "clockwise", "counterclockwise", "rotatepage",
    "pagecrop", "clippage", "crop", "pdfeditpicclip", "pdfeditdeleteimagemenu",
    "formedit_addformfield", "formedit_delete", "tabletab_addtable", "tableedit", "compress",
    "postil_clearall", "postil_import", "deleteallcomments", "clearallcomments", "deletecomment",
    "graffiti", "inkdraw", "highlight", "underline", "strikeout", "stamp", "noteborder", "insertpath", "path_",
    "bookmark", "comment", "reviews_", "ct_instructbox", "textcommentbox"
  ];
  return blockedTokens.some((tok) => normCmd.includes(tok));
}

function isFormFillDestructiveCommand(kind: WoComponentKind, normCmd: string): boolean {
  if (kind === "writer") return isWriterFormLayoutDestructiveCmd(normCmd);
  if (kind === "et") return isEtFormStructureDestructiveCmd(normCmd);
  if (kind === "pdf") return isPdfFormStructureDestructiveCmd(normCmd);
  return false;
}

function checkDlpCommandGuard(
  permissions: EditorPermissions,
  normCmd: string
): { allowed: boolean; toastMessage?: string } {
  const isPrintCmd =
    normCmd === "print" ||
    normCmd === "fileprint" ||
    normCmd === "printpreview" ||
    normCmd === "fileprintpreview";
  if (isPrintCmd && !(permissions.print && permissions.download)) {
    return { allowed: false, toastMessage: t("docspace.editor.copyBlockedToast") };
  }
  const isExportOrSaveAsCmd =
    normCmd === "saveas" ||
    normCmd === "filesaveas" ||
    normCmd === "download" ||
    normCmd.startsWith("export") ||
    normCmd.includes("exportpdf");
  if (isExportOrSaveAsCmd && !permissions.download) {
    return { allowed: false, toastMessage: t("docspace.editor.copyBlockedToast") };
  }
  if ((normCmd === "copy" || normCmd === "cut") && !permissions.copy) {
    return { allowed: false, toastMessage: t("docspace.editor.copyBlockedToast") };
  }
  return { allowed: true };
}

function evaluateGranularCommandRule(
  roleMode: EditorGranularRoleMode,
  kind: WoComponentKind,
  normCmd: string,
  isPureBrowse: boolean
): { allowed: boolean; toastMessage?: string } {
  if (roleMode === "full_edit") return { allowed: true };
  if (isPureBrowse) return { allowed: true };
  if (roleMode === "strict_readonly") {
    return { allowed: false, toastMessage: t("docspace.editor.readOnlyBadge") };
  }
  if (roleMode === "custom_filter_only") {
    const isFilterCmd = kind === "et" && (normCmd.includes("autofilter") || normCmd === "rshowall" || normCmd === "clearfilter" || normCmd === "filter");
    if (isFilterCmd) return { allowed: true };
    return {
      allowed: false,
      toastMessage: guardText("docspace.editor.customFilterGuardToast", "当前为自定义筛选模式，仅允许调整表格列筛选器", "Custom filter mode: only column filters can be adjusted")
    };
  }
  if (roleMode === "comment_only") {
    if (isCommentCommandAllowed(kind, normCmd)) return { allowed: true };
    return {
      allowed: false,
      toastMessage: guardText("docspace.editor.commentOnlyGuardToast", "当前为仅评论权限，仅可添加与查看批注", "Comment-only access: only comments and annotations are allowed")
    };
  }
  if (roleMode === "review_only") {
    if (isReviewerBlockedCommand(normCmd)) {
      return {
        allowed: false,
        toastMessage: guardText("docspace.editor.reviewGuardToast", "当前为审阅权限，强制保留修订记录且不可关闭或接受/拒绝修订", "Review-only access: Track Changes is enforced and revisions cannot be accepted or rejected")
      };
    }
    return { allowed: true };
  }
  if (isFormFillDestructiveCommand(kind, normCmd)) {
    return {
      allowed: false,
      toastMessage: guardText("docspace.editor.fillFormsGuardToast", "当前为表单填写模式，仅允许在表单控件内填写内容", "Form-filling mode: only form fields can be filled")
    };
  }
  return { allowed: true };
}
