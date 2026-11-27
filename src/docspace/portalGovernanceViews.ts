import { t } from "../i18n/core";
import { openReadonlyCopyModal, runWithButtonBusy } from "./adminModals";
import { formatConnectionStatus } from "./adminTypesAndApi";
import type { DocSpaceApiClient } from "./apiClient";
import { notifyRequestError, showDocSpaceToast } from "./floatingProgress";
import { cropSquareImageFileToDataUrl } from "./profileView";
import { notifyPortalOrProfileUpdated } from "./workspaceApp";

export interface PublicGovernanceBannerDto {
  logoUrl: string;
  timezoneName: string;
  adminMessage: string;
  aiServicesEnabled: boolean;
  limitDevtoolsToAdmins: boolean;
  allowExternalShare?: boolean;
  allowMemberInvitations?: boolean;
  trustedMailDomains: string[];
  auditRetentionDays: number;
}

export interface PortalGovernanceDto extends PublicGovernanceBannerDto {
  allowMemberInvitations: boolean;
}

export interface PortalGovernanceFlags {
  allowExternalShare: boolean;
  allowMemberInvitations: boolean;
  aiServicesEnabled: boolean;
  limitDevtoolsToAdmins: boolean;
}

interface StorageUsageBreakdownDto {
  rooms: Array<{ name: string; usedBytes: number }>;
  users: Array<{ name: string; usedBytes: number }>;
}

interface SmtpSettingsDto {
  host: string;
  port: number;
  username: string;
  password?: string;
  fromEmail: string;
  useTls: boolean;
}

let cachedPortalTimezone = "Asia/Shanghai";
let cachedGovernanceFlags: PortalGovernanceFlags = {
  allowExternalShare: true,
  allowMemberInvitations: true,
  aiServicesEnabled: true,
  limitDevtoolsToAdmins: false
};

export function getCachedPortalTimezone(): string {
  return cachedPortalTimezone;
}

export function getCachedPortalGovernanceFlags(): PortalGovernanceFlags {
  return { ...cachedGovernanceFlags };
}

export function resetCachedPortalGovernanceState(): void {
  cachedPortalTimezone = "Asia/Shanghai";
  cachedGovernanceFlags = {
    allowExternalShare: true,
    allowMemberInvitations: true,
    aiServicesEnabled: true,
    limitDevtoolsToAdmins: false
  };
}

function syncCachedGovernanceState(gov: PublicGovernanceBannerDto): void {
  if (gov.timezoneName?.trim()) {
    cachedPortalTimezone = gov.timezoneName.trim();
  }
  cachedGovernanceFlags = {
    allowExternalShare: gov.allowExternalShare !== false,
    allowMemberInvitations: gov.allowMemberInvitations !== false,
    aiServicesEnabled: gov.aiServicesEnabled !== false,
    limitDevtoolsToAdmins: Boolean(gov.limitDevtoolsToAdmins)
  };
}

export async function fetchPublicGovernance(): Promise<PortalGovernanceDto> {
  const fallback: PortalGovernanceDto = {
    logoUrl: "",
    timezoneName: cachedPortalTimezone || "Asia/Shanghai",
    adminMessage: "",
    aiServicesEnabled: cachedGovernanceFlags.aiServicesEnabled,
    limitDevtoolsToAdmins: cachedGovernanceFlags.limitDevtoolsToAdmins,
    allowExternalShare: cachedGovernanceFlags.allowExternalShare,
    allowMemberInvitations: cachedGovernanceFlags.allowMemberInvitations,
    trustedMailDomains: [],
    auditRetentionDays: 90
  };
  try {
    const resp = await fetch("/api/v1/portal/public-banner");
    if (!resp.ok) return fallback;
    const json = (await resp.json()) as { data?: Partial<PortalGovernanceDto> };
    const merged: PortalGovernanceDto = json.data
      ? {
          ...fallback,
          ...json.data,
          allowExternalShare: json.data.allowExternalShare !== false,
          allowMemberInvitations: json.data.allowMemberInvitations !== false
        }
      : fallback;
    syncCachedGovernanceState(merged);
    return merged;
  } catch (err: unknown) {
    if (!err) return fallback;
    return fallback;
  }
}

