import { t } from "../i18n/core";
import { bindAsyncModalSubmit, createStandardModalShell, runWithButtonBusy } from "./adminModals";
import type { DocSpaceApiClient } from "./apiClient";
import { notifyRequestError, showDocSpaceToast } from "./floatingProgress";
import type { UserProfile } from "./types";

export interface RoomAgentConfigDto {
  systemPrompt: string;
  modelOverride: string;
  temperature: number;
  enabledMcpIds: string[];
}

export interface AiTaskAndSearchSettingsDto {
  taskModels: Record<string, string>;
  webSearch: {
    enabled: boolean;
    provider: string;
    endpointUrl: string;
  };
}

export type WorkspaceThemeMode = "light" | "dark" | "high-contrast" | "system";
export type ResolvedWorkspaceTheme = "light" | "dark" | "high-contrast";

export interface UserPreferencesDto {
  themeMode: WorkspaceThemeMode;
  notifyPrefs: Record<string, boolean>;
}

const THEME_STORAGE_KEY = "ds_theme_mode";
const HIGH_CONTRAST_STYLE_ID = "ds-high-contrast-theme-vars";
let boundMatchMediaFn: typeof window.matchMedia | null = null;
let activeSystemMediaQueryList: MediaQueryList | null = null;
let inMemoryThemeMode: WorkspaceThemeMode = "light";
let isThemeStorageListenerBound = false;
let isExplicitSessionThemeLocked = false;

export function normalizeThemeMode(raw: unknown): WorkspaceThemeMode | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().toLowerCase();
  if (trimmed === "light" || trimmed === "dark" || trimmed === "system") {
    return trimmed;
  }
  if (trimmed === "auto") return "system";
  if (trimmed === "high-contrast" || trimmed === "high_contrast" || trimmed === "contrast") {
    return "high-contrast";
  }
  return null;
}

export function lockExplicitSessionTheme(locked = true): void {
  isExplicitSessionThemeLocked = locked;
}

export function isSessionThemeExplicitlyLocked(): boolean {
  return isExplicitSessionThemeLocked;
}

export function getSavedWorkspaceThemeMode(): WorkspaceThemeMode {
  try {
    const raw = localStorage.getItem(THEME_STORAGE_KEY);
    return normalizeThemeMode(raw) ?? inMemoryThemeMode;
  } catch (err: unknown) {
    if (err instanceof Error && err.message.length < 0) return "light";
    return inMemoryThemeMode;
  }
}

function ensureHighContrastThemeStylesheet(isEnabled: boolean): void {
  if (typeof document === "undefined" || !document.head) return;
  const existing = document.getElementById(HIGH_CONTRAST_STYLE_ID);
  if (!isEnabled) {
    existing?.remove();
    return;
  }
  if (existing) return;
  const styleEl = document.createElement("style");
  styleEl.id = HIGH_CONTRAST_STYLE_ID;
  styleEl.textContent = [
    'html[data-ds-theme="high-contrast"] {',
    "  --ds-bg: #000000; --ds-surface: #0a0a0a; --ds-surface-hover: #171717;",
    "  --ds-text: #ffffff; --ds-text-sub: #fde047; --ds-border: #ffffff;",
    "  --ds-primary: #38bdf8; --ds-primary-hover: #7dd3fc; color-scheme: dark;",
    "}",
    'html[data-ds-theme="high-contrast"] .ds-btn,',
    'html[data-ds-theme="high-contrast"] .ds-input,',
    'html[data-ds-theme="high-contrast"] .ds-modal {',
    "  border-color: #ffffff; color: #ffffff; background-color: #000000;",
    "}"
  ].join("\n");
  document.head.appendChild(styleEl);
}

function applyResolvedThemeAttribute(mode: WorkspaceThemeMode): void {
  const prefersDark =
    typeof window !== "undefined" &&
    Boolean((activeSystemMediaQueryList ?? window.matchMedia?.("(prefers-color-scheme: dark)"))?.matches);
  const resolved: ResolvedWorkspaceTheme =
    mode === "high-contrast"
      ? "high-contrast"
      : mode === "system"
        ? (prefersDark ? "dark" : "light")
        : mode;
  ensureHighContrastThemeStylesheet(resolved === "high-contrast");
  if (typeof document !== "undefined") {
    const previousResolved = document.documentElement.dataset.dsTheme;
    document.documentElement.dataset.dsTheme = resolved;
    if (resolved === "high-contrast") {
      document.documentElement.dataset.dsContrast = "high";
    } else {
      delete document.documentElement.dataset.dsContrast;
    }
    if (previousResolved !== resolved && typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("docspace:theme-changed", { detail: { theme: resolved } }));
    }
  }
}

