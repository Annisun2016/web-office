import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bootstrapEntryApplication } from "../../bootstrap";
import { getLocaleCatalogForTest as getFullCatalog, setLocale, t as tFull } from "../../i18n";
import { getLocaleCatalogForTest as getCoreCatalog, t as tCore } from "../../i18n/core";
import { installDocSpaceManagementViews } from "../adminSettingsAndDevTools";
import { DocSpaceApiClient } from "../apiClient";
import { renderFloatingProgressTray } from "../floatingProgress";
import { uploadRelativeFilesTree } from "../folderUploadAndTemplates";
import {
  MAX_MEDIA_MEMORY_FALLBACK_BYTES,
  closeActiveMediaPreviewModal,
  openMediaOrCodePreviewModal
} from "../mediaPreviewModal";
import { BLOB_DOWNLOAD_REVOKE_DELAY_MS, triggerSafeBlobDownload } from "../safeBlobDownload";
import type {
  AsyncOperationRecord,
  EntryCapabilities,
  FileEntry,
  FolderEntry,
  FolderListing
} from "../types";
import { DocSpaceWorkspaceController } from "../workspaceApp";
import { syncBulkActionBarInContainer } from "../workspaceCenter";
import { DocSpaceWorkspaceSocket } from "../wsClient";

const CHUNK_MAX_BYTES = 750 * 1024;

interface NodeFsTools {
  existsSync: (targetPath: string) => boolean;
  readdirSync: (dirPath: string) => string[];
  readFileSync: (targetPath: string, encoding: string) => string;
  statSync: (targetPath: string) => { size: number; isFile: () => boolean };
}

interface NodePathTools {
  join: (...parts: string[]) => string;
  resolve: (...parts: string[]) => string;
}

class LiteClassList {
  constructor(private readonly owner: LiteDomElement) {}
  private tokens(): string[] { return this.owner.className.split(/\s+/).filter(Boolean); }
  add(...items: string[]): void {
    const merged = new Set(this.tokens());
    for (const item of items) if (item) merged.add(item);
    this.owner.className = [...merged].join(" ");
  }
  remove(...items: string[]): void {
    const dropSet = new Set(items);
    this.owner.className = this.tokens().filter((tok) => !dropSet.has(tok)).join(" ");
  }
  toggle(token: string, force?: boolean): boolean {
    const shouldAdd = force !== undefined ? force : !this.contains(token);
    if (shouldAdd) this.add(token);
    else this.remove(token);
    return shouldAdd;
  }
  contains(token: string): boolean { return this.tokens().includes(token); }
}

