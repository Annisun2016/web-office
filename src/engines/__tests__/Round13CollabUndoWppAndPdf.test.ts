import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DocSpaceApiClient } from "../../docspace/apiClient";
import {
  DocSpaceEditorSessionController,
  type EditorHostKernelBridge
} from "../../docspace/editorHostBridge";
import {
  applyIncomingCollabDelta,
  broadcastActiveDocSpaceLocalEdit,
  closeActiveDocSpaceEditorSession,
  hasPendingDocSpaceLocalBroadcast,
  isActiveEditorLoadBlocked,
  launchDocSpaceEditorSession,
  type MainShellEditorHooks
} from "../../docspace/editorMainWiring";
import type { EditorOpenConfig, FileEntry } from "../../docspace/types";
import {
  DocSpaceCollabSocket,
  DocSpaceWorkspaceSocket,
  type CollabSocketMessage
} from "../../docspace/wsClient";
import { isPureNonWriterBrowseCommand, shouldIsolateUnderlyingEditorGlobalEvents } from "../../main";
import type { WoComponentKind } from "../../types/woBundle";
import {
  clearTabHistory,
  getTabHistoryCounts,
  patchTabHistoryForRemoteEtCell,
  performTabRedo,
  performTabUndo,
  pushTabUndoSnapshot,
  type PerTabDocumentRecord
} from "../DocumentPersistence";
import { resetPdfContextEngineRuntime } from "../PdfContextTabsEngine";
import {
  applyCommandToPdfZoom,
  capturePdfTabSnapshot,
  deleteSinglePdfStrokeAtPoint,
  disposePdfReaderCanvasListeners,
  loadExtractedPdfPagesIntoStore,
  renderPdfReaderCanvas,
  resetPdfTransientToolAndFindState,
  restorePdfTabSnapshot,
  runWithSuppressedPdfBeforeMutate,
  type PdfStrokeRecord
} from "../PdfReaderCanvas";
import { extractRealPdfPagesFromBinary } from "../WoContentRecognizeAndPdfStream";
import {
  applyCommandToWppSlides,
  disposeActiveWppPresenterOverlay,
  type WppSlideData
} from "../WppPresentationCanvas";

class FakeRound13WebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: FakeRound13WebSocket[] = [];

  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;
  readonly url: string;
  readyState = FakeRound13WebSocket.CONNECTING;
  sentFrames: string[] = [];
  shouldThrowOnSend = false;
  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent<string>) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;

  constructor(url: string) {
    this.url = url;
    FakeRound13WebSocket.instances.push(this);
  }

  send(rawData: string): void {
    if (this.shouldThrowOnSend) {
      throw new Error("socket half-dead broken pipe");
    }
    this.sentFrames.push(rawData);
  }

  close(code = 1000): void {
    this.readyState = FakeRound13WebSocket.CLOSED;
    this.onclose?.({ code } as CloseEvent);
  }

  simulateOpen(): void {
    this.readyState = FakeRound13WebSocket.OPEN;
    this.onopen?.({ type: "open" } as Event);
  }

  simulateServerJson(payload: unknown): void {
    this.onmessage?.({ data: JSON.stringify(payload) } as MessageEvent<string>);
  }
}

interface MiniEventPayload {
  type: string;
  key?: string;
  button?: number;
  clientX?: number;
  clientY?: number;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  bubbles?: boolean;
  cancelable?: boolean;
  defaultPrevented: boolean;
  propagationStopped?: boolean;
  immediateStopped?: boolean;
  returnValue?: string;
  target?: unknown;
  preventDefault: () => void;
  stopPropagation: () => void;
  stopImmediatePropagation: () => void;
}

function createSyntheticEvent(typeName: string, init: Record<string, unknown> = {}): MiniEventPayload {
  const evt: MiniEventPayload = {
    type: typeName,
    key: typeof init.key === "string" ? init.key : undefined,
    button: typeof init.button === "number" ? init.button : 0,
    clientX: typeof init.clientX === "number" ? init.clientX : 0,
    clientY: typeof init.clientY === "number" ? init.clientY : 0,
    ctrlKey: Boolean(init.ctrlKey),
    metaKey: Boolean(init.metaKey),
    altKey: Boolean(init.altKey),
    shiftKey: Boolean(init.shiftKey),
    bubbles: Boolean(init.bubbles),
    cancelable: init.cancelable !== false,
    defaultPrevented: false,
    returnValue: undefined,
    preventDefault: () => { evt.defaultPrevented = true; },
    stopPropagation: () => { evt.propagationStopped = true; },
    stopImmediatePropagation: () => {
      evt.immediateStopped = true;
      evt.propagationStopped = true;
    }
  };
  return evt;
}

class MiniR13Element {
  tagName: string;
  id = "";
  className = "";
  type = "";
  name = "";
  value = "";
  checked = false;
  required = false;
  disabled = false;
  hidden = false;
  tabIndex = 0;
  width = 794;
  height = 1123;
  scrollTop = 0;
  scrollLeft = 0;
  private ownText = "";
  private htmlVal = "";
  readonly dataset: Record<string, string> = {};
  readonly style: Record<string, string> & { cssText: string } = { cssText: "" };
  readonly children: MiniR13Element[] = [];
  parentNode: MiniR13Element | null = null;
  ownerDoc: MiniR13Document | null = null;
  scrollIntoView: (arg?: unknown) => void = () => undefined;
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, Set<(ev: MiniEventPayload) => void>>();

  get textContent(): string {
    return `${this.ownText}${this.children.map((ch) => ch.textContent).join("")}`;
  }

  set textContent(nextText: string) {
    this.ownText = String(nextText ?? "");
    for (const child of [...this.children]) child.parentNode = null;
    this.children.length = 0;
  }

  readonly classList = {
    add: (...tokens: string[]): void => {
      const merged = new Set(this.className.split(/\s+/).filter(Boolean));
      for (const tok of tokens) if (tok) merged.add(tok);
      this.className = [...merged].join(" ");
    },
    remove: (...tokens: string[]): void => {
      const drop = new Set(tokens);
      this.className = this.className.split(/\s+/).filter((tok) => tok && !drop.has(tok)).join(" ");
    },
    toggle: (tok: string, force?: boolean): boolean => {
      const hasNow = this.classList.contains(tok);
      const shouldHave = force !== undefined ? force : !hasNow;
      if (shouldHave) this.classList.add(tok);
      else this.classList.remove(tok);
      return shouldHave;
    },
    contains: (tok: string): boolean => this.className.split(/\s+/).includes(tok)
  };

  constructor(tag: string, ownerDoc?: MiniR13Document) {
    this.tagName = tag.toUpperCase();
    this.ownerDoc = ownerDoc ?? null;
  }

