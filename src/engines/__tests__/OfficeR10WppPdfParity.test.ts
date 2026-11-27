import { describe, expect, it } from "vitest";
import { renderRibbon } from "../../components/Ribbon";
import type { ComponentRibbonShell, UiRibbonControl } from "../../types/woBundle";
import {
  applyCommandToPdfZoom,
  capturePdfTabSnapshot,
  exportAnnotatedPdfBytes,
  getLastRenderedPdfZoom,
  getPdfPageStatusSnapshot,
  renderPdfReaderCanvas,
  restorePdfTabSnapshot,
  syncPdfInlineRibbonControls
} from "../PdfReaderCanvas";
import { exportWppSlidesToPptxBytes, importPptxBytesToWppSlides } from "../PptxCodec";
import {
  applyCommandToWppSlides,
  createInitialWppSlides,
  getSelectedWppLayerIds,
  getWppSlideMasterConfig,
  renderWppPresentationCanvas,
  restoreWppTabUiState,
  selectWppStageLayers,
  setWppSlideMasterConfig
} from "../WppPresentationCanvas";
import { encodeZipStoreArchive } from "../ZipArchiveCodec";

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
  title = "";
  placeholder = "";
  textContent = "";
  innerHTML = "";
  disabled = false;
  draggable = false;
  tabIndex = 0;
  contentEditable = "inherit";
  parentElement: MiniElement | null = null;
  readonly children: MiniElement[] = [];
  readonly dataset: Record<string, string> = {};
  readonly style: Record<string, string> = { cssText: "" };
  readonly classList = new MiniClassList();
  private readonly attrs = new Map<string, string>();
  private readonly listeners: ListenerEntry[] = [];

  constructor(tag: string) { this.tagName = tag.toUpperCase(); }
  get className(): string { return this.classList.toClassString(); }
  set className(val: string) { this.classList.syncFromString(val); }
  get isContentEditable(): boolean { return this.contentEditable === "true"; }
  get isConnected(): boolean { return true; }
  setAttribute(name: string, val: string): void { this.attrs.set(name, val); }
  getAttribute(name: string): string | null { return this.attrs.get(name) ?? null; }
  getContext(): null { return null; }
  focus(): void {}
  setSelectionRange(): void {}
  getBoundingClientRect(): { left: number; top: number; right: number; bottom: number; width: number; height: number } {
    return { left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 };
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
  closest(sel: string): MiniElement | null {
    let cur: MiniElement | null = this;
    while (cur) {
      if (matchesCompoundSelector(cur, sel)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }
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

function withMiniDom<T>(fn: (body: MiniElement) => T): T {
  const g = globalThis as Record<string, unknown>;
  const prevDoc = g.document;
  const prevWin = g.window;
  const body = new MiniElement("body");
  g.document = {
    body,
    documentElement: new MiniElement("html"),
    createElement: (tag: string) => new MiniElement(tag),
    createTextNode: () => new MiniElement("#text"),
    getElementById: (id: string) => body.querySelector(`#${id}`),
    querySelector: (sel: string) => body.querySelector(sel),
    querySelectorAll: (sel: string) => body.querySelectorAll(sel)
  };
  g.window = {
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
  try {
    return fn(body);
  } finally {
    g.document = prevDoc;
    g.window = prevWin;
  }
}

function makeTestControl(id: string, label = id): UiRibbonControl {
  return {
    id,
    xmlTag: "button",
    nativeCmd: id,
    idMso: "",
    controlType: "0",
    label,
    rawText: label,
    iconName: "",
    iconUrl: "",
    rbHotKey: "",
    shortcutHint: "",
    fontSizeList: [],
    targetModule: "",
    subItems: []
  };
}

function makeTestPdfShell(controls: UiRibbonControl[]): ComponentRibbonShell {
  return {
    component: "pdf",
    sourceUi: "pdf.kuip",
    quickAccessToolbar: [],
    navigationPaneItems: [],
    shortcuts: [],
    ribbonTabs: [{
      id: "CT_Start",
      xmlTag: "tab",
      title: "开始",
      rawText: "开始",
      rbHotKey: "",
      delayloadPath: "",
      isContextual: false,
      contextColor: "",
      groups: [{ id: "RB_PdfView", xmlTag: "group", title: "视图", rawTitle: "视图", iconUrl: "", controls }]
    }]
  };
}

function buildMinimalExternalPptx(slideXmlBodies: readonly string[]): Uint8Array {
  const enc = new TextEncoder();
  const sldIds = slideXmlBodies.map((_, idx) => `<p:sldId id="${256 + idx}" r:id="rId${idx + 1}"/>`).join("");
  const rels = slideXmlBodies.map((_, idx) => `<Relationship Id="rId${idx + 1}" Type="slide" Target="slides/slide${idx + 1}.xml"/>`).join("");
  const entries = [
    { fileName: "ppt/presentation.xml", content: enc.encode(`<p:presentation><p:sldIdLst>${sldIds}</p:sldIdLst></p:presentation>`) },
    { fileName: "ppt/_rels/presentation.xml.rels", content: enc.encode(`<Relationships>${rels}</Relationships>`) },
    ...slideXmlBodies.map((xml, idx) => ({ fileName: `ppt/slides/slide${idx + 1}.xml`, content: enc.encode(xml) }))
  ];
  return encodeZipStoreArchive(entries);
}

function verifySlideMasterNonInterceptAndCloseCommands(): void {
  restoreWppTabUiState();
  setWppSlideMasterConfig({ aspectRatio: "16:9" });
  const slides = createInitialWppSlides();
  const contextEvents: Array<{ tabs: string[]; raise: boolean }> = [];
  withMiniDom((body) => {
    const vp = renderWppPresentationCanvas(slides, 0, () => {}, (tabs, raise) => {
      contextEvents.push({ tabs, raise });
    }) as unknown as MiniElement;
    body.appendChild(vp);
    applyCommandToWppSlides(slides, 0, "SlideMasterInViewTab");
    expect(contextEvents[contextEvents.length - 1]).toEqual({ tabs: ["CT_SlideMaster"], raise: true });

    const countBeforeMasterEdits = contextEvents.length;
    applyCommandToWppSlides(slides, 0, "SlideMaster_BackDrop");
    expect(getWppSlideMasterConfig().themeBgColor).toBe("#f0f4ff");
    applyCommandToWppSlides(slides, 0, "FontColorInSlideMasterTab", "#1d4ed8");
    expect(getWppSlideMasterConfig().textColor).toBe("#1d4ed8");
    expect(contextEvents.length).toBe(countBeforeMasterEdits);

    applyCommandToWppSlides(slides, 0, "HandoutMasterClose");
    expect(contextEvents[contextEvents.length - 1]).toEqual({ tabs: [], raise: false });
    applyCommandToWppSlides(slides, 0, "FontColorInSlideMasterTab", "#16a34a");
    expect(getWppSlideMasterConfig().textColor).toBe("#1d4ed8");

    applyCommandToWppSlides(slides, 0, "NotesMaster");
    expect(contextEvents[contextEvents.length - 1]).toEqual({ tabs: ["CT_SlideMaster"], raise: true });
    applyCommandToWppSlides(slides, 0, "NotesMasterClose");
    expect(contextEvents[contextEvents.length - 1]).toEqual({ tabs: [], raise: false });
  });
}

function verifyArrangeSelectAllGridEqualSizeAndMultiTransform(): void {
  restoreWppTabUiState();
  setWppSlideMasterConfig({ aspectRatio: "16:9", showGridlines: false });
  const slides = createInitialWppSlides();
  slides[0].stageLayers = [
    { layerId: "ly-1", layerKind: "shape", leftPx: 20, topPx: 30, widthPx: 140, heightPx: 90, rotationDeg: 0, flipX: false, flipY: false },
    { layerId: "ly-2", layerKind: "shape", leftPx: 200, topPx: 80, widthPx: 80, heightPx: 50, rotationDeg: 90, flipX: false, flipY: true },
    { layerId: "ly-3", layerKind: "textbox", leftPx: 360, topPx: 120, widthPx: 110, heightPx: 60, rotationDeg: 180, flipX: true, flipY: false }
  ];
  applyCommandToWppSlides(slides, 0, "SelectAllInHomeTab");
  expect(getSelectedWppLayerIds()).toEqual(["ly-1", "ly-2", "ly-3"]);

  applyCommandToWppSlides(slides, 0, "RbShowHideGrid");
  expect(getWppSlideMasterConfig().showGridlines).toBe(true);

  applyCommandToWppSlides(slides, 0, "EqualHeight");
  expect(slides[0].stageLayers.map((ly) => ly.heightPx)).toEqual([90, 90, 90]);
  expect(slides[0].stageLayers.map((ly) => ly.widthPx)).toEqual([140, 80, 110]);

  selectWppStageLayers(["ly-1", "ly-2"]);
  applyCommandToWppSlides(slides, 0, "EqualWidth");
  expect(slides[0].stageLayers[0].widthPx).toBe(80);

  slides[0].stageLayers[1].widthPx = 160;
  slides[0].stageLayers[1].heightPx = 120;
  selectWppStageLayers(["ly-3", "ly-2"]);
  applyCommandToWppSlides(slides, 0, "RbEqualSize");
  expect(slides[0].stageLayers[2].widthPx).toBe(160);
  expect(slides[0].stageLayers[2].heightPx).toBe(120);

  applyCommandToWppSlides(slides, 0, "SelectAll");
  applyCommandToWppSlides(slides, 0, "ObjectsRotateRight90");
  expect(slides[0].stageLayers.map((ly) => ly.rotationDeg)).toEqual([90, 180, 270]);
  applyCommandToWppSlides(slides, 0, "RotateLeft");
  expect(slides[0].stageLayers.map((ly) => ly.rotationDeg)).toEqual([0, 90, 180]);
  applyCommandToWppSlides(slides, 0, "FlipHorizontal");
  expect(slides[0].stageLayers.map((ly) => ly.flipX)).toEqual([true, true, false]);
  applyCommandToWppSlides(slides, 0, "FlipVertical");
  expect(slides[0].stageLayers.map((ly) => ly.flipY)).toEqual([true, false, true]);
}

async function verifyExternalTwoShapePptxBulletsAndRoundtrip(): Promise<void> {
  const twoShapeBodyMulti = `<p:sld><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="Title 1"/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Q4 Roadmap</a:t></a:r></a:p></p:txBody></p:sp><p:sp><p:nvSpPr><p:cNvPr id="3" name="Content Placeholder 2"/><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Point Alpha</a:t></a:r></a:p><a:p><a:r><a:t>Point Beta</a:t></a:r></a:p><a:p><a:r><a:t>Point Gamma</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`;
  const twoShapeCoverMultiSub = `<p:sld><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="Title 1"/><p:nvPr><p:ph type="ctrTitle"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Annual Summit</a:t></a:r></a:p></p:txBody></p:sp><p:sp><p:nvSpPr><p:cNvPr id="3" name="Subtitle 2"/><p:nvPr><p:ph type="subTitle"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Line One</a:t></a:r></a:p><a:p><a:r><a:t>Line Two</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`;
  const imported = await importPptxBytesToWppSlides(buildMinimalExternalPptx([twoShapeBodyMulti, twoShapeCoverMultiSub]));
  expect(imported[0].headline).toBe("Q4 Roadmap");
  expect(imported[0].subtitle).toBe("");
  expect(imported[0].bullets).toEqual(["Point Alpha", "Point Beta", "Point Gamma"]);
  expect(imported[0].layoutType).toBe("titleAndContent");

  expect(imported[1].layoutType).toBe("title");
  expect(imported[1].subtitle).toBe("Line One\nLine Two");
  expect(imported[1].bullets).toEqual([]);

  const reExported = exportWppSlidesToPptxBytes(imported);
  const roundtripped = await importPptxBytesToWppSlides(reExported);
  expect(roundtripped[0].subtitle).toBe("");
  expect(roundtripped[0].bullets).toEqual(["Point Alpha", "Point Beta", "Point Gamma"]);
}

function verifyPdfToolExitAndZoomBounds(): void {
  restorePdfTabSnapshot();
  expect(applyCommandToPdfZoom(390, "Start_ZoomIn")).toBe(400);
  expect(applyCommandToPdfZoom(30, "Start_ZoomOut")).toBe(25);
  expect(applyCommandToPdfZoom(380, "Enlarge")).toBe(395);
  expect(applyCommandToPdfZoom(35, "Narrow")).toBe(25);

  const ctxHistory: string[][] = [];
  withMiniDom((body) => {
    body.appendChild(renderPdfReaderCanvas(100, undefined, (tabs) => ctxHistory.push(tabs)) as unknown as MiniElement);
    applyCommandToPdfZoom(100, "InsertPath");
    expect(capturePdfTabSnapshot().toolMode).toBe("rect");
    expect(ctxHistory[ctxHistory.length - 1]).toEqual(["CT_ShapeStyle"]);
    applyCommandToPdfZoom(100, "SelectionTool");
    expect(capturePdfTabSnapshot().toolMode).toBe("hand");
    expect(ctxHistory[ctxHistory.length - 1]).toEqual([]);

    applyCommandToPdfZoom(100, "Path_Rectangle");
    expect(capturePdfTabSnapshot().toolMode).toBe("rect");
    applyCommandToPdfZoom(100, "Graffiti_Exit");
    expect(capturePdfTabSnapshot().toolMode).toBe("hand");
    applyCommandToPdfZoom(100, "Reviews_Comment");
    expect(capturePdfTabSnapshot().toolMode).toBe("note");
    applyCommandToPdfZoom(100, "TCEdit_Exit");
    expect(capturePdfTabSnapshot().toolMode).toBe("hand");
    expect(ctxHistory[ctxHistory.length - 1]).toEqual([]);
  });
}

function verifyPdfDoubleStepKeyAndInlineRibbonSync(): void {
  restorePdfTabSnapshot();
  applyCommandToPdfZoom(100, "ImportBlankPages");
  applyCommandToPdfZoom(100, "ImportBlankPages");
  applyCommandToPdfZoom(100, "Start_PageIndexChanged", "", "1");
  applyCommandToPdfZoom(100, "Start_DoublePageContinuous");

  withMiniDom((body) => {
    const shell = makeTestPdfShell([
      makeTestControl("Start_Zoom%", "页面缩放"),
      makeTestControl("Start_PageIndexChanged", "页码")
    ]);
    const ribbonEl = renderRibbon(shell, "CT_Start", {
      onSelectRibbonTab: () => {},
      onExecuteCommand: () => {},
      onExecuteFileAction: () => {}
    }, [], "pdf") as unknown as MiniElement;
    body.appendChild(ribbonEl);
    body.appendChild(renderPdfReaderCanvas(100) as unknown as MiniElement);

    body.querySelector(".wpp-viewport")?.dispatchEvent({ type: "keydown", key: "PageDown" });
    expect(getPdfPageStatusSnapshot().currentPage).toBe(3);
    expect(ribbonEl.querySelector('[data-wo-pdf-page-input="1"]')?.value).toBe("3");

    body.querySelector(".wpp-viewport")?.dispatchEvent({ type: "keydown", key: "PageUp" });
    expect(getPdfPageStatusSnapshot().currentPage).toBe(1);
    expect(ribbonEl.querySelector('[data-wo-pdf-page-input="1"]')?.value).toBe("1");

    syncPdfInlineRibbonControls(275);
    expect(getLastRenderedPdfZoom()).toBe(275);
    expect(ribbonEl.querySelector('[data-wo-pdf-zoom-input="1"]')?.value).toBe("275%");
  });
}

function seedDoublePagePdfWithStrokes(): void {
  const leftPage = {
    pageTitle: "LeftTitleUnique",
    bodyHtml: "<p>LeftAlphaContent sharedTerm</p>",
    plainParagraphs: ["LeftAlphaContent sharedTerm"],
    tableRows: [],
    strokes: [
      { tool: "highlight", points: [{ x: 40, y: 100 }, { x: 240, y: 160 }] },
      { tool: "underline", points: [{ x: 40, y: 200 }, { x: 240, y: 250 }] },
      { tool: "strikeout", points: [{ x: 40, y: 300 }, { x: 240, y: 340 }] }
    ]
  };
  const rightPage = {
    pageTitle: "RightTitleUnique",
    bodyHtml: "<p>RightBetaContent sharedTerm</p>",
    plainParagraphs: ["RightBetaContent sharedTerm"],
    tableRows: [],
    strokes: []
  };
  restorePdfTabSnapshot({ activePageIdx: 1, rotationDeg: 0, viewLayout: "double", pagesJson: JSON.stringify([leftPage, rightPage]) });
}

function verifyPdfDoublePageFindIsolation(): void {
  seedDoublePagePdfWithStrokes();
  applyCommandToPdfZoom(100, "TextQuery");
  withMiniDom((body) => {
    body.appendChild(renderPdfReaderCanvas(100) as unknown as MiniElement);
    const findInput = body.querySelector("#wo-pdf-find-input");
    if (findInput) {
      findInput.value = "RightBetaContent";
      findInput.dispatchEvent({ type: "input" });
    }
    const leftHtml = body.querySelector('[data-pdf-page-idx="0"] .wo-pdf-page-body-wrap')?.innerHTML ?? "";
    const rightHtml = body.querySelector('[data-pdf-page-idx="1"] .wo-pdf-page-body-wrap')?.innerHTML ?? "";
    expect(leftHtml).toContain("LeftAlphaContent");
    expect(leftHtml).not.toContain("RightBetaContent");
    expect(rightHtml).toContain('<mark class="wo-pdf-find-mark"');
    expect(rightHtml).toContain("RightBetaContent");
  });
}

function verifyStandardPdf14XrefAndHorizontalMarkup(): void {
  seedDoublePagePdfWithStrokes();
  const pdfBytes = exportAnnotatedPdfBytes();
  const pdfText = new TextDecoder("utf-8").decode(pdfBytes);
  for (const ln of pdfText.split("\n")) {
    const lineSeg = ln.match(/([\d.]+)\s+([\d.]+)\s+m\s+([\d.]+)\s+([\d.]+)\s+l\s+S$/);
    if (lineSeg) expect(lineSeg[2]).toBe(lineSeg[4]);
  }
  const startXrefMatch = pdfText.match(/xref\n0 (\d+)\n0000000000 65535 f \n([\s\S]+?)trailer << \/Size \1 \/Root 1 0 R >>\nstartxref\n(\d+)\n%%EOF\n$/);
  expect(startXrefMatch).not.toBeNull();
  const xrefOffset = Number(startXrefMatch?.[3] ?? -1);
  expect(new TextDecoder("utf-8").decode(pdfBytes.slice(xrefOffset, xrefOffset + 5))).toBe("xref\n");
  const entryLines = (startXrefMatch?.[2] ?? "").replace(/\n$/, "").split("\n");
  entryLines.forEach((entry, idx) => {
    const m = entry.match(/^(\d{10}) 00000 n $/);
    expect(m).not.toBeNull();
    const byteOff = Number(m?.[1] ?? -1);
    const prefix = `${idx + 1} 0 obj`;
    expect(new TextDecoder("utf-8").decode(pdfBytes.slice(byteOff, byteOff + prefix.length))).toBe(prefix);
  });
}

describe("Phase R10 S2 WPP SlideMaster/Arrange, 2-Shape PPTX Bullets, PDF Controls & PDF 1.4 xref Parity", () => {
  it("[R10-B-11] prevents CT_SlideMaster edit commands from being intercepted and closes Handout/Notes master", () => {
    verifySlideMasterNonInterceptAndCloseCommands();
  });

  it("[R10-B-12] supports SelectAll/SelectAllInHomeTab, RbShowHideGrid, EqualHeight/Width/RbEqualSize, and multi-layer rotate/flip", () => {
    verifyArrangeSelectAllGridEqualSizeAndMultiTransform();
  });

  it("[R10-B-13] preserves all multi-paragraph body bullets in 2-placeholder external PPTX slides without breaking title or 3-shape roundtrip", async () => {
    await verifyExternalTwoShapePptxBulletsAndRoundtrip();
  });

  it("[R10-B-14] handles PDF real tool/exit IDs, [25%, 400%] zoom bounds, double-page PageDown/Up step=2, and live inline Ribbon sync", () => {
    verifyPdfToolExitAndZoomBounds();
    verifyPdfDoubleStepKeyAndInlineRibbonSync();
  });

  it("[R10-B-15] isolates double-page PDF live find highlighting per page and exports standard PDF 1.4 xref with horizontal markup lines", () => {
    verifyPdfDoublePageFindIsolation();
    verifyStandardPdf14XrefAndHorizontalMarkup();
  });
});
