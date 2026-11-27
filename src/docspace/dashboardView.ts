import { t } from "../i18n/core";
import type { DocSpaceApiClient } from "./apiClient";
import type { FileEntry, FolderEntry, RoomType, UserProfile, WorkspaceSectionId } from "./types";
import {
  createActionSvgIcon,
  createFileVisualBadge,
  createFolderVisualBadge,
  createRoomCardIcon,
  createSectionSvgIcon,
  formatShortRelativeTime
} from "./uiIcons";

export interface DashboardCallbacks {
  onCreateBlankDoc: (kind: FileEntry["componentKind"], defaultFileName: string, modalTitle?: string) => void;
  onQuickCreateRoom: (roomType: RoomType) => void;
  onUploadToMyDocs: () => void;
  onNavigateSection: (section: WorkspaceSectionId) => void;
  onOpenDevTools: () => void;
  onOpenFile?: (file: FileEntry) => void;
  onOpenRoom?: (roomId: string, room?: FolderEntry) => void;
}

export function renderOverviewDashboardView(
  stageBody: HTMLElement,
  portalTitle: string,
  user: UserProfile | null,
  callbacks: DashboardCallbacks,
  aiServicesEnabled = true,
  api?: DocSpaceApiClient
): void {
  stageBody.innerHTML = "";
  const wrap = document.createElement("div");
  wrap.className = "ds-dashboard-inner";

  wrap.appendChild(buildDashboardWelcomeHeader(portalTitle, user));
  if (Boolean(user?.capabilities.hasPersonalSpace)) {
    wrap.appendChild(buildQuickCreateSection(Boolean(user?.capabilities.canCreateRooms), callbacks));
  }
  const activityHost = document.createElement("div");
  activityHost.className = "ds-dash-activity-host";
  wrap.appendChild(activityHost);
  wrap.appendChild(buildDiscoverAppsSection(user, callbacks, aiServicesEnabled));
  stageBody.appendChild(wrap);

  if (api && user) {
    void hydrateDashboardActivitySections(
      activityHost,
      api,
      callbacks,
      aiServicesEnabled && user.portalType !== "guest",
      user.portalType === "guest" || !user.capabilities.hasPersonalSpace
    );
  }
}

export async function hydrateDashboardActivitySections(
  host: HTMLElement,
  api: DocSpaceApiClient,
  callbacks: DashboardCallbacks,
  includeAiRooms = true,
  isGuestOrRestrictedUser = false
): Promise<void> {
  host.classList.add("is-hydrating");
  const [recentRes, roomsRes, formsRes, aiRes] = await Promise.all([
    api.querySection("@recent").catch(() => null),
    api.querySection("rooms").catch(() => null),
    api.querySection("@forms").catch(() => null),
    includeAiRooms ? api.querySection("@aiagents").catch(() => null) : Promise.resolve(null)
  ]);
  host.classList.remove("is-hydrating");
  if (!host.isConnected) return;
  host.replaceChildren();
  const recentFiles = (recentRes?.files ?? []).slice(0, 5);
  const topRooms = mergeAndSortDashboardRooms([roomsRes?.folders, formsRes?.folders, aiRes?.folders]);
  if (recentFiles.length === 0 && topRooms.length === 0) {
    if (isGuestOrRestrictedUser) {
      const guestEmpty = Object.assign(document.createElement("div"), {
        className: "ds-section-empty-box ds-dash-guest-empty",
        textContent: t("docspace.r11.guestDashboardEmptyHint")
      });
      host.appendChild(guestEmpty);
    }
    return;
  }

  const grid = document.createElement("div");
  grid.className = "ds-dash-activity-grid";
  if (recentFiles.length > 0) {
    grid.appendChild(buildRecentDocsSection(recentFiles, callbacks));
  }
  if (topRooms.length > 0) {
    grid.appendChild(buildFrequentRoomsSection(topRooms, callbacks));
  }
  host.appendChild(grid);
}

function mergeAndSortDashboardRooms(groups: ReadonlyArray<readonly FolderEntry[] | undefined>): FolderEntry[] {
  const byId = new Map<string, FolderEntry>();
  for (const list of groups) {
    for (const room of list ?? []) {
      if (!byId.has(room.id)) byId.set(room.id, room);
    }
  }
  return [...byId.values()]
    .sort((left, right) => {
      if (Boolean(left.isPinned) !== Boolean(right.isPinned)) return left.isPinned ? -1 : 1;
      return right.updatedAt.localeCompare(left.updatedAt);
    })
    .slice(0, 4);
}

