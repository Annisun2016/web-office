import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";

interface NodeFsLike {
  readFileSync: (filePath: string, encoding: string) => string;
}

interface NodePathLike {
  resolve: (...segments: string[]) => string;
}

interface NodeVmLike {
  runInNewContext: (code: string, sandbox: Record<string, unknown>) => unknown;
}

async function loadNodeHelpers(): Promise<{ fsMod: NodeFsLike; pathMod: NodePathLike; vmMod: NodeVmLike }> {
  const fsSpec = "node:fs";
  const pathSpec = "node:path";
  const vmSpec = "node:vm";
  const fsMod = (await import(/* @vite-ignore */ fsSpec)) as unknown as NodeFsLike;
  const pathMod = (await import(/* @vite-ignore */ pathSpec)) as unknown as NodePathLike;
  const vmMod = (await import(/* @vite-ignore */ vmSpec)) as unknown as NodeVmLike;
  return { fsMod, pathMod, vmMod };
}
import { setLocale, t } from "../../i18n";
import {
  DocSpaceSDK,
  SDK_RPC_DEFAULT_TIMEOUT_MS,
  SDK_RPC_UPLOAD_TIMEOUT_MS
} from "../../sdk/docspaceSdk";
import { renderPortalSettingsPanel } from "../adminSettingsAndDevTools";
import { renderAiAndMcpSettingsSection } from "../aiAndMcpSettingsView";
import { DocSpaceApiClient, TOKEN_STORAGE_KEY } from "../apiClient";
import {
  renderExternalStoragesSection,
  validateExternalStorageDraft
} from "../backupAndStorageViews";
import {
  isValidWebhookHttpUrl,
  renderDeveloperToolsPanel,
  resolveWebhookStatusBadgeClass
} from "../devToolsViews";
import {
  decodeCsvArrayBufferStrict,
  precheckCsvRfc4180Syntax,
  renderDataImportSection
} from "../enterpriseExtViews";
import {
  notifyTrashEntryRestored,
  renderInspectorDrawer
} from "../inspectorDrawer";
import {
  buildStorageBreadcrumbSegments,
  exportFileToExternalStorage,
  formatExternalStorageByteSize,
  openExternalStorageBrowserModal
} from "../pluginsAndStoragesMount";
import { inspectWebhookDeliveryDetail } from "../portalGovernanceViews";
import type {
  EntryCapabilities,
  FileEntry,
  FolderEntry,
  FolderListing,
  UserProfile
} from "../types";
import {
  DocSpaceWorkspaceController,
  matchesFolderSearchQuery,
  normalizeSearchKeywordNfc,
  resolveSectionFromLoadedFolder
} from "../workspaceApp";
import {
  restoreTrashFileWithFallbackNotice,
  restoreTrashFolderWithFallbackNotice
} from "../workspaceCenter";

interface MockListener {
  fn: (ev: MockDomEvent) => void;
  capture: boolean;
}

interface MockDomEvent {
  type: string;
  key?: string | null;
  newValue?: string | null;
  oldValue?: string | null;
  origin?: string;
  data?: unknown;
  source?: unknown;
  detail?: unknown;
  target?: unknown;
  isComposing?: boolean;
  defaultPrevented: boolean;
  preventDefault: () => void;
  stopPropagation: () => void;
}

function makeDomEvent(type: string, extra: Partial<MockDomEvent> = {}): MockDomEvent {
  const ev: MockDomEvent = {
    type,
    defaultPrevented: false,
    preventDefault: () => {
      ev.defaultPrevented = true;
    },
    stopPropagation: () => undefined,
    ...extra
  };
  return ev;
}

class LiteClassList {
  constructor(private readonly host: LiteElement) {}

  private tokens(): string[] {
    return this.host.className.split(/\s+/).filter(Boolean);
  }

  add(...names: string[]): void {
    const set = new Set(this.tokens());
    for (const item of names) {
      if (item) set.add(item);
    }
    this.host.className = [...set].join(" ");
  }

  remove(...names: string[]): void {
    const drop = new Set(names);
    this.host.className = this.tokens().filter((tok) => !drop.has(tok)).join(" ");
  }

  contains(name: string): boolean {
    return this.tokens().includes(name);
  }

  toggle(name: string, force?: boolean): boolean {
    const shouldAdd = force !== undefined ? force : !this.contains(name);
    if (shouldAdd) this.add(name);
    else this.remove(name);
    return shouldAdd;
  }
}

function readNodeAttr(node: LiteElement, attrName: string): string | null {
  const direct = node.getAttribute(attrName);
  if (direct !== null) return direct;
  if (attrName === "type") return node.type || null;
  return null;
}

function matchSingleSelector(node: LiteElement, rawPart: string): boolean {
  let rest = rawPart.trim();
  const attrReg = /\[([^\]=]+)(?:=['"]?([^'"\]]*)['"]?)?\]/g;
  let attrMatch = attrReg.exec(rest);
  while (attrMatch) {
    const actual = readNodeAttr(node, attrMatch[1]!.trim());
    if (actual === null) return false;
    if (attrMatch[2] !== undefined && actual !== attrMatch[2]) return false;
    attrMatch = attrReg.exec(rest);
  }
  rest = rest.replace(attrReg, "");
  const idMatch = rest.match(/#([A-Za-z0-9_-]+)/);
  if (idMatch && node.id !== idMatch[1]) return false;
  rest = rest.replace(/#[A-Za-z0-9_-]+/g, "");
  for (const cls of rest.matchAll(/\.([A-Za-z0-9_-]+)/g)) {
    if (!node.classList.contains(cls[1]!)) return false;
  }
  rest = rest.replace(/\.[A-Za-z0-9_-]+/g, "").replace(/:not\([^)]*\)/g, "").trim();
  return !rest || rest === "*" || node.tagName.toLowerCase() === rest.toLowerCase();
}

function matchSelectorChain(node: LiteElement, selector: string): boolean {
  const clean = selector.trim();
  if (!clean) return false;
  if (clean.includes(",")) {
    return clean.split(",").some((part) => matchSelectorChain(node, part));
  }
  if (clean.startsWith(":scope > ")) {
    return matchSingleSelector(node, clean.slice(9));
  }
  const parts = clean.split(/\s+/);
  if (parts.length === 1) return matchSingleSelector(node, clean);
  if (!matchSingleSelector(node, parts[parts.length - 1]!)) return false;
  let cursor = node.parentNode;
  for (let i = parts.length - 2; i >= 0; i -= 1) {
    while (cursor && !matchSingleSelector(cursor, parts[i]!)) {
      cursor = cursor.parentNode;
    }
    if (!cursor) return false;
    cursor = cursor.parentNode;
  }
  return true;
}

class LiteElement {
  tagName: string;
  id = "";
  className = "";
  type = "";
  value = "";
  placeholder = "";
  title = "";
  src = "";
  accept = "";
  checked = false;
  selected = false;
  disabled = false;
  scrollTop = 0;
  files: File[] | null = null;
  contentWindow: { postMessage: (msg: unknown, targetOrigin: string, transfer?: unknown[]) => void } | null = null;
  style: Record<string, string> = { cssText: "", display: "" };
  readonly dataset: Record<string, string> = {};
  readonly classList = new LiteClassList(this);
  parentNode: LiteElement | null = null;
  readonly children: LiteElement[] = [];
  ownerDoc: LiteDocument | null;
  private rawText = "";
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, MockListener[]>();

  constructor(tag: string, ownerDoc?: LiteDocument) {
    this.tagName = tag.toUpperCase();
    this.ownerDoc = ownerDoc ?? null;
    if (this.tagName === "IFRAME") {
      this.contentWindow = { postMessage: vi.fn() };
    }
  }

  get isConnected(): boolean {
    let cursor: LiteElement | null = this;
    while (cursor) {
      if (cursor === this.ownerDoc?.body) return true;
      cursor = cursor.parentNode;
    }
    return false;
  }

