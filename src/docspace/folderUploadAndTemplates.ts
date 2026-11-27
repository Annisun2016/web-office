import { getLocale, t } from "../i18n/core";
import { createStandardModalShell, openSingleInputModal } from "./adminModals";
import { DocSpaceApiError, type DocSpaceApiClient } from "./apiClient";
import { openFolderPickerModal } from "./fileDialogs";
import { notifyRequestError, promptConflictStrategyModal, showDocSpaceToast } from "./floatingProgress";
import type { FileEntry, FolderListing, UploadConflictStrategy } from "./types";

const IGNORED_SYSTEM_UPLOAD_FILES = new Set([".ds_store", "thumbs.db", "desktop.ini"]);

export function isIgnoredSystemUploadFileName(rawName: string): boolean {
  const baseName = rawName.replace(/\\/g, "/").split("/").pop() ?? rawName;
  return IGNORED_SYSTEM_UPLOAD_FILES.has(baseName.trim().toLowerCase());
}

function isTreeUploadAborted(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  if (err instanceof DocSpaceApiError && err.errorCode === "UPLOAD_CANCELLED") return true;
  return (err instanceof DOMException || err instanceof Error) && err.name === "AbortError";
}

interface WebkitEntryNode {
  readonly isFile: boolean;
  readonly isDirectory: boolean;
  readonly name: string;
  readonly fullPath: string;
}

interface WebkitFileEntryNode extends WebkitEntryNode {
  file(onSuccess: (fileObj: File) => void, onError?: (err: DOMException) => void): void;
}

interface WebkitDirectoryReaderNode {
  readEntries(onSuccess: (entries: WebkitEntryNode[]) => void, onError?: (err: DOMException) => void): void;
}

interface WebkitDirectoryEntryNode extends WebkitEntryNode {
  createReader(): WebkitDirectoryReaderNode;
}

interface DataTransferItemWithWebkit {
  readonly kind: string;
  webkitGetAsEntry?: () => WebkitEntryNode | null;
}

export interface RelativeUploadFileItem {
  readonly file: File;
  readonly relativePath: string;
}

export interface DroppedEntriesTreeResult {
  readonly hasDirectory: boolean;
  readonly items: RelativeUploadFileItem[];
  readonly emptyDirPaths: string[];
}

export interface RelativeTreeUploadHooks {
  onCreatedAny?: () => void;
  onItemError?: (relPath: string, err: unknown) => void;
}

export function triggerDirectoryTreeUpload(
  api: DocSpaceApiClient,
  rootFolderId: string,
  onCompleted: () => Promise<void>,
  onProgress?: (relPath: string, pct: number, done: boolean, onCancel?: () => void, errorMessage?: string) => void
): void {
  const input = document.createElement("input");
  input.type = "file";
  input.multiple = true;
  input.setAttribute("webkitdirectory", "");
  input.setAttribute("directory", "");
  input.style.display = "none";
  document.body.appendChild(input);

  const cleanupInput = (): void => {
    input.remove();
  };
  input.addEventListener("cancel", cleanupInput, { once: true });
  input.addEventListener("change", () => {
    const rawPicked = Array.from(input.files ?? []);
    const files = rawPicked.filter((fileObj) => !isIgnoredSystemUploadFileName(fileObj.name));
    cleanupInput();
    if (files.length === 0) {
      const hintKey = rawPicked.length > 0 ? "docspace.r15.ignoredSystemFilesOnlyHint" : "docspace.r15.emptyPickedDirectoryHint";
      showDocSpaceToast(t(hintKey), false);
      return;
    }
    const items: RelativeUploadFileItem[] = files.map((fileObj) => ({
      file: fileObj,
      relativePath: (fileObj.webkitRelativePath || fileObj.name).replace(/\\/g, "/")
    }));
    void runPickedDirectoryTreeUpload(api, rootFolderId, items, onCompleted, onProgress);
  });
  input.click();
}

