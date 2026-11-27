import { t } from "../i18n/core";
import { renderAccountsDirectoryPanel } from "./adminAccountsView";
import { runWithButtonBusy } from "./adminModals";
import {
  exportAuditRowsToCsvText,
  formatAuditActionLabel,
  formatDateTimeInPortalTimezone,
  mergeSecurityLogRowsDescending,
  sanitizeCsvFormulaCell,
  type AuditLogRow,
  type LoginLogRow,
  type PortalSettingsDto,
  type SessionDto,
  type UnifiedSecurityLogRow
} from "./adminTypesAndApi";

export { exportAuditRowsToCsvText, mergeSecurityLogRowsDescending, sanitizeCsvFormulaCell };
import { renderAiAndMcpSettingsSection } from "./aiAndMcpSettingsView";
import type { DocSpaceApiClient } from "./apiClient";
import { renderBackupAndRestoreSection, renderExternalStoragesSection } from "./backupAndStorageViews";
import { renderDeveloperToolsPanel } from "./devToolsViews";
import { renderAuthProvidersSection, renderDataImportSection } from "./enterpriseExtViews";
import { openConfirmDangerModal } from "./fileDialogs";
import { showDocSpaceToast } from "./floatingProgress";
import { openCreateMetadataTemplateModal } from "./inspectorMetaHistory";
import {
  buildAuditRetentionBar,
  buildPortalGovernanceCard,
  buildSmtpSettingsCard,
  buildStorageBreakdownCard,
  fetchPublicGovernance,
  getCachedPortalTimezone
} from "./portalGovernanceViews";
import { confirmAndOpenTotpReconfigure, openTotpSetupModal } from "./profileView";
import { triggerSafeBlobDownload } from "./safeBlobDownload";
import type { UserProfile } from "./types";
import { createEmptyStateGraphic } from "./uiIcons";
import { notifyPortalOrProfileUpdated, registerManagementPanelRenderer } from "./workspaceApp";

function bumpAdminStackRenderSeq(stack: HTMLElement): string {
  const prev = Number(stack.dataset.renderSeq ?? "0") || 0;
  const nextSeq = String(prev + 1);
  stack.dataset.renderSeq = nextSeq;
  return nextSeq;
}

function ensureManagementStack(container: HTMLElement): HTMLElement {
  const existing = container.querySelector<HTMLElement>(":scope > .ds-admin-stack");
  if (existing) return existing;
  const stack = document.createElement("div");
  stack.className = "ds-admin-stack";
  const loading = document.createElement("div");
  loading.className = "ds-stage-loading";
  loading.textContent = t("docspace.admin.loadingSectionHint");
  stack.appendChild(loading);
  container.replaceChildren(stack);
  return stack;
}

function replaceSettingsFragmentPreservingScroll(container: HTMLElement, fragment: DocumentFragment): void {
  const scrollHost = container.closest<HTMLElement>(".ds-entries-container") ?? container;
  const savedTop = scrollHost.scrollTop;
  container.replaceChildren(fragment);
  if (savedTop > 0) {
    scrollHost.scrollTop = savedTop;
  }
}

let isManagementSessionExpiredBound = false;
let latestSyncedAdminProfile: UserProfile | null = null;
let latestProfileUpdatedCallback: ((updated: UserProfile) => void) | undefined;

function handleManagementSessionExpired(): void {
  latestSyncedAdminProfile = null;
}

export function installDocSpaceManagementViews(onProfileUpdated?: (updated: UserProfile) => void): void {
  if (onProfileUpdated) {
    latestProfileUpdatedCallback = onProfileUpdated;
  }
  if (!isManagementSessionExpiredBound && typeof window !== "undefined") {
    isManagementSessionExpiredBound = true;
    window.addEventListener("docspace:session-expired", handleManagementSessionExpired);
  }
  registerManagementPanelRenderer(async (container, api, currentUser, section, subTab, onNavigateSubTab) => {
    const canReuseSynced =
      latestSyncedAdminProfile !== null &&
      latestSyncedAdminProfile.id === currentUser.id &&
      latestSyncedAdminProfile.portalType === currentUser.portalType;
    if (!canReuseSynced) latestSyncedAdminProfile = null;
    const effectiveUser = canReuseSynced && latestSyncedAdminProfile ? latestSyncedAdminProfile : currentUser;
    const stack = ensureManagementStack(container);
    if (section === "accounts") {
      await renderAccountsDirectoryPanel(stack, api, effectiveUser, subTab, "", (updated) => {
        latestSyncedAdminProfile = updated;
        latestProfileUpdatedCallback?.(updated);
        notifyPortalOrProfileUpdated();
      });
      return;
    }
    if (section === "settings") {
      await renderPortalSettingsPanel(stack, api, effectiveUser, subTab || "security");
      return;
    }
    await mountDevToolsPanelWithSeqGuard(stack, api, subTab || "overview", onNavigateSubTab, effectiveUser);
  });
}

async function mountDevToolsPanelWithSeqGuard(
  stack: HTMLElement,
  api: DocSpaceApiClient,
  subTab: string,
  onNavigateSubTab: (subTab: string) => void,
  currentUser: UserProfile
): Promise<void> {
  const seq = bumpAdminStackRenderSeq(stack);
  const paneSlot = document.createElement("div");
  paneSlot.className = "ds-admin-stack";
  await renderDeveloperToolsPanel(paneSlot, api, subTab, onNavigateSubTab, currentUser);
  if (stack.dataset.renderSeq !== seq) return;
  const frag = document.createDocumentFragment();
  frag.appendChild(paneSlot);
  replaceSettingsFragmentPreservingScroll(stack, frag);
}

export async function renderPortalSettingsPanel(
  container: HTMLElement,
  api: DocSpaceApiClient,
  currentUser: UserProfile,
  subTab: string
): Promise<void> {
  const seq = bumpAdminStackRenderSeq(container);
  const refresh = (): void => {
    void renderPortalSettingsPanel(container, api, currentUser, subTab);
  };
  try {
    const [settings, gov] = await Promise.all([
      api.request<PortalSettingsDto>("GET", "/api/v1/portal/settings"),
      fetchPublicGovernance()
    ]);
    if (container.dataset.renderSeq !== seq) return;
    const timezoneName = settings.timezoneName || gov.timezoneName || "Asia/Shanghai";
    const staging = document.createElement("div");
    await populateSettingsSubTabIntoStaging(staging, api, currentUser, settings, timezoneName, subTab, refresh);
    if (container.dataset.renderSeq !== seq) return;
    const frag = document.createDocumentFragment();
    while (staging.firstChild) {
      frag.appendChild(staging.firstChild);
    }
    replaceSettingsFragmentPreservingScroll(container, frag);
  } catch (loadErr: unknown) {
    if (container.dataset.renderSeq !== seq) return;
    renderSettingsErrorRecoveryCard(container, loadErr, refresh);
  }
}