function handleSystemColorSchemeChange(): void {
  if (getSavedWorkspaceThemeMode() === "system") {
    applyResolvedThemeAttribute("system");
  }
}

function handleCrossTabThemeStorageEvent(ev: StorageEvent): void {
  if (isExplicitSessionThemeLocked) return;
  if (ev.key !== null && ev.key !== THEME_STORAGE_KEY) return;
  syncWorkspaceThemeFromStorageValue(ev.newValue);
}

export function syncWorkspaceThemeFromStorageValue(rawValue: string | null): void {
  if (isExplicitSessionThemeLocked) return;
  const nextMode = normalizeThemeMode(rawValue) ?? "light";
  inMemoryThemeMode = nextMode;
  if (nextMode === "system") {
    ensureSystemThemeMediaListener();
  }
  applyResolvedThemeAttribute(nextMode);
}

function ensureSystemThemeMediaListener(): void {
  if (typeof window === "undefined") return;
  if (!isThemeStorageListenerBound) {
    isThemeStorageListenerBound = true;
    window.addEventListener("storage", handleCrossTabThemeStorageEvent);
  }
  if (typeof window.matchMedia !== "function") return;
  if (boundMatchMediaFn === window.matchMedia && activeSystemMediaQueryList) return;
  activeSystemMediaQueryList?.removeEventListener?.("change", handleSystemColorSchemeChange);
  boundMatchMediaFn = window.matchMedia;
  activeSystemMediaQueryList = window.matchMedia("(prefers-color-scheme: dark)");
  activeSystemMediaQueryList.addEventListener?.("change", handleSystemColorSchemeChange);
}

export function applyWorkspaceTheme(
  mode: WorkspaceThemeMode | string,
  options?: { lockForSession?: boolean }
): void {
  const safeMode: WorkspaceThemeMode = normalizeThemeMode(mode) ?? "light";
  if (options?.lockForSession !== undefined) {
    isExplicitSessionThemeLocked = options.lockForSession;
  }
  inMemoryThemeMode = safeMode;
  ensureSystemThemeMediaListener();
  try {
    localStorage.setItem(THEME_STORAGE_KEY, safeMode);
  } catch (err: unknown) {
    if (err instanceof Error && err.message.length < 0) return;
  }
  applyResolvedThemeAttribute(safeMode);
}

export function getResolvedWorkspaceTheme(): ResolvedWorkspaceTheme {
  if (typeof document !== "undefined") {
    const activeDsTheme = document.documentElement.dataset.dsTheme;
    if (activeDsTheme === "high-contrast") return "high-contrast";
    if (activeDsTheme === "dark") return "dark";
  }
  return "light";
}

export function initSavedWorkspaceTheme(): WorkspaceThemeMode {
  let saved: WorkspaceThemeMode = inMemoryThemeMode;
  try {
    const fromStorage = normalizeThemeMode(localStorage.getItem(THEME_STORAGE_KEY));
    saved = fromStorage ?? "light";
  } catch (err: unknown) {
    if (err instanceof Error && err.message.length < 0) return "light";
    saved = inMemoryThemeMode;
  }
  inMemoryThemeMode = saved;
  ensureSystemThemeMediaListener();
  applyWorkspaceTheme(saved);
  return saved;
}

export async function syncThemeFromServerPreferences(api: DocSpaceApiClient): Promise<void> {
  if (isExplicitSessionThemeLocked) return;
  const prefs = await api.request<Partial<UserPreferencesDto> | null>("GET", "/api/v1/auth/preferences").catch(() => null);
  if (isExplicitSessionThemeLocked) return;
  const validMode = normalizeThemeMode(prefs?.themeMode);
  if (validMode) {
    applyWorkspaceTheme(validMode);
  }
}

