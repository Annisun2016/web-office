import ts from "typescript";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  buildThreadedCommentCardElement,
  deleteCommentThreadNode,
  parseCommentThreadFromNode,
  registerWriterCommentBeforeMutateHook,
  syncCommentThreadToNode
} from "../WriterCommentThreadEngine";
import { filterDocumentHtmlForView } from "../WriterReviewFilterEngine";
import { computeWordCountMetrics, extractCleanCountTexts } from "../WriterProofingAndTcscDialogs";
import {
  collectFieldEnvironmentFromDom,
  refreshAllFieldsInPage,
  registerPhysicalElementPageResolver,
  resolveAnyElementPageNumber
} from "../WriterAutoCorrectAndFields";
import {
  appendCleanLogicalTableRow,
  buildHtmlTableLogicalGrid,
  createWriterTypoPageView,
  tryOverlayHtmlTableIntoActiveCell
} from "../WriterTypoPageView";
import {
  getHeaderFooterSnapshot,
  renderMultiPageGapAndHeaderFooterOverlay,
  resetHeaderFooterVariants,
  resolveSectionHeaderFooterText,
  setHeaderFooterSeekMode,
  setHeaderFooterText,
  toggleSectionLinkToPrevious,
  updateHeaderFooterOptions
} from "../WriterPaginationAndRuler";
import { applyExtendedHeaderFooterCommand } from "../WriterHeaderFooterExtras";
import {
  applyCommandToEtSpreadsheet,
  createInitialEtState,
  type EtSpreadsheetState,
  type EtWorksheetData
} from "../EtSpreadsheetCanvas";
import { shiftSheetCellsMergesAndFormulas, sortWorksheetRowsPreserveRecords } from "../EtMergeAndFillExtras";
import {
  copyOrCutSelectionToBuffer,
  pasteClipboardIntoSheet,
  shiftCellsInSingleRowOrCol
} from "../EtWorksheetActions";
import { applyInterchangeGridToSheet, parseHtmlClipboardToGrid } from "../EtClipboardRichInterop";
import { appendValidationDropdownIfPresent, bindPictureBoxDragAndResize } from "../EtCanvasRuntimeWidgets";
import { EtConditionalFormatEngine } from "../EtConditionalFormatEngine";
import {
  applyCommandToWppSlides,
  createInitialWppSlides,
  getSelectedWppLayerIds,
  renderWppPresentationCanvas,
  restoreWppTabUiState,
  selectWppStageLayers,
  setWppZoomPercent
} from "../WppPresentationCanvas";

const ROUND15_OWNED_FILES: readonly string[] = [
  "src/engines/WriterCommentThreadEngine.ts",
  "src/engines/WriterReviewFilterEngine.ts",
  "src/engines/WriterReferenceAndReviewDispatch.ts",
  "src/engines/WriterProofingAndTcscDialogs.ts",
  "src/engines/WriterAutoCorrectAndFields.ts",
  "src/engines/WriterTypoPageView.ts",
  "src/engines/WriterPaginationAndRuler.ts",
  "src/engines/WriterHeaderFooterExtras.ts",
  "src/engines/EtSpreadsheetCanvas.ts",
  "src/engines/EtMergeAndFillExtras.ts",
  "src/engines/EtWorksheetActions.ts",
  "src/engines/EtClipboardRichInterop.ts",
  "src/engines/EtCanvasRuntimeWidgets.ts",
  "src/engines/EtConditionalFormatEngine.ts",
  "src/engines/WppPresentationCanvas.ts",
  "src/engines/__tests__/Round15WriterCommentFieldEtShiftAndWppGroup.test.ts"
];

function countEffectiveBodyLines(sourceFile: ts.SourceFile, bodyNode: ts.Node): number {
  const fullText = sourceFile.text;
  const rawSlice = fullText.slice(bodyNode.getStart(sourceFile), bodyNode.getEnd());
  const stripped = rawSlice
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split(/\r?\n/)
    .map((line) => line.replace(/\/\/.*$/, "").trim())
    .filter((line) => line.length > 0 && line !== "{" && line !== "}");
  return stripped.length;
}

function checkSingleLetterAndDialogRule(sf: ts.SourceFile, relPath: string, node: ts.Node, out: string[]): void {
  const checkIdent = (idNode: ts.BindingName | undefined): void => {
    if (idNode && ts.isIdentifier(idNode) && idNode.text.length === 1 && !["i", "j", "k"].includes(idNode.text)) {
      const lineNo = sf.getLineAndCharacterOfPosition(idNode.getStart(sf)).line + 1;
      out.push(`${relPath}:${lineNo} illegal single-letter identifier '${idNode.text}'`);
    }
  };
  if (ts.isVariableDeclaration(node) || ts.isParameter(node)) checkIdent(node.name);
  if (ts.isCallExpression(node)) {
    const callText = node.expression.getText(sf);
    if (/^(?:window\.)?(?:prompt|confirm|alert)$/.test(callText)) {
      const lineNo = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
      out.push(`${relPath}:${lineNo} forbidden native dialog '${callText}'`);
    }
  }
}

