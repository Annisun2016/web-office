import type { EtWorksheetData } from "../engines/EtSpreadsheetCanvas";
import { sanitizeUntrustedRichHtml } from "../engines/HtmlSanitizer";
import type { ExtractedPdfPageData } from "../engines/WoContentRecognizeAndPdfStream";
import type { WppSlideData } from "../engines/WppPresentationCanvas";
import { t } from "../i18n/core";
import { createStandardModalShell, setModalBackdropBusy } from "./adminModals";
import { formatExpiresAtToLocalDateInput } from "./adminTypesAndApi";
import type { DocSpaceApiClient } from "./apiClient";
import { buildWatermarkSvgDataUri } from "./editorWatermarkAndGuards";
import { openConfirmDangerModal } from "./fileDialogs";
import { notifyRequestError, showDocSpaceToast } from "./floatingProgress";
import { formatByteSizeSmart, isFileWriteBlockedByLock, type SelectedItemRef } from "./inspectorDrawer";
import {
  classifyFilePreviewCategory,
  isNonOfficePreviewFile,
  openMediaOrCodePreviewModal
} from "./mediaPreviewModal";
import type {
  EntryMetadataBundle,
  FileEntry,
  FileVersionRecord,
  MetadataFieldDef,
  MetadataTemplateDef,
  UserProfile
} from "./types";
import { formatShortRelativeTime } from "./uiIcons";

interface FieldControlHandle {
  readValue: () => { fieldId: string; rawValue: string; optionIds?: string[] };
  validate: () => string;
}

export interface MetadataTemplateFieldDraftInput {
  rawName: string;
  fieldType: string;
  rawOptionsText: string;
}

interface LineDiffOp {
  kind: "same" | "add" | "del";
  text: string;
}

const MAX_SHEET_PREVIEW_ROWS = 48;
const MAX_SHEET_PREVIEW_COLS = 16;
const MAX_DIFF_LINES = 600;

function markInspectorDirtyDraftFlag(sourceEl: HTMLElement): void {
  const inspector = sourceEl.closest<HTMLElement>(".ds-inspector");
  if (inspector) inspector.dataset.hasDirtyDraft = "1";
}

function clearInspectorDirtyDraftFlag(sourceEl: HTMLElement): void {
  const inspector = sourceEl.closest<HTMLElement>(".ds-inspector");
  if (inspector) delete inspector.dataset.hasDirtyDraft;
}

function buildArchivedMetadataBanner(): HTMLElement {
  const banner = document.createElement("div");
  banner.className = "ds-badge-warn";
  banner.dataset.archiveReadonly = "1";
  banner.textContent = t("docspace.r17.archiveMetadataReadonlyHint");
  return banner;
}

export async function renderMetadataTab(
  body: HTMLElement,
  api: DocSpaceApiClient,
  selected: SelectedItemRef,
  onMutated: () => void,
  options?: { currentUserId?: string }
): Promise<void> {
  const isArchived = selected.item.rootFolderType === "archive_root";
  const hasAuthToken = Boolean(api.getAccessToken());
  const [rawTemplates, rawBundles, meProfile] = await Promise.all([
    isArchived ? Promise.resolve([] as MetadataTemplateDef[]) : api.listMetadataTemplates().catch(() => [] as MetadataTemplateDef[]),
    api.getEntryMetadata(selected.kind, selected.item.id).catch(() => [] as EntryMetadataBundle[]),
    !isArchived && hasAuthToken ? api.request<UserProfile>("GET", "/api/v1/auth/me", undefined, true).catch(() => null) : Promise.resolve(null)
  ]);
  const templates = Array.isArray(rawTemplates) ? rawTemplates : [];
  const bundles = Array.isArray(rawBundles) ? rawBundles : [];
  if (isArchived) {
    body.appendChild(buildArchivedMetadataBanner());
    if (bundles.length === 0) {
      body.appendChild(buildReadonlyMetadataEmptyCard());
      return;
    }
    for (const bundle of bundles) {
      body.appendChild(buildBundleFieldsEditor(api, selected, bundle, false, onMutated));
    }
    return;
  }
  const resolvedUserId = options?.currentUserId || meProfile?.id || "";
  const isLockedBlocked = selected.kind === "file" && isFileWriteBlockedByLock(selected.item, resolvedUserId);
  const canEditMeta = Boolean(selected.item.capabilities.canEditExisting) && !isLockedBlocked;
  const canManagePortal = Boolean(meProfile?.capabilities?.canManagePortal);
  const boundIds = new Set(bundles.map((bundle) => bundle.templateId));
  const unboundTemplates = templates.filter((tpl) => !boundIds.has(tpl.id));

  if (!canEditMeta && bundles.length === 0 && !canManagePortal) {
    body.appendChild(buildReadonlyMetadataEmptyCard());
    return;
  }
  if (templates.length === 0 && bundles.length === 0 && canManagePortal) {
    body.appendChild(buildMetadataEmptyGuideCard());
  }
  const bindPanel = buildBindMetadataControls(api, selected, unboundTemplates, templates.length > 0, canEditMeta, canManagePortal, onMutated);
  if (bindPanel) body.appendChild(bindPanel);
  for (const bundle of bundles) {
    body.appendChild(buildBundleFieldsEditor(api, selected, bundle, canEditMeta, onMutated));
  }
}

function buildReadonlyMetadataEmptyCard(): HTMLElement {
  const card = document.createElement("div");
  card.className = "ds-section-empty-box";
  card.textContent = t("docspace.r5.readonlyMetadataEmpty");
  return card;
}

function buildMetadataEmptyGuideCard(): HTMLElement {
  const card = document.createElement("div");
  card.className = "ds-section-empty-box";
  card.textContent = t("docspace.admin.emptyMetadataTemplates");
  return card;
}

function buildBindMetadataControls(
  api: DocSpaceApiClient,
  selected: SelectedItemRef,
  unboundTemplates: readonly MetadataTemplateDef[],
  hasAnyTemplates: boolean,
  canEditMeta: boolean,
  canManagePortal: boolean,
  onMutated: () => void
): HTMLElement | null {
  if (!canEditMeta && !canManagePortal) return null;
  const wrap = document.createElement("div");
  wrap.className = "ds-panel-section";
  if (canEditMeta && unboundTemplates.length > 0) {
    appendTemplateBindingWidgets(wrap, api, selected, unboundTemplates, onMutated);
  } else if (canEditMeta && hasAnyTemplates) {
    const allBoundHint = document.createElement("div");
    allBoundHint.className = "ds-muted-hint";
    allBoundHint.textContent = t("docspace.r12.metaAllTemplatesBoundHint");
    wrap.appendChild(allBoundHint);
  }
  if (canManagePortal) {
    const newBtn = document.createElement("button");
    newBtn.type = "button";
    newBtn.className = "ds-btn ds-btn-ghost";
    newBtn.textContent = t("docspace.inspector.newMetadataTemplateBtn");
    newBtn.addEventListener("click", () => openCreateMetadataTemplateModal(api, onMutated));
    wrap.appendChild(newBtn);
  }
  return wrap.children.length > 0 ? wrap : null;
}

function appendTemplateBindingWidgets(
  wrap: HTMLElement,
  api: DocSpaceApiClient,
  selected: SelectedItemRef,
  unboundTemplates: readonly MetadataTemplateDef[],
  onMutated: () => void
): void {
  const sel = document.createElement("select");
  sel.className = "ds-select";
  for (const tpl of unboundTemplates) {
    const opt = document.createElement("option");
    opt.value = tpl.id;
    opt.textContent = tpl.name;
    sel.appendChild(opt);
  }
  let cascadeInput: HTMLInputElement | null = null;
  if (selected.kind === "folder") {
    const cascadeRow = document.createElement("label");
    cascadeRow.className = "ds-checkbox-row";
    cascadeInput = Object.assign(document.createElement("input"), { type: "checkbox", checked: true });
    const text = Object.assign(document.createElement("span"), {
      textContent: t("docspace.r12.metaCascadeSubfoldersLabel")
    });
    cascadeRow.append(cascadeInput, text);
    wrap.append(sel, cascadeRow);
  } else {
    wrap.appendChild(sel);
  }
  const bindBtn = document.createElement("button");
  bindBtn.type = "button";
  bindBtn.className = "ds-btn ds-btn-secondary";
  bindBtn.textContent = t("docspace.inspector.bindMetadataBtn");
  bindBtn.addEventListener("click", () => {
    bindBtn.disabled = true;
    const shouldCascade = selected.kind === "folder" ? Boolean(cascadeInput?.checked) : false;
    void api.bindMetadataTemplate(selected.kind, selected.item.id, sel.value, shouldCascade).then(onMutated).catch((err: unknown) => {
      bindBtn.disabled = false;
      notifyRequestError(err);
    });
  });
  wrap.appendChild(bindBtn);
}

