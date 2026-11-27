import { t } from "../i18n/core";
import {
  adminApiHelper,
  formatLocalTodayIsoDate,
  validateInviteExpiryAndMaxUses,
  type AdminUpdatePersonPayload,
  type GroupSummary
} from "./adminTypesAndApi";
import type { DocSpaceApiClient } from "./apiClient";
import { copyTextAndNotify, type FallbackSelectableElement } from "./clipboardFallback";
import { notifyRequestError, showDocSpaceToast } from "./floatingProgress";
import { installModalFocusTrap } from "./focusTrapHelper";
import {
  fetchPublicGovernance,
  getCachedPortalGovernanceFlags,
  isValidEmailAddress,
  isValidPhoneNumber,
  normalizeAndValidateTrustedDomains,
  normalizeTrustedMailDomain
} from "./portalGovernanceViews";
import { renderQrCodeSvgElement, tryRenderQrCodeSvgElement } from "./qrCodeGenerator";
import type { FolderEntry, PortalUserType, RoomType, ShareRole, UserProfile } from "./types";
import { createActionSvgIcon, createFolderVisualBadge } from "./uiIcons";

export {
  isValidEmailAddress,
  isValidPhoneNumber,
  normalizeAndValidateTrustedDomains,
  normalizeTrustedMailDomain
};

const ASSIGNABLE_PORTAL_ROLES: readonly PortalUserType[] = ["user", "room_admin", "admin", "guest"];
const ROOM_ADMIN_INVITE_ROLES: readonly PortalUserType[] = ["user", "guest"];
const PRESET_ROOM_ROLES: readonly ShareRole[] = ["read", "comment", "review", "editing", "content_creator"];
const ALL_ROOM_TYPES: readonly RoomType[] = [
  "editing_room",
  "custom_room",
  "public_room",
  "virtual_data_room",
  "filling_forms_room",
  "ai_room"
];

export interface StandardModalOptions {
  widthPx?: number;
  closeOnBackdrop?: boolean;
}

export interface AsyncModalSubmitOptions {
  modal: HTMLElement;
  backdrop: HTMLElement;
  submitBtn: HTMLButtonElement;
  errEl?: HTMLElement;
  onSubmit: () => Promise<boolean | void> | boolean | void;
}

let modalTitleSeq = 1;

export function runWithButtonBusy(
  btn: HTMLButtonElement,
  task: () => Promise<void> | void,
  onError?: (err: unknown) => void
): void {
  if (btn.disabled) return;
  btn.disabled = true;
  btn.classList.add("is-busy");
  void Promise.resolve()
    .then(task)
    .catch((err: unknown) => {
      if (onError) onError(err);
      else notifyRequestError(err);
    })
    .finally(() => {
      btn.disabled = false;
      btn.classList.remove("is-busy");
    });
}

export function setModalBackdropBusy(backdrop: HTMLElement, isBusy: boolean): void {
  if (isBusy) {
    backdrop.dataset.modalBusy = "1";
  } else {
    delete backdrop.dataset.modalBusy;
  }
  backdrop.querySelectorAll<HTMLButtonElement>(".ds-modal-close-btn, .ds-modal-actions .ds-btn-ghost").forEach((btnEl) => {
    btnEl.disabled = isBusy;
  });
}

export function bindAsyncModalSubmit(opts: AsyncModalSubmitOptions): void {
  const executeSubmit = (): void => {
    if (opts.submitBtn.disabled || opts.backdrop.dataset.modalBusy === "1") return;
    if (opts.errEl) opts.errEl.textContent = "";
    setModalBackdropBusy(opts.backdrop, true);
    runWithButtonBusy(
      opts.submitBtn,
      async () => {
        try {
          const outcome = await opts.onSubmit();
          if (outcome !== false) opts.backdrop.remove();
        } finally {
          if (opts.backdrop.isConnected) setModalBackdropBusy(opts.backdrop, false);
        }
      },
      (err: unknown) => {
        if (opts.backdrop.isConnected) setModalBackdropBusy(opts.backdrop, false);
        const message = err instanceof Error ? err.message : t("docspace.admin.operationFailed");
        if (opts.errEl) opts.errEl.textContent = message;
        else notifyRequestError(err);
      }
    );
  };
  opts.submitBtn.addEventListener("click", executeSubmit);
  opts.modal.addEventListener("keydown", (ev: KeyboardEvent) => {
    const targetTag = (ev.target as HTMLElement | null)?.tagName ?? "";
    if (ev.key === "Enter" && !ev.isComposing && targetTag === "INPUT") {
      ev.preventDefault();
      executeSubmit();
    }
  });
  focusFirstModalControl(opts.modal);
}

export function createStandardModalShell(
  titleText: string,
  options: StandardModalOptions = {}
): { backdrop: HTMLElement; modal: HTMLElement; closeBtn: HTMLButtonElement } {
  const backdrop = document.createElement("div");
  backdrop.className = "ds-modal-backdrop";
  const modal = document.createElement("div");
  modal.className = "ds-modal";
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");
  const titleId = `ds-std-modal-title-${modalTitleSeq++}`;
  modal.setAttribute("aria-labelledby", titleId);
  if (options.widthPx) modal.style.width = `min(${options.widthPx}px, 100%)`;

  const header = document.createElement("div");
  header.className = "ds-modal-header";
  const h3 = Object.assign(document.createElement("h3"), { id: titleId, textContent: titleText });
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "ds-icon-btn ds-modal-close-btn";
  const closeAria = t("docspace.admin.closeModalAria");
  closeBtn.title = closeAria;
  closeBtn.setAttribute("aria-label", closeAria);
  closeBtn.appendChild(createActionSvgIcon("close", 16));
  header.append(h3, closeBtn);
  modal.appendChild(header);
  backdrop.appendChild(modal);

  bindStandardModalDismiss(backdrop, closeBtn, Boolean(options.closeOnBackdrop));
  document.body.appendChild(backdrop);
  installModalFocusTrap(backdrop, modal);
  return { backdrop, modal, closeBtn };
}

type RequestCloseAwareBackdrop = HTMLElement & { __dsRequestClose?: () => void };