function renderSettingsErrorRecoveryCard(container: HTMLElement, err: unknown, onRetry: () => void): void {
  const card = document.createElement("section");
  card.className = "ds-panel-section ds-empty-state ds-stage-error-state";
  const heading = Object.assign(document.createElement("h4"), {
    textContent: t("docspace.r10.settingsLoadFailedTitle")
  });
  const reason = err instanceof Error && err.message ? err.message : t("docspace.admin.operationFailed");
  const desc = Object.assign(document.createElement("p"), { textContent: reason });
  const actions = Object.assign(document.createElement("div"), { className: "ds-empty-actions" });
  const retryBtn = makeBtn(t("docspace.r10.reloadBtn"), "ds-btn-primary", onRetry);
  retryBtn.dataset.action = "reload-settings";
  actions.appendChild(retryBtn);
  card.append(createEmptyStateGraphic(), heading, desc, actions);
  container.replaceChildren(card);
}

async function populateSettingsSubTabIntoStaging(
  staging: HTMLElement,
  api: DocSpaceApiClient,
  currentUser: UserProfile,
  settings: PortalSettingsDto,
  timezoneName: string,
  subTab: string,
  refresh: () => void
): Promise<void> {
  if (subTab === "customization") {
    staging.appendChild(buildCustomizationSection(api, settings, refresh));
    staging.appendChild(await buildPortalGovernanceCard(api, refresh));
    staging.appendChild(await buildMetadataTemplateCreatorSection(api, refresh));
    return;
  }
  if (subTab === "storage") {
    staging.appendChild(buildStorageQuotaSummarySection(api, settings, refresh));
    staging.appendChild(await buildStorageBreakdownCard(api));
    return;
  }
  if (subTab === "integration") {
    await renderAiAndMcpSettingsSection(staging, api);
    await renderExternalStoragesSection(staging, api);
    await renderAuthProvidersSection(staging, api);
    staging.appendChild(await buildSmtpSettingsCard(api));
    return;
  }
  if (subTab === "backup") {
    await renderBackupAndRestoreSection(staging, api);
    await renderDataImportSection(staging, api);
    staging.appendChild(await buildAuditAndLoginLogsSection(api, timezoneName, refresh));
    return;
  }
  staging.appendChild(buildSecurityPolicySection(api, settings, refresh));
  staging.appendChild(await buildPersonalSessionsAndTotpSection(api, currentUser, timezoneName, refresh));
  staging.appendChild(await buildAuditAndLoginLogsSection(api, timezoneName, refresh));
}

function buildCustomizationSection(
  api: DocSpaceApiClient,
  settings: PortalSettingsDto,
  onMutated: () => void
): HTMLElement {
  const sec = document.createElement("section");
  sec.className = "ds-panel-section";
  const titleEl = Object.assign(document.createElement("h3"), { textContent: t("docspace.secondaryNav.settingsCustom") });
  const titleIn = makeTextField(t("docspace.auth.portalTitleLabel"), settings.portalTitle);
  const brandIn = makeTextField(t("docspace.devtools.brandNameLabel"), settings.brandName || "");
  const extChk = makeCheckboxRow(t("docspace.devtools.allowExternalShareLabel"), settings.allowExternalShare);
  const errEl = Object.assign(document.createElement("div"), { className: "ds-auth-error" });
  const saveBtn = makeBtn(t("docspace.actions.save"), "ds-btn-primary", () => {
    errEl.textContent = "";
    const cleanPortalTitle = titleIn.input.value.trim();
    if (!cleanPortalTitle) {
      const msg = t("docspace.r14.portalTitleRequiredErr");
      errEl.textContent = msg;
      showDocSpaceToast(msg, true);
      return;
    }
    runWithButtonBusy(saveBtn, async () => {
      await api.request("PATCH", "/api/v1/portal/settings", {
        portalTitle: cleanPortalTitle,
        brandName: brandIn.input.value.trim(),
        allowExternalShare: extChk.input.checked
      });
      if (typeof document !== "undefined") {
        document.title = cleanPortalTitle;
      }
      showDocSpaceToast(t("docspace.admin.settingsSavedToast"), false);
      notifyPortalOrProfileUpdated();
      onMutated();
    });
  });
  const grid = Object.assign(document.createElement("div"), { className: "ds-form-grid-2" });
  grid.append(titleIn.wrap, brandIn.wrap);
  sec.append(titleEl, grid, extChk.wrap, errEl, saveBtn);
  return sec;
}

export interface SecurityPolicyDraftInput {
  tfaMode: string;
  rawPasswordMinLen: string;
  passwordFlags: Record<string, boolean>;
  rawBruteMaxAttempts: string;
  rawBruteWindowSec: string;
  rawBruteBlockSec: string;
  rawSessionTtlHours: string;
  rawCspOrigins: string;
  rawIpWhitelistCidrs: string;
}

export interface SecurityPolicyValidatedPayload {
  tfaMode: string;
  passwordMinLen: number;
  passwordRequireUpper?: boolean;
  passwordRequireDigit?: boolean;
  passwordRequireSymbol?: boolean;
  bruteForceMaxAttempts: number;
  bruteForceWindowSec: number;
  bruteForceBlockSec: number;
  sessionTtlHours: number;
  cspAllowedOrigins: string[];
  ipWhitelistCidrs: string[];
}

function parseStrictBoundedInt(rawText: string, minVal: number, maxVal: number): number | null {
  const clean = rawText.trim();
  if (!/^\d+$/.test(clean)) return null;
  const parsed = Number(clean);
  if (!Number.isSafeInteger(parsed) || parsed < minVal || parsed > maxVal) return null;
  return parsed;
}

export function isValidIpv4Address(rawIp: string): boolean {
  const parts = rawIp.trim().split(".");
  if (parts.length !== 4) return false;
  for (const seg of parts) {
    if (!/^(?:0|[1-9]\d{0,2})$/.test(seg)) return false;
    const oct = Number(seg);
    if (oct < 0 || oct > 255) return false;
  }
  return true;
}

