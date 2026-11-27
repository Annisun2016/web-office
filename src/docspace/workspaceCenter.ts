import { getLocale, t } from "../i18n/core";
import { createStandardModalShell, openReadonlyCopyModal, openSingleInputModal } from "./adminModals";
import { generateDocSpaceSdkSnippet, type SdkPresetMode } from "./adminTypesAndApi";
import type { DocSpaceApiClient } from "./apiClient";
import { copyTextWithFallback } from "./clipboardFallback";
import {
  ctxItem,
  ctxSep,
  openContextMenuAt,
  openPopoverMenuForAnchor,
  type ContextMenuEntry
} from "./contextMenuEngine";
import { openConfirmDangerModal, openConflictResolutionModal, openDownloadAsModal, openFolderPickerModal } from "./fileDialogs";
import { openFormSubmissionsAndAiModal, openShareFormFourGridModal, openVdrRoleWorkflowModal } from "./editorDialogsAndForms";
import { notifyRequestError, showDocSpaceToast } from "./floatingProgress";
import { promptInstantiateTemplateFile } from "./folderUploadAndTemplates";
import {
  exportFileToExternalStorage,
  openPluginSandboxModal,
  type MountedExternalStorageDto,
  type MountedPluginDto
} from "./pluginsAndStoragesMount";
import {
  canToggleFileLockWithGuard,
  isFileWriteBlockedByLock,
  notifyTrashEntryRestored,
  type SelectedItemRef
} from "./inspectorDrawer";
import {
  openChangeRoomOwnerModal,
  openEditRoomModal,
  openVdrLifetimeModal,
  openVdrWatermarkModal
} from "./roomDialogs";
import type {
  AsyncOperationRecord,
  BreadcrumbNode,
  FileEntry,
  FolderEntry,
  FolderListing,
  RoomGroupRecord,
  RoomType,
  WorkspaceSectionId
} from "./types";
import {
  createActionSvgIcon,
  createEmptyStateGraphic,
  createFileVisualBadge,
  createFolderVisualBadge,
  formatFolderDisplayTitle,
  formatShortRelativeTime
} from "./uiIcons";

export type ListSortField = "name" | "role" | "size" | "updated";
export type ListSortDir = "asc" | "desc";

export const INTERNAL_DRAG_MIME = "application/x-docspace-entries";
const KB_UNIT = 1024;
const MB_UNIT = 1024 * 1024;
const GB_UNIT = 1024 * 1024 * 1024;

let activeInternalDragIds: string[] = [];
let activeInternalDragHasFolder = false;
let activeDraggedIdSet = new Set<string>();
let activeParentFolderMap = new Map<string, string | null>();
const cachedParentMapByFolders = new WeakMap<readonly FolderEntry[], Map<string, string | null>>();

export function isInternalEntryDragActive(): boolean {
  return activeInternalDragIds.length > 0;
}

export function hasActiveInternalDraggedFolder(): boolean {
  return activeInternalDragHasFolder;
}

export function clearInternalEntryDragState(): void {
  activeInternalDragIds = [];
  activeInternalDragHasFolder = false;
  activeDraggedIdSet.clear();
  activeParentFolderMap.clear();
}

function trCenterText(key: string, zhText: string, enText: string, params?: Readonly<Record<string, string | number>>): string {
  const val = t(key, params);
  if (val !== key) return val;
  const raw = getLocale() === "en-US" ? enText : zhText;
  return params ? raw.replace(/\{([A-Za-z0-9_]+)\}/g, (full, tok: string) => (tok in params ? String(params[tok]) : full)) : raw;
}

export function formatEntryByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < KB_UNIT) return `${Math.round(bytes)} B`;
  if (bytes < MB_UNIT) return `${(bytes / KB_UNIT).toFixed(1)} KB`;
  if (bytes < GB_UNIT) return `${(bytes / MB_UNIT).toFixed(1)} MB`;
  return `${(bytes / GB_UNIT).toFixed(2)} GB`;
}

export function isSelectableFolderEntry(
  folder: FolderEntry,
  isTrashSection: boolean,
  isRoomSelectorMode = false
): boolean {
  if (isTrashSection) return true;
  if (folder.folderType.endsWith("_room")) return isRoomSelectorMode;
  return folder.rootFolderType !== "archive_root" && folder.folderType !== "ai_knowledge" && folder.folderType !== "ai_chat_outputs";
}

export interface BulkActionBarActionItem {
  id: string;
  label: string;
  variantClass: string;
  disabled?: boolean;
  onClick: () => void;
}

export interface BulkActionBarSpec {
  isHidden?: boolean;
  onClearSelection: () => void;
  actions: readonly BulkActionBarActionItem[];
}

export interface CenterStageCallbacks {
  isSelectorMode?: boolean;
  sdkMode?: string;
  isAnonymousSession?: boolean;
  isRoomDenyDownload?: boolean;
  onOpenFolder: (folderId: string) => void;
  onOpenFileInEditor: (file: FileEntry) => void;
  onSelectEntry: (ref: SelectedItemRef) => void;
  onEntrySurfaceClick?: (ref: SelectedItemRef, modifiers: { shiftKey: boolean; metaOrCtrlKey: boolean }) => void;
  onEntryCheckboxInteract?: (ref: SelectedItemRef, checked: boolean, shiftKey: boolean) => void;
  onOpenDetailsInspector?: (ref: SelectedItemRef) => void;
  onOpenShareInspector: (ref: SelectedItemRef) => void;
  onOpenVersionsInspector: (ref: SelectedItemRef) => void;
  onToggleMultiSelectFile: (entryId: string, checked: boolean) => void;
  onToggleSelectAllFiles?: (checked: boolean) => void;
  bulkActionBarSpec?: BulkActionBarSpec;
  onInternalDropMove?: (entryIds: string[], targetFolderId: string) => void;
  onQuickCreateRoom: (roomType: RoomType) => void;
  onToggleSort?: (field: ListSortField) => void;
  onCanvasContextMenu?: (posX: number, posY: number) => void;
  roomGroups?: readonly RoomGroupRecord[];
  vdrIndexMap?: ReadonlyMap<string, string>;
  isVdrReorderMode?: boolean;
  onMoveVdrItem?: (entryType: "folder" | "file", entryId: string, delta: -1 | 1) => void;
  onCreateRoomGroup?: () => void;
  onAskAiForFile?: (file: FileEntry, customPrompt?: string) => void;
  onOpenFileLocation?: (file: FileEntry) => void;
  onOpenFolderLocation?: (folder: FolderEntry) => void;
  canShowOpenLocation?: boolean;
  canCreateRooms?: boolean;
  canManagePortal?: boolean;
  canManageRoomGroups?: boolean;
  hasPersonalSpace?: boolean;
  onNavigateCreatedRoom?: (createdRoom: FolderEntry) => void;
  onTrackFolderRoomCopyOp?: (createdOp: AsyncOperationRecord | null | undefined, createdRoom: FolderEntry) => void;
  allowExternalShare?: boolean;
  allowMemberInvitations?: boolean;
  writableTargetFolderId?: string;
  mountedPlugins?: readonly MountedPluginDto[];
  mountedStorages?: readonly MountedExternalStorageDto[];
  allKnownFolders?: readonly FolderEntry[];
  currentUserId?: string;
  lastReadAtMs?: number;
  readFileIds?: ReadonlySet<string>;
  isWritableView?: boolean;
  hasActiveFilter?: boolean;
  onClearFilters?: () => void;
  onOpenNewMenuFromAnchor?: (anchorEl: HTMLElement) => void;
  onTriggerUploadFiles?: () => void;
  onMutated: () => void;
}

export interface BreadcrumbRenderOptions {
  activeSection?: WorkspaceSectionId;
  canWriteRoot?: boolean;
  allFolders?: readonly FolderEntry[];
}

interface InternalDropGuardOptions {
  forbidFolderDrop?: boolean;
  allFolders?: readonly FolderEntry[];
}

const HIDDEN_VIRTUAL_ROOT_NAMES = new Set([
  "trash", "my documents", "rooms", "archive", "ai agents", "forms", "room templates", "default templates", "shared with me"
]);

function isVirtualRootCrumb(crumb: BreadcrumbNode): boolean {
  if (crumb.folderType && crumb.folderType.endsWith("_root")) return true;
  return HIDDEN_VIRTUAL_ROOT_NAMES.has(crumb.title.trim().toLowerCase());
}

export function renderBreadcrumbsBar(
  bar: HTMLElement,
  sectionTitle: string,
  listing: FolderListing,
  onNavigateFolder: (folderId: string) => void,
  onResetSectionRoot: () => void,
  lockRootFolderId = "",
  onDropEntriesToFolder?: (entryIds: string[], targetFolderId: string) => void,
  crumbOptions?: BreadcrumbRenderOptions
): void {
  bar.innerHTML = "";
  if (lockRootFolderId) {
    renderLockedExternalBreadcrumbs(bar, listing, lockRootFolderId, onNavigateFolder, onDropEntriesToFolder, crumbOptions);
    return;
  }
  const visibleCrumbs = listing.breadcrumbs.filter((crumb) => !isVirtualRootCrumb(crumb));
  if (visibleCrumbs.length === 0) {
    bar.appendChild(makeCurrentCrumbSpan(sectionTitle));
    return;
  }
  const rootBtn = makeClickableCrumbBtn(sectionTitle, onResetSectionRoot);
  const rootCrumb = listing.breadcrumbs[0];
  const canBindRootDrop =
    crumbOptions?.activeSection !== "share" &&
    crumbOptions?.canWriteRoot !== false &&
    Boolean(rootCrumb && rootCrumb.folderType === "user_root" && rootCrumb.canCreateContent !== false);
  if (canBindRootDrop && rootCrumb && onDropEntriesToFolder) {
    bindInternalDropTarget(rootBtn, rootCrumb.id, onDropEntriesToFolder, { allFolders: crumbOptions?.allFolders });
  }
  bar.appendChild(rootBtn);
  appendVisibleCrumbTrail(bar, visibleCrumbs, onNavigateFolder, onDropEntriesToFolder, crumbOptions);
}

function appendVisibleCrumbTrail(
  bar: HTMLElement,
  visibleCrumbs: readonly BreadcrumbNode[],
  onNavigateFolder: (folderId: string) => void,
  onDropEntriesToFolder?: (entryIds: string[], targetFolderId: string) => void,
  crumbOptions?: BreadcrumbRenderOptions
): void {
  for (let idx = 0; idx < visibleCrumbs.length; idx += 1) {
    const crumb = visibleCrumbs[idx]!;
    const sep = Object.assign(document.createElement("span"), { className: "ds-crumb-sep", textContent: "/" });
    const isLast = idx === visibleCrumbs.length - 1;
    const crumbLabel = formatFolderDisplayTitle(crumb);
    const nodeEl = isLast ? makeCurrentCrumbSpan(crumbLabel) : makeClickableCrumbBtn(crumbLabel, () => onNavigateFolder(crumb.id));
    if (!isLast && crumb.canCreateContent !== false && onDropEntriesToFolder) {
      bindInternalDropTarget(nodeEl, crumb.id, onDropEntriesToFolder, {
        forbidFolderDrop: crumb.folderType === "ai_knowledge",
        allFolders: crumbOptions?.allFolders
      });
    }
    bar.append(sep, nodeEl);
  }
}

function renderLockedExternalBreadcrumbs(
  bar: HTMLElement,
  listing: FolderListing,
  lockRootFolderId: string,
  onNavigateFolder: (folderId: string) => void,
  onDropEntriesToFolder?: (entryIds: string[], targetFolderId: string) => void,
  crumbOptions?: BreadcrumbRenderOptions
): void {
  const nonVirtual = listing.breadcrumbs.filter((crumb) => !isVirtualRootCrumb(crumb));
  const lockIdx = nonVirtual.findIndex((crumb) => crumb.id === lockRootFolderId);
  const scoped = lockIdx >= 0 ? nonVirtual.slice(lockIdx) : nonVirtual;
  if (scoped.length === 0) {
    bar.appendChild(makeCurrentCrumbSpan(listing.currentFolder ? formatFolderDisplayTitle(listing.currentFolder) : ""));
    return;
  }
  for (let idx = 0; idx < scoped.length; idx += 1) {
    if (idx > 0) bar.appendChild(Object.assign(document.createElement("span"), { className: "ds-crumb-sep", textContent: "/" }));
    const crumb = scoped[idx]!;
    const isLast = idx === scoped.length - 1;
    const crumbLabel = formatFolderDisplayTitle(crumb);
    const nodeEl = isLast ? makeCurrentCrumbSpan(crumbLabel) : makeClickableCrumbBtn(crumbLabel, () => onNavigateFolder(crumb.id));
    if (!isLast && crumb.canCreateContent !== false && onDropEntriesToFolder) {
      bindInternalDropTarget(nodeEl, crumb.id, onDropEntriesToFolder, {
        forbidFolderDrop: crumb.folderType === "ai_knowledge",
        allFolders: crumbOptions?.allFolders
      });
    }
    bar.appendChild(nodeEl);
  }
}

function makeClickableCrumbBtn(label: string, onClick: () => void): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "ds-crumb-btn";
  btn.textContent = label;
  btn.addEventListener("click", onClick);
  return btn;
}

function makeCurrentCrumbSpan(label: string): HTMLElement {
  const current = document.createElement("span");
  current.className = "ds-crumb-current";
  current.setAttribute("aria-current", "page");
  current.textContent = label;
  return current;
}

function readDraggedInternalPayload(dataTransfer: DataTransfer | null): { ids: string[]; hasFolder: boolean } {
  if (activeInternalDragIds.length > 0) {
    return { ids: [...activeInternalDragIds], hasFolder: activeInternalDragHasFolder };
  }
  if (!dataTransfer) return { ids: [], hasFolder: false };
  try {
    const rawJson = dataTransfer.getData(INTERNAL_DRAG_MIME);
    if (!rawJson) return { ids: [], hasFolder: false };
    const parsed = JSON.parse(rawJson) as { ids?: string[]; hasFolder?: boolean };
    return {
      ids: Array.isArray(parsed.ids) ? parsed.ids : [],
      hasFolder: Boolean(parsed.hasFolder)
    };
  } catch (parseErr: unknown) {
    return parseErr instanceof Error ? { ids: [], hasFolder: false } : { ids: [], hasFolder: false };
  }
}

function hasInternalDragPayload(dataTransfer: DataTransfer | null): boolean {
  if (activeInternalDragIds.length > 0) return true;
  const types = Array.from(dataTransfer?.types ?? []);
  return types.includes(INTERNAL_DRAG_MIME);
}

function resolvePrecomputedParentMap(allFolders?: readonly FolderEntry[]): Map<string, string | null> | null {
  if (activeParentFolderMap.size > 0) return activeParentFolderMap;
  if (!allFolders || allFolders.length === 0) return null;
  const cached = cachedParentMapByFolders.get(allFolders);
  if (cached) return cached;
  const built = new Map<string, string | null>();
  for (const folderItem of allFolders) {
    built.set(folderItem.id, folderItem.parentId ?? null);
  }
  cachedParentMapByFolders.set(allFolders, built);
  return built;
}

function isDescendantOfDraggedFolders(
  destFolderId: string,
  draggedIds: readonly string[],
  allFolders?: readonly FolderEntry[]
): boolean {
  if (draggedIds.length === 0) return false;
  const parentMap = resolvePrecomputedParentMap(allFolders);
  if (!parentMap || parentMap.size === 0) return false;
  const draggedSet = activeDraggedIdSet.size === draggedIds.length ? activeDraggedIdSet : new Set(draggedIds);
  const visited = new Set<string>();
  let cursor = parentMap.get(destFolderId) ?? null;
  while (cursor && !visited.has(cursor)) {
    if (draggedSet.has(cursor)) return true;
    visited.add(cursor);
    cursor = parentMap.get(cursor) ?? null;
  }
  return false;
}

