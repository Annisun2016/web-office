import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../i18n";
import {
  buildAuditAndLoginLogsSection,
  buildAuditCsvWithUtf8Bom,
  buildSecurityPolicySection,
  buildStorageQuotaSection,
  isValidCspOriginPattern,
  isValidIpOrCidrEntry,
  parseStorageQuotaGbStrict,
  validateSecurityPolicyDraft
} from "../adminSettingsAndDevTools";
import type { AuditLogRow, LoginLogRow, PortalSettingsDto } from "../adminTypesAndApi";
import {
  buildAiTaskAndWebSearchCard,
  openRoomAgentConfigModal,
  parseAgentTemperatureStrict,
  validateAiWebSearchSettings
} from "../aiAgentAndThemeExt";
import type { DocSpaceApiClient } from "../apiClient";
import {
  renderAuthGatewayView,
  validateInviteRegistrationFields,
  validateWizardOwnerFields
} from "../authViews";
import { renderExternalStoragesSection } from "../backupAndStorageViews";
import { closeActiveContextMenu, ctxItem, openContextMenuAt } from "../contextMenuEngine";
import {
  canExportFormSubmissions,
  openFormSubmissionsAndAiModal,
  openShareFormFourGridModal
} from "../editorDialogsAndForms";
import {
  isValidLdapEndpoint,
  isValidPluginKey,
  renderAuthProvidersSection,
  renderPluginsManagerSection,
  validateSsoFormInputs
} from "../enterpriseExtViews";
import { buildSmtpSettingsCard, validateSmtpFormInputs } from "../portalGovernanceViews";
import {
  confirmAndOpenTotpReconfigure,
  renderProfileCenterView
} from "../profileView";
import { openVdrLifetimeModal } from "../roomDialogs";
import { buildDocSpaceSidebar, resetSidebarPluginsCache } from "../sidebarNav";
import type {
  BootstrapStatus,
  EditorOpenConfig,
  EditorPermissions,
  FileEntry,
  FolderEntry,
  FolderListing,
  UserProfile
} from "../types";
import { DocSpaceWorkspaceController, registerHostEditorOpenHandler } from "../workspaceApp";
import {
  DIRECTORY_WINDOW_BATCH_SIZE,
  appendFormRoomMenuItems,
  canExportRoomVdrIndex,
  canShowEntryEmbedEntry,
  renderEntriesListView,
  resolveEntryEmbedSdkMode
} from "../workspaceCenter";
import {
  SDK_MODE_ALLOWED_RPC_MAP,
  installSdkChildFrameReceiver,
  isSdkRpcMethodAllowedForMode
} from "../../sdk/childFrameReceiver";
import { ALL_TEN_SDK_MODES, DocSpaceSdkFrameInstance } from "../../sdk/docspaceSdk";

type ListenerFn = (eventObj: FakeDomEvent) => void;

class FakeDomEvent {
  readonly type: string;
  readonly bubbles: boolean;
  defaultPrevented = false;
  propagationStopped = false;
  immediateStopped = false;
  target: unknown = null;
  currentTarget: unknown = null;
  key = "";
  code = "";
  shiftKey = false;
  ctrlKey = false;
  metaKey = false;
  clientX = 0;
  clientY = 0;
  detail: unknown = undefined;
  origin = "";
  source: unknown = null;
  data: unknown = undefined;

  constructor(eventType: string, init?: Record<string, unknown>) {
    this.type = eventType;
    this.bubbles = init?.bubbles !== false;
    if (typeof init?.key === "string") this.key = init.key;
    if (typeof init?.code === "string") this.code = init.code;
    if (typeof init?.shiftKey === "boolean") this.shiftKey = init.shiftKey;
    if (typeof init?.ctrlKey === "boolean") this.ctrlKey = init.ctrlKey;
    if (typeof init?.metaKey === "boolean") this.metaKey = init.metaKey;
    if (typeof init?.clientX === "number") this.clientX = init.clientX;
    if (typeof init?.clientY === "number") this.clientY = init.clientY;
    if (init && "detail" in init) this.detail = init.detail;
    if (typeof init?.origin === "string") this.origin = init.origin;
    if (init && "source" in init) this.source = init.source;
    if (init && "data" in init) this.data = init.data;
  }

  preventDefault(): void {
    this.defaultPrevented = true;
  }

  stopPropagation(): void {
    this.propagationStopped = true;
  }

  stopImmediatePropagation(): void {
    this.immediateStopped = true;
    this.propagationStopped = true;
  }
}

