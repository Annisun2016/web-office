import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openColorDialog } from "../../components/ColorDialog";
import { tryOpenWriterVisualGallery, showHoverCascadeSubmenu } from "../../components/RibbonCascadeAndGalleries";
import {
  showNativeDialogModal,
  showStyleGalleryPopup,
  showTableGridPickerPopup
} from "../../components/RibbonPopupMenu";
import { openWriterFormDialog } from "../../components/WriterFormDialog";
import type { UiRibbonControl } from "../../types/woBundle";
import { openColumnAutoFilterPopup } from "../EtCombineFormulaAndFilter";
import { openConsolidateDialog } from "../EtConsolidateAndWhatIfEngine";
import type { IEtRuntimePivotEntry } from "../EtContextualTabActivator";
import {
  openConditionalFormatManagerDialog,
  openPageAndPrintSetupDialog,
  renderPivotFieldListTaskPane
} from "../EtCoreDialogsAndTaskPanes";
import { openRenameWorksheetDialog } from "../EtDialogsAndDataTools";
import { ensureEtOfficialFunctionsLoaded } from "../EtFormulaAutoCompleteAndTip";
import { openOfficialEtFunctionWizard } from "../EtFunctionWizardDialog";
import { createInitialEtState, getActiveWorksheet } from "../EtSpreadsheetCanvas";
import {
  openPdfFreeTextModal,
  openPdfPageRangeExtractModal,
  openPdfWatermarkConfigModal
} from "../PdfAdvancedToolsEngine";
import {
  applyCommandToPdfZoom,
  loadExtractedPdfPagesIntoStore,
  openPdfFindBarAndFocus,
  renderPdfReaderCanvas,
  resetPdfTransientToolAndFindState
} from "../PdfReaderCanvas";
import { ensureUiEntriesMenusLoaded, showOfficialUiFloatBar } from "../UiEntriesContextMenuEngine";
import { buildThreadedCommentCardElement } from "../WriterCommentThreadEngine";
import { toggleDocProtectionTaskPane } from "../WriterDocProtectionPane";
import { setReviewPaneOrientation } from "../WriterReviewConfigStore";
import { syncWriterDockReviewingPane } from "../WriterReviewDialogsAndPane";

interface NodeFsModule {
  readFileSync(filePath: string, encoding: string): string;
}

function decodeHtmlEntities(rawText: string): string {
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
        return Array.from(store.entries()).map(([nameKey, val]) => `${nameKey}:${val}`).join(";");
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
    contains: (clsName: string) => owner.className.split(/\s+/).includes(clsName)
  };
}

function matchesSingleToken(node: R11MockElement, selector: string): boolean {
  const trimmed = selector.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("#")) return node.id === trimmed.slice(1);
  if (trimmed.startsWith(".")) {
    const reqClasses = trimmed.slice(1).split(".");
    return reqClasses.every((cls) => node.classList.contains(cls));
  }
  const attrMatch = trimmed.match(/^([a-z0-9_-]*)\[([a-z0-9_-]+)(?:="([^"]*)")?\]$/i);
  if (attrMatch) {
    const [, tagPart, attrName, attrExpected] = attrMatch;
    if (tagPart && node.tagName.toLowerCase() !== tagPart.toLowerCase()) return false;
    const actualVal = node.getAttribute(attrName);
    if (actualVal === null) return false;
    return attrExpected === undefined ? true : actualVal === attrExpected;
  }
  const tagDotMatch = trimmed.match(/^([a-z0-9]+)\.(.+)$/i);
  if (tagDotMatch) {
    if (node.tagName.toLowerCase() !== tagDotMatch[1].toLowerCase()) return false;
    return tagDotMatch[2].split(".").every((cls) => node.classList.contains(cls));
  }
  return node.tagName.toLowerCase() === trimmed.toLowerCase();
}

function collectMatchingDescendants(root: R11MockElement, selectorGroup: string): R11MockElement[] {
  const parts = selectorGroup.split(",").map((seg) => seg.trim()).filter(Boolean);
  const results: R11MockElement[] = [];
  const visit = (curNode: R11MockElement): void => {
    for (const child of curNode.children) {
      if (parts.some((sel) => matchesSingleToken(child, sel))) results.push(child);
      visit(child);
    }
  };
  visit(root);
  return results;
}

