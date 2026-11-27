import { t } from "../i18n/core";
import { bindAsyncModalSubmit, createStandardModalShell, runWithButtonBusy } from "./adminModals";
import { formatConnectionStatus, formatDateTimeInPortalTimezone, sanitizeCsvFormulaCell } from "./adminTypesAndApi";
import type { DocSpaceApiClient } from "./apiClient";
import { copyTextAndNotify } from "./clipboardFallback";
import { openConfirmDangerModal } from "./fileDialogs";
import { showDocSpaceToast } from "./floatingProgress";
import { validateMetadataTemplateDraft } from "./inspectorMetaHistory";

export { validateMetadataTemplateDraft };
import { disposePluginModalByElement } from "./pluginsAndStoragesMount";
import { getCachedPortalTimezone } from "./portalGovernanceViews";
import { triggerSafeBlobDownload } from "./safeBlobDownload";
import { notifyPortalOrProfileUpdated } from "./workspaceApp";

export const MAX_CSV_IMPORT_BYTES = 5 * 1024 * 1024;

interface AuthProviderDto {
  id: string;
  protocol: string;
  displayName: string;
  issuerOrHost: string;
  clientIdOrBindDn?: string;
  callbackOrBaseDn?: string;
  isEnabled: boolean;
  lastStatus: string;
}

interface RawImportedCredentialDto {
  username?: string;
  account?: string;
  displayName?: string;
  email?: string;
  portalType?: string;
  password?: string;
  initialPassword?: string;
}

interface RawImportSkipErrorDto {
  row?: number;
  line?: number;
  username?: string;
  account?: string;
  reason?: string;
  message?: string;
}

interface NormalizedImportedCredential {
  username: string;
  displayName: string;
  portalType: string;
  initialPassword: string;
}

interface DataImportJobDto {
  id: string;
  fileName: string;
  importedUsers?: number;
  importedCount?: number;
  skippedCount: number;
  summaryText?: string;
  createdAt: string;
  credentials?: RawImportedCredentialDto[];
  errors?: Array<string | RawImportSkipErrorDto>;
}

interface WorkspacePluginDto {
  id: string;
  pluginKey: string;
  name: string;
  version: string;
  description: string;
  entryUrl: string;
  mountPoint: string;
  isEnabled: boolean;
}

export interface PluginLifecycleEventDetail {
  pluginId?: string;
  entryUrl?: string;
  action: "installed" | "updated" | "enabled" | "disabled" | "deleted";
}

const PLUGIN_MOUNT_POINTS = ["sidebar", "toolbar", "context_menu", "editor"] as const;
let isPluginCleanupListenerBound = false;

function ensurePluginSandboxCleanupBound(): void {
  if (isPluginCleanupListenerBound || typeof window === "undefined") return;
  isPluginCleanupListenerBound = true;
  window.addEventListener("docspace:plugins-updated", (ev: Event) => {
    const detail = (ev as CustomEvent<PluginLifecycleEventDetail>).detail;
    if (!detail) return;
    if (detail.action === "disabled" || detail.action === "deleted" || detail.action === "updated") {
      closeOpenPluginSandboxModals(detail.pluginId, detail.entryUrl);
    }
  });
}

export function closeOpenPluginSandboxModals(pluginId?: string, entryUrl?: string): void {
  if (typeof document === "undefined") return;
  const cleanEntry = (entryUrl ?? "").trim();
  const backdrops = Array.from(document.querySelectorAll<HTMLElement>(".ds-modal-backdrop"));
  for (const backdrop of backdrops) {
    const matchedId = backdrop.dataset.pluginId || backdrop.dataset.dsPluginId || "";
    const isIdMatch = Boolean(pluginId && matchedId === pluginId);
    const iframe = backdrop.querySelector<HTMLIFrameElement>("iframe");
    const iframeSrc = iframe?.getAttribute("src") ?? "";
    const isUrlMatch = Boolean(
      cleanEntry && (backdrop.dataset.dsPluginEntryUrl === cleanEntry || (iframeSrc && iframeSrc.startsWith(cleanEntry)))
    );
    if (!isIdMatch && !isUrlMatch) continue;
    if (disposePluginModalByElement(backdrop)) continue;
    const cleanupModal = (backdrop as HTMLElement & { __dsCleanupModal?: () => void }).__dsCleanupModal;
    if (typeof cleanupModal === "function") cleanupModal();
    backdrop.remove();
  }
}

function notifyPluginsUpdated(detail: PluginLifecycleEventDetail): void {
  ensurePluginSandboxCleanupBound();
  if (detail.action === "disabled" || detail.action === "deleted" || detail.action === "updated") {
    closeOpenPluginSandboxModals(detail.pluginId, detail.entryUrl);
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent<PluginLifecycleEventDetail>("docspace:plugins-updated", { detail }));
  }
  notifyPortalOrProfileUpdated();
}

export async function renderAuthProvidersSection(container: HTMLElement, api: DocSpaceApiClient): Promise<void> {
  const sec = document.createElement("section");
  sec.className = "ds-panel-section";
  await fillAuthProvidersCard(sec, api);
  container.appendChild(sec);
}

async function fillAuthProvidersCard(sec: HTMLElement, api: DocSpaceApiClient): Promise<void> {
  const reload = (): void => {
    void fillAuthProvidersCard(sec, api);
  };
  const rawList = await api.request<AuthProviderDto[]>("GET", "/api/v1/admin/auth-providers").catch(() => []);
  const list = Array.isArray(rawList) ? rawList : [];
  const frag = document.createDocumentFragment();
  const head = document.createElement("div");
  head.className = "ds-section-card-head";
  const h3 = Object.assign(document.createElement("h3"), {
    textContent: `${t("docspace.enterpriseExt.ssoTitle")} (${list.length})`
  });
  const addBtn = makeBtn(t("docspace.enterpriseExt.addSsoBtn"), "ds-btn-primary", () => openUpsertAuthProviderModal(api, reload));
  head.append(h3, addBtn);
  frag.appendChild(head);
  if (list.length === 0) {
    frag.appendChild(Object.assign(document.createElement("div"), {
      className: "ds-section-empty-box",
      textContent: t("docspace.admin.emptySsoProviders")
    }));
    sec.replaceChildren(frag);
    return;
  }
  for (const item of list) {
    frag.appendChild(buildAuthProviderRow(api, item, reload));
  }
  sec.replaceChildren(frag);
}

export function isValidHttpOrHttpsUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch (urlErr: unknown) {
    return urlErr instanceof Error ? false : false;
  }
}

function isValidPortNumber1To65535(portText: string): boolean {
  if (!/^[1-9]\d{0,4}$/.test(portText)) return false;
  const num = Number(portText);
  return Number.isInteger(num) && num >= 1 && num <= 65535;
}

function isValidLdapHostAndOptionalPort(authority: string): boolean {
  if (!authority || authority.includes("@") || authority.includes("/")) return false;
  const colonIdx = authority.lastIndexOf(":");
  const hostPart = colonIdx >= 0 ? authority.slice(0, colonIdx) : authority;
  const portPart = colonIdx >= 0 ? authority.slice(colonIdx + 1) : undefined;
  if (!hostPart || hostPart.includes("..")) return false;
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$/.test(hostPart)) return false;
  if (portPart !== undefined && !isValidPortNumber1To65535(portPart)) return false;
  return true;
}

export function isValidLdapEndpoint(rawValue: string): boolean {
  const clean = rawValue.trim();
  if (!clean || /\s/.test(clean) || clean.includes("?") || clean.includes("#")) return false;
  const schemeMatch = /^ldaps?:\/\/([^/]+)(\/.*)?$/i.exec(clean);
  if (schemeMatch) {
    return isValidLdapHostAndOptionalPort(schemeMatch[1] ?? "");
  }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(clean)) return false;
  return isValidLdapHostAndOptionalPort(clean);
}

interface SsoProtocolFieldMeta {
  hintKey: string;
  issuerLabelKey: string;
  issuerPlaceholder: string;
  clientLabelKey: string;
  secretLabelKey: string;
  callbackLabelKey: string;
}

function resolveSsoProtocolFieldMeta(protocol: string): SsoProtocolFieldMeta {
  if (protocol === "saml") {
    return {
      hintKey: "docspace.r11.ssoProtoHintSaml",
      issuerLabelKey: "docspace.r11.ssoSamlIssuerLabel",
      issuerPlaceholder: "https://idp.example.com/metadata.xml",
      clientLabelKey: "docspace.r11.ssoSamlClientLabel",
      secretLabelKey: "docspace.r11.ssoSamlSecretLabel",
      callbackLabelKey: "docspace.r11.ssoSamlCallbackLabel"
    };
  }
  if (protocol === "ldap") {
    return {
      hintKey: "docspace.r11.ssoProtoHintLdap",
      issuerLabelKey: "docspace.r11.ssoLdapIssuerLabel",
      issuerPlaceholder: "ldap.corp.example.com:389",
      clientLabelKey: "docspace.r11.ssoLdapClientLabel",
      secretLabelKey: "docspace.r11.ssoLdapSecretLabel",
      callbackLabelKey: "docspace.r11.ssoLdapCallbackLabel"
    };
  }
  return {
    hintKey: "docspace.r11.ssoProtoHintOidc",
    issuerLabelKey: "docspace.r11.ssoOidcIssuerLabel",
    issuerPlaceholder: "https://idp.example.com",
    clientLabelKey: "docspace.r11.ssoOidcClientLabel",
    secretLabelKey: "docspace.r11.ssoOidcSecretLabel",
    callbackLabelKey: "docspace.r11.ssoOidcCallbackLabel"
  };
}

function applySsoProtocolFieldLabels(
  protocol: string,
  hintEl: HTMLElement,
  issuerField: { wrap: HTMLElement; input: HTMLInputElement },
  clientField: { wrap: HTMLElement; input: HTMLInputElement },
  secretField: { wrap: HTMLElement; input: HTMLInputElement },
  callbackField: { wrap: HTMLElement; input: HTMLInputElement },
  isEditing: boolean
): void {
  const meta = resolveSsoProtocolFieldMeta(protocol);
  hintEl.textContent = t(meta.hintKey);
  const setLabel = (wrap: HTMLElement, labelText: string): void => {
    const labelSpan = wrap.querySelector("span");
    if (labelSpan) labelSpan.textContent = labelText;
  };
  setLabel(issuerField.wrap, t(meta.issuerLabelKey));
  issuerField.input.placeholder = meta.issuerPlaceholder;
  setLabel(clientField.wrap, t(meta.clientLabelKey));
  setLabel(secretField.wrap, t(meta.secretLabelKey));
  secretField.input.placeholder = isEditing ? t("docspace.r11.ssoSecretKeepHint") : "";
  setLabel(callbackField.wrap, t(meta.callbackLabelKey));
}

export function validateSsoFormInputs(
  protocol: string,
  cleanName: string,
  cleanIssuer: string,
  cleanCallback: string,
  cleanClient = "",
  cleanSecret = "",
  isEditing = false
): string {
  if (!cleanName || !cleanIssuer) {
    return t("docspace.r9.requiredFieldError");
  }
  if (protocol === "ldap") {
    if (!isValidLdapEndpoint(cleanIssuer)) {
      return t("docspace.r11.invalidLdapHostError");
    }
    if (!cleanCallback) {
      return t("docspace.r16.ldapBaseDnRequiredErr");
    }
    return "";
  }
  if (!isValidHttpOrHttpsUrl(cleanIssuer)) {
    return t("docspace.r11.invalidHttpUrlError");
  }
  if (cleanCallback && !isValidHttpOrHttpsUrl(cleanCallback)) {
    return t("docspace.r11.invalidHttpUrlError");
  }
  if (protocol === "oidc") {
    if (!cleanClient || (!isEditing && !cleanSecret)) {
      return t("docspace.r16.oidcClientRequiredErr");
    }
  }
  return "";
}