  get parentElement(): MiniR13Element | null {
    return this.parentNode;
  }

  get isConnected(): boolean {
    let cur: MiniR13Element | null = this;
    while (cur) {
      if (cur.ownerDoc && cur === cur.ownerDoc.documentElement) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  get innerHTML(): string {
    return this.htmlVal;
  }

  set innerHTML(nextHtml: string) {
    this.htmlVal = nextHtml;
    if (nextHtml === "") {
      for (const child of [...this.children]) child.parentNode = null;
      this.children.length = 0;
      this.ownText = "";
    }
  }

  setAttribute(attrName: string, attrVal: string): void {
    this.attrs.set(attrName, attrVal);
    if (attrName === "id") this.id = attrVal;
    if (attrName === "class") this.className = attrVal;
    if (attrName === "name") this.name = attrVal;
    if (attrName === "required") this.required = true;
    if (attrName.startsWith("data-")) {
      const camel = attrName.slice(5).replace(/-([a-z])/g, (_all, chr: string) => chr.toUpperCase());
      this.dataset[camel] = attrVal;
    }
  }

  getAttribute(attrName: string): string | null {
    if (attrName === "id" && this.id) return this.id;
    if (attrName === "name" && this.name) return this.name;
    if (attrName === "required" && this.required) return "";
    if (attrName.startsWith("data-")) {
      const camel = attrName.slice(5).replace(/-([a-z])/g, (_all, chr: string) => chr.toUpperCase());
      if (camel in this.dataset) return this.dataset[camel] ?? null;
    }
    return this.attrs.get(attrName) ?? null;
  }

  removeAttribute(attrName: string): void {
    this.attrs.delete(attrName);
    if (attrName === "required") this.required = false;
    if (attrName.startsWith("data-")) {
      const camel = attrName.slice(5).replace(/-([a-z])/g, (_all, chr: string) => chr.toUpperCase());
      delete this.dataset[camel];
    }
  }

  hasAttribute(attrName: string): boolean {
    return this.getAttribute(attrName) !== null;
  }

  appendChild<TChild extends MiniR13Element>(child: TChild): TChild {
    if (child instanceof MiniR13Element) {
      child.remove();
      child.parentNode = this;
      child.ownerDoc = this.ownerDoc;
      this.children.push(child);
    }
    return child;
  }

  insertBefore<TChild extends MiniR13Element>(newChild: TChild, refChild: MiniR13Element | null): TChild {
    if (!(newChild instanceof MiniR13Element)) return newChild;
    newChild.remove();
    newChild.parentNode = this;
    newChild.ownerDoc = this.ownerDoc;
    const refIdx = refChild ? this.children.indexOf(refChild) : -1;
    if (refIdx >= 0) this.children.splice(refIdx, 0, newChild);
    else this.children.push(newChild);
    return newChild;
  }

  append(...nodes: Array<MiniR13Element | { textContent?: string }>): void {
    for (const item of nodes) {
      if (item instanceof MiniR13Element) this.appendChild(item);
      else if (item?.textContent) this.ownText += item.textContent;
    }
  }

  replaceChildren(...nodes: Array<MiniR13Element | { textContent?: string }>): void {
    for (const child of [...this.children]) child.parentNode = null;
    this.children.length = 0;
    this.ownText = "";
    this.append(...nodes);
  }

  replaceWith(replacement: MiniR13Element): void {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx >= 0) {
      replacement.parentNode = this.parentNode;
      replacement.ownerDoc = this.ownerDoc;
      this.parentNode.children.splice(idx, 1, replacement);
      this.parentNode = null;
    }
  }

  remove(): void {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx >= 0) this.parentNode.children.splice(idx, 1);
    this.parentNode = null;
  }