  get childElementCount(): number {
    return this.children.filter((ch) => ch.tagName !== "#TEXT").length;
  }

  get firstChild(): LiteElement | null {
    return this.children[0] ?? null;
  }

  get textContent(): string {
    if (this.children.length === 0) return this.rawText;
    return this.rawText + this.children.map((ch) => ch.textContent).join("");
  }

  set textContent(next: string) {
    this.rawText = String(next ?? "");
    for (const child of this.children) child.parentNode = null;
    this.children.length = 0;
  }

  get innerHTML(): string {
    return this.textContent;
  }

  set innerHTML(html: string) {
    this.textContent = html.replace(/<[^>]+>/g, "");
  }

  getBoundingClientRect(): DOMRect {
    return { x: 0, y: 0, left: 0, top: 0, width: 200, height: 36, right: 200, bottom: 36, toJSON: () => ({}) } as DOMRect;
  }

  setAttribute(name: string, val: string): void {
    this.attrs.set(name, String(val));
    if (name === "id") this.id = String(val);
    if (name === "class") this.className = String(val);
    if (name.startsWith("data-")) {
      const camel = name.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      this.dataset[camel] = String(val);
    }
  }

  getAttribute(name: string): string | null {
    if (name === "id" && this.id) return this.id;
    if (name.startsWith("data-")) {
      const camel = name.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      if (camel in this.dataset) return this.dataset[camel]!;
    }
    for (const [key, val] of Object.entries(this.dataset)) {
      const kebab = key.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`);
      if (`data-${kebab}` === name) return val;
    }
    return this.attrs.get(name) ?? null;
  }

  removeAttribute(name: string): void {
    this.attrs.delete(name);
  }

  appendChild<TNode extends LiteElement>(child: TNode): TNode {
    if (child.tagName === "#DOCUMENT-FRAGMENT") {
      for (const item of [...child.children]) {
        this.appendChild(item);
      }
      return child;
    }
    if (child.parentNode) child.remove();
    child.parentNode = this;
    this.syncOwnerDoc(child);
    if (this.tagName === "SELECT" && child.tagName === "OPTION") {
      if (!this.value || child.selected) {
        this.value = child.value;
      }
    }
    this.children.push(child);
    return child;
  }

  private syncOwnerDoc(node: LiteElement): void {
    node.ownerDoc = this.ownerDoc;
    for (const sub of node.children) this.syncOwnerDoc(sub);
  }

  append(...nodes: Array<LiteElement | string>): void {
    for (const item of nodes) {
      if (typeof item === "string") {
        const textNode = new LiteElement("#text", this.ownerDoc ?? undefined);
        textNode.textContent = item;
        this.appendChild(textNode);
      } else {
        this.appendChild(item);
      }
    }
  }

  prepend(...nodes: Array<LiteElement | string>): void {
    for (let i = nodes.length - 1; i >= 0; i -= 1) {
      const raw = nodes[i]!;
      const item = typeof raw === "string"
        ? Object.assign(new LiteElement("#text", this.ownerDoc ?? undefined), { textContent: raw })
        : raw;
      if (item.parentNode) item.remove();
      item.parentNode = this;
      this.syncOwnerDoc(item);
      this.children.unshift(item);
    }
  }

  contains(target: LiteElement | null): boolean {
    let cursor = target;
    while (cursor) {
      if (cursor === this) return true;
      cursor = cursor.parentNode;
    }
    return false;
  }

  replaceChildren(...nodes: LiteElement[]): void {
    this.innerHTML = "";
    this.append(...nodes);
  }

  replaceWith(next: LiteElement): void {
    if (!this.parentNode) return;
    const parent = this.parentNode;
    const idx = parent.children.indexOf(this);
    if (idx < 0) return;
    this.parentNode = null;
    next.parentNode = parent;
    parent.syncOwnerDoc(next);
    parent.children[idx] = next;
  }

  remove(): void {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx >= 0) this.parentNode.children.splice(idx, 1);
    this.parentNode = null;
  }

  closest(selector: string): LiteElement | null {
    let cursor: LiteElement | null = this;
    while (cursor) {
      if (cursor.tagName !== "#TEXT" && matchSelectorChain(cursor, selector)) return cursor;
      cursor = cursor.parentNode;
    }
    return null;
  }

  querySelector<TOut = LiteElement>(selector: string): TOut | null {
    return this.querySelectorAll<TOut>(selector)[0] ?? null;
  }

  querySelectorAll<TOut = LiteElement>(selector: string): TOut[] {
    const matches: LiteElement[] = [];
    const walk = (root: LiteElement): void => {
      for (const child of root.children) {
        if (child.tagName !== "#TEXT" && matchSelectorChain(child, selector)) {
          matches.push(child);
        }
        walk(child);
      }
    };
    walk(this);
    return matches as unknown as TOut[];
  }

  addEventListener(type: string, fn: (ev: MockDomEvent) => void, opts?: boolean | { capture?: boolean }): void {
    const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
    const list = this.listeners.get(type) ?? [];
    list.push({ fn, capture });
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, fn: (ev: MockDomEvent) => void): void {
    const list = this.listeners.get(type);
    if (!list) return;
    this.listeners.set(type, list.filter((rec) => rec.fn !== fn));
  }

  dispatchEvent(ev: MockDomEvent): boolean {
    if (!ev.target) ev.target = this;
    const list = [...(this.listeners.get(ev.type) ?? [])];
    for (const rec of list) rec.fn(ev);
    return !ev.defaultPrevented;
  }

  click(): void {
    if (this.disabled) return;
    if (this.type === "checkbox") {
      this.checked = !this.checked;
      this.dispatchEvent(makeDomEvent("click", { target: this }));
      this.dispatchEvent(makeDomEvent("change", { target: this }));
      return;
    }
    this.dispatchEvent(makeDomEvent("click", { target: this }));
  }

  focus(): void {
    if (this.ownerDoc) this.ownerDoc.activeElement = this;
  }

  select(): void {
    // noop for readonly copy modal inputs
  }
}

class LiteDocument {
  readonly body: LiteElement;
  readonly documentElement: LiteElement;
  title = "";
  activeElement: LiteElement | null = null;
  private readonly listeners = new Map<string, MockListener[]>();

  constructor() {
    this.documentElement = new LiteElement("html", this);
    this.body = new LiteElement("body", this);
    this.documentElement.appendChild(this.body);
  }

  createElement(tag: string): LiteElement {
    return new LiteElement(tag, this);
  }

  createElementNS(_ns: string, tag: string): LiteElement {
    return new LiteElement(tag, this);
  }

  createDocumentFragment(): LiteElement {
    return new LiteElement("#document-fragment", this);
  }

  createTextNode(text: string): LiteElement {
    const node = new LiteElement("#text", this);
    node.textContent = text;
    return node;
  }

  getElementById(id: string): LiteElement | null {
    return this.documentElement.querySelector(`#${id}`);
  }

  querySelector<TOut = LiteElement>(selector: string): TOut | null {
    return this.documentElement.querySelector<TOut>(selector);
  }

  querySelectorAll<TOut = LiteElement>(selector: string): TOut[] {
    return this.documentElement.querySelectorAll<TOut>(selector);
  }

  addEventListener(type: string, fn: (ev: MockDomEvent) => void, opts?: boolean | { capture?: boolean }): void {
    const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
    const list = this.listeners.get(type) ?? [];
    list.push({ fn, capture });
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, fn: (ev: MockDomEvent) => void): void {
    const list = this.listeners.get(type);
    if (!list) return;
    this.listeners.set(type, list.filter((rec) => rec.fn !== fn));
  }

  dispatchEvent(ev: MockDomEvent): boolean {
    const list = [...(this.listeners.get(ev.type) ?? [])];
    for (const rec of list) rec.fn(ev);
    return !ev.defaultPrevented;
  }
}

class MemoryStorage {
  private readonly map = new Map<string, string>();

  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null;
  }

