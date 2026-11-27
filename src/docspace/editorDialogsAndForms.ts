import type { EtCellStyle, EtWorksheetData } from "../engines/EtSpreadsheetCanvas";
import { sanitizeUntrustedRichHtml } from "../engines/HtmlSanitizer";
import { getLocale, t } from "../i18n/core";
import { openReadonlyCopyModal, runWithButtonBusy } from "./adminModals";
import { generateDocSpaceSdkSnippet, isExternalLinkExpired } from "./adminTypesAndApi";
import type { DocSpaceApiClient } from "./apiClient";
import { notifyRequestError, showDocSpaceToast } from "./floatingProgress";
import { installModalFocusTrap } from "./focusTrapHelper";
import { renderShareAndLinksTab } from "./inspectorShareSection";
import type { MountedPluginDto } from "./pluginsAndStoragesMount";
import { getCachedPortalGovernanceFlags } from "./portalGovernanceViews";
import { triggerSafeBlobDownload } from "./safeBlobDownload";
import type { FileEntry, FileVersionRecord, SubjectGrantDetail, UserProfile } from "./types";
import { createActionSvgIcon, formatShortRelativeTime } from "./uiIcons";

export interface VdrRoleStateDto {
  roleName: string;
  userId: string;
  roleColor: string;
  sequenceNum: number;
  state: string;
}

interface FormSubmitReceiptDto {
  submissionId: string;
  resultNumber: number;
  resultFileId: string;
  resultFileTitle: string;
  summaryXlsxFileId?: string;
}

export interface FormSubmissionRowDto {
  id: string;
  resultNumber: number;
  submitterLabel: string;
  fields: Record<string, string>;
  fieldOrder?: string[];
  submittedAt: string;
}

export interface EditorVersionHistoryModalOptions {
  canDownload: boolean;
  canRestore: boolean;
  onPreviewVersion: (versionNumber: number) => void;
  onRestoredVersion: (restoredFile: FileEntry) => Promise<void> | void;
}

function dialogText(i18nKey: string, zhFallback: string, enFallback: string): string {
  const translated = t(i18nKey);
  if (translated && translated !== i18nKey) return translated;
  return getLocale() === "en-US" ? enFallback : zhFallback;
}

export function formatVdrRoleStateLabel(rawState: string): string {
  const isEn = getLocale() === "en-US";
  if (rawState === "Draft" || rawState === "Waiting") return isEn ? "Waiting" : "待流转";
  if (rawState === "YourTurn") return isEn ? "Your Turn" : "轮到签批";
  if (rawState === "InProgress") return isEn ? "In Progress" : "签批中";
  if (rawState === "Complete") return isEn ? "Completed" : "已完成";
  return rawState;
}

export interface EditorPluginSandboxBridge {
  readOnly?: boolean;
  getSelectionText?: () => string;
  insertContent?: (text: string, html?: string) => void;
}

type CleanableModalBackdrop = HTMLElement & {
  __dsCleanupModal?: () => void;
  __dsRequestClose?: () => void;
};

export function openEditorPluginSandboxModal(
  plugin: MountedPluginDto,
  fileId: string,
  fileTitle: string,
  bridge?: EditorPluginSandboxBridge
): void {
  const rawUrl = plugin.entryUrl.trim();
  if (!/^https?:\/\//i.test(rawUrl) || typeof document === "undefined") return;
  const backdrop = document.createElement("div") as CleanableModalBackdrop;
  backdrop.className = "ds-modal-backdrop";
  backdrop.dataset.pluginId = plugin.id;
  backdrop.dataset.editorPluginModal = plugin.id;
  backdrop.dataset.editorModal = "true";
  const modal = document.createElement("div");
  modal.className = "ds-modal";
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");
  const titleId = `ds-editor-plugin-modal-title-${editorModalTitleSeq++}`;
  modal.setAttribute("aria-labelledby", titleId);
  modal.style.width = "min(820px, 92vw)";
  modal.style.maxWidth = "92vw";
  const iframe = buildEditorPluginSandboxIframe(rawUrl, plugin, fileId, fileTitle, Boolean(bridge?.readOnly));
  let releaseFocusTrap: (() => void) | null = null;
  const closeModal = attachEditorPluginModalLifecycle(backdrop, iframe, plugin, fileId, bridge, () => {
    releaseFocusTrap?.();
    releaseFocusTrap = null;
  });
  const head = buildEditorPluginModalHead(plugin, fileTitle, titleId, closeModal);
  modal.append(head, iframe);
  backdrop.appendChild(modal);
  document.body.appendChild(backdrop);
  releaseFocusTrap = installModalFocusTrap(backdrop, modal);
}

function attachEditorPluginModalLifecycle(
  backdrop: CleanableModalBackdrop,
  iframe: HTMLIFrameElement,
  plugin: MountedPluginDto,
  fileId: string,
  bridge?: EditorPluginSandboxBridge,
  onReleaseFocusTrap?: () => void
): () => void {
  let isClosed = false;
  const onPluginMsg = (msgEv: MessageEvent): void => {
    handleEditorPluginPostMessage(msgEv, iframe, plugin, fileId, closeModal, bridge);
  };
  const onKeyDown = (keyEv: KeyboardEvent): void => {
    const allBackdrops = document.querySelectorAll(".ds-modal-backdrop");
    if (allBackdrops.length > 0 && allBackdrops[allBackdrops.length - 1] !== backdrop) return;
    if (keyEv.key === "Escape") {
      keyEv.preventDefault();
      keyEv.stopPropagation();
      closeModal();
    }
  };
  const closeModal = (): void => {
    if (isClosed) return;
    isClosed = true;
    if (typeof window !== "undefined") {
      window.removeEventListener("message", onPluginMsg);
      window.removeEventListener("keydown", onKeyDown, true);
    }
    onReleaseFocusTrap?.();
    backdrop.remove();
  };
  backdrop.__dsCleanupModal = closeModal;
  backdrop.__dsRequestClose = closeModal;
  if (typeof window !== "undefined") {
    window.addEventListener("message", onPluginMsg);
    window.addEventListener("keydown", onKeyDown, true);
  }
  backdrop.addEventListener("click", (ev) => {
    if (ev.target === backdrop) closeModal();
  });
  return closeModal;
}

function resolveExpectedPluginOrigin(entryUrl: string): string | null {
  try {
    const baseOrigin =
      typeof window !== "undefined" && window.location?.origin && window.location.origin !== "null"
        ? window.location.origin
        : "http://localhost";
    return new URL(entryUrl.trim(), baseOrigin).origin;
  } catch (urlErr: unknown) {
    if (urlErr instanceof Error && urlErr.message.length < 0) return null;
    return null;
  }
}

function verifyEditorPluginMessageSourceAndOrigin(
  msgEv: MessageEvent,
  iframe: HTMLIFrameElement,
  plugin: MountedPluginDto
): { allowed: boolean; replyTargetOrigin: string } {
  if (!iframe.contentWindow || msgEv.source !== iframe.contentWindow) {
    return { allowed: false, replyTargetOrigin: "" };
  }
  const expectedOrigin = resolveExpectedPluginOrigin(plugin.entryUrl);
  if (!expectedOrigin || expectedOrigin === "null") {
    return { allowed: false, replyTargetOrigin: "" };
  }
  const sandboxAttr = (iframe.getAttribute("sandbox") ?? "").toLowerCase();
  const hasAllowSameOrigin = /\ballow-same-origin\b/.test(sandboxAttr);
  if (msgEv.origin === expectedOrigin) {
    return { allowed: true, replyTargetOrigin: expectedOrigin };
  }
  if (!hasAllowSameOrigin && msgEv.origin === "null") {
    return { allowed: true, replyTargetOrigin: "*" };
  }
  return { allowed: false, replyTargetOrigin: "" };
}

function handleEditorPluginPostMessage(
  msgEv: MessageEvent,
  iframe: HTMLIFrameElement,
  plugin: MountedPluginDto,
  fileId: string,
  onClose: () => void,
  bridge?: EditorPluginSandboxBridge
): void {
  const originVerdict = verifyEditorPluginMessageSourceAndOrigin(msgEv, iframe, plugin);
  if (!originVerdict.allowed) return;
  const data = msgEv.data as Record<string, unknown> | null;
  if (!data || typeof data !== "object") return;
  const msgType = typeof data.type === "string" ? data.type : "";
  if (msgType === "docspace:plugin:close" || msgType === "plugin:close") {
    onClose();
    return;
  }
  if (msgType === "docspace:plugin:getSelection" || msgType === "plugin:getSelection") {
    const selectedText = bridge?.getSelectionText?.() ?? (typeof window !== "undefined" ? window.getSelection()?.toString() ?? "" : "");
    iframe.contentWindow?.postMessage(
      { type: "docspace:plugin:selection", pluginId: plugin.id, fileId, text: selectedText },
      originVerdict.replyTargetOrigin
    );
    return;
  }
  if (msgType === "docspace:plugin:insertText" || msgType === "plugin:insertText") {
    if (bridge?.readOnly) return;
    const plainText = typeof data.text === "string" ? data.text : "";
    const rawHtmlMarkup = typeof data.html === "string" ? data.html : "";
    const safeHtmlMarkup = rawHtmlMarkup ? sanitizeUntrustedRichHtml(rawHtmlMarkup) : "";
    if (!plainText && !safeHtmlMarkup) return;
    if (bridge?.insertContent) {
      bridge.insertContent(plainText, safeHtmlMarkup);
    } else if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("docspace:ai-insert-to-editor", { detail: { text: plainText, html: safeHtmlMarkup } }));
    }
  }
}