  contains(candidate: MiniR13Element | null): boolean {
    let cur = candidate;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  closest(selector: string): MiniR13Element | null {
    let cur: MiniR13Element | null = this;
    const parts = selector.split(",").map((seg) => seg.trim()).filter(Boolean);
    while (cur) {
      if (parts.some((part) => matchesMiniSelector(cur!, part))) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  focus(): void {
    if (this.ownerDoc) this.ownerDoc.activeElement = this;
  }

  blur(): void {
    if (this.ownerDoc && this.ownerDoc.activeElement === this) {
      this.ownerDoc.activeElement = this.ownerDoc.body;
    }
  }

  getBoundingClientRect(): { left: number; top: number; right: number; bottom: number; width: number; height: number } {
    return { left: 0, top: 0, right: 960, bottom: 540, width: 960, height: 540 };
  }

  getContext(): Record<string, (...args: unknown[]) => void> {
    return {
      clearRect: () => undefined,
      fillRect: () => undefined,
      strokeRect: () => undefined,
      beginPath: () => undefined,
      moveTo: () => undefined,
      lineTo: () => undefined,
      stroke: () => undefined,
      fill: () => undefined,
      save: () => undefined,
      restore: () => undefined,
      fillText: () => undefined,
      arc: () => undefined,
      setLineDash: () => undefined
    };
  }

  addEventListener(eventName: string, handler: (ev: MiniEventPayload) => void): void {
    const set = this.listeners.get(eventName) ?? new Set<(ev: MiniEventPayload) => void>();
    set.add(handler);
    this.listeners.set(eventName, set);
  }

  removeEventListener(eventName: string, handler: (ev: MiniEventPayload) => void): void {
    this.listeners.get(eventName)?.delete(handler);
  }

  dispatchEvent(rawEv: MiniEventPayload): boolean {
    if (!rawEv.target) rawEv.target = this;
    if (this.ownerDoc && rawEv.bubbles) {
      this.ownerDoc.notifyCapturedEvent(rawEv);
    }
    for (const fn of [...(this.listeners.get(rawEv.type) ?? [])]) {
      fn(rawEv);
      if (rawEv.immediateStopped) break;
    }
    return !rawEv.defaultPrevented;
  }

  click(): void {
    if (this.disabled) return;
    this.dispatchEvent(createSyntheticEvent("click", { bubbles: true }));
  }

  querySelector(selector: string): MiniR13Element | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  querySelectorAll(selector: string): MiniR13Element[] {
    const parts = selector.split(",").map((seg) => seg.trim()).filter(Boolean);
    const matches: MiniR13Element[] = [];
    const walk = (rootNode: MiniR13Element): void => {
      for (const child of rootNode.children) {
        if (parts.some((part) => matchesMiniSelector(child, part))) matches.push(child);
        walk(child);
      }
    };
    walk(this);
    return matches;
  }
}

function matchesSingleToken(el: MiniR13Element, token: string): boolean {
  if (token.startsWith("#")) return el.id === token.slice(1);
  if (token.startsWith(".")) return el.classList.contains(token.slice(1));
  const attrMatch = /^\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]$/.exec(token);
  if (attrMatch) {
    const val = el.getAttribute(attrMatch[1]!);
    return attrMatch[2] !== undefined ? val === attrMatch[2] : val !== null;
  }
  return el.tagName === token.toUpperCase();
}

function matchesMiniSelector(el: MiniR13Element, rawSel: string): boolean {
  const cleanSel = rawSel.trim();
  if (!cleanSel || cleanSel.includes(":not(") || cleanSel.includes(" ")) {
    if (cleanSel.startsWith("button:not([disabled])")) return el.tagName === "BUTTON" && !el.disabled;
    if (cleanSel.startsWith("input:not([disabled])")) return el.tagName === "INPUT" && !el.disabled;
    return false;
  }
  const subTokens = cleanSel.match(/#[a-zA-Z0-9_-]+|\.[a-zA-Z0-9_-]+|\[[^\]]+\]|[a-zA-Z0-9_-]+/g) ?? [];
  return subTokens.length > 0 && subTokens.every((tok) => matchesSingleToken(el, tok));
}

class MiniR13Document {
  readonly documentElement: MiniR13Element;
  readonly head: MiniR13Element;
  readonly body: MiniR13Element;
  title = "";
  visibilityState: "visible" | "hidden" = "visible";
  fullscreenElement: MiniR13Element | null = null;
  activeElement: MiniR13Element | null = null;
  private readonly docListeners = new Map<string, Set<(ev: MiniEventPayload) => void>>();

  constructor() {
    this.documentElement = new MiniR13Element("html", this);
    this.head = new MiniR13Element("head", this);
    this.body = new MiniR13Element("body", this);
    this.documentElement.append(this.head, this.body);
    this.activeElement = this.body;
  }

  createElement(tag: string): MiniR13Element {
    return new MiniR13Element(tag, this);
  }

  createElementNS(_ns: string, tag: string): MiniR13Element {
    return new MiniR13Element(tag, this);
  }

  createTextNode(txt: string): { textContent: string } {
    return { textContent: txt };
  }

  getElementById(targetId: string): MiniR13Element | null {
    return this.documentElement.querySelector(`#${targetId}`);
  }

  querySelector(sel: string): MiniR13Element | null {
    return this.documentElement.querySelector(sel);
  }

  querySelectorAll(sel: string): MiniR13Element[] {
    return this.documentElement.querySelectorAll(sel);
  }

  addEventListener(eventName: string, handler: (ev: MiniEventPayload) => void): void {
    const set = this.docListeners.get(eventName) ?? new Set<(ev: MiniEventPayload) => void>();
    set.add(handler);
    this.docListeners.set(eventName, set);
  }

  removeEventListener(eventName: string, handler: (ev: MiniEventPayload) => void): void {
    this.docListeners.get(eventName)?.delete(handler);
  }

  notifyCapturedEvent(ev: MiniEventPayload): void {
    for (const fn of [...(this.docListeners.get(ev.type) ?? [])]) {
      fn(ev);
      if (ev.immediateStopped) break;
    }
  }

  dispatchEvent(ev: MiniEventPayload): boolean {
    if (!ev.target) ev.target = this;
    this.notifyCapturedEvent(ev);
    return !ev.defaultPrevented;
  }
}

interface InstalledBrowserSandbox {
  doc: MiniR13Document;
  setOnline: (online: boolean) => void;
  setVisibility: (state: "visible" | "hidden") => void;
  restore: () => void;
}

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() { return store.size; },
    clear: () => store.clear(),
    getItem: (keyName: string) => store.get(keyName) ?? null,
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    removeItem: (keyName: string) => { store.delete(keyName); },
    setItem: (keyName: string, val: string) => { store.set(keyName, String(val)); }
  };
}

function installRound13BrowserEnv(): InstalledBrowserSandbox {
  FakeRound13WebSocket.instances = [];
  const doc = new MiniR13Document();
  const appRoot = doc.createElement("div");
  appRoot.id = "wo-app-root";
  const collabSlot = doc.createElement("div");
  collabSlot.id = "ds-inline-collab-slot";
  doc.body.append(appRoot, collabSlot);

  const prevGlobals = {
    window: globalThis.window,
    document: globalThis.document,
    navigator: globalThis.navigator,
    WebSocket: globalThis.WebSocket,
    localStorage: globalThis.localStorage,
    fetch: globalThis.fetch,
    Event: globalThis.Event,
    CustomEvent: globalThis.CustomEvent,
    KeyboardEvent: globalThis.KeyboardEvent,
    MouseEvent: globalThis.MouseEvent
  };

  let onlineFlag = true;
  const winListeners = new Map<string, Set<(ev: MiniEventPayload) => void>>();
  const storage = createMemoryStorage();
  const fakeWin = {
    location: { protocol: "http:", host: "localhost:5173", origin: "http://localhost:5173", search: "" },
    localStorage: storage,
    setTimeout: (...args: Parameters<typeof setTimeout>) => globalThis.setTimeout(...args),
    clearTimeout: (...args: Parameters<typeof clearTimeout>) => globalThis.clearTimeout(...args),
    setInterval: (...args: Parameters<typeof setInterval>) => globalThis.setInterval(...args),
    clearInterval: (...args: Parameters<typeof clearInterval>) => globalThis.clearInterval(...args),
    getComputedStyle: (el: MiniR13Element) => ({ display: el.style.display || "block" }),
    getSelection: () => ({ toString: () => "" }),
    addEventListener: (name: string, fn: (ev: MiniEventPayload) => void) => {
      const group = winListeners.get(name) ?? new Set<(ev: MiniEventPayload) => void>();
      group.add(fn);
      winListeners.set(name, group);
    },
    removeEventListener: (name: string, fn: (ev: MiniEventPayload) => void) => {
      winListeners.get(name)?.delete(fn);
    },
    dispatchEvent: (ev: MiniEventPayload) => {
      for (const fn of [...(winListeners.get(ev.type) ?? [])]) {
        fn(ev);
        if (ev.immediateStopped) break;
      }
      return !ev.defaultPrevented;
    }
  };

  class SyntheticEventClass {
    constructor(typeName: string, init?: Record<string, unknown>) {
      return createSyntheticEvent(typeName, init);
    }
  }

  const prevNavigatorDesc = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", {
    value: { get onLine() { return onlineFlag; } },
    configurable: true,
    writable: true
  });

  Object.assign(globalThis, {
    window: fakeWin,
    document: doc,
    localStorage: storage,
    fetch: async () => new Response(JSON.stringify({ success: true, data: { isInitialized: false } }), {
      status: 200,
      headers: { "Content-Type": "application/json" }
    }),
    WebSocket: FakeRound13WebSocket,
    HTMLElement: MiniR13Element,
    HTMLInputElement: MiniR13Element,
    HTMLSelectElement: MiniR13Element,
    HTMLTextAreaElement: MiniR13Element,
    Event: SyntheticEventClass,
    CustomEvent: SyntheticEventClass,
    KeyboardEvent: SyntheticEventClass,
    MouseEvent: SyntheticEventClass
  });

  return {
    doc,
    setOnline: (online) => { onlineFlag = online; },
    setVisibility: (state) => { doc.visibilityState = state; },
    restore: () => {
      disposeActiveWppPresenterOverlay();
      disposePdfReaderCanvasListeners();
      const { navigator: ignoredNav, ...restPrevGlobals } = prevGlobals;
      void ignoredNav;
      Object.assign(globalThis, restPrevGlobals);
      if (prevNavigatorDesc) {
        Object.defineProperty(globalThis, "navigator", prevNavigatorDesc);
      }
    }
  };
}

