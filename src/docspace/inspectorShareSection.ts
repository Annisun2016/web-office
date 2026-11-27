import { getLocale, t } from "../i18n/core";
import { bindAsyncModalSubmit, createStandardModalShell, openReadonlyCopyModal } from "./adminModals";
import {
  adminApiHelper,
  convertLocalDateInputToEndOfDayIso,
  escapeHtmlAttributeValue,
  formatExpiresAtToLocalDateInput,
  formatLocalTodayIsoDate,
  isExternalLinkExpired,
  validateInviteExpiryAndMaxUses,
  type GroupSummary
} from "./adminTypesAndApi";
import type { DocSpaceApiClient } from "./apiClient";
import { copyTextWithFallback } from "./clipboardFallback";
import { confirmDangerAsyncModal } from "./fileDialogs";
import { notifyRequestError, showDocSpaceToast } from "./floatingProgress";
import type { SelectedItemRef } from "./inspectorDrawer";
import { fetchPublicGovernance } from "./portalGovernanceViews";
import type { ExternalLinkRecord, ShareRole, SubjectGrantDetail, UserProfile } from "./types";

export {
  convertLocalDateInputToEndOfDayIso,
  formatExpiresAtToLocalDateInput,
  formatLocalTodayIsoDate,
  isExternalLinkExpired,
  validateInviteExpiryAndMaxUses
};

type RoleTargetMode = "member" | "invite" | "link";
const shareSectionRenderTokens = new WeakMap<HTMLElement, number>();

export interface PortalSharePolicySnapshot {
  allowExternalShare: boolean;
  allowMemberInvitations: boolean;
  canManagePortal: boolean;
  currentUserId?: string;
}

let cachedSharePolicy: PortalSharePolicySnapshot = {
  allowExternalShare: true,
  allowMemberInvitations: true,
  canManagePortal: false,
  currentUserId: ""
};

export function setPortalSharePolicyCache(patch: Partial<PortalSharePolicySnapshot>): void {
  cachedSharePolicy = { ...cachedSharePolicy, ...patch };
}

function tr(zhText: string, enText: string): string {
  return getLocale() === "en-US" ? enText : zhText;
}

function trShareText(key: string, zhText: string, enText: string, params?: Readonly<Record<string, string | number>>): string {
  const val = t(key, params);
  if (val !== key) return val;
  const raw = getLocale() === "en-US" ? enText : zhText;
  return params ? raw.replace(/\{([A-Za-z0-9_]+)\}/g, (full, tok: string) => (tok in params ? String(params[tok]) : full)) : raw;
}

function isNestedInsideRoom(selected: SelectedItemRef): boolean {
  if (selected.kind === "folder" && selected.item.folderType.endsWith("_room")) {
    return false;
  }
  const item = selected.item;
  if (Boolean(item.rootRoomId) || Boolean(item.rootRoomType)) return true;
  return (
    item.rootFolderType === "virtual_rooms_root" ||
    item.rootFolderType === "forms_root" ||
    item.rootFolderType === "ai_agents_root"
  );
}

function buildShareSectionErrorRetryCard(err: unknown, onRetry: () => void): HTMLElement {
  const card = document.createElement("div");
  card.className = "ds-panel-section";
  const errBox = Object.assign(document.createElement("div"), {
    className: "ds-auth-error",
    textContent: err instanceof Error && err.message ? err.message : t("docspace.admin.operationFailed")
  });
  const retryBtn = makeBtn(t("docspace.r10.reloadBtn"), "ds-btn-secondary ds-btn-xs", onRetry);
  retryBtn.dataset.action = "retry-share-load";
  card.append(errBox, retryBtn);
  return card;
}

function buildArchivedShareReadonlyBanner(): HTMLElement {
  const banner = document.createElement("div");
  banner.className = "ds-badge-warn";
  banner.dataset.archiveReadonly = "1";
  banner.textContent = t("docspace.r17.archiveShareReadonlyHint");
  return banner;
}

function buildArchivedReadonlyGrantsCard(grants: readonly SubjectGrantDetail[]): HTMLElement | null {
  if (grants.length === 0) return null;
  const box = document.createElement("div");
  box.className = "ds-panel-section";
  box.appendChild(Object.assign(document.createElement("h4"), { textContent: t("docspace.inspector.authorizedSubjectsTitle") }));
  for (const grant of grants) {
    const row = Object.assign(document.createElement("div"), { className: "ds-acl-row ds-acl-row-stacked" });
    const pill = Object.assign(document.createElement("span"), {
      className: "ds-role-pill",
      textContent: t(`docspace.shareRoles.${grant.shareRole}`)
    });
    row.append(buildGrantSubjectIdentity(grant), pill);
    box.appendChild(row);
  }
  return box;
}

function mergeRoomGrantsIntoSubjects(
  rawPeople: readonly UserProfile[],
  rawGroups: readonly GroupSummary[],
  roomGrants: readonly SubjectGrantDetail[]
): { people: UserProfile[]; groups: GroupSummary[] } {
  const people = [...rawPeople];
  const groups = [...rawGroups];
  const seenUserIds = new Set(people.map((person) => person.id));
  const seenGroupIds = new Set(groups.map((grp) => grp.id));
  for (const grant of roomGrants) {
    if (grant.subjectType === "user" && grant.subjectId && !seenUserIds.has(grant.subjectId)) {
      seenUserIds.add(grant.subjectId);
      people.push({
        id: grant.subjectId,
        username: grant.account || "",
        email: "",
        displayName: grant.displayName || grant.account || grant.subjectId.slice(0, 8),
        portalType: "user",
        status: "active",
        activationStatus: "activated",
        avatarColor: grant.avatarColor || "#164e63",
        isTotpEnabled: false,
        quotaBytes: 0,
        capabilities: {
          isPaidSeat: true,
          canManagePortal: false,
          canManageAllUsers: false,
          canManageOwnGuests: false,
          canManageGroups: false,
          canCreateRooms: false,
          canCreatePortalLinks: false,
          hasPersonalSpace: true
        },
        createdAt: grant.updatedAt || "",
        updatedAt: grant.updatedAt || ""
      });
    } else if (grant.subjectType === "group" && grant.subjectId && !seenGroupIds.has(grant.subjectId)) {
      seenGroupIds.add(grant.subjectId);
      groups.push({ id: grant.subjectId, name: grant.displayName || grant.subjectId, description: "", memberCount: 0 });
    }
  }
  return { people, groups };
}

