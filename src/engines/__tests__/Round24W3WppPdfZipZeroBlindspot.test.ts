import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encodeZlibStoredBytes } from "../PdfAcroFormAndImageXObjectCodec";
import type { PdfRichStrokeRecord } from "../PdfContextMeasureAndOverlays";
import { exportWppSlidesToPptxBytes, importPptxBytesToWppSlides } from "../PptxCodec";
import { computeInverseTransformedSeResize } from "../WppGeometryAndArrangeEngine";
import {
  applyCommandToWppSlides,
  createInitialWppSlides,
  disposeActiveWppPresenterOverlay,
  disposeWppPresentationListeners,
  enterWppLayerTextEditing,
  launchSlideShowPresenterOverlay,
  renderWppPresentationCanvas,
  restoreWppTabUiState,
  selectWppStageLayers,
  setWppSlideMasterConfig,
  type WppSlideData
} from "../WppPresentationCanvas";
import {
  decodePdfStreamPayload,
  inspectPdfObjectGraph
} from "../PdfIncrementalXrefAndMatrixCodec";
import {
  clearAllPdfAnnotations,
  clearPdfDocumentStore,
  exportAnnotatedPdfBytes,
  isPointHittingPdfStroke,
  loadExtractedPdfPagesIntoStore,
  openPdfFindBarAndFocus,
  renderPdfReaderCanvas,
  resetPdfTransientToolAndFindState
} from "../PdfReaderCanvas";
import {
  extractRealPdfPagesFromBinary,
  validateRawPdfBinaryIntegrity
} from "../WoContentRecognizeAndPdfStream";
import { decodeZipArchive, encodeZipStoreArchive } from "../ZipArchiveCodec";

const ONE_PIXEL_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

interface TestDomEventShape {
  type: string;
  key?: string;
  button?: number;
  clientX?: number;
  clientY?: number;
  shiftKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  bubbles?: boolean;
  cancelBubble?: boolean;
  target?: TestDomNode;
  preventDefault: () => void;
  stopPropagation: () => void;
  stopImmediatePropagation: () => void;
}

function createTestDomEvent(typeName: string, init?: Record<string, unknown>): TestDomEventShape {
  const evObj: TestDomEventShape = {
    type: typeName,
    button: typeof init?.button === "number" ? init.button : 0,
    clientX: typeof init?.clientX === "number" ? init.clientX : 0,
    clientY: typeof init?.clientY === "number" ? init.clientY : 0,
    key: typeof init?.key === "string" ? init.key : undefined,
    shiftKey: Boolean(init?.shiftKey),
    ctrlKey: Boolean(init?.ctrlKey),
    metaKey: Boolean(init?.metaKey),
    altKey: Boolean(init?.altKey),
    bubbles: Boolean(init?.bubbles),
    cancelBubble: false,
    preventDefault: () => undefined,
    stopPropagation: () => { evObj.cancelBubble = true; },
    stopImmediatePropagation: () => { evObj.cancelBubble = true; }
  };
  return evObj;
}

function syncCssTextIntoStyleBag(styleBag: Record<string, string>, cssText: string): void {
  for (const decl of cssText.split(";")) {
    const colonPos = decl.indexOf(":");
    if (colonPos <= 0) continue;
    const rawProp = decl.slice(0, colonPos).trim().toLowerCase();
    const valStr = decl.slice(colonPos + 1).trim();
    const camelProp = rawProp.replace(/-([a-z])/g, (_all, letter: string) => letter.toUpperCase());
    styleBag[camelProp] = valStr;
  }
}

function createReactiveStyleBag(): Record<string, string> {
  const rawBag: Record<string, string> = { cssText: "" };
  return new Proxy(rawBag, {
    set(target, propKey, newVal): boolean {
      const strVal = String(newVal ?? "");
      if (propKey === "cssText") {
        for (const kName of Object.keys(target)) delete target[kName];
        target.cssText = strVal;
        syncCssTextIntoStyleBag(target, strVal);
        return true;
      }
      if (typeof propKey === "string") target[propKey] = strVal;
      return true;
    }
  });
}

class TestDomNode {
  nodeType: 1 | 3 | 11;
  tagName: string;
  nodeValue: string | null;
  id = "";
  className = "";
  type = "";
  value = "";
  contentEditable = "false";
  tabIndex = 0;
  width = 0;
  height = 0;
  style: Record<string, string> = createReactiveStyleBag();
  dataset: Record<string, string> = {};
  parentNode: TestDomNode | null = null;
  readonly childNodes: TestDomNode[] = [];
  readonly attrs = new Map<string, string>();
  readonly handlers = new Map<string, Array<(ev: TestDomEventShape) => void>>();

  readonly classList = {
    add: (...tokens: string[]): void => {
      const curSet = new Set(this.className.split(/\s+/).filter(Boolean));
      tokens.forEach((tok) => { if (tok) curSet.add(tok); });
      this.className = Array.from(curSet).join(" ");
    },
    remove: (...tokens: string[]): void => {
      const dropSet = new Set(tokens);
      this.className = this.className.split(/\s+/).filter((tok) => tok && !dropSet.has(tok)).join(" ");
    },
    toggle: (tok: string, force?: boolean): boolean => {
      const next = force ?? !this.classList.contains(tok);
      if (next) this.classList.add(tok);
      else this.classList.remove(tok);
      return next;
    },
    contains: (tok: string): boolean => this.className.split(/\s+/).includes(tok)
  };

  constructor(tag: string, nodeType: 1 | 3 | 11 = 1, textVal = "") {
    this.nodeType = nodeType;
    this.tagName = tag.toUpperCase();
    this.nodeValue = nodeType === 3 ? textVal : null;
  }

  get children(): TestDomNode[] { return this.childNodes.filter((nd) => nd.nodeType === 1); }
  get parentElement(): TestDomNode | null { return this.parentNode?.nodeType === 1 ? this.parentNode : null; }
  get isContentEditable(): boolean { return this.contentEditable === "true"; }
  get isConnected(): boolean {
    let cur: TestDomNode | null = this;
    while (cur.parentNode) cur = cur.parentNode;
    return cur.tagName === "HTML";
  }
  get nextSibling(): TestDomNode | null {
    if (!this.parentNode) return null;
    const pos = this.parentNode.childNodes.indexOf(this);
    return pos >= 0 && pos + 1 < this.parentNode.childNodes.length ? this.parentNode.childNodes[pos + 1]! : null;
  }
  get textContent(): string {
    if (this.nodeType === 3) return this.nodeValue ?? "";
    return this.childNodes.map((child) => child.textContent).join("");
  }
  set textContent(nextText: string) {
    if (this.nodeType === 3) { this.nodeValue = nextText; return; }
    this.childNodes.forEach((ch) => { ch.parentNode = null; });
    this.childNodes.length = 0;
    if (nextText.length > 0) this.appendChild(new TestDomNode("#text", 3, nextText));
  }
  get innerHTML(): string { return serializeTestDomChildren(this); }
  set innerHTML(rawHtml: string) {
    this.childNodes.forEach((ch) => { ch.parentNode = null; });
    this.childNodes.length = 0;
    if (rawHtml) parseSimpleHtmlIntoNode(this, rawHtml);
  }
  setAttribute(attrName: string, attrVal: string): void { applyAttributeOntoTestNode(this, attrName, attrVal); }
  getAttribute(attrName: string): string | null { return readAttributeFromTestNode(this, attrName); }
  appendChild(child: TestDomNode): TestDomNode { return appendTestChildNode(this, child); }
  append(...items: Array<TestDomNode | string>): void {
    items.forEach((item) => this.appendChild(typeof item === "string" ? new TestDomNode("#text", 3, item) : item));
  }
  replaceChild(newChild: TestDomNode, oldChild: TestDomNode): TestDomNode { return replaceTestChildNode(this, newChild, oldChild); }
  replaceWith(nextNode: TestDomNode): void { if (this.parentNode) replaceTestChildNode(this.parentNode, nextNode, this); }
  remove(): void {
    if (!this.parentNode) return;
    const idx = this.parentNode.childNodes.indexOf(this);
    if (idx >= 0) this.parentNode.childNodes.splice(idx, 1);
    this.parentNode = null;
  }
  cloneNode(deep = false): TestDomNode { return cloneTestDomSubtree(this, deep); }
  contains(other: unknown): boolean {
    if (other === this) return true;
    return this.childNodes.some((ch) => ch.contains(other));
  }
  closest(selector: string): TestDomNode | null {
    for (let cur: TestDomNode | null = this; cur; cur = cur.parentElement) {
      if (cur.nodeType === 1 && matchesComplexSelector(cur, selector)) return cur;
    }
    return null;
  }
  querySelectorAll(selector: string): TestDomNode[] { return querySubtreeComplex(this, selector); }
  querySelector(selector: string): TestDomNode | null { return this.querySelectorAll(selector)[0] ?? null; }
  addEventListener(evType: string, listener: (ev: TestDomEventShape) => void): void {
    const list = this.handlers.get(evType) ?? [];
    list.push(listener);
    this.handlers.set(evType, list);
  }
  removeEventListener(evType: string, listener: (ev: TestDomEventShape) => void): void {
    const list = this.handlers.get(evType);
    if (list) this.handlers.set(evType, list.filter((fn) => fn !== listener));
  }
  dispatchEvent(ev: TestDomEventShape): boolean {
    if (!ev.target) ev.target = this;
    for (const fn of this.handlers.get(ev.type) ?? []) fn(ev);
    if (ev.bubbles && !ev.cancelBubble && this.parentNode) this.parentNode.dispatchEvent(ev);
    return true;
  }
  click(): void { this.dispatchEvent(createTestDomEvent("click", { bubbles: true })); }
  focus(): void { activeTestDocRef.activeElement = this; this.dispatchEvent(createTestDomEvent("focus")); }
  blur(): void { this.dispatchEvent(createTestDomEvent("blur")); }
  scrollIntoView(_arg?: unknown): void {}
  normalize(): void { normalizeTestChildTextNodes(this); }
  getBoundingClientRect(): { left: number; top: number; width: number; height: number; right: number; bottom: number } {
    return { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 };
  }
  getContext(): Record<string, () => void> {
    return { clearRect: () => undefined, save: () => undefined, restore: () => undefined, fillRect: () => undefined, strokeRect: () => undefined, beginPath: () => undefined, moveTo: () => undefined, lineTo: () => undefined, stroke: () => undefined, fillText: () => undefined, drawImage: () => undefined };
  }
}

