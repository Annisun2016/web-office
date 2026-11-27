import { afterEach, describe, expect, it, vi } from "vitest";
import type { EtWorksheetData } from "../../engines/EtSpreadsheetCanvas";
import { exportWppSlidesToPptxBytes, importPptxBytesToWppSlides } from "../../engines/PptxCodec";
import type { WppSlideData } from "../../engines/WppPresentationCanvas";
import {
  installSdkChildFrameReceiver,
  isOriginInCspAllowlist,
  resolveTrustedParentOrigin,
  setSdkCspAllowedOrigins
} from "../../sdk/childFrameReceiver";
import { buildIframeEmbedUrl } from "../../sdk/docspaceSdk";
import { DocSpaceApiClient } from "../apiClient";
import { openDownloadAsModal } from "../fileDialogs";
import {
  buildSheetTableElement,
  extractLinesFromHtmlFragment,
  extractLinesFromSheets,
  extractLinesFromSlides
} from "../inspectorMetaHistory";
import { openExternalStorageBrowserModal, type MountedExternalStorageDto } from "../pluginsAndStoragesMount";
import type {
  EntryCapabilities,
  ExternalLinkRecord,
  FileEntry,
  FolderEntry,
  FolderListing,
  UserProfile
} from "../types";
import { DocSpaceWorkspaceController, registerHostEditorOpenHandler } from "../workspaceApp";

interface ListenerEntry {
  fn: (ev: MockEvent) => void;
  capture: boolean;
}

interface MockEvent {
  type: string;
  key?: string;
  code?: string;
  shiftKey?: boolean;
  metaKey?: boolean;
  ctrlKey?: boolean;
  clientX?: number;
  clientY?: number;
  target?: unknown;
  source?: unknown;
  origin?: string;
  data?: unknown;
  detail?: unknown;
  defaultPrevented: boolean;
  preventDefault: () => void;
  stopPropagation: () => void;
  stopImmediatePropagation: () => void;
}

function makeMockEvent(type: string, extra: Partial<MockEvent> = {}): MockEvent {
  const ev: MockEvent = {
    type,
    defaultPrevented: false,
    preventDefault: () => {
      ev.defaultPrevented = true;
    },
    stopPropagation: () => undefined,
    stopImmediatePropagation: () => undefined,
    ...extra
  };
  return ev;
}

class SimpleClassList {
  constructor(private readonly el: SimpleElement) {}

  private list(): string[] {
    return this.el.className.split(/\s+/).filter(Boolean);
  }

  add(...names: string[]): void {
    const set = new Set(this.list());
    for (const item of names) {
      if (item) set.add(item);
    }
    this.el.className = [...set].join(" ");
  }

  remove(...names: string[]): void {
    const rm = new Set(names);
    this.el.className = this.list().filter((tok) => !rm.has(tok)).join(" ");
  }

  contains(name: string): boolean {
    return this.list().includes(name);
  }

  toggle(name: string, force?: boolean): boolean {
    const next = force !== undefined ? force : !this.contains(name);
    if (next) this.add(name);
    else this.remove(name);
    return next;
  }
}