function bindStandardModalDismiss(backdrop: HTMLElement, closeBtn: HTMLButtonElement, closeOnBackdrop: boolean): void {
  let isDismissing = false;
  const dismiss = (): void => {
    if (isDismissing || backdrop.dataset.modalBusy === "1") return;
    isDismissing = true;
    document.removeEventListener("keydown", onEscKeyDown);
    try {
      (backdrop as RequestCloseAwareBackdrop).__dsRequestClose?.();
      if (backdrop.isConnected) {
        backdrop.remove();
      }
    } finally {
      isDismissing = false;
    }
  };
  const onEscKeyDown = (ev: KeyboardEvent): void => {
    if (!backdrop.isConnected) {
      document.removeEventListener("keydown", onEscKeyDown);
      return;
    }
    if (backdrop.dataset.modalBusy === "1") return;
    if (ev.key !== "Escape" || ev.defaultPrevented) return;
    const openBackdrops = document.querySelectorAll(".ds-modal-backdrop");
    if (openBackdrops.length > 0 && openBackdrops[openBackdrops.length - 1] !== backdrop) return;
    ev.preventDefault();
    dismiss();
  };
  closeBtn.addEventListener("click", dismiss);
  document.addEventListener("keydown", onEscKeyDown);
  if (closeOnBackdrop) {
    backdrop.addEventListener("click", (ev) => {
      if (ev.target === backdrop) dismiss();
    });
  }
}

function focusFirstModalControl(modal: HTMLElement): void {
  queueMicrotask(() => {
    const first = modal.querySelector<HTMLElement>("input:not([type='hidden']):not([readonly]):not(:disabled), textarea:not([readonly]):not(:disabled), select:not(:disabled)");
    first?.focus();
  });
}

export interface DynamicPasswordPolicySpec {
  passwordMinLen?: number;
  passwordRequireUpper?: boolean;
  passwordRequireDigit?: boolean;
  passwordRequireSymbol?: boolean;
}

export function normalizePasswordPolicySpec(
  raw?: DynamicPasswordPolicySpec | null
): Required<DynamicPasswordPolicySpec> {
  const rawLen = Number(raw?.passwordMinLen);
  const passwordMinLen = Number.isFinite(rawLen) && rawLen >= 6
    ? Math.min(128, Math.max(6, Math.floor(rawLen)))
    : 8;
  return {
    passwordMinLen,
    passwordRequireUpper: Boolean(raw?.passwordRequireUpper),
    passwordRequireDigit: Boolean(raw?.passwordRequireDigit),
    passwordRequireSymbol: Boolean(raw?.passwordRequireSymbol)
  };
}

export function validateDynamicPassword(password: string, rawPolicy?: DynamicPasswordPolicySpec | null): string {
  const policy = normalizePasswordPolicySpec(rawPolicy);
  if (!password || password.length < policy.passwordMinLen) {
    return policy.passwordMinLen === 8
      ? t("docspace.profileView.passwordMinLenError")
      : t("docspace.r16.passwordPolicyMinLenErr", { min: policy.passwordMinLen });
  }
  if (password.length > 128) return t("docspace.r16.passwordTooLongErr");
  if (!password.trim()) return t("docspace.r16.passwordComplexityErr");
  if (policy.passwordRequireUpper && !/[A-Z]/.test(password)) return t("docspace.r16.passwordComplexityErr");
  if (policy.passwordRequireDigit && !/\d/.test(password)) return t("docspace.r16.passwordComplexityErr");
  if (policy.passwordRequireSymbol && !/[^A-Za-z0-9\s]/.test(password)) {
    return t("docspace.r16.passwordComplexityErr");
  }
  return "";
}

export function formatDynamicPasswordPolicyHint(rawPolicy?: DynamicPasswordPolicySpec | null): string {
  const policy = normalizePasswordPolicySpec(rawPolicy);
  const extraParts: string[] = [];
  if (policy.passwordRequireUpper) extraParts.push(t("docspace.r16.passwordHintUpper"));
  if (policy.passwordRequireDigit) extraParts.push(t("docspace.r16.passwordHintDigit"));
  if (policy.passwordRequireSymbol) extraParts.push(t("docspace.r16.passwordHintSymbol"));
  return t("docspace.r16.passwordComplexityHint", { min: policy.passwordMinLen, extra: extraParts.join("") });
}

export async function fetchLivePasswordPolicySpec(
  fallbackPolicy?: DynamicPasswordPolicySpec | null
): Promise<DynamicPasswordPolicySpec> {
  const gov = await fetchPublicGovernance().catch(() => null);
  if (!gov || typeof gov !== "object") {
    return fallbackPolicy ?? {};
  }
  const candidate = gov as unknown as DynamicPasswordPolicySpec;
  const hasAnyPolicyField =
    candidate.passwordMinLen !== undefined ||
    candidate.passwordRequireUpper !== undefined ||
    candidate.passwordRequireDigit !== undefined ||
    candidate.passwordRequireSymbol !== undefined;
  return hasAnyPolicyField ? candidate : (fallbackPolicy ?? {});
}

export function mountLivePasswordPolicyHint(
  hostWrap: HTMLElement,
  initialPolicy?: DynamicPasswordPolicySpec | null
): {
  hintEl: HTMLElement;
  getSyncPolicy: () => DynamicPasswordPolicySpec;
  getLatestPolicy: () => Promise<DynamicPasswordPolicySpec>;
} {
  let currentPolicy: DynamicPasswordPolicySpec = initialPolicy ?? {};
  const hintEl = Object.assign(document.createElement("span"), {
    className: "ds-acl-sub",
    textContent: formatDynamicPasswordPolicyHint(currentPolicy)
  });
  hintEl.dataset.passwordPolicyHint = "1";
  hostWrap.appendChild(hintEl);
  const livePromise = fetchLivePasswordPolicySpec(initialPolicy).then((resolved) => {
    currentPolicy = resolved;
    if (hintEl.isConnected) {
      hintEl.textContent = formatDynamicPasswordPolicyHint(resolved);
    }
    return resolved;
  });
  return {
    hintEl,
    getSyncPolicy: () => currentPolicy,
    getLatestPolicy: () => livePromise
  };
}

function validateCreateMemberFields(
  rawAccount: string,
  rawName: string,
  rawPassword: string,
  rawContact: string,
  policy?: DynamicPasswordPolicySpec | null
): string | null {
  if (!rawAccount.trim() || !rawName.trim()) {
    return t("docspace.r9.requiredFieldError");
  }
  const pwdErr = validateDynamicPassword(rawPassword, policy);
  if (pwdErr) return pwdErr;
  const cleanContact = rawContact.trim();
  if (!cleanContact) return null;
  if (cleanContact.includes("@")) {
    return isValidEmailAddress(cleanContact) ? null : t("docspace.r14.invalidEmailFormatErr");
  }
  if (isValidPhoneNumber(cleanContact)) return null;
  return /^[+\d\s\-()]+$/.test(cleanContact)
    ? t("docspace.r14.invalidPhoneFormatErr")
    : t("docspace.r14.invalidContactFormatErr");
}