export function isValidIpv6Address(rawIp: string): boolean {
  const clean = rawIp.trim();
  if (!clean || clean.includes(":::") || /[^0-9a-fA-F:.]/.test(clean)) return false;
  const doubleColonParts = clean.split("::");
  if (doubleColonParts.length > 2) return false;
  const hasCompression = doubleColonParts.length === 2;
  const leftGroups = doubleColonParts[0] ? doubleColonParts[0].split(":") : [];
  const rightGroups = hasCompression && doubleColonParts[1] ? doubleColonParts[1].split(":") : [];
  if (rightGroups.length > 0 && rightGroups[rightGroups.length - 1]!.includes(".")) {
    const embeddedV4 = rightGroups.pop()!;
    if (!isValidIpv4Address(embeddedV4)) return false;
    return validateIpv6GroupSegments(leftGroups, rightGroups, hasCompression, 6);
  }
  if (!hasCompression && leftGroups.length > 0 && leftGroups[leftGroups.length - 1]!.includes(".")) {
    const embeddedV4 = leftGroups.pop()!;
    if (!isValidIpv4Address(embeddedV4)) return false;
    return validateIpv6GroupSegments(leftGroups, [], false, 6);
  }
  return validateIpv6GroupSegments(leftGroups, rightGroups, hasCompression, 8);
}

function validateIpv6GroupSegments(
  leftGroups: readonly string[],
  rightGroups: readonly string[],
  hasCompression: boolean,
  maxHextets: number
): boolean {
  const allGroups = [...leftGroups, ...rightGroups];
  for (const grp of allGroups) {
    if (!/^[0-9a-fA-F]{1,4}$/.test(grp)) return false;
  }
  return hasCompression ? allGroups.length < maxHextets : allGroups.length === maxHextets;
}

export function isValidIpOrCidrEntry(rawEntry: string): boolean {
  const clean = rawEntry.trim();
  if (!clean || /\s/.test(clean)) return false;
  const slashParts = clean.split("/");
  if (slashParts.length > 2) return false;
  const ipPart = slashParts[0]!;
  const maskPart = slashParts[1];
  if (isValidIpv4Address(ipPart)) {
    return maskPart === undefined || parseStrictBoundedInt(maskPart, 0, 32) !== null;
  }
  if (isValidIpv6Address(ipPart)) {
    return maskPart === undefined || parseStrictBoundedInt(maskPart, 0, 128) !== null;
  }
  return false;
}

function isValidDomainHostname(host: string): boolean {
  const lower = host.toLowerCase();
  if (!lower || lower.length > 253 || lower.includes("..")) return false;
  if (lower === "localhost" || isValidIpv4Address(lower)) return true;
  const labels = lower.split(".");
  if (labels.length < 2) return false;
  return labels.every((seg) => seg.length > 0 && seg.length <= 63 && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(seg));
}

export function isValidCspOriginPattern(rawOrigin: string): boolean {
  const clean = rawOrigin.trim();
  if (!clean || /\s/.test(clean) || clean.includes("?") || clean.includes("#")) return false;
  const wildcardMatch = /^(?:(https?):\/\/)?\*\.([^/:]+)(?::(\d+))?$/i.exec(clean);
  if (wildcardMatch) {
    const baseDomain = wildcardMatch[2] ?? "";
    const portPart = wildcardMatch[3];
    if (!isValidDomainHostname(baseDomain)) return false;
    return portPart === undefined || parseStrictBoundedInt(portPart, 1, 65535) !== null;
  }
  try {
    const parsed = new URL(clean);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    if (parsed.username || parsed.password) return false;
    if (parsed.pathname !== "/" || clean.endsWith("/")) return false;
    if (parsed.port && parseStrictBoundedInt(parsed.port, 1, 65535) === null) return false;
    return isValidDomainHostname(parsed.hostname) || parsed.hostname.startsWith("[");
  } catch (urlErr: unknown) {
    return urlErr instanceof Error ? false : false;
  }
}

function splitCommaOrLineItems(rawText: string): string[] {
  return rawText.split(/[,\r\n]+/).map((item) => item.trim()).filter(Boolean);
}

export function validateSecurityPolicyDraft(
  draft: SecurityPolicyDraftInput
): { payload?: SecurityPolicyValidatedPayload; errorText?: string } {
  const passwordMinLen = parseStrictBoundedInt(draft.rawPasswordMinLen, 6, 128);
  if (passwordMinLen === null) return { errorText: t("docspace.r16.securityPwdLenRangeErr") };
  const bruteForceMaxAttempts = parseStrictBoundedInt(draft.rawBruteMaxAttempts, 1, 100);
  if (bruteForceMaxAttempts === null) return { errorText: t("docspace.r16.securityBruteMaxRangeErr") };
  const bruteForceWindowSec = parseStrictBoundedInt(draft.rawBruteWindowSec, 1, 86400);
  const bruteForceBlockSec = parseStrictBoundedInt(draft.rawBruteBlockSec, 1, 86400);
  if (bruteForceWindowSec === null || bruteForceBlockSec === null) {
    return { errorText: t("docspace.r16.securityBruteSecRangeErr") };
  }
  const sessionTtlHours = parseStrictBoundedInt(draft.rawSessionTtlHours, 5, 43200);
  if (sessionTtlHours === null) return { errorText: t("docspace.r16.securitySessionTtlRangeErr") };
  const cspAllowedOrigins = splitCommaOrLineItems(draft.rawCspOrigins);
  for (const originItem of cspAllowedOrigins) {
    if (!isValidCspOriginPattern(originItem)) {
      return { errorText: t("docspace.r16.securityInvalidCspOriginErr", { origin: originItem }) };
    }
  }
  const ipWhitelistCidrs = splitCommaOrLineItems(draft.rawIpWhitelistCidrs);
  for (const cidrItem of ipWhitelistCidrs) {
    if (!isValidIpOrCidrEntry(cidrItem)) {
      return { errorText: t("docspace.r16.securityInvalidIpCidrErr", { cidr: cidrItem }) };
    }
  }
  return {
    payload: {
      tfaMode: draft.tfaMode,
      passwordMinLen,
      ...draft.passwordFlags,
      bruteForceMaxAttempts,
      bruteForceWindowSec,
      bruteForceBlockSec,
      sessionTtlHours,
      cspAllowedOrigins,
      ipWhitelistCidrs
    }
  };
}

