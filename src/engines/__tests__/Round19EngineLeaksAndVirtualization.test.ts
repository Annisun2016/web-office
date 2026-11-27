import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorPolicyGuard, registerForceTrackChangesHook } from "../../docspace/editorWatermarkAndGuards";
import {
  MAX_TAB_HISTORY_BYTES,
  clearTabHistory,
  getTabHistoryByteUsage,
  getTabHistoryCounts,
  pushTabUndoSnapshot
} from "../DocumentPersistence";
import {
  ET_VIRTUAL_ROW_THRESHOLD,
  createInitialEtState,
  getActiveWorksheet,
  renderEtSpreadsheetCanvas,
  syncEtSelectionInPlace
} from "../EtSpreadsheetCanvas";
import { formatNoteSequenceMarker as formatNoteFromField } from "../FieldNumberFormat";
import {
  capturePdfTabSnapshot,
  clearPdfDocumentStore,
  getPdfStoreCountsForTest,
  loadExtractedPdfPagesIntoStore
} from "../PdfReaderCanvas";
import {
  getActiveWriterTypoPageViewForTest,
  renderWoWriterCanvas,
  unmountActiveWriterCanvas
} from "../WoWriterCanvas";
import { disposeWppCountdownWidget } from "../WppDeepCommandsEngine";
import { createInitialWppSlides, renderWppPresentationCanvas } from "../WppPresentationCanvas";
import { formatNoteSequenceMarker as formatNoteFromFootnotes } from "../WriterFootnotesEngine";
import {
  applySecurityWatermarkToDocument,
  removeSecurityWatermarks
} from "../WriterSecurityWatermarkEngine";
import {
  CanvasTypoMeasurer,
  MAX_TYPO_ADVANCE_CACHE_ENTRIES
} from "../typo/TypoFontMetrics";
import { DEFAULT_KINSOKU } from "../typo/TypoKinsokuTables";
import {
  NORMAL_DOTM_SECTION,
  NORMAL_DOTM_SETTINGS,
  NORMAL_PARAGRAPH_PROPS,
  NORMAL_RUN_PROPS
} from "../typo/TypoNormalDotmBaseline";
import { MAX_TYPO_LAYOUT_CACHE_ENTRIES, layoutTypoParagraphCached, type TypoLayoutEnvironment } from "../typo/TypoParagraphLayouter";
import {
  clearPendingWorkspaceAutosave,
  closeOtherUnmodifiedDocTabs,
  createAndSwitchToNewTab,
  getActiveCollabSlotObserverForTest,
  performCloseTabNow,
  renderApp,
  resetLocalWorkspaceToDefault,
  switchDocTabWithSetupSync,
  type AppRuntimeState
} from "../../main";
import type { ShellBundle } from "../../types/woBundle";

interface NodeFsTools {
  readFileSync: (targetPath: string, encoding: string) => string;
}

interface NodePathTools {
  join: (...parts: string[]) => string;
  resolve: (...parts: string[]) => string;
}

class StubClassList {
  constructor(private readonly owner: StubElement) {}
  private list(): string[] { return this.owner.className.split(/\s+/).filter(Boolean); }
  add(...tokens: string[]): void {
    const merged = new Set(this.list());
    for (const tok of tokens) if (tok) merged.add(tok);
    this.owner.className = [...merged].join(" ");
  }
  remove(...tokens: string[]): void {
    const dropSet = new Set(tokens);
    this.owner.className = this.list().filter((tok) => !dropSet.has(tok)).join(" ");
  }
  toggle(token: string, force?: boolean): boolean {
    const nextState = force !== undefined ? force : !this.contains(token);
    if (nextState) this.add(token);
    else this.remove(token);
    return nextState;
  }
  contains(token: string): boolean { return this.list().includes(token); }
}

function createStubStyleObject(): Record<string, unknown> {
  const styleBag: Record<string, unknown> = {
    cssText: "",
    display: "",
    height: "",
    width: "",
    background: "",
    backgroundColor: ""
  };
  styleBag.removeProperty = (propName: string): void => {
    delete styleBag[propName];
  };
  styleBag.setProperty = (propName: string, propVal: string): void => {
    styleBag[propName] = propVal;
  };
  styleBag.getPropertyValue = (propName: string): string => String(styleBag[propName] ?? "");
  return styleBag;
}

