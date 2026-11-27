import { t } from "../i18n/core";
import { createStandardModalShell, setModalBackdropBusy } from "./adminModals";
import { adminApiHelper } from "./adminTypesAndApi";
import type { DocSpaceApiClient } from "./apiClient";
import { confirmDangerAsyncModal } from "./fileDialogs";
import { notifyRequestError, showDocSpaceToast } from "./floatingProgress";
import { cropSquareImageFileToDataUrl } from "./profileView";
import type { FolderEntry, RoomLifetimeConfig, RoomSettingsView, UserProfile, WatermarkConfig } from "./types";
import { createFolderVisualBadge } from "./uiIcons";

const ROOM_COLOR_SWATCHES = ["164e63", "0f766e", "334155", "9a5b13", "b42318", "88294b"] as const;
const BYTES_PER_GB = 1024 * 1024 * 1024;
const WATERMARK_ADDITION_KEYS = ["username", "useremail", "userip", "currentdate", "roomtitle"] as const;
const activeRoomDialogLocks = new Set<string>();

function acquireRoomDialogLock(lockKey: string): boolean {
  if (activeRoomDialogLocks.has(lockKey)) {
    return false;
  }
  activeRoomDialogLocks.add(lockKey);
  return true;
}

function bindBackdropLockRelease(backdrop: HTMLElement, lockKey: string): void {
  const originalRemove = backdrop.remove.bind(backdrop);
  backdrop.remove = (): void => {
    activeRoomDialogLocks.delete(lockKey);
    originalRemove();
  };
  if (typeof MutationObserver !== "undefined" && typeof document !== "undefined" && document.body) {
    const observer = new MutationObserver(() => {
      if (!backdrop.isConnected) {
        activeRoomDialogLocks.delete(lockKey);
        observer.disconnect();
      }
    });
    observer.observe(document.body, { childList: true });
  }
}

export function formatRoomQuotaBytesToGbInput(quotaBytes: number): string {
  if (quotaBytes === 0) {
    return "0";
  }
  if (quotaBytes > 0) {
    const rawGb = quotaBytes / BYTES_PER_GB;
    const rounded = Number(rawGb.toFixed(4));
    return String(rounded > 0 ? rounded : rawGb);
  }
  return "";
}

export function parseRoomQuotaGbInputToBytes(
  rawQuotaGb: string,
  badInput = false
): { quotaBytes?: number; errorText?: string } {
  if (badInput) {
    return { errorText: t("docspace.r12.roomQuotaInvalidErr") };
  }
  const clean = rawQuotaGb.trim();
  if (clean === "") {
    return { quotaBytes: -2 };
  }
  const parsedGb = Number(clean);
  if (!Number.isFinite(parsedGb) || parsedGb < 0) {
    return { errorText: t("docspace.r12.roomQuotaInvalidErr") };
  }
  if (parsedGb === 0) {
    return { quotaBytes: 0 };
  }
  return { quotaBytes: Math.round(parsedGb * BYTES_PER_GB) };
}

export function validateVdrLifetimeDays(
  rawDays: string,
  badInput = false
): { periodDays?: number; errorText?: string } {
  if (badInput) {
    return { errorText: t("docspace.r12.vdrInvalidRetentionDaysErr") };
  }
  const clean = rawDays.trim();
  if (!clean) {
    return { errorText: t("docspace.r12.vdrInvalidRetentionDaysErr") };
  }
  const parsed = Number(clean);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed <= 0) {
    return { errorText: t("docspace.r12.vdrInvalidRetentionDaysErr") };
  }
  return { periodDays: parsed };
}

export function validateVdrWatermarkConfig(
  isEnabled: boolean,
  customText: string,
  additions: ReadonlySet<string>
): string {
  if (!isEnabled) {
    return "";
  }
  if (customText.trim() === "" && additions.size === 0) {
    return t("docspace.r12.vdrEmptyWatermarkErr");
  }
  return "";
}

