import { getLocale, t } from "../i18n/core";
import { bindAsyncModalSubmit, createStandardModalShell, openReadonlyCopyModal, runWithButtonBusy } from "./adminModals";
import {
  TEN_SDK_PRESET_MODES,
  buildSdkPreviewUrl,
  escapeHtmlAttributeValue,
  formatDateTimeInPortalTimezone,
  generateDocSpaceSdkSnippet,
  serializeSafeJsonForInlineScript,
  type ApiKeyDto,
  type SdkPresetMode,
  type WebhookDeliveryDto,
  type WebhookDto
} from "./adminTypesAndApi";
import type { DocSpaceApiClient } from "./apiClient";
import { copyTextAndNotify } from "./clipboardFallback";

export { escapeHtmlAttributeValue, generateDocSpaceSdkSnippet, serializeSafeJsonForInlineScript };
import { renderPluginsManagerSection } from "./enterpriseExtViews";
import { openConfirmDangerModal } from "./fileDialogs";
import { showDocSpaceToast } from "./floatingProgress";
import { getCachedPortalGovernanceFlags, getCachedPortalTimezone, inspectWebhookDeliveryDetail } from "./portalGovernanceViews";
import type { FileEntry, FolderEntry, UserProfile } from "./types";
import { createActionSvgIcon, createSectionSvgIcon } from "./uiIcons";

const API_SCOPE_MATRIX = [
  "files:read",
  "files:write",
  "rooms:read",
  "rooms:write",
  "accounts:read",
  "accounts:write",
  "portal:read",
  "portal:write"
] as const;

const WEBHOOK_EVENT_MATRIX = [
  "file.created",
  "file.updated",
  "file.deleted",
  "room.created",
  "room.archived",
  "user.created"
] as const;

const INLINE_SANDBOX_FRAME_ID = "docspace-inline-sandbox";
const MAX_API_KEY_EXPIRY_DAYS = 3650;
const devToolsRenderTokens = new WeakMap<HTMLElement, number>();
const containerSandboxCleanups = new WeakMap<HTMLElement, () => void>();

function disposeContainerSandboxIfPresent(container: HTMLElement): void {
  const prevCleanup = containerSandboxCleanups.get(container);
  if (prevCleanup) {
    containerSandboxCleanups.delete(container);
    prevCleanup();
  }
}

function ensureDevToolsLoadingPlaceholder(container: HTMLElement): void {
  if (container.childElementCount > 0) return;
  const placeholder = document.createElement("div");
  placeholder.className = "ds-stage-loading";
  placeholder.textContent = t("docspace.admin.loadingSectionHint");
  container.appendChild(placeholder);
}

function replaceDevToolsAtomically(container: HTMLElement, nextNode: Node): void {
  const scrollHost = container.closest<HTMLElement>(".ds-entries-container") ?? container;
  const savedTop = scrollHost.scrollTop;
  const frag = document.createDocumentFragment();
  frag.appendChild(nextNode);
  container.replaceChildren(frag);
  if (savedTop > 0) {
    scrollHost.scrollTop = savedTop;
  }
}

export async function renderDeveloperToolsPanel(
  container: HTMLElement,
  api: DocSpaceApiClient,
  subTab: string,
  onNavigateSubTab: (subTab: string) => void,
  currentUser?: UserProfile
): Promise<void> {
  const token = (devToolsRenderTokens.get(container) ?? 0) + 1;
  devToolsRenderTokens.set(container, token);
  disposeContainerSandboxIfPresent(container);
  ensureDevToolsLoadingPlaceholder(container);
  const resolvedUser = currentUser ?? (await api.request<UserProfile>("GET", "/api/v1/auth/me").catch(() => null));
  if (devToolsRenderTokens.get(container) !== token) return;
  const canManagePortal = Boolean(resolvedUser?.capabilities.canManagePortal);
  const govFlags = getCachedPortalGovernanceFlags();
  if (!canManagePortal && (govFlags.limitDevtoolsToAdmins || subTab === "webhooks" || subTab === "plugins")) {
    replaceDevToolsAtomically(
      container,
      buildDevToolsForbiddenCard(!govFlags.limitDevtoolsToAdmins, () => onNavigateSubTab("overview"))
    );
    return;
  }
  await renderAuthorizedDevToolsSubTab(container, token, api, subTab, onNavigateSubTab, resolvedUser ?? undefined, canManagePortal);
}

async function renderAuthorizedDevToolsSubTab(
  container: HTMLElement,
  token: number,
  api: DocSpaceApiClient,
  subTab: string,
  onNavigateSubTab: (subTab: string) => void,
  resolvedUser: UserProfile | undefined,
  canManagePortal: boolean
): Promise<void> {
  const refresh = (): void => void renderDeveloperToolsPanel(container, api, subTab, onNavigateSubTab, resolvedUser);
  if (subTab === "sdk") {
    const builtSdk = await buildVisualSdkGeneratorSection(api, resolvedUser?.capabilities.hasPersonalSpace !== false);
    if (devToolsRenderTokens.get(container) !== token) {
      builtSdk.cleanupSandbox();
      return;
    }
    containerSandboxCleanups.set(container, builtSdk.cleanupSandbox);
    replaceDevToolsAtomically(container, builtSdk.section);
    return;
  }
  if (subTab === "apikeys") {
    const keyNode = await buildScopedApiKeysSection(api, refresh, canManagePortal);
    if (devToolsRenderTokens.get(container) === token) replaceDevToolsAtomically(container, keyNode);
    return;
  }
  if (subTab === "webhooks") {
    const hookNode = await buildWebhooksSection(api, refresh);
    if (devToolsRenderTokens.get(container) === token) replaceDevToolsAtomically(container, hookNode);
    return;
  }
  if (subTab === "plugins") {
    await renderPluginsSubSectionAtomically(container, token, api);
    return;
  }
  replaceDevToolsAtomically(container, buildDevToolsOverviewCards(onNavigateSubTab, canManagePortal));
}

function buildDevToolsForbiddenCard(canReturnToOverview: boolean, onBackToOverview: () => void): HTMLElement {
  const sec = document.createElement("section");
  sec.className = "ds-panel-section";
  const heading = Object.assign(document.createElement("h3"), {
    textContent: t("docspace.r9.sdkSystemForbidden")
  });
  const desc = Object.assign(document.createElement("p"), {
    className: "ds-acl-sub",
    textContent: t("docspace.r9.devToolsAdminOnlyDesc")
  });
  sec.append(heading, desc);
  if (canReturnToOverview) {
    sec.appendChild(makeBtn(t("docspace.secondaryNav.devOverview"), "ds-btn-secondary", onBackToOverview));
  }
  return sec;
}

