import { SUPPORTED_LOCALES, getLocale, setLocale, t, type LocaleCode } from "../i18n/core";
import {
  bindAsyncModalSubmit,
  createStandardModalShell,
  mountLivePasswordPolicyHint,
  runWithButtonBusy,
  validateDynamicPassword,
  type DynamicPasswordPolicySpec
} from "./adminModals";
import { formatDateTimeInPortalTimezone, type SessionDto } from "./adminTypesAndApi";
import { buildProfileThemeAndNotifyCard } from "./aiAgentAndThemeExt";
import { DocSpaceApiError, type DocSpaceApiClient } from "./apiClient";
import { copyTextAndNotify, type FallbackSelectableElement } from "./clipboardFallback";
import { notifyRequestError, showDocSpaceToast } from "./floatingProgress";
import {
  fetchPublicGovernance,
  isValidEmailAddress,
  isValidPhoneNumber,
  normalizeAndValidateTrustedDomains,
  normalizeTrustedMailDomain
} from "./portalGovernanceViews";
import { renderQrCodeSvgElement } from "./qrCodeGenerator";
import { triggerSafeBlobDownload } from "./safeBlobDownload";
import type { BootstrapStatus, UserProfile } from "./types";
import { hasMountedDocSpaceWorkspace, notifyPortalOrProfileUpdated } from "./workspaceApp";

export {
  isValidEmailAddress,
  isValidPhoneNumber,
  normalizeAndValidateTrustedDomains,
  normalizeTrustedMailDomain
};

export interface TotpSetupDto {
  secretBase32: string;
  secret?: string;
  otpAuthUri?: string;
  backupCodes: string[];
}

function ensureProfileLoadingPlaceholder(container: HTMLElement): void {
  if (container.childElementCount > 0) return;
  const placeholder = document.createElement("div");
  placeholder.className = "ds-stage-loading";
  placeholder.textContent = t("docspace.admin.loadingSectionHint");
  container.appendChild(placeholder);
}

function replaceStageAtomically(container: HTMLElement, nextNode: Node): void {
  const scrollHost = container.closest<HTMLElement>(".ds-entries-container") ?? container;
  const savedTop = scrollHost.scrollTop;
  const frag = document.createDocumentFragment();
  frag.appendChild(nextNode);
  container.replaceChildren(frag);
  if (savedTop > 0) {
    scrollHost.scrollTop = savedTop;
  }
}

interface ProfileDraftSnapshot {
  displayName: string;
  email: string;
  phone: string;
}

interface PendingLocaleProfileDraft {
  userId: string;
  draft: ProfileDraftSnapshot;
  expiresAt: number;
}

let pendingLocaleProfileDraft: PendingLocaleProfileDraft | null = null;

function readCachedLocaleProfileDraft(userId: string): ProfileDraftSnapshot | null {
  if (!pendingLocaleProfileDraft) return null;
  if (pendingLocaleProfileDraft.userId !== userId || Date.now() > pendingLocaleProfileDraft.expiresAt) {
    pendingLocaleProfileDraft = null;
    return null;
  }
  return pendingLocaleProfileDraft.draft;
}

const profileRenderGenerationMap = new WeakMap<HTMLElement, number>();

function assembleProfileCenterStack(
  container: HTMLElement,
  api: DocSpaceApiClient,
  currentUser: UserProfile,
  onProfileUpdated: (updated: UserProfile) => void,
  themeCard: HTMLElement,
  sessionsCard: HTMLElement,
  govPolicy: DynamicPasswordPolicySpec,
  isMandatoryTfa: boolean,
  reload: () => void
): HTMLElement {
  const wrap = Object.assign(document.createElement("div"), { className: "ds-admin-stack" });
  let nextAvatarUrl = currentUser.avatarDataUrl ?? "";
  const infoSection = buildProfileInfoCard(api, currentUser, () => nextAvatarUrl, reload);
  const heroCard = buildProfileHeroCard(
    api,
    currentUser,
    infoSection.readDraft,
    (url) => { nextAvatarUrl = url; },
    reload,
    () => {
      if (!hasMountedDocSpaceWorkspace() && container.isConnected) {
        void renderProfileCenterView(container, api, currentUser, onProfileUpdated);
      }
    }
  );
  const secRow = Object.assign(document.createElement("div"), { className: "ds-profile-cards-2col" });
  secRow.append(buildChangePasswordCard(api, govPolicy), buildTotpCard(api, currentUser, isMandatoryTfa, reload));
  wrap.append(heroCard, infoSection.card, themeCard, secRow, sessionsCard);
  return wrap;
}

