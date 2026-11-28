import { LwwSheetCellCrdtMap, RemoteCursorPresenceTracker } from "../engines/RealtimeCrdtCollabEngine";
import { getLocale, onLocaleChange, t } from "../i18n/core";
import { openSingleInputModal } from "./adminModals";
import { closeWorkspaceAiChatDrawer, openAiChatDrawer } from "./aiChatDrawer";
import { DocSpaceApiError, type DocSpaceApiClient } from "./apiClient";
import { ctxItem, openPopoverMenuForAnchor, type ContextMenuEntry } from "./contextMenuEngine";
import {
  formatVdrRoleStateLabel,
  openEditorPluginSandboxModal,
  openEditorSharingModal,
  openEditorVersionHistoryModal,
  openResetSubmittedFormConfirmModal,
  openShareFormFourGridModal,
  openVdrRoleWorkflowModal,
  submitFormAndShowCompletedView,
  type VdrRoleStateDto
} from "./editorDialogsAndForms";
import { EditorPolicyGuard, TamperProofWatermarkGuard } from "./editorWatermarkAndGuards";
import { openFolderPickerModal } from "./fileDialogs";
import { notifyRequestError } from "./floatingProgress";
import { installModalFocusTrap } from "./focusTrapHelper";
import type { MountedPluginDto } from "./pluginsAndStoragesMount";
import { fetchPublicGovernance, getCachedPortalGovernanceFlags } from "./portalGovernanceViews";
import { triggerSafeBlobDownload } from "./safeBlobDownload";
import type { EditorOpenConfig, EditorPermissions, FileEntry, UserProfile } from "./types";
import { createActionSvgIcon } from "./uiIcons";
import { openDocSpaceWorkspace } from "./workspaceApp";
import {
  DocSpaceCollabSocket,
  type CollabAuthCredentials,
  type CollabPeerInfo,
  type CollabSocketMessage
} from "./wsClient";

export interface EditorHostKernelBridge {
  openFileBytesInKernel: (file: FileEntry, bytes: Uint8Array, isReadOnly: boolean) => Promise<void>;
  reloadFileBytesInPlace?: (file: FileEntry, bytes: Uint8Array) => Promise<void>;
  exportActiveDocumentBase64: () => Promise<string>;
  collectFormFieldsSnapshot?: () => Record<string, string>;
  collectFormSubmissionSnapshot?: () => { fields: Record<string, string>; fieldOrder: string[] };
  hasMeaningfulChanges?: () => boolean;
  hasLocalUserEdits?: () => boolean;
  hasPendingLocalBroadcast?: () => boolean;
  flushPendingSave?: () => void;
  validateFormBeforeSubmit?: () => { valid: boolean; reason?: string };
  saveSubmitModeFormDraft?: (fileId: string, scopeKey: string) => void;
  restoreSubmitModeFormDraft?: (fileId: string, scopeKey: string) => boolean;
  clearSubmitModeFormDraft?: (fileId: string, scopeKey: string) => void;
  resetFormToInitialCleanState?: () => Promise<void> | void;
  onEditableModeChanged?: (isReadOnly: boolean) => void;
  markBaselineSaved?: () => void;
  clearPendingAutosave?: () => void;
  updateBoundTabTitle?: (nextTitle: string) => void;
  applyRemoteDeltaToKernel: (opKind: string, payload: Record<string, unknown>) => void;
  closeBoundHostTab: () => void;
  showToast: (message: string) => void;
}

export interface EditorSessionOptions {
  previewVersionNumber?: number;
  canEditFile?: boolean;
}

type ExtendedEditorOpenConfig = EditorOpenConfig & {
  folderId?: string;
  canCreateInFolder?: boolean;
  isSubmitOnly?: boolean;
  editorReadTicket?: string;
};

type ExtendedCollabSocket = DocSpaceCollabSocket & {
  setBaseVersion?: (ver: number) => void;
  setOnConnectionStateChange?: (listener: ((state: "connected" | "reconnecting" | "offline") => void) | undefined) => void;
};

type CollabConnectionStatus = "online" | "reconnecting" | "offline";
type HistoricalPreviewLauncher = (api: DocSpaceApiClient, file: FileEntry, versionNumber: number) => Promise<void>;
type ExitHistoricalPreviewHandler = (api: DocSpaceApiClient, file: FileEntry) => Promise<void>;

let historicalPreviewLauncher: HistoricalPreviewLauncher | null = null;
let exitHistoricalPreviewHandler: ExitHistoricalPreviewHandler | null = null;

export function registerHistoricalPreviewLauncher(launcher: HistoricalPreviewLauncher): void {
  historicalPreviewLauncher = launcher;
}

export function registerExitHistoricalPreviewHandler(handler: ExitHistoricalPreviewHandler): void {
  exitHistoricalPreviewHandler = handler;
}

export async function openHistoricalVersionPreview(
  api: DocSpaceApiClient,
  file: FileEntry,
  versionNumber: number
): Promise<void> {
  if (!historicalPreviewLauncher) return;
  await historicalPreviewLauncher(api, file, versionNumber);
}

const CALLBACK_MUST_SAVE = 2;
const CALLBACK_FORCESAVE = 6;
const COLLAB_DOWNGRADE_DEBOUNCE_MS = 500;
const FATAL_COLLAB_CLOSE_CODES = new Set([4001, 4003, 4004]);
const MAX_COLLAB_BACKOFF_MS = 30000;
const BASE_COLLAB_BACKOFF_MS = 1000;

export function computeCollabBackoffDelayMs(attempt: number, jitterRatio = Math.random()): number {
  const safeAttempt = Math.max(0, Math.min(10, Math.floor(attempt)));
  const expMs = Math.min(MAX_COLLAB_BACKOFF_MS, BASE_COLLAB_BACKOFF_MS * Math.pow(2, safeAttempt));
  const clampedRatio = Math.max(0, Math.min(1, jitterRatio));
  const jitterMs = Math.floor(clampedRatio * Math.min(1000, expMs * 0.25));
  return expMs + jitterMs;
}

export function isFatalCollabErrorReason(rawReason = "", closeCode?: number): boolean {
  if (closeCode !== undefined && FATAL_COLLAB_CLOSE_CODES.has(closeCode)) return true;
  const lower = rawReason.trim().toLowerCase();
  if (!lower) return true;
  return (
    lower.includes("401") ||
    lower.includes("403") ||
    lower.includes("404") ||
    lower.includes("unauthoriz") ||
    lower.includes("forbid") ||
    lower.includes("denied") ||
    lower.includes("not found") ||
    lower.includes("deleted") ||
    lower.includes("revoked") ||
    lower.includes("expired") ||
    lower.includes("invalid") ||
    lower.includes("no access") ||
    lower.includes("无权") ||
    lower.includes("不存在") ||
    lower.includes("删除") ||
    lower.includes("失效")
  );
}

export function isSingleFileSdkEmbedMode(rawSearch?: string): boolean {
  const searchStr = rawSearch ?? (typeof window !== "undefined" ? window.location.search : "");
  if (!searchStr) return false;
  const params = new URLSearchParams(searchStr.startsWith("?") ? searchStr : `?${searchStr}`);
  const sdkMode = (params.get("sdkMode") ?? "").trim().toLowerCase();
  if (sdkMode === "editor" || sdkMode === "viewer") return true;
  if (sdkMode === "forms") {
    const hasFileId = Boolean((params.get("fileId") ?? "").trim());
    const hasFolderId = Boolean((params.get("folderId") ?? "").trim());
    return hasFileId || !hasFolderId;
  }
  return false;
}

function hostText(i18nKey: string, zhFallback: string, enFallback: string): string {
  const translated = t(i18nKey);
  if (translated && translated !== i18nKey) return translated;
  return getLocale() === "en-US" ? enFallback : zhFallback;
}

export class DocSpaceEditorSessionController {
  private collabSocket: DocSpaceCollabSocket | null = null;
  private readonly sheetCellCrdt = new LwwSheetCellCrdtMap();
  private readonly remotePresenceTracker = new RemoteCursorPresenceTracker();
  private readonly crdtSiteId = `site-${Math.random().toString(36).slice(2, 10)}`;
  private watermarkGuard: TamperProofWatermarkGuard | null = null;
  private policyGuard: EditorPolicyGuard | null = null;
  private collaborators: CollabPeerInfo[] = [];
  private remoteCursorSummary = "";
  private cursorClearTimer: number | null = null;
  private socketMonitorTimer: number | null = null;
  private collabStatus: CollabConnectionStatus = "reconnecting";
  private shouldReconnect = true;
  private hasShownFatalCollabError = false;
  private isDisposed = false;
  private isClosingSession = false;
  private isLoadFailedBlocked = false;
  private isSavingCallbackInFlight = false;
  private deferredReloadNotice: CollabSocketMessage | null = null;
  private activeSavePromise: Promise<void> | null = null;
  private isSubmittingForm = false;
  private isFormSubmittedLocked = false;
  private editorReadTicket = "";
  private hasUnsavedLocalChanges = false;
  private pendingConflictRemoteVersion = 0;
  private remoteReloadSeq = 0;
  private collabTransitionSeq = 0;
  private lastDowngradeHandledAtMs = 0;
  private isCurrentlyDowngradedReadOnly = false;
  private activeVdrTurnRole = "";
  private hasAssignedVdrRoleStep = false;
  private isVdrTurnBlockedReadOnly = false;
  private vdrWorkflowBadge = "";
  private editorPlugins: MountedPluginDto[] = [];
  private aiServicesEnabled = getCachedPortalGovernanceFlags().aiServicesEnabled !== false;
  private isGuestAccountSession = false;
  private canManagePortalSession = false;
  private previewVersionNumber: number | undefined;
  private readonly canEditUnderlyingFile: boolean;
  private readonly beforeUnloadListener: (ev: BeforeUnloadEvent) => void;
  private readonly onlineNetworkListener: () => void;
  private isOnlineListenerBound = false;

  constructor(
    private readonly file: FileEntry,
    private readonly openCfg: EditorOpenConfig,
    private readonly api: DocSpaceApiClient,
    private readonly bridge: EditorHostKernelBridge,
    options?: EditorSessionOptions
  ) {
    this.previewVersionNumber = options?.previewVersionNumber && options.previewVersionNumber > 0
      ? options.previewVersionNumber
      : undefined;
    this.canEditUnderlyingFile = Boolean(
      options?.canEditFile ?? (openCfg.permissions.edit || file.capabilities?.canEditExisting)
    );
    this.editorReadTicket = ((openCfg as ExtendedEditorOpenConfig).editorReadTicket ?? "").trim();
    this.beforeUnloadListener = (ev: BeforeUnloadEvent): void => this.handleWindowBeforeUnload(ev);
    this.onlineNetworkListener = (): void => this.handleWindowOnlineResume();
  }

  get isHistoricalPreview(): boolean {
    return this.previewVersionNumber !== undefined;
  }

  get isSubmitOnlyMode(): boolean {
    return Boolean((this.openCfg as ExtendedEditorOpenConfig).isSubmitOnly);
  }

  getPermissions(): EditorPermissions {
    if (!this.isHistoricalPreview) {
      return { ...this.openCfg.permissions };
    }
    return {
      ...this.openCfg.permissions,
      edit: false,
      review: false,
      comment: false,
      fillForms: false,
      modifyFilter: false,
      modifyContentControl: false
    };
  }

  canDownloadLocalBackup(): boolean {
    const perms = this.getPermissions();
    return perms.download !== false && this.file.capabilities?.canDownload !== false;
  }

  private finalizePostOpenSessionSetup(displayTitle: string): void {
    this.policyGuard?.mount();
    if (this.isLoadFailedBlocked) {
      this.policyGuard?.enforceReadOnlyNow();
    }
    this.watermarkGuard = new TamperProofWatermarkGuard(this.openCfg.watermarkText ?? "");
    this.watermarkGuard.mount();
    if (typeof document !== "undefined" && displayTitle) {
      document.title = displayTitle;
    }
    if (this.isSubmitOnlyMode && !this.isLoadFailedBlocked) {
      const restoredDraft = this.bridge.restoreSubmitModeFormDraft?.(this.file.id, this.resolveFormDraftScopeKey());
      if (restoredDraft) {
        this.bridge.showToast(
          hostText("docspace.editor.formDraftRestoredToast", "已自动恢复上次未提交的表单草稿", "Restored your unsaved form draft")
        );
      }
    }
    this.refreshMountedInlineSlot();
    if (!this.isHistoricalPreview && !this.isLoadFailedBlocked) {
      void this.loadMountedEditorPlugins();
      void this.probeEditorAiAvailability();
    }
    if (!this.isHistoricalPreview && !this.isSubmitOnlyMode && !this.isLoadFailedBlocked) {
      this.connectCollabWebSocket();
      void this.probeAndAdvanceVdrTurn();
    }
  }