function buildEditorPluginModalHead(
  plugin: MountedPluginDto,
  fileTitle: string,
  titleId: string,
  onClose: () => void
): HTMLElement {
  const head = document.createElement("div");
  head.className = "ds-modal-header";
  const heading = document.createElement("h3");
  heading.id = titleId;
  heading.style.margin = "0";
  heading.textContent = `${plugin.name} (v${plugin.version}) · ${fileTitle}`;
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "ds-icon-btn ds-modal-close-btn";
  closeBtn.setAttribute("aria-label", t("docspace.admin.closeModalAria"));
  closeBtn.appendChild(createActionSvgIcon("close", 16));
  closeBtn.addEventListener("click", () => onClose());
  head.append(heading, closeBtn);
  return head;
}

function buildEditorPluginSandboxIframe(
  rawUrl: string,
  plugin: MountedPluginDto,
  fileId: string,
  fileTitle: string,
  isReadOnly: boolean
): HTMLIFrameElement {
  const iframe = document.createElement("iframe");
  const sep = rawUrl.includes("?") ? "&" : "?";
  const resolvedPluginKey = (plugin.pluginKey || plugin.id || "").trim();
  const readOnlyStr = isReadOnly ? "true" : "false";
  const query = new URLSearchParams({
    locale: getLocale(),
    mountPoint: "editor",
    pluginKey: resolvedPluginKey,
    readOnly: readOnlyStr,
    contextId: fileId,
    fileId,
    title: fileTitle,
    fileTitle
  });
  iframe.src = `${rawUrl}${sep}${query.toString()}`;
  iframe.setAttribute("sandbox", "allow-scripts allow-forms allow-popups");
  iframe.referrerPolicy = "no-referrer";
  iframe.dataset.fileId = fileId;
  iframe.dataset.fileTitle = fileTitle;
  iframe.dataset.pluginKey = resolvedPluginKey;
  iframe.dataset.readOnly = readOnlyStr;
  iframe.style.cssText = "width:100%;height:68vh;border:1px solid var(--ds-rule);border-radius:6px;background:var(--ds-paper);";
  return iframe;
}

export function openEditorSharingModal(api: DocSpaceApiClient, file: FileEntry): void {
  const { backdrop, modal } = createBaseModalShell(t("docspace.editor.shareDialogBtn"), 560);
  const slot = document.createElement("div");
  slot.className = "ds-list-stack";
  modal.appendChild(slot);
  const renderShare = (): void => {
    slot.innerHTML = "";
    void renderShareAndLinksTab(slot, api, { kind: "file", item: file }, renderShare).catch(notifyRequestError);
  };
  renderShare();
  appendCloseButton(modal, backdrop);
}

export interface ShareFormModalPolicyOptions {
  allowExternalShare?: boolean;
  allowMemberInvitations?: boolean;
}

export function openShareFormFourGridModal(
  api: DocSpaceApiClient,
  file: FileEntry,
  policyOptions?: ShareFormModalPolicyOptions
): void {
  const { backdrop, modal } = createBaseModalShell(t("docspace.editor.shareFormDialogBtn"), 560);
  const cachedFlags = getCachedPortalGovernanceFlags();
  const allowExternal = (policyOptions?.allowExternalShare ?? cachedFlags.allowExternalShare) !== false;
  const allowInvites = (policyOptions?.allowMemberInvitations ?? cachedFlags.allowMemberInvitations) !== false;
  const canManageLinksOrRoom =
    !file.capabilities ||
    Boolean(file.capabilities.canManageRoom || file.capabilities.canManageAcl || file.capabilities.canEditExisting);
  const canInviteToRoom =
    !file.capabilities || Boolean(file.capabilities.canManageRoom || file.capabilities.canManageAcl);
  const grid = document.createElement("div");
  grid.className = "ds-overview-cards";
  if (canManageLinksOrRoom) {
    appendShareFormLinkCards(grid, api, file, allowExternal);
    appendShareFormRoomAndEmbedCards(grid, api, file, allowExternal, allowInvites && canInviteToRoom);
  }
  if ((grid.childElementCount ?? grid.children.length) > 0) {
    modal.appendChild(grid);
  } else {
    modal.appendChild(Object.assign(document.createElement("div"), {
      className: "ds-section-empty-box",
      textContent: canManageLinksOrRoom ? t("docspace.r6.externalShareDisabledHint") : t("docspace.r18.formShareNoManagePermHint")
    }));
  }
  appendCloseButton(modal, backdrop);
}

async function ensureFormCollectingStarted(api: DocSpaceApiClient, file: FileEntry): Promise<void> {
  if (file.isFormFillingStarted) return;
  await api.setFormStartFilling(file.id, true);
  file.isFormFillingStarted = true;
}

interface ExternalLinkCandidateFields {
  isInternal?: boolean;
  expiresAt?: string | null;
  expirationDate?: string | null;
}

export async function resolveOrCreateFormFillExternalLink(
  api: DocSpaceApiClient,
  fileId: string,
  isInternal: boolean,
  titleText: string
): Promise<{ linkToken: string }> {
  if (typeof api.listExternalLinks === "function") {
    const existing = await api.listExternalLinks("file", fileId).catch(() => null);
    const matched = existing?.links?.find((item) => {
      const extItem = item as typeof item & ExternalLinkCandidateFields;
      if (item.isPrimary && existing.isPrimaryRevoked) return false;
      if (Boolean(extItem.isInternal) !== isInternal) return false;
      if (item.shareRole !== "fill_forms" || !item.linkToken) return false;
      return !isExternalLinkExpired(extItem.expiresAt ?? extItem.expirationDate);
    });
    if (matched) {
      return { linkToken: matched.linkToken };
    }
  }
  const created = await api.upsertExternalLink("file", fileId, {
    isPrimary: false,
    shareRole: "fill_forms",
    title: titleText,
    isInternal
  });
  return { linkToken: created.linkToken };
}

function appendShareFormLinkCards(
  grid: HTMLElement,
  api: DocSpaceApiClient,
  file: FileEntry,
  allowExternalShare: boolean
): void {
  if (allowExternalShare) {
    grid.appendChild(
      buildGridActionCard(t("docspace.editor.shareFormPublicCard"), async () => {
        await ensureFormCollectingStarted(api, file);
        const rec = await resolveOrCreateFormFillExternalLink(api, file.id, false, t("docspace.editor.shareFormPublicCard"));
        const url = `${window.location.origin}/?app=docspace&linkToken=${encodeURIComponent(rec.linkToken)}&fileId=${encodeURIComponent(file.id)}`;
        openReadonlyCopyModal(t("docspace.editor.shareFormPublicCard"), t("docspace.admin.inviteUrlLabel"), url);
      })
    );
  }
  grid.appendChild(
    buildGridActionCard(t("docspace.editor.shareFormInternalCard"), async () => {
      await ensureFormCollectingStarted(api, file);
      const rec = await resolveOrCreateFormFillExternalLink(api, file.id, true, t("docspace.editor.shareFormInternalCard"));
      const url = `${window.location.origin}/?app=docspace&linkToken=${encodeURIComponent(rec.linkToken)}&fileId=${encodeURIComponent(file.id)}`;
      openReadonlyCopyModal(t("docspace.editor.shareFormInternalCard"), t("docspace.admin.inviteUrlLabel"), url);
    })
  );
}

