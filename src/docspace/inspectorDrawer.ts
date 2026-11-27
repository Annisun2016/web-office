import { getLocale, t } from "../i18n/core";
import { openReadonlyCopyModal, openSingleInputModal } from "./adminModals";
import type { DocSpaceApiClient } from "./apiClient";
import { copyTextWithFallback } from "./clipboardFallback";
import { openConfirmDangerModal, openFolderPickerModal } from "./fileDialogs";
import { notifyRequestError, showDocSpaceToast } from "./floatingProgress";
import { renderMetadataTab, renderVersionsTab } from "./inspectorMetaHistory";
import { renderShareAndLinksTab } from "./inspectorShareSection";
import { openEditRoomModal } from "./roomDialogs";
import type { FileEntry, FolderEntry, RoomSettingsView } from "./types";
import {
  createActionSvgIcon,
  createEmptyStateGraphic,
  createFileVisualBadge,
  createFolderVisualBadge,
  formatFolderDisplayTitle,
  formatShortRelativeTime
} from "./uiIcons";

const KB_BYTES = 1024;
const MB_BYTES = 1024 * 1024;
const GB_BYTES = 1024 * 1024 * 1024;
const inspectorRenderTokens = new WeakMap<HTMLElement, number>();
const roomExtraRenderTokens = new WeakMap<HTMLElement, number>();
const inspectorTabIdPrefixes = new WeakMap<HTMLElement, string>();
let inspectorTabIdSeq = 0;

export type SelectedItemRef =
  | { kind: "folder"; item: FolderEntry }
  | { kind: "file"; item: FileEntry };

export type InspectorTabId = "info" | "share" | "metadata" | "versions";

export interface InspectorRenderOptions {
  isRoomDenyDownload?: boolean;
  watermarkLabel?: string;
  currentUserId?: string;
}

export function isSystemSealedLockedFile(file: Pick<FileEntry, "isLocked" | "lockedBy">): boolean {
  return file.lockedBy === "system";
}

export function isFileWriteBlockedByLock(
  file: Pick<FileEntry, "isLocked" | "lockedBy" | "ownerId" | "capabilities">,
  currentUserId = ""
): boolean {
  if (isSystemSealedLockedFile(file)) return true;
  if (!file.isLocked) return false;
  if (file.capabilities?.canManageRoom) return false;
  const cleanUid = currentUserId.trim();
  if (cleanUid) {
    if (file.lockedBy === cleanUid || file.ownerId === cleanUid) return false;
    return true;
  }
  return Boolean(file.lockedBy);
}

export function canToggleFileLockWithGuard(
  file: Pick<FileEntry, "isLocked" | "lockedBy" | "ownerId" | "capabilities">,
  currentUserId = ""
): boolean {
  if (isSystemSealedLockedFile(file)) return false;
  if (!file.isLocked) return Boolean(file.capabilities?.canEditExisting);
  const cleanUid = currentUserId.trim();
  return Boolean(
    file.capabilities?.canManageRoom ||
    (cleanUid && (file.lockedBy === cleanUid || file.ownerId === cleanUid))
  );
}

function tr(zhText: string, enText: string): string {
  return getLocale() === "en-US" ? enText : zhText;
}

export function formatByteSizeSmart(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < KB_BYTES) return `${Math.round(bytes)} B`;
  if (bytes < MB_BYTES) return `${(bytes / KB_BYTES).toFixed(1)} KB`;
  if (bytes < GB_BYTES) return `${(bytes / MB_BYTES).toFixed(1)} MB`;
  return `${(bytes / GB_BYTES).toFixed(2)} GB`;
}

export async function renderInspectorDrawer(
  container: HTMLElement,
  api: DocSpaceApiClient,
  selected: SelectedItemRef | null,
  activeTab: InspectorTabId,
  onSelectTab: (tab: InspectorTabId) => void,
  onMutated: () => void,
  onCloseInspector?: () => void,
  options?: InspectorRenderOptions
): Promise<void> {
  const token = (inspectorRenderTokens.get(container) ?? 0) + 1;
  inspectorRenderTokens.set(container, token);
  delete container.dataset.hasDirtyDraft;
  if (!selected) {
    const emptyNodes: Node[] = [];
    if (onCloseInspector) emptyNodes.push(buildInspectorTopCloseBar(onCloseInspector));
    emptyNodes.push(buildEmptyInspectorNode());
    container.replaceChildren(...emptyNodes);
    return;
  }
  const availableTabs = resolveAvailableTabs(selected);
  const safeTab = availableTabs.some((tab) => tab.id === activeTab) ? activeTab : "info";
  await mountInspectorWithToken(container, token, api, selected, availableTabs, safeTab, onSelectTab, onMutated, onCloseInspector, options);
}