export async function buildPortalGovernanceCard(api: DocSpaceApiClient, onSaved: () => void): Promise<HTMLElement> {
  const sec = document.createElement("section");
  sec.className = "ds-panel-section";
  const gov = await fetchPublicGovernance();
  const h3 = Object.assign(document.createElement("h3"), { textContent: t("docspace.admin.governanceTitle") });
  const tzIn = makeField(t("docspace.admin.timezoneLabel"), gov.timezoneName || "Asia/Shanghai");
  const logoIn = makeField(t("docspace.admin.brandLogoUrlLabel"), gov.logoUrl || "");
  const bannerIn = makeField(t("docspace.admin.adminBannerMsgLabel"), gov.adminMessage || "");
  const domainsIn = makeField(t("docspace.admin.trustedMailDomainsLabel"), (gov.trustedMailDomains ?? []).join(", "));
  const grid = Object.assign(document.createElement("div"), { className: "ds-form-grid-2" });
  grid.append(tzIn.wrap, logoIn.wrap, bannerIn.wrap, domainsIn.wrap);
  const logoPickerBar = buildBrandLogoUploadRow(logoIn.input);

  const aiChk = makeToggle(t("docspace.admin.enableAiServicesSwitch"), gov.aiServicesEnabled !== false);
  const devChk = makeToggle(t("docspace.admin.limitDevToolsSwitch"), Boolean(gov.limitDevtoolsToAdmins));
  const invChk = makeToggle(t("docspace.admin.allowInvitesSwitch"), gov.allowMemberInvitations !== false);
  const switches = Object.assign(document.createElement("div"), { className: "ds-toolbar-group" });
  switches.style.flexWrap = "wrap";
  switches.append(aiChk.wrap, devChk.wrap, invChk.wrap);

  const errEl = Object.assign(document.createElement("div"), { className: "ds-auth-error" });
  const saveBtn = buildGovernanceSaveButton(api, {
    tzInput: tzIn.input,
    logoInput: logoIn.input,
    bannerInput: bannerIn.input,
    domainsInput: domainsIn.input,
    aiInput: aiChk.input,
    devInput: devChk.input,
    invInput: invChk.input,
    errEl
  }, onSaved);
  sec.append(h3, grid, logoPickerBar, switches, errEl, saveBtn);
  return sec;
}

export function isValidIanaTimezone(rawTz: string): boolean {
  const cleanTz = rawTz.trim();
  if (!cleanTz) return false;
  try {
    Intl.DateTimeFormat(undefined, { timeZone: cleanTz });
    return true;
  } catch (tzErr: unknown) {
    return tzErr instanceof RangeError || tzErr instanceof Error ? false : false;
  }
}

export function isValidSmtpPort(rawPort: string | number): boolean {
  const strVal = typeof rawPort === "number" ? String(rawPort) : rawPort.trim();
  if (!strVal) return false;
  const num = Number(strVal);
  return Number.isInteger(num) && num >= 1 && num <= 65535;
}

export function isValidPositiveRetentionInt(rawVal: string | number): boolean {
  const strVal = typeof rawVal === "number" ? String(rawVal) : rawVal.trim();
  if (!strVal) return false;
  const num = Number(strVal);
  return Number.isInteger(num) && num >= 1;
}

export function isValidEmailAddress(rawEmail: string): boolean {
  const clean = rawEmail.trim();
  if (!clean || clean.length > 254 || /\s/.test(clean)) return false;
  const atIdx = clean.indexOf("@");
  if (atIdx <= 0 || atIdx !== clean.lastIndexOf("@") || atIdx === clean.length - 1) return false;
  const localPart = clean.slice(0, atIdx);
  const domainPart = clean.slice(atIdx + 1);
  if (localPart.startsWith(".") || localPart.endsWith(".") || localPart.includes("..")) return false;
  if (!/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(localPart)) return false;
  return normalizeTrustedMailDomain(domainPart) !== null;
}

export function isValidPhoneNumber(rawPhone: string): boolean {
  const clean = rawPhone.trim();
  if (!clean || !/^\+?[0-9][0-9\s\-()]{5,20}[0-9]$/.test(clean)) return false;
  const digitsOnly = clean.replace(/\D/g, "");
  return digitsOnly.length >= 7 && digitsOnly.length <= 15;
}