export function buildSecurityPolicySection(
  api: DocSpaceApiClient,
  settings: PortalSettingsDto,
  onMutated: () => void
): HTMLElement {
  const sec = document.createElement("section");
  sec.className = "ds-panel-section";
  const h3 = Object.assign(document.createElement("h3"), { textContent: t("docspace.admin.settingsTitle") });
  const tfaField = buildTfaModeSelect(settings.tfaMode);
  const pwdLenIn = makeTextField(t("docspace.admin.passwordMinLenLabel"), String(settings.passwordMinLen ?? 8));
  const maxAttIn = makeTextField(t("docspace.devtools.bruteMaxAttemptsLabel"), String(settings.bruteForceMaxAttempts ?? 5));
  const winSecIn = makeTextField(t("docspace.devtools.bruteWindowSecLabel"), String(settings.bruteForceWindowSec ?? 60));
  const blkSecIn = makeTextField(t("docspace.devtools.bruteBlockSecLabel"), String(settings.bruteForceBlockSec ?? 60));
  const ttlIn = makeTextField(t("docspace.devtools.sessionTtlHoursLabel"), String(settings.sessionTtlHours ?? 168));
  const cspIn = makeTextField(t("docspace.admin.cspOriginsLabel"), (settings.cspAllowedOrigins ?? []).join(", "));
  const ipIn = makeTextField(t("docspace.admin.ipWhitelistLabel"), (settings.ipWhitelistCidrs ?? []).join(", "));
  const pwdFlags = buildPasswordComplexityChecks(settings);
  const errEl = Object.assign(document.createElement("div"), { className: "ds-auth-error" });
  const prevIpCidrs = (settings.ipWhitelistCidrs ?? []).map((item) => item.trim()).filter(Boolean);

  const saveBtn = makeBtn(t("docspace.actions.save"), "ds-btn-primary", () => {
    handleSecurityPolicySaveClick(api, saveBtn, errEl, prevIpCidrs, {
      tfaMode: tfaField.select.value,
      rawPasswordMinLen: pwdLenIn.input.value,
      passwordFlags: pwdFlags.readValues(),
      rawBruteMaxAttempts: maxAttIn.input.value,
      rawBruteWindowSec: winSecIn.input.value,
      rawBruteBlockSec: blkSecIn.input.value,
      rawSessionTtlHours: ttlIn.input.value,
      rawCspOrigins: cspIn.input.value,
      rawIpWhitelistCidrs: ipIn.input.value
    }, onMutated);
  });
  const grid = Object.assign(document.createElement("div"), { className: "ds-form-grid-2" });
  grid.append(tfaField.wrap, pwdLenIn.wrap, maxAttIn.wrap, winSecIn.wrap, blkSecIn.wrap, ttlIn.wrap, cspIn.wrap, ipIn.wrap);
  sec.append(h3, grid, pwdFlags.wrap, errEl, saveBtn);
  return sec;
}

function handleSecurityPolicySaveClick(
  api: DocSpaceApiClient,
  saveBtn: HTMLButtonElement,
  errEl: HTMLElement,
  prevIpCidrs: readonly string[],
  draft: SecurityPolicyDraftInput,
  onMutated: () => void
): void {
  errEl.textContent = "";
  const validated = validateSecurityPolicyDraft(draft);
  if (validated.errorText || !validated.payload) {
    const msg = validated.errorText || t("docspace.admin.operationFailed");
    errEl.textContent = msg;
    showDocSpaceToast(msg, true);
    return;
  }
  const finalPayload = validated.payload;
  const persistSettings = async (): Promise<void> => {
    await api.request("PATCH", "/api/v1/portal/settings", finalPayload);
    showDocSpaceToast(t("docspace.admin.settingsSavedToast"), false);
    onMutated();
  };
  if (prevIpCidrs.length === 0 && finalPayload.ipWhitelistCidrs.length > 0) {
    openConfirmDangerModal(
      t("docspace.r16.ipWhitelistConfirmTitle"),
      t("docspace.r16.ipWhitelistConfirmDesc", { cidrs: finalPayload.ipWhitelistCidrs.join(", ") }),
      t("docspace.r16.ipWhitelistConfirmBtn"),
      persistSettings
    );
    return;
  }
  runWithButtonBusy(saveBtn, persistSettings);
}

function buildPasswordComplexityChecks(settings: PortalSettingsDto): { wrap: HTMLElement; readValues: () => Record<string, boolean> } {
  const reqUpper = makeCheckboxRow(t("docspace.devtools.pwdReqUpperLabel"), Boolean(settings.passwordRequireUpper));
  const reqDigit = makeCheckboxRow(t("docspace.devtools.pwdReqDigitLabel"), Boolean(settings.passwordRequireDigit));
  const reqSymbol = makeCheckboxRow(t("docspace.devtools.pwdReqSymbolLabel"), Boolean(settings.passwordRequireSymbol));
  const wrap = Object.assign(document.createElement("div"), { className: "ds-toolbar-group" });
  wrap.style.flexWrap = "wrap";
  wrap.append(reqUpper.wrap, reqDigit.wrap, reqSymbol.wrap);
  return {
    wrap,
    readValues: () => ({
      passwordRequireUpper: reqUpper.input.checked,
      passwordRequireDigit: reqDigit.input.checked,
      passwordRequireSymbol: reqSymbol.input.checked
    })
  };
}

function buildTfaModeSelect(currentMode: string): { wrap: HTMLElement; select: HTMLSelectElement } {
  const wrap = Object.assign(document.createElement("label"), { className: "ds-field" });
  const label = Object.assign(document.createElement("span"), { textContent: t("docspace.profileView.tfaTitle") });
  const tfaSel = document.createElement("select");
  tfaSel.className = "ds-select";
  for (const mode of ["none", "totp"] as const) {
    const opt = document.createElement("option");
    opt.value = mode;
    opt.textContent = t(`docspace.devtools.tfaMode_${mode}`);
    opt.selected = currentMode === mode;
    tfaSel.appendChild(opt);
  }
  wrap.append(label, tfaSel);
  return { wrap, select: tfaSel };
}

function formatQuotaGbInput(bytesVal: number | undefined): string {
  if (bytesVal === undefined || bytesVal < 0) return "";
  return String(Math.round((bytesVal / (1024 * 1024 * 1024)) * 100) / 100);
}

export function parseStorageQuotaGbStrict(rawVal: string): { bytes?: number; errorText?: string } {
  const clean = rawVal.trim();
  if (clean === "") return { bytes: -2 };
  if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(clean)) {
    return { errorText: t("docspace.r16.storageQuotaInvalidErr") };
  }
  const gb = Number(clean);
  if (!Number.isFinite(gb) || gb < 0) {
    return { errorText: t("docspace.r16.storageQuotaInvalidErr") };
  }
  if (gb === 0) return { bytes: 0 };
  return { bytes: Math.round(gb * 1024 * 1024 * 1024) };
}

