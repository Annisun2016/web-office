import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale, t } from "../../i18n";
import {
  applySdkModeSessionConstraints,
  installSdkChildFrameReceiver,
  SDK_FORBID_FOLDER_SWITCH_MODES,
  setSdkCspAllowedOrigins
} from "../../sdk/childFrameReceiver";
import { DocSpaceSdkFrameInstance, sanitizeSdkConfigPatch } from "../../sdk/docspaceSdk";
import { canResetMemberCredentialsInDirectory, renderAccountsDirectoryPanel } from "../adminAccountsView";
import { DocSpaceApiClient } from "../apiClient";
import { renderBackupAndRestoreSection, renderExternalStoragesSection } from "../backupAndStorageViews";
import { renderDeveloperToolsPanel } from "../devToolsViews";
import { DocSpaceEditorSessionController, type EditorHostKernelBridge } from "../editorHostBridge";
import { isArchivedFolderEntry, renderInspectorDrawer, type InspectorTabId } from "../inspectorDrawer";
import { renderShareAndLinksTab, setPortalSharePolicyCache } from "../inspectorShareSection";
import type {
  BootstrapStatus,
  EditorOpenConfig,
  EditorPermissions,
  EntryCapabilities,
  FileEntry,
  FolderEntry,
  FolderListing,
  PortalCapabilities,
  UserProfile
} from "../types";
import { DocSpaceWorkspaceController, registerHostEditorOpenHandler } from "../workspaceApp";
import { DocSpaceCollabSocket, MAX_UNCONFIRMED_ABNORMAL_CLOSES } from "../wsClient";

interface FsModuleLike {
  readFileSync: (filePath: string, encoding: string) => string;
}

interface PathModuleLike {
  resolve: (...segments: string[]) => string;
}

async function readRepoTextFile(relFromRepoRoot: string): Promise<string> {
  const fsSpec = "node:fs";
  const pathSpec = "node:path";
  const fsMod = (await import(/* @vite-ignore */ fsSpec)) as unknown as FsModuleLike;
  const pathMod = (await import(/* @vite-ignore */ pathSpec)) as unknown as PathModuleLike;
  return fsMod.readFileSync(pathMod.resolve(relFromRepoRoot), "utf8");
}

interface FakeListenerRecord {
  handler: (ev: FakeDomEvent) => void;
  capture: boolean;
}

class FakeDomEvent {
  readonly type: string;
  key = "";
  code = "";
  shiftKey = false;
  ctrlKey = false;
  metaKey = false;
  bubbles = false;
  clientX = 0;
  clientY = 0;
  origin = "";
  source: unknown = null;
  data: unknown = undefined;
  detail: unknown = undefined;
  target: unknown = null;
  defaultPrevented = false;
  propagationStopped = false;

  constructor(type: string, init: Record<string, unknown> = {}) {
    this.type = type;
    Object.assign(this, init);
  }

  preventDefault(): void {
    this.defaultPrevented = true;
  }

  stopPropagation(): void {
    this.propagationStopped = true;
  }

  stopImmediatePropagation(): void {
    this.propagationStopped = true;
  }
}

class FakeClassList {
  constructor(private readonly owner: FakeElement) {}

  private tokens(): string[] {
    return this.owner.className.split(/\s+/).filter(Boolean);
  }

  add(...names: string[]): void {
    const next = new Set(this.tokens());
    for (const item of names) {
      if (item) next.add(item);
    }
    this.owner.className = [...next].join(" ");
  }

