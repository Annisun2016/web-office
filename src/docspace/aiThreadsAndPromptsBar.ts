import type { ChatMessage } from "../ai/ModelGateway";
import { getLocale, t } from "../i18n/core";
import { bindAsyncModalSubmit, createStandardModalShell, openSingleInputModal } from "./adminModals";
import type { DocSpaceApiClient } from "./apiClient";
import { openConfirmDangerModal } from "./fileDialogs";
import { notifyRequestError } from "./floatingProgress";

export interface AiThreadScope {
  fileId?: string;
  roomId?: string;
  folderId?: string;
}

export interface AiThreadDto {
  id: string;
  fileId?: string;
  roomId?: string;
  folderId?: string;
  title: string;
  messages: ChatMessage[];
}

interface AiPromptDto {
  id: string;
  title: string;
  promptText: string;
}

export interface AiThreadsBarController {
  wrap: HTMLElement;
  getCurrentThreadId: () => string;
  bumpEpoch: () => void;
  persistThread: (messages: ChatMessage[]) => void;
  setDisabled: (isDisabled: boolean) => void;
}

interface ThreadsInternalState {
  currentThreadId: string;
  cachedThreads: AiThreadDto[];
  isDisabled: boolean;
  epoch: number;
}

interface ThreadActionRefs {
  renameBtn: HTMLButtonElement | null;
  deleteBtn: HTMLButtonElement | null;
}

function promptBarText(i18nKey: string, zhFallback: string, enFallback: string): string {
  const translated = t(i18nKey);
  if (translated && translated !== i18nKey) return translated;
  return getLocale() === "en-US" ? enFallback : zhFallback;
}

export function buildAiThreadsAndPromptsBars(
  api: DocSpaceApiClient,
  scope: AiThreadScope,
  onLoadThread: (thread: AiThreadDto | null) => void,
  onPickPrompt: (promptText: string) => void,
  initialThreadId = ""
): AiThreadsBarController {
  const wrap = document.createElement("div");
  wrap.className = "ds-admin-stack";
  wrap.style.gap = "6px";
  const state: ThreadsInternalState = { currentThreadId: initialThreadId, cachedThreads: [], isDisabled: false, epoch: 0 };
  const selectEl = document.createElement("select");
  selectEl.className = "ds-select";
  selectEl.style.cssText = "flex:1;min-width:0;";
  const actionRefs: ThreadActionRefs = { renameBtn: null, deleteBtn: null };

  const syncThreadActionButtonsVisibility = (): void => {
    const show = state.currentThreadId ? "" : "none";
    if (actionRefs.renameBtn) actionRefs.renameBtn.style.display = show;
    if (actionRefs.deleteBtn) actionRefs.deleteBtn.style.display = show;
  };
  const reloadThreads = async (): Promise<void> => {
    const rawList = await api.request<AiThreadDto[]>("GET", buildThreadsListUrl(scope)).catch(() => []);
    state.cachedThreads = Array.isArray(rawList) ? rawList : [];
    if (state.currentThreadId && !state.cachedThreads.some((item) => item.id === state.currentThreadId)) {
      state.currentThreadId = "";
    }
    populateThreadOptions(selectEl, state.cachedThreads, state.currentThreadId);
    syncThreadActionButtonsVisibility();
  };
  const threadRow = buildThreadControlsRow(api, scope, selectEl, state, actionRefs, onLoadThread, reloadThreads, syncThreadActionButtonsVisibility);
  const promptRow = buildCustomPromptsRow(api, state, onPickPrompt);
  wrap.append(threadRow, promptRow);
  void reloadThreads();

  return createThreadsBarControllerHandle(wrap, selectEl, api, scope, state, reloadThreads);
}

function createThreadsBarControllerHandle(
  wrap: HTMLElement,
  selectEl: HTMLSelectElement,
  api: DocSpaceApiClient,
  scope: AiThreadScope,
  state: ThreadsInternalState,
  reloadThreads: () => Promise<void>
): AiThreadsBarController {
  return {
    wrap,
    getCurrentThreadId: () => state.currentThreadId,
    bumpEpoch: () => {
      state.epoch += 1;
    },
    persistThread: (messages: ChatMessage[]) => {
      const snapshot = messages.map((msgItem) => ({ ...msgItem }));
      void persistThreadToServer(api, scope, state, state.epoch, state.currentThreadId, snapshot, reloadThreads);
    },
    setDisabled: (isDisabled: boolean) => {
      state.isDisabled = isDisabled;
      selectEl.disabled = isDisabled;
      wrap.querySelectorAll<HTMLButtonElement>("button").forEach((btn) => {
        btn.disabled = isDisabled || btn.dataset.busy === "1";
      });
    }
  };
}