function applyAttributeOntoTestNode(node: TestDomNode, name: string, val: string): void {
  node.attrs.set(name, val);
  if (name === "id") node.id = val;
  else if (name === "class") node.className = val;
  else if (name === "style") node.style.cssText = val;
  else if (name.startsWith("data-")) {
    const camel = name.slice(5).replace(/-([a-z])/g, (_all, ch: string) => ch.toUpperCase());
    node.dataset[camel] = val;
  }
}

function readAttributeFromTestNode(node: TestDomNode, name: string): string | null {
  if (name === "id") return node.id || null;
  if (name === "class") return node.className || null;
  if (name.startsWith("data-")) {
    const camel = name.slice(5).replace(/-([a-z])/g, (_all, ch: string) => ch.toUpperCase());
    if (node.dataset[camel] !== undefined) return node.dataset[camel]!;
  }
  return node.attrs.get(name) ?? null;
}

function appendTestChildNode(parent: TestDomNode, child: TestDomNode): TestDomNode {
  if (child.nodeType === 11) {
    for (const fragItem of [...child.childNodes]) appendTestChildNode(parent, fragItem);
    return child;
  }
  child.remove();
  child.parentNode = parent;
  parent.childNodes.push(child);
  return child;
}

function replaceTestChildNode(parent: TestDomNode, newChild: TestDomNode, oldChild: TestDomNode): TestDomNode {
  const idx = parent.childNodes.indexOf(oldChild);
  if (idx < 0) return oldChild;
  if (newChild.nodeType === 11) {
    const fragKids = [...newChild.childNodes];
    fragKids.forEach((kid) => { kid.remove(); kid.parentNode = parent; });
    parent.childNodes.splice(idx, 1, ...fragKids);
  } else {
    newChild.remove();
    newChild.parentNode = parent;
    parent.childNodes[idx] = newChild;
  }
  oldChild.parentNode = null;
  return oldChild;
}

function normalizeTestChildTextNodes(parent: TestDomNode): void {
  const merged: TestDomNode[] = [];
  for (const child of parent.childNodes) {
    if (child.nodeType === 3) {
      const textVal = child.nodeValue ?? "";
      if (!textVal) { child.parentNode = null; continue; }
      const prev = merged[merged.length - 1];
      if (prev && prev.nodeType === 3) {
        prev.nodeValue = `${prev.nodeValue ?? ""}${textVal}`;
        child.parentNode = null;
        continue;
      }
    }
    merged.push(child);
  }
  parent.childNodes.splice(0, parent.childNodes.length, ...merged);
}

function cloneTestDomSubtree(src: TestDomNode, deep: boolean): TestDomNode {
  const copy = new TestDomNode(src.tagName, src.nodeType, src.nodeValue ?? "");
  copy.id = src.id;
  copy.className = src.className;
  copy.style.cssText = src.style.cssText;
  Object.assign(copy.dataset, src.dataset);
  src.attrs.forEach((val, key) => copy.attrs.set(key, val));
  if (deep) {
    for (const ch of src.childNodes) copy.appendChild(cloneTestDomSubtree(ch, true));
  }
  return copy;
}

function serializeTestDomChildren(parent: TestDomNode): string {
  return parent.childNodes
    .map((ch) => {
      if (ch.nodeType === 3) return ch.nodeValue ?? "";
      const tagLow = ch.tagName.toLowerCase();
      if (tagLow === "br") return "<br>";
      const clsAttr = ch.className ? ` class="${ch.className}"` : "";
      return `<${tagLow}${clsAttr}>${serializeTestDomChildren(ch)}</${tagLow}>`;
    })
    .join("");
}

function parseSimpleHtmlIntoNode(root: TestDomNode, htmlStr: string): void {
  const stack: TestDomNode[] = [root];
  const tokRe = /<(\/?)([a-zA-Z0-9-]+)([^>]*?)(\/?)>|([^<]+)/g;
  for (let tok = tokRe.exec(htmlStr); tok !== null; tok = tokRe.exec(htmlStr)) {
    if (tok[5] !== undefined) {
      const unesc = tok[5].replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
      stack[stack.length - 1]!.appendChild(new TestDomNode("#text", 3, unesc));
      continue;
    }
    const isClose = tok[1] === "/";
    const tag = tok[2]!;
    if (isClose) {
      if (stack.length > 1) stack.pop();
      continue;
    }
    const elem = new TestDomNode(tag, 1);
    for (const attrM of (tok[3] ?? "").matchAll(/([a-zA-Z0-9_-]+)="([^"]*)"/g)) {
      elem.setAttribute(attrM[1]!, attrM[2]!);
    }
    stack[stack.length - 1]!.appendChild(elem);
    const isVoid = tok[4] === "/" || /^(?:br|img|input|hr|col)$/i.test(tag);
    if (!isVoid) stack.push(elem);
  }
}

function matchesSimpleCompound(node: TestDomNode, compound: string): boolean {
  if (node.nodeType !== 1) return false;
  let rest = compound.trim();
  for (const attrHit of rest.matchAll(/\[([^\]=]+)(?:=['"]?([^'"\]]*)['"]?)?\]/g)) {
    const actual = node.getAttribute(attrHit[1]!.trim());
    if (actual === null || (attrHit[2] !== undefined && actual !== attrHit[2])) return false;
  }
  rest = rest.replace(/\[[^\]]+\]/g, "");
  const idHit = rest.match(/#([A-Za-z0-9_-]+)/);
  if (idHit && node.id !== idHit[1]) return false;
  rest = rest.replace(/#[A-Za-z0-9_-]+/g, "");
  for (const clsHit of rest.matchAll(/\.([A-Za-z0-9_-]+)/g)) {
    if (!node.classList.contains(clsHit[1]!)) return false;
  }
  rest = rest.replace(/\.[A-Za-z0-9_-]+/g, "").trim();
  return !rest || node.tagName.toLowerCase() === rest.toLowerCase();
}

function matchesComplexSelector(node: TestDomNode, rawSelector: string): boolean {
  return rawSelector.split(",").some((branch) => {
    const parts = branch.trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0 || !matchesSimpleCompound(node, parts[parts.length - 1]!)) return false;
    let cur = node.parentElement;
    for (let i = parts.length - 2; i >= 0; i -= 1) {
      while (cur && !matchesSimpleCompound(cur, parts[i]!)) cur = cur.parentElement;
      if (!cur) return false;
      cur = cur.parentElement;
    }
    return true;
  });
}

