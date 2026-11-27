import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DocSpaceApiClient } from "../../docspace/apiClient";
import {
  applyIncomingCollabDelta,
  applyParagraphDiffToWriterPage,
  type MainShellEditorHooks
} from "../../docspace/editorMainWiring";
import {
  canActiveEditorDownload,
  canActiveEditorPrint,
  checkActiveEditorCommandAllowed,
  EditorPolicyGuard,
  reassertActiveEditorReadOnlyDomLock
} from "../../docspace/editorWatermarkAndGuards";
import {
  closeActiveMediaPreviewModal,
  openMediaOrCodePreviewModal
} from "../../docspace/mediaPreviewModal";
import type { EditorPermissions, FileEntry } from "../../docspace/types";
import type { PerTabDocumentRecord } from "../DocumentPersistence";
import {
  addPdfFreeTextAnnotation,
  applyCommandToPdfZoom,
  capturePdfTabSnapshot,
  getCurrentPdfAnnotTool,
  loadExtractedPdfPagesIntoStore,
  openPdfFindBarAndFocus,
  renderPdfReaderCanvas,
  resetPdfTransientToolAndFindState,
  restorePdfTabSnapshot
} from "../PdfReaderCanvas";
import {
  getActiveWriterPageSourceBlock,
  isWriterImeComposing,
  onWriterImeCompositionEnd,
  renderWoWriterCanvas,
  setWriterViewMode,
  unmountActiveWriterCanvas
} from "../WoWriterCanvas";
import {
  createInitialWppSlides,
  disposeWppPresentationListeners,
  launchSlideShowPresenterOverlay,
  renderWppPresentationCanvas
} from "../WppPresentationCanvas";
import { buildWriterReviewCards } from "../WriterReviewAndOutlineEngine";
import {
  cleanupTransientEditorOverlaysAndState,
  shouldIsolateUnderlyingEditorGlobalEvents,
  syncDomWriterHtmlIntoRecord
} from "../../main";

function camelToDataAttr(camel: string): string {
  return `data-${camel.replace(/[A-Z]/g, (chr) => `-${chr.toLowerCase()}`)}`;
}

function dataAttrToCamel(attr: string): string {
  return attr.slice(5).replace(/-([a-z])/g, (_full, chr: string) => chr.toUpperCase());
}

function createStyleProxy(store: Map<string, string>): Record<string, unknown> {
  return new Proxy({} as Record<string, unknown>, {
    get(_target, prop: string | symbol) {
      if (typeof prop !== "string") return undefined;
      if (prop === "setProperty") return (propKey: string, val: string) => store.set(propKey, val);
      if (prop === "getPropertyValue") return (propKey: string) => store.get(propKey) ?? "";
      if (prop === "removeProperty") return (propKey: string) => store.delete(propKey);
      if (prop === "cssText") return Array.from(store.entries()).map(([propKey, val]) => `${propKey}:${val}`).join(";");
      const kebab = prop.replace(/[A-Z]/g, (chr) => `-${chr.toLowerCase()}`);
      return store.get(kebab) ?? store.get(prop) ?? "";
    },
    set(_target, prop: string | symbol, val: string) {
      if (typeof prop !== "string") return true;
      if (prop === "cssText") {
        store.clear();
        for (const chunk of String(val).split(";")) {
          const idx = chunk.indexOf(":");
          if (idx > 0) store.set(chunk.slice(0, idx).trim(), chunk.slice(idx + 1).trim());
        }
        return true;
      }
      store.set(prop.replace(/[A-Z]/g, (chr) => `-${chr.toLowerCase()}`), String(val));
      return true;
    }
  });
}

function createClassListBridge(owner: { className: string }) {
  return {
    add: (...names: string[]) => {
      const set = new Set(owner.className.split(/\s+/).filter(Boolean));
      for (const item of names) if (item) set.add(item);
      owner.className = [...set].join(" ");
    },
    remove: (...names: string[]) => {
      const drop = new Set(names);
      owner.className = owner.className.split(/\s+/).filter((tok) => tok && !drop.has(tok)).join(" ");
    },
    contains: (cls: string) => owner.className.split(/\s+/).includes(cls),
    toggle: (cls: string, force?: boolean) => {
      const hasCls = owner.className.split(/\s+/).includes(cls);
      const next = force !== undefined ? force : !hasCls;
      if (next && !hasCls) owner.className = `${owner.className} ${cls}`.trim();
      if (!next && hasCls) owner.className = owner.className.split(/\s+/).filter((tok) => tok && tok !== cls).join(" ");
      return next;
    }
  };
}

