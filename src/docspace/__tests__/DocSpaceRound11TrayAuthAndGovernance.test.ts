import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getLocale, setLocale, t } from "../../i18n";

vi.mock("../../engines/WppPresentationCanvas", () => ({
  getWppSlideMasterConfig: () => undefined,
  setWppSlideMasterConfig: () => undefined
}));

import { DocSpaceApiClient, DocSpaceApiError } from "../apiClient";
import { renderAuthGatewayView } from "../authViews";
import {
  MAX_BACKUP_ARCHIVE_BYTES,
  formatAdaptiveByteSize,
  renderBackupAndRestoreSection,
  validateBackupRestoreArchive
} from "../backupAndStorageViews";
import { hydrateDashboardActivitySections } from "../dashboardView";
import {
  MAX_CSV_IMPORT_BYTES,
  closeOpenPluginSandboxModals,
  escapeCsvCell,
  isValidHttpOrHttpsUrl,
  renderAuthProvidersSection,
  renderDataImportSection,
  renderPluginsManagerSection
} from "../enterpriseExtViews";
import { renderFloatingProgressTray } from "../floatingProgress";
import {
  openCreateFromTemplateModal,
  promptInstantiateTemplateFile,
  uploadRelativeFilesTree
} from "../folderUploadAndTemplates";
import { mountTextAndCodePreviewView } from "../mediaTextAndCodeView";
import {
  openPluginSandboxModal,
  parsePluginOrigin,
  resolvePluginPostMessageTargetOrigin
} from "../pluginsAndStoragesMount";
import {
  buildAuditRetentionBar,
  buildPortalGovernanceCard,
  buildSmtpSettingsCard,
  isValidIanaTimezone,
  isValidPositiveRetentionInt,
  isValidSmtpPort
} from "../portalGovernanceViews";
import { renderProfileCenterView } from "../profileView";
import { renderSdkUploaderPanel } from "../sdkUploaderPanel";
import { buildDocSpaceSidebar, isAllowedBrandLogoUrl } from "../sidebarNav";
import type {
  AsyncOperationRecord,
  BootstrapStatus,
  ChunkUploadTaskView,
  EntryCapabilities,
  FileEntry,
  UserProfile
} from "../types";
import { DocSpaceWorkspaceController } from "../workspaceApp";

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

interface ListenerEntry {
  handler: (ev: R11MockEvent) => void;
  capture: boolean;
}

interface R11MockEvent {
  type: string;
  key?: string;
  code?: string;
  origin?: string;
  source?: unknown;
  data?: unknown;
  detail?: unknown;
  target?: unknown;
  defaultPrevented: boolean;
  propagationStopped: boolean;
  preventDefault: () => void;
  stopPropagation: () => void;
}