export function parseAgentTemperatureStrict(
  rawVal: string,
  badInput = false
): { temperature?: number; errorText?: string } {
  if (badInput) {
    return { errorText: t("docspace.r16.invalidAgentTemperatureErr") };
  }
  const clean = rawVal.trim();
  if (!clean) {
    return { errorText: t("docspace.r16.invalidAgentTemperatureErr") };
  }
  const parsed = Number(clean);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 2) {
    return { errorText: t("docspace.r16.invalidAgentTemperatureErr") };
  }
  return { temperature: parsed };
}

async function submitRoomAgentConfigForm(
  api: DocSpaceApiClient,
  roomId: string,
  rawTemp: string,
  tempBadInput: boolean,
  rawPrompt: string,
  rawModel: string,
  enabledMcpIds: string[],
  errEl: HTMLElement
): Promise<boolean> {
  const tempCheck = parseAgentTemperatureStrict(rawTemp, tempBadInput);
  if (tempCheck.errorText || tempCheck.temperature === undefined) {
    errEl.textContent = tempCheck.errorText || t("docspace.r16.invalidAgentTemperatureErr");
    return false;
  }
  await api.request("PUT", `/api/v1/rooms/${encodeURIComponent(roomId)}/agent-config`, {
    systemPrompt: rawPrompt.trim(),
    modelOverride: rawModel.trim(),
    temperature: tempCheck.temperature,
    enabledMcpIds
  });
  showDocSpaceToast(t("docspace.admin.settingsSavedToast"), false);
  return true;
}

export async function openRoomAgentConfigModal(api: DocSpaceApiClient, roomId: string): Promise<void> {
  const [cfg, mcpServers] = await Promise.all([
    api.request<RoomAgentConfigDto>("GET", `/api/v1/rooms/${encodeURIComponent(roomId)}/agent-config`)
      .catch((): RoomAgentConfigDto => ({ systemPrompt: "", modelOverride: "", temperature: 0.7, enabledMcpIds: [] })),
    api.request<Array<{ id: string; name: string; isEnabled: boolean }>>("GET", "/api/v1/mcp/servers").catch(() => [])
  ]);
  const { backdrop, modal } = createStandardModalShell(t("docspace.admin.agentConfigTitle"), { widthPx: 540 });
  const modelIn = makeLabeledInput(t("docspace.admin.agentModelOverrideLabel"), cfg.modelOverride ?? "", "text");
  const initialTemp = typeof cfg.temperature === "number" && Number.isFinite(cfg.temperature) ? (cfg.temperature ?? 0.7) : 0.7;
  const tempIn = makeLabeledInput(t("docspace.admin.agentTemperatureLabel"), String(initialTemp), "number");
  Object.assign(tempIn.input, { min: "0", max: "2", step: "0.1" });
  const grid = Object.assign(document.createElement("div"), { className: "ds-form-grid-2" });
  grid.append(modelIn.wrap, tempIn.wrap);
  const promptArea = Object.assign(document.createElement("textarea"), {
    className: "ds-textarea",
    rows: 5,
    placeholder: t("docspace.admin.agentSystemPromptPlaceholder"),
    value: cfg.systemPrompt ?? ""
  });
  const mcpSelector = buildAgentMcpCheckboxList(Array.isArray(mcpServers) ? mcpServers : [], cfg.enabledMcpIds ?? []);
  const errEl = Object.assign(document.createElement("div"), { className: "ds-auth-error" });
  const { bar, okBtn } = buildModalBtnBar(backdrop);
  modal.append(grid, promptArea, mcpSelector.box, errEl, bar);
  bindAsyncModalSubmit({
    modal,
    backdrop,
    submitBtn: okBtn,
    errEl,
    onSubmit: () =>
      submitRoomAgentConfigForm(
        api,
        roomId,
        tempIn.input.value,
        Boolean(tempIn.input.validity?.badInput),
        promptArea.value,
        modelIn.input.value,
        mcpSelector.readIds(),
        errEl
      )
  });
}