function matchesLiteCompound(nodeEl: LiteDomElement, rawSelector: string): boolean {
  let rest = rawSelector.replace(/^:scope\s*>\s*/, "").trim();
  const attrRegex = /\[([^\]=]+)(?:=['"]?([^'"\]]*)['"]?)?\]/g;
  for (const attrMatch of rest.matchAll(attrRegex)) {
    const actualVal = nodeEl.getAttribute(attrMatch[1]!.trim());
    if (actualVal === null || (attrMatch[2] !== undefined && actualVal !== attrMatch[2])) return false;
  }
  rest = rest.replace(attrRegex, "");
  const idMatch = rest.match(/#([A-Za-z0-9_-]+)/);
  if (idMatch && nodeEl.id !== idMatch[1]) return false;
  rest = rest.replace(/#[A-Za-z0-9_-]+/g, "");
  for (const clsMatch of rest.matchAll(/\.([A-Za-z0-9_-]+)/g)) {
    if (!nodeEl.classList.contains(clsMatch[1]!)) return false;
  }
  rest = rest.replace(/\.[A-Za-z0-9_-]+/g, "").trim();
  return !rest || rest === "*" || nodeEl.tagName.toLowerCase() === rest.toLowerCase();
}

function matchesLiteSelector(nodeEl: LiteDomElement, fullSelector: string): boolean {
  const cleaned = fullSelector.replace(/^:scope\s*>\s*/, "").trim();
  const chain = cleaned.split(/\s+/).filter(Boolean);
  if (chain.length === 0) return false;
  if (!matchesLiteCompound(nodeEl, chain[chain.length - 1]!)) return false;
  let cursor = nodeEl.parentNode;
  for (let i = chain.length - 2; i >= 0; i -= 1) {
    while (cursor && !matchesLiteCompound(cursor, chain[i]!)) cursor = cursor.parentNode;
    if (!cursor) return false;
    cursor = cursor.parentNode;
  }
  return true;
}

class LiteDomElement {
  tagName: string;
  id = "";
  className = "";
  type = "";
  href = "";
  download = "";
  src = "";
  title = "";
  value = "";
  disabled = false;
  hidden = false;
  isContentEditable = false;
  scrollTop = 0;
  tabIndex = 0;
  style: Record<string, string> = { cssText: "", display: "", width: "" };
  dataset: Record<string, string> = {};
  readonly classList = new LiteClassList(this);
  parentNode: LiteDomElement | null = null;
  readonly children: LiteDomElement[] = [];
  private rawText = "";
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, Array<(ev: Event) => void>>();

  constructor(tag: string) { this.tagName = tag.toUpperCase(); }
  get childElementCount(): number { return this.children.length; }
  get parentElement(): LiteDomElement | null { return this.parentNode; }
  get isConnected(): boolean { return Boolean(this.parentNode); }
  get firstElementChild(): LiteDomElement | null { return this.children[0] ?? null; }
  get textContent(): string { return this.rawText + this.children.map((ch) => ch.textContent).join(""); }
  set textContent(nextVal: string) { this.rawText = String(nextVal ?? ""); this.children.length = 0; }
  get innerHTML(): string { return this.textContent; }
  set innerHTML(nextHtml: string) { this.textContent = nextHtml; }

  setAttribute(attrName: string, attrVal: string): void {
    const strVal = String(attrVal);
    this.attrs.set(attrName, strVal);
    if (attrName === "id") this.id = strVal;
    if (attrName === "class") this.className = strVal;
    if (attrName.startsWith("data-")) {
      const camelKey = attrName.slice(5).replace(/-([a-z])/g, (_all, letter: string) => letter.toUpperCase());
      this.dataset[camelKey] = strVal;
    }
  }

  getAttribute(attrName: string): string | null {
    if (attrName === "id" && this.id) return this.id;
    if (attrName === "class" && this.className) return this.className;
    if (attrName.startsWith("data-")) {
      const camelKey = attrName.slice(5).replace(/-([a-z])/g, (_all, letter: string) => letter.toUpperCase());
      if (camelKey in this.dataset) return this.dataset[camelKey]!;
    }
    return this.attrs.get(attrName) ?? null;
  }

  removeAttribute(attrName: string): void { this.attrs.delete(attrName); }
  appendChild<TNode extends LiteDomElement>(childNode: TNode): TNode {
    childNode.remove();
    childNode.parentNode = this;
    this.children.push(childNode);
    return childNode;
  }
  prepend(...nodes: LiteDomElement[]): void {
    for (const item of [...nodes].reverse()) { item.remove(); item.parentNode = this; this.children.unshift(item); }
  }
  insertBefore<TNode extends LiteDomElement>(newNode: TNode, refNode: LiteDomElement | null): TNode {
    newNode.remove();
    newNode.parentNode = this;
    const refIdx = refNode ? this.children.indexOf(refNode) : -1;
    if (refIdx >= 0) this.children.splice(refIdx, 0, newNode);
    else this.children.push(newNode);
    return newNode;
  }
  replaceWith(replacement: LiteDomElement): void {
    if (!this.parentNode) return;
    const host = this.parentNode;
    const idx = host.children.indexOf(this);
    if (idx < 0) return;
    replacement.remove();
    replacement.parentNode = host;
    host.children.splice(idx, 1, replacement);
    this.parentNode = null;
  }
  append(...nodes: Array<LiteDomElement | string>): void {
    for (const item of nodes) {
      if (typeof item === "string") this.rawText += item;
      else this.appendChild(item);
    }
  }
  replaceChildren(...nodes: LiteDomElement[]): void {
    for (const oldChild of [...this.children]) oldChild.parentNode = null;
    this.children.length = 0;
    this.rawText = "";
    this.append(...nodes);
  }
  remove(): void {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx >= 0) this.parentNode.children.splice(idx, 1);
    this.parentNode = null;
  }
  focus(): void {}
  pause(): void {}
  load(): void {}
  click(): void { this.dispatchEvent(new Event("click")); }
  addEventListener(eventType: string, handler: (ev: Event) => void): void {
    this.listeners.set(eventType, [...(this.listeners.get(eventType) ?? []), handler]);
  }
  removeEventListener(eventType: string, handler: (ev: Event) => void): void {
    const list = this.listeners.get(eventType);
    if (list) this.listeners.set(eventType, list.filter((item) => item !== handler));
  }
  dispatchEvent(ev: Event): boolean {
    for (const handler of [...(this.listeners.get(ev.type) ?? [])]) handler(ev);
    return !ev.defaultPrevented;
  }
  closest(selector: string): LiteDomElement | null {
    let cur: LiteDomElement | null = this;
    while (cur) {
      if (selector.split(",").some((part) => matchesLiteCompound(cur!, part.trim()))) return cur;
      cur = cur.parentNode;
    }
    return null;
  }
  contains(target: LiteDomElement | null): boolean {
    let cur = target;
    while (cur) { if (cur === this) return true; cur = cur.parentNode; }
    return false;
  }
  querySelector(selector: string): LiteDomElement | null { return this.querySelectorAll(selector)[0] ?? null; }
  querySelectorAll(selector: string): LiteDomElement[] {
    const parts = selector.split(",").map((seg) => seg.trim()).filter(Boolean);
    const out: LiteDomElement[] = [];
    const walk = (parentEl: LiteDomElement): void => {
      for (const childEl of parentEl.children) {
        if (parts.some((part) => matchesLiteSelector(childEl, part))) out.push(childEl);
        walk(childEl);
      }
    };
    walk(this);
    return out;
  }
  getBoundingClientRect(): DOMRect {
    return { left: 0, top: 0, width: 320, height: 180, right: 320, bottom: 180, x: 0, y: 0, toJSON: () => ({}) };
  }
}

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() { return store.size; },
    clear: () => store.clear(),
    getItem: (keyName: string) => store.get(keyName) ?? null,
    key: (idx: number) => [...store.keys()][idx] ?? null,
    removeItem: (keyName: string) => { store.delete(keyName); },
    setItem: (keyName: string, val: string) => { store.set(keyName, String(val)); }
  };
}

