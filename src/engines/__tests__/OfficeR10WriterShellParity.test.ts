import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../i18n";
import { bootstrapWoApplication, syncPdfRibbonZoomInput } from "../../main";
import type { ShellBundle } from "../../types/woBundle";
import {
  applyCommandToWriterPage,
  applyImportedDocxSetup,
  captureActiveWriterTabSetup,
  renderWoWriterCanvas,
  resetWriterTabSetupToDefault,
  setWriterViewMode
} from "../WoWriterCanvas";
import {
  getDocProtectionFullState,
  getDocProtectionSnapshot,
  isCommandAllowedUnderProtection,
  isEditActionBlockedByProtection,
  resetDocProtectionState,
  restoreDocProtectionFromImported,
  toggleDocProtectionTaskPane
} from "../WriterDocProtectionPane";
import { createWriterTypoPageView, type WriterTypoPageViewHost } from "../WriterTypoPageView";
import { openCustomThemeFontsDialog } from "../WriterCoverAndThemeDialogs";
import { openWriterPhoneticGuideDialog } from "../WriterAsianLayoutDialogs";
import { openWriterWatermarkDialog } from "../WriterWatermarkDialog";
import { WriterGovDocSignetBoardEngine } from "../WriterGovDocSignetBoardEngine";
import { setSavedWriterRange } from "../WriterSelectionEngine";
import { resetNotesGlobalSettings } from "../WriterFootnotesEngine";
import { resetHeaderFooterVariants } from "../WriterPaginationAndRuler";
import { DEFAULT_LINE_NUMBERING } from "../LineNumbering";

function camelToDataAttr(camel: string): string {
  return `data-${camel.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`)}`;
}

function dataAttrToCamel(attr: string): string {
  return attr.slice(5).replace(/-([a-z])/g, (_full, ch: string) => ch.toUpperCase());
}

function createStyleProxy(store: Map<string, string>): Record<string, unknown> {
  return new Proxy(store, {
    get(target, prop: string) {
      if (prop === "setProperty") return (k: string, v: string) => target.set(k, v);
      if (prop === "getPropertyValue") return (k: string) => target.get(k) ?? "";
      if (prop === "removeProperty") return (k: string) => target.delete(k);
      if (prop === "cssText") return Array.from(target.entries()).map(([k, v]) => `${k}:${v}`).join(";");
      const kebab = prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
      return target.get(kebab) ?? target.get(prop) ?? "";
    },
    set(target, prop: string, val: string) {
      if (prop === "cssText") {
        target.clear();
        for (const chunk of String(val).split(";")) {
          const idx = chunk.indexOf(":");
          if (idx > 0) target.set(chunk.slice(0, idx).trim(), chunk.slice(idx + 1).trim());
        }
        return true;
      }
      target.set(prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`), String(val));
      return true;
    }
  }) as unknown as Record<string, unknown>;
}

function matchesSimpleToken(node: TestDomNode, token: string): boolean {
  const clean = token.replace(/^:scope\s*>\s*/, "").trim();
  if (!clean) return false;
  if (clean.startsWith("#")) return node.id === clean.slice(1);
  if (clean.startsWith(".")) return node.className.split(/\s+/).includes(clean.slice(1));
  const attrMatch = clean.match(/^([a-zA-Z0-9_-]*)\[([a-zA-Z0-9_-]+)(?:=['"]?([^'"\]]*)['"]?)?\]$/);
  if (attrMatch) {
    const [, tagPrefix, attrName, expectedVal] = attrMatch;
    if (tagPrefix && node.tagName.toLowerCase() !== tagPrefix.toLowerCase()) return false;
    const actual = node.getAttribute(attrName);
    if (actual === null) return false;
    return expectedVal === undefined ? true : actual === expectedVal;
  }
  const clsMatch = clean.match(/^([a-zA-Z0-9_-]+)\.([a-zA-Z0-9_-]+)$/);
  if (clsMatch) {
    return node.tagName.toLowerCase() === clsMatch[1].toLowerCase() && node.className.split(/\s+/).includes(clsMatch[2]);
  }
  return node.tagName.toLowerCase() === clean.toLowerCase();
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
      const next = force !== undefined ? force : !hasCls;
      if (next && !hasCls) owner.className = `${owner.className} ${cls}`.trim();
      if (!next && hasCls) owner.className = owner.className.split(/\s+/).filter((item) => item && item !== cls).join(" ");
      return next;
    }
  };
}