export function openEditRoomModal(
  api: DocSpaceApiClient,
  roomId: string,
  onSaved: () => void
): void {
  const lockKey = `edit:${roomId}`;
  if (!acquireRoomDialogLock(lockKey)) return;
  const emptyTags: { roomTags?: Record<string, string[]> } = { roomTags: {} };
  void Promise.all([
    api.getRoomSettings(roomId),
    api.request<{ roomTags?: Record<string, string[]> }>("GET", "/api/v1/rooms/tags").catch(() => emptyTags)
  ])
    .then(([settings, tagsResp]) => {
      const initialTags = tagsResp?.roomTags?.[roomId] ?? [];
      renderEditRoomDialog(api, settings, initialTags, lockKey, onSaved);
    })
    .catch((err: unknown) => {
      activeRoomDialogLocks.delete(lockKey);
      notifyRequestError(err);
    });
}

function renderEditRoomDialog(
  api: DocSpaceApiClient,
  settings: RoomSettingsView,
  initialTags: readonly string[],
  lockKey: string,
  onSaved: () => void
): void {
  const { backdrop, modal } = createStandardModalShell(t("docspace.rooms.editRoomTitle"), { widthPx: 560, closeOnBackdrop: true });
  bindBackdropLockRelease(backdrop, lockKey);
  const typeBanner = buildRoomTypeIdentityBanner(settings.roomType);
  const titleField = makeTextField(t("docspace.rooms.roomTitleLabel"), settings.title);
  titleField.input.placeholder = t("docspace.rooms.roomTitlePlaceholder");
  const descField = makeTextField(t("docspace.rooms.roomDescLabel"), settings.description);
  descField.input.placeholder = t("docspace.rooms.roomDescInputPlaceholder");
  const tagsField = makeTextField(t("docspace.rooms.tagsInputHint"), initialTags.join(", "));
  tagsField.input.placeholder = t("docspace.admin.tagsSamplePlaceholder");
  const quotaField = makeTextField(t("docspace.rooms.quotaGbLabel"), formatRoomQuotaBytesToGbInput(settings.quotaBytes), "number");
  quotaField.input.min = "0";
  quotaField.input.step = "any";
  const state = { color: settings.logoColor || "164e63", coverUrl: settings.coverImageUrl || "", isDecodingCover: false };
  const colorPicker = buildColorSwatchRow(state.color, (hex) => { state.color = hex; });
  const denyToggle = makeCheckboxField(t("docspace.rooms.denyDownloadSwitch"), settings.isDenyDownload);
  const errBox = Object.assign(document.createElement("div"), { className: "ds-auth-error" });

  const { row: actions, okBtn } = buildDialogActions(backdrop, t("docspace.actions.save"), () => {
    if (state.isDecodingCover) return Promise.resolve(false);
    return submitRoomSettingsAndTags(api, settings, {
      title: titleField.input.value.trim(),
      description: descField.input.value.trim(),
      rawQuotaGb: quotaField.input.value,
      quotaBadInput: Boolean(quotaField.input.validity?.badInput),
      rawTags: tagsField.input.value,
      logoColor: state.color,
      coverImageUrl: state.coverUrl,
      isDenyDownload: denyToggle.input.checked
    }, errBox, onSaved);
  });
  const coverPicker = buildRoomCoverPickerRow(
    state.coverUrl,
    (url) => { state.coverUrl = url; },
    (decoding) => {
      state.isDecodingCover = decoding;
      if (backdrop.dataset.modalBusy !== "1") okBtn.disabled = decoding;
    }
  );
  modal.append(typeBanner, titleField.wrap, descField.wrap, tagsField.wrap, colorPicker, coverPicker, quotaField.wrap, denyToggle.wrap, errBox, actions);
}

function buildRoomTypeIdentityBanner(roomType: string): HTMLElement {
  const banner = document.createElement("div");
  banner.className = "ds-room-type-banner";
  const badge = createFolderVisualBadge(roomType, "sm");
  const copy = document.createElement("div");
  copy.className = "ds-room-type-banner-copy";
  const title = document.createElement("strong");
  title.textContent = t(`docspace.rooms.${roomType}`);
  const desc = document.createElement("span");
  desc.className = "ds-acl-sub";
  desc.textContent = t(`docspace.rooms.${roomType}_desc`);
  copy.append(title, desc);
  banner.append(badge, copy);
  return banner;
}

