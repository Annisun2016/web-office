import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  bindDocSpaceHostEditorBridge,
  closeActiveDocSpaceEditorSession,
  getActiveEditorGranularRole,
  launchDocSpaceEditorSession,
  triggerActiveDocSpaceSave,
  type MainShellEditorHooks
} from "../../docspace/editorMainWiring";
import { DocSpaceEditorSessionController, type EditorHostKernelBridge } from "../../docspace/editorHostBridge";
import {
  openEditorSharingModal,
  openEditorVersionHistoryModal,
  openFormSubmissionsModal,
  openVdrRoleWorkflowModal
} from "../../docspace/editorDialogsAndForms";
import type { DocSpaceApiClient } from "../../docspace/apiClient";
import type { EditorOpenConfig, EditorPermissions, FileEntry } from "../../docspace/types";
import type { PerTabDocumentRecord } from "../DocumentPersistence";
import { createInitialEtState, decodeCsvBytesToEtSheet, encodeEtSheetToCsvBytes } from "../EtSpreadsheetCanvas";
import type { WoComponentKind } from "../../types/woBundle";

interface MiniDomEvent {
  type: string;
  key?: string;
  target?: unknown;
  defaultPrevented: boolean;
  propagationStopped: boolean;
  preventDefault: () => void;
  stopPropagation: () => void;
}