function openUpsertAuthProviderModal(api: DocSpaceApiClient, onSaved: () => void, existing?: AuthProviderDto): void {
  const modalTitle = existing ? t("docspace.r11.editSsoTitle") : t("docspace.enterpriseExt.addSsoBtn");
  const { backdrop, modal } = createStandardModalShell(modalTitle, { widthPx: 520 });
  const initialProto = existing?.protocol || "oidc";
  const protoField = makeLabeledSelect(t("docspace.enterpriseExt.ssoProtocolLabel"), ["oidc", "saml", "ldap"], (val) => val.toUpperCase(), initialProto);
  const protoHintEl = Object.assign(document.createElement("div"), { className: "ds-acl-sub" });
  const nameIn = makeField(t("docspace.enterpriseExt.ssoNameLabel"), existing?.displayName ?? "");
  const issuerIn = makeField(t("docspace.enterpriseExt.ssoIssuerLabel"), existing?.issuerOrHost ?? "", "text", "https://idp.example.com");
  const clientIn = makeField(t("docspace.enterpriseExt.ssoClientLabel"), existing?.clientIdOrBindDn ?? "");
  const secretIn = makeField(t("docspace.enterpriseExt.ssoSecretLabel"), "", "password");
  const baseDnIn = makeField(t("docspace.enterpriseExt.ssoCallbackLabel"), existing?.callbackOrBaseDn ?? "");
  const errEl = Object.assign(document.createElement("div"), { className: "ds-auth-error" });
  const { actions, saveBtn } = buildExtModalActions(backdrop);
  const syncProtoUi = (): void => {
    applySsoProtocolFieldLabels(protoField.select.value, protoHintEl, issuerIn, clientIn, secretIn, baseDnIn, Boolean(existing));
  };
  protoField.select.addEventListener("change", syncProtoUi);
  syncProtoUi();
  modal.append(protoField.wrap, protoHintEl, nameIn.wrap, issuerIn.wrap, clientIn.wrap, secretIn.wrap, baseDnIn.wrap, errEl, actions);

  bindAsyncModalSubmit({
    modal,
    backdrop,
    submitBtn: saveBtn,
    errEl,
    onSubmit: () =>
      submitAuthProviderUpsert(
        api,
        existing,
        protoField.select.value,
        nameIn.input.value,
        issuerIn.input.value,
        clientIn.input.value,
        secretIn.input.value,
        baseDnIn.input.value,
        errEl,
        onSaved
      )
  });
}

async function submitAuthProviderUpsert(
  api: DocSpaceApiClient,
  existing: AuthProviderDto | undefined,
  protocol: string,
  rawName: string,
  rawIssuer: string,
  rawClient: string,
  rawSecret: string,
  rawCallback: string,
  errEl: HTMLElement,
  onSaved: () => void
): Promise<boolean> {
  const cleanName = rawName.trim();
  const cleanIssuer = rawIssuer.trim();
  const cleanClient = rawClient.trim();
  const cleanSecret = rawSecret.trim();
  const cleanCallback = rawCallback.trim();
  const validationErr = validateSsoFormInputs(
    protocol,
    cleanName,
    cleanIssuer,
    cleanCallback,
    cleanClient,
    cleanSecret,
    Boolean(existing)
  );
  if (validationErr) {
    errEl.textContent = validationErr;
    return false;
  }
  const payload: Record<string, unknown> = {
    protocol,
    displayName: cleanName,
    issuerOrHost: cleanIssuer,
    clientIdOrBindDn: cleanClient,
    callbackOrBaseDn: cleanCallback,
    isEnabled: existing ? existing.isEnabled : true
  };
  if (!existing || cleanSecret) {
    payload.clientSecret = cleanSecret;
  }
  if (existing) {
    await api.request("PATCH", `/api/v1/admin/auth-providers/${encodeURIComponent(existing.id)}`, payload);
    showDocSpaceToast(t("docspace.admin.settingsSavedToast"), false);
  } else {
    await api.request("POST", "/api/v1/admin/auth-providers", payload);
  }
  onSaved();
  return true;
}

function buildExtModalActions(backdrop: HTMLElement): { actions: HTMLElement; saveBtn: HTMLButtonElement } {
  const actions = document.createElement("div");
  actions.className = "ds-modal-actions";
  const cancelBtn = makeBtn(t("docspace.actions.cancel"), "ds-btn-ghost", () => backdrop.remove());
  const saveBtn = makeBtn(t("docspace.actions.save"), "ds-btn-primary", () => undefined);
  actions.append(cancelBtn, saveBtn);
  return { actions, saveBtn };
}

function buildAuthProviderTestButton(
  api: DocSpaceApiClient,
  item: AuthProviderDto,
  onMutated: () => void
): HTMLButtonElement {
  const label = item.protocol === "ldap" ? t("docspace.admin.testLdapConnBtn") : t("docspace.aiMcp.testConnBtn");
  const testBtn = makeBtn(label, "ds-btn-secondary", () => {
    runWithButtonBusy(
      testBtn,
      async () => {
        const res = await api.request<{ status?: string; message?: string; error?: string }>(
          "POST",
          `/api/v1/admin/auth-providers/${encodeURIComponent(item.id)}/test`
        );
        const normalizedStatus = (res?.status || "ok").trim().toLowerCase();
        const isFailure = normalizedStatus === "error" || normalizedStatus === "failed" || normalizedStatus === "fail";
        const feedback =
          res?.error ||
          res?.message ||
          (isFailure ? formatConnectionStatus("error") : t("docspace.r11.ssoConnTestSuccessToast"));
        showDocSpaceToast(feedback, isFailure);
        onMutated();
      },
      (err: unknown) => {
        const errMsg = err instanceof Error && err.message ? err.message : t("docspace.admin.operationFailed");
        showDocSpaceToast(errMsg, true);
        onMutated();
      }
    );
  });
  testBtn.dataset.action = "test-sso-conn";
  return testBtn;
}

