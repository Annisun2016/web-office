import { getLocale, setLocale, t } from "../i18n/core";
import { ctxItem, ctxSep, openPopoverMenuForAnchor, type ContextMenuEntry } from "./contextMenuEngine";
import { installModalFocusTrap } from "./focusTrapHelper";
import { openPluginSandboxModal, type MountedPluginDto } from "./pluginsAndStoragesMount";
import type { UserProfile, WorkspaceSectionId } from "./types";
import { createActionSvgIcon, createSectionSvgIcon } from "./uiIcons";

const DEFAULT_SETTINGS_SUB_TAB = "customization";

export type PrimaryAppGroupKey = "docs" | "rooms" | "forms" | "agents";

export type SecondarySidebarMode = "accounts" | "settings" | "devtools" | null;

export interface SidebarPluginSpec {
  id: string;
  pluginKey?: string;
  name: string;
  entryUrl: string;
  version?: string;
  description?: string;
}

export interface SidebarNavState {
  portalTitle: string;
  brandName?: string;
  logoUrl?: string;
  personalUsedBytes?: number;
  aiServicesEnabled?: boolean;
  limitDevtoolsToAdmins?: boolean;
  sidebarPlugins?: ReadonlyArray<SidebarPluginSpec>;
  currentUser: UserProfile | null;
  activeSection: WorkspaceSectionId;
  activeFolderId: string;
  activeSubTab: string;
  isCollapsed: boolean;
  expandedGroups: ReadonlySet<PrimaryAppGroupKey>;
  secondaryMode: SecondarySidebarMode;
}

export interface SidebarNavCallbacks {
  onSelectSection: (section: WorkspaceSectionId, subTab?: string) => void;
  onToggleCollapse: () => void;
  onToggleGroup: (groupKey: PrimaryAppGroupKey) => void;
  onEnterSecondary: (mode: Exclude<SecondarySidebarMode, null>, defaultSubTab: string) => void;
  onExitSecondary: () => void;
  onOpenProfile: () => void;
  onLogout: () => void;
}

interface SubNavSpec {
  section: WorkspaceSectionId;
  subTab?: string;
  label: string;
  topDivider?: boolean;
}

interface AppGroupSpec {
  groupKey: PrimaryAppGroupKey;
  rootSection: WorkspaceSectionId;
  label: string;
  children: SubNavSpec[];
}

function canAccessContactsDirectory(user: UserProfile): boolean {
  return Boolean(user.capabilities.canManageAllUsers || user.capabilities.canManageOwnGuests);
}

export function buildDocSpaceSidebar(state: SidebarNavState, callbacks: SidebarNavCallbacks): HTMLElement {
  const nav = document.createElement("nav");
  nav.className = `ds-sidebar${state.isCollapsed ? " is-collapsed" : ""}`;
  nav.appendChild(buildSidebarTopHeader(state, callbacks));

  const body = document.createElement("div");
  body.className = "ds-sidebar-scroll";
  if (state.secondaryMode) {
    renderSecondarySidebarBody(body, state, callbacks);
  } else {
    renderPrimarySidebarBody(body, state, callbacks);
  }
  nav.appendChild(body);
  nav.appendChild(buildSidebarBottomFooter(state, callbacks));
  return nav;
}

function buildSidebarTopHeader(state: SidebarNavState, callbacks: SidebarNavCallbacks): HTMLElement {
  const box = document.createElement("div");
  box.className = "ds-sidebar-brand-box";

  const effectiveTitle = (state.portalTitle || "").trim() || t("docspace.brand.defaultPortalTitle");
  const brandBtn = document.createElement("button");
  brandBtn.type = "button";
  brandBtn.className = "ds-sidebar-brand-trigger";
  brandBtn.title = effectiveTitle;
  brandBtn.appendChild(buildBrandLogoMark(state.logoUrl, effectiveTitle, state.brandName));
  if (!state.isCollapsed) {
    brandBtn.appendChild(buildBrandTextMeta(effectiveTitle, state.brandName));
  }
  brandBtn.addEventListener("click", () => callbacks.onSelectSection("overview"));

  const toggleBtn = document.createElement("button");
  toggleBtn.type = "button";
  toggleBtn.className = "ds-sidebar-collapse-btn";
  toggleBtn.title = state.isCollapsed ? t("docspace.brand.expandSidebar") : t("docspace.brand.collapseSidebar");
  toggleBtn.setAttribute("aria-label", toggleBtn.title);
  toggleBtn.appendChild(createActionSvgIcon("sidebarToggle", 16));
  toggleBtn.addEventListener("click", callbacks.onToggleCollapse);

  box.append(brandBtn, toggleBtn);
  return box;
}

