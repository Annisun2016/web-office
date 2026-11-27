import ts from "typescript";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  createInlineOfficeSvgIcon,
  createOfficeIconNode,
  resolveOfficeIconCategory
} from "../../components/OfficeIconResolver";
import { renderRibbon } from "../../components/Ribbon";
import { closeActiveRibbonPopup, showControlSubmenuPopup, showFileDropdownMenu } from "../../components/RibbonPopupMenu";
import { renderShellHeader } from "../../components/ShellHeader";
import { DocSpaceEditorSessionController, type EditorHostKernelBridge } from "../../docspace/editorHostBridge";
import {
  applyDraftFieldsIntoPdfRecord,
  applyIncomingCollabDelta,
  closeActiveDocSpaceEditorSession,
  collectPdfFormFieldsIntoMap,
  launchDocSpaceEditorSession,
  refreshNonEditingEtDomCells,
  type MainShellEditorHooks
} from "../../docspace/editorMainWiring";
import type { DocSpaceApiClient } from "../../docspace/apiClient";
import type { EditorOpenConfig, FileEntry } from "../../docspace/types";
import {
  applyAiInsertToActiveEditor,
  buildSafeImportedTextOrHtmlMarkup,
  canInsertAiContentUnderActiveRole
} from "../../main";
import {
  clearTabHistory,
  getTabHistoryCounts,
  performTabUndo,
  pushTabUndoSnapshot,
  type PerTabDocumentRecord
} from "../DocumentPersistence";
import { createInitialEtState } from "../EtSpreadsheetCanvas";
import { serializePagesSubsetToPdf14Bytes } from "../PdfAdvancedToolsEngine";
import {
  addPdfFreeTextAnnotation,
  appendMergedPdfPages,
  applyCommandToPdfZoom,
  deleteSinglePdfStrokeAtPoint,
  exportAnnotatedPdfBytes,
  getPdfBookmarksSnapshot,
  isPointHittingPdfStroke,
  loadExtractedPdfPagesIntoStore,
  mapClientToRotatedCanvasPt,
  restorePdfTabSnapshot,
  type PdfStrokeRecord
} from "../PdfReaderCanvas";
import { closeOfficialUiFloatingMenus, showOfficialUiContextMenu, showOfficialUiFloatBar } from "../UiEntriesContextMenuEngine";
import { unmountActiveWriterCanvas } from "../WoWriterCanvas";
import { extractRealPdfPagesFromBinary } from "../WoContentRecognizeAndPdfStream";
import { closeOmathFloatingPopups, showOfficialOmathGalleryPopup } from "../WoOmathEquationEngine";
import type { ComponentRibbonShell, ShellBundle, UiRibbonControl } from "../../types/woBundle";

interface NodeFsSubset {
  existsSync(filePath: string): boolean;
  readFileSync(filePath: string, encoding: "utf8"): string;
  writeFileSync(filePath: string, data: string): void;
  mkdirSync(dirPath: string, opts?: { recursive?: boolean }): void;
  mkdtempSync(prefix: string): string;
  rmSync(targetPath: string, opts?: { recursive?: boolean; force?: boolean }): void;
}

interface NodePathSubset {
  join(...segments: string[]): string;
  dirname(filePath: string): string;
  resolve(...segments: string[]): string;
}

interface NodeOsSubset {
  tmpdir(): string;
}

interface ViteConfigExportsSubset {
  extractReverseSvgRelativePaths(rawText: string): string[];
  bundleReferencedReverseSvgIcons(workspaceRoot: string, outWebDir: string): number;
}

async function loadTestNodeTooling(): Promise<{
  fsMod: NodeFsSubset;
  pathMod: NodePathSubset;
  osMod: NodeOsSubset;
  viteMod: ViteConfigExportsSubset;
  workspaceRoot: string;
}> {
  const fsSpec: string = "node:fs";
  const pathSpec: string = "node:path";
  const osSpec: string = "node:os";
  const viteSpec: string = "../../../vite.config";
  const [fsRaw, pathRaw, osRaw, viteRaw] = await Promise.all([
    import(/* @vite-ignore */ fsSpec) as Promise<{ default?: NodeFsSubset } & NodeFsSubset>,
    import(/* @vite-ignore */ pathSpec) as Promise<{ default?: NodePathSubset } & NodePathSubset>,
    import(/* @vite-ignore */ osSpec) as Promise<{ default?: NodeOsSubset } & NodeOsSubset>,
    import(/* @vite-ignore */ viteSpec) as Promise<ViteConfigExportsSubset>
  ]);
  const fsMod = fsRaw.default ?? fsRaw;
  const pathMod = pathRaw.default ?? pathRaw;
  const osMod = osRaw.default ?? osRaw;
  const cwdStr = (globalThis as unknown as { process?: { cwd?: () => string } }).process?.cwd?.() ?? ".";
  return { fsMod, pathMod, osMod, viteMod: viteRaw, workspaceRoot: pathMod.resolve(cwdStr) };
}

const VOID_HTML_TAGS = new Set(["img", "input", "br", "hr", "meta", "link"]);

const TARGET_ROUND15_TS_FILES = [
  "vite.config.ts",
  "src/components/OfficeIconResolver.ts",
  "src/components/Ribbon.ts",
  "src/components/RibbonPopupMenu.ts",
  "src/components/ShellHeader.ts",
  "src/engines/UiEntriesContextMenuEngine.ts",
  "src/engines/WoOmathEquationEngine.ts",
  "src/main.ts",
  "src/docspace/editorHostBridge.ts",
  "src/docspace/editorMainWiring.ts",
  "src/engines/PdfReaderCanvas.ts",
  "src/engines/PdfAdvancedToolsEngine.ts",
  "src/engines/__tests__/Round15IconsPdfCollabAndMainSecurity.test.ts"
] as const;

function dashToCamel(attrSuffix: string): string {
  return attrSuffix.replace(/-([a-z])/g, (_all, ch: string) => ch.toUpperCase());
}