function canAcceptInternalDrop(
  dataTransfer: DataTransfer | null,
  destFolderId: string,
  guardOpts?: InternalDropGuardOptions
): boolean {
  if (!hasInternalDragPayload(dataTransfer)) return false;
  const payload = readDraggedInternalPayload(dataTransfer);
  if (activeDraggedIdSet.size > 0 ? activeDraggedIdSet.has(destFolderId) : payload.ids.includes(destFolderId)) {
    return false;
  }
  if (guardOpts?.forbidFolderDrop && payload.hasFolder) return false;
  if (payload.hasFolder && isDescendantOfDraggedFolders(destFolderId, payload.ids, guardOpts?.allFolders)) {
    return false;
  }
  return true;
}

function bindInternalDragSource(
  el: HTMLElement,
  entryId: string,
  isFolderEntry: boolean,
  checkedEntryIds: ReadonlySet<string>,
  knownFolders: readonly FolderEntry[] | undefined,
  enabled: boolean
): void {
  if (!enabled) return;
  el.draggable = true;
  el.addEventListener("dragstart", (ev: DragEvent) => {
    const ids = checkedEntryIds.has(entryId) ? [...checkedEntryIds] : [entryId];
    activeParentFolderMap = new Map<string, string | null>();
    const folderIdSet = new Set<string>();
    for (const folderItem of knownFolders ?? []) {
      folderIdSet.add(folderItem.id);
      activeParentFolderMap.set(folderItem.id, folderItem.parentId ?? null);
    }
    const hasFolder = isFolderEntry || ids.some((id) => folderIdSet.has(id));
    activeInternalDragIds = ids;
    activeInternalDragHasFolder = hasFolder;
    activeDraggedIdSet = new Set(ids);
    if (ev.dataTransfer) {
      ev.dataTransfer.effectAllowed = "move";
      ev.dataTransfer.setData(INTERNAL_DRAG_MIME, JSON.stringify({ ids, hasFolder }));
    }
  });
  el.addEventListener("dragend", () => {
    clearInternalEntryDragState();
  });
}

function bindInternalDropTarget(
  targetEl: HTMLElement,
  destFolderId: string,
  onDropEntries?: (entryIds: string[], targetFolderId: string) => void,
  guardOpts?: InternalDropGuardOptions
): void {
  if (!onDropEntries || !destFolderId) return;
  targetEl.addEventListener("dragover", (ev: DragEvent) => {
    if (!canAcceptInternalDrop(ev.dataTransfer, destFolderId, guardOpts)) return;
    ev.preventDefault();
    ev.stopPropagation();
    if (ev.dataTransfer) ev.dataTransfer.dropEffect = "move";
    targetEl.style.outline = "2px solid var(--ds-accent)";
  });
  targetEl.addEventListener("dragleave", () => {
    targetEl.style.outline = "";
  });
  targetEl.addEventListener("drop", (ev: DragEvent) => {
    targetEl.style.outline = "";
    if (!canAcceptInternalDrop(ev.dataTransfer, destFolderId, guardOpts)) return;
    ev.preventDefault();
    ev.stopPropagation();
    const ids = readDraggedInternalPayload(ev.dataTransfer).ids.filter((item) => item !== destFolderId);
    clearInternalEntryDragState();
    if (ids.length > 0) onDropEntries(ids, destFolderId);
  });
}

const activeBulkSpecByBar = new WeakMap<HTMLElement, BulkActionBarSpec>();

function computeBulkActionBarSignature(spec: BulkActionBarSpec): string {
  return spec.actions
    .map((actItem) => `${actItem.id}:${actItem.label}:${actItem.variantClass}:${Boolean(actItem.disabled)}`)
    .join("|");
}

export function syncBulkActionBarInContainer(
  container: HTMLElement,
  totalSelected: number,
  spec?: BulkActionBarSpec
): void {
  const existingBar = container.querySelector<HTMLElement>(":scope > .ds-bulk-action-bar")
    ?? container.querySelector<HTMLElement>(".ds-bulk-action-bar");
  if (totalSelected <= 0 || !spec || spec.isHidden) {
    existingBar?.remove();
    return;
  }
  const nextSig = computeBulkActionBarSignature(spec);
  if (existingBar && existingBar.parentNode === container && existingBar.dataset.bulkActionsSig === nextSig) {
    activeBulkSpecByBar.set(existingBar, spec);
    const countBadge = existingBar.querySelector<HTMLElement>(".ds-bulk-selected-count");
    if (countBadge) {
      countBadge.textContent = t("docspace.r7.bulkSelectedCount").replace("{count}", String(totalSelected));
    }
    return;
  }
  const nextBar = buildBulkSelectionToolbar(totalSelected, spec, nextSig);
  if (existingBar && existingBar.parentNode === container) {
    existingBar.replaceWith(nextBar);
  } else {
    existingBar?.remove();
    container.prepend(nextBar);
  }
}

function buildBulkSelectionToolbar(totalSelected: number, spec: BulkActionBarSpec, actionsSig: string): HTMLElement {
  const bar = document.createElement("div");
  bar.className = "ds-bulk-action-bar";
  bar.dataset.bulkActionsSig = actionsSig;
  bar.setAttribute("role", "toolbar");
  activeBulkSpecByBar.set(bar, spec);
  const leftSide = document.createElement("div");
  leftSide.className = "ds-toolbar-group";
  const countBadge = Object.assign(document.createElement("span"), {
    className: "ds-pin-badge ds-bulk-selected-count",
    textContent: t("docspace.r7.bulkSelectedCount").replace("{count}", String(totalSelected))
  });
  const clearBtn = Object.assign(document.createElement("button"), {
    type: "button" as const,
    className: "ds-btn ds-btn-ghost ds-btn-xs",
    textContent: t("docspace.r7.bulkClearSelection")
  });
  clearBtn.dataset.bulkAction = "clear";
  clearBtn.addEventListener("click", () => activeBulkSpecByBar.get(bar)?.onClearSelection());
  leftSide.append(countBadge, clearBtn);

  const rightSide = document.createElement("div");
  rightSide.className = "ds-toolbar-group";
  rightSide.style.flexWrap = "wrap";
  for (const act of spec.actions) {
    const actBtn = Object.assign(document.createElement("button"), {
      type: "button" as const,
      className: `ds-btn ${act.variantClass} ds-btn-xs`,
      textContent: act.label,
      disabled: Boolean(act.disabled)
    });
    actBtn.dataset.bulkAction = act.id;
    actBtn.addEventListener("click", () => {
      const liveAct = activeBulkSpecByBar.get(bar)?.actions.find((candidate) => candidate.id === act.id);
      liveAct?.onClick();
    });
    rightSide.appendChild(actBtn);
  }
  bar.append(leftSide, rightSide);
  return bar;
}

export const DIRECTORY_WINDOW_BATCH_SIZE = 120;
const activeStageObservers = new WeakMap<HTMLElement, IntersectionObserver>();
const activeStageWindowExpanders = new WeakMap<HTMLElement, (targetIndex: number) => void>();

export function ensureDirectoryWindowRenderedUpTo(container: HTMLElement, targetIndex: number): void {
  activeStageWindowExpanders.get(container)?.(targetIndex);
}

function disposeStageWindowObserver(container: HTMLElement): void {
  activeStageObservers.get(container)?.disconnect();
  activeStageObservers.delete(container);
  activeStageWindowExpanders.delete(container);
}

function resolveInitialWindowLimit(listing: FolderListing, selectedRef: SelectedItemRef | null): number {
  const total = listing.folders.length + listing.files.length;
  if (!selectedRef || total <= DIRECTORY_WINDOW_BATCH_SIZE) {
    return Math.min(total, DIRECTORY_WINDOW_BATCH_SIZE);
  }
  const selectedIdx = selectedRef.kind === "folder"
    ? listing.folders.findIndex((item) => item.id === selectedRef.item.id)
    : listing.folders.length + listing.files.findIndex((item) => item.id === selectedRef.item.id);
  if (selectedIdx < DIRECTORY_WINDOW_BATCH_SIZE) {
    return DIRECTORY_WINDOW_BATCH_SIZE;
  }
  return Math.min(total, Math.ceil((selectedIdx + 1) / DIRECTORY_WINDOW_BATCH_SIZE) * DIRECTORY_WINDOW_BATCH_SIZE);
}

function createWindowedMoreBar(): { moreBar: HTMLElement; moreBtn: HTMLButtonElement } {
  const moreBar = Object.assign(document.createElement("div"), { className: "ds-windowed-more-bar" });
  moreBar.dataset.windowedSentinel = "true";
  const moreBtn = Object.assign(document.createElement("button"), {
    type: "button" as const,
    className: "ds-btn ds-btn-secondary"
  });
  moreBtn.dataset.action = "show-more-entries";
  moreBar.appendChild(moreBtn);
  return { moreBar, moreBtn };
}

function mountProgressiveWindowItems(
  container: HTMLElement,
  shell: HTMLElement,
  itemsHost: HTMLElement,
  listing: FolderListing,
  selectedRef: SelectedItemRef | null,
  isVdrReorderMode: boolean,
  buildNodeAt: (globalIdx: number) => HTMLElement
): void {
  const totalItems = listing.folders.length + listing.files.length;
  if (totalItems <= DIRECTORY_WINDOW_BATCH_SIZE || isVdrReorderMode) {
    for (let i = 0; i < totalItems; i += 1) itemsHost.appendChild(buildNodeAt(i));
    return;
  }
  let renderedCount = 0;
  const { moreBar, moreBtn } = createWindowedMoreBar();
  const appendBatchUpTo = (targetLimit: number): void => {
    const clamped = Math.min(totalItems, targetLimit);
    if (clamped <= renderedCount) return;
    const frag = document.createDocumentFragment();
    for (let i = renderedCount; i < clamped; i += 1) frag.appendChild(buildNodeAt(i));
    itemsHost.appendChild(frag);
    renderedCount = clamped;
    if (renderedCount >= totalItems) {
      disposeStageWindowObserver(container);
      moreBar.remove();
      return;
    }
    moreBtn.textContent = t("docspace.r16.showMoreEntriesBtn", { shown: renderedCount, total: totalItems });
  };
  moreBtn.addEventListener("click", () => appendBatchUpTo(renderedCount + DIRECTORY_WINDOW_BATCH_SIZE));
  appendBatchUpTo(resolveInitialWindowLimit(listing, selectedRef));
  if (renderedCount < totalItems) {
    shell.appendChild(moreBar);
    bindWindowIntersectionObserver(container, moreBar, () => appendBatchUpTo(renderedCount + DIRECTORY_WINDOW_BATCH_SIZE));
    activeStageWindowExpanders.set(container, (targetIdx: number) => {
      appendBatchUpTo(Math.ceil((targetIdx + 1) / DIRECTORY_WINDOW_BATCH_SIZE) * DIRECTORY_WINDOW_BATCH_SIZE);
    });
  }
}

function bindWindowIntersectionObserver(
  container: HTMLElement,
  sentinelEl: HTMLElement,
  onLoadNext: () => void
): void {
  if (typeof IntersectionObserver !== "function") return;
  const observer = new IntersectionObserver(
    (entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        onLoadNext();
      }
    },
    { root: container, rootMargin: "240px" }
  );
  observer.observe(sentinelEl);
  activeStageObservers.set(container, observer);
}

export function renderEntriesListView(
  container: HTMLElement,
  api: DocSpaceApiClient,
  listing: FolderListing,
  isGridView: boolean,
  selectedRef: SelectedItemRef | null,
  checkedEntryIds: ReadonlySet<string>,
  isTrashSection: boolean,
  callbacks: CenterStageCallbacks,
  sortState: { field: ListSortField; dir: ListSortDir } = { field: "name", dir: "asc" }
): void {
  disposeStageWindowObserver(container);
  container.innerHTML = "";
  bindCanvasContextMenu(container, callbacks);
  if (listing.folders.length === 0 && listing.files.length === 0) {
    if (callbacks.hasActiveFilter) renderEmptyFilteredView(container, callbacks.onClearFilters);
    else renderEmptyDirectoryView(container, isTrashSection, callbacks);
    return;
  }
  syncBulkActionBarInContainer(container, checkedEntryIds.size, callbacks.bulkActionBarSpec);
  const isRoomSelector = callbacks.sdkMode === "room-selector";
  const selectableIds: string[] = [];
  for (const folder of listing.folders) {
    if (isSelectableFolderEntry(folder, isTrashSection, isRoomSelector)) selectableIds.push(folder.id);
  }
  for (const file of listing.files) selectableIds.push(file.id);
  const showSelectAll = !callbacks.isVdrReorderMode && selectableIds.length > 0 && Boolean(callbacks.onToggleSelectAllFiles);
  let checkedSelectableCount = 0;
  for (const id of selectableIds) {
    if (checkedEntryIds.has(id)) checkedSelectableCount += 1;
  }
  const allChecked = showSelectAll && checkedSelectableCount === selectableIds.length;
  const isIndeterminate = showSelectAll && checkedSelectableCount > 0 && checkedSelectableCount < selectableIds.length;
  if (isGridView) {
    renderGridStage(container, api, listing, selectedRef, checkedEntryIds, isTrashSection, callbacks, sortState, showSelectAll, allChecked, isIndeterminate);
    return;
  }
  renderTableStage(container, api, listing, selectedRef, checkedEntryIds, isTrashSection, showSelectAll, callbacks, sortState, allChecked, isIndeterminate);
}

function renderGridStage(
  container: HTMLElement,
  api: DocSpaceApiClient,
  listing: FolderListing,
  selectedRef: SelectedItemRef | null,
  checkedEntryIds: ReadonlySet<string>,
  isTrashSection: boolean,
  callbacks: CenterStageCallbacks,
  sortState: { field: ListSortField; dir: ListSortDir },
  showSelectAll: boolean,
  allChecked: boolean,
  isIndeterminate = false
): void {
  const shell = document.createElement("div");
  shell.className = "ds-grid-shell";
  shell.appendChild(buildGridToolbarRow(sortState, callbacks.onToggleSort, showSelectAll, allChecked, callbacks.onToggleSelectAllFiles, isIndeterminate));
  const gridWrap = document.createElement("div");
  gridWrap.className = "ds-entries-grid";
  shell.appendChild(gridWrap);
  const folderCount = listing.folders.length;
  mountProgressiveWindowItems(
    container,
    shell,
    gridWrap,
    listing,
    selectedRef,
    Boolean(callbacks.isVdrReorderMode),
    (globalIdx) => {
      if (globalIdx < folderCount) {
        return buildFolderGridCard(listing.folders[globalIdx]!, globalIdx, folderCount, api, selectedRef, checkedEntryIds, isTrashSection, callbacks);
      }
      const fileIdx = globalIdx - folderCount;
      return buildFileGridCard(listing.files[fileIdx]!, fileIdx, listing.files.length, api, selectedRef, checkedEntryIds, isTrashSection, callbacks);
    }
  );
  container.appendChild(shell);
}