async function submitCreateMemberForm(
  api: DocSpaceApiClient,
  accountVal: string,
  nameVal: string,
  pwdVal: string,
  roleVal: PortalUserType,
  contactVal: string,
  pwdPolicyHandle: { getLatestPolicy: () => Promise<DynamicPasswordPolicySpec> },
  errBox: HTMLElement,
  onCreated: () => void
): Promise<boolean> {
  const livePolicy = await pwdPolicyHandle.getLatestPolicy();
  const validationErr = validateCreateMemberFields(accountVal, nameVal, pwdVal, contactVal, livePolicy);
  if (validationErr) {
    errBox.textContent = validationErr;
    return false;
  }
  await adminApiHelper.createPerson(api, accountVal.trim(), nameVal.trim(), pwdVal, roleVal, contactVal.trim());
  onCreated();
  return true;
}

export function openCreateMemberModal(api: DocSpaceApiClient, onCreated: () => void): void {
  const { backdrop, modal } = createStandardModalShell(t("docspace.admin.createMemberBtn"), { widthPx: 480 });
  const accountIn = makeModalField(t("docspace.auth.memberAccountLabel"), "", t("docspace.auth.memberAccountPlaceholder"));
  const nameIn = makeModalField(t("docspace.auth.displayNameLabel"), "", t("docspace.auth.displayNamePlaceholder"));
  const roleSel = makePortalRoleSelect("user");
  const pwdIn = makeModalField(t("docspace.auth.passwordLabel"), "", t("docspace.auth.passwordPlaceholder"), "password");
  const pwdPolicyHandle = mountLivePasswordPolicyHint(
    pwdIn.wrap,
    getCachedPortalGovernanceFlags() as unknown as DynamicPasswordPolicySpec
  );
  const contactIn = makeModalField(t("docspace.auth.emailLabel"), "", t("docspace.auth.contactPlaceholder"));
  const errBox = Object.assign(document.createElement("div"), { className: "ds-auth-error" });
  const { row, confirmBtn } = makeModalActionButtons(backdrop, t("docspace.actions.confirm"));

  modal.append(accountIn.wrap, nameIn.wrap, roleSel.wrap, pwdIn.wrap, contactIn.wrap, errBox, row);
  bindAsyncModalSubmit({
    modal,
    backdrop,
    submitBtn: confirmBtn,
    errEl: errBox,
    onSubmit: () =>
      submitCreateMemberForm(
        api,
        accountIn.input.value,
        nameIn.input.value,
        pwdIn.input.value,
        roleSel.select.value as PortalUserType,
        contactIn.input.value,
        pwdPolicyHandle,
        errBox,
        onCreated
      )
  });
}

interface InvitePresetSelectionHandle {
  wrap: HTMLElement;
  syncGuestRestriction: (isGuestRole: boolean) => void;
  readSelection: () => { presetGroupIds: string[]; presetRoomIds: string[]; presetRoomRole: ShareRole };
}

export function openGenerateInviteModal(api: DocSpaceApiClient, currentUser?: UserProfile): void {
  const { backdrop, modal } = createStandardModalShell(t("docspace.admin.generateInviteBtn"), { widthPx: 560 });
  const allowedRoles = currentUser && !currentUser.capabilities.canManageAllUsers ? ROOM_ADMIN_INVITE_ROLES : ASSIGNABLE_PORTAL_ROLES;
  const canLoadGroups = !currentUser || Boolean(currentUser.capabilities.canManageGroups);
  const roleSel = makePortalRoleSelect("user", allowedRoles);
  const boundsRow = buildInviteExpiryAndUsesControls();
  const presetBox = buildInvitePresetSelectorsSlot(api, canLoadGroups);
  roleSel.select.addEventListener("change", () => {
    presetBox.syncGuestRestriction(roleSel.select.value === "guest");
  });

  const resultBox = Object.assign(document.createElement("div"), { className: "ds-panel-section" });
  resultBox.style.display = "none";
  const errBox = Object.assign(document.createElement("div"), { className: "ds-auth-error" });
  const { row, confirmBtn } = makeModalActionButtons(backdrop, t("docspace.actions.confirm"));

  confirmBtn.addEventListener("click", () => {
    handleGeneratePortalInviteClick(api, backdrop, roleSel.select, boundsRow, presetBox, resultBox, errBox, confirmBtn);
  });
  modal.append(roleSel.wrap, boundsRow.grid, presetBox.wrap, resultBox, errBox, row);
  focusFirstModalControl(modal);
}

function buildInviteExpiryAndUsesControls(): {
  grid: HTMLElement;
  expInput: HTMLInputElement;
  usesInput: HTMLInputElement;
} {
  const expField = makeModalField(t("docspace.r12.inviteExpiresLabel"), "", "", "date");
  expField.input.min = formatLocalTodayIsoDate();
  expField.input.dataset.field = "invite-expires-date";
  const usesField = makeModalField(
    t("docspace.r12.inviteMaxUsesLabel"),
    "",
    t("docspace.r12.inviteMaxUsesOptionalPlaceholder"),
    "number"
  );
  usesField.input.min = "1";
  usesField.input.step = "1";
  usesField.input.dataset.field = "invite-max-uses";
  const grid = Object.assign(document.createElement("div"), { className: "ds-form-grid-2" });
  grid.append(expField.wrap, usesField.wrap);
  return { grid, expInput: expField.input, usesInput: usesField.input };
}

function handleGeneratePortalInviteClick(
  api: DocSpaceApiClient,
  backdrop: HTMLElement,
  roleSelect: HTMLSelectElement,
  bounds: { expInput: HTMLInputElement; usesInput: HTMLInputElement },
  presetBox: InvitePresetSelectionHandle,
  resultBox: HTMLElement,
  errBox: HTMLElement,
  confirmBtn: HTMLButtonElement
): void {
  if (confirmBtn.disabled || backdrop.dataset.modalBusy === "1") return;
  errBox.textContent = "";
  const validated = validateInviteExpiryAndMaxUses(
    bounds.expInput.value,
    Boolean(bounds.expInput.validity?.badInput),
    bounds.usesInput.value,
    Boolean(bounds.usesInput.validity?.badInput)
  );
  if (validated.errorText) {
    errBox.textContent = validated.errorText;
    return;
  }
  setModalBackdropBusy(backdrop, true);
  runWithButtonBusy(confirmBtn, async () => {
    try {
      const presets = presetBox.readSelection();
      const res = await adminApiHelper.createInviteLink(api, roleSelect.value as PortalUserType, {
        ...presets,
        maxUseCount: validated.maxUseCount,
        expiresAt: validated.expiresAt,
        expiresInHours: validated.expiresInHours
      });
      const fullUrl = `${window.location.origin}/?app=docspace&invite=${encodeURIComponent(res.token)}`;
      resultBox.style.display = "flex";
      renderCopyableValue(resultBox, t("docspace.admin.inviteUrlLabel"), fullUrl);
    } finally {
      if (backdrop.isConnected) setModalBackdropBusy(backdrop, false);
    }
  }, (err: unknown) => {
    if (backdrop.isConnected) setModalBackdropBusy(backdrop, false);
    errBox.textContent = err instanceof Error ? err.message : t("docspace.admin.operationFailed");
  });
}