  async start(): Promise<void> {
    if (this.isDisposed || this.isClosingSession) return;
    this.bridge.clearPendingAutosave?.();
    this.mountSessionGlobalDomFlags();
    const rawBytes = await this.loadTargetDocumentBytes();
    if (!rawBytes || this.isDisposed || this.isClosingSession) return;
    const effectivePerms = this.getPermissions();
    const isInitialRO =
      this.isHistoricalPreview ||
      this.isMutationBlockedByLockOrArchive() ||
      (this.openCfg.mode === "view" && !this.openCfg.isCustomFilterMode);
    this.policyGuard = new EditorPolicyGuard(effectivePerms, isInitialRO, (msg) => this.bridge.showToast(msg), {
      isCustomFilterMode: this.openCfg.isCustomFilterMode,
      isSubmitOnly: this.isSubmitOnlyMode
    });
    const displayFile = this.isHistoricalPreview
      ? { ...this.file, title: `${this.file.title} [v${this.previewVersionNumber}]` }
      : this.file;
    try {
      await this.bridge.openFileBytesInKernel(displayFile, rawBytes, this.policyGuard.isReadOnly());
    } catch (openErr: unknown) {
      this.enterLoadFailedReadOnlyBlockState(openErr);
    }
    if (this.isDisposed || this.isClosingSession) return;
    this.finalizePostOpenSessionSetup(displayFile.title);
  }

  isDocumentLoadBlocked(): boolean {
    return this.isLoadFailedBlocked;
  }

  private enterLoadFailedReadOnlyBlockState(openErr: unknown): void {
    this.isLoadFailedBlocked = true;
    this.hasUnsavedLocalChanges = false;
    this.openCfg.mode = "view";
    this.bridge.clearPendingAutosave?.();
    this.policyGuard?.enforceReadOnlyNow();
    this.bridge.onEditableModeChanged?.(true);
    const detail = openErr instanceof Error ? openErr.message : String(openErr);
    const alertMsg = `${hostText(
      "docspace.editor.loadBlockedReadonly",
      "文档打开异常，已进入只读保护阻断模式（禁止自动保存覆盖云端原文档）：",
      "Document failed to load — locked in read-only protection mode: "
    )}${detail}`;
    this.bridge.showToast(alertMsg);
    notifyRequestError(openErr);
  }

  private mountSessionGlobalDomFlags(): void {
    if (typeof document !== "undefined") {
      document.body.dataset.dsEditorSession = "true";
      document.body.classList.add("is-docspace-editor-session");
    }
    if (typeof window !== "undefined") {
      window.addEventListener("beforeunload", this.beforeUnloadListener);
    }
  }

  dispose(): void {
    this.isDisposed = true;
    this.shouldReconnect = false;
    this.bridge.clearPendingAutosave?.();
    if (typeof window !== "undefined") {
      window.removeEventListener("beforeunload", this.beforeUnloadListener);
      if (this.isOnlineListenerBound) {
        window.removeEventListener("online", this.onlineNetworkListener);
        this.isOnlineListenerBound = false;
      }
      if (this.cursorClearTimer !== null) {
        window.clearTimeout(this.cursorClearTimer);
        this.cursorClearTimer = null;
      }
      if (this.socketMonitorTimer !== null) {
        window.clearInterval(this.socketMonitorTimer);
        this.socketMonitorTimer = null;
      }
    }
    this.collabSocket?.disconnect();
    this.collabSocket = null;
    this.watermarkGuard?.dispose();
    this.watermarkGuard = null;
    this.policyGuard?.dispose();
    this.policyGuard = null;
    closeWorkspaceAiChatDrawer();
    cleanupResidualEditorModals();
    if (typeof document !== "undefined") {
      delete document.body.dataset.dsEditorSession;
      document.body.classList.remove("is-docspace-editor-session");
      const slot = document.getElementById("ds-inline-collab-slot");
      if (slot) slot.innerHTML = "";
    }
  }

  private resolveFormDraftScopeKey(): string {
    const creds = resolveCollabExternalCredentials(this.api, this.file);
    return creds.linkToken || creds.shareToken || (creds.accessToken ? "member" : "guest");
  }

  private captureLiveEditorTicket(cfg?: EditorOpenConfig | null): void {
    const nextTicket = ((cfg as ExtendedEditorOpenConfig | null | undefined)?.editorReadTicket ?? "").trim();
    if (nextTicket) {
      this.editorReadTicket = nextTicket;
      (this.openCfg as ExtendedEditorOpenConfig).editorReadTicket = nextTicket;
    }
  }

  private resolveActiveEditorTicket(): string {
    return this.editorReadTicket || ((this.openCfg as ExtendedEditorOpenConfig).editorReadTicket ?? "").trim();
  }

  private hasPendingCollabOrBroadcastQueue(): boolean {
    return (
      this.isSavingCallbackInFlight ||
      Boolean(this.collabSocket?.hasPendingOutbox()) ||
      Boolean(this.collabSocket?.isWaitingVersionSyncAck()) ||
      Boolean(this.bridge.hasPendingLocalBroadcast?.())
    );
  }

  private handleWindowBeforeUnload(ev: BeforeUnloadEvent): void {
    if (this.isDisposed || this.isHistoricalPreview || this.isLoadFailedBlocked) return;
    this.bridge.flushPendingSave?.();
    if (this.isSubmitOnlyMode && !this.isFormSubmittedLocked) {
      this.bridge.saveSubmitModeFormDraft?.(this.file.id, this.resolveFormDraftScopeKey());
    }
    const hasUnsavedSubmitDraft =
      this.isSubmitOnlyMode && !this.isFormSubmittedLocked && Boolean(this.bridge.hasMeaningfulChanges?.());
    if (this.hasUnsavedMeaningfulChanges() || hasUnsavedSubmitDraft || this.hasPendingCollabOrBroadcastQueue()) {
      ev.preventDefault();
      ev.returnValue = "";
    }
  }

  markLocalDocumentEdited(): void {
    if (this.isLoadFailedBlocked || this.policyGuard?.isReadOnly() || this.isHistoricalPreview) return;
    this.hasUnsavedLocalChanges = true;
  }

  hasLocalUnsavedEdits(): boolean {
    if (this.isLoadFailedBlocked || this.policyGuard?.isReadOnly() || this.isHistoricalPreview || this.isSubmitOnlyMode) {
      return false;
    }
    if (this.hasUnsavedLocalChanges) return true;
    if (this.bridge.hasLocalUserEdits) {
      return this.bridge.hasLocalUserEdits();
    }
    if (this.bridge.hasMeaningfulChanges) {
      return this.bridge.hasMeaningfulChanges();
    }
    return false;
  }

  hasUnsavedMeaningfulChanges(): boolean {
    if (this.isLoadFailedBlocked || this.policyGuard?.isReadOnly() || this.isHistoricalPreview || this.isSubmitOnlyMode) {
      return false;
    }
    if (this.bridge.hasMeaningfulChanges) {
      return this.bridge.hasMeaningfulChanges();
    }
    return this.hasUnsavedLocalChanges;
  }

  async saveToDocSpaceNow(silent = false): Promise<void> {
    if (this.isLoadFailedBlocked) {
      if (!silent) {
        this.bridge.showToast(
          hostText(
            "docspace.editor.saveBlockedOnCorruptLoad",
            "当前文档加载异常处于只读阻断态，已拦截保存以防空白覆盖云端原文档",
            "Document is in read-only error state — save blocked to protect cloud file"
          )
        );
      }
      return;
    }
    if (this.policyGuard?.isReadOnly() || this.isHistoricalPreview || this.isSubmitOnlyMode) return;
    if (!this.hasUnsavedMeaningfulChanges()) {
      this.hasUnsavedLocalChanges = false;
      if (!silent) {
        this.bridge.showToast(t("docspace.editor.savedToCloudToast"));
      }
      return;
    }
    await this.performCallbackSave(CALLBACK_FORCESAVE);
    this.bridge.markBaselineSaved?.();
    this.hasUnsavedLocalChanges = false;
    this.pendingConflictRemoteVersion = 0;
    if (!silent) {
      this.bridge.showToast(t("docspace.editor.savedToCloudToast"));
    }
    this.refreshMountedInlineSlot();
  }

  async closeSessionAndReturnToSpace(shouldSave: boolean): Promise<void> {
    if (this.isClosingSession) return;
    this.isClosingSession = true;
    this.bridge.flushPendingSave?.();
    if (shouldSave && this.isSubmitOnlyMode && !this.isFormSubmittedLocked) {
      this.bridge.saveSubmitModeFormDraft?.(this.file.id, this.resolveFormDraftScopeKey());
    }
    const canSaveCurrent =
      !this.isLoadFailedBlocked &&
      !this.policyGuard?.isReadOnly() &&
      !this.isHistoricalPreview &&
      !this.isSubmitOnlyMode;
    if (shouldSave && canSaveCurrent) {
      try {
        if (this.activeSavePromise) {
          await this.activeSavePromise;
        }
        const needsFinalSave = this.hasUnsavedMeaningfulChanges() || this.hasPendingCollabOrBroadcastQueue();
        if (needsFinalSave) {
          await this.performCallbackSave(CALLBACK_MUST_SAVE);
          this.bridge.markBaselineSaved?.();
          this.hasUnsavedLocalChanges = false;
        }
      } catch (saveErr: unknown) {
        this.isClosingSession = false;
        notifyRequestError(saveErr);
        this.openSaveFailureRecoveryModal(saveErr);
        return;
      }
    }
    this.finalizeSessionCloseAndOpenSpace();
  }

  private finalizeSessionCloseAndOpenSpace(): void {
    this.dispose();
    this.bridge.closeBoundHostTab();
    openDocSpaceWorkspace();
  }

  private openSaveFailureRecoveryModal(saveErr: unknown): void {
    if (typeof document === "undefined") return;
    closeExistingHostModalById("ds-save-failure-recovery-modal");
    const backdrop = Object.assign(document.createElement("div"), {
      id: "ds-save-failure-recovery-modal",
      className: "ds-modal-backdrop"
    });
    backdrop.dataset.editorModal = "true";
    const modal = Object.assign(document.createElement("div"), { className: "ds-modal" });
    modal.style.width = "min(460px, 92vw)";
    modal.style.maxWidth = "92vw";
    const heading = Object.assign(document.createElement("h3"), {
      textContent: hostText("docspace.editor.saveFailedTitle", "云端保存失败，已阻止退出以保护稿件", "Cloud save failed — editor kept open to protect your work")
    });
    const reason = saveErr instanceof Error ? saveErr.message : String(saveErr);
    const desc = Object.assign(document.createElement("p"), {
      className: "ds-acl-sub",
      textContent: `${hostText("docspace.editor.saveFailedDesc", "您的修改尚未同步至协作空间：", "Your recent edits could not be saved: ")}${reason}`
    });
    let closeModal = (): void => backdrop.remove();
    const actions = this.buildSaveFailureRecoveryActions(() => closeModal());
    modal.append(heading, desc, actions);
    backdrop.appendChild(modal);
    closeModal = mountHostDialogModalLifecycle(backdrop, modal, heading, "ds-save-failure-title");
  }

  private buildSaveFailureRecoveryActions(closeModal: () => void): HTMLElement {
    const actions = Object.assign(document.createElement("div"), { className: "ds-modal-actions" });
    actions.style.flexWrap = "wrap";
    const discardBtn = this.makeInlineBtn(
      hostText("docspace.editor.discardAndReturnBtn", "放弃未保存修改并返回空间", "Discard Changes & Leave"),
      "ds-btn-danger",
      () => {
        closeModal();
        void this.closeSessionAndReturnToSpace(false);
      }
    );
    actions.appendChild(discardBtn);
    if (this.canDownloadLocalBackup()) {
      const backupBtn = this.makeInlineBtn(
        hostText("docspace.editor.downloadLocalBackupBtn", "下载本地备份", "Download Local Backup"),
        "ds-btn-secondary",
        () => {
          void this.downloadLocalEmergencyBackup().catch(notifyRequestError);
        }
      );
      actions.appendChild(backupBtn);
    }
    const retryBtn = this.makeInlineBtn(
      hostText("docspace.editor.retrySaveBtn", "重试保存", "Retry Save"),
      "ds-btn-primary",
      () => {
        closeModal();
        void this.closeSessionAndReturnToSpace(true);
      }
    );
    actions.appendChild(retryBtn);
    return actions;
  }

  async downloadLocalEmergencyBackup(): Promise<void> {
    if (!this.canDownloadLocalBackup()) {
      this.bridge.showToast(t("docspace.editor.copyBlockedToast"));
      return;
    }
    const b64 = await this.bridge.exportActiveDocumentBase64();
    const bytes = decodeBase64ToBytes(b64);
    const blob = new Blob([new Uint8Array(bytes)], { type: this.file.mimeType || "application/octet-stream" });
    triggerSafeBlobDownload(blob, this.file.title || "backup_document");
  }

