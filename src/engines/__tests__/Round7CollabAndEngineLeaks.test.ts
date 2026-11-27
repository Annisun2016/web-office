import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { confirmAsyncModal, promptAsyncModal } from "../AsyncModalDialog";
import { DocSpaceEditorSessionController, type EditorHostKernelBridge } from "../../docspace/editorHostBridge";
import { openEditorPluginSandboxModal } from "../../docspace/editorDialogsAndForms";
import { stripSessionLocalFiltersFromEtSheets } from "../../docspace/editorMainWiring";
import { EditorPolicyGuard } from "../../docspace/editorWatermarkAndGuards";
import type { DocSpaceApiClient } from "../../docspace/apiClient";
import type { EditorOpenConfig, EditorPermissions, FileEntry } from "../../docspace/types";
import { createInitialEtState, renderEtSpreadsheetCanvas } from "../EtSpreadsheetCanvas";
import { disposePdfReaderCanvasListeners, renderPdfReaderCanvas } from "../PdfReaderCanvas";
import { isPureWriterBrowseCommand } from "../../main";
import { disposeWppPresentationListeners, renderWppPresentationCanvas, type WppSlideData } from "../WppPresentationCanvas";
import { enterWriterBookReadingMode, exitWriterBookReadingMode } from "../WriterBookReadingModeEngine";
import { jumpToWriterSourceNode, registerWriterSourceNodeJumpHandler } from "../WriterReviewConfigStore";

interface MiniEvent {
  type: string;
  key?: string;
  code?: string;
  button?: number;
  detail?: number;
  clientX?: number;
  clientY?: number;
  isComposing?: boolean;
  target?: unknown;
  source?: unknown;
  data?: unknown;
  defaultPrevented: boolean;
  propagationStopped: boolean;
  preventDefault: () => void;
  stopPropagation: () => void;
}

function makeMiniEvent(type: string, extra: Partial<MiniEvent> = {}): MiniEvent {
  const ev: MiniEvent = {
    type,
    defaultPrevented: false,
    propagationStopped: false,
    preventDefault: () => { ev.defaultPrevented = true; },
    stopPropagation: () => { ev.propagationStopped = true; },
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
    for (const item of names) if (item) set.add(item);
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
    const next = force !== undefined ? force : !this.contains(name);
    if (next) this.add(name);
    else this.remove(name);
    return next;
  }
}

function readElementAttr(el: MiniElement, attrName: string): string | null {
  const direct = el.getAttribute(attrName);
  if (direct !== null) return direct;
  if (attrName.startsWith("data-")) {
    const camel = attrName.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
    if (camel in el.dataset) return el.dataset[camel] ?? null;
  }
  return null;
}