  remove(...names: string[]): void {
    const drop = new Set(names);
    this.owner.className = this.tokens().filter((tok) => !drop.has(tok)).join(" ");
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

function matchesSingleCompound(el: FakeElement, rawCompound: string): boolean {
  if (rawCompound.includes(":not([disabled])") && el.disabled) return false;
  let rest = rawCompound.replace(/:not\(\[disabled\]\)/g, "").replace(/:last-child/g, "");
  const attrRegex = /\[([^\]=]+)(?:=['"]?([^'"\]]*)['"]?)?\]/g;
  let attrMatch = attrRegex.exec(rest);
  while (attrMatch) {
    const attrKey = attrMatch[1]!.trim();
    const expectedVal = attrMatch[2];
    const actualVal = el.getAttribute(attrKey);
    if (actualVal === null) return false;
    if (expectedVal !== undefined && actualVal !== expectedVal) return false;
    attrMatch = attrRegex.exec(rest);
  }
  rest = rest.replace(attrRegex, "");
  const idHit = rest.match(/#([A-Za-z0-9_-]+)/);
  if (idHit && el.id !== idHit[1]) return false;
  rest = rest.replace(/#[A-Za-z0-9_-]+/g, "");
  for (const clsHit of rest.matchAll(/\.([A-Za-z0-9_-]+)/g)) {
    if (!el.classList.contains(clsHit[1]!)) return false;
  }
  rest = rest.replace(/\.[A-Za-z0-9_-]+/g, "").trim();
  return !rest || rest === "*" || el.tagName.toLowerCase() === rest.toLowerCase();
}

function matchesCssSelector(el: FakeElement, selector: string, scopeRoot?: FakeElement): boolean {
  const clean = selector.trim();
  if (!clean) return false;
  if (clean.includes(",")) {
    return clean.split(",").some((part) => matchesCssSelector(el, part, scopeRoot));
  }
  if (clean.startsWith(":scope > ")) {
    const directPart = clean.slice(":scope > ".length).trim();
    if (scopeRoot && el.parentNode !== scopeRoot) return false;
    return matchesSingleCompound(el, directPart);
  }
  const tokens = clean.split(/\s+/).filter((tok) => tok !== ">");
  if (tokens.length === 0 || !matchesSingleCompound(el, tokens[tokens.length - 1]!)) return false;
  let cursor = el.parentNode;
  for (let i = tokens.length - 2; i >= 0; i -= 1) {
    while (cursor && !matchesSingleCompound(cursor, tokens[i]!)) {
      cursor = cursor.parentNode;
    }
    if (!cursor) return false;
    cursor = cursor.parentNode;
  }
  return true;
}

class FakeElement {
  tagName: string;
  id = "";
  className = "";
  type = "";
  value = "";
  src = "";
  href = "";
  download = "";
  title = "";
  placeholder = "";
  checked = false;
  indeterminate = false;
  disabled = false;
  readOnly = false;
  tabIndex = -1;
  scrollTop = 0;
  files: File[] = [];
  contentWindow: { postMessage: ReturnType<typeof vi.fn> } | null = null;
  style: Record<string, string> = { cssText: "", display: "", visibility: "" };
  readonly dataset: Record<string, string> = {};
  readonly classList = new FakeClassList(this);
  parentNode: FakeElement | null = null;
  readonly children: FakeElement[] = [];
  ownerDoc: FakeDocument | null = null;
  private textVal = "";
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, FakeListenerRecord[]>();

  constructor(tag: string, ownerDoc?: FakeDocument) {
    this.tagName = tag.toUpperCase();
    this.ownerDoc = ownerDoc ?? null;
    if (this.tagName === "IFRAME") {
      this.contentWindow = { postMessage: vi.fn() };
    }
  }

  get parentElement(): FakeElement | null {
    return this.parentNode;
  }

  get childNodes(): FakeElement[] {
    return this.children;
  }

  get childElementCount(): number {
    return this.children.filter((item) => item.tagName !== "#TEXT").length;
  }

  get firstChild(): FakeElement | null {
    return this.children[0] ?? null;
  }

  get lastElementChild(): FakeElement | null {
    const elems = this.children.filter((item) => item.tagName !== "#TEXT");
    return elems[elems.length - 1] ?? null;
  }

  get options(): FakeElement[] {
    return this.children.filter((item) => item.tagName === "OPTION");
  }

  get isConnected(): boolean {
    if (!this.ownerDoc) return false;
    let cur: FakeElement | null = this;
    while (cur) {
      if (cur === this.ownerDoc.body || cur === this.ownerDoc.documentElement) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  get textContent(): string {
    if (this.children.length === 0) return this.textVal;
    return this.textVal + this.children.map((ch) => ch.textContent).join("");
  }

  set textContent(next: string) {
    this.textVal = String(next ?? "");
    for (const ch of this.children) ch.parentNode = null;
    this.children.length = 0;
  }

  get innerHTML(): string {
    return this.textContent;
  }

  set innerHTML(next: string) {
    this.textVal = String(next ?? "").replace(/<[^>]+>/g, "");
    for (const ch of this.children) ch.parentNode = null;
    this.children.length = 0;
  }

  setAttribute(name: string, val: string): void {
    const strVal = String(val);
    this.attrs.set(name, strVal);
    if (name === "id") this.id = strVal;
    if (name === "class") this.className = strVal;
    if (name.startsWith("data-")) {
      const camel = name.slice(5).replace(/-([a-z])/g, (_all, ch: string) => ch.toUpperCase());
      this.dataset[camel] = strVal;
    }
  }

  getAttribute(name: string): string | null {
    if (name === "id" && this.id) return this.id;
    if (name === "class" && this.className) return this.className;
    if (name === "type" && this.type) return this.type;
    if (name.startsWith("data-")) {
      const camel = name.slice(5).replace(/-([a-z])/g, (_all, ch: string) => ch.toUpperCase());
      if (camel in this.dataset) return this.dataset[camel]!;
    }
    return this.attrs.get(name) ?? null;
  }

  removeAttribute(name: string): void {
    this.attrs.delete(name);
    if (name.startsWith("data-")) {
      const camel = name.slice(5).replace(/-([a-z])/g, (_all, ch: string) => ch.toUpperCase());
      delete this.dataset[camel];
    }
  }

  contains(other: unknown): boolean {
    let cur = other as FakeElement | null;
    while (cur && typeof cur === "object") {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  appendChild<TChild extends FakeElement>(child: TChild): TChild {
    if (child.tagName === "#DOCUMENT-FRAGMENT") {
      for (const sub of [...child.children]) this.appendChild(sub);
      return child;
    }
    if (child.parentNode) child.remove();
    child.parentNode = this;
    this.propagateOwnerDoc(child);
    this.children.push(child);
    if (this.tagName === "SELECT" && !this.value && child.tagName === "OPTION") {
      this.value = child.value;
    }
    return child;
  }

  private propagateOwnerDoc(node: FakeElement): void {
    node.ownerDoc = this.ownerDoc;
    for (const sub of node.children) this.propagateOwnerDoc(sub);
  }

  append(...nodes: Array<FakeElement | string>): void {
    for (const item of nodes) {
      if (typeof item === "string") {
        const txt = new FakeElement("#text", this.ownerDoc ?? undefined);
        txt.textContent = item;
        this.appendChild(txt);
      } else {
        this.appendChild(item);
      }
    }
  }

  prepend(...nodes: FakeElement[]): void {
    for (let i = nodes.length - 1; i >= 0; i -= 1) {
      const item = nodes[i]!;
      if (item.parentNode) item.remove();
      item.parentNode = this;
      this.propagateOwnerDoc(item);
      this.children.unshift(item);
    }
  }

  replaceChildren(...nodes: Array<FakeElement | string>): void {
    this.innerHTML = "";
    this.append(...nodes);
  }

  replaceWith(replacement: FakeElement): void {
    if (!this.parentNode) return;
    const parent = this.parentNode;
    const idx = parent.children.indexOf(this);
    if (idx < 0) return;
    this.parentNode = null;
    replacement.parentNode = parent;
    parent.propagateOwnerDoc(replacement);
    parent.children[idx] = replacement;
  }

  remove(): void {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx >= 0) this.parentNode.children.splice(idx, 1);
    this.parentNode = null;
  }

  getBoundingClientRect(): { left: number; top: number; right: number; bottom: number; width: number; height: number } {
    return { left: 20, top: 20, right: 220, bottom: 60, width: 200, height: 40 };
  }

  closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur) {
      if (cur.tagName !== "#TEXT" && matchesCssSelector(cur, selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  querySelector<TNode = FakeElement>(selector: string): TNode | null {
    return this.querySelectorAll<TNode>(selector)[0] ?? null;
  }

  querySelectorAll<TNode = FakeElement>(selector: string): TNode[] {
    const matched: FakeElement[] = [];
    const walk = (root: FakeElement): void => {
      for (const child of root.children) {
        if (child.tagName !== "#TEXT" && matchesCssSelector(child, selector, this)) {
          matched.push(child);
        }
        walk(child);
      }
    };
    walk(this);
    return matched as unknown as TNode[];
  }

  addEventListener(type: string, handler: (ev: FakeDomEvent) => void, opts?: boolean | { capture?: boolean }): void {
    const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
    const list = this.listeners.get(type) ?? [];
    list.push({ handler, capture });
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, handler: (ev: FakeDomEvent) => void): void {
    const list = this.listeners.get(type);
    if (list) this.listeners.set(type, list.filter((rec) => rec.handler !== handler));
  }

  dispatchEvent(ev: FakeDomEvent): boolean {
    if (!ev.target) ev.target = this;
    let cur: FakeElement | null = this;
    while (cur) {
      for (const rec of [...(cur.listeners.get(ev.type) ?? [])]) {
        rec.handler(ev);
      }
      if (!ev.bubbles || ev.propagationStopped) break;
      cur = cur.parentNode;
    }
    return !ev.defaultPrevented;
  }

  click(): void {
    if (this.disabled) return;
    if (this.type === "checkbox") {
      this.checked = !this.checked;
      this.dispatchEvent(new FakeDomEvent("click", { target: this, bubbles: true }));
      this.dispatchEvent(new FakeDomEvent("change", { target: this, bubbles: true }));
      return;
    }
    this.dispatchEvent(new FakeDomEvent("click", { target: this, bubbles: true }));
  }

  focus(): void {
    if (this.ownerDoc) this.ownerDoc.activeElement = this;
  }

  blur(): void {
    if (this.ownerDoc && this.ownerDoc.activeElement === this) {
      this.ownerDoc.activeElement = null;
    }
  }
}

class FakeDocument {
  readonly documentElement = new FakeElement("html", this);
  readonly body = new FakeElement("body", this);
  activeElement: FakeElement | null = null;
  title = "";
  referrer = "";
  visibilityState = "visible";
  private readonly listeners = new Map<string, Array<(ev: FakeDomEvent) => void>>();

  createElement(tag: string): FakeElement {
    return new FakeElement(tag, this);
  }

  createElementNS(_ns: string, tag: string): FakeElement {
    return new FakeElement(tag, this);
  }

  createTextNode(text: string): FakeElement {
    const node = new FakeElement("#text", this);
    node.textContent = text;
    return node;
  }

  createDocumentFragment(): FakeElement {
    return new FakeElement("#DOCUMENT-FRAGMENT", this);
  }

  getElementById(id: string): FakeElement | null {
    return this.body.querySelector(`#${id}`);
  }

  querySelector<TNode = FakeElement>(selector: string): TNode | null {
    return this.body.querySelector<TNode>(selector);
  }

  querySelectorAll<TNode = FakeElement>(selector: string): TNode[] {
    return this.body.querySelectorAll<TNode>(selector);
  }

  addEventListener(type: string, handler: (ev: FakeDomEvent) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(handler);
    this.listeners.set(type, arr);
  }

  removeEventListener(type: string, handler: (ev: FakeDomEvent) => void): void {
    const arr = this.listeners.get(type);
    if (arr) this.listeners.set(type, arr.filter((item) => item !== handler));
  }

  dispatchEvent(ev: FakeDomEvent): boolean {
    for (const handler of [...(this.listeners.get(ev.type) ?? [])]) handler(ev);
    return !ev.defaultPrevented;
  }
}

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length(): number {
      return map.size;
    },
    clear: (): void => map.clear(),
    getItem: (key: string): string | null => map.get(key) ?? null,
    key: (idx: number): string | null => [...map.keys()][idx] ?? null,
    removeItem: (key: string): void => {
      map.delete(key);
    },
    setItem: (key: string, val: string): void => {
      map.set(key, String(val));
    }
  };
}

class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: FakeWebSocket[] = [];

  readyState = FakeWebSocket.CONNECTING;
  readonly url: string;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;
  readonly sentFrames: string[] = [];

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }

  send(payload: string): void {
    this.sentFrames.push(payload);
  }

  close(): void {
    this.readyState = FakeWebSocket.CLOSED;
  }

  simulateClose(code: number): void {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.({ code });
  }
}

interface FakeWindowHarness {
  location: { href: string; origin: string; search: string; protocol: string; host: string };
  parent: unknown;
  history: { pushState: (_st: unknown, _ti: string, url?: string) => void; replaceState: (_st: unknown, _ti: string, url?: string) => void };
  localStorage: Storage;
  sessionStorage: Storage;
  navigator: { onLine: boolean; clipboard: { writeText: ReturnType<typeof vi.fn> } };
  __DOCSPACE_SDK_HOST_HOOKS__?: {
    openFile?: (fileId: string, mode?: string) => Promise<unknown> | unknown;
    setConfig?: (patch: Record<string, unknown>) => Promise<unknown> | unknown;
  };
  applyUrl: (rawUrl: string) => void;
  addEventListener: (type: string, fn: (ev: FakeDomEvent) => void) => void;
  removeEventListener: (type: string, fn: (ev: FakeDomEvent) => void) => void;
  dispatchEvent: (ev: FakeDomEvent) => boolean;
  setTimeout: typeof setTimeout;
  clearTimeout: typeof clearTimeout;
  setInterval: typeof setInterval;
  clearInterval: typeof clearInterval;
  getComputedStyle: () => { display: string; visibility: string };
}

let fakeDoc: FakeDocument;
let fakeWin: FakeWindowHarness;

function createFakeWindowHarness(localStore: Storage, sessionStore: Storage): FakeWindowHarness {
  const winListeners = new Map<string, Array<(ev: FakeDomEvent) => void>>();
  const loc = { href: "http://localhost:5173/?app=docspace", origin: "http://localhost:5173", search: "?app=docspace", protocol: "http:", host: "localhost:5173" };
  const applyUrl = (rawUrl: string): void => {
    const parsed = new URL(rawUrl, loc.origin);
    Object.assign(loc, { href: parsed.href, origin: parsed.origin, search: parsed.search, protocol: parsed.protocol, host: parsed.host });
  };
  const harness: FakeWindowHarness = {
    location: loc,
    parent: null,
    localStorage: localStore,
    sessionStorage: sessionStore,
    navigator: { onLine: true, clipboard: { writeText: vi.fn(async () => undefined) } },
    history: {
      pushState: (_st, _ti, nextUrl) => { if (nextUrl) applyUrl(nextUrl); },
      replaceState: (_st, _ti, nextUrl) => { if (nextUrl) applyUrl(nextUrl); }
    },
    applyUrl,
    addEventListener: (type, fn) => {
      const list = winListeners.get(type) ?? [];
      list.push(fn);
      winListeners.set(type, list);
    },
    removeEventListener: (type, fn) => {
      const list = winListeners.get(type);
      if (list) winListeners.set(type, list.filter((item) => item !== fn));
    },
    dispatchEvent: (ev) => {
      for (const fn of [...(winListeners.get(ev.type) ?? [])]) fn(ev);
      return !ev.defaultPrevented;
    },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    setInterval: globalThis.setInterval.bind(globalThis),
    clearInterval: globalThis.clearInterval.bind(globalThis),
    getComputedStyle: () => ({ display: "block", visibility: "visible" })
  };
  harness.parent = harness;
  return harness;
}

function installFakeBrowserGlobals(): void {
  fakeDoc = new FakeDocument();
  const localStore = createMemoryStorage();
  const sessionStore = createMemoryStorage();
  fakeWin = createFakeWindowHarness(localStore, sessionStore);
  class FakeCustomEvent extends FakeDomEvent {
    constructor(type: string, init?: { detail?: unknown }) {
      super(type, { detail: init?.detail });
    }
  }
  vi.stubGlobal("document", fakeDoc);
  vi.stubGlobal("window", fakeWin);
  vi.stubGlobal("HTMLElement", FakeElement);
  vi.stubGlobal("HTMLButtonElement", FakeElement);
  vi.stubGlobal("HTMLInputElement", FakeElement);
  vi.stubGlobal("HTMLSelectElement", FakeElement);
  vi.stubGlobal("localStorage", localStore);
  vi.stubGlobal("sessionStorage", sessionStore);
  vi.stubGlobal("navigator", fakeWin.navigator);
  vi.stubGlobal("CustomEvent", FakeCustomEvent);
  vi.stubGlobal("WebSocket", FakeWebSocket);
}

const ALL_ENTRY_CAPS: EntryCapabilities = {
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

const ADMIN_PORTAL_CAPS: PortalCapabilities = {
  isPaidSeat: true,
  hasPersonalSpace: true,
  canManagePortal: true,
  canManageAllUsers: true,
  canManageOwnGuests: true,
  canManageGroups: true,
  canCreateRooms: true,
  canCreatePortalLinks: true
};

function makeUser(overrides: Partial<UserProfile> = {}): UserProfile {
  return {
    id: "u-admin-1",
    username: "admin",
    email: "admin@corp.example.com",
    displayName: "Admin One",
    portalType: "admin",
    status: "active",
    activationStatus: "activated",
    quotaBytes: -1,
    avatarColor: "#2563eb",
    isTotpEnabled: false,
    capabilities: { ...ADMIN_PORTAL_CAPS },
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    ...overrides
  };
}

function makeFolder(id: string, title: string, overrides: Partial<FolderEntry> = {}): FolderEntry {
  return {
    id,
    folderType: "folder",
    rootFolderType: "user_root",
    ownerId: "u-admin-1",
    title,
    description: "",
    foldersCount: 0,
    filesCount: 0,
    usedBytes: 1024,
    isFavorite: false,
    effectiveRole: "room_owner",
    capabilities: { ...ALL_ENTRY_CAPS },
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    ...overrides
  };
}

function makeFile(id: string, title: string, overrides: Partial<FileEntry> = {}): FileEntry {
  return {
    id,
    folderId: "fld-1",
    rootFolderType: "user_root",
    ownerId: "u-admin-1",
    title,
    ext: ".docx",
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    componentKind: "writer",
    currentVersion: 1,
    versionGroup: 1,
    sizeBytes: 4096,
    blobSha256: "sha256-sample",
    isFavorite: false,
    isTemplate: false,
    effectiveRole: "editing",
    capabilities: { ...ALL_ENTRY_CAPS },
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    ...overrides
  };
}

function makeEditorPerms(overrides: Partial<EditorPermissions> = {}): EditorPermissions {
  return {
    edit: true,
    download: true,
    print: true,
    copy: true,
    review: true,
    comment: true,
    fillForms: true,
    modifyFilter: true,
    modifyContentControl: true,
    protect: true,
    ...overrides
  };
}

function makeOpenConfig(fileId: string, overrides: Partial<EditorOpenConfig> = {}): EditorOpenConfig {
  return {
    fileId,
    folderId: "fld-1",
    title: "FormDoc.pdf",
    ext: ".pdf",
    componentKind: "pdf",
    currentVersion: 1,
    versionGroup: 1,
    docKey: `dk-${fileId}`,
    mode: "edit",
    isQuotaDegradedReadOnly: false,
    isLockedByOther: false,
    isCustomFilterMode: false,
    permissions: makeEditorPerms(),
    ...overrides
  };
}

function makeBootstrap(overrides: Partial<BootstrapStatus> = {}): BootstrapStatus {
  return {
    isInitialized: true,
    portalTitle: "DocSpace",
    brandName: "Office",
    defaultLocale: "zh-CN",
    tfaMode: "none",
    cspAllowedOrigins: ["http://localhost:5173"],
    ...overrides
  };
}

async function flushMicrotasks(rounds = 8): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 2);
    });
  }
}