function auditOwnedSourceFileWithAst(relPath: string, maxLines = 40): string[] {
  const fullPath = `${ts.sys.getCurrentDirectory()}/${relPath}`;
  const code = ts.sys.readFile(fullPath, "utf8") ?? "";
  if (!code) return [`${relPath}: failed to read file`];
  const sf = ts.createSourceFile(fullPath, code, ts.ScriptTarget.Latest, true);
  const violations: string[] = [];
  const visit = (node: ts.Node): void => {
    if (node.kind === ts.SyntaxKind.AnyKeyword) {
      const lineNo = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
      violations.push(`${relPath}:${lineNo} forbidden 'any'`);
    }
    if (ts.isCatchClause(node) && node.block.statements.length === 0) {
      const lineNo = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
      violations.push(`${relPath}:${lineNo} empty catch block`);
    }
    checkSingleLetterAndDialogRule(sf, relPath, node, violations);
    if (
      (ts.isFunctionDeclaration(node) ||
        ts.isMethodDeclaration(node) ||
        ts.isConstructorDeclaration(node) ||
        ts.isArrowFunction(node) ||
        ts.isFunctionExpression(node)) &&
      node.body
    ) {
      const linesCount = countEffectiveBodyLines(sf, node.body);
      if (linesCount > maxLines) {
        const linePos = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
        violations.push(`${relPath}:${linePos} (${linesCount} lines > ${maxLines})`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return violations;
}

type ListenerFn = (ev: Record<string, unknown>) => void;

function createMiniDatasetProxy(owner: MiniNode): Record<string, string | undefined> {
  return new Proxy({} as Record<string, string | undefined>, {
    get(_target, prop: string) {
      const attrKey = `data-${prop.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`)}`;
      return owner.attributes.get(attrKey);
    },
    set(_target, prop: string, nextVal: string | undefined) {
      const attrKey = `data-${prop.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`)}`;
      if (nextVal === undefined) owner.attributes.delete(attrKey);
      else owner.attributes.set(attrKey, String(nextVal));
      return true;
    },
    deleteProperty(_target, prop: string) {
      const attrKey = `data-${prop.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`)}`;
      owner.attributes.delete(attrKey);
      return true;
    }
  });
}

function createMiniClassList(owner: MiniNode): MiniNode["classList"] {
  return {
    add: (...tokens: string[]) => {
      const setObj = new Set(owner.className.split(/\s+/).filter(Boolean));
      tokens.forEach((tok) => setObj.add(tok));
      owner.className = Array.from(setObj).join(" ");
    },
    remove: (...tokens: string[]) => {
      const removeSet = new Set(tokens);
      owner.className = owner.className.split(/\s+/).filter((tok) => tok && !removeSet.has(tok)).join(" ");
    },
    contains: (tok: string) => owner.className.split(/\s+/).includes(tok),
    toggle: (tok: string, force?: boolean) => {
      const shouldHave = force ?? !owner.classList.contains(tok);
      if (shouldHave) owner.classList.add(tok);
      else owner.classList.remove(tok);
      return shouldHave;
    }
  };
}

type MiniStyleShape = Record<string, unknown> & {
  setProperty: (prop: string, val: string) => void;
  removeProperty: (prop: string) => void;
  getPropertyValue: (prop: string) => string;
};

function createMiniStyleObject(): MiniStyleShape {
  const styleTarget: Record<string, unknown> = {};
  styleTarget.setProperty = (prop: string, val: string): void => {
    styleTarget[prop] = val;
  };
  styleTarget.removeProperty = (prop: string): void => {
    delete styleTarget[prop];
  };
  styleTarget.getPropertyValue = (prop: string): string => String(styleTarget[prop] ?? "");
  return new Proxy(styleTarget, {
    get(target, prop: string | symbol) {
      if (typeof prop === "symbol" || prop in target) return target[prop as string];
      return "";
    },
    set(target, prop: string | symbol, val: unknown) {
      if (typeof prop === "string") target[prop] = val;
      return true;
    }
  }) as MiniStyleShape;
}

class MiniBaseDomNode {
  public static readonly TEXT_NODE = 3;
  public static readonly ELEMENT_NODE = 1;
  public static readonly DOCUMENT_POSITION_FOLLOWING = 4;
}

class MiniNode extends MiniBaseDomNode {
  public nodeType = 1;
  public tagName = "DIV";
  public nodeValue: string | null = null;
  public parentNode: MiniNode | null = null;
  public childNodes: MiniNode[] = [];
  public attributes = new Map<string, string>();
  public listeners = new Map<string, ListenerFn[]>();
  public style: MiniStyleShape = createMiniStyleObject();
  public value = "";
  public checked = false;
  public disabled = false;
  public readOnly = false;
  public tabIndex = 0;
  public offsetTop = 0;
  public offsetLeft = 0;
  public offsetWidth = 800;
  public scrollHeight = 1000;
  public contentEditable = "inherit";
  public dataset: Record<string, string | undefined>;
  public classList: {
    add: (...tokens: string[]) => void;
    remove: (...tokens: string[]) => void;
    contains: (tok: string) => boolean;
    toggle: (tok: string, force?: boolean) => boolean;
  };

  public constructor(tag: string, textVal?: string) {
    super();
    this.tagName = tag.toUpperCase();
    if (tag === "#text") {
      this.nodeType = 3;
      this.nodeValue = textVal ?? "";
    }
    this.dataset = createMiniDatasetProxy(this);
    this.classList = createMiniClassList(this);
  }

  public get parentElement(): MiniNode | null {
    return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null;
  }
  public get isConnected(): boolean {
    for (let cur: MiniNode | null = this; cur; cur = cur.parentNode) {
      if (cur.tagName === "BODY" || cur.tagName === "DOCUMENT") return true;
    }
    return false;
  }
  public get children(): MiniNode[] { return this.childNodes.filter((ch) => ch.nodeType === 1); }
  public get firstChild(): MiniNode | null { return this.childNodes[0] ?? null; }
  public get firstElementChild(): MiniNode | null { return this.children[0] ?? null; }
  public get id(): string { return this.attributes.get("id") ?? ""; }
  public set id(val: string) { if (val) this.attributes.set("id", val); else this.attributes.delete("id"); }
  public get className(): string { return this.attributes.get("class") ?? ""; }
  public set className(val: string) { this.attributes.set("class", val); }
  public get rowSpan(): number { return Number.parseInt(this.attributes.get("rowspan") ?? "1", 10) || 1; }
  public set rowSpan(val: number) { this.attributes.set("rowspan", String(val)); }
  public get colSpan(): number { return Number.parseInt(this.attributes.get("colspan") ?? "1", 10) || 1; }
  public set colSpan(val: number) { this.attributes.set("colspan", String(val)); }
  public get rows(): MiniNode[] { return this.querySelectorAll("tr").filter((tr) => tr.closest("table") === this); }
  public get cells(): MiniNode[] { return this.children.filter((ch) => ch.tagName === "TD" || ch.tagName === "TH"); }

  public get textContent(): string {
    if (this.nodeType === 3) return this.nodeValue ?? "";
    return this.childNodes.map((ch) => ch.textContent).join("");
  }
  public set textContent(val: string) {
    if (this.nodeType === 3) { this.nodeValue = val; return; }
    this.childNodes.forEach((ch) => { ch.parentNode = null; });
    this.childNodes = val ? [Object.assign(new MiniNode("#text", val), { parentNode: this })] : [];
  }
  public get innerHTML(): string {
    return this.childNodes.map((ch) => serializeMiniNode(ch)).join("");
  }
  public set innerHTML(markup: string) {
    this.childNodes.forEach((ch) => { ch.parentNode = null; });
    this.childNodes = [];
    parseHtmlIntoMiniNode(this, markup);
  }
  public get outerHTML(): string { return serializeMiniNode(this); }

  public getAttribute(name: string): string | null { return this.attributes.get(name.toLowerCase()) ?? null; }
  public setAttribute(name: string, val: string): void { this.attributes.set(name.toLowerCase(), String(val)); }
  public removeAttribute(name: string): void { this.attributes.delete(name.toLowerCase()); }
  public hasAttribute(name: string): boolean { return this.attributes.has(name.toLowerCase()); }
  public appendChild<T extends MiniNode>(child: T): T {
    child.remove();
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }
  public prepend(...items: Array<MiniNode | string>): void {
    const first = this.firstChild;
    for (const item of items) {
      const node = typeof item === "string" ? new MiniNode("#text", item) : item;
      if (first) this.insertBefore(node, first);
      else this.appendChild(node);
    }
  }
  public append(...items: Array<MiniNode | string>): void {
    for (const item of items) {
      this.appendChild(typeof item === "string" ? new MiniNode("#text", item) : item);
    }
  }
  public replaceChildren(...items: Array<MiniNode | string>): void {
    this.childNodes.forEach((ch) => { ch.parentNode = null; });
    this.childNodes = [];
    this.append(...items);
  }
  public insertBefore<T extends MiniNode>(newNode: T, refNode: MiniNode | null): T {
    if (!refNode) return this.appendChild(newNode);
    newNode.remove();
    const idx = this.childNodes.indexOf(refNode);
    newNode.parentNode = this;
    if (idx >= 0) this.childNodes.splice(idx, 0, newNode);
    else this.childNodes.push(newNode);
    return newNode;
  }
  public remove(): void {
    if (!this.parentNode) return;
    const idx = this.parentNode.childNodes.indexOf(this);
    if (idx >= 0) this.parentNode.childNodes.splice(idx, 1);
    this.parentNode = null;
  }
  public after(...nodes: MiniNode[]): void {
    if (!this.parentNode) return;
    const idx = this.parentNode.childNodes.indexOf(this);
    const ref = this.parentNode.childNodes[idx + 1] ?? null;
    for (const item of nodes) this.parentNode.insertBefore(item, ref);
  }
  public replaceWith(...nodes: MiniNode[]): void {
    if (!this.parentNode) return;
    for (const item of nodes) this.parentNode.insertBefore(item, this);
    this.remove();
  }
  public contains(other: MiniNode | null): boolean {
    for (let cur = other; cur; cur = cur.parentNode) {
      if (cur === this) return true;
    }
    return false;
  }
  public normalize(): void {}
  public getContext(): Record<string, unknown> {
    return { font: "", measureText: (txt: string) => ({ width: txt.length * 8, actualBoundingBoxAscent: 10, actualBoundingBoxDescent: 3 }) };
  }
  public getBoundingClientRect(): { left: number; top: number; right: number; bottom: number; width: number; height: number } {
    return { left: 0, top: 0, right: this.offsetWidth, bottom: 40, width: this.offsetWidth, height: 40 };
  }
  public scrollIntoView(): void {}
  public focus(): void { activeDocRef.activeElement = this; this.dispatchEvent({ type: "focus" }); }
  public blur(): void { if (activeDocRef.activeElement === this) activeDocRef.activeElement = activeDocRef.body; }
  public click(): void { this.dispatchEvent({ type: "click", button: 0 }); }
  public addEventListener(type: string, fn: ListenerFn): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }
  public removeEventListener(type: string, fn: ListenerFn): void {
    const arr = this.listeners.get(type);
    if (arr) this.listeners.set(type, arr.filter((item) => item !== fn));
  }
  public dispatchEvent(rawEv: Record<string, unknown>): boolean {
    const ev: Record<string, unknown> = {
      target: this,
      stopPropagation: () => { ev._stopped = true; },
      preventDefault: () => { ev.defaultPrevented = true; },
      ...rawEv
    };
    const type = String(ev.type ?? "");
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn(ev);
    if (ev.bubbles && !ev._stopped && this.parentNode) this.parentNode.dispatchEvent(ev);
    return !ev.defaultPrevented;
  }
  public cloneNode(deep = false): MiniNode {
    const copy = new MiniNode(this.nodeType === 3 ? "#text" : this.tagName, this.nodeValue ?? undefined);
    this.attributes.forEach((val, key) => copy.attributes.set(key, val));
    copy.value = this.value;
    copy.checked = this.checked;
    if (deep) {
      for (const ch of this.childNodes) copy.appendChild(ch.cloneNode(true));
    }
    return copy;
  }
  public matches(selector: string): boolean { return matchesSimpleSelector(this, selector); }
  public closest(selector: string): MiniNode | null {
    for (let cur: MiniNode | null = this; cur && cur.nodeType === 1; cur = cur.parentElement) {
      if (cur.matches(selector)) return cur;
    }
    return null;
  }
  public querySelector(selector: string): MiniNode | null { return this.querySelectorAll(selector)[0] ?? null; }
  public querySelectorAll(selector: string): MiniNode[] {
    const results: MiniNode[] = [];
    const walk = (node: MiniNode): void => {
      for (const ch of node.children) {
        if (ch.matches(selector)) results.push(ch);
        walk(ch);
      }
    };
    walk(this);
    return results;
  }
}

function serializeMiniNode(node: MiniNode): string {
  if (node.nodeType === 3) return node.nodeValue ?? "";
  const tag = node.tagName.toLowerCase();
  const attrs = Array.from(node.attributes.entries()).map(([key, val]) => ` ${key}="${val}"`).join("");
  if (tag === "br" || tag === "hr" || tag === "img" || tag === "input") return `<${tag}${attrs}/>`;
  return `<${tag}${attrs}>${node.innerHTML}</${tag}>`;
}

function parseHtmlIntoMiniNode(root: MiniNode, markup: string): void {
  const tokenRe = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9-]+)\s*>|<([a-zA-Z0-9-]+)([^>]*?)(\/?)>|([^<]+)/g;
  const stack: MiniNode[] = [root];
  for (let match = tokenRe.exec(markup); match !== null; match = tokenRe.exec(markup)) {
    const top = stack[stack.length - 1] ?? root;
    if (match[1]) {
      if (stack.length > 1) stack.pop();
    } else if (match[2]) {
      const el = new MiniNode(match[2]);
      const attrRe = /([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
      const rawAttrs = match[3] ?? "";
      for (let am = attrRe.exec(rawAttrs); am !== null; am = attrRe.exec(rawAttrs)) {
        el.setAttribute(am[1], am[2] ?? am[3] ?? am[4] ?? "");
      }
      top.appendChild(el);
      const lowerTag = match[2].toLowerCase();
      if (!match[4] && lowerTag !== "br" && lowerTag !== "hr" && lowerTag !== "img" && lowerTag !== "input") {
        stack.push(el);
      }
    } else if (match[5]) {
      top.appendChild(new MiniNode("#text", match[5]));
    }
  }
}

function matchesSingleClause(el: MiniNode, rawClause: string): boolean {
  let clause = rawClause.trim();
  if (!clause) return false;
  const notMatch = clause.match(/:not\(([^)]+)\)/);
  if (notMatch) {
    if (matchesSingleClause(el, notMatch[1])) return false;
    clause = clause.replace(notMatch[0], "").trim();
    if (!clause) return true;
  }
  if (clause.endsWith(":focus")) {
    if (activeDocRef.activeElement !== el) return false;
    clause = clause.slice(0, -6).trim();
  }
  const attrRe = /\[([a-zA-Z0-9_-]+)(?:=["']?([^"'\]]*)["']?)?\]/g;
  for (let am = attrRe.exec(clause); am !== null; am = attrRe.exec(clause)) {
    if (am[2] !== undefined ? el.getAttribute(am[1]) !== am[2] : !el.hasAttribute(am[1])) return false;
  }
  const clean = clause.replace(attrRe, "");
  const idMatch = clean.match(/#([a-zA-Z0-9_-]+)/);
  if (idMatch && el.id !== idMatch[1]) return false;
  const clsMatches = Array.from(clean.matchAll(/\.([a-zA-Z0-9_-]+)/g));
  for (const cm of clsMatches) {
    if (!el.classList.contains(cm[1])) return false;
  }
  const tagMatch = clean.match(/^[a-zA-Z0-9-]+/);
  if (tagMatch && el.tagName !== tagMatch[0].toUpperCase()) return false;
  return true;
}

function matchesSimpleSelector(el: MiniNode, selectorGroup: string): boolean {
  for (const rawPart of selectorGroup.split(",")) {
    const tokens = rawPart.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) continue;
    if (!matchesSingleClause(el, tokens[tokens.length - 1])) continue;
    let curAnc: MiniNode | null = el.parentElement;
    let ok = true;
    for (let idx = tokens.length - 2; idx >= 0; idx -= 1) {
      while (curAnc && !matchesSingleClause(curAnc, tokens[idx])) curAnc = curAnc.parentElement;
      if (!curAnc) { ok = false; break; }
      curAnc = curAnc.parentElement;
    }
    if (ok) return true;
  }
  return false;
}

interface MiniDocShape {
  head: MiniNode;
  body: MiniNode;
  fonts: { add: () => void; load: () => Promise<unknown[]> };
  activeElement: MiniNode | null;
  createElement: (tag: string) => MiniNode;
  createTextNode: (txt: string) => MiniNode;
  createRange: () => Record<string, unknown>;
  createTreeWalker: (root: MiniNode) => { currentNode: MiniNode | null; nextNode: () => MiniNode | null };
  getElementById: (id: string) => MiniNode | null;
  querySelector: (sel: string) => MiniNode | null;
  querySelectorAll: (sel: string) => MiniNode[];
  addEventListener: (type: string, fn: ListenerFn) => void;
  removeEventListener: (type: string, fn: ListenerFn) => void;
}

let activeDocRef: MiniDocShape;
let winListeners = new Map<string, ListenerFn[]>();

interface WinDispatcherShape {
  dispatchWindowEvent: (evtName: string, payloadObj: Record<string, unknown>) => void;
}

class MiniDomRectStub {
  public readonly left: number;
  public readonly top: number;
  public readonly width: number;
  public readonly height: number;
  public readonly right: number;
  public readonly bottom: number;
  public constructor(leftPx = 0, topPx = 0, widthPx = 0, heightPx = 0) {
    this.left = leftPx;
    this.top = topPx;
    this.width = widthPx;
    this.height = heightPx;
    this.right = leftPx + widthPx;
    this.bottom = topPx + heightPx;
  }
}

function createComputedStyleStub(): Record<string, unknown> {
  const defaults: Record<string, unknown> = {
    fontSize: "14px", fontFamily: "sans-serif", fontWeight: "400", fontStyle: "normal",
    color: "#000000", backgroundColor: "transparent", textDecorationLine: "none",
    whiteSpace: "normal", textAlign: "left", verticalAlign: "baseline", lineHeight: "normal",
    display: "block", overflowY: "visible",
    getPropertyValue: (prop: string) => String(defaults[prop] ?? "")
  };
  return new Proxy(defaults, { get: (target, prop: string) => target[prop] ?? "0px" });
}

function createWindowStub(): WinDispatcherShape & Record<string, unknown> {
  return {
    document: activeDocRef,
    getSelection: () => null,
    getComputedStyle: () => createComputedStyleStub(),
    requestAnimationFrame: (cb: () => void) => { cb(); return 1; },
    cancelAnimationFrame: () => {},
    setTimeout: (cb: () => void) => { cb(); return 1; },
    clearTimeout: () => {},
    addEventListener: (type: string, fn: ListenerFn) => {
      const list = winListeners.get(type) ?? [];
      list.push(fn);
      winListeners.set(type, list);
    },
    removeEventListener: (type: string, fn: ListenerFn) => {
      const list = winListeners.get(type);
      if (list) winListeners.set(type, list.filter((item) => item !== fn));
    },
    dispatchWindowEvent: (evtName: string, payloadObj: Record<string, unknown>) => {
      for (const fn of [...(winListeners.get(evtName) ?? [])]) fn(payloadObj);
    }
  };
}

function createMiniTreeWalker(root: MiniNode): { currentNode: MiniNode | null; nextNode: () => MiniNode | null } {
  const textQueue: MiniNode[] = [];
  const collect = (cur: MiniNode): void => {
    for (const ch of cur.childNodes) {
      if (ch.nodeType === 3) textQueue.push(ch);
      else collect(ch);
    }
  };
  collect(root);
  let cursor = -1;
  return {
    currentNode: root,
    nextNode() {
      cursor += 1;
      const picked = textQueue[cursor] ?? null;
      this.currentNode = picked;
      return picked;
    }
  };
}

function makeDomClassStub(predicate: (cand: MiniNode) => boolean): unknown {
  return {
    [Symbol.hasInstance](instance: unknown): boolean {
      return instance instanceof MiniNode && predicate(instance);
    }
  };
}

function stubBrowserGlobals(): void {
  vi.stubGlobal("document", activeDocRef);
  vi.stubGlobal("window", createWindowStub());
  vi.stubGlobal("Element", makeDomClassStub((nd) => nd.nodeType === 1));
  vi.stubGlobal("HTMLElement", makeDomClassStub((nd) => nd.nodeType === 1));
  vi.stubGlobal("Text", makeDomClassStub((nd) => nd.nodeType === 3));
  const tagMap: ReadonlyArray<readonly [string, readonly string[]]> = [
    ["HTMLBRElement", ["BR"]], ["HTMLHRElement", ["HR"]], ["HTMLImageElement", ["IMG"]],
    ["HTMLTableElement", ["TABLE"]], ["HTMLTableRowElement", ["TR"]], ["HTMLTableCellElement", ["TD", "TH"]],
    ["HTMLInputElement", ["INPUT"]], ["HTMLSelectElement", ["SELECT"]], ["HTMLTextAreaElement", ["TEXTAREA"]],
    ["HTMLAnchorElement", ["A"]], ["SVGElement", ["SVG"]]
  ];
  for (const [globalName, tags] of tagMap) {
    vi.stubGlobal(globalName, makeDomClassStub((nd) => tags.includes(nd.tagName)));
  }
  vi.stubGlobal("Node", MiniBaseDomNode);
  vi.stubGlobal("NodeFilter", { SHOW_TEXT: 4, SHOW_ELEMENT: 1, FILTER_ACCEPT: 1, FILTER_REJECT: 2, FILTER_SKIP: 3 });
  vi.stubGlobal("DOMRect", MiniDomRectStub);
  vi.stubGlobal("FontFace", class { public load(): Promise<unknown> { return Promise.resolve(this); } });
  vi.stubGlobal("MutationObserver", class { public observe(): void {} public disconnect(): void {} public takeRecords(): unknown[] { return []; } });
}

function createMiniRangeStub(defaultRoot: MiniNode): Record<string, unknown> {
  const rangeObj: Record<string, unknown> = {
    startContainer: defaultRoot,
    startOffset: 0,
    endContainer: defaultRoot,
    endOffset: 0,
    collapsed: true,
    selectNodeContents(target: MiniNode) {
      rangeObj.startContainer = target;
      rangeObj.startOffset = 0;
      rangeObj.endContainer = target;
      rangeObj.endOffset = target.childNodes.length;
    },
    setStart(target: MiniNode, offset: number) { rangeObj.startContainer = target; rangeObj.startOffset = offset; },
    setEnd(target: MiniNode, offset: number) { rangeObj.endContainer = target; rangeObj.endOffset = offset; },
    collapse() { rangeObj.collapsed = true; },
    comparePoint: () => 0,
    getBoundingClientRect: () => new MiniDomRectStub(),
    getClientRects: () => []
  };
  return rangeObj;
}

function installMiniDomEnv(): void {
  const docRoot = new MiniNode("document");
  const head = new MiniNode("head");
  const body = new MiniNode("body");
  docRoot.append(head, body);
  winListeners = new Map<string, ListenerFn[]>();
  activeDocRef = {
    head,
    body,
    fonts: { add: () => {}, load: async () => [] },
    activeElement: body,
    createElement: (tag: string) => new MiniNode(tag),
    createTextNode: (txt: string) => new MiniNode("#text", txt),
    createRange: () => createMiniRangeStub(body),
    createTreeWalker: (root: MiniNode) => createMiniTreeWalker(root),
    getElementById: (targetId: string) => body.querySelector(`#${targetId}`),
    querySelector: (sel: string) => body.querySelector(sel),
    querySelectorAll: (sel: string) => body.querySelectorAll(sel),
    addEventListener: () => {},
    removeEventListener: () => {}
  };
  stubBrowserGlobals();
}

beforeEach(() => {
  installMiniDomEnv();
  resetHeaderFooterVariants();
  registerPhysicalElementPageResolver(null);
  registerWriterCommentBeforeMutateHook(null);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

it("enforces <= 40 effective lines, zero any, and zero empty catch across all Round 15 owned files", () => {
  const violations = ROUND15_OWNED_FILES.flatMap((rel) => auditOwnedSourceFileWithAst(rel, 40));
  expect(violations).toEqual([]);
});

it("R15-15: preserves range-wrapped comment body on sync/delete/filter/word-count and enforces role locks + undo hook", () => {
  const pageEl = activeDocRef.createElement("div");
  pageEl.innerHTML = `<p>前文<span data-wo-comment="1" data-wo-comment-id="c1" data-comment-text="核对金额">合同核心条款</span><span data-wo-comment="1" data-wo-find-ignore="1" data-comment-text="纯徽标">[纯徽标]</span><del class="wo-rev-del">废弃文字</del></p>`;
  activeDocRef.body.appendChild(pageEl);

  const rangeSpan = pageEl.querySelector("[data-wo-comment-id='c1']") as unknown as HTMLElement;
  const thread = parseCommentThreadFromNode(rangeSpan);
  thread.isResolved = true;
  syncCommentThreadToNode(thread, rangeSpan);
  expect(rangeSpan.textContent).toBe("合同核心条款");
  expect(rangeSpan.dataset.woCommentResolved).toBe("1");

  const filteredHtml = filterDocumentHtmlForView(pageEl.innerHTML, { displayMode: "no_markup" });
  expect(filteredHtml).toContain("合同核心条款");
  expect(filteredHtml).not.toContain("纯徽标");

  const countTexts = extractCleanCountTexts(pageEl as unknown as HTMLElement);
  const metrics = computeWordCountMetrics(countTexts.bodyText, countTexts.notesText, 1, true);
  expect([countTexts.bodyText, metrics.asianChars]).toEqual(["前文合同核心条款", 8]);

  let undoCount = 0;
  let mutateCount = 0;
  const card = buildThreadedCommentCardElement(rangeSpan, pageEl as unknown as HTMLElement, () => { mutateCount += 1; }, () => { undoCount += 1; });
  activeDocRef.body.dataset.dsRoleMode = "fill_forms_only";
  (card as unknown as MiniNode).querySelector(".wo-comment-del-btn")?.click();
  expect(undoCount).toBe(0);

  delete activeDocRef.body.dataset.dsRoleMode;
  deleteCommentThreadNode(rangeSpan, () => { mutateCount += 1; }, () => { undoCount += 1; });
  expect([undoCount, mutateCount, pageEl.textContent]).toEqual([1, 1, "前文合同核心条款[纯徽标]废弃文字"]);
});

it("R15-20: relocates cross-sheet formulas, definedNames, runtimeObjects & guards single-cell shift merges", () => {
  const state: EtSpreadsheetState = createInitialEtState();
  const sheet1: EtWorksheetData = {
    sheetName: "Sheet1",
    cells: { B2: "10", B3: "20", B4: "=B2+B3" },
    styles: { B3: { isBold: true } },
    comments: { B3: "备注3" },
    hyperlinks: { B3: "https://example.com" },
    filterHiddenRows: { 3: true },
    merges: { D2: { rowSpan: 2, colSpan: 2 } },
    runtimeObjects: {
      floatingObjects: [], slicers: [], pivotTables: [], tables: [],
      validationRules: { B3: { type: "LIST", formula1: "=A2:A4" } },
      validationRanges: [{ sqref: "B2:B4", rule: { type: "LIST", formula1: "=D2:D4" } }],
      conditionalRules: [{ id: "cf1", range: "B2:B4", mode: "dataBar" }],
      sparklines: { C3: { kind: "line", sourceRange: "B2:B4", color: "#2563eb" } }
    }
  };
  const sheet2: EtWorksheetData = { sheetName: "Sheet2", cells: { A1: "=SUM(Sheet1!B2:B4)", A2: "=B2+10" }, styles: {} };
  state.sheets = [sheet1, sheet2];
  state.definedNames = { SalesRange: "Sheet1!$B$2:$B$4", "Sheet1!LocalRef": "B3:B4" };

  shiftSheetCellsMergesAndFormulas(sheet1, 3, 2, "row", state);
  expect([sheet2.cells.A1, sheet2.cells.A2]).toEqual(["=SUM(Sheet1!B2:B6)", "=B2+10"]);
  expect([state.definedNames.SalesRange, state.definedNames["Sheet1!LocalRef"]]).toEqual(["Sheet1!$B$2:$B$6", "B5:B6"]);
  expect(sheet1.filterHiddenRows?.[5]).toBe(true);
  expect([
    sheet1.runtimeObjects?.validationRules.B5?.formula1,
    sheet1.runtimeObjects?.validationRanges?.[0]?.sqref,
    sheet1.runtimeObjects?.conditionalRules[0]?.range,
    sheet1.runtimeObjects?.sparklines.C5?.sourceRange
  ]).toEqual(["=A2:A6", "B2:B6", "B2:B6", "B2:B6"]);

  expect(shiftCellsInSingleRowOrCol(sheet1, 2, 1, "right")).toBe(false);
  delete sheet1.merges;
  expect(shiftCellsInSingleRowOrCol(sheet1, 5, 1, "right")).toBe(true);
  expect([sheet1.styles.C5?.isBold, sheet1.comments?.C5, sheet1.hyperlinks?.C5]).toEqual([true, "备注3", "https://example.com"]);
});

it("R15-21: strips overlapping merges on internal/external paste and syncs rowHeights/hiddenRows/DV/filters on sort", () => {
  const state = createInitialEtState();
  const sheet: EtWorksheetData = {
    sheetName: "Data",
    cells: { A1: "店名", B1: "销量", A2: "南店", B2: "100", A3: "北店", B3: "300" },
    styles: {},
    merges: { C2: { rowSpan: 2, colSpan: 2 }, E5: { rowSpan: 2, colSpan: 2 } },
    rowHeights: { 2: 32, 3: 48 },
    hiddenRows: { 2: true },
    isAutoFilterEnabled: true,
    autoFilterHiddenByCol: { 0: ["南店"] },
    filterHiddenRows: { 2: true },
    runtimeObjects: {
      floatingObjects: [], slicers: [], pivotTables: [], tables: [], conditionalRules: [], sparklines: {},
      validationRules: { B2: { type: "LIST", formula1: "100,200" }, B3: { type: "LIST", formula1: "300,400" } }
    }
  };
  state.sheets = [sheet];
  state.activeSheetIndex = 0;

  copyOrCutSelectionToBuffer(sheet, 1, 1, 0, 1, false, { Data: sheet.cells });
  pasteClipboardIntoSheet(sheet, "D3", "all");
  const extGrid = parseHtmlClipboardToGrid(`<table><tr><td>X1</td><td>X2</td></tr></table>`)!;
  applyInterchangeGridToSheet(sheet, "F6", extGrid, "all");
  expect([sheet.merges?.C2, sheet.merges?.E5]).toEqual([undefined, undefined]);

  delete sheet.merges;
  for (const key of ["D3", "E3", "F6", "G6"]) delete sheet.cells[key];
  state.selectedCoord = "B2";
  state.selectionEndCoord = "B3";
  expect(sortWorksheetRowsPreserveRecords(sheet, { minRow: 2, maxRow: 3, minCol: 1, maxCol: 1 }, "sortdesc", (coord) => sheet.cells[coord] ?? "")).toBe(true);
  expect([sheet.cells.A2, sheet.rowHeights?.[2], sheet.rowHeights?.[3], sheet.hiddenRows?.[3]]).toEqual(["北店", 48, 32, true]);
  expect(sheet.runtimeObjects?.validationRules.B2?.formula1).toBe("300,400");

  applyCommandToEtSpreadsheet(state, "SortDesc");
  expect([sheet.filterHiddenRows?.[2], sheet.filterHiddenRows?.[3]]).toEqual([undefined, true]);
});

it("R15-22: enforces readonly/protected lock + undo hooks on DV dropdown & floating picture and strict numeric CF", () => {
  const sheet: EtWorksheetData = {
    sheetName: "LockTest",
    cells: { A2: "East" },
    styles: {},
    runtimeObjects: {
      floatingObjects: [{ id: "p1", kind: "picture", title: "Pic", anchorCoord: "A1", imageUrl: "data:image/png;base64,AA", leftPx: 100, topPx: 80, widthPx: 200, heightPx: 120 }],
      slicers: [], pivotTables: [], tables: [], conditionalRules: [], sparklines: {},
      validationRules: { A2: { type: "LIST", formula1: "East,West" } }
    }
  };
  const td = activeDocRef.createElement("td") as unknown as HTMLTableCellElement;
  let beforeCnt = 0;
  let afterCnt = 0;
  const hooks = { onBeforeMutate: () => { beforeCnt += 1; }, onMutate: () => { afterCnt += 1; } };
  appendValidationDropdownIfPresent(td, "A2", sheet, (_coord, val) => { sheet.cells.A2 = val; }, undefined, hooks);
  const sel = (td as unknown as MiniNode).querySelector("select")!;
  activeDocRef.body.dataset.dsRoleMode = "strict_readonly";
  sel.value = "West";
  sel.dispatchEvent({ type: "change" });
  expect([sheet.cells.A2, beforeCnt]).toEqual(["East", 0]);

  delete activeDocRef.body.dataset.dsRoleMode;
  sel.value = "West";
  sel.dispatchEvent({ type: "change" });
  expect([sheet.cells.A2, beforeCnt, afterCnt]).toEqual(["West", 1, 1]);

  const box = activeDocRef.createElement("div") as unknown as HTMLElement;
  const grip = activeDocRef.createElement("span") as unknown as HTMLElement;
  const picObj = sheet.runtimeObjects!.floatingObjects[0];
  bindPictureBoxDragAndResize(box, grip, picObj, () => {}, sheet, hooks);
  (box as unknown as MiniNode).dispatchEvent({ type: "mousedown", clientX: 10, clientY: 10, target: box });
  const winDisp = window as unknown as WinDispatcherShape;
  winDisp.dispatchWindowEvent("mousemove", { clientX: 40, clientY: 30 });
  winDisp.dispatchWindowEvent("mouseup", {});
  expect([picObj.leftPx, beforeCnt, afterCnt]).toEqual([130, 2, 2]);

  const pool = ["2026年Q1", "1号店", 10, 20, 30];
  expect(EtConditionalFormatEngine.evaluateRule("2026年Q1", { type: "ABOVE_AVERAGE", formatStyle: {} }, pool)).toBe(false);
  expect(EtConditionalFormatEngine.evaluateRule(25, { type: "ABOVE_AVERAGE", formatStyle: {} }, pool)).toBe(true);
  expect(EtConditionalFormatEngine.evaluateRule("2026年Q1", { type: "TOP_N", n: 1, formatStyle: {} }, pool)).toBe(false);
  expect(EtConditionalFormatEngine.evaluateRule(30, { type: "TOP_N", n: 0, formatStyle: {} }, pool)).toBe(false);
  expect(EtConditionalFormatEngine.evaluateRule(30, { type: "TOP_N", n: 1, formatStyle: {} }, ["文本A", "2号店"])).toBe(false);
});

it("R15-23: scales WPP drag/resize by zoom with bleed coords, remaps multi/group clipboard & refreshes slide thumbs", () => {
  restoreWppTabUiState("normal", 50);
  setWppZoomPercent(50);
  const slides = createInitialWppSlides();
  slides[0].stageLayers = [
    { layerId: "g1", layerKind: "shape", leftPx: 20, topPx: 30, widthPx: 100, heightPx: 60, groupId: "grp_orig" },
    { layerId: "g2", layerKind: "shape", leftPx: 140, topPx: 30, widthPx: 100, heightPx: 60, groupId: "grp_orig" }
  ];
  let selectedSlideIdx = 0;
  const viewport = renderWppPresentationCanvas(slides, 0, (nextIdx) => { selectedSlideIdx = nextIdx; }) as unknown as MiniNode;
  activeDocRef.body.appendChild(viewport);

  const g1Dom = viewport.querySelector("[data-layer-id='g1']")!;
  g1Dom.dispatchEvent({ type: "mousedown", clientX: 100, clientY: 100, shiftKey: false, target: g1Dom });
  const winDisp = window as unknown as WinDispatcherShape;
  winDisp.dispatchWindowEvent("mousemove", { clientX: 70, clientY: 80 });
  winDisp.dispatchWindowEvent("mouseup", {});
  expect([slides[0].stageLayers[0].leftPx, slides[0].stageLayers[0].topPx]).toEqual([-40, -10]);

  selectWppStageLayers(["g1", "g2"]);
  applyCommandToWppSlides(slides, 0, "Copy");
  applyCommandToWppSlides(slides, 0, "Paste");
  const pastedGroup = slides[0].stageLayers[2].groupId;
  expect(pastedGroup && pastedGroup !== "grp_orig" && slides[0].stageLayers[3].groupId === pastedGroup).toBe(true);

  slides[0].stageLayers.push({ layerId: "solo", layerKind: "shape", leftPx: 10, topPx: 10, widthPx: 80, heightPx: 50 });
  selectWppStageLayers(["solo"]);
  applyCommandToWppSlides(slides, 0, "Copy");
  applyCommandToWppSlides(slides, 0, "Paste");
  expect([slides[0].stageLayers[slides[0].stageLayers.length - 1].groupId, getSelectedWppLayerIds().length]).toEqual([undefined, 1]);

  selectWppStageLayers([]);
  viewport.dispatchEvent({ type: "keydown", key: "d", ctrlKey: true, metaKey: false, altKey: false, shiftKey: false });
  expect([slides.length, selectedSlideIdx, viewport.querySelectorAll(".wpp-slide-thumb").length]).toEqual([4, 1, 4]);
});

it("R15-25: resolves physical { PAGE }, CJK+Western { WORDS }/{ CHARS }, and F9 readonly lock + undo stack", async () => {
  const pageEl = activeDocRef.createElement("div");
  pageEl.innerHTML = `<p>正文四字 Hello world <span data-wo-comment="1" data-comment-text="批注">合同段</span><span data-wo-comment="1" data-wo-find-ignore="1">[徽标]</span><del class="wo-rev-del">删除词</del><span data-wo-field-code="PAGE">1</span><span data-wo-field-code="WORDS">0</span></p><section class="wo-footnote-store">脚注文本</section>`;
  activeDocRef.body.appendChild(pageEl);

  const pageFieldEl = pageEl.querySelector("[data-wo-field-code='PAGE']")!;
  const wordsFieldEl = pageEl.querySelector("[data-wo-field-code='WORDS']")!;
  registerPhysicalElementPageResolver((_root, target) => (target === (pageFieldEl as unknown as Element) ? 3 : 1));
  expect(resolveAnyElementPageNumber(pageEl as unknown as HTMLElement, pageFieldEl as unknown as Element)).toBe(3);

  const env = collectFieldEnvironmentFromDom(pageEl as unknown as HTMLElement, 5);
  expect(env.plainBodyText).not.toContain("删除词");
  expect(env.plainBodyText).not.toContain("脚注文本");
  expect(env.plainBodyText).not.toContain("徽标");
  refreshAllFieldsInPage(pageEl as unknown as HTMLElement, 5);
  expect([pageFieldEl.textContent, wordsFieldEl.textContent]).toEqual(["3", "10"]);

  let pvUndoCount = 0;
  const view = createWriterTypoPageView(pageEl as unknown as HTMLElement, {
    getPageSetup: () => ({ paperKey: "A4", landscape: false, marginTopTw: 1440, marginBottomTw: 1440, marginLeftTw: 1800, marginRightTw: 1800 }),
    getDecorations: () => ({ ...getHeaderFooterSnapshot(), headerBottomRule: false }),
    onSelectionChange: () => {},
    onObjectFocus: () => {},
    onContentMutated: () => {},
    setHeaderFooterText: () => {},
    onHeaderFooterEditingChange: () => {},
    onBeforeUserMutate: () => { pvUndoCount += 1; }
  });
  view.start();
  await Promise.resolve();
  const hiddenInput = (view.element as unknown as MiniNode).querySelector("textarea")!;
  activeDocRef.body.setAttribute("data-ds-editor-readonly", "true");
  hiddenInput.dispatchEvent({ type: "keydown", key: "F9", altKey: false });
  expect(pvUndoCount).toBe(0);
  activeDocRef.body.removeAttribute("data-ds-editor-readonly");
  hiddenInput.dispatchEvent({ type: "keydown", key: "F9", altKey: false });
  expect(pvUndoCount).toBe(1);
  view.destroy();
});

it("R15-26: overlays HTML table by logical (row, col) grid auto-expanding rows and appends clean Tab row", () => {
  const tblHolder = activeDocRef.createElement("div");
  tblHolder.innerHTML = `<table><tr><td rowspan="2">合并A</td><td>B1</td><td>C1</td></tr><tr><td id="b2">B2</td><td>C2</td></tr></table>`;
  const dstTable = tblHolder.querySelector("table") as unknown as HTMLTableElement;
  const cellB2 = tblHolder.querySelector("#b2") as unknown as HTMLTableCellElement;
  const ok = tryOverlayHtmlTableIntoActiveCell(cellB2, `<table><tr><td>P1</td><td>Q1</td></tr><tr><td>P2</td><td>Q2</td></tr></table>`);
  expect(ok).toBe(true);
  const updatedGrid = buildHtmlTableLogicalGrid(dstTable);
  expect(updatedGrid.rowCount).toBe(3);
  expect([updatedGrid.slots[1][1]?.cell.textContent, updatedGrid.slots[2][1]?.cell.textContent, updatedGrid.slots[2][2]?.cell.textContent]).toEqual(["P1", "P2", "Q2"]);
  const tabRow = appendCleanLogicalTableRow(dstTable);
  expect((tabRow as unknown as MiniNode).cells.length).toBe(3);
});

it("R15-27: resolves section header/footer default|first|even chain and isolates overlay/preset edits per variant", () => {
  setHeaderFooterText("header", "全局默认页眉", "default", 0);
  setHeaderFooterText("header", "全局首页页眉", "first", 0);
  setHeaderFooterText("header", "全局偶页页眉", "even", 0);
  updateHeaderFooterOptions({ isFirstPageDifferent: true, isOddEvenDifferent: true });
  expect([
    resolveSectionHeaderFooterText("header", 1, "first"),
    resolveSectionHeaderFooterText("header", 1, "even"),
    resolveSectionHeaderFooterText("header", 1, "default")
  ]).toEqual(["全局首页页眉", "全局偶页页眉", "全局默认页眉"]);

  toggleSectionLinkToPrevious("header", 1);
  setHeaderFooterText("header", "第二节专属首页", "first", 1);
  setHeaderFooterText("header", "第二节专属默认", "default", 1);
  expect([resolveSectionHeaderFooterText("header", 2, "first"), resolveSectionHeaderFooterText("header", 0, "first")]).toEqual(["第二节专属首页", "全局首页页眉"]);

  const host = activeDocRef.createElement("div");
  const pageEl = activeDocRef.createElement("div");
  pageEl.scrollHeight = 4000;
  pageEl.innerHTML = `<p>S0P1</p><hr data-wo-page-break="1"/><p>S0P2</p><hr data-wo-section-break="nextPage"/><p>S1P3</p><hr data-wo-page-break="1"/><p>S1P4</p>`;
  host.appendChild(pageEl);
  activeDocRef.body.appendChild(host);

  setHeaderFooterSeekMode(pageEl as unknown as HTMLElement, true, 1000, () => {});
  renderMultiPageGapAndHeaderFooterOverlay(pageEl as unknown as HTMLElement, 1000, () => {});
  const hdrBands = host.querySelectorAll(".wo-hf-band[data-wo-hf-zone='header']");
  expect([hdrBands.length, hdrBands[0].textContent, hdrBands[1].textContent, hdrBands[2].textContent]).toEqual([4, "全局首页页眉", "全局偶页页眉", "第二节专属首页"]);

  hdrBands[1].textContent = "新偶页页眉";
  hdrBands[1].dispatchEvent({ type: "input" });
  expect([getHeaderFooterSnapshot().evenHeaderText, getHeaderFooterSnapshot().headerText]).toEqual(["新偶页页眉", "全局默认页眉"]);

  hdrBands[2].focus();
  applyExtendedHeaderFooterCommand(pageEl as unknown as HTMLElement, "pagenumberonheaderandfooter", null, 1000, () => {}, () => {});
  expect(resolveSectionHeaderFooterText("header", 1, "first")).toContain("{PAGE}");
  expect(getHeaderFooterSnapshot().headerText).toBe("全局默认页眉");
});