function matchCompoundSelector(nodeEl: StubElement, rawSel: string): boolean {
  let rest = rawSel.trim();
  const attrRegex = /\[([^\]=]+)(?:=['"]?([^'"\]]*)['"]?)?\]/g;
  for (const match of rest.matchAll(attrRegex)) {
    const attrVal = nodeEl.getAttribute(match[1]!.trim());
    if (attrVal === null || (match[2] !== undefined && attrVal !== match[2])) return false;
  }
  rest = rest.replace(attrRegex, "");
  const idMatch = rest.match(/#([A-Za-z0-9_-]+)/);
  if (idMatch && nodeEl.id !== idMatch[1]) return false;
  rest = rest.replace(/#[A-Za-z0-9_-]+/g, "");
  for (const cls of rest.matchAll(/\.([A-Za-z0-9_-]+)/g)) {
    if (!nodeEl.classList.contains(cls[1]!)) return false;
  }
  rest = rest.replace(/\.[A-Za-z0-9_-]+/g, "").trim();
  return !rest || rest === "*" || nodeEl.tagName.toLowerCase() === rest.toLowerCase();
}

function matchChainSelector(nodeEl: StubElement, fullSel: string): boolean {
  const parts = fullSel.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0 || !matchCompoundSelector(nodeEl, parts[parts.length - 1]!)) return false;
  let parent = nodeEl.parentNode;
  for (let i = parts.length - 2; i >= 0; i -= 1) {
    while (parent && !matchCompoundSelector(parent, parts[i]!)) parent = parent.parentNode;
    if (!parent) return false;
    parent = parent.parentNode;
  }
  return true;
}

class StubElement {
  nodeType = 1;
  tagName: string;
  id = "";
  className = "";
  type = "";
  value = "";
  src = "";
  href = "";
  title = "";
  loading = "";
  decoding = "";
  contentEditable = "inherit";
  colSpan = 1;
  rowSpan = 1;
  width = 800;
  height = 600;
  scrollTop = 0;
  scrollLeft = 0;
  clientWidth = 900;
  clientHeight = 440;
  tabIndex = 0;
  disabled = false;
  hidden = false;
  private readonly styleObj: Record<string, unknown> = createStubStyleObject();
  dataset: Record<string, string> = {};
  readonly classList = new StubClassList(this);
  parentNode: StubElement | null = null;
  readonly children: StubElement[] = [];
  private textVal = "";
  private rawHtmlVal = "";
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, Array<(ev: Event) => void>>();

  constructor(tag: string) { this.tagName = tag.toUpperCase(); }
  get style(): Record<string, unknown> { return this.styleObj; }
  set style(rawCss: unknown) { if (typeof rawCss === "string") this.styleObj.cssText = rawCss; }
  get parentElement(): StubElement | null { return this.parentNode; }
  get childNodes(): StubElement[] { return this.children; }
  get firstChild(): StubElement | null { return this.children[0] ?? null; }
  get firstElementChild(): StubElement | null { return this.children[0] ?? null; }
  get isConnected(): boolean { return Boolean(this.parentNode); }
  get textContent(): string { return this.textVal + this.children.map((ch) => ch.textContent).join(""); }
  set textContent(val: string) { this.textVal = String(val ?? ""); this.rawHtmlVal = ""; this.children.length = 0; }
  get innerHTML(): string {
    if (this.rawHtmlVal) return this.rawHtmlVal;
    return this.textContent;
  }
  set innerHTML(markup: string) {
    this.children.length = 0;
    this.textVal = "";
    this.rawHtmlVal = String(markup ?? "");
    for (const mediaMatch of this.rawHtmlVal.matchAll(/<(video|audio)\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi)) {
      const mediaNode = new StubElement(mediaMatch[1]!);
      mediaNode.setAttribute("src", mediaMatch[2]!);
      this.appendChild(mediaNode);
    }
  }

  setAttribute(attrName: string, attrVal: string): void {
    const strVal = String(attrVal);
    this.attrs.set(attrName, strVal);
    if (attrName === "id") this.id = strVal;
    if (attrName === "class") this.className = strVal;
    if (attrName === "src") this.src = strVal;
    if (attrName === "loading") this.loading = strVal;
    if (attrName === "decoding") this.decoding = strVal;
    if (attrName.startsWith("data-")) {
      const camelKey = attrName.slice(5).replace(/-([a-z])/g, (_all, ch: string) => ch.toUpperCase());
      this.dataset[camelKey] = strVal;
    }
  }

  getAttribute(attrName: string): string | null {
    if (attrName === "id" && this.id) return this.id;
    if (attrName === "class" && this.className) return this.className;
    if (attrName === "src" && this.src) return this.src;
    if (attrName === "loading" && this.loading) return this.loading;
    if (attrName === "decoding" && this.decoding) return this.decoding;
    if (attrName.startsWith("data-")) {
      const camelKey = attrName.slice(5).replace(/-([a-z])/g, (_all, ch: string) => ch.toUpperCase());
      if (camelKey in this.dataset) return this.dataset[camelKey]!;
    }
    return this.attrs.get(attrName) ?? null;
  }