async function verifyR1701AndR1712AndR1713(): Promise<void> {
  const api = new DocSpaceApiClient("tok-r17");
  vi.spyOn(api, "getRoomSettings").mockResolvedValue(null as never);
  vi.spyOn(api, "request").mockResolvedValue({ roomTags: {} } as never);
  vi.spyOn(api, "listSubjectGrants").mockResolvedValue([]);
  vi.spyOn(api, "listExternalLinks").mockResolvedValue({ links: [], isPrimaryRevoked: false });
  const archivedRoom = makeFolder("rm-arch", "Archived Deal Room", { folderType: "editing_room", rootFolderType: "archive_root" });
  expect(isArchivedFolderEntry(archivedRoom)).toBe(true);

  const drawer = fakeDoc.createElement("aside");
  fakeDoc.body.appendChild(drawer);
  await renderInspectorDrawer(drawer as unknown as HTMLElement, api, { kind: "folder", item: archivedRoom }, "info", () => undefined, () => undefined);
  const archivedQuickTexts = drawer.querySelectorAll(".ds-inspector-quick-actions button").map((btn) => btn.textContent);
  expect(archivedQuickTexts).not.toContain(t("docspace.contextMenu.edit"));
  expect(archivedQuickTexts).not.toContain(t("docspace.contextMenu.rename"));

  let activeTab: InspectorTabId = "info";
  const fileItem = makeFile("file-tab", "Contract.docx");
  const rerenderTab = async (nextTab: InspectorTabId): Promise<void> => {
    activeTab = nextTab;
    await renderInspectorDrawer(drawer as unknown as HTMLElement, api, { kind: "file", item: fileItem }, activeTab, (picked) => void rerenderTab(picked), () => undefined);
  };
  await rerenderTab("info");

  const tabs = drawer.querySelector('[role="tablist"]')!.querySelectorAll('[role="tab"]');
  expect(tabs[0]!.getAttribute("aria-selected")).toBe("true");
  expect(tabs[0]!.tabIndex).toBe(0);
  expect(tabs[1]!.tabIndex).toBe(-1);
  expect(drawer.querySelector('[role="tabpanel"]')!.id).toBe(tabs[0]!.getAttribute("aria-controls"));

  tabs[0]!.focus();
  tabs[0]!.dispatchEvent(new FakeDomEvent("keydown", { key: "ArrowRight", bubbles: true }));
  await flushMicrotasks(8);
  expect(activeTab).toBe("share");
  expect(fakeDoc.activeElement?.getAttribute("data-inspector-tab")).toBe("share");

  const cssText = await readRepoTextFile("src/styles/docspace.css");
  expect(cssText).toContain(".ds-inspector-body .ds-kv-row");
  expect(cssText).toContain("flex-wrap: wrap;");
  expect(cssText).toContain(".ds-inspector-body .ds-kv-row > strong:last-child");
  expect(cssText).toContain("overflow-wrap: anywhere;");
}

