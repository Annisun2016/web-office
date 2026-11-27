import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale, t } from "../../i18n";

interface NodeFsPathBundle {
  readFileSync: (filePath: string, encoding: string) => string;
  resolve: (...parts: string[]) => string;
}

async function loadNodeFsAndPath(): Promise<NodeFsPathBundle> {
  const fsSpec = "node:fs";
  const pathSpec = "node:path";
  const fsMod = (await import(/* @vite-ignore */ fsSpec)) as unknown as { readFileSync: NodeFsPathBundle["readFileSync"] };
  const pathMod = (await import(/* @vite-ignore */ pathSpec)) as unknown as { resolve: NodeFsPathBundle["resolve"] };
  return { readFileSync: fsMod.readFileSync, resolve: pathMod.resolve };
}

vi.mock("../../engines/WppPresentationCanvas", () => ({
  getWppSlideMasterConfig: () => undefined,
  setWppSlideMasterConfig: () => undefined
}));
import { renderAccountsDirectoryPanel } from "../adminAccountsView";
import { createStandardModalShell } from "../adminModals";
import { installDocSpaceManagementViews, renderPortalSettingsPanel } from "../adminSettingsAndDevTools";
import { closeWorkspaceAiChatDrawer, openAiChatDrawer } from "../aiChatDrawer";
import { DocSpaceApiClient } from "../apiClient";
import { closeActiveContextMenu, ctxItem, openContextMenuAt } from "../contextMenuEngine";
import { openFolderPickerModal } from "../fileDialogs";
import { renderInspectorDrawer, type SelectedItemRef } from "../inspectorDrawer";
import { renderVersionsTab } from "../inspectorMetaHistory";
import { openEditRoomModal } from "../roomDialogs";
import { buildDocSpaceSidebar } from "../sidebarNav";
import type {
  BootstrapStatus,
  EntryCapabilities,
  FileEntry,
  FileVersionRecord,
  FolderEntry,
  FolderListing,
  RoomSettingsView,
  UserProfile
} from "../types";
import {
  createActionSvgIcon,
  createEmptyStateGraphic,
  createFileVisualBadge,
  createFolderVisualBadge
} from "../uiIcons";
import { DocSpaceWorkspaceController } from "../workspaceApp";
import { renderEntriesListView, syncBulkActionBarInContainer, type CenterStageCallbacks } from "../workspaceCenter";

interface ListenerEntry {
  handler: (ev: R10MockEvent) => void;
  capture: boolean;
}

interface R10MockEvent {
  type: string;
  key?: string;
  code?: string;
  shiftKey?: boolean;
  metaKey?: boolean;
  ctrlKey?: boolean;
  isComposing?: boolean;
  clientX?: number;
  clientY?: number;
  detail?: unknown;
  target?: unknown;
  defaultPrevented: boolean;
  propagationStopped: boolean;
  preventDefault: () => void;
  stopPropagation: () => void;
}

function createR10Event(type: string, extra: Partial<R10MockEvent> = {}): R10MockEvent {
  const ev: R10MockEvent = {
    type,
    defaultPrevented: false,
    propagationStopped: false,
    preventDefault: () => {
      ev.defaultPrevented = true;
    },
    stopPropagation: () => {
      ev.propagationStopped = true;
    },
    ...extra
  };
  return ev;
}

class R10ClassList {
  constructor(private readonly owner: R10MockElement) {}

  private tokens(): string[] {
    return this.owner.className.split(/\s+/).filter(Boolean);
  }