async function mountInspectorWithToken(
  container: HTMLElement,
  token: number,
  api: DocSpaceApiClient,
  selected: SelectedItemRef,
  availableTabs: ReadonlyArray<{ id: InspectorTabId; labelKey: string }>,
  safeTab: InspectorTabId,
  onSelectTab: (tab: InspectorTabId) => void,
  onMutated: () => void,
  onCloseInspector?: () => void,
  options?: InspectorRenderOptions
): Promise<void> {
  const stagingBody = Object.assign(document.createElement("div"), { className: "ds-inspector-body" });
  if (safeTab !== "info") {
    showInspectorLoadingSkeleton(container, availableTabs, safeTab, onSelectTab, onCloseInspector);
  }
  try {
    await dispatchInspectorTabRender(stagingBody, api, selected, safeTab, onMutated, options);
    if (inspectorRenderTokens.get(container) !== token) return;
    replaceInspectorChromeAndBody(container, availableTabs, safeTab, stagingBody, onSelectTab, onCloseInspector);
  } catch (err: unknown) {
    if (inspectorRenderTokens.get(container) !== token) return;
    renderInspectorErrorFallback(stagingBody, err, () => {
      void renderInspectorDrawer(container, api, selected, safeTab, onSelectTab, onMutated, onCloseInspector, options);
    });
    replaceInspectorChromeAndBody(container, availableTabs, safeTab, stagingBody, onSelectTab, onCloseInspector);
  }
}

function showInspectorLoadingSkeleton(
  container: HTMLElement,
  availableTabs: ReadonlyArray<{ id: InspectorTabId; labelKey: string }>,
  safeTab: InspectorTabId,
  onSelectTab: (tab: InspectorTabId) => void,
  onCloseInspector?: () => void
): void {
  const existingBody = container.querySelector<HTMLElement>(":scope > .ds-inspector-body");
  if (existingBody && container.dataset.dsActiveTab === safeTab && existingBody.childElementCount > 0) return;
  const loadingBody = Object.assign(document.createElement("div"), { className: "ds-inspector-body" });
  const loadingBox = Object.assign(document.createElement("div"), {
    className: "ds-stage-loading",
    textContent: t("docspace.admin.loadingSectionHint")
  });
  loadingBody.appendChild(loadingBox);
  replaceInspectorChromeAndBody(container, availableTabs, safeTab, loadingBody, onSelectTab, onCloseInspector);
}

function replaceInspectorChromeAndBody(
  container: HTMLElement,
  availableTabs: ReadonlyArray<{ id: InspectorTabId; labelKey: string }>,
  safeTab: InspectorTabId,
  bodyEl: HTMLElement,
  onSelectTab: (tab: InspectorTabId) => void,
  onCloseInspector?: () => void
): void {
  const prevBody = container.querySelector<HTMLElement>(":scope > .ds-inspector-body");
  const savedScrollTop = container.dataset.dsActiveTab === safeTab && prevBody ? prevBody.scrollTop : 0;
  const wasTabBarFocused = isFocusInsideInspectorTabBar(container);
  container.dataset.dsActiveTab = safeTab;
  const idPrefix = resolveInspectorTabIdPrefix(container);
  const nodes: Node[] = [];
  if (onCloseInspector) nodes.push(buildInspectorTopCloseBar(onCloseInspector));
  const tabsHeader = buildInspectorTabsHeader(availableTabs, safeTab, onSelectTab, idPrefix);
  bindInspectorTabPanelSemantics(bodyEl, idPrefix, safeTab);
  nodes.push(tabsHeader, bodyEl);
  container.replaceChildren(...nodes);
  if (savedScrollTop > 0) bodyEl.scrollTop = savedScrollTop;
  if (wasTabBarFocused) {
    tabsHeader.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')?.focus();
  }
}