export async function renderShareAndLinksTab(
  body: HTMLElement,
  api: DocSpaceApiClient,
  selected: SelectedItemRef,
  onMutated: () => void
): Promise<void> {
  const token = (shareSectionRenderTokens.get(body) ?? 0) + 1;
  shareSectionRenderTokens.set(body, token);
  const isArchived = selected.item.rootFolderType === "archive_root";
  if (isArchived) {
    const rawGrants = selected.item.capabilities.canManageAcl
      ? await api.listSubjectGrants(selected.kind, selected.item.id).catch(() => [] as SubjectGrantDetail[])
      : [];
    if (shareSectionRenderTokens.get(body) !== token) return;
    const frag = document.createDocumentFragment();
    frag.append(buildArchivedShareReadonlyBanner(), buildReadonlyAccessCard(selected));
    const roGrantsCard = buildArchivedReadonlyGrantsCard(Array.isArray(rawGrants) ? rawGrants : []);
    if (roGrantsCard) frag.appendChild(roGrantsCard);
    body.replaceChildren(frag);
    return;
  }
  if (!selected.item.capabilities.canManageAcl) {
    body.replaceChildren(buildReadonlyAccessCard(selected));
    return;
  }
  if (body.childElementCount === 0) {
    body.appendChild(Object.assign(document.createElement("div"), {
      className: "ds-stage-loading",
      textContent: t("docspace.admin.loadingSectionHint")
    }));
  }
  await loadAndMountMutableShareSection(body, token, api, selected, onMutated);
}

async function loadAndMountMutableShareSection(
  body: HTMLElement,
  token: number,
  api: DocSpaceApiClient,
  selected: SelectedItemRef,
  onMutated: () => void
): Promise<void> {
  const insideRoom = isNestedInsideRoom(selected);
  const parentRoomId = insideRoom ? (selected.item.rootRoomId ?? "") : "";
  const meFallbackPromise = !cachedSharePolicy.currentUserId
    ? api.request<UserProfile>("GET", "/api/v1/auth/me").catch(() => null)
    : Promise.resolve(null);
  try {
    const [rawPeople, rawGroups, rawGrants, parentRoomGrants, linkResp, gov, fetchedMe] = await Promise.all([
      adminApiHelper.listPeople(api).catch(() => [] as UserProfile[]),
      adminApiHelper.listGroups(api).catch(() => [] as GroupSummary[]),
      api.listSubjectGrants(selected.kind, selected.item.id),
      parentRoomId ? api.listSubjectGrants("folder", parentRoomId).catch(() => [] as SubjectGrantDetail[]) : Promise.resolve([] as SubjectGrantDetail[]),
      api.listExternalLinks(selected.kind, selected.item.id),
      fetchPublicGovernance(),
      meFallbackPromise
    ]);
    if (shareSectionRenderTokens.get(body) !== token) return;
    const mergedPool = mergeRoomGrantsIntoSubjects(
      Array.isArray(rawPeople) ? rawPeople : [],
      Array.isArray(rawGroups) ? rawGroups : [],
      Array.isArray(parentRoomGrants) ? parentRoomGrants : []
    );
    const resolvedUserId = cachedSharePolicy.currentUserId || fetchedMe?.id || "";
    const frag = assembleShareAndLinksFragment(
      api,
      selected,
      insideRoom,
      { rawPeople: mergedPool.people, rawGroups: mergedPool.groups, rawGrants, linkResp, gov, currentUserId: resolvedUserId },
      onMutated
    );
    body.replaceChildren(frag);
  } catch (loadErr: unknown) {
    if (shareSectionRenderTokens.get(body) !== token) return;
    body.replaceChildren(buildShareSectionErrorRetryCard(loadErr, () => void renderShareAndLinksTab(body, api, selected, onMutated)));
  }
}

function assembleShareAndLinksFragment(
  api: DocSpaceApiClient,
  selected: SelectedItemRef,
  insideRoom: boolean,
  fetched: {
    rawPeople: readonly UserProfile[];
    rawGroups: readonly GroupSummary[];
    rawGrants: readonly SubjectGrantDetail[];
    linkResp: { links?: readonly ExternalLinkRecord[]; isPrimaryRevoked?: boolean; allowExternalShare?: boolean } | null;
    gov: { allowMemberInvitations?: boolean; allowExternalShare?: boolean };
    currentUserId: string;
  },
  onMutated: () => void
): DocumentFragment {
  const frag = document.createDocumentFragment();
  const policy = resolveEffectiveSharePolicy(fetched.gov, fetched.linkResp);
  const people = Array.isArray(fetched.rawPeople) ? fetched.rawPeople : [];
  const groups = Array.isArray(fetched.rawGroups) ? fetched.rawGroups : [];
  const grants = Array.isArray(fetched.rawGrants) ? fetched.rawGrants : [];
  const links = Array.isArray(fetched.linkResp?.links) ? fetched.linkResp.links : [];
  const isPrimaryRevoked = Boolean(fetched.linkResp?.isPrimaryRevoked);

  if (insideRoom) {
    frag.appendChild(buildRoomInheritanceCard(selected));
  }
  frag.appendChild(buildVisualSubjectGrantCard(api, selected, people, groups, fetched.currentUserId, onMutated));
  frag.appendChild(buildAuthorizedSubjectsCard(api, selected, grants, fetched.currentUserId, onMutated));
  if (selected.kind === "folder" && selected.item.folderType.endsWith("_room") && (policy.allowMemberInvitations || policy.canManagePortal)) {
    frag.appendChild(buildRoomInviteLinkCard(api, selected));
  }
  frag.appendChild(buildPrimaryLinkCard(api, selected, links, isPrimaryRevoked, policy.allowExternalShare, onMutated));
  frag.appendChild(buildNamedLinksCard(api, selected, links, policy.allowExternalShare, onMutated));
  return frag;
}

function resolveEffectiveSharePolicy(
  gov: { allowMemberInvitations?: boolean; allowExternalShare?: boolean },
  linkResp: { links?: readonly ExternalLinkRecord[]; isPrimaryRevoked?: boolean; allowExternalShare?: boolean } | null
): PortalSharePolicySnapshot {
  const allowInvites = typeof gov.allowMemberInvitations === "boolean" ? gov.allowMemberInvitations : cachedSharePolicy.allowMemberInvitations;
  let allowExt = cachedSharePolicy.allowExternalShare;
  if (typeof gov.allowExternalShare === "boolean") allowExt = gov.allowExternalShare;
  if (typeof linkResp?.allowExternalShare === "boolean") allowExt = linkResp.allowExternalShare;
  return { allowExternalShare: allowExt, allowMemberInvitations: allowInvites, canManagePortal: cachedSharePolicy.canManagePortal };
}

function buildExternalSharePolicyBanner(): HTMLElement {
  const banner = document.createElement("div");
  banner.className = "ds-badge-warn";
  banner.textContent = trShareText(
    "docspace.r6.externalShareDisabledHint",
    "门户安全策略已禁用公开外链共享（仅保留历史链接关闭/删除管理）",
    "Public external links are disabled by portal policy (existing links can only be revoked or deleted)"
  );
  return banner;
}

