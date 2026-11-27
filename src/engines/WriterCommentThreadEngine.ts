import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { getActiveEditorGranularRole, isActiveEditorReadOnly } from "../docspace/editorWatermarkAndGuards";
import { isEnglishLocale, t } from "../i18n";
import { getDocProtectionSnapshot, getProtectionModeLabel } from "./WriterDocProtectionPane";
import { getActiveRevisionAuthorName, jumpToWriterSourceNode } from "./WriterReviewConfigStore";

function getDefaultCommentAuthor(): string {
  return isEnglishLocale() ? "Reviewer" : "审阅者";
}

let commentBeforeMutateHook: (() => void) | null = null;

export function registerWriterCommentBeforeMutateHook(hook: (() => void) | null): void {
  commentBeforeMutateHook = hook;
}

export function triggerWriterCommentBeforeMutate(explicitHook?: () => void): void {
  if (explicitHook) {
    explicitHook();
    return;
  }
  commentBeforeMutateHook?.();
}

export function isWriterCommentMutationBlocked( shouldShowToast = true ): boolean {
  const bodyReadonly =
    typeof document !== "undefined" && document.body?.getAttribute("data-ds-editor-readonly") === "true";
  const roleMode =
    getActiveEditorGranularRole() ||
    (typeof document !== "undefined" ? (document.body?.dataset.dsRoleMode ?? "") : "");
  if (
    isActiveEditorReadOnly() ||
    bodyReadonly ||
    roleMode === "strict_readonly" ||
    roleMode === "fill_forms_only" ||
    roleMode === "custom_filter_only"
  ) {
    if (shouldShowToast) showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
    return true;
  }
  const protSnap = getDocProtectionSnapshot();
  if (protSnap.isEnforced && (protSnap.mode === "readOnly" || protSnap.mode === "fillingForms")) {
    if (shouldShowToast) {
      showCommandExecutionToast(t("writer.protectionPane.blockedToast", { mode: getProtectionModeLabel(protSnap.mode) }));
    }
    return true;
  }
  return false;
}

function readCommentAttrCompat(node: Element, attrName: string, datasetKey: string): string {
  if (typeof node.getAttribute === "function") {
    const val = node.getAttribute(attrName);
    if (val !== null && val !== undefined) return val;
  }
  const ds = (node as HTMLElement).dataset;
  return ds?.[datasetKey] ?? "";
}

export function isPureCommentBadgeNode(node: Element): boolean {
  if (
    readCommentAttrCompat(node, "data-wo-find-ignore", "woFindIgnore") === "1" ||
    readCommentAttrCompat(node, "data-wo-comment-badge", "woCommentBadge") === "1" ||
    node.classList?.contains("wo-comment-badge")
  ) {
    return true;
  }
  if (readCommentAttrCompat(node, "data-wo-comment-range", "woCommentRange") === "1") return false;
  const htmlNode = node as HTMLElement;
  if (htmlNode.children && htmlNode.children.length > 0) return false;
  const rawBody = (node.textContent ?? "").trim();
  if (!rawBody) return true;
  const attrText = (
    readCommentAttrCompat(node, "data-comment-text", "commentText") ||
    readCommentAttrCompat(node, "data-wo-comment-text", "woCommentText")
  ).trim();
  if (rawBody.startsWith("[") && rawBody.endsWith("]")) {
    return !attrText || rawBody === `[${attrText}]`;
  }
  return false;
}

export function unwrapOrRemoveCommentNode(commentNode: Element): void {
  if (isPureCommentBadgeNode(commentNode) || !commentNode.parentNode) {
    commentNode.remove();
    return;
  }
  const parentNode = commentNode.parentNode;
  while (commentNode.firstChild) {
    parentNode.insertBefore(commentNode.firstChild, commentNode);
  }
  commentNode.remove();
  if (typeof parentNode.normalize === "function") {
    parentNode.normalize();
  }
}