function isFocusInsideInspectorTabBar(container: HTMLElement): boolean {
  const activeEl = typeof document !== "undefined" ? document.activeElement : null;
  if (!activeEl) return false;
  const tabBar = container.querySelector<HTMLElement>(":scope > .ds-inspector-tabs");
  if (!tabBar) return false;
  let cursor = activeEl as unknown as { parentElement?: unknown; parentNode?: unknown } | null;
  while (cursor && typeof cursor === "object") {
    if (cursor === tabBar) return true;
    cursor = (cursor.parentElement ?? cursor.parentNode) as { parentElement?: unknown; parentNode?: unknown } | null;
  }
  return false;
}

function resolveInspectorTabIdPrefix(container: HTMLElement): string {
  const existingPrefix = inspectorTabIdPrefixes.get(container);
  if (existingPrefix) return existingPrefix;
  inspectorTabIdSeq += 1;
  const nextPrefix = `ds-inspector-${inspectorTabIdSeq}`;
  inspectorTabIdPrefixes.set(container, nextPrefix);
  return nextPrefix;
}

function bindInspectorTabPanelSemantics(bodyEl: HTMLElement, idPrefix: string, activeTab: InspectorTabId): void {
  bodyEl.id = `${idPrefix}-panel`;
  bodyEl.setAttribute("role", "tabpanel");
  bodyEl.setAttribute("aria-labelledby", `${idPrefix}-tab-${activeTab}`);
  bodyEl.tabIndex = 0;
}

async function dispatchInspectorTabRender(
  body: HTMLElement,
  api: DocSpaceApiClient,
  selected: SelectedItemRef,
  safeTab: InspectorTabId,
  onMutated: () => void,
  options?: InspectorRenderOptions
): Promise<void> {
  const isRoomDenyDownload = Boolean(options?.isRoomDenyDownload);
  if (safeTab === "info") {
    renderInfoTab(body, api, selected, onMutated, isRoomDenyDownload, options?.currentUserId);
  } else if (safeTab === "share") {
    await renderShareAndLinksTab(body, api, selected, onMutated);
  } else if (safeTab === "metadata") {
    await renderMetadataTab(body, api, selected, onMutated, { currentUserId: options?.currentUserId });
  } else if (safeTab === "versions" && selected.kind === "file") {
    await renderVersionsTab(body, api, selected.item, onMutated, {
      isRoomDenyDownload,
      watermarkLabel: options?.watermarkLabel,
      currentUserId: options?.currentUserId
    });
  }
}

function renderInspectorErrorFallback(body: HTMLElement, err: unknown, onRetry: () => void): void {
  body.innerHTML = "";
  const card = document.createElement("div");
  card.className = "ds-panel-section";
  const msg = document.createElement("div");
  msg.className = "ds-auth-error";
  msg.textContent = err instanceof Error && err.message ? err.message : t("docspace.admin.operationFailed");
  const retryBtn = document.createElement("button");
  retryBtn.type = "button";
  retryBtn.className = "ds-btn ds-btn-secondary ds-btn-xs";
  retryBtn.textContent = t("docspace.actions.refresh");
  retryBtn.addEventListener("click", onRetry);
  card.append(msg, retryBtn);
  body.appendChild(card);
}

function buildEmptyInspectorNode(): HTMLElement {
  const empty = document.createElement("div");
  empty.className = "ds-inspector-empty";
  const tip = document.createElement("span");
  tip.textContent = t("docspace.inspector.noSelection");
  empty.append(createEmptyStateGraphic(), tip);
  return empty;
}

function resolveAvailableTabs(selected: SelectedItemRef): Array<{ id: InspectorTabId; labelKey: string }> {
  const isTrash = selected.item.rootFolderType === "trash_root";
  if (isTrash) {
    return [{ id: "info", labelKey: "docspace.inspector.tabInfo" }];
  }
  const tabs: Array<{ id: InspectorTabId; labelKey: string }> = [
    { id: "info", labelKey: "docspace.inspector.tabInfo" },
    { id: "share", labelKey: "docspace.inspector.tabShare" },
    { id: "metadata", labelKey: "docspace.inspector.tabMetadata" }
  ];
  if (selected.kind === "file") {
    tabs.push({ id: "versions", labelKey: "docspace.inspector.tabVersions" });
  }
  return tabs;
}

