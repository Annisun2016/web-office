import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../i18n";
import { installSdkChildFrameReceiver, isSdkRpcMethodAllowedForMode } from "../../sdk/childFrameReceiver";
import { DocSpaceSdkFrameInstance } from "../../sdk/docspaceSdk";
import { DocSpaceApiClient } from "../apiClient";
import {
  isValidApiKeyExpiryDays,
  isValidIpOrCidrEntry,
  renderDeveloperToolsPanel
} from "../devToolsViews";
import { openVdrRoleWorkflowModal } from "../editorDialogsAndForms";
import { openConflictResolutionModal, openFolderPickerModal } from "../fileDialogs";
import { promptConflictStrategyModal } from "../floatingProgress";
import { triggerDirectoryTreeUpload } from "../folderUploadAndTemplates";
import {
  canToggleFileLockWithGuard,
  isFileWriteBlockedByLock,
  renderInspectorDrawer
} from "../inspectorDrawer";
import { renderMetadataTab, renderVersionsTab } from "../inspectorMetaHistory";
import type {
  BootstrapStatus,
  EditorOpenConfig,
  EntryCapabilities,
  FileEntry,
  FileVersionRecord,
  FolderEntry,
  FolderListing,
  PortalCapabilities,
  UserProfile
} from "../types";
import { DocSpaceWorkspaceController, resolveSectionFromLoadedFolder } from "../workspaceApp";
import {
  executeTransferEntriesWithConflictCheck,
  renderEntriesListView,
  type CenterStageCallbacks
} from "../workspaceCenter";

type MutationTickFn = () => void;
const activeMutationListeners = new Set<MutationTickFn>();

function notifyDomMutated(): void {
  if (activeMutationListeners.size === 0) return;
  queueMicrotask(() => {
    for (const listener of [...activeMutationListeners]) listener();
  });
}

