import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../i18n";
import { closeWorkspaceAiChatDrawer, openAiChatDrawer, refreshActiveAiChatDrawerForLocale } from "../aiChatDrawer";
import { DocSpaceApiClient, DocSpaceApiError } from "../apiClient";
import { openDownloadAsModal } from "../fileDialogs";
import { renderFloatingProgressTray } from "../floatingProgress";
import { renderVersionsTab } from "../inspectorMetaHistory";
import { isNonOfficePreviewFile, openMediaOrCodePreviewModal } from "../mediaPreviewModal";
import { openPluginSandboxModal } from "../pluginsAndStoragesMount";
import type { EntryCapabilities, FileEntry, FolderEntry, FolderListing, UserProfile } from "../types";
import { createFileVisualBadge } from "../uiIcons";
import { DocSpaceWorkspaceController, registerHostEditorOpenHandler } from "../workspaceApp";
import { DocSpaceWorkspaceSocket } from "../wsClient";

interface ListenerRecord {
  fn: (ev: TestDomEvent) => void;
  capture: boolean;
}

interface TestDomEvent {
  type: string;
  key?: string;
  code?: string;
  shiftKey?: boolean;
  metaKey?: boolean;
  ctrlKey?: boolean;
  isComposing?: boolean;
  target?: unknown;
  source?: unknown;
  origin?: string;
  data?: unknown;
  defaultPrevented: boolean;
  propagationStopped: boolean;
  preventDefault: () => void;
  stopPropagation: () => void;
}