function createDatasetProxy(attrs: Map<string, string>): Record<string, string | undefined> {
  return new Proxy({} as Record<string, string | undefined>, {
    get(_target, key: string) { return attrs.get(camelToDataAttr(key)); },
    set(_target, key: string, val: string | undefined) {
      const attr = camelToDataAttr(key);
      if (val === undefined) attrs.delete(attr);
      else attrs.set(attr, String(val));
      return true;
    },
    deleteProperty(_target, key: string) { attrs.delete(camelToDataAttr(key)); return true; }
  });
}

class TestDomNode {
  public tagName: string;
  public nodeType = 1;
  public id = "";
  public className = "";
  public textContent = "";
  public innerText = "";
  public data = "";
  public value = "";
  public type = "";
  public min = "";
  public max = "";
  public step = "";
  public name = "";
  public contentEditable = "true";
  public checked = false;
  public selected = false;
  public disabled = false;
  public isConnected = true;
  public parentElement: TestDomNode | null = null;
  public parentNode: TestDomNode | null = null;
  public children: TestDomNode[] = [];
  public childNodes: TestDomNode[] = [];
  public dataset: Record<string, string | undefined>;
  public readonly classList: ReturnType<typeof createClassListBridge>;
  private readonly styleProxy: Record<string, unknown>;
  private readonly attrs = new Map<string, string>();
  private readonly styleMap = new Map<string, string>();
  private readonly listeners = new Map<string, Array<(ev: unknown) => void>>();
  private rawHtml = "";

  public constructor(tag = "div") {
    this.tagName = tag.toUpperCase();
    this.styleProxy = createStyleProxy(this.styleMap);
    this.dataset = createDatasetProxy(this.attrs);
    this.classList = createClassListBridge(this);
  }

  public get firstElementChild(): TestDomNode | null { return this.children[0] ?? null; }
  public get style(): Record<string, unknown> { return this.styleProxy; }
  public set style(val: unknown) {
    if (typeof val === "string") (this.styleProxy as { cssText: string }).cssText = val;
  }

  public get innerHTML(): string { return this.rawHtml; }
  public set innerHTML(html: string) {
    this.rawHtml = html;
    this.children = [];
    this.childNodes = [];
    const tagRegex = /<([a-zA-Z0-9]+)(?:\s+([^>]*))?>([\s\S]*?)<\/\1>/g;
    let m = tagRegex.exec(html);
    while (m !== null) {
      const child = new TestDomNode(m[1]);
      const attrReg = /([a-zA-Z0-9_-]+)=["']([^"']*)["']/g;
      let am = attrReg.exec(m[2] ?? "");
      while (am !== null) { child.setAttribute(am[1], am[2]); am = attrReg.exec(m[2] ?? ""); }
      child.textContent = m[3].replace(/<[^>]+>/g, "");
      this.appendChild(child);
      m = tagRegex.exec(html);
    }
  }

  public setAttribute(k: string, v: string): void {
    if (k === "id") this.id = v;
    else if (k === "class") this.className = v;
    else if (k === "style") (this.style as { cssText: string }).cssText = v;
    this.attrs.set(k, v);
  }

  public getAttribute(k: string): string | null {
    if (k === "id") return this.id || null;
    if (k === "class") return this.className || null;
    return this.attrs.get(k) ?? null;
  }

  public hasAttribute(k: string): boolean { return this.getAttribute(k) !== null; }
  public removeAttribute(k: string): void {
    if (k === "id") this.id = "";
    this.attrs.delete(k);
    if (k.startsWith("data-")) delete this.dataset[dataAttrToCamel(k)];
  }

