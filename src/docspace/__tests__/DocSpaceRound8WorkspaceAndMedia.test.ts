import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale, t } from "../../i18n";
import { closeWorkspaceAiChatDrawer } from "../aiChatDrawer";
import { DocSpaceApiClient } from "../apiClient";
import { extractDroppedTransferItems, isIgnoredSystemUploadFileName, uploadRelativeFilesTree } from "../folderUploadAndTemplates";
import { openNonOfficeHistoricalPreview } from "../inspectorMetaHistory";
import { openMediaOrCodePreviewModal } from "../mediaPreviewModal";
import type { EntryCapabilities, FileEntry, FolderEntry, FolderListing, UserProfile } from "../types";
import { formatFolderDisplayTitle } from "../uiIcons";
import { DocSpaceWorkspaceController } from "../workspaceApp";
import { renderEntriesListView, type CenterStageCallbacks } from "../workspaceCenter";

interface ListenerEntry {
  fn: (ev: MockDomEvent) => void;
  capture: boolean;
}

interface MockDomEvent {
  type: string;
  key?: string;
  code?: string;
  button?: number;
  pointerId?: number;
  clientX?: number;
  clientY?: number;
  deltaY?: number;
  shiftKey?: boolean;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  isComposing?: boolean;
  target?: unknown;
  defaultPrevented: boolean;
  propagationStopped: boolean;
  preventDefault: () => void;
  stopPropagation: () => void;
}