function buildLdapDirectorySyncButton(
  api: DocSpaceApiClient,
  item: AuthProviderDto,
  onMutated: () => void
): HTMLButtonElement {
  const syncBtn = makeBtn(t("docspace.admin.syncLdapBtn"), "ds-btn-secondary", () => {
    runWithButtonBusy(
      syncBtn,
      async () => {
        const res = await api.request<{ status?: string; message?: string; error?: string }>(
          "POST",
          `/api/v1/admin/auth-providers/${encodeURIComponent(item.id)}/sync-ldap`
        );
        const isFailure = (res?.status || "").trim().toLowerCase() === "error";
        const feedback = res?.error || res?.message || t("docspace.r16.ldapSyncSuccessToast");
        showDocSpaceToast(feedback, isFailure);
        onMutated();
      },
      (err: unknown) => {
        const errMsg = err instanceof Error && err.message ? err.message : t("docspace.admin.operationFailed");
        showDocSpaceToast(errMsg, true);
        onMutated();
      }
    );
  });
  syncBtn.dataset.action = "sync-ldap";
  return syncBtn;
}

function buildAuthProviderRow(api: DocSpaceApiClient, item: AuthProviderDto, onMutated: () => void): HTMLElement {
  const row = document.createElement("div");
  row.className = "ds-kv-row";
  const statusTag = item.isEnabled ? t("docspace.admin.statusEnabled") : t("docspace.admin.statusDisabled");
  const infoText = `[${item.protocol.toUpperCase()}] ${item.displayName} · ${item.issuerOrHost} (${statusTag} · ${formatConnectionStatus(item.lastStatus)})`;
  const info = Object.assign(document.createElement("span"), { textContent: infoText, title: infoText });
  const btns = Object.assign(document.createElement("div"), { className: "ds-toolbar-group" });
  btns.appendChild(buildAuthProviderTestButton(api, item, onMutated));
  if (item.protocol === "ldap") {
    btns.appendChild(buildLdapDirectorySyncButton(api, item, onMutated));
  }
  const editBtn = makeBtn(t("docspace.contextMenu.edit"), "ds-btn-secondary", () => openUpsertAuthProviderModal(api, onMutated, item));
  const toggleBtn = makeBtn(item.isEnabled ? t("docspace.devtools.disableBtn") : t("docspace.devtools.enableBtn"), "ds-btn-ghost", () => {
    runWithButtonBusy(toggleBtn, async () => {
      await api.request("PATCH", `/api/v1/admin/auth-providers/${encodeURIComponent(item.id)}`, { isEnabled: !item.isEnabled });
      onMutated();
    });
  });
  btns.append(
    editBtn,
    toggleBtn,
    makeBtn(t("docspace.contextMenu.delete"), "ds-btn-danger", () => confirmDeleteAuthProvider(api, item, onMutated))
  );
  row.append(info, btns);
  return row;
}

function confirmDeleteAuthProvider(api: DocSpaceApiClient, item: AuthProviderDto, onMutated: () => void): void {
  openConfirmDangerModal(
    t("docspace.contextMenu.delete"),
    t("docspace.actions.purgeConfirmDesc", { name: item.displayName }),
    t("docspace.contextMenu.delete"),
    async () => {
      await api.request("DELETE", `/api/v1/admin/auth-providers/${encodeURIComponent(item.id)}`);
      onMutated();
    }
  );
}

export async function renderDataImportSection(container: HTMLElement, api: DocSpaceApiClient): Promise<void> {
  const sec = document.createElement("section");
  sec.className = "ds-panel-section";
  const fill = async (): Promise<void> => {
    const rawJobs = await api.request<DataImportJobDto[]>("GET", "/api/v1/admin/data-imports").catch(() => []);
    const jobs = Array.isArray(rawJobs) ? rawJobs : [];
    const frag = document.createDocumentFragment();
    const h3 = Object.assign(document.createElement("h3"), { textContent: t("docspace.enterpriseExt.importTitle") });
    const desc = Object.assign(document.createElement("p"), { className: "ds-acl-sub", textContent: t("docspace.enterpriseExt.importDesc") });
    const statusEl = Object.assign(document.createElement("div"), { className: "ds-acl-sub" });
    const bar = buildDataImportUploadBar(api, statusEl, () => void fill());
    frag.append(h3, desc, bar, statusEl);
    const tzName = getCachedPortalTimezone();
    for (const job of jobs) {
      frag.appendChild(buildDataImportHistoryRow(job, tzName));
    }
    sec.replaceChildren(frag);
  };
  await fill();
  container.appendChild(sec);
}

function buildDataImportHistoryRow(job: DataImportJobDto, tzName: string): HTMLElement {
  const row = document.createElement("div");
  row.className = "ds-kv-row";
  const localizedSummary = formatDataImportSummary(job);
  const textSpan = Object.assign(document.createElement("span"), {
    textContent: `${job.fileName} · ${localizedSummary} · ${formatDateTimeInPortalTimezone(job.createdAt, tzName)}`
  });
  row.appendChild(textSpan);
  const skipErrors = normalizeImportSkipErrors(job.errors);
  if ((job.skippedCount ?? 0) > 0 || skipErrors.length > 0 || Boolean(job.summaryText)) {
    const detailBtn = makeBtn(t("docspace.r11.csvViewJobDetailBtn"), "ds-btn-ghost ds-btn-xs", () => {
      openCsvImportReceiptModal(`${job.fileName} · ${localizedSummary}`, [], skipErrors);
    });
    detailBtn.dataset.action = "csv-job-detail";
    row.appendChild(detailBtn);
  }
  return row;
}

function formatDataImportSummary(job: DataImportJobDto): string {
  const imported = job.importedCount ?? job.importedUsers;
  if (typeof imported === "number") {
    return t("docspace.enterpriseExt.importResultToastFmt", {
      imported,
      skipped: job.skippedCount ?? 0
    });
  }
  return job.summaryText || t("docspace.admin.actionDoneToast");
}

export type CsvDecodedResult =
  | { ok: true; text: string; encoding: "utf-8" | "gb18030" }
  | { ok: false; errorMessage: string };

export function decodeCsvArrayBufferStrict(buffer: ArrayBuffer): CsvDecodedResult {
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < bytes.length; i += 1) {
    if (bytes[i] === 0) {
      return { ok: false, errorMessage: t("docspace.r13.csvInvalidEncodingErr") };
    }
  }
  const utf8Text = tryDecodeWithEncoding(bytes, "utf-8");
  if (utf8Text !== null) {
    return { ok: true, text: utf8Text, encoding: "utf-8" };
  }
  const gbText = tryDecodeWithEncoding(bytes, "gb18030");
  if (gbText !== null) {
    return { ok: true, text: gbText, encoding: "gb18030" };
  }
  return { ok: false, errorMessage: t("docspace.r13.csvInvalidEncodingErr") };
}