function setupR1702FormsWorkspace(): {
  ctrl: DocSpaceWorkspaceController;
  api: DocSpaceApiClient;
  getOpenSessionCalls: () => number;
  getHostCfg: () => EditorOpenConfig | null;
} {
  const ctrl = new DocSpaceWorkspaceController();
  const api = ctrl.getApiClient();
  api.setAccessToken("tok-forms");
  vi.spyOn(api, "probeBootstrapAndMe").mockResolvedValue({ bootstrap: makeBootstrap(), me: makeUser() });
  vi.spyOn(api, "querySection").mockResolvedValue({ folders: [], files: [], breadcrumbs: [] });
  vi.spyOn(api, "listAsyncOperations").mockResolvedValue([]);
  vi.spyOn(api, "request").mockImplementation(async (method: string, path: string) => {
    if (method === "POST" && path.includes("/forms/form-1/open")) return { isSubmitOnly: true, file: makeFile("form-1", "FormDoc.pdf", { componentKind: "pdf" }) } as never;
    return [] as never;
  });
  const openSessionSpy = vi.spyOn(api, "openEditorSession").mockResolvedValue(
    makeOpenConfig("form-1", { mode: "edit", permissions: makeEditorPerms({ edit: true, fillForms: false, review: true }) })
  );
  let hostReceivedCfg: EditorOpenConfig | null = null;
  registerHostEditorOpenHandler((_file, cfg) => { hostReceivedCfg = cfg; });
  return { ctrl, api, getOpenSessionCalls: () => openSessionSpy.mock.calls.length, getHostCfg: () => hostReceivedCfg };
}