function matchesSimpleCompound(elem: R10DomNode, compound: string): boolean {
  let rest = compound.trim();
  if (!rest) return false;
  const notMatches = Array.from(rest.matchAll(/:not\(([^)]+)\)/g));
  for (const notItem of notMatches) {
    const inner = notItem[1]!.trim();
    if (inner === "[disabled]" || inner === ":disabled") {
      if (elem.disabled) return false;
    } else if (matchesSimpleCompound(elem, inner)) {
      return false;
    }
  }
  rest = rest.replace(/:not\([^)]*\)/g, "");
  const attrRegex = /\[([^\]=]+)(?:=['"]?([^'"\]]*)['"]?)?\]/g;
  let attrMatch = attrRegex.exec(rest);
  while (attrMatch) {
    const actual = elem.getAttribute(attrMatch[1]!.trim());
    if (actual === null) return false;
    if (attrMatch[2] !== undefined && actual !== attrMatch[2]) return false;
    attrMatch = attrRegex.exec(rest);
  }
  rest = rest.replace(attrRegex, "");
  const idMatch = rest.match(/#([A-Za-z0-9_-]+)/);
  if (idMatch && elem.id !== idMatch[1]) return false;
  rest = rest.replace(/#[A-Za-z0-9_-]+/g, "");
  for (const clsMatch of rest.matchAll(/\.([A-Za-z0-9_-]+)/g)) {
    if (!elem.classList.contains(clsMatch[1]!)) return false;
  }
  rest = rest.replace(/\.[A-Za-z0-9_-]+/g, "").trim();
  return !rest || rest === "*" || elem.tagName.toLowerCase() === rest.toLowerCase();
}

function matchesSelectorOnNode(elem: R10DomNode, rawSelector: string): boolean {
  const clean = rawSelector.replace(/^:scope\s*>\s*/, "").trim();
  if (!clean) return false;
  if (clean.includes(",")) return clean.split(",").some((part) => matchesSelectorOnNode(elem, part));
  const parts = clean.split(/\s+/).filter((tok) => tok !== ">");
  if (parts.length === 1) return matchesSimpleCompound(elem, parts[0]!);
  if (!matchesSimpleCompound(elem, parts[parts.length - 1]!)) return false;
  let cursor = elem.parentElement;
  for (let i = parts.length - 2; i >= 0; i -= 1) {
    while (cursor && !matchesSimpleCompound(cursor, parts[i]!)) cursor = cursor.parentElement;
    if (!cursor) return false;
    cursor = cursor.parentElement;
  }
  return true;
}

let activeMockDocRef: { activeElement: R10DomNode | null; body: R10DomNode } | null = null;

function parseHtmlIntoNode(parent: R10DomNode, html: string): void {
  const tagRegex = /<([a-zA-Z0-9]+)(?:\s+([^/>]*))?(?:\/>|>([\s\S]*?)<\/\1>)/g;
  let match = tagRegex.exec(html);
  while (match !== null) {
    const child = new R10DomNode(match[1]!);
    const attrReg = /([a-zA-Z0-9_-]+)(?:=["']([^"']*)["'])?/g;
    let attrHit = attrReg.exec(match[2] ?? "");
    while (attrHit !== null) {
      if (attrHit[1]) child.setAttribute(attrHit[1], attrHit[2] ?? "");
      attrHit = attrReg.exec(match[2] ?? "");
    }
    const inner = match[3] ?? "";
    if (/<[a-zA-Z0-9]+/.test(inner)) {
      const plainLead = inner.replace(/<[\s\S]*$/, "");
      if (plainLead) {
        const txtNode = new R10DomNode("#text");
        txtNode.nodeType = 3;
        txtNode.nodeValue = plainLead;
        txtNode.rawTextVal = plainLead;
        child.appendChild(txtNode);
      }
      parseHtmlIntoNode(child, inner);
    } else {
      child.textContent = inner;
    }
    parent.appendChild(child);
    match = tagRegex.exec(html);
  }
}

class R10DomNode {
  public static readonly ELEMENT_NODE = 1;
  public static readonly TEXT_NODE = 3;
  public tagName: string;
  public nodeType = 1;
  public nodeValue: string | null = null;
  public id = "";
  public className = "";
  public rawTextVal = "";
  public value = "";
  public type = "";
  public src = "";
  public currentSrc = "";
  public href = "";
  public alt = "";
  public title = "";
  public placeholder = "";
  public contentEditable = "true";
  public isContentEditable = true;
  public readOnly = false;
  public disabled = false;
  public hidden = false;
  public draggable = false;
  public controls = false;
  public preload = "";
  public disablePictureInPicture = false;
  public spellcheck = false;
  public wrap = "";
  public offsetTop = 0;
  public offsetLeft = 0;
  public offsetWidth = 160;
  public offsetHeight = 28;
  public clientWidth = 800;
  public clientHeight = 600;
  public width = 600;
  public height = 800;
  public oncontextmenu: ((ev: unknown) => void) | null = null;
  public parentElement: R10DomNode | null = null;
  public parentNode: R10DomNode | null = null;
  public children: R10DomNode[] = [];
  public childNodes: R10DomNode[] = [];
  public readonly dataset: Record<string, string | undefined>;
  public readonly classList: ReturnType<typeof createClassListBridge>;
  private readonly attrs = new Map<string, string>();
  private readonly styleMap = new Map<string, string>();
  private readonly styleProxy: Record<string, unknown>;
  private readonly listeners = new Map<string, Array<(ev: unknown) => void>>();

  public constructor(tag = "div") {
    this.tagName = tag.toUpperCase();
    this.styleProxy = createStyleProxy(this.styleMap);
    this.classList = createClassListBridge(this);
    this.dataset = new Proxy({} as Record<string, string | undefined>, {
      get: (_target, propKey: string | symbol) =>
        typeof propKey === "string" ? this.attrs.get(camelToDataAttr(propKey)) : undefined,
      set: (_target, propKey: string | symbol, val: string | undefined) => {
        if (typeof propKey !== "string") return true;
        const attr = camelToDataAttr(propKey);
        if (val === undefined) this.attrs.delete(attr);
        else this.attrs.set(attr, String(val));
        return true;
      },
      deleteProperty: (_target, propKey: string | symbol) => {
        if (typeof propKey === "string") this.attrs.delete(camelToDataAttr(propKey));
        return true;
      }
    });
  }

  public get isConnected(): boolean {
    let cur: R10DomNode | null = this;
    while (cur) {
      if (cur === activeMockDocRef?.body) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  public get firstChild(): R10DomNode | null { return this.childNodes[0] ?? null; }
  public get nextSibling(): R10DomNode | null {
    if (!this.parentElement) return null;
    const idx = this.parentElement.childNodes.indexOf(this);
    return idx >= 0 ? (this.parentElement.childNodes[idx + 1] ?? null) : null;
  }
  public get style(): Record<string, unknown> { return this.styleProxy; }
  public set style(val: unknown) {
    if (typeof val === "string") (this.styleProxy as { cssText: string }).cssText = val;
  }

  public get textContent(): string {
    if (this.nodeType === 3) return this.nodeValue ?? this.rawTextVal;
    if (this.childNodes.length === 0) return this.rawTextVal;
    return this.rawTextVal + this.childNodes.map((ch) => ch.textContent).join("");
  }

  public set textContent(val: string) {
    const str = String(val ?? "");
    this.rawTextVal = str;
    if (this.nodeType === 3) this.nodeValue = str;
    for (const ch of this.childNodes) { ch.parentElement = null; ch.parentNode = null; }
    this.children = [];
    this.childNodes = [];
  }

  public get innerHTML(): string {
    if (this.childNodes.length === 0) return this.rawTextVal;
    return this.childNodes.map((ch) => (ch.nodeType === 3 ? (ch.nodeValue ?? "") : ch.outerHTML)).join("");
  }

  public set innerHTML(html: string) {
    this.textContent = "";
    if (!html) return;
    if (!html.includes("<")) { this.rawTextVal = html; return; }
    parseHtmlIntoNode(this, html);
  }

  public get outerHTML(): string {
    const tagLow = this.tagName.toLowerCase();
    const attrPairs: string[] = [];
    if (this.id) attrPairs.push(`id="${this.id}"`);
    if (this.className) attrPairs.push(`class="${this.className}"`);
    for (const [attrKey, attrVal] of this.attrs.entries()) {
      if (attrKey !== "id" && attrKey !== "class") attrPairs.push(`${attrKey}="${attrVal}"`);
    }
    const attrStr = attrPairs.length > 0 ? ` ${attrPairs.join(" ")}` : "";
    return `<${tagLow}${attrStr}>${this.innerHTML}</${tagLow}>`;
  }

  public setAttribute(attrKey: string, val: string): void {
    const str = String(val);
    if (attrKey === "id") this.id = str;
    else if (attrKey === "class") this.className = str;
    else if (attrKey === "src") this.src = str;
    else if (attrKey === "value") this.value = str;
    else if (attrKey === "contenteditable") { this.contentEditable = str; this.isContentEditable = str !== "false"; }
    else if (attrKey === "style") (this.style as { cssText: string }).cssText = str;
    this.attrs.set(attrKey, str);
  }

  public getAttribute(attrKey: string): string | null {
    if (attrKey === "id") return this.id || null;
    if (attrKey === "class") return this.className || null;
    if (attrKey === "src") return this.src || this.attrs.get("src") || null;
    if (attrKey === "contenteditable") return this.attrs.get("contenteditable") ?? this.contentEditable;
    return this.attrs.get(attrKey) ?? null;
  }

  public get attributes(): Array<{ name: string; value: string }> {
    return Array.from(this.attrs.entries()).map(([name, value]) => ({ name, value }));
  }

  public hasAttribute(attrKey: string): boolean {
    return this.getAttribute(attrKey) !== null;
  }

  public getAttributeNames(): string[] {
    const names = new Set<string>(this.attrs.keys());
    if (this.id) names.add("id");
    if (this.className) names.add("class");
    return [...names];
  }

  public removeAttribute(attrKey: string): void {
    if (attrKey === "id") this.id = "";
    if (attrKey === "src") this.src = "";
    this.attrs.delete(attrKey);
    if (attrKey.startsWith("data-")) delete this.dataset[dataAttrToCamel(attrKey)];
  }

  public appendChild(child: R10DomNode): R10DomNode {
    if (child.tagName === "FRAGMENT") {
      for (const sub of [...child.childNodes]) this.appendChild(sub);
      return child;
    }
    if (child.parentElement) child.remove();
    child.parentElement = this;
    child.parentNode = this;
    if (child.nodeType !== 3) this.children.push(child);
    this.childNodes.push(child);
    return child;
  }

  public insertBefore(newNode: R10DomNode, refNode: R10DomNode | null): R10DomNode {
    if (!refNode) return this.appendChild(newNode);
    if (newNode.parentElement) newNode.remove();
    newNode.parentElement = this;
    newNode.parentNode = this;
    const childIdx = this.childNodes.indexOf(refNode);
    if (childIdx >= 0) this.childNodes.splice(childIdx, 0, newNode);
    else this.childNodes.push(newNode);
    if (newNode.nodeType !== 3) {
      const elemIdx = this.children.indexOf(refNode);
      if (elemIdx >= 0) this.children.splice(elemIdx, 0, newNode);
      else this.children.push(newNode);
    }
    return newNode;
  }

  public replaceChildren(...items: Array<R10DomNode | string>): void {
    this.textContent = "";
    this.append(...items);
  }

  public append(...items: Array<R10DomNode | string>): void {
    for (const item of items) {
      if (typeof item === "string") {
        const txt = new R10DomNode("#text");
        txt.nodeType = 3;
        txt.nodeValue = item;
        txt.rawTextVal = item;
        this.appendChild(txt);
      } else {
        this.appendChild(item);
      }
    }
  }

  public remove(): void {
    if (!this.parentElement) return;
    this.parentElement.children = this.parentElement.children.filter((ch) => ch !== this);
    this.parentElement.childNodes = this.parentElement.childNodes.filter((ch) => ch !== this);
    this.parentElement = null;
    this.parentNode = null;
  }

  public replaceWith(replacement: R10DomNode): void {
    if (!this.parentElement) return;
    this.parentElement.insertBefore(replacement, this);
    this.remove();
  }

  public cloneNode(deep = false): R10DomNode {
    const cloned = new R10DomNode(this.tagName.toLowerCase());
    cloned.nodeType = this.nodeType;
    cloned.nodeValue = this.nodeValue;
    cloned.rawTextVal = this.rawTextVal;
    cloned.id = this.id;
    cloned.className = this.className;
    cloned.value = this.value;
    cloned.src = this.src;
    for (const [attrKey, attrVal] of this.attrs.entries()) cloned.attrs.set(attrKey, attrVal);
    if (deep) {
      for (const ch of this.childNodes) cloned.appendChild(ch.cloneNode(true));
    }
    return cloned;
  }

  public contains(other: R10DomNode | null): boolean {
    let cur = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  public matches(sel: string): boolean { return matchesSelectorOnNode(this, sel); }
  public closest(sel: string): R10DomNode | null {
    let cur: R10DomNode | null = this;
    while (cur) {
      if (matchesSelectorOnNode(cur, sel)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  public querySelectorAll<T = R10DomNode>(selector: string): T[] {
    const out: T[] = [];
    const walk = (cur: R10DomNode): void => {
      if (cur.nodeType === 1 && matchesSelectorOnNode(cur, selector)) out.push(cur as unknown as T);
      for (const ch of cur.children) walk(ch);
    };
    for (const ch of this.children) walk(ch);
    return out;
  }

  public querySelector<T = R10DomNode>(selector: string): T | null {
    return this.querySelectorAll<T>(selector)[0] ?? null;
  }

  public addEventListener(evType: string, handler: (ev: unknown) => void): void {
    const list = this.listeners.get(evType) ?? [];
    list.push(handler);
    this.listeners.set(evType, list);
  }

  public removeEventListener(evType: string, handler: (ev: unknown) => void): void {
    const list = this.listeners.get(evType) ?? [];
    this.listeners.set(evType, list.filter((item) => item !== handler));
  }

  public dispatchEvent(rawEv: Record<string, unknown>): boolean {
    if (!rawEv.target) rawEv.target = this;
    let stopped = false;
    const origStop = rawEv.stopPropagation as (() => void) | undefined;
    rawEv.stopPropagation = () => { stopped = true; origStop?.(); };
    if (!rawEv.preventDefault) rawEv.preventDefault = () => { rawEv.defaultPrevented = true; };
    let cur: R10DomNode | null = this;
    while (cur) {
      for (const fn of [...(cur.listeners.get(String(rawEv.type ?? "")) ?? [])]) fn(rawEv);
      if (stopped || !rawEv.bubbles) break;
      cur = cur.parentElement;
    }
    return !rawEv.defaultPrevented;
  }

  public click(): void { this.dispatchEvent({ type: "click", bubbles: true }); }
  public focus(): void { if (activeMockDocRef) activeMockDocRef.activeElement = this; this.dispatchEvent({ type: "focus" }); }
  public blur(): void { if (activeMockDocRef?.activeElement === this) activeMockDocRef.activeElement = null; this.dispatchEvent({ type: "blur" }); }
  public pause(): void {}
  public load(): void {}
  public scrollIntoView(): void {}
  public getBoundingClientRect() {
    return { x: 0, y: 0, left: 0, top: 0, width: this.offsetWidth, height: this.offsetHeight, right: this.offsetWidth, bottom: this.offsetHeight };
  }
  public getContext() {
    return {
      font: "", fillStyle: "", strokeStyle: "", lineWidth: 1, textAlign: "left",
      clearRect: () => undefined, fillRect: () => undefined, strokeRect: () => undefined,
      beginPath: () => undefined, moveTo: () => undefined, lineTo: () => undefined,
      stroke: () => undefined, fillText: () => undefined, save: () => undefined,
      restore: () => undefined, translate: () => undefined, rotate: () => undefined,
      measureText: (txt: string) => ({ width: txt.length * 8, actualBoundingBoxAscent: 10, actualBoundingBoxDescent: 3 })
    };
  }
}

function findByIdRecursive(root: R10DomNode, targetId: string): R10DomNode | null {
  if (root.id === targetId) return root;
  for (const ch of root.children) {
    const found = findByIdRecursive(ch, targetId);
    if (found) return found;
  }
  return null;
}

function createSyntheticEvent(evType: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  const evObj: Record<string, unknown> = {
    type: evType,
    bubbles: true,
    cancelable: true,
    defaultPrevented: false,
    ...extra
  };
  evObj.preventDefault = () => { evObj.defaultPrevented = true; };
  evObj.stopPropagation = () => undefined;
  return evObj;
}

let mockSelectionAnchor: R10DomNode | null = null;

function installGlobalMockConstructors(): void {
  vi.stubGlobal("Node", R10DomNode);
  vi.stubGlobal("NodeFilter", { SHOW_TEXT: 4, SHOW_ELEMENT: 1 });
  vi.stubGlobal("Element", R10DomNode);
  vi.stubGlobal("HTMLElement", R10DomNode);
  vi.stubGlobal("HTMLInputElement", R10DomNode);
  vi.stubGlobal("HTMLTextAreaElement", R10DomNode);
  vi.stubGlobal("HTMLAnchorElement", R10DomNode);
  vi.stubGlobal("DOMRect", class {
    public left: number;
    public top: number;
    public right: number;
    public bottom: number;
    public constructor(public x = 0, public y = 0, public width = 0, public height = 0) {
      this.left = x;
      this.top = y;
      this.right = x + width;
      this.bottom = y + height;
    }
  });
  vi.stubGlobal("DOMParser", class {
    public parseFromString(html: string): { body: R10DomNode } {
      const body = new R10DomNode("body");
      body.innerHTML = html;
      return { body };
    }
  });
  vi.stubGlobal("MutationObserver", class {
    public observe(): void {}
    public disconnect(): void {}
    public takeRecords(): unknown[] { return []; }
  });
  vi.stubGlobal("FontFace", class {
    public load(): Promise<unknown> { return Promise.resolve(this); }
  });
}

function installRound10DomEnvironment(): void {
  installGlobalMockConstructors();
  const htmlEl = new R10DomNode("html");
  const head = new R10DomNode("head");
  const body = new R10DomNode("body");
  const docListeners = new Map<string, Array<(ev: unknown) => void>>();
  const winListeners = new Map<string, Array<(ev: unknown) => void>>();
  const docMock = {
    head,
    body,
    documentElement: htmlEl,
    activeElement: null as R10DomNode | null,
    fonts: { add: () => undefined, ready: Promise.resolve() },
    createElement: (tag: string) => new R10DomNode(tag),
    createTextNode: (txt: string) => Object.assign(new R10DomNode("#text"), { nodeType: 3, nodeValue: txt, rawTextVal: txt }),
    createDocumentFragment: () => new R10DomNode("fragment"),
    createTreeWalker: () => ({ nextNode: () => null }),
    createRange: () => ({
      startContainer: body,
      endContainer: body,
      startOffset: 0,
      endOffset: 0,
      collapsed: true,
      selectNodeContents: (node: R10DomNode) => { mockSelectionAnchor = node; },
      collapse: () => undefined,
      setStart: () => undefined,
      setEnd: () => undefined,
      cloneRange: () => ({}),
      getClientRects: () => []
    }),
    execCommand: () => true,
    getElementById: (id: string) => findByIdRecursive(body, id) ?? findByIdRecursive(head, id),
    querySelector: (sel: string) => body.querySelector(sel) ?? head.querySelector(sel),
    querySelectorAll: (sel: string) => [...head.querySelectorAll(sel), ...body.querySelectorAll(sel)],
    addEventListener: (evType: string, fn: (ev: unknown) => void) => {
      docListeners.set(evType, [...(docListeners.get(evType) ?? []), fn]);
    },
    removeEventListener: (evType: string, fn: (ev: unknown) => void) => {
      docListeners.set(evType, (docListeners.get(evType) ?? []).filter((item) => item !== fn));
    },
    dispatchEvent: (ev: Record<string, unknown>) => {
      for (const fn of [...(docListeners.get(String(ev.type ?? "")) ?? [])]) fn(ev);
      return !ev.defaultPrevented;
    }
  };
  activeMockDocRef = docMock;
  const winMock = {
    document: docMock,
    innerWidth: 1280,
    innerHeight: 800,
    location: { search: "" },
    localStorage: { getItem: () => "web", setItem: () => undefined },
    speechSynthesis: { cancel: () => undefined },
    print: () => undefined,
    getComputedStyle: (el?: R10DomNode) => {
      const baseStyles: Record<string, unknown> = {
        display: (el?.style as { display?: string })?.display || "block",
        overflowY: "visible",
        whiteSpace: "normal",
        fontSize: "14px",
        fontFamily: "Calibri",
        fontWeight: "400",
        fontStyle: "normal",
        textDecorationLine: "none",
        verticalAlign: "baseline",
        textAlign: "left",
        textAlignLast: "auto",
        direction: "ltr",
        getPropertyValue: (propName: string) =>
          (el?.style as { getPropertyValue?: (prop: string) => string })?.getPropertyValue?.(propName) ?? ""
      };
      return new Proxy(baseStyles, {
        get: (target, prop: string | symbol) =>
          typeof prop === "string" ? (prop in target ? target[prop] : "") : undefined
      });
    },
    getSelection: () => ({
      rangeCount: mockSelectionAnchor ? 1 : 0,
      anchorNode: mockSelectionAnchor,
      focusOffset: 0,
      toString: () => "",
      getRangeAt: () => docMock.createRange(),
      removeAllRanges: () => undefined,
      addRange: () => undefined
    }),
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => undefined,
    setTimeout: () => 1,
    clearTimeout: () => undefined,
    addEventListener: (evType: string, fn: (ev: unknown) => void) => {
      winListeners.set(evType, [...(winListeners.get(evType) ?? []), fn]);
    },
    removeEventListener: (evType: string, fn: (ev: unknown) => void) => {
      winListeners.set(evType, (winListeners.get(evType) ?? []).filter((item) => item !== fn));
    },
    dispatchEvent: (ev: Record<string, unknown>) => {
      for (const fn of [...(winListeners.get(String(ev.type ?? "")) ?? [])]) fn(ev);
      return !ev.defaultPrevented;
    }
  };
  vi.stubGlobal("document", docMock);
  vi.stubGlobal("window", winMock);
  vi.stubGlobal("fetch", () => Promise.resolve({
    ok: true,
    json: () => Promise.resolve({ pinyinMap: {}, polyphoneWords: {}, secPhrases: {}, firRules: [], wordFreq: {}, wordArtPresets: [], themes: [] })
  }));
}

function buildFullPermissions(overrides?: Partial<EditorPermissions>): EditorPermissions {
  return {
    edit: true,
    comment: true,
    review: true,
    fillForms: true,
    modifyFilter: true,
    modifyContentControl: true,
    protect: true,
    copy: true,
    download: true,
    print: true,
    ...overrides
  };
}

function buildMockFileEntry(overrides?: Partial<FileEntry>): FileEntry {
  return {
    id: "file-media-1",
    roomId: "room-1",
    folderId: null,
    title: "demo-video.mp4",
    ext: ".mp4",
    mimeType: "video/mp4",
    componentKind: "writer",
    sizeBytes: 1024,
    currentVersion: 1,
    versionGroup: 1,
    updatedAt: new Date().toISOString(),
    createdBy: "user-1",
    capabilities: { canEditExisting: true, canDownload: true, canShare: true, canDelete: true },
    ...overrides
  } as FileEntry;
}

function buildMinimalShellState(kind: "writer" | "et" | "wpp" | "pdf") {
  const tabId = `tab-${kind}-1`;
  const record: PerTabDocumentRecord = {
    tabId,
    writerHtml: "<p>Init</p>",
    etState: {
      selectedCoord: "A1",
      selectionEndCoord: "A1",
      activeSheetIndex: 0,
      sheets: [{ sheetName: "Sheet1", cells: { A1: "10" }, styles: {} }]
    },
    wppSlides: createInitialWppSlides(),
    activeSlideIndex: 0,
    pdfZoom: 100
  };
  return {
    bundle: { components: [{ kind, tabs: [{ tabId: "TabHome", label: "Home", groups: [] }], contextualTabs: [] }] },
    activeComponentIndex: 0,
    activeRibbonTabId: "TabHome",
    docTabs: [{ tabId, title: "Doc", kind, isModified: false }],
    openDocTabs: [{ tabId, title: "Doc", kind, isModified: false }],
    activeDocTabId: tabId,
    recordsByTabId: { [tabId]: record },
    activeContextualTabs: [],
    lastCommandStatus: "Ready",
    isMacroDrawerOpen: false,
    macroSourceCode: "",
    pdfBlobUrl: undefined
  };
}

let activeGuardInstance: EditorPolicyGuard | null = null;

function mountGuardWithPerms(perms: Partial<EditorPermissions>, initialReadOnly = false): EditorPolicyGuard {
  activeGuardInstance?.dispose();
  const guard = new EditorPolicyGuard(buildFullPermissions(perms), initialReadOnly, () => undefined);
  guard.mount();
  activeGuardInstance = guard;
  return guard;
}

beforeEach(() => {
  mockSelectionAnchor = null;
  installRound10DomEnvironment();
});

afterEach(() => {
  closeActiveMediaPreviewModal();
  unmountActiveWriterCanvas();
  disposeWppPresentationListeners();
  resetPdfTransientToolAndFindState();
  activeGuardInstance?.dispose();
  activeGuardInstance = null;
  vi.restoreAllMocks();
});

describe("R10-13: Writer 中文 IME 组词防广播半成品 & 分页视图远端无损对齐合并", () => {
  it("Web 视图组词期 input 不触发突变广播，compositionend 才发射突变与完成钩子", () => {
    setWriterViewMode("web");
    let mutationCount = 0;
    let endHookCount = 0;
    const unsubscribe = onWriterImeCompositionEnd(() => {
      endHookCount += 1;
    });
    const host = renderWoWriterCanvas("<p>初始段落</p>", () => {
      mutationCount += 1;
    });
    document.body.appendChild(host);
    const pageEl = document.getElementById("wo-writer-active-page") as unknown as R10DomNode;
    expect(pageEl).toBeTruthy();

    pageEl.dispatchEvent(createSyntheticEvent("compositionstart", { data: "" }));
    expect(isWriterImeComposing()).toBe(true);

    pageEl.dispatchEvent(
      createSyntheticEvent("input", {
        data: "zhong'wen",
        inputType: "insertCompositionText",
        isComposing: true
      })
    );
    expect(mutationCount).toBe(0);

    pageEl.dispatchEvent(createSyntheticEvent("compositionend", { data: "中文" }));
    expect(isWriterImeComposing()).toBe(false);
    expect(mutationCount).toBe(1);
    expect(endHookCount).toBe(1);
    unsubscribe();
  });

  it("组词期间收到远端 writer.html 暂存延迟，compositionend 后立即对齐合并保留本地在编块", () => {
    setWriterViewMode("web");
    const host = renderWoWriterCanvas("<p>第一段原文</p><p>第二段本地在编</p><p>第三段结尾</p>", () => undefined);
    document.body.appendChild(host);
    const pageEl = document.getElementById("wo-writer-active-page") as unknown as R10DomNode;
    const secondPara = pageEl.children[1]!;
    pageEl.focus();
    mockSelectionAnchor = secondPara;

    pageEl.dispatchEvent(createSyntheticEvent("compositionstart", { data: "" }));
    const record: PerTabDocumentRecord = { tabId: "t1", writerHtml: pageEl.innerHTML };
    const hooks: MainShellEditorHooks = {
      openComponentTab: () => ({ tabId: "t1", record }),
      getTabInfoById: () => ({ kind: "writer", record, isActive: true }),
      closeTabSilently: () => undefined,
      rerenderShell: () => undefined,
      showToast: () => undefined
    };

    const remoteInsertedTopHtml =
      "<p>远端顶部新增段</p><p>第一段原文</p><p>第二段本地在编</p><p>第三段远端修订</p>";
    applyIncomingCollabDelta(hooks, "t1", "writer.html", { html: remoteInsertedTopHtml });
    expect(pageEl.children.length).toBe(3);

    secondPara.textContent = "第二段本地输入完成";
    pageEl.dispatchEvent(createSyntheticEvent("compositionend", { data: "完成" }));

    const mergedTexts = pageEl.children.map((nodeEl) => nodeEl.textContent);
    expect(mergedTexts).toEqual([
      "远端顶部新增段",
      "第一段原文",
      "第二段本地输入完成",
      "第三段远端修订"
    ]);
    expect(pageEl.children[2]).toBe(secondPara);
  });

  it("分页视图 (.wo-typo-input) 聚焦时识别活动源段落块并执行首尾对齐无损合并", async () => {
    setWriterViewMode("web");
    const host = renderWoWriterCanvas("<p>段一</p><p>段二</p>", () => undefined);
    document.body.appendChild(host);
    setWriterViewMode("page");
    for (let i = 0; i < 8; i += 1) {
      await Promise.resolve();
    }
    const pageEl = document.getElementById("wo-writer-active-page") as unknown as R10DomNode;
    const firstBlock = pageEl.children[0]!;
    const typoInput = document.querySelector<HTMLElement>(".wo-typo-input")!;
    expect(typoInput).toBeTruthy();
    expect(getActiveWriterPageSourceBlock(pageEl as unknown as HTMLElement)).toBe(firstBlock);
    typoInput.focus();
    firstBlock.textContent = "段一本地修改";

    applyParagraphDiffToWriterPage("<p>段一</p><p>段二远端修改</p><p>远端追加段三</p>");
    const blockTexts = pageEl.children.map((el) => el.textContent);
    expect(blockTexts).toEqual(["段一本地修改", "段二远端修改", "远端追加段三"]);
    expect(pageEl.children[0]).toBe(firstBlock);
  });
});

describe("R10-15 后半部分: ET 同步结算事件派发 & 编辑期原地刷新远端其他单元格", () => {
  it("syncDomWriterHtmlIntoRecord 派发 wo:flush-active-cell-edit 事件供 ET 同步落盘草稿", () => {
    const flushSpy = vi.fn();
    window.addEventListener("wo:flush-active-cell-edit", flushSpy);
    const shellState = buildMinimalShellState("et");
    syncDomWriterHtmlIntoRecord(shellState as unknown as Parameters<typeof syncDomWriterHtmlIntoRecord>[0]);
    expect(flushSpy).toHaveBeenCalledTimes(1);
    window.removeEventListener("wo:flush-active-cell-edit", flushSpy);
  });

  it("本地正在编辑 A1 时收到远端 B2 的 cell.set，原地刷新 B2 DOM 且不打断 A1 编辑", () => {
    const tableEl = document.createElement("table");
    const trEl = document.createElement("tr");
    const tdA1 = document.createElement("td");
    tdA1.dataset.coord = "A1";
    const inlineInput = document.createElement("input");
    inlineInput.className = "et-inline-cell-editor";
    inlineInput.value = "local-draft";
    tdA1.appendChild(inlineInput);
    const tdB2 = document.createElement("td");
    tdB2.dataset.coord = "B2";
    tdB2.textContent = "old";
    trEl.append(tdA1, tdB2);
    tableEl.appendChild(trEl);
    document.body.appendChild(tableEl);
    inlineInput.focus();

    const record: PerTabDocumentRecord = {
      tabId: "et-1",
      etState: {
        selectedCoord: "A1",
        selectionEndCoord: "A1",
        activeSheetIndex: 0,
        sheets: [{ sheetName: "Sheet1", cells: { A1: "init", B2: "old" }, styles: {} }]
      }
    };
    const rerenderSpy = vi.fn();
    const hooks: MainShellEditorHooks = {
      openComponentTab: () => ({ tabId: "et-1", record }),
      getTabInfoById: () => ({ kind: "et", record, isActive: true }),
      closeTabSilently: () => undefined,
      rerenderShell: rerenderSpy,
      showToast: () => undefined
    };

    applyIncomingCollabDelta(hooks, "et-1", "cell.set", {
      sheetIndex: 0,
      sheetName: "Sheet1",
      cell: "B2",
      val: "remote-updated"
    });

    expect(rerenderSpy).not.toHaveBeenCalled();
    expect(tdB2.textContent).toBe("remote-updated");
    expect(inlineInput.value).toBe("local-draft");
  });
});

describe("R10-18: html[data-ds-theme=\"dark\"] 在线编辑器深色壳层与白纸保护样式", () => {
  it("shell.css 包含完整深色变量重映射、工具栏表单适配及白纸画布 color-scheme: light 锁定", async () => {
    const fsSpec = "node:fs";
    const pathSpec = "node:path";
    const fsMod = (await import(/* @vite-ignore */ fsSpec)) as {
      readFileSync: (filePath: string, encoding: string) => string;
    };
    const pathMod = (await import(/* @vite-ignore */ pathSpec)) as {
      resolve: (...parts: string[]) => string;
    };
    const cssSource = fsMod.readFileSync(pathMod.resolve("src/styles/shell.css"), "utf8");
    expect(cssSource).toContain('html[data-ds-theme="dark"]');
    expect(cssSource).toContain("--shell-bg:");
    expect(cssSource).toContain("--ribbon-bg:");
    expect(cssSource).toContain("--ribbon-border:");
    expect(cssSource).toContain("--text-primary:");
    expect(cssSource).toContain("--text-secondary:");
    expect(cssSource).toContain("--canvas-bg:");
    expect(cssSource).toContain('html[data-ds-theme="dark"] .et-formula-bar');
    expect(cssSource).toContain('html[data-ds-theme="dark"] .et-formula-input');
    expect(cssSource).toContain('html[data-ds-theme="dark"] .et-name-box');
    expect(cssSource).toContain('html[data-ds-theme="dark"] .writer-find-bar');
    expect(cssSource).toContain('html[data-ds-theme="dark"] .et-find-bar');
    expect(cssSource).toContain('html[data-ds-theme="dark"] .wo-popup-menu');
    expect(cssSource).toContain('html[data-ds-theme="dark"] .wo-modal-dialog input');
    expect(cssSource).toContain('html[data-ds-theme="dark"] .writer-a4-page');
    expect(cssSource).toContain("color-scheme: light;");
  });
});

describe("R10-19: 媒体灯箱防异步 ObjectURL 泄漏/会话过期销毁 & Writer 卸载停止朗读与音视频", () => {
  it("关闭后异步流返回立即 revokeObjectURL，支持 Tab 焦点陷阱与 docspace:session-expired 自动销毁", async () => {
    const revokeSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:mock-media-stream-1");

    const triggerBtn = document.createElement("button");
    triggerBtn.textContent = "Open Media";
    document.body.appendChild(triggerBtn);
    triggerBtn.focus();

    let resolveBytes!: (bytes: Uint8Array) => void;
    const delayedPromise = new Promise<Uint8Array>((res) => {
      resolveBytes = res;
    });
    const fakeApi = {
      createMediaStreamUrl: () => Promise.reject(new Error("fallback")),
      downloadFileBytesForEditor: () => delayedPromise
    } as unknown as DocSpaceApiClient;

    const openTask = openMediaOrCodePreviewModal({
      api: fakeApi,
      file: buildMockFileEntry()
    });
    expect(document.querySelector(".ds-media-lightbox-backdrop")).toBeTruthy();

    closeActiveMediaPreviewModal();
    expect(document.querySelector(".ds-media-lightbox-backdrop")).toBeNull();
    expect(document.activeElement).toBe(triggerBtn);

    resolveBytes(new Uint8Array([1, 2, 3, 4]));
    await openTask;
    expect(revokeSpy).toHaveBeenCalledWith("blob:mock-media-stream-1");

    const instantApi = {
      createMediaStreamUrl: async () => "blob:live-video",
      downloadFileBytesForEditor: async () => new Uint8Array([9, 9])
    } as unknown as DocSpaceApiClient;
    await openMediaOrCodePreviewModal({
      api: instantApi,
      file: buildMockFileEntry(),
      preloadedBytes: new Uint8Array([5, 6, 7])
    });
    const backdrop = document.querySelector<HTMLElement>(".ds-media-lightbox-backdrop")!;
    expect(backdrop).toBeTruthy();

    const closeBtn = backdrop.querySelector<HTMLButtonElement>('[data-modal-close="1"]')!;
    closeBtn.focus();
    document.dispatchEvent(createSyntheticEvent("keydown", { key: "Tab" }) as unknown as Event);

    window.dispatchEvent(new Event("docspace:session-expired"));
    expect(document.querySelector(".ds-media-lightbox-backdrop")).toBeNull();
  });

  it("unmountActiveWriterCanvas 调用 speechSynthesis.cancel 并暂停释放画布内音视频 blob URL", () => {
    const cancelSpeechSpy = vi.fn();
    window.speechSynthesis.cancel = cancelSpeechSpy;
    const revokeSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);

    setWriterViewMode("web");
    const host = renderWoWriterCanvas("<p>媒体段落</p>", () => undefined);
    document.body.appendChild(host);
    const pageEl = document.getElementById("wo-writer-active-page")!;
    const videoEl = document.createElement("video");
    videoEl.setAttribute("src", "blob:writer-vid-1");
    const pauseSpy = vi.spyOn(videoEl, "pause");
    pageEl.appendChild(videoEl);

    unmountActiveWriterCanvas();
    expect(cancelSpeechSpy).toHaveBeenCalledTimes(1);
    expect(pauseSpy).toHaveBeenCalled();
    expect(revokeSpy).toHaveBeenCalledWith("blob:writer-vid-1");
  });
});

describe("R10-20: 隔离底层 #wo-app-root 全局快捷键劫持", () => {
  it("当 .ds-root-shell 可见、存在模态背景或焦点在 #ds-ai-chat-drawer 内时放行全局事件", () => {
    expect(shouldIsolateUnderlyingEditorGlobalEvents(document.body)).toBe(false);

    const dsShell = document.createElement("div");
    dsShell.className = "ds-root-shell";
    document.body.appendChild(dsShell);
    expect(shouldIsolateUnderlyingEditorGlobalEvents(document.body)).toBe(true);

    dsShell.style.display = "none";
    expect(shouldIsolateUnderlyingEditorGlobalEvents(document.body)).toBe(false);

    const modalBackdrop = document.createElement("div");
    modalBackdrop.className = "ds-modal-backdrop";
    document.body.appendChild(modalBackdrop);
    expect(shouldIsolateUnderlyingEditorGlobalEvents(document.body)).toBe(true);
    modalBackdrop.remove();

    const aiDrawer = document.createElement("aside");
    aiDrawer.id = "ds-ai-chat-drawer";
    const chatInput = document.createElement("textarea");
    aiDrawer.appendChild(chatInput);
    document.body.appendChild(aiDrawer);
    expect(shouldIsolateUnderlyingEditorGlobalEvents(chatInput)).toBe(true);
  });
});

describe("R10-21 & R10-22: WPP 只读/comment_only 画布锁止 & Writer 审阅气球修订按钮越权拦截", () => {
  it("WPP 在 comment_only 与只读下禁用图层拖拽缩放、缩略图重排、右键菜单并将备注框设为 readOnly", () => {
    const guard = mountGuardWithPerms({ edit: false, review: false, fillForms: false, comment: true });
    const slides = createInitialWppSlides();
    slides[0]!.stageLayers = [
      {
        layerId: "layer-test-1",
        layerKind: "textbox",
        leftPx: 100,
        topPx: 120,
        widthPx: 200,
        heightPx: 80,
        textContent: "Locked Box"
      }
    ];
    const rootWrap = document.createElement("div");
    rootWrap.id = "wo-app-root";
    const wsMain = document.createElement("div");
    wsMain.className = "wo-workspace-main";
    const wppDom = renderWppPresentationCanvas(slides, 0, () => undefined);
    wsMain.appendChild(wppDom);
    rootWrap.appendChild(wsMain);
    document.body.appendChild(rootWrap);

    const notesInput = document.getElementById("wo-wpp-notes-input") as HTMLInputElement;
    expect(notesInput.readOnly).toBe(true);

    const thumbEl = wppDom.querySelector<HTMLElement>(".wpp-slide-thumb")!;
    expect(thumbEl.draggable).toBe(false);

    const layerEl = wppDom.querySelector<HTMLElement>('[data-layer-id="layer-test-1"]') as unknown as R10DomNode;
    layerEl.dispatchEvent(createSyntheticEvent("mousedown", { clientX: 110, clientY: 130 }));
    window.dispatchEvent(createSyntheticEvent("mousemove", { clientX: 260, clientY: 280 }) as unknown as Event);
    window.dispatchEvent(createSyntheticEvent("mouseup") as unknown as Event);
    expect(slides[0]!.stageLayers![0]!.leftPx).toBe(100);
    expect(slides[0]!.stageLayers![0]!.topPx).toBe(120);

    guard.upgradeToEditableNow(buildFullPermissions({ edit: true }));
    reassertActiveEditorReadOnlyDomLock();
    notesInput.readOnly = false;
    guard.enforceReadOnlyNow();
    expect(notesInput.readOnly).toBe(true);
  });

  it("Writer 在 review_only / comment_only 下隐藏审阅气球接受拒绝按钮并拦截动态降级后的点击", () => {
    const pageEl = document.createElement("div");
    pageEl.id = "wo-writer-active-page";
    const paraEl = document.createElement("p");
    const insEl = document.createElement("ins");
    insEl.className = "wo-rev-ins";
    insEl.textContent = "新增内容";
    paraEl.appendChild(insEl);
    pageEl.appendChild(paraEl);
    document.body.appendChild(pageEl);

    const guard = mountGuardWithPerms({ edit: false, review: true, comment: true, fillForms: false });
    expect(checkActiveEditorCommandAllowed("writer", "acceptchange", false).allowed).toBe(false);
    const reviewCards = buildWriterReviewCards(pageEl, () => undefined);
    expect(reviewCards.length).toBe(1);
    expect(reviewCards[0]!.card.querySelector(".wo-rev-mini-btn.accept")).toBeNull();
    expect(reviewCards[0]!.card.querySelector(".wo-rev-mini-btn.reject")).toBeNull();

    guard.upgradeToEditableNow(buildFullPermissions({ edit: true }));
    const editableCards = buildWriterReviewCards(pageEl, () => undefined);
    const acceptBtn = editableCards[0]!.card.querySelector<HTMLButtonElement>(".wo-rev-mini-btn.accept")!;
    expect(acceptBtn).toBeTruthy();

    guard.upgradeToEditableNow(buildFullPermissions({ edit: false, review: true }));
    acceptBtn.click();
    expect(pageEl.querySelector("ins.wo-rev-ins")).not.toBeNull();
  });
});

describe("R10-23 & R10-24: 禁下载 PDF 旁路泄密封堵、填表批注锁止 & 退出瞬态浮层与工具态清理", () => {
  it("禁下载会话封堵 PDF 提取/拆分/转图/导出批注与打印，并在只读与 fill_forms_only 下收紧画布批注", () => {
    const printSpy = vi.fn();
    window.print = printSpy;
    const clickAnchorSpy = vi.spyOn(R10DomNode.prototype, "click");

    const guard = mountGuardWithPerms({
      edit: false,
      review: false,
      comment: false,
      fillForms: true,
      download: false,
      print: true
    });
    expect(canActiveEditorDownload()).toBe(false);
    expect(canActiveEditorPrint()).toBe(false);

    loadExtractedPdfPagesIntoStore([
      {
        pageNumber: 1,
        title: "Form PDF",
        paragraphs: ["Field 1"],
        rawParagraphs: ["Field 1"],
        tableRows: [],
        strokes: [{ tool: "highlight", points: [{ x: 20, y: 20 }, { x: 80, y: 20 }] }]
      }
    ]);

    applyCommandToPdfZoom(100, "pageextract", "提取页面", "1");
    applyCommandToPdfZoom(100, "pagesplit", "拆分文档", "1");
    applyCommandToPdfZoom(100, "pdftophoto", "PDF转图片");
    applyCommandToPdfZoom(100, "postil_export", "导出批注");
    applyCommandToPdfZoom(100, "print", "打印");
    expect(clickAnchorSpy).not.toHaveBeenCalled();
    expect(printSpy).not.toHaveBeenCalled();

    applyCommandToPdfZoom(100, "graffiti", "涂鸦");
    expect(getCurrentPdfAnnotTool()).toBe("hand");
    applyCommandToPdfZoom(100, "postil_clearall", "清空批注");
    const snapAfterBlockedClear = capturePdfTabSnapshot();
    expect(JSON.parse(snapAfterBlockedClear.pagesJson!)[0].strokes.length).toBe(1);

    const filledStroke = addPdfFreeTextAnnotation(0, 0.2, 0.3, "张三填表");
    expect(filledStroke).not.toBeNull();

    guard.enforceReadOnlyNow();
    const pdfView = renderPdfReaderCanvas(100);
    document.body.appendChild(pdfView);
    expect(addPdfFreeTextAnnotation(0, 0.4, 0.4, "越权写入")).toBeNull();
  });

  it("退出编辑器清理 WPP 全屏放映层与全部模态浮层，且重置跨会话 PDF 瞬态工具为 hand", () => {
    const slides = createInitialWppSlides();
    slides[0]!.advanceAfterSec = 5;
    launchSlideShowPresenterOverlay(slides, 0);
    expect(document.getElementById("wo-wpp-presenter-overlay")).not.toBeNull();

    disposeWppPresentationListeners();
    expect(document.getElementById("wo-wpp-presenter-overlay")).toBeNull();

    for (const idName of [
      "wo-pdf-freetext-modal",
      "wo-pdf-signature-modal",
      "wo-pdf-page-range-modal",
      "wo-pdf-watermark-modal"
    ]) {
      const modalNode = document.createElement("div");
      modalNode.id = idName;
      document.body.appendChild(modalNode);
    }
    const backdropEl = document.createElement("div");
    backdropEl.className = "wo-modal-backdrop";
    document.body.appendChild(backdropEl);

    const shellState = buildMinimalShellState("pdf");
    cleanupTransientEditorOverlaysAndState(
      shellState as unknown as Parameters<typeof cleanupTransientEditorOverlaysAndState>[0]
    );
    expect(document.getElementById("wo-pdf-freetext-modal")).toBeNull();
    expect(document.getElementById("wo-pdf-signature-modal")).toBeNull();
    expect(document.getElementById("wo-pdf-page-range-modal")).toBeNull();
    expect(document.getElementById("wo-pdf-watermark-modal")).toBeNull();
    expect(document.querySelector(".wo-modal-backdrop")).toBeNull();

    restorePdfTabSnapshot({ ...capturePdfTabSnapshot(), toolMode: "graffiti" });
    openPdfFindBarAndFocus();
    expect(getCurrentPdfAnnotTool()).toBe("graffiti");

    resetPdfTransientToolAndFindState();
    expect(getCurrentPdfAnnotTool()).toBe("hand");
  });
});
