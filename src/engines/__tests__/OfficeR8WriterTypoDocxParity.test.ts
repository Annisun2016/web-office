import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../i18n";
import { decodeZipArchive } from "../ZipArchiveCodec";
import {
  buildSignatureBannerHtml,
  exportWriterDocToDocxBytes,
  importDocxBytesToWriterDoc
} from "../DocxCodec";
import { parseStylesXml } from "../docx/DocxStylesAndNumberingCodec";
import {
  applyImportedDocxSetup,
  captureWriterUiExtraState,
  getWriterDocxExportOptions,
  resetWriterTabSetupToDefault,
  restoreWriterUiExtraState
} from "../WoWriterCanvas";
import {
  applyContextualObjectCommand,
  selectWriterDrawingObject
} from "../WriterObjectAndTableEngine";
import {
  getNotesGlobalSettings,
  openFootnoteAndEndnoteDialog,
  renumberAllNotesInPage,
  resetNotesGlobalSettings,
  syncNotesMetaAttributesInPage,
  updateNotesGlobalSettings
} from "../WriterFootnotesEngine";
import {
  getHeaderFooterSnapshot,
  resetHeaderFooterVariants,
  resolveSectionHeaderFooterText,
  setHeaderFooterText,
  toggleSectionLinkToPrevious
} from "../WriterPaginationAndRuler";
import { DEFAULT_LINE_NUMBERING } from "../LineNumbering";
import { computeTypoLineNumbers } from "../typo/TypoLineNumberPainter";
import { getColumnLeftTw } from "../typo/TypoColumns";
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
import { renderTypoPage, type TypoPageDecorations } from "../typo/TypoPageRenderer";
import { twipsToCssPx } from "../typo/TypoUnits";
import {
  localizeOmathGalleryTitle,
  localizeOmathItemTitle,
  localizeOmathSymbolPaletteTitle
} from "../WoOmathEquationEngine";
import { applyDiagonalCellHeader } from "../WriterTableToolsDialogs";
import { formatCaptionLabel, refreshCrossReferencesInDom } from "../WriterCaptionAndCrossReferenceEngine";
import { formatSpreadPageIndicator, renderBookModeHtml } from "../WriterBookReadingModeEngine";
import { dispatchDeepParityCommands } from "../WriterDeepParityDispatch";
import { inspectDocumentDom } from "../WriterDocumentInspectorEngine";
import { WriterExamSealingLineEngine } from "../WriterExamSealingLineEngine";
import { WriterTableContinuationEngine } from "../WriterTableContinuationEngine";
import { generateOfficialDocumentTemplateHtml, validateOfficialDocumentMetrics } from "../WriterOfficialDocumentEngine";
import { WriterDocSignOffAlignEngine } from "../WriterDocSignOffAlignEngine";
import { WriterLinkedTextBoxEngine } from "../WriterLinkedTextBoxEngine";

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
  public checked = false;
  public selected = false;
  public parentElement: TestDomNode | null = null;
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
      deleteProperty(_t, key: string) { return self.attrs.delete(camelToDataAttr(key)); }
    });
  }

  public get style(): Record<string, unknown> { return this.styleProxy; }
  public set style(val: unknown) {
    if (typeof val === "string") (this.styleProxy as { cssText: string }).cssText = val;
  }

  public get innerHTML(): string { return this.rawHtml; }
  public set innerHTML(html: string) {
    this.rawHtml = html;
    this.children = [];
    this.childNodes = [];
    const spanRegex = /<([a-zA-Z0-9]+)\s+([^>]*)>([\s\S]*?)<\/\1>/g;
    let m = spanRegex.exec(html);
    while (m !== null) {
      const child = new TestDomNode(m[1]);
      const attrReg = /([a-zA-Z0-9_-]+)=["']([^"']*)["']/g;
      let am = attrReg.exec(m[2]);
      while (am !== null) { child.setAttribute(am[1], am[2]); am = attrReg.exec(m[2]); }
      child.textContent = m[3].replace(/<[^>]+>/g, "");
      this.appendChild(child);
      m = spanRegex.exec(html);
    }
  }

  public get classList(): { add: (c: string) => void; remove: (c: string) => void; contains: (c: string) => boolean; toggle: (c: string, force?: boolean) => boolean } {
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
    if (k.startsWith("data-")) return this.attrs.get(k) ?? null;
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
    if (child.tagName === "OPTION" && child.selected) this.value = child.value;
    if (child.tagName === "OPTION" && !this.value && this.children.length === 0) this.value = child.value;
    this.children.push(child);
    this.childNodes.push(child);
    return child;
  }

  public prepend(...nodes: Array<TestDomNode | string>): void {
    for (let i = nodes.length - 1; i >= 0; i -= 1) {
      const item = nodes[i];
      const node = typeof item === "string" ? Object.assign(new TestDomNode("#text"), { textContent: item }) : item;
      node.parentElement = this;
      this.children.unshift(node);
      this.childNodes.unshift(node);
    }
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

  public cloneNode(deep = false): TestDomNode {
    const copy = new TestDomNode(this.tagName.toLowerCase());
    copy.id = this.id;
    copy.className = this.className;
    copy.textContent = this.textContent;
    (copy.style as { cssText: string }).cssText = (this.style as { cssText: string }).cssText;
    for (const [k, v] of this.attrs.entries()) copy.attrs.set(k, v);
    if (deep) {
      for (const ch of this.children) copy.appendChild(ch.cloneNode(true));
    }
    return copy;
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

function installTestDomGlobals(): TestDomNode {
  const body = new TestDomNode("body");
  const docElement = new TestDomNode("html");
  const findById = (root: TestDomNode, id: string): TestDomNode | null => {
    if (root.id === id) return root;
    for (const ch of root.children) {
      const hit = findById(ch, id);
      if (hit) return hit;
    }
    return null;
  };
  const docMock = {
    body,
    documentElement: docElement,
    createElement: (tag: string) => new TestDomNode(tag),
    createTextNode: (txt: string) => Object.assign(new TestDomNode("#text"), { textContent: txt }),
    createDocumentFragment: () => new TestDomNode("fragment"),
    getElementById: (id: string) => findById(body, id),
    querySelector: (sel: string) => body.querySelector(sel),
    querySelectorAll: (sel: string) => body.querySelectorAll(sel),
    addEventListener: () => {},
    removeEventListener: () => {}
  };
  vi.stubGlobal("document", docMock);
  vi.stubGlobal("window", {
    document: docMock,
    innerWidth: 1280,
    innerHeight: 800,
    getComputedStyle: () => ({ getPropertyValue: () => "", fontSize: "14px" }),
    getSelection: () => null,
    localStorage: { getItem: () => null, setItem: () => {} },
    location: { search: "" },
    setTimeout: (fn: () => void) => { fn(); return 1; },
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

function buildBaseDeco(): TypoPageDecorations {
  return { headerText: "", footerTemplate: "", headerBottomRule: false, watermarkText: "", showCropMarks: false };
}

function verifyCompositeDrawingTransform(): void {
  const pageEl = document.createElement("div");
  const imgEl = document.createElement("img");
  pageEl.appendChild(imgEl);
  document.body.appendChild(pageEl);
  selectWriterDrawingObject(pageEl, imgEl);

  applyContextualObjectCommand(pageEl, "rotateright");
  expect(imgEl.dataset.woDeg).toBe("90");
  expect(imgEl.style.transform).toBe("rotate(90deg)");

  applyContextualObjectCommand(pageEl, "fliphorizontal");
  expect(imgEl.dataset.woDeg).toBe("90");
  expect(imgEl.dataset.woFlipX).toBe("1");
  expect(imgEl.style.transform).toBe("rotate(90deg) scale(-1, 1)");

  applyContextualObjectCommand(pageEl, "flipvertical");
  expect(imgEl.dataset.woFlipY).toBe("1");
  expect(imgEl.style.transform).toBe("rotate(90deg) scale(-1, -1)");

  applyContextualObjectCommand(pageEl, "rotateleft");
  expect(imgEl.dataset.woDeg).toBe("0");
  expect(imgEl.style.transform).toBe("scale(-1, -1)");
}

function verifyNotesDialogMetaAndTabReset(): void {
  const pageEl = document.createElement("div");
  document.body.appendChild(pageEl);
  updateNotesGlobalSettings({
    footnotePos: "belowText", footnoteFormat: "circled", startAt: 3, numberingRule: "eachSection",
    endnotePos: "endOfSection", endnoteFormat: "romanUpper", endnoteStartAt: 5, endnoteNumberingRule: "continuous"
  });
  syncNotesMetaAttributesInPage(pageEl);
  const meta = pageEl.querySelector<HTMLElement>(".wo-notes-config-meta")!;
  expect(meta.getAttribute("data-wo-footnote-pos")).toBe("beneathText");
  expect(meta.getAttribute("data-wo-footnote-format")).toBe("decimalEnclosedCircle");
  expect(meta.getAttribute("data-wo-footnote-start")).toBe("3");
  expect(meta.getAttribute("data-wo-footnote-restart")).toBe("eachSect");
  expect(meta.getAttribute("data-wo-endnote-pos")).toBe("sectEnd");
  expect(meta.getAttribute("data-wo-endnote-format")).toBe("upperRoman");
  expect(meta.getAttribute("data-wo-endnote-start")).toBe("5");
  expect(meta.getAttribute("data-wo-endnote-restart")).toBe("continuous");

  openFootnoteAndEndnoteDialog(pageEl, () => {});
  const dlg = document.getElementById("wo-footnote-endnote-dialog")!;
  const fmtSel = dlg.querySelector<HTMLSelectElement>("[data-object-name='cbNumberFormat']")!;
  const rbEn = dlg.querySelector<HTMLInputElement>("[data-object-name='rbEndnotes']")!;
  fmtSel.value = "alphaLower";
  rbEn.checked = true;
  rbEn.dispatchEvent({ type: "change" } as unknown as Event);
  expect(fmtSel.value).toBe("romanUpper");
  dlg.querySelector<HTMLButtonElement>("[data-object-name='pbApply']")?.click();
  expect(getNotesGlobalSettings().footnoteFormat).toBe("alphaLower");
  expect(getNotesGlobalSettings().endnoteFormat).toBe("romanUpper");

  restoreWriterUiExtraState(undefined);
  expect(getNotesGlobalSettings().footnoteFormat).toBe("arabic");
  expect(getNotesGlobalSettings().endnoteFormat).toBe("romanLower");
  renumberAllNotesInPage(pageEl);
}

function verifySectionLinkToPreviousCleanupAndInherit(): void {
  resetHeaderFooterVariants();
  setHeaderFooterText("header", "第0节全局页眉", "default", 0);
  toggleSectionLinkToPrevious("header", 1);
  setHeaderFooterText("header", "第1节独立页眉", "default", 1);
  setHeaderFooterText("header", "第1节首页页眉", "first", 1);
  setHeaderFooterText("header", "第1节偶页页眉", "even", 1);

  expect(toggleSectionLinkToPrevious("header", 2)).toBe(false);
  expect(resolveSectionHeaderFooterText("header", 2)).toBe("第1节独立页眉");
  const snapUnlinked = getHeaderFooterSnapshot().sectionHeaderByIdx as Record<string, string>;
  expect(snapUnlinked["2:first"]).toBe("第1节首页页眉");
  expect(snapUnlinked["2:even"]).toBe("第1节偶页页眉");

  expect(toggleSectionLinkToPrevious("header", 2)).toBe(true);
  const snapRelinked = getHeaderFooterSnapshot().sectionHeaderByIdx as Record<string, string>;
  expect(snapRelinked["2"]).toBeUndefined();
  expect(snapRelinked["2:first"]).toBeUndefined();
  expect(snapRelinked["2:even"]).toBeUndefined();
}

async function verifyDocxFullSetupAndDecorationsRoundTrip(): Promise<void> {
  const rawHtml = `<p>第一节正文</p><div data-wo-section-break="nextPage"></div><p>第二节正文</p>`;
  const exportedBytes = exportWriterDocToDocxBytes(rawHtml, {
    section: { paperKey: "custom", widthTw: 8504, heightTw: 11339, isLandscape: false, docGrid: { type: "linesAndChars", linePitchTw: 360, charSpace: 32 } },
    headerFooter: { headerText: "首节页眉", footerTemplate: "P.{PAGE}", sectionHeaderByIdx: { 0: "首节页眉", 1: "次节专属页眉" }, hasHeaderBottomRule: true, isFirstPageDifferent: false, isOddEvenDifferent: false },
    notesSettings: { footnotePr: { pos: "beneathText", numFmt: "decimalEnclosedCircle", numStart: 2, numRestart: "eachSect" }, endnotePr: { pos: "sectEnd", numFmt: "upperRoman", numStart: 4, numRestart: "continuous" } },
    pageBackgroundHex: "FDFBF2",
    pageBorders: { style: "double", colorHex: "DC2626", widthPt: 2.25 },
    watermark: { text: "CONFIDENTIAL", color: "#94a3b8", rotateDeg: -45, opacity: 0.4 }
  });
  const zipMap = await decodeZipArchive(exportedBytes);
  const dec = new TextDecoder("utf-8");
  expect(dec.decode(zipMap.get("word/document.xml")!)).toContain('<w:background w:color="FDFBF2"/>');
  expect(dec.decode(zipMap.get("word/document.xml")!)).toContain("<w:pgBorders");
  expect(dec.decode(zipMap.get("word/settings.xml")!)).toContain("<w:displayBackgroundShape/>");
  expect(dec.decode(zipMap.get("word/header1.xml")!)).toContain('id="PowerPlusWaterMarkObject1"');
  expect(dec.decode(zipMap.get("word/header1.xml")!)).toContain('string="CONFIDENTIAL"');

  const imported = await importDocxBytesToWriterDoc(exportedBytes);
  expect(imported.pageBackgroundHex).toBe("FDFBF2");
  expect(imported.pageBorders).toEqual({ style: "double", colorHex: "DC2626", widthPt: 2.25 });
  expect(imported.watermark).toEqual({ text: "CONFIDENTIAL", color: "#94a3b8", rotateDeg: -45, opacity: 0.4 });

  applyImportedDocxSetup(imported);
  const uiExtra = captureWriterUiExtraState();
  expect(uiExtra.customPaperWidthCm).toBeCloseTo(15, 1);
  expect(uiExtra.customPaperHeightCm).toBeCloseTo(20, 1);
  expect(resolveSectionHeaderFooterText("header", 1)).toBe("次节专属页眉");
  const nextOpts = getWriterDocxExportOptions();
  expect(nextOpts.pageBackgroundHex).toBe("FDFBF2");
  expect(nextOpts.watermark?.text).toBe("CONFIDENTIAL");
  expect(nextOpts.pageBorders?.style).toBe("double");
  expect(nextOpts.notesSettings?.footnotePr?.numFmt).toBe("decimalEnclosedCircle");
  expect(nextOpts.section?.docGrid?.type).toBe("linesAndChars");
}

function verifyTypoLongFootnoteAndTopBottomFloat(): void {
  const env = createTestTypoEnv();
  const longNoteText = "长脚注内容用于验证多行预留高度计算准确性避免被后续正文或表格覆盖".repeat(12);
  const fnPara: TypoParagraph = {
    runs: [
      { text: "正文带长脚注", props: { ...NORMAL_RUN_PROPS } },
      { text: "[1]", props: { ...NORMAL_RUN_PROPS, script: "superscript", footnoteEntry: { id: "fn_long_1", marker: "[1]", text: longNoteText } } }
    ],
    props: { ...NORMAL_PARAGRAPH_PROPS },
    markProps: { ...NORMAL_RUN_PROPS }
  };
  const pages = paginateTypoFlow([
    { kind: "paragraph", paragraph: fnPara },
    { kind: "opaque", heightTw: 11200, spacingBeforeTw: 0, spacingAfterTw: 0 },
    { kind: "opaque", heightTw: 2200, spacingBeforeTw: 0, spacingAfterTw: 0 }
  ], env);
  expect(pages.length).toBe(2);
  expect(pages[1].items.some((it) => it.blockIndex === 2)).toBe(true);

  const floatImg = document.createElement("div");
  floatImg.textContent = "FLOAT_IMG";
  const wrappedPara = makeSimplePara("上下型环绕后的首行正文", {
    floatingZones: [{ side: "both", widthTw: 3000, heightTw: 1800, gapTw: 200, source: floatImg }]
  });
  const floatPages = paginateTypoFlow([{ kind: "paragraph", paragraph: wrappedPara }], env);
  const firstItem = floatPages[0].items[0];
  expect(firstItem.kind === "line" && firstItem.topTw === 2000).toBe(true);
  const plainRendered = renderTypoPage(paginateTypoFlow([{ kind: "paragraph", paragraph: makeSimplePara("上下型环绕后的首行正文") }], env)[0], 1, env, buildBaseDeco());
  const plainTopPx = Number.parseFloat(plainRendered.querySelector<HTMLElement>(".wo-typo-glyph")!.style.top);
  const rendered = renderTypoPage(floatPages[0], 1, env, buildBaseDeco());
  const floatNode = rendered.querySelector<HTMLElement>(".wo-typo-opaque")!;
  const glyphNode = rendered.querySelector<HTMLElement>(".wo-typo-glyph")!;
  expect(Number.parseFloat(floatNode.style.top)).toBeCloseTo(twipsToCssPx(env.section.marginTopTw), 1);
  expect(Number.parseFloat(glyphNode.style.top) - plainTopPx).toBeCloseTo(twipsToCssPx(2000), 1);
}

function verifyTypoSectionLineNumbersAndMirrorColumnBoxes(): void {
  const mirrorSec = { ...NORMAL_DOTM_SECTION, mirrorMargins: true, gutterTw: 720 };
  const env = createTestTypoEnv({ section: mirrorSec });
  const borderedPara = makeSimplePara("带边框底纹段落", {
    props: { ...NORMAL_PARAGRAPH_PROPS, borders: { top: "1px solid #000" }, shadingColor: "#fef08a" }
  });
  const secBreakSource = document.createElement("div");
  secBreakSource.setAttribute("data-wo-section-break", "nextPage");
  const blocks: TypoFlowBlock[] = [
    { kind: "paragraph", paragraph: makeSimplePara("第一节第一行") },
    { kind: "paragraph", paragraph: makeSimplePara("第一节第二行") },
    { kind: "pageBreak", source: secBreakSource },
    { kind: "pageBreak", isContinuousSection: true, sectionColsCount: 2, sectionColSpaceTw: 720 },
    { kind: "paragraph", paragraph: makeSimplePara("左栏首行") },
    { kind: "paragraph", paragraph: borderedPara }
  ];
  const pages = paginateTypoFlow(blocks, env);
  const lnState = { ...DEFAULT_LINE_NUMBERING, isEnabled: true, startAt: 1, restartMode: "section" as const };
  const nums = computeTypoLineNumbers(pages, lnState)!;
  expect(nums[0]).toEqual([1, 2]);
  expect(nums[1][0]).toBe(1);

  const p2 = pages[1];
  const renderedP2 = renderTypoPage(p2, pages.length, env, { ...buildBaseDeco(), lineNumbering: lnState }, nums[1]);
  const col1Item = p2.items.find((it) => it.kind === "line" && it.columnIndex === 1)!;
  const localEnv: TypoLayoutEnvironment = {
    ...env,
    columns: col1Item.columnsOverride,
    columnWidthTw: col1Item.columnsOverride?.widthsTw[0] ?? env.columnWidthTw
  };
  const expectedCol1LeftPx = twipsToCssPx(getColumnLeftTw(localEnv, 1, p2.index));
  const paraBox = renderedP2.querySelector<HTMLElement>(".wo-typo-para-box")!;
  expect(Number.parseFloat(paraBox.style.left)).toBeCloseTo(expectedCol1LeftPx, 1);
}

async function verifyTocCustomHeadingAndMultiLayerBasedOn(): Promise<void> {
  const tocHtml = `<div data-wo-toc="1"><div style="font-weight:700;">Executive Contents</div><div data-toc-target="sec1" data-toc-level="1"><a href="#sec1">Intro</a><span data-toc-page="1">1</span></div></div>`;
  const tocDoc = await importDocxBytesToWriterDoc(exportWriterDocToDocxBytes(tocHtml));
  expect(tocDoc.html).toContain("Executive Contents");
  expect(tocDoc.html).not.toContain(">目录<");

  const stylesXml = `<?xml version="1.0" encoding="UTF-8"?>
    <w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:style w:type="paragraph" w:customStyle="1" w:styleId="Lv4"><w:name w:val="Lv4"/><w:basedOn w:val="Lv3"/><w:rPr><w:i/></w:rPr></w:style>
      <w:style w:type="paragraph" w:customStyle="1" w:styleId="Lv3"><w:name w:val="Lv3"/><w:basedOn w:val="Lv2"/><w:pPr><w:jc w:val="center"/></w:pPr></w:style>
      <w:style w:type="paragraph" w:customStyle="1" w:styleId="Lv2"><w:name w:val="Lv2"/><w:basedOn w:val="Lv1"/><w:rPr><w:sz w:val="32"/></w:rPr></w:style>
      <w:style w:type="paragraph" w:customStyle="1" w:styleId="Lv1"><w:name w:val="Lv1"/><w:rPr><w:rFonts w:eastAsia="KaiTi"/><w:b/><w:color w:val="DC2626"/></w:rPr></w:style>
      <w:style w:type="paragraph" w:styleId="CycleA"><w:basedOn w:val="CycleB"/></w:style>
      <w:style w:type="paragraph" w:styleId="CycleB"><w:basedOn w:val="CycleA"/></w:style>
    </w:styles>`;
  const parsed = parseStylesXml(stylesXml);
  const lv4 = parsed.get("Lv4")!;
  expect(lv4.fontFamily).toBe("KaiTi");
  expect(lv4.isBold).toBe(true);
  expect(lv4.colorHex).toBe("DC2626");
  expect(lv4.halfPtSize).toBe(32);
  expect(lv4.jc).toBe("center");
  expect(lv4.isItalic).toBe(true);
  expect(parsed.get("CycleA")).toBeDefined();
}

function verifyEnglishZeroChinesePartA(): void {
  setLocale("en-US");
  expect(localizeOmathGalleryTitle("内置常用数学公式 (Common)")).not.toMatch(/[\u4e00-\u9fa5]/);
  expect(localizeOmathItemTitle("勾股定理")).toBe("Pythagorean Theorem");
  expect(localizeOmathItemTitle("二次公式")).toBe("Quadratic Formula");
  expect(localizeOmathItemTitle("分式 #3")).toBe("Fraction #3");
  expect(localizeOmathSymbolPaletteTitle("希腊字母 (greekLetters)")).toBe("Greek Letters");

  const env = createTestTypoEnv();
  const pages = paginateTypoFlow([
    { kind: "paragraph", paragraph: makeSimplePara("Page 1") },
    { kind: "pageBreak", parity: "odd" },
    { kind: "paragraph", paragraph: makeSimplePara("Page 3") }
  ], env);
  const pageDom = renderTypoPage(pages[0], pages.length, env, { ...buildBaseDeco(), showFormattingMarks: true });
  expect(pageDom.querySelector(".wo-typo-break-mark")?.textContent).toBe("···· Section Break ····");

  const sigBanner = buildSignatureBannerHtml([{
    id: "sig1", subjectName: "Alice", signingTime: "2026-11-20", references: [], isValid: true, status: "VALID"
  }]);
  expect(sigBanner).not.toMatch(/[\u4e00-\u9fa5]/);

  const td = document.createElement("td");
  applyDiagonalCellHeader(td, "double");
  expect(td.innerHTML).not.toMatch(/[\u4e00-\u9fa5]/);
  expect(formatCaptionLabel("figure", 2, 1, "Architecture")).toBe("Figure 1-2 Architecture");

  const refHost = document.createElement("div");
  refHost.innerHTML = `<span data-wo-cross-ref="1" data-wo-target-caption-id="missing">ref</span>`;
  refreshCrossReferencesInDom(refHost);
  expect(refHost.querySelector("[data-wo-cross-ref]")?.textContent).toBe("Error! Reference source not found.");

  expect(formatSpreadPageIndicator([0, 1], 6)).toBe("Pages 1-2 of 6");
  const bookHtml = renderBookModeHtml({ isActive: true, currentSpreadIndex: 0, totalPages: 2, spreadMode: "two_page", theme: "ivory" }, ["A", "B"]);
  expect(bookHtml).not.toMatch(/[\u4e00-\u9fa5]/);
}

function verifyEnglishZeroChinesePartB(): void {
  setLocale("en-US");
  const inspectHost = document.createElement("div");
  inspectHost.innerHTML = `<span data-wo-comment="1">Note</span><span style="display:none">Hidden</span>`;
  const report = inspectDocumentDom(inspectHost, { author: "Bob", company: "Acme" });
  expect(JSON.stringify(report)).not.toMatch(/[\u4e00-\u9fa5]/);

  const sealHtml = WriterExamSealingLineEngine.generateSealingLineHtml({ position: "left", pageWidthPx: 794, pageHeightPx: 1123 });
  expect(sealHtml).not.toMatch(/[\u4e00-\u9fa5]/);
  expect(WriterTableContinuationEngine.renderContinuationBanner({ tableId: "t1", title: "Table 1", totalColumns: 3 })).not.toMatch(/[\u4e00-\u9fa5]/);
  expect(JSON.stringify(validateOfficialDocumentMetrics(document.createElement("div")))).not.toMatch(/[\u4e00-\u9fa5]/);

  const govHtml = generateOfficialDocumentTemplateHtml({
    issuerLogoText: "Header", documentNumber: "No.1", title: "Notice", primaryRecipient: "All Units",
    bodyParagraphs: ["Body"], issuingAuthority: "Office", issuingDate: "2026-11-20",
    copyTo: ["Dept A", "Dept B"], printOffice: "Secretariat", printDate: "2026-11-20"
  });
  expect(govHtml).not.toMatch(/[\u4e00-\u9fa5]/);
  expect(WriterDocSignOffAlignEngine.layoutSignOff({ documentNumber: "No.2", signers: [{ name: "Alice" }] }).html).not.toMatch(/[\u4e00-\u9fa5]/);
  expect(WriterLinkedTextBoxEngine.renderBoxHtml("tb1", "Hello", true)).not.toMatch(/[\u4e00-\u9fa5]/);

  const dispatchPage = document.createElement("div");
  dispatchPage.innerHTML = "<p>Sample paragraph</p>";
  document.body.appendChild(dispatchPage);
  for (const cmd of ["smartbeautify", "officialdoctemplate", "documentinspector", "tablecontinuationbanner"]) {
    dispatchDeepParityCommands({ page: dispatchPage, norm: cmd, onCommitMutation: () => {} });
    expect(document.getElementById("wo-command-toast")?.textContent ?? "").not.toMatch(/[\u4e00-\u9fa5]/);
  }
}

describe("Phase R8-S3: Writer / Typo / DOCX 深度对齐与 en-US 零中文残留验证", () => {
  beforeEach(() => {
    installTestDomGlobals();
  });

  afterEach(() => {
    setLocale("zh-CN");
    resetNotesGlobalSettings();
    resetHeaderFooterVariants();
    resetWriterTabSetupToDefault();
    vi.unstubAllGlobals();
  });

  it("1-3. 旋转翻转复合叠加、脚注尾注独立切换写回重置与页眉页脚同前节清理继承", () => {
    verifyCompositeDrawingTransform();
    verifyNotesDialogMetaAndTabReset();
    verifySectionLinkToPreviousCleanupAndInherit();
  });

  it("4 & 9. 多节自定义纸张 .docx 水印、背景色、页面边框、网格与注释配置全保真往返", async () => {
    await verifyDocxFullSetupAndDecorationsRoundTrip();
  });

  it("5-8. Typo 长脚注预留高度、topBottom 首行下推、行号每节重编与对称边距多栏横坐标对齐", () => {
    verifyTypoLongFootnoteAndTopBottomFloat();
    verifyTypoSectionLineNumbersAndMirrorColumnBoxes();
  });

  it("10-12. 目录自定义标题保留、styles.xml 逆序多层继承防环与 en-US 零中文残留", async () => {
    await verifyTocCustomHeadingAndMultiLayerBasedOn();
    verifyEnglishZeroChinesePartA();
    verifyEnglishZeroChinesePartB();
  });
});
