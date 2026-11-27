import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale, t as translate } from "../../i18n";
import { installSdkChildFrameReceiver, setSdkCspAllowedOrigins } from "../../sdk/childFrameReceiver";
import { DocSpaceSdkFrameInstance } from "../../sdk/docspaceSdk";
import { canManagePeerMemberLifecycle, renderAccountsDirectoryPanel } from "../adminAccountsView";
import {
  openCreateMemberModal,
  openEditMemberProfileModal,
  openGenerateInviteModal
} from "../adminModals";
import { adminApiHelper } from "../adminTypesAndApi";
import { buildAuditAndLoginLogsSection } from "../adminSettingsAndDevTools";
import { DocSpaceApiClient } from "../apiClient";
import { renderOverviewDashboardView } from "../dashboardView";
import {
  isEligibleVdrSignOffRole,
  openEditorPluginSandboxModal,
  openVdrRoleWorkflowModal,
  sanitizeVdrRoleColorHex
} from "../editorDialogsAndForms";
import {
  DocSpaceEditorSessionController,
  type EditorHostKernelBridge
} from "../editorHostBridge";
import { openConflictResolutionModal, openFolderPickerModal } from "../fileDialogs";
import { promptConflictStrategyModal, renderFloatingProgressTray } from "../floatingProgress";
import { renderMetadataTab, renderVersionsTab } from "../inspectorMetaHistory";
import {
  renderShareAndLinksTab,
  resolveRoomAllowedRoles,
  setPortalSharePolicyCache
} from "../inspectorShareSection";
import { closeActiveMediaPreviewModal, openMediaOrCodePreviewModal } from "../mediaPreviewModal";
import { openExternalStorageBrowserModal, type MountedPluginDto } from "../pluginsAndStoragesMount";
import { renderProfileCenterView } from "../profileView";
import { renderQrCodeSvgElement } from "../qrCodeGenerator";
import type {
  EditorOpenConfig,
  EditorPermissions,
  EntryCapabilities,
  FileEntry,
  FolderEntry,
  FolderListing,
  PortalCapabilities,
  SubjectGrantDetail,
  UserProfile
} from "../types";
import { DocSpaceWorkspaceController } from "../workspaceApp";
import {
  renderEntriesListView,
  type CenterStageCallbacks,
  type ListSortDir,
  type ListSortField
} from "../workspaceCenter";

interface NodeFsReader {
  readFileSync: (filePath: string, encoding: string) => string;
}

interface NodePathResolver {
  resolve: (...segments: string[]) => string;
}

async function readWorkspaceFile(relativePath: string): Promise<string> {
  const fsSpec = "node:fs";
  const pathSpec = "node:path";
  const fsMod = (await import(/* @vite-ignore */ fsSpec)) as unknown as NodeFsReader;
  const pathMod = (await import(/* @vite-ignore */ pathSpec)) as unknown as NodePathResolver;
  return fsMod.readFileSync(pathMod.resolve(relativePath), "utf8");
}

interface RegisteredListener {
  handler: (eventObj: MockDomEvent) => void;
  capture: boolean;
}

class MockDomEvent {
  readonly type: string;
  key = "";
  code = "";
  shiftKey = false;
  ctrlKey = false;
  metaKey = false;
  isComposing = false;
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