function buildInspectorTopCloseBar(onCloseInspector: () => void): HTMLElement {
  const topBar = document.createElement("div");
  topBar.className = "ds-inspector-top";
  const heading = document.createElement("strong");
  heading.style.fontSize = "13px";
  heading.textContent = t("docspace.contextMenu.details");
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "ds-inspector-close";
  const closeLabel = t("docspace.r10.closeInspectorAria");
  closeBtn.title = closeLabel;
  closeBtn.setAttribute("aria-label", closeLabel);
  closeBtn.appendChild(createActionSvgIcon("close"));
  closeBtn.addEventListener("click", onCloseInspector);
  topBar.append(heading, closeBtn);
  return topBar;
}

function buildInspectorTabsHeader(
  tabs: ReadonlyArray<{ id: InspectorTabId; labelKey: string }>,
  activeTab: InspectorTabId,
  onSelectTab: (tab: InspectorTabId) => void,
  idPrefix = "ds-inspector"
): HTMLElement {
  const nav = document.createElement("div");
  nav.className = "ds-inspector-tabs";
  nav.setAttribute("role", "tablist");
  nav.setAttribute("aria-orientation", "horizontal");
  for (const tab of tabs) {
    const isActive = tab.id === activeTab;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `ds-tab-btn${isActive ? " active" : ""}`;
    btn.id = `${idPrefix}-tab-${tab.id}`;
    btn.dataset.inspectorTab = tab.id;
    btn.setAttribute("role", "tab");
    btn.setAttribute("aria-selected", isActive ? "true" : "false");
    btn.setAttribute("aria-controls", `${idPrefix}-panel`);
    btn.tabIndex = isActive ? 0 : -1;
    btn.textContent = t(tab.labelKey);
    btn.addEventListener("click", () => onSelectTab(tab.id));
    nav.appendChild(btn);
  }
  nav.addEventListener("keydown", (event) => handleInspectorTabKeydown(event, nav, tabs, onSelectTab));
  return nav;
}

const INSPECTOR_TAB_NAV_KEYS = new Set(["ArrowLeft", "ArrowRight", "Home", "End"]);

