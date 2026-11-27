import { getLocale, t } from "../i18n/core";
import { installModalFocusTrap } from "./focusTrapHelper";
import type { AsyncOperationRecord, ChunkUploadTaskView, UploadConflictStrategy } from "./types";

export interface ProgressTrayDismissCallbacks {
  onDismissUploads?: () => void;
  onClearFinishedUploads?: () => void;
  onRemoveUploadTask?: (taskId: string) => void;
  onDismissAsyncOps?: () => void;
  onClearFinishedAsyncOps?: () => void;
  onRemoveAsyncOp?: (opId: string) => void;
  canOpenTargetRoom?: (opId: string) => boolean;
  onOpenTargetRoom?: (opId: string) => void;
}

interface TrayRuntimeHandlers {
  onCancelOp: (opId: string) => void;
  onDownloadBundle?: (resultUrl: string) => void;
  dismissCallbacks?: ProgressTrayDismissCallbacks;
  uploadCancelById: Map<string, (() => void) | undefined>;
}

const trayRuntimeMap = new WeakMap<HTMLElement, TrayRuntimeHandlers>();

function ensureTrayRuntime(
  trayContainer: HTMLElement,
  onCancelOp: (opId: string) => void,
  onDownloadBundle?: (resultUrl: string) => void,
  dismissCallbacks?: ProgressTrayDismissCallbacks
): TrayRuntimeHandlers {
  let runtime = trayRuntimeMap.get(trayContainer);
  if (!runtime) {
    runtime = { onCancelOp, onDownloadBundle, dismissCallbacks, uploadCancelById: new Map() };
    trayRuntimeMap.set(trayContainer, runtime);
  } else {
    runtime.onCancelOp = onCancelOp;
    runtime.onDownloadBundle = onDownloadBundle;
    runtime.dismissCallbacks = dismissCallbacks;
  }
  return runtime;
}

function clearChildrenCompat(hostEl: HTMLElement): void {
  if (typeof hostEl.replaceChildren === "function") {
    hostEl.replaceChildren();
    return;
  }
  hostEl.innerHTML = "";
}

function prependChildCompat(hostEl: HTMLElement, childEl: HTMLElement): void {
  if (typeof hostEl.prepend === "function") {
    hostEl.prepend(childEl);
    return;
  }
  const firstNode = hostEl.firstChild ?? hostEl.children?.[0] ?? null;
  if (firstNode && typeof hostEl.insertBefore === "function") {
    hostEl.insertBefore(childEl, firstNode);
    return;
  }
  hostEl.appendChild(childEl);
}

export function renderFloatingProgressTray(
  trayContainer: HTMLElement,
  uploads: readonly ChunkUploadTaskView[],
  asyncOps: readonly AsyncOperationRecord[],
  onCancelOp: (opId: string) => void,
  onDownloadBundle?: (resultUrl: string) => void,
  dismissCallbacks?: ProgressTrayDismissCallbacks
): void {
  const runtime = ensureTrayRuntime(trayContainer, onCancelOp, onDownloadBundle, dismissCallbacks);
  runtime.uploadCancelById.clear();
  for (const taskItem of uploads) {
    runtime.uploadCancelById.set(taskItem.id, taskItem.onCancel);
  }
  if (uploads.length === 0 && asyncOps.length === 0) {
    clearChildrenCompat(trayContainer);
    trayContainer.style.display = "none";
    return;
  }
  trayContainer.style.display = "flex";
  syncUploadsCardIncremental(trayContainer, uploads, runtime);
  syncAsyncOpsCardIncremental(trayContainer, asyncOps, runtime);
}

function findDirectCardByKind(trayContainer: HTMLElement, cardKind: "uploads" | "async-ops"): HTMLElement | null {
  for (const child of Array.from(trayContainer.children)) {
    const htmlChild = child as HTMLElement;
    if (htmlChild.dataset?.cardKind === cardKind) return htmlChild;
  }
  return null;
}