export async function renderProfileCenterView(
  container: HTMLElement,
  api: DocSpaceApiClient,
  currentUser: UserProfile,
  onProfileUpdated: (updated: UserProfile) => void
): Promise<void> {
  const currentGeneration = (profileRenderGenerationMap.get(container) ?? 0) + 1;
  profileRenderGenerationMap.set(container, currentGeneration);
  ensureProfileLoadingPlaceholder(container);
  const reload = (): void => {
    void api.request<UserProfile>("GET", "/api/v1/auth/me").then((fresh) => {
      onProfileUpdated(fresh);
      notifyPortalOrProfileUpdated();
      void renderProfileCenterView(container, api, fresh, onProfileUpdated);
    }).catch(notifyRequestError);
  };
  const [themeCard, bootstrap, gov] = await Promise.all([
    buildProfileThemeAndNotifyCard(api),
    api.request<BootstrapStatus>("GET", "/api/v1/portal/bootstrap", undefined, true).catch(() => null),
    fetchPublicGovernance()
  ]);
  if (profileRenderGenerationMap.get(container) !== currentGeneration) return;
  const sessionsCard = await buildActiveSessionsCard(api, gov.timezoneName, reload);
  if (profileRenderGenerationMap.get(container) !== currentGeneration) return;
  const wrap = assembleProfileCenterStack(
    container,
    api,
    currentUser,
    onProfileUpdated,
    themeCard,
    sessionsCard,
    gov as unknown as DynamicPasswordPolicySpec,
    bootstrap?.tfaMode === "totp",
    reload
  );
  replaceStageAtomically(container, wrap);
}

function buildProfileHeroCard(
  api: DocSpaceApiClient,
  user: UserProfile,
  readDraft: () => ProfileDraftSnapshot,
  onAvatarSynced: (url: string) => void,
  onSaved: () => void,
  onStandaloneLocaleRerender: () => void
): HTMLElement {
  const hero = document.createElement("section");
  hero.className = "ds-profile-hero";
  const left = document.createElement("div");
  left.className = "ds-profile-hero-left";
  const avatarPicker = buildAvatarPickerRow(user, async (dataUrl) => {
    await persistProfileAvatarWithDraft(api, user, readDraft(), dataUrl);
    onAvatarSynced(dataUrl);
    onSaved();
  });
  const meta = buildProfileHeroMeta(user);
  left.append(avatarPicker, meta);
  hero.append(left, buildLanguageToggleRow(user.id, readDraft, onStandaloneLocaleRerender));
  return hero;
}

async function persistProfileAvatarWithDraft(
  api: DocSpaceApiClient,
  user: UserProfile,
  draft: ProfileDraftSnapshot,
  avatarDataUrl: string
): Promise<void> {
  const effectiveName = draft.displayName.trim() || user.displayName;
  const hasUsername = Boolean((user.username || "").trim());
  const rawEmail = draft.email.trim();
  const rawPhone = draft.phone.trim();
  const cleanEmail = !rawEmail || isValidEmailAddress(rawEmail) ? rawEmail : (user.email || "");
  const cleanPhone = !rawPhone || isValidPhoneNumber(rawPhone) ? rawPhone : (user.phone || "");
  const keepLegacyContact = !hasUsername && !cleanEmail && !cleanPhone;
  const finalEmail = keepLegacyContact ? (user.email || "") : cleanEmail;
  const finalPhone = keepLegacyContact ? (user.phone || "") : cleanPhone;
  await api.request("PATCH", "/api/v1/auth/me", {
    displayName: effectiveName,
    email: finalEmail,
    phone: finalPhone,
    clearEmail: finalEmail === "" && Boolean(user.email),
    clearPhone: finalPhone === "" && Boolean(user.phone),
    avatarDataUrl
  });
}

function buildProfileHeroMeta(user: UserProfile): HTMLElement {
  const meta = document.createElement("div");
  meta.className = "ds-profile-hero-meta";
  const nameRow = document.createElement("div");
  nameRow.className = "ds-profile-hero-name";
  const rolePill = Object.assign(document.createElement("span"), {
    className: "ds-pin-badge",
    textContent: t(`docspace.portalRoles.${user.portalType}`)
  });
  nameRow.append(document.createTextNode(user.displayName), rolePill);
  const sub = document.createElement("div");
  sub.className = "ds-profile-hero-sub";
  const accountHandle = `@${user.username || user.email || user.phone || user.id.slice(0, 6)}`;
  if (user.capabilities.hasPersonalSpace) {
    const quotaVal = user.quotaBytes > 0 ? `${(user.quotaBytes / (1024 * 1024 * 1024)).toFixed(1)} GB` : t("docspace.brand.storageUnlimited");
    sub.textContent = `${accountHandle} · ${t("docspace.brand.storageQuotaTitle")}: ${quotaVal}`;
  } else {
    sub.textContent = accountHandle;
  }
  meta.append(nameRow, sub);
  return meta;
}

