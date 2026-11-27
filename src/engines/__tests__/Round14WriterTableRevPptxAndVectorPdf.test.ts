import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ts from "typescript";
import {
  createDefaultFindOptions,
  findMatchSpansInText
} from "../FindReplaceQueryEngine";
import {
  buildWriterFindReplacePanel,
  openWriterFindBarAndFocus
} from "../WriterFindReplaceEngine";
import {
  applyContextualObjectCommand,
  buildLogicalTableGridMap,
  focusWriterObjectFromPageView
} from "../WriterObjectAndTableEngine";
import { splitTableCellIntoGrid } from "../WriterTableToolsDialogs";
import {
  applyUiReviewOrDocMapCommand,
  applyWriterTrackedEdit,
  forceEnableWriterTrackChanges
} from "../WriterReviewAndOutlineEngine";
import {
  acceptReviewerRevisions,
  rejectReviewerRevisions
} from "../WriterReviewFilterEngine";
import {
  createBaseRunStyle,
  serializeInlineNodesToXml
} from "../docx/DocxInlineExporter";
import { parseHtmlToLiteRoot } from "../docx/DocxXmlDom";
import type { DocxExportContext } from "../docx/DocxTypes";
import {
  getWppSlideMasterConfig,
  renderWppPresentationCanvas,
  setWppSlideMasterConfig,
  type WppSlideData
} from "../WppPresentationCanvas";
import {
  exportWppSlidesToPptxBytes,
  importPptxBytesToWppSlides
} from "../PptxCodec";
import { decodeZipArchive, encodeZipStoreArchive } from "../ZipArchiveCodec";
import { exportWppSlidesToVectorPdfBytes } from "../WppVectorPdfAndShowExtras";
import {
  encodePdfUtf16BeHex,
  serializePagesSubsetToPdf14Bytes,
  type PdfPageModel
} from "../PdfAdvancedToolsEngine";
import { serializeCompressedPdf14Bytes } from "../PdfContextMeasureAndOverlays";
import { buildTypoAtoms, splitAtomToFit } from "../typo/TypoAtomizer";
import { DEFAULT_KINSOKU } from "../typo/TypoKinsokuTables";
import {
  NORMAL_DOTM_SETTINGS,
  NORMAL_PARAGRAPH_PROPS,
  NORMAL_RUN_PROPS
} from "../typo/TypoNormalDotmBaseline";
import type { TypoTextMeasurer } from "../typo/TypoFontMetrics";
import type { TypoParagraph } from "../typo/TypoModel";
import { paginateTypoFlow } from "../typo/TypoPaginator";
import { exportTypoPagesToVectorPdfBytes } from "../typo/TypoVectorPdfExporter";
import { createInitialEtState } from "../EtSpreadsheetCanvas";
import { exportEtStateToVectorPdfBytes } from "../EtPrintAndVectorPdfEngine";

class DomStyleBag {
  public fontWeight = "";
  public fontStyle = "";
  public textDecoration = "";
  public textDecorationLine = "";
  public backgroundColor = "transparent";
  public background = "";
  public color = "";
  public width = "";
  public height = "";
  public display = "";
  public position = "";
  public top = "";
  public left = "";
  public right = "";
  public border = "";
  public padding = "";
  public margin = "";
  public animation = "";
  public animationDuration = "";
  public backfaceVisibility = "";
  private rawCss = "";

  public get cssText(): string {
    return this.rawCss;
  }

  public set cssText(val: string) {
    this.rawCss = val;
    const widthMatch = val.match(/width:\s*([^;]+)/i);
    if (widthMatch) this.width = widthMatch[1].trim();
  }
}

class DomClassList {
  private readonly tokens = new Set<string>();

  public add(...names: string[]): void {
    names.forEach((nm) => { if (nm) this.tokens.add(nm); });
  }

  public remove(...names: string[]): void {
    names.forEach((nm) => this.tokens.delete(nm));
  }

  public contains(name: string): boolean {
    return this.tokens.has(name);
  }

  public toggle(name: string, force?: boolean): boolean {
    const next = force ?? !this.tokens.has(name);
    if (next) this.tokens.add(name);
    else this.tokens.delete(name);
    return next;
  }

  public toString(): string {
    return Array.from(this.tokens).join(" ");
  }
}