function buildRoomInheritanceCard(selected: SelectedItemRef): HTMLElement {
  const card = document.createElement("div");
  card.className = "ds-panel-section";
  const head = document.createElement("div");
  head.className = "ds-progress-row";
  const label = document.createElement("h4");
  label.textContent = trShareText("docspace.r5.roomInheritedAccessTitle", "继承自所属协作房间", "Inherited from Collaboration Room");
  const pill = document.createElement("span");
  pill.className = "ds-role-pill";
  pill.textContent = t(`docspace.shareRoles.${selected.item.effectiveRole}`);
  head.append(label, pill);

  const desc = document.createElement("p");
  desc.className = "ds-muted-hint";
  desc.style.margin = "0";
  desc.textContent = t("docspace.r17.roomInheritedOverrideDesc");
  const memberUrl = buildInternalMemberUrl(selected);
  const copyBtn = makeBtn(tr("复制内部成员访问链接", "Copy internal member link"), "ds-btn-secondary", () => {
    void copyTextWithToast(memberUrl, t("docspace.contextMenu.copyMemberLink"));
  });
  card.append(head, desc, copyBtn);
  return card;
}

function buildReadonlyAccessCard(selected: SelectedItemRef): HTMLElement {
  const card = document.createElement("div");
  card.className = "ds-panel-section";
  const head = document.createElement("div");
  head.className = "ds-progress-row";
  const label = document.createElement("h4");
  label.textContent = t("docspace.inspector.effectiveRole");
  const pill = document.createElement("span");
  pill.className = "ds-role-pill";
  const roleLabel = t(`docspace.shareRoles.${selected.item.effectiveRole}`);
  pill.textContent = roleLabel;
  head.append(label, pill);

  const desc = document.createElement("p");
  desc.className = "ds-muted-hint";
  desc.style.margin = "0";
  desc.textContent = tr(
    `您当前拥有「${roleLabel}」权限。如需变更成员授权或外部共享策略，请联系房间管理员或所有者。`,
    `You currently have "${roleLabel}" access. Contact a room manager or the owner to modify permissions or external links.`
  );
  const memberUrl = buildInternalMemberUrl(selected);
  const copyBtn = makeBtn(tr("复制内部成员访问链接", "Copy internal member link"), "ds-btn-secondary", () => {
    void copyTextWithToast(memberUrl, t("docspace.contextMenu.copyMemberLink"));
  });
  card.append(head, desc, copyBtn);
  return card;
}

function resolveAllowedRoles(selected: SelectedItemRef, mode: RoleTargetMode): ShareRole[] {
  if (selected.kind === "file") {
    return resolveFileAllowedRoles(selected.item.componentKind, mode);
  }
  const folderType = selected.item.folderType;
  const roleContext = {
    effectiveRole: selected.item.effectiveRole,
    canManagePortal: cachedSharePolicy.canManagePortal
  };
  if (folderType.endsWith("_room")) {
    return resolveRoomAllowedRoles(folderType, mode, roleContext);
  }
  const roomCtxRoles = selected.item.rootRoomType
    ? resolveRoomAllowedRoles(selected.item.rootRoomType, mode, roleContext).filter((role) => role !== "room_manager")
    : (["editing", "review", "comment", "read", "restrict"] as ShareRole[]);
  return mode === "link" ? roomCtxRoles.filter((role) => role !== "restrict" && role !== "content_creator") : roomCtxRoles;
}

function resolveFileAllowedRoles(
  componentKind: "writer" | "et" | "wpp" | "pdf" | "binary",
  mode: RoleTargetMode
): ShareRole[] {
  const roles: ShareRole[] = ["editing", "review", "comment"];
  if (componentKind === "et") roles.push("custom_filter");
  if (componentKind === "writer" || componentKind === "et" || componentKind === "pdf") {
    roles.push("fill_forms");
  }
  roles.push("read");
  if (mode === "member") roles.push("restrict");
  return roles;
}

export function resolveRoomAllowedRoles(
  roomType: string,
  mode: RoleTargetMode,
  options?: { effectiveRole?: ShareRole | string; canManagePortal?: boolean }
): ShareRole[] {
  if (mode === "link") {
    if (roomType === "public_room") return ["read"];
    if (roomType === "filling_forms_room") return ["fill_forms", "read"];
    if (roomType === "editing_room" || roomType === "ai_room") return ["editing", "read"];
    return ["editing", "review", "comment", "fill_forms", "custom_filter", "read"];
  }
  let roles: ShareRole[];
  if (roomType === "public_room") {
    roles = ["room_manager", "content_creator", "read", "restrict"];
  } else if (roomType === "filling_forms_room") {
    roles = ["room_manager", "content_creator", "fill_forms", "read", "restrict"];
  } else if (roomType === "editing_room" || roomType === "ai_room") {
    roles = ["room_manager", "content_creator", "editing", "read", "restrict"];
  } else {
    roles = ["room_manager", "content_creator", "editing", "review", "comment", "fill_forms", "custom_filter", "read", "restrict"];
  }
  if (mode !== "invite") return roles;
  const canInviteManager = options?.effectiveRole === "room_owner" || Boolean(options?.canManagePortal);
  return roles.filter((role) => role !== "restrict" && (canInviteManager || role !== "room_manager"));
}

function buildVisualSubjectGrantCard(
  api: DocSpaceApiClient,
  selected: SelectedItemRef,
  people: readonly UserProfile[],
  groups: readonly GroupSummary[],
  currentUserId: string,
  onMutated: () => void
): HTMLElement {
  const box = document.createElement("div");
  box.className = "ds-panel-section";
  const heading = document.createElement("h4");
  heading.textContent = t("docspace.inspector.grantMemberTitle");
  const typeSel = buildSubjectTypeSelect();
  const searchIn = Object.assign(document.createElement("input"), {
    className: "ds-input",
    placeholder: t("docspace.inspector.searchSubjectPlaceholder")
  });
  const targetSel = Object.assign(document.createElement("select"), { className: "ds-select" });
  const eligiblePeople = people.filter(
    (person) =>
      person.status !== "terminated" &&
      person.id !== selected.item.ownerId &&
      (!currentUserId || person.id !== currentUserId)
  );
  const allowedRoles = resolveAllowedRoles(selected, "member");
  const roleSel = createRoleSelect(allowedRoles, allowedRoles.includes("editing") ? "editing" : allowedRoles[0]);

  const saveBtn = makeBtn(t("docspace.actions.confirm"), "ds-btn-primary", () => {
    if (!targetSel.value) return;
    saveBtn.disabled = true;
    void api
      .setSubjectAccess(selected.kind, selected.item.id, typeSel.value as "user" | "group", targetSel.value, roleSel.value as ShareRole)
      .then(onMutated)
      .catch((err: unknown) => {
        saveBtn.disabled = false;
        notifyRequestError(err);
      });
  });
  const syncOptions = (): void => {
    const hasMatch = populateSubjectSelect(targetSel, typeSel.value as "user" | "group", searchIn.value, eligiblePeople, groups);
    saveBtn.disabled = !hasMatch;
  };
  typeSel.addEventListener("change", syncOptions);
  searchIn.addEventListener("input", syncOptions);
  syncOptions();
  box.append(heading, typeSel, searchIn, targetSel, roleSel, saveBtn);
  return box;
}