function matchesCompound(el: SimpleElement, compound: string): boolean {
  const withoutNot = compound.replace(/:not\(\[disabled\]\)/g, "");
  if (compound.includes(":not([disabled])") && el.disabled) return false;
  let rest = withoutNot;
  const attrRe = /\[([^\]=]+)(?:=['"]?([^'"\]]*)['"]?)?\]/g;
  let match = attrRe.exec(rest);
  while (match) {
    const attrName = match[1]!.trim();
    const expected = match[2];
    const actual = el.getAttribute(attrName);
    if (actual === null) return false;
    if (expected !== undefined && actual !== expected) return false;
    match = attrRe.exec(rest);
  }
  rest = rest.replace(attrRe, "");
  const idMatch = rest.match(/#([A-Za-z0-9_-]+)/);
  if (idMatch && el.id !== idMatch[1]) return false;
  rest = rest.replace(/#[A-Za-z0-9_-]+/g, "");
  for (const clsMatch of rest.matchAll(/\.([A-Za-z0-9_-]+)/g)) {
    if (!el.classList.contains(clsMatch[1]!)) return false;
  }
  rest = rest.replace(/\.[A-Za-z0-9_-]+/g, "").trim();
  return !rest || rest === "*" || el.tagName.toLowerCase() === rest.toLowerCase();
}

function matchesSelector(el: SimpleElement, selector: string): boolean {
  const clean = selector.trim();
  if (!clean) return false;
  if (clean.includes(",")) {
    return clean.split(",").some((sub) => matchesSelector(el, sub));
  }
  if (clean.startsWith(":scope > ")) {
    return matchesCompound(el, clean.slice(":scope > ".length).trim());
  }
  const parts = clean.split(/\s+/);
  if (!matchesCompound(el, parts[parts.length - 1]!)) return false;
  let cursor = el.parentNode;
  for (let i = parts.length - 2; i >= 0; i -= 1) {
    while (cursor && !matchesCompound(cursor, parts[i]!)) {
      cursor = cursor.parentNode;
    }
    if (!cursor) return false;
    cursor = cursor.parentNode;
  }
  return true;
}

class SimpleElement {
  tagName: string;
  id = "";
  className = "";
  type = "";
  value = "";
  checked = false;
  disabled = false;
  tabIndex = -1;
  max = 100;
  href = "";
  download = "";
  title = "";
  placeholder = "";
  scrollTop = 0;
  offsetWidth = 200;
  offsetHeight = 160;
  style: Record<string, string> = { cssText: "", display: "" };
  readonly dataset: Record<string, string> = {};
  readonly classList = new SimpleClassList(this);
  parentNode: SimpleElement | null = null;
  readonly children: SimpleElement[] = [];
  oncontextmenu: ((ev: MockEvent) => void) | null = null;
  ownerDoc: SimpleDocument | null = null;
  private rawText = "";
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, ListenerEntry[]>();

  constructor(tag: string, ownerDoc?: SimpleDocument) {
    this.tagName = tag.toUpperCase();
    this.ownerDoc = ownerDoc ?? null;
  }

  get isConnected(): boolean {
    if (!this.ownerDoc) return false;
    let cur: SimpleElement | null = this;
    while (cur) {
      if (cur === this.ownerDoc.body) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  get textContent(): string {
    if (this.children.length === 0) return this.rawText;
    return this.rawText + this.children.map((ch) => ch.textContent).join("");
  }

  set textContent(val: string) {
    this.rawText = String(val ?? "");
    this.children.length = 0;
  }

  set innerHTML(val: string) {
    this.rawText = val.replace(/<[^>]+>/g, "");
    for (const ch of this.children) ch.parentNode = null;
    this.children.length = 0;
  }

  get innerHTML(): string {
    return this.textContent;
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

  replaceChildren(...items: SimpleElement[]): void {
    this.innerHTML = "";
    this.append(...items);
  }

  getBoundingClientRect(): { left: number; top: number; right: number; bottom: number; width: number; height: number } {
    return { left: 40, top: 40, right: 240, bottom: 80, width: 200, height: 40 };
  }

  appendChild<TNode extends SimpleElement>(node: TNode): TNode {
    if (node.tagName === "#DOCUMENT-FRAGMENT") {
      for (const fragChild of [...node.children]) {
        this.appendChild(fragChild);
      }
      return node;
    }
    if (node.parentNode) node.remove();
    node.parentNode = this;
    this.assignDocRecursively(node);
    this.children.push(node);
    return node;
  }

  private assignDocRecursively(node: SimpleElement): void {
    node.ownerDoc = this.ownerDoc;
    for (const sub of node.children) this.assignDocRecursively(sub);
  }

  append(...items: Array<SimpleElement | string>): void {
    for (const item of items) {
      if (typeof item === "string") {
        const txt = new SimpleElement("#text", this.ownerDoc ?? undefined);
        txt.textContent = item;
        this.appendChild(txt);
      } else {
        this.appendChild(item);
      }
    }
  }

  prepend(...items: SimpleElement[]): void {
    for (let i = items.length - 1; i >= 0; i -= 1) {
      const item = items[i]!;
      if (item.parentNode) item.remove();
      item.parentNode = this;
      this.assignDocRecursively(item);
      this.children.unshift(item);
    }
  }

  replaceWith(next: SimpleElement): void {
    if (!this.parentNode) return;
    const parent = this.parentNode;
    const idx = parent.children.indexOf(this);
    if (idx < 0) return;
    this.parentNode = null;
    next.parentNode = parent;
    parent.assignDocRecursively(next);
    parent.children[idx] = next;
  }

  remove(): void {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx >= 0) this.parentNode.children.splice(idx, 1);
    this.parentNode = null;
  }

  closest(selector: string): SimpleElement | null {
    let cur: SimpleElement | null = this;
    while (cur) {
      if (cur.tagName !== "#TEXT" && matchesSelector(cur, selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  querySelector<TOut = SimpleElement>(selector: string): TOut | null {
    return this.querySelectorAll<TOut>(selector)[0] ?? null;
  }

  querySelectorAll<TOut = SimpleElement>(selector: string): TOut[] {
    const out: SimpleElement[] = [];
    const walk = (root: SimpleElement): void => {
      for (const child of root.children) {
        if (child.tagName !== "#TEXT" && matchesSelector(child, selector)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out as unknown as TOut[];
  }

  addEventListener(type: string, fn: (ev: MockEvent) => void, options?: boolean | { capture?: boolean }): void {
    const capture = typeof options === "boolean" ? options : Boolean(options?.capture);
    const arr = this.listeners.get(type) ?? [];
    arr.push({ fn, capture });
    this.listeners.set(type, arr);
  }

  removeEventListener(type: string, fn: (ev: MockEvent) => void): void {
    const arr = this.listeners.get(type);
    if (!arr) return;
    this.listeners.set(type, arr.filter((item) => item.fn !== fn));
  }

  dispatchEvent(ev: MockEvent): boolean {
    if (!ev.target) ev.target = this;
    for (const item of [...(this.listeners.get(ev.type) ?? [])]) {
      item.fn(ev);
    }
    if (ev.type === "contextmenu" && this.oncontextmenu) {
      this.oncontextmenu(ev);
    }
    return !ev.defaultPrevented;
  }

  click(): void {
    if (this.disabled) return;
    if (this.type === "checkbox") {
      this.checked = !this.checked;
      this.dispatchEvent(makeMockEvent("click", { target: this }));
      this.dispatchEvent(makeMockEvent("change", { target: this }));
      return;
    }
    this.dispatchEvent(makeMockEvent("click", { target: this }));
  }

  focus(): void {
    if (this.ownerDoc) this.ownerDoc.activeElement = this;
  }
}

class SimpleDocument {
  readonly documentElement = new SimpleElement("html", this);
  readonly body = new SimpleElement("body", this);
  activeElement: SimpleElement | null = null;
  title = "";
  referrer = "";
  private readonly listeners = new Map<string, ListenerEntry[]>();

  createElement(tag: string): SimpleElement {
    return new SimpleElement(tag, this);
  }

  createElementNS(_ns: string, tag: string): SimpleElement {
    return new SimpleElement(tag, this);
  }

  createTextNode(text: string): SimpleElement {
    const node = new SimpleElement("#text", this);
    node.textContent = text;
    return node;
  }

  createDocumentFragment(): SimpleElement {
    return new SimpleElement("#DOCUMENT-FRAGMENT", this);
  }

  getElementById(id: string): SimpleElement | null {
    return this.body.querySelector(`#${id}`);
  }

  querySelector<TOut = SimpleElement>(selector: string): TOut | null {
    return this.body.querySelector<TOut>(selector);
  }

  querySelectorAll<TOut = SimpleElement>(selector: string): TOut[] {
    return this.body.querySelectorAll<TOut>(selector);
  }

  addEventListener(type: string, fn: (ev: MockEvent) => void, opts?: boolean | { capture?: boolean }): void {
    const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
    const list = this.listeners.get(type) ?? [];
    list.push({ fn, capture });
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, fn: (ev: MockEvent) => void): void {
    const list = this.listeners.get(type);
    if (!list) return;
    this.listeners.set(type, list.filter((item) => item.fn !== fn));
  }
}

function makeMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length(): number {
      return store.size;
    },
    clear: (): void => store.clear(),
    getItem: (key: string): string | null => store.get(key) ?? null,
    key: (idx: number): string | null => [...store.keys()][idx] ?? null,
    removeItem: (key: string): void => {
      store.delete(key);
    },
    setItem: (key: string, val: string): void => {
      store.set(key, String(val));
    }
  };
}

interface Round9TestHarness {
  doc: SimpleDocument;
  parentPostMessage: ReturnType<typeof vi.fn>;
  dispatchWindowMessage: (origin: string, data: unknown, source?: unknown) => void;
  setLocationUrl: (urlText: string) => void;
  sessionStorageObj: Storage;
  restore: () => void;
}

function installRound9Dom(initialUrl = "https://space.example.com/?app=docspace"): Round9TestHarness {
  const doc = new SimpleDocument();
  const winListeners = new Map<string, Array<(ev: MockEvent) => void>>();
  const parentPostMessage = vi.fn();
  const parentWin = { postMessage: parentPostMessage };
  const localStorageObj = makeMemoryStorage();
  const sessionStorageObj = makeMemoryStorage();

  const parseLoc = (raw: string): { href: string; origin: string; search: string; protocol: string; host: string } => {
    const parsed = new URL(raw);
    return {
      href: parsed.href,
      origin: parsed.origin,
      search: parsed.search,
      protocol: parsed.protocol,
      host: parsed.host
    };
  };
  const locationState = parseLoc(initialUrl);

  const mockWin: Record<string, unknown> = {
    location: locationState,
    parent: parentWin,
    innerWidth: 1280,
    innerHeight: 800,
    localStorage: localStorageObj,
    sessionStorage: sessionStorageObj,
    requestAnimationFrame: (cb: () => void) => setTimeout(cb, 0),
    history: {
      replaceState: (_state: unknown, _title: string, nextUrl?: string | URL | null) => {
        if (nextUrl) Object.assign(locationState, parseLoc(String(nextUrl)));
      }
    },
    navigator: { clipboard: { writeText: vi.fn(async () => undefined) } },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    addEventListener: (type: string, fn: (ev: MockEvent) => void) => {
      const list = winListeners.get(type) ?? [];
      list.push(fn);
      winListeners.set(type, list);
    },
    removeEventListener: (type: string, fn: (ev: MockEvent) => void) => {
      const list = winListeners.get(type);
      if (list) winListeners.set(type, list.filter((item) => item !== fn));
    },
    dispatchEvent: (ev: MockEvent) => {
      for (const fn of [...(winListeners.get(ev.type) ?? [])]) fn(ev);
      return true;
    }
  };

  class MockCustomEvent {
    readonly type: string;
    readonly detail: unknown;
    defaultPrevented = false;
    constructor(type: string, init?: { detail?: unknown }) {
      this.type = type;
      this.detail = init?.detail;
    }
    preventDefault(): void {
      this.defaultPrevented = true;
    }
  }

  class MockWebSocket {
    readyState = 1;
    send(): void {}
    close(): void {}
  }

  vi.stubGlobal("document", doc);
  vi.stubGlobal("window", mockWin);
  vi.stubGlobal("HTMLElement", SimpleElement);
  vi.stubGlobal("HTMLInputElement", SimpleElement);
  vi.stubGlobal("HTMLButtonElement", SimpleElement);
  vi.stubGlobal("localStorage", localStorageObj);
  vi.stubGlobal("sessionStorage", sessionStorageObj);
  vi.stubGlobal("navigator", mockWin.navigator);
  vi.stubGlobal("CustomEvent", MockCustomEvent);
  vi.stubGlobal("WebSocket", MockWebSocket);

  return {
    doc,
    parentPostMessage,
    sessionStorageObj,
    setLocationUrl: (urlText: string) => Object.assign(locationState, parseLoc(urlText)),
    dispatchWindowMessage: (origin: string, data: unknown, source: unknown = parentWin) => {
      const msgEv = makeMockEvent("message", { origin, data, source });
      (mockWin.dispatchEvent as (ev: MockEvent) => boolean)(msgEv);
    },
    restore: () => {
      setSdkCspAllowedOrigins([]);
      vi.unstubAllGlobals();
    }
  };
}

const FULL_CAPS: EntryCapabilities = {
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

const TEST_USER: UserProfile = {
  id: "u-admin",
  username: "admin",
  email: "admin@example.com",
  displayName: "Admin",
  portalType: "admin",
  status: "active",
  activationStatus: "activated",
  quotaBytes: 1024 * 1024 * 100,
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
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z"
};

function makeFolder(id: string, title: string, folderType = "folder"): FolderEntry {
  return {
    id,
    folderType,
    rootFolderType: folderType.endsWith("_room") ? "virtual_rooms_root" : "user_root",
    ownerId: "u-admin",
    title,
    description: "",
    foldersCount: 0,
    filesCount: 0,
    usedBytes: 1024,
    isFavorite: false,
    effectiveRole: "room_owner",
    capabilities: { ...FULL_CAPS },
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z"
  };
}

function makeFile(id: string, title: string, ext: string, kind: FileEntry["componentKind"]): FileEntry {
  return {
    id,
    folderId: "fld-root",
    rootFolderType: "user_root",
    ownerId: "u-admin",
    title,
    ext,
    mimeType: "application/octet-stream",
    componentKind: kind,
    currentVersion: 1,
    versionGroup: 1,
    sizeBytes: 2048,
    blobSha256: "sha",
    isFavorite: false,
    isTemplate: false,
    effectiveRole: "room_owner",
    capabilities: { ...FULL_CAPS },
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z"
  };
}

async function flushMicrotasks(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 4);
    });
  }
}

afterEach(() => {
  registerHostEditorOpenHandler(() => undefined);
  vi.restoreAllMocks();
});

describe("Round 9: SDK 10 模式安全源校验、免死锁 OAuth、外链闭环与版本对比精准度验收", () => {
  it("[R9-01/02] childFrameReceiver 严格校验 cspAllowedOrigins、拒绝恶意域与 '*' 广播，并在收到 oauth-token 后解锁工作台重路由", async () => {
    const harness = installRound9Dom(
      "https://space.example.com/?app=docspace&sdkMode=personal&frameId=sdk-1&parentOrigin=https%3A%2F%2Fapp.partner.com"
    );
    let ctrl: DocSpaceWorkspaceController | null = null;
    try {
      const embedUrl = buildIframeEmbedUrl({
        frameId: "sdk-1",
        src: "https://space.example.com",
        mode: "personal"
      });
      expect(embedUrl).toContain("parentOrigin=");

      expect(isOriginInCspAllowlist("https://app.partner.com", ["https://*.partner.com"])).toBe(true);
      expect(isOriginInCspAllowlist("https://evil-partner.com", ["https://*.partner.com"])).toBe(false);

      setSdkCspAllowedOrigins(["https://*.partner.com"]);
      expect(resolveTrustedParentOrigin()).toBe("https://app.partner.com");

      let activeAuthHeader = "";
      const myFolder = makeFolder("my-root", "My Documents", "user_root");
      vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const url = String(input);
        const hdrs = (init?.headers ?? {}) as Record<string, string>;
        if (hdrs.Authorization) activeAuthHeader = hdrs.Authorization;
        if (url.includes("/portal/bootstrap")) {
          return new Response(JSON.stringify({
            success: true,
            data: {
              isInitialized: true,
              portalTitle: "DocSpace",
              brandName: "WO",
              defaultLocale: "zh-CN",
              tfaMode: "none",
              cspAllowedOrigins: ["https://*.partner.com"]
            }
          }), { status: 200 });
        }
        if (url.includes("/auth/me")) {
          if (!hdrs.Authorization) {
            return new Response(JSON.stringify({ success: false, error: { code: "UNAUTHORIZED", message: "No token" } }), { status: 401 });
          }
          return new Response(JSON.stringify({ success: true, data: TEST_USER }), { status: 200 });
        }
        if (url.includes("/portal/governance")) {
          return new Response(JSON.stringify({ success: true, data: { aiServicesEnabled: true } }), { status: 200 });
        }
        return new Response(JSON.stringify({
          success: true,
          data: { currentFolder: myFolder, breadcrumbs: [], folders: [], files: [] } satisfies FolderListing
        }), { status: 200 });
      }));

      ctrl = new DocSpaceWorkspaceController();
      const disposeReceiver = installSdkChildFrameReceiver(ctrl.getApiClient(), "sdk-1", ["https://*.partner.com"]);
      ctrl.mount();
      await flushMicrotasks(10);

      // 恶意域发送 RPC 请求必须被静默拒绝，且绝不触发任何带 "*" 的 postMessage
      const callCountBeforeEvil = harness.parentPostMessage.mock.calls.length;
      harness.dispatchWindowMessage("https://evil.attacker.org", {
        type: "docspace:rpc",
        frameId: "sdk-1",
        reqId: "evil-1",
        method: "getUserInfo"
      });
      await flushMicrotasks(4);
      expect(harness.parentPostMessage.mock.calls.length).toBe(callCountBeforeEvil);
      for (const [, postedOrigin] of harness.parentPostMessage.mock.calls) {
        expect(postedOrigin).not.toBe("*");
        expect(postedOrigin).toBe("https://app.partner.com");
      }

      // 合法父窗口发送 docspace:oauth-token 自动触发工作台重路由解锁进入 personal 空间（无左侧栏）
      harness.dispatchWindowMessage("https://app.partner.com", {
        type: "docspace:oauth-token",
        frameId: "sdk-1",
        accessToken: "valid-jwt-token"
      });
      await flushMicrotasks(14);
      expect(activeAuthHeader).toBe("Bearer valid-jwt-token");
      expect(harness.doc.querySelector(".ds-workspace-grid")).not.toBeNull();
      expect(harness.doc.querySelector(".ds-sidebar")).toBeNull();

      disposeReceiver();
    } finally {
      ctrl?.dispose();
      harness.restore();
    }
  });

  it("[R9-03/04] sdkMode=uploader 渲染纯净上传面板，room-selector 支持勾选房间并回调父窗口 docspace:selection", async () => {
    const harness = installRound9Dom(
      "https://space.example.com/?app=docspace&sdkMode=uploader&frameId=up-frame&folderId=fld-upload&parentOrigin=https%3A%2F%2Fspace.example.com"
    );
    let ctrl: DocSpaceWorkspaceController | null = null;
    try {
      const uploadFolder = makeFolder("fld-upload", "Assets");
      const roomAlpha = makeFolder("room-alpha", "Alpha VDR", "virtual_data_room");
      const roomBeta = makeFolder("room-beta", "Beta Public", "public_room");

      vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL): Promise<Response> => {
        const url = String(input);
        if (url.includes("/portal/bootstrap")) {
          return new Response(JSON.stringify({
            success: true,
            data: { isInitialized: true, portalTitle: "Space", brandName: "WO", defaultLocale: "zh-CN", tfaMode: "none" }
          }), { status: 200 });
        }
        if (url.includes("/auth/me")) {
          return new Response(JSON.stringify({ success: true, data: TEST_USER }), { status: 200 });
        }
        if (url.includes("/folders/fld-upload")) {
          return new Response(JSON.stringify({
            success: true,
            data: { currentFolder: uploadFolder, breadcrumbs: [], folders: [], files: [] } satisfies FolderListing
          }), { status: 200 });
        }
        if (url.includes("/sections/rooms")) {
          return new Response(JSON.stringify({
            success: true,
            data: { breadcrumbs: [], folders: [roomAlpha, roomBeta], files: [] } satisfies FolderListing
          }), { status: 200 });
        }
        return new Response(JSON.stringify({ success: true, data: [] }), { status: 200 });
      }));

      ctrl = new DocSpaceWorkspaceController();
      ctrl.getApiClient().setAccessToken("tok-admin");
      ctrl.mount();
      await flushMicrotasks(12);

      // uploader 模式展示纯净上传卡片，不渲染三栏管理台
      expect(harness.doc.querySelector(".ds-sdk-uploader-shell")).not.toBeNull();
      expect(harness.doc.querySelector(".ds-sdk-uploader-dropzone")).not.toBeNull();
      expect(harness.doc.querySelector(".ds-workspace-grid")).toBeNull();
      ctrl.dispose();

      // 切换至 room-selector 模式验证房间复选框勾选、禁止钻取及回调 docspace:selection
      harness.setLocationUrl(
        "https://space.example.com/?app=docspace&sdkMode=room-selector&frameId=rm-sel&parentOrigin=https%3A%2F%2Fspace.example.com"
      );
      ctrl = new DocSpaceWorkspaceController();
      ctrl.getApiClient().setAccessToken("tok-admin");
      ctrl.mount();
      await flushMicrotasks(12);

      const roomCheckboxes = harness.doc.querySelectorAll('input[data-entry-checkbox]');
      expect(roomCheckboxes.length).toBe(2);

      // 点击房间行切换选中态而非进入子目录，并自动通过 postMessage 回调 docspace:selection
      const firstRoomRow = harness.doc.querySelector('.ds-entry-row[data-entry-id="room-alpha"]');
      expect(firstRoomRow).not.toBeNull();
      firstRoomRow!.click();
      await flushMicrotasks(4);

      const selectionMessages = harness.parentPostMessage.mock.calls.filter(
        ([payload]) => (payload as { type?: string })?.type === "docspace:selection"
      );
      expect(selectionMessages.length).toBeGreaterThanOrEqual(1);
      const latestPayload = selectionMessages[selectionMessages.length - 1]![0] as {
        items: Array<{ id: string }>;
      };
      expect(latestPayload.items.map((item) => item.id)).toEqual(["room-alpha"]);
    } finally {
      ctrl?.dispose();
      harness.restore();
    }
  });

  it("[R9-22/23/24] .docx 表格不重复提取段落、.xlsx 历史预览第 1 行不重复且插入行无雪崩、.pptx 表格与多段文本精准提取", async () => {
    const harness = installRound9Dom();
    try {
      // 1) .docx HTML Diff 提取：表格单元格内嵌 <p> 不双倍重复提取，补充 blockquote
      const docxHtml = `
        <h1>季度报告</h1>
        <blockquote><p>核心摘要说明</p></blockquote>
        <table>
          <tr><th>指标</th><th>数值</th></tr>
          <tr><td><p>营收</p></td><td><p>1200 万</p></td></tr>
        </table>
      `;
      const htmlLines = extractLinesFromHtmlFragment(docxHtml);
      expect(htmlLines).toEqual(["季度报告", "核心摘要说明", "指标 | 数值", "营收 | 1200 万"]);

      // 2) .xlsx 历史预览表格第 1 行不重复，且上方插入 1 行不引发全表坐标雪崩
      const oldSheet: EtWorksheetData = {
        sheetName: "Budget",
        cells: { A1: "Item", B1: "Cost", A2: "Server", B2: "500", C2: "=B2*2" },
        styles: {}
      };
      const tableEl = buildSheetTableElement(oldSheet);
      const renderedRows = tableEl.querySelectorAll("tr");
      expect(renderedRows.length).toBe(2);
      expect(renderedRows[0]!.textContent).toBe("ItemCost");
      expect(renderedRows[1]!.textContent).toBe("Server5001000");

      const shiftedSheet: EtWorksheetData = {
        sheetName: "Budget",
        cells: { A1: "2026 Banner", A2: "Item", B2: "Cost", A3: "Server", B3: "500" },
        styles: {}
      };
      const baseSheetNoFormula: EtWorksheetData = {
        sheetName: "Budget",
        cells: { A1: "Item", B1: "Cost", A2: "Server", B2: "500" },
        styles: {}
      };
      const oldSheetLines = extractLinesFromSheets([baseSheetNoFormula]);
      const newSheetLines = extractLinesFromSheets([shiftedSheet]);
      expect(oldSheetLines).toEqual(["[Budget]", "Item | Cost", "Server | 500"]);
      expect(newSheetLines).toEqual(["[Budget]", "2026 Banner", "Item | Cost", "Server | 500"]);

      // 3) .pptx 主文本框多段保留 + tableMatrix 与 comments Diff 检出
      const slideV1: WppSlideData = {
        slideId: "s1",
        headline: "主标题第一行\n主标题第二行",
        subtitle: "副标题说明",
        bullets: ["要点一"],
        speakerNotes: "",
        comments: [{ id: "c1", author: "Alice", text: "请核对预算表", createdAt: "2026-01-01T00:00:00Z" }],
        stageLayers: [
          {
            layerId: "tbl-1",
            layerKind: "table",
            leftPx: 80,
            topPx: 200,
            widthPx: 300,
            heightPx: 120,
            tableMatrix: [
              ["部门", "预算"],
              ["研发", "300"]
            ]
          }
        ]
      };
      const pptxBytes = exportWppSlidesToPptxBytes([slideV1]);
      const reimportedSlides = await importPptxBytesToWppSlides(pptxBytes);
      expect(reimportedSlides[0]?.headline).toBe("主标题第一行\n主标题第二行");

      const slideV2: WppSlideData = {
        ...reimportedSlides[0]!,
        stageLayers: [
          {
            ...reimportedSlides[0]!.stageLayers![0]!,
            tableMatrix: [
              ["部门", "预算"],
              ["研发", "450"]
            ]
          }
        ]
      };
      const pptxLinesV1 = extractLinesFromSlides(reimportedSlides);
      const pptxLinesV2 = extractLinesFromSlides([slideV2]);
      expect(pptxLinesV1).toContain("研发 | 300");
      expect(pptxLinesV1).toContain("[Comment Alice] 请核对预算表");
      expect(pptxLinesV2).toContain("研发 | 450");
      expect(pptxLinesV1).not.toEqual(pptxLinesV2);
    } finally {
      harness.restore();
    }
  });

  it("[R9-07/20/32/33] 右键复制共享链接保留已有 editing 主外链不降级、口令缓存 sessionStorage、转换保存到目录及外部存储断连重试卡", async () => {
    const harness = installRound9Dom("https://space.example.com/?app=docspace");
    let ctrl: DocSpaceWorkspaceController | null = null;
    try {
      const docFile = makeFile("file-spec", "Spec.csv", "csv", "et");
      const existingEditingLink: ExternalLinkRecord = {
        id: "lnk-1",
        entryType: "file",
        entryId: "file-spec",
        isPrimary: true,
        linkToken: "existing-edit-token",
        shareRole: "editing",
        options: { title: "Primary", isInternal: false, hasPassword: true, isDenyDownload: false },
        grantedBy: "u-admin",
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z"
      };

      let upsertLinkCalls = 0;
      let browseAttempt = 0;
      let convertedPayload: Record<string, unknown> | null = null;

      vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const url = String(input);
        const method = (init?.method ?? "GET").toUpperCase();
        if (url.includes("/acl/links/verify-password")) {
          return new Response(JSON.stringify({ success: true, data: { linkPasswordToken: "pwd-jwt-99" } }), { status: 200 });
        }
        if (url.includes("/acl/file/file-spec/links") && method === "GET") {
          return new Response(JSON.stringify({
            success: true,
            data: { links: [existingEditingLink], isPrimaryRevoked: false, allowExternalShare: true }
          }), { status: 200 });
        }
        if (url.includes("/acl/file/file-spec/links") && method === "PUT") {
          upsertLinkCalls += 1;
          return new Response(JSON.stringify({ success: true, data: existingEditingLink }), { status: 200 });
        }
        if (url.includes("/files/file-spec/convert-to-folder") && method === "POST") {
          convertedPayload = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
          return new Response(JSON.stringify({
            success: true,
            data: makeFile("file-converted", "Spec.xlsx", "xlsx", "et")
          }), { status: 200 });
        }
        if (url.includes("/storages/external/st-s3/browse")) {
          browseAttempt += 1;
          if (browseAttempt === 1) {
            return new Response(JSON.stringify({
              success: false,
              error: { code: "STORAGE_UNREACHABLE", message: "S3 endpoint timeout" }
            }), { status: 502 });
          }
          return new Response(JSON.stringify({
            success: true,
            data: {
              provider: "s3",
              path: "",
              status: "connected",
              entries: [{ name: "report.pdf", path: "report.pdf", isDirectory: false, sizeBytes: 4096 }]
            }
          }), { status: 200 });
        }
        if (url.includes("/portal/bootstrap")) {
          return new Response(JSON.stringify({
            success: true,
            data: { isInitialized: true, portalTitle: "Space", brandName: "WO", defaultLocale: "zh-CN", tfaMode: "none" }
          }), { status: 200 });
        }
        if (url.includes("/auth/me")) {
          return new Response(JSON.stringify({ success: true, data: TEST_USER }), { status: 200 });
        }
        return new Response(JSON.stringify({
          success: true,
          data: {
            currentFolder: makeFolder("fld-root", "My Documents", "user_root"),
            breadcrumbs: [],
            folders: [],
            files: [docFile]
          } satisfies FolderListing
        }), { status: 200 });
      }));

      // 1) 口令验证后持久化至 sessionStorage 并在新实例自动恢复，清除时同步删除
      const api = new DocSpaceApiClient("tok-admin");
      await api.verifyLinkPassword("pub-link-1", "123456");
      expect(harness.sessionStorageObj.getItem("wo.docspace.linkPwd.pub-link-1")).toBe("pwd-jwt-99");
      const freshApi = new DocSpaceApiClient();
      freshApi.setExternalLinkCredentials("pub-link-1");
      expect(freshApi.getExternalLinkCredentials().linkPasswordToken).toBe("pwd-jwt-99");
      freshApi.clearExternalLinkCredentials();
      expect(harness.sessionStorageObj.getItem("wo.docspace.linkPwd.pub-link-1")).toBeNull();

      // 2) 右键「分享 ▸ 复制共享链接」保留已有 editing 主外链，绝不触发 PUT 覆盖降级
      harness.setLocationUrl("https://space.example.com/?app=docspace&sdkMode=personal");
      ctrl = new DocSpaceWorkspaceController();
      ctrl.getApiClient().setAccessToken("tok-admin");
      ctrl.mount();
      await flushMicrotasks(10);

      const fileRow = harness.doc.querySelector('.ds-entry-row[data-entry-id="file-spec"]');
      expect(fileRow).not.toBeNull();
      fileRow!.dispatchEvent(makeMockEvent("contextmenu", { clientX: 100, clientY: 120 }));
      await flushMicrotasks(2);

      const shareMenuItem = harness.doc.querySelector('[data-ctx-id="file-share-sub"]');
      shareMenuItem?.dispatchEvent(makeMockEvent("mouseenter"));
      shareMenuItem?.click();
      await flushMicrotasks(2);
      const copyLinkBtn = harness.doc.querySelector('[data-ctx-id="file-copy-ext-link"]');
      expect(copyLinkBtn).not.toBeNull();
      copyLinkBtn!.click();
      await flushMicrotasks(6);
      expect(upsertLinkCalls).toBe(0);
      harness.doc.querySelector(".ds-modal-backdrop")?.remove();

      // 3) CSV 格式转换弹窗支持 XLSX 且支持转换保存到当前目录
      openDownloadAsModal(api, docFile, { writableFolderId: "fld-root" });
      const saveModeBtn = harness.doc.querySelector('[data-convert-mode="save-to-folder"]');
      expect(saveModeBtn).not.toBeNull();
      saveModeBtn!.click();
      const xlsxFormatBtn = harness.doc.querySelector('[data-convert-format="xlsx"]');
      expect(xlsxFormatBtn).not.toBeNull();
      xlsxFormatBtn!.click();
      await flushMicrotasks(6);
      expect(convertedPayload).toEqual({
        targetFormat: "xlsx",
        targetFolderId: "fld-root",
        conflictStrategy: "duplicate"
      });

      // 4) 外部存储断连展示带重试按钮的错误卡片，点击重试恢复列表，且只读目录展示只读提示
      const s3Storage: MountedExternalStorageDto = {
        id: "st-s3",
        provider: "s3",
        name: "Corp Bucket",
        endpointUrl: "https://s3.example.com",
        bucketOrPath: "docs",
        isEnabled: true,
        lastStatus: "ok"
      };
      await openExternalStorageBrowserModal(api, s3Storage, "");
      expect(harness.doc.querySelector(".ds-storage-readonly-hint")).not.toBeNull();
      const retryBtn = harness.doc.querySelector('[data-storage-retry="1"]');
      expect(retryBtn).not.toBeNull();
      retryBtn!.click();
      await flushMicrotasks(6);
      expect(harness.doc.querySelector(".ds-storage-error-card")).toBeNull();
      expect(harness.doc.body.textContent).toContain("report.pdf");
    } finally {
      ctrl?.dispose();
      harness.restore();
    }
  });
});