function buildThreadsListUrl(scope: AiThreadScope): string {
  const params = new URLSearchParams();
  const cleanFileId = (scope.fileId ?? "").trim();
  const cleanRoomId = (scope.roomId ?? "").trim();
  const cleanFolderId = (scope.folderId ?? "").trim();
  if (cleanFileId) params.set("fileId", cleanFileId);
  else if (cleanRoomId) params.set("roomId", cleanRoomId);
  else if (cleanFolderId) params.set("folderId", cleanFolderId);
  const qs = params.toString();
  return qs ? `/api/v1/ai/threads?${qs}` : "/api/v1/ai/threads";
}

function buildThreadControlsRow(
  api: DocSpaceApiClient,
  scope: AiThreadScope,
  selectEl: HTMLSelectElement,
  state: ThreadsInternalState,
  actionRefs: ThreadActionRefs,
  onLoadThread: (thread: AiThreadDto | null) => void,
  reloadThreads: () => Promise<void>,
  syncButtonsVisibility: () => void
): HTMLElement {
  const threadRow = document.createElement("div");
  threadRow.className = "ds-toolbar-group";
  threadRow.style.flexWrap = "nowrap";

  const renameBtn = makeSmallBtn(t("docspace.r5.renameThreadBtn"), "ds-btn-ghost", () => {
    promptRenameThread(api, scope, state, reloadThreads);
  });
  renameBtn.style.display = "none";
  actionRefs.renameBtn = renameBtn;

  const delBtn = makeSmallBtn(t("docspace.contextMenu.delete"), "ds-btn-ghost", () => {
    confirmAndDeleteThread(api, state, onLoadThread, reloadThreads);
  });
  delBtn.style.display = "none";
  actionRefs.deleteBtn = delBtn;

  const newBtn = makeSmallBtn(t("docspace.aiForms.newThreadBtn"), "ds-btn-secondary", () => {
    if (state.isDisabled) return;
    state.epoch += 1;
    state.currentThreadId = "";
    selectEl.value = "";
    syncButtonsVisibility();
    onLoadThread(null);
  });
  selectEl.addEventListener("change", () => {
    state.epoch += 1;
    state.currentThreadId = selectEl.value;
    syncButtonsVisibility();
    onLoadThread(state.cachedThreads.find((item) => item.id === state.currentThreadId) ?? null);
  });
  threadRow.append(selectEl, newBtn, renameBtn, delBtn);
  return threadRow;
}

function promptRenameThread(
  api: DocSpaceApiClient,
  scope: AiThreadScope,
  state: ThreadsInternalState,
  reloadThreads: () => Promise<void>
): void {
  const targetId = state.currentThreadId;
  if (!targetId || state.isDisabled) return;
  const current = state.cachedThreads.find((item) => item.id === targetId);
  if (!current) return;
  openSingleInputModal(
    t("docspace.r5.renameThreadTitle"),
    t("docspace.actions.colName"),
    current.title,
    "",
    async (nextTitle) => {
      const cleanTitle = nextTitle.trim();
      if (!cleanTitle) return;
      await api.request<AiThreadDto>("POST", "/api/v1/ai/threads", {
        id: current.id,
        fileId: current.fileId ?? scope.fileId ?? "",
        roomId: current.roomId ?? scope.roomId ?? "",
        folderId: current.folderId ?? scope.folderId ?? "",
        title: cleanTitle,
        messages: current.messages
      });
      current.title = cleanTitle;
      await reloadThreads();
    }
  );
}

function confirmAndDeleteThread(
  api: DocSpaceApiClient,
  state: ThreadsInternalState,
  onLoadThread: (thread: AiThreadDto | null) => void,
  reloadThreads: () => Promise<void>
): void {
  const targetId = state.currentThreadId;
  if (!targetId || state.isDisabled) return;
  const current = state.cachedThreads.find((item) => item.id === targetId);
  const threadName = current?.title || targetId.slice(0, 8);
  openConfirmDangerModal(
    t("docspace.contextMenu.delete"),
    t("docspace.actions.purgeConfirmDesc", { name: threadName }),
    t("docspace.contextMenu.delete"),
    async () => {
      await api.request("DELETE", `/api/v1/ai/threads/${encodeURIComponent(targetId)}`);
      if (state.currentThreadId === targetId) {
        state.epoch += 1;
        state.currentThreadId = "";
        onLoadThread(null);
      }
      await reloadThreads();
    }
  );
}