function querySubtreeComplex(root: TestDomNode, selector: string): TestDomNode[] {
  const found: TestDomNode[] = [];
  const walk = (cur: TestDomNode): void => {
    for (const ch of cur.childNodes) {
      if (ch.nodeType === 1) {
        if (matchesComplexSelector(ch, selector)) found.push(ch);
        walk(ch);
      }
    }
  };
  walk(root);
  return found;
}

let activeTestDocRef: { activeElement: TestDomNode | null } = { activeElement: null };
let savedGlobalEnv: Record<string, unknown> = {};

function createPolyWindowObject(docObj: Record<string, unknown>): Record<string, unknown> {
  const winHandlers = new Map<string, Array<(ev: TestDomEventShape) => void>>();
  return {
    document: docObj,
    open: (): null => null,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    setInterval: globalThis.setInterval.bind(globalThis),
    clearInterval: globalThis.clearInterval.bind(globalThis),
    addEventListener: (evName: string, fn: (ev: TestDomEventShape) => void): void => {
      const arr = winHandlers.get(evName) ?? [];
      arr.push(fn);
      winHandlers.set(evName, arr);
    },
    removeEventListener: (evName: string, fn: (ev: TestDomEventShape) => void): void => {
      const arr = winHandlers.get(evName);
      if (arr) winHandlers.set(evName, arr.filter((item) => item !== fn));
    },
    dispatchEvent: (ev: TestDomEventShape): boolean => {
      for (const fn of winHandlers.get(ev.type) ?? []) fn(ev);
      return true;
    }
  };
}

function installTestDomGlobals(): void {
  const gObj = globalThis as Record<string, unknown>;
  savedGlobalEnv = { document: gObj.document, window: gObj.window, Event: gObj.Event, MouseEvent: gObj.MouseEvent, KeyboardEvent: gObj.KeyboardEvent };
  const htmlRoot = new TestDomNode("html", 1);
  const headEl = htmlRoot.appendChild(new TestDomNode("head", 1));
  const bodyEl = htmlRoot.appendChild(new TestDomNode("body", 1));
  activeTestDocRef = { activeElement: bodyEl };
  const docObj = {
    head: headEl, body: bodyEl, documentElement: htmlRoot,
    get activeElement(): TestDomNode | null { return activeTestDocRef.activeElement; },
    createElement: (tag: string): TestDomNode => new TestDomNode(tag, 1),
    createElementNS: (_unusedNs: string, tag: string): TestDomNode => new TestDomNode(tag, 1),
    createTextNode: (txt: string): TestDomNode => new TestDomNode("#text", 3, txt),
    createDocumentFragment: (): TestDomNode => new TestDomNode("#fragment", 11),
    getElementById: (idStr: string): TestDomNode | null => querySubtreeComplex(htmlRoot, `#${idStr}`)[0] ?? null,
    querySelectorAll: (sel: string): TestDomNode[] => querySubtreeComplex(htmlRoot, sel),
    querySelector: (sel: string): TestDomNode | null => querySubtreeComplex(htmlRoot, sel)[0] ?? null,
    addEventListener: (): void => undefined,
    removeEventListener: (): void => undefined
  };
  class PolyEvent {
    constructor(typeName: string, init?: Record<string, unknown>) { return createTestDomEvent(typeName, init); }
  }
  gObj.document = docObj;
  gObj.window = createPolyWindowObject(docObj);
  gObj.Event = PolyEvent;
  gObj.MouseEvent = PolyEvent;
  gObj.KeyboardEvent = PolyEvent;
}

function teardownTestDomGlobals(): void {
  const gObj = globalThis as Record<string, unknown>;
  for (const [key, val] of Object.entries(savedGlobalEnv)) {
    if (val === undefined) delete gObj[key];
    else gObj[key] = val;
  }
}

function toAsciiBytes(textStr: string): Uint8Array {
  return new TextEncoder().encode(textStr);
}

function encodeAscii85TestPayload(srcBytes: Uint8Array): Uint8Array {
  const outChars: string[] = [];
  for (let i = 0; i < srcBytes.length; i += 4) {
    const remain = Math.min(4, srcBytes.length - i);
    let tuple = 0;
    for (let j = 0; j < 4; j += 1) {
      tuple = tuple * 256 + (j < remain ? srcBytes[i + j]! : 0);
    }
    if (remain === 4 && tuple === 0) {
      outChars.push("z");
      continue;
    }
    const digits = [0, 0, 0, 0, 0];
    let tempVal = tuple;
    for (let k = 4; k >= 0; k -= 1) {
      digits[k] = (tempVal % 85) + 33;
      tempVal = Math.floor(tempVal / 85);
    }
    for (let k = 0; k < remain + 1; k += 1) outChars.push(String.fromCharCode(digits[k]!));
  }
  outChars.push("~>");
  return toAsciiBytes(outChars.join(""));
}

function encodeLzwMsbTestPayload(srcBytes: Uint8Array): Uint8Array {
  const codes: number[] = [256];
  for (let i = 0; i < srcBytes.length; i += 1) codes.push(srcBytes[i]!);
  codes.push(257);
  const outBytes: number[] = [];
  let bitBuf = 0;
  let bitLen = 0;
  for (let i = 0; i < codes.length; i += 1) {
    bitBuf = (bitBuf << 9) | (codes[i]! & 0x1ff);
    bitLen += 9;
    while (bitLen >= 8) {
      bitLen -= 8;
      outBytes.push((bitBuf >> bitLen) & 0xff);
    }
  }
  if (bitLen > 0) outBytes.push((bitBuf << (8 - bitLen)) & 0xff);
  return new Uint8Array(outBytes);
}

function buildZip64ExtraBlock28(uncompBig: bigint, compBig: bigint, localOffBig: bigint): Uint8Array {
  const extraBuf = new Uint8Array(28);
  const extraView = new DataView(extraBuf.buffer);
  extraView.setUint16(0, 0x0001, true);
  extraView.setUint16(2, 24, true);
  extraView.setBigUint64(4, uncompBig, true);
  extraView.setBigUint64(12, compBig, true);
  extraView.setBigUint64(20, localOffBig, true);
  return extraBuf;
}

function buildStreamingZip64ExtraFieldArchive(
  fileName: string,
  payload: Uint8Array,
  overrideUncompressedBig?: bigint
): Uint8Array {
  const nameBytes = toAsciiBytes(fileName);
  const localHdr = new Uint8Array(30 + nameBytes.length);
  const localView = new DataView(localHdr.buffer);
  localView.setUint32(0, 0x04034b50, true);
  localView.setUint16(4, 45, true);
  localView.setUint32(18, payload.length, true);
  localView.setUint32(22, payload.length, true);
  localView.setUint16(26, nameBytes.length, true);
  localHdr.set(nameBytes, 30);
  const extraBuf = buildZip64ExtraBlock28(overrideUncompressedBig ?? BigInt(payload.length), BigInt(payload.length), 0n);
  const cdHdr = new Uint8Array(46 + nameBytes.length + extraBuf.length);
  const cdView = new DataView(cdHdr.buffer);
  cdView.setUint32(0, 0x02014b50, true);
  cdView.setUint16(4, 45, true);
  cdView.setUint16(6, 45, true);
  cdView.setUint32(20, 0xffffffff, true);
  cdView.setUint32(24, 0xffffffff, true);
  cdView.setUint16(28, nameBytes.length, true);
  cdView.setUint16(30, extraBuf.length, true);
  cdView.setUint32(42, 0xffffffff, true);
  cdHdr.set(nameBytes, 46);
  cdHdr.set(extraBuf, 46 + nameBytes.length);
  const cdOffset = localHdr.length + payload.length;
  const eocd = new Uint8Array(22);
  const eocdView = new DataView(eocd.buffer);
  eocdView.setUint32(0, 0x06054b50, true);
  eocdView.setUint16(8, 1, true);
  eocdView.setUint16(10, 1, true);
  eocdView.setUint32(12, cdHdr.length, true);
  eocdView.setUint32(16, cdOffset, true);
  const merged = new Uint8Array(cdOffset + cdHdr.length + eocd.length);
  merged.set(localHdr, 0);
  merged.set(payload, localHdr.length);
  merged.set(cdHdr, cdOffset);
  merged.set(eocd, cdOffset + cdHdr.length);
  return merged;
}