function buildBundleFieldsEditor(
  api: DocSpaceApiClient,
  selected: SelectedItemRef,
  bundle: EntryMetadataBundle,
  canEditMeta: boolean,
  onMutated: () => void
): HTMLElement {
  const card = document.createElement("div");
  card.className = "ds-panel-section";
  const head = document.createElement("div");
  head.className = "ds-section-card-head";
  const h4 = document.createElement("h4");
  h4.textContent = bundle.templateName;
  head.appendChild(h4);
  if (canEditMeta) {
    const unbindBtn = makeVerBtn(t("docspace.admin.unbindTemplateBtn"), () => {
      openConfirmDangerModal(
        t("docspace.r15.unbindMetaConfirmTitle"),
        t("docspace.r15.unbindMetaConfirmDesc", { name: bundle.templateName }),
        t("docspace.admin.unbindTemplateBtn"),
        async () => {
          const url = `/api/v1/metadata/${selected.kind}/${encodeURIComponent(selected.item.id)}/bind/${encodeURIComponent(bundle.templateId)}`;
          await api.request("DELETE", url);
          clearInspectorDirtyDraftFlag(card);
          showDocSpaceToast(t("docspace.admin.actionDoneToast"), false);
          onMutated();
        }
      );
    });
    head.appendChild(unbindBtn);
  }
  card.appendChild(head);

  const handles: FieldControlHandle[] = [];
  for (const fld of bundle.fields) {
    const { el, handle } = buildTypedMetadataControl(fld, bundle.values[fld.id], !canEditMeta);
    handles.push(handle);
    card.appendChild(el);
  }
  if (canEditMeta) {
    const errEl = Object.assign(document.createElement("div"), { className: "ds-auth-error" });
    card.append(errEl, buildSaveBundleValuesButton(api, selected, handles, errEl, onMutated));
  }
  return card;
}

function buildSaveBundleValuesButton(
  api: DocSpaceApiClient,
  selected: SelectedItemRef,
  handles: readonly FieldControlHandle[],
  errEl: HTMLElement,
  onMutated: () => void
): HTMLButtonElement {
  const saveBtn = document.createElement("button");
  saveBtn.type = "button";
  saveBtn.className = "ds-btn ds-btn-primary";
  saveBtn.textContent = t("docspace.inspector.saveMetadataValues");
  saveBtn.addEventListener("click", () => {
    if (saveBtn.disabled) return;
    errEl.textContent = "";
    for (const handle of handles) {
      const validationErr = handle.validate();
      if (validationErr) {
        errEl.textContent = validationErr;
        return;
      }
    }
    saveBtn.disabled = true;
    const payload = handles.map((handle) => handle.readValue());
    void api
      .saveMetadataValues(selected.kind, selected.item.id, payload)
      .then(() => {
        clearInspectorDirtyDraftFlag(saveBtn);
        showDocSpaceToast(t("docspace.admin.actionDoneToast"), false);
        onMutated();
      })
      .catch((err: unknown) => {
        saveBtn.disabled = false;
        errEl.textContent = err instanceof Error ? err.message : t("docspace.admin.operationFailed");
      });
  });
  return saveBtn;
}

function buildTypedMetadataControl(
  fld: MetadataFieldDef,
  currentVal: string | number | string[] | undefined,
  isReadOnly: boolean
): { el: HTMLElement; handle: FieldControlHandle } {
  const wrap = document.createElement("label");
  wrap.className = "ds-field";
  const span = document.createElement("span");
  span.textContent = fld.name;
  wrap.appendChild(span);

  if (fld.fieldType === "single_choice") {
    return buildSingleChoiceControl(wrap, fld, currentVal, isReadOnly);
  }
  if (fld.fieldType === "multi_choice") {
    return buildMultiChoiceControl(wrap, fld, currentVal, isReadOnly);
  }
  return buildScalarMetadataControl(wrap, fld, currentVal, isReadOnly);
}

function buildSingleChoiceControl(
  wrap: HTMLElement,
  fld: MetadataFieldDef,
  currentVal: string | number | string[] | undefined,
  isReadOnly: boolean
): { el: HTMLElement; handle: FieldControlHandle } {
  const sel = document.createElement("select");
  sel.className = "ds-select";
  sel.disabled = isReadOnly;
  const selectedId = Array.isArray(currentVal) ? currentVal[0] ?? "" : String(currentVal ?? "");
  const blankOpt = document.createElement("option");
  blankOpt.value = "";
  blankOpt.textContent = t("docspace.r12.metaOptionUnset");
  sel.appendChild(blankOpt);
  let hasMatched = false;
  for (const optDef of fld.options) {
    const opt = document.createElement("option");
    opt.value = optDef.id;
    opt.textContent = optDef.label;
    const matched = selectedId !== "" && (optDef.id === selectedId || optDef.label === selectedId);
    opt.selected = matched;
    if (matched) hasMatched = true;
    sel.appendChild(opt);
  }
  blankOpt.selected = !hasMatched;
  if (!isReadOnly) {
    sel.addEventListener("change", () => markInspectorDirtyDraftFlag(wrap));
  }
  wrap.appendChild(sel);
  return {
    el: wrap,
    handle: {
      readValue: () => ({ fieldId: fld.id, rawValue: "", optionIds: sel.value ? [sel.value] : [] }),
      validate: () => ""
    }
  };
}

function buildScalarMetadataControl(
  wrap: HTMLElement,
  fld: MetadataFieldDef,
  currentVal: string | number | string[] | undefined,
  isReadOnly: boolean
): { el: HTMLElement; handle: FieldControlHandle } {
  const inp = document.createElement("input");
  inp.className = "ds-input";
  inp.type = fld.fieldType === "number" ? "number" : fld.fieldType === "date" ? "date" : "text";
  inp.readOnly = isReadOnly;
  inp.disabled = isReadOnly;
  const strVal = currentVal !== undefined && !Array.isArray(currentVal) ? String(currentVal) : "";
  if (fld.fieldType === "date") {
    inp.value = /^\d{4}-\d{2}-\d{2}$/.test(strVal) ? strVal : (formatExpiresAtToLocalDateInput(strVal) || strVal.slice(0, 10));
  } else {
    inp.value = strVal;
  }
  if (!isReadOnly) {
    inp.addEventListener("input", () => markInspectorDirtyDraftFlag(wrap));
    inp.addEventListener("change", () => markInspectorDirtyDraftFlag(wrap));
  }
  wrap.appendChild(inp);
  return {
    el: wrap,
    handle: {
      readValue: () => ({ fieldId: fld.id, rawValue: inp.value }),
      validate: () => validateMetadataScalarInput(fld, inp)
    }
  };
}

function validateMetadataScalarInput(fld: MetadataFieldDef, inp: HTMLInputElement): string {
  if (inp.validity?.badInput) {
    return t("docspace.r12.metaInvalidFieldFormatErr", { name: fld.name });
  }
  const clean = inp.value.trim();
  if (fld.fieldType === "number" && clean !== "" && !Number.isFinite(Number(clean))) {
    return t("docspace.r12.metaInvalidFieldFormatErr", { name: fld.name });
  }
  if (fld.fieldType === "date" && clean !== "" && !/^\d{4}-\d{2}-\d{2}$/.test(clean)) {
    return t("docspace.r12.metaInvalidFieldFormatErr", { name: fld.name });
  }
  return "";
}

function buildMultiChoiceControl(
  wrap: HTMLElement,
  fld: MetadataFieldDef,
  currentVal: string | number | string[] | undefined,
  isReadOnly: boolean
): { el: HTMLElement; handle: FieldControlHandle } {
  const selectedSet = new Set(Array.isArray(currentVal) ? currentVal : currentVal ? [String(currentVal)] : []);
  const box = document.createElement("div");
  box.className = "ds-watermark-checks";
  const checkboxes: Array<{ id: string; input: HTMLInputElement }> = [];
  for (const optDef of fld.options) {
    const item = document.createElement("label");
    item.className = "ds-checkbox-row";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.disabled = isReadOnly;
    cb.checked = selectedSet.has(optDef.id) || selectedSet.has(optDef.label);
    if (!isReadOnly) {
      cb.addEventListener("change", () => markInspectorDirtyDraftFlag(wrap));
    }
    const txt = document.createElement("span");
    txt.textContent = optDef.label;
    item.append(cb, txt);
    box.appendChild(item);
    checkboxes.push({ id: optDef.id, input: cb });
  }
  wrap.appendChild(box);
  return {
    el: wrap,
    handle: {
      readValue: () => ({
        fieldId: fld.id,
        rawValue: "",
        optionIds: checkboxes.filter((chk) => chk.input.checked).map((chk) => chk.id)
      }),
      validate: () => ""
    }
  };
}

interface DraftFieldEntry {
  id: number;
  readDraft: () => MetadataTemplateFieldDraftInput;
}

export function openCreateMetadataTemplateModal(api: DocSpaceApiClient, onCreated: () => void): void {
  const { backdrop, modal } = createStandardModalShell(t("docspace.inspector.newMetadataTemplateTitle"), {
    widthPx: 560,
    closeOnBackdrop: true
  });
  const nameIn = Object.assign(document.createElement("input"), {
    className: "ds-input",
    placeholder: t("docspace.inspector.templateNameLabel")
  });
  const fieldsBox = Object.assign(document.createElement("div"), { className: "ds-panel-section" });
  const errBox = Object.assign(document.createElement("div"), { className: "ds-auth-error" });
  const draftEntries: DraftFieldEntry[] = [];
  const modalState = { rowSeq: 1, hasAttemptedSubmit: false, isSubmitting: false };

  const actionsCtrl = buildTemplateModalActions(backdrop, () => {
    modalState.hasAttemptedSubmit = true;
    submitMetadataTemplateModal(backdrop, api, nameIn, draftEntries, errBox, actionsCtrl.okBtn, (busy) => {
      modalState.isSubmitting = busy;
    }, onCreated);
  });
  const syncLiveValidation = createTemplateLiveSync(modalState, nameIn, draftEntries, errBox, actionsCtrl.okBtn);
  nameIn.addEventListener("input", syncLiveValidation);
  const addRow = (): void => appendTemplateDraftRow(fieldsBox, draftEntries, modalState, syncLiveValidation);
  addRow();
  modal.append(nameIn, fieldsBox, makeVerBtn(t("docspace.inspector.addFieldBtn"), addRow), errBox, actionsCtrl.actions);
  queueMicrotask(() => nameIn.focus());
}