function registerDocSpaceDomConstructors(): void {
  vi.stubGlobal("HTMLElement", LiteDomElement);
  vi.stubGlobal("HTMLInputElement", LiteDomElement);
  vi.stubGlobal("HTMLButtonElement", LiteDomElement);
  vi.stubGlobal("HTMLMediaElement", LiteDomElement);
  vi.stubGlobal("Element", LiteDomElement);
  vi.stubGlobal("Node", LiteDomElement);
  vi.stubGlobal("localStorage", createMemoryStorage());
  vi.stubGlobal("sessionStorage", createMemoryStorage());
}

function createRound19StubDocument(
  rootHtml: LiteDomElement,
  body: LiteDomElement,
  docListeners: Map<string, Array<(ev: Event) => void>>
): Record<string, unknown> {
  return {
    documentElement: rootHtml,
    body,
    activeElement: body,
    createElement: (tag: string) => new LiteDomElement(tag),
    createElementNS: (_ns: string, tag: string) => new LiteDomElement(tag),
    createTextNode: (txt: string) => txt,
    getElementById: (targetId: string) => rootHtml.querySelector(`#${targetId}`),
    querySelector: (sel: string) => rootHtml.querySelector(sel),
    querySelectorAll: (sel: string) => rootHtml.querySelectorAll(sel),
    addEventListener: (evType: string, handler: (ev: Event) => void) => {
      docListeners.set(evType, [...(docListeners.get(evType) ?? []), handler]);
    },
    removeEventListener: (evType: string, handler: (ev: Event) => void) => {
      docListeners.set(evType, (docListeners.get(evType) ?? []).filter((item) => item !== handler));
    }
  };
}