function camelToDash(propKey: string): string {
  return propKey.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`);
}

class LiteTextNode {
  readonly nodeType = 3;
  parentElement: LiteElement | null = null;
  nodeValue: string;
  constructor(initialText: string) {
    this.nodeValue = initialText;
  }
  get textContent(): string {
    return this.nodeValue;
  }
  set textContent(nextVal: string) {
    this.nodeValue = nextVal;
  }
  remove(): void {
    this.parentElement?.removeChildNode(this);
  }
}

type LiteChild = LiteElement | LiteTextNode;

function matchCompoundToken(el: LiteElement, token: string): boolean {
  const attrRe = /\[([a-zA-Z0-9_-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]+)))?\]/g;
  for (const attrMatch of token.matchAll(attrRe)) {
    const attrName = attrMatch[1]!;
    const expectedVal = attrMatch[2] ?? attrMatch[3] ?? attrMatch[4];
    const actualVal = el.getAttribute(attrName);
    if (actualVal === null) return false;
    if (expectedVal !== undefined && actualVal !== expectedVal) return false;
  }
  const stripped = token.replace(attrRe, "");
  const idMatch = /#([a-zA-Z0-9_-]+)/.exec(stripped);
  if (idMatch && el.id !== idMatch[1]) return false;
  for (const clsMatch of stripped.matchAll(/\.([a-zA-Z0-9_-]+)/g)) {
    if (!el.classList.contains(clsMatch[1]!)) return false;
  }
  const tagMatch = /^[a-zA-Z0-9_-]+/.exec(stripped);
  if (tagMatch && el.tagName.toLowerCase() !== tagMatch[0].toLowerCase()) return false;
  return true;
}

function matchesSelectorChain(el: LiteElement, rawSelector: string): boolean {
  const branches = rawSelector.split(",").map((seg) => seg.trim()).filter(Boolean);
  return branches.some((branch) => {
    const parts = branch.match(/(?:\[[^\]]+\]|[^\s])+/g) ?? [];
    if (parts.length === 0 || !matchCompoundToken(el, parts[parts.length - 1]!)) return false;
    let cursor: LiteElement | null = el.parentElement;
    for (let i = parts.length - 2; i >= 0; i -= 1) {
      while (cursor && !matchCompoundToken(cursor, parts[i]!)) {
        cursor = cursor.parentElement;
      }
      if (!cursor) return false;
      cursor = cursor.parentElement;
    }
    return true;
  });
}

class LiteClassList {
  constructor(private readonly host: LiteElement) {}
  private list(): string[] {
    return this.host.className.split(/\s+/).filter(Boolean);
  }
  add(...tokens: string[]): void {
    const set = new Set([...this.list(), ...tokens.filter(Boolean)]);
    this.host.className = Array.from(set).join(" ");
  }
  remove(...tokens: string[]): void {
    const drop = new Set(tokens);
    this.host.className = this.list().filter((item) => !drop.has(item)).join(" ");
  }
  contains(token: string): boolean {
    return this.list().includes(token);
  }
  toggle(token: string, force?: boolean): boolean {
    const shouldHave = force !== undefined ? force : !this.contains(token);
    if (shouldHave) this.add(token);
    else this.remove(token);
    return shouldHave;
  }
}

function createStyleMock(): Record<string, unknown> {
  const store: Record<string, unknown> = {};
  store.setProperty = (prop: string, val: string): void => {
    store[prop] = val;
    store[dashToCamel(prop)] = val;
  };
  store.removeProperty = (prop: string): string => {
    const prev = String(store[prop] ?? "");
    delete store[prop];
    delete store[dashToCamel(prop)];
    return prev;
  };
  store.getPropertyValue = (prop: string): string => String(store[prop] ?? store[dashToCamel(prop)] ?? "");
  return store;
}

class LiteElement {
  readonly nodeType = 1;
  readonly tagName: string;
  parentElement: LiteElement | null = null;
  childNodes: LiteChild[] = [];
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, Array<(ev: Event) => void>>();
  private readonly styleObj: Record<string, unknown> = createStyleMock();
  readonly dataset: Record<string, string>;
  readonly classList: LiteClassList;
  disabled = false;
  value = "";
  type = "";
  title = "";
  alt = "";
  width = 0;
  height = 0;
  clientWidth = 0;
  clientHeight = 0;
  scrollTop = 0;
  scrollLeft = 0;
  hidden = false;

  constructor(tag: string, isSvg = false) {
    this.tagName = isSvg ? tag : tag.toUpperCase();
    this.classList = new LiteClassList(this);
    this.dataset = new Proxy({} as Record<string, string>, {
      get: (_target, prop: string) => this.attrs.get(`data-${camelToDash(prop)}`),
      set: (_target, prop: string, val: string) => {
        this.attrs.set(`data-${camelToDash(prop)}`, String(val));
        return true;
      },
      deleteProperty: (_target, prop: string) => {
        this.attrs.delete(`data-${camelToDash(prop)}`);
        return true;
      }
    });
  }

  get style(): Record<string, unknown> { return this.styleObj; }
  set style(rawCss: unknown) { if (typeof rawCss === "string") this.styleObj.cssText = rawCss; }
  get id(): string { return this.attrs.get("id") ?? ""; }
  set id(val: string) { this.setAttribute("id", val); }
  get className(): string { return this.attrs.get("class") ?? ""; }
  set className(val: string) { this.setAttribute("class", val); }
  get src(): string { return this.attrs.get("src") ?? ""; }
  set src(val: string) { this.setAttribute("src", val); }
  get children(): LiteElement[] {
    return this.childNodes.filter((item): item is LiteElement => item.nodeType === 1);
  }
  get isConnected(): boolean {
    let cur: LiteElement | null = this;
    while (cur.parentElement) cur = cur.parentElement;
    return cur.tagName === "HTML" || cur.tagName === "BODY";
  }

  setAttribute(name: string, val: string): void { this.attrs.set(name, String(val)); }
  getAttribute(name: string): string | null { return this.attrs.get(name) ?? null; }
  hasAttribute(name: string): boolean { return this.attrs.has(name); }
  removeAttribute(name: string): void { this.attrs.delete(name); }

  appendChild<TChild extends LiteChild>(child: TChild): TChild {
    child.remove();
    child.parentElement = this;
    this.childNodes.push(child);
    return child;
  }

  append(...nodes: Array<LiteChild | string>): void {
    for (const item of nodes) {
      this.appendChild(typeof item === "string" ? new LiteTextNode(item) : item);
    }
  }

  replaceChildren(...nodes: Array<LiteChild | string>): void {
    for (const oldChild of [...this.childNodes]) oldChild.remove();
    this.append(...nodes);
  }

  insertBefore<TChild extends LiteChild>(newNode: TChild, refNode: LiteChild | null): TChild {
    newNode.remove();
    newNode.parentElement = this;
    const idx = refNode ? this.childNodes.indexOf(refNode) : -1;
    if (idx >= 0) this.childNodes.splice(idx, 0, newNode);
    else this.childNodes.push(newNode);
    return newNode;
  }

  removeChildNode(child: LiteChild): void {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) this.childNodes.splice(idx, 1);
    child.parentElement = null;
  }

  remove(): void { this.parentElement?.removeChildNode(this); }

  replaceWith(replacement: LiteChild): void {
    if (!this.parentElement) return;
    const hostParent = this.parentElement;
    const idx = hostParent.childNodes.indexOf(this);
    if (idx < 0) return;
    replacement.remove();
    replacement.parentElement = hostParent;
    hostParent.childNodes.splice(idx, 1, replacement);
    this.parentElement = null;
  }

  get textContent(): string {
    return this.childNodes.map((nodeItem) => nodeItem.textContent).join("");
  }

  set textContent(nextText: string) {
    this.childNodes = nextText ? [Object.assign(new LiteTextNode(nextText), { parentElement: this })] : [];
  }

  get innerHTML(): string {
    return this.childNodes
      .map((child) => (child.nodeType === 3 ? child.nodeValue : child.outerHTML))
      .join("");
  }

  set innerHTML(markup: string) {
    this.childNodes = [];
    parseHtmlIntoElement(this, markup);
  }

  get outerHTML(): string {
    const lowTag = this.tagName.toLowerCase();
    const attrStr = Array.from(this.attrs.entries())
      .map(([attrKey, attrVal]) => ` ${attrKey}="${attrVal}"`)
      .join("");
    if (VOID_HTML_TAGS.has(lowTag)) return `<${lowTag}${attrStr}>`;
    return `<${lowTag}${attrStr}>${this.innerHTML}</${lowTag}>`;
  }

  addEventListener(eventType: string, handler: (ev: Event) => void, opts?: { once?: boolean } | boolean): void {
    const wrapped =
      typeof opts === "object" && opts?.once
        ? (ev: Event): void => { this.removeEventListener(eventType, wrapped); handler(ev); }
        : handler;
    const list = this.listeners.get(eventType) ?? [];
    list.push(wrapped);
    this.listeners.set(eventType, list);
  }

  removeEventListener(eventType: string, handler: (ev: Event) => void): void {
    const list = this.listeners.get(eventType);
    if (list) this.listeners.set(eventType, list.filter((fn) => fn !== handler));
  }

  dispatchEvent(ev: Event): boolean {
    for (const handler of [...(this.listeners.get(ev.type) ?? [])]) handler(ev);
    return !ev.defaultPrevented;
  }

  querySelectorAll(selector: string): LiteElement[] {
    const matched: LiteElement[] = [];
    const walk = (nodeItem: LiteElement): void => {
      for (const childEl of nodeItem.children) {
        if (matchesSelectorChain(childEl, selector)) matched.push(childEl);
        walk(childEl);
      }
    };
    walk(this);
    return matched;
  }

  querySelector(selector: string): LiteElement | null { return this.querySelectorAll(selector)[0] ?? null; }
  matches(selector: string): boolean { return matchesSelectorChain(this, selector); }
  contains(other: LiteChild | null): boolean {
    let cur: LiteChild | null = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }
  closest(selector: string): LiteElement | null {
    let cur: LiteElement | null = this;
    while (cur) {
      if (matchesSelectorChain(cur, selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }
  getBoundingClientRect(): DOMRect {
    return { left: 20, top: 20, width: 120, height: 32, right: 140, bottom: 52, x: 20, y: 20, toJSON: () => ({}) };
  }
  getContext(): Record<string, unknown> {
    return {
      font: "", fillStyle: "", strokeStyle: "", lineWidth: 1, textAlign: "left",
      measureText: (txt: string) => ({ width: txt.length * 8, actualBoundingBoxAscent: 10, actualBoundingBoxDescent: 3 }),
      clearRect: () => undefined, fillRect: () => undefined, strokeRect: () => undefined, fillText: () => undefined,
      beginPath: () => undefined, moveTo: () => undefined, lineTo: () => undefined, stroke: () => undefined,
      save: () => undefined, restore: () => undefined, translate: () => undefined, rotate: () => undefined
    };
  }
  focus(): void {}
  select(): void {}
  click(): void { this.dispatchEvent(new Event("click")); }
}

function parseAttributesOntoElement(el: LiteElement, rawAttrChunk: string): void {
  const attrPairRe = /([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  for (const match of rawAttrChunk.matchAll(attrPairRe)) {
    const attrName = match[1]!;
    const attrVal = match[2] ?? match[3] ?? match[4] ?? "";
    el.setAttribute(attrName, attrVal);
    if (attrName.startsWith("data-")) {
      el.dataset[dashToCamel(attrName.slice(5))] = attrVal;
    } else if (attrName === "value") {
      el.value = attrVal;
    }
  }
}

function parseHtmlIntoElement(root: LiteElement, html: string): void {
  if (!html) return;
  const tokenRe = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9_-]+)\s*>|<([a-zA-Z0-9_-]+)([^>]*?)(\/?)>|([^<]+)/g;
  const stack: LiteElement[] = [root];
  for (const token of html.matchAll(tokenRe)) {
    const curParent = stack[stack.length - 1] ?? root;
    if (token[1]) {
      if (stack.length > 1) stack.pop();
    } else if (token[2]) {
      const tag = token[2];
      const childEl = new LiteElement(tag, tag.toLowerCase() === "svg" || curParent.tagName.toLowerCase() === "svg");
      parseAttributesOntoElement(childEl, token[3] ?? "");
      curParent.appendChild(childEl);
      if (!token[4] && !VOID_HTML_TAGS.has(tag.toLowerCase())) {
        stack.push(childEl);
      }
    } else if (token[5]) {
      curParent.appendChild(new LiteTextNode(token[5]));
    }
  }
}

function createMockWindowGlobal(): Record<string, unknown> {
  const winListeners = new Map<string, Array<(ev: Event) => void>>();
  return {
    innerWidth: 1280,
    innerHeight: 800,
    location: { search: "", href: "http://localhost/" },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    setInterval: globalThis.setInterval.bind(globalThis),
    clearInterval: globalThis.clearInterval.bind(globalThis),
    getSelection: () => ({ rangeCount: 0, toString: () => "" }),
    getComputedStyle: () =>
      new Proxy(
        {
          display: "block", fontSize: "16px", fontFamily: "Calibri", fontWeight: "400", fontStyle: "normal",
          whiteSpace: "normal", textDecorationLine: "", color: "#1f2329", backgroundColor: "transparent", textAlign: "left",
          lineHeight: "24px", paddingLeft: "0px", paddingRight: "0px", paddingTop: "0px", paddingBottom: "0px"
        } as Record<string, string>,
        { get: (target, prop: string) => target[prop] ?? "0px" }
      ),
    addEventListener: (evName: string, fn: (ev: Event) => void) => {
      winListeners.set(evName, [...(winListeners.get(evName) ?? []), fn]);
    },
    removeEventListener: (evName: string, fn: (ev: Event) => void) => {
      winListeners.set(evName, (winListeners.get(evName) ?? []).filter((item) => item !== fn));
    },
    dispatchEvent: (ev: Event) => {
      for (const fn of winListeners.get(ev.type) ?? []) fn(ev);
      return true;
    }
  };
}

class LiteDomRect {
  readonly right: number;
  readonly bottom: number;
  readonly x: number;
  readonly y: number;
  constructor(
    public readonly left = 0,
    public readonly top = 0,
    public readonly width = 0,
    public readonly height = 0
  ) {
    this.right = left + width;
    this.bottom = top + height;
    this.x = left;
    this.y = top;
  }
  toJSON(): Record<string, number> { return { x: this.x, y: this.y, width: this.width, height: this.height }; }
}

class LiteNoopObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
  takeRecords(): unknown[] { return []; }
}

function installLiteDomGlobals(): void {
  const htmlRoot = new LiteElement("html");
  const headEl = htmlRoot.appendChild(new LiteElement("head"));
  const bodyEl = htmlRoot.appendChild(new LiteElement("body"));
  const storageMap = new Map<string, string>();
  const docMock = {
    documentElement: htmlRoot, head: headEl, body: bodyEl, activeElement: bodyEl, title: "",
    createElement: (tag: string) => new LiteElement(tag, false),
    createElementNS: (_ns: string, tag: string) => new LiteElement(tag, true),
    createTextNode: (txt: string) => new LiteTextNode(txt),
    createTreeWalker: () => ({ nextNode: () => null }),
    getElementById: (targetId: string) => htmlRoot.querySelector(`#${targetId}`),
    querySelector: (sel: string) => htmlRoot.querySelector(sel),
    querySelectorAll: (sel: string) => htmlRoot.querySelectorAll(sel),
    addEventListener: () => undefined, removeEventListener: () => undefined
  };
  Object.assign(globalThis, {
    HTMLElement: LiteElement, HTMLButtonElement: LiteElement, HTMLInputElement: LiteElement,
    HTMLSelectElement: LiteElement, HTMLTextAreaElement: LiteElement, HTMLTableCellElement: LiteElement,
    HTMLCanvasElement: LiteElement, Element: LiteElement, DOMRect: LiteDomRect,
    NodeFilter: { SHOW_ELEMENT: 1, SHOW_TEXT: 4 }, MutationObserver: LiteNoopObserver, ResizeObserver: LiteNoopObserver,
    document: docMock, window: createMockWindowGlobal(),
    localStorage: {
      getItem: (key: string) => storageMap.get(key) ?? null,
      setItem: (key: string, val: string) => { storageMap.set(key, String(val)); },
      removeItem: (key: string) => { storageMap.delete(key); }
    }
  });
}

