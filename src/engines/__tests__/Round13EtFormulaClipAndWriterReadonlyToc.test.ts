import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorPolicyGuard } from "../../docspace/editorWatermarkAndGuards";
import type { EditorPermissions } from "../../docspace/types";
import {
  MAX_CLIPBOARD_MERGE_SPAN,
  MAX_CLIPBOARD_PASTE_COLS,
  MAX_CLIPBOARD_PASTE_ROWS,
  applyInterchangeGridToSheet,
  buildRichClipboardPayloadFromRange,
  convertPlainClipboardTextToGrid,
  parseHtmlClipboardToGrid
} from "../EtClipboardRichInterop";
import { ensureWorksheetRuntimeObjects } from "../EtContextualTabActivator";
import { evaluateFormulaCellWithAst } from "../EtFormulaEvaluator";
import { computeDynamicSheetGridBounds } from "../EtSelectionAndKeyNavEngine";
import {
  applyCommandToEtSpreadsheet,
  createInitialEtState,
  renderEtSpreadsheetCanvas,
  type EtSpreadsheetState,
  type EtWorksheetData
} from "../EtSpreadsheetCanvas";
import {
  deleteWorksheetAndInvalidateReferences,
  formatFormulaSheetNameForRef,
  renameWorksheetAndFixReferences
} from "../EtWorksheetActions";
import { classifyImportedHiddenRows } from "../EtXlsxStyleAndMetaHelper";
import {
  MAX_INLINE_DATA_IMAGE_CHARS,
  MAX_TOTAL_INLINE_DATA_IMAGE_CHARS,
  sanitizeUntrustedRichHtml
} from "../HtmlSanitizer";
import { DEFAULT_LINE_NUMBERING } from "../LineNumbering";
import { renderWoWriterCanvas, setWriterViewMode } from "../WoWriterCanvas";
import { refreshAllFieldsInPage } from "../WriterAutoCorrectAndFields";
import {
  findBookmarkOrAnchorTarget,
  openUpdateTocChoiceDialog
} from "../WriterBookmarkAndCommentDialogs";
import {
  insertOrReplaceTocWithRealLayout,
  readTocOptionsFromElement,
  registerTocRealPageNumberResolver,
  registerTocSyncRelayoutTrigger,
  type TocGenerationOptions
} from "../WriterTocDialog";
import {
  createWriterTypoPageView,
  type WriterTypoPageViewHost
} from "../WriterTypoPageView";

const VOID_HTML_TAGS = new Set(["img", "input", "br", "hr", "col", "meta", "link", "source"]);