async function runPickedDirectoryTreeUpload(
  api: DocSpaceApiClient,
  rootFolderId: string,
  items: readonly RelativeUploadFileItem[],
  onCompleted: () => Promise<void>,
  onProgress?: (relPath: string, pct: number, done: boolean, onCancel?: () => void, errorMessage?: string) => void
): Promise<void> {
  const abortCtrl = new AbortController();
  let hasCreatedAny = false;
  try {
    const count = await uploadRelativeFilesTree(
      api,
      rootFolderId,
      items,
      (relPath, pct, done) => onProgress?.(relPath, pct, done, () => abortCtrl.abort()),
      [],
      false,
      abortCtrl.signal,
      {
        onCreatedAny: () => { hasCreatedAny = true; },
        onItemError: (relPath, itemErr) => {
          const errMsg = itemErr instanceof Error ? itemErr.message : t("docspace.r11.uploadFailed");
          onProgress?.(relPath, 0, false, undefined, errMsg);
          notifyRequestError(itemErr);
        }
      }
    );
    if (!abortCtrl.signal.aborted && count > 0) {
      showDocSpaceToast(t("docspace.admin.folderUploadSuccessFmt", { count }), false);
    }
  } catch (err: unknown) {
    if (!isTreeUploadAborted(err, abortCtrl.signal)) notifyRequestError(err);
  } finally {
    if (hasCreatedAny) {
      await onCompleted().catch(notifyRequestError);
    }
  }
}

export async function extractDroppedTransferItems(dataTransfer: DataTransfer | null): Promise<DroppedEntriesTreeResult> {
  if (!dataTransfer) {
    return { hasDirectory: false, items: [], emptyDirPaths: [] };
  }
  const rawItems = Array.from(dataTransfer.items ?? []) as unknown as DataTransferItemWithWebkit[];
  const rootEntries: WebkitEntryNode[] = [];
  for (const item of rawItems) {
    if (item.kind !== "file") continue;
    const entry = typeof item.webkitGetAsEntry === "function" ? item.webkitGetAsEntry() : null;
    if (entry) rootEntries.push(entry);
  }
  if (rootEntries.length === 0) {
    const fallbackFiles = Array.from(dataTransfer.files ?? [])
      .filter((fileObj) => !isIgnoredSystemUploadFileName(fileObj.name))
      .map((fileObj) => ({
        file: fileObj,
        relativePath: (fileObj.webkitRelativePath || fileObj.name).replace(/\\/g, "/")
      }));
    return { hasDirectory: false, items: fallbackFiles, emptyDirPaths: [] };
  }
  const collected: RelativeUploadFileItem[] = [];
  const emptyDirPaths: string[] = [];
  const hasDirectory = rootEntries.some((entry) => entry.isDirectory);
  for (const rootEntry of rootEntries) {
    await traverseWebkitEntry(rootEntry, "", collected, emptyDirPaths);
  }
  return { hasDirectory, items: collected, emptyDirPaths };
}

async function traverseWebkitEntry(
  entry: WebkitEntryNode,
  parentPath: string,
  collected: RelativeUploadFileItem[],
  emptyDirPaths: string[]
): Promise<void> {
  const currentPath = parentPath ? `${parentPath}/${entry.name}` : entry.name;
  if (entry.isFile) {
    if (isIgnoredSystemUploadFileName(entry.name)) return;
    const fileObj = await readFileFromWebkitEntry(entry as WebkitFileEntryNode);
    if (fileObj) {
      collected.push({ file: fileObj, relativePath: currentPath });
    }
    return;
  }
  if (!entry.isDirectory) return;
  const dirEntry = entry as WebkitDirectoryEntryNode;
  const rawChildren = await readAllDirectoryEntries(dirEntry.createReader());
  const children = rawChildren.filter((child) => !(child.isFile && isIgnoredSystemUploadFileName(child.name)));
  if (children.length === 0) {
    emptyDirPaths.push(currentPath);
    return;
  }
  for (const child of children) {
    await traverseWebkitEntry(child, currentPath, collected, emptyDirPaths);
  }
}

function readFileFromWebkitEntry(fileEntry: WebkitFileEntryNode): Promise<File | null> {
  return new Promise<File | null>((resolve) => {
    fileEntry.file(
      (fileObj) => resolve(fileObj),
      () => resolve(null)
    );
  });
}

async function readAllDirectoryEntries(reader: WebkitDirectoryReaderNode): Promise<WebkitEntryNode[]> {
  const allEntries: WebkitEntryNode[] = [];
  while (true) {
    const batch = await readSingleDirectoryBatch(reader);
    if (batch.length === 0) break;
    allEntries.push(...batch);
  }
  return allEntries;
}

function readSingleDirectoryBatch(reader: WebkitDirectoryReaderNode): Promise<WebkitEntryNode[]> {
  return new Promise<WebkitEntryNode[]>((resolve) => {
    reader.readEntries(
      (entries) => resolve(entries),
      () => resolve([])
    );
  });
}