  setItem(key: string, val: string): void {
    this.map.set(key, String(val));
  }

  removeItem(key: string): void {
    this.map.delete(key);
  }

  clear(): void {
    this.map.clear();
  }
}

interface InstalledBrowserEnv {
  doc: LiteDocument;
  win: Record<string, unknown> & {
    location: { href: string; origin: string; search: string; pathname: string; protocol: string; host: string };
    history: { pushState: ReturnType<typeof vi.fn>; replaceState: ReturnType<typeof vi.fn> };
    localStorage: MemoryStorage;
    sessionStorage: MemoryStorage;
    dispatchEvent: (ev: MockDomEvent) => boolean;
  };
  wsCreatedUrls: string[];
  wsDisposedCount: () => number;
  cleanup: () => void;
}

function installTestBrowserEnv(initialUrl = "http://localhost:8080/?app=docspace"): InstalledBrowserEnv {
  const doc = new LiteDocument();
  const localStore = new MemoryStorage();
  const sessionStore = new MemoryStorage();
  const winListeners = new Map<string, Array<(ev: MockDomEvent) => void>>();
  let parsedUrl = new URL(initialUrl);
  const locationObj = {
    href: parsedUrl.toString(),
    origin: parsedUrl.origin,
    search: parsedUrl.search,
    pathname: parsedUrl.pathname,
    protocol: parsedUrl.protocol,
    host: parsedUrl.host
  };
  const updateLocation = (nextHref: string): void => {
    parsedUrl = new URL(nextHref, locationObj.origin);
    locationObj.href = parsedUrl.toString();
    locationObj.origin = parsedUrl.origin;
    locationObj.search = parsedUrl.search;
    locationObj.pathname = parsedUrl.pathname;
  };
  const historyObj = {
    pushState: vi.fn((_state: unknown, _title: string, url?: string | URL | null) => {
      if (url) updateLocation(String(url));
    }),
    replaceState: vi.fn((_state: unknown, _title: string, url?: string | URL | null) => {
      if (url) updateLocation(String(url));
    })
  };

  const wsCreatedUrls: string[] = [];
  let disposedSockets = 0;
  class FakeWebSocket {
    static OPEN = 1;
    readyState = 1;
    onopen: (() => void) | null = null;
    onmessage: ((ev: { data: string }) => void) | null = null;
    onclose: (() => void) | null = null;
    onerror: (() => void) | null = null;
    constructor(url: string) {
      wsCreatedUrls.push(url);
    }
    send(): void {
      // noop
    }
    close(): void {
      disposedSockets += 1;
    }
  }

  const winObj = {
    location: locationObj,
    history: historyObj,
    localStorage: localStore,
    sessionStorage: sessionStore,
    innerWidth: 1280,
    innerHeight: 800,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    addEventListener: (type: string, fn: (ev: MockDomEvent) => void) => {
      const list = winListeners.get(type) ?? [];
      list.push(fn);
      winListeners.set(type, list);
    },
    removeEventListener: (type: string, fn: (ev: MockDomEvent) => void) => {
      const list = winListeners.get(type);
      if (!list) return;
      winListeners.set(type, list.filter((cb) => cb !== fn));
    },
    dispatchEvent: (ev: MockDomEvent): boolean => {
      const list = [...(winListeners.get(ev.type) ?? [])];
      for (const cb of list) cb(ev);
      return !ev.defaultPrevented;
    }
  };

  vi.stubGlobal("document", doc);
  vi.stubGlobal("window", winObj);
  vi.stubGlobal("localStorage", localStore);
  vi.stubGlobal("sessionStorage", sessionStore);
  vi.stubGlobal("WebSocket", FakeWebSocket);
  vi.stubGlobal("HTMLElement", LiteElement);
  class FakeCustomEvent {
    readonly type: string;
    readonly detail: unknown;
    defaultPrevented = false;
    constructor(eventType: string, init?: { detail?: unknown }) {
      this.type = eventType;
      this.detail = init?.detail;
    }
    preventDefault(): void {
      this.defaultPrevented = true;
    }
    stopPropagation(): void {
      // noop
    }
  }
  vi.stubGlobal("CustomEvent", FakeCustomEvent);

  return {
    doc,
    win: winObj,
    wsCreatedUrls,
    wsDisposedCount: () => disposedSockets,
    cleanup: () => {
      vi.unstubAllGlobals();
    }
  };
}

function makeFullCaps(overrides: Partial<EntryCapabilities> = {}): EntryCapabilities {
  return {
    canRead: true,
    canDownload: true,
    canComment: true,
    canReview: true,
    canFillForms: true,
    canCustomFilter: true,
    canEditExisting: true,
    canCreateContent: true,
    canDeleteContent: true,
    canManageAcl: true,
    canManageRoom: true,
    ...overrides
  };
}

function makeSampleFile(overrides: Partial<FileEntry> = {}): FileEntry {
  return {
    id: "file-1",
    folderId: "folder-orig",
    rootFolderType: "user_root",
    ownerId: "user-1",
    title: "季度报告.docx",
    ext: ".docx",
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    componentKind: "writer",
    currentVersion: 1,
    versionGroup: 1,
    sizeBytes: 2048,
    blobSha256: "abc",
    isFavorite: false,
    isTemplate: false,
    effectiveRole: "room_owner",
    capabilities: makeFullCaps(),
    createdAt: "2026-11-20T00:00:00Z",
    updatedAt: "2026-11-20T00:00:00Z",
    ...overrides
  };
}

function makeSampleFolder(overrides: Partial<FolderEntry> = {}): FolderEntry {
  return {
    id: "folder-1",
    parentId: "root-my",
    folderType: "default",
    rootFolderType: "user_root",
    ownerId: "user-1",
    title: "研发文档",
    description: "",
    foldersCount: 0,
    filesCount: 2,
    usedBytes: 4096,
    isFavorite: false,
    effectiveRole: "room_owner",
    capabilities: makeFullCaps(),
    createdAt: "2026-11-20T00:00:00Z",
    updatedAt: "2026-11-20T00:00:00Z",
    ...overrides
  };
}

function makeSampleUser(overrides: Partial<UserProfile> = {}): UserProfile {
  return {
    id: "user-1",
    username: "alice",
    email: "alice@example.com",
    displayName: "Alice",
    portalType: "owner",
    status: "active",
    activationStatus: "activated",
    quotaBytes: -2,
    avatarColor: "#2563eb",
    isTotpEnabled: false,
    capabilities: {
      isPaidSeat: true,
      hasPersonalSpace: true,
      canManagePortal: true,
      canManageAllUsers: true,
      canManageOwnGuests: true,
      canManageGroups: true,
      canCreateRooms: true,
      canCreatePortalLinks: true
    },
    createdAt: "2026-11-01T00:00:00Z",
    updatedAt: "2026-11-01T00:00:00Z",
    ...overrides
  };
}

function jsonResp(data: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => ({ success: status >= 200 && status < 300, data }),
    blob: async () => new Blob(["ok"]),
    arrayBuffer: async () => new TextEncoder().encode("ok").buffer
  } as unknown as Response;
}

function errorJsonResp(status: number, code: string, message: string): Response {
  return {
    ok: false,
    status,
    json: async () => ({ success: false, error: { code, message } })
  } as unknown as Response;
}

async function flushMicrotasks(rounds = 50): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
}

