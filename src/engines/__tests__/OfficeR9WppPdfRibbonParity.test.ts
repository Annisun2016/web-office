import { describe, expect, it } from "vitest";
import { renderRibbon } from "../../components/Ribbon";
import { resolveCascadeSubmenuItems } from "../../components/RibbonCascadeAndGalleries";
import { getMergedSubmenuItems } from "../../components/RibbonPopupMenu";
import { setLocale, tRibbonSubItem } from "../../i18n";
import type { ComponentRibbonShell, UiRibbonControl } from "../../types/woBundle";
import {
  applyCommandToPdfZoom,
  capturePdfTabSnapshot,
  getPdfPageStatusSnapshot,
  getPdfViewLayout,
  renderPdfReaderCanvas,
  restorePdfTabSnapshot
} from "../PdfReaderCanvas";
import { importPptxBytesToWppSlides } from "../PptxCodec";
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

function camelToKebabAttr(camel: string): string {
  return camel.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`);
}

function kebabToCamelKey(kebab: string): string {
  return kebab.replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
}

class MiniElement {
  readonly tagName: string;
  id = "";
  value = "";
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
  scrollIntoView?: (arg?: { block?: string }) => void;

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
      : el.getAttribute(attrName) ?? (attrName === "contenteditable" && el.contentEditable === "true" ? "true" : undefined);
    return expected === null ? actual !== undefined : actual === expected;
  }
  return el.tagName === token.toUpperCase() || Boolean(el.dataset[camelToKebabAttr(token)] && false);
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
  const fakeDoc = {
    body,
    documentElement: new MiniElement("html"),
    createElement: (tag: string) => new MiniElement(tag),
    createTextNode: () => new MiniElement("#text"),
    getElementById: (id: string) => body.querySelector(`#${id}`),
    querySelector: (sel: string) => body.querySelector(sel),
    querySelectorAll: (sel: string) => body.querySelectorAll(sel)
  };
  const fakeWin = {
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
  g.document = fakeDoc;
  g.window = fakeWin;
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

function verifyWppRealSubIdsAndCascade(): void {
  restoreWppTabUiState();
  const alignCascade = resolveCascadeSubmenuItems("ArrangeInHomeTab", "AlignMenuInHomeTab");
  const rotateCascade = resolveCascadeSubmenuItems("ArrangeInHomeTab", "RotateMenuInHomeTab");
  expect(alignCascade?.some((it) => it.id === "DrawAlignLeft")).toBe(true);
  expect(rotateCascade?.some((it) => it.id === "RotateRight")).toBe(true);

  const slides = createInitialWppSlides();
  setWppSlideMasterConfig({ aspectRatio: "16:9" });
  slides[0].stageLayers = [
    { layerId: "a", layerKind: "shape", leftPx: 10, topPx: 20, widthPx: 40, heightPx: 30 },
    { layerId: "b", layerKind: "shape", leftPx: 90, topPx: 80, widthPx: 40, heightPx: 30 },
    { layerId: "c", layerKind: "shape", leftPx: 270, topPx: 200, widthPx: 40, heightPx: 30 }
  ];
  selectWppStageLayers(["a", "b", "c"]);
  applyCommandToWppSlides(slides, 0, "DrawAlign_Left");
  expect(slides[0].stageLayers.map((ly) => ly.leftPx)).toEqual([10, 10, 10]);

  slides[0].stageLayers[1].leftPx = 110;
  slides[0].stageLayers[2].leftPx = 310;
  applyCommandToWppSlides(slides, 0, "AlignDistributeHori");
  expect(slides[0].stageLayers[1].leftPx).toBe(160);
  applyCommandToWppSlides(slides, 0, "AlignDistributeVert");
  expect(slides[0].stageLayers[1].topPx).toBe(110);

  applyCommandToWppSlides(slides, 0, "DrawAlign_Center");
  expect(slides[0].stageLayers[0].leftPx).toBe(slides[0].stageLayers[2].leftPx);
  applyCommandToWppSlides(slides, 0, "DrawAlign_Right");
  expect(slides[0].stageLayers[0].leftPx).toBe(slides[0].stageLayers[1].leftPx);
  applyCommandToWppSlides(slides, 0, "DrawAlign_Top");
  expect(slides[0].stageLayers[2].topPx).toBe(slides[0].stageLayers[0].topPx);
  applyCommandToWppSlides(slides, 0, "DrawAlign_Bottom");
  applyCommandToWppSlides(slides, 0, "DrawAlign_Middle");

  applyCommandToWppSlides(slides, 0, "StandScreen4:3");
  expect(getWppSlideMasterConfig().aspectRatio).toBe("4:3");
  applyCommandToWppSlides(slides, 0, "WideScreen16:9");
  expect(getWppSlideMasterConfig().aspectRatio).toBe("16:9");
  applyCommandToWppSlides(slides, 0, "ChangeSlideAspectRatio");
  expect(getWppSlideMasterConfig().aspectRatio).toBe("4:3");
  applyCommandToWppSlides(slides, 0, "CustomSize");
  expect(getWppSlideMasterConfig().aspectRatio).toBe("16:9");
}

function verifyLayoutGalleryBilingualAndCommands(): void {
  const layoutCtrlIds = ["Layout", "NewSlideReplaceLayout", "LayoutInDesignTab", "NewSlideReplaceLayoutInDesignTab", "SlideLayoutGallery"];
  const expectedSubIds = ["SlideLayout_title", "SlideLayout_titleAndContent", "SlideLayout_twoColumn", "SlideLayout_titleOnly", "SlideLayout_blank"];
  setLocale("zh-CN");
  for (const ctrlId of layoutCtrlIds) {
    const subsZh = getMergedSubmenuItems(makeTestControl(ctrlId));
    expect(subsZh.map((s) => s.id)).toEqual(expectedSubIds);
    expect(subsZh[0].label).toBe("标题幻灯片");
  }
  setLocale("en-US");
  try {
    for (const ctrlId of layoutCtrlIds) {
      const subsEn = getMergedSubmenuItems(makeTestControl(ctrlId));
      expect(subsEn.map((s) => s.id)).toEqual(expectedSubIds);
      subsEn.forEach((sub, idx) => {
        expect(/[\u4e00-\u9fff]/.test(sub.label)).toBe(false);
        const resolved = tRibbonSubItem(ctrlId, sub.id, idx, sub.label);
        expect(/[\u4e00-\u9fff]/.test(resolved)).toBe(false);
      });
    }
  } finally {
    setLocale("zh-CN");
  }
  const slides = createInitialWppSlides();
  const initialLen = slides.length;
  applyCommandToWppSlides(slides, 0, "SlideLayout_titleAndContent");
  expect(slides[0].layoutType).toBe("titleAndContent");
  applyCommandToWppSlides(slides, 0, "SlideLayout_titleOnly");
  expect(slides[0].layoutType).toBe("titleOnly");
  applyCommandToWppSlides(slides, 0, "SlideLayout_title");
  expect(slides[0].layoutType).toBe("title");
  applyCommandToWppSlides(slides, 0, "SlideLayout_twoColumn");
  expect(slides[0].layoutType).toBe("twoColumn");
  applyCommandToWppSlides(slides, 0, "SlideLayout_blank");
  expect(slides[0].layoutType).toBe("blank");
  applyCommandToWppSlides(slides, 0, "NewSlideReplaceLayout");
  expect(slides.length).toBe(initialLen);
  expect(slides[0].layoutType).toBe("title");
}

async function verifyExternalPptxLayoutInference(): Promise<void> {
  const sTitle = `<p:sld><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="Cover"/><p:nvPr><p:ph type="ctrTitle"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Deck</a:t></a:r></a:p></p:txBody></p:sp><p:sp><p:nvSpPr><p:cNvPr id="3" name="Sub"/><p:nvPr><p:ph type="subTitle"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Sub</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`;
  const sTwoCol = `<p:sld><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="H"/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Two</a:t></a:r></a:p></p:txBody></p:sp><p:sp><p:nvSpPr><p:cNvPr id="3" name="L"/><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>ColA</a:t></a:r></a:p></p:txBody></p:sp><p:sp><p:nvSpPr><p:cNvPr id="4" name="R"/><p:nvPr><p:ph type="body" idx="2"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>ColB</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`;
  const sTitleOnly = `<p:sld><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="Only"/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Header Only</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`;
  const sBlank = `<p:sld><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/></p:nvGrpSpPr></p:spTree></p:cSld></p:sld>`;
  const imported = await importPptxBytesToWppSlides(buildMinimalExternalPptx([sTitle, sTwoCol, sTitleOnly, sBlank]));
  expect(imported.map((s) => s.layoutType)).toEqual(["title", "twoColumn", "titleOnly", "blank"]);
}

function verifyMultiLayerDeleteAndKeyboardNudge(): void {
  const slides = createInitialWppSlides();
  slides[0].stageLayers = [
    { layerId: "m1", layerKind: "shape", leftPx: 30, topPx: 40, widthPx: 60, heightPx: 40 },
    { layerId: "m2", layerKind: "shape", leftPx: 120, topPx: 80, widthPx: 60, heightPx: 40 },
    { layerId: "m3", layerKind: "shape", leftPx: 220, topPx: 120, widthPx: 60, heightPx: 40 }
  ];
  selectWppStageLayers(["m1", "m2"]);
  applyCommandToWppSlides(slides, 0, "DeleteShape");
  expect(slides[0].stageLayers?.map((ly) => ly.layerId)).toEqual(["m3"]);
  expect(getSelectedWppLayerIds()).toEqual([]);

  withMiniDom((body) => {
    slides[0].stageLayers = [
      { layerId: "g1", layerKind: "shape", leftPx: 20, topPx: 30, widthPx: 50, heightPx: 40, groupId: "grp1" },
      { layerId: "g2", layerKind: "shape", leftPx: 90, topPx: 60, widthPx: 50, heightPx: 40, groupId: "grp1" },
      { layerId: "solo", layerKind: "shape", leftPx: 200, topPx: 100, widthPx: 50, heightPx: 40 }
    ];
    const viewport = renderWppPresentationCanvas(slides, 0, () => {}) as unknown as MiniElement;
    body.appendChild(viewport);
    selectWppStageLayers(["g1"]);
    viewport.dispatchEvent({ type: "keydown", key: "ArrowRight", shiftKey: true });
    expect(slides[0].stageLayers[0].leftPx).toBe(30);
    expect(slides[0].stageLayers[1].leftPx).toBe(100);
    expect(slides[0].stageLayers[2].leftPx).toBe(200);

    selectWppStageLayers(["g1", "solo"]);
    viewport.dispatchEvent({ type: "keydown", key: "Delete" });
    expect(slides[0].stageLayers?.length).toBe(0);
    expect(getSelectedWppLayerIds()).toEqual([]);
  });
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

function verifyPdfInlineRibbonWidgets(): void {
  restorePdfTabSnapshot();
  applyCommandToPdfZoom(100, "ImportBlankPages");
  expect(getPdfPageStatusSnapshot()).toEqual({ currentPage: 3, totalPages: 3 });

  withMiniDom((body) => {
    const executed: Array<{ id: string; val?: string }> = [];
    const shell = makeTestPdfShell([
      makeTestControl("Start_Zoom%", "页面缩放"),
      makeTestControl("Start_PageIndexChanged", "页码"),
      makeTestControl("PageSelect", "页面选择")
    ]);
    const ribbonEl = renderRibbon(shell, "CT_Start", {
      onSelectRibbonTab: () => {},
      onExecuteCommand: (ctrl, val) => { executed.push({ id: ctrl.id, val }); },
      onExecuteFileAction: () => {}
    }, [], "pdf") as unknown as MiniElement;
    body.appendChild(ribbonEl);

    const zoomWidget = ribbonEl.querySelector('[data-wo-ctrl-id="Start_Zoom%"]');
    expect(zoomWidget?.querySelectorAll("option").map((o) => o.value)).toEqual(["50%", "75%", "100%", "125%", "150%", "200%", "400%"]);
    const zoomInput = zoomWidget?.querySelector("input");
    if (zoomInput) { zoomInput.value = "175%"; zoomInput.dispatchEvent({ type: "keydown", key: "Enter" }); }
    const pageWidget = ribbonEl.querySelector('[data-wo-ctrl-id="Start_PageIndexChanged"]');
    expect(pageWidget?.querySelector(".ribbon-pdf-page-total")?.textContent).toBe("/ 3");
    const pageInput = pageWidget?.querySelector("input");
    if (pageInput) { pageInput.value = "2"; pageInput.dispatchEvent({ type: "change" }); }
    expect(executed).toEqual([{ id: "Start_Zoom%", val: "175%" }, { id: "Start_PageIndexChanged", val: "2" }]);
    expect(applyCommandToPdfZoom(100, "PageSelect", "", "1")).toBe(100);
    expect(getPdfPageStatusSnapshot().currentPage).toBe(1);
  });
}

async function verifyPdfDoubleStepClickAndContinuousScroll(): Promise<void> {
  restorePdfTabSnapshot();
  applyCommandToPdfZoom(100, "ImportBlankPages");
  applyCommandToPdfZoom(100, "ImportBlankPages");
  applyCommandToPdfZoom(100, "Start_PageIndexChanged", "", "1");
  applyCommandToPdfZoom(100, "Start_DoublePageContinuous");
  expect(getPdfViewLayout()).toBe("double");
  expect(getPdfPageStatusSnapshot().currentPage).toBe(1);

  applyCommandToPdfZoom(100, "Start_NextPage");
  expect(getPdfPageStatusSnapshot().currentPage).toBe(3);
  applyCommandToPdfZoom(100, "Start_Previous");
  expect(getPdfPageStatusSnapshot().currentPage).toBe(1);

  let scrolledBlocks: Array<string | undefined> = [];
  await withMiniDom(async (body) => {
    const dblWrap = renderPdfReaderCanvas(100) as unknown as MiniElement;
    body.appendChild(dblWrap);
    const secondArticle = dblWrap.querySelector('[data-pdf-page-idx="1"]');
    secondArticle?.click();
    expect(capturePdfTabSnapshot().activePageIdx).toBe(1);

    applyCommandToPdfZoom(100, "Start_ContinuousRead");
    applyCommandToPdfZoom(100, "Start_PageIndexChanged", "", "3");
    const contWrap = renderPdfReaderCanvas(100) as unknown as MiniElement;
    const targetPage = contWrap.querySelector('[data-pdf-page-idx="2"]');
    if (targetPage) {
      targetPage.scrollIntoView = (opts) => { scrolledBlocks.push(opts?.block); };
    }
    body.appendChild(contWrap);
    await Promise.resolve();
  });
  expect(scrolledBlocks).toEqual(["start"]);
}

describe("Phase R9 S2 WPP Real Sub-IDs, Layout Gallery/Inference, Multi-Layer Delete/Nudge & PDF Inline Parity", () => {
  it("supports ArrangeInHomeTab 3-level cascade, underscore DrawAlign/AlignDistribute IDs, and StandScreen4:3/WideScreen16:9", () => {
    verifyWppRealSubIdsAndCascade();
  });

  it("provides 5 standard slide layouts with clean en-US translations, exact command routing, and external PPTX inference", async () => {
    verifyLayoutGalleryBilingualAndCommands();
    await verifyExternalPptxLayoutInference();
  });

  it("deletes and nudges all multi-selected or grouped stage layers via commands and keyboard shortcuts", () => {
    verifyMultiLayerDeleteAndKeyboardNudge();
  });

  it("renders PDF inline Start_Zoom% and Start_PageIndexChanged widgets and handles double/continuous/ImportBlankPages flows", async () => {
    verifyPdfInlineRibbonWidgets();
    await verifyPdfDoubleStepClickAndContinuousScroll();
  });
});