function buildSubjectTypeSelect(): HTMLSelectElement {
  const typeSel = document.createElement("select");
  typeSel.className = "ds-select";
  for (const st of ["user", "group"] as const) {
    const opt = document.createElement("option");
    opt.value = st;
    opt.textContent = t(`docspace.subjectTypes.${st}`);
    typeSel.appendChild(opt);
  }
  return typeSel;
}

function populateSubjectSelect(
  sel: HTMLSelectElement,
  kind: "user" | "group",
  query: string,
  people: readonly UserProfile[],
  groups: readonly GroupSummary[]
): boolean {
  sel.innerHTML = "";
  const cleanQuery = query.trim().toLowerCase();
  if (kind === "user") {
    for (const person of people) {
      const acct = person.username || person.email || person.phone || "";
      if (cleanQuery && !`${person.displayName} ${acct}`.toLowerCase().includes(cleanQuery)) continue;
      sel.appendChild(makeOptionEl(person.id, `${person.displayName}${acct ? ` (${acct})` : ""}`));
    }
  } else {
    for (const grp of groups) {
      if (cleanQuery && !grp.name.toLowerCase().includes(cleanQuery)) continue;
      sel.appendChild(makeOptionEl(grp.id, `${grp.name} (${grp.memberCount})`));
    }
  }
  if (sel.options.length > 0) return true;
  const emptyOpt = makeOptionEl("", tr("无匹配成员或部门", "No matching members or groups"));
  emptyOpt.disabled = true;
  emptyOpt.selected = true;
  sel.appendChild(emptyOpt);
  return false;
}

function makeOptionEl(value: string, label: string): HTMLOptionElement {
  const opt = document.createElement("option");
  opt.value = value;
  opt.textContent = label;
  return opt;
}

function buildAuthorizedSubjectsCard(
  api: DocSpaceApiClient,
  selected: SelectedItemRef,
  grants: readonly SubjectGrantDetail[],
  currentUserId: string,
  onMutated: () => void
): HTMLElement {
  const box = document.createElement("div");
  box.className = "ds-panel-section";
  const heading = document.createElement("h4");
  heading.textContent = t("docspace.inspector.authorizedSubjectsTitle");
  box.appendChild(heading);

  if (grants.length === 0) {
    const empty = document.createElement("p");
    empty.className = "ds-muted-hint";
    empty.textContent = t("docspace.inspector.noAuthorizedSubjects");
    box.appendChild(empty);
    return box;
  }
  const isRoom = selected.kind === "folder" && selected.item.folderType.endsWith("_room");
  const allowedRoles = resolveAllowedRoles(selected, "member");
  for (const grant of grants) {
    box.appendChild(buildSubjectGrantRow(api, selected, grant, isRoom, allowedRoles, currentUserId, onMutated));
  }
  return box;
}

function buildSubjectGrantRow(
  api: DocSpaceApiClient,
  selected: SelectedItemRef,
  grant: SubjectGrantDetail,
  isRoom: boolean,
  allowedRoles: readonly ShareRole[],
  currentUserId: string,
  onMutated: () => void
): HTMLElement {
  const row = document.createElement("div");
  row.className = "ds-acl-row ds-acl-row-stacked";
  const controls = document.createElement("div");
  controls.className = "ds-acl-controls ds-acl-controls-wide";
  if (grant.shareRole === "room_owner") {
    const pill = document.createElement("span");
    pill.className = "ds-role-pill";
    pill.textContent = t("docspace.shareRoles.room_owner");
    controls.appendChild(pill);
  } else {
    const isSelfGrant = Boolean(currentUserId) && grant.subjectType === "user" && grant.subjectId === currentUserId;
    appendMutableGrantControls(controls, api, selected, grant, isRoom, allowedRoles, isSelfGrant, onMutated);
  }
  row.append(buildGrantSubjectIdentity(grant), controls);
  return row;
}

function appendMutableGrantControls(
  controls: HTMLElement,
  api: DocSpaceApiClient,
  selected: SelectedItemRef,
  grant: SubjectGrantDetail,
  isRoom: boolean,
  allowedRoles: readonly ShareRole[],
  isSelfGrant: boolean,
  onMutated: () => void
): void {
  const effectiveRoles = isSelfGrant ? allowedRoles.filter((role) => role !== "restrict") : allowedRoles;
  const roleSel = createRoleSelect(effectiveRoles, grant.shareRole, true);
  roleSel.addEventListener("change", () => {
    void handleGrantRoleChange(roleSel, api, selected, grant, isSelfGrant, onMutated);
  });
  const rmBtn = makeBtn(t("docspace.inspector.removeAccessBtn"), "ds-btn-ghost ds-btn-xs", () => {
    void handleGrantRemoveClick(rmBtn, api, selected, grant, isRoom, isSelfGrant, onMutated);
  });
  controls.append(roleSel, rmBtn);
}

async function handleGrantRoleChange(
  roleSel: HTMLSelectElement,
  api: DocSpaceApiClient,
  selected: SelectedItemRef,
  grant: SubjectGrantDetail,
  isSelfGrant: boolean,
  onMutated: () => void
): Promise<void> {
  const nextRole = roleSel.value as ShareRole;
  if (isSelfGrant && nextRole !== grant.shareRole) {
    const confirmed = await confirmDangerAsyncModal(
      t("docspace.r14.selfDemoteConfirmTitle"),
      t("docspace.r14.selfDemoteConfirmDesc"),
      t("docspace.actions.confirm")
    );
    if (!confirmed) {
      roleSel.value = grant.shareRole;
      return;
    }
  }
  roleSel.disabled = true;
  try {
    await api.setSubjectAccess(selected.kind, selected.item.id, grant.subjectType, grant.subjectId, nextRole);
    onMutated();
  } catch (err: unknown) {
    roleSel.disabled = false;
    roleSel.value = grant.shareRole;
    notifyRequestError(err);
  }
}