function buildInvitePresetSelectorsSlot(api: DocSpaceApiClient, canLoadGroups = true): InvitePresetSelectionHandle {
  const wrap = document.createElement("div");
  wrap.className = "ds-modal-form-stack";
  const groupInputs: Array<{ id: string; checkbox: HTMLInputElement }> = [];
  const roomInputs: Array<{ id: string; checkbox: HTMLInputElement }> = [];
  const groupsContainer = document.createElement("div");
  const roomsContainer = document.createElement("div");
  const roomRoleSel = makePresetRoomRoleSelect("read");
  let isGuestTarget = false;

  const syncGuest = (nextGuest: boolean): void => {
    isGuestTarget = nextGuest;
    groupsContainer.style.opacity = nextGuest ? "0.52" : "1";
    for (const item of groupInputs) {
      item.checkbox.disabled = nextGuest;
      if (nextGuest) item.checkbox.checked = false;
    }
  };
  void hydrateInvitePresetsData(api, canLoadGroups, groupsContainer, roomsContainer, groupInputs, roomInputs, () => syncGuest(isGuestTarget));
  wrap.append(groupsContainer, roomsContainer, roomRoleSel.wrap);
  return {
    wrap,
    syncGuestRestriction: syncGuest,
    readSelection: () => ({
      presetGroupIds: isGuestTarget ? [] : groupInputs.filter((it) => it.checkbox.checked).map((it) => it.id),
      presetRoomIds: roomInputs.filter((it) => it.checkbox.checked).map((it) => it.id),
      presetRoomRole: roomRoleSel.select.value as ShareRole
    })
  };
}

async function hydrateInvitePresetsData(
  api: DocSpaceApiClient,
  canLoadGroups: boolean,
  groupsSlot: HTMLElement,
  roomsSlot: HTMLElement,
  groupInputs: Array<{ id: string; checkbox: HTMLInputElement }>,
  roomInputs: Array<{ id: string; checkbox: HTMLInputElement }>,
  afterMounted: () => void
): Promise<void> {
  const [rawGroups, roomsListing] = await Promise.all([
    canLoadGroups ? adminApiHelper.listGroups(api).catch(() => [] as GroupSummary[]) : Promise.resolve([] as GroupSummary[]),
    api.querySection("rooms").catch(() => ({ folders: [] as FolderEntry[], files: [], breadcrumbs: [] }))
  ]);
  const groups = Array.isArray(rawGroups) ? rawGroups : [];
  const rooms = (Array.isArray(roomsListing?.folders) ? roomsListing.folders : []).filter(
    (rm) => rm.rootFolderType !== "archive_root" && rm.folderType !== "archive_root" && Boolean(rm.capabilities?.canManageRoom)
  );
  if (canLoadGroups) {
    renderPresetCheckList(groupsSlot, t("docspace.admin.invitePresetGroupsLabel"), t("docspace.admin.inviteNoGroupsHint"), groups.map((grp) => ({ id: grp.id, label: grp.name })), groupInputs);
  }
  renderPresetCheckList(roomsSlot, t("docspace.admin.invitePresetRoomsLabel"), t("docspace.admin.inviteNoRoomsHint"), rooms.map((rm) => ({ id: rm.id, label: rm.title })), roomInputs);
  afterMounted();
}

function renderPresetCheckList(
  host: HTMLElement,
  titleText: string,
  emptyText: string,
  options: ReadonlyArray<{ id: string; label: string }>,
  collector: Array<{ id: string; checkbox: HTMLInputElement }>
): void {
  const fieldWrap = document.createElement("div");
  fieldWrap.className = "ds-field";
  fieldWrap.appendChild(Object.assign(document.createElement("span"), { textContent: titleText }));
  if (options.length === 0) {
    fieldWrap.appendChild(Object.assign(document.createElement("div"), { className: "ds-acl-sub", textContent: emptyText }));
    host.replaceChildren(fieldWrap);
    return;
  }
  const listBox = document.createElement("div");
  listBox.className = "ds-checks-grid-2 ds-invite-preset-scroll";
  for (const opt of options) {
    const row = document.createElement("label");
    row.className = "ds-checkbox-row";
    const checkbox = Object.assign(document.createElement("input"), { type: "checkbox" });
    const labelSpan = Object.assign(document.createElement("span"), { textContent: opt.label });
    row.append(checkbox, labelSpan);
    listBox.appendChild(row);
    collector.push({ id: opt.id, checkbox });
  }
  fieldWrap.appendChild(listBox);
  host.replaceChildren(fieldWrap);
}

function makePresetRoomRoleSelect(defaultRole: ShareRole): { wrap: HTMLElement; select: HTMLSelectElement } {
  const wrap = document.createElement("label");
  wrap.className = "ds-field";
  const span = Object.assign(document.createElement("span"), { textContent: t("docspace.admin.invitePresetRoomRoleLabel") });
  const select = document.createElement("select");
  select.className = "ds-select";
  for (const role of PRESET_ROOM_ROLES) {
    const opt = document.createElement("option");
    opt.value = role;
    opt.textContent = t(`docspace.shareRoles.${role}`);
    opt.selected = role === defaultRole;
    select.appendChild(opt);
  }
  wrap.append(span, select);
  return { wrap, select };
}

export interface ReadonlyCopyModalOptions {
  closeOnBackdrop?: boolean;
  warningBannerText?: string;
  showQrCode?: boolean;
}

