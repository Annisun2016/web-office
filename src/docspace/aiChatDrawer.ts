import type { ChatMessage } from "../ai/ModelGateway";
import { getLocale, t } from "../i18n/core";
import { openQuickAiGatewayModal } from "./aiAndMcpSettingsView";
import { type AiChatServerRespDto, requestAiChatStreamOrJson } from "./aiChatStreamClient";
import { renderMarkdownToFragment, renderMarkdownToWordHtml } from "./aiMarkdownRenderer";
import { buildAiThreadsAndPromptsBars } from "./aiThreadsAndPromptsBar";
import { DocSpaceApiError, type DocSpaceApiClient } from "./apiClient";
import { copyTextAndNotify } from "./clipboardFallback";
import { notifyRequestError, showDocSpaceToast } from "./floatingProgress";
import type { FileEntry, FolderListing } from "./types";

function drawerLocalText(i18nKey: string, zhFallback: string, enFallback: string): string {
  const translated = t(i18nKey);
  if (translated && translated !== i18nKey) return translated;
  return getLocale() === "en-US" ? enFallback : zhFallback;
}

const COMPOSER_MIN_HEIGHT_PX = 40;
const COMPOSER_MAX_HEIGHT_PX = 136;
export const MAX_AI_SINGLE_PROMPT_CHARS = 8000;
export const MAX_AI_CONTEXT_BUDGET_CHARS = 24000;

export type AiTurnAbortReason = "user_stop" | "switch_thread" | "dispose";

interface ActiveTurnAbortState {
  ctrl: AbortController | null;
  turnEpoch: number;
  abortReason: AiTurnAbortReason | null;
}

export function clampAiSinglePrompt(rawPrompt: string): { text: string; wasTrimmed: boolean } {
  const cleanText = rawPrompt.trim();
  if (cleanText.length <= MAX_AI_SINGLE_PROMPT_CHARS) {
    return { text: cleanText, wasTrimmed: false };
  }
  return { text: cleanText.slice(0, MAX_AI_SINGLE_PROMPT_CHARS), wasTrimmed: true };
}

export function buildBudgetedAiChatMessages(
  systemContextText: string,
  history: readonly ChatMessage[],
  budgetChars = MAX_AI_CONTEXT_BUDGET_CHARS
): { messages: ChatMessage[]; trimmedCount: number } {
  const sysMsg: ChatMessage = { role: "system", content: systemContextText };
  if (history.length === 0) {
    return { messages: [sysMsg], trimmedCount: 0 };
  }
  const safeBudget = Math.max(1000, budgetChars);
  const keptReversed: ChatMessage[] = [];
  let usedChars = 0;
  for (let i = history.length - 1; i >= 0; i -= 1) {
    const item = history[i]!;
    const itemLen = item.content.length;
    if (keptReversed.length > 0 && usedChars + itemLen > safeBudget) {
      break;
    }
    keptReversed.push(item);
    usedChars += itemLen;
  }
  keptReversed.reverse();
  return {
    messages: [sysMsg, ...keptReversed],
    trimmedCount: history.length - keptReversed.length
  };
}

export interface AiChatContextInfo {
  contextTitle: string;
  targetSaveFolderId: string;
  systemContextText: string;
  fileId?: string;
  roomId?: string;
  folderId?: string;
  initialPrompt?: string;
  canManagePortal?: boolean;
  onOpenSavedFile?: (file: FileEntry) => void;
}

interface DrawerRestoreSnapshot {
  history: ChatMessage[];
  scrollTop: number;
  draftText: string;
  threadId: string;
  isExpanded: boolean;
}

interface ActiveDrawerSession {
  drawer: HTMLElement;
  api: DocSpaceApiClient;
  ctxInfo: AiChatContextInfo;
  history: ChatMessage[];
  msgList: HTMLElement;
  readDraftText: () => string;
  readThreadId: () => string;
  onSavedDocument: () => void;
  canManagePortal: boolean;
  disposeAndClose: () => void;
}

let activeDrawerSession: ActiveDrawerSession | null = null;

export function isWorkspaceAiChatDrawerOpen(): boolean {
  return Boolean(activeDrawerSession && activeDrawerSession.drawer.isConnected);
}

export function refreshActiveAiChatDrawerForLocale(nextContext?: Partial<AiChatContextInfo>): void {
  if (!activeDrawerSession || !activeDrawerSession.drawer.isConnected) return;
  const current = activeDrawerSession;
  const snapshot: DrawerRestoreSnapshot = {
    history: [...current.history],
    scrollTop: current.msgList.scrollTop,
    draftText: current.readDraftText(),
    threadId: current.readThreadId(),
    isExpanded: current.drawer.classList.contains("is-expanded")
  };
  const updatedCtx: AiChatContextInfo = {
    ...current.ctxInfo,
    ...nextContext,
    initialPrompt: ""
  };
  mountAiChatDrawerInternal(current.api, updatedCtx, current.onSavedDocument, current.canManagePortal, snapshot);
}

function isOnlineEditorCanvasVisible(): boolean {
  if (typeof document === "undefined") return false;
  const dsShell = document.getElementById("ds-root-shell");
  if (dsShell && dsShell.style.display !== "none") return false;
  if (document.body.dataset.dsEditorSession === "true") return true;
  return Boolean(document.getElementById("wo-writer-active-page") || document.querySelector("#wo-app-root .wo-workspace-main"));
}

export function closeWorkspaceAiChatDrawer(): boolean {
  if (activeDrawerSession) {
    const current = activeDrawerSession;
    activeDrawerSession = null;
    current.disposeAndClose();
    return true;
  }
  const orphan = document.getElementById("ds-ai-chat-drawer");
  if (orphan) {
    orphan.remove();
    return true;
  }
  return false;
}

export function openAiChatDrawer(
  api: DocSpaceApiClient,
  ctxInfo: AiChatContextInfo,
  onSavedDocument: () => void,
  canManagePortal?: boolean
): void {
  mountAiChatDrawerInternal(api, ctxInfo, onSavedDocument, canManagePortal);
}