interface RoomSaveDraft {
  title: string;
  description: string;
  rawQuotaGb: string;
  quotaBadInput: boolean;
  rawTags: string;
  logoColor: string;
  coverImageUrl: string;
  isDenyDownload: boolean;
}

async function submitRoomSettingsAndTags(
  api: DocSpaceApiClient,
  settings: RoomSettingsView,
  draft: RoomSaveDraft,
  errBox: HTMLElement,
  onSaved: () => void
): Promise<boolean> {
  errBox.textContent = "";
  if (!draft.title) {
    errBox.textContent = t("docspace.r9.requiredFieldError");
    return false;
  }
  const parsedQuota = parseRoomQuotaGbInputToBytes(draft.rawQuotaGb, draft.quotaBadInput);
  if (parsedQuota.errorText || parsedQuota.quotaBytes === undefined) {
    errBox.textContent = parsedQuota.errorText || t("docspace.r12.roomQuotaInvalidErr");
    return false;
  }
  const tags = draft.rawTags.split(/[,，]/).map((item) => item.trim()).filter(Boolean);
  try {
    await Promise.all([
      api.updateRoomSettings(settings.roomId, {
        title: draft.title,
        description: draft.description,
        logoColor: draft.logoColor,
        coverImageUrl: draft.coverImageUrl,
        quotaBytes: parsedQuota.quotaBytes,
        isDenyDownload: draft.isDenyDownload
      }),
      api.request("PUT", `/api/v1/rooms/${encodeURIComponent(settings.roomId)}/tags`, { tags })
    ]);
    showDocSpaceToast(t("docspace.admin.settingsSavedToast"), false);
    onSaved();
    return true;
  } catch (err: unknown) {
    errBox.textContent = err instanceof Error ? err.message : t("docspace.admin.operationFailed");
    return false;
  }
}

function buildRoomCoverPickerRow(
  initialUrl: string,
  onChanged: (url: string) => void,
  onDecodingChange: (isDecoding: boolean) => void
): HTMLElement {
  const row = document.createElement("div");
  row.className = "ds-toolbar-group";
  const thumb = document.createElement("img");
  thumb.style.cssText = "width:40px;height:40px;border-radius:6px;object-fit:cover;border:1px solid var(--ds-rule);";
  thumb.style.display = initialUrl ? "block" : "none";
  if (initialUrl) thumb.src = initialUrl;
  const fileIn = document.createElement("input");
  fileIn.type = "file";
  fileIn.accept = "image/*";
  fileIn.style.display = "none";
  const uploadBtn = makeActionBtn(t("docspace.profileView.uploadCoverBtn"), "ds-btn-secondary", () => fileIn.click());
  const clearBtn = makeActionBtn(t("docspace.profileView.clearCoverBtn"), "ds-btn-ghost", () => {
    thumb.style.display = "none";
    thumb.src = "";
    onChanged("");
  });
  fileIn.addEventListener("change", () => {
    const picked = fileIn.files?.[0];
    fileIn.value = "";
    if (!picked) return;
    uploadBtn.disabled = true;
    clearBtn.disabled = true;
    onDecodingChange(true);
    void cropSquareImageFileToDataUrl(picked, 200).then((dataUrl) => {
      thumb.src = dataUrl;
      thumb.style.display = "block";
      onChanged(dataUrl);
    }).catch(notifyRequestError).finally(() => {
      uploadBtn.disabled = false;
      clearBtn.disabled = false;
      onDecodingChange(false);
    });
  });
  row.append(thumb, fileIn, uploadBtn, clearBtn);
  return row;
}

