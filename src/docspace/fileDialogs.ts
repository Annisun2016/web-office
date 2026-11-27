import { getLocale, t } from "../i18n/core";
import { createStandardModalShell, setModalBackdropBusy } from "./adminModals";
import type { DocSpaceApiClient } from "./apiClient";
import { notifyRequestError, showDocSpaceToast } from "./floatingProgress";
import { isNonOfficePreviewFile, resolveNormalizedFileExtension } from "./mediaTextAndCodeView";
import type { FileEntry, FolderEntry } from "./types";
import { createFolderVisualBadge, formatFolderDisplayTitle } from "./uiIcons";

export function confirmDangerAsyncModal(
  title: string,
  description: string,
  confirmLabel: string
): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let isSettled = false;
    const { backdrop, modal, closeBtn } = createStandardModalShell(title, { widthPx: 440, closeOnBackdrop: false });
    const descEl = Object.assign(document.createElement("p"), { className: "ds-acl-sub", textContent: description });
    descEl.style.margin = "0";
    const finish = (accepted: boolean): void => {
      if (isSettled) return;
      isSettled = true;
      document.removeEventListener("keydown", onEscKey, true);
      backdrop.remove();
      resolve(accepted);
    };
    const onEscKey = (keyEv: KeyboardEvent): void => {
      if (keyEv.key !== "Escape") return;
      keyEv.preventDefault();
      keyEv.stopPropagation();
      finish(false);
    };
    bindConfirmAsyncModalControls(modal, backdrop, closeBtn, descEl, confirmLabel, finish);
    document.addEventListener("keydown", onEscKey, true);
  });
}

function bindConfirmAsyncModalControls(
  modal: HTMLElement,
  backdrop: HTMLElement,
  closeBtn: HTMLButtonElement,
  descEl: HTMLElement,
  confirmLabel: string,
  finish: (accepted: boolean) => void
): void {
  const actions = Object.assign(document.createElement("div"), { className: "ds-modal-actions" });
  const cancelBtn = makeModalBtn(t("docspace.actions.cancel"), "ds-btn-ghost", () => finish(false));
  cancelBtn.dataset.confirmCancel = "1";
  const okBtn = makeModalBtn(confirmLabel, "ds-btn-danger", () => finish(true));
  okBtn.dataset.confirmAccept = "1";
  actions.append(cancelBtn, okBtn);
  modal.append(descEl, actions);
  closeBtn.dataset.modalClose = "1";
  closeBtn.addEventListener("click", () => finish(false));
  (backdrop as HTMLElement & { __dsRequestClose?: () => void }).__dsRequestClose = () => finish(false);
  backdrop.addEventListener("click", (mouseEv) => {
    if (mouseEv.target === backdrop) finish(false);
  });
  queueMicrotask(() => cancelBtn.focus());
}

export function openConfirmDangerModal(
  title: string,
  description: string,
  confirmLabel: string,
  onConfirm: () => Promise<void> | void
): void {
  const { backdrop, modal } = createStandardModalShell(title, { widthPx: 440, closeOnBackdrop: true });
  const descEl = document.createElement("p");
  descEl.className = "ds-acl-sub";
  descEl.style.margin = "0";
  descEl.textContent = description;

  const actions = document.createElement("div");
  actions.className = "ds-modal-actions";
  const cancelBtn = makeModalBtn(t("docspace.actions.cancel"), "ds-btn-ghost", () => {
    if (backdrop.dataset.modalBusy !== "1") backdrop.remove();
  });
  const okBtn = makeModalBtn(confirmLabel, "ds-btn-danger", () => {
    if (okBtn.disabled || backdrop.dataset.modalBusy === "1") return;
    okBtn.disabled = true;
    setModalBackdropBusy(backdrop, true);
    void Promise.resolve()
      .then(() => onConfirm())
      .then(() => backdrop.remove())
      .catch((err: unknown) => {
        if (backdrop.isConnected) {
          setModalBackdropBusy(backdrop, false);
          okBtn.disabled = false;
        }
        notifyRequestError(err);
      });
  });
  actions.append(cancelBtn, okBtn);
  modal.append(descEl, actions);
  queueMicrotask(() => cancelBtn.focus());
}