function handleInspectorTabKeydown(
  event: KeyboardEvent,
  nav: HTMLElement,
  tabs: ReadonlyArray<{ id: InspectorTabId; labelKey: string }>,
  onSelectTab: (tab: InspectorTabId) => void
): void {
  if (!INSPECTOR_TAB_NAV_KEYS.has(event.key) || tabs.length === 0) return;
  const tabButtons = Array.from(nav.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
  const focusedIdx = tabButtons.findIndex((btn) => btn === document.activeElement);
  const selectedIdx = tabButtons.findIndex((btn) => btn.getAttribute("aria-selected") === "true");
  const currentIdx = focusedIdx >= 0 ? focusedIdx : Math.max(0, selectedIdx);
  const lastIdx = tabButtons.length - 1;
  let nextIdx = currentIdx;
  if (event.key === "ArrowRight") nextIdx = currentIdx >= lastIdx ? 0 : currentIdx + 1;
  else if (event.key === "ArrowLeft") nextIdx = currentIdx <= 0 ? lastIdx : currentIdx - 1;
  else if (event.key === "Home") nextIdx = 0;
  else if (event.key === "End") nextIdx = lastIdx;
  event.preventDefault();
  const nextTab = tabs[nextIdx];
  if (!nextTab) return;
  tabButtons[nextIdx]?.focus();
  onSelectTab(nextTab.id);
}

function renderInfoTab(
  body: HTMLElement,
  api: DocSpaceApiClient,
  selected: SelectedItemRef,
  onMutated: () => void,
  isRoomDenyDownload = false,
  currentUserId = ""
): void {
  const isTrash = selected.item.rootFolderType === "trash_root";
  body.appendChild(buildInspectorHero(selected));
  if (!isTrash) {
    const quickBar = buildInfoQuickActionsBar(api, selected, onMutated, isRoomDenyDownload, currentUserId);
    if (quickBar.children.length > 0) body.appendChild(quickBar);
  }
  const bytes = selected.kind === "file" ? selected.item.sizeBytes : selected.item.usedBytes;
  body.appendChild(makeKvRow(t("docspace.inspector.sizeLabel"), formatByteSizeSmart(bytes)));

  if (selected.kind === "file") {
    appendFileSpecificInfoRows(body, selected.item);
  } else {
    body.appendChild(
      makeKvRow(t("docspace.inspector.contentsLabel"), formatFolderContentsSummary(selected.item.foldersCount, selected.item.filesCount))
    );
  }
  body.append(
    makeKvRow(t("docspace.inspector.createdAtLabel"), formatShortRelativeTime(selected.item.createdAt)),
    makeKvRow(t("docspace.inspector.updatedAtLabel"), formatShortRelativeTime(selected.item.updatedAt))
  );
  if (selected.kind === "folder" && selected.item.folderType.endsWith("_room") && !isTrash) {
    const roomExtraSlot = document.createElement("div");
    roomExtraSlot.className = "ds-inspector-room-extra";
    body.appendChild(roomExtraSlot);
    void hydrateRoomInspectorDetails(roomExtraSlot, api, selected.item);
  }
  if (isTrash) {
    body.appendChild(buildTrashInfoActions(api, selected, onMutated));
  }
}

function buildInspectorHero(selected: SelectedItemRef): HTMLElement {
  const hero = document.createElement("div");
  hero.className = "ds-inspector-hero";
  const badge = selected.kind === "file"
    ? createFileVisualBadge(selected.item.componentKind, "lg")
    : createFolderVisualBadge(selected.item.folderType, "lg");
  const meta = document.createElement("div");
  meta.style.minWidth = "0";
  const titleEl = document.createElement("h3");
  titleEl.className = "ds-inspector-title";
  titleEl.textContent = selected.kind === "folder" ? formatFolderDisplayTitle(selected.item) : selected.item.title;
  const pill = document.createElement("span");
  pill.className = "ds-role-pill";
  pill.textContent = t(`docspace.shareRoles.${selected.item.effectiveRole}`);
  meta.append(titleEl, pill);
  hero.append(badge, meta);
  return hero;
}

function buildInfoQuickActionsBar(
  api: DocSpaceApiClient,
  selected: SelectedItemRef,
  onMutated: () => void,
  isRoomDenyDownload: boolean,
  currentUserId = ""
): HTMLElement {
  const bar = document.createElement("div");
  bar.className = "ds-inspector-quick-actions";
  if (selected.kind === "file") {
    appendFileQuickActions(bar, api, selected.item, onMutated, isRoomDenyDownload, currentUserId);
  } else {
    appendFolderQuickActions(bar, api, selected.item, onMutated);
  }
  return bar;
}

function appendFileQuickActions(
  bar: HTMLElement,
  api: DocSpaceApiClient,
  file: FileEntry,
  onMutated: () => void,
  isRoomDenyDownload: boolean,
  currentUserId = ""
): void {
  if (file.capabilities.canDownload && !isRoomDenyDownload) {
    bar.appendChild(makeQuickActionBtn("download", tr("下载", "Download"), () => {
      void api.downloadAuthenticatedFile(`/api/v1/files/${encodeURIComponent(file.id)}/download`, file.title).catch(notifyRequestError);
    }));
  }
  if (file.capabilities.canEditExisting && !isFileWriteBlockedByLock(file, currentUserId)) {
    bar.appendChild(makeQuickActionBtn("rename", t("docspace.contextMenu.rename"), () => {
      openSingleInputModal(t("docspace.contextMenu.rename"), t("docspace.actions.colName"), file.title, "", async (nextTitle) => {
        await api.renameFile(file.id, nextTitle);
        onMutated();
      });
    }));
  }
  const folderQuery = file.folderId ? `&folderId=${encodeURIComponent(file.folderId)}` : "";
  const url = `${window.location.origin}/?app=docspace&fileId=${encodeURIComponent(file.id)}${folderQuery}`;
  bar.appendChild(makeQuickActionBtn("copy", tr("复制链接", "Copy Link"), () => copyMemberUrlWithFeedback(url)));
}

function appendFolderQuickActions(
  bar: HTMLElement,
  api: DocSpaceApiClient,
  folder: FolderEntry,
  onMutated: () => void
): void {
  const url = `${window.location.origin}/?app=docspace&folderId=${encodeURIComponent(folder.id)}`;
  bar.appendChild(makeQuickActionBtn("copy", tr("复制链接", "Copy Link"), () => copyMemberUrlWithFeedback(url)));
  if (isArchivedFolderEntry(folder)) return;
  const isRoom = folder.folderType.endsWith("_room");
  if (isRoom && folder.capabilities.canManageRoom) {
    bar.appendChild(makeQuickActionBtn("edit", t("docspace.contextMenu.edit"), () => {
      openEditRoomModal(api, folder.id, onMutated);
    }));
  } else if (!isRoom && (folder.capabilities.canEditExisting || folder.capabilities.canCreateContent)) {
    bar.appendChild(makeQuickActionBtn("rename", t("docspace.contextMenu.rename"), () => {
      openSingleInputModal(t("docspace.contextMenu.rename"), t("docspace.actions.colName"), folder.title, "", async (nextTitle) => {
        await api.renameFolder(folder.id, nextTitle);
        onMutated();
      });
    }));
  }
}

export function isArchivedFolderEntry(folder: Pick<FolderEntry, "rootFolderType">): boolean {
  return folder.rootFolderType === "archive_root";
}

function makeQuickActionBtn(icon: "download" | "rename" | "copy" | "edit", label: string, onClick: () => void): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "ds-btn ds-btn-secondary ds-btn-xs";
  btn.append(createActionSvgIcon(icon, 13), document.createTextNode(label));
  btn.addEventListener("click", onClick);
  return btn;
}