function syncHeaderClearButton(
  headerEl: HTMLElement,
  hasFinished: boolean,
  actionAttr: string,
  onClear: () => void
): void {
  const rightBar = headerEl.querySelector<HTMLElement>(".ds-toolbar-group");
  if (!rightBar) return;
  const existingClear = rightBar.querySelector<HTMLButtonElement>(".ds-floating-clear-finished-btn");
  if (!hasFinished) {
    existingClear?.remove();
    return;
  }
  if (existingClear) {
    existingClear.textContent = t("docspace.r14.clearFinishedBtn");
    return;
  }
  const clearBtn = Object.assign(document.createElement("button"), {
    type: "button" as const,
    className: "ds-btn ds-btn-ghost ds-btn-xs ds-floating-clear-finished-btn",
    textContent: t("docspace.r14.clearFinishedBtn")
  });
  clearBtn.dataset.trayAction = actionAttr;
  clearBtn.addEventListener("click", onClear);
  prependChildCompat(rightBar, clearBtn);
}

function buildFloatingCardHeader(
  titleText: string,
  onClose: () => void,
  clearAction?: { actionAttr: string; onClear: () => void }
): HTMLElement {
  const header = document.createElement("div");
  header.className = "ds-floating-header";
  const titleSpan = document.createElement("span");
  titleSpan.className = "ds-floating-card-title";
  titleSpan.textContent = titleText;
  const rightBar = Object.assign(document.createElement("div"), { className: "ds-toolbar-group" });
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "ds-icon-btn ds-floating-close-btn";
  closeBtn.textContent = "×";
  closeBtn.title = t("docspace.admin.closeModalAria");
  closeBtn.setAttribute("aria-label", closeBtn.title);
  closeBtn.addEventListener("click", onClose);
  rightBar.appendChild(closeBtn);
  header.append(titleSpan, rightBar);
  if (clearAction) {
    syncHeaderClearButton(header, true, clearAction.actionAttr, clearAction.onClear);
  }
  return header;
}

function buildProgressBarElement(percent: number, isError = false): HTMLElement {
  const track = document.createElement("div");
  track.className = "ds-quota-track ds-progress-bar-track";
  const fill = document.createElement("div");
  fill.className = `ds-quota-fill ds-progress-bar-fill${isError ? " is-error" : ""}`;
  const clamped = Math.min(100, Math.max(0, Math.round(percent)));
  fill.style.width = `${clamped}%`;
  track.appendChild(fill);
  return track;
}

function updateProgressBarFillInPlace(itemWrap: HTMLElement, percent: number, isError: boolean): void {
  const fill = itemWrap.querySelector<HTMLElement>(".ds-progress-bar-fill");
  if (!fill) return;
  const clamped = Math.min(100, Math.max(0, Math.round(percent)));
  fill.style.width = `${clamped}%`;
  fill.classList.toggle("is-error", isError);
}

function collapseEmptyCardOrTray(trayContainer: HTMLElement, card: HTMLElement, listWrap: HTMLElement): void {
  if (listWrap.childElementCount > 0) return;
  card.remove();
  if (trayContainer.childElementCount === 0) trayContainer.style.display = "none";
}

function makeTerminalItemRemoveBtn(
  dataAttrName: "uploadRemove" | "opRemove",
  itemId: string,
  onRemove: () => void
): HTMLButtonElement {
  const rmBtn = Object.assign(document.createElement("button"), {
    type: "button" as const,
    className: "ds-icon-btn ds-progress-item-remove-btn",
    textContent: "×",
    title: t("docspace.r14.removeFinishedItemAria")
  });
  rmBtn.setAttribute("aria-label", rmBtn.title);
  rmBtn.dataset[dataAttrName] = itemId;
  rmBtn.addEventListener("click", onRemove);
  return rmBtn;
}

function syncUploadsCardIncremental(
  trayContainer: HTMLElement,
  uploads: readonly ChunkUploadTaskView[],
  runtime: TrayRuntimeHandlers
): void {
  let card = findDirectCardByKind(trayContainer, "uploads");
  if (uploads.length === 0) {
    card?.remove();
    return;
  }
  if (!card) {
    card = createUploadsCardShell(trayContainer, runtime);
    prependChildCompat(trayContainer, card);
  }
  const header = card.querySelector<HTMLElement>(".ds-floating-header");
  const listWrap = card.querySelector<HTMLElement>(".ds-floating-list");
  if (!header || !listWrap) return;
  const titleSpan = header.querySelector<HTMLElement>(".ds-floating-card-title");
  if (titleSpan) titleSpan.textContent = t("docspace.progress.uploadsTitle");
  const hasFinished = uploads.some((task) => task.status !== "uploading");
  syncHeaderClearButton(header, hasFinished, "clear-finished-uploads", () => {
    listWrap.querySelectorAll<HTMLElement>('.ds-progress-item:not([data-upload-status="uploading"])').forEach((node) => node.remove());
    collapseEmptyCardOrTray(trayContainer, card!, listWrap);
    runtime.dismissCallbacks?.onClearFinishedUploads?.();
  });
  reconcileUploadItemsInList(trayContainer, card, listWrap, uploads, runtime);
}