async function verifyR1702SingleOpenAndFormsClamp(): Promise<void> {
  const sampleRawCfg = makeOpenConfig("form-1", { mode: "edit", permissions: makeEditorPerms({ edit: true, fillForms: false, review: true }) });
  expect(applySdkModeSessionConstraints({ ...sampleRawCfg }, "forms")).toMatchObject({
    mode: "edit",
    permissions: { edit: false, fillForms: true, review: false }
  });

  const parentMessages: Array<{ reqId?: string; result?: unknown; error?: string }> = [];
  const parentStub = { postMessage: vi.fn((msg: { reqId?: string; result?: unknown; error?: string }) => parentMessages.push(msg)) };
  fakeWin.parent = parentStub;
  fakeWin.applyUrl("http://localhost:5173/?app=docspace&sdkMode=forms&frameId=frm-forms&parentOrigin=http%3A%2F%2Flocalhost%3A5173");

  const { ctrl, api, getOpenSessionCalls, getHostCfg } = setupR1702FormsWorkspace();
  ctrl.mount();
  await flushMicrotasks(10);
  fakeWin.__DOCSPACE_SDK_HOST_HOOKS__ = {
    openFile: (fid, mode) => ctrl.openFileByIdFromSdk(fid, mode),
    setConfig: (patch) => ctrl.applySdkConfigPatch(patch)
  };
  const disposeReceiver = installSdkChildFrameReceiver(api, "frm-forms", ["http://localhost:5173"]);
  fakeWin.dispatchEvent(new FakeDomEvent("message", {
    origin: "http://localhost:5173",
    source: parentStub,
    data: { type: "docspace:rpc", frameId: "frm-forms", reqId: "req-open-1", method: "openFile", args: { fileId: "form-1" } }
  }));
  await flushMicrotasks(10);

  expect(getOpenSessionCalls()).toBe(1);
  expect(parentMessages.find((item) => item.reqId === "req-open-1")?.result).toMatchObject({ mode: "edit", permissions: { edit: false, fillForms: true, review: false } });
  expect(getHostCfg()).toMatchObject({ mode: "edit", permissions: { edit: false, fillForms: true, review: false } });
  disposeReceiver();
  delete fakeWin.__DOCSPACE_SDK_HOST_HOOKS__;
  ctrl.dispose();
}

async function verifyR1703ForbiddenModesAndStateReset(): Promise<void> {
  expect([...SDK_FORBID_FOLDER_SWITCH_MODES].sort()).toEqual(["forms", "room-selector", "system", "viewer"]);
  for (const blockedMode of ["room-selector", "system", "viewer", "forms"] as const) {
    const replies: Array<{ reqId?: string; error?: string }> = [];
    const parentWin = { postMessage: vi.fn((msg: { reqId?: string; error?: string }) => replies.push(msg)) };
    fakeWin.parent = parentWin;
    fakeWin.applyUrl(`http://localhost:5173/?app=docspace&sdkMode=${blockedMode}&frameId=f-blk&parentOrigin=http%3A%2F%2Flocalhost%3A5173`);
    const dispose = installSdkChildFrameReceiver(new DocSpaceApiClient("tok"), "f-blk", ["http://localhost:5173"]);
    fakeWin.dispatchEvent(new FakeDomEvent("message", {
      origin: "http://localhost:5173",
      source: parentWin,
      data: { type: "docspace:rpc", frameId: "f-blk", reqId: `r-${blockedMode}`, method: "setConfig", args: { patch: { folderId: "fld-9" } } }
    }));
    await flushMicrotasks(4);
    expect(replies.find((item) => item.reqId === `r-${blockedMode}`)?.error).toBeTruthy();
    dispose();
  }
  await verifyR1703SelectorResetAndPublicBoundary();
}

async function verifyR1703SelectorResetAndPublicBoundary(): Promise<void> {
  const parentSelMsgs: Array<{ type?: string; items?: unknown[] }> = [];
  fakeWin.parent = { postMessage: vi.fn((msg: { type?: string; items?: unknown[] }) => parentSelMsgs.push(msg)) };
  fakeWin.applyUrl("http://localhost:5173/?app=docspace&sdkMode=file-selector&frameId=f-sel&folderId=fld-a&parentOrigin=http%3A%2F%2Flocalhost%3A5173");
  const selCtrl = new DocSpaceWorkspaceController();
  const selApi = selCtrl.getApiClient();
  selApi.setAccessToken("tok-sel");
  vi.spyOn(selApi, "probeBootstrapAndMe").mockResolvedValue({ bootstrap: makeBootstrap(), me: makeUser() });
  vi.spyOn(selApi, "listAsyncOperations").mockResolvedValue([]);
  vi.spyOn(selApi, "request").mockResolvedValue([] as never);
  vi.spyOn(selApi, "listFolder").mockImplementation(async (fid: string): Promise<FolderListing> => ({
    currentFolder: makeFolder(fid, fid),
    breadcrumbs: [{ id: fid, title: fid, folderType: "folder", level: 0 }],
    folders: [],
    files: [makeFile(`file-in-${fid}`, `Doc-${fid}.docx`, { folderId: fid })]
  }));
  selCtrl.mount();
  await flushMicrotasks(10);

  const internalSel = selCtrl as unknown as { viewLoadSeq: number; selectedRef: unknown; checkedFileIds: Set<string>; filterQuery: string };
  internalSel.selectedRef = { kind: "file", item: makeFile("file-in-fld-a", "Doc.docx") };
  internalSel.checkedFileIds.add("file-in-fld-a");
  internalSel.filterQuery = "stale-keyword";
  const seqBefore = internalSel.viewLoadSeq;
  await selCtrl.applySdkConfigPatch({ folderId: "fld-b" });
  expect(internalSel.viewLoadSeq).toBeGreaterThan(seqBefore);
  expect(internalSel.selectedRef).toBeNull();
  expect(internalSel.checkedFileIds.size).toBe(0);
  expect(internalSel.filterQuery).toBe("");
  expect(fakeWin.location.search).toContain("folderId=fld-b");
  expect(parentSelMsgs.some((msg) => msg.type === "docspace:selection" && Array.isArray(msg.items) && msg.items.length === 0)).toBe(true);
  selCtrl.dispose();
  await verifyR1703PublicRoomLockBoundary();
}

async function verifyR1703PublicRoomLockBoundary(): Promise<void> {
  fakeWin.applyUrl("http://localhost:5173/?app=docspace&sdkMode=public-room&frameId=f-pub&folderId=pub-root&parentOrigin=http%3A%2F%2Flocalhost%3A5173");
  const pubCtrl = new DocSpaceWorkspaceController();
  const pubApi = pubCtrl.getApiClient();
  pubApi.setAccessToken("tok-pub");
  vi.spyOn(pubApi, "probeBootstrapAndMe").mockResolvedValue({ bootstrap: makeBootstrap(), me: makeUser() });
  vi.spyOn(pubApi, "listAsyncOperations").mockResolvedValue([]);
  vi.spyOn(pubApi, "request").mockResolvedValue([] as never);
  vi.spyOn(pubApi, "getRoomSettings").mockResolvedValue(null as never);
  vi.spyOn(pubApi, "listFolder").mockImplementation(async (fid: string): Promise<FolderListing> => {
    if (fid === "pub-sub") {
      return {
        currentFolder: makeFolder("pub-sub", "Sub", { parentId: "pub-root", rootRoomId: "pub-root" }),
        breadcrumbs: [{ id: "pub-root", title: "Public", folderType: "public_room", level: 0 }, { id: "pub-sub", title: "Sub", folderType: "folder", level: 1 }],
        folders: [],
        files: []
      };
    }
    return { currentFolder: makeFolder(fid, fid, { folderType: "public_room" }), breadcrumbs: [{ id: fid, title: fid, folderType: "public_room", level: 0 }], folders: [], files: [] };
  });
  pubCtrl.mount();
  await flushMicrotasks(10);
  await expect(pubCtrl.applySdkConfigPatch({ folderId: "" })).rejects.toThrow();
  await expect(pubCtrl.applySdkConfigPatch({ folderId: "other-secret-room" })).rejects.toThrow();
  await pubCtrl.applySdkConfigPatch({ folderId: "pub-sub" });
  expect((pubCtrl as unknown as { activeFolderId: string }).activeFolderId).toBe("pub-sub");
  pubCtrl.dispose();
}