function makeTestEvent(type: string, extra: Partial<TestDomEvent> = {}): TestDomEvent {
  const ev: TestDomEvent = {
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

class MiniClassList {
  constructor(private readonly owner: MiniElement) {}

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
    const rm = new Set(names);
    this.owner.className = this.tokens().filter((tok) => !rm.has(tok)).join(" ");
  }

  contains(name: string): boolean {
    return this.tokens().includes(name);
  }

  toggle(name: string, force?: boolean): boolean {
    const has = this.contains(name);
    const next = force !== undefined ? force : !has;
    if (next) this.add(name);
    else this.remove(name);
    return next;
  }
}

function matchesSimpleSelector(el: MiniElement, rawSelector: string): boolean {
  const clean = rawSelector.trim();
  if (!clean) return false;
  if (clean.includes(",")) {
    return clean.split(",").some((part) => matchesSimpleSelector(el, part));
  }
  if (clean.startsWith(":scope > ")) {
    const sub = clean.slice(":scope > ".length).trim();
    return matchesSingleCompound(el, sub);
  }
  const parts = clean.split(/\s+/);
  if (parts.length > 1) {
    if (!matchesSingleCompound(el, parts[parts.length - 1]!)) return false;
    let cursor = el.parentNode;
    for (let i = parts.length - 2; i >= 0; i -= 1) {
      while (cursor && !matchesSingleCompound(cursor, parts[i]!)) {
        cursor = cursor.parentNode;
      }
      if (!cursor) return false;
      cursor = cursor.parentNode;
    }
    return true;
  }
  return matchesSingleCompound(el, clean);
}

function toKebabAttr(camelKey: string): string {
  return camelKey.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`);
}

function readAttrOrDataset(el: MiniElement, attrName: string): string | null {
  const direct = el.getAttribute(attrName);
  if (direct !== null) return direct;
  if (attrName.startsWith("data-")) {
    const propName = attrName.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
    if (propName in el.dataset) return el.dataset[propName] ?? null;
  }
  if (attrName === "role") return el.getAttribute("role");
  if (attrName === "type") return el.type || el.getAttribute("type");
  return null;
}

function matchesSingleCompound(el: MiniElement, compound: string): boolean {
  if (compound.endsWith(":last-of-type")) {
    return matchesSingleCompound(el, compound.replace(/:last-of-type$/, ""));
  }
  let rest = compound;
  const attrRegex = /\[([^\]=]+)(?:=['"]?([^'"\]]*)['"]?)?\]/g;
  let attrMatch = attrRegex.exec(rest);
  while (attrMatch) {
    const attrName = attrMatch[1]!.trim();
    const expectedVal = attrMatch[2];
    const actualVal = readAttrOrDataset(el, attrName);
    if (actualVal === null) return false;
    if (expectedVal !== undefined && actualVal !== expectedVal) return false;
    attrMatch = attrRegex.exec(rest);
  }
  rest = rest.replace(attrRegex, "");
  const idMatch = rest.match(/#([A-Za-z0-9_-]+)/);
  if (idMatch && el.id !== idMatch[1]) return false;
  rest = rest.replace(/#[A-Za-z0-9_-]+/g, "");
  const classMatches = [...rest.matchAll(/\.([A-Za-z0-9_-]+)/g)].map((item) => item[1]!);
  for (const cls of classMatches) {
    if (!el.classList.contains(cls)) return false;
  }
  rest = rest.replace(/\.[A-Za-z0-9_-]+/g, "").trim();
  if (rest && rest !== "*" && el.tagName.toLowerCase() !== rest.toLowerCase()) {
    return false;
  }
  return true;
}

class MiniElement {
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
  spellcheck = true;
  tabIndex = -1;
  src = "";
  href = "";
  download = "";
  alt = "";
  title = "";
  placeholder = "";
  referrerPolicy = "";
  scrollTop = 0;
  scrollHeight = 240;
  isContentEditable = false;
  contentWindow: Record<string, unknown> = { postMessage: vi.fn() };
  oncontextmenu: ((ev: TestDomEvent) => void) | null = null;
  oncopy: ((ev: TestDomEvent) => void) | null = null;
  style: Record<string, string> = { cssText: "", display: "" };
  readonly dataset: Record<string, string> = {};
  readonly classList = new MiniClassList(this);
  parentNode: MiniElement | null = null;
  readonly children: MiniElement[] = [];
  private rawText = "";
  private rawHtml = "";
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, ListenerRecord[]>();
  ownerDoc: MiniDocument | null = null;

  constructor(tag: string, ownerDoc?: MiniDocument) {
    this.tagName = tag.toUpperCase();
    this.ownerDoc = ownerDoc ?? null;
  }

  get isConnected(): boolean {
    if (!this.ownerDoc) return false;
    if (this === this.ownerDoc.body) return true;
    let cur = this.parentNode;
    while (cur) {
      if (cur === this.ownerDoc.body) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  get childElementCount(): number {
    return this.children.length;
  }

  get firstChild(): MiniElement | null {
    return this.children[0] ?? null;
  }

  get textContent(): string {
    if (this.children.length === 0) return this.rawText;
    return this.rawText + this.children.map((child) => child.textContent).join("");
  }

  set textContent(next: string) {
    this.rawText = String(next ?? "");
    this.children.length = 0;
  }

  get innerHTML(): string {
    if (this.rawHtml) return this.rawHtml;
    return this.textContent;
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
    if (name.startsWith("data-")) {
      const camel = name.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      if (camel in this.dataset) return this.dataset[camel]!;
    }
    for (const [key, val] of Object.entries(this.dataset)) {
      if (`data-${toKebabAttr(key)}` === name) return val;
    }
    return this.attrs.get(name) ?? null;
  }

  removeAttribute(name: string): void {
    this.attrs.delete(name);
    if (name === "src") this.src = "";
  }

  appendChild<TNode extends MiniElement>(node: TNode): TNode {
    if (node.tagName === "#DOCUMENT-FRAGMENT") {
      for (const fragChild of [...node.children]) {
        this.appendChild(fragChild);
      }
      return node;
    }
    if (node.parentNode) {
      const prevIdx = node.parentNode.children.indexOf(node);
      if (prevIdx >= 0) node.parentNode.children.splice(prevIdx, 1);
    }
    node.parentNode = this;
    node.ownerDoc = this.ownerDoc;
    this.propagateOwnerDoc(node);
    this.children.push(node);
    return node;
  }

  private propagateOwnerDoc(root: MiniElement): void {
    for (const sub of root.children) {
      sub.ownerDoc = this.ownerDoc;
      this.propagateOwnerDoc(sub);
    }
  }

  append(...items: Array<MiniElement | string>): void {
    for (const item of items) {
      if (typeof item === "string") {
        const textSpan = new MiniElement("#text", this.ownerDoc ?? undefined);
        textSpan.textContent = item;
        this.appendChild(textSpan);
      } else {
        this.appendChild(item);
      }
    }
  }

  prepend(...items: MiniElement[]): void {
    for (let i = items.length - 1; i >= 0; i -= 1) {
      const node = items[i]!;
      if (node.parentNode) node.remove();
      node.parentNode = this;
      node.ownerDoc = this.ownerDoc;
      this.propagateOwnerDoc(node);
      this.children.unshift(node);
    }
  }

  replaceChildren(...items: MiniElement[]): void {
    this.innerHTML = "";
    this.append(...items);
  }

  replaceWith(replacement: MiniElement): void {
    if (!this.parentNode) return;
    const parent = this.parentNode;
    const idx = parent.children.indexOf(this);
    if (idx < 0) return;
    this.parentNode = null;
    replacement.parentNode = parent;
    replacement.ownerDoc = parent.ownerDoc;
    parent.children[idx] = replacement;
  }

  remove(): void {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx >= 0) this.parentNode.children.splice(idx, 1);
    this.parentNode = null;
  }

  contains(other: MiniElement | null): boolean {
    let cur = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  closest(selector: string): MiniElement | null {
    let cur: MiniElement | null = this;
    while (cur) {
      if (cur.tagName !== "#TEXT" && matchesSimpleSelector(cur, selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  querySelector<TRes = MiniElement>(selector: string): TRes | null {
    const all = this.querySelectorAll<TRes>(selector);
    if (selector.trim().endsWith(":last-of-type")) {
      return all.length > 0 ? all[all.length - 1]! : null;
    }
    return all[0] ?? null;
  }

  querySelectorAll<TRes = MiniElement>(selector: string): TRes[] {
    const out: MiniElement[] = [];
    if (selector.trim().startsWith(":scope > ")) {
      for (const child of this.children) {
        if (child.tagName !== "#TEXT" && matchesSimpleSelector(child, selector)) out.push(child);
      }
      return out as unknown as TRes[];
    }
    const walk = (node: MiniElement): void => {
      for (const child of node.children) {
        if (child.tagName !== "#TEXT" && matchesSimpleSelector(child, selector)) {
          out.push(child);
        }
        walk(child);
      }
    };
    walk(this);
    return out as unknown as TRes[];
  }

  addEventListener(type: string, fn: (ev: TestDomEvent) => void, options?: boolean | { capture?: boolean }): void {
    const capture = typeof options === "boolean" ? options : Boolean(options?.capture);
    const list = this.listeners.get(type) ?? [];
    list.push({ fn, capture });
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, fn: (ev: TestDomEvent) => void): void {
    const list = this.listeners.get(type);
    if (!list) return;
    this.listeners.set(type, list.filter((rec) => rec.fn !== fn));
  }

  dispatchBubbling(ev: TestDomEvent): void {
    if (!ev.target) ev.target = this;
    const chain: MiniElement[] = [];
    let cur: MiniElement | null = this;
    while (cur) {
      chain.push(cur);
      cur = cur.parentNode;
    }
    for (const node of chain) {
      const list = [...(node.listeners.get(ev.type) ?? [])];
      for (const rec of list) {
        rec.fn(ev);
      }
      if (ev.type === "contextmenu" && node.oncontextmenu) {
        node.oncontextmenu(ev);
      }
      if (ev.propagationStopped) return;
    }
  }

  click(mods: { shiftKey?: boolean; metaKey?: boolean; ctrlKey?: boolean } = {}): void {
    if (this.disabled) return;
    if (this.tagName === "INPUT" && this.type === "checkbox") {
      this.checked = !this.checked;
    }
    const clickEv = makeTestEvent("click", { target: this, ...mods });
    this.dispatchBubbling(clickEv);
    if (this.tagName === "INPUT" && this.type === "checkbox" && !clickEv.defaultPrevented) {
      this.dispatchBubbling(makeTestEvent("change", { target: this }));
    }
  }

  focus(): void {
    if (this.ownerDoc) {
      this.ownerDoc.activeElement = this;
    }
    this.dispatchBubbling(makeTestEvent("focus", { target: this }));
  }

  blur(): void {
    if (this.ownerDoc && this.ownerDoc.activeElement === this) {
      this.ownerDoc.activeElement = this.ownerDoc.body;
    }
  }

  pause(): void {}
  load(): void {}
  select(): void {}
  scrollIntoView(): void {}
}

class MiniDocument {
  title = "";
  readonly documentElement: MiniElement;
  readonly body: MiniElement;
  activeElement: MiniElement;
  private readonly docListeners = new Map<string, ListenerRecord[]>();

  constructor() {
    this.documentElement = new MiniElement("html", this);
    this.body = new MiniElement("body", this);
    this.activeElement = this.body;
  }

  createElement(tag: string): MiniElement {
    return new MiniElement(tag, this);
  }

  createElementNS(_ns: string, tag: string): MiniElement {
    return new MiniElement(tag, this);
  }

  createDocumentFragment(): MiniElement {
    return new MiniElement("#document-fragment", this);
  }

  createTextNode(text: string): MiniElement {
    const node = new MiniElement("#text", this);
    node.textContent = text;
    return node;
  }

  getElementById(targetId: string): MiniElement | null {
    return this.body.querySelector(`#${targetId}`);
  }

  querySelector<TRes = MiniElement>(selector: string): TRes | null {
    return this.body.querySelector<TRes>(selector);
  }

  querySelectorAll<TRes = MiniElement>(selector: string): TRes[] {
    return this.body.querySelectorAll<TRes>(selector);
  }

  addEventListener(type: string, fn: (ev: TestDomEvent) => void, options?: boolean | { capture?: boolean }): void {
    const capture = typeof options === "boolean" ? options : Boolean(options?.capture);
    const list = this.docListeners.get(type) ?? [];
    list.push({ fn, capture });
    this.docListeners.set(type, list);
  }

  removeEventListener(type: string, fn: (ev: TestDomEvent) => void): void {
    const list = this.docListeners.get(type);
    if (!list) return;
    this.docListeners.set(type, list.filter((rec) => rec.fn !== fn));
  }

  dispatchKeydown(key: string, extra: Partial<TestDomEvent> = {}): TestDomEvent {
    const target = extra.target ?? this.activeElement;
    const ev = makeTestEvent("keydown", { key, code: key === " " ? "Space" : key, isComposing: false, target, ...extra });
    const list = [...(this.docListeners.get("keydown") ?? [])];
    for (const rec of list.filter((item) => item.capture)) {
      rec.fn(ev);
      if (ev.propagationStopped) return ev;
    }
    if (target instanceof MiniElement) {
      target.dispatchBubbling(ev);
      if (ev.propagationStopped) return ev;
    }
    for (const rec of list.filter((item) => !item.capture)) {
      rec.fn(ev);
      if (ev.propagationStopped) return ev;
    }
    return ev;
  }
}

