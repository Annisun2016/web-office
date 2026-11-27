import { afterEach, beforeEach, describe, expect, it } from "vitest";
import ts from "typescript";
import { renderRibbon } from "../../components/Ribbon";
import type { ComponentRibbonShell, UiRibbonControl, UiRibbonTab } from "../../types/woBundle";
import { renderEtNavigationPaneDom } from "../EtQatAndNavigationPane";
import { createInitialEtState } from "../EtSpreadsheetCanvas";
import { createDefaultFindOptions } from "../FindReplaceQueryEngine";
import { createDefaultPageSetupState } from "../PageSetupSettings";
import { buildWppTaskPaneElement } from "../WppDeepCommandsEngine";
import {
  applyCommandToWppSlides,
  createInitialWppSlides,
  renderWppPresentationCanvas,
  setWppViewMode
} from "../WppPresentationCanvas";
import { applyInsertRichModalCommands } from "../WriterAdvancedCommands";
import { openWriterBordersAndShadingDialog } from "../WriterBordersAndShadingDialog";
import {
  openBulletsNumberingDialog,
  openCustomizeBulletedListDialog
} from "../WriterBulletsNumberingDialog";
import { applyDevelopToolsCommand } from "../WriterDevelopToolsEngine";
import { setSourceDocDisplayMode, syncWriterSourceDocumentsPane } from "../WriterDocumentHost";
import { buildFindReplaceDialogPanel, type FindReplaceDialogHooks } from "../WriterFindReplaceDialog";
import { openInsertNumberDialog } from "../WriterInsertNumberDialog";
import { openInsertPageNumberDialog } from "../WriterInsertPageNumberDialog";
import { openLineNumberOptionsDialog } from "../WriterLineNumberDialog";
import { openMergeCompareDialog } from "../WriterMergeCompareDialog";
import { openWriterPageSetupDialog } from "../WriterPageSetupDialog";
import {
  openChineseTranslationDialog,
  openWriterWordCountDialog
} from "../WriterProofingAndTcscDialogs";
import { toggleWriterSectionNavigationPane } from "../WriterSectionNavigationPane";
import { isWriterSelectionPaneOpen, toggleWriterSelectionPane } from "../WriterSelectionPane";
import { applyWriterSplitWindowCommand } from "../WriterSplitWindow";
import {
  openThesaurusDialog,
  toggleSideBySideView,
  toggleWriterTaskPane
} from "../WriterThesaurusAndSectionFeatures";
import {
  openNewOrModifyStyleDialog,
  toggleWriterStylePane
} from "../WriterStylesPaneAndDialog";
import { createWriterVerticalRuler } from "../WriterVerticalRuler";

interface NodeFsModule {
  readFileSync(filePath: string, encoding: string): string;
}

interface MockRangeLike {
  collapsed: boolean;
  startContainer: R12MockElement;
  selectNodeContents: (node: R12MockElement) => void;
  cloneRange: () => MockRangeLike;
  toString: () => string;
}

const MAX_EFFECTIVE_FN_LINES = 40;
const VOID_TAGS = new Set(["input", "img", "br", "hr", "meta", "link"]);

const R12_MODIFIED_TS_FILES: readonly string[] = [
  "src/components/Ribbon.ts",
  "src/components/RibbonPopupMenu.ts",
  "src/engines/WriterStylesPaneAndDialog.ts",
  "src/engines/WriterPageSetupDialog.ts",
  "src/engines/WriterLineNumberDialog.ts",
  "src/engines/WriterInsertPageNumberDialog.ts",
  "src/engines/WriterInsertNumberDialog.ts",
  "src/engines/WriterMergeCompareDialog.ts",
  "src/engines/WriterBordersAndShadingDialog.ts",
  "src/engines/WriterBulletsNumberingDialog.ts",
  "src/engines/WriterFindReplaceDialog.ts",
  "src/engines/WriterProofingAndTcscDialogs.ts",
  "src/engines/WriterThesaurusAndSectionFeatures.ts",
  "src/engines/WriterSelectionPane.ts",
  "src/engines/WriterSectionNavigationPane.ts",
  "src/engines/WriterDevelopToolsEngine.ts",
  "src/engines/WriterDocumentHost.ts",
  "src/engines/WriterSplitWindow.ts",
  "src/engines/WriterVerticalRuler.ts",
  "src/engines/WriterAdvancedCommands.ts",
  "src/engines/WppDeepCommandsEngine.ts",
  "src/engines/WppPresentationCanvas.ts",
  "src/engines/EtQatAndNavigationPane.ts",
  "src/engines/__tests__/Round12RemainingDarkSubpanels.test.ts"
];

