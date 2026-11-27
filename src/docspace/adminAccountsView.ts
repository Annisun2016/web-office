import { t } from "../i18n/core";
import {
  createStandardModalShell,
  mountLivePasswordPolicyHint,
  openCreateMemberModal,
  openEditMemberProfileModal,
  openGenerateInviteModal,
  openReadonlyCopyModal,
  openSelectMemberModal,
  openSingleInputModal,
  validateDynamicPassword,
  type DynamicPasswordPolicySpec
} from "./adminModals";
import { adminApiHelper, type GroupSummary } from "./adminTypesAndApi";
import { openTransferPortalOwnerModal } from "./aiAgentAndThemeExt";
import type { DocSpaceApiClient } from "./apiClient";
import { ctxItem, ctxSep, openContextMenuAt, type ContextMenuEntry } from "./contextMenuEngine";
import { openConfirmDangerModal } from "./fileDialogs";
import { notifyRequestError, showDocSpaceToast } from "./floatingProgress";
import { fetchPublicGovernance, type PortalGovernanceDto } from "./portalGovernanceViews";
import type { PortalUserType, UserProfile } from "./types";
import { createActionSvgIcon } from "./uiIcons";
import { notifyPortalOrProfileUpdated } from "./workspaceApp";

const CHANGEABLE_ROLES: readonly PortalUserType[] = ["admin", "room_admin", "user", "guest"];

function ensureDirectoryLoadingPlaceholder(container: HTMLElement): void {
  if (container.childElementCount > 0) return;
  const placeholder = document.createElement("div");
  placeholder.className = "ds-stage-loading";
  placeholder.textContent = t("docspace.admin.loadingSectionHint");
  container.appendChild(placeholder);
}

function replaceDirectoryStageAtomically(container: HTMLElement, nextNode: Node): void {
  const scrollHost = container.closest<HTMLElement>(".ds-entries-container") ?? container;
  const savedTop = scrollHost.scrollTop;
  const frag = document.createDocumentFragment();
  frag.appendChild(nextNode);
  container.replaceChildren(frag);
  if (savedTop > 0) {
    scrollHost.scrollTop = savedTop;
  }
}

function bumpDirectoryRenderSeq(container: HTMLElement): string {
  const prev = Number(container.dataset.renderSeq ?? "0") || 0;
  const nextSeq = String(prev + 1);
  container.dataset.renderSeq = nextSeq;
  return nextSeq;
}

function buildDirectoryLoadErrorCard(titleText: string, err: unknown, onRetry: () => void): HTMLElement {
  const section = document.createElement("section");
  section.className = "ds-panel-section";
  const heading = Object.assign(document.createElement("h3"), { textContent: titleText });
  const errBox = Object.assign(document.createElement("div"), {
    className: "ds-auth-error",
    textContent: err instanceof Error && err.message ? err.message : t("docspace.admin.operationFailed")
  });
  const retryBtn = makeActionBtn(t("docspace.r10.reloadBtn"), "ds-btn-secondary", onRetry);
  retryBtn.dataset.action = "retry-load";
  section.append(heading, errBox, retryBtn);
  return section;
}

function resolveDirectorySectionTitle(activeTab: string): string {
  if (activeTab === "groups") return t("docspace.admin.groupsTitle");
  if (activeTab === "guests") return t("docspace.secondaryNav.accountsGuests");
  return t("docspace.secondaryNav.accountsPeople");
}

export function canResetMemberCredentialsInDirectory(
  actorPortalType: PortalUserType,
  targetPortalType: PortalUserType
): boolean {
  if (targetPortalType === "owner") return false;
  if (targetPortalType === "admin") return actorPortalType === "owner";
  return true;
}

export function canManagePeerMemberLifecycle(
  actorPortalType: PortalUserType,
  targetPortalType: PortalUserType
): boolean {
  if (targetPortalType === "owner") return false;
  if (targetPortalType === "admin") return actorPortalType === "owner";
  return true;
}

export async function renderAccountsDirectoryPanel(
  container: HTMLElement,
  api: DocSpaceApiClient,
  currentUser: UserProfile,
  subTab = "people",
  searchQuery = "",
  onProfileUpdated?: (updated: UserProfile) => void
): Promise<void> {
  const seq = bumpDirectoryRenderSeq(container);
  ensureDirectoryLoadingPlaceholder(container);
  const activeTab = subTab || "people";
  let effectiveUser = currentUser;
  const refresh = (nextQuery = searchQuery, overriddenUser?: UserProfile): void => {
    if (overriddenUser) effectiveUser = overriddenUser;
    void renderAccountsDirectoryPanel(container, api, effectiveUser, activeTab, nextQuery, onProfileUpdated);
  };
  let rawPeople: UserProfile[];
  let governance: PortalGovernanceDto;
  try {
    [rawPeople, governance] = await Promise.all([adminApiHelper.listPeople(api), fetchPublicGovernance()]);
  } catch (loadErr: unknown) {
    if (container.dataset.renderSeq === seq) {
      replaceDirectoryStageAtomically(
        container,
        buildDirectoryLoadErrorCard(resolveDirectorySectionTitle(activeTab), loadErr, () => refresh(searchQuery))
      );
    }
    return;
  }
  if (container.dataset.renderSeq !== seq) return;
  const allPeople = Array.isArray(rawPeople) ? rawPeople : [];
  if (activeTab === "groups" && effectiveUser.capabilities.canManageGroups) {
    const groupsSec = await buildGroupsManagementSection(api, effectiveUser, allPeople, searchQuery, (nextQuery) => refresh(nextQuery));
    if (container.dataset.renderSeq === seq) replaceDirectoryStageAtomically(container, groupsSec);
    return;
  }
  const peopleSec = buildPeopleManagementSection(api, effectiveUser, governance, allPeople, activeTab === "guests", searchQuery, refresh, onProfileUpdated);
  replaceDirectoryStageAtomically(container, peopleSec);
}

