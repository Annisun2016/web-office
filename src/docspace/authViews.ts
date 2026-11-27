import { SUPPORTED_LOCALES, getLocale, setLocale, t, type LocaleCode } from "../i18n/core";
import {
  formatDynamicPasswordPolicyHint,
  runWithButtonBusy,
  validateDynamicPassword
} from "./adminModals";
import { applyWorkspaceTheme, getResolvedWorkspaceTheme, initSavedWorkspaceTheme } from "./aiAgentAndThemeExt";
import { DocSpaceApiClient, DocSpaceApiError } from "./apiClient";
import { copyTextAndNotify, type FallbackSelectableElement } from "./clipboardFallback";
import { isValidEmailAddress, isValidPhoneNumber } from "./portalGovernanceViews";
import { downloadRecoveryCodesTxt } from "./profileView";
import { renderQrCodeSvgElement as renderStandardQrCodeSvg } from "./qrCodeGenerator";
import { isAllowedBrandLogoUrl } from "./sidebarNav";
import type { BootstrapStatus, LoginResult, UserProfile } from "./types";

export interface AuthGatewayCallbacks {
  onAuthenticated: (user: UserProfile, noticeMessage?: string) => void;
  onExternalLinkUnlocked: () => void;
}

export interface AuthPasswordPolicySpec {
  passwordMinLen?: number;
  passwordRequireUpper?: boolean;
  passwordRequireDigit?: boolean;
  passwordRequireSymbol?: boolean;
}

type ExtendedBootstrapStatus = BootstrapStatus &
  AuthPasswordPolicySpec & {
    logoUrl?: string;
  };

type ExtendedLoginResult = LoginResult & {
  requiresTfaSetup?: boolean;
  tfaSetupToken?: string;
  otpAuthUri?: string;
  secretBase32?: string;
  secret?: string;
  backupCodes?: string[];
};

type AuthGatewaySubStep = "wizard" | "login" | "tfa" | "tfa_setup" | "invite" | "link_password";

interface AuthGatewayDraftState {
  activeStep: AuthGatewaySubStep | "";
  tfaChallengeToken: string;
  tfaCode: string;
  tfaSetupToken: string;
  tfaSetupOtpAuthUri: string;
  tfaSetupSecret: string;
  tfaSetupBackupCodes: string[];
  tfaSetupCode: string;
  tfaSetupPendingNotice: string;
  resolvedLogoUrl: string;
  adminBannerMessage: string;
  ssoErrorMessage: string;
  transientErrorBanner: string;
  loginAccount: string;
  loginPassword: string;
  wizardPortalTitle: string;
  wizardAccount: string;
  wizardDisplayName: string;
  wizardPassword: string;
  wizardConfirmPassword: string;
  wizardContact: string;
  inviteToken: string;
  inviteAccount: string;
  inviteDisplayName: string;
  invitePassword: string;
  inviteConfirmPassword: string;
  linkPassword: string;
}

function createEmptyAuthDraft(): AuthGatewayDraftState {
  return {
    activeStep: "",
    tfaChallengeToken: "",
    tfaCode: "",
    tfaSetupToken: "",
    tfaSetupOtpAuthUri: "",
    tfaSetupSecret: "",
    tfaSetupBackupCodes: [],
    tfaSetupCode: "",
    tfaSetupPendingNotice: "",
    resolvedLogoUrl: "",
    adminBannerMessage: "",
    ssoErrorMessage: "",
    transientErrorBanner: "",
    loginAccount: "",
    loginPassword: "",
    wizardPortalTitle: "",
    wizardAccount: "admin",
    wizardDisplayName: "",
    wizardPassword: "",
    wizardConfirmPassword: "",
    wizardContact: "",
    inviteToken: "",
    inviteAccount: "",
    inviteDisplayName: "",
    invitePassword: "",
    inviteConfirmPassword: "",
    linkPassword: ""
  };
}

let authDraft: AuthGatewayDraftState = createEmptyAuthDraft();
let activePasswordPolicy: AuthPasswordPolicySpec = {};
let isSsoExchangeInFlight = false;
let lastExchangedSsoSignature = "";

export function clearAuthBrandAndBannerCache(): void {
  authDraft.resolvedLogoUrl = "";
  authDraft.adminBannerMessage = "";
  authDraft.transientErrorBanner = "";
}

function resetAuthGatewayDraft(): void {
  const cachedLogo = authDraft.resolvedLogoUrl;
  const cachedBanner = authDraft.adminBannerMessage;
  authDraft = createEmptyAuthDraft();
  authDraft.resolvedLogoUrl = cachedLogo;
  authDraft.adminBannerMessage = cachedBanner;
  isSsoExchangeInFlight = false;
  lastExchangedSsoSignature = "";
}

function isSafeBrandLogoUrl(rawUrl: string): boolean {
  return isAllowedBrandLogoUrl(rawUrl);
}

function syncAuthBootstrapPolicyAndTitle(bootstrap: BootstrapStatus, initialBanner: string): string {
  if (initialBanner.trim()) {
    authDraft.transientErrorBanner = initialBanner.trim();
  }
  const extBootstrap = bootstrap as ExtendedBootstrapStatus;
  activePasswordPolicy = {
    passwordMinLen: extBootstrap.passwordMinLen,
    passwordRequireUpper: extBootstrap.passwordRequireUpper,
    passwordRequireDigit: extBootstrap.passwordRequireDigit,
    passwordRequireSymbol: extBootstrap.passwordRequireSymbol
  };
  if (extBootstrap.logoUrl && isSafeBrandLogoUrl(extBootstrap.logoUrl)) {
    authDraft.resolvedLogoUrl = extBootstrap.logoUrl.trim();
  }
  const effectiveTitle = resolveLocalizedPortalTitle(bootstrap.portalTitle);
  if (typeof document !== "undefined") {
    document.title = effectiveTitle;
  }
  return effectiveTitle;
}

export function renderAuthGatewayView(
  container: HTMLElement,
  api: DocSpaceApiClient,
  bootstrap: BootstrapStatus,
  inviteToken: string,
  requiresLinkPassword: boolean,
  callbacks: AuthGatewayCallbacks,
  initialBanner = ""
): void {
  initSavedWorkspaceTheme();
  consumeSsoErrorFromUrl();
  const effectiveTitle = syncAuthBootstrapPolicyAndTitle(bootstrap, initialBanner);
  const brandName = (bootstrap.brandName || "").trim();
  const page = Object.assign(document.createElement("div"), { className: "ds-auth-gateway" });
  const rerenderOnLocaleSwitch = (): void => {
    if (container.isConnected) {
      renderAuthGatewayView(container, api, bootstrap, inviteToken, requiresLinkPassword, callbacks);
    }
  };
  page.appendChild(createAuthTopBar(effectiveTitle, brandName, authDraft.resolvedLogoUrl, rerenderOnLocaleSwitch));
  const stage = Object.assign(document.createElement("div"), { className: "ds-auth-stage" });
  const split = Object.assign(document.createElement("div"), { className: "ds-auth-split-shell" });
  split.appendChild(buildAuthBrandShowcase(effectiveTitle, brandName, authDraft.resolvedLogoUrl));
  const card = Object.assign(document.createElement("div"), {
    className: `ds-auth-card${!bootstrap.isInitialized ? " is-wizard" : ""}`
  });
  split.appendChild(card);
  stage.appendChild(split);
  page.appendChild(stage);
  container.replaceChildren(page);
  hydratePublicBrandAndBanner(page, card);
  dispatchAuthSubStep(card, api, bootstrap, effectiveTitle, brandName, inviteToken, requiresLinkPassword, callbacks, initialBanner);
}