  public appendChild(child: TestDomNode): TestDomNode {
    child.parentElement = this;
    child.parentNode = this;
    if (child.tagName === "OPTION" && child.selected) this.value = child.value;
    if (child.tagName === "OPTION" && !this.value && this.children.length === 0) this.value = child.value;
    if (child.nodeType !== 3) this.children.push(child);
    this.childNodes.push(child);
    return child;
  }

  public replaceWith(replacement: TestDomNode): void {
    if (!this.parentElement) return;
    const parent = this.parentElement;
    const idx = parent.children.indexOf(this);
    replacement.parentElement = parent;
    replacement.parentNode = parent;
    if (idx >= 0) parent.children[idx] = replacement;
    const cIdx = parent.childNodes.indexOf(this);
    if (cIdx >= 0) parent.childNodes[cIdx] = replacement;
    this.parentElement = null;
    this.parentNode = null;
  }

  public replaceChildren(...nodes: Array<TestDomNode | string>): void {
    this.children = [];
    this.childNodes = [];
    this.textContent = "";
    this.append(...nodes);
  }

  public append(...nodes: Array<TestDomNode | string>): void {
    for (const item of nodes) {
      if (typeof item === "string") this.textContent += item;
      else this.appendChild(item);
    }
  }

  public remove(): void {
    if (!this.parentElement) return;
    this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
    this.parentElement.childNodes = this.parentElement.childNodes.filter((c) => c !== this);
    this.parentElement = null;
    this.parentNode = null;
  }