function buildPeopleManagementSection(
  api: DocSpaceApiClient,
  currentUser: UserProfile,
  governance: PortalGovernanceDto,
  allPeople: readonly UserProfile[],
  isGuestsView: boolean,
  searchQuery: string,
  onRefresh: (nextQuery?: string, overriddenUser?: UserProfile) => void,
  onProfileUpdated?: (updated: UserProfile) => void
): HTMLElement {
  const section = document.createElement("section");
  section.className = "ds-panel-section";
  const head = document.createElement("div");
  head.className = "ds-section-card-head";
  const header = document.createElement("h3");
  const titleBase = isGuestsView ? t("docspace.secondaryNav.accountsGuests") : t("docspace.secondaryNav.accountsPeople");
  const listSlot = document.createElement("div");
  const renderLocalFilter = (rawQuery: string): void => {
    const queryLower = rawQuery.trim().toLowerCase();
    const matched = allPeople.filter((person) => {
      const matchKind = isGuestsView ? person.portalType === "guest" : person.portalType !== "guest";
      const matchText = !queryLower || `${person.displayName} ${person.username} ${person.email} ${person.phone ?? ""}`.toLowerCase().includes(queryLower);
      return matchKind && matchText;
    });
    header.textContent = `${titleBase} (${matched.length})`;
    renderFilteredPeopleList(listSlot, matched, allPeople, isGuestsView, api, currentUser, () => onRefresh(rawQuery));
  };
  const toolbar = buildPeopleTopToolbar(api, currentUser, governance, allPeople, isGuestsView, searchQuery, onRefresh, renderLocalFilter, onProfileUpdated);
  head.append(header, toolbar);
  section.append(head, listSlot);
  renderLocalFilter(searchQuery);
  return section;
}

function renderFilteredPeopleList(
  slot: HTMLElement,
  people: readonly UserProfile[],
  allPeople: readonly UserProfile[],
  isGuestsView: boolean,
  api: DocSpaceApiClient,
  currentUser: UserProfile,
  onMutated: () => void
): void {
  if (people.length === 0) {
    const empty = document.createElement("div");
    empty.className = "ds-section-empty-box";
    empty.textContent = isGuestsView ? t("docspace.admin.emptyGuestsList") : t("docspace.admin.emptyPeopleList");
    slot.replaceChildren(empty);
    return;
  }
  const tableWrap = document.createElement("div");
  tableWrap.className = "ds-directory-table";
  tableWrap.appendChild(buildDirectoryTableHeader());
  for (const person of people) {
    tableWrap.appendChild(buildPersonRow(person, allPeople, api, currentUser, onMutated));
  }
  slot.replaceChildren(tableWrap);
}

function buildDirectoryTableHeader(): HTMLElement {
  const head = document.createElement("div");
  head.className = "ds-directory-table-head";
  const cols = [
    t("docspace.admin.colMemberName"),
    t("docspace.admin.colAccountEmail"),
    t("docspace.admin.colPortalRole"),
    t("docspace.admin.colAccountStatus"),
    t("docspace.actions.colActions")
  ];
  for (const colText of cols) {
    head.appendChild(Object.assign(document.createElement("span"), { textContent: colText }));
  }
  return head;
}

function buildPeopleTopToolbar(
  api: DocSpaceApiClient,
  currentUser: UserProfile,
  governance: PortalGovernanceDto,
  allPeople: readonly UserProfile[],
  isGuestsView: boolean,
  searchQuery: string,
  onRefresh: (nextQuery?: string, overriddenUser?: UserProfile) => void,
  onLiveFilter: (nextQuery: string) => void,
  onProfileUpdated?: (updated: UserProfile) => void
): HTMLElement {
  const bar = document.createElement("div");
  bar.className = "ds-toolbar-group";
  const searchIn = buildCompactSearchInput(searchQuery, t("docspace.inspector.searchSubjectPlaceholder"), onLiveFilter);
  bar.appendChild(searchIn);

  const caps = currentUser.capabilities;
  if (caps.canManageAllUsers) {
    bar.appendChild(makeActionBtn(t("docspace.admin.createMemberBtn"), "ds-btn-primary", () => openCreateMemberModal(api, () => onRefresh())));
  }
  if (caps.canCreatePortalLinks && (caps.canManageAllUsers || governance.allowMemberInvitations !== false)) {
    bar.appendChild(makeActionBtn(t("docspace.admin.generateInviteBtn"), "ds-btn-secondary", () => openGenerateInviteModal(api, currentUser)));
  }
  appendOwnerOrGuestToolbarActions(bar, api, currentUser, allPeople, isGuestsView, onRefresh, onProfileUpdated);
  return bar;
}