async function verifyR1704PreflightDegradation(): Promise<void> {
  const slot = fakeDoc.createElement("div");
  slot.id = "sdk-mount-slot";
  fakeDoc.body.appendChild(slot);
  const preflightWarnings: unknown[] = [];
  const onErrors: Error[] = [];

  vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new TypeError("Failed to fetch CORS"));
  const instNet = await new DocSpaceSdkFrameInstance({
    frameId: "sdk-mount-slot",
    src: "http://localhost:5173",
    parentOrigin: "https://host.partner.com",
    onPreflightWarning: (warnErr) => preflightWarnings.push(warnErr),
    onError: (err) => onErrors.push(err)
  }).mount();
  expect(preflightWarnings.length).toBe(1);
  expect(onErrors.length).toBe(0);
  expect(slot.querySelector("iframe")).not.toBeNull();
  instNet.destroyFrame();

  vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({
    ok: true,
    status: 200,
    json: async () => { throw new SyntaxError("Unexpected token <"); }
  } as unknown as Response);
  const instParse = await new DocSpaceSdkFrameInstance({
    frameId: "sdk-mount-slot",
    src: "http://localhost:5173",
    onPreflightWarning: (warnErr) => preflightWarnings.push(warnErr),
    onError: (err) => onErrors.push(err)
  }).mount();
  expect(preflightWarnings.length).toBe(2);
  expect(onErrors.length).toBe(0);
  instParse.destroyFrame();

  vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({ ok: false, status: 403 } as unknown as Response);
  await expect(new DocSpaceSdkFrameInstance({ frameId: "sdk-mount-slot", src: "http://localhost:5173", onError: (err) => onErrors.push(err) }).mount()).rejects.toThrow(/CSP frame-ancestors blocked/);
  expect(onErrors.length).toBe(1);
}

async function verifyR1705SetConfigWhitelistAndOrder(): Promise<void> {
  await verifyR1704PreflightDegradation();
  const sanitized = sanitizeSdkConfigPatch({
    locale: "en-US",
    theme: "dark",
    folderId: "fld-77",
    viewMode: "grid",
    frameId: "hijack-id",
    src: "https://evil.example.com",
    parentOrigin: "https://evil.example.com",
    onReady: () => undefined
  });
  expect(sanitized).toEqual({ locale: "en-US", theme: "dark", folderId: "fld-77", viewMode: "grid" });

  const rpcInst = await new DocSpaceSdkFrameInstance({ frameId: "sdk-mount-slot", src: "http://localhost:5173", locale: "zh-CN", checkCsp: false }).mount();
  const iframeEl = fakeDoc.getElementById("sdk-mount-slot")!.querySelector("iframe")!;
  const postSpy = iframeEl.contentWindow!.postMessage;

  const failPromise = rpcInst.setConfig({ locale: "en-US", frameId: "tampered-frame", src: "https://evil.example.com", onError: () => undefined });
  const firstPosted = postSpy.mock.calls[0]?.[0] as { reqId: string; args: { patch: Record<string, unknown> } };
  expect(firstPosted.args.patch).toEqual({ locale: "en-US" });
  expect((rpcInst as unknown as { config: { locale?: string } }).config.locale).toBe("zh-CN");

  fakeWin.dispatchEvent(new FakeDomEvent("message", { origin: "http://localhost:5173", source: iframeEl.contentWindow, data: { type: "docspace:rpc-result", frameId: "sdk-mount-slot", reqId: firstPosted.reqId, error: "Forbidden" } }));
  await expect(failPromise).rejects.toThrow("Forbidden");
  expect((rpcInst as unknown as { config: { locale?: string } }).config.locale).toBe("zh-CN");

  const okPromise = rpcInst.setConfig({ locale: "en-US", theme: "dark", frameId: "tampered-again" });
  const secondPosted = postSpy.mock.calls[1]?.[0] as { reqId: string };
  fakeWin.dispatchEvent(new FakeDomEvent("message", { origin: "http://localhost:5173", source: iframeEl.contentWindow, data: { type: "docspace:rpc-result", frameId: "sdk-mount-slot", reqId: secondPosted.reqId, result: { updated: true } } }));
  await okPromise;
  expect((rpcInst as unknown as { config: { locale?: string; theme?: string; frameId: string } }).config).toMatchObject({ locale: "en-US", theme: "dark", frameId: "sdk-mount-slot" });
  rpcInst.destroyFrame();
}

async function verifyR1706AndR1707Backups(): Promise<void> {
  const host = fakeDoc.createElement("div");
  fakeDoc.body.appendChild(host);
  let shouldFailGet = true;
  const api = new DocSpaceApiClient("tok-bk");
  vi.spyOn(api, "request").mockImplementation(async (method: string, path: string) => {
    if (method === "GET" && path === "/api/v1/admin/backups") {
      if (shouldFailGet) throw new Error("Backup service unreachable");
      return {
        schedule: { isEnabled: true, intervalHours: 12, keepCount: 14 },
        backups: [{ id: "bk-1", fileName: "snap.tar.gz", sizeBytes: 2048, status: "ready", createdAt: "2026-11-24T00:00:00Z" }]
      } as never;
    }
    if (method === "POST" && path === "/api/v1/admin/backups") throw new Error("Disk full during archive");
    return {} as never;
  });
  vi.spyOn(api, "downloadAuthenticatedFile").mockRejectedValue(new Error("Archive blob missing"));

  await renderBackupAndRestoreSection(host as unknown as HTMLElement, api);
  expect(host.querySelector(".ds-auth-error")?.textContent).toContain("Backup service unreachable");
  expect(host.querySelectorAll("button").filter((btn) => btn.textContent === t("docspace.actions.save")).length).toBe(0);

  shouldFailGet = false;
  host.querySelector('[data-action="retry-load"]')!.click();
  await flushMicrotasks(8);
  expect(host.querySelectorAll("section.ds-panel-section").length).toBe(3);
  expect(host.querySelector('input[type="checkbox"]')?.checked).toBe(true);

  host.querySelectorAll("button").find((btn) => btn.textContent === t("docspace.backupStorage.createBackupBtn"))!.click();
  await flushMicrotasks(6);
  expect(host.querySelectorAll("section.ds-panel-section")[0]!.querySelector(".ds-acl-sub")?.textContent).toBe("");

  host.querySelectorAll("button").find((btn) => btn.textContent === t("docspace.actions.download"))!.click();
  await flushMicrotasks(6);
  expect(fakeDoc.querySelectorAll(".ds-toast-item").some((el) => el.textContent.includes("Archive blob missing"))).toBe(true);
}

