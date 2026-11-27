import ts from "typescript";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EditorPolicyGuard } from "../../docspace/editorWatermarkAndGuards";
import type { EditorPermissions } from "../../docspace/types";
import { exportWriterDocToDocxBytes, importDocxBytesToWriterDoc } from "../DocxCodec";
import {
  renderWoWriterCanvas,
  setWriterCanvasTrackChangesOn,
  setWriterViewMode
} from "../WoWriterCanvas";
import { openNonDestructiveCommentDialog } from "../WriterBookmarkAndCommentDialogs";
import { resetDocProtectionState } from "../WriterDocProtectionPane";
import {
  buildIndexedDomText,
  buildWriterFindReplacePanel,
  openWriterFindBarAndFocus,
  setWriterFindTrackChangesOverride
} from "../WriterFindReplaceEngine";
import { decodeZipArchive, encodeZipStoreArchive } from "../ZipArchiveCodec";
import { buildCommentsExtendedXml, buildCommentsXml, buildSectPrXml, createDefaultDocxSection } from "../docx/DocxAuxPartsCodec";
import { NS_WORD_MAIN } from "../docx/DocxTypes";

const ROUND17_OWNED_FILES: ReadonlyArray<string> = [
  "src/engines/docx/DocxTypes.ts",
  "src/engines/docx/DocxInlineImporter.ts",
  "src/engines/docx/DocxAuxPartsCodec.ts",
  "src/engines/docx/DocxInlineExporter.ts",
  "src/engines/docx/DocxBlockExporter.ts",
  "src/engines/docx/DocxBlockImporter.ts",
  "src/engines/WriterTocDialog.ts",
  "src/engines/WriterBookmarkAndCommentDialogs.ts",
  "src/engines/WriterSelectionEngine.ts",
  "src/engines/WriterFindReplaceEngine.ts",
  "src/engines/WoWriterCanvas.ts",
  "src/engines/__tests__/Round17DocxStructureAndFindReplace.test.ts"
];

const VOID_TAGS = new Set(["img", "input", "br", "hr", "col", "meta", "link", "source"]);

function countEffectiveBodyLines(sourceFile: ts.SourceFile, bodyNode: ts.Node): number {
  const rawSlice = sourceFile.text.slice(bodyNode.getStart(sourceFile), bodyNode.getEnd());
  return rawSlice
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split(/\r?\n/)
    .map((line) => line.replace(/\/\/.*$/, "").trim())
    .filter((line) => line.length > 0 && line !== "{" && line !== "}" && line !== "};" && line !== "});" && line !== "},")
    .length;
}

function checkForbiddenIdentAndNativeDialog(
  sourceFile: ts.SourceFile,
  relPath: string,
  node: ts.Node,
  issues: string[]
): void {
  const checkBinding = (bindingNode: ts.BindingName | undefined): void => {
    if (bindingNode && ts.isIdentifier(bindingNode) && bindingNode.text.length === 1 && !["i", "j", "k"].includes(bindingNode.text)) {
      const lineNo = sourceFile.getLineAndCharacterOfPosition(bindingNode.getStart(sourceFile)).line + 1;
      issues.push(`${relPath}:${lineNo} forbidden single-letter identifier '${bindingNode.text}'`);
    }
  };
  if (ts.isVariableDeclaration(node) || ts.isParameter(node)) checkBinding(node.name);
  if (ts.isCallExpression(node)) {
    const exprText = node.expression.getText(sourceFile);
    if (/^(?:window\.)?(?:prompt|confirm|alert)$/.test(exprText)) {
      const lineNo = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
      issues.push(`${relPath}:${lineNo} forbidden native dialog '${exprText}'`);
    }
  }
}