async function persistThreadToServer(
  api: DocSpaceApiClient,
  scope: AiThreadScope,
  state: ThreadsInternalState,
  capturedEpoch: number,
  capturedThreadId: string,
  messagesSnapshot: ChatMessage[],
  reloadThreads: () => Promise<void>
): Promise<void> {
  const existing = capturedThreadId ? state.cachedThreads.find((item) => item.id === capturedThreadId) : undefined;
  const existingTitle = existing?.title?.trim() ?? "";
  const firstUser = messagesSnapshot.find((msg) => msg.role === "user")?.content ?? t("docspace.aiForms.newThreadBtn");
  const resolvedTitle = existingTitle || firstUser.slice(0, 28);
  try {
    const saved = await api.request<AiThreadDto>("POST", "/api/v1/ai/threads", {
      id: capturedThreadId,
      fileId: scope.fileId ?? "",
      roomId: scope.roomId ?? "",
      folderId: scope.folderId ?? "",
      title: resolvedTitle,
      messages: messagesSnapshot
    });
    if (state.epoch === capturedEpoch) {
      state.currentThreadId = saved.id;
    }
    await reloadThreads();
  } catch (err: unknown) {
    console.warn("persist AI thread failed:", err);
  }
}

function populateThreadOptions(selectEl: HTMLSelectElement, threads: readonly AiThreadDto[], activeId: string): void {
  selectEl.innerHTML = "";
  const blank = document.createElement("option");
  blank.value = "";
  blank.textContent = t("docspace.aiForms.currentNewThread");
  selectEl.appendChild(blank);
  for (const th of threads) {
    const opt = document.createElement("option");
    opt.value = th.id;
    opt.textContent = th.title;
    opt.selected = th.id === activeId;
    selectEl.appendChild(opt);
  }
}

function buildCustomPromptsRow(
  api: DocSpaceApiClient,
  state: ThreadsInternalState,
  onPickPrompt: (promptText: string) => void
): HTMLElement {
  const bar = document.createElement("div");
  bar.className = "ds-ai-presets";
  const reload = async (): Promise<void> => {
    bar.innerHTML = "";
    const rawPrompts = await api.request<AiPromptDto[]>("GET", "/api/v1/ai/prompts").catch(() => []);
    const prompts = Array.isArray(rawPrompts) ? rawPrompts : [];
    for (const promptItem of prompts) {
      bar.appendChild(buildPromptPillWithActions(api, promptItem, state, onPickPrompt, reload));
    }
    const addBtn = makeSmallBtn(t("docspace.aiForms.savePromptBtn"), "ds-btn-ghost", () => {
      openPromptTemplateModal(t("docspace.aiForms.savePromptBtn"), "", "", async (cleanTitle, cleanBody) => {
        await api.request("POST", "/api/v1/ai/prompts", { title: cleanTitle, promptText: cleanBody });
        await reload();
      });
    });
    addBtn.disabled = state.isDisabled;
    bar.appendChild(addBtn);
  };
  void reload();
  return bar;
}

function buildPromptPillWithActions(
  api: DocSpaceApiClient,
  promptItem: AiPromptDto,
  state: ThreadsInternalState,
  onPickPrompt: (promptText: string) => void,
  onReload: () => Promise<void>
): HTMLElement {
  const wrap = document.createElement("span");
  wrap.className = "ds-ai-prompt-chip";
  const runBtn = buildPillInnerButton(promptItem.title, state.isDisabled, "padding:0;", () => {
    if (!state.isDisabled) onPickPrompt(promptItem.promptText);
  });
  const editLabel = promptBarText("docspace.r9.editPromptTitle", "编辑提示词", "Edit Prompt");
  const editBtn = buildPillInnerButton("✎", state.isDisabled, "opacity:0.65;padding:0 3px;font-size:11px;", (ev) => {
    ev.stopPropagation();
    if (state.isDisabled) return;
    openPromptTemplateModal(editLabel, promptItem.title, promptItem.promptText, async (cleanTitle, cleanBody) => {
      await api.request("PATCH", `/api/v1/ai/prompts/${encodeURIComponent(promptItem.id)}`, {
        title: cleanTitle,
        promptText: cleanBody
      });
      await onReload();
    });
  });
  editBtn.title = editLabel;
  editBtn.setAttribute("aria-label", editLabel);
  editBtn.dataset.action = "edit-prompt";
  const delBtn = buildPillInnerButton("×", state.isDisabled, "opacity:0.55;padding:0 2px;font-weight:700;", (ev) => {
    ev.stopPropagation();
    if (state.isDisabled || delBtn.disabled || delBtn.dataset.busy === "1") return;
    delBtn.dataset.busy = "1";
    delBtn.disabled = true;
    void api
      .request("DELETE", `/api/v1/ai/prompts/${encodeURIComponent(promptItem.id)}`)
      .then(onReload)
      .catch(notifyRequestError)
      .finally(() => {
        delete delBtn.dataset.busy;
        if (delBtn.isConnected) delBtn.disabled = state.isDisabled;
      });
  });
  const delLabel = t("docspace.r10.deletePromptAria", { title: promptItem.title });
  delBtn.title = delLabel;
  delBtn.setAttribute("aria-label", delLabel);
  delBtn.dataset.action = "delete-prompt";
  wrap.append(runBtn, editBtn, delBtn);
  return wrap;
}

