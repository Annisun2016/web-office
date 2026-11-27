import { t } from "../i18n/core";
import { bindAsyncModalSubmit, createStandardModalShell, runWithButtonBusy } from "./adminModals";
import { formatConnectionStatus } from "./adminTypesAndApi";
import type { DocSpaceApiClient } from "./apiClient";
import { clearAuthBrandAndBannerCache } from "./authViews";
import { openConfirmDangerModal } from "./fileDialogs";
import { notifyRequestError, showDocSpaceToast } from "./floatingProgress";
import {
  isValidPositiveRetentionInt,
  resetCachedPortalGovernanceState
} from "./portalGovernanceViews";
import { formatShortRelativeTime } from "./uiIcons";
import { invalidateWorkspaceSessionForRelogin, notifyPortalOrProfileUpdated } from "./workspaceApp";

export const MAX_BACKUP_ARCHIVE_BYTES = 1024 * 1024 * 1024;
const externalStorageRenderSeqMap = new WeakMap<HTMLElement, number>();

export function formatAdaptiveByteSize(rawBytes: number): string {
  const safeBytes = Number.isFinite(rawBytes) ? Math.max(0, rawBytes) : 0;
  if (safeBytes < 1024) {
    return `${Math.round(safeBytes)} B`;
  }
  if (safeBytes < 1024 * 1024) {
    return `${(safeBytes / 1024).toFixed(1)} KB`;
  }
  if (safeBytes < 1024 * 1024 * 1024) {
    return `${(safeBytes / (1024 * 1024)).toFixed(2)} MB`;
  }
  return `${(safeBytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function validateBackupRestoreArchive(file: Pick<File, "name" | "size">): string {
  if (!file || file.size <= 0) {
    return t("docspace.r11.backupEmptyFileError");
  }
  const rawName = (file.name || "").trim();
  if (rawName.includes("/") || rawName.includes("\\") || rawName.includes("..") || rawName.includes("\u0000")) {
    return t("docspace.r20.backupInvalidFileNameErr");
  }
  const lowerName = rawName.toLowerCase();
  if (!lowerName.endsWith(".tar.gz") && !lowerName.endsWith(".tgz")) {
    return t("docspace.r11.backupInvalidExtError");
  }
  if (file.size > MAX_BACKUP_ARCHIVE_BYTES) {
    return t("docspace.r11.backupTooLargeError");
  }
  return "";
}

interface BackupRecordDto {
  id: string;
  fileName: string;
  sizeBytes: number;
  status: string;
  createdAt: string;
}

interface BackupScheduleDto {
  isEnabled: boolean;
  intervalHours: number;
  keepCount: number;
}

interface ExternalStorageDto {
  id: string;
  provider: string;
  name: string;
  endpointUrl: string;
  bucketOrPath: string;
  region?: string;
  hasSecret?: boolean;
  isEnabled: boolean;
  lastStatus: string;
}

export function validateExternalStorageDraft(
  provider: string,
  rawName: string,
  rawEndpointUrl: string,
  rawBucketOrPath: string
): string {
  const cleanName = rawName.trim();
  const cleanUrl = rawEndpointUrl.trim();
  if (!cleanName || !cleanUrl) {
    return t("docspace.r9.requiredFieldError");
  }
  try {
    const parsed = new URL(cleanUrl);
    if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || !parsed.hostname) {
      return t("docspace.r11.invalidHttpUrlError");
    }
  } catch (urlErr: unknown) {
    return urlErr instanceof Error ? t("docspace.r11.invalidHttpUrlError") : t("docspace.r11.invalidHttpUrlError");
  }
  if (provider.trim().toLowerCase() === "s3" && !rawBucketOrPath.trim()) {
    return t("docspace.r13.s3BucketRequiredErr");
  }
  return "";
}

function buildSectionLoadErrorCard(titleText: string, err: unknown, onRetry: () => void): HTMLElement {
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

export async function renderBackupAndRestoreSection(container: HTMLElement, api: DocSpaceApiClient): Promise<void> {
  const wrap = document.createElement("div");
  wrap.className = "ds-admin-stack";
  container.appendChild(wrap);
  let renderSeq = 0;
  const fill = async (): Promise<void> => {
    const currentSeq = ++renderSeq;
    const reload = (): void => {
      void fill();
    };
    try {
      const data = await api.request<{ schedule?: BackupScheduleDto; backups?: BackupRecordDto[] }>(
        "GET",
        "/api/v1/admin/backups"
      );
      if (currentSeq !== renderSeq) return;
      const backups = Array.isArray(data?.backups) ? data.backups : [];
      const schedule = data?.schedule ?? { isEnabled: false, intervalHours: 24, keepCount: 7 };
      wrap.replaceChildren(
        buildBackupActionAndRestoreCard(api, reload),
        buildBackupScheduleCard(api, schedule, reload),
        buildBackupHistoryCard(api, backups, reload)
      );
    } catch (loadErr: unknown) {
      if (currentSeq !== renderSeq) return;
      wrap.replaceChildren(buildSectionLoadErrorCard(t("docspace.backupStorage.backupTitle"), loadErr, reload));
    }
  };
  await fill();
}

function buildBackupActionAndRestoreCard(api: DocSpaceApiClient, onMutated: () => void): HTMLElement {
  const sec = document.createElement("section");
  sec.className = "ds-panel-section";
  const h3 = Object.assign(document.createElement("h3"), { textContent: t("docspace.backupStorage.backupTitle") });
  const statusEl = Object.assign(document.createElement("div"), { className: "ds-acl-sub" });
  const bar = Object.assign(document.createElement("div"), { className: "ds-toolbar-group" });
  const createBtn = makeBtn(t("docspace.backupStorage.createBackupBtn"), "ds-btn-primary", () => {
    statusEl.textContent = t("docspace.backupStorage.creatingHint");
    runWithButtonBusy(createBtn, async () => {
      try {
        await api.request("POST", "/api/v1/admin/backups");
        showDocSpaceToast(t("docspace.admin.actionDoneToast"), false);
        onMutated();
      } finally {
        statusEl.textContent = "";
      }
    });
  });

  const fileIn = document.createElement("input");
  fileIn.type = "file";
  fileIn.accept = ".tar.gz,.tgz,application/gzip";
  fileIn.style.display = "none";
  const restoreBtn = makeBtn(t("docspace.backupStorage.restoreUploadBtn"), "ds-btn-secondary", () => fileIn.click());
  fileIn.addEventListener("change", () => {
    const picked = fileIn.files?.[0];
    fileIn.value = "";
    if (!picked) return;
    const precheckErr = validateBackupRestoreArchive(picked);
    if (precheckErr) {
      statusEl.textContent = precheckErr;
      showDocSpaceToast(precheckErr, true);
      return;
    }
    promptAndRestoreBackupFile(api, picked, restoreBtn, statusEl);
  });
  bar.append(createBtn, restoreBtn, fileIn);
  sec.append(h3, bar, statusEl);
  return sec;
}

function promptAndRestoreBackupFile(
  api: DocSpaceApiClient,
  file: File,
  restoreBtn: HTMLButtonElement,
  statusEl: HTMLElement
): void {
  const precheckErr = validateBackupRestoreArchive(file);
  if (precheckErr) {
    statusEl.textContent = precheckErr;
    showDocSpaceToast(precheckErr, true);
    return;
  }
  openConfirmDangerModal(
    t("docspace.backupStorage.restoreConfirmTitle"),
    t("docspace.backupStorage.restoreConfirmDesc", { name: `${file.name} (${formatAdaptiveByteSize(file.size)})` }),
    t("docspace.backupStorage.restoreUploadBtn"),
    () => executeStreamingBackupRestore(api, file, restoreBtn, statusEl)
  );
}

async function executeStreamingBackupRestore(
  api: DocSpaceApiClient,
  file: File,
  restoreBtn: HTMLButtonElement,
  statusEl: HTMLElement
): Promise<void> {
  restoreBtn.disabled = true;
  statusEl.textContent = t("docspace.backupStorage.restoringHint");
  try {
    const data = await api.uploadBinary<{ restoredBlobs?: number }>(
      "POST",
      "/api/v1/admin/backups/restore",
      file,
      (percent) => {
        statusEl.textContent = t("docspace.r11.backupUploadingProgressFmt", { percent });
      }
    );
    const successMsg = t("docspace.backupStorage.restoreSuccess", { count: data.restoredBlobs ?? 0 });
    const reloginNotice = t("docspace.r11.backupRestoredReloginNotice");
    statusEl.textContent = `${successMsg} · ${reloginNotice}`;
    showDocSpaceToast(reloginNotice, false);
    api.setAccessToken("");
    api.clearAllFileShareCredentials();
    api.clearExternalLinkCredentials();
    resetCachedPortalGovernanceState();
    clearAuthBrandAndBannerCache();
    invalidateWorkspaceSessionForRelogin(reloginNotice);
  } catch (err: unknown) {
    statusEl.textContent = err instanceof Error ? err.message : t("docspace.backupStorage.restoreFailed");
    notifyRequestError(err);
  } finally {
    restoreBtn.disabled = false;
  }
}

function buildBackupScheduleCard(api: DocSpaceApiClient, sched: BackupScheduleDto, onMutated: () => void): HTMLElement {
  const sec = document.createElement("section");
  sec.className = "ds-panel-section";
  const h4 = Object.assign(document.createElement("h4"), { textContent: t("docspace.backupStorage.scheduleTitle") });
  const enableChk = makeCheck(t("docspace.backupStorage.autoBackupEnable"), sched.isEnabled);
  const intervalIn = makeField(t("docspace.backupStorage.intervalHoursLabel"), String(sched.intervalHours || 24));
  const keepIn = makeField(t("docspace.backupStorage.keepCountLabel"), String(sched.keepCount || 7));
  const errEl = Object.assign(document.createElement("div"), { className: "ds-auth-error" });
  const saveBtn = makeBtn(t("docspace.actions.save"), "ds-btn-secondary", () => {
    errEl.textContent = "";
    if (!isValidPositiveRetentionInt(intervalIn.input.value) || !isValidPositiveRetentionInt(keepIn.input.value)) {
      const msg = t("docspace.r11.invalidRetentionDaysError");
      errEl.textContent = msg;
      showDocSpaceToast(msg, true);
      return;
    }
    runWithButtonBusy(saveBtn, async () => {
      await api.request("PATCH", "/api/v1/admin/backups/schedule", {
        isEnabled: enableChk.input.checked,
        intervalHours: Number(intervalIn.input.value.trim()),
        keepCount: Number(keepIn.input.value.trim())
      });
      showDocSpaceToast(t("docspace.admin.settingsSavedToast"), false);
      onMutated();
    });
  });
  const schedGrid = Object.assign(document.createElement("div"), { className: "ds-form-grid-2" });
  schedGrid.append(intervalIn.wrap, keepIn.wrap);
  sec.append(h4, enableChk.wrap, schedGrid, errEl, saveBtn);
  return sec;
}

function buildBackupHistoryCard(api: DocSpaceApiClient, backups: readonly BackupRecordDto[], onMutated: () => void): HTMLElement {
  const sec = document.createElement("section");
  sec.className = "ds-panel-section";
  sec.appendChild(Object.assign(document.createElement("h4"), { textContent: `${t("docspace.backupStorage.historyTitle")} (${backups.length})` }));
  if (backups.length === 0) {
    sec.appendChild(Object.assign(document.createElement("div"), {
      className: "ds-section-empty-box",
      textContent: t("docspace.backupStorage.noBackups")
    }));
    return sec;
  }
  for (const item of backups) {
    const row = document.createElement("div");
    row.className = "ds-kv-row";
    const info = Object.assign(document.createElement("span"), {
      textContent: `${item.fileName} · ${formatAdaptiveByteSize(item.sizeBytes)} · ${formatShortRelativeTime(item.createdAt)}`
    });
    const btns = Object.assign(document.createElement("div"), { className: "ds-toolbar-group" });
    btns.append(
      makeBtn(t("docspace.actions.download"), "ds-btn-ghost", () => {
        void api
          .downloadAuthenticatedFile(`/api/v1/admin/backups/${encodeURIComponent(item.id)}/download`, item.fileName)
          .catch(notifyRequestError);
      }),
      makeBtn(t("docspace.contextMenu.delete"), "ds-btn-danger", () => {
        openConfirmDangerModal(
          t("docspace.contextMenu.delete"),
          t("docspace.actions.purgeConfirmDesc", { name: item.fileName }),
          t("docspace.contextMenu.delete"),
          async () => {
            await api.request("DELETE", `/api/v1/admin/backups/${encodeURIComponent(item.id)}`);
            showDocSpaceToast(t("docspace.admin.actionDoneToast"), false);
            onMutated();
          }
        );
      })
    );
    row.append(info, btns);
    sec.appendChild(row);
  }
  return sec;
}

export async function renderExternalStoragesSection(container: HTMLElement, api: DocSpaceApiClient): Promise<void> {
  const sec = document.createElement("section");
  sec.className = "ds-panel-section";
  container.appendChild(sec);
  await fillExternalStoragesCard(sec, api);
}

async function fillExternalStoragesCard(sec: HTMLElement, api: DocSpaceApiClient): Promise<void> {
  const currentSeq = (externalStorageRenderSeqMap.get(sec) ?? 0) + 1;
  externalStorageRenderSeqMap.set(sec, currentSeq);
  const reload = (): void => {
    void fillExternalStoragesCard(sec, api);
  };
  try {
    const rawList = await api.request<ExternalStorageDto[]>("GET", "/api/v1/storages/external");
    if (externalStorageRenderSeqMap.get(sec) !== currentSeq) return;
    const list = Array.isArray(rawList) ? rawList : [];
    const head = document.createElement("div");
    head.className = "ds-section-card-head";
    const h3 = Object.assign(document.createElement("h3"), {
      textContent: `${t("docspace.backupStorage.extStorageTitle")} (${list.length})`
    });
    const addBtn = makeBtn(t("docspace.backupStorage.addStorageBtn"), "ds-btn-primary", () => openUpsertExternalStorageModal(api, reload));
    head.append(h3, addBtn);
    const nextNodes: Node[] = [head];
    if (list.length === 0) {
      nextNodes.push(Object.assign(document.createElement("div"), {
        className: "ds-section-empty-box",
        textContent: t("docspace.admin.emptyExternalStorages")
      }));
    } else {
      for (const item of list) {
        nextNodes.push(buildExternalStorageRow(api, item, reload));
      }
    }
    sec.replaceChildren(...nextNodes);
  } catch (loadErr: unknown) {
    if (externalStorageRenderSeqMap.get(sec) !== currentSeq) return;
    const errCard = buildSectionLoadErrorCard(t("docspace.backupStorage.extStorageTitle"), loadErr, reload);
    sec.replaceChildren(...Array.from(errCard.childNodes));
  }
}

function openUpsertExternalStorageModal(api: DocSpaceApiClient, onSaved: () => void, existing?: ExternalStorageDto): void {
  const modalTitle = existing ? t("docspace.r13.editStorageTitle") : t("docspace.backupStorage.addStorageBtn");
  const { backdrop, modal } = createStandardModalShell(modalTitle, { widthPx: 500 });
  const provField = buildStorageProviderSelect(existing?.provider ?? "webdav", Boolean(existing));
  const nameIn = makeField(t("docspace.backupStorage.storageNameLabel"), existing?.name ?? "");
  const urlIn = makeField(t("docspace.backupStorage.endpointLabel"), existing?.endpointUrl ?? "", "text", "https://storage.example.com");
  const pathIn = makeField(t("docspace.backupStorage.bucketPathLabel"), existing?.bucketOrPath ?? "");
  const regionIn = makeField(t("docspace.r16.s3RegionLabel"), existing?.region ?? "", "text", "us-east-1");
  regionIn.input.dataset.field = "region";
  const syncRegionVisibility = (): void => {
    const currentProv = (existing ? existing.provider : provField.select.value).trim().toLowerCase();
    regionIn.wrap.style.display = currentProv === "s3" ? "" : "none";
  };
  provField.select.addEventListener("change", syncRegionVisibility);
  syncRegionVisibility();
  const keyPlaceholder = existing ? t("docspace.r13.storageKeyKeepHint") : "";
  const akIn = makeField(t("docspace.backupStorage.accessKeyLabel"), "", "text", keyPlaceholder);
  const skIn = makeField(t("docspace.backupStorage.secretKeyLabel"), "", "password", keyPlaceholder);
  const errEl = Object.assign(document.createElement("div"), { className: "ds-auth-error" });
  const actions = Object.assign(document.createElement("div"), { className: "ds-modal-actions" });
  const cancelBtn = makeBtn(t("docspace.actions.cancel"), "ds-btn-ghost", () => backdrop.remove());
  const saveBtn = makeBtn(t("docspace.actions.save"), "ds-btn-primary", () => undefined);
  actions.append(cancelBtn, saveBtn);
  modal.append(provField.wrap, nameIn.wrap, urlIn.wrap, pathIn.wrap, regionIn.wrap, akIn.wrap, skIn.wrap, errEl, actions);

  bindExternalStorageModalSubmit(api, modal, backdrop, saveBtn, errEl, {
    existing,
    providerSelect: provField.select,
    nameInput: nameIn.input,
    urlInput: urlIn.input,
    pathInput: pathIn.input,
    regionInput: regionIn.input,
    akInput: akIn.input,
    skInput: skIn.input
  }, onSaved);
}

function bindExternalStorageModalSubmit(
  api: DocSpaceApiClient,
  modal: HTMLElement,
  backdrop: HTMLElement,
  saveBtn: HTMLButtonElement,
  errEl: HTMLElement,
  controls: {
    existing?: ExternalStorageDto;
    providerSelect: HTMLSelectElement;
    nameInput: HTMLInputElement;
    urlInput: HTMLInputElement;
    pathInput: HTMLInputElement;
    regionInput: HTMLInputElement;
    akInput: HTMLInputElement;
    skInput: HTMLInputElement;
  },
  onSaved: () => void
): void {
  bindAsyncModalSubmit({
    modal,
    backdrop,
    submitBtn: saveBtn,
    errEl,
    onSubmit: async () => {
      const providerVal = controls.existing ? controls.existing.provider : controls.providerSelect.value;
      const validErr = validateExternalStorageDraft(providerVal, controls.nameInput.value, controls.urlInput.value, controls.pathInput.value);
      if (validErr) {
        errEl.textContent = validErr;
        return false;
      }
      const payload: Record<string, unknown> = {
        name: controls.nameInput.value.trim(),
        endpointUrl: controls.urlInput.value.trim(),
        bucketOrPath: controls.pathInput.value.trim()
      };
      if (providerVal.trim().toLowerCase() === "s3") {
        payload.region = controls.regionInput.value.trim();
      }
      if (controls.existing) {
        if (controls.akInput.value.trim()) payload.accessKey = controls.akInput.value.trim();
        if (controls.skInput.value.trim()) payload.secretKey = controls.skInput.value.trim();
        await api.request("PATCH", `/api/v1/storages/external/${encodeURIComponent(controls.existing.id)}`, payload);
      } else {
        payload.provider = providerVal;
        payload.accessKey = controls.akInput.value.trim();
        payload.secretKey = controls.skInput.value.trim();
        payload.isEnabled = true;
        await api.request("POST", "/api/v1/storages/external", payload);
      }
      notifyPortalOrProfileUpdated();
      onSaved();
      return true;
    }
  });
}

function buildStorageProviderSelect(initialProvider = "webdav", isDisabled = false): { wrap: HTMLElement; select: HTMLSelectElement } {
  const wrap = Object.assign(document.createElement("label"), { className: "ds-field" });
  const span = Object.assign(document.createElement("span"), { textContent: t("docspace.backupStorage.providerLabel") });
  const provSel = document.createElement("select");
  provSel.className = "ds-select";
  provSel.disabled = isDisabled;
  const normalizedInit = initialProvider.trim().toLowerCase();
  for (const prov of ["webdav", "s3", "nextcloud"] as const) {
    const opt = document.createElement("option");
    opt.value = prov;
    opt.textContent = t(`docspace.backupStorage.provider_${prov}`);
    opt.selected = prov === normalizedInit;
    provSel.appendChild(opt);
  }
  wrap.append(span, provSel);
  return { wrap, select: provSel };
}

function buildExternalStorageRow(api: DocSpaceApiClient, item: ExternalStorageDto, onMutated: () => void): HTMLElement {
  const row = document.createElement("div");
  row.className = "ds-kv-row";
  const provKey = `docspace.backupStorage.provider_${item.provider.toLowerCase()}`;
  const provLabel = t(provKey) !== provKey ? t(provKey) : item.provider.toUpperCase();
  const statusTag = item.isEnabled ? t("docspace.admin.statusEnabled") : t("docspace.admin.statusDisabled");
  const info = Object.assign(document.createElement("div"), {
    textContent: `[${provLabel}] ${item.name} · ${item.endpointUrl} (${statusTag} · ${formatConnectionStatus(item.lastStatus)})`
  });
  row.append(info, buildExternalStorageActionButtons(api, item, onMutated));
  return row;
}

function buildExternalStorageActionButtons(api: DocSpaceApiClient, item: ExternalStorageDto, onMutated: () => void): HTMLElement {
  const btns = Object.assign(document.createElement("div"), { className: "ds-toolbar-group" });
  const editBtn = makeBtn(t("docspace.contextMenu.edit"), "ds-btn-secondary", () => {
    openUpsertExternalStorageModal(api, onMutated, item);
  });
  const testBtn = makeBtn(t("docspace.aiMcp.testConnBtn"), "ds-btn-secondary", () => {
    runWithButtonBusy(testBtn, async () => {
      const res = await api.request<{ status?: string }>("POST", `/api/v1/storages/external/${encodeURIComponent(item.id)}/test`);
      showDocSpaceToast(`${item.name}: ${formatConnectionStatus(res?.status ?? "ok")}`, false);
      onMutated();
    });
  });
  const toggleBtn = makeBtn(item.isEnabled ? t("docspace.devtools.disableBtn") : t("docspace.devtools.enableBtn"), "ds-btn-ghost", () => {
    runWithButtonBusy(toggleBtn, async () => {
      await api.request("PATCH", `/api/v1/storages/external/${encodeURIComponent(item.id)}`, { isEnabled: !item.isEnabled });
      notifyPortalOrProfileUpdated();
      onMutated();
    });
  });
  const delBtn = makeBtn(t("docspace.contextMenu.delete"), "ds-btn-danger", () => {
    openConfirmDangerModal(
      t("docspace.contextMenu.delete"),
      t("docspace.actions.purgeConfirmDesc", { name: item.name }),
      t("docspace.contextMenu.delete"),
      async () => {
        await api.request("DELETE", `/api/v1/storages/external/${encodeURIComponent(item.id)}`);
        notifyPortalOrProfileUpdated();
        onMutated();
      }
    );
  });
  btns.append(editBtn, testBtn, toggleBtn, delBtn);
  return btns;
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

function makeCheck(labelText: string, checked: boolean): { wrap: HTMLElement; input: HTMLInputElement } {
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