async function renderPluginsSubSectionAtomically(container: HTMLElement, token: number, api: DocSpaceApiClient): Promise<void> {
  const staging = document.createElement("div");
  await renderPluginsManagerSection(staging, api);
  if (devToolsRenderTokens.get(container) !== token) return;
  const frag = document.createDocumentFragment();
  while (staging.firstChild) frag.appendChild(staging.firstChild);
  const scrollHost = container.closest<HTMLElement>(".ds-entries-container") ?? container;
  const savedTop = scrollHost.scrollTop;
  container.replaceChildren(frag);
  if (savedTop > 0) scrollHost.scrollTop = savedTop;
}

function buildDevToolsOverviewCards(onNavigateSubTab: (subTab: string) => void, canManagePortal: boolean): HTMLElement {
  const grid = document.createElement("div");
  grid.className = "ds-overview-cards";
  const allSpecs: Array<{ subTab: string; adminOnly?: boolean; title: string; desc: string; makeIcon: () => SVGSVGElement }> = [
    { subTab: "sdk", title: t("docspace.secondaryNav.devSdk"), desc: t("docspace.devtools.sdkGeneratorTitle"), makeIcon: () => createSectionSvgIcon("devtools") },
    { subTab: "webhooks", adminOnly: true, title: t("docspace.secondaryNav.devWebhooks"), desc: t("docspace.devtools.webhooksTitle"), makeIcon: () => createActionSvgIcon("move", 18) },
    { subTab: "apikeys", title: t("docspace.secondaryNav.devApiKeys"), desc: t("docspace.devtools.apiKeysTitle"), makeIcon: () => createActionSvgIcon("lock", 18) },
    { subTab: "plugins", adminOnly: true, title: t("docspace.secondaryNav.devPlugins"), desc: t("docspace.enterpriseExt.pluginsTitle"), makeIcon: () => createActionSvgIcon("grid", 18) }
  ];
  const specs = canManagePortal ? allSpecs : allSpecs.filter((spec) => !spec.adminOnly);
  for (const item of specs) {
    grid.appendChild(buildSingleDevOverviewCard(item, onNavigateSubTab));
  }
  return grid;
}

function buildSingleDevOverviewCard(
  item: { subTab: string; title: string; desc: string; makeIcon: () => SVGSVGElement },
  onNavigateSubTab: (subTab: string) => void
): HTMLElement {
  const card = document.createElement("article");
  card.className = "ds-overview-card";
  card.tabIndex = 0;
  card.dataset.devSubtab = item.subTab;
  card.setAttribute("role", "button");
  card.addEventListener("click", () => onNavigateSubTab(item.subTab));
  card.addEventListener("keydown", (keyEv: KeyboardEvent) => {
    if (keyEv.key === "Enter" || keyEv.key === " " || keyEv.code === "Space") {
      keyEv.preventDefault();
      onNavigateSubTab(item.subTab);
    }
  });
  const iconBox = document.createElement("div");
  iconBox.className = "ds-room-card-icon";
  iconBox.style.cssText = "background:var(--ds-accent-soft);border:1px solid var(--ds-accent-border);color:var(--ds-accent);";
  iconBox.appendChild(item.makeIcon());
  const title = Object.assign(document.createElement("h4"), { className: "ds-room-card-title", textContent: item.title });
  const desc = Object.assign(document.createElement("p"), { className: "ds-room-card-desc", textContent: item.desc });
  card.append(iconBox, title, desc);
  return card;
}

function formatApiScopeLabel(scope: string): string {
  const key = `docspace.devtools.scope_${scope.replace(/:/g, "_")}`;
  const translated = t(key);
  return translated !== key ? translated : scope;
}

function formatWebhookEventLabel(eventName: string): string {
  const key = `docspace.devtools.webhookEvent_${eventName.replace(/\./g, "_")}`;
  const translated = t(key);
  return translated !== key ? translated : eventName;
}

function resolveAllowedApiScopes(canManagePortal: boolean): readonly string[] {
  if (canManagePortal) return API_SCOPE_MATRIX;
  return API_SCOPE_MATRIX.filter((scope) => !scope.startsWith("accounts:") && !scope.startsWith("portal:"));
}

export function isValidApiKeyExpiryDays(rawDaysText: string): boolean {
  const trimmed = rawDaysText.trim();
  if (!trimmed || !/^\d+$/.test(trimmed)) return false;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= MAX_API_KEY_EXPIRY_DAYS;
}

function isValidIpv4Address(addr: string): boolean {
  const octets = addr.split(".");
  if (octets.length !== 4) return false;
  for (const octet of octets) {
    if (!/^(?:0|[1-9]\d{0,2})$/.test(octet)) return false;
    if (Number(octet) > 255) return false;
  }
  return true;
}

function isValidIpv6Address(addr: string): boolean {
  if (!addr || addr.includes(":::") || addr.startsWith(":") && !addr.startsWith("::") || addr.endsWith(":") && !addr.endsWith("::")) {
    return false;
  }
  const halves = addr.split("::");
  if (halves.length > 2) return false;
  const leftGroups = halves[0] ? halves[0].split(":") : [];
  const rightGroups = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  let totalBlocks = 0;
  const allGroups = [...leftGroups, ...rightGroups];
  for (let i = 0; i < allGroups.length; i += 1) {
    const seg = allGroups[i]!;
    const isLastWithV4 = i === allGroups.length - 1 && seg.includes(".");
    if (isLastWithV4) {
      if (!isValidIpv4Address(seg)) return false;
      totalBlocks += 2;
    } else {
      if (!/^[0-9a-fA-F]{1,4}$/.test(seg)) return false;
      totalBlocks += 1;
    }
  }
  return halves.length === 2 ? totalBlocks < 8 : totalBlocks === 8;
}

export function isValidIpOrCidrEntry(rawEntry: string): boolean {
  const clean = rawEntry.trim();
  if (!clean) return false;
  const slashParts = clean.split("/");
  if (slashParts.length > 2) return false;
  const ipPart = slashParts[0] ?? "";
  const isV6 = ipPart.includes(":");
  const ipValid = isV6 ? isValidIpv6Address(ipPart) : isValidIpv4Address(ipPart);
  if (!ipValid) return false;
  if (slashParts.length === 1) return true;
  const prefixText = slashParts[1] ?? "";
  if (!/^(?:0|[1-9]\d{0,2})$/.test(prefixText)) return false;
  const prefixLen = Number(prefixText);
  return isV6 ? prefixLen >= 0 && prefixLen <= 128 : prefixLen >= 0 && prefixLen <= 32;
}