  public contains(other: TestDomNode | null): boolean {
    let cur: TestDomNode | null = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  public closest(sel: string): TestDomNode | null {
    let cur: TestDomNode | null = this;
    while (cur) {
      if (sel.split(",").some((tok) => matchesSimpleToken(cur!, tok))) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  public querySelectorAll<T = TestDomNode>(selector: string): T[] {
    const groups = selector.split(",").map((s) => s.trim()).filter(Boolean);
    const out: T[] = [];
    const walk = (n: TestDomNode): void => {
      if (groups.some((g) => matchesSimpleToken(n, g))) out.push(n as unknown as T);
      for (const ch of n.children) walk(ch);
    };
    for (const ch of this.children) walk(ch);
    return out;
  }

  public querySelector<T = TestDomNode>(selector: string): T | null {
    return this.querySelectorAll<T>(selector)[0] ?? null;
  }

  public addEventListener(evName: string, fn: (ev: unknown) => void): void {
    const list = this.listeners.get(evName) ?? [];
    list.push(fn);
    this.listeners.set(evName, list);
  }

  public dispatchEvent(ev: { type?: string }): boolean {
    for (const fn of this.listeners.get(ev.type ?? "") ?? []) fn(ev);
    return true;
  }

  public click(): void { this.dispatchEvent({ type: "click" }); }
  public focus(): void {}
  public select(): void {}
  public scrollIntoView(): void {}
  public getContext(): Record<string, unknown> {
    return {
      font: "",
      clearRect: () => {},
      fillRect: () => {},
      beginPath: () => {},
      moveTo: () => {},
      lineTo: () => {},
      stroke: () => {},
      save: () => {},
      restore: () => {},
      measureText: (txt: string) => ({ width: txt.length * 8, actualBoundingBoxAscent: 10, actualBoundingBoxDescent: 3 })
    };
  }
  public getBoundingClientRect(): { left: number; top: number; width: number; height: number; right: number; bottom: number } {
    return { left: 0, top: 0, width: 100, height: 60, right: 100, bottom: 60 };
  }
}

function findNodeById(root: TestDomNode, id: string): TestDomNode | null {
  if (root.id === id) return root;
  for (const ch of root.children) {
    const hit = findNodeById(ch, id);
    if (hit) return hit;
  }
  return null;
}

function createComputedStyleMock(el?: TestDomNode): Record<string, unknown> {
  const base: Record<string, unknown> = {
    getPropertyValue: (k: string) => (el?.style as { getPropertyValue?: (p: string) => string })?.getPropertyValue?.(k) ?? "",
    fontSize: "14px",
    fontFamily: "Calibri",
    fontWeight: "400",
    fontStyle: "normal",
    textDecorationLine: "none",
    verticalAlign: "baseline",
    textAlign: "left",
    textAlignLast: "auto",
    direction: "ltr",
    overflowY: "visible"
  };
  return new Proxy(base, {
    get(target, prop: string) {
      return prop in target ? target[prop] : "";
    }
  });
}

function installDomConstructorStubs(): void {
  class MockNode {
    public static readonly ELEMENT_NODE = 1;
    public static readonly TEXT_NODE = 3;
  }
  vi.stubGlobal("Node", MockNode);
  vi.stubGlobal("HTMLElement", TestDomNode);
  vi.stubGlobal("Element", TestDomNode);
  vi.stubGlobal("FontFace", class {
    public load(): Promise<unknown> { return Promise.resolve(this); }
  });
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
  vi.stubGlobal("MutationObserver", class {
    public observe(): void {}
    public disconnect(): void {}
    public takeRecords(): unknown[] { return []; }
  });
}

function installBrowserMocks(docMock: Record<string, unknown>): void {
  installDomConstructorStubs();
  vi.stubGlobal("window", {
    document: docMock,
    innerWidth: 1280,
    innerHeight: 800,
    getComputedStyle: createComputedStyleMock,
    getSelection: () => ({ rangeCount: 0, removeAllRanges: () => {}, addRange: () => {}, setBaseAndExtent: () => {} }),
    localStorage: { getItem: () => "web", setItem: () => {} },
    location: { search: "" },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    setTimeout: () => 1,
    clearTimeout: () => {},
    addEventListener: () => {},
    removeEventListener: () => {}
  });
}

function installTestDomGlobals(): { body: TestDomNode; execCommands: string[] } {
  const head = new TestDomNode("head");
  const body = new TestDomNode("body");
  const execCommands: string[] = [];
  const docMock: Record<string, unknown> = {
    head,
    body,
    fonts: { add: () => {}, ready: Promise.resolve() },
    activeElement: null,
    documentElement: new TestDomNode("html"),
    createElement: (tag: string) => new TestDomNode(tag),
    createTextNode: (txt: string) => Object.assign(new TestDomNode("#text"), { nodeType: 3, textContent: txt, data: txt }),
    createDocumentFragment: () => new TestDomNode("fragment"),
    createRange: () => ({ selectNodeContents: () => {}, collapse: () => {}, setStart: () => {}, setEnd: () => {}, cloneRange: () => ({}) }),
    execCommand: (cmd: string) => { execCommands.push(cmd); return true; },
    getElementById: (id: string) => findNodeById(body, id) ?? findNodeById(head, id),
    querySelector: (sel: string) => body.querySelector(sel) ?? head.querySelector(sel),
    querySelectorAll: (sel: string) => [...head.querySelectorAll(sel), ...body.querySelectorAll(sel)],
    addEventListener: () => {},
    removeEventListener: () => {}
  };
  const emptyDictBundle = { pinyinMap: {}, polyphoneWords: {}, secPhrases: {}, firRules: [], wordFreq: {}, wordArtPresets: [], themes: [] };
  vi.stubGlobal("fetch", () => Promise.resolve({ ok: true, json: () => Promise.resolve(emptyDictBundle) }));
  vi.stubGlobal("document", docMock);
  installBrowserMocks(docMock);
  return { body, execCommands };
}

function collectNodeAllTextAndValues(root: unknown): string {
  const node = root as TestDomNode;
  const parts: string[] = [node.textContent ?? "", node.value ?? ""];
  for (const ch of node.children ?? []) {
    parts.push(collectNodeAllTextAndValues(ch));
  }
  return parts.join(" ");
}

function createTestPageViewHost(counters: { beforeMutate: number; mutated: number }): WriterTypoPageViewHost {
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
      headerText: "",
      footerTemplate: "",
      headerBottomRule: false,
      lineNumbering: { ...DEFAULT_LINE_NUMBERING }
    }),
    onSelectionChange: () => {},
    onObjectFocus: () => {},
    onContentMutated: () => { counters.mutated += 1; },
    setHeaderFooterText: () => {},
    onHeaderFooterEditingChange: () => {},
    onBeforeUserMutate: () => { counters.beforeMutate += 1; }
  };
}