export function isAllowedBrandLogoUrl(rawUrl: string | undefined): boolean {
  const trimmed = (rawUrl ?? "").trim();
  if (!trimmed) return false;
  if (/^https?:\/\//i.test(trimmed) || trimmed.startsWith("data:image/")) return true;
  return trimmed.startsWith("/") && !trimmed.startsWith("//");
}

function buildBrandLogoMark(logoUrl: string | undefined, effectiveTitle: string, brandName?: string): HTMLElement {
  const mark = document.createElement("span");
  mark.className = "ds-brand-logo-mark";
  const initialSource = (brandName || effectiveTitle || "W").trim();
  const fallbackLetter = (initialSource.slice(0, 1) || "W").toUpperCase();
  if (isAllowedBrandLogoUrl(logoUrl)) {
    const cleanUrl = (logoUrl ?? "").trim();
    const img = Object.assign(document.createElement("img"), { src: cleanUrl, alt: "" });
    img.style.cssText = "width:100%;height:100%;object-fit:cover;border-radius:inherit;display:block;";
    const applyFallback = (): void => {
      mark.replaceChildren();
      mark.textContent = fallbackLetter;
    };
    img.onerror = applyFallback;
    img.addEventListener("error", applyFallback);
    mark.appendChild(img);
  } else {
    mark.textContent = fallbackLetter;
  }
  return mark;
}

function buildBrandTextMeta(effectiveTitle: string, brandName?: string): HTMLElement {
  const meta = Object.assign(document.createElement("div"), { className: "ds-sidebar-brand-text" });
  const title = Object.assign(document.createElement("span"), {
    className: "ds-sidebar-brand-title",
    textContent: effectiveTitle
  });
  meta.appendChild(title);
  const cleanBrand = (brandName || "").trim();
  if (cleanBrand && cleanBrand !== effectiveTitle) {
    meta.appendChild(Object.assign(document.createElement("span"), { className: "ds-devtools-banner-sub", textContent: cleanBrand }));
  }
  return meta;
}

function renderPrimarySidebarBody(
  body: HTMLElement,
  state: SidebarNavState,
  callbacks: SidebarNavCallbacks
): void {
  body.appendChild(buildSimpleNavButton("overview", t("docspace.sections.overview"), state, callbacks));

  const groupTitle = document.createElement("div");
  groupTitle.className = "ds-nav-group-title";
  groupTitle.textContent = state.isCollapsed ? "—" : t("docspace.brand.navAppsGroup");
  body.appendChild(groupTitle);

  for (const spec of buildPrimaryAppSpecs(state.currentUser, state.aiServicesEnabled !== false)) {
    body.appendChild(buildCollapsibleAppGroup(spec, state, callbacks));
  }
  mountSidebarPluginsSlot(body, state);
}

function buildPrimaryAppSpecs(user: UserProfile | null, aiEnabled: boolean): AppGroupSpec[] {
  const hasPersonalSpace = Boolean(user?.capabilities.hasPersonalSpace);
  const canUseTemplates = Boolean(user?.capabilities.canCreateRooms);
  const specs: AppGroupSpec[] = [
    {
      groupKey: "docs",
      rootSection: hasPersonalSpace ? "my" : "share",
      label: t("docspace.overview.appDocsTitle"),
      children: buildDocsSubSpecs(hasPersonalSpace)
    },
    { groupKey: "rooms", rootSection: "rooms", label: t("docspace.sections.rooms"), children: buildRoomsSubSpecs(canUseTemplates) },
    { groupKey: "forms", rootSection: "forms", label: t("docspace.sections.forms"), children: buildFormsSubSpecs(canUseTemplates) }
  ];
  if (hasPersonalSpace && aiEnabled) {
    specs.push({
      groupKey: "agents",
      rootSection: "aiagents",
      label: t("docspace.sections.aiagents"),
      children: [
        { section: "recent", subTab: "agents-recent", label: t("docspace.sections.recent") },
        { section: "favorites", subTab: "agents-favorites", label: t("docspace.sections.favorites") }
      ]
    });
  }
  return specs;
}

function buildDocsSubSpecs(hasPersonalSpace: boolean): SubNavSpec[] {
  const list: SubNavSpec[] = [
    { section: "share", label: t("docspace.sections.share") },
    { section: "recent", label: t("docspace.sections.recent") },
    { section: "favorites", label: t("docspace.sections.favorites") }
  ];
  if (hasPersonalSpace) {
    list.push(
      { section: "templates", label: t("docspace.sections.templates") },
      { section: "trash", label: t("docspace.sections.trash"), topDivider: true }
    );
  }
  return list;
}

function buildRoomsSubSpecs(canUseTemplates: boolean): SubNavSpec[] {
  const list: SubNavSpec[] = [
    { section: "recent", subTab: "rooms-recent", label: t("docspace.sections.recent") },
    { section: "favorites", subTab: "rooms-favorites", label: t("docspace.sections.favorites") }
  ];
  if (canUseTemplates) list.push({ section: "templates", subTab: "rooms-templates", label: t("docspace.sections.roomTemplates") });
  list.push({ section: "archive", label: t("docspace.sections.archive"), topDivider: true });
  return list;
}

function buildFormsSubSpecs(canUseTemplates: boolean): SubNavSpec[] {
  const list: SubNavSpec[] = [
    { section: "recent", subTab: "forms-recent", label: t("docspace.sections.recent") },
    { section: "favorites", subTab: "forms-favorites", label: t("docspace.sections.favorites") }
  ];
  if (canUseTemplates) {
    list.push({ section: "templates", subTab: "forms-templates", label: t("docspace.sections.formTemplates") });
  }
  return list;
}

function isChildSpecActive(child: SubNavSpec, state: SidebarNavState): boolean {
  if (child.subTab) {
    return state.activeSection === child.section && state.activeSubTab === child.subTab;
  }
  return state.activeSection === child.section && !state.activeSubTab;
}

function buildCollapsibleAppGroup(
  spec: AppGroupSpec,
  state: SidebarNavState,
  callbacks: SidebarNavCallbacks
): HTMLElement {
  const wrapper = Object.assign(document.createElement("div"), { className: "ds-nav-accordion" });
  const isExpanded = !state.isCollapsed && state.expandedGroups.has(spec.groupKey);
  const isRootActive = state.activeSection === spec.rootSection && !state.activeSubTab;
  const hasActiveChild = spec.children.some((child) => isChildSpecActive(child, state));
  const isRowHighlighted = isRootActive || (!isExpanded && hasActiveChild);
  const row = Object.assign(document.createElement("div"), { className: `ds-nav-item-row${isRowHighlighted ? " active" : ""}` });

  const mainBtn = Object.assign(document.createElement("button"), { type: "button" as const, className: "ds-nav-item-main", title: spec.label });
  mainBtn.dataset.dsSection = spec.rootSection;
  mainBtn.appendChild(createSectionSvgIcon(spec.rootSection));
  if (!state.isCollapsed) {
    mainBtn.appendChild(Object.assign(document.createElement("span"), { className: "ds-nav-item-label", textContent: spec.label }));
  }
  mainBtn.addEventListener("click", () => {
    const isEffectivelyCollapsed = state.isCollapsed || (typeof window !== "undefined" && window.innerWidth <= 960);
    if (isEffectivelyCollapsed && spec.children.length > 0) return openCollapsedGroupPopover(mainBtn, spec, callbacks);
    callbacks.onSelectSection(spec.rootSection, "");
  });
  row.appendChild(mainBtn);

  if (!state.isCollapsed && spec.children.length > 0) {
    row.appendChild(buildGroupExpandArrowBtn(spec.groupKey, spec.label, isExpanded, callbacks.onToggleGroup));
  }
  wrapper.appendChild(row);
  if (isExpanded) wrapper.appendChild(buildSubNavList(spec.children, state, callbacks));
  return wrapper;
}

function buildGroupExpandArrowBtn(
  groupKey: PrimaryAppGroupKey,
  groupLabel: string,
  isExpanded: boolean,
  onToggleGroup: (key: PrimaryAppGroupKey) => void
): HTMLButtonElement {
  const arrowBtn = Object.assign(document.createElement("button"), {
    type: "button" as const,
    className: `ds-nav-expand-btn${isExpanded ? " is-open" : ""}`
  });
  arrowBtn.dataset.dsGroupToggle = groupKey;
  arrowBtn.setAttribute("aria-expanded", String(isExpanded));
  const toggleLabel = isExpanded
    ? t("docspace.r10.collapseNavGroupAria", { name: groupLabel })
    : t("docspace.r10.expandNavGroupAria", { name: groupLabel });
  arrowBtn.title = toggleLabel;
  arrowBtn.setAttribute("aria-label", toggleLabel);
  arrowBtn.appendChild(createActionSvgIcon(isExpanded ? "chevronDown" : "chevronRight", 13));
  arrowBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    onToggleGroup(groupKey);
  });
  return arrowBtn;
}