interface TreeFolderResolutionContext {
  readonly pathCache: Map<string, string>;
  readonly childrenByParent: Map<string, Map<string, string>>;
}

export async function uploadRelativeFilesTree(
  api: DocSpaceApiClient,
  rootFolderId: string,
  items: readonly RelativeUploadFileItem[],
  onProgress?: (relPath: string, pct: number, done: boolean) => void,
  emptyDirPaths: readonly string[] = [],
  flattenToRoot = false,
  signal?: AbortSignal,
  hooks?: RelativeTreeUploadHooks
): Promise<number> {
  const ctx: TreeFolderResolutionContext = {
    pathCache: new Map<string, string>([["", rootFolderId]]),
    childrenByParent: new Map<string, Map<string, string>>()
  };
  if (!flattenToRoot) {
    const dirsOk = await createEmptyRelativeDirectories(api, ctx, rootFolderId, emptyDirPaths, signal, hooks);
    if (!dirsOk) return 0;
  }
  let uploadedCount = 0;
  for (const item of items) {
    if (signal?.aborted) break;
    const relPath = (item.relativePath || item.file.name).replace(/\\/g, "/");
    if (isIgnoredSystemUploadFileName(item.file.name) || isIgnoredSystemUploadFileName(relPath)) continue;
    const outcome = await uploadSingleRelativeTreeItem(api, ctx, rootFolderId, item, relPath, flattenToRoot, onProgress, signal, hooks);
    if (outcome === "aborted") break;
    if (outcome === "uploaded") uploadedCount += 1;
  }
  return uploadedCount;
}

async function createEmptyRelativeDirectories(
  api: DocSpaceApiClient,
  ctx: TreeFolderResolutionContext,
  rootFolderId: string,
  emptyDirPaths: readonly string[],
  signal?: AbortSignal,
  hooks?: RelativeTreeUploadHooks
): Promise<boolean> {
  for (const emptyPath of emptyDirPaths) {
    if (signal?.aborted) return false;
    const dirSegments = emptyPath.replace(/\\/g, "/").split("/").filter(Boolean);
    try {
      await ensureRelativeFolderChain(api, ctx, rootFolderId, dirSegments, signal, hooks?.onCreatedAny);
    } catch (dirErr: unknown) {
      if (isTreeUploadAborted(dirErr, signal)) return false;
      if (hooks?.onItemError) hooks.onItemError(emptyPath, dirErr);
      else notifyRequestError(dirErr);
    }
  }
  return true;
}

async function uploadSingleRelativeTreeItem(
  api: DocSpaceApiClient,
  ctx: TreeFolderResolutionContext,
  rootFolderId: string,
  item: RelativeUploadFileItem,
  relPath: string,
  flattenToRoot: boolean,
  onProgress?: (relPath: string, pct: number, done: boolean) => void,
  signal?: AbortSignal,
  hooks?: RelativeTreeUploadHooks
): Promise<"uploaded" | "failed" | "aborted"> {
  const segments = relPath.split("/").filter(Boolean);
  const dirSegments = flattenToRoot ? [] : segments.slice(0, -1);
  let targetFolderId = rootFolderId;
  try {
    targetFolderId = await ensureRelativeFolderChain(api, ctx, rootFolderId, dirSegments, signal, hooks?.onCreatedAny);
  } catch (chainErr: unknown) {
    if (isTreeUploadAborted(chainErr, signal)) return "aborted";
    if (hooks?.onItemError) hooks.onItemError(relPath, chainErr);
    else notifyRequestError(chainErr);
    return "failed";
  }
  if (signal?.aborted) return "aborted";
  onProgress?.(relPath, 0, false);
  try {
    await api.uploadFileInChunks(targetFolderId, item.file, "duplicate", (pct) => onProgress?.(relPath, pct, false), signal);
    onProgress?.(relPath, 100, true);
    hooks?.onCreatedAny?.();
    return "uploaded";
  } catch (uploadErr: unknown) {
    if (isTreeUploadAborted(uploadErr, signal)) return "aborted";
    if (hooks?.onItemError) hooks.onItemError(relPath, uploadErr);
    else notifyRequestError(uploadErr);
    return "failed";
  }
}