  broadcastLocalEdit(opKind: string, payload: Record<string, unknown>): void {
    if (this.isLoadFailedBlocked || this.policyGuard?.isReadOnly() || this.isHistoricalPreview || this.isSubmitOnlyMode) {
      return;
    }
    if (this.pendingConflictRemoteVersion > 0) return;
    const coord = typeof payload.coord === "string" ? payload.coord : "";
    if (coord && opKind.toLowerCase().includes("cell")) {
      const ts = Date.now();
      this.sheetCellCrdt.applyUpdate({
        coord: `${String(payload.sheetName ?? payload.sheetIdx ?? 0)}!${coord}`,
        value: String(payload.value ?? ""),
        timestamp: ts,
        siteId: this.crdtSiteId
      });
      this.collabSocket?.sendOperation(opKind, { ...payload, crdtTs: ts, crdtSiteId: this.crdtSiteId });
      return;
    }
    this.collabSocket?.sendOperation(opKind, payload);
  }

  broadcastLocalCursor(sectionHint: string): void {
    if (this.policyGuard?.isReadOnly() || this.isHistoricalPreview || this.isSubmitOnlyMode) return;
    this.collabSocket?.sendCursorSelection({ hint: sectionHint });
  }

  renderInlineHeaderSlot(slot: HTMLElement): void {
    slot.innerHTML = "";
    slot.dataset.readonly = this.policyGuard?.isReadOnly() ? "true" : "false";
    if (!isSingleFileSdkEmbedMode()) {
      slot.appendChild(this.buildBackToSpaceButton());
    }
    slot.appendChild(this.buildCompactStatusBadges());
    slot.appendChild(this.buildAvatarStrip());
    this.appendCompactActions(slot);
  }

  private buildBackToSpaceButton(): HTMLButtonElement {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "ds-btn ds-btn-secondary ds-btn-xs ds-editor-back-btn";
    btn.title = t("docspace.brand.backToEditor");
    btn.appendChild(createActionSvgIcon("arrowLeft", 14));
    const txt = document.createElement("span");
    txt.textContent = biText("返回空间", "Back");
    btn.appendChild(txt);
    btn.addEventListener("click", () => {
      void this.closeSessionAndReturnToSpace(true);
    });
    return btn;
  }

  private async downloadCurrentEditorBytes(): Promise<Uint8Array> {
    const ticket = this.resolveActiveEditorTicket();
    if (ticket) {
      const basePath = `/api/v1/files/${encodeURIComponent(this.file.id)}/download?editorRead=1`;
      return fetchEditorProtectedStreamBytes(this.api, this.file, basePath, ticket, "DOWNLOAD_FAILED");
    }
    return this.api.downloadFileBytesForEditor(this.file.id);
  }

  private async loadTargetDocumentBytes(): Promise<Uint8Array | null> {
    try {
      if (this.previewVersionNumber !== undefined) {
        return await fetchHistoricalVersionBytes(
          this.api,
          this.file,
          this.previewVersionNumber,
          this.resolveActiveEditorTicket()
        );
      }
      return await this.downloadCurrentEditorBytes();
    } catch (dlErr: unknown) {
      notifyRequestError(dlErr);
      if (!this.isDisposed) {
        await this.closeSessionAndReturnToSpace(false);
      }
      return null;
    }
  }

  private refreshMountedInlineSlot(): void {
    if (this.isDisposed || typeof document === "undefined") return;
    const slot = document.getElementById("ds-inline-collab-slot");
    if (slot) this.renderInlineHeaderSlot(slot);
  }

  private async probeCollabSessionHttpStatus(): Promise<number> {
    if (typeof this.api.openEditorSession === "function") {
      try {
        const liveCfg = await this.api.openEditorSession(this.file.id);
        this.captureLiveEditorTicket(liveCfg);
        return 200;
      } catch (probeErr: unknown) {
        if (probeErr instanceof DocSpaceApiError) return probeErr.statusCode;
        const maybeStatus = (probeErr as { statusCode?: unknown; status?: unknown } | null);
        if (typeof maybeStatus?.statusCode === "number") return maybeStatus.statusCode;
        if (typeof maybeStatus?.status === "number") return maybeStatus.status;
        return 0;
      }
    }
    if (typeof fetch !== "function") return 200;
    const creds = resolveCollabExternalCredentials(this.api, this.file);
    const headers = buildCollabProbeRequestHeaders(creds);
    try {
      const resp = await fetch(`/api/v1/editor/${encodeURIComponent(this.file.id)}/open-config`, {
        method: "GET",
        headers,
        credentials: "same-origin"
      });
      return resp.status;
    } catch (netErr: unknown) {
      return netErr instanceof Error ? 0 : 0;
    }
  }

  private handleCollabAuthInvalidated(statusCode: number, reason: string): void {
    if (this.isDisposed) return;
    this.shouldReconnect = false;
    this.collabStatus = "offline";
    this.collabSocket?.disconnect();
    if (!this.hasShownFatalCollabError) {
      this.hasShownFatalCollabError = true;
      const customReason = reason && reason !== "auth_invalidated" ? reason : "";
      const alertText = customReason || t("docspace.editor.collabSessionExpiredToast", { status: statusCode });
      this.bridge.showToast(alertText);
    }
    this.refreshMountedInlineSlot();
  }

  private connectCollabWebSocket(): void {
    if (this.isDisposed || this.isHistoricalPreview || this.isSubmitOnlyMode || this.isLoadFailedBlocked) return;
    this.collabSocket?.disconnect();
    this.shouldReconnect = true;
    this.hasShownFatalCollabError = false;
    this.ensureOnlineResumeListenerBound();
    const isOffline = typeof navigator !== "undefined" && navigator.onLine === false;
    this.collabStatus = isOffline ? "offline" : "reconnecting";
    this.collabSocket = new DocSpaceCollabSocket(
      this.file.id,
      () => resolveCollabExternalCredentials(this.api, this.file),
      "",
      "",
      (msg) => this.handleCollabMessage(msg),
      "",
      undefined,
      "",
      {
        probeAuthValidity: () => this.probeCollabSessionHttpStatus(),
        onAuthInvalidated: (code, reason) => this.handleCollabAuthInvalidated(code, reason)
      }
    );
    this.bindCollabSocketStateHook(this.collabSocket as ExtendedCollabSocket);
    if (!isOffline) {
      this.collabSocket.connect();
    }
    this.startCollabSocketStateMonitor();
  }

  private ensureOnlineResumeListenerBound(): void {
    if (typeof window !== "undefined" && !this.isOnlineListenerBound) {
      window.addEventListener("online", this.onlineNetworkListener);
      this.isOnlineListenerBound = true;
    }
  }

  private bindCollabSocketStateHook(extSock: ExtendedCollabSocket): void {
    extSock.setBaseVersion?.(this.openCfg.currentVersion);
    extSock.setOnConnectionStateChange?.((sockState) => {
      if (this.isDisposed) return;
      if (!this.shouldReconnect) {
        this.collabStatus = "offline";
        this.refreshMountedInlineSlot();
        return;
      }
      const mapped: CollabConnectionStatus = sockState === "connected" ? "online" : sockState;
      if (mapped !== this.collabStatus) {
        this.collabStatus = mapped;
        this.refreshMountedInlineSlot();
      }
    });
  }

  private handleWindowOnlineResume(): void {
    if (this.isDisposed || !this.shouldReconnect || this.isHistoricalPreview || this.isSubmitOnlyMode) return;
    if (!this.collabSocket) {
      this.connectCollabWebSocket();
      return;
    }
    this.collabSocket.resumeOrKeepaliveNow();
  }

  private startCollabSocketStateMonitor(): void {
    if (typeof window === "undefined") return;
    if (this.socketMonitorTimer !== null) window.clearInterval(this.socketMonitorTimer);
    this.socketMonitorTimer = window.setInterval(() => {
      if (this.isDisposed || !this.collabSocket) return;
      const nextStatus = probeCollabConnectionStatus(this.collabSocket, this.shouldReconnect, this.collabStatus);
      if (nextStatus !== this.collabStatus) {
        this.collabStatus = nextStatus;
        this.refreshMountedInlineSlot();
      }
    }, 1500);
  }

  private handleCollabAccessSignalIfMatched(msg: CollabSocketMessage): boolean {
    if (msg.type === "collab:downgrade") {
      this.syncPolicyFieldsFromWireMessage(msg);
      this.handleCollabDowngradeMessage(msg.reason ?? "");
      return true;
    }
    if (msg.type === "collab:upgrade") {
      this.handleCollabUpgradeMessage(msg);
      return true;
    }
    if (msg.type === "collab:policy_update" || (msg as { event?: string }).event === "collab:policy_update") {
      this.handleCollabPolicyUpdateMessage(msg);
      return true;
    }
    if (msg.type === "collab:rejected") {
      this.collabTransitionSeq += 1;
      const isRoleScopedReject = (msg.reason ?? "").toLowerCase().includes("comment-only");
      if (!isRoleScopedReject) {
        this.isCurrentlyDowngradedReadOnly = true;
        this.policyGuard?.enforceReadOnlyNow();
        this.bridge.onEditableModeChanged?.(true);
      }
      this.bridge.showToast(msg.reason || t("docspace.editor.droppedToReadOnlyAlert"));
      this.refreshMountedInlineSlot();
      return true;
    }
    return false;
  }

  private handleCollabMessage(msg: CollabSocketMessage): void {
    if (this.isDisposed) return;
    if (msg.type === "collab:error") {
      this.handleFatalOrTransientCollabError(msg);
      return;
    }
    if (this.handleCollabAccessSignalIfMatched(msg)) return;
    this.collabStatus = "online";
    if (msg.type === "collab:reload_version") {
      this.reconcileIncomingRemoteVersionNotice(msg, true);
      return;
    }
    if (msg.type === "collab:base_version") {
      this.reconcileIncomingRemoteVersionNotice(msg, false);
      return;
    }
    if (msg.type === "collab:file_renamed" || (msg as { event?: string }).event === "collab:file_renamed") {
      this.applyFileRenamedUpdate(extractRenamedTitleFromCollabMsg(msg));
      return;
    }
    this.dispatchCollabPresenceOrDelta(msg);
  }

  private handleFatalOrTransientCollabError(msg: CollabSocketMessage): void {
    const closeCode = typeof (msg as { code?: unknown }).code === "number" ? (msg as { code?: number }).code : undefined;
    const isFatal = isFatalCollabErrorReason(msg.reason ?? "", closeCode);
    this.collabStatus = "offline";
    if (isFatal) {
      this.shouldReconnect = false;
      this.collabSocket?.disconnect();
    }
    if (!this.hasShownFatalCollabError || !isFatal) {
      if (isFatal) this.hasShownFatalCollabError = true;
      const errToast =
        msg.reason === "auth_invalidated" && typeof msg.statusCode === "number"
          ? t("docspace.editor.collabSessionExpiredToast", { status: msg.statusCode })
          : msg.reason || hostText("docspace.editor.collabErrorToast", "实时协同连接异常", "Collaboration connection error");
      this.bridge.showToast(errToast);
    }
    this.refreshMountedInlineSlot();
  }

  private applyDowngradeLockFlags(reason: string): boolean {
    const isLockReason = reason.toLowerCase().includes("lock");
    this.openCfg.mode = "view";
    if (isLockReason) {
      this.openCfg.isLocked = true;
      this.openCfg.isLockedByOther = true;
      this.file.isLocked = true;
    }
    return isLockReason;
  }

  private prepareLocalStateBeforeDowngrade(): void {
    this.bridge.clearPendingAutosave?.();
    this.collabSocket?.clearPendingOutbox();
    if (this.hasUnsavedLocalChanges && !this.policyGuard?.isReadOnly() && this.hasUnsavedMeaningfulChanges()) {
      void this.performCallbackSave(CALLBACK_FORCESAVE)
        .then(() => {
          this.bridge.markBaselineSaved?.();
          this.hasUnsavedLocalChanges = false;
        })
        .catch(() => undefined);
    }
  }

  private handleCollabDowngradeMessage(reason: string): void {
    const nowMs = Date.now();
    const isDebounced =
      this.lastDowngradeHandledAtMs > 0 && nowMs - this.lastDowngradeHandledAtMs < COLLAB_DOWNGRADE_DEBOUNCE_MS;
    if (this.isCurrentlyDowngradedReadOnly || isDebounced) {
      this.applyDowngradeLockFlags(reason);
      this.refreshMountedInlineSlot();
      return;
    }
    this.lastDowngradeHandledAtMs = nowMs;
    this.isCurrentlyDowngradedReadOnly = true;
    this.collabTransitionSeq += 1;
    this.prepareLocalStateBeforeDowngrade();
    const isLockReason = this.applyDowngradeLockFlags(reason);
    this.policyGuard?.enforceReadOnlyNow();
    this.bridge.onEditableModeChanged?.(true);
    const toastMsg = isLockReason
      ? hostText("docspace.r7.collabLockedReadonly", "文档已被锁定，当前切换为只读保护模式", "Document locked by collaborator — switched to read-only mode")
      : t("docspace.editor.droppedToReadOnlyAlert");
    this.bridge.showToast(toastMsg);
    this.refreshMountedInlineSlot();
  }