function appendShareFormRoomAndEmbedCards(
  grid: HTMLElement,
  api: DocSpaceApiClient,
  file: FileEntry,
  allowExternalShare: boolean,
  allowMemberInvitations: boolean
): void {
  if (allowMemberInvitations && Boolean(file.rootRoomId)) {
    grid.appendChild(
      buildGridActionCard(t("docspace.editor.shareFormRoomCard"), async () => {
        if (!file.rootRoomId) return;
        await ensureFormCollectingStarted(api, file);
        const res = await api.upsertRoomInviteLink(file.rootRoomId, "fill_forms", 100);
        const url = `${window.location.origin}/?app=docspace&roomInvite=${encodeURIComponent(res.linkToken)}`;
        openReadonlyCopyModal(t("docspace.editor.shareFormRoomCard"), t("docspace.admin.inviteUrlLabel"), url);
      })
    );
  }
  if (allowExternalShare) {
    grid.appendChild(
      buildGridActionCard(t("docspace.editor.shareFormEmbedCard"), async () => {
        await ensureFormCollectingStarted(api, file);
        const fillLink = await resolveOrCreateFormFillExternalLink(api, file.id, false, t("docspace.editor.shareFormEmbedCard"));
        const code = generateDocSpaceSdkSnippet({
          baseOrigin: window.location.origin,
          frameId: "docspace-form-embed",
          mode: "forms",
          targetId: file.id,
          linkToken: fillLink.linkToken,
          locale: getLocale(),
          width: "100%",
          height: "680px"
        });
        openReadonlyCopyModal(t("docspace.editor.shareFormEmbedCard"), t("docspace.inspector.linkEmbedBtn"), code);
      })
    );
  }
}

interface VdrRoomMemberOption {
  id: string;
  displayName: string;
  account: string;
}

interface DirectoryMemberRecord {
  id?: string;
  userId?: string;
  displayName?: string;
  username?: string;
  email?: string;
  account?: string;
  status?: string;
  isTerminated?: boolean;
  isActive?: boolean;
  terminatedAt?: string | null;
  groupIds?: string[];
}

interface DirectoryGroupRecord {
  id: string;
  name?: string;
  managerId?: string;
  memberIds?: string[];
  members?: DirectoryMemberRecord[];
}

interface VdrModalRenderContext {
  api: DocSpaceApiClient;
  fileId: string;
  isSystemLocked: boolean;
  states: readonly VdrRoleStateDto[];
  members: readonly VdrRoomMemberOption[];
  currentUserId: string;
  canManageRoom: boolean;
  onMutated: () => Promise<void>;
  beforeSubmitStep?: () => Promise<void>;
}

export async function openVdrRoleWorkflowModal(
  api: DocSpaceApiClient,
  fileOrId: FileEntry | string,
  onRoleWorkflowChanged?: () => void,
  beforeSubmitStep?: () => Promise<void>
): Promise<void> {
  const fileObj: Partial<FileEntry> = typeof fileOrId === "string" ? { id: fileOrId } : fileOrId;
  const fileId = fileObj.id ?? "";
  if (!fileId) return;
  const { backdrop, modal } = createBaseModalShell(t("docspace.editor.roleMappingBtn"), 560);
  const body = document.createElement("div");
  body.className = "ds-list-stack";
  modal.appendChild(body);
  const { currentUserId, members } = await loadVdrRoomAuthorizedMembers(api, fileObj);
  const canManageRoom =
    Boolean(fileObj.capabilities?.canManageRoom || fileObj.capabilities?.canManageAcl) &&
    fileObj.rootFolderType !== "archive_root";
  const isSystemLocked = fileObj.lockedBy === "system";

  const reloadRoles = async (): Promise<void> => {
    body.innerHTML = "";
    const states = await api.request<VdrRoleStateDto[]>("GET", `/api/v1/forms/${encodeURIComponent(fileId)}/roles`).catch(() => []);
    renderVdrRolesModalBody(body, {
      api,
      fileId,
      isSystemLocked,
      states: Array.isArray(states) ? states : [],
      members,
      currentUserId,
      canManageRoom,
      onMutated: async () => {
        await reloadRoles();
        onRoleWorkflowChanged?.();
      },
      beforeSubmitStep
    });
  };
  await reloadRoles();
  appendCloseButton(modal, backdrop);
}

function renderVdrRolesModalBody(body: HTMLElement, ctx: VdrModalRenderContext): void {
  const allCompleted = ctx.states.length > 0 && ctx.states.every((item) => item.state === "Complete");
  const isWorkflowSealed = ctx.isSystemLocked || allCompleted;
  if (ctx.states.length === 0 && (!ctx.canManageRoom || isWorkflowSealed)) {
    const empty = document.createElement("div");
    empty.className = "ds-section-empty-box";
    empty.textContent = ctx.isSystemLocked
      ? t("docspace.r15.vdrWorkflowSealedHint")
      : dialogText("docspace.r6.vdrNoRolesConfigured", "当前文档暂未配置角色签批步骤", "No role sign-off steps configured yet");
    body.appendChild(empty);
    return;
  }
  for (const st of ctx.states) {
    body.appendChild(buildVdrRoleStateRow(ctx, st, isWorkflowSealed));
  }
  if (isWorkflowSealed) {
    const notice = document.createElement("div");
    notice.className = "ds-vdr-sealed-banner";
    notice.dataset.vdrSealedNotice = "1";
    notice.textContent = t("docspace.r15.vdrWorkflowSealedHint");
    body.appendChild(notice);
    return;
  }
  if (ctx.canManageRoom) {
    body.appendChild(buildAssignRoleInlineForm(ctx.api, ctx.fileId, ctx.members, ctx.states, ctx.onMutated));
  }
}

const VDR_ELIGIBLE_SIGN_ROLES = new Set([
  "room_owner",
  "room_manager",
  "content_creator",
  "editing",
  "review",
  "fill_forms"
]);

const VDR_SHARE_ROLE_RANK: Record<string, number> = {
  restrict: -1,
  none: 0,
  read: 1,
  comment: 2,
  custom_filter: 3,
  fill_forms: 4,
  review: 5,
  editing: 6,
  content_creator: 7,
  room_manager: 8,
  room_owner: 9
};

export function isEligibleVdrSignOffRole(role: string | undefined | null): boolean {
  return Boolean(role && VDR_ELIGIBLE_SIGN_ROLES.has(role.trim()));
}