async function loadCachedSubfoldersMap(
  api: DocSpaceApiClient,
  ctx: TreeFolderResolutionContext,
  parentId: string
): Promise<Map<string, string>> {
  const cachedChildren = ctx.childrenByParent.get(parentId);
  if (cachedChildren) return cachedChildren;
  const listing = await api.listFolder(parentId).catch(() => null);
  const childMap = new Map<string, string>();
  for (const folderItem of listing?.folders ?? []) {
    childMap.set(folderItem.title.toLowerCase(), folderItem.id);
  }
  ctx.childrenByParent.set(parentId, childMap);
  return childMap;
}

async function ensureRelativeFolderChain(
  api: DocSpaceApiClient,
  ctx: TreeFolderResolutionContext,
  rootFolderId: string,
  dirSegments: readonly string[],
  signal?: AbortSignal,
  onCreatedAny?: () => void
): Promise<string> {
  let parentId = rootFolderId;
  let pathKey = "";
  for (const seg of dirSegments) {
    if (signal?.aborted) throw new DocSpaceApiError(499, "UPLOAD_CANCELLED", "Upload cancelled");
    pathKey = pathKey ? `${pathKey}/${seg}` : seg;
    const cached = ctx.pathCache.get(pathKey);
    if (cached) {
      parentId = cached;
      continue;
    }
    const childrenMap = await loadCachedSubfoldersMap(api, ctx, parentId);
    const lowerSeg = seg.toLowerCase();
    const existingId = childrenMap.get(lowerSeg);
    if (existingId) {
      ctx.pathCache.set(pathKey, existingId);
      parentId = existingId;
      continue;
    }
    const created = await api.createSubfolder(parentId, seg);
    onCreatedAny?.();
    childrenMap.set(lowerSeg, created.id);
    if (!ctx.childrenByParent.has(created.id)) {
      ctx.childrenByParent.set(created.id, new Map<string, string>());
    }
    ctx.pathCache.set(pathKey, created.id);
    parentId = created.id;
  }
  return parentId;
}

interface MergedTemplateItem {
  readonly file: FileEntry;
  readonly sourceKind: "personal" | "public";
}

function trTemplateText(key: string, zhText: string, enText: string): string {
  const val = t(key);
  if (val !== key) return val;
  return getLocale() === "en-US" ? enText : zhText;
}

function mergeDeduplicatedTemplateItems(
  personalFiles: readonly FileEntry[],
  publicFiles: readonly FileEntry[]
): MergedTemplateItem[] {
  const seenIds = new Set<string>();
  const merged: MergedTemplateItem[] = [];
  for (const tpl of personalFiles) {
    if (seenIds.has(tpl.id)) continue;
    seenIds.add(tpl.id);
    merged.push({ file: tpl, sourceKind: "personal" });
  }
  for (const tpl of publicFiles) {
    if (seenIds.has(tpl.id)) continue;
    seenIds.add(tpl.id);
    merged.push({ file: tpl, sourceKind: "public" });
  }
  return merged;
}

let isTemplateModalOpening = false;

export async function openCreateFromTemplateModal(
  api: DocSpaceApiClient,
  targetFolderId: string,
  onCreatedFile: (file: FileEntry) => void
): Promise<void> {
  if (isTemplateModalOpening) return;
  if (typeof document !== "undefined" && document.querySelector('.ds-modal-backdrop[data-template-picker="1"]')) {
    return;
  }
  isTemplateModalOpening = true;
  const { backdrop, modal, closeBtn } = createStandardModalShell(t("docspace.admin.createFromTemplateTitle"), {
    widthPx: 540,
    closeOnBackdrop: true
  });
  backdrop.dataset.templatePicker = "1";
  const contentSlot = Object.assign(document.createElement("div"), { className: "ds-modal-form-stack" });
  const loadingEl = Object.assign(document.createElement("div"), {
    className: "ds-stage-loading",
    textContent: t("docspace.r11.templatesLoadingHint")
  });
  contentSlot.appendChild(loadingEl);
  const actions = buildTemplatePickerCancelActions(backdrop);
  modal.append(contentSlot, actions);
  queueMicrotask(() => closeBtn.focus());

  try {
    const templates = await fetchMergedTemplatesForPicker(api);
    if (!backdrop.isConnected) return;
    populateTemplatePickerSlot(contentSlot, backdrop, api, templates, targetFolderId, onCreatedFile);
    queueMicrotask(() => (contentSlot.querySelector<HTMLButtonElement>(".ds-list-stack button") ?? closeBtn).focus());
  } finally {
    isTemplateModalOpening = false;
  }
}