async function handleGrantRemoveClick(
  rmBtn: HTMLButtonElement,
  api: DocSpaceApiClient,
  selected: SelectedItemRef,
  grant: SubjectGrantDetail,
  isRoom: boolean,
  isSelfGrant: boolean,
  onMutated: () => void
): Promise<void> {
  if (isSelfGrant) {
    const confirmed = await confirmDangerAsyncModal(
      t("docspace.r14.selfRemoveConfirmTitle"),
      t("docspace.r14.selfRemoveConfirmDesc"),
      t("docspace.inspector.removeAccessBtn")
    );
    if (!confirmed) return;
  }
  rmBtn.disabled = true;
  try {
    if (isRoom && grant.subjectType === "user") {
      await api.removeRoomMember(selected.item.id, grant.subjectId);
    } else {
      await api.setSubjectAccess(selected.kind, selected.item.id, grant.subjectType, grant.subjectId, "none");
    }
    onMutated();
  } catch (err: unknown) {
    rmBtn.disabled = false;
    notifyRequestError(err);
  }
}

function buildGrantSubjectIdentity(grant: SubjectGrantDetail): HTMLElement {
  const left = document.createElement("div");
  left.className = "ds-acl-subject";
  const av = document.createElement("span");
  av.className = "ds-acl-avatar";
  av.style.background = grant.avatarColor || "var(--ds-accent)";
  av.textContent = (grant.displayName || "U").slice(0, 1).toUpperCase();
  const text = document.createElement("div");
  text.className = "ds-acl-identity-copy";
  const name = document.createElement("div");
  name.className = "ds-acl-name";
  name.title = grant.displayName;
  name.textContent = grant.displayName;
  const sub = document.createElement("div");
  sub.className = "ds-acl-sub";
  sub.textContent = grant.account || t(`docspace.subjectTypes.${grant.subjectType}`);
  text.append(name, sub);
  left.append(av, text);
  return left;
}

function buildRoomInviteLinkCard(api: DocSpaceApiClient, selected: SelectedItemRef): HTMLElement {
  const box = document.createElement("div");
  box.className = "ds-panel-section";
  const heading = document.createElement("h4");
  heading.textContent = t("docspace.inspector.roomInviteTitle");
  const inviteRoles = resolveAllowedRoles(selected, "invite");
  const defaultRole: ShareRole = inviteRoles.includes("editing") ? "editing" : inviteRoles[0];
  const roleSel = createRoleSelect(inviteRoles, defaultRole);
  const expField = makeFieldInput(t("docspace.r12.inviteExpiresLabel"), "", "date");
  expField.input.min = formatLocalTodayIsoDate();
  expField.input.dataset.field = "room-invite-expires";
  const limitField = makeFieldInput(t("docspace.r12.inviteMaxUsesLabel"), "", "number");
  limitField.input.min = "1";
  limitField.input.step = "1";
  limitField.input.placeholder = t("docspace.r12.inviteMaxUsesOptionalPlaceholder");
  limitField.input.dataset.field = "room-invite-max-uses";
  const errEl = Object.assign(document.createElement("div"), { className: "ds-auth-error" });
  const genBtn = buildRoomInviteGenerateBtn(api, selected, roleSel, expField.input, limitField.input, errEl);
  box.append(heading, roleSel, expField.wrap, limitField.wrap, errEl, genBtn);
  return box;
}

function buildRoomInviteGenerateBtn(
  api: DocSpaceApiClient,
  selected: SelectedItemRef,
  roleSel: HTMLSelectElement,
  expInput: HTMLInputElement,
  limitInput: HTMLInputElement,
  errEl: HTMLElement
): HTMLButtonElement {
  const genBtn = makeBtn(t("docspace.inspector.createRoomInvite"), "ds-btn-secondary", () => {
    if (genBtn.disabled) return;
    errEl.textContent = "";
    const validated = validateInviteExpiryAndMaxUses(
      expInput.value,
      Boolean(expInput.validity?.badInput),
      limitInput.value,
      Boolean(limitInput.validity?.badInput)
    );
    if (validated.errorText) {
      errEl.textContent = validated.errorText;
      return;
    }
    genBtn.disabled = true;
    void api
      .upsertRoomInviteLink(selected.item.id, roleSel.value as ShareRole, validated.maxUseCount ?? 0, validated.expiresAt)
      .then((rec) => {
        const url = `${window.location.origin}/?app=docspace&roomInvite=${encodeURIComponent(rec.linkToken)}`;
        openReadonlyCopyModal(t("docspace.inspector.roomInviteTitle"), t("docspace.admin.inviteUrlLabel"), url);
      })
      .catch((err: unknown) => {
        errEl.textContent = err instanceof Error ? err.message : t("docspace.admin.operationFailed");
      })
      .finally(() => {
        genBtn.disabled = false;
      });
  });
  return genBtn;
}

function buildPrimaryLinkCard(
  api: DocSpaceApiClient,
  selected: SelectedItemRef,
  links: readonly ExternalLinkRecord[],
  isPrimaryRevoked: boolean,
  allowExternalShare: boolean,
  onMutated: () => void
): HTMLElement {
  const box = document.createElement("div");
  box.className = "ds-panel-section";
  const header = document.createElement("h4");
  header.textContent = t("docspace.inspector.primaryLinkTitle");
  box.appendChild(header);
  if (!allowExternalShare) {
    box.appendChild(buildExternalSharePolicyBanner());
  }

  const primary = links.find((lk) => lk.isPrimary);
  if (isPrimaryRevoked && !primary) {
    const badge = document.createElement("div");
    badge.className = "ds-badge-warn";
    badge.textContent = t("docspace.inspector.primaryRevokedBadge");
    box.appendChild(badge);
  }
  if (primary) {
    appendActivePrimaryLinkControls(box, api, selected, primary, allowExternalShare, onMutated);
    return box;
  }
  if (!allowExternalShare) return box;
  const linkRoles = resolveAllowedRoles(selected, "link");
  const initialRole: ShareRole = linkRoles.includes("read") ? "read" : linkRoles[0];
  const enableBtn = makeBtn(t("docspace.inspector.enablePrimaryLink"), "ds-btn-primary", () => {
    enableBtn.disabled = true;
    void adminApiHelper.upsertExternalLink(api, selected.kind, selected.item.id, { isPrimary: true, shareRole: initialRole }).then(onMutated).catch((err: unknown) => {
      enableBtn.disabled = false;
      notifyRequestError(err);
    });
  });
  box.appendChild(enableBtn);
  return box;
}

function buildExpiredLinkBadge(): HTMLElement {
  const badge = document.createElement("span");
  badge.className = "ds-badge-danger";
  badge.dataset.expiredBadge = "1";
  badge.textContent = t("docspace.r12.linkExpiredBadge");
  return badge;
}