function buildDevToolsLoadErrorCard(titleText: string, err: unknown, onRetry: () => void): HTMLElement {
  const sec = document.createElement("section");
  sec.className = "ds-panel-section";
  const heading = Object.assign(document.createElement("h3"), { textContent: titleText });
  const errBox = Object.assign(document.createElement("div"), {
    className: "ds-auth-error",
    textContent: err instanceof Error && err.message ? err.message : t("docspace.admin.operationFailed")
  });
  const retryBtn = makeBtn(t("docspace.r10.reloadBtn"), "ds-btn-secondary", onRetry);
  retryBtn.dataset.action = "retry-load";
  sec.append(heading, errBox, retryBtn);
  return sec;
}

async function buildScopedApiKeysSection(
  api: DocSpaceApiClient,
  onMutated: () => void,
  canManagePortal = true
): Promise<HTMLElement> {
  let rawKeys: ApiKeyDto[];
  try {
    rawKeys = await api.request<ApiKeyDto[]>("GET", "/api/v1/keys");
  } catch (loadErr: unknown) {
    return buildDevToolsLoadErrorCard(t("docspace.devtools.apiKeysTitle"), loadErr, onMutated);
  }
  const sec = document.createElement("section");
  sec.className = "ds-panel-section";
  const keys = Array.isArray(rawKeys) ? rawKeys : [];
  const head = document.createElement("div");
  head.className = "ds-section-card-head";
  const h3 = Object.assign(document.createElement("h3"), {
    textContent: `${t("docspace.devtools.apiKeysTitle")} (${keys.length})`
  });
  const createBtn = makeBtn(`+ ${t("docspace.devtools.createKeyBtn")}`, "ds-btn-primary", () => {
    openCreateApiKeyModal(api, onMutated, canManagePortal);
  });
  head.append(h3, createBtn);
  sec.appendChild(head);

  if (keys.length === 0) {
    sec.appendChild(Object.assign(document.createElement("div"), {
      className: "ds-section-empty-box",
      textContent: t("docspace.admin.emptyApiKeys")
    }));
    return sec;
  }
  const tzName = getCachedPortalTimezone();
  const list = document.createElement("div");
  list.className = "ds-list-stack";
  for (const keyItem of keys) {
    list.appendChild(buildApiKeyRow(api, keyItem, tzName, onMutated));
  }
  sec.appendChild(list);
  return sec;
}

function parseIpCidrEntries(rawText: string): string[] {
  return rawText
    .split(/[\n,]+/)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function openCreateApiKeyModal(api: DocSpaceApiClient, onMutated: () => void, canManagePortal = true): void {
  const { backdrop, modal } = createStandardModalShell(t("docspace.devtools.createKeyBtn"), { widthPx: 580 });
  const nameIn = makeTextField(t("docspace.devtools.keyNamePlaceholder"), t("docspace.admin.defaultApiKeyName"));
  const daysIn = makeTextField(t("docspace.devtools.expiresDaysLabel"), "90", "number");
  daysIn.input.min = "1";
  daysIn.input.max = String(MAX_API_KEY_EXPIRY_DAYS);
  daysIn.input.step = "1";
  const grid = Object.assign(document.createElement("div"), { className: "ds-form-grid-2" });
  grid.append(nameIn.wrap, daysIn.wrap);
  const cidrsField = makeTextareaField(t("docspace.devtools.ipCidrsLabel"), "", t("docspace.devtools.ipCidrsPlaceholder"));
  const allowedScopes = resolveAllowedApiScopes(canManagePortal);
  const scopePicker = buildLabeledCheckboxMatrix(t("docspace.r9.apiKeyScopesLabel"), allowedScopes, ["files:read", "rooms:read"], formatApiScopeLabel);
  const errEl = Object.assign(document.createElement("div"), { className: "ds-auth-error" });
  const { actions, createBtn } = buildDevModalActions(backdrop, t("docspace.devtools.createKeyBtn"));
  modal.append(grid, cidrsField.wrap, scopePicker.wrap, errEl, actions);

  bindAsyncModalSubmit({
    modal,
    backdrop,
    submitBtn: createBtn,
    errEl,
    onSubmit: () => submitCreateApiKeyForm(api, {
      rawName: nameIn.input.value,
      rawDaysText: daysIn.input.value,
      rawCidrsText: cidrsField.textarea.value,
      scopes: scopePicker.getSelected(),
      canManagePortal
    }, errEl, onMutated)
  });
}

async function submitCreateApiKeyForm(
  api: DocSpaceApiClient,
  formValues: {
    rawName: string;
    rawDaysText: string;
    rawCidrsText: string;
    scopes: readonly string[];
    canManagePortal: boolean;
  },
  errEl: HTMLElement,
  onMutated: () => void
): Promise<boolean> {
  if (!formValues.rawName.trim()) {
    errEl.textContent = t("docspace.r9.requiredFieldError");
    return false;
  }
  const permittedSet = new Set(resolveAllowedApiScopes(formValues.canManagePortal));
  const safeScopes = formValues.scopes.filter((scope) => permittedSet.has(scope));
  if (safeScopes.length === 0) {
    errEl.textContent = t("docspace.r9.apiKeyScopeRequiredErr");
    return false;
  }
  if (!isValidApiKeyExpiryDays(formValues.rawDaysText)) {
    errEl.textContent = t("docspace.r15.apiKeyInvalidDaysRangeErr");
    return false;
  }
  const cidrs = parseIpCidrEntries(formValues.rawCidrsText);
  const invalidCidr = cidrs.find((entry) => !isValidIpOrCidrEntry(entry));
  if (invalidCidr) {
    errEl.textContent = t("docspace.r15.apiKeyInvalidCidrErr", { cidr: invalidCidr });
    return false;
  }
  const res = await api.request<{ plainKey: string }>("POST", "/api/v1/keys", {
    name: formValues.rawName.trim(),
    scopes: safeScopes,
    ipCidrs: cidrs,
    expiresInDays: Number(formValues.rawDaysText.trim())
  });
  openReadonlyCopyModal(t("docspace.devtools.createKeyBtn"), t("docspace.devtools.plainKeyOnceAlert"), res.plainKey, {
    closeOnBackdrop: false,
    showQrCode: false
  });
  onMutated();
  return true;
}

function buildDevModalActions(backdrop: HTMLElement, confirmText: string): { actions: HTMLElement; createBtn: HTMLButtonElement } {
  const actions = Object.assign(document.createElement("div"), { className: "ds-modal-actions" });
  const cancelBtn = makeBtn(t("docspace.actions.cancel"), "ds-btn-ghost", () => backdrop.remove());
  const createBtn = makeBtn(confirmText, "ds-btn-primary", () => undefined);
  actions.append(cancelBtn, createBtn);
  return { actions, createBtn };
}

function buildApiKeyRow(
  api: DocSpaceApiClient,
  keyItem: ApiKeyDto,
  timezoneName: string,
  onMutated: () => void
): HTMLElement {
  const row = document.createElement("div");
  row.className = "ds-entry-row";
  const leftBox = buildApiKeyRowMeta(keyItem, timezoneName);
  const actions = Object.assign(document.createElement("div"), { className: "ds-toolbar-group" });
  const toggleLabel = keyItem.isActive ? t("docspace.devtools.disableBtn") : t("docspace.devtools.enableBtn");
  const toggleBtn = makeBtn(toggleLabel, "ds-btn-ghost", () => {
    runWithButtonBusy(toggleBtn, async () => {
      await api.request("PATCH", `/api/v1/keys/${encodeURIComponent(keyItem.id)}`, { isActive: !keyItem.isActive });
      onMutated();
    });
  });
  actions.append(
    toggleBtn,
    makeBtn(t("docspace.actions.deleteItem"), "ds-btn-danger", () => {
      openConfirmDangerModal(t("docspace.actions.deleteItem"), t("docspace.actions.purgeConfirmDesc", { name: keyItem.name }), t("docspace.actions.deleteItem"), async () => {
        await api.request("DELETE", `/api/v1/keys/${encodeURIComponent(keyItem.id)}`);
        onMutated();
      });
    })
  );
  row.append(leftBox, actions);
  return row;
}

function buildApiKeyRowMeta(keyItem: ApiKeyDto, timezoneName: string): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "ds-apikey-meta-col";
  const topLine = document.createElement("div");
  topLine.className = "ds-toolbar-group";
  const statusPill = Object.assign(document.createElement("span"), {
    className: `ds-status-dot ${keyItem.isActive ? "is-ok" : "is-off"}`,
    textContent: keyItem.isActive ? t("docspace.admin.statusEnabled") : t("docspace.admin.statusDisabled")
  });
  const titleStrong = Object.assign(document.createElement("strong"), {
    textContent: `${keyItem.name} (…${keyItem.keyPostfix})`
  });
  topLine.append(statusPill, titleStrong);
  appendApiKeyExpiryBadge(topLine, keyItem.expiresAt, timezoneName);

  const scopeText = (keyItem.scopes ?? []).map(formatApiScopeLabel).join(", ");
  const cidrs = Array.isArray(keyItem.ipCidrs) && keyItem.ipCidrs.length > 0 ? ` · CIDR: ${keyItem.ipCidrs.join(", ")}` : "";
  const usedLabel = keyItem.lastUsedAt
    ? t("docspace.devtools.keyLastUsedFmt", { time: formatDateTimeInPortalTimezone(keyItem.lastUsedAt, timezoneName) })
    : t("docspace.devtools.keyNeverUsed");
  const subText = `${scopeText}${cidrs} · ${usedLabel}`;
  const subSpan = Object.assign(document.createElement("div"), { className: "ds-acl-sub ds-ellipsis-line", textContent: subText, title: subText });
  wrap.append(topLine, subSpan);
  return wrap;
}