function camelToDataAttr(camelKey: string): string {
  return `data-${camelKey.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`)}`;
}

function createStyleProxy(store: Map<string, string>): Record<string, unknown> {
  return new Proxy(store, {
    get(target, prop: string) {
      if (prop === "setProperty") return (keyName: string, valStr: string) => target.set(keyName, valStr);
      if (prop === "getPropertyValue") return (keyName: string) => target.get(keyName) ?? "";
      if (prop === "removeProperty") return (keyName: string) => target.delete(keyName);
      if (prop === "cssText") return Array.from(target.entries()).map(([keyName, valStr]) => `${keyName}:${valStr}`).join(";");
      const kebab = prop.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`);
      return target.get(kebab) ?? target.get(prop) ?? "";
    },
    set(target, prop: string, valStr: string) {
      if (prop === "cssText") {
        target.clear();
        for (const chunk of String(valStr).split(";")) {
          const colonIdx = chunk.indexOf(":");
          if (colonIdx > 0) target.set(chunk.slice(0, colonIdx).trim(), chunk.slice(colonIdx + 1).trim());
        }
        return true;
      }
      target.set(prop.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`), String(valStr));
      return true;
    }
  }) as unknown as Record<string, unknown>;
}

function createClassListBridge(owner: { className: string }): {
  add: (cls: string) => void;
  remove: (cls: string) => void;
  contains: (cls: string) => boolean;
  toggle: (cls: string, force?: boolean) => boolean;
} {
  return {
    add: (cls: string) => {
      if (!owner.className.split(/\s+/).includes(cls)) owner.className = `${owner.className} ${cls}`.trim();
    },
    remove: (cls: string) => {
      owner.className = owner.className.split(/\s+/).filter((item) => item && item !== cls).join(" ");
    },
    contains: (cls: string) => owner.className.split(/\s+/).includes(cls),
    toggle: (cls: string, force?: boolean) => {
      const hasCls = owner.className.split(/\s+/).includes(cls);
      const nextState = force !== undefined ? force : !hasCls;
      if (nextState && !hasCls) owner.className = `${owner.className} ${cls}`.trim();
      if (!nextState && hasCls) owner.className = owner.className.split(/\s+/).filter((item) => item && item !== cls).join(" ");
      return nextState;
    }
  };
}

function createDatasetProxy(attrs: Map<string, string>): Record<string, string | undefined> {
  return new Proxy({} as Record<string, string | undefined>, {
    get(_target, keyName: string) {
      return attrs.get(camelToDataAttr(keyName));
    },
    set(_target, keyName: string, valStr: string | undefined) {
      const attrName = camelToDataAttr(keyName);
      if (valStr === undefined) attrs.delete(attrName);
      else attrs.set(attrName, String(valStr));
      return true;
    },
    deleteProperty(_target, keyName: string) {
      attrs.delete(camelToDataAttr(keyName));
      return true;
    }
  });
}

function matchesSingleCompoundSelector(node: TestDomNode, compound: string): boolean {
  const clean = compound.replace(/^:scope\s*>\s*/, "").replace(/\\(.)/g, "$1").trim();
  if (!clean || node.nodeType !== 1) return false;
  if (clean === "*") return true;
  const tagMatch = clean.match(/^[a-zA-Z0-9_-]+/);
  if (tagMatch && node.tagName.toLowerCase() !== tagMatch[0].toLowerCase()) return false;
  for (const idMatch of clean.matchAll(/#([a-zA-Z0-9_-]+)/g)) {
    if (node.id !== idMatch[1]) return false;
  }
  for (const clsMatch of clean.matchAll(/\.([a-zA-Z0-9_-]+)/g)) {
    if (!node.classList.contains(clsMatch[1])) return false;
  }
  for (const attrMatch of clean.matchAll(/\[([a-zA-Z0-9_:-]+)(?:(\^=|=)['"]?([^'"\]]*)['"]?)?\]/g)) {
    const actualVal = node.getAttribute(attrMatch[1]);
    if (actualVal === null) return false;
    if (attrMatch[2] === "=" && actualVal !== attrMatch[3]) return false;
    if (attrMatch[2] === "^=" && !actualVal.startsWith(attrMatch[3] ?? "")) return false;
  }
  return true;
}

function matchesSelectorChain(node: TestDomNode, chainStr: string): boolean {
  const parts = chainStr.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return false;
  if (!matchesSingleCompoundSelector(node, parts[parts.length - 1])) return false;
  let ancCursor = node.parentElement;
  for (let idx = parts.length - 2; idx >= 0; idx -= 1) {
    while (ancCursor && !matchesSingleCompoundSelector(ancCursor, parts[idx])) {
      ancCursor = ancCursor.parentElement;
    }
    if (!ancCursor) return false;
    ancCursor = ancCursor.parentElement;
  }
  return true;
}

function decodeBasicHtmlEntities(rawText: string): string {
  return rawText
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function parseAttributesOntoNode(targetNode: TestDomNode, attrChunk: string): void {
  const attrPattern = /([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let matchRes = attrPattern.exec(attrChunk);
  while (matchRes !== null) {
    const attrName = matchRes[1];
    const rawVal = matchRes[2] ?? matchRes[3] ?? matchRes[4] ?? "";
    targetNode.setAttribute(attrName, decodeBasicHtmlEntities(rawVal));
    matchRes = attrPattern.exec(attrChunk);
  }
}

function parseHtmlIntoChildren(rootParent: TestDomNode, htmlText: string): void {
  const stack: TestDomNode[] = [rootParent];
  const tokenRegex = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9-]+)\s*>|<([a-zA-Z0-9-]+)((?:\s+(?:"[^"]*"|'[^']*'|[^>"'/])+)*)\s*(\/?)>|([^<]+)/g;
  let tok = tokenRegex.exec(htmlText);
  while (tok !== null) {
    const topNode = stack[stack.length - 1] ?? rootParent;
    if (tok[1]) {
      if (stack.length > 1) stack.pop();
    } else if (tok[2]) {
      const lowerTag = tok[2].toLowerCase();
      const elem = new TestDomNode(lowerTag);
      if (tok[3]) parseAttributesOntoNode(elem, tok[3]);
      topNode.appendChild(elem);
      if (!tok[4] && !VOID_HTML_TAGS.has(lowerTag)) stack.push(elem);
    } else if (tok[5]) {
      const txtNode = new TestDomNode("#text");
      txtNode.nodeType = 3;
      txtNode.data = decodeBasicHtmlEntities(tok[5]);
      txtNode.textContent = txtNode.data;
      topNode.appendChild(txtNode);
    }
    tok = tokenRegex.exec(htmlText);
  }
}

function serializeNodeToHtml(node: TestDomNode): string {
  if (node.nodeType === 3) {
    return node.data.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }
  const lowerTag = node.tagName.toLowerCase();
  const attrPairs = node.serializeAttributes();
  const attrSuffix = attrPairs.length > 0 ? ` ${attrPairs.join(" ")}` : "";
  if (VOID_HTML_TAGS.has(lowerTag)) return `<${lowerTag}${attrSuffix}>`;
  const innerStr = node.childNodes.map((child) => serializeNodeToHtml(child)).join("");
  return `<${lowerTag}${attrSuffix}>${innerStr}</${lowerTag}>`;
}

interface MockDispatchedEvent {
  type?: string;
  target?: unknown;
  bubbles?: boolean;
  cancelable?: boolean;
  defaultPrevented?: boolean;
  propagationStopped?: boolean;
  preventDefault?: () => void;
  stopPropagation?: () => void;
  [extraKey: string]: unknown;
}

class TestDomNode {
  public tagName: string;
  public nodeType = 1;
  public id = "";
  public className = "";
  public data = "";
  public value = "";
  public type = "";
  public name = "";
  public checked = false;
  public selected = false;
  public readOnly = false;
  public isConnected = true;
  public parentElement: TestDomNode | null = null;
  public parentNode: TestDomNode | null = null;
  public children: TestDomNode[] = [];
  public childNodes: TestDomNode[] = [];
  public dataset: Record<string, string | undefined>;
  public readonly classList: ReturnType<typeof createClassListBridge>;
  public readonly attrs = new Map<string, string>();
  private readonly styleMap = new Map<string, string>();
  private readonly styleProxy: Record<string, unknown>;
  private readonly listeners = new Map<string, Array<(ev: MockDispatchedEvent) => void>>();

  public constructor(tag = "div") {
    this.tagName = tag.toUpperCase();
    this.styleProxy = createStyleProxy(this.styleMap);
    this.dataset = createDatasetProxy(this.attrs);
    this.classList = createClassListBridge(this);
  }

  public get style(): Record<string, unknown> { return this.styleProxy; }
  public set style(valStr: unknown) {
    if (typeof valStr === "string") (this.styleProxy as { cssText: string }).cssText = valStr;
  }
  public get content(): TestDomNode { return this; }
  public get firstChild(): TestDomNode | null { return this.childNodes[0] ?? null; }
  public get firstElementChild(): TestDomNode | null { return this.children[0] ?? null; }
  public get nextElementSibling(): TestDomNode | null {
    if (!this.parentElement) return null;
    const idx = this.parentElement.children.indexOf(this);
    return idx >= 0 ? (this.parentElement.children[idx + 1] ?? null) : null;
  }
  public get rows(): TestDomNode[] { return this.querySelectorAll<TestDomNode>("tr"); }
  public get cells(): TestDomNode[] {
    return this.children.filter((ch) => ch.tagName === "TD" || ch.tagName === "TH");
  }
  public get textContent(): string {
    if (this.nodeType === 3) return this.data;
    return this.childNodes.map((ch) => ch.textContent).join("");
  }
  public set textContent(nextTxt: string) {
    if (this.nodeType === 3) { this.data = nextTxt; return; }
    this.children = [];
    this.childNodes = [];
    if (nextTxt !== "") {
      const txtNode = new TestDomNode("#text");
      txtNode.nodeType = 3;
      txtNode.data = nextTxt;
      this.appendChild(txtNode);
    }
  }
  public get innerText(): string { return this.textContent; }
  public get innerHTML(): string {
    return this.childNodes.map((ch) => serializeNodeToHtml(ch)).join("");
  }
  public set innerHTML(markup: string) {
    this.children = [];
    this.childNodes = [];
    if (markup) parseHtmlIntoChildren(this, markup);
  }
  public get outerHTML(): string { return serializeNodeToHtml(this); }
  public set outerHTML(markup: string) {
    if (!this.parentElement) return;
    const holder = new TestDomNode("div");
    parseHtmlIntoChildren(holder, markup);
    const parent = this.parentElement;
    const cIdx = parent.childNodes.indexOf(this);
    const newNodes = [...holder.childNodes];
    for (const nd of newNodes) { nd.parentElement = parent; nd.parentNode = parent; }
    if (cIdx >= 0) parent.childNodes.splice(cIdx, 1, ...newNodes);
    parent.children = parent.childNodes.filter((nd) => nd.nodeType === 1);
    this.parentElement = null;
    this.parentNode = null;
  }

  public serializeAttributes(): string[] {
    const entries = new Map<string, string>(this.attrs);
    if (this.id) entries.set("id", this.id);
    if (this.className) entries.set("class", this.className);
    const cssStr = (this.styleProxy as { cssText: string }).cssText;
    if (cssStr) entries.set("style", cssStr);
    return Array.from(entries.entries()).map(([attrKey, attrVal]) => `${attrKey}="${attrVal.replace(/"/g, "&quot;")}"`);
  }

  public get attributes(): Array<{ name: string; value: string }> {
    const entries = new Map<string, string>(this.attrs);
    if (this.id) entries.set("id", this.id);
    if (this.className) entries.set("class", this.className);
    const cssStr = (this.styleProxy as { cssText: string }).cssText;
    if (cssStr) entries.set("style", cssStr);
    return Array.from(entries.entries()).map(([name, value]) => ({ name, value }));
  }

  public getAttributeNames(): string[] {
    return this.attributes.map((item) => item.name);
  }

  public setAttribute(attrKey: string, attrVal: string): void {
    const lower = attrKey.toLowerCase();
    if (lower === "id") this.id = attrVal;
    else if (lower === "class") this.className = attrVal;
    else if (lower === "style") (this.styleProxy as { cssText: string }).cssText = attrVal;
    else if (lower === "type") this.type = attrVal;
    else if (lower === "value") this.value = attrVal;
    else if (lower === "checked") this.checked = true;
    this.attrs.set(lower, attrVal);
  }

  public getAttribute(attrKey: string): string | null {
    const lower = attrKey.toLowerCase();
    if (lower === "id") return this.id || this.attrs.get("id") || null;
    if (lower === "class") return this.className || this.attrs.get("class") || null;
    if (lower === "style") return (this.styleProxy as { cssText: string }).cssText || null;
    return this.attrs.get(lower) ?? null;
  }

  public hasAttribute(attrKey: string): boolean { return this.getAttribute(attrKey) !== null; }
  public removeAttribute(attrKey: string): void {
    const lower = attrKey.toLowerCase();
    if (lower === "id") this.id = "";
    if (lower === "class") this.className = "";
    if (lower === "style") this.styleMap.clear();
    if (lower === "checked") this.checked = false;
    this.attrs.delete(lower);
  }

  public appendChild(child: TestDomNode): TestDomNode {
    if (child.parentElement) child.remove();
    child.parentElement = this;
    child.parentNode = this;
    if (child.tagName === "OPTION" && (child.selected || !this.value)) this.value = child.value;
    if (child.nodeType === 1) this.children.push(child);
    this.childNodes.push(child);
    return child;
  }

  public insertBefore(newNode: TestDomNode, refNode: TestDomNode | null): TestDomNode {
    if (!refNode) return this.appendChild(newNode);
    if (newNode.parentElement) newNode.remove();
    newNode.parentElement = this;
    newNode.parentNode = this;
    const refIdx = this.childNodes.indexOf(refNode);
    if (refIdx >= 0) this.childNodes.splice(refIdx, 0, newNode);
    else this.childNodes.push(newNode);
    this.children = this.childNodes.filter((nd) => nd.nodeType === 1);
    return newNode;
  }

  public prepend(...nodes: Array<TestDomNode | string>): void {
    for (let idx = nodes.length - 1; idx >= 0; idx -= 1) {
      const item = nodes[idx];
      const nd = typeof item === "string" ? Object.assign(new TestDomNode("#text"), { nodeType: 3, data: item }) : item;
      nd.parentElement = this;
      nd.parentNode = this;
      this.childNodes.unshift(nd);
      if (nd.nodeType === 1) this.children.unshift(nd);
    }
  }

  public append(...nodes: Array<TestDomNode | string>): void {
    for (const item of nodes) {
      if (typeof item === "string") {
        const txtNode = Object.assign(new TestDomNode("#text"), { nodeType: 3, data: item });
        this.appendChild(txtNode);
      } else {
        this.appendChild(item);
      }
    }
  }

  public insertAdjacentHTML(pos: string, markup: string): void {
    const holder = new TestDomNode("div");
    parseHtmlIntoChildren(holder, markup);
    if (pos === "afterbegin") this.prepend(...holder.childNodes);
    else if (pos === "beforeend") this.append(...holder.childNodes);
  }

  public replaceWith(nextNode: TestDomNode): void {
    if (!this.parentElement) return;
    const parent = this.parentElement;
    const cIdx = parent.childNodes.indexOf(this);
    nextNode.parentElement = parent;
    nextNode.parentNode = parent;
    if (cIdx >= 0) parent.childNodes[cIdx] = nextNode;
    parent.children = parent.childNodes.filter((nd) => nd.nodeType === 1);
    this.parentElement = null;
    this.parentNode = null;
  }

  public replaceChildren(...nodes: Array<TestDomNode | string>): void {
    this.children = [];
    this.childNodes = [];
    this.append(...nodes);
  }

  public remove(): void {
    if (!this.parentElement) return;
    const parent = this.parentElement;
    parent.children = parent.children.filter((nd) => nd !== this);
    parent.childNodes = parent.childNodes.filter((nd) => nd !== this);
    this.parentElement = null;
    this.parentNode = null;
  }

  public cloneNode(deep = false): TestDomNode {
    if (this.nodeType === 3) return Object.assign(new TestDomNode("#text"), { nodeType: 3, data: this.data });
    const cloned = new TestDomNode(this.tagName.toLowerCase());
    for (const { name, value } of this.attributes) cloned.setAttribute(name, value);
    cloned.checked = this.checked;
    cloned.value = this.value;
    if (deep) {
      for (const ch of this.childNodes) cloned.appendChild(ch.cloneNode(true));
    }
    return cloned;
  }

  public contains(other: unknown): boolean {
    let cur = other as TestDomNode | null;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  public matches(selector: string): boolean {
    return selector.split(",").some((part) => matchesSelectorChain(this, part));
  }

  public closest<T = TestDomNode>(selector: string): T | null {
    let cur: TestDomNode | null = this;
    while (cur) {
      if (cur.matches(selector)) return cur as unknown as T;
      cur = cur.parentElement;
    }
    return null;
  }

  public querySelectorAll<T = TestDomNode>(selector: string): T[] {
    const groups = selector.split(",").map((part) => part.trim()).filter(Boolean);
    const results: T[] = [];
    const walk = (cursorNode: TestDomNode): void => {
      if (groups.some((grp) => matchesSelectorChain(cursorNode, grp))) results.push(cursorNode as unknown as T);
      for (const ch of cursorNode.children) walk(ch);
    };
    for (const ch of this.children) walk(ch);
    return results;
  }

  public querySelector<T = TestDomNode>(selector: string): T | null {
    return this.querySelectorAll<T>(selector)[0] ?? null;
  }

  public addEventListener(evType: string, handler: (ev: MockDispatchedEvent) => void): void {
    const list = this.listeners.get(evType) ?? [];
    list.push(handler);
    this.listeners.set(evType, list);
  }

  public removeEventListener(evType: string, handler: (ev: MockDispatchedEvent) => void): void {
    const list = this.listeners.get(evType);
    if (list) this.listeners.set(evType, list.filter((fn) => fn !== handler));
  }

  public dispatchEvent(rawEv: MockDispatchedEvent): boolean {
    rawEv.target ??= this;
    rawEv.defaultPrevented ??= false;
    rawEv.preventDefault ??= () => { rawEv.defaultPrevented = true; };
    rawEv.stopPropagation ??= () => { rawEv.propagationStopped = true; };
    let cur: TestDomNode | null = this;
    while (cur) {
      for (const fn of cur.listeners.get(rawEv.type ?? "") ?? []) fn(rawEv);
      if (rawEv.propagationStopped || rawEv.bubbles === false) break;
      cur = cur.parentElement;
    }
    return !rawEv.defaultPrevented;
  }

  public click(): void {
    const wasChecked = this.checked;
    if (this.tagName === "INPUT" && this.type === "checkbox") this.checked = !wasChecked;
    const ev: MockDispatchedEvent = { type: "click", bubbles: true, cancelable: true };
    const allowed = this.dispatchEvent(ev);
    if (!allowed && this.tagName === "INPUT" && this.type === "checkbox") this.checked = wasChecked;
  }

  public focus(): void {}
  public select(): void {}
  public scrollIntoView(): void {}
  public compareDocumentPosition(): number { return 4; }
  public getBoundingClientRect(): { left: number; top: number; width: number; height: number; right: number; bottom: number } {
    if (this.tagName === "TABLE") {
      const totalH = this.rows.reduce((acc, trNode) => acc + trNode.getBoundingClientRect().height, 0) || 48;
      return { left: 0, top: 0, width: 480, height: totalH, right: 480, bottom: totalH };
    }
    if (this.tagName === "TR") {
      const rowH = this.cells[0]?.getBoundingClientRect().height ?? 36;
      return { left: 0, top: 0, width: 480, height: rowH, right: 480, bottom: rowH };
    }
    const widthPx = Number.parseFloat(String((this.style as Record<string, string>).width || "100")) || 100;
    const heightPx = Number.parseFloat(String((this.style as Record<string, string>).height || "48")) || 48;
    return { left: 0, top: 0, width: widthPx, height: heightPx, right: widthPx, bottom: heightPx };
  }
  public getContext(): Record<string, unknown> {
    return {
      font: "",
      measureText: (txt: string) => ({ width: txt.length * 8, actualBoundingBoxAscent: 10, actualBoundingBoxDescent: 3 })
    };
  }
}