function resolveDashboardRoomSection(room: FolderEntry): WorkspaceSectionId {
  const rType = room.rootRoomType || room.folderType;
  if (rType === "filling_forms_room") return "forms";
  if (rType === "ai_room") return "aiagents";
  return "rooms";
}

function buildRecentDocsSection(files: readonly FileEntry[], callbacks: DashboardCallbacks): HTMLElement {
  const sec = document.createElement("section");
  sec.className = "ds-dash-section ds-dash-panel-box";
  const head = buildSectionHeaderWithLink(
    t("docspace.sections.recent"),
    t("docspace.overview.viewAllBtn"),
    () => callbacks.onNavigateSection("recent")
  );
  const list = document.createElement("div");
  list.className = "ds-dash-recent-list";
  for (const file of files) {
    list.appendChild(buildRecentFileRow(file, callbacks));
  }
  sec.append(head, list);
  return sec;
}

function buildRecentFileRow(file: FileEntry, callbacks: DashboardCallbacks): HTMLButtonElement {
  const row = document.createElement("button");
  row.type = "button";
  row.className = "ds-dash-recent-row";
  const left = Object.assign(document.createElement("span"), { className: "ds-entry-meta" });
  const name = Object.assign(document.createElement("span"), { className: "ds-entry-title-text", textContent: file.title });
  const ver = Object.assign(document.createElement("span"), { className: "ds-ver-chip", textContent: `v${file.currentVersion}` });
  left.append(createFileVisualBadge(file.componentKind, "sm", file.ext || file.title), name, ver);
  const timeEl = Object.assign(document.createElement("span"), {
    className: "ds-time-col",
    textContent: formatShortRelativeTime(file.updatedAt)
  });
  row.append(left, timeEl);
  row.addEventListener("click", () => {
    if (callbacks.onOpenFile) callbacks.onOpenFile(file);
    else callbacks.onNavigateSection("recent");
  });
  return row;
}

function buildFrequentRoomsSection(rooms: readonly FolderEntry[], callbacks: DashboardCallbacks): HTMLElement {
  const sec = document.createElement("section");
  sec.className = "ds-dash-section ds-dash-panel-box";
  const head = buildSectionHeaderWithLink(
    t("docspace.sections.rooms"),
    t("docspace.rooms.allRoomsPill"),
    () => callbacks.onNavigateSection("rooms")
  );
  const grid = document.createElement("div");
  grid.className = "ds-dash-rooms-mini-grid";
  for (const room of rooms) {
    grid.appendChild(buildMiniRoomCard(room, callbacks));
  }
  sec.append(head, grid);
  return sec;
}

function buildMiniRoomCard(room: FolderEntry, callbacks: DashboardCallbacks): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "ds-dash-room-mini-card";
  const top = Object.assign(document.createElement("div"), { className: "ds-entry-meta" });
  const title = Object.assign(document.createElement("span"), { className: "ds-entry-title-text", textContent: room.title });
  top.append(createFolderVisualBadge(room.folderType), title);
  if (room.isPinned) {
    top.appendChild(Object.assign(document.createElement("span"), { className: "ds-pin-badge", textContent: t("docspace.rooms.pinnedBadge") }));
  }
  const foot = Object.assign(document.createElement("div"), { className: "ds-dash-room-mini-foot" });
  const role = Object.assign(document.createElement("span"), { className: "ds-role-pill", textContent: t(`docspace.shareRoles.${room.effectiveRole}`) });
  const timeEl = Object.assign(document.createElement("span"), { className: "ds-time-col", textContent: formatShortRelativeTime(room.updatedAt) });
  foot.append(role, timeEl);
  btn.append(top, foot);
  btn.addEventListener("click", () => {
    if (callbacks.onOpenRoom) callbacks.onOpenRoom(room.id, room);
    else callbacks.onNavigateSection(resolveDashboardRoomSection(room));
  });
  return btn;
}

function buildSectionHeaderWithLink(titleText: string, linkLabel: string, onLinkClick: () => void): HTMLElement {
  const bar = document.createElement("div");
  bar.className = "ds-section-card-head";
  const h3 = Object.assign(document.createElement("h3"), { textContent: titleText });
  h3.style.margin = "0";
  h3.style.fontSize = "14.5px";
  const moreBtn = Object.assign(document.createElement("button"), {
    type: "button" as const,
    className: "ds-btn ds-btn-ghost ds-btn-xs",
    textContent: linkLabel
  });
  moreBtn.addEventListener("click", onLinkClick);
  bar.append(h3, moreBtn);
  return bar;
}