function renderTableStage(
  container: HTMLElement,
  api: DocSpaceApiClient,
  listing: FolderListing,
  selectedRef: SelectedItemRef | null,
  checkedEntryIds: ReadonlySet<string>,
  isTrashSection: boolean,
  hasCheckboxColumn: boolean,
  callbacks: CenterStageCallbacks,
  sortState: { field: ListSortField; dir: ListSortDir },
  allChecked: boolean,
  isIndeterminate = false
): void {
  const shell = document.createElement("div");
  shell.className = "ds-list-shell";
  const listWrap = document.createElement("div");
  listWrap.className = "ds-entries-list";
  shell.append(
    buildListHeaderRow(sortState, callbacks.onToggleSort, hasCheckboxColumn, allChecked, callbacks.onToggleSelectAllFiles, isIndeterminate),
    listWrap
  );
  const folderCount = listing.folders.length;
  mountProgressiveWindowItems(
    container,
    shell,
    listWrap,
    listing,
    selectedRef,
    Boolean(callbacks.isVdrReorderMode),
    (globalIdx) => {
      if (globalIdx < folderCount) {
        return buildFolderRow(listing.folders[globalIdx]!, globalIdx, folderCount, api, selectedRef, checkedEntryIds, isTrashSection, hasCheckboxColumn, callbacks);
      }
      const fileIdx = globalIdx - folderCount;
      return buildFileRow(listing.files[fileIdx]!, fileIdx, listing.files.length, api, selectedRef, checkedEntryIds, isTrashSection, callbacks);
    }
  );
  container.appendChild(shell);
}

function bindCanvasContextMenu(container: HTMLElement, callbacks: CenterStageCallbacks): void {
  container.oncontextmenu = (ev: MouseEvent): void => {
    const target = ev.target as HTMLElement | null;
    if (target?.closest(".ds-entry-row, .ds-grid-card")) return;
    if (!callbacks.onCanvasContextMenu) return;
    ev.preventDefault();
    callbacks.onCanvasContextMenu(ev.clientX, ev.clientY);
  };
}

function resolveSortColumnLabel(field: ListSortField): string {
  if (field === "size") return t("docspace.inspector.sizeLabel");
  if (field === "role") return t("docspace.actions.colRole");
  if (field === "updated") return t("docspace.actions.colUpdated");
  return t("docspace.actions.colName");
}

function createSelectAllCheckboxElement(
  allChecked: boolean,
  isIndeterminate: boolean,
  onToggleSelectAll: (checked: boolean) => void
): HTMLInputElement {
  const chk = document.createElement("input");
  chk.type = "checkbox";
  chk.dataset.dsSelectAll = "true";
  chk.checked = allChecked;
  chk.indeterminate = isIndeterminate;
  chk.setAttribute("aria-checked", isIndeterminate ? "mixed" : String(allChecked));
  chk.setAttribute("aria-label", t("docspace.r15.selectAllItemsAria"));
  chk.addEventListener("change", () => onToggleSelectAll(chk.checked));
  return chk;
}

function buildGridToolbarRow(
  sortState: { field: ListSortField; dir: ListSortDir },
  onToggleSort?: (field: ListSortField) => void,
  showSelectAll = false,
  allChecked = false,
  onToggleSelectAll?: (checked: boolean) => void,
  isIndeterminate = false
): HTMLElement {
  const bar = document.createElement("div");
  bar.className = "ds-grid-toolbar";
  const left = document.createElement("div");
  left.className = "ds-grid-toolbar-left";
  if (showSelectAll && onToggleSelectAll) {
    const label = document.createElement("label");
    label.className = "ds-checkbox-row";
    const chk = createSelectAllCheckboxElement(allChecked, isIndeterminate, onToggleSelectAll);
    const txt = Object.assign(document.createElement("span"), { textContent: trCenterText("docspace.r5.selectAllItems", "全选", "Select all") });
    label.append(chk, txt);
    left.appendChild(label);
  }
  const right = document.createElement("div");
  right.className = "ds-grid-toolbar-sort";
  for (const field of ["name", "role", "size", "updated"] as const) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `ds-sort-col-btn${sortState.field === field ? " is-active" : ""}`;
    const arrow = sortState.field === field ? (sortState.dir === "asc" ? " ↑" : " ↓") : "";
    btn.textContent = `${resolveSortColumnLabel(field)}${arrow}`;
    if (onToggleSort) btn.addEventListener("click", () => onToggleSort(field));
    right.appendChild(btn);
  }
  bar.append(left, right);
  return bar;
}

function buildListHeaderRow(
  sortState: { field: ListSortField; dir: ListSortDir },
  onToggleSort?: (field: ListSortField) => void,
  showSelectAll = false,
  allChecked = false,
  onToggleSelectAll?: (checked: boolean) => void,
  isIndeterminate = false
): HTMLElement {
  const hdr = document.createElement("div");
  hdr.className = "ds-list-header";
  const cols: Array<{ field?: ListSortField; label: string; alignRight?: boolean }> = [
    { field: "name", label: resolveSortColumnLabel("name") },
    { field: "size", label: resolveSortColumnLabel("size") },
    { field: "role", label: resolveSortColumnLabel("role") },
    { field: "updated", label: resolveSortColumnLabel("updated") },
    { label: t("docspace.actions.colActions"), alignRight: true }
  ];
  for (const spec of cols) {
    if (spec.field === "name" && showSelectAll && onToggleSelectAll) {
      hdr.appendChild(buildNameColWithSelectAll(sortState, allChecked, isIndeterminate, onToggleSelectAll, onToggleSort));
      continue;
    }
    const sizeCls = spec.field === "size" ? " ds-col-size" : "";
    if (spec.field && onToggleSort) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `ds-sort-col-btn${sortState.field === spec.field ? " is-active" : ""}${sizeCls}`;
      const arrow = sortState.field === spec.field ? (sortState.dir === "asc" ? " ↑" : " ↓") : "";
      btn.textContent = `${spec.label}${arrow}`;
      btn.addEventListener("click", () => onToggleSort(spec.field!));
      hdr.appendChild(btn);
      continue;
    }
    const col = document.createElement("span");
    if (sizeCls) col.className = "ds-col-size";
    if (spec.alignRight) col.style.textAlign = "right";
    col.textContent = spec.label;
    hdr.appendChild(col);
  }
  return hdr;
}

function buildNameColWithSelectAll(
  sortState: { field: ListSortField; dir: ListSortDir },
  allChecked: boolean,
  isIndeterminate: boolean,
  onToggleSelectAll: (checked: boolean) => void,
  onToggleSort?: (field: ListSortField) => void
): HTMLElement {
  const wrap = document.createElement("div");
  wrap.style.cssText = "display:flex;align-items:center;gap:8px;";
  wrap.appendChild(createSelectAllCheckboxElement(allChecked, isIndeterminate, onToggleSelectAll));
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = `ds-sort-col-btn${sortState.field === "name" ? " is-active" : ""}`;
  const arrow = sortState.field === "name" ? (sortState.dir === "asc" ? " ↑" : " ↓") : "";
  btn.textContent = `${t("docspace.actions.colName")}${arrow}`;
  if (onToggleSort) btn.addEventListener("click", () => onToggleSort("name"));
  wrap.appendChild(btn);
  return wrap;
}

function renderEmptyFilteredView(container: HTMLElement, onClearFilters?: () => void): void {
  const isEn = getLocale() === "en-US";
  const empty = document.createElement("div");
  empty.className = "ds-empty-state";
  const heading = Object.assign(document.createElement("h4"), {
    textContent: isEn ? "No matching items found" : "未找到匹配结果"
  });
  const desc = Object.assign(document.createElement("p"), {
    textContent: isEn ? "Try adjusting your search keywords or active filter criteria." : "请尝试调整搜索关键词，或清空当前的筛选条件。"
  });
  empty.append(createEmptyStateGraphic(), heading, desc);
  if (onClearFilters) {
    const actions = Object.assign(document.createElement("div"), { className: "ds-empty-actions" });
    const clearBtn = Object.assign(document.createElement("button"), {
      type: "button" as const,
      className: "ds-btn ds-btn-secondary",
      textContent: isEn ? "Clear filters" : "清空筛选条件"
    });
    clearBtn.addEventListener("click", onClearFilters);
    actions.appendChild(clearBtn);
    empty.appendChild(actions);
  }
  container.appendChild(empty);
}

function renderEmptyDirectoryView(container: HTMLElement, isTrashSection: boolean, callbacks: CenterStageCallbacks): void {
  const empty = document.createElement("div");
  empty.className = "ds-empty-state";
  const heading = Object.assign(document.createElement("h4"), {
    textContent: isTrashSection ? t("docspace.actions.emptyTrashTitle") : t("docspace.actions.emptyFolderTitle")
  });
  const desc = Object.assign(document.createElement("p"), {
    textContent: isTrashSection
      ? t("docspace.actions.emptyTrashDesc")
      : callbacks.isWritableView
        ? t("docspace.actions.emptyFolderDesc")
        : t("docspace.actions.emptyReadOnlyDesc")
  });
  empty.append(createEmptyStateGraphic(), heading, desc);
  if (!isTrashSection && callbacks.isWritableView && (callbacks.onOpenNewMenuFromAnchor || callbacks.onTriggerUploadFiles)) {
    const actions = Object.assign(document.createElement("div"), { className: "ds-empty-actions" });
    if (callbacks.onOpenNewMenuFromAnchor) {
      const newBtn = Object.assign(document.createElement("button"), {
        type: "button" as const,
        className: "ds-btn ds-btn-primary",
        textContent: `+ ${t("docspace.actions.newWriter").replace(/\s*\([^)]+\)$/, "")}`
      });
      newBtn.addEventListener("click", () => callbacks.onOpenNewMenuFromAnchor?.(newBtn));
      actions.appendChild(newBtn);
    }
    if (callbacks.onTriggerUploadFiles) {
      const upBtn = Object.assign(document.createElement("button"), {
        type: "button" as const,
        className: "ds-btn ds-btn-secondary",
        textContent: t("docspace.actions.uploadFiles")
      });
      upBtn.addEventListener("click", () => callbacks.onTriggerUploadFiles?.());
      actions.appendChild(upBtn);
    }
    empty.appendChild(actions);
  }
  container.appendChild(empty);
}

function makeEntryCheckbox(
  ref: SelectedItemRef,
  isChecked: boolean,
  callbacks: CenterStageCallbacks
): HTMLInputElement {
  const checkbox = document.createElement("input");
  checkbox.type = "checkbox";
  checkbox.checked = isChecked;
  checkbox.dataset.entryCheckbox = ref.item.id;
  checkbox.setAttribute("aria-label", t("docspace.r15.selectEntryAria", { name: ref.item.title }));
  let lastClickShift = false;
  checkbox.addEventListener("click", (ev) => {
    lastClickShift = ev.shiftKey;
    ev.stopPropagation();
  });
  checkbox.addEventListener("change", () => {
    const shiftFlag = lastClickShift;
    lastClickShift = false;
    if (callbacks.onEntryCheckboxInteract) {
      callbacks.onEntryCheckboxInteract(ref, checkbox.checked, shiftFlag);
    } else {
      callbacks.onToggleMultiSelectFile(ref.item.id, checkbox.checked);
    }
  });
  return checkbox;
}

function buildFolderGridCard(
  folder: FolderEntry,
  idx: number,
  totalFolders: number,
  api: DocSpaceApiClient,
  selectedRef: SelectedItemRef | null,
  checkedEntryIds: ReadonlySet<string>,
  isTrashSection: boolean,
  callbacks: CenterStageCallbacks
): HTMLElement {
  const isSel = selectedRef?.kind === "folder" && selectedRef.item.id === folder.id;
  const card = document.createElement("div");
  card.className = `ds-grid-card${isSel ? " selected" : ""}`;
  card.dataset.entryId = folder.id;
  card.dataset.entryKind = "folder";
  card.dataset.entryKey = `folder:${folder.id}`;

  const top = document.createElement("div");
  top.className = "ds-grid-card-top";
  const topLeft = document.createElement("div");
  topLeft.className = "ds-grid-card-top-left";
  const folderRef: SelectedItemRef = { kind: "folder", item: folder };
  const isRoomSelector = callbacks.sdkMode === "room-selector";
  if (isSelectableFolderEntry(folder, isTrashSection, isRoomSelector)) {
    topLeft.appendChild(makeEntryCheckbox(folderRef, checkedEntryIds.has(folder.id), callbacks));
  }
  const vdrNum = callbacks.vdrIndexMap?.get(folder.id);
  if (vdrNum) topLeft.appendChild(makeVdrIndexBadge(vdrNum));
  const getEntries = (): ContextMenuEntry[] => buildFolderContextEntries(folder, api, isTrashSection, callbacks);
  top.append(topLeft, buildFolderActionGroup(folder, idx, totalFolders, api, isTrashSection, callbacks, getEntries));

  const visual = document.createElement("div");
  visual.className = "ds-grid-card-visual";
  visual.appendChild(createColoredFolderBadge(folder, "lg"));
  const titleEl = Object.assign(document.createElement("div"), {
    className: "ds-grid-card-title",
    textContent: formatFolderDisplayTitle(folder)
  });
  const onFolderPrimaryTrigger = resolveFolderPrimaryTrigger(folder, folderRef, checkedEntryIds, callbacks);
  if (!isTrashSection) bindDirectOpenTrigger(visual, titleEl, onFolderPrimaryTrigger);

  card.append(top, visual, titleEl, buildFolderGridFooter(folder, callbacks));
  bindFolderDragAndDropBehavior(card, folder, checkedEntryIds, isTrashSection, callbacks);
  bindCardSurfaceEvents(
    card,
    folderRef,
    isTrashSection || isRoomSelector,
    () => callbacks.onOpenFolder(folder.id),
    getEntries,
    callbacks
  );
  return card;
}

function resolveFolderPrimaryTrigger(
  folder: FolderEntry,
  folderRef: SelectedItemRef,
  checkedEntryIds: ReadonlySet<string>,
  callbacks: CenterStageCallbacks
): () => void {
  if (callbacks.sdkMode === "room-selector") {
    return () => {
      if (callbacks.onEntrySurfaceClick) {
        callbacks.onEntrySurfaceClick(folderRef, { shiftKey: false, metaOrCtrlKey: false });
      } else {
        callbacks.onToggleMultiSelectFile(folder.id, !checkedEntryIds.has(folder.id));
      }
    };
  }
  return () => callbacks.onOpenFolder(folder.id);
}

function bindFolderDragAndDropBehavior(
  el: HTMLElement,
  folder: FolderEntry,
  checkedEntryIds: ReadonlySet<string>,
  isTrashSection: boolean,
  callbacks: CenterStageCallbacks
): void {
  if (isTrashSection || callbacks.isSelectorMode || callbacks.isVdrReorderMode) return;
  const canDragSelf = !folder.folderType.endsWith("_room") && folder.capabilities.canDeleteContent && Boolean(callbacks.onInternalDropMove);
  bindInternalDragSource(el, folder.id, true, checkedEntryIds, callbacks.allKnownFolders, canDragSelf);
  if (folder.capabilities.canCreateContent && folder.rootFolderType !== "archive_root") {
    bindInternalDropTarget(el, folder.id, callbacks.onInternalDropMove, {
      forbidFolderDrop: folder.folderType === "ai_knowledge",
      allFolders: callbacks.allKnownFolders
    });
  }
}

function makeLocationPathBadge(locationPath: string | undefined, shouldShow?: boolean): HTMLElement | null {
  const cleanPath = (locationPath ?? "").trim();
  if (!shouldShow || !cleanPath) return null;
  const badge = document.createElement("span");
  badge.className = "ds-pin-badge ds-location-badge";
  badge.title = cleanPath;
  badge.textContent = cleanPath;
  return badge;
}

function buildFolderGridFooter(folder: FolderEntry, callbacks: CenterStageCallbacks): HTMLElement {
  const foot = document.createElement("div");
  foot.className = "ds-grid-card-foot";
  const badges = document.createElement("div");
  badges.className = "ds-grid-card-badges";
  if (folder.isPinned) badges.appendChild(makeStatusChip(t("docspace.rooms.pinnedBadge")));
  if (folder.isFavorite) badges.appendChild(makeStatusChip("★"));
  const locBadge = makeLocationPathBadge(folder.locationPath, callbacks.canShowOpenLocation);
  if (locBadge) badges.appendChild(locBadge);
  if (!folder.isPinned && !folder.isFavorite && !locBadge) {
    badges.appendChild(Object.assign(document.createElement("span"), { className: "ds-role-pill", textContent: t(`docspace.shareRoles.${folder.effectiveRole}`) }));
  }
  const metaRight = `${formatEntryByteSize(folder.usedBytes)} · ${formatShortRelativeTime(folder.updatedAt)}`;
  const timeEl = Object.assign(document.createElement("span"), { className: "ds-time-col", textContent: metaRight });
  foot.append(badges, timeEl);
  return foot;
}