function openCollapsedGroupPopover(anchorEl: HTMLElement, spec: AppGroupSpec, callbacks: SidebarNavCallbacks): void {
  const entries: ContextMenuEntry[] = [
    ctxItem(`grp-root-${spec.groupKey}`, spec.label, createSectionSvgIcon(spec.rootSection), () => callbacks.onSelectSection(spec.rootSection, ""))
  ];
  if (spec.children.length > 0) entries.push(ctxSep(`grp-sep-${spec.groupKey}`));
  for (const child of spec.children) {
    entries.push(
      ctxItem(`grp-sub-${child.subTab ?? child.section}`, child.label, createSectionSvgIcon(child.section), () =>
        callbacks.onSelectSection(child.section, child.subTab ?? "")
      )
    );
  }
  openPopoverMenuForAnchor(anchorEl, entries, "bottom-left", { minWidthPx: 180 });
}

function buildSubNavList(
  children: readonly SubNavSpec[],
  state: SidebarNavState,
  callbacks: SidebarNavCallbacks
): HTMLElement {
  const list = document.createElement("div");
  list.className = "ds-nav-sublist";
  for (const child of children) {
    if (child.topDivider) {
      const divider = document.createElement("div");
      divider.className = "ds-nav-sub-divider";
      list.appendChild(divider);
    }
    const isSubActive = isChildSpecActive(child, state);
    const btn = document.createElement("button");
    btn.type = "button";
    btn.dataset.dsSection = child.section;
    btn.className = `ds-nav-subitem${isSubActive ? " active" : ""}`;
    const span = document.createElement("span");
    span.textContent = child.label;
    btn.append(createSectionSvgIcon(child.section), span);
    btn.addEventListener("click", () => callbacks.onSelectSection(child.section, child.subTab ?? ""));
    list.appendChild(btn);
  }
  return list;
}