function buildProfileInfoCard(
  api: DocSpaceApiClient,
  user: UserProfile,
  getAvatarUrl: () => string,
  onSaved: () => void
): { card: HTMLElement; readDraft: () => ProfileDraftSnapshot } {
  const card = document.createElement("section");
  card.className = "ds-panel-section";
  const h3 = Object.assign(document.createElement("h3"), { textContent: t("docspace.profileView.basicInfoTitle") });
  const cachedDraft = readCachedLocaleProfileDraft(user.id);
  const nameIn = makeField(t("docspace.auth.displayNameLabel"), cachedDraft ? cachedDraft.displayName : user.displayName);
  const accountIn = makeField(t("docspace.auth.accountLabel"), user.username || user.email || user.phone || "");
  accountIn.input.disabled = true;
  const emailIn = makeField(t("docspace.auth.emailLabel"), cachedDraft ? cachedDraft.email : (user.email || ""));
  const phoneIn = makeField(t("docspace.profileView.phoneLabel"), cachedDraft ? cachedDraft.phone : (user.phone || ""));
  const errEl = Object.assign(document.createElement("div"), { className: "ds-auth-error" });
  const msgEl = Object.assign(document.createElement("div"), { className: "ds-acl-sub" });

  const saveBtn = makeBtn(t("docspace.actions.save"), "ds-btn-primary", () => {
    submitProfileBasicInfoUpdate(api, user, saveBtn, nameIn.input.value, emailIn.input.value, phoneIn.input.value, getAvatarUrl(), errEl, msgEl, onSaved);
  });
  const fieldsGrid = Object.assign(document.createElement("div"), { className: "ds-form-grid-2" });
  fieldsGrid.append(nameIn.wrap, accountIn.wrap, emailIn.wrap, phoneIn.wrap);
  const bar = Object.assign(document.createElement("div"), { className: "ds-toolbar-group" });
  bar.append(saveBtn, msgEl);
  card.append(h3, fieldsGrid, errEl, bar);
  return {
    card,
    readDraft: () => ({
      displayName: nameIn.input.value,
      email: emailIn.input.value,
      phone: phoneIn.input.value
    })
  };
}

function validateProfileBasicFields(
  user: UserProfile,
  rawName: string,
  rawEmail: string,
  rawPhone: string
): { cleanName: string; cleanEmail: string; cleanPhone: string; errorText: string } {
  const cleanName = rawName.trim();
  if (!cleanName) {
    return { cleanName: "", cleanEmail: "", cleanPhone: "", errorText: t("docspace.r9.requiredFieldError") };
  }
  const cleanEmail = rawEmail.trim();
  if (cleanEmail && !isValidEmailAddress(cleanEmail)) {
    return { cleanName, cleanEmail, cleanPhone: "", errorText: t("docspace.r14.invalidEmailFormatErr") };
  }
  const cleanPhone = rawPhone.trim();
  if (cleanPhone && !isValidPhoneNumber(cleanPhone)) {
    return { cleanName, cleanEmail, cleanPhone, errorText: t("docspace.r14.invalidPhoneFormatErr") };
  }
  const hasUsername = Boolean((user.username || "").trim());
  if (!hasUsername && !cleanEmail && !cleanPhone) {
    return { cleanName, cleanEmail, cleanPhone, errorText: t("docspace.profileView.contactRequiredError") };
  }
  return { cleanName, cleanEmail, cleanPhone, errorText: "" };
}

function submitProfileBasicInfoUpdate(
  api: DocSpaceApiClient,
  user: UserProfile,
  saveBtn: HTMLButtonElement,
  rawName: string,
  rawEmail: string,
  rawPhone: string,
  avatarDataUrl: string,
  errEl: HTMLElement,
  msgEl: HTMLElement,
  onSaved: () => void
): void {
  errEl.textContent = "";
  msgEl.textContent = "";
  const validated = validateProfileBasicFields(user, rawName, rawEmail, rawPhone);
  if (validated.errorText) {
    errEl.textContent = validated.errorText;
    showDocSpaceToast(validated.errorText, true);
    return;
  }
  runWithButtonBusy(saveBtn, async () => {
    await api.request("PATCH", "/api/v1/auth/me", {
      displayName: validated.cleanName,
      email: validated.cleanEmail,
      phone: validated.cleanPhone,
      clearEmail: validated.cleanEmail === "" && Boolean(user.email),
      clearPhone: validated.cleanPhone === "" && Boolean(user.phone),
      avatarDataUrl
    });
    pendingLocaleProfileDraft = null;
    msgEl.textContent = t("docspace.profileView.savedTip");
    showDocSpaceToast(t("docspace.profileView.savedTip"), false);
    onSaved();
  }, (err: unknown) => {
    const resolvedMsg = formatProfileSaveError(err);
    errEl.textContent = resolvedMsg;
    showDocSpaceToast(resolvedMsg, true);
  });
}

function formatProfileSaveError(err: unknown): string {
  if (err instanceof DocSpaceApiError) {
    if (err.statusCode === 409) {
      return err.message || t("docspace.profileView.contactConflictError");
    }
    if (err.statusCode === 400) {
      return err.message || t("docspace.profileView.contactRequiredError");
    }
    return err.message;
  }
  return err instanceof Error ? err.message : t("docspace.admin.operationFailed");
}