export interface FolderPickerModalOptions {
  forbidAiKnowledgeTarget?: boolean;
}

interface FolderPickerRuntime {
  api: DocSpaceApiClient;
  backdrop: HTMLElement;
  crumbBar: HTMLElement;
  listBox: HTMLElement;
  errEl: HTMLElement;
  okBtn: HTMLButtonElement;
  disabledIds: ReadonlySet<string>;
  blockedSubtreeIds: ReadonlySet<string>;
  hasExplicitSubtreeSet: boolean;
  forbidAiKnowledgeTarget: boolean;
  aiKnowledgeIds: Set<string>;
  currentFolderId: string;
  selectedFolderId: string;
  hasBlockedAncestor: boolean;
  requestSeq: number;
}

export function openFolderPickerModal(
  api: DocSpaceApiClient,
  title: string,
  confirmLabel: string,
  onSelected: (targetFolderId: string) => Promise<void> | void,
  disabledFolderIds?: ReadonlySet<string>,
  blockedSubtreeIds?: ReadonlySet<string>,
  options?: FolderPickerModalOptions
): void {
  const { backdrop, modal, closeBtn } = createStandardModalShell(title, { widthPx: 480, closeOnBackdrop: true });
  const crumbBar = Object.assign(document.createElement("div"), { className: "ds-picker-crumbs" });
  const listBox = Object.assign(document.createElement("div"), { className: "ds-picker-list" });
  listBox.setAttribute("role", "listbox");
  const errEl = Object.assign(document.createElement("div"), { className: "ds-auth-error" });
  const footer = buildPickerFooterActions(backdrop, confirmLabel, errEl, () => resolveEffectiveDestId(rt), onSelected);
  const resolvedDisabled = disabledFolderIds ?? new Set<string>();
  const rt: FolderPickerRuntime = {
    api,
    backdrop,
    crumbBar,
    listBox,
    errEl,
    okBtn: footer.okBtn,
    disabledIds: resolvedDisabled,
    blockedSubtreeIds: blockedSubtreeIds ?? resolvedDisabled,
    hasExplicitSubtreeSet: blockedSubtreeIds !== undefined,
    forbidAiKnowledgeTarget: Boolean(options?.forbidAiKnowledgeTarget),
    aiKnowledgeIds: new Set<string>(),
    currentFolderId: "",
    selectedFolderId: "",
    hasBlockedAncestor: false,
    requestSeq: 0
  };
  modal.append(crumbBar, listBox, errEl, footer.actions);
  syncPickerSelectionGuard(rt);
  queueMicrotask(() => closeBtn.focus());
  void loadPickerRoots(rt);
}

function resolveEffectiveDestId(rt: FolderPickerRuntime): string {
  return rt.selectedFolderId || rt.currentFolderId;
}

function isFolderSubtreeBlocked(rt: FolderPickerRuntime, folderId: string): boolean {
  if (rt.forbidAiKnowledgeTarget && rt.aiKnowledgeIds.has(folderId)) return true;
  return rt.hasExplicitSubtreeSet ? rt.blockedSubtreeIds.has(folderId) : rt.disabledIds.has(folderId);
}