function buildAgentMcpCheckboxList(
  servers: ReadonlyArray<{ id: string; name: string; isEnabled: boolean }>,
  initialIds: readonly string[]
): { box: HTMLElement; readIds: () => string[] } {
  const box = document.createElement("div");
  box.className = "ds-toolbar-group";
  box.style.flexWrap = "wrap";
  const activeServers = servers.filter((srvItem) => srvItem.isEnabled);
  const isExplicitNone = initialIds.includes("__none__");
  const selected = new Set(initialIds.filter((id) => id !== "__none__"));
  const checks: Array<{ id: string; input: HTMLInputElement }> = [];
  for (const srv of activeServers) {
    const isChecked = !isExplicitNone && (selected.size === 0 || selected.has(srv.id));
    const chk = makeCheckbox(`MCP: ${srv.name}`, isChecked);
    checks.push({ id: srv.id, input: chk.input });
    box.appendChild(chk.wrap);
  }
  return {
    box,
    readIds: () => {
      if (checks.length === 0) return [...initialIds];
      const chosen = checks.filter((chkItem) => chkItem.input.checked).map((chkItem) => chkItem.id);
      return chosen.length > 0 ? chosen : ["__none__"];
    }
  };
}

export function validateAiWebSearchSettings(
  enabled: boolean,
  provider: string,
  rawEndpointUrl: string
): string {
  const cleanUrl = rawEndpointUrl.trim();
  if (cleanUrl) {
    try {
      const parsed = new URL(cleanUrl);
      if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || !parsed.hostname) {
        return t("docspace.r11.invalidHttpUrlError");
      }
    } catch (urlErr: unknown) {
      return urlErr instanceof Error ? t("docspace.r11.invalidHttpUrlError") : t("docspace.r11.invalidHttpUrlError");
    }
  }
  if (enabled && provider.trim().toLowerCase() === "custom" && !cleanUrl) {
    return t("docspace.r11.invalidHttpUrlError");
  }
  return "";
}

function bindAiTaskAndWebSearchSave(
  saveBtn: HTMLButtonElement,
  api: DocSpaceApiClient,
  preservedProvider: string,
  sumInput: HTMLInputElement,
  transInput: HTMLInputElement,
  searchUrlInput: HTMLInputElement,
  searchEnabledInput: HTMLInputElement,
  errEl: HTMLElement
): void {
  saveBtn.addEventListener("click", () => {
    errEl.textContent = "";
    const urlErr = validateAiWebSearchSettings(searchEnabledInput.checked, preservedProvider, searchUrlInput.value);
    if (urlErr) {
      errEl.textContent = urlErr;
      showDocSpaceToast(urlErr, true);
      return;
    }
    runWithButtonBusy(saveBtn, async () => {
      await api.request("PUT", "/api/v1/ai/task-settings", {
        taskModels: { summary: sumInput.value.trim(), translate: transInput.value.trim() },
        webSearch: {
          enabled: searchEnabledInput.checked,
          provider: preservedProvider,
          endpointUrl: searchUrlInput.value.trim()
        }
      });
      showDocSpaceToast(t("docspace.admin.settingsSavedToast"), false);
    });
  });
}

export async function buildAiTaskAndWebSearchCard(api: DocSpaceApiClient): Promise<HTMLElement> {
  const sec = Object.assign(document.createElement("section"), { className: "ds-panel-section" });
  const data = await api.request<AiTaskAndSearchSettingsDto>("GET", "/api/v1/ai/task-settings").catch((): AiTaskAndSearchSettingsDto => ({
    taskModels: {},
    webSearch: { enabled: false, provider: "duckduckgo", endpointUrl: "" }
  }));
  const taskModels = data?.taskModels ?? {};
  const webSearch = data?.webSearch ?? { enabled: false, provider: "duckduckgo", endpointUrl: "" };
  const preservedProvider = (webSearch.provider || "").trim() || "duckduckgo";
  const h3 = Object.assign(document.createElement("h3"), { textContent: t("docspace.admin.aiTaskModelsTitle") });
  const sumIn = makeLabeledInput(t("docspace.admin.summaryModelLabel"), taskModels.summary ?? "");
  const transIn = makeLabeledInput(t("docspace.admin.translateModelLabel"), taskModels.translate ?? "");
  const searchUrlIn = makeLabeledInput(t("docspace.admin.webSearchUrlLabel"), webSearch.endpointUrl ?? "");
  const searchChk = makeCheckbox(t("docspace.admin.enableWebSearchLabel"), Boolean(webSearch.enabled));
  const grid = Object.assign(document.createElement("div"), { className: "ds-form-grid-2" });
  grid.append(sumIn.wrap, transIn.wrap, searchUrlIn.wrap, searchChk.wrap);
  const errEl = Object.assign(document.createElement("div"), { className: "ds-auth-error" });
  const saveBtn = Object.assign(document.createElement("button"), {
    type: "button" as const,
    className: "ds-btn ds-btn-primary",
    textContent: t("docspace.actions.save")
  });
  bindAiTaskAndWebSearchSave(
    saveBtn,
    api,
    preservedProvider,
    sumIn.input,
    transIn.input,
    searchUrlIn.input,
    searchChk.input,
    errEl
  );
  sec.append(h3, grid, errEl, saveBtn);
  return sec;
}