function buildZip64EocdLocatorArchive(fileName: string, payload: Uint8Array): Uint8Array {
  const baseZip = encodeZipStoreArchive([{ fileName, content: payload }]);
  const baseEocdPos = baseZip.length - 22;
  const baseView = new DataView(baseZip.buffer, baseZip.byteOffset, baseZip.byteLength);
  const cdSize = baseView.getUint32(baseEocdPos + 12, true);
  const cdOffset = baseView.getUint32(baseEocdPos + 16, true);
  const zip64Eocd = new Uint8Array(56);
  const z64View = new DataView(zip64Eocd.buffer);
  z64View.setUint32(0, 0x06064b50, true);
  z64View.setBigUint64(4, 44n, true);
  z64View.setUint16(12, 45, true);
  z64View.setUint16(14, 45, true);
  z64View.setBigUint64(24, 1n, true);
  z64View.setBigUint64(32, 1n, true);
  z64View.setBigUint64(40, BigInt(cdSize), true);
  z64View.setBigUint64(48, BigInt(cdOffset), true);
  const locator = new Uint8Array(20);
  const locView = new DataView(locator.buffer);
  locView.setUint32(0, 0x07064b50, true);
  locView.setBigUint64(8, BigInt(baseEocdPos), true);
  locView.setUint32(16, 1, true);
  const classicEocd = new Uint8Array(22);
  const clsView = new DataView(classicEocd.buffer);
  clsView.setUint32(0, 0x06054b50, true);
  clsView.setUint16(8, 0xffff, true);
  clsView.setUint16(10, 0xffff, true);
  clsView.setUint32(12, 0xffffffff, true);
  clsView.setUint32(16, 0xffffffff, true);
  const out = new Uint8Array(baseEocdPos + zip64Eocd.length + locator.length + classicEocd.length);
  out.set(baseZip.subarray(0, baseEocdPos), 0);
  out.set(zip64Eocd, baseEocdPos);
  out.set(locator, baseEocdPos + zip64Eocd.length);
  out.set(classicEocd, baseEocdPos + zip64Eocd.length + locator.length);
  return out;
}

function buildHybridXrefStmPdfBytes(): Uint8Array {
  const pageDict = "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 5 0 R >>";
  const objStmHeader = "3 0 ";
  const objStmPayload = toAsciiBytes(`${objStmHeader}${pageDict}`);
  const chunks: string[] = ["%PDF-1.6\n"];
  const offsets = new Map<number, number>();
  const pushObj = (objId: number, body: string): void => {
    offsets.set(objId, chunks.join("").length);
    chunks.push(`${objId} 0 obj\n${body}\nendobj\n`);
  };
  pushObj(1, "<< /Type /Catalog /Pages 2 0 R >>");
  pushObj(2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
  pushObj(4, `<< /Type /ObjStm /N 1 /First ${objStmHeader.length} /Length ${objStmPayload.length} >>\nstream\n${new TextDecoder().decode(objStmPayload)}\nendstream`);
  const streamText = "BT /F1 14 Tf 72 700 Td (Hybrid XRefStm Page Alive) Tj ET";
  pushObj(5, `<< /Length ${streamText.length} >>\nstream\n${streamText}\nendstream`);
  const xrefStmOffset = chunks.join("").length;
  const xrefRow = new Uint8Array(5);
  xrefRow[0] = 2;
  new DataView(xrefRow.buffer).setUint16(1, 4, false);
  new DataView(xrefRow.buffer).setUint16(3, 0, false);
  const xrefStmHead = "6 0 obj\n<< /Type /XRef /Size 7 /Index [3 1] /W [1 2 2] /Length 5 >>\nstream\n";
  const xrefStmTail = "\nendstream\nendobj\n";
  const prefixBytes = toAsciiBytes(chunks.join("") + xrefStmHead);
  const tailOffset = prefixBytes.length + xrefRow.length + xrefStmTail.length;
  const pad10 = (numVal: number): string => String(numVal).padStart(10, "0");
  const classicXref = [
    "xref", "0 6", "0000000000 65535 f ",
    `${pad10(offsets.get(1)!)} 00000 n `, `${pad10(offsets.get(2)!)} 00000 n `,
    "0000000000 65535 f ", `${pad10(offsets.get(4)!)} 00000 n `, `${pad10(offsets.get(5)!)} 00000 n `,
    `trailer\n<< /Size 7 /Root 1 0 R /XRefStm ${xrefStmOffset} >>`, `startxref\n${tailOffset}\n%%EOF\n`
  ].join("\n");
  const suffixBytes = toAsciiBytes(xrefStmTail + classicXref);
  const fullPdf = new Uint8Array(prefixBytes.length + xrefRow.length + suffixBytes.length);
  fullPdf.set(prefixBytes, 0);
  fullPdf.set(xrefRow, prefixBytes.length);
  fullPdf.set(suffixBytes, prefixBytes.length + xrefRow.length);
  return fullPdf;
}

function buildSimpleClassicPdf(objects: Array<{ id: number; body: string }>, trailerExtra = ""): Uint8Array {
  const parts: string[] = ["%PDF-1.5\n"];
  const offsets = new Map<number, number>();
  let maxId = 0;
  for (const item of objects) {
    maxId = Math.max(maxId, item.id);
    offsets.set(item.id, toAsciiBytes(parts.join("")).length);
    parts.push(`${item.id} 0 obj\n${item.body}\nendobj\n`);
  }
  const xrefOffset = toAsciiBytes(parts.join("")).length;
  const rows = ["0000000000 65535 f "];
  for (let i = 1; i <= maxId; i += 1) {
    const off = offsets.get(i);
    rows.push(off !== undefined ? `${String(off).padStart(10, "0")} 00000 n ` : "0000000000 65535 f ");
  }
  parts.push(`xref\n0 ${maxId + 1}\n${rows.join("\n")}\ntrailer\n<< /Size ${maxId + 1} /Root 1 0 R ${trailerExtra} >>\nstartxref\n${xrefOffset}\n%%EOF\n`);
  return toAsciiBytes(parts.join(""));
}

function buildPptxWithChartAndSmartArt(): Uint8Array {
  const chartXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><c:chart><c:title><c:tx><c:rich><a:p><a:r><a:t>Revenue Growth</a:t></a:r></a:p></c:rich></c:tx></c:title><c:plotArea><c:lineChart><c:ser><c:idx val="0"/><c:tx><c:strRef><c:strCache><c:pt idx="0"><c:v>North</c:v></c:pt></c:strCache></c:strRef></c:tx><c:cat><c:strRef><c:strCache><c:pt idx="0"><c:v>Q1</c:v></c:pt><c:pt idx="1"><c:v>Q2</c:v></c:pt></c:strCache></c:strRef></c:cat><c:val><c:numRef><c:numCache><c:pt idx="0"><c:v>120</c:v></c:pt><c:pt idx="1"><c:v>185</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser></c:lineChart></c:plotArea></c:chart></c:chartSpace>`;
  const dgmDataXml = `<?xml version="1.0" encoding="UTF-8"?><dgm:dataModel xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><dgm:ptLst><dgm:pt modelId="0" type="doc"/><dgm:pt modelId="1"><dgm:t><a:p><a:r><a:t>Step Alpha</a:t></a:r></a:p></dgm:t></dgm:pt><dgm:pt modelId="2" type="sibTrans"/><dgm:pt modelId="3"><dgm:t><a:p><a:r><a:t>Step Beta</a:t></a:r></a:p></dgm:t></dgm:pt></dgm:ptLst></dgm:dataModel>`;
  const slideXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr><p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="4" name="Chart 4"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="952500" y="952500"/><a:ext cx="3048000" cy="1905000"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="rIdChart1"/></a:graphicData></a:graphic></p:graphicFrame><p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="5" name="Diagram 5"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="4572000" y="952500"/><a:ext cx="3048000" cy="1905000"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/diagram"><dgm:relIds xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram" r:dm="rIdDm1" r:lo="rIdLo1" r:qs="rIdQs1" r:cs="rIdCs1"/></a:graphicData></a:graphic></p:graphicFrame></p:spTree></p:cSld></p:sld>`;
  const slideRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdLayout1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/><Relationship Id="rIdChart1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart1.xml"/><Relationship Id="rIdDm1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/diagramData" Target="../diagrams/data1.xml"/></Relationships>`;
  return encodeZipStoreArchive([
    { fileName: "ppt/presentation.xml", content: toAsciiBytes(`<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst><p:sldSz cx="9144000" cy="5143500"/></p:presentation>`) },
    { fileName: "ppt/_rels/presentation.xml.rels", content: toAsciiBytes(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>`) },
    { fileName: "ppt/slides/slide1.xml", content: toAsciiBytes(slideXml) },
    { fileName: "ppt/slides/_rels/slide1.xml.rels", content: toAsciiBytes(slideRels) },
    { fileName: "ppt/charts/chart1.xml", content: toAsciiBytes(chartXml) },
    { fileName: "ppt/diagrams/data1.xml", content: toAsciiBytes(dgmDataXml) }
  ]);
}