const VOID_HTML_TAGS = new Set(["input", "img", "br", "hr", "meta", "link"]);

function applyParsedAttributes(el: R11MockElement, attrChunk: string): void {
  const attrRegex = /([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  let match = attrRegex.exec(attrChunk);
  while (match) {
    const attrName = match[1];
    const rawVal = match[2] ?? match[3] ?? match[4] ?? "";
    const decodedVal = decodeHtmlEntities(rawVal);
    el.setAttribute(attrName, decodedVal);
    if (attrName === "value") el.value = decodedVal;
    if (attrName === "checked") el.checked = true;
    match = attrRegex.exec(attrChunk);
  }
}

function parseSimpleHtmlInto(container: R11MockElement, htmlSource: string): void {
  const stack: R11MockElement[] = [container];
  const tokenRe = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9-]+)\s*>|<([a-zA-Z0-9-]+)([^>]*?)(\/?)>|([^<]+)/g;
  let token = tokenRe.exec(htmlSource);
  while (token) {
    const topEl = stack[stack.length - 1] ?? container;
    if (token[1]) {
      if (stack.length > 1) stack.pop();
    } else if (token[2]) {
      const tagLower = token[2].toLowerCase();
      const childEl = new R11MockElement(tagLower);
      applyParsedAttributes(childEl, token[3] ?? "");
      topEl.appendChild(childEl);
      const isSelfClosing = Boolean(token[4]) || VOID_HTML_TAGS.has(tagLower);
      if (!isSelfClosing) stack.push(childEl);
    } else if (token[5]) {
      const textNode = new R11MockElement("#text");
      textNode.nodeType = 3;
      textNode.nodeValue = decodeHtmlEntities(token[5]);
      topEl.appendChild(textNode);
    }
    token = tokenRe.exec(htmlSource);
  }
}

class R11MockElement {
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
  public src = "";
  public alt = "";
  public checked = false;
  public disabled = false;
  public selected = false;
  public size = 0;
  public parentElement: R11MockElement | null = null;
  public children: R11MockElement[] = [];
  public childNodes: R11MockElement[] = [];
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
    if (!htmlStr) return;
    parseSimpleHtmlInto(this, htmlStr);
  }

  public get outerHTML(): string {
    const tagLow = this.tagName.toLowerCase();
    const clsAttr = this.className ? ` class="${this.className}"` : "";
    const idAttr = this.id ? ` id="${this.id}"` : "";
    const styleTxt = (this.styleProxy as { cssText: string }).cssText;
    const styleAttr = styleTxt ? ` style="${styleTxt}"` : "";
    return `<${tagLow}${idAttr}${clsAttr}${styleAttr}>${this.innerHTML}</${tagLow}>`;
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

  public appendChild<T extends R11MockElement>(child: T): T {
    if (child.parentElement) child.remove();
    child.parentElement = this;
    this.childNodes.push(child);
    if (child.nodeType === 1) this.children.push(child);
    if (this.tagName === "SELECT" && child.tagName === "OPTION" && (child.selected || !this.value)) {
      this.value = child.value;
    }
    return child;
  }

  public append(...items: Array<R11MockElement | string>): void {
    for (const item of items) {
      if (typeof item === "string") {
        const txt = new R11MockElement("#text");
        txt.nodeType = 3;
        txt.nodeValue = item;
        this.appendChild(txt);
      } else {
        this.appendChild(item);
      }
    }
  }

  public insertBefore<T extends R11MockElement>(newNode: T, refNode: R11MockElement | null): T {
    if (!refNode) return this.appendChild(newNode);
    if (newNode.parentElement) newNode.remove();
    newNode.parentElement = this;
    const childIdx = this.children.indexOf(refNode);
    if (childIdx >= 0) this.children.splice(childIdx, 0, newNode);
    else this.children.push(newNode);
    const nodeIdx = this.childNodes.indexOf(refNode);
    if (nodeIdx >= 0) this.childNodes.splice(nodeIdx, 0, newNode);
    else this.childNodes.push(newNode);
    return newNode;
  }

  public replaceChildren(...items: R11MockElement[]): void {
    this.children = [];
    this.childNodes = [];
    this.rawText = "";
    this.append(...items);
  }

  public remove(): void {
    if (!this.parentElement) return;
    const par = this.parentElement;
    par.children = par.children.filter((ch) => ch !== this);
    par.childNodes = par.childNodes.filter((ch) => ch !== this);
    this.parentElement = null;
  }

  public querySelector(selector: string): R11MockElement | null {
    return collectMatchingDescendants(this, selector)[0] ?? null;
  }

  public querySelectorAll(selector: string): R11MockElement[] {
    return collectMatchingDescendants(this, selector);
  }

  public getBoundingClientRect(): DOMRect {
    return { left: 40, top: 60, right: 180, bottom: 92, width: 140, height: 32, x: 40, y: 60, toJSON: () => ({}) };
  }

  public addEventListener(eventName: string, cb: (ev: unknown) => void): void {
    const list = this.listeners.get(eventName) ?? [];
    list.push(cb);
    this.listeners.set(eventName, list);
  }

  public focus(): void { /* noop for headless test */ }
  public select(): void { /* noop for headless test */ }
  public setSelectionRange(): void { /* noop for headless test */ }
  public getContext(): null { return null; }
  public closest(): null { return null; }
  public click(): void {
    for (const fn of this.listeners.get("click") ?? []) fn({ target: this, stopPropagation: () => {} });
  }
  public scrollIntoView(): void { /* noop */ }
  public contains(other: R11MockElement | null): boolean {
    let cur: R11MockElement | null = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }
}