function makeSampleFile(overrides: Partial<FileEntry> = {}): FileEntry {
  return {
    id: "file-r13-1",
    folderId: "fld-1",
    rootFolderType: "my_documents",
    ownerId: "user-1",
    title: "季度预算表.xlsx",
    ext: ".xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    componentKind: "et",
    sizeBytes: 512,
    blobSha256: "sha256-r13",
    currentVersion: 1,
    versionGroup: 1,
    isFavorite: false,
    isTemplate: false,
    isLocked: false,
    createdAt: "2026-11-24T08:00:00Z",
    updatedAt: "2026-11-24T08:00:00Z",
    effectiveRole: "editing",
    capabilities: {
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
    },
    ...overrides
  };
}

function makeSampleOpenConfig(
  overrides: Partial<EditorOpenConfig & { isSubmitOnly?: boolean; editorReadTicket?: string }> = {}
): EditorOpenConfig & { isSubmitOnly?: boolean; editorReadTicket?: string } {
  return {
    fileId: "file-r13-1",
    title: "季度预算表.xlsx",
    componentKind: "et",
    currentVersion: 1,
    versionGroup: 1,
    docKey: "dockey-r13-1",
    mode: "edit",
    isQuotaDegradedReadOnly: false,
    isLockedByOther: false,
    isCustomFilterMode: false,
    permissions: {
      edit: true,
      download: true,
      print: true,
      copy: true,
      review: true,
      comment: true,
      fillForms: true,
      modifyFilter: true,
      modifyContentControl: true,
      protect: true
    },
    ...overrides
  };
}

function createInMemoryWiringHooks(): {
  hooks: MainShellEditorHooks;
  tabs: Map<string, { kind: WoComponentKind; record: PerTabDocumentRecord }>;
  toasts: string[];
} {
  const tabs = new Map<string, { kind: WoComponentKind; record: PerTabDocumentRecord }>();
  const toasts: string[] = [];
  const hooks: MainShellEditorHooks = {
    openComponentTab: (kind, _title) => {
      const tabId = `tab-${kind}-1`;
      const record: PerTabDocumentRecord = {
        tabId,
        writerHtml: "<p><br></p>",
        etState: { selectedCoord: "A1", selectionEndCoord: "A1", activeSheetIndex: 0, sheets: [{ sheetName: "Sheet1", cells: {}, styles: {} }] }
      };
      tabs.set(tabId, { kind, record });
      return { tabId, record };
    },
    getTabInfoById: (tabId) => {
      const found = tabs.get(tabId);
      return found ? { kind: found.kind, record: found.record, isActive: true } : null;
    },
    closeTabSilently: (tabId) => { tabs.delete(tabId); },
    rerenderShell: () => undefined,
    showToast: (msg) => { toasts.push(msg); }
  };
  return { hooks, tabs, toasts };
}