export function buildSafeShareEmbedIframeSnippet(url: string, titleText?: string): string {
  const safeSrc = escapeHtmlAttributeValue(url);
  const cleanTitle = (titleText ?? "").trim();
  if (cleanTitle) {
    const safeTitle = escapeHtmlAttributeValue(cleanTitle);
    return `<iframe src="${safeSrc}" title="${safeTitle}" width="100%" height="640" frameborder="0"></iframe>`;
  }
  return `<iframe src="${safeSrc}" width="100%" height="640" frameborder="0"></iframe>`;
}

function appendActivePrimaryLinkControls(
  box: HTMLElement,
  api: DocSpaceApiClient,
  selected: SelectedItemRef,
  primary: ExternalLinkRecord,
  allowExternalShare: boolean,
  onMutated: () => void
): void {
  const url = buildShareUrl(selected, primary.linkToken);
  const urlInput = Object.assign(document.createElement("input"), { readOnly: true, className: "ds-input", value: url });
  const linkRoles = resolveAllowedRoles(selected, "link");
  const canAdjustPrimaryRole = allowExternalShare || Boolean(primary.options?.isInternal);
  const roleSel = createRoleSelect(linkRoles, primary.shareRole, true);
  roleSel.disabled = !canAdjustPrimaryRole;
  roleSel.addEventListener("change", () => {
    roleSel.disabled = true;
    void adminApiHelper
      .upsertExternalLink(api, selected.kind, selected.item.id, {
        linkId: primary.id,
        isPrimary: true,
        shareRole: roleSel.value as ShareRole,
        title: primary.options?.title,
        isInternal: primary.options?.isInternal ?? !allowExternalShare,
        password: "",
        clearPassword: false,
        expiresAt: primary.options?.expiresAt,
        isDenyDownload: primary.options?.isDenyDownload
      })
      .then(onMutated)
      .catch((err: unknown) => {
        roleSel.disabled = false;
        notifyRequestError(err);
      });
  });
  appendPrimaryLinkStatusRow(box, primary);
  const row = buildPrimaryLinkActionRow(api, selected, primary, url, allowExternalShare, onMutated);
  box.append(urlInput, roleSel, row);
}

function appendPrimaryLinkStatusRow(box: HTMLElement, primary: ExternalLinkRecord): void {
  const isExpired = isExternalLinkExpired(primary.options?.expiresAt);
  const flagsText = formatNamedLinkFlags(primary);
  if (!isExpired && !flagsText) return;
  const statusRow = Object.assign(document.createElement("div"), { className: "ds-toolbar-group" });
  if (isExpired) statusRow.appendChild(buildExpiredLinkBadge());
  if (flagsText) {
    statusRow.appendChild(Object.assign(document.createElement("span"), { className: "ds-acl-sub", textContent: flagsText }));
  }
  box.appendChild(statusRow);
}

function makeShareQrButton(url: string, labelText: string, variant: string): HTMLButtonElement {
  return makeBtn(t("docspace.r9.qrCodeBtn"), variant, () => {
    openReadonlyCopyModal(t("docspace.r9.qrCodeModalTitle"), labelText, url, { showQrCode: true });
  });
}

function makeShareEmbedButton(url: string, variant: string, titleText?: string): HTMLButtonElement {
  return makeBtn(t("docspace.inspector.linkEmbedBtn"), variant, () => {
    const iframeCode = buildSafeShareEmbedIframeSnippet(url, titleText);
    openReadonlyCopyModal(t("docspace.inspector.linkEmbedTitle"), t("docspace.inspector.linkEmbedBtn"), iframeCode, { showQrCode: false });
  });
}

function buildPrimaryLinkActionRow(
  api: DocSpaceApiClient,
  selected: SelectedItemRef,
  primary: ExternalLinkRecord,
  url: string,
  allowExternalShare: boolean,
  onMutated: () => void
): HTMLElement {
  const row = document.createElement("div");
  row.className = "ds-toolbar-group";
  if (allowExternalShare || primary.options?.isInternal) {
    const copyBtn = makeBtn(t("docspace.admin.copyBtn"), "ds-btn-secondary", () => {
      void copyTextWithToast(url, t("docspace.inspector.primaryLinkTitle")).then((copied) => {
        if (copied) copyBtn.textContent = t("docspace.admin.copySuccess");
      });
    });
    const qrBtn = makeShareQrButton(url, t("docspace.inspector.primaryLinkTitle"), "ds-btn-secondary");
    const embedBtn = makeShareEmbedButton(url, "ds-btn-secondary", selected.item.title);
    const securityBtn = makeBtn(
      trShareText("docspace.r5.linkSecuritySettingsBtn", "安全设置", "Security Settings"),
      "ds-btn-secondary",
      () => openEditLinkModal(api, selected, primary, allowExternalShare, onMutated)
    );
    row.append(copyBtn, qrBtn, embedBtn, securityBtn);
  }
  const revokeBtn = makeBtn(t("docspace.inspector.revokePrimaryLink"), "ds-btn-danger", () => {
    revokeBtn.disabled = true;
    void adminApiHelper.upsertExternalLink(api, selected.kind, selected.item.id, { isPrimary: true, shareRole: "none" }).then(onMutated).catch((err: unknown) => {
      revokeBtn.disabled = false;
      notifyRequestError(err);
    });
  });
  row.appendChild(revokeBtn);
  return row;
}

function buildNamedLinksCard(
  api: DocSpaceApiClient,
  selected: SelectedItemRef,
  links: readonly ExternalLinkRecord[],
  allowExternalShare: boolean,
  onMutated: () => void
): HTMLElement {
  const box = document.createElement("div");
  box.className = "ds-panel-section";
  const header = document.createElement("div");
  header.className = "ds-progress-row";
  const h4 = document.createElement("h4");
  h4.textContent = t("docspace.inspector.namedLinksTitle");
  header.appendChild(h4);
  if (allowExternalShare) {
    const addBtn = makeBtn(t("docspace.inspector.addNamedLink"), "ds-btn-secondary ds-btn-xs", () => {
      openEditLinkModal(api, selected, null, allowExternalShare, onMutated);
    });
    header.appendChild(addBtn);
  }
  box.appendChild(header);
  if (!allowExternalShare) {
    box.appendChild(buildExternalSharePolicyBanner());
  }

  for (const lk of links.filter((item) => !item.isPrimary)) {
    box.appendChild(buildNamedLinkRow(api, selected, lk, allowExternalShare, onMutated));
  }
  return box;
}