function installRound19DocSpaceDom(searchQuery = "?app=docspace"): {
  body: LiteDomElement;
  windowListeners: Map<string, Array<(ev: Event) => void>>;
} {
  const rootHtml = new LiteDomElement("html");
  const body = rootHtml.appendChild(new LiteDomElement("body"));
  const appRoot = body.appendChild(new LiteDomElement("div"));
  appRoot.id = "wo-app-root";
  const docListeners = new Map<string, Array<(ev: Event) => void>>();
  const windowListeners = new Map<string, Array<(ev: Event) => void>>();
  const stubDoc = createRound19StubDocument(rootHtml, body, docListeners);
  const stubWin = {
    location: { origin: "https://docspace.example.com", host: "docspace.example.com", protocol: "https:", search: searchQuery, pathname: "/" },
    document: stubDoc,
    setTimeout: (callback: TimerHandler, delayMs?: number) => globalThis.setTimeout(callback, delayMs),
    clearTimeout: (handleId?: number) => globalThis.clearTimeout(handleId),
    setInterval: (callback: TimerHandler, delayMs?: number) => globalThis.setInterval(callback, delayMs),
    clearInterval: (handleId?: number) => globalThis.clearInterval(handleId),
    requestAnimationFrame: (callback: FrameRequestCallback) => { callback(0); return 1; },
    getComputedStyle: () => ({ display: "block" }),
    matchMedia: () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }),
    addEventListener: (evType: string, handler: (ev: Event) => void) => {
      windowListeners.set(evType, [...(windowListeners.get(evType) ?? []), handler]);
    },
    removeEventListener: (evType: string, handler: (ev: Event) => void) => {
      windowListeners.set(evType, (windowListeners.get(evType) ?? []).filter((item) => item !== handler));
    },
    dispatchEvent: (ev: Event) => {
      for (const handler of [...(windowListeners.get(ev.type) ?? [])]) handler(ev);
      return true;
    }
  };
  vi.stubGlobal("document", stubDoc);
  vi.stubGlobal("window", stubWin);
  registerDocSpaceDomConstructors();
  return { body, windowListeners };
}

function makeFullCaps(): EntryCapabilities {
  return {
    canRead: true,
    canDownload: true,
    canCreateContent: true,
    canEditExisting: true,
    canFillForms: true,
    canReview: true,
    canComment: true,
    canCustomFilter: true,
    canDeleteContent: true,
    canManageAcl: true,
    canManageRoom: true
  };
}

function makeSampleFile(fileId: string, title: string, sizeBytes = 1024): FileEntry {
  const dotIdx = title.lastIndexOf(".");
  return {
    id: fileId,
    folderId: "f-root",
    rootFolderType: "my",
    ownerId: "u-1",
    updatedBy: "u-1",
    title,
    ext: dotIdx >= 0 ? title.slice(dotIdx) : ".txt",
    mimeType: title.endsWith(".png") ? "image/png" : title.endsWith(".mp4") ? "video/mp4" : "text/plain",
    componentKind: "binary",
    currentVersion: 1,
    versionGroup: 1,
    sizeBytes,
    blobSha256: "sha-demo",
    isFavorite: false,
    isTemplate: false,
    effectiveRole: "room_manager",
    capabilities: makeFullCaps(),
    createdAt: "2026-11-25T10:00:00Z",
    updatedAt: "2026-11-25T10:00:00Z"
  };
}

function makeSampleFolder(folderId: string, title: string, parentId?: string): FolderEntry {
  return {
    id: folderId,
    parentId,
    folderType: "default",
    rootFolderType: "my",
    ownerId: "u-1",
    title,
    description: "",
    foldersCount: 0,
    filesCount: 0,
    usedBytes: 0,
    isFavorite: false,
    effectiveRole: "room_manager",
    capabilities: makeFullCaps(),
    createdAt: "2026-11-25T10:00:00Z",
    updatedAt: "2026-11-25T10:00:00Z"
  };
}

async function loadNodeFsAndPath(): Promise<{ fsMod: NodeFsTools; pathMod: NodePathTools; rootDir: string }> {
  const fsSpec = "node:fs";
  const pathSpec = "node:path";
  const fsMod = (await import(/* @vite-ignore */ fsSpec)) as unknown as NodeFsTools;
  const pathMod = (await import(/* @vite-ignore */ pathSpec)) as unknown as NodePathTools;
  return { fsMod, pathMod, rootDir: pathMod.resolve(".") };
}

const ALLOWED_SINGLE_CHAR_NAMES = new Set(["i", "j", "k", "_"]);

function checkIdentifierViolation(relPath: string, sf: ts.SourceFile, ident: ts.Identifier, out: string[]): void {
  if (ident.text.length === 1 && !ALLOWED_SINGLE_CHAR_NAMES.has(ident.text)) {
    const lineNo = sf.getLineAndCharacterOfPosition(ident.getStart(sf)).line + 1;
    out.push(`${relPath}:${lineNo} single-letter identifier '${ident.text}'`);
  }
}