function buildSimpleNavButton(
  section: WorkspaceSectionId,
  label: string,
  state: SidebarNavState,
  callbacks: SidebarNavCallbacks
): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.dataset.dsSection = section;
  btn.title = label;
  btn.className = `ds-nav-item${state.activeSection === section ? " active" : ""}`;
  btn.appendChild(createSectionSvgIcon(section));
  if (!state.isCollapsed) {
    const labelSpan = document.createElement("span");
    labelSpan.className = "ds-nav-item-label";
    labelSpan.textContent = label;
    btn.appendChild(labelSpan);
  }
  btn.addEventListener("click", () => callbacks.onSelectSection(section, ""));
  return btn;
}

function renderSecondarySidebarBody(
  body: HTMLElement,
  state: SidebarNavState,
  callbacks: SidebarNavCallbacks
): void {
  const backLabel = t("docspace.brand.navBackToMain");
  const backBtn = document.createElement("button");
  backBtn.type = "button";
  backBtn.className = "ds-nav-back-btn";
  backBtn.title = backLabel;
  backBtn.setAttribute("aria-label", backLabel);
  backBtn.appendChild(createActionSvgIcon("arrowLeft", 15));
  if (!state.isCollapsed) {
    backBtn.appendChild(Object.assign(document.createElement("span"), { textContent: backLabel }));
  }
  backBtn.addEventListener("click", callbacks.onExitSecondary);
  body.appendChild(backBtn);

  for (const item of resolveSecondaryItems(state.secondaryMode, state.currentUser)) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.dataset.dsSecondaryTab = item.subTab;
    btn.title = item.label;
    btn.className = `ds-nav-item${state.activeSubTab === item.subTab ? " active" : ""}`;
    btn.appendChild(createSectionSvgIcon(item.iconSection));
    if (!state.isCollapsed) {
      btn.appendChild(Object.assign(document.createElement("span"), { className: "ds-nav-item-label", textContent: item.label }));
    }
    btn.addEventListener("click", () => callbacks.onSelectSection(item.targetSection, item.subTab));
    body.appendChild(btn);
  }
}

function resolveSecondaryItems(
  mode: SecondarySidebarMode,
  user: UserProfile | null
): Array<{ subTab: string; targetSection: WorkspaceSectionId; iconSection: WorkspaceSectionId; label: string }> {
  if (mode === "accounts") {
    const accountItems: Array<{ subTab: string; targetSection: WorkspaceSectionId; iconSection: WorkspaceSectionId; label: string }> = [
      { subTab: "people", targetSection: "accounts", iconSection: "accounts", label: t("docspace.secondaryNav.accountsPeople") }
    ];
    if (user?.capabilities.canManageGroups) {
      accountItems.push({ subTab: "groups", targetSection: "accounts", iconSection: "rooms", label: t("docspace.secondaryNav.accountsGroups") });
    }
    accountItems.push({ subTab: "guests", targetSection: "accounts", iconSection: "share", label: t("docspace.secondaryNav.accountsGuests") });
    return accountItems;
  }
  if (mode === "settings") {
    return [
      { subTab: "customization", targetSection: "settings", iconSection: "overview", label: t("docspace.secondaryNav.settingsCustom") },
      { subTab: "security", targetSection: "settings", iconSection: "settings", label: t("docspace.secondaryNav.settingsSecurity") },
      { subTab: "storage", targetSection: "settings", iconSection: "my", label: t("docspace.secondaryNav.settingsStorage") },
      { subTab: "integration", targetSection: "settings", iconSection: "aiagents", label: t("docspace.secondaryNav.settingsIntegration") },
      { subTab: "backup", targetSection: "settings", iconSection: "archive", label: t("docspace.secondaryNav.settingsBackup") }
    ];
  }
  const canManagePortal = Boolean(user?.capabilities.canManagePortal);
  const devItems: Array<{ subTab: string; targetSection: WorkspaceSectionId; iconSection: WorkspaceSectionId; label: string }> = [
    { subTab: "overview", targetSection: "devtools", iconSection: "overview", label: t("docspace.secondaryNav.devOverview") },
    { subTab: "sdk", targetSection: "devtools", iconSection: "devtools", label: t("docspace.secondaryNav.devSdk") }
  ];
  if (canManagePortal) {
    devItems.push({ subTab: "webhooks", targetSection: "devtools", iconSection: "share", label: t("docspace.secondaryNav.devWebhooks") });
  }
  devItems.push({ subTab: "apikeys", targetSection: "devtools", iconSection: "settings", label: t("docspace.secondaryNav.devApiKeys") });
  if (canManagePortal) {
    devItems.push({ subTab: "plugins", targetSection: "devtools", iconSection: "devtools", label: t("docspace.secondaryNav.devPlugins") });
  }
  return devItems;
}