  private handleCollabUpgradeMessage(msg: CollabSocketMessage): void {
    const transitionToken = ++this.collabTransitionSeq;
    const prevVersion = this.openCfg.currentVersion;
    this.isCurrentlyDowngradedReadOnly = false;
    this.lastDowngradeHandledAtMs = 0;
    this.openCfg.mode = "edit";
    this.openCfg.isLockedByOther = false;
    this.openCfg.isLocked = false;
    this.file.isLocked = false;
    this.policyGuard?.enterPendingUpgradeGuardNow(this.getPermissions(), this.openCfg.isCustomFilterMode);
    this.refreshMountedInlineSlot();
    void this.reconcileAuthoritativeSessionOnUpgrade(msg, prevVersion, transitionToken).catch(notifyRequestError);
  }

  private applyAuthoritativeLiveConfig(liveCfg: EditorOpenConfig, msg: CollabSocketMessage): void {
    this.captureLiveEditorTicket(liveCfg);
    this.openCfg.permissions = { ...liveCfg.permissions };
    this.openCfg.mode = liveCfg.mode;
    this.openCfg.isLocked = Boolean(liveCfg.isLocked);
    this.openCfg.isLockedByOther = Boolean(liveCfg.isLockedByOther);
    this.openCfg.lockedBy = liveCfg.lockedBy;
    this.openCfg.isQuotaDegradedReadOnly = Boolean(liveCfg.isQuotaDegradedReadOnly);
    this.openCfg.isCustomFilterMode = Boolean(liveCfg.isCustomFilterMode);
    if (typeof liveCfg.watermarkText === "string") {
      this.openCfg.watermarkText = liveCfg.watermarkText;
      this.syncLiveWatermarkGuard(liveCfg.watermarkText);
    }
    if (this.file.capabilities) {
      this.file.capabilities.canDownload = Boolean(liveCfg.permissions.download);
    }
    this.file.isLocked = Boolean(liveCfg.isLocked);
    this.file.lockedBy = liveCfg.lockedBy;
    const msgVer = typeof msg.currentVersion === "number" && msg.currentVersion > 0 ? msg.currentVersion : 0;
    const authoritativeVer = Math.max(liveCfg.currentVersion || 0, msgVer);
    if (authoritativeVer > 0) {
      this.openCfg.currentVersion = authoritativeVer;
      this.file.currentVersion = authoritativeVer;
      (this.collabSocket as ExtendedCollabSocket | null)?.setBaseVersion?.(authoritativeVer);
    }
    if (liveCfg.versionGroup > 0) {
      this.openCfg.versionGroup = liveCfg.versionGroup;
      this.file.versionGroup = liveCfg.versionGroup;
    }
  }

  private async reloadLatestBytesOnUpgrade(transitionToken: number): Promise<void> {
    const latestBytes = await this.downloadCurrentEditorBytes();
    if (this.isDisposed || this.isClosingSession || transitionToken !== this.collabTransitionSeq) return;
    if (this.bridge.reloadFileBytesInPlace) {
      await this.bridge.reloadFileBytesInPlace(this.file, latestBytes);
    } else {
      await this.bridge.openFileBytesInKernel(this.file, latestBytes, Boolean(this.policyGuard?.isReadOnly()));
    }
    if (this.isDisposed || this.isClosingSession || transitionToken !== this.collabTransitionSeq) return;
    this.bridge.clearPendingAutosave?.();
    this.policyGuard?.syncDomReadOnlyLock();
    this.bridge.markBaselineSaved?.();
    this.hasUnsavedLocalChanges = false;
    (this.collabSocket as ExtendedCollabSocket | null)?.setBaseVersion?.(this.openCfg.currentVersion);
    this.collabSocket?.resetSeqNum();
  }

  private async reconcileAuthoritativeSessionOnUpgrade(
    msg: CollabSocketMessage,
    prevVersion: number,
    transitionToken: number
  ): Promise<void> {
    const liveCfg = await this.api.openEditorSession(this.openCfg.fileId);
    if (this.isDisposed || this.isClosingSession || transitionToken !== this.collabTransitionSeq) return;
    this.applyAuthoritativeLiveConfig(liveCfg, msg);
    const isLiveReadOnly = (liveCfg.mode === "view" && !liveCfg.isCustomFilterMode) || this.isVdrTurnBlockedReadOnly;
    if (isLiveReadOnly) {
      this.isCurrentlyDowngradedReadOnly = true;
    }
    this.policyGuard?.upgradeToEditableNow(this.getPermissions(), this.openCfg.isCustomFilterMode, isLiveReadOnly);
    const effectiveReadOnly = this.policyGuard ? this.policyGuard.isReadOnly() : isLiveReadOnly;
    this.bridge.onEditableModeChanged?.(effectiveReadOnly);
    if (this.openCfg.currentVersion > prevVersion) {
      await this.reloadLatestBytesOnUpgrade(transitionToken);
      if (this.isDisposed || this.isClosingSession || transitionToken !== this.collabTransitionSeq) return;
    }
    if (!isLiveReadOnly) {
      this.bridge.showToast(hostText("docspace.r7.collabUpgradedEditable", "文档已恢复可编辑状态", "Document unlocked — editing restored"));
    }
    this.refreshMountedInlineSlot();
  }

  private syncLiveWatermarkGuard(nextText: string): void {
    if (!this.watermarkGuard) {
      this.watermarkGuard = new TamperProofWatermarkGuard(nextText);
      this.watermarkGuard.mount();
      return;
    }
    this.watermarkGuard.updateWatermarkText(nextText);
  }

  private syncPolicyFieldsFromWireMessage(msg: CollabSocketMessage): void {
    if (msg.mode === "edit" || msg.mode === "view") {
      this.openCfg.mode = msg.mode;
    }
    if (msg.permissions) {
      this.openCfg.permissions = { ...msg.permissions };
      if (this.file.capabilities) {
        this.file.capabilities.canDownload = Boolean(msg.permissions.download);
      }
    }
    if (typeof msg.isCustomFilterMode === "boolean") {
      this.openCfg.isCustomFilterMode = msg.isCustomFilterMode;
    }
    if (typeof msg.watermarkText === "string") {
      this.openCfg.watermarkText = msg.watermarkText;
      this.syncLiveWatermarkGuard(msg.watermarkText);
    }
  }

  private resolvePolicyUpdateToastText(): string {
    const roleMode = this.policyGuard?.getRoleMode();
    if (roleMode === "review_only") return t("docspace.editor.reviewGuardToast");
    if (roleMode === "comment_only") return t("docspace.editor.commentOnlyGuardToast");
    if (roleMode === "fill_forms_only") return t("docspace.editor.fillFormsGuardToast");
    if (roleMode === "custom_filter_only") return t("docspace.editor.customFilterGuardToast");
    return hostText(
      "docspace.editor.policyUpdatedToast",
      "文档访问权限或安全水印策略已实时生效",
      "Document permissions or security watermark updated in real time"
    );
  }

  private handleCollabPolicyUpdateMessage(msg: CollabSocketMessage): void {
    if (this.isDisposed || this.isHistoricalPreview) return;
    this.collabTransitionSeq += 1;
    this.syncPolicyFieldsFromWireMessage(msg);
    const isReadOnlyNow =
      (this.openCfg.mode === "view" && !this.openCfg.isCustomFilterMode) ||
      this.isMutationBlockedByLockOrArchive() ||
      this.isVdrTurnBlockedReadOnly;
    this.policyGuard?.applyLivePolicyUpdate(
      this.getPermissions(),
      isReadOnlyNow,
      Boolean(this.openCfg.isCustomFilterMode)
    );
    this.bridge.onEditableModeChanged?.(Boolean(this.policyGuard?.isReadOnly()));
    this.refreshMountedInlineSlot();
    this.bridge.showToast(this.resolvePolicyUpdateToastText());
  }

  private acceptIncomingCellCrdtIfApplicable(msg: CollabSocketMessage): boolean {
    const coord = typeof msg.payload?.coord === "string" ? msg.payload.coord : "";
    if (!coord || !(msg.opKind ?? "").toLowerCase().includes("cell")) return true;
    const crdtTs = typeof msg.payload?.crdtTs === "number" ? msg.payload.crdtTs : Date.now();
    const remoteSite = typeof msg.payload?.crdtSiteId === "string" ? msg.payload.crdtSiteId : (msg.actorLabel ?? "remote");
    return this.sheetCellCrdt.applyUpdate({
      coord: `${String(msg.payload?.sheetName ?? msg.payload?.sheetIdx ?? 0)}!${coord}`,
      value: String(msg.payload?.value ?? ""),
      timestamp: crdtTs,
      siteId: remoteSite
    });
  }

  private dispatchCollabPresenceOrDelta(msg: CollabSocketMessage): void {
    if (msg.type === "collab:roster" && msg.collaborators) {
      this.collaborators = msg.collaborators;
      const hasAnyWriter = msg.collaborators.some((peer) => peer.canWrite);
      if (msg.collaborators.length > 0 && !hasAnyWriter && !this.policyGuard?.isReadOnly()) {
        this.policyGuard?.enforceReadOnlyNow();
      }
      this.refreshMountedInlineSlot();
      return;
    }
    if (msg.type === "collab:cursor") {
      const peerId = msg.actorLabel || "peer";
      this.remotePresenceTracker.upsertPeer({ userId: peerId, displayName: peerId, colorHex: "#2563eb", anchorOffset: 0, focusOffset: 0, updatedAtMs: Date.now() });
      this.remotePresenceTracker.pruneStalePeers(Date.now());
      const hint = typeof msg.payload?.hint === "string" && msg.payload.hint ? ` (${msg.payload.hint})` : "";
      this.showActivePeerTypingIndicator(`${msg.actorLabel || biText("协作者", "Collaborator")}${hint}`);
      return;
    }
    if (msg.type === "collab:op" && msg.opKind && msg.payload) {
      if (!this.acceptIncomingCellCrdtIfApplicable(msg)) return;
      this.bridge.applyRemoteDeltaToKernel(msg.opKind, msg.payload);
      if (msg.actorLabel) this.showActivePeerTypingIndicator(msg.actorLabel);
      return;
    }
    if (msg.type === "collab:drop") {
      this.handleServerDropSignal(Boolean(msg.downgradeToReadOnly), msg.reason ?? "");
    }
  }

  private reconcileIncomingRemoteVersionNotice(msg: CollabSocketMessage, forceReloadKind: boolean): void {
    if (this.isDisposed || this.isLoadFailedBlocked) return;
    const incomingVer = extractCollabMessageVersion(msg);
    const localVer = this.openCfg.currentVersion || 0;
    const isNewerRemote = forceReloadKind || (incomingVer > 0 && incomingVer > localVer);
    if (isNewerRemote) {
      this.collabSocket?.resetSeqNum();
    }
    if (this.isSavingCallbackInFlight) {
      if (forceReloadKind) {
        this.deferredReloadNotice = msg;
      }
      this.applyVersionMetadataInPlace(incomingVer, msg.versionGroup);
      this.refreshMountedInlineSlot();
      return;
    }
    if (!isNewerRemote) {
      if (incomingVer > 0 && incomingVer === localVer) {
        (this.collabSocket as ExtendedCollabSocket | null)?.setBaseVersion?.(incomingVer);
      }
      if (typeof msg.versionGroup === "number" && msg.versionGroup > 0) {
        this.openCfg.versionGroup = msg.versionGroup;
        this.file.versionGroup = msg.versionGroup;
      }
      this.refreshMountedInlineSlot();
      return;
    }
    const hasUnsavedDraft = this.hasLocalUnsavedEdits() || Boolean(msg.hadPendingOutbox);
    if (hasUnsavedDraft) {
      this.handleRemoteVersionConflictWithDraft(incomingVer > localVer ? incomingVer : localVer + 1, msg.versionGroup);
      return;
    }
    const targetVer = incomingVer > 0 ? incomingVer : localVer;
    void this.hotReloadLatestRemoteVersion(targetVer, msg.versionGroup).catch(notifyRequestError);
  }

  private applyVersionMetadataInPlace(nextVer: number, nextGroup?: number): void {
    if (nextVer > 0) {
      this.openCfg.currentVersion = nextVer;
      this.file.currentVersion = nextVer;
      (this.collabSocket as ExtendedCollabSocket | null)?.setBaseVersion?.(nextVer);
    }
    if (typeof nextGroup === "number" && nextGroup > 0) {
      this.openCfg.versionGroup = nextGroup;
      this.file.versionGroup = nextGroup;
    }
  }

  private handleRemoteVersionConflictWithDraft(remoteVersion: number, remoteGroup?: number): void {
    this.collabSocket?.clearPendingOutbox();
    this.hasUnsavedLocalChanges = true;
    this.pendingConflictRemoteVersion = remoteVersion;
    const conflictToast = t("docspace.editor.collabVersionConflictToast", { version: remoteVersion });
    this.bridge.showToast(conflictToast);
    this.openVersionConflictActionBanner(remoteVersion, remoteGroup);
    this.refreshMountedInlineSlot();
  }