export function normalizeTrustedMailDomain(rawDomain: string): string | null {
  const trimmed = rawDomain.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;
  if (trimmed.includes("://") || trimmed.includes("/") || trimmed.includes("\\")) return null;
  const stripped = trimmed.startsWith("@") ? trimmed.slice(1) : trimmed;
  const lower = stripped.toLowerCase();
  if (!lower || lower.includes("@") || !lower.includes(".")) return null;
  if (lower.length > 253 || lower.includes("..")) return null;
  const labels = lower.split(".");
  if (labels.length < 2) return null;
  const tld = labels[labels.length - 1] ?? "";
  if (!/^[a-z]{2,24}$/.test(tld) && !/^xn--[a-z0-9-]{2,59}$/.test(tld)) return null;
  for (const seg of labels) {
    if (!seg || seg.length > 63 || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(seg)) {
      return null;
    }
  }
  return lower;
}

export function normalizeAndValidateTrustedDomains(
  rawInput: string | readonly string[]
): { domains: string[]; invalidEntry: string | null } {
  const segments = typeof rawInput === "string" ? rawInput.split(",") : rawInput;
  const seen = new Set<string>();
  const domains: string[] = [];
  for (const rawSeg of segments) {
    const trimmed = rawSeg.trim();
    if (!trimmed) continue;
    const normalized = normalizeTrustedMailDomain(trimmed);
    if (!normalized) {
      return { domains: [], invalidEntry: trimmed };
    }
    if (!seen.has(normalized)) {
      seen.add(normalized);
      domains.push(normalized);
    }
  }
  return { domains, invalidEntry: null };
}

function validateGovernanceInputsOrNotify(controls: {
  tzInput: HTMLInputElement;
  logoInput: HTMLInputElement;
  domainsInput: HTMLInputElement;
  errEl: HTMLElement;
}): { nextTz: string; cleanLogo: string; domains: string[] } | null {
  controls.errEl.textContent = "";
  const nextTz = controls.tzInput.value.trim() || "Asia/Shanghai";
  if (!isValidIanaTimezone(nextTz)) {
    const tzErrMsg = t("docspace.r11.invalidTimezoneError");
    controls.errEl.textContent = tzErrMsg;
    showDocSpaceToast(tzErrMsg, true);
    return null;
  }
  const cleanLogo = controls.logoInput.value.trim();
  if (cleanLogo && !isPreviewableBrandLogoUrl(cleanLogo)) {
    const logoErrMsg = t("docspace.r11.invalidHttpUrlError");
    controls.errEl.textContent = logoErrMsg;
    showDocSpaceToast(logoErrMsg, true);
    return null;
  }
  const domainCheck = normalizeAndValidateTrustedDomains(controls.domainsInput.value);
  if (domainCheck.invalidEntry !== null) {
    const domErrMsg = t("docspace.r14.invalidTrustedDomainErr", { domain: domainCheck.invalidEntry });
    controls.errEl.textContent = domErrMsg;
    showDocSpaceToast(domErrMsg, true);
    return null;
  }
  return { nextTz, cleanLogo, domains: domainCheck.domains };
}

function buildGovernanceSaveButton(
  api: DocSpaceApiClient,
  controls: {
    tzInput: HTMLInputElement;
    logoInput: HTMLInputElement;
    bannerInput: HTMLInputElement;
    domainsInput: HTMLInputElement;
    aiInput: HTMLInputElement;
    devInput: HTMLInputElement;
    invInput: HTMLInputElement;
    errEl: HTMLElement;
  },
  onSaved: () => void
): HTMLButtonElement {
  const saveBtnRef = makeButton(t("docspace.actions.save"), "ds-btn-primary", () => {
    const validated = validateGovernanceInputsOrNotify(controls);
    if (!validated) return;
    runWithButtonBusy(saveBtnRef, async () => {
      const payload = {
        logoUrl: validated.cleanLogo,
        timezoneName: validated.nextTz,
        adminMessage: controls.bannerInput.value.trim(),
        aiServicesEnabled: controls.aiInput.checked,
        limitDevtoolsToAdmins: controls.devInput.checked,
        allowMemberInvitations: controls.invInput.checked,
        trustedMailDomains: validated.domains
      };
      await api.request("PUT", "/api/v1/portal/governance", payload);
      controls.domainsInput.value = validated.domains.join(", ");
      syncCachedGovernanceState({
        ...payload,
        allowExternalShare: cachedGovernanceFlags.allowExternalShare,
        auditRetentionDays: 90
      });
      showDocSpaceToast(t("docspace.admin.settingsSavedToast"), false);
      notifyPortalOrProfileUpdated();
      onSaved();
    });
  });
  return saveBtnRef;
}

