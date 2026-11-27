import { getLocale, onLocaleChange, t } from "../i18n/core";
import {
  applySdkModeSessionConstraints,
  emitSdkSelectionToParent,
  registerSdkSelectionProvider,
  SDK_FORBID_FOLDER_SWITCH_MODES,
  setSdkCspAllowedOrigins
} from "../sdk/childFrameReceiver";
import type { DocSpaceEmbedMode } from "../sdk/docspaceSdk";
import { openCreateRoomModal, openReadonlyCopyModal, openSingleInputModal } from "./adminModals";
import {
  applyWorkspaceTheme,
  initSavedWorkspaceTheme,
  lockExplicitSessionTheme,
  normalizeThemeMode,
  openRoomAgentConfigModal,
  syncThemeFromServerPreferences,
  syncWorkspaceThemeFromStorageValue
} from "./aiAgentAndThemeExt";
import {
  closeWorkspaceAiChatDrawer,
  isWorkspaceAiChatDrawerOpen,
  openAiChatDrawer,
  refreshActiveAiChatDrawerForLocale
} from "./aiChatDrawer";
import { DocSpaceApiClient, DocSpaceApiError, TOKEN_STORAGE_KEY } from "./apiClient";
import { renderAuthGatewayView } from "./authViews";
import {
  closeActiveContextMenu,
  ctxItem,
  ctxSep,
  openContextMenuAt,
  openPopoverMenuForAnchor,
  type ContextMenuEntry
} from "./contextMenuEngine";
import { renderOverviewDashboardView } from "./dashboardView";
import { openHistoricalVersionPreview } from "./editorHostBridge";
import { openConfirmDangerModal, openFolderPickerModal, promptModalText } from "./fileDialogs";
import { notifyRequestError, promptConflictStrategyModal, renderFloatingProgressTray, showDocSpaceToast } from "./floatingProgress";
import {
  extractDroppedTransferItems,
  isIgnoredSystemUploadFileName,
  openCreateFromTemplateModal,
  triggerDirectoryTreeUpload,
  uploadRelativeFilesTree,
  type RelativeUploadFileItem
} from "./folderUploadAndTemplates";
import {
  closeActiveMediaPreviewModal,
  isNonOfficePreviewFile,
  openMediaOrCodePreviewModal
} from "./mediaPreviewModal";
import {
  buildMountedExternalStoragesStrip,
  closePluginModalsIfDisabled,
  disposePluginModalByElement,
  openPluginSandboxModal,
  type MountedExternalStorageDto,
  type MountedPluginDto
} from "./pluginsAndStoragesMount";
import { fetchPublicGovernance, type PortalGovernanceDto } from "./portalGovernanceViews";
import {
  isFileWriteBlockedByLock,
  renderInspectorDrawer,
  type InspectorTabId,
  type SelectedItemRef
} from "./inspectorDrawer";
import { setPortalSharePolicyCache } from "./inspectorShareSection";
import { renderProfileCenterView } from "./profileView";
import { openVdrLifetimeModal, openVdrWatermarkModal } from "./roomDialogs";
import { renderSdkUploaderPanel } from "./sdkUploaderPanel";
import {
  buildDocSpaceSidebar,
  resetSidebarPluginsCache,
  type PrimaryAppGroupKey,
  type SecondarySidebarMode
} from "./sidebarNav";
import type {
  AsyncOperationRecord,
  AsyncOperationType,
  BootstrapStatus,
  ChunkUploadTaskView,
  EditorOpenConfig,
  FileEntry,
  FolderEntry,
  FolderListing,
  ReorderItemSpec,
  RoomGroupRecord,
  RoomType,
  UploadConflictStrategy,
  UserProfile,
  WorkspaceSectionId
} from "./types";
import {
  createActionSvgIcon,
  createEmptyStateGraphic,
  createFileVisualBadge,
  createFolderVisualBadge,
  formatFolderDisplayTitle,
  setUiPortalTimezone
} from "./uiIcons";
import {
  clearInternalEntryDragState,
  ensureDirectoryWindowRenderedUpTo,
  executeTransferEntriesWithConflictCheck,
  hasActiveInternalDraggedFolder,
  INTERNAL_DRAG_MIME,
  isInternalEntryDragActive,
  isSelectableFolderEntry,
  renderBreadcrumbsBar,
  renderEntriesListView,
  syncBulkActionBarInContainer,
  type BulkActionBarSpec,
  type ListSortDir,
  type ListSortField
} from "./workspaceCenter";
import { DocSpaceWorkspaceSocket } from "./wsClient";

export type ManagementPanelRenderer = (
  container: HTMLElement,
  api: DocSpaceApiClient,
  currentUser: UserProfile,
  section: "accounts" | "settings" | "devtools",
  subTab: string,
  onNavigateSubTab: (subTab: string) => void
) => Promise<void> | void;

export type HostEditorOpenHandler = (
  file: FileEntry,
  openConfig: EditorOpenConfig,
  api: DocSpaceApiClient
) => Promise<void> | void;

type EntryTypeFilter = "all" | "folder" | "writer" | "et" | "wpp" | "pdf";

interface AiRoomSpecialFolders {
  knowledgeFolderId: string;
  outputFolderId: string;
}

const SIDEBAR_COLLAPSE_KEY = "wo.docspace.sidebarCollapsed.v1";
const DEEP_SEARCH_DEBOUNCE_MS = 300;
const SOCKET_NUDGE_COALESCE_MS = 220;

interface FilteredListingMemoSnapshot {
  keySignature: string;
  foldersRef: FolderEntry[];
  foldersLen: number;
  filesRef: FileEntry[];
  filesLen: number;
  crumbsRef: FolderListing["breadcrumbs"];
  currentFolderRef: FolderEntry | undefined;
  deepFoldersRef: FolderEntry[] | undefined;
  deepFilesRef: FileEntry[] | undefined;
  roomTagsRef: Record<string, string[]>;
  result: FolderListing;
}

function isAbortLikeSearchError(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  return (err instanceof DOMException || err instanceof Error) && err.name === "AbortError";
}
const VALID_WORKSPACE_SECTIONS: ReadonlySet<WorkspaceSectionId> = new Set<WorkspaceSectionId>([
  "overview",
  "my",
  "share",
  "recent",
  "favorites",
  "templates",
  "defaulttemplates",
  "trash",
  "rooms",
  "archive",
  "forms",
  "aiagents",
  "accounts",
  "settings",
  "devtools",
  "profile"
]);

export function normalizeSearchKeywordNfc(rawText: string): string {
  return (rawText ?? "").normalize("NFC").trim().toLowerCase();
}

export function matchesFolderSearchQuery(folder: FolderEntry, normalizedQuery: string): boolean {
  if (!normalizedQuery) return true;
  const rawNormalized = (folder.title ?? "").normalize("NFC").toLowerCase();
  if (rawNormalized.includes(normalizedQuery)) return true;
  const displayNormalized = formatFolderDisplayTitle(folder).normalize("NFC").toLowerCase();
  return displayNormalized.includes(normalizedQuery);
}

export function matchesFileSearchQuery(fileTitle: string, normalizedQuery: string): boolean {
  if (!normalizedQuery) return true;
  return (fileTitle ?? "").normalize("NFC").toLowerCase().includes(normalizedQuery);
}

export function resolveSectionFromLoadedFolder(folder: FolderEntry, currentUserId = ""): WorkspaceSectionId {
  if (folder.rootFolderType === "trash_root") return "trash";
  if (folder.rootFolderType === "archive_root") return "archive";
  if (folder.rootFolderType === "default_templates_root") return "defaulttemplates";
  if (
    folder.rootFolderType === "room_templates_root" ||
    folder.rootFolderType === "form_templates_root" ||
    folder.rootFolderType === "templates_root"
  ) {
    return "templates";
  }
  if (
    folder.rootRoomType === "ai_room" ||
    folder.rootFolderType === "ai_agents_root" ||
    folder.folderType === "ai_room" ||
    folder.folderType === "ai_knowledge" ||
    folder.folderType === "ai_chat_outputs"
  ) {
    return "aiagents";
  }
  if (
    folder.rootRoomType === "filling_forms_room" ||
    folder.rootFolderType === "forms_root" ||
    folder.folderType === "filling_forms_room"
  ) {
    return "forms";
  }
  if (folder.rootFolderType === "virtual_rooms_root" || Boolean(folder.rootRoomId) || folder.folderType.endsWith("_room")) {
    return "rooms";
  }
  if (folder.rootFolderType === "share_root") return "share";
  if (currentUserId && folder.ownerId && folder.ownerId !== currentUserId) {
    return "share";
  }
  return "my";
}

let customManagementRenderer: ManagementPanelRenderer | null = null;
let hostEditorOpenHandler: HostEditorOpenHandler | null = null;

export function registerManagementPanelRenderer(renderer: ManagementPanelRenderer): void {
  customManagementRenderer = renderer;
}

export function registerHostEditorOpenHandler(handler: HostEditorOpenHandler): void {
  hostEditorOpenHandler = handler;
}

export function getRegisteredHostEditorOpenHandler(): HostEditorOpenHandler | null {
  return hostEditorOpenHandler;
}

function trWorkspaceText(key: string, zhText: string, enText: string, params?: Readonly<Record<string, string | number>>): string {
  const val = t(key, params);
  if (val !== key) return val;
  const raw = getLocale() === "en-US" ? enText : zhText;
  return params ? raw.replace(/\{([A-Za-z0-9_]+)\}/g, (full, tok: string) => (tok in params ? String(params[tok]) : full)) : raw;
}

function sumTrashListingBytes(trashListing: FolderListing | null, currentUserId: string): number {
  if (!trashListing) return 0;
  if (trashListing.currentFolder && trashListing.currentFolder.usedBytes > 0) {
    return trashListing.currentFolder.usedBytes;
  }
  let total = 0;
  for (const folder of Array.isArray(trashListing.folders) ? trashListing.folders : []) {
    if (!currentUserId || folder.ownerId === currentUserId) total += Math.max(0, folder.usedBytes || 0);
  }
  for (const file of Array.isArray(trashListing.files) ? trashListing.files : []) {
    if (!currentUserId || file.ownerId === currentUserId) total += Math.max(0, file.sizeBytes || 0);
  }
  return total;
}

export class DocSpaceWorkspaceController {
  private readonly api = new DocSpaceApiClient();
  private wsSocket: DocSpaceWorkspaceSocket | null = null;
  private rootEl: HTMLElement | null = null;
  private trayEl: HTMLElement | null = null;
  private portalTitle = "";
  private brandName = "";
  private personalUsedBytes = 0;
  private currentUser: UserProfile | null = null;
  private activeSection: WorkspaceSectionId = "overview";
  private lastMainSection: WorkspaceSectionId = "overview";
  private activeSubTab = "";
  private secondaryMode: SecondarySidebarMode = null;
  private isSidebarCollapsed = this.readSidebarCollapsedPref();
  private readonly expandedNavGroups = new Set<PrimaryAppGroupKey>();
  private activeFolderId = "";
  private externalLinkRootFolderId = "";
  private externalFileLandingInfo: { file: FileEntry; bootstrap: BootstrapStatus } | null = null;
  private hasAutoOpenedExternalFile = false;
  private hasBootedSession = false;
  private filterQuery = "";
  private isSearchComposing = false;
  private searchDebounceTimerId: number | null = null;
  private activeSearchAbortCtrl: AbortController | null = null;
  private searchRequestSeq = 0;
  private isDeepSearchPending = false;
  private socketNudgeTimerId: number | null = null;
  private isSocketRefreshInFlight = false;
  private hasQueuedSocketNudge = false;
  private filteredListingMemo: FilteredListingMemoSnapshot | null = null;
  private pendingDeepLinkSectionAlign = false;
  private viewLoadSeq = 0;
  private viewLoadErrorMessage = "";
  private deepSearchListing: FolderListing | null = null;
  private typeFilter: EntryTypeFilter = "all";
  private sortField: ListSortField = "name";
  private sortDir: ListSortDir = "asc";
  private currentListing: FolderListing = { breadcrumbs: [], folders: [], files: [] };
  private isGridView = false;
  private isInspectorOpen = false;
  private selectedRef: SelectedItemRef | null = null;
  private inspectorTab: InspectorTabId = "info";
  private checkedFileIds = new Set<string>();
  private lastSelectionAnchorKey: string | null = null;
  private lastShiftRangeKeys = new Set<string>();
  private focusedEntryKey = "";
  private roomGroups: RoomGroupRecord[] = [];
  private activeRoomGroupId = "";
  private activeRoomTag = "";
  private roomTagsMap: Record<string, string[]> = {};
  private allRoomTags: string[] = [];
  private lastReadAtMs = 0;
  private readonly readFileIds = new Set<string>();
  private vdrIndexMap = new Map<string, string>();
  private isVdrReorderMode = false;
  private isSavingVdrOrder = false;
  private vdrReorderSnapshot: { folders: FolderEntry[]; files: FileEntry[] } | null = null;
  private activeRoomDenyDownload = false;
  private activeRoomWatermarkLabel = "";
  private readonly aiRoomFoldersCache = new Map<string, AiRoomSpecialFolders>();
  private hasUserSortedManually = false;
  private sdkMode: DocSpaceEmbedMode | "" = "";
  private sdkFrameId = "";
  private uploadTasks: ChunkUploadTaskView[] = [];
  private asyncOps: AsyncOperationRecord[] = [];
  private readonly dismissedOpIds = new Set<string>();
  private readonly autoDismissedTimers = new Set<string>();
  private readonly notifiedTerminalOpIds = new Set<string>();
  private readonly pendingBulkOpEntryIds = new Map<string, string[]>();
  private readonly pendingCreatedRoomByOpId = new Map<string, FolderEntry>();
  private lastSubmittedBulkIds: string[] = [];
  private mountedPlugins: MountedPluginDto[] = [];
  private mountedStorages: MountedExternalStorageDto[] = [];
  private governance: PortalGovernanceDto | null = null;
  private allowExternalShare = true;
  private allowMemberInvitations = true;
  private unsubscribeLocale: (() => void) | null = null;
  private asyncPollTimerId: number | null = null;
  private isGlobalKeyBound = false;
  private isGlobalDragBound = false;
  private isPreviewVersionBound = false;
  private uploadQueueEpoch = 0;
  private sdkOauthListener: ((ev: Event) => void) | null = null;
  private sdkOauthClearListener: (() => void) | null = null;
  private themeChangedListener: (() => void) | null = null;
  private storageSyncListener: ((ev: StorageEvent) => void) | null = null;
  private popstateListener: (() => void) | null = null;

  private readSidebarCollapsedPref(): boolean {
    try {
      return window.localStorage.getItem(SIDEBAR_COLLAPSE_KEY) === "1";
    } catch (storageErr: unknown) {
      return storageErr instanceof Error ? false : false;
    }
  }

  mount(): void {
    this.ensureShellContainersMounted();
    this.rootEl!.style.display = "flex";
    if (this.trayEl) this.trayEl.style.display = "";
    this.syncTray();
    if (!this.unsubscribeLocale) {
      this.unsubscribeLocale = onLocaleChange(() => this.handleLocaleSwitched());
    }
    this.bindGlobalKeyboardShortcuts();
    this.bindGlobalDragCleanup();
    this.bindGlobalPreviewVersionEvent();
    this.bindSdkAndThemeWindowEvents();
    initSavedWorkspaceTheme();
    this.syncDocumentTitle();
    registerSdkSelectionProvider(() => this.collectSdkSelectionItems());
    this.api.setOnUnauthorized(() => this.handleSessionExpired());
    if (this.hasAutoOpenedExternalFile && this.externalFileLandingInfo) {
      this.renderExternalFileLandingView(this.externalFileLandingInfo.file, this.externalFileLandingInfo.bootstrap);
      return;
    }
    if (this.hasBootedSession && (this.currentUser || this.externalLinkRootFolderId)) {
      void this.refreshPersonalQuotaBytes();
      void this.refreshActiveView();
      return;
    }
    void this.bootAndRoute();
  }

  private bindSdkAndThemeWindowEvents(): void {
    if (typeof window === "undefined") return;
    if (!this.sdkOauthListener) {
      this.sdkOauthListener = (rawEv: Event): void => {
        const customEv = rawEv as CustomEvent<{ token?: string }>;
        const activeSdk = this.sdkMode || new URLSearchParams(window.location.search).get("sdkMode") || "";
        if (!activeSdk || !customEv.detail?.token) return;
        this.hasBootedSession = false;
        void this.bootAndRoute();
      };
      window.addEventListener("docspace:sdk-oauth-token", this.sdkOauthListener);
    }
    if (!this.sdkOauthClearListener) {
      this.sdkOauthClearListener = (): void => {
        const activeSdk = this.sdkMode || new URLSearchParams(window.location.search).get("sdkMode") || "";
        if (!activeSdk) return;
        this.handleSessionExpired();
      };
      window.addEventListener("docspace:sdk-oauth-clear", this.sdkOauthClearListener);
    }
    if (!this.themeChangedListener) {
      this.themeChangedListener = (): void => {
        if (!this.rootEl || this.rootEl.style.display === "none") return;
        if (this.isNonFileSection() || this.sdkMode === "uploader") return;
        const stageBody = this.rootEl.querySelector<HTMLElement>(".ds-entries-container");
        if (!stageBody) return;
        const prevScrollTop = stageBody.scrollTop;
        this.renderDirectoryEntriesInto(stageBody);
        stageBody.scrollTop = prevScrollTop;
      };
      window.addEventListener("docspace:theme-changed", this.themeChangedListener);
    }
    this.bindCrossTabAndHistoryListeners();
  }

  private bindCrossTabAndHistoryListeners(): void {
    if (typeof window === "undefined") return;
    if (!this.storageSyncListener) {
      this.storageSyncListener = (ev: StorageEvent): void => this.handleCrossTabStorageEvent(ev);
      window.addEventListener("storage", this.storageSyncListener);
    }
    if (!this.popstateListener) {
      this.popstateListener = (): void => this.handlePopstateNavigation();
      window.addEventListener("popstate", this.popstateListener);
    }
  }

  private handleCrossTabStorageEvent(ev: StorageEvent): void {
    if (ev.key === null || ev.key === "ds_theme_mode") {
      syncWorkspaceThemeFromStorageValue(ev.newValue);
      if (ev.key === "ds_theme_mode") return;
    }
    if (ev.key !== null && ev.key !== TOKEN_STORAGE_KEY) return;
    const prevToken = this.api.getAccessToken();
    const nextToken = this.api.syncAccessTokenFromStorage();
    if (nextToken === prevToken) return;
    this.resetSessionScopedWorkspaceState();
    if (!nextToken) {
      this.api.clearExternalLinkCredentials();
      this.dispatchSessionExpiredWindowEvent();
    }
    void this.bootAndRoute();
  }

  private dispatchSessionExpiredWindowEvent(): void {
    if (typeof window === "undefined") return;
    const expiredEv = typeof CustomEvent === "function"
      ? new CustomEvent("docspace:session-expired")
      : ({ type: "docspace:session-expired" } as unknown as Event);
    window.dispatchEvent(expiredEv);
  }

  private clearExternalLinkContextIfActive(): void {
    const hasExtCreds = Boolean(this.api.getExternalLinkCredentials().linkToken);
    if (!this.externalLinkRootFolderId && !hasExtCreds && !this.externalFileLandingInfo) return;
    this.api.clearExternalLinkCredentials();
    this.externalLinkRootFolderId = "";
    this.externalFileLandingInfo = null;
    this.hasAutoOpenedExternalFile = false;
  }

  private handleExternalLinkPopstate(params: URLSearchParams, urlLinkToken: string): boolean {
    if (urlLinkToken) {
      this.api.setExternalLinkCredentials(urlLinkToken);
      const rootFolderId = (params.get("rootFolderId") || this.externalLinkRootFolderId || params.get("folderId") || "").trim();
      const targetSub = (params.get("subFolderId") || params.get("folderId") || rootFolderId).trim();
      if (!rootFolderId) return false;
      this.externalLinkRootFolderId = rootFolderId;
      this.activeSection = "share";
      this.secondaryMode = null;
      this.activeFolderId = targetSub || rootFolderId;
      this.resetNavigationTransientState();
      void this.refreshActiveView();
      return true;
    }
    if (this.externalLinkRootFolderId) {
      if (!this.currentUser) {
        this.activeSection = "share";
        this.activeFolderId = this.externalLinkRootFolderId;
        this.syncExternalLinkSubfolderUrl(this.externalLinkRootFolderId, "replace");
        this.resetNavigationTransientState();
        void this.refreshActiveView();
        return true;
      }
      this.clearExternalLinkContextIfActive();
    }
    return false;
  }

  private resetNavigationTransientState(): void {
    this.viewLoadSeq += 1;
    this.viewLoadErrorMessage = "";
    this.filterQuery = "";
    this.resetSearchDebounceState();
    this.checkedFileIds.clear();
    this.lastSelectionAnchorKey = null;
    this.selectedRef = null;
  }

  private handlePopstateNavigation(): void {
    if (typeof window === "undefined" || this.sdkMode || !this.hasBootedSession) return;
    const params = new URLSearchParams(window.location.search);
    const urlLinkToken = (params.get("linkToken") ?? "").trim();
    if (this.handleExternalLinkPopstate(params, urlLinkToken)) return;
    if (!this.currentUser || this.isAnonymousExternalLinkSession()) return;
    const rawSec = (params.get("section") ?? "").trim() as WorkspaceSectionId;
    const folderId = (params.get("folderId") ?? "").trim();
    const hasValidSec = VALID_WORKSPACE_SECTIONS.has(rawSec);
    if (hasValidSec) {
      this.activeSection = rawSec;
      if (rawSec === "accounts" || rawSec === "settings" || rawSec === "devtools") {
        this.secondaryMode = rawSec;
      } else {
        this.secondaryMode = null;
        this.lastMainSection = rawSec;
      }
    }
    this.activeFolderId = folderId;
    this.pendingDeepLinkSectionAlign = Boolean(folderId) && !hasValidSec;
    this.resetNavigationTransientState();
    void this.refreshActiveView();
  }

  private syncAuthenticatedRouteToUrl(section: WorkspaceSectionId, folderId: string, mode: "push" | "replace"): void {
    if (typeof window === "undefined" || this.sdkMode || Boolean(this.externalLinkRootFolderId) || this.isAnonymousExternalLinkSession()) {
      return;
    }
    const nextUrl = new URL(window.location.href);
    nextUrl.searchParams.delete("linkToken");
    nextUrl.searchParams.delete("rootFolderId");
    nextUrl.searchParams.delete("subFolderId");
    nextUrl.searchParams.set("section", section);
    if (folderId) {
      nextUrl.searchParams.set("folderId", folderId);
    } else {
      nextUrl.searchParams.delete("folderId");
    }
    const nextHref = nextUrl.toString();
    if (nextHref === window.location.href) return;
    if (mode === "push") {
      window.history?.pushState?.({}, "", nextHref);
    } else {
      window.history?.replaceState?.({}, "", nextHref);
    }
  }

  private handleLocaleSwitched(): void {
    this.syncDocumentTitle();
    if (this.hasAutoOpenedExternalFile && this.externalFileLandingInfo) {
      this.renderExternalFileLandingView(this.externalFileLandingInfo.file, this.externalFileLandingInfo.bootstrap);
      return;
    }
    if (!this.hasBootedSession) {
      void this.bootAndRoute();
      return;
    }
    void this.refreshActiveView().then(() => {
      if (isWorkspaceAiChatDrawerOpen()) {
        const curFolder = this.currentListing.currentFolder;
        const ctxTitle = curFolder ? formatFolderDisplayTitle(curFolder) : this.resolveActiveSectionTitle();
        refreshActiveAiChatDrawerForLocale({
          contextTitle: ctxTitle,
          systemContextText: this.buildAiSystemContextText(ctxTitle)
        });
      }
    });
  }

  private bindGlobalPreviewVersionEvent(): void {
    if (this.isPreviewVersionBound || typeof window === "undefined") return;
    this.isPreviewVersionBound = true;
    window.addEventListener("docspace:preview-version", (rawEv: Event) => {
      const customEv = rawEv as CustomEvent<{ file?: FileEntry; versionNumber?: number }>;
      const file = customEv.detail?.file;
      const versionNumber = customEv.detail?.versionNumber;
      if (!file || typeof versionNumber !== "number") return;
      if (isNonOfficePreviewFile(file)) {
        customEv.preventDefault();
        const security = this.resolveEntryPreviewSecurity(file);
        void openMediaOrCodePreviewModal({
          api: this.api,
          file,
          historicalVersion: versionNumber,
          isRoomDenyDownload: security.isRoomDenyDownload,
          watermarkLabel: security.watermarkLabel,
          currentUserId: this.currentUser?.id ?? "",
          forceReadOnly: true
        }).catch(notifyRequestError);
        return;
      }
      if (!hostEditorOpenHandler) return;
      customEv.preventDefault();
      closeWorkspaceAiChatDrawer();
      this.hideToStandaloneEditor();
      void openHistoricalVersionPreview(this.api, file, versionNumber).catch(notifyRequestError);
    });
  }

  private ensureShellContainersMounted(): void {
    if (!this.rootEl) {
      this.rootEl = document.createElement("div");
      this.rootEl.id = "ds-root-shell";
      this.rootEl.className = "ds-root-shell";
      document.body.appendChild(this.rootEl);
    }
    if (!this.trayEl) {
      this.trayEl = document.createElement("div");
      this.trayEl.className = "ds-floating-tray";
      document.body.appendChild(this.trayEl);
    }
  }

  private syncDocumentTitle(): void {
    if (typeof document === "undefined") return;
    document.title = this.portalTitle || t("docspace.brand.defaultPortalTitle");
  }

  private collectSdkSelectionItems(): unknown[] {
    if (this.checkedFileIds.size > 0) {
      const merged = this.buildFilteredListing();
      const pickedFolders = merged.folders.filter((folderItem) => this.checkedFileIds.has(folderItem.id));
      const pickedFiles = merged.files.filter((fileItem) => this.checkedFileIds.has(fileItem.id));
      return [...pickedFolders, ...pickedFiles];
    }
    if (this.selectedRef) return [this.selectedRef.item];
    if (this.sdkMode === "room-selector" && this.currentListing.currentFolder) return [this.currentListing.currentFolder];
    return [];
  }

  private bindGlobalKeyboardShortcuts(): void {
    if (this.isGlobalKeyBound || typeof document === "undefined") return;
    this.isGlobalKeyBound = true;
    document.addEventListener("keydown", (ev: KeyboardEvent) => this.handleGlobalKeydown(ev));
  }

  private bindGlobalDragCleanup(): void {
    if (this.isGlobalDragBound || typeof window === "undefined") return;
    this.isGlobalDragBound = true;
    const hideOverlays = (): void => {
      clearInternalEntryDragState();
      document.querySelectorAll<HTMLElement>(".ds-drop-overlay.is-visible").forEach((el) => el.classList.remove("is-visible"));
    };
    window.addEventListener("dragend", hideOverlays);
    window.addEventListener("drop", hideOverlays);
  }