  private openVersionConflictActionBanner(remoteVersion: number, remoteGroup?: number): void {
    if (typeof document === "undefined" || !document.body) return;
    closeExistingHostModalById("ds-collab-version-conflict-modal");
    const backdrop = Object.assign(document.createElement("div"), {
      id: "ds-collab-version-conflict-modal",
      className: "ds-modal-backdrop"
    });
    backdrop.dataset.editorModal = "true";
    const modal = Object.assign(document.createElement("div"), { className: "ds-modal" });
    modal.style.width = "min(460px, 92vw)";
    const heading = document.createElement("h3");
    const desc = Object.assign(document.createElement("p"), { className: "ds-acl-sub" });
    let closeModal = (): void => backdrop.remove();
    const { actions, syncButtonLabels } = this.buildVersionConflictModalActions(() => closeModal(), remoteVersion, remoteGroup);
    const syncTexts = (): void => {
      heading.textContent = t("docspace.editor.versionConflictTitle", { version: remoteVersion });
      desc.textContent = t("docspace.editor.versionConflictDesc");
      syncButtonLabels();
    };
    syncTexts();
    const unsubscribeLocale = onLocaleChange(() => syncTexts());
    modal.append(heading, desc, actions);
    backdrop.appendChild(modal);
    const rawClose = mountHostDialogModalLifecycle(backdrop, modal, heading, "ds-version-conflict-title");
    closeModal = (): void => {
      unsubscribeLocale();
      rawClose();
    };
    (backdrop as CleanableHostBackdrop).__dsCleanupModal = closeModal;
    (backdrop as CleanableHostBackdrop).__dsRequestClose = closeModal;
  }

  private buildVersionConflictModalActions(
    closeModal: () => void,
    remoteVersion: number,
    remoteGroup?: number
  ): { actions: HTMLElement; syncButtonLabels: () => void } {
    const actions = Object.assign(document.createElement("div"), { className: "ds-modal-actions" });
    actions.style.flexWrap = "wrap";
    const keepBtn = this.makeInlineBtn("", "ds-btn-secondary", () => closeModal());
    actions.appendChild(keepBtn);
    let copyBtn: HTMLButtonElement | null = null;
    if (this.canDownloadLocalBackup()) {
      copyBtn = this.makeInlineBtn("", "ds-btn-secondary", () => {
        if (!this.canDownloadLocalBackup()) {
          this.bridge.showToast(t("docspace.editor.copyBlockedToast"));
          return;
        }
        closeModal();
        if (this.api.getAccessToken()) this.openSaveCopyModal();
        else void this.downloadLocalEmergencyBackup().catch(notifyRequestError);
      });
      actions.appendChild(copyBtn);
    }
    const pullBtn = this.makeInlineBtn("", "ds-btn-primary", () => {
      closeModal();
      void this.forcePullLatestRemoteVersion(remoteVersion, remoteGroup).catch(notifyRequestError);
    });
    actions.appendChild(pullBtn);
    const syncButtonLabels = (): void => {
      keepBtn.textContent = t("docspace.editor.versionConflictKeepDraftBtn");
      if (copyBtn) copyBtn.textContent = t("docspace.editor.versionConflictSaveCopyBtn");
      pullBtn.textContent = t("docspace.editor.versionConflictPullLatestBtn");
    };
    return { actions, syncButtonLabels };
  }

  async forcePullLatestRemoteVersion(targetVersion: number, targetGroup?: number): Promise<void> {
    this.hasUnsavedLocalChanges = false;
    this.pendingConflictRemoteVersion = 0;
    await this.hotReloadLatestRemoteVersion(targetVersion, targetGroup, true);
  }

  private async hotReloadLatestRemoteVersion(
    targetVersion: number,
    targetGroup?: number,
    ignoreLocalDirtyCheck = false
  ): Promise<void> {
    if (this.isDisposed || this.isClosingSession) return;
    const reloadToken = ++this.remoteReloadSeq;
    const latestBytes = await this.downloadCurrentEditorBytes();
    if (this.isDisposed || this.isClosingSession || reloadToken !== this.remoteReloadSeq) return;
    if (!ignoreLocalDirtyCheck && this.hasLocalUnsavedEdits()) {
      const conflictVer = targetVersion > 0 ? targetVersion : (this.openCfg.currentVersion || 0) + 1;
      this.handleRemoteVersionConflictWithDraft(conflictVer, targetGroup);
      return;
    }
    if (this.bridge.reloadFileBytesInPlace) {
      await this.bridge.reloadFileBytesInPlace(this.file, latestBytes);
    } else {
      await this.bridge.openFileBytesInKernel(this.file, latestBytes, Boolean(this.policyGuard?.isReadOnly()));
    }
    if (this.isDisposed || this.isClosingSession || reloadToken !== this.remoteReloadSeq) return;
    this.applyVersionMetadataInPlace(targetVersion, targetGroup);
    this.pendingConflictRemoteVersion = 0;
    this.bridge.clearPendingAutosave?.();
    this.policyGuard?.syncDomReadOnlyLock();
    this.bridge.markBaselineSaved?.();
    this.hasUnsavedLocalChanges = false;
    this.collabSocket?.resetSeqNum();
    this.refreshMountedInlineSlot();
  }

  private applyFileRenamedUpdate(rawTitle: string): void {
    const cleanTitle = rawTitle.trim();
    if (!cleanTitle) return;
    this.file.title = cleanTitle;
    this.openCfg.title = cleanTitle;
    const shownTitle = this.isHistoricalPreview
      ? `${cleanTitle} [v${this.previewVersionNumber}]`
      : cleanTitle;
    this.bridge.updateBoundTabTitle?.(shownTitle);
    if (typeof document !== "undefined") {
      document.title = shownTitle;
    }
    this.refreshMountedInlineSlot();
  }

  private async loadMountedEditorPlugins(): Promise<void> {
    if (!this.api.getAccessToken()) return;
    const list = await this.api
      .request<MountedPluginDto[]>("GET", "/api/v1/plugins", undefined, true)
      .catch(() => [] as MountedPluginDto[]);
    if (this.isDisposed || this.isClosingSession) return;
    this.editorPlugins = (Array.isArray(list) ? list : []).filter(
      (item) => item.isEnabled && item.mountPoint === "editor"
    );
    if (this.editorPlugins.length > 0) {
      this.refreshMountedInlineSlot();
    }
  }

  private async probeEditorAiAvailability(): Promise<void> {
    if (!this.api.getAccessToken()) return;
    const [gov, me] = await Promise.all([
      fetchPublicGovernance().catch(() => null),
      this.api.request<UserProfile>("GET", "/api/v1/auth/me", undefined, true).catch(() => null)
    ]);
    if (this.isDisposed || this.isClosingSession) return;
    const prevAllowed = this.canShowEditorAskAiButton();
    if (gov) this.aiServicesEnabled = gov.aiServicesEnabled !== false;
    if (me) {
      this.isGuestAccountSession = me.portalType === "guest";
      this.canManagePortalSession = Boolean(me.capabilities?.canManagePortal);
    }
    if (this.canShowEditorAskAiButton() !== prevAllowed) {
      this.refreshMountedInlineSlot();
    }
  }

  private canShowEditorAskAiButton(): boolean {
    if (!this.api.getAccessToken()) return false;
    if (Boolean(this.api.getExternalLinkCredentials().linkToken) && !this.api.getAccessToken()) return false;
    return !this.isHistoricalPreview && this.aiServicesEnabled && !this.isGuestAccountSession;
  }

  private openEditorInlineAiDrawer(): void {
    const extCfg = this.openCfg as ExtendedEditorOpenConfig;
    const resolvedFolderId = this.file.folderId || extCfg.folderId || "";
    const resolvedRoomId = this.file.rootRoomId ?? "";
    const isEn = getLocale() === "en-US";
    const systemContextText = isEn
      ? `You are the built-in Enterprise DocSpace AI document agent. Active document: ${this.file.title}. Reply clearly and professionally in English.`
      : `你是企业协作空间的内置 AI 文档智能体。当前正在编辑或阅读文档：《${this.file.title}》。请使用清晰、专业的中文回答用户问题。`;
    openAiChatDrawer(
      this.api,
      {
        contextTitle: this.file.title,
        targetSaveFolderId: resolvedFolderId,
        systemContextText,
        fileId: this.file.id,
        roomId: resolvedRoomId,
        folderId: resolvedFolderId,
        canManagePortal: this.canManagePortalSession
      },
      () => undefined,
      this.canManagePortalSession
    );
  }

  private showActivePeerTypingIndicator(summary: string): void {
    this.remoteCursorSummary = summary;
    this.refreshMountedInlineSlot();
    if (typeof window === "undefined") return;
    if (this.cursorClearTimer !== null) {
      window.clearTimeout(this.cursorClearTimer);
    }
    this.cursorClearTimer = window.setTimeout(() => {
      this.remoteCursorSummary = "";
      this.refreshMountedInlineSlot();
    }, 3500);
  }

  private handleServerDropSignal(downgradeToReadOnly: boolean, reason = ""): void {
    if (downgradeToReadOnly) {
      this.handleCollabDowngradeMessage(reason);
      return;
    }
    this.bridge.showToast(t("docspace.editor.droppedDisconnectedAlert"));
    void this.closeSessionAndReturnToSpace(false);
  }

  private buildCompactStatusBadges(): HTMLElement {
    const wrap = document.createElement("div");
    wrap.className = "ds-inline-collab-badges";
    const verChip = document.createElement("span");
    verChip.className = "ds-ver-chip";
    const shownVer = this.previewVersionNumber ?? this.openCfg.currentVersion;
    verChip.textContent = `v${shownVer}`;
    verChip.title = `v${shownVer} · G${this.openCfg.versionGroup}`;
    wrap.appendChild(verChip);

    if (!this.isHistoricalPreview && !this.isSubmitOnlyMode) {
      wrap.appendChild(buildCollabConnIndicatorBadge(this.collabStatus));
    }
    if (this.isHistoricalPreview) {
      wrap.appendChild(makeBadge(biText(`历史预览 v${shownVer}`, `Preview v${shownVer}`)));
    } else if (this.policyGuard?.isReadOnly()) {
      wrap.appendChild(makeBadge(t("docspace.editor.readOnlyBadge")));
    }
    if (this.openCfg.isQuotaDegradedReadOnly) {
      wrap.appendChild(makeBadge(t("docspace.editor.quotaReadOnlyWarn")));
    }
    if (this.openCfg.isLockedByOther) {
      wrap.appendChild(makeBadge(t("docspace.editor.lockedByOtherWarn")));
    }
    if (this.file.rootRoomType === "virtual_data_room" && this.vdrWorkflowBadge) {
      wrap.appendChild(makeBadge(this.vdrWorkflowBadge));
    }
    return wrap;
  }

  private buildAvatarStrip(): HTMLElement {
    const box = document.createElement("div");
    box.className = "ds-avatar-strip";
    if (this.collaborators.length > 1) {
      box.appendChild(makeBadge(t("docspace.editor.onlineCountFmt", { count: this.collaborators.length })));
    }
    const writeModeText = t("docspace.shareRoles.editing");
    const roModeText = t("docspace.editor.readOnlyBadge");
    for (const peer of this.collaborators.slice(0, 5)) {
      const displayLabel = formatPeerDisplayName(peer.label);
      const avatar = document.createElement("span");
      avatar.className = "ds-collab-mini-avatar";
      avatar.title = `${displayLabel} (${peer.canWrite ? writeModeText : roModeText})`;
      avatar.textContent = displayLabel.slice(0, 1).toUpperCase();
      box.appendChild(avatar);
    }
    if (this.remoteCursorSummary) {
      box.appendChild(makeBadge(`✎ ${t("docspace.editor.peerTypingFmt", { name: this.remoteCursorSummary })}`));
    }
    return box;
  }

  private appendCompactActions(slot: HTMLElement): void {
    if (this.isHistoricalPreview) {
      this.appendHistoricalPreviewActions(slot);
      return;
    }
    this.appendLiveSessionCompactButtons(slot);
    const overflowItems = this.buildOverflowMenuItems();
    if (overflowItems.length > 0) {
      const moreBtn = document.createElement("button");
      moreBtn.type = "button";
      moreBtn.className = "ds-icon-btn";
      moreBtn.appendChild(createActionSvgIcon("moreHorizontal", 15));
      moreBtn.addEventListener("click", () => openPopoverMenuForAnchor(moreBtn, overflowItems, "bottom-right", { minWidthPx: 184 }));
      slot.appendChild(moreBtn);
    }
  }

  private isMutationBlockedByLockOrArchive(): boolean {
    return (
      Boolean(this.openCfg.isLockedByOther) ||
      this.openCfg.lockedBy === "system" ||
      this.file.lockedBy === "system" ||
      this.isCurrentlyDowngradedReadOnly ||
      this.file.rootFolderType === "archive_root"
    );
  }

  private isEditorPluginReadOnly(): boolean {
    return (
      this.isHistoricalPreview ||
      this.isLoadFailedBlocked ||
      this.isMutationBlockedByLockOrArchive() ||
      Boolean(this.policyGuard?.isReadOnly())
    );
  }