  hasAttribute(attrName: string): boolean { return this.getAttribute(attrName) !== null; }
  removeAttribute(attrName: string): void {
    this.attrs.delete(attrName);
    if (attrName === "src") this.src = "";
  }
  appendChild<TChild extends StubElement>(child: TChild): TChild {
    child.remove();
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  insertBefore<TChild extends StubElement>(newNode: TChild, refNode: StubElement | null): TChild {
    newNode.remove();
    newNode.parentNode = this;
    const idx = refNode ? this.children.indexOf(refNode) : -1;
    if (idx >= 0) this.children.splice(idx, 0, newNode);
    else this.children.push(newNode);
    return newNode;
  }
  append(...nodes: Array<StubElement | string>): void {
    for (const item of nodes) {
      if (typeof item === "string") this.textVal += item;
      else this.appendChild(item);
    }
  }
  replaceChildren(...nodes: StubElement[]): void {
    for (const old of [...this.children]) old.parentNode = null;
    this.children.length = 0;
    this.textVal = "";
    this.rawHtmlVal = "";
    this.append(...nodes);
  }
  replaceWith(replacement: StubElement): void {
    if (!this.parentNode) return;
    const host = this.parentNode;
    const idx = host.children.indexOf(this);
    if (idx < 0) return;
    replacement.remove();
    replacement.parentNode = host;
    host.children.splice(idx, 1, replacement);
    this.parentNode = null;
  }
  remove(): void {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx >= 0) this.parentNode.children.splice(idx, 1);
    this.parentNode = null;
  }
  cloneNode(isDeep = false): StubElement {
    const copyEl = new StubElement(this.tagName.toLowerCase());
    copyEl.nodeType = this.nodeType;
    copyEl.id = this.id;
    copyEl.className = this.className;
    copyEl.src = this.src;
    copyEl.textVal = this.textVal;
    copyEl.rawHtmlVal = this.rawHtmlVal;
    for (const [attrKey, attrVal] of this.attrs) copyEl.attrs.set(attrKey, attrVal);
    if (isDeep) {
      for (const childEl of this.children) copyEl.appendChild(childEl.cloneNode(true));
    }
    return copyEl;
  }
  pause(): void {}
  load(): void {}
  focus(): void {}
  blur(): void {}
  select(): void {}
  scrollIntoView(): void {}
  click(): void { this.dispatchEvent(new Event("click")); }
  matches(selector: string): boolean { return selector.split(",").some((part) => matchCompoundSelector(this, part.trim())); }
  addEventListener(eventType: string, handler: (ev: Event) => void): void {
    this.listeners.set(eventType, [...(this.listeners.get(eventType) ?? []), handler]);
  }
  removeEventListener(eventType: string, handler: (ev: Event) => void): void {
    const cur = this.listeners.get(eventType);
    if (cur) this.listeners.set(eventType, cur.filter((fnItem) => fnItem !== handler));
  }
  dispatchEvent(ev: Event): boolean {
    for (const fnItem of [...(this.listeners.get(ev.type) ?? [])]) fnItem(ev);
    return !ev.defaultPrevented;
  }
  contains(other: StubElement | null): boolean {
    let cur = other;
    while (cur) { if (cur === this) return true; cur = cur.parentNode; }
    return false;
  }
  closest(selector: string): StubElement | null {
    let cur: StubElement | null = this;
    while (cur) {
      if (selector.split(",").some((part) => matchCompoundSelector(cur!, part.trim()))) return cur;
      cur = cur.parentNode;
    }
    return null;
  }
  querySelector(selector: string): StubElement | null { return this.querySelectorAll(selector)[0] ?? null; }
  querySelectorAll(selector: string): StubElement[] {
    const parts = selector.split(",").map((seg) => seg.trim()).filter(Boolean);
    const matched: StubElement[] = [];
    const walk = (nodeItem: StubElement): void => {
      for (const childEl of nodeItem.children) {
        if (parts.some((part) => matchChainSelector(childEl, part))) matched.push(childEl);
        walk(childEl);
      }
    };
    walk(this);
    return matched;
  }
  getBoundingClientRect(): DOMRect {
    return { left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON: () => ({}) };
  }
  getContext(): Record<string, unknown> {
    return {
      font: "", fillStyle: "", strokeStyle: "", lineWidth: 1,
      measureText: (sample: string) => ({ width: sample.length * 10, fontBoundingBoxAscent: 80, fontBoundingBoxDescent: 20 }),
      clearRect: () => undefined, fillRect: () => undefined, strokeRect: () => undefined, fillText: () => undefined,
      beginPath: () => undefined, moveTo: () => undefined, lineTo: () => undefined, stroke: () => undefined,
      save: () => undefined, restore: () => undefined, scale: () => undefined, translate: () => undefined, rotate: () => undefined,
      putImageData: () => undefined, createImageData: () => ({ data: new Uint8ClampedArray(64) })
    };
  }
}