function auditFileAstQuality(relPath: string): string[] {
  const fullPath = `${ts.sys.getCurrentDirectory()}/${relPath}`;
  const sourceText = ts.sys.readFile(fullPath, "utf8") ?? "";
  if (!sourceText) return [`${relPath}: unreadable`];
  const sourceFile = ts.createSourceFile(fullPath, sourceText, ts.ScriptTarget.Latest, true);
  const issues: string[] = [];
  const visitNode = (node: ts.Node): void => {
    if (node.kind === ts.SyntaxKind.AnyKeyword) {
      const lineNo = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
      issues.push(`${relPath}:${lineNo} forbidden 'any'`);
    }
    if (ts.isCatchClause(node) && node.block.statements.length === 0) {
      const lineNo = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
      issues.push(`${relPath}:${lineNo} empty catch`);
    }
    checkForbiddenIdentAndNativeDialog(sourceFile, relPath, node, issues);
    const isFuncLike =
      ts.isFunctionDeclaration(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isConstructorDeclaration(node) ||
      ts.isArrowFunction(node) ||
      ts.isFunctionExpression(node);
    if (isFuncLike && node.body) {
      const effLines = countEffectiveBodyLines(sourceFile, node.body);
      if (effLines > 40) {
        const lineNo = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
        issues.push(`${relPath}:${lineNo} function body ${effLines} lines > 40`);
      }
    }
    ts.forEachChild(node, visitNode);
  };
  visitNode(sourceFile);
  return issues;
}

function camelToDataAttr(camelKey: string): string {
  return `data-${camelKey.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`;
}

function dataAttrToCamel(dataAttr: string): string {
  return dataAttr.slice(5).replace(/-([a-z])/g, (_all, letter: string) => letter.toUpperCase());
}

function createDatasetProxy(attrs: Map<string, string>): Record<string, string | undefined> {
  return new Proxy({} as Record<string, string | undefined>, {
    get(_target, propName: string) {
      return typeof propName === "string" ? attrs.get(camelToDataAttr(propName)) : undefined;
    },
    set(_target, propName: string, nextVal: string | undefined) {
      const attrKey = camelToDataAttr(propName);
      if (nextVal === undefined) attrs.delete(attrKey);
      else attrs.set(attrKey, String(nextVal));
      return true;
    },
    deleteProperty(_target, propName: string) {
      attrs.delete(camelToDataAttr(propName));
      return true;
    },
    ownKeys() {
      return Array.from(attrs.keys()).filter((keyName) => keyName.startsWith("data-")).map(dataAttrToCamel);
    },
    getOwnPropertyDescriptor(_target, propName: string) {
      const attrKey = typeof propName === "string" ? camelToDataAttr(propName) : "";
      if (!attrKey || !attrs.has(attrKey)) return undefined;
      return { configurable: true, enumerable: true, value: attrs.get(attrKey) };
    }
  });
}

function createStyleProxy(store: Map<string, string>): Record<string, unknown> {
  return new Proxy(store, {
    get(target, propName: string) {
      if (propName === "setProperty") return (keyName: string, valStr: string) => target.set(keyName, valStr);
      if (propName === "getPropertyValue") return (keyName: string) => target.get(keyName) ?? "";
      if (propName === "removeProperty") return (keyName: string) => target.delete(keyName);
      if (propName === "cssText") return Array.from(target.entries()).map(([keyName, valStr]) => `${keyName}:${valStr}`).join(";");
      const kebab = propName.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
      return target.get(kebab) ?? target.get(propName) ?? "";
    },
    set(target, propName: string, valStr: string) {
      if (propName === "cssText") {
        target.clear();
        for (const chunk of String(valStr).split(";")) {
          const colonIdx = chunk.indexOf(":");
          if (colonIdx > 0) target.set(chunk.slice(0, colonIdx).trim(), chunk.slice(colonIdx + 1).trim());
        }
        return true;
      }
      target.set(propName.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`), String(valStr));
      return true;
    }
  }) as unknown as Record<string, unknown>;
}

function matchesSimpleSelector(node: LiteTestNode, compound: string): boolean {
  const clean = compound.replace(/\\(.)/g, "$1").trim();
  if (!clean || node.nodeType !== 1) return false;
  if (clean === "*") return true;
  const tagMatch = clean.match(/^[a-zA-Z0-9_-]+/);
  if (tagMatch && node.tagName.toLowerCase() !== tagMatch[0]!.toLowerCase()) return false;
  for (const idMatch of clean.matchAll(/#([a-zA-Z0-9_-]+)/g)) {
    if (node.id !== idMatch[1]) return false;
  }
  for (const clsMatch of clean.matchAll(/\.([a-zA-Z0-9_-]+)/g)) {
    if (!node.classList.contains(clsMatch[1]!)) return false;
  }
  for (const attrMatch of clean.matchAll(/\[([a-zA-Z0-9_:-]+)(?:(\^=|=)['"]?([^'"\]]*)['"]?)?\]/g)) {
    const actualVal = node.getAttribute(attrMatch[1]!);
    if (actualVal === null) return false;
    if (attrMatch[2] === "=" && actualVal !== attrMatch[3]) return false;
    if (attrMatch[2] === "^=" && !actualVal.startsWith(attrMatch[3] ?? "")) return false;
  }
  return true;
}

function matchesSelectorChain(node: LiteTestNode, chainText: string): boolean {
  const segments = chainText.trim().split(/\s+/).filter(Boolean);
  if (segments.length === 0 || !matchesSimpleSelector(node, segments[segments.length - 1]!)) return false;
  let ancCursor = node.parentElement;
  for (let i = segments.length - 2; i >= 0; i -= 1) {
    while (ancCursor && !matchesSimpleSelector(ancCursor, segments[i]!)) {
      ancCursor = ancCursor.parentElement;
    }
    if (!ancCursor) return false;
    ancCursor = ancCursor.parentElement;
  }
  return true;
}

function decodeHtmlEntities(raw: string): string {
  return raw.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

function parseAttrsIntoNode(target: LiteTestNode, attrStr: string): void {
  const pattern = /([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  for (let matchRes = pattern.exec(attrStr); matchRes !== null; matchRes = pattern.exec(attrStr)) {
    target.setAttribute(matchRes[1]!, decodeHtmlEntities(matchRes[2] ?? matchRes[3] ?? matchRes[4] ?? ""));
  }
}

function parseHtmlIntoTestDom(rootNode: LiteTestNode, htmlText: string): void {
  const stack: LiteTestNode[] = [rootNode];
  const regex = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9-]+)\s*>|<([a-zA-Z0-9-]+)((?:\s+(?:"[^"]*"|'[^']*'|[^>"'/])+)*)\s*(\/?)>|([^<]+)/g;
  for (let tok = regex.exec(htmlText); tok !== null; tok = regex.exec(htmlText)) {
    const top = stack[stack.length - 1] ?? rootNode;
    if (tok[1]) {
      if (stack.length > 1) stack.pop();
    } else if (tok[2]) {
      const lowerTag = tok[2].toLowerCase();
      const el = new LiteTestNode(lowerTag);
      if (tok[3]) parseAttrsIntoNode(el, tok[3]);
      top.appendChild(el);
      if (!tok[4] && !VOID_TAGS.has(lowerTag)) stack.push(el);
    } else if (tok[5]) {
      const txtNode = new LiteTestNode("#text");
      txtNode.nodeType = 3;
      txtNode.data = decodeHtmlEntities(tok[5]);
      top.appendChild(txtNode);
    }
  }
}

function serializeTestNode(node: LiteTestNode): string {
  if (node.nodeType === 3) {
    return node.data.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }
  if (node.nodeType === 11) {
    return node.childNodes.map((ch) => serializeTestNode(ch)).join("");
  }
  const tag = node.tagName.toLowerCase();
  const attrList = node.serializeAttrs();
  const suffix = attrList.length > 0 ? ` ${attrList.join(" ")}` : "";
  if (VOID_TAGS.has(tag)) return `<${tag}${suffix}>`;
  return `<${tag}${suffix}>${node.childNodes.map((ch) => serializeTestNode(ch)).join("")}</${tag}>`;
}

class LiteDomBase {
  public static readonly ELEMENT_NODE = 1;
  public static readonly TEXT_NODE = 3;
}

class LiteTestNode extends LiteDomBase {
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
  public isConnected = true;
  public contentEditable = "inherit";
  public parentNode: LiteTestNode | null = null;
  public parentElement: LiteTestNode | null = null;
  public childNodes: LiteTestNode[] = [];
  public readonly attrs = new Map<string, string>();
  public readonly styleMap = new Map<string, string>();
  private readonly styleProxy: Record<string, unknown>;
  public readonly dataset: Record<string, string | undefined>;
  private readonly listeners = new Map<string, Array<(ev: Record<string, unknown>) => void>>();

  public readonly classList = {
    add: (...tokens: string[]): void => {
      const setObj = new Set(this.className.split(/\s+/).filter(Boolean));
      tokens.forEach((tok) => setObj.add(tok));
      this.className = Array.from(setObj).join(" ");
    },
    remove: (...tokens: string[]): void => {
      const drop = new Set(tokens);
      this.className = this.className.split(/\s+/).filter((tok) => tok && !drop.has(tok)).join(" ");
    },
    contains: (tok: string): boolean => this.className.split(/\s+/).includes(tok),
    toggle: (tok: string, force?: boolean): boolean => {
      const next = force ?? !this.classList.contains(tok);
      if (next) this.classList.add(tok);
      else this.classList.remove(tok);
      return next;
    }
  };

  public constructor(tag: string) {
    super();
    this.tagName = tag.toUpperCase();
    this.styleProxy = createStyleProxy(this.styleMap);
    this.dataset = createDatasetProxy(this.attrs);
  }

  public get style(): Record<string, unknown> {
    return this.styleProxy;
  }

  public set style(rawStyle: unknown) {
    if (typeof rawStyle === "string") {
      (this.styleProxy as { cssText: string }).cssText = rawStyle;
    }
  }

  public get children(): LiteTestNode[] {
    return this.childNodes.filter((ch) => ch.nodeType === 1);
  }

  public get firstChild(): LiteTestNode | null {
    return this.childNodes[0] ?? null;
  }

  public get lastChild(): LiteTestNode | null {
    return this.childNodes[this.childNodes.length - 1] ?? null;
  }

  public get nextSibling(): LiteTestNode | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null;
  }

  public get nodeValue(): string | null {
    return this.nodeType === 3 ? this.data : null;
  }

  public set nodeValue(val: string | null) {
    if (this.nodeType === 3) this.data = val ?? "";
  }

  public get textContent(): string {
    if (this.nodeType === 3) return this.data;
    return this.childNodes.map((ch) => ch.textContent).join("");
  }

  public set textContent(val: string) {
    if (this.nodeType === 3) {
      this.data = val;
      return;
    }
    this.childNodes = [];
    if (val) {
      const txt = new LiteTestNode("#text");
      txt.nodeType = 3;
      txt.data = val;
      this.appendChild(txt);
    }
  }

  public get innerText(): string {
    return this.textContent;
  }

  public get innerHTML(): string {
    return this.childNodes.map((ch) => serializeTestNode(ch)).join("");
  }

  public set innerHTML(htmlStr: string) {
    this.childNodes = [];
    if (htmlStr) parseHtmlIntoTestDom(this, htmlStr);
  }

  public setAttribute(attrName: string, attrVal: string): void {
    this.attrs.set(attrName, attrVal);
    if (attrName === "id") this.id = attrVal;
    else if (attrName === "class") this.className = attrVal;
    else if (attrName === "style") (this.style as { cssText: string }).cssText = attrVal;
    else if (attrName.toLowerCase() === "contenteditable") this.contentEditable = attrVal;
  }

  public getAttribute(attrName: string): string | null {
    if (attrName === "id" && this.id) return this.id;
    if (attrName === "class" && this.className) return this.className;
    if (attrName === "style" && this.styleMap.size > 0) return String(this.style.cssText);
    return this.attrs.get(attrName) ?? null;
  }

  public hasAttribute(attrName: string): boolean {
    return this.getAttribute(attrName) !== null;
  }

  public removeAttribute(attrName: string): void {
    this.attrs.delete(attrName);
    if (attrName === "id") this.id = "";
    if (attrName === "class") this.className = "";
  }

  public serializeAttrs(): string[] {
    const out: string[] = [];
    if (this.id) out.push(`id="${this.id}"`);
    if (this.className) out.push(`class="${this.className}"`);
    for (const [keyName, valStr] of this.attrs.entries()) {
      if (keyName === "id" || keyName === "class" || keyName === "style") continue;
      out.push(`${keyName}="${valStr.replace(/"/g, "&quot;")}"`);
    }
    const cssStr = String(this.style.cssText ?? "");
    if (cssStr) out.push(`style="${cssStr}"`);
    return out;
  }

  public appendChild<T extends LiteTestNode>(child: T): T {
    if (child.nodeType === 11) {
      for (const sub of [...child.childNodes]) this.appendChild(sub);
      return child;
    }
    child.remove();
    child.parentNode = this;
    child.parentElement = this.nodeType === 1 ? this : null;
    this.childNodes.push(child);
    return child;
  }

  public append(...items: Array<LiteTestNode | string>): void {
    for (const item of items) {
      if (typeof item === "string") {
        const txt = new LiteTestNode("#text");
        txt.nodeType = 3;
        txt.data = item;
        this.appendChild(txt);
      } else {
        this.appendChild(item);
      }
    }
  }

  public insertBefore<T extends LiteTestNode>(newNode: T, refNode: LiteTestNode | null): T {
    if (!refNode) return this.appendChild(newNode);
    if (newNode.nodeType === 11) {
      for (const sub of [...newNode.childNodes]) this.insertBefore(sub, refNode);
      return newNode;
    }
    newNode.remove();
    const refIdx = this.childNodes.indexOf(refNode);
    newNode.parentNode = this;
    newNode.parentElement = this.nodeType === 1 ? this : null;
    if (refIdx < 0) this.childNodes.push(newNode);
    else this.childNodes.splice(refIdx, 0, newNode);
    return newNode;
  }

  public replaceWith(...nodes: LiteTestNode[]): void {
    const parent = this.parentNode;
    if (!parent) return;
    for (const item of nodes) parent.insertBefore(item, this);
    this.remove();
  }

  public replaceChildren(...nodes: LiteTestNode[]): void {
    this.childNodes = [];
    this.append(...nodes);
  }

  public remove(): void {
    if (!this.parentNode) return;
    const idx = this.parentNode.childNodes.indexOf(this);
    if (idx >= 0) this.parentNode.childNodes.splice(idx, 1);
    this.parentNode = null;
    this.parentElement = null;
  }

  public splitText(offset: number): LiteTestNode {
    const tail = new LiteTestNode("#text");
    tail.nodeType = 3;
    tail.data = this.data.slice(offset);
    this.data = this.data.slice(0, offset);
    if (this.parentNode) this.parentNode.insertBefore(tail, this.nextSibling);
    return tail;
  }

  public deleteData(offset: number, count: number): void {
    this.data = this.data.slice(0, offset) + this.data.slice(offset + count);
  }

  public cloneNode(deep = false): LiteTestNode {
    const copy = new LiteTestNode(this.tagName.toLowerCase());
    copy.nodeType = this.nodeType;
    copy.id = this.id;
    copy.className = this.className;
    copy.data = this.data;
    for (const [attrKey, attrVal] of this.attrs.entries()) copy.attrs.set(attrKey, attrVal);
    for (const [stKey, stVal] of this.styleMap.entries()) copy.styleMap.set(stKey, stVal);
    if (deep) {
      for (const ch of this.childNodes) copy.appendChild(ch.cloneNode(true));
    }
    return copy;
  }

  public contains(other: LiteTestNode | null): boolean {
    for (let cur = other; cur !== null; cur = cur.parentNode) {
      if (cur === this) return true;
    }
    return false;
  }

  public matches(selector: string): boolean {
    return selector.split(",").some((part) => matchesSelectorChain(this, part));
  }

  public closest<T = LiteTestNode>(selector: string): T | null {
    for (let cur: LiteTestNode | null = this; cur !== null; cur = cur.parentElement) {
      if (cur.matches(selector)) return cur as unknown as T;
    }
    return null;
  }

  public querySelectorAll<T = LiteTestNode>(selector: string): T[] {
    const out: T[] = [];
    const walk = (cur: LiteTestNode): void => {
      for (const ch of cur.childNodes) {
        if (ch.nodeType === 1) {
          if (ch.matches(selector)) out.push(ch as unknown as T);
          walk(ch);
        }
      }
    };
    walk(this);
    return out;
  }

  public querySelector<T = LiteTestNode>(selector: string): T | null {
    return this.querySelectorAll<T>(selector)[0] ?? null;
  }

  public addEventListener(evType: string, listener: (ev: Record<string, unknown>) => void): void {
    const list = this.listeners.get(evType) ?? [];
    list.push(listener);
    this.listeners.set(evType, list);
  }

  public removeEventListener(evType: string, listener: (ev: Record<string, unknown>) => void): void {
    const list = this.listeners.get(evType) ?? [];
    this.listeners.set(evType, list.filter((fn) => fn !== listener));
  }

  public dispatchEvent(evObj: Record<string, unknown>): boolean {
    for (const fn of this.listeners.get(String(evObj.type ?? "")) ?? []) fn(evObj);
    return true;
  }

  public click(): void {
    this.dispatchEvent({ type: "click", preventDefault: () => undefined, stopPropagation: () => undefined });
  }

  public focus(): void {}
  public select(): void {}
  public scrollIntoView(): void {}
  public getBoundingClientRect(): DOMRect {
    return { top: 0, left: 0, right: 200, bottom: 24, width: 200, height: 24, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
  }
}

class LiteTestRange {
  public static readonly START_TO_START = 0;
  public static readonly END_TO_END = 2;
  public startContainer: LiteTestNode;
  public startOffset = 0;
  public endContainer: LiteTestNode;
  public endOffset = 0;

  public constructor(defaultNode: LiteTestNode) {
    this.startContainer = defaultNode;
    this.endContainer = defaultNode;
  }

  public get collapsed(): boolean {
    return this.startContainer === this.endContainer && this.startOffset === this.endOffset;
  }

  public get commonAncestorContainer(): LiteTestNode {
    const startAncestors = new Set<LiteTestNode>();
    for (let cur: LiteTestNode | null = this.startContainer; cur; cur = cur.parentNode) startAncestors.add(cur);
    for (let cur: LiteTestNode | null = this.endContainer; cur; cur = cur.parentNode) {
      if (startAncestors.has(cur)) return cur;
    }
    return this.startContainer;
  }

  public setStart(node: LiteTestNode, offset: number): void {
    this.startContainer = node;
    this.startOffset = offset;
  }

  public setEnd(node: LiteTestNode, offset: number): void {
    this.endContainer = node;
    this.endOffset = offset;
  }

  public setStartBefore(node: LiteTestNode): void {
    const parent = node.parentNode ?? node;
    const idx = parent.childNodes.indexOf(node);
    this.setStart(parent, Math.max(0, idx));
  }

  public setStartAfter(node: LiteTestNode): void {
    const parent = node.parentNode ?? node;
    const idx = parent.childNodes.indexOf(node);
    this.setStart(parent, idx >= 0 ? idx + 1 : parent.childNodes.length);
  }

  public selectNodeContents(node: LiteTestNode): void {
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

  public cloneRange(): LiteTestRange {
    const cloned = new LiteTestRange(this.startContainer);
    cloned.setStart(this.startContainer, this.startOffset);
    cloned.setEnd(this.endContainer, this.endOffset);
    return cloned;
  }

  public intersectsNode(target: LiteTestNode): boolean {
    if (target === this.startContainer || target === this.endContainer) return true;
    const allTexts: LiteTestNode[] = [];
    const root = this.commonAncestorContainer;
    const walk = (cur: LiteTestNode): void => {
      if (cur.nodeType === 3) allTexts.push(cur);
      cur.childNodes.forEach(walk);
    };
    walk(root);
    const sIdx = allTexts.indexOf(this.startContainer);
    const eIdx = allTexts.indexOf(this.endContainer);
    const tIdx = allTexts.indexOf(target);
    return sIdx >= 0 && eIdx >= 0 && tIdx >= sIdx && tIdx <= eIdx;
  }

  public toString(): string {
    if (this.startContainer === this.endContainer && this.startContainer.nodeType === 3) {
      return this.startContainer.data.slice(this.startOffset, this.endOffset);
    }
    const allTexts: LiteTestNode[] = [];
    const walk = (cur: LiteTestNode): void => {
      if (cur.nodeType === 3) allTexts.push(cur);
      cur.childNodes.forEach(walk);
    };
    walk(this.commonAncestorContainer);
    const sIdx = allTexts.indexOf(this.startContainer);
    const eIdx = allTexts.indexOf(this.endContainer);
    if (sIdx < 0 || eIdx < 0) return "";
    const parts: string[] = [];
    for (let i = sIdx; i <= eIdx; i += 1) {
      const node = allTexts[i]!;
      const from = i === sIdx ? this.startOffset : 0;
      const to = i === eIdx ? this.endOffset : node.data.length;
      parts.push(node.data.slice(from, to));
    }
    return parts.join("");
  }

  public getClientRects(): DOMRect[] {
    return [];
  }

  public deleteContents(): void {
    if (this.startContainer === this.endContainer && this.startContainer.nodeType === 3) {
      this.startContainer.deleteData(this.startOffset, this.endOffset - this.startOffset);
      this.endOffset = this.startOffset;
    }
  }

  public insertNode(newNode: LiteTestNode): void {
    if (this.startContainer.nodeType === 3) {
      const tail = this.startContainer.splitText(this.startOffset);
      this.startContainer.parentNode?.insertBefore(newNode, tail);
      return;
    }
    const refChild = this.startContainer.childNodes[this.startOffset] ?? null;
    this.startContainer.insertBefore(newNode, refChild);
  }
}

function createSimpleTextTreeWalker(rootNode: LiteTestNode): { nextNode: () => LiteTestNode | null } {
  const textNodes: LiteTestNode[] = [];
  const walk = (cur: LiteTestNode): void => {
    if (cur.nodeType === 3) textNodes.push(cur);
    cur.childNodes.forEach(walk);
  };
  walk(rootNode);
  let cursor = 0;
  return {
    nextNode: () => (cursor < textNodes.length ? textNodes[cursor++]! : null)
  };
}

function createDocumentStub(htmlRoot: LiteTestNode, head: LiteTestNode, body: LiteTestNode): Record<string, unknown> {
  return {
    head,
    body,
    documentElement: htmlRoot,
    activeElement: body,
    createElement: (tag: string) => new LiteTestNode(tag),
    createTextNode: (txt: string) => Object.assign(new LiteTestNode("#text"), { nodeType: 3, data: txt }),
    createDocumentFragment: () => Object.assign(new LiteTestNode("#fragment"), { nodeType: 11 }),
    createRange: () => new LiteTestRange(body),
    createTreeWalker: (rootNode: LiteTestNode) => createSimpleTextTreeWalker(rootNode),
    getElementById: (idVal: string) => htmlRoot.querySelector(`#${idVal}`),
    querySelector: (sel: string) => htmlRoot.querySelector(sel),
    querySelectorAll: (sel: string) => htmlRoot.querySelectorAll(sel),
    addEventListener: () => undefined,
    removeEventListener: () => undefined
  };
}

function installTestDomEnvironment(): { body: LiteTestNode } {
  const head = new LiteTestNode("head");
  const body = new LiteTestNode("body");
  const htmlRoot = new LiteTestNode("html");
  htmlRoot.append(head, body);
  const docStub = createDocumentStub(htmlRoot, head, body);
  const winStub = {
    document: docStub,
    innerWidth: 1280,
    innerHeight: 800,
    localStorage: { getItem: () => "web", setItem: () => undefined },
    getSelection: () => ({ rangeCount: 0, removeAllRanges: () => undefined, addRange: () => undefined }),
    getComputedStyle: () => ({ fontWeight: "400", fontStyle: "normal", textDecorationLine: "none", backgroundColor: "transparent", fontSize: "14px" }),
    setTimeout: (cb: () => void) => { cb(); return 1; },
    clearTimeout: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined
  };
  vi.stubGlobal("Node", LiteDomBase);
  vi.stubGlobal("NodeFilter", { SHOW_TEXT: 4, SHOW_ELEMENT: 1 });
  vi.stubGlobal("HTMLElement", LiteTestNode);
  vi.stubGlobal("Element", LiteTestNode);
  vi.stubGlobal("Range", LiteTestRange);
  vi.stubGlobal("Event", class { public constructor(public type: string) {} });
  vi.stubGlobal("document", docStub);
  vi.stubGlobal("window", winStub);
  return { body };
}

function buildMinimalDocxZipWithXml(documentBodyInnerXml: string, commentsXml?: string, commentsExtXml?: string): Uint8Array {
  const enc = new TextEncoder();
  const hasComments = Boolean(commentsXml);
  const hasExt = Boolean(commentsExtXml);
  const contentTypes =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
    (hasComments ? `<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/>` : "") +
    (hasExt ? `<Override PartName="/word/commentsExtended.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.commentsExtended+xml"/>` : "") +
    `</Types>`;
  const rootRels =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>` +
    `</Relationships>`;
  const docRels =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    (hasComments ? `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/>` : "") +
    (hasExt ? `<Relationship Id="rId3" Type="http://schemas.microsoft.com/office/2011/relationships/commentsExtended" Target="commentsExtended.xml"/>` : "") +
    `</Relationships>`;
  const docXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:document xmlns:w="${NS_WORD_MAIN}"><w:body>${documentBodyInnerXml}</w:body></w:document>`;
  const entries = [
    { fileName: "[Content_Types].xml", content: enc.encode(contentTypes) },
    { fileName: "_rels/.rels", content: enc.encode(rootRels) },
    { fileName: "word/document.xml", content: enc.encode(docXml) },
    { fileName: "word/_rels/document.xml.rels", content: enc.encode(docRels) }
  ];
  if (commentsXml) entries.push({ fileName: "word/comments.xml", content: enc.encode(commentsXml) });
  if (commentsExtXml) entries.push({ fileName: "word/commentsExtended.xml", content: enc.encode(commentsExtXml) });
  return encodeZipStoreArchive(entries);
}

function stripTagsToPlain(html: string): string {
  return html.replace(/<[^>]+>/g, "");
}

function createEditorPerms(overrides: Partial<EditorPermissions> = {}): EditorPermissions {
  return {
    edit: false,
    download: true,
    print: true,
    copy: true,
    comment: false,
    review: false,
    fillForms: false,
    modifyFilter: false,
    modifyContentControl: false,
    protect: false,
    ...overrides
  };
}

function assertStrictlyIncreasingSubstrings(xmlText: string, tokens: readonly string[]): void {
  let prevPos = -1;
  for (const token of tokens) {
    const idx = xmlText.indexOf(token);
    expect(idx).toBeGreaterThan(prevPos);
    prevPos = idx;
  }
}

function buildFullSampleSectSetup(): ReturnType<typeof createDefaultDocxSection> {
  return {
    ...createDefaultDocxSection(),
    paperKey: "a3",
    widthTw: 16838,
    heightTw: 23811,
    marginTopTw: 1200,
    marginBottomTw: 1320,
    marginLeftTw: 1500,
    marginRightTw: 1500,
    pageBorders: { style: "single", colorHex: "1E40AF", widthPt: 1 },
    columns: { isEqualWidth: true, widthsTw: [6500, 6500], spacingsTw: [480], hasLineBetween: true },
    lineNumbering: { isEnabled: true, startAt: 1, countBy: 5, distanceMm: null, restartMode: "page", isBlankLineSkipped: false },
    notesSettings: {
      footnotePr: { pos: "pageBottom", numFmt: "decimal" },
      endnotePr: { pos: "docEnd", numFmt: "lowerRoman" }
    }
  };
}

function assertRoleGuardsBlockReplace(repOneBtn: LiteTestNode, repAllBtn: LiteTestNode, getMutateCount: () => number): void {
  const commentGuard = new EditorPolicyGuard(createEditorPerms({ comment: true }), false, () => undefined);
  commentGuard.mount();
  repOneBtn.click();
  repAllBtn.click();
  expect(getMutateCount()).toBe(0);
  commentGuard.dispose();

  const formsGuard = new EditorPolicyGuard(createEditorPerms({ fillForms: true }), false, () => undefined);
  formsGuard.mount();
  repAllBtn.click();
  expect(getMutateCount()).toBe(0);
  formsGuard.dispose();
}

beforeEach(() => {
  setWriterFindTrackChangesOverride(null);
  setWriterCanvasTrackChangesOn(false);
  resetDocProtectionState(null);
});

afterEach(() => {
  setWriterFindTrackChangesOverride(null);
  setWriterCanvasTrackChangesOn(false);
  resetDocProtectionState(null);
  vi.unstubAllGlobals();
});

it("AST 静态质量门禁：受管源码满足 <=40 行、零 any、零空 catch、零非法单字母变量与原生弹窗", () => {
  const violations: string[] = [];
  for (const relPath of ROUND17_OWNED_FILES) {
    violations.push(...auditFileAstQuality(relPath));
  }
  expect(violations).toEqual([]);
});

it("R17-16: 重叠批注与嵌套/交错书签不丢正文、不乱序", async () => {
  const commentsXml = buildCommentsXml([
    { id: 1, author: "Alice", dateIso: "2026-11-25T08:00:00Z", text: "第一条重叠批注" },
    { id: 2, author: "Bob", dateIso: "2026-11-25T08:05:00Z", text: "第二条重叠批注" }
  ]);
  const crossOverlapBody =
    `<w:p>` +
    `<w:commentRangeStart w:id="1"/><w:r><w:t>甲乙</w:t></w:r>` +
    `<w:commentRangeStart w:id="2"/><w:r><w:t>丙丁</w:t></w:r>` +
    `<w:commentRangeEnd w:id="1"/><w:r><w:commentReference w:id="1"/></w:r>` +
    `<w:r><w:t>戊己</w:t></w:r>` +
    `<w:commentRangeEnd w:id="2"/><w:r><w:commentReference w:id="2"/></w:r>` +
    `</w:p>` +
    `<w:p>` +
    `<w:bookmarkStart w:id="10" w:name="_Toc_Ch1"/><w:r><w:t>第一章 </w:t></w:r>` +
    `<w:bookmarkStart w:id="11" w:name="bm_inner"/><w:r><w:t>总则</w:t></w:r>` +
    `<w:commentRangeStart w:id="1"/><w:r><w:t>（重点）</w:t></w:r><w:commentRangeEnd w:id="1"/>` +
    `<w:bookmarkEnd w:id="11"/><w:r><w:t> 附则</w:t></w:r><w:bookmarkEnd w:id="10"/>` +
    `</w:p>`;
  const imported = await importDocxBytesToWriterDoc(buildMinimalDocxZipWithXml(crossOverlapBody, commentsXml));
  const paras = imported.html.split("\n");
  expect(stripTagsToPlain(paras[0] ?? "")).toBe("甲乙丙丁戊己");
  expect(paras[0]).toContain('data-comment-text="第一条重叠批注"');
  expect(paras[0]).toContain('data-comment-text="第二条重叠批注"');
  expect(stripTagsToPlain(paras[1] ?? "")).toBe("第一章 总则（重点） 附则");
  expect(paras[1]).toContain('data-wo-bookmark="_Toc_Ch1"');
  expect(paras[1]).toContain('data-wo-bookmark="bm_inner"');
});

it("R17-16: 同起点双批注同时包裹同一段正文不退化丢失", async () => {
  const commentsXml = buildCommentsXml([
    { id: 1, author: "ReviewerA", dateIso: "2026-11-25T09:00:00Z", text: "法务意见" },
    { id: 2, author: "ReviewerB", dateIso: "2026-11-25T09:10:00Z", text: "财务意见" }
  ]);
  const sameStartBody =
    `<w:p><w:commentRangeStart w:id="1"/><w:commentRangeStart w:id="2"/><w:r><w:t>核心合同金额条款</w:t></w:r>` +
    `<w:commentRangeEnd w:id="1"/><w:commentRangeEnd w:id="2"/>` +
    `<w:r><w:commentReference w:id="1"/></w:r><w:r><w:commentReference w:id="2"/></w:r></w:p>`;
  const imported = await importDocxBytesToWriterDoc(buildMinimalDocxZipWithXml(sameStartBody, commentsXml));
  expect(stripTagsToPlain(imported.html)).toBe("核心合同金额条款");
  expect(imported.html).toContain('data-comment-text="法务意见"');
  expect(imported.html).toContain('data-comment-text="财务意见"');
});

it("R17-17: 批注导出移除非法 w:done/w:replies，通过 word/commentsExtended.xml 往返完成态与回复线程", async () => {
  const repliesPayload = JSON.stringify([
    { id: "rep_1", author: "李四", dateIso: "2026-11-25", text: "已核实无误" },
    { id: "rep_2", author: "王五", dateIso: "2026-11-25T10:30:45.789Z", text: "同意归档" }
  ]).replace(/"/g, "&quot;");
  const htmlWithThread =
    `<p>合同标的：<span data-wo-comment="1" data-comment-author="张三" data-comment-date="2026-11-25" ` +
    `data-wo-comment-text="请确认税率" data-wo-comment-resolved="1" data-wo-comment-replies="${repliesPayload}">壹佰万元整</span></p>`;
  const docxBytes = exportWriterDocToDocxBytes(htmlWithThread);
  const archive = await decodeZipArchive(docxBytes);
  const decoder = new TextDecoder();
  const commentsXml = decoder.decode(archive.get("word/comments.xml")!);
  const commentsExtXml = decoder.decode(archive.get("word/commentsExtended.xml")!);
  expect(commentsXml).not.toContain("w:done=");
  expect(commentsXml).not.toContain("w:replies=");
  expect((commentsXml.match(/<w:comment\b/g) ?? []).length).toBe(3);
  expect(commentsXml).toContain('w:date="2026-11-25T00:00:00Z"');
  expect(commentsXml).toContain('w:date="2026-11-25T10:30:45Z"');
  expect(commentsExtXml).toContain('<w15:commentEx w15:paraId="00000001" w15:done="1"/>');
  expect(commentsExtXml).toContain('w15:paraIdParent="00000001"');
  expect(decoder.decode(archive.get("word/_rels/document.xml.rels")!)).toContain("commentsExtended.xml");
  expect(decoder.decode(archive.get("[Content_Types].xml")!)).toContain("/word/commentsExtended.xml");

  const imported = await importDocxBytesToWriterDoc(docxBytes);
  expect(stripTagsToPlain(imported.html)).toBe("合同标的：壹佰万元整");
  expect((imported.html.match(/data-wo-comment="1"/g) ?? []).length).toBe(1);
  expect(imported.html).toContain('data-wo-comment-resolved="1"');
  expect(imported.html).toContain("已核实无误");
  expect(imported.html).toContain("同意归档");
  expect(buildCommentsExtendedXml([])).toContain("w15:commentsEx");
});

it("R17-17: 新建批注弹窗写入真实 ISO data-comment-date 与审阅作者", () => {
  const { body } = installTestDomEnvironment();
  const pageEl = new LiteTestNode("article");
  pageEl.innerHTML = "<p>待批注段落</p>";
  body.appendChild(pageEl);
  openNonDestructiveCommentDialog(pageEl as unknown as HTMLElement, () => undefined);
  const dlg = body.querySelector("#wo-insert-comment-dialog");
  expect(dlg).not.toBeNull();
  const confirmBtn = dlg?.querySelectorAll("button").find((btn) => btn.getAttribute("data-object-name") === "okBtn")
    ?? dlg?.querySelectorAll("button").pop();
  confirmBtn?.click();
  const inserted = pageEl.querySelector("[data-wo-comment='1']");
  expect(inserted).not.toBeNull();
  expect(inserted?.getAttribute("data-comment-date") ?? "").toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  expect((inserted?.getAttribute("data-comment-author") ?? "").length).toBeGreaterThan(0);
});

it("R17-18: CT_SectPr 严格遵循 OOXML 子元素顺序，且中间分节继承纸张与页边距", async () => {
  const fullSect = buildFullSampleSectSetup();
  const sectXml = buildSectPrXml(fullSect, { defaultHeaderId: "rId5", defaultFooterId: "rId6" }, true);
  assertStrictlyIncreasingSubstrings(sectXml, [
    "<w:headerReference", "<w:footerReference", "<w:footnotePr>", "<w:endnotePr>",
    "<w:pgSz", "<w:pgMar", "<w:pgBorders", "<w:lnNumType", "<w:cols", "<w:titlePg/>", "<w:docGrid"
  ]);
  const multiSecHtml = [
    "<p>第一节正文</p>",
    '<div data-wo-section-break="continuous" data-wo-cols="2" data-wo-col-space="600" data-wo-page-number-start="1">— 分节 —</div>',
    "<p>第二节双栏正文</p>",
    '<div data-wo-section-break="nextPage" data-wo-section-orientation="landscape">— 横向分节 —</div>',
    "<p>第三节正文</p>"
  ].join("\n");
  const archive = await decodeZipArchive(exportWriterDocToDocxBytes(multiSecHtml, { section: fullSect }));
  const docXml = new TextDecoder().decode(archive.get("word/document.xml")!);
  const sectBlocks = Array.from(docXml.matchAll(/<w:sectPr\b[^>]*>[\s\S]*?<\/w:sectPr>/g)).map((hit) => hit[0]);
  expect(sectBlocks.length).toBe(3);
  expect(sectBlocks[0]).toContain('<w:pgSz w:w="16838" w:h="23811"/>');
  expect(sectBlocks[0]).toContain('w:top="1200" w:right="1500" w:bottom="1320" w:left="1500"');
  assertStrictlyIncreasingSubstrings(sectBlocks[0]!, ["<w:type", "<w:pgSz", "<w:pgMar", "<w:pgNumType", "<w:cols"]);
  expect(sectBlocks[1]).toContain('<w:pgSz w:w="23811" w:h="16838" w:orient="landscape"/>');
  expect(sectBlocks[1]).toContain('w:top="1200"');
});

it("R17-19: 目录导出标准 TOC \\o \"1-N\" 复合域与 PAGEREF 页码域，支持 1..9 级并在导入时回填", async () => {
  const tocHtml = `
    <div data-wo-toc="1" data-toc-max-level="6" contenteditable="false">
      <div>目录</div>
      <div data-toc-target="sec_1" data-toc-level="1"><a href="#sec_1">第一章</a><span data-toc-page="1">1</span></div>
      <div data-toc-target="sec_5" data-toc-level="5"><a href="#sec_5">1.1.1.1.1 五级小节</a><span data-toc-page="1">12</span></div>
      <div data-toc-target="sec_6" data-toc-level="6"><a href="#sec_6">六级细目</a><span data-toc-page="1">18</span></div>
    </div>
    <h1 id="sec_1">第一章</h1>
  `;
  const docxBytes = exportWriterDocToDocxBytes(tocHtml);
  const archive = await decodeZipArchive(docxBytes);
  const docXml = new TextDecoder().decode(archive.get("word/document.xml")!);
  expect(docXml).toContain('<w:fldChar w:fldCharType="begin"/>');
  expect(docXml).toContain('TOC \\o "1-6" \\h \\z \\u');
  expect(docXml).toContain('<w:fldChar w:fldCharType="separate"/>');
  expect(docXml).toContain('<w:fldChar w:fldCharType="end"/>');
  expect(docXml).toContain('PAGEREF sec_5 \\h');
  expect(docXml).toContain('<w:pStyle w:val="TOC5"/>');
  expect(docXml).toContain('<w:pStyle w:val="TOC6"/>');
  const imported = await importDocxBytesToWriterDoc(docxBytes);
  expect(imported.html).toContain('data-toc-max-level="6"');
  expect(imported.html).toContain('data-toc-level="5"');
  expect(imported.html).toContain('data-toc-level="6"');
  expect(imported.html).toContain('data-toc-page="1">12<');
  expect(imported.html).toContain('data-toc-page="1">18<');
});

it("R17-20: 表格单元格支持嵌套子表格（末尾自动补 <w:p/>）与混排行内节点聚合导出", async () => {
  const nestedTableHtml = `
    <table>
      <tr>
        <td>前置混排说明 <strong>加粗重点</strong><table><tr><td>子表单元格 A1</td><td>子表单元格 B1</td></tr></table></td>
        <td>常规单元格</td>
      </tr>
    </table>
  `;
  const docxBytes = exportWriterDocToDocxBytes(nestedTableHtml);
  const archive = await decodeZipArchive(docxBytes);
  const docXml = new TextDecoder().decode(archive.get("word/document.xml")!);
  expect((docXml.match(/<w:tbl>/g) ?? []).length).toBe(2);
  expect(docXml).toContain("</w:tbl><w:p/></w:tc>");
  expect(docXml).toContain("前置混排说明");
  expect(docXml).toContain("加粗重点");
  expect(docXml).toContain("子表单元格 A1");
  const imported = await importDocxBytesToWriterDoc(docxBytes);
  expect((imported.html.match(/<table\b/g) ?? []).length).toBe(2);
  expect(imported.html).toContain("前置混排说明");
  expect(imported.html).toContain("加粗重点");
  expect(imported.html).toContain("子表单元格 A1");
});

it("R17-21: 块级与行内 wps:wsp 文本框与自选图形补齐 cNvSpPr -> spPr(xfrm+prstGeom) -> txbx -> bodyPr", async () => {
  const shapesHtml = [
    '<div data-wo-textbox="1" data-wo-tb-id="tb_blk_1">块级文本框</div>',
    '<div data-wo-shape="ellipse" style="background-color:#dbeafe;">椭圆流程图</div>',
    '<p>行内图形：<span data-wo-textbox="1" data-wo-tb-id="tb_inl_1">行内文本框</span><span data-wo-shape="rect"></span></p>'
  ].join("\n");
  const archive = await decodeZipArchive(exportWriterDocToDocxBytes(shapesHtml));
  const docXml = new TextDecoder().decode(archive.get("word/document.xml")!);
  const wspList = Array.from(docXml.matchAll(/<wps:wsp\b[^>]*>[\s\S]*?<\/wps:wsp>/g)).map((hit) => hit[0]);
  expect(wspList.length).toBe(4);
  expect(wspList[0]).toContain('<wps:cNvSpPr txBox="1"/>');
  expect(wspList[1]).toContain("<wps:cNvSpPr/>");
  expect(wspList[2]).toContain('<wps:cNvSpPr txBox="1"/>');
  expect(wspList[3]).toContain("<wps:cNvSpPr/>");
  expect(wspList[3]).not.toContain("<wps:txbx>");
  for (const wspXml of wspList) {
    const tokens = wspXml.includes("<wps:txbx>")
      ? ["<wps:cNvSpPr", "<wps:spPr>", "<a:xfrm>", "<a:prstGeom", "<wps:txbx>", "<wps:bodyPr/>"]
      : ["<wps:cNvSpPr", "<wps:spPr>", "<a:xfrm>", "<a:prstGeom", "<wps:bodyPr/>"];
    assertStrictlyIncreasingSubstrings(wspXml, tokens);
  }
});

it("R17-22: 查找替换跳过不可编辑/删除修订/受保护区/只读控件，遵循角色门卫、压撤销栈并支持修订替换", () => {
  const { body } = installTestDomEnvironment();
  setWriterViewMode("web");
  let beforeMutateCount = 0;
  let latestHtml = "";
  const initialHtml = [
    "<p>可编辑甲方与第二个甲方</p>",
    '<p><span contenteditable="false">锁定甲方</span><del class="wo-rev-del" data-rev-id="r1">已删甲方</del></p>',
    '<p><span data-wo-protected="1">受保护甲方</span><span data-wo-cc="plainText" data-wo-lock-edit="1">只读控件甲方</span></p>'
  ].join("");
  const host = renderWoWriterCanvas(initialHtml, (nextHtml) => { latestHtml = nextHtml; }, undefined, "doc-r17", () => { beforeMutateCount += 1; });
  body.appendChild(host as unknown as LiteTestNode);
  const pageEl = body.querySelector("#wo-writer-active-page")!;
  const indexed = buildIndexedDomText(pageEl as unknown as HTMLElement);
  expect(indexed.combinedText).toContain("可编辑甲方与第二个甲方");
  expect(indexed.combinedText).not.toContain("锁定甲方");
  expect(indexed.combinedText).not.toContain("已删甲方");
  expect(indexed.combinedText).not.toContain("受保护甲方");
  expect(indexed.combinedText).not.toContain("只读控件甲方");

  openWriterFindBarAndFocus(pageEl as unknown as HTMLElement, "replace");
  const findInput = body.querySelector("#wo-writer-find-input")!;
  const replaceInput = body.querySelector("#wo-writer-replace-input")!;
  findInput.value = "甲方"; findInput.dispatchEvent({ type: "input" });
  replaceInput.value = "乙方"; replaceInput.dispatchEvent({ type: "input" });
  const repOneBtn = body.querySelector("[data-object-name='btnReplace']")!;
  const repAllBtn = body.querySelector("[data-object-name='btnReplaceAll']")!;
  assertRoleGuardsBlockReplace(repOneBtn, repAllBtn, () => beforeMutateCount);

  setWriterCanvasTrackChangesOn(true);
  repOneBtn.click();
  expect(beforeMutateCount).toBe(1);
  expect(pageEl.innerHTML).toContain(">甲方</del>");
  expect(pageEl.innerHTML).toContain(">乙方</ins>");

  setWriterCanvasTrackChangesOn(false);
  repAllBtn.click();
  expect(beforeMutateCount).toBe(2);
  expect(latestHtml).toContain("第二个乙方");
  expect(pageEl.innerHTML).toContain("锁定甲方");
  expect(pageEl.innerHTML).toContain("已删甲方");
  expect(pageEl.innerHTML).toContain("受保护甲方");
  expect(pageEl.innerHTML).toContain("只读控件甲方");
});

it("R17-22: permStart/permEnd 区域保护下仅索引并替换可编辑例外区间", () => {
  const { body } = installTestDomEnvironment();
  const pageEl = new LiteTestNode("div");
  pageEl.innerHTML =
    `<div class="wo-protection-meta" data-wo-doc-protection="readOnly" data-wo-protection-enforced="1"></div>` +
    `<p>外部锁定目标词 <span data-wo-perm-start="0" data-wo-perm-group="everyone"></span>允许修改目标词<span data-wo-perm-end="0"></span> 尾部锁定目标词</p>`;
  body.appendChild(pageEl);
  let undoSnapshots = 0;
  const panel = buildWriterFindReplacePanel(pageEl as unknown as HTMLElement, () => undefined, () => { undoSnapshots += 1; });
  body.appendChild(panel as unknown as LiteTestNode);
  openWriterFindBarAndFocus(pageEl as unknown as HTMLElement, "replace");
  const findInput = body.querySelector("#wo-writer-find-input")!;
  const replaceInput = body.querySelector("#wo-writer-replace-input")!;
  findInput.value = "目标词"; findInput.dispatchEvent({ type: "input" });
  replaceInput.value = "新词"; replaceInput.dispatchEvent({ type: "input" });
  body.querySelector("[data-object-name='btnReplaceAll']")?.click();
  expect(undoSnapshots).toBe(1);
  expect(pageEl.textContent).toBe("外部锁定目标词 允许修改新词 尾部锁定目标词");
});