  private appendHistoricalPreviewActions(slot: HTMLElement): void {
    const canRestore =
      Boolean(this.api.getAccessToken()) &&
      this.canEditUnderlyingFile &&
      this.previewVersionNumber !== undefined &&
      !this.isMutationBlockedByLockOrArchive();
    if (canRestore) {
      const restoreBtn = this.makeInlineBtn(
        hostText("docspace.r7.restoreThisVersionBtn", "恢复此版本", "Restore This Version"),
        "ds-btn-primary ds-btn-xs ds-restore-preview-ver-btn",
        () => {
          void this.restorePreviewedHistoricalVersion().catch(notifyRequestError);
        }
      );
      restoreBtn.dataset.action = "restore-preview-version";
      slot.appendChild(restoreBtn);
    }
    const exitVariant = canRestore ? "ds-btn-secondary ds-btn-xs" : "ds-btn-primary ds-btn-xs";
    slot.appendChild(this.makeInlineBtn(
      hostText("docspace.editor.exitPreviewBtn", "退出预览返回当前版本", "Exit Preview"),
      exitVariant,
      () => {
        if (exitHistoricalPreviewHandler) {
          void exitHistoricalPreviewHandler(this.api, this.file).catch(notifyRequestError);
        } else {
          void this.closeSessionAndReturnToSpace(false);
        }
      }
    ));
  }

  private async restorePreviewedHistoricalVersion(): Promise<void> {
    if (this.previewVersionNumber === undefined || this.isMutationBlockedByLockOrArchive()) return;
    const restored = await this.api.restoreFileVersion(this.file.id, this.previewVersionNumber);
    this.file.currentVersion = restored.currentVersion;
    this.file.versionGroup = restored.versionGroup;
    const restoredToast = hostText("docspace.r7.versionRestoredEditable", "已恢复该历史版本并进入可编辑模式", "Version restored — now editable");
    if (exitHistoricalPreviewHandler) {
      await exitHistoricalPreviewHandler(this.api, this.file);
      if (activeToastFallbackBridge) activeToastFallbackBridge(restoredToast);
      else this.bridge.showToast(restoredToast);
      return;
    }
    await this.upgradePreviewSessionInPlaceAfterRestore(restored);
    this.bridge.showToast(restoredToast);
  }

  private async upgradePreviewSessionInPlaceAfterRestore(restored: FileEntry): Promise<void> {
    const liveCfg = await this.api.openEditorSession(this.file.id);
    this.captureLiveEditorTicket(liveCfg);
    this.previewVersionNumber = undefined;
    Object.assign(this.openCfg, liveCfg);
    this.file.currentVersion = liveCfg.currentVersion || restored.currentVersion;
    this.file.versionGroup = liveCfg.versionGroup || restored.versionGroup;
    await this.reloadLatestKernelAfterVersionRestore(this.file);
    this.policyGuard?.upgradeToEditableNow(this.getPermissions(), this.openCfg.isCustomFilterMode);
    this.bridge.onEditableModeChanged?.(Boolean(this.policyGuard?.isReadOnly()));
    this.bridge.updateBoundTabTitle?.(this.file.title);
    if (typeof document !== "undefined" && this.file.title) document.title = this.file.title;
    this.connectCollabWebSocket();
    this.refreshMountedInlineSlot();
  }

  private appendLiveSessionCompactButtons(slot: HTMLElement): void {
    const isVdrRoom = this.file.rootRoomType === "virtual_data_room";
    if (isVdrRoom && this.activeVdrTurnRole) {
      slot.appendChild(this.makeInlineBtn(hostText("docspace.r6.vdrCompleteRoleBtn", "完成本角色签批", "Complete Role Sign-off"), "ds-btn-primary ds-btn-xs", () => {
        void this.completeActiveVdrRoleTurn().catch(notifyRequestError);
      }));
    }
    if (this.isFormSubmitButtonVisible(isVdrRoom)) {
      this.appendFormSubmitControls(slot);
    }
    this.appendPluginAndAiHeaderButtons(slot);
    if (this.file.capabilities?.canManageAcl && !this.isSubmitOnlyMode) {
      slot.appendChild(this.makeInlineBtn(t("docspace.contextMenu.shareSub"), "ds-btn-secondary ds-btn-xs", () => {
        openEditorSharingModal(this.api, this.file);
      }));
    }
  }

  private appendFormSubmitControls(slot: HTMLElement): void {
    if (this.isFormSubmittedLocked) {
      const lockedBtn = this.makeInlineBtn(
        biText("✓ 已提交", "✓ Submitted"),
        "ds-btn-secondary ds-btn-xs",
        () => undefined
      );
      lockedBtn.disabled = true;
      lockedBtn.dataset.action = "submit-form";
      lockedBtn.dataset.submittedLocked = "true";
      slot.appendChild(lockedBtn);
      const resetBtn = this.makeInlineBtn(
        biText("重新填写", "Fill Again"),
        "ds-btn-ghost ds-btn-xs",
        () => {
          openResetSubmittedFormConfirmModal(() => this.resetSubmittedFormLockState());
        }
      );
      resetBtn.dataset.action = "reset-submitted-form";
      slot.appendChild(resetBtn);
      return;
    }
    const submitBtn = this.makeInlineBtn(t("docspace.editor.submitFormBtn"), "ds-btn-primary ds-btn-xs", () => {
      void this.handleFormSubmit().catch(notifyRequestError);
    });
    submitBtn.disabled = this.isSubmittingForm;
    submitBtn.dataset.action = "submit-form";
    slot.appendChild(submitBtn);
  }

  private async resetSubmittedFormLockState(): Promise<void> {
    this.isFormSubmittedLocked = false;
    this.bridge.clearSubmitModeFormDraft?.(this.file.id, this.resolveFormDraftScopeKey());
    await this.bridge.resetFormToInitialCleanState?.();
    const isReadOnlyMode = this.openCfg.mode === "view" && !this.openCfg.isCustomFilterMode;
    this.policyGuard?.upgradeToEditableNow(this.getPermissions(), this.openCfg.isCustomFilterMode, isReadOnlyMode);
    this.bridge.onEditableModeChanged?.(Boolean(this.policyGuard?.isReadOnly()));
    this.refreshMountedInlineSlot();
  }

  private isFormSubmitButtonVisible(isVdrRoom: boolean): boolean {
    if (isVdrRoom) return false;
    return (
      this.isSubmitOnlyMode ||
      this.file.rootRoomType === "filling_forms_room" ||
      this.file.rootFolderType === "forms_root" ||
      (this.openCfg.permissions.fillForms && !this.openCfg.permissions.edit) ||
      Boolean(this.file.formTemplateFileId)
    );
  }

  private appendPluginAndAiHeaderButtons(slot: HTMLElement): void {
    for (const plugin of this.editorPlugins) {
      const plgBtn = this.makeInlineBtn(`🧩 ${plugin.name}`, "ds-btn-secondary ds-btn-xs ds-editor-plugin-btn", () => {
        openEditorPluginSandboxModal(plugin, this.file.id, this.file.title, {
          readOnly: this.isEditorPluginReadOnly()
        });
      });
      plgBtn.dataset.pluginId = plugin.id;
      slot.appendChild(plgBtn);
    }
    if (this.canShowEditorAskAiButton()) {
      const askAiBtn = this.makeInlineBtn(
        t("docspace.aiForms.askAiBtn"),
        "ds-btn-secondary ds-btn-xs ds-editor-ask-ai-btn",
        () => this.openEditorInlineAiDrawer()
      );
      askAiBtn.dataset.action = "editor-ask-ai";
      slot.appendChild(askAiBtn);
    }
  }

  private buildOverflowMenuItems(): ContextMenuEntry[] {
    const items: ContextMenuEntry[] = [];
    const hasAuthToken = Boolean(this.api.getAccessToken());
    const canRename =
      !this.isHistoricalPreview &&
      Boolean(this.openCfg.permissions.edit) &&
      !this.isMutationBlockedByLockOrArchive();
    if (canRename) {
      items.push(ctxItem("ed-rename-doc", t("docspace.contextMenu.rename"), createActionSvgIcon("rename", 15), () => {
        this.openRenameDocumentPrompt();
      }));
    }
    this.appendLockToggleMenuItemIfAllowed(items, hasAuthToken);
    if (!this.isHistoricalPreview && hasAuthToken) {
      items.push(ctxItem("ed-version-history", t("docspace.inspector.tabVersions"), createActionSvgIcon("history", 15), () => {
        void this.openVersionHistoryFromEditor().catch(notifyRequestError);
      }));
    }
    if (hasAuthToken && this.canDownloadLocalBackup()) {
      items.push(ctxItem("ed-save-copy", t("docspace.editor.saveCopyBtn"), createActionSvgIcon("copy", 15), () => {
        this.openSaveCopyModal();
      }));
    }
    this.appendRoomAndPluginOverflowItems(items);
    return items;
  }

  private appendLockToggleMenuItemIfAllowed(items: ContextMenuEntry[], hasAuthToken: boolean): void {
    const canToggleLock =
      !this.isHistoricalPreview &&
      !this.isSubmitOnlyMode &&
      hasAuthToken &&
      !this.isMutationBlockedByLockOrArchive() &&
      Boolean(this.openCfg.permissions.protect || this.openCfg.permissions.edit || this.file.capabilities?.canManageAcl);
    if (!canToggleLock) return;
    const isNowLocked = Boolean(this.openCfg.isLocked || this.file.isLocked);
    const lockLabel = isNowLocked
      ? hostText("docspace.r7.unlockDocAction", "解锁文档", "Unlock Document")
      : hostText("docspace.r7.lockDocAction", "锁定文档", "Lock Document");
    items.push(ctxItem("ed-toggle-lock", lockLabel, createActionSvgIcon("lock", 15), () => {
      void this.toggleDocumentLockFromEditor().catch(notifyRequestError);
    }));
  }

  private canShowVdrRoleWorkflowEntry(): boolean {
    if (this.isHistoricalPreview || this.file.rootRoomType !== "virtual_data_room") return false;
    if (!this.api.getAccessToken()) return false;
    if (this.file.capabilities?.canManageRoom || this.file.capabilities?.canManageAcl) return true;
    if (this.hasAssignedVdrRoleStep || Boolean(this.activeVdrTurnRole)) return true;
    return Boolean(this.openCfg.permissions.edit || this.openCfg.permissions.fillForms);
  }

  private appendRoomAndPluginOverflowItems(items: ContextMenuEntry[]): void {
    const isFormRoom = this.file.rootRoomType === "filling_forms_room" || this.file.rootFolderType === "forms_root";
    if (!this.isHistoricalPreview && this.file.capabilities?.canManageAcl && isFormRoom && this.file.rootFolderType !== "archive_root") {
      items.push(ctxItem("ed-share-form", t("docspace.editor.shareFormDialogBtn"), createActionSvgIcon("share", 15), () => {
        openShareFormFourGridModal(this.api, this.file);
      }));
    }
    if (this.canShowVdrRoleWorkflowEntry()) {
      items.push(ctxItem("ed-vdr-role", t("docspace.editor.roleMappingBtn"), createActionSvgIcon("lock", 15), () => {
        void openVdrRoleWorkflowModal(
          this.api,
          this.file,
          () => {
            void this.probeAndAdvanceVdrTurn();
          },
          async () => {
            await this.flushAndSaveBeforeVdrStepSubmit();
          }
        );
      }));
    }
    for (const plugin of this.editorPlugins) {
      items.push(ctxItem(`ed-plugin-${plugin.id}`, `🧩 ${plugin.name}`, createActionSvgIcon("copy", 15), () => {
        openEditorPluginSandboxModal(plugin, this.file.id, this.file.title, {
          readOnly: this.isEditorPluginReadOnly()
        });
      }));
    }
  }

  private async toggleDocumentLockFromEditor(): Promise<void> {
    if (this.isMutationBlockedByLockOrArchive()) return;
    const nextLocked = !Boolean(this.openCfg.isLocked || this.file.isLocked);
    if (nextLocked) {
      this.bridge.flushPendingSave?.();
      if (this.hasUnsavedMeaningfulChanges()) {
        await this.saveToDocSpaceNow(true);
      }
    }
    await this.api.toggleFileLock(this.file.id, nextLocked);
    this.openCfg.isLocked = nextLocked;
    this.file.isLocked = nextLocked;
    const toastMsg = nextLocked
      ? hostText("docspace.r7.docLockedToast", "文档已锁定", "Document locked")
      : hostText("docspace.r7.docUnlockedToast", "文档已解锁", "Document unlocked");
    this.bridge.showToast(toastMsg);
    this.refreshMountedInlineSlot();
  }

  private openRenameDocumentPrompt(): void {
    if (this.isMutationBlockedByLockOrArchive() || !this.openCfg.permissions.edit) return;
    openSingleInputModal(
      t("docspace.contextMenu.rename"),
      t("docspace.actions.colName"),
      this.file.title,
      "",
      async (nextTitle) => {
        if (this.isMutationBlockedByLockOrArchive()) return;
        const updated = await this.api.renameFile(this.file.id, nextTitle);
        this.applyFileRenamedUpdate(updated.title);
      }
    );
  }