function hydratePublicBrandAndBanner(pageRoot: HTMLElement, card: HTMLElement): void {
  if (!bootstrapAllowsPublicBannerFetch()) return;
  void fetch("/api/v1/portal/public-banner")
    .then((resp) => (resp.ok ? resp.json() : null))
    .then((parsed: { data?: { adminMessage?: string; logoUrl?: string } } | null) => {
      if (!pageRoot.isConnected) return;
      const logoUrl = parsed?.data?.logoUrl?.trim() ?? "";
      if (logoUrl && isSafeBrandLogoUrl(logoUrl)) {
        authDraft.resolvedLogoUrl = logoUrl;
        syncLogoMarksAcrossAuthPage(pageRoot, logoUrl);
      }
      const adminMsg = parsed?.data?.adminMessage?.trim() ?? "";
      authDraft.adminBannerMessage = adminMsg;
      if (adminMsg && authDraft.activeStep === "login") {
        mountEditorialBannerIntoLoginCard(card, adminMsg);
      }
    })
    .catch((err: unknown) => {
      if (err instanceof Error && err.message.length < 0) return;
    });
}

function bootstrapAllowsPublicBannerFetch(): boolean {
  return typeof fetch === "function";
}

function syncLogoMarksAcrossAuthPage(pageRoot: HTMLElement, logoUrl: string): void {
  const marks = pageRoot.querySelectorAll<HTMLElement>("[data-ds-auth-logo='true']");
  marks.forEach((markEl) => {
    populateBrandLogoMark(markEl, logoUrl, markEl.dataset.dsFallbackChar || "W");
  });
}

function populateBrandLogoMark(markEl: HTMLElement, logoUrl: string, fallbackChar: string): void {
  markEl.replaceChildren();
  const cleanUrl = (logoUrl || "").trim();
  if (cleanUrl && isSafeBrandLogoUrl(cleanUrl)) {
    const img = document.createElement("img");
    img.src = cleanUrl;
    img.alt = "";
    img.style.cssText = "width:100%;height:100%;object-fit:cover;border-radius:inherit;display:block;";
    const applyFallback = (): void => {
      markEl.replaceChildren();
      markEl.textContent = fallbackChar;
    };
    img.onerror = applyFallback;
    img.addEventListener("error", applyFallback);
    markEl.appendChild(img);
    return;
  }
  markEl.textContent = fallbackChar;
}

function mountEditorialBannerIntoLoginCard(card: HTMLElement, messageText: string): void {
  const cleanMsg = messageText.trim();
  const existing = card.querySelector<HTMLElement>(".ds-auth-banner");
  if (!cleanMsg) {
    existing?.remove();
    return;
  }
  if (existing) {
    const textSlot = existing.querySelector<HTMLElement>(".ds-auth-banner-text");
    if (textSlot) textSlot.textContent = cleanMsg;
    return;
  }
  card.prepend(buildEditorialAuthBanner(cleanMsg));
}

function buildEditorialAuthBanner(messageText: string): HTMLElement {
  const banner = document.createElement("div");
  banner.className = "ds-auth-banner";
  banner.setAttribute("role", "status");
  const iconWrap = document.createElement("span");
  iconWrap.className = "ds-auth-banner-icon";
  iconWrap.innerHTML =
    `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">` +
    `<path d="M3 11v2a1 1 0 0 0 1 1h2l4 4V6L6 10H4a1 1 0 0 0-1 1z"/>` +
    `<path d="M14 9.5a3.5 3.5 0 0 1 0 5M17 7a7 7 0 0 1 0 10"/>` +
    `</svg>`;
  const textSpan = document.createElement("span");
  textSpan.className = "ds-auth-banner-text";
  textSpan.textContent = messageText;
  banner.append(iconWrap, textSpan);
  return banner;
}

function dispatchAuthSubStep(
  card: HTMLElement,
  api: DocSpaceApiClient,
  bootstrap: BootstrapStatus,
  effectiveTitle: string,
  brandName: string,
  inviteToken: string,
  requiresLinkPassword: boolean,
  callbacks: AuthGatewayCallbacks,
  initialBanner: string
): void {
  if (requiresLinkPassword) {
    renderLinkPasswordForm(card, api, effectiveTitle, brandName, callbacks);
    return;
  }
  if (!bootstrap.isInitialized) {
    renderWizardOwnerForm(card, api, effectiveTitle, brandName, callbacks);
    return;
  }
  if (authDraft.activeStep === "tfa_setup" && authDraft.tfaSetupToken) {
    renderForcedTfaEnrollForm(card, api, effectiveTitle, brandName, callbacks);
    return;
  }
  if (inviteToken) {
    void renderInviteAcceptForm(card, api, effectiveTitle, brandName, inviteToken, callbacks);
    return;
  }
  if (authDraft.activeStep === "tfa" && authDraft.tfaChallengeToken) {
    renderTfaChallengeForm(card, api, effectiveTitle, brandName, authDraft.tfaChallengeToken, callbacks);
    return;
  }
  renderPasswordLoginForm(card, api, effectiveTitle, brandName, callbacks, initialBanner);
}

function resolveLocalizedPortalTitle(rawTitle: string): string {
  const trimmed = (rawTitle || "").trim();
  if (!trimmed) {
    return t("docspace.brand.defaultPortalTitle");
  }
  return trimmed;
}

function resolveFallbackInitial(portalTitle: string, brandName: string): string {
  const source = (brandName || portalTitle || "W").trim();
  return (source.slice(0, 1) || "W").toUpperCase();
}

function buildAuthBrandShowcase(portalTitle: string, brandName: string, logoUrl: string): HTMLElement {
  const panel = document.createElement("aside");
  panel.className = "ds-auth-showcase";
  const topBlock = document.createElement("div");
  topBlock.className = "ds-auth-showcase-head";

  if (brandName && brandName !== portalTitle) {
    const badge = Object.assign(document.createElement("div"), {
      className: "ds-auth-showcase-eyebrow",
      textContent: brandName
    });
    topBlock.appendChild(badge);
  }
  const heading = Object.assign(document.createElement("h1"), { textContent: portalTitle });
  const subDesc = Object.assign(document.createElement("p"), { textContent: t("docspace.overview.welcomeDesc") });
  topBlock.append(heading, subDesc);

  const list = buildShowcaseFeatureList();
  if (logoUrl && isSafeBrandLogoUrl(logoUrl)) {
    panel.dataset.hasCustomLogo = "true";
  }
  panel.append(topBlock, list);
  return panel;
}

