import { describe, expect, it } from "vitest";
import { getLocale, setLocale } from "../../i18n";
import { getLastTriggeredPdfExportRecord, type PdfPageModel } from "../PdfAdvancedToolsEngine";
import {
  PDF_MEASURE_PANEL_ID,
  PDF_SLIDESHOW_OVERLAY_ID,
  applyCommandToPdfZoom,
  capturePdfTabSnapshot,
  computePdfMeasureMetrics,
  computeSnappedPdfMeasurePoint,
  exportPdfAnnotationsMarkdown,
  getPdfContextRuntimeSnapshot,
  getPdfEbookFontMode,
  getPdfMeasureState,
  importPdfAnnotationsFromPayload,
  importPdfFormDataFromPayload,
  isPdfSlideshowOverlayOpen,
  openPdfFindBarAndFocus,
  recordPdfMeasurePointOnPage,
  renderPdfReaderCanvas,
  restorePdfTabSnapshot,
  serializeCompressedPdf14Bytes,
  type PdfRichPageModel,
  type PdfRichStrokeRecord
} from "../PdfReaderCanvas";

interface ListenerEntry {
  type: string;
  fn: (ev: Record<string, unknown>) => void;
}

class MiniClassList {
  private readonly tokens = new Set<string>();
  syncFromString(raw: string): void {
    this.tokens.clear();
    raw.split(/\s+/).filter(Boolean).forEach((tk) => this.tokens.add(tk));
  }
  toClassString(): string { return Array.from(this.tokens).join(" "); }
  add(...items: string[]): void { items.forEach((it) => { if (it) this.tokens.add(it); }); }
  remove(...items: string[]): void { items.forEach((it) => this.tokens.delete(it)); }
  contains(item: string): boolean { return this.tokens.has(item); }
  toggle(item: string, force?: boolean): boolean {
    const next = force === undefined ? !this.tokens.has(item) : force;
    if (next) this.tokens.add(item);
    else this.tokens.delete(item);
    return next;
  }
}

function kebabToCamelKey(kebab: string): string {
  return kebab.replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
}

class MiniElement {
  readonly tagName: string;
  id = "";
  value = "";
  max = "";
  min = "";
  type = "";
  textContent = "";
  innerHTML = "";
  width = 0;
  height = 0;
  clientWidth = 794;
  clientHeight = 1123;
  tabIndex = 0;
  scrollTop = 0;
  files: unknown[] = [];
  parentElement: MiniElement | null = null;
  readonly children: MiniElement[] = [];
  readonly dataset: Record<string, string> = {};
  readonly style: Record<string, string> = { cssText: "" };
  readonly classList = new MiniClassList();
  mock2dContext: Record<string, unknown> | null = null;
  private readonly attrs = new Map<string, string>();
  private readonly listeners: ListenerEntry[] = [];