function appendOwnerOrGuestToolbarActions(
  bar: HTMLElement,
  api: DocSpaceApiClient,
  currentUser: UserProfile,
  allPeople: readonly UserProfile[],
  isGuestsView: boolean,
  onRefresh: (nextQuery?: string, overriddenUser?: UserProfile) => void,
  onProfileUpdated?: (updated: UserProfile) => void
): void {
  const caps = currentUser.capabilities;
  if (!isGuestsView && currentUser.portalType === "owner") {
    const candidates = allPeople.filter((person) => person.id !== currentUser.id && person.status === "active" && person.portalType !== "guest");
    if (candidates.length > 0) {
      bar.appendChild(makeActionBtn(t("docspace.admin.transferPortalOwnerBtn"), "ds-btn-secondary", () => {
        openTransferPortalOwnerModal(api, candidates, () => handleOwnerTransferredSync(api, onRefresh, onProfileUpdated));
      }));
    }
  }
  if (!isGuestsView) return;
  const hasTerminatedGuests = allPeople.some(
    (person) => person.portalType === "guest" && person.status === "terminated"
  );
  appendGuestManagementButtons(bar, api, caps.canManageAllUsers, caps.canManageOwnGuests, hasTerminatedGuests, onRefresh);
}

function handleOwnerTransferredSync(
  api: DocSpaceApiClient,
  onRefresh: (nextQuery?: string, overriddenUser?: UserProfile) => void,
  onProfileUpdated?: (updated: UserProfile) => void
): void {
  showDocSpaceToast(t("docspace.admin.actionDoneToast"), false);
  notifyPortalOrProfileUpdated();
  void api
    .request<UserProfile>("GET", "/api/v1/auth/me")
    .then((freshMe) => {
      onProfileUpdated?.(freshMe);
      onRefresh(undefined, freshMe);
    })
    .catch((err: unknown) => {
      notifyRequestError(err);
      onRefresh();
    });
}

function appendGuestManagementButtons(
  bar: HTMLElement,
  api: DocSpaceApiClient,
  canManageAllUsers: boolean,
  canManageOwnGuests: boolean,
  hasTerminatedGuests: boolean,
  onRefresh: (nextQuery?: string) => void
): void {
  if (canManageAllUsers || canManageOwnGuests) {
    bar.appendChild(makeActionBtn(t("docspace.admin.approveGuestBtn"), "ds-btn-secondary", () => {
      openSingleInputModal(t("docspace.admin.approveGuestBtn"), t("docspace.admin.guestTokenLabel"), "", "", async (tok) => {
        await adminApiHelper.approveSharedGuest(api, tok);
        showDocSpaceToast(t("docspace.admin.actionDoneToast"), false);
        onRefresh();
      });
    }));
  }
  if (canManageAllUsers) {
    const purgeBtn = makeActionBtn(t("docspace.admin.purgeTerminatedGuestsBtn"), "ds-btn-danger", () => {
      if (!hasTerminatedGuests) return;
      openConfirmDangerModal(
        t("docspace.admin.purgeTerminatedGuestsBtn"),
        t("docspace.admin.purgeGuestsConfirmDesc"),
        t("docspace.admin.purgeTerminatedGuestsBtn"),
        async () => {
          await api.request("DELETE", "/api/v1/people/guests/terminated");
          showDocSpaceToast(t("docspace.admin.actionDoneToast"), false);
          onRefresh();
        }
      );
    });
    purgeBtn.dataset.action = "purge-terminated-guests";
    if (!hasTerminatedGuests) {
      purgeBtn.disabled = true;
      purgeBtn.title = t("docspace.r14.noTerminatedGuestsTip");
    }
    bar.appendChild(purgeBtn);
  }
}

function buildPersonRow(
  person: UserProfile,
  allPeople: readonly UserProfile[],
  api: DocSpaceApiClient,
  currentUser: UserProfile,
  onMutated: () => void
): HTMLElement {
  const row = document.createElement("div");
  row.className = "ds-directory-row";
  const nameCell = buildPersonNameAvatarCell(person);
  const acctCell = Object.assign(document.createElement("span"), {
    className: "ds-directory-acct",
    textContent: person.username || person.email || person.phone || "-"
  });
  const roleWrap = document.createElement("span");
  roleWrap.appendChild(Object.assign(document.createElement("span"), {
    className: "ds-role-pill",
    textContent: t(`docspace.portalRoles.${person.portalType}`)
  }));
  const isOk = person.status !== "terminated";
  const statusDot = Object.assign(document.createElement("span"), {
    className: `ds-status-dot ${isOk ? "is-ok" : "is-off"}`,
    textContent: `● ${isOk ? t("docspace.admin.statusActive") : t("docspace.admin.statusTerminated")}`
  });
  const actions = buildPersonRowActionSlot(person, allPeople, api, currentUser, row, onMutated);
  row.append(nameCell, acctCell, roleWrap, statusDot, actions);
  return row;
}

function buildPersonRowActionSlot(
  person: UserProfile,
  allPeople: readonly UserProfile[],
  api: DocSpaceApiClient,
  currentUser: UserProfile,
  row: HTMLElement,
  onMutated: () => void
): HTMLElement {
  const actions = document.createElement("div");
  actions.className = "ds-directory-actions";
  const menuItems = buildPersonContextItems(person, allPeople, api, currentUser, onMutated);
  if (menuItems.length === 0) return actions;

  const openMenu = (ev: MouseEvent): void => openContextMenuAt(ev.clientX, ev.clientY, menuItems);
  const moreBtn = document.createElement("button");
  moreBtn.type = "button";
  moreBtn.className = "ds-icon-btn ds-row-more-btn";
  const moreLabel = t("docspace.contextMenu.moreSub");
  moreBtn.title = moreLabel;
  moreBtn.setAttribute("aria-label", moreLabel);
  moreBtn.appendChild(createActionSvgIcon("moreHorizontal", 16));
  moreBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    openMenu(ev);
  });
  row.addEventListener("contextmenu", (ev) => {
    ev.preventDefault();
    openMenu(ev);
  });
  actions.appendChild(moreBtn);
  return actions;
}

