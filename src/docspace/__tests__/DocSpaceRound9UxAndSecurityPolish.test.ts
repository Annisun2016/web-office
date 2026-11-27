import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale, t } from "../../i18n";
import { renderAccountsDirectoryPanel } from "../adminAccountsView";
import { openReadonlyCopyModal, openSingleInputModal } from "../adminModals";
import { applyWorkspaceTheme, initSavedWorkspaceTheme } from "../aiAgentAndThemeExt";
import { DocSpaceApiClient } from "../apiClient";
import { closeActiveContextMenu, ctxItem, openContextMenuAt } from "../contextMenuEngine";
import { renderDeveloperToolsPanel } from "../devToolsViews";
import { renderInspectorDrawer, type SelectedItemRef } from "../inspectorDrawer";
import { renderShareAndLinksTab } from "../inspectorShareSection";
import { buildPortalGovernanceCard, inspectWebhookDeliveryDetail } from "../portalGovernanceViews";
import { renderProfileCenterView } from "../profileView";
import { encodeQrCodeMatrix, renderQrCodeSvgElement, tryRenderQrCodeSvgElement } from "../qrCodeGenerator";
import { buildDocSpaceSidebar, isAllowedBrandLogoUrl } from "../sidebarNav";
import type { EntryCapabilities, ExternalLinkRecord, FileEntry, UserProfile } from "../types";

interface ListenerRecord {
  fn: (ev: MockDomEvent) => void;
  capture: boolean;
}

interface MockDomEvent {
  type: string;
  key?: string;
  clientX?: number;
  clientY?: number;
  isComposing?: boolean;
  detail?: unknown;
  target?: unknown;
  defaultPrevented: boolean;
  propagationStopped: boolean;
  preventDefault: () => void;
  stopPropagation: () => void;
}

function createMockDomEvent(type: string, extra: Partial<MockDomEvent> = {}): MockDomEvent {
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
    for (const name of names) {
      if (name) next.add(name);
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
    const shouldAdd = force !== undefined ? force : !this.contains(name);
    if (shouldAdd) this.add(name);
    else this.remove(name);
    return shouldAdd;
  }
}

function readAttrValue(el: MockElement, attrName: string): string | null {
  const direct = el.getAttribute(attrName);
  if (direct !== null) return direct;
  if (attrName.startsWith("data-")) {
    const camel = attrName.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
    if (camel in el.dataset) return el.dataset[camel] ?? null;
  }
  if (attrName === "type") return el.type || el.getAttribute("type");
  if (attrName === "role") return el.getAttribute("role");
  return null;
}

function matchesSimpleSelector(el: MockElement, compound: string): boolean {
  let rest = compound.trim();
  const attrRegex = /\[([^\]=]+)(?:=['"]?([^'"\]]*)['"]?)?\]/g;
  let match = attrRegex.exec(rest);
  while (match) {
    const actual = readAttrValue(el, match[1]!.trim());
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
  rest = rest.replace(/\.[A-Za-z0-9_-]+/g, "").replace(/:not\([^)]*\)/g, "").trim();
  return !rest || rest === "*" || el.tagName.toLowerCase() === rest.toLowerCase();
}