function mountAiChatDrawerInternal(
  api: DocSpaceApiClient,
  ctxInfo: AiChatContextInfo,
  onSavedDocument: () => void,
  canManagePortal?: boolean,
  restoreSnapshot?: DrawerRestoreSnapshot
): void {
  closeWorkspaceAiChatDrawer();
  const allowManagePortal = canManagePortal ?? Boolean(ctxInfo.canManagePortal);
  const effectiveCtx: AiChatContextInfo = { ...ctxInfo, canManagePortal: allowManagePortal };
  const drawer = Object.assign(document.createElement("aside"), {
    id: "ds-ai-chat-drawer",
    className: `ds-ai-drawer${restoreSnapshot?.isExpanded ? " is-expanded" : ""}`
  });
  const history: ChatMessage[] = [];
  const activeAbort: ActiveTurnAbortState = { ctrl: null, turnEpoch: 0, abortReason: null };
  const msgList = Object.assign(document.createElement("div"), { className: "ds-ai-messages" });
  bindAiCodeCopyDelegation(msgList);
  const sendIfIdle = (text: string): void => {
    if (!activeAbort.ctrl) void sendPrompt(text);
  };
  const presets = buildPresetChips(sendIfIdle);
  const composer = buildAiComposer((text) => void sendPrompt(text), () => stopActiveTurnByUser(activeAbort));
  let setGenerating: (flag: boolean) => void = () => undefined;
  const threadsCtrl = buildAiThreadsAndPromptsBars(
    api,
    { fileId: effectiveCtx.fileId, roomId: effectiveCtx.roomId, folderId: effectiveCtx.folderId },
    (thread) => {
      abortActiveTurnWithReason(activeAbort, "switch_thread");
      setGenerating(false);
      applyLoadedThread(thread, activeAbort, history, msgList, api, effectiveCtx, onSavedDocument, sendPrompt);
    },
    (promptText) => applyPromptChipIntoComposer(composer, promptText),
    restoreSnapshot?.threadId ?? ""
  );
  setGenerating = createGeneratingToggler(composer, threadsCtrl, presets);
  const sendPrompt = createPromptSender(api, effectiveCtx, history, activeAbort, msgList, composer, setGenerating, onSavedDocument, threadsCtrl);
  hydrateInitialOrRestoredMessages(restoreSnapshot, activeAbort, history, msgList, api, effectiveCtx, onSavedDocument, sendPrompt, sendIfIdle);
  bindDrawerLifecycle({
    drawer, api, ctxInfo: effectiveCtx, history, msgList, activeAbort,
    readDraftText: () => composer.readInput(),
    readThreadId: () => threadsCtrl.getCurrentThreadId(),
    onSavedDocument, canManagePortal: allowManagePortal
  });
  mountAiDrawerDom(drawer, api, effectiveCtx, allowManagePortal, threadsCtrl.wrap, presets, msgList, composer, restoreSnapshot);
}

function stopActiveTurnByUser(activeAbort: ActiveTurnAbortState): void {
  if (!activeAbort.ctrl) return;
  activeAbort.abortReason = "user_stop";
  activeAbort.ctrl.abort();
}

function abortActiveTurnWithReason(activeAbort: ActiveTurnAbortState, reason: AiTurnAbortReason): void {
  activeAbort.turnEpoch += 1;
  if (!activeAbort.ctrl) return;
  activeAbort.abortReason = reason;
  activeAbort.ctrl.abort();
  activeAbort.ctrl = null;
}

function hydrateInitialOrRestoredMessages(
  restoreSnapshot: DrawerRestoreSnapshot | undefined,
  activeAbort: ActiveTurnAbortState,
  history: ChatMessage[],
  msgList: HTMLElement,
  api: DocSpaceApiClient,
  effectiveCtx: AiChatContextInfo,
  onSavedDocument: () => void,
  sendPrompt: (text: string) => Promise<void>,
  sendIfIdle: (text: string) => void
): void {
  if (restoreSnapshot && restoreSnapshot.history.length > 0) {
    applyLoadedThread({ messages: restoreSnapshot.history }, activeAbort, history, msgList, api, effectiveCtx, onSavedDocument, sendPrompt);
    return;
  }
  renderAiEmptyGuide(msgList, effectiveCtx.contextTitle, sendIfIdle);
}

function applyPromptChipIntoComposer(composer: AiComposerHandle, promptText: string): void {
  const cleanPrompt = promptText.trim();
  if (!cleanPrompt) return;
  const existing = composer.readInput();
  if (!existing.trim() || existing.trim() === cleanPrompt) {
    composer.focusInput(cleanPrompt);
    return;
  }
  composer.focusInput(`${existing.replace(/\s+$/, "")}\n${cleanPrompt}`);
}

function createPromptSender(
  api: DocSpaceApiClient,
  ctxInfo: AiChatContextInfo,
  history: ChatMessage[],
  activeAbort: ActiveTurnAbortState,
  msgList: HTMLElement,
  composer: AiComposerHandle,
  setGenerating: (flag: boolean) => void,
  onSavedDocument: () => void,
  threadsCtrl: { persistThread: (msgs: ChatMessage[]) => void }
): (userText: string) => Promise<void> {
  const sendNow = (userText: string): Promise<void> => {
    composer.clearInput();
    return dispatchAiChatTurn({
      api,
      ctxInfo,
      history,
      activeAbort,
      msgList,
      setGenerating,
      userText,
      onSavedDocument,
      onPersistThread: () => threadsCtrl.persistThread(history),
      onRestoreAbortedInput: (draft) => composer.focusInput(draft),
      onRestoreEmptyGuide: () =>
        renderAiEmptyGuide(msgList, ctxInfo.contextTitle, (sample) => {
          if (!activeAbort.ctrl) void sendNow(sample);
        })
    });
  };
  return sendNow;
}

function mountAiDrawerDom(
  drawer: HTMLElement,
  api: DocSpaceApiClient,
  ctxInfo: AiChatContextInfo,
  allowManagePortal: boolean,
  threadsWrap: HTMLElement,
  presets: HTMLElement,
  msgList: HTMLElement,
  composer: AiComposerHandle,
  restoreSnapshot?: DrawerRestoreSnapshot
): void {
  const openCfgCb = allowManagePortal ? () => openQuickAiGatewayModal(api) : undefined;
  const header = buildAiDrawerHeader(drawer, openCfgCb, () => void closeWorkspaceAiChatDrawer());
  drawer.append(header, buildDrawerContextStatus(ctxInfo.contextTitle), threadsWrap, buildActiveMcpBadgesBar(api, ctxInfo.roomId), presets, msgList, composer.wrap);
  document.body.appendChild(drawer);
  if (restoreSnapshot) {
    if (restoreSnapshot.draftText) composer.setDraft(restoreSnapshot.draftText);
    msgList.scrollTop = restoreSnapshot.scrollTop;
    queueMicrotask(() => {
      msgList.scrollTop = restoreSnapshot.scrollTop;
    });
    return;
  }
  const prefill = ctxInfo.initialPrompt === t("docspace.aiForms.presetSummarize") ? "" : (ctxInfo.initialPrompt ?? "");
  composer.focusInput(prefill);
}