export function buildStorageQuotaSummarySection(
  api: DocSpaceApiClient,
  settings: PortalSettingsDto,
  onMutated: () => void
): HTMLElement {
  const sec = document.createElement("section");
  sec.className = "ds-panel-section";
  const h3 = Object.assign(document.createElement("h3"), { textContent: t("docspace.secondaryNav.settingsStorage") });
  const tenantIn = makeTextField(t("docspace.devtools.tenantQuotaGbLabel"), formatQuotaGbInput(settings.tenantQuotaBytes));
  tenantIn.input.placeholder = t("docspace.brand.storageUnlimited");
  const roomIn = makeTextField(t("docspace.devtools.defaultRoomQuotaGbLabel"), formatQuotaGbInput(settings.defaultRoomQuotaBytes));
  roomIn.input.placeholder = t("docspace.brand.storageUnlimited");
  const userIn = makeTextField(t("docspace.devtools.defaultUserQuotaGbLabel"), formatQuotaGbInput(settings.defaultUserQuotaBytes));
  userIn.input.placeholder = t("docspace.brand.storageUnlimited");
  const seatsIn = makeTextField(t("docspace.devtools.maxPaidSeatsLabel"), String(settings.maxPaidSeats || 50));
  const errEl = Object.assign(document.createElement("div"), { className: "ds-auth-error" });
  const saveBtn = makeBtn(t("docspace.actions.save"), "ds-btn-primary", () => {
    submitStorageQuotaSettings(
      api,
      saveBtn,
      errEl,
      tenantIn.input.value,
      roomIn.input.value,
      userIn.input.value,
      seatsIn.input.value,
      onMutated
    );
  });
  const grid = Object.assign(document.createElement("div"), { className: "ds-form-grid-2" });
  grid.append(tenantIn.wrap, roomIn.wrap, userIn.wrap, seatsIn.wrap);
  sec.append(h3, grid, errEl, saveBtn);
  return sec;
}

export const buildStorageQuotaSection = buildStorageQuotaSummarySection;

function submitStorageQuotaSettings(
  api: DocSpaceApiClient,
  saveBtn: HTMLButtonElement,
  errEl: HTMLElement,
  rawTenantGb: string,
  rawRoomGb: string,
  rawUserGb: string,
  rawMaxSeats: string,
  onMutated: () => void
): void {
  errEl.textContent = "";
  const tenantQuota = parseStorageQuotaGbStrict(rawTenantGb);
  const roomQuota = parseStorageQuotaGbStrict(rawRoomGb);
  const userQuota = parseStorageQuotaGbStrict(rawUserGb);
  const quotaErr = tenantQuota.errorText || roomQuota.errorText || userQuota.errorText;
  if (quotaErr || tenantQuota.bytes === undefined || roomQuota.bytes === undefined || userQuota.bytes === undefined) {
    const msg = quotaErr || t("docspace.r16.storageQuotaInvalidErr");
    errEl.textContent = msg;
    showDocSpaceToast(msg, true);
    return;
  }
  const cleanSeats = rawMaxSeats.trim();
  const parsedSeats = Number(cleanSeats);
  if (!/^[1-9]\d*$/.test(cleanSeats) || !Number.isSafeInteger(parsedSeats) || parsedSeats < 1) {
    const seatsErr = t("docspace.r16.maxPaidSeatsInvalidErr");
    errEl.textContent = seatsErr;
    showDocSpaceToast(seatsErr, true);
    return;
  }
  runWithButtonBusy(saveBtn, async () => {
    await api.request("PATCH", "/api/v1/portal/settings", {
      tenantQuotaBytes: tenantQuota.bytes,
      defaultRoomQuotaBytes: roomQuota.bytes,
      defaultUserQuotaBytes: userQuota.bytes,
      maxPaidSeats: parsedSeats
    });
    showDocSpaceToast(t("docspace.admin.settingsSavedToast"), false);
    onMutated();
  });
}

async function buildPersonalSessionsAndTotpSection(
  api: DocSpaceApiClient,
  fallbackUser: UserProfile,
  timezoneName: string,
  onMutated: () => void
): Promise<HTMLElement> {
  const sec = document.createElement("section");
  sec.className = "ds-panel-section";
  const [rawSessions, freshMe] = await Promise.all([
    api.request<SessionDto[]>("GET", "/api/v1/security/sessions").catch(() => []),
    api.request<UserProfile>("GET", "/api/v1/auth/me").catch(() => fallbackUser)
  ]);
  const sessions = Array.isArray(rawSessions) ? rawSessions : [];
  const head = buildMySecurityHeader(api, freshMe, sessions.length, () => {
    notifyPortalOrProfileUpdated();
    onMutated();
  });
  const list = document.createElement("div");
  list.className = "ds-list-stack";
  for (const sess of sessions) {
    const row = document.createElement("div");
    row.className = "ds-kv-row";
    const seen = formatDateTimeInPortalTimezone(sess.lastSeenAt, timezoneName);
    const labelText = `${sess.clientIp} · ${sess.userAgent || "-"} · ${sess.isCurrent ? t("docspace.profileView.currentSessionTag") : sess.id.slice(0, 8)}${seen ? ` (${seen})` : ""}`;
    const span = Object.assign(document.createElement("span"), { textContent: labelText, title: labelText });
    row.appendChild(span);
    list.appendChild(row);
  }
  sec.append(head, list);
  if (freshMe.isTotpEnabled) {
    sec.appendChild(Object.assign(document.createElement("div"), {
      className: "ds-acl-sub",
      textContent: t("docspace.admin.manageTotpInProfileHint")
    }));
  }
  return sec;
}