function buildTemplatePickerCancelActions(backdrop: HTMLElement): HTMLElement {
  const actions = document.createElement("div");
  actions.className = "ds-modal-actions";
  const cancelBtn = Object.assign(document.createElement("button"), {
    type: "button" as const,
    className: "ds-btn ds-btn-ghost",
    textContent: t("docspace.actions.cancel")
  });
  cancelBtn.addEventListener("click", () => backdrop.remove());
  actions.appendChild(cancelBtn);
  return actions;
}

async function fetchMergedTemplatesForPicker(api: DocSpaceApiClient): Promise<MergedTemplateItem[]> {
  const emptyListing: FolderListing = { folders: [], files: [], breadcrumbs: [] };
  const [personalListing, publicListing] = await Promise.all([
    api.querySection("@templates").catch(() => emptyListing),
    api.querySection("@defaulttemplates").catch(() => emptyListing)
  ]);
  return mergeDeduplicatedTemplateItems(personalListing.files, publicListing.files);
}

function populateTemplatePickerSlot(
  contentSlot: HTMLElement,
  backdrop: HTMLElement,
  api: DocSpaceApiClient,
  templates: readonly MergedTemplateItem[],
  targetFolderId: string,
  onCreatedFile: (file: FileEntry) => void
): void {
  contentSlot.replaceChildren();
  if (templates.length === 0) {
    const empty = document.createElement("div");
    empty.className = "ds-section-empty-box";
    empty.textContent = trTemplateText("docspace.r6.noTemplatesAvailableHint", "暂无可用的个人或公共模板", "No personal or public templates available");
    contentSlot.appendChild(empty);
    return;
  }
  appendTemplatePickerRows(contentSlot, backdrop, api, templates, targetFolderId, onCreatedFile);
}

function appendTemplatePickerRows(
  container: HTMLElement,
  backdrop: HTMLElement,
  api: DocSpaceApiClient,
  templates: readonly MergedTemplateItem[],
  targetFolderId: string,
  onCreatedFile: (file: FileEntry) => void
): void {
  const list = document.createElement("div");
  list.className = "ds-list-stack";
  for (const entry of templates) {
    const row = document.createElement("div");
    row.className = "ds-kv-row";
    const metaWrap = Object.assign(document.createElement("div"), { className: "ds-entry-meta" });
    const titleSpan = Object.assign(document.createElement("span"), { textContent: entry.file.title });
    const sourceTag = Object.assign(document.createElement("span"), {
      className: "ds-pin-badge",
      textContent: entry.sourceKind === "personal"
        ? trTemplateText("docspace.r6.tplSourcePersonal", "个人模板", "Personal")
        : trTemplateText("docspace.r6.tplSourcePublic", "公共模板", "Public")
    });
    metaWrap.append(titleSpan, sourceTag);
    const useBtn = Object.assign(document.createElement("button"), {
      type: "button" as const,
      className: "ds-btn ds-btn-primary",
      textContent: t("docspace.admin.useTemplateBtn")
    });
    useBtn.addEventListener("click", () => {
      backdrop.remove();
      promptInstantiateTemplateFile(api, entry.file, targetFolderId, onCreatedFile);
    });
    row.append(metaWrap, useBtn);
    list.appendChild(row);
  }
  container.appendChild(list);
}

export function promptInstantiateTemplateFile(
  api: DocSpaceApiClient,
  tpl: FileEntry,
  targetFolderId: string,
  onCreatedFile: (file: FileEntry) => void
): void {
  const cleanFolderId = targetFolderId.trim();
  if (!cleanFolderId) {
    openWritableFolderForTemplate(api, tpl, onCreatedFile);
    return;
  }
  void ensureWritableTargetAndOpenTitleModal(api, tpl, cleanFolderId, onCreatedFile);
}

function openWritableFolderForTemplate(
  api: DocSpaceApiClient,
  tpl: FileEntry,
  onCreatedFile: (file: FileEntry) => void
): void {
  openFolderPickerModal(
    api,
    trTemplateText("docspace.r6.selectTemplateSaveFolderTitle", "选择新文档保存目录", "Select Destination Folder"),
    t("docspace.actions.confirm"),
    async (chosenFolderId) => {
      const listing = await api.listFolder(chosenFolderId);
      if (!isListingTargetWritable(listing)) {
        throw new Error(t("docspace.r11.targetFolderReadonlyError"));
      }
      openTemplateTitleModal(api, tpl, chosenFolderId, onCreatedFile);
    }
  );
}

