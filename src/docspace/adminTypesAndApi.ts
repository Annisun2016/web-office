import { t } from "../i18n/core";
import type { DocSpaceApiClient } from "./apiClient";
import type { ExternalLinkRecord, PortalUserType, ShareRole, UserProfile } from "./types";

export type SdkPresetMode =
  | "manager"
  | "room-selector"
  | "file-selector"
  | "public-room"
  | "editor"
  | "viewer"
  | "uploader"
  | "forms"
  | "personal"
  | "system";

export const EIGHT_SDK_PRESET_MODES: readonly SdkPresetMode[] = [
  "manager",
  "room-selector",
  "file-selector",
  "public-room",
  "editor",
  "viewer",
  "forms",
  "system"
];

export const TEN_SDK_PRESET_MODES: readonly SdkPresetMode[] = [
  "manager",
  "room-selector",
  "file-selector",
  "public-room",
  "editor",
  "viewer",
  "uploader",
  "forms",
  "personal",
  "system"
];

export interface SdkGeneratorOptions {
  baseOrigin: string;
  frameId: string;
  mode: SdkPresetMode;
  targetId: string;
  linkToken?: string;
  locale: string;
  width: string;
  height: string;
}

export interface CreateInviteLinkOptions {
  maxUseCount?: number;
  expiresInHours?: number;
  expiresAt?: string;
  presetGroupIds?: string[];
  presetRoomIds?: string[];
  presetRoomRole?: ShareRole;
}

export interface UpsertExternalLinkPayload {
  linkId?: string;
  isPrimary: boolean;
  shareRole: ShareRole;
  title?: string;
  isInternal?: boolean;
  password?: string;
  clearPassword?: boolean;
  expiresAt?: string;
  isDenyDownload?: boolean;
}

export interface GroupSummary {
  id: string;
  name: string;
  description: string;
  managerId?: string;
  managerName?: string;
  memberCount: number;
}

export interface AdminUpdatePersonPayload {
  displayName?: string;
  email?: string;
  phone?: string;
  quotaBytes?: number;
}

export interface PortalSettingsDto {
  portalTitle: string;
  brandName: string;
  logoUrl?: string;
  defaultLocale: string;
  timezoneName?: string;
  tenantQuotaBytes?: number;
  defaultRoomQuotaBytes?: number;
  defaultUserQuotaBytes?: number;
  maxPaidSeats: number;
  allowExternalShare: boolean;
  tfaMode: string;
  passwordMinLen: number;
  passwordRequireUpper?: boolean;
  passwordRequireDigit?: boolean;
  passwordRequireSymbol?: boolean;
  bruteForceMaxAttempts?: number;
  bruteForceWindowSec?: number;
  bruteForceBlockSec?: number;
  sessionTtlHours?: number;
  cspAllowedOrigins: string[];
  ipWhitelistCidrs: string[];
}

export interface SessionDto {
  id: string;
  clientIp: string;
  userAgent: string;
  isCurrent: boolean;
  lastSeenAt: string;
}

export interface ApiKeyDto {
  id: string;
  name: string;
  keyPostfix: string;
  scopes: string[];
  ipCidrs?: string[];
  isActive: boolean;
  lastUsedAt?: string;
  expiresAt?: string;
  createdAt: string;
}

export interface WebhookDto {
  id: string;
  name: string;
  payloadUrl: string;
  hasSecret: boolean;
  isEnabled: boolean;
  triggers: string[];
}

export interface WebhookDeliveryDto {
  id: number;
  webhookId: string;
  triggerName: string;
  responseStatus: number;
  durationMs: number;
  createdAt: string;
}

export interface AuditLogRow {
  id: number;
  actorName: string;
  action: string;
  entryType: string;
  clientIp: string;
  createdAt: string;
}

export interface LoginLogRow {
  id: number;
  emailAttempted: string;
  action: string;
  isSuccess: boolean;
  clientIp: string;
  createdAt: string;
}