function camelToKebabAttr(camelKey: string): string {
  return `data-${camelKey.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`)}`;
}

function kebabToCamelKey(attrName: string): string {
  return attrName.slice(5).replace(/-([a-z])/g, (_all, ch: string) => ch.toUpperCase());
}

class LiteDomElement extends EventTarget {
  readonly tagName: string;
  readonly nodeType: number;
  private textVal = "";
  private readonly attrs = new Map<string, string>();
  readonly childListNodes: LiteDomElement[] = [];
  parentRef: LiteDomElement | null = null;
  readonly style: Record<string, string> = { display: "", visibility: "", userSelect: "", cssText: "" };
  readonly dataset: Record<string, string>;
  readonly classList: {
    add: (...tokens: string[]) => void;
    remove: (...tokens: string[]) => void;
    toggle: (token: string, force?: boolean) => boolean;
    contains: (token: string) => boolean;
  };
  value = "";
  checked = false;
  indeterminate = false;
  disabled = false;
  readOnly = false;
  placeholder = "";
  title = "";
  min = "";
  max = "";
  step = "";
  multiple = false;
  rows = 2;
  tabIndex = -1;
  draggable = false;
  hidden = false;
  isContentEditable = false;
  src = "";
  href = "";
  download = "";
  referrerPolicy = "";
  scrollTop = 0;
  offsetWidth = 120;
  offsetHeight = 32;
  clientWidth = 120;
  clientHeight = 32;
  files: File[] | null = null;
  validity = { badInput: false };
  contentWindow: { postMessage: (msg: unknown, origin: string) => void } | null = null;

  constructor(tag: string, rawText = "", nodeType = 1) {
    super();
    this.tagName = tag.toUpperCase();
    this.nodeType = nodeType;
    this.textVal = rawText;
    this.dataset = createDatasetProxy(this.attrs);
    this.classList = createClassListAdapter(this);
    if (this.tagName === "IFRAME") {
      this.contentWindow = { postMessage: () => undefined };
    }
  }

  get id(): string { return this.attrs.get("id") ?? ""; }
  set id(val: string) { this.setAttribute("id", val); }
  get type(): string { return this.attrs.get("type") ?? ""; }
  set type(val: string) { this.setAttribute("type", val); }
  get className(): string { return this.attrs.get("class") ?? ""; }
  set className(val: string) { this.setAttribute("class", val); }
  getBoundingClientRect(): { top: number; left: number; right: number; bottom: number; width: number; height: number; x: number; y: number; toJSON: () => object } {
    return { top: 0, left: 0, right: 120, bottom: 32, width: 120, height: 32, x: 0, y: 0, toJSON: () => ({}) };
  }
  get parentElement(): LiteDomElement | null { return this.parentRef; }
  get parentNode(): LiteDomElement | null { return this.parentRef; }
  get children(): LiteDomElement[] { return this.childListNodes.filter((nd) => nd.nodeType === 1); }
  get childNodes(): LiteDomElement[] { return [...this.childListNodes]; }
  get firstChild(): LiteDomElement | null { return this.childListNodes[0] ?? null; }
  get childElementCount(): number { return this.children.length; }

  get isConnected(): boolean {
    let cur: LiteDomElement | null = this;
    while (cur) {
      if (cur.tagName === "DOCUMENT" || cur.tagName === "HTML") return true;
      cur = cur.parentRef;
    }
    return false;
  }

  get textContent(): string {
    if (this.nodeType === 3) return this.textVal;
    return this.childListNodes.map((nd) => nd.textContent).join("");
  }

  set textContent(val: string) {
    const str = String(val ?? "");
    if (this.nodeType === 3) {
      this.textVal = str;
      return;
    }
    for (const old of this.childListNodes) old.parentRef = null;
    this.childListNodes.length = 0;
    if (str.length > 0) {
      const txtNode = new LiteDomElement("#text", str, 3);
      txtNode.parentRef = this;
      this.childListNodes.push(txtNode);
    }
    notifyDomMutated();
  }

  get innerHTML(): string { return this.textContent; }
  set innerHTML(val: string) {
    const clean = String(val ?? "").replace(/<[^>]+>/g, " ").trim();
    this.textContent = val === "" ? "" : clean;
  }

  setAttribute(name: string, val: string): void { this.attrs.set(name, String(val)); }
  setAttributeNS(_ns: string, name: string, val: string): void { this.setAttribute(name, val); }
  hasAttribute(name: string): boolean { return this.getAttribute(name) !== null; }
  getAttribute(name: string): string | null {
    if (name === "disabled") return this.disabled ? "" : (this.attrs.get("disabled") ?? null);
    return this.attrs.get(name) ?? null;
  }
  removeAttribute(name: string): void { this.attrs.delete(name); }

  appendChild<TChild extends LiteDomElement>(child: TChild): TChild {
    if (child.tagName === "#FRAGMENT") {
      for (const sub of [...child.childListNodes]) this.appendChild(sub);
      return child;
    }
    child.remove();
    child.parentRef = this;
    this.childListNodes.push(child);
    notifyDomMutated();
    return child;
  }

  append(...nodes: Array<LiteDomElement | string>): void {
    for (const item of nodes) {
      this.appendChild(typeof item === "string" ? new LiteDomElement("#text", item, 3) : item);
    }
  }

  prepend(...nodes: Array<LiteDomElement | string>): void {
    const built = nodes.map((item) => (typeof item === "string" ? new LiteDomElement("#text", item, 3) : item));
    for (let i = built.length - 1; i >= 0; i -= 1) {
      const node = built[i]!;
      node.remove();
      node.parentRef = this;
      this.childListNodes.unshift(node);
    }
    notifyDomMutated();
  }

  replaceChildren(...nodes: Array<LiteDomElement | string>): void {
    for (const old of this.childListNodes) old.parentRef = null;
    this.childListNodes.length = 0;
    this.append(...nodes);
    notifyDomMutated();
  }

  replaceWith(nextNode: LiteDomElement): void {
    const parent = this.parentRef;
    if (!parent) return;
    const idx = parent.childListNodes.indexOf(this);
    if (idx < 0) return;
    nextNode.remove();
    this.parentRef = null;
    nextNode.parentRef = parent;
    parent.childListNodes[idx] = nextNode;
    notifyDomMutated();
  }

  remove(): void {
    if (!this.parentRef) return;
    const siblings = this.parentRef.childListNodes;
    const idx = siblings.indexOf(this);
    if (idx >= 0) siblings.splice(idx, 1);
    this.parentRef = null;
    notifyDomMutated();
  }

  contains(other: LiteDomElement | null): boolean {
    let cur: LiteDomElement | null = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentRef;
    }
    return false;
  }

  focus(): void {
    liteDocState.activeElement = this;
    this.dispatchEvent(new Event("focus"));
  }

  blur(): void {
    if (liteDocState.activeElement === this) liteDocState.activeElement = null;
  }

  scrollIntoView(): void { this.scrollTop = 0; }

  click(): void {
    if (this.disabled) return;
    if (this.tagName === "INPUT" && this.type === "checkbox") {
      this.checked = !this.checked;
      this.indeterminate = false;
      const clickEv = createSyntheticEvent("click", { bubbles: true, cancelable: true });
      const keepGoing = this.dispatchBubblingEvent(clickEv);
      if (keepGoing) this.dispatchBubblingEvent(createSyntheticEvent("change", { bubbles: true }));
      return;
    }
    this.dispatchBubblingEvent(createSyntheticEvent("click", { bubbles: true, cancelable: true }));
  }

  override dispatchEvent(ev: Event): boolean {
    return this.dispatchBubblingEvent(ev);
  }

  dispatchBubblingEvent(ev: Event): boolean {
    let stopFlag = false;
    const origStop = ev.stopPropagation.bind(ev);
    Object.defineProperty(ev, "target", { value: this, configurable: true });
    Object.defineProperty(ev, "stopPropagation", {
      value: () => { stopFlag = true; origStop(); },
      configurable: true
    });
    let cursor: LiteDomElement | null = this;
    while (cursor) {
      super.dispatchEvent.call(cursor, ev);
      if (!ev.bubbles || stopFlag) break;
      cursor = cursor.parentRef;
    }
    return !ev.defaultPrevented;
  }

  closest(selector: string): LiteDomElement | null {
    let cur: LiteDomElement | null = this;
    while (cur && cur.nodeType === 1) {
      if (matchesSelectorGroup(cur, selector)) return cur;
      cur = cur.parentRef;
    }
    return null;
  }

  querySelector(selector: string): LiteDomElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  querySelectorAll(selector: string): LiteDomElement[] {
    const trimmed = selector.trim();
    if (trimmed.startsWith(":scope >")) {
      const rest = trimmed.slice(8).trim();
      return this.children.filter((child) => matchesSelectorGroup(child, rest));
    }
    const found: LiteDomElement[] = [];
    collectMatchingDescendants(this, trimmed, found);
    return found;
  }
}

function createDatasetProxy(attrs: Map<string, string>): Record<string, string> {
  return new Proxy({} as Record<string, string>, {
    get(_target, prop: string): string | undefined {
      return attrs.get(camelToKebabAttr(prop));
    },
    set(_target, prop: string, val: string): boolean {
      attrs.set(camelToKebabAttr(prop), String(val));
      return true;
    },
    deleteProperty(_target, prop: string): boolean {
      attrs.delete(camelToKebabAttr(prop));
      return true;
    },
    ownKeys(): string[] {
      return [...attrs.keys()].filter((key) => key.startsWith("data-")).map(kebabToCamelKey);
    },
    getOwnPropertyDescriptor(_target, prop: string) {
      const attrName = camelToKebabAttr(prop);
      if (!attrs.has(attrName)) return undefined;
      return { configurable: true, enumerable: true, value: attrs.get(attrName) };
    }
  });
}

function createClassListAdapter(el: LiteDomElement) {
  const readSet = (): Set<string> => new Set(el.className.split(/\s+/).filter(Boolean));
  const writeSet = (set: Set<string>): void => { el.className = [...set].join(" "); };
  return {
    add: (...tokens: string[]): void => {
      const cur = readSet();
      for (const tok of tokens) if (tok) cur.add(tok);
      writeSet(cur);
    },
    remove: (...tokens: string[]): void => {
      const cur = readSet();
      for (const tok of tokens) cur.delete(tok);
      writeSet(cur);
    },
    contains: (token: string): boolean => readSet().has(token),
    toggle: (token: string, force?: boolean): boolean => {
      const cur = readSet();
      const next = force !== undefined ? force : !cur.has(token);
      if (next) cur.add(token);
      else cur.delete(token);
      writeSet(cur);
      return next;
    }
  };
}

function matchesSingleCompound(el: LiteDomElement, compound: string): boolean {
  let rem = compound.trim();
  if (!rem || el.nodeType !== 1) return false;
  const notMatch = rem.match(/:not\(([^)]+)\)/);
  if (notMatch) {
    if (matchesSingleCompound(el, notMatch[1]!)) return false;
    rem = rem.replace(notMatch[0], "");
  }
  for (const attrToken of rem.matchAll(/\[([^=\]]+)(?:="([^"]*)")?\]/g)) {
    const actual = el.getAttribute(attrToken[1]!);
    if (actual === null) return false;
    if (attrToken[2] !== undefined && actual !== attrToken[2]) return false;
  }
  rem = rem.replace(/\[[^\]]+\]/g, "");
  const idMatch = rem.match(/#([A-Za-z0-9_-]+)/);
  if (idMatch && el.id !== idMatch[1]) return false;
  rem = rem.replace(/#[A-Za-z0-9_-]+/g, "");
  for (const clsMatch of rem.matchAll(/\.([A-Za-z0-9_-]+)/g)) {
    if (!el.classList.contains(clsMatch[1]!)) return false;
  }
  const tagPart = rem.replace(/\.[A-Za-z0-9_-]+/g, "").trim();
  return !tagPart || tagPart === "*" || el.tagName === tagPart.toUpperCase();
}

function matchesChain(el: LiteDomElement, parts: readonly string[]): boolean {
  if (!matchesSingleCompound(el, parts[parts.length - 1]!)) return false;
  let cur: LiteDomElement | null = el.parentRef;
  for (let i = parts.length - 2; i >= 0; i -= 1) {
    while (cur && !matchesSingleCompound(cur, parts[i]!)) {
      cur = cur.parentRef;
    }
    if (!cur) return false;
    cur = cur.parentRef;
  }
  return true;
}

function matchesSelectorGroup(el: LiteDomElement, rawSelector: string): boolean {
  const groups = rawSelector.split(",").map((seg) => seg.trim()).filter(Boolean);
  for (const grp of groups) {
    const parts = grp.replace(/>/g, " ").split(/\s+/).filter(Boolean);
    if (parts.length > 0 && matchesChain(el, parts)) return true;
  }
  return false;
}

function collectMatchingDescendants(root: LiteDomElement, selector: string, out: LiteDomElement[]): void {
  for (const child of root.children) {
    if (matchesSelectorGroup(child, selector)) out.push(child);
    collectMatchingDescendants(child, selector, out);
  }
}

function createSyntheticEvent(eventType: string, init?: EventInit): Event {
  return new Event(eventType, init);
}

const liteDocState: { activeElement: LiteDomElement | null } = { activeElement: null };

function createLiteLocationAndHistory() {
  const locState = {
    href: "http://localhost:3000/?app=docspace",
    origin: "http://localhost:3000",
    protocol: "http:",
    host: "localhost:3000",
    hostname: "localhost",
    port: "3000",
    search: "?app=docspace",
    pathname: "/"
  };
  const updateUrl = (nextUrl: string): void => {
    const parsed = new URL(nextUrl, locState.origin);
    Object.assign(locState, {
      href: parsed.href,
      origin: parsed.origin,
      protocol: parsed.protocol,
      host: parsed.host,
      hostname: parsed.hostname,
      port: parsed.port,
      search: parsed.search,
      pathname: parsed.pathname
    });
  };
  const historyObj = {
    pushState: (_st: unknown, _title: string, url?: string | URL | null) => { if (url) updateUrl(String(url)); },
    replaceState: (_st: unknown, _title: string, url?: string | URL | null) => { if (url) updateUrl(String(url)); }
  };
  return { locState, historyObj };
}

function installLiteDomGlobals(): void {
  if (typeof document !== "undefined") return;
  const docRoot = new LiteDomElement("DOCUMENT");
  const htmlEl = new LiteDomElement("HTML");
  const bodyEl = new LiteDomElement("BODY");
  htmlEl.appendChild(bodyEl);
  docRoot.appendChild(htmlEl);

  const storageMap = new Map<string, string>();
  const { locState, historyObj } = createLiteLocationAndHistory();
  const docObj = createLiteDocumentObject(docRoot, htmlEl, bodyEl);
  const winObj = Object.assign(new EventTarget(), {
    location: locState,
    document: docObj,
    referrer: "",
    innerWidth: 1280,
    innerHeight: 800,
    history: historyObj,
    localStorage: {
      getItem: (key: string) => storageMap.get(key) ?? null,
      setItem: (key: string, val: string) => { storageMap.set(key, String(val)); },
      removeItem: (key: string) => { storageMap.delete(key); }
    },
    getComputedStyle: (el: LiteDomElement) => ({ display: el.style.display || "block", visibility: el.style.visibility || "visible" }),
    matchMedia: () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }),
    requestAnimationFrame: (cb: () => void) => globalThis.setTimeout(cb, 0),
    getSelection: () => ({ toString: () => "" }),
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    postMessage: () => undefined,
    open: () => null
  });
  Object.assign(winObj, { window: winObj, parent: winObj });
  registerLiteWindowConstructors(winObj, docObj);
}

function createLiteDocumentObject(docRoot: LiteDomElement, htmlEl: LiteDomElement, bodyEl: LiteDomElement) {
  const docEvents = new EventTarget();
  return {
    title: "",
    referrer: "",
    documentElement: htmlEl,
    body: bodyEl,
    get activeElement() { return liteDocState.activeElement ?? bodyEl; },
    createElement: (tag: string) => new LiteDomElement(tag),
    createElementNS: (_ns: string, tag: string) => new LiteDomElement(tag),
    createTextNode: (txt: string) => new LiteDomElement("#text", txt, 3),
    createDocumentFragment: () => new LiteDomElement("#FRAGMENT"),
    getElementById: (id: string) => docRoot.querySelector(`#${id}`),
    querySelector: (sel: string) => bodyEl.querySelector(sel),
    querySelectorAll: (sel: string) => bodyEl.querySelectorAll(sel),
    addEventListener: docEvents.addEventListener.bind(docEvents),
    removeEventListener: docEvents.removeEventListener.bind(docEvents),
    dispatchEvent: docEvents.dispatchEvent.bind(docEvents)
  };
}