function buildDashboardWelcomeHeader(portalTitle: string, user: UserProfile | null): HTMLElement {
  const header = document.createElement("header");
  header.className = "ds-overview-header";
  const left = document.createElement("div");
  left.className = "ds-overview-header-copy";
  const title = document.createElement("h1");
  title.textContent = user?.displayName
    ? `${t("docspace.overview.welcomeTitle")} · ${user.displayName}`
    : t("docspace.overview.welcomeTitle");
  const desc = document.createElement("p");
  desc.textContent = portalTitle || t("docspace.overview.welcomeDesc");
  left.append(title, desc);

  const right = document.createElement("div");
  right.className = "ds-overview-header-meta";
  if (user) {
    const roleBadge = document.createElement("span");
    roleBadge.className = "ds-role-pill";
    roleBadge.textContent = t(`docspace.portalRoles.${user.portalType}`);
    right.appendChild(roleBadge);
  }
  header.append(left, right);
  return header;
}

function buildQuickCreateSection(canCreateRooms: boolean, callbacks: DashboardCallbacks): HTMLElement {
  const sec = document.createElement("section");
  sec.className = "ds-dash-section";
  const head = document.createElement("div");
  head.className = "ds-dash-section-head";
  head.append(
    Object.assign(document.createElement("h3"), { textContent: t("docspace.overview.createOrUploadTitle") }),
    Object.assign(document.createElement("p"), { textContent: t("docspace.overview.createOrUploadSub") })
  );

  const strip = document.createElement("div");
  strip.className = "ds-dash-quick-grid";
  const docTiles: Array<{ kind: FileEntry["componentKind"]; labelKey: string; defaultKey: string }> = [
    { kind: "writer", labelKey: "docspace.actions.newWriter", defaultKey: "docspace.defaults.docWriter" },
    { kind: "et", labelKey: "docspace.actions.newEt", defaultKey: "docspace.defaults.docEt" },
    { kind: "wpp", labelKey: "docspace.actions.newWpp", defaultKey: "docspace.defaults.docWpp" },
    { kind: "pdf", labelKey: "docspace.actions.newPdf", defaultKey: "docspace.defaults.docPdf" }
  ];
  for (const tile of docTiles) {
    const rawLabel = t(tile.labelKey);
    strip.appendChild(
      makeQuickActionTile(createFileVisualBadge(tile.kind), rawLabel, () => {
        callbacks.onCreateBlankDoc(tile.kind, t(tile.defaultKey), rawLabel);
      })
    );
  }
  if (canCreateRooms) {
    strip.appendChild(
      makeQuickActionTile(createRoomCardIcon("editing_room"), t("docspace.rooms.createRoomTitle"), () => {
        callbacks.onQuickCreateRoom("editing_room");
      })
    );
  }
  const upIcon = Object.assign(document.createElement("span"), { className: "ds-dash-upload-icon" });
  upIcon.appendChild(createActionSvgIcon("upload", 16));
  strip.appendChild(makeQuickActionTile(upIcon, t("docspace.actions.uploadFiles"), callbacks.onUploadToMyDocs));
  sec.append(head, strip);
  return sec;
}

function makeQuickActionTile(iconEl: HTMLElement, rawLabel: string, onClick: () => void): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "ds-create-tile";
  const match = rawLabel.match(/^(.+?)\s*(\([^)]+\))$/);
  const textCol = document.createElement("div");
  textCol.className = "ds-create-tile-text";
  const title = document.createElement("span");
  title.className = "ds-create-tile-title";
  title.textContent = match ? match[1]! : rawLabel;
  textCol.appendChild(title);
  if (match?.[2]) {
    const ext = document.createElement("span");
    ext.className = "ds-create-tile-sub";
    ext.textContent = match[2].replace(/[()]/g, "");
    textCol.appendChild(ext);
  }
  btn.append(iconEl, textCol);
  btn.addEventListener("click", onClick);
  return btn;
}

interface DiscoverAppCardSpec {
  appCardKey: string;
  section: WorkspaceSectionId;
  title: string;
  desc: string;
  roomType?: RoomType;
}