function createTemplateLiveSync(
  modalState: { hasAttemptedSubmit: boolean; isSubmitting: boolean },
  nameIn: HTMLInputElement,
  draftEntries: readonly DraftFieldEntry[],
  errBox: HTMLElement,
  okBtn: HTMLButtonElement
): () => void {
  return (): void => {
    if (modalState.isSubmitting) return;
    if (!modalState.hasAttemptedSubmit) {
      errBox.textContent = "";
      okBtn.disabled = false;
      return;
    }
    const result = validateMetadataTemplateDraft(nameIn.value, draftEntries.map((entry) => entry.readDraft()));
    errBox.textContent = result.errorText ?? "";
    okBtn.disabled = Boolean(result.errorText);
  };
}

function appendTemplateDraftRow(
  fieldsBox: HTMLElement,
  draftEntries: DraftFieldEntry[],
  modalState: { rowSeq: number },
  syncLiveValidation: () => void
): void {
  const rowId = modalState.rowSeq++;
  const built = buildDraftFieldRow(() => {
    const idx = draftEntries.findIndex((item) => item.id === rowId);
    if (idx >= 0) draftEntries.splice(idx, 1);
    built.row.remove();
    syncLiveValidation();
  }, syncLiveValidation);
  draftEntries.push({ id: rowId, readDraft: built.readDraft });
  fieldsBox.appendChild(built.row);
  syncLiveValidation();
}

function buildTemplateModalActions(
  backdrop: HTMLElement,
  onConfirmClick: () => void
): { actions: HTMLElement; okBtn: HTMLButtonElement } {
  const actions = Object.assign(document.createElement("div"), { className: "ds-modal-actions" });
  const cancelBtn = makeVerBtn(t("docspace.actions.cancel"), () => {
    if (backdrop.dataset.modalBusy !== "1") backdrop.remove();
  });
  const okBtn = document.createElement("button");
  okBtn.type = "button";
  okBtn.className = "ds-btn ds-btn-primary";
  okBtn.textContent = t("docspace.actions.confirm");
  okBtn.addEventListener("click", onConfirmClick);
  actions.append(cancelBtn, okBtn);
  return { actions, okBtn };
}

function submitMetadataTemplateModal(
  backdrop: HTMLElement,
  api: DocSpaceApiClient,
  nameIn: HTMLInputElement,
  draftEntries: readonly DraftFieldEntry[],
  errBox: HTMLElement,
  okBtn: HTMLButtonElement,
  onBusyChanged: (busy: boolean) => void,
  onCreated: () => void
): void {
  if (okBtn.disabled || backdrop.dataset.modalBusy === "1") return;
  errBox.textContent = "";
  const validated = validateMetadataTemplateDraft(nameIn.value, draftEntries.map((item) => item.readDraft()));
  if (validated.errorText || !validated.fields) {
    errBox.textContent = validated.errorText || t("docspace.r9.requiredFieldError");
    okBtn.disabled = true;
    return;
  }
  onBusyChanged(true);
  okBtn.disabled = true;
  setModalBackdropBusy(backdrop, true);
  void api
    .createMetadataTemplate(nameIn.value.trim(), "", validated.fields)
    .then(() => {
      backdrop.remove();
      onCreated();
    })
    .catch((err: unknown) => {
      if (backdrop.isConnected) setModalBackdropBusy(backdrop, false);
      onBusyChanged(false);
      okBtn.disabled = false;
      errBox.textContent = err instanceof Error ? err.message : t("docspace.admin.operationFailed");
    });
}

export function validateMetadataTemplateDraft(
  rawTemplateName: string,
  rowDrafts: readonly MetadataTemplateFieldDraftInput[]
): {
  fields?: Array<{ name: string; fieldType: string; options?: Array<{ id: string; label: string }> }>;
  errorText?: string;
} {
  if (!rawTemplateName.trim()) {
    return { errorText: t("docspace.r9.requiredFieldError") };
  }
  if (rowDrafts.length === 0) {
    return { errorText: t("docspace.r12.metaEmptyFieldRowErr") };
  }
  const seenNames = new Set<string>();
  const normalizedFields: Array<{ name: string; fieldType: string; options?: Array<{ id: string; label: string }> }> = [];
  for (const row of rowDrafts) {
    const cleanName = row.rawName.trim();
    if (!cleanName) {
      return { errorText: t("docspace.r12.metaEmptyFieldRowErr") };
    }
    const lowerName = cleanName.toLowerCase();
    if (seenNames.has(lowerName)) {
      return { errorText: t("docspace.r12.metaDuplicateFieldNameErr", { name: cleanName }) };
    }
    seenNames.add(lowerName);
    const choiceValidated = validateMetadataChoiceOptions(cleanName, row.fieldType, row.rawOptionsText);
    if (choiceValidated.errorText) {
      return { errorText: choiceValidated.errorText };
    }
    normalizedFields.push({ name: cleanName, fieldType: row.fieldType, options: choiceValidated.options });
  }
  return { fields: normalizedFields };
}

function validateMetadataChoiceOptions(
  fieldName: string,
  fieldType: string,
  rawOptionsText: string
): { options?: Array<{ id: string; label: string }>; errorText?: string } {
  const isChoice = fieldType === "single_choice" || fieldType === "multi_choice";
  if (!isChoice) return {};
  const trimmedAll = rawOptionsText.trim();
  if (!trimmedAll) {
    return { errorText: t("docspace.r12.metaChoiceOptionsRequiredErr", { name: fieldName }) };
  }
  const rawSegments = rawOptionsText.split(/[,，]/);
  if (rawSegments.some((seg) => seg.trim() === "")) {
    return { errorText: t("docspace.r12.metaChoiceEmptyOptionErr", { name: fieldName }) };
  }
  const seenOpts = new Set<string>();
  const options: Array<{ id: string; label: string }> = [];
  for (let idx = 0; idx < rawSegments.length; idx += 1) {
    const label = rawSegments[idx].trim();
    const lowerOpt = label.toLowerCase();
    if (seenOpts.has(lowerOpt)) {
      return { errorText: t("docspace.r12.metaChoiceDuplicateOptionErr", { name: fieldName }) };
    }
    seenOpts.add(lowerOpt);
    options.push({ id: `opt_${idx + 1}`, label });
  }
  return { options };
}

function buildDraftFieldRow(
  onRemove: () => void,
  onInputChanged: () => void
): { row: HTMLElement; readDraft: () => MetadataTemplateFieldDraftInput } {
  const row = document.createElement("div");
  row.className = "ds-meta-draft-block";
  const topLine = document.createElement("div");
  topLine.className = "ds-meta-draft-top";
  const nameIn = Object.assign(document.createElement("input"), {
    className: "ds-input",
    placeholder: t("docspace.inspector.fieldNameLabel")
  });
  const typeSel = buildFieldTypeSelect();
  const removeBtn = makeVerBtn("×", onRemove);
  removeBtn.title = t("docspace.contextMenu.delete");
  removeBtn.setAttribute("aria-label", removeBtn.title);
  topLine.append(nameIn, typeSel, removeBtn);

  const optsIn = Object.assign(document.createElement("input"), {
    className: "ds-input",
    placeholder: t("docspace.inspector.fieldOptionsLabel"),
    style: "display:none;"
  });
  const syncOptsVisibility = (): void => {
    const isChoice = typeSel.value === "single_choice" || typeSel.value === "multi_choice";
    optsIn.style.display = isChoice ? "" : "none";
    onInputChanged();
  };
  nameIn.addEventListener("input", onInputChanged);
  optsIn.addEventListener("input", onInputChanged);
  typeSel.addEventListener("change", syncOptsVisibility);
  row.append(topLine, optsIn);

  return {
    row,
    readDraft: () => ({
      rawName: nameIn.value,
      fieldType: typeSel.value,
      rawOptionsText: optsIn.value
    })
  };
}

function buildFieldTypeSelect(): HTMLSelectElement {
  const typeSel = document.createElement("select");
  typeSel.className = "ds-select";
  for (const ft of ["string", "number", "date", "single_choice", "multi_choice"] as const) {
    const opt = document.createElement("option");
    opt.value = ft;
    opt.textContent = t(`docspace.admin.metaFieldType_${ft}`);
    typeSel.appendChild(opt);
  }
  return typeSel;
}

export interface VersionSecurityOptions {
  isRoomDenyDownload?: boolean;
  watermarkLabel?: string;
  currentUserId?: string;
}

function buildSealVersionGroupBtn(
  api: DocSpaceApiClient,
  fileId: string,
  onMutated: () => void
): HTMLButtonElement {
  const sealBtn = document.createElement("button");
  sealBtn.type = "button";
  sealBtn.className = "ds-btn ds-btn-secondary";
  sealBtn.textContent = t("docspace.inspector.sealVersionGroup");
  sealBtn.addEventListener("click", () => {
    sealBtn.disabled = true;
    void api
      .sealVersionGroup(fileId)
      .then(() => {
        showDocSpaceToast(t("docspace.admin.actionDoneToast"), false);
        onMutated();
      })
      .catch((err: unknown) => {
        sealBtn.disabled = false;
        notifyRequestError(err);
      });
  });
  return sealBtn;
}