function decodeEntities(rawText: string): string {
  return rawText
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function camelToDataAttr(camelKey: string): string {
  return `data-${camelKey.replace(/[A-Z]/g, (chr) => `-${chr.toLowerCase()}`)}`;
}

function createMockStyleProxy(store: Map<string, string>): Record<string, unknown> {
  return new Proxy({} as Record<string, unknown>, {
    get(_target, propKey: string | symbol) {
      if (typeof propKey !== "string") return undefined;
      if (propKey === "cssText") {
        return Array.from(store.entries()).map(([propName, val]) => `${propName}:${val}`).join(";");
      }
      const kebab = propKey.replace(/[A-Z]/g, (chr) => `-${chr.toLowerCase()}`);
      return store.get(kebab) ?? store.get(propKey) ?? "";
    },
    set(_target, propKey: string | symbol, rawVal: string) {
      if (typeof propKey !== "string") return true;
      if (propKey === "cssText") {
        store.clear();
        for (const chunk of String(rawVal).split(";")) {
          const colonIdx = chunk.indexOf(":");
          if (colonIdx > 0) store.set(chunk.slice(0, colonIdx).trim(), chunk.slice(colonIdx + 1).trim());
        }
        return true;
      }
      store.set(propKey.replace(/[A-Z]/g, (chr) => `-${chr.toLowerCase()}`), String(rawVal));
      return true;
    }
  });
}

function createClassListAdapter(owner: { className: string }) {
  return {
    add: (...names: string[]) => {
      const tokens = new Set(owner.className.split(/\s+/).filter(Boolean));
      for (const item of names) if (item) tokens.add(item);
      owner.className = [...tokens].join(" ");
    },
    remove: (...names: string[]) => {
      const dropSet = new Set(names);
      owner.className = owner.className.split(/\s+/).filter((tok) => tok && !dropSet.has(tok)).join(" ");
    },
    contains: (clsName: string) => owner.className.split(/\s+/).includes(clsName),
    toggle: (clsName: string, force?: boolean) => {
      const hasNow = owner.className.split(/\s+/).includes(clsName);
      const shouldHave = force !== undefined ? force : !hasNow;
      if (shouldHave && !hasNow) {
        owner.className = [...owner.className.split(/\s+/).filter(Boolean), clsName].join(" ");
      } else if (!shouldHave && hasNow) {
        owner.className = owner.className.split(/\s+/).filter((tok) => tok && tok !== clsName).join(" ");
      }
      return shouldHave;
    }
  };
}

function matchesSingleToken(node: R12MockElement, selector: string): boolean {
  const trimmed = selector.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("#")) return node.id === trimmed.slice(1);
  if (trimmed.startsWith(".")) {
    return trimmed.slice(1).split(".").every((cls) => node.classList.contains(cls));
  }
  const attrMatch = trimmed.match(/^([a-z0-9_-]*)\[([a-z0-9_-]+)(?:="([^"]*)"|\^='([^']*)'|\^="([^"]*)")?\]$/i);
  if (attrMatch) {
    const [, tagPart, attrName, exactVal, prefixSingle, prefixDouble] = attrMatch;
    if (tagPart && node.tagName.toLowerCase() !== tagPart.toLowerCase()) return false;
    const actualVal = node.getAttribute(attrName);
    if (actualVal === null) return false;
    const prefixVal = prefixSingle ?? prefixDouble;
    if (prefixVal !== undefined) return actualVal.startsWith(prefixVal);
    return exactVal === undefined ? true : actualVal === exactVal;
  }
  const tagDotMatch = trimmed.match(/^([a-z0-9]+)\.(.+)$/i);
  if (tagDotMatch) {
    if (node.tagName.toLowerCase() !== tagDotMatch[1].toLowerCase()) return false;
    return tagDotMatch[2].split(".").every((cls) => node.classList.contains(cls));
  }
  return node.tagName.toLowerCase() === trimmed.toLowerCase();
}

function collectMatchingDescendants(root: R12MockElement, selectorGroup: string): R12MockElement[] {
  const parts = selectorGroup.split(",").map((seg) => seg.trim()).filter(Boolean);
  const results: R12MockElement[] = [];
  const visit = (curNode: R12MockElement): void => {
    for (const child of curNode.children) {
      if (parts.some((sel) => matchesSingleToken(child, sel))) results.push(child);
      visit(child);
    }
  };
  visit(root);
  return results;
}