function verifyPageViewShortcutProtectionAndUndo(execCommands: string[]): void {
  if (typeof document === "undefined") return;
  const article = document.createElement("article");
  document.body.appendChild(article);
  const counters = { beforeMutate: 0, mutated: 0 };
  const pageView = createWriterTypoPageView(article, createTestPageViewHost(counters));
  document.body.appendChild(pageView.element);
  pageView.start();
  const typoInput = pageView.element.querySelector<HTMLElement>(".wo-typo-input")!;

  restoreDocProtectionFromImported({ edit: "readOnly", enforcement: true }, article);
  const blockedEv = { type: "keydown", key: "b", ctrlKey: true, metaKey: true, altKey: false, shiftKey: false, preventDefault: vi.fn(), stopPropagation: vi.fn() };
  typoInput.dispatchEvent(blockedEv as unknown as Event);
  expect(blockedEv.preventDefault).toHaveBeenCalledTimes(1);
  expect(counters.beforeMutate).toBe(0);
  expect(counters.mutated).toBe(0);
  expect(execCommands).toEqual([]);

  resetDocProtectionState(article);
  const allowedEv = { type: "keydown", key: "b", ctrlKey: true, metaKey: true, altKey: false, shiftKey: false, preventDefault: vi.fn(), stopPropagation: vi.fn() };
  typoInput.dispatchEvent(allowedEv as unknown as Event);
  expect(allowedEv.preventDefault).toHaveBeenCalledTimes(1);
  expect(counters.beforeMutate).toBe(1);
  expect(counters.mutated).toBe(1);
  pageView.destroy();
}

function verifyWebViewShortcutAndBeforeInputProtection(): void {
  if (typeof document === "undefined") return;
  setWriterViewMode("web");
  let beforeMutateCalls = 0;
  const host = renderWoWriterCanvas("<p>Body</p>", () => {}, undefined, "tab-web-1", () => { beforeMutateCalls += 1; });
  document.body.appendChild(host);
  const page = host.querySelector<HTMLElement>("#wo-writer-active-page")!;

  restoreDocProtectionFromImported(
    { edit: "readOnly", enforcement: true, isFormatLimited: true, isEditLimited: false },
    page
  );
  for (const inputType of ["formatBold", "formatItalic", "formatUnderline"]) {
    const biEv = { type: "beforeinput", inputType, preventDefault: vi.fn() };
    page.dispatchEvent(biEv as unknown as Event);
    expect(biEv.preventDefault).toHaveBeenCalledTimes(1);
  }
  for (const key of ["b", "i", "u"]) {
    const kdEv = { type: "keydown", key, ctrlKey: true, metaKey: true, altKey: false, shiftKey: false, preventDefault: vi.fn(), stopPropagation: vi.fn() };
    page.dispatchEvent(kdEv as unknown as Event);
    expect(kdEv.preventDefault).toHaveBeenCalledTimes(1);
  }
  expect(beforeMutateCalls).toBe(0);

  resetDocProtectionState(page);
  const allowedKeyEv = { type: "keydown", key: "b", ctrlKey: true, metaKey: true, altKey: false, shiftKey: false, preventDefault: vi.fn(), stopPropagation: vi.fn() };
  page.dispatchEvent(allowedKeyEv as unknown as Event);
  expect(allowedKeyEv.preventDefault).not.toHaveBeenCalled();
  expect(beforeMutateCalls).toBe(1);
}