export function openChangeRoomOwnerModal(
  api: DocSpaceApiClient,
  room: FolderEntry,
  onChanged: () => void
): void {
  const lockKey = `owner:${room.id}`;
  if (!acquireRoomDialogLock(lockKey)) return;
  void adminApiHelper
    .listPeople(api)
    .then((people) => {
      const safePeople = Array.isArray(people) ? people : [];
      const eligible = safePeople.filter(
        (person) =>
          person.id !== room.ownerId &&
          person.status === "active" &&
          (person.portalType === "owner" || person.portalType === "admin" || person.portalType === "room_admin")
      );
      if (eligible.length === 0) {
        activeRoomDialogLocks.delete(lockKey);
        showDocSpaceToast(t("docspace.r12.noEligibleOwnerCandidateHint"), true);
        return;
      }
      renderChangeRoomOwnerDialog(api, room, eligible, lockKey, onChanged);
    })
    .catch((err: unknown) => {
      activeRoomDialogLocks.delete(lockKey);
      notifyRequestError(err);
    });
}

function renderChangeRoomOwnerDialog(
  api: DocSpaceApiClient,
  room: FolderEntry,
  eligible: readonly UserProfile[],
  lockKey: string,
  onChanged: () => void
): void {
  const { backdrop, modal } = createStandardModalShell(t("docspace.rooms.changeOwnerTitle"), { widthPx: 520, closeOnBackdrop: true });
  bindBackdropLockRelease(backdrop, lockKey);
  const demoteBanner = Object.assign(document.createElement("div"), {
    className: "ds-badge-warn",
    textContent: t("docspace.r12.transferOwnerDemoteNotice")
  });
  const candidateField = buildOwnerCandidateSelectField(eligible);
  const errBox = Object.assign(document.createElement("div"), { className: "ds-auth-error" });
  const { row: actions } = buildDialogActions(backdrop, t("docspace.r12.transferOwnerConfirmBtn"), () =>
    confirmAndSubmitRoomOwnerTransfer(api, room, eligible, candidateField.select.value, errBox, onChanged)
  );
  modal.append(demoteBanner, candidateField.wrap, errBox, actions);
}

function buildOwnerCandidateSelectField(eligible: readonly UserProfile[]): { wrap: HTMLElement; select: HTMLSelectElement } {
  const selWrap = Object.assign(document.createElement("label"), { className: "ds-field" });
  const selLabel = Object.assign(document.createElement("span"), { textContent: t("docspace.admin.selectMemberLabel") });
  const sel = Object.assign(document.createElement("select"), { className: "ds-select" });
  for (const person of eligible) {
    const acct = person.username || person.email || person.phone || person.id.slice(0, 8);
    sel.appendChild(Object.assign(document.createElement("option"), {
      value: person.id,
      textContent: `${person.displayName} (${acct} · ${t(`docspace.portalRoles.${person.portalType}`)})`
    }));
  }
  selWrap.append(selLabel, sel);
  return { wrap: selWrap, select: sel };
}

async function confirmAndSubmitRoomOwnerTransfer(
  api: DocSpaceApiClient,
  room: FolderEntry,
  eligible: readonly UserProfile[],
  selectedUserId: string,
  errBox: HTMLElement,
  onChanged: () => void
): Promise<boolean> {
  errBox.textContent = "";
  const picked = eligible.find((person) => person.id === selectedUserId);
  if (!picked) {
    errBox.textContent = t("docspace.r9.requiredFieldError");
    return false;
  }
  const accepted = await confirmDangerAsyncModal(
    t("docspace.rooms.changeOwnerTitle"),
    t("docspace.r12.transferOwnerConfirmDesc", { room: room.title, target: picked.displayName }),
    t("docspace.r12.transferOwnerConfirmBtn")
  );
  if (!accepted) return false;
  try {
    await api.changeRoomOwner(room.id, picked.id);
    showDocSpaceToast(t("docspace.admin.actionDoneToast"), false);
    onChanged();
    return true;
  } catch (err: unknown) {
    errBox.textContent = err instanceof Error ? err.message : t("docspace.admin.operationFailed");
    return false;
  }
}