  private handleGlobalKeydown(ev: KeyboardEvent): void {
    if (!this.rootEl || this.rootEl.style.display === "none") return;
    if (document.querySelector(".ds-context-menu")) {
      if (ev.key === "Escape") {
        ev.preventDefault();
        closeActiveContextMenu();
      }
      return;
    }
    const activeModal = document.querySelector<HTMLElement>(
      ".ds-modal-backdrop, .ui-modal-backdrop, .async-modal-overlay, #wo-async-modal-backdrop"
    );
    if (activeModal) {
      if (ev.key === "Escape") {
        this.dismissTopStandardModal();
      }
      return;
    }
    if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "k") {
      this.tryFocusGlobalStageSearch(ev);
      return;
    }
    if (ev.key === "Escape") {
      this.handleEscapeKeydown(ev);
      return;
    }
    const targetEl = ev.target instanceof HTMLElement ? ev.target : null;
    const tag = targetEl?.tagName ?? "";
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || Boolean(targetEl?.isContentEditable)) return;
    this.handleStageHotkeyAction(ev);
  }

  private tryFocusGlobalStageSearch(ev: KeyboardEvent): void {
    if (this.shouldSkipGlobalSearchShortcut(ev)) return;
    const searchInput = this.findVisibleStageSearchInput();
    if (!searchInput) return;
    ev.preventDefault();
    searchInput.focus();
  }

  private shouldSkipGlobalSearchShortcut(ev: KeyboardEvent): boolean {
    const activeEl = document.activeElement && typeof document.activeElement === "object" && "tagName" in document.activeElement
      ? (document.activeElement as HTMLElement)
      : null;
    const targetEl = ev.target && typeof ev.target === "object" && "tagName" in ev.target
      ? (ev.target as HTMLElement)
      : activeEl;
    for (const candidate of [activeEl, targetEl]) {
      if (!candidate) continue;
      if (typeof candidate.closest === "function" && candidate.closest("#ds-ai-chat-drawer")) return true;
      if (candidate.classList?.contains("ds-search-input")) continue;
      const tag = candidate.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || Boolean(candidate.isContentEditable)) {
        return true;
      }
    }
    return false;
  }

  private findVisibleStageSearchInput(): HTMLInputElement | null {
    const searchInput = this.rootEl?.querySelector<HTMLInputElement>(".ds-search-input") ?? null;
    if (!searchInput || !searchInput.isConnected) return null;
    if (typeof searchInput.closest === "function" && searchInput.closest("[hidden]")) return null;
    let cursor: HTMLElement | null = searchInput;
    while (cursor && cursor !== document.body && typeof cursor.style === "object") {
      if (cursor.style.display === "none" || cursor.style.visibility === "hidden") return null;
      if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
        const computed = window.getComputedStyle(cursor);
        if (computed.display === "none" || computed.visibility === "hidden") return null;
      }
      cursor = cursor.parentElement ?? (cursor.parentNode as HTMLElement | null);
    }
    return searchInput;
  }

  private dismissTopStandardModal(): void {
    const backdrops = document.querySelectorAll<HTMLElement>(".ds-modal-backdrop");
    const topModal = backdrops.length > 0 ? backdrops[backdrops.length - 1] : null;
    if (!topModal) return;
    if (disposePluginModalByElement(topModal)) return;
    const customClose = (topModal as HTMLElement & { __dsRequestClose?: () => void }).__dsRequestClose;
    if (typeof customClose === "function") {
      customClose();
      return;
    }
    const closeBtn = topModal.querySelector<HTMLButtonElement>('[data-modal-close="1"], .ds-modal-close-btn');
    if (closeBtn) {
      closeBtn.click();
      return;
    }
    topModal.remove();
  }

  private handleEscapeKeydown(ev: KeyboardEvent): void {
    const activeSearch = ev.target instanceof HTMLInputElement && ev.target.classList.contains("ds-search-input") ? ev.target : null;
    if (activeSearch) {
      ev.preventDefault();
      if (activeSearch.value.length > 0 || this.filterQuery.length > 0) {
        activeSearch.value = "";
        this.applySearchQueryUpdate("");
      } else {
        activeSearch.blur();
      }
      return;
    }
    if (this.checkedFileIds.size > 0) {
      ev.preventDefault();
      this.clearAllMultiSelectedEntries();
      return;
    }
    if (document.getElementById("ds-ai-chat-drawer")) {
      ev.preventDefault();
      closeWorkspaceAiChatDrawer();
      return;
    }
    if (this.isInspectorOpen) this.closeInspectorDrawer();
    else if (this.selectedRef) this.clearRowSelection();
  }

  private isFocusBlockedFromStageHotkeys(ev: KeyboardEvent): boolean {
    const activeEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const targetEl = ev.target instanceof HTMLElement ? ev.target : activeEl;
    for (const candidate of [activeEl, targetEl]) {
      if (!candidate) continue;
      if (
        candidate.closest(
          "button, a, select, input, textarea, [role='button'], [role='menuitem'], .ds-context-menu, .ds-sidebar, .ds-toolbar, .ds-topbar, .ds-inspector, #ds-ai-chat-drawer, .ds-bulk-action-bar"
        )
      ) {
        return true;
      }
    }
    return false;
  }

  private isArchiveScopedContext(): boolean {
    if (this.activeSection === "archive" || this.currentListing.currentFolder?.rootFolderType === "archive_root") {
      return true;
    }
    return Boolean(this.selectedRef?.item.rootFolderType === "archive_root");
  }

  private handleStageEnterHotkey(ev: KeyboardEvent, isSelector: boolean): void {
    if (this.isFocusBlockedFromStageHotkeys(ev)) return;
    if (!this.selectedRef || this.activeSection === "trash") return;
    ev.preventDefault();
    if (this.selectedRef.kind === "folder" && this.sdkMode !== "room-selector") {
      this.enterSubfolderView(this.selectedRef.item.id);
    } else if (this.selectedRef.kind === "file" && !isSelector) {
      void this.openFileForEditing(this.selectedRef.item);
    }
  }

  private handleStageHotkeyAction(ev: KeyboardEvent): void {
    if (this.isNonFileSection() || this.sdkMode === "uploader") return;
    if (this.tryHandleStageNavigationOrSpaceKey(ev)) return;
    const isSelector = this.sdkMode === "file-selector" || this.sdkMode === "room-selector";
    if (ev.key === "Enter") {
      this.handleStageEnterHotkey(ev, isSelector);
      return;
    }
    if (this.isFocusBlockedFromStageHotkeys(ev)) return;
    if (isSelector) {
      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "a") {
        ev.preventDefault();
        this.toggleAllVisibleFilesCheck(true);
      }
      return;
    }
    const isMutatingKey = ev.key === "F2" || ev.key === "Delete" || ev.key === "Backspace";
    if (isMutatingKey && (this.isVdrReorderMode || this.isAnonymousExternalLinkSession() || this.isArchiveScopedContext())) {
      return;
    }
    if (ev.key === "F2" && this.selectedRef && this.activeSection !== "trash") {
      ev.preventDefault();
      this.triggerHotkeyRenameSelected();
      return;
    }
    if (ev.key === "Delete" || ev.key === "Backspace") {
      this.handleDeleteHotkeyBySection(ev);
      return;
    }
    if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "a") {
      ev.preventDefault();
      this.toggleAllVisibleFilesCheck(true);
    }
  }

  private tryHandleStageNavigationOrSpaceKey(ev: KeyboardEvent): boolean {
    if (this.isFocusBlockedFromStageHotkeys(ev)) return false;
    if (ev.key === " " || ev.code === "Space") {
      return this.toggleSpaceCheckOnFocusedEntry(ev);
    }
    if (ev.key === "Home" || ev.key === "End") {
      return this.moveKeyboardFocusInEntriesStage(ev, ev.key === "Home" ? "home" : "end");
    }
    const isArrowVert = ev.key === "ArrowDown" || ev.key === "ArrowUp";
    const isArrowHoriz = this.isGridView && (ev.key === "ArrowRight" || ev.key === "ArrowLeft");
    if (!isArrowVert && !isArrowHoriz) return false;
    const stepDelta = ev.key === "ArrowDown" || ev.key === "ArrowRight" ? 1 : -1;
    return this.moveKeyboardFocusInEntriesStage(ev, stepDelta);
  }

  private resolveCurrentKeyboardEntryIndex(
    ordered: ReadonlyArray<{ key: string }>,
    stageContainer: HTMLElement
  ): number {
    const activeRow = document.activeElement instanceof HTMLElement
      ? document.activeElement.closest<HTMLElement>(".ds-entry-row, .ds-grid-card")
      : null;
    const activeKey = activeRow && stageContainer.contains(activeRow)
      ? (activeRow.dataset.entryKey ?? "")
      : (this.focusedEntryKey || (this.selectedRef ? `${this.selectedRef.kind}:${this.selectedRef.item.id}` : ""));
    return activeKey ? ordered.findIndex((item) => item.key === activeKey) : -1;
  }

  private moveKeyboardFocusInEntriesStage(ev: KeyboardEvent, motion: 1 | -1 | "home" | "end"): boolean {
    const stageContainer = this.rootEl?.querySelector<HTMLElement>(".ds-entries-container");
    if (!stageContainer) return false;
    const ordered = this.collectOrderedVisibleEntries();
    if (ordered.length === 0) return false;
    ev.preventDefault();
    const curIndex = this.resolveCurrentKeyboardEntryIndex(ordered, stageContainer);
    let nextIndex = 0;
    if (motion === "home") nextIndex = 0;
    else if (motion === "end") nextIndex = ordered.length - 1;
    else if (curIndex < 0) nextIndex = motion > 0 ? 0 : ordered.length - 1;
    else nextIndex = Math.min(ordered.length - 1, Math.max(0, curIndex + motion));
    ensureDirectoryWindowRenderedUpTo(stageContainer, nextIndex);
    const targetEntry = ordered[nextIndex]!;
    this.applyKeyboardNavigationSelection(ordered, curIndex, nextIndex, ev.shiftKey);
    const targetNode = stageContainer.querySelector<HTMLElement>(`[data-entry-key="${targetEntry.key}"]`);
    targetNode?.focus?.();
    targetNode?.scrollIntoView?.({ block: "nearest" });
    return true;
  }

  private applyKeyboardNavigationSelection(
    ordered: ReadonlyArray<{ key: string; id: string; selectable: boolean; ref: SelectedItemRef }>,
    curIndex: number,
    nextIndex: number,
    isShiftHeld: boolean
  ): void {
    const targetEntry = ordered[nextIndex]!;
    this.focusedEntryKey = targetEntry.key;
    if (!isShiftHeld) {
      this.lastShiftRangeKeys.clear();
      this.lastSelectionAnchorKey = targetEntry.key;
      this.selectEntryInPlace(targetEntry.ref, undefined, false);
      return;
    }
    const indexByKey = new Map<string, number>();
    for (let i = 0; i < ordered.length; i += 1) {
      indexByKey.set(ordered[i]!.key, i);
    }
    const anchorKey = this.lastSelectionAnchorKey || (curIndex >= 0 ? ordered[curIndex]!.key : targetEntry.key);
    this.lastSelectionAnchorKey = anchorKey;
    for (const prevKey of this.lastShiftRangeKeys) {
      const prevIdx = indexByKey.get(prevKey);
      if (prevIdx !== undefined) this.checkedFileIds.delete(ordered[prevIdx]!.id);
    }
    this.lastShiftRangeKeys.clear();
    const anchorIdx = indexByKey.get(anchorKey) ?? -1;
    const startIdx = anchorIdx < 0 ? nextIndex : Math.min(anchorIdx, nextIndex);
    const endIdx = anchorIdx < 0 ? nextIndex : Math.max(anchorIdx, nextIndex);
    for (let i = startIdx; i <= endIdx; i += 1) {
      const item = ordered[i]!;
      if (item.selectable) {
        this.checkedFileIds.add(item.id);
        this.lastShiftRangeKeys.add(item.key);
      }
    }
    this.selectEntryInPlace(targetEntry.ref, undefined, false);
    this.syncCheckedStateToDomInPlace();
    this.notifySdkSelectorParentIfActive();
  }

  private toggleSpaceCheckOnFocusedEntry(ev: KeyboardEvent): boolean {
    const activeRow = document.activeElement instanceof HTMLElement
      ? document.activeElement.closest<HTMLElement>(".ds-entry-row, .ds-grid-card")
      : null;
    const targetKey = activeRow?.dataset.entryKey || this.focusedEntryKey || (this.selectedRef ? `${this.selectedRef.kind}:${this.selectedRef.item.id}` : "");
    if (!targetKey) return false;
    const ordered = this.collectOrderedVisibleEntries();
    const matched = ordered.find((item) => item.key === targetKey);
    if (!matched || !matched.selectable) return false;
    ev.preventDefault();
    const nextChecked = !this.checkedFileIds.has(matched.id);
    if (nextChecked) this.checkedFileIds.add(matched.id);
    else this.checkedFileIds.delete(matched.id);
    this.lastSelectionAnchorKey = matched.key;
    this.syncCheckedStateToDomInPlace();
    return true;
  }

  private handleDeleteHotkeyBySection(ev: KeyboardEvent): void {
    if (this.activeSection === "trash") {
      if (this.checkedFileIds.size > 0) {
        ev.preventDefault();
        this.confirmBulkPurgeChecked();
      } else if (this.selectedRef) {
        ev.preventDefault();
        this.triggerHotkeyPurgeSelectedInTrash();
      }
      return;
    }
    if (this.checkedFileIds.size > 0) {
      ev.preventDefault();
      this.confirmBulkDeleteChecked();
    } else if (this.selectedRef) {
      ev.preventDefault();
      this.triggerHotkeyDeleteSelected();
    }
  }

  private canMutateDeleteOrMoveRef(ref: SelectedItemRef): boolean {
    if (ref.item.rootFolderType === "archive_root") return false;
    if (!ref.item.capabilities?.canDeleteContent) return false;
    if (ref.kind === "file" && isFileWriteBlockedByLock(ref.item, this.currentUser?.id ?? "")) {
      return false;
    }
    return true;
  }

  private confirmBulkDeleteChecked(): void {
    const deletableRefs = this.collectCheckedEntryRefs().filter((ref) => this.canMutateDeleteOrMoveRef(ref));
    if (deletableRefs.length === 0) return;
    openConfirmDangerModal(
      t("docspace.actions.bulkDelete"),
      `${t("docspace.actions.bulkDelete")} (${deletableRefs.length})`,
      t("docspace.actions.bulkDelete"),
      () => this.triggerBulkOp("delete")
    );
  }

  private confirmBulkPurgeChecked(): void {
    const count = this.checkedFileIds.size;
    if (count === 0) return;
    const label = trWorkspaceText("docspace.r5.bulkPurge", "批量彻底删除", "Delete Permanently");
    openConfirmDangerModal(
      t("docspace.actions.purgeConfirmTitle"),
      trWorkspaceText(
        "docspace.r5.bulkPurgeConfirmDesc",
        "确认永久删除选中的 {count} 个项目？此操作无法撤销。",
        "Permanently delete {count} selected items? This action cannot be undone.",
        { count }
      ),
      label,
      () => this.triggerBulkOp("purge")
    );
  }

  private triggerHotkeyPurgeSelectedInTrash(): void {
    const sel = this.selectedRef;
    if (!sel) return;
    openConfirmDangerModal(
      t("docspace.actions.purgeConfirmTitle"),
      t("docspace.actions.purgeConfirmDesc", { name: sel.item.title }),
      t("docspace.actions.permanentDelete"),
      async () => {
        await this.api.purgeTrashEntry(sel.kind, sel.item.id);
        this.selectedRef = null;
        await this.refreshPersonalQuotaBytes();
        await this.refreshActiveView();
      }
    );
  }

  private triggerHotkeyRenameSelected(): void {
    const sel = this.selectedRef;
    if (!sel || sel.item.rootFolderType === "archive_root") return;
    if (sel.kind === "file") {
      if (!sel.item.capabilities.canEditExisting || isFileWriteBlockedByLock(sel.item, this.currentUser?.id ?? "")) {
        return;
      }
    } else if (sel.item.folderType.endsWith("_room")) {
      if (!sel.item.capabilities.canManageRoom) return;
    } else if (!sel.item.capabilities.canEditExisting && !sel.item.capabilities.canCreateContent) {
      return;
    }
    openSingleInputModal(t("docspace.contextMenu.rename"), t("docspace.actions.colName"), sel.item.title, "", async (nextName) => {
      if (sel.kind === "file") await this.api.renameFile(sel.item.id, nextName);
      else await this.api.renameFolder(sel.item.id, nextName);
      await this.refreshActiveView();
    });
  }

  private triggerHotkeyDeleteSelected(): void {
    const sel = this.selectedRef;
    if (!sel || sel.item.rootFolderType === "archive_root") return;
    if (sel.kind === "folder" && sel.item.folderType.endsWith("_room")) {
      if (!sel.item.capabilities.canManageRoom) return;
      openConfirmDangerModal(t("docspace.rooms.deleteRoom"), t("docspace.rooms.deleteRoomConfirmDesc", { name: sel.item.title }), t("docspace.rooms.deleteRoom"), async () => {
        await this.api.deleteRoom(sel.item.id);
        this.selectedRef = null;
        await this.refreshActiveView();
      });
      return;
    }
    if (!this.canMutateDeleteOrMoveRef(sel)) return;
    const req = sel.kind === "file" ? this.api.deleteFile(sel.item.id) : this.api.deleteFolder(sel.item.id);
    void req.then(async () => {
      this.selectedRef = null;
      showDocSpaceToast(t("docspace.r18.movedToTrashToast"), false);
      await this.refreshPersonalQuotaBytes();
      await this.refreshActiveView();
    }).catch(notifyRequestError);
  }

  hideToStandaloneEditor(): void {
    if (this.rootEl) this.rootEl.style.display = "none";
    if (this.trayEl) this.trayEl.style.display = "none";
  }

  dispose(): void {
    this.viewLoadSeq += 1;
    this.uploadQueueEpoch += 1;
    this.wsSocket?.dispose();
    this.wsSocket = null;
    this.closeTransientWorkspaceOverlays();
    if (this.unsubscribeLocale) {
      this.unsubscribeLocale();
      this.unsubscribeLocale = null;
    }
    this.unbindWindowSessionListeners();
    if (typeof document !== "undefined") {
      delete document.body.dataset.dsSingleFileEmbed;
    }
    this.resetSearchDebounceState();
    this.clearSocketNudgeTimer();
    this.stopAsyncOperationsPoll();
    this.rootEl?.remove();
    this.trayEl?.remove();
    this.rootEl = null;
    this.trayEl = null;
  }

  private unbindWindowSessionListeners(): void {
    if (typeof window === "undefined") return;
    if (this.sdkOauthListener) {
      window.removeEventListener("docspace:sdk-oauth-token", this.sdkOauthListener);
      this.sdkOauthListener = null;
    }
    if (this.sdkOauthClearListener) {
      window.removeEventListener("docspace:sdk-oauth-clear", this.sdkOauthClearListener);
      this.sdkOauthClearListener = null;
    }
    if (this.themeChangedListener) {
      window.removeEventListener("docspace:theme-changed", this.themeChangedListener);
      this.themeChangedListener = null;
    }
    if (this.storageSyncListener) {
      window.removeEventListener("storage", this.storageSyncListener);
      this.storageSyncListener = null;
    }
    if (this.popstateListener) {
      window.removeEventListener("popstate", this.popstateListener);
      this.popstateListener = null;
    }
  }

  getApiClient(): DocSpaceApiClient {
    return this.api;
  }

  async openFileByIdFromSdk(fileId: string, modeHint?: string): Promise<EditorOpenConfig & void> {
    const cleanMode = (modeHint ?? "").trim().toLowerCase();
    const forceReadOnly =
      cleanMode === "view" ||
      cleanMode === "viewer" ||
      this.sdkMode === "viewer" ||
      this.sdkMode === "public-room";
    const openedCfg = await this.openDirectFileById(fileId, "", forceReadOnly, {
      rethrowError: true,
      modeHint: cleanMode
    });
    return openedCfg as EditorOpenConfig & void;
  }

  async applySdkConfigPatch(patch: Record<string, unknown>): Promise<void> {
    if (patch.viewMode === "grid" || patch.viewMode === "list") {
      this.isGridView = patch.viewMode === "grid";
      if (!this.isNonFileSection()) this.rerenderPreservingScroll();
    }
    if (typeof patch.folderId === "string") {
      await this.applySdkFolderSwitchFromConfig(patch.folderId);
    }
  }

  private async applySdkFolderSwitchFromConfig(rawFolderId: string): Promise<void> {
    if (SDK_FORBID_FOLDER_SWITCH_MODES.has(this.sdkMode)) {
      throw new Error(`Switching folderId via setConfig is forbidden in "${this.sdkMode}" SDK mode`);
    }
    const targetFolderId = rawFolderId.trim();
    const isLockedRootSession = this.sdkMode === "public-room" || Boolean(this.externalLinkRootFolderId);
    if (isLockedRootSession) {
      if (!targetFolderId) {
        throw new Error("Clearing folderId to top-level section is forbidden in locked root session");
      }
      if (this.externalLinkRootFolderId && targetFolderId !== this.externalLinkRootFolderId) {
        const probeListing = await this.api.listFolder(targetFolderId);
        if (this.isListingOutsideExternalLinkRoot(probeListing)) {
          throw new Error("Target folderId is outside locked root folder boundary");
        }
      }
    }
    this.applyFolderNavigationStateReset(targetFolderId);
    await this.refreshActiveView();
  }

  private syncSdkFolderRouteToUrl(targetFolderId: string): void {
    if (typeof window === "undefined" || !this.sdkMode) return;
    const nextUrl = new URL(window.location.href);
    const prevFolderId = (nextUrl.searchParams.get("folderId") ?? "").trim();
    const isBoundedSdk =
      this.sdkMode === "public-room" ||
      this.sdkMode === "uploader" ||
      this.sdkMode === "file-selector" ||
      this.sdkMode === "personal";
    if (isBoundedSdk && prevFolderId && !nextUrl.searchParams.get("rootFolderId") && targetFolderId && targetFolderId !== prevFolderId) {
      nextUrl.searchParams.set("rootFolderId", prevFolderId);
    }
    if (targetFolderId) nextUrl.searchParams.set("folderId", targetFolderId);
    else nextUrl.searchParams.delete("folderId");
    const nextHref = nextUrl.toString();
    if (nextHref !== window.location.href) {
      window.history?.replaceState?.({}, "", nextHref);
    }
  }

  private applyUrlThemeAndViewParams(params: URLSearchParams): void {
    const explicitTheme = normalizeThemeMode(params.get("theme"));
    if (explicitTheme) {
      applyWorkspaceTheme(explicitTheme, { lockForSession: true });
    } else if (!this.sdkMode) {
      lockExplicitSessionTheme(false);
    }
    const rawView = (params.get("viewMode") ?? params.get("view") ?? "").trim().toLowerCase();
    if (rawView === "grid" || rawView === "list") {
      this.isGridView = rawView === "grid";
    }
  }

  private async bootAndRoute(banner = ""): Promise<void> {
    if (!this.rootEl || typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    this.sdkMode = (params.get("sdkMode") as DocSpaceEmbedMode | null) ?? "";
    this.sdkFrameId = params.get("frameId") ?? "";
    this.applyUrlThemeAndViewParams(params);
    const inviteTok = params.get("invite") ?? "";
    const linkTok = params.get("linkToken") ?? "";
    if (linkTok) this.api.setExternalLinkCredentials(linkTok);

    const { bootstrap, me } = await this.api.probeBootstrapAndMe();
    if (!this.rootEl || typeof window === "undefined") return;
    this.applyBootstrapBranding(bootstrap);
    if (linkTok && !inviteTok) {
      if (me) this.currentUser = me;
      await this.tryOpenExternalSharedView(bootstrap, params.get("folderId") ?? "", params.get("fileId") ?? "");
      return;
    }
    if (!me || inviteTok) {
      renderAuthGatewayView(this.rootEl, this.api, bootstrap, inviteTok, false, {
        onAuthenticated: (user, notice) => {
          this.currentUser = user;
          if (notice) openReadonlyCopyModal(t("docspace.profileMenu.aboutTitle"), t("docspace.inspector.tabInfo"), notice);
          void this.routeAuthenticatedSession(user);
        },
        onExternalLinkUnlocked: () => void this.bootAndRoute()
      }, banner);
      return;
    }
    await this.routeAuthenticatedSession(me);
  }

  private applyBootstrapBranding(bootstrap: BootstrapStatus): void {
    this.portalTitle = (bootstrap.portalTitle ?? "").trim();
    this.brandName = bootstrap.brandName || "";
    if (bootstrap.timezoneName) setUiPortalTimezone(bootstrap.timezoneName);
    if (typeof bootstrap.allowExternalShare === "boolean") this.allowExternalShare = bootstrap.allowExternalShare;
    if (typeof bootstrap.allowMemberInvitations === "boolean") this.allowMemberInvitations = bootstrap.allowMemberInvitations;
    setSdkCspAllowedOrigins(bootstrap.cspAllowedOrigins ?? []);
    this.syncSharePolicySnapshot();
    this.syncDocumentTitle();
  }

  private isSingleFileSdkMode(): boolean {
    if (this.sdkMode === "editor" || this.sdkMode === "viewer") return true;
    if (this.sdkMode === "forms" && typeof window !== "undefined") {
      return Boolean(new URLSearchParams(window.location.search).get("fileId"));
    }
    return false;
  }

  private syncSingleFileEmbedDomFlags(): void {
    if (typeof document === "undefined") return;
    if (this.isSingleFileSdkMode()) {
      document.body.dataset.dsSingleFileEmbed = "true";
    } else {
      delete document.body.dataset.dsSingleFileEmbed;
    }
  }

  private syncSharePolicySnapshot(): void {
    setPortalSharePolicyCache({
      allowExternalShare: this.allowExternalShare,
      allowMemberInvitations: this.allowMemberInvitations,
      canManagePortal: Boolean(this.currentUser?.capabilities.canManagePortal),
      currentUserId: this.currentUser?.id ?? ""
    });
  }

  private async routeAuthenticatedSession(user: UserProfile): Promise<void> {
    if (!this.rootEl || typeof window === "undefined") return;
    this.currentUser = user;
    this.hasBootedSession = true;
    this.externalLinkRootFolderId = "";
    this.hasAutoOpenedExternalFile = false;
    this.externalFileLandingInfo = null;
    this.syncSingleFileEmbedDomFlags();
    void syncThemeFromServerPreferences(this.api);
    const params = new URLSearchParams(window.location.search);
    const roomInviteTok = params.get("roomInvite") ?? "";
    if (roomInviteTok) {
      await this.acceptRoomInviteAndCleanUrl(roomInviteTok);
      if (!this.rootEl || typeof window === "undefined") return;
    }
    const directFolderId = params.get("folderId") ?? "";
    const directFileId = params.get("fileId") ?? "";
    if (directFileId && !this.sdkMode) {
      this.stripOneShotFileIdFromUrl();
    }
    this.applySdkPresetInitialSection(user, directFolderId, Boolean(roomInviteTok));
    this.startWorkspaceSocket();
    if (directFileId && this.isSingleFileSdkMode()) {
      this.renderSingleFileEmbedLoadingStage();
      await this.openDirectFileById(directFileId, directFolderId, this.sdkMode === "viewer" || this.sdkMode === "public-room");
      return;
    }
    await this.refreshActiveView();
    if (directFileId) {
      await this.openDirectFileById(directFileId, directFolderId, this.sdkMode === "viewer" || this.sdkMode === "public-room");
    }
  }

  private renderSingleFileEmbedLoadingStage(errorText = ""): void {
    if (!this.rootEl) return;
    this.rootEl.innerHTML = "";
    this.rootEl.style.display = "flex";
    const shell = Object.assign(document.createElement("div"), { className: "ds-ext-landing-shell" });
    const card = Object.assign(document.createElement("div"), {
      className: errorText ? "ds-panel-section ds-ext-landing-card" : "ds-stage-loading"
    });
    card.textContent = errorText || t("docspace.admin.loadingSectionHint");
    shell.appendChild(card);
    this.rootEl.appendChild(shell);
  }

  private stripOneShotFileIdFromUrl(): void {
    const cleanUrl = new URL(window.location.href);
    cleanUrl.searchParams.delete("fileId");
    cleanUrl.searchParams.delete("folderId");
    window.history.replaceState({}, "", cleanUrl.toString());
  }

  private applySdkPresetInitialSection(user: UserProfile, directFolderId: string, hasRoomInvite: boolean): void {
    if (this.sdkMode === "system") {
      this.secondaryMode = user.capabilities.canManagePortal ? "settings" : null;
      this.activeSection = "settings";
      this.activeSubTab = "customization";
      return;
    }
    if (this.sdkMode === "public-room") {
      this.activeSection = "rooms";
      if (directFolderId) {
        this.activeFolderId = directFolderId;
        this.externalLinkRootFolderId = directFolderId;
      }
      return;
    }
    if (this.sdkMode === "room-selector") {
      this.activeSection = "rooms";
      this.activeFolderId = "";
      return;
    }
    if (this.sdkMode === "personal" || this.sdkMode === "file-selector" || this.sdkMode === "uploader") {
      this.activeSection = user.capabilities.hasPersonalSpace ? "my" : "rooms";
      if (directFolderId) this.activeFolderId = directFolderId;
      return;
    }
    if (this.sdkMode === "forms") {
      this.activeSection = "forms";
      if (directFolderId) this.activeFolderId = directFolderId;
      return;
    }
    this.applyStandardBrowserInitialSection(user, directFolderId, hasRoomInvite);
  }

  private applyStandardBrowserInitialSection(user: UserProfile, directFolderId: string, hasRoomInvite: boolean): void {
    const rawUrlSec = typeof window !== "undefined"
      ? ((new URLSearchParams(window.location.search).get("section") ?? "").trim() as WorkspaceSectionId)
      : ("" as WorkspaceSectionId);
    const hasValidUrlSec = VALID_WORKSPACE_SECTIONS.has(rawUrlSec);
    if (hasValidUrlSec && !hasRoomInvite) {
      const resolvedSec = !user.capabilities.hasPersonalSpace && (rawUrlSec === "overview" || rawUrlSec === "my")
        ? "rooms"
        : rawUrlSec;
      this.activeSection = resolvedSec;
      if (resolvedSec === "accounts" || resolvedSec === "settings" || resolvedSec === "devtools") {
        this.secondaryMode = resolvedSec;
      } else {
        this.secondaryMode = null;
        this.lastMainSection = resolvedSec;
      }
    }
    if (directFolderId && !hasRoomInvite) {
      if (!hasValidUrlSec) {
        this.activeSection = user.capabilities.hasPersonalSpace ? "my" : "rooms";
      }
      this.activeFolderId = directFolderId;
      this.pendingDeepLinkSectionAlign = true;
    } else if (this.activeSection === "overview" && !user.capabilities.hasPersonalSpace) {
      this.activeSection = "rooms";
    }
  }

  private buildDirectFileStub(fileId: string, forceReadOnly: boolean): FileEntry {
    return {
      id: fileId,
      folderId: "",
      rootFolderType: this.sdkMode === "forms" ? "forms_root" : "user_root",
      rootRoomType: this.sdkMode === "forms" ? "filling_forms_room" : undefined,
      ownerId: "",
      title: fileId,
      ext: "",
      mimeType: "",
      componentKind: "writer",
      currentVersion: 1,
      versionGroup: 1,
      sizeBytes: 0,
      blobSha256: "",
      isFavorite: false,
      isTemplate: false,
      effectiveRole: "read",
      capabilities: {
        canRead: true,
        canDownload: true,
        canCreateContent: false,
        canEditExisting: !forceReadOnly,
        canFillForms: this.sdkMode === "forms",
        canReview: false,
        canComment: false,
        canCustomFilter: false,
        canDeleteContent: false,
        canManageAcl: false,
        canManageRoom: false
      },
      createdAt: "",
      updatedAt: ""
    };
  }

  private synthesizeFileEntryFromOpenConfig(fileId: string, cfg: EditorOpenConfig, forceReadOnly: boolean): FileEntry {
    const isReadOnlyMode = forceReadOnly || cfg.mode === "view";
    const stub = this.buildDirectFileStub(fileId, isReadOnlyMode);
    return {
      ...stub,
      folderId: cfg.folderId ?? "",
      title: cfg.title || fileId,
      ext: cfg.ext ?? "",
      mimeType: cfg.mimeType ?? "",
      componentKind: cfg.componentKind,
      currentVersion: cfg.currentVersion || 1,
      versionGroup: cfg.versionGroup || 1,
      sizeBytes: cfg.sizeBytes ?? 0,
      isLocked: cfg.isLocked,
      lockedBy: cfg.lockedBy,
      updatedAt: cfg.updatedAt ?? "",
      capabilities: {
        ...stub.capabilities,
        canRead: true,
        canDownload: Boolean(cfg.permissions.download),
        canCreateContent: Boolean(cfg.canCreateInFolder),
        canEditExisting: Boolean(cfg.permissions.edit) && !isReadOnlyMode,
        canFillForms: Boolean(cfg.permissions.fillForms),
        canReview: Boolean(cfg.permissions.review),
        canComment: Boolean(cfg.permissions.comment),
        canCustomFilter: Boolean(cfg.permissions.modifyFilter)
      }
    };
  }

  private async hydrateDirectFileParentContext(fileId: string, hintFolderId: string): Promise<FileEntry | null> {
    if (!hintFolderId) return null;
    const folderListing = await this.api.listFolder(hintFolderId).catch(() => null);
    if (!folderListing?.currentFolder) return null;
    if (this.isSingleFileSdkMode()) {
      return folderListing.files.find((item) => item.id === fileId) ?? null;
    }
    const cur = folderListing.currentFolder;
    if (cur.rootRoomType === "ai_room" || cur.rootFolderType === "ai_agents_root" || cur.folderType.startsWith("ai_")) {
      this.activeSection = "aiagents";
      this.activeFolderId = cur.id;
    } else if (cur.rootRoomType === "filling_forms_room" || cur.rootFolderType === "forms_root") {
      this.activeSection = "forms";
      this.activeFolderId = cur.id;
    } else if (cur.rootFolderType === "archive_root") {
      this.activeSection = "archive";
      this.activeFolderId = cur.id;
    } else if (cur.rootFolderType === "virtual_rooms_root" || Boolean(cur.rootRoomId) || cur.folderType.endsWith("_room")) {
      this.activeSection = "rooms";
      this.activeFolderId = cur.id;
    } else {
      this.activeSection = "my";
      this.activeFolderId = cur.folderType === "user_root" ? "" : cur.id;
    }
    this.currentListing = folderListing;
    this.renderThreeColumnWorkspace();
    return folderListing.files.find((item) => item.id === fileId) ?? null;
  }

  private async openDirectFileById(
    fileId: string,
    hintFolderId = "",
    forceReadOnly = false,
    options?: { rethrowError?: boolean; modeHint?: string }
  ): Promise<EditorOpenConfig | null> {
    const effectiveReadOnly = forceReadOnly || this.sdkMode === "viewer" || this.sdkMode === "public-room";
    const modeHint = options?.modeHint ?? (effectiveReadOnly ? "view" : "");
    try {
      const fileStub = this.buildDirectFileStub(fileId, effectiveReadOnly);
      if (this.sdkMode === "forms") {
        return await this.openDirectFormsFile(fileStub, effectiveReadOnly, modeHint);
      }
      const cfg = applySdkModeSessionConstraints(await this.api.openEditorSession(fileId), this.sdkMode, modeHint);
      const resolvedFolderId = cfg.folderId || hintFolderId;
      const realEntry = await this.hydrateDirectFileParentContext(fileId, resolvedFolderId);
      const targetEntry = realEntry
        ? this.applySessionCapsToRealEntry(realEntry, cfg, effectiveReadOnly)
        : this.synthesizeFileEntryFromOpenConfig(fileId, cfg, effectiveReadOnly);
      if (!targetEntry.folderId && resolvedFolderId) targetEntry.folderId = resolvedFolderId;
      if (isNonOfficePreviewFile(targetEntry)) {
        await this.openMediaPreviewForEntry(targetEntry, effectiveReadOnly || cfg.mode === "view" || !cfg.permissions.edit, !cfg.permissions.download, cfg.watermarkText);
        return cfg;
      }
      return await this.launchWithFormIsolationIfNeeded(targetEntry, cfg);
    } catch (err: unknown) {
      if (this.isSingleFileSdkMode()) {
        const msg = err instanceof Error ? err.message : t("docspace.admin.operationFailed");
        this.renderSingleFileEmbedLoadingStage(msg);
      }
      notifyRequestError(err);
      if (options?.rethrowError) throw err;
      return null;
    }
  }

  private applySessionCapsToRealEntry(entry: FileEntry, cfg: EditorOpenConfig, forceReadOnly: boolean): FileEntry {
    const isReadOnlyMode = forceReadOnly || cfg.mode === "view" || !cfg.permissions.edit;
    return {
      ...entry,
      capabilities: {
        ...entry.capabilities,
        canEditExisting: entry.capabilities.canEditExisting && !isReadOnlyMode,
        canFillForms: Boolean(cfg.permissions.fillForms),
        canReview: Boolean(cfg.permissions.review)
      }
    };
  }

  private async openDirectFormsFile(
    fileStub: FileEntry,
    forceReadOnly: boolean,
    modeHint: string
  ): Promise<EditorOpenConfig | null> {
    const credReady = await this.prepareShareLinkCredentialsIfNeeded(fileStub, false);
    if (!credReady) return null;
    return this.executeOpenFileWithRetryOnPassword(fileStub, false, forceReadOnly, modeHint);
  }

  private async acceptRoomInviteAndCleanUrl(token: string): Promise<void> {
    try {
      const grant = await this.api.request<{ entryId?: string }>("POST", "/api/v1/room-invites/accept", { token });
      if (grant?.entryId) {
        this.activeSection = "rooms";
        this.activeFolderId = grant.entryId;
      }
    } catch (inviteErr: unknown) {
      notifyRequestError(inviteErr);
    } finally {
      const cleanUrl = new URL(window.location.href);
      cleanUrl.searchParams.delete("roomInvite");
      window.history.replaceState({}, "", cleanUrl.toString());
    }
  }

  private async tryOpenExternalSharedView(bootstrap: BootstrapStatus, folderId: string, fileId: string): Promise<void> {
    if (!this.rootEl) return;
    if (!fileId && !folderId) {
      const missingMsg = getLocale() === "en-US" ? "Shared link is missing target resource ID." : "共享链接缺少目标资源标识";
      this.renderExternalLinkUnavailableView(bootstrap, missingMsg);
      return;
    }
    try {
      if (fileId) {
        const forceView = this.sdkMode === "viewer" || this.sdkMode === "public-room";
        const cfg = await this.api.openEditorSession(fileId);
        if (forceView) {
          cfg.mode = "view";
          cfg.permissions = { ...cfg.permissions, edit: false };
        }
        const sharedFile = this.synthesizeFileEntryFromOpenConfig(fileId, cfg, forceView);
        this.externalFileLandingInfo = { file: sharedFile, bootstrap };
        this.hasAutoOpenedExternalFile = true;
        if (isNonOfficePreviewFile(sharedFile)) {
          this.renderExternalFileLandingView(sharedFile, bootstrap);
          await this.openMediaPreviewForEntry(sharedFile, !sharedFile.capabilities.canEditExisting, !cfg.permissions.download, cfg.watermarkText);
          return;
        }
        await this.launchWithFormIsolationIfNeeded(sharedFile, cfg);
        return;
      }
      const urlParams = new URLSearchParams(window.location.search);
      const rootFolderId = urlParams.get("rootFolderId") || folderId;
      const subFolderId = urlParams.get("subFolderId") || folderId;
      this.hasBootedSession = true;
      this.externalLinkRootFolderId = rootFolderId;
      this.activeSection = "share";
      this.activeFolderId = subFolderId;
      this.startWorkspaceSocket();
      await this.refreshActiveView();
    } catch (err: unknown) {
      this.handleExternalLinkOpenError(bootstrap, folderId, fileId, err);
    }
  }

  private async requestFormOpenSession(
    fileId: string
  ): Promise<{ isSubmitOnly?: boolean; file?: FileEntry; draftFile?: FileEntry }> {
    try {
      return await this.api.request<{ isSubmitOnly?: boolean; file?: FileEntry; draftFile?: FileEntry }>(
        "POST",
        `/api/v1/forms/${encodeURIComponent(fileId)}/open`
      );
    } catch (err: unknown) {
      if (err instanceof DocSpaceApiError && !this.isSharePasswordRequiredError(err) && err.statusCode === 403) {
        throw new DocSpaceApiError(403, err.errorCode || "FORM_NOT_STARTED", t("docspace.r9.formNotStartedError"));
      }
      throw err;
    }
  }

  private async launchWithFormIsolationIfNeeded(baseFile: FileEntry, baseCfg: EditorOpenConfig): Promise<EditorOpenConfig> {
    const shouldIsolateForm =
      this.sdkMode === "forms" ||
      Boolean(baseCfg.permissions.fillForms && !baseCfg.permissions.edit && !baseFile.capabilities?.canManageRoom);
    if (!shouldIsolateForm) {
      await this.launchFileInHost(baseFile, baseCfg);
      return baseCfg;
    }
    const formOpen = await this.requestFormOpenSession(baseFile.id);
    const resolvedFormFile = formOpen?.draftFile ?? formOpen?.file;
    if (resolvedFormFile) {
      const rawTargetCfg = resolvedFormFile.id === baseFile.id ? baseCfg : await this.api.openEditorSession(resolvedFormFile.id);
      const targetCfg = applySdkModeSessionConstraints(rawTargetCfg, this.sdkMode);
      if (formOpen.isSubmitOnly) targetCfg.isSubmitOnly = true;
      const isolatedDraft: FileEntry = { ...resolvedFormFile, formTemplateFileId: baseFile.id };
      await this.launchFileInHost(isolatedDraft, targetCfg);
      return targetCfg;
    }
    const clampedBaseCfg = applySdkModeSessionConstraints(baseCfg, this.sdkMode);
    clampedBaseCfg.isSubmitOnly = Boolean(formOpen?.isSubmitOnly ?? true);
    await this.launchFileInHost({ ...baseFile, formTemplateFileId: baseFile.id }, clampedBaseCfg);
    return clampedBaseCfg;
  }

  private handleExternalLinkOpenError(bootstrap: BootstrapStatus, folderId: string, fileId: string, err: unknown): void {
    if (!this.rootEl) return;
    const errorCode = err instanceof DocSpaceApiError ? err.errorCode : "";
    const status = err instanceof DocSpaceApiError ? err.statusCode : 0;
    const msg = err instanceof Error ? err.message : (getLocale() === "en-US" ? "Shared link unavailable" : "共享链接不可用");
    const lowerMsg = msg.toLowerCase();
    const isPasswordNeeded = errorCode === "LINK_PASSWORD_REQUIRED" || lowerMsg.includes("password verification required");
    const isInternalAuthNeeded = errorCode === "LINK_INTERNAL_AUTH_REQUIRED" || status === 401 || lowerMsg.includes("internal link requires");

    if (isPasswordNeeded || isInternalAuthNeeded) {
      const internalNotice = getLocale() === "en-US"
        ? "This shared link requires an internal member account. Please sign in first."
        : "该共享链接仅限内部成员访问，请先登录组织账号。";
      renderAuthGatewayView(this.rootEl, this.api, bootstrap, "", isPasswordNeeded, {
        onAuthenticated: (user) => {
          this.currentUser = user;
          void this.tryOpenExternalSharedView(bootstrap, folderId, fileId);
        },
        onExternalLinkUnlocked: () => void this.tryOpenExternalSharedView(bootstrap, folderId, fileId)
      }, isPasswordNeeded ? "" : internalNotice);
      return;
    }
    this.renderExternalLinkUnavailableView(bootstrap, msg);
  }

  private renderExternalLinkUnavailableView(bootstrap: BootstrapStatus, reasonText: string): void {
    if (!this.rootEl) return;
    this.rootEl.innerHTML = "";
    const isEn = getLocale() === "en-US";
    const wrap = Object.assign(document.createElement("div"), { className: "ds-ext-landing-shell" });
    const card = Object.assign(document.createElement("div"), { className: "ds-panel-section ds-ext-landing-card" });
    const title = Object.assign(document.createElement("h3"), {
      textContent: isEn ? "Shared Link Unavailable or Access Denied" : "共享链接已失效或暂无访问权限"
    });
    const desc = Object.assign(document.createElement("p"), { className: "ds-acl-sub", textContent: reasonText });
    const loginBtn = this.makeBtn(isEn ? "Sign in to Workspace" : "前往登录空间", "ds-btn-primary", () => {
      this.exitExternalSharedLinkToPortal(bootstrap);
    });
    card.append(createEmptyStateGraphic(), title, desc, loginBtn);
    wrap.appendChild(card);
    this.rootEl.appendChild(wrap);
  }

  private renderExternalFileLandingView(file: FileEntry, bootstrap: BootstrapStatus): void {
    if (!this.rootEl) return;
    this.rootEl.innerHTML = "";
    if (typeof document !== "undefined") {
      document.title = (bootstrap.portalTitle ?? "").trim() || this.portalTitle || t("docspace.brand.defaultPortalTitle");
    }
    const wrap = Object.assign(document.createElement("div"), { className: "ds-ext-landing-shell" });
    const card = Object.assign(document.createElement("div"), { className: "ds-panel-section ds-ext-landing-card" });
    const title = Object.assign(document.createElement("h3"), { textContent: file.title });
    const sub = Object.assign(document.createElement("p"), {
      className: "ds-acl-sub",
      textContent: t("docspace.r18.extLandingClosedDesc")
    });
    const actions = Object.assign(document.createElement("div"), { className: "ds-empty-actions" });
    const reopenBtn = this.makeBtn(t("docspace.r18.extLandingReopenBtn"), "ds-btn-primary", () => {
      void this.tryOpenExternalSharedView(bootstrap, "", file.id);
    });
    const portalLabel = this.currentUser
      ? t("docspace.r18.extLandingEnterSpaceBtn")
      : t("docspace.r18.extLandingSignInBtn");
    const portalBtn = this.makeBtn(portalLabel, "ds-btn-secondary", () => this.exitExternalSharedLinkToPortal(bootstrap));
    actions.append(reopenBtn, portalBtn);
    card.append(createFileVisualBadge(file.componentKind, "lg", file.ext || file.title), title, sub, actions);
    wrap.appendChild(card);
    this.rootEl.appendChild(wrap);
  }

  private exitExternalSharedLinkToPortal(_bootstrap: BootstrapStatus): void {
    this.wsSocket?.dispose();
    this.api.clearExternalLinkCredentials();
    this.externalLinkRootFolderId = "";
    this.externalFileLandingInfo = null;
    this.hasAutoOpenedExternalFile = false;
    const cleanUrl = new URL(window.location.href);
    cleanUrl.searchParams.delete("linkToken");
    cleanUrl.searchParams.delete("fileId");
    cleanUrl.searchParams.delete("folderId");
    cleanUrl.searchParams.delete("rootFolderId");
    cleanUrl.searchParams.delete("subFolderId");
    window.history.replaceState({}, "", cleanUrl.toString());
    void this.bootAndRoute();
  }

  private isAnonymousExternalLinkSession(): boolean {
    return !this.currentUser && Boolean(this.api.getExternalLinkCredentials().linkToken);
  }

  private startWorkspaceSocket(): void {
    this.wsSocket?.dispose();
    this.wsSocket = new DocSpaceWorkspaceSocket(
      () => {
        const extCreds = this.api.getExternalLinkCredentials();
        return {
          accessToken: this.api.getAccessToken(),
          linkToken: extCreds.linkToken,
          linkPasswordToken: extCreds.linkPasswordToken
        };
      },
      () => void this.handleWorkspaceSocketNudge(),
      () => this.handleSessionExpired(t("docspace.auth.sessionRevokedNotice"))
    );
    this.wsSocket.connect();
  }

  private shouldUseGentleStageRefresh(): boolean {
    if (this.isSearchComposing || this.isVdrReorderMode) return true;
    if (typeof document === "undefined") return false;
    if (document.querySelector(".ds-modal, .ds-modal-backdrop")) return true;
    if (this.rootEl?.querySelector('.ds-inspector[data-has-dirty-draft="1"]') || document.querySelector('.ds-inspector[data-has-dirty-draft="1"]')) {
      return true;
    }
    const activeEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!activeEl) return false;
    if (activeEl.classList.contains("ds-search-input")) return true;
    if (activeEl.closest(".ds-modal, .ds-inspector, #ds-ai-chat-drawer")) return true;
    const tag = activeEl.tagName;
    return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || activeEl.isContentEditable;
  }

  private clearSocketNudgeTimer(): void {
    if (this.socketNudgeTimerId !== null && typeof window !== "undefined") {
      window.clearTimeout(this.socketNudgeTimerId);
      this.socketNudgeTimerId = null;
    }
    this.hasQueuedSocketNudge = false;
  }

  private handleWorkspaceSocketNudge(): void {
    if (!this.rootEl || this.rootEl.style.display === "none") return;
    if (this.isNonFileSection() || this.isVdrReorderMode) return;
    if (this.isSocketRefreshInFlight) {
      this.hasQueuedSocketNudge = true;
      return;
    }
    if (this.socketNudgeTimerId !== null) return;
    if (typeof window === "undefined") {
      void this.flushWorkspaceSocketNudgeNow();
      return;
    }
    this.socketNudgeTimerId = window.setTimeout(() => {
      this.socketNudgeTimerId = null;
      void this.flushWorkspaceSocketNudgeNow();
    }, SOCKET_NUDGE_COALESCE_MS);
  }

  private async flushWorkspaceSocketNudgeNow(): Promise<void> {
    if (this.isSocketRefreshInFlight) {
      this.hasQueuedSocketNudge = true;
      return;
    }
    if (!this.rootEl || this.rootEl.style.display === "none") return;
    if (this.isNonFileSection() || this.isVdrReorderMode) return;
    this.isSocketRefreshInFlight = true;
    this.hasQueuedSocketNudge = false;
    try {
      if (this.shouldUseGentleStageRefresh()) {
        await this.gentleRefreshEntriesStageOnly();
      } else {
        const prevScroll = this.rootEl.querySelector<HTMLElement>(".ds-entries-container")?.scrollTop ?? 0;
        await this.refreshActiveView();
        const nextStage = this.rootEl.querySelector<HTMLElement>(".ds-entries-container");
        if (nextStage && prevScroll > 0) nextStage.scrollTop = prevScroll;
      }
    } finally {
      this.isSocketRefreshInFlight = false;
      if (this.hasQueuedSocketNudge) {
        this.hasQueuedSocketNudge = false;
        this.handleWorkspaceSocketNudge();
      }
    }
  }

  private async gentleRefreshEntriesStageOnly(): Promise<void> {
    if (!this.rootEl) return;
    const reqSeq = ++this.viewLoadSeq;
    const expectedSection = this.activeSection;
    const expectedSubTab = this.activeSubTab;
    const expectedFolderId = this.activeFolderId;
    try {
      const result = await this.loadCurrentSectionData(reqSeq);
      if (!result.applied || !this.isViewLoadCurrent(reqSeq, expectedSection, expectedSubTab, expectedFolderId, result.govRedirected)) {
        return;
      }
      this.syncSelectedRefSnapshot();
      this.syncCheckedIdsSnapshot();
      const stageBody = this.rootEl.querySelector<HTMLElement>(".ds-entries-container");
      if (!stageBody) return;
      const prevScrollTop = stageBody.scrollTop;
      this.renderDirectoryEntriesInto(stageBody);
      stageBody.scrollTop = prevScrollTop;
    } catch (nudgeErr: unknown) {
      if (nudgeErr instanceof Error && nudgeErr.message.length < 0) return;
    }
  }

  private stopAsyncOperationsPoll(): void {
    if (this.asyncPollTimerId !== null && typeof window !== "undefined") {
      window.clearTimeout(this.asyncPollTimerId);
      this.asyncPollTimerId = null;
    }
  }

  private closeTransientWorkspaceOverlays(): void {
    if (typeof document === "undefined") return;
    closeWorkspaceAiChatDrawer();
    closeActiveContextMenu();
    closeActiveMediaPreviewModal();
    closePluginModalsIfDisabled([]);
    document.querySelectorAll<HTMLElement>(".ds-modal-backdrop").forEach((backdrop) => {
      const closeHook = (backdrop as HTMLElement & { __dsRequestClose?: () => void }).__dsRequestClose;
      if (typeof closeHook === "function") closeHook();
      else backdrop.remove();
    });
  }

  private clearSessionCollectionsAndFlags(): void {
    this.mountedPlugins = [];
    this.mountedStorages = [];
    this.currentUser = null;
    this.hasBootedSession = false;
    this.personalUsedBytes = 0;
    this.activeSection = "overview";
    this.lastMainSection = "overview";
    this.activeSubTab = "";
    this.secondaryMode = null;
    this.activeFolderId = "";
    this.isInspectorOpen = false;
    this.selectedRef = null;
    this.checkedFileIds.clear();
    this.lastSelectionAnchorKey = null;
    this.lastShiftRangeKeys.clear();
    this.focusedEntryKey = "";
    this.filterQuery = "";
    this.typeFilter = "all";
    this.currentListing = { breadcrumbs: [], folders: [], files: [] };
    this.deepSearchListing = null;
    this.roomGroups = [];
    this.activeRoomGroupId = "";
    this.activeRoomTag = "";
    this.roomTagsMap = {};
    this.allRoomTags = [];
    this.readFileIds.clear();
    this.vdrIndexMap.clear();
    this.isVdrReorderMode = false;
    this.vdrReorderSnapshot = null;
    this.activeRoomDenyDownload = false;
    this.activeRoomWatermarkLabel = "";
    this.aiRoomFoldersCache.clear();
  }

  private resetSessionScopedWorkspaceState(): void {
    this.viewLoadSeq += 1;
    this.uploadQueueEpoch += 1;
    this.viewLoadErrorMessage = "";
    this.wsSocket?.dispose();
    this.wsSocket = null;
    this.stopAsyncOperationsPoll();
    this.resetSearchDebounceState();
    this.clearActiveUploadsFromTray();
    this.asyncOps = [];
    this.dismissedOpIds.clear();
    this.notifiedTerminalOpIds.clear();
    this.pendingBulkOpEntryIds.clear();
    this.pendingCreatedRoomByOpId.clear();
    this.lastSubmittedBulkIds = [];
    this.closeTransientWorkspaceOverlays();
    resetSidebarPluginsCache();
    this.clearSessionCollectionsAndFlags();
    this.syncTray();
  }

  private handleSessionExpired(reason = ""): void {
    this.dispatchSessionExpiredWindowEvent();
    this.resetSessionScopedWorkspaceState();
    this.api.setAccessToken("");
    this.syncSharePolicySnapshot();
    this.syncDocumentTitle();
    void this.bootAndRoute(reason);
  }

  invalidateForRelogin(reason: string): void {
    this.handleSessionExpired(reason);
  }

  async reloadBrandingAndSidebar(): Promise<void> {
    const [{ bootstrap, me }, gov] = await Promise.all([
      this.api.probeBootstrapAndMe().catch(() => ({ bootstrap: null, me: this.currentUser })),
      fetchPublicGovernance(),
      this.refreshPluginsStoragesAndPortalFlags()
    ]);
    if (bootstrap) this.applyBootstrapBranding(bootstrap);
    if (me) this.currentUser = me;
    const didFallbackSection = this.applyGovernanceSnapshot(gov);
    if (didFallbackSection) {
      await this.refreshActiveView();
      return;
    }
    this.refreshLeftSidebarInPlaceOrFull();
    const oldToolbar = this.rootEl?.querySelector<HTMLElement>(".ds-toolbar");
    if (oldToolbar && this.sdkMode !== "uploader") {
      oldToolbar.replaceWith(this.buildCenterToolbar());
    }
  }

  private applyGovernanceSnapshot(gov: PortalGovernanceDto): boolean {
    this.governance = gov;
    if (gov.timezoneName) setUiPortalTimezone(gov.timezoneName);
    this.allowMemberInvitations = gov.allowMemberInvitations !== false;
    const extField = (gov as PortalGovernanceDto & { allowExternalShare?: boolean }).allowExternalShare;
    if (typeof extField === "boolean") {
      this.allowExternalShare = extField;
    }
    this.syncSharePolicySnapshot();
    if (gov.aiServicesEnabled === false) {
      closeWorkspaceAiChatDrawer();
      if (this.lastMainSection === "aiagents") {
        this.lastMainSection = "overview";
      }
    }
    return this.enforceGovernanceRouteRestrictions(gov);
  }

  private enforceGovernanceRouteRestrictions(gov: PortalGovernanceDto): boolean {
    const aiBlocked =
      gov.aiServicesEnabled === false &&
      (this.activeSection === "aiagents" || this.activeSubTab.startsWith("agents-"));
    const isAdmin = Boolean(this.currentUser?.capabilities.canManagePortal);
    const devBlocked =
      Boolean(gov.limitDevtoolsToAdmins) &&
      !isAdmin &&
      (this.activeSection === "devtools" || this.secondaryMode === "devtools");
    if (!aiBlocked && !devBlocked) return false;
    if (this.sdkMode === "system") return false;
    this.secondaryMode = null;
    this.activeSubTab = "";
    this.activeFolderId = "";
    this.activeSection = "overview";
    return true;
  }

  private async refreshPluginsStoragesAndPortalFlags(): Promise<void> {
    if (!this.currentUser) {
      this.mountedPlugins = [];
      this.mountedStorages = [];
      closePluginModalsIfDisabled([]);
      return;
    }
    const portalSettingsReq = this.currentUser.capabilities.canManagePortal
      ? this.api.request<{ allowExternalShare?: boolean; allowMemberInvitations?: boolean }>("GET", "/api/v1/portal/settings").catch(() => null)
      : Promise.resolve(null);
    const [plugins, storages, portalSettings] = await Promise.all([
      this.api.request<MountedPluginDto[]>("GET", "/api/v1/plugins").catch(() => []),
      this.api.request<MountedExternalStorageDto[]>("GET", "/api/v1/storages/external").catch(() => []),
      portalSettingsReq
    ]);
    this.mountedPlugins = Array.isArray(plugins) ? plugins : [];
    this.mountedStorages = Array.isArray(storages) ? storages : [];
    if (typeof portalSettings?.allowExternalShare === "boolean") {
      this.allowExternalShare = portalSettings.allowExternalShare;
    }
    if (typeof portalSettings?.allowMemberInvitations === "boolean") {
      this.allowMemberInvitations = portalSettings.allowMemberInvitations;
    }
    this.syncSharePolicySnapshot();
    closePluginModalsIfDisabled(this.mountedPlugins.filter((plg) => plg.isEnabled).map((plg) => plg.id));
  }

  private refreshLeftSidebarInPlaceOrFull(): void {
    if (!this.rootEl) return;
    const oldSidebar = this.rootEl.querySelector<HTMLElement>(".ds-sidebar");
    if (oldSidebar && !this.shouldHideLeftSidebar()) {
      oldSidebar.replaceWith(this.buildLeftSidebar());
    } else {
      this.renderThreeColumnWorkspace();
    }
  }

  private async refreshPersonalQuotaBytes(): Promise<void> {
    if (!this.currentUser?.capabilities.hasPersonalSpace) return;
    const [myInfo, trashInfo] = await Promise.all([
      this.api.querySection("@my").catch(() => null),
      this.api.querySection("@trash").catch(() => null)
    ]);
    const myBytes = myInfo?.currentFolder?.usedBytes ?? 0;
    const trashBytes = sumTrashListingBytes(trashInfo, this.currentUser.id);
    this.personalUsedBytes = myBytes + trashBytes;
    const oldSidebar = this.rootEl?.querySelector<HTMLElement>(".ds-sidebar");
    if (oldSidebar && !this.shouldHideLeftSidebar()) {
      oldSidebar.replaceWith(this.buildLeftSidebar());
    }
  }

  private isViewLoadCurrent(
    reqSeq: number,
    expectedSection: WorkspaceSectionId,
    expectedSubTab: string,
    expectedFolderId: string,
    govRedirected = false
  ): boolean {
    if (reqSeq !== this.viewLoadSeq) return false;
    if (govRedirected) return true;
    return (
      this.activeSection === expectedSection &&
      this.activeSubTab === expectedSubTab &&
      this.activeFolderId === expectedFolderId
    );
  }

  async refreshActiveView(): Promise<void> {
    if (!this.rootEl || typeof document === "undefined") return;
    if (!this.currentUser && !this.api.getExternalLinkCredentials().linkToken) {
      await this.bootAndRoute();
      return;
    }
    const reqSeq = ++this.viewLoadSeq;
    const expectedSection = this.activeSection;
    const expectedSubTab = this.activeSubTab;
    const expectedFolderId = this.activeFolderId;
    this.syncDocumentTitle();
    try {
      const result = await this.loadCurrentSectionData(reqSeq);
      if (!result.applied || !this.isViewLoadCurrent(reqSeq, expectedSection, expectedSubTab, expectedFolderId, result.govRedirected)) {
        return;
      }
      this.viewLoadErrorMessage = "";
      this.syncSelectedRefSnapshot();
      this.syncCheckedIdsSnapshot();
      this.renderThreeColumnWorkspace();
      await this.pollAsyncOperationsOnce();
    } catch (loadErr: unknown) {
      if (!this.isViewLoadCurrent(reqSeq, expectedSection, expectedSubTab, expectedFolderId)) {
        return;
      }
      this.applyStageLoadFailureState(loadErr);
    }
  }

  private applyStageLoadFailureState(loadErr: unknown): void {
    if (!this.rootEl || typeof document === "undefined") return;
    this.currentListing = { breadcrumbs: [], folders: [], files: [] };
    this.deepSearchListing = null;
    this.selectedRef = null;
    this.checkedFileIds.clear();
    this.lastSelectionAnchorKey = null;
    this.vdrIndexMap.clear();
    this.isVdrReorderMode = false;
    this.vdrReorderSnapshot = null;
    this.viewLoadErrorMessage = loadErr instanceof Error && loadErr.message
      ? loadErr.message
      : t("docspace.admin.operationFailed");
    this.renderThreeColumnWorkspace();
  }

  private syncCheckedIdsSnapshot(): void {
    this.pruneInvisibleSelections();
  }

  private pruneInvisibleSelections(): void {
    if (this.isNonFileSection()) {
      this.checkedFileIds.clear();
      this.lastSelectionAnchorKey = null;
      return;
    }
    const visibleEntries = this.collectOrderedVisibleEntries();
    const visibleSelectableIds = new Set<string>();
    const visibleKeys = new Set<string>();
    for (const entry of visibleEntries) {
      visibleKeys.add(entry.key);
      if (entry.selectable) {
        visibleSelectableIds.add(entry.id);
      }
    }
    for (const checkedId of [...this.checkedFileIds]) {
      if (!visibleSelectableIds.has(checkedId)) {
        this.checkedFileIds.delete(checkedId);
      }
    }
    if (this.lastSelectionAnchorKey && !visibleKeys.has(this.lastSelectionAnchorKey)) {
      this.lastSelectionAnchorKey = null;
    }
  }

  private syncSelectedRefSnapshot(): void {
    if (!this.selectedRef || this.isNonFileSection()) return;
    const filesList = this.currentListing?.files ?? [];
    const foldersList = this.currentListing?.folders ?? [];
    if (this.selectedRef.kind === "file") {
      const freshFile = filesList.find((item) => item.id === this.selectedRef?.item.id) ??
        this.deepSearchListing?.files.find((item) => item.id === this.selectedRef?.item.id);
      this.selectedRef = freshFile ? { kind: "file", item: freshFile } : null;
      return;
    }
    const freshFolder = foldersList.find((item) => item.id === this.selectedRef?.item.id) ??
      this.deepSearchListing?.folders.find((item) => item.id === this.selectedRef?.item.id);
    this.selectedRef = freshFolder ? { kind: "folder", item: freshFolder } : null;
  }

  private async loadCurrentSectionData(reqSeq = this.viewLoadSeq): Promise<{ applied: boolean; govRedirected: boolean }> {
    await this.ensureGovernanceAndQuotaHydrated();
    if (reqSeq !== this.viewLoadSeq) return { applied: false, govRedirected: false };
    if (this.isNonFileSection()) return { applied: true, govRedirected: false };
    const secParam = this.resolveSectionQueryParam();
    if (this.activeFolderId) {
      return this.loadActiveFolderDataWithSeq(reqSeq, this.activeFolderId, secParam);
    }
    return this.loadSectionRootDataWithSeq(reqSeq, secParam);
  }

  private isListingOutsideExternalLinkRoot(folderListing: FolderListing): boolean {
    if (!this.externalLinkRootFolderId || !folderListing.currentFolder) return false;
    const cur = folderListing.currentFolder;
    if (cur.id === this.externalLinkRootFolderId) return false;
    if (folderListing.breadcrumbs.length > 0) {
      return !folderListing.breadcrumbs.some((crumb) => crumb.id === this.externalLinkRootFolderId);
    }
    return cur.parentId !== this.externalLinkRootFolderId && cur.rootRoomId !== this.externalLinkRootFolderId;
  }

  private async loadActiveFolderDataWithSeq(
    reqSeq: number,
    folderId: string,
    secParam: string
  ): Promise<{ applied: boolean; govRedirected: boolean }> {
    const [rawFolderListing, gov] = await Promise.all([
      this.api.listFolder(folderId),
      fetchPublicGovernance(),
      this.refreshPluginsStoragesAndPortalFlags(),
      this.reloadDeepSearchIfActive(folderId, secParam)
    ]);
    if (reqSeq !== this.viewLoadSeq) return { applied: false, govRedirected: false };
    let folderListing = rawFolderListing;
    if (this.isListingOutsideExternalLinkRoot(folderListing)) {
      this.activeFolderId = this.externalLinkRootFolderId;
      this.syncExternalLinkSubfolderUrl(this.externalLinkRootFolderId, "replace");
      folderListing = await this.api.listFolder(this.externalLinkRootFolderId);
      if (reqSeq !== this.viewLoadSeq) return { applied: false, govRedirected: false };
    }
    this.vdrIndexMap.clear();
    this.isVdrReorderMode = false;
    this.vdrReorderSnapshot = null;
    this.isSavingVdrOrder = false;
    this.currentListing = folderListing;
    let sectionAligned = false;
    if (!this.sdkMode && !this.externalLinkRootFolderId && !this.isAnonymousExternalLinkSession() && folderListing.currentFolder && this.pendingDeepLinkSectionAlign) {
      sectionAligned = this.alignSectionWithLoadedFolder(folderListing.currentFolder);
    }
    const govRedirected = this.applyGovernanceSnapshot(gov);
    await Promise.all([
      this.cacheAiRoomSpecialFoldersIfNeeded(),
      this.loadVdrIndexIfApplicable(),
      this.hydrateActiveRoomSecurityPolicy()
    ]);
    return { applied: reqSeq === this.viewLoadSeq, govRedirected: govRedirected || sectionAligned };
  }

  private alignSectionWithLoadedFolder(loadedFolder: FolderEntry): boolean {
    this.pendingDeepLinkSectionAlign = false;
    const prevSection = this.activeSection;
    const alignedSection = resolveSectionFromLoadedFolder(loadedFolder, this.currentUser?.id ?? "");
    this.activeSection = alignedSection;
    this.secondaryMode = null;
    this.lastMainSection = alignedSection;
    this.syncAuthenticatedRouteToUrl(alignedSection, this.activeFolderId, "replace");
    return alignedSection !== prevSection;
  }

  private async loadSectionRootDataWithSeq(
    reqSeq: number,
    secParam: string
  ): Promise<{ applied: boolean; govRedirected: boolean }> {
    const [listing, gov] = await Promise.all([
      this.api.querySection(secParam),
      fetchPublicGovernance(),
      this.refreshPluginsStoragesAndPortalFlags(),
      this.reloadDeepSearchIfActive(undefined, secParam)
    ]);
    if (reqSeq !== this.viewLoadSeq) return { applied: false, govRedirected: false };
    this.vdrIndexMap.clear();
    this.isVdrReorderMode = false;
    this.vdrReorderSnapshot = null;
    this.activeRoomDenyDownload = false;
    this.activeRoomWatermarkLabel = "";
    this.currentListing = listing;
    if ((this.activeSection === "my" || this.activeSection === "trash") && !this.activeFolderId) {
      void this.refreshPersonalQuotaBytes();
    }
    const govRedirected = this.applyGovernanceSnapshot(gov);
    await this.loadReadMarkerAndRoomMetaIfNeeded();
    return { applied: reqSeq === this.viewLoadSeq, govRedirected };
  }

  private async reloadDeepSearchIfActive(folderScope: string | undefined, sectionScope: string): Promise<void> {
    const cleanQuery = this.filterQuery.trim();
    if (!cleanQuery) return;
    this.activeSearchAbortCtrl?.abort();
    const abortCtrl = new AbortController();
    this.activeSearchAbortCtrl = abortCtrl;
    const seq = ++this.searchRequestSeq;
    this.isDeepSearchPending = true;
    try {
      const res = await this.api.searchEntries(cleanQuery, folderScope, sectionScope, abortCtrl.signal);
      if (seq === this.searchRequestSeq && this.filterQuery.trim() === cleanQuery) {
        this.deepSearchListing = res;
        this.isDeepSearchPending = false;
      }
    } catch (searchErr: unknown) {
      if (seq === this.searchRequestSeq) {
        this.isDeepSearchPending = false;
        if (searchErr && !isAbortLikeSearchError(searchErr, abortCtrl.signal)) {
          showDocSpaceToast(t("docspace.r13.deepSearchErrorToast"), true);
        }
      }
    } finally {
      if (this.activeSearchAbortCtrl === abortCtrl) {
        this.activeSearchAbortCtrl = null;
      }
    }
  }

  private async cacheAiRoomSpecialFoldersIfNeeded(): Promise<void> {
    const cur = this.currentListing.currentFolder;
    if (!cur) return;
    if (cur.folderType === "ai_room") {
      const kn = this.currentListing.folders.find((item) => item.folderType === "ai_knowledge")?.id ?? "";
      const out = this.currentListing.folders.find((item) => item.folderType === "ai_chat_outputs")?.id ?? "";
      this.aiRoomFoldersCache.set(cur.id, { knowledgeFolderId: kn, outputFolderId: out });
      return;
    }
    const isAiSub = cur.folderType === "ai_knowledge" || cur.folderType === "ai_chat_outputs";
    const roomId = cur.rootRoomId || cur.parentId || "";
    if (!isAiSub || !roomId || this.aiRoomFoldersCache.has(roomId)) return;
    const roomListing = await this.api.listFolder(roomId).catch(() => null);
    if (!roomListing) return;
    const kn = roomListing.folders.find((item) => item.folderType === "ai_knowledge")?.id ?? "";
    const out = roomListing.folders.find((item) => item.folderType === "ai_chat_outputs")?.id ?? "";
    this.aiRoomFoldersCache.set(roomId, { knowledgeFolderId: kn, outputFolderId: out });
  }

  private async ensureGovernanceAndQuotaHydrated(): Promise<void> {
    if (!this.governance) {
      const gov = await fetchPublicGovernance();
      this.applyGovernanceSnapshot(gov);
    }
    if (this.currentUser?.capabilities.hasPersonalSpace && this.personalUsedBytes === 0) {
      await this.refreshPersonalQuotaBytes();
    }
  }

  private async loadReadMarkerAndRoomMetaIfNeeded(): Promise<void> {
    if (!this.currentUser) return;
    if (!this.lastReadAtMs) {
      const marker = await this.api.request<{ lastReadAt: string }>("GET", "/api/v1/entries/read-marker").catch(() => null);
      if (marker?.lastReadAt) this.lastReadAtMs = Date.parse(marker.lastReadAt) || 0;
    }
    if (this.activeSection === "rooms" || this.activeSection === "forms" || this.activeSection === "aiagents") {
      const groupsReq = this.activeSection === "aiagents"
        ? Promise.resolve([] as RoomGroupRecord[])
        : this.api.listRoomGroups(this.activeSection).catch(() => [] as RoomGroupRecord[]);
      const tagsReq = this.api
        .request<{ roomTags: Record<string, string[]>; allTags: string[] }>("GET", "/api/v1/rooms/tags")
        .catch(() => ({ roomTags: {}, allTags: [] }));
      const [groups, tagRes] = await Promise.all([groupsReq, tagsReq]);
      this.roomGroups = groups;
      this.roomTagsMap = tagRes.roomTags ?? {};
      this.allRoomTags = tagRes.allTags ?? [];
    } else {
      this.roomGroups = [];
      this.activeRoomGroupId = "";
      this.activeRoomTag = "";
    }
  }

  private resolveSectionQueryParam(): string {
    if (this.activeSection === "templates" && this.activeSubTab === "rooms-templates") return "@roomtemplates";
    if (this.activeSection === "templates" && this.activeSubTab === "forms-templates") return "@formtemplates";
    return this.activeSection === "rooms" ? "rooms" : `@${this.activeSection}`;
  }

  private async hydrateActiveRoomSecurityPolicy(): Promise<void> {
    const cur = this.currentListing.currentFolder;
    const roomId = cur?.folderType.endsWith("_room") ? cur.id : (cur?.rootRoomId ?? "");
    if (!roomId) {
      this.activeRoomDenyDownload = false;
      this.activeRoomWatermarkLabel = "";
      return;
    }
    const settings = await this.api.getRoomSettings(roomId).catch(() => null);
    if (!settings) {
      const fallbackDeny = Boolean(cur && cur.capabilities?.canDownload === false);
      this.activeRoomDenyDownload = fallbackDeny;
      this.activeRoomWatermarkLabel = fallbackDeny ? t("docspace.rooms.watermarkDefaultText") : "";
      return;
    }
    const wmEnabled = Boolean(settings.watermark?.enabled);
    this.activeRoomDenyDownload = Boolean(settings.isDenyDownload || wmEnabled || cur?.capabilities?.canDownload === false);
    this.activeRoomWatermarkLabel = wmEnabled ? this.composeRoomWatermarkLabel(settings) : "";
  }

  private composeRoomWatermarkLabel(
    settings: { title?: string; clientIp?: string; watermark?: { text?: string; additions?: string[] } }
  ): string {
    const parts: string[] = [];
    const baseText = (settings.watermark?.text ?? "").trim();
    if (baseText) parts.push(baseText);
    const adds = new Set(settings.watermark?.additions ?? []);
    const userLabel = this.currentUser?.displayName || this.currentUser?.username || t("docspace.portalRoles.guest");
    if (adds.has("username") && userLabel) parts.push(userLabel);
    if (adds.has("useremail") && this.currentUser?.email) parts.push(this.currentUser.email);
    if (adds.has("userip") && settings.clientIp) parts.push(settings.clientIp);
    if (adds.has("roomtitle") && settings.title) parts.push(settings.title);
    if (adds.has("currentdate")) parts.push(new Date().toISOString().slice(0, 10));
    return parts.join(" · ") || userLabel || t("docspace.rooms.watermarkDefaultText");
  }

  private resolveEntryPreviewSecurity(
    file: FileEntry,
    explicitDenyDownload?: boolean,
    explicitWatermark?: string
  ): { isRoomDenyDownload: boolean; watermarkLabel: string } {
    const denyDownload = explicitDenyDownload ?? (!file.capabilities?.canDownload || this.activeRoomDenyDownload);
    const userFallback =
      this.currentUser?.displayName ||
      this.currentUser?.username ||
      (denyDownload ? t("docspace.rooms.watermarkDefaultText") : "");
    const watermarkLabel = (explicitWatermark ?? "").trim() || this.activeRoomWatermarkLabel || userFallback;
    return { isRoomDenyDownload: denyDownload, watermarkLabel };
  }

  private findActiveVdrRoomId(): string {
    const cur = this.currentListing.currentFolder;
    if (cur?.folderType === "virtual_data_room") return cur.id;
    const vdrCrumb = this.currentListing.breadcrumbs.find((node) => node.folderType === "virtual_data_room");
    return vdrCrumb?.id ?? "";
  }

  private async loadVdrIndexIfApplicable(): Promise<void> {
    const vdrRoomId = this.findActiveVdrRoomId();
    if (!vdrRoomId) return;
    try {
      const entries = await this.api.getVdrIndexTree(vdrRoomId);
      for (const item of entries) {
        this.vdrIndexMap.set(item.entryId, item.indexNumber);
      }
    } catch (loadErr: unknown) {
      if (loadErr instanceof Error && loadErr.message.length < 0) return;
    }
  }

  private isNonFileSection(): boolean {
    return (
      this.activeSection === "overview" ||
      this.activeSection === "accounts" ||
      this.activeSection === "settings" ||
      this.activeSection === "devtools" ||
      this.activeSection === "profile"
    );
  }

  private shouldHideLeftSidebar(): boolean {
    if (this.isAnonymousExternalLinkSession()) return true;
    return (
      this.sdkMode === "personal" ||
      this.sdkMode === "public-room" ||
      this.sdkMode === "forms" ||
      this.sdkMode === "room-selector" ||
      this.sdkMode === "file-selector" ||
      this.sdkMode === "uploader"
    );
  }

  private rerenderPreservingScroll(): void {
    const prevScrollTop = this.rootEl?.querySelector<HTMLElement>(".ds-entries-container")?.scrollTop ?? 0;
    this.renderThreeColumnWorkspace();
    const nextStage = this.rootEl?.querySelector<HTMLElement>(".ds-entries-container");
    if (nextStage && prevScrollTop > 0) {
      nextStage.scrollTop = prevScrollTop;
    }
  }

  private renderThreeColumnWorkspace(): void {
    if (!this.rootEl || typeof document === "undefined") return;
    if (this.sdkMode === "uploader") {
      this.renderSdkUploaderModeView();
      return;
    }
    if (this.sdkMode === "system" && !this.currentUser?.capabilities.canManagePortal) {
      this.renderSdkSystemForbiddenView();
      return;
    }
    this.rootEl.innerHTML = "";
    const shouldShowInspector = !this.isNonFileSection() && this.isInspectorOpen;
    const hideSidebar = this.shouldHideLeftSidebar();
    const grid = document.createElement("div");
    grid.className = `ds-workspace-grid${shouldShowInspector ? " has-inspector" : ""}${this.isSidebarCollapsed ? " is-sidebar-collapsed" : ""}${hideSidebar ? " is-no-sidebar" : ""}`;

    const center = this.buildCenterColumn();
    const inspector = document.createElement("aside");
    inspector.className = "ds-inspector";

    if (hideSidebar) {
      grid.append(center, inspector);
    } else {
      grid.append(this.buildLeftSidebar(), center, inspector);
    }
    this.syncInspectorBackdrop(grid, shouldShowInspector);
    this.rootEl.appendChild(grid);
    if (shouldShowInspector) {
      this.mountInspectorInto(inspector);
    }
  }

  private renderSdkUploaderModeView(): void {
    if (!this.rootEl) return;
    const targetFolder = this.currentListing.currentFolder;
    renderSdkUploaderPanel(this.rootEl, {
      targetFolder,
      isWritable: Boolean(targetFolder?.capabilities.canCreateContent),
      allowDirectoryUpload: !this.isAiKnowledgeDirectory(),
      uploadTasks: this.uploadTasks,
      onPickFiles: (folderId) => this.promptLocalFilesForFolder(folderId),
      onPickDirectory: (folderId) => {
        triggerDirectoryTreeUpload(
          this.api,
          folderId,
          async () => {
            await this.refreshPersonalQuotaBytes();
            await this.refreshActiveView();
          },
          (relPath, pct, done, onCancel, errorMsg) =>
            this.handlePickedDirectoryProgress(relPath, pct, done, onCancel, errorMsg)
        );
      },
      onDropTransfer: (folderId, dataTransfer) => {
        void this.handleExternalDropDataTransfer(folderId, dataTransfer);
      }
    });
  }

  private renderSdkSystemForbiddenView(): void {
    if (!this.rootEl) return;
    this.rootEl.innerHTML = "";
    const wrap = Object.assign(document.createElement("div"), { className: "ds-ext-landing-shell" });
    const card = Object.assign(document.createElement("div"), {
      className: "ds-panel-section ds-ext-landing-card ds-sdk-system-forbidden"
    });
    const desc = Object.assign(document.createElement("p"), {
      className: "ds-auth-error",
      textContent: t("docspace.r9.sdkSystemForbidden")
    });
    card.append(createEmptyStateGraphic(), desc);
    wrap.appendChild(card);
    this.rootEl.appendChild(wrap);
  }

  private syncInspectorBackdrop(grid: HTMLElement | null, isOpen: boolean): void {
    if (!grid) return;
    const existing = grid.querySelector<HTMLElement>(".ds-inspector-backdrop");
    if (!isOpen) {
      existing?.remove();
      return;
    }
    if (existing) return;
    const backdrop = document.createElement("div");
    backdrop.className = "ds-inspector-backdrop";
    backdrop.addEventListener("click", () => this.closeInspectorDrawer());
    grid.appendChild(backdrop);
  }

  private resolveEffectiveInspectorTarget(): SelectedItemRef | null {
    if (this.selectedRef) return this.selectedRef;
    if (this.activeFolderId && this.currentListing.currentFolder) {
      return { kind: "folder", item: this.currentListing.currentFolder };
    }
    return null;
  }

  private mountInspectorInto(inspector: HTMLElement): void {
    const isAnon = this.isAnonymousExternalLinkSession();
    if (isAnon && this.inspectorTab === "share") {
      this.inspectorTab = "info";
    }
    const stripShareTabIfNeeded = (): void => {
      if (!isAnon) return;
      const shareLabel = t("docspace.inspector.tabShare");
      inspector.querySelectorAll<HTMLButtonElement>(".ds-inspector-tabs .ds-tab-btn").forEach((btn) => {
        if (btn.textContent === shareLabel) btn.remove();
      });
    };
    const renderPromise = renderInspectorDrawer(
      inspector,
      this.api,
      this.resolveEffectiveInspectorTarget(),
      this.inspectorTab,
      (tab) => {
        this.inspectorTab = isAnon && tab === "share" ? "info" : tab;
        this.mountInspectorInto(inspector);
      },
      () => {
        void this.refreshPersonalQuotaBytes();
        void this.refreshActiveView();
      },
      () => this.closeInspectorDrawer(),
      {
        isRoomDenyDownload: this.activeRoomDenyDownload,
        watermarkLabel: this.activeRoomWatermarkLabel,
        currentUserId: this.currentUser?.id ?? ""
      }
    );
    stripShareTabIfNeeded();
    void renderPromise.then(stripShareTabIfNeeded);
  }

  private closeInspectorDrawer(): void {
    this.isInspectorOpen = false;
    if (!this.rootEl) return;
    const inspector = this.rootEl.querySelector<HTMLElement>(".ds-inspector");
    if (inspector) delete inspector.dataset.hasDirtyDraft;
    const grid = this.rootEl.querySelector<HTMLElement>(".ds-workspace-grid");
    grid?.classList.remove("has-inspector");
    this.syncInspectorBackdrop(grid, false);
    this.rootEl.querySelector<HTMLElement>(".ds-inspector-toggle-btn")?.classList.remove("is-active");
  }

  private clearRowSelection(): void {
    this.selectedRef = null;
    this.rootEl?.querySelectorAll(".ds-entry-row.selected, .ds-grid-card.selected").forEach((el) => el.classList.remove("selected"));
    if (this.isInspectorOpen) {
      const inspector = this.rootEl?.querySelector<HTMLElement>(".ds-inspector");
      if (inspector) this.mountInspectorInto(inspector);
    }
  }

  private toggleInspectorDrawer(): void {
    if (this.isInspectorOpen) {
      this.closeInspectorDrawer();
      return;
    }
    closeWorkspaceAiChatDrawer();
    this.isInspectorOpen = true;
    if (!this.rootEl) return;
    const grid = this.rootEl.querySelector<HTMLElement>(".ds-workspace-grid");
    grid?.classList.add("has-inspector");
    this.syncInspectorBackdrop(grid, true);
    this.rootEl.querySelector<HTMLElement>(".ds-inspector-toggle-btn")?.classList.add("is-active");
    const inspector = this.rootEl.querySelector<HTMLElement>(".ds-inspector");
    if (inspector) this.mountInspectorInto(inspector);
  }

  private collectMountedSidebarPlugins() {
    const sidebarPlugins = this.mountedPlugins
      .filter((plg) => plg.isEnabled && plg.mountPoint === "sidebar")
      .map((plg) => ({
        id: plg.id,
        pluginKey: plg.pluginKey,
        name: plg.name,
        entryUrl: plg.entryUrl,
        version: plg.version,
        description: plg.description
      }));
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("docspace:sidebar-plugins", { detail: { plugins: sidebarPlugins } }));
    }
    return sidebarPlugins;
  }

  private buildLeftSidebar(): HTMLElement {
    const sidebarPlugins = this.collectMountedSidebarPlugins();
    const sidebarEl = buildDocSpaceSidebar(
      {
        portalTitle: this.portalTitle || t("docspace.brand.defaultPortalTitle"),
        brandName: this.brandName,
        logoUrl: this.governance?.logoUrl,
        personalUsedBytes: this.personalUsedBytes,
        aiServicesEnabled: this.governance?.aiServicesEnabled ?? true,
        limitDevtoolsToAdmins: Boolean(this.governance?.limitDevtoolsToAdmins),
        sidebarPlugins,
        currentUser: this.currentUser,
        activeSection: this.activeSection,
        activeFolderId: this.activeFolderId,
        activeSubTab: this.activeSubTab,
        isCollapsed: this.isSidebarCollapsed,
        expandedGroups: this.expandedNavGroups,
        secondaryMode: this.secondaryMode
      },
      {
        onSelectSection: (section, subTab = "") => this.navigateToSection(section, subTab),
        onToggleCollapse: () => this.toggleSidebarCollapsed(),
        onToggleGroup: (groupKey) => this.togglePrimaryNavGroup(groupKey),
        onEnterSecondary: (mode, defaultSubTab) => this.enterSecondarySidebar(mode, defaultSubTab),
        onExitSecondary: () => this.exitSecondarySidebar(),
        onOpenProfile: () => this.navigateToSection("profile", ""),
        onLogout: () => {
          resetSidebarPluginsCache();
          void this.api.logout().then(() => this.handleSessionExpired());
        }
      }
    );
    if (this.sdkMode === "system") {
      sidebarEl.querySelector<HTMLElement>(".ds-nav-back-btn")?.remove();
    }
    return sidebarEl;
  }

  private resetSearchDebounceState(): void {
    if (this.searchDebounceTimerId !== null && typeof window !== "undefined") {
      window.clearTimeout(this.searchDebounceTimerId);
      this.searchDebounceTimerId = null;
    }
    if (this.activeSearchAbortCtrl) {
      this.activeSearchAbortCtrl.abort();
      this.activeSearchAbortCtrl = null;
    }
    this.searchRequestSeq += 1;
    this.isDeepSearchPending = false;
    this.deepSearchListing = null;
  }

  private navigateToSection(section: WorkspaceSectionId, subTab: string): void {
    if (this.sdkMode === "system" && section !== "settings" && section !== "accounts" && section !== "devtools") {
      return;
    }
    if (this.sdkMode === "personal" && section !== "my") {
      return;
    }
    this.clearExternalLinkContextIfActive();
    this.viewLoadSeq += 1;
    this.viewLoadErrorMessage = "";
    this.pendingDeepLinkSectionAlign = false;
    this.activeSection = section;
    this.activeSubTab = subTab;
    this.activeFolderId = "";
    this.checkedFileIds.clear();
    this.lastSelectionAnchorKey = null;
    this.focusedEntryKey = "";
    this.activeRoomGroupId = "";
    this.activeRoomTag = "";
    this.isVdrReorderMode = false;
    this.vdrReorderSnapshot = null;
    this.activeRoomDenyDownload = false;
    this.activeRoomWatermarkLabel = "";
    this.hasUserSortedManually = false;
    this.filterQuery = "";
    this.resetSearchDebounceState();
    this.typeFilter = "all";
    this.selectedRef = null;
    if (this.isNonFileSection()) {
      this.isInspectorOpen = false;
      closeWorkspaceAiChatDrawer();
      closePluginModalsIfDisabled(this.mountedPlugins.filter((plg) => plg.isEnabled).map((plg) => plg.id));
    }
    if (section !== "accounts" && section !== "settings" && section !== "devtools") {
      this.lastMainSection = section;
      this.secondaryMode = null;
    }
    this.syncAuthenticatedRouteToUrl(section, "", "push");
    void this.refreshActiveView();
  }

  private toggleSidebarCollapsed(): void {
    this.isSidebarCollapsed = !this.isSidebarCollapsed;
    try {
      window.localStorage.setItem(SIDEBAR_COLLAPSE_KEY, this.isSidebarCollapsed ? "1" : "0");
    } catch (storageErr: unknown) {
      if (storageErr instanceof Error && storageErr.message.length < 0) return;
    }
    this.rerenderPreservingScroll();
  }

  private togglePrimaryNavGroup(groupKey: PrimaryAppGroupKey): void {
    if (this.expandedNavGroups.has(groupKey)) {
      this.expandedNavGroups.delete(groupKey);
    } else {
      this.expandedNavGroups.add(groupKey);
    }
    this.rerenderPreservingScroll();
  }

  private enterSecondarySidebar(mode: Exclude<SecondarySidebarMode, null>, defaultSubTab: string): void {
    this.clearExternalLinkContextIfActive();
    if (!this.secondaryMode) {
      this.lastMainSection = this.activeSection;
    }
    this.viewLoadSeq += 1;
    this.viewLoadErrorMessage = "";
    this.secondaryMode = mode;
    this.activeSection = mode;
    this.activeSubTab = defaultSubTab;
    this.activeFolderId = "";
    this.filterQuery = "";
    this.resetSearchDebounceState();
    this.typeFilter = "all";
    this.selectedRef = null;
    this.isInspectorOpen = false;
    this.checkedFileIds.clear();
    this.lastSelectionAnchorKey = null;
    closeWorkspaceAiChatDrawer();
    closePluginModalsIfDisabled(this.mountedPlugins.filter((plg) => plg.isEnabled).map((plg) => plg.id));
    this.syncAuthenticatedRouteToUrl(mode, "", "push");
    void this.refreshActiveView();
  }

  private exitSecondarySidebar(): void {
    if (this.sdkMode === "system") return;
    this.clearExternalLinkContextIfActive();
    this.viewLoadSeq += 1;
    this.viewLoadErrorMessage = "";
    this.secondaryMode = null;
    this.activeSubTab = "";
    const fallbackMain =
      this.lastMainSection === "aiagents" && this.governance?.aiServicesEnabled === false
        ? "overview"
        : (this.lastMainSection || "overview");
    this.activeSection = fallbackMain;
    this.activeFolderId = "";
    this.filterQuery = "";
    this.resetSearchDebounceState();
    this.typeFilter = "all";
    this.checkedFileIds.clear();
    this.lastSelectionAnchorKey = null;
    this.syncAuthenticatedRouteToUrl(fallbackMain, "", "push");
    void this.refreshActiveView();
  }

  private buildCenterColumn(): HTMLElement {
    const center = document.createElement("main");
    center.className = "ds-center-stage";
    center.appendChild(this.buildCenterToolbar());

    const stageBody = document.createElement("div");
    stageBody.className = "ds-entries-container";

    if (this.tryRenderAdminSection(stageBody)) {
      center.appendChild(stageBody);
      return center;
    }
    if (this.activeSection === "profile" && this.currentUser) {
      void renderProfileCenterView(stageBody, this.api, this.currentUser, (fresh) => { this.currentUser = fresh; });
      center.appendChild(stageBody);
      return center;
    }
    if (this.activeSection === "overview") {
      this.renderDashboardStageInto(stageBody);
      center.appendChild(stageBody);
      return center;
    }
    this.appendDirectoryWorkspaceStage(center, stageBody);
    return center;
  }

  private renderDashboardStageInto(stageBody: HTMLElement): void {
    const callbacks = this.buildDashboardStageCallbacks(stageBody);
    renderOverviewDashboardView(
      stageBody,
      this.portalTitle,
      this.currentUser,
      callbacks,
      this.governance?.aiServicesEnabled !== false,
      this.api
    );
  }

  private buildDashboardStageCallbacks(stageBody: HTMLElement) {
    return {
      onCreateBlankDoc: (_kind: FileEntry["componentKind"], defaultName: string, modalTitle?: string) =>
        this.promptCreateDocInPersonalRoot(modalTitle || t("docspace.actions.newWriter"), defaultName),
      onQuickCreateRoom: (roomType: RoomType) => this.promptAndCreateRoom(roomType),
      onUploadToMyDocs: () => this.triggerDirectUploadToPersonalRoot(),
      onNavigateSection: (sec: WorkspaceSectionId) => this.navigateToSection(sec, ""),
      onOpenDevTools: () => this.enterSecondarySidebar("devtools", "overview"),
      onOpenFile: (file: FileEntry) => {
        void this.openFileForEditing(file, false, (openErr) => this.selfHealDashboardStaleItem(stageBody, openErr));
      },
      onOpenRoom: (roomId: string, room?: FolderEntry) => {
        void this.openDashboardRoomWithSelfHeal(stageBody, roomId, room);
      }
    };
  }

  private selfHealDashboardStaleItem(stageBody: HTMLElement, err: unknown): void {
    if (this.activeSection !== "overview" || !stageBody.isConnected) return;
    if (err instanceof DocSpaceApiError && (err.statusCode === 403 || err.statusCode === 404)) {
      this.renderDashboardStageInto(stageBody);
    }
  }

  private async openDashboardRoomWithSelfHeal(stageBody: HTMLElement, roomId: string, room?: FolderEntry): Promise<void> {
    try {
      await this.api.listFolder(roomId);
      const rType = room?.rootRoomType || room?.folderType || "";
      this.activeSection = rType === "filling_forms_room" ? "forms" : rType === "ai_room" ? "aiagents" : "rooms";
      this.enterSubfolderView(roomId);
    } catch (roomErr: unknown) {
      notifyRequestError(roomErr);
      this.selfHealDashboardStaleItem(stageBody, roomErr);
    }
  }

  private isWritableDirectoryContext(): boolean {
    if (this.sdkMode === "file-selector" || this.sdkMode === "room-selector") return false;
    const blockedSections = new Set(["trash", "archive", "recent", "favorites", "templates", "defaulttemplates"]);
    if (blockedSections.has(this.activeSection)) return false;
    if (this.activeSection === "share" && !this.activeFolderId) return false;
    if (!this.activeFolderId && (this.activeSection === "rooms" || this.activeSection === "forms" || this.activeSection === "aiagents")) {
      return false;
    }
    const targetFolder = this.currentListing.currentFolder;
    if (!targetFolder || targetFolder.folderType === "trash_root") return false;
    return Boolean(targetFolder.capabilities.canCreateContent);
  }

  private isAiKnowledgeDirectory(): boolean {
    return this.currentListing.currentFolder?.folderType === "ai_knowledge";
  }

  private isRoomRootWithoutTypeFilter(): boolean {
    return (
      !this.activeFolderId &&
      (this.activeSection === "rooms" || this.activeSection === "forms" || this.activeSection === "aiagents" || this.activeSection === "archive")
    );
  }

  private appendDirectoryWorkspaceStage(center: HTMLElement, stageBody: HTMLElement): void {
    const curFolderId = this.currentListing.currentFolder?.id ?? "";
    const isSelector = this.sdkMode === "file-selector" || this.sdkMode === "room-selector";
    if (this.currentUser && this.activeSection !== "trash" && !isSelector) {
      const writableId = curFolderId && this.isWritableDirectoryContext() ? curFolderId : "";
      const extStrip = buildMountedExternalStoragesStrip(this.api, this.mountedStorages, writableId, (importedFile) => {
        this.revealNewlyCreatedEntryIfFilteredOut(importedFile.title);
        void this.refreshPersonalQuotaBytes();
        void this.refreshActiveView();
      });
      if (extStrip) center.appendChild(extStrip);
    }
    const vdrBar = this.buildVdrToolbarIfApplicable();
    if (vdrBar) center.appendChild(vdrBar);
    const aiTabsBar = this.buildAiRoomSubfoldersBarIfApplicable();
    if (aiTabsBar) center.appendChild(aiTabsBar);
    if (!this.activeFolderId && (this.activeSection === "rooms" || this.activeSection === "forms")) {
      center.appendChild(this.buildRoomGroupsFilterBar());
    } else if (!this.activeFolderId && this.activeSection === "aiagents") {
      center.appendChild(this.buildAiAgentsTagsFilterBar());
    } else if (!this.isVdrReorderMode && !this.isRoomRootWithoutTypeFilter()) {
      center.appendChild(this.buildTypeFilterPillsBar());
    }
    stageBody.addEventListener("click", (ev) => {
      const target = ev.target as HTMLElement | null;
      if (!target || target.closest(".ds-entry-row, .ds-grid-card, .ds-list-header, .ds-grid-toolbar, .ds-empty-state, button, input, label")) return;
      if (this.selectedRef) this.clearRowSelection();
    });
    center.appendChild(stageBody);
    this.renderDirectoryEntriesInto(stageBody);
    this.bindDragDropUploadOverlay(center);
  }

  private buildAiAgentsTagsFilterBar(): HTMLElement {
    const bar = document.createElement("div");
    bar.className = "ds-room-groups-bar";
    const allBtn = document.createElement("button");
    allBtn.type = "button";
    allBtn.className = `ds-filter-pill${this.activeRoomTag === "" ? " active" : ""}`;
    allBtn.textContent = t("docspace.rooms.allRoomsPill");
    allBtn.addEventListener("click", () => {
      this.activeRoomTag = "";
      this.pruneInvisibleSelections();
      this.rerenderPreservingScroll();
    });
    bar.appendChild(allBtn);
    for (const tag of this.allRoomTags) {
      const tagBtn = document.createElement("button");
      tagBtn.type = "button";
      tagBtn.className = `ds-filter-pill${this.activeRoomTag === tag ? " active" : ""}`;
      tagBtn.textContent = `#${tag}`;
      tagBtn.addEventListener("click", () => {
        this.activeRoomTag = this.activeRoomTag === tag ? "" : tag;
        this.pruneInvisibleSelections();
        this.rerenderPreservingScroll();
      });
      bar.appendChild(tagBtn);
    }
    return bar;
  }

  private canMutateRoomGroups(): boolean {
    if (this.isAnonymousExternalLinkSession()) return false;
    if (this.sdkMode === "room-selector" || this.sdkMode === "public-room" || this.sdkMode === "file-selector") {
      return false;
    }
    return Boolean(this.currentUser?.capabilities.canCreateRooms || this.currentUser?.capabilities.canManagePortal);
  }

  private buildRoomGroupsFilterBar(): HTMLElement {
    const bar = document.createElement("div");
    bar.className = "ds-room-groups-bar";
    const allBtn = document.createElement("button");
    allBtn.type = "button";
    allBtn.className = `ds-filter-pill${this.activeRoomGroupId === "" && this.activeRoomTag === "" ? " active" : ""}`;
    allBtn.textContent = t("docspace.rooms.allRoomsPill");
    allBtn.addEventListener("click", () => {
      this.activeRoomGroupId = "";
      this.activeRoomTag = "";
      this.pruneInvisibleSelections();
      this.rerenderPreservingScroll();
    });
    bar.appendChild(allBtn);

    const canManageGroups = this.canMutateRoomGroups();
    for (const grp of this.roomGroups) bar.appendChild(this.buildRoomGroupPill(grp, canManageGroups));
    for (const tag of this.allRoomTags) {
      const tagBtn = document.createElement("button");
      tagBtn.type = "button";
      tagBtn.className = `ds-filter-pill${this.activeRoomTag === tag ? " active" : ""}`;
      tagBtn.textContent = `#${tag}`;
      tagBtn.addEventListener("click", () => {
        this.activeRoomTag = this.activeRoomTag === tag ? "" : tag;
        this.pruneInvisibleSelections();
        this.rerenderPreservingScroll();
      });
      bar.appendChild(tagBtn);
    }
    if (canManageGroups) {
      bar.appendChild(this.makeBtn(`+ ${t("docspace.rooms.newRoomGroup")}`, "ds-btn-ghost", () => this.openCreateRoomGroupDialog()));
    }
    return bar;
  }

  private buildRoomGroupActionEntries(grp: RoomGroupRecord): ContextMenuEntry[] {
    return [
      ctxItem("grp-ren", t("docspace.rooms.renameGroup"), createActionSvgIcon("rename", 15), () => {
        openSingleInputModal(t("docspace.rooms.renameGroup"), t("docspace.rooms.roomGroupsTitle"), grp.name, "", async (nextName) => {
          await this.api.updateRoomGroup(grp.id, nextName);
          await this.refreshActiveView();
        });
      }),
      ctxItem("grp-del", t("docspace.rooms.deleteGroup"), createActionSvgIcon("trash", 15), () => {
        void this.api.deleteRoomGroup(grp.id).then(() => {
          if (this.activeRoomGroupId === grp.id) this.activeRoomGroupId = "";
          return this.refreshActiveView();
        }).catch(notifyRequestError);
      }, { danger: true })
    ];
  }

  private buildRoomGroupPill(grp: RoomGroupRecord, canManageGroups: boolean): HTMLElement {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `ds-filter-pill${this.activeRoomGroupId === grp.id ? " active" : ""}`;
    btn.textContent = `${grp.name} (${grp.roomIds.length})`;
    btn.addEventListener("click", () => {
      this.activeRoomGroupId = this.activeRoomGroupId === grp.id ? "" : grp.id;
      this.pruneInvisibleSelections();
      this.rerenderPreservingScroll();
    });
    if (!canManageGroups) return btn;
    btn.addEventListener("contextmenu", (ev) => {
      ev.preventDefault();
      openContextMenuAt(ev.clientX, ev.clientY, this.buildRoomGroupActionEntries(grp));
    });
    const wrap = Object.assign(document.createElement("div"), {
      className: `ds-room-group-pill-wrap${this.activeRoomGroupId === grp.id ? " active" : ""}`
    });
    const moreLabel = t("docspace.r16.roomGroupActionsAria", { name: grp.name });
    const moreBtn = Object.assign(document.createElement("button"), {
      type: "button" as const,
      className: "ds-icon-btn ds-room-group-more-btn",
      textContent: "⋯",
      title: moreLabel
    });
    moreBtn.dataset.groupMenuBtn = grp.id;
    moreBtn.setAttribute("aria-label", moreLabel);
    moreBtn.setAttribute("aria-haspopup", "menu");
    moreBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      openPopoverMenuForAnchor(moreBtn, this.buildRoomGroupActionEntries(grp), "bottom-left");
    });
    wrap.append(btn, moreBtn);
    return wrap;
  }

  private openCreateRoomGroupDialog(): void {
    const kind = this.activeSection === "forms" ? "forms" : "rooms";
    openSingleInputModal(t("docspace.rooms.newRoomGroup"), t("docspace.rooms.roomGroupsTitle"), "", "", async (name) => {
      await this.api.createRoomGroup(name, kind);
      await this.refreshActiveView();
    });
  }

  private buildVdrToolbarIfApplicable(): HTMLElement | null {
    const vdrRoomId = this.findActiveVdrRoomId();
    const cur = this.currentListing.currentFolder;
    if (!vdrRoomId || !cur) return null;
    const bar = document.createElement("div");
    bar.className = "ds-vdr-toolbar-bar";
    const isArchived = cur.rootFolderType === "archive_root" || this.activeSection === "archive";
    if (cur.capabilities.canEditExisting && !isArchived) {
      this.appendVdrReorderToolbarButtons(bar, cur.id);
    }
    if (cur.capabilities.canManageRoom && !isArchived) {
      bar.appendChild(this.makeBtn(t("docspace.rooms.vdrWatermarkBtn"), "ds-btn-secondary", () => openVdrWatermarkModal(this.api, vdrRoomId, () => void this.refreshActiveView())));
      bar.appendChild(this.makeBtn(t("docspace.rooms.vdrLifetimeBtn"), "ds-btn-secondary", () => openVdrLifetimeModal(this.api, vdrRoomId, () => void this.refreshActiveView())));
    }
    const selfDeny = Boolean((cur as FolderEntry & { isDenyDownload?: boolean }).isDenyDownload);
    const canExportIndex = Boolean(
      cur.capabilities.canManageRoom ||
        (cur.capabilities.canDownload !== false && !this.activeRoomDenyDownload && !selfDeny)
    );
    if (canExportIndex) {
      const exportLabel = isArchived
        ? trWorkspaceText("docspace.r5.exportSealedVdrIndex", "导出封存索引报告 (.xlsx)", "Export Sealed VDR Index (.xlsx)")
        : t("docspace.rooms.exportVdrIndex");
      bar.appendChild(this.makeBtn(exportLabel, "ds-btn-secondary", () => {
        void this.api.downloadAuthenticatedFile(`/api/v1/rooms/${encodeURIComponent(vdrRoomId)}/vdr/index.xlsx`, `${cur.title}_index.xlsx`).catch(notifyRequestError);
      }));
    }
    return bar.childElementCount > 0 ? bar : null;
  }

  private appendVdrReorderToolbarButtons(bar: HTMLElement, folderId: string): void {
    const label = this.isVdrReorderMode ? t("docspace.rooms.vdrSaveOrderBtn") : t("docspace.rooms.vdrEditOrderBtn");
    const orderBtn = this.makeBtn(label, this.isVdrReorderMode ? "ds-btn-primary" : "ds-btn-secondary", () => {
      if (this.isVdrReorderMode) {
        void this.saveCurrentVdrOrder(folderId, orderBtn);
        return;
      }
      this.filterQuery = "";
      this.resetSearchDebounceState();
      this.typeFilter = "all";
      this.checkedFileIds.clear();
      this.lastSelectionAnchorKey = null;
      this.vdrReorderSnapshot = {
        folders: [...this.currentListing.folders],
        files: [...this.currentListing.files]
      };
      this.isVdrReorderMode = true;
      this.rerenderPreservingScroll();
    });
    orderBtn.disabled = this.isSavingVdrOrder;
    bar.appendChild(orderBtn);
    if (this.isVdrReorderMode) {
      const cancelBtn = this.makeBtn(t("docspace.actions.cancel"), "ds-btn-ghost", () => {
        if (!this.isSavingVdrOrder) this.cancelVdrReorderMode();
      });
      cancelBtn.disabled = this.isSavingVdrOrder;
      bar.appendChild(cancelBtn);
    }
  }

  private cancelVdrReorderMode(): void {
    if (this.vdrReorderSnapshot) {
      this.currentListing = {
        ...this.currentListing,
        folders: [...this.vdrReorderSnapshot.folders],
        files: [...this.vdrReorderSnapshot.files]
      };
    }
    this.isVdrReorderMode = false;
    this.vdrReorderSnapshot = null;
    this.rerenderPreservingScroll();
  }

  private moveVdrEntryLocally(entryType: "folder" | "file", entryId: string, delta: -1 | 1): void {
    if (this.isSavingVdrOrder) return;
    if (entryType === "folder") {
      const idx = this.currentListing.folders.findIndex((item) => item.id === entryId);
      const next = idx + delta;
      if (idx >= 0 && next >= 0 && next < this.currentListing.folders.length) {
        const copy = [...this.currentListing.folders];
        [copy[idx], copy[next]] = [copy[next]!, copy[idx]!];
        this.currentListing = { ...this.currentListing, folders: copy };
      }
    } else {
      const idx = this.currentListing.files.findIndex((item) => item.id === entryId);
      const next = idx + delta;
      if (idx >= 0 && next >= 0 && next < this.currentListing.files.length) {
        const copy = [...this.currentListing.files];
        [copy[idx], copy[next]] = [copy[next]!, copy[idx]!];
        this.currentListing = { ...this.currentListing, files: copy };
      }
    }
    this.rerenderPreservingScroll();
  }

  private async saveCurrentVdrOrder(folderId: string, triggerBtn?: HTMLButtonElement): Promise<void> {
    if (this.isSavingVdrOrder) return;
    this.isSavingVdrOrder = true;
    if (triggerBtn) triggerBtn.disabled = true;
    try {
      const specs: ReorderItemSpec[] = [];
      let order = 1;
      for (const folder of this.currentListing.folders) specs.push({ entryType: "folder", entryId: folder.id, sortOrder: order++ });
      for (const file of this.currentListing.files) specs.push({ entryType: "file", entryId: file.id, sortOrder: order++ });
      await this.api.reorderVdrEntries(folderId, specs);
      this.isVdrReorderMode = false;
      this.vdrReorderSnapshot = null;
      await this.refreshActiveView();
    } catch (err: unknown) {
      if (triggerBtn && triggerBtn.isConnected) triggerBtn.disabled = false;
      notifyRequestError(err);
    } finally {
      this.isSavingVdrOrder = false;
    }
  }

  private buildTypeFilterPillsBar(): HTMLElement {
    const bar = document.createElement("div");
    bar.className = "ds-filter-pills-bar";
    const pills: Array<{ id: EntryTypeFilter; labelKey: string }> = [
      { id: "all", labelKey: "docspace.actions.filterAll" },
      { id: "folder", labelKey: "docspace.actions.filterFolders" },
      { id: "writer", labelKey: "docspace.actions.filterWriter" },
      { id: "et", labelKey: "docspace.actions.filterEt" },
      { id: "wpp", labelKey: "docspace.actions.filterWpp" },
      { id: "pdf", labelKey: "docspace.actions.filterPdf" }
    ];
    for (const pill of pills) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `ds-filter-pill${this.typeFilter === pill.id ? " active" : ""}`;
      btn.textContent = t(pill.labelKey);
      btn.addEventListener("click", () => {
        this.typeFilter = pill.id;
        this.pruneInvisibleSelections();
        this.rerenderPreservingScroll();
      });
      bar.appendChild(btn);
    }
    return bar;
  }

  private bindDragDropUploadOverlay(centerEl: HTMLElement): void {
    const targetFolder = this.currentListing.currentFolder;
    if (!targetFolder || !this.isWritableDirectoryContext()) return;
    const overlay = document.createElement("div");
    overlay.className = "ds-drop-overlay";
    overlay.textContent = t("docspace.actions.dropUploadHint");
    centerEl.appendChild(overlay);
    centerEl.addEventListener("dragover", (ev) => {
      const types = Array.from(ev.dataTransfer?.types ?? []);
      if (isInternalEntryDragActive() || types.includes(INTERNAL_DRAG_MIME) || !types.includes("Files")) return;
      ev.preventDefault();
      overlay.classList.add("is-visible");
    });
    centerEl.addEventListener("dragleave", (ev) => {
      const rel = ev.relatedTarget as Node | null;
      if (!rel || !centerEl.contains(rel)) {
        overlay.classList.remove("is-visible");
      }
    });
    centerEl.addEventListener("drop", (ev) => {
      const types = Array.from(ev.dataTransfer?.types ?? []);
      if (isInternalEntryDragActive() || types.includes(INTERNAL_DRAG_MIME) || !types.includes("Files")) return;
      ev.preventDefault();
      overlay.classList.remove("is-visible");
      void this.handleExternalDropDataTransfer(targetFolder.id, ev.dataTransfer);
    });
  }

  private async handleExternalDropDataTransfer(folderId: string, dataTransfer: DataTransfer | null): Promise<void> {
    try {
      const rawFileCount = dataTransfer?.files?.length ?? 0;
      const extracted = await extractDroppedTransferItems(dataTransfer);
      if (extracted.hasDirectory) {
        if (extracted.items.length === 0 && extracted.emptyDirPaths.length === 0 && rawFileCount > 0) {
          showDocSpaceToast(t("docspace.r15.ignoredSystemFilesOnlyHint"), false);
          return;
        }
        await this.runManagedFolderTreeUpload(folderId, extracted.items, extracted.emptyDirPaths);
        return;
      }
      const flatFiles = extracted.items
        .map((item) => item.file)
        .filter((fileObj) => !isIgnoredSystemUploadFileName(fileObj.name));
      if (flatFiles.length > 0) {
        await this.uploadMultipleDroppedFiles(folderId, flatFiles);
      } else if (rawFileCount > 0) {
        showDocSpaceToast(t("docspace.r15.ignoredSystemFilesOnlyHint"), false);
      }
    } catch (dropErr: unknown) {
      notifyRequestError(dropErr);
    }
  }

  private async runManagedFolderTreeUpload(
    folderId: string,
    items: readonly RelativeUploadFileItem[],
    emptyDirPaths: readonly string[]
  ): Promise<void> {
    const abortCtrl = new AbortController();
    let hasCreatedAny = false;
    const cancelTreeUpload = (): void => {
      abortCtrl.abort();
      this.markFolderUploadTasksCancelled();
    };
    try {
      const uploadedCount = await uploadRelativeFilesTree(
        this.api,
        folderId,
        items,
        (relPath, pct, done) => this.updateFolderUploadTaskProgress(relPath, pct, done, cancelTreeUpload),
        emptyDirPaths,
        this.isAiKnowledgeDirectory(),
        abortCtrl.signal,
        {
          onCreatedAny: () => { hasCreatedAny = true; },
          onItemError: (relPath, itemErr) => {
            const errMsg = itemErr instanceof Error ? itemErr.message : t("docspace.r11.uploadFailed");
            this.updateFolderUploadTaskProgress(relPath, 0, false, undefined, errMsg);
            notifyRequestError(itemErr);
          }
        }
      );
      this.notifyFolderTreeUploadCompletion(items, emptyDirPaths, uploadedCount, hasCreatedAny, abortCtrl.signal.aborted);
    } finally {
      if (hasCreatedAny) {
        await this.refreshPersonalQuotaBytes();
        await this.refreshActiveView();
      }
    }
  }

  private notifyFolderTreeUploadCompletion(
    items: readonly RelativeUploadFileItem[],
    emptyDirPaths: readonly string[],
    uploadedCount: number,
    hasCreatedAny: boolean,
    isAborted: boolean
  ): void {
    for (const item of items) {
      if (!isIgnoredSystemUploadFileName(item.file.name)) {
        this.revealNewlyCreatedEntryIfFilteredOut(item.file.name);
      }
    }
    if (isAborted) return;
    if (uploadedCount > 0) {
      showDocSpaceToast(t("docspace.admin.folderUploadSuccessFmt", { count: uploadedCount }), false);
    } else if (emptyDirPaths.length > 0 && (hasCreatedAny || items.length === 0)) {
      showDocSpaceToast(t("docspace.r11.emptyTreeCreatedToast"), false);
    }
  }

  private markFolderUploadTasksCancelled(): void {
    for (const taskItem of this.uploadTasks) {
      if (taskItem.id.startsWith("dir-")) {
        taskItem.status = "cancelled";
        taskItem.onCancel = undefined;
      }
    }
    this.syncTray();
  }

  private handlePickedDirectoryProgress(
    relPath: string,
    pct: number,
    done: boolean,
    rawCancel?: () => void,
    errorMessage?: string
  ): void {
    const wrappedCancel = rawCancel
      ? (): void => {
          rawCancel();
          this.markFolderUploadTasksCancelled();
        }
      : undefined;
    this.updateFolderUploadTaskProgress(relPath, pct, done, wrappedCancel, errorMessage);
  }

  private async uploadMultipleDroppedFiles(folderId: string, files: File[]): Promise<void> {
    const validFiles = files.filter((fileObj) => !isIgnoredSystemUploadFileName(fileObj.name));
    if (validFiles.length === 0) {
      if (files.length > 0) showDocSpaceToast(t("docspace.r15.ignoredSystemFilesOnlyHint"), false);
      return;
    }
    const batchEpoch = this.uploadQueueEpoch;
    let hasUploadedAny = false;
    try {
      for (const file of validFiles) {
        if (batchEpoch !== this.uploadQueueEpoch) break;
        const outcome = await this.handleChunkUploadFlow(folderId, file, true);
        if (outcome === "uploaded") hasUploadedAny = true;
        if (outcome === "cancelled" || batchEpoch !== this.uploadQueueEpoch) break;
      }
    } finally {
      if (hasUploadedAny) {
        await this.refreshPersonalQuotaBytes();
        await this.refreshActiveView();
      }
    }
  }

  private promptCreateDocInPersonalRoot(modalTitle: string, defaultFileName: string): void {
    openSingleInputModal(modalTitle, t("docspace.actions.colName"), defaultFileName, defaultFileName, async (chosenName) => {
      try {
        const myListing = await this.api.querySection("@my");
        const myRootId = myListing.currentFolder?.id;
        if (!myRootId) return;
        const created = await this.api.createBlankDocument(myRootId, chosenName, "duplicate");
        await this.openFileForEditing(created);
      } catch (err: unknown) {
        notifyRequestError(err);
      }
    });
  }

  private triggerDirectUploadToPersonalRoot(): void {
    const fileInput = document.createElement("input");
    fileInput.type = "file";
    fileInput.multiple = true;
    fileInput.addEventListener("change", () => {
      const files = Array.from(fileInput.files ?? []);
      if (files.length > 0) void this.uploadFilesToPersonalRoot(files);
    });
    fileInput.click();
  }

  private async uploadFilesToPersonalRoot(files: File[]): Promise<void> {
    try {
      const myListing = await this.api.querySection("@my");
      const myRootId = myListing.currentFolder?.id;
      if (!myRootId) return;
      this.clearExternalLinkContextIfActive();
      this.activeSection = "my";
      this.activeFolderId = "";
      this.currentListing = myListing;
      await this.uploadMultipleDroppedFiles(myRootId, files);
    } catch (err: unknown) {
      notifyRequestError(err);
    }
  }

  private renderDirectoryEntriesInto(stageBody: HTMLElement): void {
    if (this.viewLoadErrorMessage) {
      this.renderDirectoryErrorRecoveryInto(stageBody, this.viewLoadErrorMessage);
      return;
    }
    const filtered = this.buildFilteredListing();
    if (filtered.folders.length === 0 && filtered.files.length === 0 && this.isDeepSearchPending && Boolean(this.filterQuery.trim())) {
      this.renderDeepSearchLoadingInto(stageBody);
      return;
    }
    renderEntriesListView(
      stageBody,
      this.api,
      filtered,
      this.isGridView,
      this.selectedRef,
      this.checkedFileIds,
      this.activeSection === "trash",
      this.buildCenterCallbacks(),
      { field: this.sortField, dir: this.sortDir }
    );
  }

  private renderDeepSearchLoadingInto(stageBody: HTMLElement): void {
    stageBody.innerHTML = "";
    const loadingCard = document.createElement("div");
    loadingCard.className = "ds-empty-state ds-deep-search-loading";
    loadingCard.dataset.state = "deep-search-loading";
    const heading = Object.assign(document.createElement("h4"), {
      textContent: t("docspace.r13.deepSearchLoadingTitle")
    });
    const desc = Object.assign(document.createElement("p"), {
      textContent: t("docspace.r13.deepSearchLoadingDesc")
    });
    loadingCard.append(heading, desc);
    stageBody.appendChild(loadingCard);
  }

  private renderDirectoryErrorRecoveryInto(stageBody: HTMLElement, errorText: string): void {
    stageBody.innerHTML = "";
    const empty = document.createElement("div");
    empty.className = "ds-empty-state ds-stage-error-state";
    const heading = Object.assign(document.createElement("h4"), {
      textContent: t("docspace.r10.stageLoadFailedTitle")
    });
    const desc = Object.assign(document.createElement("p"), { textContent: errorText });
    const actions = Object.assign(document.createElement("div"), { className: "ds-empty-actions" });
    const retryBtn = this.makeBtn(t("docspace.r10.reloadBtn"), "ds-btn-primary", () => {
      void this.refreshActiveView();
    });
    retryBtn.dataset.action = "reload-stage";
    actions.appendChild(retryBtn);
    this.appendDirectoryErrorSelfHealButtons(actions);
    empty.append(createEmptyStateGraphic(), heading, desc, actions);
    stageBody.appendChild(empty);
  }

  private appendDirectoryErrorSelfHealButtons(actions: HTMLElement): void {
    const hasUrlFolderId = typeof window !== "undefined" && Boolean(new URLSearchParams(window.location.search).get("folderId"));
    if ((this.activeFolderId || hasUrlFolderId) && !this.isAnonymousExternalLinkSession()) {
      const parentBtn = this.makeBtn(t("docspace.r13.backToParentBtn"), "ds-btn-secondary", () => {
        this.recoverFromInvalidFolderDeepLink(false);
      });
      parentBtn.dataset.action = "back-to-parent";
      actions.appendChild(parentBtn);
    }
    if (!this.sdkMode && !this.isAnonymousExternalLinkSession()) {
      const homeBtn = this.makeBtn(t("docspace.r13.backToHomeBtn"), "ds-btn-ghost", () => {
        this.recoverFromInvalidFolderDeepLink(true);
      });
      homeBtn.dataset.action = "back-to-home";
      actions.appendChild(homeBtn);
    }
  }

  private recoverFromInvalidFolderDeepLink(resetToHome: boolean): void {
    this.clearExternalLinkContextIfActive();
    this.viewLoadSeq += 1;
    this.viewLoadErrorMessage = "";
    this.pendingDeepLinkSectionAlign = false;
    this.activeFolderId = "";
    if (resetToHome) {
      const homeSec: WorkspaceSectionId = this.currentUser?.capabilities.hasPersonalSpace ? "overview" : "rooms";
      this.activeSection = homeSec;
      this.lastMainSection = homeSec;
      this.secondaryMode = null;
      this.activeSubTab = "";
    }
    this.syncAuthenticatedRouteToUrl(this.activeSection, "", "replace");
    void this.refreshActiveView();
  }

  private isAiChatAllowedInCurrentContext(): boolean {
    if (this.governance?.aiServicesEnabled === false) return false;
    if (this.isAnonymousExternalLinkSession()) return false;
    if (this.currentUser?.portalType === "guest") return false;
    return this.activeSection !== "trash" && this.activeSection !== "archive";
  }

  private revealNewlyCreatedEntryIfFilteredOut(entryTitle: string): void {
    const cleanQuery = normalizeSearchKeywordNfc(this.filterQuery);
    if (!cleanQuery) return;
    if (matchesFileSearchQuery(entryTitle, cleanQuery)) return;
    this.filterQuery = "";
    this.resetSearchDebounceState();
    const searchInput = this.rootEl?.querySelector<HTMLInputElement>(".ds-search-input");
    if (searchInput) searchInput.value = "";
    showDocSpaceToast(
      trWorkspaceText(
        "docspace.r6.searchClearedForNewItem",
        "新增项目不匹配当前搜索词，已自动清空搜索过滤以展示最新内容",
        "Cleared active search filter to reveal the newly added item"
      ),
      false
    );
  }

  private hasActiveFilterCriteria(): boolean {
    if (this.filterQuery.trim().length > 0) return true;
    if (!this.isRoomRootWithoutTypeFilter() && this.typeFilter !== "all") return true;
    return Boolean(this.activeRoomGroupId) || Boolean(this.activeRoomTag);
  }

  private clearAllActiveFilters(): void {
    this.filterQuery = "";
    this.resetSearchDebounceState();
    this.typeFilter = "all";
    this.activeRoomGroupId = "";
    this.activeRoomTag = "";
    this.pruneInvisibleSelections();
    this.rerenderPreservingScroll();
  }

  private navigateToCreatedRoom(createdRoom: FolderEntry): void {
    const rType = createdRoom.rootRoomType || createdRoom.folderType;
    const nextSec: WorkspaceSectionId =
      rType === "filling_forms_room" ? "forms" : rType === "ai_room" ? "aiagents" : "rooms";
    this.secondaryMode = null;
    this.activeSubTab = "";
    this.activeSection = nextSec;
    this.lastMainSection = nextSec;
    this.enterSubfolderView(createdRoom.id);
  }

  private buildRoomGroupAndGovCallbacks() {
    const canManageGroups = this.canMutateRoomGroups();
    return {
      roomGroups: this.roomGroups,
      onCreateRoomGroup: canManageGroups ? () => this.openCreateRoomGroupDialog() : undefined,
      canCreateRooms: Boolean(this.currentUser?.capabilities.canCreateRooms),
      canManagePortal: Boolean(this.currentUser?.capabilities.canManagePortal),
      canManageRoomGroups: canManageGroups,
      hasPersonalSpace: Boolean(this.currentUser?.capabilities.hasPersonalSpace),
      onNavigateCreatedRoom: (createdRoom: FolderEntry) => this.navigateToCreatedRoom(createdRoom),
      onTrackFolderRoomCopyOp: (createdOp: AsyncOperationRecord | null | undefined, createdRoom: FolderEntry) =>
        this.trackFolderToRoomAsyncCopy(createdOp, createdRoom),
      allowExternalShare: this.allowExternalShare,
      allowMemberInvitations: this.allowMemberInvitations
    };
  }

  private buildCenterCallbacks() {
    const targetFolderId = this.currentListing.currentFolder?.id ?? "";
    const isWritable = this.isWritableDirectoryContext();
    const isSelector = this.sdkMode === "file-selector" || this.sdkMode === "room-selector";
    const isAnon = this.isAnonymousExternalLinkSession();
    const canInternalMove = !isAnon && !isSelector && this.activeSection !== "trash" && this.activeSection !== "archive";
    const allKnownFolders = [...this.currentListing.folders, ...(this.deepSearchListing?.folders ?? [])];
    return {
      ...this.buildPrimaryActionCallbacks(canInternalMove),
      ...this.buildLocationAndAiCallbacks(!isSelector),
      ...this.buildRoomGroupAndGovCallbacks(),
      sdkMode: this.sdkMode,
      isAnonymousSession: isAnon,
      isRoomDenyDownload: this.activeRoomDenyDownload,
      vdrIndexMap: this.vdrIndexMap,
      isVdrReorderMode: this.isVdrReorderMode,
      onMoveVdrItem: (entryType: "folder" | "file", entryId: string, delta: -1 | 1) => this.moveVdrEntryLocally(entryType, entryId, delta),
      writableTargetFolderId: isWritable ? targetFolderId : "",
      mountedPlugins: this.mountedPlugins,
      mountedStorages: this.mountedStorages,
      allKnownFolders,
      currentUserId: this.currentUser?.id,
      lastReadAtMs: this.lastReadAtMs,
      readFileIds: this.readFileIds,
      isWritableView: isWritable,
      hasActiveFilter: this.hasActiveFilterCriteria(),
      onClearFilters: () => this.clearAllActiveFilters(),
      bulkActionBarSpec: this.buildBulkActionBarSpec(),
      onOpenNewMenuFromAnchor: targetFolderId ? (anchorEl: HTMLElement) => this.openNewContentPopover(anchorEl, targetFolderId) : undefined,
      onTriggerUploadFiles: targetFolderId ? () => this.promptLocalFilesForFolder(targetFolderId) : undefined,
      onMutated: () => {
        void this.refreshPersonalQuotaBytes();
        void this.refreshActiveView();
      }
    };
  }

  private buildLocationAndAiCallbacks(allowAiHere: boolean) {
    const canAskAi = allowAiHere && this.isAiChatAllowedInCurrentContext();
    const canShowOpenLocation =
      this.activeSection === "recent" ||
      this.activeSection === "favorites" ||
      this.activeSection === "share" ||
      this.activeSection === "templates" ||
      Boolean(this.filterQuery.trim());
    return {
      onAskAiForFile: canAskAi
        ? (file: FileEntry, customPrompt?: string) =>
            this.openWorkspaceAiChat(
              file.title,
              this.resolvePreferredAiSaveFolderId() || file.folderId,
              file.id,
              customPrompt || t("docspace.aiForms.presetSummarize")
            )
        : undefined,
      onOpenFileLocation: (file: FileEntry) => void this.openFileParentLocation(file),
      onOpenFolderLocation: (folder: FolderEntry) => void this.openFolderParentLocation(folder),
      canShowOpenLocation
    };
  }

  private buildPrimaryActionCallbacks(canInternalMove: boolean) {
    return {
      isSelectorMode: this.sdkMode === "room-selector" || this.sdkMode === "file-selector",
      onOpenFolder: (fid: string) => this.enterSubfolderView(fid),
      onOpenFileInEditor: (file: FileEntry) => void this.openFileForEditing(file),
      onSelectEntry: (ref: SelectedItemRef) => this.selectEntryInPlace(ref, undefined, false),
      onEntrySurfaceClick: (ref: SelectedItemRef, modifiers: { shiftKey: boolean; metaOrCtrlKey: boolean }) =>
        this.handleEntrySurfaceClick(ref, modifiers),
      onEntryCheckboxInteract: (ref: SelectedItemRef, checked: boolean, shiftKey: boolean) =>
        this.handleEntryCheckboxInteract(ref, checked, shiftKey),
      onOpenDetailsInspector: (ref: SelectedItemRef) => this.selectEntryInPlace(ref, "info", true),
      onOpenShareInspector: (ref: SelectedItemRef) => this.selectEntryInPlace(ref, "share", true),
      onOpenVersionsInspector: (ref: SelectedItemRef) => this.selectEntryInPlace(ref, "versions", true),
      onToggleMultiSelectFile: (entryId: string, checked: boolean) => this.toggleSingleFileCheck(entryId, checked),
      onToggleSelectAllFiles: (checked: boolean) => this.toggleAllVisibleFilesCheck(checked),
      onInternalDropMove: canInternalMove ? (entryIds: string[], destId: string) => this.handleInternalDropMove(entryIds, destId) : undefined,
      onQuickCreateRoom: (rt: RoomType) => this.promptAndCreateRoom(rt),
      onToggleSort: (field: ListSortField) => this.toggleSortOrder(field),
      onCanvasContextMenu: (posX: number, posY: number) => this.openCanvasContextMenu(posX, posY)
    };
  }

  private buildBulkActionBarSpec(): BulkActionBarSpec {
    const clearCb = (): void => this.clearAllMultiSelectedEntries();
    const isSelector = this.sdkMode === "room-selector" || this.sdkMode === "file-selector";
    if (this.isNonFileSection() || this.activeSection === "archive" || this.isVdrReorderMode || isSelector) {
      return { isHidden: true, onClearSelection: clearCb, actions: [] };
    }
    if (this.isAnonymousExternalLinkSession()) {
      return this.buildAnonymousBulkActionBarSpec(clearCb);
    }
    if (this.activeSection === "trash") {
      return {
        isHidden: false,
        onClearSelection: clearCb,
        actions: [
          { id: "restore", label: trWorkspaceText("docspace.r5.bulkRestore", "批量还原", "Restore Selected"), variantClass: "ds-btn-primary", onClick: () => void this.triggerBulkOp("restore") },
          { id: "purge", label: trWorkspaceText("docspace.r5.bulkPurge", "批量彻底删除", "Delete Permanently"), variantClass: "ds-btn-danger", onClick: () => this.confirmBulkPurgeChecked() }
        ]
      };
    }
    return {
      isHidden: false,
      onClearSelection: clearCb,
      actions: this.buildPermittedRegularBulkActions()
    };
  }

  private canCopyRefOutOfCurrentSpace(ref: SelectedItemRef): boolean {
    if (this.activeRoomDenyDownload) return false;
    const selfDeny = Boolean((ref.item as { isDenyDownload?: boolean }).isDenyDownload);
    if (selfDeny || !ref.item.capabilities?.canDownload) return false;
    return ref.kind === "file" || !ref.item.folderType.endsWith("_room");
  }

  private buildPermittedRegularBulkActions(): BulkActionBarSpec["actions"] {
    const selectedRefs = this.collectCheckedEntryRefs();
    if (selectedRefs.length === 0) return [];
    const canMoveAny = selectedRefs.some(
      (ref) => this.canMutateDeleteOrMoveRef(ref) && (ref.kind === "file" || !ref.item.folderType.endsWith("_room"))
    );
    const canCopyAny = selectedRefs.some((ref) => this.canCopyRefOutOfCurrentSpace(ref));
    const canZipAny = !this.activeRoomDenyDownload && selectedRefs.some((ref) => Boolean(ref.item.capabilities?.canDownload));
    const canDeleteAny = selectedRefs.some((ref) => this.canMutateDeleteOrMoveRef(ref));
    const actions: Array<{ id: string; label: string; variantClass: string; onClick: () => void }> = [];
    if (canMoveAny) {
      actions.push({ id: "move", label: t("docspace.actions.bulkMove"), variantClass: "ds-btn-secondary", onClick: () => this.openBulkTransferModal("move") });
    }
    if (canCopyAny) {
      actions.push({ id: "copy", label: t("docspace.actions.bulkCopy"), variantClass: "ds-btn-secondary", onClick: () => this.openBulkTransferModal("copy") });
    }
    if (canZipAny) {
      actions.push({ id: "zip", label: t("docspace.actions.bulkZipDownload"), variantClass: "ds-btn-secondary", onClick: () => void this.triggerBulkOp("bulk_download") });
    }
    if (canDeleteAny) {
      actions.push({ id: "delete", label: t("docspace.actions.bulkDelete"), variantClass: "ds-btn-danger", onClick: () => this.confirmBulkDeleteChecked() });
    }
    return actions;
  }

  private collectCheckedEntryRefs(): SelectedItemRef[] {
    if (this.checkedFileIds.size === 0) return [];
    const refsById = new Map<string, SelectedItemRef>();
    for (const folderItem of [...this.currentListing.folders, ...(this.deepSearchListing?.folders ?? [])]) {
      if (this.checkedFileIds.has(folderItem.id) && !refsById.has(folderItem.id)) {
        refsById.set(folderItem.id, { kind: "folder", item: folderItem });
      }
    }
    for (const fileItem of [...this.currentListing.files, ...(this.deepSearchListing?.files ?? [])]) {
      if (this.checkedFileIds.has(fileItem.id) && !refsById.has(fileItem.id)) {
        refsById.set(fileItem.id, { kind: "file", item: fileItem });
      }
    }
    return [...refsById.values()];
  }

  private buildAnonymousBulkActionBarSpec(clearCb: () => void): BulkActionBarSpec {
    const curFolder = this.currentListing.currentFolder;
    const canAnonZip = Boolean(curFolder?.id && curFolder.capabilities.canDownload && !this.activeRoomDenyDownload);
    if (!canAnonZip || !curFolder) {
      return { isHidden: true, onClearSelection: clearCb, actions: [] };
    }
    return {
      isHidden: false,
      onClearSelection: clearCb,
      actions: [
        {
          id: "zip",
          label: t("docspace.actions.bulkZipDownload"),
          variantClass: "ds-btn-secondary",
          onClick: () => {
            void this.api
              .downloadFolderOrSelectionZip(curFolder.id, [...this.checkedFileIds], `${curFolder.title || "shared"}.zip`)
              .catch(notifyRequestError);
          }
        }
      ]
    };
  }

  private clearAllMultiSelectedEntries(): void {
    this.checkedFileIds.clear();
    this.lastSelectionAnchorKey = null;
    this.syncCheckedStateToDomInPlace();
    this.notifySdkSelectorParentIfActive();
  }

  private notifySdkSelectorParentIfActive(): void {
    if (this.sdkMode === "room-selector" || this.sdkMode === "file-selector") {
      emitSdkSelectionToParent(this.sdkFrameId, this.collectSdkSelectionItems());
    }
  }

  private collectOrderedVisibleEntries(): Array<{ key: string; id: string; selectable: boolean; ref: SelectedItemRef }> {
    const filtered = this.buildFilteredListing();
    const isTrash = this.activeSection === "trash";
    const isRoomSelector = this.sdkMode === "room-selector";
    const list: Array<{ key: string; id: string; selectable: boolean; ref: SelectedItemRef }> = [];
    for (const folderItem of filtered.folders) {
      list.push({
        key: `folder:${folderItem.id}`,
        id: folderItem.id,
        selectable: isSelectableFolderEntry(folderItem, isTrash, isRoomSelector),
        ref: { kind: "folder", item: folderItem }
      });
    }
    for (const fileItem of filtered.files) {
      list.push({
        key: `file:${fileItem.id}`,
        id: fileItem.id,
        selectable: true,
        ref: { kind: "file", item: fileItem }
      });
    }
    return list;
  }

  private handleEntrySurfaceClick(
    ref: SelectedItemRef,
    modifiers: { shiftKey: boolean; metaOrCtrlKey: boolean }
  ): void {
    const entryKey = `${ref.kind}:${ref.item.id}`;
    this.focusedEntryKey = entryKey;
    const isRoomSelector = this.sdkMode === "room-selector";
    if (modifiers.shiftKey) {
      this.selectEntryInPlace(ref, undefined, false);
      this.applyRangeCheckBetweenKeys(this.lastSelectionAnchorKey ?? entryKey, entryKey, true);
      if (!this.lastSelectionAnchorKey) this.lastSelectionAnchorKey = entryKey;
      this.notifySdkSelectorParentIfActive();
      return;
    }
    if (modifiers.metaOrCtrlKey || (isRoomSelector && ref.kind === "folder")) {
      this.selectEntryInPlace(ref, undefined, false);
      const isSelectable = ref.kind === "file" || isSelectableFolderEntry(ref.item, this.activeSection === "trash", isRoomSelector);
      if (isSelectable) {
        const nextChecked = !this.checkedFileIds.has(ref.item.id);
        if (nextChecked) this.checkedFileIds.add(ref.item.id);
        else this.checkedFileIds.delete(ref.item.id);
        this.lastSelectionAnchorKey = entryKey;
        this.syncCheckedStateToDomInPlace();
        this.notifySdkSelectorParentIfActive();
      }
      return;
    }
    this.lastSelectionAnchorKey = entryKey;
    this.selectEntryInPlace(ref, undefined, false);
  }

  private handleEntryCheckboxInteract(ref: SelectedItemRef, checked: boolean, shiftKey: boolean): void {
    const entryKey = `${ref.kind}:${ref.item.id}`;
    this.focusedEntryKey = entryKey;
    if (shiftKey && this.lastSelectionAnchorKey) {
      this.applyRangeCheckBetweenKeys(this.lastSelectionAnchorKey, entryKey, checked);
      this.notifySdkSelectorParentIfActive();
      return;
    }
    this.lastSelectionAnchorKey = entryKey;
    if (checked) this.checkedFileIds.add(ref.item.id);
    else this.checkedFileIds.delete(ref.item.id);
    this.syncCheckedStateToDomInPlace();
    this.notifySdkSelectorParentIfActive();
  }

  private applyRangeCheckBetweenKeys(anchorKey: string, targetKey: string, targetChecked: boolean): void {
    const ordered = this.collectOrderedVisibleEntries();
    const anchorIdx = ordered.findIndex((entry) => entry.key === anchorKey);
    const targetIdx = ordered.findIndex((entry) => entry.key === targetKey);
    if (targetIdx < 0) return;
    const startIdx = anchorIdx < 0 ? targetIdx : Math.min(anchorIdx, targetIdx);
    const endIdx = anchorIdx < 0 ? targetIdx : Math.max(anchorIdx, targetIdx);
    for (let i = startIdx; i <= endIdx; i += 1) {
      const entry = ordered[i]!;
      if (!entry.selectable) continue;
      if (targetChecked) this.checkedFileIds.add(entry.id);
      else this.checkedFileIds.delete(entry.id);
    }
    this.syncCheckedStateToDomInPlace();
  }

  private syncCheckedStateToDomInPlace(): void {
    if (!this.rootEl) return;
    this.rootEl.querySelectorAll<HTMLInputElement>("input[data-entry-checkbox]").forEach((chkEl) => {
      const id = chkEl.dataset.entryCheckbox ?? "";
      chkEl.checked = this.checkedFileIds.has(id);
    });
    const selectableIds = this.collectVisibleSelectableIds();
    let checkedCount = 0;
    for (const id of selectableIds) {
      if (this.checkedFileIds.has(id)) checkedCount += 1;
    }
    const allChecked = selectableIds.length > 0 && checkedCount === selectableIds.length;
    const isIndeterminate = selectableIds.length > 0 && checkedCount > 0 && checkedCount < selectableIds.length;
    this.rootEl.querySelectorAll<HTMLInputElement>('input[data-ds-select-all="true"]').forEach((chk) => {
      chk.checked = allChecked;
      chk.indeterminate = isIndeterminate;
      chk.setAttribute("aria-checked", isIndeterminate ? "mixed" : String(allChecked));
    });
    const stageContainer = this.rootEl.querySelector<HTMLElement>(".ds-entries-container");
    if (stageContainer && !this.isNonFileSection()) {
      syncBulkActionBarInContainer(stageContainer, this.checkedFileIds.size, this.buildBulkActionBarSpec());
    }
  }

  private handleInternalDropMove(entryIds: string[], destFolderId: string): void {
    const curFolderId = this.currentListing.currentFolder?.id ?? "";
    if (!destFolderId || destFolderId === curFolderId) return;
    const allFiles = [...this.currentListing.files, ...(this.deepSearchListing?.files ?? [])];
    const knownFolders = [...this.currentListing.folders, ...(this.deepSearchListing?.folders ?? [])];
    const fileMap = new Map(allFiles.map((fileItem) => [fileItem.id, fileItem]));
    const folderMap = new Map(knownFolders.map((folderItem) => [folderItem.id, folderItem]));
    let skippedNoPermCount = 0;
    const validIds = entryIds.filter((itemId) => {
      if (itemId === destFolderId) return false;
      const matchedFolder = folderMap.get(itemId);
      if (matchedFolder) {
        const canMoveFolder =
          this.canMutateDeleteOrMoveRef({ kind: "folder", item: matchedFolder }) &&
          !matchedFolder.folderType.endsWith("_room");
        if (!canMoveFolder) skippedNoPermCount += 1;
        return canMoveFolder;
      }
      const matchedFile = fileMap.get(itemId);
      if (matchedFile && !this.canMutateDeleteOrMoveRef({ kind: "file", item: matchedFile })) {
        skippedNoPermCount += 1;
        return false;
      }
      return true;
    });
    if (skippedNoPermCount > 0) {
      showDocSpaceToast(t("docspace.r17.dragMoveSkippedNoPermToast", { count: skippedNoPermCount }), validIds.length === 0);
    }
    if (validIds.length === 0) return;
    const hasDraggedFolder = hasActiveInternalDraggedFolder() || validIds.some((id) => folderMap.has(id));
    const destFolder = folderMap.get(destFolderId);
    if (hasDraggedFolder && destFolder?.folderType === "ai_knowledge") return;
    void executeTransferEntriesWithConflictCheck(this.api, "move", validIds, destFolderId, () => {
      this.checkedFileIds.clear();
      void this.refreshPersonalQuotaBytes();
      void this.refreshActiveView();
    }).catch(notifyRequestError);
  }

  private applyFolderNavigationStateReset(fid: string): void {
    this.viewLoadSeq += 1;
    this.viewLoadErrorMessage = "";
    this.pendingDeepLinkSectionAlign = false;
    const isExtFolderSession = Boolean(this.externalLinkRootFolderId);
    const resolvedFid = isExtFolderSession && !fid ? this.externalLinkRootFolderId : fid;
    this.activeFolderId = resolvedFid;
    if (isExtFolderSession) {
      this.syncExternalLinkSubfolderUrl(resolvedFid, "push");
    } else if (this.sdkMode) {
      this.syncSdkFolderRouteToUrl(resolvedFid);
    } else {
      this.syncAuthenticatedRouteToUrl(this.activeSection, resolvedFid, "push");
    }
    this.isVdrReorderMode = false;
    this.vdrReorderSnapshot = null;
    this.isSavingVdrOrder = false;
    this.selectedRef = null;
    this.checkedFileIds.clear();
    this.lastSelectionAnchorKey = null;
    this.focusedEntryKey = "";
    this.filterQuery = "";
    this.resetSearchDebounceState();
    this.typeFilter = "all";
    this.hasUserSortedManually = false;
    this.notifySdkSelectorParentIfActive();
  }

  private enterSubfolderView(fid: string): void {
    if (this.sdkMode === "room-selector") return;
    this.applyFolderNavigationStateReset(fid);
    void this.refreshActiveView();
  }

  private syncExternalLinkSubfolderUrl(targetFolderId: string, mode: "push" | "replace" = "push"): void {
    if (typeof window === "undefined" || !this.externalLinkRootFolderId) return;
    const nextUrl = new URL(window.location.href);
    if (targetFolderId && targetFolderId !== this.externalLinkRootFolderId) {
      nextUrl.searchParams.set("rootFolderId", this.externalLinkRootFolderId);
      nextUrl.searchParams.set("folderId", targetFolderId);
      nextUrl.searchParams.set("subFolderId", targetFolderId);
    } else {
      nextUrl.searchParams.delete("rootFolderId");
      nextUrl.searchParams.delete("subFolderId");
      nextUrl.searchParams.set("folderId", this.externalLinkRootFolderId);
    }
    const nextHref = nextUrl.toString();
    if (nextHref === window.location.href) return;
    if (mode === "push") {
      window.history?.pushState?.({}, "", nextHref);
    } else {
      window.history?.replaceState?.({}, "", nextHref);
    }
  }

  private collectVisibleSelectableIds(): string[] {
    const filtered = this.buildFilteredListing();
    const isTrash = this.activeSection === "trash";
    const isRoomSelector = this.sdkMode === "room-selector";
    const ids: string[] = [];
    for (const folderItem of filtered.folders) {
      if (isSelectableFolderEntry(folderItem, isTrash, isRoomSelector)) ids.push(folderItem.id);
    }
    for (const fileItem of filtered.files) {
      ids.push(fileItem.id);
    }
    return ids;
  }

  private toggleSingleFileCheck(entryId: string, checked: boolean): void {
    if (checked) this.checkedFileIds.add(entryId);
    else this.checkedFileIds.delete(entryId);
    this.syncCheckedStateToDomInPlace();
    this.notifySdkSelectorParentIfActive();
  }

  private toggleAllVisibleFilesCheck(checked: boolean): void {
    if (checked) {
      for (const entryId of this.collectVisibleSelectableIds()) {
        this.checkedFileIds.add(entryId);
      }
    } else {
      this.checkedFileIds.clear();
      this.lastSelectionAnchorKey = null;
    }
    this.syncCheckedStateToDomInPlace();
    if (this.isInspectorOpen) {
      const inspector = this.rootEl?.querySelector<HTMLElement>(".ds-inspector");
      if (inspector && inspector.childElementCount === 0) {
        this.mountInspectorInto(inspector);
      }
    }
    this.notifySdkSelectorParentIfActive();
  }

  private toggleSortOrder(field: ListSortField): void {
    this.hasUserSortedManually = true;
    if (this.sortField === field) {
      this.sortDir = this.sortDir === "asc" ? "desc" : "asc";
    } else {
      this.sortField = field;
      this.sortDir = "asc";
    }
    this.rerenderPreservingScroll();
  }

  private openCanvasContextMenu(posX: number, posY: number): void {
    const targetFolder = this.currentListing.currentFolder;
    if (!targetFolder || this.isVdrReorderMode || !this.isWritableDirectoryContext()) return;
    const folderId = targetFolder.id;
    const makeDoc = (labelKey: string, defaultKey: string): (() => void) => () => {
      this.promptCreateAndOpenDocument(folderId, t(labelKey), t(defaultKey));
    };
    const entries: ContextMenuEntry[] = [
      ctxItem("canvas-new-writer", t("docspace.actions.newWriter"), createActionSvgIcon("plus", 15), makeDoc("docspace.actions.newWriter", "docspace.defaults.docWriter")),
      ctxItem("canvas-new-et", t("docspace.actions.newEt"), createActionSvgIcon("plus", 15), makeDoc("docspace.actions.newEt", "docspace.defaults.docEt")),
      ctxItem("canvas-new-wpp", t("docspace.actions.newWpp"), createActionSvgIcon("plus", 15), makeDoc("docspace.actions.newWpp", "docspace.defaults.docWpp")),
      ctxItem("canvas-new-pdf", t("docspace.actions.newPdf"), createActionSvgIcon("plus", 15), makeDoc("docspace.actions.newPdf", "docspace.defaults.docPdf"))
    ];
    if (!this.isAiKnowledgeDirectory()) {
      entries.push(
        ctxSep("sep-canvas-1"),
        ctxItem("canvas-new-folder", t("docspace.actions.newFolder"), createActionSvgIcon("folder", 15), () => this.openCreateFolderDialog(folderId))
      );
    }
    openContextMenuAt(posX, posY, entries);
  }

  private promptCreateAndOpenDocument(folderId: string, modalTitle: string, defaultFileName: string): void {
    openSingleInputModal(modalTitle, t("docspace.actions.colName"), defaultFileName, defaultFileName, async (name) => {
      const created = await this.api.createBlankDocument(folderId, name, "duplicate");
      this.revealNewlyCreatedEntryIfFilteredOut(created.title);
      await this.openFileForEditing(created);
    });
  }

  private openCreateFolderDialog(folderId: string): void {
    openSingleInputModal(
      t("docspace.actions.newFolder"),
      t("docspace.actions.newFolder"),
      t("docspace.defaults.folderName"),
      t("docspace.defaults.folderName"),
      async (name) => {
        const created = await this.api.createSubfolder(folderId, name);
        this.revealNewlyCreatedEntryIfFilteredOut(created.title);
        await this.refreshActiveView();
      }
    );
  }

  private mergeDeepSearchEntries(
    baseFolders: FolderEntry[],
    baseFiles: FileEntry[],
    query: string,
    effectiveType: EntryTypeFilter,
    activeGroup?: RoomGroupRecord
  ): void {
    if (!query || !this.deepSearchListing) return;
    const seenFolderIds = new Set(baseFolders.map((item) => item.id));
    for (const folderItem of this.deepSearchListing.folders) {
      if (seenFolderIds.has(folderItem.id) || !matchesFolderSearchQuery(folderItem, query)) continue;
      if (activeGroup && !activeGroup.roomIds.includes(folderItem.id)) continue;
      if (this.activeRoomTag && !(this.roomTagsMap[folderItem.id] ?? []).includes(this.activeRoomTag)) continue;
      if (!this.matchesSubTabScope(folderItem.rootFolderType, folderItem.folderType, folderItem.rootRoomId, folderItem.rootRoomType)) continue;
      if (effectiveType !== "all" && effectiveType !== "folder") continue;
      seenFolderIds.add(folderItem.id);
      baseFolders.push(folderItem);
    }
    const seenFileIds = new Set(baseFiles.map((item) => item.id));
    for (const fileItem of this.deepSearchListing.files) {
      if (seenFileIds.has(fileItem.id) || !matchesFileSearchQuery(fileItem.title, query)) continue;
      if (!this.matchesSubTabScope(fileItem.rootFolderType, "", fileItem.rootRoomId, fileItem.rootRoomType)) continue;
      if (effectiveType !== "all" && fileItem.componentKind !== effectiveType) continue;
      seenFileIds.add(fileItem.id);
      baseFiles.push(fileItem);
    }
  }

  private computeFilteredListingSignature(
    query: string,
    effectiveType: EntryTypeFilter,
    activeGroup: RoomGroupRecord | undefined
  ): string {
    return [
      this.isVdrReorderMode ? "1" : "0",
      query,
      effectiveType,
      this.sortField,
      this.sortDir,
      this.hasUserSortedManually ? "1" : "0",
      this.activeSection,
      this.activeSubTab,
      this.activeFolderId,
      this.activeRoomGroupId,
      activeGroup ? activeGroup.roomIds.join(",") : "",
      this.activeRoomTag,
      this.sdkMode,
      String(this.vdrIndexMap.size)
    ].join("\u001f");
  }

  private tryReadMemoizedFilteredListing(keySignature: string): FolderListing | null {
    const memo = this.filteredListingMemo;
    if (!memo || memo.keySignature !== keySignature) return null;
    if (
      memo.foldersRef !== this.currentListing.folders ||
      memo.foldersLen !== this.currentListing.folders.length ||
      memo.filesRef !== this.currentListing.files ||
      memo.filesLen !== this.currentListing.files.length ||
      memo.crumbsRef !== this.currentListing.breadcrumbs ||
      memo.currentFolderRef !== this.currentListing.currentFolder ||
      memo.deepFoldersRef !== this.deepSearchListing?.folders ||
      memo.deepFilesRef !== this.deepSearchListing?.files ||
      memo.roomTagsRef !== this.roomTagsMap
    ) {
      return null;
    }
    return memo.result;
  }

  private filterCurrentFoldersAndFiles(
    query: string,
    effectiveType: EntryTypeFilter,
    activeGroup: RoomGroupRecord | undefined
  ): { folders: FolderListing["folders"]; files: FolderListing["files"] } {
    const onlyPublicRoomRoot = this.sdkMode === "public-room" && !this.activeFolderId;
    const folders = this.currentListing.folders.filter((item) => {
      if (onlyPublicRoomRoot && item.folderType !== "public_room") return false;
      if (query && !matchesFolderSearchQuery(item, query)) return false;
      if (activeGroup && !activeGroup.roomIds.includes(item.id)) return false;
      if (this.activeRoomTag && !(this.roomTagsMap[item.id] ?? []).includes(this.activeRoomTag)) return false;
      if (!this.matchesSubTabScope(item.rootFolderType, item.folderType, item.rootRoomId, item.rootRoomType)) return false;
      return effectiveType === "all" || effectiveType === "folder";
    });
    const files = this.currentListing.files.filter((item) => {
      if (query && !matchesFileSearchQuery(item.title, query)) return false;
      if (!this.matchesSubTabScope(item.rootFolderType, "", item.rootRoomId, item.rootRoomType)) return false;
      return effectiveType === "all" || item.componentKind === effectiveType;
    });
    return { folders, files };
  }

  private storeFilteredListingMemo(keySignature: string, result: FolderListing): void {
    this.filteredListingMemo = {
      keySignature,
      foldersRef: this.currentListing.folders,
      foldersLen: this.currentListing.folders.length,
      filesRef: this.currentListing.files,
      filesLen: this.currentListing.files.length,
      crumbsRef: this.currentListing.breadcrumbs,
      currentFolderRef: this.currentListing.currentFolder,
      deepFoldersRef: this.deepSearchListing?.folders,
      deepFilesRef: this.deepSearchListing?.files,
      roomTagsRef: this.roomTagsMap,
      result
    };
  }

  private buildFilteredListing(): FolderListing {
    if (this.isVdrReorderMode) {
      return {
        currentFolder: this.currentListing.currentFolder,
        breadcrumbs: this.currentListing.breadcrumbs,
        folders: [...this.currentListing.folders],
        files: [...this.currentListing.files]
      };
    }
    const query = normalizeSearchKeywordNfc(this.filterQuery);
    const effectiveType: EntryTypeFilter = this.isRoomRootWithoutTypeFilter() ? "all" : this.typeFilter;
    const activeGroup = this.activeRoomGroupId ? this.roomGroups.find((grp) => grp.id === this.activeRoomGroupId) : undefined;
    const keySignature = this.computeFilteredListingSignature(query, effectiveType, activeGroup);
    const cachedResult = this.tryReadMemoizedFilteredListing(keySignature);
    if (cachedResult) return cachedResult;

    const { folders, files } = this.filterCurrentFoldersAndFiles(query, effectiveType, activeGroup);
    this.mergeDeepSearchEntries(folders, files, query, effectiveType, activeGroup);
    this.sortFilteredItemsInPlace(folders, files);
    const result: FolderListing = {
      currentFolder: this.currentListing.currentFolder,
      breadcrumbs: this.currentListing.breadcrumbs,
      folders,
      files
    };
    this.storeFilteredListingMemo(keySignature, result);
    return result;
  }

  private sortFilteredItemsInPlace(folders: FolderListing["folders"], files: FolderListing["files"]): void {
    const preserveVdrOrder = this.isVdrReorderMode || (this.vdrIndexMap.size > 0 && !this.hasUserSortedManually);
    if (preserveVdrOrder) return;
    folders.sort((left, right) => {
      if (Boolean(left.isPinned) !== Boolean(right.isPinned)) return left.isPinned ? -1 : 1;
      return this.compareEntries(left.title, left.effectiveRole, left.usedBytes, left.updatedAt, right.title, right.effectiveRole, right.usedBytes, right.updatedAt);
    });
    files.sort((left, right) =>
      this.compareEntries(left.title, left.effectiveRole, left.sizeBytes, left.updatedAt, right.title, right.effectiveRole, right.sizeBytes, right.updatedAt)
    );
  }

  private matchesSubTabScope(rootFolderType: string, folderType: string, rootRoomId?: string, rootRoomType?: string): boolean {
    if (!this.activeSubTab || this.activeFolderId) return true;
    const effRoomType = rootRoomType || (folderType.endsWith("_room") ? folderType : "");
    if (this.activeSubTab.startsWith("forms-")) {
      return effRoomType === "filling_forms_room" || rootFolderType === "forms_root";
    }
    if (this.activeSubTab.startsWith("agents-")) {
      return effRoomType === "ai_room" || rootFolderType === "ai_agents_root" || folderType === "ai_knowledge" || folderType === "ai_chat_outputs";
    }
    if (this.activeSubTab.startsWith("rooms-")) {
      const isRoomScoped = Boolean(rootRoomId) || rootFolderType === "virtual_rooms_root" || folderType.endsWith("_room");
      return isRoomScoped && effRoomType !== "ai_room" && effRoomType !== "filling_forms_room";
    }
    return true;
  }

  private compareEntries(
    leftName: string,
    leftRole: string,
    leftSize: number,
    leftTime: string,
    rightName: string,
    rightRole: string,
    rightSize: number,
    rightTime: string
  ): number {
    const mult = this.sortDir === "asc" ? 1 : -1;
    if (this.sortField === "role") return leftRole.localeCompare(rightRole) * mult;
    if (this.sortField === "size") return ((leftSize || 0) - (rightSize || 0)) * mult;
    if (this.sortField === "updated") return leftTime.localeCompare(rightTime) * mult;
    return leftName.localeCompare(rightName, undefined, { numeric: true }) * mult;
  }

  private tryRenderAdminSection(stageBody: HTMLElement): boolean {
    if (this.activeSection !== "accounts" && this.activeSection !== "settings" && this.activeSection !== "devtools") {
      return false;
    }
    if (customManagementRenderer && this.currentUser) {
      void customManagementRenderer(
        stageBody,
        this.api,
        this.currentUser,
        this.activeSection,
        this.activeSubTab,
        (nextSubTab) => this.navigateToSection(this.activeSection, nextSubTab)
      );
    }
    return true;
  }

  private selectEntryInPlace(ref: SelectedItemRef, preferredTab?: InspectorTabId, openDrawer = false): void {
    this.selectedRef = ref;
    this.focusedEntryKey = `${ref.kind}:${ref.item.id}`;
    if (ref.kind === "file" && ref.item.shareLinkToken && !this.api.getFileShareCredential(ref.item.id)) {
      this.api.rememberFileShareCredential(ref.item.id, ref.item.shareLinkToken);
    }
    if (preferredTab) this.inspectorTab = preferredTab;
    if (openDrawer) {
      closeWorkspaceAiChatDrawer();
      this.isInspectorOpen = true;
    }
    if (!this.rootEl) return;
    this.rootEl.querySelectorAll<HTMLElement>(".ds-entry-row, .ds-grid-card").forEach((node) => {
      node.classList.toggle("selected", node.dataset.entryId === ref.item.id);
    });
    if (!this.isInspectorOpen) return;
    const grid = this.rootEl.querySelector<HTMLElement>(".ds-workspace-grid");
    grid?.classList.add("has-inspector");
    this.syncInspectorBackdrop(grid, true);
    this.rootEl.querySelector<HTMLElement>(".ds-inspector-toggle-btn")?.classList.add("is-active");
    const inspector = this.rootEl.querySelector<HTMLElement>(".ds-inspector");
    if (inspector) this.mountInspectorInto(inspector);
  }

  private buildCenterToolbar(): HTMLElement {
    const bar = Object.assign(document.createElement("header"), { className: "ds-toolbar" });
    const leftGroup = Object.assign(document.createElement("div"), { className: "ds-stage-title-wrap" });
    if (!this.isNonFileSection()) {
      const crumbNav = Object.assign(document.createElement("nav"), { className: "ds-breadcrumbs" });
      const lockRoot = this.externalLinkRootFolderId || "";
      const canDropCrumb = !this.externalLinkRootFolderId && !this.isAnonymousExternalLinkSession() && !this.isVdrReorderMode && this.activeSection !== "trash" && this.activeSection !== "archive";
      const allKnownFolders = [...this.currentListing.folders, ...(this.deepSearchListing?.folders ?? [])];
      renderBreadcrumbsBar(
        crumbNav,
        this.resolveActiveSectionTitle(),
        this.currentListing,
        (fid) => this.enterSubfolderView(fid),
        () => this.enterSubfolderView(""),
        lockRoot,
        canDropCrumb ? (entryIds, destId) => this.handleInternalDropMove(entryIds, destId) : undefined,
        {
          activeSection: this.activeSection,
          canWriteRoot: this.activeSection === "my" && Boolean(this.currentUser?.capabilities.hasPersonalSpace),
          allFolders: allKnownFolders
        }
      );
      leftGroup.appendChild(crumbNav);
    } else {
      leftGroup.appendChild(Object.assign(document.createElement("h2"), { className: "ds-stage-title", textContent: this.resolveStageHeaderTitle() }));
    }
    this.appendToolbarLeftContextualActions(leftGroup);
    bar.append(leftGroup, this.buildToolbarRightControls());
    return bar;
  }

  private appendToolbarLeftContextualActions(leftGroup: HTMLElement): void {
    if (this.sdkMode === "room-selector" || this.sdkMode === "file-selector") {
      leftGroup.appendChild(this.makeBtn(t("docspace.contextMenu.sdkConfirmSelectBtn"), "ds-btn-primary", () => {
        const chosen = this.collectSdkSelectionItems();
        emitSdkSelectionToParent(this.sdkFrameId, chosen);
        showDocSpaceToast(`${t("docspace.contextMenu.sdkConfirmSelectBtn")} (${chosen.length})`, false);
      }));
    }
    if (this.activeSection === "trash") {
      const emptyBtn = this.makeBtn(t("docspace.actions.emptyTrash"), "ds-btn-danger", () => {
        openConfirmDangerModal(t("docspace.actions.emptyTrash"), t("docspace.actions.emptyTrashConfirmDesc"), t("docspace.actions.emptyTrash"), () => this.triggerBulkOp("empty_trash"));
      });
      emptyBtn.disabled = this.currentListing.files.length === 0 && this.currentListing.folders.length === 0;
      leftGroup.appendChild(emptyBtn);
    } else if (!this.isNonFileSection() && this.currentUser && this.hasUnreadFilesInCurrentView()) {
      leftGroup.appendChild(this.makeBtn(t("docspace.actions.markAllRead"), "ds-btn-ghost", () => this.markAllCurrentEntriesRead()));
    }
  }

  private markAllCurrentEntriesRead(): void {
    void this.api.request<{ lastReadAt: string }>("POST", "/api/v1/entries/mark-all-read").then((res) => {
      this.lastReadAtMs = Date.parse(res.lastReadAt) || Date.now();
      showDocSpaceToast(t("docspace.admin.actionDoneToast"), false);
      this.rerenderPreservingScroll();
    }).catch(notifyRequestError);
  }

  private hasUnreadFilesInCurrentView(): boolean {
    if (this.lastReadAtMs <= 0) return false;
    const myId = this.currentUser?.id ?? "";
    return this.currentListing.files.some((fileItem) => {
      if (Date.parse(fileItem.updatedAt) <= this.lastReadAtMs || this.readFileIds.has(fileItem.id)) return false;
      return !(myId && (fileItem.updatedBy === myId || (!fileItem.updatedBy && fileItem.ownerId === myId)));
    });
  }

  private resolveActiveSectionTitle(): string {
    const secParam = this.resolveSectionQueryParam();
    if (secParam === "@roomtemplates" || this.activeSubTab === "rooms-templates") {
      return trWorkspaceText("docspace.sections.roomTemplates", "房间模板", "Room Templates");
    }
    if (secParam === "@formtemplates" || this.activeSubTab === "forms-templates") {
      return trWorkspaceText("docspace.sections.formTemplates", "表单模板", "Form Templates");
    }
    return t(`docspace.sections.${this.activeSection}`);
  }

  private resolveStageHeaderTitle(): string {
    const subTitleMap: Record<string, string> = {
      people: "docspace.secondaryNav.accountsPeople",
      groups: "docspace.secondaryNav.accountsGroups",
      guests: "docspace.secondaryNav.accountsGuests",
      customization: "docspace.secondaryNav.settingsCustom",
      security: "docspace.secondaryNav.settingsSecurity",
      storage: "docspace.secondaryNav.settingsStorage",
      integration: "docspace.secondaryNav.settingsIntegration",
      backup: "docspace.secondaryNav.settingsBackup",
      overview: "docspace.secondaryNav.devOverview",
      sdk: "docspace.secondaryNav.devSdk",
      webhooks: "docspace.secondaryNav.devWebhooks",
      apikeys: "docspace.secondaryNav.devApiKeys",
      plugins: "docspace.secondaryNav.devPlugins"
    };
    if (this.secondaryMode && this.activeSubTab && subTitleMap[this.activeSubTab]) {
      return t(subTitleMap[this.activeSubTab]!);
    }
    if (this.currentListing.currentFolder && !this.isNonFileSection() && this.activeFolderId) {
      return formatFolderDisplayTitle(this.currentListing.currentFolder);
    }
    return this.resolveActiveSectionTitle();
  }

  private buildToolbarRightControls(): HTMLElement {
    const rightGroup = document.createElement("div");
    rightGroup.className = "ds-toolbar-group";
    if (this.isNonFileSection()) return rightGroup;

    rightGroup.append(this.buildSearchBox(), this.buildSegmentedViewToggle(), this.buildInspectorToggleBtn());
    for (const plg of this.mountedPlugins) {
      if (plg.isEnabled && plg.mountPoint === "toolbar") {
        rightGroup.appendChild(this.makeBtn(`🧩 ${plg.name}`, "ds-btn-ghost", () => openPluginSandboxModal(plg, this.activeFolderId)));
      }
    }
    if (this.isAiChatAllowedInCurrentContext()) {
      rightGroup.appendChild(
        this.makeBtn(t("docspace.aiForms.askAiBtn"), "ds-btn-secondary", () => {
          const curFolder = this.currentListing.currentFolder;
          const ctxTitle = curFolder ? formatFolderDisplayTitle(curFolder) : this.resolveActiveSectionTitle();
          this.openWorkspaceAiChat(ctxTitle, this.resolvePreferredAiSaveFolderId());
        })
      );
    }
    this.appendToolbarCreationButtons(rightGroup);
    return rightGroup;
  }

  private appendToolbarCreationButtons(rightGroup: HTMLElement): void {
    if (this.isAnonymousExternalLinkSession()) {
      const loginLabel = getLocale() === "en-US" ? "Sign in" : "登录空间";
      rightGroup.appendChild(this.makeBtn(loginLabel, "ds-btn-secondary", () => {
        this.exitExternalSharedLinkToPortal({ isInitialized: true, portalTitle: this.portalTitle, brandName: this.brandName, defaultLocale: getLocale(), tfaMode: "none" });
      }));
    }
    const targetFolder = this.currentListing.currentFolder;
    if (!this.isVdrReorderMode && targetFolder && this.isWritableDirectoryContext()) {
      this.appendWritableUploadButtons(rightGroup, targetFolder.id);
    }
    const allowRoomCreationHere =
      this.sdkMode !== "room-selector" &&
      this.sdkMode !== "file-selector" &&
      this.sdkMode !== "public-room";
    if (allowRoomCreationHere && this.currentUser?.capabilities.canCreateRooms && !this.activeFolderId && (this.activeSection === "rooms" || this.activeSection === "forms" || this.activeSection === "aiagents")) {
      const defaultType: RoomType = this.activeSection === "forms" ? "filling_forms_room" : this.activeSection === "aiagents" ? "ai_room" : "editing_room";
      const roomBtn = this.makeBtn(t("docspace.rooms.createRoomTitle"), "ds-btn-primary", () => this.promptAndCreateRoom(defaultType));
      roomBtn.prepend(createActionSvgIcon("plus"));
      rightGroup.appendChild(roomBtn);
    }
  }

  private appendWritableUploadButtons(rightGroup: HTMLElement, folderId: string): void {
    if (this.isAiKnowledgeDirectory()) {
      const uploadOnlyBtn = this.makeBtn(t("docspace.actions.uploadFiles"), "ds-btn-secondary", () => this.promptLocalFilesForFolder(folderId));
      uploadOnlyBtn.prepend(createActionSvgIcon("upload", 15));
      rightGroup.appendChild(uploadOnlyBtn);
    } else {
      const uploadMenuBtn = this.makeBtn(t("docspace.actions.uploadFiles"), "ds-btn-secondary", () => {
        openPopoverMenuForAnchor(uploadMenuBtn, [
          ctxItem("up-files", t("docspace.actions.uploadFiles"), createActionSvgIcon("upload", 15), () => this.promptLocalFilesForFolder(folderId)),
          ctxItem("up-folder", t("docspace.admin.uploadFolderBtn"), createActionSvgIcon("folder", 15), () => {
            triggerDirectoryTreeUpload(
              this.api,
              folderId,
              async () => {
                await this.refreshPersonalQuotaBytes();
                await this.refreshActiveView();
              },
              (relPath, pct, done, onCancel, errorMsg) =>
                this.handlePickedDirectoryProgress(relPath, pct, done, onCancel, errorMsg)
            );
          })
        ], "bottom-right", { minWidthPx: 176 });
      });
      uploadMenuBtn.prepend(createActionSvgIcon("upload", 15));
      uploadMenuBtn.appendChild(createActionSvgIcon("chevronDown", 13));
      rightGroup.appendChild(uploadMenuBtn);
    }
    const newBtnLabel = trWorkspaceText("docspace.actions.newMenuBtn", "新建", "New");
    const newMenuBtn = this.makeBtn(newBtnLabel, "ds-btn-primary", () => this.openNewContentPopover(newMenuBtn, folderId));
    newMenuBtn.prepend(createActionSvgIcon("plus", 15));
    newMenuBtn.appendChild(createActionSvgIcon("chevronDown", 13));
    rightGroup.appendChild(newMenuBtn);
  }

  private promptLocalFilesForFolder(folderId: string): void {
    const fileIn = document.createElement("input");
    fileIn.type = "file";
    fileIn.multiple = true;
    fileIn.addEventListener("change", () => {
      const chosen = Array.from(fileIn.files ?? []);
      if (chosen.length > 0) void this.uploadMultipleDroppedFiles(folderId, chosen);
    });
    fileIn.click();
  }

  private openNewContentPopover(anchorEl: HTMLElement, folderId: string): void {
    const makeDoc = (labelKey: string, defaultKey: string): (() => void) => () => {
      this.promptCreateAndOpenDocument(folderId, t(labelKey), t(defaultKey));
    };
    const entries: ContextMenuEntry[] = [
      ctxItem("new-writer", t("docspace.actions.newWriter"), createFileVisualBadge("writer"), makeDoc("docspace.actions.newWriter", "docspace.defaults.docWriter")),
      ctxItem("new-et", t("docspace.actions.newEt"), createFileVisualBadge("et"), makeDoc("docspace.actions.newEt", "docspace.defaults.docEt")),
      ctxItem("new-wpp", t("docspace.actions.newWpp"), createFileVisualBadge("wpp"), makeDoc("docspace.actions.newWpp", "docspace.defaults.docWpp")),
      ctxItem("new-pdf", t("docspace.actions.newPdf"), createFileVisualBadge("pdf"), makeDoc("docspace.actions.newPdf", "docspace.defaults.docPdf")),
      ctxSep("sep-new-folder")
    ];
    if (!this.isAiKnowledgeDirectory()) {
      entries.push(ctxItem("new-folder", t("docspace.actions.newFolder"), createFolderVisualBadge("folder"), () => this.openCreateFolderDialog(folderId)));
    }
    if (!this.isAnonymousExternalLinkSession()) {
      entries.push(
        ctxItem("new-from-tpl", t("docspace.admin.createFromTemplateBtn"), createActionSvgIcon("copy", 15), () => {
          void openCreateFromTemplateModal(this.api, folderId, (created) => {
            this.revealNewlyCreatedEntryIfFilteredOut(created.title);
            void this.refreshActiveView();
            void this.openFileForEditing(created);
          });
        })
      );
    }
    openPopoverMenuForAnchor(anchorEl, entries, "bottom-right", { minWidthPx: 216 });
  }

  private updateFolderUploadTaskProgress(
    relPath: string,
    pct: number,
    done: boolean,
    onCancel?: () => void,
    errorMessage?: string
  ): void {
    const taskId = `dir-${relPath}`;
    if (done) {
      this.uploadTasks = this.uploadTasks.filter((tItem) => tItem.id !== taskId);
      this.syncTray();
      return;
    }
    const existing = this.uploadTasks.find((tItem) => tItem.id === taskId);
    if (errorMessage !== undefined) {
      if (existing) {
        existing.status = "failed";
        existing.errorMessage = errorMessage;
        existing.onCancel = undefined;
      } else {
        this.uploadTasks = [
          ...this.uploadTasks,
          { id: taskId, fileName: relPath, progressPercent: pct, status: "failed", errorMessage }
        ];
      }
      this.syncTray();
      return;
    }
    if (existing) {
      existing.progressPercent = pct;
      if (onCancel && !existing.onCancel) existing.onCancel = onCancel;
    } else {
      this.uploadTasks = [
        ...this.uploadTasks,
        { id: taskId, fileName: relPath, progressPercent: pct, status: "uploading", onCancel }
      ];
    }
    this.syncTray();
  }

  private applySearchQueryUpdate(nextQuery: string): void {
    this.filterQuery = nextQuery;
    const clearBtn = this.rootEl?.querySelector<HTMLElement>(".ds-search-clear-btn");
    if (clearBtn) clearBtn.style.display = nextQuery.length > 0 ? "inline-flex" : "none";
    this.resetSearchDebounceState();
    this.pruneInvisibleSelections();
    const cleanQuery = nextQuery.trim();
    if (cleanQuery.length > 0 && !this.isNonFileSection()) {
      this.isDeepSearchPending = true;
      this.scheduleDebouncedDeepSearch(cleanQuery);
    }
    const stageBody = this.rootEl?.querySelector<HTMLElement>(".ds-entries-container");
    if (stageBody && !this.isNonFileSection()) {
      this.renderDirectoryEntriesInto(stageBody);
    }
  }

  private scheduleDebouncedDeepSearch(cleanQuery: string): void {
    if (typeof window === "undefined") return;
    const seq = this.searchRequestSeq;
    const folderScope = this.activeFolderId || undefined;
    const sectionScope = this.resolveSectionQueryParam();
    this.searchDebounceTimerId = window.setTimeout(() => {
      this.searchDebounceTimerId = null;
      this.activeSearchAbortCtrl?.abort();
      const abortCtrl = new AbortController();
      this.activeSearchAbortCtrl = abortCtrl;
      void this.api
        .searchEntries(cleanQuery, folderScope, sectionScope, abortCtrl.signal)
        .then((res) => {
          if (seq !== this.searchRequestSeq || this.filterQuery.trim() !== cleanQuery) return;
          this.isDeepSearchPending = false;
          this.deepSearchListing = res;
          this.pruneInvisibleSelections();
          const stageBody = this.rootEl?.querySelector<HTMLElement>(".ds-entries-container");
          if (stageBody && !this.isNonFileSection()) this.renderDirectoryEntriesInto(stageBody);
        })
        .catch((searchErr: unknown) => {
          if (seq !== this.searchRequestSeq || this.filterQuery.trim() !== cleanQuery) return;
          this.isDeepSearchPending = false;
          if (searchErr && !isAbortLikeSearchError(searchErr, abortCtrl.signal)) {
            showDocSpaceToast(t("docspace.r13.deepSearchErrorToast"), true);
          }
          const stageBody = this.rootEl?.querySelector<HTMLElement>(".ds-entries-container");
          if (stageBody && !this.isNonFileSection()) this.renderDirectoryEntriesInto(stageBody);
        })
        .finally(() => {
          if (this.activeSearchAbortCtrl === abortCtrl) {
            this.activeSearchAbortCtrl = null;
          }
        });
    }, DEEP_SEARCH_DEBOUNCE_MS);
  }

  private buildSearchBox(): HTMLElement {
    const wrap = document.createElement("div");
    wrap.className = "ds-search-wrap";
    const input = document.createElement("input");
    input.type = "text";
    input.className = "ds-search-input";
    input.placeholder = t("docspace.actions.searchPlaceholder");
    input.value = this.filterQuery;
    input.disabled = this.isVdrReorderMode;

    const clearLabel = t("docspace.r10.clearSearchAria");
    const clearBtn = Object.assign(document.createElement("button"), {
      type: "button" as const,
      className: "ds-icon-btn ds-search-clear-btn",
      title: clearLabel,
      textContent: "×"
    });
    clearBtn.setAttribute("aria-label", clearLabel);
    clearBtn.style.display = this.filterQuery.length > 0 ? "inline-flex" : "none";
    clearBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      input.value = "";
      this.applySearchQueryUpdate("");
      input.focus();
    });

    input.addEventListener("compositionstart", () => {
      this.isSearchComposing = true;
    });
    input.addEventListener("compositionend", () => {
      this.isSearchComposing = false;
      this.applySearchQueryUpdate(input.value);
    });
    input.addEventListener("input", (ev) => {
      if (this.isSearchComposing || (ev as InputEvent).isComposing) return;
      this.applySearchQueryUpdate(input.value);
    });
    wrap.append(createActionSvgIcon("search", 14), input, clearBtn);
    return wrap;
  }

  private buildSegmentedViewToggle(): HTMLElement {
    const seg = document.createElement("div");
    seg.className = "ds-segmented";
    const listLabel = t("docspace.actions.listView");
    const listBtn = Object.assign(document.createElement("button"), {
      type: "button" as const,
      className: `ds-seg-btn${!this.isGridView ? " active" : ""}`,
      title: listLabel
    });
    listBtn.setAttribute("aria-label", listLabel);
    listBtn.setAttribute("aria-pressed", String(!this.isGridView));
    listBtn.appendChild(createActionSvgIcon("list"));
    const gridLabel = t("docspace.actions.gridView");
    const gridBtn = Object.assign(document.createElement("button"), {
      type: "button" as const,
      className: `ds-seg-btn${this.isGridView ? " active" : ""}`,
      title: gridLabel
    });
    gridBtn.setAttribute("aria-label", gridLabel);
    gridBtn.setAttribute("aria-pressed", String(this.isGridView));
    gridBtn.appendChild(createActionSvgIcon("grid"));

    const switchMode = (nextGrid: boolean): void => {
      if (this.isGridView === nextGrid) return;
      this.isGridView = nextGrid;
      listBtn.classList.toggle("active", !nextGrid);
      listBtn.setAttribute("aria-pressed", String(!nextGrid));
      gridBtn.classList.toggle("active", nextGrid);
      gridBtn.setAttribute("aria-pressed", String(nextGrid));
      const stageBody = this.rootEl?.querySelector<HTMLElement>(".ds-entries-container");
      if (stageBody && !this.isNonFileSection()) this.renderDirectoryEntriesInto(stageBody);
    };
    listBtn.addEventListener("click", () => switchMode(false));
    gridBtn.addEventListener("click", () => switchMode(true));
    seg.append(listBtn, gridBtn);
    return seg;
  }

  private buildInspectorToggleBtn(): HTMLButtonElement {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `ds-icon-btn ds-toolbar-icon-btn ds-inspector-toggle-btn${this.isInspectorOpen ? " is-active" : ""}`;
    btn.title = t("docspace.contextMenu.details");
    btn.setAttribute("aria-label", t("docspace.contextMenu.details"));
    btn.appendChild(createActionSvgIcon("info", 15));
    btn.addEventListener("click", () => this.toggleInspectorDrawer());
    return btn;
  }

  private async handleChunkUploadFlow(
    folderId: string,
    file: File,
    deferRefresh = false
  ): Promise<"uploaded" | "skipped" | "cancelled"> {
    let strategy: UploadConflictStrategy = "duplicate";
    const hasDup = this.currentListing.files.some((item) => item.title.toLowerCase() === file.name.toLowerCase());
    if (hasDup) {
      const choice = await promptConflictStrategyModal(file.name);
      if (choice === "cancel") return "cancelled";
      if (choice === "skip") return "skipped";
      strategy = choice;
    }
    const abortCtrl = new AbortController();
    const task: ChunkUploadTaskView = {
      id: `${Date.now()}-${file.name}`,
      fileName: file.name,
      progressPercent: 0,
      status: "uploading",
      onCancel: () => {
        abortCtrl.abort();
        task.status = "cancelled";
        task.onCancel = undefined;
        this.syncTray();
      }
    };
    this.uploadTasks = [...this.uploadTasks, task];
    this.syncTray();
    await this.runSingleUploadWithCancel(folderId, file, strategy, task, abortCtrl, deferRefresh);
    return abortCtrl.signal.aborted || task.status === "cancelled" ? "cancelled" : task.status === "failed" ? "skipped" : "uploaded";
  }

  private async runSingleUploadWithCancel(
    folderId: string,
    file: File,
    strategy: UploadConflictStrategy,
    task: ChunkUploadTaskView,
    abortCtrl: AbortController,
    deferRefresh = false
  ): Promise<void> {
    try {
      await this.api.uploadFileInChunks(folderId, file, strategy, (pct) => {
        task.progressPercent = pct;
        this.syncTray();
      }, abortCtrl.signal);
      task.status = "completed";
      task.onCancel = undefined;
      this.revealNewlyCreatedEntryIfFilteredOut(file.name);
      this.uploadTasks = this.uploadTasks.filter((item) => item.id !== task.id);
      this.syncTray();
    } catch (err: unknown) {
      const isCancelled = abortCtrl.signal.aborted || (err instanceof DocSpaceApiError && err.code === "UPLOAD_CANCELLED");
      task.onCancel = undefined;
      if (isCancelled) {
        task.status = "cancelled";
        this.syncTray();
        this.scheduleCancelledUploadCleanup(task.id);
        return;
      }
      task.status = "failed";
      task.errorMessage = err instanceof Error && err.message ? err.message : t("docspace.r11.uploadFailed");
      this.syncTray();
      notifyRequestError(err);
      return;
    }
    if (!deferRefresh) {
      await this.refreshPersonalQuotaBytes();
      await this.refreshActiveView();
    }
  }

  private scheduleCancelledUploadCleanup(taskId: string): void {
    if (typeof window === "undefined") return;
    window.setTimeout(() => {
      this.uploadTasks = this.uploadTasks.filter((item) => item.id !== taskId);
      this.syncTray();
    }, 2400);
  }

  private promptAndCreateRoom(roomType: RoomType): void {
    openCreateRoomModal(roomType, async (title, chosenType, description) => {
      const room = await this.api.createRoom(title, chosenType, description);
      this.activeSection = chosenType === "filling_forms_room" ? "forms" : chosenType === "ai_room" ? "aiagents" : "rooms";
      this.enterSubfolderView(room.id);
    });
  }

  private resolveUniqueSelectedParentFolderId(selectedRefs: readonly SelectedItemRef[]): string {
    if (selectedRefs.length === 0) return "";
    const parentIds = new Set<string>();
    for (const ref of selectedRefs) {
      const parentId = (ref.kind === "folder" ? ref.item.parentId : ref.item.folderId)?.trim() ?? "";
      if (!parentId) return "";
      parentIds.add(parentId);
      if (parentIds.size > 1) return "";
    }
    return [...parentIds][0] ?? "";
  }

  private openBulkTransferModal(opType: "move" | "copy"): void {
    if (opType === "copy" && this.activeRoomDenyDownload) return;
    const title = opType === "move" ? t("docspace.actions.bulkMove") : t("docspace.actions.bulkCopy");
    const confirmLabel = opType === "move" ? t("docspace.actions.moveHere") : t("docspace.actions.copyHere");
    const rawRefs = this.collectCheckedEntryRefs();
    const selectedRefs = opType === "move"
      ? rawRefs.filter((ref) => this.canMutateDeleteOrMoveRef(ref) && (ref.kind === "file" || !ref.item.folderType.endsWith("_room")))
      : rawRefs.filter((ref) => this.canCopyRefOutOfCurrentSpace(ref));
    const targetIds = selectedRefs.map((ref) => ref.item.id);
    if (targetIds.length === 0) return;
    const selectedFolderIds = new Set<string>(
      selectedRefs.filter((ref) => ref.kind === "folder").map((ref) => ref.item.id)
    );
    const disabledSet = new Set<string>(selectedFolderIds);
    const commonParentId = this.resolveUniqueSelectedParentFolderId(selectedRefs);
    if (opType === "move" && commonParentId) {
      disabledSet.add(commonParentId);
    }

    openFolderPickerModal(
      this.api,
      title,
      confirmLabel,
      async (destId) => {
        await executeTransferEntriesWithConflictCheck(this.api, opType, targetIds, destId, () => {
          this.checkedFileIds.clear();
          void this.refreshPersonalQuotaBytes();
          void this.refreshActiveView();
        });
      },
      disabledSet,
      selectedFolderIds,
      { forbidAiKnowledgeTarget: selectedFolderIds.size > 0 }
    );
  }

  private resolvePermittedBulkOpIds(opType: AsyncOperationType): string[] {
    if (opType === "delete") {
      return this.collectCheckedEntryRefs()
        .filter((ref) => this.canMutateDeleteOrMoveRef(ref))
        .map((ref) => ref.item.id);
    }
    if (opType === "archive_zip" || opType === "bulk_download") {
      if (this.activeRoomDenyDownload) return [];
      return this.collectCheckedEntryRefs()
        .filter((ref) => ref.item.capabilities?.canDownload !== false)
        .map((ref) => ref.item.id);
    }
    return [...this.checkedFileIds];
  }

  private async triggerBulkOp(opType: AsyncOperationType): Promise<void> {
    const submittedIds = this.resolvePermittedBulkOpIds(opType);
    if ((opType === "delete" || opType === "archive_zip" || opType === "bulk_download") && submittedIds.length === 0) {
      return;
    }
    try {
      const createdOp = await this.api.submitAsyncOperation(opType, submittedIds);
      const isBundleOp = opType === "archive_zip" || opType === "bulk_download";
      if (!isBundleOp && submittedIds.length > 0) {
        this.lastSubmittedBulkIds = submittedIds;
        if (createdOp?.id) {
          this.pendingBulkOpEntryIds.set(createdOp.id, submittedIds);
        }
      }
      this.checkedFileIds.clear();
      await this.refreshPersonalQuotaBytes();
      await this.refreshActiveView();
    } catch (err: unknown) {
      notifyRequestError(err);
    }
  }

  private trackFolderToRoomAsyncCopy(
    createdOp: AsyncOperationRecord | null | undefined,
    createdRoom: FolderEntry
  ): void {
    showDocSpaceToast(t("docspace.r17.roomCopyTrackingToast", { name: createdRoom.title }), false);
    if (createdOp?.id) {
      this.pendingCreatedRoomByOpId.set(createdOp.id, createdRoom);
      this.dismissedOpIds.delete(createdOp.id);
      if (!this.asyncOps.some((item) => item.id === createdOp.id)) {
        this.asyncOps = [createdOp, ...this.asyncOps];
      }
      this.syncTray();
    }
    void this.refreshPersonalQuotaBytes();
    void this.refreshActiveView();
  }

  private async pollAsyncOperationsOnce(): Promise<void> {
    if (!this.currentUser) return;
    try {
      const ops = await this.api.listAsyncOperations();
      this.handleFinishedAsyncOps(ops);
      this.asyncOps = ops.filter((op) => !this.dismissedOpIds.has(op.id));
      this.syncTray();
      this.scheduleNextAsyncPoll(ops);
    } catch (err: unknown) {
      if (err instanceof Error && err.message.length < 0) return;
    }
  }

  private handleFinishedAsyncOps(ops: readonly AsyncOperationRecord[]): void {
    let hasCompletedMutation = false;
    let hasFailedMutation = false;
    const failedRestoreIds = new Set<string>();
    for (const op of ops) {
      if (op.status !== "failed" && op.status !== "completed") continue;
      if (this.notifiedTerminalOpIds.has(op.id)) continue;
      this.notifiedTerminalOpIds.add(op.id);
      const isBundleOp = op.opType === "archive_zip" || op.opType === "bulk_download";
      if (op.status === "failed") {
        if (op.errorText) showDocSpaceToast(op.errorText, true);
        if (!isBundleOp) {
          hasFailedMutation = true;
          const trackedIds = this.pendingBulkOpEntryIds.get(op.id) ?? this.lastSubmittedBulkIds;
          for (const itemId of trackedIds) failedRestoreIds.add(itemId);
        }
        this.pendingBulkOpEntryIds.delete(op.id);
        this.pendingCreatedRoomByOpId.delete(op.id);
        continue;
      }
      this.pendingBulkOpEntryIds.delete(op.id);
      if (isBundleOp && op.resultUrl) {
        void this.api.downloadAuthenticatedFile(op.resultUrl, "docspace_bundle.zip").catch(notifyRequestError);
      } else {
        hasCompletedMutation = true;
        if (!this.pendingCreatedRoomByOpId.has(op.id)) {
          this.scheduleAutoRemoveFinishedOp(op.id);
        }
      }
    }
    if (hasCompletedMutation || hasFailedMutation) {
      this.refreshAfterTerminalBulkMutation(hasCompletedMutation && !hasFailedMutation, failedRestoreIds);
    }
  }

  private refreshAfterTerminalBulkMutation(showDoneToast: boolean, failedRestoreIds: ReadonlySet<string>): void {
    if (showDoneToast) {
      showDocSpaceToast(t("docspace.admin.bulkTaskDoneToast"), false);
    }
    void this.refreshPersonalQuotaBytes();
    void this.loadCurrentSectionData().then(() => {
      if (failedRestoreIds.size > 0) {
        const remainingSelectable = new Set(this.collectVisibleSelectableIds());
        for (const itemId of failedRestoreIds) {
          if (remainingSelectable.has(itemId)) {
            this.checkedFileIds.add(itemId);
          }
        }
      }
      this.syncCheckedIdsSnapshot();
      this.rerenderPreservingScroll();
    });
  }

  private scheduleAutoRemoveFinishedOp(opId: string): void {
    if (this.autoDismissedTimers.has(opId) || typeof window === "undefined") return;
    this.autoDismissedTimers.add(opId);
    window.setTimeout(() => {
      this.dismissedOpIds.add(opId);
      this.asyncOps = this.asyncOps.filter((item) => item.id !== opId);
      this.syncTray();
    }, 3000);
  }

  private scheduleNextAsyncPoll(ops: readonly AsyncOperationRecord[]): void {
    if (this.asyncPollTimerId !== null) {
      window.clearTimeout(this.asyncPollTimerId);
      this.asyncPollTimerId = null;
    }
    const hasPending = ops.some((op) => op.status === "created" || op.status === "running");
    if (hasPending) {
      this.asyncPollTimerId = window.setTimeout(() => {
        this.asyncPollTimerId = null;
        void this.pollAsyncOperationsOnce();
      }, 450);
    }
  }

  private syncTray(): void {
    if (this.sdkMode === "uploader" && this.rootEl && this.hasBootedSession) {
      this.renderSdkUploaderModeView();
    }
    if (!this.trayEl) return;
    renderFloatingProgressTray(
      this.trayEl,
      this.uploadTasks,
      this.asyncOps,
      (opId) => {
        void this.api.cancelAsyncOperation(opId).then(() => this.pollAsyncOperationsOnce()).catch(notifyRequestError);
      },
      (resultUrl) => {
        void this.api.downloadAuthenticatedFile(resultUrl, "docspace_bundle.zip").catch(notifyRequestError);
      },
      this.buildProgressTrayCallbacks()
    );
  }

  private handleOpenTrackedRoomFromTray(opId: string): void {
    const targetRoom = this.pendingCreatedRoomByOpId.get(opId);
    if (!targetRoom) return;
    this.pendingCreatedRoomByOpId.delete(opId);
    this.dismissedOpIds.add(opId);
    this.asyncOps = this.asyncOps.filter((item) => item.id !== opId);
    this.syncTray();
    this.navigateToCreatedRoom(targetRoom);
  }

  private clearActiveUploadsFromTray(): void {
    this.uploadQueueEpoch += 1;
    const snapshot = [...this.uploadTasks];
    for (const taskItem of snapshot) {
      if (taskItem.status === "uploading" && typeof taskItem.onCancel === "function") {
        taskItem.onCancel();
      }
    }
    this.uploadTasks = [];
    this.syncTray();
  }

  private buildProgressTrayCallbacks(): {
    onDismissUploads: () => void;
    onClearFinishedUploads: () => void;
    onRemoveUploadTask: (taskId: string) => void;
    onDismissAsyncOps: () => void;
    onClearFinishedAsyncOps: () => void;
    onRemoveAsyncOp: (opId: string) => void;
    canOpenTargetRoom: (opId: string) => boolean;
    onOpenTargetRoom: (opId: string) => void;
  } {
    return {
      onDismissUploads: () => this.clearActiveUploadsFromTray(),
      onClearFinishedUploads: () => {
        this.uploadTasks = this.uploadTasks.filter((taskItem) => taskItem.status === "uploading");
        this.syncTray();
      },
      onRemoveUploadTask: (taskId: string) => {
        this.uploadTasks = this.uploadTasks.filter((taskItem) => taskItem.id !== taskId);
        this.syncTray();
      },
      onDismissAsyncOps: () => {
        for (const op of this.asyncOps) {
          this.dismissedOpIds.add(op.id);
          this.pendingCreatedRoomByOpId.delete(op.id);
        }
        this.asyncOps = [];
        this.syncTray();
      },
      onClearFinishedAsyncOps: () => {
        for (const op of this.asyncOps) {
          if (op.status !== "created" && op.status !== "running") {
            this.dismissedOpIds.add(op.id);
            this.pendingCreatedRoomByOpId.delete(op.id);
          }
        }
        this.asyncOps = this.asyncOps.filter((op) => op.status === "created" || op.status === "running");
        this.syncTray();
      },
      onRemoveAsyncOp: (opId: string) => {
        this.dismissedOpIds.add(opId);
        this.pendingCreatedRoomByOpId.delete(opId);
        this.asyncOps = this.asyncOps.filter((op) => op.id !== opId);
        this.syncTray();
      },
      canOpenTargetRoom: (opId: string) => this.pendingCreatedRoomByOpId.has(opId),
      onOpenTargetRoom: (opId: string) => this.handleOpenTrackedRoomFromTray(opId)
    };
  }

  private async openFileForEditing(
    file: FileEntry,
    forceReadOnly = false,
    onOpenError?: (err: unknown) => void
  ): Promise<void> {
    this.readFileIds.add(file.id);
    try {
      const credReady = await this.prepareShareLinkCredentialsIfNeeded(file, false);
      if (!credReady) return;
      await this.executeOpenFileWithRetryOnPassword(file, false, forceReadOnly);
    } catch (err: unknown) {
      onOpenError?.(err);
      if (this.isSingleFileSdkMode()) {
        const msg = err instanceof Error ? err.message : t("docspace.admin.operationFailed");
        this.renderSingleFileEmbedLoadingStage(msg);
      }
      notifyRequestError(err);
    }
  }

  private async prepareShareLinkCredentialsIfNeeded(file: FileEntry, forcePromptPassword: boolean): Promise<boolean> {
    const shareToken = file.shareLinkToken?.trim() ?? "";
    if (!shareToken) return true;
    const cached = this.api.getFileShareCredential(file.id);
    if (!cached) {
      this.api.rememberFileShareCredential(file.id, shareToken);
    }
    if (!forcePromptPassword && (!file.shareRequiresPassword || Boolean(cached?.password))) {
      return true;
    }
    const enteredPwd = await promptModalText(
      t("docspace.auth.linkPasswordTitle"),
      t("docspace.auth.linkPasswordDesc"),
      { isPassword: true }
    );
    if (enteredPwd === null) return false;
    this.api.rememberFileShareCredential(file.id, shareToken, enteredPwd);
    return true;
  }

  private isSharePasswordRequiredError(err: unknown): boolean {
    if (!(err instanceof DocSpaceApiError)) return false;
    const code = err.errorCode.toUpperCase();
    if (code.includes("PASSWORD")) return true;
    return (err.statusCode === 401 || err.statusCode === 403) && err.message.toLowerCase().includes("password");
  }

  private async executeOpenFileWithRetryOnPassword(
    file: FileEntry,
    hasRetried: boolean,
    forceReadOnly = false,
    modeHint = ""
  ): Promise<EditorOpenConfig | null> {
    const effectiveReadOnly = forceReadOnly || this.sdkMode === "viewer" || this.sdkMode === "public-room";
    try {
      if (isNonOfficePreviewFile(file)) {
        await this.openMediaPreviewForEntry(file, effectiveReadOnly);
        return null;
      }
      const formRes = await this.resolveFormDraftFileIfApplicable(file);
      const rawCfg = await this.api.openEditorSession(formRes.targetFile.id);
      const cfg = applySdkModeSessionConstraints(rawCfg, this.sdkMode, modeHint || (effectiveReadOnly ? "view" : ""));
      if (formRes.isSubmitOnly) cfg.isSubmitOnly = true;
      const finalFile = this.applySessionCapsToRealEntry(formRes.targetFile, cfg, effectiveReadOnly);
      await this.launchFileInHost(finalFile, cfg);
      return cfg;
    } catch (err: unknown) {
      if (!hasRetried && file.shareLinkToken && this.isSharePasswordRequiredError(err)) {
        const prompted = await this.prepareShareLinkCredentialsIfNeeded(file, true);
        if (prompted) {
          return await this.executeOpenFileWithRetryOnPassword(file, true, forceReadOnly, modeHint);
        }
        return null;
      }
      throw err;
    }
  }

  private async openMediaPreviewForEntry(
    file: FileEntry,
    forceReadOnly = false,
    explicitDenyDownload?: boolean,
    explicitWatermark?: string
  ): Promise<void> {
    const security = this.resolveEntryPreviewSecurity(file, explicitDenyDownload, explicitWatermark);
    const isSingleEmbed = this.isSingleFileSdkMode();
    const siblings = isSingleEmbed ? [file] : this.buildFilteredListing().files;
    if (isSingleEmbed) {
      queueMicrotask(() => this.lockSingleFileMediaPreviewLightbox());
    }
    await openMediaOrCodePreviewModal({
      api: this.api,
      file,
      siblingFiles: siblings,
      isRoomDenyDownload: security.isRoomDenyDownload,
      watermarkLabel: security.watermarkLabel,
      currentUserId: this.currentUser?.id ?? "",
      forceReadOnly,
      onMutated: () => {
        if (isSingleEmbed) return;
        void this.refreshPersonalQuotaBytes();
        void this.refreshActiveView();
      }
    });
    if (isSingleEmbed) {
      this.lockSingleFileMediaPreviewLightbox();
    }
  }

  private lockSingleFileMediaPreviewLightbox(): void {
    if (typeof document === "undefined") return;
    const backdrop = document.querySelector<HTMLElement>(".ds-media-lightbox-backdrop");
    if (!backdrop || backdrop.dataset.singleFileLocked === "1") return;
    backdrop.dataset.singleFileLocked = "1";
    backdrop.querySelectorAll<HTMLElement>('[data-modal-close="1"]').forEach((btn) => {
      btn.style.display = "none";
    });
    (backdrop as HTMLElement & { __dsRequestClose?: () => void }).__dsRequestClose = () => undefined;
    backdrop.addEventListener(
      "click",
      (ev) => {
        if (ev.target === backdrop) ev.stopImmediatePropagation();
      },
      true
    );
  }

  private async resolveFormDraftFileIfApplicable(file: FileEntry): Promise<{ targetFile: FileEntry; isSubmitOnly: boolean }> {
    const caps = file.capabilities;
    const isPureFormFiller = Boolean(caps?.canFillForms && !caps?.canEditExisting && !caps?.canManageRoom);
    const shouldOpenAsForm = this.sdkMode === "forms" || isPureFormFiller;
    if (!shouldOpenAsForm) {
      return { targetFile: file, isSubmitOnly: false };
    }
    const session = await this.requestFormOpenSession(file.id);
    const realFormFile = session?.draftFile ?? session?.file;
    if (realFormFile) {
      return {
        targetFile: {
          ...realFormFile,
          rootRoomType: realFormFile.rootRoomType || file.rootRoomType || "filling_forms_room",
          formTemplateFileId: file.id
        },
        isSubmitOnly: Boolean(session.isSubmitOnly)
      };
    }
    if (session?.isSubmitOnly) {
      return { targetFile: { ...file, formTemplateFileId: file.id }, isSubmitOnly: true };
    }
    return { targetFile: file, isSubmitOnly: false };
  }

  private async launchFileInHost(file: FileEntry, cfg: EditorOpenConfig): Promise<void> {
    this.hideToStandaloneEditor();
    if (hostEditorOpenHandler) {
      await hostEditorOpenHandler(file, cfg, this.api);
    }
  }

  private resolveAiRoomSpecialFolders(): AiRoomSpecialFolders {
    const cur = this.currentListing.currentFolder;
    if (!cur) return { knowledgeFolderId: "", outputFolderId: "" };
    const roomId = cur.folderType === "ai_room" ? cur.id : (cur.rootRoomId || cur.parentId || "");
    const cached = roomId ? this.aiRoomFoldersCache.get(roomId) : undefined;
    const kn = this.currentListing.folders.find((item) => item.folderType === "ai_knowledge")?.id ||
      (cur.folderType === "ai_knowledge" ? cur.id : (cached?.knowledgeFolderId ?? ""));
    const out = this.currentListing.folders.find((item) => item.folderType === "ai_chat_outputs")?.id ||
      (cur.folderType === "ai_chat_outputs" ? cur.id : (cached?.outputFolderId ?? ""));
    return { knowledgeFolderId: kn, outputFolderId: out };
  }

  private buildAiRoomSubfoldersBarIfApplicable(): HTMLElement | null {
    const cur = this.currentListing.currentFolder;
    if (!cur) return null;
    const isAiSpace = cur.folderType === "ai_room" || cur.folderType === "ai_knowledge" || cur.folderType === "ai_chat_outputs";
    if (!isAiSpace) return null;
    const bar = document.createElement("div");
    bar.className = "ds-room-groups-bar";
    const { knowledgeFolderId, outputFolderId } = this.resolveAiRoomSpecialFolders();
    if (knowledgeFolderId) {
      const isCurKn = cur.id === knowledgeFolderId;
      bar.appendChild(this.makeBtn(t("docspace.aiForms.knowledgeTab"), isCurKn ? "ds-btn-primary" : "ds-btn-secondary", () => this.enterSubfolderView(knowledgeFolderId)));
    }
    if (outputFolderId) {
      const isCurOut = cur.id === outputFolderId;
      bar.appendChild(this.makeBtn(t("docspace.aiForms.outputsTab"), isCurOut ? "ds-btn-primary" : "ds-btn-secondary", () => this.enterSubfolderView(outputFolderId)));
    }
    if (this.governance?.aiServicesEnabled !== false && this.currentUser?.portalType !== "guest") {
      bar.appendChild(this.makeBtn(t("docspace.aiForms.openAgentChatBtn"), "ds-btn-primary", () => {
        this.openWorkspaceAiChat(formatFolderDisplayTitle(cur), outputFolderId || cur.id);
      }));
    }
    if (cur.capabilities.canManageRoom) {
      bar.appendChild(this.makeBtn(t("docspace.admin.agentConfigBtn"), "ds-btn-secondary", () => {
        void openRoomAgentConfigModal(this.api, cur.rootRoomId || cur.id);
      }));
    }
    return bar;
  }

  private resolvePreferredAiSaveFolderId(): string {
    const { outputFolderId } = this.resolveAiRoomSpecialFolders();
    if (outputFolderId) return outputFolderId;
    return this.currentListing.currentFolder?.id ?? "";
  }

  private synthesizeParentFolderStub(
    parentId: string,
    meta: { rootFolderType: string; rootRoomId?: string; rootRoomType?: string; ownerId: string }
  ): FolderEntry {
    return {
      id: parentId,
      parentId: undefined,
      rootFolderType: meta.rootFolderType,
      rootRoomId: meta.rootRoomId,
      rootRoomType: meta.rootRoomType,
      ownerId: meta.ownerId,
      title: "",
      description: "",
      folderType: meta.rootRoomType || "folder",
      isPinned: false,
      isFavorite: false,
      usedBytes: 0,
      filesCount: 0,
      foldersCount: 0,
      effectiveRole: "read",
      capabilities: {
        canRead: true,
        canDownload: false,
        canCreateContent: false,
        canEditExisting: false,
        canFillForms: false,
        canReview: false,
        canComment: false,
        canCustomFilter: false,
        canDeleteContent: false,
        canManageAcl: false,
        canManageRoom: false
      },
      createdAt: "",
      updatedAt: ""
    };
  }

  private async resolveParentLocationRoute(
    parentFolderId: string,
    meta: { rootFolderType: string; rootRoomId?: string; rootRoomType?: string; ownerId: string }
  ): Promise<{ section: WorkspaceSectionId; subTab: string; folderId: string }> {
    const parentListing = await this.api.listFolder(parentFolderId).catch(() => null);
    const folderNode = parentListing?.currentFolder ?? this.synthesizeParentFolderStub(parentFolderId, meta);
    const section = resolveSectionFromLoadedFolder(folderNode, this.currentUser?.id ?? "");
    let subTab = "";
    if (folderNode.rootFolderType === "room_templates_root") subTab = "rooms-templates";
    else if (folderNode.rootFolderType === "form_templates_root") subTab = "forms-templates";

    if (parentListing?.currentFolder && parentListing.currentFolder.folderType.endsWith("_root")) {
      return { section, subTab, folderId: "" };
    }
    if (!parentListing?.currentFolder && section === "share" && !meta.rootRoomId) {
      return { section: "share", subTab: "", folderId: "" };
    }
    if (section === "my" && !parentListing?.currentFolder) {
      const myListing = await this.api.querySection("@my").catch(() => null);
      return { section, subTab, folderId: myListing?.currentFolder?.id === parentFolderId ? "" : parentFolderId };
    }
    return { section, subTab, folderId: parentFolderId };
  }

  private async navigateToEntryParentLocation(
    parentFolderId: string,
    meta: { rootFolderType: string; rootRoomId?: string; rootRoomType?: string; ownerId: string },
    targetRef: SelectedItemRef
  ): Promise<void> {
    if (!parentFolderId) return;
    this.clearExternalLinkContextIfActive();
    this.checkedFileIds.clear();
    this.lastSelectionAnchorKey = null;
    this.filterQuery = "";
    this.resetSearchDebounceState();
    this.typeFilter = "all";
    this.secondaryMode = null;
    const route = await this.resolveParentLocationRoute(parentFolderId, meta);
    this.activeSection = route.section;
    this.lastMainSection = route.section;
    this.activeSubTab = route.subTab;
    this.activeFolderId = route.folderId;
    this.selectedRef = targetRef;
    this.focusedEntryKey = `${targetRef.kind}:${targetRef.item.id}`;
    this.syncAuthenticatedRouteToUrl(this.activeSection, this.activeFolderId, "push");
    await this.refreshActiveView();
    if (this.viewLoadErrorMessage) return;
    const targetRow = this.rootEl?.querySelector<HTMLElement>(
      `[data-entry-key="${targetRef.kind}:${targetRef.item.id}"], [data-entry-id="${targetRef.item.id}"]`
    );
    targetRow?.scrollIntoView?.({ block: "nearest" });
    showDocSpaceToast(t("docspace.admin.locationOpenedToast"), false);
  }

  private async openFileParentLocation(file: FileEntry): Promise<void> {
    await this.navigateToEntryParentLocation(
      file.folderId,
      {
        rootFolderType: file.rootFolderType,
        rootRoomId: file.rootRoomId,
        rootRoomType: file.rootRoomType,
        ownerId: file.ownerId
      },
      { kind: "file", item: file }
    );
  }

  private async openFolderParentLocation(folder: FolderEntry): Promise<void> {
    if (!folder.parentId) return;
    await this.navigateToEntryParentLocation(
      folder.parentId,
      {
        rootFolderType: folder.rootFolderType,
        rootRoomId: folder.rootRoomId,
        rootRoomType: folder.rootRoomType,
        ownerId: folder.ownerId
      },
      { kind: "folder", item: folder }
    );
  }

  private buildAiSystemContextText(contextTitle: string): string {
    const fileList = this.currentListing.files.slice(0, 12).map((item) => item.title).join(", ");
    const isEn = getLocale() === "en-US";
    return isEn
      ? `You are the built-in Enterprise DocSpace AI document agent. Context: ${contextTitle}. Files in folder: ${fileList || "None"}. Reply clearly and professionally in English.`
      : `你是企业协作空间的内置 AI 文档智能体。当前上下文：${contextTitle}。当前目录文档：${fileList || "无"}。请使用清晰、专业的中文回答用户问题。`;
  }

  private openWorkspaceAiChat(contextTitle: string, targetSaveFolderId: string, fileId = "", initialPrompt = ""): void {
    if (!this.isAiChatAllowedInCurrentContext()) return;
    if (this.isInspectorOpen) {
      this.closeInspectorDrawer();
    }
    const systemContextText = this.buildAiSystemContextText(contextTitle);
    const cur = this.currentListing.currentFolder;
    const isPersonalFolder = Boolean(cur && !cur.rootRoomId && !cur.folderType.endsWith("_room"));
    const roomId = isPersonalFolder ? "" : (cur?.rootRoomId || cur?.id || "");
    const folderId = cur?.id ?? targetSaveFolderId;
    const canManagePortal = Boolean(this.currentUser?.capabilities.canManagePortal);
    openAiChatDrawer(
      this.api,
      { contextTitle, targetSaveFolderId, systemContextText, fileId, roomId, folderId, initialPrompt, canManagePortal },
      () => void this.refreshActiveView(),
      canManagePortal
    );
  }

  private makeBtn(label: string, variant: string, onClick: () => void): HTMLButtonElement {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `ds-btn ${variant}`;
    btn.textContent = label;
    btn.addEventListener("click", onClick);
    return btn;
  }
}