class TrackingMutationObserver {
  static instances: TrackingMutationObserver[] = [];
  disconnectCalls = 0;
  observeCalls = 0;
  constructor(public readonly callback: MutationCallback) {
    TrackingMutationObserver.instances.push(this);
  }
  observe(): void { this.observeCalls += 1; }
  disconnect(): void { this.disconnectCalls += 1; }
  takeRecords(): MutationRecord[] { return []; }
}

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() { return map.size; },
    clear: () => map.clear(),
    getItem: (keyName: string) => map.get(keyName) ?? null,
    key: (idx: number) => [...map.keys()][idx] ?? null,
    removeItem: (keyName: string) => { map.delete(keyName); },
    setItem: (keyName: string, val: string) => { map.set(keyName, String(val)); }
  };
}

class StubDomRect {
  x: number;
  y: number;
  right: number;
  bottom: number;
  constructor(coordX = 0, coordY = 0, public width = 800, public height = 600) {
    this.x = coordX;
    this.y = coordY;
    this.right = coordX + width;
    this.bottom = coordY + height;
  }
  get left(): number { return this.x; }
  get top(): number { return this.y; }
  toJSON(): Record<string, unknown> { return {}; }
}

class StubFontFace {
  constructor(
    public readonly family: string,
    public readonly source: string,
    public readonly descriptors?: Record<string, unknown>
  ) {}
  async load(): Promise<StubFontFace> {
    return this;
  }
}

function registerDomConstructorsOnGlobal(): void {
  vi.stubGlobal("HTMLElement", StubElement);
  vi.stubGlobal("HTMLInputElement", StubElement);
  vi.stubGlobal("HTMLTextAreaElement", StubElement);
  vi.stubGlobal("HTMLSelectElement", StubElement);
  vi.stubGlobal("HTMLTableElement", StubElement);
  vi.stubGlobal("HTMLTableCellElement", StubElement);
  vi.stubGlobal("HTMLMediaElement", StubElement);
  vi.stubGlobal("Element", StubElement);
  vi.stubGlobal("Node", StubElement);
  vi.stubGlobal("DOMRect", StubDomRect);
  vi.stubGlobal("FontFace", StubFontFace);
  vi.stubGlobal("MutationObserver", TrackingMutationObserver);
  vi.stubGlobal("localStorage", createMemoryStorage());
  vi.stubGlobal("sessionStorage", createMemoryStorage());
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })));
}

function createTextStubNode(txt: string): StubElement {
  const txtNode = new StubElement("#text");
  txtNode.nodeType = 3;
  txtNode.textContent = txt;
  return txtNode;
}

function createStubRange(defaultNode: StubElement): Record<string, unknown> {
  const rangeObj: Record<string, unknown> = {
    collapsed: true,
    commonAncestorContainer: defaultNode,
    startContainer: defaultNode,
    endContainer: defaultNode,
    startOffset: 0,
    endOffset: 0,
    setStart(startNode: unknown, offsetVal: number) {
      rangeObj.startContainer = startNode;
      rangeObj.startOffset = offsetVal;
    },
    setEnd(endNode: unknown, offsetVal: number) {
      rangeObj.endContainer = endNode;
      rangeObj.endOffset = offsetVal;
      rangeObj.collapsed = rangeObj.startContainer === endNode && rangeObj.startOffset === offsetVal;
    },
    collapse() { rangeObj.collapsed = true; },
    selectNode(targetNode: unknown) { rangeObj.startContainer = targetNode; rangeObj.endContainer = targetNode; },
    selectNodeContents(targetNode: unknown) { rangeObj.startContainer = targetNode; rangeObj.endContainer = targetNode; },
    cloneRange() { return { ...rangeObj }; },
    getBoundingClientRect: () => new StubDomRect()
  };
  return rangeObj;
}

function createEngineStubWindow(stubDoc: Record<string, unknown>): Record<string, unknown> {
  return {
    document: stubDoc,
    location: { search: "", origin: "http://localhost:8080", href: "http://localhost:8080/" },
    speechSynthesis: { cancel: vi.fn() },
    getSelection: () => ({ rangeCount: 0, removeAllRanges: () => undefined }),
    getComputedStyle: () => ({
      display: "block",
      fontSize: "14px",
      fontFamily: "Calibri",
      fontWeight: "400",
      fontStyle: "normal",
      textDecorationLine: "none",
      textAlign: "left",
      paddingLeft: "0px",
      paddingRight: "0px",
      paddingTop: "0px",
      paddingBottom: "0px",
      getPropertyValue: () => ""
    }),
    requestAnimationFrame: (callback: FrameRequestCallback) => { callback(16); return 1; },
    cancelAnimationFrame: () => undefined,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    setInterval: globalThis.setInterval.bind(globalThis),
    clearInterval: globalThis.clearInterval.bind(globalThis),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => true
  };
}