function buildFileGridCard(
  file: FileEntry,
  idx: number,
  totalFiles: number,
  api: DocSpaceApiClient,
  selectedRef: SelectedItemRef | null,
  checkedEntryIds: ReadonlySet<string>,
  isTrashSection: boolean,
  callbacks: CenterStageCallbacks
): HTMLElement {
  const isSel = selectedRef?.kind === "file" && selectedRef.item.id === file.id;
  const card = document.createElement("div");
  card.className = `ds-grid-card${isSel ? " selected" : ""}`;
  card.dataset.entryId = file.id;
  card.dataset.entryKind = "file";
  card.dataset.entryKey = `file:${file.id}`;

  const top = document.createElement("div");
  top.className = "ds-grid-card-top";
  const topLeft = buildFileGridTopLeft(file, checkedEntryIds.has(file.id), callbacks);
  const getEntries = (): ContextMenuEntry[] => buildFileContextEntries(file, api, isTrashSection, callbacks);
  top.append(topLeft, buildFileRowRightActions(file, idx, totalFiles, api, isTrashSection, callbacks));

  const visual = document.createElement("div");
  visual.className = "ds-grid-card-visual";
  visual.appendChild(createFileVisualBadge(file.componentKind, "lg", file.ext || file.title));
  const titleEl = Object.assign(document.createElement("div"), { className: "ds-grid-card-title", textContent: file.title });
  if (!isTrashSection && !callbacks.isSelectorMode) {
    bindDirectOpenTrigger(visual, titleEl, () => callbacks.onOpenFileInEditor(file));
  }

  card.append(top, visual, titleEl, buildFileGridFooter(file, callbacks));
  const isLockBlocked = isFileWriteBlockedByLock(file, callbacks.currentUserId);
  const canDrag = !isTrashSection && !callbacks.isSelectorMode && !callbacks.isVdrReorderMode && !isLockBlocked && file.capabilities.canDeleteContent && Boolean(callbacks.onInternalDropMove);
  bindInternalDragSource(card, file.id, false, checkedEntryIds, callbacks.allKnownFolders, canDrag);
  bindCardSurfaceEvents(card, { kind: "file", item: file }, isTrashSection, () => callbacks.onOpenFileInEditor(file), getEntries, callbacks);
  return card;
}

function buildFileGridTopLeft(
  file: FileEntry,
  isChecked: boolean,
  callbacks: CenterStageCallbacks
): HTMLElement {
  const topLeft = document.createElement("div");
  topLeft.className = "ds-grid-card-top-left";
  topLeft.appendChild(makeEntryCheckbox({ kind: "file", item: file }, isChecked, callbacks));
  const vdrNum = callbacks.vdrIndexMap?.get(file.id);
  if (vdrNum) topLeft.appendChild(makeVdrIndexBadge(vdrNum));
  appendUnreadDotIfNeeded(topLeft, file, callbacks);
  return topLeft;
}

function buildFileGridFooter(file: FileEntry, callbacks: CenterStageCallbacks): HTMLElement {
  const foot = document.createElement("div");
  foot.className = "ds-grid-card-foot";
  const badges = document.createElement("div");
  badges.className = "ds-grid-card-badges";
  badges.appendChild(Object.assign(document.createElement("span"), { className: "ds-ver-chip", textContent: `v${file.currentVersion}` }));
  appendFileStateBadges(badges, file);
  const locBadge = makeLocationPathBadge(file.locationPath, callbacks.canShowOpenLocation);
  if (locBadge) badges.appendChild(locBadge);
  const metaRight = `${formatEntryByteSize(file.sizeBytes)} · ${formatShortRelativeTime(file.updatedAt)}`;
  const timeEl = Object.assign(document.createElement("span"), { className: "ds-time-col", textContent: metaRight });
  foot.append(badges, timeEl);
  return foot;
}

function bindCardSurfaceEvents(
  card: HTMLElement,
  ref: SelectedItemRef,
  isTrashSection: boolean,
  onPrimaryOpen: () => void,
  getEntries: () => ContextMenuEntry[],
  callbacks: CenterStageCallbacks
): void {
  card.tabIndex = 0;
  card.addEventListener("focus", (ev) => {
    if (ev.target === card) callbacks.onSelectEntry(ref);
  });
  card.addEventListener("click", (ev: MouseEvent) => {
    const targetEl = ev.target instanceof HTMLElement ? ev.target : null;
    if (targetEl?.closest("button, a, input, label")) return;
    if (callbacks.onEntrySurfaceClick) {
      callbacks.onEntrySurfaceClick(ref, { shiftKey: ev.shiftKey, metaOrCtrlKey: ev.metaKey || ev.ctrlKey });
    } else {
      callbacks.onSelectEntry(ref);
    }
  });
  card.addEventListener("dblclick", (ev: MouseEvent) => {
    if (ev.shiftKey || ev.metaKey || ev.ctrlKey) return;
    if (!isTrashSection) onPrimaryOpen();
  });
  card.addEventListener("contextmenu", (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    openContextMenuAt(ev.clientX, ev.clientY, getEntries());
  });
}

function buildFolderRow(
  folder: FolderEntry,
  idx: number,
  totalFolders: number,
  api: DocSpaceApiClient,
  selectedRef: SelectedItemRef | null,
  checkedEntryIds: ReadonlySet<string>,
  isTrashSection: boolean,
  hasCheckboxColumn: boolean,
  callbacks: CenterStageCallbacks
): HTMLElement {
  const row = document.createElement("div");
  const isSel = selectedRef?.kind === "folder" && selectedRef.item.id === folder.id;
  row.className = `ds-entry-row${isSel ? " selected" : ""}`;
  row.dataset.entryId = folder.id;
  row.dataset.entryKind = "folder";
  row.dataset.entryKey = `folder:${folder.id}`;

  const titleBox = buildFolderRowTitleBox(folder, checkedEntryIds.has(folder.id), isTrashSection, hasCheckboxColumn, callbacks);
  const sizeEl = Object.assign(document.createElement("span"), {
    className: "ds-acl-sub ds-col-size",
    textContent: formatEntryByteSize(folder.usedBytes)
  });
  const roleTag = Object.assign(document.createElement("span"), {
    className: "ds-role-pill",
    textContent: t(`docspace.shareRoles.${folder.effectiveRole}`)
  });
  const timeEl = Object.assign(document.createElement("span"), {
    className: "ds-time-col",
    textContent: formatShortRelativeTime(folder.updatedAt)
  });
  const getEntries = (): ContextMenuEntry[] => buildFolderContextEntries(folder, api, isTrashSection, callbacks);
  const actionsCell = buildFolderActionGroup(folder, idx, totalFolders, api, isTrashSection, callbacks, getEntries);
  row.append(titleBox, sizeEl, roleTag, timeEl, actionsCell);
  bindFolderDragAndDropBehavior(row, folder, checkedEntryIds, isTrashSection, callbacks);
  const isRoomSelector = callbacks.sdkMode === "room-selector";
  bindCardSurfaceEvents(
    row,
    { kind: "folder", item: folder },
    isTrashSection || isRoomSelector,
    () => callbacks.onOpenFolder(folder.id),
    getEntries,
    callbacks
  );
  return row;
}

function buildFolderRowTitleBox(
  folder: FolderEntry,
  isChecked: boolean,
  isTrashSection: boolean,
  hasCheckboxColumn: boolean,
  callbacks: CenterStageCallbacks
): HTMLElement {
  const titleBox = document.createElement("div");
  titleBox.className = "ds-entry-meta";
  const folderRef: SelectedItemRef = { kind: "folder", item: folder };
  const isRoomSelector = callbacks.sdkMode === "room-selector";
  if (isSelectableFolderEntry(folder, isTrashSection, isRoomSelector)) {
    titleBox.appendChild(makeEntryCheckbox(folderRef, isChecked, callbacks));
  } else if (hasCheckboxColumn) {
    titleBox.appendChild(Object.assign(document.createElement("span"), { className: "ds-checkbox-spacer" }));
  }
  const vdrNum = callbacks.vdrIndexMap?.get(folder.id);
  if (vdrNum) titleBox.appendChild(makeVdrIndexBadge(vdrNum));
  const folderIcon = createColoredFolderBadge(folder);
  const nameEl = Object.assign(document.createElement("span"), {
    className: "ds-entry-title-text",
    textContent: formatFolderDisplayTitle(folder)
  });
  if (!isTrashSection) {
    const onTrigger = isRoomSelector
      ? () => {
          if (callbacks.onEntrySurfaceClick) {
            callbacks.onEntrySurfaceClick(folderRef, { shiftKey: false, metaOrCtrlKey: false });
          } else {
            callbacks.onToggleMultiSelectFile(folder.id, !isChecked);
          }
        }
      : () => callbacks.onOpenFolder(folder.id);
    bindDirectOpenTrigger(folderIcon, nameEl, onTrigger);
  }
  titleBox.append(folderIcon, nameEl);
  const locBadge = makeLocationPathBadge(folder.locationPath, callbacks.canShowOpenLocation);
  if (locBadge) titleBox.appendChild(locBadge);
  if (folder.isPinned) titleBox.appendChild(makeStatusChip(t("docspace.rooms.pinnedBadge")));
  if (folder.isFavorite) titleBox.appendChild(makeStatusChip("★"));
  return titleBox;
}

function bindDirectOpenTrigger(iconEl: HTMLElement, titleEl: HTMLElement, onTriggerOpen: () => void): void {
  iconEl.classList.add("is-clickable");
  titleEl.classList.add("is-clickable");
  const handleOpen = (ev: MouseEvent): void => {
    if (ev.shiftKey || ev.metaKey || ev.ctrlKey) return;
    ev.stopPropagation();
    onTriggerOpen();
  };
  iconEl.addEventListener("click", handleOpen);
  titleEl.addEventListener("click", handleOpen);
}

function buildFileRow(
  file: FileEntry,
  idx: number,
  totalFiles: number,
  api: DocSpaceApiClient,
  selectedRef: SelectedItemRef | null,
  checkedEntryIds: ReadonlySet<string>,
  isTrashSection: boolean,
  callbacks: CenterStageCallbacks
): HTMLElement {
  const row = document.createElement("div");
  const isSel = selectedRef?.kind === "file" && selectedRef.item.id === file.id;
  row.className = `ds-entry-row${isSel ? " selected" : ""}`;
  row.dataset.entryId = file.id;
  row.dataset.entryKind = "file";
  row.dataset.entryKey = `file:${file.id}`;

  const left = buildFileRowLeftMeta(file, checkedEntryIds.has(file.id), isTrashSection, callbacks);
  const sizeEl = Object.assign(document.createElement("span"), {
    className: "ds-acl-sub ds-col-size",
    textContent: formatEntryByteSize(file.sizeBytes)
  });
  const roleTag = Object.assign(document.createElement("span"), {
    className: "ds-role-pill",
    textContent: t(`docspace.shareRoles.${file.effectiveRole}`)
  });
  const timeEl = Object.assign(document.createElement("span"), {
    className: "ds-time-col",
    textContent: formatShortRelativeTime(file.updatedAt)
  });
  const right = buildFileRowRightActions(file, idx, totalFiles, api, isTrashSection, callbacks);
  row.append(left, sizeEl, roleTag, timeEl, right);
  const isLockBlocked = isFileWriteBlockedByLock(file, callbacks.currentUserId);
  const canDrag = !isTrashSection && !callbacks.isSelectorMode && !callbacks.isVdrReorderMode && !isLockBlocked && file.capabilities.canDeleteContent && Boolean(callbacks.onInternalDropMove);
  bindInternalDragSource(row, file.id, false, checkedEntryIds, callbacks.allKnownFolders, canDrag);
  const getEntries = (): ContextMenuEntry[] => buildFileContextEntries(file, api, isTrashSection, callbacks);
  bindCardSurfaceEvents(row, { kind: "file", item: file }, isTrashSection, () => callbacks.onOpenFileInEditor(file), getEntries, callbacks);
  return row;
}

function buildFileRowLeftMeta(
  file: FileEntry,
  isChecked: boolean,
  isTrashSection: boolean,
  callbacks: CenterStageCallbacks
): HTMLElement {
  const left = document.createElement("div");
  left.className = "ds-entry-meta";
  left.appendChild(makeEntryCheckbox({ kind: "file", item: file }, isChecked, callbacks));
  const vdrNum = callbacks.vdrIndexMap?.get(file.id);
  if (vdrNum) left.appendChild(makeVdrIndexBadge(vdrNum));
  const fileBadge = createFileVisualBadge(file.componentKind, "sm", file.ext || file.title);
  const nameSpan = Object.assign(document.createElement("span"), { className: "ds-entry-title-text", textContent: file.title });
  if (!isTrashSection && !callbacks.isSelectorMode) {
    bindDirectOpenTrigger(fileBadge, nameSpan, () => callbacks.onOpenFileInEditor(file));
  }
  const verChip = Object.assign(document.createElement("span"), { className: "ds-ver-chip", textContent: `v${file.currentVersion}` });
  left.append(fileBadge, nameSpan, verChip);
  const locBadge = makeLocationPathBadge(file.locationPath, callbacks.canShowOpenLocation);
  if (locBadge) left.appendChild(locBadge);
  appendFileStateBadges(left, file);
  appendUnreadDotIfNeeded(left, file, callbacks);
  return left;
}

function appendUnreadDotIfNeeded(container: HTMLElement, file: FileEntry, callbacks: CenterStageCallbacks): void {
  if (!callbacks.lastReadAtMs || Date.parse(file.updatedAt) <= callbacks.lastReadAtMs) return;
  if (callbacks.readFileIds?.has(file.id)) return;
  if (callbacks.currentUserId && (file.updatedBy === callbacks.currentUserId || (!file.updatedBy && file.ownerId === callbacks.currentUserId))) {
    return;
  }
  container.appendChild(Object.assign(document.createElement("span"), { className: "ds-unread-dot" }));
}

function makeStatusChip(text: string): HTMLElement {
  const chip = document.createElement("span");
  chip.className = "ds-pin-badge";
  chip.textContent = text;
  return chip;
}

function appendFileStateBadges(container: HTMLElement, file: FileEntry): void {
  if (file.isFormFillingStarted) {
    container.appendChild(makeStatusChip(trCenterText("docspace.r5.formCollectingBadge", "收集中", "Collecting")));
  }
  if (file.isLocked) {
    const cleanLockedText = t("docspace.admin.lockedBadge").replace(/^🔒\s*/, "");
    container.appendChild(makeStatusChip(cleanLockedText));
  }
  if (file.isFavorite) container.appendChild(makeStatusChip("★"));
  if (file.isTemplate) container.appendChild(makeStatusChip(t("docspace.admin.templateBadge")));
}

function createColoredFolderBadge(folder: FolderEntry, size: "sm" | "lg" = "sm"): HTMLElement {
  const icon = createFolderVisualBadge(folder.folderType, size);
  if (folder.coverImageUrl && folder.folderType.endsWith("_room")) {
    icon.innerHTML = "";
    icon.style.overflow = "hidden";
    icon.style.padding = "0";
    const img = Object.assign(document.createElement("img"), { src: folder.coverImageUrl, alt: "" });
    img.style.cssText = "width:100%;height:100%;object-fit:cover;display:block;";
    icon.appendChild(img);
    return icon;
  }
  if (folder.logoColor && folder.folderType.endsWith("_room")) {
    const hex = folder.logoColor.startsWith("#") ? folder.logoColor : `#${folder.logoColor}`;
    const isDarkTheme = typeof document !== "undefined" && document.documentElement?.dataset?.dsTheme === "dark";
    const displayColor = isDarkTheme ? `color-mix(in srgb, ${hex} 48%, #ffffff)` : hex;
    icon.style.borderColor = displayColor;
    icon.style.color = displayColor;
  }
  return icon;
}