function buildPersonNameAvatarCell(person: UserProfile): HTMLElement {
  const cell = document.createElement("div");
  cell.className = "ds-entry-meta";
  const avatar = document.createElement("span");
  avatar.className = "ds-user-avatar";
  if (person.avatarColor) avatar.style.background = person.avatarColor;
  if (person.avatarDataUrl) {
    avatar.style.overflow = "hidden";
    const img = Object.assign(document.createElement("img"), { src: person.avatarDataUrl });
    img.style.cssText = "width:100%;height:100%;object-fit:cover;display:block;";
    avatar.appendChild(img);
  } else {
    avatar.textContent = (person.displayName || "U").slice(0, 1).toUpperCase();
  }
  const nameSpan = Object.assign(document.createElement("strong"), { textContent: person.displayName });
  cell.append(avatar, nameSpan);
  return cell;
}

function buildPersonContextItems(
  person: UserProfile,
  allPeople: readonly UserProfile[],
  api: DocSpaceApiClient,
  currentUser: UserProfile,
  onMutated: () => void
): ContextMenuEntry[] {
  const entries: ContextMenuEntry[] = [];
  const caps = currentUser.capabilities;
  if (person.portalType === "guest" && (caps.canManageAllUsers || caps.canManageOwnGuests)) {
    entries.push(
      ctxItem("guest-token", t("docspace.admin.shareGuestTokenBtn"), createActionSvgIcon("share", 15), () => {
        void adminApiHelper.shareGuestToken(api, person.id).then((res) => {
          openReadonlyCopyModal(t("docspace.admin.shareGuestTokenBtn"), t("docspace.admin.guestTokenLabel"), res.shareToken);
        }).catch(notifyRequestError);
      })
    );
  }
  if (!caps.canManageAllUsers || person.portalType === "owner" || person.id === currentUser.id) {
    return entries;
  }
  entries.push(...buildAdminPersonLifecycleMenuItems(person, allPeople, api, currentUser, onMutated));
  return entries;
}

interface ReassignCheckSummaryDto {
  isReassignNeeded?: boolean;
  ownedRoomsCount?: number;
  sharedMyItemCount?: number;
}

function handleMemberRoleChangeClick(
  api: DocSpaceApiClient,
  person: UserProfile,
  targetRole: PortalUserType,
  onMutated: () => void
): void {
  if (targetRole === person.portalType) return;
  if (person.portalType !== "guest" && targetRole === "guest") {
    void openMemberDangerConfirmWithAssetWarning(
      api,
      person,
      t("docspace.r17.demoteToGuestConfirmTitle"),
      t("docspace.r17.demoteToGuestConfirmDesc", { name: person.displayName }),
      t("docspace.r17.demoteToGuestConfirmBtn"),
      async () => {
        await adminApiHelper.updateMemberRole(api, person.id, "guest");
        showDocSpaceToast(t("docspace.admin.actionDoneToast"), false);
        onMutated();
      }
    );
    return;
  }
  void adminApiHelper
    .updateMemberRole(api, person.id, targetRole)
    .then(() => {
      showDocSpaceToast(t("docspace.admin.actionDoneToast"), false);
      onMutated();
    })
    .catch(notifyRequestError);
}

function buildAdminPersonLifecycleMenuItems(
  person: UserProfile,
  allPeople: readonly UserProfile[],
  api: DocSpaceApiClient,
  currentUser: UserProfile,
  onMutated: () => void
): ContextMenuEntry[] {
  const reassignCandidates = allPeople.filter(
    (candidate) =>
      candidate.id !== person.id &&
      candidate.status === "active" &&
      (candidate.portalType === "owner" || candidate.portalType === "admin" || candidate.portalType === "room_admin")
  );
  if (!canManagePeerMemberLifecycle(currentUser.portalType, person.portalType)) {
    return [buildPersonReassignMenuItem(person, reassignCandidates, api, currentUser.id, onMutated)];
  }
  const roleChildren = CHANGEABLE_ROLES.map((role) =>
    ctxItem(
      `role-${role}`,
      t(`docspace.portalRoles.${role}`),
      createActionSvgIcon("edit", 15),
      () => handleMemberRoleChangeClick(api, person, role, onMutated),
      { disabled: role === person.portalType }
    )
  );
  const menuItems: ContextMenuEntry[] = [
    ctxItem("person-edit-profile", t("docspace.r7.editMemberTitle"), createActionSvgIcon("edit", 15), () => {
      openEditMemberProfileModal(api, person, currentUser.capabilities.canManageGroups, onMutated);
    }),
    ctxItem("person-role-sub", t("docspace.profileView.changeUserType"), createActionSvgIcon("share", 15), undefined, { children: roleChildren })
  ];
  if (canResetMemberCredentialsInDirectory(currentUser.portalType, person.portalType)) {
    menuItems.push(...buildMemberCredentialResetMenuItems(person, api, onMutated));
  }
  menuItems.push(
    ctxSep("sep-person-life"),
    ...buildAdminPersonDangerAndTransferItems(person, reassignCandidates, api, currentUser.id, onMutated)
  );
  return menuItems;
}