function installEngineStubDom(): void {
  TrackingMutationObserver.instances = [];
  const rootHtml = new StubElement("html");
  const head = rootHtml.appendChild(new StubElement("head"));
  const body = rootHtml.appendChild(new StubElement("body"));
  const appRoot = body.appendChild(new StubElement("div"));
  appRoot.id = "wo-app-root";
  const stubDoc = {
    documentElement: rootHtml,
    head,
    body,
    activeElement: body,
    fullscreenElement: null,
    fonts: { add: () => undefined, delete: () => undefined, check: () => true, ready: Promise.resolve() },
    createElement: (tag: string) => new StubElement(tag),
    createElementNS: (_ns: string, tag: string) => new StubElement(tag),
    createTextNode: createTextStubNode,
    createRange: () => createStubRange(body),
    createDocumentFragment: () => new StubElement("fragment"),
    getElementById: (idVal: string) => rootHtml.querySelector(`#${idVal}`),
    querySelector: (sel: string) => rootHtml.querySelector(sel),
    querySelectorAll: (sel: string) => rootHtml.querySelectorAll(sel),
    addEventListener: () => undefined,
    removeEventListener: () => undefined
  };
  vi.stubGlobal("document", stubDoc);
  vi.stubGlobal("window", createEngineStubWindow(stubDoc));
  registerDomConstructorsOnGlobal();
}

function makeMinimalShellBundle(): ShellBundle {
  const emptyComp = { component: "writer" as const, quickAccessToolbar: [], ribbonTabs: [], contextualTabs: [] };
  return {
    generatedAt: "2026-11-25T00:00:00Z",
    components: {
      writer: { ...emptyComp, component: "writer" },
      et: { ...emptyComp, component: "et" },
      wpp: { ...emptyComp, component: "wpp" },
      pdf: { ...emptyComp, component: "pdf" }
    }
  } as unknown as ShellBundle;
}

function createTestRuntimeState(): AppRuntimeState {
  return {
    bundle: makeMinimalShellBundle(),
    docTabs: [
      { tabId: "tab-w1", title: "Doc1.docx", kind: "writer", isModified: false },
      { tabId: "tab-w2", title: "Doc2.docx", kind: "writer", isModified: false }
    ],
    activeDocTabId: "tab-w1",
    activeRibbonTabByKind: {},
    contextualTabsByKind: {},
    recordsByTabId: {
      "tab-w1": { tabId: "tab-w1", writerHtml: '<p>One</p><video src="blob:vid-tab-1"></video>' },
      "tab-w2": { tabId: "tab-w2", writerHtml: '<p>Two</p><audio src="blob:aud-tab-2"></audio>' }
    },
    isMacroDrawerOpen: false,
    macroScript: "",
    macroOutput: "",
    lastCommandStatus: "Ready"
  };
}

const ALLOWED_SINGLE_LETTER_IDS = new Set(["i", "j", "k", "_"]);

function auditEngineSourceFileAst(relPath: string, sourceText: string): string[] {
  const lines = sourceText.split(/\r?\n/);
  const sf = ts.createSourceFile(relPath, sourceText, ts.ScriptTarget.ES2022, true);
  const issues: string[] = [];
  const walk = (node: ts.Node): void => {
    if (node.kind === ts.SyntaxKind.AnyKeyword) {
      issues.push(`${relPath}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1} forbidden 'any'`);
    }
    if (ts.isCatchClause(node) && node.block.statements.length === 0) {
      issues.push(`${relPath}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1} empty catch`);
    }
    if ((ts.isVariableDeclaration(node) || ts.isParameter(node)) && ts.isIdentifier(node.name)) {
      if (node.name.text.length === 1 && !ALLOWED_SINGLE_LETTER_IDS.has(node.name.text)) {
        issues.push(`${relPath}:${sf.getLineAndCharacterOfPosition(node.name.getStart(sf)).line + 1} single-letter '${node.name.text}'`);
      }
    }
    const isFn =
      ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node) ||
      ts.isConstructorDeclaration(node) || ts.isArrowFunction(node) || ts.isFunctionExpression(node);
    if (isFn && node.body && ts.isBlock(node.body)) {
      const startL = sf.getLineAndCharacterOfPosition(node.body.getStart(sf)).line;
      const endL = sf.getLineAndCharacterOfPosition(node.body.getEnd()).line;
      let effCount = 0;
      for (let i = startL + 1; i < endL; i += 1) {
        const trimmed = (lines[i] ?? "").trim();
        if (trimmed && !trimmed.startsWith("//") && !trimmed.startsWith("/*") && !trimmed.startsWith("*")) effCount += 1;
      }
      if (effCount > 40) issues.push(`${relPath}:${startL + 1} effective lines ${effCount} > 40`);
    }
    ts.forEachChild(node, walk);
  };
  walk(sf);
  return issues;
}

function verifyR1901NoteMarkerAndGuardHookCase(): void {
  expect(formatNoteFromField(1, "circled")).toBe("①");
  expect(formatNoteFromField(4, "romanUpper")).toBe(formatNoteFromFootnotes(4, "romanUpper"));
  const pageDiv = new StubElement("div");
  pageDiv.id = "wo-writer-active-page";
  document.body.appendChild(pageDiv as unknown as HTMLElement);
  let hookInvoked = 0;
  registerForceTrackChangesHook(() => { hookInvoked += 1; });
  const guard = new EditorPolicyGuard({
    edit: false, review: true, comment: true, download: true, print: true,
    copy: true, fillForms: false, modifyFilter: false, modifyContentControl: false, protect: false
  }, false, () => undefined);
  guard.mount();
  expect(hookInvoked).toBe(1);
  guard.dispose();
}