function startFormatOnlyProtectionWithPassword(pageEl: HTMLElement, pwd: string): void {
  toggleDocProtectionTaskPane(pageEl, () => {}, () => {});
  const pane = document.getElementById("wo-doc-protection-pane")!;
  const fmtChk = pane.querySelector<HTMLInputElement>("[data-object-name='chkLimitFormatting']")!;
  const editChk = pane.querySelector<HTMLInputElement>("[data-object-name='chkAllowOnlyEditing']")!;
  fmtChk.checked = true;
  fmtChk.dispatchEvent({ type: "change" } as unknown as Event);
  editChk.checked = false;
  editChk.dispatchEvent({ type: "change" } as unknown as Event);

  pane.querySelector<HTMLButtonElement>("[data-object-name='pbStartEnforcing']")!.click();
  const startDlg = document.getElementById("wo-start-protection-dialog")!;
  startDlg.querySelector<HTMLInputElement>("[data-object-name='edPassword1']")!.value = pwd;
  startDlg.querySelector<HTMLInputElement>("[data-object-name='edPassword2']")!.value = pwd;
  startDlg.querySelector<HTMLButtonElement>("[data-role='confirm']")!.click();
}

function verifyUnlockRequiresSavedPassword(pageEl: HTMLElement, expectedPwd: string): void {
  document.getElementById("wo-doc-protection-pane")?.remove();
  toggleDocProtectionTaskPane(pageEl, () => {}, () => {});
  const pane = document.getElementById("wo-doc-protection-pane")!;
  pane.querySelector<HTMLButtonElement>("[data-object-name='pbStopProtection']")!.click();

  const stopDlg = document.getElementById("wo-stop-protection-dialog")!;
  expect(stopDlg).not.toBeNull();
  const pwdInput = stopDlg.querySelector<HTMLInputElement>("[data-object-name='edUnlockPassword']")!;
  const confirmBtn = stopDlg.querySelector<HTMLButtonElement>("[data-role='confirm']")!;

  pwdInput.value = "wrong-pass";
  confirmBtn.click();
  expect(getDocProtectionSnapshot().isEnforced).toBe(true);

  pwdInput.value = expectedPwd;
  confirmBtn.click();
  expect(getDocProtectionSnapshot().isEnforced).toBe(false);
  expect(getDocProtectionSnapshot().hasPassword).toBe(false);
}

function verifyMultiTabProtectionPasswordAndFormatLimitSnapshot(): void {
  if (typeof document === "undefined") return;
  const outer = document.createElement("div");
  const viewport = document.createElement("div");
  const pageEl = document.createElement("article");
  pageEl.id = "wo-writer-active-page";
  viewport.appendChild(pageEl);
  outer.appendChild(viewport);
  document.body.appendChild(outer);

  startFormatOnlyProtectionWithPassword(pageEl, "R10Secret#99");
  expect(getDocProtectionFullState()).toEqual({
    isEnforced: true,
    isFormatLimited: true,
    isEditLimited: false,
    mode: "readOnly",
    password: "R10Secret#99"
  });
  expect(isEditActionBlockedByProtection(getDocProtectionSnapshot(), false)).toBe(false);
  expect(isCommandAllowedUnderProtection("Bold")).toBe(false);
  expect(isCommandAllowedUnderProtection("Underline")).toBe(false);

  const tabSnap = captureActiveWriterTabSetup();
  expect(tabSnap.protection).toEqual({
    edit: "readOnly",
    enforcement: true,
    isFormatLimited: true,
    isEditLimited: false,
    password: "R10Secret#99"
  });

  resetWriterTabSetupToDefault();
  expect(getDocProtectionSnapshot().isEnforced).toBe(false);
  expect(isCommandAllowedUnderProtection("Bold")).toBe(true);

  applyImportedDocxSetup(tabSnap);
  expect(getDocProtectionFullState().password).toBe("R10Secret#99");
  expect(getDocProtectionFullState().isFormatLimited).toBe(true);
  expect(getDocProtectionFullState().isEditLimited).toBe(false);
  expect(isCommandAllowedUnderProtection("Bold")).toBe(false);
  verifyUnlockRequiresSavedPassword(pageEl, "R10Secret#99");
}