export async function buildProfileThemeAndNotifyCard(api: DocSpaceApiClient): Promise<HTMLElement> {
  const sec = document.createElement("section");
  sec.className = "ds-panel-section";
  ensureSystemThemeMediaListener();
  const raw = await api.request<Partial<UserPreferencesDto> | null>("GET", "/api/v1/auth/preferences").catch(() => null);
  const savedLocalTheme = getSavedWorkspaceThemeMode();
  const safeTheme = isExplicitSessionThemeLocked
    ? savedLocalTheme
    : (normalizeThemeMode(raw?.themeMode) ?? initSavedWorkspaceTheme());
  const rawNotify = raw?.notifyPrefs && typeof raw.notifyPrefs === "object" ? raw.notifyPrefs : null;
  const prefs: UserPreferencesDto = {
    themeMode: safeTheme,
    notifyPrefs: {
      email: rawNotify ? rawNotify.email !== false : true,
      inApp: rawNotify ? rawNotify.inApp !== false : true,
      roomUpdates: rawNotify ? rawNotify.roomUpdates !== false : true
    }
  };
  if (!isExplicitSessionThemeLocked) {
    applyWorkspaceTheme(prefs.themeMode);
  }
  const h3 = document.createElement("h3");
  h3.textContent = t("docspace.admin.themeAndNotifyTitle");
  const themeBar = buildThemeSwitchRow(api, prefs);
  const emailChk = makeCheckbox(t("docspace.admin.notifyEmailLabel"), prefs.notifyPrefs.email !== false);
  const roomChk = makeCheckbox(t("docspace.admin.notifyRoomLabel"), prefs.notifyPrefs.roomUpdates !== false);
  const savePref = (): void => {
    prefs.notifyPrefs = { email: emailChk.input.checked, inApp: true, roomUpdates: roomChk.input.checked };
    void api.request("PUT", "/api/v1/auth/preferences", prefs).then(() => {
      showDocSpaceToast(t("docspace.admin.settingsSavedToast"), false);
    }).catch(notifyRequestError);
  };
  emailChk.input.addEventListener("change", savePref);
  roomChk.input.addEventListener("change", savePref);
  const notifyRow = Object.assign(document.createElement("div"), { className: "ds-toolbar-group" });
  notifyRow.append(emailChk.wrap, roomChk.wrap);
  sec.append(h3, themeBar, notifyRow);
  return sec;
}

function buildThemeSwitchRow(api: DocSpaceApiClient, prefs: UserPreferencesDto): HTMLElement {
  const row = document.createElement("div");
  row.className = "ds-toolbar-group";
  const modes: Array<{ key: WorkspaceThemeMode; labelKey: string }> = [
    { key: "light", labelKey: "docspace.admin.themeLight" },
    { key: "dark", labelKey: "docspace.admin.themeDark" },
    { key: "high-contrast", labelKey: "docspace.admin.themeHighContrast" },
    { key: "system", labelKey: "docspace.admin.themeSystem" }
  ];
  const entries: Array<{ key: WorkspaceThemeMode; btn: HTMLButtonElement }> = [];
  const state = { isSaving: false };
  for (const modeItem of modes) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `ds-btn ${prefs.themeMode === modeItem.key ? "ds-btn-primary" : "ds-btn-secondary"}`;
    btn.textContent = t(modeItem.labelKey);
    btn.addEventListener("click", () => handleThemeButtonSwitch(api, prefs, modeItem.key, entries, state));
    entries.push({ key: modeItem.key, btn });
    row.appendChild(btn);
  }
  return row;
}