function copyMemberUrlWithFeedback(url: string): void {
  void copyTextWithFallback(url).then((copied) => {
    if (copied) {
      showDocSpaceToast(t("docspace.admin.copySuccess"), false);
      return;
    }
    showDocSpaceToast(t("docspace.r12.clipboardManualCopyHint"), true);
    openReadonlyCopyModal(t("docspace.contextMenu.copyMemberLink"), t("docspace.contextMenu.copyMemberLink"), url);
  });
}

function appendFileSpecificInfoRows(body: HTMLElement, file: FileEntry): void {
  const rawExt = (file.ext || extractFileExt(file.title) || file.componentKind).replace(/^\./, "").toUpperCase();
  const verText = `v${file.currentVersion || 1} · G${file.versionGroup || 1}`;
  const statusFlags: string[] = [];
  if (file.isLocked) statusFlags.push(t("docspace.admin.lockedBadge"));
  if (file.isTemplate) statusFlags.push(t("docspace.admin.templateBadge"));
  if (file.isCustomFilter) statusFlags.push(t("docspace.shareRoles.custom_filter"));
  const statusText = statusFlags.length > 0 ? statusFlags.join(" · ") : tr("正常", "Normal");

  body.append(
    makeKvRow(tr("文件格式", "Format"), rawExt),
    makeKvRow(tr("当前版本", "Current Version"), verText),
    makeKvRow(tr("文档状态", "Status"), statusText)
  );
}

function extractFileExt(title: string): string {
  const dotIdx = title.lastIndexOf(".");
  return dotIdx > 0 ? title.slice(dotIdx + 1) : "";
}

function formatFolderContentsSummary(foldersCount: number, filesCount: number): string {
  const safeFolders = Math.max(0, foldersCount || 0);
  const safeFiles = Math.max(0, filesCount || 0);
  if (getLocale() === "en-US") {
    return `${safeFolders} ${safeFolders === 1 ? "folder" : "folders"} · ${safeFiles} ${safeFiles === 1 ? "file" : "files"}`;
  }
  return `${safeFolders} 个子目录 · ${safeFiles} 份文件`;
}