class MockDomNodeBase {
  public static readonly ELEMENT_NODE = 1;
  public static readonly TEXT_NODE = 3;
  public static readonly DOCUMENT_POSITION_FOLLOWING = 4;
}

class MockDomRect {
  public left: number;
  public top: number;
  public right: number;
  public bottom: number;
  public constructor(public posX = 0, public posY = 0, public width = 0, public height = 0) {
    this.left = posX;
    this.top = posY;
    this.right = posX + width;
    this.bottom = posY + height;
  }
}

class MockMouseEvent {
  public defaultPrevented = false;
  public propagationStopped = false;
  public bubbles: boolean;
  public cancelable: boolean;
  public button: number;
  public detail: number;
  public clientX: number;
  public clientY: number;
  public constructor(public type: string, init: Record<string, unknown> = {}) {
    this.bubbles = init.bubbles !== false;
    this.cancelable = init.cancelable !== false;
    this.button = Number(init.button ?? 0);
    this.detail = Number(init.detail ?? 1);
    this.clientX = Number(init.clientX ?? 0);
    this.clientY = Number(init.clientY ?? 0);
  }
  public preventDefault(): void { this.defaultPrevented = true; }
  public stopPropagation(): void { this.propagationStopped = true; }
}

function registerDomClassStubs(): void {
  vi.stubGlobal("Node", MockDomNodeBase);
  vi.stubGlobal("NodeFilter", { SHOW_COMMENT: 128, SHOW_TEXT: 4 });
  vi.stubGlobal("DOMRect", MockDomRect);
  vi.stubGlobal("Element", TestDomNode);
  vi.stubGlobal("HTMLElement", TestDomNode);
  vi.stubGlobal("HTMLInputElement", TestDomNode);
  vi.stubGlobal("HTMLTextAreaElement", TestDomNode);
  vi.stubGlobal("HTMLAnchorElement", TestDomNode);
  vi.stubGlobal("HTMLTableElement", TestDomNode);
  vi.stubGlobal("HTMLTableCellElement", TestDomNode);
  vi.stubGlobal("HTMLButtonElement", TestDomNode);
  vi.stubGlobal("HTMLBRElement", TestDomNode);
  vi.stubGlobal("MouseEvent", MockMouseEvent);
  vi.stubGlobal("MutationObserver", class {
    public observe(): void {}
    public disconnect(): void {}
    public takeRecords(): unknown[] { return []; }
  });
  vi.stubGlobal("DOMParser", class {
    public parseFromString(markup: string): Record<string, unknown> {
      const body = new TestDomNode("body");
      body.innerHTML = markup;
      return {
        body,
        querySelector: (sel: string) => body.querySelector(sel),
        querySelectorAll: (sel: string) => body.querySelectorAll(sel)
      };
    }
  });
  vi.stubGlobal("FontFace", class {
    public load(): Promise<unknown> { return Promise.resolve(this); }
  });
}