function createGeneratingToggler(
  composer: AiComposerHandle,
  threadsCtrl: { setDisabled: (flag: boolean) => void },
  presets: HTMLElement
): (isGenerating: boolean) => void {
  return (isGenerating: boolean): void => {
    composer.setGenerating(isGenerating);
    threadsCtrl.setDisabled(isGenerating);
    presets.querySelectorAll<HTMLButtonElement>("button").forEach((btn) => {
      btn.disabled = isGenerating;
    });
  };
}

interface DrawerLifecycleSpec {
  drawer: HTMLElement;
  api: DocSpaceApiClient;
  ctxInfo: AiChatContextInfo;
  history: ChatMessage[];
  msgList: HTMLElement;
  activeAbort: ActiveTurnAbortState;
  readDraftText: () => string;
  readThreadId: () => string;
  onSavedDocument: () => void;
  canManagePortal: boolean;
}

function bindDrawerLifecycle(spec: DrawerLifecycleSpec): void {
  const onDocKeyDown = (ev: KeyboardEvent): void => {
    if (ev.key !== "Escape") return;
    if (document.querySelector(".ds-modal-backdrop")) return;
    ev.stopPropagation();
    closeWorkspaceAiChatDrawer();
  };
  document.addEventListener("keydown", onDocKeyDown);
  activeDrawerSession = {
    drawer: spec.drawer,
    api: spec.api,
    ctxInfo: spec.ctxInfo,
    history: spec.history,
    msgList: spec.msgList,
    readDraftText: spec.readDraftText,
    readThreadId: spec.readThreadId,
    onSavedDocument: spec.onSavedDocument,
    canManagePortal: spec.canManagePortal,
    disposeAndClose: () => {
      document.removeEventListener("keydown", onDocKeyDown);
      abortActiveTurnWithReason(spec.activeAbort, "dispose");
      spec.drawer.remove();
    }
  };
}

function buildDrawerContextStatus(contextTitle: string): HTMLElement {
  const statusEl = document.createElement("div");
  statusEl.className = "ds-acl-sub";
  statusEl.textContent = t("docspace.aiForms.contextHint", { title: contextTitle });
  return statusEl;
}

function renderAiEmptyGuide(
  msgList: HTMLElement,
  contextTitle: string,
  onPickSuggestion: (promptText: string) => void
): void {
  msgList.innerHTML = "";
  const card = document.createElement("div");
  card.className = "ds-ai-empty-guide";
  const badge = document.createElement("span");
  badge.className = "ds-ai-kb-pill";
  badge.textContent = t("docspace.aiForms.contextHint", { title: contextTitle || t("docspace.sections.overview") });
  const heading = document.createElement("h4");
  heading.textContent = t("docspace.aiForms.chatPanelTitle");
  const desc = document.createElement("p");
  desc.className = "ds-acl-sub";
  desc.textContent = t("docspace.overview.appAiDesc");
  const starters = buildEmptyStarterList(onPickSuggestion);
  card.append(badge, heading, desc, starters);
  msgList.appendChild(card);
}

function buildEmptyStarterList(onPickSuggestion: (promptText: string) => void): HTMLElement {
  const list = document.createElement("div");
  list.className = "ds-ai-empty-starters";
  const prompts = [
    t("docspace.aiForms.presetSummarize"),
    t("docspace.aiForms.presetActionItems"),
    t("docspace.aiForms.presetPolish")
  ];
  for (const itemText of prompts) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "ds-ai-starter-btn";
    btn.textContent = `✦ ${itemText}`;
    btn.addEventListener("click", () => onPickSuggestion(itemText));
    list.appendChild(btn);
  }
  return list;
}

interface AiSaveDocxMeta {
  targetFolderId: string;
  roomId?: string;
  folderId?: string;
  contextTitle: string;
  promptText: string;
  onOpenSavedFile?: (file: FileEntry) => void;
}

function applyLoadedThread(
  thread: { messages: ChatMessage[] } | null,
  activeAbort: ActiveTurnAbortState,
  history: ChatMessage[],
  msgList: HTMLElement,
  api: DocSpaceApiClient,
  ctxInfo: AiChatContextInfo,
  onSavedDocument: () => void,
  onSendPrompt: (promptText: string) => Promise<void>
): void {
  abortActiveTurnWithReason(activeAbort, "switch_thread");
  history.length = 0;
  msgList.innerHTML = "";
  const validMessages = (thread?.messages ?? []).filter((msg) => msg.role === "user" || msg.role === "assistant");
  if (validMessages.length === 0) {
    renderAiEmptyGuide(msgList, ctxInfo.contextTitle, (sample) => void onSendPrompt(sample));
    return;
  }
  let lastPrompt = "";
  for (const msg of validMessages) {
    if (msg.role === "user") lastPrompt = msg.content;
    history.push(msg);
    const meta: AiSaveDocxMeta = {
      targetFolderId: ctxInfo.targetSaveFolderId,
      roomId: ctxInfo.roomId,
      folderId: ctxInfo.folderId,
      contextTitle: ctxInfo.contextTitle,
      promptText: lastPrompt,
      onOpenSavedFile: ctxInfo.onOpenSavedFile
    };
    msgList.appendChild(buildMessageBubble(msg.role as "user" | "assistant", msg.content, api, meta, onSavedDocument));
  }
}

interface TurnDispatchContext {
  api: DocSpaceApiClient;
  ctxInfo: AiChatContextInfo;
  history: ChatMessage[];
  activeAbort: ActiveTurnAbortState;
  msgList: HTMLElement;
  setGenerating: (flag: boolean) => void;
  userText: string;
  onSavedDocument: () => void;
  onPersistThread: () => void;
  onRestoreAbortedInput?: (draft: string) => void;
  onRestoreEmptyGuide?: () => void;
}

async function dispatchAiChatTurn(turn: TurnDispatchContext): Promise<void> {
  const clamped = clampAiSinglePrompt(turn.userText);
  if (!clamped.text || turn.activeAbort.ctrl) return;
  if (clamped.wasTrimmed) {
    showDocSpaceToast(t("docspace.r14.aiPromptTrimmedToast", { max: MAX_AI_SINGLE_PROMPT_CHARS }), false);
  }
  turn.msgList.querySelector(".ds-ai-empty-guide")?.remove();
  turn.history.push({ role: "user", content: clamped.text });
  const saveMeta: AiSaveDocxMeta = {
    targetFolderId: turn.ctxInfo.targetSaveFolderId,
    roomId: turn.ctxInfo.roomId,
    folderId: turn.ctxInfo.folderId,
    contextTitle: turn.ctxInfo.contextTitle,
    promptText: clamped.text,
    onOpenSavedFile: turn.ctxInfo.onOpenSavedFile
  };
  const userBubble = buildMessageBubble("user", clamped.text, turn.api, saveMeta, turn.onSavedDocument);
  turn.msgList.appendChild(userBubble);
  const streamBubble = buildStreamingAssistantBubble();
  turn.msgList.appendChild(streamBubble.bubble);
  turn.msgList.scrollTop = turn.msgList.scrollHeight;

  const abortCtrl = new AbortController();
  turn.activeAbort.turnEpoch += 1;
  const capturedEpoch = turn.activeAbort.turnEpoch;
  turn.activeAbort.abortReason = null;
  turn.activeAbort.ctrl = abortCtrl;
  turn.setGenerating(true);
  await executeStreamTurnRequest(turn, capturedEpoch, abortCtrl, userBubble, streamBubble, saveMeta);
}