function applyParsedAttributes(el: R12MockElement, attrChunk: string): void {
  const attrRegex = /([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  let match = attrRegex.exec(attrChunk);
  while (match) {
    const attrName = match[1];
    const decodedVal = decodeEntities(match[2] ?? match[3] ?? match[4] ?? "");
    el.setAttribute(attrName, decodedVal);
    if (attrName === "value") el.value = decodedVal;
    if (attrName === "checked") el.checked = true;
    match = attrRegex.exec(attrChunk);
  }
}

function parseSimpleHtmlInto(container: R12MockElement, htmlSource: string): void {
  const stack: R12MockElement[] = [container];
  const tokenRe = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9-]+)\s*>|<([a-zA-Z0-9-]+)([^>]*?)(\/?)>|([^<]+)/g;
  let token = tokenRe.exec(htmlSource);
  while (token) {
    const topEl = stack[stack.length - 1] ?? container;
    if (token[1]) {
      if (stack.length > 1) stack.pop();
    } else if (token[2]) {
      const tagLower = token[2].toLowerCase();
      const childEl = new R12MockElement(tagLower);
      applyParsedAttributes(childEl, token[3] ?? "");
      topEl.appendChild(childEl);
      if (!Boolean(token[4]) && !VOID_TAGS.has(tagLower)) stack.push(childEl);
    } else if (token[5]) {
      const textNode = new R12MockElement("#text");
      textNode.nodeType = 3;
      textNode.nodeValue = decodeEntities(token[5]);
      topEl.appendChild(textNode);
    }
    token = tokenRe.exec(htmlSource);
  }
}

class R12MockElement {
  public tagName: string;
  public nodeType = 1;
  public nodeValue: string | null = null;
  public id = "";
  public className = "";
  public name = "";
  public type = "";
  public value = "";
  public placeholder = "";
  public title = "";
  public checked = false;
  public disabled = false;
  public readOnly = false;
  public selected = false;
  public size = 0;
  public rows = 0;
  public scrollTop = 0;
  public scrollLeft = 0;
  public parentElement: R12MockElement | null = null;
  public parentNode: R12MockElement | null = null;
  public children: R12MockElement[] = [];
  public childNodes: R12MockElement[] = [];
  public readonly dataset: Record<string, string | undefined>;
  public readonly classList: ReturnType<typeof createClassListAdapter>;
  private rawText = "";
  private readonly attrs = new Map<string, string>();
  private readonly styleStore = new Map<string, string>();
  private readonly styleProxy: Record<string, unknown>;
  private readonly listeners = new Map<string, Array<(ev: unknown) => void>>();

  public constructor(tag = "div") {
    this.tagName = tag.toUpperCase();
    this.styleProxy = createMockStyleProxy(this.styleStore);
    this.classList = createClassListAdapter(this);
    this.dataset = new Proxy({} as Record<string, string | undefined>, {
      get: (_target, key: string | symbol) => (typeof key === "string" ? this.attrs.get(camelToDataAttr(key)) : undefined),
      set: (_target, key: string | symbol, val: string | undefined) => {
        if (typeof key === "string") {
          const dataKey = camelToDataAttr(key);
          if (val === undefined) this.attrs.delete(dataKey);
          else this.attrs.set(dataKey, String(val));
        }
        return true;
      }
    });
  }

  public get style(): Record<string, unknown> { return this.styleProxy; }
  public set style(cssVal: unknown) {
    if (typeof cssVal === "string") (this.styleProxy as { cssText: string }).cssText = cssVal;
  }

  public get firstElementChild(): R12MockElement | null { return this.children[0] ?? null; }
  public get lastElementChild(): R12MockElement | null { return this.children[this.children.length - 1] ?? null; }
  public get nextSibling(): R12MockElement | null {
    if (!this.parentElement) return null;
    const idx = this.parentElement.children.indexOf(this);
    return idx >= 0 ? (this.parentElement.children[idx + 1] ?? null) : null;
  }

  public get innerText(): string { return this.textContent; }
  public set innerText(val: string) { this.textContent = val; }

  public get textContent(): string {
    if (this.nodeType === 3) return this.nodeValue ?? "";
    if (this.childNodes.length === 0) return this.rawText;
    return this.rawText + this.childNodes.map((nd) => nd.textContent).join("");
  }

  public set textContent(val: string) {
    this.rawText = String(val ?? "");
    if (this.nodeType === 3) this.nodeValue = this.rawText;
    this.children = [];
    this.childNodes = [];
  }

  public get innerHTML(): string {
    if (this.childNodes.length === 0) return this.rawText;
    return this.childNodes.map((nd) => (nd.nodeType === 3 ? (nd.nodeValue ?? "") : nd.outerHTML)).join("");
  }

  public set innerHTML(htmlStr: string) {
    this.textContent = "";
    if (htmlStr) parseSimpleHtmlInto(this, htmlStr);
  }

  public get outerHTML(): string {
    const tagLow = this.tagName.toLowerCase();
    const clsAttr = this.className ? ` class="${this.className}"` : "";
    const idAttr = this.id ? ` id="${this.id}"` : "";
    const dataAttrs = Array.from(this.attrs.entries())
      .filter(([attrKey]) => attrKey !== "id" && attrKey !== "class" && attrKey !== "style")
      .map(([attrKey, attrVal]) => ` ${attrKey}="${attrVal}"`)
      .join("");
    const styleTxt = (this.styleProxy as { cssText: string }).cssText;
    const styleAttr = styleTxt ? ` style="${styleTxt}"` : "";
    return `<${tagLow}${idAttr}${clsAttr}${dataAttrs}${styleAttr}>${this.innerHTML}</${tagLow}>`;
  }