function createMockDocumentObject(body: R11MockElement, docEl: R11MockElement): Record<string, unknown> {
  return {
    body,
    documentElement: docEl,
    createElement: (tag: string) => new R11MockElement(tag),
    createTextNode: (txt: string) => {
      const textNode = new R11MockElement("#text");
      textNode.nodeType = 3;
      textNode.nodeValue = txt;
      return textNode;
    },
    getElementById: (idVal: string) => body.querySelector(`#${idVal}`),
    querySelector: (sel: string) => body.querySelector(sel),
    querySelectorAll: (sel: string) => body.querySelectorAll(sel),
    queryCommandState: (cmd: string) => cmd === "bold",
    addEventListener: () => {},
    removeEventListener: () => {}
  };
}

function installMockBrowserDom(): { body: R11MockElement; cleanup: () => void } {
  const body = new R11MockElement("body");
  const docEl = new R11MockElement("html");
  docEl.appendChild(body);
  const mockDoc = createMockDocumentObject(body, docEl);
  const mockWin = {
    innerWidth: 1280,
    innerHeight: 800,
    document: mockDoc,
    setTimeout: (cb: () => void) => setTimeout(cb, 0),
    clearTimeout: (timerId: ReturnType<typeof setTimeout>) => clearTimeout(timerId),
    requestAnimationFrame: (cb: () => void) => { cb(); return 1; },
    addEventListener: () => {},
    removeEventListener: () => {},
    getSelection: () => ({ rangeCount: 1, anchorNode: body, getRangeAt: () => ({ collapsed: false }) }),
    getComputedStyle: () => ({ fontWeight: "700", fontStyle: "normal", textDecorationLine: "none" })
  };
  const globals = globalThis as Record<string, unknown>;
  const prevDoc = globals.document;
  const prevWin = globals.window;
  const prevHtmlEl = globals.HTMLElement;
  globals.document = mockDoc;
  globals.window = mockWin;
  globals.HTMLElement = R11MockElement;
  return {
    body,
    cleanup: () => {
      globals.document = prevDoc;
      globals.window = prevWin;
      globals.HTMLElement = prevHtmlEl;
    }
  };
}

function makeDummyControl(idVal: string, labelText = idVal): UiRibbonControl {
  return {
    id: idVal,
    label: labelText,
    kind: "gallery",
    iconUrl: "",
    isLarge: true,
    subItems: []
  } as unknown as UiRibbonControl;
}