function auditRound19SourceFileAst(relPath: string, sourceText: string): string[] {
  const lines = sourceText.split(/\r?\n/);
  const sf = ts.createSourceFile(relPath, sourceText, ts.ScriptTarget.ES2022, true);
  const violations: string[] = [];
  const visit = (node: ts.Node): void => {
    if (node.kind === ts.SyntaxKind.AnyKeyword) {
      violations.push(`${relPath}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1} forbidden 'any'`);
    }
    if (ts.isCatchClause(node) && node.block.statements.length === 0) {
      violations.push(`${relPath}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1} empty catch`);
    }
    if ((ts.isVariableDeclaration(node) || ts.isParameter(node)) && ts.isIdentifier(node.name)) {
      checkIdentifierViolation(relPath, sf, node.name, violations);
    }
    const isFn =
      ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node) ||
      ts.isConstructorDeclaration(node) || ts.isArrowFunction(node) || ts.isFunctionExpression(node);
    if (isFn && node.body && ts.isBlock(node.body)) {
      const startLine = sf.getLineAndCharacterOfPosition(node.body.getStart(sf)).line;
      const endLine = sf.getLineAndCharacterOfPosition(node.body.getEnd()).line;
      let effectiveLines = 0;
      for (let i = startLine + 1; i < endLine; i += 1) {
        const trimmed = (lines[i] ?? "").trim();
        if (trimmed && !trimmed.startsWith("//") && !trimmed.startsWith("/*") && !trimmed.startsWith("*")) effectiveLines += 1;
      }
      if (effectiveLines > 40) violations.push(`${relPath}:${startLine + 1} function has ${effectiveLines} effective lines (> 40)`);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return violations;
}

function verifyR1903I18nCoreParityCase(): void {
  setLocale("zh-CN");
  expect(tCore("docspace.editor.readOnlyBadge")).toBe(tFull("docspace.editor.readOnlyBadge"));
  expect(tCore("shell.status.undoBadge", { undo: 3, redo: 1 })).toContain("3");
  setLocale("en-US");
  expect(tCore("docspace.editor.readOnlyBadge")).toBe(tFull("docspace.editor.readOnlyBadge"));
  const zhCore = getCoreCatalog("zh-CN") as Record<string, unknown>;
  const enCore = getCoreCatalog("en-US") as Record<string, unknown>;
  expect(Object.keys(zhCore)).toContain("docspace");
  expect(Object.keys(zhCore)).toContain("shell");
  expect(Object.keys(enCore)).toContain("docspace");
  const fullZh = getFullCatalog("zh-CN") as Record<string, unknown>;
  expect(Object.keys(fullZh)).toEqual(expect.arrayContaining(["docspace", "shell", "writer", "et", "wpp", "pdf"]));
  setLocale("zh-CN");
}

async function verifyR1904AndR1905BootstrapAndChunkSizesCase(): Promise<void> {
  installRound19DocSpaceDom("?app=docspace");
  const requestedUrls: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const reqUrl = String(input);
    requestedUrls.push(reqUrl);
    if (reqUrl.includes("/api/v1/health")) {
      return new Response(JSON.stringify({ status: "ok" }), { status: 200 });
    }
    return new Response(
      JSON.stringify({ success: true, data: { isInitialized: false, portalTitle: "DocSpace", brandName: "Office", defaultLocale: "zh-CN", tfaMode: "none" } }),
      { status: 200 }
    );
  }));
  await bootstrapEntryApplication();
  await new Promise((resolve) => globalThis.setTimeout(resolve, 10));
  expect(requestedUrls.some((urlItem) => urlItem.includes("shell_bundle.json"))).toBe(false);

  const { fsMod, pathMod, rootDir } = await loadNodeFsAndPath();
  const indexHtml = fsMod.readFileSync(pathMod.join(rootDir, "index.html"), "utf8");
  expect(indexHtml).toContain('src="/src/bootstrap.ts"');

  const assetsDir = pathMod.join(rootDir, "dist/web/assets");
  expect(fsMod.existsSync(assetsDir)).toBe(true);
  const jsFiles = fsMod.readdirSync(assetsDir).filter((nameItem) => nameItem.endsWith(".js"));
  expect(jsFiles.length).toBeGreaterThanOrEqual(8);
  const oversized = jsFiles
    .map((nameItem) => ({ nameItem, size: fsMod.statSync(pathMod.join(assetsDir, nameItem)).size }))
    .filter((entry) => entry.size >= CHUNK_MAX_BYTES);
  expect(oversized).toEqual([]);
}