function makeVdrIndexBadge(numText: string): HTMLElement {
  return Object.assign(document.createElement("span"), { className: "ds-vdr-index-badge", textContent: numText });
}

function makeVdrReorderControls(
  entryType: "folder" | "file",
  entryId: string,
  idx: number,
  groupLen: number,
  callbacks: CenterStageCallbacks
): HTMLElement | null {
  if (!callbacks.isVdrReorderMode || !callbacks.onMoveVdrItem) return null;
  const wrap = Object.assign(document.createElement("span"), { className: "ds-vdr-reorder-btns" });
  const upLabel = t("docspace.r10.vdrMoveUpAria");
  const upBtn = Object.assign(document.createElement("button"), {
    type: "button" as const,
    className: "ds-icon-btn",
    textContent: "↑",
    title: upLabel,
    disabled: idx <= 0
  });
  upBtn.setAttribute("aria-label", upLabel);
  upBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    if (!upBtn.disabled) callbacks.onMoveVdrItem?.(entryType, entryId, -1);
  });
  const downLabel = t("docspace.r10.vdrMoveDownAria");
  const downBtn = Object.assign(document.createElement("button"), {
    type: "button" as const,
    className: "ds-icon-btn",
    textContent: "↓",
    title: downLabel,
    disabled: idx >= groupLen - 1
  });
  downBtn.setAttribute("aria-label", downLabel);
  downBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    if (!downBtn.disabled) callbacks.onMoveVdrItem?.(entryType, entryId, 1);
  });
  wrap.append(upBtn, downBtn);
  return wrap;
}

function makeRowInfoIconBtn(ref: SelectedItemRef, callbacks: CenterStageCallbacks): HTMLButtonElement {
  const infoBtn = document.createElement("button");
  infoBtn.type = "button";
  infoBtn.className = "ds-icon-btn ds-row-info-btn";
  infoBtn.title = t("docspace.contextMenu.details");
  infoBtn.setAttribute("aria-label", t("docspace.contextMenu.details"));
  infoBtn.appendChild(createActionSvgIcon("info", 15));
  infoBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    (callbacks.onOpenDetailsInspector ?? callbacks.onSelectEntry)(ref);
  });
  return infoBtn;
}

function makeRowMorePopoverBtn(getEntries: () => ContextMenuEntry[]): HTMLButtonElement {
  const moreBtn = document.createElement("button");
  moreBtn.type = "button";
  moreBtn.className = "ds-icon-btn ds-row-more-btn";
  moreBtn.title = t("docspace.contextMenu.moreSub");
  moreBtn.setAttribute("aria-label", moreBtn.title);
  moreBtn.appendChild(createActionSvgIcon("moreHorizontal", 16));
  moreBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    openPopoverMenuForAnchor(moreBtn, getEntries(), "bottom-right");
  });
  return moreBtn;
}

export async function restoreTrashFileWithFallbackNotice(
  api: DocSpaceApiClient,
  file: FileEntry,
  onMutated: () => void
): Promise<void> {
  const restored = await api.restoreFileFromTrash(file.id);
  notifyTrashEntryRestored(restored.restoredToFallbackRoot === true);
  onMutated();
}

export async function restoreTrashFolderWithFallbackNotice(
  api: DocSpaceApiClient,
  folder: FolderEntry,
  onMutated: () => void
): Promise<void> {
  const restored = await api.restoreFolderFromTrash(folder.id);
  notifyTrashEntryRestored(restored.restoredToFallbackRoot === true);
  onMutated();
}

function buildFolderActionGroup(
  folder: FolderEntry,
  idx: number,
  totalFolders: number,
  api: DocSpaceApiClient,
  isTrashSection: boolean,
  callbacks: CenterStageCallbacks,
  getEntries: () => ContextMenuEntry[]
): HTMLElement {
  const cell = document.createElement("div");
  cell.className = "ds-entry-actions-cell";
  const reorderEl = makeVdrReorderControls("folder", folder.id, idx, totalFolders, callbacks);
  if (reorderEl) cell.appendChild(reorderEl);
  if (isTrashSection) {
    const restoreBtn = Object.assign(document.createElement("button"), {
      type: "button" as const,
      className: "ds-btn ds-btn-secondary ds-btn-xs",
      textContent: t("docspace.actions.restoreFromTrash")
    });
    restoreBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      void restoreTrashFolderWithFallbackNotice(api, folder, callbacks.onMutated).catch(notifyRequestError);
    });
    cell.appendChild(restoreBtn);
  }
  cell.append(makeRowInfoIconBtn({ kind: "folder", item: folder }, callbacks), makeRowMorePopoverBtn(getEntries));
  return cell;
}

function buildFileRowRightActions(
  file: FileEntry,
  idx: number,
  totalFiles: number,
  api: DocSpaceApiClient,
  isTrashSection: boolean,
  callbacks: CenterStageCallbacks
): HTMLElement {
  const right = document.createElement("div");
  right.className = "ds-entry-actions-cell";
  const reorderEl = makeVdrReorderControls("file", file.id, idx, totalFiles, callbacks);
  if (reorderEl) right.appendChild(reorderEl);
  if (isTrashSection) {
    const restoreBtn = Object.assign(document.createElement("button"), {
      type: "button" as const,
      className: "ds-btn ds-btn-secondary ds-btn-xs",
      textContent: t("docspace.actions.restoreFromTrash")
    });
    restoreBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      void restoreTrashFileWithFallbackNotice(api, file, callbacks.onMutated).catch(notifyRequestError);
    });
    right.appendChild(restoreBtn);
  }
  const getEntries = (): ContextMenuEntry[] => buildFileContextEntries(file, api, isTrashSection, callbacks);
  right.append(makeRowInfoIconBtn({ kind: "file", item: file }, callbacks), makeRowMorePopoverBtn(getEntries));
  return right;
}

function notifyMovedToTrash(): void {
  const msg = getLocale() === "en-US" ? "Moved to Trash" : "已移入回收站";
  showDocSpaceToast(msg, false);
}

function buildFolderContextEntries(
  folder: FolderEntry,
  api: DocSpaceApiClient,
  isTrashSection: boolean,
  callbacks: CenterStageCallbacks
): ContextMenuEntry[] {
  if (isTrashSection) return buildTrashFolderEntries(folder, api, callbacks);
  const detailsAction = (): void => (callbacks.onOpenDetailsInspector ?? callbacks.onSelectEntry)({ kind: "folder", item: folder });
  if (callbacks.sdkMode === "room-selector" || callbacks.isVdrReorderMode) {
    return [ctxItem("folder-details", t("docspace.contextMenu.details"), createActionSvgIcon("info", 15), detailsAction)];
  }
  if (callbacks.sdkMode === "file-selector") {
    return [
      ctxItem("folder-open", t("docspace.contextMenu.open"), createActionSvgIcon("folder", 15), () => callbacks.onOpenFolder(folder.id)),
      ctxItem("folder-details", t("docspace.contextMenu.details"), createActionSvgIcon("info", 15), detailsAction)
    ];
  }
  const entries: ContextMenuEntry[] = [
    ctxItem("folder-open", t("docspace.contextMenu.open"), createActionSvgIcon("folder", 15), () => callbacks.onOpenFolder(folder.id))
  ];
  appendScopedFolderMenuGroups(entries, folder, api, callbacks);
  appendFolderTailContextEntries(entries, folder, api, callbacks, detailsAction);
  return entries;
}

function appendScopedFolderMenuGroups(
  entries: ContextMenuEntry[],
  folder: FolderEntry,
  api: DocSpaceApiClient,
  callbacks: CenterStageCallbacks
): void {
  const isRoom = folder.folderType.endsWith("_room");
  const isArchive = folder.rootFolderType === "archive_root";
  const isRoomTemplate = folder.rootFolderType === "room_templates_root";
  if (folder.capabilities.canDownload && !callbacks.isRoomDenyDownload) {
    entries.push(
      ctxItem("folder-download-zip", t("docspace.r9.downloadFolderZip"), createActionSvgIcon("download", 15), () => {
        void api.downloadFolderOrSelectionZip(folder.id, [], `${folder.title || "folder"}.zip`).catch(notifyRequestError);
      })
    );
  }
  if (isRoom && isRoomTemplate) entries.push(...buildRoomTemplateMenuItems(folder, api, callbacks));
  else if (isRoom && !isArchive) entries.push(...buildActiveRoomMenuItems(folder, api, callbacks));
  else if (isRoom && isArchive) entries.push(...buildArchivedRoomMenuItems(folder, api, callbacks));
  else entries.push(...buildRegularFolderMenuItems(folder, api, callbacks));
  appendContextMenuPluginItems(entries, folder.id, callbacks.mountedPlugins);
}

function appendFolderTailContextEntries(
  entries: ContextMenuEntry[],
  folder: FolderEntry,
  api: DocSpaceApiClient,
  callbacks: CenterStageCallbacks,
  detailsAction: () => void
): void {
  const isRoom = folder.folderType.endsWith("_room");
  entries.push(ctxSep("sep-folder-info"));
  if (!callbacks.isAnonymousSession) {
    const favLabel = folder.isFavorite ? t("docspace.contextMenu.unfavorite") : t("docspace.contextMenu.favorite");
    entries.push(
      ctxItem("folder-fav", favLabel, createActionSvgIcon("star", 15), () => {
        void api.toggleFavorite("folder", folder.id, !folder.isFavorite).then(callbacks.onMutated).catch(notifyRequestError);
      })
    );
  }
  entries.push(ctxItem("folder-details", t("docspace.contextMenu.details"), createActionSvgIcon("info", 15), detailsAction));
  if (!isRoom && folder.capabilities.canDeleteContent) {
    entries.push(
      ctxSep("sep-folder-del"),
      ctxItem("folder-del", t("docspace.contextMenu.delete"), createActionSvgIcon("trash", 15), () => {
        void api.deleteFolder(folder.id).then(() => { notifyMovedToTrash(); callbacks.onMutated(); }).catch(notifyRequestError);
      }, { danger: true })
    );
  }
}

function buildTrashFolderEntries(folder: FolderEntry, api: DocSpaceApiClient, callbacks: CenterStageCallbacks): ContextMenuEntry[] {
  return [
    ctxItem("trash-folder-restore", t("docspace.contextMenu.restore"), createActionSvgIcon("restore", 15), () => void restoreTrashFolderWithFallbackNotice(api, folder, callbacks.onMutated).catch(notifyRequestError)),
    ctxItem("trash-folder-restore-to", t("docspace.actions.restoreToLocation"), createActionSvgIcon("move", 15), () => {
      openFolderPickerModal(api, t("docspace.actions.restoreToLocation"), t("docspace.actions.restoreHere"), async (destId) => {
        await api.restoreFolderFromTrash(folder.id, destId);
        notifyTrashEntryRestored(false);
        callbacks.onMutated();
      }, undefined, undefined, { forbidAiKnowledgeTarget: true });
    }),
    ctxSep("sep-trash-folder-del"),
    ctxItem("trash-folder-purge", t("docspace.actions.permanentDelete"), createActionSvgIcon("trash", 15), () => {
      openConfirmDangerModal(t("docspace.actions.purgeConfirmTitle"), t("docspace.actions.purgeConfirmDesc", { name: folder.title }), t("docspace.actions.permanentDelete"), async () => {
        await api.purgeTrashEntry("folder", folder.id);
        callbacks.onMutated();
      });
    }, { danger: true })
  ];
}

function buildFolderMoveCopySub(folder: FolderEntry, api: DocSpaceApiClient, callbacks: CenterStageCallbacks): ContextMenuEntry[] {
  const moveBlocked = new Set<string>([folder.id]);
  if (folder.parentId) moveBlocked.add(folder.parentId);
  const subtreeBlocked = new Set<string>([folder.id]);
  const selfDeny = Boolean((folder as FolderEntry & { isDenyDownload?: boolean }).isDenyDownload);
  const canCopyFolder = !callbacks.isRoomDenyDownload && !selfDeny && Boolean(folder.capabilities?.canDownload);
  return [
    ctxItem("folder-move-to", t("docspace.contextMenu.moveTo"), createActionSvgIcon("move", 15), () => {
      openFolderPickerModal(api, t("docspace.contextMenu.moveTo"), t("docspace.actions.moveHere"), async (destId) => {
        await executeTransferEntriesWithConflictCheck(api, "move", [folder.id], destId, callbacks.onMutated);
      }, moveBlocked, subtreeBlocked, { forbidAiKnowledgeTarget: true });
    }, { disabled: !folder.capabilities.canDeleteContent }),
    ctxItem("folder-copy-to", t("docspace.contextMenu.copyTo"), createActionSvgIcon("copy", 15), () => {
      if (!canCopyFolder) return;
      openFolderPickerModal(api, t("docspace.contextMenu.copyTo"), t("docspace.actions.copyHere"), async (destId) => {
        await executeTransferEntriesWithConflictCheck(api, "copy", [folder.id], destId, callbacks.onMutated);
      }, subtreeBlocked, subtreeBlocked, { forbidAiKnowledgeTarget: true });
    }, { disabled: !canCopyFolder })
  ];
}

function appendContextMenuPluginItems(
  targetList: ContextMenuEntry[],
  contextId: string,
  plugins?: readonly MountedPluginDto[]
): void {
  for (const plg of plugins ?? []) {
    if (plg.isEnabled && plg.mountPoint === "context_menu") {
      targetList.push(ctxItem(`plg-${plg.id}`, `🧩 ${plg.name}`, createActionSvgIcon("edit", 15), () => openPluginSandboxModal(plg, contextId)));
    }
  }
}

function buildRegularFolderMenuItems(folder: FolderEntry, api: DocSpaceApiClient, callbacks: CenterStageCallbacks): ContextMenuEntry[] {
  const items: ContextMenuEntry[] = [];
  if (folder.parentId && callbacks.canShowOpenLocation && callbacks.onOpenFolderLocation) {
    items.push(
      ctxSep("sep-folder-loc"),
      ctxItem("folder-open-loc", t("docspace.contextMenu.openLocation"), createActionSvgIcon("folder", 15), () => callbacks.onOpenFolderLocation?.(folder))
    );
  }
  if (!callbacks.isAnonymousSession) {
    const shareSub = [
      ctxItem("folder-copy-link", t("docspace.contextMenu.copyMemberLink"), createActionSvgIcon("copy", 15), () => {
        copyAndShowUrl(t("docspace.contextMenu.copyMemberLink"), `${window.location.origin}/?app=docspace&folderId=${encodeURIComponent(folder.id)}`);
      }),
      ctxItem("folder-share-settings", t("docspace.contextMenu.shareSettings"), createActionSvgIcon("share", 15), () => callbacks.onOpenShareInspector({ kind: "folder", item: folder }))
    ];
    items.push(
      ctxSep("sep-folder-share"),
      ctxItem("folder-share-sub", t("docspace.contextMenu.shareSub"), createActionSvgIcon("share", 15), undefined, { children: shareSub }),
      ctxItem("folder-move-copy", t("docspace.contextMenu.moveOrCopySub"), createActionSvgIcon("copy", 15), undefined, { children: buildFolderMoveCopySub(folder, api, callbacks) })
    );
  }
  items.push(...buildRegularFolderMutateItems(folder, api, callbacks));
  return items;
}