export function escapeHtmlAttributeValue(raw: string): string {
  return String(raw ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function serializeSafeJsonForInlineScript(value: unknown): string {
  return JSON.stringify(value, null, 2)
    .replace(/&/g, "\\u0026")
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

export function generateDocSpaceSdkSnippet(opts: SdkGeneratorOptions): string {
  const configPayload: Record<string, string> = {
    frameId: opts.frameId || "docspace-embed-frame",
    src: opts.baseOrigin.replace(/\/+$/, ""),
    mode: opts.mode,
    width: opts.width || "100%",
    height: opts.height || "640px",
    locale: opts.locale || "zh-CN"
  };
  if (opts.targetId.trim()) {
    configPayload.id = opts.targetId.trim();
  }
  if (opts.linkToken?.trim()) {
    configPayload.requestToken = opts.linkToken.trim();
  }
  const serialized = serializeSafeJsonForInlineScript(configPayload);
  const safeFrameId = escapeHtmlAttributeValue(configPayload.frameId);
  const safeScriptSrc = escapeHtmlAttributeValue(`${configPayload.src}/docspace-sdk.js`);
  return [
    `<div id="${safeFrameId}"></div>`,
    `<script src="${safeScriptSrc}"></script>`,
    `<script>`,
    `  window.DocSpace.SDK.initFrame(${serialized});`,
    `</script>`
  ].join("\n");
}

export function buildSdkPreviewUrl(opts: SdkGeneratorOptions): string {
  const cleanOrigin = opts.baseOrigin.replace(/\/+$/, "");
  const params = new URLSearchParams({
    app: "docspace",
    sdkMode: opts.mode,
    frameId: opts.frameId || "docspace-sandbox-preview",
    lang: opts.locale || "zh-CN",
    parentOrigin: cleanOrigin
  });
  if (opts.targetId.trim()) {
    const isFileMode = opts.mode === "editor" || opts.mode === "viewer" || opts.mode === "forms";
    params.set(isFileMode ? "fileId" : "folderId", opts.targetId.trim());
  }
  if (opts.linkToken?.trim()) {
    params.set("linkToken", opts.linkToken.trim());
  }
  return `${cleanOrigin}/?${params.toString()}`;
}

export function formatDateTimeInPortalTimezone(isoString: string, timezoneName?: string): string {
  if (!isoString) return "";
  const parsedDate = new Date(isoString);
  if (Number.isNaN(parsedDate.getTime())) return "";
  const cleanTz = (timezoneName || "").trim();
  if (cleanTz) {
    try {
      const formatter = new Intl.DateTimeFormat("sv-SE", {
        timeZone: cleanTz,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false
      });
      return formatter.format(parsedDate);
    } catch (tzErr: unknown) {
      if (tzErr instanceof Error && tzErr.message.length < 0) return "";
    }
  }
  const padNum = (val: number): string => String(val).padStart(2, "0");
  return `${parsedDate.getFullYear()}-${padNum(parsedDate.getMonth() + 1)}-${padNum(parsedDate.getDate())} ${padNum(parsedDate.getHours())}:${padNum(parsedDate.getMinutes())}`;
}

export function formatLocalTodayIsoDate(nowDate = new Date()): string {
  const year = nowDate.getFullYear();
  const month = String(nowDate.getMonth() + 1).padStart(2, "0");
  const day = String(nowDate.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function convertLocalDateInputToEndOfDayIso(rawDate: string): string | undefined {
  const clean = (rawDate || "").trim();
  if (!clean) return undefined;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(clean);
  if (!match) return undefined;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const localEnd = new Date(year, month - 1, day, 23, 59, 59, 999);
  if (
    Number.isNaN(localEnd.getTime()) ||
    localEnd.getFullYear() !== year ||
    localEnd.getMonth() !== month - 1 ||
    localEnd.getDate() !== day
  ) {
    return undefined;
  }
  return localEnd.toISOString();
}

export function formatExpiresAtToLocalDateInput(expiresAt?: string | null): string {
  if (!expiresAt) return "";
  const parsed = new Date(expiresAt);
  if (Number.isNaN(parsed.getTime())) return "";
  const year = parsed.getFullYear();
  const month = String(parsed.getMonth() + 1).padStart(2, "0");
  const day = String(parsed.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function isExternalLinkExpired(expiresAt?: string | null, nowMs = Date.now()): boolean {
  if (!expiresAt) return false;
  const parsedMs = Date.parse(expiresAt);
  if (Number.isNaN(parsedMs)) return false;
  return parsedMs < nowMs;
}

export interface ValidatedInviteBounds {
  maxUseCount?: number;
  expiresAt?: string;
  expiresInHours?: number;
  errorText?: string;
}

export function validateInviteExpiryAndMaxUses(
  rawDate: string,
  dateBadInput: boolean,
  rawMaxUses: string,
  usesBadInput: boolean,
  todayIso = formatLocalTodayIsoDate(),
  nowMs = Date.now()
): ValidatedInviteBounds {
  if (usesBadInput) {
    return { errorText: t("docspace.r12.inviteMaxUsesInvalidErr") };
  }
  const cleanUses = rawMaxUses.trim();
  let maxUseCount: number | undefined;
  if (cleanUses !== "") {
    const parsedUses = Number(cleanUses);
    if (!Number.isFinite(parsedUses) || !Number.isInteger(parsedUses) || parsedUses <= 0) {
      return { errorText: t("docspace.r12.inviteMaxUsesInvalidErr") };
    }
    maxUseCount = parsedUses;
  }
  if (dateBadInput) {
    return { errorText: t("docspace.r9.linkPastExpiryErr") };
  }
  const cleanDate = rawDate.trim();
  if (!cleanDate) {
    return { maxUseCount };
  }
  if (cleanDate < todayIso) {
    return { errorText: t("docspace.r9.linkPastExpiryErr") };
  }
  const expiresAt = convertLocalDateInputToEndOfDayIso(cleanDate);
  if (!expiresAt) {
    return { errorText: t("docspace.r9.linkPastExpiryErr") };
  }
  const diffHours = Math.max(1, Math.ceil((Date.parse(expiresAt) - nowMs) / 3600000));
  return { maxUseCount, expiresAt, expiresInHours: diffHours };
}

export function sanitizeCsvFormulaCell(raw: string): string {
  const val = String(raw ?? "");
  const strippedLeading = val.replace(/^[ \t\r\n"']+/, "");
  const isFormulaStart = /^[=+\-@\t\r]/.test(val) || /^[=+\-@\t\r]/.test(strippedLeading);
  return isFormulaStart ? `'${val}` : val;
}

export type UnifiedSecurityLogRow =
  | { kind: "audit"; timestampMs: number; createdAt: string; audit: AuditLogRow }
  | { kind: "login"; timestampMs: number; createdAt: string; login: LoginLogRow };

function parseLogTimestampMs(isoText: string): number {
  const parsed = Date.parse(isoText || "");
  return Number.isNaN(parsed) ? 0 : parsed;
}

export function mergeSecurityLogRowsDescending(
  auditRows: readonly AuditLogRow[],
  loginRows: readonly LoginLogRow[]
): UnifiedSecurityLogRow[] {
  const merged: UnifiedSecurityLogRow[] = [];
  for (const row of auditRows) {
    merged.push({ kind: "audit", timestampMs: parseLogTimestampMs(row.createdAt), createdAt: row.createdAt, audit: row });
  }
  for (const row of loginRows) {
    merged.push({ kind: "login", timestampMs: parseLogTimestampMs(row.createdAt), createdAt: row.createdAt, login: row });
  }
  merged.sort((left, right) => {
    if (right.timestampMs !== left.timestampMs) return right.timestampMs - left.timestampMs;
    return String(right.createdAt || "").localeCompare(String(left.createdAt || ""));
  });
  return merged;
}

export function exportAuditRowsToCsvText(
  auditRows: readonly AuditLogRow[],
  loginRows: readonly LoginLogRow[],
  timezoneName?: string
): string {
  const merged = mergeSecurityLogRowsDescending(auditRows, loginRows);
  const lines: string[] = ["Category,ID,ActorOrEmail,Action,ActionLabel,OutcomeOrType,ClientIP,CreatedAt"];
  for (const entry of merged) {
    const formattedTime = formatDateTimeInPortalTimezone(entry.createdAt, timezoneName) || entry.createdAt;
    if (entry.kind === "audit") {
      const row = entry.audit;
      const readableLabel = formatAuditActionLabel(row.action);
      lines.push(
        `audit,${row.id},${csvCell(row.actorName)},${csvCell(row.action)},${csvCell(readableLabel)},${csvCell(row.entryType)},${csvCell(row.clientIp)},${csvCell(formattedTime)}`
      );
    } else {
      const row = entry.login;
      const statusWord = row.isSuccess ? t("docspace.admin.statusOk") : t("docspace.admin.statusFail");
      const readableLabel = `${formatAuditActionLabel(row.action)} (${statusWord})`;
      lines.push(
        `login,${row.id},${csvCell(row.emailAttempted)},${csvCell(row.action)},${csvCell(readableLabel)},${row.isSuccess ? "success" : "failed"},${csvCell(row.clientIp)},${csvCell(formattedTime)}`
      );
    }
  }
  return lines.join("\n");
}

function csvCell(raw: string): string {
  const safeVal = sanitizeCsvFormulaCell(raw || "");
  const escaped = safeVal.replace(/"/g, '""');
  return `"${escaped}"`;
}

export function formatConnectionStatus(rawStatus: string): string {
  const normalized = (rawStatus || "untested").trim().toLowerCase();
  if (normalized === "ok" || normalized === "connected" || normalized === "ready") {
    return t("docspace.admin.connStatus_ok");
  }
  if (normalized === "error" || normalized === "failed" || normalized === "fail") {
    return t("docspace.admin.connStatus_error");
  }
  if (normalized === "untested" || normalized === "pending" || normalized === "") {
    return t("docspace.admin.connStatus_untested");
  }
  return rawStatus;
}

export function formatAuditActionLabel(rawAction: string): string {
  const cleanKey = (rawAction || "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "_");
  if (!cleanKey) return "-";
  const i18nKey = `docspace.admin.auditAct_${cleanKey}`;
  const translated = t(i18nKey);
  return translated !== i18nKey ? translated : rawAction;
}

export const adminApiHelper = {
  listPeople: (api: DocSpaceApiClient): Promise<UserProfile[]> => api.request("GET", "/api/v1/people"),
  createPerson: (
    api: DocSpaceApiClient,
    account: string,
    displayName: string,
    password: string,
    portalType: PortalUserType,
    optionalContact = ""
  ): Promise<UserProfile> => {
    const contact = optionalContact.trim();
    const email = contact.includes("@") ? contact : account.includes("@") ? account : "";
    const phone = /^1[3-9]\d{9}$/.test(contact) ? contact : "";
    return api.request("POST", "/api/v1/people", {
      account: account.trim(),
      email,
      phone,
      displayName,
      password,
      portalType
    });
  },
  upsertExternalLink: (
    api: DocSpaceApiClient,
    entryType: "folder" | "file",
    entryId: string,
    payload: UpsertExternalLinkPayload
  ): Promise<ExternalLinkRecord> =>
    api.request<ExternalLinkRecord>("PUT", `/api/v1/acl/${entryType}/${encodeURIComponent(entryId)}/links`, payload),
  createInviteLink: (
    api: DocSpaceApiClient,
    targetPortalType: PortalUserType,
    extraOptions?: CreateInviteLinkOptions
  ): Promise<{ token: string }> =>
    api.request("POST", "/api/v1/invitations/links", {
      targetPortalType,
      maxUseCount: extraOptions?.maxUseCount ?? 0,
      expiresInHours: extraOptions?.expiresInHours ?? 0,
      expiresAt: extraOptions?.expiresAt,
      presetGroupIds: extraOptions?.presetGroupIds ?? [],
      presetRoomIds: extraOptions?.presetRoomIds ?? [],
      presetRoomRole: extraOptions?.presetRoomRole ?? "read"
    }),
  shareGuestToken: (api: DocSpaceApiClient, guestId: string): Promise<{ shareToken: string }> =>
    api.request("POST", `/api/v1/people/guests/${encodeURIComponent(guestId)}/share-token`),
  approveSharedGuest: (api: DocSpaceApiClient, token: string): Promise<UserProfile> =>
    api.request("POST", "/api/v1/people/guests/approve-share", { token }),
  terminateMember: (api: DocSpaceApiClient, userId: string): Promise<UserProfile> =>
    api.request("POST", `/api/v1/people/${encodeURIComponent(userId)}/terminate`),
  restoreMember: (api: DocSpaceApiClient, userId: string): Promise<UserProfile> =>
    api.request("POST", `/api/v1/people/${encodeURIComponent(userId)}/restore`),
  checkReassign: (api: DocSpaceApiClient, userId: string): Promise<{ isReassignNeeded: boolean; ownedRoomsCount: number }> =>
    api.request("GET", `/api/v1/people/${encodeURIComponent(userId)}/reassign-check`),
  reassignData: (api: DocSpaceApiClient, userId: string, targetAdminUserId: string): Promise<{ reassignedRoomsCount: number }> =>
    api.request("POST", `/api/v1/people/${encodeURIComponent(userId)}/reassign`, { targetAdminUserId }),
  listGroups: (api: DocSpaceApiClient): Promise<GroupSummary[]> => api.request("GET", "/api/v1/groups"),
  createGroup: (api: DocSpaceApiClient, name: string): Promise<GroupSummary> =>
    api.request("POST", "/api/v1/groups", { name, description: "", managerId: "", memberIds: [] }),
  getGroupDetail: (api: DocSpaceApiClient, groupId: string): Promise<GroupSummary & { managerId?: string; members?: UserProfile[] }> =>
    api.request("GET", `/api/v1/groups/${encodeURIComponent(groupId)}`),
  updateGroup: (api: DocSpaceApiClient, groupId: string, name: string, description: string, managerId: string): Promise<GroupSummary> =>
    api.request("PATCH", `/api/v1/groups/${encodeURIComponent(groupId)}`, { name, description, managerId }),
  deleteGroup: (api: DocSpaceApiClient, groupId: string): Promise<void> =>
    api.request("DELETE", `/api/v1/groups/${encodeURIComponent(groupId)}`),
  addGroupMember: (api: DocSpaceApiClient, groupId: string, userId: string): Promise<GroupSummary> =>
    api.request("POST", `/api/v1/groups/${encodeURIComponent(groupId)}/members`, { memberIds: [userId] }),
  removeGroupMember: (api: DocSpaceApiClient, groupId: string, userId: string): Promise<void> =>
    api.request("DELETE", `/api/v1/groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(userId)}`),
  updateMyProfile: (api: DocSpaceApiClient, displayName: string, email: string, phone: string): Promise<UserProfile> =>
    api.request("PATCH", "/api/v1/auth/me", { displayName, email, phone }),
  adminUpdatePerson: (api: DocSpaceApiClient, userId: string, payload: AdminUpdatePersonPayload): Promise<UserProfile> =>
    api.request("PATCH", `/api/v1/people/${encodeURIComponent(userId)}`, payload),
  updateMemberRole: (api: DocSpaceApiClient, userId: string, portalType: PortalUserType): Promise<UserProfile> =>
    api.request("PATCH", `/api/v1/people/${encodeURIComponent(userId)}/role`, { portalType }),
  adminResetPassword: (api: DocSpaceApiClient, userId: string, newPassword: string): Promise<void> =>
    api.request("POST", `/api/v1/people/${encodeURIComponent(userId)}/reset-password`, { newPassword }),
  adminResetTfa: (api: DocSpaceApiClient, userId: string): Promise<void> =>
    api.request("POST", `/api/v1/people/${encodeURIComponent(userId)}/reset-tfa`)
};