function renderContextTrimmedNoticeIfNeeded(msgList: HTMLElement, trimmedCount: number, beforeEl: HTMLElement): void {
  msgList.querySelectorAll(".ds-ai-context-trim-notice").forEach((el) => el.remove());
  if (trimmedCount <= 0) return;
  const notice = Object.assign(document.createElement("div"), {
    className: "ds-acl-sub ds-ai-context-trim-notice",
    textContent: t("docspace.r14.aiContextTrimmedHint", { count: trimmedCount })
  });
  notice.dataset.contextTrimmed = String(trimmedCount);
  if (beforeEl.parentElement === msgList) {
    msgList.insertBefore(notice, beforeEl);
  } else {
    msgList.appendChild(notice);
  }
}

async function executeStreamTurnRequest(
  turn: TurnDispatchContext,
  capturedEpoch: number,
  abortCtrl: AbortController,
  userBubble: HTMLElement,
  streamBubble: { bubble: HTMLElement; updateContent: (md: string) => void },
  saveMeta: AiSaveDocxMeta
): Promise<void> {
  let streamedPartial = "";
  try {
    const budgeted = buildBudgetedAiChatMessages(turn.ctxInfo.systemContextText, turn.history);
    renderContextTrimmedNoticeIfNeeded(turn.msgList, budgeted.trimmedCount, userBubble);
    const resp = await requestAiChatStreamOrJson(
      turn.api,
      {
        fileId: turn.ctxInfo.fileId ?? "",
        roomId: turn.ctxInfo.roomId ?? "",
        folderId: turn.ctxInfo.folderId ?? "",
        messages: budgeted.messages
      },
      abortCtrl.signal,
      (partial) => {
        if (turn.activeAbort.turnEpoch !== capturedEpoch || abortCtrl.signal.aborted) return;
        streamedPartial = partial;
        streamBubble.updateContent(partial);
        turn.msgList.scrollTop = turn.msgList.scrollHeight;
      }
    );
    if (turn.activeAbort.turnEpoch !== capturedEpoch) return;
    finalizeAssistantSuccess(turn, streamBubble, resp, saveMeta);
  } catch (err: unknown) {
    handleTurnFailureOrAbort(turn, capturedEpoch, userBubble, streamBubble, streamedPartial, saveMeta, err);
  } finally {
    if (turn.activeAbort.ctrl === abortCtrl) {
      turn.activeAbort.ctrl = null;
      turn.activeAbort.abortReason = null;
      turn.setGenerating(false);
      turn.msgList.scrollTop = turn.msgList.scrollHeight;
    }
  }
}

function finalizeAssistantSuccess(
  turn: TurnDispatchContext,
  streamBubble: { bubble: HTMLElement; updateContent: (md: string) => void },
  resp: AiChatServerRespDto,
  saveMeta: AiSaveDocxMeta
): void {
  turn.history.push({ role: "assistant", content: resp.reply });
  streamBubble.updateContent(resp.reply);
  appendAssistantActionButtons(streamBubble.bubble, resp.reply, turn.api, saveMeta, turn.onSavedDocument);
  appendAiMetaBadges(streamBubble.bubble, resp);
  turn.onPersistThread();
}

function handleTurnFailureOrAbort(
  turn: TurnDispatchContext,
  capturedEpoch: number,
  userBubble: HTMLElement,
  streamBubble: { bubble: HTMLElement; updateContent: (md: string) => void },
  streamedPartial: string,
  saveMeta: AiSaveDocxMeta,
  err: unknown
): void {
  const isAbort = (err instanceof DOMException || err instanceof Error) && err.name === "AbortError";
  if (isAbort) {
    if (turn.activeAbort.abortReason !== "user_stop" || turn.activeAbort.turnEpoch !== capturedEpoch) {
      return;
    }
    applyUserStopResolution(turn, userBubble, streamBubble, streamedPartial, saveMeta);
    return;
  }
  if (turn.activeAbort.turnEpoch !== capturedEpoch) return;
  streamBubble.bubble.remove();
  turn.history.pop();
  const msg = err instanceof Error ? err.message : t("docspace.aiForms.aiErrorFallback");
  const openCfg = turn.ctxInfo.canManagePortal ? () => openQuickAiGatewayModal(turn.api) : undefined;
  const errBubble = buildAiErrorBubble(
    msg,
    () => {
      if (turn.activeAbort.ctrl) return;
      userBubble.remove();
      errBubble.remove();
      void dispatchAiChatTurn({ ...turn, userText: saveMeta.promptText });
    },
    openCfg
  );
  turn.msgList.appendChild(errBubble);
}

function applyUserStopResolution(
  turn: TurnDispatchContext,
  userBubble: HTMLElement,
  streamBubble: { bubble: HTMLElement; updateContent: (md: string) => void },
  streamedPartial: string,
  saveMeta: AiSaveDocxMeta
): void {
  if (streamedPartial.trim()) {
    const stoppedText = `${streamedPartial}${t("docspace.aiForms.stoppedSuffix")}`;
    turn.history.push({ role: "assistant", content: stoppedText });
    streamBubble.updateContent(stoppedText);
    appendAssistantActionButtons(streamBubble.bubble, stoppedText, turn.api, saveMeta, turn.onSavedDocument);
    turn.onPersistThread();
    return;
  }
  userBubble.remove();
  streamBubble.bubble.remove();
  turn.history.pop();
  turn.onRestoreAbortedInput?.(saveMeta.promptText);
  if (turn.history.length === 0 && turn.msgList.children.length === 0) {
    turn.onRestoreEmptyGuide?.();
  }
}

