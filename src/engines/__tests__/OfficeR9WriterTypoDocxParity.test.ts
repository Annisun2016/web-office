import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../i18n";
import { resolveWriterRecordExportOpts } from "../../main";
import { decodeZipArchive, encodeZipStoreArchive } from "../ZipArchiveCodec";
import {
  buildSignatureBannerHtml,
  exportWriterDocToDocxBytes,
  importDocxBytesToWriterDoc
} from "../DocxCodec";
import { parseStylesXml } from "../docx/DocxStylesAndNumberingCodec";
import {
  applyImportedDocxSetup,
  getInitialWriterHtml,
  getWriterDocxExportOptions,
  renderWoWriterCanvas,
  resetWriterTabSetupToDefault,
  setWriterViewMode
} from "../WoWriterCanvas";
import {
  getDocProtectionSnapshot,
  isCommandAllowedUnderProtection,
  resetDocProtectionState,
  restoreDocProtectionFromImported
} from "../WriterDocProtectionPane";
import { sanitizePastedHtml } from "../WriterTypoPageView";
import { resetNotesGlobalSettings } from "../WriterFootnotesEngine";
import { resetHeaderFooterVariants } from "../WriterPaginationAndRuler";
import { DEFAULT_KINSOKU } from "../typo/TypoKinsokuTables";
import {
  NORMAL_DOTM_SECTION,
  NORMAL_DOTM_SETTINGS,
  NORMAL_PARAGRAPH_PROPS,
  NORMAL_RUN_PROPS
} from "../typo/TypoNormalDotmBaseline";
import type { TypoFlowBlock, TypoParagraph } from "../typo/TypoModel";
import { paginateTypoFlow } from "../typo/TypoPaginator";
import type { TypoLayoutEnvironment } from "../typo/TypoParagraphLayouter";
import type { TypoPageDecorations } from "../typo/TypoPageRenderer";
import {
  buildTypoViewIndex,
  hitTestPage,
  hitTestPagePoint,
  resolveCaretLine
} from "../typo/TypoViewIndex";
import { getColumnLeftTw } from "../typo/TypoColumns";
import { exportPagesToVectorPdfBytes, exportTypoPagesToVectorPdfBytes } from "../typo/TypoVectorPdfExporter";
import { openWriterWatermarkDialog } from "../WriterWatermarkDialog";
import { inspectActiveTypography, setSavedWriterRange } from "../WriterSelectionEngine";
import {
  openWriterBarcodeDialog,
  openWriterDocumentFieldsDialog,
  openWriterEnvelopesDialog
} from "../WriterSmartChartBarcodeEnvelopeDialogs";
import {
  openWriterCombineCharactersDialog,
  openWriterTwoLinesDialog
} from "../WriterAsianLayoutDialogs";
import { openNewOrModifyStyleDialog } from "../WriterStylesPaneAndDialog";
import {
  collectFieldEnvironmentFromDom,
  evaluateWriterFieldCode,
  openInsertFieldDialog
} from "../WriterAutoCorrectAndFields";
import { parseCommentReplies, parseCommentThreadFromNode } from "../WriterCommentThreadEngine";
import { collectReviewerStatistics } from "../WriterReviewFilterEngine";
import { compareDocumentsWithMyers, extractRevisionsFromHtml } from "../DocumentComparer";

const ONE_BY_ONE_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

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
      if (prop === "cssText") {
        return Array.from(target.entries()).map(([k, v]) => `${k}:${v}`).join(";");
      }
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
      const kebab = prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
      target.set(kebab, String(val));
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

class TestDomNode {
  public tagName: string;
  public nodeType = 1;
  public id = "";
  public className = "";
  public textContent = "";
  public innerText = "";
  public value = "";
  public type = "";
  public name = "";
  public contentEditable = "true";
  public checked = false;
  public selected = false;
  public parentElement: TestDomNode | null = null;
  public parentNode: TestDomNode | null = null;
  public children: TestDomNode[] = [];
  public childNodes: TestDomNode[] = [];
  public dataset: Record<string, string | undefined>;
  private readonly styleProxy: Record<string, unknown>;
  private readonly attrs = new Map<string, string>();
  private readonly styleMap = new Map<string, string>();
  private readonly listeners = new Map<string, Array<(ev: unknown) => void>>();
  private rawHtml = "";