function tryDecodeWithEncoding(bytes: Uint8Array, label: "utf-8" | "gb18030"): string | null {
  try {
    const decoder = new TextDecoder(label, { fatal: true });
    const raw = decoder.decode(bytes);
    const clean = raw.startsWith("\uFEFF") ? raw.slice(1) : raw;
    if (clean.includes("\u0000") || clean.includes("\uFFFD")) {
      return null;
    }
    return clean;
  } catch (decodeErr: unknown) {
    return decodeErr instanceof Error ? null : null;
  }
}

interface CsvScanState {
  physicalLine: number;
  inQuotes: boolean;
  quoteOpenLine: number;
  atFieldStart: boolean;
  afterClosingQuote: boolean;
  lineHasComma: boolean;
  lineHasSemicolon: boolean;
}

export function precheckCsvRfc4180Syntax(csvText: string): string {
  const normalized = csvText.startsWith("\uFEFF") ? csvText.slice(1) : csvText;
  if (normalized.trim().length === 0) {
    return t("docspace.r13.csvEmptyContentErr");
  }
  const state = createInitialCsvScanState();
  for (let i = 0; i < normalized.length; i += 1) {
    const step = consumeNextCsvChar(state, normalized, i);
    i = step.nextIndex;
    if (step.errorText) return step.errorText;
  }
  if (state.inQuotes) {
    return t("docspace.r13.csvUnclosedQuoteErr", { line: state.quoteOpenLine });
  }
  if (!state.lineHasComma && state.lineHasSemicolon) {
    return t("docspace.r13.csvSemicolonDelimiterErr", { line: state.physicalLine });
  }
  return "";
}

function createInitialCsvScanState(): CsvScanState {
  return {
    physicalLine: 1,
    inQuotes: false,
    quoteOpenLine: 1,
    atFieldStart: true,
    afterClosingQuote: false,
    lineHasComma: false,
    lineHasSemicolon: false
  };
}

function consumeNextCsvChar(
  state: CsvScanState,
  normalized: string,
  index: number
): { nextIndex: number; errorText: string } {
  const ch = normalized[index]!;
  const nextCh = normalized[index + 1];
  if (ch === "\r" || ch === "\n") {
    const nextIndex = ch === "\r" && nextCh === "\n" ? index + 1 : index;
    return { nextIndex, errorText: advanceCsvNewlineState(state) };
  }
  if (state.inQuotes) {
    if (ch !== "\"") return { nextIndex: index, errorText: "" };
    if (nextCh === "\"") return { nextIndex: index + 1, errorText: "" };
    state.inQuotes = false;
    state.afterClosingQuote = true;
    return { nextIndex: index, errorText: "" };
  }
  return { nextIndex: index, errorText: advanceCsvUnquotedChar(state, ch) };
}

function advanceCsvNewlineState(state: CsvScanState): string {
  if (!state.inQuotes) {
    if (!state.lineHasComma && state.lineHasSemicolon) {
      return t("docspace.r13.csvSemicolonDelimiterErr", { line: state.physicalLine });
    }
    state.atFieldStart = true;
    state.afterClosingQuote = false;
    state.lineHasComma = false;
    state.lineHasSemicolon = false;
  }
  state.physicalLine += 1;
  return "";
}

function advanceCsvUnquotedChar(state: CsvScanState, ch: string): string {
  if (state.afterClosingQuote) {
    if (ch === ",") {
      state.lineHasComma = true;
      state.atFieldStart = true;
      state.afterClosingQuote = false;
      return "";
    }
    if (ch === " " || ch === "\t") return "";
    return t("docspace.r13.csvUnclosedQuoteErr", { line: state.physicalLine });
  }
  if (ch === "\"") {
    if (!state.atFieldStart) {
      return t("docspace.r13.csvUnclosedQuoteErr", { line: state.physicalLine });
    }
    state.inQuotes = true;
    state.quoteOpenLine = state.physicalLine;
    state.atFieldStart = false;
    return "";
  }
  if (ch === ",") {
    state.lineHasComma = true;
    state.atFieldStart = true;
    return "";
  }
  if (ch === ";") {
    state.lineHasSemicolon = true;
    state.atFieldStart = false;
    return "";
  }
  if (ch !== " " && ch !== "\t") {
    state.atFieldStart = false;
  }
  return "";
}

async function readPickedCsvArrayBuffer(picked: File): Promise<ArrayBuffer> {
  if (typeof picked.arrayBuffer === "function") {
    return picked.arrayBuffer();
  }
  return new Response(picked).arrayBuffer();
}

function buildDataImportUploadBar(api: DocSpaceApiClient, statusEl: HTMLElement, onImported: () => void): HTMLElement {
  const fileIn = document.createElement("input");
  fileIn.type = "file";
  fileIn.accept = ".csv,text/csv";
  fileIn.style.display = "none";
  const uploadBtn = makeBtn(t("docspace.enterpriseExt.uploadCsvBtn"), "ds-btn-primary", () => fileIn.click());
  fileIn.addEventListener("change", () => {
    const picked = fileIn.files?.[0];
    fileIn.value = "";
    if (!picked) return;
    if (picked.size > MAX_CSV_IMPORT_BYTES) {
      reportCsvPrecheckError(statusEl, t("docspace.r11.csvFileTooLargeError"));
      return;
    }
    runWithButtonBusy(uploadBtn, async () => {
      const rawBuffer = await readPickedCsvArrayBuffer(picked);
      const decoded = decodeCsvArrayBufferStrict(rawBuffer);
      if (!decoded.ok) {
        reportCsvPrecheckError(statusEl, decoded.errorMessage);
        return;
      }
      const syntaxErr = precheckCsvRfc4180Syntax(decoded.text);
      if (syntaxErr) {
        reportCsvPrecheckError(statusEl, syntaxErr);
        return;
      }
      const job = await api.request<DataImportJobDto>("POST", "/api/v1/admin/data-imports/csv-users", {
        fileName: picked.name,
        csvText: decoded.text
      });
      presentCsvImportCompletion(job, statusEl);
      onImported();
    });
  });
  const bar = Object.assign(document.createElement("div"), { className: "ds-toolbar-group" });
  bar.append(
    uploadBtn,
    makeBtn(t("docspace.enterpriseExt.downloadCsvTplBtn"), "ds-btn-secondary", () => downloadSampleUsersCsv()),
    fileIn
  );
  return bar;
}