function buildPillInnerButton(
  text: string,
  isDisabled: boolean,
  extraStyle: string,
  onClick: (ev: MouseEvent) => void
): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.disabled = isDisabled;
  btn.style.cssText = `border:0;background:transparent;color:inherit;font:inherit;cursor:pointer;${extraStyle}`;
  btn.textContent = text;
  btn.addEventListener("click", onClick);
  return btn;
}

function openPromptTemplateModal(
  modalTitle: string,
  initialTitle: string,
  initialPromptText: string,
  onSave: (cleanTitle: string, cleanPromptText: string) => Promise<void>
): void {
  const { backdrop, modal } = createStandardModalShell(modalTitle, { widthPx: 480 });
  const titleWrap = document.createElement("label");
  titleWrap.className = "ds-field";
  const titleLabel = promptBarText("docspace.r9.promptTitleLabel", "提示词标题", "Prompt Title");
  const titlePlaceholder = promptBarText("docspace.r9.promptTitlePlaceholder", "输入简短提示词标题", "Enter short prompt title");
  const titleInput = Object.assign(document.createElement("input"), {
    type: "text",
    className: "ds-input",
    value: initialTitle,
    placeholder: titlePlaceholder
  });
  titleInput.dataset.field = "prompt-title";
  titleWrap.append(Object.assign(document.createElement("span"), { textContent: titleLabel }), titleInput);

  const bodyField = buildPromptTextareaField(initialPromptText);
  const errEl = Object.assign(document.createElement("div"), { className: "ds-auth-error" });
  const actions = buildPromptModalActions(backdrop);
  modal.append(titleWrap, bodyField.wrap, errEl, actions.row);
  bindAsyncModalSubmit({
    modal,
    backdrop,
    submitBtn: actions.confirmBtn,
    errEl,
    onSubmit: async () => {
      const cleanBody = bodyField.textarea.value.trim();
      const rawTitle = titleInput.value.trim();
      if (!rawTitle || !cleanBody) {
        errEl.textContent = t("docspace.r9.requiredFieldError");
        return false;
      }
      await onSave(rawTitle, cleanBody);
      return true;
    }
  });
}

function buildPromptTextareaField(initialValue: string): { wrap: HTMLElement; textarea: HTMLTextAreaElement } {
  const wrap = document.createElement("label");
  wrap.className = "ds-field";
  const span = Object.assign(document.createElement("span"), { textContent: t("docspace.aiForms.promptInputLabel") });
  const textarea = document.createElement("textarea");
  textarea.className = "ds-input";
  textarea.rows = 4;
  textarea.value = initialValue;
  textarea.dataset.field = "prompt-body";
  wrap.append(span, textarea);
  return { wrap, textarea };
}

function buildPromptModalActions(backdrop: HTMLElement): { row: HTMLElement; confirmBtn: HTMLButtonElement } {
  const row = document.createElement("div");
  row.className = "ds-modal-actions";
  const cancelBtn = Object.assign(document.createElement("button"), {
    type: "button" as const,
    className: "ds-btn ds-btn-ghost",
    textContent: t("docspace.actions.cancel")
  });
  cancelBtn.addEventListener("click", () => {
    if (backdrop.dataset.modalBusy !== "1") backdrop.remove();
  });
  const confirmBtn = Object.assign(document.createElement("button"), {
    type: "button" as const,
    className: "ds-btn ds-btn-primary",
    textContent: t("docspace.actions.confirm")
  });
  row.append(cancelBtn, confirmBtn);
  return { row, confirmBtn };
}

function makeSmallBtn(label: string, variant: string, onClick: () => void): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = `ds-btn ds-btn-xs ${variant}`;
  btn.textContent = label;
  btn.addEventListener("click", onClick);
  return btn;
}