function buildLanguageToggleRow(
  userId: string,
  readDraft: () => ProfileDraftSnapshot,
  onStandaloneLocaleRerender: () => void
): HTMLElement {
  const langRow = document.createElement("div");
  langRow.className = "ds-toolbar-group";
  const langLabel = Object.assign(document.createElement("span"), {
    className: "ds-acl-sub",
    textContent: t("docspace.profileView.languageLabel")
  });
  langRow.appendChild(langLabel);
  const activeLocale = getLocale();
  for (const loc of SUPPORTED_LOCALES) {
    const variant = loc.code === activeLocale ? "ds-btn-primary" : "ds-btn-secondary";
    const locBtn = makeBtn(loc.nativeLabel, variant, () => {
      if (loc.code === getLocale()) return;
      pendingLocaleProfileDraft = {
        userId,
        draft: readDraft(),
        expiresAt: Date.now() + 2500
      };
      setLocale(loc.code as LocaleCode);
      onStandaloneLocaleRerender();
    });
    locBtn.dataset.localeCode = loc.code;
    langRow.appendChild(locBtn);
  }
  return langRow;
}

function buildAvatarPickerRow(user: UserProfile, onPersistAvatar: (dataUrl: string) => Promise<void>): HTMLElement {
  const row = document.createElement("div");
  row.className = "ds-toolbar-group";
  let committedUrl = user.avatarDataUrl ?? "";
  const preview = buildAvatarPreviewCircle(user);
  const renderThumb = (url: string): void => renderAvatarPreviewThumb(preview, url, user.displayName);
  renderThumb(committedUrl);

  const fileIn = Object.assign(document.createElement("input"), { type: "file", accept: "image/*" });
  fileIn.style.display = "none";
  const uploadBtn = makeBtn(t("docspace.profileView.uploadAvatarBtn"), "ds-btn-secondary", () => {
    if (!clearBtn.disabled) fileIn.click();
  });
  const clearBtn = makeBtn(t("docspace.profileView.clearAvatarBtn"), "ds-btn-ghost", () => {
    if (uploadBtn.disabled) return;
    applyAvatarMutationWithRollback(clearBtn, uploadBtn, "", () => committedUrl, (next) => { committedUrl = next; }, renderThumb, onPersistAvatar);
  });
  fileIn.addEventListener("change", () => {
    const picked = fileIn.files?.[0];
    fileIn.value = "";
    if (!picked || uploadBtn.disabled || clearBtn.disabled) return;
    runWithButtonBusy(uploadBtn, async () => {
      clearBtn.disabled = true;
      const previousUrl = committedUrl;
      try {
        const dataUrl = await cropSquareImageFileToDataUrl(picked, 160);
        renderThumb(dataUrl);
        await onPersistAvatar(dataUrl);
        committedUrl = dataUrl;
      } catch (err: unknown) {
        renderThumb(previousUrl);
        throw err;
      } finally {
        clearBtn.disabled = false;
      }
    });
  });
  row.append(preview, fileIn, uploadBtn, clearBtn);
  return row;
}

function applyAvatarMutationWithRollback(
  primaryBtn: HTMLButtonElement,
  peerBtn: HTMLButtonElement,
  targetUrl: string,
  readCommitted: () => string,
  writeCommitted: (url: string) => void,
  renderThumb: (url: string) => void,
  onPersistAvatar: (url: string) => Promise<void>
): void {
  const previousUrl = readCommitted();
  runWithButtonBusy(primaryBtn, async () => {
    peerBtn.disabled = true;
    renderThumb(targetUrl);
    try {
      await onPersistAvatar(targetUrl);
      writeCommitted(targetUrl);
    } catch (err: unknown) {
      renderThumb(previousUrl);
      throw err;
    } finally {
      peerBtn.disabled = false;
    }
  });
}

function buildAvatarPreviewCircle(user: UserProfile): HTMLElement {
  const preview = document.createElement("div");
  preview.style.cssText = "width:56px;height:56px;border-radius:50%;overflow:hidden;display:flex;align-items:center;justify-content:center;color:#fff;font-weight:700;font-size:20px;flex-shrink:0;";
  preview.style.background = user.avatarColor || "var(--ds-accent)";
  return preview;
}

function renderAvatarPreviewThumb(preview: HTMLElement, url: string, displayName: string): void {
  preview.replaceChildren();
  if (url) {
    const img = Object.assign(document.createElement("img"), { src: url });
    img.style.cssText = "width:100%;height:100%;object-fit:cover;";
    preview.appendChild(img);
  } else {
    preview.textContent = (displayName || "U").slice(0, 1).toUpperCase();
  }
}

export function cropSquareImageFileToDataUrl(file: File, targetSize: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("read image failed"));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("decode image failed"));
      img.onload = () => {
        const side = Math.min(img.width, img.height);
        const sx = Math.floor((img.width - side) / 2);
        const sy = Math.floor((img.height - side) / 2);
        const canvas = document.createElement("canvas");
        canvas.width = targetSize;
        canvas.height = targetSize;
        const ctx = canvas.getContext("2d");
        ctx?.drawImage(img, sx, sy, side, side, 0, 0, targetSize, targetSize);
        resolve(canvas.toDataURL("image/png", 0.9));
      };
      img.src = String(reader.result ?? "");
    };
    reader.readAsDataURL(file);
  });
}

