import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../i18n";

vi.mock("../../engines/WppPresentationCanvas", () => ({
  getWppSlideMasterConfig: () => undefined,
  setWppSlideMasterConfig: () => undefined
}));

import { renderAccountsDirectoryPanel } from "../adminAccountsView";
import { openSelectMemberModal, openSingleInputModal } from "../adminModals";
import { renderPortalSettingsPanel } from "../adminSettingsAndDevTools";
import {
  applyWorkspaceTheme,
  getResolvedWorkspaceTheme,
  getSavedWorkspaceThemeMode,
  initSavedWorkspaceTheme
} from "../aiAgentAndThemeExt";
import {
  MAX_AI_SINGLE_PROMPT_CHARS,
  buildBudgetedAiChatMessages,
  clampAiSinglePrompt,
  closeWorkspaceAiChatDrawer,
  openAiChatDrawer
} from "../aiChatDrawer";
import { consumeAiSseStream } from "../aiChatStreamClient";
import { buildAiThreadsAndPromptsBars } from "../aiThreadsAndPromptsBar";
import { DocSpaceApiClient } from "../apiClient";
import { renderAuthGatewayView } from "../authViews";
import { renderFloatingProgressTray } from "../floatingProgress";
import { renderShareAndLinksTab, setPortalSharePolicyCache } from "../inspectorShareSection";
import { closeActiveMediaPreviewModal, openMediaOrCodePreviewModal } from "../mediaPreviewModal";
import {
  TEXT_PREVIEW_OVERSIZE_BYTES,
  TEXT_PREVIEW_TRUNCATE_LINES,
  mountTextAndCodePreviewView
} from "../mediaTextAndCodeView";
import {
  buildPortalGovernanceCard,
  isValidEmailAddress,
  isValidPhoneNumber,
  normalizeAndValidateTrustedDomains,
  normalizeTrustedMailDomain
} from "../portalGovernanceViews";
import type {
  AsyncOperationRecord,
  BootstrapStatus,
  ChunkUploadTaskView,
  EntryCapabilities,
  FileEntry,
  SubjectGrantDetail,
  UserProfile
} from "../types";
import { DocSpaceWorkspaceController } from "../workspaceApp";

interface NodeFsLike {
  readFileSync: (filePath: string, encoding: string) => string;
}

interface NodePathLike {
  resolve: (...parts: string[]) => string;
}

async function loadNodeFsAndPath(): Promise<{ fsMod: NodeFsLike; pathMod: NodePathLike }> {
  const fsSpec = "node:fs";
  const pathSpec = "node:path";
  const fsMod = (await import(/* @vite-ignore */ fsSpec)) as unknown as NodeFsLike;
  const pathMod = (await import(/* @vite-ignore */ pathSpec)) as unknown as NodePathLike;
  return { fsMod, pathMod };
}

interface R14MockEvent {
  type: string;
  key?: string;
  newValue?: string | null;
  detail?: unknown;
  target?: unknown;
  bubbles?: boolean;
  cancelable?: boolean;
  defaultPrevented: boolean;
  propagationStopped: boolean;
  preventDefault: () => void;
  stopPropagation: () => void;
}