class LiteKeyboardEvent extends Event {
  readonly key: string;
  readonly code: string;
  readonly shiftKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly isComposing = false;
  constructor(type: string, init?: { key?: string; code?: string; bubbles?: boolean; cancelable?: boolean; shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean }) {
    super(type, init);
    this.key = init?.key ?? "";
    this.code = init?.code ?? "";
    this.shiftKey = Boolean(init?.shiftKey);
    this.ctrlKey = Boolean(init?.ctrlKey);
    this.metaKey = Boolean(init?.metaKey);
  }
}

class LiteMouseEvent extends Event {
  readonly clientX: number;
  readonly clientY: number;
  readonly shiftKey = false;
  readonly ctrlKey = false;
  readonly metaKey = false;
  constructor(type: string, init?: { bubbles?: boolean; cancelable?: boolean; clientX?: number; clientY?: number }) {
    super(type, init);
    this.clientX = init?.clientX ?? 0;
    this.clientY = init?.clientY ?? 0;
  }
}

class LiteMessageEvent extends Event {
  readonly origin: string;
  readonly source: unknown;
  readonly data: unknown;
  constructor(type: string, init?: { origin?: string; source?: unknown; data?: unknown; bubbles?: boolean; cancelable?: boolean }) {
    super(type, init);
    this.origin = init?.origin ?? "";
    this.source = init?.source ?? null;
    this.data = init?.data ?? null;
  }
}

class LiteMutationObserver {
  private readonly cb: MutationTickFn;
  constructor(cb: MutationTickFn) { this.cb = cb; }
  observe(): void { activeMutationListeners.add(this.cb); }
  disconnect(): void { activeMutationListeners.delete(this.cb); }
}

class LiteWebSocket extends EventTarget {
  static readonly OPEN = 1;
  readonly readyState = 1;
  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onclose: ((ev: Event) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  send(): void { /* noop */ }
  close(): void { /* noop */ }
}

function registerLiteWindowConstructors(winObj: object, docObj: object): void {
  Object.assign(winObj, { WebSocket: LiteWebSocket });
  Object.assign(globalThis, {
    window: winObj,
    document: docObj,
    HTMLElement: LiteDomElement,
    HTMLInputElement: LiteDomElement,
    HTMLButtonElement: LiteDomElement,
    HTMLSelectElement: LiteDomElement,
    HTMLTextAreaElement: LiteDomElement,
    HTMLIFrameElement: LiteDomElement,
    KeyboardEvent: LiteKeyboardEvent,
    MouseEvent: LiteMouseEvent,
    MessageEvent: LiteMessageEvent,
    PopStateEvent: Event,
    MutationObserver: LiteMutationObserver,
    WebSocket: LiteWebSocket
  });
}

function makeFullCaps(overrides: Partial<EntryCapabilities> = {}): EntryCapabilities {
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
    canManageRoom: false,
    ...overrides
  };
}

function makePortalCaps(overrides: Partial<PortalCapabilities> = {}): PortalCapabilities {
  return {
    isPaidSeat: true,
    canManagePortal: false,
    canManageAllUsers: false,
    canManageOwnGuests: false,
    canManageGroups: false,
    canCreateRooms: true,
    canCreatePortalLinks: true,
    hasPersonalSpace: true,
    ...overrides
  };
}

function makeSampleFile(overrides: Partial<FileEntry> = {}): FileEntry {
  return {
    id: "file-1",
    folderId: "folder-1",
    rootFolderType: "user_root",
    ownerId: "owner-1",
    title: "Report.txt",
    ext: "txt",
    mimeType: "text/plain",
    componentKind: "writer",
    currentVersion: 2,
    versionGroup: 1,
    sizeBytes: 1024,
    blobSha256: "sha-1",
    isFavorite: false,
    isTemplate: false,
    effectiveRole: "editing",
    capabilities: makeFullCaps(),
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-02T00:00:00Z",
    ...overrides
  };
}