function handleThemeButtonSwitch(
  api: DocSpaceApiClient,
  prefs: UserPreferencesDto,
  nextKey: WorkspaceThemeMode,
  entries: ReadonlyArray<{ key: WorkspaceThemeMode; btn: HTMLButtonElement }>,
  state: { isSaving: boolean }
): void {
  if (state.isSaving) return;
  state.isSaving = true;
  const previousMode = prefs.themeMode;
  const applyButtonsState = (activeKey: WorkspaceThemeMode, disabled: boolean): void => {
    for (const entry of entries) {
      entry.btn.className = `ds-btn ${entry.key === activeKey ? "ds-btn-primary" : "ds-btn-secondary"}`;
      entry.btn.disabled = disabled;
    }
  };
  prefs.themeMode = nextKey;
  applyWorkspaceTheme(nextKey, { lockForSession: false });
  applyButtonsState(nextKey, true);
  void api.request("PUT", "/api/v1/auth/preferences", prefs).catch((err: unknown) => {
    prefs.themeMode = previousMode;
    applyWorkspaceTheme(previousMode);
    applyButtonsState(previousMode, false);
    notifyRequestError(err);
  }).finally(() => {
    state.isSaving = false;
    for (const entry of entries) entry.btn.disabled = false;
  });
}

export function openTransferPortalOwnerModal(
  api: DocSpaceApiClient,
  candidates: readonly UserProfile[],
  onTransferred: () => void
): void {
  const { backdrop, modal } = createStandardModalShell(t("docspace.admin.transferPortalOwnerBtn"), { widthPx: 460 });
  const selWrap = document.createElement("label");
  selWrap.className = "ds-field";
  const selLabel = document.createElement("span");
  selLabel.textContent = t("docspace.admin.selectMemberLabel");
  const sel = document.createElement("select");
  sel.className = "ds-select";
  for (const candidate of candidates) {
    const opt = document.createElement("option");
    opt.value = candidate.id;
    opt.textContent = `${candidate.displayName} (${candidate.username || candidate.email})`;
    sel.appendChild(opt);
  }
  selWrap.append(selLabel, sel);
  const pwdIn = makeLabeledInput(t("docspace.auth.passwordLabel"), "", "password");
  const errEl = Object.assign(document.createElement("div"), { className: "ds-auth-error" });
  const { bar, okBtn } = buildModalBtnBar(backdrop);
  modal.append(selWrap, pwdIn.wrap, errEl, bar);
  bindAsyncModalSubmit({
    modal,
    backdrop,
    submitBtn: okBtn,
    errEl,
    onSubmit: async () => {
      if (!sel.value || !pwdIn.input.value.trim()) {
        errEl.textContent = t("docspace.r9.requiredFieldError");
        return false;
      }
      await api.request("POST", "/api/v1/portal/transfer-owner", {
        targetUserId: sel.value,
        currentPassword: pwdIn.input.value
      });
      onTransferred();
      return true;
    }
  });
}

function makeLabeledInput(label: string, val: string, type = "text"): { wrap: HTMLElement; input: HTMLInputElement } {
  const wrap = document.createElement("label");
  wrap.className = "ds-field";
  const span = document.createElement("span");
  span.textContent = label;
  const input = document.createElement("input");
  input.type = type;
  input.className = "ds-input";
  input.value = val;
  wrap.append(span, input);
  return { wrap, input };
}

function makeCheckbox(label: string, checked: boolean): { wrap: HTMLElement; input: HTMLInputElement } {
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

function buildModalBtnBar(backdrop: HTMLElement): { bar: HTMLElement; okBtn: HTMLButtonElement } {
  const bar = document.createElement("div");
  bar.className = "ds-modal-actions";
  const cancelBtn = document.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.className = "ds-btn ds-btn-ghost";
  cancelBtn.textContent = t("docspace.actions.cancel");
  cancelBtn.addEventListener("click", () => backdrop.remove());
  const okBtn = document.createElement("button");
  okBtn.type = "button";
  okBtn.className = "ds-btn ds-btn-primary";
  okBtn.textContent = t("docspace.actions.confirm");
  bar.append(cancelBtn, okBtn);
  return { bar, okBtn };
}