function buildShowcaseFeatureList(): HTMLElement {
  const list = document.createElement("div");
  list.className = "ds-showcase-features";
  const items = [
    { title: t("docspace.overview.appRoomsTitle"), desc: t("docspace.overview.appRoomsDesc") },
    { title: t("docspace.overview.appFormsTitle"), desc: t("docspace.overview.appFormsDesc") },
    { title: t("docspace.overview.appAiTitle"), desc: t("docspace.overview.appAiDesc") }
  ];
  for (const item of items) {
    const row = document.createElement("div");
    row.className = "ds-showcase-item";
    row.append(
      Object.assign(document.createElement("strong"), { textContent: item.title }),
      Object.assign(document.createElement("span"), { textContent: item.desc })
    );
    list.appendChild(row);
  }
  return list;
}

function createAuthTopBar(
  portalTitle: string,
  brandName: string,
  logoUrl: string,
  onLocaleSwitched?: () => void
): HTMLElement {
  const bar = document.createElement("header");
  bar.className = "ds-auth-topbar";
  const brandWrap = document.createElement("div");
  brandWrap.className = "ds-auth-brand";
  const fallbackChar = resolveFallbackInitial(portalTitle, brandName);
  const mark = document.createElement("span");
  mark.className = "ds-brand-logo-mark";
  mark.dataset.dsAuthLogo = "true";
  mark.dataset.dsFallbackChar = fallbackChar;
  populateBrandLogoMark(mark, logoUrl, fallbackChar);

  const textMeta = document.createElement("div");
  textMeta.className = "ds-auth-brand-meta";
  textMeta.appendChild(Object.assign(document.createElement("span"), { textContent: portalTitle }));
  if (brandName && brandName !== portalTitle) {
    textMeta.appendChild(Object.assign(document.createElement("span"), {
      className: "ds-auth-brand-sub",
      textContent: brandName
    }));
  }
  brandWrap.append(mark, textMeta);
  bar.append(brandWrap, buildAuthTopbarActions(onLocaleSwitched));
  return bar;
}

function buildAuthTopbarActions(onLocaleSwitched?: () => void): HTMLElement {
  const rightBox = document.createElement("div");
  rightBox.className = "ds-auth-topbar-actions";
  const themeBtn = buildAuthThemeToggleButton();
  const langSelect = document.createElement("select");
  langSelect.className = "ds-select";
  for (const loc of SUPPORTED_LOCALES) {
    const opt = document.createElement("option");
    opt.value = loc.code;
    opt.textContent = loc.nativeLabel;
    opt.selected = loc.code === getLocale();
    langSelect.appendChild(opt);
  }
  langSelect.addEventListener("change", () => {
    setLocale(langSelect.value as LocaleCode);
    onLocaleSwitched?.();
  });
  rightBox.append(themeBtn, langSelect);
  return rightBox;
}

function buildAuthThemeToggleButton(): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "ds-btn ds-btn-ghost ds-auth-theme-btn";
  const syncLabel = (): void => {
    const isDark = getResolvedWorkspaceTheme() === "dark";
    btn.textContent = isDark ? `☀ ${t("docspace.admin.themeLight")}` : `☾ ${t("docspace.admin.themeDark")}`;
  };
  syncLabel();
  btn.addEventListener("click", () => {
    const nextMode = getResolvedWorkspaceTheme() === "dark" ? "light" : "dark";
    applyWorkspaceTheme(nextMode);
    syncLabel();
  });
  return btn;
}

function bindDraftInput(input: HTMLInputElement, onUpdate: (val: string) => void): void {
  input.addEventListener("input", () => onUpdate(input.value));
}

function renderWizardOwnerForm(
  card: HTMLElement,
  api: DocSpaceApiClient,
  defaultPortalTitle: string,
  brandName: string,
  callbacks: AuthGatewayCallbacks
): void {
  authDraft.activeStep = "wizard";
  card.classList.remove("is-tfa-enroll");
  const form = document.createElement("form");
  form.className = "ds-auth-form";
  const heading = createHeading(t("docspace.auth.wizardTitle"), t("docspace.auth.wizardDesc"), defaultPortalTitle, brandName);
  const portalField = createTextField("ds-setup-portal", t("docspace.auth.portalTitleLabel"), authDraft.wizardPortalTitle || defaultPortalTitle, t("docspace.auth.portalTitlePlaceholder"));
  const row1 = Object.assign(document.createElement("div"), { className: "ds-auth-form-grid" });
  const accountField = createTextField("ds-setup-email", t("docspace.auth.accountLabel"), authDraft.wizardAccount || "admin", t("docspace.auth.accountPlaceholder"));
  const nameField = createTextField("ds-setup-name", t("docspace.auth.displayNameLabel"), authDraft.wizardDisplayName || t("docspace.auth.defaultAdminName"), t("docspace.auth.displayNamePlaceholder"));
  row1.append(accountField.wrap, nameField.wrap);

  const passField = createPasswordField("ds-setup-password", t("docspace.auth.passwordLabel"), t("docspace.auth.passwordPlaceholder"), authDraft.wizardPassword);
  const confirmField = createPasswordField("ds-setup-password-confirm", t("docspace.auth.confirmPasswordLabel"), t("docspace.auth.confirmPasswordPlaceholder"), authDraft.wizardConfirmPassword);
  const contactField = createTextField("ds-setup-contact", t("docspace.auth.emailLabel"), authDraft.wizardContact, t("docspace.auth.contactPlaceholder"));
  bindWizardDraftListeners(portalField.input, accountField.input, nameField.input, passField.input, confirmField.input, contactField.input);
  const errBox = createErrorBanner("");
  const submitBtn = createSubmitButton("ds-setup-submit-btn", t("docspace.auth.setupBtn"));

  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    runWithButtonBusy(submitBtn, () =>
      handleWizardSubmit(card, api, portalField.input.value, nameField.input.value, accountField.input.value, passField.input.value, confirmField.input.value, contactField.input.value, errBox, callbacks)
    );
  });
  form.append(heading, portalField.wrap, row1, passField.wrap, confirmField.wrap, contactField.wrap, errBox, submitBtn);
  card.replaceChildren(form);
  queueMicrotask(() => portalField.input.focus?.());
}

function bindWizardDraftListeners(
  portalIn: HTMLInputElement,
  accountIn: HTMLInputElement,
  nameIn: HTMLInputElement,
  passIn: HTMLInputElement,
  confirmIn: HTMLInputElement,
  contactIn: HTMLInputElement
): void {
  bindDraftInput(portalIn, (val) => { authDraft.wizardPortalTitle = val; });
  bindDraftInput(accountIn, (val) => { authDraft.wizardAccount = val; });
  bindDraftInput(nameIn, (val) => { authDraft.wizardDisplayName = val; });
  bindDraftInput(passIn, (val) => { authDraft.wizardPassword = val; });
  bindDraftInput(confirmIn, (val) => { authDraft.wizardConfirmPassword = val; });
  bindDraftInput(contactIn, (val) => { authDraft.wizardContact = val; });
}

export function validateAuthPasswordWithPolicy(password: string, policy?: AuthPasswordPolicySpec): string {
  return validateDynamicPassword(password, policy);
}

export function formatPasswordPolicyHintText(policy?: AuthPasswordPolicySpec): string {
  return formatDynamicPasswordPolicyHint(policy);
}