function reportCsvPrecheckError(statusEl: HTMLElement, errMsg: string): void {
  statusEl.className = "ds-auth-error";
  statusEl.textContent = errMsg;
  showDocSpaceToast(errMsg, true);
}

function presentCsvImportCompletion(job: DataImportJobDto, statusEl: HTMLElement): void {
  const summaryText = formatDataImportSummary(job);
  const importedCount = job.importedCount ?? job.importedUsers ?? 0;
  const isZeroImported = importedCount <= 0;
  statusEl.className = isZeroImported ? "ds-auth-error" : "ds-acl-sub";
  statusEl.textContent = summaryText;
  showDocSpaceToast(summaryText, isZeroImported);
  const credentials = normalizeImportedCredentials(job.credentials);
  const skipErrors = normalizeImportSkipErrors(job.errors);
  if (credentials.length > 0 || skipErrors.length > 0) {
    openCsvImportReceiptModal(summaryText, credentials, skipErrors);
  }
}

function normalizeImportedCredentials(rawList: RawImportedCredentialDto[] | undefined): NormalizedImportedCredential[] {
  if (!Array.isArray(rawList)) return [];
  const items: NormalizedImportedCredential[] = [];
  for (const item of rawList) {
    const username = (item.username || item.account || item.email || "").trim();
    const initialPassword = (item.initialPassword || item.password || "").trim();
    if (!username && !initialPassword) continue;
    items.push({
      username: username || "-",
      displayName: (item.displayName || username || "-").trim(),
      portalType: (item.portalType || "user").trim(),
      initialPassword
    });
  }
  return items;
}

function normalizeImportSkipErrors(rawErrors: Array<string | RawImportSkipErrorDto> | undefined): string[] {
  if (!Array.isArray(rawErrors)) return [];
  const results: string[] = [];
  for (const entry of rawErrors) {
    if (typeof entry === "string") {
      const clean = entry.trim();
      if (clean) results.push(clean);
      continue;
    }
    const rowTag = entry.row ?? entry.line;
    const acct = (entry.username || entry.account || "").trim();
    const reason = (entry.reason || entry.message || "").trim();
    const prefix = [rowTag ? `#${rowTag}` : "", acct].filter(Boolean).join(" ");
    const formatted = prefix && reason ? `${prefix}: ${reason}` : prefix || reason;
    if (formatted) results.push(formatted);
  }
  return results;
}

function openCsvImportReceiptModal(
  summaryText: string,
  credentials: readonly NormalizedImportedCredential[],
  skipErrors: readonly string[]
): void {
  const { backdrop, modal } = createStandardModalShell(t("docspace.enterpriseExt.importReceiptTitle"), { widthPx: 680 });
  const summaryEl = Object.assign(document.createElement("p"), { className: "ds-acl-sub", textContent: summaryText });
  summaryEl.style.margin = "0";
  modal.appendChild(summaryEl);
  if (credentials.length > 0) {
    const notice = Object.assign(document.createElement("div"), {
      className: "ds-auth-banner",
      textContent: t("docspace.enterpriseExt.importReceiptOnceNotice")
    });
    modal.append(notice, buildCredentialsReceiptTableSection(credentials));
  }
  if (skipErrors.length > 0) {
    modal.appendChild(buildSkipErrorsReceiptSection(skipErrors));
  }
  modal.appendChild(buildReceiptModalActions(backdrop, credentials));
}

function buildCredentialsReceiptTableSection(credentials: readonly NormalizedImportedCredential[]): HTMLElement {
  const wrap = Object.assign(document.createElement("div"), { className: "ds-modal-form-stack" });
  const title = Object.assign(document.createElement("h4"), {
    textContent: t("docspace.enterpriseExt.importCredentialsSectionTitle", { count: credentials.length })
  });
  const tableWrap = Object.assign(document.createElement("div"), { className: "ds-ai-md-table-wrap ds-import-receipt-scroll" });
  const table = Object.assign(document.createElement("table"), { className: "ds-ai-md-table" });
  const thead = document.createElement("thead");
  const headRow = document.createElement("tr");
  for (const label of [
    t("docspace.auth.loginAccountLabel"),
    t("docspace.auth.displayNameLabel"),
    t("docspace.admin.colPortalRole"),
    t("docspace.enterpriseExt.importColInitialPassword")
  ]) {
    headRow.appendChild(Object.assign(document.createElement("th"), { textContent: label }));
  }
  thead.appendChild(headRow);
  const tbody = document.createElement("tbody");
  for (const cred of credentials) {
    tbody.appendChild(buildSingleCredentialTableRow(cred));
  }
  table.append(thead, tbody);
  tableWrap.appendChild(table);
  wrap.append(title, tableWrap);
  return wrap;
}

function buildSingleCredentialTableRow(cred: NormalizedImportedCredential): HTMLTableRowElement {
  const tr = document.createElement("tr");
  const roleKey = `docspace.portalRoles.${cred.portalType}`;
  const localizedRole = t(roleKey) !== roleKey ? t(roleKey) : cred.portalType;
  const pwdCell = document.createElement("td");
  pwdCell.appendChild(Object.assign(document.createElement("code"), {
    className: "ds-ai-md-code",
    textContent: cred.initialPassword
  }));
  tr.append(
    Object.assign(document.createElement("td"), { textContent: cred.username }),
    Object.assign(document.createElement("td"), { textContent: cred.displayName }),
    Object.assign(document.createElement("td"), { textContent: localizedRole }),
    pwdCell
  );
  return tr;
}