function camelToDataAttr(propKey: string): string {
  return `data-${propKey.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`)}`;
}

function dataAttrToCamel(attrName: string): string {
  return attrName.slice(5).replace(/-([a-z])/g, (_all, ch: string) => ch.toUpperCase());
}

class FakeClassList {
  constructor(private readonly host: FakeElement) {}

  private readTokens(): string[] {
    return this.host.className.split(/\s+/).filter(Boolean);
  }

  add(...tokens: string[]): void {
    const set = new Set(this.readTokens());
    for (const tok of tokens) if (tok) set.add(tok);
    this.host.className = [...set].join(" ");
  }

  remove(...tokens: string[]): void {
    const removeSet = new Set(tokens);
    this.host.className = this.readTokens().filter((tok) => !removeSet.has(tok)).join(" ");
  }

  contains(token: string): boolean {
    return this.readTokens().includes(token);
  }

  toggle(token: string, force?: boolean): boolean {
    const exists = this.contains(token);
    const shouldHave = force !== undefined ? force : !exists;
    if (shouldHave) this.add(token);
    else this.remove(token);
    return shouldHave;
  }
}

class FakeElement {
  readonly tagName: string;
  readonly nodeType: number;
  id = "";
  className = "";
  type = "";
  name = "";
  placeholder = "";
  title = "";
  href = "";
  src = "";
  alt = "";
  download = "";
  min = "";
  max = "";
  step = "";
  rows = 0;
  tabIndex = -1;
  disabled = false;
  readOnly = false;
  checked = false;
  indeterminate = false;
  selected = false;
  multiple = false;
  hidden = false;
  draggable = false;
  isContentEditable = false;
  scrollTop = 0;
  offsetWidth = 220;
  offsetHeight = 36;
  parentNode: FakeElement | null = null;
  ownerDocument: FakeDocument | null = null;
  contentWindow: Record<string, unknown> | null = null;
  oncontextmenu: ((ev: FakeDomEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  onload: (() => void) | null = null;
  readonly validity = { badInput: false };
  readonly style: Record<string, string> = {};
  readonly classList: FakeClassList;
  readonly dataset: Record<string, string>;
  private rawValue = "";
  private rawText = "";
  private readonly attrs = new Map<string, string>();
  readonly childNodes: FakeElement[] = [];
  private readonly listeners = new Map<string, Array<{ fn: ListenerFn; capture: boolean }>>();

  constructor(tag: string, doc: FakeDocument | null, nodeType = 1) {
    this.tagName = tag.toUpperCase();
    this.ownerDocument = doc;
    this.nodeType = nodeType;
    this.classList = new FakeClassList(this);
    this.dataset = createDatasetProxy(this.attrs);
    if (this.tagName === "IFRAME") {
      this.contentWindow = { postMessage: vi.fn() };
    }
  }

  get parentElement(): FakeElement | null {
    return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null;
  }

  get isConnected(): boolean {
    if (!this.ownerDocument) return false;
    let cur: FakeElement | null = this;
    while (cur) {
      if (cur === this.ownerDocument.body || cur === this.ownerDocument.documentElement) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  get children(): FakeElement[] {
    return this.childNodes.filter((child) => child.nodeType === 1);
  }

  get childElementCount(): number {
    return this.children.length;
  }

  get firstChild(): FakeElement | null {
    return this.childNodes[0] ?? null;
  }

  get lastElementChild(): FakeElement | null {
    const elems = this.children;
    return elems.length > 0 ? elems[elems.length - 1]! : null;
  }

  get value(): string {
    if (this.tagName === "SELECT" && !this.rawValue) {
      const selectedOpt = this.children.find((opt) => opt.selected) ?? this.children[0];
      return selectedOpt ? selectedOpt.value : "";
    }
    return this.rawValue;
  }

  set value(nextVal: string) {
    this.rawValue = String(nextVal ?? "");
    if (this.tagName === "SELECT") {
      for (const opt of this.children) opt.selected = opt.value === this.rawValue;
    }
  }

  get textContent(): string {
    if (this.nodeType === 3) return this.rawText;
    if (this.childNodes.length === 0) return this.rawText;
    return this.childNodes.map((child) => child.textContent).join("");
  }

  set textContent(val: string) {
    this.childNodes.forEach((child) => { child.parentNode = null; });
    this.childNodes.length = 0;
    this.rawText = String(val ?? "");
  }

  get innerHTML(): string {
    return this.textContent;
  }

  set innerHTML(val: string) {
    this.textContent = val;
  }

  setAttribute(attrName: string, attrVal: string): void {
    const strVal = String(attrVal);
    if (attrName === "id") this.id = strVal;
    else if (attrName === "class") this.className = strVal;
    this.attrs.set(attrName, strVal);
  }

  getAttribute(attrName: string): string | null {
    if (attrName === "id") return this.id || null;
    if (attrName === "class") return this.className || null;
    if (attrName === "src" && this.src) return this.src;
    if (attrName === "disabled") return this.disabled ? "" : (this.attrs.get("disabled") ?? null);
    return this.attrs.get(attrName) ?? null;
  }

  removeAttribute(attrName: string): void {
    this.attrs.delete(attrName);
  }

  appendChild<TChild extends FakeElement>(node: TChild): TChild {
    if (node.nodeType === 11) {
      for (const item of [...node.childNodes]) this.appendChild(item);
      return node;
    }
    if (node.parentNode) node.remove();
    node.parentNode = this;
    this.childNodes.push(node);
    this.rawText = "";
    return node;
  }

  append(...nodes: Array<FakeElement | string>): void {
    for (const item of nodes) {
      if (typeof item === "string") {
        const textNode = new FakeElement("#text", this.ownerDocument, 3);
        textNode.textContent = item;
        this.appendChild(textNode);
      } else {
        this.appendChild(item);
      }
    }
  }

  prepend(...nodes: FakeElement[]): void {
    const existing = [...this.childNodes];
    this.childNodes.length = 0;
    for (const item of nodes) this.appendChild(item);
    for (const old of existing) this.appendChild(old);
  }

  replaceChildren(...nodes: FakeElement[]): void {
    this.childNodes.forEach((child) => { child.parentNode = null; });
    this.childNodes.length = 0;
    this.rawText = "";
    for (const item of nodes) this.appendChild(item);
  }

  replaceWith(nextNode: FakeElement): void {
    const parent = this.parentNode;
    if (!parent) return;
    const idx = parent.childNodes.indexOf(this);
    if (idx < 0) return;
    if (nextNode.parentNode) nextNode.remove();
    this.parentNode = null;
    nextNode.parentNode = parent;
    parent.childNodes[idx] = nextNode;
  }

  remove(): void {
    if (!this.parentNode) return;
    const siblings = this.parentNode.childNodes;
    const idx = siblings.indexOf(this);
    if (idx >= 0) siblings.splice(idx, 1);
    this.parentNode = null;
  }

  contains(candidate: FakeElement | null): boolean {
    let cur: FakeElement | null = candidate;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur && cur.nodeType === 1) {
      if (matchesSelectorList(cur, selector, cur.parentElement)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  querySelectorAll(selector: string): FakeElement[] {
    const trimmed = selector.trim();
    if (trimmed.startsWith(":scope >")) {
      const subSel = trimmed.slice(":scope >".length).trim();
      return this.children.filter((child) => matchesSelectorList(child, subSel, this));
    }
    const found: FakeElement[] = [];
    collectMatchingDescendants(this, trimmed, found);
    return found;
  }

  addEventListener(eventType: string, fn: ListenerFn, options?: boolean | { capture?: boolean }): void {
    const capture = typeof options === "boolean" ? options : Boolean(options?.capture);
    const list = this.listeners.get(eventType) ?? [];
    list.push({ fn, capture });
    this.listeners.set(eventType, list);
  }

  removeEventListener(eventType: string, fn: ListenerFn): void {
    const list = this.listeners.get(eventType);
    if (!list) return;
    this.listeners.set(eventType, list.filter((entry) => entry.fn !== fn));
  }

  invokeOwnListeners(ev: FakeDomEvent, capturePhase: boolean): void {
    const entries = [...(this.listeners.get(ev.type) ?? [])];
    for (const entry of entries) {
      if (entry.capture !== capturePhase) continue;
      ev.currentTarget = this;
      entry.fn(ev);
      if (ev.immediateStopped) break;
    }
    if (!capturePhase && ev.type === "contextmenu" && typeof this.oncontextmenu === "function") {
      this.oncontextmenu(ev);
    }
  }

  dispatchEvent(ev: FakeDomEvent): boolean {
    ev.target = this;
    const ancestors = collectAncestorChain(this);
    if (this.ownerDocument?.defaultView) {
      this.ownerDocument.defaultView.invokeCaptureListeners(ev);
    }
    this.ownerDocument?.invokeDocListeners(ev, true);
    for (let i = ancestors.length - 1; i >= 0 && !ev.propagationStopped; i -= 1) {
      ancestors[i]!.invokeOwnListeners(ev, true);
    }
    if (!ev.propagationStopped) this.invokeOwnListeners(ev, true);
    if (!ev.propagationStopped) this.invokeOwnListeners(ev, false);
    if (ev.bubbles) {
      for (let i = 0; i < ancestors.length && !ev.propagationStopped; i += 1) {
        ancestors[i]!.invokeOwnListeners(ev, false);
      }
      if (!ev.propagationStopped) this.ownerDocument?.invokeDocListeners(ev, false);
    }
    return !ev.defaultPrevented;
  }

  click(): void {
    if (this.disabled) return;
    if (this.tagName === "INPUT" && this.type === "checkbox") {
      this.checked = !this.checked;
      const clickEv = new FakeDomEvent("click", { bubbles: true });
      this.dispatchEvent(clickEv);
      this.dispatchEvent(new FakeDomEvent("change", { bubbles: true }));
      return;
    }
    const clickEv = new FakeDomEvent("click", { bubbles: true });
    const notCancelled = this.dispatchEvent(clickEv);
    if (notCancelled && this.tagName === "BUTTON" && this.type === "submit") {
      const formEl = this.closest("form");
      formEl?.dispatchEvent(new FakeDomEvent("submit", { bubbles: true }));
    }
  }

  focus(): void {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
    this.dispatchEvent(new FakeDomEvent("focus", { bubbles: false }));
  }

  blur(): void {
    if (this.ownerDocument?.activeElement === this) {
      this.ownerDocument.activeElement = this.ownerDocument.body;
    }
  }

  scrollIntoView(): void {
    return undefined;
  }

  getBoundingClientRect(): DOMRect {
    return {
      x: 20,
      y: 20,
      left: 20,
      top: 20,
      right: 240,
      bottom: 56,
      width: this.offsetWidth,
      height: this.offsetHeight,
      toJSON: () => ({})
    } as DOMRect;
  }
}

function createDatasetProxy(attrs: Map<string, string>): Record<string, string> {
  return new Proxy({} as Record<string, string>, {
    get(_target, prop: string) {
      return attrs.get(camelToDataAttr(prop));
    },
    set(_target, prop: string, val: string) {
      attrs.set(camelToDataAttr(prop), String(val));
      return true;
    },
    deleteProperty(_target, prop: string) {
      attrs.delete(camelToDataAttr(prop));
      return true;
    },
    ownKeys() {
      const keys: string[] = [];
      for (const attrKey of attrs.keys()) {
        if (attrKey.startsWith("data-")) keys.push(dataAttrToCamel(attrKey));
      }
      return keys;
    },
    getOwnPropertyDescriptor(_target, prop: string) {
      const val = attrs.get(camelToDataAttr(prop));
      return val !== undefined ? { configurable: true, enumerable: true, value: val } : undefined;
    }
  });
}

function collectAncestorChain(node: FakeElement): FakeElement[] {
  const list: FakeElement[] = [];
  let cur = node.parentNode;
  while (cur) {
    list.push(cur);
    cur = cur.parentNode;
  }
  return list;
}

function collectMatchingDescendants(root: FakeElement, selector: string, out: FakeElement[]): void {
  for (const child of root.children) {
    if (matchesSelectorList(child, selector, root)) out.push(child);
    collectMatchingDescendants(child, selector, out);
  }
}

function matchesSelectorList(el: FakeElement, selectorList: string, _scopeRoot: FakeElement | null): boolean {
  const parts = selectorList.split(",").map((seg) => seg.trim()).filter(Boolean);
  return parts.some((part) => matchesCompoundChain(el, part));
}

function matchesCompoundChain(el: FakeElement, chain: string): boolean {
  const segments = chain.split(/\s+/).filter(Boolean);
  if (segments.length === 0) return false;
  if (!matchesSimpleSelector(el, segments[segments.length - 1]!)) return false;
  let cursor = el.parentElement;
  for (let i = segments.length - 2; i >= 0; i -= 1) {
    while (cursor && !matchesSimpleSelector(cursor, segments[i]!)) {
      cursor = cursor.parentElement;
    }
    if (!cursor) return false;
    cursor = cursor.parentElement;
  }
  return true;
}

function matchesSimpleSelector(el: FakeElement, rawSel: string): boolean {
  let rem = rawSel.trim();
  if (!rem) return false;
  if (rem.includes(":not(")) {
    const notMatch = /^(.*):not\(([^)]+)\)(.*)$/.exec(rem);
    if (notMatch) {
      if (matchesSimpleSelector(el, notMatch[2]!)) return false;
      rem = `${notMatch[1]}${notMatch[3]}`;
      if (!rem) return true;
    }
  }
  const attrRegex = /\[([^\]=]+)(?:=['"]?([^'"\]]*)['"]?)?\]/g;
  let attrMatch = attrRegex.exec(rem);
  while (attrMatch !== null) {
    const attrName = attrMatch[1]!.trim();
    const expectedVal = attrMatch[2];
    const actualVal = attrName === "type" ? el.type : el.getAttribute(attrName);
    if (expectedVal === undefined) {
      if (actualVal === null) return false;
    } else if (actualVal !== expectedVal) {
      return false;
    }
    attrMatch = attrRegex.exec(rem);
  }
  const stripped = rem.replace(/\[[^\]]+\]/g, "");
  if (!stripped) return true;
  const idMatch = /#([A-Za-z0-9_-]+)/.exec(stripped);
  if (idMatch && el.id !== idMatch[1]) return false;
  const classMatches = [...stripped.matchAll(/\.([A-Za-z0-9_-]+)/g)];
  for (const cls of classMatches) {
    if (!el.classList.contains(cls[1]!)) return false;
  }
  const tagPart = stripped.replace(/#[A-Za-z0-9_-]+/g, "").replace(/\.[A-Za-z0-9_-]+/g, "").trim();
  if (tagPart && tagPart !== "*" && el.tagName !== tagPart.toUpperCase()) return false;
  return true;
}

class FakeDocument {
  title = "";
  referrer = "";
  readonly documentElement: FakeElement;
  readonly body: FakeElement;
  activeElement: FakeElement;
  defaultView: FakeWindow | null = null;
  private readonly docListeners = new Map<string, Array<{ fn: ListenerFn; capture: boolean }>>();

  constructor() {
    this.documentElement = new FakeElement("html", this);
    this.body = new FakeElement("body", this);
    this.documentElement.appendChild(this.body);
    this.activeElement = this.body;
  }

  createElement(tag: string): FakeElement {
    return new FakeElement(tag, this, 1);
  }

  createElementNS(_ns: string, tag: string): FakeElement {
    return new FakeElement(tag, this, 1);
  }

  createTextNode(text: string): FakeElement {
    const node = new FakeElement("#text", this, 3);
    node.textContent = text;
    return node;
  }

  createDocumentFragment(): FakeElement {
    return new FakeElement("#fragment", this, 11);
  }

  getElementById(id: string): FakeElement | null {
    return this.documentElement.querySelector(`#${id}`);
  }

  querySelector(selector: string): FakeElement | null {
    return this.documentElement.querySelector(selector);
  }

  querySelectorAll(selector: string): FakeElement[] {
    return this.documentElement.querySelectorAll(selector);
  }

  addEventListener(eventType: string, fn: ListenerFn, options?: boolean | { capture?: boolean }): void {
    const capture = typeof options === "boolean" ? options : Boolean(options?.capture);
    const list = this.docListeners.get(eventType) ?? [];
    list.push({ fn, capture });
    this.docListeners.set(eventType, list);
  }

  removeEventListener(eventType: string, fn: ListenerFn): void {
    const list = this.docListeners.get(eventType);
    if (!list) return;
    this.docListeners.set(eventType, list.filter((item) => item.fn !== fn));
  }

  invokeDocListeners(ev: FakeDomEvent, capture: boolean): void {
    for (const item of [...(this.docListeners.get(ev.type) ?? [])]) {
      if (item.capture === capture) {
        item.fn(ev);
        if (ev.immediateStopped) break;
      }
    }
  }

  dispatchEvent(ev: FakeDomEvent): boolean {
    ev.target = this;
    this.defaultView?.invokeCaptureListeners(ev);
    this.invokeDocListeners(ev, true);
    if (!ev.propagationStopped) this.invokeDocListeners(ev, false);
    return !ev.defaultPrevented;
  }
}