  private async openVersionHistoryFromEditor(): Promise<void> {
    const perms = this.getPermissions();
    await openEditorVersionHistoryModal(this.api, this.file, {
      canDownload: Boolean(perms.download && this.file.capabilities?.canDownload !== false),
      canRestore: Boolean(perms.edit) && !this.isMutationBlockedByLockOrArchive(),
      onPreviewVersion: (ver) => {
        void this.saveBeforeEnteringPreviewAndLaunch(ver).catch(notifyRequestError);
      },
      onRestoredVersion: async (restored) => {
        await this.reloadLatestKernelAfterVersionRestore(restored);
      }
    });
  }

  private async saveBeforeEnteringPreviewAndLaunch(versionNumber: number): Promise<void> {
    if (this.hasUnsavedMeaningfulChanges()) {
      await this.saveToDocSpaceNow(true);
    }
    await openHistoricalVersionPreview(this.api, this.file, versionNumber);
  }

  private async reloadLatestKernelAfterVersionRestore(restored: FileEntry): Promise<void> {
    if (this.isDisposed) return;
    this.openCfg.currentVersion = restored.currentVersion;
    this.openCfg.versionGroup = restored.versionGroup;
    this.file.currentVersion = restored.currentVersion;
    this.file.versionGroup = restored.versionGroup;
    const latestBytes = await this.downloadCurrentEditorBytes();
    if (this.isDisposed) return;
    if (this.bridge.reloadFileBytesInPlace) {
      await this.bridge.reloadFileBytesInPlace(this.file, latestBytes);
    } else {
      await this.bridge.openFileBytesInKernel(this.file, latestBytes, Boolean(this.policyGuard?.isReadOnly()));
    }
    if (this.isDisposed) return;
    this.bridge.clearPendingAutosave?.();
    this.policyGuard?.syncDomReadOnlyLock();
    this.bridge.markBaselineSaved?.();
    this.hasUnsavedLocalChanges = false;
    (this.collabSocket as ExtendedCollabSocket | null)?.setBaseVersion?.(restored.currentVersion);
    this.collabSocket?.resetSeqNum();
    this.refreshMountedInlineSlot();
  }

  private async probeAndAdvanceVdrTurn(): Promise<void> {
    if (this.file.rootRoomType !== "virtual_data_room" || !this.api.getAccessToken()) return;
    const [me, roles] = await Promise.all([
      this.api.request<UserProfile>("GET", "/api/v1/auth/me", undefined, true).catch(() => null),
      this.api.request<VdrRoleStateDto[]>("GET", `/api/v1/forms/${encodeURIComponent(this.file.id)}/roles`).catch(() => [])
    ]);
    if (this.isDisposed || this.isClosingSession || !me) return;
    if (roles.length === 0) {
      this.hasAssignedVdrRoleStep = false;
      this.isVdrTurnBlockedReadOnly = false;
      this.activeVdrTurnRole = "";
      this.vdrWorkflowBadge = "";
      this.refreshMountedInlineSlot();
      return;
    }
    await this.applyResolvedVdrTurnStates(me.id, roles);
  }

  private async applyResolvedVdrTurnStates(currentUserId: string, roles: readonly VdrRoleStateDto[]): Promise<void> {
    this.hasAssignedVdrRoleStep = roles.some((st) => st.userId === currentUserId && st.state !== "Complete");
    const isAllComplete = roles.every((st) => st.state === "Complete");
    const myActiveStep = !isAllComplete
      ? roles.find((st) => st.userId === currentUserId && (st.state === "YourTurn" || st.state === "InProgress"))
      : undefined;
    if (isAllComplete || !myActiveStep) {
      this.isVdrTurnBlockedReadOnly = true;
      this.activeVdrTurnRole = "";
      const myAnyStep = roles.find((st) => st.userId === currentUserId);
      this.vdrWorkflowBadge = isAllComplete
        ? hostText("docspace.r6.vdrAllCompletedBadge", "签批已完成", "Sign-off Completed")
        : myAnyStep
          ? `${myAnyStep.roleName} · ${formatVdrRoleStateLabel(myAnyStep.state)}`
          : hostText("docspace.r6.vdrWaitingTurnBadge", "等待签批顺位", "Awaiting Sign-off Turn");
      this.policyGuard?.enforceReadOnlyNow();
      this.bridge.onEditableModeChanged?.(true);
      this.refreshMountedInlineSlot();
      return;
    }
    this.isVdrTurnBlockedReadOnly = false;
    if (myActiveStep.state === "YourTurn") {
      await this.api
        .request("POST", `/api/v1/forms/${encodeURIComponent(this.file.id)}/roles/${encodeURIComponent(myActiveStep.roleName)}`, { action: "open" })
        .catch(() => null);
      if (this.isDisposed || this.isClosingSession) return;
    }
    this.activeVdrTurnRole = myActiveStep.roleName;
    this.vdrWorkflowBadge = `${myActiveStep.roleName} · ${formatVdrRoleStateLabel("InProgress")}`;
    this.refreshMountedInlineSlot();
  }

  private async flushAndSaveBeforeVdrStepSubmit(): Promise<void> {
    this.bridge.flushPendingSave?.();
    if (this.hasUnsavedMeaningfulChanges()) {
      await this.saveToDocSpaceNow(true);
    }
  }

  private async completeActiveVdrRoleTurn(): Promise<void> {
    const roleName = this.activeVdrTurnRole;
    if (!roleName) return;
    await this.flushAndSaveBeforeVdrStepSubmit();
    await this.api.request(
      "POST",
      `/api/v1/forms/${encodeURIComponent(this.file.id)}/roles/${encodeURIComponent(roleName)}`,
      { action: "submit" }
    );
    this.activeVdrTurnRole = "";
    this.bridge.showToast(hostText("docspace.r6.vdrRoleDoneToast", "已完成本角色签批", "Role sign-off completed"));
    await this.probeAndAdvanceVdrTurn();
  }

  private async sendCallbackSavePayload(status: number): Promise<void> {
    const contentBase64 = await this.bridge.exportActiveDocumentBase64();
    const saveComment = status === CALLBACK_MUST_SAVE
      ? hostText("docspace.r8.versionAutoSavedComment", "退出会话自动保存", "Auto-saved on session close")
      : hostText("docspace.r8.versionManualSaveComment", "手动保存", "Manual save");
    const saved = await this.api.request<{ currentVersion?: number; versionGroup?: number }>(
      "POST",
      `/api/v1/editor/${encodeURIComponent(this.file.id)}/callback`,
      {
        status,
        forcesaveType: status === CALLBACK_FORCESAVE ? 1 : 0,
        comment: saveComment,
        contentBase64
      }
    );
    if (saved?.currentVersion) {
      this.openCfg.currentVersion = saved.currentVersion;
      this.file.currentVersion = saved.currentVersion;
      (this.collabSocket as ExtendedCollabSocket | null)?.setBaseVersion?.(saved.currentVersion);
    }
    if (saved?.versionGroup) {
      this.openCfg.versionGroup = saved.versionGroup;
      this.file.versionGroup = saved.versionGroup;
    }
    this.collabSocket?.resetSeqNum();
  }

  private async performCallbackSave(status: number): Promise<void> {
    if (
      this.isLoadFailedBlocked ||
      this.policyGuard?.isReadOnly() ||
      this.isHistoricalPreview ||
      this.isSubmitOnlyMode
    ) {
      return;
    }
    this.isSavingCallbackInFlight = true;
    const savePromise = this.sendCallbackSavePayload(status);
    this.activeSavePromise = savePromise;
    try {
      await savePromise;
    } finally {
      if (this.activeSavePromise === savePromise) {
        this.activeSavePromise = null;
      }
      this.isSavingCallbackInFlight = false;
      const queuedReload = this.deferredReloadNotice;
      this.deferredReloadNotice = null;
      if (queuedReload && !this.isDisposed) {
        this.reconcileIncomingRemoteVersionNotice(queuedReload, true);
      }
    }
  }

  openSaveCopyModal(): void {
    if (!this.api.getAccessToken()) {
      this.bridge.showToast(t("docspace.editor.copyBlockedToast"));
      return;
    }
    if (!this.canDownloadLocalBackup()) {
      this.bridge.showToast(t("docspace.editor.copyBlockedToast"));
      return;
    }
    const extCfg = this.openCfg as ExtendedEditorOpenConfig;
    const preferredFolderId = this.file.folderId || extCfg.folderId || "";
    const canWriteCurrent = Boolean(this.file.capabilities?.canCreateContent || extCfg.canCreateInFolder);
    openFolderPickerModal(
      this.api,
      t("docspace.editor.saveCopyBtn"),
      t("docspace.actions.copyHere"),
      async (destFolderId) => {
        await this.uploadDocumentCopyToFolder(destFolderId);
      }
    );
    preselectFolderInPickerModal(preferredFolderId, canWriteCurrent, async (quickFolderId) => {
      await this.uploadDocumentCopyToFolder(quickFolderId);
    });
  }

  private async uploadDocumentCopyToFolder(targetFolderId: string): Promise<void> {
    if (!targetFolderId) return;
    const b64 = await this.bridge.exportActiveDocumentBase64();
    const bytes = decodeBase64ToBytes(b64);
    const suffix = biText("_副本", "_copy");
    const dotIdx = this.file.title.lastIndexOf(".");
    const copyName = dotIdx > 0
      ? `${this.file.title.slice(0, dotIdx)}${suffix}${this.file.title.slice(dotIdx)}`
      : `${this.file.title}${suffix}`;
    await this.api.uploadFileInChunks(
      targetFolderId,
      { name: copyName, size: bytes.byteLength, arrayBuffer: async () => bytes.slice().buffer },
      "duplicate",
      () => undefined
    );
    this.bridge.showToast(t("docspace.editor.savedCopyToast"));
  }

  private validateFallbackDomAndSnapshot(collected: Record<string, string>): boolean {
    if (this.bridge.validateFormBeforeSubmit) {
      const verdict = this.bridge.validateFormBeforeSubmit();
      if (!verdict.valid) {
        this.bridge.showToast(verdict.reason || biText("请先完整填写表单必填内容", "Please complete required fields"));
        return false;
      }
      return true;
    }
    if (!checkFallbackDomRequiredAndNonEmpty(collected, (msg) => this.bridge.showToast(msg))) {
      return false;
    }
    return true;
  }

  private async handleFormSubmit(): Promise<void> {
    if (this.isSubmittingForm || this.isFormSubmittedLocked) return;
    this.bridge.flushPendingSave?.();
    const fullSnapshot = this.bridge.collectFormSubmissionSnapshot?.();
    const collected = fullSnapshot?.fields ?? this.bridge.collectFormFieldsSnapshot?.() ?? {};
    if (!this.validateFallbackDomAndSnapshot(collected)) return;
    this.isSubmittingForm = true;
    this.refreshMountedInlineSlot();
    try {
      if (this.openCfg.permissions.edit && !this.isSubmitOnlyMode && this.hasUnsavedMeaningfulChanges()) {
        await this.performCallbackSave(CALLBACK_FORCESAVE).catch(() => undefined);
        this.bridge.markBaselineSaved?.();
        this.hasUnsavedLocalChanges = false;
      }
      const fieldOrder = fullSnapshot?.fieldOrder ?? Object.keys(collected);
      const contentBase64 = await this.bridge.exportActiveDocumentBase64();
      const targetTemplateId = this.file.formTemplateFileId || this.file.id;
      await submitFormAndShowCompletedView(
        this.api,
        targetTemplateId,
        collected,
        () => {
          void this.closeSessionAndReturnToSpace(false);
        },
        contentBase64,
        fieldOrder
      );
      this.isFormSubmittedLocked = true;
      this.hasUnsavedLocalChanges = false;
      this.bridge.clearSubmitModeFormDraft?.(this.file.id, this.resolveFormDraftScopeKey());
      if (this.isSubmitOnlyMode) {
        this.policyGuard?.enforceReadOnlyNow();
        this.bridge.onEditableModeChanged?.(true);
      }
    } finally {
      this.isSubmittingForm = false;
      this.refreshMountedInlineSlot();
    }
  }

  private makeInlineBtn(label: string, variant: string, onClick: () => void): HTMLButtonElement {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `ds-btn ${variant}`;
    btn.textContent = label;
    btn.addEventListener("click", onClick);
    return btn;
  }
}

function decodeBase64ToBytes(base64Str: string): Uint8Array {
  const binStr = atob(base64Str);
  const bytes = new Uint8Array(binStr.length);
  for (let i = 0; i < binStr.length; i += 1) {
    bytes[i] = binStr.charCodeAt(i);
  }
  return bytes;
}

let activeToastFallbackBridge: ((msg: string) => void) | null = null;

export function registerEditorToastNotifier(notifier: ((msg: string) => void) | null): void {
  activeToastFallbackBridge = notifier;
}

function focusAndMarkInvalidControl(targetEl: HTMLElement | null): void {
  if (!targetEl) return;
  targetEl.classList?.add("wo-form-field-invalid");
  targetEl.setAttribute?.("aria-invalid", "true");
  targetEl.scrollIntoView?.({ behavior: "smooth", block: "center" });
  const nested = typeof targetEl.querySelector === "function"
    ? targetEl.querySelector<HTMLElement>("input, select, textarea")
    : null;
  (nested ?? targetEl).focus?.();
}