export function openReadonlyCopyModal(
  titleText: string,
  labelText: string,
  contentValue: string,
  options: ReadonlyCopyModalOptions = {}
): void {
  const closeOnBackdrop = options.closeOnBackdrop !== false;
  const { backdrop, modal } = createStandardModalShell(titleText, { widthPx: 520, closeOnBackdrop });
  const slot = document.createElement("div");
  slot.className = "ds-modal-form-stack";
  if (options.warningBannerText?.trim()) {
    const warnEl = Object.assign(document.createElement("div"), {
      className: "ds-badge-warn",
      textContent: options.warningBannerText.trim()
    });
    slot.appendChild(warnEl);
  }
  const cleanValue = contentValue.trim();
  const isHttpLink = /^https?:\/\/\S+$/i.test(cleanValue);
  const shouldShowQr = options.showQrCode === true || (options.showQrCode !== false && isHttpLink);
  if (shouldShowQr && cleanValue) {
    appendModalQrCodePreview(slot, cleanValue, options.showQrCode === true);
  }
  slot.appendChild(buildCopyableValueFragment(labelText, contentValue));
  const closeRow = document.createElement("div");
  closeRow.className = "ds-modal-actions";
  const okBtn = document.createElement("button");
  okBtn.type = "button";
  okBtn.className = "ds-btn ds-btn-primary";
  okBtn.textContent = t("docspace.actions.confirm");
  okBtn.addEventListener("click", () => backdrop.remove());
  closeRow.appendChild(okBtn);
  modal.append(slot, closeRow);
}

function appendModalQrCodePreview(slot: HTMLElement, textValue: string, explicitQrRequested: boolean): void {
  const validSvg = tryRenderQrCodeSvgElement(textValue, 156);
  if (validSvg) {
    const qrBox = Object.assign(document.createElement("div"), { className: "ds-readonly-qr-box" });
    const frame = Object.assign(document.createElement("div"), { className: "ds-totp-qr-frame" });
    frame.appendChild(renderQrCodeSvgElement(textValue, 156));
    qrBox.appendChild(frame);
    slot.appendChild(qrBox);
    return;
  }
  if (explicitQrRequested) {
    const fallbackNote = Object.assign(document.createElement("div"), {
      className: "ds-acl-sub",
      textContent: t("docspace.r9.qrCodeTooLongHint")
    });
    slot.appendChild(fallbackNote);
  }
}

export interface SingleInputModalOptions {
  inputType?: "text" | "password" | "email" | "number";
  trimValue?: boolean;
  validate?: (value: string) => Promise<string | null> | string | null;
  mountFieldAddon?: (fieldWrap: HTMLElement) => void;
}

export function openSingleInputModal(
  titleText: string,
  fieldLabel: string,
  defaultValue: string,
  placeholderText: string,
  onSubmit: (val: string) => Promise<void> | void,
  options?: SingleInputModalOptions
): void {
  const { backdrop, modal } = createStandardModalShell(titleText);
  const resolvedType = options?.inputType ?? "text";
  const shouldTrim = options?.trimValue ?? resolvedType !== "password";
  const field = makeModalField(fieldLabel, defaultValue, placeholderText, resolvedType);
  options?.mountFieldAddon?.(field.wrap);
  const errEl = Object.assign(document.createElement("div"), { className: "ds-auth-error" });
  const { row, confirmBtn } = makeModalActionButtons(backdrop, t("docspace.actions.confirm"));
  modal.append(field.wrap, errEl, row);
  bindAsyncModalSubmit({
    modal,
    backdrop,
    submitBtn: confirmBtn,
    errEl,
    onSubmit: async () => {
      const rawValue = field.input.value;
      const finalValue = shouldTrim ? rawValue.trim() : rawValue;
      if (!rawValue.trim()) {
        errEl.textContent = t("docspace.r9.requiredFieldError");
        return false;
      }
      const customErr = (await options?.validate?.(finalValue)) ?? null;
      if (customErr) {
        errEl.textContent = customErr;
        return false;
      }
      await onSubmit(finalValue);
      return true;
    }
  });
}

export function openCreateRoomModal(
  defaultType: RoomType,
  onCreate: (title: string, roomType: RoomType, description: string) => Promise<void>
): void {
  const { backdrop, modal } = createStandardModalShell(t("docspace.rooms.createRoomTitle"), { widthPx: 640 });
  const aiEnabled = getCachedPortalGovernanceFlags().aiServicesEnabled !== false;
  const availableTypes = aiEnabled ? ALL_ROOM_TYPES : ALL_ROOM_TYPES.filter((rt) => rt !== "ai_room");
  let selectedType: RoomType = availableTypes.includes(defaultType) ? defaultType : (availableTypes[0] ?? "editing_room");
  let isTitleManuallyEdited = false;

  const titleField = makeModalField(t("docspace.rooms.roomTitleLabel"), t(`docspace.rooms.${selectedType}`), t("docspace.rooms.roomTitlePlaceholder"));
  const descField = makeModalField(t("docspace.rooms.roomDescLabel"), "", t("docspace.rooms.roomDescInputPlaceholder"));
  titleField.input.addEventListener("input", () => {
    const trimmed = titleField.input.value.trim();
    isTitleManuallyEdited = trimmed.length > 0 && trimmed !== t(`docspace.rooms.${selectedType}`);
  });
  const typeSection = buildRoomTypeCardsSelector(availableTypes, selectedType, (nextType) => {
    selectedType = nextType;
    if (!isTitleManuallyEdited || !titleField.input.value.trim()) {
      titleField.input.value = t(`docspace.rooms.${nextType}`);
      isTitleManuallyEdited = false;
    }
  });
  const errEl = Object.assign(document.createElement("div"), { className: "ds-auth-error" });
  const { row, confirmBtn } = makeModalActionButtons(backdrop, t("docspace.actions.confirm"));
  modal.append(typeSection, titleField.wrap, descField.wrap, errEl, row);
  bindCreateRoomSubmit(modal, backdrop, confirmBtn, errEl, () => titleField.input.value, () => descField.input.value, () => selectedType, onCreate);
}

function bindCreateRoomSubmit(
  modal: HTMLElement,
  backdrop: HTMLElement,
  confirmBtn: HTMLButtonElement,
  errEl: HTMLElement,
  readTitle: () => string,
  readDesc: () => string,
  readType: () => RoomType,
  onCreate: (title: string, roomType: RoomType, description: string) => Promise<void>
): void {
  bindAsyncModalSubmit({
    modal,
    backdrop,
    submitBtn: confirmBtn,
    errEl,
    onSubmit: async () => {
      const cleanTitle = readTitle().trim();
      if (!cleanTitle) {
        errEl.textContent = t("docspace.r9.requiredFieldError");
        return false;
      }
      await onCreate(cleanTitle, readType(), readDesc().trim());
      return true;
    }
  });
}

function buildRoomTypeCardsSelector(
  availableTypes: readonly RoomType[],
  defaultType: RoomType,
  onSelectType: (rt: RoomType) => void
): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "ds-field";
  const label = document.createElement("span");
  label.textContent = t("docspace.rooms.roomTypeLabel");
  const grid = document.createElement("div");
  grid.className = "ds-room-type-grid";
  const cards: Array<{ rt: RoomType; el: HTMLButtonElement }> = [];

  for (const rt of availableTypes) {
    const card = buildSingleRoomTypeCard(rt, rt === defaultType, () => {
      for (const entry of cards) {
        const active = entry.rt === rt;
        entry.el.classList.toggle("is-selected", active);
        entry.el.setAttribute("aria-pressed", String(active));
      }
      onSelectType(rt);
    });
    cards.push({ rt, el: card });
    grid.appendChild(card);
  }
  wrap.append(label, grid);
  return wrap;
}