function createUploadsCardShell(trayContainer: HTMLElement, runtime: TrayRuntimeHandlers): HTMLElement {
  const card = document.createElement("div");
  card.className = "ds-floating-card";
  card.dataset.cardKind = "uploads";
  const listWrap = document.createElement("div");
  listWrap.className = "ds-floating-list";
  card.appendChild(
    buildFloatingCardHeader(t("docspace.progress.uploadsTitle"), () => {
      card.remove();
      if (trayContainer.childElementCount === 0) trayContainer.style.display = "none";
      runtime.dismissCallbacks?.onDismissUploads?.();
    })
  );
  card.appendChild(listWrap);
  return card;
}

function computeUploadActionMode(task: ChunkUploadTaskView): string {
  if (task.status === "uploading") {
    return typeof task.onCancel === "function" ? "uploading-cancellable" : "uploading-plain";
  }
  return `terminal-${task.status}`;
}

function reconcileUploadItemsInList(
  trayContainer: HTMLElement,
  card: HTMLElement,
  listWrap: HTMLElement,
  uploads: readonly ChunkUploadTaskView[],
  runtime: TrayRuntimeHandlers
): void {
  const existingById = new Map<string, HTMLElement>();
  for (const child of Array.from(listWrap.children)) {
    const itemNode = child as HTMLElement;
    const taskId = itemNode.dataset?.uploadTaskId;
    if (taskId) existingById.set(taskId, itemNode);
  }
  const desiredIds = new Set(uploads.map((item) => item.id));
  for (const [taskId, oldNode] of existingById.entries()) {
    if (!desiredIds.has(taskId)) oldNode.remove();
  }
  for (const task of uploads) {
    const existingItem = existingById.get(task.id);
    const nextMode = computeUploadActionMode(task);
    if (existingItem && existingItem.dataset.actionMode === nextMode) {
      updateUploadItemInPlace(existingItem, task);
      continue;
    }
    const freshItem = buildSingleUploadItem(task, runtime, (itemEl) => {
      itemEl.remove();
      collapseEmptyCardOrTray(trayContainer, card, listWrap);
      runtime.dismissCallbacks?.onRemoveUploadTask?.(task.id);
    });
    if (existingItem) existingItem.replaceWith(freshItem);
    else listWrap.appendChild(freshItem);
  }
}

function updateUploadItemInPlace(itemWrap: HTMLElement, task: ChunkUploadTaskView): void {
  itemWrap.dataset.uploadStatus = task.status;
  const statusText = formatUploadTaskStatusLabel(task);
  const isErr = task.status === "failed" || task.status === "cancelled";
  const pctEl = itemWrap.querySelector<HTMLElement>(".ds-progress-pct");
  if (pctEl) {
    pctEl.textContent = statusText;
    pctEl.title = statusText;
    pctEl.classList.toggle("is-error", task.status === "failed");
  }
  updateProgressBarFillInPlace(itemWrap, task.progressPercent, isErr);
}

function formatUploadTaskStatusLabel(task: ChunkUploadTaskView): string {
  if (task.status === "cancelled") {
    return t("docspace.r7.uploadCancelled");
  }
  if (task.status === "failed") {
    const failPrefix = t("docspace.r11.uploadFailed");
    const reason = (task.errorMessage ?? "").trim();
    return reason ? `${failPrefix}: ${reason}` : failPrefix;
  }
  return `${Math.round(task.progressPercent)}%`;
}