function syncPickerSelectionGuard(rt: FolderPickerRuntime): void {
  const destId = resolveEffectiveDestId(rt);
  if (!destId) {
    rt.okBtn.disabled = true;
    rt.errEl.textContent = "";
    return;
  }
  const isAiKnBlocked = rt.forbidAiKnowledgeTarget && rt.aiKnowledgeIds.has(destId);
  const isBlocked = isAiKnBlocked || rt.disabledIds.has(destId) || rt.hasBlockedAncestor || isFolderSubtreeBlocked(rt, destId);
  rt.okBtn.disabled = isBlocked;
  if (isAiKnBlocked) {
    rt.errEl.textContent = t("docspace.r10.forbidFolderIntoAiKnowledgeErr");
  } else if (isBlocked) {
    rt.errEl.textContent = getLocale() === "en-US"
      ? "Cannot move or copy to the source location or inside itself."
      : "不可选择原所在目录或文件夹自身及其子目录作为目标位置";
  } else {
    rt.errEl.textContent = "";
  }
}

function buildPickerFooterActions(
  backdrop: HTMLElement,
  confirmLabel: string,
  errEl: HTMLElement,
  resolveDestId: () => string,
  onSelected: (targetFolderId: string) => Promise<void> | void
): { actions: HTMLElement; okBtn: HTMLButtonElement } {
  const actions = document.createElement("div");
  actions.className = "ds-modal-actions";
  const cancelBtn = makeModalBtn(t("docspace.actions.cancel"), "ds-btn-ghost", () => {
    if (backdrop.dataset.modalBusy !== "1") backdrop.remove();
  });
  const okBtn = makeModalBtn(confirmLabel, "ds-btn-primary", () => {
    const destId = resolveDestId();
    if (!destId || okBtn.disabled || backdrop.dataset.modalBusy === "1") return;
    okBtn.disabled = true;
    cancelBtn.disabled = true;
    setModalBackdropBusy(backdrop, true);
    void Promise.resolve()
      .then(() => onSelected(destId))
      .then(() => backdrop.remove())
      .catch((err: unknown) => {
        if (backdrop.isConnected) {
          setModalBackdropBusy(backdrop, false);
          cancelBtn.disabled = false;
          okBtn.disabled = false;
        }
        errEl.textContent = err instanceof Error ? err.message : t("docspace.admin.operationFailed");
      });
  });
  actions.append(cancelBtn, okBtn);
  return { actions, okBtn };
}

async function loadPickerRoots(rt: FolderPickerRuntime): Promise<void> {
  if (rt.backdrop.dataset.modalBusy === "1") return;
  const reqSeq = ++rt.requestSeq;
  rt.currentFolderId = "";
  rt.selectedFolderId = "";
  rt.hasBlockedAncestor = false;
  rt.crumbBar.innerHTML = "";
  rt.crumbBar.appendChild(Object.assign(document.createElement("span"), { textContent: t("docspace.actions.selectDestRoot") }));
  syncPickerSelectionGuard(rt);
  const [myRes, roomsRes, formsRes, aiRes, shareRes] = await Promise.all([
    rt.api.querySection("@my").catch(() => null),
    rt.api.querySection("rooms").catch(() => null),
    rt.api.querySection("forms").catch(() => null),
    rt.api.querySection("aiagents").catch(() => null),
    rt.api.querySection("@share").catch(() => null)
  ]);
  if (reqSeq !== rt.requestSeq || !rt.backdrop.isConnected) return;
  const roots: FolderEntry[] = [];
  if (myRes?.currentFolder && myRes.currentFolder.capabilities.canCreateContent) {
    roots.push({ ...myRes.currentFolder, title: t("docspace.sections.my") });
  }
  for (const group of [roomsRes?.folders, formsRes?.folders, aiRes?.folders, shareRes?.folders]) {
    if (group) roots.push(...group.filter((item) => item.capabilities.canCreateContent));
  }
  renderPickerItems(rt, roots);
}

const PICKER_HIDDEN_ROOT_TITLES = new Set([
  "trash", "my documents", "rooms", "archive", "ai agents", "forms", "room templates", "default templates"
]);

function isSystemVirtualRootCrumb(folderType: string, title: string): boolean {
  if (folderType && folderType.endsWith("_root")) return true;
  return PICKER_HIDDEN_ROOT_TITLES.has(title.trim().toLowerCase());
}