export function sanitizeVdrRoleColorHex(rawColor: string | undefined | null, fallbackHex = "164e63"): string {
  if (!rawColor) return fallbackHex;
  const trimmed = String(rawColor).trim();
  if (/[;{}()/\s]/.test(trimmed)) return fallbackHex;
  const stripped = trimmed.replace(/^#+/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(stripped)) return fallbackHex;
  return stripped.toLowerCase();
}

interface VdrGrantRoleMaps {
  roomUsers: Map<string, string>;
  roomGroups: Map<string, string>;
  fileUsers: Map<string, string>;
  fileGroups: Map<string, string>;
  terminatedIds: Set<string>;
  seedCandidates: Map<string, VdrRoomMemberOption>;
}

function isDirectoryMemberTerminated(person: DirectoryMemberRecord | SubjectGrantDetail): boolean {
  const rec = person as DirectoryMemberRecord & { status?: string };
  if (rec.isTerminated === true || rec.isActive === false) return true;
  if (typeof rec.terminatedAt === "string" && rec.terminatedAt.trim().length > 0) return true;
  const normalizedStatus = (rec.status ?? "").trim().toLowerCase();
  return normalizedStatus === "terminated" || normalizedStatus === "disabled" || normalizedStatus === "inactive";
}

function buildVdrGrantRoleMaps(
  roomGrants: readonly SubjectGrantDetail[],
  fileGrants: readonly SubjectGrantDetail[]
): VdrGrantRoleMaps {
  const maps: VdrGrantRoleMaps = {
    roomUsers: new Map(),
    roomGroups: new Map(),
    fileUsers: new Map(),
    fileGroups: new Map(),
    terminatedIds: new Set(),
    seedCandidates: new Map()
  };
  populateGrantTierIntoMaps(roomGrants, maps.roomUsers, maps.roomGroups, maps.terminatedIds, maps.seedCandidates);
  populateGrantTierIntoMaps(fileGrants, maps.fileUsers, maps.fileGroups, maps.terminatedIds, maps.seedCandidates);
  return maps;
}

function populateGrantTierIntoMaps(
  grants: readonly SubjectGrantDetail[],
  userRoleMap: Map<string, string>,
  groupRoleMap: Map<string, string>,
  terminatedIds: Set<string>,
  seedCandidates: Map<string, VdrRoomMemberOption>
): void {
  for (const grant of grants) {
    if (!grant.subjectId) continue;
    if (grant.subjectType === "group") {
      groupRoleMap.set(grant.subjectId, grant.shareRole);
      continue;
    }
    if (grant.subjectType !== "user") continue;
    if (isDirectoryMemberTerminated(grant)) {
      terminatedIds.add(grant.subjectId);
      seedCandidates.delete(grant.subjectId);
      continue;
    }
    userRoleMap.set(grant.subjectId, grant.shareRole);
    if (!terminatedIds.has(grant.subjectId) && !seedCandidates.has(grant.subjectId)) {
      seedCandidates.set(grant.subjectId, {
        id: grant.subjectId,
        displayName: grant.displayName || grant.account || grant.subjectId.slice(0, 8),
        account: grant.account || ""
      });
    }
  }
}

function pickGroupTierEffectiveRole(
  memberGroups: ReadonlySet<string>,
  groupRoles: ReadonlyMap<string, string>
): string | undefined {
  let bestRole: string | undefined;
  let bestRank = -99;
  for (const groupId of memberGroups) {
    const grantedRole = groupRoles.get(groupId);
    if (!grantedRole) continue;
    if (grantedRole === "restrict") return "restrict";
    const rank = VDR_SHARE_ROLE_RANK[grantedRole] ?? 0;
    if (rank > bestRank) {
      bestRank = rank;
      bestRole = grantedRole;
    }
  }
  return bestRole;
}

function resolveCandidateEffectiveVdrRole(
  uid: string,
  memberGroups: ReadonlySet<string>,
  maps: VdrGrantRoleMaps
): string | undefined {
  if (maps.fileUsers.has(uid)) return maps.fileUsers.get(uid);
  const fileGroupRole = pickGroupTierEffectiveRole(memberGroups, maps.fileGroups);
  if (fileGroupRole !== undefined) return fileGroupRole;
  if (maps.roomUsers.has(uid)) return maps.roomUsers.get(uid);
  return pickGroupTierEffectiveRole(memberGroups, maps.roomGroups);
}

async function loadVdrRoomAuthorizedMembers(
  api: DocSpaceApiClient,
  fileObj: Partial<FileEntry>
): Promise<{ currentUserId: string; members: VdrRoomMemberOption[] }> {
  const roomId = fileObj.rootRoomId || fileObj.folderId || "";
  const fileId = fileObj.id || "";
  const [me, roomGrants, fileGrants] = await Promise.all([
    api.request<UserProfile>("GET", "/api/v1/auth/me", undefined, true).catch(() => null),
    roomId ? api.listSubjectGrants("folder", roomId).catch(() => [] as SubjectGrantDetail[]) : Promise.resolve([] as SubjectGrantDetail[]),
    fileId ? api.listSubjectGrants("file", fileId).catch(() => [] as SubjectGrantDetail[]) : Promise.resolve([] as SubjectGrantDetail[])
  ]);
  const grantMaps = buildVdrGrantRoleMaps(roomGrants, fileGrants);
  const groupIds = Array.from(new Set([...grantMaps.roomGroups.keys(), ...grantMaps.fileGroups.keys()]));
  const userGroupsMap = new Map<string, Set<string>>();
  if (groupIds.length > 0 || grantMaps.seedCandidates.size > 0) {
    await expandGroupAndDirectoryMembers(api, groupIds, grantMaps.seedCandidates, grantMaps.terminatedIds, userGroupsMap);
  }
  const eligibleById = filterEligibleVdrMembers(grantMaps, userGroupsMap);
  appendFallbackSelfAndOwner(me, fileObj, eligibleById, grantMaps, userGroupsMap);
  return { currentUserId: me?.id ?? "", members: Array.from(eligibleById.values()) };
}

function filterEligibleVdrMembers(
  grantMaps: VdrGrantRoleMaps,
  userGroupsMap: ReadonlyMap<string, Set<string>>
): Map<string, VdrRoomMemberOption> {
  const emptyGroups = new Set<string>();
  const eligible = new Map<string, VdrRoomMemberOption>();
  for (const [uid, option] of grantMaps.seedCandidates.entries()) {
    if (grantMaps.terminatedIds.has(uid)) continue;
    const effectiveRole = resolveCandidateEffectiveVdrRole(uid, userGroupsMap.get(uid) ?? emptyGroups, grantMaps);
    if (isEligibleVdrSignOffRole(effectiveRole)) {
      eligible.set(uid, option);
    }
  }
  return eligible;
}

async function expandGroupAndDirectoryMembers(
  api: DocSpaceApiClient,
  groupIds: readonly string[],
  byId: Map<string, VdrRoomMemberOption>,
  terminatedIds: Set<string>,
  userGroupsMap: Map<string, Set<string>>
): Promise<void> {
  const groupDetailPromises = groupIds.map((gid) =>
    api.request<DirectoryGroupRecord>("GET", `/api/v1/groups/${encodeURIComponent(gid)}`).catch(() => null)
  );
  const [groupDetails, allGroups, allPeople] = await Promise.all([
    Promise.all(groupDetailPromises),
    groupIds.length > 0 ? api.request<DirectoryGroupRecord[]>("GET", "/api/v1/groups").catch(() => []) : Promise.resolve([]),
    api.request<DirectoryMemberRecord[]>("GET", "/api/v1/people").catch(() => [])
  ]);
  const peopleList = Array.isArray(allPeople) ? allPeople : [];
  const peopleById = indexDirectoryPeople(peopleList, byId, terminatedIds);
  if (groupIds.length === 0) return;
  mergeGroupMembersIntoAuthorizedMap(
    groupIds,
    groupDetails,
    Array.isArray(allGroups) ? allGroups : [],
    peopleList,
    peopleById,
    byId,
    terminatedIds,
    userGroupsMap
  );
}

function indexDirectoryPeople(
  peopleList: readonly DirectoryMemberRecord[],
  byId: Map<string, VdrRoomMemberOption>,
  terminatedIds: Set<string>
): Map<string, DirectoryMemberRecord> {
  const peopleById = new Map<string, DirectoryMemberRecord>();
  for (const person of peopleList) {
    const uid = (person.id || person.userId || "").trim();
    if (!uid) continue;
    peopleById.set(uid, person);
    if (isDirectoryMemberTerminated(person)) {
      terminatedIds.add(uid);
      byId.delete(uid);
    }
  }
  return peopleById;
}

function recordUserGroupLink(userGroupsMap: Map<string, Set<string>>, uid: string, groupId: string): void {
  if (!uid || !groupId) return;
  let set = userGroupsMap.get(uid);
  if (!set) {
    set = new Set<string>();
    userGroupsMap.set(uid, set);
  }
  set.add(groupId);
}

function mergeGroupMembersIntoAuthorizedMap(
  groupIds: readonly string[],
  groupDetails: ReadonlyArray<DirectoryGroupRecord | null>,
  allGroups: readonly DirectoryGroupRecord[],
  peopleList: readonly DirectoryMemberRecord[],
  peopleById: ReadonlyMap<string, DirectoryMemberRecord>,
  byId: Map<string, VdrRoomMemberOption>,
  terminatedIds: Set<string>,
  userGroupsMap: Map<string, Set<string>>
): void {
  const groupIdSet = new Set(groupIds);
  const groupsPool: DirectoryGroupRecord[] = [];
  for (const detail of groupDetails) if (detail) groupsPool.push(detail);
  for (const grp of allGroups) if (groupIdSet.has(grp.id)) groupsPool.push(grp);

  for (const grp of groupsPool) {
    for (const memberObj of grp.members ?? []) {
      const uid = (memberObj.id || memberObj.userId || "").trim();
      recordUserGroupLink(userGroupsMap, uid, grp.id);
      registerAuthorizedDirectoryMember(memberObj, peopleById, byId, terminatedIds);
    }
    for (const memberId of grp.memberIds ?? []) {
      recordUserGroupLink(userGroupsMap, memberId, grp.id);
      const matched = peopleById.get(memberId);
      if (matched) registerAuthorizedDirectoryMember(matched, peopleById, byId, terminatedIds);
    }
  }
  for (const person of peopleList) {
    const uid = (person.id || person.userId || "").trim();
    for (const gid of person.groupIds ?? []) {
      if (groupIdSet.has(gid)) {
        recordUserGroupLink(userGroupsMap, uid, gid);
        registerAuthorizedDirectoryMember(person, peopleById, byId, terminatedIds);
      }
    }
  }
}

function registerAuthorizedDirectoryMember(
  memberObj: DirectoryMemberRecord,
  peopleById: ReadonlyMap<string, DirectoryMemberRecord>,
  byId: Map<string, VdrRoomMemberOption>,
  terminatedIds: Set<string>
): void {
  const uid = (memberObj.id || memberObj.userId || "").trim();
  if (!uid) return;
  const fullRecord = peopleById.get(uid);
  if (isDirectoryMemberTerminated(memberObj) || (fullRecord && isDirectoryMemberTerminated(fullRecord)) || terminatedIds.has(uid)) {
    terminatedIds.add(uid);
    byId.delete(uid);
    return;
  }
  if (byId.has(uid)) return;
  const display = memberObj.displayName || fullRecord?.displayName || memberObj.username || fullRecord?.username || uid.slice(0, 8);
  const account = memberObj.account || memberObj.username || memberObj.email || fullRecord?.username || fullRecord?.email || "";
  byId.set(uid, { id: uid, displayName: display, account });
}

function appendFallbackSelfAndOwner(
  me: UserProfile | null,
  fileObj: Partial<FileEntry>,
  byId: Map<string, VdrRoomMemberOption>,
  grantMaps: VdrGrantRoleMaps,
  userGroupsMap: ReadonlyMap<string, Set<string>>
): void {
  const emptyGroups = new Set<string>();
  if (me && !grantMaps.terminatedIds.has(me.id) && !byId.has(me.id)) {
    const meRole = resolveCandidateEffectiveVdrRole(me.id, userGroupsMap.get(me.id) ?? emptyGroups, grantMaps);
    const canSelfFallback =
      meRole !== undefined
        ? isEligibleVdrSignOffRole(meRole)
        : !fileObj.capabilities || Boolean(fileObj.capabilities.canManageRoom || fileObj.capabilities.canEditExisting);
    if (canSelfFallback) {
      byId.set(me.id, { id: me.id, displayName: me.displayName, account: me.username || me.email || "" });
    }
  }
  const ownerId = fileObj.ownerId;
  if (ownerId && !grantMaps.terminatedIds.has(ownerId) && !byId.has(ownerId)) {
    const ownerExplicit = resolveCandidateEffectiveVdrRole(ownerId, userGroupsMap.get(ownerId) ?? emptyGroups, grantMaps);
    if (ownerExplicit === undefined || isEligibleVdrSignOffRole(ownerExplicit)) {
      const ownerLabel = dialogText("docspace.r6.vdrRoomOwnerFallback", "房间所有者", "Room Owner");
      byId.set(ownerId, { id: ownerId, displayName: ownerLabel, account: ownerId.slice(0, 8) });
    }
  }
}

function buildVdrRoleStateRow(
  ctx: VdrModalRenderContext,
  st: VdrRoleStateDto,
  isWorkflowSealed: boolean
): HTMLElement {
  const row = document.createElement("div");
  row.className = "ds-entry-row";
  row.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;";
  const assignee = ctx.members.find((person) => person.id === st.userId);
  const safeColorHex = sanitizeVdrRoleColorHex(st.roleColor);
  const badge = document.createElement("span");
  badge.style.cssText = "padding-left:8px;flex:1 1 auto;min-width:0;line-height:1.5;word-break:break-word;";
  badge.style.borderLeft = `3px solid #${safeColorHex}`;
  badge.dataset.roleColorHex = safeColorHex;
  const stateLabel = formatVdrRoleStateLabel(st.state);
  badge.textContent = `#${st.sequenceNum} ${st.roleName} (${assignee?.displayName ?? st.userId.slice(0, 8)}) · ${stateLabel}`;
  const actionsWrap = Object.assign(document.createElement("div"), { className: "ds-toolbar-group" });
  appendVdrStepRowButtons(actionsWrap, ctx, st, isWorkflowSealed);
  row.append(badge, actionsWrap);
  return row;
}

function appendVdrStepRowButtons(
  actionsWrap: HTMLElement,
  ctx: VdrModalRenderContext,
  st: VdrRoleStateDto,
  isWorkflowSealed: boolean
): void {
  const canSignNow = !ctx.isSystemLocked && Boolean(ctx.currentUserId) && st.userId === ctx.currentUserId && (st.state === "YourTurn" || st.state === "InProgress");
  if (canSignNow) {
    const submitStepBtn = Object.assign(document.createElement("button"), {
      type: "button" as const,
      className: "ds-btn ds-btn-primary ds-btn-xs",
      textContent: t("docspace.editor.vdrAdvanceSubmitBtn")
    });
    submitStepBtn.dataset.action = "vdr-submit-step";
    submitStepBtn.addEventListener("click", () => {
      runWithButtonBusy(submitStepBtn, async () => {
        if (ctx.beforeSubmitStep) await ctx.beforeSubmitStep();
        await ctx.api.request("POST", `/api/v1/forms/${encodeURIComponent(ctx.fileId)}/roles/${encodeURIComponent(st.roleName)}`, { action: "submit" });
        await ctx.onMutated();
      });
    });
    actionsWrap.appendChild(submitStepBtn);
  }
  if (ctx.canManageRoom && !isWorkflowSealed && st.state !== "Complete") {
    const removeStepBtn = Object.assign(document.createElement("button"), {
      type: "button" as const,
      className: "ds-btn ds-btn-ghost ds-btn-xs",
      textContent: t("docspace.r15.vdrRemoveStepBtn")
    });
    removeStepBtn.dataset.action = "vdr-remove-step";
    removeStepBtn.addEventListener("click", () => {
      runWithButtonBusy(removeStepBtn, async () => {
        const remaining = ctx.states
          .filter((item) => item.state === "Complete" || item.roleName !== st.roleName)
          .map((item) => ({
            roleName: item.roleName,
            userId: item.userId,
            roleColor: sanitizeVdrRoleColorHex(item.roleColor),
            sequenceNum: item.sequenceNum
          }));
        await ctx.api.request("PUT", `/api/v1/forms/${encodeURIComponent(ctx.fileId)}/roles`, { assignments: remaining });
        await ctx.onMutated();
      });
    });
    actionsWrap.appendChild(removeStepBtn);
  }
}

function validateVdrRoleAssignmentInput(
  rawRoleName: string,
  selectedUserId: string,
  rawSeqText: string,
  existingStates: readonly VdrRoleStateDto[]
): { cleanRole: string; sequenceNum: number; errorText: string } {
  const cleanRole = rawRoleName.trim();
  if (!cleanRole) {
    return { cleanRole: "", sequenceNum: 1, errorText: t("docspace.r15.vdrRoleNameRequiredErr") };
  }
  if (!selectedUserId) {
    return { cleanRole, sequenceNum: 1, errorText: t("docspace.r15.vdrNoAuthorizedMembersHint") };
  }
  const cleanSeq = rawSeqText.trim();
  const parsedSeq = Number(cleanSeq);
  if (!cleanSeq || !/^[1-9]\d*$/.test(cleanSeq) || !Number.isSafeInteger(parsedSeq) || parsedSeq < 1) {
    return { cleanRole, sequenceNum: 1, errorText: t("docspace.r15.vdrInvalidSequenceErr") };
  }
  const existingMatch = existingStates.find((item) => item.roleName.toLowerCase() === cleanRole.toLowerCase());
  if (existingMatch && existingMatch.state === "Complete") {
    return {
      cleanRole,
      sequenceNum: parsedSeq,
      errorText: t("docspace.r15.vdrCannotOverwriteCompletedErr", { role: existingMatch.roleName })
    };
  }
  return { cleanRole, sequenceNum: parsedSeq, errorText: "" };
}

async function submitVdrRoleAssignment(
  api: DocSpaceApiClient,
  fileId: string,
  existingStates: readonly VdrRoleStateDto[],
  cleanRole: string,
  userId: string,
  sequenceNum: number,
  onReload: () => Promise<void>
): Promise<void> {
  const merged = existingStates
    .filter((item) => item.state === "Complete" || item.roleName.toLowerCase() !== cleanRole.toLowerCase())
    .map((item) => ({
      roleName: item.roleName,
      userId: item.userId,
      roleColor: sanitizeVdrRoleColorHex(item.roleColor),
      sequenceNum: item.sequenceNum
    }));
  merged.push({ roleName: cleanRole, userId, roleColor: "164e63", sequenceNum });
  await api.request("PUT", `/api/v1/forms/${encodeURIComponent(fileId)}/roles`, { assignments: merged });
  await onReload();
}

function buildAssignRoleInlineForm(
  api: DocSpaceApiClient,
  fileId: string,
  members: readonly VdrRoomMemberOption[],
  existingStates: readonly VdrRoleStateDto[],
  onReload: () => Promise<void>
): HTMLElement {
  const box = Object.assign(document.createElement("div"), { className: "ds-modal-form-stack" });
  const roleIn = Object.assign(document.createElement("input"), { className: "ds-input", placeholder: t("docspace.aiForms.roleNamePlaceholder") });
  const userSel = buildUserSelectOptions(members);
  const seqIn = Object.assign(document.createElement("input"), { type: "number", min: "1", step: "1", className: "ds-input", value: String(existingStates.length + 1) });
  const errEl = Object.assign(document.createElement("div"), { className: "ds-auth-error" });
  roleIn.addEventListener("input", () => { errEl.textContent = ""; });
  seqIn.addEventListener("input", () => { errEl.textContent = ""; });
  const btn = Object.assign(document.createElement("button"), { type: "button" as const, className: "ds-btn ds-btn-secondary", textContent: t("docspace.aiForms.assignRoleBtn") });
  btn.addEventListener("click", () => {
    const check = validateVdrRoleAssignmentInput(roleIn.value, userSel.value, seqIn.value, existingStates);
    if (check.errorText) { errEl.textContent = check.errorText; return; }
    errEl.textContent = "";
    runWithButtonBusy(btn, () => submitVdrRoleAssignment(api, fileId, existingStates, check.cleanRole, userSel.value, check.sequenceNum, onReload));
  });
  box.append(roleIn, userSel, seqIn, errEl, btn);
  return box;
}

function buildUserSelectOptions(members: readonly VdrRoomMemberOption[]): HTMLSelectElement {
  const userSel = document.createElement("select");
  userSel.className = "ds-select";
  for (const person of members) {
    const opt = document.createElement("option");
    opt.value = person.id;
    const suffix = person.account || person.id.slice(0, 6);
    opt.textContent = `${person.displayName} (${suffix})`;
    userSel.appendChild(opt);
  }
  return userSel;
}

export async function submitFormAndShowCompletedView(
  api: DocSpaceApiClient,
  fileId: string,
  collectedFields: Record<string, string>,
  onReturnToSpace: () => void,
  contentBase64 = "",
  fieldOrder?: readonly string[]
): Promise<void> {
  const resolvedOrder = fieldOrder && fieldOrder.length > 0 ? [...fieldOrder] : Object.keys(collectedFields);
  const receipt = await api.request<FormSubmitReceiptDto>("POST", `/api/v1/forms/${encodeURIComponent(fileId)}/submit`, {
    fields: collectedFields,
    fieldOrder: resolvedOrder,
    contentBase64,
    submitterLabel: ""
  });
  const { backdrop, modal } = createBaseModalShell(t("docspace.editor.completedTitle"), 520, {
    closeOnBackdropClick: false
  });
  backdrop.dataset.formCompletedReceipt = "true";
  const info = document.createElement("p");
  info.textContent = t("docspace.editor.completedReceiptDesc", {
    num: receipt.resultNumber,
    title: receipt.resultFileTitle
  });
  const actionsRow = document.createElement("div");
  actionsRow.className = "ds-modal-actions";
  const stayBtn = document.createElement("button");
  stayBtn.type = "button";
  stayBtn.className = "ds-btn ds-btn-secondary";
  stayBtn.dataset.action = "stay-on-submitted-form";
  stayBtn.textContent = getLocale() === "en-US" ? "View Receipt Page" : "留在此页查看";
  stayBtn.addEventListener("click", () => closeEditorModalBackdrop(backdrop));
  const backBtn = document.createElement("button");
  backBtn.type = "button";
  backBtn.className = "ds-btn ds-btn-primary";
  backBtn.dataset.action = "return-after-form-submit";
  backBtn.textContent = t("docspace.editor.completedBackBtn");
  backBtn.addEventListener("click", () => {
    closeEditorModalBackdrop(backdrop);
    onReturnToSpace();
  });
  actionsRow.append(stayBtn, backBtn);
  modal.append(info, actionsRow);
}

export function openResetSubmittedFormConfirmModal(onConfirmReset: () => Promise<void> | void): void {
  const isEn = getLocale() === "en-US";
  const titleText = isEn ? "Reset & Fill Form Again?" : "确认重置并重新填写表单？";
  const { backdrop, modal } = createBaseModalShell(titleText, 460);
  backdrop.dataset.formResetConfirmModal = "true";
  const desc = document.createElement("p");
  desc.className = "ds-acl-sub";
  desc.textContent = isEn
    ? "Your previous submission has already been recorded. Confirming will unlock the form so you can submit a new response."
    : "上一份答卷已成功记录归档。确认重置后将解除锁定并清空填写状态，以便重新填写一份新答卷。";
  const actionsRow = document.createElement("div");
  actionsRow.className = "ds-modal-actions";
  const cancelBtn = makeVersionActionBtn(t("docspace.actions.cancel"), "ds-btn-ghost", () => {
    closeEditorModalBackdrop(backdrop);
  });
  const confirmBtn = makeVersionActionBtn(
    isEn ? "Confirm Reset" : "确认重新填写",
    "ds-btn-primary",
    () => {
      closeEditorModalBackdrop(backdrop);
      void Promise.resolve(onConfirmReset()).catch(notifyRequestError);
    }
  );
  confirmBtn.dataset.action = "confirm-reset-form";
  actionsRow.append(cancelBtn, confirmBtn);
  modal.append(desc, actionsRow);
}

export async function openEditorVersionHistoryModal(
  api: DocSpaceApiClient,
  file: FileEntry,
  options: EditorVersionHistoryModalOptions
): Promise<void> {
  const { backdrop, modal } = createBaseModalShell(`${t("docspace.inspector.tabVersions")} · ${file.title}`, 560);
  const list = document.createElement("div");
  list.className = "ds-list-stack";
  const versions = await api.listFileVersions(file.id).catch(() => [] as FileVersionRecord[]);
  if (versions.length === 0) {
    const empty = document.createElement("div");
    empty.className = "ds-section-empty-box";
    empty.textContent = t("docspace.actions.emptyReadOnlyDesc");
    list.appendChild(empty);
  } else {
    for (const ver of versions) {
      list.appendChild(buildEditorVersionRow(api, file, ver, backdrop, options));
    }
  }
  modal.appendChild(list);
  appendCloseButton(modal, backdrop);
}

function buildEditorVersionRow(
  api: DocSpaceApiClient,
  file: FileEntry,
  ver: FileVersionRecord,
  backdrop: HTMLElement,
  options: EditorVersionHistoryModalOptions
): HTMLElement {
  const row = document.createElement("div");
  row.className = "ds-version-item ds-progress-row";
  const meta = document.createElement("div");
  const currentSuffix = ver.isCurrent ? ` · ${getLocale() === "en-US" ? "Current" : "当前版本"}` : "";
  const label = document.createElement("div");
  label.textContent = `${t("docspace.inspector.versionLabel", { ver: ver.version, grp: ver.versionGroup })}${currentSuffix}`;
  const sub = document.createElement("div");
  sub.className = "ds-acl-sub";
  const timeText = formatShortRelativeTime(ver.createdAt);
  sub.textContent = `${(ver.sizeBytes / 1024).toFixed(1)} KB · ${timeText}${ver.comment ? ` · ${ver.comment}` : ""}`;
  meta.append(label, sub);
  row.append(meta, buildEditorVersionRowActions(api, file, ver, backdrop, options));
  return row;
}

function buildEditorVersionRowActions(
  api: DocSpaceApiClient,
  file: FileEntry,
  ver: FileVersionRecord,
  backdrop: HTMLElement,
  options: EditorVersionHistoryModalOptions
): HTMLElement {
  const grp = document.createElement("div");
  grp.className = "ds-toolbar-group";
  if (!ver.isCurrent) {
    grp.appendChild(makeVersionActionBtn(t("docspace.contextMenu.preview"), "ds-btn-ghost ds-btn-xs", () => {
      closeEditorModalBackdrop(backdrop);
      options.onPreviewVersion(ver.version);
    }));
  }
  if (options.canDownload) {
    grp.appendChild(makeVersionActionBtn(t("docspace.actions.download"), "ds-btn-ghost ds-btn-xs", () => {
      const url = `/api/v1/files/${encodeURIComponent(file.id)}/versions/${ver.version}/download`;
      const dot = file.title.lastIndexOf(".");
      const dlName = dot > 0 ? `${file.title.slice(0, dot)}_v${ver.version}${file.title.slice(dot)}` : `${file.title}_v${ver.version}`;
      void api.downloadAuthenticatedFile(url, dlName).catch(notifyRequestError);
    }));
  }
  if (options.canRestore && file.lockedBy !== "system" && !ver.isCurrent) {
    grp.appendChild(makeVersionActionBtn(t("docspace.actions.restoreVersionBtn"), "ds-btn-primary ds-btn-xs", () => {
      void api.restoreFileVersion(file.id, ver.version).then(async (restored) => {
        showDocSpaceToast(t("docspace.admin.actionDoneToast"), false);
        closeEditorModalBackdrop(backdrop);
        await options.onRestoredVersion(restored);
      }).catch(notifyRequestError);
    }));
  }
  return grp;
}

function makeVersionActionBtn(label: string, variantClass: string, onClick: () => void): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = `ds-btn ${variantClass}`;
  btn.textContent = label;
  btn.addEventListener("click", onClick);
  return btn;
}