function buildSingleRoomTypeCard(rt: RoomType, isSelected: boolean, onClick: () => void): HTMLButtonElement {
  const card = document.createElement("button");
  card.type = "button";
  card.className = `ds-room-type-card${isSelected ? " is-selected" : ""}`;
  card.setAttribute("aria-pressed", String(isSelected));
  const icon = createFolderVisualBadge(rt, "lg");
  const body = document.createElement("div");
  body.className = "ds-room-type-card-body";
  const title = document.createElement("strong");
  title.className = "ds-room-type-card-title";
  title.textContent = t(`docspace.rooms.${rt}`);
  const desc = document.createElement("span");
  desc.className = "ds-room-type-card-desc";
  desc.textContent = t(`docspace.rooms.${rt}_desc`);
  body.append(title, desc);
  card.append(icon, body);
  card.addEventListener("click", onClick);
  return card;
}

export interface SelectMemberModalOptions {
  allowEmptyOptionLabel?: string;
  summaryBannerText?: string;
  emptyCandidatesHint?: string;
}

function populateMemberSelectOptions(
  sel: HTMLSelectElement,
  people: readonly UserProfile[],
  defaultUserId: string,
  options?: SelectMemberModalOptions
): boolean {
  const allowEmpty = Boolean(options?.allowEmptyOptionLabel);
  const hasMatchingDefault = Boolean(defaultUserId) && people.some((person) => person.id === defaultUserId);
  if (allowEmpty && options?.allowEmptyOptionLabel) {
    const emptyOpt = document.createElement("option");
    emptyOpt.value = "";
    emptyOpt.textContent = options.allowEmptyOptionLabel;
    emptyOpt.selected = !hasMatchingDefault;
    sel.appendChild(emptyOpt);
  }
  for (const person of people) {
    const opt = document.createElement("option");
    opt.value = person.id;
    const acct = person.username || person.email || person.phone || person.id.slice(0, 8);
    opt.textContent = `${person.displayName} (${acct} · ${t(`docspace.portalRoles.${person.portalType}`)})`;
    opt.selected = hasMatchingDefault && person.id === defaultUserId;
    sel.appendChild(opt);
  }
  return allowEmpty || people.length > 0;
}

function buildSelectMemberFieldElements(
  people: readonly UserProfile[],
  defaultUserId: string,
  options?: SelectMemberModalOptions
): { wrap: HTMLElement; sel: HTMLSelectElement; hasSelectable: boolean } {
  const wrap = document.createElement("label");
  wrap.className = "ds-field";
  const span = document.createElement("span");
  span.textContent = t("docspace.admin.selectMemberLabel");
  const sel = document.createElement("select");
  sel.className = "ds-select";
  const hasSelectable = populateMemberSelectOptions(sel, people, defaultUserId, options);
  wrap.append(span, sel);
  return { wrap, sel, hasSelectable };
}

export function openSelectMemberModal(
  titleText: string,
  people: readonly UserProfile[],
  defaultUserId: string,
  onSelected: (userId: string) => Promise<void>,
  options?: SelectMemberModalOptions
): void {
  const { backdrop, modal } = createStandardModalShell(titleText, { widthPx: 520 });
  if (options?.summaryBannerText) {
    const summaryEl = Object.assign(document.createElement("div"), {
      className: "ds-auth-banner",
      textContent: options.summaryBannerText
    });
    summaryEl.dataset.reassignSummary = "1";
    modal.appendChild(summaryEl);
  }
  const { wrap, sel, hasSelectable } = buildSelectMemberFieldElements(people, defaultUserId, options);
  const errEl = Object.assign(document.createElement("div"), { className: "ds-auth-error" });
  const { row, confirmBtn } = makeModalActionButtons(backdrop, t("docspace.actions.confirm"));
  if (!hasSelectable) {
    sel.disabled = true;
    confirmBtn.disabled = true;
    const emptyHint = Object.assign(document.createElement("div"), {
      className: "ds-acl-sub",
      textContent: options?.emptyCandidatesHint || t("docspace.r14.reassignNoCandidatesHint")
    });
    emptyHint.dataset.emptyCandidatesHint = "1";
    modal.append(wrap, emptyHint, errEl, row);
    return;
  }
  modal.append(wrap, errEl, row);
  const allowEmpty = Boolean(options?.allowEmptyOptionLabel);
  bindAsyncModalSubmit({
    modal,
    backdrop,
    submitBtn: confirmBtn,
    errEl,
    onSubmit: async () => {
      if (!allowEmpty && !sel.value) {
        errEl.textContent = t("docspace.r9.requiredFieldError");
        return false;
      }
      await onSelected(sel.value);
      return true;
    }
  });
}

function buildCopyableValueFragment(labelText: string, valueText: string): DocumentFragment {
  const frag = document.createDocumentFragment();
  const isMultiline = valueText.includes("\n");
  let displayEl: FallbackSelectableElement;
  if (isMultiline) {
    const label = Object.assign(document.createElement("div"), { className: "ds-acl-sub", textContent: labelText });
    const pre = Object.assign(document.createElement("pre"), { className: "ds-code-preview", textContent: valueText });
    displayEl = pre;
    frag.append(label, pre);
  } else {
    const field = makeModalField(labelText, valueText, "");
    field.input.readOnly = true;
    displayEl = field.input;
    frag.appendChild(field.wrap);
  }
  const copyBtn = document.createElement("button");
  copyBtn.type = "button";
  copyBtn.className = "ds-btn ds-btn-secondary";
  copyBtn.textContent = t("docspace.admin.copyBtn");
  copyBtn.addEventListener("click", () => {
    void copyTextAndNotify(valueText, {
      fallbackSelectEl: displayEl,
      onCopied: () => {
        copyBtn.textContent = t("docspace.admin.copySuccess");
      }
    });
  });
  frag.appendChild(copyBtn);
  return frag;
}

function renderCopyableValue(container: HTMLElement, labelText: string, valueText: string): void {
  container.replaceChildren(buildCopyableValueFragment(labelText, valueText));
}