export function validateWizardOwnerFields(
  portalTitle: string,
  displayName: string,
  account: string,
  password: string,
  confirmPassword: string,
  optionalContact: string,
  policy?: AuthPasswordPolicySpec
): string {
  if (!portalTitle.trim()) {
    return t("docspace.r14.portalTitleRequiredErr");
  }
  if (!account.trim() || !displayName.trim()) {
    return t("docspace.r9.requiredFieldError");
  }
  const cleanContact = optionalContact.trim();
  if (cleanContact && !isValidEmailAddress(cleanContact) && !isValidPhoneNumber(cleanContact)) {
    return t("docspace.r14.invalidContactFormatErr");
  }
  const pwdErr = validateAuthPasswordWithPolicy(password, policy);
  if (pwdErr) return pwdErr;
  if (confirmPassword !== password) {
    return t("docspace.auth.passwordMismatchError");
  }
  return "";
}

async function handleWizardSubmit(
  card: HTMLElement,
  api: DocSpaceApiClient,
  portalTitle: string,
  displayName: string,
  account: string,
  password: string,
  confirmPassword: string,
  optionalContact: string,
  errBox: HTMLElement,
  callbacks: AuthGatewayCallbacks
): Promise<void> {
  errBox.textContent = "";
  const validationErr = validateWizardOwnerFields(
    portalTitle,
    displayName,
    account,
    password,
    confirmPassword,
    optionalContact,
    activePasswordPolicy
  );
  if (validationErr) {
    errBox.textContent = validationErr;
    return;
  }
  try {
    const res = await api.setupWizardOwner(
      portalTitle.trim(),
      displayName.trim(),
      account.trim(),
      password,
      optionalContact.trim()
    );
    if (res.user) {
      resetAuthGatewayDraft();
      callbacks.onAuthenticated(res.user);
    }
  } catch (err: unknown) {
    if (err instanceof DocSpaceApiError && err.statusCode === 409) {
      await recoverWizardInitializedConflict(card, api, account.trim(), callbacks);
      return;
    }
    errBox.textContent = err instanceof Error ? err.message : t("docspace.admin.operationFailed");
  }
}

async function recoverWizardInitializedConflict(
  card: HTMLElement,
  api: DocSpaceApiClient,
  draftAccount: string,
  callbacks: AuthGatewayCallbacks
): Promise<void> {
  const notice = t("docspace.r20.wizardAlreadyInitializedNotice");
  const latest = await api.request<BootstrapStatus>("GET", "/api/v1/portal/bootstrap", undefined, true).catch(() => null);
  card.classList.remove("is-wizard");
  authDraft.loginAccount = draftAccount;
  const nextTitle = latest ? syncAuthBootstrapPolicyAndTitle(latest, notice) : (typeof document !== "undefined" ? document.title : "DocSpace");
  const nextBrand = latest?.brandName?.trim() ?? "";
  renderPasswordLoginForm(card, api, nextTitle, nextBrand, callbacks, notice);
}

function renderPasswordLoginForm(
  card: HTMLElement,
  api: DocSpaceApiClient,
  portalTitle: string,
  brandName: string,
  callbacks: AuthGatewayCallbacks,
  initialBanner: string
): void {
  authDraft.activeStep = "login";
  card.classList.remove("is-tfa-enroll");
  const form = document.createElement("form");
  form.className = "ds-auth-form";
  const subtitle = brandName && brandName !== portalTitle
    ? `${brandName} - ${t("docspace.brand.portalSubtitle")}`
    : t("docspace.brand.portalSubtitle");
  const heading = createHeading(t("docspace.auth.loginTitle"), subtitle, portalTitle, brandName);
  const accountField = createTextField("ds-login-email", t("docspace.auth.loginAccountLabel"), authDraft.loginAccount, t("docspace.auth.loginAccountPlaceholder"));
  const passField = createPasswordField("ds-login-password", t("docspace.auth.passwordLabel"), t("docspace.auth.loginPasswordPlaceholder"), authDraft.loginPassword);
  bindDraftInput(accountField.input, (val) => { authDraft.loginAccount = val; });
  bindDraftInput(passField.input, (val) => { authDraft.loginPassword = val; });
  const errBox = createErrorBanner(initialBanner || authDraft.transientErrorBanner);
  bindDraftInput(accountField.input, () => {
    if (errBox.textContent) authDraft.transientErrorBanner = errBox.textContent;
  });
  const submitBtn = createSubmitButton("ds-login-submit-btn", t("docspace.auth.loginBtn"));

  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    runWithButtonBusy(submitBtn, () =>
      executePasswordLogin(card, api, portalTitle, brandName, accountField.input.value, passField.input.value, errBox, callbacks)
    );
  });
  appendLoginFormNodes(form, heading, accountField.wrap, passField.wrap, errBox, submitBtn);
  mountLoginCardContents(card, form);
  queueMicrotask(() => accountField.input.focus?.());
  tryExchangeSsoCallbackFromUrl(card, api, portalTitle, brandName, errBox, submitBtn, callbacks);
  appendPublicSsoButtons(card);
}

function appendLoginFormNodes(
  form: HTMLFormElement,
  heading: HTMLElement,
  accountWrap: HTMLElement,
  passWrap: HTMLElement,
  errBox: HTMLElement,
  submitBtn: HTMLButtonElement
): void {
  form.appendChild(heading);
  if (authDraft.ssoErrorMessage) {
    form.appendChild(buildSsoErrorAlertBanner(authDraft.ssoErrorMessage));
  }
  form.append(accountWrap, passWrap, errBox, submitBtn);
}

function mountLoginCardContents(card: HTMLElement, form: HTMLFormElement): void {
  const fragment = document.createDocumentFragment();
  if (authDraft.adminBannerMessage) {
    fragment.appendChild(buildEditorialAuthBanner(authDraft.adminBannerMessage));
  }
  fragment.appendChild(form);
  card.replaceChildren(fragment);
}

function consumeSsoErrorFromUrl(): void {
  if (typeof window === "undefined") return;
  const params = new URLSearchParams(window.location.search);
  const rawSsoError = params.get("ssoError")?.trim() ?? "";
  if (!rawSsoError) return;
  authDraft.ssoErrorMessage = rawSsoError;
  const cleanUrl = new URL(window.location.href);
  cleanUrl.searchParams.delete("ssoError");
  if (!cleanUrl.searchParams.get("app")) {
    cleanUrl.searchParams.set("app", "docspace");
  }
  window.history.replaceState({}, "", `${cleanUrl.pathname}${cleanUrl.search}${cleanUrl.hash}`);
}

function buildSsoErrorAlertBanner(ssoErrorText: string): HTMLElement {
  const banner = document.createElement("div");
  banner.className = "ds-auth-error-banner";
  banner.setAttribute("role", "alert");
  banner.textContent = `${t("docspace.r7.ssoLoginErrorPrefix")}${ssoErrorText}`;
  return banner;
}

function clearSsoCallbackQueryParamsPreservingDocSpace(): void {
  if (typeof window === "undefined") return;
  const cleanUrl = new URL(window.location.href);
  for (const paramKey of ["ssoProvider", "ssoAccount", "ssoTs", "ssoSig"]) {
    cleanUrl.searchParams.delete(paramKey);
  }
  if (!cleanUrl.searchParams.get("app")) {
    cleanUrl.searchParams.set("app", "docspace");
  }
  window.history.replaceState({}, "", `${cleanUrl.pathname}${cleanUrl.search}${cleanUrl.hash}`);
}