function bindAiCodeCopyDelegation(msgList: HTMLElement): void {
  msgList.addEventListener("click", (ev: MouseEvent) => {
    const rawTarget = ev.target as { closest?: <T extends Element>(selector: string) => T | null } | null;
    const copyBtn = typeof rawTarget?.closest === "function"
      ? rawTarget.closest<HTMLButtonElement>("[data-ai-copy-code='1']")
      : null;
    if (!copyBtn) return;
    const codeWrap = copyBtn.closest<HTMLElement>(".ds-ai-code-wrap");
    const codeEl = codeWrap?.querySelector<HTMLElement>("pre code") ?? codeWrap?.querySelector<HTMLElement>("pre");
    const codeText = codeEl?.textContent ?? "";
    void copyTextAndNotify(codeText, {
      fallbackSelectEl: codeEl,
      onCopied: () => {
        copyBtn.textContent = t("docspace.admin.copySuccess");
        window.setTimeout(() => {
          if (copyBtn.isConnected) copyBtn.textContent = t("docspace.r12.copyCodeBtn");
        }, 1800);
      }
    });
  });
}

function buildStreamingAssistantBubble(): { bubble: HTMLElement; updateContent: (markdown: string) => void } {
  const bubble = document.createElement("div");
  bubble.className = "ds-ai-bubble is-assistant";
  const body = document.createElement("div");
  body.className = "ds-ai-bubble-text";
  const thinkingRow = document.createElement("div");
  thinkingRow.className = "ds-ai-thinking-row";
  const dots = document.createElement("span");
  dots.className = "ds-ai-thinking-dots";
  dots.append(document.createElement("i"), document.createElement("i"), document.createElement("i"));
  const hint = document.createElement("span");
  hint.textContent = t("docspace.aiForms.thinkingBubbleHint");
  thinkingRow.append(dots, hint);
  body.appendChild(thinkingRow);
  bubble.appendChild(body);
  return {
    bubble,
    updateContent: (markdown: string) => {
      body.innerHTML = "";
      body.appendChild(renderMarkdownToFragment(markdown));
    }
  };
}

function appendAiMetaBadges(bubble: HTMLElement, resp: AiChatServerRespDto): void {
  if (resp.usedDocCount > 0) {
    const badge = document.createElement("div");
    badge.className = "ds-ai-kb-pill";
    badge.textContent = `${t("docspace.aiForms.kbUsedBadge", { count: resp.usedDocCount })} · ${resp.usedDocTitles.join(" · ")}`;
    bubble.prepend(badge);
  }
  if (!resp.toolCallsTrace || resp.toolCallsTrace.length === 0) return;
  const details = document.createElement("details");
  details.className = "ds-acl-sub";
  const summary = document.createElement("summary");
  summary.textContent = t("docspace.aiForms.mcpTraceTitle", { count: resp.toolCallsTrace.length });
  details.appendChild(summary);
  for (const item of resp.toolCallsTrace) {
    const row = document.createElement("div");
    row.textContent = `[${item.serverName}] ${item.toolName}(${item.arguments || "{}"}) => ${item.resultPreview}`;
    details.appendChild(row);
  }
  bubble.prepend(details);
}

interface McpBadgeServerDto {
  id?: string;
  name: string;
  isEnabled: boolean;
}

function filterRoomScopedMcpServers(
  servers: readonly McpBadgeServerDto[],
  enabledMcpIds: readonly string[] | undefined
): McpBadgeServerDto[] {
  const active = servers.filter((item) => item.isEnabled);
  if (!enabledMcpIds || enabledMcpIds.length === 0) return active;
  if (enabledMcpIds.includes("__none__")) return [];
  const allowedSet = new Set(enabledMcpIds);
  return active.filter((srv) => Boolean(srv.id && allowedSet.has(srv.id)));
}

function buildActiveMcpBadgesBar(api: DocSpaceApiClient, roomId?: string): HTMLElement {
  const mcpBar = document.createElement("div");
  mcpBar.className = "ds-ai-presets";
  mcpBar.style.display = "none";
  const cleanRoomId = (roomId ?? "").trim();
  const agentCfgPromise = cleanRoomId
    ? api.request<{ enabledMcpIds?: string[] }>("GET", `/api/v1/rooms/${encodeURIComponent(cleanRoomId)}/agent-config`).catch(() => null)
    : Promise.resolve(null);
  void Promise.all([api.request<McpBadgeServerDto[]>("GET", "/api/v1/mcp/servers"), agentCfgPromise])
    .then(([servers, agentCfg]) => {
      const safeServers = Array.isArray(servers) ? servers : [];
      const enabled = filterRoomScopedMcpServers(safeServers, agentCfg?.enabledMcpIds);
      if (enabled.length === 0) return;
      mcpBar.style.display = "flex";
      for (const srv of enabled) {
        mcpBar.appendChild(Object.assign(document.createElement("span"), { className: "ds-pin-badge", textContent: `MCP: ${srv.name}` }));
      }
    })
    .catch((err: unknown) => {
      console.warn("load MCP servers failed:", err);
    });
  return mcpBar;
}

function buildAiDrawerHeader(drawer: HTMLElement, onOpenConfig: (() => void) | undefined, onClose: () => void): HTMLElement {
  const hdr = document.createElement("div");
  hdr.className = "ds-ai-drawer-header";
  const title = document.createElement("strong");
  title.textContent = t("docspace.aiForms.chatPanelTitle");
  const btns = document.createElement("div");
  btns.className = "ds-toolbar-group";
  if (onOpenConfig) {
    const cfgBtn = document.createElement("button");
    cfgBtn.type = "button";
    cfgBtn.className = "ds-btn ds-btn-ghost";
    cfgBtn.textContent = t("docspace.aiForms.modelConfigBtn");
    cfgBtn.addEventListener("click", onOpenConfig);
    btns.appendChild(cfgBtn);
  }
  const expandBtn = document.createElement("button");
  expandBtn.type = "button";
  expandBtn.className = "ds-btn ds-btn-ghost";
  expandBtn.textContent = t("docspace.aiForms.toggleFullscreen");
  expandBtn.addEventListener("click", () => drawer.classList.toggle("is-expanded"));
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "ds-btn ds-btn-ghost";
  const closeLabel = t("docspace.r10.closeAiDrawerAria");
  closeBtn.title = closeLabel;
  closeBtn.setAttribute("aria-label", closeLabel);
  closeBtn.textContent = "×";
  closeBtn.addEventListener("click", onClose);
  btns.append(expandBtn, closeBtn);
  hdr.append(title, btns);
  return hdr;
}

function buildAiErrorBubble(text: string, onRetry: () => void, onOpenConfig?: () => void): HTMLElement {
  const bubble = document.createElement("div");
  bubble.className = "ds-ai-bubble is-error";
  const body = document.createElement("div");
  body.className = "ds-ai-bubble-text";
  body.textContent = text;
  const actions = document.createElement("div");
  actions.className = "ds-toolbar-group";
  const retryBtn = document.createElement("button");
  retryBtn.type = "button";
  retryBtn.className = "ds-btn ds-btn-secondary";
  retryBtn.textContent = t("docspace.aiForms.retrySendBtn");
  retryBtn.addEventListener("click", onRetry);
  actions.appendChild(retryBtn);
  if (onOpenConfig) {
    const cfgBtn = document.createElement("button");
    cfgBtn.type = "button";
    cfgBtn.className = "ds-btn ds-btn-primary";
    cfgBtn.textContent = t("docspace.aiForms.modelConfigBtn");
    cfgBtn.addEventListener("click", onOpenConfig);
    actions.appendChild(cfgBtn);
  }
  bubble.append(body, actions);
  return bubble;
}