export async function renderVersionsTab(
  body: HTMLElement,
  api: DocSpaceApiClient,
  file: FileEntry,
  onMutated: () => void,
  options?: VersionSecurityOptions
): Promise<void> {
  const canMutateVersions =
    file.rootFolderType !== "archive_root" &&
    Boolean(file.capabilities.canEditExisting) &&
    !isFileWriteBlockedByLock(file, options?.currentUserId ?? "");
  if (canMutateVersions) {
    body.appendChild(buildSealVersionGroupBtn(api, file.id, onMutated));
  }
  const rawVersions = await api.listFileVersions(file.id).catch(() => [] as FileVersionRecord[]);
  const versions = Array.isArray(rawVersions) ? rawVersions : [];
  if (versions.length === 0) {
    const empty = document.createElement("div");
    empty.className = "ds-section-empty-box";
    empty.textContent = t("docspace.actions.emptyReadOnlyDesc");
    body.appendChild(empty);
    return;
  }
  const securityOpts: VersionSecurityOptions = {
    isRoomDenyDownload: Boolean(options?.isRoomDenyDownload),
    watermarkLabel: options?.watermarkLabel,
    currentUserId: options?.currentUserId
  };
  for (const ver of versions) {
    body.appendChild(buildVersionCard(api, file, ver, onMutated, securityOpts, canMutateVersions));
  }
}

function buildVersionCard(
  api: DocSpaceApiClient,
  file: FileEntry,
  ver: FileVersionRecord,
  onMutated: () => void,
  securityOpts: VersionSecurityOptions,
  canMutateVersions: boolean
): HTMLElement {
  const card = document.createElement("div");
  card.className = `ds-version-card${ver.isCurrent ? " is-current" : ""}`;
  const head = document.createElement("div");
  head.className = "ds-version-card-head";
  const badges = document.createElement("div");
  badges.className = "ds-version-badges";
  const verStrong = document.createElement("strong");
  verStrong.textContent = `v${ver.version}`;
  const grpTag = document.createElement("span");
  grpTag.className = "ds-acl-sub";
  grpTag.textContent = `G${ver.versionGroup}`;
  badges.append(verStrong, grpTag);
  if (ver.isCurrent) {
    const curPill = document.createElement("span");
    curPill.className = "ds-status-dot is-ok";
    curPill.textContent = t("docspace.inspector.versionLabel", { ver: ver.version, grp: ver.versionGroup });
    badges.appendChild(curPill);
  }
  const metaRight = document.createElement("span");
  metaRight.className = "ds-acl-sub";
  metaRight.textContent = `${formatShortRelativeTime(ver.createdAt)} · ${formatByteSizeSmart(ver.sizeBytes)}`;
  head.append(badges, metaRight);
  card.appendChild(head);

  if (ver.comment) {
    const commentEl = document.createElement("div");
    commentEl.className = "ds-version-comment";
    commentEl.textContent = ver.comment;
    card.appendChild(commentEl);
  }
  card.appendChild(buildVersionRowActions(api, file, ver, onMutated, securityOpts, canMutateVersions));
  return card;
}

function buildVersionRowActions(
  api: DocSpaceApiClient,
  file: FileEntry,
  ver: FileVersionRecord,
  onMutated: () => void,
  securityOpts: VersionSecurityOptions,
  canMutateVersions: boolean
): HTMLElement {
  const grp = document.createElement("div");
  grp.className = "ds-version-actions";
  const isRoomDenyDownload = Boolean(securityOpts.isRoomDenyDownload);
  grp.appendChild(
    makeVerBtn(t("docspace.contextMenu.preview"), () => {
      triggerVersionPreview(api, file, ver, securityOpts);
    })
  );
  if (!ver.isCurrent) {
    grp.appendChild(
      makeVerBtn(t("docspace.r5.compareWithCurrentBtn"), () => {
        openVersionDiffWithCurrentModal(api, file, ver, securityOpts);
      })
    );
  }
  if (file.capabilities.canDownload && !isRoomDenyDownload) {
    grp.appendChild(
      makeVerBtn(t("docspace.r7.previewDownload"), () => {
        const url = `/api/v1/files/${encodeURIComponent(file.id)}/versions/${ver.version}/download`;
        const dot = file.title.lastIndexOf(".");
        const dlName = dot > 0
          ? `${file.title.slice(0, dot)}_v${ver.version}${file.title.slice(dot)}`
          : `${file.title}_v${ver.version}`;
        void api.downloadAuthenticatedFile(url, dlName).catch(notifyRequestError);
      })
    );
  }
  if (canMutateVersions) {
    appendEditableVersionActions(grp, api, file, ver, onMutated);
  }
  return grp;
}

function appendEditableVersionActions(
  grp: HTMLElement,
  api: DocSpaceApiClient,
  file: FileEntry,
  ver: FileVersionRecord,
  onMutated: () => void
): void {
  grp.appendChild(
    makeVerBtn(t("docspace.admin.editVersionCommentBtn"), () => {
      openVersionCommentModal(api, file, ver, onMutated);
    })
  );
  if (ver.isCurrent) return;
  grp.appendChild(
    makeVerBtn(t("docspace.actions.restoreVersionBtn"), () => {
      openConfirmDangerModal(
        t("docspace.actions.restoreVersionBtn"),
        `${t("docspace.actions.restoreVersionBtn")}: ${file.title} (v${ver.version})`,
        t("docspace.actions.restoreVersionBtn"),
        async () => {
          await api.restoreFileVersion(file.id, ver.version);
          showDocSpaceToast(t("docspace.admin.actionDoneToast"), false);
          onMutated();
        }
      );
    })
  );
  grp.appendChild(
    makeVerBtn(t("docspace.contextMenu.delete"), () => {
      openConfirmDangerModal(
        t("docspace.actions.purgeConfirmTitle"),
        t("docspace.actions.purgeConfirmDesc", { name: `${file.title} v${ver.version}` }),
        t("docspace.contextMenu.delete"),
        async () => {
          await api.deleteFileVersion(file.id, ver.version);
          showDocSpaceToast(t("docspace.admin.actionDoneToast"), false);
          onMutated();
        }
      );
    })
  );
}

function openVersionCommentModal(
  api: DocSpaceApiClient,
  file: FileEntry,
  ver: FileVersionRecord,
  onMutated: () => void
): void {
  const modalTitle = `${t("docspace.admin.editVersionCommentBtn")} · v${ver.version}`;
  const { backdrop, modal } = createStandardModalShell(modalTitle, { widthPx: 440, closeOnBackdrop: true });
  const wrap = Object.assign(document.createElement("label"), { className: "ds-field" });
  const label = Object.assign(document.createElement("span"), { textContent: t("docspace.admin.versionCommentLabel") });
  const input = Object.assign(document.createElement("input"), { className: "ds-input", value: ver.comment || "" });
  wrap.append(label, input);
  const actions = buildVersionCommentModalActions(backdrop, api, file, ver, input, onMutated);
  modal.append(wrap, actions);
  queueMicrotask(() => input.focus());
}

function buildVersionCommentModalActions(
  backdrop: HTMLElement,
  api: DocSpaceApiClient,
  file: FileEntry,
  ver: FileVersionRecord,
  input: HTMLInputElement,
  onMutated: () => void
): HTMLElement {
  const actions = Object.assign(document.createElement("div"), { className: "ds-modal-actions" });
  const cancelBtn = makeVerBtn(t("docspace.actions.cancel"), () => {
    if (backdrop.dataset.modalBusy !== "1") backdrop.remove();
  });
  const saveBtn = Object.assign(document.createElement("button"), {
    type: "button" as const,
    className: "ds-btn ds-btn-primary",
    textContent: t("docspace.actions.confirm")
  });
  const submitComment = (): void => {
    if (saveBtn.disabled || backdrop.dataset.modalBusy === "1") return;
    saveBtn.disabled = true;
    cancelBtn.disabled = true;
    setModalBackdropBusy(backdrop, true);
    const url = `/api/v1/files/${encodeURIComponent(file.id)}/versions/${ver.version}/comment`;
    void api
      .request("PATCH", url, { comment: input.value.trim() })
      .then(() => {
        backdrop.remove();
        showDocSpaceToast(t("docspace.admin.actionDoneToast"), false);
        onMutated();
      })
      .catch((err: unknown) => {
        if (backdrop.isConnected) {
          setModalBackdropBusy(backdrop, false);
          cancelBtn.disabled = false;
          saveBtn.disabled = false;
        }
        notifyRequestError(err);
      });
  };
  input.addEventListener("keydown", (keyEv) => {
    if (keyEv.key === "Enter" && !keyEv.isComposing) {
      keyEv.preventDefault();
      submitComment();
    }
  });
  saveBtn.addEventListener("click", submitComment);
  actions.append(cancelBtn, saveBtn);
  return actions;
}

function applyReadonlyCopyAndDragGuards(targetEl: HTMLElement | null): void {
  if (!targetEl) return;
  targetEl.style.userSelect = "none";
  targetEl.dataset.copyProtected = "1";
  if (targetEl.dataset.copyGuardBound === "1") return;
  targetEl.dataset.copyGuardBound = "1";
  const blockTransfer = (ev: Event): void => {
    ev.preventDefault();
    ev.stopPropagation();
  };
  targetEl.addEventListener("copy", blockTransfer);
  targetEl.addEventListener("cut", blockTransfer);
  targetEl.addEventListener("dragstart", blockTransfer);
  targetEl.addEventListener("contextmenu", blockTransfer);
}

function shouldEnforceStageCopyGuard(
  file: FileEntry,
  securityOpts?: VersionSecurityOptions,
  openCfg?: { permissions?: { copy?: boolean } } | null
): boolean {
  if (securityOpts?.isRoomDenyDownload || !file.capabilities?.canDownload) return true;
  return Boolean(openCfg && openCfg.permissions && !openCfg.permissions.copy);
}