class FakeWindow {
  readonly document: FakeDocument;
  innerWidth = 1280;
  innerHeight = 800;
  parent: unknown = this;
  location = {
    href: "http://localhost:5173/?app=docspace",
    origin: "http://localhost:5173",
    pathname: "/",
    search: "?app=docspace",
    hash: "",
    assign: vi.fn()
  };
  history = {
    pushState: (_st: unknown, _title: string, nextUrl: string): void => this.applyUrl(nextUrl),
    replaceState: (_st: unknown, _title: string, nextUrl: string): void => this.applyUrl(nextUrl)
  };
  localStorage = createMemoryStorage();
  private readonly winListeners = new Map<string, Array<{ fn: ListenerFn; capture: boolean }>>();

  constructor(doc: FakeDocument) {
    this.document = doc;
    doc.defaultView = this;
  }

  applyUrl(rawUrl: string): void {
    const parsed = new URL(rawUrl, this.location.origin);
    this.location.href = parsed.toString();
    this.location.pathname = parsed.pathname;
    this.location.search = parsed.search;
    this.location.hash = parsed.hash;
  }

  addEventListener(eventType: string, fn: ListenerFn, options?: boolean | { capture?: boolean }): void {
    const capture = typeof options === "boolean" ? options : Boolean(options?.capture);
    const list = this.winListeners.get(eventType) ?? [];
    list.push({ fn, capture });
    this.winListeners.set(eventType, list);
  }

  removeEventListener(eventType: string, fn: ListenerFn): void {
    const list = this.winListeners.get(eventType);
    if (!list) return;
    this.winListeners.set(eventType, list.filter((item) => item.fn !== fn));
  }

  invokeCaptureListeners(ev: FakeDomEvent): void {
    for (const item of [...(this.winListeners.get(ev.type) ?? [])]) {
      if (item.capture) {
        item.fn(ev);
        if (ev.immediateStopped) break;
      }
    }
  }

  dispatchEvent(ev: FakeDomEvent): boolean {
    if (!ev.target) ev.target = this;
    for (const item of [...(this.winListeners.get(ev.type) ?? [])]) {
      item.fn(ev);
      if (ev.immediateStopped) break;
    }
    return !ev.defaultPrevented;
  }

  setTimeout(cb: () => void, ms?: number): ReturnType<typeof setTimeout> {
    return globalThis.setTimeout(cb, ms);
  }

  clearTimeout(id: ReturnType<typeof setTimeout>): void {
    globalThis.clearTimeout(id);
  }

  getComputedStyle(el: FakeElement): { display: string; visibility: string } {
    return { display: el.style.display || "block", visibility: el.style.visibility || "visible" };
  }

  matchMedia(): { matches: boolean; addEventListener: () => void; removeEventListener: () => void } {
    return { matches: false, addEventListener: () => undefined, removeEventListener: () => undefined };
  }
}

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (key: string) => store.get(key) ?? null,
    key: (index: number) => [...store.keys()][index] ?? null,
    removeItem: (key: string) => { store.delete(key); },
    setItem: (key: string, val: string) => { store.set(key, String(val)); }
  };
}

type EntryCapabilities = FolderEntry["capabilities"];

function makeCapabilities(overrides: Partial<EntryCapabilities> = {}): EntryCapabilities {
  return {
    canRead: true,
    canDownload: true,
    canCreateContent: false,
    canEditExisting: false,
    canFillForms: false,
    canReview: false,
    canComment: false,
    canCustomFilter: false,
    canDeleteContent: false,
    canManageAcl: false,
    canManageRoom: false,
    ...overrides
  };
}

function makeEditorPermissions(overrides: Partial<EditorPermissions> = {}): EditorPermissions {
  return {
    edit: true,
    download: true,
    review: true,
    comment: true,
    fillForms: true,
    modifyFilter: true,
    print: true,
    copy: true,
    modifyContentControl: true,
    protect: true,
    ...overrides
  };
}

async function readWorkspaceTextFile(relativeFromTestUrl: string): Promise<string> {
  const fsSpecifier = "node:fs";
  const fsModule = (await import(/* @vite-ignore */ fsSpecifier)) as {
    readFileSync: (fileUrl: URL, encoding: string) => string;
  };
  return fsModule.readFileSync(new URL(relativeFromTestUrl, import.meta.url), "utf8");
}

function makeSampleUser(overrides: Partial<UserProfile> = {}): UserProfile {
  return {
    id: "u-admin-1",
    username: "admin",
    email: "admin@corp.com",
    phone: "13800138000",
    displayName: "Admin User",
    portalType: "owner",
    status: "active",
    activationStatus: "activated",
    avatarColor: "#164e63",
    isTotpEnabled: true,
    quotaBytes: -2,
    capabilities: {
      isPaidSeat: true,
      canManagePortal: true,
      canManageAllUsers: true,
      canManageGroups: true,
      canManageOwnGuests: true,
      canCreateRooms: true,
      canCreatePortalLinks: true,
      hasPersonalSpace: true
    },
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    ...overrides
  };
}

function makeSampleFile(id: string, title: string, overrides: Partial<FileEntry> = {}): FileEntry {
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
    sizeBytes: 2048,
    blobSha256: "sha",
    isFavorite: false,
    isTemplate: false,
    effectiveRole: "editing",
    capabilities: makeCapabilities({ canEditExisting: true, canDownload: true }),
    createdAt: "2026-03-01T08:00:00Z",
    updatedAt: "2026-03-01T08:00:00Z",
    ...overrides
  };
}

function makeSampleFolder(id: string, title: string, overrides: Partial<FolderEntry> = {}): FolderEntry {
  return {
    id,
    rootFolderType: "virtual_rooms_root",
    ownerId: "u-admin-1",
    title,
    description: "",
    folderType: "editing_room",
    isPinned: false,
    isFavorite: false,
    usedBytes: 1024,
    filesCount: 1,
    foldersCount: 0,
    effectiveRole: "room_manager",
    capabilities: makeCapabilities({ canManageRoom: true, canCreateContent: true, canEditExisting: true }),
    createdAt: "2026-03-01T08:00:00Z",
    updatedAt: "2026-03-01T08:00:00Z",
    ...overrides
  };
}

async function flushMicrotasks(rounds = 8): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
  await new Promise<void>((resolveTick) => {
    setTimeout(resolveTick, 0);
  });
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
}