describe("Round 13 (Worker 2A): 协作空间、外部存储、Webhook、CSV 双编码预检与 JS SDK 全闭环测试", () => {
  afterEach(() => {
    setLocale("zh-CN");
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("AST 强化门禁：Worker 2A 全部受控 TS 文件满足箭头函数/函数 <= 40 行、零单字母变量与零原生阻塞弹窗", async () => {
    const { fsMod, pathMod } = await loadNodeHelpers();
    const ownedTsFiles = [
      "src/docspace/apiClient.ts",
      "src/docspace/workspaceApp.ts",
      "src/docspace/workspaceCenter.ts",
      "src/docspace/inspectorDrawer.ts",
      "src/docspace/pluginsAndStoragesMount.ts",
      "src/docspace/backupAndStorageViews.ts",
      "src/docspace/devToolsViews.ts",
      "src/docspace/portalGovernanceViews.ts",
      "src/docspace/enterpriseExtViews.ts",
      "src/docspace/adminSettingsAndDevTools.ts",
      "src/docspace/aiAndMcpSettingsView.ts",
      "src/sdk/docspaceSdk.ts"
    ];
    const allowedSingleCharNames = new Set(["i", "j", "k", "_"]);
    const violations: string[] = [];

    for (const relPath of ownedTsFiles) {
      const fullPath = pathMod.resolve(relPath);
      const source = fsMod.readFileSync(fullPath, "utf8");
      if (/\bwindow\.(?:prompt|confirm|alert)\s*\(/.test(source)) {
        violations.push(`${relPath}: forbidden window.prompt/confirm/alert`);
      }
      const lines = source.split(/\r?\n/);
      const sf = ts.createSourceFile(relPath, source, ts.ScriptTarget.ES2022, true);
      const inspectNode = (node: ts.Node): void => {
        if (
          (ts.isFunctionDeclaration(node) ||
            ts.isMethodDeclaration(node) ||
            ts.isConstructorDeclaration(node) ||
            ts.isArrowFunction(node) ||
            ts.isFunctionExpression(node)) &&
          node.body &&
          ts.isBlock(node.body)
        ) {
          const startLine = sf.getLineAndCharacterOfPosition(node.body.getStart(sf)).line;
          const endLine = sf.getLineAndCharacterOfPosition(node.body.getEnd()).line;
          let effectiveLines = 0;
          for (let i = startLine + 1; i < endLine; i += 1) {
            const trimmed = (lines[i] ?? "").trim();
            if (trimmed && !trimmed.startsWith("//") && !trimmed.startsWith("/*") && !trimmed.startsWith("*")) {
              effectiveLines += 1;
            }
          }
          if (effectiveLines > 40) {
            violations.push(`${relPath}:${startLine + 1} block has ${effectiveLines} effective lines (> 40)`);
          }
        }
        if ((ts.isVariableDeclaration(node) || ts.isParameter(node)) && ts.isIdentifier(node.name)) {
          const ident = node.name.text;
          if (ident.length === 1 && !allowedSingleCharNames.has(ident)) {
            const lineNo = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
            violations.push(`${relPath}:${lineNo} single-letter identifier '${ident}'`);
          }
        }
        ts.forEachChild(node, inspectNode);
      };
      inspectNode(sf);
    }
    expect(violations).toEqual([]);
  });

  it("R13-01: 回收站原位还原消除 trashRootID 恒不等误报，并与详情抽屉还原提示完全统一", async () => {
    const env = installTestBrowserEnv();
    const trashFile = makeSampleFile({ id: "f-trash", folderId: "trash-root-id", rootFolderType: "trash_root" });
    const trashFolder = makeSampleFolder({ id: "d-trash", parentId: "trash-root-id", rootFolderType: "trash_root" });

    const apiMock = {
      restoreFileFromTrash: vi.fn()
        .mockResolvedValueOnce(makeSampleFile({ id: "f-trash", folderId: "real-orig-folder" }))
        .mockResolvedValueOnce(makeSampleFile({ id: "f-trash", folderId: "my-root", restoredToFallbackRoot: true })),
      restoreFolderFromTrash: vi.fn()
        .mockResolvedValueOnce(makeSampleFolder({ id: "d-trash", parentId: "real-parent-folder" }))
        .mockResolvedValueOnce(makeSampleFolder({ id: "d-trash", parentId: "my-root", restoredToFallbackRoot: true }))
    } as unknown as DocSpaceApiClient;

    await restoreTrashFileWithFallbackNotice(apiMock, trashFile, () => undefined);
    let toasts = env.doc.querySelectorAll(".ds-toast-item");
    expect(toasts[toasts.length - 1]?.textContent).toBe(t("docspace.admin.actionDoneToast"));

    await restoreTrashFileWithFallbackNotice(apiMock, trashFile, () => undefined);
    toasts = env.doc.querySelectorAll(".ds-toast-item");
    expect(toasts[toasts.length - 1]?.textContent).toBe(t("docspace.r5.restoredToRootFallbackToast"));

    await restoreTrashFolderWithFallbackNotice(apiMock, trashFolder, () => undefined);
    toasts = env.doc.querySelectorAll(".ds-toast-item");
    expect(toasts[toasts.length - 1]?.textContent).toBe(t("docspace.admin.actionDoneToast"));

    const drawerSlot = env.doc.createElement("aside");
    env.doc.body.appendChild(drawerSlot);
    let mutatedCount = 0;
    await renderInspectorDrawer(
      drawerSlot as unknown as HTMLElement,
      apiMock,
      { kind: "folder", item: trashFolder },
      "info",
      () => undefined,
      () => {
        mutatedCount += 1;
      }
    );
    const restoreBtn = drawerSlot.querySelector("button.ds-btn-primary");
    expect(restoreBtn).not.toBeNull();
    restoreBtn!.click();
    await flushMicrotasks();
    expect(mutatedCount).toBe(1);
    toasts = env.doc.querySelectorAll(".ds-toast-item");
    expect(toasts[toasts.length - 1]?.textContent).toBe(t("docspace.r5.restoredToRootFallbackToast"));

    notifyTrashEntryRestored(false);
    toasts = env.doc.querySelectorAll(".ds-toast-item");
    expect(toasts[toasts.length - 1]?.textContent).toBe(t("docspace.admin.actionDoneToast"));
    env.cleanup();
  });

  it("R13-02: 批量异步任务以 failed 结束时刷新目录与配额，并自动恢复剩余未完成项勾选", async () => {
    const env = installTestBrowserEnv("http://localhost:8080/?app=docspace&section=my");
    env.win.localStorage.setItem(TOKEN_STORAGE_KEY, "tok-owner");

    const fileA = makeSampleFile({ id: "file-ok", title: "A.docx" });
    const fileB = makeSampleFile({ id: "file-fail", title: "B.docx" });
    let hasDeletedFileA = false;
    let opsStage: "empty" | "running" | "failed" = "empty";

    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/v1/portal/bootstrap")) {
        return jsonResp({ isInitialized: true, portalTitle: "DocSpace", defaultLocale: "zh-CN" });
      }
      if (url.includes("/api/v1/auth/me")) return jsonResp(makeSampleUser());
      if (url.includes("/api/v1/portal/public-banner")) return jsonResp({ timezoneName: "Asia/Shanghai" });
      if (url.includes("/api/v1/sections/%40my")) {
        const currentFiles = hasDeletedFileA ? [fileB] : [fileA, fileB];
        return jsonResp({
          currentFolder: makeSampleFolder({ id: "my-root", usedBytes: hasDeletedFileA ? 2048 : 4096 }),
          breadcrumbs: [],
          folders: [],
          files: currentFiles
        } satisfies FolderListing);
      }
      if (url.includes("/api/v1/sections/%40trash")) {
        return jsonResp({ breadcrumbs: [], folders: [], files: [] });
      }
      if (url.endsWith("/api/v1/ops") && init?.method === "POST") {
        opsStage = "running";
        return jsonResp({ id: "op-batch-1", opType: "delete", status: "running", progressPercent: 50 });
      }
      if (url.endsWith("/api/v1/ops")) {
        if (opsStage === "running") {
          return jsonResp([{ id: "op-batch-1", opType: "delete", status: "running", progressPercent: 50 }]);
        }
        if (opsStage === "failed") {
          return jsonResp([{ id: "op-batch-1", opType: "delete", status: "failed", progressPercent: 50, errorText: "B.docx 被锁定" }]);
        }
        return jsonResp([]);
      }
      return jsonResp([]);
    }));

    const controller = new DocSpaceWorkspaceController();
    controller.mount();
    await flushMicrotasks(50);

    const checkboxes = env.doc.querySelectorAll("input[data-entry-checkbox]");
    expect(checkboxes.length).toBe(2);
    checkboxes[0]!.click();
    checkboxes[1]!.click();

    await (controller as unknown as { triggerBulkOp: (op: string) => Promise<void> }).triggerBulkOp("delete");
    await flushMicrotasks(50);

    hasDeletedFileA = true;
    opsStage = "failed";
    await (controller as unknown as { pollAsyncOperationsOnce: () => Promise<void> }).pollAsyncOperationsOnce();
    await flushMicrotasks(50);

    const remainingRows = env.doc.querySelectorAll("input[data-entry-checkbox]");
    expect(remainingRows.length).toBe(1);
    expect(remainingRows[0]!.dataset.entryCheckbox).toBe("file-fail");
    expect(remainingRows[0]!.checked).toBe(true);
    env.cleanup();
  });

  it("R13-03: syncAccessTokenFromStorage、X-DocSpace-Editor-Ticket 自动注入与跨标签 storage 退登/切号同步", async () => {
    const env = installTestBrowserEnv("http://localhost:8080/?app=docspace");
    env.win.localStorage.setItem(TOKEN_STORAGE_KEY, "token-user-a");

    const capturedHeaders: Array<{ url: string; headers: Record<string, string> }> = [];
    let currentMeName = "UserA";
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      capturedHeaders.push({ url, headers: (init?.headers ?? {}) as Record<string, string> });
      if (url.includes("/download?editorRead=1")) {
        return {
          ok: true,
          status: 200,
          arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer
        } as unknown as Response;
      }
      if (url.includes("/api/v1/portal/bootstrap")) {
        return jsonResp({ isInitialized: true, portalTitle: "DocSpace", defaultLocale: "zh-CN" });
      }
      if (url.includes("/api/v1/auth/me")) {
        const authHeader = ((init?.headers ?? {}) as Record<string, string>).Authorization ?? "";
        if (!authHeader) return errorJsonResp(401, "UNAUTHORIZED", "Unauthorized");
        return jsonResp(makeSampleUser({ id: currentMeName, displayName: currentMeName }));
      }
      if (url.includes("/api/v1/portal/public-banner")) return jsonResp({ timezoneName: "Asia/Shanghai" });
      return jsonResp({ breadcrumbs: [], folders: [], files: [] });
    }));

    const api = new DocSpaceApiClient();
    expect(api.getAccessToken()).toBe("token-user-a");
    api.setEditorReadTicket("doc-99", "ticket-xyz-777");
    await api.downloadFileBytesForEditor("doc-99");
    const dlCall = capturedHeaders.find((item) => item.url.includes("/api/v1/files/doc-99/download?editorRead=1"));
    expect(dlCall?.headers["X-DocSpace-Editor-Ticket"]).toBe("ticket-xyz-777");

    env.win.localStorage.setItem(TOKEN_STORAGE_KEY, "token-user-b");
    expect(api.syncAccessTokenFromStorage()).toBe("token-user-b");

    env.win.localStorage.setItem(TOKEN_STORAGE_KEY, "token-user-a");
    const controller = new DocSpaceWorkspaceController();
    controller.mount();
    await flushMicrotasks(12);
    expect(env.wsCreatedUrls.length).toBe(1);

    currentMeName = "UserB";
    env.win.localStorage.setItem(TOKEN_STORAGE_KEY, "token-user-b");
    env.win.dispatchEvent(makeDomEvent("storage", { key: TOKEN_STORAGE_KEY, newValue: "token-user-b" }));
    await flushMicrotasks(12);
    expect(env.wsDisposedCount()).toBeGreaterThanOrEqual(1);
    expect(env.wsCreatedUrls.length).toBe(2);

    env.win.localStorage.removeItem(TOKEN_STORAGE_KEY);
    env.win.dispatchEvent(makeDomEvent("storage", { key: TOKEN_STORAGE_KEY, newValue: null }));
    await flushMicrotasks(12);
    expect((controller as unknown as { currentUser: UserProfile | null }).currentUser).toBeNull();
    expect(env.doc.querySelector(".ds-auth-card, form, input[type='password']") !== null || env.doc.body.textContent.length > 0).toBe(true);
    env.cleanup();
  });

  it("R13-04: resolveSectionFromLoadedFolder 映射、URL 深链与 popstate 同步及 404/403 报错页一键自愈", async () => {
    expect(resolveSectionFromLoadedFolder(makeSampleFolder({ rootFolderType: "user_root", ownerId: "u1" }), "u1")).toBe("my");
    expect(resolveSectionFromLoadedFolder(makeSampleFolder({ rootFolderType: "user_root", ownerId: "u2" }), "u1")).toBe("share");
    expect(resolveSectionFromLoadedFolder(makeSampleFolder({ rootRoomType: "filling_forms_room", rootFolderType: "forms_root" }))).toBe("forms");
    expect(resolveSectionFromLoadedFolder(makeSampleFolder({ rootRoomType: "ai_room", folderType: "ai_knowledge" }))).toBe("aiagents");
    expect(resolveSectionFromLoadedFolder(makeSampleFolder({ rootFolderType: "archive_root" }))).toBe("archive");
    expect(resolveSectionFromLoadedFolder(makeSampleFolder({ rootFolderType: "room_templates_root" }))).toBe("templates");
    expect(resolveSectionFromLoadedFolder(makeSampleFolder({ rootFolderType: "virtual_rooms_root", rootRoomId: "r-1" }))).toBe("rooms");

    const env = installTestBrowserEnv("http://localhost:8080/?app=docspace&folderId=form-sub-1");
    env.win.localStorage.setItem(TOKEN_STORAGE_KEY, "tok-deep");
    let failFolder404 = false;

    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/v1/portal/bootstrap")) {
        return jsonResp({ isInitialized: true, portalTitle: "DocSpace", defaultLocale: "zh-CN" });
      }
      if (url.includes("/api/v1/auth/me")) return jsonResp(makeSampleUser());
      if (url.includes("/api/v1/portal/public-banner")) return jsonResp({ timezoneName: "Asia/Shanghai" });
      if (url.includes("/api/v1/folders/form-sub-1")) {
        return jsonResp({
          currentFolder: makeSampleFolder({
            id: "form-sub-1",
            rootFolderType: "forms_root",
            rootRoomType: "filling_forms_room",
            rootRoomId: "form-room-1"
          }),
          breadcrumbs: [],
          folders: [],
          files: []
        });
      }
      if (url.includes("/api/v1/folders/missing-folder")) {
        if (failFolder404) return errorJsonResp(404, "NOT_FOUND", "目标目录不存在或无权访问");
      }
      return jsonResp({ breadcrumbs: [], folders: [], files: [] });
    }));

    const controller = new DocSpaceWorkspaceController();
    controller.mount();
    await flushMicrotasks(50);
    expect((controller as unknown as { activeSection: string }).activeSection).toBe("forms");
    expect(env.win.location.search).toContain("section=forms");
    expect(env.win.location.search).toContain("folderId=form-sub-1");

    (controller as unknown as { navigateToSection: (s: string, t: string) => void }).navigateToSection("my", "");
    await flushMicrotasks(50);
    expect(env.win.location.search).toContain("section=my");
    expect(env.win.location.search).not.toContain("folderId=");

    failFolder404 = true;
    (controller as unknown as { enterSubfolderView: (id: string) => void }).enterSubfolderView("missing-folder");
    await flushMicrotasks(50);

    const parentHealBtn = env.doc.querySelector("[data-action='back-to-parent']");
    const homeHealBtn = env.doc.querySelector("[data-action='back-to-home']");
    expect(parentHealBtn).not.toBeNull();
    expect(homeHealBtn).not.toBeNull();

    homeHealBtn!.click();
    await flushMicrotasks(50);
    expect(env.win.location.search).not.toContain("folderId=");
    expect((controller as unknown as { activeSection: string }).activeSection).toBe("overview");

    env.win.history.pushState({}, "", "http://localhost:8080/?app=docspace&section=trash");
    env.win.dispatchEvent(makeDomEvent("popstate"));
    await flushMicrotasks(50);
    expect((controller as unknown as { activeSection: string }).activeSection).toBe("trash");
    env.cleanup();
  });

  it("R13-05 & R13-06: 外部存储容量单位自适应、分段面包屑、导出防重入/同名冲突保护、编辑回显与 S3 Bucket 必填校验", async () => {
    expect(formatExternalStorageByteSize(512)).toBe("512 B");
    expect(formatExternalStorageByteSize(2048)).toBe("2.0 KB");
    expect(formatExternalStorageByteSize(5 * 1024 * 1024)).toBe("5.00 MB");
    expect(formatExternalStorageByteSize(2 * 1024 * 1024 * 1024)).toBe("2.00 GB");

    const crumbs = buildStorageBreadcrumbSegments("dept/2026/q4");
    expect(crumbs.map((item) => item.targetPath)).toEqual(["", "dept", "dept/2026", "dept/2026/q4"]);

    expect(validateExternalStorageDraft("s3", "Prod S3", "ftp://bad.host", "my-bucket")).toBe(t("docspace.r11.invalidHttpUrlError"));
    expect(validateExternalStorageDraft("s3", "Prod S3", "https://s3.example.com", "   ")).toBe(t("docspace.r13.s3BucketRequiredErr"));
    expect(validateExternalStorageDraft("s3", "Prod S3", "https://s3.example.com", "corp-bucket/docs")).toBe("");
    expect(validateExternalStorageDraft("webdav", "Corp DAV", "https://dav.example.com/remote.php/webdav", "")).toBe("");

    const env = installTestBrowserEnv();
    let exportPostCalls = 0;
    let resolveExportBarrier: (() => void) | null = null;
    const patchPayloads: Array<Record<string, unknown>> = [];

    const apiStub = {
      request: vi.fn(async (method: string, url: string, body?: Record<string, unknown>) => {
        if (method === "GET" && url.includes("/browse?path=")) {
          return {
            provider: "s3",
            path: url.includes("dept") ? "dept" : "",
            status: "ok",
            entries: [{ name: "季度报告.docx", path: "季度报告.docx", isDirectory: false, sizeBytes: 3 * 1024 * 1024 }]
          };
        }
        if (method === "GET" && url === "/api/v1/storages/external") {
          return [{
            id: "st-1",
            provider: "s3",
            name: "OSS Backup",
            endpointUrl: "https://s3.example.com",
            bucketOrPath: "archive-bucket",
            hasSecret: true,
            isEnabled: true,
            lastStatus: "ok"
          }];
        }
        if (method === "PATCH" && url === "/api/v1/storages/external/st-1") {
          patchPayloads.push(body ?? {});
          return { updated: true };
        }
        return {};
      }),
      exportToExternalStorage: vi.fn(() => {
        exportPostCalls += 1;
        return new Promise<{ status: string }>((resolve) => {
          resolveExportBarrier = () => resolve({ status: "ok" });
        });
      })
    } as unknown as DocSpaceApiClient;

    const storageItem = {
      id: "st-1",
      provider: "s3",
      name: "OSS Backup",
      endpointUrl: "https://s3.example.com",
      bucketOrPath: "archive-bucket",
      isEnabled: true,
      lastStatus: "ok"
    };
    const targetFile = makeSampleFile({ id: "file-exp", title: "季度报告.docx" });

    const firstExport = exportFileToExternalStorage(apiStub, targetFile, storageItem);
    await flushMicrotasks(4);
    await exportFileToExternalStorage(apiStub, targetFile, storageItem);
    const conflictModalBtn = env.doc.querySelector(".ds-modal .ds-btn-danger");
    expect(conflictModalBtn).not.toBeNull();
    conflictModalBtn!.click();
    await flushMicrotasks(4);
    expect(exportPostCalls).toBe(1);
    const exportDone = resolveExportBarrier as (() => void) | null;
    if (exportDone) exportDone();
    await firstExport;

    await openExternalStorageBrowserModal(apiStub, storageItem, "folder-w");
    await flushMicrotasks(4);
    expect(env.doc.body.textContent).toContain("3.00 MB");

    const adminContainer = env.doc.createElement("div");
    env.doc.body.appendChild(adminContainer);
    await renderExternalStoragesSection(adminContainer as unknown as HTMLElement, apiStub);
    const editBtn = adminContainer.querySelectorAll("button").find((btn) => btn.textContent === t("docspace.contextMenu.edit"));
    expect(editBtn).toBeDefined();
    editBtn!.click();
    await flushMicrotasks(2);

    const modalInputs = env.doc.querySelectorAll(".ds-modal input.ds-input");
    expect(modalInputs[0]!.value).toBe("OSS Backup");
    modalInputs[0]!.value = "OSS Backup Renamed";
    const saveBtn = env.doc.querySelector(".ds-modal .ds-btn-primary");
    saveBtn!.click();
    await flushMicrotasks(6);
    expect(patchPayloads.length).toBe(1);
    expect(patchPayloads[0]!.name).toBe("OSS Backup Renamed");
    expect("secretKey" in patchPayloads[0]!).toBe(false);
    env.cleanup();
  });

  it("R13-07: Webhook HMAC 徽标、编辑与密钥留空保持、非 2xx 状态色、重放反馈与 requestHeaders 详情渲染", async () => {
    expect(isValidWebhookHttpUrl("https://hooks.example.com/docspace")).toBe(true);
    expect(isValidWebhookHttpUrl("javascript:alert(1)")).toBe(false);
    expect(resolveWebhookStatusBadgeClass(204)).toContain("is-ok");
    expect(resolveWebhookStatusBadgeClass(404)).toContain("is-warn");
    expect(resolveWebhookStatusBadgeClass(502)).toContain("is-err");

    const env = installTestBrowserEnv();
    const webhookPatches: Array<Record<string, unknown>> = [];
    const apiStub = {
      request: vi.fn(async (method: string, url: string, body?: Record<string, unknown>) => {
        if (method === "GET" && url === "/api/v1/webhooks") {
          return [{
            id: "wh-1",
            name: "Ops Hook",
            payloadUrl: "https://hooks.example.com/ops",
            hasSecret: true,
            isEnabled: true,
            triggers: ["file.created"]
          }];
        }
        if (method === "GET" && url === "/api/v1/webhooks/wh-1/deliveries") {
          return [{
            id: 88,
            webhookId: "wh-1",
            triggerName: "file.created",
            responseStatus: 500,
            durationMs: 120,
            createdAt: "2026-11-24T10:00:00Z"
          }];
        }
        if (method === "PATCH" && url === "/api/v1/webhooks/wh-1") {
          webhookPatches.push(body ?? {});
          return { updated: true };
        }
        if (method === "POST" && url === "/api/v1/webhook-deliveries/88/replay") {
          return { id: 89, responseStatus: 502 };
        }
        if (method === "GET" && url === "/api/v1/webhook-deliveries/88") {
          return {
            triggerName: "file.created",
            requestHeaders: JSON.stringify({ "X-DocSpace-Signature-256": "sha256=deadbeef" }),
            requestBody: "{\"event\":\"file.created\"}",
            responseStatus: 500,
            responseBody: "Internal Error",
            durationMs: 120
          };
        }
        return {};
      })
    } as unknown as DocSpaceApiClient;

    const devHost = env.doc.createElement("div");
    env.doc.body.appendChild(devHost);
    await renderDeveloperToolsPanel(devHost as unknown as HTMLElement, apiStub, "webhooks", () => undefined, makeSampleUser());

    expect(devHost.querySelector(".ds-webhook-hmac-badge.is-signed")?.textContent).toBe(t("docspace.r13.webhookHmacActiveBadge"));
    expect(devHost.querySelector(".ds-webhook-status-badge.is-err")?.textContent).toBe("HTTP 500");

    const replayBtn = devHost.querySelectorAll("button").find((btn) => btn.textContent === t("docspace.devtools.replayBtn"));
    replayBtn!.click();
    await flushMicrotasks(8);
    const allToasts = env.doc.querySelectorAll(".ds-toast-item");
    expect(allToasts[allToasts.length - 1]?.textContent).toContain("HTTP 502");

    const editHookBtn = devHost.querySelectorAll("button").find((btn) => btn.textContent === t("docspace.contextMenu.edit"));
    editHookBtn!.click();
    await flushMicrotasks(2);
    const urlInput = env.doc.querySelector(".ds-modal input.ds-input");
    urlInput!.value = "https://hooks.example.com/ops-v2";
    env.doc.querySelector(".ds-modal .ds-btn-primary")!.click();
    await flushMicrotasks(6);
    expect(webhookPatches[0]?.payloadUrl).toBe("https://hooks.example.com/ops-v2");
    expect("secretKey" in (webhookPatches[0] ?? {})).toBe(false);

    env.doc.querySelectorAll(".ds-modal-backdrop").forEach((el) => el.remove());
    await inspectWebhookDeliveryDetail(apiStub, 88);
    const detailPre = env.doc.querySelector(".ds-modal pre.ds-code-preview");
    expect(detailPre?.textContent).toContain("X-DocSpace-Signature-256");
    env.cleanup();
  });

  it("R13-08: CSV 严格 UTF-8 与 GB18030 中文回退解码、损坏字节阻断及 RFC 4180 未闭合引号/分号物理行号定位", async () => {
    const utf8WithBom = new Uint8Array([
      0xef, 0xbb, 0xbf,
      ...new TextEncoder().encode("username,displayName,email\nzhangsan,张三,zs@example.com\n")
    ]);
    const resUtf8 = decodeCsvArrayBufferStrict(utf8WithBom.buffer);
    expect(resUtf8.ok).toBe(true);
    if (resUtf8.ok) {
      expect(resUtf8.encoding).toBe("utf-8");
      expect(resUtf8.text.startsWith("username,")).toBe(true);
    }

    // GB18030 / GBK bytes for: username,displayName\nlisi,李四\n ("李" = 0xC0 0xEE, "四" = 0xCB 0xC4)
    const gbkBytes = new Uint8Array([
      ...new TextEncoder().encode("username,displayName\nlisi,"),
      0xc0, 0xee, 0xcb, 0xc4, 0x0a
    ]);
    const resGbk = decodeCsvArrayBufferStrict(gbkBytes.buffer);
    expect(resGbk.ok).toBe(true);
    if (resGbk.ok) {
      expect(resGbk.encoding).toBe("gb18030");
      expect(resGbk.text).toContain("lisi,李四");
    }

    const nulCorrupted = new Uint8Array([0x75, 0x00, 0x73, 0x00]);
    expect(decodeCsvArrayBufferStrict(nulCorrupted.buffer).ok).toBe(false);

    const invalidTrailingByte = new Uint8Array([0x61, 0x2c, 0xff]);
    expect(decodeCsvArrayBufferStrict(invalidTrailingByte.buffer).ok).toBe(false);

    const validMultilineQuoted = "username,displayName,note\nalice,\"Alice\n研发部;组长\",\"含\"\"引号\"\"正常\"\n";
    expect(precheckCsvRfc4180Syntax(validMultilineQuoted)).toBe("");

    const unclosedAtLine3 = "username,displayName\nalice,\"第一行\n第二行\",ok\nbob,\"未闭合备注\ncarol,Carol\n";
    const quoteErr = precheckCsvRfc4180Syntax(unclosedAtLine3);
    expect(quoteErr).toBe(t("docspace.r13.csvUnclosedQuoteErr", { line: 4 }));

    const semicolonAtLine2 = "username,displayName,email\nalice;Alice;alice@example.com\n";
    expect(precheckCsvRfc4180Syntax(semicolonAtLine2)).toBe(t("docspace.r13.csvSemicolonDelimiterErr", { line: 2 }));

    const env = installTestBrowserEnv();
    const postSpy = vi.fn();
    const apiStub = {
      request: vi.fn(async (method: string) => {
        if (method === "POST") postSpy();
        return [];
      })
    } as unknown as DocSpaceApiClient;
    const sec = env.doc.createElement("div");
    env.doc.body.appendChild(sec);
    await renderDataImportSection(sec as unknown as HTMLElement, apiStub);
    const fileInput = sec.querySelector("input[type='file']");
    const badCsvBytes = new TextEncoder().encode("username;displayName;email\n");
    fileInput!.files = [{
      name: "bad.csv",
      size: badCsvBytes.byteLength,
      arrayBuffer: async () => badCsvBytes.buffer
    } as unknown as File];
    fileInput!.dispatchEvent(makeDomEvent("change"));
    await flushMicrotasks(8);
    expect(postSpy).not.toHaveBeenCalled();
    expect(sec.querySelector(".ds-auth-error")?.textContent).toContain("1");
    env.cleanup();
  });

  it("R13-11: NFC 组合字符与本地化目录名匹配，以及深层搜索未返回前展示加载态而非假空结果", async () => {
    const nfdQuery = normalizeSearchKeywordNfc("Cafe\u0301");
    const nfcFolder = makeSampleFolder({ title: "Café 设计稿" });
    expect(matchesFolderSearchQuery(nfcFolder, nfdQuery)).toBe(true);

    setLocale("zh-CN");
    const aiKnowledgeFolder = makeSampleFolder({ title: "Knowledge", folderType: "ai_knowledge" });
    expect(matchesFolderSearchQuery(aiKnowledgeFolder, normalizeSearchKeywordNfc("知识库"))).toBe(true);

    vi.useFakeTimers();
    const env = installTestBrowserEnv("http://localhost:8080/?app=docspace&section=my");
    env.win.localStorage.setItem(TOKEN_STORAGE_KEY, "tok-search");
    let resolveSearch: ((listing: FolderListing) => void) | null = null;

    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/v1/portal/bootstrap")) {
        return jsonResp({ isInitialized: true, portalTitle: "DocSpace", defaultLocale: "zh-CN" });
      }
      if (url.includes("/api/v1/auth/me")) return jsonResp(makeSampleUser());
      if (url.includes("/api/v1/portal/public-banner")) return jsonResp({ timezoneName: "Asia/Shanghai" });
      if (url.includes("/api/v1/entries/search")) {
        return new Promise<Response>((resolve) => {
          resolveSearch = (data) => resolve(jsonResp(data));
        });
      }
      return jsonResp({ currentFolder: makeSampleFolder({ id: "my-root" }), breadcrumbs: [], folders: [], files: [] });
    }));

    const controller = new DocSpaceWorkspaceController();
    controller.mount();
    await flushMicrotasks(50);

    const searchInput = env.doc.querySelector("input.ds-search-input");
    expect(searchInput).not.toBeNull();
    searchInput!.value = "深层合同";
    searchInput!.dispatchEvent(makeDomEvent("input", { isComposing: false }));

    expect(env.doc.querySelector("[data-state='deep-search-loading']")).not.toBeNull();
    expect(env.doc.body.textContent).not.toContain("未找到匹配结果");

    vi.advanceTimersByTime(350);
    await flushMicrotasks(20);
    const finishSearch = resolveSearch as ((data: FolderListing) => void) | null;
    if (finishSearch) {
      finishSearch({
        breadcrumbs: [],
        folders: [],
        files: [makeSampleFile({ id: "deep-1", title: "深层合同_2026.docx" })]
      });
    }
    await flushMicrotasks(20);
    expect(env.doc.querySelector("[data-state='deep-search-loading']")).toBeNull();
    expect(env.doc.body.textContent).toContain("深层合同_2026.docx");
    env.cleanup();
  });

  it("R13-12: TS SDK 与 public/docspace-sdk.js 支持 30s/120s 超时、destroyFrame 拒绝挂起项与续期 .catch 保护", async () => {
    vi.useFakeTimers();
    expect(SDK_RPC_DEFAULT_TIMEOUT_MS).toBe(30_000);
    expect(SDK_RPC_UPLOAD_TIMEOUT_MS).toBe(120_000);

    const env = installTestBrowserEnv("http://localhost:8080/");
    const slotTs = env.doc.createElement("div");
    slotTs.id = "sdk-ts-slot";
    const slotJs = env.doc.createElement("div");
    slotJs.id = "sdk-js-slot";
    env.doc.body.append(slotTs, slotJs);

    const sdkInstance = await DocSpaceSDK.initManager({
      frameId: "sdk-ts-slot",
      src: "https://space.example.com",
      checkCsp: false
    });

    const normalPromise = sdkInstance.getRooms();
    const uploadPromise = sdkInstance.uploadArrayBuffer("f-1", "a.bin", new ArrayBuffer(4));
    let normalErr = "";
    let uploadErr = "";
    normalPromise.catch((err: Error) => {
      normalErr = err.message;
    });
    uploadPromise.catch((err: Error) => {
      uploadErr = err.message;
    });

    vi.advanceTimersByTime(30_000);
    await flushMicrotasks(4);
    expect(normalErr).toContain("timeout");
    expect(uploadErr).toBe("");

    vi.advanceTimersByTime(90_000);
    await flushMicrotasks(4);
    expect(uploadErr).toContain("timeout");

    const pendingBeforeDestroy = sdkInstance.getFiles();
    let destroyErr = "";
    pendingBeforeDestroy.catch((err: Error) => {
      destroyErr = err.message;
    });
    sdkInstance.destroyFrame();
    await flushMicrotasks(4);
    expect(destroyErr).toBe("DocSpace SDK frame destroyed");

    // Verify UMD public/docspace-sdk.js behavior & onTokenRefreshRequired .catch safety
    const { fsMod, pathMod, vmMod } = await loadNodeHelpers();
    const umdSource = fsMod.readFileSync(pathMod.resolve("public/docspace-sdk.js"), "utf8");
    const capturedRefreshErrors: Error[] = [];
    vmMod.runInNewContext(umdSource, {
      window: env.win,
      globalThis: env.win,
      document: env.doc,
      URL,
      URLSearchParams,
      Promise,
      Object,
      Error,
      String,
      Array,
      Math,
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout
    });

    const umdSdk = (env.win as unknown as {
      DocSpace: {
        SDK: {
          initManager: (cfg: Record<string, unknown>) => {
            getRooms: () => Promise<unknown>;
            destroyFrame: () => void;
          };
        };
      };
    }).DocSpace.SDK;

    const umdFrame = umdSdk.initManager({
      frameId: "sdk-js-slot",
      src: "https://space.example.com",
      checkCsp: false,
      accessToken: "init-tok",
      tokenExpiresInSec: 61,
      onTokenRefreshRequired: () => Promise.reject(new Error("oauth refresh boom")),
      onError: (err: Error) => capturedRefreshErrors.push(err)
    });

    vi.advanceTimersByTime(1500);
    await flushMicrotasks(6);
    expect(capturedRefreshErrors.map((err) => err.message)).toContain("oauth refresh boom");

    const umdPending = umdFrame.getRooms();
    let umdDestroyedMsg = "";
    umdPending.catch((err: Error) => {
      umdDestroyedMsg = err.message;
    });
    umdFrame.destroyFrame();
    await flushMicrotasks(4);
    expect(umdDestroyedMsg).toBe("DocSpace SDK frame destroyed");
    env.cleanup();
  });

  it("R13-13: 单设备在线禁用「下线其他全部设备」按钮，且 MCP 列表启停具备防连点锁与错误提示", async () => {
    const env = installTestBrowserEnv();
    let sessionListCount = 1;
    let mcpPatchCalls = 0;
    let rejectMcpPatch: ((err: Error) => void) | null = null;

    const apiStub = {
      request: vi.fn((method: string, url: string) => {
        if (url === "/api/v1/portal/settings") {
          return Promise.resolve({
            portalTitle: "DocSpace",
            brandName: "DocSpace",
            defaultLocale: "zh-CN",
            maxPaidSeats: 50,
            allowExternalShare: true,
            tfaMode: "none",
            passwordMinLen: 8,
            cspAllowedOrigins: [],
            ipWhitelistCidrs: []
          });
        }
        if (url === "/api/v1/security/sessions") {
          const items = Array.from({ length: sessionListCount }, (_, idx) => ({
            id: `sess-${idx + 1}`,
            clientIp: "127.0.0.1",
            userAgent: "Chrome",
            isCurrent: idx === 0,
            lastSeenAt: "2026-11-24T00:00:00Z"
          }));
          return Promise.resolve(items);
        }
        if (url === "/api/v1/auth/me") return Promise.resolve(makeSampleUser());
        if (url === "/api/v1/ai/settings") return Promise.resolve(null);
        if (url === "/api/v1/mcp/servers" && method === "GET") {
          return Promise.resolve([{
            id: "mcp-1",
            name: "Docs MCP",
            transport: "streamable_http",
            serverUrl: "https://mcp.example.com/sse",
            hasAuthHeader: false,
            description: "",
            isEnabled: true,
            tools: [],
            lastStatus: "ok"
          }]);
        }
        if (url === "/api/v1/mcp/servers/mcp-1" && method === "PATCH") {
          mcpPatchCalls += 1;
          return new Promise((_resolve, reject) => {
            rejectMcpPatch = reject;
          });
        }
        return Promise.resolve([]);
      }),
      listMetadataTemplates: vi.fn(async () => [])
    } as unknown as DocSpaceApiClient;

    vi.stubGlobal("fetch", vi.fn(async () => jsonResp({ timezoneName: "Asia/Shanghai" })));

    const settingsSlot = env.doc.createElement("div");
    env.doc.body.appendChild(settingsSlot);
    await renderPortalSettingsPanel(settingsSlot as unknown as HTMLElement, apiStub, makeSampleUser(), "security");
    const revokeBtnSingle = settingsSlot.querySelectorAll("button").find((btn) => btn.textContent === t("docspace.admin.revokeOthersBtn"));
    expect(revokeBtnSingle?.disabled).toBe(true);

    sessionListCount = 2;
    await renderPortalSettingsPanel(settingsSlot as unknown as HTMLElement, apiStub, makeSampleUser(), "security");
    const revokeBtnMulti = settingsSlot.querySelectorAll("button").find((btn) => btn.textContent === t("docspace.admin.revokeOthersBtn"));
    expect(revokeBtnMulti?.disabled).toBe(false);

    const mcpSlot = env.doc.createElement("div");
    env.doc.body.appendChild(mcpSlot);
    await renderAiAndMcpSettingsSection(mcpSlot as unknown as HTMLElement, apiStub);
    const toggleMcpBtn = mcpSlot.querySelectorAll("button").find((btn) => btn.textContent === t("docspace.devtools.disableBtn"));
    expect(toggleMcpBtn).toBeDefined();

    toggleMcpBtn!.click();
    expect(toggleMcpBtn!.disabled).toBe(true);
    toggleMcpBtn!.click();
    await flushMicrotasks(2);
    expect(mcpPatchCalls).toBe(1);

    const triggerReject = rejectMcpPatch as ((err: Error) => void) | null;
    if (triggerReject) triggerReject(new Error("MCP 服务网关无响应"));
    await flushMicrotasks(6);
    expect(toggleMcpBtn!.disabled).toBe(false);
    const toasts = env.doc.querySelectorAll(".ds-toast-item");
    expect(toasts[toasts.length - 1]?.textContent).toContain("MCP 服务网关无响应");
    env.cleanup();
  });
});