async function loadPickerFolderChildren(rt: FolderPickerRuntime, folderId: string): Promise<void> {
  if (isFolderSubtreeBlocked(rt, folderId) || rt.backdrop.dataset.modalBusy === "1") return;
  const reqSeq = ++rt.requestSeq;
  rt.errEl.textContent = "";
  try {
    const listing = await rt.api.listFolder(folderId);
    if (reqSeq !== rt.requestSeq || !rt.backdrop.isConnected) return;
    applyPickerFolderListing(rt, folderId, listing);
  } catch (err: unknown) {
    if (reqSeq !== rt.requestSeq || !rt.backdrop.isConnected) return;
    rt.errEl.textContent = err instanceof Error && err.message ? err.message : t("docspace.admin.operationFailed");
  }
}

function applyPickerFolderListing(
  rt: FolderPickerRuntime,
  folderId: string,
  listing: { currentFolder?: FolderEntry; breadcrumbs: ReadonlyArray<{ id: string; title: string; folderType: string }>; folders: readonly FolderEntry[] }
): void {
  if (listing.currentFolder?.folderType === "ai_knowledge") {
    rt.aiKnowledgeIds.add(listing.currentFolder.id);
  }
  rt.currentFolderId = folderId;
  rt.selectedFolderId = folderId;
  const ancestorGuardSet = rt.hasExplicitSubtreeSet ? rt.blockedSubtreeIds : rt.disabledIds;
  rt.hasBlockedAncestor = listing.breadcrumbs.some((crumb) => ancestorGuardSet.has(crumb.id));
  rt.crumbBar.innerHTML = "";
  rt.crumbBar.appendChild(makeModalBtn(t("docspace.actions.selectDestRoot"), "ds-btn-ghost", () => void loadPickerRoots(rt)));
  for (const node of listing.breadcrumbs) {
    if (isSystemVirtualRootCrumb(node.folderType, node.title)) continue;
    const sep = Object.assign(document.createElement("span"), { textContent: "/" });
    const crumbBtn = makeModalBtn(formatFolderDisplayTitle(node), "ds-btn-ghost", () => void loadPickerFolderChildren(rt, node.id));
    crumbBtn.disabled = isFolderSubtreeBlocked(rt, node.id);
    rt.crumbBar.append(sep, crumbBtn);
  }
  syncPickerSelectionGuard(rt);
  renderPickerItems(rt, listing.folders.filter((item) => item.capabilities.canCreateContent));
}

function renderPickerItems(rt: FolderPickerRuntime, folders: readonly FolderEntry[]): void {
  rt.listBox.innerHTML = "";
  if (folders.length === 0) {
    const hint = Object.assign(document.createElement("div"), {
      className: "ds-kv-row",
      textContent: t("docspace.actions.emptyFolderTitle")
    });
    rt.listBox.appendChild(hint);
    return;
  }
  for (const folder of folders) {
    if (folder.folderType === "ai_knowledge") {
      rt.aiKnowledgeIds.add(folder.id);
    }
    rt.listBox.appendChild(buildPickerFolderRow(rt, folder));
  }
}