function tryExchangeSsoCallbackFromUrl(
  card: HTMLElement,
  api: DocSpaceApiClient,
  portalTitle: string,
  brandName: string,
  errBox: HTMLElement,
  submitBtn: HTMLButtonElement,
  callbacks: AuthGatewayCallbacks
): void {
  if (typeof window === "undefined") return;
  const params = new URLSearchParams(window.location.search);
  const providerId = params.get("ssoProvider")?.trim() ?? "";
  const account = params.get("ssoAccount")?.trim() ?? "";
  const timestamp = Number(params.get("ssoTs") ?? "0");
  const signature = params.get("ssoSig")?.trim() ?? "";
  if (!providerId || !account || !timestamp || !signature) return;
  if (isSsoExchangeInFlight || lastExchangedSsoSignature === signature) return;
  void completeSsoExchangeLogin(
    card,
    api,
    portalTitle,
    brandName,
    { providerId, account, timestamp, signature },
    errBox,
    submitBtn,
    callbacks
  );
}

async function completeSsoExchangeLogin(
  card: HTMLElement,
  api: DocSpaceApiClient,
  portalTitle: string,
  brandName: string,
  payload: { providerId: string; account: string; timestamp: number; signature: string },
  errBox: HTMLElement,
  submitBtn: HTMLButtonElement,
  callbacks: AuthGatewayCallbacks
): Promise<void> {
  isSsoExchangeInFlight = true;
  lastExchangedSsoSignature = payload.signature;
  submitBtn.disabled = true;
  errBox.textContent = t("docspace.r11.ssoExchangingHint");
  try {
    const loginRes = await api.request<ExtendedLoginResult>("POST", "/api/v1/auth/sso-exchange", payload, true);
    clearSsoCallbackQueryParamsPreservingDocSpace();
    errBox.textContent = "";
    const activeCard = card.isConnected
      ? card
      : (typeof document !== "undefined" ? document.querySelector<HTMLElement>(".ds-auth-card") ?? card : card);
    await finalizeSsoExchangeResult(activeCard, api, portalTitle, brandName, payload.account, loginRes, errBox, callbacks);
  } catch (err: unknown) {
    clearSsoCallbackQueryParamsPreservingDocSpace();
    errBox.textContent = err instanceof Error ? err.message : t("docspace.admin.operationFailed");
  } finally {
    isSsoExchangeInFlight = false;
    submitBtn.disabled = false;
  }
}

async function finalizeSsoExchangeResult(
  card: HTMLElement,
  api: DocSpaceApiClient,
  portalTitle: string,
  brandName: string,
  account: string,
  loginRes: ExtendedLoginResult,
  errBox: HTMLElement,
  callbacks: AuthGatewayCallbacks
): Promise<void> {
  authDraft.loginAccount = account;
  if (tryEnterForcedTfaSetupStep(card, api, portalTitle, brandName, loginRes, "", callbacks)) {
    return;
  }
  if (loginRes.requiresTfa && loginRes.tfaChallengeToken) {
    authDraft.activeStep = "tfa";
    authDraft.tfaChallengeToken = loginRes.tfaChallengeToken;
    authDraft.tfaCode = "";
    renderTfaChallengeForm(card, api, portalTitle, brandName, loginRes.tfaChallengeToken, callbacks);
    return;
  }
  if (loginRes.accessToken) api.setAccessToken(loginRes.accessToken);
  const resolvedUser =
    loginRes.user ??
    (loginRes.accessToken ? await api.request<UserProfile>("GET", "/api/v1/auth/me", undefined, true).catch(() => null) : null);
  if (!resolvedUser) {
    errBox.textContent = t("docspace.admin.operationFailed");
    return;
  }
  resetAuthGatewayDraft();
  callbacks.onAuthenticated(resolvedUser);
}

function appendPublicSsoButtons(card: HTMLElement): void {
  void fetch("/api/v1/auth/sso-providers")
    .then((resp) => (resp.ok ? resp.json() : null))
    .then((parsed: { data?: Array<{ id?: string; protocol: string; displayName: string; issuerOrHost?: string }> } | null) => {
      if (!card.isConnected || authDraft.activeStep !== "login") return;
      const rawProviders = Array.isArray(parsed?.data) ? parsed.data : [];
      const ssoProviders = rawProviders.filter(
        (prov): prov is { id: string; protocol: string; displayName: string } =>
          Boolean(prov.id?.trim()) && (prov.protocol === "oidc" || prov.protocol === "saml")
      );
      if (ssoProviders.length === 0) return;
      const box = document.createElement("div");
      box.className = "ds-toolbar-group";
      box.style.cssText = "margin-top:12px;flex-wrap:wrap;justify-content:center;";
      for (const prov of ssoProviders) {
        box.appendChild(buildSingleSsoButton(card, prov));
      }
      card.appendChild(box);
    })
    .catch((err: unknown) => {
      console.warn("load public SSO providers failed:", err);
    });
}

function buildSingleSsoButton(
  card: HTMLElement,
  prov: { id: string; protocol: string; displayName: string }
): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "ds-btn ds-btn-secondary";
  btn.dataset.ssoProviderId = prov.id;
  btn.textContent = `${t("docspace.enterpriseExt.ssoLoginPrefix")} ${prov.displayName} (${prov.protocol.toUpperCase()})`;
  btn.addEventListener("click", () => {
    if (btn.disabled || isSsoExchangeInFlight || card.dataset.ssoRedirecting === "1") return;
    card.dataset.ssoRedirecting = "1";
    card.querySelectorAll<HTMLButtonElement>("button").forEach((peerBtn) => {
      peerBtn.disabled = true;
    });
    btn.classList.add("is-busy");
    const redirectTarget = `${window.location.origin}/?app=docspace`;
    const authorizeUrl = `/api/v1/auth/sso/${encodeURIComponent(prov.id)}/authorize?redirect=${encodeURIComponent(redirectTarget)}`;
    window.location.assign(authorizeUrl);
  });
  return btn;
}

async function executePasswordLogin(
  card: HTMLElement,
  api: DocSpaceApiClient,
  portalTitle: string,
  brandName: string,
  account: string,
  password: string,
  errBox: HTMLElement,
  callbacks: AuthGatewayCallbacks
): Promise<void> {
  errBox.textContent = "";
  authDraft.transientErrorBanner = "";
  authDraft.ssoErrorMessage = "";
  card.querySelector(".ds-auth-error-banner")?.remove();
  authDraft.loginAccount = account;
  authDraft.loginPassword = password;
  if (!account.trim() || !password) {
    errBox.textContent = t("docspace.auth.accountOrPasswordRequired") !== "docspace.auth.accountOrPasswordRequired"
      ? t("docspace.auth.accountOrPasswordRequired")
      : "请输入登录账号和密码";
    return;
  }
  try {
    const res = (await api.loginWithPassword(account, password)) as ExtendedLoginResult;
    if (tryEnterForcedTfaSetupStep(card, api, portalTitle, brandName, res, "", callbacks)) {
      return;
    }
    if (res.requiresTfa && res.tfaChallengeToken) {
      authDraft.activeStep = "tfa";
      authDraft.tfaChallengeToken = res.tfaChallengeToken;
      authDraft.tfaCode = "";
      renderTfaChallengeForm(card, api, portalTitle, brandName, res.tfaChallengeToken, callbacks);
      return;
    }
    if (res.user) {
      resetAuthGatewayDraft();
      callbacks.onAuthenticated(res.user);
    }
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : t("docspace.admin.operationFailed");
    authDraft.transientErrorBanner = message;
    errBox.textContent = message;
  }
}