  constructor(tag: string) { this.tagName = tag.toUpperCase(); }
  get className(): string { return this.classList.toClassString(); }
  set className(val: string) { this.classList.syncFromString(val); }
  setAttribute(name: string, val: string): void { this.attrs.set(name, val); }
  getAttribute(name: string): string | null { return this.attrs.get(name) ?? null; }
  getContext(): Record<string, unknown> | null { return this.mock2dContext; }
  toDataURL(mime = "image/png"): string { return `data:${mime};base64,AA==`; }
  focus(): void {}
  setSelectionRange(): void {}
  getBoundingClientRect(): { left: number; top: number; right: number; bottom: number; width: number; height: number } {
    return { left: 0, top: 0, right: 794, bottom: 1123, width: 794, height: 1123 };
  }
  appendChild(child: MiniElement): MiniElement {
    if (child.tagName !== "#TEXT") {
      child.parentElement = this;
      this.children.push(child);
    }
    return child;
  }
  append(...nodes: Array<MiniElement | string>): void {
    for (const item of nodes) {
      if (typeof item !== "string") this.appendChild(item);
    }
  }
  remove(): void {
    if (!this.parentElement) return;
    const idx = this.parentElement.children.indexOf(this);
    if (idx >= 0) this.parentElement.children.splice(idx, 1);
    this.parentElement = null;
  }
  replaceWith(replacement: MiniElement): void {
    if (!this.parentElement) return;
    const idx = this.parentElement.children.indexOf(this);
    if (idx >= 0) {
      replacement.parentElement = this.parentElement;
      this.parentElement.children[idx] = replacement;
    }
    this.parentElement = null;
  }
  addEventListener(type: string, fn: (ev: Record<string, unknown>) => void): void {
    this.listeners.push({ type, fn });
  }
  dispatchEvent(ev: Record<string, unknown>): boolean {
    const payload: Record<string, unknown> = { target: this, preventDefault: () => {}, stopPropagation: () => {}, ...ev };
    const evType = String(payload.type ?? "");
    for (const item of [...this.listeners]) {
      if (item.type === evType) item.fn(payload);
    }
    return true;
  }
  click(): void { this.dispatchEvent({ type: "click", button: 0 }); }
  querySelector(sel: string): MiniElement | null { return this.querySelectorAll(sel)[0] ?? null; }
  querySelectorAll(sel: string): MiniElement[] {
    const out: MiniElement[] = [];
    const visit = (node: MiniElement): void => {
      for (const ch of node.children) {
        if (matchesSelectorChain(ch, sel)) out.push(ch);
        visit(ch);
      }
    };
    visit(this);
    return out;
  }
}