function buildMockDocumentObject(head: TestDomNode, body: TestDomNode): Record<string, unknown> {
  return {
    head,
    body,
    activeElement: null,
    documentElement: new TestDomNode("html"),
    fonts: { add: () => undefined, ready: Promise.resolve() },
    createElement: (tag: string) => new TestDomNode(tag),
    createTextNode: (txt: string) => Object.assign(new TestDomNode("#text"), { nodeType: 3, data: txt }),
    createDocumentFragment: () => new TestDomNode("fragment"),
    createTreeWalker: () => ({ nextNode: () => null }),
    createRange: () => ({
      collapsed: true,
      startContainer: body,
      endContainer: body,
      startOffset: 0,
      endOffset: 0,
      selectNodeContents: () => undefined,
      collapse: () => undefined,
      setStart: () => undefined,
      setEnd: () => undefined,
      cloneRange: () => ({}),
      toString: () => ""
    }),
    execCommand: () => true,
    getElementById: (idVal: string) => body.querySelector(`#${idVal}`) ?? head.querySelector(`#${idVal}`),
    querySelector: (sel: string) => body.querySelector(sel) ?? head.querySelector(sel),
    querySelectorAll: (sel: string) => [...head.querySelectorAll(sel), ...body.querySelectorAll(sel)],
    addEventListener: () => undefined,
    removeEventListener: () => undefined
  };
}