function makeSampleRibbonControl(overrides: Partial<UiRibbonControl> = {}): UiRibbonControl {
  return {
    id: "Bold", xmlTag: "button", nativeCmd: "Bold", idMso: "Bold", controlType: "button",
    label: "Bold", rawText: "Bold", iconName: "bold", iconUrl: "/reverse/01_ui_icons/missing_bold.svg",
    rbHotKey: "B", shortcutHint: "Ctrl+B", fontSizeList: [], targetModule: "writer", subItems: [],
    ...overrides
  };
}

function makeMinimalRibbonShell(controls: UiRibbonControl[]): ComponentRibbonShell {
  return {
    component: "writer",
    quickAccessToolbar: [{ id: "Save", label: "保存", iconUrl: "/reverse/qat/save.svg", shortcut: "⌘S" }],
    ribbonTabs: [
      {
        id: "CT_Home", xmlTag: "tab", title: "开始",
        isContextual: false, contextId: "", contextColor: "",
        groups: [{ id: "RB_TestGroup", xmlTag: "group", title: "常用", rawTitle: "常用", iconUrl: "", controls }]
      }
    ]
  } as unknown as ComponentRibbonShell;
}

function makeMinimalShellBundle(): ShellBundle {
  const emptyShell = makeMinimalRibbonShell([]);
  return {
    components: {
      writer: emptyShell,
      et: { ...emptyShell, component: "et" },
      wpp: { ...emptyShell, component: "wpp" },
      pdf: { ...emptyShell, component: "pdf" }
    }
  } as unknown as ShellBundle;
}