function appendApiKeyExpiryBadge(container: HTMLElement, expiresAt: string | undefined, timezoneName: string): void {
  if (!expiresAt) return;
  const expMs = Date.parse(expiresAt);
  if (Number.isNaN(expMs)) return;
  const isExpired = expMs <= Date.now();
  const formattedDate = formatDateTimeInPortalTimezone(expiresAt, timezoneName).slice(0, 10);
  const badge = Object.assign(document.createElement("span"), {
    className: isExpired ? "ds-badge-warn" : "ds-role-pill",
    textContent: isExpired ? t("docspace.devtools.keyExpiredBadge") : t("docspace.devtools.keyExpiresAtFmt", { date: formattedDate })
  });
  container.appendChild(badge);
}

export function isValidWebhookHttpUrl(rawUrl: string): boolean {
  const cleanUrl = rawUrl.trim();
  if (!cleanUrl) return false;
  try {
    const parsed = new URL(cleanUrl);
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && Boolean(parsed.hostname);
  } catch (urlErr: unknown) {
    return urlErr instanceof Error ? false : false;
  }
}

export function resolveWebhookStatusBadgeClass(status: number): string {
  if (status >= 200 && status < 300) return "ds-webhook-status-badge is-ok";
  if (status >= 300 && status < 500) return "ds-webhook-status-badge is-warn";
  return "ds-webhook-status-badge is-err";
}

interface LoadedWebhookDeliveriesBlock {
  hook: WebhookDto;
  deliveries: WebhookDeliveryDto[];
  deliveryError: unknown;
}

async function fetchSingleWebhookDeliveriesBlock(
  api: DocSpaceApiClient,
  hook: WebhookDto
): Promise<LoadedWebhookDeliveriesBlock> {
  try {
    const rawDeliveries = await api.request<WebhookDeliveryDto[]>(
      "GET",
      `/api/v1/webhooks/${encodeURIComponent(hook.id)}/deliveries`
    );
    return {
      hook,
      deliveries: Array.isArray(rawDeliveries) ? rawDeliveries : [],
      deliveryError: null
    };
  } catch (deliveryErr: unknown) {
    return { hook, deliveries: [], deliveryError: deliveryErr };
  }
}

async function buildWebhooksSection(api: DocSpaceApiClient, onMutated: () => void): Promise<HTMLElement> {
  let rawHooks: WebhookDto[];
  try {
    rawHooks = await api.request<WebhookDto[]>("GET", "/api/v1/webhooks");
  } catch (loadErr: unknown) {
    return buildDevToolsLoadErrorCard(t("docspace.devtools.webhooksTitle"), loadErr, onMutated);
  }
  const sec = document.createElement("section");
  sec.className = "ds-panel-section";
  const hooks = Array.isArray(rawHooks) ? rawHooks : [];
  const head = document.createElement("div");
  head.className = "ds-section-card-head";
  const h3 = Object.assign(document.createElement("h3"), {
    textContent: `${t("docspace.devtools.webhooksTitle")} (${hooks.length})`
  });
  const addBtn = makeBtn(`+ ${t("docspace.devtools.createWebhookBtn")}`, "ds-btn-primary", () => {
    openUpsertWebhookModal(api, onMutated);
  });
  head.append(h3, addBtn);
  sec.appendChild(head);

  if (hooks.length === 0) {
    sec.appendChild(Object.assign(document.createElement("div"), {
      className: "ds-section-empty-box",
      textContent: t("docspace.admin.emptyWebhooks")
    }));
    return sec;
  }
  const loadedBlocks = await Promise.all(hooks.map((hook) => fetchSingleWebhookDeliveriesBlock(api, hook)));
  const list = document.createElement("div");
  list.className = "ds-list-stack";
  for (const block of loadedBlocks) {
    renderWebhookDeliveriesBlock(list, api, block, onMutated);
  }
  sec.appendChild(list);
  return sec;
}