function camelToDashAttr(propKey: string): string {
  return `data-${propKey.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`)}`;
}

function dashToCamelKey(attrName: string): string {
  return attrName.replace(/^data-/, "").replace(/-([a-z])/g, (_all, ch: string) => ch.toUpperCase());
}

class TestDomNode {
  public static readonly ELEMENT_NODE = 1;
  public static readonly TEXT_NODE = 3;
  public static readonly DOCUMENT_FRAGMENT_NODE = 11;

  public nodeType: number;
  public tagName: string;
  public parentNode: TestDomNode | null = null;
  public childNodes: TestDomNode[] = [];
  private readonly styleBag = new DomStyleBag();
  public classList = new DomClassList();
  public dataset: Record<string, string | undefined>;
  public id = "";
  public value = "";
  public placeholder = "";
  public readOnly = false;
  public disabled = false;
  public checked = false;
  public type = "";
  public name = "";
  public colSpan = 1;
  public rowSpan = 1;
  public tabIndex = 0;
  public draggable = true;
  private textData = "";
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, Array<(ev: Record<string, unknown>) => void>>();

  constructor(nodeType: number, tagOrText: string) {
    this.nodeType = nodeType;
    this.tagName = nodeType === 3 ? "#text" : tagOrText.toUpperCase();
    if (nodeType === 3) this.textData = tagOrText;
    const attrsRef = this.attrs;
    this.dataset = new Proxy<Record<string, string | undefined>>({}, {
      get: (_target, key: string) => attrsRef.get(camelToDashAttr(key)),
      set: (_target, key: string, val: string | undefined) => {
        const attrKey = camelToDashAttr(key);
        if (val === undefined) attrsRef.delete(attrKey);
        else attrsRef.set(attrKey, String(val));
        return true;
      },
      deleteProperty: (_target, key: string) => {
        attrsRef.delete(camelToDashAttr(key));
        return true;
      }
    });
  }

  public get style(): DomStyleBag {
    return this.styleBag;
  }

  public set style(val: string | DomStyleBag) {
    if (typeof val === "string") this.styleBag.cssText = val;
  }

  public get parentElement(): TestDomNode | null {
    return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null;
  }

  public get firstChild(): TestDomNode | null {
    return this.childNodes[0] ?? null;
  }

  public get lastChild(): TestDomNode | null {
    return this.childNodes[this.childNodes.length - 1] ?? null;
  }

  public get nextSibling(): TestDomNode | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null;
  }

  public get nextElementSibling(): TestDomNode | null {
    for (let cur = this.nextSibling; cur; cur = cur.nextSibling) {
      if (cur.nodeType === 1) return cur;
    }
    return null;
  }

  public get children(): TestDomNode[] {
    return this.childNodes.filter((ch) => ch.nodeType === 1);
  }

  public get className(): string {
    return this.classList.toString();
  }

  public set className(raw: string) {
    this.classList = new DomClassList();
    raw.split(/\s+/).filter(Boolean).forEach((tk) => this.classList.add(tk));
  }

  public get data(): string {
    return this.textData;
  }

  public set data(val: string) {
    this.textData = val;
  }

  public get nodeValue(): string | null {
    return this.nodeType === 3 ? this.textData : null;
  }

  public set nodeValue(val: string | null) {
    if (this.nodeType === 3) this.textData = val ?? "";
  }

  public get textContent(): string {
    if (this.nodeType === 3) return this.textData;
    return this.childNodes.map((ch) => ch.textContent).join("");
  }

  public set textContent(val: string) {
    if (this.nodeType === 3) {
      this.textData = val;
      return;
    }
    this.childNodes.forEach((ch) => { ch.parentNode = null; });
    this.childNodes = val ? [Object.assign(new TestDomNode(3, val), { parentNode: this })] : [];
  }

  public get innerText(): string {
    return this.textContent;
  }

  public get innerHTML(): string {
    return this.childNodes.map((ch) => ch.serializeHtml()).join("");
  }

  public set innerHTML(raw: string) {
    this.childNodes.forEach((ch) => { ch.parentNode = null; });
    this.childNodes = [];
    if (raw === "<br/>" || raw === "<br>") {
      this.appendChild(new TestDomNode(1, "br"));
    } else if (raw) {
      this.appendChild(new TestDomNode(3, raw));
    }
  }

  public get rows(): TestDomNode[] {
    if (this.tagName !== "TABLE") return [];
    const list: TestDomNode[] = [];
    for (const ch of this.children) {
      if (ch.tagName === "TR") list.push(ch);
      else if (ch.tagName === "TBODY" || ch.tagName === "THEAD" || ch.tagName === "TFOOT") {
        ch.children.filter((sub) => sub.tagName === "TR").forEach((tr) => list.push(tr));
      }
    }
    return list;
  }

  public get cells(): TestDomNode[] {
    return this.children.filter((ch) => ch.tagName === "TD" || ch.tagName === "TH");
  }

  public get rowIndex(): number {
    const tbl = this.closest("table");
    return tbl ? tbl.rows.indexOf(this) : 0;
  }

  public get cellIndex(): number {
    return this.parentElement ? this.parentElement.cells.indexOf(this) : 0;
  }

  public serializeHtml(): string {
    if (this.nodeType === 3) return this.textData;
    const tagLow = this.tagName.toLowerCase();
    if (tagLow === "br") return "<br/>";
    const cls = this.className ? ` class="${this.className}"` : "";
    const attrStr = Array.from(this.attrs.entries()).map(([key, val]) => ` ${key}="${val}"`).join("");
    return `<${tagLow}${cls}${attrStr}>${this.innerHTML}</${tagLow}>`;
  }

  public setAttribute(attrName: string, val: string): void {
    if (attrName === "id") this.id = val;
    else if (attrName === "class") this.className = val;
    else this.attrs.set(attrName, val);
  }

  public getAttribute(attrName: string): string | null {
    if (attrName === "id") return this.id || null;
    if (attrName === "class") return this.className || null;
    if (attrName.startsWith("data-")) {
      return this.attrs.get(attrName) ?? this.dataset[dashToCamelKey(attrName)] ?? null;
    }
    return this.attrs.get(attrName) ?? null;
  }

  public removeAttribute(attrName: string): void {
    this.attrs.delete(attrName);
  }

  public appendChild<T extends TestDomNode>(child: T): T {
    return this.insertBefore(child, null);
  }

  public append(...items: Array<TestDomNode | string>): void {
    for (const item of items) {
      this.appendChild(typeof item === "string" ? new TestDomNode(3, item) : item);
    }
  }

  public insertBefore<T extends TestDomNode>(newChild: T, refChild: TestDomNode | null): T {
    if (newChild.nodeType === 11) {
      const moving = [...newChild.childNodes];
      newChild.childNodes = [];
      for (const sub of moving) this.insertBefore(sub, refChild);
      return newChild;
    }
    newChild.remove();
    newChild.parentNode = this;
    if (!refChild) {
      this.childNodes.push(newChild);
    } else {
      const refIdx = this.childNodes.indexOf(refChild);
      this.childNodes.splice(refIdx >= 0 ? refIdx : this.childNodes.length, 0, newChild);
    }
    return newChild;
  }

  public remove(): void {
    if (!this.parentNode) return;
    const idx = this.parentNode.childNodes.indexOf(this);
    if (idx >= 0) this.parentNode.childNodes.splice(idx, 1);
    this.parentNode = null;
  }

  public before(...nodes: TestDomNode[]): void {
    if (!this.parentNode) return;
    for (const nd of nodes) this.parentNode.insertBefore(nd, this);
  }

  public after(...nodes: TestDomNode[]): void {
    if (!this.parentNode) return;
    const ref = this.nextSibling;
    for (const nd of nodes) this.parentNode.insertBefore(nd, ref);
  }

  public replaceWith(...nodes: TestDomNode[]): void {
    if (!this.parentNode) return;
    for (const nd of nodes) this.parentNode.insertBefore(nd, this);
    this.remove();
  }

  public cloneNode(deep = false): TestDomNode {
    const cloned = new TestDomNode(this.nodeType, this.nodeType === 3 ? this.textData : this.tagName.toLowerCase());
    cloned.className = this.className;
    cloned.style.cssText = this.style.cssText;
    this.attrs.forEach((val, key) => cloned.attrs.set(key, val));
    if (deep) this.childNodes.forEach((ch) => cloned.appendChild(ch.cloneNode(true)));
    return cloned;
  }

  public splitText(offset: number): TestDomNode {
    const tailText = this.textData.slice(offset);
    this.textData = this.textData.slice(0, offset);
    const tailNode = new TestDomNode(3, tailText);
    if (this.parentNode) this.parentNode.insertBefore(tailNode, this.nextSibling);
    return tailNode;
  }

  public deleteData(offset: number, count: number): void {
    this.textData = this.textData.slice(0, offset) + this.textData.slice(offset + count);
  }

  public replaceData(offset: number, count: number, inserted: string): void {
    this.textData = this.textData.slice(0, offset) + inserted + this.textData.slice(offset + count);
  }

  public normalize(): void {
    let idx = 0;
    while (idx < this.childNodes.length) {
      const cur = this.childNodes[idx];
      if (cur.nodeType === 3) {
        if (cur.textData.length === 0) {
          cur.remove();
          continue;
        }
        while (idx + 1 < this.childNodes.length && this.childNodes[idx + 1].nodeType === 3) {
          const nxt = this.childNodes[idx + 1];
          cur.textData += nxt.textData;
          nxt.remove();
        }
      } else if (cur.nodeType === 1) {
        cur.normalize();
      }
      idx += 1;
    }
  }

  public contains(other: TestDomNode | null): boolean {
    for (let cur = other; cur; cur = cur.parentNode) {
      if (cur === this) return true;
    }
    return false;
  }

  public matches(selector: string): boolean {
    return selector.split(",").some((part) => matchesSingleSelector(this, part.trim()));
  }

  public closest(selector: string): TestDomNode | null {
    for (let cur: TestDomNode | null = this; cur; cur = cur.parentElement) {
      if (cur.nodeType === 1 && cur.matches(selector)) return cur;
    }
    return null;
  }

  public querySelectorAll<T = TestDomNode>(selector: string): T[] {
    const out: T[] = [];
    const groups = selector.split(",").map((seg) => seg.trim()).filter(Boolean);
    const walk = (node: TestDomNode): void => {
      for (const ch of node.children) {
        if (groups.some((grp) => matchesCompoundSelector(ch, grp))) out.push(ch as unknown as T);
        walk(ch);
      }
    };
    walk(this);
    return out;
  }

  public querySelector<T = TestDomNode>(selector: string): T | null {
    return this.querySelectorAll<T>(selector)[0] ?? null;
  }

  public getBoundingClientRect(): DOMRect {
    return { top: 0, left: 0, right: 120, bottom: 24, width: 120, height: 24, x: 0, y: 0, toJSON: () => ({}) };
  }

  public scrollIntoView(): void {}
  public focus(): void {}
  public select(): void {}

  public addEventListener(eventName: string, cb: (ev: Record<string, unknown>) => void): void {
    const arr = this.listeners.get(eventName) ?? [];
    arr.push(cb);
    this.listeners.set(eventName, arr);
  }

  public removeEventListener(eventName: string, cb: (ev: Record<string, unknown>) => void): void {
    const arr = this.listeners.get(eventName);
    if (arr) this.listeners.set(eventName, arr.filter((fn) => fn !== cb));
  }

  public dispatchEvent(ev: Record<string, unknown>): boolean {
    const typeName = String(ev.type ?? "");
    const target = (ev.target as TestDomNode | undefined) ?? this;
    ev.target = target;
    (this.listeners.get(typeName) ?? []).forEach((cb) => cb(ev));
    return true;
  }

  public click(): void {
    this.dispatchEvent({ type: "click", stopPropagation: () => undefined, preventDefault: () => undefined });
  }
}

function matchesSingleSelector(el: TestDomNode, rawSel: string): boolean {
  if (!rawSel || el.nodeType !== 1) return false;
  const idMatch = rawSel.match(/^#([\w-]+)$/);
  if (idMatch) return el.id === idMatch[1];
  const attrMatch = rawSel.match(/^([a-zA-Z0-9_-]*)\[([a-zA-Z0-9_-]+)(?:=['"]?([^'"\]]*)['"]?)?\]$/);
  if (attrMatch) {
    if (attrMatch[1] && el.tagName.toLowerCase() !== attrMatch[1].toLowerCase()) return false;
    const actual = el.getAttribute(attrMatch[2]);
    if (actual === null) return false;
    return attrMatch[3] === undefined ? true : actual === attrMatch[3];
  }
  const [tagPart, ...clsParts] = rawSel.split(".");
  if (tagPart && el.tagName.toLowerCase() !== tagPart.toLowerCase()) return false;
  return clsParts.every((cls) => el.classList.contains(cls));
}

function matchesCompoundSelector(el: TestDomNode, compound: string): boolean {
  const parts = compound.split(/\s+/).filter(Boolean);
  if (parts.length === 0 || !matchesSingleSelector(el, parts[parts.length - 1])) return false;
  let curAnc = el.parentElement;
  for (let i = parts.length - 2; i >= 0; i -= 1) {
    while (curAnc && !matchesSingleSelector(curAnc, parts[i])) curAnc = curAnc.parentElement;
    if (!curAnc) return false;
    curAnc = curAnc.parentElement;
  }
  return true;
}

function computeNodeTreePath(node: TestDomNode, offset: number): number[] {
  const path: number[] = [];
  let cur: TestDomNode | null = node;
  while (cur && cur.parentNode) {
    path.unshift(cur.parentNode.childNodes.indexOf(cur));
    cur = cur.parentNode;
  }
  path.push(offset);
  return path;
}

function compareBoundaryPaths(pathA: readonly number[], pathB: readonly number[]): number {
  const limit = Math.min(pathA.length, pathB.length);
  for (let i = 0; i < limit; i += 1) {
    if (pathA[i] !== pathB[i]) return pathA[i] < pathB[i] ? -1 : 1;
  }
  return pathA.length === pathB.length ? 0 : pathA.length < pathB.length ? -1 : 1;
}

class TestDomRange {
  public static readonly START_TO_START = 0;
  public static readonly START_TO_END = 1;
  public static readonly END_TO_END = 2;
  public static readonly END_TO_START = 3;

  public startContainer: TestDomNode;
  public startOffset = 0;
  public endContainer: TestDomNode;
  public endOffset = 0;

  constructor(defaultNode: TestDomNode) {
    this.startContainer = defaultNode;
    this.endContainer = defaultNode;
  }

  public get collapsed(): boolean {
    return this.startContainer === this.endContainer && this.startOffset === this.endOffset;
  }

  public get commonAncestorContainer(): TestDomNode {
    const ancestors = new Set<TestDomNode>();
    for (let cur: TestDomNode | null = this.startContainer; cur; cur = cur.parentNode) ancestors.add(cur);
    for (let cur: TestDomNode | null = this.endContainer; cur; cur = cur.parentNode) {
      if (ancestors.has(cur)) return cur;
    }
    return this.startContainer;
  }

  public setStart(node: TestDomNode, offset: number): void {
    this.startContainer = node;
    this.startOffset = offset;
  }

  public setEnd(node: TestDomNode, offset: number): void {
    this.endContainer = node;
    this.endOffset = offset;
  }

  public setStartBefore(node: TestDomNode): void {
    if (!node.parentNode) return;
    this.setStart(node.parentNode, node.parentNode.childNodes.indexOf(node));
  }

  public setStartAfter(node: TestDomNode): void {
    if (!node.parentNode) return;
    this.setStart(node.parentNode, node.parentNode.childNodes.indexOf(node) + 1);
  }

  public setEndAfter(node: TestDomNode): void {
    if (!node.parentNode) return;
    this.setEnd(node.parentNode, node.parentNode.childNodes.indexOf(node) + 1);
  }

  public selectNodeContents(node: TestDomNode): void {
    this.startContainer = node;
    this.startOffset = 0;
    this.endContainer = node;
    this.endOffset = node.nodeType === 3 ? node.data.length : node.childNodes.length;
  }

  public collapse(toStart = false): void {
    if (toStart) {
      this.endContainer = this.startContainer;
      this.endOffset = this.startOffset;
    } else {
      this.startContainer = this.endContainer;
      this.startOffset = this.endOffset;
    }
  }

  public cloneRange(): TestDomRange {
    const copy = new TestDomRange(this.startContainer);
    copy.setStart(this.startContainer, this.startOffset);
    copy.setEnd(this.endContainer, this.endOffset);
    return copy;
  }

  public compareBoundaryPoints(how: number, sourceRange: TestDomRange): number {
    const thisPt = how === TestDomRange.END_TO_END || how === TestDomRange.START_TO_END
      ? computeNodeTreePath(this.endContainer, this.endOffset)
      : computeNodeTreePath(this.startContainer, this.startOffset);
    const srcPt = how === TestDomRange.END_TO_END || how === TestDomRange.END_TO_START
      ? computeNodeTreePath(sourceRange.endContainer, sourceRange.endOffset)
      : computeNodeTreePath(sourceRange.startContainer, sourceRange.startOffset);
    return compareBoundaryPaths(thisPt, srcPt);
  }

  public intersectsNode(node: TestDomNode): boolean {
    const nodeStart = computeNodeTreePath(node, 0);
    const nodeEnd = computeNodeTreePath(node, node.nodeType === 3 ? node.data.length : node.childNodes.length);
    const rngStart = computeNodeTreePath(this.startContainer, this.startOffset);
    const rngEnd = computeNodeTreePath(this.endContainer, this.endOffset);
    return compareBoundaryPaths(nodeEnd, rngStart) > 0 && compareBoundaryPaths(nodeStart, rngEnd) < 0;
  }

  public insertNode(newNode: TestDomNode): void {
    if (this.startContainer.nodeType === 3) {
      const tail = this.startOffset < this.startContainer.data.length
        ? this.startContainer.splitText(this.startOffset)
        : null;
      this.startContainer.parentNode?.insertBefore(newNode, tail ?? this.startContainer.nextSibling);
      if (this.startContainer.data.length === 0) this.startContainer.remove();
      return;
    }
    const ref = this.startContainer.childNodes[this.startOffset] ?? null;
    this.startContainer.insertBefore(newNode, ref);
  }

  public deleteContents(): void {
    if (this.collapsed) return;
    if (this.startContainer === this.endContainer && this.startContainer.nodeType === 3) {
      this.startContainer.deleteData(this.startOffset, this.endOffset - this.startOffset);
      this.endOffset = this.startOffset;
      return;
    }
    this.extractContents();
  }

  public extractContents(): TestDomNode {
    const frag = new TestDomNode(11, "#fragment");
    if (this.collapsed) return frag;
    if (this.startContainer === this.endContainer && this.startContainer.nodeType === 3) {
      const piece = this.startContainer.data.slice(this.startOffset, this.endOffset);
      this.startContainer.deleteData(this.startOffset, this.endOffset - this.startOffset);
      this.endOffset = this.startOffset;
      if (piece) frag.appendChild(new TestDomNode(3, piece));
      return frag;
    }
    if (this.startContainer.nodeType === 3 && this.endContainer.nodeType === 1) {
      const tailText = this.startContainer.data.slice(this.startOffset);
      this.startContainer.deleteData(this.startOffset, this.startContainer.data.length - this.startOffset);
      if (tailText) frag.appendChild(new TestDomNode(3, tailText));
      let nextSib = this.startContainer.nextSibling;
      while (nextSib && this.endContainer.contains(nextSib)) {
        const moving = nextSib;
        nextSib = nextSib.nextSibling;
        frag.appendChild(moving);
      }
    }
    this.collapse(true);
    return frag;
  }

  public getClientRects(): DOMRect[] {
    return [];
  }

  public toString(): string {
    if (this.startContainer === this.endContainer && this.startContainer.nodeType === 3) {
      return this.startContainer.data.slice(this.startOffset, this.endOffset);
    }
    const texts: string[] = [];
    const collect = (nd: TestDomNode): void => {
      if (nd.nodeType === 3) {
        if (!this.intersectsNode(nd)) return;
        const sIdx = nd === this.startContainer ? this.startOffset : 0;
        const eIdx = nd === this.endContainer ? this.endOffset : nd.data.length;
        texts.push(nd.data.slice(sIdx, eIdx));
        return;
      }
      if (nd.tagName === "BR" && this.intersectsNode(nd)) {
        texts.push("\n");
        return;
      }
      nd.childNodes.forEach(collect);
    };
    collect(this.commonAncestorContainer);
    return texts.join("");
  }
}

class TestSelection {
  private ranges: TestDomRange[] = [];

  public get rangeCount(): number {
    return this.ranges.length;
  }

  public get anchorNode(): TestDomNode | null {
    return this.ranges[0]?.startContainer ?? null;
  }

  public get focusOffset(): number {
    return this.ranges[0]?.endOffset ?? 0;
  }

  public getRangeAt(idx: number): TestDomRange {
    return this.ranges[idx];
  }

  public removeAllRanges(): void {
    this.ranges = [];
  }

  public addRange(rng: TestDomRange): void {
    this.ranges = [rng];
  }
}

function buildMockTreeWalker(root: TestDomNode): { nextNode: () => TestDomNode | null } {
  const list: TestDomNode[] = [];
  const walk = (cur: TestDomNode): void => {
    if (cur.nodeType === 3) list.push(cur);
    cur.childNodes.forEach(walk);
  };
  walk(root);
  let cursor = -1;
  return { nextNode: () => { cursor += 1; return list[cursor] ?? null; } };
}

function createDomEnvironment(): { body: TestDomNode; selection: TestSelection } {
  const head = new TestDomNode(1, "head");
  const body = new TestDomNode(1, "body");
  const selection = new TestSelection();
  const docObj = {
    head,
    body,
    documentElement: new TestDomNode(1, "html"),
    createElement: (tag: string) => new TestDomNode(1, tag),
    createTextNode: (txt: string) => new TestDomNode(3, txt),
    createDocumentFragment: () => new TestDomNode(11, "#fragment"),
    createRange: () => new TestDomRange(body),
    createTreeWalker: (root: TestDomNode) => buildMockTreeWalker(root),
    getElementById: (idVal: string) => body.querySelector(`#${idVal}`) ?? head.querySelector(`#${idVal}`),
    querySelector: (sel: string) => body.querySelector(sel) ?? head.querySelector(sel),
    querySelectorAll: (sel: string) => [...head.querySelectorAll(sel), ...body.querySelectorAll(sel)],
    contains: (nd: TestDomNode | null) => body.contains(nd) || head.contains(nd)
  };
  vi.stubGlobal("Node", TestDomNode);
  vi.stubGlobal("NodeFilter", { SHOW_TEXT: 4 });
  vi.stubGlobal("Range", TestDomRange);
  vi.stubGlobal("HTMLElement", TestDomNode);
  vi.stubGlobal("document", docObj);
  vi.stubGlobal("fetch", () => Promise.resolve({ ok: true, json: () => Promise.resolve({}) }));
  vi.stubGlobal("window", {
    document: docObj,
    getSelection: () => selection,
    getComputedStyle: (el: TestDomNode) => el.style,
    setTimeout: () => 1,
    clearTimeout: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined
  });
  return { body, selection };
}