function tryEnterForcedTfaSetupStep(
  card: HTMLElement,
  api: DocSpaceApiClient,
  portalTitle: string,
  brandName: string,
  loginRes: ExtendedLoginResult,
  pendingNotice: string,
  callbacks: AuthGatewayCallbacks
): boolean {
  if (!loginRes.requiresTfaSetup || !loginRes.tfaSetupToken) {
    return false;
  }
  const safeSecret = loginRes.secretBase32 || loginRes.secret || "";
  authDraft.activeStep = "tfa_setup";
  authDraft.tfaSetupToken = loginRes.tfaSetupToken;
  authDraft.tfaSetupSecret = safeSecret;
  authDraft.tfaSetupOtpAuthUri = loginRes.otpAuthUri?.trim() || `otpauth://totp/DocSpace?secret=${encodeURIComponent(safeSecret)}&issuer=DocSpace`;
  authDraft.tfaSetupBackupCodes = Array.isArray(loginRes.backupCodes) ? [...loginRes.backupCodes] : [];
  authDraft.tfaSetupCode = "";
  authDraft.tfaSetupPendingNotice = pendingNotice;
  renderForcedTfaEnrollForm(card, api, portalTitle, brandName, callbacks);
  return true;
}

function renderForcedTfaEnrollForm(
  card: HTMLElement,
  api: DocSpaceApiClient,
  portalTitle: string,
  brandName: string,
  callbacks: AuthGatewayCallbacks
): void {
  authDraft.activeStep = "tfa_setup";
  card.classList.add("is-tfa-enroll");
  const form = document.createElement("form");
  form.className = "ds-auth-form";
  const heading = createHeading(t("docspace.auth.tfaSetupTitle"), t("docspace.auth.tfaSetupDesc"), portalTitle, brandName);
  const qrSection = buildForcedTfaQrAndSecretSection();
  const codeField = createTextField("ds-tfa-enroll-code", t("docspace.auth.tfaCodeLabel"), authDraft.tfaSetupCode, "000000");
  bindDraftInput(codeField.input, (val) => { authDraft.tfaSetupCode = val; });
  const errBox = createErrorBanner("");
  const submitBtn = createSubmitButton("ds-tfa-enroll-submit-btn", t("docspace.auth.tfaSetupConfirmBtn"));
  const backBtn = buildBackToSignInButton(card, api, portalTitle, brandName, callbacks);

  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    runWithButtonBusy(submitBtn, () => submitForcedTfaEnrollment(api, codeField.input.value, errBox, callbacks));
  });
  form.append(heading, qrSection, codeField.wrap, errBox, submitBtn, backBtn);
  card.replaceChildren(form);
  queueMicrotask(() => codeField.input.focus?.());
}

function buildForcedTfaQrAndSecretSection(): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "ds-totp-enroll-box";
  const qrRow = document.createElement("div");
  qrRow.className = "ds-totp-qr-row";
  const qrFrame = document.createElement("div");
  qrFrame.className = "ds-totp-qr-frame";
  qrFrame.appendChild(renderStandardQrCodeSvg(authDraft.tfaSetupOtpAuthUri, 140));

  const secretCol = document.createElement("div");
  secretCol.className = "ds-totp-secret-col";
  const secretField = createTextField("ds-tfa-enroll-secret", t("docspace.profileView.tfaSecretLabel"), authDraft.tfaSetupSecret, "");
  secretField.input.readOnly = true;
  const copySecretBtn = buildCopySmallButton(t("docspace.profileView.copySecretBtn"), authDraft.tfaSetupSecret, secretField.input);
  secretCol.append(secretField.wrap, copySecretBtn);
  qrRow.append(qrFrame, secretCol);
  wrap.appendChild(qrRow);

  if (authDraft.tfaSetupBackupCodes.length > 0) {
    wrap.appendChild(buildForcedTfaBackupCodesBox(authDraft.tfaSetupBackupCodes));
  }
  return wrap;
}

function buildForcedTfaBackupCodesBox(codes: readonly string[]): HTMLElement {
  const box = document.createElement("div");
  box.className = "ds-totp-backup-box";
  const head = document.createElement("div");
  head.className = "ds-section-card-head";
  const grid = document.createElement("div");
  grid.className = "ds-totp-backup-grid";
  for (const codeItem of codes) {
    grid.appendChild(Object.assign(document.createElement("code"), { className: "ds-totp-backup-chip", textContent: codeItem }));
  }
  const downloadBtn = Object.assign(document.createElement("button"), {
    type: "button" as const,
    className: "ds-btn ds-btn-secondary ds-btn-xs",
    textContent: t("docspace.r16.downloadBackupCodesBtn")
  });
  downloadBtn.dataset.action = "download-recovery-codes";
  downloadBtn.addEventListener("click", () => downloadRecoveryCodesTxt(codes));
  const btnBar = Object.assign(document.createElement("div"), { className: "ds-toolbar-group" });
  btnBar.append(buildCopySmallButton(t("docspace.profileView.copyBackupCodesBtn"), codes.join("\n"), grid), downloadBtn);
  head.append(
    Object.assign(document.createElement("span"), { className: "ds-acl-sub", textContent: t("docspace.profileView.backupCodesLabel") }),
    btnBar
  );
  box.append(head, grid);
  return box;
}

function buildCopySmallButton(
  labelText: string,
  copyValue: string,
  fallbackSelectEl?: FallbackSelectableElement
): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "ds-btn ds-btn-secondary ds-btn-xs";
  btn.textContent = labelText;
  btn.addEventListener("click", () => {
    void copyTextAndNotify(copyValue, {
      fallbackSelectEl,
      onCopied: () => {
        btn.textContent = t("docspace.admin.copySuccess");
      }
    });
  });
  return btn;
}

async function submitForcedTfaEnrollment(
  api: DocSpaceApiClient,
  rawCode: string,
  errBox: HTMLElement,
  callbacks: AuthGatewayCallbacks
): Promise<void> {
  errBox.textContent = "";
  const cleanCode = rawCode.trim();
  if (!cleanCode) {
    errBox.textContent = t("docspace.r11.tfaCodeRequiredError");
    return;
  }
  try {
    const enrollRes = await api.request<ExtendedLoginResult>(
      "POST",
      "/api/v1/auth/tfa/enroll-complete",
      { tfaSetupToken: authDraft.tfaSetupToken, code: cleanCode },
      true
    );
    if (enrollRes.accessToken) {
      api.setAccessToken(enrollRes.accessToken);
    }
    const finalUser = enrollRes.user ?? (await api.request<UserProfile>("GET", "/api/v1/auth/me", undefined, true));
    const notice = authDraft.tfaSetupPendingNotice || undefined;
    resetAuthGatewayDraft();
    callbacks.onAuthenticated(finalUser, notice);
  } catch (err: unknown) {
    errBox.textContent = err instanceof Error ? err.message : t("docspace.admin.operationFailed");
  }
}

