import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openEditorPluginSandboxModal } from "../../docspace/editorDialogsAndForms";
import {
  EditorPolicyGuard,
  TamperProofWatermarkGuard,
  getActiveEditorWatermarkText
} from "../../docspace/editorWatermarkAndGuards";
import { sanitizePreviewHtml } from "../../docspace/inspectorMetaHistory";
import type { MountedPluginDto } from "../../docspace/pluginsAndStoragesMount";
import {
  exportEtStateToVectorPdfBytes,
  openEtPrintPreviewModal,
  openEtPrintTitlesDialog,
  stampPdf14BytesWithDiagonalWatermark
} from "../EtPrintAndVectorPdfEngine";
import { createInitialEtState } from "../EtSpreadsheetCanvas";
import { sanitizeUntrustedRichHtml } from "../HtmlSanitizer";
import {
  applyPdfMeasureCommand,
  applyPdfPageRichDomStyles,
  resetPdfMeasureAndOverlayState,
  sanitizePdfHyperlinkUrl
} from "../PdfContextMeasureAndOverlays";
import { exportAnnotatedPdfBytes, restorePdfTabSnapshot, setPdfWatermarkText } from "../PdfReaderCanvas";
import {
  applyCommandToWriterPage,
  renderWoWriterCanvas,
  setWriterViewMode,
  unmountActiveWriterCanvas
} from "../WoWriterCanvas";
import { applyMailMergeCommand } from "../WriterMailMergeEngine";
import { sanitizePastedHtml } from "../WriterTypoPageView";
import {
  closeWriterTypoPrintPreview,
  exportWriterPageToVectorPdfBytes,
  openWriterTypoPrintPreview,
  type WriterTypoPreviewInput
} from "../WriterTypoPrintPreview";
import { createInitialWppSlides, exportWppSlidesToVectorPdfBytes } from "../WppPresentationCanvas";

function camelToDataAttr(camelKey: string): string {
  return `data-${camelKey.replace(/[A-Z]/g, (upperChar) => `-${upperChar.toLowerCase()}`)}`;
}

function dataAttrToCamel(attrKey: string): string {
  return attrKey.slice(5).replace(/-([a-z])/g, (_fullMatch, lowerChar: string) => lowerChar.toUpperCase());
}

function createStyleProxy(store: Map<string, string>): Record<string, unknown> {
  return new Proxy(store, {
    get(target, prop: string) {
      if (prop === "setProperty") return (nameKey: string, valStr: string) => target.set(nameKey, valStr);
      if (prop === "getPropertyValue") return (nameKey: string) => target.get(nameKey) ?? "";
      if (prop === "removeProperty") return (nameKey: string) => target.delete(nameKey);
      if (prop === "cssText") {
        return Array.from(target.entries()).map(([nameKey, valStr]) => `${nameKey}:${valStr}`).join(";");
      }
      const kebab = prop.replace(/[A-Z]/g, (upperChar) => `-${upperChar.toLowerCase()}`);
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
      const kebab = prop.replace(/[A-Z]/g, (upperChar) => `-${upperChar.toLowerCase()}`);
      target.set(kebab, String(valStr));
      return true;
    }
  }) as unknown as Record<string, unknown>;
}

function matchesSingleSelectorToken(nodeItem: MockDomElement, rawToken: string): boolean {
  const clean = rawToken.replace(/^:scope\s*>\s*/, "").trim();
  if (!clean) return false;
  if (clean === "*") return nodeItem.nodeType === 1;
  if (clean.startsWith("#")) return nodeItem.id === clean.slice(1);
  if (clean.startsWith(".")) return nodeItem.className.split(/\s+/).includes(clean.slice(1));
  const attrHit = clean.match(/^([a-zA-Z0-9_-]*)\[([a-zA-Z0-9_:-]+)(?:=['"]?([^'"\]]*)['"]?)?\]$/);
  if (attrHit) {
    const [, tagPrefix, attrName, expectedVal] = attrHit;
    if (tagPrefix && nodeItem.tagName.toLowerCase() !== tagPrefix.toLowerCase()) return false;
    const actualVal = nodeItem.getAttribute(attrName);
    if (actualVal === null) return false;
    return expectedVal === undefined ? true : actualVal === expectedVal;
  }
  const clsHit = clean.match(/^([a-zA-Z0-9_-]+)\.([a-zA-Z0-9_-]+)$/);
  if (clsHit) {
    return nodeItem.tagName.toLowerCase() === clsHit[1].toLowerCase() && nodeItem.className.split(/\s+/).includes(clsHit[2]);
  }
  return nodeItem.tagName.toLowerCase() === clean.toLowerCase();
}

function matchesDescendantChain(nodeItem: MockDomElement, groupSelector: string): boolean {
  const parts = groupSelector.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return false;
  if (!matchesSingleSelectorToken(nodeItem, parts[parts.length - 1])) return false;
  let ancestor: MockDomElement | null = nodeItem.parentElement;
  for (let idx = parts.length - 2; idx >= 0; idx -= 1) {
    while (ancestor && !matchesSingleSelectorToken(ancestor, parts[idx])) {
      ancestor = ancestor.parentElement;
    }
    if (!ancestor) return false;
    ancestor = ancestor.parentElement;
  }
  return true;
}