function buildPresetChips(onSelect: (promptText: string) => void): HTMLElement {
  const bar = document.createElement("div");
  bar.className = "ds-ai-presets";
  const keys = ["presetSummarize", "presetActionItems", "presetPolish"] as const;
  for (const key of keys) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "ds-ai-prompt-chip";
    const text = t(`docspace.aiForms.${key}`);
    chip.textContent = text;
    chip.addEventListener("click", () => onSelect(text));
    bar.appendChild(chip);
  }
  return bar;
}

function buildMessageBubble(
  role: "user" | "assistant",
  text: string,
  api: DocSpaceApiClient,
  saveMeta: AiSaveDocxMeta,
  onSavedDocument: () => void
): HTMLElement {
  const bubble = document.createElement("div");
  bubble.className = `ds-ai-bubble is-${role}`;
  const body = document.createElement("div");
  body.className = "ds-ai-bubble-text";
  if (role === "assistant") {
    body.appendChild(renderMarkdownToFragment(text));
  } else {
    body.textContent = text;
  }
  bubble.appendChild(body);
  if (role === "assistant") {
    appendAssistantActionButtons(bubble, text, api, saveMeta, onSavedDocument);
  }
  return bubble;
}

function appendAssistantActionButtons(
  bubble: HTMLElement,
  text: string,
  api: DocSpaceApiClient,
  saveMeta: AiSaveDocxMeta,
  onSavedDocument: () => void
): void {
  const actions = document.createElement("div");
  actions.className = "ds-toolbar-group";
  const copyBtn = document.createElement("button");
  copyBtn.type = "button";
  copyBtn.className = "ds-btn ds-btn-ghost";
  copyBtn.textContent = t("docspace.admin.copyBtn");
  copyBtn.addEventListener("click", () => {
    const bubbleBody = bubble.querySelector<HTMLElement>(".ds-ai-bubble-text");
    void copyTextAndNotify(text, {
      fallbackSelectEl: bubbleBody,
      onCopied: () => {
        copyBtn.textContent = t("docspace.admin.copySuccess");
      }
    });
  });
  actions.appendChild(copyBtn);
  if (isOnlineEditorCanvasVisible()) {
    actions.appendChild(buildInsertIntoActiveDocumentButton(text));
  }
  actions.appendChild(buildSaveAsDocxButton(actions, text, api, saveMeta, onSavedDocument));
  bubble.appendChild(actions);
}

function buildInsertIntoActiveDocumentButton(markdownText: string): HTMLButtonElement {
  const insertBtn = document.createElement("button");
  insertBtn.type = "button";
  insertBtn.className = "ds-btn ds-btn-primary";
  insertBtn.textContent = t("docspace.r5.insertIntoDocBtn");
  insertBtn.disabled = typeof document !== "undefined" && document.body.getAttribute("data-ds-editor-readonly") === "true";
  insertBtn.addEventListener("mousedown", (ev: MouseEvent) => {
    ev.preventDefault();
  });
  insertBtn.addEventListener("click", () => {
    insertAiReplyIntoActiveEditor(markdownText);
  });
  return insertBtn;
}

function insertAiReplyIntoActiveEditor(markdownText: string): void {
  const tempHost = document.createElement("div");
  tempHost.appendChild(renderMarkdownToFragment(markdownText));
  tempHost.querySelectorAll(".ds-ai-code-toolbar").forEach((toolbarEl) => toolbarEl.remove());
  const htmlContent = tempHost.innerHTML;
  const insertEv = new CustomEvent("docspace:ai-insert-to-editor", {
    cancelable: true,
    detail: { markdown: markdownText, html: htmlContent, plainText: markdownText }
  });
  window.dispatchEvent(insertEv);
  if (insertEv.defaultPrevented) {
    showDocSpaceToast(t("docspace.r5.insertedIntoDocToast"), false);
    return;
  }
  if (tryInsertIntoWriterOrEditableCanvas(tempHost, markdownText)) {
    void import("./editorMainWiring").then((wiringMod) => wiringMod.broadcastActiveDocSpaceLocalEdit());
    showDocSpaceToast(t("docspace.r5.insertedIntoDocToast"), false);
    return;
  }
  void copyTextAndNotify(markdownText);
}

function tryInsertIntoWriterOrEditableCanvas(renderedContainer: HTMLElement, plainText: string): boolean {
  if (typeof document === "undefined") return false;
  if (document.body.getAttribute("data-ds-editor-readonly") === "true") return false;
  const writerPage = document.getElementById("wo-writer-active-page");
  if (writerPage && writerPage.getAttribute("contenteditable") !== "false") {
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0 && writerPage.contains(sel.anchorNode)) {
      const range = sel.getRangeAt(0);
      range.deleteContents();
      const frag = document.createDocumentFragment();
      while (renderedContainer.firstChild) frag.appendChild(renderedContainer.firstChild);
      range.insertNode(frag);
    } else {
      while (renderedContainer.firstChild) writerPage.appendChild(renderedContainer.firstChild);
    }
    writerPage.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  }
  const notesInput = document.getElementById("wo-wpp-notes-input") as HTMLTextAreaElement | HTMLInputElement | null;
  if (notesInput && !notesInput.disabled && !notesInput.readOnly) {
    notesInput.value = notesInput.value ? `${notesInput.value}\n${plainText}` : plainText;
    notesInput.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  }
  return false;
}

function buildSaveAsDocxButton(
  actionsBar: HTMLElement,
  text: string,
  api: DocSpaceApiClient,
  saveMeta: AiSaveDocxMeta,
  onSavedDocument: () => void
): HTMLButtonElement {
  const saveBtn = document.createElement("button");
  saveBtn.type = "button";
  saveBtn.className = "ds-btn ds-btn-secondary";
  saveBtn.textContent = t("docspace.aiForms.saveAsDocxBtn");
  saveBtn.addEventListener("click", () => {
    saveBtn.disabled = true;
    void saveAiReplyAsDocxInternal(api, saveMeta, text)
      .then(({ savedFile, usedMyFallback }) => {
        saveBtn.textContent = t("docspace.aiForms.savedDocxDone");
        const toastMsg = usedMyFallback
          ? drawerLocalText(
              "docspace.r9.savedToMyFallbackToast",
              "当前目录无写入权限，已自动保存至「我的文档」",
              "Saved to My Documents (no write permission in current folder)"
            )
          : `${t("docspace.aiForms.savedDocxDone")}: ${savedFile.title}`;
        showDocSpaceToast(toastMsg, false);
        onSavedDocument();
        appendOpenSavedDocButton(actionsBar, savedFile, saveMeta.onOpenSavedFile);
      })
      .catch((err: unknown) => {
        saveBtn.disabled = false;
        notifyRequestError(err);
      });
  });
  return saveBtn;
}