describe("Round 13 (2B-1): R13-14 双 WebSocket 休眠唤醒 visibilitychange 与 online 抢占重连", () => {
  let env: InstalledBrowserSandbox;

  beforeEach(() => { env = installRound13BrowserEnv(); });
  afterEach(() => { env.restore(); vi.useRealTimers(); });

  it("DocSpaceWorkspaceSocket 在退避等待期收到 visibilitychange/online 立即清零退避抢占重连，OPEN 态发 ping 保活", () => {
    vi.useFakeTimers();
    const wsClient = new DocSpaceWorkspaceSocket(
      () => ({ accessToken: "tok-ws", linkToken: "" }),
      () => undefined,
      () => undefined
    );
    wsClient.connect();
    expect(FakeRound13WebSocket.instances).toHaveLength(1);
    const sock1 = FakeRound13WebSocket.instances[0]!;
    sock1.simulateOpen();
    sock1.simulateServerJson({ event: "s:connected" });

    env.setVisibility("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(sock1.sentFrames).toContain(JSON.stringify({ type: "ping" }));

    sock1.close(1006);
    expect(FakeRound13WebSocket.instances).toHaveLength(1);
    env.setVisibility("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(FakeRound13WebSocket.instances).toHaveLength(2);

    const sock2 = FakeRound13WebSocket.instances[1]!;
    sock2.close(1006);
    window.dispatchEvent(new Event("online"));
    expect(FakeRound13WebSocket.instances).toHaveLength(3);

    wsClient.close();
    window.dispatchEvent(new Event("online"));
    expect(FakeRound13WebSocket.instances).toHaveLength(3);
  });

  it("DocSpaceCollabSocket 在退避等待或 CLOSING 态唤醒立即重连，OPEN 态发送保活且鉴权失效后不再重连", () => {
    vi.useFakeTimers();
    const states: string[] = [];
    const collab = new DocSpaceCollabSocket(
      "doc-wake-1",
      () => ({ accessToken: "tok-collab", linkToken: "" }),
      "",
      "Tester",
      () => undefined,
      "",
      (st) => states.push(st)
    );
    collab.connect();
    const firstSock = FakeRound13WebSocket.instances[0]!;
    firstSock.simulateOpen();
    env.setVisibility("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    const pingFrame = JSON.parse(firstSock.sentFrames[firstSock.sentFrames.length - 1]!) as CollabSocketMessage;
    expect(pingFrame.type).toBe("collab:ping");

    firstSock.readyState = FakeRound13WebSocket.CLOSING;
    document.dispatchEvent(new Event("visibilitychange"));
    expect(FakeRound13WebSocket.instances).toHaveLength(2);

    const secondSock = FakeRound13WebSocket.instances[1]!;
    secondSock.close(4003);
    window.dispatchEvent(new Event("online"));
    document.dispatchEvent(new Event("visibilitychange"));
    expect(FakeRound13WebSocket.instances).toHaveLength(2);
    expect(states[states.length - 1]).toBe("offline");
    collab.disconnect();
  });
});

describe("Round 13 (2B-1): R13-15 & R13-37 卸载拦截 pendingOutbox/防抖广播与 editorReadTicket 透传", () => {
  let env: InstalledBrowserSandbox;

  beforeEach(() => { env = installRound13BrowserEnv(); });
  afterEach(async () => {
    await closeActiveDocSpaceEditorSession(false);
    env.restore();
    vi.useRealTimers();
  });

  it("R13-15: beforeunload 先 flushPendingSave 刷出防抖广播，并在存在 pendingOutbox 或在途保存时拦截关页", async () => {
    vi.useFakeTimers();
    const { hooks } = createInMemoryWiringHooks();
    const callbackReqs: unknown[] = [];
    const fakeApi = {
      getAccessToken: () => "tok-r13",
      getExternalLinkCredentials: () => ({ linkToken: "", linkPasswordToken: "" }),
      downloadFileBytesForEditor: vi.fn(async () => new Uint8Array(0)),
      openEditorSession: vi.fn(async () => makeSampleOpenConfig()),
      request: vi.fn(async (_method: string, url: string, body?: unknown) => {
        if (url.endsWith("/callback")) callbackReqs.push(body);
        return { currentVersion: 2, versionGroup: 1 };
      })
    } as unknown as DocSpaceApiClient;

    await launchDocSpaceEditorSession(hooks, makeSampleFile(), makeSampleOpenConfig(), fakeApi);
    const ws = FakeRound13WebSocket.instances[0]!;
    ws.simulateOpen();
    ws.close(1006);

    broadcastActiveDocSpaceLocalEdit();
    expect(hasPendingDocSpaceLocalBroadcast()).toBe(true);

    const unloadEv = new Event("beforeunload", { cancelable: true }) as BeforeUnloadEvent;
    window.dispatchEvent(unloadEv);
    expect(hasPendingDocSpaceLocalBroadcast()).toBe(false);
    expect(unloadEv.defaultPrevented).toBe(true);

    vi.useRealTimers();
    await closeActiveDocSpaceEditorSession(true);
    expect(callbackReqs).toHaveLength(1);
  });

  it("R13-37: openCfg 返回 editorReadTicket 时在初始下载与版本热重载 URL 和请求头透传票据", async () => {
    const requestedUrls: string[] = [];
    const requestedTickets: string[] = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      requestedUrls.push(String(input));
      const hdrs = (init?.headers ?? {}) as Record<string, string>;
      requestedTickets.push(hdrs["X-DocSpace-Editor-Ticket"] ?? "");
      return new Response(new Uint8Array(0), { status: 200 });
    }) as typeof fetch;

    try {
      const fakeApi = {
        getAccessToken: () => "tok-ticket",
        getExternalLinkCredentials: () => ({ linkToken: "lnk-abc", linkPasswordToken: "" }),
        downloadFileBytesForEditor: vi.fn(async () => new Uint8Array(0)),
        openEditorSession: vi.fn(async () => makeSampleOpenConfig({ currentVersion: 2, editorReadTicket: "tkt-refreshed-99" })),
        request: vi.fn(async () => [])
      } as unknown as DocSpaceApiClient;
      const bridge: EditorHostKernelBridge = {
        openFileBytesInKernel: vi.fn(async () => undefined),
        reloadFileBytesInPlace: vi.fn(async () => undefined),
        exportActiveDocumentBase64: vi.fn(async () => ""),
        applyRemoteDeltaToKernel: vi.fn(),
        closeBoundHostTab: vi.fn(),
        showToast: vi.fn()
      };
      const session = new DocSpaceEditorSessionController(
        makeSampleFile(),
        makeSampleOpenConfig({ editorReadTicket: "tkt-init-01" }),
        fakeApi,
        bridge
      );
      await session.start();
      const downloadCallsAfterStart = requestedUrls.filter((itemUrl) => itemUrl.includes("/download"));
      expect(downloadCallsAfterStart[0]).toContain("editorRead=1&editorTicket=tkt-init-01");
      expect(requestedTickets.filter(Boolean)[0]).toBe("tkt-init-01");

      await session.forcePullLatestRemoteVersion(2, 1);
      const downloadCallsAfterReload = requestedUrls.filter((itemUrl) => itemUrl.includes("/download"));
      expect(downloadCallsAfterReload[1]).toContain("editorTicket=tkt-init-01");
      session.dispose();
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

describe("Round 13 (2B-1): R13-09 & R13-10 在线表单防连点锁定、本地草稿恢复与必填项聚焦校验", () => {
  let env: InstalledBrowserSandbox;

  beforeEach(() => { env = installRound13BrowserEnv(); localStorage.clear(); });
  afterEach(async () => {
    await closeActiveDocSpaceEditorSession(false);
    env.restore();
  });

  it("全空表单与未填必填项拦截提交并滚动聚焦高亮，严禁塞入 SubmittedAt 假非空兜底", async () => {
    const { hooks, toasts } = createInMemoryWiringHooks();
    const pageDiv = document.createElement("div");
    pageDiv.id = "wo-writer-active-page";
    const reqInput = document.createElement("input");
    reqInput.setAttribute("name", "申请人姓名");
    reqInput.setAttribute("required", "true");
    const scrollSpy = vi.fn();
    reqInput.scrollIntoView = scrollSpy;
    pageDiv.appendChild(reqInput);
    document.getElementById("wo-app-root")!.appendChild(pageDiv);

    const submitCalls: unknown[] = [];
    const fakeApi = {
      getAccessToken: () => "",
      getExternalLinkCredentials: () => ({ linkToken: "form-link-1", linkPasswordToken: "" }),
      downloadFileBytesForEditor: vi.fn(async () => new Uint8Array(0)),
      request: vi.fn(async (_method: string, url: string, body?: unknown) => {
        if (url.includes("/submit")) submitCalls.push(body);
        return { submissionId: "sub-1", resultNumber: 1, resultFileId: "rf-1", resultFileTitle: "回执1" };
      })
    } as unknown as DocSpaceApiClient;

    await launchDocSpaceEditorSession(
      hooks,
      makeSampleFile({ id: "form-doc-1", componentKind: "writer", ext: ".docx", rootRoomType: "filling_forms_room" }),
      makeSampleOpenConfig({ componentKind: "writer", mode: "edit", isSubmitOnly: true, permissions: { ...makeSampleOpenConfig().permissions, edit: false, fillForms: true } }),
      fakeApi
    );
    const submitBtn = document.querySelector<HTMLButtonElement>('[data-action="submit-form"]')!;
    submitBtn.click();
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(submitCalls).toHaveLength(0);
    expect(scrollSpy).toHaveBeenCalledWith({ behavior: "smooth", block: "center" });
    expect(reqInput.classList.contains("wo-form-field-invalid")).toBe(true);
    expect(document.activeElement).toBe(reqInput);
    expect(toasts.length).toBeGreaterThan(0);
  });

  it("isSubmitOnlyMode 本地草稿暂存重开自动恢复，并发连点仅提交一次且回执遮罩防误关、支持二次确认重填", async () => {
    const { hooks } = createInMemoryWiringHooks();
    const mountWriterFormDom = (): HTMLInputElement => {
      document.getElementById("wo-writer-active-page")?.remove();
      const pageDiv = document.createElement("div");
      pageDiv.id = "wo-writer-active-page";
      const nameIn = document.createElement("input");
      nameIn.setAttribute("name", "部门");
      nameIn.setAttribute("required", "true");
      pageDiv.appendChild(nameIn);
      document.getElementById("wo-app-root")!.appendChild(pageDiv);
      return nameIn;
    };
    const inputFirst = mountWriterFormDom();
    const submitPayloads: Array<{ fields: Record<string, string> }> = [];
    const fakeApi = {
      getAccessToken: () => "",
      getExternalLinkCredentials: () => ({ linkToken: "token-iso-a", linkPasswordToken: "" }),
      downloadFileBytesForEditor: vi.fn(async () => new Uint8Array(0)),
      request: vi.fn(async (_method: string, url: string, body?: unknown) => {
        if (url.includes("/submit")) {
          await new Promise((resolve) => setTimeout(resolve, 25));
          submitPayloads.push(body as { fields: Record<string, string> });
        }
        return { submissionId: "sub-2", resultNumber: 2, resultFileId: "rf-2", resultFileTitle: "回执2.docx" };
      })
    } as unknown as DocSpaceApiClient;
    const formFile = makeSampleFile({ id: "form-draft-1", componentKind: "writer", ext: ".docx" });
    const formCfg = makeSampleOpenConfig({ componentKind: "writer", isSubmitOnly: true, permissions: { ...makeSampleOpenConfig().permissions, edit: false, fillForms: true } });

    await launchDocSpaceEditorSession(hooks, formFile, formCfg, fakeApi);
    inputFirst.value = "研发中心";
    inputFirst.dispatchEvent(new Event("input", { bubbles: true }));
    await closeActiveDocSpaceEditorSession(true);

    const inputReopened = mountWriterFormDom();
    expect(inputReopened.value).toBe("");
    await launchDocSpaceEditorSession(hooks, formFile, formCfg, fakeApi);
    expect(inputReopened.value).toBe("研发中心");

    const submitBtn = document.querySelector<HTMLButtonElement>('[data-action="submit-form"]')!;
    submitBtn.click();
    submitBtn.click();
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(submitPayloads).toHaveLength(1);
    expect(submitPayloads[0]?.fields).toEqual({ 部门: "研发中心" });
    expect(localStorage.getItem("docspace_form_draft_v1:form-draft-1:token-iso-a")).toBeNull();

    const receiptBackdrop = document.querySelector<HTMLElement>('[data-form-completed-receipt="true"]')!;
    expect(receiptBackdrop).not.toBeNull();
    receiptBackdrop.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(document.querySelector('[data-form-completed-receipt="true"]')).not.toBeNull();

    document.querySelector<HTMLButtonElement>('[data-action="stay-on-submitted-form"]')!.click();
    const lockedBtn = document.querySelector<HTMLButtonElement>('[data-action="submit-form"]')!;
    expect(lockedBtn.disabled).toBe(true);
    expect(lockedBtn.dataset.submittedLocked).toBe("true");

    document.querySelector<HTMLButtonElement>('[data-action="reset-submitted-form"]')!.click();
    document.querySelector<HTMLButtonElement>('[data-action="confirm-reset-form"]')!.click();
    await new Promise((resolve) => setTimeout(resolve, 20));
    const unlockedBtn = document.querySelector<HTMLButtonElement>('[data-action="submit-form"]')!;
    expect(unlockedBtn.disabled).toBe(false);
  });
});

describe("Round 13 (2B-1): R13-16 & R13-17 协同单元格修补 Undo 栈防连坐回滚与热重载清空历史", () => {
  it("远端 cell.set 同步修补本地 Undo/Redo 栈，本地撤销仅回退本人修改且不抹除远端协作者新值", () => {
    const tabId = "tab-et-collab-undo";
    clearTabHistory(tabId);
    const liveRec: PerTabDocumentRecord = {
      tabId,
      etState: {
        selectedCoord: "A1",
        selectionEndCoord: "A1",
        activeSheetIndex: 0,
        sheets: [{ sheetName: "Sheet1", cells: { A1: "OldA1" }, styles: {} }]
      }
    };
    pushTabUndoSnapshot(tabId, liveRec);
    liveRec.etState!.sheets[0]!.cells.A1 = "MyNewA1";

    const hooks: MainShellEditorHooks = {
      openComponentTab: () => ({ tabId, record: liveRec }),
      getTabInfoById: () => ({ kind: "et", record: liveRec, isActive: true }),
      closeTabSilently: () => undefined,
      rerenderShell: () => undefined,
      showToast: () => undefined
    };
    applyIncomingCollabDelta(hooks, tabId, "cell.set", {
      cell: "B2",
      val: "PeerValueB2",
      sheetIndex: 0,
      sheetName: "Sheet1"
    });
    expect(liveRec.etState!.sheets[0]!.cells.B2).toBe("PeerValueB2");

    const undone = performTabUndo(tabId, liveRec)!;
    expect(undone.etState?.sheets[0]?.cells.A1).toBe("OldA1");
    expect(undone.etState?.sheets[0]?.cells.B2).toBe("PeerValueB2");

    patchTabHistoryForRemoteEtCell(tabId, 0, 3, 2, "PeerC3");
    const redone = performTabRedo(tabId, undone)!;
    expect(redone.etState?.sheets[0]?.cells.A1).toBe("MyNewA1");
    expect(redone.etState?.sheets[0]?.cells.B2).toBe("PeerValueB2");
    expect(redone.etState?.sheets[0]?.cells.C3).toBe("PeerC3");
    clearTabHistory(tabId);
  });
});

describe("Round 13 (2B-1): R13-24 & R13-25 WPP 只读放映白名单、分屏演讲者控制台、激光笔隐藏与孤儿清理", () => {
  let env: InstalledBrowserSandbox;

  beforeEach(() => { env = installRound13BrowserEnv(); });
  afterEach(() => { env.restore(); vi.useRealTimers(); });

  it("补齐 WPP 放映/视图与 ET 纯视图浏览命令白名单，同时排除排练计时等变异命令", () => {
    expect(isPureNonWriterBrowseCommand("wpp", "SlideShowFromBeginning")).toBe(true);
    expect(isPureNonWriterBrowseCommand("wpp", "PresenterView")).toBe(true);
    expect(isPureNonWriterBrowseCommand("wpp", "SlideSorter")).toBe(true);
    expect(isPureNonWriterBrowseCommand("wpp", "RehearseTimings")).toBe(false);
    expect(isPureNonWriterBrowseCommand("et", "ViewGridlines")).toBe(true);
    expect(isPureNonWriterBrowseCommand("et", "ViewHeadings")).toBe(true);
    expect(isPureNonWriterBrowseCommand("et", "ShowFormulas")).toBe(true);
    expect(isPureNonWriterBrowseCommand("et", "ProtectEyes")).toBe(true);
  });

  it("PresenterView 渲染分屏控制台（当前页/下页预览/备注/计时器），隔离全局快捷键并支持激光笔隐藏与孤儿清理", () => {
    vi.useFakeTimers();
    const deck: WppSlideData[] = [
      { slideId: "s1", headline: "第一页封面", subtitle: "年度总结", bullets: ["亮点一"], speakerNotes: "请重点介绍增长率" },
      { slideId: "s2", headline: "第二页详情", subtitle: "营收拆解", bullets: ["华东大区"], speakerNotes: "第二页备注提词" },
      { slideId: "s3", headline: "第三页展望", subtitle: "明年规划", bullets: ["海外拓展"], speakerNotes: "致谢收尾" }
    ];
    applyCommandToWppSlides(deck, 0, "PresenterView");
    const overlay = document.getElementById("wo-wpp-presenter-overlay")!;
    expect(overlay).not.toBeNull();
    expect(overlay.classList.contains("is-presenter-console")).toBe(true);
    expect(shouldIsolateUnderlyingEditorGlobalEvents()).toBe(true);
    expect(overlay.querySelector('[data-presenter-timer="1"]')?.textContent).toContain("00:00");
    expect(overlay.querySelector('[data-presenter-next-preview="1"]')?.textContent).toContain("第二页详情");
    expect(overlay.querySelector('[data-speaker-notes-text="1"]')?.textContent).toBe("请重点介绍增长率");

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    expect(overlay.querySelector('[data-speaker-notes-text="1"]')?.textContent).toBe("第二页备注提词");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true }));
    expect(overlay.querySelector('[data-speaker-notes-text="1"]')?.textContent).toBe("请重点介绍增长率");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true, cancelable: true }));
    expect(overlay.querySelector('[data-speaker-notes-text="1"]')?.textContent).toBe("致谢收尾");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true, cancelable: true }));
    expect(overlay.querySelector('[data-speaker-notes-text="1"]')?.textContent).toBe("请重点介绍增长率");

    overlay.querySelector<HTMLButtonElement>('[data-pointer-mode="laser"]')!.click();
    const stageWrap = overlay.querySelector<HTMLElement>(".wpp-presenter-stage-wrap")!;
    const laserDot = overlay.querySelector<HTMLElement>(".wpp-presenter-laser-dot")!;
    stageWrap.dispatchEvent(new MouseEvent("mousemove", { clientX: 120, clientY: 80, bubbles: true }));
    expect(laserDot.style.display).toBe("block");
    stageWrap.dispatchEvent(new MouseEvent("mouseleave", { bubbles: true }));
    expect(laserDot.style.display).toBe("none");

    document.dispatchEvent(new Event("fullscreenchange"));
    expect(document.getElementById("wo-wpp-presenter-overlay")).toBeNull();

    applyCommandToWppSlides(deck, 0, "PresenterView");
    const orphanOverlay = document.getElementById("wo-wpp-presenter-overlay")!;
    orphanOverlay.remove();
    vi.advanceTimersByTime(1500);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    expect(document.getElementById("wo-wpp-presenter-overlay")).toBeNull();
  });
});