function buildSidebarBottomFooter(state: SidebarNavState, callbacks: SidebarNavCallbacks): HTMLElement {
  const footer = document.createElement("div");
  footer.className = "ds-sidebar-profile-card";
  const user = state.currentUser;
  if (!user) return footer;

  if (!state.isCollapsed && user.capabilities.hasPersonalSpace) {
    const inlineQuota = buildProfileQuotaHeader(user, state.personalUsedBytes ?? 0);
    inlineQuota.classList.add("ds-sidebar-quota-card");
    footer.appendChild(inlineQuota);
  }
  if (!state.secondaryMode) {
    const shortcuts = buildSidebarAdminShortcuts(user, state.isCollapsed, callbacks);
    if (shortcuts) footer.appendChild(shortcuts);
  }
  const isBlockedByPolicy = Boolean(state.limitDevtoolsToAdmins) && !user.capabilities.canManagePortal;
  const canShowDevBanner = user.portalType !== "guest" && !isBlockedByPolicy && (!state.secondaryMode || state.secondaryMode === "settings");
  if (canShowDevBanner) {
    footer.appendChild(buildDevToolsBanner(state.isCollapsed, () => callbacks.onEnterSecondary("devtools", "overview")));
  }
  footer.appendChild(buildProfileBlockRow(user, state.personalUsedBytes ?? 0, state.isCollapsed, callbacks));
  return footer;
}

function buildSidebarAdminShortcuts(
  user: UserProfile,
  isCollapsed: boolean,
  callbacks: SidebarNavCallbacks
): HTMLElement | null {
  const canContacts = canAccessContactsDirectory(user);
  const canPortalSettings = Boolean(user.capabilities.canManagePortal);
  if (!canContacts && !canPortalSettings) return null;

  const wrap = document.createElement("div");
  wrap.className = "ds-sidebar-admin-shortcuts";
  if (canContacts) {
    wrap.appendChild(
      buildFooterNavButton("accounts", t("docspace.profileMenu.contacts"), isCollapsed, () =>
        callbacks.onEnterSecondary("accounts", "people")
      )
    );
  }
  if (canPortalSettings) {
    wrap.appendChild(
      buildFooterNavButton("settings", t("docspace.profileMenu.settings"), isCollapsed, () =>
        callbacks.onEnterSecondary("settings", DEFAULT_SETTINGS_SUB_TAB)
      )
    );
  }
  return wrap;
}

function buildFooterNavButton(
  iconSection: WorkspaceSectionId,
  labelText: string,
  isCollapsed: boolean,
  onClick: () => void
): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "ds-nav-item";
  btn.dataset.dsFooterNav = iconSection;
  btn.title = labelText;
  btn.appendChild(createSectionSvgIcon(iconSection));
  if (!isCollapsed) {
    const span = document.createElement("span");
    span.className = "ds-nav-item-label";
    span.textContent = labelText;
    btn.appendChild(span);
  }
  btn.addEventListener("click", onClick);
  return btn;
}

function buildDevToolsBanner(isCollapsed: boolean, onClick: () => void): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "ds-devtools-banner";
  btn.dataset.dsSection = "devtools";
  btn.title = t("docspace.brand.devToolsBannerTitle");
  btn.appendChild(createSectionSvgIcon("devtools"));
  if (!isCollapsed) {
    const meta = document.createElement("div");
    meta.className = "ds-devtools-banner-text";
    const title = document.createElement("span");
    title.className = "ds-devtools-banner-title";
    title.textContent = t("docspace.brand.devToolsBannerTitle");
    const sub = document.createElement("span");
    sub.className = "ds-devtools-banner-sub";
    sub.textContent = t("docspace.brand.devToolsBannerSub");
    meta.append(title, sub);
    btn.appendChild(meta);
  }
  btn.addEventListener("click", onClick);
  return btn;
}

function buildProfileBlockRow(
  user: UserProfile,
  personalUsedBytes: number,
  isCollapsed: boolean,
  callbacks: SidebarNavCallbacks
): HTMLElement {
  const row = document.createElement("div");
  row.className = "ds-user-mini-row";
  const profileBtn = buildProfileAvatarTrigger(user, personalUsedBytes, isCollapsed, callbacks);
  row.appendChild(profileBtn);
  if (!isCollapsed) {
    const moreBtn = document.createElement("button");
    moreBtn.type = "button";
    moreBtn.className = "ds-icon-btn";
    moreBtn.dataset.dsProfileMenuTrigger = "true";
    const menuLabel = t("docspace.r10.openProfileMenuAria");
    moreBtn.title = menuLabel;
    moreBtn.setAttribute("aria-label", menuLabel);
    moreBtn.appendChild(createActionSvgIcon("moreVertical", 16));
    moreBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      openProfileActionPopover(moreBtn, user, personalUsedBytes, callbacks);
    });
    row.appendChild(moreBtn);
  }
  return row;
}