async function ensureWritableTargetAndOpenTitleModal(
  api: DocSpaceApiClient,
  tpl: FileEntry,
  targetFolderId: string,
  onCreatedFile: (file: FileEntry) => void
): Promise<void> {
  const listing = await api.listFolder(targetFolderId).catch(() => null);
  if (listing && !isListingTargetWritable(listing)) {
    showDocSpaceToast(t("docspace.r11.targetFolderReadonlyError"), true);
    openWritableFolderForTemplate(api, tpl, onCreatedFile);
    return;
  }
  openTemplateTitleModal(api, tpl, targetFolderId, onCreatedFile);
}

function isListingTargetWritable(listing: FolderListing): boolean {
  if (!listing.currentFolder) return true;
  if (listing.currentFolder.folderType === "trash_root") return false;
  return Boolean(listing.currentFolder.capabilities?.canCreateContent);
}

function resolveTemplateCandidateFileName(tpl: FileEntry, rawInputTitle: string): string {
  const baseTitle = rawInputTitle.trim() || tpl.title;
  const tplExt = (tpl.ext || "").trim().replace(/^\.+/, "");
  if (!tplExt) return baseTitle;
  const suffix = `.${tplExt}`;
  if (baseTitle.toLowerCase().endsWith(suffix.toLowerCase())) return baseTitle;
  return `${baseTitle}${suffix}`;
}

function buildUniqueTemplateCopyName(candidateTitle: string, existingFiles: readonly FileEntry[]): string {
  const lowerNames = new Set(existingFiles.map((fileItem) => fileItem.title.toLowerCase()));
  if (!lowerNames.has(candidateTitle.toLowerCase())) return candidateTitle;
  const dotIdx = candidateTitle.lastIndexOf(".");
  const stem = dotIdx > 0 ? candidateTitle.slice(0, dotIdx) : candidateTitle;
  const extPart = dotIdx > 0 ? candidateTitle.slice(dotIdx) : "";
  for (let seq = 1; seq <= 999; seq += 1) {
    const nextName = `${stem} (${seq})${extPart}`;
    if (!lowerNames.has(nextName.toLowerCase())) return nextName;
  }
  return `${stem} (${Date.now()})${extPart}`;
}

function openTemplateTitleModal(
  api: DocSpaceApiClient,
  tpl: FileEntry,
  targetFolderId: string,
  onCreatedFile: (file: FileEntry) => void
): void {
  openSingleInputModal(
    t("docspace.admin.createFromTemplateTitle"),
    t("docspace.actions.colName"),
    tpl.title,
    tpl.title,
    async (newTitle) => {
      await instantiateTemplateWithConflictGuard(api, tpl, targetFolderId, newTitle, onCreatedFile);
    }
  );
}

async function instantiateTemplateWithConflictGuard(
  api: DocSpaceApiClient,
  tpl: FileEntry,
  targetFolderId: string,
  rawTitle: string,
  onCreatedFile: (file: FileEntry) => void
): Promise<void> {
  const listing = await api.listFolder(targetFolderId).catch(() => null);
  if (listing && !isListingTargetWritable(listing)) {
    throw new Error(t("docspace.r11.targetFolderReadonlyError"));
  }
  const cleanTitle = rawTitle.trim() || tpl.title;
  const candidateName = resolveTemplateCandidateFileName(tpl, cleanTitle);
  const existingFiles = listing?.files ?? [];
  const existingDup = existingFiles.find(
    (item) => item.title.toLowerCase() === candidateName.toLowerCase() || item.title.toLowerCase() === cleanTitle.toLowerCase()
  );
  let strategy: UploadConflictStrategy = "duplicate";
  let finalTitle = cleanTitle;
  if (existingDup) {
    const modalChoice = await promptConflictStrategyModal(existingDup.title);
    if (modalChoice === "skip" || modalChoice === "cancel") return;
    strategy = modalChoice;
    finalTitle = strategy === "duplicate" ? buildUniqueTemplateCopyName(candidateName, existingFiles) : existingDup.title;
  }
  const created = await api.request<FileEntry>(
    "POST",
    `/api/v1/files/${encodeURIComponent(tpl.id)}/create-from-template`,
    { targetFolderId, title: finalTitle, conflictStrategy: strategy }
  );
  onCreatedFile(created);
}