function buildNamedLinkRow(
  api: DocSpaceApiClient,
  selected: SelectedItemRef,
  lk: ExternalLinkRecord,
  allowExternalShare: boolean,
  onMutated: () => void
): HTMLElement {
  const card = document.createElement("div");
  card.className = "ds-link-chip-card";
  const top = document.createElement("div");
  top.className = "ds-progress-row";
  const title = document.createElement("strong");
  title.textContent = lk.options?.title || lk.linkToken.slice(0, 10);
  const badgesWrap = Object.assign(document.createElement("div"), { className: "ds-toolbar-group" });
  if (isExternalLinkExpired(lk.options?.expiresAt)) {
    badgesWrap.appendChild(buildExpiredLinkBadge());
  }
  const role = document.createElement("span");
  role.className = "ds-role-pill";
  role.textContent = t(`docspace.shareRoles.${lk.shareRole}`);
  badgesWrap.appendChild(role);
  top.append(title, badgesWrap);

  const meta = document.createElement("div");
  meta.className = "ds-acl-sub";
  meta.textContent = formatNamedLinkFlags(lk);

  const actions = buildNamedLinkRowActions(api, selected, lk, allowExternalShare, onMutated);
  card.append(top, meta, actions);
  return card;
}

function formatNamedLinkFlags(lk: ExternalLinkRecord): string {
  const flags: string[] = [];
  if (lk.options?.hasPassword) flags.push(tr("🔒 口令保护", "🔒 Password"));
  if (lk.options?.isInternal) flags.push(t("docspace.inspector.internalOnlyLabel"));
  if (lk.options?.isDenyDownload) flags.push(t("docspace.inspector.denyDownloadLabel"));
  if (lk.options?.expiresAt) {
    const localDate = formatExpiresAtToLocalDateInput(lk.options.expiresAt);
    if (localDate) flags.push(localDate);
  }
  return flags.join(" · ");
}

function buildNamedLinkRowActions(
  api: DocSpaceApiClient,
  selected: SelectedItemRef,
  lk: ExternalLinkRecord,
  allowExternalShare: boolean,
  onMutated: () => void
): HTMLElement {
  const url = buildShareUrl(selected, lk.linkToken);
  const actions = document.createElement("div");
  actions.className = "ds-toolbar-group";
  if (allowExternalShare || lk.options?.isInternal) {
    const copyBtn = makeBtn(t("docspace.admin.copyBtn"), "ds-btn-ghost ds-btn-xs", () => {
      void copyTextWithToast(url, t("docspace.inspector.namedLinksTitle")).then((copied) => {
        if (copied) copyBtn.textContent = t("docspace.admin.copySuccess");
      });
    });
    const qrBtn = makeShareQrButton(url, lk.options?.title || t("docspace.inspector.namedLinksTitle"), "ds-btn-ghost ds-btn-xs");
    const embedBtn = makeShareEmbedButton(url, "ds-btn-ghost ds-btn-xs", lk.options?.title || selected.item.title);
    const editBtn = makeBtn(
      t("docspace.contextMenu.edit"),
      "ds-btn-ghost ds-btn-xs",
      () => openEditLinkModal(api, selected, lk, allowExternalShare, onMutated)
    );
    actions.append(copyBtn, qrBtn, embedBtn, editBtn);
  }
  const delBtn = makeBtn(t("docspace.actions.deleteItem"), "ds-btn-ghost ds-btn-xs", () => {
    delBtn.disabled = true;
    void api.deleteExternalLink(selected.kind, selected.item.id, lk.id).then(onMutated).catch((err: unknown) => {
      delBtn.disabled = false;
      notifyRequestError(err);
    });
  });
  actions.appendChild(delBtn);
  return actions;
}

function openEditLinkModal(
  api: DocSpaceApiClient,
  selected: SelectedItemRef,
  existing: ExternalLinkRecord | null,
  allowExternalShare: boolean,
  onSaved: () => void
): void {
  const modalTitle = existing?.isPrimary
    ? `${t("docspace.inspector.primaryLinkTitle")} · ${trShareText("docspace.r5.linkSecuritySettingsBtn", "安全设置", "Security Settings")}`
    : t("docspace.inspector.editLinkModalTitle");
  const { backdrop, modal } = createStandardModalShell(modalTitle, { widthPx: 480, closeOnBackdrop: true });
  const titleIn = makeFieldInput(t("docspace.inspector.linkTitlePlaceholder"), existing?.options?.title ?? "");
  if (existing?.isPrimary) titleIn.wrap.style.display = "none";
  const linkRoles = resolveAllowedRoles(selected, "link");
  const roleSel = createRoleSelect(linkRoles, existing?.shareRole ?? (linkRoles.includes("read") ? "read" : linkRoles[0]), true);
  const roleWrap = Object.assign(document.createElement("label"), { className: "ds-field" });
  roleWrap.append(Object.assign(document.createElement("span"), { textContent: t("docspace.actions.colRole") }), roleSel);
  const pwdCtrl = buildLinkPasswordControls(Boolean(existing?.options?.hasPassword));
  const initialExpDate = formatExpiresAtToLocalDateInput(existing?.options?.expiresAt);
  const expIn = makeFieldInput(t("docspace.inspector.linkExpiresLabel"), initialExpDate, "date");
  expIn.input.min = formatLocalTodayIsoDate();
  const forceInternal = !allowExternalShare;
  const internalChk = createCheckboxRow(t("docspace.inspector.internalOnlyLabel"), forceInternal || Boolean(existing?.options?.isInternal));
  if (forceInternal) internalChk.checkbox.disabled = true;
  const denyChk = createCheckboxRow(t("docspace.inspector.denyDownloadLabel"), existing?.options?.isDenyDownload ?? false);
  const errEl = Object.assign(document.createElement("div"), { className: "ds-auth-error" });
  const { actions, saveBtn } = buildLinkModalActionBar(backdrop);
  if (forceInternal) modal.appendChild(buildExternalSharePolicyBanner());
  modal.append(titleIn.wrap, roleWrap, pwdCtrl.container, expIn.wrap, internalChk.row, denyChk.row, errEl, actions);
  bindEditLinkModalSubmit(modal, backdrop, saveBtn, errEl, api, selected, existing, initialExpDate, {
    getTitle: () => titleIn.input.value.trim(),
    getRole: () => roleSel.value as ShareRole,
    getPassword: () => pwdCtrl.getPassword(),
    shouldClearPassword: () => pwdCtrl.shouldClearPassword(),
    getRawDate: () => expIn.input.value.trim(),
    isDateBadInput: () => Boolean(expIn.input.validity?.badInput),
    isInternal: () => forceInternal || internalChk.checkbox.checked,
    isDenyDownload: () => denyChk.checkbox.checked
  }, onSaved);
  queueMicrotask(() => (existing?.isPrimary ? roleSel : titleIn.input).focus());
}