function buildPickerFolderRow(rt: FolderPickerRuntime, folder: FolderEntry): HTMLElement {
  const isAiKnBlocked = rt.forbidAiKnowledgeTarget && folder.folderType === "ai_knowledge";
  const isDisabledTarget = isAiKnBlocked || rt.disabledIds.has(folder.id);
  const cannotEnterSubtree = isFolderSubtreeBlocked(rt, folder.id);
  const isSelected = rt.selectedFolderId === folder.id;
  const row = document.createElement("div");
  row.tabIndex = 0;
  row.setAttribute("role", "option");
  row.setAttribute("aria-selected", String(isSelected));
  row.dataset.pickerId = folder.id;
  row.className = `ds-picker-row${isSelected ? " selected" : ""}${isDisabledTarget ? " is-disabled-dest" : ""}`;
  if (isDisabledTarget) {
    row.setAttribute("aria-disabled", "true");
  }
  const left = Object.assign(document.createElement("div"), { className: "ds-entry-meta" });
  const title = Object.assign(document.createElement("span"), { textContent: formatFolderDisplayTitle(folder) });
  left.append(createFolderVisualBadge(folder.folderType), title);
  const enterBtn = makeModalBtn(t("docspace.contextMenu.open"), "ds-btn-ghost", () => {
    if (!cannotEnterSubtree) void loadPickerFolderChildren(rt, folder.id);
  });
  enterBtn.disabled = cannotEnterSubtree;
  row.append(left, enterBtn);
  const selectRow = (): void => {
    if (rt.backdrop.dataset.modalBusy === "1") return;
    rt.selectedFolderId = folder.id;
    renderSelectedState(rt.listBox, folder.id);
    syncPickerSelectionGuard(rt);
  };
  row.addEventListener("click", selectRow);
  row.addEventListener("keydown", (ev: KeyboardEvent) => {
    if (ev.target !== row) return;
    if (ev.key === "Enter" || ev.key === " ") {
      ev.preventDefault();
      selectRow();
    }
  });
  row.addEventListener("dblclick", () => {
    if (!cannotEnterSubtree && rt.backdrop.dataset.modalBusy !== "1") void loadPickerFolderChildren(rt, folder.id);
  });
  return row;
}

function renderSelectedState(listBox: HTMLElement, selectedId: string): void {
  listBox.querySelectorAll<HTMLElement>(".ds-picker-row").forEach((el) => {
    const isMatch = el.dataset.pickerId === selectedId;
    el.classList.toggle("selected", isMatch);
    el.setAttribute("aria-selected", String(isMatch));
  });
}

function makeModalBtn(label: string, variant: string, onClick: () => void): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = `ds-btn ${variant}`;
  btn.textContent = label;
  btn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    onClick();
  });
  return btn;
}

export function promptModalText(
  title: string,
  labelText: string,
  options: { isPassword?: boolean; defaultValue?: string; placeholder?: string } = {}
): Promise<string | null> {
  return new Promise((resolve) => {
    let isSettled = false;
    const { backdrop, modal, closeBtn } = createStandardModalShell(title, { widthPx: 420, closeOnBackdrop: false });
    const fieldWrap = Object.assign(document.createElement("label"), { className: "ds-field" });
    const span = Object.assign(document.createElement("span"), { textContent: labelText });
    const inputEl = Object.assign(document.createElement("input"), {
      type: options.isPassword ? "password" : "text",
      className: "ds-input",
      value: options.defaultValue ?? "",
      placeholder: options.placeholder ?? ""
    });
    fieldWrap.append(span, inputEl);
    const finish = (result: string | null): void => {
      if (isSettled) return;
      isSettled = true;
      document.removeEventListener("keydown", onEscKey, true);
      backdrop.remove();
      resolve(result);
    };
    const onEscKey = (keyEv: KeyboardEvent): void => {
      if (keyEv.key === "Escape") {
        keyEv.preventDefault();
        keyEv.stopPropagation();
        finish(null);
      }
    };
    bindPromptModalActions(modal, backdrop, closeBtn, inputEl, fieldWrap, finish);
    document.addEventListener("keydown", onEscKey, true);
    queueMicrotask(() => inputEl.focus());
  });
}