function buildChangePasswordCard(
  api: DocSpaceApiClient,
  initialPolicy?: DynamicPasswordPolicySpec | null
): HTMLElement {
  const card = document.createElement("section");
  card.className = "ds-panel-section";
  const h3 = Object.assign(document.createElement("h3"), { textContent: t("docspace.profileView.changePasswordTitle") });
  const oldIn = makeField(t("docspace.profileView.oldPasswordLabel"), "", "password");
  const newIn = makeField(t("docspace.profileView.newPasswordLabel"), "", "password");
  const policyHandle = mountLivePasswordPolicyHint(newIn.wrap, initialPolicy);
  const confirmIn = makeField(t("docspace.auth.confirmPasswordLabel"), "", "password");
  const errEl = Object.assign(document.createElement("div"), { className: "ds-auth-error" });

  const saveBtn = makeBtn(t("docspace.profileView.updatePasswordBtn"), "ds-btn-secondary", () => {
    submitProfilePasswordChange(api, saveBtn, oldIn.input, newIn.input, confirmIn.input, policyHandle, errEl);
  });
  card.append(h3, oldIn.wrap, newIn.wrap, confirmIn.wrap, errEl, saveBtn);
  return card;
}

function submitProfilePasswordChange(
  api: DocSpaceApiClient,
  saveBtn: HTMLButtonElement,
  oldInput: HTMLInputElement,
  newInput: HTMLInputElement,
  confirmInput: HTMLInputElement,
  policyHandle: ReturnType<typeof mountLivePasswordPolicyHint>,
  errEl: HTMLElement
): void {
  errEl.textContent = "";
  if (!oldInput.value || !newInput.value || !confirmInput.value) {
    errEl.textContent = t("docspace.r9.requiredFieldError");
    return;
  }
  const syncPwdErr = validateDynamicPassword(newInput.value, policyHandle.getSyncPolicy());
  if (syncPwdErr) {
    errEl.textContent = syncPwdErr;
    return;
  }
  if (newInput.value !== confirmInput.value) {
    errEl.textContent = t("docspace.auth.passwordMismatchError");
    return;
  }
  runWithButtonBusy(saveBtn, async () => {
    const livePolicy = await policyHandle.getLatestPolicy();
    const liveErr = validateDynamicPassword(newInput.value, livePolicy);
    if (liveErr) {
      throw new Error(liveErr);
    }
    await api.request("POST", "/api/v1/security/password", {
      oldPassword: oldInput.value,
      newPassword: newInput.value
    });
    oldInput.value = "";
    newInput.value = "";
    confirmInput.value = "";
    showDocSpaceToast(t("docspace.profileView.passwordChangedTip"), false);
  }, (err: unknown) => {
    errEl.textContent = err instanceof Error ? err.message : t("docspace.admin.operationFailed");
  });
}

function buildTotpCard(
  api: DocSpaceApiClient,
  user: UserProfile,
  isMandatoryTfa: boolean,
  onUpdated: () => void
): HTMLElement {
  const card = document.createElement("section");
  card.className = "ds-panel-section";
  const head = document.createElement("div");
  head.className = "ds-section-card-head";
  const h3 = Object.assign(document.createElement("h3"), { textContent: t("docspace.profileView.tfaTitle") });
  const badge = Object.assign(document.createElement("span"), {
    className: `ds-status-dot ${user.isTotpEnabled ? "is-ok" : ""}`,
    textContent: user.isTotpEnabled ? t("docspace.admin.totpEnabledBadge") : t("docspace.admin.statusDisabled")
  });
  head.append(h3, badge);

  const status = Object.assign(document.createElement("p"), {
    className: "ds-acl-sub",
    textContent: user.isTotpEnabled ? t("docspace.profileView.tfaEnabledStatus") : t("docspace.profileView.tfaDisabledStatus")
  });
  const slot = document.createElement("div");
  slot.className = "ds-admin-stack";
  card.append(head, status, slot);

  if (user.isTotpEnabled) {
    renderEnabledTotpControls(slot, api, isMandatoryTfa, onUpdated);
    return card;
  }
  const mountInitialSetupTrigger = (): void => {
    const setupBtn = makeBtn(t("docspace.profileView.beginTfaBtn"), "ds-btn-primary", () => {
      runWithButtonBusy(setupBtn, async () => {
        const res = await api.request<TotpSetupDto>("POST", "/api/v1/security/tfa/setup");
        renderTotpConfirmBox(slot, api, res, onUpdated, mountInitialSetupTrigger);
      });
    });
    slot.replaceChildren(setupBtn);
  };
  mountInitialSetupTrigger();
  return card;
}