function buildSingleUploadItem(
  task: ChunkUploadTaskView,
  runtime: TrayRuntimeHandlers,
  onRemoveFinished: (itemEl: HTMLElement) => void
): HTMLElement {
  const itemWrap = document.createElement("div");
  itemWrap.className = "ds-progress-item";
  itemWrap.dataset.uploadTaskId = task.id;
  itemWrap.dataset.uploadStatus = task.status;
  itemWrap.dataset.actionMode = computeUploadActionMode(task);
  const row = document.createElement("div");
  row.className = "ds-progress-row";
  const nameEl = Object.assign(document.createElement("span"), {
    className: "ds-progress-name",
    textContent: task.fileName,
    title: task.fileName
  });
  const statusText = formatUploadTaskStatusLabel(task);
  const isErr = task.status === "failed" || task.status === "cancelled";
  const pctEl = Object.assign(document.createElement("span"), {
    className: `ds-progress-pct${task.status === "failed" ? " is-error" : ""}`,
    textContent: statusText,
    title: statusText
  });
  row.append(nameEl, pctEl);
  if (task.status === "uploading" && typeof task.onCancel === "function") {
    const cancelUploadBtn = Object.assign(document.createElement("button"), {
      type: "button" as const,
      className: "ds-btn ds-btn-ghost ds-btn-xs",
      textContent: t("docspace.r7.uploadCancel")
    });
    cancelUploadBtn.dataset.uploadCancel = task.id;
    cancelUploadBtn.addEventListener("click", () => runtime.uploadCancelById.get(task.id)?.());
    row.appendChild(cancelUploadBtn);
  } else if (task.status !== "uploading") {
    row.appendChild(makeTerminalItemRemoveBtn("uploadRemove", task.id, () => onRemoveFinished(itemWrap)));
  }
  itemWrap.append(row, buildProgressBarElement(task.progressPercent, isErr));
  return itemWrap;
}

function isAsyncOpTerminal(op: AsyncOperationRecord): boolean {
  return (
    op.status !== "created" &&
    op.status !== "pending" &&
    op.status !== "queued" &&
    op.status !== "running"
  );
}

function computeAsyncOpActionSignature(op: AsyncOperationRecord, runtime: TrayRuntimeHandlers): string {
  const canOpenRoom = op.status === "completed" && Boolean(runtime.dismissCallbacks?.canOpenTargetRoom?.(op.id));
  const hasBundle = op.status === "completed" && Boolean(op.resultUrl);
  const errReason = op.status === "failed" ? (op.errorText ?? "").trim() : "";
  return `${op.status}:${canOpenRoom ? "1" : "0"}:${hasBundle ? "1" : "0"}:${errReason}`;
}

function syncAsyncOpsCardIncremental(
  trayContainer: HTMLElement,
  asyncOps: readonly AsyncOperationRecord[],
  runtime: TrayRuntimeHandlers
): void {
  let card = findDirectCardByKind(trayContainer, "async-ops");
  if (asyncOps.length === 0) {
    card?.remove();
    return;
  }
  if (!card) {
    card = createAsyncOpsCardShell(trayContainer, runtime);
    trayContainer.appendChild(card);
  }
  const header = card.querySelector<HTMLElement>(".ds-floating-header");
  const listWrap = card.querySelector<HTMLElement>(".ds-floating-list");
  if (!header || !listWrap) return;
  const titleSpan = header.querySelector<HTMLElement>(".ds-floating-card-title");
  if (titleSpan) titleSpan.textContent = t("docspace.progress.asyncOpsTitle");
  syncHeaderClearButton(header, asyncOps.some(isAsyncOpTerminal), "clear-finished-ops", () => {
    listWrap.querySelectorAll<HTMLElement>('[data-op-terminal="1"]').forEach((node) => node.remove());
    collapseEmptyCardOrTray(trayContainer, card!, listWrap);
    runtime.dismissCallbacks?.onClearFinishedAsyncOps?.();
  });
  reconcileAsyncOpItemsInList(trayContainer, card, listWrap, asyncOps, runtime);
}

function createAsyncOpsCardShell(trayContainer: HTMLElement, runtime: TrayRuntimeHandlers): HTMLElement {
  const card = document.createElement("div");
  card.className = "ds-floating-card";
  card.dataset.cardKind = "async-ops";
  const listWrap = document.createElement("div");
  listWrap.className = "ds-floating-list";
  card.appendChild(
    buildFloatingCardHeader(t("docspace.progress.asyncOpsTitle"), () => {
      card.remove();
      if (trayContainer.childElementCount === 0) trayContainer.style.display = "none";
      runtime.dismissCallbacks?.onDismissAsyncOps?.();
    })
  );
  card.appendChild(listWrap);
  return card;
}