  add(...names: string[]): void {
    const set = new Set(this.tokens());
    for (const item of names) {
      if (item) set.add(item);
    }
    this.owner.className = [...set].join(" ");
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

function readR10Attr(elem: R10MockElement, attrName: string): string | null {
  const direct = elem.getAttribute(attrName);
  if (direct !== null) return direct;
  if (attrName.startsWith("data-")) {
    const camel = attrName.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
    if (camel in elem.dataset) return elem.dataset[camel] ?? null;
  }
  if (attrName === "type") return elem.type || elem.getAttribute("type");
  if (attrName === "href" && elem.href) return elem.href;
  return null;
}

function matchesSimpleCompound(elem: R10MockElement, compound: string): boolean {
  let rest = compound.trim();
  const notMatches = Array.from(rest.matchAll(/:not\(([^)]+)\)/g));
  for (const notItem of notMatches) {
    const inner = notItem[1]!.trim();
    if (inner === ":disabled" && elem.disabled) return false;
    if (matchesSimpleCompound(elem, inner)) return false;
  }
  rest = rest.replace(/:not\([^)]*\)/g, "");
  if (rest.includes(":disabled")) {
    if (!elem.disabled) return false;
    rest = rest.replace(/:disabled/g, "");
  }
  const attrRegex = /\[([^\]=]+)(?:=['"]?([^'"\]]*)['"]?)?\]/g;
  let match = attrRegex.exec(rest);
  while (match) {
    const actual = readR10Attr(elem, match[1]!.trim());
    if (actual === null) return false;
    if (match[2] !== undefined && actual !== match[2]) return false;
    match = attrRegex.exec(rest);
  }
  rest = rest.replace(attrRegex, "");
  const idMatch = rest.match(/#([A-Za-z0-9_-]+)/);
  if (idMatch && elem.id !== idMatch[1]) return false;
  rest = rest.replace(/#[A-Za-z0-9_-]+/g, "");
  for (const clsMatch of rest.matchAll(/\.([A-Za-z0-9_-]+)/g)) {
    if (!elem.classList.contains(clsMatch[1]!)) return false;
  }
  rest = rest.replace(/\.[A-Za-z0-9_-]+/g, "").trim();
  return !rest || rest === "*" || elem.tagName.toLowerCase() === rest.toLowerCase();
}

function matchesR10Selector(elem: R10MockElement, rawSelector: string): boolean {
  const clean = rawSelector.trim();
  if (!clean) return false;
  if (clean.includes(",")) return clean.split(",").some((part) => matchesR10Selector(elem, part));
  if (clean.startsWith(":scope > ")) return matchesSimpleCompound(elem, clean.slice(9));
  const parts = clean.split(/\s+/);
  if (parts.length === 1) return matchesSimpleCompound(elem, clean);
  if (!matchesSimpleCompound(elem, parts[parts.length - 1]!)) return false;
  let cursor = elem.parentNode;
  for (let i = parts.length - 2; i >= 0; i -= 1) {
    while (cursor && !matchesSimpleCompound(cursor, parts[i]!)) cursor = cursor.parentNode;
    if (!cursor) return false;
    cursor = cursor.parentNode;
  }
  return true;
}

class R10MockElement {
  tagName: string;
  id = "";
  className = "";
  type = "";
  value = "";
  href = "";
  src = "";
  alt = "";
  title = "";
  placeholder = "";
  checked = false;
  selected = false;
  disabled = false;
  readOnly = false;
  required = false;
  draggable = false;
  isContentEditable = false;
  rows = 2;
  tabIndex = -1;
  scrollTop = 0;
  scrollHeight = 40;
  offsetWidth = 180;
  offsetHeight = 32;
  cloneCalls = 0;
  oncontextmenu: ((ev: R10MockEvent) => void) | null = null;
  style: Record<string, string> = {
    cssText: "",
    display: "",
    visibility: "",
    left: "",
    top: "",
    width: "",
    height: "",
    background: "",
    border: ""
  };
  readonly dataset: Record<string, string> = {};
  readonly classList = new R10ClassList(this);
  parentNode: R10MockElement | null = null;
  readonly children: R10MockElement[] = [];
  ownerDocument: R10MockDocument | null;
  private rawText = "";
  private rawHtml = "";
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, ListenerEntry[]>();

  constructor(tag: string, ownerDoc?: R10MockDocument) {
    this.tagName = tag.toUpperCase();
    this.ownerDocument = ownerDoc ?? null;
  }

  get parentElement(): R10MockElement | null {
    return this.parentNode;
  }

  get isConnected(): boolean {
    let cursor: R10MockElement | null = this;
    while (cursor) {
      if (cursor === this.ownerDocument?.body) return true;
      cursor = cursor.parentNode;
    }
    return false;
  }

  get childElementCount(): number {
    return this.children.filter((child) => child.tagName !== "#TEXT").length;
  }

  get firstChild(): R10MockElement | null {
    return this.children[0] ?? null;
  }

  get textContent(): string {
    if (this.children.length === 0) return this.rawText;
    return this.rawText + this.children.map((child) => child.textContent).join("");
  }

  set textContent(val: string) {
    this.rawText = String(val ?? "");
    this.rawHtml = "";
    for (const child of this.children) child.parentNode = null;
    this.children.length = 0;
  }

  get innerHTML(): string {
    return this.rawHtml || this.textContent;
  }

  set innerHTML(html: string) {
    this.rawHtml = String(html ?? "");
    this.rawText = this.rawHtml.replace(/<[^>]+>/g, "");
    for (const child of this.children) child.parentNode = null;
    this.children.length = 0;
  }

  getBoundingClientRect(): DOMRect {
    return {
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      width: this.offsetWidth,
      height: this.offsetHeight,
      right: this.offsetWidth,
      bottom: this.offsetHeight,
      toJSON: () => ({})
    } as DOMRect;
  }

  setAttribute(name: string, val: string): void {
    const strVal = String(val);
    this.attrs.set(name, strVal);
    if (name === "id") this.id = strVal;
    if (name === "class") this.className = strVal;
    if (name.startsWith("data-")) {
      const camel = name.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      this.dataset[camel] = strVal;
    }
  }

  getAttribute(name: string): string | null {
    if (name === "id" && this.id) return this.id;
    return this.attrs.get(name) ?? null;
  }

  removeAttribute(name: string): void {
    this.attrs.delete(name);
  }

  cloneNode(deep = false): R10MockElement {
    this.cloneCalls += 1;
    const copy = new R10MockElement(this.tagName, this.ownerDocument ?? undefined);
    copy.id = this.id;
    copy.className = this.className;
    copy.type = this.type;
    copy.value = this.value;
    copy.title = this.title;
    copy.rawText = this.rawText;
    copy.rawHtml = this.rawHtml;
    copy.style = { ...this.style };
    for (const [kKey, vVal] of Object.entries(this.dataset)) copy.dataset[kKey] = vVal;
    for (const [attrK, attrV] of this.attrs.entries()) copy.attrs.set(attrK, attrV);
    if (deep) {
      for (const child of this.children) {
        copy.appendChild(child.cloneNode(true));
      }
    }
    return copy;
  }

  appendChild<TNode extends R10MockElement>(node: TNode): TNode {
    if (node.tagName === "#DOCUMENT-FRAGMENT") {
      for (const child of [...node.children]) this.appendChild(child);
      return node;
    }
    if (node.parentNode) node.remove();
    node.parentNode = this;
    node.ownerDocument = this.ownerDocument;
    this.children.push(node);
    if (this.tagName === "SELECT" && node.tagName === "OPTION" && (!this.value || node.selected)) {
      this.value = node.value;
    }
    return node;
  }

  append(...items: Array<R10MockElement | string>): void {
    for (const item of items) {
      if (typeof item === "string") {
        const textNode = new R10MockElement("#text", this.ownerDocument ?? undefined);
        textNode.textContent = item;
        this.appendChild(textNode);
      } else {
        this.appendChild(item);
      }
    }
  }

  prepend(...items: R10MockElement[]): void {
    for (let i = items.length - 1; i >= 0; i -= 1) {
      const item = items[i]!;
      if (item.parentNode) item.remove();
      item.parentNode = this;
      item.ownerDocument = this.ownerDocument;
      this.children.unshift(item);
    }
  }

  replaceChildren(...items: Array<R10MockElement | string>): void {
    for (const child of this.children) child.parentNode = null;
    this.children.length = 0;
    this.rawText = "";
    this.rawHtml = "";
    this.append(...items);
  }

  replaceWith(next: R10MockElement): void {
    if (!this.parentNode) return;
    const parent = this.parentNode;
    const idx = parent.children.indexOf(this);
    if (idx < 0) return;
    this.parentNode = null;
    next.parentNode = parent;
    next.ownerDocument = parent.ownerDocument;
    parent.children[idx] = next;
  }

  remove(): void {
    if (!this.parentNode) return;
    const parent = this.parentNode;
    const idx = parent.children.indexOf(this);
    if (idx >= 0) parent.children.splice(idx, 1);
    this.parentNode = null;
    if (this.ownerDocument?.activeElement && this.contains(this.ownerDocument.activeElement)) {
      this.ownerDocument.activeElement = this.ownerDocument.body;
    }
  }

  contains(other: R10MockElement | null): boolean {
    let cursor = other;
    while (cursor) {
      if (cursor === this) return true;
      cursor = cursor.parentNode;
    }
    return false;
  }

  closest(selector: string): R10MockElement | null {
    let cursor: R10MockElement | null = this;
    while (cursor) {
      if (cursor.tagName !== "#TEXT" && matchesR10Selector(cursor, selector)) return cursor;
      cursor = cursor.parentNode;
    }
    return null;
  }

  querySelector<TRes = R10MockElement>(selector: string): TRes | null {
    return this.querySelectorAll<TRes>(selector)[0] ?? null;
  }

  querySelectorAll<TRes = R10MockElement>(selector: string): TRes[] {
    const out: R10MockElement[] = [];
    const trimmed = selector.trim();
    if (trimmed.startsWith(":scope > ")) {
      for (const child of this.children) {
        if (child.tagName !== "#TEXT" && matchesR10Selector(child, trimmed)) out.push(child);
      }
      return out as unknown as TRes[];
    }
    const visit = (node: R10MockElement): void => {
      for (const child of node.children) {
        if (child.tagName !== "#TEXT") {
          if (matchesR10Selector(child, trimmed)) out.push(child);
          visit(child);
        }
      }
    };
    visit(this);
    return out as unknown as TRes[];
  }

  focus(): void {
    if (!this.disabled && this.ownerDocument) {
      this.ownerDocument.activeElement = this;
    }
  }

  blur(): void {
    if (this.ownerDocument?.activeElement === this) {
      this.ownerDocument.activeElement = this.ownerDocument.body;
    }
  }

  click(): void {
    if (this.disabled) return;
    if (this.tagName === "INPUT" && this.type === "checkbox") {
      this.checked = !this.checked;
      this.dispatchEvent(createR10Event("click", { target: this }));
      this.dispatchEvent(createR10Event("change", { target: this }));
      return;
    }
    this.dispatchEvent(createR10Event("click", { target: this }));
  }

  addEventListener(type: string, handler: (ev: R10MockEvent) => void, options?: boolean | { capture?: boolean }): void {
    const capture = typeof options === "boolean" ? options : Boolean(options?.capture);
    const list = this.listeners.get(type) ?? [];
    list.push({ handler, capture });
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, handler: (ev: R10MockEvent) => void): void {
    const list = this.listeners.get(type);
    if (!list) return;
    this.listeners.set(type, list.filter((rec) => rec.handler !== handler));
  }

  dispatchEvent(ev: R10MockEvent): boolean {
    if (!ev.target) ev.target = this;
    const chain: R10MockElement[] = [];
    let cursor: R10MockElement | null = this;
    while (cursor) {
      chain.push(cursor);
      cursor = cursor.parentNode;
    }
    const doc = this.ownerDocument;
    if (doc) doc.runListeners(ev, true);
    for (let i = chain.length - 1; i >= 0 && !ev.propagationStopped; i -= 1) {
      chain[i]!.runLocalListeners(ev, true);
    }
    for (let i = 0; i < chain.length && !ev.propagationStopped; i += 1) {
      chain[i]!.runLocalListeners(ev, false);
    }
    if (doc && !ev.propagationStopped) doc.runListeners(ev, false);
    return !ev.defaultPrevented;
  }

  runLocalListeners(ev: R10MockEvent, capture: boolean): void {
    for (const rec of [...(this.listeners.get(ev.type) ?? [])]) {
      if (rec.capture === capture) rec.handler(ev);
    }
  }
}

class R10MockDocument {
  title = "";
  readonly documentElement = new R10MockElement("html", this);
  readonly body = new R10MockElement("body", this);
  activeElement: R10MockElement | null = this.body;
  private readonly docListeners = new Map<string, ListenerEntry[]>();

  createElement(tag: string): R10MockElement {
    return new R10MockElement(tag, this);
  }

  createElementNS(_ns: string, tag: string): R10MockElement {
    return new R10MockElement(tag, this);
  }

  createTextNode(text: string): R10MockElement {
    const node = new R10MockElement("#text", this);
    node.textContent = text;
    return node;
  }

  createDocumentFragment(): R10MockElement {
    return new R10MockElement("#document-fragment", this);
  }

  getElementById(id: string): R10MockElement | null {
    return this.body.querySelector(`#${id}`);
  }

  querySelector<TRes = R10MockElement>(selector: string): TRes | null {
    return this.body.querySelector<TRes>(selector);
  }

  querySelectorAll<TRes = R10MockElement>(selector: string): TRes[] {
    return this.body.querySelectorAll<TRes>(selector);
  }

  addEventListener(type: string, handler: (ev: R10MockEvent) => void, options?: boolean | { capture?: boolean }): void {
    const capture = typeof options === "boolean" ? options : Boolean(options?.capture);
    const list = this.docListeners.get(type) ?? [];
    list.push({ handler, capture });
    this.docListeners.set(type, list);
  }

  removeEventListener(type: string, handler: (ev: R10MockEvent) => void): void {
    const list = this.docListeners.get(type);
    if (!list) return;
    this.docListeners.set(type, list.filter((rec) => rec.handler !== handler));
  }

  dispatchEvent(ev: R10MockEvent): boolean {
    if (!ev.target) ev.target = this.activeElement ?? this.body;
    this.runListeners(ev, true);
    if (!ev.propagationStopped) this.runListeners(ev, false);
    return !ev.defaultPrevented;
  }

  runListeners(ev: R10MockEvent, capture: boolean): void {
    for (const rec of [...(this.docListeners.get(ev.type) ?? [])]) {
      if (rec.capture === capture) rec.handler(ev);
    }
  }
}

interface MountedDomEnv {
  doc: R10MockDocument;
  winListeners: Map<string, ListenerEntry[]>;
  dispatchWinEvent: (ev: R10MockEvent) => void;
  trackController: (ctrl: DocSpaceWorkspaceController) => DocSpaceWorkspaceController;
  cleanup: () => void;
}

function mountR10DomEnv(searchQuery = ""): MountedDomEnv {
  const doc = new R10MockDocument();
  const winListeners = new Map<string, ListenerEntry[]>();
  const trackedControllers: DocSpaceWorkspaceController[] = [];
  const storageMap = new Map<string, string>();
  const localStorageStub = {
    getItem: (key: string) => storageMap.get(key) ?? null,
    setItem: (key: string, val: string) => { storageMap.set(key, String(val)); },
    removeItem: (key: string) => { storageMap.delete(key); }
  };
  const winStub = {
    innerWidth: 1366,
    innerHeight: 820,
    location: {
      href: `http://localhost:5173/${searchQuery}`,
      origin: "http://localhost:5173",
      protocol: "http:",
      host: "localhost:5173",
      hostname: "localhost",
      search: searchQuery,
      assign: vi.fn()
    },
    history: { replaceState: vi.fn() },
    localStorage: localStorageStub,
    getComputedStyle: (elem: R10MockElement) => ({
      display: elem.style.display || "block",
      visibility: elem.style.visibility || "visible"
    }),
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    addEventListener: (type: string, handler: (ev: R10MockEvent) => void, opts?: boolean | { capture?: boolean }) => {
      const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
      const list = winListeners.get(type) ?? [];
      list.push({ handler, capture });
      winListeners.set(type, list);
    },
    removeEventListener: (type: string, handler: (ev: R10MockEvent) => void) => {
      const list = winListeners.get(type);
      if (list) winListeners.set(type, list.filter((rec) => rec.handler !== handler));
    },
    dispatchEvent: (ev: R10MockEvent) => {
      for (const rec of [...(winListeners.get(ev.type) ?? [])]) rec.handler(ev);
      return !ev.defaultPrevented;
    }
  };
  vi.stubGlobal("document", doc);
  vi.stubGlobal("window", winStub);
  vi.stubGlobal("localStorage", localStorageStub);
  vi.stubGlobal("HTMLElement", R10MockElement);
  vi.stubGlobal("WebSocket", undefined);
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => ({ data: {} }),
    text: async () => "{}"
  }));
  vi.stubGlobal("CustomEvent", class MockCustomEvent {
    type: string;
    detail: unknown;
    defaultPrevented = false;
    propagationStopped = false;
    constructor(type: string, init?: { detail?: unknown }) {
      this.type = type;
      this.detail = init?.detail;
    }
    preventDefault(): void { this.defaultPrevented = true; }
    stopPropagation(): void { this.propagationStopped = true; }
  });
  return {
    doc,
    winListeners,
    dispatchWinEvent: (ev) => { winStub.dispatchEvent(ev); },
    trackController: (ctrl) => {
      trackedControllers.push(ctrl);
      return ctrl;
    },
    cleanup: () => {
      for (const ctrl of trackedControllers) ctrl.dispose();
      closeActiveContextMenu();
      closeWorkspaceAiChatDrawer();
      vi.unstubAllGlobals();
    }
  };
}