function createMockDocSpaceFile(canDownload: boolean): FileEntry {
  return {
    id: "file-r15-16", folderId: "folder-vdr-1", rootRoomId: "room-vdr-1", rootRoomType: "virtual_data_room",
    title: "机密尽调报告.docx", ext: ".docx",
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    componentKind: "writer", sizeBytes: 1024, currentVersion: 2, versionGroup: 1,
    createdBy: "user-1", updatedBy: "user-1", createdAt: "2026-11-25T00:00:00Z", updatedAt: "2026-11-25T00:00:00Z",
    capabilities: { canDownload, canEditExisting: true, canCreateContent: false, canManageAcl: false, canDelete: false }
  } as unknown as FileEntry;
}

function createMockOpenConfig(allowDownload: boolean, overrides: Partial<EditorOpenConfig> = {}): EditorOpenConfig {
  return {
    fileId: "file-r15-16", title: "机密尽调报告.docx", componentKind: "writer",
    currentVersion: 2, versionGroup: 1, docKey: "doc-r15-16-v2", mode: "edit",
    isQuotaDegradedReadOnly: false, isLockedByOther: false, isCustomFilterMode: false,
    permissions: {
      edit: true, download: allowDownload, print: allowDownload, copy: allowDownload,
      review: true, comment: true, fillForms: true, modifyFilter: true, modifyContentControl: true, protect: false
    },
    ...overrides
  };
}

function createMockApiClient(accessToken = "tok-member", failSave = true): DocSpaceApiClient {
  return {
    getAccessToken: () => accessToken,
    getExternalLinkCredentials: () => ({ linkToken: accessToken ? "" : "ext-link-token", linkPasswordToken: "" }),
    downloadFileBytesForEditor: async () => new TextEncoder().encode("DOCSPACE_INITIAL_DOCUMENT_V1:writer"),
    openEditorSession: async () => createMockOpenConfig(false),
    request: async (_method: string, reqPath: string) => {
      if (failSave && reqPath.includes("/callback")) {
        throw new Error("Simulated network callback failure");
      }
      return {};
    }
  } as unknown as DocSpaceApiClient;
}

function countNonBlankCodeLines(sourceFile: ts.SourceFile, nodeItem: ts.Node): number {
  const fullText = sourceFile.getFullText();
  const bodySlice = fullText.slice(nodeItem.getStart(sourceFile), nodeItem.getEnd());
  const strippedComments = bodySlice
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split(/\r?\n/)
    .map((lineText) => lineText.replace(/\/\/.*$/, "").trim())
    .filter((lineText) => lineText.length > 0);
  return Math.max(0, strippedComments.length - 2);
}

interface AstQualityViolation {
  file: string;
  line: number;
  detail: string;
}

function inspectSingleFunctionNode(
  relPath: string,
  sourceFile: ts.SourceFile,
  fnNode: ts.FunctionLikeDeclarationBase,
  violations: AstQualityViolation[]
): void {
  if (!fnNode.body) return;
  const lineNo = sourceFile.getLineAndCharacterOfPosition(fnNode.getStart(sourceFile)).line + 1;
  const effectiveLines = countNonBlankCodeLines(sourceFile, fnNode.body);
  if (effectiveLines > 40) {
    violations.push({ file: relPath, line: lineNo, detail: `Function body ${effectiveLines} lines > 40` });
  }
  for (const param of fnNode.parameters) {
    if (ts.isIdentifier(param.name)) {
      const paramName = param.name.text;
      if (paramName.length === 1 && !["i", "j", "k", "_"].includes(paramName)) {
        violations.push({ file: relPath, line: lineNo, detail: `Single-letter param '${paramName}'` });
      }
    }
  }
}