async function verifyR1708DevToolsAndStorageErrors(): Promise<void> {
  const failingApi = new DocSpaceApiClient("tok-err");
  vi.spyOn(failingApi, "request").mockImplementation(async (method: string, path: string) => {
    if (method === "GET" && path === "/api/v1/auth/me") return makeUser() as never;
    throw new Error(`Endpoint failed: ${path}`);
  });
  const devHost = fakeDoc.createElement("div");
  fakeDoc.body.appendChild(devHost);

  await renderDeveloperToolsPanel(devHost as unknown as HTMLElement, failingApi, "apikeys", () => undefined, makeUser());
  expect(devHost.querySelector(".ds-auth-error")?.textContent).toContain("/api/v1/keys");
  expect(devHost.textContent).not.toContain(t("docspace.admin.emptyApiKeys"));

  await renderDeveloperToolsPanel(devHost as unknown as HTMLElement, failingApi, "webhooks", () => undefined, makeUser());
  expect(devHost.querySelector(".ds-auth-error")?.textContent).toContain("/api/v1/webhooks");
  expect(devHost.textContent).not.toContain(t("docspace.admin.emptyWebhooks"));

  const deliveryFailApi = new DocSpaceApiClient("tok-deliv");
  vi.spyOn(deliveryFailApi, "request").mockImplementation(async (method: string, path: string) => {
    if (method === "GET" && path === "/api/v1/webhooks") return [{ id: "wh-err", name: "Hook", payloadUrl: "https://example.com/h", isEnabled: true, triggers: ["file.created"] }] as never;
    if (method === "GET" && path === "/api/v1/webhooks/wh-err/deliveries") throw new Error("Deliveries query timeout");
    return [] as never;
  });
  await renderDeveloperToolsPanel(devHost as unknown as HTMLElement, deliveryFailApi, "webhooks", () => undefined, makeUser());
  expect(devHost.querySelector('[data-action="retry-deliveries"]')).not.toBeNull();
  expect(devHost.textContent).not.toContain(t("docspace.r9.emptyDeliveriesHint"));

  const storageHost = fakeDoc.createElement("div");
  await renderExternalStoragesSection(storageHost as unknown as HTMLElement, failingApi);
  expect(storageHost.querySelector(".ds-auth-error")?.textContent).toContain("/api/v1/storages/external");
  await verifyR1708DirectoryAndR1709ShareErrors(failingApi);
}

async function verifyR1708DirectoryAndR1709ShareErrors(failingApi: DocSpaceApiClient): Promise<void> {
  const peopleHost = fakeDoc.createElement("div");
  await renderAccountsDirectoryPanel(peopleHost as unknown as HTMLElement, failingApi, makeUser(), "people");
  expect(peopleHost.querySelector(".ds-auth-error")?.textContent).toContain("/api/v1/people");
  expect(peopleHost.textContent).not.toContain(t("docspace.admin.emptyPeopleList"));

  const groupsFailApi = new DocSpaceApiClient("tok-grp");
  vi.spyOn(groupsFailApi, "request").mockImplementation(async (method: string, path: string) => {
    if (method === "GET" && path === "/api/v1/people") return [makeUser()] as never;
    if (method === "GET" && path === "/api/v1/groups") throw new Error("Groups DB error");
    return [] as never;
  });
  const groupsHost = fakeDoc.createElement("div");
  await renderAccountsDirectoryPanel(groupsHost as unknown as HTMLElement, groupsFailApi, makeUser(), "groups");
  expect(groupsHost.querySelector(".ds-auth-error")?.textContent).toContain("Groups DB error");
  expect(groupsHost.textContent).not.toContain(t("docspace.admin.emptyGroupsList"));

  setPortalSharePolicyCache({ allowExternalShare: true, allowMemberInvitations: true, canManagePortal: true, currentUserId: "u-admin-1" });
  const shareBody = fakeDoc.createElement("div");
  const shareFailApi = new DocSpaceApiClient("tok-sh");
  vi.spyOn(shareFailApi, "request").mockResolvedValue([] as never);
  vi.spyOn(shareFailApi, "listSubjectGrants").mockResolvedValue([]);
  vi.spyOn(shareFailApi, "listExternalLinks").mockRejectedValue(new Error("Links fetch 500"));
  await renderShareAndLinksTab(shareBody as unknown as HTMLElement, shareFailApi, { kind: "file", item: makeFile("f-sh", "Spec.docx") }, () => undefined);
  expect(shareBody.querySelector('[data-action="retry-share-load"]')).not.toBeNull();
  expect(shareBody.textContent).not.toContain(t("docspace.inspector.enablePrimaryLink"));
  expect(shareBody.textContent).not.toContain(t("docspace.inspector.grantMemberTitle"));
}

async function verifyR1710AndR1711AdminDirectory(): Promise<void> {
  expect(canResetMemberCredentialsInDirectory("admin", "admin")).toBe(false);
  expect(canResetMemberCredentialsInDirectory("owner", "admin")).toBe(true);
  expect(canResetMemberCredentialsInDirectory("admin", "user")).toBe(true);
  expect(canResetMemberCredentialsInDirectory("owner", "owner")).toBe(false);

  const meAdmin = makeUser({ id: "u-me-admin", portalType: "admin", displayName: "Me Admin" });
  const peerAdmin = makeUser({ id: "u-peer-admin", portalType: "admin", username: "peeradmin", displayName: "Peer Admin" });
  const normalMember = makeUser({ id: "u-normal", portalType: "user", username: "alice", displayName: "Alice" });
  let resolveAddMember!: () => void;
  const api = new DocSpaceApiClient("tok-dir");
  vi.spyOn(api, "request").mockImplementation(async (method: string, path: string) => {
    if (method === "GET" && path === "/api/v1/people") return [meAdmin, peerAdmin, normalMember] as never;
    if (method === "GET" && path === "/api/v1/groups") return [{ id: "g-rd", name: "R&D", memberCount: 0 }] as never;
    if (method === "GET" && path === "/api/v1/groups/g-rd") return { id: "g-rd", name: "R&D", memberCount: 0, members: [] } as never;
    if (method === "POST" && path === "/api/v1/groups/g-rd/members") {
      return new Promise<unknown>((resolve) => { resolveAddMember = () => resolve({ added: true }); }) as never;
    }
    return [] as never;
  });

  const dirHost = fakeDoc.createElement("div");
  fakeDoc.body.appendChild(dirHost);
  await renderAccountsDirectoryPanel(dirHost as unknown as HTMLElement, api, meAdmin, "people");
  const rows = dirHost.querySelectorAll(".ds-directory-row");
  rows.find((row) => row.textContent.includes("Peer Admin"))!.querySelector(".ds-row-more-btn")!.click();
  expect(fakeDoc.querySelector('[data-ctx-id="person-reset-pwd"]')).toBeNull();
  expect(fakeDoc.querySelector('[data-ctx-id="person-reset-tfa"]')).toBeNull();

  rows.find((row) => row.textContent.includes("Alice"))!.querySelector(".ds-row-more-btn")!.click();
  expect(fakeDoc.querySelector('[data-ctx-id="person-reset-pwd"]')).not.toBeNull();
  await verifyShuttlePendingStateOnSearch(api, meAdmin, () => resolveAddMember());
}