function buildProfileAvatarTrigger(
  user: UserProfile,
  personalUsedBytes: number,
  isCollapsed: boolean,
  callbacks: SidebarNavCallbacks
): HTMLButtonElement {
  const profileBtn = document.createElement("button");
  profileBtn.type = "button";
  profileBtn.className = "ds-user-mini-left";
  const profileTitle = `${user.displayName || user.username} · ${t("docspace.profileMenu.profile")}`;
  profileBtn.title = profileTitle;
  profileBtn.setAttribute("aria-label", profileTitle);
  const avatar = document.createElement("span");
  avatar.className = "ds-user-avatar";
  if (user.avatarColor) avatar.style.background = user.avatarColor;
  if (user.avatarDataUrl) {
    avatar.style.overflow = "hidden";
    const img = Object.assign(document.createElement("img"), { src: user.avatarDataUrl, alt: "" });
    img.style.cssText = "width:100%;height:100%;object-fit:cover;display:block;";
    avatar.appendChild(img);
  } else {
    avatar.textContent = (user.displayName || user.username || "U").slice(0, 1).toUpperCase();
  }
  profileBtn.appendChild(avatar);
  if (!isCollapsed) {
    const meta = Object.assign(document.createElement("div"), { className: "ds-user-mini-meta" });
    const nm = Object.assign(document.createElement("span"), { className: "ds-user-mini-name", textContent: user.displayName });
    const rl = Object.assign(document.createElement("span"), { className: "ds-user-mini-role", textContent: t(`docspace.portalRoles.${user.portalType}`) });
    meta.append(nm, rl);
    profileBtn.appendChild(meta);
  }
  profileBtn.addEventListener("click", () => {
    const isNarrowViewport = typeof window !== "undefined" && window.innerWidth <= 960;
    if (isCollapsed || isNarrowViewport) openProfileActionPopover(profileBtn, user, personalUsedBytes, callbacks);
    else callbacks.onOpenProfile();
  });
  return profileBtn;
}

function openProfileActionPopover(
  anchorEl: HTMLElement,
  user: UserProfile,
  personalUsedBytes: number,
  callbacks: SidebarNavCallbacks
): void {
  const entries: ContextMenuEntry[] = [
    ctxItem("profile-self", t("docspace.profileMenu.profile"), createSectionSvgIcon("accounts"), callbacks.onOpenProfile)
  ];
  if (canAccessContactsDirectory(user)) {
    entries.push(ctxItem("profile-contacts", t("docspace.profileMenu.contacts"), createSectionSvgIcon("accounts"), () => callbacks.onEnterSecondary("accounts", "people")));
  }
  if (user.capabilities.canManagePortal) {
    entries.push(ctxItem("profile-settings", t("docspace.profileMenu.settings"), createSectionSvgIcon("settings"), () => callbacks.onEnterSecondary("settings", DEFAULT_SETTINGS_SUB_TAB)));
  }
  const nextLocale = getLocale() === "en-US" ? "zh-CN" : "en-US";
  const nextLocaleBadge = nextLocale === "en-US" ? "English" : "中文";
  entries.push(
    ctxSep("sep-profile-mid"),
    ctxItem(
      "profile-switch-language",
      t("docspace.r7.switchLanguage"),
      createLanguageGlobeSvgIcon(),
      () => setLocale(nextLocale),
      { shortcut: nextLocaleBadge }
    ),
    ctxItem("profile-hotkeys", t("docspace.profileMenu.hotkeys"), createActionSvgIcon("keyboard", 15), openHotkeysReferenceModal),
    ctxItem("profile-about", t("docspace.profileMenu.about"), createActionSvgIcon("info", 15), openAboutDocSpaceModal),
    ctxSep("sep-profile-end"),
    ctxItem("profile-logout", t("docspace.profileMenu.signOut"), createActionSvgIcon("logout", 15), callbacks.onLogout, { danger: true })
  );
  const headerEl = user.capabilities.hasPersonalSpace ? buildProfileQuotaHeader(user, personalUsedBytes) : undefined;
  openPopoverMenuForAnchor(anchorEl, entries, "top-left", { headerEl, minWidthPx: 230 });
}

function createLanguageGlobeSvgIcon(): SVGSVGElement {
  const svgNs = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(svgNs, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "15");
  svg.setAttribute("height", "15");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.65");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  const path = document.createElementNS(svgNs, "path");
  path.setAttribute("d", "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3.5 12h17M12 3a13.5 13.5 0 0 1 3.6 9A13.5 13.5 0 0 1 12 21a13.5 13.5 0 0 1-3.6-9A13.5 13.5 0 0 1 12 3z");
  svg.appendChild(path);
  return svg;
}

function buildProfileQuotaHeader(user: UserProfile, usedBytes: number): HTMLElement {
  const box = document.createElement("div");
  box.className = "ds-quota-popover-box";
  const top = document.createElement("div");
  top.className = "ds-quota-popover-row";
  const label = document.createElement("span");
  label.textContent = t("docspace.brand.storageQuotaTitle");
  const val = document.createElement("strong");
  const usedMb = (Math.max(0, usedBytes) / (1024 * 1024)).toFixed(1);
  val.textContent = user.quotaBytes > 0
    ? `${usedMb} MB / ${(user.quotaBytes / (1024 * 1024 * 1024)).toFixed(1)} GB`
    : `${usedMb} MB / ${t("docspace.brand.storageUnlimited")}`;
  top.append(label, val);

  const track = document.createElement("div");
  track.className = "ds-quota-track";
  const fill = document.createElement("div");
  fill.className = "ds-quota-fill";
  const pct = user.quotaBytes > 0 ? Math.min(100, Math.max(2, Math.round((usedBytes / user.quotaBytes) * 100))) : 4;
  fill.style.width = `${pct}%`;
  track.appendChild(fill);
  box.append(top, track);
  return box;
}