function matchesCompoundSelector(el: MiniElement, compound: string): boolean {
  let rest = compound.replace(/:not\([^)]+\)/g, "");
  const attrRegex = /\[([^\]=]+)(?:=['"]?([^'"\]]*)['"]?)?\]/g;
  let match = attrRegex.exec(rest);
  while (match) {
    const actual = readElementAttr(el, match[1]!.trim());
    if (actual === null) return false;
    if (match[2] !== undefined && actual !== match[2]) return false;
    match = attrRegex.exec(rest);
  }
  rest = rest.replace(attrRegex, "");
  const idHit = rest.match(/#([A-Za-z0-9_-]+)/);
  if (idHit && el.id !== idHit[1]) return false;
  rest = rest.replace(/#[A-Za-z0-9_-]+/g, "");
  for (const clsHit of rest.matchAll(/\.([A-Za-z0-9_-]+)/g)) {
    if (!el.classList.contains(clsHit[1]!)) return false;
  }
  rest = rest.replace(/\.[A-Za-z0-9_-]+/g, "").trim();
  return !rest || rest === "*" || el.tagName.toLowerCase() === rest.toLowerCase();
}

function matchesSelector(el: MiniElement, rawSelector: string): boolean {
  const clean = rawSelector.trim();
  if (!clean) return false;
  if (clean.includes(",")) return clean.split(",").some((part) => matchesSelector(el, part));
  const parts = clean.split(/\s+/);
  if (!matchesCompoundSelector(el, parts[parts.length - 1]!)) return false;
  let cursor = el.parentNode;
  for (let i = parts.length - 2; i >= 0; i -= 1) {
    while (cursor && !matchesCompoundSelector(cursor, parts[i]!)) cursor = cursor.parentNode;
    if (!cursor) return false;
    cursor = cursor.parentNode;
  }
  return true;
}

class MiniStyle {
  cssText = "";
  display = "";
  [propName: string]: unknown;

  setProperty(propKey: string, propVal: string): void {
    this[propKey] = propVal;
  }

  removeProperty(propKey: string): void {
    delete this[propKey];
  }
}

class MiniElement {
  tagName: string;
  id = "";
  className = "";
  type = "";
  value = "";
  width = 800;
  height = 600;
  rowSpan = 1;
  colSpan = 1;
  contentEditable = "false";
  textContent = "";
  innerHTML = "";
  readonly style = new MiniStyle();
  readonly dataset: Record<string, string> = {};
  readonly classList = new MiniClassList(this);
  parentNode: MiniElement | null = null;
  readonly children: MiniElement[] = [];
  contentWindow: Record<string, unknown> = { postMessage: vi.fn() };
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, Set<(ev: MiniEvent) => void>>();

  constructor(tag: string, private readonly ownerDoc: MiniDocument) {
    this.tagName = tag.toUpperCase();
  }

  get parentElement(): MiniElement | null {
    return this.parentNode;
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
    if (name.startsWith("data-")) {
      const camel = name.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      delete this.dataset[camel];
    }
  }

  hasAttribute(name: string): boolean {
    return this.attrs.has(name);
  }

  appendChild<TChild extends MiniElement>(child: TChild): TChild {
    if (!(child instanceof MiniElement)) return child;
    child.remove();
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  append(...nodes: Array<MiniElement | { textContent?: string }>): void {
    for (const node of nodes) {
      if (node instanceof MiniElement) this.appendChild(node);
      else if (node?.textContent) this.textContent += node.textContent;
    }
  }

  replaceChildren(...nodes: MiniElement[]): void {
    for (const old of [...this.children]) old.remove();
    this.append(...nodes);
  }

  remove(): void {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx >= 0) this.parentNode.children.splice(idx, 1);
    this.parentNode = null;
  }

  addEventListener(evType: string, fn: (ev: MiniEvent) => void): void {
    const set = this.listeners.get(evType) ?? new Set<(ev: MiniEvent) => void>();
    set.add(fn);
    this.listeners.set(evType, set);
  }

  removeEventListener(evType: string, fn: (ev: MiniEvent) => void): void {
    this.listeners.get(evType)?.delete(fn);
  }

  dispatchEvent(ev: MiniEvent): boolean {
    if (!ev.target) ev.target = this;
    for (const fn of [...(this.listeners.get(ev.type) ?? [])]) fn(ev);
    if (!ev.propagationStopped && this.parentNode) this.parentNode.dispatchEvent(ev);
    else if (!ev.propagationStopped && this === this.ownerDoc.body) this.ownerDoc.ownerWin?.dispatchEvent(ev);
    return !ev.defaultPrevented;
  }

  click(): void {
    this.dispatchEvent(makeMiniEvent("click", { target: this }));
  }

  focus(): void {
    this.ownerDoc.activeElement = this;
  }

  select(): void {}

  setSelectionRange(): void {}

  getBoundingClientRect(): { left: number; top: number; width: number; height: number } {
    return { left: 0, top: 0, width: 200, height: 100 };
  }

  getContext(): Record<string, unknown> {
    return {
      clearRect: () => undefined, save: () => undefined, restore: () => undefined,
      beginPath: () => undefined, moveTo: () => undefined, lineTo: () => undefined,
      stroke: () => undefined, fillRect: () => undefined, strokeRect: () => undefined,
      fillText: () => undefined, drawImage: () => undefined
    };
  }

  closest(selector: string): MiniElement | null {
    let cur: MiniElement | null = this;
    while (cur) {
      if (matchesSelector(cur, selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  matches(selector: string): boolean {
    return matchesSelector(this, selector);
  }

  contains(other: MiniElement | null): boolean {
    let cur = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  querySelector<TEl = MiniElement>(selector: string): TEl | null {
    return (this.querySelectorAll(selector)[0] ?? null) as TEl | null;
  }

  querySelectorAll<TEl = MiniElement>(selector: string): TEl[] {
    const out: MiniElement[] = [];
    const walk = (node: MiniElement): void => {
      for (const child of node.children) {
        if (matchesSelector(child, selector)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out as unknown as TEl[];
  }
}

class MiniDocument {
  readonly documentElement: MiniElement;
  readonly head: MiniElement;
  readonly body: MiniElement;
  activeElement: MiniElement | null = null;
  title = "";
  ownerWin: MiniWindow | null = null;
  private readonly docListeners = new Map<string, Set<(ev: MiniEvent) => void>>();

  constructor() {
    this.documentElement = new MiniElement("html", this);
    this.head = new MiniElement("head", this);
    this.body = new MiniElement("body", this);
    this.documentElement.append(this.head, this.body);
  }

  createElement(tag: string): MiniElement {
    return new MiniElement(tag, this);
  }

  createElementNS(_ns: string, tag: string): MiniElement {
    return new MiniElement(tag, this);
  }

  createTextNode(txt: string): { textContent: string } {
    return { textContent: txt };
  }

  getElementById(targetId: string): MiniElement | null {
    return this.documentElement.querySelector(`#${targetId}`);
  }

  querySelector<TEl = MiniElement>(selector: string): TEl | null {
    return this.documentElement.querySelector<TEl>(selector);
  }

  querySelectorAll<TEl = MiniElement>(selector: string): TEl[] {
    return this.documentElement.querySelectorAll<TEl>(selector);
  }

  addEventListener(evType: string, fn: (ev: MiniEvent) => void): void {
    const set = this.docListeners.get(evType) ?? new Set<(ev: MiniEvent) => void>();
    set.add(fn);
    this.docListeners.set(evType, set);
  }

  removeEventListener(evType: string, fn: (ev: MiniEvent) => void): void {
    this.docListeners.get(evType)?.delete(fn);
  }
}

class MiniWindow {
  readonly location = { protocol: "http:", host: "localhost:8080", origin: "http://localhost:8080", search: "" };
  readonly localStorage = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };
  private readonly winListeners = new Map<string, Set<(ev: MiniEvent) => void>>();

  constructor(public readonly document: MiniDocument) {
    document.ownerWin = this;
  }

  addEventListener(evType: string, fn: (ev: MiniEvent) => void): void {
    const set = this.winListeners.get(evType) ?? new Set<(ev: MiniEvent) => void>();
    set.add(fn);
    this.winListeners.set(evType, set);
  }

  removeEventListener(evType: string, fn: (ev: MiniEvent) => void): void {
    this.winListeners.get(evType)?.delete(fn);
  }

  dispatchEvent(ev: MiniEvent): boolean {
    for (const fn of [...(this.winListeners.get(ev.type) ?? [])]) fn(ev);
    return !ev.defaultPrevented;
  }

  countListeners(evType: string): number {
    return this.winListeners.get(evType)?.size ?? 0;
  }

  setTimeout = globalThis.setTimeout.bind(globalThis);
  clearTimeout = globalThis.clearTimeout.bind(globalThis);
  setInterval = globalThis.setInterval.bind(globalThis);
  clearInterval = globalThis.clearInterval.bind(globalThis);
  requestAnimationFrame = (cb: () => void): number => { cb(); return 1; };
  getSelection = (): null => null;
}

class FakeCollabWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: FakeCollabWebSocket[] = [];

  readyState = FakeCollabWebSocket.CONNECTING;
  readonly sentFrames: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(public readonly url: string) {
    FakeCollabWebSocket.instances.push(this);
  }

  send(payload: string): void {
    this.sentFrames.push(payload);
  }

  close(code = 1000): void {
    if (this.readyState === FakeCollabWebSocket.CLOSED) return;
    this.readyState = FakeCollabWebSocket.CLOSED;
    this.onclose?.({ code });
  }

  simulateServerOpen(): void {
    this.readyState = FakeCollabWebSocket.OPEN;
    this.onopen?.();
  }

  simulateServerJson(frame: Record<string, unknown>): void {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }
}

function buildTestPermissions(overrides?: Partial<EditorPermissions>): EditorPermissions {
  return {
    edit: false, download: true, print: true, copy: true,
    review: false, comment: false, fillForms: false,
    modifyFilter: false, modifyContentControl: false, protect: false,
    ...overrides
  };
}

function buildTestFileEntry(): FileEntry {
  return {
    id: "file-r7-1", folderId: "fld-1", rootFolderType: "my_root", ownerId: "usr-1",
    title: "Quarterly_Plan.docx", ext: ".docx",
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    componentKind: "writer", currentVersion: 2, versionGroup: 1,
    sizeBytes: 128, blobSha256: "abc", isFavorite: false, isTemplate: false,
    effectiveRole: "editing",
    capabilities: {
      canRead: true, canDownload: true, canCreateContent: true, canEditExisting: true,
      canFillForms: true, canReview: true, canComment: true, canCustomFilter: true,
      canDeleteContent: true, canManageAcl: true, canManageRoom: true
    },
    createdAt: "2026-11-24T00:00:00Z", updatedAt: "2026-11-24T00:00:00Z"
  };
}

function buildLockedEditorOpenConfig(): EditorOpenConfig {
  return {
    fileId: "file-r7-1", title: "Quarterly_Plan.docx", componentKind: "writer",
    currentVersion: 2, versionGroup: 1, docKey: "doc-key-r7",
    mode: "view", isQuotaDegradedReadOnly: false,
    isLocked: true, isLockedByOther: true, isCustomFilterMode: false,
    permissions: buildTestPermissions({ edit: false })
  };
}

function createFakeApiAndBridge(toasts: string[]): { api: DocSpaceApiClient; bridge: EditorHostKernelBridge } {
  const api = {
    getAccessToken: () => "tok-valid-r7",
    getExternalLinkCredentials: () => ({ linkToken: "", linkPasswordToken: "" }),
    downloadFileBytesForEditor: async () => new Uint8Array([1, 2, 3, 4]),
    toggleFileLock: vi.fn(async () => undefined),
    restoreFileVersion: vi.fn(async () => ({ ...buildTestFileEntry(), currentVersion: 3, versionGroup: 2 })),
    openEditorSession: vi.fn(async () => ({
      ...buildLockedEditorOpenConfig(),
      mode: "edit" as const,
      isLocked: false,
      isLockedByOther: false,
      currentVersion: 3,
      versionGroup: 2,
      permissions: buildTestPermissions({ edit: true, protect: true })
    })),
    request: vi.fn(async () => [])
  } as unknown as DocSpaceApiClient;

  const bridge: EditorHostKernelBridge = {
    openFileBytesInKernel: vi.fn(async () => undefined),
    reloadFileBytesInPlace: vi.fn(async () => undefined),
    exportActiveDocumentBase64: vi.fn(async () => "AQIDBA=="),
    applyRemoteDeltaToKernel: vi.fn(),
    closeBoundHostTab: vi.fn(),
    showToast: (msg: string) => { toasts.push(msg); }
  };
  return { api, bridge };
}

function mountSlotAndWriterArticle(doc: MiniDocument): { inlineSlot: MiniElement; writerPage: MiniElement } {
  const inlineSlot = doc.createElement("div");
  inlineSlot.id = "ds-inline-collab-slot";
  const writerPage = doc.createElement("article");
  writerPage.id = "wo-writer-active-page";
  writerPage.setAttribute("contenteditable", "true");
  doc.body.append(inlineSlot, writerPage);
  return { inlineSlot, writerPage };
}

function assertPluginCleanupAndWriterJump(
  doc: MiniDocument,
  session: DocSpaceEditorSessionController,
  writerPage: MiniElement
): void {
  openEditorPluginSandboxModal(
    {
      id: "plg-ocr", pluginKey: "ocr-helper", name: "OCR Helper", description: "OCR plugin",
      version: "1.0.0", entryUrl: "https://example.com/plugin", mountPoint: "editor", isEnabled: true
    },
    "file-r7-1",
    "Quarterly_Plan.docx"
  );
  expect(doc.querySelector('[data-plugin-id="plg-ocr"]')).not.toBeNull();
  session.dispose();
  expect(doc.querySelector('[data-plugin-id="plg-ocr"]')).toBeNull();

  const jumpedNodes: HTMLElement[] = [];
  registerWriterSourceNodeJumpHandler((targetNode) => {
    jumpedNodes.push(targetNode);
    return true;
  });
  jumpToWriterSourceNode(writerPage as unknown as HTMLElement);
  expect(jumpedNodes).toEqual([writerPage]);
  expect(isPureWriterBrowseCommand("prevComment")).toBe(true);
  expect(isPureWriterBrowseCommand("nextComment")).toBe(true);
  expect(isPureWriterBrowseCommand("ReviewPane")).toBe(true);
  expect(isPureWriterBrowseCommand("ShowComments")).toBe(true);
}

describe("Round 7 Collaboration Resilience, Custom Filter Isolation, Modal Contrast & Engine Leak Prevention", () => {
  let miniDoc: MiniDocument;
  let miniWin: MiniWindow;
  const savedGlobals: Record<string, unknown> = {};

  beforeEach(() => {
    savedGlobals.document = globalThis.document;
    savedGlobals.window = globalThis.window;
    savedGlobals.HTMLElement = globalThis.HTMLElement;
    savedGlobals.WebSocket = globalThis.WebSocket;
    miniDoc = new MiniDocument();
    miniWin = new MiniWindow(miniDoc);
    (globalThis as unknown as Record<string, unknown>).document = miniDoc;
    (globalThis as unknown as Record<string, unknown>).window = miniWin;
    (globalThis as unknown as Record<string, unknown>).HTMLElement = MiniElement;
    (globalThis as unknown as Record<string, unknown>).WebSocket = FakeCollabWebSocket;
    FakeCollabWebSocket.instances = [];
  });

  afterEach(() => {
    exitWriterBookReadingMode();
    disposePdfReaderCanvasListeners();
    disposeWppPresentationListeners();
    registerWriterSourceNodeJumpHandler(null);
    vi.useRealTimers();
    vi.restoreAllMocks();
    (globalThis as unknown as Record<string, unknown>).document = savedGlobals.document;
    (globalThis as unknown as Record<string, unknown>).window = savedGlobals.window;
    (globalThis as unknown as Record<string, unknown>).HTMLElement = savedGlobals.HTMLElement;
    (globalThis as unknown as Record<string, unknown>).WebSocket = savedGlobals.WebSocket;
  });

  it("renders high-contrast dark theme AsyncModalDialog without --ds-canvas, stops Esc propagation, and cancels on Enter when Cancel button is focused", async () => {
    miniDoc.documentElement.dataset.theme = "dark";
    const promptPromise = promptAsyncModal("Please enter new title", "InitialName", "Rename");
    const modalRoot = miniDoc.getElementById("wo-async-modal-backdrop");
    expect(modalRoot).not.toBeNull();
    const inputEl = modalRoot?.querySelector('[data-async-modal-input="1"]');
    const confirmBtn = modalRoot?.querySelector('[data-async-modal-action="confirm"]');
    expect(inputEl).not.toBeNull();
    expect(inputEl?.style.cssText).not.toContain("--ds-canvas");
    expect(inputEl?.style.cssText).toContain("#0f172a");
    expect(inputEl?.style.cssText).toContain("#f8fafc");
    expect(confirmBtn?.style.cssText).toContain("#2563eb");
    expect(confirmBtn?.style.cssText).toContain("#ffffff");

    const escEvent = makeMiniEvent("keydown", { key: "Escape", isComposing: false });
    miniWin.dispatchEvent(escEvent);
    expect(escEvent.propagationStopped).toBe(true);
    expect(await promptPromise).toBeNull();

    const confirmPromise = confirmAsyncModal("Delete selected item?", "Confirm");
    const secondRoot = miniDoc.getElementById("wo-async-modal-backdrop");
    const cancelBtn = secondRoot?.querySelector('[data-async-modal-action="cancel"]');
    expect(cancelBtn).not.toBeNull();
    cancelBtn?.focus();
    const enterOnCancel = makeMiniEvent("keydown", { key: "Enter", isComposing: false, target: cancelBtn });
    miniWin.dispatchEvent(enterOnCancel);
    expect(enterOnCancel.propagationStopped).toBe(true);
    expect(await confirmPromise).toBe(false);
  });

  it("does not leak global window mouseup or keydown listeners across PdfReaderCanvas, WppPresentationCanvas, and WriterBookReadingModeEngine", () => {
    const host = miniDoc.createElement("div");
    miniDoc.body.appendChild(host);

    for (let i = 0; i < 4; i += 1) {
      host.replaceChildren(renderPdfReaderCanvas(100, undefined) as unknown as MiniElement);
    }
    expect(miniWin.countListeners("mouseup")).toBe(0);

    const slides: WppSlideData[] = [
      { slideId: "s1", headline: "Title", subtitle: "Sub", bullets: ["Item"], speakerNotes: "", isInkMode: true }
    ];
    for (let i = 0; i < 4; i += 1) {
      host.replaceChildren(renderWppPresentationCanvas(slides, 0, () => undefined) as unknown as MiniElement);
    }
    expect(miniWin.countListeners("mouseup")).toBe(0);

    const writerContainer = miniDoc.createElement("div");
    miniDoc.body.appendChild(writerContainer);
    const keydownBefore = miniWin.countListeners("keydown");
    enterWriterBookReadingMode(writerContainer as unknown as HTMLElement);
    expect(miniWin.countListeners("keydown")).toBe(keydownBefore + 1);
    exitWriterBookReadingMode();
    expect(miniWin.countListeners("keydown")).toBe(keydownBefore);
  });

  it("auto-enables column filter buttons for custom_filter_only role, blocks cell edits, and strips session-local filters on save/collab", () => {
    const guard = new EditorPolicyGuard(
      buildTestPermissions({ edit: false, modifyFilter: false }),
      true,
      () => undefined,
      { isCustomFilterMode: true }
    );
    const woRoot = miniDoc.createElement("div");
    woRoot.id = "wo-app-root";
    const wsMain = miniDoc.createElement("main");
    wsMain.className = "wo-workspace-main";
    woRoot.appendChild(wsMain);
    miniDoc.body.appendChild(woRoot);
    guard.mount();

    expect(guard.getRoleMode()).toBe("custom_filter_only");
    expect(guard.checkCommandAllowed("et", "AutoFilter", false).allowed).toBe(true);
    expect(guard.checkCommandAllowed("et", "ClearFilter", false).allowed).toBe(true);
    expect(guard.checkCommandAllowed("et", "Bold", false).allowed).toBe(false);

    const etState = createInitialEtState();
    etState.sheets[0].isAutoFilterEnabled = undefined;
    const updatedSpy = vi.fn();
    const canvas = renderEtSpreadsheetCanvas(etState, () => undefined, updatedSpy) as unknown as MiniElement;
    wsMain.appendChild(canvas);

    expect(etState.sheets[0].isAutoFilterEnabled).toBe(true);
    expect(canvas.querySelectorAll(".et-autofilter-btn").length).toBeGreaterThan(0);

    const cellA2 = canvas.querySelector('td[data-coord="A2"]');
    const originalA2 = etState.sheets[0].cells.A2;
    cellA2?.dispatchEvent(makeMiniEvent("dblclick", { target: cellA2 }));
    expect(canvas.querySelector(".et-inline-cell-editor")).toBeNull();
    expect(etState.sheets[0].cells.A2).toBe(originalA2);
    expect(updatedSpy).not.toHaveBeenCalled();

    etState.sheets[0].filterHiddenRows = { 2: true };
    etState.sheets[0].autoFilterHiddenByCol = { 0: ["East"] };
    etState.sheets[0].cells.B2 = "99999";
    const stripped = stripSessionLocalFiltersFromEtSheets(etState.sheets, true, {
      [etState.sheets[0].sheetName]: { isAutoFilterEnabled: false }
    });
    expect(stripped[0].cells.B2).toBe("99999");
    expect(stripped[0].filterHiddenRows).toBeUndefined();
    expect(stripped[0].autoFilterHiddenByCol).toBeUndefined();
    guard.dispose();
  });

  it("restores editability on collab:upgrade, stops infinite reconnects on fatal collab:error, cleans up plugin modals on dispose, and jumps via typo page handler", async () => {
    vi.useFakeTimers();
    const { inlineSlot, writerPage } = mountSlotAndWriterArticle(miniDoc);
    const toasts: string[] = [];
    const { api, bridge } = createFakeApiAndBridge(toasts);
    const openCfg = buildLockedEditorOpenConfig();
    const session = new DocSpaceEditorSessionController(buildTestFileEntry(), openCfg, api, bridge);
    await session.start();

    expect(miniDoc.body.getAttribute("data-ds-editor-readonly")).toBe("true");
    const ws = FakeCollabWebSocket.instances[0];
    ws.simulateServerOpen();
    expect(inlineSlot.querySelector(".ds-collab-conn-dot.is-online")).not.toBeNull();

    ws.simulateServerJson({ type: "collab:upgrade", currentVersion: 3 });
    expect(openCfg.mode).toBe("edit");
    expect(openCfg.isLockedByOther).toBe(false);
    expect(miniDoc.body.hasAttribute("data-ds-editor-readonly")).toBe(false);

    ws.simulateServerJson({ type: "collab:downgrade", reason: "locked" });
    expect(miniDoc.body.getAttribute("data-ds-editor-readonly")).toBe("true");

    const toastCountBeforeFatal = toasts.length;
    ws.simulateServerJson({ type: "collab:error", reason: "403 Forbidden: permission denied" });
    ws.close(1006);
    vi.advanceTimersByTime(60000);
    expect(FakeCollabWebSocket.instances).toHaveLength(1);
    expect(toasts.length - toastCountBeforeFatal).toBe(1);
    expect(inlineSlot.querySelector(".ds-collab-conn-dot.is-offline")).not.toBeNull();

    assertPluginCleanupAndWriterJump(miniDoc, session, writerPage);
  });

  it("renders Restore This Version button in historical preview header and reconnects into editable mode on click", async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      arrayBuffer: async () => new Uint8Array([9, 8, 7, 6]).buffer
    })) as unknown as typeof fetch;

    try {
      const { inlineSlot } = mountSlotAndWriterArticle(miniDoc);
      const toasts: string[] = [];
      const { api, bridge } = createFakeApiAndBridge(toasts);
      const previewSession = new DocSpaceEditorSessionController(
        buildTestFileEntry(),
        { ...buildLockedEditorOpenConfig(), isLocked: false, isLockedByOther: false },
        api,
        bridge,
        { previewVersionNumber: 1, canEditFile: true }
      );
      await previewSession.start();
      expect(previewSession.isHistoricalPreview).toBe(true);
      const restoreBtn = inlineSlot.querySelector('[data-action="restore-preview-version"]');
      expect(restoreBtn).not.toBeNull();
      restoreBtn?.click();
      await new Promise((resolve) => setTimeout(resolve, 25));
      expect(previewSession.isHistoricalPreview).toBe(false);
      expect(miniDoc.body.hasAttribute("data-ds-editor-readonly")).toBe(false);
      expect(FakeCollabWebSocket.instances.length).toBeGreaterThanOrEqual(1);
      previewSession.dispose();
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