function openUpsertWebhookModal(api: DocSpaceApiClient, onMutated: () => void, existing?: WebhookDto): void {
  const modalTitle = existing ? t("docspace.r13.editWebhookTitle") : t("docspace.devtools.createWebhookBtn");
  const submitLabel = existing ? t("docspace.actions.save") : t("docspace.devtools.createWebhookBtn");
  const { backdrop, modal } = createStandardModalShell(modalTitle, { widthPx: 580 });
  const urlIn = makeTextField(t("docspace.devtools.payloadUrlPlaceholder"), existing?.payloadUrl ?? "", "text", "https://example.com/webhook");
  const secretPlaceholder = existing?.hasSecret ? t("docspace.r13.webhookSecretKeepPlaceholder") : "";
  const secretIn = makeTextField(t("docspace.devtools.secretPlaceholder"), "", "password", secretPlaceholder);
  const grid = Object.assign(document.createElement("div"), { className: "ds-form-grid-2" });
  grid.append(urlIn.wrap, secretIn.wrap);
  const defaultTriggers = existing?.triggers?.length ? existing.triggers : ["file.created", "file.updated"];
  const eventPicker = buildLabeledCheckboxMatrix(t("docspace.r9.webhookTriggersLabel"), WEBHOOK_EVENT_MATRIX, defaultTriggers, formatWebhookEventLabel);
  const errEl = Object.assign(document.createElement("div"), { className: "ds-auth-error" });
  const { actions, createBtn } = buildDevModalActions(backdrop, submitLabel);
  modal.append(grid, eventPicker.wrap, errEl, actions);

  bindWebhookModalSubmit(api, modal, backdrop, createBtn, errEl, {
    existing,
    urlInput: urlIn.input,
    secretInput: secretIn.input,
    getTriggers: eventPicker.getSelected
  }, onMutated);
}

function bindWebhookModalSubmit(
  api: DocSpaceApiClient,
  modal: HTMLElement,
  backdrop: HTMLElement,
  submitBtn: HTMLButtonElement,
  errEl: HTMLElement,
  controls: {
    existing?: WebhookDto;
    urlInput: HTMLInputElement;
    secretInput: HTMLInputElement;
    getTriggers: () => string[];
  },
  onMutated: () => void
): void {
  bindAsyncModalSubmit({
    modal,
    backdrop,
    submitBtn,
    errEl,
    onSubmit: async () => {
      const cleanUrl = controls.urlInput.value.trim();
      if (!cleanUrl) {
        errEl.textContent = t("docspace.r9.requiredFieldError");
        return false;
      }
      if (!isValidWebhookHttpUrl(cleanUrl)) {
        errEl.textContent = t("docspace.r11.invalidHttpUrlError");
        return false;
      }
      const triggers = controls.getTriggers();
      if (triggers.length === 0) {
        errEl.textContent = t("docspace.r9.webhookTriggerRequiredErr");
        return false;
      }
      const cleanSecret = controls.secretInput.value.trim();
      if (controls.existing) {
        const patchBody: Record<string, unknown> = { payloadUrl: cleanUrl, triggers };
        if (cleanSecret) patchBody.secretKey = cleanSecret;
        await api.request("PATCH", `/api/v1/webhooks/${encodeURIComponent(controls.existing.id)}`, patchBody);
        showDocSpaceToast(t("docspace.admin.settingsSavedToast"), false);
      } else {
        await api.request("POST", "/api/v1/webhooks", {
          name: cleanUrl,
          payloadUrl: cleanUrl,
          secretKey: cleanSecret,
          isSslVerify: true,
          triggers
        });
      }
      onMutated();
      return true;
    }
  });
}

function renderWebhookDeliveriesBlock(
  sec: HTMLElement,
  api: DocSpaceApiClient,
  block: LoadedWebhookDeliveriesBlock,
  onMutated: () => void
): void {
  const { hook, deliveries, deliveryError } = block;
  const title = document.createElement("div");
  title.className = "ds-entry-row";
  const statusTag = hook.isEnabled ? t("docspace.admin.statusEnabled") : t("docspace.admin.statusDisabled");
  const triggerText = (hook.triggers ?? []).map(formatWebhookEventLabel).join(", ");
  const fullLabel = `[${statusTag}] ${hook.payloadUrl} (${triggerText})`;
  const leftWrap = Object.assign(document.createElement("div"), { className: "ds-toolbar-group" });
  const label = Object.assign(document.createElement("span"), { textContent: fullLabel, title: fullLabel });
  const hmacBadge = Object.assign(document.createElement("span"), {
    className: `ds-webhook-hmac-badge ${hook.hasSecret ? "is-signed" : "is-unsigned"}`,
    textContent: hook.hasSecret ? t("docspace.r13.webhookHmacActiveBadge") : t("docspace.r13.webhookHmacNoneBadge")
  });
  leftWrap.append(label, hmacBadge);
  const actBar = buildWebhookRowActionButtons(api, hook, onMutated);
  title.append(leftWrap, actBar);
  sec.appendChild(title);

  if (deliveryError !== null) {
    sec.appendChild(buildWebhookDeliveryErrorRow(deliveryError, onMutated));
    return;
  }
  if (deliveries.length === 0) {
    sec.appendChild(Object.assign(document.createElement("div"), {
      className: "ds-acl-sub",
      textContent: t("docspace.r9.emptyDeliveriesHint")
    }));
    return;
  }
  for (const deliv of deliveries.slice(0, 5)) {
    sec.appendChild(buildWebhookDeliveryRow(api, deliv, onMutated));
  }
}

function buildWebhookDeliveryErrorRow(err: unknown, onRetry: () => void): HTMLElement {
  const row = document.createElement("div");
  row.className = "ds-progress-row";
  const errMsg = Object.assign(document.createElement("span"), {
    className: "ds-auth-error",
    textContent: err instanceof Error && err.message ? err.message : t("docspace.admin.operationFailed")
  });
  const retryBtn = makeBtn(t("docspace.r10.reloadBtn"), "ds-btn-secondary ds-btn-xs", onRetry);
  retryBtn.dataset.action = "retry-deliveries";
  row.append(errMsg, retryBtn);
  return row;
}