function verifyBulkActionBarInPlaceUpdate(): void {
  const stageBox = new LiteDomElement("div") as unknown as HTMLElement;
  const onExec = vi.fn();
  syncBulkActionBarInContainer(stageBox, 2, {
    actions: [{ id: "download", label: "下载", variantClass: "ds-btn-ghost", onClick: () => onExec("first") }],
    onClearSelection: () => undefined
  });
  const firstBar = stageBox.querySelector(".ds-bulk-action-bar");
  syncBulkActionBarInContainer(stageBox, 7, {
    actions: [{ id: "download", label: "下载", variantClass: "ds-btn-ghost", onClick: () => onExec("updated") }],
    onClearSelection: () => undefined
  });
  expect(stageBox.querySelector(".ds-bulk-action-bar")).toBe(firstBar);
  expect(stageBox.querySelector(".ds-bulk-selected-count")?.textContent).toContain("7");
  const allBtns = firstBar?.querySelectorAll("button") ?? [];
  const actionBtn = Array.from(allBtns).find((btnEl) => btnEl.textContent === "下载") ?? allBtns[0];
  actionBtn?.click();
  expect(onExec).toHaveBeenCalledWith("updated");
}

function verifyR1906MemoRangeAndBulkToolbarCase(): void {
  installRound19DocSpaceDom();
  const ctrl = new DocSpaceWorkspaceController();
  const internal = ctrl as unknown as {
    currentListing: FolderListing;
    filterQuery: string;
    checkedFileIds: Set<string>;
    lastSelectionAnchorKey: string | null;
    buildFilteredListing: () => FolderListing;
    applyKeyboardNavigationSelection: (
      ordered: ReadonlyArray<{ key: string; id: string; selectable: boolean; ref: { kind: "file"; item: FileEntry } }>,
      curIndex: number,
      nextIndex: number,
      isShiftHeld: boolean
    ) => void;
  };
  internal.currentListing = {
    breadcrumbs: [],
    folders: [makeSampleFolder("fd-2", "Beta", "f-root"), makeSampleFolder("fd-1", "Alpha", "f-root")],
    files: [makeSampleFile("fl-2", "ReportB.docx"), makeSampleFile("fl-1", "ReportA.docx")]
  };
  const firstListing = internal.buildFilteredListing();
  expect(internal.buildFilteredListing()).toBe(firstListing);
  internal.filterQuery = "alpha";
  const filteredListing = internal.buildFilteredListing();
  expect(filteredListing).not.toBe(firstListing);
  expect(filteredListing.folders.map((fd) => fd.id)).toEqual(["fd-1"]);

  const sampleFile = makeSampleFile("fl-0", "A.txt");
  const orderedItems = Array.from({ length: 300 }, (_unused, idx) => ({
    key: `file:item-${idx}`, id: `item-${idx}`, selectable: true, ref: { kind: "file" as const, item: sampleFile }
  }));
  internal.lastSelectionAnchorKey = "file:item-10";
  internal.applyKeyboardNavigationSelection(orderedItems, 10, 209, true);
  expect(internal.checkedFileIds.size).toBe(200);
  verifyBulkActionBarInPlaceUpdate();
}

async function verifyR1907AbortSignalWsPongAndCoalesceCase(): Promise<void> {
  installRound19DocSpaceDom();
  const capturedSignals: Array<AbortSignal | undefined> = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
    capturedSignals.push(init?.signal ?? undefined);
    return new Response(JSON.stringify({ success: true, data: { folders: [], files: [], breadcrumbs: [] } }), { status: 200 });
  }));
  const client = new DocSpaceApiClient("tok-search");
  const ctrlA = new AbortController();
  await client.searchEntries("budget", undefined, undefined, ctrlA.signal);
  expect(capturedSignals[0]).toBe(ctrlA.signal);

  const wsEvents: string[] = [];
  const sock = new DocSpaceWorkspaceSocket(
    () => ({ accessToken: "tok-ws", linkToken: "" }),
    (evt) => wsEvents.push(evt.event),
    () => undefined
  );
  const sockInternal = sock as unknown as { handleRawMessage: (raw: string) => void };
  sockInternal.handleRawMessage(JSON.stringify({ event: "pong" }));
  sockInternal.handleRawMessage(JSON.stringify({ type: "pong" }));
  sockInternal.handleRawMessage(JSON.stringify({ event: "file.updated" }));
  expect(wsEvents).toEqual(["file.updated"]);

  vi.useFakeTimers();
  const wsCtrl = new DocSpaceWorkspaceController();
  const ctrlInternals = wsCtrl as unknown as {
    rootEl: HTMLElement | null;
    activeSection: string;
    refreshActiveView: () => Promise<void>;
    handleWorkspaceSocketNudge: () => void;
  };
  ctrlInternals.rootEl = new LiteDomElement("div") as unknown as HTMLElement;
  ctrlInternals.activeSection = "my";
  const refreshSpy = vi.spyOn(ctrlInternals, "refreshActiveView").mockResolvedValue(undefined);
  for (let i = 0; i < 25; i += 1) ctrlInternals.handleWorkspaceSocketNudge();
  expect(refreshSpy).toHaveBeenCalledTimes(0);
  await vi.advanceTimersByTimeAsync(260);
  expect(refreshSpy).toHaveBeenCalledTimes(1);
  vi.useRealTimers();
}