function createMockComputedStyle(el?: TestDomNode): Record<string, unknown> {
  const baseStyle: Record<string, unknown> = {
    getPropertyValue: (prop: string) => (el?.style as { getPropertyValue?: (key: string) => string })?.getPropertyValue?.(prop) ?? "",
    fontSize: "14px",
    fontFamily: "Calibri",
    fontWeight: "400",
    fontStyle: "normal",
    whiteSpace: "normal",
    textAlign: "left",
    direction: "ltr",
    paddingLeft: "0px",
    paddingRight: "0px",
    paddingTop: "0px",
    paddingBottom: "0px",
    overflowY: "visible"
  };
  return new Proxy(baseStyle, {
    get(target, prop: string) {
      return prop in target ? target[prop] : "";
    }
  });
}

function buildMockWindowObject(
  docMock: Record<string, unknown>,
  winListeners: Map<string, Array<(ev: unknown) => void>>
): Record<string, unknown> {
  return {
    document: docMock,
    innerWidth: 1280,
    innerHeight: 800,
    location: { search: "", hash: "" },
    localStorage: { getItem: () => "web", setItem: () => undefined },
    getComputedStyle: createMockComputedStyle,
    getSelection: () => ({ rangeCount: 0, removeAllRanges: () => undefined, addRange: () => undefined, setBaseAndExtent: () => undefined }),
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => undefined,
    setTimeout: () => 1,
    clearTimeout: () => undefined,
    addEventListener: (evType: string, fn: (ev: unknown) => void) => {
      const arr = winListeners.get(evType) ?? [];
      arr.push(fn);
      winListeners.set(evType, arr);
    },
    removeEventListener: (evType: string, fn: (ev: unknown) => void) => {
      const arr = winListeners.get(evType);
      if (arr) winListeners.set(evType, arr.filter((item) => item !== fn));
    },
    dispatchEvent: (ev: { type?: string }) => {
      for (const fn of winListeners.get(ev.type ?? "") ?? []) fn(ev);
      return true;
    }
  };
}

function installTestDomEnvironment(): { winListeners: Map<string, Array<(ev: unknown) => void>> } {
  const head = new TestDomNode("head");
  const body = new TestDomNode("body");
  const winListeners = new Map<string, Array<(ev: unknown) => void>>();
  registerDomClassStubs();
  const docMock = buildMockDocumentObject(head, body);
  const emptyBundle = { pinyinMap: {}, polyphoneWords: {}, secPhrases: {}, firRules: [], wordFreq: {}, wordArtPresets: [], themes: [] };
  vi.stubGlobal("fetch", () => Promise.resolve({ ok: true, json: () => Promise.resolve(emptyBundle) }));
  vi.stubGlobal("document", docMock);
  vi.stubGlobal("window", buildMockWindowObject(docMock, winListeners));
  return { winListeners };
}

function buildBasePermissions(overrides: Partial<EditorPermissions> = {}): EditorPermissions {
  return {
    edit: false,
    download: true,
    print: true,
    copy: true,
    comment: false,
    review: false,
    fillForms: false,
    modifyFilter: true,
    modifyContentControl: false,
    protect: false,
    ...overrides
  };
}

function buildAllSheetMapFromState(state: EtSpreadsheetState): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  for (const sheetItem of state.sheets) out[sheetItem.sheetName] = sheetItem.cells;
  return out;
}

function createTestTypoHost(onMutated: () => void, onSetHf?: (zone: string, text: string) => void): WriterTypoPageViewHost {
  return {
    getPageSetup: () => ({
      paperKey: "a4",
      landscape: false,
      marginTopTw: 1440,
      marginBottomTw: 1440,
      marginLeftTw: 1800,
      marginRightTw: 1800
    }),
    getDecorations: () => ({
      headerText: "Header",
      footerTemplate: "{PAGE}",
      headerBottomRule: false,
      lineNumbering: { ...DEFAULT_LINE_NUMBERING }
    }),
    onSelectionChange: () => undefined,
    onObjectFocus: () => undefined,
    onContentMutated: onMutated,
    setHeaderFooterText: (zone, text) => onSetHf?.(zone, text),
    onHeaderFooterEditingChange: () => undefined
  };
}

beforeEach(() => {
  installTestDomEnvironment();
});

afterEach(() => {
  registerTocRealPageNumberResolver(null);
  registerTocSyncRelayoutTrigger(null);
  vi.unstubAllGlobals();
});

function verifyRenameLexicalBoundariesAndDefinedNames(): void {
  const state: EtSpreadsheetState = {
    selectedCoord: "A1",
    selectionEndCoord: "A1",
    activeSheetIndex: 0,
    definedNames: {
      GlobalRef: "=SUM(Sheet1!$A$1:$A$3)",
      "Sheet1!LocalRate": "Sheet1!$B$1"
    },
    sheets: [
      { sheetName: "Sheet1", cells: { A1: "10", A2: "20", A3: "30", B1: "0.5" }, styles: {} },
      { sheetName: "MySheet1", cells: { A1: "999" }, styles: {} },
      {
        sheetName: "Summary",
        cells: {
          A1: "=sheet1!A1 + MySheet1!A1",
          A2: '=IF(A1>0, "Sheet1!A1 literal", Sheet1!A2)',
          A3: "=SUM(Sheet1:MySheet1!A1)"
        },
        styles: {}
      }
    ]
  };
  const res = renameWorksheetAndFixReferences(state, 0, "Bob's");
  expect(res.ok).toBe(true);
  const summaryCells = state.sheets[2].cells;
  expect(summaryCells.A1).toBe("='Bob''s'!A1 + MySheet1!A1");
  expect(summaryCells.A2).toBe('=IF(A1>0, "Sheet1!A1 literal", \'Bob\'\'s\'!A2)');
  expect(summaryCells.A3).toBe("=SUM('Bob''s:MySheet1'!A1)");
  expect(state.definedNames?.GlobalRef).toBe("=SUM('Bob''s'!$A$1:$A$3)");
  expect(state.definedNames?.["Bob's!LocalRate"]).toBe("'Bob''s'!$B$1");
  const evalVal = evaluateFormulaCellWithAst("A1", summaryCells, false, 0, buildAllSheetMapFromState(state), state.definedNames);
  expect(evalVal).toBe("1009");
}