function buildWebhookRowActionButtons(
  api: DocSpaceApiClient,
  hook: WebhookDto,
  onMutated: () => void
): HTMLElement {
  const actBar = Object.assign(document.createElement("div"), { className: "ds-toolbar-group" });
  const editBtn = makeBtn(t("docspace.contextMenu.edit"), "ds-btn-secondary", () => {
    openUpsertWebhookModal(api, onMutated, hook);
  });
  const pingBtn = makeBtn(t("docspace.devtools.pingWebhookBtn"), "ds-btn-secondary", () => {
    runWithButtonBusy(pingBtn, async () => {
      await api.request("POST", `/api/v1/webhooks/${encodeURIComponent(hook.id)}/ping`);
      showDocSpaceToast(t("docspace.devtools.pingWebhookDoneToast"), false);
      onMutated();
    });
  });
  const toggleBtn = makeBtn(hook.isEnabled ? t("docspace.devtools.disableBtn") : t("docspace.devtools.enableBtn"), "ds-btn-ghost", () => {
    runWithButtonBusy(toggleBtn, async () => {
      await api.request("PATCH", `/api/v1/webhooks/${encodeURIComponent(hook.id)}`, { isEnabled: !hook.isEnabled });
      onMutated();
    });
  });
  actBar.append(
    editBtn,
    pingBtn,
    toggleBtn,
    makeBtn(t("docspace.actions.deleteItem"), "ds-btn-danger", () => {
      openConfirmDangerModal(
        t("docspace.actions.deleteItem"),
        t("docspace.actions.purgeConfirmDesc", { name: hook.payloadUrl }),
        t("docspace.actions.deleteItem"),
        async () => {
          await api.request("DELETE", `/api/v1/webhooks/${encodeURIComponent(hook.id)}`);
          showDocSpaceToast(t("docspace.admin.actionDoneToast"), false);
          onMutated();
        }
      );
    })
  );
  return actBar;
}

function buildWebhookDeliveryRow(api: DocSpaceApiClient, deliv: WebhookDeliveryDto, onMutated: () => void): HTMLElement {
  const row = document.createElement("div");
  row.className = "ds-progress-row";
  const triggerLabel = formatWebhookEventLabel(deliv.triggerName);
  const stamp = formatDateTimeInPortalTimezone(deliv.createdAt, getCachedPortalTimezone());
  const leftInfo = Object.assign(document.createElement("div"), { className: "ds-toolbar-group" });
  const leadSpan = Object.assign(document.createElement("span"), {
    textContent: `#${deliv.id} ${triggerLabel}`
  });
  const statusBadge = Object.assign(document.createElement("span"), {
    className: resolveWebhookStatusBadgeClass(deliv.responseStatus),
    textContent: `HTTP ${deliv.responseStatus}`
  });
  const tailSpan = Object.assign(document.createElement("span"), {
    textContent: `(${deliv.durationMs}ms)${stamp ? ` · ${stamp}` : ""}`
  });
  leftInfo.append(leadSpan, statusBadge, tailSpan);
  row.appendChild(leftInfo);

  const dBtns = Object.assign(document.createElement("div"), { className: "ds-toolbar-group" });
  const detailsBtn = makeBtn(t("docspace.contextMenu.details"), "ds-btn-ghost", () => {
    runWithButtonBusy(detailsBtn, () => inspectWebhookDeliveryDetail(api, deliv.id));
  });
  const replayBtn = makeBtn(t("docspace.devtools.replayBtn"), "ds-btn-ghost", () => {
    runWithButtonBusy(replayBtn, async () => {
      const replayed = await api.request<{ responseStatus?: number }>("POST", `/api/v1/webhook-deliveries/${deliv.id}/replay`);
      const code = typeof replayed?.responseStatus === "number" ? replayed.responseStatus : 200;
      const isOk = code >= 200 && code < 300;
      showDocSpaceToast(
        t(isOk ? "docspace.r13.webhookReplaySuccessToast" : "docspace.r13.webhookReplayFailedToast", { status: code }),
        !isOk
      );
      onMutated();
    });
  });
  dBtns.append(detailsBtn, replayBtn);
  row.appendChild(dBtns);
  return row;
}

interface SdkSampleResources {
  rooms: FolderEntry[];
  personalFolders: FolderEntry[];
  files: FileEntry[];
}

async function fetchSdkSampleResources(api: DocSpaceApiClient, hasPersonalSpace = true): Promise<SdkSampleResources> {
  const emptyListing = { folders: [] as FolderEntry[], files: [] as FileEntry[], breadcrumbs: [] };
  const [roomsRes, formsRes, myDocsRes] = await Promise.all([
    api.querySection("rooms").catch(() => emptyListing),
    api.querySection("forms").catch(() => emptyListing),
    hasPersonalSpace ? api.querySection("@my").catch(() => emptyListing) : Promise.resolve(emptyListing)
  ]);
  const seenRooms = new Set<string>();
  const rooms: FolderEntry[] = [];
  for (const folder of [...roomsRes.folders, ...formsRes.folders]) {
    if (!seenRooms.has(folder.id)) {
      seenRooms.add(folder.id);
      rooms.push(folder);
    }
  }
  return {
    rooms,
    personalFolders: Array.isArray(myDocsRes.folders) ? myDocsRes.folders : [],
    files: [...myDocsRes.files, ...formsRes.files]
  };
}

function populateTargetOptionsForMode(
  sel: HTMLSelectElement,
  mode: SdkPresetMode,
  resources: SdkSampleResources
): void {
  const prevValue = sel.value;
  sel.replaceChildren(Object.assign(document.createElement("option"), {
    value: "",
    textContent: t("docspace.devtools.sdkTargetOptionalOption")
  }));
  if (mode === "system") return;

  const isFileMode = mode === "editor" || mode === "viewer" || mode === "forms";
  if (isFileMode) {
    for (const file of resources.files) {
      const opt = Object.assign(document.createElement("option"), {
        value: file.id,
        textContent: `[${t("docspace.admin.sdkFileTag")}] ${file.title}`
      });
      opt.selected = file.id === prevValue;
      sel.appendChild(opt);
    }
    return;
  }
  const folderPool = selectFolderCandidatesForMode(mode, resources);
  for (const folder of folderPool) {
    const opt = Object.assign(document.createElement("option"), {
      value: folder.id,
      textContent: `[${t("docspace.admin.sdkRoomTag")}] ${folder.title}`
    });
    opt.selected = folder.id === prevValue;
    sel.appendChild(opt);
  }
}

function selectFolderCandidatesForMode(mode: SdkPresetMode, resources: SdkSampleResources): FolderEntry[] {
  if (mode === "public-room") {
    const publicOnly = resources.rooms.filter((room) => room.folderType === "public_room");
    return publicOnly.length > 0 ? publicOnly : resources.rooms;
  }
  if (mode === "personal" || mode === "uploader" || mode === "file-selector") {
    return [...resources.personalFolders, ...resources.rooms];
  }
  return resources.rooms;
}