function triggerVersionPreview(
  api: DocSpaceApiClient,
  file: FileEntry,
  ver: FileVersionRecord,
  securityOpts: VersionSecurityOptions
): void {
  const previewEv = new CustomEvent("docspace:preview-version", {
    cancelable: true,
    detail: {
      file,
      versionNumber: ver.version,
      isRoomDenyDownload: securityOpts.isRoomDenyDownload,
      watermarkLabel: securityOpts.watermarkLabel
    }
  });
  window.dispatchEvent(previewEv);
  if (previewEv.defaultPrevented) return;
  if (isNonOfficePreviewFile(file)) {
    void openNonOfficeHistoricalPreview(api, file, ver.version, securityOpts);
    return;
  }
  openReadonlyVersionPreviewModal(api, file, ver, securityOpts);
}

export async function openNonOfficeHistoricalPreview(
  api: DocSpaceApiClient,
  file: FileEntry,
  versionNumber: number,
  securityOpts?: { isRoomDenyDownload?: boolean; watermarkLabel?: string }
): Promise<void> {
  try {
    await openMediaOrCodePreviewModal({
      api,
      file,
      historicalVersion: versionNumber,
      isRoomDenyDownload: securityOpts?.isRoomDenyDownload ?? !file.capabilities?.canDownload,
      watermarkLabel: securityOpts?.watermarkLabel,
      forceReadOnly: true
    });
  } catch (previewErr: unknown) {
    notifyRequestError(previewErr);
  }
}

function bindVersionPreviewWatermarkSync(backdrop: HTMLElement, stage: HTMLElement): void {
  if (typeof window === "undefined") return;
  let isUnbound = false;
  const repaint = (isPrintInk: boolean): void => {
    const overlay = stage.querySelector<HTMLElement>(".ds-preview-watermark-layer");
    const textVal = overlay?.dataset.watermarkText ?? "";
    if (!overlay || !textVal) return;
    const paint = overlay.firstElementChild as HTMLElement | null;
    if (!paint) return;
    const bgUri = buildWatermarkSvgDataUri(textVal, undefined, isPrintInk);
    paint.style.backgroundImage = `url("${bgUri}")`;
  };
  const onTheme = (): void => repaint(false);
  const onBeforePrint = (): void => repaint(true);
  const onAfterPrint = (): void => repaint(false);
  const unbindListeners = (): void => {
    if (isUnbound) return;
    isUnbound = true;
    window.removeEventListener("docspace:theme-changed", onTheme);
    window.removeEventListener("beforeprint", onBeforePrint);
    window.removeEventListener("afterprint", onAfterPrint);
  };
  window.addEventListener("docspace:theme-changed", onTheme);
  window.addEventListener("beforeprint", onBeforePrint);
  window.addEventListener("afterprint", onAfterPrint);
  const nativeRemove = backdrop.remove.bind(backdrop);
  backdrop.remove = (): void => {
    unbindListeners();
    nativeRemove();
  };
  const prevClose = (backdrop as HTMLElement & { __dsRequestClose?: () => void }).__dsRequestClose;
  (backdrop as HTMLElement & { __dsRequestClose?: () => void }).__dsRequestClose = (): void => {
    unbindListeners();
    if (prevClose) prevClose();
    else backdrop.remove();
  };
}

function openReadonlyVersionPreviewModal(
  api: DocSpaceApiClient,
  file: FileEntry,
  ver: FileVersionRecord,
  securityOpts?: VersionSecurityOptions
): void {
  const modalTitle = `${t("docspace.contextMenu.preview")} · ${file.title} (v${ver.version})`;
  const { backdrop, modal } = createStandardModalShell(modalTitle, { widthPx: 780, closeOnBackdrop: true });
  modal.classList.add("ds-version-preview-modal");
  const stage = Object.assign(document.createElement("div"), {
    className: "ds-version-preview-stage",
    textContent: t("docspace.admin.loadingSectionHint")
  });
  stage.style.position = "relative";
  if (shouldEnforceStageCopyGuard(file, securityOpts)) {
    applyReadonlyCopyAndDragGuards(stage);
  }
  bindVersionPreviewWatermarkSync(backdrop, stage);
  const actions = Object.assign(document.createElement("div"), { className: "ds-modal-actions" });
  const closeBtn = Object.assign(document.createElement("button"), {
    type: "button" as const,
    className: "ds-btn ds-btn-primary",
    textContent: t("docspace.actions.confirm")
  });
  closeBtn.addEventListener("click", () => {
    const closeHook = (backdrop as HTMLElement & { __dsRequestClose?: () => void }).__dsRequestClose;
    if (closeHook) closeHook();
    else backdrop.remove();
  });
  actions.appendChild(closeBtn);
  modal.append(stage, actions);
  queueMicrotask(() => closeBtn.focus());
  void loadVersionBytesIntoPreviewStage(api, file, ver, stage, securityOpts);
}

function applyStageWatermarkOverlay(stage: HTMLElement, watermarkText?: string): void {
  const cleanText = (watermarkText ?? "").trim();
  if (!cleanText) return;
  const bgUri = buildWatermarkSvgDataUri(cleanText);
  const overlay = document.createElement("div");
  overlay.className = "ds-preview-watermark-layer";
  overlay.dataset.watermarkOverlay = "1";
  overlay.dataset.watermarkText = cleanText;
  overlay.style.cssText = `position:sticky;top:0;left:0;right:0;height:0;overflow:visible;pointer-events:none;z-index:5;`;
  const paint = document.createElement("div");
  paint.style.cssText = `position:absolute;inset:0;min-height:480px;pointer-events:none;background-repeat:repeat;background-image:url("${bgUri}");`;
  overlay.appendChild(paint);
  stage.prepend(overlay);
}

async function loadVersionBytesIntoPreviewStage(
  api: DocSpaceApiClient,
  file: FileEntry,
  ver: FileVersionRecord,
  stage: HTMLElement,
  securityOpts?: VersionSecurityOptions
): Promise<void> {
  try {
    const [bytes, openCfg] = await Promise.all([
      api.fetchVersionBytesForPreview(file.id, ver.version),
      api.openEditorSession(file.id).catch(() => null)
    ]);
    if (!stage.isConnected) return;
    await renderPreviewStageByFormat(stage, file, ver, bytes);
    const effectiveWatermark = (openCfg?.watermarkText ?? "").trim() || (securityOpts?.watermarkLabel ?? "").trim();
    applyStageWatermarkOverlay(stage, effectiveWatermark);
    if (shouldEnforceStageCopyGuard(file, securityOpts, openCfg)) {
      applyReadonlyCopyAndDragGuards(stage);
    }
  } catch (err: unknown) {
    if (!stage.isConnected) return;
    stage.textContent = err instanceof Error ? err.message : t("docspace.admin.operationFailed");
  }
}

interface EtInteropLazyCache {
  parseCsvGrid?: (raw: string, delimiter: "," | "\t") => string[][];
  evaluateFormula?: (
    coord: string,
    cells: Record<string, string>,
    isPercent: boolean,
    depth: number,
    allSheetsMap?: Record<string, Record<string, string>>
  ) => string;
}

const etInteropLazy: EtInteropLazyCache = {};
const EXCEL_RADIX = 26;
const ASCII_CODE_A = 65;

async function ensureEtPreviewInteropLoaded(): Promise<void> {
  if (etInteropLazy.parseCsvGrid && etInteropLazy.evaluateFormula) return;
  const [clipMod, formulaMod] = await Promise.all([
    import("../engines/EtClipboardRichInterop"),
    import("../engines/EtFormulaEvaluator")
  ]);
  etInteropLazy.parseCsvGrid = clipMod.parseRfc4180DelimitedGrid;
  etInteropLazy.evaluateFormula = formulaMod.evaluateFormulaCellWithAst;
}

function buildPreviewCellCoord(rowOneBased: number, colZeroBased: number): string {
  let rem = Math.max(0, colZeroBased) + 1;
  let letters = "";
  while (rem > 0) {
    const mod = (rem - 1) % EXCEL_RADIX;
    letters = String.fromCharCode(ASCII_CODE_A + mod) + letters;
    rem = Math.floor((rem - 1) / EXCEL_RADIX);
  }
  return `${letters}${Math.max(1, rowOneBased)}`;
}

function parsePreviewCellCoord(coord: string): { row: number; col: number } | null {
  const match = /^([A-Za-z]+)(\d+)$/.exec(coord.trim());
  if (!match) return null;
  const letters = match[1]!.toUpperCase();
  const rowNum = Number.parseInt(match[2]!, 10);
  if (!Number.isFinite(rowNum) || rowNum < 1) return null;
  let colAcc = 0;
  for (let i = 0; i < letters.length; i += 1) {
    colAcc = colAcc * EXCEL_RADIX + (letters.charCodeAt(i) - ASCII_CODE_A + 1);
  }
  return { row: rowNum, col: colAcc - 1 };
}

function fallbackParseCsvLines(rawCsv: string): string[][] {
  const rows: string[][] = [];
  let curRow: string[] = [];
  let cellBuf = "";
  let isQuoted = false;
  for (let i = 0; i < rawCsv.length; i += 1) {
    const ch = rawCsv[i]!;
    if (isQuoted) {
      if (ch === '"' && rawCsv[i + 1] === '"') { cellBuf += '"'; i += 1; }
      else if (ch === '"') isQuoted = false;
      else cellBuf += ch;
      continue;
    }
    if (ch === '"') isQuoted = true;
    else if (ch === ",") { curRow.push(cellBuf); cellBuf = ""; }
    else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && rawCsv[i + 1] === "\n") i += 1;
      curRow.push(cellBuf);
      rows.push(curRow);
      curRow = [];
      cellBuf = "";
    } else cellBuf += ch;
  }
  if (cellBuf.length > 0 || curRow.length > 0) { curRow.push(cellBuf); rows.push(curRow); }
  return rows;
}