function buildSkipErrorsReceiptSection(skipErrors: readonly string[]): HTMLElement {
  const wrap = Object.assign(document.createElement("div"), { className: "ds-modal-form-stack" });
  const title = Object.assign(document.createElement("h4"), {
    textContent: t("docspace.enterpriseExt.importErrorsSectionTitle", { count: skipErrors.length })
  });
  const list = Object.assign(document.createElement("div"), { className: "ds-list-stack ds-import-receipt-scroll" });
  for (const reason of skipErrors) {
    const row = Object.assign(document.createElement("div"), { className: "ds-kv-row" });
    row.appendChild(Object.assign(document.createElement("span"), { textContent: reason, title: reason }));
    list.appendChild(row);
  }
  wrap.append(title, list);
  return wrap;
}

function buildReceiptModalActions(
  backdrop: HTMLElement,
  credentials: readonly NormalizedImportedCredential[]
): HTMLElement {
  const actions = Object.assign(document.createElement("div"), { className: "ds-modal-actions" });
  actions.style.flexWrap = "wrap";
  if (credentials.length > 0) {
    const copyAllBtn = makeBtn(t("docspace.enterpriseExt.copyAllCredentialsBtn"), "ds-btn-secondary", () => {
      const plainLines = credentials.map((item) => `${item.username}\t${item.displayName}\t${item.initialPassword}`);
      const tableEl = backdrop.querySelector<HTMLElement>(".ds-ai-md-table");
      void copyTextAndNotify(plainLines.join("\n"), {
        fallbackSelectEl: tableEl,
        onCopied: () => {
          copyAllBtn.textContent = t("docspace.admin.copySuccess");
        }
      });
    });
    const downloadCsvBtn = makeBtn(t("docspace.enterpriseExt.downloadCredentialsCsvBtn"), "ds-btn-secondary", () => {
      const rows = ["username,displayName,portalType,initialPassword"];
      for (const item of credentials) {
        rows.push([item.username, item.displayName, item.portalType, item.initialPassword].map(escapeCsvCell).join(","));
      }
      triggerCsvDownloadBlob(`\uFEFF${rows.join("\n")}\n`, "docspace_initial_credentials.csv");
    });
    actions.append(copyAllBtn, downloadCsvBtn);
  }
  actions.appendChild(makeBtn(t("docspace.actions.confirm"), "ds-btn-primary", () => backdrop.remove()));
  return actions;
}