function verifyDeleteSheetInvalidatesToRefError(): void {
  const state: EtSpreadsheetState = {
    selectedCoord: "A1",
    selectionEndCoord: "A1",
    activeSheetIndex: 1,
    definedNames: {
      TargetTotal: "=SUM(Detail!A1:A5)",
      RawRange: "Detail!$B$2:$B$4"
    },
    sheets: [
      {
        sheetName: "Main",
        cells: {
          A1: "=Detail!A1",
          A2: "=SUM(Detail!$A$1:$B$5)",
          A3: '=IF(1=1, "Detail!A1", Detail!C3)'
        },
        styles: {}
      },
      { sheetName: "Detail", cells: { A1: "88", C3: "12" }, styles: {} }
    ]
  };
  expect(deleteWorksheetAndInvalidateReferences(state, 1).ok).toBe(true);
  expect(state.sheets[0].cells.A1).toBe("=#REF!");
  expect(state.sheets[0].cells.A2).toBe("=SUM(#REF!)");
  expect(state.sheets[0].cells.A3).toBe('=IF(1=1, "Detail!A1", #REF!)');
  expect(state.definedNames?.TargetTotal).toBe("=SUM(#REF!)");
  expect(state.definedNames?.RawRange).toBe("#REF!");
  state.sheets.push({ sheetName: "Detail", cells: { A1: "777", C3: "555" }, styles: {} });
  expect(evaluateFormulaCellWithAst("A1", state.sheets[0].cells, false, 0, buildAllSheetMapFromState(state))).toBe("#REF!");
}

function verifyClipboardSpanCapAndExternalFormulaBlock(): void {
  const bombHtml = `<table><tr><td rowspan="100000" colspan="100000" data-formula="=HYPERLINK(&quot;https://evil.test&quot;)" style="color:red&quot; onclick=alert(1)">SafeText</td></tr></table>`;
  const parsedExternal = parseHtmlClipboardToGrid(bombHtml)!;
  expect(parsedExternal.cells[0].rawTextOrFormula).toBe("SafeText");
  expect(parsedExternal.cells[0].rowSpan).toBe(MAX_CLIPBOARD_MERGE_SPAN);
  expect(parsedExternal.cells[0].colSpan).toBe(MAX_CLIPBOARD_PASTE_COLS);
  expect(parsedExternal.cells[0].style?.color).toBeUndefined();

  const sheet: EtWorksheetData = { sheetName: "S1", cells: {}, styles: {} };
  applyInterchangeGridToSheet(sheet, "A1", parsedExternal, "all", false);
  const bounds = computeDynamicSheetGridBounds(sheet);
  expect(bounds.rowCount).toBeLessThanOrEqual(MAX_CLIPBOARD_PASTE_ROWS);
  expect(bounds.colCount).toBeLessThanOrEqual(MAX_CLIPBOARD_PASTE_COLS);

  const trusted = buildRichClipboardPayloadFromRange({ sheetName: "Src", cells: { A1: '="a<b>c"' }, styles: { A1: { color: "#2563eb" } } }, 1, 1, 0, 0);
  expect(trusted.htmlTable).toContain('data-et-clipboard="1"');
  expect(trusted.htmlTable).toContain("&quot;a&lt;b&gt;c&quot;");
  expect(parseHtmlClipboardToGrid(trusted.htmlTable)?.cells[0].rawTextOrFormula).toBe('="a<b>c"');

  const hugeTsv = Array.from({ length: 2105 }, (_, idx) => `R${idx}`).join("\n");
  expect(convertPlainClipboardTextToGrid(hugeTsv).rowCount).toBe(MAX_CLIPBOARD_PASTE_ROWS);
}

function verifyGridPasteReadOnlyAndMutateCallbacks(): void {
  const state = createInitialEtState();
  let beforeCalls = 0;
  let afterCalls = 0;
  const viewport = renderEtSpreadsheetCanvas(
    state,
    () => undefined,
    () => undefined,
    undefined,
    () => { beforeCalls += 1; },
    () => { afterCalls += 1; }
  );
  document.body.appendChild(viewport);
  const scrollWrap = viewport.querySelector<HTMLElement>(".et-grid-scroll")!;

  document.body.setAttribute("data-ds-editor-readonly", "true");
  scrollWrap.dispatchEvent({
    type: "paste",
    clipboardData: { getData: (mime: string) => (mime === "text/plain" ? "BlockedVal" : "") }
  } as unknown as ClipboardEvent);
  expect(afterCalls).toBe(0);

  document.body.removeAttribute("data-ds-editor-readonly");
  scrollWrap.dispatchEvent({
    type: "paste",
    clipboardData: { getData: (mime: string) => (mime === "text/plain" ? "8888" : "") }
  } as unknown as ClipboardEvent);
  expect(beforeCalls).toBe(1);
  expect(afterCalls).toBe(1);
  expect(state.sheets[state.activeSheetIndex].cells[state.selectedCoord]).toBe("8888");
}

function verifySlicerSyncAndNonA1Unfreeze(): void {
  const state = createInitialEtState();
  const activeSheet = state.sheets[state.activeSheetIndex];
  activeSheet.cells = { A1: "区域", B1: "销量", A2: "华东", B2: "100", A3: "华南", B3: "200" };
  ensureWorksheetRuntimeObjects(activeSheet).slicers.push({
    id: "sl_1",
    caption: "区域筛选",
    field: "区域",
    options: ["华东", "华南"],
    selectedValues: ["华东", "华南"],
    anchorCoord: "D2"
  });
  let mutateCount = 0;
  const viewport = renderEtSpreadsheetCanvas(state, () => undefined, () => undefined, undefined, undefined, () => { mutateCount += 1; });
  document.body.appendChild(viewport);
  const pills = viewport.querySelectorAll<HTMLButtonElement>(".et-slicer-card button");
  pills[1].click();
  expect(activeSheet.autoFilterHiddenByCol?.[0]).toEqual(["华南"]);
  expect(activeSheet.filterHiddenRows?.[3]).toBe(true);
  expect(mutateCount).toBe(1);

  state.selectedCoord = "B3";
  applyCommandToEtSpreadsheet(state, "FreezePanes");
  expect(activeSheet.freezeMode).toBe("both");
  state.selectedCoord = "A4";
  applyCommandToEtSpreadsheet(state, "FreezePanes");
  expect(activeSheet.freezeMode).toBe("none");
  expect(activeSheet.frozenRows).toBe(0);
  expect(activeSheet.frozenCols).toBe(0);
}