function evaluatePreviewCellFormula(
  coord: string,
  cells: Record<string, string>,
  allSheetsMap: Record<string, Record<string, string>>,
  depth = 0
): string {
  if (etInteropLazy.evaluateFormula) {
    return etInteropLazy.evaluateFormula(coord, cells, false, 0, allSheetsMap);
  }
  const rawExpr = (cells[coord] ?? "").trim();
  if (!rawExpr.startsWith("=") || depth > 8) return rawExpr;
  const substituted = rawExpr.slice(1).replace(/\b([A-Za-z]+\d+)\b/g, (_full, refCoord: string) => {
    const upperRef = refCoord.toUpperCase();
    const targetRaw = (cells[upperRef] ?? "0").trim();
    const resolved = targetRaw.startsWith("=")
      ? evaluatePreviewCellFormula(upperRef, cells, allSheetsMap, depth + 1)
      : targetRaw;
    const numeric = Number(resolved);
    return Number.isFinite(numeric) ? String(numeric) : "0";
  });
  const simpleMatch = /^\s*(-?\d+(?:\.\d+)?)\s*([+\-*/])\s*(-?\d+(?:\.\d+)?)\s*$/.exec(substituted);
  if (!simpleMatch) return Number.isFinite(Number(substituted)) ? String(Number(substituted)) : rawExpr;
  const leftVal = Number(simpleMatch[1]);
  const rightVal = Number(simpleMatch[3]);
  const op = simpleMatch[2];
  if (op === "+") return String(leftVal + rightVal);
  if (op === "-") return String(leftVal - rightVal);
  if (op === "*") return String(leftVal * rightVal);
  return rightVal === 0 ? "#DIV/0!" : String(leftVal / rightVal);
}

export function sanitizePreviewHtml(rawHtml: string): string {
  return sanitizeUntrustedRichHtml(rawHtml);
}

export function parseCsvBytesToEtSheet(bytes: Uint8Array, sheetName = "CSV"): EtWorksheetData {
  const decoded = new TextDecoder("utf-8").decode(bytes);
  const grid = etInteropLazy.parseCsvGrid
    ? etInteropLazy.parseCsvGrid(decoded, ",")
    : fallbackParseCsvLines(decoded);
  const cells: Record<string, string> = {};
  for (let i = 0; i < grid.length; i += 1) {
    const rowVals = grid[i] ?? [];
    for (let j = 0; j < rowVals.length; j += 1) {
      const cellVal = (rowVals[j] ?? "").trim();
      if (cellVal) {
        cells[buildPreviewCellCoord(i + 1, j)] = cellVal;
      }
    }
  }
  return { sheetName, cells, styles: {} };
}

async function tryRenderWriterOrEtPreview(
  stage: HTMLElement,
  file: FileEntry,
  lowerTitle: string,
  bytes: Uint8Array
): Promise<boolean> {
  if (file.componentKind === "writer" || lowerTitle.endsWith(".docx")) {
    const { importDocxBytesToHtml } = await import("../engines/DocxCodec");
    const rawHtml = await importDocxBytesToHtml(bytes).catch(() => "");
    if (rawHtml) {
      const contentBox = document.createElement("div");
      contentBox.innerHTML = sanitizePreviewHtml(rawHtml);
      stage.appendChild(contentBox);
      return true;
    }
  }
  const isCsv = lowerTitle.endsWith(".csv") || (file.ext ?? "").toLowerCase() === "csv";
  if (isCsv) {
    await ensureEtPreviewInteropLoaded();
    renderSheetsPreviewDom(stage, [parseCsvBytesToEtSheet(bytes, file.title || "CSV")]);
    return true;
  }
  if (file.componentKind === "et" || lowerTitle.endsWith(".xlsx")) {
    const [{ importXlsxBytesToEtSheets }] = await Promise.all([
      import("../engines/XlsxCodec"),
      ensureEtPreviewInteropLoaded()
    ]);
    const sheets = await importXlsxBytesToEtSheets(bytes).catch(() => [] as EtWorksheetData[]);
    if (sheets.length > 0) {
      renderSheetsPreviewDom(stage, sheets);
      return true;
    }
  }
  return false;
}

async function tryRenderWppOrPdfPreview(
  stage: HTMLElement,
  file: FileEntry,
  lowerTitle: string,
  bytes: Uint8Array
): Promise<boolean> {
  if (file.componentKind === "wpp" || lowerTitle.endsWith(".pptx")) {
    const { importPptxBytesToWppSlides } = await import("../engines/PptxCodec");
    const slides = await importPptxBytesToWppSlides(bytes).catch(() => [] as WppSlideData[]);
    if (slides.length > 0) {
      renderSlidesPreviewDom(stage, slides);
      return true;
    }
  }
  if (file.componentKind === "pdf" || lowerTitle.endsWith(".pdf")) {
    const { extractRealPdfPagesFromBinary } = await import("../engines/WoContentRecognizeAndPdfStream");
    const pages = await extractRealPdfPagesFromBinary(bytes, file.title).catch(() => [] as ExtractedPdfPageData[]);
    if (pages.length > 0) {
      renderPdfPagesPreviewDom(stage, pages);
      return true;
    }
  }
  return false;
}

async function renderPreviewStageByFormat(
  stage: HTMLElement,
  file: FileEntry,
  ver: FileVersionRecord,
  bytes: Uint8Array
): Promise<void> {
  stage.innerHTML = "";
  const lowerTitle = file.title.toLowerCase();
  if (await tryRenderWriterOrEtPreview(stage, file, lowerTitle, bytes)) return;
  if (await tryRenderWppOrPdfPreview(stage, file, lowerTitle, bytes)) return;
  renderFallbackOrPlainPreview(stage, lowerTitle, ver, bytes);
}

function renderFallbackOrPlainPreview(stage: HTMLElement, lowerTitle: string, ver: FileVersionRecord, bytes: Uint8Array): void {
  if (/\.(txt|md|csv|json|xml|html)$/i.test(lowerTitle)) {
    const pre = document.createElement("pre");
    pre.className = "ds-code-preview";
    pre.textContent = new TextDecoder().decode(bytes).slice(0, 12000);
    stage.appendChild(pre);
    return;
  }
  const verLabel = t("docspace.inspector.versionLabel", { ver: ver.version, grp: ver.versionGroup });
  stage.textContent = `${verLabel} · ${formatByteSizeSmart(bytes.byteLength)}`;
}

function renderSheetsPreviewDom(stage: HTMLElement, sheets: readonly EtWorksheetData[]): void {
  const allSheetsMap = buildSheetsLookupMap(sheets);
  for (const sheet of sheets) {
    const section = document.createElement("div");
    section.style.marginBottom = "14px";
    const heading = document.createElement("h4");
    heading.style.margin = "0 0 6px 0";
    heading.textContent = `📊 ${sheet.sheetName}`;
    section.appendChild(heading);
    section.appendChild(buildSheetTableElement(sheet, allSheetsMap));
    stage.appendChild(section);
  }
}

function buildSheetsLookupMap(sheets: readonly EtWorksheetData[]): Record<string, Record<string, string>> {
  const map: Record<string, Record<string, string>> = {};
  for (const sheet of sheets) {
    map[sheet.sheetName] = sheet.cells;
  }
  return map;
}

export function buildSheetTableElement(
  sheet: EtWorksheetData,
  allSheetsMap?: Record<string, Record<string, string>>
): HTMLElement {
  let maxRow = 0;
  let maxCol = 0;
  for (const [coord, val] of Object.entries(sheet.cells)) {
    if (!String(val).trim()) continue;
    const parsed = parsePreviewCellCoord(coord);
    if (!parsed) continue;
    maxRow = Math.max(maxRow, parsed.row);
    maxCol = Math.max(maxCol, parsed.col + 1);
  }
  const rowCount = Math.min(MAX_SHEET_PREVIEW_ROWS, Math.max(1, maxRow));
  const colCount = Math.min(MAX_SHEET_PREVIEW_COLS, Math.max(1, maxCol));
  const table = document.createElement("table");
  table.style.cssText = "width:100%;border-collapse:collapse;font-size:12px;";
  const sheetsCtx = allSheetsMap ?? { [sheet.sheetName]: sheet.cells };
  for (let rowNum = 1; rowNum <= rowCount; rowNum += 1) {
    const trEl = document.createElement("tr");
    for (let j = 0; j < colCount; j += 1) {
      const tdEl = document.createElement("td");
      tdEl.style.cssText = "border:1px solid var(--ds-rule);padding:4px 8px;";
      const coord = buildPreviewCellCoord(rowNum, j);
      const rawVal = sheet.cells[coord] ?? "";
      tdEl.textContent = rawVal.trim().startsWith("=")
        ? evaluatePreviewCellFormula(coord, sheet.cells, sheetsCtx)
        : rawVal;
      trEl.appendChild(tdEl);
    }
    table.appendChild(trEl);
  }
  return table;
}

function renderSlidesPreviewDom(stage: HTMLElement, slides: readonly WppSlideData[]): void {
  slides.forEach((slide, idx) => {
    stage.appendChild(buildSingleSlidePreviewCard(slide, idx));
  });
}