function renderEnabledTotpControls(
  slot: HTMLElement,
  api: DocSpaceApiClient,
  isMandatoryTfa: boolean,
  onUpdated: () => void
): void {
  const reconfigBtn = makeBtn(t("docspace.profileView.reconfigureTfaBtn"), "ds-btn-secondary", () => {
    confirmAndOpenTotpReconfigure(api, onUpdated);
  });
  if (isMandatoryTfa) {
    const policyNote = Object.assign(document.createElement("div"), {
      className: "ds-auth-banner",
      textContent: t("docspace.profileView.tfaMandatoryPolicyHint")
    });
    const disabledBtn = makeBtn(t("docspace.profileView.disableTfaBtn"), "ds-btn-danger", () => undefined);
    disabledBtn.disabled = true;
    const bar = Object.assign(document.createElement("div"), { className: "ds-toolbar-group" });
    bar.append(reconfigBtn, disabledBtn);
    slot.append(policyNote, bar);
    return;
  }
  const pwdIn = makeField(t("docspace.auth.passwordLabel"), "", "password");
  const errEl = Object.assign(document.createElement("div"), { className: "ds-auth-error" });
  const disBtn = makeBtn(t("docspace.profileView.disableTfaBtn"), "ds-btn-danger", () => {
    const cleanPwd = pwdIn.input.value.trim();
    if (!cleanPwd) {
      errEl.textContent = t("docspace.r11.disableTfaPasswordRequiredErr");
      pwdIn.input.focus();
      return;
    }
    errEl.textContent = "";
    runWithButtonBusy(disBtn, async () => {
      await api.request("POST", "/api/v1/security/tfa/disable", { password: pwdIn.input.value });
      showDocSpaceToast(t("docspace.admin.actionDoneToast"), false);
      onUpdated();
    }, (err: unknown) => {
      errEl.textContent = err instanceof Error ? err.message : t("docspace.admin.operationFailed");
    });
  });
  const bar = Object.assign(document.createElement("div"), { className: "ds-toolbar-group" });
  bar.append(disBtn, reconfigBtn);
  slot.append(pwdIn.wrap, errEl, bar);
}

export function confirmAndOpenTotpReconfigure(api: DocSpaceApiClient, onConfirmed: () => void): void {
  const { backdrop, modal } = createStandardModalShell(t("docspace.profileView.reconfigureTfaBtn"), { widthPx: 460 });
  const descEl = Object.assign(document.createElement("p"), {
    className: "ds-acl-sub",
    textContent: t("docspace.profileView.reconfigureTfaConfirmDesc")
  });
  descEl.style.margin = "0";
  const pwdIn = makeField(t("docspace.auth.passwordLabel"), "", "password");
  const errEl = Object.assign(document.createElement("div"), { className: "ds-auth-error" });
  const actions = Object.assign(document.createElement("div"), { className: "ds-modal-actions" });
  const cancelBtn = makeBtn(t("docspace.actions.cancel"), "ds-btn-ghost", () => backdrop.remove());
  const confirmBtn = makeBtn(t("docspace.profileView.reconfigureTfaBtn"), "ds-btn-primary", () => undefined);
  actions.append(cancelBtn, confirmBtn);
  modal.append(descEl, pwdIn.wrap, errEl, actions);
  bindEnterTriggerOnInput(pwdIn.input, confirmBtn);
  bindAsyncModalSubmit({
    modal,
    backdrop,
    submitBtn: confirmBtn,
    errEl,
    onSubmit: async () => {
      const rawPassword = pwdIn.input.value;
      if (!rawPassword.trim()) {
        errEl.textContent = t("docspace.r16.reconfigureTfaPasswordRequiredErr");
        pwdIn.input.focus?.();
        return false;
      }
      const setup = await api.request<TotpSetupDto>("POST", "/api/v1/security/tfa/setup", { password: rawPassword });
      mountTotpSetupConfirmDialog(api, setup, onConfirmed, rawPassword);
      return true;
    }
  });
  queueMicrotask(() => pwdIn.input.focus?.());
}

function bindEnterTriggerOnInput(inputEl: HTMLInputElement, targetBtn: HTMLButtonElement): void {
  inputEl.addEventListener("keydown", (ev: KeyboardEvent) => {
    if (ev.key !== "Enter") return;
    ev.preventDefault();
    ev.stopPropagation();
    if (!targetBtn.disabled) targetBtn.click();
  });
}

export async function openTotpSetupModal(
  api: DocSpaceApiClient,
  onConfirmed: () => void,
  currentPassword?: string
): Promise<void> {
  const setupPayload = currentPassword !== undefined ? { password: currentPassword } : undefined;
  const setup = await api
    .request<TotpSetupDto>("POST", "/api/v1/security/tfa/setup", setupPayload)
    .catch((err: unknown) => {
      notifyRequestError(err);
      return null;
    });
  if (!setup) return;
  mountTotpSetupConfirmDialog(api, setup, onConfirmed, currentPassword);
}