function isPreviewableBrandLogoUrl(rawUrl: string): boolean {
  const clean = rawUrl.trim();
  if (!clean) return false;
  if (/^https?:\/\//i.test(clean) || clean.startsWith("data:image/")) return true;
  return clean.startsWith("/") && !clean.startsWith("//");
}

function syncBrandLogoPreviewThumb(previewEl: HTMLElement, rawUrl: string): void {
  previewEl.replaceChildren();
  const clean = rawUrl.trim();
  if (!isPreviewableBrandLogoUrl(clean)) {
    previewEl.textContent = "W";
    return;
  }
  const img = Object.assign(document.createElement("img"), { src: clean, alt: "" });
  img.style.cssText = "width:100%;height:100%;object-fit:cover;display:block;";
  const applyFallback = (): void => {
    previewEl.replaceChildren();
    previewEl.textContent = "W";
  };
  img.onerror = applyFallback;
  img.addEventListener("error", applyFallback);
  previewEl.appendChild(img);
}

function buildBrandLogoUploadRow(logoInput: HTMLInputElement): HTMLElement {
  const row = document.createElement("div");
  row.className = "ds-toolbar-group";
  const preview = Object.assign(document.createElement("span"), { className: "ds-brand-logo-preview" });
  syncBrandLogoPreviewThumb(preview, logoInput.value);
  logoInput.addEventListener("input", () => syncBrandLogoPreviewThumb(preview, logoInput.value));

  const fileIn = document.createElement("input");
  fileIn.type = "file";
  fileIn.accept = "image/*";
  fileIn.style.display = "none";
  fileIn.addEventListener("change", () => {
    const picked = fileIn.files?.[0];
    fileIn.value = "";
    if (!picked) return;
    void cropSquareImageFileToDataUrl(picked, 128).then((dataUrl) => {
      logoInput.value = dataUrl;
      syncBrandLogoPreviewThumb(preview, dataUrl);
    }).catch(notifyRequestError);
  });
  const upBtn = makeButton(t("docspace.admin.uploadBrandLogoBtn"), "ds-btn-secondary", () => fileIn.click());
  const clearBtn = makeButton(t("docspace.admin.clearBrandLogoBtn"), "ds-btn-ghost", () => {
    logoInput.value = "";
    syncBrandLogoPreviewThumb(preview, "");
  });
  row.append(preview, fileIn, upBtn, clearBtn);
  return row;
}

export async function buildStorageBreakdownCard(api: DocSpaceApiClient): Promise<HTMLElement> {
  const sec = document.createElement("section");
  sec.className = "ds-panel-section";
  const stats = await api.request<StorageUsageBreakdownDto>("GET", "/api/v1/portal/storage-stats").catch((): StorageUsageBreakdownDto => ({
    rooms: [],
    users: []
  }));
  const h3 = Object.assign(document.createElement("h3"), { textContent: t("docspace.admin.storageBreakdownTitle") });
  const grid = Object.assign(document.createElement("div"), { className: "ds-profile-cards-2col" });
  grid.append(
    buildUsageCol(t("docspace.sections.rooms"), Array.isArray(stats?.rooms) ? stats.rooms : []),
    buildUsageCol(t("docspace.secondaryNav.accountsPeople"), Array.isArray(stats?.users) ? stats.users : [])
  );
  sec.append(h3, grid);
  return sec;
}

function buildUsageCol(title: string, items: ReadonlyArray<{ name: string; usedBytes: number }>): HTMLElement {
  const col = document.createElement("div");
  col.className = "ds-list-stack";
  col.appendChild(Object.assign(document.createElement("h4"), { textContent: title }));
  if (items.length === 0) {
    col.appendChild(Object.assign(document.createElement("div"), {
      className: "ds-section-empty-box",
      textContent: t("docspace.admin.emptyStorageStats")
    }));
    return col;
  }
  for (const item of items.slice(0, 8)) {
    const row = document.createElement("div");
    row.className = "ds-kv-row";
    const nameSpan = Object.assign(document.createElement("span"), { textContent: item.name });
    const sizeStrong = Object.assign(document.createElement("strong"), {
      textContent: `${(item.usedBytes / (1024 * 1024)).toFixed(2)} MB`
    });
    row.append(nameSpan, sizeStrong);
    col.appendChild(row);
  }
  return col;
}

export async function buildAuditRetentionBar(api: DocSpaceApiClient, onSaved: () => void): Promise<HTMLElement> {
  const gov = await fetchPublicGovernance();
  const row = document.createElement("div");
  row.className = "ds-kv-row";
  const daysIn = document.createElement("input");
  daysIn.type = "number";
  daysIn.min = "1";
  daysIn.className = "ds-input";
  daysIn.style.width = "104px";
  daysIn.value = String(gov.auditRetentionDays || 90);
  const label = Object.assign(document.createElement("span"), { textContent: t("docspace.admin.auditRetentionDaysLabel") });
  const errEl = Object.assign(document.createElement("span"), { className: "ds-auth-error" });
  const rightBar = Object.assign(document.createElement("div"), { className: "ds-toolbar-group" });
  const btn = makeButton(t("docspace.actions.save"), "ds-btn-secondary", () => {
    errEl.textContent = "";
    if (!isValidPositiveRetentionInt(daysIn.value)) {
      const msg = t("docspace.r11.invalidRetentionDaysError");
      errEl.textContent = msg;
      showDocSpaceToast(msg, true);
      return;
    }
    runWithButtonBusy(btn, async () => {
      await api.request("PUT", "/api/v1/portal/audit-retention", { retentionDays: Number(daysIn.value.trim()) });
      showDocSpaceToast(t("docspace.admin.settingsSavedToast"), false);
      onSaved();
    });
  });
  rightBar.append(errEl, daysIn, btn);
  row.append(label, rightBar);
  return row;
}

export async function buildSmtpSettingsCard(api: DocSpaceApiClient): Promise<HTMLElement> {
  const sec = document.createElement("section");
  sec.className = "ds-panel-section";
  const smtp = await api.request<SmtpSettingsDto>("GET", "/api/v1/portal/smtp").catch((): SmtpSettingsDto => ({
    host: "", port: 587, username: "", fromEmail: "", useTls: true
  }));
  const h3 = Object.assign(document.createElement("h3"), { textContent: t("docspace.admin.smtpSettingsTitle") });
  const hostIn = makeField(t("docspace.admin.smtpHostLabel"), smtp.host);
  const portIn = makeField(t("docspace.admin.smtpPortLabel"), String(smtp.port || 587), "number");
  const userIn = makeField(t("docspace.admin.smtpUsernameLabel"), smtp.username);
  const passIn = makeField(t("docspace.admin.smtpPasswordHintLabel"), "", "password");
  const fromIn = makeField(t("docspace.admin.smtpFromEmailLabel"), smtp.fromEmail);
  const testRecipientIn = makeField(
    t("docspace.admin.smtpTestRecipientLabel"),
    smtp.fromEmail || "",
    "email",
    t("docspace.admin.smtpTestRecipientPlaceholder")
  );
  const tlsChk = makeToggle(t("docspace.admin.smtpUseTlsLabel"), smtp.useTls !== false);
  const errEl = Object.assign(document.createElement("div"), { className: "ds-auth-error" });
  const grid = Object.assign(document.createElement("div"), { className: "ds-form-grid-2" });
  grid.append(hostIn.wrap, portIn.wrap, userIn.wrap, passIn.wrap, fromIn.wrap, testRecipientIn.wrap);

  const bar = buildSmtpActionToolbar(
    api,
    smtp,
    hostIn.input,
    portIn.input,
    userIn.input,
    passIn.input,
    fromIn.input,
    testRecipientIn.input,
    tlsChk.input,
    errEl
  );
  sec.append(h3, grid, tlsChk.wrap, errEl, bar);
  return sec;
}

export function validateSmtpFormInputs(
  rawHost = "",
  rawPort = "",
  rawFromEmail = "",
  rawRecipientEmail = "",
  requireHostForTest = false
): string {
  const cleanHost = (rawHost ?? "").trim();
  if (requireHostForTest && !cleanHost) {
    return t("docspace.r16.smtpHostRequiredForTestErr");
  }
  if (!isValidSmtpPort(rawPort ?? "")) {
    return t("docspace.r11.invalidSmtpPortError");
  }
  const cleanFrom = (rawFromEmail ?? "").trim();
  if (cleanHost && !cleanFrom) {
    return t("docspace.r16.smtpFromEmailRequiredErr");
  }
  if (cleanFrom && !isValidEmailAddress(cleanFrom)) {
    return t("docspace.r14.invalidEmailFormatErr");
  }
  const cleanRecipient = (rawRecipientEmail ?? "").trim();
  if (cleanRecipient && !isValidEmailAddress(cleanRecipient)) {
    return t("docspace.r14.invalidEmailFormatErr");
  }
  return "";
}

interface SmtpPersistedSnapshot {
  hasEverSaved: boolean;
  host: string;
  port: number;
  username: string;
  fromEmail: string;
  useTls: boolean;
}

function isSmtpDraftDirtyOrUnsaved(
  saved: SmtpPersistedSnapshot,
  hostInput: HTMLInputElement,
  portInput: HTMLInputElement,
  userInput: HTMLInputElement,
  passInput: HTMLInputElement,
  fromInput: HTMLInputElement,
  tlsInput: HTMLInputElement
): boolean {
  if (!saved.hasEverSaved || passInput.value.length > 0) return true;
  return (
    hostInput.value.trim() !== saved.host ||
    Number(portInput.value.trim()) !== saved.port ||
    userInput.value.trim() !== saved.username ||
    fromInput.value.trim() !== saved.fromEmail ||
    tlsInput.checked !== saved.useTls
  );
}

function buildSmtpActionToolbar(
  api: DocSpaceApiClient,
  initialSmtp: SmtpSettingsDto,
  hostInput: HTMLInputElement,
  portInput: HTMLInputElement,
  userInput: HTMLInputElement,
  passInput: HTMLInputElement,
  fromInput: HTMLInputElement,
  recipientInput: HTMLInputElement,
  tlsInput: HTMLInputElement,
  errEl: HTMLElement
): HTMLElement {
  const saved: SmtpPersistedSnapshot = {
    hasEverSaved: Boolean((initialSmtp.host || "").trim()),
    host: (initialSmtp.host || "").trim(),
    port: Number(initialSmtp.port || 587),
    username: (initialSmtp.username || "").trim(),
    fromEmail: (initialSmtp.fromEmail || "").trim(),
    useTls: initialSmtp.useTls !== false
  };
  const persistSmtpConfig = async (): Promise<void> => {
    const payload = {
      host: hostInput.value.trim(),
      port: Number(portInput.value.trim()),
      username: userInput.value.trim(),
      password: passInput.value,
      fromEmail: fromInput.value.trim(),
      useTls: tlsInput.checked
    };
    await api.request("PUT", "/api/v1/portal/smtp", payload);
    saved.hasEverSaved = Boolean(payload.host);
    saved.host = payload.host;
    saved.port = payload.port;
    saved.username = payload.username;
    saved.fromEmail = payload.fromEmail;
    saved.useTls = payload.useTls;
    passInput.value = "";
  };
  return buildSmtpToolbarButtons(api, saved, persistSmtpConfig, hostInput, portInput, userInput, passInput, fromInput, recipientInput, tlsInput, errEl);
}

function buildSmtpToolbarButtons(
  api: DocSpaceApiClient,
  saved: SmtpPersistedSnapshot,
  persistSmtpConfig: () => Promise<void>,
  hostInput: HTMLInputElement,
  portInput: HTMLInputElement,
  userInput: HTMLInputElement,
  passInput: HTMLInputElement,
  fromInput: HTMLInputElement,
  recipientInput: HTMLInputElement,
  tlsInput: HTMLInputElement,
  errEl: HTMLElement
): HTMLElement {
  const bar = Object.assign(document.createElement("div"), { className: "ds-toolbar-group" });
  const saveBtn = makeButton(t("docspace.actions.save"), "ds-btn-primary", () => {
    errEl.textContent = "";
    const formErr = validateSmtpFormInputs(hostInput.value, portInput.value, fromInput.value);
    if (formErr) {
      errEl.textContent = formErr;
      showDocSpaceToast(formErr, true);
      return;
    }
    runWithButtonBusy(saveBtn, async () => {
      await persistSmtpConfig();
      showDocSpaceToast(t("docspace.admin.settingsSavedToast"), false);
    });
  });
  const testBtn = makeButton(t("docspace.aiMcp.testConnBtn"), "ds-btn-secondary", () => {
    errEl.textContent = "";
    const targetEmail = recipientInput.value.trim() || fromInput.value.trim();
    const formErr = validateSmtpFormInputs(hostInput.value, portInput.value, fromInput.value, targetEmail, true);
    if (formErr) {
      errEl.textContent = formErr;
      showDocSpaceToast(formErr, true);
      return;
    }
    runWithButtonBusy(testBtn, async () => {
      if (isSmtpDraftDirtyOrUnsaved(saved, hostInput, portInput, userInput, passInput, fromInput, tlsInput)) {
        await persistSmtpConfig();
      }
      const res = await api.request<{ status: string }>("POST", "/api/v1/portal/smtp/test", {
        recipientEmail: targetEmail,
        toEmail: targetEmail
      });
      const toastText = targetEmail
        ? t("docspace.admin.smtpTestSuccessFmt", { target: targetEmail })
        : `SMTP: ${formatConnectionStatus(res.status)}`;
      showDocSpaceToast(toastText, false);
    });
  });
  bar.append(saveBtn, testBtn);
  return bar;
}

function formatWebhookPayloadBlock(rawBody: string | undefined, isResponse: boolean): string {
  const trimmed = (rawBody ?? "").trim();
  if (!trimmed) {
    return isResponse ? t("docspace.r9.emptyResponsePlaceholder") : "{}";
  }
  try {
    return JSON.stringify(JSON.parse(trimmed), null, 2);
  } catch (parseErr: unknown) {
    return parseErr ? trimmed : trimmed;
  }
}

function formatWebhookHeadersBlock(rawHeaders: unknown): string {
  if (typeof rawHeaders === "string") {
    const trimmed = rawHeaders.trim();
    if (!trimmed) return "{}";
    try {
      return JSON.stringify(JSON.parse(trimmed), null, 2);
    } catch (parseErr: unknown) {
      return parseErr ? trimmed : trimmed;
    }
  }
  if (rawHeaders && typeof rawHeaders === "object") {
    return JSON.stringify(rawHeaders, null, 2);
  }
  return "{}";
}

export async function inspectWebhookDeliveryDetail(api: DocSpaceApiClient, deliveryId: number): Promise<void> {
  try {
    const detail = await api.request<{
      triggerName: string;
      requestHeaders?: string | Record<string, unknown>;
      requestBody: string;
      responseStatus: number;
      responseBody: string;
      durationMs: number;
    }>("GET", `/api/v1/webhook-deliveries/${deliveryId}`);
    const eventKey = `docspace.devtools.webhookEvent_${detail.triggerName.replace(/\./g, "_")}`;
    const localizedTrigger = t(eventKey) !== eventKey ? t(eventKey) : detail.triggerName;
    const lines = [
      `${t("docspace.devtools.webhookTriggerPrefix")}: ${localizedTrigger} | HTTP ${detail.responseStatus} (${detail.durationMs}ms)`,
      "",
      `${t("docspace.r13.webhookHeadersPrefix")}:`,
      formatWebhookHeadersBlock(detail.requestHeaders),
      "",
      `${t("docspace.devtools.webhookRequestPrefix")}:`,
      formatWebhookPayloadBlock(detail.requestBody, false),
      "",
      `${t("docspace.devtools.webhookResponsePrefix")}:`,
      formatWebhookPayloadBlock(detail.responseBody, true)
    ];
    openReadonlyCopyModal(`#${deliveryId}`, localizedTrigger, lines.join("\n"), { showQrCode: false });
  } catch (err: unknown) {
    notifyRequestError(err);
  }
}

function makeField(
  label: string,
  val: string,
  type = "text",
  placeholder = ""
): { wrap: HTMLElement; input: HTMLInputElement } {
  const wrap = document.createElement("label");
  wrap.className = "ds-field";
  const span = document.createElement("span");
  span.textContent = label;
  const input = document.createElement("input");
  input.type = type;
  input.className = "ds-input";
  input.value = val;
  input.placeholder = placeholder;
  wrap.append(span, input);
  return { wrap, input };
}

function makeToggle(label: string, checked: boolean): { wrap: HTMLElement; input: HTMLInputElement } {
  const wrap = document.createElement("label");
  wrap.className = "ds-checkbox-row";
  const input = document.createElement("input");
  input.type = "checkbox";
  input.checked = checked;
  const span = document.createElement("span");
  span.textContent = label;
  wrap.append(input, span);
  return { wrap, input };
}

function makeButton(label: string, variant: string, onClick: () => void): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = `ds-btn ${variant}`;
  btn.textContent = label;
  btn.addEventListener("click", onClick);
  return btn;
}