function makeSampleFolder(overrides: Partial<FolderEntry> = {}): FolderEntry {
  return {
    id: "folder-1",
    parentId: undefined,
    rootFolderType: "user_root",
    ownerId: "owner-1",
    title: "Docs",
    description: "",
    folderType: "folder",
    isPinned: false,
    isFavorite: false,
    usedBytes: 2048,
    filesCount: 1,
    foldersCount: 0,
    effectiveRole: "room_manager",
    capabilities: makeFullCaps({ canManageRoom: true }),
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-02T00:00:00Z",
    ...overrides
  };
}

function makeSampleVersion(overrides: Partial<FileVersionRecord> = {}): FileVersionRecord {
  return {
    fileId: "file-1",
    version: 2,
    versionGroup: 1,
    isCurrent: true,
    sizeBytes: 20,
    blobSha256: "sha-ver",
    comment: "",
    createdBy: "u1",
    createdAt: "2026-01-02T00:00:00Z",
    ...overrides
  };
}

function makeSampleUser(overrides: Partial<UserProfile> = {}): UserProfile {
  return {
    id: "user-1",
    username: "alice",
    email: "alice@corp.com",
    displayName: "Alice",
    portalType: "user",
    status: "active",
    activationStatus: "activated",
    avatarColor: "#2563eb",
    isTotpEnabled: false,
    quotaBytes: 0,
    capabilities: makePortalCaps(),
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    ...overrides
  };
}

function makeBootstrap(): BootstrapStatus {
  return {
    isInitialized: true,
    portalTitle: "Test Space",
    brandName: "DocSpace",
    defaultLocale: "zh-CN",
    tfaMode: "none",
    allowExternalShare: true,
    allowMemberInvitations: true
  };
}

function makeBaseCenterCallbacks(overrides: Partial<CenterStageCallbacks> = {}): CenterStageCallbacks {
  return {
    onOpenFolder: () => undefined,
    onOpenFileInEditor: () => undefined,
    onSelectEntry: () => undefined,
    onOpenShareInspector: () => undefined,
    onOpenVersionsInspector: () => undefined,
    onToggleMultiSelectFile: () => undefined,
    onQuickCreateRoom: () => undefined,
    onMutated: () => undefined,
    ...overrides
  };
}

function clickSidebarInternalSection(): void {
  const findExactBtn = (label: string): HTMLElement | undefined =>
    Array.from(document.querySelectorAll<HTMLElement>(".ds-sidebar button, .ds-sidebar a, .ds-sidebar div"))
      .find((el) => el.children.length <= 2 && (el.textContent ?? "").trim() === label);
  findExactBtn("个人云盘")?.click();
  const targetBtn = findExactBtn("我的文档") ?? findExactBtn("工作台首页");
  targetBtn!.click();
}

async function flushMicrotasks(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
  await new Promise<void>((resolveTick) => {
    setTimeout(resolveTick, 0);
  });
}

interface GlobalWithUmdSdk {
  DocSpace?: {
    SDK?: {
      initViewer: (cfg: Record<string, unknown>) => { destroyFrame: () => void };
    };
  };
}

async function verifyR1501SdkModeAndOpener(): Promise<void> {
  expect(isSdkRpcMethodAllowedForMode("viewer", "openFile")).toBe(true);
  expect(isSdkRpcMethodAllowedForMode("viewer", "getFiles")).toBe(false);
  expect(isSdkRpcMethodAllowedForMode("forms", "getRooms")).toBe(false);
  expect(isSdkRpcMethodAllowedForMode("file-selector", "uploadArrayBuffer")).toBe(false);
  expect(isSdkRpcMethodAllowedForMode("room-selector", "createRoom")).toBe(false);

  const api = new DocSpaceApiClient();
  const uploadSpy = vi.spyOn(api, "uploadFileInChunks").mockResolvedValue(makeSampleFile());
  window.history.replaceState({}, "", "http://localhost:3000/?app=docspace&sdkMode=public-room&frameId=f1");
  const detach = installSdkChildFrameReceiver(api, "f1", ["http://localhost:3000"]);

  window.dispatchEvent(new MessageEvent("message", {
    origin: "http://localhost:3000",
    source: {} as Window,
    data: { type: "docspace:oauth-token", frameId: "f1", accessToken: "evil-tok" }
  }));
  expect(api.getAccessToken()).toBe("");

  const replies: Array<{ reqId?: string; error?: string }> = [];
  vi.spyOn(window, "postMessage").mockImplementation((msg: unknown) => {
    replies.push(msg as { reqId?: string; error?: string });
  });
  const dispatchSelfRpc = (reqId: string, method: string, args: Record<string, unknown>): void => {
    window.dispatchEvent(new MessageEvent("message", {
      origin: "http://localhost:3000",
      source: window,
      data: { type: "docspace:rpc", frameId: "f1", reqId, method, args }
    }));
  };
  dispatchSelfRpc("r-pub", "getFiles", {});
  window.history.replaceState({}, "", "http://localhost:3000/?app=docspace&sdkMode=uploader&frameId=f1");
  dispatchSelfRpc("r-bad-buf", "uploadArrayBuffer", { folderId: "fd-1", buffer: "not-a-buffer" });
  dispatchSelfRpc("r-ok-view", "uploadArrayBuffer", { folderId: "fd-1", buffer: new Uint8Array([1, 2, 3]) });
  await flushMicrotasks(8);
  expect(replies.find((item) => item.reqId === "r-pub")?.error).toContain("public-room");
  expect(replies.find((item) => item.reqId === "r-bad-buf")?.error).toContain("ArrayBuffer");
  expect(uploadSpy).toHaveBeenCalledTimes(1);
  detach();
}

async function verifyR1501bSdkSourceGuard(): Promise<void> {
  const hostSlot = Object.assign(document.createElement("div"), { id: "sdk-slot" });
  document.body.appendChild(hostSlot);
  let readyCount = 0;
  const sdkInst = await new DocSpaceSdkFrameInstance({
    frameId: "sdk-slot",
    src: window.location.origin,
    checkCsp: false,
    onReady: () => { readyCount += 1; }
  }).mount();
  const iframe = hostSlot.querySelector("iframe")!;
  window.dispatchEvent(new MessageEvent("message", {
    origin: window.location.origin,
    source: window,
    data: { type: "docspace:ready", frameId: "sdk-slot" }
  }));
  expect(readyCount).toBe(0);
  window.dispatchEvent(new MessageEvent("message", {
    origin: window.location.origin,
    source: iframe.contentWindow as Window,
    data: { type: "docspace:ready", frameId: "sdk-slot" }
  }));
  expect(readyCount).toBe(1);
  sdkInst.destroyFrame();

  const umdModulePath = "../../../public/" + "docspace-sdk.js";
  await import(/* @vite-ignore */ umdModulePath);
  let umdReady = 0;
  const umdInst = (window as unknown as GlobalWithUmdSdk).DocSpace!.SDK!.initViewer({
    frameId: "sdk-slot",
    src: window.location.origin,
    checkCsp: false,
    onReady: () => { umdReady += 1; }
  });
  window.dispatchEvent(new MessageEvent("message", {
    origin: window.location.origin,
    source: window,
    data: { type: "docspace:ready", frameId: "sdk-slot" }
  }));
  expect(umdReady).toBe(0);
  umdInst.destroyFrame();
}