function mountTotpSetupConfirmDialog(
  api: DocSpaceApiClient,
  setup: TotpSetupDto,
  onConfirmed: () => void,
  currentPassword?: string
): void {
  const { backdrop, modal } = createStandardModalShell(t("docspace.admin.setupTotpBtn"), { widthPx: 520 });
  const body = buildTotpEnrollBodyElements(setup);
  const codeIn = makeField(t("docspace.auth.tfaCodeLabel"), "", "text", "000000");
  const errEl = Object.assign(document.createElement("div"), { className: "ds-auth-error" });
  const actions = Object.assign(document.createElement("div"), { className: "ds-modal-actions" });
  const cancelBtn = makeBtn(t("docspace.actions.cancel"), "ds-btn-ghost", () => backdrop.remove());
  const confirmBtn = makeBtn(t("docspace.profileView.confirmTfaBtn"), "ds-btn-primary", () => undefined);
  actions.append(cancelBtn, confirmBtn);
  modal.append(body, codeIn.wrap, errEl, actions);
  bindEnterTriggerOnInput(codeIn.input, confirmBtn);

  bindAsyncModalSubmit({
    modal,
    backdrop,
    submitBtn: confirmBtn,
    errEl,
    onSubmit: async () => {
      const cleanCode = codeIn.input.value.trim();
      if (!cleanCode) {
        errEl.textContent = t("docspace.r9.requiredFieldError");
        return false;
      }
      const confirmBody = currentPassword !== undefined ? { code: cleanCode, password: currentPassword } : { code: cleanCode };
      await api.request("POST", "/api/v1/security/tfa/confirm", confirmBody);
      showDocSpaceToast(t("docspace.admin.actionDoneToast"), false);
      onConfirmed();
      return true;
    }
  });
  queueMicrotask(() => codeIn.input.focus?.());
}

function renderTotpConfirmBox(
  slot: HTMLElement,
  api: DocSpaceApiClient,
  setup: TotpSetupDto,
  onConfirmed: () => void,
  onCancel?: () => void
): void {
  const enrollBody = buildTotpEnrollBodyElements(setup);
  const codeIn = makeField(t("docspace.auth.tfaCodeLabel"), "", "text", "000000");
  const errEl = Object.assign(document.createElement("div"), { className: "ds-auth-error" });
  const confirmBtn = makeBtn(t("docspace.profileView.confirmTfaBtn"), "ds-btn-primary", () => {
    const cleanCode = codeIn.input.value.trim();
    if (!cleanCode) {
      errEl.textContent = t("docspace.r9.requiredFieldError");
      return;
    }
    errEl.textContent = "";
    runWithButtonBusy(confirmBtn, async () => {
      await api.request("POST", "/api/v1/security/tfa/confirm", { code: cleanCode });
      showDocSpaceToast(t("docspace.admin.actionDoneToast"), false);
      onConfirmed();
    }, (err: unknown) => {
      errEl.textContent = err instanceof Error ? err.message : t("docspace.admin.operationFailed");
    });
  });
  bindEnterTriggerOnInput(codeIn.input, confirmBtn);
  const cancelBtn = makeBtn(t("docspace.actions.cancel"), "ds-btn-ghost", () => {
    if (onCancel) onCancel();
    else slot.replaceChildren();
  });
  cancelBtn.dataset.action = "cancel-totp-enroll";
  const bar = Object.assign(document.createElement("div"), { className: "ds-toolbar-group" });
  bar.append(confirmBtn, cancelBtn);
  slot.replaceChildren(enrollBody, codeIn.wrap, errEl, bar);
  queueMicrotask(() => codeIn.input.focus?.());
}

function buildTotpEnrollBodyElements(setup: TotpSetupDto): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "ds-totp-enroll-box";
  const safeSecret = setup.secretBase32 || setup.secret || "";
  const effectiveUri = setup.otpAuthUri?.trim() || `otpauth://totp/DocSpace?secret=${encodeURIComponent(safeSecret)}&issuer=DocSpace`;
  const hint = Object.assign(document.createElement("p"), {
    className: "ds-acl-sub",
    textContent: t("docspace.profileView.qrScanHint")
  });
  const qrCard = buildQrAndSecretRow(effectiveUri, safeSecret);
  const backupCard = buildBackupCodesSection(Array.isArray(setup.backupCodes) ? setup.backupCodes : []);
  wrap.append(hint, qrCard, backupCard);
  return wrap;
}

function buildQrAndSecretRow(otpAuthUri: string, secretBase32: string): HTMLElement {
  const row = document.createElement("div");
  row.className = "ds-totp-qr-row";
  const qrWrap = document.createElement("div");
  qrWrap.className = "ds-totp-qr-frame";
  qrWrap.appendChild(renderQrCodeSvgElement(otpAuthUri, 148));

  const rightCol = document.createElement("div");
  rightCol.className = "ds-totp-secret-col";
  const secretField = makeField(t("docspace.profileView.tfaSecretLabel"), secretBase32);
  secretField.input.readOnly = true;
  const btnBar = document.createElement("div");
  btnBar.className = "ds-toolbar-group";
  btnBar.append(
    makeCopyValueBtn(t("docspace.profileView.copySecretBtn"), secretBase32, secretField.input),
    makeCopyValueBtn(t("docspace.profileView.copyUriBtn"), otpAuthUri, secretField.input)
  );
  rightCol.append(secretField.wrap, btnBar);
  row.append(qrWrap, rightCol);
  return row;
}