function escapeHtmlText(rawText: string): string {
  return rawText.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

class MockDomElement {
  public tagName: string;
  public nodeType = 1;
  public id = "";
  public className = "";
  public value = "";
  public type = "";
  public name = "";
  public src = "";
  public target = "";
  public rel = "";
  public referrerPolicy = "";
  public contentEditable = "true";
  public checked = false;
  public selected = false;
  public contentWindow: unknown = null;
  public parentElement: MockDomElement | null = null;
  public parentNode: MockDomElement | null = null;
  public children: MockDomElement[] = [];
  public childNodes: MockDomElement[] = [];
  public dataset: Record<string, string | undefined>;
  private readonly styleProxy: Record<string, unknown>;
  private readonly attrsMap = new Map<string, string>();
  private readonly styleStore = new Map<string, string>();
  private readonly listenerMap = new Map<string, Array<(ev: unknown) => void>>();
  private storedText = "";
  private storedHtml = "";
  private hasRawHtmlOverride = false;

  public constructor(tagName = "div", nodeType = 1) {
    this.tagName = tagName.toUpperCase();
    this.nodeType = nodeType;
    this.styleProxy = createStyleProxy(this.styleStore);
    const ownerRef = this;
    this.dataset = new Proxy({} as Record<string, string | undefined>, {
      get(_target, propKey: string) {
        return ownerRef.attrsMap.get(camelToDataAttr(propKey));
      },
      set(_target, propKey: string, propVal: string | undefined) {
        const attrKey = camelToDataAttr(propKey);
        if (propVal === undefined) ownerRef.attrsMap.delete(attrKey);
        else ownerRef.attrsMap.set(attrKey, String(propVal));
        return true;
      },
      deleteProperty(_target, propKey: string) {
        ownerRef.attrsMap.delete(camelToDataAttr(propKey));
        return true;
      }
    });
  }

  public get firstChild(): MockDomElement | null { return this.childNodes[0] ?? null; }
  public get firstElementChild(): MockDomElement | null { return this.children[0] ?? null; }
  public get style(): Record<string, unknown> { return this.styleProxy; }
  public set style(valInput: unknown) {
    if (typeof valInput === "string") {
      this.attrsMap.set("style", valInput);
      (this.styleProxy as { cssText: string }).cssText = valInput;
    }
  }

  public get attributes(): Array<{ name: string; value: string }> {
    return Array.from(this.attrsMap.entries()).map(([attrKey, attrVal]) => ({ name: attrKey, value: attrVal }));
  }

  public get textContent(): string {
    if (this.nodeType === 3) return this.storedText;
    if (this.childNodes.length > 0) return this.childNodes.map((childNode) => childNode.textContent).join("");
    return this.storedText;
  }

  public set textContent(nextText: string) {
    this.storedText = String(nextText ?? "");
    this.hasRawHtmlOverride = false;
    this.children = [];
    this.childNodes = [];
  }

  public get innerHTML(): string {
    if (this.childNodes.length > 0) {
      return this.childNodes.map((childNode) => childNode.outerHTML).join("");
    }
    if (this.hasRawHtmlOverride) return this.storedHtml;
    return escapeHtmlText(this.storedText);
  }

  public set innerHTML(rawHtml: string) {
    this.storedHtml = rawHtml;
    this.hasRawHtmlOverride = true;
    this.storedText = rawHtml.replace(/<[^>]*>/g, "");
    this.children = [];
    this.childNodes = [];
    if (!rawHtml) return;
    if (!rawHtml.includes("<")) {
      const txtChild = new MockDomElement("#text", 3);
      txtChild.textContent = rawHtml;
      this.appendChild(txtChild);
      return;
    }
    parseSimpleChildElements(this, rawHtml);
  }

  public get outerHTML(): string {
    if (this.nodeType === 3) return escapeHtmlText(this.storedText);
    const lowerTag = this.tagName.toLowerCase();
    const attrPairs = Array.from(this.attrsMap.entries())
      .map(([attrKey, attrVal]) => ` ${attrKey}="${attrVal.replace(/"/g, "&quot;")}"`)
      .join("");
    return `<${lowerTag}${attrPairs}>${this.innerHTML}</${lowerTag}>`;
  }

  public get classList(): {
    add: (cls: string) => void;
    remove: (cls: string) => void;
    contains: (cls: string) => boolean;
    toggle: (cls: string, force?: boolean) => boolean;
  } {
    return createElementClassList(this);
  }

  public setAttribute(attrKey: string, attrVal: string): void {
    const strVal = String(attrVal);
    if (attrKey === "id") this.id = strVal;
    else if (attrKey === "class") this.className = strVal;
    else if (attrKey === "style") (this.styleProxy as { cssText: string }).cssText = strVal;
    this.attrsMap.set(attrKey, strVal);
  }

  public getAttribute(attrKey: string): string | null {
    if (attrKey === "id") return this.id || this.attrsMap.get("id") || null;
    if (attrKey === "class") return this.className || this.attrsMap.get("class") || null;
    if (attrKey === "style") {
      return this.attrsMap.get("style") || (this.styleProxy as { cssText: string }).cssText || null;
    }
    return this.attrsMap.get(attrKey) ?? null;
  }

  public hasAttribute(attrKey: string): boolean { return this.getAttribute(attrKey) !== null; }

  public removeAttribute(attrKey: string): void {
    if (attrKey === "id") this.id = "";
    if (attrKey === "class") this.className = "";
    this.attrsMap.delete(attrKey);
    if (attrKey.startsWith("data-")) delete this.dataset[dataAttrToCamel(attrKey)];
  }

  public appendChild(childNode: MockDomElement): MockDomElement {
    this.hasRawHtmlOverride = false;
    if (childNode.tagName === "FRAGMENT") {
      for (const grandChild of [...childNode.childNodes]) {
        this.appendChild(grandChild);
      }
      childNode.children = [];
      childNode.childNodes = [];
      return childNode;
    }
    if (childNode.parentElement) {
      childNode.remove();
    }
    childNode.parentElement = this;
    childNode.parentNode = this;
    this.childNodes.push(childNode);
    if (childNode.nodeType === 1) this.children.push(childNode);
    return childNode;
  }

  public insertBefore(newNode: MockDomElement, refNode: MockDomElement | null): MockDomElement {
    if (!refNode) return this.appendChild(newNode);
    if (newNode.parentElement) newNode.remove();
    newNode.parentElement = this;
    newNode.parentNode = this;
    const nodeIdx = this.childNodes.indexOf(refNode);
    if (nodeIdx >= 0) this.childNodes.splice(nodeIdx, 0, newNode);
    else this.childNodes.push(newNode);
    if (newNode.nodeType === 1) {
      const elemIdx = this.children.indexOf(refNode);
      if (elemIdx >= 0) this.children.splice(elemIdx, 0, newNode);
      else this.children.push(newNode);
    }
    return newNode;
  }

  public append(...items: Array<MockDomElement | string>): void {
    for (const entry of items) {
      if (typeof entry === "string") {
        const textNode = new MockDomElement("#text", 3);
        textNode.textContent = entry;
        this.appendChild(textNode);
      } else {
        this.appendChild(entry);
      }
    }
  }

  public replaceChildren(...items: Array<MockDomElement | string>): void {
    this.children = [];
    this.childNodes = [];
    this.storedText = "";
    this.hasRawHtmlOverride = false;
    this.append(...items);
  }

  public remove(): void {
    if (!this.parentElement) return;
    this.parentElement.children = this.parentElement.children.filter((item) => item !== this);
    this.parentElement.childNodes = this.parentElement.childNodes.filter((item) => item !== this);
    this.parentElement = null;
    this.parentNode = null;
  }

  public replaceWith(replacement: MockDomElement): void {
    if (!this.parentElement) return;
    this.parentElement.insertBefore(replacement, this);
    this.remove();
  }

  public contains(otherNode: MockDomElement | null): boolean {
    let cursor: MockDomElement | null = otherNode;
    while (cursor) {
      if (cursor === this) return true;
      cursor = cursor.parentElement;
    }
    return false;
  }

  public matches(selector: string): boolean {
    return selector.split(",").some((groupStr) => matchesDescendantChain(this, groupStr));
  }

  public closest(selector: string): MockDomElement | null {
    let cursor: MockDomElement | null = this;
    while (cursor) {
      if (cursor.matches(selector)) return cursor;
      cursor = cursor.parentElement;
    }
    return null;
  }

  public querySelectorAll<T = MockDomElement>(selector: string): T[] {
    const groups = selector.split(",").map((part) => part.trim()).filter(Boolean);
    const matches: T[] = [];
    const traverse = (current: MockDomElement): void => {
      if (groups.some((grp) => matchesDescendantChain(current, grp))) {
        matches.push(current as unknown as T);
      }
      for (const childItem of current.children) traverse(childItem);
    };
    for (const childItem of this.children) traverse(childItem);
    return matches;
  }

  public querySelector<T = MockDomElement>(selector: string): T | null {
    return this.querySelectorAll<T>(selector)[0] ?? null;
  }

  public addEventListener(eventType: string, handler: (ev: unknown) => void): void {
    const handlers = this.listenerMap.get(eventType) ?? [];
    handlers.push(handler);
    this.listenerMap.set(eventType, handlers);
  }

  public removeEventListener(eventType: string, handler: (ev: unknown) => void): void {
    const handlers = this.listenerMap.get(eventType);
    if (!handlers) return;
    this.listenerMap.set(eventType, handlers.filter((item) => item !== handler));
  }

  public dispatchEvent(eventObj: { type?: string; target?: unknown }): boolean {
    if (!eventObj.target) eventObj.target = this;
    for (const handler of [...(this.listenerMap.get(eventObj.type ?? "") ?? [])]) {
      handler(eventObj);
    }
    return true;
  }

  public click(): void {
    this.dispatchEvent(createCancelableEvent("click"));
  }

  public focus(): void {}

  public getContext(): Record<string, unknown> {
    return {
      font: "",
      fillStyle: "",
      strokeStyle: "",
      measureText: (sample: string) => ({
        width: Math.max(1, sample.length) * 50,
        fontBoundingBoxAscent: 78,
        fontBoundingBoxDescent: 22,
        actualBoundingBoxAscent: 75,
        actualBoundingBoxDescent: 20
      }),
      fillRect: () => undefined,
      strokeRect: () => undefined,
      fillText: () => undefined,
      beginPath: () => undefined,
      moveTo: () => undefined,
      lineTo: () => undefined,
      stroke: () => undefined,
      save: () => undefined,
      restore: () => undefined,
      translate: () => undefined,
      rotate: () => undefined,
      scale: () => undefined
    };
  }

  public getBoundingClientRect(): { left: number; top: number; width: number; height: number; right: number; bottom: number } {
    return { left: 0, top: 0, width: 200, height: 80, right: 200, bottom: 80 };
  }
}

function createElementClassList(owner: MockDomElement): {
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
      owner.className = owner.className.split(/\s+/).filter((tok) => tok && tok !== cls).join(" ");
    },
    contains: (cls: string) => owner.className.split(/\s+/).includes(cls),
    toggle: (cls: string, force?: boolean) => {
      const hasCls = owner.className.split(/\s+/).includes(cls);
      const shouldHave = force !== undefined ? force : !hasCls;
      if (shouldHave && !hasCls) owner.className = `${owner.className} ${cls}`.trim();
      if (!shouldHave && hasCls) owner.className = owner.className.split(/\s+/).filter((tok) => tok && tok !== cls).join(" ");
      return shouldHave;
    }
  };
}