async function verifyR1502VersionDiffProtection(): Promise<void> {
  const api = new DocSpaceApiClient();
  vi.spyOn(api, "listFileVersions").mockResolvedValue([
    makeSampleVersion({ version: 2, isCurrent: true }),
    makeSampleVersion({ version: 1, isCurrent: false })
  ]);
  vi.spyOn(api, "fetchVersionBytesForPreview").mockImplementation(async (_fid, ver) =>
    new TextEncoder().encode(ver === 1 ? "Alpha line\nOld line" : "Alpha line\nNew line")
  );
  vi.spyOn(api, "openEditorSession").mockResolvedValue(null as unknown as EditorOpenConfig);

  const drawer = document.createElement("aside");
  document.body.appendChild(drawer);
  const restrictedFile = makeSampleFile({ capabilities: makeFullCaps({ canDownload: false }) });
  await renderInspectorDrawer(
    drawer,
    api,
    { kind: "file", item: restrictedFile },
    "versions",
    () => undefined,
    () => undefined,
    undefined,
    { isRoomDenyDownload: true, watermarkLabel: "CONFIDENTIAL-VDR" }
  );
  Array.from(drawer.querySelectorAll("button")).find((btn) => (btn.textContent ?? "").includes("对比"))!.click();
  await flushMicrotasks(10);

  const diffView = document.querySelector<HTMLElement>(".ds-diff-view")!;
  expect(diffView.style.userSelect).toBe("none");
  expect(document.querySelector('[data-watermark-overlay="1"]')).toBeTruthy();
  for (const evType of ["copy", "cut", "dragstart", "contextmenu"]) {
    const syntheticEv = new Event(evType, { bubbles: true, cancelable: true });
    diffView.dispatchEvent(syntheticEv);
    expect(syntheticEv.defaultPrevented).toBe(true);
  }
}

async function verifyR1503SystemAndPeerLock(): Promise<void> {
  const sysLockedFile = makeSampleFile({ isLocked: true, lockedBy: "system", ownerId: "user-1", capabilities: makeFullCaps({ canManageRoom: true }) });
  const peerLockedFile = makeSampleFile({ id: "file-2", isLocked: true, lockedBy: "other-user", ownerId: "other-owner" });
  expect(canToggleFileLockWithGuard(sysLockedFile, "user-1")).toBe(false);
  expect(isFileWriteBlockedByLock(sysLockedFile, "user-1")).toBe(true);
  expect(isFileWriteBlockedByLock(peerLockedFile, "user-1")).toBe(true);
  expect(isFileWriteBlockedByLock(peerLockedFile, "other-owner")).toBe(false);

  const api = new DocSpaceApiClient();
  vi.spyOn(api, "listFileVersions").mockResolvedValue([
    makeSampleVersion({ version: 2, isCurrent: true }),
    makeSampleVersion({ version: 1, isCurrent: false })
  ]);
  const verBody = document.createElement("div");
  await renderVersionsTab(verBody, api, sysLockedFile, () => undefined, { currentUserId: "user-1" });
  expect(verBody.textContent).not.toContain("封存当前修订组");
  expect(verBody.textContent).not.toContain("恢复此版本");

  const stage = document.createElement("div");
  document.body.appendChild(stage);
  renderEntriesListView(
    stage,
    api,
    { folders: [], files: [sysLockedFile], breadcrumbs: [] },
    false,
    null,
    new Set(),
    false,
    makeBaseCenterCallbacks({ isRoomDenyDownload: true, currentUserId: "user-1" })
  );
  stage.querySelector<HTMLElement>(".ds-entry-row")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 20, clientY: 20 }));
  const menuText = document.querySelector(".ds-context-menu")?.textContent ?? "";
  expect(menuText).not.toContain("解锁文件");
  expect(menuText).not.toContain("删除");
}

async function verifyR1504ExternalLinkIsolation(): Promise<void> {
  window.history.replaceState({}, "", "http://localhost:3000/?app=docspace&linkToken=ext-tok-1&folderId=ext-root");
  const ctrl = new DocSpaceWorkspaceController();
  const api = ctrl.getApiClient();
  vi.spyOn(api, "probeBootstrapAndMe").mockResolvedValue({ bootstrap: makeBootstrap(), me: makeSampleUser() });
  vi.spyOn(api, "request").mockResolvedValue([]);
  vi.spyOn(api, "listAsyncOperations").mockResolvedValue([]);
  vi.spyOn(api, "querySection").mockResolvedValue({ currentFolder: makeSampleFolder({ id: "my-root", folderType: "user_root" }), folders: [], files: [], breadcrumbs: [] });
  vi.spyOn(api, "listFolder").mockImplementation(async (fid: string): Promise<FolderListing> => ({
    currentFolder: makeSampleFolder({ id: fid, title: fid === "ext-root" ? "SharedRoot" : "ChildDir" }),
    breadcrumbs: fid === "ext-root"
      ? [{ id: "parent-hidden", title: "SecretParent", folderType: "folder", level: 0 }, { id: "ext-root", title: "SharedRoot", folderType: "folder", level: 1 }]
      : [{ id: "ext-root", title: "SharedRoot", folderType: "folder", level: 0 }, { id: "ext-sub", title: "ChildDir", folderType: "folder", level: 1 }],
    folders: fid === "ext-root" ? [makeSampleFolder({ id: "ext-sub", parentId: "ext-root", title: "ChildDir" })] : [],
    files: []
  }));

  ctrl.mount();
  await flushMicrotasks(14);
  expect(document.querySelector(".ds-breadcrumbs")?.textContent).not.toContain("SecretParent");

  document.querySelector<HTMLElement>(".ds-entry-title-text")!.click();
  await flushMicrotasks(14);
  expect(window.location.search).toContain("subFolderId=ext-sub");

  window.history.replaceState({}, "", "http://localhost:3000/?app=docspace&linkToken=ext-tok-1&folderId=ext-root");
  window.dispatchEvent(new PopStateEvent("popstate"));
  await flushMicrotasks(14);
  expect(document.querySelector(".ds-breadcrumbs")?.textContent).toContain("SharedRoot");

  clickSidebarInternalSection();
  await flushMicrotasks(14);
  expect(api.getExternalLinkCredentials().linkToken).toBe("");
  expect(window.location.search).not.toContain("linkToken=");
  ctrl.dispose();
}