let singletonWorkspace: DocSpaceWorkspaceController | null = null;

export function openDocSpaceWorkspace(): DocSpaceWorkspaceController {
  if (!singletonWorkspace) {
    singletonWorkspace = new DocSpaceWorkspaceController();
  }
  singletonWorkspace.mount();
  return singletonWorkspace;
}

export function hasMountedDocSpaceWorkspace(): boolean {
  return singletonWorkspace !== null;
}

export function notifyPortalOrProfileUpdated(): void {
  if (singletonWorkspace) {
    void singletonWorkspace.reloadBrandingAndSidebar();
  }
}

export function invalidateWorkspaceSessionForRelogin(reason: string): void {
  resetSidebarPluginsCache();
  if (singletonWorkspace) {
    singletonWorkspace.invalidateForRelogin(reason);
    return;
  }
  if (typeof window !== "undefined") {
    try {
      window.localStorage?.removeItem("wo.docspace.accessToken.v1");
    } catch (storageErr: unknown) {
      if (storageErr instanceof Error && storageErr.message.length < 0) return;
    }
    const expiredEv = typeof CustomEvent === "function"
      ? new CustomEvent("docspace:session-expired")
      : ({ type: "docspace:session-expired" } as unknown as Event);
    window.dispatchEvent(expiredEv);
  }
}