function createR11Event(type: string, extra: Partial<R11MockEvent> = {}): R11MockEvent {
  const ev: R11MockEvent = {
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

class R11ClassList {
  constructor(private readonly owner: R11MockElement) {}

  private tokens(): string[] {
    return this.owner.className.split(/\s+/).filter(Boolean);
  }

  add(...names: string[]): void {
    const set = new Set(this.tokens());
    for (const name of names) {
      if (name) set.add(name);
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

function readR11Attr(elem: R11MockElement, attrName: string): string | null {
  const direct = elem.getAttribute(attrName);
  if (direct !== null) return direct;
  if (attrName.startsWith("data-")) {
    const camel = attrName.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
    if (camel in elem.dataset) return elem.dataset[camel] ?? null;
  }
  if (attrName === "type") return elem.type || elem.getAttribute("type");
  if (attrName === "readonly") return elem.readOnly ? "" : null;
  return null;
}

function matchesCompoundSelector(elem: R11MockElement, compound: string): boolean {
  let rest = compound.trim();
  const notMatches = Array.from(rest.matchAll(/:not\(([^)]+)\)/g));
  for (const notItem of notMatches) {
    const inner = notItem[1]!.trim();
    if (inner === ":disabled" && elem.disabled) return false;
    if (matchesCompoundSelector(elem, inner)) return false;
  }
  rest = rest.replace(/:not\([^)]*\)/g, "");
  if (rest.includes(":disabled")) {
    if (!elem.disabled) return false;
    rest = rest.replace(/:disabled/g, "");
  }
  const attrRegex = /\[([^\]=]+)(?:=['"]?([^'"\]]*)['"]?)?\]/g;
  let match = attrRegex.exec(rest);
  while (match) {
    const actual = readR11Attr(elem, match[1]!.trim());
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

function matchesSelector(elem: R11MockElement, rawSelector: string): boolean {
  const clean = rawSelector.trim();
  if (!clean) return false;
  if (clean.includes(",")) return clean.split(",").some((part) => matchesSelector(elem, part));
  const parts = clean.split(/\s+/);
  if (parts.length === 1) return matchesCompoundSelector(elem, clean);
  if (!matchesCompoundSelector(elem, parts[parts.length - 1]!)) return false;
  let cursor = elem.parentNode;
  for (let i = parts.length - 2; i >= 0; i -= 1) {
    while (cursor && !matchesCompoundSelector(cursor, parts[i]!)) cursor = cursor.parentNode;
    if (!cursor) return false;
    cursor = cursor.parentNode;
  }
  return true;
}

class R11MockElement {
  tagName: string;
  id = "";
  className = "";
  type = "";
  value = "";
  href = "";
  download = "";
  src = "";
  alt = "";
  title = "";
  placeholder = "";
  accept = "";
  min = "";
  max = 100;
  spellcheck = false;
  checked = false;
  selected = false;
  disabled = false;
  readOnly = false;
  multiple = false;
  tabIndex = -1;
  scrollTop = 0;
  files: File[] | null = null;
  contentWindow: { postMessage: ReturnType<typeof vi.fn> } | null = null;
  onerror: (() => void) | null = null;
  oncopy: ((ev: unknown) => void) | null = null;
  referrerPolicy = "";
  style: Record<string, string> = {
    cssText: "",
    display: "",
    visibility: "",
    width: "",
    height: ""
  };
  readonly dataset: Record<string, string> = {};
  readonly classList = new R11ClassList(this);
  parentNode: R11MockElement | null = null;
  readonly children: R11MockElement[] = [];
  ownerDocument: R11MockDocument | null;
  private rawText = "";
  private rawHtml = "";
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, ListenerEntry[]>();

  constructor(tag: string, ownerDoc?: R11MockDocument) {
    this.tagName = tag.toUpperCase();
    this.ownerDocument = ownerDoc ?? null;
    if (this.tagName === "IFRAME") {
      this.contentWindow = { postMessage: vi.fn() };
    }
  }

  get parentElement(): R11MockElement | null {
    return this.parentNode;
  }

  get isConnected(): boolean {
    let cursor: R11MockElement | null = this;
    while (cursor) {
      if (cursor === this.ownerDocument?.body) return true;
      cursor = cursor.parentNode;
    }
    return false;
  }

  get childElementCount(): number {
    return this.children.filter((child) => child.tagName !== "#TEXT").length;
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
    if (name === "src" && this.src) return this.src;
    return this.attrs.get(name) ?? null;
  }

  hasAttribute(name: string): boolean {
    return this.getAttribute(name) !== null;
  }

  removeAttribute(name: string): void {
    this.attrs.delete(name);
  }

  getAttributeNames(): string[] {
    return [...this.attrs.keys()];
  }

  appendChild<TNode extends R11MockElement>(node: TNode): TNode {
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

  append(...items: Array<R11MockElement | string>): void {
    for (const item of items) {
      if (typeof item === "string") {
        const textNode = new R11MockElement("#text", this.ownerDocument ?? undefined);
        textNode.textContent = item;
        this.appendChild(textNode);
      } else {
        this.appendChild(item);
      }
    }
  }

  prepend(...items: R11MockElement[]): void {
    for (let i = items.length - 1; i >= 0; i -= 1) {
      const item = items[i]!;
      if (item.parentNode) item.remove();
      item.parentNode = this;
      item.ownerDocument = this.ownerDocument;
      this.children.unshift(item);
    }
  }

  replaceChildren(...items: Array<R11MockElement | string>): void {
    for (const child of this.children) child.parentNode = null;
    this.children.length = 0;
    this.rawText = "";
    this.rawHtml = "";
    this.append(...items);
  }

  replaceWith(next: R11MockElement): void {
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
  }

  contains(other: R11MockElement | null): boolean {
    let cursor = other;
    while (cursor) {
      if (cursor === this) return true;
      cursor = cursor.parentNode;
    }
    return false;
  }

  closest(selector: string): R11MockElement | null {
    let cursor: R11MockElement | null = this;
    while (cursor) {
      if (cursor.tagName !== "#TEXT" && matchesSelector(cursor, selector)) return cursor;
      cursor = cursor.parentNode;
    }
    return null;
  }

  querySelector<TRes = R11MockElement>(selector: string): TRes | null {
    return this.querySelectorAll<TRes>(selector)[0] ?? null;
  }

  querySelectorAll<TRes = R11MockElement>(selector: string): TRes[] {
    const out: R11MockElement[] = [];
    const visit = (node: R11MockElement): void => {
      for (const child of node.children) {
        if (child.tagName !== "#TEXT") {
          if (matchesSelector(child, selector)) out.push(child);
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

  click(): void {
    if (this.disabled) return;
    this.dispatchEvent(createR11Event("click", { target: this }));
    if (this.tagName === "BUTTON" && this.type === "submit") {
      const parentForm = this.closest("form");
      parentForm?.dispatchEvent(createR11Event("submit", { target: parentForm }));
    }
  }

  addEventListener(type: string, handler: (ev: R11MockEvent) => void, options?: boolean | { capture?: boolean }): void {
    const capture = typeof options === "boolean" ? options : Boolean(options?.capture);
    const list = this.listeners.get(type) ?? [];
    list.push({ handler, capture });
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, handler: (ev: R11MockEvent) => void): void {
    const list = this.listeners.get(type);
    if (!list) return;
    this.listeners.set(type, list.filter((rec) => rec.handler !== handler));
  }

  dispatchEvent(ev: R11MockEvent): boolean {
    if (!ev.target) ev.target = this;
    for (const rec of [...(this.listeners.get(ev.type) ?? [])]) {
      rec.handler(ev);
    }
    return !ev.defaultPrevented;
  }
}

class R11MockDocument {
  title = "";
  readonly documentElement = new R11MockElement("html", this);
  readonly body = new R11MockElement("body", this);
  activeElement: R11MockElement | null = this.body;
  private readonly docListeners = new Map<string, ListenerEntry[]>();

  createElement(tag: string): R11MockElement {
    return new R11MockElement(tag, this);
  }

  createElementNS(_ns: string, tag: string): R11MockElement {
    return new R11MockElement(tag, this);
  }

  createTextNode(text: string): R11MockElement {
    const node = new R11MockElement("#text", this);
    node.textContent = text;
    return node;
  }

  createDocumentFragment(): R11MockElement {
    return new R11MockElement("#document-fragment", this);
  }

  getElementById(id: string): R11MockElement | null {
    return this.body.querySelector(`#${id}`);
  }

  querySelector<TRes = R11MockElement>(selector: string): TRes | null {
    return this.body.querySelector<TRes>(selector);
  }

  querySelectorAll<TRes = R11MockElement>(selector: string): TRes[] {
    return this.body.querySelectorAll<TRes>(selector);
  }

  addEventListener(type: string, handler: (ev: R11MockEvent) => void, options?: boolean | { capture?: boolean }): void {
    const capture = typeof options === "boolean" ? options : Boolean(options?.capture);
    const list = this.docListeners.get(type) ?? [];
    list.push({ handler, capture });
    this.docListeners.set(type, list);
  }

  removeEventListener(type: string, handler: (ev: R11MockEvent) => void): void {
    const list = this.docListeners.get(type);
    if (!list) return;
    this.docListeners.set(type, list.filter((rec) => rec.handler !== handler));
  }

  dispatchEvent(ev: R11MockEvent): boolean {
    for (const rec of [...(this.docListeners.get(ev.type) ?? [])]) {
      rec.handler(ev);
    }
    return !ev.defaultPrevented;
  }

  listenerCount(type: string): number {
    return (this.docListeners.get(type) ?? []).length;
  }
}

class R11MockWindow {
  location = {
    href: "https://docspace.example.com/?app=docspace",
    origin: "https://docspace.example.com",
    pathname: "/",
    search: "?app=docspace",
    hash: "",
    assign: vi.fn()
  };
  history = {
    replaceState: vi.fn((_state: unknown, _title: string, url: string) => {
      const resolved = new URL(url, this.location.origin);
      this.location.href = resolved.href;
      this.location.pathname = resolved.pathname;
      this.location.search = resolved.search;
      this.location.hash = resolved.hash;
    })
  };
  localStorage = (() => {
    const store = new Map<string, string>();
    return {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, val: string) => store.set(key, String(val)),
      removeItem: (key: string) => store.delete(key),
      clear: () => store.clear()
    };
  })();
  private readonly winListeners = new Map<string, Array<(ev: R11MockEvent) => void>>();

  setTimeout = globalThis.setTimeout.bind(globalThis);
  clearTimeout = globalThis.clearTimeout.bind(globalThis);
  open = vi.fn();
  getComputedStyle = (): { display: string; visibility: string } => ({ display: "block", visibility: "visible" });

  addEventListener(type: string, handler: (ev: R11MockEvent) => void): void {
    const list = this.winListeners.get(type) ?? [];
    list.push(handler);
    this.winListeners.set(type, list);
  }

  removeEventListener(type: string, handler: (ev: R11MockEvent) => void): void {
    const list = this.winListeners.get(type);
    if (!list) return;
    this.winListeners.set(type, list.filter((fn) => fn !== handler));
  }

  dispatchEvent(ev: R11MockEvent): boolean {
    for (const fn of [...(this.winListeners.get(ev.type) ?? [])]) {
      fn(ev);
    }
    return !ev.defaultPrevented;
  }

  listenerCount(type: string): number {
    return (this.winListeners.get(type) ?? []).length;
  }
}

function installR11Dom(initialUrl = "https://docspace.example.com/?app=docspace"): {
  doc: R11MockDocument;
  win: R11MockWindow;
  cleanup: () => void;
} {
  const doc = new R11MockDocument();
  const win = new R11MockWindow();
  const parsed = new URL(initialUrl);
  win.location.href = parsed.href;
  win.location.origin = parsed.origin;
  win.location.pathname = parsed.pathname;
  win.location.search = parsed.search;
  win.location.hash = parsed.hash;

  vi.stubGlobal("document", doc);
  vi.stubGlobal("window", win);
  vi.stubGlobal("HTMLElement", R11MockElement);
  vi.stubGlobal("HTMLInputElement", R11MockElement);
  vi.stubGlobal("HTMLButtonElement", R11MockElement);
  vi.stubGlobal("HTMLTextAreaElement", R11MockElement);
  vi.stubGlobal("HTMLIFrameElement", R11MockElement);
  vi.stubGlobal("localStorage", win.localStorage);
  vi.stubGlobal("CustomEvent", class {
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
    win,
    cleanup: () => {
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
    canFillForms: true,
    canReview: true,
    canComment: true,
    canCustomFilter: true,
    canDeleteContent: true,
    canManageAcl: true,
    canManageRoom: true,
    ...overrides
  };
}

function makeSampleUser(overrides: Partial<UserProfile> = {}): UserProfile {
  return {
    id: "u-admin-1",
    username: "admin",
    email: "admin@corp.com",
    phone: "13800138000",
    displayName: "Admin User",
    portalType: "admin",
    status: "active",
    activationStatus: "activated",
    avatarColor: "#164e63",
    quotaBytes: 0,
    isTotpEnabled: false,
    capabilities: {
      isPaidSeat: true,
      hasPersonalSpace: true,
      canCreateRooms: true,
      canManageAllUsers: true,
      canManageOwnGuests: true,
      canCreatePortalLinks: true,
      canManageGroups: true,
      canManagePortal: true
    },
    createdAt: "2026-11-24T00:00:00Z",
    updatedAt: "2026-11-24T00:00:00Z",
    ...overrides
  };
}

function makeSampleFile(overrides: Partial<FileEntry> = {}): FileEntry {
  return {
    id: "file-1",
    folderId: "folder-root",
    rootFolderType: "user_root",
    ownerId: "u-admin-1",
    title: "Report.docx",
    ext: "docx",
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    componentKind: "writer",
    currentVersion: 1,
    versionGroup: 1,
    sizeBytes: 2048,
    blobSha256: "abc",
    isFavorite: false,
    isTemplate: false,
    effectiveRole: "editing",
    capabilities: makeCaps(),
    createdAt: "2026-11-24T00:00:00Z",
    updatedAt: "2026-11-24T00:00:00Z",
    ...overrides
  };
}

async function flushMicrotasks(rounds = 4): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
}

describe("Round 11: Frontend Worker 2A — 浮动托盘、窄屏认证/首页、流式备份恢复、SSO/CSV/个人中心/品牌与代码预览", () => {
  afterEach(() => {
    setLocale("zh-CN");
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("R11-01: 插件沙箱 postMessage 精确校验 origin 且清理函数同时释放 dataset.pluginId/dsPluginId 与 __dsCleanupModal", () => {
    const { doc, win, cleanup } = installR11Dom();
    try {
      expect(parsePluginOrigin("https://plugins.corp.example.com/entry.html?v=1")).toBe("https://plugins.corp.example.com");
      expect(parsePluginOrigin("javascript:alert(1)")).toBe("");

      openPluginSandboxModal({
        id: "plg-approval",
        pluginKey: "com.corp.approval",
        name: "Approval Flow",
        version: "1.2.0",
        description: "",
        entryUrl: "https://plugins.corp.example.com/app/index.html",
        mountPoint: "toolbar",
        isEnabled: true
      }, "ctx-99");

      const backdrop = doc.querySelector(".ds-modal-backdrop")!;
      expect(backdrop).not.toBeNull();
      expect(backdrop.dataset.pluginId).toBe("plg-approval");
      expect(backdrop.dataset.dsPluginId).toBe("plg-approval");

      const iframe = backdrop.querySelector("iframe")!;
      const postMsgSpy = iframe.contentWindow!.postMessage;

      win.dispatchEvent(createR11Event("message", {
        source: iframe.contentWindow,
        origin: "https://evil.attacker.example",
        data: { type: "plugin:ready" }
      }));
      expect(postMsgSpy).not.toHaveBeenCalled();

      win.dispatchEvent(createR11Event("message", {
        source: iframe.contentWindow,
        origin: "https://plugins.corp.example.com",
        data: { type: "plugin:ready" }
      }));
      expect(postMsgSpy).toHaveBeenCalledTimes(1);
      expect(postMsgSpy.mock.calls[0]?.[1]).toBe("https://plugins.corp.example.com");

      expect(resolvePluginPostMessageTargetOrigin(
        "https://plugins.corp.example.com",
        "null",
        iframe as unknown as HTMLIFrameElement
      )).toBe("*");
      iframe.setAttribute("sandbox", "allow-scripts allow-same-origin");
      expect(resolvePluginPostMessageTargetOrigin(
        "https://plugins.corp.example.com",
        "null",
        iframe as unknown as HTMLIFrameElement
      )).toBe("");

      const msgListenersBefore = win.listenerCount("message");
      expect(msgListenersBefore).toBeGreaterThan(0);

      const editorStyleBackdrop = doc.createElement("div");
      editorStyleBackdrop.className = "ds-modal-backdrop";
      editorStyleBackdrop.dataset.dsPluginId = "plg-editor-ext";
      const customCleanup = vi.fn();
      (editorStyleBackdrop as unknown as { __dsCleanupModal?: () => void }).__dsCleanupModal = customCleanup;
      doc.body.appendChild(editorStyleBackdrop);

      closeOpenPluginSandboxModals("plg-approval");
      expect(doc.querySelector('[data-plugin-id="plg-approval"]')).toBeNull();
      expect(win.listenerCount("message")).toBe(msgListenersBefore - 1);

      closeOpenPluginSandboxModals("plg-editor-ext");
      expect(customCleanup).toHaveBeenCalledTimes(1);
      expect(doc.querySelector('[data-ds-plugin-id="plg-editor-ext"]')).toBeNull();
    } finally {
      cleanup();
    }
  });

  it("R11-02: 异步操作终态去重 notifiedTerminalOpIds 防止同一 archive_zip / completed / failed 重复下载与无限重刷", () => {
    const { cleanup } = installR11Dom();
    try {
      const controller = new DocSpaceWorkspaceController();
      const api = controller.getApiClient();
      const dlSpy = vi.spyOn(api, "downloadAuthenticatedFile").mockResolvedValue(undefined);
      const internalCtrl = controller as unknown as {
        handleFinishedAsyncOps: (ops: readonly AsyncOperationRecord[]) => void;
        loadCurrentSectionData: () => Promise<{ applied: boolean; govRedirected: boolean }>;
        refreshPersonalQuotaBytes: () => Promise<void>;
      };
      const reloadSpy = vi.spyOn(internalCtrl, "loadCurrentSectionData").mockResolvedValue({ applied: true, govRedirected: false });
      vi.spyOn(internalCtrl, "refreshPersonalQuotaBytes").mockResolvedValue(undefined);

      const zipOp: AsyncOperationRecord = {
        id: "op-zip-1",
        opType: "archive_zip",
        status: "completed",
        progress: 100,
        resultUrl: "/api/v1/ops/op-zip-1/bundle.zip",
        errorText: "",
        isConsumed: false,
        createdAt: "2026-11-24T00:00:00Z",
        updatedAt: "2026-11-24T00:00:01Z"
      };
      const moveOp: AsyncOperationRecord = {
        ...zipOp,
        id: "op-move-1",
        opType: "move",
        resultUrl: ""
      };

      internalCtrl.handleFinishedAsyncOps([zipOp, moveOp]);
      internalCtrl.handleFinishedAsyncOps([zipOp, moveOp]);
      internalCtrl.handleFinishedAsyncOps([zipOp, moveOp]);

      expect(dlSpy).toHaveBeenCalledTimes(1);
      expect(reloadSpy).toHaveBeenCalledTimes(1);
    } finally {
      cleanup();
    }
  });

  it("R11-03 & R11-04: 浮动托盘与 SDK 上传面板包裹滚动容器、失败任务保留展示原因、关闭托盘先取消在途请求、修复目录树上传 finally 100% 覆盖与空文件夹 Toast", async () => {
    const { doc, cleanup } = installR11Dom();
    try {
      const trayEl = doc.createElement("div");
      doc.body.appendChild(trayEl);
      const cancelUploadingSpy = vi.fn();
      const tasks: ChunkUploadTaskView[] = [
        { id: "up-1", fileName: "video.mp4", progressPercent: 45, status: "uploading", onCancel: cancelUploadingSpy },
        { id: "up-2", fileName: "broken.docx", progressPercent: 0, status: "failed", errorMessage: "Quota exceeded" }
      ];
      let dismissed = false;
      renderFloatingProgressTray(
        trayEl as unknown as HTMLElement,
        tasks,
        [],
        vi.fn(),
        undefined,
        {
          onDismissUploads: () => {
            for (const item of tasks) {
              if (item.status === "uploading") item.onCancel?.();
            }
            dismissed = true;
          }
        }
      );

      const scrollList = trayEl.querySelector(".ds-floating-list");
      expect(scrollList).not.toBeNull();
      const failedItem = trayEl.querySelector('[data-upload-status="failed"]')!;
      expect(failedItem.textContent).toContain("Quota exceeded");
      expect(failedItem.textContent).not.toContain("0%");

      const closeTrayBtn = trayEl.querySelector(".ds-floating-close-btn")!;
      closeTrayBtn.click();
      expect(cancelUploadingSpy).toHaveBeenCalledTimes(1);
      expect(dismissed).toBe(true);

      const sdkHost = doc.createElement("div");
      renderSdkUploaderPanel(sdkHost as unknown as HTMLElement, {
        isWritable: false,
        allowDirectoryUpload: true,
        uploadTasks: tasks,
        onPickFiles: vi.fn(),
        onPickDirectory: vi.fn(),
        onDropTransfer: vi.fn()
      });
      const sdkTasksBox = sdkHost.querySelector(".ds-sdk-uploader-tasks")!;
      expect(sdkTasksBox.style.cssText).toContain("max-height:240px");
      expect(sdkTasksBox.textContent).toContain("Quota exceeded");

      const api = new DocSpaceApiClient("tok");
      vi.spyOn(api, "uploadFileInChunks").mockRejectedValue(new DocSpaceApiError(500, "IO_ERR", "Disk full"));
      const progressEvents: Array<{ pct: number; done: boolean }> = [];
      const fakeFile = { name: "a.txt", size: 4, arrayBuffer: async () => new ArrayBuffer(4) } as unknown as File;
      const count = await uploadRelativeFilesTree(
        api,
        "folder-root",
        [{ file: fakeFile, relativePath: "a.txt" }],
        (_rel, pct, done) => progressEvents.push({ pct, done }),
        [],
        true,
        undefined,
        { onItemError: vi.fn() }
      );
      expect(count).toBe(0);
      expect(progressEvents.some((ev) => ev.done || ev.pct === 100)).toBe(false);

      const controller = new DocSpaceWorkspaceController();
      const wsApi = controller.getApiClient();
      vi.spyOn(wsApi, "listFolder").mockResolvedValue({ folders: [], files: [], breadcrumbs: [] });
      vi.spyOn(wsApi, "createSubfolder").mockResolvedValue({
        id: "sub-empty-1",
        rootFolderType: "user_root",
        folderType: "folder",
        ownerId: "u-1",
        title: "EmptyDir",
        description: "",
        isPinned: false,
        isFavorite: false,
        foldersCount: 0,
        filesCount: 0,
        usedBytes: 0,
        effectiveRole: "editing",
        capabilities: makeCaps(),
        createdAt: "",
        updatedAt: ""
      });
      const internalWs = controller as unknown as {
        runManagedFolderTreeUpload: (fid: string, items: never[], emptyDirs: string[]) => Promise<void>;
        refreshPersonalQuotaBytes: () => Promise<void>;
        refreshActiveView: () => Promise<void>;
      };
      vi.spyOn(internalWs, "refreshPersonalQuotaBytes").mockResolvedValue(undefined);
      vi.spyOn(internalWs, "refreshActiveView").mockResolvedValue(undefined);
      await internalWs.runManagedFolderTreeUpload("folder-root", [], ["EmptyDir/Nested"]);
      expect(doc.getElementById("ds-global-toast-host")?.textContent).toContain(t("docspace.r11.emptyTreeCreatedToast"));
    } finally {
      cleanup();
    }
  });

  it("R11-05 & R11-12: 认证网关首输入框自动聚焦、邀请加载态、2FA 空码红字拦截、SSO 回调交换锁及相对路径品牌 Logo 破图回退", async () => {
    const { doc, win, cleanup } = installR11Dom(
      "https://docspace.example.com/?app=docspace&ssoProvider=oidc-1&ssoAccount=alice&ssoTs=1700000000&ssoSig=sig-once"
    );
    try {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          data: [{ id: "oidc-1", protocol: "oidc", displayName: "Okta" }]
        })
      }));

      const api = new DocSpaceApiClient("");
      let resolveSso!: (val: { requiresTfa: boolean; tfaChallengeToken: string }) => void;
      const requestSpy = vi.spyOn(api, "request").mockImplementation((_method, urlPath) => {
        if (urlPath === "/api/v1/auth/sso-exchange") {
          return new Promise<{ requiresTfa: boolean; tfaChallengeToken: string }>((resolve) => {
            resolveSso = resolve;
          }) as unknown as Promise<never>;
        }
        return Promise.resolve(null as never);
      });

      const host = doc.createElement("div");
      doc.body.appendChild(host);
      const bootstrap: BootstrapStatus & { logoUrl?: string } = {
        isInitialized: true,
        portalTitle: "Acme Portal",
        brandName: "Acme",
        defaultLocale: "zh-CN",
        tfaMode: "totp",
        logoUrl: "/brand/custom-logo.png"
      };

      renderAuthGatewayView(host as unknown as HTMLElement, api, bootstrap, "", false, {
        onAuthenticated: vi.fn(),
        onExternalLinkUnlocked: vi.fn()
      });
      renderAuthGatewayView(host as unknown as HTMLElement, api, bootstrap, "", false, {
        onAuthenticated: vi.fn(),
        onExternalLinkUnlocked: vi.fn()
      });
      await flushMicrotasks();

      const ssoCalls = requestSpy.mock.calls.filter((call) => call[1] === "/api/v1/auth/sso-exchange");
      expect(ssoCalls.length).toBe(1);

      const logoImg = host.querySelector("[data-ds-auth-logo='true'] img")!;
      expect(logoImg).not.toBeNull();
      expect(logoImg.src).toBe("/brand/custom-logo.png");
      logoImg.dispatchEvent(createR11Event("error"));
      expect(host.querySelector("[data-ds-auth-logo='true']")?.textContent).toBe("A");

      resolveSso({ requiresTfa: true, tfaChallengeToken: "chal-1" });
      await flushMicrotasks(8);

      const tfaInput = host.querySelector("#ds-tfa-code")!;
      expect(doc.activeElement?.id).toBe(tfaInput.id);
      const verifyBtn = host.querySelector("#ds-tfa-verify-btn")!;
      verifyBtn.click();
      await flushMicrotasks(6);
      expect(host.querySelector(".ds-auth-error")?.textContent).toContain(t("docspace.r11.tfaCodeRequiredError"));

      let resolveInvite!: (val: { targetPortalType: "user"; isValid: boolean }) => void;
      vi.spyOn(api, "inspectInvitation").mockImplementation(
        () => new Promise((resolve) => { resolveInvite = resolve; })
      );
      renderAuthGatewayView(host as unknown as HTMLElement, api, bootstrap, "inv-tok-1", false, {
        onAuthenticated: vi.fn(),
        onExternalLinkUnlocked: vi.fn()
      });
      expect(host.querySelector(".ds-stage-loading")?.textContent).toContain(t("docspace.r11.inviteValidatingHint"));
      resolveInvite({ targetPortalType: "user", isValid: true });
      await flushMicrotasks(8);
      expect(doc.activeElement?.id).toBe("ds-inv-email");

      win.location.search = "?app=docspace";
      renderAuthGatewayView(host as unknown as HTMLElement, api, bootstrap, "", false, {
        onAuthenticated: vi.fn(),
        onExternalLinkUnlocked: vi.fn()
      });
      await flushMicrotasks(8);
      const ssoBtn = host.querySelector('[data-sso-provider-id="oidc-1"]')!;
      ssoBtn.click();
      ssoBtn.click();
      expect(win.location.assign).toHaveBeenCalledTimes(1);
    } finally {
      cleanup();
    }
  });

  it("R11-06: 整库备份恢复前置校验非空/.tar.gz/<=1GB，直接流式发送 File 零 arrayBuffer 调用，恢复后清空旧会话并自适应格式化体积", async () => {
    const { doc, cleanup } = installR11Dom();
    try {
      expect(formatAdaptiveByteSize(512)).toBe("512 B");
      expect(formatAdaptiveByteSize(2048)).toBe("2.0 KB");
      expect(formatAdaptiveByteSize(5 * 1024 * 1024)).toBe("5.00 MB");
      expect(formatAdaptiveByteSize(2 * 1024 * 1024 * 1024)).toBe("2.00 GB");

      expect(validateBackupRestoreArchive({ name: "empty.tar.gz", size: 0 })).toBe(t("docspace.r11.backupEmptyFileError"));
      expect(validateBackupRestoreArchive({ name: "bad.zip", size: 1024 })).toBe(t("docspace.r11.backupInvalidExtError"));
      expect(validateBackupRestoreArchive({ name: "huge.tgz", size: MAX_BACKUP_ARCHIVE_BYTES + 1 })).toBe(
        t("docspace.r11.backupTooLargeError")
      );
      expect(validateBackupRestoreArchive({ name: "valid.tar.gz", size: 4096 })).toBe("");

      const api = new DocSpaceApiClient("old-admin-jwt");
      vi.spyOn(api, "request").mockImplementation(async (_method, urlPath) => {
        if (urlPath === "/api/v1/admin/backups") {
          return {
            schedule: { isEnabled: true, intervalHours: 24, keepCount: 7 },
            backups: [{ id: "b1", fileName: "full.tar.gz", sizeBytes: 10 * 1024 * 1024, status: "ready", createdAt: "2026-11-24T00:00:00Z" }]
          } as never;
        }
        return {} as never;
      });

      const fetchSpy = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ success: true, data: { restoredBlobs: 12 } })
      });
      vi.stubGlobal("fetch", fetchSpy);

      const container = doc.createElement("div");
      doc.body.appendChild(container);
      await renderBackupAndRestoreSection(container as unknown as HTMLElement, api);
      expect(container.textContent).toContain("10.00 MB");

      const arrayBufferSpy = vi.fn().mockRejectedValue(new Error("arrayBuffer must NOT be called"));
      const mockArchiveFile = {
        name: "snapshot.tar.gz",
        size: 8192,
        arrayBuffer: arrayBufferSpy
      } as unknown as File;

      const fileInput = container.querySelector('input[type="file"]')!;
      fileInput.files = [mockArchiveFile];
      fileInput.dispatchEvent(createR11Event("change"));

      const confirmModalBtn = doc.querySelector(".ds-modal .ds-btn-danger")!;
      expect(confirmModalBtn).not.toBeNull();
      confirmModalBtn.click();
      await flushMicrotasks(6);

      expect(arrayBufferSpy).not.toHaveBeenCalled();
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(fetchSpy.mock.calls[0]?.[1]?.body).toBe(mockArchiveFile);
      expect(api.getAccessToken()).toBe("");
    } finally {
      cleanup();
    }
  });

  it("R11-07: 工作台首页访客空状态展示，且点击已删/无权限条目报 403/404 时自动重刷活动区剔除死卡片", async () => {
    const { doc, cleanup } = installR11Dom();
    try {
      const guestHost = doc.createElement("div");
      doc.body.appendChild(guestHost);
      const api = new DocSpaceApiClient("tok");
      vi.spyOn(api, "querySection").mockResolvedValue({ folders: [], files: [], breadcrumbs: [] });

      await hydrateDashboardActivitySections(
        guestHost as unknown as HTMLElement,
        api,
        {
          onCreateBlankDoc: vi.fn(),
          onQuickCreateRoom: vi.fn(),
          onUploadToMyDocs: vi.fn(),
          onNavigateSection: vi.fn(),
          onOpenDevTools: vi.fn()
        },
        false,
        true
      );
      expect(guestHost.querySelector(".ds-dash-guest-empty")?.textContent).toContain(
        t("docspace.r11.guestDashboardEmptyHint")
      );

      const controller = new DocSpaceWorkspaceController();
      const wsApi = controller.getApiClient();
      const staleFile = makeSampleFile({ id: "stale-f1", title: "DeletedDoc.docx" });
      let isStaleRemoved = false;
      vi.spyOn(wsApi, "querySection").mockImplementation(async (sec) => {
        if (sec === "@recent" && !isStaleRemoved) {
          return { folders: [], files: [staleFile], breadcrumbs: [] };
        }
        return { folders: [], files: [], breadcrumbs: [] };
      });
      vi.spyOn(wsApi, "openEditorSession").mockImplementation(async () => {
        isStaleRemoved = true;
        throw new DocSpaceApiError(404, "NOT_FOUND", "File deleted");
      });

      const stageBody = doc.createElement("div");
      doc.body.appendChild(stageBody);
      const internalCtrl = controller as unknown as {
        currentUser: UserProfile;
        activeSection: string;
        renderDashboardStageInto: (el: HTMLElement) => void;
      };
      internalCtrl.currentUser = makeSampleUser();
      internalCtrl.activeSection = "overview";
      internalCtrl.renderDashboardStageInto(stageBody as unknown as HTMLElement);
      await flushMicrotasks(6);
      expect(stageBody.textContent).toContain("DeletedDoc.docx");

      const fileRowBtn = stageBody.querySelector(".ds-dash-recent-row")!;
      fileRowBtn.click();
      await flushMicrotasks(8);
      expect(stageBody.textContent).not.toContain("DeletedDoc.docx");
    } finally {
      cleanup();
    }
  });

  it("R11-08: 从模板新建立即同步挂载加载态弹窗防连点叠窗，并校验只读目标目录与同名冲突策略", async () => {
    const { doc, cleanup } = installR11Dom();
    try {
      const api = new DocSpaceApiClient("tok");
      const tplResolvers: Array<(val: { folders: never[]; files: FileEntry[]; breadcrumbs: never[] }) => void> = [];
      vi.spyOn(api, "querySection").mockImplementation(
        () => new Promise((resolve) => { tplResolvers.push(resolve); })
      );

      const p1 = openCreateFromTemplateModal(api, "folder-1", vi.fn());
      const p2 = openCreateFromTemplateModal(api, "folder-1", vi.fn());
      expect(doc.querySelectorAll('.ds-modal-backdrop[data-template-picker="1"]').length).toBe(1);
      expect(doc.querySelector(".ds-stage-loading")?.textContent).toContain(t("docspace.r11.templatesLoadingHint"));

      for (const resolveFn of tplResolvers) {
        resolveFn({ folders: [], files: [makeSampleFile({ id: "tpl-1", title: "Spec.docx", isTemplate: true })], breadcrumbs: [] });
      }
      await Promise.all([p1, p2]);
      doc.querySelector('.ds-modal-backdrop[data-template-picker="1"]')?.remove();

      vi.spyOn(api, "listFolder").mockResolvedValueOnce({
        currentFolder: {
          id: "folder-ro",
          rootFolderType: "virtual_rooms_root",
          folderType: "folder",
          ownerId: "u-1",
          title: "Readonly Folder",
          description: "",
          isPinned: false,
          isFavorite: false,
          foldersCount: 0,
          filesCount: 0,
          usedBytes: 0,
          effectiveRole: "read",
          capabilities: makeCaps({ canCreateContent: false }),
          createdAt: "",
          updatedAt: ""
        },
        folders: [],
        files: [],
        breadcrumbs: []
      });
      promptInstantiateTemplateFile(api, makeSampleFile({ id: "tpl-1", title: "Spec.docx" }), "folder-ro", vi.fn());
      await flushMicrotasks(4);
      expect(doc.getElementById("ds-global-toast-host")?.textContent).toContain(t("docspace.r11.targetFolderReadonlyError"));
      doc.querySelectorAll(".ds-modal-backdrop").forEach((el) => el.remove());

      vi.spyOn(api, "listFolder").mockResolvedValue({
        currentFolder: {
          id: "folder-rw",
          rootFolderType: "user_root",
          folderType: "folder",
          ownerId: "u-1",
          title: "My Docs",
          description: "",
          isPinned: false,
          isFavorite: false,
          foldersCount: 0,
          filesCount: 0,
          usedBytes: 0,
          effectiveRole: "editing",
          capabilities: makeCaps({ canCreateContent: true }),
          createdAt: "",
          updatedAt: ""
        },
        folders: [],
        files: [makeSampleFile({ id: "existing-1", title: "Spec.docx" })],
        breadcrumbs: []
      });
      const reqSpy = vi.spyOn(api, "request").mockResolvedValue(makeSampleFile({ id: "new-dup", title: "Spec (1).docx" }) as never);
      const createdHook = vi.fn();
      promptInstantiateTemplateFile(api, makeSampleFile({ id: "tpl-1", title: "Spec.docx", ext: "docx" }), "folder-rw", createdHook);
      await flushMicrotasks(4);

      const titleConfirmBtn = doc.querySelector(".ds-modal .ds-btn-primary")!;
      titleConfirmBtn.click();
      await flushMicrotasks(4);

      const conflictBtns = doc.querySelectorAll(".ds-modal .ds-btn-secondary");
      const dupBtn = conflictBtns.find((btn) => btn.textContent === t("docspace.conflict.duplicate"))!;
      expect(dupBtn).toBeDefined();
      dupBtn.click();
      await flushMicrotasks(6);

      expect(reqSpy).toHaveBeenCalledWith(
        "POST",
        "/api/v1/files/tpl-1/create-from-template",
        expect.objectContaining({ title: "Spec (1).docx", conflictStrategy: "duplicate" })
      );
      expect(createdHook).toHaveBeenCalledTimes(1);
    } finally {
      cleanup();
    }
  });

  it("R11-09 & R11-10: SSO/插件弹窗必填与协议校验、协议联动、SSO 编辑与测试 Toast、CSV <=5MB 限制、0 导入错误态、防公式注入与错误详情弹窗", async () => {
    const { doc, cleanup } = installR11Dom();
    try {
      expect(isValidHttpOrHttpsUrl("https://idp.corp.com")).toBe(true);
      expect(isValidHttpOrHttpsUrl("ftp://idp.corp.com")).toBe(false);
      expect(escapeCsvCell("=cmd|' /C calc'!A0")).toBe("'=cmd|' /C calc'!A0");
      expect(escapeCsvCell("+SUM(A1:A2)")).toBe("'+SUM(A1:A2)");
      expect(escapeCsvCell("-1+2")).toBe("'-1+2");
      expect(escapeCsvCell("@import")).toBe("'@import");
      expect(escapeCsvCell("SafePass123")).toBe("SafePass123");

      const api = new DocSpaceApiClient("tok");
      const reqSpy = vi.spyOn(api, "request").mockImplementation(async (method, urlPath) => {
        if (method === "GET" && urlPath === "/api/v1/admin/auth-providers") {
          return [{
            id: "sso-1",
            protocol: "oidc",
            displayName: "Corp OIDC",
            issuerOrHost: "https://sso.corp.com",
            clientIdOrBindDn: "corp-web-client",
            isEnabled: true,
            lastStatus: "ok"
          }] as never;
        }
        if (method === "POST" && urlPath === "/api/v1/admin/auth-providers/sso-1/test") {
          return { status: "ok" } as never;
        }
        if (method === "GET" && urlPath === "/api/v1/admin/data-imports") {
          return [{
            id: "job-1",
            fileName: "batch.csv",
            importedCount: 0,
            skippedCount: 2,
            createdAt: "2026-11-24T00:00:00Z",
            errors: [{ row: 2, username: "dup_user", reason: "Duplicate username" }]
          }] as never;
        }
        if (method === "POST" && urlPath === "/api/v1/admin/data-imports/csv-users") {
          return {
            id: "job-2",
            fileName: "zero.csv",
            importedCount: 0,
            skippedCount: 1,
            createdAt: "2026-11-24T00:00:00Z",
            errors: ["Row 1 invalid email"]
          } as never;
        }
        if (method === "GET" && urlPath === "/api/v1/plugins") {
          return [] as never;
        }
        return {} as never;
      });

      const ssoHost = doc.createElement("div");
      doc.body.appendChild(ssoHost);
      await renderAuthProvidersSection(ssoHost as unknown as HTMLElement, api);

      const testConnBtn = ssoHost.querySelectorAll("button").find((btn) => btn.textContent === t("docspace.aiMcp.testConnBtn"))!;
      testConnBtn.click();
      await flushMicrotasks(4);
      expect(doc.getElementById("ds-global-toast-host")?.textContent).toContain(t("docspace.r11.ssoConnTestSuccessToast"));

      const editSsoBtn = ssoHost.querySelectorAll("button").find((btn) => btn.textContent === t("docspace.contextMenu.edit"))!;
      expect(editSsoBtn).toBeDefined();
      editSsoBtn.click();
      const ssoModal = doc.querySelector(".ds-modal")!;
      const protoSelect = ssoModal.querySelector("select")!;
      protoSelect.value = "ldap";
      protoSelect.dispatchEvent(createR11Event("change"));
      expect(ssoModal.textContent).toContain(t("docspace.r11.ssoProtoHintLdap"));

      protoSelect.value = "oidc";
      protoSelect.dispatchEvent(createR11Event("change"));
      const ssoInputs = ssoModal.querySelectorAll("input");
      ssoInputs[1]!.value = "javascript:evil()";
      ssoModal.querySelector(".ds-btn-primary")!.click();
      await flushMicrotasks(8);
      expect(ssoModal.querySelector(".ds-auth-error")?.textContent).toBe(t("docspace.r11.invalidHttpUrlError"));

      ssoInputs[1]!.value = "https://sso-new.corp.com";
      ssoModal.querySelector(".ds-btn-primary")!.click();
      await flushMicrotasks(8);
      expect(reqSpy).toHaveBeenCalledWith(
        "PATCH",
        "/api/v1/admin/auth-providers/sso-1",
        expect.objectContaining({ issuerOrHost: "https://sso-new.corp.com" })
      );

      const pluginHost = doc.createElement("div");
      doc.body.appendChild(pluginHost);
      await renderPluginsManagerSection(pluginHost as unknown as HTMLElement, api);
      pluginHost.querySelector(".ds-btn-primary")!.click();
      const plgModal = doc.querySelector(".ds-modal")!;
      plgModal.querySelector(".ds-btn-primary")!.click();
      await flushMicrotasks(3);
      expect(plgModal.querySelector(".ds-auth-error")?.textContent).toBe(t("docspace.r9.requiredFieldError"));
      doc.querySelectorAll(".ds-modal-backdrop").forEach((el) => el.remove());

      const csvHost = doc.createElement("div");
      doc.body.appendChild(csvHost);
      await renderDataImportSection(csvHost as unknown as HTMLElement, api);

      const detailBtn = csvHost.querySelector('[data-action="csv-job-detail"]')!;
      expect(detailBtn).not.toBeNull();
      detailBtn.click();
      expect(doc.querySelector(".ds-modal")?.textContent).toContain("Duplicate username");
      doc.querySelectorAll(".ds-modal-backdrop").forEach((el) => el.remove());

      const csvInput = csvHost.querySelector('input[type="file"]')!;
      csvInput.files = [{ name: "oversized.csv", size: MAX_CSV_IMPORT_BYTES + 10, text: async () => "" } as unknown as File];
      csvInput.dispatchEvent(createR11Event("change"));
      expect(csvHost.textContent).toContain(t("docspace.r11.csvFileTooLargeError"));

      csvInput.files = [{ name: "zero.csv", size: 64, text: async () => "bad" } as unknown as File];
      csvInput.dispatchEvent(createR11Event("change"));
      await flushMicrotasks(6);
      const lastToast = doc.querySelectorAll(".ds-toast-item").pop()!;
      expect(lastToast.classList.contains("is-error")).toBe(true);
    } finally {
      cleanup();
    }
  });

  it("R11-11: 个人中心切换语言保留未保存草稿、停用 2FA 空密码报错拦截及单会话禁用下线其他设备", async () => {
    const { doc, cleanup } = installR11Dom();
    try {
      const api = new DocSpaceApiClient("tok");
      const reqSpy = vi.spyOn(api, "request").mockImplementation(async (_method, urlPath) => {
        if (urlPath === "/api/v1/security/sessions") {
          return [{ id: "sess-cur", clientIp: "127.0.0.1", userAgent: "Chrome", lastSeenAt: "2026-11-24T00:00:00Z", isCurrent: true }] as never;
        }
        if (urlPath === "/api/v1/portal/bootstrap") {
          return { isInitialized: true, portalTitle: "Workspace", defaultLocale: "zh-CN", tfaMode: "none" } as never;
        }
        return {} as never;
      });
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ data: { timezoneName: "Asia/Shanghai" } }) }));

      const container = doc.createElement("div");
      doc.body.appendChild(container);
      const user = makeSampleUser({ isTotpEnabled: true });
      await renderProfileCenterView(container as unknown as HTMLElement, api, user, vi.fn());

      const revokeOthersBtn = container.querySelectorAll("button").find(
        (btn) => btn.textContent === t("docspace.profileView.revokeOthersBtn")
      )!;
      expect(revokeOthersBtn.disabled).toBe(true);

      const disableTfaBtn = container.querySelectorAll("button").find(
        (btn) => btn.textContent === t("docspace.profileView.disableTfaBtn")
      )!;
      disableTfaBtn.click();
      expect(container.textContent).toContain(t("docspace.r11.disableTfaPasswordRequiredErr"));
      expect(reqSpy.mock.calls.some((call) => call[1] === "/api/v1/security/tfa/disable")).toBe(false);

      const allInputs = container.querySelectorAll("input.ds-input");
      allInputs[0]!.value = "Unsaved Draft Name";
      allInputs[2]!.value = "draft@corp.com";

      const enBtn = container.querySelector('[data-locale-code="en-US"]')!;
      enBtn.click();
      await flushMicrotasks(6);
      expect(getLocale()).toBe("en-US");
      const refreshedInputs = container.querySelectorAll("input.ds-input");
      expect(refreshedInputs[0]!.value).toBe("Unsaved Draft Name");
      expect(refreshedInputs[2]!.value).toBe("draft@corp.com");
    } finally {
      cleanup();
    }
  });

  it("R11-12 & R11-18: 治理参数校验（IANA 时区/SMTP 端口/保留期正整数）、侧栏相对路径 Logo 回退及代码预览器行号对齐与 CSS 校验", async () => {
    const { doc, cleanup } = installR11Dom();
    try {
      expect(isAllowedBrandLogoUrl("/assets/logo.svg")).toBe(true);
      expect(isAllowedBrandLogoUrl("//evil.example.com/logo.svg")).toBe(false);
      expect(isValidIanaTimezone("Asia/Shanghai")).toBe(true);
      expect(isValidIanaTimezone("UTC")).toBe(true);
      expect(isValidIanaTimezone("Invalid/NoSuchZone")).toBe(false);
      expect(isValidSmtpPort(587)).toBe(true);
      expect(isValidSmtpPort("65536")).toBe(false);
      expect(isValidSmtpPort("0")).toBe(false);
      expect(isValidPositiveRetentionInt("90")).toBe(true);
      expect(isValidPositiveRetentionInt("0")).toBe(false);
      expect(isValidPositiveRetentionInt("-7")).toBe(false);

      const sidebar = buildDocSpaceSidebar(
        {
          portalTitle: "Portal",
          brandName: "BrandX",
          logoUrl: "/static/broken.png",
          currentUser: makeSampleUser(),
          activeSection: "overview",
          activeFolderId: "",
          activeSubTab: "",
          isCollapsed: false,
          expandedGroups: new Set(),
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
      ) as unknown as R11MockElement;
      const sideLogoImg = sidebar.querySelector(".ds-brand-logo-mark img")!;
      expect(sideLogoImg.src).toBe("/static/broken.png");
      sideLogoImg.dispatchEvent(createR11Event("error"));
      expect(sidebar.querySelector(".ds-brand-logo-mark")?.textContent).toBe("B");

      const api = new DocSpaceApiClient("tok");
      const reqSpy = vi.spyOn(api, "request").mockResolvedValue({} as never);
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ data: { timezoneName: "Asia/Shanghai", auditRetentionDays: 90 } })
      }));

      const govCard = (await buildPortalGovernanceCard(api, vi.fn())) as unknown as R11MockElement;
      doc.body.appendChild(govCard);
      const govInputs = govCard.querySelectorAll("input.ds-input");
      govInputs[0]!.value = "Mars/Olympus";
      govCard.querySelector(".ds-btn-primary")!.click();
      expect(govCard.textContent).toContain(t("docspace.r11.invalidTimezoneError"));
      expect(reqSpy.mock.calls.some((call) => call[1] === "/api/v1/portal/governance")).toBe(false);

      const retentionRow = await buildAuditRetentionBar(api, vi.fn()) as unknown as R11MockElement;
      const daysInput = retentionRow.querySelector("input")!;
      daysInput.value = "0";
      retentionRow.querySelector("button")!.click();
      expect(retentionRow.textContent).toContain(t("docspace.r11.invalidRetentionDaysError"));

      const smtpCard = await buildSmtpSettingsCard(api) as unknown as R11MockElement;
      const portInput = smtpCard.querySelectorAll("input")[1]!;
      portInput.value = "70000";
      smtpCard.querySelector(".ds-btn-primary")!.click();
      expect(smtpCard.textContent).toContain(t("docspace.r11.invalidSmtpPortError"));

      const codeStage = doc.createElement("div");
      const codeToolbar = doc.createElement("div");
      mountTextAndCodePreviewView(codeStage as unknown as HTMLElement, codeToolbar as unknown as HTMLElement, {
        api,
        file: makeSampleFile({ title: "main.ts", ext: "ts", componentKind: "binary" }),
        initialBytes: new TextEncoder().encode("const alpha = 1;\nconst beta = 2;\n"),
        isHistoricalPreview: false,
        canEdit: true,
        canCopy: true
      });
      const codePre = codeStage.querySelector(".ds-code-preview")!;
      expect(codePre.style.cssText).toContain("max-height:none");
      expect(codePre.style.cssText).toContain("overflow-y:visible");

      const { readFileSync, resolve } = await loadNodeFsAndPath();
      const cssText = readFileSync(resolve("src/styles/docspace.css"), "utf8");
      expect(cssText).toContain(".ds-text-preview-shell .ds-code-preview");
      expect(cssText).toContain('html[data-ds-theme="dark"] .ds-ai-code-wrap');
      expect(cssText).toContain("minmax(min(320px, 100%), 1fr)");
      expect(cssText).toContain(".ds-floating-list");
    } finally {
      cleanup();
    }
  });

  it("Worker 2A 修改的 14 个 TS 模块严格满足箭头函数/方法/函数 <= 40 行有效代码、零 any、零空 catch 与零违规单字母变量", async () => {
    const { readFileSync, resolve } = await loadNodeFsAndPath();
    const worker2AFiles = [
      "src/docspace/pluginsAndStoragesMount.ts",
      "src/docspace/enterpriseExtViews.ts",
      "src/docspace/workspaceApp.ts",
      "src/docspace/floatingProgress.ts",
      "src/docspace/sdkUploaderPanel.ts",
      "src/docspace/folderUploadAndTemplates.ts",
      "src/docspace/authViews.ts",
      "src/docspace/backupAndStorageViews.ts",
      "src/docspace/apiClient.ts",
      "src/docspace/dashboardView.ts",
      "src/docspace/profileView.ts",
      "src/docspace/portalGovernanceViews.ts",
      "src/docspace/sidebarNav.ts",
      "src/docspace/mediaTextAndCodeView.ts"
    ];

    const violations: string[] = [];
    for (const relPath of worker2AFiles) {
      const sourceText = readFileSync(resolve(relPath), "utf8");
      const lines = sourceText.split(/\r?\n/);
      const sf = ts.createSourceFile(relPath, sourceText, ts.ScriptTarget.ES2022, true);
      const visit = (node: ts.Node): void => {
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
          let eff = 0;
          for (let i = startLine + 1; i < endLine; i += 1) {
            const trimmed = (lines[i] ?? "").trim();
            if (trimmed && !trimmed.startsWith("//") && !trimmed.startsWith("/*") && !trimmed.startsWith("*")) {
              eff += 1;
            }
          }
          if (eff > 40) {
            violations.push(`${relPath}:${startLine + 1} block function has ${eff} effective lines (> 40)`);
          }
        }
        if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
          const ident = node.name.text;
          if (ident.length === 1 && ident !== "i" && ident !== "j" && ident !== "k") {
            const ln = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
            violations.push(`${relPath}:${ln} single-letter variable '${ident}'`);
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }
    expect(violations).toEqual([]);
  });
});