describe("Round 11 Frontend 2B-1: 二级弹窗/级联菜单/审阅窗格/透视筛选/PDF 深色闭环与存储型 XSS 防护", () => {
  let domEnv: { body: R11MockElement; cleanup: () => void } | null = null;

  beforeEach(() => {
    domEnv = installMockBrowserDom();
  });

  afterEach(() => {
    resetPdfTransientToolAndFindState();
    setReviewPaneOrientation("none");
    domEnv?.cleanup();
    domEnv = null;
  });

  it("R11-13: 全系二级模态对话框消除硬编码 #f3f5f8/#ffffff/#1f2329，统一挂载 .wo-modal-header/.wo-modal-body 与深色令牌", async () => {
    const formBody = document.createElement("div");
    openWriterFormDialog({ title: "段落设置", body: formBody });
    const writerDlg = document.getElementById("wo-writer-form-dialog")!;
    expect(writerDlg.querySelector(".wo-modal-header")).not.toBeNull();
    expect(writerDlg.outerHTML).not.toContain("#f3f5f8");
    expect(writerDlg.outerHTML).not.toContain("#1f2329");

    openColorDialog({ initialColor: "#3662ec", onApply: () => {} });
    const colorDlg = document.getElementById("wo-color-dialog")!;
    expect(colorDlg.outerHTML).not.toContain("#1f2329");
    expect(colorDlg.outerHTML).not.toContain("#dfe3ec");

    const etState = createInitialEtState();
    openRenameWorksheetDialog(etState, () => {});
    expect(document.getElementById("et-native-business-dialog")!.outerHTML).not.toContain("#f3f5f8");

    await ensureEtOfficialFunctionsLoaded();
    openOfficialEtFunctionWizard(etState, () => {});
    await Promise.resolve();
    const fnWizardHtml = document.getElementById("et-official-function-wizard-modal")!.outerHTML;
    expect(fnWizardHtml).not.toContain("#1f2329");
    expect(fnWizardHtml).not.toContain("#f8fafc");

    openConsolidateDialog(etState, () => {});
    expect(document.getElementById("et-consolidate-modal")!.outerHTML).not.toContain("#f3f5f8");
  });

  it("R11-14: 级联子菜单、8 类画廊预设卡片、表格网格与迷你浮动栏消除亮底黑字硬编码并改用 var(--active-bg)", async () => {
    const anchor = document.createElement("button");
    document.body.appendChild(anchor);

    showHoverCascadeSubmenu(anchor, [{ id: "WrapSquare", label: "四周型" }], () => {});
    expect(document.querySelector(".wo-cascade-submenu")).not.toBeNull();

    for (const galleryId of [
      "DocerBullets",
      "Numbering",
      "FontEffects",
      "WaterMarkMenuInInsertTab",
      "InsertTableOfContentsPage",
      "PageLayout_CoverPageInsert",
      "ThemeEffects",
      "m_Symbols",
      "PageLayout_InsertPageNumbers"
    ]) {
      const handled = tryOpenWriterVisualGallery(anchor, makeDummyControl(galleryId), () => {});
      expect(handled).toBe(true);
      const popupHtml = document.getElementById("wo-active-popup-menu")!.outerHTML;
      expect(popupHtml).not.toMatch(/background:\s*#fff(?:fff)?[;"]/i);
      expect(popupHtml).not.toContain("#1f2329");
    }

    showStyleGalleryPopup(anchor, () => {});
    const stylePopup = document.getElementById("wo-active-popup-menu")!;
    expect((stylePopup.children[0] as HTMLElement).style.color).toBe("var(--text-primary)");
    showTableGridPickerPopup(anchor, makeDummyControl("InsertTable"), () => {});
    expect(document.getElementById("wo-active-popup-menu")!.outerHTML).not.toContain("#1f2329");

    await ensureUiEntriesMenusLoaded();
    showOfficialUiFloatBar(anchor.getBoundingClientRect(), "12", () => {});
    await Promise.resolve();
    const activeMiniBtn = document.querySelector(".wo-mini-btn.active") as HTMLElement | null;
    expect(activeMiniBtn).not.toBeNull();
    expect(activeMiniBtn!.style.background).toBe("var(--active-bg)");
  });

  it("R11-15: 文字审阅窗格、限制编辑窗格与批注回复卡片移除硬编码亮底深字", () => {
    const outer = document.createElement("div");
    const viewport = document.createElement("div");
    const pageEl = document.createElement("div");
    pageEl.id = "wo-writer-active-page";
    viewport.appendChild(pageEl);
    outer.appendChild(viewport);
    document.body.appendChild(outer);

    setReviewPaneOrientation("vertical");
    syncWriterDockReviewingPane(pageEl);
    const revPane = document.getElementById("wo-writer-reviewing-pane")!;
    expect(revPane.outerHTML).not.toContain("background:#ffffff");
    expect(revPane.outerHTML).not.toContain("background:#f8fafc");

    toggleDocProtectionTaskPane(pageEl, () => {}, () => {});
    const protPane = document.getElementById("wo-doc-protection-pane")!;
    expect(protPane.outerHTML).not.toContain("background:#ffffff");
    expect(protPane.outerHTML).not.toContain("#1e293b");

    const commentAnchor = document.createElement("span");
    commentAnchor.dataset.woComment = "1";
    commentAnchor.dataset.woCommentText = "请核对数据";
    const card = buildThreadedCommentCardElement(commentAnchor, pageEl, () => {});
    expect(card.outerHTML).not.toContain("#f8fafc");
    expect(card.querySelector(".wo-comment-reply-input")).not.toBeNull();
  });

  it("R11-16 & R11-17: 电子表格自动筛选/透视表侧栏与 PDF 查找栏及全系 PDF 弹窗统一走深色语义类", () => {
    const etState = createInitialEtState();
    const sheet = getActiveWorksheet(etState);
    const anchor = document.createElement("button");
    openColumnAutoFilterPopup(anchor, sheet, 0, 5, new Set(), () => {});
    const filterPopup = document.getElementById("wo-et-autofilter-popup")!;
    expect(filterPopup.outerHTML).not.toContain("#1f2329");

    loadExtractedPdfPagesIntoStore([
      { pageNumber: 1, title: "P1", paragraphs: ["Hello PDF"], rawParagraphs: ["Hello PDF"], tableRows: [], strokes: [] }
    ]);
    openPdfFindBarAndFocus();
    const pdfView = renderPdfReaderCanvas(100);
    const findBar = pdfView.querySelector(".writer-find-bar")!;
    expect(findBar.outerHTML).not.toContain("background:#fff");

    openPdfPageRangeExtractModal(3, "extract", () => {});
    openPdfFreeTextModal("init", () => {});
    openPdfWatermarkConfigModal("DRAFT", () => {});
    applyCommandToPdfZoom(100, "signature", "签名");
    applyCommandToPdfZoom(100, "hyperlink", "超链接");

    for (const modalId of [
      "wo-pdf-page-range-modal",
      "wo-pdf-freetext-modal",
      "wo-pdf-watermark-modal",
      "wo-pdf-signature-modal",
      "wo-pdf-hyperlink-modal"
    ]) {
      const modalRoot = document.getElementById(modalId)!;
      expect(modalRoot.querySelector(".wo-modal-dialog")).not.toBeNull();
      expect(modalRoot.outerHTML).not.toContain("background:#fff");
    }
  });

  it("R11-22: 严格阻断数据透视表首行字段名、条件格式区域、打印区域与 showNativeDialogModal 标题存储型 DOM XSS", () => {
    const etState = createInitialEtState();
    const sheet = getActiveWorksheet(etState);
    const xssHeader = '"><img src=x onerror=alert(1)><script>evil()</script>';
    sheet.cells.A1 = xssHeader;
    sheet.cells.B1 = "销售额";
    const pivotEntry: IEtRuntimePivotEntry = {
      id: "pt_1",
      name: "PivotTable1",
      sourceSheetName: sheet.sheetName,
      sourceRange: "A1:B5",
      targetRange: "D1:E5",
      rowField: xssHeader,
      valueField: "销售额",
      summaryType: "SUM"
    };

    const pivotPane = renderPivotFieldListTaskPane(etState, sheet, pivotEntry, () => {}, () => {});
    expect(pivotPane.querySelectorAll("img").length).toBe(0);
    expect(pivotPane.querySelectorAll("script").length).toBe(0);
    expect(pivotPane.outerHTML).not.toContain("background:#f8fafc");
    const rowSel = pivotPane.querySelector(".et-pt-row-sel") as HTMLSelectElement;
    expect(rowSel.children[0]?.textContent).toBe(xssHeader);

    const attrEscapePayload = '" autofocus onfocus="alert(1)"><img src=x onerror=alert(2)>';
    openConditionalFormatManagerDialog(sheet, attrEscapePayload, () => {});
    const cfModal = document.getElementById("et-core-interactive-modal")!;
    expect(cfModal.querySelectorAll("img").length).toBe(0);
    expect((cfModal.querySelector("#et-cf-range") as HTMLInputElement).value).toBe(attrEscapePayload);

    openPageAndPrintSetupDialog(sheet, attrEscapePayload, () => {});
    const prModal = document.getElementById("et-core-interactive-modal")!;
    expect(prModal.querySelectorAll("img").length).toBe(0);
    expect((prModal.querySelector("#et-pr-area") as HTMLInputElement).value).toBe(attrEscapePayload);

    showNativeDialogModal('<img src=x onerror=alert(9)>恶意标题', "<p>正文</p>");
    const nativeModal = document.getElementById("wo-native-modal")!;
    expect(nativeModal.querySelectorAll("img").length).toBe(0);
    expect(nativeModal.querySelector("strong")?.textContent).toBe('<img src=x onerror=alert(9)>恶意标题');
  });

  it("shell.css 静态契约：补齐全部深色模式选择器并确保 @media print 保留 #ds-vdr-watermark-overlay", async () => {
    const fsSpecifier = "node:fs";
    const fsMod = (await import(/* @vite-ignore */ fsSpecifier)) as unknown as NodeFsModule;
    const cssText = fsMod.readFileSync("src/styles/shell.css", "utf-8");

    const requiredDarkSnippets = [
      'html[data-ds-theme="dark"] .wo-cascade-submenu',
      'html[data-ds-theme="dark"] #wo-shell-tab-popup',
      'html[data-ds-theme="dark"] .wo-popup-item-left img',
      'html[data-ds-theme="dark"] .wo-mini-btn img',
      'html[data-ds-theme="dark"] .ribbon-small-row-btn img',
      'html[data-ds-theme="dark"] .et-cf-left-list',
      'html[data-ds-theme="dark"] .et-cf-func-item',
      'html[data-ds-theme="dark"] .et-cf-param-label',
      'html[data-ds-theme="dark"] .wo-docmap-sidebar',
      'html[data-ds-theme="dark"] .writer-outline-pane',
      'html[data-ds-theme="dark"] .wo-rev-card',
      'html[data-ds-theme="dark"] .wo-rev-mini-btn',
      'html[data-ds-theme="dark"] .wo-track-mode-pill',
      'html[data-ds-theme="dark"] #wo-writer-reviewing-pane',
      'html[data-ds-theme="dark"] #wo-writer-protection-pane',
      'html[data-ds-theme="dark"] #wo-et-autofilter-popup select',
      'html[data-ds-theme="dark"] #et-formula-arg-screentip',
      'html[data-ds-theme="dark"] #et-formula-autocomplete-popup',
      'html[data-ds-theme="dark"] .et-pivot-taskpane',
      'html[data-ds-theme="dark"] #wo-pdf-measure-panel',
      'html[data-ds-theme="dark"] .ribbon-inline-select',
      'html[data-ds-theme="dark"] .ribbon-pdf-zoom-select',
      'html[data-ds-theme="dark"] .ribbon-pdf-zoom-input'
    ];
    for (const snippet of requiredDarkSnippets) {
      expect(cssText).toContain(snippet);
    }

    expect(cssText).toContain(
      "body.wo-typo-preview-open > *:not(#wo-typo-print-preview):not(#ds-vdr-watermark-overlay)"
    );
  });
});