function bindPromptModalActions(
  modal: HTMLElement,
  backdrop: HTMLElement,
  closeBtn: HTMLButtonElement,
  inputEl: HTMLInputElement,
  fieldWrap: HTMLElement,
  finish: (result: string | null) => void
): void {
  const actions = Object.assign(document.createElement("div"), { className: "ds-modal-actions" });
  const cancelBtn = makeModalBtn(t("docspace.actions.cancel"), "ds-btn-ghost", () => finish(null));
  const confirmBtn = makeModalBtn(t("docspace.actions.confirm"), "ds-btn-primary", () => finish(inputEl.value));
  actions.append(cancelBtn, confirmBtn);
  modal.append(fieldWrap, actions);
  closeBtn.dataset.modalClose = "1";
  closeBtn.addEventListener("click", () => finish(null));
  (backdrop as HTMLElement & { __dsRequestClose?: () => void }).__dsRequestClose = () => finish(null);
  backdrop.addEventListener("click", (mouseEv) => {
    if (mouseEv.target === backdrop) finish(null);
  });
  inputEl.addEventListener("keydown", (keyEv) => {
    if (keyEv.key === "Enter" && !keyEv.isComposing) {
      keyEv.preventDefault();
      finish(inputEl.value);
    }
  });
}

export interface DownloadAsModalOptions {
  writableFolderId?: string;
  onConvertedToFolder?: (created: FileEntry) => void;
}

export function openDownloadAsModal(
  api: DocSpaceApiClient,
  file: FileEntry,
  options?: DownloadAsModalOptions
): void {
  const modalTitle = `${t("docspace.contextMenu.downloadAs")} · ${file.title}`;
  const { backdrop, modal } = createStandardModalShell(modalTitle, { widthPx: 460, closeOnBackdrop: true });
  if (isNonOfficePreviewFile(file)) {
    renderOriginalOnlyDownloadBody(backdrop, modal, api, file);
    return;
  }
  renderConvertibleFormatsModalBody(backdrop, modal, api, file, options);
}

function renderConvertibleFormatsModalBody(
  backdrop: HTMLElement,
  modal: HTMLElement,
  api: DocSpaceApiClient,
  file: FileEntry,
  options?: DownloadAsModalOptions
): void {
  const canDownload = Boolean(file.capabilities?.canDownload);
  const writableFolderId = (options?.writableFolderId ?? "").trim();
  let activeMode: "download" | "saveToFolder" = !canDownload && writableFolderId ? "saveToFolder" : "download";
  const formats = resolveConvertFormatsForFile(file);
  const grid = Object.assign(document.createElement("div"), { className: "ds-toolbar-group" });
  grid.style.flexWrap = "wrap";

  const rebuildFormatButtons = (): void => {
    populateConvertFormatButtons(grid, backdrop, api, file, formats, activeMode, canDownload, writableFolderId, options?.onConvertedToFolder);
  };
  if (writableFolderId) {
    modal.appendChild(
      buildConvertTargetModeToggle(activeMode, canDownload, (nextMode) => {
        activeMode = nextMode;
        rebuildFormatButtons();
      })
    );
  }
  rebuildFormatButtons();
  const actions = Object.assign(document.createElement("div"), { className: "ds-modal-actions" });
  actions.appendChild(makeModalBtn(t("docspace.actions.cancel"), "ds-btn-ghost", () => backdrop.remove()));
  modal.append(grid, actions);
  queueMicrotask(() => grid.querySelector<HTMLButtonElement>("button:not([disabled])")?.focus());
}

function buildConvertTargetModeToggle(
  initialMode: "download" | "saveToFolder",
  canDownload: boolean,
  onSelectMode: (mode: "download" | "saveToFolder") => void
): HTMLElement {
  const bar = Object.assign(document.createElement("div"), { className: "ds-segmented" });
  const localBtn = makeModalBtn(t("docspace.contextMenu.downloadAs"), "ds-seg-btn", () => {
    if (!canDownload) return;
    localBtn.classList.add("active");
    saveBtn.classList.remove("active");
    onSelectMode("download");
  });
  localBtn.disabled = !canDownload;
  localBtn.dataset.convertMode = "download";
  const saveBtn = makeModalBtn(t("docspace.r9.convertSaveToFolderBtn"), "ds-seg-btn", () => {
    saveBtn.classList.add("active");
    localBtn.classList.remove("active");
    onSelectMode("saveToFolder");
  });
  saveBtn.dataset.convertMode = "save-to-folder";
  localBtn.classList.toggle("active", initialMode === "download");
  saveBtn.classList.toggle("active", initialMode === "saveToFolder");
  bar.append(localBtn, saveBtn);
  return bar;
}