function buildSmartArtDrawingPptxBytes(): Uint8Array {
  const drawingXml = `<?xml version="1.0" encoding="UTF-8"?><dsp:drawing xmlns:dsp="http://schemas.microsoft.com/office/drawing/2008/diagram" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><dsp:spTree><dsp:sp><dsp:spPr><a:xfrm><a:off x="952500" y="1143000"/><a:ext cx="1905000" cy="762000"/></a:xfrm><a:prstGeom prst="roundRect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="DBEAFE"/></a:solidFill></dsp:spPr><dsp:txBody><a:bodyPr/><a:p><a:r><a:t>Node One</a:t></a:r></a:p></dsp:txBody></dsp:sp><dsp:sp><dsp:spPr><a:xfrm><a:off x="3238500" y="1143000"/><a:ext cx="1905000" cy="762000"/></a:xfrm><a:prstGeom prst="ellipse"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="DCFCE7"/></a:solidFill></dsp:spPr><dsp:txBody><a:bodyPr/><a:p><a:r><a:t>Node Two</a:t></a:r></a:p></dsp:txBody></dsp:sp></dsp:spTree></dsp:drawing>`;
  const slideXml = `<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree><p:graphicFrame><p:xfrm><a:off x="952500" y="952500"/><a:ext cx="4572000" cy="1524000"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/diagram"><dgm:relIds xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram" r:dm="rIdDm1"/></a:graphicData></a:graphic></p:graphicFrame></p:spTree></p:cSld></p:sld>`;
  const relsXml = `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdDm1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/diagramData" Target="../diagrams/data1.xml"/><Relationship Id="rIdDsp1" Type="http://schemas.microsoft.com/office/2007/relationships/diagramDrawing" Target="../diagrams/drawing1.xml"/></Relationships>`;
  return encodeZipStoreArchive([
    { fileName: "ppt/slides/slide1.xml", content: toAsciiBytes(slideXml) },
    { fileName: "ppt/slides/_rels/slide1.xml.rels", content: toAsciiBytes(relsXml) },
    { fileName: "ppt/diagrams/data1.xml", content: toAsciiBytes(`<dgm:dataModel xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram" xmlns:dsp="http://schemas.microsoft.com/office/drawing/2008/diagram"><dgm:ptLst/><dgm:extLst><a:ext xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><dsp:dataModelExt relId="rIdDsp1"/></a:ext></dgm:extLst></dgm:dataModel>`) },
    { fileName: "ppt/diagrams/drawing1.xml", content: toAsciiBytes(drawingXml) }
  ]);
}

