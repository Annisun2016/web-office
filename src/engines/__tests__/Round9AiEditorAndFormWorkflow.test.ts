import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { exportWriterDocToDocxBytes } from "../DocxCodec";
import { decodeZipArchive } from "../ZipArchiveCodec";
import type { EtWorksheetData } from "../EtSpreadsheetCanvas";
import { closeWorkspaceAiChatDrawer, openAiChatDrawer, saveAiReplyAsDocx } from "../../docspace/aiChatDrawer";
import { requestAiChatStreamOrJson } from "../../docspace/aiChatStreamClient";
import { renderMarkdownToFragment, renderMarkdownToWordHtml } from "../../docspace/aiMarkdownRenderer";
import { buildAiThreadsAndPromptsBars } from "../../docspace/aiThreadsAndPromptsBar";
import { DocSpaceApiError, type DocSpaceApiClient } from "../../docspace/apiClient";
import {
  buildSubmissionsTableMatrix,
  openFormSubmissionsModal,
  openShareFormFourGridModal,
  openVdrRoleWorkflowModal
} from "../../docspace/editorDialogsAndForms";
import {
  DocSpaceEditorSessionController,
  isSingleFileSdkEmbedMode,
  type EditorHostKernelBridge
} from "../../docspace/editorHostBridge";
import {
  collectEtCellsFromWorksheet,
  collectWriterFieldsFromContainer
} from "../../docspace/editorMainWiring";
import { EditorPolicyGuard } from "../../docspace/editorWatermarkAndGuards";
import type { EditorOpenConfig, EditorPermissions, EntryCapabilities, FileEntry, FolderListing } from "../../docspace/types";
import { parseAiStructuredMatrixForSpreadsheet, stripMarkdownForSlideText } from "../../main";

interface R9DomEvent {
  type: string;
  key?: string;
  shiftKey?: boolean;
  isComposing?: boolean;
  keyCode?: number;
  target?: unknown;
  detail?: unknown;
  cancelable?: boolean;
  bubbles?: boolean;
  defaultPrevented: boolean;
  propagationStopped: boolean;
  preventDefault: () => void;
  stopPropagation: () => void;
}