function reconcileAsyncOpItemsInList(
  trayContainer: HTMLElement,
  card: HTMLElement,
  listWrap: HTMLElement,
  asyncOps: readonly AsyncOperationRecord[],
  runtime: TrayRuntimeHandlers
): void {
  const existingById = new Map<string, HTMLElement>();
  for (const child of Array.from(listWrap.children)) {
    const itemNode = child as HTMLElement;
    const opId = itemNode.dataset?.asyncOpId;
    if (opId) existingById.set(opId, itemNode);
  }
  const desiredIds = new Set(asyncOps.map((opItem) => opItem.id));
  for (const [opId, oldNode] of existingById.entries()) {
    if (!desiredIds.has(opId)) oldNode.remove();
  }
  for (const op of asyncOps) {
    const existingItem = existingById.get(op.id);
    const actionSig = computeAsyncOpActionSignature(op, runtime);
    if (existingItem && existingItem.dataset.actionSig === actionSig) {
      updateAsyncOpItemInPlace(existingItem, op);
      continue;
    }
    const freshItem = buildSingleAsyncOpItem(op, actionSig, runtime, (itemEl) => {
      itemEl.remove();
      collapseEmptyCardOrTray(trayContainer, card, listWrap);
      runtime.dismissCallbacks?.onRemoveAsyncOp?.(op.id);
    });
    if (existingItem) existingItem.replaceWith(freshItem);
    else listWrap.appendChild(freshItem);
  }
}

function updateAsyncOpItemInPlace(itemWrap: HTMLElement, op: AsyncOperationRecord): void {
  const info = itemWrap.querySelector<HTMLElement>(".ds-progress-name");
  if (info) {
    info.textContent = `${formatAsyncOpTypeLabel(op.opType)} · ${formatAsyncOpStatusLabel(op.status)} (${op.progress}%)`;
  }
  const pct = op.status === "completed" ? 100 : op.progress;
  updateProgressBarFillInPlace(itemWrap, pct, op.status === "failed");
}

function buildSingleAsyncOpItem(
  op: AsyncOperationRecord,
  actionSig: string,
  runtime: TrayRuntimeHandlers,
  onRemoveFinished: (itemEl: HTMLElement) => void
): HTMLElement {
  const itemWrap = document.createElement("div");
  itemWrap.className = "ds-progress-item";
  itemWrap.dataset.asyncOpId = op.id;
  itemWrap.dataset.actionSig = actionSig;
  if (isAsyncOpTerminal(op)) itemWrap.dataset.opTerminal = "1";
  const row = document.createElement("div");
  row.className = "ds-progress-row";
  const info = document.createElement("span");
  info.className = "ds-progress-name";
  info.textContent = `${formatAsyncOpTypeLabel(op.opType)} · ${formatAsyncOpStatusLabel(op.status)} (${op.progress}%)`;
  row.appendChild(info);

  appendAsyncOpRowActions(row, itemWrap, op, runtime, onRemoveFinished);
  const pct = op.status === "completed" ? 100 : op.progress;
  itemWrap.append(row, buildProgressBarElement(pct, op.status === "failed"));
  const reason = (op.errorText ?? "").trim();
  if (op.status === "failed" && reason) {
    const errLine = Object.assign(document.createElement("div"), {
      className: "ds-progress-error-reason",
      textContent: reason,
      title: reason
    });
    errLine.dataset.opError = "1";
    itemWrap.appendChild(errLine);
  }
  return itemWrap;
}