function buildMemberCredentialResetMenuItems(
  person: UserProfile,
  api: DocSpaceApiClient,
  onMutated: () => void
): ContextMenuEntry[] {
  return [
    ctxItem("person-reset-pwd", t("docspace.profileView.resetPassword"), createActionSvgIcon("lock", 15), () => {
      openAdminResetMemberPasswordModal(api, person.id, onMutated);
    }),
    ctxItem("person-reset-tfa", t("docspace.profileView.resetTfa"), createActionSvgIcon("lock", 15), () => {
      openConfirmDangerModal(
        t("docspace.profileView.resetTfa"),
        t("docspace.r9.resetTfaConfirmDesc", { name: person.displayName }),
        t("docspace.profileView.resetTfa"),
        async () => {
          await adminApiHelper.adminResetTfa(api, person.id);
          showDocSpaceToast(t("docspace.admin.actionDoneToast"), false);
          onMutated();
        }
      );
    })
  ];
}

function openAdminResetMemberPasswordModal(api: DocSpaceApiClient, userId: string, onMutated: () => void): void {
  let policyHandle: ReturnType<typeof mountLivePasswordPolicyHint> | null = null;
  openSingleInputModal(
    t("docspace.profileView.resetPassword"),
    t("docspace.profileView.newPasswordLabel"),
    "",
    t("docspace.auth.passwordPlaceholder"),
    async (pwd) => {
      await adminApiHelper.adminResetPassword(api, userId, pwd);
      showDocSpaceToast(t("docspace.admin.actionDoneToast"), false);
      onMutated();
    },
    {
      inputType: "password",
      trimValue: false,
      mountFieldAddon: (fieldWrap) => {
        policyHandle = mountLivePasswordPolicyHint(fieldWrap);
      },
      validate: async (pwd) => {
        const livePolicy: DynamicPasswordPolicySpec = policyHandle ? await policyHandle.getLatestPolicy() : {};
        const pwdErr = validateDynamicPassword(pwd, livePolicy);
        return pwdErr || null;
      }
    }
  );
}

function buildPersonReassignMenuItem(
  person: UserProfile,
  reassignCandidates: readonly UserProfile[],
  api: DocSpaceApiClient,
  defaultAdminId: string,
  onMutated: () => void
): ContextMenuEntry {
  const preferredId = reassignCandidates.some((item) => item.id === defaultAdminId)
    ? defaultAdminId
    : (reassignCandidates[0]?.id ?? "");
  return ctxItem("person-reassign", t("docspace.admin.reassignBtn"), createActionSvgIcon("move", 15), () => {
    void (adminApiHelper.checkReassign(api, person.id) as Promise<ReassignCheckSummaryDto>).then((checkRes) => {
      const ownedRooms = checkRes?.ownedRoomsCount ?? 0;
      const sharedItems = checkRes?.sharedMyItemCount ?? 0;
      const summaryText = t("docspace.r14.reassignAssetSummaryFmt", {
        name: person.displayName,
        rooms: ownedRooms,
        shared: sharedItems
      });
      openSelectMemberModal(
        t("docspace.admin.reassignBtn"),
        reassignCandidates,
        preferredId,
        async (targetId) => {
          await adminApiHelper.reassignData(api, person.id, targetId);
          showDocSpaceToast(t("docspace.admin.actionDoneToast"), false);
          onMutated();
        },
        {
          summaryBannerText: summaryText,
          emptyCandidatesHint: t("docspace.r14.reassignNoCandidatesHint")
        }
      );
    }).catch(notifyRequestError);
  });
}

function buildAdminPersonDangerAndTransferItems(
  person: UserProfile,
  reassignCandidates: readonly UserProfile[],
  api: DocSpaceApiClient,
  defaultAdminId: string,
  onMutated: () => void
): ContextMenuEntry[] {
  const reassignItem = buildPersonReassignMenuItem(person, reassignCandidates, api, defaultAdminId, onMutated);
  return [reassignItem, ...buildPersonStatusLifecycleItems(person, api, onMutated)];
}

async function openMemberDangerConfirmWithAssetWarning(
  api: DocSpaceApiClient,
  person: UserProfile,
  modalTitle: string,
  baseDesc: string,
  confirmLabel: string,
  onConfirmed: () => Promise<void>
): Promise<void> {
  const checkRes = await (adminApiHelper.checkReassign(api, person.id) as Promise<ReassignCheckSummaryDto>).catch(
    () => null
  );
  const ownedRooms = checkRes?.ownedRoomsCount ?? 0;
  const sharedItems = checkRes?.sharedMyItemCount ?? 0;
  const hasUnreassigned = Boolean(checkRes?.isReassignNeeded) || ownedRooms > 0 || sharedItems > 0;
  const finalDesc = hasUnreassigned
    ? `${baseDesc}\n\n${t("docspace.r14.unreassignedAssetsWarnFmt", { rooms: ownedRooms, shared: sharedItems })}`
    : baseDesc;
  openConfirmDangerModal(modalTitle, finalDesc, confirmLabel, onConfirmed);
}

function buildPersonStatusLifecycleItems(
  person: UserProfile,
  api: DocSpaceApiClient,
  onMutated: () => void
): ContextMenuEntry[] {
  if (person.status === "active") {
    return [
      ctxItem("person-term", t("docspace.admin.terminateBtn"), createActionSvgIcon("trash", 15), () => {
        void openMemberDangerConfirmWithAssetWarning(
          api,
          person,
          t("docspace.admin.terminateBtn"),
          t("docspace.admin.terminateConfirmDesc", { name: person.displayName }),
          t("docspace.admin.terminateBtn"),
          async () => {
            await adminApiHelper.terminateMember(api, person.id);
            showDocSpaceToast(t("docspace.admin.actionDoneToast"), false);
            onMutated();
          }
        );
      }, { danger: true })
    ];
  }
  return [
    ctxItem("person-rest", t("docspace.admin.restoreBtn"), createActionSvgIcon("restore", 15), () => {
      void adminApiHelper.restoreMember(api, person.id).then(() => {
        showDocSpaceToast(t("docspace.admin.actionDoneToast"), false);
        onMutated();
      }).catch(notifyRequestError);
    }),
    ctxItem("person-purge", t("docspace.admin.purgeMemberBtn"), createActionSvgIcon("trash", 15), () => {
      void openMemberDangerConfirmWithAssetWarning(
        api,
        person,
        t("docspace.admin.purgeMemberBtn"),
        t("docspace.actions.purgeConfirmDesc", { name: person.displayName }),
        t("docspace.admin.purgeMemberBtn"),
        async () => {
          await api.request("DELETE", `/api/v1/people/${encodeURIComponent(person.id)}`);
          showDocSpaceToast(t("docspace.admin.actionDoneToast"), false);
          onMutated();
        }
      );
    }, { danger: true })
  ];
}