function buildDualMasterDualThemePptxBytes(): Uint8Array {
  const theme1 = `<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:themeElements><a:clrScheme name="DarkT"><a:dk1><a:srgbClr val="0F172A"/></a:dk1><a:lt1><a:srgbClr val="F8FAFC"/></a:lt1><a:accent1><a:srgbClr val="38BDF8"/></a:accent1></a:clrScheme><a:fontScheme name="F1"><a:majorFont><a:latin typeface="Impact"/></a:majorFont><a:minorFont><a:latin typeface="Verdana"/></a:minorFont></a:fontScheme></a:themeElements></a:theme>`;
  const theme2 = `<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:themeElements><a:clrScheme name="LightT"><a:dk1><a:srgbClr val="B91C1C"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:accent1><a:srgbClr val="15803D"/></a:accent1></a:clrScheme><a:fontScheme name="F2"><a:majorFont><a:latin typeface="Georgia"/></a:majorFont><a:minorFont><a:latin typeface="Georgia"/></a:minorFont></a:fontScheme></a:themeElements></a:theme>`;
  const master1 = `<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="1E293B"/></a:solidFill></p:bgPr></p:bg><p:spTree/></p:cSld><p:clrMap bg1="dk1" tx1="lt1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/></p:sldMaster>`;
  const master2 = `<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="FFFBEB"/></a:solidFill></p:bgPr></p:bg><p:spTree/></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/></p:sldMaster>`;
  const mkSlide = (txt: string, showAttr = ""): string =>
    `<p:sld${showAttr} xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="Title 1"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:p><a:r><a:rPr><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/></a:rPr><a:t>${txt}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`;
  return encodeZipStoreArchive([
    { fileName: "ppt/presentation.xml", content: toAsciiBytes(`<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/><p:sldId id="258" r:id="rId3"/></p:sldIdLst><p:sldSz cx="9144000" cy="5143500"/></p:presentation>`) },
    { fileName: "ppt/_rels/presentation.xml.rels", content: toAsciiBytes(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type=".../slide" Target="slides/slide1.xml"/><Relationship Id="rId2" Type=".../slide" Target="slides/slide2.xml"/><Relationship Id="rId3" Type=".../slide" Target="slides/slide3.xml"/></Relationships>`) },
    { fileName: "ppt/theme/theme1.xml", content: toAsciiBytes(theme1) },
    { fileName: "ppt/theme/theme2.xml", content: toAsciiBytes(theme2) },
    { fileName: "ppt/slideMasters/slideMaster1.xml", content: toAsciiBytes(master1) },
    { fileName: "ppt/slideMasters/_rels/slideMaster1.xml.rels", content: toAsciiBytes(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdT1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/></Relationships>`) },
    { fileName: "ppt/slideMasters/slideMaster2.xml", content: toAsciiBytes(master2) },
    { fileName: "ppt/slideMasters/_rels/slideMaster2.xml.rels", content: toAsciiBytes(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdT2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme2.xml"/></Relationships>`) },
    { fileName: "ppt/slideLayouts/slideLayout1.xml", content: toAsciiBytes(`<p:sldLayout type="title" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree/></p:cSld></p:sldLayout>`) },
    { fileName: "ppt/slideLayouts/_rels/slideLayout1.xml.rels", content: toAsciiBytes(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdM1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/></Relationships>`) },
    { fileName: "ppt/slideLayouts/slideLayout2.xml", content: toAsciiBytes(`<p:sldLayout type="twoObj" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree/></p:cSld></p:sldLayout>`) },
    { fileName: "ppt/slideLayouts/_rels/slideLayout2.xml.rels", content: toAsciiBytes(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdM2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster2.xml"/></Relationships>`) },
    { fileName: "ppt/slides/slide1.xml", content: toAsciiBytes(mkSlide("Master1 Dark Cover")) },
    { fileName: "ppt/slides/_rels/slide1.xml.rels", content: toAsciiBytes(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdL1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/></Relationships>`) },
    { fileName: "ppt/slides/slide2.xml", content: toAsciiBytes(mkSlide("Hidden Middle", ' show="false"')) },
    { fileName: "ppt/slides/_rels/slide2.xml.rels", content: toAsciiBytes(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdL1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/></Relationships>`) },
    { fileName: "ppt/slides/slide3.xml", content: toAsciiBytes(mkSlide("Master2 Warm Light")) },
    { fileName: "ppt/slides/_rels/slide3.xml.rels", content: toAsciiBytes(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdL2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout2.xml"/></Relationships>`) }
  ]);
}

function buildNestedGrpSpPptxBytes(): Uint8Array {
  const slideXml = `<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree><p:grpSp><p:nvGrpSpPr><p:cNvPr id="10" name="Group_outerA"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="4000000" cy="3000000"/><a:chOff x="0" y="0"/><a:chExt cx="4000000" cy="3000000"/></a:xfrm></p:grpSpPr><p:sp><p:nvSpPr><p:cNvPr id="11" name="OuterLeaf"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="952500" y="952500"/><a:ext cx="952500" cy="571500"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:t>Outer Leaf</a:t></a:r></a:p></p:txBody></p:sp><p:grpSp><p:nvGrpSpPr><p:cNvPr id="12" name="Group_innerB"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="1905000" y="952500"/><a:ext cx="1905000" cy="1524000"/><a:chOff x="1905000" y="952500"/><a:chExt cx="1905000" cy="1524000"/></a:xfrm></p:grpSpPr><p:sp><p:nvSpPr><p:cNvPr id="13" name="InnerOne"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="1905000" y="952500"/><a:ext cx="800000" cy="500000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:t>Inner 1</a:t></a:r></a:p></p:txBody></p:sp><p:sp><p:nvSpPr><p:cNvPr id="14" name="InnerTwo"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="2800000" y="952500"/><a:ext cx="800000" cy="500000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:t>Inner 2</a:t></a:r></a:p></p:txBody></p:sp></p:grpSp></p:grpSp></p:spTree></p:cSld></p:sld>`;
  return encodeZipStoreArchive([{ fileName: "ppt/slides/slide1.xml", content: toAsciiBytes(slideXml) }]);
}

beforeEach(() => {
  installTestDomGlobals();
});

afterEach(() => {
  disposeActiveWppPresenterOverlay();
  disposeWppPresentationListeners();
  restoreWppTabUiState();
  setWppSlideMasterConfig();
  clearPdfDocumentStore();
  resetPdfTransientToolAndFindState();
  vi.restoreAllMocks();
  teardownTestDomGlobals();
});

function verifyR24W3RichFreeLayerEditing(): void {
  const slides: WppSlideData[] = [{
    slideId: "slide-rich", headline: "Rich Edit", subtitle: "", bullets: [], speakerNotes: "",
    stageLayers: [{
      layerId: "ly-rich-1", layerKind: "textbox", leftPx: 80, topPx: 140, widthPx: 320, heightPx: 120,
      textContent: "BoldRed ItalicBlue\nSecond Bullet",
      richParagraphs: [
        {
          bulletMode: "char", bulletChar: "★",
          runs: [
            { text: "BoldRed ", fontSizePt: 22, textColor: "#dc2626", isBold: true },
            { text: "ItalicBlue", fontSizePt: 14, textColor: "#2563eb", isItalic: true, isUnderline: true }
          ]
        },
        { bulletMode: "char", bulletChar: "★", runs: [{ text: "Second Bullet", fontSizePt: 16, textColor: "#059669" }] }
      ]
    }]
  }];
  const viewport = renderWppPresentationCanvas(slides, 0, () => undefined);
  document.body.appendChild(viewport);
  selectWppStageLayers(["ly-rich-1"]);
  expect(enterWppLayerTextEditing("ly-rich-1")).toBe(true);
  const editable = viewport.querySelector<HTMLElement>('[data-wpp-free-editable="1"]')!;
  const paraDivs = editable.querySelectorAll<HTMLElement>('[data-wpp-para="1"]');
  expect(paraDivs.length).toBe(2);
  const firstRuns = paraDivs[0]!.querySelectorAll<HTMLElement>('[data-wpp-run="1"]');
  expect(firstRuns.length).toBe(2);
  firstRuns[1]!.textContent = "EditedBlue";
  paraDivs[1]!.append(document.createElement("br"), document.createTextNode("Third Line"));
  editable.dispatchEvent(new Event("input", { bubbles: true }));
  const updatedLayer = slides[0]!.stageLayers![0]!;
  expect(updatedLayer.textContent).toBe("BoldRed EditedBlue\nSecond Bullet\nThird Line");
  expect(updatedLayer.richParagraphs?.[0]?.bulletChar).toBe("★");
  expect(updatedLayer.richParagraphs?.[0]?.runs[0]).toMatchObject({ text: "BoldRed ", fontSizePt: 22, textColor: "#dc2626", isBold: true });
  expect(updatedLayer.richParagraphs?.[0]?.runs[1]).toMatchObject({ text: "EditedBlue", fontSizePt: 14, textColor: "#2563eb", isItalic: true, isUnderline: true });
}

function verifyR24W3PdfNonDestructiveFindHighlight(): void {
  const formStroke: PdfRichStrokeRecord = {
    tool: "freetext", subVariant: "form_field", formFieldKey: "user_note", formFieldValue: "KeepMe",
    colorHex: "#2563eb", points: [{ x: 80, y: 500 }, { x: 320, y: 536 }]
  };
  const imgBoxStroke: PdfRichStrokeRecord = {
    tool: "stamp", subVariant: "image_box", imageDataUrl: ONE_PIXEL_PNG,
    colorHex: "#2563eb", points: [{ x: 380, y: 500 }, { x: 600, y: 680 }]
  };
  loadExtractedPdfPagesIntoStore([{
    pageNumber: 1, title: "Page 1", paragraphs: ["Alpha target token and second target token in paragraph."],
    tableRows: [], strokes: [formStroke, imgBoxStroke]
  }]);
  const scrollSpy = vi.spyOn(TestDomNode.prototype, "scrollIntoView");
  const host = document.createElement("div");
  host.appendChild(renderPdfReaderCanvas(100, "blob:mock-pdf-url"));
  document.body.appendChild(host);
  openPdfFindBarAndFocus();
  const widgetBefore = host.querySelector<HTMLInputElement>(".wo-pdf-acroform-widget input")!;
  const imgBoxBefore = host.querySelector<HTMLElement>("[data-pdf-image-box]")!;
  widgetBefore.value = "TypedFormValue";
  const findInput = host.querySelector<HTMLInputElement>("#wo-pdf-find-input")!;
  findInput.value = "target";
  findInput.dispatchEvent(new Event("input", { bubbles: true }));
  expect(host.querySelector(".wo-pdf-acroform-widget input")).toBe(widgetBefore);
  expect(widgetBefore.value).toBe("TypedFormValue");
  expect(host.querySelector("[data-pdf-image-box]")).toBe(imgBoxBefore);
  const marks = host.querySelectorAll<HTMLElement>("mark.wo-pdf-find-mark");
  expect(marks.length).toBe(2);
  expect(marks[0]?.classList.contains("is-active-pdf-hit")).toBe(true);
  expect(scrollSpy).toHaveBeenCalled();
  findInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  expect(host.querySelectorAll<HTMLElement>("mark.wo-pdf-find-mark")[1]?.classList.contains("is-active-pdf-hit")).toBe(true);
  host.querySelector<HTMLElement>("[data-pdf-raw-toggle='1']")?.click();
  expect(host.querySelector("iframe")).toBeTruthy();
}

async function verifyR24W3PptxHyperlinksAndPresenter(): Promise<void> {
  const deck: WppSlideData[] = [
    {
      slideId: "s-1", headline: "Slide One", subtitle: "", bullets: [], speakerNotes: "",
      stageLayers: [
        { layerId: "ly-jump", layerKind: "shape", leftPx: 60, topPx: 120, widthPx: 200, heightPx: 60, actionTarget: "slide:3", textContent: "Jump To 3" },
        { layerId: "ly-pic-ext", layerKind: "picture", leftPx: 300, topPx: 120, widthPx: 120, heightPx: 90, imageUrl: ONE_PIXEL_PNG, actionTarget: "https://example.org/docs" },
        { layerId: "ly-run-prev", layerKind: "textbox", leftPx: 60, topPx: 220, widthPx: 240, heightPx: 60, textContent: "Go Prev", richParagraphs: [{ runs: [{ text: "Go Prev", hyperlinkUrl: "previousslide" }] }] }
      ]
    },
    { slideId: "s-2", headline: "Slide Two", subtitle: "", bullets: [], speakerNotes: "" },
    { slideId: "s-3", headline: "Slide Three", subtitle: "", bullets: [], speakerNotes: "" }
  ];
  const pptxBytes = exportWppSlidesToPptxBytes(deck);
  const zipMap = await decodeZipArchive(pptxBytes);
  const relsXml = new TextDecoder().decode(zipMap.get("ppt/slides/_rels/slide1.xml.rels"));
  expect(relsXml).toContain('TargetMode="External"');
  expect(relsXml).toContain('Target="../slides/slide3.xml"');
  const roundtripped = await importPptxBytesToWppSlides(pptxBytes);
  expect(roundtripped[0]?.stageLayers?.[0]?.actionTarget).toBe("slide:3");
  expect(roundtripped[0]?.stageLayers?.[1]?.actionTarget).toBe("https://example.org/docs");
  expect(roundtripped[0]?.stageLayers?.[2]?.richParagraphs?.[0]?.runs[0]?.hyperlinkUrl).toBe("previousslide");
  const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
  launchSlideShowPresenterOverlay(roundtripped, 0);
  const overlay = document.getElementById("wo-wpp-presenter-overlay")!;
  overlay.querySelector<HTMLElement>('[data-layer-id="ly-pic-ext"]')!.click();
  expect(openSpy).toHaveBeenCalledWith("https://example.org/docs", "_blank", "noopener,noreferrer");
  expect(overlay.textContent).toContain("Slide One");
  overlay.querySelector<HTMLElement>('[data-layer-id="ly-jump"]')!.click();
  expect(overlay.textContent).toContain("Slide Three");
}

async function verifyR24W3Zip64AndHybridPdf(): Promise<void> {
  const payload = toAsciiBytes("Hello Streaming ZIP64 OOXML Entry!");
  const decodedMap = await decodeZipArchive(buildStreamingZip64ExtraFieldArchive("word/document.xml", payload));
  expect(new TextDecoder().decode(decodedMap.get("word/document.xml"))).toBe("Hello Streaming ZIP64 OOXML Entry!");
  await expect(decodeZipArchive(buildStreamingZip64ExtraFieldArchive("ppt/slides/slide1.xml", payload, 500n * 1024n * 1024n))).rejects.toThrow(/上限|size limit/i);

  const eocdContent = toAsciiBytes("<p:sld>ZIP64 EOCD Locator Payload</p:sld>");
  const decodedEocd = await decodeZipArchive(buildZip64EocdLocatorArchive("ppt/slides/slide1.xml", eocdContent));
  expect(new TextDecoder().decode(decodedEocd.get("ppt/slides/slide1.xml"))).toBe("<p:sld>ZIP64 EOCD Locator Payload</p:sld>");

  const hybridPdf = buildHybridXrefStmPdfBytes();
  expect(inspectPdfObjectGraph(hybridPdf).objDictById.get(3)).toContain("/Type /Page");
  const pages = await extractRealPdfPagesFromBinary(hybridPdf, "hybrid.pdf");
  expect(pages.flatMap((pgItem) => pgItem.paragraphs).join(" ")).toContain("Hybrid XRefStm Page Alive");
}

async function verifyR24W3ChartAndSmartArt(): Promise<void> {
  const imported = await importPptxBytesToWppSlides(buildPptxWithChartAndSmartArt());
  const chartLayer = imported[0]?.stageLayers?.find((ly) => ly.mediaKind === "chart");
  expect(chartLayer?.chartType).toBe("line");
  expect(chartLayer?.chartTitle).toBe("Revenue Growth");
  expect(chartLayer?.chartCategories).toEqual(["Q1", "Q2"]);
  expect(chartLayer?.chartSeriesList?.[0]).toEqual({ name: "North", values: [120, 185] });
  const createdDeck = createInitialWppSlides();
  applyCommandToWppSlides(createdDeck, 0, "ChartColumn");
  const exportedBytes = exportWppSlidesToPptxBytes([imported[0]!, createdDeck[0]!]);
  const zipMap = await decodeZipArchive(exportedBytes);
  expect(zipMap.has("ppt/charts/chart1.xml") && zipMap.has("ppt/charts/chart2.xml")).toBe(true);
  expect(new TextDecoder().decode(zipMap.get("[Content_Types].xml"))).toContain("application/vnd.openxmlformats-officedocument.drawingml.chart+xml");
  expect(new TextDecoder().decode(zipMap.get("ppt/slides/slide2.xml"))).toContain("<c:chart ");
  const reimported = await importPptxBytesToWppSlides(exportedBytes);
  expect(reimported[1]?.stageLayers?.some((ly) => ly.mediaKind === "chart" && ly.chartType === "column")).toBe(true);

  const fromDrawing = await importPptxBytesToWppSlides(buildSmartArtDrawingPptxBytes());
  const dgmLayers = fromDrawing[0]?.stageLayers ?? [];
  expect(dgmLayers.map((ly) => ly.textContent)).toEqual(["Node One", "Node Two"]);
  expect([dgmLayers[0]?.shapePreset, dgmLayers[1]?.shapePreset]).toEqual(["roundRect", "oval"]);
  const roundtripBytes = exportWppSlidesToPptxBytes(imported);
  const rtZip = await decodeZipArchive(roundtripBytes);
  expect(rtZip.has("ppt/diagrams/data1.xml")).toBe(true);
  const reDgm = await importPptxBytesToWppSlides(roundtripBytes);
  expect(reDgm[0]?.stageLayers?.find((ly) => ly.smartArtKind === "data")?.smartArtNodes).toEqual(["Step Alpha", "Step Beta"]);
}

async function verifyR24W3MultiMasterAndLayouts(): Promise<void> {
  const slides = await importPptxBytesToWppSlides(buildDualMasterDualThemePptxBytes());
  expect([slides[0]?.titleTextColor, slides[0]?.titleFontFamily]).toEqual(["#f8fafc", "Verdana"]);
  expect(slides[1]?.isHidden).toBe(true);
  expect([slides[2]?.themeBgColor, slides[2]?.titleTextColor, slides[2]?.titleFontFamily, slides[2]?.layoutType]).toEqual([
    "#fffbeb", "#b91c1c", "Georgia", "twoColumn"
  ]);
  launchSlideShowPresenterOverlay(slides, 1, false);
  expect(document.getElementById("wo-wpp-presenter-overlay")?.textContent).toContain("Master2 Warm Light");
  disposeActiveWppPresenterOverlay();
  slides.forEach((sld) => { sld.isHidden = true; });
  launchSlideShowPresenterOverlay(slides, 1, false);
  expect(document.getElementById("wo-wpp-presenter-overlay")?.textContent).toContain("Hidden Middle");
  disposeActiveWppPresenterOverlay();
  slides[0]!.layoutType = "title";
  slides[1]!.layoutType = "blank";
  slides[2]!.layoutType = "twoColumn";
  const outZip = await decodeZipArchive(exportWppSlidesToPptxBytes(slides));
  expect(new TextDecoder().decode(outZip.get("ppt/slideLayouts/slideLayout1.xml"))).toContain('type="title"');
  expect(new TextDecoder().decode(outZip.get("ppt/slideLayouts/slideLayout2.xml"))).toContain('type="blank"');
  expect(new TextDecoder().decode(outZip.get("ppt/slideLayouts/slideLayout3.xml"))).toContain('type="twoObj"');
}

async function verifyR24W3GeometryRotateAndNestedGroup(): Promise<void> {
  const box180 = { leftPx: 200, topPx: 150, widthPx: 160, heightPx: 100, rotationDeg: 180 };
  const resized180 = computeInverseTransformedSeResize(box180, -40, -30, 48);
  expect([resized180.widthPx, resized180.heightPx]).toEqual([200, 130]);
  expect(resized180.leftPx + resized180.widthPx).toBe(box180.leftPx + box180.widthPx);
  expect(resized180.topPx + resized180.heightPx).toBe(box180.topPx + box180.heightPx);
  const box90 = { leftPx: 100, topPx: 100, widthPx: 120, heightPx: 80, rotationDeg: 90 };
  const resized90 = computeInverseTransformedSeResize(box90, -20, 40, 48);
  expect([resized90.widthPx, resized90.heightPx]).toEqual([160, 100]);
  expect(resized90.leftPx + resized90.widthPx / 2 + resized90.heightPx / 2).toBe(box90.leftPx + box90.widthPx / 2 + box90.heightPx / 2);

  const demoSlides = createInitialWppSlides();
  const viewport = renderWppPresentationCanvas(demoSlides, 0, () => undefined);
  document.body.appendChild(viewport);
  const rotGrip = viewport.querySelector<HTMLElement>(".writer-obj-grip.grip-rot")!;
  const layer = demoSlides[0]!.stageLayers![0]!;
  const [centerX, centerY] = [layer.leftPx + layer.widthPx / 2, layer.topPx + layer.heightPx / 2];
  rotGrip.dispatchEvent(new MouseEvent("mousedown", { clientX: centerX, clientY: centerY - 50, bubbles: true }));
  window.dispatchEvent(new MouseEvent("mousemove", { clientX: centerX + 50, clientY: centerY, bubbles: true }));
  window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  expect(layer.rotationDeg).toBe(90);

  const nestedSlides = await importPptxBytesToWppSlides(buildNestedGrpSpPptxBytes());
  const [outerLeaf, innerOne, innerTwo] = nestedSlides[0]!.stageLayers!;
  expect([outerLeaf!.parentGroupStack, innerOne!.parentGroupStack, innerTwo!.parentGroupStack]).toEqual([undefined, ["innerB"], ["innerB"]]);
  const reExported = await decodeZipArchive(exportWppSlidesToPptxBytes(nestedSlides));
  expect((new TextDecoder().decode(reExported.get("ppt/slides/slide1.xml")).match(/<p:grpSp>/g) ?? []).length).toBe(2);
  nestedSlides[0]!.stageLayers!.push({ layerId: "top-b", layerKind: "shape", leftPx: 30, topPx: 30, widthPx: 80, heightPx: 50, textContent: "Top" });
  selectWppStageLayers([outerLeaf!.layerId]);
  applyCommandToWppSlides(nestedSlides, 0, "BringForward");
  expect(nestedSlides[0]!.stageLayers!.map((ly) => ly.textContent)).toEqual(["Top", "Outer Leaf", "Inner 1", "Inner 2"]);
  applyCommandToWppSlides(nestedSlides, 0, "Ungroup");
  expect([outerLeaf!.groupId, innerOne!.groupId, innerTwo!.groupId]).toEqual([undefined, "innerB", "innerB"]);
  selectWppStageLayers([innerOne!.layerId]);
  applyCommandToWppSlides(nestedSlides, 0, "Ungroup");
  expect([innerOne!.groupId, innerTwo!.groupId]).toEqual([undefined, undefined]);
}

async function verifyR24W3PdfCtmFiltersAndAnnots(): Promise<void> {
  const streamOps = [
    "1 0 0 -1 0 792 cm",
    "q 1 0 0 1 60 100 cm BT /F1 11 Tf 1 0 0 -1 0 0 Tm (Left column first line wrapping naturally into) Tj ET Q",
    "q 1 0 0 1 60 116 cm BT /F1 11 Tf 1 0 0 -1 0 0 Tm (left column second continuation sentence.) Tj ET Q",
    "q 1 0 0 1 340 100 cm BT /F1 11 Tf 1 0 0 -1 0 0 Tm (Right column opening paragraph text) Tj ET Q",
    "q 1 0 0 1 340 116 cm BT /F1 11 Tf 1 0 0 -1 0 0 Tm (right column second line content.) Tj ET Q"
  ].join("\n");
  const twoColPdf = buildSimpleClassicPdf([
    { id: 1, body: "<< /Type /Catalog /Pages 2 0 R >>" }, { id: 2, body: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>" },
    { id: 3, body: "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>" },
    { id: 4, body: `<< /Length ${streamOps.length} >>\nstream\n${streamOps}\nendstream` }
  ]);
  const extractedCols = await extractRealPdfPagesFromBinary(twoColPdf, "two-col.pdf");
  expect(extractedCols[0]?.tableRows.length).toBe(0);
  const mergedTxt = extractedCols[0]?.paragraphs.join("\n") ?? "";
  expect(mergedTxt.indexOf("Right column opening")).toBeGreaterThan(mergedTxt.indexOf("left column second continuation"));

  const rawMsg = toAsciiBytes("PDF Stream Multi-Filter Pipeline Exact Output!");
  expect(decodePdfStreamPayload("<< /Filter /ASCIIHexDecode >>", toAsciiBytes("48656C6C6F>"))).toEqual(toAsciiBytes("Hello"));
  expect(decodePdfStreamPayload("<< /Filter /RunLengthDecode >>", new Uint8Array([3, 65, 66, 67, 68, 253, 88, 128]))).toEqual(toAsciiBytes("ABCDXXXX"));
  expect(decodePdfStreamPayload("<< /Filter /LZWDecode >>", encodeLzwMsbTestPayload(rawMsg))).toEqual(rawMsg);
  expect(decodePdfStreamPayload("<< /Filter [/ASCII85Decode /FlateDecode] >>", encodeAscii85TestPayload(encodeZlibStoredBytes(rawMsg)))).toEqual(rawMsg);
  const benignPdf = buildSimpleClassicPdf([
    { id: 1, body: "<< /Type /Catalog /Pages 2 0 R /Outlines << /Title (/Encrypt Guide) >> >>" },
    { id: 2, body: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>" }, { id: 3, body: "<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>" },
    { id: 4, body: "<< /Length 48 >>\nstream\nBT /F1 12 Tf 72 700 Td (/Encrypt note text) Tj ET\nendstream" }
  ]);
  expect(() => validateRawPdfBinaryIntegrity(benignPdf)).not.toThrow();
  expect(() => validateRawPdfBinaryIntegrity(buildSimpleClassicPdf([{ id: 1, body: "<< /Type /Catalog >>" }], "/Encrypt 9 0 R"))).toThrow(/加密|encrypt/i);
}

async function verifyR24W3PerPageRotImageBoxAndAnnotsPrune(): Promise<void> {
  const mixedPdf = buildSimpleClassicPdf([
    { id: 1, body: "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [6 0 R] >> >>" },
    { id: 2, body: "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>" },
    { id: 3, body: "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Rotate 0 /Contents 5 0 R /Annots [6 0 R 8 0 R] >>" },
    { id: 4, body: "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Rotate 90 /Contents 7 0 R >>" },
    { id: 5, body: "<< /Length 39 >>\nstream\nBT /F1 12 Tf 72 700 Td (Portrait) Tj ET\nendstream" },
    { id: 6, body: "<< /Type /Annot /Subtype /Widget /FT /Tx /T (emp_id) /V (E100) /Rect [60 650 220 680] >>" },
    { id: 7, body: "<< /Length 38 >>\nstream\nBT /F1 12 Tf 72 500 Td (Rotated) Tj ET\nendstream" },
    { id: 8, body: "<< /Type /Annot /Subtype /Highlight /Contents (OldHighlight) /Rect [60 580 220 605] >>" }
  ]);
  const extracted = await extractRealPdfPagesFromBinary(mixedPdf, "mixed.pdf");
  expect([extracted[0]?.rotationDeg, extracted[1]?.rotationDeg]).toEqual([0, 90]);
  loadExtractedPdfPagesIntoStore(extracted, mixedPdf);
  const imgStroke: PdfRichStrokeRecord = { tool: "stamp", subVariant: "image_box", colorHex: "#2563eb", points: [{ x: 150, y: 200 }, { x: 520, y: 580 }] };
  expect([isPointHittingPdfStroke(imgStroke, { x: 480, y: 540 }), isPointHittingPdfStroke(imgStroke, { x: 680, y: 740 })]).toEqual([true, false]);
  expect(clearAllPdfAnnotations()).toBeGreaterThan(0);
  const savedBytes = exportAnnotatedPdfBytes(mixedPdf);
  expect(inspectPdfObjectGraph(savedBytes).objDictById.get(3)).not.toContain("8 0 R");
  const reExtracted = await extractRealPdfPagesFromBinary(savedBytes, "saved.pdf");
  expect([reExtracted[0]?.rotationDeg, reExtracted[1]?.rotationDeg]).toEqual([0, 90]);
  expect(reExtracted[0]?.strokes?.some((stItem) => stItem.labelText === "OldHighlight")).toBe(false);
}

describe("Round 24 W3 Zero-Blindspot Suite (WPP, PDF, ZIP64)", () => {
  it("R24-W3-01 & R24-W3-02: ZIP64 Extra Field / EOCD Locator and PDF 1.5+ Hybrid-Reference /XRefStm", async () => {
    await verifyR24W3Zip64AndHybridPdf();
  });

  it("R24-W3-03: PPTX native <c:chart> and SmartArt drawing/data import & roundtrip export", async () => {
    await verifyR24W3ChartAndSmartArt();
  });

  it("R24-W3-04: WPP rich text free layer multi-paragraph heterogeneous runs & bullets editing", () => {
    verifyR24W3RichFreeLayerEditing();
  });

  it("R24-W3-05: PDF non-destructive find highlight preserving AcroForm, image_box, events & active focus", () => {
    verifyR24W3PdfNonDestructiveFindHighlight();
  });

  it("R24-W3-06: PPTX multi-master multi-theme per-slide resolution, show='false' skip & typed slideLayouts", async () => {
    await verifyR24W3MultiMasterAndLayouts();
  });

  it("R24-W3-07: PPTX shape/picture/run <a:hlinkClick> roundtrip and presenter click execution", async () => {
    await verifyR24W3PptxHyperlinksAndPresenter();
  });

  it("R24-W3-08: WPP .grip-rot handle, inverse-transform fixed-anchor resize, rigid Z-order & nested <p:grpSp>", async () => {
    await verifyR24W3GeometryRotateAndNestedGroup();
  });

  it("R24-W3-09 & R24-W3-10: PDF CTM stack, column gutters, multi-filter pipeline, /Encrypt scope, per-page rotation & /Annots prune", async () => {
    await verifyR24W3PdfCtmFiltersAndAnnots();
    await verifyR24W3PerPageRotImageBoxAndAnnotsPrune();
  });
});
