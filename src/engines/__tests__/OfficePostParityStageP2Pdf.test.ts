import { describe, expect, it } from "vitest";
import { getLocale, setLocale } from "../../i18n";
import {
  getLastTriggeredPdfExportRecord,
  parsePageRangeSpec,
  renderPdfPageToImageDataUrl,
  type PdfPageModel
} from "../PdfAdvancedToolsEngine";
import {
  addPdfFreeTextAnnotation,
  appendMergedPdfPages,
  applyCommandToPdfZoom,
  capturePdfTabSnapshot,
  exportAnnotatedPdfBytes,
  exportPdfAnnotationsMarkdown,
  extractPdfPageSubsetToBytes,
  getPdfPageStatusSnapshot,
  getPdfWatermarkText,
  isPdfAnnotationsHidden,
  renderPdfReaderCanvas,
  restorePdfTabSnapshot,
  setPdfAnnotationsHidden,
  setPdfConvertFormatHandler,
  setPdfWatermarkText
} from "../PdfReaderCanvas";
import { extractRealPdfPagesFromBinary } from "../WoContentRecognizeAndPdfStream";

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
  tabIndex = 0;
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
  toDataURL(mime = "image/png"): string {
    return this.mock2dContext ? `data:${mime};base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==` : "";
  }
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