export function openVdrWatermarkModal(
  api: DocSpaceApiClient,
  roomId: string,
  onSaved: () => void
): void {
  const lockKey = `watermark:${roomId}`;
  if (!acquireRoomDialogLock(lockKey)) return;
  void api
    .getRoomSettings(roomId)
    .then((settings) => {
      const initial: WatermarkConfig = settings.watermark ?? {
        enabled: false,
        text: t("docspace.rooms.watermarkDefaultText"),
        additions: ["username", "currentdate"]
      };
      renderWatermarkDialog(api, settings, initial, lockKey, onSaved);
    })
    .catch((err: unknown) => {
      activeRoomDialogLocks.delete(lockKey);
      notifyRequestError(err);
    });
}

function renderWatermarkDialog(
  api: DocSpaceApiClient,
  settings: RoomSettingsView,
  initial: WatermarkConfig,
  lockKey: string,
  onSaved: () => void
): void {
  const { backdrop, modal } = createStandardModalShell(t("docspace.rooms.vdrWatermarkTitle"), { widthPx: 520, closeOnBackdrop: true });
  bindBackdropLockRelease(backdrop, lockKey);
  const enableToggle = makeCheckboxField(t("docspace.rooms.watermarkEnableLabel"), initial.enabled);
  const textField = makeTextField(t("docspace.rooms.watermarkTextLabel"), initial.text);
  const selectedSet = new Set(initial.additions);
  const previewBox = Object.assign(document.createElement("div"), { className: "ds-watermark-preview" });
  const errBox = Object.assign(document.createElement("div"), { className: "ds-auth-error" });

  const syncPreview = (): void => {
    errBox.textContent = "";
    previewBox.textContent = buildWatermarkPreviewLine(enableToggle.input.checked, textField.input.value, selectedSet, settings.title);
    previewBox.classList.toggle("is-disabled", !enableToggle.input.checked);
  };
  const checksWrap = buildWatermarkChecksGrid(selectedSet, syncPreview);
  enableToggle.input.addEventListener("change", syncPreview);
  textField.input.addEventListener("input", syncPreview);
  syncPreview();

  const { row: actions } = buildDialogActions(backdrop, t("docspace.actions.save"), async () => {
    errBox.textContent = "";
    const validationErr = validateVdrWatermarkConfig(enableToggle.input.checked, textField.input.value, selectedSet);
    if (validationErr) {
      errBox.textContent = validationErr;
      return false;
    }
    try {
      await api.configureVdrWatermark(settings.roomId, {
        enabled: enableToggle.input.checked,
        text: textField.input.value.trim(),
        additions: [...selectedSet]
      });
      showDocSpaceToast(t("docspace.admin.settingsSavedToast"), false);
      onSaved();
      return true;
    } catch (err: unknown) {
      errBox.textContent = err instanceof Error ? err.message : t("docspace.admin.operationFailed");
      return false;
    }
  });
  modal.append(enableToggle.wrap, textField.wrap, checksWrap, previewBox, errBox, actions);
}

function buildWatermarkChecksGrid(selectedSet: Set<string>, onChanged: () => void): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "ds-watermark-checks";
  for (const key of WATERMARK_ADDITION_KEYS) {
    const item = makeCheckboxField(t(`docspace.rooms.wmAdd_${key}`), selectedSet.has(key));
    item.input.addEventListener("change", () => {
      if (item.input.checked) selectedSet.add(key);
      else selectedSet.delete(key);
      onChanged();
    });
    wrap.appendChild(item.wrap);
  }
  return wrap;
}

function buildWatermarkPreviewLine(
  isEnabled: boolean,
  customText: string,
  additions: ReadonlySet<string>,
  roomTitle: string
): string {
  if (!isEnabled) return t("docspace.rooms.watermarkDisabledPreview");
  const parts: string[] = [];
  if (customText.trim()) parts.push(customText.trim());
  if (additions.has("username")) parts.push(t("docspace.admin.watermarkSampleUser"));
  if (additions.has("useremail")) parts.push("manager@corp.cn");
  if (additions.has("userip")) parts.push("10.0.8.24");
  if (additions.has("currentdate")) parts.push(new Date().toISOString().slice(0, 10));
  if (additions.has("roomtitle")) parts.push(roomTitle);
  return parts.join(" | ") || t("docspace.r12.vdrEmptyWatermarkPreview");
}