describe("Round 13 (2B-1): R13-26 加密/损坏 PDF 拦截只读保护、涂鸦松开落盘、右键单删批注与消除双重压栈", () => {
  let env: InstalledBrowserSandbox;

  beforeEach(() => {
    env = installRound13BrowserEnv();
    resetPdfTransientToolAndFindState();
    resetPdfContextEngineRuntime();
  });
  afterEach(async () => {
    await closeActiveDocSpaceEditorSession(false);
    env.restore();
  });

  it("缺少 %PDF- 魔数、含 /Encrypt 加密字典或断截无有效页面对象的 PDF 报错并进入只读保护阻断态", async () => {
    const badHeaderBytes = new TextEncoder().encode("NOT_A_PDF_HEADER_PAYLOAD");
    await expect(extractRealPdfPagesFromBinary(badHeaderBytes, "bad.pdf")).rejects.toThrow(/%PDF-/);

    const encryptedPdf = new TextEncoder().encode(
      "%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\ntrailer << /Root 1 0 R /Encrypt 9 0 R >>\n%%EOF"
    );
    await expect(extractRealPdfPagesFromBinary(encryptedPdf, "locked.pdf")).rejects.toThrow(/Encrypt|密码/);

    const truncatedPdf = new TextEncoder().encode("%PDF-1.4\n1 0 obj << /Broken");
    await expect(extractRealPdfPagesFromBinary(truncatedPdf, "truncated.pdf")).rejects.toThrow(/截断|损坏/);

    const { hooks } = createInMemoryWiringHooks();
    const callbackSpy = vi.fn(async () => ({ currentVersion: 2 }));
    const fakeApi = {
      getAccessToken: () => "tok-pdf-ro",
      getExternalLinkCredentials: () => ({ linkToken: "", linkPasswordToken: "" }),
      downloadFileBytesForEditor: vi.fn(async () => encryptedPdf),
      openEditorSession: vi.fn(async () => makeSampleOpenConfig({ componentKind: "pdf" })),
      request: callbackSpy
    } as unknown as DocSpaceApiClient;

    await launchDocSpaceEditorSession(
      hooks,
      makeSampleFile({ id: "pdf-enc-1", title: "机密合同.pdf", ext: ".pdf", componentKind: "pdf" }),
      makeSampleOpenConfig({ componentKind: "pdf" }),
      fakeApi
    );
    expect(isActiveEditorLoadBlocked()).toBe(true);
    await closeActiveDocSpaceEditorSession(true);
    expect(callbackSpy).not.toHaveBeenCalledWith("POST", expect.stringContaining("/callback"), expect.anything());
  });

  it("PDF 涂鸦画笔先保存修改前快照再推入笔画，松开鼠标触发落盘停止连线，右键仅单删命中批注且无双重压栈", () => {
    loadExtractedPdfPagesIntoStore([
      { pageNumber: 1, title: "测试合同页", paragraphs: ["第一段内容"], rawParagraphs: ["第一段内容"], tableRows: [] }
    ]);
    const tabId = "tab-pdf-graffiti";
    clearTabHistory(tabId);
    const rec: PerTabDocumentRecord = { tabId, pdfZoom: 100, pdfState: capturePdfTabSnapshot() };
    let mutateCount = 0;

    applyCommandToPdfZoom(100, "Graffiti");
    const canvasRoot = renderPdfReaderCanvas(
      100,
      undefined,
      () => undefined,
      () => undefined,
      () => { mutateCount += 1; rec.pdfState = capturePdfTabSnapshot(); },
      () => { rec.pdfState = capturePdfTabSnapshot(); pushTabUndoSnapshot(tabId, rec); }
    );
    document.getElementById("wo-app-root")!.appendChild(canvasRoot);
    const annotCanvas = canvasRoot.querySelector<HTMLCanvasElement>(".pdf-annot-overlay-canvas")!;

    annotCanvas.dispatchEvent(new MouseEvent("mousedown", { button: 0, clientX: 100, clientY: 120, bubbles: true }));
    expect(getTabHistoryCounts(tabId).undoCount).toBe(1);
    const beforeUndoSnap = performTabUndo(tabId, rec)!;
    const undonePages = JSON.parse(beforeUndoSnap.pdfState?.pagesJson ?? "[]") as Array<{ strokes: PdfStrokeRecord[] }>;
    expect(undonePages[0]?.strokes).toHaveLength(0);
    pushTabUndoSnapshot(tabId, beforeUndoSnap);

    annotCanvas.dispatchEvent(new MouseEvent("mousemove", { clientX: 140, clientY: 160, bubbles: true }));
    window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    expect(mutateCount).toBe(1);

    const parsedAfterUp = JSON.parse(rec.pdfState?.pagesJson ?? "[]") as Array<{ strokes: PdfStrokeRecord[] }>;
    expect(parsedAfterUp[0]?.strokes[0]?.points.length).toBe(2);
    annotCanvas.dispatchEvent(new MouseEvent("mousemove", { clientX: 300, clientY: 320, bubbles: true }));
    const snapAfterExtraMove = capturePdfTabSnapshot();
    const pagesAfterExtraMove = JSON.parse(snapAfterExtraMove.pagesJson) as Array<{ strokes: PdfStrokeRecord[] }>;
    expect(pagesAfterExtraMove[0]?.strokes[0]?.points.length).toBe(2);

    const sampleStrokes: PdfStrokeRecord[] = [
      { tool: "note", points: [{ x: 80, y: 100 }], labelText: "批注1" },
      { tool: "rect", points: [{ x: 300, y: 300 }, { x: 420, y: 380 }], labelText: "批注2" },
      { tool: "stamp", points: [{ x: 500, y: 520 }], labelText: "批注3" }
    ];
    deleteSinglePdfStrokeAtPoint(sampleStrokes, { x: 350, y: 340 });
    expect(sampleStrokes.map((item) => item.labelText)).toEqual(["批注1", "批注3"]);
    deleteSinglePdfStrokeAtPoint(sampleStrokes, { x: 10, y: 10 });
    expect(sampleStrokes.map((item) => item.labelText)).toEqual(["批注1", "批注3"]);
    deleteSinglePdfStrokeAtPoint(sampleStrokes, { x: 450, y: 520 });
    expect(sampleStrokes.map((item) => item.labelText)).toEqual(["批注1"]);

    clearTabHistory(tabId);
    restorePdfTabSnapshot(rec.pdfState);
    const beforeCmdSnap: PerTabDocumentRecord = { ...rec, pdfState: { ...rec.pdfState! } };
    runWithSuppressedPdfBeforeMutate(() => applyCommandToPdfZoom(100, "FormEdit_AddFormField", "", "姓名=李四"));
    pushTabUndoSnapshot(tabId, beforeCmdSnap);
    expect(getTabHistoryCounts(tabId).undoCount).toBe(1);
    clearTabHistory(tabId);
  });
});