function appendOpenSavedDocButton(
  actionsBar: HTMLElement,
  savedFile: FileEntry,
  onOpenSavedFile?: (file: FileEntry) => void
): void {
  actionsBar.querySelector(".ds-ai-open-saved-btn")?.remove();
  const openBtn = document.createElement("button");
  openBtn.type = "button";
  openBtn.className = "ds-btn ds-btn-primary ds-btn-xs ds-ai-open-saved-btn";
  openBtn.textContent = t("docspace.contextMenu.open");
  openBtn.addEventListener("click", () => {
    if (onOpenSavedFile) {
      onOpenSavedFile(savedFile);
      return;
    }
    const customEv = new CustomEvent("docspace:open-file", { cancelable: true, detail: { file: savedFile } });
    window.dispatchEvent(customEv);
    if (customEv.defaultPrevented) return;
    closeWorkspaceAiChatDrawer();
    const folderPart = savedFile.folderId ? `&folderId=${encodeURIComponent(savedFile.folderId)}` : "";
    window.location.assign(`${window.location.origin}/?app=docspace&fileId=${encodeURIComponent(savedFile.id)}${folderPart}`);
  });
  actionsBar.appendChild(openBtn);
}

interface AiComposerHandle {
  wrap: HTMLElement;
  setGenerating: (flag: boolean) => void;
  focusInput: (prefill: string) => void;
  setDraft: (draft: string) => void;
  readInput: () => string;
  clearInput: () => void;
}

function buildAiComposer(onSend: (text: string) => void, onStop: () => void): AiComposerHandle {
  const wrap = document.createElement("div");
  wrap.className = "ds-ai-composer";
  const input = createComposerTextarea();
  const actionBtn = document.createElement("button");
  actionBtn.type = "button";
  actionBtn.className = "ds-btn ds-btn-primary";
  actionBtn.textContent = t("docspace.aiForms.sendBtn");
  let isGenerating = false;

  const syncLayoutAndButton = (): void => {
    resizeTextareaAuto(input);
    actionBtn.disabled = !isGenerating && input.value.trim().length === 0;
  };
  const submitOrStop = (): void => {
    if (isGenerating) return onStop();
    const val = input.value.trim();
    if (!val) return;
    input.value = "";
    syncLayoutAndButton();
    onSend(val);
  };
  bindComposerInputEvents(input, actionBtn, () => isGenerating, submitOrStop, syncLayoutAndButton);
  syncLayoutAndButton();
  wrap.append(input, actionBtn);
  return createComposerHandle(wrap, input, actionBtn, (flag) => {
    isGenerating = flag;
    syncLayoutAndButton();
  }, syncLayoutAndButton);
}

function bindComposerInputEvents(
  input: HTMLTextAreaElement,
  actionBtn: HTMLButtonElement,
  getIsGenerating: () => boolean,
  submitOrStop: () => void,
  syncLayoutAndButton: () => void
): void {
  actionBtn.addEventListener("click", submitOrStop);
  input.addEventListener("input", syncLayoutAndButton);
  input.addEventListener("keydown", (ev: KeyboardEvent) => {
    if (ev.isComposing || ev.keyCode === 229) return;
    if (ev.key === "Enter" && !ev.shiftKey && !getIsGenerating()) {
      ev.preventDefault();
      submitOrStop();
    }
  });
}

function createComposerHandle(
  wrap: HTMLElement,
  input: HTMLTextAreaElement,
  actionBtn: HTMLButtonElement,
  onGeneratingChanged: (flag: boolean) => void,
  syncLayoutAndButton: () => void
): AiComposerHandle {
  return {
    wrap,
    setGenerating: (flag: boolean) => {
      actionBtn.className = flag ? "ds-btn ds-btn-danger" : "ds-btn ds-btn-primary";
      actionBtn.textContent = flag ? t("docspace.aiForms.stopGeneratingBtn") : t("docspace.aiForms.sendBtn");
      onGeneratingChanged(flag);
    },
    focusInput: (prefill: string) => {
      if (prefill) input.value = prefill;
      syncLayoutAndButton();
      input.focus();
    },
    setDraft: (draft: string) => {
      input.value = draft;
      syncLayoutAndButton();
    },
    readInput: () => input.value,
    clearInput: () => {
      input.value = "";
      input.style.height = `${COMPOSER_MIN_HEIGHT_PX}px`;
      syncLayoutAndButton();
    }
  };
}

function resizeTextareaAuto(input: HTMLTextAreaElement): void {
  input.style.height = "auto";
  const measured = input.scrollHeight || COMPOSER_MIN_HEIGHT_PX;
  const clamped = Math.min(COMPOSER_MAX_HEIGHT_PX, Math.max(COMPOSER_MIN_HEIGHT_PX, measured));
  input.style.height = `${clamped}px`;
  input.style.overflowY = measured > COMPOSER_MAX_HEIGHT_PX ? "auto" : "hidden";
}

function createComposerTextarea(): HTMLTextAreaElement {
  const input = document.createElement("textarea");
  input.className = "ds-input ds-ai-textarea";
  input.rows = 1;
  input.maxLength = MAX_AI_SINGLE_PROMPT_CHARS;
  input.placeholder = t("docspace.aiForms.inputPlaceholder");
  input.style.height = `${COMPOSER_MIN_HEIGHT_PX}px`;
  return input;
}

function isForbiddenApiError(err: unknown): boolean {
  if (err instanceof DocSpaceApiError) {
    return err.statusCode === 403;
  }
  const maybeStatus = (err as { statusCode?: unknown; status?: unknown } | null)?.statusCode ??
    (err as { status?: unknown } | null)?.status;
  if (maybeStatus === 403) return true;
  if (err instanceof Error) {
    return /\b403\b|forbidden/i.test(err.message);
  }
  return false;
}

async function queryPersonalMyRootFolderId(api: DocSpaceApiClient): Promise<string> {
  const byPlainMy = await api.querySection("my").catch(() => null);
  if (byPlainMy?.currentFolder?.id) return byPlainMy.currentFolder.id;
  const byAtMy = await api.querySection("@my").catch(() => null);
  return byAtMy?.currentFolder?.id ?? "";
}