export function downloadRecoveryCodesTxt(
  codes: readonly string[],
  fileName = "docspace-recovery-codes.txt"
): void {
  const textBody = `${codes.join("\n")}\n`;
  if (typeof Blob !== "undefined" && typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
    const blob = new Blob([textBody], { type: "text/plain;charset=utf-8" });
    triggerSafeBlobDownload(blob, fileName, (anchor) => {
      anchor.dataset.downloadRecoveryCodes = "true";
    });
  }
  showDocSpaceToast(t("docspace.r16.backupCodesDownloadedToast"), false);
}

function buildBackupCodesSection(codes: readonly string[]): HTMLElement {
  const box = document.createElement("div");
  box.className = "ds-totp-backup-box";
  const head = document.createElement("div");
  head.className = "ds-section-card-head";
  const label = Object.assign(document.createElement("span"), {
    className: "ds-acl-sub",
    textContent: t("docspace.profileView.backupCodesLabel")
  });
  const grid = document.createElement("div");
  grid.className = "ds-totp-backup-grid";
  for (const code of codes) {
    const chip = document.createElement("code");
    chip.className = "ds-totp-backup-chip";
    chip.textContent = code;
    grid.appendChild(chip);
  }
  const downloadBtn = makeBtn(t("docspace.r16.downloadBackupCodesBtn"), "ds-btn-secondary", () => {
    downloadRecoveryCodesTxt(codes);
  });
  downloadBtn.dataset.action = "download-recovery-codes";
  const btnGroup = Object.assign(document.createElement("div"), { className: "ds-toolbar-group" });
  btnGroup.append(makeCopyValueBtn(t("docspace.profileView.copyBackupCodesBtn"), codes.join("\n"), grid), downloadBtn);
  head.append(label, btnGroup);
  box.append(head, grid);
  return box;
}

function makeCopyValueBtn(
  labelText: string,
  valueText: string,
  fallbackSelectEl?: FallbackSelectableElement
): HTMLButtonElement {
  const copyBtn = makeBtn(labelText, "ds-btn-secondary", () => {
    void copyTextAndNotify(valueText, {
      fallbackSelectEl,
      onCopied: () => {
        copyBtn.textContent = t("docspace.admin.copySuccess");
      }
    });
  });
  return copyBtn;
}

async function buildActiveSessionsCard(
  api: DocSpaceApiClient,
  timezoneName: string,
  onUpdated: () => void
): Promise<HTMLElement> {
  const card = document.createElement("section");
  card.className = "ds-panel-section";
  const rawSessions = await api.request<SessionDto[]>("GET", "/api/v1/security/sessions").catch(() => []);
  const sessions = Array.isArray(rawSessions) ? rawSessions : [];
  const hasOtherSessions = sessions.some((sess) => !sess.isCurrent);

  const hdr = document.createElement("div");
  hdr.className = "ds-section-card-head";
  const h3 = Object.assign(document.createElement("h3"), { textContent: t("docspace.profileView.sessionsTitle") });
  const revokeAllBtn = makeBtn(t("docspace.profileView.revokeOthersBtn"), "ds-btn-secondary", () => {
    runWithButtonBusy(revokeAllBtn, async () => {
      await api.request("POST", "/api/v1/security/sessions/revoke-others");
      showDocSpaceToast(t("docspace.admin.actionDoneToast"), false);
      onUpdated();
    });
  });
  revokeAllBtn.disabled = !hasOtherSessions;
  hdr.append(h3, revokeAllBtn);
  card.appendChild(hdr);

  for (const sess of sessions) {
    card.appendChild(buildSessionEntryRow(api, sess, timezoneName, onUpdated));
  }
  return card;
}

function buildSessionEntryRow(
  api: DocSpaceApiClient,
  sess: SessionDto,
  timezoneName: string,
  onUpdated: () => void
): HTMLElement {
  const row = document.createElement("div");
  row.className = "ds-entry-row";
  const info = document.createElement("div");
  info.className = "ds-session-info";
  const formattedTime = formatDateTimeInPortalTimezone(sess.lastSeenAt, timezoneName);
  const currentTag = sess.isCurrent ? ` (${t("docspace.profileView.currentSessionTag")})` : "";
  const fullText = `${sess.clientIp} · ${sess.userAgent || "-"} · ${formattedTime}${currentTag}`;
  info.textContent = fullText;
  info.title = fullText;
  row.appendChild(info);
  if (!sess.isCurrent) {
    const revokeOneBtn = makeBtn(t("docspace.profileView.revokeOneBtn"), "ds-btn-ghost", () => {
      runWithButtonBusy(revokeOneBtn, async () => {
        await api.request("DELETE", `/api/v1/security/sessions/${encodeURIComponent(sess.id)}`);
        onUpdated();
      });
    });
    row.appendChild(revokeOneBtn);
  }
  return row;
}

function makeField(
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

function makeBtn(label: string, variant: string, onClick: () => void): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = `ds-btn ${variant}`;
  btn.textContent = label;
  btn.addEventListener("click", onClick);
  return btn;
}