export function openVdrLifetimeModal(
  api: DocSpaceApiClient,
  roomId: string,
  onSaved: () => void
): void {
  const lockKey = `lifetime:${roomId}`;
  if (!acquireRoomDialogLock(lockKey)) return;
  void api
    .getRoomSettings(roomId)
    .then((settings) => {
      const initial: RoomLifetimeConfig = settings.lifetime ?? { enabled: false, periodDays: 30 };
      renderLifetimeDialog(api, settings.roomId, initial, lockKey, onSaved);
    })
    .catch((err: unknown) => {
      activeRoomDialogLocks.delete(lockKey);
      notifyRequestError(err);
    });
}

function buildLifetimeActionSelectField(): { wrap: HTMLElement; select: HTMLSelectElement } {
  const wrap = Object.assign(document.createElement("label"), { className: "ds-field" });
  const span = Object.assign(document.createElement("span"), { textContent: t("docspace.r16.lifetimeActionLabel") });
  const select = Object.assign(document.createElement("select"), { className: "ds-select" });
  select.appendChild(Object.assign(document.createElement("option"), {
    value: "delete",
    textContent: t("docspace.r16.lifetimeActionDelete")
  }));
  wrap.append(span, select);
  return { wrap, select };
}

function resolveFallbackDisabledPeriodDays(rawVal: string, defaultDays: number): number {
  const parsed = Number(rawVal.trim());
  if (Number.isInteger(parsed) && parsed > 0) return parsed;
  return defaultDays > 0 ? defaultDays : 30;
}

function renderLifetimeDialog(
  api: DocSpaceApiClient,
  roomId: string,
  initial: RoomLifetimeConfig,
  lockKey: string,
  onSaved: () => void
): void {
  const { backdrop, modal } = createStandardModalShell(t("docspace.rooms.vdrLifetimeTitle"), { widthPx: 480, closeOnBackdrop: true });
  bindBackdropLockRelease(backdrop, lockKey);
  const enableToggle = makeCheckboxField(t("docspace.rooms.lifetimeEnableLabel"), initial.enabled);
  const daysField = makeTextField(t("docspace.rooms.lifetimeDaysLabel"), String(initial.periodDays || 30), "number");
  daysField.input.min = "1";
  daysField.input.step = "1";
  const actionField = buildLifetimeActionSelectField();
  const hint = Object.assign(document.createElement("p"), {
    className: "ds-muted-hint",
    textContent: t("docspace.rooms.lifetimeGraceHint")
  });
  const errBox = Object.assign(document.createElement("div"), { className: "ds-auth-error" });
  const syncDisabledState = (): void => {
    const isEnabled = enableToggle.input.checked;
    daysField.input.disabled = !isEnabled;
    actionField.select.disabled = !isEnabled;
    if (!isEnabled) errBox.textContent = "";
  };
  enableToggle.input.addEventListener("change", syncDisabledState);
  syncDisabledState();

  const { row: actions } = buildDialogActions(backdrop, t("docspace.actions.save"), () =>
    submitLifetimeDialogConfig(api, roomId, initial, enableToggle.input.checked, daysField.input, errBox, onSaved)
  );
  modal.append(enableToggle.wrap, daysField.wrap, actionField.wrap, hint, errBox, actions);
}