function buildRegularFolderMutateItems(folder: FolderEntry, api: DocSpaceApiClient, callbacks: CenterStageCallbacks): ContextMenuEntry[] {
  const out: ContextMenuEntry[] = [];
  const selfDeny = Boolean((folder as FolderEntry & { isDenyDownload?: boolean }).isDenyDownload);
  const canCopyOut = !callbacks.isRoomDenyDownload && !selfDeny && Boolean(folder.capabilities?.canDownload);
  if (Boolean(callbacks.canCreateRooms) && folder.capabilities.canCreateContent && canCopyOut) {
    out.push(
      ctxItem("folder-create-room", t("docspace.contextMenu.createRoomFromFolder"), createActionSvgIcon("plus", 15), () => {
        if (!canCopyOut) return;
        openSingleInputModal(t("docspace.contextMenu.createRoomFromFolder"), t("docspace.rooms.roomTitlePlaceholder"), folder.title, "", async (roomTitle) => {
          const room = await api.createRoom(roomTitle, "editing_room");
          const createdOp = await api.submitAsyncOperation("copy", [folder.id], room.id);
          if (callbacks.onTrackFolderRoomCopyOp) {
            callbacks.onTrackFolderRoomCopyOp(createdOp, room);
          } else {
            callbacks.onMutated();
          }
        });
      })
    );
  }
  if (folder.capabilities.canEditExisting || folder.capabilities.canCreateContent) {
    out.push(
      ctxItem("folder-rename", t("docspace.contextMenu.rename"), createActionSvgIcon("rename", 15), () => {
        openSingleInputModal(t("docspace.contextMenu.rename"), t("docspace.actions.colName"), folder.title, "", async (nextTitle) => {
          await api.renameFolder(folder.id, nextTitle);
          callbacks.onMutated();
        });
      }, { shortcut: "F2" })
    );
  }
  return out;
}

const inFlightRoomMutations = new Set<string>();

function runGuardedRoomMutation(lockKey: string, task: () => Promise<void>): void {
  if (inFlightRoomMutations.has(lockKey)) return;
  inFlightRoomMutations.add(lockKey);
  void task()
    .catch(notifyRequestError)
    .finally(() => {
      inFlightRoomMutations.delete(lockKey);
    });
}

export function canExportRoomVdrIndex(room: FolderEntry, isRoomDenyDownload = false): boolean {
  const roomSelfDeny = Boolean((room as FolderEntry & { isDenyDownload?: boolean }).isDenyDownload);
  return Boolean(
    room.capabilities?.canManageRoom ||
      (room.capabilities?.canDownload !== false && !isRoomDenyDownload && !roomSelfDeny)
  );
}

function buildRoomTemplateMenuItems(room: FolderEntry, api: DocSpaceApiClient, callbacks: CenterStageCallbacks): ContextMenuEntry[] {
  const items: ContextMenuEntry[] = [];
  if (Boolean(callbacks.canCreateRooms)) {
    items.push(
      ctxItem("tpl-create-room", t("docspace.rooms.createFromTemplate"), createActionSvgIcon("plus", 15), () => {
        openSingleInputModal(t("docspace.rooms.createFromTemplate"), t("docspace.rooms.roomTitlePlaceholder"), room.title, "", async (nextTitle) => {
          const lockKey = `tpl-clone:${room.id}`;
          if (inFlightRoomMutations.has(lockKey)) return;
          inFlightRoomMutations.add(lockKey);
          try {
            const created = await api.cloneRoom(room.id, nextTitle, false);
            showDocSpaceToast(t("docspace.r16.roomCreatedFromTemplateToast", { name: created?.title || nextTitle }), false);
            if (created?.id && callbacks.onNavigateCreatedRoom) callbacks.onNavigateCreatedRoom(created);
            else callbacks.onMutated();
          } finally {
            inFlightRoomMutations.delete(lockKey);
          }
        });
      })
    );
  }
  if (room.capabilities.canManageRoom) {
    items.push(
      ctxItem("tpl-edit", t("docspace.rooms.editRoomTitle"), createActionSvgIcon("edit", 15), () => openEditRoomModal(api, room.id, callbacks.onMutated)),
      ctxSep("sep-tpl-del"),
      ctxItem("tpl-del", t("docspace.rooms.deleteRoom"), createActionSvgIcon("trash", 15), () => confirmDeleteRoom(room, api, callbacks), { danger: true })
    );
  }
  return items;
}

function buildArchivedRoomMenuItems(room: FolderEntry, api: DocSpaceApiClient, callbacks: CenterStageCallbacks): ContextMenuEntry[] {
  const items: ContextMenuEntry[] = [];
  if (room.capabilities.canManageRoom) {
    items.push(
      ctxItem("room-unarchive", t("docspace.contextMenu.unarchiveRoom"), createActionSvgIcon("restore", 15), () => {
        runGuardedRoomMutation(`unarchive:${room.id}`, async () => {
          await api.unarchiveRoom(room.id);
          callbacks.onMutated();
        });
      })
    );
  }
  if (room.folderType === "virtual_data_room" && canExportRoomVdrIndex(room, Boolean(callbacks.isRoomDenyDownload))) {
    items.push(
      ctxItem(
        "room-arch-export-vdr",
        trCenterText("docspace.r5.exportSealedVdrIndex", "导出封存索引报告 (.xlsx)", "Export Sealed VDR Index (.xlsx)"),
        createActionSvgIcon("download", 15),
        () => void api.downloadAuthenticatedFile(`/api/v1/rooms/${encodeURIComponent(room.id)}/vdr/index.xlsx`, `${room.title}_index.xlsx`).catch(notifyRequestError)
      )
    );
  }
  if (room.capabilities.canManageRoom) {
    items.push(
      ctxSep("sep-arch-del"),
      ctxItem("room-arch-del", t("docspace.rooms.deleteRoom"), createActionSvgIcon("trash", 15), () => confirmDeleteRoom(room, api, callbacks), { danger: true })
    );
  }
  return items;
}

function buildActiveRoomMenuItems(room: FolderEntry, api: DocSpaceApiClient, callbacks: CenterStageCallbacks): ContextMenuEntry[] {
  if (callbacks.isAnonymousSession) return [];
  const pinLabel = room.isPinned ? t("docspace.contextMenu.unpinRoom") : t("docspace.contextMenu.pinRoom");
  const items: ContextMenuEntry[] = [
    ctxItem("room-pin", pinLabel, createActionSvgIcon("pin", 15), () => void api.setRoomPinned(room.id, !room.isPinned).then(callbacks.onMutated).catch(notifyRequestError)),
    ctxSep("sep-room-mid")
  ];
  if (room.capabilities.canManageRoom) {
    items.push(ctxItem("room-edit", t("docspace.rooms.editRoomTitle"), createActionSvgIcon("edit", 15), () => openEditRoomModal(api, room.id, callbacks.onMutated)));
  }
  items.push(
    ctxItem("room-copy-link", t("docspace.contextMenu.copyMemberLink"), createActionSvgIcon("copy", 15), () => {
      copyAndShowUrl(t("docspace.contextMenu.copyMemberLink"), `${window.location.origin}/?app=docspace&folderId=${encodeURIComponent(room.id)}`);
    }),
    ctxItem("room-members", t("docspace.contextMenu.shareSettings"), createActionSvgIcon("share", 15), () => callbacks.onOpenShareInspector({ kind: "folder", item: room }))
  );
  const canWriteGroups = callbacks.canManageRoomGroups ?? Boolean(callbacks.canCreateRooms || callbacks.canManagePortal);
  if (canWriteGroups) {
    const groupSub = buildRoomGroupSubItems(room, api, callbacks);
    if (groupSub.length > 0) {
      items.push(ctxItem("room-groups-sub", t("docspace.rooms.addToGroupSub"), createActionSvgIcon("folder", 15), undefined, { children: groupSub }));
    }
  }
  const moreSub = buildActiveRoomMoreSub(room, api, callbacks);
  if (moreSub.length > 0) {
    items.push(ctxItem("room-more", t("docspace.contextMenu.moreSub"), createActionSvgIcon("moreHorizontal", 15), undefined, { children: moreSub }));
  }
  items.push(...buildActiveRoomDangerItems(room, api, callbacks));
  return items;
}

function buildRoomGroupSubItems(room: FolderEntry, api: DocSpaceApiClient, callbacks: CenterStageCallbacks): ContextMenuEntry[] {
  const canWriteGroups = callbacks.canManageRoomGroups ?? Boolean(callbacks.canCreateRooms || callbacks.canManagePortal);
  if (!canWriteGroups) return [];
  const list: ContextMenuEntry[] = [];
  for (const grp of callbacks.roomGroups ?? []) {
    const isInGroup = grp.roomIds.includes(room.id);
    const label = isInGroup ? t("docspace.rooms.removeFromGroup", { name: grp.name }) : grp.name;
    list.push(
      ctxItem(`grp-${grp.id}`, label, createActionSvgIcon("folder", 15), () => {
        const req = isInGroup ? api.removeRoomFromGroup(grp.id, room.id) : api.assignRoomToGroup(grp.id, room.id);
        void req.then(() => {
          showDocSpaceToast(t("docspace.admin.actionDoneToast"), false);
          callbacks.onMutated();
        }).catch(notifyRequestError);
      })
    );
  }
  if (callbacks.onCreateRoomGroup) {
    if (list.length > 0) list.push(ctxSep("sep-grp-new"));
    list.push(ctxItem("grp-create-new", t("docspace.rooms.newRoomGroup"), createActionSvgIcon("plus", 15), () => callbacks.onCreateRoomGroup?.()));
  }
  return list;
}

function appendCloneAndSaveTemplateRoomItems(
  sub: ContextMenuEntry[],
  room: FolderEntry,
  api: DocSpaceApiClient,
  callbacks: CenterStageCallbacks
): void {
  const clonedDefault = trCenterText("docspace.rooms.clonedRoomNameFmt", "{name}（副本）", "{name} (Copy)", { name: room.title });
  const tplDefault = trCenterText("docspace.rooms.roomTemplateNameFmt", "{name} 模板", "{name} Template", { name: room.title });
  sub.push(
    ctxItem("room-clone", t("docspace.contextMenu.cloneRoom"), createActionSvgIcon("copy", 15), () => {
      openSingleInputModal(t("docspace.contextMenu.cloneRoom"), t("docspace.rooms.roomTitlePlaceholder"), clonedDefault, "", async (nextTitle) => {
        const lockKey = `clone:${room.id}`;
        if (inFlightRoomMutations.has(lockKey)) return;
        inFlightRoomMutations.add(lockKey);
        try {
          const created = await api.cloneRoom(room.id, nextTitle, false);
          showDocSpaceToast(t("docspace.r16.roomClonedToast", { name: created?.title || nextTitle }), false);
          if (created?.id && callbacks.onNavigateCreatedRoom) callbacks.onNavigateCreatedRoom(created);
          else callbacks.onMutated();
        } finally {
          inFlightRoomMutations.delete(lockKey);
        }
      });
    }),
    ctxItem("room-save-tpl", t("docspace.contextMenu.saveTemplate"), createActionSvgIcon("copy", 15), () => {
      openSingleInputModal(t("docspace.contextMenu.saveTemplate"), t("docspace.rooms.roomTitlePlaceholder"), tplDefault, "", async (nextTitle) => {
        const lockKey = `save-tpl:${room.id}`;
        if (inFlightRoomMutations.has(lockKey)) return;
        inFlightRoomMutations.add(lockKey);
        try {
          const savedTpl = await api.cloneRoom(room.id, nextTitle, true);
          showDocSpaceToast(t("docspace.r16.roomSavedAsTemplateToast", { name: savedTpl?.title || nextTitle }), false);
          callbacks.onMutated();
        } finally {
          inFlightRoomMutations.delete(lockKey);
        }
      });
    })
  );
}

function buildActiveRoomMoreSub(room: FolderEntry, api: DocSpaceApiClient, callbacks: CenterStageCallbacks): ContextMenuEntry[] {
  const sub: ContextMenuEntry[] = [];
  const canCloneOrTemplate = Boolean(callbacks.canCreateRooms) && (room.capabilities.canManageRoom || room.capabilities.canDownload);
  if (canCloneOrTemplate) {
    appendCloneAndSaveTemplateRoomItems(sub, room, api, callbacks);
  }
  const roomRef: SelectedItemRef = { kind: "folder", item: room };
  if (canShowEntryEmbedEntry(roomRef, callbacks)) {
    const embedMode = resolveEntryEmbedSdkMode(roomRef);
    sub.push(ctxItem("room-embed", t("docspace.contextMenu.embedCode"), createActionSvgIcon("info", 15), () => openEntryEmbedModal(embedMode, room.id)));
  }
  if (room.capabilities.canManageRoom) {
    sub.push(
      ctxItem("room-tags", t("docspace.rooms.manageTagsMenu"), createActionSvgIcon("star", 15), () => promptManageRoomTags(room, api, callbacks))
    );
    if (room.effectiveRole === "room_owner" || Boolean(callbacks.canManagePortal)) {
      sub.push(
        ctxItem("room-owner", t("docspace.rooms.changeOwnerTitle"), createActionSvgIcon("share", 15), () => openChangeRoomOwnerModal(api, room, callbacks.onMutated))
      );
    }
  }
  if (room.folderType === "virtual_data_room") {
    const allowVdrExport = canExportRoomVdrIndex(room, Boolean(callbacks.isRoomDenyDownload));
    if (allowVdrExport || room.capabilities.canManageRoom) {
      sub.push(ctxSep("sep-room-vdr"));
    }
    if (allowVdrExport) {
      sub.push(
        ctxItem("room-export-vdr", t("docspace.contextMenu.exportVdr"), createActionSvgIcon("download", 15), () => {
          void api.downloadAuthenticatedFile(`/api/v1/rooms/${encodeURIComponent(room.id)}/vdr/index.xlsx`, `${room.title}_index.xlsx`).catch(notifyRequestError);
        })
      );
    }
    if (room.capabilities.canManageRoom) {
      sub.push(
        ctxItem("room-vdr-wm", t("docspace.rooms.vdrWatermarkBtn"), createActionSvgIcon("lock", 15), () => openVdrWatermarkModal(api, room.id, callbacks.onMutated)),
        ctxItem("room-vdr-lt", t("docspace.rooms.vdrLifetimeBtn"), createActionSvgIcon("history", 15), () => openVdrLifetimeModal(api, room.id, callbacks.onMutated))
      );
    }
  }
  return sub;
}

function promptManageRoomTags(room: FolderEntry, api: DocSpaceApiClient, callbacks: CenterStageCallbacks): void {
  void api.request<{ roomTags: Record<string, string[]> }>("GET", "/api/v1/rooms/tags").then((res) => {
    const cur = (res.roomTags?.[room.id] ?? []).join(", ");
    openSingleInputModal(t("docspace.rooms.manageTagsMenu"), t("docspace.rooms.tagsInputHint"), cur, t("docspace.admin.tagsSamplePlaceholder"), async (val) => {
      const tags = val.split(/[,，]/).map((seg) => seg.trim()).filter(Boolean);
      await api.request("PUT", `/api/v1/rooms/${encodeURIComponent(room.id)}/tags`, { tags });
      callbacks.onMutated();
    });
  }).catch(notifyRequestError);
}

function buildActiveRoomDangerItems(room: FolderEntry, api: DocSpaceApiClient, callbacks: CenterStageCallbacks): ContextMenuEntry[] {
  const items: ContextMenuEntry[] = [];
  if (room.capabilities.canManageRoom) {
    items.push(
      ctxSep("sep-room-archive"),
      ctxItem("room-archive", t("docspace.contextMenu.archiveRoom"), createActionSvgIcon("archive", 15), () => confirmArchiveRoom(room, api, callbacks))
    );
  }
  if (callbacks.currentUserId && room.ownerId !== callbacks.currentUserId) {
    items.push(
      ctxItem("room-leave", t("docspace.rooms.leaveRoom"), createActionSvgIcon("restore", 15), () => confirmLeaveRoom(room, api, callbacks), { danger: true })
    );
  }
  if (room.capabilities.canManageRoom) {
    items.push(ctxItem("room-del", t("docspace.rooms.deleteRoom"), createActionSvgIcon("trash", 15), () => confirmDeleteRoom(room, api, callbacks), { danger: true }));
  }
  return items;
}