interface InstalledHarness {
  doc: MiniDocument;
  setSearchQuery: (search: string) => void;
  dispatchWindowMessage: (ev: Partial<TestDomEvent>) => void;
  getMessageListenerCount: () => number;
  restore: () => void;
}

function installRound7TestDom(): InstalledHarness {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevElem = (globalThis as Record<string, unknown>).HTMLElement;
  const prevInput = (globalThis as Record<string, unknown>).HTMLInputElement;
  const prevStorage = globalThis.localStorage;
  const doc = new MiniDocument();
  const winListeners = new Map<string, Array<(ev: TestDomEvent) => void>>();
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
    setItem: (key: string, val: string) => {
      memStore.set(key, String(val));
    },
    removeItem: (key: string) => {
      memStore.delete(key);
    }
  };

  const mockWin = {
    location: locObj,
    history: { replaceState: vi.fn() },
    matchMedia: () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
    localStorage: mockStorage,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    addEventListener: (type: string, fn: (ev: TestDomEvent) => void) => {
      const arr = winListeners.get(type) ?? [];
      arr.push(fn);
      winListeners.set(type, arr);
    },
    removeEventListener: (type: string, fn: (ev: TestDomEvent) => void) => {
      const arr = winListeners.get(type);
      if (!arr) return;
      winListeners.set(type, arr.filter((item) => item !== fn));
    },
    dispatchEvent: (ev: Event) => {
      const arr = [...(winListeners.get(ev.type) ?? [])];
      for (const fn of arr) fn(ev as unknown as TestDomEvent);
      return !ev.defaultPrevented;
    }
  };

  (globalThis as Record<string, unknown>).HTMLElement = MiniElement;
  (globalThis as Record<string, unknown>).HTMLInputElement = MiniElement;
  (globalThis as Record<string, unknown>).document = doc;
  (globalThis as Record<string, unknown>).window = mockWin;
  (globalThis as Record<string, unknown>).localStorage = mockStorage;

  return {
    doc,
    setSearchQuery: (search: string) => {
      locObj.search = search;
      locObj.href = `http://localhost:8080/${search}`;
    },
    dispatchWindowMessage: (extra) => {
      const ev = makeTestEvent("message", extra);
      for (const fn of [...(winListeners.get("message") ?? [])]) fn(ev);
    },
    getMessageListenerCount: () => (winListeners.get("message") ?? []).length,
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

function makeTestFile(id: string, title: string, ext: string, overrides: Partial<FileEntry> = {}): FileEntry {
  return {
    id,
    folderId: "folder-root",
    rootFolderType: "user_root",
    ownerId: "user-1",
    title,
    ext,
    mimeType: "application/octet-stream",
    componentKind: "writer",
    currentVersion: 1,
    versionGroup: 1,
    sizeBytes: 2048,
    blobSha256: "abc",
    isFavorite: false,
    isTemplate: false,
    effectiveRole: "room_owner",
    capabilities: fullCaps(),
    createdAt: "2026-11-24T10:00:00Z",
    updatedAt: "2026-11-24T10:00:00Z",
    ...overrides
  };
}

function makeTestFolder(id: string, title: string): FolderEntry {
  return {
    id,
    parentId: "folder-root",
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
    updatedAt: "2026-11-24T10:00:00Z"
  };
}

const SAMPLE_USER: UserProfile = {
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

async function flushAsyncTurns(cycles = 4): Promise<void> {
  for (let i = 0; i < cycles; i += 1) {
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

describe("Round 7: 工作台区间多选、键盘导航、流式分片取消、防穿透与非办公在线预览验收", () => {
  afterEach(() => {
    setLocale("zh-CN");
    vi.restoreAllMocks();
  });

  it("[R7-01] 非办公文件 (.png / .md / .zip) 分流至在线预览弹窗，支持 Markdown 渲染/源码切换与纯文本直存且绝不塞入 Writer", async () => {
    const harness = installRound7TestDom();
    try {
      const pngFile = makeTestFile("f-png", "arch.png", "png", { capabilities: fullCaps({ canDownload: false }) });
      const mdFile = makeTestFile("f-md", "README.md", "md");
      const zipFile = makeTestFile("f-zip", "bundle.zip", "zip", { componentKind: "binary" });
      const docxFile = makeTestFile("f-docx", "Spec.docx", "docx");

      expect(isNonOfficePreviewFile(pngFile)).toBe(true);
      expect(isNonOfficePreviewFile(mdFile)).toBe(true);
      expect(isNonOfficePreviewFile(zipFile)).toBe(true);
      expect(isNonOfficePreviewFile(docxFile)).toBe(false);

      expect(createFileVisualBadge("writer", "sm", "png").textContent).toContain("IMG");
      expect(createFileVisualBadge("writer", "sm", "md").textContent).toContain("MD");
      expect(createFileVisualBadge("binary", "sm", "zip").textContent).toContain("ZIP");
      expect(createFileVisualBadge("writer", "sm", "ts").textContent).toContain("CODE");

      let savedPutBody: Uint8Array | null = null;
      const revokeSpy = vi.spyOn(URL, "revokeObjectURL");
      const api = new DocSpaceApiClient("tok-1");
      vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const url = String(input);
        if (url.includes("/files/f-png/download")) {
          return new Response(new Uint8Array([137, 80, 78, 71]), { status: 200 });
        }
        if (url.includes("/files/f-md/download")) {
          return new Response(new TextEncoder().encode("# Title\nLine two"), { status: 200 });
        }
        if (url.endsWith("/api/v1/files/f-md/content") && init?.method === "PUT") {
          savedPutBody = init.body as Uint8Array;
          return new Response(JSON.stringify({ success: true, data: { ...mdFile, currentVersion: 2 } }), { status: 200 });
        }
        return new Response(JSON.stringify({ success: true, data: {} }), { status: 200 });
      }));

      await openMediaOrCodePreviewModal({
        api,
        file: pngFile,
        isRoomDenyDownload: true,
        watermarkLabel: "Alice Chen"
      });
      const imgEl = harness.doc.querySelector(".ds-lightbox-image");
      expect(imgEl).not.toBeNull();
      expect(imgEl!.src.startsWith("blob:")).toBe(true);
      expect(harness.doc.querySelector('[data-preview-action="download"]')).toBeNull();
      expect(harness.doc.querySelector(".ds-preview-watermark-layer")).not.toBeNull();

      const zoomInBtn = harness.doc.querySelector('[data-preview-action="zoom-in"]');
      const rotateBtn = harness.doc.querySelector('[data-preview-action="rotate"]');
      zoomInBtn?.click();
      rotateBtn?.click();
      expect(imgEl!.style.transform).toContain("scale(1.25)");
      expect(imgEl!.style.transform).toContain("rotate(90deg)");

      harness.doc.dispatchKeydown("Escape");
      expect(harness.doc.querySelector(".ds-media-lightbox")).toBeNull();
      expect(revokeSpy).toHaveBeenCalled();

      await openMediaOrCodePreviewModal({ api, file: mdFile });
      expect(harness.doc.querySelector(".ds-md-rendered-view")).not.toBeNull();
      harness.doc.querySelector('[data-preview-action="md-source"]')?.click();
      expect(harness.doc.querySelector(".ds-code-gutter")?.textContent).toBe("1\n2");

      harness.doc.querySelector('[data-preview-action="edit-text"]')?.click();
      const textarea = harness.doc.querySelector(".ds-text-editor-area");
      expect(textarea).not.toBeNull();
      textarea!.value = "# Updated Heading\nPlain UTF-8 content";
      harness.doc.querySelector('[data-preview-action="save-text"]')?.click();
      await flushAsyncTurns();
      expect(savedPutBody).not.toBeNull();
      expect(new TextDecoder().decode(savedPutBody!)).toBe("# Updated Heading\nPlain UTF-8 content");
      harness.doc.dispatchKeydown("Escape");

      await openMediaOrCodePreviewModal({ api, file: zipFile });
      expect(harness.doc.querySelector(".ds-binary-preview-card")).not.toBeNull();
      harness.doc.dispatchKeydown("Escape");

      openDownloadAsModal(api, zipFile);
      const modalButtons = harness.doc.querySelectorAll(".ds-modal button");
      expect(modalButtons.some((btn) => btn.textContent === "DOCX" || btn.textContent === "PDF")).toBe(false);
    } finally {
      harness.restore();
    }
  });

  it("[R7-03/04/22/26] 工作台支持 Shift 区间勾选、Ctrl/Meta 累加切换、ArrowDown+Space 勾选、独立批量条与弹窗防穿透", async () => {
    const harness = installRound7TestDom();
    let ctrl: DocSpaceWorkspaceController | null = null;
    try {
      const folderA = makeTestFolder("fld-1", "01_Design");
      const fileB = makeTestFile("fil-2", "02_Readme.md", "md");
      const fileC = makeTestFile("fil-3", "03_Budget.xlsx", "xlsx", { componentKind: "et" });
      const fileD = makeTestFile("fil-4", "04_Archive.zip", "zip", { componentKind: "binary" });
      const myListing: FolderListing = {
        currentFolder: { ...makeTestFolder("folder-root", "My Documents"), folderType: "user_root" },
        breadcrumbs: [{ id: "folder-root", title: "My Documents", folderType: "user_root", level: 0, canCreateContent: true }],
        folders: [folderA],
        files: [fileB, fileC, fileD]
      };

      const deletedFileIds: string[] = [];
      let hostEditorCalls = 0;
      registerHostEditorOpenHandler(() => {
        hostEditorCalls += 1;
      });

      vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const url = String(input);
        if (url.includes("/portal/bootstrap")) {
          return new Response(JSON.stringify({
            success: true,
            data: { isInitialized: true, portalTitle: "Space", brandName: "WO", defaultLocale: "zh-CN", tfaMode: "none" }
          }), { status: 200 });
        }
        if (url.includes("/auth/me")) {
          return new Response(JSON.stringify({ success: true, data: SAMPLE_USER }), { status: 200 });
        }
        if (url.includes("/sections/%40my") || url.includes("/sections/@my")) {
          return new Response(JSON.stringify({ success: true, data: myListing }), { status: 200 });
        }
        if (url.includes("/sections/%40trash") || url.includes("/sections/@trash")) {
          return new Response(JSON.stringify({ success: true, data: { breadcrumbs: [], folders: [], files: [] } }), { status: 200 });
        }
        if (url.includes("/files/fil-2/download")) {
          return new Response(new TextEncoder().encode("# Markdown Preview"), { status: 200 });
        }
        if (url.startsWith("/api/v1/files/") && init?.method === "DELETE") {
          deletedFileIds.push(url);
          return new Response(JSON.stringify({ success: true, data: { deleted: true } }), { status: 200 });
        }
        return new Response(JSON.stringify({ success: true, data: [] }), { status: 200 });
      }));

      harness.setSearchQuery("?app=docspace&sdkMode=personal");
      ctrl = new DocSpaceWorkspaceController();
      ctrl.getApiClient().setAccessToken("tok-owner");
      ctrl.mount();
      await flushAsyncTurns(10);

      const rows = harness.doc.querySelectorAll(".ds-entry-row");
      expect(rows.length).toBe(4);

      rows[0]!.click();
      rows[2]!.click({ shiftKey: true });
      const checkedAfterShift = harness.doc.querySelectorAll("input[data-entry-checkbox]").filter((chk) => chk.checked);
      expect(checkedAfterShift.map((chk) => chk.dataset.entryCheckbox)).toEqual(["fld-1", "fil-2", "fil-3"]);

      const bulkBar = harness.doc.querySelector(".ds-bulk-action-bar");
      expect(bulkBar).not.toBeNull();
      expect(bulkBar!.getAttribute("role")).toBe("toolbar");
      expect(harness.doc.querySelector(".ds-toolbar .ds-bulk-action-bar")).toBeNull();

      rows[1]!.click({ ctrlKey: true });
      const checkedAfterCtrl = harness.doc.querySelectorAll("input[data-entry-checkbox]").filter((chk) => chk.checked);
      expect(checkedAfterCtrl.map((chk) => chk.dataset.entryCheckbox)).toEqual(["fld-1", "fil-3"]);
      expect(hostEditorCalls).toBe(0);

      harness.doc.querySelector('[data-bulk-action="clear"]')?.click();
      expect(harness.doc.querySelector(".ds-bulk-action-bar")).toBeNull();

      rows[0]!.focus();
      harness.doc.dispatchKeydown("ArrowDown");
      expect(harness.doc.activeElement).toBe(rows[1]);
      harness.doc.dispatchKeydown(" ");
      const afterSpaceChecked = harness.doc.querySelectorAll("input[data-entry-checkbox]").filter((chk) => chk.checked);
      expect(afterSpaceChecked.map((chk) => chk.dataset.entryCheckbox)).toEqual(["fil-2"]);

      const titleSpan = rows[1]!.querySelector(".ds-entry-title-text");
      titleSpan?.click();
      await flushAsyncTurns(4);
      expect(hostEditorCalls).toBe(0);
      expect(harness.doc.querySelector(".ds-media-lightbox")).not.toBeNull();

      harness.doc.dispatchKeydown("Delete");
      expect(deletedFileIds).toEqual([]);
      harness.doc.dispatchKeydown("Escape");
      expect(harness.doc.querySelector(".ds-media-lightbox")).toBeNull();

      const toolbarBtn = harness.doc.querySelector(".ds-toolbar button");
      toolbarBtn?.focus();
      const enterOnBtnEv = harness.doc.dispatchKeydown("Enter", { target: toolbarBtn! });
      expect(enterOnBtnEv.defaultPrevented).toBe(false);
      expect(hostEditorCalls).toBe(0);
    } finally {
      ctrl?.dispose();
      harness.restore();
    }
  });

  it("[R7-05] uploadFileInChunks 使用 Blob.slice 按片流式读取并在 AbortController 取消时调用 DELETE /api/v1/uploads/{sessionId}", async () => {
    const harness = installRound7TestDom();
    try {
      const client = new DocSpaceApiClient("tok-upload");
      const totalBytes = 6 * 1024 * 1024;
      const backingBlob = new Blob([new Uint8Array(totalBytes)]);
      let fullArrayBufferCalled = 0;
      const observedSlices: Array<[number, number]> = [];
      const observedUrls: string[] = [];

      const streamingFile = {
        name: "dataset.bin",
        size: totalBytes,
        arrayBuffer: async (): Promise<ArrayBuffer> => {
          fullArrayBufferCalled += 1;
          return backingBlob.arrayBuffer();
        },
        slice: (start = 0, end = totalBytes): Blob => {
          observedSlices.push([start, end]);
          return backingBlob.slice(start, end);
        }
      };

      const abortCtrl = new AbortController();
      vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const url = String(input);
        observedUrls.push(`${init?.method ?? "GET"} ${url}`);
        if (url.endsWith("/upload-sessions")) {
          return new Response(
            JSON.stringify({ success: true, data: { sessionId: "sess-r7", receivedBytes: 0, totalSizeBytes: totalBytes } }),
            { status: 201 }
          );
        }
        if (url.includes("/api/v1/uploads/sess-r7?offset=0")) {
          abortCtrl.abort();
          return new Response(
            JSON.stringify({ success: true, data: { sessionId: "sess-r7", receivedBytes: 5 * 1024 * 1024, totalSizeBytes: totalBytes } }),
            { status: 200 }
          );
        }
        if (url === "/api/v1/uploads/sess-r7" && init?.method === "DELETE") {
          return new Response(JSON.stringify({ success: true, data: { cancelled: true } }), { status: 200 });
        }
        return new Response(JSON.stringify({ success: true, data: {} }), { status: 200 });
      }));

      let caughtError: unknown = null;
      try {
        await client.uploadFileInChunks("fld-1", streamingFile, "overwrite", () => undefined, abortCtrl.signal);
      } catch (err: unknown) {
        caughtError = err;
      }
      expect(fullArrayBufferCalled).toBe(0);
      expect(observedSlices).toEqual([[0, 5 * 1024 * 1024]]);
      expect(caughtError).toBeInstanceOf(DocSpaceApiError);
      expect((caughtError as DocSpaceApiError).code).toBe("UPLOAD_CANCELLED");
      expect(observedUrls).toContain("DELETE /api/v1/uploads/sess-r7");

      const tray = harness.doc.createElement("div");
      let cancelClicked = false;
      renderFloatingProgressTray(
        tray as unknown as HTMLElement,
        [{ id: "u-1", fileName: "big.mp4", progressPercent: 40, status: "uploading", onCancel: () => { cancelClicked = true; } }],
        [],
        () => undefined
      );
      const cancelBtn = tray.querySelector('[data-upload-cancel="u-1"]');
      expect(cancelBtn).not.toBeNull();
      cancelBtn!.click();
      expect(cancelClicked).toBe(true);
    } finally {
      harness.restore();
    }
  });

  it("[R7-08/12/14/25/28] 外链文件凭证头透传、二进制 Diff 屏蔽、插件 Esc 释放、WS 防重入退避与切语言保留 AI 抽屉滚动位置", async () => {
    const harness = installRound7TestDom();
    try {
      const api = new DocSpaceApiClient("tok-member");
      api.rememberFileShareCredential("shared-doc-1", "shr-tok-99", "pass-888");
      const capturedHeaders: Record<string, Record<string, string>> = {};

      vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const url = String(input);
        capturedHeaders[url] = (init?.headers ?? {}) as Record<string, string>;
        if (url.includes("/versions") && !url.includes("/download")) {
          return new Response(JSON.stringify({
            success: true,
            data: [
              { fileId: "shared-doc-1", version: 2, versionGroup: 1, isCurrent: true, sizeBytes: 20, blobSha256: "h2", comment: "", createdBy: "u1", createdAt: "2026-11-24T10:00:00Z" },
              { fileId: "shared-doc-1", version: 1, versionGroup: 1, isCurrent: false, sizeBytes: 18, blobSha256: "h1", comment: "", createdBy: "u1", createdAt: "2026-11-24T09:00:00Z" }
            ]
          }), { status: 200 });
        }
        if (url.includes("/versions/1/download")) {
          return new Response(new TextEncoder().encode("old line\nshared line"), { status: 200 });
        }
        if (url.includes("/versions/2/download")) {
          return new Response(new TextEncoder().encode("new line\nshared line"), { status: 200 });
        }
        return new Response(JSON.stringify({ success: true, data: [] }), { status: 200 });
      }));

      await api.saveRawFileContent("shared-doc-1", new TextEncoder().encode("hello"));
      expect(capturedHeaders["/api/v1/files/shared-doc-1/content"]?.["X-DocSpace-Share-Token"]).toBe("shr-tok-99");
      expect(capturedHeaders["/api/v1/files/shared-doc-1/content"]?.["X-DocSpace-Share-Password"]).toBe("pass-888");

      const verHost = harness.doc.createElement("div");
      const txtFile = makeTestFile("shared-doc-1", "notes.txt", "txt", { currentVersion: 2 });
      await renderVersionsTab(verHost as unknown as HTMLElement, api, txtFile, () => undefined);
      const txtDiffBtn = verHost.querySelectorAll("button").find((btn) => btn.textContent.includes("对比") || btn.textContent.includes("Compare"));
      txtDiffBtn?.click();
      await flushAsyncTurns(4);
      expect(harness.doc.querySelector(".ds-diff-container")).not.toBeNull();
      expect(harness.doc.querySelector(".ds-diff-add")).not.toBeNull();
      expect(harness.doc.querySelector(".ds-diff-del")).not.toBeNull();
      harness.doc.querySelector(".ds-modal-backdrop")?.remove();

      const binHost = harness.doc.createElement("div");
      const binFile = makeTestFile("shared-doc-1", "archive.zip", "zip", { componentKind: "binary" });
      await renderVersionsTab(binHost as unknown as HTMLElement, api, binFile, () => undefined);
      const binDiffBtn = binHost.querySelectorAll("button").find((btn) => btn.textContent.includes("对比") || btn.textContent.includes("Compare"));
      binDiffBtn?.click();
      await flushAsyncTurns(4);
      expect(harness.doc.querySelector(".ds-empty-hint")).not.toBeNull();
      harness.doc.querySelector(".ds-modal-backdrop")?.remove();

      const beforeCount = harness.getMessageListenerCount();
      openPluginSandboxModal({
        id: "plg-demo",
        pluginKey: "demo",
        name: "Demo Plugin",
        version: "1.0.0",
        description: "",
        entryUrl: "https://plugin.example.com/entry.html",
        mountPoint: "toolbar",
        isEnabled: true
      });
      const plgBackdrop = harness.doc.querySelector('.ds-modal-backdrop[data-plugin-id="plg-demo"]');
      expect(plgBackdrop).not.toBeNull();
      expect(harness.getMessageListenerCount()).toBe(beforeCount + 1);
      harness.doc.dispatchKeydown("Escape");
      expect(harness.doc.querySelector('.ds-modal-backdrop[data-plugin-id="plg-demo"]')).toBeNull();
      expect(harness.getMessageListenerCount()).toBe(beforeCount);

      let closedOldCount = 0;
      const createdSockets: Array<{ onclose: ((ev: CloseEvent) => void) | null }> = [];
      class FakeWs {
        static readonly CONNECTING = 0;
        static readonly OPEN = 1;
        static readonly CLOSED = 3;
        readyState = 1;
        onopen: (() => void) | null = null;
        onmessage: ((ev: MessageEvent<string>) => void) | null = null;
        onclose: ((ev: CloseEvent) => void) | null = null;
        onerror: (() => void) | null = null;
        constructor(public readonly url: string) {
          createdSockets.push(this);
        }
        close(): void {
          closedOldCount += 1;
          this.readyState = 3;
        }
      }
      vi.stubGlobal("WebSocket", FakeWs);
      const wsClient = new DocSpaceWorkspaceSocket(
        () => ({ accessToken: "tok", linkToken: "" }),
        () => undefined,
        () => undefined
      );
      wsClient.connect();
      wsClient.connect();
      expect(closedOldCount).toBe(1);
      createdSockets[1]!.onclose?.({ code: 4001 } as CloseEvent);
      wsClient.dispose();

      setLocale("zh-CN");
      openAiChatDrawer(api, {
        contextTitle: "研发空间",
        targetSaveFolderId: "folder-root",
        systemContextText: "sys"
      }, () => undefined, true);
      const firstDrawer = harness.doc.getElementById("ds-ai-chat-drawer");
      expect(firstDrawer?.textContent).toContain("AI 智能体对话");
      const firstMsgList = firstDrawer!.querySelector(".ds-ai-messages")!;
      firstMsgList.scrollTop = 168;

      setLocale("en-US");
      refreshActiveAiChatDrawerForLocale({ contextTitle: "R&D Space" });
      await flushAsyncTurns(2);
      const secondDrawer = harness.doc.getElementById("ds-ai-chat-drawer");
      expect(secondDrawer?.textContent).not.toContain("AI 智能体对话");
      expect(secondDrawer!.querySelector(".ds-ai-messages")!.scrollTop).toBe(168);
    } finally {
      harness.restore();
    }
  });
});