function scanSourceFileQualityViolations(
  fsMod: NodeFsSubset,
  pathMod: NodePathSubset,
  workspaceRoot: string,
  relPath: string
): AstQualityViolation[] {
  const absPath = pathMod.join(workspaceRoot, relPath);
  const codeText = fsMod.readFileSync(absPath, "utf8");
  const sourceFile = ts.createSourceFile(absPath, codeText, ts.ScriptTarget.Latest, true);
  const violations: AstQualityViolation[] = [];
  const visitNode = (curNode: ts.Node): void => {
    const lineNo = sourceFile.getLineAndCharacterOfPosition(curNode.getStart(sourceFile)).line + 1;
    if (curNode.kind === ts.SyntaxKind.AnyKeyword) {
      violations.push({ file: relPath, line: lineNo, detail: "Forbidden 'any' type keyword" });
    }
    if (ts.isCatchClause(curNode) && curNode.block.statements.length === 0) {
      violations.push({ file: relPath, line: lineNo, detail: "Empty catch block" });
    }
    if (ts.isVariableDeclaration(curNode) && ts.isIdentifier(curNode.name)) {
      const varName = curNode.name.text;
      if (varName.length === 1 && !["i", "j", "k"].includes(varName)) {
        violations.push({ file: relPath, line: lineNo, detail: `Single-letter variable '${varName}'` });
      }
    }
    if (
      ts.isFunctionDeclaration(curNode) ||
      ts.isMethodDeclaration(curNode) ||
      ts.isConstructorDeclaration(curNode) ||
      ts.isArrowFunction(curNode) ||
      ts.isFunctionExpression(curNode)
    ) {
      inspectSingleFunctionNode(relPath, sourceFile, curNode, violations);
    }
    ts.forEachChild(curNode, visitNode);
  };
  visitNode(sourceFile);
  if (/\bwindow\.(?:prompt|confirm|alert)\s*\(/.test(codeText) && !relPath.endsWith(".test.ts")) {
    violations.push({ file: relPath, line: 1, detail: "Forbidden window.prompt/confirm/alert" });
  }
  return violations;
}

function buildSamplePdfFormPage(fieldKey: string, fieldVal: string, noteLabel?: string): Record<string, unknown> {
  const strokes: Array<Record<string, unknown>> = [
    { tool: "freetext", subVariant: "form_field", formFieldKey: fieldKey, formFieldValue: fieldVal, points: [{ x: 100, y: 240 }] }
  ];
  if (noteLabel) {
    strokes.push({ tool: "note", labelText: noteLabel, points: [{ x: 220, y: 640 }] });
  }
  return { pageTitle: "FormPage", bodyHtml: "", plainParagraphs: [], tableRows: [], strokes };
}

const NATIVE_FETCH = globalThis.fetch;

beforeEach(() => {
  installLiteDomGlobals();
  globalThis.fetch = vi.fn(
    async () => new Response(JSON.stringify({ success: true, data: { initialized: true } }), { status: 200 })
  ) as typeof fetch;
});

afterEach(async () => {
  unmountActiveWriterCanvas();
  await closeActiveDocSpaceEditorSession(false);
  closeActiveRibbonPopup();
  closeOfficialUiFloatingMenus();
  closeOmathFloatingPopups();
  globalThis.fetch = NATIVE_FETCH;
});

it("R15-14a: maps semantic command keywords to crisp 16x16/24x24 currentColor inline SVGs and replaces broken <img>", () => {
  const expectedPairs: ReadonlyArray<readonly [string, string]> = [
    ["FileSave", "save"], ["Undo", "undo"], ["Redo", "redo"], ["Cut", "cut"], ["Copy", "copy"],
    ["sp_Paste", "paste"], ["FormatPainter", "painter"], ["Bold", "bold"], ["Italic", "italic"],
    ["Underline", "underline"], ["FontSize", "font"], ["FontColor", "color"], ["FormatAlignCenter", "align"],
    ["DocerBullets", "list"], ["InsertTable", "table"], ["InsertPicture", "image"], ["InsertShape", "shape"],
    ["InsertChart", "chart"], ["InsertComment", "comment"], ["EquationInsert", "equation"], ["sp_Find", "find"],
    ["PageSetup", "page"], ["NewSlide", "slide"], ["ZoomIn", "zoom"], ["FileExportPdf", "pdf"],
    ["InsertStamp", "stamp"], ["DigitalSignature", "sign"], ["LockDocument", "lock"], ["PlaySlideShow", "play"],
    ["UnknownCustomPluginXyz", "generic"]
  ];
  for (const [hintText, expectedCat] of expectedPairs) {
    expect(resolveOfficeIconCategory(hintText)).toBe(expectedCat);
  }
  const largeSvg = createInlineOfficeSvgIcon({ commandId: "Save", sizePx: 24 });
  expect(largeSvg.getAttribute("stroke")).toBe("currentColor");
  expect(largeSvg.getAttribute("width")).toBe("24");
  expect(largeSvg.textContent).toBe("");

  const hostDiv = document.createElement("div");
  const brokenImg = createOfficeIconNode({ iconUrl: "/reverse/missing/save.svg", commandId: "Save", sizePx: 16 });
  hostDiv.appendChild(brokenImg);
  brokenImg.dispatchEvent(new Event("error"));
  expect(hostDiv.querySelector("img")).toBeNull();
  expect(hostDiv.querySelector('svg[data-wo-svg-icon="save"]')).not.toBeNull();
});

it("R15-14b: wires inline SVG fallback into Ribbon, ShellHeader QAT, and RibbonPopupMenu", () => {
  const shell = makeMinimalRibbonShell([
    makeSampleRibbonControl({ id: "Bold", iconUrl: "/reverse/01/missing_b.svg" }),
    makeSampleRibbonControl({ id: "Save", label: "保存", iconUrl: "" })
  ]);
  const ribbonEl = renderRibbon(shell, "CT_Home", {
    onSelectRibbonTab: () => undefined,
    onExecuteCommand: () => undefined,
    onExecuteFileAction: () => undefined
  });
  document.body.appendChild(ribbonEl);
  ribbonEl.querySelector("img")?.dispatchEvent(new Event("error"));
  expect(ribbonEl.querySelectorAll("img").length).toBe(0);
  expect(ribbonEl.querySelectorAll("svg.wo-inline-svg-icon").length).toBeGreaterThanOrEqual(2);

  const headerEl = renderShellHeader(
    [{ tabId: "doc-wo-1", title: "Demo.docx", kind: "writer", isModified: false }],
    "doc-wo-1",
    shell.quickAccessToolbar,
    false,
    {
      onSelectDocTab: () => undefined,
      onCloseDocTab: () => undefined,
      onCreateNewComponentTab: () => undefined,
      onToggleMacroDrawer: () => undefined,
      onTriggerQatCommand: () => undefined
    }
  );
  document.body.appendChild(headerEl);
  headerEl.querySelector(".shell-qat-btn img")?.dispatchEvent(new Event("error"));
  expect(headerEl.querySelector(".shell-qat-btn svg")).not.toBeNull();

  showFileDropdownMenu(headerEl, () => undefined, "writer");
  expect(document.querySelector("#wo-active-popup-menu svg.wo-inline-svg-icon")).not.toBeNull();
  const subCtrl = makeSampleRibbonControl({
    id: "CustomSubMenu",
    subItems: [{ id: "Paste", label: "粘贴", iconUrl: "/reverse/missing_paste.svg", shortcut: "" }]
  });
  showControlSubmenuPopup(headerEl, subCtrl, () => undefined);
  document.querySelector("#wo-active-popup-menu img")?.dispatchEvent(new Event("error"));
  expect(document.querySelector('#wo-active-popup-menu svg[data-wo-svg-icon="paste"]')).not.toBeNull();
});

it("R15-14c: replaces broken icons in UiEntriesContextMenuEngine and WoOmathEquationEngine", async () => {
  const origFetch = globalThis.fetch;
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
    if (String(input).includes("wo_omath_gallery.json")) {
      const payload = {
        totalUnpackedOmathAssets: 1,
        mathFonts: [],
        galleries: {
          EquationFractionGallery: {
            controlId: "EquationFractionGallery",
            folderName: "frac",
            title: "分式",
            count: 1,
            items: [{ itemId: "frac_1", title: "分式 1", svgUrl: "/reverse/missing_frac.svg", svgDataUri: "", latex: "\\frac{a}{b}", linearDisplay: "a/b" }]
          }
        },
        symbolPalettes: {}
      };
      return new Response(JSON.stringify(payload), { status: 200 });
    }
    return new Response("Not found", { status: 404 });
  }) as typeof fetch;
  try {
    const anchor = document.createElement("button");
    document.body.appendChild(anchor);
    showOfficialUiContextMenu("wo_text", 40, 40, () => undefined);
    showOfficialUiFloatBar(anchor.getBoundingClientRect(), "12", () => undefined);
    showOfficialOmathGalleryPopup(anchor, "EquationFractionGallery", () => undefined);
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(document.querySelector("#wo-ui-official-context-menu svg.wo-inline-svg-icon")).not.toBeNull();
    expect(document.querySelector("#wo-ui-official-floatbar svg.wo-inline-svg-icon")).not.toBeNull();
    document.querySelector("#wo-omath-gallery-popup img")?.dispatchEvent(new Event("error"));
    expect(document.querySelector('#wo-omath-gallery-popup svg[data-wo-svg-icon="equation"]')).not.toBeNull();
  } finally {
    globalThis.fetch = origFetch;
  }
});