function makeR9Event(type: string, extra: Partial<R9DomEvent> = {}): R9DomEvent {
  const ev: R9DomEvent = {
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

class R9ClassList {
  constructor(private readonly owner: R9DomElement) {}

  private tokens(): string[] {
    return this.owner.className.split(/\s+/).filter(Boolean);
  }

  add(...names: string[]): void {
    const merged = new Set(this.tokens());
    for (const item of names) {
      if (item) merged.add(item);
    }
    this.owner.className = [...merged].join(" ");
  }

  remove(...names: string[]): void {
    const drop = new Set(names);
    this.owner.className = this.tokens().filter((tok) => !drop.has(tok)).join(" ");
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

function readR9Attr(el: R9DomElement, attrName: string): string | null {
  const direct = el.getAttribute(attrName);
  if (direct !== null) return direct;
  if (attrName === "type" && el.type) return el.type;
  return null;
}

function matchesR9Compound(el: R9DomElement, rawCompound: string): boolean {
  let rest = rawCompound.replace(/:not\([^)]+\)/g, "").trim();
  if (!rest) return false;
  const attrRegex = /\[([^\]=]+)(?:=['"]?([^'"\]]*)['"]?)?\]/g;
  let match = attrRegex.exec(rest);
  while (match) {
    const actual = readR9Attr(el, match[1]!.trim());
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

function matchesR9Selector(el: R9DomElement, selector: string): boolean {
  const clean = selector.trim();
  if (!clean) return false;
  if (clean.includes(",")) {
    return clean.split(",").some((part) => matchesR9Selector(el, part));
  }
  const parts = clean.replace(/^:scope\s*>\s*/, "").split(/\s+/);
  if (!matchesR9Compound(el, parts[parts.length - 1]!)) return false;
  let cursor = el.parentNode;
  for (let i = parts.length - 2; i >= 0; i -= 1) {
    while (cursor && !matchesR9Compound(cursor, parts[i]!)) {
      cursor = cursor.parentNode;
    }
    if (!cursor) return false;
    cursor = cursor.parentNode;
  }
  return true;
}

function escapeAttrHtml(val: string): string {
  return val.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeTextHtml(val: string): string {
  return val.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

class R9DomElement {
  tagName: string;
  nodeType: number;
  id = "";
  className = "";
  type = "";
  value = "";
  checked = false;
  disabled = false;
  readOnly = false;
  selected = false;
  rows = 1;
  title = "";
  placeholder = "";
  href = "";
  target = "";
  rel = "";
  scrollTop = 0;
  scrollHeight = 160;
  style: Record<string, string> = { cssText: "", display: "", height: "", overflowY: "", textAlign: "" };
  readonly dataset: Record<string, string> = {};
  readonly classList = new R9ClassList(this);
  parentNode: R9DomElement | null = null;
  readonly childNodes: R9DomElement[] = [];
  ownerDoc: R9MiniDocument | null = null;
  private ownText = "";
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, Array<(ev: R9DomEvent) => void>>();

  constructor(tag: string, ownerDoc?: R9MiniDocument, nodeType = 1) {
    this.tagName = tag.toUpperCase();
    this.nodeType = nodeType;
    this.ownerDoc = ownerDoc ?? null;
  }

  get children(): R9DomElement[] {
    return this.childNodes.filter((ch) => ch.nodeType === 1);
  }

  get firstChild(): R9DomElement | null {
    return this.childNodes[0] ?? null;
  }

  get parentElement(): R9DomElement | null {
    return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null;
  }

  get isConnected(): boolean {
    if (!this.ownerDoc) return false;
    let cur: R9DomElement | null = this;
    while (cur) {
      if (cur === this.ownerDoc.body) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  get textContent(): string {
    if (this.nodeType === 3) return this.ownText;
    if (this.childNodes.length === 0) return this.ownText;
    return this.childNodes.map((ch) => ch.textContent).join("");
  }

  set textContent(val: string) {
    this.ownText = String(val ?? "");
    for (const ch of this.childNodes) ch.parentNode = null;
    this.childNodes.length = 0;
    if (this.tagName === "OPTION" && !this.value) {
      // keep explicit value if set later
    }
  }

  get outerHTML(): string {
    if (this.nodeType === 3) return escapeTextHtml(this.ownText);
    const low = this.tagName.toLowerCase();
    const attrPairs = new Map<string, string>(this.attrs);
    if (this.id) attrPairs.set("id", this.id);
    if (this.className) attrPairs.set("class", this.className);
    if (this.href) attrPairs.set("href", this.href);
    for (const [dsKey, dsVal] of Object.entries(this.dataset)) {
      const kebab = `data-${dsKey.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`)}`;
      attrPairs.set(kebab, dsVal);
    }
    if (!attrPairs.has("style") && this.style.textAlign) {
      attrPairs.set("style", `text-align:${this.style.textAlign};`);
    }
    const serializedAttrs = [...attrPairs.entries()]
      .map(([k, v]) => ` ${k}="${escapeAttrHtml(v)}"`)
      .join("");
    if (low === "br" || low === "hr") return `<${low}${serializedAttrs}/>`;
    return `<${low}${serializedAttrs}>${this.innerHTML}</${low}>`;
  }

  get innerHTML(): string {
    if (this.childNodes.length === 0) return escapeTextHtml(this.ownText);
    return this.childNodes.map((ch) => ch.outerHTML).join("");
  }

  set innerHTML(raw: string) {
    this.ownText = "";
    for (const ch of this.childNodes) ch.parentNode = null;
    this.childNodes.length = 0;
    if (raw) {
      const txtNode = new R9DomElement("#text", this.ownerDoc ?? undefined, 3);
      txtNode.textContent = raw.replace(/<[^>]+>/g, "");
      this.appendChild(txtNode);
    }
  }

  setAttribute(name: string, val: string): void {
    const str = String(val);
    this.attrs.set(name, str);
    if (name === "id") this.id = str;
    if (name === "class") this.className = str;
    if (name === "type") this.type = str;
    if (name === "href") this.href = str;
    if (name.startsWith("data-")) {
      const camel = name.slice(5).replace(/-([a-z])/g, (_all, ch: string) => ch.toUpperCase());
      this.dataset[camel] = str;
    }
  }

  getAttribute(name: string): string | null {
    if (name === "id" && this.id) return this.id;
    if (name === "class" && this.className) return this.className;
    if (name === "href" && this.href) return this.href;
    if (name.startsWith("data-")) {
      const camel = name.slice(5).replace(/-([a-z])/g, (_all, ch: string) => ch.toUpperCase());
      if (camel in this.dataset) return this.dataset[camel] ?? null;
    }
    return this.attrs.get(name) ?? null;
  }

  hasAttribute(name: string): boolean {
    return this.getAttribute(name) !== null;
  }

  removeAttribute(name: string): void {
    this.attrs.delete(name);
    if (name === "class") this.className = "";
    if (name.startsWith("data-")) {
      const camel = name.slice(5).replace(/-([a-z])/g, (_all, ch: string) => ch.toUpperCase());
      delete this.dataset[camel];
    }
  }

  cloneNode(deep = false): R9DomElement {
    const copy = new R9DomElement(this.tagName, this.ownerDoc ?? undefined, this.nodeType);
    copy.id = this.id;
    copy.className = this.className;
    copy.type = this.type;
    copy.value = this.value;
    copy.checked = this.checked;
    copy.href = this.href;
    copy.ownText = this.ownText;
    copy.style = { ...this.style };
    for (const [k, v] of this.attrs.entries()) copy.attrs.set(k, v);
    for (const [k, v] of Object.entries(this.dataset)) copy.dataset[k] = v;
    if (deep) {
      for (const ch of this.childNodes) {
        copy.appendChild(ch.cloneNode(true));
      }
    }
    return copy;
  }

  appendChild<TNode extends R9DomElement>(node: TNode): TNode {
    if (node.tagName === "#DOCUMENT-FRAGMENT") {
      for (const sub of [...node.childNodes]) {
        this.appendChild(sub);
      }
      return node;
    }
    if (node.parentNode) {
      const idx = node.parentNode.childNodes.indexOf(node);
      if (idx >= 0) node.parentNode.childNodes.splice(idx, 1);
    }
    node.parentNode = this;
    node.ownerDoc = this.ownerDoc;
    this.childNodes.push(node);
    return node;
  }

  insertBefore<TNode extends R9DomElement>(node: TNode, refNode: R9DomElement | null): TNode {
    if (!refNode) return this.appendChild(node);
    const refIdx = this.childNodes.indexOf(refNode);
    if (refIdx < 0) return this.appendChild(node);
    if (node.parentNode) node.remove();
    node.parentNode = this;
    node.ownerDoc = this.ownerDoc;
    this.childNodes.splice(refIdx, 0, node);
    return node;
  }

  append(...items: Array<R9DomElement | string>): void {
    for (const item of items) {
      if (typeof item === "string") {
        const txt = new R9DomElement("#text", this.ownerDoc ?? undefined, 3);
        txt.textContent = item;
        this.appendChild(txt);
      } else {
        this.appendChild(item);
      }
    }
  }

  prepend(...items: R9DomElement[]): void {
    for (let i = items.length - 1; i >= 0; i -= 1) {
      const item = items[i]!;
      if (item.parentNode) item.remove();
      item.parentNode = this;
      item.ownerDoc = this.ownerDoc;
      this.childNodes.unshift(item);
    }
  }

  replaceChildren(...items: R9DomElement[]): void {
    this.innerHTML = "";
    this.append(...items);
  }

  remove(): void {
    if (!this.parentNode) return;
    const idx = this.parentNode.childNodes.indexOf(this);
    if (idx >= 0) this.parentNode.childNodes.splice(idx, 1);
    this.parentNode = null;
  }

  contains(target: unknown): boolean {
    let cur = target instanceof R9DomElement ? (target as R9DomElement | null) : null;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  matches(selector: string): boolean {
    return this.nodeType === 1 && matchesR9Selector(this, selector);
  }

  closest(selector: string): R9DomElement | null {
    let cur: R9DomElement | null = this;
    while (cur) {
      if (cur.nodeType === 1 && matchesR9Selector(cur, selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  querySelector(selector: string): R9DomElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  querySelectorAll(selector: string): R9DomElement[] {
    const found: R9DomElement[] = [];
    const walk = (root: R9DomElement): void => {
      for (const ch of root.children) {
        if (matchesR9Selector(ch, selector)) found.push(ch);
        walk(ch);
      }
    };
    walk(this);
    return found;
  }

  focus(): void {
    if (this.ownerDoc) this.ownerDoc.activeElement = this;
  }

  addEventListener(type: string, cb: (ev: R9DomEvent) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(cb);
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, cb: (ev: R9DomEvent) => void): void {
    const list = this.listeners.get(type);
    if (!list) return;
    this.listeners.set(type, list.filter((fn) => fn !== cb));
  }

  dispatchEvent(ev: R9DomEvent): boolean {
    if (!ev.target) ev.target = this;
    for (const cb of [...(this.listeners.get(ev.type) ?? [])]) {
      cb(ev);
    }
    return !ev.defaultPrevented;
  }

  click(): void {
    if (this.disabled) return;
    this.dispatchEvent(makeR9Event("click", { target: this }));
  }
}

class R9MiniDocument {
  readonly documentElement = new R9DomElement("html", this);
  readonly body = new R9DomElement("body", this);
  activeElement: R9DomElement | null = null;
  title = "";
  private readonly listeners = new Map<string, Array<(ev: R9DomEvent) => void>>();

  constructor() {
    this.documentElement.appendChild(this.body);
  }

  createElement(tag: string): R9DomElement {
    return new R9DomElement(tag, this, 1);
  }

  createElementNS(_ns: string, tag: string): R9DomElement {
    return new R9DomElement(tag, this, 1);
  }

  createTextNode(text: string): R9DomElement {
    const node = new R9DomElement("#text", this, 3);
    node.textContent = text;
    return node;
  }

  createDocumentFragment(): R9DomElement {
    return new R9DomElement("#document-fragment", this, 11);
  }

  getElementById(id: string): R9DomElement | null {
    return id ? this.body.querySelector(`#${id}`) : null;
  }

  querySelector(selector: string): R9DomElement | null {
    return this.body.querySelector(selector);
  }

  querySelectorAll(selector: string): R9DomElement[] {
    return this.body.querySelectorAll(selector);
  }

  addEventListener(type: string, cb: (ev: R9DomEvent) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(cb);
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, cb: (ev: R9DomEvent) => void): void {
    const list = this.listeners.get(type);
    if (list) this.listeners.set(type, list.filter((fn) => fn !== cb));
  }
}

class MockWebSocketInstance {
  static readonly OPEN = 1;
  static readonly CONNECTING = 0;
  static readonly CLOSED = 3;
  static instances: MockWebSocketInstance[] = [];
  readyState = MockWebSocketInstance.OPEN;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;
  readonly sentFrames: string[] = [];

  constructor(public readonly url: string) {
    MockWebSocketInstance.instances.push(this);
  }

  send(payload: string): void {
    this.sentFrames.push(payload);
  }

  close(): void {
    this.readyState = MockWebSocketInstance.CLOSED;
  }
}

function makeDefaultCaps(overrides: Partial<EntryCapabilities> = {}): EntryCapabilities {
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

function makeSampleFile(overrides: Partial<FileEntry> = {}): FileEntry {
  return {
    id: "file-r9-1",
    folderId: "folder-r9-1",
    rootFolderType: "rooms_root",
    rootRoomId: "room-r9-1",
    rootRoomType: "editing_room",
    ownerId: "user-owner",
    title: "Q4_Strategy.docx",
    ext: ".docx",
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    componentKind: "writer",
    currentVersion: 1,
    versionGroup: 1,
    sizeBytes: 1024,
    blobSha256: "sha256-demo",
    isFavorite: false,
    isTemplate: false,
    effectiveRole: "editing",
    capabilities: makeDefaultCaps(),
    createdAt: "2026-11-24T10:00:00Z",
    updatedAt: "2026-11-24T10:00:00Z",
    ...overrides
  };
}

function makeDefaultEditorPerms(overrides: Partial<EditorPermissions> = {}): EditorPermissions {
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

function makeSampleOpenConfig(file: FileEntry, overrides: Partial<EditorOpenConfig> = {}): EditorOpenConfig {
  return {
    fileId: file.id,
    folderId: file.folderId,
    title: file.title,
    componentKind: file.componentKind,
    currentVersion: file.currentVersion,
    versionGroup: file.versionGroup,
    docKey: `doc_${file.id}_v1`,
    mode: "edit",
    isQuotaDegradedReadOnly: false,
    isLockedByOther: false,
    isCustomFilterMode: false,
    permissions: makeDefaultEditorPerms(),
    ...overrides
  };
}

describe("Round 9: AI 编辑器深度联动、导出排版保真与多角色顺序签批流转验收", () => {
  let miniDoc: R9MiniDocument;
  const winListeners = new Map<string, Array<(ev: R9DomEvent) => void>>();
  let activeSelectionObj: {
    anchorNode: R9DomElement | null;
    rangeCount: number;
    getRangeAt: (idx: number) => {
      deleteContents: () => void;
      insertNode: (frag: R9DomElement) => void;
    };
  } | null = null;

  beforeEach(() => {
    miniDoc = new R9MiniDocument();
    winListeners.clear();
    MockWebSocketInstance.instances = [];
    activeSelectionObj = null;

    class TestCustomEvent<TDetail = unknown> {
      type: string;
      detail: TDetail;
      cancelable: boolean;
      defaultPrevented = false;
      constructor(type: string, init?: { detail?: TDetail; cancelable?: boolean }) {
        this.type = type;
        this.detail = (init?.detail ?? null) as TDetail;
        this.cancelable = Boolean(init?.cancelable);
      }
      preventDefault(): void {
        if (this.cancelable) this.defaultPrevented = true;
      }
    }

    class TestBasicEvent {
      type: string;
      bubbles: boolean;
      defaultPrevented = false;
      constructor(type: string, init?: { bubbles?: boolean }) {
        this.type = type;
        this.bubbles = Boolean(init?.bubbles);
      }
      preventDefault(): void {
        this.defaultPrevented = true;
      }
    }

    const fakeWindow = {
      location: { origin: "http://localhost:8080", host: "localhost:8080", protocol: "http:", search: "", assign: vi.fn() },
      addEventListener: (type: string, cb: (ev: R9DomEvent) => void) => {
        const arr = winListeners.get(type) ?? [];
        arr.push(cb);
        winListeners.set(type, arr);
      },
      removeEventListener: (type: string, cb: (ev: R9DomEvent) => void) => {
        const arr = winListeners.get(type);
        if (arr) winListeners.set(type, arr.filter((fn) => fn !== cb));
      },
      dispatchEvent: (ev: R9DomEvent) => {
        for (const cb of [...(winListeners.get(ev.type) ?? [])]) cb(ev);
        return !ev.defaultPrevented;
      },
      getSelection: () => activeSelectionObj,
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      setInterval: globalThis.setInterval.bind(globalThis),
      clearInterval: globalThis.clearInterval.bind(globalThis)
    };

    vi.stubGlobal("document", miniDoc);
    vi.stubGlobal("window", fakeWindow);
    vi.stubGlobal("HTMLElement", R9DomElement);
    vi.stubGlobal("HTMLInputElement", R9DomElement);
    vi.stubGlobal("HTMLSelectElement", R9DomElement);
    vi.stubGlobal("HTMLTextAreaElement", R9DomElement);
    vi.stubGlobal("HTMLButtonElement", R9DomElement);
    vi.stubGlobal("CustomEvent", TestCustomEvent);
    vi.stubGlobal("Event", TestBasicEvent);
    vi.stubGlobal("WebSocket", MockWebSocketInstance);
    vi.stubGlobal("navigator", { onLine: true, clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } });
  });

  afterEach(() => {
    closeWorkspaceAiChatDrawer();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("R9-15: aiMarkdownRenderer 与 DocxInlineExporter 将 ~~删除线~~ 导出为普通 <w:strike/> 而非 <w:del>，且保留行内嵌套、任务列表与嵌套子列表", async () => {
    const markdown = [
      "# 季度复盘",
      "",
      "已完成 ~~旧版单体网关~~ 迁移，请 **执行 `npm test` 验证** 并查看 [官方文档](https://example.com/docs)。",
      "",
      "1. 主流程检查",
      "  - [x] 数据库迁移",
      "  - [ ] 灰度观察"
    ].join("\n");

    const wordHtml = renderMarkdownToWordHtml("复盘报告", "2026-11-24", markdown);
    expect(wordHtml).toContain("<s>旧版单体网关</s>");
    expect(wordHtml).not.toContain("<del>旧版单体网关</del>");
    expect(wordHtml).toContain("<strong>执行 <code");
    expect(wordHtml).toContain("☑ 数据库迁移");
    expect(wordHtml).toContain("☐ 灰度观察");

    const frag = renderMarkdownToFragment(markdown);
    const holder = miniDoc.createElement("div");
    holder.appendChild(frag as unknown as R9DomElement);
    const olEl = holder.querySelector("ol");
    expect(olEl).not.toBeNull();
    expect(olEl?.querySelector("ul")).not.toBeNull();

    const docxBytes = exportWriterDocToDocxBytes(wordHtml);
    const zipParts = await decodeZipArchive(docxBytes);
    const docXml = new TextDecoder().decode(zipParts.get("word/document.xml")!);
    expect(docXml).toContain("<w:strike/>");
    expect(docXml).toContain("旧版单体网关");
    expect(docXml).not.toContain("<w:del ");
    expect(docXml).not.toContain("<w:delText");
    expect(docXml).toContain("npm test");

    // 对比验证：带审阅修订属性的 <del data-rev-author="Reviewer"> 依然导出为 <w:del> 修订记录
    const revHtml = `<p>保留文本<del data-rev-author="Alice" class="wo-rev-del">审阅删除内容</del><del>普通HTML删除线</del></p>`;
    const revZip = await decodeZipArchive(exportWriterDocToDocxBytes(revHtml));
    const revXml = new TextDecoder().decode(revZip.get("word/document.xml")!);
    expect(revXml).toContain('<w:del w:id="1" w:author="Alice"');
    expect(revXml).toContain("审阅删除内容</w:delText>");
    expect(revXml).toContain("普通HTML删除线</w:t>");
  });

  it("R9-17 & R9-19: aiChatStreamClient 解析 meta 帧 toolCallsTrace，且首包前 Abort 自动回填提问草稿并移除残留用户气泡", async () => {
    const traceFrames = [
      `data: ${JSON.stringify({
        type: "meta",
        model: "deepseek-chat",
        usedDocCount: 1,
        usedDocTitles: ["Spec.docx"],
        toolCallsTrace: [{ serverName: "crm-mcp", toolName: "queryDeals", arguments: '{"q":"Q4"}', resultPreview: "3 deals", isError: false }]
      })}\n`,
      `data: ${JSON.stringify({ type: "delta", text: "查询结果：共 3 单。" })}\n`,
      `data: [DONE]\n`
    ];
    const encoder = new TextEncoder();
    let frameIdx = 0;
    const sseStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (frameIdx < traceFrames.length) {
          controller.enqueue(encoder.encode(traceFrames[frameIdx++]!));
        } else {
          controller.close();
        }
      }
    });

    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: (name: string) => (name.toLowerCase() === "content-type" ? "text/event-stream" : "") },
      body: sseStream
    }));

    const mockApi = {
      getAccessToken: () => "tok-user-1",
      getExternalLinkCredentials: () => ({ linkToken: "", linkPasswordToken: "" }),
      request: vi.fn().mockResolvedValue([])
    } as unknown as DocSpaceApiClient;

    const deltas: string[] = [];
    const parsedResp = await requestAiChatStreamOrJson(
      mockApi,
      { fileId: "f1", roomId: "r1", folderId: "d1", messages: [{ role: "user", content: "查单" }] },
      new AbortController().signal,
      (partial) => deltas.push(partial)
    );
    expect(parsedResp.reply).toBe("查询结果：共 3 单。");
    expect(parsedResp.toolCallsTrace).toHaveLength(1);
    expect(parsedResp.toolCallsTrace[0]?.serverName).toBe("crm-mcp");
    expect(parsedResp.toolCallsTrace[0]?.toolName).toBe("queryDeals");
    expect(deltas).toEqual(["查询结果：共 3 单。"]);

    // 验证首包到达前点击「停止」：回填输入框、移除 userBubble 与 streamBubble、不分裂气泡
    let rejectPendingFetch: ((reason: unknown) => void) | null = null;
    vi.stubGlobal("fetch", vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
      return new Promise((_resolve, reject) => {
        rejectPendingFetch = reject;
        init?.signal?.addEventListener("abort", () => {
          const abortErr = new Error("The operation was aborted.");
          abortErr.name = "AbortError";
          reject(abortErr);
        });
      });
    }));

    openAiChatDrawer(
      mockApi,
      {
        contextTitle: "架构设计.docx",
        targetSaveFolderId: "folder-1",
        systemContextText: "system"
      },
      () => undefined
    );

    const drawer = miniDoc.getElementById("ds-ai-chat-drawer")!;
    const textarea = drawer.querySelector(".ds-ai-textarea")!;
    const composerBtn = drawer.querySelector(".ds-ai-composer button")!;
    const longPrompt = "请帮我逐段审查这份技术标书的合规风险条款并给出修改对照表";
    textarea.value = longPrompt;
    textarea.dispatchEvent(makeR9Event("input"));
    composerBtn.click();

    // 此时首包尚未到达，消息列表存在 1 个 user 气泡 + 1 个 thinking 气泡，输入框已被清空
    expect(textarea.value).toBe("");
    expect(drawer.querySelectorAll(".ds-ai-bubble.is-user")).toHaveLength(1);
    expect(rejectPendingFetch).not.toBeNull();

    // 用户点击「停止」（此时 composerBtn 处于生成态，点击触发 abort）
    composerBtn.click();
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(drawer.querySelectorAll(".ds-ai-bubble.is-user")).toHaveLength(0);
    expect(drawer.querySelectorAll(".ds-ai-bubble.is-assistant")).toHaveLength(0);
    expect(textarea.value).toBe(longPrompt);
  });

  it("R9-19 & R9-14: 会话世代号防串台、常用提示词标题编辑与填入草稿、存为 .docx 防污染 Knowledge 并支持 403 回退「我的文档」", async () => {
    const slowSaveGate: { resolve: ((dto: { id: string; title: string; messages: unknown[] }) => void) | null } = {
      resolve: null
    };
    const requestSpy = vi.fn().mockImplementation((method: string, url: string, body?: unknown) => {
      if (method === "GET" && url.startsWith("/api/v1/ai/threads")) return Promise.resolve([]);
      if (method === "GET" && url === "/api/v1/ai/prompts") {
        return Promise.resolve([{ id: "pr-1", title: "润色周报", promptText: "请将以下周报润色为高管摘要：" }]);
      }
      if (method === "POST" && url === "/api/v1/ai/threads") {
        return new Promise((resolve) => {
          slowSaveGate.resolve = resolve;
        });
      }
      if (method === "PATCH" && url === "/api/v1/ai/prompts/pr-1") {
        return Promise.resolve({ id: "pr-1", ...(body as Record<string, unknown>) });
      }
      return Promise.resolve({});
    });
    const mockApi = { request: requestSpy } as unknown as DocSpaceApiClient;

    let pickedDraft = "";
    const ctrl = buildAiThreadsAndPromptsBars(
      mockApi,
      { fileId: "file-1" },
      () => undefined,
      (promptText) => {
        pickedDraft = promptText;
      }
    );
    const ctrlWrap = ctrl.wrap as unknown as R9DomElement;
    miniDoc.body.appendChild(ctrlWrap);
    await new Promise((resolve) => setTimeout(resolve, 15));

    // 1. 触发慢速持久化，同时用户立即点击「+ 新对话」递增世代号
    const historyArr = [{ role: "user" as const, content: "旧对话首问" }];
    ctrl.persistThread(historyArr);
    historyArr.length = 0; // 验证快照拷贝不会被外部清空影响
    const newThreadBtn = ctrlWrap.querySelectorAll("button")[0]!;
    newThreadBtn.click();
    slowSaveGate.resolve?.({ id: "thread-old-99", title: "旧对话", messages: [] });
    await new Promise((resolve) => setTimeout(resolve, 15));
    expect(ctrl.getCurrentThreadId()).toBe("");

    // 2. 验证点击提示词胶囊触发草稿填入回调，且点击编辑按钮可发起 PATCH 请求
    const chipRunBtn = ctrlWrap.querySelector(".ds-ai-prompt-chip button")!;
    chipRunBtn.click();
    expect(pickedDraft).toBe("请将以下周报润色为高管摘要：");

    const editPromptBtn = ctrlWrap.querySelector('[data-action="edit-prompt"]')!;
    editPromptBtn.click();
    const titleInput = miniDoc.querySelector('[data-field="prompt-title"]')!;
    const bodyInput = miniDoc.querySelector('[data-field="prompt-body"]')!;
    expect(titleInput.value).toBe("润色周报");
    titleInput.value = "法务条款核查";
    bodyInput.value = "请核查合同违约金上限条款";
    const modalConfirmBtn = miniDoc.querySelector(".ds-modal .ds-btn-primary")!;
    modalConfirmBtn.click();
    await new Promise((resolve) => setTimeout(resolve, 15));
    expect(requestSpy).toHaveBeenCalledWith("PATCH", "/api/v1/ai/prompts/pr-1", {
      title: "法务条款核查",
      promptText: "请核查合同违约金上限条款"
    });

    // 3. 验证 saveAiReplyAsDocx：AI 房间 Knowledge 自动重定向至 ai_chat_outputs，遇 403 自动回退「我的文档」
    const uploadedTargets: string[] = [];
    const saveApi = {
      listFolder: vi.fn().mockImplementation(async (folderId: string): Promise<FolderListing> => {
        if (folderId === "folder-kn") {
          return {
            currentFolder: {
              id: "folder-kn",
              parentId: "room-ai-1",
              folderType: "ai_knowledge",
              rootFolderType: "rooms_root",
              rootRoomId: "room-ai-1",
              rootRoomType: "ai_room",
              ownerId: "u1",
              title: "Knowledge",
              description: "",
              foldersCount: 0,
              filesCount: 0,
              usedBytes: 0,
              isFavorite: false,
              effectiveRole: "read",
              capabilities: makeDefaultCaps({ canCreateContent: false }),
              createdAt: "",
              updatedAt: ""
            },
            breadcrumbs: [],
            folders: [],
            files: []
          };
        }
        if (folderId === "folder-readonly-403") {
          return {
            currentFolder: {
              id: "folder-readonly-403",
              folderType: "folder",
              rootFolderType: "rooms_root",
              rootRoomId: "room-edit-1",
              rootRoomType: "editing_room",
              ownerId: "u1",
              title: "SharedDocs",
              description: "",
              foldersCount: 0,
              filesCount: 0,
              usedBytes: 0,
              isFavorite: false,
              effectiveRole: "editing",
              capabilities: makeDefaultCaps({ canCreateContent: true }),
              createdAt: "",
              updatedAt: ""
            },
            breadcrumbs: [],
            folders: [],
            files: []
          };
        }
        return {
          currentFolder: {
            id: "room-ai-1",
            folderType: "ai_room",
            rootFolderType: "rooms_root",
            rootRoomId: "room-ai-1",
            rootRoomType: "ai_room",
            ownerId: "u1",
            title: "AI Room",
            description: "",
            foldersCount: 2,
            filesCount: 0,
            usedBytes: 0,
            isFavorite: false,
            effectiveRole: "editing",
            capabilities: makeDefaultCaps(),
            createdAt: "",
            updatedAt: ""
          },
          breadcrumbs: [],
          folders: [
            {
              id: "folder-kn",
              parentId: "room-ai-1",
              folderType: "ai_knowledge",
              rootFolderType: "rooms_root",
              ownerId: "u1",
              title: "Knowledge",
              description: "",
              foldersCount: 0,
              filesCount: 0,
              usedBytes: 0,
              isFavorite: false,
              effectiveRole: "read",
              capabilities: makeDefaultCaps({ canCreateContent: false }),
              createdAt: "",
              updatedAt: ""
            },
            {
              id: "folder-ai-out",
              parentId: "room-ai-1",
              folderType: "ai_chat_outputs",
              rootFolderType: "rooms_root",
              ownerId: "u1",
              title: "Outputs",
              description: "",
              foldersCount: 0,
              filesCount: 0,
              usedBytes: 0,
              isFavorite: false,
              effectiveRole: "content_creator",
              capabilities: makeDefaultCaps({ canCreateContent: true }),
              createdAt: "",
              updatedAt: ""
            }
          ],
          files: []
        };
      }),
      querySection: vi.fn().mockResolvedValue({
        currentFolder: { id: "my-personal-root" },
        breadcrumbs: [],
        folders: [],
        files: []
      }),
      uploadFileInChunks: vi.fn().mockImplementation(async (destFolderId: string) => {
        uploadedTargets.push(destFolderId);
        if (destFolderId === "folder-readonly-403") {
          throw new DocSpaceApiError(403, "FORBIDDEN", "403 Forbidden");
        }
        return makeSampleFile({ id: `saved-in-${destFolderId}`, folderId: destFolderId });
      })
    } as unknown as DocSpaceApiClient;

    const savedInOutputs = await saveAiReplyAsDocx(
      saveApi,
      { targetFolderId: "folder-kn", roomId: "room-ai-1", contextTitle: "规格书", promptText: "总结" },
      "AI 总结正文"
    );
    expect(savedInOutputs.folderId).toBe("folder-ai-out");
    expect(uploadedTargets).toContain("folder-ai-out");
    expect(uploadedTargets).not.toContain("folder-kn");

    const savedFallbackMy = await saveAiReplyAsDocx(
      saveApi,
      { targetFolderId: "folder-readonly-403", contextTitle: "外部分享", promptText: "提炼" },
      "AI 提炼正文"
    );
    expect(savedFallbackMy.folderId).toBe("my-personal-root");
    expect(saveApi.querySection).toHaveBeenCalledWith("my");
  });

  it("R9-13, R9-04 & R9-07: 在线编辑器 insertBtn 保护选区原位插入、ET/WPP 结构化解析、顶栏「问 AI」/SDK 隐藏返回与 @recent 凭证透传", async () => {
    // 1. 验证 ET Markdown 表格拆分为二维矩阵（自动剔除分隔行）与 WPP 剥离裸 Markdown
    const mdTable = [
      "| 指标 | Q1 | Q2 |",
      "| :--- | :---: | ---: |",
      "| **营收** | `120` | ~~95~~ |",
      "| 利润 | 35 | 42 |"
    ].join("\n");
    const matrix = parseAiStructuredMatrixForSpreadsheet(mdTable);
    expect(matrix).toEqual([
      ["指标", "Q1", "Q2"],
      ["营收", "120", "95"],
      ["利润", "35", "42"]
    ]);
    expect(stripMarkdownForSlideText("### 核心结论\n- [x] **营收增长** `28%`")).toBe("核心结论\n☑ 营收增长 28%");

    // 2. 验证在线编辑器「插入当前文档」按钮 mousedown preventDefault 且原位插入到 #wo-writer-active-page 选区
    miniDoc.body.dataset.dsEditorSession = "true";
    const writerPage = miniDoc.createElement("div");
    writerPage.id = "wo-writer-active-page";
    writerPage.setAttribute("contenteditable", "true");
    const anchorPara = miniDoc.createElement("p");
    anchorPara.textContent = "光标锚点段落";
    writerPage.appendChild(anchorPara);
    miniDoc.body.appendChild(writerPage);

    let insertedNodesCount = 0;
    activeSelectionObj = {
      anchorNode: anchorPara,
      rangeCount: 1,
      getRangeAt: () => ({
        deleteContents: () => undefined,
        insertNode: (frag: R9DomElement) => {
          insertedNodesCount = frag.childNodes.length;
          anchorPara.appendChild(frag);
        }
      })
    };

    const editorApi = {
      getAccessToken: () => "tok-editor-user",
      getExternalLinkCredentials: () => ({ linkToken: "", linkPasswordToken: "" }),
      getFileShareCredential: (id: string) => (id === "file-recent-pwd" ? { shareToken: "sh-tok-77", password: "pwd-77" } : undefined),
      downloadFileBytesForEditor: vi.fn().mockResolvedValue(new Uint8Array([0])),
      request: vi.fn().mockResolvedValue([])
    } as unknown as DocSpaceApiClient;

    openAiChatDrawer(
      editorApi,
      {
        contextTitle: "在线文档.docx",
        targetSaveFolderId: "folder-1",
        systemContextText: "sys",
        fileId: "file-r9-1"
      },
      () => undefined
    );
    // 构造一条已有历史消息以测试气泡上的「插入当前文档」按钮
    closeWorkspaceAiChatDrawer();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: () => "application/json" },
      json: async () => ({
        success: true,
        data: { reply: "**插入片段**", model: "m1", usedDocCount: 0, usedDocTitles: [], toolCallsTrace: [] }
      })
    }));
    openAiChatDrawer(
      editorApi,
      { contextTitle: "在线文档.docx", targetSaveFolderId: "folder-1", systemContextText: "sys", fileId: "file-r9-1" },
      () => undefined
    );
    const drawer = miniDoc.getElementById("ds-ai-chat-drawer")!;
    const textarea = drawer.querySelector(".ds-ai-textarea")!;
    textarea.value = "生成摘要";
    textarea.dispatchEvent(makeR9Event("input"));
    drawer.querySelector(".ds-ai-composer button")!.click();
    await new Promise((resolve) => setTimeout(resolve, 20));

    const insertBtn = drawer.querySelector(".ds-ai-bubble.is-assistant .ds-btn-primary")!;
    expect(insertBtn).not.toBeNull();
    const downEv = makeR9Event("mousedown");
    insertBtn.dispatchEvent(downEv);
    expect(downEv.defaultPrevented).toBe(true);
    insertBtn.click();
    expect(insertedNodesCount).toBeGreaterThan(0);
    expect(anchorPara.innerHTML).toContain("<strong>插入片段</strong>");
    closeWorkspaceAiChatDrawer();

    // 3. 验证嵌入态隐藏返回按钮、顶栏「问 AI」按钮及 @recent 口令凭证透传到协同 WebSocket
    expect(isSingleFileSdkEmbedMode("?app=docspace&sdkMode=editor&fileId=f1")).toBe(true);
    expect(isSingleFileSdkEmbedMode("?app=docspace&sdkMode=viewer&fileId=f1")).toBe(true);
    expect(isSingleFileSdkEmbedMode("?app=docspace&sdkMode=forms&fileId=f1")).toBe(true);
    expect(isSingleFileSdkEmbedMode("?app=docspace&sdkMode=manager")).toBe(false);

    const slotEl = miniDoc.createElement("div");
    slotEl.id = "ds-inline-collab-slot";
    miniDoc.body.appendChild(slotEl);
    (window.location as { search: string }).search = "?app=docspace&sdkMode=editor&fileId=file-recent-pwd";

    const recentSharedFile = makeSampleFile({ id: "file-recent-pwd", rootRoomId: "room-9", folderId: "folder-9" });
    const bridgeStub: EditorHostKernelBridge = {
      openFileBytesInKernel: vi.fn().mockResolvedValue(undefined),
      exportActiveDocumentBase64: vi.fn().mockResolvedValue(""),
      applyRemoteDeltaToKernel: vi.fn(),
      closeBoundHostTab: vi.fn(),
      showToast: vi.fn()
    };
    const sessionCtrl = new DocSpaceEditorSessionController(
      recentSharedFile,
      makeSampleOpenConfig(recentSharedFile),
      editorApi,
      bridgeStub
    );
    await sessionCtrl.start();

    expect(slotEl.querySelector(".ds-editor-back-btn")).toBeNull();
    const askAiHeaderBtn = slotEl.querySelector('[data-action="editor-ask-ai"]');
    expect(askAiHeaderBtn).not.toBeNull();
    expect(MockWebSocketInstance.instances).toHaveLength(1);
    expect(MockWebSocketInstance.instances[0]!.url).toContain("linkToken=sh-tok-77");
    expect(MockWebSocketInstance.instances[0]!.url).toContain("sharePassword=pwd-77");

    askAiHeaderBtn!.click();
    expect(miniDoc.getElementById("ds-ai-chat-drawer")).not.toBeNull();
    sessionCtrl.dispose();
    expect(miniDoc.getElementById("ds-ai-chat-drawer")).toBeNull();
  });

  it("R9-08, R9-26, R9-27 & R9-28: VDR 签批先执行 beforeSubmitStep 落盘正文、表单分享自动开启收集并注入 requestToken、ET/PDF 结构保护与字段保序", async () => {
    // 1. R9-26: VDR 角色签批弹窗点击提交前严格先 await beforeSubmitStep() 落盘正文
    const callSeq: string[] = [];
    const vdrApi = {
      request: vi.fn().mockImplementation(async (method: string, url: string) => {
        if (method === "GET" && url === "/api/v1/auth/me") {
          return { id: "user-signer-2", username: "signer2", email: "s2@corp.test", displayName: "李法务", portalType: "user" };
        }
        if (method === "GET" && url.endsWith("/roles")) {
          return [{ roleName: "终审法务", userId: "user-signer-2", roleColor: "164e63", sequenceNum: 2, state: "InProgress" }];
        }
        if (method === "POST" && url.includes("/roles/")) {
          callSeq.push("submitRoleStep");
          return { state: "Complete" };
        }
        return [];
      }),
      listSubjectGrants: vi.fn().mockResolvedValue([])
    } as unknown as DocSpaceApiClient;

    await openVdrRoleWorkflowModal(
      vdrApi,
      makeSampleFile({ id: "vdr-doc-1", rootRoomType: "virtual_data_room" }),
      () => callSeq.push("workflowChanged"),
      async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        callSeq.push("saveCanvasFirst");
      }
    );
    const submitStepBtn = miniDoc.querySelector('[data-action="vdr-submit-step"]')!;
    expect(submitStepBtn).not.toBeNull();
    submitStepBtn.click();
    await vi.waitFor(() => {
      expect(callSeq.slice(0, 2)).toEqual(["saveCanvasFirst", "submitRoleStep"]);
    });

    // 2. R9-08: 表单四宫格分享自动调用 setFormStartFilling(true) 并为嵌入代码注入 requestToken
    const formFile = makeSampleFile({
      id: "form-tpl-1",
      rootRoomId: "form-room-1",
      rootRoomType: "filling_forms_room",
      isFormFillingStarted: false
    });
    const shareFormApi = {
      setFormStartFilling: vi.fn().mockResolvedValue(undefined),
      upsertExternalLink: vi.fn().mockResolvedValue({ linkToken: "fill-primary-tok-888" }),
      upsertRoomInviteLink: vi.fn().mockResolvedValue({ linkToken: "room-inv-999" })
    } as unknown as DocSpaceApiClient;

    openShareFormFourGridModal(shareFormApi, formFile);
    const gridButtons = miniDoc.querySelectorAll(".ds-overview-card button");
    expect(gridButtons).toHaveLength(4);
    // 点击第 4 张卡片「复制网页嵌入代码」
    gridButtons[3]!.click();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(shareFormApi.setFormStartFilling).toHaveBeenCalledWith("form-tpl-1", true);
    expect(formFile.isFormFillingStarted).toBe(true);
    expect(shareFormApi.upsertExternalLink).toHaveBeenCalledWith(
      "file",
      "form-tpl-1",
      expect.objectContaining({
        isPrimary: false,
        shareRole: "fill_forms"
      })
    );
    const codePreview = miniDoc.querySelector(".ds-code-preview");
    expect(codePreview?.textContent).toContain('"requestToken": "fill-primary-tok-888"');

    // 3. R9-27: fill_forms_only 对 ET 与 PDF 模板结构破坏命令的拦截
    const fillGuard = new EditorPolicyGuard(
      makeDefaultEditorPerms({ edit: false, review: false, fillForms: true }),
      false,
      () => undefined
    );
    expect(fillGuard.getRoleMode()).toBe("fill_forms_only");
    expect(fillGuard.checkCommandAllowed("et", "InsertRowsUp", false).allowed).toBe(false);
    expect(fillGuard.checkCommandAllowed("et", "DeleteSheet", false).allowed).toBe(false);
    expect(fillGuard.checkCommandAllowed("pdf", "DeletePage", false).allowed).toBe(false);
    expect(fillGuard.checkCommandAllowed("pdf", "Start_Clockwise", false).allowed).toBe(false);
    expect(fillGuard.checkCommandAllowed("pdf", "Start_NextPage", true).allowed).toBe(true);

    // 4. R9-27 & R9-28: 重名控件自动追加 _2/_3、保留空值键、ET 200 格自然行列序以及 ?limit=all 导出保序
    const formDom = miniDoc.createElement("div");
    const cc1 = miniDoc.createElement("span");
    cc1.setAttribute("data-wo-cc", "text");
    cc1.setAttribute("data-wo-cc-title", "审批人");
    cc1.textContent = "张三";
    const cc2 = miniDoc.createElement("span");
    cc2.setAttribute("data-wo-cc", "text");
    cc2.setAttribute("data-wo-cc-title", "审批人");
    cc2.textContent = ""; // 空值键也必须保留
    const ccChk = miniDoc.createElement("label");
    ccChk.setAttribute("data-wo-cc", "checkbox");
    ccChk.setAttribute("data-wo-cc-title", "是否加急");
    const chkIn = miniDoc.createElement("input");
    chkIn.type = "checkbox";
    chkIn.checked = true;
    ccChk.appendChild(chkIn);
    formDom.append(cc1, cc2, ccChk);

    const writerFields: Record<string, string> = {};
    const writerOrder: string[] = [];
    collectWriterFieldsFromContainer(formDom as unknown as ParentNode, writerFields, writerOrder);
    expect(writerOrder).toEqual(["审批人", "审批人_2", "是否加急"]);
    expect(writerFields).toEqual({ 审批人: "张三", 审批人_2: "", 是否加急: "true" });

    const cellsRecord: Record<string, string> = { B10: "Row10B", A2: "Row2A", B1: "Row1B", A1: "Row1A" };
    for (let i = 3; i <= 60; i += 1) {
      cellsRecord[`C${i}`] = `Val_${i}`;
    }
    const etSheet: EtWorksheetData = { sheetName: "FormSheet", cells: cellsRecord, styles: {} };
    const etOut: Record<string, string> = {};
    const etOrder: string[] = [];
    collectEtCellsFromWorksheet(etSheet, etOut, etOrder);
    expect(etOrder.slice(0, 3)).toEqual(["A1", "B1", "A2"]);
    expect(etOrder[etOrder.length - 1]).toBe("C60");
    expect(Object.keys(etOut).length).toBe(62); // 超过旧 24 格上限

    const submissionsReqSpy = vi.fn().mockResolvedValue([
      { id: "s2", resultNumber: 2, submitterLabel: "Bob", fields: { B1: "20", A1: "10" }, fieldOrder: ["A1", "B1"], submittedAt: "2026-11-24T11:00:00Z" },
      { id: "s1", resultNumber: 1, submitterLabel: "Alice", fields: { B1: "2", A1: "1" }, fieldOrder: ["A1", "B1"], submittedAt: "2026-11-24T10:00:00Z" }
    ]);
    await openFormSubmissionsModal({ request: submissionsReqSpy } as unknown as DocSpaceApiClient, formFile);
    expect(submissionsReqSpy).toHaveBeenCalledWith("GET", "/api/v1/forms/form-tpl-1/submissions?limit=all");

    const tableMatrix = buildSubmissionsTableMatrix([
      { id: "s2", resultNumber: 2, submitterLabel: "Bob", fields: { B1: "20", A1: "10" }, fieldOrder: ["A1", "B1"], submittedAt: "t2" },
      { id: "s1", resultNumber: 1, submitterLabel: "Alice", fields: { B1: "2", A1: "1" }, fieldOrder: ["A1", "B1"], submittedAt: "t1" }
    ]);
    expect(tableMatrix[0]?.slice(3)).toEqual(["A1", "B1"]);
    expect(tableMatrix[1]?.slice(0, 5)).toEqual(["1", "Alice", "t1", "1", "2"]);
    expect(tableMatrix[2]?.slice(0, 5)).toEqual(["2", "Bob", "t2", "10", "20"]);
  });
});