function buildDiscoverAppsSection(
  user: UserProfile | null,
  callbacks: DashboardCallbacks,
  aiServicesEnabled: boolean
): HTMLElement {
  const sec = document.createElement("section");
  sec.className = "ds-dash-section";
  const head = document.createElement("div");
  head.className = "ds-dash-section-head";
  const h3 = document.createElement("h3");
  h3.textContent = t("docspace.overview.discoverAppsTitle");
  const sub = document.createElement("p");
  sub.textContent = t("docspace.overview.discoverAppsSub");
  head.append(h3, sub);

  const grid = document.createElement("div");
  grid.className = "ds-overview-cards";
  const canCreateRooms = Boolean(user?.capabilities.canCreateRooms);
  const hasPersonalSpace = Boolean(user?.capabilities.hasPersonalSpace);
  for (const spec of resolveDiscoverAppSpecs(hasPersonalSpace, user?.portalType === "guest", aiServicesEnabled)) {
    grid.appendChild(buildAppModuleCard(spec, canCreateRooms, callbacks));
  }
  sec.append(head, grid);
  return sec;
}

function resolveDiscoverAppSpecs(
  hasPersonalSpace: boolean,
  isGuest: boolean,
  aiServicesEnabled: boolean
): DiscoverAppCardSpec[] {
  const cards: DiscoverAppCardSpec[] = [
    { appCardKey: "docs", section: hasPersonalSpace ? "my" : "share", title: t("docspace.overview.appDocsTitle"), desc: t("docspace.overview.appDocsDesc") },
    { appCardKey: "rooms", section: "rooms", title: t("docspace.overview.appRoomsTitle"), desc: t("docspace.overview.appRoomsDesc"), roomType: "editing_room" },
    { appCardKey: "forms", section: "forms", title: t("docspace.overview.appFormsTitle"), desc: t("docspace.overview.appFormsDesc"), roomType: "filling_forms_room" }
  ];
  if (!isGuest && aiServicesEnabled) {
    cards.push({ appCardKey: "aiagents", section: "aiagents", title: t("docspace.overview.appAiTitle"), desc: t("docspace.overview.appAiDesc"), roomType: "ai_room" });
  }
  return cards;
}

function buildAppModuleCard(
  spec: DiscoverAppCardSpec,
  canCreateRooms: boolean,
  callbacks: DashboardCallbacks
): HTMLElement {
  const hasQuickCreateBtn = Boolean(spec.roomType && canCreateRooms);
  const card = document.createElement("article");
  card.className = "ds-overview-card";
  card.dataset.appCard = spec.appCardKey;
  card.tabIndex = 0;
  card.setAttribute("role", hasQuickCreateBtn ? "group" : "button");
  card.setAttribute("aria-label", spec.title);
  const openSection = (): void => callbacks.onNavigateSection(spec.section);
  card.addEventListener("click", (ev) => {
    if ((ev.target as HTMLElement | null)?.closest?.("button")) return;
    openSection();
  });
  card.addEventListener("keydown", (ev) => {
    if (ev.target !== card) return;
    if (ev.key === "Enter" || ev.key === " ") {
      ev.preventDefault();
      openSection();
    }
  });

  const top = document.createElement("div");
  top.className = "ds-overview-card-head";
  const iconBox = spec.roomType ? createRoomCardIcon(spec.roomType) : buildDocsModuleIconBox();
  top.appendChild(iconBox);
  if (hasQuickCreateBtn && spec.roomType) {
    const createBtn = Object.assign(document.createElement("button"), {
      type: "button" as const,
      className: "ds-btn ds-btn-ghost ds-btn-xs",
      textContent: `+ ${t("docspace.overview.quickCreateRoom")}`
    });
    createBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      callbacks.onQuickCreateRoom(spec.roomType!);
    });
    top.appendChild(createBtn);
  }
  const title = Object.assign(document.createElement("h4"), { className: "ds-room-card-title", textContent: spec.title });
  const desc = Object.assign(document.createElement("p"), { className: "ds-room-card-desc", textContent: spec.desc });
  card.append(top, title, desc);
  return card;
}

function buildDocsModuleIconBox(): HTMLElement {
  const badge = document.createElement("div");
  badge.className = "ds-room-card-icon ds-room-type-badge";
  badge.dataset.appCard = "docs";
  badge.style.background = "var(--ds-room-bg, #ECF4F6)";
  badge.style.border = "1px solid var(--ds-room-border, #CBE0E6)";
  badge.style.color = "var(--ds-room-fg, #164E63)";
  badge.appendChild(createSectionSvgIcon("my"));
  return badge;
}