function buildBackToSignInButton(
  card: HTMLElement,
  api: DocSpaceApiClient,
  portalTitle: string,
  brandName: string,
  callbacks: AuthGatewayCallbacks
): HTMLButtonElement {
  const backBtn = document.createElement("button");
  backBtn.type = "button";
  backBtn.className = "ds-btn ds-btn-ghost";
  backBtn.textContent = t("docspace.auth.backToLogin");
  backBtn.addEventListener("click", () => {
    authDraft.activeStep = "login";
    authDraft.tfaChallengeToken = "";
    authDraft.tfaCode = "";
    authDraft.tfaSetupToken = "";
    authDraft.tfaSetupCode = "";
    renderPasswordLoginForm(card, api, portalTitle, brandName, callbacks, "");
  });
  return backBtn;
}

function renderTfaChallengeForm(
  card: HTMLElement,
  api: DocSpaceApiClient,
  portalTitle: string,
  brandName: string,
  challengeToken: string,
  callbacks: AuthGatewayCallbacks
): void {
  authDraft.activeStep = "tfa";
  authDraft.tfaChallengeToken = challengeToken;
  card.classList.remove("is-tfa-enroll");
  const form = document.createElement("form");
  form.className = "ds-auth-form";
  const subText = authDraft.loginAccount ? `${authDraft.loginAccount} · ${t("docspace.auth.tfaDesc")}` : t("docspace.auth.tfaDesc");
  const heading = createHeading(t("docspace.auth.tfaTitle"), subText, portalTitle, brandName);
  const codeField = createTextField("ds-tfa-code", t("docspace.auth.tfaCodeLabel"), authDraft.tfaCode, "000000");
  bindDraftInput(codeField.input, (val) => { authDraft.tfaCode = val; });
  const errBox = createErrorBanner("");
  const verifyBtn = createSubmitButton("ds-tfa-verify-btn", t("docspace.auth.tfaVerifyBtn"));
  const backBtn = buildBackToSignInButton(card, api, portalTitle, brandName, callbacks);

  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const cleanCode = codeField.input.value.trim();
    if (!cleanCode) {
      errBox.textContent = t("docspace.r11.tfaCodeRequiredError");
      codeField.input.focus?.();
      return;
    }
    runWithButtonBusy(verifyBtn, async () => {
      errBox.textContent = "";
      try {
        const res = await api.verifyTfaLogin(challengeToken, cleanCode);
        if (res.user) {
          resetAuthGatewayDraft();
          callbacks.onAuthenticated(res.user);
        }
      } catch (err: unknown) {
        errBox.textContent = err instanceof Error ? err.message : t("docspace.admin.operationFailed");
      }
    });
  });
  form.append(heading, codeField.wrap, errBox, verifyBtn, backBtn);
  card.replaceChildren(form);
  queueMicrotask(() => codeField.input.focus?.());
}

async function renderInviteAcceptForm(
  card: HTMLElement,
  api: DocSpaceApiClient,
  portalTitle: string,
  brandName: string,
  inviteToken: string,
  callbacks: AuthGatewayCallbacks
): Promise<void> {
  card.classList.remove("is-tfa-enroll");
  const loadingBox = Object.assign(document.createElement("div"), {
    className: "ds-stage-loading",
    textContent: t("docspace.r11.inviteValidatingHint")
  });
  loadingBox.setAttribute("role", "status");
  card.replaceChildren(loadingBox);
  let roleLabel = t("docspace.portalRoles.user");
  try {
    const info = await api.inspectInvitation(inviteToken);
    if (!card.isConnected) return;
    roleLabel = t(`docspace.portalRoles.${info.targetPortalType}`);
  } catch (err: unknown) {
    if (!card.isConnected) return;
    clearInviteQueryParamFromUrl();
    const msg = err instanceof Error ? err.message : t("docspace.admin.operationFailed");
    renderPasswordLoginForm(card, api, portalTitle, brandName, callbacks, msg);
    return;
  }
  if (authDraft.inviteToken !== inviteToken) {
    authDraft.inviteToken = inviteToken;
    authDraft.inviteAccount = "";
    authDraft.inviteDisplayName = "";
    authDraft.invitePassword = "";
    authDraft.inviteConfirmPassword = "";
  }
  authDraft.activeStep = "invite";
  buildInviteRegistrationDom(card, api, portalTitle, brandName, inviteToken, roleLabel, callbacks);
}

function buildInviteRegistrationDom(
  card: HTMLElement,
  api: DocSpaceApiClient,
  portalTitle: string,
  brandName: string,
  inviteToken: string,
  roleLabel: string,
  callbacks: AuthGatewayCallbacks
): void {
  const form = document.createElement("form");
  form.className = "ds-auth-form";
  const heading = createHeading(t("docspace.auth.inviteTitle"), t("docspace.auth.inviteTargetRole", { role: roleLabel }), portalTitle, brandName);
  const accountField = createTextField("ds-inv-email", t("docspace.auth.memberAccountLabel"), authDraft.inviteAccount, t("docspace.auth.memberAccountPlaceholder"));
  const nameField = createTextField("ds-inv-name", t("docspace.auth.displayNameLabel"), authDraft.inviteDisplayName, t("docspace.auth.displayNamePlaceholder"));
  const passField = createPasswordField("ds-inv-password", t("docspace.auth.passwordLabel"), t("docspace.auth.passwordPlaceholder"), authDraft.invitePassword);
  const confirmField = createPasswordField("ds-inv-password-confirm", t("docspace.auth.confirmPasswordLabel"), t("docspace.auth.confirmPasswordPlaceholder"), authDraft.inviteConfirmPassword);
  bindDraftInput(accountField.input, (val) => { authDraft.inviteAccount = val; });
  bindDraftInput(nameField.input, (val) => { authDraft.inviteDisplayName = val; });
  bindDraftInput(passField.input, (val) => { authDraft.invitePassword = val; });
  bindDraftInput(confirmField.input, (val) => { authDraft.inviteConfirmPassword = val; });

  const pwdHintEl = Object.assign(document.createElement("div"), {
    className: "ds-acl-sub",
    textContent: formatPasswordPolicyHintText(activePasswordPolicy)
  });
  pwdHintEl.dataset.passwordPolicyHint = "true";
  const errBox = createErrorBanner("");
  const joinBtn = createSubmitButton("ds-inv-submit-btn", t("docspace.auth.inviteAcceptBtn"));
  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    runWithButtonBusy(joinBtn, () =>
      submitInviteRegistration(card, api, portalTitle, brandName, inviteToken, nameField.input.value, accountField.input.value, passField.input.value, confirmField.input.value, errBox, callbacks)
    );
  });
  form.append(heading, accountField.wrap, nameField.wrap, passField.wrap, pwdHintEl, confirmField.wrap, errBox, joinBtn);
  card.replaceChildren(form);
  queueMicrotask(() => accountField.input.focus?.());
}

function clearInviteQueryParamFromUrl(): void {
  if (typeof window === "undefined") return;
  const cleanUrl = new URL(window.location.href);
  if (!cleanUrl.searchParams.has("invite")) return;
  cleanUrl.searchParams.delete("invite");
  window.history.replaceState({}, "", `${cleanUrl.pathname}${cleanUrl.search}${cleanUrl.hash}`);
}