function buildGridActionCard(title: string, onAction: () => Promise<void> | void): HTMLElement {
  const card = document.createElement("div");
  card.className = "ds-overview-card";
  const label = document.createElement("strong");
  label.textContent = title;
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "ds-btn ds-btn-secondary";
  btn.textContent = t("docspace.actions.confirm");
  btn.addEventListener("click", () => {
    runWithButtonBusy(btn, () => onAction());
  });
  card.append(label, btn);
  return card;
}

let editorModalTitleSeq = 1;

function closeEditorModalBackdrop(backdrop: HTMLElement): void {
  const cleanable = backdrop as CleanableModalBackdrop;
  if (cleanable.__dsCleanupModal) {
    cleanable.__dsCleanupModal();
  } else {
    backdrop.remove();
  }
}

const MODAL_FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function isNodeInsideContainer(container: HTMLElement, candidate: HTMLElement | null): boolean {
  if (!candidate) return false;
  if (typeof container.contains === "function") return container.contains(candidate);
  let cursor: Node | null = candidate;
  while (cursor) {
    if (cursor === container) return true;
    cursor = cursor.parentNode;
  }
  return false;
}

function listFocusableModalElements(modal: HTMLElement): HTMLElement[] {
  return Array.from(modal.querySelectorAll<HTMLElement>(MODAL_FOCUSABLE_SELECTOR)).filter((itemEl) => {
    const asControl = itemEl as HTMLElement & { disabled?: boolean };
    if (asControl.disabled || itemEl.getAttribute("disabled") !== null) return false;
    if (itemEl.getAttribute("tabindex") === "-1") return false;
    return !itemEl.hidden && itemEl.style.display !== "none" && itemEl.getAttribute("aria-hidden") !== "true";
  });
}