async function verifyShuttlePendingStateOnSearch(
  api: DocSpaceApiClient,
  meAdmin: UserProfile,
  finishPendingAdd: () => void
): Promise<void> {
  const grpHost = fakeDoc.createElement("div");
  fakeDoc.body.appendChild(grpHost);
  await renderAccountsDirectoryPanel(grpHost as unknown as HTMLElement, api, meAdmin, "groups");
  grpHost.querySelector(".ds-entry-row .ds-btn-ghost")!.click();
  await flushMicrotasks(6);

  const modal = fakeDoc.querySelector(".ds-modal")!;
  const addAliceBtn = modal.querySelector('[data-shuttle-action-user-id="u-normal"]')!;
  addAliceBtn.click();
  expect(addAliceBtn.disabled).toBe(true);

  const searchInput = modal.querySelector('input[type="search"]')!;
  searchInput.value = "Alice";
  searchInput.dispatchEvent(new FakeDomEvent("input", { target: searchInput, bubbles: true }));
  expect(modal.querySelector('[data-shuttle-action-user-id="u-normal"]')!.disabled).toBe(true);

  finishPendingAdd();
  await flushMicrotasks(8);
  expect(modal.querySelector('[data-shuttle-action-user-id="u-normal"]')?.disabled).toBe(false);
}

async function verifyR1714DropMoveFilterAndToast(): Promise<void> {
  const ctrl = new DocSpaceWorkspaceController();
  const api = ctrl.getApiClient();
  const submitOpSpy = vi.spyOn(api, "submitAsyncOperation").mockResolvedValue({
    id: "op-mv-1",
    opType: "move",
    status: "completed",
    progress: 100,
    resultUrl: "",
    errorText: "",
    isConsumed: false,
    createdAt: "",
    updatedAt: ""
  });
  vi.spyOn(api, "listFolder").mockResolvedValue({ folders: [], files: [], breadcrumbs: [] });
  const readonlyFolder = makeFolder("fld-ro", "Readonly Sub", { capabilities: { ...ALL_ENTRY_CAPS, canDeleteContent: false } });
  const roomFolder = makeFolder("rm-1", "Team Room", { folderType: "editing_room" });
  const destFolder = makeFolder("fld-dest", "Target");
  const movableFile = makeFile("file-ok", "Movable.docx");
  const ctrlPriv = ctrl as unknown as { currentListing: FolderListing; handleInternalDropMove: (entryIds: string[], destFolderId: string) => void };
  ctrlPriv.currentListing = {
    currentFolder: makeFolder("fld-cur", "Current"),
    breadcrumbs: [],
    folders: [readonlyFolder, roomFolder, destFolder],
    files: [movableFile]
  };

  setLocale("en-US");
  ctrlPriv.handleInternalDropMove(["fld-ro", "rm-1", "file-ok"], "fld-dest");
  await flushMicrotasks(6);
  expect(submitOpSpy).toHaveBeenCalledWith("move", ["file-ok"], "fld-dest");
  expect(fakeDoc.querySelectorAll(".ds-toast-item").some((el) => el.textContent.includes("Skipped 2 item(s) without move permission"))).toBe(true);
  ctrl.dispose();
}

async function verifyR1715CollabSessionExpiredI18n(): Promise<void> {
  await verifyR1714DropMoveFilterAndToast();
  const invalidatedCalls: Array<{ code: number; reason: string }> = [];
  const collabSock = new DocSpaceCollabSocket(
    "file-collab-1",
    () => ({ accessToken: "expired-jwt", linkToken: "" }),
    "",
    "Alice",
    () => undefined,
    "",
    undefined,
    "",
    {
      probeAuthValidity: async () => 401,
      onAuthInvalidated: (code, reason) => invalidatedCalls.push({ code, reason })
    }
  );
  collabSock.connect();
  for (let i = 0; i < MAX_UNCONFIRMED_ABNORMAL_CLOSES; i += 1) {
    FakeWebSocket.instances[FakeWebSocket.instances.length - 1]!.simulateClose(1006);
  }
  await flushMicrotasks(6);
  expect(invalidatedCalls).toEqual([{ code: 401, reason: "auth_invalidated" }]);
  expect(/[\u4e00-\u9fff]/.test(invalidatedCalls[0]!.reason)).toBe(false);
  collabSock.disconnect();

  const bridgeToasts: string[] = [];
  const kernelBridge: EditorHostKernelBridge = {
    openFileBytesInKernel: async () => undefined,
    exportActiveDocumentBase64: async () => "",
    applyRemoteDeltaToKernel: () => undefined,
    closeBoundHostTab: () => undefined,
    showToast: (msg) => bridgeToasts.push(msg)
  };
  const editorCtrl = new DocSpaceEditorSessionController(makeFile("f-ed", "Doc.docx"), makeOpenConfig("f-ed"), new DocSpaceApiClient("tok"), kernelBridge);
  setLocale("en-US");
  (editorCtrl as unknown as { handleCollabAuthInvalidated: (code: number, reason: string) => void }).handleCollabAuthInvalidated(403, "auth_invalidated");
  expect(bridgeToasts[0]).toContain("HTTP 403");
  expect(/[\u4e00-\u9fff]/.test(bridgeToasts[0]!)).toBe(false);
  editorCtrl.dispose();
}

describe("Round 17 Frontend Audit Fixes (R17-01 ~ R17-15)", () => {
  beforeAll(() => { installFakeBrowserGlobals(); });
  beforeEach(() => {
    installFakeBrowserGlobals();
    FakeWebSocket.instances = [];
    setLocale("zh-CN");
    setSdkCspAllowedOrigins(["http://localhost:5173"]);
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ success: true, data: { aiServicesEnabled: true, allowExternalShare: true, allowMemberInvitations: true } })
    } as unknown as Response);
  });
  afterEach(() => {
    registerHostEditorOpenHandler(() => undefined);
    vi.restoreAllMocks();
  });

  it("R17-01, R17-12 & R17-13: archived room actions, roving ARIA tabs, and kv wrapping", verifyR1701AndR1712AndR1713);
  it("R17-02: single openEditorSession call and forms mode fill-only clamp", verifyR1702SingleOpenAndFormsClamp);
  it("R17-03: setConfig folderId mode blocks, state machine reset, and root lock", verifyR1703ForbiddenModesAndStateReset);
  it("R17-04 & R17-05: CSP preflight warning degradation and safe setConfig patch", verifyR1705SetConfigWhitelistAndOrder);
  it("R17-06 & R17-07: backup load error card, seq guard, hint reset, and download catch", verifyR1706AndR1707Backups);
  it("R17-08 & R17-09: error retry cards across keys, webhooks, storages, people, and share", verifyR1708DevToolsAndStorageErrors);
  it("R17-10 & R17-11: shuttle pending state across search and peer-admin reset hiding", verifyR1710AndR1711AdminDirectory);
  it("R17-14 & R17-15: drag-move unauthorized folder filter toast and collab expiry i18n", verifyR1715CollabSessionExpiredI18n);
});