async function buildVisualSdkGeneratorSection(
  api: DocSpaceApiClient,
  hasPersonalSpace = true
): Promise<{ section: HTMLElement; cleanupSandbox: () => void }> {
  const sec = document.createElement("section");
  sec.className = "ds-panel-section";
  const resources = await fetchSdkSampleResources(api, hasPersonalSpace);
  const modeSelect = buildSdkModeSelector();
  const targetSelect = Object.assign(document.createElement("select"), { className: "ds-select" });
  const linkTokenField = makeTextField(t("docspace.devtools.sdkLinkTokenLabel"), "", "text", t("docspace.devtools.sdkLinkTokenPlaceholder"));
  populateTargetOptionsForMode(targetSelect, modeSelect.value as SdkPresetMode, resources);

  const codeArea = Object.assign(document.createElement("textarea"), { className: "ds-textarea", rows: 9, readOnly: true });
  let currentPreviewUrl = "";
  const sandbox = buildInlineSdkSandboxWidget(
    api,
    () => currentPreviewUrl,
    () => linkTokenField.input.value.trim().length > 0
  );
  bindSdkGeneratorControls(modeSelect, targetSelect, linkTokenField.input, codeArea, resources, (nextUrl) => {
    currentPreviewUrl = nextUrl;
    sandbox.reloadIfActive();
  });

  const head = buildSdkSectionHeader(codeArea, () => currentPreviewUrl);
  const grid = buildSdkSelectorsGrid(modeSelect, targetSelect);
  sec.append(head, grid, linkTokenField.wrap, codeArea, sandbox.wrap);
  return { section: sec, cleanupSandbox: sandbox.stopSandbox };
}

function bindSdkGeneratorControls(
  modeSelect: HTMLSelectElement,
  targetSelect: HTMLSelectElement,
  linkTokenInput: HTMLInputElement,
  codeArea: HTMLTextAreaElement,
  resources: SdkSampleResources,
  onPreviewUrlUpdated: (nextUrl: string) => void
): void {
  const refreshCode = (): void => {
    const opts = {
      baseOrigin: window.location.origin,
      frameId: INLINE_SANDBOX_FRAME_ID,
      mode: modeSelect.value as SdkPresetMode,
      targetId: targetSelect.value,
      linkToken: linkTokenInput.value.trim(),
      locale: getLocale(),
      width: "100%",
      height: "520px"
    };
    codeArea.value = generateDocSpaceSdkSnippet(opts);
    onPreviewUrlUpdated(buildSdkPreviewUrl(opts));
  };
  modeSelect.addEventListener("change", () => {
    populateTargetOptionsForMode(targetSelect, modeSelect.value as SdkPresetMode, resources);
    refreshCode();
  });
  targetSelect.addEventListener("change", refreshCode);
  linkTokenInput.addEventListener("input", refreshCode);
  refreshCode();
}

function buildSdkSelectorsGrid(modeSelect: HTMLSelectElement, targetSelect: HTMLSelectElement): HTMLElement {
  const modeWrap = Object.assign(document.createElement("label"), { className: "ds-field" });
  modeWrap.append(Object.assign(document.createElement("span"), { textContent: t("docspace.devtools.sdkModeLabel") }), modeSelect);
  const targetWrap = Object.assign(document.createElement("label"), { className: "ds-field" });
  targetWrap.append(Object.assign(document.createElement("span"), { textContent: t("docspace.devtools.sdkTargetResourceLabel") }), targetSelect);
  const grid = Object.assign(document.createElement("div"), { className: "ds-form-grid-2" });
  grid.append(modeWrap, targetWrap);
  return grid;
}

function renderSandboxIdleHint(stage: HTMLElement): void {
  stage.replaceChildren(Object.assign(document.createElement("div"), {
    className: "ds-section-empty-box",
    textContent: t("docspace.devtools.sdkSandboxIdleHint")
  }));
}

function buildInlineSdkSandboxWidget(
  api: DocSpaceApiClient,
  getPreviewUrl: () => string,
  hasActiveLinkToken: () => boolean
): { wrap: HTMLElement; reloadIfActive: () => void; stopSandbox: () => void } {
  const wrap = Object.assign(document.createElement("div"), { className: "ds-sdk-sandbox-card" });
  const stage = Object.assign(document.createElement("div"), { className: "ds-sdk-sandbox-stage" });
  const logBox = Object.assign(document.createElement("pre"), { className: "ds-sdk-event-log" });
  logBox.style.display = "none";

  let activeIframe: HTMLIFrameElement | null = null;
  let detachListener: (() => void) | null = null;
  const disposeActiveFrameOnly = (): void => {
    detachListener?.();
    detachListener = null;
    if (!activeIframe) return;
    activeIframe.src = "about:blank";
    activeIframe.remove();
    activeIframe = null;
  };
  const stopSandbox = (): void => {
    disposeActiveFrameOnly();
    controls.stopBtn.style.display = "none";
    logBox.style.display = "none";
    renderSandboxIdleHint(stage);
  };
  const mountSandbox = (): void => {
    disposeActiveFrameOnly();
    activeIframe = createSandboxIframeElement(getPreviewUrl());
    stage.replaceChildren(activeIframe);
    logBox.style.display = "block";
    logBox.textContent = "";
    controls.stopBtn.style.display = "";
    detachListener = attachSandboxMessageLogger(api, activeIframe, logBox, wrap, hasActiveLinkToken, stopSandbox);
  };
  const controls = buildSandboxCardHead(mountSandbox, stopSandbox);
  renderSandboxIdleHint(stage);
  wrap.append(controls.head, stage, logBox);
  return { wrap, reloadIfActive: () => { if (activeIframe) mountSandbox(); }, stopSandbox };
}

function buildSandboxCardHead(
  onRun: () => void,
  onStop: () => void
): { head: HTMLElement; stopBtn: HTMLButtonElement } {
  const head = Object.assign(document.createElement("div"), { className: "ds-section-card-head" });
  const h4 = Object.assign(document.createElement("h4"), { textContent: t("docspace.devtools.sdkLiveSandboxTitle") });
  const runBtn = makeBtn(t("docspace.devtools.sdkRunInlinePreviewBtn"), "ds-btn-primary", onRun);
  const stopBtn = makeBtn(t("docspace.devtools.sdkStopInlinePreviewBtn"), "ds-btn-ghost", onStop);
  stopBtn.style.display = "none";
  const btnBar = Object.assign(document.createElement("div"), { className: "ds-toolbar-group" });
  btnBar.append(runBtn, stopBtn);
  head.append(h4, btnBar);
  return { head, stopBtn };
}

function createSandboxIframeElement(previewUrl: string): HTMLIFrameElement {
  const iframe = document.createElement("iframe");
  iframe.className = "ds-sdk-sandbox-iframe";
  iframe.setAttribute("sandbox", "allow-scripts allow-forms allow-same-origin allow-popups");
  iframe.src = previewUrl;
  return iframe;
}