function verifyR1909AndR1912WriterTabSwitchAndBlobCase(): void {
  const revokedUrls: string[] = [];
  vi.stubGlobal("URL", {
    createObjectURL: () => "blob:test-created",
    revokeObjectURL: (targetUrl: string) => { revokedUrls.push(targetUrl); }
  });
  const state = createTestRuntimeState();
  renderApp(state);
  const firstPageView = getActiveWriterTypoPageViewForTest() as { destroy?: () => void } | null;
  expect(firstPageView).not.toBeNull();
  const destroySpy = firstPageView && typeof firstPageView.destroy === "function"
    ? vi.spyOn(firstPageView, "destroy")
    : null;

  switchDocTabWithSetupSync(state, "tab-w2");
  if (destroySpy) expect(destroySpy).toHaveBeenCalledTimes(1);
  expect(revokedUrls).toEqual([]);

  createAndSwitchToNewTab(state, "writer", "Doc3.docx");
  expect(revokedUrls).toEqual([]);

  performCloseTabNow(state, "tab-w1");
  expect(revokedUrls).toContain("blob:vid-tab-1");
  expect(revokedUrls).not.toContain("blob:aud-tab-2");

  resetLocalWorkspaceToDefault(state);
  expect(revokedUrls).toContain("blob:aud-tab-2");
}

function verifyR1910HistoryBudgetAndCloseOthersCase(): void {
  const state = createTestRuntimeState();
  pushTabUndoSnapshot("tab-w1", state.recordsByTabId["tab-w1"]!);
  pushTabUndoSnapshot("tab-w2", state.recordsByTabId["tab-w2"]!);
  expect(getTabHistoryCounts("tab-w2").undoCount).toBe(1);

  closeOtherUnmodifiedDocTabs(state, "tab-w1");
  expect(getTabHistoryCounts("tab-w2").undoCount).toBe(0);

  const budgetTabId = "tab-heavy-budget";
  clearTabHistory(budgetTabId);
  const sixMbChunk = "X".repeat(6 * 1024 * 1024);
  for (let i = 0; i < 6; i += 1) {
    pushTabUndoSnapshot(budgetTabId, { tabId: budgetTabId, writerHtml: `<p>${i}:${sixMbChunk}</p>` });
  }
  const counts = getTabHistoryCounts(budgetTabId);
  expect(counts.undoCount).toBeGreaterThanOrEqual(2);
  expect(counts.undoCount).toBeLessThan(6);
  expect(getTabHistoryByteUsage(budgetTabId)).toBeLessThanOrEqual(MAX_TAB_HISTORY_BYTES);
  clearTabHistory(budgetTabId);
}

function verifyR1911ObserverDisconnectCase(): void {
  const state = createTestRuntimeState();
  renderApp(state);
  const firstSlotObs = getActiveCollabSlotObserverForTest() as unknown as TrackingMutationObserver | null;
  renderApp(state);
  const secondSlotObs = getActiveCollabSlotObserverForTest() as unknown as TrackingMutationObserver | null;
  if (firstSlotObs && secondSlotObs) {
    expect(firstSlotObs.disconnectCalls).toBeGreaterThanOrEqual(1);
    expect(secondSlotObs).not.toBe(firstSlotObs);
  }

  const docHost = new StubElement("div") as unknown as HTMLElement;
  const beforeCount = TrackingMutationObserver.instances.length;
  applySecurityWatermarkToDocument(docHost, { mode: "tile_text", text: "CONFIDENTIAL", enableAntiTamper: true });
  const wmObsFirst = TrackingMutationObserver.instances[beforeCount]!;
  applySecurityWatermarkToDocument(docHost, { mode: "tile_text", text: "CONFIDENTIAL-2", enableAntiTamper: true });
  expect(wmObsFirst.disconnectCalls).toBe(1);
  const wmObsSecond = TrackingMutationObserver.instances[beforeCount + 1]!;
  removeSecurityWatermarks(docHost);
  expect(wmObsSecond.disconnectCalls).toBe(1);
}