function confirmLeaveRoom(room: FolderEntry, api: DocSpaceApiClient, callbacks: CenterStageCallbacks): void {
  openConfirmDangerModal(
    t("docspace.rooms.leaveRoom"),
    t("docspace.r12.leaveRoomConfirmDesc", { name: room.title }),
    t("docspace.rooms.leaveRoom"),
    async () => {
      await api.leaveRoom(room.id);
      callbacks.onMutated();
    }
  );
}

function confirmArchiveRoom(room: FolderEntry, api: DocSpaceApiClient, callbacks: CenterStageCallbacks): void {
  openConfirmDangerModal(
    t("docspace.contextMenu.archiveRoom"),
    trCenterText(
      "docspace.r5.archiveRoomConfirmDesc",
      "确认将房间“{name}”移入归档？归档后房间将转为只读封存状态。",
      "Archive room \"{name}\"? Archived rooms become read-only.",
      { name: room.title }
    ),
    t("docspace.contextMenu.archiveRoom"),
    async () => {
      await api.archiveRoom(room.id);
      callbacks.onMutated();
    }
  );
}

function confirmDeleteRoom(room: FolderEntry, api: DocSpaceApiClient, callbacks: CenterStageCallbacks): void {
  openConfirmDangerModal(
    t("docspace.rooms.deleteRoom"),
    t("docspace.rooms.deleteRoomConfirmDesc", { name: room.title }),
    t("docspace.rooms.deleteRoom"),
    async () => {
      await api.deleteRoom(room.id);
      callbacks.onMutated();
    }
  );
}

function buildFileShareSubEntries(
  file: FileEntry,
  api: DocSpaceApiClient,
  callbacks: CenterStageCallbacks
): ContextMenuEntry[] {
  const shareSub: ContextMenuEntry[] = [
    ctxItem("file-copy-member-link", t("docspace.contextMenu.copyMemberLink"), createActionSvgIcon("copy", 15), () => {
      copyAndShowUrl(t("docspace.contextMenu.copyMemberLink"), `${window.location.origin}/?app=docspace&fileId=${encodeURIComponent(file.id)}`);
    })
  ];
  if (callbacks.allowExternalShare !== false) {
    shareSub.push(
      ctxItem("file-copy-ext-link", t("docspace.contextMenu.copyLink"), createActionSvgIcon("share", 15), () => {
        void copyOrCreatePrimaryExternalFileLink(api, file, callbacks).catch(notifyRequestError);
      }, { disabled: !file.capabilities.canManageAcl })
    );
  }
  shareSub.push(
    ctxItem("file-share-settings", t("docspace.contextMenu.shareSettings"), createActionSvgIcon("share", 15), () => callbacks.onOpenShareInspector({ kind: "file", item: file }))
  );
  return shareSub;
}

async function copyOrCreatePrimaryExternalFileLink(
  api: DocSpaceApiClient,
  file: FileEntry,
  callbacks: CenterStageCallbacks
): Promise<void> {
  const existing = await api.listExternalLinks("file", file.id);
  const activePrimary = !existing.isPrimaryRevoked
    ? existing.links.find((item) => item.isPrimary && Boolean(item.linkToken))
    : undefined;
  if (activePrimary) {
    const existingUrl = `${window.location.origin}/?app=docspace&linkToken=${encodeURIComponent(activePrimary.linkToken)}&fileId=${encodeURIComponent(file.id)}`;
    copyAndShowUrl(t("docspace.contextMenu.copyLink"), existingUrl);
    return;
  }
  const created = await api.upsertExternalLink("file", file.id, { isPrimary: true, shareRole: "read" });
  const nextUrl = `${window.location.origin}/?app=docspace&linkToken=${encodeURIComponent(created.linkToken)}&fileId=${encodeURIComponent(file.id)}`;
  copyAndShowUrl(t("docspace.contextMenu.copyLink"), nextUrl);
  callbacks.onMutated();
}

function buildExternalStorageSyncMenuItem(
  file: FileEntry,
  api: DocSpaceApiClient,
  storages?: readonly MountedExternalStorageDto[],
  isRoomDenyDownload = false
): ContextMenuEntry | null {
  if (!file.capabilities.canDownload || isRoomDenyDownload) return null;
  const enabledStorages = (storages ?? []).filter((item) => item.isEnabled);
  if (enabledStorages.length === 0) return null;
  const label = trCenterText("docspace.r6.syncToExternalStorage", "同步至外部存储", "Sync to External Storage");
  const children = enabledStorages.map((st) =>
    ctxItem(`file-ext-sync-${st.id}`, `☁ ${st.name} (${st.provider.toUpperCase()})`, createActionSvgIcon("upload", 15), () => {
      void exportFileToExternalStorage(api, file, st).catch(notifyRequestError);
    })
  );
  const singleClick = enabledStorages.length === 1
    ? () => void exportFileToExternalStorage(api, file, enabledStorages[0]!).catch(notifyRequestError)
    : undefined;
  return ctxItem("file-sync-ext-storage", label, createActionSvgIcon("upload", 15), singleClick, { children });
}

function buildFileContextEntries(
  file: FileEntry,
  api: DocSpaceApiClient,
  isTrashSection: boolean,
  callbacks: CenterStageCallbacks
): ContextMenuEntry[] {
  if (isTrashSection) return buildTrashFileEntries(file, api, callbacks);
  if (callbacks.sdkMode === "file-selector" || callbacks.sdkMode === "room-selector" || callbacks.isVdrReorderMode) {
    return [
      ctxItem("file-details", t("docspace.contextMenu.details"), createActionSvgIcon("info", 15), () =>
        (callbacks.onOpenDetailsInspector ?? callbacks.onSelectEntry)({ kind: "file", item: file })
      )
    ];
  }
  const canDownload = file.capabilities.canDownload && !callbacks.isRoomDenyDownload;
  const canOpenConvertModal = canDownload || Boolean(callbacks.writableTargetFolderId);
  const entries: ContextMenuEntry[] = [
    ctxItem("file-edit", t("docspace.contextMenu.edit"), createActionSvgIcon("edit", 15), () => callbacks.onOpenFileInEditor(file)),
    ...buildFileSmartAndFormContextItems(file, api, callbacks),
    ctxSep("sep-file-1")
  ];
  if (!callbacks.isAnonymousSession) {
    entries.push(
      ctxItem("file-share-sub", t("docspace.contextMenu.shareSub"), createActionSvgIcon("share", 15), undefined, { children: buildFileShareSubEntries(file, api, callbacks) }),
      ctxItem("file-move-copy", t("docspace.contextMenu.moveOrCopySub"), createActionSvgIcon("copy", 15), undefined, { children: buildFileMoveCopySub(file, api, callbacks) })
    );
  }
  entries.push(
    ctxItem("file-download", t("docspace.contextMenu.downloadOriginal"), createActionSvgIcon("download", 15), () => void api.downloadAuthenticatedFile(`/api/v1/files/${encodeURIComponent(file.id)}/download`, file.title).catch(notifyRequestError), { disabled: !canDownload }),
    ctxItem("file-download-as", t("docspace.contextMenu.downloadAs"), createActionSvgIcon("download", 15), () => openDownloadAsModal(api, file, { writableFolderId: callbacks.writableTargetFolderId, onConvertedToFolder: () => callbacks.onMutated() }), { disabled: !canOpenConvertModal })
  );
  appendFileTailAndDeleteMenuEntries(entries, file, api, callbacks);
  return entries;
}

function appendFileTailAndDeleteMenuEntries(
  entries: ContextMenuEntry[],
  file: FileEntry,
  api: DocSpaceApiClient,
  callbacks: CenterStageCallbacks
): void {
  const isLockBlocked = isFileWriteBlockedByLock(file, callbacks.currentUserId);
  const canEditWithLock = Boolean(file.capabilities.canEditExisting) && !isLockBlocked;
  const canDeleteWithLock = Boolean(file.capabilities.canDeleteContent) && !isLockBlocked;
  const extSyncItem = buildExternalStorageSyncMenuItem(file, api, callbacks.mountedStorages, callbacks.isRoomDenyDownload);
  if (extSyncItem) entries.push(extSyncItem);
  entries.push(
    ctxItem("file-rename", t("docspace.contextMenu.rename"), createActionSvgIcon("rename", 15), () => promptRenameFile(file, api, callbacks), { shortcut: "F2", disabled: !canEditWithLock }),
    ctxSep("sep-file-2"),
    ...buildFileAttrContextEntries(file, api, callbacks)
  );
  if (canDeleteWithLock) {
    entries.push(
      ctxSep("sep-file-del"),
      ctxItem("file-delete", t("docspace.contextMenu.delete"), createActionSvgIcon("trash", 15), () => {
        void api.deleteFile(file.id).then(() => { notifyMovedToTrash(); callbacks.onMutated(); }).catch(notifyRequestError);
      }, { shortcut: "Del", danger: true })
    );
  }
}

export function appendFormRoomMenuItems(
  list: ContextMenuEntry[],
  file: FileEntry,
  api: DocSpaceApiClient,
  callbacks: CenterStageCallbacks
): void {
  const isFormRoom = file.rootRoomType === "filling_forms_room" || file.rootFolderType === "forms_root";
  if (!isFormRoom || (!file.capabilities.canManageRoom && !file.capabilities.canEditExisting)) {
    return;
  }
  const isArchivedOrLocked =
    file.rootFolderType === "archive_root" || isFileWriteBlockedByLock(file, callbacks.currentUserId);
  if (!isArchivedOrLocked) {
    list.push(
      ctxItem("form-four-grid", t("docspace.editor.shareFormDialogBtn"), createActionSvgIcon("share", 15), () =>
        openShareFormFourGridModal(api, file, {
          allowExternalShare: callbacks.allowExternalShare,
          allowMemberInvitations: callbacks.allowMemberInvitations
        })
      )
    );
  }
  list.push(
    ctxItem("form-submissions", t("docspace.admin.formSubmissionsBtn"), createActionSvgIcon("info", 15), () => {
      void openFormSubmissionsAndAiModal(
        api,
        file,
        (promptText) => callbacks.onAskAiForFile?.(file, promptText),
        { isRoomDenyDownload: callbacks.isRoomDenyDownload }
      );
    })
  );
  if (isArchivedOrLocked) return;
  if (file.isFormFillingStarted) {
    list.push(
      ctxItem("form-stop-collect", t("docspace.contextMenu.stopFilling"), createActionSvgIcon("lock", 15), () => {
        void api.setFormStartFilling(file.id, false).then(callbacks.onMutated).catch(notifyRequestError);
      })
    );
  } else {
    list.push(
      ctxItem("form-start-collect", t("docspace.actions.startFilling"), createActionSvgIcon("edit", 15), () => {
        void api.setFormStartFilling(file.id, true).then(callbacks.onMutated).catch(notifyRequestError);
      })
    );
  }
}

function buildFileSmartAndFormContextItems(
  file: FileEntry,
  api: DocSpaceApiClient,
  callbacks: CenterStageCallbacks
): ContextMenuEntry[] {
  const list: ContextMenuEntry[] = [];
  if (callbacks.onAskAiForFile) {
    list.push(ctxItem("file-ask-ai", t("docspace.aiForms.askAiMenu"), createActionSvgIcon("star", 15), () => callbacks.onAskAiForFile?.(file)));
  }
  const isFormKind = file.componentKind === "pdf" || file.componentKind === "writer" || file.componentKind === "et";
  if (isFormKind) {
    appendFormRoomMenuItems(list, file, api, callbacks);
  }
  const canOpenVdrWorkflow =
    !callbacks.isAnonymousSession &&
    Boolean(
      file.capabilities.canManageRoom ||
        file.capabilities.canManageAcl ||
        file.capabilities.canFillForms ||
        file.capabilities.canEditExisting
    );
  if (isFormKind && file.rootRoomType === "virtual_data_room" && canOpenVdrWorkflow) {
    list.push(
      ctxItem("form-vdr-roles", t("docspace.editor.roleMappingBtn"), createActionSvgIcon("lock", 15), () => {
        void openVdrRoleWorkflowModal(api, file, () => callbacks.onMutated());
      })
    );
  }
  for (const plg of callbacks.mountedPlugins ?? []) {
    if (plg.isEnabled && plg.mountPoint === "context_menu") {
      list.push(ctxItem(`plg-${plg.id}`, `🧩 ${plg.name}`, createActionSvgIcon("edit", 15), () => openPluginSandboxModal(plg, file.id)));
    }
  }
  return list;
}

function buildTrashFileEntries(file: FileEntry, api: DocSpaceApiClient, callbacks: CenterStageCallbacks): ContextMenuEntry[] {
  return [
    ctxItem("trash-restore", t("docspace.contextMenu.restore"), createActionSvgIcon("restore", 15), () => void restoreTrashFileWithFallbackNotice(api, file, callbacks.onMutated).catch(notifyRequestError)),
    ctxItem("trash-file-restore-to", t("docspace.actions.restoreToLocation"), createActionSvgIcon("move", 15), () => {
      openFolderPickerModal(api, t("docspace.actions.restoreToLocation"), t("docspace.actions.restoreHere"), async (destId) => {
        await api.restoreFileFromTrash(file.id, destId);
        notifyTrashEntryRestored(false);
        callbacks.onMutated();
      });
    }),
    ctxItem("trash-info", t("docspace.contextMenu.details"), createActionSvgIcon("info", 15), () => (callbacks.onOpenDetailsInspector ?? callbacks.onSelectEntry)({ kind: "file", item: file })),
    ctxSep("sep-trash-file-del"),
    ctxItem("trash-purge", t("docspace.actions.permanentDelete"), createActionSvgIcon("trash", 15), () => {
      openConfirmDangerModal(t("docspace.actions.purgeConfirmTitle"), t("docspace.actions.purgeConfirmDesc", { name: file.title }), t("docspace.actions.permanentDelete"), async () => {
        await api.purgeTrashEntry("file", file.id);
        callbacks.onMutated();
      });
    }, { danger: true })
  ];
}

function buildFileMoveCopySub(file: FileEntry, api: DocSpaceApiClient, callbacks: CenterStageCallbacks): ContextMenuEntry[] {
  const moveDisabled = file.folderId ? new Set<string>([file.folderId]) : undefined;
  const emptySubtree = new Set<string>();
  const isLockBlocked = isFileWriteBlockedByLock(file, callbacks.currentUserId);
  const canMove = Boolean(file.capabilities.canDeleteContent) && !isLockBlocked;
  const selfDeny = Boolean((file as FileEntry & { isDenyDownload?: boolean }).isDenyDownload);
  const canDownloadOut = !callbacks.isRoomDenyDownload && !selfDeny && Boolean(file.capabilities?.canDownload);
  const canMoveToPublic = canMove && canDownloadOut;
  const canDuplicate = Boolean(file.capabilities.canEditExisting && !isLockBlocked && canDownloadOut);
  return [
    ctxItem("file-move-to", t("docspace.contextMenu.moveTo"), createActionSvgIcon("move", 15), () => {
      openFolderPickerModal(api, t("docspace.contextMenu.moveTo"), t("docspace.actions.moveHere"), async (destId) => {
        await executeTransferEntriesWithConflictCheck(api, "move", [file.id], destId, callbacks.onMutated);
      }, moveDisabled, emptySubtree);
    }, { disabled: !canMove }),
    ctxItem("file-copy-to", t("docspace.contextMenu.copyTo"), createActionSvgIcon("copy", 15), () => {
      if (!canDownloadOut) return;
      openFolderPickerModal(api, t("docspace.contextMenu.copyTo"), t("docspace.actions.copyHere"), async (destId) => {
        await executeTransferEntriesWithConflictCheck(api, "copy", [file.id], destId, callbacks.onMutated);
      }, undefined, emptySubtree);
    }, { disabled: !canDownloadOut }),
    ctxItem("file-move-public", t("docspace.contextMenu.moveToPublicRoom"), createActionSvgIcon("share", 15), () => {
      if (!canMoveToPublic) return;
      void openMoveToPublicRoomFlow(api, file.id, Boolean(callbacks.canCreateRooms), callbacks.onMutated).catch(notifyRequestError);
    }, { disabled: !canMoveToPublic }),
    ctxItem("file-duplicate", t("docspace.contextMenu.duplicate"), createActionSvgIcon("copy", 15), () => void api.duplicateFile(file.id).then(callbacks.onMutated).catch(notifyRequestError), { disabled: !canDuplicate })
  ];
}