function buildMockEvent(type: string, extra: Partial<MockDomEvent> = {}): MockDomEvent {
  const ev: MockDomEvent = {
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

class MockClassList {
  constructor(private readonly owner: MockElement) {}

  private parts(): string[] {
    return this.owner.className.split(/\s+/).filter(Boolean);
  }

  add(...names: string[]): void {
    const next = new Set(this.parts());
    for (const item of names) {
      if (item) next.add(item);
    }
    this.owner.className = [...next].join(" ");
  }

  remove(...names: string[]): void {
    const drop = new Set(names);
    this.owner.className = this.parts().filter((tok) => !drop.has(tok)).join(" ");
  }

  contains(name: string): boolean {
    return this.parts().includes(name);
  }

  toggle(name: string, force?: boolean): boolean {
    const next = force !== undefined ? force : !this.contains(name);
    if (next) this.add(name);
    else this.remove(name);
    return next;
  }
}

function readMockAttr(el: MockElement, attrName: string): string | null {
  const direct = el.getAttribute(attrName);
  if (direct !== null) return direct;
  if (attrName.startsWith("data-")) {
    const camel = attrName.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
    if (camel in el.dataset) return el.dataset[camel] ?? null;
  }
  if (attrName === "type") return el.type || el.getAttribute("type");
  return null;
}

function matchesSingleCompound(el: MockElement, compound: string): boolean {
  let rest = compound.replace(/:last-of-type$/, "");
  const attrRegex = /\[([^\]=]+)(?:=['"]?([^'"\]]*)['"]?)?\]/g;
  let match = attrRegex.exec(rest);
  while (match) {
    const actual = readMockAttr(el, match[1]!.trim());
    if (actual === null) return false;
    if (match[2] !== undefined && actual !== match[2]) return false;
    match = attrRegex.exec(rest);
  }
  rest = rest.replace(attrRegex, "");
  const idMatch = rest.match(/#([A-Za-z0-9_-]+)/);
  if (idMatch && el.id !== idMatch[1]) return false;
  rest = rest.replace(/#[A-Za-z0-9_-]+/g, "");
  for (const clsMatch of rest.matchAll(/\.([A-Za-z0-9_-]+)/g)) {
    if (!el.classList.contains(clsMatch[1]!)) return false;
  }
  rest = rest.replace(/\.[A-Za-z0-9_-]+/g, "").trim();
  return !rest || rest === "*" || el.tagName.toLowerCase() === rest.toLowerCase();
}

function matchesSelector(el: MockElement, rawSelector: string): boolean {
  const clean = rawSelector.trim();
  if (!clean) return false;
  if (clean.includes(",")) return clean.split(",").some((part) => matchesSelector(el, part));
  if (clean.startsWith(":scope > ")) return matchesSingleCompound(el, clean.slice(9).trim());
  const parts = clean.split(/\s+/);
  if (parts.length === 1) return matchesSingleCompound(el, clean);
  if (!matchesSingleCompound(el, parts[parts.length - 1]!)) return false;
  let cursor = el.parentNode;
  for (let i = parts.length - 2; i >= 0; i -= 1) {
    while (cursor && !matchesSingleCompound(cursor, parts[i]!)) cursor = cursor.parentNode;
    if (!cursor) return false;
    cursor = cursor.parentNode;
  }
  return true;
}

class MockElement {
  tagName: string;
  id = "";
  className = "";
  type = "";
  value = "";
  checked = false;
  disabled = false;
  readOnly = false;
  multiple = false;
  draggable = false;
  controls = false;
  preload = "";
  spellcheck = true;
  tabIndex = -1;
  src = "";
  href = "";
  download = "";
  alt = "";
  title = "";
  placeholder = "";
  selectionStart = 0;
  selectionEnd = 0;
  scrollTop = 0;
  isContentEditable = false;
  disablePictureInPicture = false;
  pauseCalls = 0;
  oncontextmenu: ((ev: MockDomEvent) => void) | null = null;
  oncopy: ((ev: MockDomEvent) => void) | null = null;
  style: Record<string, string> = { cssText: "", display: "" };
  readonly dataset: Record<string, string> = {};
  readonly classList = new MockClassList(this);
  parentNode: MockElement | null = null;
  readonly children: MockElement[] = [];
  private rawText = "";
  private rawHtml = "";
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, ListenerEntry[]>();
  ownerDoc: MockDocument | null;

  constructor(tag: string, ownerDoc?: MockDocument) {
    this.tagName = tag.toUpperCase();
    this.ownerDoc = ownerDoc ?? null;
  }

  get isConnected(): boolean {
    let cur: MockElement | null = this;
    while (cur) {
      if (cur === this.ownerDoc?.body) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  get childElementCount(): number {
    return this.children.length;
  }

  get textContent(): string {
    if (this.children.length === 0) return this.rawText;
    return this.rawText + this.children.map((item) => item.textContent).join("");
  }

  set textContent(next: string) {
    this.rawText = String(next ?? "");
    this.children.length = 0;
  }

  get innerHTML(): string {
    return this.rawHtml || this.textContent;
  }

  set innerHTML(html: string) {
    this.rawHtml = html;
    this.rawText = html.replace(/<[^>]+>/g, "");
    for (const child of this.children) child.parentNode = null;
    this.children.length = 0;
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
    return this.attrs.get(name) ?? null;
  }

  removeAttribute(name: string): void {
    this.attrs.delete(name);
    if (name === "src") this.src = "";
  }

  appendChild<TNode extends MockElement>(node: TNode): TNode {
    if (node.tagName === "#DOCUMENT-FRAGMENT") {
      for (const child of [...node.children]) this.appendChild(child);
      return node;
    }
    if (node.parentNode) node.remove();
    node.parentNode = this;
    node.ownerDoc = this.ownerDoc;
    this.children.push(node);
    return node;
  }

  append(...items: Array<MockElement | string>): void {
    for (const item of items) {
      if (typeof item === "string") {
        const txt = new MockElement("#text", this.ownerDoc ?? undefined);
        txt.textContent = item;
        this.appendChild(txt);
      } else {
        this.appendChild(item);
      }
    }
  }

  prepend(...items: MockElement[]): void {
    for (let i = items.length - 1; i >= 0; i -= 1) {
      const item = items[i]!;
      if (item.parentNode) item.remove();
      item.parentNode = this;
      item.ownerDoc = this.ownerDoc;
      this.children.unshift(item);
    }
  }

  replaceChildren(...items: MockElement[]): void {
    this.innerHTML = "";
    this.append(...items);
  }

  contains(other: MockElement | null): boolean {
    let cur = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  replaceWith(next: MockElement): void {
    if (!this.parentNode) return;
    const parent = this.parentNode;
    const idx = parent.children.indexOf(this);
    if (idx < 0) return;
    this.parentNode = null;
    next.parentNode = parent;
    next.ownerDoc = parent.ownerDoc;
    parent.children[idx] = next;
  }

  remove(): void {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx >= 0) this.parentNode.children.splice(idx, 1);
    this.parentNode = null;
  }

  closest(selector: string): MockElement | null {
    let cur: MockElement | null = this;
    while (cur) {
      if (cur.tagName !== "#TEXT" && matchesSelector(cur, selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  querySelector<TRes = MockElement>(selector: string): TRes | null {
    return this.querySelectorAll<TRes>(selector)[0] ?? null;
  }

  querySelectorAll<TRes = MockElement>(selector: string): TRes[] {
    const out: MockElement[] = [];
    if (selector.trim().startsWith(":scope > ")) {
      for (const child of this.children) {
        if (child.tagName !== "#TEXT" && matchesSelector(child, selector)) out.push(child);
      }
      return out as unknown as TRes[];
    }
    const walk = (node: MockElement): void => {
      for (const child of node.children) {
        if (child.tagName !== "#TEXT" && matchesSelector(child, selector)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out as unknown as TRes[];
  }

  addEventListener(type: string, fn: (ev: MockDomEvent) => void, opts?: boolean | { capture?: boolean }): void {
    const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
    const list = this.listeners.get(type) ?? [];
    list.push({ fn, capture });
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, fn: (ev: MockDomEvent) => void): void {
    const list = this.listeners.get(type);
    if (list) this.listeners.set(type, list.filter((rec) => rec.fn !== fn));
  }

  dispatchBubbling(ev: MockDomEvent): void {
    if (!ev.target) ev.target = this;
    let cur: MockElement | null = this;
    while (cur) {
      for (const rec of [...(cur.listeners.get(ev.type) ?? [])]) {
        rec.fn(ev);
      }
      if (ev.type === "contextmenu" && cur.oncontextmenu) cur.oncontextmenu(ev);
      if (ev.propagationStopped) return;
      cur = cur.parentNode;
    }
  }

  click(mods: { shiftKey?: boolean; metaKey?: boolean; ctrlKey?: boolean } = {}): void {
    if (this.disabled) return;
    if (this.tagName === "INPUT" && this.type === "checkbox") this.checked = !this.checked;
    const ev = buildMockEvent("click", { target: this, ...mods });
    this.dispatchBubbling(ev);
    if (this.tagName === "INPUT" && this.type === "checkbox" && !ev.defaultPrevented) {
      this.dispatchBubbling(buildMockEvent("change", { target: this }));
    }
  }

  setSelectionRange(start: number, end: number): void {
    this.selectionStart = start;
    this.selectionEnd = end;
  }

  focus(): void {
    if (this.ownerDoc) this.ownerDoc.activeElement = this;
  }

  pause(): void {
    this.pauseCalls += 1;
  }

  load(): void {}
  setPointerCapture(): void {}
}

class MockDocument {
  title = "";
  readonly documentElement: MockElement;
  readonly body: MockElement;
  activeElement: MockElement;
  private readonly docListeners = new Map<string, ListenerEntry[]>();

  constructor() {
    this.documentElement = new MockElement("html", this);
    this.body = new MockElement("body", this);
    this.activeElement = this.body;
  }

  createElement(tag: string): MockElement {
    return new MockElement(tag, this);
  }

  createElementNS(_ns: string, tag: string): MockElement {
    return new MockElement(tag, this);
  }

  createDocumentFragment(): MockElement {
    return new MockElement("#document-fragment", this);
  }

  createTextNode(text: string): MockElement {
    const el = new MockElement("#text", this);
    el.textContent = text;
    return el;
  }

  getElementById(targetId: string): MockElement | null {
    return this.body.querySelector(`#${targetId}`);
  }

  querySelector<TRes = MockElement>(selector: string): TRes | null {
    return this.body.querySelector<TRes>(selector);
  }

  querySelectorAll<TRes = MockElement>(selector: string): TRes[] {
    return this.body.querySelectorAll<TRes>(selector);
  }

  addEventListener(type: string, fn: (ev: MockDomEvent) => void, opts?: boolean | { capture?: boolean }): void {
    const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
    const list = this.docListeners.get(type) ?? [];
    list.push({ fn, capture });
    this.docListeners.set(type, list);
  }

  removeEventListener(type: string, fn: (ev: MockDomEvent) => void): void {
    const list = this.docListeners.get(type);
    if (list) this.docListeners.set(type, list.filter((rec) => rec.fn !== fn));
  }

  dispatchKeydown(key: string, extra: Partial<MockDomEvent> = {}): MockDomEvent {
    const target = extra.target ?? this.activeElement;
    const ev = buildMockEvent("keydown", { key, code: key, isComposing: false, target, ...extra });
    const listeners = [...(this.docListeners.get("keydown") ?? [])];
    for (const rec of listeners.filter((item) => item.capture)) {
      rec.fn(ev);
      if (ev.propagationStopped) return ev;
    }
    if (target instanceof MockElement) {
      target.dispatchBubbling(ev);
      if (ev.propagationStopped) return ev;
    }
    for (const rec of listeners.filter((item) => !item.capture)) {
      rec.fn(ev);
      if (ev.propagationStopped) return ev;
    }
    return ev;
  }
}

interface Round8DomHarness {
  doc: MockDocument;
  setSearchQuery: (query: string) => void;
  restore: () => void;
}

function installRound8TestDom(): Round8DomHarness {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevElem = (globalThis as Record<string, unknown>).HTMLElement;
  const prevInput = (globalThis as Record<string, unknown>).HTMLInputElement;
  const prevStorage = globalThis.localStorage;
  const doc = new MockDocument();
  const winListeners = new Map<string, Array<(ev: MockDomEvent) => void>>();
  const memStore = new Map<string, string>();
  const locObj = {
    origin: "http://localhost:8080",
    host: "localhost:8080",
    protocol: "http:",
    search: "",
    href: "http://localhost:8080/?app=docspace",
    assign: vi.fn()
  };
  const mockStorage = {
    getItem: (key: string) => memStore.get(key) ?? null,
    setItem: (key: string, val: string) => memStore.set(key, String(val)),
    removeItem: (key: string) => memStore.delete(key)
  };
  const mockWin = {
    location: locObj,
    history: { replaceState: vi.fn() },
    matchMedia: () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
    localStorage: mockStorage,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    addEventListener: (type: string, fn: (ev: MockDomEvent) => void) => {
      const arr = winListeners.get(type) ?? [];
      arr.push(fn);
      winListeners.set(type, arr);
    },
    removeEventListener: (type: string, fn: (ev: MockDomEvent) => void) => {
      const arr = winListeners.get(type);
      if (arr) winListeners.set(type, arr.filter((item) => item !== fn));
    },
    dispatchEvent: (ev: Event) => {
      for (const fn of [...(winListeners.get(ev.type) ?? [])]) fn(ev as unknown as MockDomEvent);
      return !ev.defaultPrevented;
    }
  };
  (globalThis as Record<string, unknown>).HTMLElement = MockElement;
  (globalThis as Record<string, unknown>).HTMLInputElement = MockElement;
  (globalThis as Record<string, unknown>).document = doc;
  (globalThis as Record<string, unknown>).window = mockWin;
  (globalThis as Record<string, unknown>).localStorage = mockStorage;
  return {
    doc,
    setSearchQuery: (search: string) => {
      locObj.search = search;
      locObj.href = `http://localhost:8080/${search}`;
    },
    restore: () => {
      closeWorkspaceAiChatDrawer();
      (globalThis as Record<string, unknown>).document = prevDoc;
      (globalThis as Record<string, unknown>).window = prevWin;
      (globalThis as Record<string, unknown>).HTMLElement = prevElem;
      (globalThis as Record<string, unknown>).HTMLInputElement = prevInput;
      (globalThis as Record<string, unknown>).localStorage = prevStorage;
      vi.unstubAllGlobals();
    }
  };
}

function fullCaps(overrides: Partial<EntryCapabilities> = {}): EntryCapabilities {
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

function makeFile(id: string, title: string, ext: string, overrides: Partial<FileEntry> = {}): FileEntry {
  return {
    id,
    folderId: "fld-root",
    rootFolderType: "user_root",
    ownerId: "user-1",
    title,
    ext,
    mimeType: "application/octet-stream",
    componentKind: "writer",
    currentVersion: 1,
    versionGroup: 1,
    sizeBytes: 4096,
    blobSha256: "sha",
    isFavorite: false,
    isTemplate: false,
    effectiveRole: "room_owner",
    capabilities: fullCaps(),
    createdAt: "2026-11-24T10:00:00Z",
    updatedAt: "2026-11-24T10:00:00Z",
    ...overrides
  };
}

function makeFolder(id: string, title: string, overrides: Partial<FolderEntry> = {}): FolderEntry {
  return {
    id,
    parentId: "fld-root",
    folderType: "regular",
    rootFolderType: "user_root",
    ownerId: "user-1",
    title,
    description: "",
    foldersCount: 0,
    filesCount: 0,
    usedBytes: 512,
    isFavorite: false,
    effectiveRole: "room_owner",
    capabilities: fullCaps(),
    createdAt: "2026-11-24T10:00:00Z",
    updatedAt: "2026-11-24T10:00:00Z",
    ...overrides
  };
}

const OWNER_USER: UserProfile = {
  id: "user-1",
  username: "alice",
  email: "alice@example.com",
  displayName: "Alice Chen",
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
  createdAt: "2026-11-24T08:00:00Z",
  updatedAt: "2026-11-24T08:00:00Z"
};

async function flushTurns(cycles = 6): Promise<void> {
  for (let i = 0; i < cycles; i += 1) {
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

describe("Round 8: 流式媒体零内存起播、灯箱滚轮缩放平移、文本编辑守护与筛选勾选收敛验收", () => {
  afterEach(() => {
    setLocale("zh-CN");
    vi.restoreAllMocks();
  });

  it("[R8-16 & R8-23] 音视频预览通过 POST /stream-ticket 零内存挂载受控流地址，透传外链凭证并在 Esc 关闭时彻底释放播放器", async () => {
    const harness = installRound8TestDom();
    try {
      const api = new DocSpaceApiClient("tok-r8");
      api.rememberFileShareCredential("vid-1", "shr-video-token", "pwd-777");
      let arrayBufferDownloads = 0;
      const seenRequests: Array<{ url: string; method: string; headers: Record<string, string>; body: string }> = [];

      vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const url = String(input);
        const method = init?.method ?? "GET";
        seenRequests.push({
          url,
          method,
          headers: (init?.headers ?? {}) as Record<string, string>,
          body: typeof init?.body === "string" ? init.body : ""
        });
        if (url === "/api/v1/files/vid-1/stream-ticket" && method === "POST") {
          return new Response(
            JSON.stringify({ success: true, data: { streamUrl: "/api/v1/files/vid-1/stream?ticket=st_abc123" } }),
            { status: 200 }
          );
        }
        if (url.includes("/download")) {
          arrayBufferDownloads += 1;
          return new Response(new Uint8Array([0, 1, 2]), { status: 200 });
        }
        return new Response(JSON.stringify({ success: true, data: {} }), { status: 200 });
      }));

      const mp4File = makeFile("vid-1", "demo-keynote.mp4", "mp4", {
        capabilities: fullCaps({ canDownload: false })
      });
      await openMediaOrCodePreviewModal({
        api,
        file: mp4File,
        isRoomDenyDownload: true,
        watermarkLabel: "VDR Confidential",
        historicalVersion: 2
      });

      expect(arrayBufferDownloads).toBe(0);
      const ticketCall = seenRequests.find((req) => req.url === "/api/v1/files/vid-1/stream-ticket");
      expect(ticketCall).toBeDefined();
      expect(ticketCall!.headers["X-DocSpace-Share-Token"]).toBe("shr-video-token");
      expect(ticketCall!.headers["X-DocSpace-Share-Password"]).toBe("pwd-777");
      expect(JSON.parse(ticketCall!.body)).toEqual({ version: 2 });

      const videoEl = harness.doc.querySelector("video")!;
      expect(videoEl).not.toBeNull();
      expect(videoEl.src).toBe("/api/v1/files/vid-1/stream?ticket=st_abc123");
      expect(videoEl.preload).toBe("metadata");
      expect(videoEl.getAttribute("controlsList")).toBe("nodownload");
      expect(harness.doc.querySelector(".ds-preview-watermark-layer")).not.toBeNull();

      harness.doc.dispatchKeydown("Escape");
      expect(videoEl.pauseCalls).toBeGreaterThanOrEqual(1);
      expect(videoEl.src).toBe("");
      expect(harness.doc.querySelector(".ds-media-lightbox")).toBeNull();
    } finally {
      harness.restore();
    }
  });

  it("[R8-05 & R8-18] 图片灯箱支持顶栏标题省略限宽、滚轮无级缩放、指针拖拽平移、双击切换及 m/n 与缩放百分比显示", async () => {
    const harness = installRound8TestDom();
    try {
      const api = new DocSpaceApiClient("tok-img");
      vi.stubGlobal("fetch", vi.fn(async (): Promise<Response> => {
        return new Response(new Uint8Array([137, 80, 78, 71]), { status: 200 });
      }));

      const img1 = makeFile("img-1", "01_cover.png", "png");
      const img2 = makeFile("img-2", "very_long_architecture_diagram_v2026_final_release.png", "png");
      const img3 = makeFile("img-3", "03_metrics.webp", "webp");

      await openMediaOrCodePreviewModal({
        api,
        file: img2,
        siblingFiles: [img1, img2, img3]
      });

      const titleStrong = harness.doc.querySelector(".ds-media-title")!;
      expect(titleStrong).not.toBeNull();
      expect(titleStrong.title).toBe(img2.title);
      expect(titleStrong.parentNode?.style.minWidth).toBe("0");

      const zoomBadge = harness.doc.querySelector('[data-preview-badge="zoom"]')!;
      const indexBadge = harness.doc.querySelector('[data-preview-badge="index"]')!;
      expect(zoomBadge.textContent).toBe("100%");
      expect(indexBadge.textContent).toBe("2 / 3");

      const canvas = harness.doc.querySelector(".ds-lightbox-canvas")!;
      const imgEl = harness.doc.querySelector(".ds-lightbox-image")!;
      const wheelEv = buildMockEvent("wheel", { deltaY: -120 });
      canvas.dispatchBubbling(wheelEv);
      expect(wheelEv.defaultPrevented).toBe(true);
      expect(zoomBadge.textContent).toBe("115%");
      expect(imgEl.style.transform).toContain("scale(1.15)");

      canvas.dispatchBubbling(buildMockEvent("pointerdown", { button: 0, clientX: 100, clientY: 100, pointerId: 1 }));
      expect(canvas.style.cursor).toBe("grabbing");
      canvas.dispatchBubbling(buildMockEvent("pointermove", { clientX: 165, clientY: 140, pointerId: 1 }));
      expect(imgEl.style.transform).toContain("translate(65px, 40px)");
      canvas.dispatchBubbling(buildMockEvent("pointerup", { pointerId: 1 }));
      expect(canvas.style.cursor).toBe("grab");

      canvas.dispatchBubbling(buildMockEvent("dblclick"));
      expect(zoomBadge.textContent).toBe("100%");
      expect(imgEl.style.transform).toContain("translate(0px, 0px) scale(1)");

      canvas.dispatchBubbling(buildMockEvent("dblclick"));
      expect(zoomBadge.textContent).toBe("200%");

      harness.doc.querySelector('[data-preview-action="next"]')?.click();
      await flushTurns(3);
      expect(harness.doc.querySelector('[data-preview-badge="index"]')?.textContent).toBe("3 / 3");
      expect(harness.doc.querySelector('[data-preview-badge="zoom"]')?.textContent).toBe("100%");
      harness.doc.dispatchKeydown("Escape");
    } finally {
      harness.restore();
    }
  });

  it("[R8-19] 文本编辑器支持 Tab 双空格缩进、Cmd/Ctrl+S 快捷保存及未保存修改按 Esc 触发确认框拦截", async () => {
    const harness = installRound8TestDom();
    try {
      const api = new DocSpaceApiClient("tok-txt");
      let savedContent = "";
      const tsFile = makeFile("code-1", "worker.ts", "ts");

      vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const url = String(input);
        if (url.includes("/files/code-1/download")) {
          return new Response(new TextEncoder().encode("function main() {\n}"), { status: 200 });
        }
        if (url.endsWith("/api/v1/files/code-1/content") && init?.method === "PUT") {
          savedContent = new TextDecoder().decode(init.body as Uint8Array);
          return new Response(JSON.stringify({ success: true, data: { ...tsFile, currentVersion: 2 } }), { status: 200 });
        }
        return new Response(JSON.stringify({ success: true, data: {} }), { status: 200 });
      }));

      await openMediaOrCodePreviewModal({ api, file: tsFile });
      harness.doc.querySelector('[data-preview-action="edit-text"]')?.click();
      const textarea = harness.doc.querySelector(".ds-text-editor-area")!;
      expect(textarea).not.toBeNull();

      textarea.value = "const x = 1;";
      textarea.setSelectionRange(0, 0);
      const tabEv = harness.doc.dispatchKeydown("Tab", { target: textarea });
      expect(tabEv.defaultPrevented).toBe(true);
      expect(textarea.value).toBe("  const x = 1;");
      expect(textarea.selectionStart).toBe(2);

      harness.doc.dispatchKeydown("Escape", { target: textarea });
      await flushTurns(2);
      expect(harness.doc.querySelector(".ds-media-lightbox")).not.toBeNull();
      const confirmCancelBtn = harness.doc.querySelector('[data-confirm-cancel="1"]');
      expect(confirmCancelBtn).not.toBeNull();
      confirmCancelBtn!.click();
      await flushTurns(2);
      expect(harness.doc.querySelector(".ds-text-editor-area")).not.toBeNull();

      const saveEv = harness.doc.dispatchKeydown("s", { target: textarea, metaKey: true });
      expect(saveEv.defaultPrevented).toBe(true);
      await flushTurns(4);
      expect(savedContent).toBe("  const x = 1;");
      expect(harness.doc.querySelector(".ds-text-editor-area")).toBeNull();

      harness.doc.querySelector('[data-preview-action="edit-text"]')?.click();
      const dirtyArea = harness.doc.querySelector(".ds-text-editor-area")!;
      dirtyArea.value = "unsaved draft";
      harness.doc.dispatchKeydown("Escape", { target: dirtyArea });
      await flushTurns(2);
      harness.doc.querySelector('[data-confirm-accept="1"]')?.click();
      await flushTurns(2);
      expect(harness.doc.querySelector(".ds-media-lightbox")).toBeNull();
    } finally {
      harness.restore();
    }
  });

  it("[R8-20] 切换类型筛选胶囊与搜索关键词时自动从 checkedFileIds 剔除被隐藏文件，杜绝批量误删", async () => {
    const harness = installRound8TestDom();
    let ctrl: DocSpaceWorkspaceController | null = null;
    try {
      const docA = makeFile("f-doc", "Plan.docx", "docx", { componentKind: "writer" });
      const sheetB = makeFile("f-sheet", "Finance.xlsx", "xlsx", { componentKind: "et" });
      const pdfC = makeFile("f-pdf", "Contract.pdf", "pdf", { componentKind: "pdf" });
      const myListing: FolderListing = {
        currentFolder: makeFolder("fld-root", "My Documents", { folderType: "user_root" }),
        breadcrumbs: [{ id: "fld-root", title: "My Documents", folderType: "user_root", level: 0, canCreateContent: true }],
        folders: [],
        files: [docA, sheetB, pdfC]
      };
      let submittedDeleteIds: string[] = [];

      vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const url = String(input);
        if (url.includes("/portal/bootstrap")) {
          return new Response(JSON.stringify({
            success: true,
            data: { isInitialized: true, portalTitle: "Space", brandName: "WO", defaultLocale: "zh-CN", tfaMode: "none" }
          }), { status: 200 });
        }
        if (url.includes("/auth/me")) {
          return new Response(JSON.stringify({ success: true, data: OWNER_USER }), { status: 200 });
        }
        if (url.includes("/sections/%40my") || url.includes("/sections/@my")) {
          return new Response(JSON.stringify({ success: true, data: myListing }), { status: 200 });
        }
        if (url.includes("/sections/%40trash") || url.includes("/sections/@trash")) {
          return new Response(JSON.stringify({ success: true, data: { breadcrumbs: [], folders: [], files: [] } }), { status: 200 });
        }
        if (url === "/api/v1/ops" && init?.method === "POST") {
          const parsed = JSON.parse(String(init.body ?? "{}")) as { fileIds?: string[] };
          submittedDeleteIds = parsed.fileIds ?? [];
          return new Response(JSON.stringify({
            success: true,
            data: { id: "op-1", opType: "delete", status: "completed", progress: 100 }
          }), { status: 200 });
        }
        return new Response(JSON.stringify({ success: true, data: [] }), { status: 200 });
      }));

      harness.setSearchQuery("?app=docspace&sdkMode=personal");
      ctrl = new DocSpaceWorkspaceController();
      ctrl.getApiClient().setAccessToken("tok-r8");
      ctrl.mount();
      await flushTurns(10);

      const selectAll = harness.doc.querySelector('input[data-ds-select-all="true"]')!;
      selectAll.click();
      expect(harness.doc.querySelectorAll("input[data-entry-checkbox]").filter((chk) => chk.checked).length).toBe(3);

      const filterPills = harness.doc.querySelectorAll(".ds-filter-pills-bar .ds-filter-pill");
      const etPill = filterPills.find((btn) => btn.textContent.includes("表格") || btn.textContent.includes("Spreadsheet"));
      expect(etPill).toBeDefined();
      etPill!.click();

      const allPill = harness.doc.querySelectorAll(".ds-filter-pills-bar .ds-filter-pill")[0]!;
      allPill.click();
      const remainingAfterPill = harness.doc
        .querySelectorAll("input[data-entry-checkbox]")
        .filter((chk) => chk.checked)
        .map((chk) => chk.dataset.entryCheckbox);
      expect(remainingAfterPill).toEqual(["f-sheet"]);

      harness.doc.querySelector('input[data-ds-select-all="true"]')?.click();
      const searchInput = harness.doc.querySelector(".ds-search-input")!;
      searchInput.value = "Contract";
      searchInput.dispatchBubbling(buildMockEvent("input", { target: searchInput }));

      harness.doc.querySelector('[data-bulk-action="delete"]')?.click();
      const dangerConfirmBtn = harness.doc.querySelector(".ds-modal-backdrop .ds-btn-danger");
      dangerConfirmBtn?.click();
      await flushTurns(4);
      expect(submittedDeleteIds).toEqual(["f-pdf"]);
    } finally {
      ctrl?.dispose();
      harness.restore();
    }
  });

  it("[R8-11 & R8-09 & R8-22 & R8-23] 系统子目录本地化、暗黑房间色提亮、文件夹容错续传过滤 .DS_Store 与历史版本秒开带水印", async () => {
    const harness = installRound8TestDom();
    try {
      setLocale("zh-CN");
      expect(formatFolderDisplayTitle({ title: "Knowledge", folderType: "ai_knowledge" })).toBe(t("docspace.r8.folderKnowledge"));
      expect(formatFolderDisplayTitle({ title: "ChatOutputs", folderType: "ai_chat_outputs" })).toBe(t("docspace.r8.folderChatOutputs"));
      expect(formatFolderDisplayTitle({ title: "InProcess", folderType: "in_process_form_folder" })).toBe(t("docspace.r8.folderFormsInProgress"));
      expect(formatFolderDisplayTitle({ title: "Done", folderType: "form_done_folder" })).toBe(t("docspace.r8.folderFormsCompleted"));
      expect(formatFolderDisplayTitle({ title: "CustomName", folderType: "ai_knowledge" })).toBe("CustomName");

      setLocale("en-US");
      expect(formatFolderDisplayTitle({ title: "InProcess", folderType: "in_process_form_folder" })).toBe(t("docspace.r8.folderFormsInProgress"));
      expect(formatFolderDisplayTitle({ title: "Done", folderType: "form_done_folder" })).toBe(t("docspace.r8.folderFormsCompleted"));
      setLocale("zh-CN");

      expect(isIgnoredSystemUploadFileName(".DS_Store")).toBe(true);
      expect(isIgnoredSystemUploadFileName("sub/Thumbs.db")).toBe(true);
      expect(isIgnoredSystemUploadFileName("desktop.ini")).toBe(true);
      expect(isIgnoredSystemUploadFileName("report.docx")).toBe(false);

      harness.doc.documentElement.dataset.dsTheme = "dark";
      const stage = harness.doc.createElement("div");
      const darkRoom = makeFolder("rm-dark", " Board VDR ", { folderType: "virtual_data_room", logoColor: "#1e293b" });
      const api = new DocSpaceApiClient("tok-misc");
      const noopCallbacks: CenterStageCallbacks = {
        onOpenFolder: () => undefined,
        onOpenFileInEditor: () => undefined,
        onSelectEntry: () => undefined,
        onOpenShareInspector: () => undefined,
        onOpenVersionsInspector: () => undefined,
        onToggleMultiSelectFile: () => undefined,
        onQuickCreateRoom: () => undefined,
        onMutated: () => undefined
      };
      renderEntriesListView(
        stage as unknown as HTMLElement,
        api,
        { breadcrumbs: [], folders: [darkRoom], files: [] },
        false,
        null,
        new Set(),
        false,
        noopCallbacks
      );
      const roomBadge = stage.querySelector(".ds-room-type-badge")!;
      expect(roomBadge.style.color).toContain("color-mix(in srgb, #1e293b 48%, #ffffff)");

      const mockFiles = [
        new File(["junk"], ".DS_Store"),
        new File(["fail"], "locked.txt"),
        new File(["good"], "valid.txt")
      ];
      const extracted = await extractDroppedTransferItems({
        items: [],
        files: mockFiles
      } as unknown as DataTransfer);
      expect(extracted.items.map((it) => it.file.name)).toEqual(["locked.txt", "valid.txt"]);

      const uploadedNames: string[] = [];
      let createdCount = 0;
      vi.spyOn(api, "uploadFileInChunks").mockImplementation(async (_fid, fileObj) => {
        if (fileObj.name === "locked.txt") throw new Error("File is locked");
        uploadedNames.push(fileObj.name);
        return makeFile("new-1", fileObj.name, "txt");
      });
      const okCount = await uploadRelativeFilesTree(
        api,
        "fld-root",
        extracted.items,
        undefined,
        [],
        false,
        undefined,
        { onCreatedAny: () => { createdCount += 1; }, onItemError: () => undefined }
      );
      expect(okCount).toBe(1);
      expect(createdCount).toBe(1);
      expect(uploadedNames).toEqual(["valid.txt"]);

      let resolveBytes: ((val: Uint8Array) => void) | null = null;
      vi.spyOn(api, "fetchVersionBytesForPreview").mockImplementation(
        () => new Promise<Uint8Array>((resolve) => { resolveBytes = resolve; })
      );
      vi.spyOn(api, "openEditorSession").mockResolvedValue({
        fileId: "hist-img",
        title: "scan.png",
        componentKind: "writer",
        currentVersion: 2,
        versionGroup: 1,
        docKey: "dk-1",
        mode: "view",
        isQuotaDegradedReadOnly: false,
        isLockedByOther: false,
        isCustomFilterMode: false,
        watermarkText: "VDR SecretTrace",
        permissions: {
          edit: false,
          download: false,
          print: false,
          copy: false,
          review: false,
          comment: false,
          fillForms: false,
          modifyFilter: false,
          modifyContentControl: false,
          protect: false
        }
      });
      const histImg = makeFile("hist-img", "scan.png", "png", { capabilities: fullCaps({ canDownload: true }) });
      const previewPromise = openNonOfficeHistoricalPreview(api, histImg, 1);
      expect(harness.doc.querySelector(".ds-media-lightbox")).not.toBeNull();
      resolveBytes!(new Uint8Array([137, 80, 78, 71]));
      await previewPromise;
      expect(harness.doc.querySelector('[data-preview-action="download"]')).toBeNull();
      expect(harness.doc.querySelector(".ds-preview-watermark-layer")).not.toBeNull();
      harness.doc.dispatchKeydown("Escape");
    } finally {
      harness.restore();
    }
  });
});