async function buildGroupsManagementSection(
  api: DocSpaceApiClient,
  currentUser: UserProfile,
  allPeople: readonly UserProfile[],
  initialQuery: string,
  onMutated: (nextQuery?: string) => void
): Promise<HTMLElement> {
  let currentQuery = initialQuery;
  let rawGroups: GroupSummary[];
  try {
    rawGroups = await adminApiHelper.listGroups(api);
  } catch (loadErr: unknown) {
    return buildDirectoryLoadErrorCard(t("docspace.admin.groupsTitle"), loadErr, () => onMutated(currentQuery));
  }
  const section = document.createElement("section");
  section.className = "ds-panel-section";
  const nonGuestMembers = allPeople.filter((person) => person.portalType !== "guest" && person.status === "active");
  const groups = Array.isArray(rawGroups) ? rawGroups : [];
  const head = document.createElement("div");
  head.className = "ds-section-card-head";
  const header = document.createElement("h3");
  const listSlot = document.createElement("div");

  const renderGroupFilter = (rawQuery: string): void => {
    currentQuery = rawQuery;
    const queryLower = rawQuery.trim().toLowerCase();
    const matched = groups.filter((grp) => !queryLower || `${grp.name} ${grp.managerName ?? ""}`.toLowerCase().includes(queryLower));
    header.textContent = `${t("docspace.admin.groupsTitle")} (${matched.length})`;
    renderFilteredGroupsList(listSlot, matched, nonGuestMembers, api, currentUser.capabilities.canManageGroups, () => onMutated(currentQuery));
  };
  const toolbar = buildGroupsToolbar(api, currentUser.capabilities.canManageGroups, initialQuery, renderGroupFilter, () => onMutated(currentQuery));
  head.append(header, toolbar);
  section.append(head, listSlot);
  renderGroupFilter(initialQuery);
  return section;
}

function buildGroupsToolbar(
  api: DocSpaceApiClient,
  canManageGroups: boolean,
  initialQuery: string,
  onLiveFilter: (queryText: string) => void,
  onMutated: () => void
): HTMLElement {
  const bar = document.createElement("div");
  bar.className = "ds-toolbar-group";
  bar.appendChild(buildCompactSearchInput(initialQuery, t("docspace.admin.searchGroupsPlaceholder"), onLiveFilter));
  if (canManageGroups) {
    bar.appendChild(
      makeActionBtn(t("docspace.admin.createGroupBtn"), "ds-btn-primary", () => {
        openSingleInputModal(t("docspace.admin.createGroupBtn"), t("docspace.admin.groupNameLabel"), "", t("docspace.admin.groupNamePlaceholder"), async (grpName) => {
          await adminApiHelper.createGroup(api, grpName);
          onMutated();
        });
      })
    );
  }
  return bar;
}

function renderFilteredGroupsList(
  slot: HTMLElement,
  groups: readonly GroupSummary[],
  nonGuestMembers: readonly UserProfile[],
  api: DocSpaceApiClient,
  canManageGroups: boolean,
  onMutated: () => void
): void {
  if (groups.length === 0) {
    slot.replaceChildren(Object.assign(document.createElement("div"), {
      className: "ds-section-empty-box",
      textContent: t("docspace.admin.emptyGroupsList")
    }));
    return;
  }
  const list = document.createElement("div");
  list.className = "ds-list-stack";
  for (const grp of groups) {
    list.appendChild(buildGroupRow(grp, nonGuestMembers, api, canManageGroups, onMutated));
  }
  slot.replaceChildren(list);
}

function buildGroupRow(
  grp: GroupSummary,
  nonGuestMembers: readonly UserProfile[],
  api: DocSpaceApiClient,
  canManageGroups: boolean,
  onMutated: () => void
): HTMLElement {
  const row = document.createElement("div");
  row.className = "ds-entry-row";
  const info = document.createElement("span");
  const mgrTag = grp.managerName ? ` · ${t("docspace.profileView.assignGroupManager")}: ${grp.managerName}` : "";
  info.textContent = `${grp.name} (${t("docspace.admin.groupMemberCountFmt", { count: grp.memberCount })})${mgrTag}`;
  const actions = document.createElement("div");
  actions.className = "ds-toolbar-group";

  if (canManageGroups) {
    actions.appendChild(
      makeActionBtn(t("docspace.profileView.manageGroupMembers"), "ds-btn-ghost", () => {
        openGroupMembersModal(api, grp.id, grp.name, nonGuestMembers, onMutated);
      })
    );
    const moreBtn = document.createElement("button");
    moreBtn.type = "button";
    moreBtn.className = "ds-icon-btn ds-row-more-btn";
    const moreLabel = t("docspace.contextMenu.moreSub");
    moreBtn.title = moreLabel;
    moreBtn.setAttribute("aria-label", moreLabel);
    moreBtn.appendChild(createActionSvgIcon("moreHorizontal", 16));
    const openGrpMenu = (ev: MouseEvent): void => {
      openContextMenuAt(ev.clientX, ev.clientY, buildGroupContextItems(grp, nonGuestMembers, api, onMutated));
    };
    moreBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      openGrpMenu(ev);
    });
    row.addEventListener("contextmenu", (ev) => {
      ev.preventDefault();
      openGrpMenu(ev);
    });
    actions.appendChild(moreBtn);
  }
  row.append(info, actions);
  return row;
}