function trapModalTabFocus(keyEv: KeyboardEvent, modal: HTMLElement): void {
  const focusables = listFocusableModalElements(modal);
  if (focusables.length === 0) {
    keyEv.preventDefault();
    return;
  }
  const firstEl = focusables[0];
  const lastEl = focusables[focusables.length - 1];
  const rawActive = typeof document !== "undefined" ? (document.activeElement as HTMLElement | null) : null;
  if (keyEv.shiftKey) {
    if (!isNodeInsideContainer(modal, rawActive) || rawActive === firstEl) {
      keyEv.preventDefault();
      firstEl && lastEl.focus?.();
    }
    return;
  }
  if (!isNodeInsideContainer(modal, rawActive) || rawActive === lastEl) {
    keyEv.preventDefault();
    firstEl.focus?.();
  }
}

function attachEditorBaseModalEscapeLifecycle(
  backdrop: CleanableModalBackdrop,
  modal: HTMLElement,
  closeOnBackdropClick = true
): () => void {
  let isClosed = false;
  const openerFocusEl =
    typeof document !== "undefined" && document.activeElement
      ? (document.activeElement as HTMLElement)
      : null;
  const onKeyDown = (keyEv: KeyboardEvent): void => {
    const allBackdrops = document.querySelectorAll(".ds-modal-backdrop");
    if (allBackdrops.length > 0 && allBackdrops[allBackdrops.length - 1] !== backdrop) return;
    if (keyEv.key === "Escape" && closeOnBackdropClick) {
      keyEv.preventDefault();
      keyEv.stopPropagation();
      closeModal();
      return;
    }
    if (keyEv.key === "Tab") trapModalTabFocus(keyEv, modal);
  };
  const closeModal = (): void => {
    if (isClosed) return;
    isClosed = true;
    if (typeof window !== "undefined") window.removeEventListener("keydown", onKeyDown, true);
    backdrop.remove();
    if (openerFocusEl && openerFocusEl.isConnected !== false && isNodeInsideContainer(document.body, openerFocusEl)) {
      openerFocusEl.focus?.();
    }
  };
  backdrop.__dsCleanupModal = closeModal;
  if (typeof window !== "undefined") window.addEventListener("keydown", onKeyDown, true);
  backdrop.addEventListener("click", (clickEv) => {
    if (closeOnBackdropClick && clickEv.target === backdrop) closeModal();
  });
  return closeModal;
}