function setupRestrictedPageViewDom(): {
  article: HTMLElement;
  view: ReturnType<typeof createWriterTypoPageView>;
  counters: { mutated: number; hfChanged: number };
} {
  const rootApp = document.createElement("div");
  rootApp.id = "wo-app-root";
  const mainArea = document.createElement("div");
  mainArea.className = "wo-workspace-main";
  const article = document.createElement("article");
  article.id = "wo-writer-active-page";
  article.innerHTML = [
    `<div data-wo-shape="rect" style="width:120px;height:60px;">ShapeText</div>`,
    `<table><tr><td><input type="checkbox" id="plain-chk"/></td><td data-wo-form-field="1"><input type="checkbox" id="form-chk"/></td></tr></table>`,
    `<p><img src="data:image/png;base64,iVBORw0KGgo=" style="width:100px;height:80px;"/></p>`
  ].join("");
  mainArea.appendChild(article);
  rootApp.appendChild(mainArea);
  document.body.appendChild(rootApp);
  const counters = { mutated: 0, hfChanged: 0 };
  const view = createWriterTypoPageView(article, createTestTypoHost(() => { counters.mutated += 1; }, () => { counters.hfChanged += 1; }));
  mainArea.appendChild(view.element);
  view.start();
  view.flushLayoutNow();
  return { article, view, counters };
}

async function verifyWriterPageViewRoleGuards(): Promise<void> {
  const { article, view, counters } = setupRestrictedPageViewDom();
  await Promise.resolve();
  const guard = new EditorPolicyGuard(buildBasePermissions({ fillForms: true }), false, () => undefined);
  guard.mount();

  view.editHeaderFooter("header");
  expect(view.element.querySelector(".wo-typo-hf-field")).toBeNull();
  expect(counters.hfChanged).toBe(0);

  const pageZero = view.element.querySelector<HTMLElement>(".wo-typo-page");
  pageZero?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, detail: 2, clientX: 40, clientY: 5 }));
  expect(view.element.querySelector(".wo-typo-hf-field")).toBeNull();

  const cloneShape = view.element.querySelector<HTMLElement>("[data-wo-shape]");
  cloneShape?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, detail: 2 }));
  expect(document.querySelector(".wo-modal-dialog")).toBeNull();

  const cloneChks = view.element.querySelectorAll<HTMLInputElement>("input[type='checkbox']");
  cloneChks[0].click();
  expect((article.querySelector("#plain-chk") as HTMLInputElement).checked).toBe(false);
  expect(counters.mutated).toBe(0);

  cloneChks[1].click();
  expect((article.querySelector("#form-chk") as HTMLInputElement).checked).toBe(true);
  expect(counters.mutated).toBe(1);

  const srcImg = article.querySelector("img") as HTMLElement;
  view.jumpToSourceNode(srcImg);
  const gripEl = view.element.querySelector<HTMLElement>(".wo-typo-objgrip");
  gripEl?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, clientX: 10, clientY: 10 }));
  window.dispatchEvent(new MouseEvent("mousemove", { clientX: 90, clientY: 90 }));
  window.dispatchEvent(new MouseEvent("mouseup"));
  expect(srcImg.style.width).toBe("100px");

  guard.dispose();
  view.destroy();
}

function verifyHtmlSanitizerDataImageBudgetAndAttrs(): void {
  const overSingle = `data:image/png;base64,${"A".repeat(MAX_INLINE_DATA_IMAGE_CHARS + 32)}`;
  const resSingle = sanitizeUntrustedRichHtml(`<p>保留文字<img src="${overSingle}" alt="huge"/></p>`);
  expect(resSingle).toBe("<p>保留文字</p>");
  expect(resSingle).not.toContain("<img");

  const chunkLen = Math.floor(MAX_TOTAL_INLINE_DATA_IMAGE_CHARS * 0.42);
  const validChunk = `data:image/png;base64,${"B".repeat(chunkLen)}`;
  const resBudget = sanitizeUntrustedRichHtml(`<div><img src="${validChunk}" id="i1"/><img src="${validChunk}" id="i2"/><img src="${validChunk}" id="i3"/></div>`);
  expect(resBudget).toContain('id="i1"');
  expect(resBudget).toContain('id="i2"');
  expect(resBudget).not.toContain('id="i3"');

  const obfuscatedAttrs = [
    `<video poster="java%73cript%3aalert(1)"></video>`,
    `<blockquote cite="&#x09;vbscript%3Amsgbox(1)">引用</blockquote>`,
    `<table background="data%3atext/html,<script>1</script>"><tr><td>单元格</td></tr></table>`,
    `<img longdesc="javascript:void(0)" src="javascript:alert(2)"/>`,
    `<button formaction="%6a%61%76%61script:alert(3)">按钮</button>`
  ].join("");
  const cleanedAttrs = sanitizeUntrustedRichHtml(obfuscatedAttrs);
  expect(cleanedAttrs).not.toContain("poster=");
  expect(cleanedAttrs).not.toContain("cite=");
  expect(cleanedAttrs).not.toContain("background=");
  expect(cleanedAttrs).not.toContain("formaction=");
  expect(cleanedAttrs).not.toContain("<img");
}