function appendAsyncOpRowActions(
  row: HTMLElement,
  itemWrap: HTMLElement,
  op: AsyncOperationRecord,
  runtime: TrayRuntimeHandlers,
  onRemoveFinished: (itemEl: HTMLElement) => void
): void {
  if (!isAsyncOpTerminal(op)) {
    const cancelBtn = Object.assign(document.createElement("button"), {
      type: "button" as const,
      className: "ds-btn ds-btn-ghost ds-btn-xs",
      textContent: t("docspace.progress.cancelTask")
    });
    cancelBtn.addEventListener("click", () => runtime.onCancelOp(op.id));
    row.appendChild(cancelBtn);
    return;
  }
  if (op.status === "completed" && runtime.dismissCallbacks?.canOpenTargetRoom?.(op.id) && runtime.dismissCallbacks.onOpenTargetRoom) {
    const openRoomBtn = Object.assign(document.createElement("button"), {
      type: "button" as const,
      className: "ds-btn ds-btn-primary ds-btn-xs",
      textContent: t("docspace.r17.openCreatedRoomBtn")
    });
    openRoomBtn.dataset.opOpenRoom = op.id;
    openRoomBtn.addEventListener("click", () => runtime.dismissCallbacks?.onOpenTargetRoom?.(op.id));
    row.appendChild(openRoomBtn);
  }
  if (op.status === "completed" && op.resultUrl) {
    const resultUrl = op.resultUrl;
    const dlBtn = Object.assign(document.createElement("button"), {
      type: "button" as const,
      className: "ds-btn ds-btn-secondary ds-btn-xs",
      textContent: t("docspace.progress.downloadBundle")
    });
    dlBtn.addEventListener("click", () => {
      if (runtime.onDownloadBundle) runtime.onDownloadBundle(resultUrl);
      else window.open(resultUrl, "_blank", "noopener,noreferrer");
    });
    row.appendChild(dlBtn);
  }
  row.appendChild(makeTerminalItemRemoveBtn("opRemove", op.id, () => onRemoveFinished(itemWrap)));
}

function trProgressText(key: string, zhText: string, enText: string): string {
  const translated = t(key);
  if (translated !== key) return translated;
  return getLocale() === "en-US" ? enText : zhText;
}

export function formatAsyncOpTypeLabel(opType: string): string {
  const labelMap: Readonly<Record<string, [string, string, string]>> = {
    move: ["docspace.r6.opTypeMove", "移动项目", "Move items"],
    copy: ["docspace.r6.opTypeCopy", "复制项目", "Copy items"],
    delete: ["docspace.r6.opTypeDelete", "批量删除", "Bulk delete"],
    bulk_download: ["docspace.r6.opTypeBulkDownload", "打包下载", "ZIP archive"],
    archive_zip: ["docspace.r6.opTypeArchiveZip", "打包下载", "ZIP archive"],
    restore: ["docspace.r6.opTypeRestore", "批量还原", "Restore items"],
    purge: ["docspace.r6.opTypePurge", "彻底删除", "Delete permanently"],
    empty_trash: ["docspace.r6.opTypeEmptyTrash", "清空回收站", "Empty trash"],
    room_template: ["docspace.r6.opTypeRoomTemplate", "创建房间模板", "Save room template"],
    duplicate: ["docspace.r6.opTypeDuplicate", "创建副本", "Duplicate items"],
    mark_as_read: ["docspace.r6.opTypeMarkAsRead", "标为已读", "Mark as read"],
    reassign_data: ["docspace.r6.opTypeReassignData", "离职数据交接", "Reassign user data"],
    remove_user_data: ["docspace.r6.opTypeRemoveUserData", "清理成员数据", "Remove user data"]
  };
  const entry = labelMap[opType];
  return entry ? trProgressText(entry[0], entry[1], entry[2]) : opType;
}

export function formatAsyncOpStatusLabel(status: string): string {
  const statusMap: Readonly<Record<string, [string, string, string]>> = {
    created: ["docspace.progress.statusPending", "排队中", "Queued"],
    pending: ["docspace.progress.statusPending", "排队中", "Queued"],
    queued: ["docspace.progress.statusPending", "排队中", "Queued"],
    running: ["docspace.progress.statusRunning", "进行中", "Running"],
    completed: ["docspace.progress.statusCompleted", "已完成", "Completed"],
    failed: ["docspace.progress.statusFailed", "失败", "Failed"],
    cancelled: ["docspace.progress.statusCancelled", "已取消", "Cancelled"]
  };
  const matched = statusMap[status];
  return matched ? trProgressText(matched[0], matched[1], matched[2]) : status;
}

let conflictModalTitleSeq = 1;