function makePortalRoleSelect(
  defaultRole: PortalUserType,
  allowedRoles: readonly PortalUserType[] = ASSIGNABLE_PORTAL_ROLES
): { wrap: HTMLElement; select: HTMLSelectElement } {
  const wrap = document.createElement("label");
  wrap.className = "ds-field";
  const span = document.createElement("span");
  span.textContent = t("docspace.admin.roleLabel");
  const select = document.createElement("select");
  select.className = "ds-select";
  for (const role of allowedRoles) {
    const opt = document.createElement("option");
    opt.value = role;
    opt.textContent = t(`docspace.portalRoles.${role}`);
    opt.selected = role === defaultRole;
    select.appendChild(opt);
  }
  wrap.append(span, select);
  return { wrap, select };
}

function makeModalField(
  labelText: string,
  defaultValue: string,
  placeholderText: string,
  inputType = "text"
): { wrap: HTMLElement; input: HTMLInputElement } {
  const wrap = document.createElement("label");
  wrap.className = "ds-field";
  const span = document.createElement("span");
  span.textContent = labelText;
  const input = document.createElement("input");
  input.type = inputType;
  input.value = defaultValue;
  input.placeholder = placeholderText;
  input.className = "ds-input";
  wrap.append(span, input);
  return { wrap, input };
}

function makeModalActionButtons(
  backdrop: HTMLElement,
  confirmLabel: string
): { row: HTMLElement; cancelBtn: HTMLButtonElement; confirmBtn: HTMLButtonElement } {
  const row = document.createElement("div");
  row.className = "ds-modal-actions";
  const cancelBtn = document.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.className = "ds-btn ds-btn-ghost";
  cancelBtn.textContent = t("docspace.actions.cancel");
  cancelBtn.addEventListener("click", () => backdrop.remove());

  const confirmBtn = document.createElement("button");
  confirmBtn.type = "button";
  confirmBtn.className = "ds-btn ds-btn-primary";
  confirmBtn.textContent = confirmLabel;
  row.append(cancelBtn, confirmBtn);
  return { row, cancelBtn, confirmBtn };
}

interface MemberGroupChecklistHandle {
  wrap: HTMLElement;
  syncGroupMemberships: () => Promise<void>;
}

export function openEditMemberProfileModal(
  api: DocSpaceApiClient,
  person: UserProfile,
  canManageGroups: boolean,
  onSaved: () => void
): void {
  const { backdrop, modal } = createStandardModalShell(t("docspace.r7.editMemberTitle"), { widthPx: 520 });
  const nameField = makeModalField(t("docspace.r7.editMemberName"), person.displayName, t("docspace.auth.displayNamePlaceholder"));
  nameField.input.required = true;
  const emailField = makeModalField(t("docspace.r7.editMemberEmail"), person.email || "", t("docspace.r7.editMemberEmailPlaceholder"));
  const phoneField = makeModalField(t("docspace.r7.editMemberPhone"), person.phone || "", t("docspace.r7.editMemberPhonePlaceholder"));
  const initialQuotaMb = person.quotaBytes > 0 ? String(Math.max(1, Math.round(person.quotaBytes / (1024 * 1024)))) : "";
  const quotaField = makeModalField(
    t("docspace.r7.editMemberQuotaMb"),
    initialQuotaMb,
    t("docspace.r7.editMemberQuotaUnlimitedPlaceholder"),
    "number"
  );
  quotaField.input.min = "1";
  quotaField.input.step = "1";

  const groupsSlot = buildMemberGroupChecklistSlot(api, person, canManageGroups);
  const errBox = Object.assign(document.createElement("div"), { className: "ds-auth-error" });
  const { row, confirmBtn } = makeModalActionButtons(backdrop, t("docspace.actions.save"));
  modal.append(nameField.wrap, emailField.wrap, phoneField.wrap, quotaField.wrap, groupsSlot.wrap, errBox, row);

  bindAsyncModalSubmit({
    modal,
    backdrop,
    submitBtn: confirmBtn,
    errEl: errBox,
    onSubmit: () =>
      submitMemberProfileAndGroups(
        api,
        person,
        nameField.input.value,
        emailField.input.value,
        phoneField.input.value,
        quotaField.input.value,
        groupsSlot,
        errBox,
        onSaved
      )
  });
}

async function submitMemberProfileAndGroups(
  api: DocSpaceApiClient,
  person: UserProfile,
  rawName: string,
  rawEmail: string,
  rawPhone: string,
  rawQuotaMb: string,
  groupsSlot: MemberGroupChecklistHandle,
  errBox: HTMLElement,
  onSaved: () => void
): Promise<boolean> {
  const validated = validateAndBuildPersonPatch(person, rawName, rawEmail, rawPhone, rawQuotaMb);
  if (!validated.patch) {
    errBox.textContent = validated.errorText || t("docspace.admin.operationFailed");
    return false;
  }
  await adminApiHelper.adminUpdatePerson(api, person.id, validated.patch);
  await groupsSlot.syncGroupMemberships();
  showDocSpaceToast(t("docspace.r7.editMemberSaved"), false);
  onSaved();
  return true;
}

function validateAndBuildPersonPatch(
  person: UserProfile,
  rawName: string,
  rawEmail: string,
  rawPhone: string,
  rawQuotaMb: string
): { patch?: AdminUpdatePersonPayload; errorText?: string } {
  const cleanName = rawName.trim();
  if (!cleanName) {
    return { errorText: t("docspace.r7.editMemberNameRequiredError") };
  }
  const cleanEmail = rawEmail.trim();
  if (cleanEmail && !isValidEmailAddress(cleanEmail)) {
    return { errorText: t("docspace.r14.invalidEmailFormatErr") };
  }
  const cleanPhone = rawPhone.trim();
  if (cleanPhone && !isValidPhoneNumber(cleanPhone)) {
    return { errorText: t("docspace.r14.invalidPhoneFormatErr") };
  }
  if (!person.username.trim() && !cleanEmail && !cleanPhone) {
    return { errorText: t("docspace.r7.editMemberIdentifierRequiredError") };
  }
  const cleanQuota = rawQuotaMb.trim();
  let quotaBytes = -2;
  if (cleanQuota !== "") {
    const parsedMb = Number(cleanQuota);
    if (!Number.isFinite(parsedMb) || parsedMb <= 0) {
      return { errorText: t("docspace.r7.editMemberQuotaInvalidError") };
    }
    quotaBytes = Math.round(parsedMb * 1024 * 1024);
  }
  return {
    patch: {
      displayName: cleanName,
      email: cleanEmail,
      phone: cleanPhone,
      quotaBytes
    }
  };
}