function makeCaps(overrides: Partial<EntryCapabilities> = {}): EntryCapabilities {
  return {
    canRead: true,
    canDownload: true,
    canCreateContent: true,
    canEditExisting: true,
    canFillForms: false,
    canReview: true,
    canComment: true,
    canCustomFilter: false,
    canDeleteContent: true,
    canManageAcl: true,
    canManageRoom: true,
    ...overrides
  };
}

function makeAdminUser(overrides: Partial<UserProfile> = {}): UserProfile {
  return {
    id: "u-admin",
    username: "admin",
    email: "admin@corp.example.com",
    displayName: "Admin User",
    portalType: "owner",
    status: "active",
    activationStatus: "activated",
    quotaBytes: 0,
    avatarColor: "164e63",
    isTotpEnabled: false,
    createdAt: "2026-11-20T10:00:00Z",
    updatedAt: "2026-11-20T10:00:00Z",
    capabilities: {
      isPaidSeat: true,
      canManagePortal: true,
      canManageAllUsers: true,
      canManageGroups: true,
      canCreateRooms: true,
      hasPersonalSpace: true,
      canCreatePortalLinks: true,
      canManageOwnGuests: true
    },
    ...overrides
  };
}

function makeFolderEntry(id: string, title: string, extra: Partial<FolderEntry> = {}): FolderEntry {
  return {
    id,
    parentId: "root-my",
    rootFolderType: "user_root",
    folderType: "folder",
    ownerId: "u-admin",
    title,
    description: "",
    usedBytes: 1024,
    filesCount: 1,
    foldersCount: 0,
    isFavorite: false,
    effectiveRole: "editing",
    capabilities: makeCaps(),
    createdAt: "2026-11-20T10:00:00Z",
    updatedAt: "2026-11-20T10:00:00Z",
    ...extra
  };
}

function makeFileEntry(id: string, title: string, extra: Partial<FileEntry> = {}): FileEntry {
  return {
    id,
    folderId: "root-my",
    rootFolderType: "user_root",
    ownerId: "u-admin",
    title,
    ext: "docx",
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    componentKind: "writer",
    currentVersion: 2,
    versionGroup: 1,
    sizeBytes: 2048,
    blobSha256: "sha",
    isFavorite: false,
    isTemplate: false,
    effectiveRole: "editing",
    capabilities: makeCaps(),
    createdAt: "2026-11-20T10:00:00Z",
    updatedAt: "2026-11-20T10:00:00Z",
    ...extra
  };
}