async function verifyR1505VdrReorderMode(): Promise<void> {
  const ctrl = new DocSpaceWorkspaceController();
  const api = ctrl.getApiClient();
  vi.spyOn(api, "probeBootstrapAndMe").mockResolvedValue({ bootstrap: makeBootstrap(), me: makeSampleUser() });
  vi.spyOn(api, "request").mockResolvedValue([]);
  vi.spyOn(api, "listAsyncOperations").mockResolvedValue([]);
  vi.spyOn(api, "querySection").mockResolvedValue({ folders: [], files: [], breadcrumbs: [] });
  const vdrFolder = makeSampleFolder({ id: "vdr-1", folderType: "virtual_data_room", rootFolderType: "virtual_rooms_root", title: "VDR" });
  vi.spyOn(api, "listFolder").mockResolvedValue({
    currentFolder: vdrFolder,
    breadcrumbs: [{ id: "vdr-1", title: "VDR", folderType: "virtual_data_room", level: 0 }],
    folders: [],
    files: [makeSampleFile({ id: "f-a", title: "Alpha.docx" }), makeSampleFile({ id: "f-b", title: "Beta.pdf", componentKind: "pdf" })]
  });
  vi.spyOn(api, "getVdrIndexTree").mockResolvedValue([{ entryId: "f-a", entryType: "file", indexNumber: "1", title: "Alpha.docx", sizeBytes: 120 }]);
  vi.spyOn(api, "getRoomSettings").mockResolvedValue(null as never);
  const reorderSpy = vi.spyOn(api, "reorderVdrEntries").mockRejectedValueOnce(new Error("VDR lock conflict"));

  window.history.replaceState({}, "", "http://localhost:3000/?app=docspace&section=rooms&folderId=vdr-1");
  ctrl.mount();
  await flushMicrotasks(16);

  Array.from(document.querySelectorAll<HTMLButtonElement>(".ds-vdr-toolbar-bar button")).find((btn) => (btn.textContent ?? "").includes("编辑索引顺序"))!.click();
  expect(document.querySelector(".ds-filter-pills-bar")).toBeNull();
  expect(document.querySelector<HTMLInputElement>(".ds-search-input")?.disabled).toBe(true);

  Array.from(document.querySelectorAll<HTMLButtonElement>(".ds-vdr-toolbar-bar button")).find((btn) => (btn.textContent ?? "").includes("保存索引顺序"))!.click();
  await flushMicrotasks(10);
  expect(reorderSpy).toHaveBeenCalledTimes(1);
  expect(document.getElementById("ds-global-toast-host")?.textContent).toContain("VDR lock conflict");

  await ctrl.refreshActiveView();
  expect(document.querySelector(".ds-vdr-toolbar-bar")?.textContent).toContain("编辑索引顺序");
  ctrl.dispose();
}

function stubVdrWorkflowApi(api: DocSpaceApiClient, putAssignments: unknown[]): void {
  let currentRoles = [
    { roleName: "Legal", userId: "u-legal", roleColor: "164e63", sequenceNum: 1, state: "Complete" },
    { roleName: "Finance", userId: "u-fin", roleColor: "164e63", sequenceNum: 2, state: "Waiting" }
  ];
  vi.spyOn(api, "listSubjectGrants").mockResolvedValue([
    { id: "g-acl-1", subjectType: "group", subjectId: "grp-1", shareRole: "fill_forms", displayName: "Audit Group", account: "audit", avatarColor: "#164e63", updatedAt: "2026-01-01T00:00:00Z" }
  ]);
  vi.spyOn(api, "request").mockImplementation(async (method: string, path: string, body?: unknown) => {
    if (path === "/api/v1/auth/me") return makeSampleUser({ id: "u-admin" });
    if (path === "/api/v1/groups/grp-1") {
      return {
        id: "grp-1",
        members: [
          { id: "u-group-active", displayName: "Group Active", username: "gactive", status: "active" },
          { id: "u-group-term", displayName: "Group Terminated", username: "gterm", status: "terminated" }
        ]
      };
    }
    if (method === "GET" && path.endsWith("/roles")) return currentRoles;
    if (method === "PUT" && path.endsWith("/roles")) {
      const payload = body as { assignments: Array<{ roleName: string; userId: string; roleColor: string; sequenceNum: number }> };
      putAssignments.push(payload.assignments);
      currentRoles = payload.assignments.map((item) => ({ ...item, state: item.roleName === "Legal" ? "Complete" : "Waiting" }));
    }
    return [];
  });
}

async function verifyR1506VdrRoleWorkflow(): Promise<void> {
  const api = new DocSpaceApiClient();
  const putAssignments: unknown[] = [];
  stubVdrWorkflowApi(api, putAssignments);

  await openVdrRoleWorkflowModal(api, makeSampleFile({ id: "vdr-f1", capabilities: makeFullCaps({ canManageRoom: true }) }));
  const selectEl = document.querySelector<HTMLSelectElement>(".ds-modal select")!;
  selectEl.value = "u-group-active";
  expect(selectEl.textContent).toContain("Group Active");
  expect(selectEl.textContent).not.toContain("Group Terminated");

  const assignBtn = Array.from(document.querySelectorAll<HTMLButtonElement>(".ds-modal button")).find((btn) => (btn.textContent ?? "").includes("添加角色签批步骤"))!;
  const inputs = document.querySelectorAll<HTMLInputElement>(".ds-modal input");
  inputs[0]!.value = "legal";
  inputs[1]!.value = "1";
  assignBtn.click();
  expect(document.querySelector(".ds-modal .ds-auth-error")?.textContent).toContain("Legal");

  document.querySelector<HTMLButtonElement>('[data-action="vdr-remove-step"]')!.click();
  await flushMicrotasks(10);
  expect(putAssignments.length).toBe(1);
  expect(document.querySelector('[data-vdr-sealed-notice="1"]')).toBeTruthy();
}

async function verifyR1507ConflictModals(): Promise<void> {
  const api = new DocSpaceApiClient();
  vi.spyOn(api, "request").mockResolvedValue({
    conflicts: [
      { fileId: "f1", title: "A.docx", existingFileId: "e1" },
      { fileId: "f2", title: "B.docx", existingFileId: "e2" },
      { fileId: "f3", title: "C.docx", existingFileId: "e3" },
      { fileId: "f4", title: "D.docx", existingFileId: "e4" }
    ]
  });
  const submitSpy = vi.spyOn(api, "submitAsyncOperation").mockRejectedValueOnce(new Error("Target locked"));
  const transferPromise = executeTransferEntriesWithConflictCheck(api, "move", ["f1", "f2", "f3", "f4"], "dest-1", () => undefined);
  await flushMicrotasks(6);

  expect(document.querySelector(".ds-modal")?.textContent).toContain("4");
  document.querySelector<HTMLButtonElement>('[data-conflict-action="overwrite"]')!.click();
  await flushMicrotasks(8);
  expect(submitSpy).toHaveBeenCalledTimes(1);
  expect(document.getElementById("ds-global-toast-host")?.textContent).toContain("Target locked");
  document.querySelector<HTMLButtonElement>('[data-conflict-action="cancel"]')!.click();
  await transferPromise;

  const choicePromise = promptConflictStrategyModal("Dup.docx");
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  expect(await choicePromise).toBe("cancel");

  let calledCount = 0;
  void openConflictResolutionModal(["One.docx"], () => { calledCount += 1; });
  document.querySelector<HTMLButtonElement>('[data-conflict-action="cancel"]')!.click();
  expect(calledCount).toBe(0);
}

function stubFolderPickerApi(
  api: DocSpaceApiClient,
  folderSlow: FolderEntry,
  folderFast: FolderEntry
): (val: FolderListing) => void {
  let resolveSlow!: (val: FolderListing) => void;
  vi.spyOn(api, "querySection").mockImplementation(async (sec: string) => ({
    folders: sec === "rooms" ? [folderSlow, folderFast] : [],
    files: [],
    breadcrumbs: []
  }));
  vi.spyOn(api, "listFolder").mockImplementation((fid: string): Promise<FolderListing> => {
    if (fid === "f-slow") return new Promise<FolderListing>((res) => { resolveSlow = res; });
    if (fid === "f-err") return Promise.reject(new Error("Permission denied on subfolder"));
    return Promise.resolve({
      currentFolder: folderFast,
      breadcrumbs: [{ id: "f-fast", title: "FastDir", folderType: "folder", level: 0 }],
      folders: [makeSampleFolder({ id: "f-err", title: "BrokenChild" })],
      files: []
    });
  });
  return (val: FolderListing) => resolveSlow(val);
}