function createAccessibleDialogShell(titleText: string): { backdrop: HTMLElement; modal: HTMLElement } {
  const backdrop = document.createElement("div");
  backdrop.className = "ds-modal-backdrop";
  const modal = document.createElement("div");
  modal.className = "ds-modal";
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");
  const titleId = `ds-dialog-title-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  modal.setAttribute("aria-labelledby", titleId);

  const header = document.createElement("div");
  header.className = "ds-modal-header";
  const title = Object.assign(document.createElement("h3"), { id: titleId, textContent: titleText });
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "ds-icon-btn ds-modal-close-btn";
  closeBtn.dataset.modalClose = "1";
  const closeLabel = t("docspace.admin.closeModalAria");
  closeBtn.title = closeLabel;
  closeBtn.setAttribute("aria-label", closeLabel);
  closeBtn.textContent = "×";
  closeBtn.addEventListener("click", () => backdrop.remove());
  header.append(title, closeBtn);
  modal.appendChild(header);
  backdrop.appendChild(modal);
  backdrop.addEventListener("click", (ev) => {
    if (ev.target === backdrop) backdrop.remove();
  });
  document.body.appendChild(backdrop);
  installModalFocusTrap(backdrop, modal);
  return { backdrop, modal };
}

function openHotkeysReferenceModal(): void {
  const { backdrop, modal } = createAccessibleDialogShell(t("docspace.profileMenu.hotkeysTitle"));
  const list = Object.assign(document.createElement("div"), { className: "ds-hotkeys-list" });
  const specs: Array<[string, string]> = [
    ["Ctrl / ⌘ + K", t("docspace.profileMenu.hotkeySearch")],
    ["F2", t("docspace.profileMenu.hotkeyRename")],
    ["Delete", t("docspace.profileMenu.hotkeyDelete")],
    ["Ctrl / ⌘ + A", t("docspace.profileMenu.hotkeySelectAll")],
    ["Esc", t("docspace.profileMenu.hotkeyEscape")]
  ];
  for (const [keyCombo, desc] of specs) {
    const row = Object.assign(document.createElement("div"), { className: "ds-hotkey-row" });
    row.append(
      Object.assign(document.createElement("span"), { textContent: desc }),
      Object.assign(document.createElement("kbd"), { textContent: keyCombo })
    );
    list.appendChild(row);
  }
  const actions = Object.assign(document.createElement("div"), { className: "ds-modal-actions" });
  const okBtn = Object.assign(document.createElement("button"), { type: "button" as const, className: "ds-btn ds-btn-primary", textContent: t("docspace.actions.confirm") });
  okBtn.addEventListener("click", () => backdrop.remove());
  actions.appendChild(okBtn);
  modal.append(list, actions);
  queueMicrotask(() => okBtn.focus());
}

function openAboutDocSpaceModal(): void {
  const { backdrop, modal } = createAccessibleDialogShell(t("docspace.profileMenu.aboutTitle"));
  const desc = Object.assign(document.createElement("p"), { className: "ds-acl-sub", textContent: t("docspace.profileMenu.aboutDesc") });
  desc.style.margin = "0";
  const verSpan = Object.assign(document.createElement("span"), { textContent: t("docspace.profileMenu.aboutVersion") });
  const verRow = Object.assign(document.createElement("div"), { className: "ds-kv-row" });
  verRow.appendChild(verSpan);
  const actions = Object.assign(document.createElement("div"), { className: "ds-modal-actions" });
  const okBtn = Object.assign(document.createElement("button"), { type: "button" as const, className: "ds-btn ds-btn-primary", textContent: t("docspace.actions.confirm") });
  okBtn.addEventListener("click", () => backdrop.remove());
  actions.appendChild(okBtn);
  modal.append(desc, verRow, actions);
  queueMicrotask(() => okBtn.focus());
}

const SIDEBAR_TOKEN_STORAGE_KEY = "wo.docspace.accessToken.v1";
let cachedSidebarPlugins: SidebarPluginSpec[] | null = null;
let inflightSidebarPluginsPromise: Promise<SidebarPluginSpec[]> | null = null;
let isPluginsListenerRegistered = false;

export function resetSidebarPluginsCache(): void {
  cachedSidebarPlugins = null;
  inflightSidebarPluginsPromise = null;
  if (typeof document !== "undefined") {
    document.querySelectorAll<HTMLElement>("[data-ds-sidebar-plugins-slot='true']").forEach((slot) => {
      slot.replaceChildren();
    });
  }
}

function ensureSidebarPluginsEventBound(): void {
  if (isPluginsListenerRegistered || typeof window === "undefined") return;
  isPluginsListenerRegistered = true;
  window.addEventListener("docspace:plugins-updated", () => {
    cachedSidebarPlugins = null;
    inflightSidebarPluginsPromise = null;
    void refreshConnectedSidebarPluginSlots();
  });
}

async function refreshConnectedSidebarPluginSlots(): Promise<void> {
  if (typeof document === "undefined") return;
  const slots = Array.from(document.querySelectorAll<HTMLElement>("[data-ds-sidebar-plugins-slot='true']"));
  if (slots.length === 0) return;
  const plugins = await fetchEnabledSidebarPlugins();
  for (const slot of slots) {
    if (!slot.isConnected) continue;
    populateSidebarPluginsSlot(slot, plugins, slot.dataset.dsCollapsed === "true");
  }
}

function readStoredBearerHeader(): Record<string, string> {
  try {
    const token = typeof localStorage !== "undefined" ? (localStorage.getItem(SIDEBAR_TOKEN_STORAGE_KEY) ?? "").trim() : "";
    return token ? { Authorization: `Bearer ${token}` } : {};
  } catch (storageErr: unknown) {
    return storageErr instanceof Error ? {} : {};
  }
}

function fetchEnabledSidebarPlugins(): Promise<SidebarPluginSpec[]> {
  if (cachedSidebarPlugins !== null) return Promise.resolve(cachedSidebarPlugins);
  if (inflightSidebarPluginsPromise) return inflightSidebarPluginsPromise;
  if (typeof fetch !== "function") return Promise.resolve([]);
  inflightSidebarPluginsPromise = fetch("/api/v1/plugins", {
    method: "GET",
    headers: readStoredBearerHeader(),
    credentials: "same-origin"
  })
    .then((resp) => (resp.ok ? resp.json() : null))
    .then((parsed: { data?: MountedPluginDto[] } | null) => {
      const rawList = Array.isArray(parsed?.data) ? parsed.data : [];
      const filtered = rawList
        .filter((item) => item.isEnabled && item.mountPoint === "sidebar" && /^https?:\/\//i.test(item.entryUrl.trim()))
        .map((item) => ({
          id: item.id,
          pluginKey: item.pluginKey,
          name: item.name,
          entryUrl: item.entryUrl.trim(),
          version: item.version,
          description: item.description
        }));
      cachedSidebarPlugins = filtered;
      return filtered;
    })
    .catch(() => [] as SidebarPluginSpec[])
    .finally(() => {
      inflightSidebarPluginsPromise = null;
    });
  return inflightSidebarPluginsPromise;
}

function mountSidebarPluginsSlot(body: HTMLElement, state: SidebarNavState): void {
  ensureSidebarPluginsEventBound();
  const slot = document.createElement("div");
  slot.className = "ds-sidebar-plugins-slot";
  slot.dataset.dsSidebarPluginsSlot = "true";
  slot.dataset.dsCollapsed = String(state.isCollapsed);
  body.appendChild(slot);

  if (state.sidebarPlugins !== undefined) {
    const explicitList = state.sidebarPlugins.filter((item) => /^https?:\/\//i.test(item.entryUrl.trim()));
    populateSidebarPluginsSlot(slot, explicitList, state.isCollapsed);
    return;
  }
  if (!state.currentUser) return;
  if (cachedSidebarPlugins !== null) {
    populateSidebarPluginsSlot(slot, cachedSidebarPlugins, state.isCollapsed);
    return;
  }
  void fetchEnabledSidebarPlugins().then((plugins) => {
    if (slot.isConnected) populateSidebarPluginsSlot(slot, plugins, state.isCollapsed);
  });
}

function populateSidebarPluginsSlot(
  slot: HTMLElement,
  plugins: ReadonlyArray<SidebarPluginSpec>,
  isCollapsed: boolean
): void {
  slot.replaceChildren();
  if (plugins.length === 0) return;
  const groupTitle = document.createElement("div");
  groupTitle.className = "ds-nav-group-title";
  groupTitle.textContent = isCollapsed ? "—" : t("docspace.enterpriseExt.sidebarPluginsGroup");
  slot.appendChild(groupTitle);
  for (const plugin of plugins) {
    slot.appendChild(buildSidebarPluginButton(plugin, isCollapsed));
  }
}

function buildSidebarPluginButton(plugin: SidebarPluginSpec, isCollapsed: boolean): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "ds-nav-item ds-sidebar-plugin-btn";
  btn.dataset.dsSidebarPluginId = plugin.id;
  btn.title = plugin.name;
  btn.setAttribute("aria-label", plugin.name);
  btn.appendChild(createActionSvgIcon("grid", 16));
  if (!isCollapsed) {
    btn.appendChild(Object.assign(document.createElement("span"), {
      className: "ds-nav-item-label",
      textContent: plugin.name
    }));
  }
  btn.addEventListener("click", () => launchSidebarPluginSandbox(plugin));
  return btn;
}

function launchSidebarPluginSandbox(plugin: SidebarPluginSpec): void {
  const resolvedPluginKey = plugin.pluginKey?.trim() || plugin.id;
  const dto: MountedPluginDto = {
    id: plugin.id,
    pluginKey: resolvedPluginKey,
    name: plugin.name,
    version: plugin.version || "1.0.0",
    description: plugin.description ?? "",
    entryUrl: plugin.entryUrl,
    mountPoint: "sidebar",
    isEnabled: true
  };
  openPluginSandboxModal(dto, "sidebar");
  const lastBackdrop = document.body.lastElementChild as HTMLElement | null;
  if (lastBackdrop?.classList.contains("ds-modal-backdrop")) {
    lastBackdrop.dataset.dsPluginId = plugin.id;
    lastBackdrop.dataset.dsPluginKey = resolvedPluginKey;
    lastBackdrop.dataset.dsPluginEntryUrl = plugin.entryUrl;
  }
}