function buildMockCanvas2dRecorder(opsLog: string[]): Record<string, unknown> {
  return {
    fillStyle: "",
    strokeStyle: "",
    font: "",
    lineWidth: 1,
    lineCap: "butt",
    textAlign: "left",
    save: () => opsLog.push("save"),
    restore: () => opsLog.push("restore"),
    translate: () => opsLog.push("translate"),
    rotate: () => opsLog.push("rotate"),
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

function installMiniDomGlobals(body: MiniElement, canvasOps: string[], enableCanvas2d: boolean): () => void {
  const globalBag = globalThis as Record<string, unknown>;
  const prevDoc = globalBag.document;
  const prevWin = globalBag.window;
  globalBag.document = {
    body,
    documentElement: new MiniElement("html"),
    createElement: (tag: string) => {
      const el = new MiniElement(tag);
      if (enableCanvas2d && tag.toLowerCase() === "canvas") el.mock2dContext = buildMockCanvas2dRecorder(canvasOps);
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
    addEventListener: () => {},
    removeEventListener: () => {},
    setTimeout: (cb: () => void) => { cb(); return 1; },
    clearTimeout: () => {},
    getSelection: () => ({ toString: () => "" })
  };
  return () => {
    globalBag.document = prevDoc;
    globalBag.window = prevWin;
  };
}

function withMiniDom<T>(
  fn: (body: MiniElement, canvasOps: string[]) => T,
  enableCanvas2d = false
): T {
  const body = new MiniElement("body");
  const canvasOps: string[] = [];
  const restoreGlobals = installMiniDomGlobals(body, canvasOps, enableCanvas2d);
  let isAsyncResult = false;
  try {
    const result = fn(body, canvasOps);
    if (result instanceof Promise) {
      isAsyncResult = true;
      return result.finally(restoreGlobals) as T;
    }
    return result;
  } finally {
    if (!isAsyncResult) restoreGlobals();
  }
}

function assertValidPdf14XrefBytes(pdfBytes: Uint8Array, expectedPageCount: number): string {
  const pdfText = new TextDecoder("utf-8").decode(pdfBytes);
  expect(pdfText.startsWith("%PDF-1.4\n")).toBe(true);
  expect(pdfText).toContain(`/Count ${expectedPageCount}`);
  const xrefMatch = pdfText.match(
    /xref\n0 (\d+)\n0000000000 65535 f \n([\s\S]+?)trailer << \/Size \1 \/Root 1 0 R >>\nstartxref\n(\d+)\n%%EOF\n$/
  );
  expect(xrefMatch).not.toBeNull();
  const xrefBytePos = Number(xrefMatch?.[3] ?? -1);
  expect(new TextDecoder("utf-8").decode(pdfBytes.slice(xrefBytePos, xrefBytePos + 5))).toBe("xref\n");
  const entries = (xrefMatch?.[2] ?? "").replace(/\n$/, "").split("\n");
  entries.forEach((entryLine, idx) => {
    const lineMatch = entryLine.match(/^(\d{10}) 00000 n $/);
    expect(lineMatch).not.toBeNull();
    const offset = Number(lineMatch?.[1] ?? -1);
    const expectedPrefix = `${idx + 1} 0 obj`;
    expect(new TextDecoder("utf-8").decode(pdfBytes.slice(offset, offset + expectedPrefix.length))).toBe(expectedPrefix);
  });
  return pdfText;
}

function seedThreeTestPages(): PdfPageModel[] {
  const pages: PdfPageModel[] = [
    {
      pageTitle: "AlphaCoverTitle",
      bodyHtml: "<p>AlphaParagraphOne</p>",
      plainParagraphs: ["AlphaParagraphOne"],
      tableRows: [["ColKey", "ColVal"], ["Revenue", "9800"]],
      strokes: [{ tool: "highlight", points: [{ x: 60, y: 120 }, { x: 240, y: 120 }] }]
    },
    {
      pageTitle: "BetaMiddleTitle",
      bodyHtml: "<p>BetaSecretParagraph</p>",
      plainParagraphs: ["BetaSecretParagraph"],
      tableRows: [],
      strokes: []
    },
    {
      pageTitle: "GammaAppendixTitle",
      bodyHtml: "<p>GammaClosingParagraph</p>",
      plainParagraphs: ["GammaClosingParagraph"],
      tableRows: [],
      strokes: [{ tool: "stamp", points: [{ x: 180, y: 260 }], labelText: "VERIFIED_P3" }]
    }
  ];
  restorePdfTabSnapshot({ activePageIdx: 0, rotationDeg: 0, pagesJson: JSON.stringify(pages) });
  return pages;
}

function verifyPdfToImageSvgFallbackAndCanvas2dExport(): void {
  const pages = seedThreeTestPages();
  addPdfFreeTextAnnotation(0, 0.2, 0.35, "OverlayImageNote");
  const snapPages = JSON.parse(capturePdfTabSnapshot().pagesJson) as PdfPageModel[];
  const svgDataUrl = renderPdfPageToImageDataUrl(snapPages[0], 90, "DRAFT_WM");
  expect(svgDataUrl.startsWith("data:image/svg+xml;utf8,")).toBe(true);
  expect(svgDataUrl).toContain("AlphaCoverTitle");
  expect(svgDataUrl).toContain("AlphaParagraphOne");
  expect(svgDataUrl).toContain("Revenue");
  expect(svgDataUrl).toContain("OverlayImageNote");
  expect(svgDataUrl).toContain("DRAFT_WM");
  expect(svgDataUrl).toContain('width="1123" height="794"');

  let extractedWordCalls = 0;
  const convertedTargets: string[] = [];
  setPdfConvertFormatHandler((target) => convertedTargets.push(target));
  withMiniDom((body, canvasOps) => {
    body.appendChild(
      renderPdfReaderCanvas(100, undefined, undefined, () => { extractedWordCalls += 1; }) as unknown as MiniElement
    );
    const pngDataUrl = renderPdfPageToImageDataUrl(pages[0], 0);
    expect(pngDataUrl.startsWith("data:image/png;base64,")).toBe(true);
    expect(canvasOps).toContain("fillText:AlphaCoverTitle");
    applyCommandToPdfZoom(100, "Convert_PDFToPhoto");
    expect(getLastTriggeredPdfExportRecord()?.fileName).toBe("pdf-page-1.png");
    applyCommandToPdfZoom(100, "Convert_PDFToWord");
    applyCommandToPdfZoom(100, "Convert_PDFToExcel");
    applyCommandToPdfZoom(100, "Convert_PDFToPPT");
  }, true);
  setPdfConvertFormatHandler(undefined);
  expect(extractedWordCalls).toBe(1);
  expect(convertedTargets).toEqual(["excel", "ppt"]);
}

async function verifyPageRangeSpecAndSubsetPdf14(): Promise<Uint8Array> {
  expect(parsePageRangeSpec("1", 5)).toEqual([1]);
  expect(parsePageRangeSpec("1-2", 5)).toEqual([1, 2]);
  expect(parsePageRangeSpec("1,3", 5)).toEqual([1, 3]);
  expect(parsePageRangeSpec("2-4, 1, 99", 5)).toEqual([2, 3, 4, 1]);
  expect(parsePageRangeSpec("invalid", 5)).toEqual([]);

  seedThreeTestPages();
  const subsetBytes = extractPdfPageSubsetToBytes([1, 3]);
  assertValidPdf14XrefBytes(subsetBytes, 2);
  const reExtracted = await extractRealPdfPagesFromBinary(subsetBytes, "subset.pdf");
  const joinedExtracted = reExtracted.map((pg) => pg.paragraphs.join(" ")).join("\n");
  expect(joinedExtracted).toContain("AlphaCoverTitle");
  expect(joinedExtracted).toContain("GammaAppendixTitle");
  expect(joinedExtracted).not.toContain("BetaSecretParagraph");
  return subsetBytes;
}

async function verifyPageExtractModalAndMergeFlow(subsetBytes: Uint8Array): Promise<void> {
  let beforeMutateHits = 0;
  await withMiniDom(async (body) => {
    body.appendChild(
      renderPdfReaderCanvas(100, undefined, undefined, undefined, undefined, () => { beforeMutateHits += 1; }) as unknown as MiniElement
    );
    applyCommandToPdfZoom(100, "PageExtract_ConvertTab");
    const rangeInput = body.querySelector('[data-pdf-range-input="1"]');
    expect(rangeInput).not.toBeNull();
    if (rangeInput) rangeInput.value = "1,3";
    body.querySelector('[data-pdf-range-confirm="1"]')?.click();
    expect(getLastTriggeredPdfExportRecord()?.fileName).toBe("extracted-pages-1-3.pdf");

    applyCommandToPdfZoom(100, "PageMerge");
    const mergeInput = body.querySelector('[data-wo-pdf-merge-input="1"]');
    expect(mergeInput).not.toBeNull();
    const externalBlob = {
      name: "incoming.pdf",
      arrayBuffer: async () => subsetBytes.buffer.slice(subsetBytes.byteOffset, subsetBytes.byteOffset + subsetBytes.byteLength)
    };
    if (mergeInput) {
      mergeInput.files = [externalBlob];
      mergeInput.dispatchEvent({ type: "change" });
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  });
  expect(getPdfPageStatusSnapshot().totalPages).toBe(5);
  const afterDirectMerge = appendMergedPdfPages([
    { pageTitle: "ManualMergedPage", bodyHtml: "", plainParagraphs: ["MergedBody"], tableRows: [], strokes: [] }
  ]);
  expect(afterDirectMerge).toBe(6);
  expect(beforeMutateHits).toBeGreaterThanOrEqual(2);
}

function verifyAnnotationsHideToggleAndClearAll(): void {
  let undoSnapshotHits = 0;
  withMiniDom((body, canvasOps) => {
    setPdfAnnotationsHidden(true);
    expect(isPdfAnnotationsHidden()).toBe(true);
    canvasOps.length = 0;
    body.appendChild(
      renderPdfReaderCanvas(100, undefined, undefined, undefined, undefined, () => { undoSnapshotHits += 1; }) as unknown as MiniElement
    );
    expect(canvasOps.some((op) => op.startsWith("fillText:") || op === "stroke")).toBe(false);

    canvasOps.length = 0;
    applyCommandToPdfZoom(100, "Postil_HideAll");
    expect(isPdfAnnotationsHidden()).toBe(false);
    expect(canvasOps).toContain("fillText:ApprovedByReviewer");

    applyCommandToPdfZoom(100, "Postil_ClearAll");
    expect(exportPdfAnnotationsMarkdown()).toContain("Total Annotations: 0");
  }, true);
  expect(undoSnapshotHits).toBeGreaterThanOrEqual(1);
}

function verifyAnnotationsMarkdownBilingualHideAndClear(): void {
  const prevLocale = getLocale();
  try {
    seedThreeTestPages();
    addPdfFreeTextAnnotation(0, 0.3, 0.4, "ApprovedByReviewer");
    setLocale("zh-CN");
    const zhReport = exportPdfAnnotationsMarkdown();
    expect(zhReport).toContain("# PDF 批注汇总报告");
    expect(zhReport).toContain("ApprovedByReviewer");
    expect(zhReport).toContain("VERIFIED_P3");

    setLocale("en-US");
    const enReport = exportPdfAnnotationsMarkdown();
    expect(enReport).toContain("# PDF Annotations Summary");
    expect(enReport).toContain("Highlight");
    expect(enReport).toContain("Free Text");
    expect(enReport).toContain("ApprovedByReviewer");
    expect(/[\u4e00-\u9fff]/.test(enReport)).toBe(false);

    applyCommandToPdfZoom(100, "Postil_Export");
    expect(getLastTriggeredPdfExportRecord()?.fileName).toBe("pdf-annotations.md");
    verifyAnnotationsHideToggleAndClearAll();
  } finally {
    setLocale(prevLocale);
  }
}

async function verifyFreeTextFillToolAndPdf14Stream(): Promise<void> {
  seedThreeTestPages();
  const created = addPdfFreeTextAnnotation(0, 0.25, 0.3, "Signer: Jane Doe #2026", "#1d4ed8", 14);
  expect(created?.tool).toBe("freetext");
  expect(created?.freeText).toBe("Signer: Jane Doe #2026");

  withMiniDom((body, canvasOps) => {
    body.appendChild(renderPdfReaderCanvas(100) as unknown as MiniElement);
    expect(canvasOps).toContain("fillText:Signer: Jane Doe #2026");

    applyCommandToPdfZoom(100, "FillSign_FormFilling");
    expect(capturePdfTabSnapshot().toolMode).toBe("freetext");
    const modalInput = body.querySelector('[data-pdf-freetext-input="1"]');
    expect(modalInput).not.toBeNull();
    if (modalInput) modalInput.value = "ModalFilledField";
    body.querySelector('[data-pdf-freetext-confirm="1"]')?.click();
  }, true);

  applyCommandToPdfZoom(100, "Edit_AddText", "", "PayloadInlineText");
  const exportedBytes = exportAnnotatedPdfBytes();
  const pdfRawText = assertValidPdf14XrefBytes(exportedBytes, 3);
  expect(pdfRawText).toContain("BT /F1 14 Tf");
  expect(pdfRawText).toContain("(Signer: Jane Doe #2026) Tj ET");
  expect(pdfRawText).toContain("(ModalFilledField) Tj ET");
  expect(pdfRawText).toContain("(PayloadInlineText) Tj ET");

  const extractedBack = await extractRealPdfPagesFromBinary(exportedBytes, "freetext.pdf");
  const page1Combined = extractedBack[0]?.paragraphs.join(" ") ?? "";
  expect(page1Combined).toContain("Signer: Jane Doe #2026");
}

function verifyPdfWatermarkOverlaySnapshotAndPdf14Stream(): void {
  seedThreeTestPages();
  expect(getPdfWatermarkText()).toBe("");
  setPdfWatermarkText("STRICTLY CONFIDENTIAL");
  expect(getPdfWatermarkText()).toBe("STRICTLY CONFIDENTIAL");

  const snapWithWm = capturePdfTabSnapshot();
  expect(snapWithWm.watermarkText).toBe("STRICTLY CONFIDENTIAL");
  restorePdfTabSnapshot();
  expect(getPdfWatermarkText()).toBe("");
  restorePdfTabSnapshot(snapWithWm);
  expect(getPdfWatermarkText()).toBe("STRICTLY CONFIDENTIAL");

  withMiniDom((body) => {
    body.appendChild(renderPdfReaderCanvas(100) as unknown as MiniElement);
    const wmDom = body.querySelector(".wo-pdf-watermark-layer");
    expect(wmDom).not.toBeNull();
    expect(wmDom?.textContent).toBe("STRICTLY CONFIDENTIAL");

    applyCommandToPdfZoom(100, "Protect_Watermark");
    const wmInput = body.querySelector('[data-pdf-watermark-input="1"]');
    expect(wmInput).not.toBeNull();
    if (wmInput) wmInput.value = "INTERNAL AUDIT";
    body.querySelector('[data-pdf-watermark-confirm="1"]')?.click();
    expect(getPdfWatermarkText()).toBe("INTERNAL AUDIT");
  });

  const wmPdfBytes = exportAnnotatedPdfBytes();
  const wmPdfText = assertValidPdf14XrefBytes(wmPdfBytes, 3);
  expect(wmPdfText).toContain("0.8192 0.5736 -0.5736 0.8192");
  expect(wmPdfText).toContain("(INTERNAL AUDIT) Tj ET Q");

  applyCommandToPdfZoom(100, "RemoveWatermark");
  expect(getPdfWatermarkText()).toBe("");
  const cleanPdfText = assertValidPdf14XrefBytes(exportAnnotatedPdfBytes(), 3);
  expect(cleanPdfText).not.toContain("INTERNAL AUDIT");
}

describe("Stage P2 PDF Convert, Extract/Split/Merge, Annotations Summary/Hide, FreeText & Watermark", () => {
  it("[P2-1] exports PDF page to SVG/PNG DataURL and dispatches PDF-to-Office convert callbacks", () => {
    verifyPdfToImageSvgFallbackAndCanvas2dExport();
  });

  it("[P2-2] parses page ranges, exports valid %PDF-1.4 page subsets with exact xref, and merges PDF files", async () => {
    const subsetBytes = await verifyPageRangeSpecAndSubsetPdf14();
    await verifyPageExtractModalAndMergeFlow(subsetBytes);
  });

  it("[P2-3] exports zero-Chinese-leak en-US & zh-CN annotations Markdown, toggles hide-all, and clears with Undo", () => {
    verifyAnnotationsMarkdownBilingualHideAndClear();
  });

  it("[P2-4] places free-text form annotations on Canvas and writes vector text operators into %PDF-1.4 stream", async () => {
    await verifyFreeTextFillToolAndPdf14Stream();
  });

  it("[P2-5] applies and removes diagonal PDF watermarks across DOM cards, tab snapshots, and %PDF-1.4 streams", () => {
    verifyPdfWatermarkOverlaySnapshotAndPdf14Stream();
  });
});