  public constructor(tag = "div") {
    this.tagName = tag.toUpperCase();
    this.styleProxy = createStyleProxy(this.styleMap);
    const self = this;
    this.dataset = new Proxy({} as Record<string, string | undefined>, {
      get(_t, key: string) { return self.attrs.get(camelToDataAttr(key)); },
      set(_t, key: string, val: string | undefined) {
        const attr = camelToDataAttr(key);
        if (val === undefined) self.attrs.delete(attr);
        else self.attrs.set(attr, String(val));
        return true;
      },
      deleteProperty(_t, key: string) { self.attrs.delete(camelToDataAttr(key)); return true; }
    });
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

  public get classList(): {
    add: (c: string) => void;
    remove: (c: string) => void;
    contains: (c: string) => boolean;
    toggle: (c: string, force?: boolean) => boolean;
  } {
    return {
      add: (c: string) => { if (!this.className.split(/\s+/).includes(c)) this.className = `${this.className} ${c}`.trim(); },
      remove: (c: string) => { this.className = this.className.split(/\s+/).filter((x) => x && x !== c).join(" "); },
      contains: (c: string) => this.className.split(/\s+/).includes(c),
      toggle: (c: string, force?: boolean) => {
        const has = this.className.split(/\s+/).includes(c);
        const next = force !== undefined ? force : !has;
        if (next && !has) this.className = `${this.className} ${c}`.trim();
        if (!next && has) this.className = this.className.split(/\s+/).filter((x) => x && x !== c).join(" ");
        return next;
      }
    };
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
    this.children.push(child);
    this.childNodes.push(child);
    return child;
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

  public insertAdjacentHTML(_pos: string, html: string): void {
    const holder = new TestDomNode("div");
    holder.innerHTML = html;
    this.rawHtml += html;
    for (const ch of [...holder.children]) this.appendChild(ch);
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
    direction: "ltr"
  };
  return new Proxy(base, {
    get(target, prop: string) {
      return prop in target ? target[prop] : "";
    }
  });
}

function installTestDomGlobals(): TestDomNode {
  const body = new TestDomNode("body");
  const docMock = {
    body,
    documentElement: new TestDomNode("html"),
    createElement: (tag: string) => new TestDomNode(tag),
    createTextNode: (txt: string) => Object.assign(new TestDomNode("#text"), { textContent: txt }),
    createDocumentFragment: () => new TestDomNode("fragment"),
    createRange: () => ({ selectNodeContents: () => {}, collapse: () => {}, cloneRange: () => ({}) }),
    getElementById: (id: string) => findNodeById(body, id),
    querySelector: (sel: string) => body.querySelector(sel),
    querySelectorAll: (sel: string) => body.querySelectorAll(sel),
    addEventListener: () => {},
    removeEventListener: () => {}
  };
  vi.stubGlobal("fetch", () => Promise.resolve({ ok: true, json: () => Promise.resolve({}) }));
  vi.stubGlobal("document", docMock);
  vi.stubGlobal("window", {
    document: docMock,
    innerWidth: 1280,
    innerHeight: 800,
    getComputedStyle: createComputedStyleMock,
    getSelection: () => ({ rangeCount: 0, removeAllRanges: () => {}, addRange: () => {} }),
    localStorage: { getItem: () => "web", setItem: () => {} },
    location: { search: "" },
    setTimeout: () => 1,
    clearTimeout: () => {},
    addEventListener: () => {},
    removeEventListener: () => {}
  });
  return body;
}

function createTestTypoEnv(overrides?: Partial<TypoLayoutEnvironment>): TypoLayoutEnvironment {
  return {
    section: { ...NORMAL_DOTM_SECTION },
    settings: { ...NORMAL_DOTM_SETTINGS },
    kinsokuRules: DEFAULT_KINSOKU,
    columnWidthTw: 8306,
    measurer: {
      measureAdvanceTw: (txt: string, _f, sz: number) => txt.length * sz,
      measureExtentsTw: (_f, sz: number) => ({ ascentTw: Math.round(sz * 0.8), descentTw: Math.round(sz * 0.2) }),
      measureLayoutExtentsTw: (_f, sz: number) => ({ ascentTw: Math.round(sz * 0.8), descentTw: Math.round(sz * 0.2), isCjkFont: true })
    },
    ...overrides
  };
}

function makeSimplePara(text: string, extra?: Partial<TypoParagraph>): TypoParagraph {
  return {
    runs: [{ text, props: { ...NORMAL_RUN_PROPS } }],
    props: { ...NORMAL_PARAGRAPH_PROPS },
    markProps: { ...NORMAL_RUN_PROPS },
    ...extra
  };
}

function collectNodeAllTextAndValues(root: unknown): string {
  const node = root as TestDomNode;
  const parts: string[] = [node.textContent ?? "", node.value ?? ""];
  for (const ch of node.children ?? []) {
    parts.push(collectNodeAllTextAndValues(ch));
  }
  return parts.join(" ");
}

async function verifyTabExportIsolation(): Promise<void> {
  const decoratedDoc = await importDocxBytesToWriterDoc(
    exportWriterDocToDocxBytes("<p>Active Decorated</p>", {
      watermark: { text: "SECRET_WM", rotateDeg: -45, opacity: 0.5 },
      pageBorders: { style: "double", colorHex: "DC2626", widthPt: 2.25 },
      pageBackgroundHex: "F0F7FF"
    })
  );
  applyImportedDocxSetup(decoratedDoc);
  expect(getWriterDocxExportOptions().watermark?.text).toBe("SECRET_WM");

  const blankBackgroundRec = { tabId: "doc-wo-2", writerHtml: "<p>Blank Tab</p>" };
  const bgExportOpts = resolveWriterRecordExportOpts(blankBackgroundRec, false);
  expect(bgExportOpts).toEqual({});
  expect(bgExportOpts.watermark).toBeUndefined();
  expect(bgExportOpts.pageBorders).toBeUndefined();

  const activeExportOpts = resolveWriterRecordExportOpts(blankBackgroundRec, true);
  expect(activeExportOpts.watermark?.text).toBe("SECRET_WM");

  const customBgRec = { tabId: "doc-wo-3", writerHtml: "<p>Saved Tab</p>", writerSetup: decoratedDoc };
  const savedBgOpts = resolveWriterRecordExportOpts(customBgRec, false);
  expect(savedBgOpts.watermark?.text).toBe("SECRET_WM");
  expect(savedBgOpts.pageBackgroundHex).toBe("F0F7FF");
}

async function verifyProtectionLifecycleAndReset(): Promise<void> {
  if (typeof document === "undefined") return;
  const pageEl = document.createElement("article");
  pageEl.id = "wo-writer-active-page";
  document.body.appendChild(pageEl);

  const protectedDocx = exportWriterDocToDocxBytes("<p>Protected Body</p>", {
    protection: { edit: "forms", enforcement: true }
  });
  const importedProt = await importDocxBytesToWriterDoc(protectedDocx);
  applyImportedDocxSetup(importedProt);
  expect(getDocProtectionSnapshot().isEnforced).toBe(true);
  expect(getDocProtectionSnapshot().mode).toBe("fillingForms");
  expect(pageEl.dataset.woProtectedMode).toBe("fillingForms");
  expect(getWriterDocxExportOptions().protection).toEqual({ edit: "forms", enforcement: true });

  restoreDocProtectionFromImported({ edit: "readOnly", enforcement: true }, pageEl);
  expect(pageEl.contentEditable).toBe("false");
  expect(isCommandAllowedUnderProtection("Bold")).toBe(false);

  resetWriterTabSetupToDefault();
  expect(getDocProtectionSnapshot().isEnforced).toBe(false);
  expect(pageEl.dataset.woProtectedMode).toBeUndefined();
  expect(pageEl.contentEditable).toBe("true");
  expect(isCommandAllowedUnderProtection("Bold")).toBe(true);
}

async function verifyMetaBannerThreeRoundTripsNoExtraParagraphs(): Promise<void> {
  const sigBanner = buildSignatureBannerHtml([
    { id: "sig-1", subjectName: "Alice", signingTime: "2026-11-21", references: [], isValid: true, status: "VALID" }
  ]);
  const initialHtml =
    `${sigBanner}` +
    `<div data-wo-watermark="1">DRAFT</div>` +
    `<div data-wo-note-sep="1"><hr/></div>` +
    `<p>First real paragraph</p>` +
    `<p>Second real paragraph</p>`;

  let bytes = exportWriterDocToDocxBytes(initialHtml, {
    protection: { edit: "comments", enforcement: true },
    notesSettings: {
      footnotePr: { pos: "beneathText", numFmt: "decimalEnclosedCircle", numStart: 2, numRestart: "eachSect" }
    }
  });

  const dec = new TextDecoder("utf-8");
  for (let round = 1; round <= 3; round += 1) {
    const zipFiles = await decodeZipArchive(bytes);
    const docXml = dec.decode(zipFiles.get("word/document.xml")!);
    const pCount = (docXml.match(/<w:p(?:\s|>)/g) ?? []).length;
    expect(pCount).toBe(2);
    const imported = await importDocxBytesToWriterDoc(bytes);
    expect(imported.protection?.edit).toBe("comments");
    expect(imported.notesSettings?.footnotePr?.numFmt).toBe("decimalEnclosedCircle");
    bytes = exportWriterDocToDocxBytes(imported.html);
  }
}

async function verifyImageFlipRoundTripAndStyleLineSpacing(): Promise<void> {
  const imgHtml = `<p><img src="${ONE_BY_ONE_PNG_DATA_URL}" width="120" height="80" data-wo-deg="90" data-wo-flip-x="1" style="width:120px;height:80px;transform:rotate(90deg) scaleX(-1) scaleY(-1);"/></p>`;
  const bytes1 = exportWriterDocToDocxBytes(imgHtml);
  const dec = new TextDecoder("utf-8");
  const zip1 = await decodeZipArchive(bytes1);
  const docXml1 = dec.decode(zip1.get("word/document.xml")!);
  expect(docXml1).toContain('rot="5400000"');
  expect(docXml1).toContain('flipH="1"');
  expect(docXml1).toContain('flipV="1"');

  const importedImg = await importDocxBytesToWriterDoc(bytes1);
  expect(importedImg.html).toContain('data-wo-deg="90"');
  expect(importedImg.html).toContain('data-wo-flip-x="1"');
  expect(importedImg.html).toContain('data-wo-flip-y="1"');
  expect(importedImg.html).toContain("transform:rotate(90deg) scaleX(-1) scaleY(-1);");

  const stylesXml = `<?xml version="1.0" encoding="UTF-8"?>
    <w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:style w:type="paragraph" w:styleId="BaseSp"><w:name w:val="BaseSp"/><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr></w:style>
      <w:style w:type="paragraph" w:styleId="ChildSp"><w:name w:val="ChildSp"/><w:basedOn w:val="BaseSp"/></w:style>
      <w:style w:type="paragraph" w:styleId="ExactSp"><w:name w:val="ExactSp"/><w:pPr><w:spacing w:line="400" w:lineRule="exact"/></w:pPr></w:style>
    </w:styles>`;
  const styleMap = parseStylesXml(stylesXml);
  expect(styleMap.get("ChildSp")?.lineTw).toBe(360);
  expect(styleMap.get("ChildSp")?.lineRule).toBe("auto");
  expect(styleMap.get("ExactSp")?.lineTw).toBe(400);
  expect(styleMap.get("ExactSp")?.lineRule).toBe("exact");

  const enc = new TextEncoder();
  const customDocXml = `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:pStyle w:val="ChildSp"/></w:pPr><w:r><w:t>Auto 1.5x</w:t></w:r></w:p><w:p><w:pPr><w:pStyle w:val="ExactSp"/></w:pPr><w:r><w:t>Exact 20pt</w:t></w:r></w:p></w:body></w:document>`;
  const customPkg = encodeZipStoreArchive([
    { fileName: "word/document.xml", content: enc.encode(customDocXml) },
    { fileName: "word/styles.xml", content: enc.encode(stylesXml) }
  ]);
  const importedStyled = await importDocxBytesToWriterDoc(customPkg);
  expect(importedStyled.html).toContain("line-height:1.5");
  expect(importedStyled.html).toContain("line-height:20pt");
  expect(importedStyled.html).toContain('data-wo-line-rule="exact"');
}

function createTwoSectionMultiColPages(): { env: TypoLayoutEnvironment; pages: ReturnType<typeof paginateTypoFlow> } {
  const env = createTestTypoEnv();
  const secBreakEl = typeof document !== "undefined" ? document.createElement("div") : undefined;
  secBreakEl?.setAttribute("data-wo-section-break", "nextPage");
  const blocks: TypoFlowBlock[] = [
    { kind: "paragraph", paragraph: makeSimplePara("Section 1 single column paragraph") },
    { kind: "pageBreak", source: secBreakEl, sectionColsCount: 2, sectionColSpaceTw: 720, sectionOrientation: "landscape" },
    { kind: "paragraph", paragraph: makeSimplePara("Left column line A") },
    { kind: "paragraph", paragraph: makeSimplePara("Left column line B") },
    { kind: "paragraph", paragraph: makeSimplePara("Right column line C") },
    { kind: "paragraph", paragraph: makeSimplePara("Right column line D") }
  ];
  return { env, pages: paginateTypoFlow(blocks, env) };
}

function verifyMultiSectionHitTest(): void {
  const { env, pages } = createTwoSectionMultiColPages();
  expect(pages.length).toBe(2);
  const viewIdx = buildTypoViewIndex(pages, env);
  const col1Line = viewIdx.linesByPage[1].find((ln) => ln.columnIndex === 1)!;
  expect(col1Line).toBeDefined();
  expect(col1Line.columnsOverride?.widthsTw.length).toBe(2);

  const clickXTw = col1Line.leftTw + 120;
  const clickYTw = col1Line.topTw + 40;
  const pointHit = hitTestPagePoint(viewIdx, 1, clickXTw, clickYTw);
  expect(pointHit?.columnIndex).toBe(1);
  expect(pointHit?.block).toBe(col1Line.block);
  const legacyHit = hitTestPage(viewIdx, 1, clickXTw, clickYTw);
  expect(resolveCaretLine(viewIdx, legacyHit!)?.columnIndex).toBe(1);
}

function verifyVectorPdfWatermarkAndSectionLayout(): void {
  const { env, pages } = createTwoSectionMultiColPages();
  const viewIdx = buildTypoViewIndex(pages, env);
  const col1Line = viewIdx.linesByPage[1].find((ln) => ln.columnIndex === 1)!;
  const decoDiag: TypoPageDecorations = {
    headerText: "",
    footerTemplate: "",
    headerBottomRule: false,
    watermarkText: "",
    showCropMarks: false,
    watermarkConfig: {
      mode: "text",
      text: "CONFIDENTIAL",
      fontFamily: "Calibri",
      fontSizePt: 48,
      color: "#94a3b8",
      diagonal: true,
      opacity: 0.45
    }
  };
  const dec = new TextDecoder("latin1");
  const pdfDiagStr = dec.decode(exportPagesToVectorPdfBytes(pages, env, decoDiag));
  expect(pdfDiagStr).toContain("(CONFIDENTIAL) Tj");
  expect(pdfDiagStr).toContain("/MediaBox [0 0 595.3 841.9]");
  expect(pdfDiagStr).toContain("/MediaBox [0 0 841.9 595.3]");
  const rightColXPts = Math.round((getColumnLeftTw({ ...viewIdx.pageEnvs[1], columns: col1Line.columnsOverride }, 1, 1) / 20) * 100) / 100;
  expect(pdfDiagStr).toContain(`1 0 0 1 ${rightColXPts} `);

  const pdfHorizStr = dec.decode(
    exportTypoPagesToVectorPdfBytes(pages, env, {
      ...decoDiag,
      watermarkConfig: { ...decoDiag.watermarkConfig!, text: "FLAT_WM", diagonal: false }
    })
  );
  expect(pdfHorizStr).toMatch(/1 0 0 1 [\d.]+ [\d.]+ Tm \(FLAT_WM\) Tj/);
}

function verifyAsianAndStyleDialogsZeroChinese(pageEl: HTMLElement): void {
  openWriterCombineCharactersDialog(pageEl, () => {});
  expect(document.getElementById("wo-combine-chars-dialog")?.querySelector<HTMLInputElement>("[data-object-name='txtCombineText']")?.value).toBe("AB");

  openWriterTwoLinesDialog(pageEl, () => {});
  expect(document.getElementById("wo-two-lines-dialog")?.querySelector<HTMLInputElement>("[data-object-name='txtTwoLinesText']")?.value).toBe("Two Lines");

  openNewOrModifyStyleDialog(pageEl, undefined, () => {});
  const styleDlg = document.getElementById("wo-custom-style-dialog")!;
  styleDlg.querySelector<HTMLButtonElement>("[data-object-name='pmbFormatn']")?.click();
  expect(collectNodeAllTextAndValues(styleDlg)).not.toMatch(/[\u4e00-\u9fa5]/);
  styleDlg.querySelector<HTMLButtonElement>(".wo-popup-item")?.click();
  expect(document.body.textContent).not.toMatch(/预览/);
}

function verifyEnglishDialogsAndTypographyZeroChinese(): void {
  setLocale("en-US");
  if (typeof document === "undefined") return;
  const pageEl = document.createElement("article");
  pageEl.id = "wo-writer-active-page";
  const para = document.createElement("p");
  para.style.lineHeight = "18pt";
  para.textContent = "English sample line";
  pageEl.appendChild(para);
  document.body.appendChild(pageEl);
  const fakeRange = {
    startContainer: para,
    commonAncestorContainer: para,
    collapsed: true,
    cloneRange() { return this; }
  } as unknown as Range;
  setSavedWriterRange(fakeRange);

  const typoSnap = inspectActiveTypography(pageEl);
  expect(typoSnap.lineSpacingDisplay).toBe("18 pt");
  expect(typoSnap.fontFamily).not.toMatch(/[\u4e00-\u9fa5]/);
  setSavedWriterRange(null);

  openWriterWatermarkDialog(undefined, () => {});
  const wmDlg = document.getElementById("wo-watermark-dialog")!;
  expect(collectNodeAllTextAndValues(wmDlg)).not.toMatch(/[\u4e00-\u9fa5]/);
  expect(wmDlg.querySelector<HTMLInputElement>("[data-object-name='leTextContent']")?.value).toBe("CONFIDENTIAL");
  expect(wmDlg.querySelector<HTMLSelectElement>("[data-object-name='cbFontName']")?.value).toBe("Calibri");

  openWriterEnvelopesDialog(pageEl, () => {});
  expect(collectNodeAllTextAndValues(document.getElementById("wo-envelopes-dialog"))).not.toMatch(/[\u4e00-\u9fa5]/);
  openWriterDocumentFieldsDialog(pageEl, () => {});
  expect(collectNodeAllTextAndValues(document.getElementById("wo-document-fields-dialog"))).not.toMatch(/[\u4e00-\u9fa5]/);
  openWriterBarcodeDialog(pageEl, "pdf417", () => {});
  expect(collectNodeAllTextAndValues(document.getElementById("wo-barcode-config-dialog"))).not.toMatch(/[\u4e00-\u9fa5]/);
  verifyAsianAndStyleDialogsZeroChinese(pageEl);
}

function verifyEnglishFieldsAndDomReviewAuthors(): void {
  setLocale("en-US");
  expect(evaluateWriterFieldCode("TITLE", {})).toBe("Untitled Document");
  if (typeof document !== "undefined") {
    const host = document.createElement("div");
    document.body.appendChild(host);
    expect(collectFieldEnvironmentFromDom(host, 1, "").docTitle).toBe("Document");
    openInsertFieldDialog(host, 1);
    const fldDlg = document.getElementById("wo-insert-field-dialog")!;
    const sel = fldDlg.querySelector<HTMLSelectElement>("select")!;
    sel.value = "IF";
    sel.dispatchEvent({ type: "change" } as unknown as Event);
    expect(collectNodeAllTextAndValues(fldDlg)).toContain('PAGE > 1 "Continued" "Cover"');
    expect(collectNodeAllTextAndValues(fldDlg)).not.toMatch(/[\u4e00-\u9fa5]/);

    const cmNode = document.createElement("span");
    cmNode.dataset.revAuthor = "";
    cmNode.dataset.woCommentText = "Check";
    expect(parseCommentThreadFromNode(cmNode).author).toBe("Reviewer");
    expect(parseCommentReplies('[{"text":"ok"}]')[0].author).toBe("Reviewer");

    const revContainer = document.createElement("div");
    const insNode = document.createElement("ins");
    insNode.className = "wo-rev-ins";
    revContainer.appendChild(insNode);
    expect(collectReviewerStatistics(revContainer)[0].author).toBe("Reviewer");
  }
}

async function verifyEnglishDocxNotesAndInitialHtmlParity(): Promise<void> {
  setLocale("en-US");
  const cmp = compareDocumentsWithMyers("<p>Alpha</p>", "<p>Beta</p>");
  expect(cmp.mergedHtml).toContain("Original Author");
  expect(cmp.mergedHtml).toContain("Reviewer");
  expect(cmp.mergedHtml).not.toMatch(/[\u4e00-\u9fa5]/);
  expect(extractRevisionsFromHtml('<ins class="wo-rev-ins" data-rev-id="1">Hi</ins>')[0].author).toBe("Reviewer");

  const exportedNotes = exportWriterDocToDocxBytes(
    `<p><span data-wo-comment="1">Note</span><sup data-wo-footnote-ref="1">[1]</sup><sup data-wo-endnote-ref="1">[i]</sup><ins class="wo-rev-ins">New</ins></p>`
  );
  const zip = await decodeZipArchive(exportedNotes);
  const dec = new TextDecoder("utf-8");
  expect(dec.decode(zip.get("word/comments.xml")!)).not.toMatch(/[\u4e00-\u9fa5]/);
  expect(dec.decode(zip.get("word/footnotes.xml")!)).toContain("Footnote 1");
  expect(dec.decode(zip.get("word/endnotes.xml")!)).toContain("Endnote 1");
  expect(dec.decode(zip.get("word/document.xml")!)).toContain('w:author="Reviewer"');

  const enInit = getInitialWriterHtml();
  expect(enInit).toContain("Welcome to Web Office Writer");
  expect(enInit).not.toMatch(/[\u4e00-\u9fa5]/);
  if (typeof document !== "undefined") {
    setWriterViewMode("web");
    restoreDocProtectionFromImported({ edit: "readOnly", enforcement: true }, null);
    const canvasHost = renderWoWriterCanvas("", () => {});
    const mountedPage = canvasHost.querySelector<HTMLElement>("#wo-writer-active-page");
    expect(mountedPage?.innerHTML).toContain("Welcome to Web Office Writer");
    expect(mountedPage?.dataset.woProtectedMode).toBe("readOnly");
    resetDocProtectionState(mountedPage);
  }

  setLocale("zh-CN");
  const zhInit = getInitialWriterHtml();
  expect(zhInit).toContain("欢迎使用 Web Office 文字");
  expect(zhInit).toContain("快速求和演示行 (右键点快速求和)");
}

describe("Phase R9-S3: Writer / Typo / DOCX 闭环修复与 en-US 对话框零中文验证", () => {
  beforeEach(() => {
    installTestDomGlobals();
  });

  afterEach(() => {
    setLocale("zh-CN");
    resetDocProtectionState();
    resetNotesGlobalSettings();
    resetHeaderFooterVariants();
    resetWriterTabSetupToDefault();
    vi.unstubAllGlobals();
  });

  it("1. WriterTypoPageView 在无 navigator 的 Node 环境下可安全加载运行", () => {
    vi.stubGlobal("navigator", undefined);
    expect(typeof sanitizePastedHtml).toBe("function");
  });

  it("2 & 3. 后台空白 Writer 标签导出零串台，文档保护跨标签隔离重置与受保护 .docx 导入恢复闭环", async () => {
    await verifyTabExportIsolation();
    await verifyProtectionLifecycleAndReset();
  });

  it("4. DOCX 导出过滤隐藏元数据与横幅节点，连续往返 3 次不增加顶部空白段落", async () => {
    await verifyMetaBannerThreeRoundTripsNoExtraParagraphs();
  });

  it("5 & 6. 图片旋转+翻转 <a:xfrm flipH/flipV> 双向往返，样式 <w:spacing line/lineRule> 提取与继承", async () => {
    await verifyImageFlipRoundTripAndStyleLineSpacing();
  });

  it("7. 分节两栏右栏 hitTestPagePoint 命中 columnIndex === 1，矢量 PDF 输出 watermarkConfig 与横向分节版式", () => {
    verifyMultiSectionHitTest();
    verifyVectorPdfWatermarkAndSectionLayout();
  });

  it("8. en-US 下水印/信封/公文域/条码/双行合一/行距回显/域/审阅/初始空白文档零中文残留且 zh-CN 无损保持", async () => {
    verifyEnglishDialogsAndTypographyZeroChinese();
    verifyEnglishFieldsAndDomReviewAuthors();
    await verifyEnglishDocxNotesAndInitialHtmlParity();
  });
});