function hasLinkTokenInPreviewUrl(rawUrl: string): boolean {
  try {
    return Boolean(new URL(rawUrl, window.location.origin).searchParams.get("linkToken")?.trim());
  } catch (urlErr: unknown) {
    return urlErr instanceof Error ? false : false;
  }
}

function attachSandboxMessageLogger(
  api: DocSpaceApiClient,
  iframe: HTMLIFrameElement,
  logBox: HTMLElement,
  hostEl: HTMLElement,
  hasActiveLinkToken: () => boolean,
  onDetachedFromDom: () => void
): () => void {
  let isDisposed = false;
  const appendLog = (text: string): void => {
    const stamp = new Date().toTimeString().slice(0, 8);
    logBox.textContent = `[${stamp}] ${text}\n${logBox.textContent ?? ""}`.trimEnd();
  };
  const observer = observeSandboxDisconnect(hostEl, () => {
    if (!isDisposed) onDetachedFromDom();
  });
  const onMsg = (ev: MessageEvent): void => {
    if (!hostEl.isConnected) {
      onDetachedFromDom();
      return;
    }
    if (!iframe.contentWindow || ev.source !== iframe.contentWindow) return;
    if (ev.origin !== window.location.origin || !ev.data || typeof ev.data !== "object") return;
    const payload = ev.data as { type?: string; frameId?: string; items?: unknown[] };
    if (payload.frameId && payload.frameId !== INLINE_SANDBOX_FRAME_ID) return;
    if (payload.type === "docspace:ready") {
      const skipAdminToken = hasActiveLinkToken() || hasLinkTokenInPreviewUrl(iframe.src);
      const token = skipAdminToken ? "" : api.getAccessToken();
      if (token && iframe.contentWindow) {
        iframe.contentWindow.postMessage(
          { type: "docspace:oauth-token", frameId: INLINE_SANDBOX_FRAME_ID, accessToken: token, expiresInSec: 3600 },
          window.location.origin
        );
      }
      appendLog(t("docspace.devtools.sdkEventReadyLog"));
    } else if (payload.type === "docspace:selection") {
      const items = Array.isArray(payload.items) ? payload.items : [];
      appendLog(`${t("docspace.devtools.sdkEventSelectLog", { count: items.length })} ${JSON.stringify(items).slice(0, 140)}`);
    }
  };
  window.addEventListener("message", onMsg);
  return () => {
    isDisposed = true;
    observer?.disconnect();
    window.removeEventListener("message", onMsg);
  };
}

function observeSandboxDisconnect(hostEl: HTMLElement, onDetached: () => void): MutationObserver | null {
  if (typeof MutationObserver === "undefined" || typeof document === "undefined" || !document.body) {
    return null;
  }
  const observer = new MutationObserver(() => {
    if (!hostEl.isConnected) {
      observer.disconnect();
      onDetached();
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });
  return observer;
}

function buildSdkSectionHeader(codeArea: HTMLTextAreaElement, getPreviewUrl: () => string): HTMLElement {
  const head = document.createElement("div");
  head.className = "ds-section-card-head";
  const h3 = Object.assign(document.createElement("h3"), { textContent: t("docspace.devtools.sdkGeneratorTitle") });
  const bar = Object.assign(document.createElement("div"), { className: "ds-toolbar-group" });
  const copyBtn = makeBtn(t("docspace.devtools.sdkCopyCodeBtn"), "ds-btn-primary", () => {
    void copyTextAndNotify(codeArea.value, {
      fallbackSelectEl: codeArea,
      onCopied: () => {
        copyBtn.textContent = t("docspace.admin.copySuccess");
      }
    });
  });
  const openBtn = makeBtn(t("docspace.devtools.sdkOpenPreviewBtn"), "ds-btn-secondary", () => {
    const url = getPreviewUrl();
    if (url) window.open(url, "_blank", "noopener,noreferrer");
  });
  bar.append(copyBtn, openBtn);
  head.append(h3, bar);
  return head;
}

function buildSdkModeSelector(): HTMLSelectElement {
  const sel = document.createElement("select");
  sel.className = "ds-select";
  for (const mode of TEN_SDK_PRESET_MODES) {
    const opt = document.createElement("option");
    opt.value = mode;
    opt.textContent = t(`docspace.devtools.sdkMode_${mode}`);
    sel.appendChild(opt);
  }
  return sel;
}

function buildLabeledCheckboxMatrix(
  titleText: string,
  items: readonly string[],
  defaults: readonly string[],
  formatLabel: (val: string) => string
): { wrap: HTMLElement; getSelected: () => string[] } {
  const fieldWrap = Object.assign(document.createElement("div"), { className: "ds-field" });
  fieldWrap.appendChild(Object.assign(document.createElement("span"), { textContent: titleText }));
  const grid = document.createElement("div");
  grid.className = "ds-checks-grid-2";
  const defSet = new Set(defaults);
  const inputs: Array<{ val: string; cb: HTMLInputElement }> = [];
  for (const item of items) {
    const row = document.createElement("label");
    row.className = "ds-checkbox-row";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = defSet.has(item);
    const span = Object.assign(document.createElement("span"), { textContent: formatLabel(item) });
    row.append(cb, span);
    grid.appendChild(row);
    inputs.push({ val: item, cb });
  }
  fieldWrap.appendChild(grid);
  return {
    wrap: fieldWrap,
    getSelected: () => inputs.filter((it) => it.cb.checked).map((it) => it.val)
  };
}

function makeTextField(
  labelText: string,
  value: string,
  type = "text",
  placeholder = ""
): { wrap: HTMLElement; input: HTMLInputElement } {
  const wrap = document.createElement("label");
  wrap.className = "ds-field";
  const span = document.createElement("span");
  span.textContent = labelText;
  const input = document.createElement("input");
  input.type = type;
  input.className = "ds-input";
  input.value = value;
  input.placeholder = placeholder;
  wrap.append(span, input);
  return { wrap, input };
}

function makeTextareaField(
  labelText: string,
  value: string,
  placeholder = ""
): { wrap: HTMLElement; textarea: HTMLTextAreaElement } {
  const wrap = document.createElement("label");
  wrap.className = "ds-field";
  const span = document.createElement("span");
  span.textContent = labelText;
  const textarea = document.createElement("textarea");
  textarea.className = "ds-textarea";
  textarea.rows = 2;
  textarea.value = value;
  textarea.placeholder = placeholder;
  wrap.append(span, textarea);
  return { wrap, textarea };
}

function makeBtn(label: string, variant: string, onClick: () => void): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = `ds-btn ${variant}`;
  btn.textContent = label;
  btn.addEventListener("click", onClick);
  return btn;
}