export function validateInviteRegistrationFields(
  displayName: string,
  account: string,
  password: string,
  confirmPassword: string,
  policy?: AuthPasswordPolicySpec
): string {
  const cleanAccount = account.trim();
  const cleanName = displayName.trim();
  if (!cleanAccount || !cleanName) {
    return t("docspace.r9.requiredFieldError");
  }
  if (cleanAccount.includes("@") && !isValidEmailAddress(cleanAccount)) {
    return t("docspace.r14.invalidEmailFormatErr");
  }
  const pwdErr = validateAuthPasswordWithPolicy(password, policy);
  if (pwdErr) return pwdErr;
  if (password !== confirmPassword) {
    return t("docspace.auth.passwordMismatchError");
  }
  return "";
}

async function submitInviteRegistration(
  card: HTMLElement,
  api: DocSpaceApiClient,
  portalTitle: string,
  brandName: string,
  inviteToken: string,
  displayName: string,
  account: string,
  password: string,
  confirmPassword: string,
  errBox: HTMLElement,
  callbacks: AuthGatewayCallbacks
): Promise<void> {
  errBox.textContent = "";
  const validationErr = validateInviteRegistrationFields(
    displayName,
    account,
    password,
    confirmPassword,
    activePasswordPolicy
  );
  if (validationErr) {
    errBox.textContent = validationErr;
    return;
  }
  try {
    const res = (await api.acceptInvitation(inviteToken, displayName.trim(), account.trim(), password)) as ExtendedLoginResult;
    clearInviteQueryParamFromUrl();
    const notice = res.isDowngradedToUser ? t("docspace.auth.downgradedNotice") : "";
    if (tryEnterForcedTfaSetupStep(card, api, portalTitle, brandName, res, notice, callbacks)) {
      return;
    }
    resetAuthGatewayDraft();
    if (res.user) callbacks.onAuthenticated(res.user, notice || undefined);
  } catch (err: unknown) {
    errBox.textContent = err instanceof Error ? err.message : t("docspace.admin.operationFailed");
  }
}

function renderLinkPasswordForm(
  card: HTMLElement,
  api: DocSpaceApiClient,
  portalTitle: string,
  brandName: string,
  callbacks: AuthGatewayCallbacks
): void {
  authDraft.activeStep = "link_password";
  card.classList.remove("is-tfa-enroll");
  const form = document.createElement("form");
  form.className = "ds-auth-form";
  const heading = createHeading(t("docspace.auth.linkPasswordTitle"), t("docspace.auth.linkPasswordDesc"), portalTitle, brandName);
  const passField = createPasswordField("ds-link-pwd", t("docspace.auth.passwordLabel"), t("docspace.auth.loginPasswordPlaceholder"), authDraft.linkPassword);
  bindDraftInput(passField.input, (val) => { authDraft.linkPassword = val; });
  const errBox = createErrorBanner("");
  const unlockBtn = createSubmitButton("ds-link-unlock-btn", t("docspace.auth.linkPasswordBtn"));

  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    submitLinkPasswordVerification(api, passField.input, unlockBtn, errBox, callbacks);
  });
  form.append(heading, passField.wrap, errBox, unlockBtn);
  card.replaceChildren(form);
  queueMicrotask(() => passField.input.focus?.());
}

function submitLinkPasswordVerification(
  api: DocSpaceApiClient,
  passInput: HTMLInputElement,
  unlockBtn: HTMLButtonElement,
  errBox: HTMLElement,
  callbacks: AuthGatewayCallbacks
): void {
  const cleanPwd = passInput.value;
  if (!cleanPwd) {
    errBox.textContent = t("docspace.auth.passwordRequired") !== "docspace.auth.passwordRequired"
      ? t("docspace.auth.passwordRequired")
      : "请输入访问密码";
    passInput.focus?.();
    return;
  }
  runWithButtonBusy(unlockBtn, async () => {
    errBox.textContent = "";
    try {
      const { linkToken } = api.getExternalLinkCredentials();
      await api.verifyLinkPassword(linkToken, cleanPwd);
      authDraft.linkPassword = "";
      callbacks.onExternalLinkUnlocked();
    } catch (err: unknown) {
      errBox.textContent = err instanceof Error ? err.message : t("docspace.admin.operationFailed");
    }
  });
}

function createHeading(
  titleText: string,
  subText: string,
  portalTitle: string,
  brandName: string
): HTMLElement {
  const box = document.createElement("div");
  box.className = "ds-auth-heading";
  const fallbackChar = resolveFallbackInitial(portalTitle, brandName);
  const mark = document.createElement("div");
  mark.className = "ds-auth-hero-mark";
  mark.dataset.dsAuthLogo = "true";
  mark.dataset.dsFallbackChar = fallbackChar;
  populateBrandLogoMark(mark, authDraft.resolvedLogoUrl, fallbackChar);

  const h2 = Object.assign(document.createElement("h2"), { textContent: titleText });
  const desc = Object.assign(document.createElement("p"), { textContent: subText });
  box.append(mark, h2, desc);
  return box;
}

function createTextField(
  id: string,
  labelText: string,
  defaultValue: string,
  placeholderText: string
): { wrap: HTMLElement; input: HTMLInputElement } {
  const wrap = document.createElement("label");
  wrap.className = "ds-field";
  const span = document.createElement("span");
  span.textContent = labelText;
  const input = document.createElement("input");
  input.id = id;
  input.type = "text";
  input.value = defaultValue;
  input.placeholder = placeholderText;
  input.autocomplete = "off";
  input.className = "ds-input";
  wrap.append(span, input);
  return { wrap, input };
}

function createPasswordField(
  id: string,
  labelText: string,
  placeholderText: string,
  defaultValue = ""
): { wrap: HTMLElement; input: HTMLInputElement } {
  const wrap = document.createElement("div");
  wrap.className = "ds-field";
  const span = Object.assign(document.createElement("span"), { textContent: labelText });
  const row = Object.assign(document.createElement("div"), { className: "ds-password-wrap" });

  const input = document.createElement("input");
  input.id = id;
  input.type = "password";
  input.value = defaultValue;
  input.placeholder = placeholderText;
  input.className = "ds-input";

  const toggleBtn = document.createElement("button");
  toggleBtn.type = "button";
  toggleBtn.className = "ds-password-toggle";
  toggleBtn.textContent = t("docspace.auth.showPassword");
  toggleBtn.addEventListener("click", () => {
    const isHidden = input.type === "password";
    input.type = isHidden ? "text" : "password";
    toggleBtn.textContent = isHidden ? t("docspace.auth.hidePassword") : t("docspace.auth.showPassword");
  });

  row.append(input, toggleBtn);
  wrap.append(span, row);
  return { wrap, input };
}

function createErrorBanner(text: string): HTMLElement {
  const banner = document.createElement("div");
  banner.className = "ds-auth-error";
  banner.textContent = text;
  return banner;
}

function createSubmitButton(id: string, label: string): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.id = id;
  btn.type = "submit";
  btn.className = "ds-btn ds-btn-primary ds-btn-block";
  btn.textContent = label;
  return btn;
}