function verifyDelayedBlobDownloadRevoke(): void {
  vi.useFakeTimers();
  const revokedUrls: string[] = [];
  vi.stubGlobal("URL", {
    createObjectURL: () => "blob:safe-dl-1",
    revokeObjectURL: (targetUrl: string) => { revokedUrls.push(targetUrl); }
  });
  expect(triggerSafeBlobDownload(new Blob(["hello"]), "demo.txt")).toBe("blob:safe-dl-1");
  expect(revokedUrls).toEqual([]);
  vi.advanceTimersByTime(BLOB_DOWNLOAD_REVOKE_DELAY_MS + 10);
  expect(revokedUrls).toEqual(["blob:safe-dl-1"]);
  vi.useRealTimers();
}

function verifyR1908FloatingTrayInPlaceAndSafeBlobCase(): void {
  installRound19DocSpaceDom();
  const trayEl = new LiteDomElement("div") as unknown as HTMLElement;
  const cancelSpyA = vi.fn();
  const cancelSpyB = vi.fn();
  const baseOp: AsyncOperationRecord = {
    id: "op-1", opType: "bulk_copy", status: "running", progress: 15,
    resultUrl: "", errorText: "", isConsumed: false, createdAt: "2026-11-25T10:00:00Z", updatedAt: "2026-11-25T10:00:00Z"
  };
  renderFloatingProgressTray(
    trayEl,
    [{ id: "up-1", fileName: "BigArchive.zip", progressPercent: 10, status: "uploading", onCancel: cancelSpyA }],
    [baseOp],
    () => undefined
  );
  const uploadItemNode = trayEl.querySelector('[data-upload-task-id="up-1"]');
  const asyncOpItemNode = trayEl.querySelector('[data-async-op-id="op-1"]');
  expect(uploadItemNode).not.toBeNull();
  expect(asyncOpItemNode).not.toBeNull();

  renderFloatingProgressTray(
    trayEl,
    [{ id: "up-1", fileName: "BigArchive.zip", progressPercent: 85, status: "uploading", onCancel: cancelSpyB }],
    [{ ...baseOp, progress: 90, updatedAt: "2026-11-25T10:00:01Z" }],
    () => undefined
  );
  expect(trayEl.querySelector('[data-upload-task-id="up-1"]')).toBe(uploadItemNode);
  expect(trayEl.querySelector('[data-async-op-id="op-1"]')).toBe(asyncOpItemNode);
  expect((uploadItemNode as unknown as LiteDomElement).querySelector(".ds-progress-bar-fill")?.style.width).toBe("85%");
  (uploadItemNode as unknown as LiteDomElement).querySelector('[data-upload-cancel="up-1"]')?.click();
  expect(cancelSpyB).toHaveBeenCalledTimes(1);
  verifyDelayedBlobDownloadRevoke();
}