function isKnowledgeSourceFolder(listing: FolderListing | null): boolean {
  const cur = listing?.currentFolder;
  if (!cur) return false;
  if (cur.folderType === "ai_knowledge") return true;
  return cur.rootRoomType === "ai_room" && cur.title.trim().toLowerCase() === "knowledge";
}

async function resolveAiRoomOutputsFolderId(
  api: DocSpaceApiClient,
  roomId: string,
  cachedListing: FolderListing | null
): Promise<{ outputsId: string; isOutputsWritable: boolean } | null> {
  if (!roomId) return null;
  const roomListing =
    cachedListing?.currentFolder?.id === roomId
      ? cachedListing
      : await api.listFolder(roomId).catch(() => null);
  const outputsFolder = roomListing?.folders.find((fld) => fld.folderType === "ai_chat_outputs");
  if (!outputsFolder) return null;
  return {
    outputsId: outputsFolder.id,
    isOutputsWritable: outputsFolder.capabilities?.canCreateContent !== false
  };
}

async function resolveSafeAiDocxTargetFolder(
  api: DocSpaceApiClient,
  meta: AiSaveDocxMeta
): Promise<{ folderId: string; usedMyFallback: boolean }> {
  const rawDest = (meta.targetFolderId || meta.folderId || "").trim();
  const cleanRoomId = (meta.roomId ?? "").trim();
  if (!rawDest && !cleanRoomId) {
    return { folderId: await queryPersonalMyRootFolderId(api), usedMyFallback: false };
  }
  const destListing = rawDest ? await api.listFolder(rawDest).catch(() => null) : null;
  const destFolder = destListing?.currentFolder;
  const isAiContext = Boolean(
    cleanRoomId ||
      destFolder?.folderType === "ai_room" ||
      destFolder?.rootRoomType === "ai_room" ||
      isKnowledgeSourceFolder(destListing)
  );
  if (isAiContext && destFolder?.folderType !== "ai_chat_outputs") {
    const ownerRoomId =
      cleanRoomId ||
      destFolder?.rootRoomId ||
      (destFolder?.folderType === "ai_room" ? destFolder.id : destFolder?.parentId ?? "");
    const resolvedOut = await resolveAiRoomOutputsFolderId(api, ownerRoomId, destListing);
    if (resolvedOut && resolvedOut.isOutputsWritable) {
      return { folderId: resolvedOut.outputsId, usedMyFallback: false };
    }
    if (resolvedOut || isKnowledgeSourceFolder(destListing)) {
      return { folderId: await queryPersonalMyRootFolderId(api), usedMyFallback: true };
    }
  }
  if (destFolder && (destFolder.capabilities?.canCreateContent === false || isKnowledgeSourceFolder(destListing))) {
    return { folderId: await queryPersonalMyRootFolderId(api), usedMyFallback: true };
  }
  return { folderId: rawDest || (await queryPersonalMyRootFolderId(api)), usedMyFallback: false };
}

export async function saveAiReplyAsDocx(
  api: DocSpaceApiClient,
  meta: AiSaveDocxMeta,
  replyText: string
): Promise<FileEntry> {
  const { savedFile } = await saveAiReplyAsDocxInternal(api, meta, replyText);
  return savedFile;
}

async function saveAiReplyAsDocxInternal(
  api: DocSpaceApiClient,
  meta: AiSaveDocxMeta,
  replyText: string
): Promise<{ savedFile: FileEntry; usedMyFallback: boolean }> {
  const target = await resolveSafeAiDocxTargetFolder(api, meta);
  if (!target.folderId) {
    throw new Error(t("docspace.admin.operationFailed"));
  }
  const now = new Date();
  const docHtml = buildExportedAiDocxHtml(meta, replyText, now);
  const { exportWriterDocToDocxBytes } = await import("../engines/DocxCodec");
  const docxBytes = exportWriterDocToDocxBytes(docHtml);
  const fileName = buildExportedAiDocxFilename(meta.contextTitle, meta.promptText, now);
  const sourcePayload = {
    name: fileName,
    size: docxBytes.byteLength,
    arrayBuffer: async () => docxBytes.slice().buffer
  };
  try {
    const savedFile = await api.uploadFileInChunks(target.folderId, sourcePayload, "duplicate", () => undefined);
    return { savedFile, usedMyFallback: target.usedMyFallback };
  } catch (uploadErr: unknown) {
    if (!isForbiddenApiError(uploadErr)) throw uploadErr;
    const myFolderId = await queryPersonalMyRootFolderId(api);
    if (!myFolderId || myFolderId === target.folderId) throw uploadErr;
    const savedFile = await api.uploadFileInChunks(myFolderId, sourcePayload, "duplicate", () => undefined);
    return { savedFile, usedMyFallback: true };
  }
}

function buildExportedAiDocxHtml(meta: AiSaveDocxMeta, replyText: string, now: Date): string {
  const baseName = stripFileExtension(meta.contextTitle) || t("docspace.overview.appAiTitle");
  const topicTag = inferAiTopicTag(meta.promptText);
  const ctxLabel = meta.contextTitle || t("docspace.sections.my");
  const metaLine = `${ctxLabel}  |  ${t("docspace.inspector.createdAtLabel")}: ${formatLocalTimestampDisplay(now)}`;
  return renderMarkdownToWordHtml(`${baseName} · ${topicTag}`, metaLine, replyText);
}

function buildExportedAiDocxFilename(contextTitle: string, promptText: string, now: Date): string {
  const safeBase = sanitizeFilenameSegment(stripFileExtension(contextTitle)).slice(0, 36) || "AI_Doc";
  const topicTag = sanitizeFilenameSegment(inferAiTopicTag(promptText)).slice(0, 16) || "Notes";
  const stamp = formatLocalTimestampCompact(now);
  return `${safeBase}_${topicTag}_${stamp}.docx`;
}

function stripFileExtension(title: string): string {
  return title.trim().replace(/\.(docx|xlsx|pptx|pdf|md|txt|csv)$/i, "").trim();
}

function sanitizeFilenameSegment(raw: string): string {
  return raw.replace(/[\\/:*?"<>|\s]+/g, "_").replace(/^_+|_+$/g, "");
}

function inferAiTopicTag(promptText: string): string {
  const text = promptText.trim();
  const shortClean = sanitizeFilenameSegment(text).slice(0, 12);
  return shortClean ? `AI_${shortClean}` : sanitizeFilenameSegment(t("docspace.overview.appAiTitle")) || "AI";
}

function formatLocalTimestampCompact(now: Date): string {
  const pad = (num: number): string => String(num).padStart(2, "0");
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}`;
}

function formatLocalTimestampDisplay(now: Date): string {
  const pad = (num: number): string => String(num).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
}