it("R15-14d: copies referenced /reverse/...svg assets in Vite closeBundle helper and validates CSS local() fonts", async () => {
  const { fsMod, pathMod, osMod, viteMod, workspaceRoot } = await loadTestNodeTooling();
  const tmpRoot = fsMod.mkdtempSync(pathMod.join(osMod.tmpdir(), "office-r15-vite-"));
  try {
    const outWebDir = pathMod.join(tmpRoot, "dist", "web");
    fsMod.mkdirSync(outWebDir, { recursive: true });
    fsMod.mkdirSync(pathMod.join(tmpRoot, "public"), { recursive: true });
    fsMod.writeFileSync(pathMod.join(tmpRoot, "dist", "shell_bundle.json"), '{"iconUrl":"/reverse/01_icons/save.svg"}');
    fsMod.writeFileSync(pathMod.join(tmpRoot, "public", "wo_entries_context_menus.json"), '{"iconUrl":"/reverse/02_ctx/copy.svg"}');

    expect(viteMod.extractReverseSvgRelativePaths('"/reverse/01_icons/save.svg"')).toEqual(["reverse/01_icons/save.svg"]);
    expect(viteMod.bundleReferencedReverseSvgIcons(tmpRoot, outWebDir)).toBe(0);

    const revIconA = pathMod.join(tmpRoot, "reverse", "01_icons", "save.svg");
    const revIconB = pathMod.join(tmpRoot, "reverse", "02_ctx", "copy.svg");
    fsMod.mkdirSync(pathMod.dirname(revIconA), { recursive: true });
    fsMod.mkdirSync(pathMod.dirname(revIconB), { recursive: true });
    fsMod.writeFileSync(revIconA, "<svg id='save'/>");
    fsMod.writeFileSync(revIconB, "<svg id='copy'/>");
    expect(viteMod.bundleReferencedReverseSvgIcons(tmpRoot, outWebDir)).toBe(2);
    expect(fsMod.existsSync(pathMod.join(outWebDir, "reverse", "01_icons", "save.svg"))).toBe(true);
    expect(fsMod.existsSync(pathMod.join(outWebDir, "reverse", "02_ctx", "copy.svg"))).toBe(true);
  } finally {
    fsMod.rmSync(tmpRoot, { recursive: true, force: true });
  }

  const shellCss = fsMod.readFileSync(pathMod.join(workspaceRoot, "src/styles/shell.css"), "utf8");
  expect(shellCss).toContain('local("SimSun"), local("Songti SC")');
  const fontFaceBlocks = shellCss.match(/@font-face\s*\{[\s\S]*?\}/g) ?? [];
  expect(fontFaceBlocks.length).toBeGreaterThanOrEqual(6);
  for (const blockText of fontFaceBlocks) {
    if (blockText.includes("/reverse/08_engine_data_themes_fonts_dicts/fonts/")) {
      expect(blockText).toMatch(/src:\s*local\(/);
    }
  }
});

it("R15-16: hides backup/copy buttons in save-failure & conflict modals and hard-blocks downloadLocalEmergencyBackup", async () => {
  const toasts: string[] = [];
  const exportSpy = vi.fn(async () => btoa("secret-doc-bytes"));
  const bridge: EditorHostKernelBridge = {
    openFileBytesInKernel: async () => undefined,
    exportActiveDocumentBase64: exportSpy,
    hasMeaningfulChanges: () => true,
    hasLocalUserEdits: () => true,
    applyRemoteDeltaToKernel: () => undefined,
    closeBoundHostTab: () => undefined,
    showToast: (msg) => toasts.push(msg)
  };
  const ctrl = new DocSpaceEditorSessionController(
    createMockDocSpaceFile(false),
    createMockOpenConfig(false),
    createMockApiClient("", true),
    bridge
  );
  await ctrl.start();
  expect(ctrl.canDownloadLocalBackup()).toBe(false);

  ctrl.markLocalDocumentEdited();
  await ctrl.closeSessionAndReturnToSpace(true);
  const failButtons = Array.from(document.querySelectorAll("#ds-save-failure-recovery-modal button")).map((el) => el.textContent ?? "");
  expect(failButtons.length).toBe(2);
  expect(failButtons.some((txt) => txt.includes("备份") || txt.includes("Backup"))).toBe(false);

  (ctrl as unknown as { handleCollabMessage: (msg: Record<string, unknown>) => void }).handleCollabMessage({
    type: "collab:reload_version",
    currentVersion: 5,
    versionGroup: 1
  });
  const conflictButtons = Array.from(document.querySelectorAll("#ds-collab-version-conflict-modal button")).map((el) => el.textContent ?? "");
  expect(conflictButtons.length).toBe(2);
  expect(conflictButtons.some((txt) => txt.includes("副本") || txt.includes("Copy"))).toBe(false);

  exportSpy.mockClear();
  toasts.length = 0;
  await ctrl.downloadLocalEmergencyBackup();
  expect(exportSpy).not.toHaveBeenCalled();
  expect(toasts.length).toBeGreaterThan(0);
  ctrl.dispose();
});

it("R15-17: rebuilds physical /Pages tree when deleting/pasting/reversing/merging pages and remaps bookmarks", async () => {
  const rawOriginalBytes = serializePagesSubsetToPdf14Bytes(
    [
      { pageTitle: "Page Alpha", bodyHtml: "<p>Public Intro</p>", plainParagraphs: ["Public Intro"], tableRows: [], strokes: [] },
      { pageTitle: "Page Secret", bodyHtml: "<p>TOP SECRET REDACTED</p>", plainParagraphs: ["TOP SECRET REDACTED"], tableRows: [], strokes: [] },
      { pageTitle: "Page Omega", bodyHtml: "<p>Final Conclusion</p>", plainParagraphs: ["Final Conclusion"], tableRows: [], strokes: [] }
    ],
    0,
    ""
  );
  loadExtractedPdfPagesIntoStore(await extractRealPdfPagesFromBinary(rawOriginalBytes, "three.pdf"));
  addPdfFreeTextAnnotation(0, 0.2, 0.2, "Annot only");
  expect(new TextDecoder("latin1").decode(exportAnnotatedPdfBytes(rawOriginalBytes))).toContain("/WoIncrementalAnnotations");

  applyCommandToPdfZoom(100, "AddBookmark");
  applyCommandToPdfZoom(100, "Start_NextPage");
  applyCommandToPdfZoom(100, "AddBookmark");
  applyCommandToPdfZoom(100, "Start_NextPage");
  applyCommandToPdfZoom(100, "AddBookmark");
  expect(getPdfBookmarksSnapshot().map((bm) => bm.pageIdx)).toEqual([0, 1, 2]);

  applyCommandToPdfZoom(100, "Start_Previous");
  applyCommandToPdfZoom(100, "PageDelete");
  expect(getPdfBookmarksSnapshot().map((bm) => bm.pageIdx)).toEqual([0, 1]);

  const rebuiltAfterDelete = exportAnnotatedPdfBytes(rawOriginalBytes);
  const rebuiltText = new TextDecoder("latin1").decode(rebuiltAfterDelete);
  expect(rebuiltText).not.toContain("/WoIncrementalAnnotations");
  expect(rebuiltText).toContain("/Type /Pages /Kids [8 0 R 10 0 R] /Count 2");
  expect(JSON.stringify(await extractRealPdfPagesFromBinary(rebuiltAfterDelete, "out.pdf"))).not.toContain("TOP SECRET REDACTED");

  applyCommandToPdfZoom(100, "Start_Previous");
  applyCommandToPdfZoom(100, "PageCopy");
  applyCommandToPdfZoom(100, "PagePaste");
  expect(getPdfBookmarksSnapshot().map((bm) => bm.pageIdx)).toEqual([0, 2]);
  applyCommandToPdfZoom(100, "ReversePage");
  expect(getPdfBookmarksSnapshot().map((bm) => bm.pageIdx)).toEqual([2, 0]);
  appendMergedPdfPages([{ pageTitle: "Merged Tail", bodyHtml: "<p>Tail</p>", plainParagraphs: ["Tail"], tableRows: [], strokes: [] }]);
  expect((await extractRealPdfPagesFromBinary(exportAnnotatedPdfBytes(rawOriginalBytes), "m.pdf")).length).toBe(4);
});

it("R15-24: uses symmetric hit-box for signature/stamp, never pops tail stroke on miss, and unrotates scaled pointer", () => {
  const strokes: PdfStrokeRecord[] = [
    { tool: "signature", points: [{ x: 300, y: 400 }], labelText: "张三签批" },
    { tool: "stamp", points: [{ x: 500, y: 600 }], labelText: "已核验" },
    { tool: "note", points: [{ x: 100, y: 120 }], labelText: "末尾无关便签" }
  ];
  expect(isPointHittingPdfStroke(strokes[0]!, { x: 240, y: 400 })).toBe(true);
  expect(isPointHittingPdfStroke(strokes[0]!, { x: 360, y: 400 })).toBe(true);
  expect(isPointHittingPdfStroke(strokes[1]!, { x: 445, y: 600 })).toBe(true);
  expect(isPointHittingPdfStroke(strokes[1]!, { x: 555, y: 600 })).toBe(true);

  expect(deleteSinglePdfStrokeAtPoint(strokes, { x: 720, y: 980 })).toBe(-1);
  expect(strokes.length).toBe(3);
  expect(deleteSinglePdfStrokeAtPoint(strokes, { x: 448, y: 600 })).toBe(1);
  expect(strokes.map((st) => st.tool)).toEqual(["signature", "note"]);

  const canvasEl = Object.assign(document.createElement("canvas"), { width: 800, height: 1000 });
  vi.spyOn(canvasEl, "getBoundingClientRect").mockReturnValue({
    left: 100, top: 50, width: 1500, height: 1200, right: 1600, bottom: 1250, x: 100, y: 50, toJSON: () => ({})
  });
  const centerPt = mapClientToRotatedCanvasPt({ clientX: 850, clientY: 650, offsetX: 0, offsetY: 0 }, canvasEl, 90);
  expect(centerPt.x).toBeCloseTo(400, 1);
  expect(centerPt.y).toBeCloseTo(500, 1);
  const shiftedPt = mapClientToRotatedCanvasPt({ clientX: 850, clientY: 800, offsetX: 0, offsetY: 0 }, canvasEl, 90);
  expect(shiftedPt.x).toBeCloseTo(500, 1);
  expect(shiftedPt.y).toBeCloseTo(500, 1);
});

it("R15-18: deduplicates duplicate PDF formFieldKey values across pages and restores multi-page drafts in place", () => {
  const filledPages = [
    buildSamplePdfFormPage("签名", "甲方代表"),
    buildSamplePdfFormPage("签名", "乙方代表", "第二页备注批注")
  ];
  const sourceRecord: PerTabDocumentRecord = {
    tabId: "pdf-form-1",
    pdfState: { activePageIdx: 0, rotationDeg: 0, toolMode: "hand", rawIframe: false, pagesJson: JSON.stringify(filledPages) }
  };
  const collected: Record<string, string> = {};
  const order: string[] = [];
  collectPdfFormFieldsIntoMap(sourceRecord, false, collected, order);
  expect(order).toEqual(["签名", "签名_2", "Note_2_2"]);
  expect(collected).toEqual({ 签名: "甲方代表", 签名_2: "乙方代表", Note_2_2: "第二页备注批注" });

  const blankTemplatePages = [
    buildSamplePdfFormPage("签名", "待填写"),
    buildSamplePdfFormPage("签名", "待填写", "初始备注")
  ];
  const targetRecord: PerTabDocumentRecord = {
    tabId: "pdf-form-2",
    pdfState: { activePageIdx: 0, rotationDeg: 0, toolMode: "hand", rawIframe: false, pagesJson: JSON.stringify(blankTemplatePages) }
  };
  expect(applyDraftFieldsIntoPdfRecord(collected, targetRecord)).toBe(true);
  const restored = JSON.parse(targetRecord.pdfState?.pagesJson ?? "[]") as Array<{ strokes: Array<Record<string, string>> }>;
  expect(restored[0]!.strokes.length).toBe(1);
  expect(restored[0]!.strokes[0]!.formFieldValue).toBe("甲方代表");
  expect(restored[1]!.strokes.length).toBe(2);
  expect(restored[1]!.strokes[0]!.formFieldValue).toBe("乙方代表");
  expect(restored[1]!.strokes[1]!.labelText).toBe("第二页备注批注");
  restorePdfTabSnapshot(undefined);
});

it("R15-19a: evaluates formulas & formats and preserves ET cell widgets during active editing", () => {
  const tableEl = document.createElement("table");
  tableEl.innerHTML = [
    "<tbody><tr>",
    '<td data-coord="A1"><div class="et-cf-databar" style="width:50%"></div>10</td>',
    '<td data-coord="A2"><span class="et-cf-icon">🟢</span><span class="et-cell-text">20</span></td>',
    '<td data-coord="B1"><svg class="et-sparkline"></svg><select class="et-dv-select"><option>OK</option></select></td>',
    '<td data-coord="C1"><input class="et-inline-cell-editor" value="editing..." /></td>',
    "</tr></tbody>"
  ].join("");
  document.body.appendChild(tableEl);

  const etState = createInitialEtState();
  etState.sheets[0]!.cells = { A1: "100", A2: "250", B1: "=SUM(A1:A2)", C1: "localDraft" };
  etState.sheets[0]!.styles = { B1: { numberFormat: "¥#,##0.00" } as Record<string, unknown> } as typeof etState.sheets[0]["styles"];
  refreshNonEditingEtDomCells(etState.sheets[0]!, "C1", etState);

  expect(tableEl.querySelector('td[data-coord="A1"] .et-cf-databar')).not.toBeNull();
  expect(tableEl.querySelector('td[data-coord="A1"]')?.textContent).toBe("100");
  expect(tableEl.querySelector('td[data-coord="A2"] .et-cf-icon')).not.toBeNull();
  expect(tableEl.querySelector('td[data-coord="B1"] svg.et-sparkline')).not.toBeNull();
  expect(tableEl.querySelector('td[data-coord="B1"] select.et-dv-select')).not.toBeNull();
  expect(tableEl.querySelector('td[data-coord="B1"]')?.textContent).toContain("¥350.00");
});

it("R15-19b: patches or clears local undo stack when receiving remote et.sheets sync", () => {
  const tabId = "tab-et-collab-r15";
  clearTabHistory(tabId);
  const baseRecord: PerTabDocumentRecord = {
    tabId,
    etState: {
      selectedCoord: "A1",
      selectionEndCoord: "A1",
      activeSheetIndex: 0,
      sheets: [{ sheetName: "Sheet1", cells: { A1: "oldLocal", B2: "" }, styles: {}, merges: {} }]
    }
  };
  pushTabUndoSnapshot(tabId, baseRecord);
  baseRecord.etState!.sheets[0]!.cells = { A1: "newLocal", B2: "" };
  const hooks: MainShellEditorHooks = {
    openComponentTab: () => ({ tabId, record: baseRecord }),
    getTabInfoById: () => ({ kind: "et", record: baseRecord, isActive: true }),
    closeTabSilently: () => undefined,
    rerenderShell: () => undefined,
    showToast: () => undefined
  };
  applyIncomingCollabDelta(hooks, tabId, "et.sheets", {
    sheets: [{ sheetName: "Sheet1", cells: { A1: "newLocal", B2: "PeerKeepMe" }, styles: {} }]
  });
  const undoneRec = performTabUndo(tabId, baseRecord);
  expect(undoneRec?.etState?.sheets[0]?.cells.A1).toBe("oldLocal");
  expect(undoneRec?.etState?.sheets[0]?.cells.B2).toBe("PeerKeepMe");
  pushTabUndoSnapshot(tabId, baseRecord);
  applyIncomingCollabDelta(hooks, tabId, "et.sheets", {
    sheets: [{ sheetName: "Sheet1", cells: {} }, { sheetName: "PeerSheet2", cells: {} }]
  });
  expect(getTabHistoryCounts(tabId).undoCount).toBe(0);
});

it("R15-28a: sanitizes imported .html payloads and escapes '&' before '<' and '>' for plain text files", () => {
  const dirtyHtml = '<h1>Report</h1><script>window.__xss=1</script><img src="x" onerror="alert(1)"><a href="javascript:evil()">Link</a>';
  const cleanedHtml = buildSafeImportedTextOrHtmlMarkup(dirtyHtml, "unsafe_import.html");
  expect(cleanedHtml).toContain("<h1>Report</h1>");
  expect(cleanedHtml).not.toContain("<script");
  expect(cleanedHtml).not.toContain("onerror");
  expect(cleanedHtml).not.toContain("javascript:");
  expect(buildSafeImportedTextOrHtmlMarkup("R&D <Budget> & Q4 > Q3\nLine 2", "notes.txt")).toBe(
    "<p>R&amp;D &lt;Budget&gt; &amp; Q4 &gt; Q3</p><p>Line 2</p>"
  );
});

it("R15-28b: blocks AI insert under restricted granular roles and sanitizes rich HTML in editable sessions", async () => {
  document.body.appendChild(Object.assign(document.createElement("div"), { id: "wo-app-root" }));
  const activeRecord: PerTabDocumentRecord = { tabId: "doc-wo-1", writerHtml: "<p>Initial</p>" };
  const hooks: MainShellEditorHooks = {
    openComponentTab: () => ({ tabId: "doc-wo-1", record: activeRecord }),
    getTabInfoById: () => ({ kind: "writer", record: activeRecord, isActive: true }),
    closeTabSilently: () => undefined,
    rerenderShell: () => undefined,
    showToast: () => undefined
  };
  const restrictedPatches: Array<Partial<EditorOpenConfig["permissions"]>> = [
    { edit: false, review: false, fillForms: false, modifyFilter: false, comment: true },
    { edit: false, review: false, fillForms: true, modifyFilter: false, comment: false },
    { edit: false, review: false, fillForms: false, modifyFilter: true, comment: false }
  ];
  for (const permPatch of restrictedPatches) {
    const cfg = createMockOpenConfig(true, {
      mode: "edit",
      isCustomFilterMode: Boolean(permPatch.modifyFilter),
      permissions: { ...createMockOpenConfig(true).permissions, ...permPatch }
    });
    await launchDocSpaceEditorSession(hooks, createMockDocSpaceFile(true), cfg, createMockApiClient("tok", false));
    expect(canInsertAiContentUnderActiveRole("writer").allowed).toBe(false);
    await closeActiveDocSpaceEditorSession(false);
  }
  const runtimeState = {
    bundle: makeMinimalShellBundle(),
    docTabs: [{ tabId: "doc-wo-1", title: "Draft.docx", kind: "writer" as const, isModified: false }],
    activeDocTabId: "doc-wo-1",
    activeRibbonTabByKind: {},
    contextualTabsByKind: {},
    recordsByTabId: { "doc-wo-1": activeRecord },
    isMacroDrawerOpen: false,
    macroScript: "",
    macroOutput: "",
    lastCommandStatus: "Ready"
  };
  applyAiInsertToActiveEditor(runtimeState, "", '<p>Safe AI</p><img src="x" onerror="alert(9)"><script>evil()</script>');
  expect(activeRecord.writerHtml).toContain("Safe AI");
  expect(activeRecord.writerHtml).not.toContain("onerror");
  expect(activeRecord.writerHtml).not.toContain("<script");
});

it("Quality Gate: enforces <= 40 effective lines per function, zero 'any', zero empty catch, and zero duplicate AI broadcast", async () => {
  const { fsMod, pathMod, workspaceRoot } = await loadTestNodeTooling();
  const allViolations = TARGET_ROUND15_TS_FILES.flatMap((relFile) =>
    scanSourceFileQualityViolations(fsMod, pathMod, workspaceRoot, relFile)
  );
  expect(allViolations).toEqual([]);

  const mainCode = fsMod.readFileSync(pathMod.join(workspaceRoot, "src/main.ts"), "utf8");
  const bindBlockMatch = mainCode.match(/function bindDocSpaceAiInsertEvent[\s\S]*?\n\}/);
  expect(bindBlockMatch).not.toBeNull();
  expect(bindBlockMatch![0]).not.toContain("broadcastActiveDocSpaceLocalEdit()");
});