function buildLinkPasswordControls(hasExistingPassword: boolean): {
  container: HTMLElement;
  getPassword: () => string;
  shouldClearPassword: () => boolean;
} {
  const container = document.createElement("div");
  container.style.display = "flex";
  container.style.flexDirection = "column";
  container.style.gap = "8px";
  const placeholder = hasExistingPassword
    ? t("docspace.r12.keepExistingPasswordPlaceholder")
    : t("docspace.inspector.linkPasswordPlaceholder");
  const pwdIn = makeFieldInput(placeholder, "", "password");
  container.appendChild(pwdIn.wrap);

  let clearCheckbox: HTMLInputElement | null = null;
  if (hasExistingPassword) {
    const clearRow = createCheckboxRow(t("docspace.r12.clearLinkPasswordLabel"), false);
    clearRow.checkbox.dataset.action = "clear-link-password";
    clearCheckbox = clearRow.checkbox;
    clearRow.checkbox.addEventListener("change", () => {
      const shouldClear = clearRow.checkbox.checked;
      pwdIn.input.disabled = shouldClear;
      pwdIn.wrap.style.display = shouldClear ? "none" : "";
      if (shouldClear) pwdIn.input.value = "";
    });
    container.appendChild(clearRow.row);
  }
  return {
    container,
    getPassword: () => (clearCheckbox?.checked ? "" : pwdIn.input.value.trim()),
    shouldClearPassword: () => Boolean(clearCheckbox?.checked)
  };
}

interface LinkDraftFormReader {
  getTitle: () => string;
  getRole: () => ShareRole;
  getPassword: () => string;
  shouldClearPassword: () => boolean;
  getRawDate: () => string;
  isDateBadInput: () => boolean;
  isInternal: () => boolean;
  isDenyDownload: () => boolean;
}

function buildLinkModalActionBar(backdrop: HTMLElement): { actions: HTMLElement; saveBtn: HTMLButtonElement } {
  const actions = Object.assign(document.createElement("div"), { className: "ds-modal-actions" });
  const cancelBtn = makeBtn(t("docspace.actions.cancel"), "ds-btn-ghost", () => backdrop.remove());
  const saveBtn = makeBtn(t("docspace.actions.save"), "ds-btn-primary", () => undefined);
  actions.append(cancelBtn, saveBtn);
  return { actions, saveBtn };
}

function bindEditLinkModalSubmit(
  modal: HTMLElement,
  backdrop: HTMLElement,
  saveBtn: HTMLButtonElement,
  errEl: HTMLElement,
  api: DocSpaceApiClient,
  selected: SelectedItemRef,
  existing: ExternalLinkRecord | null,
  initialExpDate: string,
  reader: LinkDraftFormReader,
  onSaved: () => void
): void {
  bindAsyncModalSubmit({
    modal,
    backdrop,
    submitBtn: saveBtn,
    errEl,
    onSubmit: async () => {
      if (reader.isDateBadInput()) {
        errEl.textContent = t("docspace.r9.linkPastExpiryErr");
        return false;
      }
      const rawDate = reader.getRawDate();
      const todayIso = formatLocalTodayIsoDate();
      if (rawDate && rawDate !== initialExpDate && rawDate < todayIso) {
        errEl.textContent = t("docspace.r9.linkPastExpiryErr");
        return false;
      }
      const expiresAtIso = rawDate ? convertLocalDateInputToEndOfDayIso(rawDate) : undefined;
      if (rawDate && !expiresAtIso) {
        errEl.textContent = t("docspace.r9.linkPastExpiryErr");
        return false;
      }
      await adminApiHelper.upsertExternalLink(api, selected.kind, selected.item.id, {
        linkId: existing?.id,
        isPrimary: Boolean(existing?.isPrimary),
        shareRole: reader.getRole(),
        title: reader.getTitle(),
        password: reader.getPassword(),
        clearPassword: reader.shouldClearPassword(),
        expiresAt: expiresAtIso,
        isInternal: reader.isInternal(),
        isDenyDownload: reader.isDenyDownload()
      });
      onSaved();
      return true;
    }
  });
}

function buildInternalMemberUrl(selected: SelectedItemRef): string {
  if (selected.kind === "file") {
    const folderPart = selected.item.folderId ? `&folderId=${encodeURIComponent(selected.item.folderId)}` : "";
    return `${window.location.origin}/?app=docspace&fileId=${encodeURIComponent(selected.item.id)}${folderPart}`;
  }
  return `${window.location.origin}/?app=docspace&folderId=${encodeURIComponent(selected.item.id)}`;
}

function buildShareUrl(selected: SelectedItemRef, linkToken: string): string {
  const param = selected.kind === "file"
    ? `fileId=${encodeURIComponent(selected.item.id)}`
    : `folderId=${encodeURIComponent(selected.item.id)}`;
  return `${window.location.origin}/?app=docspace&linkToken=${encodeURIComponent(linkToken)}&${param}`;
}

async function copyTextWithToast(value: string, fallbackTitle: string): Promise<boolean> {
  const copied = await copyTextWithFallback(value);
  if (copied) {
    showDocSpaceToast(t("docspace.admin.copySuccess"), false);
    return true;
  }
  showDocSpaceToast(t("docspace.r12.clipboardManualCopyHint"), true);
  openReadonlyCopyModal(fallbackTitle, fallbackTitle, value);
  return false;
}

function createRoleSelect(
  allowedRoles: readonly ShareRole[],
  defaultRole: ShareRole,
  shouldIncludeCurrentIfMissing = false
): HTMLSelectElement {
  const sel = document.createElement("select");
  sel.className = "ds-select";
  const finalRoles: ShareRole[] = [...allowedRoles];
  if (shouldIncludeCurrentIfMissing && defaultRole !== "none" && !finalRoles.includes(defaultRole)) {
    finalRoles.unshift(defaultRole);
  }
  for (const role of finalRoles) {
    const opt = document.createElement("option");
    opt.value = role;
    opt.textContent = t(`docspace.shareRoles.${role}`);
    opt.selected = role === defaultRole;
    sel.appendChild(opt);
  }
  return sel;
}

function makeFieldInput(label: string, value: string, type = "text"): { wrap: HTMLElement; input: HTMLInputElement } {
  const wrap = document.createElement("label");
  wrap.className = "ds-field";
  const span = document.createElement("span");
  span.textContent = label;
  const input = document.createElement("input");
  input.type = type;
  input.className = "ds-input";
  input.value = value;
  wrap.append(span, input);
  return { wrap, input };
}

function createCheckboxRow(label: string, isChecked = false): { row: HTMLElement; checkbox: HTMLInputElement } {
  const row = document.createElement("label");
  row.className = "ds-checkbox-row";
  const checkbox = document.createElement("input");
  checkbox.type = "checkbox";
  checkbox.checked = isChecked;
  const text = document.createElement("span");
  text.textContent = label;
  row.append(checkbox, text);
  return { row, checkbox };
}

function makeBtn(label: string, variant: string, onClick: () => void): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = `ds-btn ${variant}`;
  btn.textContent = label;
  btn.addEventListener("click", onClick);
  return btn;
}