export interface WriterCommentReply {
  id: string;
  author: string;
  dateIso: string;
  text: string;
}

export interface WriterCommentThread {
  id: string;
  author: string;
  dateIso: string;
  text: string;
  isResolved: boolean;
  replies: WriterCommentReply[];
}

export function parseCommentReplies(rawJson: string | null | undefined): WriterCommentReply[] {
  if (!rawJson) return [];
  const fallbackAuthor = getDefaultCommentAuthor();
  try {
    const parsed = JSON.parse(rawJson) as Array<Record<string, unknown>>;
    if (!Array.isArray(parsed)) return [];
    return parsed.map((item) => ({
      id: String(item.id ?? `reply_${Date.now()}`),
      author: String(item.author ?? fallbackAuthor),
      dateIso: String(item.dateIso ?? new Date().toISOString()),
      text: String(item.text ?? "")
    }));
  } catch (err: unknown) {
    return err instanceof Error ? [] : [];
  }
}

export function parseCommentThreadFromNode(node: HTMLElement): WriterCommentThread {
  const commentId =
    node.dataset.woCommentId ??
    node.dataset.commentId ??
    node.id ??
    `cm_${Math.random().toString(36).slice(2, 8)}`;
  const author = node.dataset.revAuthor ?? node.dataset.commentAuthor ?? getActiveRevisionAuthorName();
  const dateIso = node.dataset.revTime ?? node.dataset.commentDate ?? new Date().toISOString();
  const rawText =
    node.dataset.commentText ??
    node.dataset.woCommentText ??
    (node.textContent ?? "").replace(/^\[|\]$/g, "").trim();
  const isResolved =
    node.dataset.woCommentResolved === "1" || node.dataset.woCommentResolved === "true";
  const replies = parseCommentReplies(node.dataset.woCommentReplies);

  return {
    id: commentId,
    author: author || getDefaultCommentAuthor(),
    dateIso,
    text: rawText,
    isResolved,
    replies
  };
}

export function syncCommentThreadToNode(thread: WriterCommentThread, node: HTMLElement): void {
  const shouldSyncBadgeText = isPureCommentBadgeNode(node);
  node.dataset.woCommentId = thread.id;
  node.dataset.commentAuthor = thread.author;
  node.dataset.commentDate = thread.dateIso;
  node.dataset.commentText = thread.text;
  node.dataset.woCommentText = thread.text;
  node.dataset.woCommentResolved = thread.isResolved ? "1" : "0";
  node.dataset.woCommentReplies = JSON.stringify(thread.replies);
  if (shouldSyncBadgeText) {
    node.textContent = `[${thread.text}]`;
  }
}