export function escapeCsvCell(rawVal: string): string {
  const formulaGuarded = sanitizeCsvFormulaCell(rawVal);
  if (/[",\r\n]/.test(formulaGuarded)) {
    return `"${formulaGuarded.replace(/"/g, "\"\"")}"`;
  }
  return formulaGuarded;
}

function triggerCsvDownloadBlob(csvContent: string, fileName: string): void {
  const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8" });
  triggerSafeBlobDownload(blob, fileName);
}

function downloadSampleUsersCsv(): void {
  const csvBody = `\uFEFFusername,displayName,email,portalType,password\n${t("docspace.r7.sampleCsvRows")}\n`;
  triggerCsvDownloadBlob(csvBody, "docspace_users_template.csv");
}

export async function renderPluginsManagerSection(container: HTMLElement, api: DocSpaceApiClient): Promise<void> {
  ensurePluginSandboxCleanupBound();
  const sec = document.createElement("section");
  sec.className = "ds-panel-section";
  await fillPluginsManagerCard(sec, api);
  container.appendChild(sec);
}

async function fillPluginsManagerCard(sec: HTMLElement, api: DocSpaceApiClient): Promise<void> {
  const reload = (): void => {
    void fillPluginsManagerCard(sec, api);
  };
  const rawPlugins = await api.request<WorkspacePluginDto[]>("GET", "/api/v1/plugins").catch(() => []);
  const plugins = Array.isArray(rawPlugins) ? rawPlugins : [];
  const frag = document.createDocumentFragment();
  const head = document.createElement("div");
  head.className = "ds-section-card-head";
  const h3 = Object.assign(document.createElement("h3"), {
    textContent: `${t("docspace.enterpriseExt.pluginsTitle")} (${plugins.length})`
  });
  const addBtn = makeBtn(t("docspace.enterpriseExt.installPluginBtn"), "ds-btn-primary", () => openUpsertPluginModal(api, reload));
  head.append(h3, addBtn);
  frag.appendChild(head);
  if (plugins.length === 0) {
    frag.appendChild(Object.assign(document.createElement("div"), {
      className: "ds-section-empty-box",
      textContent: t("docspace.admin.emptyPlugins")
    }));
    sec.replaceChildren(frag);
    return;
  }
  for (const item of plugins) {
    frag.appendChild(buildPluginRow(api, item, reload));
  }
  sec.replaceChildren(frag);
}

function formatPluginMountPointLabel(rawMount: string): string {
  const i18nKey = `docspace.enterpriseExt.mountPoint_${rawMount}`;
  const resolved = t(i18nKey);
  return resolved !== i18nKey ? resolved : rawMount;
}

export function isValidPluginKey(rawKey: string): boolean {
  const clean = rawKey.trim();
  if (!clean || clean.length > 128 || clean.includes("..")) return false;
  return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(clean);
}

function openUpsertPluginModal(api: DocSpaceApiClient, onSaved: () => void, existing?: WorkspacePluginDto): void {
  const modalTitle = existing ? t("docspace.enterpriseExt.editPluginTitle") : t("docspace.enterpriseExt.installPluginBtn");
  const { backdrop, modal } = createStandardModalShell(modalTitle, { widthPx: 500 });
  const keyIn = makeField(t("docspace.enterpriseExt.pluginKeyLabel"), existing?.pluginKey ?? "", "text", "com.corp.approval");
  keyIn.input.dataset.field = "pluginKey";
  if (existing) keyIn.input.readOnly = true;
  const nameIn = makeField(t("docspace.enterpriseExt.pluginNameLabel"), existing?.name ?? "");
  const verIn = makeField(t("docspace.enterpriseExt.pluginVerLabel"), existing?.version ?? "1.0.0");
  const descIn = makeField(
    t("docspace.r16.pluginDescLabel"),
    existing?.description ?? "",
    "text",
    t("docspace.r16.pluginDescPlaceholder")
  );
  descIn.input.dataset.field = "description";
  const urlIn = makeField(t("docspace.enterpriseExt.pluginUrlLabel"), existing?.entryUrl ?? "", "text", "https://plugins.example.com/app.js");
  const mountField = makeLabeledSelect(t("docspace.enterpriseExt.pluginMountPointLabel"), PLUGIN_MOUNT_POINTS, formatPluginMountPointLabel, existing?.mountPoint ?? "sidebar");
  const errEl = Object.assign(document.createElement("div"), { className: "ds-auth-error" });
  const { actions, saveBtn } = buildExtModalActions(backdrop);
  modal.append(keyIn.wrap, nameIn.wrap, verIn.wrap, descIn.wrap, urlIn.wrap, mountField.wrap, errEl, actions);

  bindAsyncModalSubmit({
    modal,
    backdrop,
    submitBtn: saveBtn,
    errEl,
    onSubmit: () =>
      submitPluginUpsert(
        api,
        existing,
        keyIn.input.value,
        nameIn.input.value,
        verIn.input.value,
        descIn.input.value,
        urlIn.input.value,
        mountField.select.value,
        errEl,
        onSaved
      )
  });
}

async function submitPluginUpsert(
  api: DocSpaceApiClient,
  existing: WorkspacePluginDto | undefined,
  rawKey: string,
  rawName: string,
  rawVer: string,
  rawDesc: string,
  rawUrl: string,
  mountPoint: string,
  errEl: HTMLElement,
  onSaved: () => void
): Promise<boolean> {
  const cleanKey = rawKey.trim();
  const cleanName = rawName.trim();
  const cleanUrl = rawUrl.trim();
  if (!cleanKey || !cleanName || !cleanUrl) {
    errEl.textContent = t("docspace.r9.requiredFieldError");
    return false;
  }
  if (!isValidPluginKey(cleanKey)) {
    errEl.textContent = t("docspace.r16.invalidPluginKeyErr");
    return false;
  }
  if (!isValidHttpOrHttpsUrl(cleanUrl)) {
    errEl.textContent = t("docspace.r11.invalidHttpUrlError");
    return false;
  }
  const payload = {
    pluginKey: cleanKey,
    name: cleanName,
    version: rawVer.trim() || "1.0.0",
    description: rawDesc.trim(),
    entryUrl: cleanUrl,
    mountPoint,
    isEnabled: existing ? existing.isEnabled : true
  };
  if (existing) {
    await api.request("PATCH", `/api/v1/plugins/${encodeURIComponent(existing.id)}`, payload);
    notifyPluginsUpdated({ pluginId: existing.id, entryUrl: existing.entryUrl, action: "updated" });
  } else {
    await api.request("POST", "/api/v1/plugins", payload);
    notifyPluginsUpdated({ entryUrl: cleanUrl, action: "installed" });
  }
  onSaved();
  return true;
}

function buildPluginRow(api: DocSpaceApiClient, item: WorkspacePluginDto, onMutated: () => void): HTMLElement {
  const row = document.createElement("div");
  row.className = "ds-kv-row";
  const statusTag = item.isEnabled ? t("docspace.admin.statusEnabled") : t("docspace.admin.statusDisabled");
  const mountLabel = formatPluginMountPointLabel(item.mountPoint);
  const descSuffix = item.description?.trim() ? ` · ${item.description.trim()}` : "";
  const infoText = `[${statusTag}] ${item.name} (${item.pluginKey} v${item.version}) · ${mountLabel}${descSuffix}`;
  const info = Object.assign(document.createElement("span"), { textContent: infoText, title: infoText });
  const btns = Object.assign(document.createElement("div"), { className: "ds-toolbar-group" });
  const toggleBtn = makeBtn(item.isEnabled ? t("docspace.devtools.disableBtn") : t("docspace.devtools.enableBtn"), "ds-btn-ghost", () => {
    const nextEnabled = !item.isEnabled;
    runWithButtonBusy(toggleBtn, async () => {
      await api.request("PATCH", `/api/v1/plugins/${encodeURIComponent(item.id)}`, { isEnabled: nextEnabled });
      notifyPluginsUpdated({ pluginId: item.id, entryUrl: item.entryUrl, action: nextEnabled ? "enabled" : "disabled" });
      onMutated();
    });
  });
  btns.append(
    makeBtn(t("docspace.contextMenu.edit"), "ds-btn-secondary", () => openUpsertPluginModal(api, onMutated, item)),
    toggleBtn,
    makeBtn(t("docspace.contextMenu.delete"), "ds-btn-danger", () => confirmDeletePlugin(api, item, onMutated))
  );
  row.append(info, btns);
  return row;
}

function confirmDeletePlugin(api: DocSpaceApiClient, item: WorkspacePluginDto, onMutated: () => void): void {
  openConfirmDangerModal(
    t("docspace.contextMenu.delete"),
    t("docspace.actions.purgeConfirmDesc", { name: item.name }),
    t("docspace.contextMenu.delete"),
    async () => {
      await api.request("DELETE", `/api/v1/plugins/${encodeURIComponent(item.id)}`);
      notifyPluginsUpdated({ pluginId: item.id, entryUrl: item.entryUrl, action: "deleted" });
      onMutated();
    }
  );
}

function makeLabeledSelect(
  labelText: string,
  options: readonly string[],
  formatLabel: (val: string) => string,
  defaultValue = ""
): { wrap: HTMLElement; select: HTMLSelectElement } {
  const wrap = Object.assign(document.createElement("label"), { className: "ds-field" });
  const span = Object.assign(document.createElement("span"), { textContent: labelText });
  const sel = document.createElement("select");
  sel.className = "ds-select";
  for (const item of options) {
    const opt = document.createElement("option");
    opt.value = item;
    opt.textContent = formatLabel(item);
    opt.selected = item === defaultValue;
    sel.appendChild(opt);
  }
  wrap.append(span, sel);
  return { wrap, select: sel };
}

function makeField(labelText: string, value: string, type = "text", placeholder = ""): { wrap: HTMLElement; input: HTMLInputElement } {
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

function makeBtn(label: string, variant: string, onClick: () => void): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = `ds-btn ${variant}`;
  btn.textContent = label;
  btn.addEventListener("click", onClick);
  return btn;
}