function populateConvertFormatButtons(
  grid: HTMLElement,
  backdrop: HTMLElement,
  api: DocSpaceApiClient,
  file: FileEntry,
  formats: readonly string[],
  mode: "download" | "saveToFolder",
  canDownload: boolean,
  writableFolderId: string,
  onConverted?: (created: FileEntry) => void
): void {
  grid.innerHTML = "";
  const baseName = file.title.replace(/\.[^.]+$/, "") || "document";
  for (const fmt of formats) {
    const btn = makeModalBtn(fmt.toUpperCase(), "ds-btn-secondary", () => {
      btn.disabled = true;
      if (mode === "saveToFolder" && writableFolderId) {
        void api
          .convertFileToFolder(file.id, fmt, writableFolderId, "duplicate")
          .then((created) => {
            showDocSpaceToast(t("docspace.r9.convertedSavedToast", { title: created.title }), false);
            onConverted?.(created);
            backdrop.remove();
          })
          .catch((err: unknown) => {
            btn.disabled = false;
            notifyRequestError(err);
          });
        return;
      }
      if (!canDownload) return;
      const url = `/api/v1/files/${encodeURIComponent(file.id)}/download-as?format=${encodeURIComponent(fmt)}`;
      void api.downloadAuthenticatedFile(url, `${baseName}.${fmt}`).catch(notifyRequestError).finally(() => backdrop.remove());
    });
    btn.dataset.convertFormat = fmt;
    btn.disabled = mode === "download" && !canDownload;
    grid.appendChild(btn);
  }
}

function renderOriginalOnlyDownloadBody(
  backdrop: HTMLElement,
  modal: HTMLElement,
  api: DocSpaceApiClient,
  file: FileEntry
): void {
  const hint = Object.assign(document.createElement("p"), {
    className: "ds-acl-sub",
    textContent: t("docspace.r7.previewBinaryDesc")
  });
  const actions = Object.assign(document.createElement("div"), { className: "ds-modal-actions" });
  const cancelBtn = makeModalBtn(t("docspace.actions.cancel"), "ds-btn-ghost", () => backdrop.remove());
  const dlOriginalBtn = makeModalBtn(t("docspace.contextMenu.downloadOriginal"), "ds-btn-primary", () => {
    if (!file.capabilities?.canDownload) return;
    const url = `/api/v1/files/${encodeURIComponent(file.id)}/download`;
    void api.downloadAuthenticatedFile(url, file.title).catch(notifyRequestError).finally(() => backdrop.remove());
  });
  dlOriginalBtn.disabled = !file.capabilities?.canDownload;
  actions.append(cancelBtn, dlOriginalBtn);
  modal.append(hint, actions);
  queueMicrotask(() => (dlOriginalBtn.disabled ? cancelBtn : dlOriginalBtn).focus());
}

function resolveConvertFormatsForFile(file: Pick<FileEntry, "title" | "ext" | "componentKind">): readonly string[] {
  const ext = resolveNormalizedFileExtension(file);
  if (ext === "csv") return ["xlsx", "pdf", "html", "json", "txt"];
  if (file.componentKind === "et" || ext === "xlsx" || ext === "xls" || ext === "ods") {
    return ["csv", "pdf", "html", "json", "txt"];
  }
  if (file.componentKind === "wpp" || ext === "pptx" || ext === "ppt" || ext === "odp") {
    return ["pdf", "html", "txt", "md"];
  }
  return ["pdf", "html", "md", "txt", "json"];
}