async function submitLifetimeDialogConfig(
  api: DocSpaceApiClient,
  roomId: string,
  initial: RoomLifetimeConfig,
  isEnabled: boolean,
  daysInput: HTMLInputElement,
  errBox: HTMLElement,
  onSaved: () => void
): Promise<boolean> {
  errBox.textContent = "";
  let periodDays = resolveFallbackDisabledPeriodDays(daysInput.value, initial.periodDays || 30);
  if (isEnabled) {
    const validated = validateVdrLifetimeDays(daysInput.value, Boolean(daysInput.validity?.badInput));
    if (validated.errorText || validated.periodDays === undefined) {
      errBox.textContent = validated.errorText || t("docspace.r12.vdrInvalidRetentionDaysErr");
      return false;
    }
    periodDays = validated.periodDays;
  }
  try {
    await api.configureRoomLifetime(roomId, { enabled: isEnabled, periodDays });
    showDocSpaceToast(t("docspace.admin.settingsSavedToast"), false);
    onSaved();
    return true;
  } catch (err: unknown) {
    errBox.textContent = err instanceof Error ? err.message : t("docspace.admin.operationFailed");
    return false;
  }
}

function buildColorSwatchRow(currentHex: string, onPick: (hex: string) => void): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "ds-field";
  const label = document.createElement("span");
  label.textContent = t("docspace.rooms.coverColorLabel");
  const row = document.createElement("div");
  row.className = "ds-color-swatch-row";
  for (const hex of ROOM_COLOR_SWATCHES) {
    const isActive = hex === currentHex;
    const swatchLabel = t("docspace.r10.roomColorSwatchAria", { color: `#${hex.toUpperCase()}` });
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `ds-color-swatch${isActive ? " active" : ""}`;
    btn.style.background = `#${hex}`;
    btn.title = swatchLabel;
    btn.setAttribute("aria-label", swatchLabel);
    btn.setAttribute("aria-pressed", String(isActive));
    btn.addEventListener("click", () => {
      row.querySelectorAll<HTMLButtonElement>(".ds-color-swatch").forEach((swatchEl) => {
        const selected = swatchEl === btn;
        swatchEl.classList.toggle("active", selected);
        swatchEl.setAttribute("aria-pressed", String(selected));
      });
      onPick(hex);
    });
    row.appendChild(btn);
  }
  wrap.append(label, row);
  return wrap;
}

function makeTextField(labelText: string, value: string, type = "text"): { wrap: HTMLElement; input: HTMLInputElement } {
  const wrap = document.createElement("label");
  wrap.className = "ds-field";
  const span = document.createElement("span");
  span.textContent = labelText;
  const input = document.createElement("input");
  input.type = type;
  input.value = value;
  input.className = "ds-input";
  wrap.append(span, input);
  return { wrap, input };
}

function makeCheckboxField(labelText: string, isChecked: boolean): { wrap: HTMLElement; input: HTMLInputElement } {
  const wrap = document.createElement("label");
  wrap.className = "ds-checkbox-row";
  const input = document.createElement("input");
  input.type = "checkbox";
  input.checked = isChecked;
  const span = document.createElement("span");
  span.textContent = labelText;
  wrap.append(input, span);
  return { wrap, input };
}

function makeActionBtn(label: string, variant: string, onClick: () => void): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = `ds-btn ${variant}`;
  btn.textContent = label;
  btn.addEventListener("click", onClick);
  return btn;
}

function buildDialogActions(
  backdrop: HTMLElement,
  confirmText: string,
  onConfirm: () => Promise<boolean>
): { row: HTMLElement; okBtn: HTMLButtonElement } {
  const row = document.createElement("div");
  row.className = "ds-modal-actions";
  const cancelBtn = makeActionBtn(t("docspace.actions.cancel"), "ds-btn-ghost", () => {
    if (backdrop.dataset.modalBusy !== "1") backdrop.remove();
  });
  const okBtn = makeActionBtn(confirmText, "ds-btn-primary", () => {
    if (okBtn.disabled || backdrop.dataset.modalBusy === "1") return;
    okBtn.disabled = true;
    setModalBackdropBusy(backdrop, true);
    void onConfirm()
      .then((shouldClose) => {
        if (shouldClose) backdrop.remove();
      })
      .finally(() => {
        if (backdrop.isConnected) {
          setModalBackdropBusy(backdrop, false);
          okBtn.disabled = false;
        }
      });
  });
  row.append(cancelBtn, okBtn);
  return { row, okBtn };
}