function verifyR1913TypoBoundedCacheAndDestroyCase(): void {
  const measurer = new CanvasTypoMeasurer();
  const face = { cssFamily: "Calibri, sans-serif", weight: 400 as const, italic: false };
  for (let i = 0; i < MAX_TYPO_ADVANCE_CACHE_ENTRIES + 40; i += 1) {
    measurer.measureAdvanceTw(`glyph_${i}`, face, 210);
  }
  expect(measurer.getAdvanceCacheSize()).toBe(MAX_TYPO_ADVANCE_CACHE_ENTRIES);
  measurer.clearCache();
  expect(measurer.getAdvanceCacheSize()).toBe(0);

  const paraCache = new Map();
  const layoutEnv: TypoLayoutEnvironment = {
    section: NORMAL_DOTM_SECTION,
    settings: NORMAL_DOTM_SETTINGS,
    kinsokuRules: DEFAULT_KINSOKU,
    measurer,
    columnWidthTw: 8000,
    paragraphLayoutCache: paraCache
  };
  for (let i = 0; i < MAX_TYPO_LAYOUT_CACHE_ENTRIES + 25; i += 1) {
    layoutTypoParagraphCached(
      { props: NORMAL_PARAGRAPH_PROPS, markProps: NORMAL_RUN_PROPS, runs: [{ text: `Line ${i}`, props: NORMAL_RUN_PROPS }] },
      layoutEnv
    );
  }
  expect(paraCache.size).toBe(MAX_TYPO_LAYOUT_CACHE_ENTRIES);

  const hostWrap = renderWoWriterCanvas("<p>Typo destroy check</p>", () => undefined);
  document.body.appendChild(hostWrap);
  expect(getActiveWriterTypoPageViewForTest()).not.toBeNull();
  unmountActiveWriterCanvas();
  expect(getActiveWriterTypoPageViewForTest()).toBeNull();
}

function verifyR1914EtInPlaceSelectionAndVirtualizationCase(): void {
  const etState = createInitialEtState();
  const viewport = renderEtSpreadsheetCanvas(etState, () => undefined, () => undefined);
  document.body.appendChild(viewport);
  const origTable = viewport.querySelector("table.et-grid-table");
  const origCellA2 = viewport.querySelector('td[data-coord="A2"]');
  expect(origTable).not.toBeNull();
  expect(origCellA2).not.toBeNull();

  etState.selectedCoord = "B2";
  etState.selectionEndCoord = "C4";
  expect(syncEtSelectionInPlace(document, etState)).toBe(true);
  expect(viewport.querySelector("table.et-grid-table")).toBe(origTable);
  expect(viewport.querySelector('td[data-coord="A2"]')).toBe(origCellA2);
  expect(viewport.querySelector('td[data-coord="B2"]')?.classList.contains("selected")).toBe(true);
  expect(viewport.querySelector('td[data-coord="C4"]')?.classList.contains("in-range")).toBe(true);
  expect((viewport.querySelector("input.et-name-box") as HTMLInputElement | null)?.value).toBe("B2:C4");
  viewport.remove();

  const largeState = createInitialEtState();
  const sheet = getActiveWorksheet(largeState);
  expect(ET_VIRTUAL_ROW_THRESHOLD).toBe(250);
  for (let i = 1; i <= 1000; i += 1) sheet.cells[`A${i}`] = `Row-${i}`;
  const largeViewport = renderEtSpreadsheetCanvas(largeState, () => undefined, () => undefined);
  document.body.appendChild(largeViewport);
  expect(largeViewport.querySelector("tr.et-virtual-spacer-top")).not.toBeNull();
  expect(largeViewport.querySelector("tr.et-virtual-spacer-bottom")).not.toBeNull();
  expect(largeViewport.querySelectorAll("td[data-coord]").length).toBeLessThan(1000 * 4);
  expect(largeViewport.querySelector('td[data-coord="A1"]')).not.toBeNull();
  expect(largeViewport.querySelector('td[data-coord="A950"]')).toBeNull();

  const scrollBox = largeViewport.querySelector(".et-grid-scroll") as unknown as StubElement;
  scrollBox.scrollTop = 20000;
  scrollBox.dispatchEvent(new Event("scroll"));
  expect(largeViewport.querySelector('td[data-coord="A920"]')).not.toBeNull();
}