function matchesSingleToken(el: MiniElement, token: string): boolean {
  if (token.startsWith("#")) return el.id === token.slice(1);
  if (token.startsWith(".")) return el.classList.contains(token.slice(1));
  if (token.startsWith("[") && token.endsWith("]")) {
    const inner = token.slice(1, -1);
    const eqIdx = inner.indexOf("=");
    const attrName = eqIdx >= 0 ? inner.slice(0, eqIdx).trim() : inner.trim();
    const expected = eqIdx >= 0 ? inner.slice(eqIdx + 1).trim().replace(/^['"]|['"]$/g, "") : null;
    const actual = attrName.startsWith("data-")
      ? el.dataset[kebabToCamelKey(attrName.slice(5))]
      : el.getAttribute(attrName);
    return expected === null ? actual !== undefined && actual !== null : actual === expected;
  }
  return el.tagName === token.toUpperCase();
}

function matchesCompoundSelector(el: MiniElement, compound: string): boolean {
  const parts = compound.match(/(#[A-Za-z0-9_-]+|\.[A-Za-z0-9_-]+|\[[^\]]+\]|[A-Za-z0-9_-]+)/g) ?? [];
  return parts.length > 0 && parts.every((tk) => matchesSingleToken(el, tk));
}

function matchesSelectorChain(el: MiniElement, rawSelector: string): boolean {
  const chain = rawSelector.trim().split(/\s+/);
  if (!matchesCompoundSelector(el, chain[chain.length - 1])) return false;
  let anc = el.parentElement;
  for (let i = chain.length - 2; i >= 0; i -= 1) {
    while (anc && !matchesCompoundSelector(anc, chain[i])) anc = anc.parentElement;
    if (!anc) return false;
    anc = anc.parentElement;
  }
  return true;
}

function buildMockCanvas2d(opsLog: string[]): Record<string, unknown> {
  return {
    fillStyle: "",
    strokeStyle: "",
    font: "",
    lineWidth: 1,
    globalAlpha: 1,
    lineCap: "butt",
    textAlign: "left",
    save: () => opsLog.push("save"),
    restore: () => opsLog.push("restore"),
    translate: () => opsLog.push("translate"),
    rotate: () => opsLog.push("rotate"),
    scale: () => opsLog.push("scale"),
    setLineDash: (arr: number[]) => opsLog.push(`dash:${arr.join(",")}`),
    clearRect: () => opsLog.push("clearRect"),
    fillRect: () => opsLog.push("fillRect"),
    strokeRect: () => opsLog.push("strokeRect"),
    beginPath: () => opsLog.push("beginPath"),
    moveTo: () => opsLog.push("moveTo"),
    lineTo: () => opsLog.push("lineTo"),
    stroke: () => opsLog.push("stroke"),
    fillText: (txt: string) => opsLog.push(`fillText:${txt}`)
  };
}

interface MiniWinBag {
  dispatchKey: (key: string) => void;
}

function installMiniDomGlobals(
  body: MiniElement,
  canvasOps: string[],
  winKeyListeners: Array<(ev: Record<string, unknown>) => void>
): () => void {
  const globalBag = globalThis as Record<string, unknown>;
  const prevDoc = globalBag.document;
  const prevWin = globalBag.window;
  globalBag.document = {
    body,
    documentElement: new MiniElement("html"),
    createElement: (tag: string) => {
      const el = new MiniElement(tag);
      if (tag.toLowerCase() === "canvas") el.mock2dContext = buildMockCanvas2d(canvasOps);
      return el;
    },
    createTextNode: () => new MiniElement("#text"),
    getElementById: (id: string) => body.querySelector(`#${id}`),
    querySelector: (sel: string) => body.querySelector(sel),
    querySelectorAll: (sel: string) => body.querySelectorAll(sel)
  };
  globalBag.window = {
    innerWidth: 1280,
    innerHeight: 800,
    localStorage: { getItem: () => null, setItem: () => {} },
    location: { search: "" },
    print: () => {},
    addEventListener: (evType: string, cb: (ev: Record<string, unknown>) => void) => {
      if (evType === "keydown") winKeyListeners.push(cb);
    },
    removeEventListener: (evType: string, cb: (ev: Record<string, unknown>) => void) => {
      const idx = evType === "keydown" ? winKeyListeners.indexOf(cb) : -1;
      if (idx >= 0) winKeyListeners.splice(idx, 1);
    },
    setTimeout: (cb: () => void) => { cb(); return 1; },
    clearTimeout: () => {},
    getSelection: () => ({ toString: () => "" })
  };
  return () => { globalBag.document = prevDoc; globalBag.window = prevWin; };
}

function withMiniDom<T>(fn: (body: MiniElement, canvasOps: string[], winBag: MiniWinBag) => T): T {
  const body = new MiniElement("body");
  const canvasOps: string[] = [];
  const winKeyListeners: Array<(ev: Record<string, unknown>) => void> = [];
  const restore = installMiniDomGlobals(body, canvasOps, winKeyListeners);
  const winBag: MiniWinBag = {
    dispatchKey: (key: string) => {
      for (const fnItem of [...winKeyListeners]) fnItem({ key, preventDefault: () => {} });
    }
  };
  try {
    return fn(body, canvasOps, winBag);
  } finally {
    restore();
  }
}

function seedTwoCleanPages(): PdfPageModel[] {
  const pages: PdfPageModel[] = [
    {
      pageTitle: "Contract Main Page",
      bodyHtml: "<p>First paragraph of agreement.</p>",
      plainParagraphs: ["First paragraph of agreement.", "Second clause line."],
      tableRows: [],
      strokes: []
    },
    {
      pageTitle: "Schedule Appendix",
      bodyHtml: "<p>Appendix details here.</p>",
      plainParagraphs: ["Appendix details here."],
      tableRows: [],
      strokes: []
    }
  ];
  restorePdfTabSnapshot({ activePageIdx: 0, rotationDeg: 0, pagesJson: JSON.stringify(pages) });
  return pages;
}

function verifyFindCloseI18nAndEbookControls(): void {
  const prevLocale = getLocale();
  try {
    seedTwoCleanPages();
    setLocale("zh-CN");
    withMiniDom((body) => {
      openPdfFindBarAndFocus();
      body.appendChild(renderPdfReaderCanvas(100) as unknown as MiniElement);
      const barBtns = body.querySelectorAll(".writer-find-bar button");
      const closeBtnZh = barBtns[barBtns.length - 1];
      expect(closeBtnZh?.textContent).toBe("关闭");

      setLocale("en-US");
      body.children.length = 0;
      body.appendChild(renderPdfReaderCanvas(100) as unknown as MiniElement);
      const barBtnsEn = body.querySelectorAll(".writer-find-bar button");
      expect(barBtnsEn[barBtnsEn.length - 1]?.textContent).toBe("Close");

      expect(getPdfEbookFontMode()).toBe("sans");
      applyCommandToPdfZoom(100, "Ebook_tab_FontStyle");
      expect(getPdfEbookFontMode()).toBe("serif");
      expect(body.querySelector(".wo-pdf-page-body-wrap")?.dataset.ebookFontMode).toBe("serif");
      applyCommandToPdfZoom(100, "Ebook_tab_FontStyle");
      expect(getPdfEbookFontMode()).toBe("kai");
      expect(body.querySelector(".wo-pdf-page-body-wrap")?.dataset.pageBackground).toBe("#f4f9f1");

      expect(applyCommandToPdfZoom(100, "Ebook_FontSize_Zoom")).toBe(115);
      expect(applyCommandToPdfZoom(115, "Ebook_FontSize_Narrow")).toBe(100);
    });
  } finally {
    setLocale(prevLocale);
  }
}

function verifySlideshowCompressAndSplitVariants(): void {
  seedTwoCleanPages();
  withMiniDom((body, _ops, winBag) => {
    body.appendChild(renderPdfReaderCanvas(100) as unknown as MiniElement);
    applyCommandToPdfZoom(100, "Start_PlaySlide");
    expect(isPdfSlideshowOverlayOpen()).toBe(true);
    const overlay = body.querySelector(`#${PDF_SLIDESHOW_OVERLAY_ID}`);
    expect(overlay).not.toBeNull();
    expect(overlay?.dataset.activeSlidePage).toBe("1");

    body.querySelector('[data-pdf-slide-next="1"]')?.click();
    expect(overlay?.dataset.activeSlidePage).toBe("2");
    expect(capturePdfTabSnapshot().activePageIdx).toBe(1);

    winBag.dispatchKey("Escape");
    expect(isPdfSlideshowOverlayOpen()).toBe(false);
    expect(body.querySelector(`#${PDF_SLIDESHOW_OVERLAY_ID}`)).toBeNull();

    const snapPages = JSON.parse(capturePdfTabSnapshot().pagesJson) as PdfPageModel[];
    const compressedInfo = serializeCompressedPdf14Bytes(snapPages, 0, "");
    expect(compressedInfo.compactBytes.byteLength).toBeLessThan(compressedInfo.originalBytes.byteLength);
    applyCommandToPdfZoom(100, "StartFunc_PDFZZ_Compress");
    expect(getLastTriggeredPdfExportRecord()?.fileName).toBe("compressed-document.pdf");

    applyCommandToPdfZoom(100, "Edit_SplitPage", "", "1");
    expect(getLastTriggeredPdfExportRecord()?.fileName).toBe("split-pages-1.pdf");
    applyCommandToPdfZoom(100, "TabStart_MergeOrSplitPage", "", "2");
    expect(getLastTriggeredPdfExportRecord()?.fileName).toBe("split-pages-2.pdf");
  });
}

function verifyImageHyperlinkMediaReplaceAndImports(): void {
  seedTwoCleanPages();
  const ctxTabsLog: string[][] = [];
  withMiniDom((body) => {
    body.appendChild(renderPdfReaderCanvas(100, undefined, (tabs) => ctxTabsLog.push(tabs)) as unknown as MiniElement);
    applyCommandToPdfZoom(100, "Insert_AddImage", "", "data:image/png;base64,AA==");
    expect(ctxTabsLog[ctxTabsLog.length - 1]).toEqual(["CT_PictureEdit"]);
    expect(body.querySelector('[data-pdf-image-box="1"]')).not.toBeNull();

    applyCommandToPdfZoom(100, "PdfEditImageOpacity");
    applyCommandToPdfZoom(100, "PdfEditPicClip");
    let page0 = (JSON.parse(capturePdfTabSnapshot().pagesJson) as PdfPageModel[])[0];
    const imgStroke = (page0.strokes as PdfRichStrokeRecord[]).find((st) => st.subVariant === "image_box");
    expect(imgStroke?.opacity).toBe(0.75);
    expect(imgStroke?.clipInsetPx).toBe(12);

    applyCommandToPdfZoom(100, "PdfEditDeleteImageMenu");
    expect(body.querySelector('[data-pdf-image-box="1"]')).toBeNull();

    applyCommandToPdfZoom(100, "HyperLink");
    const linkModalTxt = body.querySelector('[data-pdf-link-text="1"]');
    const linkModalUrl = body.querySelector('[data-pdf-link-url="1"]');
    if (linkModalTxt) linkModalTxt.value = "Spec Portal";
    if (linkModalUrl) linkModalUrl.value = "https://spec.example.com";
    body.querySelector('[data-pdf-link-confirm="1"]')?.click();
    const pdfLinkAnchor = body.querySelector('[data-pdf-hyperlink="1"] a');
    expect(pdfLinkAnchor?.getAttribute("href")).toBe("https://spec.example.com");

    applyCommandToPdfZoom(100, "Media_Video_Edit");
    expect(ctxTabsLog[ctxTabsLog.length - 1]).toEqual(["CT_MediaEdit"]);
    applyCommandToPdfZoom(100, "Media_AddPoster", "", "Keynote Cover");
    expect(body.querySelector('[data-pdf-media-card="video"]')?.dataset.pdfMediaPoster).toBe("Keynote Cover");

    applyCommandToPdfZoom(100, "PdfReplacePages_page", "", "Replaced Cover v2");
    page0 = (JSON.parse(capturePdfTabSnapshot().pagesJson) as PdfPageModel[])[0];
    expect(page0.pageTitle).toBe("Replaced Cover v2");
  });
}

function verifySpecialPostilImportFormAndAllExits(): void {
  seedTwoCleanPages();
  const ctxTabsLog: string[][] = [];
  withMiniDom((body) => {
    body.appendChild(renderPdfReaderCanvas(100, undefined, (tabs) => ctxTabsLog.push(tabs)) as unknown as MiniElement);
    applyCommandToPdfZoom(100, "Reviews_ReplaceBorder");
    const canvas = body.querySelector(".pdf-annot-overlay-canvas");
    canvas?.dispatchEvent({ type: "mousedown", button: 0, offsetX: 120, offsetY: 200 });
    applyCommandToPdfZoom(100, "Reviews_InsertBorder", "", "inline");
    applyCommandToPdfZoom(100, "Ct_InstructBox", "", "inline");

    const exportedMd = exportPdfAnnotationsMarkdown();
    const freshPages = seedTwoCleanPages();
    const mdImported = importPdfAnnotationsFromPayload(freshPages, 0, exportedMd);
    expect(mdImported).toBeGreaterThanOrEqual(3);

    const formImported = importPdfFormDataFromPayload(freshPages, 0, '{"Company":"Acme Corp","Signer":"Bob"}');
    expect(formImported).toBe(2);

    const exitCmds = [
      "TMEdit_Exit",
      "MeasureTool_Exit",
      "Media_ExitEdit",
      "PdfExitMerge",
      "TCEdit_Exit",
      "Graffiti_Exit",
      "FormFilling_Exit"
    ];
    for (const exitId of exitCmds) {
      applyCommandToPdfZoom(100, "InsertPath");
      expect(capturePdfTabSnapshot().toolMode).toBe("rect");
      applyCommandToPdfZoom(100, exitId);
      expect(capturePdfTabSnapshot().toolMode).toBe("hand");
      expect(ctxTabsLog[ctxTabsLog.length - 1]).toEqual([]);
    }
  });
}

function verifyMeasureGeometryAndPanel(): void {
  seedTwoCleanPages();
  const metrics = computePdfMeasureMetrics([{ x: 0, y: 0 }, { x: 794, y: 0 }, { x: 794, y: 794 }], 1);
  expect(metrics.distanceMm).toBeGreaterThan(1000);
  expect(metrics.areaMm2).toBeGreaterThan(150000);

  const refStroke = [{ tool: "rect" as const, points: [{ x: 100, y: 100 }, { x: 200, y: 100 }] }];
  const snapEnd = computeSnappedPdfMeasurePoint({ x: 106, y: 104 }, refStroke, {
    endpoint: true, path: false, midpoint: false, intersection: false
  });
  expect(snapEnd).toEqual({ x: 100, y: 100, snappedBy: "endpoint" });
  const snapMid = computeSnappedPdfMeasurePoint({ x: 148, y: 103 }, refStroke, {
    endpoint: false, path: false, midpoint: true, intersection: false
  });
  expect(snapMid).toEqual({ x: 150, y: 100, snappedBy: "midpoint" });

  withMiniDom((body) => {
    body.appendChild(renderPdfReaderCanvas(100) as unknown as MiniElement);
    applyCommandToPdfZoom(100, "Measure_Distance");
    expect(body.querySelector(`#${PDF_MEASURE_PANEL_ID}`)).not.toBeNull();
    applyCommandToPdfZoom(100, "Measure_Scale", "", "2");
    expect(getPdfMeasureState().scalePtToMm).toBe(2);
    applyCommandToPdfZoom(100, "AdsorptionMidpoint");
    expect(getPdfMeasureState().snap.midpoint).toBe(true);
    const tempPage = (JSON.parse(capturePdfTabSnapshot().pagesJson) as PdfPageModel[])[0];
    recordPdfMeasurePointOnPage(tempPage, { x: 50, y: 50 });
    const res = recordPdfMeasurePointOnPage(tempPage, { x: 150, y: 50 });
    expect(res.distanceMm).toBeGreaterThan(100);
    applyCommandToPdfZoom(100, "MeasureTool_Exit");
  });
}

function verifyPathTransformInkAndTableEdit(): void {
  seedTwoCleanPages();
  withMiniDom((body) => {
    body.appendChild(renderPdfReaderCanvas(100) as unknown as MiniElement);
    applyCommandToPdfZoom(100, "FormEdit_AddFormField", "", "TaxID=91310000");
    applyCommandToPdfZoom(100, "FontSizeForFormEdit%", "", "18");
    applyCommandToPdfZoom(100, "FormBoxBorderStyle%");
    applyCommandToPdfZoom(100, "PathRotation");
    applyCommandToPdfZoom(100, "PathFlipHorizontal");
    applyCommandToPdfZoom(100, "PathFlipVertical");

    applyCommandToPdfZoom(100, "InkDrawNiteWriterPen");
    expect(getPdfContextRuntimeSnapshot().inkColorHex).toBe("#facc15");
    applyCommandToPdfZoom(100, "InkDrawWidth", "", "12");
    applyCommandToPdfZoom(100, "InkDrawOpacity", "", "0.4");
    expect(getPdfContextRuntimeSnapshot().inkWidth).toBe(12);
    expect(getPdfContextRuntimeSnapshot().inkOpacity).toBe(0.4);

    applyCommandToPdfZoom(100, "IndentFisrtLine");
    applyCommandToPdfZoom(100, "Text_SuperScript");
    applyCommandToPdfZoom(100, "TableTab_AddTable");
    applyCommandToPdfZoom(100, "TableEditMergeCellMenu");
    applyCommandToPdfZoom(100, "TableEditSplitCellMenu");
    applyCommandToPdfZoom(100, "LineSpaceInTable", "", "2.1");
    applyCommandToPdfZoom(100, "LetterSpaceInTable", "", "2");
    const finalPage = (JSON.parse(capturePdfTabSnapshot().pagesJson) as PdfRichPageModel[])[0];
    expect(finalPage.tableRows.length).toBe(3);
    expect(finalPage.firstLineIndentEm).toBe(2);
    expect(finalPage.bodyHtml).toContain("data-pdf-editable-table");
  });
}

const ALL_STAGE_P12_CONTROL_IDS = [
  "Ebook_tab_FontStyle", "Ebook_FontSize_Zoom", "Ebook_FontSize_Narrow",
  "TabStart_MergeOrSplitPage", "Edit_SplitPage", "Page_SplitPage", "PdfStartMerge",
  "Start_PlaySlide", "StartFunc_PDFZZ_Compress",
  "Insert_AddImage", "PdfEditAddImage", "HyperLink",
  "Media_Audio_Edit", "Media_Video_Edit", "InsertVideo", "InsertAudio", "Media_AddPoster",
  "PdfReplacePages_page", "Reviews_ReplaceBorder", "Reviews_InsertBorder", "Ct_InstructBox",
  "Postil_Import", "FormData_Import",
  "TMEdit_Exit", "MeasureTool_Exit", "Media_ExitEdit", "PdfExitMerge", "TCEdit_Exit", "Graffiti_Exit", "FormFilling_Exit",
  "FormEdit_AddFormField", "FontForEdit%", "FontSizeForEdit%", "TextBoxAlphaSetting", "TextBoxBorderStyle%", "TextBoxBorderSize%",
  "FontForMarkText%", "FontSizeForMarkText%", "TMBoxAlphaSetting", "TMBoxBorderStyle%", "TMBoxBorderSize%", "TMArrowEndStyle%",
  "FontForFormEdit%", "FontSizeForFormEdit%", "FormBoxBorderStyle%", "FormBoxBorderSize%",
  "PdfEditDeleteImageMenu", "PdfEditImageOpacity", "PdfEditPicClip",
  "PathAlphaSetting", "PathLineStyle", "PathLineWidth", "PathSize", "PathRotation", "PathFlipHorizontal", "PathFlipVertical",
  "Measure_Distance", "Measure_Perimeter", "Measure_Area", "Measure_Scale", "Measure_ResultPanel",
  "AdsorptionEndpoint", "AdsorptionPath", "AdsorptionMidpoint", "AdsorptionIntersection",
  "InkDrawNiteWriterPen", "InkDrawWidth", "InkDrawOpacity", "InkDrawMoreColor", "InkDrawSnapColor", "FormFilling_Date_Ch",
  "FormatPainter", "Text_SuperScript", "ClearFormat", "AutoTextEditKeyPress", "IndentFisrtLine",
  "TableTab_AddTable", "TableEditMergeCellMenu", "TableEditSplitCellMenu", "Table_EditClearFormat", "LineSpaceInTable", "LetterSpaceInTable"
];

function verifyZeroFallbackToastInBothLocales(): void {
  const prevLocale = getLocale();
  try {
    for (const loc of ["zh-CN", "en-US"] as const) {
      setLocale(loc);
      seedTwoCleanPages();
      withMiniDom((body) => {
        body.appendChild(renderPdfReaderCanvas(100) as unknown as MiniElement);
        for (const cmdId of ALL_STAGE_P12_CONTROL_IDS) {
          applyCommandToPdfZoom(100, cmdId, cmdId);
          const toastText = body.querySelector("#wo-command-toast")?.textContent ?? "";
          expect(toastText).not.toContain("PDF 引擎已响应命令");
          expect(toastText).not.toContain("PDF engine executed command");
          if (loc === "en-US" && toastText) {
            expect(/[\u4e00-\u9fff]/.test(toastText)).toBe(false);
          }
        }
      });
    }
  } finally {
    setLocale(prevLocale);
  }
}

describe("Stage P12 PDF All Contextual Tabs Zero-Fallback & i18n Key Parity", () => {
  it("[P12-1] fixes shell.common.close i18n key on Find bar and cycles Ebook font styles & zoom", () => {
    verifyFindCloseI18nAndEbookControls();
  });

  it("[P12-2] runs full-screen PDF slideshow overlay with Escape exit, compact %PDF-1.4 compression, and split commands", () => {
    verifySlideshowCompressAndSplitVariants();
  });

  it("[P12-3] inserts images, hyperlinks, audio/video media posters, and replaces active PDF page", () => {
    verifyImageHyperlinkMediaReplaceAndImports();
  });

  it("[P12-4] places replace/insert/callout annotations, imports Markdown/JSON annotations & form data, and exits all context modes", () => {
    verifySpecialPostilImportFormAndAllExits();
  });

  it("[P12-5] computes geometry distance/perimeter/area with adsorption snaps, transforms shapes/images, and edits ink & tables", () => {
    verifyMeasureGeometryAndPanel();
    verifyPathTransformInkAndTableEdit();
  });

  it("[P12-6] guarantees zero pdf.toast.commandExecuted fallback and zero Chinese leaks in en-US across all P12 controls", () => {
    verifyZeroFallbackToastInBothLocales();
  });
});