function matchesCssSelector(el: MockElement, rawSelector: string): boolean {
  const clean = rawSelector.trim();
  if (!clean) return false;
  if (clean.includes(",")) return clean.split(",").some((part) => matchesCssSelector(el, part));
  if (clean.startsWith(":scope > ")) return matchesSimpleSelector(el, clean.slice(9));
  const parts = clean.split(/\s+/);
  if (parts.length === 1) return matchesSimpleSelector(el, clean);
  if (!matchesSimpleSelector(el, parts[parts.length - 1]!)) return false;
  let cursor = el.parentNode;
  for (let i = parts.length - 2; i >= 0; i -= 1) {
    while (cursor && !matchesSimpleSelector(cursor, parts[i]!)) cursor = cursor.parentNode;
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
  min = "";
  step = "";
  accept = "";
  placeholder = "";
  title = "";
  src = "";
  alt = "";
  checked = false;
  selected = false;
  disabled = false;
  readOnly = false;
  required = false;
  rows = 2;
  tabIndex = -1;
  scrollTop = 0;
  offsetWidth = 0;
  offsetHeight = 0;
  mockRect: { left: number; top: number; width: number; height: number } = { left: 0, top: 0, width: 180, height: 32 };
  style: Record<string, string> = { cssText: "", display: "", left: "", top: "", maxWidth: "", minWidth: "" };
  readonly dataset: Record<string, string> = {};
  readonly classList = new MockClassList(this);
  parentNode: MockElement | null = null;
  readonly children: MockElement[] = [];
  ownerDoc: MockDocument | null;
  private rawText = "";
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, ListenerRecord[]>();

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
    return this.children.filter((item) => item.tagName !== "#TEXT").length;
  }

  get firstChild(): MockElement | null {
    return this.children[0] ?? null;
  }

  get lastElementChild(): MockElement | null {
    const elems = this.children.filter((item) => item.tagName !== "#TEXT");
    return elems[elems.length - 1] ?? null;
  }

  get options(): MockElement[] {
    return this.children.filter((item) => item.tagName === "OPTION");
  }

  get textContent(): string {
    if (this.children.length === 0) return this.rawText;
    return this.rawText + this.children.map((child) => child.textContent).join("");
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
    const parsedLeft = this.style.left ? Number.parseFloat(this.style.left) : this.mockRect.left;
    const parsedTop = this.style.top ? Number.parseFloat(this.style.top) : this.mockRect.top;
    const rawW = this.offsetWidth > 0 ? this.offsetWidth : this.mockRect.width;
    const capW = this.style.maxWidth ? Number.parseFloat(this.style.maxWidth) : rawW;
    const width = Number.isFinite(capW) ? Math.min(rawW, capW) : rawW;
    const height = this.offsetHeight > 0 ? this.offsetHeight : this.mockRect.height;
    const left = Number.isFinite(parsedLeft) ? parsedLeft : 0;
    const top = Number.isFinite(parsedTop) ? parsedTop : 0;
    return {
      x: left,
      y: top,
      left,
      top,
      width,
      height,
      right: left + width,
      bottom: top + height,
      toJSON: () => ({})
    } as DOMRect;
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

  appendChild<TNode extends MockElement>(node: TNode): TNode {
    if (node.tagName === "#DOCUMENT-FRAGMENT") {
      for (const child of [...node.children]) this.appendChild(child);
      return node;
    }
    if (node.parentNode) node.remove();
    node.parentNode = this;
    node.ownerDoc = this.ownerDoc;
    this.children.push(node);
    if (this.tagName === "SELECT" && node.tagName === "OPTION" && (!this.value || node.selected)) {
      this.value = node.value;
    }
    return node;
  }

  append(...items: Array<MockElement | string>): void {
    for (const item of items) {
      if (typeof item === "string") {
        const textNode = new MockElement("#text", this.ownerDoc ?? undefined);
        textNode.textContent = item;
        this.appendChild(textNode);
      } else {
        this.appendChild(item);
      }
    }
  }

  replaceChildren(...items: Array<MockElement | string>): void {
    for (const child of this.children) child.parentNode = null;
    this.children.length = 0;
    this.rawText = "";
    this.append(...items);
  }

  remove(): void {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx >= 0) this.parentNode.children.splice(idx, 1);
    this.parentNode = null;
  }

  contains(target: MockElement | null): boolean {
    let cur = target;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  closest(selector: string): MockElement | null {
    let cur: MockElement | null = this;
    while (cur) {
      if (cur.tagName !== "#TEXT" && matchesCssSelector(cur, selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  querySelector<TRes = MockElement>(selector: string): TRes | null {
    return this.querySelectorAll<TRes>(selector)[0] ?? null;
  }

  querySelectorAll<TRes = MockElement>(selector: string): TRes[] {
    const matched: MockElement[] = [];
    if (selector.trim().startsWith(":scope > ")) {
      for (const child of this.children) {
        if (child.tagName !== "#TEXT" && matchesCssSelector(child, selector)) matched.push(child);
      }
      return matched as unknown as TRes[];
    }
    const walk = (node: MockElement): void => {
      for (const child of node.children) {
        if (child.tagName !== "#TEXT" && matchesCssSelector(child, selector)) matched.push(child);
        walk(child);
      }
    };
    walk(this);
    return matched as unknown as TRes[];
  }

  addEventListener(type: string, fn: (ev: MockDomEvent) => void, opts?: boolean | { capture?: boolean }): void {
    const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
    const list = this.listeners.get(type) ?? [];
    list.push({ fn, capture });
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, fn: (ev: MockDomEvent) => void): void {
    const list = this.listeners.get(type);
    if (list) this.listeners.set(type, list.filter((entry) => entry.fn !== fn));
  }

  dispatchEvent(ev: MockDomEvent): boolean {
    if (!ev.target) ev.target = this;
    let cur: MockElement | null = this;
    while (cur) {
      for (const rec of [...(cur.listeners.get(ev.type) ?? [])]) {
        rec.fn(ev);
      }
      if (ev.propagationStopped) break;
      cur = cur.parentNode;
    }
    return !ev.defaultPrevented;
  }

  click(): void {
    if (this.disabled) return;
    if (this.tagName === "INPUT" && this.type === "checkbox") {
      this.checked = !this.checked;
    }
    const ev = createMockDomEvent("click", { target: this });
    this.dispatchEvent(ev);
    if (this.tagName === "INPUT" && this.type === "checkbox" && !ev.defaultPrevented) {
      this.dispatchEvent(createMockDomEvent("change", { target: this }));
    }
  }

  focus(): void {
    if (this.ownerDoc) this.ownerDoc.activeElement = this;
  }
}

class MockDocument {
  readonly documentElement: MockElement;
  readonly body: MockElement;
  activeElement: MockElement;
  private readonly docListeners = new Map<string, ListenerRecord[]>();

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
    const textEl = new MockElement("#text", this);
    textEl.textContent = text;
    return textEl;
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

  dispatchKeyDown(key: string): void {
    const ev = createMockDomEvent("keydown", { key, target: this.activeElement });
    for (const rec of [...(this.docListeners.get("keydown") ?? [])]) {
      rec.fn(ev);
    }
  }
}

interface MockEnvHandle {
  doc: MockDocument;
  storage: Map<string, string>;
  dispatchedEvents: MockDomEvent[];
  triggerMediaChange: (prefersDark: boolean) => void;
  restore: () => void;
}

function installRound9DomEnvironment(viewportWidth = 1024, viewportHeight = 768, initialDark = false): MockEnvHandle {
  const doc = new MockDocument();
  const storage = new Map<string, string>();
  const winListeners = new Map<string, Array<(ev: MockDomEvent) => void>>();
  const mediaListeners: Array<() => void> = [];
  const dispatchedEvents: MockDomEvent[] = [];
  let mediaDarkState = initialDark;

  const prevWindow = (globalThis as Record<string, unknown>).window;
  const prevDocument = (globalThis as Record<string, unknown>).document;
  const prevLocalStorage = (globalThis as Record<string, unknown>).localStorage;
  const prevCustomEvent = (globalThis as Record<string, unknown>).CustomEvent;
  const prevFetch = (globalThis as Record<string, unknown>).fetch;

  const mockStorage = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, val: string) => { storage.set(key, String(val)); },
    removeItem: (key: string) => { storage.delete(key); }
  };
  const matchMediaFn = vi.fn(() => ({
    get matches(): boolean { return mediaDarkState; },
    addEventListener: (_type: string, cb: () => void) => { mediaListeners.push(cb); },
    removeEventListener: vi.fn()
  }));
  const mockWin = {
    innerWidth: viewportWidth,
    innerHeight: viewportHeight,
    location: { origin: "https://docs.corp.test", search: "" },
    matchMedia: matchMediaFn,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    addEventListener: (type: string, fn: (ev: MockDomEvent) => void) => {
      const arr = winListeners.get(type) ?? [];
      arr.push(fn);
      winListeners.set(type, arr);
    },
    removeEventListener: (type: string, fn: (ev: MockDomEvent) => void) => {
      const arr = winListeners.get(type);
      if (arr) winListeners.set(type, arr.filter((cb) => cb !== fn));
    },
    dispatchEvent: (ev: MockDomEvent) => {
      dispatchedEvents.push(ev);
      for (const fn of [...(winListeners.get(ev.type) ?? [])]) fn(ev);
      return true;
    }
  };
  class PolyfillCustomEvent {
    readonly type: string;
    readonly detail: unknown;
    defaultPrevented = false;
    propagationStopped = false;
    constructor(type: string, init?: { detail?: unknown }) {
      this.type = type;
      this.detail = init?.detail;
    }
    preventDefault(): void { this.defaultPrevented = true; }
    stopPropagation(): void { this.propagationStopped = true; }
  }

  Object.assign(globalThis, {
    window: mockWin,
    document: doc,
    localStorage: mockStorage,
    CustomEvent: PolyfillCustomEvent,
    fetch: vi.fn(async () => ({ ok: true, json: async () => ({ data: {} }) }))
  });

  return {
    doc,
    storage,
    dispatchedEvents,
    triggerMediaChange: (prefersDark: boolean) => {
      mediaDarkState = prefersDark;
      for (const cb of [...mediaListeners]) cb();
    },
    restore: () => {
      closeActiveContextMenu();
      Object.assign(globalThis, {
        window: prevWindow,
        document: prevDocument,
        localStorage: prevLocalStorage,
        CustomEvent: prevCustomEvent,
        fetch: prevFetch
      });
    }
  };
}

function makeFullCapabilities(overrides: Partial<EntryCapabilities> = {}): EntryCapabilities {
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

function makeSampleFileEntry(): FileEntry {
  return {
    id: "file-r9-1",
    folderId: "folder-root",
    rootFolderType: "user_root",
    ownerId: "user-owner",
    title: "季度经营分析.docx",
    ext: ".docx",
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    componentKind: "writer",
    currentVersion: 2,
    versionGroup: 1,
    sizeBytes: 4096,
    blobSha256: "sha256-demo",
    isFavorite: false,
    isTemplate: false,
    effectiveRole: "room_owner",
    capabilities: makeFullCapabilities(),
    createdAt: "2026-11-24T10:00:00Z",
    updatedAt: "2026-11-24T12:00:00Z"
  };
}

function makeAdminUserProfile(overrides: Partial<UserProfile> = {}): UserProfile {
  return {
    id: "u-admin-1",
    username: "admin",
    email: "admin@corp.test",
    phone: "13800138000",
    displayName: "系统管理员",
    portalType: "owner",
    status: "active",
    activationStatus: "activated",
    avatarColor: "#164e63",
    isTotpEnabled: false,
    quotaBytes: 0,
    capabilities: {
      isPaidSeat: true,
      hasPersonalSpace: true,
      canCreateRooms: true,
      canManagePortal: true,
      canManageAllUsers: true,
      canManageGroups: true,
      canManageOwnGuests: true,
      canCreatePortalLinks: true
    },
    createdAt: "2026-11-20T00:00:00Z",
    updatedAt: "2026-11-20T00:00:00Z",
    ...overrides
  };
}

function makeSampleExternalLink(
  id: string,
  linkToken: string,
  isPrimary: boolean,
  shareRole: ExternalLinkRecord["shareRole"],
  title = ""
): ExternalLinkRecord {
  return {
    id,
    entryType: "file",
    entryId: "file-r9-1",
    linkToken,
    isPrimary,
    shareRole,
    options: { title, isInternal: false, hasPassword: false, isDenyDownload: false },
    grantedBy: "u-admin-1",
    createdAt: "2026-11-24T10:00:00Z",
    updatedAt: "2026-11-24T10:00:00Z"
  };
}

async function flushMicrotasks(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
}

let activeEnv: MockEnvHandle | null = null;

afterEach(() => {
  setLocale("zh-CN");
  activeEnv?.restore();
  activeEnv = null;
  vi.restoreAllMocks();
});

describe("Round 9: 全局微交互精修、外链二维码、右键菜单防溢出与双语词条验收", () => {
  it("1) openReadonlyCopyModal 支持 closeOnBackdrop: false 防误触关闭与 SVG 二维码安全渲染（超长文本容错不崩溃）", () => {
    activeEnv = installRound9DomEnvironment();
    const { doc } = activeEnv;

    openReadonlyCopyModal("一次性明文密钥", "请妥善保存：", "sk-live-secret-999", {
      closeOnBackdrop: false,
      warningBannerText: "关闭后无法再次查看",
      showQrCode: false
    });
    const secretBackdrop = doc.querySelector(".ds-modal-backdrop")!;
    expect(secretBackdrop).toBeTruthy();
    expect(secretBackdrop.querySelector(".ds-modal-form-stack")).toBeTruthy();
    expect(secretBackdrop.querySelector(".ds-badge-warn")?.textContent).toBe("关闭后无法再次查看");

    secretBackdrop.dispatchEvent(createMockDomEvent("click", { target: secretBackdrop }));
    expect(doc.querySelectorAll(".ds-modal-backdrop").length).toBe(1);
    secretBackdrop.querySelector(".ds-modal-close-btn")!.click();
    expect(doc.querySelectorAll(".ds-modal-backdrop").length).toBe(0);

    openReadonlyCopyModal(t("docspace.r9.qrCodeModalTitle"), "共享外链", "https://docs.corp.test/?app=docspace&linkToken=tk1");
    const linkBackdrop = doc.querySelector(".ds-modal-backdrop")!;
    const qrSvg = linkBackdrop.querySelector(".ds-readonly-qr-box svg");
    expect(qrSvg).toBeTruthy();
    linkBackdrop.dispatchEvent(createMockDomEvent("click", { target: linkBackdrop }));
    expect(doc.querySelectorAll(".ds-modal-backdrop").length).toBe(0);

    const hugePayload = `https://docs.corp.test/?token=${"x".repeat(600)}`;
    expect(encodeQrCodeMatrix(hugePayload)).toBeNull();
    expect(tryRenderQrCodeSvgElement(hugePayload)).toBeNull();
    const fallbackSvg = renderQrCodeSvgElement(hugePayload);
    expect(fallbackSvg.dataset.qrFallback).toBe("capacity-exceeded");

    expect(() => {
      openReadonlyCopyModal(t("docspace.r9.qrCodeModalTitle"), "超长外链", hugePayload, { showQrCode: true });
    }).not.toThrow();
    const fallbackModal = doc.querySelector(".ds-modal-backdrop")!;
    expect(fallbackModal.textContent).toContain(t("docspace.r9.qrCodeTooLongHint"));
  });

  it("2) contextMenuEngine 在窄视口右/底边缘打开二级子菜单不越界且父菜单滚动时自动递归清理子菜单", () => {
    activeEnv = installRound9DomEnvironment(320, 300);
    const { doc } = activeEnv;

    const grandChildren = [ctxItem("grand-1", "三级动作", undefined, () => undefined)];
    const subChildren = [ctxItem("sub-1", "二级子菜单项", undefined, undefined, { children: grandChildren })];
    openContextMenuAt(250, 260, [
      ctxItem("root-sub", "展开更多", undefined, undefined, { children: subChildren }),
      ctxItem("root-plain", "普通项", undefined, () => undefined)
    ]);

    const rootMenu = doc.querySelector(".ds-context-menu")!;
    expect(rootMenu).toBeTruthy();
    rootMenu.offsetWidth = 190;
    rootMenu.offsetHeight = 120;

    const triggerRow = rootMenu.querySelector("[data-ctx-id='root-sub']")!;
    triggerRow.mockRect = { left: 120, top: 230, width: 180, height: 32 };
    triggerRow.dispatchEvent(createMockDomEvent("mouseenter", { target: triggerRow }));

    const menusAfterHover = doc.querySelectorAll(".ds-context-menu");
    expect(menusAfterHover.length).toBe(2);
    const subMenu = menusAfterHover[1]!;
    const subLeft = Number.parseFloat(subMenu.style.left);
    const subTop = Number.parseFloat(subMenu.style.top);
    const subMaxW = Number.parseFloat(subMenu.style.maxWidth || "180");
    expect(subLeft).toBeGreaterThanOrEqual(10);
    expect(subLeft + subMaxW).toBeLessThanOrEqual(310);
    expect(subTop).toBeGreaterThanOrEqual(10);

    const subTrigger = subMenu.querySelector("[data-ctx-id='sub-1']")!;
    subTrigger.dispatchEvent(createMockDomEvent("mouseenter", { target: subTrigger }));
    expect(doc.querySelectorAll(".ds-context-menu").length).toBe(3);

    rootMenu.dispatchEvent(createMockDomEvent("scroll", { target: rootMenu }));
    expect(doc.querySelectorAll(".ds-context-menu").length).toBe(1);
  });

  it("3) inspectorShareSection 并发调用两次 renderShareAndLinksTab 仅保留最新一代 DOM 且补齐主/独立外链二维码与嵌入代码", async () => {
    activeEnv = installRound9DomEnvironment();
    const { doc } = activeEnv;
    const body = doc.createElement("div");
    doc.body.appendChild(body);

    let resolveFirstLinks!: (val: { links: ExternalLinkRecord[]; isPrimaryRevoked: boolean }) => void;
    let callCount = 0;
    const api = new DocSpaceApiClient("tok-share");
    vi.spyOn(api, "listSubjectGrants").mockResolvedValue([]);
    vi.spyOn(api, "request").mockResolvedValue([]);
    vi.spyOn(api, "listExternalLinks").mockImplementation(() => {
      callCount += 1;
      if (callCount === 1) {
        return new Promise((resolve) => {
          resolveFirstLinks = resolve;
        });
      }
      return Promise.resolve({
        isPrimaryRevoked: false,
        links: [
          makeSampleExternalLink("lk-primary", "tok-prim-v2", true, "read"),
          makeSampleExternalLink("lk-named", "tok-named-v2", false, "editing", "合作方专链")
        ]
      });
    });

    const selected: SelectedItemRef = { kind: "file", item: makeSampleFileEntry() };
    const firstTask = renderShareAndLinksTab(body as unknown as HTMLElement, api, selected, () => undefined);
    expect(body.querySelector(".ds-stage-loading")).toBeTruthy();

    const secondTask = renderShareAndLinksTab(body as unknown as HTMLElement, api, selected, () => undefined);
    await secondTask;

    resolveFirstLinks({
      isPrimaryRevoked: false,
      links: [makeSampleExternalLink("lk-stale", "tok-stale-v1", false, "read", "过时旧外链")]
    });
    await firstTask;

    const sections = body.querySelectorAll(".ds-panel-section");
    expect(sections.length).toBe(4);
    expect(body.textContent).toContain("合作方专链");
    expect(body.textContent).not.toContain("过时旧外链");

    const allButtons = body.querySelectorAll("button").map((btn) => btn.textContent);
    const qrButtons = allButtons.filter((txt) => txt === t("docspace.r9.qrCodeBtn"));
    const embedButtons = allButtons.filter((txt) => txt === t("docspace.inspector.linkEmbedBtn"));
    expect(qrButtons.length).toBe(2);
    expect(embedButtons.length).toBe(2);
  });

  it("4) API 密钥未勾选 Scope 阻止提交且不篡改默认权限，applyWorkspaceTheme 派发 docspace:theme-changed 并监听系统主题", async () => {
    activeEnv = installRound9DomEnvironment(1200, 800, false);
    const { doc, dispatchedEvents, triggerMediaChange } = activeEnv;

    const api = new DocSpaceApiClient("tok-dev");
    const postSpy = vi.spyOn(api, "request").mockImplementation(async (method: string, path: string) => {
      if (method === "GET" && path === "/api/v1/keys") return [];
      if (method === "POST" && path === "/api/v1/keys") return { plainKey: "sk-once-token-123" };
      return {};
    });

    const host = doc.createElement("div");
    doc.body.appendChild(host);
    await renderDeveloperToolsPanel(host as unknown as HTMLElement, api, "apikeys", () => undefined, makeAdminUserProfile());

    const openCreateBtn = host.querySelector(".ds-btn-primary")!;
    openCreateBtn.click();

    const modal = doc.querySelector(".ds-modal")!;
    expect(modal.textContent).toContain(t("docspace.r9.apiKeyScopesLabel"));
    const checkboxes = modal.querySelectorAll("input[type='checkbox']");
    for (const cb of checkboxes) {
      if (cb.checked) cb.click();
    }

    const submitBtn = modal.querySelector(".ds-modal-actions .ds-btn-primary")!;
    submitBtn.click();
    await flushMicrotasks();

    const errEl = modal.querySelector(".ds-auth-error")!;
    expect(errEl.textContent).toBe(t("docspace.r9.apiKeyScopeRequiredErr"));
    expect(postSpy).not.toHaveBeenCalledWith("POST", "/api/v1/keys", expect.anything());

    checkboxes[0]!.click();
    const numInputs = modal.querySelectorAll("input[type='number']");
    numInputs[0]!.value = "0";
    submitBtn.click();
    await flushMicrotasks();
    expect(errEl.textContent).toContain("有效天数");

    numInputs[0]!.value = "30";
    submitBtn.click();
    await flushMicrotasks();
    expect(postSpy).toHaveBeenCalledWith("POST", "/api/v1/keys", expect.objectContaining({
      scopes: ["files:read"],
      expiresInDays: 30
    }));
    const onceBackdrop = doc.querySelector(".ds-modal-backdrop")!;
    onceBackdrop.dispatchEvent(createMockDomEvent("click", { target: onceBackdrop }));
    expect(doc.querySelectorAll(".ds-modal-backdrop").length).toBe(1);

    initSavedWorkspaceTheme();
    dispatchedEvents.length = 0;
    applyWorkspaceTheme("dark");
    expect(doc.documentElement.dataset.dsTheme).toBe("dark");
    const darkEvt = dispatchedEvents.find((ev) => ev.type === "docspace:theme-changed");
    expect(darkEvt?.detail).toEqual({ theme: "dark" });

    applyWorkspaceTheme("system");
    expect(doc.documentElement.dataset.dsTheme).toBe("light");
    triggerMediaChange(true);
    expect(doc.documentElement.dataset.dsTheme).toBe("dark");
  });

  it("5) 覆盖侧栏相对路径 Logo、门户 32x32 预览、Webhook JSON 美化、个人中心草稿保护与通讯录 2FA 二次确认", async () => {
    activeEnv = installRound9DomEnvironment();
    const { doc } = activeEnv;

    expect(isAllowedBrandLogoUrl("/logo.png")).toBe(true);
    expect(isAllowedBrandLogoUrl("//evil.example.com/logo.png")).toBe(false);
    const collapsedNav = buildDocSpaceSidebar({
      portalTitle: "研发空间",
      logoUrl: "/brand/logo.svg",
      currentUser: makeAdminUserProfile(),
      activeSection: "overview",
      activeFolderId: "",
      activeSubTab: "",
      isCollapsed: true,
      expandedGroups: new Set(),
      secondaryMode: null
    }, {
      onSelectSection: () => undefined,
      onToggleCollapse: () => undefined,
      onToggleGroup: () => undefined,
      onEnterSecondary: () => undefined,
      onExitSecondary: () => undefined,
      onOpenProfile: () => undefined,
      onLogout: () => undefined
    });
    expect((collapsedNav as unknown as MockElement).querySelector(".ds-brand-logo-mark img")?.src).toBe("/brand/logo.svg");

    const api = new DocSpaceApiClient("tok-gov");
    const govCard = await buildPortalGovernanceCard(api, () => undefined);
    expect((govCard as unknown as MockElement).querySelector(".ds-brand-logo-preview")).toBeTruthy();

    vi.spyOn(api, "request").mockImplementation(async (_method: string, path: string) => {
      if (path === "/api/v1/webhook-deliveries/42") {
        return { triggerName: "file.created", requestBody: "{\"id\":\"f1\"}", responseStatus: 200, responseBody: "", durationMs: 18 };
      }
      if (path.startsWith("/api/v1/auth/preferences")) return { themeMode: "light", notifyPrefs: {} };
      if (path === "/api/v1/security/sessions") return [];
      if (path === "/api/v1/auth/me") throw new Error("avatar upload network error");
      return {};
    });
    await inspectWebhookDeliveryDetail(api, 42);
    const webhookPre = doc.querySelector(".ds-code-preview")!;
    expect(webhookPre.textContent).toContain("{\n  \"id\": \"f1\"\n}");
    expect(webhookPre.textContent).toContain(t("docspace.r9.emptyResponsePlaceholder"));
    doc.querySelector(".ds-modal-close-btn")!.click();

    openSingleInputModal("重命名", "名称", "", "", () => undefined);
    doc.querySelector(".ds-modal .ds-btn-primary")!.click();
    await flushMicrotasks();
    expect(doc.querySelector(".ds-modal .ds-auth-error")?.textContent).toBe(t("docspace.r9.requiredFieldError"));
    doc.querySelector(".ds-modal-close-btn")!.click();

    const profileHost = doc.createElement("div");
    doc.body.appendChild(profileHost);
    const userWithAvatar = makeAdminUserProfile({ avatarDataUrl: "data:image/png;base64,OLD" });
    await renderProfileCenterView(profileHost as unknown as HTMLElement, api, userWithAvatar, () => undefined);
    const profileInputs = profileHost.querySelectorAll("input.ds-input");
    profileInputs[0]!.value = "   ";
    const saveProfileBtn = profileHost.querySelectorAll(".ds-panel-section .ds-btn-primary")[0]!;
    saveProfileBtn.click();
    expect(profileHost.textContent).toContain(t("docspace.r9.requiredFieldError"));

    profileInputs[0]!.value = "未保存的新昵称草稿";
    const clearAvatarBtn = Array.from(profileHost.querySelectorAll("button")).find(
      (btn) => btn.textContent === t("docspace.profileView.clearAvatarBtn")
    )!;
    clearAvatarBtn.click();
    await flushMicrotasks();
    expect(profileInputs[0]!.value).toBe("未保存的新昵称草稿");
    expect(profileHost.querySelector(".ds-profile-hero img")?.src).toBe("data:image/png;base64,OLD");

    const inspectorHost = doc.createElement("div");
    doc.body.appendChild(inspectorHost);
    await renderInspectorDrawer(
      inspectorHost as unknown as HTMLElement,
      api,
      { kind: "file", item: makeSampleFileEntry() },
      "info",
      () => undefined,
      () => undefined
    );
    expect(inspectorHost.textContent).toContain("季度经营分析.docx");

    const memberUser = makeAdminUserProfile({ id: "u-member-2", username: "bob", displayName: "李四", portalType: "user" });
    const disabledAdmin = makeAdminUserProfile({ id: "u-admin-off", username: "offadmin", displayName: "停用管理员", portalType: "admin", status: "terminated" });
    vi.spyOn(api, "request").mockResolvedValue([makeAdminUserProfile(), memberUser, disabledAdmin]);
    const dirHost = doc.createElement("div");
    doc.body.appendChild(dirHost);
    await renderAccountsDirectoryPanel(dirHost as unknown as HTMLElement, api, makeAdminUserProfile(), "people");
    const moreBtns = dirHost.querySelectorAll(".ds-row-more-btn");
    moreBtns[0]!.click();
    const resetTfaBtn = doc.querySelector("[data-ctx-id='person-reset-tfa']")!;
    resetTfaBtn.click();
    expect(doc.querySelector(".ds-modal")?.textContent).toContain("李四");
  });
});