export interface BaseModalShellOptions {
  closeOnBackdropClick?: boolean;
}

export function createBaseModalShell(
  titleText: string,
  widthPx = 520,
  options?: BaseModalShellOptions
): { backdrop: CleanableModalBackdrop; modal: HTMLElement; closeModal: () => void } {
  const allowBackdropClose = options?.closeOnBackdropClick !== false;
  const backdrop = document.createElement("div") as CleanableModalBackdrop;
  backdrop.className = "ds-modal-backdrop";
  backdrop.dataset.editorModal = "true";
  backdrop.dataset.closeOnBackdrop = allowBackdropClose ? "true" : "false";
  const modal = document.createElement("div");
  modal.className = "ds-modal";
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");
  const titleId = `ds-editor-modal-title-${editorModalTitleSeq++}`;
  modal.setAttribute("aria-labelledby", titleId);
  modal.style.width = `min(${widthPx}px, 94vw)`;
  modal.style.maxWidth = "94vw";
  const closeModal = attachEditorBaseModalEscapeLifecycle(backdrop, modal, allowBackdropClose);
  const header = document.createElement("div");
  header.className = "ds-modal-header";
  const heading = Object.assign(document.createElement("h3"), { id: titleId, textContent: titleText });
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "ds-icon-btn ds-modal-close-btn";
  closeBtn.setAttribute("aria-label", t("docspace.admin.closeModalAria"));
  closeBtn.appendChild(createActionSvgIcon("close", 16));
  closeBtn.addEventListener("click", () => closeModal());
  header.append(heading, closeBtn);
  modal.appendChild(header);
  backdrop.appendChild(modal);
  document.body.appendChild(backdrop);
  closeBtn.focus?.();
  return { backdrop, modal, closeModal };
}

function appendCloseButton(modal: HTMLElement, backdrop: HTMLElement): void {
  const row = document.createElement("div");
  row.className = "ds-modal-actions";
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "ds-btn ds-btn-ghost";
  closeBtn.textContent = t("docspace.actions.cancel");
  closeBtn.addEventListener("click", () => closeEditorModalBackdrop(backdrop));
  row.appendChild(closeBtn);
  modal.appendChild(row);
}

export interface FormSubmissionsModalOptions {
  isRoomDenyDownload?: boolean;
  denyDownload?: boolean;
}

export function canExportFormSubmissions(
  file: FileEntry,
  options?: FormSubmissionsModalOptions
): boolean {
  const fileCanDownload = file.capabilities ? file.capabilities.canDownload !== false : true;
  const fileDenyFlag = Boolean((file as FileEntry & { isDenyDownload?: boolean }).isDenyDownload);
  const roomDenyFlag = Boolean(options?.isRoomDenyDownload || options?.denyDownload);
  return fileCanDownload && !fileDenyFlag && !roomDenyFlag;
}

export async function openFormSubmissionsAndAiModal(
  api: DocSpaceApiClient,
  file: FileEntry,
  onAnalyzeWithAi?: (summaryPrompt: string) => void,
  options?: FormSubmissionsModalOptions
): Promise<void> {
  const { backdrop, modal } = createBaseModalShell(t("docspace.admin.formSubmissionsTitle"), 560);
  const rows = await api
    .request<FormSubmissionRowDto[]>("GET", `/api/v1/forms/${encodeURIComponent(file.id)}/submissions?limit=all`)
    .catch(() => [] as FormSubmissionRowDto[]);

  if (rows.length === 0) {
    const empty = document.createElement("div");
    empty.className = "ds-section-empty-box";
    empty.textContent = t("docspace.actions.emptyFolderTitle");
    modal.appendChild(empty);
  } else {
    const canExport = canExportFormSubmissions(file, options);
    appendSubmissionListAndToolbar(modal, backdrop, api, file, rows, canExport, onAnalyzeWithAi);
  }
  appendCloseButton(modal, backdrop);
}

export const openFormSubmissionsModal = openFormSubmissionsAndAiModal;

function collectOrderedFieldKeysFromRows(sortedRows: readonly FormSubmissionRowDto[]): string[] {
  const fieldKeys: string[] = [];
  const seenKeys = new Set<string>();
  const registerKey = (rawKey: string): void => {
    const cleanKey = rawKey.trim();
    if (!cleanKey || cleanKey === "__fieldOrder" || seenKeys.has(cleanKey)) return;
    seenKeys.add(cleanKey);
    fieldKeys.push(cleanKey);
  };
  for (const rowItem of sortedRows) {
    if (Array.isArray(rowItem.fieldOrder)) {
      for (const orderedKey of rowItem.fieldOrder) {
        registerKey(orderedKey);
      }
    }
    for (const fieldKey of Object.keys(rowItem.fields)) {
      registerKey(fieldKey);
    }
  }
  return fieldKeys;
}