  public setAttribute(attrKey: string, attrVal: string): void {
    const str = String(attrVal);
    if (attrKey === "id") this.id = str;
    else if (attrKey === "class") this.className = str;
    else if (attrKey === "style") (this.styleProxy as { cssText: string }).cssText = str;
    this.attrs.set(attrKey, str);
  }

  public getAttribute(attrKey: string): string | null {
    if (attrKey === "id") return this.id || null;
    if (attrKey === "class") return this.className || null;
    return this.attrs.get(attrKey) ?? null;
  }

  public hasAttribute(attrKey: string): boolean { return this.getAttribute(attrKey) !== null; }

  public appendChild<T extends R12MockElement>(child: T): T {
    if (child.parentElement) child.remove();
    child.parentElement = this;
    child.parentNode = this;
    this.childNodes.push(child);
    if (child.nodeType === 1) this.children.push(child);
    if (this.tagName === "SELECT" && child.tagName === "OPTION" && (child.selected || !this.value)) {
      this.value = child.value;
    }
    return child;
  }

  public append(...items: Array<R12MockElement | string>): void {
    for (const item of items) {
      if (typeof item === "string") {
        const txt = new R12MockElement("#text");
        txt.nodeType = 3;
        txt.nodeValue = item;
        this.appendChild(txt);
      } else {
        this.appendChild(item);
      }
    }
  }

  public prepend(...items: R12MockElement[]): void {
    for (let i = items.length - 1; i >= 0; i -= 1) {
      this.insertBefore(items[i], this.children[0] ?? null);
    }
  }

  public insertBefore<T extends R12MockElement>(newNode: T, refNode: R12MockElement | null): T {
    if (!refNode) return this.appendChild(newNode);
    if (newNode.parentElement) newNode.remove();
    newNode.parentElement = this;
    newNode.parentNode = this;
    const childIdx = this.children.indexOf(refNode);
    if (childIdx >= 0) this.children.splice(childIdx, 0, newNode);
    else this.children.push(newNode);
    const nodeIdx = this.childNodes.indexOf(refNode);
    if (nodeIdx >= 0) this.childNodes.splice(nodeIdx, 0, newNode);
    else this.childNodes.push(newNode);
    return newNode;
  }

  public replaceChildren(...items: R12MockElement[]): void {
    this.children = [];
    this.childNodes = [];
    this.rawText = "";
    this.append(...items);
  }

  public cloneNode(): R12MockElement {
    const copy = new R12MockElement(this.tagName.toLowerCase());
    copy.innerHTML = this.innerHTML;
    return copy;
  }

  public remove(): void {
    if (!this.parentElement) return;
    const par = this.parentElement;
    par.children = par.children.filter((ch) => ch !== this);
    par.childNodes = par.childNodes.filter((ch) => ch !== this);
    this.parentElement = null;
    this.parentNode = null;
  }

  public querySelector(selector: string): R12MockElement | null {
    return collectMatchingDescendants(this, selector)[0] ?? null;
  }

  public querySelectorAll(selector: string): R12MockElement[] {
    return collectMatchingDescendants(this, selector);
  }

  public getBoundingClientRect(): DOMRect {
    return { left: 40, top: 60, right: 220, bottom: 92, width: 180, height: 32, x: 40, y: 60, toJSON: () => ({}) };
  }

  public addEventListener(eventName: string, cb: (ev: unknown) => void): void {
    const list = this.listeners.get(eventName) ?? [];
    list.push(cb);
    this.listeners.set(eventName, list);
  }