function verifyThemeFontsAndPhoneticZeroChinese(): void {
  if (typeof document === "undefined") return;
  setLocale("en-US");
  openCustomThemeFontsDialog(() => {});
  const tfDlg = document.getElementById("wo-custom-theme-fonts-dialog")!;
  expect(collectNodeAllTextAndValues(tfDlg)).not.toMatch(/[\u4e00-\u9fff]/);
  const headSel = tfDlg.querySelector<HTMLSelectElement>("[data-object-name='cmbHeadingFont']")!;
  const bodySel = tfDlg.querySelector<HTMLSelectElement>("[data-object-name='cmbBodyFont']")!;
  expect(headSel.value).toBe("Cambria");
  expect(bodySel.value).toBe("Calibri");
  expect(Array.from(headSel.children).map((opt) => (opt as unknown as HTMLOptionElement).value)).toEqual([
    "Calibri", "Cambria", "Arial", "Times New Roman", "Georgia", "Verdana"
  ]);

  const pageEl = document.createElement("article");
  pageEl.id = "wo-writer-active-page";
  document.body.appendChild(pageEl);
  setSavedWriterRange({
    startContainer: pageEl,
    commonAncestorContainer: pageEl,
    collapsed: false,
    toString: () => "Hello",
    cloneRange() { return this; }
  } as unknown as Range);
  openWriterPhoneticGuideDialog(pageEl, () => {});
  const phDlg = document.getElementById("wo-phonetic-dialog")!;
  expect(collectNodeAllTextAndValues(phDlg)).not.toMatch(/[\u4e00-\u9fff]/);
  expect(phDlg.querySelector<HTMLSelectElement>("[data-object-name='cmbFont']")?.value).toBe("Calibri");
  setSavedWriterRange(null);

  setLocale("zh-CN");
  document.getElementById("wo-custom-theme-fonts-dialog")?.remove();
  openCustomThemeFontsDialog(() => {});
  const zhTfDlg = document.getElementById("wo-custom-theme-fonts-dialog")!;
  expect(zhTfDlg.querySelector<HTMLSelectElement>("[data-object-name='cmbHeadingFont']")?.value).toBe("微软雅黑");
  expect(zhTfDlg.querySelector<HTMLSelectElement>("[data-object-name='cmbBodyFont']")?.value).toBe("宋体");
}

function verifyWatermarkPresetAndSignetBoardZeroChinese(): void {
  setLocale("en-US");
  if (typeof document !== "undefined") {
    setWriterViewMode("web");
    const host = renderWoWriterCanvas("<p>English Body</p>", () => {});
    document.body.appendChild(host);
    applyCommandToWriterPage("WatermarkPreset_Confidential", "CONFIDENTIAL");
    applyCommandToWriterPage("CustomWatermark");
    const wmDlg = document.getElementById("wo-watermark-dialog")!;
    expect(wmDlg).not.toBeNull();
    expect(wmDlg.querySelector<HTMLSelectElement>("[data-object-name='cbFontName']")?.value).toBe("Calibri");
    expect(collectNodeAllTextAndValues(wmDlg)).not.toMatch(/[\u4e00-\u9fff]/);

    document.getElementById("wo-watermark-dialog")?.remove();
    openWriterWatermarkDialog(undefined, () => {});
    expect(collectNodeAllTextAndValues(document.getElementById("wo-watermark-dialog"))).not.toMatch(/[\u4e00-\u9fff]/);
  }

  const enBoard = WriterGovDocSignetBoardEngine.renderSignetBoard({
    recipients: ["General Department", "Finance Bureau"],
    issuingDepartment: "Executive Secretariat",
    issueDate: "Issued on Nov 21, 2026"
  });
  expect(enBoard).toContain("CC: General Department, Finance Bureau.");
  expect(enBoard).toContain("'Times New Roman', Georgia, serif");
  expect(enBoard).not.toMatch(/[\u4e00-\u9fff]/);

  setLocale("zh-CN");
  const zhBoard = WriterGovDocSignetBoardEngine.renderSignetBoard({
    recipients: ["办公厅", "财务司"],
    issuingDepartment: "秘书一局",
    issueDate: "2026年11月21日印发"
  });
  expect(zhBoard).toContain("抄送：办公厅，财务司。");
  expect(zhBoard).toContain("'FangSong_GB2312',FangSong,serif");
}