function buildGroupContextItems(
  grp: GroupSummary,
  nonGuestMembers: readonly UserProfile[],
  api: DocSpaceApiClient,
  onMutated: () => void
): ContextMenuEntry[] {
  return [
    ctxItem("grp-members", t("docspace.profileView.manageGroupMembers"), createActionSvgIcon("info", 15), () => {
      openGroupMembersModal(api, grp.id, grp.name, nonGuestMembers, onMutated);
    }),
    ctxItem("grp-rename", t("docspace.profileView.renameGroup"), createActionSvgIcon("rename", 15), () => {
      openSingleInputModal(t("docspace.profileView.renameGroup"), t("docspace.admin.groupNameLabel"), grp.name, "", async (nextName) => {
        await adminApiHelper.updateGroup(api, grp.id, nextName, grp.description ?? "", grp.managerId ?? "");
        onMutated();
      });
    }),
    ctxItem("grp-manager", t("docspace.profileView.assignGroupManager"), createActionSvgIcon("share", 15), () => {
      const activeMgrId =
        grp.managerId && nonGuestMembers.some((member) => member.id === grp.managerId) ? grp.managerId : "";
      openSelectMemberModal(
        t("docspace.profileView.assignGroupManager"),
        nonGuestMembers,
        activeMgrId,
        async (uid) => {
          await adminApiHelper.updateGroup(api, grp.id, grp.name, grp.description ?? "", uid);
          onMutated();
        },
        { allowEmptyOptionLabel: t("docspace.r14.noGroupManagerOption") }
      );
    }),
    ctxSep("sep-grp-del"),
    ctxItem("grp-del", t("docspace.profileView.deleteGroup"), createActionSvgIcon("trash", 15), () => {
      openConfirmDangerModal(t("docspace.profileView.deleteGroup"), t("docspace.actions.purgeConfirmDesc", { name: grp.name }), t("docspace.profileView.deleteGroup"), async () => {
        await adminApiHelper.deleteGroup(api, grp.id);
        onMutated();
      });
    }, { danger: true })
  ];
}

interface ShuttleModalState {
  filterText: string;
  currentMembers: UserProfile[];
  detailReqSeq: number;
  readonly pendingUserIds: Set<string>;
}

function createShuttleModalController(
  api: DocSpaceApiClient,
  groupId: string,
  nonGuestMembers: readonly UserProfile[],
  shuttleHost: HTMLElement,
  onMutated: () => void
): { refreshGroupDetail: () => Promise<void>; setFilter: (nextFilter: string) => void } {
  const state: ShuttleModalState = { filterText: "", currentMembers: [], detailReqSeq: 0, pendingUserIds: new Set() };
  const renderShuttlePanes = (): void => {
    renderGroupShuttleColumns(shuttleHost, api, groupId, nonGuestMembers, state.currentMembers, state.filterText, state.pendingUserIds, runMemberMutation);
  };
  const refreshGroupDetail = async (): Promise<void> => {
    const currentSeq = ++state.detailReqSeq;
    try {
      const detail = await adminApiHelper.getGroupDetail(api, groupId);
      if (currentSeq !== state.detailReqSeq) return;
      state.currentMembers = Array.isArray(detail?.members) ? detail.members : [];
      renderShuttlePanes();
    } catch (err: unknown) {
      if (currentSeq === state.detailReqSeq) notifyRequestError(err);
    }
  };
  const runMemberMutation = async (uid: string, task: () => Promise<unknown>): Promise<void> => {
    if (state.pendingUserIds.has(uid)) return;
    state.pendingUserIds.add(uid);
    try {
      await task();
      await refreshGroupDetail();
      onMutated();
    } catch (err: unknown) {
      notifyRequestError(err);
    } finally {
      state.pendingUserIds.delete(uid);
      renderShuttlePanes();
    }
  };
  return {
    refreshGroupDetail,
    setFilter: (nextFilter: string): void => {
      state.filterText = nextFilter;
      renderShuttlePanes();
    }
  };
}

function openGroupMembersModal(
  api: DocSpaceApiClient,
  groupId: string,
  groupName: string,
  nonGuestMembers: readonly UserProfile[],
  onMutated: () => void
): void {
  const { backdrop, modal } = createStandardModalShell(`${groupName} · ${t("docspace.profileView.manageGroupMembers")}`, { widthPx: 740 });
  const shuttleHost = Object.assign(document.createElement("div"), { className: "ds-group-shuttle" });
  const ctrl = createShuttleModalController(api, groupId, nonGuestMembers, shuttleHost, onMutated);
  const searchIn = buildFullWidthSearchInput("", t("docspace.inspector.searchSubjectPlaceholder"), (val) => ctrl.setFilter(val));
  const closeRow = Object.assign(document.createElement("div"), { className: "ds-modal-actions" });
  closeRow.appendChild(makeActionBtn(t("docspace.actions.confirm"), "ds-btn-primary", () => backdrop.remove()));
  modal.append(searchIn, shuttleHost, closeRow);
  void ctrl.refreshGroupDetail();
}