function parseSimpleChildElements(parentEl: MockDomElement, rawHtml: string): void {
  const pairRegex = /<([a-zA-Z0-9-]+)((?:\s+[^>]*?)?)>([\s\S]*?)<\/\1>|<([a-zA-Z0-9-]+)((?:\s+[^>]*?)?)\/?>/g;
  let matchHit = pairRegex.exec(rawHtml);
  while (matchHit !== null) {
    const tagName = matchHit[1] ?? matchHit[4];
    const attrText = matchHit[2] ?? matchHit[5] ?? "";
    const innerBody = matchHit[3];
    const childEl = new MockDomElement(tagName);
    const attrPattern = /([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
    let attrHit = attrPattern.exec(attrText);
    while (attrHit !== null) {
      childEl.setAttribute(attrHit[1], attrHit[2] ?? attrHit[3] ?? attrHit[4] ?? "");
      attrHit = attrPattern.exec(attrText);
    }
    if (innerBody !== undefined) {
      if (innerBody.includes("<")) {
        childEl.innerHTML = innerBody;
      } else if (innerBody.length > 0) {
        const textNode = new MockDomElement("#text", 3);
        textNode.textContent = innerBody;
        childEl.appendChild(textNode);
      }
    }
    parentEl.children.push(childEl);
    parentEl.childNodes.push(childEl);
    childEl.parentElement = parentEl;
    childEl.parentNode = parentEl;
    matchHit = pairRegex.exec(rawHtml);
  }
}

function createCancelableEvent(eventType: string, extraProps: Record<string, unknown> = {}): Record<string, unknown> {
  const evState = { prevented: false };
  return {
    type: eventType,
    bubbles: true,
    cancelable: true,
    get defaultPrevented(): boolean {
      return evState.prevented;
    },
    preventDefault: () => {
      evState.prevented = true;
    },
    stopPropagation: () => undefined,
    ...extraProps
  };
}

function findElementByIdRecursive(rootEl: MockDomElement, targetId: string): MockDomElement | null {
  if (rootEl.id === targetId) return rootEl;
  for (const childEl of rootEl.children) {
    const found = findElementByIdRecursive(childEl, targetId);
    if (found) return found;
  }
  return null;
}

function createMockTreeWalker(rootEl: MockDomElement, whatToShow: number): { nextNode: () => MockDomElement | null } {
  const queue: MockDomElement[] = [];
  const collect = (nodeItem: MockDomElement): void => {
    if (whatToShow === 4 && nodeItem.nodeType === 3) queue.push(nodeItem);
    else if (whatToShow === 1 && nodeItem.nodeType === 1 && nodeItem !== rootEl) queue.push(nodeItem);
    for (const childItem of nodeItem.childNodes) collect(childItem);
  };
  collect(rootEl);
  let cursorIdx = 0;
  return {
    nextNode: () => {
      const nextItem = queue[cursorIdx] ?? null;
      cursorIdx += 1;
      return nextItem;
    }
  };
}

function createMockRangeForHost(): {
  collapsed: boolean;
  targetHost: MockDomElement | null;
  selectNodeContents: (el: MockDomElement) => void;
  collapse: () => void;
  deleteContents: () => void;
  insertNode: (frag: MockDomElement) => void;
  setStartAfter: () => void;
  cloneRange: () => unknown;
} {
  const rangeObj = {
    collapsed: true,
    targetHost: null as MockDomElement | null,
    selectNodeContents: (el: MockDomElement) => { rangeObj.targetHost = el; },
    collapse: () => undefined,
    deleteContents: () => undefined,
    insertNode: (frag: MockDomElement) => {
      if (rangeObj.targetHost) rangeObj.targetHost.appendChild(frag);
    },
    setStartAfter: () => undefined,
    cloneRange: () => rangeObj
  };
  return rangeObj;
}

class MockGlobalNode {
  public static readonly ELEMENT_NODE = 1;
  public static readonly TEXT_NODE = 3;
}

class MockMutationObserver {
  public observe(): void {}
  public disconnect(): void {}
}

class MockFontFace {
  public readonly family: string;
  public constructor(familyName: string) {
    this.family = familyName;
  }
  public load(): Promise<this> {
    return Promise.resolve(this);
  }
}

class MockDomRect {
  public readonly x: number;
  public readonly y: number;
  public readonly width: number;
  public readonly height: number;
  public readonly left: number;
  public readonly top: number;
  public readonly right: number;
  public readonly bottom: number;
  public constructor(posX = 0, posY = 0, rectW = 0, rectH = 0) {
    this.x = posX;
    this.y = posY;
    this.width = rectW;
    this.height = rectH;
    this.left = posX;
    this.top = posY;
    this.right = posX + rectW;
    this.bottom = posY + rectH;
  }
}

function buildSafeComputedStyleMock(targetEl?: MockDomElement): Record<string, unknown> {
  const defaults: Record<string, unknown> = {
    getPropertyValue: (propKey: string) =>
      (targetEl?.style as { getPropertyValue?: (nameKey: string) => string })?.getPropertyValue?.(propKey) ?? "",
    fontSize: "14px",
    fontFamily: "Calibri",
    fontWeight: "400",
    fontStyle: "normal",
    textDecorationLine: "none",
    verticalAlign: "baseline",
    textAlign: "left",
    textAlignLast: "auto",
    direction: "ltr",
    lineHeight: "normal",
    whiteSpace: "normal"
  };
  return new Proxy(defaults, {
    get(store, propName: string) {
      if (propName in store) return store[propName];
      return "0px";
    }
  });
}

class MockCustomEvent {
  public type: string;
  public detail: unknown;
  public constructor(evType: string, init?: { detail?: unknown }) {
    this.type = evType;
    this.detail = init?.detail;
  }
}

function installLightweightBrowserHarness(): void {
  const headEl = new MockDomElement("head");
  const bodyEl = new MockDomElement("body");
  const htmlEl = new MockDomElement("html");
  htmlEl.append(headEl, bodyEl);
  const docListeners = new Map<string, Array<(ev: unknown) => void>>();
  const winListeners = new Map<string, Array<(ev: unknown) => void>>();

  const docMock = {
    head: headEl,
    body: bodyEl,
    documentElement: htmlEl,
    fonts: { add: () => undefined, check: () => true, ready: Promise.resolve() },
    createElement: (tag: string) => new MockDomElement(tag),
    createElementNS: (_ns: string, tag: string) => new MockDomElement(tag),
    createTextNode: (txt: string) => {
      const node = new MockDomElement("#text", 3);
      node.textContent = txt;
      return node;
    },
    createDocumentFragment: () => new MockDomElement("fragment"),
    createTreeWalker: createMockTreeWalker,
    createRange: createMockRangeForHost,
    getElementById: (idVal: string) => findElementByIdRecursive(htmlEl, idVal),
    querySelector: (sel: string) => htmlEl.querySelector(sel),
    querySelectorAll: (sel: string) => htmlEl.querySelectorAll(sel),
    addEventListener: (evType: string, fn: (ev: unknown) => void) => {
      docListeners.set(evType, [...(docListeners.get(evType) ?? []), fn]);
    },
    removeEventListener: (evType: string, fn: (ev: unknown) => void) => {
      docListeners.set(evType, (docListeners.get(evType) ?? []).filter((item) => item !== fn));
    }
  };

  const winMock = {
    document: docMock,
    innerWidth: 1280,
    innerHeight: 800,
    location: { origin: "https://workspace.office.example", href: "https://workspace.office.example/", search: "" },
    getComputedStyle: buildSafeComputedStyleMock,
    getSelection: () => ({ rangeCount: 0, removeAllRanges: () => undefined, addRange: () => undefined, toString: () => "" }),
    localStorage: { getItem: () => "web", setItem: () => undefined, removeItem: () => undefined },
    setTimeout: (cb: () => void) => { void cb; return 1; },
    clearTimeout: () => undefined,
    print: () => undefined,
    addEventListener: (evType: string, fn: (ev: unknown) => void) => {
      winListeners.set(evType, [...(winListeners.get(evType) ?? []), fn]);
    },
    removeEventListener: (evType: string, fn: (ev: unknown) => void) => {
      winListeners.set(evType, (winListeners.get(evType) ?? []).filter((item) => item !== fn));
    },
    dispatchEvent: (evObj: { type?: string }) => {
      for (const fn of [...(winListeners.get(evObj.type ?? "") ?? [])]) fn(evObj);
      return true;
    }
  };

  vi.stubGlobal("Node", MockGlobalNode);
  vi.stubGlobal("HTMLElement", MockDomElement);
  vi.stubGlobal("FontFace", MockFontFace);
  vi.stubGlobal("NodeFilter", { SHOW_ELEMENT: 1, SHOW_TEXT: 4, SHOW_COMMENT: 128 });
  vi.stubGlobal("MutationObserver", MockMutationObserver);
  vi.stubGlobal("DOMRect", MockDomRect);
  vi.stubGlobal("CustomEvent", MockCustomEvent);
  vi.stubGlobal("fetch", () => Promise.resolve({ ok: true, json: () => Promise.resolve({}) }));
  vi.stubGlobal("document", docMock);
  vi.stubGlobal("window", winMock);
}

beforeEach(() => {
  installLightweightBrowserHarness();
  setWriterViewMode("web");
});

afterEach(() => {
  closeWriterTypoPrintPreview();
  unmountActiveWriterCanvas();
  resetPdfMeasureAndOverlayState();
  setPdfWatermarkText("");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function buildSamplePluginDto(entryUrl = "https://plugin.office-vdr.example/editor-widget"): MountedPluginDto {
  return {
    id: "plugin-sec-r11",
    pluginKey: "office.sec.r11",
    name: "Security Helper",
    version: "1.2.0",
    description: "R11 Sandbox Isolation Test",
    entryUrl,
    mountPoint: "editor",
    isEnabled: true
  };
}

function dispatchMockPasteEvent(targetEl: HTMLElement, htmlText: string, plainText: string): boolean {
  const pasteEvent = createCancelableEvent("paste", {
    clipboardData: {
      getData: (mimeType: string): string => {
        if (mimeType === "text/html") return htmlText;
        if (mimeType === "text/plain") return plainText;
        return "";
      }
    }
  });
  targetEl.dispatchEvent(pasteEvent as unknown as Event);
  return Boolean(pasteEvent.defaultPrevented);
}

describe("R11-01: 编辑器插件沙箱严格 source 与 origin 校验", () => {
  it("拒绝伪造 source 或非法第三方 origin，并向已知源精确回传 targetOrigin", () => {
    const insertedPayloads: Array<{ text: string; html?: string }> = [];
    openEditorPluginSandboxModal(buildSamplePluginDto(), "file-101", "机密合同.docx", {
      getSelectionText: () => "核心条款文本",
      insertContent: (plainVal, htmlVal) => insertedPayloads.push({ text: plainVal, html: htmlVal })
    });
    const iframeEl = document.querySelector(".ds-modal iframe") as HTMLIFrameElement;
    expect(iframeEl).toBeTruthy();
    const postMessageSpy = vi.fn();
    Object.defineProperty(iframeEl, "contentWindow", {
      configurable: true,
      value: { postMessage: postMessageSpy }
    });

    window.dispatchEvent({
      type: "message",
      source: window,
      origin: "https://plugin.office-vdr.example",
      data: { type: "docspace:plugin:insertText", text: "伪造窗口注入" }
    } as unknown as Event);
    expect(insertedPayloads).toHaveLength(0);

    window.dispatchEvent({
      type: "message",
      source: iframeEl.contentWindow,
      origin: "https://evil-attacker.example",
      data: { type: "docspace:plugin:insertText", text: "跨域伪造注入" }
    } as unknown as Event);
    expect(insertedPayloads).toHaveLength(0);

    window.dispatchEvent({
      type: "message",
      source: iframeEl.contentWindow,
      origin: "https://plugin.office-vdr.example",
      data: { type: "docspace:plugin:getSelection" }
    } as unknown as Event);
    expect(postMessageSpy).toHaveBeenCalledTimes(1);
    expect(postMessageSpy.mock.calls[0]?.[1]).toBe("https://plugin.office-vdr.example");

    window.dispatchEvent({
      type: "message",
      source: iframeEl.contentWindow,
      origin: "null",
      data: { type: "docspace:plugin:insertText", text: "沙箱安全文本", html: "<svg onload=alert(1)></svg><b>加粗</b>" }
    } as unknown as Event);
    expect(insertedPayloads).toHaveLength(1);
    expect(insertedPayloads[0]?.html).toBe("<b>加粗</b>");
  });

  it("当 iframe 携带 allow-same-origin 时拒绝伪造的 'null' 源消息", () => {
    const insertedPayloads: string[] = [];
    openEditorPluginSandboxModal(buildSamplePluginDto(), "file-102", "测试.docx", {
      insertContent: (plainVal) => insertedPayloads.push(plainVal)
    });
    const iframeEl = document.querySelector(".ds-modal iframe") as HTMLIFrameElement;
    iframeEl.setAttribute("sandbox", "allow-scripts allow-same-origin");
    Object.defineProperty(iframeEl, "contentWindow", {
      configurable: true,
      value: { postMessage: vi.fn() }
    });

    window.dispatchEvent({
      type: "message",
      source: iframeEl.contentWindow,
      origin: "null",
      data: { type: "docspace:plugin:insertText", text: "不应放行" }
    } as unknown as Event);
    expect(insertedPayloads).toHaveLength(0);
  });
});

describe("R11-19: 严防 <svg>/<math>/<template>+<style> mXSS、伪协议与样式遮挡", () => {
  it("彻底剥离 svg/math/template/style 等命名空间混淆标签与危险事件属性", () => {
    const mxssPayload = [
      "<svg><style><img src=x onerror=alert(1)></style></svg>",
      "<math><mtext><table><mglyph><style><!--</style><img title=\"--><img src=1 onerror=alert(2)>\"></math>",
      "<template><script>window.__xss=1;</script><img src=x onerror=alert(3)></template>",
      "<iframe srcdoc=\"<script>alert(4)</script>\"></iframe>",
      "<p onclick=\"alert(5)\" id=\"ds-vdr-watermark-overlay\">安全正文<strong>重点</strong></p>"
    ].join("");

    const cleanedHtml = sanitizeUntrustedRichHtml(mxssPayload);
    const previewCleaned = sanitizePreviewHtml(mxssPayload);
    expect(cleanedHtml).toBe("<p>安全正文<strong>重点</strong></p>");
    expect(previewCleaned).toBe(cleanedHtml);
    expect(cleanedHtml).not.toMatch(/<(svg|math|template|style|script|iframe|img)/i);
    expect(cleanedHtml).not.toContain("onerror");
    expect(cleanedHtml).not.toContain("ds-vdr-watermark-overlay");
  });

  it("剥离控制字符绕过伪协议与危险 CSS 声明，放行白名单安全协议与普通排版样式", () => {
    const protocolAndStylePayload = [
      `<a href="java&#x09;script:alert(1)" xlink:href="javascript:alert(2)">恶意链接A</a>`,
      `<a href="\u0001\t vbscript:msgbox(1)">恶意链接B</a>`,
      `<img src="data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==">`,
      `<img src="data:image/svg+xml;base64,PHN2Zy8+">`,
      `<img src="data:image/png;base64,iVBORw0KGgo=" alt="ok">`,
      `<a href="https://example.com/doc" style="position: fixed; z-index: 99999; background: url(javascript:1); width: expression(alert(1)); -moz-binding: url(x); color: #334155;">合法链接</a>`,
      `<a href="#anchor-1">锚点</a>`
    ].join("");

    const resultHtml = sanitizeUntrustedRichHtml(protocolAndStylePayload);
    expect(resultHtml).not.toContain("javascript:");
    expect(resultHtml).not.toContain("vbscript:");
    expect(resultHtml).not.toContain("xlink:href");
    expect(resultHtml).not.toContain("data:text/html");
    expect(resultHtml).not.toContain("data:image/svg+xml");
    expect(resultHtml).not.toContain("position: fixed");
    expect(resultHtml).not.toContain("expression(");
    expect(resultHtml).not.toContain("-moz-binding");
    expect(resultHtml).toContain(`src="data:image/png;base64,iVBORw0KGgo="`);
    expect(resultHtml).toContain(`href="https://example.com/doc"`);
    expect(resultHtml).toContain(`style="color: #334155"`);
    expect(resultHtml).toContain(`href="#anchor-1"`);
  });
});

describe("R11-20: Writer 富文本粘贴拦截、修订降级与分页粘贴净化", () => {
  it("Web 版式粘贴外部富文本时拦截原始剪贴板并净化危险标签与伪协议", () => {
    const canvasNode = renderWoWriterCanvas("<p>初始段落</p>", () => undefined);
    document.body.appendChild(canvasNode);
    const activePage = document.getElementById("wo-writer-active-page") as HTMLElement;
    expect(activePage).toBeTruthy();

    const wasPrevented = dispatchMockPasteEvent(
      activePage,
      `<svg onload="alert(1)"><style>body{opacity:0}</style></svg><span onclick="evil()">粘贴<em>安全富文本</em></span><a href="java&#x0a;script:alert(1)">点我</a>`,
      "粘贴安全富文本点我"
    );
    expect(wasPrevented).toBe(true);
    expect(activePage.innerHTML).toContain("<em>安全富文本</em>");
    expect(activePage.innerHTML).not.toMatch(/<(svg|style|script)/i);
    expect(activePage.innerHTML).not.toContain("onclick");
    expect(activePage.innerHTML).not.toContain("javascript:");
  });

  it("开启修订追踪模式时粘贴外部 HTML 自动降级为受控纯文本修订，分页粘贴同步剥离表单与 mXSS", () => {
    const canvasNode = renderWoWriterCanvas("<p>审阅基线</p>", () => undefined);
    document.body.appendChild(canvasNode);
    const activePage = document.getElementById("wo-writer-active-page") as HTMLElement;
    applyCommandToWriterPage("TrackChanges");

    const wasPrevented = dispatchMockPasteEvent(
      activePage,
      `<img src="x" onerror="alert(1)"><b>外部带格式粘贴</b>`,
      "外部纯文本修订内容"
    );
    expect(wasPrevented).toBe(true);
    expect(activePage.innerHTML).not.toContain("<img");
    expect(activePage.innerHTML).not.toContain("onerror");
    expect(activePage.textContent).toContain("外部纯文本修订内容");

    const typoCleaned = sanitizePastedHtml(`<math><style>x</style></math><input value="1"><p style="position:fixed;color:red">段落</p>`);
    expect(typoCleaned).toBe(`<p style="color:red">段落</p>`);
  });
});

describe("R11-21: PDF 超链接批注防 DOM XSS 与测量面板 CSS 变量适配", () => {
  it("废除 innerHTML 拼接，拒绝 javascript: 伪协议并将批注文本作为纯文本渲染", () => {
    expect(sanitizePdfHyperlinkUrl("javascript:alert(1)")).toBeNull();
    expect(sanitizePdfHyperlinkUrl("  java\tscript:alert(1)")).toBeNull();
    expect(sanitizePdfHyperlinkUrl("https://example.com/sec")).toBe("https://example.com/sec");
    expect(sanitizePdfHyperlinkUrl("mailto:sec@office.cn")).toBe("mailto:sec@office.cn");

    const pageArticle = document.createElement("article");
    const bodyWrap = document.createElement("div");
    bodyWrap.className = "wo-pdf-page-body";
    pageArticle.appendChild(bodyWrap);

    applyPdfPageRichDomStyles(pageArticle, bodyWrap, {
      pageTitle: "Page 1",
      bodyHtml: "<p>Test</p>",
      plainParagraphs: ["Test"],
      tableRows: [],
      strokes: [
        {
          tool: "freetext",
          colorHex: "#2563eb",
          points: [[10, 10]],
          subVariant: "hyperlink",
          linkUrl: "javascript:alert(document.cookie)",
          freeText: `<img src=x onerror="alert(1)">点击查看附件`
        } as unknown as Parameters<typeof applyPdfPageRichDomStyles>[2]["strokes"][number]
      ]
    });

    const linkPara = bodyWrap.querySelector('[data-pdf-hyperlink="1"]') as HTMLElement;
    expect(linkPara).toBeTruthy();
    expect(linkPara.querySelector("img")).toBeNull();
    const anchorEl = linkPara.querySelector("a") as HTMLAnchorElement;
    expect(anchorEl.hasAttribute("href")).toBe(false);
    expect(bodyWrap.innerHTML).not.toContain("javascript:");
    expect(anchorEl.textContent).toContain(`<img src=x onerror="alert(1)">点击查看附件`);

    applyPdfMeasureCommand("measure_distance", undefined, () => undefined);
    const measurePanel = document.getElementById("wo-pdf-measure-panel") as HTMLElement;
    expect(measurePanel).toBeTruthy();
    expect(measurePanel.getAttribute("style") ?? "").toContain("var(--ribbon-bg)");
    expect(measurePanel.getAttribute("style") ?? "").toContain("var(--text-primary)");
  });
});

describe("R11-23: #ds-vdr-watermark-overlay 置顶层级、强制打印背景与深色模式打印深色墨水切换", () => {
  it("提升 z-index 至 21000、附加 print-color-adjust:exact 并在 beforeprint/afterprint 切换白纸深色墨水", () => {
    document.documentElement.dataset.dsTheme = "dark";
    const wmGuard = new TamperProofWatermarkGuard("绝密 · 审计员A 2026-11");
    wmGuard.mount();
    expect(getActiveEditorWatermarkText()).toBe("绝密 · 审计员A 2026-11");

    const overlayEl = document.getElementById("ds-vdr-watermark-overlay") as HTMLElement;
    expect(overlayEl).toBeTruthy();
    const darkStyle = overlayEl.getAttribute("style") ?? "";
    expect(darkStyle).toContain("z-index:21000");
    expect(darkStyle).toContain("print-color-adjust:exact");
    expect(decodeURIComponent(darkStyle)).toContain("rgba(226,232,240,0.16)");

    window.dispatchEvent({ type: "beforeprint" } as unknown as Event);
    const printStyle = overlayEl.getAttribute("style") ?? "";
    expect(decodeURIComponent(printStyle)).toContain("rgba(30,41,59,0.20)");

    window.dispatchEvent({ type: "afterprint" } as unknown as Event);
    const restoredStyle = overlayEl.getAttribute("style") ?? "";
    expect(decodeURIComponent(restoredStyle)).toContain("rgba(226,232,240,0.16)");

    wmGuard.dispose();
    expect(getActiveEditorWatermarkText()).toBe("");
    expect(document.getElementById("ds-vdr-watermark-overlay")).toBeNull();
  });
});

describe("R11-24: 打印预览、四大内核矢量 PDF 逐页烙印 VDR 动态水印与邮件合并禁打印守卫", () => {
  it("Writer / ET 预览与 Writer / ET / WPP / PDF 矢量导出在活跃 VDR 水印下逐页写入水印烙印", async () => {
    const wmGuard = new TamperProofWatermarkGuard("VDR-TRACE-9981");
    wmGuard.mount();

    const writerPage = document.createElement("div");
    writerPage.innerHTML = "<p>第一页核心机密段落</p>";
    document.body.appendChild(writerPage);
    const previewInput: WriterTypoPreviewInput = {
      pageSetup: {
        paperKey: "A4",
        landscape: false,
        marginTopTw: 1440,
        marginBottomTw: 1440,
        marginLeftTw: 1800,
        marginRightTw: 1800
      },
      decorations: {
        headerText: "",
        footerTemplate: "",
        headerBottomRule: false
      }
    };
    await openWriterTypoPrintPreview(writerPage, previewInput);
    expect(document.getElementById("wo-typo-print-preview")?.innerHTML ?? "").toContain("VDR-TRACE-9981");
    const writerPdfTxt = new TextDecoder("latin1").decode(await exportWriterPageToVectorPdfBytes(writerPage, previewInput));
    expect(writerPdfTxt).toContain("VDR-TRACE-9981");

    const etState = createInitialEtState();
    etState.sheets[0].cells["A1"] = "营收数据";
    openEtPrintTitlesDialog(etState.sheets[0]);
    const etDialogEl = document.querySelector("#et-print-titles-modal .wo-modal-dialog") as HTMLElement;
    expect(etDialogEl.getAttribute("style") ?? "").toContain("var(--ribbon-bg)");
    openEtPrintPreviewModal(etState);
    const etWmNode = document.querySelector(".et-pp-watermark-overlay") as HTMLElement;
    expect(etWmNode?.dataset.vdrWatermark).toBe("VDR-TRACE-9981");
    const etPdfTxt = new TextDecoder("latin1").decode(exportEtStateToVectorPdfBytes(etState));
    expect(etPdfTxt).toContain("(VDR-TRACE-9981) Tj");

    const wppRawBytes = exportWppSlidesToVectorPdfBytes(createInitialWppSlides(), "16:9");
    const wppStampedTxt = new TextDecoder("latin1").decode(
      stampPdf14BytesWithDiagonalWatermark(wppRawBytes, getActiveEditorWatermarkText())
    );
    expect(wppStampedTxt).toContain("(VDR-TRACE-9981) Tj");

    restorePdfTabSnapshot({ activePageIdx: 0, rotationDeg: 0, watermarkText: getActiveEditorWatermarkText() });
    const pdfExportTxt = new TextDecoder("latin1").decode(exportAnnotatedPdfBytes());
    expect(pdfExportTxt).toContain("VDR-TRACE-9981");

    wmGuard.dispose();
  });

  it("当 canActiveEditorPrint() 为 false 时拦截邮件合并到打印机并阻止 window.print()", () => {
    const policyGuard = new EditorPolicyGuard(
      {
        edit: true,
        download: true,
        print: false,
        copy: true,
        comment: true,
        review: true,
        fillForms: true,
        modifyFilter: true,
        modifyContentControl: true,
        protect: false
      },
      false,
      () => undefined
    );
    policyGuard.mount();
    const printSpy = vi.spyOn(window, "print").mockImplementation(() => undefined);

    const writerPage = document.createElement("div");
    writerPage.innerHTML = "<p>尊敬的 «姓名»</p>";
    document.body.appendChild(writerPage);

    applyMailMergeCommand(writerPage, "mergetoprinter", () => undefined, () => undefined);
    const dialogEl = document.getElementById("wo-merge-execute-dialog") as HTMLElement;
    expect(dialogEl).toBeTruthy();
    const buttons = Array.from(dialogEl.querySelectorAll("button"));
    const confirmBtn = buttons[buttons.length - 1] as HTMLButtonElement;
    confirmBtn.click();

    expect(printSpy).not.toHaveBeenCalled();
    expect(writerPage.innerHTML).toContain("«姓名»");
    policyGuard.dispose();
  });
});