export type TransferConflictChoice = "duplicate" | "overwrite" | "skip";

export function openConflictResolutionModal(
  conflictTitles: readonly string[],
  onChoose: (choice: TransferConflictChoice) => Promise<void> | void
): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let isSettled = false;
    const { backdrop, modal, closeBtn } = createStandardModalShell(t("docspace.actions.conflictTitle"), {
      widthPx: 480,
      closeOnBackdrop: true
    });
    const desc = buildConflictSummaryParagraph(conflictTitles);
    const settleCancel = (): void => {
      if (isSettled || backdrop.dataset.modalBusy === "1") return;
      isSettled = true;
      backdrop.remove();
      resolve(false);
    };
    closeBtn.addEventListener("click", settleCancel);
    (backdrop as HTMLElement & { __dsRequestClose?: () => void }).__dsRequestClose = settleCancel;
    const { actions, keepBtn } = buildTransferConflictActions(backdrop, onChoose, settleCancel, () => {
      if (isSettled) return;
      isSettled = true;
      backdrop.remove();
      resolve(true);
    });
    modal.append(desc, actions);
    queueMicrotask(() => keepBtn.focus());
  });
}

function buildConflictSummaryParagraph(conflictTitles: readonly string[]): HTMLParagraphElement {
  const joinSep = getLocale() === "en-US" ? ", " : "、";
  const previewNames = conflictTitles.slice(0, 3).join(joinSep);
  const desc = document.createElement("p");
  desc.className = "ds-acl-sub";
  desc.textContent = conflictTitles.length > 3
    ? t("docspace.r15.conflictDescMoreFmt", { names: previewNames, total: conflictTitles.length })
    : t("docspace.actions.conflictDesc", { names: previewNames });
  return desc;
}

function buildTransferConflictActions(
  backdrop: HTMLElement,
  onChoose: (choice: TransferConflictChoice) => Promise<void> | void,
  onCancel: () => void,
  onCompleted: () => void
): { actions: HTMLElement; keepBtn: HTMLButtonElement } {
  const actions = Object.assign(document.createElement("div"), { className: "ds-modal-actions" });
  const allButtons: HTMLButtonElement[] = [];
  const setAllDisabled = (disabled: boolean): void => {
    for (const btnItem of allButtons) btnItem.disabled = disabled;
  };
  const pick = (choice: TransferConflictChoice): void => {
    if (backdrop.dataset.modalBusy === "1") return;
    setAllDisabled(true);
    setModalBackdropBusy(backdrop, true);
    void Promise.resolve()
      .then(() => onChoose(choice))
      .then(() => onCompleted())
      .catch((err: unknown) => {
        if (backdrop.isConnected) {
          setModalBackdropBusy(backdrop, false);
          setAllDisabled(false);
        }
        notifyRequestError(err);
      });
  };
  const cancelBtn = makeModalBtn(t("docspace.actions.cancel"), "ds-btn-ghost", onCancel);
  cancelBtn.dataset.conflictAction = "cancel";
  const skipBtn = makeModalBtn(t("docspace.actions.conflictSkip"), "ds-btn-ghost", () => pick("skip"));
  skipBtn.dataset.conflictAction = "skip";
  const overwriteBtn = makeModalBtn(t("docspace.actions.conflictOverwrite"), "ds-btn-danger", () => pick("overwrite"));
  overwriteBtn.dataset.conflictAction = "overwrite";
  const keepBtn = makeModalBtn(t("docspace.actions.conflictKeepCopy"), "ds-btn-primary", () => pick("duplicate"));
  keepBtn.dataset.conflictAction = "duplicate";
  allButtons.push(cancelBtn, skipBtn, overwriteBtn, keepBtn);
  actions.append(cancelBtn, skipBtn, overwriteBtn, keepBtn);
  return { actions, keepBtn };
}