function buildMySecurityHeader(
  api: DocSpaceApiClient,
  user: UserProfile,
  sessionCount: number,
  onMutated: () => void
): HTMLElement {
  const head = document.createElement("div");
  head.className = "ds-section-card-head";
  const titleWrap = Object.assign(document.createElement("div"), { className: "ds-toolbar-group" });
  const h4 = Object.assign(document.createElement("h4"), { textContent: `${t("docspace.admin.mySecurityTitle")} (${sessionCount})` });
  titleWrap.appendChild(h4);
  if (user.isTotpEnabled) {
    titleWrap.appendChild(Object.assign(document.createElement("span"), {
      className: "ds-status-dot is-ok",
      textContent: t("docspace.admin.totpEnabledBadge")
    }));
  }
  const bar = document.createElement("div");
  bar.className = "ds-toolbar-group";
  if (user.isTotpEnabled) {
    bar.appendChild(makeBtn(t("docspace.admin.reconfigureTotpBtn"), "ds-btn-secondary", () => {
      confirmAndOpenTotpReconfigure(api, onMutated);
    }));
  } else {
    const totpBtn = makeBtn(t("docspace.admin.setupTotpBtn"), "ds-btn-secondary", () => {
      runWithButtonBusy(totpBtn, () => openTotpSetupModal(api, onMutated));
    });
    bar.appendChild(totpBtn);
  }
  const kickBtn = makeBtn(t("docspace.admin.revokeOthersBtn"), "ds-btn-danger", () => {
    runWithButtonBusy(kickBtn, async () => {
      await api.request("POST", "/api/v1/security/sessions/revoke-others");
      showDocSpaceToast(t("docspace.admin.actionDoneToast"), false);
      onMutated();
    });
  });
  kickBtn.disabled = sessionCount <= 1;
  if (sessionCount <= 1) {
    kickBtn.title = t("docspace.r13.singleSessionRevokeDisabledTip");
  }
  bar.appendChild(kickBtn);
  head.append(titleWrap, bar);
  return head;
}

async function buildMetadataTemplateCreatorSection(api: DocSpaceApiClient, onMutated: () => void): Promise<HTMLElement> {
  const sec = document.createElement("section");
  sec.className = "ds-panel-section";
  const rawTemplates = await api.listMetadataTemplates().catch(() => []);
  const templates = Array.isArray(rawTemplates) ? rawTemplates : [];
  const head = document.createElement("div");
  head.className = "ds-section-card-head";
  const h4 = Object.assign(document.createElement("h4"), { textContent: `${t("docspace.admin.metadataDesignerTitle")} (${templates.length})` });
  const btn = makeBtn(`+ ${t("docspace.admin.createMetadataTplBtn")}`, "ds-btn-primary", () => {
    openCreateMetadataTemplateModal(api, onMutated);
  });
  head.append(h4, btn);
  sec.appendChild(head);

  if (templates.length === 0) {
    sec.appendChild(Object.assign(document.createElement("div"), {
      className: "ds-section-empty-box",
      textContent: t("docspace.admin.emptyMetadataTemplates")
    }));
    return sec;
  }
  const list = Object.assign(document.createElement("div"), { className: "ds-list-stack" });
  for (const tpl of templates) {
    list.appendChild(buildMetadataTemplateRow(api, tpl, onMutated));
  }
  sec.appendChild(list);
  return sec;
}

function buildMetadataTemplateRow(
  api: DocSpaceApiClient,
  tpl: { id: string; name: string; fields: ReadonlyArray<{ name: string; fieldType: string }> },
  onMutated: () => void
): HTMLElement {
  const row = Object.assign(document.createElement("div"), { className: "ds-kv-row" });
  const fieldDesc = tpl.fields.map((fld) => `${fld.name}: ${t(`docspace.admin.metaFieldType_${fld.fieldType}`)}`).join(", ");
  const infoText = `${tpl.name} (${fieldDesc})`;
  const info = Object.assign(document.createElement("span"), { textContent: infoText, title: infoText });
  const delBtn = makeBtn(t("docspace.contextMenu.delete"), "ds-btn-danger", () => {
    openConfirmDangerModal(
      t("docspace.contextMenu.delete"),
      t("docspace.actions.purgeConfirmDesc", { name: tpl.name }),
      t("docspace.contextMenu.delete"),
      async () => {
        await api.request("DELETE", `/api/v1/metadata/templates/${encodeURIComponent(tpl.id)}`);
        showDocSpaceToast(t("docspace.admin.actionDoneToast"), false);
        onMutated();
      }
    );
  });
  row.append(info, delBtn);
  return row;
}

export type AuditCategoryFilter = "all" | "audit" | "login" | "login_success" | "login_failed";
export const AUDIT_LOG_PAGE_SIZE = 50;

export interface AuditFilterExtraOptions {
  startDate?: string;
  endDate?: string;
  timezoneName?: string;
}

export function isAuditDateRangeInverted(startDate?: string, endDate?: string): boolean {
  const cleanStart = (startDate ?? "").trim();
  const cleanEnd = (endDate ?? "").trim();
  return Boolean(cleanStart && cleanEnd && cleanStart > cleanEnd);
}

export async function buildAuditAndLoginLogsSection(
  api: DocSpaceApiClient,
  timezoneName: string,
  onRefresh: () => void
): Promise<HTMLElement> {
  const sec = document.createElement("section");
  sec.className = "ds-panel-section";
  const [rawAuditRows, rawLoginRows, retentionRow] = await Promise.all([
    api.request<AuditLogRow[]>("GET", "/api/v1/portal/audit-events").catch(() => []),
    api.request<LoginLogRow[]>("GET", "/api/v1/portal/login-events").catch(() => []),
    buildAuditRetentionBar(api, onRefresh)
  ]);
  const auditRows = Array.isArray(rawAuditRows) ? rawAuditRows : [];
  const loginRows = Array.isArray(rawLoginRows) ? rawLoginRows : [];
  const totalCount = auditRows.length + loginRows.length;
  const controls = buildAuditFilterControls();
  const h4 = Object.assign(document.createElement("h4"), {
    textContent: `${t("docspace.admin.auditEventsTitle")} (${totalCount})`
  });
  const listSlot = Object.assign(document.createElement("div"), { className: "ds-list-stack" });
  const pageState = { visibleLimit: AUDIT_LOG_PAGE_SIZE };
  const exportBtn = makeBtn(t("docspace.admin.auditExportCsvBtn"), "ds-btn-secondary", () => {
    const crit = controls.readCriteria(timezoneName);
    if (isAuditDateRangeInverted(crit.startDate, crit.endDate)) return;
    downloadAuditCsv(auditRows, loginRows, crit.query, crit.category, crit);
  });

  const renderFiltered = (resetPage: boolean): void => {
    if (resetPage) pageState.visibleLimit = AUDIT_LOG_PAGE_SIZE;
    const crit = controls.readCriteria(timezoneName);
    exportBtn.disabled = isAuditDateRangeInverted(crit.startDate, crit.endDate);
    const matchedCount = renderAuditLogList(listSlot, auditRows, loginRows, crit, pageState, () => {
      pageState.visibleLimit += AUDIT_LOG_PAGE_SIZE;
      renderFiltered(false);
    });
    h4.textContent = matchedCount === totalCount && !controls.hasActiveCriteria()
      ? `${t("docspace.admin.auditEventsTitle")} (${totalCount})`
      : `${t("docspace.admin.auditEventsTitle")} (${matchedCount} / ${totalCount})`;
  };
  controls.bindOnChange(() => renderFiltered(true));
  renderFiltered(true);

  controls.bar.appendChild(exportBtn);
  const head = Object.assign(document.createElement("div"), { className: "ds-section-card-head" });
  head.append(h4, controls.bar);
  sec.append(head, retentionRow, listSlot);
  return sec;
}