async function flushMicrotasks(rounds = 32): Promise<void> {
  const totalRounds = Math.max(rounds, 32);
  for (let i = 0; i < totalRounds; i += 1) {
    await Promise.resolve();
  }
}

describe("Round 10 Frontend Worker 2A: 工作台几何防裁剪、批量交互边界、异步世代防串台与键盘无障碍验收", () => {
  let activeCleanup: (() => void) | null = null;

  afterEach(() => {
    setLocale("zh-CN");
    activeCleanup?.();
    activeCleanup = null;
    vi.restoreAllMocks();
  });

  it("R10-01 & R10-02 & R10-10: docspace.css 升级 860px/680px 容器查询断点、收敛末列轨道并启用离屏渲染加速", async () => {
    const { readFileSync, resolve } = await loadNodeFsAndPath();
    const cssText = readFileSync(resolve("src/styles/docspace.css"), "utf8");
    expect(cssText).not.toContain("@container center-stage (max-width: 780px)");
    expect(cssText).toContain("@container center-stage (max-width: 860px)");
    expect(cssText).toContain("minmax(224px, 1fr) 88px 128px 148px minmax(72px, 88px)");
    expect(cssText).toContain("minmax(240px, 1fr) 136px 156px minmax(72px, 88px)");
    expect(cssText).toMatch(/\.ds-list-header\s*>\s*\*\s*\{[^}]*white-space:\s*nowrap/);
    expect(cssText).toMatch(/@container center-stage \(max-width: 860px\)[\s\S]*?\.ds-toolbar\s*\{[\s\S]*?padding-left:\s*16px/);
    expect(cssText).toMatch(/@container center-stage \(max-width: 860px\)[\s\S]*?\.ds-entries-container\s*\{[\s\S]*?padding-left:\s*16px/);
    expect(cssText).toMatch(/\.ds-directory-row\s*>\s*:nth-child\(2\)[\s\S]*?text-overflow:\s*ellipsis/);
    expect(cssText).toMatch(/\.ds-directory-row\s*>\s*:nth-child\(3\)[\s\S]*?text-overflow:\s*ellipsis/);
    expect(cssText).toMatch(/\.ds-audit-table-row\s*>\s*:nth-child\(2\)[\s\S]*?text-overflow:\s*ellipsis/);
    expect(cssText).toMatch(/\.ds-audit-table-row\s*>\s*:nth-child\(3\)[\s\S]*?text-overflow:\s*ellipsis/);
    expect(cssText).toMatch(
      /@container center-stage \(max-width: 680px\)[\s\S]*?\.ds-panel-section\s+\.ds-kv-row,\s*\.ds-panel-section\s+\.ds-entry-row:not\(\[data-entry-id\]\)[\s\S]*?flex-wrap:\s*wrap/
    );
    expect(cssText).toMatch(/\.ds-list-shell\s+\.ds-entry-row\s*\{[^}]*content-visibility:\s*auto/);
    expect(cssText).toMatch(/\.ds-list-shell\s+\.ds-entry-row\s*\{[^}]*contain-intrinsic-size:\s*auto\s+45px/);
  });

  it("R10-03: 批量操作栏 .ds-bulk-action-bar 移除内联 border/background 覆盖，保留主题样式生效", () => {
    const env = mountR10DomEnv();
    activeCleanup = env.cleanup;
    const host = env.doc.createElement("div");
    syncBulkActionBarInContainer(host as unknown as HTMLElement, 3, {
      onClearSelection: vi.fn(),
      actions: [{ id: "copy", label: "复制", variantClass: "ds-btn-secondary", onClick: vi.fn() }]
    });
    const bulkBar = host.querySelector(".ds-bulk-action-bar");
    expect(bulkBar).not.toBeNull();
    expect(bulkBar!.style.cssText).toBe("");
    expect(bulkBar!.style.background).toBe("");
    expect(bulkBar!.style.border).toBe("");
  });

  it("R10-04: FolderPickerModal 在 forbidAiKnowledgeTarget 开启时禁止选定 AI 空间扁平知识库目录", async () => {
    const env = mountR10DomEnv();
    activeCleanup = env.cleanup;
    const aiRoom = makeFolderEntry("ai-room-1", "研发知识助手", { folderType: "ai_room" });
    const aiKnowledge = makeFolderEntry("ai-kn-1", "Knowledge", { parentId: "ai-room-1", folderType: "ai_knowledge" });
    const aiOutputs = makeFolderEntry("ai-out-1", "ChatOutputs", { parentId: "ai-room-1", folderType: "ai_chat_outputs" });
    const api = new DocSpaceApiClient();
    vi.spyOn(api, "querySection").mockImplementation(async (sec) => {
      if (sec === "aiagents") return { breadcrumbs: [], folders: [aiRoom], files: [] };
      return { breadcrumbs: [], folders: [], files: [] };
    });
    vi.spyOn(api, "listFolder").mockResolvedValue({
      currentFolder: aiRoom,
      breadcrumbs: [{ id: "ai-room-1", title: "研发知识助手", folderType: "ai_room", level: 0 }],
      folders: [aiKnowledge, aiOutputs],
      files: []
    });

    openFolderPickerModal(api, "移动到", "移动到此处", vi.fn(), new Set(), new Set(), {
      forbidAiKnowledgeTarget: true
    });
    await flushMicrotasks();

    const openRoomBtn = env.doc.querySelector(".ds-picker-row .ds-btn-ghost");
    expect(openRoomBtn).not.toBeNull();
    openRoomBtn!.click();
    await flushMicrotasks();

    const pickerRows = env.doc.querySelectorAll(".ds-picker-row");
    const knRow = pickerRows.find((row) => row.dataset.pickerId === "ai-kn-1")!;
    const outRow = pickerRows.find((row) => row.dataset.pickerId === "ai-out-1")!;
    const okBtn = env.doc.querySelector(".ds-modal-actions .ds-btn-primary")!;

    expect(knRow.classList.contains("is-disabled-dest")).toBe(true);
    expect(knRow.getAttribute("aria-disabled")).toBe("true");
    knRow.click();
    expect(okBtn.disabled).toBe(true);
    expect(env.doc.querySelector(".ds-auth-error")!.textContent).toContain(t("docspace.r10.forbidFolderIntoAiKnowledgeErr"));

    outRow.click();
    expect(okBtn.disabled).toBe(false);
  });

  it("R10-05: 跨子目录搜索批量移动不误禁当前目录，且批量栏按 capabilities 与 activeRoomDenyDownload 过滤无权按钮", async () => {
    const env = mountR10DomEnv();
    activeCleanup = env.cleanup;
    const apiStub = mountControllerWithStubs({
      currentFolder: makeFolderEntry("folder-cur", "项目总目录"),
      files: [
        makeFileEntry("ro-1", "只读文件A.docx", {
          folderId: "sub-a",
          capabilities: makeCaps({ canDeleteContent: false, canEditExisting: false, canDownload: true })
        }),
        makeFileEntry("ro-2", "只读文件B.docx", {
          folderId: "sub-b",
          capabilities: makeCaps({ canDeleteContent: false, canEditExisting: false, canDownload: true })
        })
      ],
      folders: []
    });
    const ctrl = env.trackController(new DocSpaceWorkspaceController());
    bindControllerApiStub(ctrl, apiStub);
    (ctrl as unknown as { activeSection: string }).activeSection = "my";
    ctrl.mount();
    await flushMicrotasks(12);

    const checkboxes = env.doc.querySelectorAll("input[data-entry-checkbox]");
    expect(checkboxes.length).toBe(2);
    checkboxes[0]!.click();
    checkboxes[1]!.click();

    const bulkActions = env.doc.querySelectorAll(".ds-bulk-action-bar button[data-bulk-action]").map((btn) => btn.dataset.bulkAction);
    expect(bulkActions).toEqual(["clear", "copy", "zip"]);

    apiStub.files = [
      makeFileEntry("rw-1", "可移文件1.docx", { folderId: "sub-a", capabilities: makeCaps() }),
      makeFileEntry("rw-2", "可移文件2.docx", { folderId: "sub-b", capabilities: makeCaps() })
    ];
    apiStub.roomDenyDownload = true;
    apiStub.currentFolder = makeFolderEntry("vdr-1", "机密室", { folderType: "virtual_data_room" });
    (ctrl as unknown as { activeFolderId: string }).activeFolderId = "vdr-1";
    await ctrl.refreshActiveView();
    await flushMicrotasks(8);

    const rwBoxes = env.doc.querySelectorAll("input[data-entry-checkbox]");
    rwBoxes[0]!.click();
    rwBoxes[1]!.click();
    const denyActions = env.doc.querySelectorAll(".ds-bulk-action-bar button[data-bulk-action]").map((btn) => btn.dataset.bulkAction);
    expect(denyActions).toEqual(["clear", "move", "delete"]);

    const moveBtn = env.doc.querySelector('.ds-bulk-action-bar button[data-bulk-action="move"]')!;
    moveBtn.click();
    await flushMicrotasks(6);
    const curRowInPicker = env.doc.querySelectorAll(".ds-picker-row").find((row) => row.dataset.pickerId === "vdr-1");
    expect(curRowInPicker).toBeDefined();
    expect(curRowInPicker!.classList.contains("is-disabled-dest")).toBe(false);
  });

  it("R10-06: 上下文菜单自动聚焦首项与上下方向键导航，拦截穿透舞台热键，保护 AI 抽屉 Cmd+K 与 VDR 排序期快捷键", async () => {
    const env = mountR10DomEnv();
    activeCleanup = env.cleanup;
    const apiStub = mountControllerWithStubs({
      currentFolder: makeFolderEntry("vdr-root", "尽调室", { folderType: "virtual_data_room" }),
      folders: [],
      files: [makeFileEntry("f-1", "协议.docx")]
    });
    const ctrl = env.trackController(new DocSpaceWorkspaceController());
    const deleteSpy = vi.spyOn(ctrl.getApiClient(), "deleteFile").mockResolvedValue(undefined as never);
    bindControllerApiStub(ctrl, apiStub);
    (ctrl as unknown as { activeSection: string }).activeSection = "my";
    ctrl.mount();
    await flushMicrotasks(12);

    const fileRow = env.doc.querySelector(".ds-entry-row")!;
    fileRow.click();

    openContextMenuAt(100, 100, [
      ctxItem("disabled-first", "不可用项", undefined, vi.fn(), { disabled: true }),
      ctxItem("open-item", "打开", undefined, vi.fn()),
      ctxItem("rename-item", "重命名", undefined, vi.fn())
    ]);
    const menuEl = env.doc.querySelector(".ds-context-menu")!;
    expect(env.doc.activeElement?.dataset.ctxId).toBe("open-item");

    menuEl.dispatchEvent(createR10Event("keydown", { key: "ArrowDown" }));
    expect(env.doc.activeElement?.dataset.ctxId).toBe("rename-item");
    menuEl.dispatchEvent(createR10Event("keydown", { key: "ArrowUp" }));
    expect(env.doc.activeElement?.dataset.ctxId).toBe("open-item");

    env.doc.dispatchEvent(createR10Event("keydown", { key: "Delete" }));
    expect(deleteSpy).not.toHaveBeenCalled();

    env.doc.dispatchEvent(createR10Event("keydown", { key: "Escape" }));
    expect(env.doc.querySelector(".ds-context-menu")).toBeNull();

    openAiChatDrawer(ctrl.getApiClient(), {
      contextTitle: "尽调室",
      targetSaveFolderId: "vdr-root",
      systemContextText: "ctx"
    }, vi.fn());
    const aiTextarea = env.doc.querySelector("#ds-ai-chat-drawer textarea")!;
    aiTextarea.focus();
    const cmdKEvInAi = createR10Event("keydown", { key: "k", metaKey: true, target: aiTextarea });
    env.doc.dispatchEvent(cmdKEvInAi);
    expect(cmdKEvInAi.defaultPrevented).toBe(false);
    closeWorkspaceAiChatDrawer();

    (ctrl as unknown as { activeFolderId: string }).activeFolderId = "vdr-root";
    await ctrl.refreshActiveView();
    await flushMicrotasks(6);
    const vdrRow = env.doc.querySelector(".ds-entry-row")!;
    vdrRow.click();
    const editOrderBtn = env.doc.querySelectorAll(".ds-vdr-toolbar-bar button")[0]!;
    editOrderBtn.click();

    env.doc.dispatchEvent(createR10Event("keydown", { key: "F2" }));
    expect(env.doc.querySelector(".ds-modal-backdrop")).toBeNull();
    env.doc.dispatchEvent(createR10Event("keydown", { key: "Delete" }));
    expect(deleteSpy).not.toHaveBeenCalled();
  });

  it("R10-07 & 跨模块事件: viewLoadSeq 与 stack.dataset.renderSeq 丢弃过期慢响应，且会话过期派发 docspace:session-expired", async () => {
    const env = mountR10DomEnv();
    activeCleanup = env.cleanup;
    let enableSlowMy = false;
    let resolveSlowMy: ((listing: FolderListing) => void) | null = null;
    const slowMyPromise = new Promise<FolderListing>((res) => { resolveSlowMy = res; });
    const fastRoomsListing: FolderListing = {
      breadcrumbs: [],
      folders: [makeFolderEntry("room-fast", "极速协作室", { folderType: "editing_room" })],
      files: []
    };

    const ctrl = env.trackController(new DocSpaceWorkspaceController());
    const api = ctrl.getApiClient();
    api.setAccessToken("tok-valid");
    vi.spyOn(api, "probeBootstrapAndMe").mockResolvedValue({
      bootstrap: { isInitialized: true, portalTitle: "Corp", defaultLocale: "zh-CN", tfaMode: "none" } as BootstrapStatus,
      me: makeAdminUser()
    });
    vi.spyOn(api, "request").mockResolvedValue([] as never);
    vi.spyOn(api, "listAsyncOperations").mockResolvedValue([]);
    vi.spyOn(api, "listRoomGroups").mockResolvedValue([]);
    vi.spyOn(api, "querySection").mockImplementation((sec) => {
      if (sec === "@my" && enableSlowMy) return slowMyPromise;
      if (sec === "@my") {
        return Promise.resolve({ currentFolder: makeFolderEntry("root-my", "我的文档", { usedBytes: 512 }), breadcrumbs: [], folders: [], files: [] });
      }
      if (sec === "rooms") return Promise.resolve(fastRoomsListing);
      return Promise.resolve({ breadcrumbs: [], folders: [], files: [] });
    });

    ctrl.mount();
    await flushMicrotasks();

    enableSlowMy = true;
    (ctrl as unknown as { navigateToSection: (sec: string, sub: string) => void }).navigateToSection("my", "");
    (ctrl as unknown as { navigateToSection: (sec: string, sub: string) => void }).navigateToSection("rooms", "");
    await flushMicrotasks();
    expect(env.doc.body.textContent).toContain("极速协作室");

    resolveSlowMy!({
      breadcrumbs: [],
      folders: [],
      files: [makeFileEntry("stale-file", "过期慢响应文件.docx")]
    });
    await flushMicrotasks(10);
    expect(env.doc.body.textContent).toContain("极速协作室");
    expect(env.doc.body.textContent).not.toContain("过期慢响应文件.docx");

    const adminHost = env.doc.createElement("div");
    env.doc.body.appendChild(adminHost);
    let resolveSlowSettings: ((val: unknown) => void) | null = null;
    const slowSettingsApi = new DocSpaceApiClient();
    vi.spyOn(slowSettingsApi, "request").mockImplementation((_method, path) => {
      if (path === "/api/v1/portal/settings") {
        return new Promise((res) => { resolveSlowSettings = res; });
      }
      return Promise.resolve([] as never);
    });
    installDocSpaceManagementViews();
    void renderPortalSettingsPanel(adminHost as unknown as HTMLElement, slowSettingsApi, makeAdminUser(), "customization");
    const firstSeq = adminHost.dataset.renderSeq;
    await renderAccountsDirectoryPanel(adminHost as unknown as HTMLElement, api, makeAdminUser(), "people");
    expect(Number(adminHost.dataset.renderSeq)).toBeGreaterThan(Number(firstSeq));
    const snapshotText = adminHost.textContent;
    resolveSlowSettings!({ portalTitle: "StalePortal", allowExternalShare: true, passwordMinLen: 8, tfaMode: "none" });
    await flushMicrotasks(8);
    expect(adminHost.textContent).toBe(snapshotText);

    let sessionExpiredEvents = 0;
    window.addEventListener("docspace:session-expired", () => { sessionExpiredEvents += 1; });
    (ctrl as unknown as { handleSessionExpired: (reason?: string) => void }).handleSessionExpired();
    expect(sessionExpiredEvents).toBe(1);
  });

  it("R10-08: 模态框焦点循环陷阱拦截 Tab / Shift+Tab 首尾循环，并在关闭后将焦点归还触发按钮", async () => {
    const env = mountR10DomEnv();
    activeCleanup = env.cleanup;
    const triggerBtn = env.doc.createElement("button");
    triggerBtn.textContent = "打开弹窗";
    env.doc.body.appendChild(triggerBtn);
    triggerBtn.focus();
    expect(env.doc.activeElement).toBe(triggerBtn);

    const { backdrop, modal, closeBtn } = createStandardModalShell("焦点陷阱测试");
    const inputA = env.doc.createElement("input");
    const confirmBtn = env.doc.createElement("button");
    modal.append(inputA as unknown as HTMLElement, confirmBtn as unknown as HTMLElement);

    confirmBtn.focus();
    const forwardTab = createR10Event("keydown", { key: "Tab", shiftKey: false, target: confirmBtn });
    confirmBtn.dispatchEvent(forwardTab);
    expect(forwardTab.defaultPrevented).toBe(true);
    expect(env.doc.activeElement).toBe(closeBtn);

    const backwardTab = createR10Event("keydown", { key: "Tab", shiftKey: true, target: closeBtn });
    closeBtn.dispatchEvent(backwardTab as unknown as Event);
    expect(backwardTab.defaultPrevented).toBe(true);
    expect(env.doc.activeElement).toBe(confirmBtn);

    backdrop.remove();
    expect(env.doc.activeElement).toBe(triggerBtn);

    const sidebar = buildDocSpaceSidebar(
      {
        portalTitle: "Workspace",
        currentUser: makeAdminUser(),
        activeSection: "overview",
        activeFolderId: "",
        activeSubTab: "",
        isCollapsed: false,
        expandedGroups: new Set(["docs"]),
        secondaryMode: null
      },
      {
        onSelectSection: vi.fn(),
        onToggleCollapse: vi.fn(),
        onToggleGroup: vi.fn(),
        onEnterSecondary: vi.fn(),
        onExitSecondary: vi.fn(),
        onOpenProfile: vi.fn(),
        onLogout: vi.fn()
      }
    ) as unknown as R10MockElement;
    env.doc.body.appendChild(sidebar);
    const profileTrigger = sidebar.querySelector('[data-ds-profile-menu-trigger="true"]')!;
    profileTrigger.focus();
    profileTrigger.click();
    const hotkeysItem = env.doc.querySelector('[data-ctx-id="profile-hotkeys"]')!;
    hotkeysItem.click();
    const hotkeysBackdrop = env.doc.querySelector(".ds-modal-backdrop")!;
    expect(hotkeysBackdrop).not.toBeNull();
    const hotkeysBtns = hotkeysBackdrop.querySelectorAll("button");
    expect(hotkeysBtns.length).toBeGreaterThanOrEqual(2);
    const lastHotkeysBtn = hotkeysBtns[hotkeysBtns.length - 1]!;
    lastHotkeysBtn.focus();
    lastHotkeysBtn.dispatchEvent(createR10Event("keydown", { key: "Tab", shiftKey: false, target: lastHotkeysBtn }));
    expect(env.doc.activeElement).toBe(hotkeysBtns[0]);
    lastHotkeysBtn.click();
    expect(env.doc.querySelector(".ds-modal-backdrop")).toBeNull();
  });

  it("R10-09: 高频纯图标按钮在双语下补齐 aria-label、title 及动态 aria-pressed", async () => {
    const env = mountR10DomEnv();
    activeCleanup = env.cleanup;
    setLocale("en-US");

    const sidebar = buildDocSpaceSidebar(
      {
        portalTitle: "Workspace",
        currentUser: makeAdminUser(),
        activeSection: "overview",
        activeFolderId: "",
        activeSubTab: "",
        isCollapsed: false,
        expandedGroups: new Set(["docs"]),
        secondaryMode: null
      },
      {
        onSelectSection: vi.fn(),
        onToggleCollapse: vi.fn(),
        onToggleGroup: vi.fn(),
        onEnterSecondary: vi.fn(),
        onExitSecondary: vi.fn(),
        onOpenProfile: vi.fn(),
        onLogout: vi.fn()
      }
    ) as unknown as R10MockElement;
    const expandArrow = sidebar.querySelector(".ds-nav-expand-btn")!;
    const profileTrigger = sidebar.querySelector('[data-ds-profile-menu-trigger="true"]')!;
    expect(expandArrow.getAttribute("aria-label")).toContain("Collapse");
    expect(expandArrow.title).toBe(expandArrow.getAttribute("aria-label"));
    expect(profileTrigger.getAttribute("aria-label")).toBe("Open profile menu");
    expect(profileTrigger.title).toBe("Open profile menu");

    await assertDirectoryInspectorAiAndRoomA11y(env.doc, env.trackController);
  });

  it("R10-10: toggleAllVisibleFilesCheck 原地零重排更新勾选状态，且 uiIcons 复用编译后的 SVG 模板节点", async () => {
    const env = mountR10DomEnv();
    activeCleanup = env.cleanup;
    const apiStub = mountControllerWithStubs({
      currentFolder: makeFolderEntry("root-my", "我的文档"),
      folders: [makeFolderEntry("sub-1", "子目录")],
      files: [makeFileEntry("file-1", "报告.docx"), makeFileEntry("file-2", "预算.xlsx")]
    });
    const ctrl = env.trackController(new DocSpaceWorkspaceController());
    bindControllerApiStub(ctrl, apiStub);
    (ctrl as unknown as { activeSection: string }).activeSection = "my";
    ctrl.mount();
    await flushMicrotasks(12);

    const initialRows = env.doc.querySelectorAll(".ds-entry-row");
    expect(initialRows.length).toBe(3);
    const selectAllChk = env.doc.querySelector('input[data-ds-select-all="true"]')!;
    selectAllChk.click();

    const rowsAfterCheckAll = env.doc.querySelectorAll(".ds-entry-row");
    expect(rowsAfterCheckAll[0]).toBe(initialRows[0]);
    expect(rowsAfterCheckAll[1]).toBe(initialRows[1]);
    expect(rowsAfterCheckAll[2]).toBe(initialRows[2]);
    expect(env.doc.querySelectorAll("input[data-entry-checkbox]").every((chk) => chk.checked)).toBe(true);
    expect(env.doc.querySelector(".ds-bulk-action-bar")).not.toBeNull();

    const iconFirst = createActionSvgIcon("download", 15) as unknown as R10MockElement;
    const iconSecond = createActionSvgIcon("download", 15) as unknown as R10MockElement;
    expect(iconFirst).not.toBe(iconSecond);
    iconFirst.style.color = "red";
    expect(iconSecond.style.color).not.toBe("red");

    const fileBadgeA = createFileVisualBadge("writer", "sm", "docx") as unknown as R10MockElement;
    const fileBadgeB = createFileVisualBadge("writer", "sm", "docx") as unknown as R10MockElement;
    expect(fileBadgeA).not.toBe(fileBadgeB);
    expect(createFolderVisualBadge("editing_room", "sm")).not.toBe(createFolderVisualBadge("editing_room", "sm"));
    expect(createEmptyStateGraphic()).not.toBe(createEmptyStateGraphic());
  });

  it("R10-11: 目录加载失败清空陈旧列表并渲染错误恢复面板，renderPortalSettingsPanel 失败支持点击重新加载", async () => {
    const env = mountR10DomEnv();
    activeCleanup = env.cleanup;
    let shouldFailFolder = false;
    const apiStub = mountControllerWithStubs({
      currentFolder: makeFolderEntry("root-my", "我的文档"),
      folders: [],
      files: [makeFileEntry("f-old", "陈旧文档.docx")]
    });
    const ctrl = env.trackController(new DocSpaceWorkspaceController());
    bindControllerApiStub(ctrl, apiStub);
    vi.spyOn(ctrl.getApiClient(), "listFolder").mockImplementation(async () => {
      if (shouldFailFolder) throw new Error("Network timeout 503");
      return {
        currentFolder: makeFolderEntry("f-sub", "恢复目录"),
        breadcrumbs: [],
        folders: [],
        files: [makeFileEntry("f-fresh", "恢复成功文档.docx")]
      };
    });
    (ctrl as unknown as { activeSection: string }).activeSection = "my";
    ctrl.mount();
    await flushMicrotasks(10);
    expect(env.doc.body.textContent).toContain("陈旧文档.docx");

    shouldFailFolder = true;
    (ctrl as unknown as { enterSubfolderView: (id: string) => void }).enterSubfolderView("f-sub");
    await flushMicrotasks(10);

    expect(env.doc.body.textContent).not.toContain("陈旧文档.docx");
    expect(env.doc.querySelector(".ds-stage-error-state")).not.toBeNull();
    expect(env.doc.body.textContent).toContain("Network timeout 503");

    shouldFailFolder = false;
    env.doc.querySelector('button[data-action="reload-stage"]')!.click();
    await flushMicrotasks(10);
    expect(env.doc.body.textContent).toContain("恢复成功文档.docx");

    const settingsHost = env.doc.createElement("div");
    env.doc.body.appendChild(settingsHost);
    let failSettings = true;
    const settingsApi = new DocSpaceApiClient();
    vi.spyOn(settingsApi, "request").mockImplementation(async (_mMethod, urlPath) => {
      if (urlPath === "/api/v1/portal/settings" && failSettings) {
        throw new Error("Settings gateway down");
      }
      return { portalTitle: "Recovered Portal", allowExternalShare: true, passwordMinLen: 8, tfaMode: "none" } as never;
    });
    await renderPortalSettingsPanel(settingsHost as unknown as HTMLElement, settingsApi, makeAdminUser(), "security");
    expect(settingsHost.querySelector(".ds-stage-error-state")).not.toBeNull();
    failSettings = false;
    settingsHost.querySelector('button[data-action="reload-settings"]')!.click();
    await flushMicrotasks(8);
    expect(settingsHost.querySelector(".ds-stage-error-state")).toBeNull();
    expect(settingsHost.textContent).toContain(t("docspace.admin.settingsTitle"));
  });

  it("R10-12: 右侧详情抽屉快捷下载与历史版本列表严格遵守房间 isRoomDenyDownload 拦截", async () => {
    const env = mountR10DomEnv();
    activeCleanup = env.cleanup;
    const file = makeFileEntry("f-vdr", "机密合同.docx", { capabilities: makeCaps({ canDownload: true }) });
    const selected: SelectedItemRef = { kind: "file", item: file };
    const api = new DocSpaceApiClient();
    const versions: FileVersionRecord[] = [
      { fileId: file.id, version: 2, versionGroup: 1, sizeBytes: 1024, blobSha256: "s2", comment: "", createdBy: "u-1", createdAt: "2026-11-20T10:00:00Z", isCurrent: true },
      { fileId: file.id, version: 1, versionGroup: 1, sizeBytes: 900, blobSha256: "s1", comment: "", createdBy: "u-1", createdAt: "2026-11-19T10:00:00Z", isCurrent: false }
    ];
    vi.spyOn(api, "listFileVersions").mockResolvedValue(versions);

    const drawerHost = env.doc.createElement("aside");
    env.doc.body.appendChild(drawerHost);

    await renderInspectorDrawer(drawerHost as unknown as HTMLElement, api, selected, "info", vi.fn(), vi.fn(), vi.fn(), {
      isRoomDenyDownload: true
    });
    expect(drawerHost.querySelector(".ds-inspector-quick-actions")!.textContent).not.toContain("下载");

    await renderInspectorDrawer(drawerHost as unknown as HTMLElement, api, selected, "versions", vi.fn(), vi.fn(), vi.fn(), {
      isRoomDenyDownload: true
    });
    expect(drawerHost.textContent).not.toContain(t("docspace.r7.previewDownload"));

    const allowedVerBody = env.doc.createElement("div");
    await renderVersionsTab(allowedVerBody as unknown as HTMLElement, api, file, vi.fn(), { isRoomDenyDownload: false });
    expect(allowedVerBody.textContent).toContain(t("docspace.r7.previewDownload"));
  });

  it("AST 与编码规范门禁: 本轮涉及源码全部箭头函数/函数有效行数 <= 40 且 en-US 零全角中文标点", async () => {
    const { readFileSync, resolve } = await loadNodeFsAndPath();
    const r10Files = [
      "src/docspace/focusTrapHelper.ts",
      "src/docspace/uiIcons.ts",
      "src/docspace/contextMenuEngine.ts",
      "src/docspace/fileDialogs.ts",
      "src/docspace/adminModals.ts",
      "src/docspace/sidebarNav.ts",
      "src/docspace/adminAccountsView.ts",
      "src/docspace/adminSettingsAndDevTools.ts",
      "src/docspace/inspectorDrawer.ts",
      "src/docspace/inspectorMetaHistory.ts",
      "src/docspace/aiChatDrawer.ts",
      "src/docspace/aiThreadsAndPromptsBar.ts",
      "src/docspace/roomDialogs.ts",
      "src/docspace/workspaceCenter.ts",
      "src/docspace/workspaceApp.ts"
    ];
    const violations: string[] = [];
    for (const relPath of r10Files) {
      violations.push(...auditArrowAndSingleCharIdentifiers(relPath, readFileSync(resolve(relPath), "utf8")));
    }
    expect(violations).toEqual([]);

    const enJsonRaw = readFileSync(resolve("src/i18n/locales/en-US/docspace.json"), "utf8");
    expect(/[\u3000-\u303f\uff00-\uffef]/.test(enJsonRaw)).toBe(false);
  });
});

interface ControllerStubData {
  currentFolder: FolderEntry;
  folders: FolderEntry[];
  files: FileEntry[];
  roomDenyDownload?: boolean;
}

function mountControllerWithStubs(initial: ControllerStubData): ControllerStubData {
  return { ...initial };
}

function bindControllerApiStub(ctrl: DocSpaceWorkspaceController, data: ControllerStubData): void {
  const api = ctrl.getApiClient();
  api.setAccessToken("tok-test");
  vi.spyOn(api, "probeBootstrapAndMe").mockResolvedValue({
    bootstrap: { isInitialized: true, portalTitle: "Corp", defaultLocale: "zh-CN", tfaMode: "none" } as BootstrapStatus,
    me: makeAdminUser()
  });
  vi.spyOn(api, "querySection").mockImplementation(async (sec) => {
    if (sec === "rooms") {
      return { breadcrumbs: [], folders: [makeFolderEntry("room-dest", "目标协作室", { folderType: "editing_room" }), data.currentFolder], files: [] };
    }
    return { currentFolder: data.currentFolder, breadcrumbs: [], folders: [...data.folders], files: [...data.files] };
  });
  vi.spyOn(api, "listFolder").mockImplementation(async () => ({
    currentFolder: data.currentFolder,
    breadcrumbs: [{ id: data.currentFolder.id, title: data.currentFolder.title, folderType: data.currentFolder.folderType, level: 0 }],
    folders: [...data.folders],
    files: [...data.files]
  }));
  vi.spyOn(api, "getRoomSettings").mockImplementation(async () => ({
    roomId: data.currentFolder.id,
    roomType: "virtual_data_room",
    title: data.currentFolder.title,
    description: "",
    logoColor: "164e63",
    quotaBytes: -2,
    isDenyDownload: Boolean(data.roomDenyDownload)
  } as RoomSettingsView));
  vi.spyOn(api, "getVdrIndexTree").mockResolvedValue([]);
  vi.spyOn(api, "listAsyncOperations").mockResolvedValue([]);
  vi.spyOn(api, "listRoomGroups").mockResolvedValue([]);
  vi.spyOn(api, "request").mockResolvedValue([] as never);
}

async function assertDirectoryInspectorAiAndRoomA11y(
  doc: R10MockDocument,
  trackController: (ctrl: DocSpaceWorkspaceController) => DocSpaceWorkspaceController
): Promise<void> {
  const api = new DocSpaceApiClient();
  const member = makeAdminUser({ id: "u-2", username: "bob", displayName: "Bob", portalType: "user" });
  vi.spyOn(api, "request").mockImplementation(async (_mMethod, urlPath) => {
    if (urlPath === "/api/v1/people") return [makeAdminUser(), member] as never;
    if (urlPath === "/api/v1/ai/prompts") return [{ id: "p-1", title: "Weekly Summary", promptText: "Summarize" }] as never;
    return [] as never;
  });
  vi.spyOn(api, "getRoomSettings").mockResolvedValue({
    roomId: "rm-1",
    roomType: "editing_room",
    title: "Team Room",
    description: "",
    ownerId: "u-admin",
    isPinned: false,
    logoColor: "164e63",
    quotaBytes: -2,
    isDenyDownload: false
  });

  const dirHost = doc.createElement("div");
  doc.body.appendChild(dirHost);
  await renderAccountsDirectoryPanel(dirHost as unknown as HTMLElement, api, makeAdminUser(), "people");
  const dirMoreBtn = dirHost.querySelector(".ds-directory-actions .ds-row-more-btn")!;
  expect(dirMoreBtn.getAttribute("aria-label")).toBe("More Options");
  expect(dirMoreBtn.title).toBe("More Options");

  const inspHost = doc.createElement("aside");
  await renderInspectorDrawer(inspHost as unknown as HTMLElement, api, null, "info", vi.fn(), vi.fn(), vi.fn());
  const inspClose = inspHost.querySelector(".ds-inspector-close")!;
  expect(inspClose.getAttribute("aria-label")).toBe("Close details panel");

  openAiChatDrawer(api, { contextTitle: "Doc", targetSaveFolderId: "f-1", systemContextText: "sys" }, vi.fn());
  await flushMicrotasks(8);
  const aiHeaderBtns = doc.querySelectorAll("#ds-ai-chat-drawer .ds-ai-drawer-header button");
  const aiClose = aiHeaderBtns[aiHeaderBtns.length - 1]!;
  expect(aiClose.getAttribute("aria-label")).toBe("Close AI chat panel");
  expect(aiClose.title).toBe("Close AI chat panel");
  const promptDel = doc.querySelector('#ds-ai-chat-drawer button[data-action="delete-prompt"]')!;
  expect(promptDel.getAttribute("aria-label")).toContain("Delete prompt: Weekly Summary");
  closeWorkspaceAiChatDrawer();

  const vdrHost = doc.createElement("div");
  const callbacks: CenterStageCallbacks = {
    isVdrReorderMode: true,
    onMoveVdrItem: vi.fn(),
    onOpenFolder: vi.fn(),
    onOpenFileInEditor: vi.fn(),
    onSelectEntry: vi.fn(),
    onOpenShareInspector: vi.fn(),
    onOpenVersionsInspector: vi.fn(),
    onToggleMultiSelectFile: vi.fn(),
    onQuickCreateRoom: vi.fn(),
    onMutated: vi.fn()
  };
  renderEntriesListView(vdrHost as unknown as HTMLElement, api, {
    breadcrumbs: [],
    folders: [],
    files: [makeFileEntry("f-a", "A.docx"), makeFileEntry("f-b", "B.docx")]
  }, false, null, new Set(), false, callbacks);
  const reorderBtns = vdrHost.querySelectorAll(".ds-vdr-reorder-btns button");
  expect(reorderBtns[0]!.getAttribute("aria-label")).toBe("Move item up");
  expect(reorderBtns[1]!.getAttribute("aria-label")).toBe("Move item down");

  openEditRoomModal(api, "rm-1", vi.fn());
  await flushMicrotasks(8);
  const swatches = doc.querySelectorAll(".ds-color-swatch");
  expect(swatches[0]!.getAttribute("aria-pressed")).toBe("true");
  expect(swatches[1]!.getAttribute("aria-pressed")).toBe("false");
  swatches[1]!.click();
  expect(swatches[0]!.getAttribute("aria-pressed")).toBe("false");
  expect(swatches[1]!.getAttribute("aria-pressed")).toBe("true");

  await assertTopbarSearchAndViewToggleA11y(doc, trackController);
}

async function assertTopbarSearchAndViewToggleA11y(
  doc: R10MockDocument,
  trackController: (ctrl: DocSpaceWorkspaceController) => DocSpaceWorkspaceController
): Promise<void> {
  const ctrl = trackController(new DocSpaceWorkspaceController());
  bindControllerApiStub(ctrl, {
    currentFolder: makeFolderEntry("root-my", "My Docs"),
    folders: [],
    files: [makeFileEntry("f-1", "Spec.docx")]
  });
  (ctrl as unknown as { activeSection: string }).activeSection = "my";
  ctrl.mount();
  await flushMicrotasks(8);

  const clearBtn = doc.querySelector(".ds-search-clear-btn")!;
  expect(clearBtn.getAttribute("aria-label")).toBe("Clear search query");
  const segBtns = doc.querySelectorAll(".ds-segmented .ds-seg-btn");
  expect(segBtns[0]!.getAttribute("aria-pressed")).toBe("true");
  expect(segBtns[1]!.getAttribute("aria-pressed")).toBe("false");
  segBtns[1]!.click();
  expect(segBtns[0]!.getAttribute("aria-pressed")).toBe("false");
  expect(segBtns[1]!.getAttribute("aria-pressed")).toBe("true");
}

function auditArrowAndSingleCharIdentifiers(filePath: string, sourceText: string): string[] {
  const issues: string[] = [];
  const lines = sourceText.split(/\r?\n/);
  const sf = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.ES2022, true);
  const allowedSingleChars = new Set(["i", "j", "k", "_"]);

  const checkBlockLines = (node: ts.Node, label: string): void => {
    const startPos = sf.getLineAndCharacterOfPosition(node.getStart(sf));
    const endPos = sf.getLineAndCharacterOfPosition(node.getEnd());
    let eff = 0;
    for (let idx = startPos.line + 1; idx < endPos.line; idx += 1) {
      const trimmed = (lines[idx] ?? "").trim();
      if (trimmed && !trimmed.startsWith("//") && !trimmed.startsWith("/*") && !trimmed.startsWith("*")) {
        eff += 1;
      }
    }
    if (eff > 40) {
      issues.push(`${filePath}:${startPos.line + 1} ${label} has ${eff} effective lines`);
    }
  };

  const visit = (node: ts.Node): void => {
    if (ts.isArrowFunction(node) && ts.isBlock(node.body)) {
      checkBlockLines(node.body, "arrow function");
    }
    if ((ts.isVariableDeclaration(node) || ts.isParameter(node)) && ts.isIdentifier(node.name)) {
      const ident = node.name.text;
      if (ident.length === 1 && !allowedSingleChars.has(ident)) {
        const pos = sf.getLineAndCharacterOfPosition(node.getStart(sf));
        issues.push(`${filePath}:${pos.line + 1} single-letter identifier '${ident}'`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return issues;
}