function makeMiniDomEvent(type: string, extra: Partial<MiniDomEvent> = {}): MiniDomEvent {
  const ev: MiniDomEvent = {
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
  constructor(private readonly owner: MiniDomElement) {}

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
}

function readElemAttr(el: MiniDomElement, attrName: string): string | null {
  const direct = el.getAttribute(attrName);
  if (direct !== null) return direct;
  if (attrName.startsWith("data-")) {
    const camel = attrName.slice(5).replace(/-([a-z])/g, (_all, ch: string) => ch.toUpperCase());
    if (camel in el.dataset) return el.dataset[camel] ?? null;
  }
  return null;
}

function matchesCompound(el: MiniDomElement, compound: string): boolean {
  let rest = compound.replace(/:not\([^)]+\)/g, "");
  const attrRegex = /\[([^\]=]+)(?:=['"]?([^'"\]]*)['"]?)?\]/g;
  let match = attrRegex.exec(rest);
  while (match) {
    const actual = readElemAttr(el, match[1]!.trim());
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

function matchesMiniSelector(el: MiniDomElement, rawSelector: string): boolean {
  const clean = rawSelector.trim();
  if (!clean) return false;
  if (clean.includes(",")) return clean.split(",").some((part) => matchesMiniSelector(el, part));
  const parts = clean.split(/\s+/);
  if (!matchesCompound(el, parts[parts.length - 1]!)) return false;
  let cursor = el.parentNode;
  for (let i = parts.length - 2; i >= 0; i -= 1) {
    while (cursor && !matchesCompound(cursor, parts[i]!)) cursor = cursor.parentNode;
    if (!cursor) return false;
    cursor = cursor.parentNode;
  }
  return true;
}

class MiniDomElement {
  tagName: string;
  id = "";
  className = "";
  type = "";
  value = "";
  private ownText = "";
  private rawHtml = "";
  readonly style: Record<string, string> & { cssText: string } = { cssText: "" };
  readonly dataset: Record<string, string> = {};
  readonly classList = new MiniClassList(this);
  parentNode: MiniDomElement | null = null;
  readonly children: MiniDomElement[] = [];
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, Set<(ev: MiniDomEvent) => void>>();

  constructor(tag: string, private readonly ownerDoc: MiniDomDocument) {
    this.tagName = tag.toUpperCase();
  }

  get textContent(): string {
    if (this.children.length === 0) return this.ownText;
    return this.ownText + this.children.map((ch) => ch.textContent).join("");
  }

  set textContent(val: string) {
    this.children.splice(0, this.children.length);
    this.ownText = String(val);
  }

  get innerHTML(): string {
    return this.rawHtml;
  }

  set innerHTML(val: string) {
    this.rawHtml = String(val);
    if (val === "") {
      this.children.splice(0, this.children.length);
      this.ownText = "";
    }
  }

  get parentElement(): MiniDomElement | null {
    return this.parentNode;
  }

  setAttribute(name: string, val: string): void {
    this.attrs.set(name, String(val));
    if (name === "id") this.id = String(val);
    if (name === "class") this.className = String(val);
    if (name.startsWith("data-")) {
      const camel = name.slice(5).replace(/-([a-z])/g, (_all, ch: string) => ch.toUpperCase());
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
      const camel = name.slice(5).replace(/-([a-z])/g, (_all, ch: string) => ch.toUpperCase());
      delete this.dataset[camel];
    }
  }

  hasAttribute(name: string): boolean {
    return this.attrs.has(name);
  }

  appendChild<TChild extends MiniDomElement>(child: TChild): TChild {
    if (!(child instanceof MiniDomElement)) return child;
    child.remove();
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  append(...nodes: Array<MiniDomElement | { textContent?: string }>): void {
    for (const node of nodes) {
      if (node instanceof MiniDomElement) this.appendChild(node);
      else if (node?.textContent) this.ownText += node.textContent;
    }
  }

  replaceChildren(...nodes: MiniDomElement[]): void {
    for (const existing of [...this.children]) existing.remove();
    this.ownText = "";
    this.append(...nodes);
  }

  remove(): void {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx >= 0) this.parentNode.children.splice(idx, 1);
    this.parentNode = null;
  }

  addEventListener(evType: string, fn: (ev: MiniDomEvent) => void): void {
    const set = this.listeners.get(evType) ?? new Set<(ev: MiniDomEvent) => void>();
    set.add(fn);
    this.listeners.set(evType, set);
  }

  removeEventListener(evType: string, fn: (ev: MiniDomEvent) => void): void {
    this.listeners.get(evType)?.delete(fn);
  }

  dispatchEvent(ev: MiniDomEvent): boolean {
    if (!ev.target) ev.target = this;
    for (const fn of [...(this.listeners.get(ev.type) ?? [])]) fn(ev);
    if (!ev.propagationStopped && this.parentNode) this.parentNode.dispatchEvent(ev);
    else if (!ev.propagationStopped && this === this.ownerDoc.body) this.ownerDoc.ownerWin?.dispatchEvent(ev);
    return !ev.defaultPrevented;
  }

  click(): void {
    this.dispatchEvent(makeMiniDomEvent("click", { target: this }));
  }

  closest(selector: string): MiniDomElement | null {
    let cur: MiniDomElement | null = this;
    while (cur) {
      if (matchesMiniSelector(cur, selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  matches(selector: string): boolean {
    return matchesMiniSelector(this, selector);
  }

  contains(other: MiniDomElement | null): boolean {
    let cur = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  querySelector<TEl = MiniDomElement>(selector: string): TEl | null {
    return (this.querySelectorAll(selector)[0] ?? null) as TEl | null;
  }

  querySelectorAll<TEl = MiniDomElement>(selector: string): TEl[] {
    const out: MiniDomElement[] = [];
    const walk = (node: MiniDomElement): void => {
      for (const child of node.children) {
        if (matchesMiniSelector(child, selector)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out as unknown as TEl[];
  }
}

class MiniDomDocument {
  readonly documentElement: MiniDomElement;
  readonly head: MiniDomElement;
  readonly body: MiniDomElement;
  activeElement: MiniDomElement | null = null;
  title = "";
  ownerWin: MiniDomWindow | null = null;
  private readonly docListeners = new Map<string, Set<(ev: MiniDomEvent) => void>>();

  constructor() {
    this.documentElement = new MiniDomElement("html", this);
    this.head = new MiniDomElement("head", this);
    this.body = new MiniDomElement("body", this);
    this.documentElement.append(this.head, this.body);
  }

  createElement(tag: string): MiniDomElement {
    return new MiniDomElement(tag, this);
  }

  createElementNS(_ns: string, tag: string): MiniDomElement {
    return new MiniDomElement(tag, this);
  }

  createTextNode(txt: string): { textContent: string } {
    return { textContent: txt };
  }

  getElementById(targetId: string): MiniDomElement | null {
    return this.documentElement.querySelector(`#${targetId}`);
  }

  querySelector<TEl = MiniDomElement>(selector: string): TEl | null {
    return this.documentElement.querySelector<TEl>(selector);
  }

  querySelectorAll<TEl = MiniDomElement>(selector: string): TEl[] {
    return this.documentElement.querySelectorAll<TEl>(selector);
  }

  addEventListener(evType: string, fn: (ev: MiniDomEvent) => void): void {
    const set = this.docListeners.get(evType) ?? new Set<(ev: MiniDomEvent) => void>();
    set.add(fn);
    this.docListeners.set(evType, set);
  }

  removeEventListener(evType: string, fn: (ev: MiniDomEvent) => void): void {
    this.docListeners.get(evType)?.delete(fn);
  }
}

class MiniDomWindow {
  readonly location = { protocol: "http:", host: "localhost:8080", origin: "http://localhost:8080", search: "" };
  readonly localStorage = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };
  private readonly winListeners = new Map<string, Set<(ev: MiniDomEvent) => void>>();

  constructor(public readonly document: MiniDomDocument) {
    document.ownerWin = this;
  }

  addEventListener(evType: string, fn: (ev: MiniDomEvent) => void): void {
    const set = this.winListeners.get(evType) ?? new Set<(ev: MiniDomEvent) => void>();
    set.add(fn);
    this.winListeners.set(evType, set);
  }

  removeEventListener(evType: string, fn: (ev: MiniDomEvent) => void): void {
    this.winListeners.get(evType)?.delete(fn);
  }

  dispatchEvent(ev: MiniDomEvent): boolean {
    for (const fn of [...(this.winListeners.get(ev.type) ?? [])]) fn(ev);
    return !ev.defaultPrevented;
  }

  setTimeout = globalThis.setTimeout.bind(globalThis);
  clearTimeout = globalThis.clearTimeout.bind(globalThis);
  setInterval = globalThis.setInterval.bind(globalThis);
  clearInterval = globalThis.clearInterval.bind(globalThis);
  getSelection = (): null => null;
}

class FakeR8CollabWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: FakeR8CollabWebSocket[] = [];

  readyState = FakeR8CollabWebSocket.CONNECTING;
  readonly sentFrames: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(public readonly url: string) {
    FakeR8CollabWebSocket.instances.push(this);
  }

  send(payload: string): void {
    this.sentFrames.push(payload);
  }

  close(code = 1000): void {
    if (this.readyState === FakeR8CollabWebSocket.CLOSED) return;
    this.readyState = FakeR8CollabWebSocket.CLOSED;
    this.onclose?.({ code });
  }

  simulateOpen(): void {
    this.readyState = FakeR8CollabWebSocket.OPEN;
    this.onopen?.();
  }

  simulateJson(frame: Record<string, unknown>): void {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }
}

function makePerms(overrides?: Partial<EditorPermissions>): EditorPermissions {
  return {
    edit: false, download: true, print: true, copy: true,
    review: false, comment: false, fillForms: false,
    modifyFilter: false, modifyContentControl: false, protect: false,
    ...overrides
  };
}

function makeFileEntry(overrides?: Partial<FileEntry>): FileEntry {
  return {
    id: "file-r8-1", folderId: "fld-r8", rootFolderType: "my_root", ownerId: "usr-owner",
    title: "Sales_Report.csv", ext: ".csv", mimeType: "text/csv",
    componentKind: "et", currentVersion: 1, versionGroup: 1,
    sizeBytes: 256, blobSha256: "sha-csv", isFavorite: false, isTemplate: false,
    effectiveRole: "editing",
    capabilities: {
      canRead: true, canDownload: true, canCreateContent: true, canEditExisting: true,
      canFillForms: true, canReview: true, canComment: true, canCustomFilter: true,
      canDeleteContent: true, canManageAcl: true, canManageRoom: true
    },
    createdAt: "2026-11-24T00:00:00Z", updatedAt: "2026-11-24T00:00:00Z",
    ...overrides
  };
}

function makeOpenConfig(overrides?: Partial<EditorOpenConfig>): EditorOpenConfig {
  return {
    fileId: "file-r8-1", title: "Sales_Report.csv", componentKind: "et",
    currentVersion: 1, versionGroup: 1, docKey: "dockey-r8-1",
    mode: "edit", isQuotaDegradedReadOnly: false,
    isLocked: false, isLockedByOther: false, isCustomFilterMode: false,
    permissions: makePerms({ edit: true }),
    ...overrides
  };
}

function decodeBase64Bytes(base64Text: string): Uint8Array {
  const binary = atob(base64Text);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function createShellHooksState(): {
  hooks: MainShellEditorHooks;
  tabs: Map<string, { kind: WoComponentKind; record: PerTabDocumentRecord; isActive: boolean }>;
  toasts: string[];
} {
  const tabs = new Map<string, { kind: WoComponentKind; record: PerTabDocumentRecord; isActive: boolean }>();
  const toasts: string[] = [];
  let seq = 1;
  const hooks: MainShellEditorHooks = {
    openComponentTab: (kind) => {
      const tabId = `tab-r8-${seq++}`;
      const record: PerTabDocumentRecord = {
        tabId,
        etState: kind === "et" ? createInitialEtState() : undefined
      };
      tabs.set(tabId, { kind, record, isActive: true });
      return { tabId, record };
    },
    getTabInfoById: (tabId) => tabs.get(tabId) ?? null,
    closeTabSilently: (tabId) => { tabs.delete(tabId); },
    rerenderShell: () => undefined,
    showToast: (msg) => { toasts.push(msg); }
  };
  return { hooks, tabs, toasts };
}

describe("Round 8 CSV Native Fidelity, Collab Privilege Escalation Guard & Editor Modal Shell", () => {
  let miniDoc: MiniDomDocument;
  let miniWin: MiniDomWindow;
  const savedGlobals: Record<string, unknown> = {};

  beforeEach(() => {
    savedGlobals.document = globalThis.document;
    savedGlobals.window = globalThis.window;
    savedGlobals.HTMLElement = globalThis.HTMLElement;
    savedGlobals.WebSocket = globalThis.WebSocket;
    savedGlobals.fetch = globalThis.fetch;
    miniDoc = new MiniDomDocument();
    miniWin = new MiniDomWindow(miniDoc);
    (globalThis as unknown as Record<string, unknown>).document = miniDoc;
    (globalThis as unknown as Record<string, unknown>).window = miniWin;
    (globalThis as unknown as Record<string, unknown>).HTMLElement = MiniDomElement;
    (globalThis as unknown as Record<string, unknown>).WebSocket = FakeR8CollabWebSocket;
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        data: { isInitialized: false, portalTitle: "DocSpace", brandName: "DocSpace", defaultLocale: "zh-CN", tfaMode: "none" }
      }),
      text: async () => "{\"success\":true}",
      arrayBuffer: async () => new ArrayBuffer(0)
    })) as unknown as typeof fetch;
    FakeR8CollabWebSocket.instances = [];
  });

  afterEach(async () => {
    await closeActiveDocSpaceEditorSession(false).catch(() => false);
    await new Promise((resolve) => setTimeout(resolve, 15));
    vi.restoreAllMocks();
    (globalThis as unknown as Record<string, unknown>).document = savedGlobals.document;
    (globalThis as unknown as Record<string, unknown>).window = savedGlobals.window;
    (globalThis as unknown as Record<string, unknown>).HTMLElement = savedGlobals.HTMLElement;
    (globalThis as unknown as Record<string, unknown>).WebSocket = savedGlobals.WebSocket;
    (globalThis as unknown as Record<string, unknown>).fetch = savedGlobals.fetch;
  });

  it("R8-17 & R8-15: parses UTF-8 BOM multi-line RFC 4180 CSV into Sheet[0], preserves edited cells, and saves pure UTF-8 CSV without XLSX ZIP corruption or English comment hardcoding", async () => {
    const csvSample = [
      "\uFEFF部门,负责人,备注说明,销售额",
      '华东大区,"张伟, 总监","包含""双引号""与\n多行备注",125000',
      '华南大区,李娜,"广州, 深圳片区",98000'
    ].join("\r\n");
    const rawCsvBytes = new TextEncoder().encode(csvSample);

    const callbackPayloads: Array<Record<string, unknown>> = [];
    const fakeApi = {
      getAccessToken: () => "tok-r8-csv",
      getExternalLinkCredentials: () => ({ linkToken: "", linkPasswordToken: "" }),
      downloadFileBytesForEditor: vi.fn(async () => rawCsvBytes),
      openEditorSession: vi.fn(async () => makeOpenConfig()),
      request: vi.fn(async (_method: string, path: string, body?: Record<string, unknown>) => {
        if (path.endsWith("/callback") && body) {
          callbackPayloads.push(body);
          return { currentVersion: 2, versionGroup: 1 };
        }
        return [];
      })
    } as unknown as DocSpaceApiClient;

    const { hooks, tabs } = createShellHooksState();
    bindDocSpaceHostEditorBridge(hooks);

    const csvFile = makeFileEntry({ title: "Q4_销售明细.csv", ext: ".csv", componentKind: "et" });
    await launchDocSpaceEditorSession(hooks, csvFile, makeOpenConfig({ title: "Q4_销售明细.csv" }), fakeApi);

    expect(tabs.size).toBe(1);
    const openedTab = [...tabs.values()][0]!;
    const sheets = openedTab.record.etState?.sheets ?? [];
    expect(sheets).toHaveLength(1);
    expect(sheets[0]!.sheetName).toBe("Q4_销售明细");
    expect(sheets[0]!.cells.A1).toBe("部门");
    expect(sheets[0]!.cells.B2).toBe("张伟, 总监");
    expect(sheets[0]!.cells.C2).toBe('包含"双引号"与\n多行备注');
    expect(sheets[0]!.cells.D2).toBe("125000");
    expect(sheets[0]!.cells.C3).toBe("广州, 深圳片区");

    sheets[0]!.cells.D3 = "168800";
    sheets[0]!.cells.C3 = '深圳, "核心"战区';
    await triggerActiveDocSpaceSave(false);

    expect(callbackPayloads).toHaveLength(1);
    const savedComment = String(callbackPayloads[0]!.comment ?? "");
    expect(savedComment).not.toBe("Forcesave");
    expect(savedComment).not.toBe("Session closed");

    const savedBytes = decodeBase64Bytes(String(callbackPayloads[0]!.contentBase64 ?? ""));
    expect(savedBytes[0] === 0x50 && savedBytes[1] === 0x4b).toBe(false);
    const savedCsvText = new TextDecoder("utf-8").decode(savedBytes);
    expect(savedCsvText).toContain("部门,负责人,备注说明,销售额");
    expect(savedCsvText).toContain('"张伟, 总监"');
    expect(savedCsvText).toContain('"包含""双引号""与\n多行备注"');
    expect(savedCsvText).toContain('"深圳, ""核心""战区",168800');

    const roundTripSheet = decodeCsvBytesToEtSheet(encodeEtSheetToCsvBytes(sheets[0]!), "Q4_销售明细.csv");
    expect(roundTripSheet.cells.C2).toBe('包含"双引号"与\n多行备注');
    expect(roundTripSheet.cells.C3).toBe('深圳, "核心"战区');
    expect(roundTripSheet.cells.D3).toBe("168800");
  });

  it("R8-17: preserves thousands of CSV rows (>3000 rows) without 2000-row truncation", () => {
    const lines = ["行号,指标名称,数值"];
    for (let i = 1; i <= 3200; i += 1) {
      lines.push(`${i},"指标_${i}, 分组",${i * 10}`);
    }
    const largeBytes = new TextEncoder().encode(lines.join("\n"));
    const decodedSheet = decodeCsvBytesToEtSheet(largeBytes, "BigData_3200.csv");
    expect(decodedSheet.cells.A3201).toBe("3200");
    expect(decodedSheet.cells.B3201).toBe("指标_3200, 分组");
    expect(decodedSheet.cells.C3201).toBe("32000");

    const reEncoded = encodeEtSheetToCsvBytes(decodedSheet);
    const reParsed = decodeCsvBytesToEtSheet(reEncoded, "BigData_3200.csv");
    expect(reParsed.cells.A3201).toBe("3200");
    expect(reParsed.cells.C3201).toBe("32000");
  });

  it("R8-21: prevents privilege escalation for comment_only and review_only roles on collab:upgrade and reloads newer document version", async () => {
    const writerPage = miniDoc.createElement("article");
    writerPage.id = "wo-writer-active-page";
    const woRoot = miniDoc.createElement("div");
    woRoot.id = "wo-app-root";
    woRoot.appendChild(writerPage);
    miniDoc.body.appendChild(woRoot);

    const reloadedPayloads: Uint8Array[] = [];
    const latestDocBytes = new Uint8Array([10, 20, 30, 40, 50]);
    const commentLiveCfg = makeOpenConfig({
      fileId: "doc-sec-1",
      componentKind: "writer",
      currentVersion: 4,
      versionGroup: 2,
      mode: "edit",
      isLocked: false,
      isLockedByOther: false,
      permissions: makePerms({ edit: false, comment: true })
    });

    const apiForComment = {
      getAccessToken: () => "tok-comment",
      getExternalLinkCredentials: () => ({ linkToken: "", linkPasswordToken: "" }),
      downloadFileBytesForEditor: vi.fn(async () => latestDocBytes),
      openEditorSession: vi.fn(async () => commentLiveCfg),
      request: vi.fn(async () => [])
    } as unknown as DocSpaceApiClient;

    const bridge: EditorHostKernelBridge = {
      openFileBytesInKernel: vi.fn(async () => undefined),
      reloadFileBytesInPlace: vi.fn(async (_file, bytes) => { reloadedPayloads.push(bytes); }),
      exportActiveDocumentBase64: vi.fn(async () => "AA=="),
      applyRemoteDeltaToKernel: vi.fn(),
      closeBoundHostTab: vi.fn(),
      showToast: vi.fn()
    };

    const lockedInitialCfg = makeOpenConfig({
      fileId: "doc-sec-1",
      componentKind: "writer",
      currentVersion: 2,
      versionGroup: 1,
      mode: "view",
      isLocked: true,
      isLockedByOther: true,
      permissions: makePerms({ edit: false, comment: false, review: false })
    });
    const docEntry = makeFileEntry({ id: "doc-sec-1", title: "Contract.docx", ext: ".docx", componentKind: "writer", effectiveRole: "comment" });
    const commentSession = new DocSpaceEditorSessionController(docEntry, lockedInitialCfg, apiForComment, bridge);
    await commentSession.start();
    expect(getActiveEditorGranularRole()).toBe("strict_readonly");

    const ws1 = FakeR8CollabWebSocket.instances[0]!;
    ws1.simulateOpen();
    ws1.simulateJson({ type: "collab:upgrade" });
    expect(lockedInitialCfg.permissions.edit).toBe(false);

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(apiForComment.openEditorSession).toHaveBeenCalledWith("doc-sec-1");
    expect(lockedInitialCfg.permissions.edit).toBe(false);
    expect(lockedInitialCfg.permissions.comment).toBe(true);
    expect(getActiveEditorGranularRole()).toBe("comment_only");
    expect(writerPage.getAttribute("contenteditable")).toBe("false");
    expect(lockedInitialCfg.currentVersion).toBe(4);
    expect(lockedInitialCfg.versionGroup).toBe(2);
    expect(reloadedPayloads).toHaveLength(1);
    expect(reloadedPayloads[0]).toEqual(latestDocBytes);
    commentSession.dispose();

    const reviewLiveCfg = makeOpenConfig({
      fileId: "doc-sec-2",
      componentKind: "writer",
      currentVersion: 3,
      versionGroup: 1,
      mode: "edit",
      isLocked: false,
      isLockedByOther: false,
      permissions: makePerms({ edit: false, review: true, comment: true })
    });
    const apiForReview = {
      ...apiForComment,
      openEditorSession: vi.fn(async () => reviewLiveCfg)
    } as unknown as DocSpaceApiClient;
    const lockedReviewCfg = makeOpenConfig({
      fileId: "doc-sec-2",
      componentKind: "writer",
      currentVersion: 3,
      mode: "view",
      isLocked: true,
      isLockedByOther: true,
      permissions: makePerms({ edit: false })
    });
    const reviewSession = new DocSpaceEditorSessionController(
      makeFileEntry({ id: "doc-sec-2", title: "Audit.docx", ext: ".docx", componentKind: "writer", effectiveRole: "review" }),
      lockedReviewCfg,
      apiForReview,
      bridge
    );
    await reviewSession.start();
    const ws2 = FakeR8CollabWebSocket.instances[1]!;
    ws2.simulateOpen();
    ws2.simulateJson({ type: "collab:upgrade" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(lockedReviewCfg.permissions.edit).toBe(false);
    expect(lockedReviewCfg.permissions.review).toBe(true);
    expect(getActiveEditorGranularRole()).toBe("review_only");
    reviewSession.dispose();
  });

  it("R8-21: deduplicates consecutive collab:drop (downgradeToReadOnly) and collab:downgrade without double save or double toast", async () => {
    const toasts: string[] = [];
    const callbackCalls: unknown[] = [];
    const fakeApi = {
      getAccessToken: () => "tok-dedup",
      getExternalLinkCredentials: () => ({ linkToken: "", linkPasswordToken: "" }),
      downloadFileBytesForEditor: vi.fn(async () => new Uint8Array([1, 2, 3])),
      request: vi.fn(async (_method: string, path: string, body?: unknown) => {
        if (path.endsWith("/callback")) {
          callbackCalls.push(body);
          return { currentVersion: 2, versionGroup: 1 };
        }
        return [];
      })
    } as unknown as DocSpaceApiClient;

    const bridge: EditorHostKernelBridge = {
      openFileBytesInKernel: vi.fn(async () => undefined),
      exportActiveDocumentBase64: vi.fn(async () => "AQID"),
      hasMeaningfulChanges: () => true,
      applyRemoteDeltaToKernel: vi.fn(),
      closeBoundHostTab: vi.fn(),
      showToast: (msg) => { toasts.push(msg); }
    };

    const editableCfg = makeOpenConfig({ fileId: "doc-dedup", componentKind: "writer", mode: "edit", permissions: makePerms({ edit: true }) });
    const session = new DocSpaceEditorSessionController(
      makeFileEntry({ id: "doc-dedup", title: "Plan.docx", ext: ".docx", componentKind: "writer" }),
      editableCfg,
      fakeApi,
      bridge
    );
    await session.start();
    const ws = FakeR8CollabWebSocket.instances[0]!;
    ws.simulateOpen();
    session.markLocalDocumentEdited();

    ws.simulateJson({ type: "collab:drop", downgradeToReadOnly: true, reason: "file locked by admin" });
    ws.simulateJson({ type: "collab:downgrade", reason: "file locked by admin" });
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(toasts).toHaveLength(1);
    expect(callbackCalls).toHaveLength(1);
    expect(editableCfg.mode).toBe("view");
    expect(editableCfg.isLockedByOther).toBe(true);
    session.dispose();
  });

  it("R8-03: renders 560px responsive shell, top-right close button, Escape dismissal, and flat VDR workflow rows without nested .ds-panel-section", async () => {
    const fakeApi = {
      getAccessToken: () => "tok-modal",
      listSubjectGrants: vi.fn(async () => [
        { id: "g1", subjectType: "user", subjectId: "usr-1", displayName: "陈法务", account: "chen", avatarColor: "#164e63", shareRole: "fill_forms", updatedAt: "" }
      ]),
      listExternalLinks: vi.fn(async () => []),
      listFileVersions: vi.fn(async () => []),
      request: vi.fn(async (_method: string, path: string) => {
        if (path === "/api/v1/auth/me") return { id: "usr-1", displayName: "陈法务", username: "chen" };
        if (path.endsWith("/roles")) {
          return [{ roleName: "法务终审专员", userId: "usr-1", roleColor: "2563eb", sequenceNum: 1, state: "YourTurn" }];
        }
        return [];
      })
    } as unknown as DocSpaceApiClient;

    const vdrFile = makeFileEntry({ id: "vdr-doc-1", rootRoomId: "room-vdr", rootRoomType: "virtual_data_room" });

    openEditorSharingModal(fakeApi, vdrFile);
    const shareModal = miniDoc.querySelector(".ds-modal-backdrop .ds-modal");
    expect(shareModal).not.toBeNull();
    expect(shareModal?.style.width).toBe("min(560px, 94vw)");
    expect(shareModal?.getAttribute("role")).toBe("dialog");
    expect(shareModal?.getAttribute("aria-modal")).toBe("true");
    const closeBtn = shareModal?.querySelector(".ds-modal-header .ds-modal-close-btn");
    expect(closeBtn).not.toBeNull();

    const escEvent = makeMiniDomEvent("keydown", { key: "Escape" });
    miniWin.dispatchEvent(escEvent);
    expect(escEvent.propagationStopped).toBe(true);
    expect(miniDoc.querySelector(".ds-modal-backdrop")).toBeNull();

    await openVdrRoleWorkflowModal(fakeApi, vdrFile);
    const vdrModal = miniDoc.querySelector(".ds-modal-backdrop .ds-modal");
    expect(vdrModal?.style.width).toBe("min(560px, 94vw)");
    expect(vdrModal?.querySelectorAll(".ds-panel-section .ds-panel-section").length).toBe(0);
    const roleRow = vdrModal?.querySelector(".ds-entry-row");
    expect(roleRow?.textContent).toContain("#1 法务终审专员 (陈法务)");
    vdrModal?.querySelector(".ds-modal-close-btn")?.click();
    expect(miniDoc.querySelector(".ds-modal-backdrop")).toBeNull();

    await openEditorVersionHistoryModal(fakeApi, vdrFile, {
      canDownload: true,
      canRestore: true,
      onPreviewVersion: () => undefined,
      onRestoredVersion: () => undefined
    });
    expect(miniDoc.querySelector(".ds-modal")?.style.width).toBe("min(560px, 94vw)");
    miniDoc.querySelector(".ds-modal-close-btn")?.click();

    await openFormSubmissionsModal(fakeApi, vdrFile);
    expect(miniDoc.querySelector(".ds-modal")?.style.width).toBe("min(560px, 94vw)");
    miniDoc.querySelector(".ds-modal-close-btn")?.click();
    expect(miniDoc.querySelector(".ds-modal-backdrop")).toBeNull();
  });
});