function createR14Event(type: string, extra: Partial<R14MockEvent> = {}): R14MockEvent {
  const ev: R14MockEvent = {
    type,
    bubbles: true,
    cancelable: true,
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

class R14ClassList {
  constructor(private readonly owner: R14MockElement) {}

  private tokens(): string[] {
    return this.owner.className.split(/\s+/).filter(Boolean);
  }

  add(...names: string[]): void {
    const tokenSet = new Set(this.tokens());
    for (const name of names) {
      if (name) tokenSet.add(name);
    }
    this.owner.className = [...tokenSet].join(" ");
  }

  remove(...names: string[]): void {
    const dropSet = new Set(names);
    this.owner.className = this.tokens().filter((tok) => !dropSet.has(tok)).join(" ");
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

function readMockAttr(elem: R14MockElement, attrName: string): string | null {
  const direct = elem.getAttribute(attrName);
  if (direct !== null) return direct;
  if (attrName.startsWith("data-")) {
    const camel = attrName.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
    if (camel in elem.dataset) return elem.dataset[camel] ?? null;
  }
  if (attrName === "type") return elem.type || null;
  return null;
}

function matchesCompound(elem: R14MockElement, compound: string): boolean {
  let rest = compound.trim();
  const notMatches = Array.from(rest.matchAll(/:not\(([^)]+)\)/g));
  for (const notItem of notMatches) {
    const inner = notItem[1]!.trim();
    if (inner === ":disabled" && elem.disabled) return false;
    if (inner === "[disabled]" && elem.disabled) return false;
    if (inner !== ":disabled" && inner !== "[disabled]" && matchesCompound(elem, inner)) return false;
  }
  rest = rest.replace(/:not\([^)]*\)/g, "");
  if (rest.includes(":disabled")) {
    if (!elem.disabled) return false;
    rest = rest.replace(/:disabled/g, "");
  }
  const attrRegex = /\[([^\]=]+)(?:=['"]?([^'"\]]*)['"]?)?\]/g;
  let match = attrRegex.exec(rest);
  while (match) {
    const attrKey = match[1]!.trim();
    const actual = attrKey === "disabled" ? (elem.disabled ? "" : null) : readMockAttr(elem, attrKey);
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

function matchesCssSelector(elem: R14MockElement, rawSelector: string): boolean {
  const clean = rawSelector.replace(/^:scope\s*>\s*/, "").trim();
  if (!clean) return false;
  if (clean.includes(",")) return clean.split(",").some((part) => matchesCssSelector(elem, part));
  const parts = clean.split(/\s+/);
  if (parts.length === 1) return matchesCompound(elem, clean);
  if (!matchesCompound(elem, parts[parts.length - 1]!)) return false;
  let cursor = elem.parentNode;
  for (let i = parts.length - 2; i >= 0; i -= 1) {
    while (cursor && !matchesCompound(cursor, parts[i]!)) cursor = cursor.parentNode;
    if (!cursor) return false;
    cursor = cursor.parentNode;
  }
  return true;
}

class R14MockElement {
  tagName: string;
  id = "";
  className = "";
  type = "";
  value = "";
  src = "";
  alt = "";
  title = "";
  placeholder = "";
  rows = 2;
  maxLength = -1;
  checked = false;
  selected = false;
  disabled = false;
  readOnly = false;
  hidden = false;
  controls = false;
  preload = "";
  draggable = true;
  disablePictureInPicture = false;
  scrollTop = 0;
  scrollHeight = 40;
  oncopy: ((ev: R14MockEvent) => void) | null = null;
  oncut: ((ev: R14MockEvent) => void) | null = null;
  ondragstart: ((ev: R14MockEvent) => void) | null = null;
  oncontextmenu: ((ev: R14MockEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  style: Record<string, string> = { cssText: "", display: "", userSelect: "", transform: "" };
  readonly dataset: Record<string, string> = {};
  readonly classList = new R14ClassList(this);
  parentNode: R14MockElement | null = null;
  readonly children: R14MockElement[] = [];
  ownerDocument: R14MockDocument | null;
  private rawText = "";
  private rawHtml = "";
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, Array<(ev: R14MockEvent) => void>>();

  constructor(tag: string, ownerDoc?: R14MockDocument) {
    this.tagName = tag.toUpperCase();
    this.ownerDocument = ownerDoc ?? null;
  }

  get firstChild(): R14MockElement | null {
    return this.children[0] ?? null;
  }

  get parentElement(): R14MockElement | null {
    return this.parentNode;
  }

  get options(): R14MockElement[] {
    return this.children.filter((child) => child.tagName === "OPTION");
  }

  get isConnected(): boolean {
    let cursor: R14MockElement | null = this;
    while (cursor) {
      if (cursor === this.ownerDocument?.body || cursor === this.ownerDocument?.documentElement) return true;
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

  removeAttribute(name: string): void {
    this.attrs.delete(name);
    if (name === "src") this.src = "";
  }

  pause(): void {}
  load(): void {}

  appendChild<TNode extends R14MockElement>(node: TNode): TNode {
    if (node.tagName === "#DOCUMENT-FRAGMENT") {
      for (const child of [...node.children]) this.appendChild(child);
      return node;
    }
    if (node.parentNode) node.remove();
    node.parentNode = this;
    node.ownerDocument = this.ownerDocument;
    this.children.push(node);
    if (this.tagName === "SELECT" && node.tagName === "OPTION") {
      if (node.selected || this.options.length === 1) {
        this.value = node.value;
      }
    }
    return node;
  }

  insertBefore<TNode extends R14MockElement>(newNode: TNode, refNode: R14MockElement | null): TNode {
    if (!refNode) return this.appendChild(newNode);
    const idx = this.children.indexOf(refNode);
    if (idx < 0) return this.appendChild(newNode);
    if (newNode.parentNode) newNode.remove();
    newNode.parentNode = this;
    newNode.ownerDocument = this.ownerDocument;
    this.children.splice(idx, 0, newNode);
    return newNode;
  }

  append(...items: Array<R14MockElement | string>): void {
    for (const item of items) {
      if (typeof item === "string") {
        const textNode = new R14MockElement("#text", this.ownerDocument ?? undefined);
        textNode.textContent = item;
        this.appendChild(textNode);
      } else {
        this.appendChild(item);
      }
    }
  }

  prepend(...items: R14MockElement[]): void {
    for (let i = items.length - 1; i >= 0; i -= 1) {
      const item = items[i]!;
      if (item.parentNode) item.remove();
      item.parentNode = this;
      item.ownerDocument = this.ownerDocument;
      this.children.unshift(item);
    }
  }

  replaceChildren(...items: Array<R14MockElement | string>): void {
    for (const child of this.children) child.parentNode = null;
    this.children.length = 0;
    this.rawText = "";
    this.rawHtml = "";
    this.append(...items);
  }

  remove(): void {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx >= 0) this.parentNode.children.splice(idx, 1);
    this.parentNode = null;
  }

  contains(other: R14MockElement | null): boolean {
    let cursor = other;
    while (cursor) {
      if (cursor === this) return true;
      cursor = cursor.parentNode;
    }
    return false;
  }

  closest(selector: string): R14MockElement | null {
    let cursor: R14MockElement | null = this;
    while (cursor) {
      if (cursor.tagName !== "#TEXT" && matchesCssSelector(cursor, selector)) return cursor;
      cursor = cursor.parentNode;
    }
    return null;
  }

  querySelector<TRes = R14MockElement>(selector: string): TRes | null {
    return this.querySelectorAll<TRes>(selector)[0] ?? null;
  }

  querySelectorAll<TRes = R14MockElement>(selector: string): TRes[] {
    const out: R14MockElement[] = [];
    const visit = (node: R14MockElement): void => {
      for (const child of node.children) {
        if (child.tagName !== "#TEXT") {
          if (matchesCssSelector(child, selector)) out.push(child);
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
    this.dispatchEvent(createR14Event("click", { target: this }));
  }

  addEventListener(type: string, handler: (ev: R14MockEvent) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(handler);
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, handler: (ev: R14MockEvent) => void): void {
    const list = this.listeners.get(type);
    if (!list) return;
    this.listeners.set(type, list.filter((fn) => fn !== handler));
  }

  dispatchEvent(ev: R14MockEvent): boolean {
    if (!ev.target) ev.target = this;
    let cursor: R14MockElement | null = this;
    while (cursor) {
      if (ev.type === "copy" && cursor.oncopy) cursor.oncopy(ev);
      if (ev.type === "cut" && cursor.oncut) cursor.oncut(ev);
      if (ev.type === "dragstart" && cursor.ondragstart) cursor.ondragstart(ev);
      if (ev.type === "contextmenu" && cursor.oncontextmenu) cursor.oncontextmenu(ev);
      if (ev.type === "error" && cursor === this && cursor.onerror) cursor.onerror();
      for (const handler of [...(cursor.listeners.get(ev.type) ?? [])]) {
        handler(ev);
      }
      if (ev.propagationStopped || ev.bubbles === false) break;
      cursor = cursor.parentNode;
    }
    return !ev.defaultPrevented;
  }
}

class R14MockDocument {
  title = "";
  readonly documentElement = new R14MockElement("html", this);
  readonly body = new R14MockElement("body", this);
  activeElement: R14MockElement | null = this.body;
  private readonly docListeners = new Map<string, Array<(ev: R14MockEvent) => void>>();

  createElement(tag: string): R14MockElement {
    return new R14MockElement(tag, this);
  }

  createElementNS(_ns: string, tag: string): R14MockElement {
    return new R14MockElement(tag, this);
  }

  createTextNode(text: string): R14MockElement {
    const node = new R14MockElement("#text", this);
    node.textContent = text;
    return node;
  }

  createDocumentFragment(): R14MockElement {
    return new R14MockElement("#document-fragment", this);
  }

  getElementById(id: string): R14MockElement | null {
    return this.body.querySelector(`#${id}`);
  }

  querySelector<TRes = R14MockElement>(selector: string): TRes | null {
    return this.body.querySelector<TRes>(selector);
  }

  querySelectorAll<TRes = R14MockElement>(selector: string): TRes[] {
    return this.body.querySelectorAll<TRes>(selector);
  }

  addEventListener(type: string, handler: (ev: R14MockEvent) => void): void {
    const list = this.docListeners.get(type) ?? [];
    list.push(handler);
    this.docListeners.set(type, list);
  }

  removeEventListener(type: string, handler: (ev: R14MockEvent) => void): void {
    const list = this.docListeners.get(type);
    if (!list) return;
    this.docListeners.set(type, list.filter((fn) => fn !== handler));
  }

  dispatchEvent(ev: R14MockEvent): boolean {
    for (const handler of [...(this.docListeners.get(ev.type) ?? [])]) {
      handler(ev);
    }
    return !ev.defaultPrevented;
  }
}

interface MockMediaQueryControl {
  matches: boolean;
  triggerChange: (nextMatches: boolean) => void;
}

interface InstalledR14Env {
  doc: R14MockDocument;
  storageMap: Map<string, string>;
  setStorageThrow: (shouldThrow: boolean) => void;
  mediaQuery: MockMediaQueryControl;
  dispatchWindowEvent: (ev: R14MockEvent) => void;
  cleanup: () => void;
}

function installR14DomEnv(): InstalledR14Env {
  const doc = new R14MockDocument();
  const storageMap = new Map<string, string>();
  let storageThrows = false;
  const mediaListeners: Array<() => void> = [];
  const winListeners = new Map<string, Array<(ev: R14MockEvent) => void>>();

  const mediaQueryObj = {
    matches: false,
    media: "(prefers-color-scheme: dark)",
    addEventListener: (_type: string, cb: () => void) => {
      mediaListeners.push(cb);
    },
    removeEventListener: (_type: string, cb: () => void) => {
      const idx = mediaListeners.indexOf(cb);
      if (idx >= 0) mediaListeners.splice(idx, 1);
    }
  };

  const mockLocalStorage = {
    getItem: (key: string): string | null => {
      if (storageThrows) throw new Error("QuotaExceededError / Private Mode");
      return storageMap.get(key) ?? null;
    },
    setItem: (key: string, val: string): void => {
      if (storageThrows) throw new Error("QuotaExceededError / Private Mode");
      storageMap.set(key, String(val));
    },
    removeItem: (key: string): void => {
      if (storageThrows) throw new Error("QuotaExceededError / Private Mode");
      storageMap.delete(key);
    }
  };

  const mockWin = {
    document: doc,
    localStorage: mockLocalStorage,
    location: {
      href: "https://docspace.example.com/?app=docspace",
      origin: "https://docspace.example.com",
      pathname: "/",
      search: "?app=docspace",
      hash: "",
      assign: vi.fn()
    },
    history: {
      pushState: vi.fn(),
      replaceState: vi.fn()
    },
    navigator: {
      clipboard: { writeText: vi.fn().mockResolvedValue(undefined) }
    },
    matchMedia: vi.fn(() => mediaQueryObj),
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    open: vi.fn(),
    addEventListener: (type: string, cb: (ev: R14MockEvent) => void) => {
      const arr = winListeners.get(type) ?? [];
      arr.push(cb);
      winListeners.set(type, arr);
    },
    removeEventListener: (type: string, cb: (ev: R14MockEvent) => void) => {
      const arr = winListeners.get(type);
      if (!arr) return;
      winListeners.set(type, arr.filter((fn) => fn !== cb));
    },
    dispatchEvent: (ev: R14MockEvent) => {
      for (const cb of [...(winListeners.get(ev.type) ?? [])]) {
        cb(ev);
      }
      return true;
    }
  };

  class MockCustomEvent {
    type: string;
    detail: unknown;
    defaultPrevented = false;
    constructor(type: string, init?: { detail?: unknown }) {
      this.type = type;
      this.detail = init?.detail;
    }
    preventDefault(): void {
      this.defaultPrevented = true;
    }
  }

  vi.stubGlobal("document", doc);
  vi.stubGlobal("window", mockWin);
  vi.stubGlobal("localStorage", mockLocalStorage);
  vi.stubGlobal("navigator", mockWin.navigator);
  vi.stubGlobal("HTMLElement", R14MockElement);
  vi.stubGlobal("CustomEvent", MockCustomEvent);
  vi.spyOn(URL, "createObjectURL").mockImplementation(() => "blob:mock-r14-url");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);

  return {
    doc,
    storageMap,
    setStorageThrow: (shouldThrow: boolean) => {
      storageThrows = shouldThrow;
    },
    mediaQuery: {
      get matches() {
        return mediaQueryObj.matches;
      },
      set matches(val: boolean) {
        mediaQueryObj.matches = val;
      },
      triggerChange: (nextMatches: boolean) => {
        mediaQueryObj.matches = nextMatches;
        for (const fn of [...mediaListeners]) fn();
      }
    },
    dispatchWindowEvent: (ev: R14MockEvent) => {
      mockWin.dispatchEvent(ev);
    },
    cleanup: () => {
      closeActiveMediaPreviewModal();
      closeWorkspaceAiChatDrawer();
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    }
  };
}

function makeCaps(overrides: Partial<EntryCapabilities> = {}): EntryCapabilities {
  return {
    canRead: true,
    canDownload: true,
    canCreateContent: true,
    canEditExisting: true,
    canReview: true,
    canComment: true,
    canFillForms: true,
    canCustomFilter: true,
    canManageRoom: false,
    canManageAcl: true,
    canDeleteContent: true,
    ...overrides
  };
}

function makeFileEntry(overrides: Partial<FileEntry> = {}): FileEntry {
  return {
    id: "file-1",
    folderId: "folder-1",
    rootFolderType: "personal",
    ownerId: "owner-1",
    title: "readme.md",
    ext: "md",
    mimeType: "text/markdown",
    componentKind: "binary",
    sizeBytes: 128,
    currentVersion: 1,
    versionGroup: 1,
    blobSha256: "sha256-mock",
    isFavorite: false,
    isTemplate: false,
    createdAt: "2026-11-25T00:00:00Z",
    updatedAt: "2026-11-25T00:00:00Z",
    effectiveRole: "editing",
    capabilities: makeCaps(),
    ...overrides
  };
}

function makeUser(overrides: Partial<UserProfile> = {}): UserProfile {
  return {
    id: "user-1",
    username: "alice",
    email: "alice@corp.com",
    phone: "13800138000",
    displayName: "Alice",
    portalType: "admin",
    status: "active",
    activationStatus: "activated",
    avatarColor: "#2563eb",
    quotaBytes: 0,
    isTotpEnabled: false,
    createdAt: "2026-11-25T00:00:00Z",
    updatedAt: "2026-11-25T00:00:00Z",
    capabilities: {
      isPaidSeat: true,
      hasPersonalSpace: true,
      canCreateRooms: true,
      canManageAllUsers: true,
      canManageOwnGuests: true,
      canManageGroups: true,
      canManagePortal: true,
      canCreatePortalLinks: true
    },
    ...overrides
  };
}

async function flushAsyncTicks(rounds = 8): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
}

let activeEnv: InstalledR14Env | null = null;

afterEach(() => {
  setLocale("zh-CN");
  if (activeEnv) {
    activeEnv.cleanup();
    activeEnv = null;
  }
});

describe("Round 14 Frontend Worker 2A: AI 流隔离、媒体截断防外泄、组织校验与托盘/标题/主题闭环", () => {
  it("0) Worker 2A 全部 15 个生产 TS 模块满足所有函数/方法/箭头函数 <= 40 行、零 any、零空 catch", async () => {
    const { fsMod, pathMod } = await loadNodeFsAndPath();
    const workerFiles = [
      "src/docspace/aiChatDrawer.ts",
      "src/docspace/aiChatStreamClient.ts",
      "src/docspace/aiThreadsAndPromptsBar.ts",
      "src/docspace/mediaPreviewModal.ts",
      "src/docspace/mediaTextAndCodeView.ts",
      "src/docspace/inspectorShareSection.ts",
      "src/docspace/adminAccountsView.ts",
      "src/docspace/adminModals.ts",
      "src/docspace/profileView.ts",
      "src/docspace/portalGovernanceViews.ts",
      "src/docspace/floatingProgress.ts",
      "src/docspace/workspaceApp.ts",
      "src/docspace/adminSettingsAndDevTools.ts",
      "src/docspace/authViews.ts",
      "src/docspace/aiAgentAndThemeExt.ts"
    ];
    const violations: string[] = [];
    for (const relPath of workerFiles) {
      const absPath = pathMod.resolve(relPath);
      const sourceText = fsMod.readFileSync(absPath, "utf8");
      if (/\bwindow\.(prompt|confirm|alert)\b/.test(sourceText)) {
        violations.push(`${relPath}: forbidden window.prompt/confirm/alert`);
      }
      const lines = sourceText.split(/\r?\n/);
      const sf = ts.createSourceFile(relPath, sourceText, ts.ScriptTarget.ES2022, true);
      const visit = (node: ts.Node): void => {
        if (node.kind === ts.SyntaxKind.AnyKeyword) {
          violations.push(`${relPath}: forbidden any`);
        }
        if (ts.isCatchClause(node) && node.block.statements.length === 0) {
          violations.push(`${relPath}: empty catch`);
        }
        if ((ts.isVariableDeclaration(node) || ts.isParameter(node)) && ts.isIdentifier(node.name)) {
          const ident = node.name.text;
          if (ident.length === 1 && ident !== "i" && ident !== "j" && ident !== "k" && ident !== "_") {
            const lineNum = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
            violations.push(`${relPath}:${lineNum} single-letter identifier '${ident}'`);
          }
        }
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
          let count = 0;
          for (let i = startLine + 1; i < endLine; i += 1) {
            const trimmed = (lines[i] ?? "").trim();
            if (trimmed && !trimmed.startsWith("//") && !trimmed.startsWith("/*") && !trimmed.startsWith("*")) {
              count += 1;
            }
          }
          if (count > 40) {
            violations.push(`${relPath}:${startLine + 1} block has ${count} effective lines (> 40)`);
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }
    expect(violations).toEqual([]);
  });

  it("1) R14-01 & R14-02: SSE signal 拦截、切换会话防 AbortError 串台污染、预算截断、幽灵按钮清理与提示词删除锁", async () => {
    activeEnv = installR14DomEnv();
    const abortCtrl = new AbortController();
    const encoder = new TextEncoder();
    const chunks = [
      encoder.encode('data: {"type":"delta","text":"Hello "}\n\n'),
      encoder.encode('data: {"type":"delta","text":"World"}\n\n')
    ];
    let readIndex = 0;
    const fakeStream = {
      getReader: () => ({
        read: async () => {
          if (readIndex === 1) abortCtrl.abort();
          if (readIndex >= chunks.length) return { value: undefined, done: true };
          const value = chunks[readIndex++]!;
          return { value, done: false };
        },
        cancel: async () => undefined,
        releaseLock: () => undefined
      })
    } as unknown as ReadableStream<Uint8Array>;

    const deltas: string[] = [];
    await expect(consumeAiSseStream(fakeStream, (txt) => deltas.push(txt), abortCtrl.signal)).rejects.toMatchObject({
      name: "AbortError"
    });
    expect(deltas).toEqual(["Hello "]);

    const overPrompt = clampAiSinglePrompt("A".repeat(MAX_AI_SINGLE_PROMPT_CHARS + 50));
    expect(overPrompt.wasTrimmed).toBe(true);
    expect(overPrompt.text.length).toBe(MAX_AI_SINGLE_PROMPT_CHARS);

    const budgeted = buildBudgetedAiChatMessages(
      "sys",
      [
        { role: "user", content: "old-1-" + "x".repeat(900) },
        { role: "assistant", content: "old-2-" + "y".repeat(900) },
        { role: "user", content: "latest-question" }
      ],
      1100
    );
    expect(budgeted.trimmedCount).toBe(1);
    expect(budgeted.messages.map((item) => item.role)).toEqual(["system", "assistant", "user"]);

    const persistedPayloads: unknown[] = [];
    let threadsServerList = [
      { id: "th-1", title: "Thread One", messages: [{ role: "user", content: "Q1" }, { role: "assistant", content: "A1" }] },
      { id: "th-2", title: "Thread Two", messages: [{ role: "user", content: "Q2" }, { role: "assistant", content: "A2" }] }
    ];
    const deleteTracker: { resolve: (() => void) | null } = { resolve: null };
    const api = new DocSpaceApiClient("tok");
    vi.spyOn(api, "request").mockImplementation(async (method, path, body) => {
      if (method === "GET" && path.startsWith("/api/v1/ai/threads")) return threadsServerList as never;
      if (method === "POST" && path === "/api/v1/ai/threads") {
        persistedPayloads.push(body);
        return { id: "th-saved", title: "Saved", messages: [] } as never;
      }
      if (method === "GET" && path === "/api/v1/ai/prompts") {
        return [{ id: "p-1", title: "Polish", promptText: "Polish text" }] as never;
      }
      if (method === "DELETE" && path === "/api/v1/ai/prompts/p-1") {
        return new Promise<void>((resolve) => {
          deleteTracker.resolve = resolve;
        }) as never;
      }
      return [] as never;
    });

    let rejectFirstFetch: ((reason: unknown) => void) | null = null;
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init?: RequestInit) => {
        return new Promise((_resolve, reject) => {
          rejectFirstFetch = reject;
          init?.signal?.addEventListener("abort", () => {
            const abortErr = new Error("Aborted");
            abortErr.name = "AbortError";
            reject(abortErr);
          });
        });
      })
    );

    openAiChatDrawer(api, {
      contextTitle: "Spec.docx",
      targetSaveFolderId: "f-root",
      systemContextText: "ctx"
    }, () => undefined);
    await flushAsyncTicks(6);

    const drawer = activeEnv.doc.getElementById("ds-ai-chat-drawer")!;
    const textarea = drawer.querySelector(".ds-ai-textarea")!;
    textarea.value = "Stream question in thread 0";
    textarea.dispatchEvent(createR14Event("input"));
    const sendBtn = drawer.querySelector(".ds-ai-composer button")!;
    sendBtn.click();
    await flushAsyncTicks(4);

    expect(rejectFirstFetch).not.toBeNull();
    const threadSelect = drawer.querySelector("select")!;
    threadSelect.value = "th-2";
    threadSelect.dispatchEvent(createR14Event("change"));
    await flushAsyncTicks(6);

    expect(persistedPayloads).toEqual([]);
    expect(drawer.querySelector(".ds-ai-messages")!.textContent).toContain("Q2");
    expect(drawer.querySelector(".ds-ai-messages")!.textContent).not.toContain("Stream question in thread 0");

    threadsServerList = [];
    const barCtrl = buildAiThreadsAndPromptsBars(
      api,
      { folderId: "f-root" },
      () => undefined,
      () => undefined,
      "deleted-thread-id"
    );
    activeEnv.doc.body.appendChild(barCtrl.wrap as unknown as R14MockElement);
    await flushAsyncTicks(6);
    expect(barCtrl.getCurrentThreadId()).toBe("");
    const actionButtons = (barCtrl.wrap as unknown as R14MockElement).querySelectorAll(".ds-toolbar-group button");
    expect(actionButtons[1]!.style.display).toBe("none");
    expect(actionButtons[2]!.style.display).toBe("none");

    const delPromptBtn = (barCtrl.wrap as unknown as R14MockElement).querySelector('[data-action="delete-prompt"]')!;
    delPromptBtn.click();
    expect(delPromptBtn.dataset.busy).toBe("1");
    expect(delPromptBtn.disabled).toBe(true);
    barCtrl.setDisabled(false);
    expect(delPromptBtn.disabled).toBe(true);
    deleteTracker.resolve?.();
    await flushAsyncTicks(6);
  });

  it("2) R14-03 ~ R14-06: 大文本 >2MB 跳过全量拉取、>4000 行截断锁编辑、禁下载防剪切外泄、跨分区水印水合与媒体报错恢复卡片", async () => {
    activeEnv = installR14DomEnv();
    const api = new DocSpaceApiClient("tok");
    const fetchBytesSpy = vi.spyOn(api, "downloadFileBytesForEditor").mockResolvedValue(new Uint8Array([65, 66]));
    vi.spyOn(api, "openEditorSession").mockImplementation(async (fileId: string) => {
      if (fileId === "img-vdr") {
        return {
          fileId,
          title: "vdr.png",
          componentKind: "binary",
          mode: "view",
          permissions: { edit: false, download: false, print: false, copy: false, review: false, comment: false, fillForms: false },
          watermarkText: "VDR-DYNAMIC-WM"
        } as never;
      }
      return {
        fileId,
        title: "public.png",
        componentKind: "binary",
        mode: "view",
        permissions: { edit: false, download: true, print: true, copy: true, review: false, comment: false, fillForms: false },
        watermarkText: ""
      } as never;
    });

    const hugeTextFile = makeFileEntry({
      id: "txt-huge",
      title: "huge.log",
      ext: "log",
      sizeBytes: TEXT_PREVIEW_OVERSIZE_BYTES + 1024
    });
    await openMediaOrCodePreviewModal({ api, file: hugeTextFile });
    expect(fetchBytesSpy).not.toHaveBeenCalled();
    expect(activeEnv.doc.querySelector('[data-preview-oversize-text="1"]')).not.toBeNull();
    closeActiveMediaPreviewModal();

    const stageHost = activeEnv.doc.createElement("div");
    const toolbarSlot = activeEnv.doc.createElement("div");
    const manyLines = Array.from({ length: TEXT_PREVIEW_TRUNCATE_LINES + 50 }, (_, idx) => `line-${idx + 1}`).join("\n");
    mountTextAndCodePreviewView(
      stageHost as unknown as HTMLElement,
      toolbarSlot as unknown as HTMLElement,
      {
        api,
        file: makeFileEntry({ id: "code-big", title: "app.ts", ext: "ts" }),
        initialBytes: new TextEncoder().encode(manyLines),
        isHistoricalPreview: false,
        canEdit: true,
        canCopy: true
      }
    );
    expect(stageHost.querySelector('[data-preview-truncated="1"]')).not.toBeNull();
    const editBtn = toolbarSlot.querySelector('[data-preview-action="edit-text"]')!;
    expect(editBtn.disabled).toBe(true);
    editBtn.click();
    expect(stageHost.querySelector("textarea")).toBeNull();

    const mdStage = activeEnv.doc.createElement("div");
    const mdToolbar = activeEnv.doc.createElement("div");
    const mdBytes = new TextEncoder().encode("```ts\nconst secret = 42;\n```\n");
    mountTextAndCodePreviewView(
      mdStage as unknown as HTMLElement,
      mdToolbar as unknown as HTMLElement,
      {
        api,
        file: makeFileEntry({ id: "md-1", title: "doc.md", ext: "md" }),
        initialBytes: mdBytes,
        isHistoricalPreview: false,
        canEdit: true,
        canCopy: false
      }
    );
    expect(mdStage.querySelector(".ds-ai-code-copy-btn")).toBeNull();
    for (const evType of ["copy", "cut", "dragstart", "contextmenu"] as const) {
      const guardEv = createR14Event(evType);
      mdStage.dispatchEvent(guardEv);
      expect(guardEv.defaultPrevented).toBe(true);
    }
    mdToolbar.querySelector('[data-preview-action="edit-text"]')!.click();
    const mdTextarea = mdStage.querySelector("textarea")!;
    for (const evType of ["copy", "cut", "dragstart", "contextmenu"] as const) {
      const areaEv = createR14Event(evType);
      mdTextarea.dispatchEvent(areaEv);
      expect(areaEv.defaultPrevented).toBe(true);
    }

    const vdrImg = makeFileEntry({ id: "img-vdr", title: "vdr.png", ext: "png" });
    const pubImg = makeFileEntry({ id: "img-pub", title: "public.png", ext: "png" });
    await openMediaOrCodePreviewModal({
      api,
      file: vdrImg,
      siblingFiles: [vdrImg, pubImg]
    });
    expect(activeEnv.doc.querySelector(".ds-preview-watermark-layer")).not.toBeNull();
    expect(activeEnv.doc.querySelector('[data-preview-action="download"]')).toBeNull();

    activeEnv.doc.querySelector('[data-preview-action="next"]')!.click();
    await flushAsyncTicks(6);
    expect(activeEnv.doc.querySelector(".ds-preview-watermark-layer")).toBeNull();
    expect(activeEnv.doc.querySelector('[data-preview-action="download"]')).not.toBeNull();

    const imgEl = activeEnv.doc.querySelector("img.ds-lightbox-image")!;
    imgEl.dispatchEvent(createR14Event("error"));
    expect(activeEnv.doc.querySelector('[data-preview-error-card="1"]')).not.toBeNull();
    expect(activeEnv.doc.querySelector('[data-preview-action="reload-media"]')).not.toBeNull();
    expect(activeEnv.doc.querySelector('[data-preview-action="download-fallback"]')).not.toBeNull();
  });

  it("3) R14-07 ~ R14-10: 共享过滤停用与防自锁、离职交接资产汇总与警告、邮箱/手机/授信域名校验、密码掩码与群组细节", async () => {
    activeEnv = installR14DomEnv();
    expect(isValidEmailAddress("alice.dev@corp.example.com")).toBe(true);
    expect(isValidEmailAddress("bad@@corp.com")).toBe(false);
    expect(isValidEmailAddress("user@localhost")).toBe(false);

    expect(isValidPhoneNumber("+86 138-0013-8000")).toBe(true);
    expect(isValidPhoneNumber("12345")).toBe(false);
    expect(isValidPhoneNumber("138abcd8000")).toBe(false);

    expect(normalizeTrustedMailDomain("@Corp.Example.COM")).toBe("corp.example.com");
    expect(normalizeTrustedMailDomain("alice@corp.com")).toBeNull();
    expect(normalizeTrustedMailDomain("https://corp.com")).toBeNull();
    expect(normalizeTrustedMailDomain("corp.com/login")).toBeNull();
    expect(normalizeTrustedMailDomain("intranet")).toBeNull();

    const domainBatch = normalizeAndValidateTrustedDomains("@Sub.Corp.com, corp.com, sub.corp.com");
    expect(domainBatch).toEqual({ domains: ["sub.corp.com", "corp.com"], invalidEntry: null });
    expect(normalizeAndValidateTrustedDomains("corp.com, admin@evil.com").invalidEntry).toBe("admin@evil.com");

    const api = new DocSpaceApiClient("tok");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ data: { trustedMailDomains: ["corp.com"], allowExternalShare: true, allowMemberInvitations: true } })
      }))
    );
    const putGovSpy = vi.spyOn(api, "request").mockResolvedValue({} as never);
    const govCard = await buildPortalGovernanceCard(api, () => undefined);
    activeEnv.doc.body.appendChild(govCard as unknown as R14MockElement);
    const govInputs = (govCard as unknown as R14MockElement).querySelectorAll("input.ds-input");
    const domainInput = govInputs[3]!;
    domainInput.value = "https://bad.org";
    (govCard as unknown as R14MockElement).querySelector("button.ds-btn-primary")!.click();
    expect((govCard as unknown as R14MockElement).querySelector(".ds-auth-error")!.textContent).toContain("https://bad.org");
    expect(putGovSpy).not.toHaveBeenCalledWith("PUT", "/api/v1/portal/governance", expect.anything());

    setPortalSharePolicyCache({ currentUserId: "me-1", allowExternalShare: true, allowMemberInvitations: true, canManagePortal: true });
    const meUser = makeUser({ id: "me-1", displayName: "MeSelf" });
    const activeColleague = makeUser({ id: "u-active", username: "bob", displayName: "Bob Active", portalType: "room_admin" });
    const terminatedUser = makeUser({ id: "u-term", username: "ex", displayName: "Ex Member", status: "terminated" });
    const selfGrant: SubjectGrantDetail = {
      id: "grant-self-1",
      subjectType: "user",
      subjectId: "me-1",
      displayName: "MeSelf",
      account: "alice",
      avatarColor: "#123456",
      shareRole: "editing",
      updatedAt: "2026-11-25T00:00:00Z"
    };
    vi.spyOn(api, "listSubjectGrants").mockResolvedValue([selfGrant]);
    vi.spyOn(api, "listExternalLinks").mockResolvedValue({ links: [], isPrimaryRevoked: false });
    const setAccessSpy = vi.spyOn(api, "setSubjectAccess").mockResolvedValue(undefined);
    vi.spyOn(api, "request").mockImplementation(async (method, path) => {
      if (method === "GET" && path === "/api/v1/people") return [meUser, activeColleague, terminatedUser] as never;
      if (method === "GET" && path === "/api/v1/groups") {
        return [{ id: "g-1", name: "R&D", memberCount: 2, managerId: "u-term", managerName: "Ex Member" }] as never;
      }
      if (method === "GET" && path === "/api/v1/groups/g-1") {
        return { id: "g-1", name: "R&D", memberCount: 2, members: [activeColleague, terminatedUser] } as never;
      }
      if (method === "GET" && path.endsWith("/reassign-check")) {
        return { isReassignNeeded: true, ownedRoomsCount: 3, sharedMyItemCount: 7 } as never;
      }
      return [] as never;
    });

    const shareBody = activeEnv.doc.createElement("div");
    activeEnv.doc.body.appendChild(shareBody);
    await renderShareAndLinksTab(
      shareBody as unknown as HTMLElement,
      api,
      { kind: "file", item: makeFileEntry({ ownerId: "other-owner" }) },
      () => undefined
    );
    const candidateSelect = shareBody.querySelectorAll("select")[1]!;
    const optionValues = candidateSelect.options.map((opt) => opt.value);
    expect(optionValues).toEqual(["u-active"]);

    const authorizedRemoveBtn = shareBody.querySelector(".ds-acl-controls button")!;
    authorizedRemoveBtn.click();
    await flushAsyncTicks(3);
    expect(setAccessSpy).not.toHaveBeenCalled();
    const cancelModalBtn = activeEnv.doc.querySelector(".ds-modal .ds-btn-ghost")!;
    cancelModalBtn.click();
    await flushAsyncTicks(3);

    const submittedPasswords: string[] = [];
    openSingleInputModal(
      "Reset Password",
      "New Password",
      "",
      "",
      (val) => {
        submittedPasswords.push(val);
      },
      {
        inputType: "password",
        trimValue: false,
        validate: (val) => (val.length < 8 ? "Too short" : null)
      }
    );
    const pwdInput = activeEnv.doc.querySelector('.ds-modal input[type="password"]')!;
    expect(pwdInput).not.toBeNull();
    pwdInput.value = "12345";
    activeEnv.doc.querySelector(".ds-modal .ds-btn-primary")!.click();
    await flushAsyncTicks();
    expect(submittedPasswords).toEqual([]);
    expect(activeEnv.doc.querySelector(".ds-modal .ds-auth-error")!.textContent).toContain("Too short");
    pwdInput.value = "ValidPass123";
    activeEnv.doc.querySelector(".ds-modal .ds-btn-primary")!.click();
    await flushAsyncTicks();
    expect(submittedPasswords).toEqual(["ValidPass123"]);

    let pickedManagerId = "keep";
    openSelectMemberModal(
      "Assign Group Manager",
      [activeColleague],
      "u-term",
      async (uid) => {
        pickedManagerId = uid;
      },
      { allowEmptyOptionLabel: "-- Clear Manager --" }
    );
    const mgrModal = activeEnv.doc.querySelector(".ds-modal")!;
    const mgrSelect = mgrModal.querySelector("select")!;
    expect(mgrSelect.value).toBe("");
    mgrModal.querySelector(".ds-btn-primary")!.click();
    await flushAsyncTicks();
    expect(pickedManagerId).toBe("");

    openSelectMemberModal("Reassign", [], "", async () => undefined, {
      summaryBannerText: "Rooms: 3, Shared: 7",
      emptyCandidatesHint: "No active admin"
    });
    const emptyModal = activeEnv.doc.querySelector(".ds-modal")!;
    expect(emptyModal.querySelector('[data-reassign-summary="1"]')!.textContent).toContain("Rooms: 3, Shared: 7");
    expect(emptyModal.querySelector(".ds-btn-primary")!.disabled).toBe(true);
    emptyModal.parentElement!.remove();

    const guestsHost = activeEnv.doc.createElement("div");
    activeEnv.doc.body.appendChild(guestsHost);
    const activeGuest = makeUser({ id: "g-act", portalType: "guest", status: "active" });
    vi.spyOn(api, "request").mockImplementation(async (method, path) => {
      if (method === "GET" && path === "/api/v1/people") return [meUser, activeGuest] as never;
      return [] as never;
    });
    await renderAccountsDirectoryPanel(guestsHost as unknown as HTMLElement, api, meUser, "guests");
    const purgeGuestsBtn = guestsHost.querySelector('[data-action="purge-terminated-guests"]')!;
    expect(purgeGuestsBtn.disabled).toBe(true);

    vi.spyOn(api, "request").mockImplementation(async (method, path) => {
      if (method === "GET" && path === "/api/v1/people") return [meUser, activeColleague, terminatedUser] as never;
      if (method === "GET" && path === "/api/v1/groups") {
        return [{ id: "g-1", name: "R&D", memberCount: 2, managerId: "u-term", managerName: "Ex Member" }] as never;
      }
      if (method === "GET" && path === "/api/v1/groups/g-1") {
        return { id: "g-1", name: "R&D", memberCount: 2, members: [activeColleague, terminatedUser] } as never;
      }
      return [] as never;
    });
    const groupsHost = activeEnv.doc.createElement("div");
    activeEnv.doc.body.appendChild(groupsHost);
    await renderAccountsDirectoryPanel(groupsHost as unknown as HTMLElement, api, meUser, "groups");
    groupsHost.querySelector(".ds-entry-row .ds-btn-ghost")!.click();
    await flushAsyncTicks(5);
    expect(activeEnv.doc.querySelector('[data-member-terminated="1"]')).not.toBeNull();
  });

  it("4) R14-11 ~ R14-13: 托盘清除已结束与收起不吞 ZIP 终态、document.title 全场景同步、主题无痕/跨标签与灯箱打印水印", async () => {
    activeEnv = installR14DomEnv();
    const trayEl = activeEnv.doc.createElement("div");
    const cancelSpy = vi.fn();
    const uploads: ChunkUploadTaskView[] = [
      { id: "u-run", fileName: "live.mp4", progressPercent: 50, status: "uploading", onCancel: cancelSpy },
      { id: "u-fail", fileName: "bad.bin", progressPercent: 20, status: "failed", errorMessage: "Network err" }
    ];
    const asyncOps: AsyncOperationRecord[] = [
      {
        id: "op-fail",
        opType: "move",
        status: "failed",
        progress: 40,
        resultUrl: "",
        errorText: "Permission denied on target folder",
        isConsumed: false,
        createdAt: "",
        updatedAt: ""
      }
    ];
    let clearedFinishedUploads = false;
    renderFloatingProgressTray(
      trayEl as unknown as HTMLElement,
      uploads,
      asyncOps,
      vi.fn(),
      undefined,
      {
        onClearFinishedUploads: () => {
          clearedFinishedUploads = true;
        }
      }
    );
    expect(trayEl.querySelector('[data-op-error="1"]')!.textContent).toContain("Permission denied on target folder");
    expect(trayEl.querySelector('[data-upload-remove="u-fail"]')).not.toBeNull();
    trayEl.querySelector('[data-tray-action="clear-finished-uploads"]')!.click();
    expect(clearedFinishedUploads).toBe(true);
    expect(cancelSpy).not.toHaveBeenCalled();

    const controller = new DocSpaceWorkspaceController();
    const ctrlInternal = controller as unknown as {
      api: DocSpaceApiClient;
      currentUser: UserProfile | null;
      trayEl: HTMLElement | null;
      dismissedOpIds: Set<string>;
      pollAsyncOperationsOnce: () => Promise<void>;
      applyBootstrapBranding: (bs: BootstrapStatus) => void;
    };
    const api = ctrlInternal.api;
    const downloadZipSpy = vi.spyOn(api, "downloadAuthenticatedFile").mockResolvedValue(undefined);
    let opStatus: "running" | "completed" = "running";
    vi.spyOn(api, "listAsyncOperations").mockImplementation(async () => [
      {
        id: "zip-1",
        opType: "archive_zip",
        status: opStatus,
        progress: opStatus === "completed" ? 100 : 35,
        resultUrl: opStatus === "completed" ? "/api/v1/ops/zip-1/download" : "",
        errorText: "",
        isConsumed: false,
        createdAt: "",
        updatedAt: ""
      }
    ]);
    ctrlInternal.currentUser = makeUser();
    ctrlInternal.trayEl = trayEl as unknown as HTMLElement;
    await ctrlInternal.pollAsyncOperationsOnce();
    ctrlInternal.dismissedOpIds.add("zip-1");
    opStatus = "completed";
    await ctrlInternal.pollAsyncOperationsOnce();
    expect(downloadZipSpy).toHaveBeenCalledWith("/api/v1/ops/zip-1/download", "docspace_bundle.zip");

    ctrlInternal.applyBootstrapBranding({
      isInitialized: true,
      portalTitle: "企业协作空间",
      brandName: "WebOffice",
      defaultLocale: "zh-CN",
      tfaMode: "none"
    });
    setLocale("en-US");
    ctrlInternal.applyBootstrapBranding({
      isInitialized: true,
      portalTitle: "企业协作空间",
      brandName: "WebOffice",
      defaultLocale: "zh-CN",
      tfaMode: "none"
    });
    expect(activeEnv.doc.title).toBe("企业协作空间");

    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ data: [] }) })));
    activeEnv.doc.title = "TopSecretMerger.docx";
    const authBox = activeEnv.doc.createElement("div");
    activeEnv.doc.body.appendChild(authBox);
    renderAuthGatewayView(
      authBox as unknown as HTMLElement,
      api,
      { isInitialized: true, portalTitle: "SecPortal", brandName: "SecBrand", defaultLocale: "en-US", tfaMode: "none" },
      "",
      false,
      { onAuthenticated: () => undefined, onExternalLinkUnlocked: () => undefined }
    );
    expect(activeEnv.doc.title).toBe("SecPortal");

    vi.spyOn(api, "request").mockImplementation(async (method, path) => {
      if (method === "GET" && path === "/api/v1/portal/settings") {
        return { portalTitle: "InitialTitle", allowExternalShare: true, passwordMinLen: 8, tfaMode: "none" } as never;
      }
      return {} as never;
    });
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ data: {} }) })));
    const settingsBox = activeEnv.doc.createElement("div");
    activeEnv.doc.body.appendChild(settingsBox);
    await renderPortalSettingsPanel(settingsBox as unknown as HTMLElement, api, makeUser(), "customization");
    const portalTitleInput = settingsBox.querySelector("input.ds-input")!;
    portalTitleInput.value = "   ";
    settingsBox.querySelector("button.ds-btn-primary")!.click();
    expect(settingsBox.querySelector(".ds-auth-error")!.textContent.length).toBeGreaterThan(0);
    portalTitleInput.value = "Updated Hub Title";
    settingsBox.querySelector("button.ds-btn-primary")!.click();
    await flushAsyncTicks(5);
    expect(activeEnv.doc.title).toBe("Updated Hub Title");

    initSavedWorkspaceTheme();
    activeEnv.setStorageThrow(true);
    activeEnv.mediaQuery.matches = true;
    applyWorkspaceTheme("system");
    expect(getSavedWorkspaceThemeMode()).toBe("system");
    expect(getResolvedWorkspaceTheme()).toBe("dark");
    activeEnv.mediaQuery.triggerChange(false);
    expect(getResolvedWorkspaceTheme()).toBe("light");
    activeEnv.mediaQuery.triggerChange(true);
    expect(getResolvedWorkspaceTheme()).toBe("dark");

    activeEnv.setStorageThrow(false);
    activeEnv.dispatchWindowEvent(createR14Event("storage", { key: "ds_theme_mode", newValue: "light" }));
    expect(getResolvedWorkspaceTheme()).toBe("light");

    vi.spyOn(api, "downloadFileBytesForEditor").mockResolvedValue(new Uint8Array([137, 80, 78, 71]));
    vi.spyOn(api, "openEditorSession").mockResolvedValue({
      fileId: "wm-img",
      title: "conf.png",
      componentKind: "binary",
      mode: "view",
      permissions: { edit: false, download: false, print: false, copy: false, review: false, comment: false, fillForms: false },
      watermarkText: "CONFIDENTIAL-USER"
    } as never);
    await openMediaOrCodePreviewModal({
      api,
      file: makeFileEntry({ id: "wm-img", title: "conf.png", ext: "png", capabilities: makeCaps({ canDownload: false }) })
    });
    const wmLayer = activeEnv.doc.querySelector(".ds-preview-watermark-layer")!;
    expect(wmLayer.style.cssText).toContain("print-color-adjust:exact");
    const lightCss = wmLayer.style.cssText;
    applyWorkspaceTheme("dark");
    const darkCss = wmLayer.style.cssText;
    expect(darkCss).not.toBe(lightCss);
    activeEnv.dispatchWindowEvent(createR14Event("beforeprint"));
    expect(wmLayer.style.cssText).toContain(encodeURIComponent("rgba(30,41,59,0.20)"));
    activeEnv.dispatchWindowEvent(createR14Event("afterprint"));
    expect(wmLayer.style.cssText).toBe(darkCss);
  });
});