function createEmptyDocxExportCtx(): DocxExportContext {
  return {
    rels: [],
    media: [],
    embeddings: [],
    comments: [],
    footnotes: new Map(),
    endnotes: new Map(),
    customXmlParts: [],
    signatureFiles: [],
    lists: [],
    nextRelSeq: 10,
    nextDocPrId: 1,
    nextBookmarkId: 1,
    nextRevisionId: 1
  };
}

describe("Round 14 (2B-2): Writer 查找替换、表格逻辑网格、修订追踪、PPTX 保真与四大矢量 PDF 门禁", () => {
  let domBody: TestDomNode;
  let domSel: TestSelection;

  beforeEach(() => {
    const env = createDomEnvironment();
    domBody = env.body;
    domSel = env.selection;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("R14-21: 通配符尾随 *、单独 *、孤立前导 @ 及零宽 Emoji 代理对步进准确", () => {
    const wildOpts = { ...createDefaultFindOptions(), isUseWildcards: true };
    const tailHits = findMatchSpansInText("foobar\nfoobaz", { ...wildOpts, queryText: "foo*" });
    expect(tailHits.map((sp) => sp.matchedText)).toEqual(["foobar", "foobaz"]);

    const starHits = findMatchSpansInText("alpha\nbeta", { ...wildOpts, queryText: "*" });
    expect(starHits.map((sp) => sp.matchedText)).toEqual(["alpha", "beta"]);

    const atHits = findMatchSpansInText("hello @team_lead\nnext", { ...wildOpts, queryText: "@team*" });
    expect(atHits.map((sp) => sp.matchedText)).toEqual(["@team_lead"]);
    expect(findMatchSpansInText("a @ b", { ...wildOpts, queryText: "@" })).toHaveLength(1);

    const emojiWild = findMatchSpansInText("前😀后🚀尾", {
      ...createDefaultFindOptions(),
      isIgnorePunct: true,
      queryText: "前后尾"
    });
    expect(emojiWild).toHaveLength(1);
    expect(emojiWild[0]?.matchedText).toBe("前😀后🚀尾");
  });

  it("R14-21: 单步替换含查找词推进不死循环，且 ^p 换行与带格式全部替换无偏移破坏", () => {
    const wrap = new TestDomNode(1, "div");
    const pageEl = new TestDomNode(1, "div");
    const para1 = new TestDomNode(1, "p");
    para1.appendChild(new TestDomNode(3, "foo and foo"));
    pageEl.appendChild(para1);
    wrap.appendChild(pageEl);
    domBody.appendChild(wrap);

    const panel = buildWriterFindReplacePanel(pageEl as unknown as HTMLElement, () => undefined);
    domBody.appendChild(panel as unknown as TestDomNode);
    openWriterFindBarAndFocus(pageEl as unknown as HTMLElement, "replace");

    const findInput = domBody.querySelector("#wo-writer-find-input")!;
    const replaceInput = domBody.querySelector("#wo-writer-replace-input")!;
    findInput.value = "foo";
    findInput.dispatchEvent({ type: "input" });
    replaceInput.value = "foobar";
    replaceInput.dispatchEvent({ type: "input" });

    const repOneBtn = domBody.querySelector("[data-object-name='btnReplace']")!;
    repOneBtn.click();
    expect(para1.textContent).toBe("foobar and foo");
    repOneBtn.click();
    expect(para1.textContent).toBe("foobar and foobar");

    para1.textContent = "foofoo";
    const boldBtn = domBody.querySelector("[data-object-name='btnRepFmtBold']");
    boldBtn?.click();
    findInput.value = "foo";
    findInput.dispatchEvent({ type: "input" });
    replaceInput.value = "A^lB";
    replaceInput.dispatchEvent({ type: "input" });

    const repAllBtn = domBody.querySelector("[data-object-name='btnReplaceAll']")!;
    repAllBtn.click();
    expect(para1.querySelectorAll("br")).toHaveLength(2);
    expect(para1.textContent).toBe("ABAB");

    para1.textContent = "foofoo";
    findInput.value = "foo";
    findInput.dispatchEvent({ type: "input" });
    replaceInput.value = "A^pB";
    replaceInput.dispatchEvent({ type: "input" });
    repAllBtn.click();
    expect(pageEl.querySelectorAll("p")).toHaveLength(3);
    expect(pageEl.textContent).toBe("ABAB");
  });

  it("R14-22: 表格逻辑网格含合并标题格删列不误删整表、删行下移锚点格、多行拆分不污染下行", () => {
    const pageEl = new TestDomNode(1, "div");
    const tableEl = new TestDomNode(1, "table");
    const tbody = new TestDomNode(1, "tbody");
    const headerTr = new TestDomNode(1, "tr");
    const mergedTitleTd = Object.assign(new TestDomNode(1, "td"), { colSpan: 4, textContent: "年度总表" });
    headerTr.appendChild(mergedTitleTd);
    const dataTr = new TestDomNode(1, "tr");
    for (const label of ["Q1", "Q2", "Q3", "Q4"]) {
      dataTr.appendChild(Object.assign(new TestDomNode(1, "td"), { textContent: label }));
    }
    tbody.append(headerTr, dataTr);
    tableEl.appendChild(tbody);
    pageEl.appendChild(tableEl);
    domBody.appendChild(pageEl);

    focusWriterObjectFromPageView(pageEl as unknown as HTMLElement, mergedTitleTd as unknown as HTMLElement);
    applyContextualObjectCommand(pageEl as unknown as HTMLElement, "deletecolumns");
    expect(pageEl.contains(tableEl)).toBe(true);
    expect(mergedTitleTd.colSpan).toBe(3);
    expect(dataTr.cells.map((cellItem) => cellItem.textContent)).toEqual(["Q2", "Q3", "Q4"]);

    dataTr.cells[0]!.rowSpan = 2;
    const extraTr = new TestDomNode(1, "tr");
    extraTr.append(
      Object.assign(new TestDomNode(1, "td"), { textContent: "R3C2" }),
      Object.assign(new TestDomNode(1, "td"), { textContent: "R3C3" })
    );
    tbody.appendChild(extraTr);
    focusWriterObjectFromPageView(pageEl as unknown as HTMLElement, dataTr.cells[1] as unknown as HTMLElement);
    applyContextualObjectCommand(pageEl as unknown as HTMLElement, "deleterows");
    expect(tableEl.rows).toHaveLength(2);
    expect(extraTr.cells[0]?.textContent).toBe("Q2");
    expect(extraTr.cells[0]?.rowSpan).toBe(1);
    expect(buildLogicalTableGridMap(tableEl as unknown as HTMLTableElement).colCount).toBe(3);
  });

  it("R14-22: 普通单元格多行拆分插入子行并扩展同行 rowSpan，严禁污染下方业务行", () => {
    const splitTbl = new TestDomNode(1, "table");
    const splitBody = new TestDomNode(1, "tbody");
    const r0 = new TestDomNode(1, "tr");
    const r0c0 = Object.assign(new TestDomNode(1, "td"), { textContent: "待拆" });
    const r0c1 = Object.assign(new TestDomNode(1, "td"), { textContent: "右邻" });
    r0.append(r0c0, r0c1);
    const r1 = new TestDomNode(1, "tr");
    r1.append(
      Object.assign(new TestDomNode(1, "td"), { textContent: "业务A" }),
      Object.assign(new TestDomNode(1, "td"), { textContent: "业务B" })
    );
    splitBody.append(r0, r1);
    splitTbl.appendChild(splitBody);

    splitTableCellIntoGrid(r0c0 as unknown as HTMLTableCellElement, 2, 3);
    expect(splitTbl.rows).toHaveLength(4);
    expect(r0c1.rowSpan).toBe(3);
    expect(r1.cells).toHaveLength(2);
    expect(r1.cells.map((cellItem) => cellItem.textContent)).toEqual(["业务A", "业务B"]);
  });

  it("R14-23: 修订同作者 <ins> 内退格不嵌套 <del>、跨碎片 offset=0 退格、normalize 与 xs:dateTime 合规", () => {
    const pageEl = new TestDomNode(1, "div");
    const para = new TestDomNode(1, "p");
    const baseText = new TestDomNode(3, "原稿");
    para.appendChild(baseText);
    pageEl.appendChild(para);
    domBody.appendChild(pageEl);

    forceEnableWriterTrackChanges(pageEl as unknown as HTMLElement, () => undefined);
    const rng = new TestDomRange(baseText);
    rng.setStart(baseText, 2);
    rng.collapse(true);
    domSel.addRange(rng);
    expect(applyWriterTrackedEdit(pageEl as unknown as HTMLElement, "insertText", "新词", () => undefined)).toBe(true);
    const insNode = para.querySelector("ins.wo-rev-ins")!;
    expect(insNode.dataset.revDate).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);

    const trailingFragText = new TestDomNode(3, "尾");
    para.appendChild(trailingFragText);
    const fragRng = new TestDomRange(trailingFragText);
    fragRng.setStart(trailingFragText, 0);
    fragRng.collapse(true);
    domSel.addRange(fragRng);
    expect(applyWriterTrackedEdit(pageEl as unknown as HTMLElement, "deleteContentBackward", null, () => undefined)).toBe(true);
    expect(insNode.textContent).toBe("新");
    expect(para.querySelectorAll("ins del")).toHaveLength(0);
    expect(applyWriterTrackedEdit(pageEl as unknown as HTMLElement, "deleteContentBackward", null, () => undefined)).toBe(true);
    expect(para.querySelectorAll("ins.wo-rev-ins")).toHaveLength(0);
    expect(para.querySelectorAll("del.wo-rev-del")).toHaveLength(0);

    para.insertBefore(Object.assign(new TestDomNode(1, "del"), { className: "wo-rev-del", textContent: "删" }), trailingFragText);
    acceptReviewerRevisions(pageEl as unknown as HTMLElement, "");
    applyUiReviewOrDocMapCommand(pageEl as unknown as HTMLElement, "acceptallchanges", () => undefined);
    expect(para.childNodes.filter((ch) => ch.nodeType === 3)).toHaveLength(1);
    expect(para.textContent).toBe("原稿尾");
  });

  it("R14-23: 空修订块拒绝后自动补齐 <br/> 且 DocxInlineExporter 输出严格 xs:dateTime", () => {
    const pageEl = new TestDomNode(1, "div");
    const insOnlyPara = new TestDomNode(1, "p");
    const tempIns = Object.assign(new TestDomNode(1, "ins"), { className: "wo-rev-ins", textContent: "全段新增" });
    tempIns.dataset.revAuthor = "李四";
    insOnlyPara.appendChild(tempIns);
    pageEl.appendChild(insOnlyPara);
    rejectReviewerRevisions(pageEl as unknown as HTMLElement, "李四");
    expect(insOnlyPara.querySelectorAll("br")).toHaveLength(1);

    const xmlOut = serializeInlineNodesToXml(
      parseHtmlToLiteRoot('<ins class="wo-rev-ins" data-rev-author="张三" data-rev-date="2026-11-25" data-rev-time="09:15">补丁</ins><del class="wo-rev-del" data-rev-date="2026-11-25T01:32:25Z">旧字</del>').childNodes,
      createBaseRunStyle(),
      createEmptyDocxExportCtx()
    );
    expect(xmlOut).toContain('w:date="2026-11-25T09:15:00Z"');
    expect(xmlOut).toContain('w:date="2026-11-25T01:32:25Z"');
  });

  it("R14-24 & R14-25: WPP 多行备注 textarea 与 PPTX XML1.0 控制字符清洗、占位符及母版背景", async () => {
    setWppSlideMasterConfig({ ...getWppSlideMasterConfig(), themeBgColor: "#f8fafc" });
    const slides: WppSlideData[] = [
      {
        slideId: "s-1",
        headline: "标题\x00\x07\uD800火箭🚀",
        subtitle: "副标题\x0B\uFFFF正常",
        bullets: ["要点一\x1F"],
        speakerNotes: "第一行备注\n第二行备注\n第三行备注",
        layoutType: "titleAndContent"
      },
      {
        slideId: "s-2",
        headline: "透明背景页",
        subtitle: "",
        bullets: [],
        speakerNotes: "",
        themeBgColor: "#1e293bcc",
        layoutType: "titleOnly"
      }
    ];
    const canvasDom = renderWppPresentationCanvas(slides, 0, () => undefined);
    domBody.appendChild(canvasDom as unknown as TestDomNode);
    const notesEl = domBody.querySelector("#wo-wpp-notes-input")!;
    expect(notesEl.tagName).toBe("TEXTAREA");
    expect(notesEl.value).toBe("第一行备注\n第二行备注\n第三行备注");

    const zipMap = await decodeZipArchive(exportWppSlidesToPptxBytes(slides));
    const dec = new TextDecoder("utf-8");
    const slide1Xml = dec.decode(zipMap.get("ppt/slides/slide1.xml")!);
    const slide2Xml = dec.decode(zipMap.get("ppt/slides/slide2.xml")!);
    const notes1Xml = dec.decode(zipMap.get("ppt/notesSlides/notesSlide1.xml")!);
    expect(/[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/.test(slide1Xml)).toBe(false);
    expect(slide1Xml).toContain("🚀");
    expect(slide1Xml).not.toContain("<p:bg>");
    expect(slide2Xml).toContain("<a:alpha");
    expect(notes1Xml).toContain('<p:nvPr><p:ph type="body" idx="1"/></p:nvPr>');
    expect(zipMap.has("ppt/notesSlides/_rels/notesSlide1.xml.rels")).toBe(true);
  });

  it("R14-25: PPTX 导入仅按显式 .rels 解析防跨页串台，保留负坐标与连接线/组合变换且不误采自由样式", async () => {
    const enc = new TextEncoder();
    const sparseZip = encodeZipStoreArchive([
      { fileName: "ppt/presentation.xml", content: enc.encode('<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/></p:sldIdLst><p:sldSz cx="9144000" cy="5143500"/></p:presentation>') },
      { fileName: "ppt/_rels/presentation.xml.rels", content: enc.encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="slide" Target="slides/slide1.xml"/><Relationship Id="rId2" Type="slide" Target="slides/slide2.xml"/></Relationships>') },
      { fileName: "ppt/slides/slide1.xml", content: enc.encode('<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="Title 1"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Page1</a:t></a:r></a:p></p:txBody></p:sp><p:sp><p:nvSpPr><p:cNvPr id="9" name="FreeShape_1"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="-190500" y="-95250"/><a:ext cx="952500" cy="571500"/></a:xfrm></p:spPr><p:txBody><a:p><a:r><a:rPr b="1"><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></a:rPr><a:t>Badge</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>') },
      { fileName: "ppt/slides/_rels/slide1.xml.rels", content: enc.encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>') },
      { fileName: "ppt/slides/slide2.xml", content: enc.encode('<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="Title 1"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Page2</a:t></a:r></a:p></p:txBody></p:sp><p:cxnSp><p:nvCxnSpPr><p:cNvPr id="11" name="Line 1"/><p:cNvCxnSpPr/><p:nvPr/></p:nvCxnSpPr><p:spPr><a:xfrm><a:off x="952500" y="952500"/><a:ext cx="1905000" cy="0"/></a:xfrm><a:ln><a:solidFill><a:srgbClr val="2563EB"/></a:solidFill></a:ln></p:spPr></p:cxnSp><p:grpSp><p:nvGrpSpPr><p:cNvPr id="12" name="Group 1"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm rot="5400000"><a:off x="952500" y="952500"/><a:ext cx="1905000" cy="952500"/><a:chOff x="0" y="0"/><a:chExt cx="952500" cy="476250"/></a:xfrm></p:grpSpPr><p:sp><p:nvSpPr><p:cNvPr id="13" name="ChildBox"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="476250" cy="476250"/></a:xfrm></p:spPr><p:txBody><a:p><a:r><a:t>Grouped</a:t></a:r></a:p></p:txBody></p:sp></p:grpSp></p:spTree></p:cSld></p:sld>') },
      { fileName: "ppt/slides/_rels/slide2.xml.rels", content: enc.encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/></Relationships>') },
      { fileName: "ppt/notesSlides/notesSlide1.xml", content: enc.encode('<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="Notes"/><p:cNvSpPr/><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>P2专属第一行</a:t></a:r></a:p><a:p><a:r><a:t>P2专属第二行</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>') }
    ]);
    const imported = await importPptxBytesToWppSlides(sparseZip);
    expect(imported[0]?.speakerNotes).toBe("");
    expect(imported[0]?.textColor).toBeUndefined();
    expect(imported[0]?.stageLayers?.[0]?.leftPx).toBe(-20);
    expect(imported[0]?.stageLayers?.[0]?.topPx).toBe(-10);
    expect(imported[1]?.speakerNotes).toBe("P2专属第一行\nP2专属第二行");
    expect(imported[1]?.stageLayers).toHaveLength(2);
    expect(imported[1]?.stageLayers?.[0]?.borderHex).toBe("#2563eb");
    expect(imported[1]?.stageLayers?.[1]?.rotationDeg).toBe(90);
    expect(imported[1]?.stageLayers?.[1]?.widthPx).toBe(100);
  });

  it("R14-26: TypoAtomizer 计入缩放字间距，WPP 与 PDF 矢量导出超长 URL 折行、旋转矩阵与自动续页", () => {
    const mockMeasurer: TypoTextMeasurer = {
      measureAdvanceTw: (txt, _face, sizeTw) => Array.from(txt).length * (sizeTw * 0.5),
      measureExtentsTw: (_face, sizeTw) => ({ ascentTw: sizeTw * 0.8, descentTw: sizeTw * 0.2 }),
      measureLayoutExtentsTw: (_face, sizeTw) => ({ ascentTw: sizeTw * 0.8, descentTw: sizeTw * 0.2, externalLeadingTw: 0, isCjkFont: true })
    };
    const longUrl = `https://docs.office.example.com/${"segment".repeat(22)}`;
    const scaledPara: TypoParagraph = {
      runs: [{ text: longUrl, props: { ...NORMAL_RUN_PROPS, fontSizeHalfPt: 24, charScaleX: 2, letterSpacingTw: 40 } }],
      props: { ...NORMAL_PARAGRAPH_PROPS },
      markProps: { ...NORMAL_RUN_PROPS }
    };
    const atoms = buildTypoAtoms(scaledPara, mockMeasurer, { kinsoku: DEFAULT_KINSOKU, compressPunctuation: false });
    const splitPair = splitAtomToFit(atoms[0]!, 2400, mockMeasurer);
    expect(splitPair).not.toBeNull();
    expect(splitPair![0].advanceTw).toBeLessThanOrEqual(2400);
    expect(splitPair![0].text.length).toBeLessThan(12);

    const wppPdf = new TextDecoder("latin1").decode(
      exportWppSlidesToVectorPdfBytes([{
        slideId: "pdf-1",
        headline: `发布🚀与生僻字𠀀\uD800\x03`,
        subtitle: longUrl,
        bullets: [longUrl],
        speakerNotes: "",
        stageLayers: [{ layerId: "rot-1", layerKind: "shape", leftPx: 120, topPx: 140, widthPx: 180, heightPx: 80, rotationDeg: 45, fillHex: "#dbeafe", textContent: longUrl }]
      }])
    );
    expect(wppPdf).toContain("<D83DDE80> <D83DDE80>");
    expect(wppPdf).toContain("<D840DC00> <D840DC00>");
    expect(wppPdf).not.toContain("<D83D> <D83D>");
    expect(wppPdf).toContain("0.7071 -0.7071 0.7071 0.7071");
    expect(Array.from(wppPdf.matchAll(/Tj ET/g)).length).toBeGreaterThanOrEqual(6);

    expect(encodePdfUtf16BeHex("中文🚀")).toBe("<4E2D6587D83DDE80>");
    const manyLines = Array.from({ length: 65 }, (_unused, idx) => `第${idx + 1}行🚀 ${longUrl}`);
    const pdfModel: PdfPageModel[] = [{ pageTitle: "长文档测试𠀀", bodyHtml: "", plainParagraphs: manyLines, tableRows: [], strokes: [] }];
    const pdfRaw = new TextDecoder("latin1").decode(serializePagesSubsetToPdf14Bytes(pdfModel, 0, "", false));
    expect(pdfRaw).not.toContain("<FEFF");
    expect(pdfRaw).toContain("<D83DDE80> <D83DDE80>");
    expect(Array.from(pdfRaw.matchAll(/\/Type \/Page\b/g)).length).toBeGreaterThanOrEqual(3);
    expect(pdfRaw).not.toContain(" 36 Td ");

    const compactRaw = new TextDecoder("latin1").decode(serializeCompressedPdf14Bytes(pdfModel, 0, "").compactBytes);
    expect(compactRaw).toContain("<D83DDE80> <D83DDE80>");
    expect(Array.from(compactRaw.matchAll(/\/Type\/Page\b/g)).length).toBeGreaterThanOrEqual(3);
  });

  it("R14-26: Writer 与 ET 矢量 PDF 补充平面 Emoji 与扩展 B 生僻字 4 字节 CMap 映射无孤立代理项", () => {
    const mockMeasurer: TypoTextMeasurer = {
      measureAdvanceTw: (txt, _face, sizeTw) => Array.from(txt).length * (sizeTw * 0.5),
      measureExtentsTw: (_face, sizeTw) => ({ ascentTw: sizeTw * 0.8, descentTw: sizeTw * 0.2 }),
      measureLayoutExtentsTw: (_face, sizeTw) => ({ ascentTw: sizeTw * 0.8, descentTw: sizeTw * 0.2, externalLeadingTw: 0, isCjkFont: true })
    };
    const typoEnv = {
      section: { pageWidthTw: 11906, pageHeightTw: 16838, marginTopTw: 1440, marginBottomTw: 1440, marginLeftTw: 1800, marginRightTw: 1800, gutterTw: 0, colSpaceTw: 720, headerTw: 851, footerTw: 992, docGrid: { type: "lines" as const, linePitchTw: 312, charSpace: 0 } },
      settings: { ...NORMAL_DOTM_SETTINGS },
      kinsokuRules: DEFAULT_KINSOKU,
      measurer: mockMeasurer,
      columnWidthTw: 8306
    };
    const emojiPara: TypoParagraph = {
      runs: [{ text: "正文🚀生僻字𠀀", props: { ...NORMAL_RUN_PROPS } }],
      props: { ...NORMAL_PARAGRAPH_PROPS },
      markProps: { ...NORMAL_RUN_PROPS }
    };
    const typoPages = paginateTypoFlow([{ kind: "paragraph", paragraph: emojiPara }], typoEnv);
    const typoPdf = new TextDecoder("latin1").decode(
      exportTypoPagesToVectorPdfBytes(typoPages, typoEnv, { headerText: "", footerTemplate: "", headerBottomRule: false, watermarkText: "", showCropMarks: false })
    );
    expect(typoPdf).toContain("<D83DDE80> <D83DDE80>");
    expect(typoPdf).toContain("<D840DC00> <D840DC00>");

    const etState = createInitialEtState();
    etState.sheets[0]!.cells.A1 = "报表🚀𠀀";
    const etPdf = new TextDecoder("latin1").decode(exportEtStateToVectorPdfBytes(etState));
    expect(etPdf).toContain("<D83DDE80> <D83DDE80>");
    expect(etPdf).toContain("<D840DC00> <D840DC00>");
    expect(etPdf).not.toContain("<D83D> <D83D>");
  });

  it("质量门禁：2B-2 独占负责的全部 15 个生产文件满足单函数 <= 40 行、零 any、零空 catch、零非法单字母变量", async () => {
    const fsSpec = "node:fs";
    const pathSpec = "node:path";
    const fsMod = (await import(/* @vite-ignore */ fsSpec)) as { readFileSync: (filePath: string, enc: string) => string };
    const pathMod = (await import(/* @vite-ignore */ pathSpec)) as { resolve: (...parts: string[]) => string };
    const scopedFiles = [
      "src/engines/WriterFindReplaceEngine.ts",
      "src/engines/FindReplaceQueryEngine.ts",
      "src/engines/WriterObjectAndTableEngine.ts",
      "src/engines/WriterTableToolsDialogs.ts",
      "src/engines/WriterReviewAndOutlineEngine.ts",
      "src/engines/WriterReviewFilterEngine.ts",
      "src/engines/docx/DocxInlineExporter.ts",
      "src/engines/WppPresentationCanvas.ts",
      "src/engines/PptxCodec.ts",
      "src/engines/WppVectorPdfAndShowExtras.ts",
      "src/engines/PdfAdvancedToolsEngine.ts",
      "src/engines/PdfContextMeasureAndOverlays.ts",
      "src/engines/typo/TypoVectorPdfExporter.ts",
      "src/engines/EtPrintAndVectorPdfEngine.ts",
      "src/engines/typo/TypoAtomizer.ts"
    ];
    const violations: string[] = [];
    for (const relPath of scopedFiles) {
      const sourceText = fsMod.readFileSync(pathMod.resolve(relPath), "utf8");
      const lines = sourceText.split(/\r?\n/);
      const sf = ts.createSourceFile(relPath, sourceText, ts.ScriptTarget.ES2022, true);
      const visit = (node: ts.Node): void => {
        if (node.kind === ts.SyntaxKind.AnyKeyword) {
          violations.push(`${relPath}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1} any`);
        }
        if (ts.isCatchClause(node) && node.block.statements.length === 0) {
          violations.push(`${relPath}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1} empty catch`);
        }
        if (
          (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node) || ts.isConstructorDeclaration(node) || ts.isArrowFunction(node) || ts.isFunctionExpression(node)) &&
          node.body &&
          ts.isBlock(node.body)
        ) {
          const sLine = sf.getLineAndCharacterOfPosition(node.body.getStart(sf)).line;
          const eLine = sf.getLineAndCharacterOfPosition(node.body.getEnd()).line;
          let eff = 0;
          for (let idx = sLine + 1; idx < eLine; idx += 1) {
            const trimmed = (lines[idx] ?? "").trim();
            if (trimmed && !trimmed.startsWith("//") && !trimmed.startsWith("/*") && !trimmed.startsWith("*")) eff += 1;
          }
          if (eff > 40) violations.push(`${relPath}:${sLine + 1} fn effective lines ${eff} > 40`);
        }
        if ((ts.isVariableDeclaration(node) || ts.isParameter(node)) && ts.isIdentifier(node.name)) {
          const ident = node.name.text;
          if (ident.length === 1 && ident !== "i" && ident !== "j" && ident !== "k") {
            violations.push(`${relPath}:${sf.getLineAndCharacterOfPosition(node.name.getStart(sf)).line + 1} 1-char '${ident}'`);
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }
    expect(violations).toEqual([]);
  });
});