function buildGuestNoGroupsSlot(): MemberGroupChecklistHandle {
  const wrap = document.createElement("div");
  const fieldWrap = Object.assign(document.createElement("div"), { className: "ds-field" });
  fieldWrap.append(
    Object.assign(document.createElement("span"), { textContent: t("docspace.r7.editMemberGroups") }),
    Object.assign(document.createElement("div"), { className: "ds-acl-sub", textContent: t("docspace.admin.inviteNoGroupsHint") })
  );
  wrap.appendChild(fieldWrap);
  return { wrap, syncGroupMemberships: async () => undefined };
}

function buildHiddenNoopGroupSlot(): MemberGroupChecklistHandle {
  const hiddenWrap = document.createElement("div");
  hiddenWrap.style.display = "none";
  return { wrap: hiddenWrap, syncGroupMemberships: async () => undefined };
}

function buildMemberGroupChecklistSlot(
  api: DocSpaceApiClient,
  person: UserProfile,
  canManageGroups: boolean
): MemberGroupChecklistHandle {
  if (!canManageGroups) return buildHiddenNoopGroupSlot();
  if (person.portalType === "guest") return buildGuestNoGroupsSlot();

  const wrap = document.createElement("div");
  const collector: Array<{ id: string; checkbox: HTMLInputElement }> = [];
  const state = { joinedIds: new Set<string>(), isLoaded: false, hasFailed: false, seq: 0 };

  const triggerLoad = (): Promise<void> => {
    const curSeq = ++state.seq;
    collector.length = 0;
    state.isLoaded = false;
    state.hasFailed = false;
    wrap.replaceChildren(buildGroupsLoadingField());
    return loadMemberGroupMemberships(api, person.id).then((res) => {
      if (curSeq !== state.seq) return;
      state.joinedIds = res.joinedIds;
      state.hasFailed = res.hasError;
      state.isLoaded = !res.hasError;
      if (res.hasError) {
        renderMemberGroupLoadFailureBox(wrap, res.groups, state.joinedIds, collector, () => { activeLoadPromise = triggerLoad(); });
        return;
      }
      renderMemberGroupCheckboxes(wrap, res.groups, state.joinedIds, collector);
    });
  };
  let activeLoadPromise = triggerLoad();
  return {
    wrap,
    syncGroupMemberships: async () => {
      await activeLoadPromise;
      if (state.isLoaded && !state.hasFailed) await applyGroupMembershipDiff(api, person.id, state.joinedIds, collector);
    }
  };
}

function buildGroupsLoadingField(): HTMLElement {
  const fieldWrap = Object.assign(document.createElement("div"), { className: "ds-field" });
  fieldWrap.append(
    Object.assign(document.createElement("span"), { textContent: t("docspace.r7.editMemberGroups") }),
    Object.assign(document.createElement("div"), { className: "ds-acl-sub", textContent: t("docspace.r7.editMemberGroupsLoading") })
  );
  return fieldWrap;
}

function renderMemberGroupLoadFailureBox(
  host: HTMLElement,
  groups: readonly GroupSummary[],
  joinedIds: ReadonlySet<string>,
  collector: Array<{ id: string; checkbox: HTMLInputElement }>,
  onRetry: () => void
): void {
  if (groups.length > 0) {
    renderMemberGroupCheckboxes(host, groups, joinedIds, collector);
    for (const item of collector) {
      item.checkbox.disabled = true;
    }
  } else {
    const fieldWrap = Object.assign(document.createElement("div"), { className: "ds-field" });
    fieldWrap.appendChild(Object.assign(document.createElement("span"), { textContent: t("docspace.r7.editMemberGroups") }));
    host.replaceChildren(fieldWrap);
  }
  const targetField = host.querySelector<HTMLElement>(".ds-field") ?? host;
  const errNote = Object.assign(document.createElement("div"), {
    className: "ds-auth-error",
    textContent: t("docspace.r17.memberGroupsLoadFailedHint")
  });
  errNote.dataset.groupsLoadError = "1";
  const retryBtn = Object.assign(document.createElement("button"), {
    type: "button" as const,
    className: "ds-btn ds-btn-secondary ds-btn-xs",
    textContent: t("docspace.r17.memberGroupsRetryBtn")
  });
  retryBtn.dataset.action = "retry-member-groups";
  retryBtn.addEventListener("click", onRetry);
  targetField.append(errNote, retryBtn);
}

async function loadMemberGroupMemberships(
  api: DocSpaceApiClient,
  userId: string
): Promise<{ groups: GroupSummary[]; joinedIds: Set<string>; hasError: boolean }> {
  let groups: GroupSummary[] = [];
  try {
    const rawGroups = await adminApiHelper.listGroups(api);
    groups = Array.isArray(rawGroups) ? rawGroups : [];
  } catch (listErr: unknown) {
    return { groups: [], joinedIds: new Set<string>(), hasError: listErr !== undefined };
  }
  const joinedIds = new Set<string>();
  let hasError = false;
  await Promise.all(
    groups.map(async (grp) => {
      try {
        const detail = await adminApiHelper.getGroupDetail(api, grp.id);
        const members = Array.isArray(detail?.members) ? detail.members : [];
        if (members.some((member) => member.id === userId)) {
          joinedIds.add(grp.id);
        }
      } catch (detailErr: unknown) {
        if (detailErr !== undefined) hasError = true;
      }
    })
  );
  return { groups, joinedIds, hasError };
}

function renderMemberGroupCheckboxes(
  host: HTMLElement,
  groups: readonly GroupSummary[],
  joinedIds: ReadonlySet<string>,
  collector: Array<{ id: string; checkbox: HTMLInputElement }>
): void {
  renderPresetCheckList(
    host,
    t("docspace.r7.editMemberGroups"),
    t("docspace.admin.emptyGroupsList"),
    groups.map((grp) => ({ id: grp.id, label: grp.name })),
    collector
  );
  for (const item of collector) {
    item.checkbox.checked = joinedIds.has(item.id);
  }
}

async function applyGroupMembershipDiff(
  api: DocSpaceApiClient,
  userId: string,
  initialJoinedIds: Set<string>,
  collector: ReadonlyArray<{ id: string; checkbox: HTMLInputElement }>
): Promise<void> {
  const tasks: Array<Promise<void>> = [];
  for (const item of collector) {
    if (item.checkbox.disabled) continue;
    const wasMember = initialJoinedIds.has(item.id);
    if (item.checkbox.checked && !wasMember) {
      tasks.push(
        adminApiHelper.addGroupMember(api, item.id, userId).then(() => {
          initialJoinedIds.add(item.id);
        })
      );
    } else if (!item.checkbox.checked && wasMember) {
      tasks.push(
        adminApiHelper.removeGroupMember(api, item.id, userId).then(() => {
          initialJoinedIds.delete(item.id);
        })
      );
    }
  }
  if (tasks.length > 0) {
    await Promise.all(tasks);
  }
}