export function addCommentReplyToThread(
  thread: WriterCommentThread,
  replyText: string,
  author?: string
): WriterCommentReply {
  const reply: WriterCommentReply = {
    id: `reply_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    author: author || getActiveRevisionAuthorName(),
    dateIso: new Date().toISOString(),
    text: replyText.trim()
  };
  thread.replies.push(reply);
  return reply;
}

export function deleteCommentReplyFromThread(thread: WriterCommentThread, replyId: string): boolean {
  const prevCount = thread.replies.length;
  thread.replies = thread.replies.filter((reply) => reply.id !== replyId);
  return thread.replies.length < prevCount;
}

export function toggleCommentResolvedInThread(thread: WriterCommentThread): boolean {
  thread.isResolved = !thread.isResolved;
  return thread.isResolved;
}

export function deleteCommentThreadNode(
  commentNode: HTMLElement,
  onMutated: () => void,
  onBeforeMutate?: () => void
): void {
  if (isWriterCommentMutationBlocked()) return;
  triggerWriterCommentBeforeMutate(onBeforeMutate);
  unwrapOrRemoveCommentNode(commentNode);
  onMutated();
}

function buildReplyItemElement(reply: WriterCommentReply, onDelete: () => void): HTMLElement {
  const replyEl = document.createElement("div");
  replyEl.className = "wo-comment-reply-item";

  const topRow = document.createElement("div");
  topRow.style.cssText = "display:flex;justify-content:space-between;align-items:center;margin-bottom:2px;";
  const nameEl = document.createElement("span");
  nameEl.style.cssText = "font-weight:600;color:var(--text-primary);";
  nameEl.textContent = reply.author;

  const delBtn = document.createElement("button");
  delBtn.type = "button";
  delBtn.textContent = "×";
  delBtn.title = t("writer.proofingDlg.commentDeleteBtn");
  delBtn.style.cssText =
    "border:none;background:transparent;cursor:pointer;color:var(--text-muted);font-size:13px;line-height:1;padding:0 2px;";
  delBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    onDelete();
  });

  topRow.append(nameEl, delBtn);
  const textEl = document.createElement("div");
  textEl.style.cssText = "color:var(--text-secondary);word-break:break-word;";
  textEl.textContent = reply.text;

  replyEl.append(topRow, textEl);
  return replyEl;
}

function buildReplyFormElement(onSubmit: (replyText: string) => void): HTMLElement {
  const formEl = document.createElement("div");
  formEl.className = "wo-comment-reply-form";
  formEl.style.cssText = "margin-top:8px;display:flex;gap:4px;align-items:center;";

  const inputEl = document.createElement("input");
  inputEl.type = "text";
  inputEl.className = "wo-comment-reply-input";
  inputEl.placeholder = t("writer.proofingDlg.commentReplyPlaceholder");

  const sendBtn = document.createElement("button");
  sendBtn.type = "button";
  sendBtn.textContent = t("writer.proofingDlg.commentReplyBtn");
  sendBtn.style.cssText =
    "height:24px;padding:0 8px;border:1px solid #0284c7;background:#0284c7;color:#fff;border-radius:3px;font-size:11px;cursor:pointer;";

  const triggerSubmit = (): void => {
    const val = inputEl.value.trim();
    if (!val) return;
    onSubmit(val);
    inputEl.value = "";
  };

  sendBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    triggerSubmit();
  });
  inputEl.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") {
      ev.stopPropagation();
      triggerSubmit();
    }
  });

  formEl.append(inputEl, sendBtn);
  return formEl;
}

function buildThreadHeadElement(
  thread: WriterCommentThread,
  onToggleResolve: () => void,
  onDelete: () => void
): HTMLElement {
  const headEl = document.createElement("div");
  headEl.className = "wo-comment-thread-head";
  headEl.style.cssText = "display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;";

  const titleGroup = document.createElement("div");
  titleGroup.style.cssText = "display:flex;align-items:center;gap:6px;font-weight:600;font-size:12px;color:var(--text-primary);";
  titleGroup.textContent = `${t("writer.proofingDlg.commentCardTag")} (${thread.author})`;

  if (thread.isResolved) {
    const badge = document.createElement("span");
    badge.className = "wo-comment-resolved-badge";
    badge.textContent = t("writer.proofingDlg.commentResolvedBadge");
    badge.style.cssText =
      "font-size:10px;padding:1px 4px;border-radius:3px;background:#10b981;color:#fff;font-weight:normal;";
    titleGroup.appendChild(badge);
  }

  const actionGroup = document.createElement("div");
  actionGroup.style.cssText = "display:flex;gap:4px;align-items:center;";

  const resolveBtn = document.createElement("button");
  resolveBtn.type = "button";
  resolveBtn.className = "wo-comment-resolve-btn";
  resolveBtn.textContent = thread.isResolved
    ? t("writer.proofingDlg.commentReopenBtn")
    : t("writer.proofingDlg.commentResolveBtn");
  resolveBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    onToggleResolve();
  });

  const delBtn = document.createElement("button");
  delBtn.type = "button";
  delBtn.className = "wo-comment-del-btn";
  delBtn.textContent = t("writer.proofingDlg.commentDeleteBtn");
  delBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    onDelete();
  });

  actionGroup.append(resolveBtn, delBtn);
  headEl.append(titleGroup, actionGroup);
  return headEl;
}

function renderCommentCardContents(
  card: HTMLElement,
  commentNode: HTMLElement,
  onMutated: () => void,
  onBeforeMutate?: () => void
): void {
  card.innerHTML = "";
  const thread = parseCommentThreadFromNode(commentNode);
  card.style.borderLeft = thread.isResolved ? "3px solid #94a3b8" : "3px solid #f59e0b";
  card.style.opacity = thread.isResolved ? "0.75" : "1";
  card.style.padding = "8px";
  card.style.fontSize = "12px";

  const applyGuardedThreadEdit = (mutator: () => void): void => {
    if (isWriterCommentMutationBlocked()) return;
    triggerWriterCommentBeforeMutate(onBeforeMutate);
    mutator();
    syncCommentThreadToNode(thread, commentNode);
    renderCommentCardContents(card, commentNode, onMutated, onBeforeMutate);
    onMutated();
  };
  const headEl = buildThreadHeadElement(
    thread,
    () => applyGuardedThreadEdit(() => { toggleCommentResolvedInThread(thread); }),
    () => deleteCommentThreadNode(commentNode, onMutated, onBeforeMutate)
  );
  const bodyEl = Object.assign(document.createElement("div"), { className: "wo-rev-card-body", textContent: thread.text });
  bodyEl.style.cssText = "line-height:1.4;margin-bottom:6px;word-break:break-word;";
  const repliesContainer = Object.assign(document.createElement("div"), { className: "wo-comment-replies-tree" });
  for (const reply of thread.replies) {
    repliesContainer.appendChild(
      buildReplyItemElement(reply, () => applyGuardedThreadEdit(() => { deleteCommentReplyFromThread(thread, reply.id); }))
    );
  }
  const replyForm = buildReplyFormElement((replyText) => applyGuardedThreadEdit(() => { addCommentReplyToThread(thread, replyText); }));
  card.append(headEl, bodyEl, repliesContainer, replyForm);
}

export function buildThreadedCommentCardElement(
  commentNode: HTMLElement,
  _pageEl: HTMLElement,
  onMutated: () => void,
  onBeforeMutate?: () => void
): HTMLElement {
  const card = document.createElement("div");
  card.className = "wo-rev-card comment wo-comment-thread-card";
  card.dataset.woCommentId = commentNode.dataset.woCommentId ?? "";
  renderCommentCardContents(card, commentNode, onMutated, onBeforeMutate);
  card.addEventListener("click", () => {
    document.querySelectorAll(".wo-comment-thread-card.is-active, [data-wo-comment].is-active").forEach((el) => {
      el.classList.remove("is-active");
    });
    card.classList.add("is-active");
    commentNode.classList.add("is-active");
    jumpToWriterSourceNode(commentNode);
  });
  return card;
}

export function bindCommentAnchorInteractions(pageEl: HTMLElement): void {
  const commentAnchors = pageEl.querySelectorAll<HTMLElement>("[data-wo-comment]");
  for (const anchor of commentAnchors) {
    anchor.style.cursor = "pointer";
    anchor.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const commentId = anchor.dataset.woCommentId ?? "";
      document.querySelectorAll(".wo-comment-thread-card.is-active, [data-wo-comment].is-active").forEach((el) => {
        el.classList.remove("is-active");
      });
      anchor.classList.add("is-active");
      const matchedCard = pageEl.parentElement?.querySelector<HTMLElement>(
        `.wo-comment-thread-card[data-wo-comment-id="${commentId}"]`
      );
      if (matchedCard) {
        matchedCard.classList.add("is-active");
        matchedCard.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
    });
  }
}