async function hydrateRoomInspectorDetails(slot: HTMLElement, api: DocSpaceApiClient, room: FolderEntry): Promise<void> {
  const token = (roomExtraRenderTokens.get(slot) ?? 0) + 1;
  roomExtraRenderTokens.set(slot, token);
  const emptyTags: { roomTags?: Record<string, string[]> } = { roomTags: {} };
  const [settings, tagsResp] = await Promise.all([
    api.getRoomSettings(room.id).catch(() => null),
    api.request<{ roomTags?: Record<string, string[]> }>("GET", "/api/v1/rooms/tags").catch(() => emptyTags)
  ]);
  if (!slot.isConnected || roomExtraRenderTokens.get(slot) !== token) return;
  const frag = document.createDocumentFragment();
  const typeKey = settings?.roomType || room.folderType;
  frag.appendChild(makeKvRow(t("docspace.rooms.roomTypeLabel"), t(`docspace.rooms.${typeKey}`)));
  const descText = (settings?.description ?? room.description ?? "").trim();
  frag.appendChild(makeKvRow(tr("房间简介", "Description"), descText || tr("暂无简介", "No description")));
  if (settings) {
    frag.appendChild(buildRoomQuotaCard(room.usedBytes, settings.quotaBytes));
    frag.appendChild(buildRoomPolicyBadgesCard(settings, tagsResp?.roomTags?.[room.id] ?? []));
  }
  slot.replaceChildren(frag);
}

function buildRoomQuotaCard(usedBytes: number, quotaBytes: number): HTMLElement {
  const card = document.createElement("div");
  card.className = "ds-panel-section";
  const row = document.createElement("div");
  row.className = "ds-quota-popover-row";
  const label = document.createElement("span");
  label.textContent = tr("存储空间配额", "Storage Quota");
  const val = document.createElement("strong");
  if (quotaBytes === 0) {
    val.textContent = `${formatByteSizeSmart(usedBytes)} / ${t("docspace.r12.roomQuotaZeroDisabledLabel")}`;
    row.append(label, val);
    card.appendChild(row);
    return card;
  }
  if (quotaBytes > 0) {
    const pct = Math.min(100, Math.round((usedBytes / quotaBytes) * 100));
    val.textContent = `${formatByteSizeSmart(usedBytes)} / ${formatByteSizeSmart(quotaBytes)} (${pct}%)`;
    const track = document.createElement("div");
    track.className = "ds-quota-track";
    const fill = document.createElement("div");
    fill.className = "ds-quota-fill";
    fill.style.width = `${pct}%`;
    track.appendChild(fill);
    row.append(label, val);
    card.append(row, track);
    return card;
  }
  val.textContent = `${formatByteSizeSmart(usedBytes)} / ${t("docspace.brand.storageUnlimited")}`;
  row.append(label, val);
  card.appendChild(row);
  return card;
}

function buildRoomPolicyBadgesCard(settings: RoomSettingsView, roomTags: readonly string[]): HTMLElement {
  const card = document.createElement("div");
  card.className = "ds-panel-section";
  const title = document.createElement("div");
  title.className = "ds-acl-sub";
  title.textContent = tr("合规与治理状态", "Compliance & Tags");
  const badges = document.createElement("div");
  badges.className = "ds-inspector-badge-wrap";

  const denyBadge = makePolicyBadge(
    settings.isDenyDownload ? tr("禁下载：开启", "No Download: On") : tr("允许下载", "Download Allowed"),
    settings.isDenyDownload
  );
  const wmOn = Boolean(settings.watermark?.enabled);
  const wmBadge = makePolicyBadge(wmOn ? tr("动态水印：开启", "Watermark: On") : tr("动态水印：关闭", "Watermark: Off"), wmOn);
  const ltOn = Boolean(settings.lifetime?.enabled);
  const ltDays = settings.lifetime?.periodDays ?? 30;
  const ltBadge = makePolicyBadge(
    ltOn ? tr(`保留期：${ltDays} 天`, `Retention: ${ltDays}d`) : tr("永久保留", "No Expiration"),
    ltOn
  );
  badges.append(denyBadge, wmBadge, ltBadge);
  for (const tagText of roomTags) {
    const chip = document.createElement("span");
    chip.className = "ds-pin-badge";
    chip.textContent = `# ${tagText}`;
    badges.appendChild(chip);
  }
  card.append(title, badges);
  return card;
}

function makePolicyBadge(label: string, isActivePolicy: boolean): HTMLElement {
  const span = document.createElement("span");
  span.className = `ds-status-dot ${isActivePolicy ? "is-ok" : ""}`;
  span.textContent = label;
  return span;
}

export function notifyTrashEntryRestored(restoredToFallbackRoot?: boolean): void {
  if (restoredToFallbackRoot === true) {
    const fallbackKey = "docspace.r5.restoredToRootFallbackToast";
    const translated = t(fallbackKey);
    const msg = translated !== fallbackKey
      ? translated
      : tr("原所在目录已不存在，已自动还原至「我的文档」根目录", "Original folder no longer exists; restored to My Documents root");
    showDocSpaceToast(msg, false);
    return;
  }
  showDocSpaceToast(t("docspace.admin.actionDoneToast"), false);
}