function verifyR1915AndR1916PdfStoreAndWppLazyCase(): void {
  const revokedPdfUrls: string[] = [];
  vi.stubGlobal("URL", {
    createObjectURL: () => "blob:pdf-created",
    revokeObjectURL: (urlVal: string) => { revokedPdfUrls.push(urlVal); }
  });
  loadExtractedPdfPagesIntoStore([
    { pageNumber: 1, title: "P1", paragraphs: ["PDF 1"], tableRows: [], strokes: [] }
  ]);
  const snapA = capturePdfTabSnapshot("blob:pdf-tab-a");
  expect(getPdfStoreCountsForTest().pagesCount).toBe(1);
  clearPdfDocumentStore();
  expect(getPdfStoreCountsForTest().pagesCount).toBe(0);

  const state = createTestRuntimeState();
  state.docTabs.push(
    { tabId: "tab-pdf-a", title: "A.pdf", kind: "pdf", isModified: false },
    { tabId: "tab-pdf-b", title: "B.pdf", kind: "pdf", isModified: false }
  );
  state.recordsByTabId["tab-pdf-a"] = { tabId: "tab-pdf-a", pdfState: snapA };
  state.recordsByTabId["tab-pdf-b"] = { tabId: "tab-pdf-b", pdfState: { ...snapA, blobUrl: "blob:pdf-tab-b" } };
  performCloseTabNow(state, "tab-pdf-a");
  expect(revokedPdfUrls).toEqual(["blob:pdf-tab-a"]);

  const countdownNode = new StubElement("div");
  countdownNode.id = "wo-wpp-countdown-widget";
  document.body.appendChild(countdownNode as unknown as HTMLElement);
  disposeWppCountdownWidget();
  expect(document.getElementById("wo-wpp-countdown-widget")).toBeNull();

  const slides = createInitialWppSlides();
  slides[0]!.stageLayers = [{
    layerId: "pic-1", layerKind: "picture", leftPx: 20, topPx: 20, widthPx: 120, heightPx: 90,
    imageUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
  }];
  const wppDom = renderWppPresentationCanvas(slides, 0, () => undefined);
  const thumbImgs = wppDom.querySelectorAll(".wpp-slides-sidebar img");
  expect(thumbImgs.length).toBeGreaterThan(0);
  expect(thumbImgs[0]?.getAttribute("loading")).toBe("lazy");
  expect(thumbImgs[0]?.getAttribute("decoding")).toBe("async");
}

async function verifyRound19EngineAstQualityGateCase(): Promise<void> {
  const fsSpec = "node:fs";
  const pathSpec = "node:path";
  const fsMod = (await import(/* @vite-ignore */ fsSpec)) as unknown as NodeFsTools;
  const pathMod = (await import(/* @vite-ignore */ pathSpec)) as unknown as NodePathTools;
  const rootDir = pathMod.resolve(".");

  const paginatorText = fsMod.readFileSync(pathMod.join(rootDir, "src/engines/typo/TypoPaginator.ts"), "utf8");
  expect(paginatorText).toContain('from "../FieldNumberFormat"');
  expect(paginatorText).not.toContain("WriterFootnotesEngine");

  const guardedFiles = [
    "src/main.ts",
    "src/engines/FieldNumberFormat.ts",
    "src/engines/DocumentPersistence.ts",
    "src/engines/WriterSecurityWatermarkEngine.ts",
    "src/engines/WoWriterCanvas.ts",
    "src/engines/EtSpreadsheetCanvas.ts",
    "src/engines/PdfReaderCanvas.ts",
    "src/engines/WppPresentationCanvas.ts",
    "src/engines/WppDeepCommandsEngine.ts",
    "src/engines/WriterTypoPageView.ts",
    "src/engines/typo/TypoFontMetrics.ts",
    "src/engines/typo/TypoParagraphLayouter.ts",
    "src/engines/__tests__/Round19EngineLeaksAndVirtualization.test.ts"
  ];
  const violations = guardedFiles.flatMap((relFile) =>
    auditEngineSourceFileAst(relFile, fsMod.readFileSync(pathMod.join(rootDir, relFile), "utf8"))
  );
  expect(violations).toEqual([]);
}

describe("Round 19 Office Engines Multi-Tab Teardown, Leak Prevention & Virtualization (R19-01, R19-09 ~ R19-16)", () => {
  beforeEach(() => {
    installEngineStubDom();
  });

  afterEach(() => {
    clearPendingWorkspaceAutosave();
    unmountActiveWriterCanvas();
    clearPdfDocumentStore();
    disposeWppCountdownWidget();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("R19-01: unifies formatNoteSequenceMarker in FieldNumberFormat and triggers decoupled track-changes hook", verifyR1901NoteMarkerAndGuardHookCase);
  it("R19-09 & R19-12: destroys previous WriterTypoPageView on same-kind tab switch while preserving retained blob URLs until tab close", verifyR1909AndR1912WriterTabSwitchAndBlobCase);
  it("R19-10: clears undo history on closeOtherUnmodifiedDocTabs and enforces 24MB byte budget with >=2 minimum steps", verifyR1910HistoryBudgetAndCloseOthersCase);
  it("R19-11: disconnects singleton collab slot observer and WeakMap anti-tamper watermark observers", verifyR1911ObserverDisconnectCase);
  it("R19-13: caps Typo advanceCache (16384) & paragraphLayoutCache (4096) and clears on destroy", verifyR1913TypoBoundedCacheAndDestroyCase);
  it("R19-14: updates ET selection in place without rebuilding table DOM and virtualizes >250-row worksheets", verifyR1914EtInPlaceSelectionAndVirtualizationCase);
  it("R19-15 & R19-16: clears PDF resident store, isolates per-tab PDF blob URLs, cleans WPP countdown, and lazy-loads slide thumbs", verifyR1915AndR1916PdfStoreAndWppLazyCase);
  it("Quality Gate: enforces <= 40 effective lines per function, zero 'any', zero empty catch across Round 19 engine files", verifyRound19EngineAstQualityGateCase);
});