describe("Round 13 (2B-1): 本轮修改文件全量 TypeScript AST 质量门禁（零 any / 零空 catch / 单函数及箭头函数 <= 40 行）", () => {
  it("所有允许范围内的生产源码文件严格通过 AST 静态门禁", async () => {
    const fsSpec = "node:fs";
    const fsMod = (await import(/* @vite-ignore */ fsSpec)) as { readFileSync: (path: string, enc: string) => string };
    const checkedFiles = [
      "src/main.ts",
      "src/docspace/wsClient.ts",
      "src/docspace/editorHostBridge.ts",
      "src/docspace/editorDialogsAndForms.ts",
      "src/docspace/editorMainWiring.ts",
      "src/engines/DocumentPersistence.ts",
      "src/engines/WppPresentationCanvas.ts",
      "src/engines/WppVectorPdfAndShowExtras.ts",
      "src/engines/WoContentRecognizeAndPdfStream.ts",
      "src/engines/PdfReaderCanvas.ts",
      "src/engines/PdfContextTabsEngine.ts"
    ];
    const violations: string[] = [];
    for (const filePath of checkedFiles) {
      const sourceText = fsMod.readFileSync(filePath, "utf8");
      const rawLines = sourceText.split(/\r?\n/);
      const astFile = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.ES2022, true);
      const inspectNode = (node: ts.Node): void => {
        if (node.kind === ts.SyntaxKind.AnyKeyword) {
          violations.push(`${filePath}: forbidden any`);
        }
        if (ts.isCatchClause(node) && node.block.statements.length === 0) {
          violations.push(`${filePath}: forbidden empty catch`);
        }
        const isFnNode =
          ts.isFunctionDeclaration(node) ||
          ts.isMethodDeclaration(node) ||
          ts.isConstructorDeclaration(node) ||
          ts.isArrowFunction(node) ||
          ts.isFunctionExpression(node);
        if (isFnNode && node.body && ts.isBlock(node.body)) {
          const startLine = astFile.getLineAndCharacterOfPosition(node.body.getStart(astFile)).line;
          const endLine = astFile.getLineAndCharacterOfPosition(node.body.getEnd()).line;
          let effectiveLines = 0;
          for (let i = startLine + 1; i < endLine; i += 1) {
            const trimmed = (rawLines[i] ?? "").trim();
            if (trimmed && !trimmed.startsWith("//") && !trimmed.startsWith("/*") && !trimmed.startsWith("*")) {
              effectiveLines += 1;
            }
          }
          if (effectiveLines > 40) {
            violations.push(`${filePath}:${startLine + 1} function exceeds 40 lines (${effectiveLines})`);
          }
        }
        ts.forEachChild(node, inspectNode);
      };
      inspectNode(astFile);
    }
    expect(violations).toEqual([]);
  });
});