function syncAuditDateInputBounds(startDateIn: HTMLInputElement, endDateIn: HTMLInputElement): void {
  const cleanStart = startDateIn.value.trim();
  const cleanEnd = endDateIn.value.trim();
  endDateIn.min = cleanStart;
  startDateIn.max = cleanEnd;
  if (!cleanStart) endDateIn.removeAttribute("min");
  if (!cleanEnd) startDateIn.removeAttribute("max");
}

function buildAuditFilterControls(): {
  bar: HTMLElement;
  readCriteria: (timezoneName: string) => { query: string; category: AuditCategoryFilter; startDate: string; endDate: string; timezoneName: string };
  hasActiveCriteria: () => boolean;
  bindOnChange: (handler: () => void) => void;
} {
  const typeSel = buildAuditTypeFilterSelect();
  const startDateIn = buildAuditDateInput(t("docspace.r16.auditStartDateAria"), "start");
  const endDateIn = buildAuditDateInput(t("docspace.r16.auditEndDateAria"), "end");
  const filterIn = document.createElement("input");
  filterIn.className = "ds-input ds-search-compact";
  filterIn.placeholder = t("docspace.devtools.auditFilterPlaceholder");
  const bar = Object.assign(document.createElement("div"), { className: "ds-toolbar-group" });
  bar.append(typeSel, startDateIn, endDateIn, filterIn);
  return {
    bar,
    readCriteria: (timezoneName: string) => ({
      query: filterIn.value,
      category: typeSel.value as AuditCategoryFilter,
      startDate: startDateIn.value.trim(),
      endDate: endDateIn.value.trim(),
      timezoneName
    }),
    hasActiveCriteria: () =>
      typeSel.value !== "all" || Boolean(filterIn.value.trim()) || Boolean(startDateIn.value.trim()) || Boolean(endDateIn.value.trim()),
    bindOnChange: (handler: () => void) => {
      const onDateUpdated = (): void => {
        syncAuditDateInputBounds(startDateIn, endDateIn);
        handler();
      };
      typeSel.addEventListener("change", handler);
      startDateIn.addEventListener("change", onDateUpdated);
      startDateIn.addEventListener("input", onDateUpdated);
      endDateIn.addEventListener("change", onDateUpdated);
      endDateIn.addEventListener("input", onDateUpdated);
      filterIn.addEventListener("input", handler);
    }
  };
}

function buildAuditDateInput(ariaLabel: string, boundRole: "start" | "end"): HTMLInputElement {
  const dateIn = document.createElement("input");
  dateIn.type = "date";
  dateIn.className = "ds-input";
  dateIn.style.width = "auto";
  dateIn.title = ariaLabel;
  dateIn.setAttribute("aria-label", ariaLabel);
  dateIn.dataset.auditDateBound = boundRole;
  return dateIn;
}

function buildAuditTypeFilterSelect(): HTMLSelectElement {
  const sel = document.createElement("select");
  sel.className = "ds-select";
  sel.style.width = "auto";
  const items: Array<{ val: AuditCategoryFilter; label: string }> = [
    { val: "all", label: t("docspace.admin.auditTypeAll") },
    { val: "audit", label: t("docspace.admin.auditEventsTitle") },
    { val: "login_success", label: t("docspace.r16.auditFilterLoginSuccess") },
    { val: "login_failed", label: t("docspace.r16.auditFilterLoginFailed") },
    { val: "login", label: t("docspace.admin.loginEventsTitle") }
  ];
  for (const item of items) {
    sel.appendChild(Object.assign(document.createElement("option"), { value: item.val, textContent: item.label }));
  }
  return sel;
}

function resolveLogDateIsoInTimezone(createdAt: string, timezoneName?: string): string {
  const formatted = formatDateTimeInPortalTimezone(createdAt, timezoneName);
  if (formatted && /^\d{4}-\d{2}-\d{2}/.test(formatted)) {
    return formatted.slice(0, 10);
  }
  return (createdAt || "").slice(0, 10);
}

function isLogWithinDateBounds(createdAt: string, extra?: AuditFilterExtraOptions): boolean {
  const startIso = extra?.startDate?.trim() ?? "";
  const endIso = extra?.endDate?.trim() ?? "";
  if (!startIso && !endIso) return true;
  const rowDateIso = resolveLogDateIsoInTimezone(createdAt, extra?.timezoneName);
  if (!rowDateIso) return false;
  if (startIso && rowDateIso < startIso) return false;
  if (endIso && rowDateIso > endIso) return false;
  return true;
}

export function filterAuditAndLoginData(
  auditRows: readonly AuditLogRow[],
  loginRows: readonly LoginLogRow[],
  rawQuery: string,
  category: AuditCategoryFilter,
  extra?: AuditFilterExtraOptions
): { audits: AuditLogRow[]; logins: LoginLogRow[] } {
  if (isAuditDateRangeInverted(extra?.startDate, extra?.endDate)) {
    return { audits: [], logins: [] };
  }
  const queryLower = rawQuery.trim().toLowerCase();
  const includeAudits = category === "all" || category === "audit";
  const includeLogins = category !== "audit";
  const audits = !includeAudits
    ? []
    : auditRows.filter((row) => {
        if (!isLogWithinDateBounds(row.createdAt, extra)) return false;
        if (!queryLower) return true;
        const searchable = `${row.action} ${formatAuditActionLabel(row.action)} ${row.entryType} ${row.actorName} ${row.clientIp} audit 审计 操作审计`.toLowerCase();
        return searchable.includes(queryLower);
      });
  const logins = !includeLogins
    ? []
    : loginRows.filter((row) => {
        if (category === "login_success" && !row.isSuccess) return false;
        if (category === "login_failed" && row.isSuccess) return false;
        if (!isLogWithinDateBounds(row.createdAt, extra)) return false;
        if (!queryLower) return true;
        const statusTokens = row.isSuccess
          ? "login success succeeded ok 登录 登录成功 成功"
          : "login failed fail failure error 登录 登录失败 失败";
        const searchable = `${row.emailAttempted} ${row.action} ${formatAuditActionLabel(row.action)} ${row.clientIp} ${statusTokens}`.toLowerCase();
        return searchable.includes(queryLower);
      });
  return { audits, logins };
}