function buildTrashInfoActions(api: DocSpaceApiClient, selected: SelectedItemRef, onMutated: () => void): HTMLElement {
  const bar = document.createElement("div");
  bar.className = "ds-toolbar-group";
  bar.style.flexWrap = "wrap";
  const restoreBtn = buildTrashDirectRestoreButton(api, selected, onMutated);
  const restoreToBtn = buildTrashRestoreToLocationButton(api, selected, onMutated);
  const purgeBtn = buildTrashPurgeButton(api, selected, onMutated);
  bar.append(restoreBtn, restoreToBtn, purgeBtn);
  return bar;
}

function buildTrashDirectRestoreButton(
  api: DocSpaceApiClient,
  selected: SelectedItemRef,
  onMutated: () => void
): HTMLButtonElement {
  const restoreBtn = document.createElement("button");
  restoreBtn.type = "button";
  restoreBtn.className = "ds-btn ds-btn-primary";
  restoreBtn.dataset.trashAction = "restore";
  restoreBtn.textContent = t("docspace.actions.restoreFromTrash");
  restoreBtn.addEventListener("click", () => {
    restoreBtn.disabled = true;
    const req: Promise<{ restoredToFallbackRoot?: boolean }> = selected.kind === "file"
      ? api.restoreFileFromTrash(selected.item.id)
      : api.restoreFolderFromTrash(selected.item.id);
    void req
      .then((restored) => {
        notifyTrashEntryRestored(restored.restoredToFallbackRoot);
        onMutated();
      })
      .catch((err: unknown) => {
        restoreBtn.disabled = false;
        notifyRequestError(err);
      });
  });
  return restoreBtn;
}

function buildTrashRestoreToLocationButton(
  api: DocSpaceApiClient,
  selected: SelectedItemRef,
  onMutated: () => void
): HTMLButtonElement {
  const restoreToBtn = document.createElement("button");
  restoreToBtn.type = "button";
  restoreToBtn.className = "ds-btn ds-btn-secondary";
  restoreToBtn.dataset.trashAction = "restore-to";
  restoreToBtn.textContent = t("docspace.actions.restoreToLocation");
  restoreToBtn.addEventListener("click", () => {
    openFolderPickerModal(
      api,
      t("docspace.actions.restoreToLocation"),
      t("docspace.actions.restoreHere"),
      async (destId) => {
        if (selected.kind === "file") {
          await api.restoreFileFromTrash(selected.item.id, destId);
        } else {
          await api.restoreFolderFromTrash(selected.item.id, destId);
        }
        notifyTrashEntryRestored(false);
        onMutated();
      },
      undefined,
      undefined,
      { forbidAiKnowledgeTarget: selected.kind === "folder" }
    );
  });
  return restoreToBtn;
}

function buildTrashPurgeButton(api: DocSpaceApiClient, selected: SelectedItemRef, onMutated: () => void): HTMLButtonElement {
  const purgeBtn = document.createElement("button");
  purgeBtn.type = "button";
  purgeBtn.className = "ds-btn ds-btn-danger";
  purgeBtn.textContent = t("docspace.actions.permanentDelete");
  purgeBtn.addEventListener("click", () => {
    openConfirmDangerModal(
      t("docspace.actions.purgeConfirmTitle"),
      t("docspace.actions.purgeConfirmDesc", { name: selected.item.title }),
      t("docspace.actions.permanentDelete"),
      async () => {
        await api.purgeTrashEntry(selected.kind, selected.item.id);
        onMutated();
      }
    );
  });
  return purgeBtn;
}

function makeKvRow(labelText: string, valueText: string): HTMLElement {
  const row = document.createElement("div");
  row.className = "ds-kv-row";
  const label = document.createElement("span");
  label.className = "ds-acl-sub";
  label.textContent = labelText;
  const val = document.createElement("strong");
  val.className = "ds-kv-value";
  val.style.textAlign = "right";
  val.style.overflowWrap = "anywhere";
  val.textContent = valueText;
  row.append(label, val);
  return row;
}