function buildSingleSlidePreviewCard(slide: WppSlideData, idx: number): HTMLElement {
  const card = document.createElement("div");
  card.className = "ds-panel-section";
  card.style.marginBottom = "10px";
  const headLines = splitNonEmptyLines(slide.headline);
  const title = document.createElement("strong");
  title.textContent = `#${idx + 1} ${headLines[0] || t("docspace.actions.filterWpp")}`;
  card.appendChild(title);
  for (const extraHead of headLines.slice(1)) {
    card.appendChild(Object.assign(document.createElement("div"), { textContent: extraHead }));
  }
  for (const subLine of splitNonEmptyLines(slide.subtitle)) {
    card.appendChild(Object.assign(document.createElement("div"), { className: "ds-acl-sub", textContent: subLine }));
  }
  for (const bullet of slide.bullets ?? []) {
    for (const bLine of splitNonEmptyLines(bullet)) {
      card.appendChild(Object.assign(document.createElement("div"), { textContent: `• ${bLine}` }));
    }
  }
  appendSlideLayersAndExtrasPreview(card, slide);
  return card;
}

function appendSlideLayersAndExtrasPreview(card: HTMLElement, slide: WppSlideData): void {
  for (const layer of slide.stageLayers ?? []) {
    for (const tLine of splitNonEmptyLines(layer.textContent)) {
      card.appendChild(Object.assign(document.createElement("div"), { textContent: tLine }));
    }
    for (const row of layer.tableMatrix ?? []) {
      const joined = row.map((cell) => cell.trim()).join(" | ");
      if (joined) card.appendChild(Object.assign(document.createElement("div"), { className: "ds-acl-sub", textContent: joined }));
    }
  }
  for (const cmt of slide.comments ?? []) {
    const authorPrefix = cmt.author ? `${cmt.author}: ` : "";
    for (const cLine of splitNonEmptyLines(cmt.text)) {
      card.appendChild(Object.assign(document.createElement("div"), { className: "ds-acl-sub", textContent: `💬 ${authorPrefix}${cLine}` }));
    }
  }
  for (const nLine of splitNonEmptyLines(slide.speakerNotes)) {
    card.appendChild(Object.assign(document.createElement("div"), { className: "ds-acl-sub", textContent: `📝 ${nLine}` }));
  }
}

function renderPdfPagesPreviewDom(stage: HTMLElement, pages: readonly ExtractedPdfPageData[]): void {
  for (const page of pages) {
    const card = document.createElement("div");
    card.className = "ds-panel-section";
    card.style.marginBottom = "10px";
    const heading = document.createElement("strong");
    heading.textContent = `P.${page.pageNumber}${page.title ? ` · ${page.title}` : ""}`;
    card.appendChild(heading);
    for (const para of page.paragraphs) {
      if (para.trim()) card.appendChild(Object.assign(document.createElement("p"), { style: "margin:4px 0;", textContent: para }));
    }
    for (const row of page.tableRows) {
      card.appendChild(Object.assign(document.createElement("div"), { className: "ds-acl-sub", textContent: row.join(" | ") }));
    }
    stage.appendChild(card);
  }
}

function openVersionDiffWithCurrentModal(
  api: DocSpaceApiClient,
  file: FileEntry,
  oldVer: FileVersionRecord,
  securityOpts?: VersionSecurityOptions
): void {
  const modalTitle = t("docspace.r5.versionDiffModalTitle", {
    title: file.title,
    oldVer: oldVer.version,
    newVer: file.currentVersion
  });
  const { backdrop, modal } = createStandardModalShell(modalTitle, { widthPx: 860, closeOnBackdrop: true });
  modal.classList.add("ds-version-preview-modal");
  const summaryBar = Object.assign(document.createElement("div"), { className: "ds-acl-sub" });
  const stage = Object.assign(document.createElement("div"), {
    className: "ds-version-preview-stage",
    textContent: t("docspace.admin.loadingSectionHint")
  });
  stage.style.position = "relative";
  if (shouldEnforceStageCopyGuard(file, securityOpts)) {
    applyReadonlyCopyAndDragGuards(stage);
  }
  bindVersionPreviewWatermarkSync(backdrop, stage);
  const actions = Object.assign(document.createElement("div"), { className: "ds-modal-actions" });
  const closeBtn = Object.assign(document.createElement("button"), {
    type: "button" as const,
    className: "ds-btn ds-btn-primary",
    textContent: t("docspace.actions.confirm")
  });
  closeBtn.addEventListener("click", () => {
    const closeHook = (backdrop as HTMLElement & { __dsRequestClose?: () => void }).__dsRequestClose;
    if (closeHook) closeHook();
    else backdrop.remove();
  });
  actions.appendChild(closeBtn);
  modal.append(summaryBar, stage, actions);
  queueMicrotask(() => closeBtn.focus());
  void populateVersionDiffStage(api, file, oldVer.version, summaryBar, stage, securityOpts);
}

async function populateVersionDiffStage(
  api: DocSpaceApiClient,
  file: FileEntry,
  oldVersion: number,
  summaryBar: HTMLElement,
  stage: HTMLElement,
  securityOpts?: VersionSecurityOptions
): Promise<void> {
  const category = classifyFilePreviewCategory(file);
  if (category !== "office" && category !== "text") {
    summaryBar.textContent = "";
    stage.innerHTML = "";
    const binaryHint = Object.assign(document.createElement("div"), {
      className: "ds-empty-hint ds-section-empty-box",
      textContent: t("docspace.r7.binaryDiffUnavailable")
    });
    stage.appendChild(binaryHint);
    return;
  }
  try {
    const [oldBytes, curBytes, openCfg] = await Promise.all([
      api.fetchVersionBytesForPreview(file.id, oldVersion),
      api.fetchVersionBytesForPreview(file.id, file.currentVersion).catch(() => api.downloadFileBytesForEditor(file.id)),
      api.openEditorSession(file.id).catch(() => null)
    ]);
    if (!stage.isConnected) return;
    const [oldLines, newLines] = await Promise.all([
      extractComparableLinesFromBytes(file, oldBytes),
      extractComparableLinesFromBytes(file, curBytes)
    ]);
    if (!stage.isConnected) return;
    const diffOps = computeLineLevelDiff(oldLines.slice(0, MAX_DIFF_LINES), newLines.slice(0, MAX_DIFF_LINES));
    renderLineDiffIntoStage(summaryBar, stage, diffOps);
    const effectiveWatermark = (openCfg?.watermarkText ?? "").trim() || (securityOpts?.watermarkLabel ?? "").trim();
    applyStageWatermarkOverlay(stage, effectiveWatermark);
    if (shouldEnforceStageCopyGuard(file, securityOpts, openCfg)) {
      applyReadonlyCopyAndDragGuards(stage);
      applyReadonlyCopyAndDragGuards(stage.querySelector<HTMLElement>(".ds-diff-view"));
    }
  } catch (err: unknown) {
    if (!stage.isConnected) return;
    stage.textContent = err instanceof Error ? err.message : t("docspace.admin.operationFailed");
  }
}

async function extractComparableLinesFromBytes(file: FileEntry, bytes: Uint8Array): Promise<string[]> {
  if (classifyFilePreviewCategory(file) === "text") {
    return new TextDecoder().decode(bytes).split(/\r?\n/).map((line) => line.trimEnd()).filter((line) => line.length > 0);
  }
  const lowerTitle = file.title.toLowerCase();
  const isCsv = lowerTitle.endsWith(".csv") || (file.ext ?? "").toLowerCase() === "csv";
  if (isCsv) {
    await ensureEtPreviewInteropLoaded();
    return extractLinesFromSheets([parseCsvBytesToEtSheet(bytes, file.title || "CSV")]);
  }
  if (file.componentKind === "writer" || lowerTitle.endsWith(".docx")) {
    const { importDocxBytesToHtml } = await import("../engines/DocxCodec");
    const html = await importDocxBytesToHtml(bytes).catch(() => "");
    if (html) return extractLinesFromHtmlFragment(html);
  }
  if (file.componentKind === "et" || lowerTitle.endsWith(".xlsx")) {
    const [{ importXlsxBytesToEtSheets }] = await Promise.all([
      import("../engines/XlsxCodec"),
      ensureEtPreviewInteropLoaded()
    ]);
    const sheets = await importXlsxBytesToEtSheets(bytes).catch(() => [] as EtWorksheetData[]);
    if (sheets.length > 0) return extractLinesFromSheets(sheets);
  }
  if (file.componentKind === "wpp" || lowerTitle.endsWith(".pptx")) {
    const { importPptxBytesToWppSlides } = await import("../engines/PptxCodec");
    const slides = await importPptxBytesToWppSlides(bytes).catch(() => [] as WppSlideData[]);
    if (slides.length > 0) return extractLinesFromSlides(slides);
  }
  if (file.componentKind === "pdf" || lowerTitle.endsWith(".pdf")) {
    const { extractRealPdfPagesFromBinary } = await import("../engines/WoContentRecognizeAndPdfStream");
    const pages = await extractRealPdfPagesFromBinary(bytes, file.title).catch(() => [] as ExtractedPdfPageData[]);
    if (pages.length > 0) return extractLinesFromPdfPages(pages);
  }
  return new TextDecoder().decode(bytes).split(/\r?\n/).map((line) => line.trimEnd()).filter((line) => line.length > 0);
}