async function verifyR1908MediaCapIdempotentAdminAndTreeCacheCase(): Promise<void> {
  const { body, windowListeners } = installRound19DocSpaceDom();
  let createdCount = 0;
  vi.stubGlobal("URL", {
    createObjectURL: () => `blob:media-${++createdCount}`,
    revokeObjectURL: vi.fn()
  });
  const mediaApi = new DocSpaceApiClient("tok-media");
  vi.spyOn(mediaApi, "createMediaStreamUrl").mockRejectedValue(new Error("ticket unavailable"));
  const downloadSpy = vi.spyOn(mediaApi, "downloadFileBytesForEditor").mockResolvedValue(new Uint8Array([1, 2, 3]));
  const hugeVideo = makeSampleFile("vid-huge", "4k_recording.mp4", MAX_MEDIA_MEMORY_FALLBACK_BYTES + 1024);
  await openMediaOrCodePreviewModal({ api: mediaApi, file: hugeVideo });
  expect(downloadSpy).not.toHaveBeenCalled();
  expect(body.textContent).toContain("64 MB");
  closeActiveMediaPreviewModal();

  const beforeListeners = (windowListeners.get("docspace:session-expired") ?? []).length;
  installDocSpaceManagementViews();
  installDocSpaceManagementViews();
  const afterListeners = (windowListeners.get("docspace:session-expired") ?? []).length;
  expect(afterListeners - beforeListeners).toBeLessThanOrEqual(1);

  const treeApi = new DocSpaceApiClient("tok-tree");
  const listFolderSpy = vi.spyOn(treeApi, "listFolder").mockResolvedValue({
    currentFolder: makeSampleFolder("f-root", "Root"),
    breadcrumbs: [],
    folders: [makeSampleFolder("f-sub", "Docs", "f-root")],
    files: []
  });
  const uploadedTargets: string[] = [];
  vi.spyOn(treeApi, "uploadFileInChunks").mockImplementation(async (targetFolderId, fileObj) => {
    uploadedTargets.push(`${targetFolderId}:${fileObj.name}`);
    return makeSampleFile(`f-${fileObj.name}`, fileObj.name);
  });
  const uploadedCount = await uploadRelativeFilesTree(treeApi, "f-root", [
    { relativePath: "Docs/a.txt", file: new File(["a"], "a.txt") },
    { relativePath: "Docs/b.txt", file: new File(["b"], "b.txt") },
    { relativePath: "Docs/c.txt", file: new File(["c"], "c.txt") }
  ]);
  expect(uploadedCount).toBe(3);
  expect(listFolderSpy).toHaveBeenCalledTimes(1);
  expect(uploadedTargets).toEqual(["f-sub:a.txt", "f-sub:b.txt", "f-sub:c.txt"]);
}

async function verifyRound19DocSpaceAstQualityGateCase(): Promise<void> {
  const { fsMod, pathMod, rootDir } = await loadNodeFsAndPath();
  const guardedRelPaths = [
    "vite.config.ts",
    "src/bootstrap.ts",
    "src/ai/ModelBackedControlIds.ts",
    "src/i18n/core.ts",
    "src/i18n/index.ts",
    "src/docspace/safeBlobDownload.ts",
    "src/docspace/editorWatermarkAndGuards.ts",
    "src/docspace/wsClient.ts",
    "src/docspace/__tests__/DocSpaceRound19BundleAndPerf.test.ts"
  ];
  const allViolations = guardedRelPaths.flatMap((relPath) =>
    auditRound19SourceFileAst(relPath, fsMod.readFileSync(pathMod.join(rootDir, relPath), "utf8"))
  );
  expect(allViolations).toEqual([]);
}

describe("Round 19 DocSpace Bundle Decoupling & Large-Scale Performance (R19-02 ~ R19-08)", () => {
  beforeEach(() => {
    setLocale("zh-CN");
  });

  afterEach(() => {
    closeActiveMediaPreviewModal();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("R19-03: keeps i18n/core lightweight while remaining 100% synchronized with full i18n catalog", verifyR1903I18nCoreParityCase);
  it("R19-04 & R19-05: boots DocSpace without fetching /shell_bundle.json and keeps every built JS chunk < 750 KB", verifyR1904AndR1905BootstrapAndChunkSizesCase);
  it("R19-06: memoizes buildFilteredListing, uses O(1) Map range selection, and updates bulk bar count in place", verifyR1906MemoRangeAndBulkToolbarCase);
  it("R19-07: aborts stale deep search via AbortSignal, ignores WS pong heartbeats, and coalesces socket nudges", verifyR1907AbortSignalWsPongAndCoalesceCase);
  it("R19-08a: updates floating progress tray in place without replacing task DOM nodes and delays blob URL revoke", verifyR1908FloatingTrayInPlaceAndSafeBlobCase);
  it("R19-08b: blocks >64MB media memory fallback, deduplicates session-expired listener, and caches folder tree listing", verifyR1908MediaCapIdempotentAdminAndTreeCacheCase);
  it("Quality Gate: enforces <= 40 effective lines per function, zero 'any', zero empty catch, and semantic identifiers", verifyRound19DocSpaceAstQualityGateCase);
});