function createConflictDialogShell(onDismiss: () => void): { backdrop: HTMLElement; modal: HTMLElement } {
  const backdrop = Object.assign(document.createElement("div"), { className: "ds-modal-backdrop" });
  const modal = Object.assign(document.createElement("div"), { className: "ds-modal" });
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");
  const titleId = `ds-conflict-modal-title-${conflictModalTitleSeq++}`;
  modal.setAttribute("aria-labelledby", titleId);
  const header = Object.assign(document.createElement("div"), { className: "ds-modal-header" });
  const headingEl = Object.assign(document.createElement("h3"), { id: titleId, textContent: t("docspace.conflict.title") });
  const closeBtn = Object.assign(document.createElement("button"), {
    type: "button" as const,
    className: "ds-icon-btn ds-modal-close-btn",
    textContent: "×"
  });
  closeBtn.dataset.modalClose = "1";
  closeBtn.setAttribute("aria-label", t("docspace.admin.closeModalAria"));
  closeBtn.addEventListener("click", onDismiss);
  (backdrop as HTMLElement & { __dsRequestClose?: () => void }).__dsRequestClose = onDismiss;
  header.append(headingEl, closeBtn);
  modal.appendChild(header);
  backdrop.appendChild(modal);
  backdrop.addEventListener("click", (ev) => {
    if (ev.target === backdrop) onDismiss();
  });
  return { backdrop, modal };
}

export type UploadConflictModalChoice = UploadConflictStrategy | "cancel";

export function promptConflictStrategyModal(fileName: string): Promise<UploadConflictModalChoice> {
  return new Promise((resolve) => {
    let settled = false;
    let releaseFocusTrap: (() => void) | null = null;
    const onEsc = (ev: KeyboardEvent): void => {
      if (ev.key !== "Escape") return;
      const openBackdrops = document.querySelectorAll(".ds-modal-backdrop");
      if (openBackdrops.length > 0 && openBackdrops[openBackdrops.length - 1] !== backdrop) return;
      ev.preventDefault();
      ev.stopPropagation();
      finish("cancel");
    };
    const { backdrop, modal } = createConflictDialogShell(() => finish("cancel"));
    function finish(choice: UploadConflictModalChoice): void {
      if (settled) return;
      settled = true;
      document.removeEventListener("keydown", onEsc, true);
      releaseFocusTrap?.();
      backdrop.remove();
      resolve(choice);
    }
    document.addEventListener("keydown", onEsc, true);
    const desc = Object.assign(document.createElement("p"), { textContent: t("docspace.conflict.desc", { name: fileName }) });
    const btnRow = buildConflictStrategyButtonRow(finish);
    modal.append(desc, btnRow);
    document.body.appendChild(backdrop);
    releaseFocusTrap = installModalFocusTrap(backdrop, modal);
    queueMicrotask(() => btnRow.querySelector<HTMLButtonElement>('button[data-conflict-choice="overwrite"], button')?.focus());
  });
}

function buildConflictStrategyButtonRow(finish: (choice: UploadConflictModalChoice) => void): HTMLElement {
  const btnRow = Object.assign(document.createElement("div"), { className: "ds-modal-actions" });
  const cancelBtn = Object.assign(document.createElement("button"), {
    type: "button" as const,
    className: "ds-btn ds-btn-ghost",
    textContent: t("docspace.r15.conflictCancelBatchBtn")
  });
  cancelBtn.dataset.conflictChoice = "cancel";
  cancelBtn.addEventListener("click", () => finish("cancel"));
  btnRow.appendChild(cancelBtn);
  const strategies: Array<[UploadConflictStrategy, string]> = [
    ["overwrite", "docspace.conflict.overwrite"],
    ["duplicate", "docspace.conflict.duplicate"],
    ["skip", "docspace.conflict.skip"]
  ];
  for (const [key, labelKey] of strategies) {
    const btn = Object.assign(document.createElement("button"), {
      type: "button" as const,
      className: "ds-btn ds-btn-secondary",
      textContent: t(labelKey)
    });
    btn.dataset.conflictChoice = key;
    btn.addEventListener("click", () => finish(key));
    btnRow.appendChild(btn);
  }
  return btnRow;
}

const TOAST_DISMISS_MS = 3600;

export function showDocSpaceToast(message: string, isError = false): void {
  if (typeof document === "undefined" || !document.body) return;
  const hostId = "ds-global-toast-host";
  let host = document.getElementById(hostId);
  if (!host) {
    host = document.createElement("div");
    host.id = hostId;
    host.className = "ds-toast-host";
    document.body.appendChild(host);
  }
  const item = document.createElement("div");
  item.className = `ds-toast-item ${isError ? "is-error" : "is-ok"}`;
  item.textContent = message;
  host.appendChild(item);
  window.setTimeout(() => item.remove(), TOAST_DISMISS_MS);
}

export function notifyRequestError(err: unknown): void {
  const msg = err instanceof Error && err.message ? err.message : t("docspace.admin.operationFailed");
  showDocSpaceToast(msg, true);
}