async function verifyR1508FolderPickerGuards(): Promise<void> {
  const api = new DocSpaceApiClient();
  const folderSlow = makeSampleFolder({ id: "f-slow", title: "SlowDir" });
  const folderFast = makeSampleFolder({ id: "f-fast", title: "FastDir" });
  const triggerSlow = stubFolderPickerApi(api, folderSlow, folderFast);

  let finishSubmit!: () => void;
  openFolderPickerModal(api, "Move", "Confirm", () => new Promise<void>((res) => { finishSubmit = res; }));
  await flushMicrotasks(8);

  const openBtns = document.querySelectorAll<HTMLButtonElement>(".ds-picker-list .ds-picker-row button");
  openBtns[0]!.click();
  openBtns[1]!.click();
  await flushMicrotasks(8);
  triggerSlow({
    currentFolder: folderSlow,
    breadcrumbs: [{ id: "f-slow", title: "SlowDir", folderType: "folder", level: 0 }],
    folders: [makeSampleFolder({ id: "stale-sub", title: "StaleChild" })],
    files: []
  });
  await flushMicrotasks(8);
  expect(document.querySelector(".ds-picker-list")?.textContent).not.toContain("StaleChild");

  document.querySelector<HTMLButtonElement>(".ds-picker-list .ds-picker-row button")!.click();
  await flushMicrotasks(8);
  expect(document.querySelector(".ds-modal .ds-auth-error")?.textContent).toContain("Permission denied on subfolder");

  Array.from(document.querySelectorAll<HTMLButtonElement>(".ds-modal-actions button")).find((btn) => btn.textContent === "Confirm")!.click();
  expect(document.querySelector<HTMLElement>(".ds-modal-backdrop")?.dataset.modalBusy).toBe("1");
  await flushMicrotasks(2);
  finishSubmit();
  await flushMicrotasks(8);
}

async function verifyR1509DirectoryUploadHardening(): Promise<void> {
  const api = new DocSpaceApiClient();
  triggerDirectoryTreeUpload(api, "root-1", async () => undefined);
  const dirInput = document.body.querySelector<HTMLInputElement>('input[type="file"][webkitdirectory]')!;
  dirInput.dispatchEvent(new Event("cancel"));
  expect(document.body.querySelector('input[type="file"][webkitdirectory]')).toBeNull();

  triggerDirectoryTreeUpload(api, "root-1", async () => undefined);
  const secondInput = document.body.querySelector<HTMLInputElement>('input[type="file"][webkitdirectory]')!;
  Object.defineProperty(secondInput, "files", { value: [new File(["x"], ".DS_Store")], configurable: true });
  secondInput.dispatchEvent(new Event("change"));
  expect(document.getElementById("ds-global-toast-host")?.textContent).toContain(".DS_Store");

  window.history.replaceState({}, "", "http://localhost:3000/?app=docspace&sdkMode=uploader&folderId=up-dir");
  const ctrl = new DocSpaceWorkspaceController();
  const ctrlApi = ctrl.getApiClient();
  vi.spyOn(ctrlApi, "probeBootstrapAndMe").mockResolvedValue({ bootstrap: makeBootstrap(), me: makeSampleUser() });
  vi.spyOn(ctrlApi, "request").mockResolvedValue([]);
  vi.spyOn(ctrlApi, "listAsyncOperations").mockResolvedValue([]);
  vi.spyOn(ctrlApi, "querySection").mockResolvedValue({ folders: [], files: [], breadcrumbs: [] });
  vi.spyOn(ctrlApi, "listFolder").mockResolvedValue({ currentFolder: makeSampleFolder({ id: "up-dir" }), folders: [], files: [], breadcrumbs: [] });
  vi.spyOn(ctrlApi, "uploadFileInChunks").mockRejectedValue(new Error("Quota exceeded on file"));

  ctrl.mount();
  await flushMicrotasks(14);
  Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find((btn) => (btn.textContent ?? "").includes("文件夹"))?.click();
  const mountedInput = document.body.querySelector<HTMLInputElement>('input[type="file"][webkitdirectory]')!;
  const realFile = new File(["abc"], "Doc.txt");
  Object.defineProperty(realFile, "webkitRelativePath", { value: "Sub/Doc.txt" });
  Object.defineProperty(mountedInput, "files", { value: [realFile], configurable: true });
  mountedInput.dispatchEvent(new Event("change"));
  await flushMicrotasks(16);
  expect(document.body.textContent).toContain("Quota exceeded on file");
  ctrl.dispose();
}

async function verifyR1510MetadataAndVersionComment(): Promise<void> {
  const api = new DocSpaceApiClient();
  vi.spyOn(api, "listMetadataTemplates").mockResolvedValue([]);
  vi.spyOn(api, "getEntryMetadata").mockResolvedValue([
    {
      templateId: "tpl-1",
      templateName: "Contract Meta",
      isCascade: false,
      fields: [{ id: "fld-1", templateId: "tpl-1", name: "Party", description: "", fieldType: "string", sortOrder: 1, options: [] }],
      values: { "fld-1": "Acme" }
    }
  ]);
  const reqSpy = vi.spyOn(api, "request").mockImplementation(async (_method: string, path: string) => {
    if (path === "/api/v1/auth/me") return makeSampleUser();
    return {};
  });

  const inspector = Object.assign(document.createElement("aside"), { className: "ds-inspector" });
  const metaBody = document.createElement("div");
  inspector.appendChild(metaBody);
  document.body.appendChild(inspector);
  await renderMetadataTab(metaBody, api, { kind: "file", item: makeSampleFile() }, () => undefined);

  const fieldInput = metaBody.querySelector<HTMLInputElement>("input.ds-input")!;
  fieldInput.value = "Updated Party";
  fieldInput.dispatchEvent(new Event("input"));
  expect(inspector.dataset.hasDirtyDraft).toBe("1");

  Array.from(metaBody.querySelectorAll("button")).find((btn) => (btn.textContent ?? "").includes("解绑模板"))!.click();
  expect(reqSpy).not.toHaveBeenCalledWith("DELETE", expect.any(String));
  document.querySelector<HTMLButtonElement>(".ds-modal-backdrop .ds-btn-danger")!.click();
  await flushMicrotasks(8);
  expect(reqSpy).toHaveBeenCalledWith("DELETE", "/api/v1/metadata/file/file-1/bind/tpl-1");

  vi.spyOn(api, "listFileVersions").mockResolvedValue([makeSampleVersion({ version: 2, isCurrent: true })]);
  const verBody = document.createElement("div");
  document.body.appendChild(verBody);
  await renderVersionsTab(verBody, api, makeSampleFile(), () => undefined);
  Array.from(verBody.querySelectorAll("button")).find((btn) => (btn.textContent ?? "").includes("备注"))!.click();
  const commentInput = document.querySelector<HTMLInputElement>(".ds-modal input.ds-input")!;
  commentInput.value = "Signed off";
  commentInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await flushMicrotasks(8);
  expect(reqSpy).toHaveBeenCalledWith("PATCH", "/api/v1/files/file-1/versions/2/comment", { comment: "Signed off" });
}