async function verifyPdfStatusSliderRangeAndRibbonZoomSync(): Promise<void> {
  if (typeof document === "undefined") return;
  const mockInput = document.createElement("input");
  mockInput.dataset.woPdfZoomInput = "1";
  document.body.appendChild(mockInput);
  syncPdfRibbonZoomInput(175);
  expect(mockInput.value).toBe("175%");
  mockInput.remove();

  const emptyShell = {
    sourceUi: "test",
    quickAccessToolbar: [],
    navigationPaneItems: [],
    shortcuts: [],
    ribbonTabs: []
  };
  const minimalBundle: ShellBundle = {
    topShell: { sourceUi: "test", menus: [] },
    paletteColors: {},
    components: {
      writer: { component: "writer", ...emptyShell },
      et: { component: "et", ...emptyShell },
      wpp: { component: "wpp", ...emptyShell },
      pdf: { component: "pdf", ...emptyShell }
    }
  };
  vi.stubGlobal("fetch", () => Promise.resolve({ ok: true, json: () => Promise.resolve(minimalBundle) }));

  const appRoot = document.createElement("div");
  appRoot.id = "wo-app-root";
  document.body.appendChild(appRoot);
  await bootstrapWoApplication();

  const docTabBtns = appRoot.querySelectorAll<HTMLElement>(".shell-doc-tab");
  docTabBtns[3]?.click();
  const pdfSlider = appRoot.querySelector<HTMLInputElement>(".wo-statusbar-zoom-slider")!;
  expect(pdfSlider).not.toBeNull();
  expect(pdfSlider.min).toBe("25");
  expect(pdfSlider.max).toBe("400");
}

describe("Phase R10-S3: Writer 保护快捷键与多标签密码快照 / PDF 缩放对齐 / 最后 4 处 en-US 零中文", () => {
  let execCommands: string[] = [];

  beforeEach(() => {
    execCommands = installTestDomGlobals().execCommands;
  });

  afterEach(() => {
    setLocale("zh-CN");
    resetDocProtectionState();
    resetNotesGlobalSettings();
    resetHeaderFooterVariants();
    resetWriterTabSetupToDefault();
    vi.unstubAllGlobals();
  });

  it("1. [R10-A-01a] 页面视图与 Web 视图 Ctrl/Cmd+B/I/U 受文档保护拦截且非保护下压入 Undo 快照链", () => {
    verifyPageViewShortcutProtectionAndUndo(execCommands);
    verifyWebViewShortcutAndBeforeInputProtection();
  });

  it("2. [R10-A-01b] 多标签页切换完整保留文档保护密码、isFormatLimited 与 isEditLimited，恢复后验密方可解锁", () => {
    verifyMultiTabProtectionPasswordAndFormatLimitSnapshot();
  });

  it("3. [R10-A-02 & A-03] en-US 下新建主题字体与拼音指南对话框 100% 零中文且 zh-CN 保持原默认值", () => {
    verifyThemeFontsAndPhoneticZeroChinese();
  });

  it("4. [R10-A-04 & A-05] en-US 下水印预设 + 水印弹窗、公文版记零中文，且 PDF 状态栏缩放滑块对齐 25~400%", async () => {
    verifyWatermarkPresetAndSignetBoardZeroChinese();
    await verifyPdfStatusSliderRangeAndRibbonZoomSync();
  });
});