function renderGroupShuttleColumns(
  host: HTMLElement,
  api: DocSpaceApiClient,
  groupId: string,
  allCandidates: readonly UserProfile[],
  members: readonly UserProfile[],
  rawFilter: string,
  pendingUserIds: ReadonlySet<string>,
  runMemberMutation: (uid: string, task: () => Promise<unknown>) => Promise<void>
): void {
  const queryLower = rawFilter.trim().toLowerCase();
  const memberIds = new Set(members.map((member) => member.id));
  const matchUser = (person: UserProfile): boolean =>
    !queryLower || `${person.displayName} ${person.username} ${person.email}`.toLowerCase().includes(queryLower);

  const available = allCandidates.filter((person) => !memberIds.has(person.id) && matchUser(person));
  const inGroup = members.filter(matchUser);

  host.replaceChildren(
    buildShuttlePane(
      `${t("docspace.admin.groupAddCandidatesTitle")} (${available.length})`,
      available,
      t("docspace.admin.emptyAvailableMembers"),
      t("docspace.r8.groupAddShortBtn"),
      "ds-btn-secondary ds-btn-xs",
      pendingUserIds,
      (uid) => runMemberMutation(uid, () => adminApiHelper.addGroupMember(api, groupId, uid))
    ),
    buildShuttlePane(
      `${t("docspace.admin.groupCurrentMembersTitle")} (${inGroup.length})`,
      inGroup,
      t("docspace.admin.emptyGroupMembers"),
      t("docspace.inspector.removeAccessBtn"),
      "ds-btn-ghost ds-btn-xs",
      pendingUserIds,
      (uid) => runMemberMutation(uid, () => adminApiHelper.removeGroupMember(api, groupId, uid))
    )
  );
}

function buildShuttlePane(
  titleText: string,
  users: readonly UserProfile[],
  emptyText: string,
  btnLabel: string,
  btnVariant: string,
  pendingUserIds: ReadonlySet<string>,
  onAction: (userId: string) => Promise<void>
): HTMLElement {
  const pane = document.createElement("div");
  pane.className = "ds-group-shuttle-col";
  const h4 = Object.assign(document.createElement("h4"), { textContent: titleText });
  pane.appendChild(h4);
  const list = document.createElement("div");
  list.className = "ds-group-shuttle-list";
  if (users.length === 0) {
    list.appendChild(Object.assign(document.createElement("p"), { className: "ds-acl-sub", textContent: emptyText }));
  }
  for (const user of users) {
    list.appendChild(buildShuttleMemberRow(user, btnLabel, btnVariant, pendingUserIds.has(user.id), onAction));
  }
  pane.appendChild(list);
  return pane;
}

function buildShuttleMemberInfoCol(user: UserProfile): HTMLElement {
  const infoCol = Object.assign(document.createElement("div"), { className: "ds-shuttle-member-info" });
  const accountText = user.username || user.email || user.phone || user.id.slice(0, 8);
  infoCol.title = `${user.displayName} (${accountText})`;
  const nameRow = Object.assign(document.createElement("div"), { className: "ds-toolbar-group" });
  nameRow.appendChild(Object.assign(document.createElement("strong"), { textContent: user.displayName, title: user.displayName }));
  if (user.status === "terminated") {
    const termBadge = Object.assign(document.createElement("span"), {
      className: "ds-role-pill ds-status-terminated-badge",
      textContent: t("docspace.admin.statusTerminated")
    });
    termBadge.dataset.memberTerminated = "1";
    nameRow.appendChild(termBadge);
  }
  infoCol.append(nameRow, Object.assign(document.createElement("span"), { className: "ds-acl-sub", textContent: accountText, title: accountText }));
  return infoCol;
}

function buildShuttleMemberRow(
  user: UserProfile,
  btnLabel: string,
  btnVariant: string,
  isPending: boolean,
  onAction: (userId: string) => Promise<void>
): HTMLElement {
  const row = Object.assign(document.createElement("div"), { className: "ds-entry-row" });
  row.dataset.shuttleUserId = user.id;
  const actBtn = makeActionBtn(btnLabel, btnVariant, () => {
    if (actBtn.disabled) return;
    actBtn.disabled = true;
    actBtn.classList.add("is-busy");
    void onAction(user.id);
  });
  actBtn.dataset.shuttleActionUserId = user.id;
  if (isPending) {
    actBtn.disabled = true;
    actBtn.classList.add("is-busy");
  }
  row.append(buildShuttleMemberInfoCol(user), actBtn);
  return row;
}

function buildFullWidthSearchInput(value: string, placeholder: string, onInput: (val: string) => void): HTMLInputElement {
  const searchIn = document.createElement("input");
  searchIn.type = "search";
  searchIn.className = "ds-input";
  searchIn.value = value;
  searchIn.placeholder = placeholder;
  searchIn.addEventListener("input", () => onInput(searchIn.value));
  return searchIn;
}

function buildCompactSearchInput(value: string, placeholder: string, onInput: (val: string) => void): HTMLInputElement {
  const searchIn = document.createElement("input");
  searchIn.type = "search";
  searchIn.className = "ds-input ds-search-compact";
  searchIn.value = value;
  searchIn.placeholder = placeholder;
  searchIn.addEventListener("input", () => onInput(searchIn.value));
  return searchIn;
}

function makeActionBtn(label: string, variant: string, onClick: () => void): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = `ds-btn ${variant}`;
  btn.textContent = label;
  btn.addEventListener("click", onClick);
  return btn;
}