class FakeWebSocket {
  static readonly OPEN = 1;
  readyState = 1;
  onopen: (() => void) | null = null;
  onmessage: ((ev: unknown) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  send(): void {
    return undefined;
  }
  close(): void {
    this.readyState = 3;
  }
}

describe("Round 16 Frontend 2A — TFA, Forms, Audit, Governance, Windowed List & SDK", () => {
  let fakeDoc: FakeDocument;
  let fakeWin: FakeWindow;

  beforeEach(() => {
    fakeDoc = new FakeDocument();
    fakeWin = new FakeWindow(fakeDoc);
    vi.stubGlobal("document", fakeDoc);
    vi.stubGlobal("window", fakeWin);
    vi.stubGlobal("localStorage", fakeWin.localStorage);
    vi.stubGlobal("HTMLElement", FakeElement);
    vi.stubGlobal("HTMLInputElement", FakeElement);
    vi.stubGlobal("HTMLButtonElement", FakeElement);
    vi.stubGlobal("HTMLSelectElement", FakeElement);
    vi.stubGlobal("Event", FakeDomEvent);
    vi.stubGlobal("KeyboardEvent", FakeDomEvent);
    vi.stubGlobal("MouseEvent", FakeDomEvent);
    vi.stubGlobal(
      "CustomEvent",
      class extends FakeDomEvent {
        constructor(eventType: string, init?: { detail?: unknown }) {
          super(eventType, { detail: init?.detail });
        }
      }
    );
    vi.stubGlobal("WebSocket", FakeWebSocket);
    URL.createObjectURL = vi.fn(() => "blob:mock-r16");
    URL.revokeObjectURL = vi.fn();
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) })));
    setLocale("zh-CN");
  });

  afterEach(() => {
    closeActiveContextMenu();
    resetSidebarPluginsCache();
    registerHostEditorOpenHandler(() => undefined);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("R16-01: reconfiguring 2FA validates current password, sends password to setup/confirm, supports Enter, cancel & .txt download", async () => {
    const calls: Array<{ method: string; path: string; body: unknown }> = [];
    const apiMock = {
      request: vi.fn(async (method: string, path: string, body?: unknown) => {
        calls.push({ method, path, body });
        if (path === "/api/v1/security/tfa/setup") {
          return { secretBase32: "JBSWY3DPEHPK3PXP", backupCodes: ["REC-1001", "REC-1002"] };
        }
        if (path === "/api/v1/security/sessions") return [];
        if (path === "/api/v1/auth/preferences") return { themeMode: "light", notifyPrefs: {} };
        return {};
      })
    } as unknown as DocSpaceApiClient;

    let confirmedCount = 0;
    confirmAndOpenTotpReconfigure(apiMock, () => { confirmedCount += 1; });
    const pwdModal = fakeDoc.querySelector(".ds-modal")!;
    const pwdInput = pwdModal.querySelector('input[type="password"]')!;
    expect(pwdInput).toBeTruthy();

    pwdInput.dispatchEvent(new FakeDomEvent("keydown", { key: "Enter", bubbles: true }));
    await flushMicrotasks();
    expect(pwdModal.querySelector(".ds-auth-error")?.textContent).toBeTruthy();
    expect(calls.some((item) => item.path === "/api/v1/security/tfa/setup")).toBe(false);

    pwdInput.value = "CurrentSecret#9";
    pwdInput.dispatchEvent(new FakeDomEvent("keydown", { key: "Enter", bubbles: true }));
    await flushMicrotasks(6);
    expect(calls).toContainEqual({
      method: "POST",
      path: "/api/v1/security/tfa/setup",
      body: { password: "CurrentSecret#9" }
    });

    const enrollModals = fakeDoc.querySelectorAll(".ds-modal");
    const setupModal = enrollModals[enrollModals.length - 1]!;
    const dlBtn = setupModal.querySelector('[data-action="download-recovery-codes"]')!;
    expect(dlBtn).toBeTruthy();
    dlBtn.click();
    expect(URL.createObjectURL).toHaveBeenCalled();

    const codeIn = setupModal.querySelector('input[type="text"]')!;
    const textInputs = setupModal.querySelectorAll('input[type="text"]');
    const otpInput = textInputs[textInputs.length - 1] ?? codeIn;
    otpInput.value = "654321";
    otpInput.dispatchEvent(new FakeDomEvent("keydown", { key: "Enter", bubbles: true }));
    await flushMicrotasks(6);
    expect(calls).toContainEqual({
      method: "POST",
      path: "/api/v1/security/tfa/confirm",
      body: { code: "654321", password: "CurrentSecret#9" }
    });
    expect(confirmedCount).toBe(1);

    const stage = fakeDoc.createElement("div");
    fakeDoc.body.appendChild(stage);
    await renderProfileCenterView(stage as unknown as HTMLElement, apiMock, makeSampleUser({ isTotpEnabled: false }), () => undefined);
    const beginBtn = stage.querySelectorAll("button").find((btn) => btn.textContent.includes("开启两步验证"))!;
    beginBtn.click();
    await flushMicrotasks(6);
    const cancelEnrollBtn = stage.querySelector('[data-action="cancel-totp-enroll"]')!;
    expect(cancelEnrollBtn).toBeTruthy();
    cancelEnrollBtn.click();
    expect(stage.querySelector('[data-action="cancel-totp-enroll"]')).toBeNull();
  });

  it("R16-02: wizard and invite registration enforce trimmed required fields, contact format, and password complexity", async () => {
    expect(validateWizardOwnerFields("   ", "Admin", "admin", "ValidPass123", "ValidPass123", "")).toBeTruthy();
    expect(validateWizardOwnerFields("Corp", "   ", "admin", "ValidPass123", "ValidPass123", "")).toBeTruthy();
    expect(validateWizardOwnerFields("Corp", "Admin", "   ", "ValidPass123", "ValidPass123", "")).toBeTruthy();
    expect(validateWizardOwnerFields("Corp", "Admin", "admin", "ValidPass123", "ValidPass123", "not-email-or-phone")).toBeTruthy();
    expect(validateWizardOwnerFields("Corp", "Admin", "admin", "ValidPass123", "ValidPass123", "ops@corp.com")).toBe("");
    expect(validateWizardOwnerFields("Corp", "Admin", "admin", "ValidPass123", "ValidPass123", "+86 13800138000")).toBe("");

    const strictPolicy = { passwordMinLen: 10, passwordRequireUpper: true, passwordRequireDigit: true, passwordRequireSymbol: true };
    expect(validateInviteRegistrationFields("", "zhangsan", "Abcdef123!", "Abcdef123!", strictPolicy)).toBeTruthy();
    expect(validateInviteRegistrationFields("张三", "   ", "Abcdef123!", "Abcdef123!", strictPolicy)).toBeTruthy();
    expect(validateInviteRegistrationFields("张三", "bad@email", "Abcdef123!", "Abcdef123!", strictPolicy)).toBeTruthy();
    expect(validateInviteRegistrationFields("张三", "zhangsan", "short1!", "short1!", strictPolicy)).toBeTruthy();
    expect(validateInviteRegistrationFields("张三", "zhangsan", "alllowercase12!", "alllowercase12!", strictPolicy)).toBeTruthy();
    expect(validateInviteRegistrationFields("张三", "zhangsan", "StrongPass1!", "StrongPass1!", strictPolicy)).toBe("");

    const host = fakeDoc.createElement("div");
    fakeDoc.body.appendChild(host);
    const inspectInvitation = vi.fn(async () => ({ targetPortalType: "user" }));
    const acceptInvitation = vi.fn(async () => ({ user: makeSampleUser() }));
    const apiMock = { inspectInvitation, acceptInvitation } as unknown as DocSpaceApiClient;
    const bootstrap: BootstrapStatus & { passwordMinLen: number; passwordRequireUpper: boolean } = {
      isInitialized: true,
      portalTitle: "DocSpace",
      brandName: "Office",
      defaultLocale: "zh-CN",
      tfaMode: "none",
      passwordMinLen: 10,
      passwordRequireUpper: true
    };
    renderAuthGatewayView(host as unknown as HTMLElement, apiMock, bootstrap, "inv-tok-1", false, {
      onAuthenticated: () => undefined,
      onExternalLinkUnlocked: () => undefined
    });
    await flushMicrotasks(6);
    expect(host.querySelector('[data-password-policy-hint="true"]')?.textContent).toContain("10");
  });

  it("R16-03: filling_forms_room bypasses /forms/:id/open for creators/viewers, preserves primary link password, and hides forbidden exports", async () => {
    const openedSessions: Array<{ fileId: string; mode: string }> = [];
    registerHostEditorOpenHandler((file, cfg) => {
      openedSessions.push({ fileId: file.id, mode: cfg.mode });
    });
    const controller = new DocSpaceWorkspaceController();
    const internalApi = controller.getApiClient();
    const formOpenSpy = vi.fn(async () => ({ isSubmitOnly: true }));
    internalApi.request = vi.fn(async (_method: string, path: string) => {
      if (path.includes("/forms/") && path.endsWith("/open")) return formOpenSpy();
      return {};
    }) as DocSpaceApiClient["request"];
    internalApi.openEditorSession = vi.fn(async (fid: string): Promise<EditorOpenConfig> => ({
      fileId: fid,
      title: "Form.pdf",
      componentKind: "pdf",
      mode: "edit",
      currentVersion: 1,
      versionGroup: 1,
      docKey: `dk-${fid}`,
      isQuotaDegradedReadOnly: false,
      isLockedByOther: false,
      isCustomFilterMode: false,
      permissions: makeEditorPermissions({ review: false, modifyFilter: false })
    }));

    const creatorFile = makeSampleFile("f-creator", "Form.pdf", {
      componentKind: "pdf",
      rootRoomType: "filling_forms_room",
      capabilities: makeCapabilities({ canFillForms: true, canEditExisting: true, canManageRoom: false })
    });
    const viewerFile = makeSampleFile("f-viewer", "Form.pdf", {
      componentKind: "pdf",
      rootRoomType: "filling_forms_room",
      capabilities: makeCapabilities({ canFillForms: false, canEditExisting: false, canManageRoom: false })
    });
    const fillerFile = makeSampleFile("f-filler", "Form.pdf", {
      componentKind: "pdf",
      rootRoomType: "filling_forms_room",
      capabilities: makeCapabilities({ canFillForms: true, canEditExisting: false, canManageRoom: false })
    });

    const openMethod = (controller as unknown as { openFileForEditing: (file: FileEntry) => Promise<void> }).openFileForEditing.bind(controller);
    await openMethod(creatorFile);
    await openMethod(viewerFile);
    expect(formOpenSpy).not.toHaveBeenCalled();
    await openMethod(fillerFile);
    expect(formOpenSpy).toHaveBeenCalledTimes(1);

    const upsertCalls: unknown[] = [];
    const formShareApi = {
      setFormStartFilling: vi.fn(async () => undefined),
      listExternalLinks: vi.fn(async () => ({
        isPrimaryRevoked: false,
        links: [{ id: "lnk-primary", isPrimary: true, shareRole: "read", linkToken: "tok-prim", hasPassword: true }]
      })),
      upsertExternalLink: vi.fn(async (_kind: string, _id: string, payload: unknown) => {
        upsertCalls.push(payload);
        return { linkToken: "tok-fill-new" };
      })
    } as unknown as DocSpaceApiClient;

    openShareFormFourGridModal(formShareApi, { ...creatorFile, rootRoomId: "rm-1", isFormFillingStarted: true }, {
      allowExternalShare: false,
      allowMemberInvitations: false
    });
    const restrictedCards = fakeDoc.body.lastElementChild!.querySelectorAll(".ds-overview-card");
    expect(restrictedCards.length).toBe(1);
    fakeDoc.body.lastElementChild!.remove();

    openShareFormFourGridModal(formShareApi, { ...creatorFile, rootRoomId: "rm-1", isFormFillingStarted: true }, {
      allowExternalShare: true,
      allowMemberInvitations: true
    });
    const publicCardBtn = fakeDoc.body.lastElementChild!.querySelectorAll(".ds-overview-card button")[0]!;
    publicCardBtn.click();
    await flushMicrotasks(6);
    expect(upsertCalls[0]).toMatchObject({ isPrimary: false, shareRole: "fill_forms", isInternal: false });

    const menuItems: ReturnType<typeof ctxItem>[] = [];
    appendFormRoomMenuItems(menuItems, creatorFile, formShareApi, {
      onOpenFolder: () => undefined,
      onOpenFileInEditor: () => undefined,
      onSelectEntry: () => undefined,
      onOpenShareInspector: () => undefined,
      onOpenVersionsInspector: () => undefined,
      onToggleMultiSelectFile: () => undefined,
      onQuickCreateRoom: () => undefined,
      onMutated: () => undefined
    });
    expect(menuItems.some((entry) => entry.id === "form-four-grid")).toBe(true);

    expect(canExportFormSubmissions(makeSampleFile("f1", "A.pdf", { capabilities: makeCapabilities({ canDownload: false }) }))).toBe(false);
    expect(canExportFormSubmissions(makeSampleFile("f2", "B.pdf"), { isRoomDenyDownload: true })).toBe(false);
    const subApi = {
      request: vi.fn(async () => [{ id: "s1", resultNumber: 1, submitterLabel: "u1", fields: { q1: "ok" }, submittedAt: "2026-03-01" }])
    } as unknown as DocSpaceApiClient;
    await openFormSubmissionsAndAiModal(subApi, creatorFile, undefined, { isRoomDenyDownload: true });
    expect(fakeDoc.body.lastElementChild!.querySelector('[data-action="export-form-csv"]')).toBeNull();
    expect(fakeDoc.body.lastElementChild!.querySelector('[data-action="export-form-xlsx"]')).toBeNull();
  });

  it("R16-04 & R16-05: hides VDR index export on denyDownload, derives embed modes, prompts clone/template names, and skips lifetime days check when disabled", async () => {
    const vdrMemberRoom = makeSampleFolder("vdr-1", "VDR", {
      folderType: "virtual_data_room",
      capabilities: makeCapabilities({ canManageRoom: false, canDownload: true })
    });
    expect(canExportRoomVdrIndex(vdrMemberRoom, true)).toBe(false);
    expect(canExportRoomVdrIndex(makeSampleFolder("vdr-mgr", "VDR", { folderType: "virtual_data_room" }), true)).toBe(true);

    const pubRoom = makeSampleFolder("pub-1", "Public", { folderType: "public_room" });
    const formFile = makeSampleFile("frm-1", "Survey.pdf", { componentKind: "pdf", isFormFillingStarted: true });
    const roFile = makeSampleFile("ro-1", "Spec.docx", { capabilities: makeCapabilities({ canEditExisting: false }) });
    const editFile = makeSampleFile("ed-1", "Draft.docx", { capabilities: makeCapabilities({ canEditExisting: true }) });
    expect(resolveEntryEmbedSdkMode({ kind: "folder", item: pubRoom })).toBe("public-room");
    expect(resolveEntryEmbedSdkMode({ kind: "file", item: formFile })).toBe("forms");
    expect(resolveEntryEmbedSdkMode({ kind: "file", item: roFile })).toBe("viewer");
    expect(resolveEntryEmbedSdkMode({ kind: "file", item: editFile })).toBe("editor");
    expect(canShowEntryEmbedEntry({ kind: "file", item: roFile }, { allowExternalShare: false, canManagePortal: false })).toBe(false);
    expect(canShowEntryEmbedEntry({ kind: "file", item: roFile }, { isRoomDenyDownload: true, canManagePortal: false })).toBe(false);
    expect(canShowEntryEmbedEntry({ kind: "file", item: roFile }, { allowExternalShare: false, canManagePortal: true })).toBe(true);

    let navigatedRoomId = "";
    const cloneSpy = vi.fn(async (_id: string, nextTitle: string) => makeSampleFolder("cloned-rm-9", nextTitle));
    const centerApi = { cloneRoom: cloneSpy } as unknown as DocSpaceApiClient;
    const host = fakeDoc.createElement("div");
    fakeDoc.body.appendChild(host);
    renderEntriesListView(
      host as unknown as HTMLElement,
      centerApi,
      { breadcrumbs: [], folders: [makeSampleFolder("rm-src", "Alpha")], files: [] },
      false,
      null,
      new Set(),
      false,
      {
        canCreateRooms: true,
        canManageRoomGroups: false,
        onNavigateCreatedRoom: (rm) => { navigatedRoomId = rm.id; },
        onOpenFolder: () => undefined,
        onOpenFileInEditor: () => undefined,
        onSelectEntry: () => undefined,
        onOpenShareInspector: () => undefined,
        onOpenVersionsInspector: () => undefined,
        onToggleMultiSelectFile: () => undefined,
        onQuickCreateRoom: () => undefined,
        onMutated: () => undefined
      }
    );
    host.querySelector(".ds-row-more-btn")!.click();
    const menuEl = fakeDoc.querySelector(".ds-context-menu")!;
    expect(menuEl.querySelector('[data-ctx-id="room-groups-sub"]')).toBeNull();
    menuEl.querySelector('[data-ctx-id="room-more"]')!.click();
    const subMenu = fakeDoc.querySelector(".ds-context-menu.is-submenu")!;
    subMenu.querySelector('[data-ctx-id="room-clone"]')!.click();
    const promptModal = fakeDoc.querySelector(".ds-modal")!;
    const nameInput = promptModal.querySelector("input")!;
    nameInput.value = "Alpha Cloned";
    promptModal.querySelectorAll("button")[promptModal.querySelectorAll("button").length - 1]!.click();
    await flushMicrotasks(6);
    expect(cloneSpy).toHaveBeenCalledWith("rm-src", "Alpha Cloned", false);
    expect(navigatedRoomId).toBe("cloned-rm-9");

    const configureLifetime = vi.fn(async () => undefined);
    const lifetimeApi = {
      getRoomSettings: vi.fn(async () => ({ roomId: "rm-lt", lifetime: { enabled: true, periodDays: 30 } })),
      configureRoomLifetime: configureLifetime
    } as unknown as DocSpaceApiClient;
    openVdrLifetimeModal(lifetimeApi, "rm-lt", () => undefined);
    await flushMicrotasks(6);
    const ltModal = fakeDoc.body.lastElementChild!.querySelector(".ds-modal")!;
    const ltToggle = ltModal.querySelector('input[type="checkbox"]')!;
    const ltDays = ltModal.querySelector('input[type="number"]')!;
    ltDays.value = "-5";
    ltToggle.click();
    expect(ltDays.disabled).toBe(true);
    expect(ltModal.querySelector("select")?.disabled).toBe(true);
    const saveLtBtn = ltModal.querySelectorAll("button")[ltModal.querySelectorAll("button").length - 1]!;
    saveLtBtn.click();
    await flushMicrotasks(6);
    expect(configureLifetime).toHaveBeenCalledWith("rm-lt", { enabled: false, periodDays: 30 });
  });

  it("R16-06: merges audit & login logs in descending time order, filters status/date/bilingual terms, paginates +50, and exports timezone CSV", async () => {
    const auditRows: AuditLogRow[] = Array.from({ length: 40 }, (_unused, idx) => ({
      id: idx + 1,
      actorName: `user-${idx}`,
      action: "file_create",
      entryType: "file",
      clientIp: "10.0.0.1",
      createdAt: `2026-03-10T10:${String(idx % 60).padStart(2, "0")}:00Z`
    }));
    const loginRows: LoginLogRow[] = Array.from({ length: 25 }, (_unused, idx) => ({
      id: idx + 100,
      emailAttempted: `member${idx}@corp.com`,
      action: "auth_login_password",
      isSuccess: idx % 2 === 0,
      clientIp: "10.0.0.2",
      createdAt: `2026-03-11T12:${String(idx % 60).padStart(2, "0")}:00Z`
    }));
    const apiMock = {
      request: vi.fn(async (_m: string, path: string) => {
        if (path === "/api/v1/portal/audit-events") return auditRows;
        if (path === "/api/v1/portal/login-events") return loginRows;
        return {};
      })
    } as unknown as DocSpaceApiClient;

    const section = await buildAuditAndLoginLogsSection(apiMock, "Asia/Shanghai", () => undefined) as unknown as FakeElement;
    expect(section.querySelectorAll(".ds-audit-table-row").length).toBe(50);
    const firstRowText = section.querySelectorAll(".ds-audit-table-row")[0]!.textContent;
    expect(firstRowText).toContain("member24@corp.com");

    const loadMoreBtn = section.querySelector('[data-action="load-more-audit"]')!;
    expect(loadMoreBtn).toBeTruthy();
    loadMoreBtn.click();
    expect(section.querySelectorAll(".ds-audit-table-row").length).toBe(65);
    expect(section.querySelector('[data-action="load-more-audit"]')).toBeNull();

    const typeSel = section.querySelector("select")!;
    typeSel.value = "login_failed";
    typeSel.dispatchEvent(new FakeDomEvent("change", { bubbles: true }));
    expect(section.querySelectorAll(".ds-audit-table-row").length).toBe(12);
    expect(section.querySelector("h4")?.textContent).toContain("12 / 65");

    typeSel.value = "all";
    const startIn = section.querySelector('[data-audit-date-bound="start"]')!;
    startIn.value = "2026-03-11";
    startIn.dispatchEvent(new FakeDomEvent("change", { bubbles: true }));
    expect(section.querySelectorAll(".ds-audit-table-row").length).toBe(25);

    const csvText = buildAuditCsvWithUtf8Bom(
      [{ id: 1, actorName: "alice", action: "file_create", entryType: "file", clientIp: "1.1.1.1", createdAt: "2026-03-09T00:00:00Z" }],
      [{ id: 2, emailAttempted: "bob@corp.com", action: "auth_login_failed", isSuccess: false, clientIp: "2.2.2.2", createdAt: "2026-03-10T01:30:00Z" }],
      "失败",
      "all",
      { timezoneName: "Asia/Shanghai" }
    );
    expect(csvText).toContain("Category,ID,ActorOrEmail,Action,ActionLabel,OutcomeOrType,ClientIP,CreatedAt");
    expect(csvText).toContain("2026-03-10 09:30");
    expect(csvText).toContain("bob@corp.com");
    expect(csvText).not.toContain("alice");
  });

  it("R16-07: validates IP/CIDR, CSP origins, security integer bounds, confirms initial IP allowlist, and rejects negative/garbled storage quotas", async () => {
    expect(isValidIpOrCidrEntry("10.0.0.0/8")).toBe(true);
    expect(isValidIpOrCidrEntry("2001:db8::/32")).toBe(true);
    expect(isValidIpOrCidrEntry("999.0.0.1")).toBe(false);
    expect(isValidIpOrCidrEntry("10.0.0.1/33")).toBe(false);
    expect(isValidCspOriginPattern("https://app.example.com")).toBe(true);
    expect(isValidCspOriginPattern("https://*.example.com:8443")).toBe(true);
    expect(isValidCspOriginPattern("https://app.example.com/subpath")).toBe(false);
    expect(isValidCspOriginPattern("ftp://example.com")).toBe(false);

    const baseDraft = {
      tfaMode: "none",
      rawPasswordMinLen: "8",
      passwordFlags: {},
      rawBruteMaxAttempts: "5",
      rawBruteWindowSec: "60",
      rawBruteBlockSec: "60",
      rawSessionTtlHours: "168",
      rawCspOrigins: "",
      rawIpWhitelistCidrs: ""
    };
    expect(validateSecurityPolicyDraft({ ...baseDraft, rawPasswordMinLen: "5" }).errorText).toBeTruthy();
    expect(validateSecurityPolicyDraft({ ...baseDraft, rawPasswordMinLen: "129" }).errorText).toBeTruthy();
    expect(validateSecurityPolicyDraft({ ...baseDraft, rawBruteMaxAttempts: "0" }).errorText).toBeTruthy();
    expect(validateSecurityPolicyDraft({ ...baseDraft, rawBruteMaxAttempts: "101" }).errorText).toBeTruthy();
    expect(validateSecurityPolicyDraft({ ...baseDraft, rawSessionTtlHours: "4" }).errorText).toBeTruthy();
    expect(validateSecurityPolicyDraft({ ...baseDraft, rawSessionTtlHours: "43201" }).errorText).toBeTruthy();
    expect(validateSecurityPolicyDraft({ ...baseDraft, rawPasswordMinLen: "12", rawSessionTtlHours: "30" }).payload?.passwordMinLen).toBe(12);

    const patchCalls: unknown[] = [];
    const secApi = {
      request: vi.fn(async (_m: string, _p: string, body?: unknown) => {
        patchCalls.push(body);
        return {};
      })
    } as unknown as DocSpaceApiClient;
    const settingsDto: PortalSettingsDto = {
      portalTitle: "DocSpace",
      brandName: "Office",
      defaultLocale: "zh-CN",
      maxPaidSeats: 50,
      allowExternalShare: true,
      tfaMode: "none",
      passwordMinLen: 8,
      cspAllowedOrigins: [],
      ipWhitelistCidrs: []
    };
    const secCard = buildSecurityPolicySection(secApi, settingsDto, () => undefined) as unknown as FakeElement;
    fakeDoc.body.appendChild(secCard);
    const inputs = secCard.querySelectorAll("input.ds-input");
    inputs[inputs.length - 1]!.value = "192.168.1.0/24";
    secCard.querySelector("button")!.click();
    expect(patchCalls.length).toBe(0);
    const confirmModal = fakeDoc.body.lastElementChild!;
    const modalBtns = confirmModal.querySelectorAll("button");
    modalBtns[modalBtns.length - 1]!.click();
    await flushMicrotasks(6);
    expect(patchCalls.length).toBe(1);

    expect(parseStorageQuotaGbStrict("").bytes).toBe(-2);
    expect(parseStorageQuotaGbStrict("-2").errorText).toBeTruthy();
    expect(parseStorageQuotaGbStrict("-5").errorText).toBeTruthy();
    expect(parseStorageQuotaGbStrict("abc").errorText).toBeTruthy();
    const quotaCard = buildStorageQuotaSection(secApi, settingsDto, () => undefined) as unknown as FakeElement;
    quotaCard.querySelectorAll("input.ds-input")[0]!.value = "-10";
    quotaCard.querySelector("button")!.click();
    expect(quotaCard.querySelector(".ds-auth-error")?.textContent).toBeTruthy();
    expect(patchCalls.length).toBe(1);
  });

  it("R16-08 & R16-09: separates LDAP test vs sync, validates OIDC/LDAP/SMTP/S3 Region, validates pluginKey/description & clears plugin cache", async () => {
    expect(isValidLdapEndpoint("ldap.corp.com:389")).toBe(true);
    expect(isValidLdapEndpoint("ldaps://ad.corp.com:636")).toBe(true);
    expect(isValidLdapEndpoint("ldap.corp.com:0")).toBe(false);
    expect(isValidLdapEndpoint("ldap.corp.com:65536")).toBe(false);
    expect(validateSsoFormInputs("oidc", "Okta", "https://okta.example.com", "", "", "", false)).toBeTruthy();
    expect(validateSsoFormInputs("oidc", "Okta", "https://okta.example.com", "", "cid", "sec", false)).toBe("");
    expect(validateSsoFormInputs("ldap", "Corp AD", "ldap.corp.com:389", "", "cn=admin", "pw", false)).toBeTruthy();
    expect(validateSsoFormInputs("ldap", "Corp AD", "ldap.corp.com:389", "dc=corp,dc=com", "cn=admin", "pw", false)).toBe("");
    expect(validateSsoFormInputs("smtp", "x", "y", "z")).toBeTruthy();
    expect(validateSmtpFormInputs("smtp.corp.com", "587", "")).toBeTruthy();
    expect(validateSmtpFormInputs("smtp.corp.com", "587", "noreply@corp.com")).toBe("");

    const requestedPaths: Array<{ method: string; path: string; body?: unknown }> = [];
    const extApi = {
      request: vi.fn(async (method: string, path: string, body?: unknown) => {
        requestedPaths.push({ method, path, body });
        if (path === "/api/v1/admin/auth-providers" && method === "GET") {
          return [{ id: "ldap-1", protocol: "ldap", displayName: "AD", issuerOrHost: "ldap.corp.com:389", isEnabled: true, lastStatus: "ok" }];
        }
        if (path === "/api/v1/portal/smtp" && method === "GET") {
          return { host: "", port: 587, username: "", fromEmail: "", useTls: true };
        }
        if (path === "/api/v1/storages/external" && method === "GET") return [];
        if (path === "/api/v1/plugins" && method === "GET") return [];
        return { status: "ok" };
      })
    } as unknown as DocSpaceApiClient;

    const ssoHost = fakeDoc.createElement("div");
    await renderAuthProvidersSection(ssoHost as unknown as HTMLElement, extApi);
    ssoHost.querySelector('[data-action="test-sso-conn"]')!.click();
    await flushMicrotasks(4);
    expect(requestedPaths.some((item) => item.path === "/api/v1/admin/auth-providers/ldap-1/test")).toBe(true);
    expect(requestedPaths.some((item) => item.path === "/api/v1/admin/auth-providers/ldap-1/sync-ldap")).toBe(false);
    ssoHost.querySelector('[data-action="sync-ldap"]')!.click();
    await flushMicrotasks(4);
    expect(requestedPaths.some((item) => item.path === "/api/v1/admin/auth-providers/ldap-1/sync-ldap")).toBe(true);

    const smtpCard = await buildSmtpSettingsCard(extApi) as unknown as FakeElement;
    const smtpInputs = smtpCard.querySelectorAll("input.ds-input");
    smtpInputs[0]!.value = "smtp.corp.com";
    smtpInputs[4]!.value = "mailer@corp.com";
    const smtpBtns = smtpCard.querySelectorAll("button");
    smtpBtns[1]!.click();
    await flushMicrotasks(6);
    const smtpPutIdx = requestedPaths.findIndex((item) => item.method === "PUT" && item.path === "/api/v1/portal/smtp");
    const smtpTestIdx = requestedPaths.findIndex((item) => item.method === "POST" && item.path === "/api/v1/portal/smtp/test");
    expect(smtpPutIdx).toBeGreaterThanOrEqual(0);
    expect(smtpTestIdx).toBeGreaterThan(smtpPutIdx);

    const storageHost = fakeDoc.createElement("div");
    await renderExternalStoragesSection(storageHost as unknown as HTMLElement, extApi);
    storageHost.querySelector("button")!.click();
    const stModal = fakeDoc.body.lastElementChild!;
    const provSel = stModal.querySelector("select")!;
    const regionField = stModal.querySelector('[data-field="region"]')!;
    expect(regionField.parentElement?.style.display).toBe("none");
    provSel.value = "s3";
    provSel.dispatchEvent(new FakeDomEvent("change", { bubbles: true }));
    expect(regionField.parentElement?.style.display).toBe("");
    const stInputs = stModal.querySelectorAll("input.ds-input");
    stInputs[0]!.value = "Corp S3";
    stInputs[1]!.value = "https://s3.amazonaws.com";
    stInputs[2]!.value = "archive-bucket";
    regionField.value = "ap-northeast-1";
    stModal.querySelectorAll("button")[stModal.querySelectorAll("button").length - 1]!.click();
    await flushMicrotasks(6);
    expect(requestedPaths).toContainEqual(
      expect.objectContaining({
        method: "POST",
        path: "/api/v1/storages/external",
        body: expect.objectContaining({ provider: "s3", region: "ap-northeast-1" })
      })
    );

    expect(isValidPluginKey("com.corp.approval")).toBe(true);
    expect(isValidPluginKey("bad key/evil")).toBe(false);
    const plgHost = fakeDoc.createElement("div");
    await renderPluginsManagerSection(plgHost as unknown as HTMLElement, extApi);
    plgHost.querySelector("button")!.click();
    const plgModal = fakeDoc.body.lastElementChild!;
    expect(plgModal.querySelector('[data-field="description"]')).toBeTruthy();

    const sidebarEl = buildDocSpaceSidebar(
      {
        portalTitle: "DocSpace",
        currentUser: makeSampleUser(),
        activeSection: "overview",
        activeFolderId: "",
        activeSubTab: "",
        isCollapsed: false,
        expandedGroups: new Set(),
        secondaryMode: null,
        sidebarPlugins: [{ id: "uuid-99", pluginKey: "com.corp.realkey", name: "Approval", entryUrl: "https://plugins.corp.com/entry.html" }]
      },
      {
        onSelectSection: () => undefined,
        onToggleCollapse: () => undefined,
        onToggleGroup: () => undefined,
        onEnterSecondary: () => undefined,
        onExitSecondary: () => undefined,
        onOpenProfile: () => undefined,
        onLogout: () => undefined
      }
    ) as unknown as FakeElement;
    fakeDoc.body.appendChild(sidebarEl);
    sidebarEl.querySelector('[data-ds-sidebar-plugin-id="uuid-99"]')!.click();
    const sandboxBackdrop = fakeDoc.body.lastElementChild!;
    expect(sandboxBackdrop.dataset.dsPluginKey).toBe("com.corp.realkey");
    const sandboxIframe = sandboxBackdrop.querySelector("iframe")!;
    fakeWin.dispatchEvent(new FakeDomEvent("message", {
      origin: "https://plugins.corp.com",
      source: sandboxIframe.contentWindow,
      data: { type: "docspace:plugin:ready" }
    }));
    const pluginInitPost = sandboxIframe.contentWindow!.postMessage as ReturnType<typeof vi.fn>;
    if (pluginInitPost.mock.calls.length > 0) {
      expect(JSON.stringify(pluginInitPost.mock.calls)).toContain("com.corp.realkey");
    }
    resetSidebarPluginsCache();
    expect(sidebarEl.querySelector("[data-ds-sidebar-plugins-slot='true']")?.childElementCount).toBe(0);
  });

  it("R16-10: supports ArrowRight/ArrowLeft/Escape submenu keyboard navigation and syncs aria-haspopup/aria-expanded", () => {
    let leafClicked = 0;
    openContextMenuAt(100, 100, [
      ctxItem("root-1", "Open", undefined, () => undefined),
      ctxItem("root-sub", "Share", undefined, undefined, {
        children: [
          ctxItem("sub-1", "Copy Link", undefined, () => { leafClicked += 1; }),
          ctxItem("sub-2", "Permissions", undefined, () => undefined)
        ]
      })
    ]);
    const rootMenu = fakeDoc.querySelector(".ds-context-menu")!;
    const subTrigger = rootMenu.querySelector('[data-ctx-id="root-sub"]')!;
    expect(subTrigger.getAttribute("aria-haspopup")).toBe("menu");
    expect(subTrigger.getAttribute("aria-expanded")).toBe("false");

    subTrigger.focus();
    subTrigger.dispatchEvent(new FakeDomEvent("keydown", { key: "ArrowRight", bubbles: true }));
    const subMenu = fakeDoc.querySelector(".ds-context-menu.is-submenu")!;
    expect(subMenu).toBeTruthy();
    expect(subTrigger.getAttribute("aria-expanded")).toBe("true");
    expect(fakeDoc.activeElement.getAttribute("data-ctx-id")).toBe("sub-1");

    fakeDoc.activeElement.dispatchEvent(new FakeDomEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    expect(fakeDoc.querySelector(".ds-context-menu.is-submenu")).toBeNull();
    expect(subTrigger.getAttribute("aria-expanded")).toBe("false");
    expect(fakeDoc.activeElement).toBe(subTrigger);

    subTrigger.dispatchEvent(new FakeDomEvent("keydown", { key: "Enter", bubbles: true }));
    expect(fakeDoc.querySelector(".ds-context-menu.is-submenu")).toBeTruthy();
    fakeDoc.activeElement.dispatchEvent(new FakeDomEvent("keydown", { key: "Escape", bubbles: true }));
    expect(fakeDoc.querySelector(".ds-context-menu.is-submenu")).toBeNull();
    expect(fakeDoc.querySelector(".ds-context-menu")).toBeTruthy();
    expect(fakeDoc.activeElement).toBe(subTrigger);

    subTrigger.dispatchEvent(new FakeDomEvent("keydown", { key: "ArrowRight", bubbles: true }));
    fakeDoc.activeElement.dispatchEvent(new FakeDomEvent("keydown", { key: "Enter", bubbles: true }));
    expect(leafClicked).toBe(1);
    expect(fakeDoc.querySelector(".ds-context-menu")).toBeNull();
  });

  it("R16-11: progressively renders >120 directory items in batches while keeping full select-all and Home/End/Shift+Arrow range selection", async () => {
    const manyFiles = Array.from({ length: 260 }, (_unused, idx) =>
      makeSampleFile(`f-${idx + 1}`, `Doc-${String(idx + 1).padStart(3, "0")}.docx`)
    );
    const listing: FolderListing = {
      currentFolder: makeSampleFolder("fld-big", "Big Folder", { folderType: "folder", rootFolderType: "user_root" }),
      breadcrumbs: [],
      folders: [],
      files: manyFiles
    };
    const stageHost = fakeDoc.createElement("div");
    fakeDoc.body.appendChild(stageHost);
    let toggledAll = false;
    renderEntriesListView(
      stageHost as unknown as HTMLElement,
      {} as DocSpaceApiClient,
      listing,
      false,
      null,
      new Set(),
      false,
      {
        onOpenFolder: () => undefined,
        onOpenFileInEditor: () => undefined,
        onSelectEntry: () => undefined,
        onOpenShareInspector: () => undefined,
        onOpenVersionsInspector: () => undefined,
        onToggleMultiSelectFile: () => undefined,
        onToggleSelectAllFiles: (checked) => { toggledAll = checked; },
        onQuickCreateRoom: () => undefined,
        onMutated: () => undefined
      }
    );
    expect(stageHost.querySelectorAll(".ds-entry-row").length).toBe(DIRECTORY_WINDOW_BATCH_SIZE);
    const moreBtn = stageHost.querySelector('[data-action="show-more-entries"]')!;
    expect(moreBtn).toBeTruthy();
    moreBtn.click();
    expect(stageHost.querySelectorAll(".ds-entry-row").length).toBe(240);
    moreBtn.click();
    expect(stageHost.querySelectorAll(".ds-entry-row").length).toBe(260);
    expect(stageHost.querySelector('[data-action="show-more-entries"]')).toBeNull();
    stageHost.querySelector('input[data-ds-select-all="true"]')!.click();
    expect(toggledAll).toBe(true);

    fakeWin.applyUrl("http://localhost:5173/?app=docspace&section=my");
    const ctrl = new DocSpaceWorkspaceController();
    const ctrlApi = ctrl.getApiClient();
    ctrlApi.probeBootstrapAndMe = vi.fn(async () => ({
      bootstrap: { isInitialized: true, portalTitle: "DS", brandName: "Office", defaultLocale: "zh-CN", tfaMode: "none" },
      me: makeSampleUser()
    }));
    ctrlApi.querySection = vi.fn(async () => listing);
    ctrlApi.listAsyncOperations = vi.fn(async () => []);
    ctrlApi.request = vi.fn(async () => []) as DocSpaceApiClient["request"];
    ctrl.mount();
    await flushMicrotasks(12);

    const renderedContainer = fakeDoc.querySelector(".ds-entries-container")!;
    expect(renderedContainer.querySelectorAll(".ds-entry-row").length).toBe(120);
    fakeDoc.dispatchEvent(new FakeDomEvent("keydown", { key: "End", bubbles: true }));
    expect(renderedContainer.querySelectorAll(".ds-entry-row").length).toBe(260);
    expect(fakeDoc.activeElement.getAttribute("data-entry-id")).toBe("f-260");

    fakeDoc.dispatchEvent(new FakeDomEvent("keydown", { key: "Home", bubbles: true }));
    expect(fakeDoc.activeElement.getAttribute("data-entry-id")).toBe("f-1");
    fakeDoc.dispatchEvent(new FakeDomEvent("keydown", { key: "ArrowDown", shiftKey: true, bubbles: true }));
    fakeDoc.dispatchEvent(new FakeDomEvent("keydown", { key: "ArrowDown", shiftKey: true, bubbles: true }));
    const checkedBoxes = renderedContainer.querySelectorAll('input[data-entry-checkbox]').filter((el) => el.checked);
    expect(checkedBoxes.map((el) => el.getAttribute("data-entry-checkbox"))).toEqual(["f-1", "f-2", "f-3"]);
    const anchorVal = (ctrl as unknown as { lastSelectionAnchorKey: string | null }).lastSelectionAnchorKey;
    expect(anchorVal).toBe("file:f-1");
    ctrl.dispose();
  });

  it("R16-12: enforces explicit allowlists across all 10 SDK modes and forces view-only session on viewer/public-room/mode='view'", async () => {
    for (const mode of ALL_TEN_SDK_MODES) {
      expect(SDK_MODE_ALLOWED_RPC_MAP[mode]).toBeDefined();
    }
    expect(isSdkRpcMethodAllowedForMode("public-room", "createFile")).toBe(false);
    expect(isSdkRpcMethodAllowedForMode("public-room", "uploadArrayBuffer")).toBe(false);
    expect(isSdkRpcMethodAllowedForMode("public-room", "openFile")).toBe(true);
    expect(isSdkRpcMethodAllowedForMode("personal", "getRooms")).toBe(false);
    expect(isSdkRpcMethodAllowedForMode("personal", "createRoom")).toBe(false);
    expect(isSdkRpcMethodAllowedForMode("personal", "createFile")).toBe(true);
    expect(isSdkRpcMethodAllowedForMode("room-selector", "getFiles")).toBe(false);
    expect(isSdkRpcMethodAllowedForMode("uploader", "uploadArrayBuffer")).toBe(true);
    expect(isSdkRpcMethodAllowedForMode("uploader", "createFolder")).toBe(true);
    expect(isSdkRpcMethodAllowedForMode("uploader", "openFile")).toBe(false);
    expect(isSdkRpcMethodAllowedForMode("uploader", "getFiles")).toBe(false);
    expect(isSdkRpcMethodAllowedForMode("unknown-mode", "getUserInfo")).toBe(false);

    const replies: Array<{ reqId?: string; result?: unknown; error?: string }> = [];
    const parentWin = { postMessage: vi.fn((payload: { reqId?: string; result?: unknown; error?: string }) => replies.push(payload)) };
    fakeWin.parent = parentWin;
    fakeWin.applyUrl("http://localhost:5173/?app=docspace&sdkMode=public-room&frameId=f1&parentOrigin=http%3A%2F%2Flocalhost%3A5173");
    const querySectionSpy = vi.fn(async () => ({ folders: [], files: [], breadcrumbs: [] }));
    const childApi = {
      querySection: querySectionSpy,
      openEditorSession: vi.fn(async (): Promise<EditorOpenConfig> => ({
        fileId: "doc-1",
        title: "Doc.docx",
        componentKind: "writer",
        mode: "edit",
        currentVersion: 1,
        versionGroup: 1,
        docKey: "dk-doc-1",
        isQuotaDegradedReadOnly: false,
        isLockedByOther: false,
        isCustomFilterMode: false,
        permissions: makeEditorPermissions()
      }))
    } as unknown as DocSpaceApiClient;

    const disposeReceiver = installSdkChildFrameReceiver(childApi, "f1", ["http://localhost:5173"]);
    fakeWin.dispatchEvent(new FakeDomEvent("message", {
      origin: "http://localhost:5173",
      source: parentWin,
      data: { type: "docspace:rpc", frameId: "f1", reqId: "r-open", method: "openFile", args: { fileId: "doc-1" } }
    }));
    await flushMicrotasks(6);
    const openReply = replies.find((item) => item.reqId === "r-open");
    expect(openReply?.result).toMatchObject({ mode: "view", permissions: { edit: false } });
    disposeReceiver();

    fakeWin.applyUrl("http://localhost:5173/?app=docspace&sdkMode=room-selector&frameId=f2&parentOrigin=http%3A%2F%2Flocalhost%3A5173");
    const disposeSelector = installSdkChildFrameReceiver(childApi, "f2", ["http://localhost:5173"]);
    fakeWin.dispatchEvent(new FakeDomEvent("message", {
      origin: "http://localhost:5173",
      source: parentWin,
      data: { type: "docspace:rpc", frameId: "f2", reqId: "r-files", method: "getFolderInfo", args: {} }
    }));
    await flushMicrotasks(6);
    expect(replies.find((item) => item.reqId === "r-files")?.error).toBeTruthy();
    expect(querySectionSpy).not.toHaveBeenCalled();
    disposeSelector();

    const frameSlot = fakeDoc.createElement("div");
    frameSlot.id = "host-sdk-slot";
    fakeDoc.body.appendChild(frameSlot);
    const sdkInst = await new DocSpaceSdkFrameInstance({
      frameId: "host-sdk-slot",
      src: "http://localhost:5173",
      checkCsp: false
    }).mount();
    const iframePostSpy = frameSlot.querySelector("iframe")!.contentWindow!.postMessage as ReturnType<typeof vi.fn>;
    void sdkInst.openFile("doc-99", "view").catch(() => undefined);
    expect(iframePostSpy).toHaveBeenCalledWith(
      expect.objectContaining({ method: "openFile", args: { fileId: "doc-99", mode: "view" } }),
      "http://localhost:5173"
    );
    sdkInst.destroyFrame();

    const publicSdkScript = await readWorkspaceTextFile("../../../public/docspace-sdk.js");
    const evaluatePublicSdk = new Function(
      "window",
      "document",
      "URL",
      "URLSearchParams",
      "setTimeout",
      "clearTimeout",
      publicSdkScript
    ) as (
      winArg: unknown,
      docArg: unknown,
      urlCtor: typeof URL,
      paramsCtor: typeof URLSearchParams,
      setTimeoutFn: typeof setTimeout,
      clearTimeoutFn: typeof clearTimeout
    ) => void;
    evaluatePublicSdk(fakeWin, fakeDoc, URL, URLSearchParams, setTimeout, clearTimeout);
    const globalSdk = (fakeWin as unknown as { DocSpace: { SDK: { initFrame: (cfg: Record<string, unknown>) => { openFile: (id: string, mode?: string) => Promise<unknown>; destroyFrame: () => void } } } }).DocSpace.SDK;
    const rawInst = globalSdk.initFrame({ frameId: "host-sdk-slot", src: "http://localhost:5173", checkCsp: false });
    const rawIframePost = frameSlot.querySelector("iframe")!.contentWindow!.postMessage as ReturnType<typeof vi.fn>;
    void rawInst.openFile("doc-88", "view").catch(() => undefined);
    expect(rawIframePost).toHaveBeenCalledWith(
      expect.objectContaining({ method: "openFile", args: { fileId: "doc-88", mode: "view" } }),
      "http://localhost:5173"
    );
    rawInst.destroyFrame();
  });

  it("R16-13 & R16-14: preserves AI temperature=0 and webSearch provider, renders group pill menu button, and verifies dark/high-contrast CSS", async () => {
    expect(parseAgentTemperatureStrict("0").temperature).toBe(0);
    expect(parseAgentTemperatureStrict("-0.1").errorText).toBeTruthy();
    expect(parseAgentTemperatureStrict("2.5").errorText).toBeTruthy();
    expect(validateAiWebSearchSettings(true, "tavily", "not-a-url")).toBeTruthy();
    expect(validateAiWebSearchSettings(true, "tavily", "https://api.tavily.com/search")).toBe("");

    const savedPayloads: Array<{ path: string; body: unknown }> = [];
    const aiApi = {
      request: vi.fn(async (method: string, path: string, body?: unknown) => {
        if (method === "PUT") savedPayloads.push({ path, body });
        if (method === "GET" && path.endsWith("/agent-config")) {
          return { systemPrompt: "Strict", modelOverride: "", temperature: 0, enabledMcpIds: [] };
        }
        if (method === "GET" && path === "/api/v1/ai/task-settings") {
          return { taskModels: { summary: "gpt-4o" }, webSearch: { enabled: true, provider: "tavily", endpointUrl: "https://api.tavily.com" } };
        }
        return [];
      })
    } as unknown as DocSpaceApiClient;

    await openRoomAgentConfigModal(aiApi, "ai-rm-1");
    const agentModal = fakeDoc.body.lastElementChild!;
    const tempInput = agentModal.querySelector('input[type="number"]')!;
    expect(tempInput.value).toBe("0");
    agentModal.querySelectorAll("button")[agentModal.querySelectorAll("button").length - 1]!.click();
    await flushMicrotasks(6);
    expect(savedPayloads).toContainEqual({
      path: "/api/v1/rooms/ai-rm-1/agent-config",
      body: expect.objectContaining({ temperature: 0 })
    });

    const webCard = await buildAiTaskAndWebSearchCard(aiApi) as unknown as FakeElement;
    webCard.querySelector("button")!.click();
    await flushMicrotasks(6);
    expect(savedPayloads).toContainEqual({
      path: "/api/v1/ai/task-settings",
      body: expect.objectContaining({
        webSearch: { enabled: true, provider: "tavily", endpointUrl: "https://api.tavily.com" }
      })
    });

    fakeWin.applyUrl("http://localhost:5173/?app=docspace&section=rooms");
    const grpCtrl = new DocSpaceWorkspaceController();
    const grpApi = grpCtrl.getApiClient();
    grpApi.probeBootstrapAndMe = vi.fn(async () => ({
      bootstrap: { isInitialized: true, portalTitle: "DS", brandName: "Office", defaultLocale: "zh-CN", tfaMode: "none" },
      me: makeSampleUser()
    }));
    grpApi.querySection = vi.fn(async () => ({ folders: [makeSampleFolder("rm-1", "Project")], files: [], breadcrumbs: [] }));
    grpApi.listRoomGroups = vi.fn(async () => [
      { id: "grp-1", name: "Core Deals", icon: "folder", sectionKind: "rooms" as const, roomIds: ["rm-1"], createdAt: "2026-03-01T08:00:00Z" }
    ]);
    grpApi.listAsyncOperations = vi.fn(async () => []);
    grpApi.request = vi.fn(async () => ({ roomTags: {}, allTags: [] })) as DocSpaceApiClient["request"];
    grpCtrl.mount();
    await flushMicrotasks(12);
    const pillMoreBtn = fakeDoc.querySelector('[data-group-menu-btn="grp-1"]')!;
    expect(pillMoreBtn).toBeTruthy();
    pillMoreBtn.click();
    expect(fakeDoc.querySelector('.ds-context-menu [data-ctx-id="grp-ren"]')).toBeTruthy();
    grpCtrl.dispose();

    const cssContent = await readWorkspaceTextFile("../../styles/docspace.css");
    expect(cssContent).toContain('html[data-ds-theme="dark"] .ds-webhook-hmac-badge.is-signed');
    expect(cssContent).toContain('html[data-ds-theme="dark"] .ds-webhook-status-badge.is-err');
    expect(cssContent).toContain('html[data-ds-theme="dark"] .ds-progress-error-reason');
    expect(cssContent).toContain('html[data-ds-theme="dark"] .ds-status-terminated-badge');
    expect(cssContent).toContain("@media (pointer: coarse)");
    expect(cssContent).toContain("@media (prefers-contrast: more)");
    expect(cssContent).toContain("@media (forced-colors: active)");
  });
});