function renderAuditLogList(
  listSlot: HTMLElement,
  auditRows: readonly AuditLogRow[],
  loginRows: readonly LoginLogRow[],
  criteria: { query: string; category: AuditCategoryFilter; startDate: string; endDate: string; timezoneName: string },
  pageState: { visibleLimit: number },
  onLoadMore: () => void
): number {
  if (isAuditDateRangeInverted(criteria.startDate, criteria.endDate)) {
    const invertedBox = Object.assign(document.createElement("div"), {
      className: "ds-section-empty-box ds-auth-error",
      textContent: t("docspace.r17.auditDateRangeInvertedErr")
    });
    invertedBox.dataset.auditDateInverted = "1";
    listSlot.replaceChildren(invertedBox);
    return 0;
  }
  const { audits, logins } = filterAuditAndLoginData(auditRows, loginRows, criteria.query, criteria.category, criteria);
  const merged = mergeSecurityLogRowsDescending(audits, logins);
  if (merged.length === 0) {
    listSlot.replaceChildren(Object.assign(document.createElement("div"), {
      className: "ds-section-empty-box",
      textContent: t("docspace.admin.emptyAuditLogs")
    }));
    return 0;
  }
  const frag = document.createDocumentFragment();
  frag.appendChild(buildAuditTableHeader());
  const visibleSlice = merged.slice(0, pageState.visibleLimit);
  for (const item of visibleSlice) {
    frag.appendChild(buildMergedSecurityLogRowEl(item, criteria.timezoneName));
  }
  if (merged.length > pageState.visibleLimit) {
    const remaining = merged.length - pageState.visibleLimit;
    const nextBatch = Math.min(AUDIT_LOG_PAGE_SIZE, remaining);
    const moreBtn = makeBtn(t("docspace.r16.loadMoreAuditBtn", { count: nextBatch, remaining }), "ds-btn-secondary", onLoadMore);
    moreBtn.dataset.action = "load-more-audit";
    frag.appendChild(moreBtn);
  }
  listSlot.replaceChildren(frag);
  return merged.length;
}

function buildMergedSecurityLogRowEl(item: UnifiedSecurityLogRow, timezoneName: string): HTMLElement {
  if (item.kind === "audit") {
    const row = item.audit;
    return buildAuditLogTableRow(
      t("docspace.admin.auditTag"),
      formatAuditActionLabel(row.action),
      row.actorName,
      row.clientIp,
      row.createdAt,
      timezoneName
    );
  }
  const row = item.login;
  const statusLabel = row.isSuccess ? t("docspace.admin.statusOk") : t("docspace.admin.statusFail");
  const actionText = `${formatAuditActionLabel(row.action)} (${statusLabel})`;
  return buildAuditLogTableRow(t("docspace.admin.loginTag"), actionText, row.emailAttempted, row.clientIp, row.createdAt, timezoneName);
}

function buildAuditTableHeader(): HTMLElement {
  const head = document.createElement("div");
  head.className = "ds-audit-table-head";
  for (const key of ["auditColCategory", "auditColAction", "auditColActor", "auditColIp", "auditColTime"]) {
    head.appendChild(Object.assign(document.createElement("span"), { textContent: t(`docspace.admin.${key}`) }));
  }
  return head;
}

function buildAuditLogTableRow(
  tag: string,
  actionLabel: string,
  actor: string,
  ip: string,
  createdAt: string,
  timezoneName: string
): HTMLElement {
  const row = document.createElement("div");
  row.className = "ds-audit-table-row";
  const badge = Object.assign(document.createElement("span"), { className: "ds-role-pill", textContent: tag });
  const badgeCell = document.createElement("span");
  badgeCell.appendChild(badge);
  row.append(
    badgeCell,
    Object.assign(document.createElement("span"), { textContent: actionLabel, title: actionLabel }),
    Object.assign(document.createElement("span"), { textContent: actor || "-", title: actor || "-" }),
    Object.assign(document.createElement("span"), { className: "ds-time-col", textContent: ip || "-" }),
    Object.assign(document.createElement("span"), { className: "ds-time-col", textContent: formatDateTimeInPortalTimezone(createdAt, timezoneName) || "-" })
  );
  return row;
}

export function buildAuditCsvWithUtf8Bom(
  auditRows: readonly AuditLogRow[],
  loginRows: readonly LoginLogRow[],
  rawQuery = "",
  category: AuditCategoryFilter = "all",
  extra?: AuditFilterExtraOptions
): string {
  const effectiveTz = extra?.timezoneName?.trim() || getCachedPortalTimezone();
  const { audits, logins } = filterAuditAndLoginData(auditRows, loginRows, rawQuery, category, {
    ...extra,
    timezoneName: effectiveTz
  });
  const body = exportAuditRowsToCsvText(audits, logins, effectiveTz);
  return body.startsWith("\uFEFF") ? body : `\uFEFF${body}`;
}

function downloadAuditCsv(
  auditRows: readonly AuditLogRow[],
  loginRows: readonly LoginLogRow[],
  rawQuery = "",
  category: AuditCategoryFilter = "all",
  extra?: AuditFilterExtraOptions
): void {
  const csv = buildAuditCsvWithUtf8Bom(auditRows, loginRows, rawQuery, category, extra);
  if (typeof Blob !== "undefined" && typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    triggerSafeBlobDownload(blob, "docspace_audit_report.csv");
  }
}

function makeTextField(labelText: string, value: string): { wrap: HTMLElement; input: HTMLInputElement } {
  const wrap = document.createElement("label");
  wrap.className = "ds-field";
  const span = document.createElement("span");
  span.textContent = labelText;
  const input = document.createElement("input");
  input.className = "ds-input";
  input.value = value;
  wrap.append(span, input);
  return { wrap, input };
}

function makeCheckboxRow(labelText: string, checked: boolean): { wrap: HTMLElement; input: HTMLInputElement } {
  const wrap = document.createElement("label");
  wrap.className = "ds-checkbox-row";
  const input = document.createElement("input");
  input.type = "checkbox";
  input.checked = checked;
  const span = document.createElement("span");
  span.textContent = labelText;
  wrap.append(input, span);
  return { wrap, input };
}

function makeBtn(label: string, variant: string, onClick: () => void): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = `ds-btn ${variant}`;
  btn.textContent = label;
  btn.addEventListener("click", onClick);
  return btn;
}