async function verifyR1511LocationAndTrashRestore(): Promise<void> {
  expect(resolveSectionFromLoadedFolder(makeSampleFolder({ rootFolderType: "archive_root" }), "u1")).toBe("archive");
  expect(resolveSectionFromLoadedFolder(makeSampleFolder({ rootFolderType: "room_templates_root" }), "u1")).toBe("templates");
  expect(resolveSectionFromLoadedFolder(makeSampleFolder({ rootFolderType: "user_root", ownerId: "other-u" }), "u1")).toBe("share");

  const api = new DocSpaceApiClient();
  vi.spyOn(api, "querySection").mockResolvedValue({
    currentFolder: makeSampleFolder({ id: "my-root", folderType: "user_root" }),
    folders: [],
    files: [],
    breadcrumbs: []
  });
  const restoreFileSpy = vi.spyOn(api, "restoreFileFromTrash").mockResolvedValue({ restoredToFallbackRoot: false } as never);

  const drawer = document.createElement("aside");
  document.body.appendChild(drawer);
  const trashedFile = makeSampleFile({ id: "trash-f1", rootFolderType: "trash_root" });
  await renderInspectorDrawer(drawer, api, { kind: "file", item: trashedFile }, "info", () => undefined, () => undefined);

  drawer.querySelector<HTMLButtonElement>('[data-trash-action="restore-to"]')!.click();
  await flushMicrotasks(8);
  document.querySelector<HTMLElement>(".ds-picker-row")!.click();
  Array.from(document.querySelectorAll<HTMLButtonElement>(".ds-modal-actions button")).find((btn) => (btn.textContent ?? "").includes("还原到此处"))!.click();
  await flushMicrotasks(8);
  expect(restoreFileSpy).toHaveBeenCalledWith("trash-f1", "my-root");
  expect(document.getElementById("ds-global-toast-host")?.textContent).toContain("操作已完成");
}

function assertSelectAllIndeterminate(api: DocSpaceApiClient): void {
  const listContainer = document.createElement("div");
  renderEntriesListView(
    listContainer,
    api,
    { folders: [], files: [makeSampleFile({ id: "f1" }), makeSampleFile({ id: "f2", title: "Two.txt" })], breadcrumbs: [] },
    false,
    null,
    new Set(["f1"]),
    false,
    makeBaseCenterCallbacks({ onToggleSelectAllFiles: () => undefined })
  );
  const selectAllChk = listContainer.querySelector<HTMLInputElement>('input[data-ds-select-all="true"]')!;
  expect(selectAllChk.indeterminate).toBe(true);
  expect(selectAllChk.getAttribute("aria-label")).toBeTruthy();
}

async function verifyR1512AndR1513DevToolsAndA11y(): Promise<void> {
  expect(isValidApiKeyExpiryDays("90")).toBe(true);
  expect(isValidApiKeyExpiryDays("3651")).toBe(false);
  expect(isValidApiKeyExpiryDays("30.5")).toBe(false);
  expect(isValidIpOrCidrEntry("10.0.0.0/8")).toBe(true);
  expect(isValidIpOrCidrEntry("2001:db8::/32")).toBe(true);
  expect(isValidIpOrCidrEntry("999.1.1.1/24")).toBe(false);

  const api = new DocSpaceApiClient();
  api.setAccessToken("admin-secret-jwt");
  vi.spyOn(api, "querySection").mockResolvedValue({ folders: [], files: [], breadcrumbs: [] });
  vi.spyOn(api, "request").mockResolvedValue([]);

  const host = document.createElement("div");
  document.body.appendChild(host);
  let pickedSubTab = "";
  await renderDeveloperToolsPanel(host, api, "overview", (sub) => { pickedSubTab = sub; }, makeSampleUser());
  host.querySelector<HTMLElement>('[data-dev-subtab="sdk"]')!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  expect(pickedSubTab).toBe("sdk");

  await renderDeveloperToolsPanel(host, api, "apikeys", () => undefined, makeSampleUser({ capabilities: makePortalCaps({ canManagePortal: false, canCreateRooms: false }) }));
  host.querySelector<HTMLButtonElement>("button.ds-btn-primary")!.click();
  expect(document.querySelector(".ds-modal")?.textContent ?? "").not.toContain("portal:write");
  document.querySelector(".ds-modal-backdrop")?.remove();

  await renderDeveloperToolsPanel(host, api, "sdk", () => undefined, makeSampleUser());
  const linkTokenIn = host.querySelector<HTMLInputElement>('input[type="text"]')!;
  linkTokenIn.value = "public-share-tok";
  linkTokenIn.dispatchEvent(new Event("input"));
  Array.from(host.querySelectorAll("button")).find((btn) => (btn.textContent ?? "").includes("运行实时预览"))!.click();
  const sandboxIframe = host.querySelector<HTMLIFrameElement>("iframe.ds-sdk-sandbox-iframe")!;
  const postSpy = vi.spyOn(sandboxIframe.contentWindow!, "postMessage");
  window.dispatchEvent(new MessageEvent("message", {
    origin: window.location.origin,
    source: sandboxIframe.contentWindow as Window,
    data: { type: "docspace:ready", frameId: "docspace-inline-sandbox" }
  }));
  expect(postSpy).not.toHaveBeenCalled();
  assertSelectAllIndeterminate(api);
}

describe("Round 15 Frontend Worker 2A (R15-01 ~ R15-13)", () => {
  beforeAll(() => { installLiteDomGlobals(); });
  beforeEach(() => {
    document.body.replaceChildren();
    window.history.replaceState({}, "", "http://localhost:3000/?app=docspace");
    setLocale("zh-CN");
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ aiServicesEnabled: true, data: { aiServicesEnabled: true } }),
      text: async () => "{}"
    } as Response);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it("R15-01: enforces SDK mode RPC matrix, top-window opener rejection, and ArrayBuffer validation", verifyR1501SdkModeAndOpener);
  it("R15-01b: verifies ev.source === iframe.contentWindow in both TS SDK and public/docspace-sdk.js", verifyR1501bSdkSourceGuard);
  it("R15-02: enforces anti-copy/cut/drag/contextmenu and mounts watermark in version diff view", verifyR1502VersionDiffProtection);
  it("R15-03: enforces system seal lock, peer lock guards, and duplicate download guard", verifyR1503SystemAndPeerLock);
  it("R15-04: locks external folder breadcrumbs for signed-in users, clears linkToken on section switch, and supports popstate", verifyR1504ExternalLinkIsolation);
  it("R15-05: isolates filters in VDR reorder mode, guards save button errors, and resets snapshot on reload", verifyR1505VdrReorderMode);
  it("R15-06: expands group members excluding terminated users, removes pending steps, and protects Completed VDR roles", verifyR1506VdrRoleWorkflow);
  it("R15-07: handles transfer conflict total count, error recovery, cancel button, and Escape cancel on upload conflict", verifyR1507ConflictModals);
  it("R15-08: guards openFolderPickerModal against stale out-of-order responses, subfolder errors, and submit backdrop close", verifyR1508FolderPickerGuards);
  it("R15-09: cleans up cancelled directory input, warns on ignored system files, and forwards uploader errorMessage", verifyR1509DirectoryUploadHardening);
  it("R15-10: requires confirmation before unbinding metadata, marks dirty drafts, and submits version comments on Enter", verifyR1510MetadataAndVersionComment);
  it("R15-11: aligns archive/template/share sections for open-location and provides restore-to-location in trash inspector", verifyR1511LocationAndTrashRestore);
  it("R15-12 & R15-13: hardens SDK sandbox, API key scopes/CIDR/days, keyboard cards, and indeterminate select-all", verifyR1512AndR1513DevToolsAndA11y);
});