  public dispatchEvent(): boolean { return true; }
  public focus(): void { /* headless noop */ }
  public select(): void { /* headless noop */ }
  public closest(selector: string): R12MockElement | null {
    let cur: R12MockElement | null = this;
    while (cur) {
      if (selector.split(",").some((part) => matchesSingleToken(cur!, part))) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  public click(): void {
    for (const fn of this.listeners.get("click") ?? []) {
      fn({ target: this, button: 0, preventDefault: () => {}, stopPropagation: () => {} });
    }
  }

  public contains(other: R12MockElement | null): boolean {
    let cur: R12MockElement | null = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }
}

function createMockRange(defaultTarget: R12MockElement): MockRangeLike {
  const rng: MockRangeLike = {
    collapsed: true,
    startContainer: defaultTarget,
    selectNodeContents: (node: R12MockElement) => {
      rng.startContainer = node;
    },
    cloneRange: () => createMockRange(rng.startContainer),
    toString: () => ""
  };
  return rng;
}

function createMockDocument(body: R12MockElement, docEl: R12MockElement): Record<string, unknown> {
  return {
    body,
    documentElement: docEl,
    activeElement: null,
    createElement: (tag: string) => new R12MockElement(tag),
    createTextNode: (txt: string) => {
      const node = new R12MockElement("#text");
      node.nodeType = 3;
      node.nodeValue = txt;
      return node;
    },
    createRange: () => createMockRange(body),
    getElementById: (idVal: string) => body.querySelector(`#${idVal}`),
    querySelector: (sel: string) => body.querySelector(sel),
    querySelectorAll: (sel: string) => body.querySelectorAll(sel),
    addEventListener: () => {},
    removeEventListener: () => {}
  };
}

function createMockWindow(mockDoc: Record<string, unknown>): Record<string, unknown> {
  const storageMap = new Map<string, string>();
  return {
    innerWidth: 1280,
    innerHeight: 800,
    document: mockDoc,
    localStorage: {
      getItem: (key: string) => storageMap.get(key) ?? null,
      setItem: (key: string, val: string) => { storageMap.set(key, val); }
    },
    setTimeout: (cb: () => void) => setTimeout(cb, 0),
    clearTimeout: (timerId: ReturnType<typeof setTimeout>) => clearTimeout(timerId),
    getSelection: () => ({ rangeCount: 0, removeAllRanges: () => {}, addRange: () => {}, toString: () => "" }),
    getComputedStyle: () => ({ fontFamily: "Calibri", fontSize: "12pt", fontWeight: "400", fontStyle: "normal", color: "#1f2329" }),
    addEventListener: () => {},
    removeEventListener: () => {}
  };
}

function installDarkMockDom(): { body: R12MockElement; pageEl: HTMLElement; cleanup: () => void } {
  const docEl = new R12MockElement("html");
  docEl.setAttribute("data-ds-theme", "dark");
  const body = new R12MockElement("body");
  docEl.appendChild(body);
  const outer = new R12MockElement("div");
  outer.className = "wo-workspace-main writer-workspace-body";
  const viewport = new R12MockElement("div");
  const page = new R12MockElement("div");
  page.id = "wo-writer-active-page";
  page.innerHTML = "<p>Hello Dark Theme Subpanels</p>";
  viewport.appendChild(page);
  outer.appendChild(viewport);
  body.appendChild(outer);

  const mockDoc = createMockDocument(body, docEl);
  const mockWin = createMockWindow(mockDoc);
  const globals = globalThis as Record<string, unknown>;
  const prev = { doc: globals.document, win: globals.window, el: globals.HTMLElement };
  globals.document = mockDoc;
  globals.window = mockWin;
  globals.HTMLElement = R12MockElement;
  return {
    body,
    pageEl: page as unknown as HTMLElement,
    cleanup: () => {
      globals.document = prev.doc;
      globals.window = prev.win;
      globals.HTMLElement = prev.el;
    }
  };
}

function countEffectiveBodyLines(lines: readonly string[], startLine: number, endLine: number): number {
  let count = 0;
  for (let idx = startLine + 1; idx < endLine; idx += 1) {
    const trimmed = (lines[idx] ?? "").trim();
    if (trimmed !== "" && !trimmed.startsWith("//") && !trimmed.startsWith("/*") && !trimmed.startsWith("*")) {
      count += 1;
    }
  }
  return count;
}

function isDescribeCallArrow(node: ts.Node): boolean {
  if (!ts.isArrowFunction(node) || !ts.isCallExpression(node.parent)) return false;
  const callee = node.parent.expression;
  return ts.isIdentifier(callee) && callee.text === "describe";
}

function auditTypeScriptSource(filePath: string, sourceText: string): string[] {
  const issues: string[] = [];
  const lines = sourceText.split(/\r?\n/);
  const sf = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.ES2022, true);
  const visit = (node: ts.Node): void => {
    if (node.kind === ts.SyntaxKind.AnyKeyword) {
      const pos = sf.getLineAndCharacterOfPosition(node.getStart(sf));
      issues.push(`${filePath}:${pos.line + 1} forbidden any`);
    }
    if (ts.isCatchClause(node) && node.block.statements.length === 0) {
      const pos = sf.getLineAndCharacterOfPosition(node.getStart(sf));
      issues.push(`${filePath}:${pos.line + 1} empty catch`);
    }
    if (
      !isDescribeCallArrow(node) &&
      (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node) || ts.isConstructorDeclaration(node) ||
        ts.isArrowFunction(node) || ts.isFunctionExpression(node)) &&
      node.body && ts.isBlock(node.body)
    ) {
      const sLine = sf.getLineAndCharacterOfPosition(node.body.getStart(sf)).line;
      const eLine = sf.getLineAndCharacterOfPosition(node.body.getEnd()).line;
      const eff = countEffectiveBodyLines(lines, sLine, eLine);
      if (eff > MAX_EFFECTIVE_FN_LINES) issues.push(`${filePath}:${sLine + 1} fn effective lines=${eff}`);
    }
    if ((ts.isVariableDeclaration(node) || ts.isParameter(node)) && ts.isIdentifier(node.name)) {
      const ident = node.name.text;
      if (ident.length === 1 && ident !== "i" && ident !== "j" && ident !== "k") {
        const pos = sf.getLineAndCharacterOfPosition(node.getStart(sf));
        issues.push(`${filePath}:${pos.line + 1} single-letter var '${ident}'`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return issues;
}

describe("Round 12 Frontend 2B-1: R12-13 ~ R12-19 全系剩余二级子面板深色模式收官验证", () => {
  let env: ReturnType<typeof installDarkMockDom> | null = null;

  beforeEach(() => {
    env = installDarkMockDom();
  });

  afterEach(() => {
    setSourceDocDisplayMode("none");
    setWppViewMode("normal");
    if (isWriterSelectionPaneOpen() && env) toggleWriterSelectionPane(env.pageEl);
    env?.cleanup();
    env = null;
  });

  it("R12-13: Writer 样式任务窗格、行菜单、格式弹出菜单与新建样式弹窗接入深色变量且预览框防白底白字", () => {
    const pageEl = env!.pageEl;
    toggleWriterStylePane(pageEl, () => {});
    const stylePane = document.getElementById("wo-writer-style-pane")!;
    expect(stylePane).not.toBeNull();
    expect(stylePane.style.background).toContain("var(--surface-bg");
    expect(stylePane.outerHTML).not.toContain("color:#1f2329;");

    const firstRow = stylePane.querySelector<HTMLElement>("[data-wo-style-row]")!;
    const dropBtn = firstRow.children[1] as HTMLElement;
    dropBtn.click();
    const rowMenu = document.querySelector<HTMLElement>(".wo-style-item-menu")!;
    expect(rowMenu).not.toBeNull();
    expect(rowMenu.style.background).toContain("var(--surface-bg");

    openNewOrModifyStyleDialog(pageEl, undefined, () => {});
    const styleDlg = document.getElementById("wo-custom-style-dialog")!;
    const previewBox = styleDlg.querySelector<HTMLElement>(".wo-style-preview-box")!;
    expect(previewBox.style.background).toBe("#ffffff");
    expect(previewBox.style.color).toBe("#1f2329");

    const fmtBtn = styleDlg.querySelector<HTMLElement>('[data-object-name="pmbFormatn"]')!;
    fmtBtn.click();
    const fmtMenu = styleDlg.querySelector<HTMLElement>(".wo-style-fmt-menu")!;
    expect(fmtMenu.style.background).toContain("var(--surface-bg");
    toggleWriterStylePane(pageEl, () => {});
  });

  it("R12-14: 5 大 Writer 对话框（页面设置/行号/页码/数字/文档比对）消除内联黑字与纸张方向硬编码白底", () => {
    const pageEl = env!.pageEl;
    openWriterPageSetupDialog(createDefaultPageSetupState(), "margins", { onApply: () => {} });
    const pageSetupDlg = document.getElementById("wo-page-setup-dialog")!;
    const portraitBtn = pageSetupDlg.querySelector<HTMLElement>('[data-object-name="rcPortrait"]')!;
    const landscapeBtn = pageSetupDlg.querySelector<HTMLElement>('[data-object-name="rcLandscape"]')!;
    expect(portraitBtn.style.background).toContain("rgba(59, 130, 246, 0.18)");
    expect(landscapeBtn.style.background).toContain("var(--shell-bg");
    landscapeBtn.click();
    expect(landscapeBtn.style.background).toContain("rgba(59, 130, 246, 0.18)");
    expect(portraitBtn.style.background).toContain("var(--shell-bg");

    openLineNumberOptionsDialog(
      { isEnabled: true, startAt: 1, distanceMm: null, countBy: 1, restartMode: "page", isBlankLineSkipped: false },
      () => {}
    );
    expect(document.getElementById("wo-writer-form-dialog")!.outerHTML).not.toContain("color:#1f2329");

    openInsertPageNumberDialog(() => {});
    expect(document.getElementById("wo-writer-form-dialog")!.outerHTML).not.toContain("color:#1f2329");

    openInsertNumberDialog(pageEl, () => {});
    expect(document.getElementById("wo-writer-form-dialog")!.outerHTML).not.toContain("color:#1f2329");

    openMergeCompareDialog(pageEl, () => {});
    expect(document.getElementById("wo-writer-form-dialog")!.outerHTML).not.toContain("color:#1f2329");
  });

  it("R12-15: 边框和底纹与项目符号和编号弹窗消除预设卡片及四边按钮内联白底覆盖", () => {
    const pageEl = env!.pageEl;
    openWriterBordersAndShadingDialog(pageEl, "border", null, () => {});
    const borderDlg = document.getElementById("wo-borders-shading-dialog")!;
    const boxPreset = borderDlg.querySelector<HTMLElement>('[data-object-name="Borders_Box"]')!;
    const topSideBtn = borderDlg.querySelector<HTMLElement>('[data-object-name="btn_border_top"]')!;
    expect(boxPreset.style.background).toContain("var(--shell-bg");
    boxPreset.click();
    expect(boxPreset.classList.contains("is-selected")).toBe(true);
    expect(boxPreset.style.background).toContain("rgba(59, 130, 246, 0.18)");
    expect(topSideBtn.style.background).toContain("rgba(59, 130, 246, 0.18)");

    openBulletsNumberingDialog(
      "custom",
      { listTag: null, styleCode: "none", bulletText: "", textIndentCm: 0.74 },
      () => {}
    );
    const listDlg = document.getElementById("wo-writer-form-dialog")!;
    expect(listDlg.outerHTML).not.toMatch(/background:\s*#fff(?:fff)?[;"]/i);

    openCustomizeBulletedListDialog(
      { listTag: "ul", styleCode: "bullet-custom", labelKey: "", bulletText: "●", isContinue: false },
      () => {}
    );
    const customBulletDlg = document.getElementById("wo-customize-bullet-dialog")!;
    expect(customBulletDlg.outerHTML).not.toMatch(/background:\s*#fff(?:fff)?[;"]/i);
  });

  it("R12-16: 高级查找替换标题、底部 4 个弹出菜单与定位目标列表框接入深色表面变量", () => {
    const hooks: FindReplaceDialogHooks = {
      options: createDefaultFindOptions(),
      onQueryChanged: () => {},
      onReplaceChanged: () => {},
      onOptionsChanged: () => {},
      onFindStep: () => {},
      onReplaceOne: () => {},
      onReplaceAll: () => {},
      onHighlightAll: () => {},
      onExecuteGoTo: () => {},
      onClose: () => {}
    };
    const handle = buildFindReplaceDialogPanel(hooks);
    document.body.appendChild(handle.root);
    expect(handle.root.outerHTML).not.toContain("color:#1f2329");

    for (const btnName of ["btnFindFormat", "btnFindSpecial", "btnFindHighlight", "btnFindScope"]) {
      handle.root.querySelector<HTMLElement>(`[data-object-name="${btnName}"]`)!.click();
      const inlineMenu = handle.root.querySelector<HTMLElement>(".wo-fr-inline-menu")!;
      expect(inlineMenu).not.toBeNull();
      expect(inlineMenu.style.background).toContain("var(--surface-bg");
      expect(inlineMenu.style.color).toContain("var(--text-primary");
    }

    handle.setActiveTab("goto");
    const gotoSelect = handle.root.querySelector<HTMLElement>('[data-object-name="lswGotoWhat"]')!;
    expect(gotoSelect.style.background).toContain("var(--surface-bg");
    expect(gotoSelect.style.color).toContain("var(--text-primary");
  });

  it("R12-17: 字数统计、同义词库、选择/章节/任务/XML/源文档/拆分窗格与垂直标尺全面深色适配", () => {
    const pageEl = env!.pageEl;
    openWriterWordCountDialog(pageEl, 2);
    expect(document.getElementById("wo-word-count-dialog")!.outerHTML).not.toContain("background:#f8fafc;");
    openChineseTranslationDialog(pageEl, () => {});
    expect(document.getElementById("wo-chinese-translation-dialog")).not.toBeNull();
    openThesaurusDialog(() => {}, pageEl);
    expect(document.getElementById("wo-thesaurus-dialog")!.outerHTML).not.toContain("background:#f8fafc;");

    toggleWriterSelectionPane(pageEl);
    expect(document.getElementById("wo-writer-selection-pane")!.style.background).toContain("var(--surface-bg");
    toggleWriterSectionNavigationPane(pageEl, () => {}, () => {});
    expect(document.getElementById("wo-writer-section-nav-pane")!.style.background).toContain("var(--shell-bg");
    toggleWriterTaskPane(pageEl);
    expect(document.getElementById("wo-writer-task-pane")!.style.background).toContain("var(--surface-bg");
    toggleSideBySideView(pageEl);
    expect(document.getElementById("wo-writer-side-by-side")!.outerHTML).not.toContain("background:#fff;");
    applyDevelopToolsCommand(pageEl, "togglexmlmappingpane", () => {});
    expect(document.getElementById("wo-writer-xml-mapping-pane")!.style.background).toContain("var(--surface-bg");

    setSourceDocDisplayMode("both");
    syncWriterSourceDocumentsPane(pageEl);
    expect(document.getElementById("wo-writer-source-docs-pane")!.outerHTML).not.toContain("background:#ffffff;");
    applyWriterSplitWindowCommand(pageEl, "horzsplitwindow");
    expect(document.getElementById("wo-writer-split-pane")!.outerHTML).not.toContain("background:#ffffff;");

    const ruler = createWriterVerticalRuler(pageEl, () => {});
    ruler.update({ pageTopPx: 0, pageHeightTw: 16838, marginTopTw: 1440, marginBottomTw: 1440, isHidden: false });
    expect(ruler.element.style.background).toContain("var(--surface-bg");
    expect(ruler.element.querySelector(".wo-vert-ruler-band")).not.toBeNull();
  });

  it("R12-18 & R12-19: WPP 任务窗格/浏览视图/查找高亮、ET 导航窗格、Ribbon 上下文标签与高级弹窗深色化", () => {
    const slides = createInitialWppSlides();
    const wppPane = buildWppTaskPaneElement(slides, 0, () => {});
    expect(wppPane.style.background).toContain("var(--surface-bg");

    applyCommandToWppSlides(slides, 0, "Find", slides[0].headline.slice(0, 2));
    const normalStage = renderWppPresentationCanvas(slides, 0, () => {}, () => {});
    expect(normalStage.outerHTML).not.toContain("#fffbeb");
    setWppViewMode("sorter");
    const sorterStage = renderWppPresentationCanvas(slides, 0, () => {}, () => {});
    const sorterGrid = sorterStage.querySelector<HTMLElement>(".wpp-slide-sorter-grid")!;
    expect(sorterGrid.style.background).toContain("var(--canvas-bg");

    const etNav = renderEtNavigationPaneDom(createInitialEtState(), {}, () => {}, () => {});
    expect(etNav.style.background).toContain("var(--surface-bg");
    expect(etNav.querySelector(".et-nav-node-btn.is-active")).not.toBeNull();

    const pageCtrl = { id: "Start_PageIndexChanged", label: "Page", xmlTag: "button", controlType: "0" } as unknown as UiRibbonControl;
    const ctxTab: UiRibbonTab = {
      id: "CT_TableTools", xmlTag: "tab", title: "Table Tools", rawText: "Table Tools",
      rbHotKey: "", delayloadPath: "", isContextual: true, contextColor: "#2563eb",
      groups: [{ id: "RB_Test", xmlTag: "group", title: "Test", rawTitle: "Test", iconUrl: "", controls: [pageCtrl] }]
    };
    const shell = { ribbonTabs: [ctxTab] } as unknown as ComponentRibbonShell;
    const ribbonEl = renderRibbon(shell, "CT_TableTools", {
      onSelectRibbonTab: () => {}, onExecuteCommand: () => {}, onExecuteFileAction: () => {}
    }, ["CT_TableTools"], "writer");
    const activeCtxBtn = ribbonEl.querySelector<HTMLElement>(".ribbon-tab.contextual.active")!;
    expect(activeCtxBtn.style.background).toContain("var(--surface-bg");
    expect(ribbonEl.querySelector<HTMLElement>(".ribbon-pdf-page-input")!.style.background).toContain("var(--shell-bg");

    applyInsertRichModalCommands(env!.pageEl, "hyperlink");
    const advModal = document.getElementById("wo-native-modal")!;
    expect(advModal.querySelector(".wo-modal-header")).not.toBeNull();
    expect(advModal.outerHTML).not.toContain("#f3f5f8");
  });

  it("shell.css 深色规则契约与全量 24 个涉及 TS 文件的 AST 质量门禁（<= 40 有效行、零 any、零单字母变量）", async () => {
    const fsSpec = "node:fs";
    const fsMod = (await import(/* @vite-ignore */ fsSpec)) as unknown as NodeFsModule;
    const cssText = fsMod.readFileSync("src/styles/shell.css", "utf-8");

    for (const requiredRule of [
      "--surface-bg: #1e293b;",
      "--border-color: #475569;",
      'html[data-ds-theme="dark"] .ribbon-tab.contextual.active',
      'html[data-ds-theme="dark"] .ribbon-inline-margin-spin input',
      'html[data-ds-theme="dark"] #wo-typo-print-preview',
      'html[data-ds-theme="dark"] .wo-typo-preview-toolbar',
      'html[data-ds-theme="dark"] #wo-writer-style-pane',
      'html[data-ds-theme="dark"] .wo-style-item-menu',
      'html[data-ds-theme="dark"] .wo-fr-inline-menu',
      'html[data-ds-theme="dark"] #wo-writer-vert-ruler',
      'html[data-ds-theme="dark"] .wpp-slide-sorter-grid',
      'html[data-ds-theme="dark"] .et-navigation-pane'
    ]) {
      expect(cssText).toContain(requiredRule);
    }

    const allIssues: string[] = [];
    for (const relPath of R12_MODIFIED_TS_FILES) {
      allIssues.push(...auditTypeScriptSource(relPath, fsMod.readFileSync(relPath, "utf-8")));
    }
    expect(allIssues).toEqual([]);
  });
});