function isFallbackRequiredNodeEmpty(reqEl: HTMLElement): boolean {
  const tag = (reqEl.tagName || "").toLowerCase();
  const inputEl = tag === "input" ? (reqEl as HTMLInputElement) : reqEl.querySelector?.("input");
  if (inputEl) {
    const inType = (inputEl.type || "").toLowerCase();
    if (inType === "checkbox" || inType === "radio") return !inputEl.checked;
    return (inputEl.value ?? "").trim().length === 0;
  }
  const selectEl = tag === "select" ? (reqEl as HTMLSelectElement) : reqEl.querySelector?.("select");
  if (selectEl) return (selectEl.value ?? "").trim().length === 0;
  const areaEl = tag === "textarea" ? (reqEl as HTMLTextAreaElement) : reqEl.querySelector?.("textarea");
  if (areaEl) return (areaEl.value ?? "").trim().length === 0;
  return (reqEl.textContent ?? "").replace(/\u200B/g, "").trim().length === 0;
}

function checkFallbackDomRequiredAndNonEmpty(
  collected: Record<string, string>,
  notifyToast: (msg: string) => void
): boolean {
  if (typeof document !== "undefined") {
    const rootScope = document.getElementById("wo-writer-active-page") ?? document.getElementById("wo-app-root") ?? document.body;
    const reqNodes = Array.from(
      rootScope.querySelectorAll<HTMLElement>('[required], [aria-required="true"], [data-wo-required="true"]')
    );
    for (const reqEl of reqNodes) {
      if (isFallbackRequiredNodeEmpty(reqEl)) {
        focusAndMarkInvalidControl(reqEl);
        notifyToast(biText("请先填写未完成的必填项后再提交表单", "Please complete all required fields before submitting"));
        return false;
      }
    }
  }
  const hasFilled = Object.values(collected).some((val) => {
    const trimmed = String(val ?? "").trim();
    return trimmed.length > 0 && trimmed !== "false";
  });
  if (!hasFilled) {
    if (typeof document !== "undefined") {
      const firstCtrl = document.querySelector<HTMLElement>(
        "[data-wo-cc], [data-wo-form-field], input, textarea, select, td[data-coord]"
      );
      focusAndMarkInvalidControl(firstCtrl);
    }
    notifyToast(biText("表单尚未填写任何有效内容，请填写后再提交", "Form cannot be submitted empty"));
    return false;
  }
  return true;
}

function cleanupResidualEditorModals(): void {
  if (typeof document === "undefined") return;
  const residualList = document.querySelectorAll<HTMLElement & { __dsCleanupModal?: () => void }>(
    '[data-editor-modal="true"], [data-editor-plugin-modal], [data-plugin-id].ds-modal-backdrop, #ds-save-failure-recovery-modal, #ds-collab-version-conflict-modal, #wo-wpp-presenter-overlay'
  );
  residualList.forEach((modalEl) => {
    modalEl.__dsCleanupModal?.();
    modalEl.remove();
  });
}

function probeCollabConnectionStatus(
  collabSocket: DocSpaceCollabSocket,
  shouldReconnect = true,
  currentStatus: CollabConnectionStatus = "reconnecting"
): CollabConnectionStatus {
  if (!shouldReconnect) return "offline";
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return "offline";
  }
  const rawSocket = (collabSocket as unknown as { socket?: WebSocket | null }).socket;
  if (!rawSocket) {
    return currentStatus === "offline" ? "offline" : "reconnecting";
  }
  if (typeof WebSocket !== "undefined" && rawSocket.readyState === WebSocket.OPEN) {
    return "online";
  }
  return "reconnecting";
}

function buildCollabConnIndicatorBadge(status: CollabConnectionStatus): HTMLElement {
  const badge = document.createElement("span");
  badge.className = "ds-pin-badge ds-collab-conn-badge";
  badge.dataset.collabStatus = status;
  const textLabel =
    status === "online"
      ? hostText("docspace.editor.collabStatusOnline", "在线", "Online")
      : status === "reconnecting"
        ? hostText("docspace.editor.collabStatusReconnecting", "重连中", "Reconnecting")
        : hostText("docspace.editor.collabStatusOffline", "离线", "Offline");
  const dotSpan = document.createElement("span");
  dotSpan.className = `ds-collab-conn-dot is-${status}`;
  dotSpan.setAttribute("aria-hidden", "true");
  dotSpan.style.marginRight = "4px";
  badge.append(dotSpan, document.createTextNode(textLabel));
  return badge;
}

function preselectFolderInPickerModal(
  preferredFolderId: string,
  canWriteCurrent: boolean,
  onQuickSaveCurrent: (folderId: string) => Promise<void>
): void {
  if (typeof document === "undefined" || typeof window === "undefined") return;
  const modalBackdrop = document.body.lastElementChild as HTMLElement | null;
  const modalBox = modalBackdrop?.querySelector<HTMLElement>(".ds-modal");
  if (!modalBackdrop || !modalBox) return;
  if (preferredFolderId && canWriteCurrent) {
    const quickBtn = document.createElement("button");
    quickBtn.type = "button";
    quickBtn.className = "ds-btn ds-btn-secondary ds-btn-xs";
    quickBtn.style.alignSelf = "flex-start";
    quickBtn.textContent = hostText("docspace.editor.saveToCurrentDirQuickBtn", "直接保存到当前所在目录", "Save Directly to Current Folder");
    quickBtn.addEventListener("click", () => {
      quickBtn.disabled = true;
      void onQuickSaveCurrent(preferredFolderId)
        .then(() => modalBackdrop.remove())
        .catch((err: unknown) => {
          quickBtn.disabled = false;
          notifyRequestError(err);
        });
    });
    modalBox.insertBefore(quickBtn, modalBox.querySelector(".ds-picker-crumbs"));
  }
  window.setTimeout(() => {
    const targetRow = preferredFolderId
      ? modalBox.querySelector<HTMLElement>(`.ds-picker-row[data-picker-id="${preferredFolderId}"]`)
      : null;
    const fallbackRow = modalBox.querySelector<HTMLElement>(".ds-picker-row:not(.is-disabled-dest)");
    (targetRow ?? fallbackRow)?.click();
  }, 160);
}

type ShareCredentialAwareApi = DocSpaceApiClient & {
  getFileShareCredential?: (id: string) => { shareToken: string; password?: string } | undefined;
  fetchVersionBytesForPreview?: (id: string, ver: number) => Promise<Uint8Array>;
};

function extractCollabMessageVersion(msg: CollabSocketMessage): number {
  if (typeof msg.currentVersion === "number" && msg.currentVersion > 0) {
    return Math.floor(msg.currentVersion);
  }
  if (typeof msg.version === "number" && msg.version > 0) {
    return Math.floor(msg.version);
  }
  return 0;
}

function buildCollabProbeRequestHeaders(creds: CollabAuthCredentials): Record<string, string> {
  const headers: Record<string, string> = {};
  if (creds.accessToken) headers.Authorization = `Bearer ${creds.accessToken}`;
  if (creds.linkToken) headers["X-DocSpace-Link-Token"] = creds.linkToken;
  if (creds.linkPasswordToken) headers["X-DocSpace-Link-Password-Token"] = creds.linkPasswordToken;
  if (creds.shareToken) headers["X-DocSpace-Share-Token"] = creds.shareToken;
  if (creds.sharePassword) headers["X-DocSpace-Share-Password"] = creds.sharePassword;
  return headers;
}

export function resolveCollabExternalCredentials(
  api: DocSpaceApiClient,
  file: FileEntry
): CollabAuthCredentials {
  const extCreds = api.getExternalLinkCredentials();
  const fileCred = (api as ShareCredentialAwareApi).getFileShareCredential?.(file.id);
  const shareToken = fileCred?.shareToken || (!extCreds.linkToken ? file.shareLinkToken || "" : "");
  const linkToken = extCreds.linkToken || shareToken;
  const linkPasswordToken = extCreds.linkPasswordToken || "";
  const sharePassword = fileCred?.password || "";
  return {
    accessToken: api.getAccessToken(),
    linkToken,
    linkPasswordToken,
    shareToken,
    sharePassword
  };
}

async function fetchEditorProtectedStreamBytes(
  api: DocSpaceApiClient,
  file: FileEntry,
  basePath: string,
  ticket: string,
  errCode: string
): Promise<Uint8Array> {
  const creds = resolveCollabExternalCredentials(api, file);
  const headers = buildCollabProbeRequestHeaders(creds);
  headers["X-DocSpace-Editor-Fetch"] = "1";
  if (ticket) {
    headers["X-DocSpace-Editor-Ticket"] = ticket;
  }
  const sep = basePath.includes("?") ? "&" : "?";
  const finalUrl = ticket ? `${basePath}${sep}editorTicket=${encodeURIComponent(ticket)}` : basePath;
  const resp = await fetch(finalUrl, { method: "GET", headers, credentials: "same-origin" });
  if (!resp.ok) {
    throw new DocSpaceApiError(resp.status, errCode, `Load editor stream failed (${resp.status})`);
  }
  return new Uint8Array(await resp.arrayBuffer());
}

async function fetchHistoricalVersionBytes(
  api: DocSpaceApiClient,
  file: FileEntry,
  versionNumber: number,
  ticket = ""
): Promise<Uint8Array> {
  const extApi = api as ShareCredentialAwareApi;
  if (!ticket && typeof extApi.fetchVersionBytesForPreview === "function") {
    return extApi.fetchVersionBytesForPreview(file.id, versionNumber);
  }
  const baseUrl = `/api/v1/files/${encodeURIComponent(file.id)}/versions/${versionNumber}/download?editorRead=1`;
  return fetchEditorProtectedStreamBytes(api, file, baseUrl, ticket, "VERSION_DOWNLOAD_FAILED");
}

function biText(zh: string, en: string): string {
  return getLocale() === "en-US" ? en : zh;
}

function formatPeerDisplayName(raw: string): string {
  const clean = (raw || "").trim();
  if (!clean) return biText("协作者", "Collaborator");
  const lower = clean.toLowerCase();
  if (lower === "guest" || lower === "guest collaborator" || lower === "external visitor" || clean === "访客") {
    return biText("访客", "Guest");
  }
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(clean)) {
    return `${biText("成员#", "Member#")}${clean.slice(0, 4)}`;
  }
  return clean;
}

function makeBadge(text: string): HTMLElement {
  const span = document.createElement("span");
  span.className = "ds-pin-badge";
  span.textContent = text;
  return span;
}

function extractRenamedTitleFromCollabMsg(msg: CollabSocketMessage): string {
  if (typeof msg.payload?.title === "string" && msg.payload.title.trim()) {
    return msg.payload.title;
  }
  if (typeof msg.payload?.newTitle === "string" && msg.payload.newTitle.trim()) {
    return msg.payload.newTitle;
  }
  const topTitle = (msg as { title?: unknown }).title;
  return typeof topTitle === "string" ? topTitle : "";
}

type CleanableHostBackdrop = HTMLElement & {
  __dsCleanupModal?: () => void;
  __dsRequestClose?: () => void;
};

let hostDialogModalSeq = 1;

function closeExistingHostModalById(elementId: string): void {
  if (typeof document === "undefined") return;
  const existing = document.getElementById(elementId) as CleanableHostBackdrop | null;
  if (!existing) return;
  if (typeof existing.__dsCleanupModal === "function") {
    existing.__dsCleanupModal();
    return;
  }
  existing.remove();
}

function mountHostDialogModalLifecycle(
  backdrop: HTMLElement,
  modal: HTMLElement,
  heading: HTMLElement,
  titlePrefix: string
): () => void {
  const titleId = `${titlePrefix}-${hostDialogModalSeq++}`;
  heading.id = titleId;
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");
  modal.setAttribute("aria-labelledby", titleId);
  document.body.appendChild(backdrop);
  const releaseTrap = installModalFocusTrap(backdrop, modal);
  let isClosed = false;
  const onEscapeKey = (keyEv: KeyboardEvent): void => {
    if (keyEv.key !== "Escape") return;
    const openBackdrops = document.querySelectorAll(".ds-modal-backdrop");
    if (openBackdrops.length > 0 && openBackdrops[openBackdrops.length - 1] !== backdrop) return;
    keyEv.preventDefault();
    keyEv.stopPropagation();
    closeDialog();
  };
  const closeDialog = (): void => {
    if (isClosed) return;
    isClosed = true;
    if (typeof window !== "undefined") window.removeEventListener("keydown", onEscapeKey, true);
    releaseTrap();
    backdrop.remove();
  };
  (backdrop as CleanableHostBackdrop).__dsCleanupModal = closeDialog;
  (backdrop as CleanableHostBackdrop).__dsRequestClose = closeDialog;
  if (typeof window !== "undefined") window.addEventListener("keydown", onEscapeKey, true);
  return closeDialog;
}