export function extractLinesFromHtmlFragment(rawHtml: string): string[] {
  const safeHtml = sanitizePreviewHtml(rawHtml);
  if (typeof DOMParser === "undefined") {
    return extractLinesFromHtmlIsomorphic(safeHtml);
  }
  const doc = new DOMParser().parseFromString(safeHtml, "text/html");
  const blocks = doc.body.querySelectorAll("p, h1, h2, h3, h4, h5, h6, li, blockquote, tr");
  const lines: string[] = [];
  for (const blk of Array.from(blocks)) {
    const tagLower = blk.tagName.toLowerCase();
    if (tagLower === "tr") {
      const cells = Array.from(blk.children)
        .filter((child) => {
          const childTag = child.tagName.toLowerCase();
          return childTag === "td" || childTag === "th";
        })
        .map((cell) => (cell.textContent ?? "").replace(/\s+/g, " ").trim());
      if (cells.some((val) => val.length > 0)) {
        lines.push(cells.join(" | ").trim());
      }
      continue;
    }
    if (blk.closest("tr")) continue;
    if (tagLower === "blockquote" && blk.querySelector("p, h1, h2, h3, h4, h5, h6, li, tr")) continue;
    const text = (blk.textContent ?? "").replace(/\s+/g, " ").trim();
    if (text) lines.push(text);
  }
  if (lines.length === 0) {
    const fallback = (doc.body.textContent ?? "").trim();
    if (fallback) lines.push(...fallback.split(/\r?\n/).map((seg) => seg.trim()).filter(Boolean));
  }
  return lines;
}

function stripHtmlTagsCollapseWs(fragment: string): string {
  return fragment
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/\s+/g, " ")
    .trim();
}

function extractLinesFromHtmlIsomorphic(safeHtml: string): string[] {
  const lines: string[] = [];
  const tokenRegex = /<tr\b[^>]*>([\s\S]*?)<\/tr>|<(blockquote)\b[^>]*>([\s\S]*?)<\/\2>|<(p|h[1-6]|li)\b[^>]*>([\s\S]*?)<\/\4>/gi;
  for (const match of safeHtml.matchAll(tokenRegex)) {
    if (match[1] !== undefined) {
      const cells = Array.from(match[1].matchAll(/<(?:td|th)\b[^>]*>([\s\S]*?)<\/(?:td|th)>/gi)).map((cellMatch) =>
        stripHtmlTagsCollapseWs(cellMatch[1] ?? "")
      );
      if (cells.some((val) => val.length > 0)) lines.push(cells.join(" | ").trim());
      continue;
    }
    if (match[2] !== undefined) {
      const bqInner = match[3] ?? "";
      if (/<(?:p|h[1-6]|li|tr)\b/i.test(bqInner)) {
        lines.push(...extractLinesFromHtmlIsomorphic(bqInner));
      } else {
        const bqText = stripHtmlTagsCollapseWs(bqInner);
        if (bqText) lines.push(bqText);
      }
      continue;
    }
    const blkText = stripHtmlTagsCollapseWs(match[5] ?? "");
    if (blkText) lines.push(blkText);
  }
  if (lines.length === 0) {
    const plain = stripHtmlTagsCollapseWs(safeHtml);
    if (plain) lines.push(plain);
  }
  return lines;
}

export function extractLinesFromSheets(sheets: readonly EtWorksheetData[]): string[] {
  const allSheetsMap = buildSheetsLookupMap(sheets);
  const lines: string[] = [];
  for (const sheet of sheets) {
    lines.push(`[${sheet.sheetName}]`);
    lines.push(...extractComparableRowsForSingleSheet(sheet, allSheetsMap));
  }
  return lines;
}

function extractComparableRowsForSingleSheet(
  sheet: EtWorksheetData,
  allSheetsMap: Record<string, Record<string, string>>
): string[] {
  const parsedCells: Array<{ row: number; col: number; coord: string; rawVal: string }> = [];
  for (const [coord, raw] of Object.entries(sheet.cells)) {
    const cleanVal = String(raw ?? "").trim();
    if (!cleanVal) continue;
    const pos = parsePreviewCellCoord(coord);
    if (pos) parsedCells.push({ row: pos.row, col: pos.col, coord, rawVal: cleanVal });
  }
  parsedCells.sort((left, right) => (left.row !== right.row ? left.row - right.row : left.col - right.col));

  const byRow = new Map<number, Array<{ col: number; text: string }>>();
  for (const cell of parsedCells) {
    const formatted = cell.rawVal.startsWith("=")
      ? `${cell.rawVal} => ${evaluatePreviewCellFormula(cell.coord, sheet.cells, allSheetsMap)}`
      : cell.rawVal;
    const rowArr = byRow.get(cell.row) ?? [];
    rowArr.push({ col: cell.col, text: formatted });
    byRow.set(cell.row, rowArr);
  }

  const rowLines: string[] = [];
  for (const [, rowItems] of byRow.entries()) {
    const maxCol = rowItems[rowItems.length - 1]?.col ?? 0;
    const denseCols = Array.from({ length: maxCol + 1 }, () => "");
    for (const item of rowItems) denseCols[item.col] = item.text;
    const joined = denseCols.join(" | ").replace(/(?:\s*\|\s*)+$/, "").trim();
    if (joined) rowLines.push(joined);
  }
  return rowLines;
}

function splitNonEmptyLines(rawText: string | undefined): string[] {
  if (!rawText) return [];
  return rawText
    .split(/\r?\n/)
    .map((seg) => seg.trim())
    .filter((seg) => seg.length > 0);
}

export function extractLinesFromSlides(slides: readonly WppSlideData[]): string[] {
  const lines: string[] = [];
  slides.forEach((slide, idx) => {
    const headParts = splitNonEmptyLines(slide.headline);
    lines.push(`[Slide ${idx + 1}] ${headParts[0] || ""}`.trim());
    lines.push(...headParts.slice(1));
    lines.push(...splitNonEmptyLines(slide.subtitle));
    for (const bullet of slide.bullets ?? []) {
      for (const bLine of splitNonEmptyLines(bullet)) lines.push(`- ${bLine}`);
    }
    appendSlideLayerAndCommentLines(lines, slide);
    for (const noteLine of splitNonEmptyLines(slide.speakerNotes)) {
      lines.push(`Notes: ${noteLine}`);
    }
  });
  return lines;
}

function appendSlideLayerAndCommentLines(lines: string[], slide: WppSlideData): void {
  for (const layer of slide.stageLayers ?? []) {
    lines.push(...splitNonEmptyLines(layer.textContent));
    for (const row of layer.tableMatrix ?? []) {
      const rowJoined = row.map((cell) => cell.trim()).join(" | ").trim();
      if (rowJoined) lines.push(rowJoined);
    }
  }
  for (const cmt of slide.comments ?? []) {
    const prefix = cmt.author ? `[Comment ${cmt.author}] ` : "[Comment] ";
    for (const cLine of splitNonEmptyLines(cmt.text)) {
      lines.push(`${prefix}${cLine}`);
    }
  }
}

function extractLinesFromPdfPages(pages: readonly ExtractedPdfPageData[]): string[] {
  const lines: string[] = [];
  for (const page of pages) {
    lines.push(`[Page ${page.pageNumber}] ${page.title || ""}`.trim());
    for (const para of page.paragraphs) {
      if (para.trim()) lines.push(para.trim());
    }
    for (const row of page.tableRows) {
      const joined = row.join(" | ").trim();
      if (joined) lines.push(joined);
    }
  }
  return lines;
}

function computeLineLevelDiff(oldLines: readonly string[], newLines: readonly string[]): LineDiffOp[] {
  const oldLen = oldLines.length;
  const newLen = newLines.length;
  const dp: Int32Array[] = Array.from({ length: oldLen + 1 }, () => new Int32Array(newLen + 1));
  for (let i = oldLen - 1; i >= 0; i--) {
    for (let j = newLen - 1; j >= 0; j--) {
      dp[i]![j] = oldLines[i] === newLines[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }
  const ops: LineDiffOp[] = [];
  let i = 0;
  let j = 0;
  while (i < oldLen && j < newLen) {
    if (oldLines[i] === newLines[j]) {
      ops.push({ kind: "same", text: oldLines[i]! });
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      ops.push({ kind: "del", text: oldLines[i]! });
      i++;
    } else {
      ops.push({ kind: "add", text: newLines[j]! });
      j++;
    }
  }
  while (i < oldLen) ops.push({ kind: "del", text: oldLines[i++]! });
  while (j < newLen) ops.push({ kind: "add", text: newLines[j++]! });
  return ops;
}

function renderLineDiffIntoStage(summaryBar: HTMLElement, stage: HTMLElement, ops: readonly LineDiffOp[]): void {
  stage.innerHTML = "";
  const added = ops.filter((op) => op.kind === "add").length;
  const removed = ops.filter((op) => op.kind === "del").length;
  summaryBar.textContent = t("docspace.r5.versionDiffSummaryFmt", { added, removed });
  if (added === 0 && removed === 0) {
    const sameHint = document.createElement("div");
    sameHint.className = "ds-section-empty-box";
    sameHint.textContent = t("docspace.r5.versionDiffIdentical");
    stage.appendChild(sameHint);
    return;
  }
  const list = document.createElement("div");
  list.className = "ds-diff-container ds-diff-view";
  for (const op of ops) {
    list.appendChild(buildDiffLineRow(op));
  }
  stage.appendChild(list);
}

function buildDiffLineRow(op: LineDiffOp): HTMLElement {
  const row = document.createElement("div");
  const prefix = op.kind === "add" ? "+ " : op.kind === "del" ? "- " : "  ";
  if (op.kind === "add") {
    row.className = "ds-diff-line ds-diff-add ds-diff-line-add";
  } else if (op.kind === "del") {
    row.className = "ds-diff-line ds-diff-del ds-diff-line-del";
  } else {
    row.className = "ds-diff-line ds-diff-line-ctx";
  }
  row.textContent = `${prefix}${op.text}`;
  return row;
}

function makeVerBtn(label: string, onClick: () => void): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "ds-btn ds-btn-ghost ds-btn-xs";
  btn.textContent = label;
  btn.addEventListener("click", onClick);
  return btn;
}