function verifyTocTwoPhaseLayoutAndOptionsPersistence(): void {
  const pageEl = document.createElement("article");
  pageEl.innerHTML = `<h1 id="h-one">第一章</h1><h2 id="h-two">1.1 小节</h2><h3>1.1.1 忽略</h3>`;
  document.body.appendChild(pageEl);

  let layoutDone = false;
  registerTocSyncRelayoutTrigger(() => { layoutDone = true; });
  registerTocRealPageNumberResolver((node) => (layoutDone && node.id === "h-two" ? 3 : layoutDone ? 2 : 1));

  const customOpts: TocGenerationOptions = {
    presetId: "modern",
    showPageNumbers: true,
    rightAlignPageNumbers: true,
    tabLeader: "-",
    maxLevel: 2,
    shouldPageBreakAfter: true,
    tagLevelOverrides: { h1: 1, h2: 1, h3: 0, h4: 0, h5: 0, h6: 0 }
  };
  insertOrReplaceTocWithRealLayout(pageEl, customOpts, (html) => pageEl.insertAdjacentHTML("afterbegin", html));
  const tocEl = pageEl.querySelector<HTMLElement>("[data-wo-toc='1']")!;
  const pageSpans = Array.from(tocEl.querySelectorAll("[data-toc-page='1']")).map((el) => el.textContent);
  expect(pageSpans).toEqual(["2", "3"]);

  pageEl.insertAdjacentHTML("beforeend", `<h1 id="h-three">第二章</h1>`);
  openUpdateTocChoiceDialog(pageEl, () => undefined);
  const dlgBtns = document.querySelectorAll<HTMLButtonElement>("#wo-update-toc-dialog button");
  dlgBtns[dlgBtns.length - 1]?.click();
  refreshAllFieldsInPage(pageEl, 4);

  const refreshedToc = pageEl.querySelector<HTMLElement>("[data-wo-toc='1']")!;
  const restored = readTocOptionsFromElement(refreshedToc);
  expect([restored.presetId, restored.tabLeader, restored.maxLevel, restored.tagLevelOverrides.h2]).toEqual(["modern", "-", 2, 1]);
  expect(refreshedToc.textContent).toContain("第二章");
  expect(refreshedToc.textContent).not.toContain("1.1.1 忽略");
}

async function verifyMultiPageTableBookmarkJumpAndHashIsolation(): Promise<void> {
  setWriterViewMode("web");
  const rowsMarkup = Array.from({ length: 40 }, (_, idx) =>
    idx === 38
      ? `<tr><td style="height:48px;">Row ${idx}<span data-wo-bookmark="bm_deep_row"></span></td></tr>`
      : `<tr><td style="height:48px;">Row ${idx}</td></tr>`
  ).join("");
  const docHtml = [
    `<p><a id="jump-link" href="#bm_deep_row">跳至深层书签</a></p>`,
    `<div data-wo-page-break="page" contenteditable="false"></div>`,
    `<table>${rowsMarkup}</table>`
  ].join("");
  const canvas = renderWoWriterCanvas(docHtml, () => undefined);
  document.body.appendChild(canvas);
  const pageEl = document.getElementById("wo-writer-active-page")!;
  const foundBm = findBookmarkOrAnchorTarget(pageEl, "bm_deep_row")!;
  expect(foundBm).not.toBeNull();

  const scrolledTargets: TestDomNode[] = [];
  const origScroll = TestDomNode.prototype.scrollIntoView;
  TestDomNode.prototype.scrollIntoView = function recordScroll(this: TestDomNode): void {
    scrolledTargets.push(this);
  };

  window.location.hash = "";
  pageEl.querySelector<HTMLAnchorElement>("#jump-link")!.click();
  expect(window.location.hash).toBe("");
  expect(scrolledTargets.length).toBeGreaterThanOrEqual(1);

  scrolledTargets.length = 0;
  const pageView = createWriterTypoPageView(pageEl, createTestTypoHost(() => undefined));
  document.body.appendChild(pageView.element);
  pageView.start();
  await Promise.resolve();
  pageView.flushLayoutNow();
  expect(pageView.getPageCount()).toBeGreaterThanOrEqual(2);
  expect(pageView.jumpToSourceNode(foundBm)).toBe(true);
  const jumpedPage = scrolledTargets[0]?.closest(".wo-typo-page");
  expect(Number(jumpedPage?.dataset.pageIndex ?? "0")).toBeGreaterThan(0);

  TestDomNode.prototype.scrollIntoView = origScroll;
  pageView.destroy();
}

describe("Round 13: ET 公式重写/剪贴板熔断/筛选冻结 与 Writer 分页只读/大图预算/目录书签回归", () => {
  it("R13-18: formatFormulaSheetNameForRef 单引号与特殊字符规范化", () => {
    expect(formatFormulaSheetNameForRef("Sheet1")).toBe("Sheet1");
    expect(formatFormulaSheetNameForRef("销售汇总_2026")).toBe("销售汇总_2026");
    expect(formatFormulaSheetNameForRef("Bob's")).toBe("'Bob''s'");
    expect(formatFormulaSheetNameForRef("2026-Q1")).toBe("'2026-Q1'");
    expect(formatFormulaSheetNameForRef("Dept (A+B)")).toBe("'Dept (A+B)'");
  });

  it("R13-18: 重命名工作表词法边界重写、三维区间与 definedNames 同步", () => {
    verifyRenameLexicalBoundariesAndDefinedNames();
  });

  it("R13-18: 删除工作表将跨表引用与命名区域固化为 #REF! 防复活", () => {
    verifyDeleteSheetInvalidatesToRefError();
  });

  it("R13-19: 剪贴板超大跨度熔断、防外部公式注入与属性安全转义", () => {
    verifyClipboardSpanCapAndExternalFormulaBlock();
  });

  it("R13-19: 网格粘贴在只读态拦截且正常态触发保存与协同回调", () => {
    verifyGridPasteReadOnlyAndMutateCallbacks();
  });

  it("R13-20: 无过滤自动筛选保留手动隐藏行、切片器同步与非 A1 取消冻结", () => {
    const targetSheet: EtWorksheetData = { sheetName: "Imp", cells: { A1: "K", A2: "V" }, styles: {}, isAutoFilterEnabled: true };
    classifyImportedHiddenRows({ 2: true }, targetSheet);
    expect(targetSheet.hiddenRows).toEqual({ 2: true });
    expect(targetSheet.filterHiddenRows).toBeUndefined();
    verifySlicerSyncAndNonA1Unfreeze();
  });

  it("R13-21: Writer 分页视图在受限角色下封堵页眉页脚、弹窗、缩放与普通复选框", async () => {
    await verifyWriterPageViewRoleGuards();
  });

  it("R13-22: HtmlSanitizer 内联大图单张与总预算拦截、URL 扩展属性与空壳 img 清理", () => {
    verifyHtmlSanitizerDataImageBudgetAndAttrs();
  });

  it("R13-23: 目录插入先重排再回填真实页码且更新保留自定义选项", () => {
    verifyTocTwoPhaseLayoutAndOptionsPersistence();
  });

  it("R13-23: 跨页表格内书签精准定位真实页面且 Web 版式点击 #anchor 不污染 hash", async () => {
    await verifyMultiPageTableBookmarkJumpAndHashIsolation();
  });
});