function appendSubmissionListAndToolbar(
  modal: HTMLElement,
  backdrop: HTMLElement,
  api: DocSpaceApiClient,
  file: FileEntry,
  rows: readonly FormSubmissionRowDto[],
  canExport: boolean,
  onAnalyzeWithAi?: (summaryPrompt: string) => void
): void {
  const sortedRows = [...rows].sort((left, right) => left.resultNumber - right.resultNumber);
  const orderedKeys = collectOrderedFieldKeysFromRows(sortedRows);
  const toolbar = buildFormSubmissionsToolbar(backdrop, api, file, sortedRows, canExport, onAnalyzeWithAi);
  if (toolbar.childElementCount > 0) {
    modal.appendChild(toolbar);
  }
  const list = document.createElement("div");
  list.className = "ds-list-stack";
  for (const rowItem of sortedRows) {
    const item = document.createElement("div");
    item.className = "ds-kv-row";
    const rowKeys = orderedKeys.filter((key) => key in rowItem.fields);
    const pairs = rowKeys.map((fieldKey) => `${fieldKey}: ${rowItem.fields[fieldKey] ?? ""}`).join(" | ");
    item.textContent = `#${rowItem.resultNumber} (${rowItem.submitterLabel || "-"}) — ${pairs || "-"}`;
    list.appendChild(item);
  }
  modal.appendChild(list);
}

function buildFormSubmissionsToolbar(
  backdrop: HTMLElement,
  api: DocSpaceApiClient,
  file: FileEntry,
  rows: readonly FormSubmissionRowDto[],
  canExport: boolean,
  onAnalyzeWithAi?: (summaryPrompt: string) => void
): HTMLElement {
  const toolbar = document.createElement("div");
  toolbar.className = "ds-toolbar-group";
  toolbar.style.cssText = "display:flex;flex-wrap:wrap;gap:8px;margin-bottom:10px;";
  if (onAnalyzeWithAi) {
    const aiBtn = makeVersionActionBtn(`✨ ${t("docspace.admin.analyzeFormAiBtn")} (${rows.length})`, "ds-btn-primary", () => {
      closeEditorModalBackdrop(backdrop);
      const jsonSnippet = JSON.stringify(rows.slice(0, 30).map((rowItem) => ({ num: rowItem.resultNumber, fields: rowItem.fields })));
      const quotedTitle = getLocale() === "en-US" ? `"${file.title}"` : `《${file.title}》`;
      onAnalyzeWithAi(`${t("docspace.admin.analyzeFormPromptPrefix")} ${quotedTitle}: ${jsonSnippet}`);
    });
    toolbar.appendChild(aiBtn);
  }
  if (canExport) {
    const csvLabel = dialogText("docspace.admin.exportFormCsvBtn", "导出 CSV (.csv)", "Export CSV (.csv)");
    const csvBtn = makeVersionActionBtn(csvLabel, "ds-btn-secondary", () => {
      exportSubmissionsAsUtf8BomCsv(file.title, rows);
    });
    csvBtn.dataset.action = "export-form-csv";
    toolbar.appendChild(csvBtn);
    const xlsxLabel = dialogText("docspace.admin.exportFormXlsxBtn", "导出汇总表 (.xlsx)", "Export Summary (.xlsx)");
    const xlsxBtn = makeVersionActionBtn(xlsxLabel, "ds-btn-secondary", () => {
      void downloadOrExportFormSummaryXlsx(api, file, rows).catch(notifyRequestError);
    });
    xlsxBtn.dataset.action = "export-form-xlsx";
    toolbar.appendChild(xlsxBtn);
  }
  return toolbar;
}

export function buildSubmissionsTableMatrix(rows: readonly FormSubmissionRowDto[]): string[][] {
  const isEn = getLocale() === "en-US";
  const sortedRows = [...rows].sort((left, right) => left.resultNumber - right.resultNumber);
  const fieldKeys = collectOrderedFieldKeysFromRows(sortedRows);
  const headerRow = ["#", isEn ? "Submitter" : "提交人", isEn ? "Submitted At" : "提交时间", ...fieldKeys];
  const dataRows = sortedRows.map((rowItem) => [
    String(rowItem.resultNumber),
    rowItem.submitterLabel || "-",
    rowItem.submittedAt || "-",
    ...fieldKeys.map((fieldKey) => rowItem.fields[fieldKey] ?? "")
  ]);
  return [headerRow, ...dataRows];
}

const FORMULA_INJECTION_PREFIX_RE = /^[\t\r\n ]*[=+\-@]/;
const SAFE_NEGATIVE_DECIMAL_RE = /^[\t\r\n ]*-(?:\d+(?:\.\d+)?|\.\d+)$/;

export function sanitizeFormulaInjectionCell(cellValue: string): string {
  if (!FORMULA_INJECTION_PREFIX_RE.test(cellValue)) return cellValue;
  if (SAFE_NEGATIVE_DECIMAL_RE.test(cellValue)) return cellValue;
  return `'${cellValue}`;
}

export function escapeRfc4180Cell(cellValue: string): string {
  const safeCellValue = sanitizeFormulaInjectionCell(cellValue);
  if (/[",\r\n]/.test(safeCellValue)) {
    return `"${safeCellValue.replace(/"/g, '""')}"`;
  }
  return safeCellValue;
}

function triggerLocalBlobDownload(blob: Blob, fileName: string): void {
  triggerSafeBlobDownload(blob, fileName);
}

export function buildFormSubmissionsUtf8CsvContent(rows: readonly FormSubmissionRowDto[]): string {
  const matrix = buildSubmissionsTableMatrix(rows);
  return matrix.map((rowCells) => rowCells.map(escapeRfc4180Cell).join(",")).join("\r\n");
}

function exportSubmissionsAsUtf8BomCsv(formTitle: string, rows: readonly FormSubmissionRowDto[]): void {
  const csvBody = buildFormSubmissionsUtf8CsvContent(rows);
  const stem = formTitle.replace(/\.[^.]+$/, "") || "form_responses";
  const csvBlob = new Blob([`\uFEFF${csvBody}`], { type: "text/csv;charset=utf-8;" });
  triggerLocalBlobDownload(csvBlob, `${stem}_submissions.csv`);
  showDocSpaceToast(t("docspace.admin.actionDoneToast"), false);
}

async function findRoomDoneSummaryWorkbook(api: DocSpaceApiClient, file: FileEntry, stem: string): Promise<FileEntry | null> {
  if (!file.rootRoomId) return null;
  const roomListing = await api.listFolder(file.rootRoomId).catch(() => null);
  const doneFolder = roomListing?.folders.find((fld) => fld.folderType === "form_done_folder" || fld.title === "Done");
  if (!doneFolder) return null;
  const doneListing = await api.listFolder(doneFolder.id).catch(() => null);
  if (!doneListing) return null;
  const exactTitle = `${stem}.xlsx`.toLowerCase();
  const matched = doneListing.files.find((entry) => entry.title.toLowerCase() === exactTitle)
    ?? doneListing.files.find((entry) => entry.ext.toLowerCase() === ".xlsx" && entry.title.toLowerCase().startsWith(stem.toLowerCase()));
  return matched ?? null;
}

export async function buildFormSummaryXlsxBytes(rows: readonly FormSubmissionRowDto[]): Promise<Uint8Array> {
  const [{ buildCellCoordString }, { exportEtSheetsToXlsxBytes }] = await Promise.all([
    import("../engines/EtFormulaEvaluator"),
    import("../engines/XlsxCodec")
  ]);
  const matrix = buildSubmissionsTableMatrix(rows);
  const cells: Record<string, string> = {};
  const styles: Record<string, EtCellStyle> = {};
  for (let i = 0; i < matrix.length; i += 1) {
    for (let j = 0; j < matrix[i]!.length; j += 1) {
      const coord = buildCellCoordString(i + 1, j);
      cells[coord] = sanitizeFormulaInjectionCell(matrix[i]![j]!);
      if (i === 0) styles[coord] = { isBold: true, bgColor: "#f2f4f8" };
    }
  }
  const sheet: EtWorksheetData = { sheetName: "Responses", cells, styles, merges: {} };
  return exportEtSheetsToXlsxBytes([sheet]);
}

async function downloadOrExportFormSummaryXlsx(
  api: DocSpaceApiClient,
  file: FileEntry,
  rows: readonly FormSubmissionRowDto[]
): Promise<void> {
  const stem = file.title.replace(/\.[^.]+$/, "") || "form_summary";
  const serverXlsx = await findRoomDoneSummaryWorkbook(api, file, stem);
  if (serverXlsx) {
    const dlUrl = `/api/v1/files/${encodeURIComponent(serverXlsx.id)}/download`;
    await api.downloadAuthenticatedFile(dlUrl, serverXlsx.title);
    showDocSpaceToast(t("docspace.admin.actionDoneToast"), false);
    return;
  }
  const xlsxBytes = await buildFormSummaryXlsxBytes(rows);
  const xlsxBlob = new Blob([new Uint8Array(xlsxBytes)], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  });
  triggerLocalBlobDownload(xlsxBlob, `${stem}.xlsx`);
  showDocSpaceToast(t("docspace.admin.actionDoneToast"), false);
}