export async function executeTransferEntriesWithConflictCheck(
  api: DocSpaceApiClient,
  opType: "move" | "copy",
  entryIds: readonly string[],
  destId: string,
  onMutated: () => void
): Promise<void> {
  if (entryIds.length === 0) return;
  const res = await api
    .request<{ conflicts: Array<{ fileId: string; title: string; existingFileId: string }> }>("POST", "/api/v1/ops/check-conflicts", {
      fileIds: [...entryIds],
      targetFolderId: destId
    })
    .catch(() => ({ conflicts: [] }));
  const validConflicts = (res.conflicts ?? []).filter((item) => item.existingFileId && item.existingFileId !== item.fileId);
  if (validConflicts.length === 0) {
    await api.submitAsyncOperation(opType, [...entryIds], destId);
    onMutated();
    return;
  }
  await openConflictResolutionModal(
    validConflicts.map((item) => item.title),
    async (choice) => {
      if (choice === "skip") {
        const conflictIds = new Set(validConflicts.map((item) => item.fileId));
        const remainingIds = entryIds.filter((entryId) => !conflictIds.has(entryId));
        if (remainingIds.length === 0) return;
        await api.submitAsyncOperation(opType, remainingIds, destId, "skip");
        onMutated();
        return;
      }
      await api.submitAsyncOperation(opType, [...entryIds], destId, choice);
      onMutated();
    }
  );
}

function promptNewPublicRoomAndMove(api: DocSpaceApiClient, fileId: string, onMutated: () => void): void {
  openSingleInputModal(
    t("docspace.contextMenu.moveToPublicRoom"),
    t("docspace.rooms.roomTitlePlaceholder"),
    t("docspace.rooms.public_room"),
    "",
    async (roomTitle) => {
      const created = await api.createRoom(roomTitle, "public_room");
      await api.submitAsyncOperation("move", [fileId], created.id);
      onMutated();
    }
  );
}

async function openMoveToPublicRoomFlow(
  api: DocSpaceApiClient,
  fileId: string,
  canCreateRooms: boolean,
  onMutated: () => void
): Promise<void> {
  const listing = await api.querySection("rooms").catch(() => api.querySection("@rooms"));
  const publicRooms = listing.folders.filter((rm) => rm.folderType === "public_room" && rm.capabilities.canCreateContent);
  if (publicRooms.length === 0) {
    if (canCreateRooms) {
      promptNewPublicRoomAndMove(api, fileId, onMutated);
      return;
    }
    showDocSpaceToast(
      trCenterText(
        "docspace.r6.noWritablePublicRoomHint",
        "当前暂无可写入的公共房间，且您的角色无权新建房间",
        "No writable public rooms available, and your role cannot create rooms"
      ),
      true
    );
    return;
  }
  openPublicRoomSelectModal(api, publicRooms, fileId, canCreateRooms, onMutated);
}

function openPublicRoomSelectModal(
  api: DocSpaceApiClient,
  publicRooms: readonly FolderEntry[],
  fileId: string,
  canCreateRooms: boolean,
  onMutated: () => void
): void {
  const { backdrop, modal } = createStandardModalShell(t("docspace.contextMenu.moveToPublicRoom"), {
    widthPx: 480,
    closeOnBackdrop: true
  });
  const listBox = Object.assign(document.createElement("div"), { className: "ds-picker-list" });
  listBox.setAttribute("role", "listbox");
  let selectedId = publicRooms[0]?.id ?? "";

  const selectRoomRow = (nextRoomId: string): void => {
    selectedId = nextRoomId;
    listBox.querySelectorAll<HTMLElement>(".ds-picker-row").forEach((el) => {
      const isMatch = el.dataset.pickerId === selectedId;
      el.classList.toggle("selected", isMatch);
      el.setAttribute("aria-selected", String(isMatch));
    });
  };
  for (const room of publicRooms) {
    listBox.appendChild(buildPublicRoomPickerRow(room, room.id === selectedId, selectRoomRow));
  }
  const footer = buildPublicRoomModalFooter(backdrop, api, fileId, canCreateRooms, () => selectedId, onMutated);
  modal.append(listBox, footer.actions);
  queueMicrotask(() => footer.okBtn.focus());
}

function buildPublicRoomPickerRow(
  room: FolderEntry,
  isSelected: boolean,
  onSelect: (roomId: string) => void
): HTMLElement {
  const row = Object.assign(document.createElement("div"), {
    className: `ds-picker-row${isSelected ? " selected" : ""}`
  });
  row.tabIndex = 0;
  row.setAttribute("role", "option");
  row.setAttribute("aria-selected", String(isSelected));
  row.dataset.pickerId = room.id;
  const left = Object.assign(document.createElement("div"), { className: "ds-entry-meta" });
  left.append(createColoredFolderBadge(room), Object.assign(document.createElement("span"), { textContent: formatFolderDisplayTitle(room) }));
  row.appendChild(left);
  row.addEventListener("click", () => onSelect(room.id));
  row.addEventListener("keydown", (ev: KeyboardEvent) => {
    if (ev.target !== row) return;
    if (ev.key === "Enter" || ev.key === " ") {
      ev.preventDefault();
      onSelect(room.id);
    }
  });
  return row;
}

function buildPublicRoomModalFooter(
  backdrop: HTMLElement,
  api: DocSpaceApiClient,
  fileId: string,
  canCreateRooms: boolean,
  getSelectedId: () => string,
  onMutated: () => void
): { actions: HTMLElement; okBtn: HTMLButtonElement } {
  const actions = Object.assign(document.createElement("div"), { className: "ds-modal-actions" });
  if (canCreateRooms) {
    actions.style.justifyContent = "space-between";
    const createNewBtn = Object.assign(document.createElement("button"), {
      type: "button" as const,
      className: "ds-btn ds-btn-secondary",
      textContent: `+ ${t("docspace.rooms.public_room")}`
    });
    createNewBtn.addEventListener("click", () => {
      backdrop.remove();
      promptNewPublicRoomAndMove(api, fileId, onMutated);
    });
    actions.appendChild(createNewBtn);
  }
  const rightBtns = Object.assign(document.createElement("div"), { className: "ds-toolbar-group" });
  const cancelBtn = Object.assign(document.createElement("button"), { type: "button" as const, className: "ds-btn ds-btn-ghost", textContent: t("docspace.actions.cancel") });
  cancelBtn.addEventListener("click", () => backdrop.remove());
  const okBtn = Object.assign(document.createElement("button"), { type: "button" as const, className: "ds-btn ds-btn-primary", textContent: t("docspace.actions.moveHere") });
  okBtn.addEventListener("click", () => {
    const destId = getSelectedId();
    if (!destId) return;
    okBtn.disabled = true;
    void executeTransferEntriesWithConflictCheck(api, "move", [fileId], destId, onMutated)
      .then(() => backdrop.remove())
      .catch((err: unknown) => { okBtn.disabled = false; notifyRequestError(err); });
  });
  rightBtns.append(cancelBtn, okBtn);
  actions.appendChild(rightBtns);
  return { actions, okBtn };
}

function promptRenameFile(file: FileEntry, api: DocSpaceApiClient, callbacks: CenterStageCallbacks): void {
  openSingleInputModal(t("docspace.contextMenu.rename"), t("docspace.actions.colName"), file.title, "", async (nextTitle) => {
    await api.renameFile(file.id, nextTitle);
    callbacks.onMutated();
  });
}

function buildFileAttrContextEntries(
  file: FileEntry,
  api: DocSpaceApiClient,
  callbacks: CenterStageCallbacks
): ContextMenuEntry[] {
  const runDone = (req: Promise<unknown>): void => {
    void req.then(() => {
      showDocSpaceToast(t("docspace.admin.actionDoneToast"), false);
      callbacks.onMutated();
    }).catch(notifyRequestError);
  };
  const isLockBlocked = isFileWriteBlockedByLock(file, callbacks.currentUserId);
  const canSealVer = Boolean(file.capabilities.canEditExisting) && !isLockBlocked;
  const verSub = [
    ctxItem("file-show-ver", t("docspace.contextMenu.showVersions"), createActionSvgIcon("history", 15), () => callbacks.onOpenVersionsInspector({ kind: "file", item: file })),
    ctxItem("file-seal-ver", t("docspace.contextMenu.finalizeVersion"), createActionSvgIcon("check", 15), () => runDone(api.sealVersionGroup(file.id)), { disabled: !canSealVer })
  ];
  const list: ContextMenuEntry[] = [];
  if (!callbacks.isAnonymousSession) {
    const favLabel = file.isFavorite ? t("docspace.contextMenu.unfavorite") : t("docspace.contextMenu.favorite");
    list.push(ctxItem("file-fav", favLabel, createActionSvgIcon("star", 15), () => runDone(api.toggleFavorite("file", file.id, !file.isFavorite))));
    if (Boolean(file.capabilities.canEditExisting) && file.rootFolderType !== "archive_root") {
      const tplLabel = file.isTemplate ? t("docspace.contextMenu.unmarkTemplate") : t("docspace.actions.markTemplate");
      list.push(ctxItem("file-tpl", tplLabel, createActionSvgIcon("copy", 15), () => runDone(api.toggleTemplate(file.id, !file.isTemplate)), { disabled: isLockBlocked }));
    }
  }
  list.push(ctxItem("file-versions-sub", t("docspace.contextMenu.versionsSub"), createActionSvgIcon("history", 15), undefined, { children: verSub }));
  appendOptionalFileContextEntries(list, file, api, callbacks, runDone);
  const fileRef: SelectedItemRef = { kind: "file", item: file };
  if (canShowEntryEmbedEntry(fileRef, callbacks)) {
    const embedMode = resolveEntryEmbedSdkMode(fileRef);
    list.push(ctxItem("file-embed", t("docspace.contextMenu.embedCode"), createActionSvgIcon("info", 15), () => openEntryEmbedModal(embedMode, file.id)));
  }
  list.push(ctxItem("file-details", t("docspace.contextMenu.details"), createActionSvgIcon("info", 15), () => (callbacks.onOpenDetailsInspector ?? callbacks.onSelectEntry)({ kind: "file", item: file })));
  return list;
}

function appendOptionalFileContextEntries(
  list: ContextMenuEntry[],
  file: FileEntry,
  api: DocSpaceApiClient,
  callbacks: CenterStageCallbacks,
  runDone: (req: Promise<unknown>) => void
): void {
  const canInstantiateTemplate =
    file.isTemplate &&
    !callbacks.isAnonymousSession &&
    (Boolean(callbacks.writableTargetFolderId) || callbacks.hasPersonalSpace !== false);
  if (canInstantiateTemplate) {
    list.unshift(
      ctxItem("file-use-tpl", t("docspace.admin.createFromTemplateBtn"), createActionSvgIcon("plus", 15), () => {
        promptInstantiateTemplateFile(api, file, callbacks.writableTargetFolderId ?? "", (created) => {
          callbacks.onMutated();
          callbacks.onOpenFileInEditor(created);
        });
      })
    );
  }
  if (file.folderId && callbacks.canShowOpenLocation && callbacks.onOpenFileLocation) {
    list.push(ctxItem("file-open-loc", t("docspace.contextMenu.openLocation"), createActionSvgIcon("folder", 15), () => callbacks.onOpenFileLocation?.(file)));
  }
  if (canToggleFileLockWithGuard(file, callbacks.currentUserId)) {
    const nextLock = !file.isLocked;
    const lockId = file.isLocked ? "file-unlock" : "file-lock";
    const lockLabel = file.isLocked ? t("docspace.contextMenu.unlock") : t("docspace.contextMenu.lock");
    list.push(ctxItem(lockId, lockLabel, createActionSvgIcon("lock", 15), () => runDone(api.toggleFileLock(file.id, nextLock))));
  }
  const canCustomFilterToggle =
    file.componentKind === "et" &&
    file.lockedBy !== "system" &&
    (file.capabilities.canManageRoom || (file.capabilities.canCustomFilter && !isFileWriteBlockedByLock(file, callbacks.currentUserId)));
  if (canCustomFilterToggle) {
    const nextFilter = !file.isCustomFilter;
    const filterLabel = file.isCustomFilter ? t("docspace.contextMenu.customFilterOff") : t("docspace.contextMenu.customFilterOn");
    list.push(ctxItem("file-custom-filter", filterLabel, createActionSvgIcon("lock", 15), () => runDone(api.setCustomFilterLock(file.id, nextFilter))));
  }
}

function copyAndShowUrl(titleText: string, urlText: string): void {
  void copyTextWithFallback(urlText).then((copied) => {
    if (copied) {
      showDocSpaceToast(t("docspace.admin.copySuccess"), false);
    }
  });
  openReadonlyCopyModal(titleText, t("docspace.admin.inviteUrlLabel"), urlText);
}

export function resolveEntryEmbedSdkMode(entry: SelectedItemRef): SdkPresetMode {
  if (entry.kind === "folder") {
    return entry.item.folderType === "public_room" ? "public-room" : "manager";
  }
  const file = entry.item;
  const isFormComponent = file.componentKind === "pdf" || file.componentKind === "writer" || file.componentKind === "et";
  const isFormCollecting =
    Boolean(file.isFormFillingStarted) ||
    file.effectiveRole === "fill_forms" ||
    ((file.rootRoomType === "filling_forms_room" || file.rootFolderType === "forms_root") && isFormComponent);
  if (isFormCollecting) {
    return "forms";
  }
  if (!file.capabilities?.canEditExisting || file.lockedBy === "system") {
    return "viewer";
  }
  return "editor";
}

export function canShowEntryEmbedEntry(
  entry: SelectedItemRef,
  callbacks: Pick<CenterStageCallbacks, "isAnonymousSession" | "allowExternalShare" | "isRoomDenyDownload" | "canManagePortal">
): boolean {
  if (callbacks.isAnonymousSession) return false;
  if (callbacks.allowExternalShare === false && !callbacks.canManagePortal) return false;
  const selfDeny = Boolean((entry.item as { isDenyDownload?: boolean }).isDenyDownload);
  const isDownloadDenied =
    entry.item.capabilities?.canDownload === false ||
    Boolean(callbacks.isRoomDenyDownload) ||
    selfDeny;
  if (isDownloadDenied && !callbacks.canManagePortal && !entry.item.capabilities?.canManageRoom) {
    return false;
  }
  return true;
}

export function openEntryEmbedModal(mode: SdkPresetMode, targetId: string): void {
  const code = generateDocSpaceSdkSnippet({
    baseOrigin: window.location.origin,
    frameId: "docspace-embed-frame",
    mode,
    targetId,
    locale: getLocale(),
    width: "100%",
    height: "640px"
  });
  openReadonlyCopyModal(t("docspace.contextMenu.embedCode"), t("docspace.inspector.linkEmbedBtn"), code);
}