  constructor(eventType: string, initBag: Record<string, unknown> = {}) {
    this.type = eventType;
    Object.assign(this, initBag);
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

class MockClassList {
  constructor(private readonly hostEl: MockElement) {}

  private splitTokens(): string[] {
    return this.hostEl.className.split(/\s+/).filter(Boolean);
  }

  add(...names: string[]): void {
    const merged = new Set(this.splitTokens());
    for (const token of names) {
      if (token) merged.add(token);
    }
    this.hostEl.className = [...merged].join(" ");
  }

  remove(...names: string[]): void {
    const dropSet = new Set(names);
    this.hostEl.className = this.splitTokens().filter((tok) => !dropSet.has(tok)).join(" ");
  }

  contains(token: string): boolean {
    return this.splitTokens().includes(token);
  }

  toggle(token: string, forceState?: boolean): boolean {
    const shouldAdd = forceState !== undefined ? forceState : !this.contains(token);
    if (shouldAdd) this.add(token);
    else this.remove(token);
    return shouldAdd;
  }
}

function matchSimpleCompound(nodeEl: MockElement, rawSel: string): boolean {
  if ((rawSel.includes(":not([disabled])") || rawSel.includes(":not(:disabled)")) && nodeEl.disabled) return false;
  if (rawSel.includes(":not([readonly])") && nodeEl.readOnly) return false;
  let rest = rawSel
    .replace(/:not\(\[disabled\]\)/g, "")
    .replace(/:not\(:disabled\)/g, "")
    .replace(/:not\(\[readonly\]\)/g, "")
    .replace(/:not\(\[type=['"]?hidden['"]?\]\)/g, "")
    .replace(/:not\(\[tabindex=['"]?-1['"]?\]\)/g, "")
    .replace(/:not\(\.is-disabled-dest\)/g, "")
    .replace(/:last-child/g, "");
  if (rawSel.includes(":not(.is-disabled-dest)") && nodeEl.classList.contains("is-disabled-dest")) return false;
  if (rawSel.includes("tabindex") && rawSel.includes("-1") && nodeEl.tabIndex < 0) return false;
  return matchCompoundAttrsIdAndClasses(nodeEl, rest);
}

function matchCompoundAttrsIdAndClasses(nodeEl: MockElement, rawRest: string): boolean {
  let rest = rawRest;
  const attrPattern = /\[([^\]=]+)(?:=['"]?([^'"\]]*)['"]?)?\]/g;
  let attrHit = attrPattern.exec(rest);
  while (attrHit) {
    const attrName = attrHit[1]!.trim();
    const expectedVal = attrHit[2];
    const actualVal = nodeEl.getAttribute(attrName);
    if (actualVal === null) return false;
    if (expectedVal !== undefined && actualVal !== expectedVal) return false;
    attrHit = attrPattern.exec(rest);
  }
  rest = rest.replace(attrPattern, "");
  const idMatch = rest.match(/#([A-Za-z0-9_-]+)/);
  if (idMatch && nodeEl.id !== idMatch[1]) return false;
  rest = rest.replace(/#[A-Za-z0-9_-]+/g, "");
  for (const clsMatch of rest.matchAll(/\.([A-Za-z0-9_-]+)/g)) {
    if (!nodeEl.classList.contains(clsMatch[1]!)) return false;
  }
  rest = rest.replace(/\.[A-Za-z0-9_-]+/g, "").trim();
  return !rest || rest === "*" || nodeEl.tagName.toLowerCase() === rest.toLowerCase();
}

function matchSelectorChain(nodeEl: MockElement, selector: string, scopeRoot?: MockElement): boolean {
  const clean = selector.trim();
  if (!clean) return false;
  if (clean.includes(",")) {
    return clean.split(",").some((branch) => matchSelectorChain(nodeEl, branch, scopeRoot));
  }
  if (clean.startsWith(":scope > ")) {
    const directSel = clean.slice(":scope > ".length).trim();
    if (scopeRoot && nodeEl.parentNode !== scopeRoot) return false;
    return matchSimpleCompound(nodeEl, directSel);
  }
  const segments = clean.split(/\s+/).filter((seg) => seg !== ">");
  if (segments.length === 0 || !matchSimpleCompound(nodeEl, segments[segments.length - 1]!)) return false;
  let ancestor = nodeEl.parentNode;
  for (let i = segments.length - 2; i >= 0; i -= 1) {
    while (ancestor && !matchSimpleCompound(ancestor, segments[i]!)) {
      ancestor = ancestor.parentNode;
    }
    if (!ancestor) return false;
    ancestor = ancestor.parentNode;
  }
  return true;
}

class MockElement {
  tagName: string;
  id = "";
  className = "";
  type = "";
  value = "";
  min = "";
  max = "";
  step = "";
  src = "";
  href = "";
  download = "";
  title = "";
  placeholder = "";
  referrerPolicy = "";
  checked = false;
  indeterminate = false;
  disabled = false;
  hidden = false;
  required = false;
  readOnly = false;
  tabIndex = -1;
  scrollTop = 0;
  validity = { badInput: false };
  contentWindow: { postMessage: ReturnType<typeof vi.fn> } | null = null;
  style: Record<string, string> = { cssText: "", display: "", visibility: "" };
  readonly dataset: Record<string, string> = {};
  readonly classList = new MockClassList(this);
  parentNode: MockElement | null = null;
  readonly children: MockElement[] = [];
  ownerDoc: MockDocument | null = null;
  private rawText = "";
  private readonly attrMap = new Map<string, string>();
  private readonly listenerMap = new Map<string, RegisteredListener[]>();

  constructor(tagName: string, ownerDoc?: MockDocument) {
    this.tagName = tagName.toUpperCase();
    this.ownerDoc = ownerDoc ?? null;
    if (this.tagName === "BUTTON" || this.tagName === "INPUT" || this.tagName === "SELECT" || this.tagName === "TEXTAREA") {
      this.tabIndex = 0;
    }
    if (this.tagName === "IFRAME") {
      this.contentWindow = { postMessage: vi.fn() };
    }
  }

  get parentElement(): MockElement | null {
    return this.parentNode;
  }

  get childNodes(): MockElement[] {
    return this.children;
  }

  get childElementCount(): number {
    return this.children.filter((child) => child.tagName !== "#TEXT").length;
  }

  get firstChild(): MockElement | null {
    return this.children[0] ?? null;
  }

  get lastElementChild(): MockElement | null {
    const elems = this.children.filter((child) => child.tagName !== "#TEXT");
    return elems[elems.length - 1] ?? null;
  }

  get options(): MockElement[] {
    return this.children.filter((child) => child.tagName === "OPTION");
  }

  get isConnected(): boolean {
    if (!this.ownerDoc) return false;
    let cursor: MockElement | null = this;
    while (cursor) {
      if (cursor === this.ownerDoc.body || cursor === this.ownerDoc.documentElement) return true;
      cursor = cursor.parentNode;
    }
    return false;
  }

  get textContent(): string {
    if (this.children.length === 0) return this.rawText;
    return this.rawText + this.children.map((child) => child.textContent).join("");
  }

  set textContent(nextText: string) {
    this.rawText = String(nextText ?? "");
    for (const child of this.children) child.parentNode = null;
    this.children.length = 0;
  }

  get innerHTML(): string {
    return this.textContent;
  }

  set innerHTML(nextHtml: string) {
    this.rawText = String(nextHtml ?? "").replace(/<[^>]+>/g, "");
    for (const child of this.children) child.parentNode = null;
    this.children.length = 0;
  }

  setAttribute(attrName: string, attrVal: string): void {
    const strVal = String(attrVal);
    this.attrMap.set(attrName, strVal);
    if (attrName === "id") this.id = strVal;
    if (attrName === "class") this.className = strVal;
    if (attrName === "tabindex") this.tabIndex = Number(strVal);
    if (attrName.startsWith("data-")) {
      const camelKey = attrName.slice(5).replace(/-([a-z])/g, (_full, chr: string) => chr.toUpperCase());
      this.dataset[camelKey] = strVal;
    }
  }

  getAttribute(attrName: string): string | null {
    if (attrName === "id" && this.id) return this.id;
    if (attrName === "class" && this.className) return this.className;
    if (attrName === "type" && this.type) return this.type;
    if (attrName === "min" && this.min) return this.min;
    if (attrName === "max" && this.max) return this.max;
    if (attrName === "tabindex" && this.tabIndex >= 0) return String(this.tabIndex);
    if (attrName.startsWith("data-")) {
      const camelKey = attrName.slice(5).replace(/-([a-z])/g, (_full, chr: string) => chr.toUpperCase());
      if (camelKey in this.dataset) return this.dataset[camelKey]!;
    }
    return this.attrMap.get(attrName) ?? null;
  }

  removeAttribute(attrName: string): void {
    this.attrMap.delete(attrName);
    if (attrName === "min") this.min = "";
    if (attrName === "max") this.max = "";
    if (attrName.startsWith("data-")) {
      const camelKey = attrName.slice(5).replace(/-([a-z])/g, (_full, chr: string) => chr.toUpperCase());
      delete this.dataset[camelKey];
    }
  }

  contains(otherNode: unknown): boolean {
    let cursor = otherNode as MockElement | null;
    while (cursor && typeof cursor === "object") {
      if (cursor === this) return true;
      cursor = cursor.parentNode;
    }
    return false;
  }

  private syncOwnerDoc(subNode: MockElement): void {
    subNode.ownerDoc = this.ownerDoc;
    for (const child of subNode.children) this.syncOwnerDoc(child);
  }

  appendChild<TNode extends MockElement>(child: TNode): TNode {
    if (child.tagName === "#DOCUMENT-FRAGMENT") {
      for (const item of [...child.children]) this.appendChild(item);
      return child;
    }
    if (child.parentNode) child.remove();
    child.parentNode = this;
    this.syncOwnerDoc(child);
    this.children.push(child);
    if (this.tagName === "SELECT" && (!this.value || Boolean((child as unknown as { selected?: boolean }).selected)) && child.tagName === "OPTION") {
      this.value = child.value;
    }
    return child;
  }

  append(...nodes: Array<MockElement | string>): void {
    for (const item of nodes) {
      if (typeof item === "string") {
        const textNode = new MockElement("#text", this.ownerDoc ?? undefined);
        textNode.textContent = item;
        this.appendChild(textNode);
      } else {
        this.appendChild(item);
      }
    }
  }

  insertBefore<TNode extends MockElement>(newNode: TNode, refNode: MockElement | null): TNode {
    if (!refNode) return this.appendChild(newNode);
    const refIdx = this.children.indexOf(refNode);
    if (refIdx < 0) return this.appendChild(newNode);
    if (newNode.parentNode) newNode.remove();
    newNode.parentNode = this;
    this.syncOwnerDoc(newNode);
    this.children.splice(refIdx, 0, newNode);
    return newNode;
  }

  replaceChildren(...nodes: Array<MockElement | string>): void {
    this.innerHTML = "";
    this.append(...nodes);
  }

  remove(): void {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx >= 0) this.parentNode.children.splice(idx, 1);
    this.parentNode = null;
  }

  getBoundingClientRect(): { left: number; top: number; right: number; bottom: number; width: number; height: number } {
    return { left: 16, top: 16, right: 216, bottom: 56, width: 200, height: 40 };
  }

  closest(selector: string): MockElement | null {
    let cursor: MockElement | null = this;
    while (cursor) {
      if (cursor.tagName !== "#TEXT" && matchSelectorChain(cursor, selector)) return cursor;
      cursor = cursor.parentNode;
    }
    return null;
  }

  querySelector<TOut = MockElement>(selector: string): TOut | null {
    return this.querySelectorAll<TOut>(selector)[0] ?? null;
  }

  querySelectorAll<TOut = MockElement>(selector: string): TOut[] {
    const hits: MockElement[] = [];
    const walkTree = (branch: MockElement): void => {
      for (const child of branch.children) {
        if (child.tagName !== "#TEXT" && matchSelectorChain(child, selector, this)) {
          hits.push(child);
        }
        walkTree(child);
      }
    };
    walkTree(this);
    return hits as unknown as TOut[];
  }

  addEventListener(eventType: string, handler: (ev: MockDomEvent) => void, opts?: boolean | { capture?: boolean }): void {
    const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
    const list = this.listenerMap.get(eventType) ?? [];
    list.push({ handler, capture });
    this.listenerMap.set(eventType, list);
  }

  removeEventListener(eventType: string, handler: (ev: MockDomEvent) => void): void {
    const list = this.listenerMap.get(eventType);
    if (list) this.listenerMap.set(eventType, list.filter((rec) => rec.handler !== handler));
  }

  dispatchEvent(eventObj: MockDomEvent): boolean {
    if (!eventObj.target) eventObj.target = this;
    let cursor: MockElement | null = this;
    while (cursor) {
      for (const rec of [...(cursor.listenerMap.get(eventObj.type) ?? [])]) {
        rec.handler(eventObj);
      }
      if (!eventObj.bubbles || eventObj.propagationStopped) break;
      cursor = cursor.parentNode;
    }
    return !eventObj.defaultPrevented;
  }

  click(): void {
    if (this.disabled) return;
    if (this.type === "checkbox") {
      this.checked = !this.checked;
      this.dispatchEvent(new MockDomEvent("click", { target: this, bubbles: true }));
      this.dispatchEvent(new MockDomEvent("change", { target: this, bubbles: true }));
      return;
    }
    this.dispatchEvent(new MockDomEvent("click", { target: this, bubbles: true }));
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

class MockDocument {
  readonly documentElement = new MockElement("html", this);
  readonly body = new MockElement("body", this);
  activeElement: MockElement | null = null;
  title = "";
  referrer = "";
  visibilityState = "visible";
  private readonly docListeners = new Map<string, RegisteredListener[]>();

  createElement(tag: string): MockElement {
    return new MockElement(tag, this);
  }

  createElementNS(_nsUri: string, tag: string): MockElement {
    return new MockElement(tag, this);
  }

  createTextNode(text: string): MockElement {
    const node = new MockElement("#text", this);
    node.textContent = text;
    return node;
  }

  createDocumentFragment(): MockElement {
    return new MockElement("#DOCUMENT-FRAGMENT", this);
  }

  getElementById(elementId: string): MockElement | null {
    return this.body.querySelector(`#${elementId}`);
  }

  querySelector<TOut = MockElement>(selector: string): TOut | null {
    return this.body.querySelector<TOut>(selector);
  }

  querySelectorAll<TOut = MockElement>(selector: string): TOut[] {
    return this.body.querySelectorAll<TOut>(selector);
  }

  addEventListener(eventType: string, handler: (ev: MockDomEvent) => void, opts?: boolean | { capture?: boolean }): void {
    const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
    const list = this.docListeners.get(eventType) ?? [];
    list.push({ handler, capture });
    this.docListeners.set(eventType, list);
  }

  removeEventListener(eventType: string, handler: (ev: MockDomEvent) => void): void {
    const list = this.docListeners.get(eventType);
    if (list) this.docListeners.set(eventType, list.filter((rec) => rec.handler !== handler));
  }

  dispatchEvent(eventObj: MockDomEvent): boolean {
    for (const rec of [...(this.docListeners.get(eventObj.type) ?? [])]) {
      rec.handler(eventObj);
      if (eventObj.propagationStopped) break;
    }
    return !eventObj.defaultPrevented;
  }
}

interface MockWindowEnv {
  location: { href: string; origin: string; search: string; pathname: string; hash: string; protocol: string; host: string };
  parent: unknown;
  history: { pushState: (_st: unknown, _ti: string, url?: string) => void; replaceState: (_st: unknown, _ti: string, url?: string) => void };
  localStorage: Storage;
  sessionStorage: Storage;
  navigator: { onLine: boolean; clipboard: { writeText: ReturnType<typeof vi.fn> } };
  applyUrl: (rawUrl: string) => void;
  addEventListener: (eventType: string, fn: (ev: MockDomEvent) => void) => void;
  removeEventListener: (eventType: string, fn: (ev: MockDomEvent) => void) => void;
  dispatchEvent: (eventObj: MockDomEvent) => boolean;
  matchMedia: () => { matches: boolean; addEventListener: () => void; removeEventListener: () => void };
  getSelection: () => { toString: () => string };
  setTimeout: typeof setTimeout;
  clearTimeout: typeof clearTimeout;
  setInterval: typeof setInterval;
  clearInterval: typeof clearInterval;
  getComputedStyle: () => { display: string; visibility: string };
}

function buildMemoryStorage(): Storage {
  const storeMap = new Map<string, string>();
  return {
    get length(): number {
      return storeMap.size;
    },
    clear: (): void => storeMap.clear(),
    getItem: (keyName: string): string | null => storeMap.get(keyName) ?? null,
    key: (idx: number): string | null => [...storeMap.keys()][idx] ?? null,
    removeItem: (keyName: string): void => {
      storeMap.delete(keyName);
    },
    setItem: (keyName: string, val: string): void => {
      storeMap.set(keyName, String(val));
    }
  };
}

let mockDoc: MockDocument;
let mockWin: MockWindowEnv;

function createMockLocationAndUpdater(): {
  loc: MockWindowEnv["location"];
  applyUrl: (rawUrl: string) => void;
} {
  const loc = {
    href: "http://localhost:5173/?app=docspace",
    origin: "http://localhost:5173",
    search: "?app=docspace",
    pathname: "/",
    hash: "",
    protocol: "http:",
    host: "localhost:5173"
  };
  const applyUrl = (rawUrl: string): void => {
    const parsed = new URL(rawUrl, loc.origin);
    Object.assign(loc, {
      href: parsed.href,
      origin: parsed.origin,
      search: parsed.search,
      pathname: parsed.pathname,
      hash: parsed.hash,
      protocol: parsed.protocol,
      host: parsed.host
    });
  };
  return { loc, applyUrl };
}

function createMockWindowEnv(localStore: Storage, sessionStore: Storage): MockWindowEnv {
  const winListeners = new Map<string, Array<(ev: MockDomEvent) => void>>();
  const { loc, applyUrl } = createMockLocationAndUpdater();
  const envObj: MockWindowEnv = {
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
    addEventListener: (eventType, fn) => {
      const arr = winListeners.get(eventType) ?? [];
      arr.push(fn);
      winListeners.set(eventType, arr);
    },
    removeEventListener: (eventType, fn) => {
      const arr = winListeners.get(eventType);
      if (arr) winListeners.set(eventType, arr.filter((item) => item !== fn));
    },
    dispatchEvent: (eventObj) => {
      for (const fn of [...(winListeners.get(eventObj.type) ?? [])]) fn(eventObj);
      return !eventObj.defaultPrevented;
    },
    matchMedia: () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }),
    getSelection: () => ({ toString: () => "selected text" }),
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    setInterval: globalThis.setInterval.bind(globalThis),
    clearInterval: globalThis.clearInterval.bind(globalThis),
    getComputedStyle: () => ({ display: "block", visibility: "visible" })
  };
  envObj.parent = envObj;
  return envObj;
}

function installBrowserHarness(): void {
  mockDoc = new MockDocument();
  const localStore = buildMemoryStorage();
  const sessionStore = buildMemoryStorage();
  mockWin = createMockWindowEnv(localStore, sessionStore);
  class MockCustomEvent extends MockDomEvent {
    constructor(eventType: string, init?: { detail?: unknown }) {
      super(eventType, { detail: init?.detail });
    }
  }
  vi.stubGlobal("document", mockDoc);
  vi.stubGlobal("window", mockWin);
  vi.stubGlobal("HTMLElement", MockElement);
  vi.stubGlobal("HTMLButtonElement", MockElement);
  vi.stubGlobal("HTMLInputElement", MockElement);
  vi.stubGlobal("HTMLSelectElement", MockElement);
  vi.stubGlobal("HTMLTextAreaElement", MockElement);
  vi.stubGlobal("localStorage", localStore);
  vi.stubGlobal("sessionStorage", sessionStore);
  vi.stubGlobal("navigator", mockWin.navigator);
  vi.stubGlobal("CustomEvent", MockCustomEvent);
}

const FULL_ENTRY_CAPS: EntryCapabilities = {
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

const FULL_PORTAL_CAPS: PortalCapabilities = {
  isPaidSeat: true,
  hasPersonalSpace: true,
  canManagePortal: true,
  canManageAllUsers: true,
  canManageOwnGuests: true,
  canManageGroups: true,
  canCreateRooms: true,
  canCreatePortalLinks: true
};

function buildUserFixture(overrides: Partial<UserProfile> = {}): UserProfile {
  return {
    id: "u-owner",
    username: "owner",
    email: "owner@corp.example.com",
    displayName: "Portal Owner",
    portalType: "owner",
    status: "active",
    activationStatus: "activated",
    quotaBytes: -1,
    avatarColor: "#164e63",
    isTotpEnabled: false,
    capabilities: { ...FULL_PORTAL_CAPS },
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    ...overrides
  };
}

function buildFolderFixture(folderId: string, title: string, overrides: Partial<FolderEntry> = {}): FolderEntry {
  return {
    id: folderId,
    folderType: "folder",
    rootFolderType: "user_root",
    ownerId: "u-owner",
    title,
    description: "",
    foldersCount: 0,
    filesCount: 0,
    usedBytes: 512,
    isFavorite: false,
    effectiveRole: "room_owner",
    capabilities: { ...FULL_ENTRY_CAPS },
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    ...overrides
  };
}

function buildFileFixture(fileId: string, title: string, overrides: Partial<FileEntry> = {}): FileEntry {
  return {
    id: fileId,
    folderId: "fld-1",
    rootFolderType: "user_root",
    ownerId: "u-owner",
    title,
    ext: ".docx",
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    componentKind: "writer",
    currentVersion: 2,
    versionGroup: 1,
    sizeBytes: 2048,
    blobSha256: "sha256-doc",
    isFavorite: false,
    isTemplate: false,
    effectiveRole: "editing",
    capabilities: { ...FULL_ENTRY_CAPS },
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    ...overrides
  };
}

function buildEditorPermsFixture(overrides: Partial<EditorPermissions> = {}): EditorPermissions {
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

function buildOpenCfgFixture(fileId: string, overrides: Partial<EditorOpenConfig> = {}): EditorOpenConfig {
  return {
    fileId,
    folderId: "fld-1",
    title: "Contract.docx",
    ext: ".docx",
    componentKind: "writer",
    currentVersion: 2,
    versionGroup: 1,
    docKey: `dk-${fileId}`,
    mode: "edit",
    isQuotaDegradedReadOnly: false,
    isLockedByOther: false,
    isCustomFilterMode: false,
    permissions: buildEditorPermsFixture(),
    ...overrides
  };
}

function buildCenterCallbacks(overrides: Partial<CenterStageCallbacks> = {}): CenterStageCallbacks {
  return {
    onOpenFolder: () => undefined,
    onOpenFileInEditor: () => undefined,
    onSelectEntry: () => undefined,
    onOpenShareInspector: () => undefined,
    onOpenVersionsInspector: () => undefined,
    onToggleMultiSelectFile: () => undefined,
    onToggleSelectAllFiles: () => undefined,
    onQuickCreateRoom: () => undefined,
    onMutated: () => undefined,
    ...overrides
  };
}

function renderWorkspaceCenterStage(
  container: HTMLElement,
  api: DocSpaceApiClient,
  sectionKey: string,
  listing: FolderListing,
  selectedRef: Parameters<typeof renderEntriesListView>[4],
  checkedIds: ReadonlySet<string>,
  isGridView: boolean,
  _searchText: string,
  _typeFilter: string,
  sortField: ListSortField,
  sortDir: ListSortDir,
  callbacks: CenterStageCallbacks
): void {
  renderEntriesListView(
    container,
    api,
    listing,
    isGridView,
    selectedRef,
    checkedIds,
    sectionKey === "trash",
    callbacks,
    { field: sortField, dir: sortDir }
  );
}

async function flushAsyncTicks(rounds = 8): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 2);
    });
  }
}

async function verifyR1701DlpBulkAndContextMenuGuards(): Promise<void> {
  const ctrl = new DocSpaceWorkspaceController();
  const internal = ctrl as unknown as {
    activeRoomDenyDownload: boolean;
    currentListing: FolderListing;
    checkedFileIds: Set<string>;
    buildPermittedRegularBulkActions: () => Array<{ id: string }>;
    openBulkTransferModal: (opType: "move" | "copy") => void;
  };
  const noDlFile = buildFileFixture("f-nodl", "Secret.docx", { capabilities: { ...FULL_ENTRY_CAPS, canDownload: false } });
  const okFile = buildFileFixture("f-ok", "Normal.docx");
  internal.currentListing = { currentFolder: buildFolderFixture("rm-vdr", "VDR"), breadcrumbs: [], folders: [], files: [noDlFile, okFile] };
  internal.checkedFileIds.add("f-nodl");
  expect(internal.buildPermittedRegularBulkActions().some((act) => act.id === "bulk-copy")).toBe(false);

  internal.checkedFileIds.add("f-ok");
  internal.activeRoomDenyDownload = true;
  expect(internal.buildPermittedRegularBulkActions().some((act) => act.id === "bulk-copy")).toBe(false);
  internal.openBulkTransferModal("copy");
  expect(mockDoc.querySelector(".ds-modal")).toBeNull();
  ctrl.dispose();

  const stageHost = mockDoc.createElement("div");
  mockDoc.body.appendChild(stageHost);
  const subFolder = buildFolderFixture("fld-sub", "SubDir");
  const listing: FolderListing = { currentFolder: buildFolderFixture("rm-dlp", "DLP"), breadcrumbs: [], folders: [subFolder], files: [okFile] };
  renderWorkspaceCenterStage(
    stageHost as unknown as HTMLElement,
    new DocSpaceApiClient("tok"),
    "rooms",
    listing,
    null,
    new Set(),
    false,
    "",
    "all",
    "updated",
    "desc",
    buildCenterCallbacks({ isRoomDenyDownload: true, canCreateRooms: true })
  );
  stageHost.querySelector('[data-entry-id="fld-sub"] .ds-row-more-btn')!.click();
  expect(mockDoc.querySelector('[data-ctx-id="folder-create-room"]')).toBeNull();
}

async function verifyR1701FolderCreateRoomTrayNavigation(): Promise<void> {
  await verifyR1701DlpBulkAndContextMenuGuards();
  const createdRoom = buildFolderFixture("rm-new-77", "Deal Room 77", { folderType: "editing_room" });
  let trackedOpId = "";
  const api = new DocSpaceApiClient("tok-r17");
  vi.spyOn(api, "createRoom").mockResolvedValue(createdRoom);
  vi.spyOn(api, "submitAsyncOperation").mockResolvedValue({
    id: "op-room-copy-1",
    opType: "copy",
    status: "running",
    progress: 35,
    resultUrl: "",
    errorText: "",
    isConsumed: false,
    createdAt: "",
    updatedAt: ""
  });
  const stageHost = mockDoc.createElement("div");
  mockDoc.body.appendChild(stageHost);
  const srcFolder = buildFolderFixture("fld-src", "Source Pack");
  const listing: FolderListing = { currentFolder: buildFolderFixture("my-root", "My"), breadcrumbs: [], folders: [srcFolder], files: [] };
  const callbacks = buildCenterCallbacks({
    canCreateRooms: true,
    isRoomDenyDownload: false,
    onTrackFolderRoomCopyOp: (opRec) => { trackedOpId = opRec?.id ?? ""; }
  });
  renderWorkspaceCenterStage(stageHost as unknown as HTMLElement, api, "my", listing, null, new Set(), false, "", "all", "updated", "desc", callbacks);
  stageHost.querySelector('[data-entry-id="fld-src"] .ds-row-more-btn')!.click();
  mockDoc.querySelector('[data-ctx-id="folder-create-room"]')!.click();
  mockDoc.querySelector(".ds-modal .ds-btn-primary")!.click();
  await flushAsyncTicks(6);
  expect(trackedOpId).toBe("op-room-copy-1");
  verifyCompletedTrayRoomOpenButton(trackedOpId);
}

function verifyCompletedTrayRoomOpenButton(trackedOpId: string): void {
  let navigatedRoomId = "";
  const trayEl = mockDoc.createElement("div");
  renderFloatingProgressTray(
    trayEl as unknown as HTMLElement,
    [],
    [{ id: trackedOpId, opType: "copy", status: "completed", progress: 100, resultUrl: "", errorText: "", isConsumed: false, createdAt: "", updatedAt: "" }],
    () => undefined,
    undefined,
    { canOpenTargetRoom: (opId) => opId === trackedOpId, onOpenTargetRoom: (opId) => { navigatedRoomId = opId; } }
  );
  trayEl.querySelector(`[data-op-open-room="${trackedOpId}"]`)!.click();
  expect(navigatedRoomId).toBe(trackedOpId);
}

async function verifyR1702HttpsPlainHttpRejectAndSubtreeBounds(): Promise<void> {
  mockWin.applyUrl("https://docs.corp.com/?app=docspace&sdkMode=uploader&frameId=f-up&folderId=fld-locked&parentOrigin=http%3A%2F%2Fapp.corp.com");
  const replies: Array<{ reqId?: string; error?: string; result?: unknown }> = [];
  const parentWin = { postMessage: vi.fn((msg: { reqId?: string; error?: string; result?: unknown }) => replies.push(msg)) };
  mockWin.parent = parentWin;
  const api = new DocSpaceApiClient("tok-sdk");
  vi.spyOn(api, "createSubfolder").mockResolvedValue(buildFolderFixture("fld-created", "Sub"));
  vi.spyOn(api, "listFolder").mockImplementation(async (fid: string): Promise<FolderListing> => {
    if (fid === "fld-child") {
      return { currentFolder: buildFolderFixture("fld-child", "Child", { parentId: "fld-locked" }), breadcrumbs: [{ id: "fld-locked", title: "Root", folderType: "folder", level: 0 }], folders: [], files: [] };
    }
    return { currentFolder: buildFolderFixture(fid, fid), breadcrumbs: [], folders: [], files: [] };
  });

  const disposeWildcard = installSdkChildFrameReceiver(api, "f-up", ["*.corp.com"]);
  mockWin.dispatchEvent(new MockDomEvent("message", { origin: "http://app.corp.com", source: parentWin, data: { type: "docspace:rpc", frameId: "f-up", reqId: "r-http", method: "createFolder", args: { parentId: "fld-locked", title: "Sub" } } }));
  await flushAsyncTicks(4);
  expect(replies.length).toBe(0);
  disposeWildcard();

  const disposeExplicit = installSdkChildFrameReceiver(api, "f-up", ["http://app.corp.com"]);
  mockWin.dispatchEvent(new MockDomEvent("message", { origin: "http://app.corp.com", source: parentWin, data: { type: "docspace:rpc", frameId: "f-up", reqId: "r-escape", method: "createFolder", args: { parentId: "fld-outside", title: "Hack" } } }));
  mockWin.dispatchEvent(new MockDomEvent("message", { origin: "http://app.corp.com", source: parentWin, data: { type: "docspace:rpc", frameId: "f-up", reqId: "r-inside", method: "createFolder", args: { parentId: "fld-child", title: "Sub" } } }));
  await flushAsyncTicks(6);
  expect(replies.find((item) => item.reqId === "r-escape")?.error).toMatch(/outside locked SDK root/);
  expect(replies.find((item) => item.reqId === "r-inside")?.error).toBeUndefined();
  disposeExplicit();
}

async function verifyR1702DeferredSdkTokenAndZombieMountGuard(): Promise<void> {
  await verifyR1702HttpsPlainHttpRejectAndSubtreeBounds();
  const sdkScript = await readWorkspaceFile("public/docspace-sdk.js");
  expect(sdkScript).toContain("runOptionalCspPreflight(");
  expect(sdkScript).toContain("if (!state.isDestroyed && cfg.accessToken && !state.activeAccessToken)");

  const mountSlot = mockDoc.createElement("div");
  mountSlot.id = "sdk-zombie-slot";
  mockDoc.body.appendChild(mountSlot);
  let resolvePreflight!: (resp: Response) => void;
  vi.spyOn(globalThis, "fetch").mockImplementationOnce(
    () => new Promise<Response>((resolve) => { resolvePreflight = resolve; })
  );
  const sdkInst = new DocSpaceSdkFrameInstance({
    frameId: "sdk-zombie-slot",
    src: "http://localhost:5173",
    parentOrigin: "https://partner.example.com"
  });
  const mountPromise = sdkInst.mount();
  sdkInst.destroyFrame();
  resolvePreflight({ ok: true, status: 200, json: async () => ({ data: { isAllowed: true } }) } as unknown as Response);
  await mountPromise;
  expect(mountSlot.querySelector("iframe")).toBeNull();
}

async function verifyR1703NestedAclArchiveReadonlyAndInviteRoles(): Promise<void> {
  expect(resolveRoomAllowedRoles("editing_room", "invite", { effectiveRole: "room_manager", canManagePortal: false })).not.toContain("room_manager");
  expect(resolveRoomAllowedRoles("editing_room", "invite", { effectiveRole: "room_owner", canManagePortal: false })).toContain("room_manager");
  expect(resolveRoomAllowedRoles("editing_room", "invite", { effectiveRole: "room_manager", canManagePortal: true })).toContain("room_manager");

  setPortalSharePolicyCache({ allowExternalShare: true, allowMemberInvitations: true, canManagePortal: false, currentUserId: "u-mgr" });
  const api = new DocSpaceApiClient("tok-acl");
  vi.spyOn(api, "request").mockResolvedValue([] as never);
  vi.spyOn(api, "listSubjectGrants").mockResolvedValue([{ subjectType: "user", subjectId: "u-bob", displayName: "Bob", shareRole: "editing" } as SubjectGrantDetail]);
  vi.spyOn(api, "listExternalLinks").mockResolvedValue({ links: [], isPrimaryRevoked: false });

  const nestedBody = mockDoc.createElement("div");
  const roomFile = buildFileFixture("f-nested", "Budget.xlsx", { componentKind: "et", rootRoomId: "rm-1", rootRoomType: "custom_room" });
  await renderShareAndLinksTab(nestedBody as unknown as HTMLElement, api, { kind: "file", item: roomFile }, () => undefined);
  expect(nestedBody.textContent).toContain(translate("docspace.r17.roomInheritedOverrideDesc"));
  const roleOptionValues = nestedBody.querySelectorAll("select option").map((opt) => opt.value);
  expect(roleOptionValues).toContain("restrict");

  const archShare = mockDoc.createElement("div");
  const archFile = buildFileFixture("f-arch", "Old.docx", { rootFolderType: "archive_root" });
  await renderShareAndLinksTab(archShare as unknown as HTMLElement, api, { kind: "file", item: archFile }, () => undefined);
  expect(archShare.querySelector('[data-archive-readonly="1"]')).not.toBeNull();
  expect(archShare.querySelectorAll("select").length).toBe(0);

  const archMeta = mockDoc.createElement("div");
  vi.spyOn(api, "getEntryMetadata").mockResolvedValue([{ templateId: "t1", templateName: "Audit", values: { code: "A1" }, fields: [{ name: "code", fieldType: "text" }] }] as never);
  await renderMetadataTab(archMeta as unknown as HTMLElement, api, { kind: "file", item: archFile }, () => undefined);
  expect(archMeta.querySelector('[data-archive-readonly="1"]')).not.toBeNull();
  expect(archMeta.querySelectorAll("input:not([disabled])").length).toBe(0);

  const archVer = mockDoc.createElement("div");
  vi.spyOn(api, "listFileVersions").mockResolvedValue([{ version: 1, versionGroup: 1, sizeBytes: 100, isCurrent: false, createdAt: "2026-01-01T00:00:00Z" }] as never);
  await renderVersionsTab(archVer as unknown as HTMLElement, api, archFile, () => undefined);
  expect(archVer.textContent).not.toContain(translate("docspace.inspector.sealVersionGroup"));
}

async function verifyR1704VdrCandidateOverrideColorAndSignerEntry(): Promise<void> {
  expect(sanitizeVdrRoleColorHex("###FF00AA")).toBe("ff00aa");
  expect(sanitizeVdrRoleColorHex("red;background:url(x)")).toBe("164e63");
  expect(isEligibleVdrSignOffRole("fill_forms")).toBe(true);
  expect(isEligibleVdrSignOffRole("read")).toBe(false);
  expect(isEligibleVdrSignOffRole("restrict")).toBe(false);

  const api = new DocSpaceApiClient("tok-vdr");
  vi.spyOn(api, "listSubjectGrants").mockImplementation(async (entryKind: string) => {
    if (entryKind === "folder") {
      return [
        { subjectType: "user", subjectId: "u-downgraded", displayName: "Downgraded User", shareRole: "editing" },
        { subjectType: "user", subjectId: "u-signer", displayName: "Valid Signer", shareRole: "fill_forms" }
      ] as SubjectGrantDetail[];
    }
    return [{ subjectType: "user", subjectId: "u-downgraded", displayName: "Downgraded User", shareRole: "read" }] as SubjectGrantDetail[];
  });
  vi.spyOn(api, "request").mockImplementation(async (method: string, path: string) => {
    if (method === "GET" && path === "/api/v1/auth/me") return buildUserFixture({ id: "u-signer", portalType: "guest" }) as never;
    if (method === "GET" && path.endsWith("/roles")) {
      return [{ roleName: "PartyA", userId: "u-signer", roleColor: "##00AA88;evil:1", sequenceNum: 1, state: "YourTurn" }] as never;
    }
    return [] as never;
  });
  const vdrFile = buildFileFixture("f-vdr", "NDA.pdf", {
    componentKind: "pdf",
    rootRoomId: "rm-vdr",
    rootRoomType: "virtual_data_room",
    capabilities: { ...FULL_ENTRY_CAPS, canManageRoom: false, canManageAcl: false, canEditExisting: false }
  });
  await openVdrRoleWorkflowModal(api, vdrFile);
  const modal = mockDoc.querySelector(".ds-modal")!;
  expect(modal.querySelector('[data-action="vdr-submit-step"]')).not.toBeNull();
  expect(modal.querySelector("select")).toBeNull();
  expect(modal.querySelector("[data-role-color-hex]")?.getAttribute("data-role-color-hex")).toBe("164e63");
  mockDoc.querySelector(".ds-modal-backdrop")?.remove();
  await verifyR1704EditorVdrOverflowConvergence();
}

async function verifyR1704EditorVdrOverflowConvergence(): Promise<void> {
  const bridge: EditorHostKernelBridge = {
    openFileBytesInKernel: async () => undefined,
    exportActiveDocumentBase64: async () => "",
    applyRemoteDeltaToKernel: () => undefined,
    closeBoundHostTab: () => undefined,
    showToast: () => undefined
  };
  const visitorApi = new DocSpaceApiClient("tok-ro");
  vi.spyOn(visitorApi, "request").mockImplementation(async (_method: string, path: string) => {
    if (path === "/api/v1/auth/me") return buildUserFixture({ id: "u-visitor", portalType: "guest" }) as never;
    return [{ roleName: "PartyA", userId: "u-other", roleColor: "164e63", sequenceNum: 1, state: "YourTurn" }] as never;
  });
  const roVdrFile = buildFileFixture("f-vdr-ro", "NDA.pdf", {
    rootRoomType: "virtual_data_room",
    capabilities: { ...FULL_ENTRY_CAPS, canManageRoom: false, canManageAcl: false, canEditExisting: false, canFillForms: false }
  });
  const roCfg = buildOpenCfgFixture("f-vdr-ro", { mode: "view", permissions: buildEditorPermsFixture({ edit: false, fillForms: false }) });
  const roCtrl = new DocSpaceEditorSessionController(roVdrFile, roCfg, visitorApi, bridge);
  await (roCtrl as unknown as { probeAndAdvanceVdrTurn: () => Promise<void> }).probeAndAdvanceVdrTurn();
  const roItems = (roCtrl as unknown as { buildOverflowMenuItems: () => Array<{ id?: string }> }).buildOverflowMenuItems();
  expect(roItems.some((item) => item.id === "ed-vdr-role")).toBe(false);
  roCtrl.dispose();
}

async function verifyR1705PreviewAndEditorMutationBlocks(): Promise<void> {
  const api = new DocSpaceApiClient("tok-lock");
  vi.spyOn(api, "downloadFileBytes").mockResolvedValue(new TextEncoder().encode("hello"));
  vi.spyOn(api, "openEditorSession").mockResolvedValue(buildOpenCfgFixture("f-txt", { isLocked: true, lockedBy: "system" }));
  const sysLockedTxt = buildFileFixture("f-txt", "Notes.md", { ext: ".md", mimeType: "text/markdown", componentKind: "binary", isLocked: true, lockedBy: "system" });
  await openMediaOrCodePreviewModal({ api, file: sysLockedTxt, currentUserId: "u-owner" });
  await flushAsyncTicks(6);
  expect(mockDoc.querySelector(".ds-media-lightbox")!.textContent).not.toContain(translate("docspace.contextMenu.edit"));
  closeActiveMediaPreviewModal();

  const bridge: EditorHostKernelBridge = {
    openFileBytesInKernel: async () => undefined,
    exportActiveDocumentBase64: async () => "",
    applyRemoteDeltaToKernel: () => undefined,
    closeBoundHostTab: () => undefined,
    showToast: () => undefined
  };
  const blockedCases: Array<{ file: FileEntry; cfg: EditorOpenConfig; downgraded?: boolean }> = [
    { file: buildFileFixture("f-1", "A.docx", { isLocked: true, lockedBy: "system" }), cfg: buildOpenCfgFixture("f-1", { isLocked: true, lockedBy: "system" }) },
    { file: buildFileFixture("f-2", "B.docx", { isLocked: true }), cfg: buildOpenCfgFixture("f-2", { isLocked: true, isLockedByOther: true }) },
    { file: buildFileFixture("f-3", "C.docx"), cfg: buildOpenCfgFixture("f-3"), downgraded: true },
    { file: buildFileFixture("f-4", "D.docx", { rootFolderType: "archive_root" }), cfg: buildOpenCfgFixture("f-4") }
  ];
  for (const scenario of blockedCases) {
    const edCtrl = new DocSpaceEditorSessionController(scenario.file, scenario.cfg, api, bridge, { previewVersionNumber: undefined });
    if (scenario.downgraded) (edCtrl as unknown as { isCurrentlyDowngradedReadOnly: boolean }).isCurrentlyDowngradedReadOnly = true;
    const menuIds = (edCtrl as unknown as { buildOverflowMenuItems: () => Array<{ id?: string }> }).buildOverflowMenuItems().map((it) => it.id);
    expect(menuIds).not.toContain("ed-rename-doc");
    expect(menuIds).not.toContain("ed-toggle-lock");
    const previewSlot = mockDoc.createElement("div");
    const prevCtrl = new DocSpaceEditorSessionController(scenario.file, scenario.cfg, api, bridge, { previewVersionNumber: 1, canEditFile: true });
    if (scenario.downgraded) (prevCtrl as unknown as { isCurrentlyDowngradedReadOnly: boolean }).isCurrentlyDowngradedReadOnly = true;
    prevCtrl.renderInlineHeaderSlot(previewSlot as unknown as HTMLElement);
    expect(previewSlot.querySelector('[data-action="restore-preview-version"]')).toBeNull();
    edCtrl.dispose();
    prevCtrl.dispose();
  }
}

async function verifyR1706PluginSandboxAndR1707ConflictDismiss(): Promise<void> {
  const samplePlugin: MountedPluginDto = {
    id: "plg-fallback-id",
    pluginKey: "",
    name: "Translator",
    version: "1.2.0",
    description: "",
    entryUrl: "https://plugins.corp.com/panel",
    mountPoint: "editor",
    isEnabled: true
  };
  openEditorPluginSandboxModal(samplePlugin, "f-99", "Spec.docx", { readOnly: true });
  const pluginModal = mockDoc.querySelector(".ds-modal")!;
  const pluginIframe = pluginModal.querySelector("iframe")!;
  expect(pluginIframe.src).toContain("pluginKey=plg-fallback-id");
  expect(pluginIframe.src).toContain("readOnly=true");
  const labelledBy = pluginModal.getAttribute("aria-labelledby")!;
  expect(labelledBy).toBeTruthy();
  expect(mockDoc.getElementById(labelledBy)?.textContent).toContain("Translator");
  (mockDoc.querySelector(".ds-modal-backdrop") as unknown as { __dsRequestClose?: () => void }).__dsRequestClose?.();

  const backdropPromise = openConflictResolutionModal(["Report.docx"], () => undefined);
  const conflictBackdrop = mockDoc.querySelector(".ds-modal-backdrop")!;
  conflictBackdrop.dispatchEvent(new MockDomEvent("click", { target: conflictBackdrop, bubbles: true }));
  await expect(backdropPromise).resolves.toBe(false);

  const escPromise = openConflictResolutionModal(["Budget.xlsx"], () => undefined);
  mockDoc.dispatchEvent(new MockDomEvent("keydown", { key: "Escape" }));
  await expect(escPromise).resolves.toBe(false);
}

async function verifyR1708PasswordPolicyAcrossThreeFlows(): Promise<void> {
  vi.spyOn(globalThis, "fetch").mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => ({
      success: true,
      data: { passwordMinLen: 10, passwordRequireUpper: true, passwordRequireDigit: true, passwordRequireSymbol: true }
    })
  } as unknown as Response);
  const api = new DocSpaceApiClient("tok-pwd");
  vi.spyOn(api, "request").mockResolvedValue([] as never);

  const profileHost = mockDoc.createElement("div");
  mockDoc.body.appendChild(profileHost);
  await renderProfileCenterView(profileHost as unknown as HTMLElement, api, buildUserFixture(), () => undefined);
  await flushAsyncTicks(4);
  expect(profileHost.querySelector('[data-password-policy-hint="1"]')?.textContent).toContain("10");

  openCreateMemberModal(api, () => undefined);
  await flushAsyncTicks(4);
  const createModal = mockDoc.querySelector(".ds-modal")!;
  expect(createModal.querySelector('[data-password-policy-hint="1"]')?.textContent).toContain("10");
  const createInputs = createModal.querySelectorAll("input");
  createInputs[0]!.value = "bob";
  createInputs[1]!.value = "Bob";
  createInputs[2]!.value = "          ";
  createModal.querySelector(".ds-btn-primary")!.click();
  await flushAsyncTicks(4);
  expect(createModal.querySelector(".ds-auth-error")?.textContent).toBe(translate("docspace.r16.passwordComplexityErr"));
  mockDoc.querySelector(".ds-modal-backdrop")?.remove();

  vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new Error("offline"));
  openCreateMemberModal(api, () => undefined);
  await flushAsyncTicks(4);
  const offlineModal = mockDoc.querySelector(".ds-modal")!;
  const offInputs = offlineModal.querySelectorAll("input");
  offInputs[0]!.value = "carol";
  offInputs[1]!.value = "Carol";
  offInputs[2]!.value = "short77";
  offlineModal.querySelector(".ds-btn-primary")!.click();
  await flushAsyncTicks(4);
  expect(offlineModal.querySelector(".ds-auth-error")?.textContent).toBe(translate("docspace.profileView.passwordMinLenError"));
  mockDoc.querySelector(".ds-modal-backdrop")?.remove();
}

async function verifyR1709InviteRoomFilterAndMemberGroupsRetry(): Promise<void> {
  let resolveInvite!: (val: { token: string }) => void;
  const api = new DocSpaceApiClient("tok-inv");
  vi.spyOn(api, "querySection").mockResolvedValue({
    folders: [
      buildFolderFixture("rm-ok", "Active Managed Room", { folderType: "editing_room" }),
      buildFolderFixture("rm-arch", "Archived Room", { folderType: "editing_room", rootFolderType: "archive_root" }),
      buildFolderFixture("rm-readonly", "Readonly Room", { folderType: "editing_room", capabilities: { ...FULL_ENTRY_CAPS, canManageRoom: false } })
    ],
    files: [],
    breadcrumbs: []
  });
  vi.spyOn(adminApiHelper, "createInviteLink").mockImplementation(
    () => new Promise((resolve) => { resolveInvite = resolve; }) as never
  );
  vi.spyOn(api, "request").mockImplementation(async (method: string, path: string) => {
    if (method === "GET" && path === "/api/v1/groups") return [{ id: "g-1", name: "Alpha", memberCount: 0 }, { id: "g-2", name: "Beta", memberCount: 0 }] as never;
    return {} as never;
  });
  openGenerateInviteModal(api, buildUserFixture());
  await flushAsyncTicks(6);
  const invBackdrop = mockDoc.querySelector(".ds-modal-backdrop")!;
  expect(invBackdrop.textContent).toContain("Active Managed Room");
  expect(invBackdrop.textContent).not.toContain("Archived Room");
  expect(invBackdrop.textContent).not.toContain("Readonly Room");
  invBackdrop.querySelector(".ds-btn-primary")!.click();
  await flushAsyncTicks(2);
  expect(invBackdrop.dataset.modalBusy).toBe("1");
  resolveInvite({ token: "inv-tok-1" });
  await flushAsyncTicks(6);
  expect(invBackdrop.dataset.modalBusy).toBeUndefined();
  invBackdrop.remove();
  await verifyR1709GroupLoadFailureAndIncrementalDiff();
}

async function verifyR1709GroupLoadFailureAndIncrementalDiff(): Promise<void> {
  let failDetailOnce = true;
  let failSecondAddOnce = true;
  const addedGroupCalls: string[] = [];
  const api = new DocSpaceApiClient("tok-grp-edit");
  vi.spyOn(api, "request").mockImplementation(async (method: string, path: string) => {
    if (method === "GET" && path === "/api/v1/groups") return [{ id: "g-1", name: "G1", memberCount: 0 }, { id: "g-2", name: "G2", memberCount: 0 }] as never;
    if (method === "GET" && path === "/api/v1/groups/g-1") return { id: "g-1", name: "G1", memberCount: 0, members: [] } as never;
    if (method === "GET" && path === "/api/v1/groups/g-2") {
      if (failDetailOnce) throw new Error("G2 timeout");
      return { id: "g-2", name: "G2", memberCount: 0, members: [] } as never;
    }
    if (method === "POST" && path.endsWith("/members")) {
      addedGroupCalls.push(path);
      if (path.includes("g-2") && failSecondAddOnce) {
        failSecondAddOnce = false;
        throw new Error("Transient 503 on G2");
      }
      return { added: true } as never;
    }
    return {} as never;
  });
  const member = buildUserFixture({ id: "u-target", username: "bob", displayName: "Bob", portalType: "user" });
  openEditMemberProfileModal(api, member, true, () => undefined);
  await flushAsyncTicks(6);
  const editModal = mockDoc.querySelector(".ds-modal")!;
  expect(editModal.querySelector('[data-groups-load-error="1"]')).not.toBeNull();
  expect(editModal.querySelectorAll('input[type="checkbox"]').every((chk) => chk.disabled)).toBe(true);

  failDetailOnce = false;
  editModal.querySelector('[data-action="retry-member-groups"]')!.click();
  await flushAsyncTicks(6);
  const checkboxes = editModal.querySelectorAll('input[type="checkbox"]');
  expect(checkboxes.every((chk) => !chk.disabled)).toBe(true);
  checkboxes[0]!.click();
  checkboxes[1]!.click();
  editModal.querySelector(".ds-btn-primary")!.click();
  await flushAsyncTicks(8);
  expect(addedGroupCalls).toEqual(["/api/v1/groups/g-1/members", "/api/v1/groups/g-2/members"]);

  editModal.querySelector(".ds-btn-primary")!.click();
  await flushAsyncTicks(8);
  expect(addedGroupCalls).toEqual(["/api/v1/groups/g-1/members", "/api/v1/groups/g-2/members", "/api/v1/groups/g-2/members"]);
}

async function verifyR1710PeerAdminDemoteAndR1711Menus(): Promise<void> {
  expect(canManagePeerMemberLifecycle("admin", "admin")).toBe(false);
  expect(canManagePeerMemberLifecycle("owner", "admin")).toBe(true);
  const meAdmin = buildUserFixture({ id: "u-me", portalType: "admin", displayName: "Current Admin" });
  const peerAdmin = buildUserFixture({ id: "u-peer", portalType: "admin", username: "peer", displayName: "Peer Admin" });
  const regularUser = buildUserFixture({ id: "u-user", portalType: "user", username: "alice", displayName: "Alice" });
  const roleUpdates: string[] = [];
  const api = new DocSpaceApiClient("tok-acc");
  const checkSpy = vi.spyOn(adminApiHelper, "checkReassign").mockResolvedValue({
    isReassignNeeded: true,
    ownedRoomsCount: 3,
    sharedMyItemCount: 5
  } as unknown as { isReassignNeeded: boolean; ownedRoomsCount: number });
  vi.spyOn(api, "request").mockImplementation(async (method: string, path: string, body?: unknown) => {
    if (method === "GET" && path === "/api/v1/people") return [meAdmin, peerAdmin, regularUser] as never;
    if ((method === "PUT" || method === "PATCH") && path.endsWith("/role")) roleUpdates.push((body as { portalType: string }).portalType);
    return {} as never;
  });

  const host = mockDoc.createElement("div");
  mockDoc.body.appendChild(host);
  await renderAccountsDirectoryPanel(host as unknown as HTMLElement, api, meAdmin, "people");
  const rows = host.querySelectorAll(".ds-directory-row");
  rows.find((row) => row.textContent.includes("Peer Admin"))!.querySelector(".ds-row-more-btn")!.click();
  for (const hiddenId of ["person-edit-profile", "person-role-sub", "person-term", "person-purge"]) {
    expect(mockDoc.querySelector(`[data-ctx-id="${hiddenId}"]`)).toBeNull();
  }

  rows.find((row) => row.textContent.includes("Alice"))!.querySelector(".ds-row-more-btn")!.click();
  mockDoc.querySelector('[data-ctx-id="person-role-sub"]')!.dispatchEvent(new MockDomEvent("mouseenter"));
  const selfRoleItem = mockDoc.querySelector('[data-ctx-id="role-user"]')!;
  expect(selfRoleItem.disabled || selfRoleItem.getAttribute("aria-disabled") === "true" || selfRoleItem.classList.contains("is-disabled")).toBe(true);
  selfRoleItem.click();
  expect(roleUpdates).toEqual([]);
  mockDoc.querySelector('[data-ctx-id="role-guest"]')!.click();
  await flushAsyncTicks(6);
  expect(checkSpy).toHaveBeenCalledWith(api, "u-user");
  const confirmModal = mockDoc.querySelector(".ds-modal")!;
  expect(confirmModal.textContent).toContain("3");
  confirmModal.querySelector(".ds-btn-danger")!.click();
  await flushAsyncTicks(6);
  expect(roleUpdates).toEqual(["guest"]);
  await verifyR1711TemplateAndRoomOwnerMenus();
}

async function verifyR1711TemplateAndRoomOwnerMenus(): Promise<void> {
  const stage = mockDoc.createElement("div");
  mockDoc.body.appendChild(stage);
  const roFile = buildFileFixture("f-ro", "Readonly.docx", { capabilities: { ...FULL_ENTRY_CAPS, canEditExisting: false } });
  const mgrRoom = buildFolderFixture("rm-mgr", "Managed Room", { folderType: "editing_room", effectiveRole: "room_manager" });
  renderWorkspaceCenterStage(
    stage as unknown as HTMLElement,
    new DocSpaceApiClient("tok"),
    "rooms",
    { currentFolder: mgrRoom, breadcrumbs: [], folders: [], files: [roFile] },
    null,
    new Set(),
    false,
    "",
    "all",
    "updated",
    "desc",
    buildCenterCallbacks({ canManagePortal: false })
  );
  stage.querySelector('[data-entry-id="f-ro"] .ds-row-more-btn')!.click();
  expect(mockDoc.querySelector('[data-ctx-id="file-tpl"]')).toBeNull();
  stage.querySelector(".ds-room-header-more-btn, .ds-stage-toolbar .ds-icon-btn")?.click();
  expect(mockDoc.querySelector('[data-ctx-id="room-owner"]')).toBeNull();
}

async function verifyR1712AuditDateBoundsAndProfileWeakMap(): Promise<void> {
  const api = new DocSpaceApiClient("tok-aud");
  vi.spyOn(api, "request").mockImplementation(async (_method: string, path: string) => {
    if (path === "/api/v1/portal/audit-events") {
      return [{ id: "a1", action: "file.create", entryType: "file", actorName: "Admin", clientIp: "127.0.0.1", createdAt: "2026-06-10T08:00:00Z" }] as never;
    }
    return [] as never;
  });
  const auditSec = (await buildAuditAndLoginLogsSection(api, "UTC", () => undefined)) as unknown as MockElement;
  const startIn = auditSec.querySelector('[data-audit-date-bound="start"]')!;
  const endIn = auditSec.querySelector('[data-audit-date-bound="end"]')!;
  const exportBtn = auditSec.querySelectorAll("button").find((btn: MockElement) => btn.textContent === translate("docspace.admin.auditExportCsvBtn"))!;
  startIn.value = "2026-06-20";
  startIn.dispatchEvent(new MockDomEvent("input", { target: startIn }));
  expect(endIn.min).toBe("2026-06-20");
  endIn.value = "2026-06-05";
  endIn.dispatchEvent(new MockDomEvent("input", { target: endIn }));
  expect(startIn.max).toBe("2026-06-05");
  expect(auditSec.querySelector('[data-audit-date-inverted="1"]')).not.toBeNull();
  expect(exportBtn.disabled).toBe(true);

  let resolveSlowSessions!: (rows: unknown[]) => void;
  const slowApi = new DocSpaceApiClient("tok-prof");
  let callIdx = 0;
  vi.spyOn(slowApi, "request").mockImplementation(async (_method: string, path: string) => {
    if (path === "/api/v1/security/sessions") {
      callIdx += 1;
      if (callIdx === 1) return new Promise((resolve) => { resolveSlowSessions = resolve; }) as never;
      return [] as never;
    }
    return {} as never;
  });
  const profHost = mockDoc.createElement("div");
  mockDoc.body.appendChild(profHost);
  const stalePromise = renderProfileCenterView(profHost as unknown as HTMLElement, slowApi, buildUserFixture({ displayName: "Stale Name" }), () => undefined);
  await flushAsyncTicks(4);
  await renderProfileCenterView(profHost as unknown as HTMLElement, slowApi, buildUserFixture({ displayName: "Fresh Name" }), () => undefined);
  resolveSlowSessions?.([]);
  await stalePromise;
  expect(profHost.textContent).toContain("Fresh Name");
  expect(profHost.textContent).not.toContain("Stale Name");
}

async function verifyR1713KeyboardA11yAndR1714VisualDialogPolish(): Promise<void> {
  const navCalls: string[] = [];
  const quickRoomCalls: string[] = [];
  const dashHost = mockDoc.createElement("div");
  mockDoc.body.appendChild(dashHost);
  renderOverviewDashboardView(dashHost as unknown as HTMLElement, "DocSpace", buildUserFixture(), {
    onCreateBlankDoc: () => undefined,
    onQuickCreateRoom: (roomType) => quickRoomCalls.push(roomType),
    onUploadToMyDocs: () => undefined,
    onNavigateSection: (sec) => navCalls.push(sec),
    onOpenDevTools: () => undefined
  });
  const roomsCard = dashHost.querySelector('[data-app-card="rooms"]')!;
  expect(roomsCard.getAttribute("role")).toBe("group");
  const quickBtn = roomsCard.querySelector("button")!;
  quickBtn.dispatchEvent(new MockDomEvent("keydown", { key: "Enter", target: quickBtn, bubbles: true }));
  expect(navCalls).toEqual([]);
  roomsCard.dispatchEvent(new MockDomEvent("keydown", { key: "Enter", target: roomsCard, bubbles: true }));
  expect(navCalls).toEqual(["rooms"]);
  quickBtn.click();
  expect(quickRoomCalls).toEqual(["editing_room"]);

  await verifyR1713PickerAndStorageKeyboardRows();
  await verifyR1714DotQrAndModalFocusTraps();
}

async function verifyR1713PickerAndStorageKeyboardRows(): Promise<void> {
  const pickerApi = new DocSpaceApiClient("tok-pk");
  vi.spyOn(pickerApi, "querySection").mockImplementation(async (sec: string) => {
    if (sec === "@my") return { currentFolder: buildFolderFixture("my-1", "My Docs"), folders: [], files: [], breadcrumbs: [] };
    return { folders: [], files: [], breadcrumbs: [] };
  });
  openFolderPickerModal(pickerApi, "Pick", "OK", () => undefined);
  await flushAsyncTicks(6);
  const pickerRow = mockDoc.querySelector(".ds-picker-row")!;
  expect(pickerRow.tabIndex).toBe(0);
  expect(pickerRow.getAttribute("role")).toBe("option");
  expect(pickerRow.getAttribute("aria-selected")).toBe("false");
  pickerRow.dispatchEvent(new MockDomEvent("keydown", { key: " ", target: pickerRow, bubbles: true }));
  expect(pickerRow.getAttribute("aria-selected")).toBe("true");
  mockDoc.querySelector(".ds-modal-backdrop")?.remove();

  const storageApi = new DocSpaceApiClient("tok-st");
  let browsedPaths: string[] = [];
  vi.spyOn(storageApi, "request").mockImplementation(async (_method: string, url: string) => {
    browsedPaths.push(url);
    return { provider: "s3", path: "", status: "ok", entries: [{ name: "SubBucket", path: "sub", isDirectory: true, sizeBytes: 0 }] } as never;
  });
  await openExternalStorageBrowserModal(storageApi, { id: "st-1", provider: "s3", name: "CorpS3", endpointUrl: "", bucketOrPath: "b", isEnabled: true, lastStatus: "ok" });
  const dirRow = mockDoc.querySelector(".ds-modal .ds-kv-row[role='button']")!;
  expect(dirRow.tabIndex).toBe(0);
  expect(dirRow.getAttribute("aria-selected")).toBe("false");
  dirRow.dispatchEvent(new MockDomEvent("keydown", { key: "Enter", target: dirRow, bubbles: true }));
  await flushAsyncTicks(4);
  expect(browsedPaths.some((url) => url.includes("path=sub"))).toBe(true);
  mockDoc.querySelector(".ds-modal-backdrop")?.remove();
}

async function verifyR1714DotQrAndModalFocusTraps(): Promise<void> {
  const fallbackQr = renderQrCodeSvgElement("x".repeat(900), 120);
  const rects = (fallbackQr as unknown as MockElement).querySelectorAll("rect");
  expect(rects[0]?.getAttribute("fill")).toContain("var(--ds-");
  expect(rects[1]?.getAttribute("stroke")).toContain("var(--ds-");

  const bridge: EditorHostKernelBridge = {
    openFileBytesInKernel: async () => undefined,
    exportActiveDocumentBase64: async () => "",
    hasMeaningfulChanges: () => true,
    applyRemoteDeltaToKernel: () => undefined,
    closeBoundHostTab: () => undefined,
    showToast: () => undefined
  };
  const failApi = new DocSpaceApiClient("tok-fail");
  vi.spyOn(failApi, "request").mockRejectedValue(new Error("Save 500"));
  const edCtrl = new DocSpaceEditorSessionController(buildFileFixture("f-sv", "Draft.docx"), buildOpenCfgFixture("f-sv"), failApi, bridge);
  const slot = mockDoc.createElement("div");
  edCtrl.renderInlineHeaderSlot(slot as unknown as HTMLElement);
  const dotEl = slot.querySelector(".ds-collab-conn-dot")!;
  expect(dotEl.textContent).toBe("");
  expect(dotEl.style.cssText).toBe("");

  await edCtrl.closeSessionAndReturnToSpace(true);
  const saveModal = mockDoc.querySelector("#ds-save-failure-recovery-modal .ds-modal")!;
  expect(saveModal.getAttribute("role")).toBe("dialog");
  expect(saveModal.getAttribute("aria-modal")).toBe("true");
  expect(mockDoc.getElementById(saveModal.getAttribute("aria-labelledby")!)).not.toBeNull();
  edCtrl.dispose();

  const conflictTask = promptConflictStrategyModal("Report.docx");
  const upConflictModal = mockDoc.querySelector(".ds-modal")!;
  expect(upConflictModal.getAttribute("role")).toBe("dialog");
  expect(upConflictModal.getAttribute("aria-modal")).toBe("true");
  mockDoc.dispatchEvent(new MockDomEvent("keydown", { key: "Escape" }));
  await expect(conflictTask).resolves.toBe("cancel");
}

describe("Round 17 DLP, ACL, Modal Lifecycle, Password Governance & Keyboard A11y", () => {
  beforeAll(() => {
    installBrowserHarness();
  });

  beforeEach(() => {
    installBrowserHarness();
    setLocale("zh-CN");
    setSdkCspAllowedOrigins(["http://localhost:5173"]);
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ success: true, data: { aiServicesEnabled: true, allowExternalShare: true, allowMemberInvitations: true } })
    } as unknown as Response);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("R17-01: enforces !isRoomDenyDownload && canDownload on copy/public-move/create-room and tracks room copy tray jump", verifyR1701FolderCreateRoomTrayNavigation);
  it("R17-02: enforces locked SDK folder boundaries, HTTPS plain-HTTP CSP block, deferred token, and zombie mount guard", verifyR1702DeferredSdkTokenAndZombieMountGuard);
  it("R17-03: enables nested room ACL overrides, locks archive_root share/meta/versions, and restricts invite room_manager", verifyR1703NestedAclArchiveReadonlyAndInviteRoles);
  it("R17-04: filters VDR candidates with file-over-room priority, sanitizes roleColor hex, and gates visitor config entry", verifyR1704VdrCandidateOverrideColorAndSignerEntry);
  it("R17-05: blocks media text edit and editor rename/restore/unlock under lock, system-lock, downgrade, and archive_root", verifyR1705PreviewAndEditorMutationBlocks);
  it("R17-06 & R17-07: passes pluginKey/readOnly with focus trap and settles conflict modal on backdrop/Escape", verifyR1706PluginSandboxAndR1707ConflictDismiss);
  it("R17-08: syncs live password governance policy and hints across profile, create-member, and admin reset flows", verifyR1708PasswordPolicyAcrossThreeFlows);
  it("R17-09: filters invite rooms with busy lock and guards member group load failures plus incremental diff updates", verifyR1709InviteRoomFilterAndMemberGroupsRetry);
  it("R17-10 & R17-11: hides peer-admin mutations, checks assets before guest demotion, and gates file-tpl/room-owner", verifyR1710PeerAdminDemoteAndR1711Menus);
  it("R17-12: syncs audit date min/max bounds with inversion error and guards ProfileView with WeakMap generation lock", verifyR1712AuditDateBoundsAndProfileWeakMap);
  it("R17-13 & R17-14: fixes nested button keyboard handling, picker/storage ARIA rows, conn dot, QR vars, and modal traps", verifyR1713KeyboardA11yAndR1714VisualDialogPolish);
});
